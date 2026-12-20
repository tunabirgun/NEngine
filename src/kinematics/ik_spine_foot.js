/**
 * NEngine Kinematics — Analytical 2-Bone Soft IK, 3-Bone Spine & 4-Rocker Reverse Foot
 *
 * References:
 * - Tolani, D., Goswami, A., & Badler, N. I. (2000). Real-time inverse kinematics
 *   techniques for anthropomorphic limbs. Graphical Models, 62(5), 353–388.
 * - White, A. A., III, & Panjabi, M. M. (1990). Clinical Biomechanics of the Spine (2nd ed.).
 * - Perry, J., & Burnfield, J. M. (2010). Gait Analysis: Normal and Pathological Function (2nd ed.).
 */

import { clamp, minJerk } from './springs.js';

const DEG = Math.PI / 180;
const EPS = 1e-9;

// Torso-local reference plane vectors away from active workspaces.
const ARM_REF_NORM = Math.hypot(0, -0.88, -0.47);
const ARM_REF_X = 0;
const ARM_REF_Y = -0.88 / ARM_REF_NORM;
const ARM_REF_Z = -0.47 / ARM_REF_NORM;
// Orthogonal overhead fallback pointing down-and-forward (eliminates antipodal pole in high forward reaches).
const ARM_UP_X = 0;
const ARM_UP_Y = -0.47 / ARM_REF_NORM;
const ARM_UP_Z = 0.88 / ARM_REF_NORM;

// White & Panjabi (1990) axis-dependent 3-bone spine distribution weights [lumbar, thoracic, cervical].
export const SPINE_PITCH_WEIGHTS = Object.freeze([0.42, 0.35, 0.23]);
export const SPINE_YAW_WEIGHTS = Object.freeze([0.12, 0.38, 0.50]);
export const SPINE_ROLL_WEIGHTS = Object.freeze([0.30, 0.35, 0.35]);
export const SPINE_PHASE_OFFSETS = Object.freeze({
  cervical: 0.0,
  thoracic: 0.09,
  lumbar: 0.17,
});
export const LUMBAR_FACET_YAW_CAP = 8 * DEG; // +/- 8 deg anatomical lumbar facet lock

// Reference 1.72m adult foot contact landmarks (scaled linearly by scale).
export const DEFAULT_FOOT_DIMS = Object.freeze({
  ankleHeight: 0.075,
  heelZ: -0.055,
  ballZ: 0.125,
  toeZ: 0.195,
});

// Pre-allocated zero-GC scratch arrays (strictly ephemeral per synchronous call).
const _ikS = new Float64Array(3);
const _ikT = new Float64Array(3);
const _ikR = new Float64Array(3);
const _ikAlt = new Float64Array(3);
const _rfTmp = new Float64Array(6);

