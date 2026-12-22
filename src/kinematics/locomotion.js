/**
 * NEngine Kinematics — Biomechanical Locomotion, Seated Transfers, Turning & Reaching
 *
 * Pure analytical biomechanics calibrated to verified commercial-safe literature & datasets:
 * - Gait cycle: Perry & Burnfield (2010); Winter (2009); Murray et al. (1967);
 *   Lamoth et al. (2002); Bruijn et al. (2008); Meyns et al. (2013); CMU & 100STYLE invariants
 * - Sit-to-Stand / Stand-to-Sit: Schenkman et al. (1990); Kralj et al. (1990); Roebroeck et al. (1994)
 * - Cephalocaudal Turning: Patla et al. (1999); Hollands et al. (2004)
 * - Curved Via-Point Reach & Prehension: Flash & Hogan (1985); Atkeson & Hollerbach (1985); Jeannerod (1984)
 */

import { clamp, minJerk, minJerkDeriv } from './springs.js';
import {
  solve2BoneSoftIK,
  distributeSpine,
  evalReverseFoot,
  DEFAULT_FOOT_DIMS,
} from './ik_spine_foot.js';

const PI = Math.PI;
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

// Ephemeral pre-allocated scratch buffers (never persist across frames).
const _hipR = new Float64Array(3);
const _hipL = new Float64Array(3);
const _pelvisQ = new Float64Array(4);
const _rP0 = new Float64Array(3);
const _rPf = new Float64Array(3);
const _rDv = new Float64Array(3);

// Flat scratch step tables for zero-GC evalTurnWalkTurn: [tStart, tEnd, x, z, yaw] x MAX_STANCES
const MAX_STANCES = 96;
const _leftStances = new Float64Array(MAX_STANCES * 5);
const _rightStances = new Float64Array(MAX_STANCES * 5);
const _twtPair0 = new Float64Array(2);
const _twtPair1 = new Float64Array(2);

// Pelvis ceiling window: 7 taps of 1/60 s to each side, evaluated twice (minima, then average).
const CEILING_TAPS = 7;
const CEILING_STEP = 1 / 60;
const _ceilings = new Float64Array(4 * CEILING_TAPS + 1);
const _ceilFoot = { pos: [0, 0, 0], yaw: 0, isStance: true, lift: 0 };

function wrapAngle(rad) {
  let a = (rad + PI) % TAU;
  if (a < 0) a += TAU;
  return a - PI;
}

function readVec3(src, dst) {
  if (Array.isArray(src) || ArrayBuffer.isView(src)) {
    dst[0] = src[0];
    dst[1] = src[1];
    dst[2] = src[2];
  } else {
    dst[0] = src.x;
    dst[1] = src.y;
    dst[2] = src.z;
  }
}

function yawToQuat(yaw, dst) {
  const half = 0.5 * yaw;
  dst[0] = 0;
  dst[1] = Math.sin(half);
  dst[2] = 0;
  dst[3] = Math.cos(half);
}

/** Cosine-ramped cruise progress: constant speed 1 / (1 - r) between ramps of length r. */
function cruiseProgress(u, r) {
  if (!(u > 0)) return 0;
  if (u >= 1) return 1;
  const ramp = (x) => 0.5 * x - (r / TAU) * Math.sin((PI * x) / r);
  return (u < r ? ramp(u) : u <= 1 - r ? u - 0.5 * r : 1 - r - ramp(1 - u)) / (1 - r);
}

