/**
 * NEngine Biomechanical Smooth Transitions & Body-Aware Seek-Safe Transition Graph
 *
 * Features:
 * - Materialized White & Panjabi 3-bone spine distribution (zero 1-frame snap)
 * - Smooth one-sided `hand.floor` fade-in/out (zero elbow pop on frame 1)
 * - Full shortest-arc angle wrapping across every rotational DOF (zero +/-pi spin)
 * - Body-aware C2 raised & widened limb clearance mid-keys measured against
 *   `bodyOutlineOf()` / `armDepth()` (zero arm-through-trunk/thigh/arm clips)
 * - Automatic crossed-leg detection & raised-knee uncrossing before any rise
 * - Staggered low-work transitions (`crouch` / `kneel` <-> upright / seated)
 * - Foot-locking (ball-pivot for near-aligned feet) & alternating discrete
 *   `stance_transfer` stepping (`<= 2 mm` foot skate, `>= 0.12 s` double support)
 * - C2 cubic smooth-min pelvis height ceiling (zero planted sole lift, `<= 2 mm`)
 * - Cephalocaudal channel stagger (`head -> cervical -> thoracic -> lumbar/hips -> hands`)
 * - Pre-cut Anticipatory Postural Adjustment (APA) & contact-release prelude
 * - Analytical Bollo quintic & quaternion inertialization (`evalInertialTransition`)
 * - Lazy boundary memoization & Schenkman/Kralj `autoBridge` in `createTransitionGraph`
 * - Dynamic `clothSwing` (`garmentLag`) survival across every blend, inertialization & bridge
 * - Pure-CPU `measureTransitionSmoothness` validator
 */

import * as T from '../core/three.js';
import { clamp, lerp, lerpAngle, wrapAngle, pi } from '../core/math.js';
import {
  evalQuinticInertialize,
  evalQuatInertialize,
  minJerk,
  evalSitToStand,
  evalStandToSit,
  distributeSpine,
} from '../kinematics/index.js';
import {
  RIG,
  blendHandShape,
  blendFreeFootExtras,
  legJoints,
} from './figures.js';
import {
  createPoseBuffer,
  clonePoseInto,
  clonePoseFull,
  materializeSpineDistribution,
} from './pose_schema.js';
import {
  blendGarmentLag,
  inertializeGarmentLag,
} from './cloth_swing.js';
import {
  bodyOutlineOf,
  armDepth,
} from './body_outline.js';
import {
  restClothes,
  handSpheresOf,
} from './clothing.js';
import {
  ARM_POSTURE_LIMITS,
  readArmPosture,
} from './arm_posture.js';
import { distSegmentSegmentSq } from '../validation/geometry.js';
import { uncross as uncrossSittingPlan } from './sitting.js';
import {
  buildFreeLeg,
  buildFootLeg,
  legAnglesOf,
  hipOf,
  evaluateTransitionClearance,
  normalizeSeat,
  effectiveHemOf,
  hasApronOf,
  legRadiusAt,
} from './sitting_legs.js';

const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;
const EPS = 1e-9;

// ── Motion Type Taxonomy & Transition Profiles ───────────────────────────────

export const MOTION_TYPES = Object.freeze({
  IDLE_STAND: 'idle_stand',
  IDLE_SIT: 'idle_sit',
  WALK: 'walk',
  TURN: 'turn',
  REACH: 'reach',
  DRINK: 'drink',
  GESTURE: 'gesture',
  LEAN: 'lean',
  DESK_WORK: 'desk_work',
  INSTRUMENT: 'instrument',
  CARRY: 'carry',
  SIT_STAND: 'sit_stand',
  BOOK: 'book',
  DOOR: 'door',
  // Expanded canonical act taxonomy
  STAND: 'stand',
  SIT: 'sit',
  SIT_CROSSED: 'sit_crossed',
  CROUCH: 'crouch',
  KNEEL: 'kneel',
  CLIMB: 'climb',
  HANDOVER: 'handover',
  HUG: 'hug',
  TALK: 'talk',
  CROSSED_ARMS: 'crossed_arms',
  BEHIND_BACK: 'behind_back',
});

export const ACT_TYPES = Object.freeze([
  'stand',
  'walk',
  'sit',
  'sit_crossed',
  'crouch',
  'kneel',
  'climb',
  'handover',
  'hug',
  'talk',
  'crossed_arms',
  'behind_back',
]);

const DEFAULT_CHANNELS = Object.freeze({
  head: Object.freeze({ duration: 0.25, offset: 0.00 }),
  cervical: Object.freeze({ duration: 0.30, offset: 0.04 }),
  thoracic: Object.freeze({ duration: 0.45, offset: 0.09 }),
  lumbar: Object.freeze({ duration: 0.55, offset: 0.14 }),
  hips: Object.freeze({ duration: 0.55, offset: 0.14 }),
  hands: Object.freeze({ duration: 0.50, offset: 0.18 }),
  feet: Object.freeze({ duration: 0.52, offset: 0.10 }),
});