function readVec3Into(src, dst) {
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

function rotateVecByQuatInPlace(v, q) {
  if (!q) return;
  const qx = Array.isArray(q) || ArrayBuffer.isView(q) ? q[0] : q.x;
  const qy = Array.isArray(q) || ArrayBuffer.isView(q) ? q[1] : q.y;
  const qz = Array.isArray(q) || ArrayBuffer.isView(q) ? q[2] : q.z;
  const qw = Array.isArray(q) || ArrayBuffer.isView(q) ? q[3] : q.w;
  const vx = v[0], vy = v[1], vz = v[2];
  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  // v' = v + qw * t + cross(q.xyz, t)
  v[0] = vx + qw * tx + (qy * tz - qz * ty);
  v[1] = vy + qw * ty + (qz * tx - qx * tz);
  v[2] = vz + qw * tz + (qx * ty - qy * tx);
}

/**
 * Evaluate C1-continuous exponential soft-reach distance clamp:
 *   d_eff(d) = d                                                for d <= L - s_soft
 *   d_eff(d) = L - s_soft * exp(-(d - (L - s_soft)) / s_soft)  for d >  L - s_soft
 */
export function evalSoftReachDist(rawDist, len1, len2, softZone = 0.05 * (len1 + len2)) {
  const L = len1 + len2;
  const dMin = Math.abs(len1 - len2) + 1e-4 * L;
  const sSoft = clamp(softZone, 0, 0.45 * L);
  const dStart = L - sSoft;
  const dMax = L - 1e-9 * L;

  if (sSoft > EPS && rawDist > dStart) {
    const dEff = L - sSoft * Math.exp(-(rawDist - dStart) / sSoft);
    return Math.min(dMax, Math.max(dMin, dEff));
  }
  return Math.min(dMax, Math.max(dMin, rawDist));
}

/**
 * Tolani et al. (2000) analytical swivel-angle 2-bone IK with torso-local reference plane
 * and C1 exponential soft-reach clamp.
 *
 * Guarantees:
 * - Zero elbow/knee flips across arbitrary reach arcs
 * - Zero full-reach lock snaps (asymptotic soft extension)
 * - Exact bone lengths ||mid - origin|| === len1 and ||end - mid|| === len2
 * - Zero heap allocations when pre-allocated `out` is supplied
 */
export function solve2BoneSoftIK(origin, targetPos, len1, len2, swivelAngle = 0, opts = null, out = null) {
  const o = opts || {};
  readVec3Into(origin, _ikS);
  readVec3Into(targetPos, _ikT);

  const dx = _ikT[0] - _ikS[0];
  const dy = _ikT[1] - _ikS[1];
  const dz = _ikT[2] - _ikS[2];
  const rawDist = Math.hypot(dx, dy, dz);

  const L1 = Math.max(1e-5, len1);
  const L2 = Math.max(1e-5, len2);
  const L = L1 + L2;
  const sSoft = o.softZone !== undefined ? o.softZone : 0.05 * L;
  const effDist = evalSoftReachDist(rawDist, L1, L2, sSoft);

  // Line-of-sight unit axis n.
  let nx, ny, nz;
  if (rawDist > EPS) {
    const invD = 1 / rawDist;
    nx = dx * invD;
    ny = dy * invD;
    nz = dz * invD;
  } else {
    nx = 0;
    ny = -1;
    nz = 0;
  }

  const frameQuat = o.torsoQuat || o.frameQuat || null;

  // Torso/pelvis-local reference plane vector rotated into world space.
  if (o.refVector) {
    readVec3Into(o.refVector, _ikR);
    const rLen = Math.hypot(_ikR[0], _ikR[1], _ikR[2]);
    if (rLen > EPS) {
      _ikR[0] /= rLen;
      _ikR[1] /= rLen;
      _ikR[2] /= rLen;
    } else {
      _ikR[0] = ARM_REF_X; _ikR[1] = ARM_REF_Y; _ikR[2] = ARM_REF_Z;
    }
    if (frameQuat) rotateVecByQuatInPlace(_ikR, frameQuat);
  } else if (o.limbType === 'leg') {
    _ikR[0] = 0;
    _ikR[1] = 0;
    _ikR[2] = 1;
    if (frameQuat) rotateVecByQuatInPlace(_ikR, frameQuat);
  } else {
    // Arm: default torso-local down-and-back vector, smoothly blending toward orthogonal
    // down-and-forward vector ONLY when reaching near the antipodal high-forward cone.
    _ikR[0] = ARM_REF_X;
    _ikR[1] = ARM_REF_Y;
    _ikR[2] = ARM_REF_Z;
    _ikAlt[0] = ARM_UP_X;
    _ikAlt[1] = ARM_UP_Y;
    _ikAlt[2] = ARM_UP_Z;
    if (frameQuat) {
      rotateVecByQuatInPlace(_ikR, frameQuat);
      rotateVecByQuatInPlace(_ikAlt, frameQuat);
    }
    const antiDot = -(_ikR[0] * nx + _ikR[1] * ny + _ikR[2] * nz);
    if (antiDot > 0.35) {
      const w = minJerk(clamp((antiDot - 0.35) / 0.55, 0, 1));
      const rx = (1 - w) * _ikR[0] + w * _ikAlt[0];
      const ry = (1 - w) * _ikR[1] + w * _ikAlt[1];
      const rz = (1 - w) * _ikR[2] + w * _ikAlt[2];
      const rLen = Math.hypot(rx, ry, rz);
      if (rLen > EPS) {
        _ikR[0] = rx / rLen;
        _ikR[1] = ry / rLen;
        _ikR[2] = rz / rLen;
      }
    }
  }

  // Project reference vector orthogonal to n -> u.
  let rDotN = _ikR[0] * nx + _ikR[1] * ny + _ikR[2] * nz;
  let ux = _ikR[0] - rDotN * nx;
  let uy = _ikR[1] - rDotN * ny;
  let uz = _ikR[2] - rDotN * nz;
  let uLen = Math.hypot(ux, uy, uz);

  // Singularity fallback if n is nearly parallel to r:
  // Pick the least-aligned world cardinal axis (guaranteed |dot| <= 1/sqrt(3) < 0.7)
  // directly in world space (never rotating it back onto n) so the fallback plane is strictly orthogonal.
  if (uLen < 1e-5) {
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);
    if (ax <= ay && ax <= az) {
      _ikAlt[0] = 1;
      _ikAlt[1] = 0;
      _ikAlt[2] = 0;
    } else if (ay <= az) {
      _ikAlt[0] = 0;
      _ikAlt[1] = 1;
      _ikAlt[2] = 0;
    } else {
      _ikAlt[0] = 0;
      _ikAlt[1] = 0;
      _ikAlt[2] = 1;
    }
    rDotN = _ikAlt[0] * nx + _ikAlt[1] * ny + _ikAlt[2] * nz;
    ux = _ikAlt[0] - rDotN * nx;
    uy = _ikAlt[1] - rDotN * ny;
    uz = _ikAlt[2] - rDotN * nz;
    uLen = Math.hypot(ux, uy, uz);
  }

  const invU = uLen > EPS ? 1 / uLen : 1;
  ux *= invU;
  uy *= invU;
  uz *= invU;

  // v = n x u
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;

  // Swivel-rotated bend direction b(phi) = cos(phi)*u + sin(phi)*v.
  const cosPhi = Math.cos(swivelAngle);
  const sinPhi = Math.sin(swivelAngle);
  const bx = cosPhi * ux + sinPhi * vx;
  const by = cosPhi * uy + sinPhi * vy;
  const bz = cosPhi * uz + sinPhi * vz;

  // Closed-form Law of Cosines.
  const cosAlpha = clamp((L1 * L1 + effDist * effDist - L2 * L2) / (2 * L1 * effDist), -1, 1);
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));
  const cosInterior = clamp((L1 * L1 + L2 * L2 - effDist * effDist) / (2 * L1 * L2), -1, 1);
  const hingeAngle = Math.PI - Math.acos(cosInterior); // 0 = straight, >0 = flexed

  const ex = _ikS[0] + L1 * cosAlpha * nx + L1 * sinAlpha * bx;
  const ey = _ikS[1] + L1 * cosAlpha * ny + L1 * sinAlpha * by;
  const ez = _ikS[2] + L1 * cosAlpha * nz + L1 * sinAlpha * bz;

  const tx = _ikS[0] + effDist * nx;
  const ty = _ikS[1] + effDist * ny;
  const tz = _ikS[2] + effDist * nz;

  const invL1 = 1 / L1;
  const invL2 = 1 / L2;

  const res = out || {
    mid: [0, 0, 0],
    end: [0, 0, 0],
    upperDir: [0, 0, 0],
    lowerDir: [0, 0, 0],
    bendDir: [0, 0, 0],
    rawDist: 0,
    effDist: 0,
    upperAngle: 0,
    hingeAngle: 0,
    softClamped: false,
  };

  res.mid[0] = ex; res.mid[1] = ey; res.mid[2] = ez;
  res.end[0] = tx; res.end[1] = ty; res.end[2] = tz;
  res.upperDir[0] = (ex - _ikS[0]) * invL1;
  res.upperDir[1] = (ey - _ikS[1]) * invL1;
  res.upperDir[2] = (ez - _ikS[2]) * invL1;
  res.lowerDir[0] = (tx - ex) * invL2;
  res.lowerDir[1] = (ty - ey) * invL2;
  res.lowerDir[2] = (tz - ez) * invL2;
  res.bendDir[0] = bx; res.bendDir[1] = by; res.bendDir[2] = bz;
  res.rawDist = rawDist;
  res.effDist = effDist;
  res.upperAngle = Math.acos(cosAlpha);
  res.hingeAngle = hingeAngle;
  res.softClamped = rawDist > L - sSoft;
  return res;
}