/** Phase at which `cruiseProgress` reaches p. Exact on the plateau, bisected on the ramps. */
function invCruiseProgress(p, r) {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const edge = (0.5 * r) / (1 - r);
  if (p >= edge && p <= 1 - edge) return p * (1 - r) + 0.5 * r;
  let lo = p < edge ? 0 : 1 - r;
  let hi = p < edge ? r : 1;
  for (let i = 0; i < 48; i++) {
    const mid = 0.5 * (lo + hi);
    if (cruiseProgress(mid, r) < p) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

function smoothMin(a, b, k) {
  return 0.5 * (a + b - Math.hypot(a - b, k));
}

/**
 * Compute Flash & Hogan curved via-point basis psi_{u1}(u).
 * For symmetric midpoint u1 = 0.5: psi_{0.5}(u) = 64 * u^3 * (1 - u)^3 (C2, peaks at 1.0).
 * For general u1 in (0.1, 0.9): normalized Beta-bump with a, b >= 3 and a/(a+b) = u1.
 */
export function evalViaPointBasis(u, u1 = 0.5) {
  const x = clamp(u, 0, 1);
  if (x <= 0 || x >= 1) return 0;
  const om = 1 - x;
  if (Math.abs(u1 - 0.5) < 1e-6) {
    const prod = x * om;
    return 64 * prod * prod * prod;
  }
  const peakU = clamp(u1, 0.1, 0.9);
  let a = 6 * peakU;
  let b = 6 * (1 - peakU);
  const minExp = Math.min(a, b);
  if (minExp < 3) {
    const k = 3 / minExp;
    a *= k;
    b *= k;
  }
  const norm = Math.pow(peakU, a) * Math.pow(1 - peakU, b);
  return norm > 1e-12 ? (Math.pow(x, a) * Math.pow(om, b)) / norm : 0;
}

function evalViaPointBasisDeriv(u, u1 = 0.5) {
  const x = clamp(u, 0, 1);
  if (x <= 1e-9 || x >= 1 - 1e-9) return 0;
  const om = 1 - x;
  if (Math.abs(u1 - 0.5) < 1e-6) {
    return 192 * x * x * om * om * (1 - 2 * x);
  }
  const peakU = clamp(u1, 0.1, 0.9);
  let a = 6 * peakU;
  let b = 6 * (1 - peakU);
  const minExp = Math.min(a, b);
  if (minExp < 3) {
    const k = 3 / minExp;
    a *= k;
    b *= k;
  }
  const norm = Math.pow(peakU, a) * Math.pow(1 - peakU, b);
  if (!(norm > 1e-12)) return 0;
  return (Math.pow(x, a - 1) * Math.pow(om, b - 1) * (a * om - b * x)) / norm;
}

/**
 * Biomechanical human gait pose evaluator calibrated to CMU/100STYLE & Perry/Winter norms.
 *
 * Features at nominal speed (1.3 m/s, scale = 1.0):
 * - 61% stance / 39% swing, 11% double support per heel strike (22% total)
 * - ~4.5 cm 2nd-harmonic vertical CoM vault
 * - ~2.5 cm 1st-harmonic stance-ward lateral CoM sway
 * - +/- 4.5 deg frontal pelvic obliquity (swing-side hip drop)
 * - Speed-dependent pelvis/thorax transverse counter-rotation (in-phase slow -> anti-phase normal/brisk)
 * - Contralateral flexed arm swing with elbow strictly in 15–35 deg (never locked straight)
 * - Paired with Perry & Burnfield 4-rocker evalReverseFoot (0.000 mm stance foot slip) and 2-bone soft leg IK
 */
export function evalGaitPose(phase, speed = 1.3, scale = 1.0, opts = null, out = null) {
  const o = opts || {};
  const s = Math.max(0.1, scale);
  const v = clamp(speed, 0, 3.0);
  const vRatio = clamp(v / 1.3, 0, 1.6);

  // Stance fraction: 0.61 at nominal 1.3 m/s; shifts toward 0.64 slow and 0.55 brisk (1.8 m/s).
  let stanceFraction;
  if (o.stanceFraction !== undefined) {
    stanceFraction = clamp(o.stanceFraction, 0.52, 0.68);
  } else if (v <= 1.3) {
    stanceFraction = 0.64 - 0.03 * clamp((v - 0.6) / 0.7, 0, 1);
  } else {
    stanceFraction = 0.61 - 0.06 * clamp((v - 1.3) / 0.5, 0, 1);
  }
  const swingFraction = 1 - stanceFraction;
  const doubleSupportFraction = Math.max(0, stanceFraction - 0.5);

  const strideLen =
    o.strideLen !== undefined
      ? o.strideLen
      : 1.36 * s * Math.pow(clamp(vRatio, 0.25, 1.6), 0.58);
  const stepHeight = (o.stepHeight ?? 0.030) * s;
  const floorY = o.floorY ?? 0;
  const startZ = o.startZ ?? 0;
  const worldAdvance = o.worldAdvance !== false;
  const pelvisBaseY = (o.pelvisHeight ?? 0.93) * s;
  const hipHalfWidth = (o.hipHalfWidth ?? 0.095) * s;
  const stanceHalfWidth = (o.stanceHalfWidth ?? 0.088) * s;
  const thighLen = (o.thighLen ?? 0.435) * s;
  const shankLen = (o.shankLen ?? 0.430) * s;

  const phi = ((phase % 1) + 1) % 1;

  // 2nd-harmonic vertical CoM vault (~4.5 cm peak-to-peak at nominal speed & scale = 1.0)
  const vaultScale = clamp(vRatio, 0.35, 1.25);
  const vaultAmp = 0.0225 * s * vaultScale;
  const comVaultY = -vaultAmp * Math.cos(4 * PI * (phi - 0.05));

  // 1st-harmonic stance-ward lateral CoM sway (2.5 cm half-amplitude at nominal speed & scale = 1.0).
  // Right-handed Y-up, +Z forward: right = -X, left = +X (right stance sways toward -X).
  const swayScale = clamp(0.4 + 0.6 * vRatio, 0.4, 1.2);
  const swayAmp = 0.025 * s * swayScale;
  const comSwayX = -swayAmp * Math.sin(TAU * phi);

  // Forward progression + subtle 2nd-harmonic fore-aft CoM surge
  const comSurgeZ = 0.008 * s * vaultScale * Math.sin(4 * PI * phi);
  const pelvisZ = startZ + (worldAdvance ? phase * strideLen : 0) + comSurgeZ;
  const pelvisY = floorY + pelvisBaseY + comVaultY;
  const pelvisX = (o.startX ?? 0) + comSwayX;

  // Frontal pelvic obliquity: +/- 4.5 deg (swing-side hip drops during single-limb support)
  const obliqScale = clamp(vRatio, 0.35, 1.2);
  const pelvisRoll = -(4.5 * DEG) * obliqScale * Math.sin(TAU * (phi - 0.04));

  // Speed-dependent pelvis vs thorax transverse counter-rotation (Lamoth et al., 2002; Bruijn et al., 2008)
  const rotScale = clamp(vRatio, 0.35, 1.4);
  const pelvisYawAmp = 4.5 * DEG * rotScale;
  const thoraxYawAmp = 6.0 * DEG * rotScale;
  // Transition from ~55 deg (slow walk <0.65 m/s) to ~172 deg (anti-phase normal/brisk >= 1.15 m/s)
  const speedPhaseBlend = minJerk(clamp((v - 0.55) / 0.65, 0, 1));
  const pelvisThoraxPhaseRad = (55 + 117 * speedPhaseBlend) * DEG;

  const pelvisYaw = -pelvisYawAmp * Math.cos(TAU * phi);
  const thoraxYaw = -thoraxYawAmp * Math.cos(TAU * phi + pelvisThoraxPhaseRad);
  const trunkPitch = 3.5 * DEG * clamp(vRatio, 0.2, 1.6);

  // Contralateral arm swing (180 deg anti-phase to ipsilateral leg, ~6% lag) & flexed elbow (15–35 deg)
  const armAmp = 22 * DEG * clamp(vRatio, 0.3, 1.45);
  const rSwingWave = -Math.cos(TAU * (phi - 0.06)); // -1 at right HS (right arm back), +1 at left HS (right arm forward)
  const lSwingWave = -Math.cos(TAU * (phi + 0.5 - 0.06));
  const rightShoulderPitch = armAmp * rSwingWave + 3 * DEG;
  const leftShoulderPitch = armAmp * lSwingWave + 3 * DEG;

  // Elbow flexion strictly inside [15 deg, 35 deg] (never locked at 0 deg)
  const rightElbowFlex = 25 * DEG + 10 * DEG * rSwingWave;
  const leftElbowFlex = 25 * DEG + 10 * DEG * lSwingWave;

  // Prepare reusable output structure
  const res = out || {
    phase: 0,
    speed: 0,
    scale: 1,
    strideLen: 0,
    stanceFraction: 0,
    swingFraction: 0,
    doubleSupportFraction: 0,
    pelvisPos: [0, 0, 0],
    comVaultY: 0,
    comSwayX: 0,
    pelvisPitch: 0,
    pelvisYaw: 0,
    pelvisRoll: 0,
    thoraxYaw: 0,
    pelvisThoraxPhaseDeg: 0,
    trunkPitch: 0,
    rightShoulderPitch: 0,
    leftShoulderPitch: 0,
    rightElbowFlex: 0,
    leftElbowFlex: 0,
    spine: null,
    rightFoot: null,
    leftFoot: null,
    rightLegIK: null,
    leftLegIK: null,
    rightAnkleAngle: 0,
    leftAnkleAngle: 0,
  };

  res.phase = phi;
  res.speed = v;
  res.scale = s;
  res.strideLen = strideLen;
  res.stanceFraction = stanceFraction;
  res.swingFraction = swingFraction;
  res.doubleSupportFraction = doubleSupportFraction;

  res.pelvisPos[0] = pelvisX;
  res.pelvisPos[1] = pelvisY;
  res.pelvisPos[2] = pelvisZ;
  res.comVaultY = comVaultY;
  res.comSwayX = comSwayX;
  res.pelvisPitch = trunkPitch * 0.35;
  res.pelvisYaw = pelvisYaw;
  res.pelvisRoll = pelvisRoll;
  res.thoraxYaw = thoraxYaw;
  res.pelvisThoraxPhaseDeg = pelvisThoraxPhaseRad / DEG;
  res.trunkPitch = trunkPitch;
  res.rightShoulderPitch = rightShoulderPitch;
  res.leftShoulderPitch = leftShoulderPitch;
  res.rightElbowFlex = rightElbowFlex;
  res.leftElbowFlex = leftElbowFlex;

  // Distribute spine pitch/yaw/roll with rigid lumbar facet cap (+/- 8 deg)
  res.spine = distributeSpine(
    trunkPitch,
    thoraxYaw - pelvisYaw,
    -pelvisRoll * 0.55,
    { gazeStabilize: 0.75 },
    res.spine,
  );

  // Pair both feet with Perry & Burnfield 4-rocker reverse-foot pivots (0.000 mm stance slip).
  // Mid-stance occurs at 0.5 * stanceFraction, aligning pelvis directly over planted foot.
  const midStanceOffset = 0.5 * stanceFraction * strideLen;
  const footDims = o.footDims || null;

  // Right-handed Y-up, +Z forward: right foot at -X, left foot at +X.
  res.rightFoot = evalReverseFoot(
    phase,
    strideLen,
    stepHeight,
    footDims,
    {
      scale: s,
      stanceFraction,
      footX: (o.startX ?? 0) - stanceHalfWidth,
      floorY,
      footZ: startZ + midStanceOffset,
      worldAdvance,
    },
    res.rightFoot,
  );

  res.leftFoot = evalReverseFoot(
    phase + 0.5,
    strideLen,
    stepHeight,
    footDims,
    {
      scale: s,
      stanceFraction,
      footX: (o.startX ?? 0) + stanceHalfWidth,
      floorY,
      footZ: startZ + midStanceOffset - 0.5 * strideLen,
      worldAdvance,
    },
    res.leftFoot,
  );

  // Solve 2-bone soft leg IK from rotated hip sockets to world reverse-foot ankles.
  // Right hip (-X_local) = (-cosY, 0, +sinY); Left hip (+X_local) = (+cosY, 0, -sinY).
  const cosY = Math.cos(pelvisYaw);
  const sinY = Math.sin(pelvisYaw);
  const hipDrop = Math.sin(pelvisRoll) * hipHalfWidth;

  _hipR[0] = pelvisX - hipHalfWidth * cosY;
  _hipR[1] = pelvisY - hipDrop;
  _hipR[2] = pelvisZ + hipHalfWidth * sinY;

  _hipL[0] = pelvisX + hipHalfWidth * cosY;
  _hipL[1] = pelvisY + hipDrop;
  _hipL[2] = pelvisZ - hipHalfWidth * sinY;

  yawToQuat(pelvisYaw, _pelvisQ);

  res.rightLegIK = solve2BoneSoftIK(
    _hipR,
    res.rightFoot.ankle,
    thighLen,
    shankLen,
    -0.04,
    { limbType: 'leg', frameQuat: _pelvisQ },
    res.rightLegIK,
  );
  res.leftLegIK = solve2BoneSoftIK(
    _hipL,
    res.leftFoot.ankle,
    thighLen,
    shankLen,
    0.04,
    { limbType: 'leg', frameQuat: _pelvisQ },
    res.leftLegIK,
  );

  // Separate anatomical ankle joint angle from world foot-to-floor pitch.
  const rShankPitch = Math.atan2(res.rightLegIK.lowerDir[2], -res.rightLegIK.lowerDir[1]);
  const lShankPitch = Math.atan2(res.leftLegIK.lowerDir[2], -res.leftLegIK.lowerDir[1]);
  res.rightAnkleAngle = res.rightFoot.footPitch + rShankPitch;
  res.leftAnkleAngle = res.leftFoot.footPitch + lShankPitch;

  return res;
}

/**
 * Schenkman et al. (1990) 4-phase Sit-to-Stand evaluator (nominal duration 1.80 s).
 *
 * - Phase I  [0.00, 0.35] Flexion-Momentum: pelvis stays planted on seat while trunk leans
 *   35–45 deg forward (nominal 40 deg) BEFORE seat-off to project CoM over feet.
 * - Phase II [0.35, 0.52] Momentum Transfer: seat-off -> maximal ankle dorsiflexion (~22 deg).
 * - Phase III[0.52, 0.85] Vertical Extension: hips/knees extend smoothly; trunk unfolds to 0 deg.
 * - Phase IV [0.85, 1.00] Stabilization: subtle critically-damped AP micro-settle to quiet standing.
 */
export function evalSitToStand(u, scale = 1.0, opts = null, out = null) {
  const o = opts || {};
  const s = Math.max(0.1, scale);
  const uc = clamp(u, 0, 1);

  const floorY = o.floorY ?? 0;
  const seatHeight = (o.seatHeight ?? 0.45) * s;
  const sitPelvisY = floorY + seatHeight + 0.08 * s;
  const standPelvisY = floorY + (o.standPelvisY ?? 0.93) * s;
  const seatZ = o.seatZ ?? 0;
  const footZBase = seatZ + (o.footOffsetZ ?? 0.28) * s;
  const peakTrunkLean = clamp(o.peakTrunkLean ?? 40 * DEG, 35 * DEG, 45 * DEG);

  let pelvisY = sitPelvisY;
  let pelvisZ = seatZ;
  let trunkPitch = 0;
  let ankleDF = 5 * DEG;
  let footZ = footZBase;
  let seatContact = true;
  let phaseIndex = 1;
  let phaseName = 'flexion_momentum';

  const liftTotal = standPelvisY - sitPelvisY;
  const forwardTotal = footZBase - 0.035 * s - seatZ;
  // One continuous rise after seat-off. Forward travel settles first; the lift peaks early and slows
  // into standing, unlike the late braking of `evalStandToSit`.
  const forwardQ = minJerk((uc - 0.35) / 0.39);
  const liftQ = minJerk(1 - Math.pow(1 - clamp((uc - 0.35) / 0.6, 0, 1), 1.35));

  if (uc <= 0.35) {
    // Phase I: Flexion-Momentum — pelvis planted on seat, trunk leans 35–45 deg forward!
    const p = minJerk(uc / 0.35);
    pelvisY = sitPelvisY;
    pelvisZ = seatZ + 0.032 * s * p;
    trunkPitch = peakTrunkLean * p;
    ankleDF = (5 + 10 * p) * DEG;
    footZ = footZBase - 0.035 * s * p; // Slight foot tuck under knees
    seatContact = true;
    phaseIndex = 1;
    phaseName = 'flexion_momentum';
  } else if (uc <= 0.52) {
    // Phase II: Momentum Transfer — seat-off to maximal ankle dorsiflexion (~22 deg)
    const p = minJerk((uc - 0.35) / 0.17);
    const localU = (uc - 0.35) / 0.17;
    pelvisY = sitPelvisY + liftTotal * liftQ;
    pelvisZ = seatZ + 0.032 * s + (forwardTotal - 0.032 * s) * forwardQ;
    // Slight momentum-carry peak right past seat-off before starting extension
    trunkPitch = peakTrunkLean * (1 - 0.20 * p) + 1.5 * DEG * Math.sin(PI * localU) ** 2;
    ankleDF = (15 + 7 * p) * DEG; // Peaks at 22 deg
    footZ = footZBase - 0.035 * s;
    seatContact = false;
    phaseIndex = 2;
    phaseName = 'momentum_transfer';
  } else if (uc <= 0.85) {
    // Phase III: Vertical Extension — simultaneous hip/knee extension & trunk unfolding
    const p = minJerk((uc - 0.52) / 0.33);
    pelvisY = sitPelvisY + liftTotal * liftQ;
    pelvisZ = seatZ + 0.032 * s + (forwardTotal - 0.032 * s) * forwardQ;
    trunkPitch = peakTrunkLean * 0.80 * (1 - p);
    ankleDF = 22 * DEG * (1 - p);
    footZ = footZBase - 0.035 * s;
    seatContact = false;
    phaseIndex = 3;
    phaseName = 'vertical_extension';
  } else {
    // Phase IV: Stabilization — subtle damped AP sway decaying to exact standing neutral at u = 1
    const q = (uc - 0.85) / 0.15;
    const fade = 1 - minJerk(q);
    const sway = minJerk(q / 0.4) * Math.sin(TAU * q) * Math.exp(-3.2 * q) * fade;
    pelvisY = sitPelvisY + liftTotal * liftQ;
    pelvisZ = seatZ + forwardTotal + 0.011 * s * sway;
    trunkPitch = 1.1 * DEG * sway;
    ankleDF = 0;
    footZ = footZBase - 0.035 * s;
    seatContact = false;
    phaseIndex = 4;
    phaseName = 'stabilization';
  }

  const res = out || {
    u: 0,
    phase: 1,
    phaseName: '',
    seatContact: true,
    pelvisPos: [0, 0, 0],
    pelvisLift: 0,
    trunkPitch: 0,
    ankleDorsiflexion: 0,
    footZ: 0,
    spine: null,
  };

  res.u = uc;
  res.phase = phaseIndex;
  res.phaseName = phaseName;
  res.seatContact = seatContact;
  res.pelvisPos[0] = o.x ?? 0;
  res.pelvisPos[1] = pelvisY;
  res.pelvisPos[2] = pelvisZ;
  res.pelvisLift = pelvisY - sitPelvisY;
  res.trunkPitch = trunkPitch;
  res.ankleDorsiflexion = ankleDF;
  res.footZ = footZ;
  res.spine = distributeSpine(trunkPitch, 0, 0, { gazeStabilize: 0.65 }, res.spine);
  return res;
}

/**
 * Kralj et al. (1990) asymmetric Stand-to-Sit evaluator (10–20% longer than STS, nominal 2.15 s).
 *
 * Distinct from time-reversed STS:
 * - Phase 1 [0.00, 0.14] Initiation & leg check against seat front
 * - Phase 2 [0.14, 0.70] Eccentric quadriceps braking descent (anterior trunk lean 32–42 deg + posterior hip travel)
 * - Phase 3 [0.70, 0.78] Damped seat touchdown & 4–8 mm cushion compression settle
 * - Phase 4 [0.78, 1.00] Post-touchdown trunk unfold upright against backrest
 */
export function evalStandToSit(u, scale = 1.0, opts = null, out = null) {
  const o = opts || {};
  const s = Math.max(0.1, scale);
  const uc = clamp(u, 0, 1);

  const floorY = o.floorY ?? 0;
  const seatHeight = (o.seatHeight ?? 0.45) * s;
  const sitPelvisY = floorY + seatHeight + 0.08 * s;
  const standPelvisY = floorY + (o.standPelvisY ?? 0.93) * s;
  const seatZ = o.seatZ ?? 0;
  const standZ = seatZ + (o.footOffsetZ ?? 0.245) * s;
  const peakTrunkLean = clamp(o.peakTrunkLean ?? 37 * DEG, 32 * DEG, 42 * DEG);
  const cushionDepth = clamp(o.cushionCompression ?? 0.006, 0.004, 0.008) * s;

  let pelvisY = standPelvisY;
  let pelvisZ = standZ;
  let trunkPitch = 0;
  let ankleDF = 0;
  let seatContact = false;
  let cushionCompression = 0;
  let phaseIndex = 1;
  let phaseName = 'initiation';

  const dropTotal = standPelvisY - sitPelvisY;

  if (uc <= 0.14) {
    // Phase 1: Chair check & initial hip hinge
    const p = minJerk(uc / 0.14);
    pelvisY = standPelvisY - 0.025 * dropTotal * p;
    pelvisZ = standZ - 0.035 * s * p;
    trunkPitch = 11 * DEG * p;
    ankleDF = 6 * DEG * p;
    seatContact = false;
    phaseIndex = 1;
    phaseName = 'initiation';
  } else if (uc <= 0.70) {
    // Phase 2: Slow eccentric quadriceps braking descent (56% of cycle)
    const raw = (uc - 0.14) / 0.56;
    // Decelerated landing warp (eccentric control slows vertical velocity before touchdown)
    const brakeU = 1 - Math.pow(1 - raw, 1.35);
    const p = minJerk(brakeU);
    pelvisY = standPelvisY - dropTotal * (0.025 + 0.975 * p);
    pelvisZ = standZ - 0.035 * s - (standZ - 0.035 * s - seatZ) * p;
    trunkPitch = 11 * DEG + (peakTrunkLean - 11 * DEG) * minJerk(clamp(raw / 0.82, 0, 1));
    ankleDF = 6 * DEG + 14 * DEG * Math.sin(PI * raw);
    seatContact = false;
    phaseIndex = 2;
    phaseName = 'eccentric_descent';
  } else if (uc <= 0.78) {
    // Phase 3: Damped seat touchdown & 4–8 mm cushion compression settle
    const q = (uc - 0.70) / 0.08;
    const compressWave = Math.sin(PI * q) * Math.exp(-1.1 * q);
    cushionCompression = cushionDepth * compressWave;
    pelvisY = sitPelvisY - cushionCompression;
    pelvisZ = seatZ;
    trunkPitch = peakTrunkLean * (1 - 0.06 * minJerk(q));
    ankleDF = 5 * DEG * (1 - minJerk(q));
    seatContact = true;
    phaseIndex = 3;
    phaseName = 'seat_touchdown';
  } else {
    // Phase 4: Unfold trunk upright ONLY after seat touchdown
    const p = minJerk((uc - 0.78) / 0.22);
    pelvisY = sitPelvisY;
    pelvisZ = seatZ;
    trunkPitch = peakTrunkLean * 0.94 * (1 - p);
    ankleDF = 0;
    seatContact = true;
    phaseIndex = 4;
    phaseName = 'trunk_unfold';
  }

  const res = out || {
    u: 0,
    phase: 1,
    phaseName: '',
    seatContact: false,
    cushionCompression: 0,
    pelvisPos: [0, 0, 0],
    pelvisLift: 0,
    trunkPitch: 0,
    ankleDorsiflexion: 0,
    spine: null,
  };

  res.u = uc;
  res.phase = phaseIndex;
  res.phaseName = phaseName;
  res.seatContact = seatContact;
  res.cushionCompression = cushionCompression;
  res.pelvisPos[0] = o.x ?? 0;
  res.pelvisPos[1] = pelvisY;
  res.pelvisPos[2] = pelvisZ;
  res.pelvisLift = pelvisY - sitPelvisY;
  res.trunkPitch = trunkPitch;
  res.ankleDorsiflexion = ankleDF;
  res.spine = distributeSpine(trunkPitch, 0, 0, { gazeStabilize: 0.55 }, res.spine);
  return res;
}

function writeStance(buf, idx, tStart, tEnd, x, z, yaw) {
  const o = idx * 5;
  buf[o] = tStart;
  buf[o + 1] = tEnd;
  buf[o + 2] = x;
  buf[o + 3] = z;
  buf[o + 4] = yaw;
}

function evalFootFromPlan(buf, count, t, floorY, stepHeight, outFoot) {
  if (count <= 0) {
    outFoot.pos[0] = 0; outFoot.pos[1] = floorY; outFoot.pos[2] = 0;
    outFoot.yaw = 0; outFoot.isStance = true; outFoot.lift = 0;
    return outFoot;
  }

  // Before first stance start or inside first stance
  if (t <= buf[1]) {
    outFoot.pos[0] = buf[2];
    outFoot.pos[1] = floorY;
    outFoot.pos[2] = buf[3];
    outFoot.yaw = buf[4];
    outFoot.isStance = true;
    outFoot.lift = 0;
    return outFoot;
  }

  for (let i = 0; i < count; i++) {
    const o = i * 5;
    const tS = buf[o];
    const tE = buf[o + 1];
    if (t >= tS && t <= tE) {
      // Strictly planted stance: mathematically 0.000 mm foot slip!
      outFoot.pos[0] = buf[o + 2];
      outFoot.pos[1] = floorY;
      outFoot.pos[2] = buf[o + 3];
      outFoot.yaw = buf[o + 4];
      outFoot.isStance = true;
      outFoot.lift = 0;
      return outFoot;
    }
    if (i + 1 < count) {
      const no = (i + 1) * 5;
      const nextTS = buf[no];
      if (t > tE && t < nextTS) {
        const v = clamp((t - tE) / Math.max(1e-6, nextTS - tE), 0, 1);
        const q = minJerk(v);
        const x0 = buf[o + 2], z0 = buf[o + 3], y0 = buf[o + 4];
        const x1 = buf[no + 2], z1 = buf[no + 3], y1 = buf[no + 4];
        const lift = stepHeight * Math.pow(Math.sin(PI * v), 1.5);
        outFoot.pos[0] = x0 + (x1 - x0) * q;
        outFoot.pos[1] = floorY + lift;
        outFoot.pos[2] = z0 + (z1 - z0) * q;
        outFoot.yaw = y0 + wrapAngle(y1 - y0) * q;
        outFoot.isStance = false;
        outFoot.lift = lift;
        return outFoot;
      }
    }
  }

  // After last stance
  const last = (count - 1) * 5;
  outFoot.pos[0] = buf[last + 2];
  outFoot.pos[1] = floorY;
  outFoot.pos[2] = buf[last + 3];
  outFoot.yaw = buf[last + 4];
  outFoot.isStance = true;
  outFoot.lift = 0;
  return outFoot;
}

/**
 * Cephalocaudal Turn-Walk-Turn controller (Patla et al., 1999; Hollands et al., 2004).
 *
 * Enforces:
 * - 180 ms head lead (capped +/- 45 deg relative to thorax)
 * - 100 ms thorax lead (capped +/- 22 deg relative to pelvis)
 * - Planted-pivot turns with alternating single-foot stepping
 * - <= 0.095 * scale lateral sidestep cap per pivot step
 * - 0.000 mm stance foot slip across Turn 1, Walk, and Turn 2
 */
export function evalTurnWalkTurn(t, config = null, out = null) {
  const c = config || {};
  const s = Math.max(0.1, c.scale ?? 1.0);
  const floorY = c.floorY ?? 0;
  const pelvisBaseY = (c.pelvisHeight ?? 0.93) * s;
  const startPos = c.startPos || [0, 0, 0];
  const sx = startPos[0] ?? 0;
  const sz = startPos[2] ?? 0;

  const startYaw = c.startYaw ?? 0;
  const walkYaw = c.walkYaw !== undefined ? c.walkYaw : startYaw + (c.turn1Angle ?? PI * 0.5);
  const endYaw = c.endYaw !== undefined ? c.endYaw : walkYaw + (c.turn2Angle ?? PI * 0.5);

  const turn1Delta = wrapAngle(walkYaw - startYaw);
  const turn2Delta = wrapAngle(endYaw - walkYaw);
  const walkDist = Math.max(0, c.walkDist ?? 2.4 * s);
  // `walkSpeed` is the cruising speed between the start and stop ramps.
  const walkSpeed = Math.max(0.25, c.walkSpeed ?? 1.25);
  const cruise = clamp(c.cruise ?? 0.3, 0.08, 0.5);

  const t0 = c.tStart ?? 0;
  const autoTurnDur = (ang) => {
    const a = Math.abs(ang);
    if (a < 1e-4) return 0;
    // The minimum-jerk heading peaks at 150 deg/s.
    return Math.max(0.45, (1.875 * a) / (150 * DEG));
  };
  const turn1Dur = c.turn1Duration !== undefined ? Math.max(0, c.turn1Duration) : autoTurnDur(turn1Delta);
  const walkDur = c.walkDuration !== undefined ? Math.max(0, c.walkDuration) : walkDist / (walkSpeed * (1 - cruise));
  const turn2Dur = c.turn2Duration !== undefined ? Math.max(0, c.turn2Duration) : autoTurnDur(turn2Delta);

  const t1 = t0 + turn1Dur;
  const t2 = t1 + walkDur;
  const t3 = t2 + turn2Dur;

  const headLead = c.headLeadSec ?? 0.18;     // 180 ms
  const thoraxLead = c.thoraxLeadSec ?? 0.10; // 100 ms
  const maxSidestep = (c.maxSidestepRatio ?? 0.095) * s;
  const stanceHalfW = (c.stanceHalfWidth ?? 0.088) * s;
  const hipHalfW = (c.hipHalfWidth ?? 0.092) * s;
  const ankleHeight = (c.ankleHeight ?? 0.096) * s;
  const thighLen = (c.thighLen ?? 0.432) * s;
  const shankLen = (c.shankLen ?? 0.428) * s;
  const safeLegReach = c.legReach !== undefined ? c.legReach * s : (thighLen + shankLen) * 0.988;
  const stepHeight = (c.stepHeight ?? 0.032) * s;

  const walkDirX = Math.sin(walkYaw);
  const walkDirZ = Math.cos(walkYaw);
  const endX = sx + walkDirX * walkDist;
  const endZ = sz + walkDirZ * walkDist;

  // Compute walk step count upfront so pelvis vault and arc-distance footstep schedule stay strictly locked.
  const maxStepLen = 0.56 * s;
  const nWalkSteps =
    walkDur > 1e-4 && walkDist > 1e-4
      ? Math.min(MAX_STANCES * 2 - 12, Math.max(2, Math.ceil(walkDist / maxStepLen)))
      : 0;

  // Pure closed-form pelvis yaw evaluator for cephalocaudal time-advance queries.
  const evalPelvisYawAt = (tau) => {
    if (tau <= t0) return startYaw;
    if (tau < t1 && turn1Dur > 0) {
      return startYaw + turn1Delta * minJerk((tau - t0) / turn1Dur);
    }
    if (tau <= t2) return walkYaw;
    if (tau < t3 && turn2Dur > 0) {
      return walkYaw + turn2Delta * minJerk((tau - t2) / turn2Dur);
    }
    return endYaw;
  };

  const pelvisYaw = evalPelvisYawAt(t);
  const thoraxTargetYaw = evalPelvisYawAt(t + thoraxLead);
  const headTargetYaw = evalPelvisYawAt(t + headLead);

  const thoraxCap = 22 * DEG;
  const headCap = 45 * DEG;
  const relThoraxYaw = thoraxCap * Math.tanh(wrapAngle(thoraxTargetYaw - pelvisYaw) / thoraxCap);
  const thoraxYaw = pelvisYaw + relThoraxYaw;
  const relHeadYaw = headCap * Math.tanh(wrapAngle(headTargetYaw - thoraxYaw) / headCap);
  const headYaw = thoraxYaw + relHeadYaw;

  // Pelvis XZ & gait phase
  let pelvisX = sx;
  let pelvisZ = sz;
  let pelvisVaultY = 0;
  let walkLeanPitch = 0;
  let gaitPhase = 0;
  let phaseName = 'idle';

  if (t < t0) {
    phaseName = 'pre_turn';
  } else if (t < t1) {
    phaseName = 'turn1';
  } else if (t <= t2 && walkDur > 0) {
    phaseName = 'walk';
    const wU = clamp((t - t1) / walkDur, 0, 1);
    // Smooth eased pelvis arc progress; footsteps below are scheduled directly on this eased arc distance.
    const wProg = cruiseProgress(wU, cruise);
    pelvisX = sx + walkDirX * walkDist * wProg;
    pelvisZ = sz + walkDirZ * walkDist * wProg;
    const walkEnv = Math.sin(PI * wU);
    // Inverted-pendulum compass vault: high over mid-stance (integers), lower during double support (half-integers).
    pelvisVaultY = -0.014 * s * (1 - Math.cos(TAU * nWalkSteps * wProg)) * 0.5 * walkEnv;
    walkLeanPitch = 3.0 * DEG * walkEnv;
    // Right heel strike (phase 0) closes the first swing at 0.42 of a step.
    gaitPhase = 0.5 * (nWalkSteps * wProg - 0.42);
  } else if (t < t3) {
    phaseName = 'turn2';
    pelvisX = endX;
    pelvisZ = endZ;
  } else {
    phaseName = 'post_turn';
    pelvisX = endX;
    pelvisZ = endZ;
  }

  // Build deterministic zero-GC planted-pivot footstep schedule (left + right stances).
  // Unified right-handed Y-up, +Z-forward convention matching figures.js & motions.js:
  //   forward = (sin(yaw), 0, cos(yaw))
  //   left  (+1, +X_local) = (+cos(yaw), 0, -sin(yaw))
  //   right (-1, -X_local) = (-cos(yaw), 0, +sin(yaw))
  let nLeft = 0;
  let nRight = 0;
  let maxObservedSidestep = 0;

  const footPosForInto = (cx, cz, yaw, sideSign, dst) => {
    // sideSign: +1 left (+X_local), -1 right (-X_local)
    const lx = Math.cos(yaw);
    const lz = -Math.sin(yaw);
    dst[0] = cx + sideSign * stanceHalfW * lx;
    dst[1] = cz + sideSign * stanceHalfW * lz;
    return dst;
  };

  // Helper to clamp a pivot footstep's lateral excursion to <= maxSidestep (0.095 * s)
  const clampPivotTargetInto = (prevX, prevZ, nextX, nextZ, refYaw, dst) => {
    const dx = nextX - prevX;
    const dz = nextZ - prevZ;
    const lx = Math.cos(refYaw);
    const lz = -Math.sin(refYaw);
    const fx = Math.sin(refYaw);
    const fz = Math.cos(refYaw);
    let lat = dx * lx + dz * lz;
    const fwd = dx * fx + dz * fz;
    const cap = maxSidestep * 0.995;
    if (Math.abs(lat) > cap) {
      lat = Math.sign(lat) * cap;
    }
    const stepLat = Math.abs(lat);
    if (stepLat > maxObservedSidestep) maxObservedSidestep = stepLat;
    dst[0] = prevX + lat * lx + fwd * fx;
    dst[1] = prevZ + lat * lz + fwd * fz;
    return dst;
  };

  footPosForInto(sx, sz, startYaw, -1, _twtPair0);
  let curRX = _twtPair0[0], curRZ = _twtPair0[1], curRYaw = startYaw;
  footPosForInto(sx, sz, startYaw, 1, _twtPair0);
  let curLX = _twtPair0[0], curLZ = _twtPair0[1], curLYaw = startYaw;
  let rStanceStart = -1e6;
  let lStanceStart = -1e6;

  // Helper to append a planted-pivot turn sequence around (cx, cz) from yawA to yawB over [ta, tb]
  const appendPivotTurn = (cx, cz, yawA, deltaYaw, ta, tb) => {
    const dur = tb - ta;
    if (!(dur > 1e-4) || Math.abs(deltaYaw) < 1e-4) return;
    // Choose sub-increments so every pivot step displacement stays strictly <= 0.095 * s and shoes never collide.
    const maxAnglePerPair = 42 * DEG;
    const nPairs = Math.max(1, Math.ceil(Math.abs(deltaYaw) / maxAnglePerPair));
    const totalSingleSteps = nPairs * 2;
    const slotDur = dur / totalSingleSteps;
    const swingDur = slotDur * 0.72; // 28% double-support overlap -> zero airborne frames!
    // Lead with the turn-direction foot so it opens outward first and never crosses the planted shoe:
    // +deltaYaw turns LEFT (+1 leads); -deltaYaw turns RIGHT (-1 leads).
    const leadLeft = deltaYaw > 0;

    for (let k = 0; k < nPairs; k++) {
      const targetYaw = yawA + deltaYaw * ((k + 1) / nPairs);
      const firstSide = leadLeft ? 1 : -1;
      const secondSide = -firstSide;

      for (let sub = 0; sub < 2; sub++) {
        const side = sub === 0 ? firstSide : secondSide;
        const stepIdx = k * 2 + sub;
        const tSwingStart = ta + stepIdx * slotDur + slotDur * 0.14;
        const tSwingEnd = tSwingStart + swingDur;
        footPosForInto(cx, cz, targetYaw, side, _twtPair0);

        if (side === 1) {
          // Close current left stance, step left foot while right remains 100% planted
          clampPivotTargetInto(curLX, curLZ, _twtPair0[0], _twtPair0[1], curLYaw, _twtPair1);
          if (nLeft < MAX_STANCES - 1) {
            writeStance(_leftStances, nLeft++, lStanceStart, tSwingStart, curLX, curLZ, curLYaw);
          }
          curLX = _twtPair1[0];
          curLZ = _twtPair1[1];
          curLYaw = targetYaw;
          lStanceStart = tSwingEnd;
        } else {
          // Close current right stance, step right foot while left remains 100% planted
          clampPivotTargetInto(curRX, curRZ, _twtPair0[0], _twtPair0[1], curRYaw, _twtPair1);
          if (nRight < MAX_STANCES - 1) {
            writeStance(_rightStances, nRight++, rStanceStart, tSwingStart, curRX, curRZ, curRYaw);
          }
          curRX = _twtPair1[0];
          curRZ = _twtPair1[1];
          curRYaw = targetYaw;
          rStanceStart = tSwingEnd;
        }
      }
    }
  };

  // 1. Turn 1 planted-pivot steps
  appendPivotTurn(sx, sz, startYaw, turn1Delta, t0, t1);

  // 2. Walk straight alternating zero-slip footsteps scheduled by ACTUAL EASED PELVIS ARC DISTANCE
  //    via the inverse cruise mapping so planted feet always stay within <= 0.58 * stepLen of pelvis!
  if (nWalkSteps > 0) {
    const totalWalkEvents = nWalkSteps + 1; // Final closing step brings trailing foot even at endPos

    for (let k = 0; k < totalWalkEvents; k++) {
      const side = k % 2 === 0 ? -1 : 1; // Alternating R (-1), L (+1), R (-1), L (+1)...
      const isClosing = k === totalWalkEvents - 1;
      const destFrac = isClosing ? 1.0 : (k + 1) / nWalkSteps;
      const cx = sx + walkDirX * walkDist * destFrac;
      const cz = sz + walkDirZ * walkDist * destFrac;
      footPosForInto(cx, cz, walkYaw, side, _twtPair0);

      // Schedule swing start/end in normalized eased arc-distance space [0, 1] with 16% double-support overlap.
      let pStart;
      let pEnd;
      if (k === 0) {
        pStart = 0.02 / nWalkSteps;
        pEnd = 0.42 / nWalkSteps;
      } else if (isClosing) {
        pStart = (nWalkSteps - 0.42) / nWalkSteps;
        pEnd = (nWalkSteps - 0.02) / nWalkSteps;
      } else {
        pStart = (k - 0.42) / nWalkSteps;
        pEnd = (k + 0.42) / nWalkSteps;
      }

      const tSwingStart = t1 + invCruiseProgress(pStart, cruise) * walkDur;
      const tSwingEnd = t1 + invCruiseProgress(pEnd, cruise) * walkDur;

      if (side === -1) {
        if (nRight < MAX_STANCES - 1) {
          writeStance(_rightStances, nRight++, rStanceStart, tSwingStart, curRX, curRZ, curRYaw);
        }
        curRX = _twtPair0[0];
        curRZ = _twtPair0[1];
        curRYaw = walkYaw;
        rStanceStart = tSwingEnd;
      } else {
        if (nLeft < MAX_STANCES - 1) {
          writeStance(_leftStances, nLeft++, lStanceStart, tSwingStart, curLX, curLZ, curLYaw);
        }
        curLX = _twtPair0[0];
        curLZ = _twtPair0[1];
        curLYaw = walkYaw;
        lStanceStart = tSwingEnd;
      }
    }
  }

  // 3. Turn 2 planted-pivot steps
  appendPivotTurn(endX, endZ, walkYaw, turn2Delta, t2, t3);

  // Close final resting stances
  writeStance(_leftStances, nLeft++, lStanceStart, 1e6, curLX, curLZ, curLYaw);
  writeStance(_rightStances, nRight++, rStanceStart, 1e6, curRX, curRZ, curRYaw);

  const res = out || {
    t: 0,
    phaseName: 'idle',
    gaitPhase: 0,
    pelvisPos: [0, 0, 0],
    pelvisYaw: 0,
    thoraxYaw: 0,
    headYaw: 0,
    relThoraxYaw: 0,
    relHeadYaw: 0,
    headLeadSec: headLead,
    thoraxLeadSec: thoraxLead,
    maxSidestepDist: 0,
    maxSidestepCap: maxSidestep,
    leftFoot: { pos: [0, 0, 0], yaw: 0, isStance: true, lift: 0 },
    rightFoot: { pos: [0, 0, 0], yaw: 0, isStance: true, lift: 0 },
    spine: null,
    timings: { t0, t1, t2, t3 },
  };

  evalFootFromPlan(_leftStances, nLeft, t, floorY, stepHeight, res.leftFoot);
  evalFootFromPlan(_rightStances, nRight, t, floorY, stepHeight, res.rightFoot);

  // Leg-reach ceiling on pelvis height. Each change of support leg folds two reach arcs into a cusp,
  // so take minima over a window and average them: every window contains t, which keeps the result
  // at or below the ceiling and planted soles on the floor.
  const reachSq = safeLegReach * safeLegReach;
  const ceilingAt = (tau) => {
    const prog = walkDur > 0 ? cruiseProgress(clamp((tau - t1) / walkDur, 0, 1), cruise) : tau > t1 ? 1 : 0;
    const px = sx + walkDirX * walkDist * prog;
    const pz = sz + walkDirZ * walkDist * prog;
    const yaw = evalPelvisYawAt(tau);
    const cs = hipHalfW * Math.cos(yaw);
    const sn = hipHalfW * Math.sin(yaw);
    evalFootFromPlan(_leftStances, nLeft, tau, floorY, stepHeight, _ceilFoot);
    const dl = Math.hypot(_ceilFoot.pos[0] - px - cs, _ceilFoot.pos[2] - pz + sn);
    const left = _ceilFoot.pos[1] + Math.sqrt(Math.max(0.01 * s * s, reachSq - dl * dl));
    evalFootFromPlan(_rightStances, nRight, tau, floorY, stepHeight, _ceilFoot);
    const dr = Math.hypot(_ceilFoot.pos[0] - px + cs, _ceilFoot.pos[2] - pz - sn);
    const right = _ceilFoot.pos[1] + Math.sqrt(Math.max(0.01 * s * s, reachSq - dr * dr));
    return ankleHeight + Math.min(left, right);
  };
  let ceiling = Infinity;
  if (c.pelvisOnly !== true) {
    const R = CEILING_TAPS;
    for (let i = 0; i <= 4 * R; i++) _ceilings[i] = ceilingAt(t + (i - 2 * R) * CEILING_STEP);
    let sum = 0;
    let weights = 0;
    for (let j = -R; j <= R; j++) {
      let low = Infinity;
      for (let k = -R; k <= R; k++) low = Math.min(low, _ceilings[2 * R + j + k]);
      const w = 1 + Math.cos((PI * j) / (R + 1));
      sum += w * low;
      weights += w;
    }
    ceiling = sum / weights;
  }
  const nominalPelvisY = floorY + pelvisBaseY + pelvisVaultY;
  const reachCappedY = c.pelvisOnly === true ? nominalPelvisY : smoothMin(nominalPelvisY, ceiling, 0.006 * s);

  res.t = t;
  res.phaseName = phaseName;
  res.gaitPhase = gaitPhase;
  res.pelvisPos[0] = pelvisX;
  res.pelvisPos[1] = reachCappedY;
  res.pelvisPos[2] = pelvisZ;
  res.pelvisYaw = pelvisYaw;
  res.thoraxYaw = thoraxYaw;
  res.headYaw = headYaw;
  res.relThoraxYaw = relThoraxYaw;
  res.relHeadYaw = relHeadYaw;
  res.headLeadSec = headLead;
  res.thoraxLeadSec = thoraxLead;
  res.maxSidestepDist = maxObservedSidestep;
  res.maxSidestepCap = maxSidestep;
  res.timings.t0 = t0;
  res.timings.t1 = t1;
  res.timings.t2 = t2;
  res.timings.t3 = t3;

  res.spine = distributeSpine(
    walkLeanPitch,
    relThoraxYaw + relHeadYaw * 0.5,
    0,
    { gazeStabilize: 0.7 },
    res.spine,
  );

  return res;
}

/**
 * Flash & Hogan (1985) curved via-point minimum-jerk reach + Jeannerod (1984)
 * asymmetric prehension velocity, peak grip aperture (65–72% MT, 1.20–1.30x width)
 * and early forearm pronation/supination (~85–95% aligned by 45–55% MT).
 */
export function evalCurvedReach(p0, pf, u, opts = null, out = null) {
  const o = opts || {};
  const uc = clamp(u, 0, 1);
  const scale = Math.max(0.1, o.scale ?? 1.0);
  const duration = Math.max(1e-4, o.duration ?? 0.65);

  readVec3(p0, _rP0);
  readVec3(pf, _rPf);

  // Asymmetric Jeannerod transport homing (default 1.35 -> peak wrist speed in 38–45% MT across straight & curved arcs)
  const homingExp = clamp(o.homingExponent ?? 1.35, 0.8, 2.0);
  const om = 1 - uc;
  const uTr = uc >= 1 ? 1 : uc <= 0 ? 0 : 1 - Math.pow(om, homingExp);
  const duTrDu = uc >= 1 ? 0 : homingExp * Math.pow(om, homingExp - 1);

  const q = minJerk(uTr);
  const dqDuTr = minJerkDeriv(uTr);
  const dqDu = dqDuTr * duTrDu;

  const viaU = clamp(o.viaU ?? 0.5, 0.1, 0.9);
  const psi = evalViaPointBasis(uTr, viaU);
  const dPsiDu = evalViaPointBasisDeriv(uTr, viaU) * duTrDu;

  // Compute curved via-point arc deviation vector dPv
  if (o.viaPoint) {
    readVec3(o.viaPoint, _rDv);
    const qVia = minJerk(viaU);
    _rDv[0] -= _rP0[0] + (_rPf[0] - _rP0[0]) * qVia;
    _rDv[1] -= _rP0[1] + (_rPf[1] - _rP0[1]) * qVia;
    _rDv[2] -= _rP0[2] + (_rPf[2] - _rP0[2]) * qVia;
  } else if (o.arcOffset) {
    readVec3(o.arcOffset, _rDv);
  } else {
    const sideSign = o.side === 'left' ? -1 : 1;
    _rDv[0] = (o.arcBow ?? 0.045) * scale * sideSign;
    _rDv[1] = (o.arcLift ?? 0.065) * scale;
    _rDv[2] = 0;
  }

  const dx = _rPf[0] - _rP0[0];
  const dy = _rPf[1] - _rP0[1];
  const dz = _rPf[2] - _rP0[2];

  const px = _rP0[0] + dx * q + _rDv[0] * psi;
  const py = _rP0[1] + dy * q + _rDv[1] * psi;
  const pz = _rP0[2] + dz * q + _rDv[2] * psi;

  const invDur = 1 / duration;
  const vx = (dx * dqDu + _rDv[0] * dPsiDu) * invDur;
  const vy = (dy * dqDu + _rDv[1] * dPsiDu) * invDur;
  const vz = (dz * dqDu + _rDv[2] * dPsiDu) * invDur;
  const speed = Math.hypot(vx, vy, vz);

  // Jeannerod (1984) Peak Grip Aperture: 1.20–1.30x objectWidth peaking at 65–72% MT, flush at u=1
  const objectWidth = Math.max(0.005, (o.objectWidth ?? 0.075) * (o.objectWidth !== undefined ? 1 : scale));
  const pgaScale = clamp(o.pgaScale ?? 1.25, 1.15, 1.35);
  const pgaU = clamp(o.pgaU ?? 0.68, 0.62, 0.75);
  const restAperture = o.restAperture !== undefined ? o.restAperture : 0.35 * objectWidth;
  const peakAperture = pgaScale * objectWidth;

  let gripAperture;
  if (uc <= pgaU) {
    gripAperture = restAperture + (peakAperture - restAperture) * minJerk(uc / pgaU);
  } else {
    gripAperture = peakAperture + (objectWidth - peakAperture) * minJerk((uc - pgaU) / (1 - pgaU));
  }

  // Early forearm pronation/supination (~85–95% complete by 45–55% MT)
  const pronStart = clamp(o.pronationStart ?? 0, -85 * DEG, 85 * DEG);
  const pronTarget = clamp(o.pronationTarget ?? 55 * DEG, -85 * DEG, 85 * DEG);
  const orientWindow = clamp(o.pronationWindow ?? 0.62, 0.45, 0.80);
  const pronProgress = minJerk(clamp(uc / orientWindow, 0, 1));
  const forearmPronation = pronStart + (pronTarget - pronStart) * pronProgress;

  const res = out || {
    position: [0, 0, 0],
    velocity: [0, 0, 0],
    speed: 0,
    transportProgress: 0,
    arcWeight: 0,
    gripAperture: 0,
    gripApertureRatio: 0,
    forearmPronation: 0,
    pronationProgress: 0,
  };

  res.position[0] = px; res.position[1] = py; res.position[2] = pz;
  res.velocity[0] = vx; res.velocity[1] = vy; res.velocity[2] = vz;
  res.speed = speed;
  res.transportProgress = q;
  res.arcWeight = psi;
  res.gripAperture = gripAperture;
  res.gripApertureRatio = gripAperture / objectWidth;
  res.forearmPronation = forearmPronation;
  res.pronationProgress = pronProgress;
  return res;
}