export const TRANSITION_PROFILES = Object.freeze({
  default: Object.freeze({
    name: 'default',
    mode: 'inertialize',
    duration: 0.65,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  locomotion_start: Object.freeze({
    name: 'locomotion_start',
    mode: 'inertialize',
    duration: 0.58,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0.30,
    apaShift: 0.024,
    apaLean: 0.068,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  locomotion_stop: Object.freeze({
    name: 'locomotion_stop',
    mode: 'inertialize',
    duration: 0.62,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  locomotion_turn: Object.freeze({
    name: 'locomotion_turn',
    mode: 'inertialize',
    duration: 0.55,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  sit_to_walk: Object.freeze({
    name: 'sit_to_walk',
    mode: 'bridge',
    duration: 0.55,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0.28,
    apaShift: 0.022,
    apaLean: 0.06,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: true,
    bridgeDirection: 'stand',
    bridgeDuration: 1.80,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  walk_to_sit: Object.freeze({
    name: 'walk_to_sit',
    mode: 'bridge',
    duration: 0.60,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: true,
    bridgeDirection: 'sit',
    bridgeDuration: 2.15,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  upper_body: Object.freeze({
    name: 'upper_body',
    mode: 'inertialize',
    duration: 0.72,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  contact_release: Object.freeze({
    name: 'contact_release',
    mode: 'inertialize',
    duration: 0.72,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0.15,
    contactRetract: 0.03,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  contact_release_walk: Object.freeze({
    name: 'contact_release_walk',
    mode: 'inertialize',
    duration: 0.68,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0.28,
    apaShift: 0.024,
    apaLean: 0.065,
    contactReleaseDuration: 0.15,
    contactRetract: 0.03,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  seated_upper: Object.freeze({
    name: 'seated_upper',
    mode: 'inertialize',
    duration: 0.65,
    footStrategy: 'pin',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.04,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  // Body-aware act profiles
  arms_wrap: Object.freeze({
    name: 'arms_wrap',
    mode: 'blend',
    duration: 2.15,
    footStrategy: 'stance_transfer',
    stagger: true,
    bodyClearance: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  arms_wrap_walk: Object.freeze({
    name: 'arms_wrap_walk',
    mode: 'inertialize',
    duration: 2.05,
    footStrategy: 'stance_transfer',
    stagger: true,
    bodyClearance: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  arms_fold: Object.freeze({
    name: 'arms_fold',
    mode: 'blend',
    duration: 2.05,
    footStrategy: 'stance_transfer',
    stagger: true,
    bodyClearance: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  arms_fold_walk: Object.freeze({
    name: 'arms_fold_walk',
    mode: 'inertialize',
    duration: 1.75,
    footStrategy: 'stance_transfer',
    stagger: true,
    bodyClearance: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  talk_upper: Object.freeze({
    name: 'talk_upper',
    mode: 'blend',
    duration: 0.95,
    footStrategy: 'stance_transfer',
    stagger: true,
    bodyClearance: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  social_contact: Object.freeze({
    name: 'social_contact',
    mode: 'blend',
    duration: 1.25,
    footStrategy: 'stance_transfer',
    stagger: true,
    bodyClearance: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  climb_enter: Object.freeze({
    name: 'climb_enter',
    mode: 'inertialize',
    duration: 0.95,
    footStrategy: 'stance_transfer',
    stagger: true,
    bodyClearance: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.06,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  climb_exit: Object.freeze({
    name: 'climb_exit',
    mode: 'inertialize',
    duration: 0.95,
    footStrategy: 'stance_transfer',
    stagger: true,
    bodyClearance: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.06,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  low_work_down: Object.freeze({
    name: 'low_work_down',
    mode: 'low_work',
    duration: 2.15,
    footStrategy: 'stance_transfer',
    stagger: false,
    bodyClearance: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  low_work_up: Object.freeze({
    name: 'low_work_up',
    mode: 'low_work',
    duration: 2.15,
    footStrategy: 'stance_transfer',
    stagger: false,
    bodyClearance: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  low_work_shift: Object.freeze({
    name: 'low_work_shift',
    mode: 'low_work',
    duration: 2.00,
    footStrategy: 'stance_transfer',
    stagger: false,
    bodyClearance: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  sit_crossed_to_stand: Object.freeze({
    name: 'sit_crossed_to_stand',
    mode: 'bridge',
    duration: 0.65,
    footStrategy: 'stance_transfer',
    stagger: true,
    bodyClearance: true,
    autoUncross: true,
    uncrossDuration: 1.50,
    uncrossPause: 0.20,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: true,
    bridgeDirection: 'stand',
    bridgeDuration: 3.10,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  sit_to_sit_crossed: Object.freeze({
    name: 'sit_to_sit_crossed',
    mode: 'bridge',
    duration: 0.65,
    footStrategy: 'pin',
    stagger: true,
    bodyClearance: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: true,
    bridgeDirection: 'cross',
    bridgeDuration: 1.75,
    doubleSupportMin: 0.12,
    stepLift: 0.04,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  sit_crossed_to_sit: Object.freeze({
    name: 'sit_crossed_to_sit',
    mode: 'bridge',
    duration: 0.65,
    footStrategy: 'pin',
    stagger: true,
    bodyClearance: true,
    autoUncross: true,
    uncrossDuration: 1.50,
    uncrossPause: 0.0,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: true,
    bridgeDirection: 'uncross',
    bridgeDuration: 1.50,
    doubleSupportMin: 0.12,
    stepLift: 0.04,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  stand_to_sit_crossed: Object.freeze({
    name: 'stand_to_sit_crossed',
    mode: 'bridge',
    duration: 0.65,
    footStrategy: 'stance_transfer',
    stagger: true,
    bodyClearance: true,
    uncrossDuration: 1.75,
    uncrossPause: 0.20,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: true,
    bridgeDirection: 'sit_cross',
    bridgeDuration: 2.40,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  sit_to_low: Object.freeze({
    name: 'sit_to_low',
    mode: 'bridge',
    duration: 0.65,
    footStrategy: 'stance_transfer',
    stagger: true,
    bodyClearance: true,
    autoUncross: true,
    uncrossDuration: 1.50,
    uncrossPause: 0.18,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: true,
    bridgeDirection: 'sit_to_low',
    bridgeDuration: 4.20,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  low_to_sit: Object.freeze({
    name: 'low_to_sit',
    mode: 'bridge',
    duration: 0.65,
    footStrategy: 'stance_transfer',
    stagger: true,
    bodyClearance: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: true,
    bridgeDirection: 'low_to_sit',
    bridgeDuration: 4.20,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  low_to_sit_crossed: Object.freeze({
    name: 'low_to_sit_crossed',
    mode: 'bridge',
    duration: 0.65,
    footStrategy: 'stance_transfer',
    stagger: true,
    bodyClearance: true,
    uncrossDuration: 1.75,
    uncrossPause: 0.18,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: true,
    bridgeDirection: 'low_to_sit_cross',
    bridgeDuration: 4.20,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),
});

const UPRIGHT_COMMON_ROW = {
  walk: 'locomotion_start',
  turn: 'locomotion_turn',
  stand: 'talk_upper',
  idle_stand: 'upper_body',
  sit: 'walk_to_sit',
  idle_sit: 'walk_to_sit',
  sit_crossed: 'stand_to_sit_crossed',
  desk_work: 'walk_to_sit',
  crouch: 'low_work_down',
  kneel: 'low_work_down',
  climb: 'climb_enter',
  handover: 'social_contact',
  hug: 'social_contact',
  talk: 'talk_upper',
  crossed_arms: 'arms_fold',
  behind_back: 'arms_wrap',
  reach: 'upper_body',
  drink: 'upper_body',
  gesture: 'upper_body',
  lean: 'upper_body',
  instrument: 'upper_body',
  book: 'upper_body',
  door: 'upper_body',
  carry: 'upper_body',
  '*': 'default',
};

const SEATED_EXIT_ROW = {
  walk: 'sit_to_walk',
  stand: 'sit_to_walk',
  idle_stand: 'sit_to_walk',
  turn: 'sit_to_walk',
  lean: 'sit_to_walk',
  climb: 'sit_to_walk',
  hug: 'sit_to_walk',
  handover: 'sit_to_walk',
  talk: 'sit_to_walk',
  crossed_arms: 'sit_to_walk',
  behind_back: 'sit_to_walk',
  crouch: 'sit_to_low',
  kneel: 'sit_to_low',
  sit: 'seated_upper',
  idle_sit: 'seated_upper',
  sit_crossed: 'sit_to_sit_crossed',
  desk_work: 'seated_upper',
  reach: 'seated_upper',
  drink: 'seated_upper',
  gesture: 'seated_upper',
  book: 'seated_upper',
  instrument: 'seated_upper',
  '*': 'seated_upper',
};

const SEATED_CROSSED_EXIT_ROW = {
  walk: 'sit_crossed_to_stand',
  stand: 'sit_crossed_to_stand',
  idle_stand: 'sit_crossed_to_stand',
  turn: 'sit_crossed_to_stand',
  lean: 'sit_crossed_to_stand',
  climb: 'sit_crossed_to_stand',
  hug: 'sit_crossed_to_stand',
  handover: 'sit_crossed_to_stand',
  talk: 'sit_crossed_to_stand',
  crossed_arms: 'sit_crossed_to_stand',
  behind_back: 'sit_crossed_to_stand',
  crouch: 'sit_to_low',
  kneel: 'sit_to_low',
  sit: 'sit_crossed_to_sit',
  idle_sit: 'sit_crossed_to_sit',
  sit_crossed: 'seated_upper',
  desk_work: 'sit_crossed_to_sit',
  reach: 'seated_upper',
  drink: 'seated_upper',
  gesture: 'seated_upper',
  book: 'seated_upper',
  instrument: 'seated_upper',
  '*': 'sit_crossed_to_stand',
};

const LOW_WORK_EXIT_ROW = {
  stand: 'low_work_up',
  idle_stand: 'low_work_up',
  walk: 'low_work_up',
  turn: 'low_work_up',
  climb: 'low_work_up',
  talk: 'low_work_up',
  hug: 'low_work_up',
  handover: 'low_work_up',
  crossed_arms: 'low_work_up',
  behind_back: 'low_work_up',
  crouch: 'low_work_shift',
  kneel: 'low_work_shift',
  sit: 'low_to_sit',
  idle_sit: 'low_to_sit',
  sit_crossed: 'low_to_sit_crossed',
  desk_work: 'low_to_sit',
  '*': 'low_work_up',
};

export const MOTION_TRANSITION_MATRIX = Object.freeze({
  idle_stand: Object.freeze({ ...UPRIGHT_COMMON_ROW }),
  stand: Object.freeze({ ...UPRIGHT_COMMON_ROW, stand: 'default', idle_stand: 'default' }),
  idle_sit: Object.freeze({ ...SEATED_EXIT_ROW }),
  sit: Object.freeze({ ...SEATED_EXIT_ROW }),
  sit_crossed: Object.freeze({ ...SEATED_CROSSED_EXIT_ROW }),
  desk_work: Object.freeze({
    walk: 'sit_to_walk',
    stand: 'sit_to_walk',
    idle_stand: 'sit_to_walk',
    crouch: 'sit_to_low',
    kneel: 'sit_to_low',
    sit_crossed: 'sit_to_sit_crossed',
    idle_sit: 'contact_release',
    sit: 'contact_release',
    reach: 'seated_upper',
    drink: 'contact_release',
    '*': 'contact_release',
  }),
  walk: Object.freeze({
    idle_stand: 'locomotion_stop',
    stand: 'locomotion_stop',
    walk: 'locomotion_start',
    turn: 'locomotion_turn',
    idle_sit: 'walk_to_sit',
    sit: 'walk_to_sit',
    sit_crossed: 'stand_to_sit_crossed',
    desk_work: 'walk_to_sit',
    crouch: 'low_work_down',
    kneel: 'low_work_down',
    climb: 'climb_enter',
    handover: 'social_contact',
    hug: 'social_contact',
    talk: 'talk_upper',
    crossed_arms: 'arms_fold',
    behind_back: 'arms_wrap',
    lean: 'locomotion_stop',
    reach: 'locomotion_stop',
    gesture: 'locomotion_stop',
    door: 'locomotion_stop',
    '*': 'locomotion_stop',
  }),
  turn: Object.freeze({
    walk: 'locomotion_turn',
    idle_stand: 'locomotion_stop',
    stand: 'locomotion_stop',
    idle_sit: 'walk_to_sit',
    sit: 'walk_to_sit',
    sit_crossed: 'stand_to_sit_crossed',
    crouch: 'low_work_down',
    kneel: 'low_work_down',
    climb: 'climb_enter',
    crossed_arms: 'arms_fold',
    behind_back: 'arms_wrap',
    '*': 'locomotion_stop',
  }),
  crouch: Object.freeze({ ...LOW_WORK_EXIT_ROW }),
  kneel: Object.freeze({ ...LOW_WORK_EXIT_ROW }),
  climb: Object.freeze({
    ...UPRIGHT_COMMON_ROW,
    stand: 'climb_exit',
    idle_stand: 'climb_exit',
    walk: 'climb_exit',
    talk: 'climb_exit',
    climb: 'climb_enter',
    '*': 'climb_exit',
  }),
  handover: Object.freeze({
    ...UPRIGHT_COMMON_ROW,
    stand: 'social_contact',
    idle_stand: 'social_contact',
    walk: 'locomotion_start',
    talk: 'social_contact',
    hug: 'social_contact',
    handover: 'social_contact',
    '*': 'social_contact',
  }),
  hug: Object.freeze({
    ...UPRIGHT_COMMON_ROW,
    stand: 'social_contact',
    idle_stand: 'social_contact',
    walk: 'locomotion_start',
    talk: 'social_contact',
    handover: 'social_contact',
    hug: 'social_contact',
    '*': 'social_contact',
  }),
  talk: Object.freeze({
    ...UPRIGHT_COMMON_ROW,
    stand: 'talk_upper',
    idle_stand: 'talk_upper',
    walk: 'locomotion_start',
    talk: 'talk_upper',
    '*': 'talk_upper',
  }),
  crossed_arms: Object.freeze({
    ...UPRIGHT_COMMON_ROW,
    stand: 'arms_fold',
    idle_stand: 'arms_fold',
    walk: 'arms_fold_walk',
    talk: 'arms_fold',
    hug: 'arms_fold',
    handover: 'arms_fold',
    climb: 'arms_fold_walk',
    crossed_arms: 'arms_fold',
    behind_back: 'arms_wrap',
    '*': 'arms_fold',
  }),
  behind_back: Object.freeze({
    ...UPRIGHT_COMMON_ROW,
    stand: 'arms_wrap',
    idle_stand: 'arms_wrap',
    walk: 'arms_wrap_walk',
    talk: 'arms_wrap',
    hug: 'arms_wrap',
    handover: 'arms_wrap',
    climb: 'arms_wrap_walk',
    crossed_arms: 'arms_wrap',
    behind_back: 'arms_wrap',
    '*': 'arms_wrap',
  }),
  reach: Object.freeze({
    drink: 'upper_body',
    gesture: 'upper_body',
    lean: 'upper_body',
    idle_stand: 'upper_body',
    stand: 'upper_body',
    walk: 'locomotion_start',
    crouch: 'low_work_down',
    kneel: 'low_work_down',
    sit: 'walk_to_sit',
    sit_crossed: 'stand_to_sit_crossed',
    crossed_arms: 'arms_fold',
    behind_back: 'arms_wrap',
    '*': 'upper_body',
  }),
  drink: Object.freeze({
    walk: 'contact_release_walk',
    idle_stand: 'contact_release',
    stand: 'contact_release',
    gesture: 'contact_release',
    lean: 'contact_release',
    idle_sit: 'contact_release',
    sit: 'contact_release',
    '*': 'contact_release',
  }),
  instrument: Object.freeze({
    idle_stand: 'contact_release',
    stand: 'contact_release',
    walk: 'contact_release_walk',
    idle_sit: 'contact_release',
    sit: 'contact_release',
    gesture: 'contact_release',
    '*': 'contact_release',
  }),
  gesture: Object.freeze({
    idle_stand: 'upper_body',
    stand: 'upper_body',
    lean: 'upper_body',
    walk: 'locomotion_start',
    drink: 'upper_body',
    reach: 'upper_body',
    crossed_arms: 'arms_fold',
    behind_back: 'arms_wrap',
    crouch: 'low_work_down',
    kneel: 'low_work_down',
    sit: 'walk_to_sit',
    sit_crossed: 'stand_to_sit_crossed',
    '*': 'upper_body',
  }),
  lean: Object.freeze({
    idle_stand: 'contact_release',
    stand: 'contact_release',
    walk: 'contact_release_walk',
    gesture: 'contact_release',
    reach: 'upper_body',
    '*': 'contact_release',
  }),
  book: Object.freeze({
    idle_stand: 'contact_release',
    stand: 'contact_release',
    idle_sit: 'contact_release',
    sit: 'contact_release',
    walk: 'contact_release_walk',
    '*': 'contact_release',
  }),
  carry: Object.freeze({
    walk: 'locomotion_start',
    idle_stand: 'locomotion_stop',
    stand: 'locomotion_stop',
    '*': 'default',
  }),
  '*': Object.freeze({
    walk: 'locomotion_start',
    idle_sit: 'walk_to_sit',
    sit: 'walk_to_sit',
    sit_crossed: 'stand_to_sit_crossed',
    crouch: 'low_work_down',
    kneel: 'low_work_down',
    crossed_arms: 'arms_fold',
    behind_back: 'arms_wrap',
    '*': 'default',
  }),
});

/**
 * Resolves the biomechanical transition profile for `(fromType, toType)` with optional
 * caller overrides (deep-merging `channels`).
 */
export function resolveTransitionProfile(fromType, toType, overrides = null) {
  const row = MOTION_TRANSITION_MATRIX[fromType] || MOTION_TRANSITION_MATRIX['*'];
  const key =
    (row && (row[toType] || row['*'])) ||
    MOTION_TRANSITION_MATRIX['*'][toType] ||
    'default';
  const base = TRANSITION_PROFILES[key] || TRANSITION_PROFILES.default;
  if (!overrides) {
    return {
      ...base,
      channels: {
        head: { ...base.channels.head },
        cervical: { ...base.channels.cervical },
        thoracic: { ...base.channels.thoracic },
        lumbar: { ...base.channels.lumbar },
        hips: { ...base.channels.hips },
        hands: { ...base.channels.hands },
        feet: { ...base.channels.feet },
      },
    };
  }
  const chIn = overrides.channels || {};
  const mergeCh = (name) => ({ ...base.channels[name], ...(chIn[name] || {}) });
  return {
    ...base,
    ...overrides,
    channels: {
      head: mergeCh('head'),
      cervical: mergeCh('cervical'),
      thoracic: mergeCh('thoracic'),
      lumbar: mergeCh('lumbar'),
      hips: mergeCh('hips'),
      hands: mergeCh('hands'),
      feet: mergeCh('feet'),
    },
  };
}

// ── Mathematical & Biomechanical Primitives ──────────────────────────────────

/**
 * C2 cubic polynomial smooth-min: strictly <= min(a, b) everywhere, and equals b
 * identically whenever b <= a - k (zero perturbation away from the ceiling).
 */
function sminPoly(a, b, k) {
  if (!(k > 1e-9)) return a < b ? a : b;
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * h * k * (1 / 6);
}

function normQuatArray(q, out = [0, 0, 0, 1]) {
  const x = q[0] || 0;
  const y = q[1] || 0;
  const z = q[2] || 0;
  const w = q[3] ?? 1;
  const len = Math.hypot(x, y, z, w);
  if (len > EPS) {
    const inv = 1 / len;
    out[0] = x * inv;
    out[1] = y * inv;
    out[2] = z * inv;
    out[3] = w * inv;
  } else {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    out[3] = 1;
  }
  return out;
}

function slerpQuatArray(qa, qb, u, out = [0, 0, 0, 1]) {
  const a = normQuatArray(qa, [0, 0, 0, 1]);
  const b = normQuatArray(qb, [0, 0, 0, 1]);
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  if (dot < 0) {
    dot = -dot;
    b[0] = -b[0];
    b[1] = -b[1];
    b[2] = -b[2];
    b[3] = -b[3];
  }
  if (dot > 0.999995) {
    out[0] = lerp(a[0], b[0], u);
    out[1] = lerp(a[1], b[1], u);
    out[2] = lerp(a[2], b[2], u);
    out[3] = lerp(a[3], b[3], u);
    return normQuatArray(out, out);
  }
  const theta = Math.acos(clamp(dot, -1, 1));
  const invSin = 1 / Math.sin(theta);
  const w0 = Math.sin((1 - u) * theta) * invSin;
  const w1 = Math.sin(u * theta) * invSin;
  out[0] = w0 * a[0] + w1 * b[0];
  out[1] = w0 * a[1] + w1 * b[1];
  out[2] = w0 * a[2] + w1 * b[2];
  out[3] = w0 * a[3] + w1 * b[3];
  return normQuatArray(out, out);
}

/**
 * Computes angular velocity vector w (rad/s) from finite difference qPrev -> qCur over dt.
 */
function quatAngularVelocity(qPrev, qCur, dt, out = [0, 0, 0]) {
  if (!qPrev || !qCur || !(dt > 1e-9)) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return out;
  }
  const a = normQuatArray(qPrev, [0, 0, 0, 1]);
  const b = normQuatArray(qCur, [0, 0, 0, 1]);
  // dq = b * conj(a)
  let dx = b[3] * -a[0] + b[0] * a[3] + b[1] * -a[2] - b[2] * -a[1];
  let dy = b[3] * -a[1] - b[0] * -a[2] + b[1] * a[3] + b[2] * -a[0];
  let dz = b[3] * -a[2] + b[0] * -a[1] - b[1] * -a[0] + b[2] * a[3];
  let dw = b[3] * a[3] - b[0] * -a[0] - b[1] * -a[1] - b[2] * -a[2];
  if (dw < 0) {
    dx = -dx;
    dy = -dy;
    dz = -dz;
    dw = -dw;
  }
  const sinHalf = Math.hypot(dx, dy, dz);
  if (sinHalf < 1e-8) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return out;
  }
  const theta = 2 * Math.atan2(sinHalf, dw);
  const k = theta / (dt * sinHalf);
  out[0] = dx * k;
  out[1] = dy * k;
  out[2] = dz * k;
  return out;
}

function sameGripBinding(a, b) {
  if (!a || !b) return false;
  return a.obj === b.obj && a.anchor === b.anchor && a.hand === b.hand;
}

/**
 * Computes cephalocaudal staggered progress values for all channels at linear u in [0, 1].
 * Guarantees 0 at u = 0, 1 at u = 1, and strict cephalocaudal ordering
 * (`head > cervical > thoracic > lumbar/hips` and `head > spine > hands`) in the interior.
 */
function evalChannelProgress(u, opts) {
  const uc = clamp(u, 0, 1);
  if (opts?.stagger === false) {
    const q = minJerk(uc);
    return {
      head: q,
      cervical: q,
      thoracic: q,
      lumbar: q,
      spine: q,
      hips: q,
      hands: q,
      feet: q,
      root: q,
    };
  }
  const ch = opts?.channels || DEFAULT_CHANNELS;
  const h = ch.head || DEFAULT_CHANNELS.head;
  const c = ch.cervical || DEFAULT_CHANNELS.cervical;
  const t = ch.thoracic || DEFAULT_CHANNELS.thoracic;
  const l = ch.lumbar || DEFAULT_CHANNELS.lumbar;
  const hp = ch.hips || DEFAULT_CHANNELS.hips;
  const hd = ch.hands || DEFAULT_CHANNELS.hands;
  const ft = ch.feet || DEFAULT_CHANNELS.feet;

  const refSpan = Math.max(
    1e-4,
    (h.offset || 0) + (h.duration || 0.25),
    (c.offset || 0) + (c.duration || 0.30),
    (t.offset || 0) + (t.duration || 0.45),
    (l.offset || 0) + (l.duration || 0.55),
    (hp.offset || 0) + (hp.duration || 0.55),
    (hd.offset || 0) + (hd.duration || 0.50),
    (ft.offset || 0) + (ft.duration || 0.52),
  );
  const tau = uc * refSpan;
  const evalCh = (spec) => {
    const off = spec.offset || 0;
    const dur = Math.max(1e-4, spec.duration || 0.25);
    return minJerk(clamp((tau - off) / dur, 0, 1));
  };
  const uHead = evalCh(h);
  const uCerv = evalCh(c);
  const uThor = evalCh(t);
  const uLumb = evalCh(l);
  const uHips = evalCh(hp);
  const uHands = evalCh(hd);
  const uFeet = evalCh(ft);
  const uSpine = 0.42 * uLumb + 0.58 * uThor;
  return {
    head: uHead,
    cervical: uCerv,
    thoracic: uThor,
    lumbar: uLumb,
    spine: uSpine,
    hips: uHips,
    hands: uHands,
    feet: uFeet,
    root: minJerk(uc),
  };
}

/** Horizontal hip-to-ankle distance and ankle height of leg `i` of a pose, written into `out`. */
function legSpan(pose, i, s, ankleH, out) {
  const r = pose.root;
  const h = pose.hips;
  const f = pose.feet[i];
  const sn = Math.sin(r.yaw || 0);
  const cs = Math.cos(r.yaw || 0);
  const side = i ? 1 : -1;
  const across = (h.dx || 0) + side * RIG.hipX * s;
  const hx = (r.x || 0) + across * cs + (h.dz || 0) * sn;
  const hz = (r.z || 0) - across * sn + (h.dz || 0) * cs;
  const toeExtra = 0.073 * s;
  const p = f.pitch || 0;
  const pivot = p > 0 ? RIG.ball * s : p < 0 ? -RIG.heel * s : 0;
  const forePitch = Math.max(0, p - (f.toeBend || 0));
  const along =
    pivot - pivot * Math.cos(p) + ankleH * Math.sin(p) +
    (forePitch > 1e-6 ? toeExtra * (1 - Math.cos(forePitch)) : 0);
  const up =
    ankleH * Math.cos(p) + pivot * Math.sin(p) +
    (forePitch > 1e-6 ? toeExtra * Math.sin(forePitch) : 0);
  const ax = f.anklePos ? f.anklePos[0] : f.pos[0] + Math.sin(f.yaw || 0) * along;
  const az = f.anklePos ? f.anklePos[2] : f.pos[2] + Math.cos(f.yaw || 0) * along;
  out.level = Math.hypot(ax - hx, az - hz);
  out.ankleY = f.anklePos ? f.anklePos[1] : f.pos[1] + up;
  return out;
}

const _span = { level: 0, ankleY: 0 };

/**
 * Computes exact leg-reach ceiling for planted feet and smoothly clamps `pose.hips.dy`
 * via C2 cubic smooth-min (`sminPoly`) so planted shoes NEVER lift off the floor
 * (`soleErr <= 2 mm`) while preserving C1 boundary continuity (`kEff = k * sin(pi * envU)^2`).
 * A leg may be as straight as it already is in `like`, the pose being blended in: a walking leg lands
 * straighter than the standing margin allows, with the hip carried forward by the pelvis.
 */
function applyPelvisReachCeiling(pose, scale, figure, envU = 0.5, like = null) {
  const s = Math.max(0.1, scale);
  const standing = figure?.dims?.legStand ?? (RIG.thigh + RIG.shin) * 0.994 * s;
  const ankleH = figure?.dims?.ankle ?? RIG.ankleY * s;
  const h = pose.hips;

  let minMaxDy = Infinity;
  let anyPlanted = false;
  for (let i = 0; i < 2; i++) {
    const f = pose.feet[i];
    if (!f) continue;
    if (f.planted) anyPlanted = true;
    let reach = standing;
    if (like?.feet[i]) {
      legSpan(like, i, s, ankleH, _span);
      const rise = (like.root.y || 0) + (like.hips.dy || 0) - _span.ankleY;
      reach = Math.max(reach, Math.hypot(_span.level, rise));
    }
    legSpan(pose, i, s, ankleH, _span);
    const maxVert = Math.sqrt(Math.max(0.01 * s * s, reach * reach - _span.level * _span.level));
    const maxDy = _span.ankleY - (pose.root.y || 0) + maxVert;
    if (maxDy < minMaxDy) minMaxDy = maxDy;
  }

  if (!anyPlanted || !Number.isFinite(minMaxDy)) return;
  const kBase = 0.02 * s;
  const env = Math.sin(pi * clamp(envU, 0, 1));
  const kEff = kBase * env * env;
  h.dy = sminPoly(minMaxDy, h.dy, kEff);
}

/**
 * Computes foot positions, yaws, pitches, toeBends, planted flags, and rocker codes
 * for a transition from `feetA` to `feetB` at linear progress `u in [0, 1]`, plus
 * an optional lateral weight-shift bias `dxShift` toward the stance foot during single support.
 */
function solveTransitionFeet(outFeet, feetA, feetB, hipsA, u, opts, scale) {
  const s = Math.max(0.1, scale);
  const strategy = opts?.footStrategy ?? 'stance_transfer';
  const nearTol = (opts?.nearAlignedThreshold ?? 0.02) * s;
  const stepLift = (opts?.stepLift ?? 0.05) * s;
  const dur = Math.max(0.30, opts?.duration ?? 0.65);
  const dsMin = opts?.doubleSupportMin ?? 0.12;
  const ballZ = RIG.ball * s;
  const heelZ = RIG.heel * s;

  const gaps = [0, 0];
  const needsStep = [false, false];

  for (let i = 0; i < 2; i++) {
    const a = feetA[i];
    const b = feetB[i];
    const posGap = Math.hypot(b.pos[0] - a.pos[0], b.pos[1] - a.pos[1], b.pos[2] - a.pos[2]);
    const dyaw = Math.abs(wrapAngle((b.yaw || 0) - (a.yaw || 0)));
    const bxA = a.pos[0] + Math.sin(a.yaw || 0) * ballZ;
    const bzA = a.pos[2] + Math.cos(a.yaw || 0) * ballZ;
    const bxB = b.pos[0] + Math.sin(b.yaw || 0) * ballZ;
    const bzB = b.pos[2] + Math.cos(b.yaw || 0) * ballZ;
    const hxA = a.pos[0] - Math.sin(a.yaw || 0) * heelZ;
    const hzA = a.pos[2] - Math.cos(a.yaw || 0) * heelZ;
    const hxB = b.pos[0] - Math.sin(b.yaw || 0) * heelZ;
    const hzB = b.pos[2] - Math.cos(b.yaw || 0) * heelZ;
    const ballGap = Math.hypot(bxB - bxA, b.pos[1] - a.pos[1], bzB - bzA);
    const heelGap = Math.hypot(hxB - hxA, b.pos[1] - a.pos[1], hzB - hzA);
    const minContactGap = Math.min(posGap, ballGap);
    gaps[i] = minContactGap;
    if (strategy === 'stance_transfer') {
      needsStep[i] = minContactGap >= nearTol || (dyaw > 0.35 && Math.max(ballGap, heelGap) >= nearTol);
    }
  }

  // Helper: near-aligned planted ball-pivot blend (0.000 mm sole translation when ball matches).
  const writePinnedFoot = (i, uFoot) => {
    const a = feetA[i];
    const b = feetB[i];
    const df = outFeet[i];
    const aYaw = a.yaw || 0;
    const bYaw = b.yaw || 0;
    const yaw = lerpAngle(aYaw, bYaw, uFoot);
    const bxA = a.pos[0] + Math.sin(aYaw) * ballZ;
    const bzA = a.pos[2] + Math.cos(aYaw) * ballZ;
    const bxB = b.pos[0] + Math.sin(bYaw) * ballZ;
    const bzB = b.pos[2] + Math.cos(bYaw) * ballZ;
    const bx = lerp(bxA, bxB, uFoot);
    const bz = lerp(bzA, bzB, uFoot);
    df.pos[0] = bx - Math.sin(yaw) * ballZ;
    df.pos[1] = lerp(a.pos[1], b.pos[1], uFoot);
    df.pos[2] = bz - Math.cos(yaw) * ballZ;
    df.yaw = yaw;
    df.pitch = lerpAngle(a.pitch || 0, b.pitch || 0, uFoot);
    df.toeBend = lerp(a.toeBend || 0, b.toeBend || 0, uFoot);
    df.planted = Boolean(a.planted && b.planted);
    df.rocker = df.planted ? 2 : 0;
    df.anklePos = null;
  };

  // Helper: copy exact static foot endpoint (strictly 0.000 mm drift while planted).
  const writeExactFoot = (i, src) => {
    const df = outFeet[i];
    df.pos[0] = src.pos[0];
    df.pos[1] = src.pos[1];
    df.pos[2] = src.pos[2];
    df.yaw = src.yaw || 0;
    df.pitch = src.pitch || 0;
    df.toeBend = src.toeBend || 0;
    df.planted = Boolean(src.planted);
    df.rocker = src.rocker !== undefined ? src.rocker : (src.planted ? 2 : 0);
    df.anklePos = null;
  };

  // Helper: discrete swing arc on uStep in (0, 1) with vertical lift & trailing toeBend.
  const writeSwingFoot = (i, uStep) => {
    const a = feetA[i];
    const b = feetB[i];
    const df = outFeet[i];
    const q = minJerk(uStep);
    const arc = Math.sin(pi * uStep);
    df.pos[0] = lerp(a.pos[0], b.pos[0], q);
    df.pos[1] = lerp(a.pos[1], b.pos[1], q) + stepLift * arc;
    df.pos[2] = lerp(a.pos[2], b.pos[2], q);
    df.yaw = lerpAngle(a.yaw || 0, b.yaw || 0, q);
    // Gentle trailing heel-lift on push-off transitioning into subtle dorsiflexion before strike.
    const swingPitch = (0.16 * (1 - uStep) - 0.10 * uStep) * arc;
    df.pitch = lerpAngle(a.pitch || 0, b.pitch || 0, q) + swingPitch;
    const trailToe = 0.24 * Math.sin(pi * clamp(uStep * 1.35, 0, 1)) * (1 - uStep);
    df.toeBend = lerp(a.toeBend || 0, b.toeBend || 0, q) + trailToe;
    df.planted = false;
    df.rocker = 0;
    df.anklePos = null;
  };

  if (strategy === 'free') {
    const uF = minJerk(u);
    for (let i = 0; i < 2; i++) {
      const a = feetA[i];
      const b = feetB[i];
      const df = outFeet[i];
      df.pos[0] = lerp(a.pos[0], b.pos[0], uF);
      df.pos[1] = lerp(a.pos[1], b.pos[1], uF);
      df.pos[2] = lerp(a.pos[2], b.pos[2], uF);
      df.yaw = lerpAngle(a.yaw || 0, b.yaw || 0, uF);
      df.pitch = lerpAngle(a.pitch || 0, b.pitch || 0, uF);
      df.toeBend = lerp(a.toeBend || 0, b.toeBend || 0, uF);
      df.planted = Boolean(a.planted && b.planted && gaps[i] < 1e-4);
      df.rocker = df.planted ? 2 : 0;
      df.anklePos = null;
    }
    return 0;
  }

  if (!needsStep[0] && !needsStep[1]) {
    // Raised-cosine ease has zero endpoint velocity and 19% lower peak angular velocity than
    // minJerk, keeping ball-pivot heel arc <= 2 mm even for tall 1.92 m figures.
    const uF = 0.5 - 0.5 * Math.cos(pi * clamp(u, 0, 1));
    writePinnedFoot(0, uF);
    writePinnedFoot(1, uF);
    return 0;
  }

  // Only one foot relocates: keep the other pinned throughout while the relocating foot steps cleanly.
  if (needsStep[0] !== needsStep[1]) {
    const mover = needsStep[0] ? 0 : 1;
    const anchor = 1 - mover;
    const uF = minJerk(u);
    writePinnedFoot(anchor, uF);
    const sStart = 0.10;
    const sEnd = 0.90;
    if (u <= sStart) {
      writeExactFoot(mover, feetA[mover]);
      return 0;
    }
    if (u >= sEnd) {
      writeExactFoot(mover, feetB[mover]);
      return 0;
    }
    const uStep = (u - sStart) / (sEnd - sStart);
    writeSwingFoot(mover, uStep);
    const anchorSide = anchor ? 1 : -1;
    return anchorSide * 0.020 * s * Math.sin(pi * uStep);
  }

  // Both feet relocate: alternating discrete stance-transfer stepping with >= 0.12 s double support.
  let firstFoot;
  if (opts?.firstFoot === 0 || opts?.firstFoot === 1) {
    firstFoot = opts.firstFoot;
  } else {
    const hdx = hipsA?.dx || 0;
    if (hdx > 1e-4) firstFoot = 0; // Weight on left (+X) -> unload right (0) first
    else if (hdx < -1e-4) firstFoot = 1; // Weight on right (-X) -> unload left (1) first
    else firstFoot = gaps[1] > gaps[0] + 1e-4 ? 1 : 0;
  }
  const secondFoot = 1 - firstFoot;

  const pad = 0.12;
  const dsFrac = clamp(dsMin / dur, 0.16, 0.30);
  const stepSpan = (1 - 2 * pad - dsFrac) * 0.5;
  const s1Start = pad;
  const s1End = s1Start + stepSpan;
  const s2Start = s1End + dsFrac;
  const s2End = s2Start + stepSpan;

  let dxShift = 0;
  const amp = 0.010 * s;

  if (u <= s1Start) {
    writeExactFoot(firstFoot, feetA[firstFoot]);
    writeExactFoot(secondFoot, feetA[secondFoot]);
    const wPre = minJerk(u / s1Start);
    dxShift = (secondFoot ? 1 : -1) * amp * 0.75 * wPre;
  } else if (u < s1End) {
    const uStep1 = (u - s1Start) / (s1End - s1Start);
    writeSwingFoot(firstFoot, uStep1);
    writeExactFoot(secondFoot, feetA[secondFoot]); // Strictly pinned: 0.000 mm drift!
    dxShift = (secondFoot ? 1 : -1) * amp * (0.75 + 0.25 * Math.sin(pi * uStep1));
  } else if (u <= s2Start) {
    // Double-support overlap (>= 0.12 s): BOTH feet planted!
    writeExactFoot(firstFoot, feetB[firstFoot]);
    writeExactFoot(secondFoot, feetA[secondFoot]);
    const uDS = (u - s1End) / Math.max(1e-6, s2Start - s1End);
    const shiftSide = lerp(secondFoot ? 1 : -1, firstFoot ? 1 : -1, minJerk(uDS));
    dxShift = shiftSide * amp * 0.75;
  } else if (u < s2End) {
    const uStep2 = (u - s2Start) / (s2End - s2Start);
    writeExactFoot(firstFoot, feetB[firstFoot]); // Strictly pinned: 0.000 mm drift!
    writeSwingFoot(secondFoot, uStep2);
    dxShift = (firstFoot ? 1 : -1) * amp * (0.75 + 0.25 * Math.sin(pi * uStep2));
  } else {
    writeExactFoot(firstFoot, feetB[firstFoot]);
    writeExactFoot(secondFoot, feetB[secondFoot]);
    const wPost = 1 - minJerk((u - s2End) / Math.max(1e-6, 1 - s2End));
    dxShift = (firstFoot ? 1 : -1) * amp * 0.75 * wPost;
  }

  return dxShift;
}

// ── C2 Body-Aware Limb Clearance Mid-Key Planner ─────────────────────────────

const _bcV0 = new T.Vector3();
const _bcS0 = new T.Vector3();
const _bcE0 = new T.Vector3();
const _bcW0 = new T.Vector3();
const _bcS1 = new T.Vector3();
const _bcE1 = new T.Vector3();
const _bcW1 = new T.Vector3();
const _bcHead = new T.Vector3();
const _bcPosture = {};
const _bcSpots0 = new Float64Array(64 * 4);
const _bcSpots1 = new Float64Array(64 * 4);
const _bcLeg0 = { hip: [0, 0, 0], knee: [0, 0, 0], ankle: [0, 0, 0] };
const _bcLeg1 = { hip: [0, 0, 0], knee: [0, 0, 0], ankle: [0, 0, 0] };

const CLEARANCE_SAMPLES = Object.freeze([0.10, 0.20, 0.32, 0.44, 0.52, 0.64, 0.76, 0.86, 0.92]);

function s5(u) {
  const x = clamp(u, 0, 1);
  return x * x * x * (10 + x * (6 * x - 15));
}

function win5(u, t0, t1) {
  if (t1 <= t0 + 1e-9) return u >= t0 ? 1 : 0;
  return s5((u - t0) / (t1 - t0));
}

function bell5(u, t0 = 0, peak = 0.5, t1 = 1) {
  if (u <= t0 || u >= t1) return 0;
  if (u <= peak) return win5(u, t0, peak);
  return 1 - win5(u, peak, t1);
}

/** C2 flat-top plateau bell: 0 at u=0 & u=1 (with zero 1st & 2nd derivatives), 1 across [ramp, 1-ramp]. */
function plateauBell(u, ramp = 0.26) {
  const r = clamp(ramp, 0.08, 0.48);
  return win5(u, 0, r) * (1 - win5(u, 1 - r, 1));
}

function rootToLocal(root, pt, out) {
  const yaw = root.yaw || 0;
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  const dx = pt[0] - (root.x || 0);
  const dz = pt[2] - (root.z || 0);
  out[0] = dx * cs - dz * sn;
  out[1] = pt[1] - (root.y || 0);
  out[2] = dx * sn + dz * cs;
  return out;
}

function localToRoot(root, lx, ly, lz, out) {
  const yaw = root.yaw || 0;
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  out[0] = (root.x || 0) + lx * cs + lz * sn;
  out[1] = (root.y || 0) + ly;
  out[2] = (root.z || 0) - lx * sn + lz * cs;
  return out;
}

/**
 * Returns true when `pose` represents a seated crossed-leg posture (`crossed_knee`,
 * `ankle_on_knee`, `ankles_out`, `ankles_under`, `cross_legged`, or any lifted leg
 * crossing the sagittal midline). Pure CPU, zero allocations.
 */
export function isCrossedLegsPose(figure, pose) {
  if (!pose?.feet || pose.feet.length < 2) return false;
  const s = Math.max(0.1, figure?.dims?.scale ?? 1.0);
  const f0 = pose.feet[0];
  const f1 = pose.feet[1];
  const r = pose.root || { x: 0, y: 0, z: 0, yaw: 0 };
  const floorY = r.y || 0;

  // Only seated-height postures can have seated crossed legs (guards against mid-step walk frames)
  const hipRest = figure?.dims?.hipRest ?? 0.93 * s;
  if ((pose.hips?.dy ?? hipRest) > hipRest - 0.14 * s) return false;

  const free0 = Boolean(!f0.planted || f0.anklePos || f0.knee || (f0.pos && f0.pos[1] > floorY + 0.03 * s));
  const free1 = Boolean(!f1.planted || f1.anklePos || f1.knee || (f1.pos && f1.pos[1] > floorY + 0.03 * s));
  const cs = Math.cos(r.yaw || 0);
  const sn = Math.sin(r.yaw || 0);
  const toLocX = (pt) => (pt[0] - (r.x || 0)) * cs - (pt[2] - (r.z || 0)) * sn;

  if (figure?.legs?.length >= 2) {
    const lj0 = legJoints(figure, pose, 0, _bcLeg0);
    const lj1 = legJoints(figure, pose, 1, _bcLeg1);
    const k0x = toLocX(lj0.knee);
    const k1x = toLocX(lj1.knee);
    const a0x = toLocX(lj0.ankle);
    const a1x = toLocX(lj1.ankle);
    const a0y = lj0.ankle[1] - floorY;
    const a1y = lj1.ankle[1] - floorY;
    // Right leg (0) is -X, left leg (1) is +X. Ankles or knees crossing each other:
    if (a0x > a1x - 0.03 * s) return true;
    if (k0x > k1x - 0.02 * s) return true;
    // Lifted foot crossing midline or resting over opposite knee/thigh:
    if (free0 && (a0x > -0.02 * s || a0y > 0.18 * s)) return true;
    if (free1 && (a1x < 0.02 * s || a1y > 0.18 * s)) return true;
  }

  const p0x = toLocX(f0.pos);
  const p1x = toLocX(f1.pos);
  if (p0x > p1x - 0.03 * s) return true;
  if (free0 !== free1 && Math.abs((f0.pos[1] || 0) - (f1.pos[1] || 0)) > 0.08 * s) return true;
  return false;
}

/**
 * Classifies limb-crossing geometry between `poseA` and `poseB` in figure-local space:
 * detects back-to-front torso wraps (`behind_back <-> crossed_arms/talk/stand/hug`),
 * crossed-arm folding/unfolding, arm-to-arm crossing, low-work vertical sweeps, and
 * seated crossed legs.
 */
export function detectLimbCrossing(figure, poseA, poseB) {
  const s = Math.max(0.1, figure?.dims?.scale ?? 1.0);
  const build = figure?.build ?? 1.0;
  const torsoHalfX = 0.155 * build * s;
  const torsoFrontZ = 0.115 * build * s;
  const torsoBackZ = -0.105 * build * s;

  const locA = [[0, 0, 0], [0, 0, 0]];
  const locB = [[0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 2; i++) {
    rootToLocal(poseA.root, poseA.hands[i].pos, locA[i]);
    rootToLocal(poseB.root, poseB.hands[i].pos, locB[i]);
  }

  const hipDeltaY = Math.abs((poseB.hips?.dy || 0) - (poseA.hips?.dy || 0)) / s;
  const lowWorkSweep = hipDeltaY >= 0.14;
  const legsCrossedA = isCrossedLegsPose(figure, poseA);
  const legsCrossedB = isCrossedLegsPose(figure, poseB);

  const arms = [null, null];
  let anyArmFlag = false;

  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const ax = locA[i][0], ay = locA[i][1], az = locA[i][2];
    const bx = locB[i][0], by = locB[i][1], bz = locB[i][2];
    const backA = az < -0.04 * s && side * ax < torsoHalfX + 0.04 * s;
    const backB = bz < -0.04 * s && side * bx < torsoHalfX + 0.04 * s;
    const frontA = az > 0.02 * s;
    const frontB = bz > 0.02 * s;

    let direction = 'none';
    if (backA && !backB && (frontB || Math.hypot(bx - ax, bz - az) > 0.12 * s)) direction = 'back_to_front';
    else if (backB && !backA && (frontA || Math.hypot(bx - ax, bz - az) > 0.12 * s)) direction = 'front_to_back';

    const wrapsTorso = direction !== 'none';
    const startsCrossed = side * ax < 0.015 * s && az > 0.02 * s;
    const endsCrossed = side * bx < 0.015 * s && bz > 0.02 * s;
    const crossesMidline = (ax * bx < 0) || startsCrossed || endsCrossed;

    // Check if the straight chord in (x, z) enters the torso cylinder
    let chordNearTorso = false;
    for (let k = 1; k <= 5; k++) {
      const t = k / 6;
      const mx = lerp(ax, bx, t);
      const my = lerp(ay, by, t);
      const mz = lerp(az, bz, t);
      const hipY = lerp(poseA.hips?.dy || 0.9 * s, poseB.hips?.dy || 0.9 * s, t);
      if (my > hipY - 0.35 * s && my < hipY + 0.56 * s) {
        if (Math.abs(mx) < torsoHalfX + 0.045 * s && mz > torsoBackZ - 0.03 * s && mz < torsoFrontZ + 0.035 * s) {
          chordNearTorso = true;
          break;
        }
      }
    }

    if (wrapsTorso || startsCrossed || endsCrossed || chordNearTorso) anyArmFlag = true;
    arms[i] = {
      wrapsTorso,
      direction,
      crossesMidline,
      startsCrossed,
      endsCrossed,
      lowWorkSweep,
      chordNearTorso,
      locA: locA[i],
      locB: locB[i],
    };
  }

  // Detect whether arm 0 and arm 1 cross, are folded together in the lap, or pass close in front of the body
  const distHandsA = Math.hypot(locA[0][0] - locA[1][0], locA[0][1] - locA[1][1], locA[0][2] - locA[1][2]);
  const distHandsB = Math.hypot(locB[0][0] - locB[1][0], locB[0][1] - locB[1][1], locB[0][2] - locB[1][2]);
  const foldedLapA = distHandsA < 0.16 * s && locA[0][2] > 0.04 * s && locA[1][2] > 0.04 * s;
  const foldedLapB = distHandsB < 0.16 * s && locB[0][2] > 0.04 * s && locB[1][2] > 0.04 * s;
  const crossedPairA = (locA[0][0] > locA[1][0] - 0.06 * s && locA[0][2] > 0 && locA[1][2] > 0) || foldedLapA;
  const crossedPairB = (locB[0][0] > locB[1][0] - 0.06 * s && locB[0][2] > 0 && locB[1][2] > 0) || foldedLapB;
  let armsNearMid = false;
  for (let k = 1; k <= 5; k++) {
    const t = k / 6;
    const d = Math.hypot(
      lerp(locA[0][0], locB[0][0], t) - lerp(locA[1][0], locB[1][0], t),
      lerp(locA[0][1], locB[0][1], t) - lerp(locA[1][1], locB[1][1], t),
      lerp(locA[0][2], locB[0][2], t) - lerp(locA[1][2], locB[1][2], t),
    );
    if (d < 0.14 * s) {
      armsNearMid = true;
      break;
    }
  }
  const armsCrossEachOther = Boolean(crossedPairA || crossedPairB || (armsNearMid && (arms[0].crossesMidline || arms[1].crossesMidline)));
  const outerArmAtA = crossedPairA
    ? (foldedLapA ? (locA[0][1] >= locA[1][1] ? 0 : 1) : (locA[0][2] >= locA[1][2] ? 0 : 1))
    : -1;
  const outerArmAtB = crossedPairB
    ? (foldedLapB ? (locB[0][1] >= locB[1][1] ? 0 : 1) : (locB[0][2] >= locB[1][2] ? 0 : 1))
    : -1;

  return {
    any: Boolean(anyArmFlag || armsCrossEachOther || lowWorkSweep || legsCrossedA || legsCrossedB),
    arms,
    armsCrossEachOther,
    outerArmAtA,
    outerArmAtB,
    legsCrossedA,
    legsCrossedB,
    hipDeltaY,
  };
}

/** Measures dressed side/front/back torso envelope once per figure outline and caches it. */
function measureTorsoEnvelope(figure, outline) {
  if (outline._transTorsoDims) return outline._transTorsoDims;
  const s = Math.max(0.1, figure.dims.scale);
  const hipY = figure.dims.hipRest;
  const parentMat = figure.root.parent ? figure.root.parent.matrixWorld : null;
  const probe = (lx, ly, lz, r = 0.003 * s) => {
    if (parentMat) {
      _bcV0.set(lx, ly, lz).applyMatrix4(parentMat);
      return outline.depthXYZ(_bcV0.x, _bcV0.y, _bcV0.z, r);
    }
    return outline.depthXYZ(lx, ly, lz, r);
  };

  let sideX = 0.165 * figure.build * s;
  let frontZ = 0.12 * figure.build * s;
  let backZ = -0.11 * figure.build * s;

  const saved = figure.pose ? clonePoseFull(figure.pose) : null;
  const canon = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  restClothes(figure, () => {
    figure.applyPose(canon);
    outline.update(null, { unpressed: true });
    for (const ly of [hipY - 0.06 * s, hipY + 0.04 * s, hipY + 0.16 * s, hipY + 0.28 * s]) {
      for (const lz of [-0.04 * s, 0.02 * s, 0.08 * s]) {
        for (let x = 0.36 * s; x >= 0.11 * s; x -= 0.006 * s) {
          if (probe(x, ly, lz) > 0) {
            if (x > sideX) sideX = x;
            break;
          }
        }
      }
      for (const lx of [-0.10 * s, 0, 0.10 * s]) {
        for (let z = 0.32 * s; z >= 0.07 * s; z -= 0.006 * s) {
          if (probe(lx, ly, z) > 0) {
            if (z > frontZ) frontZ = z;
            break;
          }
        }
        for (let z = -0.32 * s; z <= -0.07 * s; z += 0.006 * s) {
          if (probe(lx, ly, z) > 0) {
            if (z < backZ) backZ = z;
            break;
          }
        }
      }
    }
    if (saved) {
      figure.applyPose(saved);
      figure.root.updateMatrixWorld(true);
    }
  });

  const dims = Object.freeze({ sideX, frontZ, backZ });
  outline._transTorsoDims = dims;
  return dims;
}

const NOOP_ARM_KEY = Object.freeze({
  active: false,
  mode: 'direct',
  xRange: Object.freeze([0, 1]),
  yRange: Object.freeze([0, 1]),
  zRange: Object.freeze([0, 1]),
  bumpWindow: Object.freeze([0, 0.5, 1]),
  dx: 0,
  dy: 0,
  dz: 0,
  dSwivel: 0,
  relaxHold: 0,
  midRoll: null,
});

const NOOP_CLEARANCE_PLAN = Object.freeze({
  active: false,
  arms: Object.freeze([NOOP_ARM_KEY, NOOP_ARM_KEY]),
  crossing: null,
  worstBodyDepth: 0,
  worstArmArmDepth: 0,
  arcExtraLength: 0,
});

/** Measures signed penetration depth (m, >0 = overlapping) between arm 0 and arm 1. */
function measureArmToArmDepth(figure, outline) {
  const s = figure.dims.scale;
  const a0 = figure.arms[0];
  const a1 = figure.arms[1];
  a0.start.getWorldPosition(_bcS0);
  a0.joint.getWorldPosition(_bcE0);
  a0.end.getWorldPosition(_bcW0);
  a1.start.getWorldPosition(_bcS1);
  a1.joint.getWorldPosition(_bcE1);
  a1.end.getWorldPosition(_bcW1);

  const rU0 = (outline.upperArmR[0][1] || 0.052) * s;
  const rF0 = (outline.forearmR[0][1] || 0.044) * s;
  const rU1 = (outline.upperArmR[1][1] || 0.052) * s;
  const rF1 = (outline.forearmR[1][1] || 0.044) * s;

  const segDepth = (p0, p1, q0, q1, radSum) => {
    const d2 = distSegmentSegmentSq(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, q0.x, q0.y, q0.z, q1.x, q1.y, q1.z);
    return radSum - Math.sqrt(Math.max(0, d2));
  };

  let worst = -Infinity;
  worst = Math.max(worst, segDepth(_bcE0, _bcW0, _bcE1, _bcW1, rF0 + rF1));
  worst = Math.max(worst, segDepth(_bcE0, _bcW0, _bcS1, _bcE1, rF0 + rU1));
  worst = Math.max(worst, segDepth(_bcS0, _bcE0, _bcE1, _bcW1, rU0 + rF1));

  // Hand spheres against opposite forearm & hand spheres
  const n0 = handSpheresOf(figure, 0, null, _bcSpots0, 0, s, 0.004);
  const n1 = handSpheresOf(figure, 1, null, _bcSpots1, 0, s, 0.004);
  for (let i = 0; i < n0; i++) {
    const o0 = i * 4;
    const x0 = _bcSpots0[o0], y0 = _bcSpots0[o0 + 1], z0 = _bcSpots0[o0 + 2], r0 = _bcSpots0[o0 + 3];
    const dF1 = Math.sqrt(Math.max(0, distSegmentSegmentSq(x0, y0, z0, x0, y0, z0, _bcE1.x, _bcE1.y, _bcE1.z, _bcW1.x, _bcW1.y, _bcW1.z)));
    worst = Math.max(worst, r0 + rF1 - dF1);
    for (let j = 0; j < n1; j++) {
      const o1 = j * 4;
      const d = Math.hypot(x0 - _bcSpots1[o1], y0 - _bcSpots1[o1 + 1], z0 - _bcSpots1[o1 + 2]);
      worst = Math.max(worst, r0 + _bcSpots1[o1 + 3] - d);
    }
  }
  for (let j = 0; j < n1; j++) {
    const o1 = j * 4;
    const x1 = _bcSpots1[o1], y1 = _bcSpots1[o1 + 1], z1 = _bcSpots1[o1 + 2], r1 = _bcSpots1[o1 + 3];
    const dF0 = Math.sqrt(Math.max(0, distSegmentSegmentSq(x1, y1, z1, x1, y1, z1, _bcE0.x, _bcE0.y, _bcE0.z, _bcW0.x, _bcW0.y, _bcW0.z)));
    worst = Math.max(worst, r1 + rF0 - dF0);
  }
  return worst;
}

/** Measures signed penetration depth (m, >0 = overlapping) of arm `i` against the figure's head/neck. */
function measureArmToHeadDepth(figure, outline, i) {
  const s = figure.dims.scale;
  const arm = figure.arms[i];
  arm.joint.getWorldPosition(_bcE0);
  arm.end.getWorldPosition(_bcW0);
  figure.head.getWorldPosition(_bcHead);
  _bcHead.y += 0.08 * s;
  const rHead = 0.115 * s;
  const rF = (outline.forearmR[i][2] || 0.040) * s;
  const dF = Math.sqrt(Math.max(0, distSegmentSegmentSq(_bcE0.x, _bcE0.y, _bcE0.z, _bcW0.x, _bcW0.y, _bcW0.z, _bcHead.x, _bcHead.y, _bcHead.z, _bcHead.x, _bcHead.y, _bcHead.z)));
  let worst = rHead + rF - dF;
  const n = handSpheresOf(figure, i, null, _bcSpots0, 0, s, 0.004);
  for (let k = 0; k < n; k++) {
    const o = k * 4;
    const d = Math.hypot(_bcSpots0[o] - _bcHead.x, _bcSpots0[o + 1] - _bcHead.y, _bcSpots0[o + 2] - _bcHead.z);
    worst = Math.max(worst, rHead + _bcSpots0[o + 3] - d);
  }
  return worst;
}

/**
 * Evaluates a single arm's C2 body-aware clearance curve in root-local coordinates.
 * Guarantees exact endpoint matching at `uArm = 0` and `uArm = 1` with zero velocity
 * and zero acceleration at both endpoints (`win5` and `bell5`).
 */
function evalArmWithClearanceKey(lax, lay, laz, lbx, lby, lbz, uArm, armKey, outLoc) {
  if (!armKey || !armKey.active) {
    outLoc[0] = lerp(lax, lbx, uArm);
    outLoc[1] = lerp(lay, lby, uArm);
    outLoc[2] = lerp(laz, lbz, uArm);
    return 0;
  }
  const wx = win5(uArm, armKey.xRange[0], armKey.xRange[1]);
  const wy = win5(uArm, armKey.yRange[0], armKey.yRange[1]);
  const wz = win5(uArm, armKey.zRange[0], armKey.zRange[1]);
  const bump = armKey.plateauRamp
    ? plateauBell(uArm, armKey.plateauRamp)
    : bell5(uArm, armKey.bumpWindow[0], armKey.bumpWindow[1], armKey.bumpWindow[2]);
  outLoc[0] = lerp(lax, lbx, wx) + armKey.dx * bump;
  outLoc[1] = lerp(lay, lby, wy) + armKey.dy * bump;
  outLoc[2] = lerp(laz, lbz, wz) + armKey.dz * bump;
  return bump;
}

/** Builds a fast deterministic cache key from endpoint poses (100% independent of evaluation order). */
function clearanceCacheKey(poseA, poseB, opts) {
  const q = (v) => Math.round((v || 0) * 1000);
  const lA0 = rootToLocal(poseA.root, poseA.hands[0].pos, [0, 0, 0]);
  const lA1 = rootToLocal(poseA.root, poseA.hands[1].pos, [0, 0, 0]);
  const lB0 = rootToLocal(poseB.root, poseB.hands[0].pos, [0, 0, 0]);
  const lB1 = rootToLocal(poseB.root, poseB.hands[1].pos, [0, 0, 0]);
  return [
    q(poseA.hips?.dy), q(poseB.hips?.dy),
    q(poseA.spine?.pitch), q(poseB.spine?.pitch),
    q(lA0[0]), q(lA0[1]), q(lA0[2]), q(poseA.hands[0].swivel),
    q(lA1[0]), q(lA1[1]), q(lA1[2]), q(poseA.hands[1].swivel),
    q(lB0[0]), q(lB0[1]), q(lB0[2]), q(poseB.hands[0].swivel),
    q(lB1[0]), q(lB1[1]), q(lB1[2]), q(poseB.hands[1].swivel),
    opts?.stagger === false ? 0 : 1,
    opts?.footStrategy || 's',
  ].join(',');
}

/**
 * Plans body-aware C2 raised & widened clearance mid-keys for a transition `poseA -> poseB`,
 * tested directly against `bodyOutlineOf(figure)` / `armDepth()`, arm-to-arm segment clearance,
 * head clearance, and `readArmPosture()`.
 *
 * Returns a frozen no-op plan (`active: false`) whenever direct interpolation is already clean,
 * so existing clean blends remain bit-identical.
 */
export function planBodyClearanceKey(figure, poseA, poseB, opts = {}) {
  if (!figure?.root || !Array.isArray(figure.arms) || !poseA?.hands || !poseB?.hands) {
    return NOOP_CLEARANCE_PLAN;
  }

  // Deterministic per-figure LRU cache when no custom evalBasePose is supplied
  const useCache = !opts.evalBasePose && !opts.noCache;
  let cacheKey = null;
  if (useCache) {
    if (!figure._transitionClearanceCache) figure._transitionClearanceCache = new Map();
    cacheKey = clearanceCacheKey(poseA, poseB, opts);
    const hit = figure._transitionClearanceCache.get(cacheKey);
    if (hit) return hit;
  }

  const s = Math.max(0.1, figure.dims?.scale ?? opts.scale ?? 1.0);
  const swSign = (figure.standingSwivel ?? -0.72) > -0.5 ? 1 : -1;
  const cross = detectLimbCrossing(figure, poseA, poseB);
  const outline = bodyOutlineOf(figure);
  const torso = measureTorsoEnvelope(figure, outline);
  const probeBuf = createPoseBuffer();
  const saved = figure.pose ? clonePoseFull(figure.pose) : null;

  // Build base body pose at sample u without clearance (for deterministic body-outline probing)
  const evalBase = opts.evalBasePose || ((u) => blendPoseSmart(poseA, poseB, u, {
    ...opts,
    figure,
    scale: s,
    bodyClearance: false,
    clearancePlan: NOOP_CLEARANCE_PLAN,
    out: probeBuf,
  }));

  const endBodyA = [0, 0];
  const endBodyB = [0, 0];
  let endHeadA = 0;
  let endHeadB = 0;

  const evalCandidate = (plan) => {
    let worstBody = -Infinity;
    let worstArm = -Infinity;
    let worstHead = -Infinity;
    let worstArmBody = [-Infinity, -Infinity];
    let worstBodyExcess = [0, 0];
    let worstHeadExcess = 0;
    let worstPosturePen = 0;
    let worstResidual = 0;

    for (let si = 0; si < CLEARANCE_SAMPLES.length; si++) {
      const u = CLEARANCE_SAMPLES[si];
      const p = evalBase(u);
      const w = evalChannelProgress(u, opts);
      const uArm = opts.evalBasePose ? u : w.hands;
      applyClearanceToHands(p, poseA, poseB, uArm, plan, s);
      figure.applyPose(p);
      outline.update(null, { unpressed: true });

      const d0 = armDepth(figure, 0, { outline, includeHand: true, from06: true, signed: true, skipUpdate: true });
      const d1 = armDepth(figure, 1, { outline, includeHand: true, from06: true, signed: true, skipUpdate: true });
      if (d0 > worstArmBody[0]) worstArmBody[0] = d0;
      if (d1 > worstArmBody[1]) worstArmBody[1] = d1;
      if (d0 > worstBody) worstBody = d0;
      if (d1 > worstBody) worstBody = d1;

      const maxEnd0 = Math.max(0, endBodyA[0], endBodyB[0]);
      const maxEnd1 = Math.max(0, endBodyA[1], endBodyB[1]);
      const lim0 = maxEnd0 > 0.004 * s ? maxEnd0 + 0.004 * s : -0.002 * s;
      const lim1 = maxEnd1 > 0.004 * s ? maxEnd1 + 0.004 * s : -0.002 * s;
      const ex0 = Math.max(0, d0 - lim0);
      const ex1 = Math.max(0, d1 - lim1);
      if (ex0 > worstBodyExcess[0]) worstBodyExcess[0] = ex0;
      if (ex1 > worstBodyExcess[1]) worstBodyExcess[1] = ex1;

      const dAA = measureArmToArmDepth(figure, outline);
      if (dAA > worstArm) worstArm = dAA;

      const dH0 = measureArmToHeadDepth(figure, outline, 0);
      const dH1 = measureArmToHeadDepth(figure, outline, 1);
      const dH = Math.max(dH0, dH1);
      if (dH > worstHead) worstHead = dH;
      const maxEndH = Math.max(0, endHeadA, endHeadB);
      const limH = maxEndH > 0.004 * s ? maxEndH + 0.004 * s : -0.003 * s;
      const exH = Math.max(0, dH - limH);
      if (exH > worstHeadExcess) worstHeadExcess = exH;

      for (let i = 0; i < 2; i++) {
        readArmPosture(figure, i, _bcPosture);
        const overAbd = Math.max(0, (_bcPosture.abduction || 0) - 46);
        const overBeh = Math.max(0, (_bcPosture.behind || 0) - (ARM_POSTURE_LIMITS.behind + 0.02));
        const insideOut = _bcPosture.drawnIn > 0.44 && _bcPosture.goesOut > 0.24 ? 1 : 0;
        worstPosturePen = Math.max(worstPosturePen, overAbd * 0.002 + overBeh * 0.5 + insideOut * 0.04);
        worstResidual = Math.max(worstResidual, Math.max(0, (figure.state?.hands?.[i]?.residual || 0) - 0.004));
      }
    }

    const bodyPen = Math.max(worstBodyExcess[0], worstBodyExcess[1]);
    const armPen = Math.max(0, worstArm + 0.012 * s);
    const headPen = worstHeadExcess;
    const clean = bodyPen <= 1e-6 && armPen <= 1e-6 && headPen <= 1e-6 && worstResidual <= 0.004;
    const cost = bodyPen * 2400 + armPen * 2800 + headPen * 2000 + worstPosturePen * 400 + worstResidual * 1200 + (plan.arcExtraLength || 0) * 6;
    return { clean, cost, worstBody, worstArm, worstHead, worstArmBody, worstBodyExcess, worstPosturePen, worstResidual };
  };

  let result = NOOP_CLEARANCE_PLAN;

  restClothes(figure, () => {
    // Measure endpoint baselines so naturally touching endpoints (e.g. cup at mouth) don't trigger false excursions
    figure.applyPose(poseA);
    outline.update(null, { unpressed: true });
    for (let i = 0; i < 2; i++) {
      endBodyA[i] = armDepth(figure, i, { outline, includeHand: true, from06: true, signed: true, skipUpdate: true });
      endHeadA = Math.max(endHeadA, measureArmToHeadDepth(figure, outline, i));
    }
    figure.applyPose(poseB);
    outline.update(null, { unpressed: true });
    for (let i = 0; i < 2; i++) {
      endBodyB[i] = armDepth(figure, i, { outline, includeHand: true, from06: true, signed: true, skipUpdate: true });
      endHeadB = Math.max(endHeadB, measureArmToHeadDepth(figure, outline, i));
    }

    // 1. Check unperturbed direct interpolation first (zero perturbation when already clean!)
    const baseEval = evalCandidate(NOOP_CLEARANCE_PLAN);
    const directClean =
      baseEval.worstBodyExcess[0] <= 0.003 * s &&
      baseEval.worstBodyExcess[1] <= 0.003 * s &&
      baseEval.worstArm <= 0.002 * s &&
      baseEval.clean &&
      !cross.arms[0].wrapsTorso &&
      !cross.arms[1].wrapsTorso &&
      !cross.armsCrossEachOther;

    if (directClean || (
      baseEval.worstBodyExcess[0] <= 0.004 * s &&
      baseEval.worstBodyExcess[1] <= 0.004 * s &&
      baseEval.worstArm <= 0.002 * s &&
      !cross.arms[0].wrapsTorso &&
      !cross.arms[1].wrapsTorso &&
      !cross.armsCrossEachOther
    )) {
      result = NOOP_CLEARANCE_PLAN;
    } else {
      // Build structured C2 candidate clearance mid-keys tailored to the detected geometry
      const makeArmKey = (i, { outExtra = 0.12, dy = 0, dz = 0, dSw = 0, wrapMode = null, isOuter = false, staggerRole = 'none' }) => {
        const side = i ? 1 : -1;
        const aInfo = cross.arms[i];
        const ax = aInfo.locA[0];
        const bx = aInfo.locB[0];
        const midX = 0.5 * (ax + bx);
        const wantSideX = side * (torso.sideX + outExtra * s);

        if (wrapMode === 'back_to_front') {
          // Sweep laterally outward around own hip/waist FIRST, move forward while clear, then cross in front
          const targetMidX = wantSideX;
          const dx = targetMidX - ax;
          let xRange = [0.46, 1.0];
          let zRange = [0.16, 0.78];
          let bumpWindow = [0.0, 0.46, 1.0];
          let dzEff = dz;
          if (aInfo.endsCrossed || staggerRole === 'fold_outer' || staggerRole === 'fold_inner') {
            if (isOuter || staggerRole === 'fold_outer') {
              xRange = [0.54, 1.0];
              zRange = [0.18, 0.78];
              bumpWindow = [0.0, 0.48, 0.97];
              dzEff = Math.max(dz, 0.085 * s);
            } else {
              xRange = [0.40, 0.88];
              zRange = [0.14, 0.68];
              bumpWindow = [0.0, 0.38, 0.84];
              dzEff = Math.max(dz * 0.4, 0.02 * s);
            }
          }
          return Object.freeze({
            active: true,
            mode: 'wrap_around',
            xRange: Object.freeze(xRange),
            yRange: Object.freeze([0.16, 0.96]),
            zRange: Object.freeze(zRange),
            bumpWindow: Object.freeze(bumpWindow),
            dx,
            dy: Math.min(dy, 0.04 * s),
            dz: dzEff,
            dSwivel: 0,
            midSwivel: (figure.standingSwivel ?? -0.08) + 0.34,
            relaxHold: 0.70,
            midRoll: null,
          });
        }

        if (wrapMode === 'front_to_back') {
          // Exact mirror: unfold/widen outward in front FIRST, sweep backward while clear of coat, then clasp behind back
          const targetMidX = wantSideX;
          const dx = targetMidX - bx;
          let xRange = [0.0, 0.54];
          let zRange = [0.22, 0.84];
          let bumpWindow = [0.0, 0.54, 1.0];
          let dzEff = dz;
          if (aInfo.startsCrossed || staggerRole === 'peel_outer' || staggerRole === 'peel_inner') {
            if (isOuter || staggerRole === 'peel_outer') {
              xRange = [0.0, 0.46];
              zRange = [0.22, 0.82];
              bumpWindow = [0.06, 0.54, 1.0];
              dzEff = Math.max(dz, 0.08 * s);
            } else {
              xRange = [0.12, 0.60];
              zRange = [0.32, 0.86];
              bumpWindow = [0.16, 0.62, 1.0];
              dzEff = Math.max(dz * 0.4, 0.02 * s);
            }
          }
          return Object.freeze({
            active: true,
            mode: 'wrap_around',
            xRange: Object.freeze(xRange),
            yRange: Object.freeze([0.16, 0.96]),
            zRange: Object.freeze(zRange),
            bumpWindow: Object.freeze(bumpWindow),
            dx,
            dy: Math.min(dy, 0.04 * s),
            dz: dzEff,
            dSwivel: 0,
            midSwivel: (figure.standingSwivel ?? -0.08) + 0.34,
            relaxHold: 0.70,
            midRoll: null,
          });
        }

        if (staggerRole === 'peel_outer' || staggerRole === 'peel_inner') {
          const outer = staggerRole === 'peel_outer';
          const outPush = Math.max(0, side * (wantSideX - midX));
          return Object.freeze({
            active: true,
            mode: 'uncross_fold',
            xRange: Object.freeze(outer ? [0.0, 0.76] : [0.20, 1.0]),
            yRange: Object.freeze(outer ? [0.0, 0.80] : [0.16, 1.0]),
            zRange: Object.freeze(outer ? [0.0, 0.78] : [0.18, 1.0]),
            bumpWindow: Object.freeze(outer ? [0.0, 0.36, 0.88] : [0.14, 0.58, 1.0]),
            dx: side * outPush,
            dy: outer ? dy + 0.025 * s : dy - 0.015 * s,
            dz: outer ? Math.max(dz, 0.09 * s) : Math.max(dz * 0.35, 0.02 * s),
            dSwivel: swSign * dSw,
            relaxHold: 0,
            midRoll: null,
          });
        }

        if (staggerRole === 'fold_outer' || staggerRole === 'fold_inner') {
          const outer = staggerRole === 'fold_outer';
          const outPush = Math.max(0, side * (wantSideX - midX));
          return Object.freeze({
            active: true,
            mode: 'uncross_fold',
            xRange: Object.freeze(outer ? [0.22, 1.0] : [0.0, 0.78]),
            yRange: Object.freeze(outer ? [0.18, 1.0] : [0.0, 0.82]),
            zRange: Object.freeze(outer ? [0.14, 0.94] : [0.0, 0.78]),
            bumpWindow: Object.freeze(outer ? [0.14, 0.58, 1.0] : [0.0, 0.38, 0.88]),
            dx: side * outPush,
            dy: outer ? dy + 0.025 * s : dy - 0.015 * s,
            dz: outer ? Math.max(dz, 0.09 * s) : Math.max(dz * 0.35, 0.02 * s),
            dSwivel: swSign * dSw,
            relaxHold: 0,
            midRoll: null,
          });
        }

        // General raised/widened arc clearance around thighs, knees, torso, or coat hem
        const needOut = Math.max(0, side * (wantSideX - midX));
        const dx = side * Math.max(needOut, outExtra * 0.65 * s);
        const sepY = opts.noStaggerFold && cross.armsCrossEachOther ? (isOuter ? 0.056 * s : 0.024 * s) : 0;
        const sepZ = opts.noStaggerFold && cross.armsCrossEachOther ? (isOuter ? 0.056 * s : 0.016 * s) : 0;
        return Object.freeze({
          active: true,
          mode: 'arc',
          xRange: Object.freeze([0, 1]),
          yRange: Object.freeze([0, 1]),
          zRange: Object.freeze([0, 1]),
          bumpWindow: Object.freeze([0, 0.5, 1]),
          plateauRamp: opts.usePlateau ? (opts.plateauRamp ?? 0.14) : 0,
          dx,
          dy: dy + sepY,
          dz: dz + sepZ,
          dSwivel: swSign * dSw,
          relaxHold: 0,
          midRoll: null,
        });
      };

      // Decide structural role for each arm
      const roleOf = (i) => {
        const a = cross.arms[i];
        if (a.wrapsTorso) {
          let role = 'none';
          let isOuter = false;
          if (a.direction === 'back_to_front' && cross.outerArmAtB >= 0) {
            isOuter = cross.outerArmAtB === i;
            role = isOuter ? 'fold_outer' : 'fold_inner';
          } else if (a.direction === 'front_to_back' && cross.outerArmAtA >= 0) {
            isOuter = cross.outerArmAtA === i;
            role = isOuter ? 'peel_outer' : 'peel_inner';
          }
          return { wrapMode: a.direction, isOuter, staggerRole: role };
        }
        if (opts.noStaggerFold) {
          const outerIdx = cross.outerArmAtA >= 0 ? cross.outerArmAtA : cross.outerArmAtB;
          return { wrapMode: null, isOuter: outerIdx === i, staggerRole: 'none' };
        }
        if (cross.outerArmAtA >= 0 && cross.outerArmAtB < 0) {
          return { wrapMode: null, isOuter: cross.outerArmAtA === i, staggerRole: cross.outerArmAtA === i ? 'peel_outer' : 'peel_inner' };
        }
        if (cross.outerArmAtB >= 0 && cross.outerArmAtA < 0) {
          return { wrapMode: null, isOuter: cross.outerArmAtB === i, staggerRole: cross.outerArmAtB === i ? 'fold_outer' : 'fold_inner' };
        }
        if (cross.armsCrossEachOther) {
          const outerIdx = cross.outerArmAtA >= 0 ? cross.outerArmAtA : (cross.outerArmAtB >= 0 ? cross.outerArmAtB : 0);
          return { wrapMode: null, isOuter: i === outerIdx, staggerRole: i === outerIdx ? 'peel_outer' : 'peel_inner' };
        }
        return { wrapMode: null, isOuter: false, staggerRole: 'none' };
      };

      const r0 = roleOf(0);
      const r1 = roleOf(1);
      const needArm0 = baseEval.worstBodyExcess[0] > 0.002 * s || cross.arms[0].wrapsTorso || cross.armsCrossEachOther;
      const needArm1 = baseEval.worstBodyExcess[1] > 0.002 * s || cross.arms[1].wrapsTorso || cross.armsCrossEachOther;

      // Escalating candidate grid ordered from most economical/natural to highest clearance
      const candidates = opts.seatedLegSweep
        ? [
            { outExtra: 0.12, dy: 0.12 * s, dz: 0.02 * s, dSw: 0.22 },
            { outExtra: 0.16, dy: 0.16 * s, dz: 0.04 * s, dSw: 0.32 },
            { outExtra: 0.20, dy: 0.20 * s, dz: 0.06 * s, dSw: 0.42 },
            { outExtra: 0.24, dy: 0.24 * s, dz: 0.08 * s, dSw: 0.52 },
            { outExtra: 0.28, dy: 0.28 * s, dz: 0.10 * s, dSw: 0.60 },
            { outExtra: 0.22, dy: 0.18 * s, dz: -0.04 * s, dSw: 0.45 },
          ]
        : [
            { outExtra: 0.09, dy: 0.02 * s, dz: 0.04 * s, dSw: 0.14 },
            { outExtra: 0.12, dy: 0.04 * s, dz: 0.06 * s, dSw: 0.22 },
            { outExtra: 0.14, dy: 0.06 * s, dz: 0.09 * s, dSw: 0.28 },
            { outExtra: 0.16, dy: 0.03 * s, dz: 0.11 * s, dSw: 0.34 },
            { outExtra: 0.18, dy: 0.08 * s, dz: 0.13 * s, dSw: 0.40 },
            { outExtra: 0.20, dy: 0.12 * s, dz: 0.15 * s, dSw: 0.48 },
            { outExtra: 0.22, dy: 0.06 * s, dz: 0.18 * s, dSw: 0.56 },
            { outExtra: 0.26, dy: 0.14 * s, dz: 0.20 * s, dSw: 0.64 },
            { outExtra: 0.30, dy: 0.12 * s, dz: 0.24 * s, dSw: 0.72 },
          ];

      let bestPlan = NOOP_CLEARANCE_PLAN;
      let bestEval = baseEval;

      for (let ci = 0; ci < candidates.length; ci++) {
        const c = candidates[ci];
        const k0 = needArm0 ? makeArmKey(0, { ...c, ...r0 }) : NOOP_ARM_KEY;
        const k1 = needArm1 ? makeArmKey(1, { ...c, ...r1 }) : NOOP_ARM_KEY;
        const candPlan = Object.freeze({
          active: k0.active || k1.active,
          arms: Object.freeze([k0, k1]),
          crossing: cross,
          worstBodyDepth: 0,
          worstArmArmDepth: 0,
          arcExtraLength: Math.max(
            k0.active ? Math.hypot(k0.dx, k0.dy, k0.dz) : 0,
            k1.active ? Math.hypot(k1.dx, k1.dy, k1.dz) : 0,
          ),
        });
        const ev = evalCandidate(candPlan);
        // Prefer clean candidates, then lowest cost + minimal unnecessary excursion
        const totalScore = ev.cost + ci * 0.4;
        const bestScore = bestEval.cost;
        if ((ev.clean && !bestEval.clean) || (ev.clean === bestEval.clean && totalScore < bestScore)) {
          bestEval = ev;
          bestPlan = Object.freeze({
            ...candPlan,
            worstBodyDepth: ev.worstBody,
            worstArmArmDepth: ev.worstArm,
          });
        }
        if (ev.clean) break;
      }

      // If one arm still has residual body contact (e.g. heavy overcoat or low-work thigh), refine per-arm independently
      if (!bestEval.clean) {
        const armsOut = [bestPlan.arms[0], bestPlan.arms[1]];
        for (let i = 0; i < 2; i++) {
          if (bestEval.worstArmBody[i] <= -0.002 * s && bestEval.worstArm <= -0.003 * s) continue;
          const rI = i === 0 ? r0 : r1;
          for (const extra of [
            { outExtra: 0.24, dy: 0.14 * s, dz: 0.18 * s, dSw: 0.55 },
            { outExtra: 0.28, dy: 0.16 * s, dz: 0.22 * s, dSw: 0.65 },
            { outExtra: 0.26, dy: -0.04 * s, dz: 0.24 * s, dSw: 0.70 },
            { outExtra: 0.30, dy: 0.08 * s, dz: 0.26 * s, dSw: 0.78 },
          ]) {
            const testArms = [armsOut[0], armsOut[1]];
            testArms[i] = makeArmKey(i, { ...extra, ...rI });
            const testPlan = Object.freeze({
              active: true,
              arms: Object.freeze(testArms),
              crossing: cross,
              worstBodyDepth: 0,
              worstArmArmDepth: 0,
              arcExtraLength: Math.max(
                testArms[0].active ? Math.hypot(testArms[0].dx, testArms[0].dy, testArms[0].dz) : 0,
                testArms[1].active ? Math.hypot(testArms[1].dx, testArms[1].dy, testArms[1].dz) : 0,
              ),
            });
            const ev = evalCandidate(testPlan);
            if ((ev.clean && !bestEval.clean) || ev.cost < bestEval.cost - 1e-4) {
              bestEval = ev;
              armsOut[i] = testArms[i];
              bestPlan = Object.freeze({
                ...testPlan,
                worstBodyDepth: ev.worstBody,
                worstArmArmDepth: ev.worstArm,
              });
            }
            if (ev.clean) break;
          }
        }
      }

      result = bestPlan;
    }

    if (saved) {
      figure.applyPose(saved);
      figure.root.updateMatrixWorld(true);
    }
  });

  if (useCache && cacheKey) {
    if (figure._transitionClearanceCache.size > 64) {
      figure._transitionClearanceCache.clear();
    }
    figure._transitionClearanceCache.set(cacheKey, result);
  }
  return result;
}

const _locA = [0, 0, 0];
const _locB = [0, 0, 0];
const _locO = [0, 0, 0];

/**
 * Applies a planned C2 body-clearance mid-key directly to `out.hands[0..1]` in root-local
 * space, preserving exact endpoints at `uArm = 0` and `uArm = 1` and relaxing locked wrist
 * quaternions smoothly mid-sweep during wide torso wrap-arounds to keep wrist angular rate low.
 */
function applyClearanceToHands(out, poseA, poseB, uArm, plan, scale) {
  if (!plan || !plan.active) return;
  for (let i = 0; i < 2; i++) {
    const key = plan.arms[i];
    if (!key || !key.active) continue;
    const ha = poseA.hands[i];
    const hb = poseB.hands[i];
    const dh = out.hands[i];

    rootToLocal(poseA.root, ha.pos, _locA);
    rootToLocal(poseB.root, hb.pos, _locB);
    const bump = evalArmWithClearanceKey(_locA[0], _locA[1], _locA[2], _locB[0], _locB[1], _locB[2], uArm, key, _locO);
    localToRoot(out.root, _locO[0], _locO[1], _locO[2], dh.pos);

    if (key.midSwivel != null) {
      const swW = key.mode === 'uncross_fold' ? plateauBell(uArm, 0.20) : bump;
      dh.swivel = lerp(lerp(ha.swivel ?? 0, hb.swivel ?? 0, uArm), key.midSwivel, swW);
    } else if (key.dSwivel) {
      const swW = key.mode === 'uncross_fold' ? plateauBell(uArm, 0.20) : bump;
      dh.swivel = lerp(ha.swivel ?? 0, hb.swivel ?? 0, uArm) + key.dSwivel * swW;
    }
    // During wide torso wrap-arounds or uncross sweeps, gently relax locked wrist hold in the middle
    // so palms glide naturally alongside the coat without spiking wrist angular velocity.
    if (key.relaxHold > 0 && dh.hold > 0) {
      const relaxW = bell5(uArm, 0.08, 0.50, 0.92);
      dh.hold = clamp(dh.hold * (1 - key.relaxHold * relaxW), 0, 1);
      if (key.midRoll != null) {
        dh.roll = lerpAngle(dh.roll, key.midRoll, key.relaxHold * relaxW);
      }
    }
    void scale;
  }
}

// ── BlendPoseSmart ───────────────────────────────────────────────────────────

/**
 * Biomechanically rigorous pose blend with:
 * - Materialized White & Panjabi 3-bone `spineDistribution` (zero 1-frame snap)
 * - Smooth one-sided `hand.floor` ramp (`lerp(b.floor - 0.25*s, b.floor, uArm)`)
 * - Full shortest-arc angle wrapping on every rotational DOF
 * - Body-aware C2 raised & widened limb clearance mid-keys (`planBodyClearanceKey`)
 * - Foot-locking (ball-pivot) and alternating discrete `stance_transfer` stepping
 * - C2 cubic smooth-min pelvis height ceiling (`soleErr <= 2 mm`)
 * - Cephalocaudal channel stagger (`head -> cervical -> thoracic -> lumbar/hips -> hands`)
 */
export function blendPoseSmart(poseA, poseB, u, opts = {}) {
  const out = opts.out || createPoseBuffer();
  const uc = clamp(u, 0, 1);

  if (uc <= 0) return clonePoseInto(out, poseA);
  if (uc >= 1) return clonePoseInto(out, poseB);

  const s = Math.max(0.1, opts.scale ?? opts.figure?.dims?.scale ?? 1.0);
  const w = evalChannelProgress(uc, opts);

  // Root
  out.root.x = lerp(poseA.root.x || 0, poseB.root.x || 0, w.root);
  out.root.y = lerp(poseA.root.y || 0, poseB.root.y || 0, w.root);
  out.root.z = lerp(poseA.root.z || 0, poseB.root.z || 0, w.root);
  out.root.yaw = lerpAngle(poseA.root.yaw || 0, poseB.root.yaw || 0, w.root);

  // Feet (near-aligned ball-pivot OR alternating discrete stance_transfer steps)
  const dxStepShift = solveTransitionFeet(out.feet, poseA.feet, poseB.feet, poseA.hips, uc, opts, s);
  const footPool = out._pool || null;
  for (let i = 0; i < 2; i++) {
    const fa = poseA.feet[i];
    const fb = poseB.feet[i];
    const fo = out.feet[i];
    if (fa.anklePos || fb.anklePos || fa.knee || fb.knee || fa.quat || fb.quat || 'knee' in fo || 'quat' in fo || '_ankleOff' in fo) {
      blendFreeFootExtras(fa, fb, poseA.root.yaw || 0, poseB.root.yaw || 0, i, w.feet, fo, footPool);
    }
  }

  // Hips
  out.hips.dx = lerp(poseA.hips.dx || 0, poseB.hips.dx || 0, w.hips) + dxStepShift;
  out.hips.dy = lerp(poseA.hips.dy || 0, poseB.hips.dy || 0, w.hips);
  out.hips.dz = lerp(poseA.hips.dz || 0, poseB.hips.dz || 0, w.hips);
  out.hips.pitch = lerpAngle(poseA.hips.pitch || 0, poseB.hips.pitch || 0, w.hips);
  out.hips.yaw = lerpAngle(poseA.hips.yaw || 0, poseB.hips.yaw || 0, w.hips);
  out.hips.roll = lerpAngle(poseA.hips.roll || 0, poseB.hips.roll || 0, w.hips);

  // Smooth-min pelvis height ceiling so planted soles never lift off the floor
  if (!opts.skipPelvisClamp) {
    applyPelvisReachCeiling(out, s, opts.figure, uc);
  }

  // Spine + Materialized 3-bone White & Panjabi spineDistribution (Fix 1)
  out.spine.pitch = lerpAngle(poseA.spine?.pitch || 0, poseB.spine?.pitch || 0, w.spine);
  out.spine.yaw = lerpAngle(poseA.spine?.yaw || 0, poseB.spine?.yaw || 0, w.spine);
  out.spine.roll = lerpAngle(poseA.spine?.roll || 0, poseB.spine?.roll || 0, w.spine);

  const distA = materializeSpineDistribution(poseA);
  const distB = materializeSpineDistribution(poseB);
  const sd = out._pool
    ? out._pool.spineDistribution
    : {
        lumbar: { pitch: 0, yaw: 0, roll: 0 },
        thoracic: { pitch: 0, yaw: 0, roll: 0 },
        cervical: { pitch: 0, yaw: 0, roll: 0 },
      };
  sd.lumbar.pitch = lerpAngle(distA.lumbar.pitch, distB.lumbar.pitch, w.lumbar);
  sd.lumbar.yaw = lerpAngle(distA.lumbar.yaw, distB.lumbar.yaw, w.lumbar);
  sd.lumbar.roll = lerpAngle(distA.lumbar.roll, distB.lumbar.roll, w.lumbar);
  sd.thoracic.pitch = lerpAngle(distA.thoracic.pitch, distB.thoracic.pitch, w.thoracic);
  sd.thoracic.yaw = lerpAngle(distA.thoracic.yaw, distB.thoracic.yaw, w.thoracic);
  sd.thoracic.roll = lerpAngle(distA.thoracic.roll, distB.thoracic.roll, w.thoracic);
  sd.cervical.pitch = lerpAngle(distA.cervical.pitch, distB.cervical.pitch, w.cervical);
  sd.cervical.yaw = lerpAngle(distA.cervical.yaw, distB.cervical.yaw, w.cervical);
  sd.cervical.roll = lerpAngle(distA.cervical.roll, distB.cervical.roll, w.cervical);
  out.spineDistribution = sd;

  // Head (leads cephalocaudally!)
  out.head.pitch = lerpAngle(poseA.head?.pitch || 0, poseB.head?.pitch || 0, w.head);
  out.head.yaw = lerpAngle(poseA.head?.yaw || 0, poseB.head?.yaw || 0, w.head);
  out.head.roll = lerpAngle(poseA.head?.roll || 0, poseB.head?.roll || 0, w.head);

  // Chest & shoulders
  out.chestLift = lerp(poseA.chestLift || 0, poseB.chestLift || 0, w.thoracic);
  out.shoulderBreath = lerp(poseA.shoulderBreath || 0, poseB.shoulderBreath || 0, w.thoracic);
  if (poseA.shoulders || poseB.shoulders) {
    const shDst = out._pool ? out._pool.shoulders : [{ elev: 0, protract: 0 }, { elev: 0, protract: 0 }];
    for (let i = 0; i < 2; i++) {
      const sa = poseA.shoulders?.[i] || { elev: 0, protract: 0 };
      const sb = poseB.shoulders?.[i] || { elev: 0, protract: 0 };
      shDst[i].elev = lerp(sa.elev || 0, sb.elev || 0, w.thoracic);
      shDst[i].protract = lerp(sa.protract || 0, sb.protract || 0, w.thoracic);
    }
    out.shoulders = shDst;
  } else {
    out.shoulders = null;
  }

  // Garment lag (preserves full dynamic `clothSwing` channels across blends)
  out.garmentLag = blendGarmentLag(
    poseA.garmentLag,
    poseB.garmentLag,
    w.hips,
    out._pool ? out._pool.garmentLag : null,
  );

  // Hands (Fix 2: smooth one-sided hand.floor fade, Fix 3: wrapped roll, shortest-arc quat,
  // plus automatic body-aware C2 clearance mid-key whenever limbs would clip trunk/thighs/arms)
  const uArm = w.hands;
  const clearancePlan =
    opts.clearancePlan ??
    (opts.bodyClearance !== false && opts.figure
      ? planBodyClearanceKey(opts.figure, poseA, poseB, opts)
      : NOOP_CLEARANCE_PLAN);

  const activeGrips = [];
  const snA = Math.sin(poseA.root.yaw || 0);
  const csA = Math.cos(poseA.root.yaw || 0);
  const snB = Math.sin(poseB.root.yaw || 0);
  const csB = Math.cos(poseB.root.yaw || 0);
  const snO = Math.sin(out.root.yaw || 0);
  const csO = Math.cos(out.root.yaw || 0);

  for (let i = 0; i < 2; i++) {
    const ha = poseA.hands[i];
    const hb = poseB.hands[i];
    const dh = out.hands[i];

    const dax = ha.pos[0] - (poseA.root.x || 0);
    const day = ha.pos[1] - (poseA.root.y || 0);
    const daz = ha.pos[2] - (poseA.root.z || 0);
    const lax = dax * csA - daz * snA;
    const laz = dax * snA + daz * csA;

    const dbx = hb.pos[0] - (poseB.root.x || 0);
    const dby = hb.pos[1] - (poseB.root.y || 0);
    const dbz = hb.pos[2] - (poseB.root.z || 0);
    const lbx = dbx * csB - dbz * snB;
    const lbz = dbx * snB + dbz * csB;

    const lx = lerp(lax, lbx, uArm);
    const ly = lerp(day, dby, uArm);
    const lz = lerp(laz, lbz, uArm);

    dh.pos[0] = (out.root.x || 0) + lx * csO + lz * snO;
    dh.pos[1] = (out.root.y || 0) + ly;
    dh.pos[2] = (out.root.z || 0) - lx * snO + lz * csO;

    const aLocked = Boolean(ha.quat && (ha.hold ?? 1) >= 0.95);
    const bLocked = Boolean(hb.quat && (hb.hold ?? 1) >= 0.95);
    if (ha.quat && hb.quat) {
      const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      dh.quat = slerpQuatArray(ha.quat, hb.quat, uArm, qBuf);
      dh.hold = lerp(ha.hold ?? 1, hb.hold ?? 1, uArm);
    } else if (ha.quat) {
      const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      dh.quat = normQuatArray(ha.quat, qBuf);
      dh.hold = (ha.hold ?? 1) * (1 - uArm);
    } else if (hb.quat) {
      const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      dh.quat = normQuatArray(hb.quat, qBuf);
      dh.hold = (hb.hold ?? 1) * uArm;
    } else {
      dh.quat = null;
      dh.hold = 0;
    }

    dh.swivel = lerp(ha.swivel ?? 0, hb.swivel ?? 0, uArm);
    dh.elbowCarry = lerp(ha.elbowCarry ?? 0, hb.elbowCarry ?? 0, uArm);
    dh.elbowSpread = lerp(ha.elbowSpread ?? 0, hb.elbowSpread ?? 0, uArm);
    // Avoid double-rotation whip when one endpoint is 100% quat-locked and the other is roll-driven
    if (aLocked && !hb.quat) {
      dh.roll = hb.roll || 0;
    } else if (!ha.quat && bLocked) {
      dh.roll = ha.roll || 0;
    } else {
      dh.roll = lerpAngle(ha.roll || 0, hb.roll || 0, uArm);
    }

    // Fix 2: Smooth one-sided hand.floor fade-in / fade-out (only engage once arm clears hanging vertical)
    const aF = ha.floor;
    const bF = hb.floor;
    if (aF == null && bF == null) {
      dh.floor = null;
    } else if (aF != null && bF != null) {
      dh.floor = lerp(aF, bF, uArm);
    } else if (aF == null && bF != null) {
      dh.floor = uArm < 0.35 ? null : lerp(bF - 0.25 * s, bF, clamp((uArm - 0.35) / 0.65, 0, 1));
    } else {
      dh.floor = uArm > 0.65 ? null : lerp(aF, aF - 0.25 * s, clamp(uArm / 0.65, 0, 1));
    }

    dh.shape = blendHandShape(ha.shape, hb.shape, uArm);

    if (ha.softZone != null && hb.softZone != null) {
      dh.softZone = lerp(ha.softZone, hb.softZone, uArm);
    } else if (ha.softZone != null) {
      dh.softZone = lerp(ha.softZone, 0.004 * (RIG.upperArm + RIG.forearm), uArm);
    } else if (hb.softZone != null) {
      dh.softZone = lerp(0.004 * (RIG.upperArm + RIG.forearm), hb.softZone, uArm);
    } else {
      dh.softZone = null;
    }

    // Preserve grip only when both endpoints hold the same prop, or right at endpoints
    if (sameGripBinding(ha.grip, hb.grip)) {
      dh.grip = ha.grip;
      activeGrips.push(ha.grip);
    } else if (ha.grip && uArm <= 0.02) {
      dh.grip = ha.grip;
      activeGrips.push(ha.grip);
    } else if (hb.grip && uArm >= 0.98) {
      dh.grip = hb.grip;
      activeGrips.push(hb.grip);
    } else {
      dh.grip = null;
    }
  }

  // Apply body-aware C2 raised/widened clearance mid-key (no-op when direct path is already clean)
  applyClearanceToHands(out, poseA, poseB, uArm, clearancePlan, s);

  out.wristLocked = Boolean(poseA.wristLocked && poseB.wristLocked && activeGrips.length > 0);
  out.gripTargets = activeGrips.length > 0 ? activeGrips : null;
  return out;
}

// ── Pre-cut APA & Contact-Release Preludes ───────────────────────────────────

function applyPreCutPrelude(pose, t, tCut, opts, scale) {
  const s = Math.max(0.1, scale);
  const apaDur = opts?.apaDuration || 0;
  const relDur = opts?.contactReleaseDuration || 0;
  const maxPre = Math.max(apaDur, relDur);
  if (!(maxPre > 0) || t > tCut + 1e-9 || t < tCut - maxPre) {
    return clonePoseFull(pose);
  }

  const out = clonePoseFull(pose);

  // Contact-release prelude: fade hold 1 -> 0 over 0.15 s & retract hand 3 cm * s
  if (relDur > 0 && t >= tCut - relDur) {
    const uRel = clamp((t - (tCut - relDur)) / relDur, 0, 1);
    const wRel = minJerk(uRel);
    const retract = (opts.contactRetract ?? 0.03) * s * wRel;
    const yaw = out.root.yaw || 0;
    const bx = -Math.sin(yaw);
    const bz = -Math.cos(yaw);
    let releasedAny = false;
    for (let i = 0; i < 2; i++) {
      const h = out.hands[i];
      if ((h.hold && h.hold > 0) || h.grip != null || h.floor != null) {
        if (h.hold) h.hold = h.hold * (1 - wRel);
        h.pos[0] += bx * retract * 0.85;
        h.pos[1] += retract * 0.45;
        h.pos[2] += bz * retract * 0.85;
        if (wRel > 0.1) h.grip = null;
        releasedAny = true;
      }
    }
    if (releasedAny && wRel > 0.1) {
      out.gripTargets = null;
      out.wristLocked = false;
    }
  }

  // Anticipatory Postural Adjustment (APA): shift hips.dx toward stance foot + forward trunk lean
  if (apaDur > 0 && t >= tCut - apaDur) {
    const uApa = clamp((t - (tCut - apaDur)) / apaDur, 0, 1);
    const wApa = minJerk(uApa);
    const stanceSign = opts.apaStanceSign ?? 1; // +1 = load left (+X) to free right foot (0)
    const shift = (opts.apaShift ?? 0.024) * s * wApa;
    const lean = (opts.apaLean ?? 0.068) * wApa;
    out.hips.dx = (out.hips.dx || 0) + stanceSign * shift;
    const yawApa = out.root.yaw || 0;
    const csApa = Math.cos(yawApa);
    const snApa = Math.sin(yawApa);
    const leanFwd = 0.24 * lean * s;
    for (let i = 0; i < 2; i++) {
      const h = out.hands[i];
      if (!h.grip && !(h.hold > 0.5)) {
        h.pos[0] += csApa * stanceSign * shift + snApa * leanFwd;
        h.pos[2] -= snApa * stanceSign * shift - csApa * leanFwd;
      }
    }
    const sd = materializeSpineDistribution(out);
    out.spine.pitch = (out.spine.pitch || 0) + lean;
    sd.lumbar.pitch += lean * 0.42;
    sd.thoracic.pitch += lean * 0.58;
    out.spineDistribution = sd;
    if (!opts.skipPelvisClamp) {
      applyPelvisReachCeiling(out, s, opts.figure, uApa * 0.5);
    }
  }

  return out;
}

// ── Analytical Bollo Quintic Inertialization (`evalInertialTransition`) ──────

function inertializeScalar(dstNow, srcCut, srcPrev, dstCut, dstNext, dt, dur, elapsed) {
  let x0 = (srcCut || 0) - (dstCut || 0);
  const vSrc = ((srcCut || 0) - (srcPrev || 0)) / dt;
  const vDst = ((dstNext || 0) - (dstCut || 0)) / dt;
  const v0 = vSrc - vDst;
  if (Math.abs(x0) < 1e-12 && Math.abs(v0) < 1e-12) return dstNow || 0;
  // Preserve pure C1 velocity decay when position matches exactly (x0 ~ 0, v0 != 0)
  // so Bollo's overshoot clamp (-5*x0/v0) does not collapse t1Eff to 0 on floating noise.
  if (Math.abs(x0) < 1e-9 && Math.abs(v0) >= 1e-9) x0 = 0;
  return (dstNow || 0) + evalQuinticInertialize(x0, v0, dur, elapsed);
}

function inertializeAngle(dstNow, srcCut, srcPrev, dstCut, dstNext, dt, dur, elapsed) {
  let x0 = wrapAngle((srcCut || 0) - (dstCut || 0));
  const vSrc = wrapAngle((srcCut || 0) - (srcPrev || 0)) / dt;
  const vDst = wrapAngle((dstNext || 0) - (dstCut || 0)) / dt;
  const v0 = vSrc - vDst;
  if (Math.abs(x0) < 1e-12 && Math.abs(v0) < 1e-12) return dstNow || 0;
  if (Math.abs(x0) < 1e-9 && Math.abs(v0) >= 1e-9) x0 = 0;
  return (dstNow || 0) + evalQuinticInertialize(x0, v0, dur, elapsed);
}

/**
 * Stateless, seek-safe analytical Bollo quintic + axis-angle quaternion inertialization
 * between two frame-pure pose evaluators `poseA_fn(t)` and `poseB_fn(t)` at cut time `tCut`.
 *
 * Guarantees:
 * - Zero overshoot when `x0 * v0 < 0` (`t1_eff = min(dur, -5 * x0 / v0)`)
 * - Exact C1 velocity continuity when `x0 = 0, v0 != 0`
 * - Unit-norm axis-angle quaternion inertialization on `hands[i].quat`
 * - Materialized `spineDistribution` & smooth one-sided `hand.floor` fade
 * - Foot-locking & alternating discrete `stance_transfer` stepping for relocating feet
 */
export function evalInertialTransition(poseA_fn, poseB_fn, t, tCut, opts = {}) {
  const s = Math.max(0.1, opts.scale ?? opts.figure?.dims?.scale ?? 1.0);
  const dt = Math.max(1e-5, opts.dt ?? 1 / 60);
  const baseDur = Math.max(0.05, opts.duration ?? 0.60);

  // Per-channel inertialization durations (cephalocaudal ordering: head faster than torso/hands)
  const ch = opts.channels || null;
  const stagger = opts.stagger !== false;
  const durHead = stagger ? Math.min(baseDur, ch?.head?.duration ?? baseDur * 0.55) : baseDur;
  const durCerv = stagger ? Math.min(baseDur, ch?.cervical?.duration ?? baseDur * 0.65) : baseDur;
  const durThor = stagger ? Math.min(baseDur, ch?.thoracic?.duration ?? baseDur * 0.85) : baseDur;
  const durLumb = stagger ? Math.min(baseDur, ch?.lumbar?.duration ?? baseDur) : baseDur;
  const durHips = stagger ? Math.min(baseDur, ch?.hips?.duration ?? baseDur) : baseDur;
  const durHands = opts.handDuration ?? (stagger ? Math.max(baseDur * 0.90, ch?.hands?.duration ?? baseDur) : baseDur);
  const durFeet = opts.footDuration ?? baseDur;
  const maxDur = Math.max(baseDur, durHead, durCerv, durThor, durLumb, durHips, durHands, durFeet);

  if (t < tCut) {
    return applyPreCutPrelude(poseA_fn(t), t, tCut, opts, s);
  }

  const elapsed = t - tCut;
  if (elapsed >= maxDur) {
    return clonePoseInto(opts.out || createPoseBuffer(), poseB_fn(t));
  }

  // Evaluate (or reuse lazily memoized) boundary poses at tCut — clone immediately so scratch-buffer poseB_fn never aliases
  const bnd = opts.boundary;
  const srcCut = bnd ? bnd.srcCut : applyPreCutPrelude(poseA_fn(tCut), tCut - 1e-6, tCut, opts, s);
  const srcPrev = bnd ? bnd.srcPrev : applyPreCutPrelude(poseA_fn(tCut - dt), tCut - dt, tCut, opts, s);
  const dstCut = bnd ? bnd.dstCut : clonePoseFull(poseB_fn(tCut));
  const dstNext = bnd ? bnd.dstNext : clonePoseFull(poseB_fn(tCut + dt));
  const dstNow = poseB_fn(t);

  const out = clonePoseInto(opts.out || createPoseBuffer(), dstNow);
  const sc = (dv, a, ap, b, bn, d) => inertializeScalar(dv, a, ap, b, bn, dt, d, elapsed);
  const an = (dv, a, ap, b, bn, d) => inertializeAngle(dv, a, ap, b, bn, dt, d, elapsed);

  // Root
  out.root.x = sc(dstNow.root.x, srcCut.root.x, srcPrev.root.x, dstCut.root.x, dstNext.root.x, baseDur);
  out.root.y = sc(dstNow.root.y, srcCut.root.y, srcPrev.root.y, dstCut.root.y, dstNext.root.y, baseDur);
  out.root.z = sc(dstNow.root.z, srcCut.root.z, srcPrev.root.z, dstCut.root.z, dstNext.root.z, baseDur);
  out.root.yaw = an(dstNow.root.yaw, srcCut.root.yaw, srcPrev.root.yaw, dstCut.root.yaw, dstNext.root.yaw, baseDur);

  // Feet: near-aligned pinned ball-pivot OR alternating discrete stance_transfer steps
  const footStrategy = opts.footStrategy ?? 'stance_transfer';
  const nearTol = (opts.nearAlignedThreshold ?? 0.02) * s;
  let footNeedsDiscrete = false;
  for (let i = 0; i < 2; i++) {
    const sf = srcCut.feet[i];
    const df = dstCut.feet[i];
    const gap = Math.hypot(sf.pos[0] - df.pos[0], sf.pos[1] - df.pos[1], sf.pos[2] - df.pos[2]);
    if (footStrategy === 'stance_transfer' && gap >= nearTol) {
      footNeedsDiscrete = true;
    }
  }

  let dxStepShift = 0;
  if (footNeedsDiscrete && elapsed < durFeet) {
    const uFeet = clamp(elapsed / durFeet, 0, 1);
    dxStepShift = solveTransitionFeet(
      out.feet,
      srcCut.feet,
      dstNow.feet,
      srcCut.hips,
      uFeet,
      { ...opts, duration: durFeet, footStrategy: 'stance_transfer' },
      s,
    );
  } else {
    const ballZ = RIG.ball * s;
    for (let i = 0; i < 2; i++) {
      const sf = srcCut.feet[i];
      const sfp = srcPrev.feet[i];
      const df = dstCut.feet[i];
      const dfn = dstNext.feet[i];
      const nf = dstNow.feet[i];
      const gap = Math.hypot(sf.pos[0] - df.pos[0], sf.pos[1] - df.pos[1], sf.pos[2] - df.pos[2]);

      const yaw = an(nf.yaw, sf.yaw, sfp.yaw, df.yaw, dfn.yaw, durFeet);
      const pitch = an(nf.pitch, sf.pitch, sfp.pitch, df.pitch, dfn.pitch, durFeet);
      const toeBend = sc(nf.toeBend, sf.toeBend, sfp.toeBend, df.toeBend, dfn.toeBend, durFeet);

      if (gap < nearTol && sf.planted && nf.planted) {
        // Near-aligned planted foot: pivot cleanly about ball without dragging the sole!
        const bxNow = nf.pos[0] + Math.sin(nf.yaw || 0) * ballZ;
        const bzNow = nf.pos[2] + Math.cos(nf.yaw || 0) * ballZ;
        const bxSrc = sf.pos[0] + Math.sin(sf.yaw || 0) * ballZ;
        const bzSrc = sf.pos[2] + Math.cos(sf.yaw || 0) * ballZ;
        const bxSrcP = sfp.pos[0] + Math.sin(sfp.yaw || 0) * ballZ;
        const bzSrcP = sfp.pos[2] + Math.cos(sfp.yaw || 0) * ballZ;
        const bxDst = df.pos[0] + Math.sin(df.yaw || 0) * ballZ;
        const bzDst = df.pos[2] + Math.cos(df.yaw || 0) * ballZ;
        const bxDstN = dfn.pos[0] + Math.sin(dfn.yaw || 0) * ballZ;
        const bzDstN = dfn.pos[2] + Math.cos(dfn.yaw || 0) * ballZ;

        const bx = sc(bxNow, bxSrc, bxSrcP, bxDst, bxDstN, durFeet);
        const by = sc(nf.pos[1], sf.pos[1], sfp.pos[1], df.pos[1], dfn.pos[1], durFeet);
        const bz = sc(bzNow, bzSrc, bzSrcP, bzDst, bzDstN, durFeet);
        out.feet[i].pos[0] = bx - Math.sin(yaw) * ballZ;
        out.feet[i].pos[1] = by;
        out.feet[i].pos[2] = bz - Math.cos(yaw) * ballZ;
        out.feet[i].planted = true;
        out.feet[i].rocker = 2;
      } else {
        out.feet[i].pos[0] = sc(nf.pos[0], sf.pos[0], sfp.pos[0], df.pos[0], dfn.pos[0], durFeet);
        out.feet[i].pos[1] = sc(nf.pos[1], sf.pos[1], sfp.pos[1], df.pos[1], dfn.pos[1], durFeet);
        out.feet[i].pos[2] = sc(nf.pos[2], sf.pos[2], sfp.pos[2], df.pos[2], dfn.pos[2], durFeet);
        out.feet[i].planted = Boolean(nf.planted && gap < 1e-4);
        out.feet[i].rocker = out.feet[i].planted ? (nf.rocker ?? 2) : 0;
      }
      out.feet[i].yaw = yaw;
      out.feet[i].pitch = pitch;
      out.feet[i].toeBend = toeBend;
      out.feet[i].anklePos = null;
    }
  }

  // Hips
  out.hips.dx = sc(dstNow.hips.dx, srcCut.hips.dx, srcPrev.hips.dx, dstCut.hips.dx, dstNext.hips.dx, durHips) + dxStepShift;
  out.hips.dy = sc(dstNow.hips.dy, srcCut.hips.dy, srcPrev.hips.dy, dstCut.hips.dy, dstNext.hips.dy, durHips);
  out.hips.dz = sc(dstNow.hips.dz, srcCut.hips.dz, srcPrev.hips.dz, dstCut.hips.dz, dstNext.hips.dz, durHips);
  out.hips.pitch = an(dstNow.hips.pitch, srcCut.hips.pitch, srcPrev.hips.pitch, dstCut.hips.pitch, dstNext.hips.pitch, durHips);
  out.hips.yaw = an(dstNow.hips.yaw, srcCut.hips.yaw, srcPrev.hips.yaw, dstCut.hips.yaw, dstNext.hips.yaw, durHips);
  out.hips.roll = an(dstNow.hips.roll, srcCut.hips.roll, srcPrev.hips.roll, dstCut.hips.roll, dstNext.hips.roll, durHips);

  if (!opts.skipPelvisClamp) {
    applyPelvisReachCeiling(out, s, opts.figure, clamp(elapsed / maxDur, 0, 1), dstNow);
  }

  // Spine + Materialized 3-bone spineDistribution (Fix 1)
  const dSrcCut = materializeSpineDistribution(srcCut);
  const dSrcPrev = materializeSpineDistribution(srcPrev);
  const dDstCut = materializeSpineDistribution(dstCut);
  const dDstNext = materializeSpineDistribution(dstNext);
  const dDstNow = materializeSpineDistribution(dstNow);

  const sd = out._pool
    ? out._pool.spineDistribution
    : {
        lumbar: { pitch: 0, yaw: 0, roll: 0 },
        thoracic: { pitch: 0, yaw: 0, roll: 0 },
        cervical: { pitch: 0, yaw: 0, roll: 0 },
      };
  for (const ax of ['pitch', 'yaw', 'roll']) {
    out.spine[ax] = an(dstNow.spine?.[ax], srcCut.spine?.[ax], srcPrev.spine?.[ax], dstCut.spine?.[ax], dstNext.spine?.[ax], durThor);
    out.head[ax] = an(dstNow.head?.[ax], srcCut.head?.[ax], srcPrev.head?.[ax], dstCut.head?.[ax], dstNext.head?.[ax], durHead);
    sd.lumbar[ax] = an(dDstNow.lumbar[ax], dSrcCut.lumbar[ax], dSrcPrev.lumbar[ax], dDstCut.lumbar[ax], dDstNext.lumbar[ax], durLumb);
    sd.thoracic[ax] = an(dDstNow.thoracic[ax], dSrcCut.thoracic[ax], dSrcPrev.thoracic[ax], dDstCut.thoracic[ax], dDstNext.thoracic[ax], durThor);
    sd.cervical[ax] = an(dDstNow.cervical[ax], dSrcCut.cervical[ax], dSrcPrev.cervical[ax], dDstCut.cervical[ax], dDstNext.cervical[ax], durCerv);
  }
  out.spineDistribution = sd;

  out.chestLift = sc(dstNow.chestLift, srcCut.chestLift, srcPrev.chestLift, dstCut.chestLift, dstNext.chestLift, durThor);
  out.shoulderBreath = sc(dstNow.shoulderBreath, srcCut.shoulderBreath, srcPrev.shoulderBreath, dstCut.shoulderBreath, dstNext.shoulderBreath, durThor);

  if (srcCut.shoulders || dstNow.shoulders) {
    const shDst = out._pool ? out._pool.shoulders : [{ elev: 0, protract: 0 }, { elev: 0, protract: 0 }];
    for (let i = 0; i < 2; i++) {
      shDst[i].elev = sc(
        dstNow.shoulders?.[i]?.elev,
        srcCut.shoulders?.[i]?.elev,
        srcPrev.shoulders?.[i]?.elev,
        dstCut.shoulders?.[i]?.elev,
        dstNext.shoulders?.[i]?.elev,
        durThor,
      );
      shDst[i].protract = sc(
        dstNow.shoulders?.[i]?.protract,
        srcCut.shoulders?.[i]?.protract,
        srcPrev.shoulders?.[i]?.protract,
        dstCut.shoulders?.[i]?.protract,
        dstNext.shoulders?.[i]?.protract,
        durThor,
      );
    }
    out.shoulders = shDst;
  } else {
    out.shoulders = null;
  }

  out.garmentLag = inertializeGarmentLag(
    dstNow.garmentLag,
    srcCut.garmentLag,
    srcPrev.garmentLag,
    dstCut.garmentLag,
    dstNext.garmentLag,
    sc,
    durHips,
    out._pool ? out._pool.garmentLag : null,
  );

  // Hands: quintic position/swivel/roll, axis-angle quaternion inertialization, smooth one-sided floor fade
  const uArm = minJerk(clamp(elapsed / durHands, 0, 1));
  const activeGrips = [];
  const wSrc = [0, 0, 0];
  const wDst = [0, 0, 0];
  const qOutObj = { x: 0, y: 0, z: 0, w: 1 };

  for (let i = 0; i < 2; i++) {
    const sh = srcCut.hands[i];
    const shp = srcPrev.hands[i];
    const dhC = dstCut.hands[i];
    const dhN = dstNext.hands[i];
    const nh = dstNow.hands[i];
    const oh = out.hands[i];

    oh.pos[0] = sc(nh.pos[0], sh.pos[0], shp.pos[0], dhC.pos[0], dhN.pos[0], durHands);
    oh.pos[1] = sc(nh.pos[1], sh.pos[1], shp.pos[1], dhC.pos[1], dhN.pos[1], durHands);
    oh.pos[2] = sc(nh.pos[2], sh.pos[2], shp.pos[2], dhC.pos[2], dhN.pos[2], durHands);
    oh.swivel = sc(nh.swivel, sh.swivel, shp.swivel, dhC.swivel, dhN.swivel, durHands);
    oh.elbowCarry = lerp(sh.elbowCarry ?? 0, nh.elbowCarry ?? 0, uArm);
    oh.elbowSpread = lerp(sh.elbowSpread ?? 0, nh.elbowSpread ?? 0, uArm);
    const shLocked = Boolean(sh.quat && (sh.hold ?? 1) >= 0.95);
    const nhLocked = Boolean(nh.quat && (nh.hold ?? 1) >= 0.95);
    if (shLocked && !nh.quat) {
      oh.roll = nh.roll || 0;
    } else if (!sh.quat && nhLocked) {
      oh.roll = sh.roll || 0;
    } else {
      oh.roll = an(nh.roll, sh.roll, shp.roll, dhC.roll, dhN.roll, durHands);
    }
    oh.shape = blendHandShape(sh.shape, nh.shape, uArm);

    // Axis-angle quaternion inertialization (`evalQuatInertialize`)
    if (sh.quat && dhC.quat && nh.quat) {
      quatAngularVelocity(shp.quat || sh.quat, sh.quat, dt, wSrc);
      quatAngularVelocity(dhC.quat, dhN.quat || dhC.quat, dt, wDst);
      evalQuatInertialize(sh.quat, wSrc, dhC.quat, wDst, nh.quat, durHands, elapsed, qOutObj);
      const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      qBuf[0] = qOutObj.x;
      qBuf[1] = qOutObj.y;
      qBuf[2] = qOutObj.z;
      qBuf[3] = qOutObj.w;
      oh.quat = normQuatArray(qBuf, qBuf);
      oh.hold = clamp(sc(nh.hold ?? 1, sh.hold ?? 1, shp.hold ?? 1, dhC.hold ?? 1, dhN.hold ?? 1, durHands), 0, 1);
    } else if (sh.quat && !nh.quat) {
      const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      oh.quat = normQuatArray(sh.quat, qBuf);
      oh.hold = clamp((sh.hold ?? 1) * (1 - uArm), 0, 1);
    } else if (!sh.quat && nh.quat) {
      const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      oh.quat = normQuatArray(nh.quat, qBuf);
      oh.hold = clamp((nh.hold ?? 1) * uArm, 0, 1);
    } else {
      oh.quat = null;
      oh.hold = 0;
    }

    // Fix 2: Smooth one-sided hand.floor fade (clear hanging vertical before engaging floor constraint)
    const aF = sh.floor;
    const bF = nh.floor;
    if (aF == null && bF == null) {
      oh.floor = null;
    } else if (aF != null && bF != null) {
      oh.floor = sc(bF, aF, shp.floor ?? aF, dhC.floor ?? bF, dhN.floor ?? bF, durHands);
    } else if (aF == null && bF != null) {
      oh.floor = uArm < 0.35 ? null : lerp(bF - 0.25 * s, bF, clamp((uArm - 0.35) / 0.65, 0, 1));
    } else {
      oh.floor = uArm > 0.65 ? null : lerp(aF, aF - 0.25 * s, clamp(uArm / 0.65, 0, 1));
    }

    if (sameGripBinding(sh.grip, nh.grip)) {
      oh.grip = nh.grip;
      activeGrips.push(nh.grip);
    } else if (nh.grip && uArm >= 0.98) {
      oh.grip = nh.grip;
      activeGrips.push(nh.grip);
    } else {
      oh.grip = null;
    }
  }

  // Optional body-aware clearance mid-key during inertialization (no-op when direct path is clean)
  if (opts.clearancePlan?.active) {
    applyClearanceToHands(out, srcCut, dstNow, uArm, opts.clearancePlan, s);
  }

  out.wristLocked = Boolean(srcCut.wristLocked && dstNow.wristLocked && activeGrips.length > 0);
  out.gripTargets = activeGrips.length > 0 ? activeGrips : null;
  return out;
}

// ── Automatic Crossed-Leg Uncross & Cross Engine ─────────────────────────────

const _ucQ0 = new T.Quaternion();
const _ucQ1 = new T.Quaternion();
const _ucUp = new T.Vector3(0, 1, 0);
const _ucPt = new T.Vector3();

/**
 * Prevents any free/hanging shoe (pointed toe or heel corner) from dipping below `floorY`
 * during seated leg crossing or uncrossing. Pure CPU, zero allocations.
 */
function clampFreeFootAboveFloor(figure, pose, floorY = null) {
  if (!pose?.feet) return pose;
  const s = Math.max(0.1, figure?.dims?.scale ?? 1.0);
  const fy = floorY ?? pose.root?.y ?? 0;
  const minClear = fy + 0.005 * s;
  for (let i = 0; i < 2; i++) {
    const f = pose.feet[i];
    if (!f || (f.planted && !f.anklePos)) continue;
    if (!f.anklePos || !f.quat) {
      if (f.pos[1] < minClear) f.pos[1] = minClear;
      continue;
    }
    _ucQ0.set(f.quat[0], f.quat[1], f.quat[2], f.quat[3]).normalize();
    let minY = Infinity;
    // Check sole heel, ball, and toe tip in stage coordinates
    for (const zLocal of [-RIG.heel * s, RIG.ball * s, RIG.toe * s]) {
      _ucPt.set(0, -RIG.ankleY * s, zLocal).applyQuaternion(_ucQ0);
      const y = f.anklePos[1] + _ucPt.y;
      if (y < minY) minY = y;
    }
    if (minY < minClear) {
      const lift = minClear - minY;
      f.anklePos[1] += lift;
      f.pos[1] += lift;
      if (f.knee) f.knee[1] += lift * 0.45;
    }
  }
  return pose;
}

/** Converts a stage pose's foot `i` into a rig-space leg record matching `sitting_legs.js`. */
function poseToRigLeg(figure, pose, i, hipsRig) {
  const s = Math.max(0.1, figure.dims.scale);
  const invS = 1 / s;
  const side = i ? 1 : -1;
  const hip = hipOf(hipsRig, side);
  const f = pose.feet[i];
  const rYaw = pose.root.yaw || 0;
  if (f.planted && !f.anklePos && !f.knee) {
    const loc = rootToLocal(pose.root, f.pos, [0, 0, 0]);
    const leg = buildFootLeg(hip, side, {
      x: loc[0] * invS,
      y: loc[1] * invS,
      z: loc[2] * invS,
      yaw: wrapAngle((f.yaw || 0) - rYaw) * RAD2DEG,
      lift: (f.pitch || 0) * RAD2DEG,
      knee: 6,
    });
    leg.supportY = loc[1] * invS;
    return leg;
  }
  const lj = legJoints(figure, pose, i);
  const locLeg = {
    hip: rootToLocal(pose.root, lj.hip, [0, 0, 0]).map((v) => v * invS),
    knee: rootToLocal(pose.root, lj.knee, [0, 0, 0]).map((v) => v * invS),
    ankle: rootToLocal(pose.root, lj.ankle, [0, 0, 0]).map((v) => v * invS),
  };
  const ang = legAnglesOf(locLeg, null, side);
  const freeLeg = buildFreeLeg(hip, side, { ...ang, point: 23 });
  if (f.quat) {
    freeLeg.quat.fromArray(f.quat).premultiply(_ucQ0.setFromAxisAngle(_ucUp, -rYaw)).normalize();
  }
  return freeLeg;
}

/** Converts a rig-space leg back into stage-space `pose.feet[i]`. */
function writeRigLegToFoot(foot, leg, root, s) {
  const rYaw = root.yaw || 0;
  if (leg.planted) {
    localToRoot(root, leg.pos[0] * s, leg.pos[1] * s, leg.pos[2] * s, foot.pos);
    foot.yaw = rYaw + (leg.yaw || 0);
    foot.pitch = leg.pitch || 0;
    foot.toeBend = leg.toeBend || 0;
    foot.planted = true;
    foot.rocker = 2;
    foot.anklePos = null;
    foot.knee = null;
    foot.quat = null;
  } else {
    const aStage = localToRoot(root, leg.ankle[0] * s, leg.ankle[1] * s, leg.ankle[2] * s, [0, 0, 0]);
    const kStage = localToRoot(root, leg.knee[0] * s, leg.knee[1] * s, leg.knee[2] * s, [0, 0, 0]);
    foot.pos[0] = aStage[0];
    foot.pos[1] = Math.max((root.y || 0) + 0.002, aStage[1] - RIG.ankleY * s);
    foot.pos[2] = aStage[2];
    foot.anklePos = aStage;
    foot.knee = kStage;
    _ucQ0.setFromAxisAngle(_ucUp, rYaw).multiply(leg.quat).normalize();
    foot.quat = [_ucQ0.x, _ucQ0.y, _ucQ0.z, _ucQ0.w];
    foot.yaw = rYaw + (leg.yaw || 0);
    foot.pitch = leg.pitch || 0;
    foot.toeBend = 0;
    foot.planted = false;
    foot.rocker = 0;
  }
}

/** Evaluates pairwise shin/thigh/shoe clearance between two rig-space legs (pure math fallback). */
function evalRawLegPairCost(figure, legs) {
  const fill = 0.94 + 0.06 * (figure.build ?? 1);
  const legCut = figure.proportions === 'natural' ? 'natural' : null;
  const rThigh = legRadiusAt(0.45, fill, legCut);
  const rShin = legRadiusAt(1.45, fill, legCut);
  const dThigh = Math.sqrt(Math.max(0, distSegmentSegmentSq(
    legs[0].hip[0], legs[0].hip[1], legs[0].hip[2],
    legs[0].knee[0], legs[0].knee[1], legs[0].knee[2],
    legs[1].hip[0], legs[1].hip[1], legs[1].hip[2],
    legs[1].knee[0], legs[1].knee[1], legs[1].knee[2],
  )));
  const dShin = Math.sqrt(Math.max(0, distSegmentSegmentSq(
    legs[0].knee[0], legs[0].knee[1], legs[0].knee[2],
    legs[0].ankle[0], legs[0].ankle[1], legs[0].ankle[2],
    legs[1].knee[0], legs[1].knee[1], legs[1].knee[2],
    legs[1].ankle[0], legs[1].ankle[1], legs[1].ankle[2],
  )));
  const dCross0 = Math.sqrt(Math.max(0, distSegmentSegmentSq(
    legs[0].knee[0], legs[0].knee[1], legs[0].knee[2],
    legs[0].ankle[0], legs[0].ankle[1], legs[0].ankle[2],
    legs[1].hip[0], legs[1].hip[1], legs[1].hip[2],
    legs[1].knee[0], legs[1].knee[1], legs[1].knee[2],
  )));
  const dCross1 = Math.sqrt(Math.max(0, distSegmentSegmentSq(
    legs[1].knee[0], legs[1].knee[1], legs[1].knee[2],
    legs[1].ankle[0], legs[1].ankle[1], legs[1].ankle[2],
    legs[0].hip[0], legs[0].hip[1], legs[0].hip[2],
    legs[0].knee[0], legs[0].knee[1], legs[0].knee[2],
  )));
  const penThigh = Math.max(0, rThigh * 1.75 - dThigh);
  const penShin = Math.max(0, rShin * 2.15 - dShin);
  const penCross = Math.max(0, (rThigh + rShin) * 0.98 - Math.min(dCross0, dCross1));
  const floorPen = Math.max(0, 0.088 - Math.min(legs[0].ankle[1], legs[1].ankle[1]));
  return penThigh * 120 + penShin * 250 + penCross * 220 + floorPen * 300;
}

/**
 * Constructs a guaranteed-clean seated `feet_down` pose matching `sitAnchor`'s seat height,
 * pelvis fore-aft depth, root transform, and `garmentLag` (both feet planted flat on floor).
 */
function buildFeetDownMatchPose(figure, sitAnchor, seat, activeIdx) {
  const s = Math.max(0.1, figure.dims.scale);
  const floorY = seat?.floorY ?? sitAnchor.root.y ?? 0;
  const seatY = seat?.y ?? (sitAnchor.hips.dy - figure.dims.seatDrop + floorY);
  const seatHeightLocal = Math.max(0.20 * s, seatY - floorY);
  const stanceIdx = 1 - activeIdx;
  const stFoot = sitAnchor.feet[stanceIdx];
  const stLoc = rootToLocal(sitAnchor.root, stFoot.pos, [0, 0, 0]);
  const footFwd = clamp(stFoot.planted && stLoc[2] > 0.16 * s ? stLoc[2] : 0.34 * s, 0.24 * s, 0.44 * s);

  const fd = figure.restPose(
    { x: sitAnchor.root.x, y: floorY, z: sitAnchor.root.z, yaw: sitAnchor.root.yaw || 0 },
    { posture: 'seated', seatHeight: seatHeightLocal, footForward: footFwd },
  );
  const dzShift = (sitAnchor.hips.dz || 0) - (fd.hips.dz || 0);
  fd.hips.dy = sitAnchor.hips.dy;
  fd.hips.dz = sitAnchor.hips.dz || 0;
  fd.hips.dx = 0;
  fd.hips.pitch = sitAnchor.hips.pitch || 0;
  fd.hips.yaw = 0;
  fd.hips.roll = 0;
  fd.spine = { pitch: sitAnchor.spine?.pitch || 0, yaw: 0, roll: 0 };
  fd.spineDistribution = materializeSpineDistribution(fd);
  fd.head = { pitch: sitAnchor.head?.pitch || 0, yaw: 0, roll: 0 };

  // Keep stance foot near its planted location (nudged slightly outward if tucked past midline)
  const stSide = stanceIdx ? 1 : -1;
  const actSide = activeIdx ? 1 : -1;
  const stX = stFoot.planted ? stSide * Math.max(0.105 * s, Math.min(0.16 * s, stSide * stLoc[0])) : stSide * 0.115 * s;
  const actX = actSide * Math.max(0.115 * s, Math.abs(stX));
  localToRoot(fd.root, stX, 0, footFwd, fd.feet[stanceIdx].pos);
  localToRoot(fd.root, actX, 0, footFwd, fd.feet[activeIdx].pos);
  fd.feet[stanceIdx].yaw = (fd.root.yaw || 0) + stSide * 0.06;
  fd.feet[activeIdx].yaw = (fd.root.yaw || 0) + actSide * 0.06;
  for (let i = 0; i < 2; i++) {
    fd.feet[i].pitch = 0;
    fd.feet[i].toeBend = 0;
    fd.feet[i].planted = true;
    fd.feet[i].rocker = 2;
    fd.feet[i].anklePos = null;
    fd.feet[i].knee = null;
    fd.feet[i].quat = null;
  }

  // Carry hands forward/back with the pelvis dz shift so hands stay flush on the clothed lap
  if (Math.abs(dzShift) > 1e-4) {
    const yaw = fd.root.yaw || 0;
    const sn = Math.sin(yaw);
    const cs = Math.cos(yaw);
    for (let i = 0; i < 2; i++) {
      fd.hands[i].pos[0] += sn * dzShift;
      fd.hands[i].pos[2] += cs * dzShift;
    }
  }

  // Preserve dynamic garmentLag so cloth never drops to zero during uncrossing
  fd.garmentLag = blendGarmentLag(sitAnchor.garmentLag, sitAnchor.garmentLag, 0);
  return fd;
}

/**
 * Plans a raised/widened clearance trajectory to uncross (`mode: 'uncross'`) or cross
 * (`mode: 'cross'`) seated legs with zero shin-through-shin clip, zero shoe-through-seat
 * clip, and smooth body-clear hand movement.
 */
export function planUncrossLegs(figure, poseA, poseB, seat = null, opts = {}) {
  const s = Math.max(0.1, figure.dims.scale);
  const invS = 1 / s;
  const isCross = opts.mode === 'cross';
  const crossedPose = isCross ? poseB : poseA;
  const flatPose = isCross ? poseA : poseB;

  // Identify which leg is crossed / elevated (0 = right, 1 = left)
  const lj0 = legJoints(figure, crossedPose, 0);
  const lj1 = legJoints(figure, crossedPose, 1);
  const r = crossedPose.root || { x: 0, y: 0, z: 0, yaw: 0 };
  const f0Free = !crossedPose.feet[0].planted || Boolean(crossedPose.feet[0].anklePos);
  const f1Free = !crossedPose.feet[1].planted || Boolean(crossedPose.feet[1].anklePos);
  let activeIdx = 0;
  if (f0Free && !f1Free) activeIdx = 0;
  else if (f1Free && !f0Free) activeIdx = 1;
  else if (lj0.ankle[1] > lj1.ankle[1] + 0.015 * s) activeIdx = 0;
  else if (lj1.ankle[1] > lj0.ankle[1] + 0.015 * s) activeIdx = 1;
  else {
    const a0x = rootToLocal(r, lj0.ankle, [0, 0, 0])[0];
    const a1x = rootToLocal(r, lj1.ankle, [0, 0, 0])[0];
    activeIdx = a0x > -a1x ? 0 : 1;
  }

  const targetFlat = flatPose || buildFeetDownMatchPose(figure, crossedPose, seat, activeIdx);
  const startPose = isCross ? targetFlat : crossedPose;
  const endPose = isCross ? crossedPose : targetFlat;

  const hipsRigOf = (p) => ({
    dx: (p.hips.dx || 0) * invS,
    dy: (p.hips.dy || 0) * invS,
    dz: (p.hips.dz || 0) * invS,
    pitch: p.hips.pitch || 0,
    yaw: p.hips.yaw || 0,
    roll: p.hips.roll || 0,
  });

  const hipsA = hipsRigOf(startPose);
  const hipsB = hipsRigOf(endPose);
  const legsA = [poseToRigLeg(figure, startPose, 0, hipsA), poseToRigLeg(figure, startPose, 1, hipsA)];
  const legsB = [poseToRigLeg(figure, endPose, 0, hipsB), poseToRigLeg(figure, endPose, 1, hipsB)];
  const angA = [legAnglesOf(legsA[0], null, -1), legAnglesOf(legsA[1], null, 1)];
  const angB = [legAnglesOf(legsB[0], null, -1), legAnglesOf(legsB[1], null, 1)];
  const qA = [legsA[0].quat.clone(), legsA[1].quat.clone()];
  const qB = [legsB[0].quat.clone(), legsB[1].quat.clone()];

  const stanceIdx = 1 - activeIdx;
  const stDist = legsA[stanceIdx].planted && legsB[stanceIdx].planted
    ? Math.hypot(legsA[stanceIdx].pos[0] - legsB[stanceIdx].pos[0], legsA[stanceIdx].pos[2] - legsB[stanceIdx].pos[2])
    : 0;
  const stanceLift = stDist > 0.008 ? Math.min(0.032, 0.012 + stDist * 0.22) : 0;

  let normSeat = null;
  if (seat && (seat.piece || seat.top != null || seat.y != null)) {
    try {
      normSeat = normalizeSeat(figure, seat.piece || {
        x: seat.x ?? r.x,
        y: seat.floorY ?? r.y ?? 0,
        z: seat.z ?? r.z,
        yaw: seat.yaw ?? r.yaw ?? 0,
        top: (seat.y ?? 0.45 * s) - (seat.floorY ?? r.y ?? 0),
        width: seat.width ?? 0.48,
        depth: seat.depth ?? 0.46,
      });
    } catch {
      normSeat = null;
    }
  }

  const evalHipsAt = (u) => {
    const wp = win5(u, 0.14, 0.86);
    const actSign = activeIdx ? 1 : -1;
    const cw = bell5(u, 0.08, 0.44, 0.90);
    return {
      dx: lerp(hipsA.dx, hipsB.dx, wp) - actSign * 0.006 * cw,
      dy: lerp(hipsA.dy, hipsB.dy, wp) + 0.0025 * bell5(u, 0.12, 0.48, 0.88),
      dz: lerp(hipsA.dz, hipsB.dz, wp),
      pitch: lerp(hipsA.pitch, hipsB.pitch, wp),
      yaw: lerpAngle(hipsA.yaw, hipsB.yaw, wp),
      roll: lerp(hipsA.roll, hipsB.roll, wp) + actSign * 0.014 * cw,
    };
  };

  const isLongCoat = effectiveHemOf(figure) < -0.30 && !hasApronOf(figure);

  const evalLegsWithKey = (hips, u, key) => {
    const out = [null, null];
    const actSign = activeIdx ? 1 : -1;
    const stSign = stanceIdx ? 1 : -1;

    // 1. Stance leg
    const stHip = hipOf(hips, stSign);
    if (legsA[stanceIdx].planted && legsB[stanceIdx].planted) {
      const [st0, st1] = isCross ? [0.06, 0.38] : [0.56, 0.88];
      const w = win5(u, st0, st1);
      const lift = stanceLift > 1e-4 ? stanceLift * bell5(u, st0, 0.5 * (st0 + st1), st1) : 0;
      const la = legsA[stanceIdx];
      const lb = legsB[stanceIdx];
      const leg = buildFootLeg(stHip, stSign, {
        x: lerp(la.pos[0], lb.pos[0], w),
        y: lerp(la.pos[1], lb.pos[1], w) + lift,
        z: lerp(la.pos[2], lb.pos[2], w),
        yaw: lerpAngle(la.yaw, lb.yaw, w) * RAD2DEG,
        lift: lerp(la.pitch, lb.pitch, w) * RAD2DEG,
        knee: lerp(la.kneeDeg ?? 6, lb.kneeDeg ?? 6, w),
      });
      leg.planted = lift <= 0.0006;
      out[stanceIdx] = leg;
    } else {
      const w = win5(u, 0.14, 0.86);
      out[stanceIdx] = buildFreeLeg(stHip, stSign, {
        out: lerp(angA[stanceIdx].out, angB[stanceIdx].out, w),
        up: lerp(angA[stanceIdx].up, angB[stanceIdx].up, w),
        bend: lerp(angA[stanceIdx].bend, angB[stanceIdx].bend, w),
        turn: lerp(angA[stanceIdx].turn, angB[stanceIdx].turn, w),
        point: 23,
      });
    }

    // 2. Active leg: raised & widened clearance mid-key over the stance thigh/shin
    const actHip = hipOf(hips, actSign);
    const [l0, l1] = isCross ? [0.16, 0.86] : [0.14, 0.84];
    if (u <= l0 && legsA[activeIdx].planted) {
      const la = legsA[activeIdx];
      out[activeIdx] = buildFootLeg(actHip, actSign, {
        x: la.pos[0], y: la.pos[1], z: la.pos[2],
        yaw: la.yaw * RAD2DEG, lift: la.pitch * RAD2DEG, knee: la.kneeDeg ?? 6,
      });
    } else if (u >= l1 && legsB[activeIdx].planted) {
      const lb = legsB[activeIdx];
      out[activeIdx] = buildFootLeg(actHip, actSign, {
        x: lb.pos[0], y: lb.pos[1], z: lb.pos[2],
        yaw: lb.yaw * RAD2DEG, lift: lb.pitch * RAD2DEG, knee: lb.kneeDeg ?? 6,
      });
    } else {
      const aA = angA[activeIdx];
      const aB = angB[activeIdx];
      const v = clamp((u - l0) / (l1 - l0), 0, 1);
      const wUp = isCross ? win5(v, 0.00, 0.48) : win5(v, 0.52, 1.00);
      const wOut = isCross ? win5(v, 0.22, 0.74) : win5(v, 0.24, 0.76);
      const wBend = isCross ? win5(v, 0.02, 0.70) : win5(v, 0.28, 0.96);
      const wTurn = isCross ? win5(v, 0.14, 0.80) : win5(v, 0.20, 0.86);
      const bumpPeak = isCross ? 0.48 : 0.42;
      const bump = bell5(v, 0.0, bumpPeak, 1.0);
      const outBump = bell5(v, isCross ? 0.0 : 0.20, isCross ? 0.28 : 0.64, isCross ? 0.68 : 1.0);

      const maxUpDeg = isLongCoat ? Math.min(28, Math.max(aA.up, aB.up) + 14) : Math.min(36, Math.max(aA.up, aB.up) + 20);
      const curOut = clamp(lerp(aA.out, aB.out, wOut) + key.swingOut * outBump, -25, 56);
      const curUp = clamp(lerp(aA.up, aB.up, wUp) + key.liftUp * bump, -38, maxUpDeg);
      const minBendDeg = isLongCoat ? 64 : 8;
      const curBend = clamp(lerp(aA.bend, aB.bend, wBend) + key.bendBump * bump, minBendDeg, 128);
      const curTurn = clamp(lerp(aA.turn, aB.turn, wTurn), -84, 84);
      const freeLeg = buildFreeLeg(actHip, actSign, { out: curOut, up: curUp, bend: curBend, turn: curTurn, point: 14 });

      // Level the descending foot earlier so the pointed shoe tip clears y = 0 cleanly
      const wIn = win5(v, 0.0, 0.24);
      const wOutQ = legsB[activeIdx].planted ? win5(v, 0.38, 0.84) : win5(v, 0.72, 1.0);
      _ucQ1.copy(qA[activeIdx]).slerp(freeLeg.quat, wIn).slerp(qB[activeIdx], wOutQ);
      freeLeg.quat.copy(_ucQ1);
      freeLeg.planted = false;
      // Keep hanging ankle safely above floor while foot is angled so toe tip never dips below y = 0
      const minAnkleY = legsB[activeIdx].planted ? lerp(0.125, RIG.ankleY + 0.004, win5(v, 0.55, 1.0)) : 0.125;
      if (freeLeg.ankle[1] < minAnkleY) {
        freeLeg.ankle[1] = minAnkleY;
      }
      out[activeIdx] = freeLeg;
    }
    return out;
  };

  // Search raised/widened leg clearance keys
  const legCandidates = [
    { liftUp: 10, swingOut: 12, bendBump: -8 },
    { liftUp: 14, swingOut: 16, bendBump: -12 },
    { liftUp: 18, swingOut: 20, bendBump: -14 },
    { liftUp: 22, swingOut: 24, bendBump: -16 },
    { liftUp: 16, swingOut: 24, bendBump: -4 },
    { liftUp: 22, swingOut: 28, bendBump: -8 },
  ];
  const checkU = [0.20, 0.32, 0.44, 0.56, 0.68, 0.80];
  let bestKey = legCandidates[1];
  let bestCost = Infinity;
  for (let ci = 0; ci < legCandidates.length; ci++) {
    const k = legCandidates[ci];
    let tot = ci * 0.08;
    let mx = 0;
    for (let ui = 0; ui < checkU.length; ui++) {
      const u = checkU[ui];
      const h = evalHipsAt(u);
      const ls = evalLegsWithKey(h, u, k);
      const c = normSeat
        ? evaluateTransitionClearance(figure, ls, h, normSeat).cost
        : evalRawLegPairCost(figure, ls);
      tot += c;
      if (c > mx) mx = c;
    }
    if (tot < bestCost) {
      bestCost = tot;
      bestKey = k;
    }
    if (mx < 1e-4) break;
  }

  const evalBaseWithoutHands = (u, outBuf = null) => {
    const out = outBuf || createPoseBuffer();
    const uc = clamp(u, 0, 1);
    if (uc <= 0) return clonePoseInto(out, startPose);
    if (uc >= 1) return clonePoseInto(out, endPose);

    const w = minJerk(uc);
    out.root.x = lerp(startPose.root.x || 0, endPose.root.x || 0, w);
    out.root.y = lerp(startPose.root.y || 0, endPose.root.y || 0, w);
    out.root.z = lerp(startPose.root.z || 0, endPose.root.z || 0, w);
    out.root.yaw = lerpAngle(startPose.root.yaw || 0, endPose.root.yaw || 0, w);

    const h = evalHipsAt(uc);
    out.hips.dx = h.dx * s;
    out.hips.dy = h.dy * s;
    out.hips.dz = h.dz * s;
    out.hips.pitch = h.pitch;
    out.hips.yaw = h.yaw;
    out.hips.roll = h.roll;

    const legs = evalLegsWithKey(h, uc, bestKey);
    writeRigLegToFoot(out.feet[0], legs[0], out.root, s);
    writeRigLegToFoot(out.feet[1], legs[1], out.root, s);

    const dA = materializeSpineDistribution(startPose);
    const dB = materializeSpineDistribution(endPose);
    out.spine.pitch = lerpAngle(startPose.spine?.pitch || 0, endPose.spine?.pitch || 0, w);
    out.spine.yaw = lerpAngle(startPose.spine?.yaw || 0, endPose.spine?.yaw || 0, w);
    out.spine.roll = lerpAngle(startPose.spine?.roll || 0, endPose.spine?.roll || 0, w);
    const sd = out._pool ? out._pool.spineDistribution : {
      lumbar: { pitch: 0, yaw: 0, roll: 0 },
      thoracic: { pitch: 0, yaw: 0, roll: 0 },
      cervical: { pitch: 0, yaw: 0, roll: 0 },
    };
    for (const seg of ['lumbar', 'thoracic', 'cervical']) {
      sd[seg].pitch = lerpAngle(dA[seg].pitch, dB[seg].pitch, w);
      sd[seg].yaw = lerpAngle(dA[seg].yaw, dB[seg].yaw, w);
      sd[seg].roll = lerpAngle(dA[seg].roll, dB[seg].roll, w);
    }
    out.spineDistribution = sd;

    out.head.pitch = lerpAngle(startPose.head?.pitch || 0, endPose.head?.pitch || 0, w);
    out.head.yaw = lerpAngle(startPose.head?.yaw || 0, endPose.head?.yaw || 0, w);
    out.head.roll = lerpAngle(startPose.head?.roll || 0, endPose.head?.roll || 0, w);
    out.chestLift = lerp(startPose.chestLift || 0, endPose.chestLift || 0, w);
    out.shoulderBreath = lerp(startPose.shoulderBreath || 0, endPose.shoulderBreath || 0, w);
    out.shoulders = null;

    // Hands: clean base linear interpolation so `planBodyClearanceKey` computes exact clearance over the moving legs
    const uH = minJerk(uc);
    const yaw = out.root.yaw || 0;
    const cs = Math.cos(yaw);
    const sn = Math.sin(yaw);
    for (let i = 0; i < 2; i++) {
      const ha = startPose.hands[i];
      const hb = endPose.hands[i];
      const dh = out.hands[i];
      const lA = rootToLocal(startPose.root, ha.pos, [0, 0, 0]);
      const lB = rootToLocal(endPose.root, hb.pos, [0, 0, 0]);
      const lx = lerp(lA[0], lB[0], uH);
      const ly = lerp(lA[1], lB[1], uH);
      const lz = lerp(lA[2], lB[2], uH);
      dh.pos[0] = out.root.x + lx * cs + lz * sn;
      dh.pos[1] = out.root.y + ly;
      dh.pos[2] = out.root.z - lx * sn + lz * cs;
      const aLocked = Boolean(ha.quat && (ha.hold ?? 1) >= 0.95);
      const bLocked = Boolean(hb.quat && (hb.hold ?? 1) >= 0.95);
      if (ha.quat && hb.quat) {
        const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
        dh.quat = slerpQuatArray(ha.quat, hb.quat, uH, qBuf);
        dh.hold = lerp(ha.hold ?? 1, hb.hold ?? 1, uH);
      } else if (ha.quat) {
        const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
        dh.quat = normQuatArray(ha.quat, qBuf);
        dh.hold = (ha.hold ?? 1) * (1 - uH);
      } else if (hb.quat) {
        const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
        dh.quat = normQuatArray(hb.quat, qBuf);
        dh.hold = (hb.hold ?? 1) * uH;
      } else {
        dh.quat = null;
        dh.hold = 0;
      }
      dh.swivel = lerp(ha.swivel ?? 0, hb.swivel ?? 0, uH);
      dh.elbowCarry = lerp(ha.elbowCarry ?? 0, hb.elbowCarry ?? 0, uH);
      dh.elbowSpread = lerp(ha.elbowSpread ?? 0, hb.elbowSpread ?? 0, uH);
      dh.roll = aLocked && !hb.quat ? (hb.roll || 0) : (!ha.quat && bLocked ? (ha.roll || 0) : lerpAngle(ha.roll || 0, hb.roll || 0, uH));
      dh.floor = null;
      dh.shape = blendHandShape(ha.shape, hb.shape, uH);
      dh.softZone = null;
      dh.grip = null;
    }

    out.garmentLag = blendGarmentLag(
      startPose.garmentLag,
      endPose.garmentLag,
      w,
      out._pool ? out._pool.garmentLag : null,
    );
    out.gripTargets = null;
    out.wristLocked = false;
    return out;
  };

  // Run exact body-aware arm clearance over the uncrossing trajectory so hands/forearms NEVER clip rising knees/shins!
  const probeBuf = createPoseBuffer();
  const handClearance = planBodyClearanceKey(figure, startPose, endPose, {
    evalBasePose: (u) => {
      evalBaseWithoutHands(u, probeBuf);
      clampFreeFootAboveFloor(figure, probeBuf, startPose.root?.y ?? 0);
      return probeBuf;
    },
    stagger: false,
    seatedLegSweep: true,
    noCache: true,
  });

  return {
    figure,
    mode: isCross ? 'cross' : 'uncross',
    activeIdx,
    startPose,
    endPose,
    feetDownPose: targetFlat,
    legKey: bestKey,
    handClearance,
    evalBaseWithoutHands,
    scale: s,
  };
}

/** Evaluates a planned crossed-leg uncross / cross trajectory at progress `u in [0, 1]`. */
export function evalUncrossLegsPose(plan, u, out = null) {
  const uc = clamp(u, 0, 1);
  const dst = out || createPoseBuffer();
  if (uc <= 0) return clonePoseInto(dst, plan.startPose);
  if (uc >= 1) return clonePoseInto(dst, plan.endPose);
  plan.evalBaseWithoutHands(uc, dst);
  clampFreeFootAboveFloor(plan.figure, dst, plan.startPose.root?.y ?? 0);
  if (plan.handClearance?.active) {
    applyClearanceToHands(dst, plan.startPose, plan.endPose, uc, plan.handClearance, plan.scale);
  }
  return dst;
}

// ── Staggered Low-Work Transition Engine (`crouch` / `kneel` <-> Upright) ────

/**
 * Biomechanically staged transition for `crouch` / `kneel` <-> upright and `crouch` <-> `kneel`:
 * - Descending (`upright -> crouch/kneel`): steps feet cleanly into the staggered stance FIRST
 *   while pelvis stays upright, THEN lowers pelvis with smooth rear heel lift (`pitch === toeBend`,
 *   pivoting cleanly about the ball so toes stay strictly on `y = 0`) and body-clear arms!
 * - Ascending (`crouch/kneel -> upright`): lifts pelvis & rear knee smoothly FIRST while lowering
 *   the rear heel flat onto `y = 0` with arms widening clear of thighs, THEN steps feet aligned
 *   via `stance_transfer` and finishes body-clear arm placement!
 * - Shift (`crouch <-> kneel`): rises through a gentle mid-height clearance key while repositioning
 *   feet cleanly without dragging the flexed knee or toes along the floor.
 */
function evalLowWorkTransitionPose(figure, poseA, poseB, u, opts = {}) {
  const out = opts.out || createPoseBuffer();
  const uc = clamp(u, 0, 1);
  if (uc <= 0) return clonePoseInto(out, poseA);
  if (uc >= 1) return clonePoseInto(out, poseB);

  const s = Math.max(0.1, opts.scale ?? figure?.dims?.scale ?? 1.0);
  const dyA = poseA.hips?.dy || 0.9 * s;
  const dyB = poseB.hips?.dy || 0.9 * s;
  const isDescend = dyA - dyB > 0.14 * s;
  const isAscend = dyB - dyA > 0.14 * s;
  const ballZ = RIG.ball * s;

  // Build flat-foot version of a staggered low-work foot with exact C0 position match at the step/rock boundary
  const flattenFootAtBall = (f) => ({
    pos: [f.pos[0], f.pos[1], f.pos[2]],
    yaw: f.yaw || 0,
    pitch: 0,
    toeBend: 0,
    planted: true,
    rocker: 2,
    anklePos: null,
  });

  // Write a foot rocking smoothly between flat (pitch = 0) and lifted-heel (pitch = toeBend = targetPitch) around ball
  const writeRockingFoot = (dst, srcFoot, rockU) => {
    const yaw = srcFoot.yaw || 0;
    const p = (srcFoot.pitch || 0) * rockU;
    const tb = (srcFoot.toeBend || 0) * rockU;
    dst.pos[0] = srcFoot.pos[0];
    dst.pos[1] = srcFoot.pos[1];
    dst.pos[2] = srcFoot.pos[2];
    dst.yaw = yaw;
    dst.pitch = p;
    dst.toeBend = Math.max(tb, p > 0 ? p : 0);
    dst.planted = true;
    dst.rocker = p > 0.02 ? 3 : 2;
    dst.anklePos = null;
  };

  const evalCore = (uVal, dstBuf) => {
    const dst = dstBuf || createPoseBuffer();
    // Smooth overlapping curves prevent leg reach-ceiling snaps & keep PELVIS_VERTICAL_ACCEL <= 6 m/s^2
    const wRoot = isDescend ? win5(uVal, 0.04, 0.90) : isAscend ? win5(uVal, 0.10, 0.96) : minJerk(uVal);
    const wDrop = isDescend ? win5(uVal, 0.02, 0.98) : isAscend ? win5(uVal, 0.02, 0.98) : minJerk(uVal);
    const wHand = minJerk(uVal);

    dst.root.x = lerp(poseA.root.x || 0, poseB.root.x || 0, wRoot);
    dst.root.y = lerp(poseA.root.y || 0, poseB.root.y || 0, wRoot);
    dst.root.z = lerp(poseA.root.z || 0, poseB.root.z || 0, wRoot);
    dst.root.yaw = lerpAngle(poseA.root.yaw || 0, poseB.root.yaw || 0, wRoot);

    let dxShift = 0;
    let stanceDip = 0;
    if (isDescend) {
      const flatB = [flattenFootAtBall(poseB.feet[0]), flattenFootAtBall(poseB.feet[1])];
      if (uVal <= 0.48) {
        const uStep = clamp(uVal / 0.48, 0, 1);
        dxShift = solveTransitionFeet(dst.feet, poseA.feet, flatB, poseA.hips, uStep, {
          ...opts,
          duration: Math.max(0.70, (opts.duration ?? 1.95) * 0.48),
          footStrategy: 'stance_transfer',
        }, s) * bell5(uStep, 0, 0.5, 1);
      } else {
        const rockU = win5(uVal, 0.48, 0.98);
        writeRockingFoot(dst.feet[0], poseB.feet[0], rockU);
        writeRockingFoot(dst.feet[1], poseB.feet[1], rockU);
      }
      // Gentle knee-softening dip keeps pelvis strictly below leg-reach ceiling during wide kneel stance
      stanceDip = -0.075 * s * bell5(uVal, 0.0, 0.50, 1.0);
    } else if (isAscend) {
      const flatA = [flattenFootAtBall(poseA.feet[0]), flattenFootAtBall(poseA.feet[1])];
      if (uVal <= 0.52) {
        const rockU = 1 - win5(uVal, 0.02, 0.50);
        writeRockingFoot(dst.feet[0], poseA.feet[0], rockU);
        writeRockingFoot(dst.feet[1], poseA.feet[1], rockU);
      } else {
        const uStep = clamp((uVal - 0.52) / 0.48, 0, 1);
        dxShift = solveTransitionFeet(dst.feet, flatA, poseB.feet, poseA.hips, uStep, {
          ...opts,
          duration: Math.max(0.75, (opts.duration ?? 2.15) * 0.48),
          footStrategy: 'stance_transfer',
        }, s) * bell5(uStep, 0, 0.5, 1);
      }
      stanceDip = -0.075 * s * bell5(uVal, 0.0, 0.50, 1.0);
    } else {
      // Crouch <-> kneel: raise gently while smoothly shifting feet
      const flatA = [flattenFootAtBall(poseA.feet[0]), flattenFootAtBall(poseA.feet[1])];
      const flatB = [flattenFootAtBall(poseB.feet[0]), flattenFootAtBall(poseB.feet[1])];
      if (uVal < 0.24) {
        const rockU = 1 - win5(uVal, 0.0, 0.24);
        writeRockingFoot(dst.feet[0], poseA.feet[0], rockU);
        writeRockingFoot(dst.feet[1], poseA.feet[1], rockU);
      } else if (uVal <= 0.76) {
        const uStep = clamp((uVal - 0.24) / 0.52, 0, 1);
        dxShift = solveTransitionFeet(dst.feet, flatA, flatB, poseA.hips, uStep, {
          ...opts,
          duration: Math.max(0.70, (opts.duration ?? 1.85) * 0.52),
          footStrategy: 'stance_transfer',
        }, s) * bell5(uStep, 0, 0.5, 1);
      } else {
        const rockU = win5(uVal, 0.76, 1.0);
        writeRockingFoot(dst.feet[0], poseB.feet[0], rockU);
        writeRockingFoot(dst.feet[1], poseB.feet[1], rockU);
      }
    }

    // Hips (gentle mid-height clearance bump during crouch <-> kneel shift)
    const shiftLift = !isDescend && !isAscend ? 0.14 * s * bell5(uVal, 0.0, 0.50, 1.0) : 0;
    dst.hips.dx = lerp(poseA.hips.dx || 0, poseB.hips.dx || 0, wDrop) + dxShift;
    dst.hips.dy = lerp(dyA, dyB, wDrop) + shiftLift + stanceDip;
    dst.hips.dz = lerp(poseA.hips.dz || 0, poseB.hips.dz || 0, wDrop);
    dst.hips.pitch = lerpAngle(poseA.hips.pitch || 0, poseB.hips.pitch || 0, wDrop);
    dst.hips.yaw = lerpAngle(poseA.hips.yaw || 0, poseB.hips.yaw || 0, wDrop);
    dst.hips.roll = lerpAngle(poseA.hips.roll || 0, poseB.hips.roll || 0, wDrop);

    if (!opts.skipPelvisClamp) {
      applyPelvisReachCeiling(dst, s, figure, uVal);
    }

    // Spine + materialized 3-bone spineDistribution
    const dA = materializeSpineDistribution(poseA);
    const dB = materializeSpineDistribution(poseB);
    dst.spine.pitch = lerpAngle(poseA.spine?.pitch || 0, poseB.spine?.pitch || 0, wDrop);
    dst.spine.yaw = lerpAngle(poseA.spine?.yaw || 0, poseB.spine?.yaw || 0, wDrop);
    dst.spine.roll = lerpAngle(poseA.spine?.roll || 0, poseB.spine?.roll || 0, wDrop);
    const sd = dst._pool ? dst._pool.spineDistribution : {
      lumbar: { pitch: 0, yaw: 0, roll: 0 },
      thoracic: { pitch: 0, yaw: 0, roll: 0 },
      cervical: { pitch: 0, yaw: 0, roll: 0 },
    };
    for (const seg of ['lumbar', 'thoracic', 'cervical']) {
      sd[seg].pitch = lerpAngle(dA[seg].pitch, dB[seg].pitch, wDrop);
      sd[seg].yaw = lerpAngle(dA[seg].yaw, dB[seg].yaw, wDrop);
      sd[seg].roll = lerpAngle(dA[seg].roll, dB[seg].roll, wDrop);
    }
    dst.spineDistribution = sd;

    dst.head.pitch = lerpAngle(poseA.head?.pitch || 0, poseB.head?.pitch || 0, wRoot);
    dst.head.yaw = lerpAngle(poseA.head?.yaw || 0, poseB.head?.yaw || 0, wRoot);
    dst.head.roll = lerpAngle(poseA.head?.roll || 0, poseB.head?.roll || 0, wRoot);
    dst.chestLift = lerp(poseA.chestLift || 0, poseB.chestLift || 0, wDrop);
    dst.shoulderBreath = lerp(poseA.shoulderBreath || 0, poseB.shoulderBreath || 0, wDrop);
    dst.shoulders = null;

    // Preserve dynamic clothSwing across low-work descent / rise
    dst.garmentLag = blendGarmentLag(
      poseA.garmentLag,
      poseB.garmentLag,
      wDrop,
      dst._pool ? dst._pool.garmentLag : null,
    );

    // Hands: base root-local blend (augmented by body-aware clearance mid-key below)
    for (let i = 0; i < 2; i++) {
      const ha = poseA.hands[i];
      const hb = poseB.hands[i];
      const dh = dst.hands[i];
      const lA = rootToLocal(poseA.root, ha.pos, [0, 0, 0]);
      const lB = rootToLocal(poseB.root, hb.pos, [0, 0, 0]);
      localToRoot(dst.root, lerp(lA[0], lB[0], wHand), lerp(lA[1], lB[1], wHand), lerp(lA[2], lB[2], wHand), dh.pos);

      const aLocked = Boolean(ha.quat && (ha.hold ?? 1) >= 0.95);
      const bLocked = Boolean(hb.quat && (hb.hold ?? 1) >= 0.95);
      if (ha.quat && hb.quat) {
        const qBuf = dst._pool ? dst._pool.handQuat[i] : [0, 0, 0, 1];
        dh.quat = slerpQuatArray(ha.quat, hb.quat, wHand, qBuf);
        dh.hold = lerp(ha.hold ?? 1, hb.hold ?? 1, wHand);
      } else if (ha.quat) {
        const qBuf = dst._pool ? dst._pool.handQuat[i] : [0, 0, 0, 1];
        dh.quat = normQuatArray(ha.quat, qBuf);
        dh.hold = (ha.hold ?? 1) * (1 - wHand);
      } else if (hb.quat) {
        const qBuf = dst._pool ? dst._pool.handQuat[i] : [0, 0, 0, 1];
        dh.quat = normQuatArray(hb.quat, qBuf);
        dh.hold = (hb.hold ?? 1) * wHand;
      } else {
        dh.quat = null;
        dh.hold = 0;
      }
      dh.swivel = lerp(ha.swivel ?? 0, hb.swivel ?? 0, wHand);
      dh.elbowCarry = lerp(ha.elbowCarry ?? 0, hb.elbowCarry ?? 0, wHand);
      dh.elbowSpread = lerp(ha.elbowSpread ?? 0, hb.elbowSpread ?? 0, wHand);
      dh.roll = aLocked && !hb.quat ? (hb.roll || 0) : (!ha.quat && bLocked ? (ha.roll || 0) : lerpAngle(ha.roll || 0, hb.roll || 0, wHand));
      dh.floor = null;
      dh.shape = blendHandShape(ha.shape, hb.shape, wHand);
      dh.softZone = null;
      dh.grip = null;
    }
    dst.wristLocked = false;
    dst.gripTargets = null;
    return dst;
  };

  let clearance = opts.clearancePlan;
  if (!clearance && opts.bodyClearance !== false && figure) {
    const pBuf = createPoseBuffer();
    clearance = planBodyClearanceKey(figure, poseA, poseB, {
      evalBasePose: (t) => evalCore(t, pBuf),
      stagger: false,
      usePlateau: true,
      noCache: true,
    });
  }

  evalCore(uc, out);
  if (clearance?.active) {
    applyClearanceToHands(out, poseA, poseB, uc, clearance, s);
  }
  return out;
}

// ── Schenkman Sit-to-Stand / Kralj Stand-to-Sit Auto-Bridge ──────────────────

function maxFeetGap(poseA, poseB) {
  let g = 0;
  for (let i = 0; i < 2; i++) {
    const a = poseA.feet[i].pos;
    const b = poseB.feet[i].pos;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (d > g) g = d;
  }
  return g;
}

/**
 * Pure biomechanical bridge pose between a seated anchor pose and a standing/low-work anchor pose
 * driven by Schenkman et al. (1990) `evalSitToStand` or Kralj et al. (1990) `evalStandToSit`,
 * with automatic raised-knee uncrossing before any hip lift, body-aware arm clearance around the
 * dressed torso/thighs, and full `garmentLag` preservation.
 */
function preserveDynamicGarmentLag(p, srcLag, dstLag, wLag) {
  if (!srcLag && !dstLag) return;
  const hasOwnSwing =
    p.garmentLag &&
    (Math.abs(p.garmentLag.hemZ || 0) > 1e-4 ||
      Math.abs(p.garmentLag.hemX || 0) > 1e-4 ||
      Math.abs(p.garmentLag.midZ || 0) > 1e-4);
  if (!hasOwnSwing) {
    p.garmentLag = blendGarmentLag(srcLag, dstLag || srcLag, wLag);
  }
}

function evalSitStandBridgePose(figure, seat, u, direction, sitAnchor, standAnchor, opts = {}) {
  const s = figure.dims.scale;
  const uc = clamp(u, 0, 1);

  // Direct seated cross / uncross bridges (`sit <-> sit_crossed`)
  if (direction === 'cross' || direction === 'uncross') {
    if (direction === 'uncross' && opts.sittingUncrossPlan) {
      const sp = opts.sittingUncrossPlan;
      const tLocal = sp.at + uc * sp.take;
      const p = clonePoseFull(sp.pose(tLocal));
      clampFreeFootAboveFloor(figure, p, seat?.floorY ?? sitAnchor.root?.y ?? 0);
      preserveDynamicGarmentLag(p, sitAnchor.garmentLag, standAnchor.garmentLag, uc);
      return p;
    }
    if (direction === 'cross' && opts.sittingCrossPlan) {
      const sp = opts.sittingCrossPlan;
      const tLocal = sp.at + (1 - uc) * sp.take;
      const p = clonePoseFull(sp.pose(tLocal));
      clampFreeFootAboveFloor(figure, p, seat?.floorY ?? sitAnchor.root?.y ?? 0);
      preserveDynamicGarmentLag(p, standAnchor.garmentLag, sitAnchor.garmentLag, uc);
      return p;
    }
    const ucPlan = opts.uncrossPlan || planUncrossLegs(
      figure,
      direction === 'cross' ? standAnchor : sitAnchor,
      direction === 'cross' ? sitAnchor : standAnchor,
      seat,
      { mode: direction },
    );
    return evalUncrossLegsPose(ucPlan, uc, opts.out || null);
  }

  // Compound seated <-> low-work bridges (`sit / sit_crossed <-> crouch / kneel`)
  if (direction === 'sit_to_low' || direction === 'low_to_sit' || direction === 'low_to_sit_cross') {
    const floorY = seat?.floorY ?? sitAnchor.root.y ?? standAnchor.root.y ?? 0;
    const seatYaw = seat?.yaw ?? sitAnchor.root.yaw ?? 0;
    const baseFeetPose = opts.uncrossPlan?.feetDownPose || sitAnchor;
    const midX = 0.5 * (baseFeetPose.feet[0].pos[0] + baseFeetPose.feet[1].pos[0]);
    const midZ = 0.5 * (baseFeetPose.feet[0].pos[2] + baseFeetPose.feet[1].pos[2]);
    const midStand = opts.midStandPose || (() => {
      const cs = figure.restPose({ x: midX, y: floorY, z: midZ, yaw: seatYaw });
      cs.garmentLag = blendGarmentLag(sitAnchor.garmentLag, standAnchor.garmentLag, 0.5);
      return cs;
    })();
    if (direction === 'sit_to_low') {
      const split = opts.hasUncross ? 0.68 : 0.54;
      if (uc <= split) {
        return evalSitStandBridgePose(figure, seat, uc / split, 'stand', sitAnchor, midStand, {
          ...opts,
          bridgeDuration: (opts.bridgeDuration ?? 2.80) * split,
        });
      }
      return evalLowWorkTransitionPose(figure, midStand, standAnchor, (uc - split) / (1 - split), {
        scale: s,
        duration: Math.max(0.85, (opts.bridgeDuration ?? 2.80) * (1 - split)),
        clearancePlan: opts.lowClearancePlan || null,
      });
    } else {
      const split = direction === 'low_to_sit_cross' ? 0.36 : 0.44;
      if (uc <= split) {
        return evalLowWorkTransitionPose(figure, standAnchor, midStand, uc / split, {
          scale: s,
          duration: Math.max(0.85, (opts.bridgeDuration ?? 2.95) * split),
          clearancePlan: opts.lowClearancePlan || null,
        });
      }
      return evalSitStandBridgePose(
        figure,
        seat,
        (uc - split) / (1 - split),
        direction === 'low_to_sit_cross' ? 'sit_cross' : 'sit',
        sitAnchor,
        midStand,
        { ...opts, bridgeDuration: (opts.bridgeDuration ?? 2.95) * (1 - split) },
      );
    }
  }

  // Compound stand -> sit_crossed: first sit flat via Kralj stand-to-sit, brief planted pause, then raise-cross!
  if (direction === 'sit_cross') {
    const uSitEnd = 0.54;
    const uPauseEnd = 0.60;
    if (opts.sittingCrossPlan) {
      const sp = opts.sittingCrossPlan;
      const feetDownPose = opts.feetDownPose || sp.endPose;
      if (uc <= uSitEnd) {
        const fdWithLag = clonePoseFull(feetDownPose);
        preserveDynamicGarmentLag(fdWithLag, standAnchor.garmentLag, sitAnchor.garmentLag, 0.5);
        return evalSitStandBridgePose(figure, seat, uc / uSitEnd, 'sit', fdWithLag, standAnchor, {
          ...opts,
          autoUncross: false,
          uncrossPlan: null,
          sittingCrossPlan: null,
          bridgeDuration: (opts.bridgeDuration ?? 4.10) * uSitEnd,
        });
      }
      if (uc <= uPauseEnd) {
        const p = clonePoseFull(feetDownPose);
        preserveDynamicGarmentLag(p, standAnchor.garmentLag, sitAnchor.garmentLag, 0.5);
        return p;
      }
      const uCross = (uc - uPauseEnd) / (1 - uPauseEnd);
      const p = clonePoseFull(sp.pose(sp.at + (1 - uCross) * sp.take));
      clampFreeFootAboveFloor(figure, p, seat?.floorY ?? sitAnchor.root?.y ?? 0);
      preserveDynamicGarmentLag(p, standAnchor.garmentLag, sitAnchor.garmentLag, 0.5 + 0.5 * uCross);
      return p;
    }
    const crossPlan = opts.uncrossPlan || planUncrossLegs(figure, null, sitAnchor, seat, { mode: 'cross' });
    const feetDownPose = crossPlan.feetDownPose;
    if (uc <= uSitEnd) {
      return evalSitStandBridgePose(figure, seat, uc / uSitEnd, 'sit', feetDownPose, standAnchor, {
        ...opts,
        autoUncross: false,
        uncrossPlan: null,
        bridgeDuration: (opts.bridgeDuration ?? 4.10) * uSitEnd,
      });
    }
    if (uc <= uPauseEnd) {
      return clonePoseFull(feetDownPose);
    }
    return evalUncrossLegsPose(crossPlan, (uc - uPauseEnd) / (1 - uPauseEnd), opts.out || null);
  }

  const isStand = direction === 'stand';
  if (uc <= 0) return clonePoseFull(isStand ? sitAnchor : standAnchor);
  if (uc >= 1) return clonePoseFull(isStand ? standAnchor : sitAnchor);

  // Automatic Uncross Before Any Rise: whenever starting from a crossed-leg pose,
  // ALWAYS uncross to both feet planted flat on floor + brief pause BEFORE hips lift!
  const needsUncross = isStand && (opts.hasUncross || (opts.autoUncross !== false && isCrossedLegsPose(figure, sitAnchor)));
  if (needsUncross) {
    const ucFrac = clamp(opts.uncrossFrac ?? 0.38, 0.25, 0.50);
    const pauseFrac = clamp(opts.pauseFrac ?? 0.05, 0.03, 0.10);
    const pauseEnd = ucFrac + pauseFrac;

    if (opts.sittingUncrossPlan) {
      const sp = opts.sittingUncrossPlan;
      const fdPose = opts.feetDownPose || sp.endPose;
      const preserveSeatedLag = (p, wLag) => {
        const srcLag = sitAnchor.garmentLag;
        const dstLag = standAnchor.garmentLag;
        if (!srcLag && !dstLag) return;
        const hasOwnSwing =
          p.garmentLag &&
          (Math.abs(p.garmentLag.hemZ || 0) > 1e-4 ||
            Math.abs(p.garmentLag.hemX || 0) > 1e-4 ||
            Math.abs(p.garmentLag.midZ || 0) > 1e-4);
        if (!hasOwnSwing) {
          p.garmentLag = blendGarmentLag(srcLag, dstLag || srcLag, wLag);
        }
      };
      if (uc <= ucFrac) {
        const tLocal = sp.at + (uc / ucFrac) * sp.take;
        const p = clonePoseFull(sp.pose(tLocal));
        clampFreeFootAboveFloor(figure, p, seat?.floorY ?? sitAnchor.root?.y ?? 0);
        preserveSeatedLag(p, 0.25 * (uc / ucFrac));
        return p;
      }
      if (uc <= pauseEnd) {
        const p = clonePoseFull(fdPose);
        preserveSeatedLag(p, 0.25 + 0.10 * ((uc - ucFrac) / Math.max(1e-4, pauseEnd - ucFrac)));
        return p;
      }
      const fdWithLag = clonePoseFull(fdPose);
      preserveSeatedLag(fdWithLag, 0.35);
      return evalSitStandBridgePose(figure, seat, (uc - pauseEnd) / (1 - pauseEnd), 'stand', fdWithLag, standAnchor, {
        ...opts,
        hasUncross: false,
        autoUncross: false,
        sittingUncrossPlan: null,
        uncrossPlan: null,
        bridgeDuration: (opts.bridgeDuration ?? 3.40) * (1 - pauseEnd),
      });
    }

    const ucPlan = opts.uncrossPlan || planUncrossLegs(figure, sitAnchor, null, seat, { mode: 'uncross' });
    const fdPose = ucPlan.feetDownPose;
    if (uc <= ucFrac) {
      return evalUncrossLegsPose(ucPlan, uc / ucFrac, opts.out || null);
    }
    if (uc <= pauseEnd) {
      return clonePoseFull(fdPose);
    }
    return evalSitStandBridgePose(figure, seat, (uc - pauseEnd) / (1 - pauseEnd), 'stand', fdPose, standAnchor, {
      ...opts,
      hasUncross: false,
      autoUncross: false,
      uncrossPlan: null,
      bridgeDuration: (opts.bridgeDuration ?? 3.40) * (1 - pauseEnd),
    });
  }

  const floorY = seat?.floorY ?? standAnchor.root.y ?? sitAnchor.root.y ?? 0;
  const seatY = seat?.y ?? (sitAnchor.hips.dy - figure.dims.seatDrop + floorY);
  const seatHeightLocal = Math.max(0.20 * s, seatY - floorY);
  const standY = standAnchor.hips.dy;
  const sitY = sitAnchor.hips.dy;

  const footGap = maxFeetGap(sitAnchor, standAnchor);
  const nearTol = (opts.nearAlignedThreshold ?? 0.02) * s;
  const standArmCross = detectLimbCrossing(figure, sitAnchor, standAnchor);
  const standHasSpecialArms =
    standArmCross.arms[0].wrapsTorso ||
    standArmCross.arms[1].wrapsTorso ||
    standArmCross.arms[0].endsCrossed ||
    standArmCross.arms[1].endsCrossed ||
    standArmCross.arms[0].startsCrossed ||
    standArmCross.arms[1].startsCrossed ||
    standArmCross.armsCrossEachOther;
  const needsStepAlign = footGap >= nearTol || standHasSpecialArms;

  // Build an upright standing pose centered directly over `sitAnchor`'s planted feet
  // so rising/descending happens with strictly pinned feet (`0.000 mm` skate), then any
  // offset or special arm wrap to `standAnchor` is covered cleanly while standing!
  const midFootX = 0.5 * (sitAnchor.feet[0].pos[0] + sitAnchor.feet[1].pos[0]);
  const midFootZ = 0.5 * (sitAnchor.feet[0].pos[2] + sitAnchor.feet[1].pos[2]);
  const seatYaw = seat?.yaw ?? sitAnchor.root.yaw ?? 0;

  const evalPureTransferCore = (uT, targetStand, dstBuf = null) => {
    const startPose = isStand ? sitAnchor : targetStand;
    const endPose = isStand ? targetStand : sitAnchor;
    // Smooth C2 Schenkman / Kralj vertical & forward curves (eliminates piecewise-linear ROOT_ACCEL spikes
    // while keeping authentic 35-40 deg forward trunk lean BEFORE hips lift on rising and 30-35 deg on sitting)
    const liftW = isStand ? win5(uT, 0.22, 0.94) : (1 - win5(uT, 0.06, 0.78));
    const rootW = liftW;
    const handW = isStand ? win5(uT, 0.08, 0.92) : win5(uT, 0.08, 0.92);
    const out = dstBuf ? clonePoseInto(dstBuf, startPose) : clonePoseFull(startPose);

    // Root moves smoothly from seat to above planted feet
    out.root.x = lerp(sitAnchor.root.x, targetStand.root.x, rootW);
    out.root.y = lerp(sitAnchor.root.y || 0, targetStand.root.y || 0, rootW);
    out.root.z = lerp(sitAnchor.root.z, targetStand.root.z, rootW);
    out.root.yaw = lerpAngle(sitAnchor.root.yaw || 0, targetStand.root.yaw || 0, rootW);

    // Pelvis height follows smooth C2 curve anchored to sitY & standY (with subtle cushion settle on sit-down)
    const cushionDrop = !isStand ? 0.012 * s * bell5(uT, 0.72, 0.88, 1.0) : 0;
    out.hips.dx = lerp(sitAnchor.hips.dx || 0, targetStand.hips.dx || 0, rootW);
    out.hips.dy = lerp(sitY, standY, clamp(liftW, 0, 1)) - cushionDrop;
    out.hips.dz = lerp(sitAnchor.hips.dz || 0, targetStand.hips.dz || 0, rootW);
    out.hips.pitch = lerpAngle(sitAnchor.hips.pitch || 0, targetStand.hips.pitch || 0, rootW);
    out.hips.yaw = lerpAngle(sitAnchor.hips.yaw || 0, targetStand.hips.yaw || 0, rootW);
    out.hips.roll = lerpAngle(sitAnchor.hips.roll || 0, targetStand.hips.roll || 0, rootW);

    // Spine & materialized 3-bone distribution carry Schenkman forward trunk lean (~37 deg) before seat-off
    const distStart = materializeSpineDistribution(startPose);
    const distEnd = materializeSpineDistribution(endPose);
    const baseBlendW = minJerk(uT);
    const baseSpinePitch = lerpAngle(startPose.spine?.pitch || 0, endPose.spine?.pitch || 0, baseBlendW);
    const baseSpineYaw = lerpAngle(startPose.spine?.yaw || 0, endPose.spine?.yaw || 0, baseBlendW);
    const baseSpineRoll = lerpAngle(startPose.spine?.roll || 0, endPose.spine?.roll || 0, baseBlendW);

    const leanBell = isStand ? bell5(uT, 0.0, 0.36, 0.96) : bell5(uT, 0.04, 0.62, 1.0);
    const extraLean = (isStand ? 0.62 : 0.56) * leanBell;
    out.spine.pitch = baseSpinePitch + extraLean;
    out.spine.yaw = baseSpineYaw;
    out.spine.roll = baseSpineRoll;

    const leanDist = distributeSpine(extraLean, 0, 0, { gazeStabilize: 0.55 });
    const sd = out._pool
      ? out._pool.spineDistribution
      : {
          lumbar: { pitch: 0, yaw: 0, roll: 0 },
          thoracic: { pitch: 0, yaw: 0, roll: 0 },
          cervical: { pitch: 0, yaw: 0, roll: 0 },
        };
    for (const seg of ['lumbar', 'thoracic', 'cervical']) {
      sd[seg].pitch = lerpAngle(distStart[seg].pitch, distEnd[seg].pitch, baseBlendW) + leanDist[seg].pitch;
      sd[seg].yaw = lerpAngle(distStart[seg].yaw, distEnd[seg].yaw, baseBlendW) + leanDist[seg].yaw;
      sd[seg].roll = lerpAngle(distStart[seg].roll, distEnd[seg].roll, baseBlendW) + leanDist[seg].roll;
    }
    out.spineDistribution = sd;

    // Gaze counter-pitch keeps head level through forward trunk lean
    out.head.pitch = lerpAngle(startPose.head?.pitch || 0, endPose.head?.pitch || 0, baseBlendW) - 0.32 * extraLean;
    out.head.yaw = lerpAngle(startPose.head?.yaw || 0, endPose.head?.yaw || 0, baseBlendW);
    out.head.roll = lerpAngle(startPose.head?.roll || 0, endPose.head?.roll || 0, baseBlendW);
    out.chestLift = lerp(startPose.chestLift || 0, endPose.chestLift || 0, baseBlendW);

    // Dynamic garmentLag smoothly preserved across sit-stand / stand-sit bridges
    out.garmentLag = blendGarmentLag(
      startPose.garmentLag,
      endPose.garmentLag,
      baseBlendW,
      out._pool ? out._pool.garmentLag : null,
    );

    // Feet: strictly pinned on floor (`0.000 mm` skate when aligned)
    solveTransitionFeet(
      out.feet,
      startPose.feet,
      endPose.feet,
      startPose.hips,
      baseBlendW,
      { footStrategy: 'pin', nearAlignedThreshold: 0.05 },
      s,
    );

    // Hands: smooth minimum-jerk travel (augmented by body-aware `transferClearance` below)
    const snY = Math.sin(out.root.yaw);
    const csY = Math.cos(out.root.yaw);
    const useCustomClear = Boolean(opts.transferClearance?.active || opts.skipDefaultArc);
    const balanceFwd = useCustomClear ? 0 : 0.045 * s * Math.sin(pi * handW) * Math.min(1, extraLean / 0.45);
    const outArc = useCustomClear ? 0 : (figure.garments ? 0.045 : 0.0) * s * Math.sin(pi * handW);
    for (let i = 0; i < 2; i++) {
      const ha = startPose.hands[i];
      const hb = endPose.hands[i];
      const dh = out.hands[i];
      const side = i ? 1 : -1;
      dh.pos[0] = lerp(ha.pos[0], hb.pos[0], handW) + snY * balanceFwd + csY * (side * outArc);
      dh.pos[1] = lerp(ha.pos[1], hb.pos[1], handW) + (useCustomClear ? 0 : 0.025 * s * Math.sin(pi * handW));
      dh.pos[2] = lerp(ha.pos[2], hb.pos[2], handW) + csY * balanceFwd - snY * (side * outArc);
      dh.swivel = lerp(ha.swivel ?? figure.standingSwivel ?? -0.58, hb.swivel ?? figure.standingSwivel ?? -0.72, handW);
      dh.elbowCarry = lerp(ha.elbowCarry ?? 0, hb.elbowCarry ?? 0, handW);
      dh.elbowSpread = lerp(ha.elbowSpread ?? 0, hb.elbowSpread ?? 0, handW);
      const aLocked = Boolean(ha.quat && (ha.hold ?? 1) >= 0.95);
      const bLocked = Boolean(hb.quat && (hb.hold ?? 1) >= 0.95);
      if (ha.quat && hb.quat) {
        const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
        dh.quat = slerpQuatArray(ha.quat, hb.quat, handW, qBuf);
        dh.hold = lerp(ha.hold ?? 1, hb.hold ?? 1, handW);
      } else if (ha.quat) {
        const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
        dh.quat = normQuatArray(ha.quat, qBuf);
        dh.hold = (ha.hold ?? 1) * (1 - handW);
      } else if (hb.quat) {
        const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
        dh.quat = normQuatArray(hb.quat, qBuf);
        dh.hold = (hb.hold ?? 1) * handW;
      } else {
        dh.quat = null;
        dh.hold = 0;
      }
      dh.roll = aLocked && !hb.quat ? (hb.roll || 0) : (!ha.quat && bLocked ? (ha.roll || 0) : lerpAngle(ha.roll || 0, hb.roll || 0, handW));
      dh.shape = blendHandShape(ha.shape, hb.shape, handW);
      dh.grip = null;
      const aF = ha.floor;
      const bF = hb.floor;
      if (aF == null && bF == null) dh.floor = null;
      else if (aF != null && bF != null) dh.floor = lerp(aF, bF, handW);
      else if (aF == null && bF != null) dh.floor = handW < 0.35 ? null : lerp(bF - 0.25 * s, bF, clamp((handW - 0.35) / 0.65, 0, 1));
      else dh.floor = handW > 0.65 ? null : lerp(aF, aF - 0.25 * s, clamp(handW / 0.65, 0, 1));
    }
    out.gripTargets = null;
    out.wristLocked = false;

    applyPelvisReachCeiling(out, s, figure, uT);
    return out;
  };

  const evalPureTransfer = (uT, targetStand) => {
    const startPose = isStand ? sitAnchor : targetStand;
    const endPose = isStand ? targetStand : sitAnchor;
    const out = evalPureTransferCore(uT, targetStand);
    if (opts.transferClearance?.active) {
      applyClearanceToHands(out, startPose, endPose, uT, opts.transferClearance, s);
    }
    return out;
  };

  if (!needsStepAlign) {
    return evalPureTransfer(uc, standAnchor);
  }

  // Construct an upright standing-at-chair intermediate pose directly over `sitAnchor`'s feet
  const chairStand = opts.chairStand || (() => {
    const cs = figure.restPose({ x: midFootX, y: floorY, z: midFootZ, yaw: seatYaw });
    cs.feet = [0, 1].map((i) => ({
      pos: sitAnchor.feet[i].pos.slice(),
      yaw: sitAnchor.feet[i].yaw,
      pitch: 0,
      toeBend: 0,
      planted: true,
      rocker: 2,
      anklePos: null,
    }));
    cs.hips.dy = standY;
    cs.garmentLag = blendGarmentLag(sitAnchor.garmentLag, standAnchor.garmentLag, 0.5);
    applyPelvisReachCeiling(cs, s, figure, 0);
    return cs;
  })();

  if (isStand) {
    const split = standHasSpecialArms ? 0.54 : 0.74;
    if (uc <= split) {
      return evalPureTransfer(uc / split, chairStand);
    }
    return blendPoseSmart(chairStand, standAnchor, (uc - split) / (1 - split), {
      figure,
      scale: s,
      duration: Math.max(0.55, (opts.bridgeDuration ?? 1.80) * (1 - split)),
      footStrategy: 'stance_transfer',
      doubleSupportMin: opts.doubleSupportMin ?? 0.12,
      clearancePlan: opts.stepClearance || null,
    });
  } else {
    const split = standHasSpecialArms ? 0.42 : 0.34;
    if (uc <= split) {
      return blendPoseSmart(standAnchor, chairStand, uc / split, {
        figure,
        scale: s,
        duration: Math.max(0.55, (opts.bridgeDuration ?? 2.15) * split),
        footStrategy: 'stance_transfer',
        doubleSupportMin: opts.doubleSupportMin ?? 0.12,
        clearancePlan: opts.stepClearance || null,
      });
    }
    return evalPureTransfer((uc - split) / (1 - split), chairStand);
  }
}

// ── Transition Graph (`createTransitionGraph`, `planTransition`, `poseTransition`) ─

function evalSegmentPose(seg, frame, fps) {
  if (typeof seg.pose === 'function') return seg.pose(frame);
  if (typeof seg.poseAtTime === 'function') return seg.poseAtTime(frame / fps);
  throw new TypeError(`Transition segment "${seg.type || 'unknown'}" requires a pose(frame) or poseAtTime(t) function`);
}

function quatAngleDeg(qa, qb) {
  if (!qa || !qb) return 0;
  const a = normQuatArray(qa, [0, 0, 0, 1]);
  const b = normQuatArray(qb, [0, 0, 0, 1]);
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(clamp(dot, 0, 1)) * RAD2DEG;
}

function estimateArmDurationBoost(srcCut, dstCut, scale, baseDur, clearancePlan = null, stagger = true) {
  const s = Math.max(0.1, scale);
  const handFrac = stagger ? 0.735 : 1.0;
  let maxDist = 0;
  let maxSpeedDur = 0;
  let maxRotDeg = 0;
  for (let i = 0; i < 2; i++) {
    const ha = srcCut.hands[i];
    const hb = dstCut.hands[i];
    const d = Math.hypot(hb.pos[0] - ha.pos[0], hb.pos[1] - ha.pos[1], hb.pos[2] - ha.pos[2]);
    const ak = clearancePlan?.arms?.[i];
    const extraArc = ak?.active ? Math.hypot(ak.dx, ak.dy, ak.dz) * 1.45 : 0;
    const effDist = d + extraArc;
    if (effDist > maxDist) maxDist = effDist;
    if (ak?.active) {
      const spanX = Math.max(0.38, ak.xRange[1] - ak.xRange[0]);
      const spanZ = Math.max(0.38, ak.zRange[1] - ak.zRange[0]);
      const minSpan = Math.min(spanX, spanZ) * handFrac;
      // Keep peak wrist speed safely <= 1.65 m/s (comfortably under 2.6 m/s everyday limit at 1.88 m!)
      const spDur = (1.875 * effDist) / (1.65 * minSpan);
      if (spDur > maxSpeedDur) maxSpeedDur = spDur;
    }
    const qDeg = quatAngleDeg(ha.quat, hb.quat);
    const rDeg = Math.abs(wrapAngle((hb.roll || 0) - (ha.roll || 0))) * RAD2DEG;
    maxRotDeg = Math.max(maxRotDeg, qDeg, rDeg);
  }
  // Heading turn rate floor (<= 185 deg/s with minJerk 1.875x peak factor)
  const yawDeg = Math.abs(wrapAngle((dstCut.root?.yaw || 0) - (srcCut.root?.yaw || 0))) * RAD2DEG;
  const yawDur = yawDeg > 10 ? (1.875 * yawDeg) / 165 : 0;

  // Wrist angular rate floor (<= 450 deg/s target, safely below 810 deg/s limit!)
  const rotDur = maxRotDeg > 35 ? (1.875 * maxRotDeg) / (420 * handFrac) : 0;

  // Pelvis vertical speed floor (<= 0.45 m/s target so deep kneel PELVIS_VERTICAL_ACCEL <= 7 m/s^2)
  const hipDy = Math.abs((dstCut.hips?.dy || 0) - (srcCut.hips?.dy || 0));
  const vertDur = hipDy > 0.12 * s ? (1.875 * hipDy) / 0.44 : 0;

  const norm = maxDist / s;
  // Fitts's law duration floor so large arm swings (>= 0.45 m) stay strictly within arm/wrist rate limits
  const fitts = norm > 0.25 ? 0.42 + norm * 1.15 : 0;
  return Math.max(baseDur, fitts, maxSpeedDur, rotDur, yawDur, vertDur);
}

/**
 * Multi-segment seek-safe biomechanical transition graph with:
 * - Automatic motion-matrix profile resolution (`resolveTransitionProfile`)
 * - Lazy boundary pose memoization per constant cut frame (4–5x speedup, bit-exact seek parity)
 * - Body-aware C2 raised & widened limb clearance mid-keys (`planBodyClearanceKey`)
 * - Automatic crossed-leg detection & raised-knee uncrossing before any rise
 * - Staggered low-work (`crouch` / `kneel`) transitions
 * - Pre-cut APA anticipation & contact-release prelude
 * - Analytical Bollo quintic + quaternion inertialization (`evalInertialTransition`)
 * - Optional `autoBridge: true` inserting Schenkman Sit-to-Stand / Kralj Stand-to-Sit transfers
 */
export function createTransitionGraph(figure, segments, opts = {}) {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new RangeError('createTransitionGraph requires at least one motion segment');
  }
  const fps = opts.fps ?? 60;
  const autoBridgeGlobal = opts.autoBridge !== false;
  const scale = figure?.dims?.scale ?? opts.scale ?? 1.0;

  const list = segments
    .map((seg, idx) => ({
      ...seg,
      index: idx,
      type: seg.type || 'idle_stand',
    }))
    .sort((a, b) => a.start - b.start);

  for (let i = 1; i < list.length; i++) {
    if (Math.abs(list[i].start - list[i - 1].end) > 1e-6) {
      throw new Error(
        `createTransitionGraph: segments must be contiguous (seg ${i - 1} ends at ${list[i - 1].end}, seg ${i} starts at ${list[i].start})`,
      );
    }
  }

  const startFrame = list[0].start;
  const endFrame = list[list.length - 1].end;

  // Build seam descriptors between adjacent segments.
  const seams = [];
  for (let i = 0; i < list.length - 1; i++) {
    const segA = list[i];
    const segB = list[i + 1];
    const cut = segB.start;
    const overrides = {
      ...(opts.profileOverrides || {}),
      ...(segA.transitionOut || {}),
      ...(segB.transition || {}),
    };
    const profile = resolveTransitionProfile(segA.type, segB.type, overrides);

    const seat = segA.seat || segB.seat || opts.seat || null;
    const customBridge = segB.bridgePoseFn || segA.bridgePoseFn || opts.bridgePoseFn || null;
    const isExplicitNewSeated =
      segA.type === 'sit' || segA.type === 'sit_crossed' || segB.type === 'sit' || segB.type === 'sit_crossed';
    const wantsBridge =
      autoBridgeGlobal &&
      (profile.autoBridge || overrides.autoBridge) &&
      (seat != null || typeof customBridge === 'function' || isExplicitNewSeated);

    const lenA = segA.end - segA.start;
    const lenB = segB.end - segB.start;

    let bridge = null;
    if (wantsBridge && profile.bridgeDirection) {
      const dir = profile.bridgeDirection;
      const isRiseLike = dir === 'stand' || dir === 'sit_to_low' || dir === 'uncross';
      const isCrossedStart = segA.type === 'sit_crossed' || Boolean(profile.autoUncross);
      const extraUncross =
        (dir === 'stand' || dir === 'sit_to_low') && segA.type === 'sit_crossed'
          ? (profile.uncrossDuration || 1.50) + (profile.uncrossPause || 0.20)
          : dir === 'sit_cross' || dir === 'low_to_sit_cross'
            ? (profile.uncrossDuration || 1.75) + (profile.uncrossPause || 0.20)
            : 0;
      const baseDur = (profile.bridgeDuration || (dir === 'stand' ? 1.80 : 2.15)) + extraUncross;
      const nomFrames = Math.max(24, Math.round(baseDur * fps));

      if (isRiseLike) {
        // Rise / uncross inside the tail of the seated segment so the figure is ready right at cut
        const bFrames = Math.min(nomFrames, Math.max(12, Math.floor(lenA * 0.88)));
        const bStart = cut - bFrames;
        bridge = {
          direction: dir,
          start: bStart,
          end: cut,
          durationSec: bFrames / fps,
          seat,
          customBridge,
          autoUncross: isCrossedStart,
          sittingPlan: segA.sittingPlan || null,
        };
      } else {
        // Sit / cross inside the head of the destination segment immediately after cut
        const bFrames = Math.min(nomFrames, Math.max(12, Math.floor(lenB * 0.88)));
        const bEnd = cut + bFrames;
        bridge = {
          direction: dir,
          start: cut,
          end: bEnd,
          durationSec: bFrames / fps,
          seat,
          customBridge,
          autoUncross: false,
          sittingPlan: segB.sittingPlan || null,
        };
      }
    }

    const baseDurFrames = Math.max(4, Math.round(profile.duration * fps));
    const maxBlendFrames = Math.max(4, Math.min(Math.floor(lenB * 0.85), Math.floor(lenA * 0.85)));
    const blendFrames = Math.min(baseDurFrames, maxBlendFrames);
    const apaFrames = bridge
      ? 0
      : Math.min(Math.round((profile.apaDuration || 0) * fps), Math.floor(lenA * 0.35));
    const releaseFrames = bridge
      ? 0
      : Math.min(Math.round((profile.contactReleaseDuration || 0) * fps), Math.floor(lenA * 0.25));

    seams.push({
      index: i,
      cut,
      segA,
      segB,
      profile,
      bridge,
      blendFrames,
      apaFrames,
      releaseFrames,
      firstFoot: segB.firstFoot ?? segA.firstFoot ?? null,
    });
  }

  // Lazy boundary memoization per seam (pure functions of constant cut frames -> 100% seek-safe).
  const boundaryCache = new Map();

  function getBridgeAnchors(seam) {
    const key = `bridge:${seam.index}`;
    let cached = boundaryCache.get(key);
    if (!cached) {
      const b = seam.bridge;
      const dir = b.direction;
      const isRiseLike = dir === 'stand' || dir === 'sit_to_low' || dir === 'uncross';
      let sitAnchor;
      let standAnchor;
      if (isRiseLike) {
        sitAnchor = clonePoseFull(evalSegmentPose(seam.segA, b.start, fps));
        standAnchor = clonePoseFull(evalSegmentPose(seam.segB, seam.cut, fps));
      } else {
        standAnchor = clonePoseFull(evalSegmentPose(seam.segA, seam.cut, fps));
        sitAnchor = clonePoseFull(evalSegmentPose(seam.segB, b.end, fps));
      }

      // Infer virtual seat if none was explicitly provided
      const effSeat = b.seat || {
        x: sitAnchor.root.x,
        y: sitAnchor.hips.dy - figure.dims.seatDrop + (sitAnchor.root.y || 0),
        z: sitAnchor.root.z,
        yaw: sitAnchor.root.yaw || 0,
        floorY: sitAnchor.root.y || 0,
      };

      // Detect crossed legs automatically even if segment was labelled 'sit' or 'idle_sit'!
      const crossedAtStart = (dir === 'stand' || dir === 'sit_to_low' || dir === 'uncross') && isCrossedLegsPose(figure, sitAnchor);
      const crossedAtEnd = (dir === 'sit_cross' || dir === 'low_to_sit_cross' || dir === 'cross') && isCrossedLegsPose(figure, sitAnchor);

      let uncrossPlan = null;
      let sittingUncrossPlan = null;
      let sittingCrossPlan = null;
      let feetDownPose = sitAnchor;

      if (crossedAtStart) {
        const ucDur = Math.min(seam.profile.uncrossDuration ?? 1.50, b.durationSec * 0.48);
        if (b.sittingPlan && typeof b.sittingPlan.pose === 'function') {
          try {
            const tStartSec = (b.start - seam.segA.start) / fps;
            sittingUncrossPlan = uncrossSittingPlan(b.sittingPlan, tStartSec, { take: ucDur });
            feetDownPose = clonePoseFull(sittingUncrossPlan.endPose);
          } catch {
            sittingUncrossPlan = null;
          }
        }
        if (!sittingUncrossPlan) {
          uncrossPlan = planUncrossLegs(figure, sitAnchor, dir === 'uncross' ? standAnchor : null, effSeat, { mode: 'uncross' });
          feetDownPose = uncrossPlan.feetDownPose;
        }
      } else if (dir === 'cross' || crossedAtEnd) {
        const ucDur = Math.min(seam.profile.uncrossDuration ?? 1.65, b.durationSec * 0.44);
        if (b.sittingPlan && typeof b.sittingPlan.pose === 'function') {
          try {
            const tEndSec = (b.end - seam.segB.start) / fps;
            sittingCrossPlan = uncrossSittingPlan(b.sittingPlan, tEndSec, { take: ucDur });
            feetDownPose = clonePoseFull(sittingCrossPlan.endPose);
          } catch {
            sittingCrossPlan = null;
          }
        }
        if (!sittingCrossPlan) {
          uncrossPlan = planUncrossLegs(figure, dir === 'cross' ? standAnchor : null, sitAnchor, effSeat, { mode: 'cross' });
          feetDownPose = uncrossPlan.feetDownPose;
        }
      }

      // Pre-build chairStand & body-aware arm clearance once per bridge (O(1) per frame!)
      const floorY = effSeat.floorY ?? standAnchor.root.y ?? sitAnchor.root.y ?? 0;
      const midFootX = 0.5 * (feetDownPose.feet[0].pos[0] + feetDownPose.feet[1].pos[0]);
      const midFootZ = 0.5 * (feetDownPose.feet[0].pos[2] + feetDownPose.feet[1].pos[2]);
      const seatYaw = effSeat.yaw ?? feetDownPose.root.yaw ?? 0;
      const chairStand = figure.restPose({ x: midFootX, y: floorY, z: midFootZ, yaw: seatYaw });
      chairStand.feet = [0, 1].map((idx) => ({
        pos: feetDownPose.feet[idx].pos.slice(),
        yaw: feetDownPose.feet[idx].yaw,
        pitch: 0,
        toeBend: 0,
        planted: true,
        rocker: 2,
        anklePos: null,
      }));
      if (dir === 'stand' || dir === 'sit' || dir === 'sit_cross') {
        chairStand.hips.dy = standAnchor.hips.dy;
      }
      // Give dressed chairStand a small lateral hand margin so step-off clears thighs & overcoat hems cleanly
      if (figure.garments) {
        const csYaw = chairStand.root.yaw || 0;
        const csC = Math.cos(csYaw);
        const csS = Math.sin(csYaw);
        const padX = 0.042 * scale;
        for (let hi = 0; hi < 2; hi++) {
          const sd = hi ? 1 : -1;
          chairStand.hands[hi].pos[0] += sd * padX * csC;
          chairStand.hands[hi].pos[2] -= sd * padX * csS;
        }
      }
      chairStand.garmentLag = blendGarmentLag(sitAnchor.garmentLag, standAnchor.garmentLag, 0.5);
      applyPelvisReachCeiling(chairStand, scale, figure, 0);

      // Plan body-aware arm clearance for both the sit-stand transfer AND any standing step/wrap phase at the chair
      let stepClearance = null;
      let transferClearance = null;
      if (figure.garments && (dir === 'stand' || dir === 'sit' || dir === 'sit_cross' || dir === 'sit_to_low' || dir === 'low_to_sit' || dir === 'low_to_sit_cross')) {
        const isRising = dir === 'stand' || dir === 'sit_to_low';
        if (dir === 'stand' || dir === 'sit' || dir === 'sit_cross') {
          stepClearance = planBodyClearanceKey(
            figure,
            isRising ? chairStand : standAnchor,
            isRising ? standAnchor : chairStand,
            { scale, footStrategy: 'stance_transfer', usePlateau: true, plateauRamp: 0.34 },
          );
        }
        const tStartPose = isRising ? feetDownPose : chairStand;
        const tEndPose = isRising ? chairStand : feetDownPose;
        transferClearance = planBodyClearanceKey(figure, tStartPose, tEndPose, {
          evalBasePose: (uT) => evalSitStandBridgePose(
            figure, effSeat, uT, isRising ? 'stand' : 'sit', feetDownPose, chairStand,
            { autoUncross: false, hasUncross: false, skipDefaultArc: true, transferClearance: NOOP_CLEARANCE_PLAN },
          ),
          stagger: false,
          usePlateau: true,
          plateauRamp: 0.34,
          noStaggerFold: true,
          noCache: true,
        });
      }

      cached = {
        sitAnchor,
        standAnchor,
        effSeat,
        hasUncross: crossedAtStart,
        uncrossPlan,
        sittingUncrossPlan,
        sittingCrossPlan,
        feetDownPose,
        chairStand,
        stepClearance,
        transferClearance,
      };
      boundaryCache.set(key, cached);
    }
    return cached;
  }

  function evalSourceWithPrelude(seam, frame) {
    const raw = evalSegmentPose(seam.segA, frame, fps);
    const tSec = frame / fps;
    const tCutSec = seam.cut / fps;
    const apaSec = seam.apaFrames / fps;
    const relSec = seam.releaseFrames / fps;
    if (!(apaSec > 0) && !(relSec > 0)) return raw;
    return applyPreCutPrelude(
      raw,
      tSec,
      tCutSec,
      {
        figure,
        scale,
        apaDuration: apaSec,
        apaShift: seam.profile.apaShift,
        apaLean: seam.profile.apaLean,
        apaStanceSign: seam.firstFoot === 1 ? -1 : 1,
        contactReleaseDuration: relSec,
        contactRetract: seam.profile.contactRetract,
      },
      scale,
    );
  }

  function getSeamBoundary(seam) {
    const key = `seam:${seam.index}`;
    let cached = boundaryCache.get(key);
    if (!cached) {
      const cut = seam.cut;
      const prevF = Math.max(seam.segA.start, cut - 1);
      const nextF = Math.min(seam.segB.end, cut + 1);
      const srcCut = clonePoseFull(evalSourceWithPrelude(seam, cut));
      const srcPrev = clonePoseFull(evalSourceWithPrelude(seam, prevF));
      const dstCut = clonePoseFull(evalSegmentPose(seam.segB, cut, fps));
      const dstNext = clonePoseFull(evalSegmentPose(seam.segB, nextF, fps));

      // Plan body-aware C2 clearance mid-key once per seam (lazy memoized -> 100% seek-safe & O(1)/frame!)
      const wantsClear = opts.bodyClearance !== false && seam.profile.bodyClearance !== false;
      const mode = opts.mode || seam.profile.mode || 'inertialize';
      let clearancePlan = NOOP_CLEARANCE_PLAN;
      if (wantsClear && figure) {
        if (mode === 'low_work') {
          const pBuf = createPoseBuffer();
          clearancePlan = planBodyClearanceKey(figure, srcCut, dstCut, {
            evalBasePose: (u) => evalLowWorkTransitionPose(figure, srcCut, dstCut, u, {
              scale,
              duration: seam.blendFrames / fps,
              clearancePlan: NOOP_CLEARANCE_PLAN,
              out: pBuf,
            }),
            stagger: false,
            usePlateau: true,
            noCache: true,
          });
        } else {
          clearancePlan = planBodyClearanceKey(figure, srcCut, dstCut, {
            scale,
            channels: seam.profile.channels,
            stagger: seam.profile.stagger,
            footStrategy: seam.profile.footStrategy,
            firstFoot: seam.firstFoot,
          });
        }
      }

      // Adaptive Fitts's law + wrist-rate + yaw-rate duration floor so transitions stay strictly within limits
      const maxSegSec = Math.max(0.25, ((seam.segB.end - seam.segB.start) * 0.88) / fps);
      const baseSec = seam.blendFrames / fps;
      const boostedHandSec = Math.min(
        maxSegSec,
        estimateArmDurationBoost(srcCut, dstCut, scale, baseSec, clearancePlan, seam.profile.stagger !== false),
      );
      const effSec = Math.max(baseSec, boostedHandSec);

      cached = {
        srcCut,
        srcPrev,
        dstCut,
        dstNext,
        clearancePlan,
        effDurFrames: Math.round(effSec * fps),
        effDurSec: effSec,
        handDurSec: boostedHandSec,
      };
      boundaryCache.set(key, cached);
    }
    return cached;
  }

  function evalBridgeAt(seam, frame) {
    const b = seam.bridge;
    const u = clamp((frame - b.start) / Math.max(1e-6, b.end - b.start), 0, 1);
    if (typeof b.customBridge === 'function') {
      return b.customBridge(u, b.direction, { figure, seat: b.seat, frame, fps });
    }
    const ba = getBridgeAnchors(seam);
    return evalSitStandBridgePose(figure, ba.effSeat, u, b.direction, ba.sitAnchor, ba.standAnchor, {
      bridgeDuration: b.durationSec,
      doubleSupportMin: seam.profile.doubleSupportMin,
      nearAlignedThreshold: seam.profile.nearAlignedThreshold,
      autoUncross: b.autoUncross,
      hasUncross: ba.hasUncross,
      uncrossPlan: ba.uncrossPlan,
      sittingUncrossPlan: ba.sittingUncrossPlan,
      sittingCrossPlan: ba.sittingCrossPlan,
      feetDownPose: ba.feetDownPose,
      chairStand: ba.chairStand,
      stepClearance: ba.stepClearance,
      transferClearance: ba.transferClearance,
    });
  }

  function pose(frameRaw) {
    const frame = clamp(frameRaw, startFrame, endFrame);

    // 1. Check active sit-stand / stand-sit / uncross bridges first (exact C0 joins at both ends)
    for (let i = 0; i < seams.length; i++) {
      const seam = seams[i];
      if (seam.bridge && frame >= seam.bridge.start && frame <= seam.bridge.end) {
        return evalBridgeAt(seam, frame);
      }
    }

    // 2. Locate owning segment
    let segIdx = list.length - 1;
    for (let i = 0; i < list.length; i++) {
      if (frame < list[i].end || i === list.length - 1) {
        segIdx = i;
        break;
      }
    }

    // 3. Check incoming seam inertialization / smart blend / low-work transition (seam[segIdx - 1])
    if (segIdx > 0) {
      const seam = seams[segIdx - 1];
      if (!seam.bridge) {
        const bnd = getSeamBoundary(seam);
        const elapsedF = frame - seam.cut;
        if (elapsedF >= 0 && elapsedF < bnd.effDurFrames) {
          const mode = opts.mode || seam.profile.mode || 'inertialize';
          const u = elapsedF / Math.max(1, bnd.effDurFrames);
          if (mode === 'low_work') {
            return evalLowWorkTransitionPose(
              figure,
              bnd.srcCut,
              evalSegmentPose(seam.segB, frame, fps),
              u,
              {
                scale,
                duration: bnd.effDurSec,
                footStrategy: seam.profile.footStrategy,
                firstFoot: seam.firstFoot,
                stepLift: seam.profile.stepLift,
                doubleSupportMin: seam.profile.doubleSupportMin,
                nearAlignedThreshold: seam.profile.nearAlignedThreshold,
                clearancePlan: bnd.clearancePlan,
              },
            );
          }
          if (mode === 'blend') {
            return blendPoseSmart(
              bnd.srcCut,
              evalSegmentPose(seam.segB, frame, fps),
              u,
              {
                figure,
                scale,
                duration: bnd.effDurSec,
                channels: seam.profile.channels,
                stagger: seam.profile.stagger,
                footStrategy: seam.profile.footStrategy,
                firstFoot: seam.firstFoot,
                stepLift: seam.profile.stepLift,
                doubleSupportMin: seam.profile.doubleSupportMin,
                nearAlignedThreshold: seam.profile.nearAlignedThreshold,
                clearancePlan: bnd.clearancePlan,
              },
            );
          }
          return evalInertialTransition(
            (tSec) => evalSourceWithPrelude(seam, tSec * fps),
            (tSec) => evalSegmentPose(seam.segB, tSec * fps),
            frame / fps,
            seam.cut / fps,
            {
              figure,
              scale,
              dt: 1 / fps,
              duration: bnd.effDurSec,
              handDuration: bnd.handDurSec,
              footDuration: Math.max(seam.blendFrames / fps, 0.55),
              channels: seam.profile.channels,
              stagger: seam.profile.stagger,
              footStrategy: seam.profile.footStrategy,
              firstFoot: seam.firstFoot,
              stepLift: seam.profile.stepLift,
              doubleSupportMin: seam.profile.doubleSupportMin,
              nearAlignedThreshold: seam.profile.nearAlignedThreshold,
              boundary: bnd,
              clearancePlan: bnd.clearancePlan,
            },
          );
        }
      }
    }

    // 4. Check outgoing seam pre-cut APA / contact-release prelude (seam[segIdx])
    if (segIdx < seams.length) {
      const seam = seams[segIdx];
      const maxPre = Math.max(seam.apaFrames, seam.releaseFrames);
      if (!seam.bridge && maxPre > 0 && frame >= seam.cut - maxPre && frame < seam.cut) {
        return evalSourceWithPrelude(seam, frame);
      }
    }

    // 5. Pure interior segment pose
    return evalSegmentPose(list[segIdx], frame, fps);
  }

  return {
    pose,
    poseAtTime: (tSec) => pose(tSec * fps),
    apply: (frame) => figure.applyPose(pose(frame)),
    startFrame,
    endFrame,
    fps,
    segments: list,
    seams,
    clearCache: () => boundaryCache.clear(),
  };
}

/**
 * Alias for `createTransitionGraph` — also accepts a 2-phase descriptor
 * `{ from, to, startFrame, cutFrame, endFrame, fromType, toType, ... }`.
 */
export function planTransition(figure, segmentsOrSpec, opts = {}) {
  if (Array.isArray(segmentsOrSpec)) {
    return createTransitionGraph(figure, segmentsOrSpec, opts);
  }
  const s = segmentsOrSpec || {};
  const segs = [
    {
      type: s.fromType || 'idle_stand',
      start: s.startFrame ?? 0,
      end: s.cutFrame ?? 60,
      pose: s.from,
      seat: s.fromSeat || s.seat || null,
    },
    {
      type: s.toType || 'idle_stand',
      start: s.cutFrame ?? 60,
      end: s.endFrame ?? 120,
      pose: s.to,
      seat: s.toSeat || s.seat || null,
      transition: s.transition || null,
    },
  ];
  return createTransitionGraph(figure, segs, opts);
}

/**
 * Convenience single-frame transition blend alias delegating to `blendPoseSmart`.
 */
export function poseTransition(figure, poseA, poseB, u, opts = {}) {
  return blendPoseSmart(poseA, poseB, u, { figure, ...opts });
}

// ── Pure-CPU Smoothness & Biomechanical Validator (`measureTransitionSmoothness`) ─

const _mHeel = new T.Vector3();
const _mBall = new T.Vector3();
const _mToe = new T.Vector3();
const _mStageInv = new T.Matrix4();

const _ANKLE_Y = RIG.ankleY;
const _HEEL_Z = RIG.heel;
const _BALL_Z = RIG.ball;
const _TOE_REL_Z = RIG.toe - RIG.ball;

const DEFAULT_SMOOTHNESS_LIMITS = Object.freeze({
  footSkateMm: 2.0,
  soleErrMm: 2.0,
  armDegPerFrame: 4.0,
  elbowDipMm: 4.0,
  angularSnapDegPerFrame: 8.0,
});

function readLiveFootPoints(figure, i, foot, outHeel, outBall, outToe) {
  const leg = figure?.legs?.[i];
  if (leg && leg.end) {
    const parent = figure.root?.parent || null;
    outHeel.set(0, -_ANKLE_Y, -_HEEL_Z).applyMatrix4(leg.end.matrixWorld);
    outBall.set(0, -_ANKLE_Y, _BALL_Z).applyMatrix4(leg.end.matrixWorld);
    if (leg.toePivot) {
      outToe.set(0, 0, _TOE_REL_Z).applyMatrix4(leg.toePivot.matrixWorld);
    } else {
      outToe.set(0, -_ANKLE_Y, _BALL_Z + _TOE_REL_Z).applyMatrix4(leg.end.matrixWorld);
    }
    if (parent) {
      _mStageInv.copy(parent.matrixWorld).invert();
      outHeel.applyMatrix4(_mStageInv);
      outBall.applyMatrix4(_mStageInv);
      outToe.applyMatrix4(_mStageInv);
    }
    const soleY = Number.isFinite(foot?.soleY) ? foot.soleY : Math.min(outHeel.y, outBall.y, outToe.y);
    return { live: true, soleY };
  }
  if (foot?.contact) {
    outHeel.set(foot.contact.x, foot.contact.y, foot.contact.z);
    outBall.copy(outHeel);
    outToe.copy(outHeel);
    return { live: false, soleY: Number.isFinite(foot.soleY) ? foot.soleY : foot.contact.y };
  }
  return { live: false, soleY: NaN };
}

/**
 * Pure-CPU smoothness evaluator measuring:
 * - `peakAngularVelDegPerFrame`
 * - `peakAngularJerkDegPerFrame3`
 * - `footSkateMm`
 * - `soleErrMm`
 * - `armDegPerFrame`
 * - `elbowDipMm`
 *
 * Flags exact violations with frame numbers:
 * `FOOT_SKATE`, `FOOT_SOLE_LIFT`, `ARM_SPEED`, `ELBOW_BELOW_FLOOR`, `ANGULAR_SNAP`.
 */
export function measureTransitionSmoothness(figure, evalFn, startFrame, endFrame, opts = {}) {
  const limits = { ...DEFAULT_SMOOTHNESS_LIMITS, ...(opts.limits || {}) };
  const exclusiveEnd = Boolean(opts.exclusiveEnd);
  const lastFrame = exclusiveEnd ? endFrame - 1 : endFrame;

  const violations = [];
  const worst = {
    peakAngularVelDegPerFrame: 0,
    peakAngularJerkDegPerFrame3: 0,
    footSkateMm: 0,
    soleErrMm: 0,
    armDegPerFrame: 0,
    elbowDipMm: 0,
  };
  const worstAt = {
    angularVel: null,
    angularJerk: null,
    footSkate: null,
    soleErr: null,
    armDeg: null,
    elbowDip: null,
  };

  // Track 16 Euler joint channels (root.yaw, hips[3], lumbar[3], thoracic[3], cervical[3], head[3])
  const N_ANG = 16;
  const curAng = new Float64Array(N_ANG);
  const prevAng = new Float64Array(N_ANG);
  const prevVel = new Float64Array(N_ANG);
  const prevAcc = new Float64Array(N_ANG);
  let angSampleCount = 0;

  // Track arm segment unit vectors + signed angular speed history for jerk
  const prevArm = [
    { has: false, ux: 0, uy: 0, uz: 0, fx: 0, fy: 0, fz: 0, prevDeg: 0, prevAcc: 0, count: 0 },
    { has: false, ux: 0, uy: 0, uz: 0, fx: 0, fy: 0, fz: 0, prevDeg: 0, prevAcc: 0, count: 0 },
  ];

  // Track foot planted state and contact landmarks
  const prevFoot = [
    { has: false, planted: false, pitch: 0, x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0, bx: 0, by: 0, bz: 0 },
    { has: false, planted: false, pitch: 0, x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0, bx: 0, by: 0, bz: 0 },
  ];

  let framesEvaluated = 0;

  for (let frame = startFrame; frame <= lastFrame; frame++) {
    const maybePose = evalFn(frame);
    if (maybePose) figure.applyPose(maybePose);
    const pose = maybePose || figure.pose || null;
    const st = figure.state;
    const yaw = pose?.root?.yaw ?? figure.root?.rotation?.y ?? 0;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    // 1. Joint Euler angles directly from solved rig bones (catches spineDistribution snaps!)
    curAng[0] = figure.root.rotation.y;
    curAng[1] = figure.hips.rotation.x;
    curAng[2] = figure.hips.rotation.y;
    curAng[3] = figure.hips.rotation.z;
    curAng[4] = figure.lumbar.rotation.x;
    curAng[5] = figure.lumbar.rotation.y;
    curAng[6] = figure.lumbar.rotation.z;
    curAng[7] = figure.thoracic.rotation.x;
    curAng[8] = figure.thoracic.rotation.y;
    curAng[9] = figure.thoracic.rotation.z;
    curAng[10] = figure.cervical.rotation.x;
    curAng[11] = figure.cervical.rotation.y;
    curAng[12] = figure.cervical.rotation.z;
    curAng[13] = figure.head.rotation.x;
    curAng[14] = figure.head.rotation.y;
    curAng[15] = figure.head.rotation.z;

    if (angSampleCount >= 1) {
      let framePeakVel = 0;
      let framePeakJerk = 0;
      for (let c = 0; c < N_ANG; c++) {
        const vel = wrapAngle(curAng[c] - prevAng[c]) * RAD2DEG;
        const absVel = Math.abs(vel);
        if (absVel > framePeakVel) framePeakVel = absVel;
        if (angSampleCount >= 2) {
          const acc = vel - prevVel[c];
          if (angSampleCount >= 3) {
            const jerk = Math.abs(acc - prevAcc[c]);
            if (jerk > framePeakJerk) framePeakJerk = jerk;
          }
          prevAcc[c] = acc;
        }
        prevVel[c] = vel;
      }
      if (framePeakVel > worst.peakAngularVelDegPerFrame) {
        worst.peakAngularVelDegPerFrame = framePeakVel;
        worstAt.angularVel = frame;
      }
      if (framePeakJerk > worst.peakAngularJerkDegPerFrame3) {
        worst.peakAngularJerkDegPerFrame3 = framePeakJerk;
        worstAt.angularJerk = frame;
      }
      if (framePeakVel > limits.angularSnapDegPerFrame) {
        violations.push({
          code: 'ANGULAR_SNAP',
          frame,
          measured: framePeakVel,
          limit: limits.angularSnapDegPerFrame,
        });
      }
    }
    prevAng.set(curAng);
    angSampleCount++;

    // 2. Feet: skate & planted sole lift
    for (let i = 0; i < 2; i++) {
      const foot = st?.feet?.[i];
      const pf = prevFoot[i];
      if (!foot || !foot.contact) continue;
      const liveFoot = readLiveFootPoints(figure, i, foot, _mHeel, _mBall, _mToe);
      const pitch = Number.isFinite(foot.pitch) ? foot.pitch : 0;

      if (foot.planted && liveFoot.live && pose?.feet?.[i]?.pos && Number.isFinite(liveFoot.soleY)) {
        const expectedY = pose.feet[i].pos[1];
        if (Number.isFinite(expectedY)) {
          const errMm = Math.abs(liveFoot.soleY - expectedY) * 1000;
          if (errMm > worst.soleErrMm) {
            worst.soleErrMm = errMm;
            worstAt.soleErr = frame;
          }
          if (errMm > limits.soleErrMm) {
            violations.push({
              code: 'FOOT_SOLE_LIFT',
              frame,
              foot: i,
              measured: errMm,
              limit: limits.soleErrMm,
            });
          }
        }
      }

      if (pf.has && pf.planted && foot.planted) {
        let skateM = Math.hypot(foot.contact.x - pf.x, foot.contact.y - pf.y, foot.contact.z - pf.z);
        if (liveFoot.live) {
          const heelSkate = Math.hypot(_mHeel.x - pf.hx, _mHeel.y - pf.hy, _mHeel.z - pf.hz);
          const ballSkate = Math.hypot(_mBall.x - pf.bx, _mBall.y - pf.by, _mBall.z - pf.bz);
          if (pitch < -1e-4 && pf.pitch < -1e-4) {
            skateM = Math.max(skateM, heelSkate);
          } else if (pitch > 1e-4 && pf.pitch > 1e-4) {
            skateM = Math.max(skateM, ballSkate);
          } else if (Math.abs(pitch) <= 1e-4 && Math.abs(pf.pitch) <= 1e-4) {
            skateM = Math.max(skateM, heelSkate, ballSkate);
          }
        }
        const skateMm = skateM * 1000;
        if (skateMm > worst.footSkateMm) {
          worst.footSkateMm = skateMm;
          worstAt.footSkate = frame;
        }
        if (skateMm > limits.footSkateMm) {
          violations.push({
            code: 'FOOT_SKATE',
            frame,
            foot: i,
            measured: skateMm,
            limit: limits.footSkateMm,
          });
        }
      }

      pf.has = true;
      pf.planted = Boolean(foot.planted);
      pf.pitch = pitch;
      pf.x = foot.contact.x;
      pf.y = foot.contact.y;
      pf.z = foot.contact.z;
      pf.hx = _mHeel.x; pf.hy = _mHeel.y; pf.hz = _mHeel.z;
      pf.bx = _mBall.x; pf.by = _mBall.y; pf.bz = _mBall.z;
    }

    // 3. Arms: angular speed in figure-local facing frame + elbow floor dip
    for (let i = 0; i < 2; i++) {
      const hand = st?.hands?.[i];
      if (!hand || !hand.shoulder || !hand.elbow || !hand.wrist) continue;

      let dx = hand.elbow.x - hand.shoulder.x;
      let dy = hand.elbow.y - hand.shoulder.y;
      let dz = hand.elbow.z - hand.shoulder.z;
      let inv = 1 / (Math.hypot(dx, dy, dz) || 1);
      const ux = (dx * cosY - dz * sinY) * inv;
      const uy = dy * inv;
      const uz = (dx * sinY + dz * cosY) * inv;

      dx = hand.wrist.x - hand.elbow.x;
      dy = hand.wrist.y - hand.elbow.y;
      dz = hand.wrist.z - hand.elbow.z;
      inv = 1 / (Math.hypot(dx, dy, dz) || 1);
      const fx = (dx * cosY - dz * sinY) * inv;
      const fy = dy * inv;
      const fz = (dx * sinY + dz * cosY) * inv;

      const pa = prevArm[i];
      if (pa.has) {
        const dotU = clamp(ux * pa.ux + uy * pa.uy + uz * pa.uz, -1, 1);
        const dotF = clamp(fx * pa.fx + fy * pa.fy + fz * pa.fz, -1, 1);
        const deg = Math.max(Math.acos(dotU), Math.acos(dotF)) * RAD2DEG;

        if (deg > worst.armDegPerFrame) {
          worst.armDegPerFrame = deg;
          worstAt.armDeg = frame;
        }
        if (deg > worst.peakAngularVelDegPerFrame) {
          worst.peakAngularVelDegPerFrame = deg;
          worstAt.angularVel = frame;
        }
        if (pa.count >= 1) {
          const acc = deg - pa.prevDeg;
          if (pa.count >= 2) {
            const jerk = Math.abs(acc - pa.prevAcc);
            if (jerk > worst.peakAngularJerkDegPerFrame3) {
              worst.peakAngularJerkDegPerFrame3 = jerk;
              worstAt.angularJerk = frame;
            }
          }
          pa.prevAcc = acc;
        }
        pa.prevDeg = deg;
        pa.count++;

        if (deg > limits.armDegPerFrame) {
          violations.push({
            code: 'ARM_SPEED',
            frame,
            hand: i,
            measured: deg,
            limit: limits.armDegPerFrame,
          });
        }
      }
      pa.has = true;
      pa.ux = ux; pa.uy = uy; pa.uz = uz;
      pa.fx = fx; pa.fy = fy; pa.fz = fz;

      const elbowFloor = hand.elbowFloor ?? pose?.hands?.[i]?.floor ?? null;
      if (elbowFloor != null) {
        const dipMm = (elbowFloor - hand.elbow.y) * 1000;
        if (dipMm > worst.elbowDipMm) {
          worst.elbowDipMm = dipMm;
          worstAt.elbowDip = frame;
        }
        if (dipMm > limits.elbowDipMm) {
          violations.push({
            code: 'ELBOW_BELOW_FLOOR',
            frame,
            hand: i,
            measured: dipMm,
            limit: limits.elbowDipMm,
          });
        }
      }
    }

    framesEvaluated++;
  }

  return {
    ok: violations.length === 0,
    metrics: {
      ...worst,
      framesEvaluated,
      worstAt,
    },
    violations,
  };
}