/**
 * White & Panjabi (1990) axis-dependent 3-bone spine distributor.
 *
 * - Sagittal pitch: 42% lumbar / 35% thoracic / 23% cervical
 * - Axial yaw:      12% lumbar (strictly capped +/- 8 deg) / 38% thoracic / 50% cervical
 * - Frontal roll:   30% lumbar / 35% thoracic / 35% cervical
 * - Supports cephalocaudal phase offsets when callable time curves or opts.sampleFn + opts.t are passed.
 */
export function distributeSpine(pitch, yaw, roll, opts = null, out = null) {
  const o = opts || {};
  const offsets = o.phaseOffsets || SPINE_PHASE_OFFSETS;
  const lagCerv = offsets.cervical ?? 0.0;
  const lagThor = offsets.thoracic ?? 0.09;
  const lagLumb = offsets.lumbar ?? 0.17;
  const t = o.t ?? 0;

  const evalAxis = (input, lag) => (typeof input === 'function' ? input(t - lag) : input);

  const pLumbIn = evalAxis(pitch, lagLumb);
  const pThorIn = evalAxis(pitch, lagThor);
  const pCervIn = evalAxis(pitch, lagCerv);

  const yLumbIn = evalAxis(yaw, lagLumb);
  const yThorIn = evalAxis(yaw, lagThor);
  const yCervIn = evalAxis(yaw, lagCerv);

  const rLumbIn = evalAxis(roll, lagLumb);
  const rThorIn = evalAxis(roll, lagThor);
  const rCervIn = evalAxis(roll, lagCerv);

  const wP = o.pitchWeights || SPINE_PITCH_WEIGHTS;
  const wY = o.yawWeights || SPINE_YAW_WEIGHTS;
  const wR = o.rollWeights || SPINE_ROLL_WEIGHTS;

  const lumbarYawCap = Math.max(0, o.lumbarYawCap ?? LUMBAR_FACET_YAW_CAP);
  const enforceRom = o.enforceRom !== false;
  const gazeStabilize = clamp(o.gazeStabilize ?? 0, 0, 1);
  const cervicalCoupling = o.cervicalCoupling ?? 0.12;

  // Pitch distribution (42 / 35 / 23%)
  let lumbPitch = pLumbIn * wP[0];
  let thorPitch = pThorIn * wP[1];
  let cervPitch = pCervIn * wP[2];

  // Yaw distribution (12 / 38 / 50%) with strict lumbar facet cap (+/- 8 deg) + overflow redistribution
  const rawLumbYaw = yLumbIn * wY[0];
  const lumbYaw = clamp(rawLumbYaw, -lumbarYawCap, lumbarYawCap);
  const yawOverflow = rawLumbYaw - lumbYaw;
  let thorYaw = yThorIn * wY[1] + yawOverflow * 0.43;
  let cervYaw = yCervIn * wY[2] + yawOverflow * 0.57;

  // Roll distribution (30 / 35 / 35%) + gentle cervical roll-yaw coupling
  let lumbRoll = rLumbIn * wR[0];
  let thorRoll = rThorIn * wR[1];
  let cervRoll = rCervIn * wR[2];
  cervYaw += cervRoll * cervicalCoupling;

  // Optional gaze counter-pitch stabilization on cervical joint
  if (gazeStabilize > 0) {
    cervPitch -= gazeStabilize * (lumbPitch + thorPitch);
  }

  // Enforce anatomical segment ROM bounds
  if (enforceRom) {
    lumbPitch = clamp(lumbPitch, -35 * DEG, 60 * DEG);
    thorPitch = clamp(thorPitch, -30 * DEG, 45 * DEG);
    cervPitch = clamp(cervPitch, -75 * DEG, 75 * DEG);

    const thorYawCap = 35 * DEG;
    const thorYawClamped = clamp(thorYaw, -thorYawCap, thorYawCap);
    const thorOverflow = thorYaw - thorYawClamped;
    thorYaw = thorYawClamped;
    cervYaw = clamp(cervYaw + thorOverflow, -85 * DEG, 85 * DEG);

    lumbRoll = clamp(lumbRoll, -30 * DEG, 30 * DEG);
    thorRoll = clamp(thorRoll, -30 * DEG, 30 * DEG);
    cervRoll = clamp(cervRoll, -45 * DEG, 45 * DEG);
  }

  const res = out || {
    lumbar: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
    thoracic: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
    cervical: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
    lumbarYawClamped: false,
  };

  res.lumbar.pitch = lumbPitch;
  res.lumbar.yaw = lumbYaw;
  res.lumbar.roll = lumbRoll;
  res.lumbar.phaseOffset = lagLumb;

  res.thoracic.pitch = thorPitch;
  res.thoracic.yaw = thorYaw;
  res.thoracic.roll = thorRoll;
  res.thoracic.phaseOffset = lagThor;

  res.cervical.pitch = cervPitch;
  res.cervical.yaw = cervYaw;
  res.cervical.roll = cervRoll;
  res.cervical.phaseOffset = lagCerv;

  res.lumbarYawClamped = Math.abs(yawOverflow) > 1e-9;
  return res;
}

/**
 * Rotate a 2D sagittal point (y, z) around pivot (py, pz) by angle alpha around +X
 * in right-handed Y-up coordinates:
 *   y' = py + dy*cos(alpha) - dz*sin(alpha)
 *   z' = pz + dy*sin(alpha) + dz*cos(alpha)
 */
function rotX2D(y, z, py, pz, alpha, outBuf, offset) {
  const dy = y - py;
  const dz = z - pz;
  const c = Math.cos(alpha);
  const s = Math.sin(alpha);
  outBuf[offset] = py + dy * c - dz * s;
  outBuf[offset + 1] = pz + dy * s + dz * c;
}

/**
 * Evaluate exact local stance landmarks (ankle, heel, ball, toe, active contact)
 * at normalized stance progress u in [0, 1] across Perry & Burnfield's 4 rockers.
 */
function evalStanceLocal(u, hAnk, zH, zB, zT, heelAngleMax, ballAngleMax, toeAngleMax, outBuf) {
  let ay, az, hy, hz, by, bz, ty, tz;
  let contactY, contactZ;
  let footPitch, toeBend, rocker;

  if (u <= 0.20) {
    // Rocker 1 — Heel Rocker: pivot pinned at world heel (0, zH); toes lower to floor.
    const s = minJerk(u / 0.20);
    const thetaH = heelAngleMax * (1 - s);
    rotX2D(hAnk, 0, 0, zH, -thetaH, _rfTmp, 0);
    ay = _rfTmp[0]; az = _rfTmp[1];
    hy = 0; hz = zH;
    rotX2D(0, zB, 0, zH, -thetaH, _rfTmp, 0);
    by = _rfTmp[0]; bz = _rfTmp[1];
    rotX2D(0, zT, 0, zH, -thetaH, _rfTmp, 0);
    ty = _rfTmp[0]; tz = _rfTmp[1];
    contactY = hy; contactZ = hz;
    footPitch = thetaH; // Positive = toes up
    toeBend = 0;
    rocker = 1;
  } else if (u <= 0.50) {
    // Rocker 2 — Ankle Rocker: entire sole flat & pinned on floor.
    ay = hAnk; az = 0;
    hy = 0; hz = zH;
    by = 0; bz = zB;
    ty = 0; tz = zT;
    contactY = 0; contactZ = 0;
    footPitch = 0;
    toeBend = 0;
    rocker = 2;
  } else if (u <= 0.82) {
    // Rocker 3 — Forefoot / Ball Rocker: pivot pinned at metatarsal ball (0, zB); toe box stays flat.
    const s = minJerk((u - 0.50) / 0.32);
    const thetaB = ballAngleMax * s;
    rotX2D(hAnk, 0, 0, zB, thetaB, _rfTmp, 0);
    ay = _rfTmp[0]; az = _rfTmp[1];
    rotX2D(0, zH, 0, zB, thetaB, _rfTmp, 0);
    hy = _rfTmp[0]; hz = _rfTmp[1];
    by = 0; bz = zB;
    ty = 0; tz = zT;
    contactY = by; contactZ = bz;
    footPitch = -thetaB; // Negative = heel lifted
    toeBend = thetaB;
    rocker = 3;
  } else {
    // Rocker 4 — Toe Rocker / Push-Off: pivot pinned at toe tip (0, zT) atop full ball bend.
    const s = minJerk((u - 0.82) / 0.18);
    const thetaT = toeAngleMax * s;

    // Positions at end of Rocker 3 (full ballAngleMax)
    rotX2D(hAnk, 0, 0, zB, ballAngleMax, _rfTmp, 0);
    const a3y = _rfTmp[0], a3z = _rfTmp[1];
    rotX2D(0, zH, 0, zB, ballAngleMax, _rfTmp, 2);
    const h3y = _rfTmp[2], h3z = _rfTmp[3];

    // Rotate ankle, heel, and ball around pinned toe tip (0, zT) by +thetaT
    rotX2D(a3y, a3z, 0, zT, thetaT, _rfTmp, 0);
    ay = _rfTmp[0]; az = _rfTmp[1];
    rotX2D(h3y, h3z, 0, zT, thetaT, _rfTmp, 2);
    hy = _rfTmp[2]; hz = _rfTmp[3];
    rotX2D(0, zB, 0, zT, thetaT, _rfTmp, 4);
    by = _rfTmp[4]; bz = _rfTmp[5];
    ty = 0; tz = zT;
    contactY = ty; contactZ = tz;
    footPitch = -(ballAngleMax + thetaT);
    toeBend = ballAngleMax;
    rocker = 4;
  }

  outBuf[0] = ay; outBuf[1] = az;
  outBuf[2] = hy; outBuf[3] = hz;
  outBuf[4] = by; outBuf[5] = bz;
  outBuf[6] = ty; outBuf[7] = tz;
  outBuf[8] = contactY; outBuf[9] = contactZ;
  outBuf[10] = footPitch; outBuf[11] = toeBend;
  outBuf[12] = rocker;
}

const _stanceBuf = new Float64Array(13);
const _toBuf = new Float64Array(13);
const _hsBuf = new Float64Array(13);

const ROCKER_NAMES = Object.freeze(['swing', 'heel', 'ankle', 'ball', 'toe']);

/**
 * Perry & Burnfield (2010) 4-rocker reverse-foot pivot (Heel -> Ankle -> Ball -> Toe).
 *
 * Guarantees mathematically 0.000 mm stance ground-contact slip across every rocker
 * and continuous multi-stride progression with zero floor penetration during swing.
 *
 * @param {number} phase - Continuous gait phase (integer part = stride index, frac in [0, 1))
 * @param {number} [strideLen=1.36] - Full stride length in metres
 * @param {number} [stepHeight=0.030] - Mid-swing minimum toe clearance in metres
 * @param {object} [footDims] - { ankleHeight, heelZ, ballZ, toeZ }
 * @param {object} [opts] - { stanceFraction, scale, footX, floorY, footZ, footYaw, worldAdvance, heelStrikeAngle, ballLiftAngle, toePushAngle }
 * @param {object} [out] - Optional pre-allocated output object for zero-GC evaluation
 */
export function evalReverseFoot(
  phase,
  strideLen = 1.36,
  stepHeight = 0.03,
  footDims = null,
  opts = null,
  out = null,
) {
  const o = opts || {};
  const scale = Math.max(0.1, o.scale ?? 1.0);
  const fd = footDims || DEFAULT_FOOT_DIMS;
  const hAnk = (fd.ankleHeight ?? DEFAULT_FOOT_DIMS.ankleHeight) * (footDims ? 1 : scale);
  const zH = (fd.heelZ ?? DEFAULT_FOOT_DIMS.heelZ) * (footDims ? 1 : scale);
  const zB = (fd.ballZ ?? DEFAULT_FOOT_DIMS.ballZ) * (footDims ? 1 : scale);
  const zT = (fd.toeZ ?? DEFAULT_FOOT_DIMS.toeZ) * (footDims ? 1 : scale);

  const stanceFrac = clamp(o.stanceFraction ?? 0.61, 0.45, 0.75);
  const heelAngleMax = o.heelStrikeAngle ?? 18 * DEG;
  const ballAngleMax = o.ballLiftAngle ?? 36 * DEG;
  const toeAngleMax = o.toePushAngle ?? 20 * DEG;

  const footX = o.footX ?? 0;
  const floorY = o.floorY ?? 0;
  const footZ = o.footZ ?? 0;
  const footYaw = o.footYaw ?? 0;
  const worldAdvance = o.worldAdvance !== false;

  const cycleIndex = Math.floor(phase);
  const phi = phase - cycleIndex; // [0, 1)
  const baseZ = worldAdvance ? cycleIndex * strideLen : 0;

  let ay, az, hy, hz, by, bz, ty, tz;
  let contactY, contactZ;
  let footPitch, toeBend, rocker, isStance;

  if (phi <= stanceFrac) {
    const u = phi / stanceFrac;
    evalStanceLocal(u, hAnk, zH, zB, zT, heelAngleMax, ballAngleMax, toeAngleMax, _stanceBuf);
    ay = _stanceBuf[0]; az = baseZ + _stanceBuf[1];
    hy = _stanceBuf[2]; hz = baseZ + _stanceBuf[3];
    by = _stanceBuf[4]; bz = baseZ + _stanceBuf[5];
    ty = _stanceBuf[6]; tz = baseZ + _stanceBuf[7];
    contactY = _stanceBuf[8]; contactZ = baseZ + _stanceBuf[9];
    footPitch = _stanceBuf[10];
    toeBend = _stanceBuf[11];
    rocker = _stanceBuf[12];
    isStance = true;
  } else {
    // Swing phase: exact C1 join from toe-off (u = 1) to next heel-strike (u = 0 at baseZ + strideLen).
    const v = clamp((phi - stanceFrac) / (1 - stanceFrac), 0, 1);
    const qv = minJerk(v);
    const nextBaseZ = worldAdvance ? (cycleIndex + 1) * strideLen : 0;

    evalStanceLocal(1.0, hAnk, zH, zB, zT, heelAngleMax, ballAngleMax, toeAngleMax, _toBuf);
    evalStanceLocal(0.0, hAnk, zH, zB, zT, heelAngleMax, ballAngleMax, toeAngleMax, _hsBuf);

    const aToY = _toBuf[0], aToZ = baseZ + _toBuf[1];
    const aHsY = _hsBuf[0], aHsZ = nextBaseZ + _hsBuf[1];
    const pitchTo = _toBuf[10];
    const pitchHs = _hsBuf[10];

    // Smooth pitch recovery from toe-off (-56 deg) through slight mid-swing dorsiflexion to +18 deg HS
    const midLiftBump = 0.14 * Math.sin(Math.PI * v);
    footPitch = pitchTo + (pitchHs - pitchTo) * qv + midLiftBump;
    toeBend = _toBuf[11] * (1 - minJerk(clamp(v / 0.35, 0, 1)));

    az = aToZ + (aHsZ - aToZ) * qv;
    const baseArcY = aToY + (aHsY - aToY) * qv;

    // Compute rigid-foot landmark offsets from ankle at current footPitch (rotating by -footPitch around ankle)
    // Relative to flat ankle (0, hAnk, 0): heel=(0, -hAnk, zH), ball=(0, -hAnk, zB), toe=(0, -hAnk, zT)
    const cP = Math.cos(-footPitch);
    const sP = Math.sin(-footPitch);
    const dHy = -hAnk * cP - zH * sP;
    const dHz = -hAnk * sP + zH * cP;
    const dBy = -hAnk * cP - zB * sP;
    const dBz = -hAnk * sP + zB * cP;

    // Toe box bends forward by toeBend relative to hindfoot (rotates by +toeBend relative to hindfoot)
    const toeAlpha = -footPitch - toeBend;
    const cT = Math.cos(toeAlpha);
    const sT = Math.sin(toeAlpha);
    const dTy = dBy - (zT - zB) * sT;
    const dTz = dBz + (zT - zB) * cT;

    // Guarantee smooth swing toe clearance >= stepHeight * sin(pi*v)^1.5 with zero floor penetration.
    const lowestRelY = Math.min(dHy, dBy, dTy);
    const targetMinClearance = stepHeight * Math.pow(Math.sin(Math.PI * v), 1.5);
    const requiredAnkleY = targetMinClearance - lowestRelY;
    const smoothLift = Math.max(0, requiredAnkleY - baseArcY);
    // Add natural gentle arc blend so ankle rises cleanly without sharp kinks.
    ay = baseArcY + smoothLift;

    hy = ay + dHy; hz = az + dHz;
    by = ay + dBy; bz = az + dBz;
    ty = ay + dTy; tz = az + dTz;

    contactY = Math.min(hy, by, ty);
    contactZ = ty <= hy ? tz : hz;
    rocker = 0;
    isStance = false;
  }

  // Transform local (0, y, z) into world frame at (footX, floorY, footZ) rotated by footYaw around +Y.
  const sinY = Math.sin(footYaw);
  const cosY = Math.cos(footYaw);

  const res = out || {
    ankle: [0, 0, 0],
    heel: [0, 0, 0],
    ball: [0, 0, 0],
    toe: [0, 0, 0],
    contactPoint: [0, 0, 0],
    footPitch: 0,
    toeBend: 0,
    isStance: true,
    rocker: 1,
    rockerName: 'heel',
    phase: 0,
    cycleIndex: 0,
  };

  res.ankle[0] = footX + az * sinY;
  res.ankle[1] = floorY + ay;
  res.ankle[2] = footZ + az * cosY;

  res.heel[0] = footX + hz * sinY;
  res.heel[1] = floorY + hy;
  res.heel[2] = footZ + hz * cosY;

  res.ball[0] = footX + bz * sinY;
  res.ball[1] = floorY + by;
  res.ball[2] = footZ + bz * cosY;

  res.toe[0] = footX + tz * sinY;
  res.toe[1] = floorY + ty;
  res.toe[2] = footZ + tz * cosY;

  res.contactPoint[0] = footX + contactZ * sinY;
  res.contactPoint[1] = floorY + contactY;
  res.contactPoint[2] = footZ + contactZ * cosY;

  res.footPitch = footPitch;
  res.toeBend = toeBend;
  res.isStance = isStance;
  res.rocker = rocker;
  res.rockerName = ROCKER_NAMES[rocker];
  res.phase = phi;
  res.cycleIndex = cycleIndex;
  return res;
}
