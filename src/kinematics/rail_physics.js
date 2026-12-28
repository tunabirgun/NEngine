/**
 * NEngine Railway Kinematics, Longitudinal Traction/Braking Physics & Auditor
 *
 * Pure-function-of-time railway motion planning and multi-car consist evaluation:
 *   - Longitudinal physics (`planTrainMotion`): Davis drag equation (A + Bv + Cv^2),
 *     Curtius-Kniffler steel-on-steel adhesion (`0.161 + 7.5 / (vKmh + 44)`),
 *     Röckl curve resistance (`0.65 * |kappa|`), grade resistance, curve speed limits,
 *     subtle 4-chuff/rev steam torque surge, smooth jerk-free pneumatic braking to exact
 *     station stops (`a = -v^2 / (2*dist)`, `<= 2 mm` snap, eased final 0.3 s), and door dwells.
 *   - Twin-bogie chord kinematics (`evalTrainConsist`): exact Newton-Raphson chord solver,
 *     independent bogie tangent yaw alignment, steam rigid-wheelbase half-versine curve
 *     centering (B4), compressible spring buffer sharing & fixed-length drawbars (B5),
 *     world-space track-following steam plumes (B7), exact pantograph wire tracking,
 *     and A4 tramway wheel-profile guard.
 *   - Strict auditor (`auditRailPhysics`): wheel vertical & lateral flange contact, bogie yaw,
 *     constant fixed rod lengths across 360 deg, pin closure across 360 deg, buffer overlap,
 *     stop deceleration & jump limits, `auditLooseParts` on every car, pantograph contact,
 *     and 3-order bit-exact seek parity (`Object.is`).
 */

import * as T from '../core/three.js';
import { clamp, minJerk } from './springs.js';
import { sampleRailway } from '../library/railways.js';
import { withChecked } from '../validation/proof.js';
import { auditLooseParts } from '../validation/connection_audit.js';

const GRAVITY = 9.80665;
const AIR_DENSITY = 1.204;
const DEG = Math.PI / 180;

export const RAIL_PHYSICS_VIOLATIONS = Object.freeze({
  wheelContact: 'WHEEL_RAIL_CONTACT',
  wheelLateral: 'WHEEL_FLANGE_GAUGE',
  bogieYaw: 'BOGIE_TANGENT_ALIGNMENT',
  interpenetration: 'CAR_INTERPENETRATION',
  bufferOverlap: 'BUFFER_OVERLAP',
  rodClosure: 'ROD_PIN_CLOSURE',
  rodLength: 'ROD_LENGTH_STRETCH',
  rodBodyOverlap: 'ROD_BODY_OVERLAP',
  bogieBodyOverlap: 'BOGIE_BODY_OVERLAP',
  pantographContact: 'PANTOGRAPH_WIRE_CONTACT',
  stopJerk: 'STOP_DECEL_JUMP',
  loosePart: 'LOOSE_PART',
  seekParity: 'SEEK_PARITY',
  bogieChord: 'BOGIE_CHORD_ERROR',
});

export const RAIL_PHYSICS_LIMITS = Object.freeze({
  wheelContactM: 0.001, // <= 1.0 mm vertical tread-to-railhead error
  wheelLateralM: 0.025, // <= 25.0 mm lateral wheelset offset (flange clearance ceiling 26.4 mm)
  bogieYawDeg: 0.5, // <= 0.5 deg bogie forward axis yaw error
  rodPinClosureM: 0.0005, // <= 0.5 mm steam linkage pin closure error across 360 deg
  rodLengthDriftM: 0.0005, // <= 0.5 mm fixed rod length across full 360 deg (zero scaling!)
  rodBodyOverlapMaxM: 0.0005, // <= 0.5 mm (0 mm) moving rod vs body/cylinder/gusset/bracket overlap across 72 angles
  bogieBodyOverlapMaxM: 0.0005, // <= 0.5 mm (0 mm) pony bogie vs cylinder overlap on curves >= minCurveRadius
  pantographWireM: 0.002, // <= 2.0 mm pantograph carbon-strip-to-catenary wire error
  bogieChordM: 0.0001, // <= 0.1 mm bogie chord spacing error
  carGapMinM: -0.002, // zero car-end interpenetration
  bufferOverlapMaxM: 0.001, // <= 1.0 mm buffer face overlap
  stopMaxDecelMs2: 2.0, // <= 2.0 m/s^2 realistic service braking deceleration
  stopMaxJumpM: 0.002, // <= 2.0 mm position discontinuity at stop snap
});

// ── Longitudinal Railway Resistance & Adhesion Laws ──────────────────────────

/**
 * B14: Exact Curtius-Kniffler steel-on-steel adhesion coefficient mu(v) = 0.161 + 7.5 / (vKmh + 44).
 * Standstill dry adhesion = 0.3315.
 */
export function adhesionCoeff(speedMs, { dry = true } = {}) {
  const vKmh = Math.abs(speedMs) * 3.6;
  const base = 0.161 + 7.5 / (vKmh + 44);
  return dry ? base : base * 0.62;
}

/**
 * Empirical Davis train running resistance R = (A + B*v)*M_tonnes + C*v^2 (Newtons).
 */
export function davisDragN(speedMs, massKg, {
  rollingNPerTonne = 14.0,
  flangeNPerTonneMs = 0.28,
  dragCoeff = 0.55,
  frontalAreaM2 = 10.2,
} = {}) {
  const v = Math.abs(speedMs);
  const tonnes = Math.max(1, massKg) / 1000;
  const aeroC = 0.5 * AIR_DENSITY * dragCoeff * frontalAreaM2;
  return (rollingNPerTonne + flangeNPerTonneMs * v) * tonnes + aeroC * v * v;
}

/**
 * Safe curve speed limit (m/s) given signed curvature `kappa` (1/m) and track cant `cantRad`.
 */
export function curveSpeedLimit(curvature, cantRad = 0, { maxLatAccel = 0.65, maxSpeed = 40 } = {}) {
  const absK = Math.abs(curvature);
  if (absK < 1e-6) return maxSpeed;
  const effectiveLat = maxLatAccel + GRAVITY * Math.tan(Math.abs(cantRad));
  return Math.min(maxSpeed, Math.sqrt(Math.max(0.2, effectiveLat / absK)));
}

// ── Longitudinal Motion Planner (Pre-Integrated Pure Function of Time) ───────

export function planTrainMotion(track, opts = {}) {
  const trackData = track?.userData?.track || track;
  if (!trackData || !Array.isArray(trackData.samples)) {
    throw new TypeError('planTrainMotion: expected a track created by createRailwayTrack');
  }

  const {
    startS = 22,
    duration = 32,
    dt = 0.02,
    cruiseSpeed = 12.0,
    massKg = 190000,
    adhesiveMassKg = 78000,
    maxTractiveEffortN = 165000,
    maxPowerW = 2200000,
    maxServiceBrakeDecel = 0.85,
    brakeBuildUpSec = 1.2,
    tractionType = 'electric',
    driverRadius = 0.85,
    dragCoeff = tractionType === 'steam' ? 0.92 : 0.36,
    stops = [],
    initialSpeed = 0,
    wind = [1.4, 0, -0.5],
  } = opts;

  const sortedStops = stops
    .map((st) => ({
      s: st.s,
      dwellDuration: Math.max(0.5, st.dwellDuration ?? 4.5),
      doorRampSec: Math.min(1.1, (st.dwellDuration ?? 4.5) * 0.22),
      openDoors: st.openDoors !== false,
    }))
    .sort((a, b) => a.s - b.s);

  const steps = Math.max(2, Math.ceil(duration / dt));
  const tArr = new Float64Array(steps + 1);
  const sArr = new Float64Array(steps + 1);
  const vArr = new Float64Array(steps + 1);
  const aArr = new Float64Array(steps + 1);
  const thrArr = new Float64Array(steps + 1);
  const brkArr = new Float64Array(steps + 1);
  const doorArr = new Float64Array(steps + 1);
  const phaseArr = new Uint8Array(steps + 1); // 0=accel, 1=cruise, 2=brake, 3=dwell

  const probe = {
    s: 0,
    pos: new T.Vector3(),
    groundPos: new T.Vector3(),
    tangent: new T.Vector3(),
    normal: new T.Vector3(),
    binormal: new T.Vector3(),
  };

  let s = startS;
  let v = Math.max(0, initialSpeed);
  let a = 0;
  let brakePipe = 0;
  let throttle = 0;
  let stopIdx = 0;
  while (stopIdx < sortedStops.length && sortedStops[stopIdx].s <= s + 0.05) stopIdx++;
  let dwelling = false;
  let dwellElapsed = 0;
  let activeStop = null;
  let doorOpen = 0;

  const mEff = massKg * 1.08;

  for (let i = 0; i <= steps; i++) {
    const t = i * dt;
    tArr[i] = t;
    sArr[i] = s;
    vArr[i] = v;
    aArr[i] = a;
    thrArr[i] = throttle;
    brkArr[i] = brakePipe;
    doorArr[i] = doorOpen;
    phaseArr[i] = dwelling ? 3 : brakePipe > 0.05 ? 2 : throttle > 0.35 && v < cruiseSpeed * 0.96 ? 0 : 1;

    if (i === steps) break;

    if (dwelling && activeStop) {
      dwellElapsed += dt;
      v = 0;
      a = 0;
      throttle = 0;
      brakePipe = 0.65;
      s = activeStop.s;
      if (activeStop.openDoors) {
        const ramp = activeStop.doorRampSec;
        const holdEnd = activeStop.dwellDuration - ramp;
        if (dwellElapsed < ramp) {
          doorOpen = minJerk(clamp(dwellElapsed / ramp, 0, 1));
        } else if (dwellElapsed <= holdEnd) {
          doorOpen = 1;
        } else {
          doorOpen = 1 - minJerk(clamp((dwellElapsed - holdEnd) / ramp, 0, 1));
        }
      } else {
        doorOpen = 0;
      }
      if (dwellElapsed >= activeStop.dwellDuration) {
        dwelling = false;
        activeStop = null;
        doorOpen = 0;
        stopIdx++;
      }
      continue;
    }

    doorOpen = 0;
    sampleRailway(trackData, s, probe);
    const vCurve = curveSpeedLimit(probe.curvature, probe.cantRad, { maxSpeed: cruiseSpeed });
    sampleRailway(trackData, s + 18, probe);
    const vAhead = curveSpeedLimit(probe.curvature, probe.cantRad, { maxSpeed: cruiseSpeed });
    let vTarget = Math.min(cruiseSpeed, vCurve, vAhead);

    // B6: Smooth kinematic final braking approach with exact `a = -v^2 / (2*dist)` and zero position jump!
    const nextStop = stopIdx < sortedStops.length ? sortedStops[stopIdx] : null;
    if (nextStop) {
      const dist = nextStop.s - s;
      // Snap strictly when remaining distance fits inside half a step (<= 1 mm) — ZERO 51 mm jump or 11 m/s^2 spike!
      if (dist <= v * dt * 0.5 + 1e-4) {
        s = nextStop.s;
        v = 0;
        a = 0;
        throttle = 0;
        brakePipe = 0.65;
        dwelling = true;
        dwellElapsed = 0;
        activeStop = nextStop;
        continue;
      }
      const effDecel = maxServiceBrakeDecel * 0.72;
      const stopDistNeeded = (v * v) / Math.max(0.1, 2 * effDecel);
      if (dist <= stopDistNeeded + 2.0 && v > 0.01) {
        // Exact smooth braking directly to stop.s: a_kin = -v^2 / (2 * dist), eased in the final 0.3 s!
        const tRem = (2 * dist) / Math.max(0.05, v);
        let aStop = -(v * v) / (2 * Math.max(1e-4, dist));
        if (tRem < 0.35) {
          // Smoothly ease deceleration in the last ~0.3 s without exceeding maxServiceBrakeDecel
          const easeU = clamp(tRem / 0.35, 0.25, 1.0);
          aStop = clamp(aStop * (0.85 + 0.15 * easeU), -maxServiceBrakeDecel, -0.04);
        } else {
          aStop = clamp(aStop, -maxServiceBrakeDecel * 1.15, -0.05);
        }
        throttle = 0;
        brakePipe = clamp(-aStop / maxServiceBrakeDecel, 0.1, 1);
        a = aStop;
        const vNext = Math.max(0, v + a * dt);
        const dsStep = 0.5 * (v + vNext) * dt;
        if (s + dsStep >= nextStop.s - 1e-4 || (vNext === 0 && nextStop.s - (s + dsStep) <= 0.0015)) {
          s = nextStop.s;
          v = 0;
          a = 0;
          dwelling = true;
          dwellElapsed = 0;
          activeStop = nextStop;
        } else {
          s += dsStep;
          v = vNext;
        }
        continue;
      }
      const stopSpeedCap = Math.sqrt(Math.max(0, 2 * effDecel * dist));
      if (stopSpeedCap < vTarget) vTarget = stopSpeedCap;
    }

    // Track end safety clamp for non-closed tracks
    if (!trackData.closed) {
      const rem = trackData.totalLength - 2.0 - s;
      if (rem <= v * dt * 0.5 + 1e-4) {
        v = 0;
        a = 0;
        throttle = 0;
        brakePipe = 0.8;
        continue;
      }
      const endCap = Math.sqrt(Math.max(0, 2 * maxServiceBrakeDecel * 0.72 * rem));
      if (endCap < vTarget) vTarget = endCap;
    }

    // Re-sample at current s for grade & B13 Röckl curve resistance (`0.65 * |kappa|`)
    sampleRailway(trackData, s, probe);
    const rDavis = davisDragN(v, massKg, { dragCoeff });
    const fGrade = massKg * GRAVITY * probe.grade;
    const rCurve = massKg * GRAVITY * 0.65 * Math.abs(probe.curvature);
    const fResist = (v > 1e-4 ? rDavis + rCurve : 0) + fGrade;

    const vErr = vTarget - v;
    let desiredBrake = 0;
    let desiredThrottle = 0;
    if (vErr < -0.12) {
      desiredBrake = clamp((-vErr * 0.55) / maxServiceBrakeDecel, 0, 1);
      desiredThrottle = 0;
    } else if (vErr > 0.02) {
      desiredThrottle = clamp(vErr * 0.45 + (fResist > 0 ? fResist / maxTractiveEffortN : 0), 0.12, 1);
      desiredBrake = 0;
    } else {
      desiredThrottle = clamp(Math.max(0, fResist) / maxTractiveEffortN, 0, 0.5);
      desiredBrake = 0;
    }

    const pipeRate = dt / Math.max(0.15, brakeBuildUpSec);
    if (desiredBrake > brakePipe) brakePipe = Math.min(desiredBrake, brakePipe + pipeRate * 1.4);
    else brakePipe = Math.max(desiredBrake, brakePipe - pipeRate * 2.2);

    throttle += (desiredThrottle - throttle) * Math.min(1, dt * 2.8);

    const fAdhesion = adhesionCoeff(v) * adhesiveMassKg * GRAVITY;
    const fPower = maxPowerW / Math.max(2.2, v);
    let fTractMax = Math.min(maxTractiveEffortN, fAdhesion, fPower);

    if (tractionType === 'steam' && v < 8.0) {
      const wheelPhase = s / Math.max(0.3, driverRadius);
      const chuffSurge = 1 + 0.045 * Math.cos(4 * wheelPhase) * Math.exp(-v / 4.2);
      fTractMax *= chuffSurge;
    }

    const fTract = throttle * fTractMax;
    const fBrake = brakePipe * (mEff * maxServiceBrakeDecel);
    const fNet = fTract - fResist - (v > 1e-5 ? fBrake : 0);

    a = fNet / mEff;
    const vNext = Math.max(0, v + a * dt);
    if (vNext === 0 && v === 0) a = 0;
    s += 0.5 * (v + vNext) * dt;
    v = vNext;
  }

  const PHASE_NAMES = ['accel', 'cruise', 'brake', 'dwell'];

  function sample(tInput, out = null) {
    const t = clamp(Number.isFinite(tInput) ? tInput : 0, 0, duration);
    const fIdx = t / dt;
    const i0 = Math.min(steps - 1, Math.floor(fIdx));
    const i1 = i0 + 1;
    const u = clamp(fIdx - i0, 0, 1);
    const h = tArr[i1] - tArr[i0];

    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    const sVal = h00 * sArr[i0] + h10 * h * vArr[i0] + h01 * sArr[i1] + h11 * h * vArr[i1];
    const vVal = vArr[i0] + (vArr[i1] - vArr[i0]) * u;
    const aVal = aArr[i0] + (aArr[i1] - aArr[i0]) * u;
    const thrVal = thrArr[i0] + (thrArr[i1] - thrArr[i0]) * u;
    const brkVal = brkArr[i0] + (brkArr[i1] - brkArr[i0]) * u;
    const doorVal = doorArr[i0] + (doorArr[i1] - doorArr[i0]) * u;
    const isDwell = phaseArr[i0] === 3 && (phaseArr[i1] === 3 || u === 0);
    const phase = isDwell ? 'dwell' : PHASE_NAMES[phaseArr[i0] === 3 ? phaseArr[i1] : phaseArr[i0]];

    const res = out || {};
    res.t = t;
    res.s = sVal;
    res.v = vVal;
    res.a = aVal;
    res.throttle = thrVal;
    res.brake = brkVal;
    res.doorOpen = doorVal;
    res.phase = phase;
    res.wind = wind;
    return res;
  }

  return Object.freeze({
    duration,
    dt,
    steps,
    startS,
    endS: sArr[steps],
    cruiseSpeed,
    massKg,
    tractionType,
    stops: Object.freeze(sortedStops),
    sample,
  });
}

// ── Exact Twin-Bogie Chord Kinematics Solver (Zero Steady-State GC) ──────────

const _sF = { s: 0, pos: new T.Vector3(), groundPos: new T.Vector3(), tangent: new T.Vector3(), normal: new T.Vector3(), binormal: new T.Vector3(), wirePos: new T.Vector3() };
const _sR = { s: 0, pos: new T.Vector3(), groundPos: new T.Vector3(), tangent: new T.Vector3(), normal: new T.Vector3(), binormal: new T.Vector3(), wirePos: new T.Vector3() };
const _sP = { s: 0, pos: new T.Vector3(), groundPos: new T.Vector3(), tangent: new T.Vector3(), normal: new T.Vector3(), binormal: new T.Vector3(), wirePos: new T.Vector3() };
const _zBody = new T.Vector3();
const _xBody = new T.Vector3();
const _yBody = new T.Vector3();
const _nAvg = new T.Vector3();
const _mCar = new T.Matrix4();
const _mBogie = new T.Matrix4();
const _qCarInv = new T.Quaternion();
const _qBogieW = new T.Quaternion();
const _vA = new T.Vector3();
const _vB = new T.Vector3();
const _vDiff = new T.Vector3();
const _vUp = new T.Vector3(0, 1, 0);
const _mCoup = new T.Matrix4();
const _vCoupX = new T.Vector3();
const _vCoupY = new T.Vector3();
const _vCoupZ = new T.Vector3();
const _mCarInv = new T.Matrix4();
const _planOut = {};
const _steamPlanScratch = {};

export function solveBogieChord(track, sCenter, bogieFrontZ, bogieRearZ, out = null) {
  const L = bogieFrontZ - bogieRearZ;
  const midZ = 0.5 * (bogieFrontZ + bogieRearZ);
  const sMid = sCenter + midZ;
  let halfArc = L * 0.5;

  for (let iter = 0; iter < 6; iter++) {
    sampleRailway(track, sMid + halfArc, _sF);
    sampleRailway(track, sMid - halfArc, _sR);
    const dx = _sF.pos.x - _sR.pos.x;
    const dy = _sF.pos.y - _sR.pos.y;
    const dz = _sF.pos.z - _sR.pos.z;
    const dist = Math.hypot(dx, dy, dz);
    const err = dist - L;
    if (Math.abs(err) < 1e-7) break;
    const invD = dist > 1e-9 ? 1 / dist : 1;
    const ux = dx * invD, uy = dy * invD, uz = dz * invD;
    const deriv =
      ux * (_sF.tangent.x + _sR.tangent.x) +
      uy * (_sF.tangent.y + _sR.tangent.y) +
      uz * (_sF.tangent.z + _sR.tangent.z);
    if (Math.abs(deriv) > 0.2) halfArc -= err / deriv;
    else halfArc -= err * 0.5;
  }

  const sFront = sMid + halfArc;
  const sRear = sMid - halfArc;
  sampleRailway(track, sFront, _sF);
  sampleRailway(track, sRear, _sR);
  const chordDist = _sF.pos.distanceTo(_sR.pos);

  const res = out || {};
  res.sFront = sFront;
  res.sRear = sRear;
  res.chordError = Math.abs(chordDist - L);
  return res;
}

const _chordScratch = { sFront: 0, sRear: 0, chordError: 0 };

/**
 * Evaluates a full train consist onto `track` at either `(plan, t)` or a direct motion state object.
 * Implements B4 half-versine curve centering for rigid steam drivers, B5 compressible spring
 * buffers & fixed-length drawbars, B7 world-space track-following steam plumes, and A4 tramway guard.
 */
export function evalTrainConsist(consist, track, planOrState, tOrOpts = 0) {
  const cData = consist?.userData?.consist;
  if (!cData || !Array.isArray(cData.cars) || cData.cars.length === 0) {
    throw new TypeError('evalTrainConsist: expected a consist created by createTrainConsist');
  }
  const trackData = track?.userData?.track || track;
  if (!trackData || !Array.isArray(trackData.samples)) {
    throw new TypeError('evalTrainConsist: expected a track created by createRailwayTrack');
  }

  // A4: Refuse mainline flanged rolling stock on street_grooved_tramway unless explicitly using tram wheel profile
  if (trackData.type === 'street_grooved_tramway' && cData.wheelProfile !== 'tram') {
    const err = new RangeError(
      'TRAMWAY_WHEEL_PROFILE_MISMATCH: mainline flanged train consists cannot run on street_grooved_tramway (pass wheelProfile: "tram" for grooved tramway stock)',
    );
    err.code = 'TRAMWAY_WHEEL_PROFILE_MISMATCH';
    throw err;
  }

  // Enforce consist rated minimum curve radius unless explicitly overridden
  const allowTightCurve = Boolean(cData.allowTightCurve || (tOrOpts && typeof tOrOpts === 'object' && tOrOpts.allowTightCurve));
  const reqMinR = cData.minCurveRadius ?? 0;
  if (!allowTightCurve && reqMinR > 0 && Array.isArray(trackData.samples)) {
    let maxAbsCurv = trackData._cachedMaxAbsCurv;
    if (maxAbsCurv === undefined) {
      maxAbsCurv = 0;
      for (let i = 0; i < trackData.samples.length; i++) {
        const ak = Math.abs(trackData.samples[i].curvature || 0);
        if (ak > maxAbsCurv) maxAbsCurv = ak;
      }
      trackData._cachedMaxAbsCurv = maxAbsCurv;
    }
    const minTrackR = maxAbsCurv > 1e-6 ? 1 / maxAbsCurv : Infinity;
    if (minTrackR < reqMinR - 0.5) {
      const err = new RangeError(
        `CURVE_RADIUS_TOO_TIGHT: track minimum curve radius ${minTrackR.toFixed(1)} m is tighter than consist rated minimum ${reqMinR.toFixed(1)} m`,
      );
      err.code = 'CURVE_RADIUS_TOO_TIGHT';
      err.minTrackRadius = minTrackR;
      err.requiredMinRadius = reqMinR;
      throw err;
    }
  }

  const hasPlan = typeof planOrState?.sample === 'function';
  let state;
  let windOverride = null;
  if (hasPlan) {
    const tVal = typeof tOrOpts === 'number' ? tOrOpts : (tOrOpts?.t ?? 0);
    if (tOrOpts && typeof tOrOpts === 'object' && Array.isArray(tOrOpts.wind)) {
      windOverride = tOrOpts.wind;
    }
    state = planOrState.sample(tVal, _planOut);
  } else {
    state = planOrState || { s: 20, v: 0, a: 0, throttle: 0.5, brake: 0, doorOpen: 0, t: 0 };
  }

  const sLeadFront = state.s;
  const v = state.v ?? 0;
  const throttle = state.throttle ?? 0.6;
  const doorOpen = state.doorOpen ?? 0;
  const t = state.t ?? (typeof tOrOpts === 'number' ? tOrOpts : (tOrOpts?.t ?? 0));
  const wind = windOverride || state.wind || [1.4, 0, -0.5];
  const cars = cData.cars;
  const couplings = cData.couplings;
  const couplerGap = cData.couplerGap ?? 0.08;

  // Reset all telescoping spring buffers to zero compression before recomputing curve contact
  for (let i = 0; i < cars.length; i++) {
    const bufs = cars[i].userData.buffers;
    if (!bufs) continue;
    for (const b of [...(bufs.front || []), ...(bufs.rear || [])]) {
      b.headNode.position.z = b.baseZ;
    }
  }

  let cursorFrontS = sLeadFront;
  let maxChordErr = 0;

  for (let i = 0; i < cars.length; i++) {
    const car = cars[i];
    const info = car.userData.info;
    const bogies = car.userData.bogies;
    const bodyNode = car.userData.bodyNode;
    const api = car.userData.api;

    const len = info.coupledLength;
    const sCenter = cursorFrontS - len * 0.5;
    const leadToCarCenterOffset = sLeadFront - sCenter;
    cursorFrontS = sCenter - len * 0.5 - couplerGap;

    const { frontZ, rearZ, front: frontBogie, rear: rearBogie } = bogies;
    const chord = solveBogieChord(trackData, sCenter, frontZ, rearZ, _chordScratch);
    if (chord.chordError > maxChordErr) maxChordErr = chord.chordError;

    if (rearBogie.rigid) {
      // B4: Authentic 4-6-0 rigid-wheelbase curve centering!
      // Outer drivers sit at +/- halfWB (2.0 m) from middle driver -> versine = halfWB^2 * kappa / 2.
      // Shift the main frame by HALF the versine toward the curve center (+binormal * halfVersine)
      // so middle and outer drivers share the lateral play equally (+/- 13.3 mm at R = 75 m, <= 25 mm!).
      const halfWB = (rearBogie.wheelbase || 4.0) * 0.5;
      const halfVersine = 0.25 * halfWB * halfWB * _sR.curvature;

      _mCar.makeBasis(_sR.binormal, _sR.normal, _sR.tangent);
      car.quaternion.setFromRotationMatrix(_mCar);
      car.position.set(
        _sR.pos.x - _sR.tangent.x * rearZ + _sR.binormal.x * halfVersine,
        _sR.pos.y - _sR.tangent.y * rearZ + _sR.binormal.y * halfVersine,
        _sR.pos.z - _sR.tangent.z * rearZ + _sR.binormal.z * halfVersine,
      );
      _qCarInv.copy(car.quaternion).invert();

      rearBogie.node.position.set(0, 0, rearZ);
      rearBogie.node.quaternion.identity();

      // Leading swing-bolster inside-frame pony bogie tracks exact P_front on the rail centerline
      _vDiff.subVectors(_sF.pos, car.position).applyQuaternion(_qCarInv);
      frontBogie.node.position.copy(_vDiff);
      _mBogie.makeBasis(_sF.binormal, _sF.normal, _sF.tangent);
      _qBogieW.setFromRotationMatrix(_mBogie);
      frontBogie.node.quaternion.copy(_qCarInv).multiply(_qBogieW);

      bodyNode.position.set(0, 0, 0);
      bodyNode.rotation.set(0, 0, 0);

      const driverPhase = sCenter / info.driverRadius;
      api.setWheelPhase(driverPhase);

      // B7: Supply world-space track history & inverse car matrix so smoke follows the real curved track
      // and world-space wind without collapsing under braking or cutting across curves!
      car.updateMatrixWorld(true);
      _mCarInv.copy(car.matrixWorld).invert();
      api.setSteam(t, {
        speed: v,
        throttle,
        wind,
        wheelPhase: driverPhase,
        track: trackData,
        carMatrixWorldInv: _mCarInv,
        sampleCenterS: hasPlan
          ? (tEmit) => planOrState.sample(Math.max(0, tEmit), _steamPlanScratch).s - leadToCarCenterOffset
          : (tEmit) => sCenter - v * (t - tEmit),
      });
    } else {
      _zBody.subVectors(_sF.pos, _sR.pos).normalize();
      _nAvg.addVectors(_sF.normal, _sR.normal).normalize();
      _xBody.crossVectors(_nAvg, _zBody).normalize();
      _yBody.crossVectors(_zBody, _xBody).normalize();

      _mCar.makeBasis(_xBody, _yBody, _zBody);
      car.quaternion.setFromRotationMatrix(_mCar);
      car.position.set(
        _sR.pos.x - _zBody.x * rearZ,
        _sR.pos.y - _zBody.y * rearZ,
        _sR.pos.z - _zBody.z * rearZ,
      );
      _qCarInv.copy(car.quaternion).invert();

      frontBogie.node.position.set(0, 0, frontZ);
      _mBogie.makeBasis(_sF.binormal, _sF.normal, _sF.tangent);
      _qBogieW.setFromRotationMatrix(_mBogie);
      frontBogie.node.quaternion.copy(_qCarInv).multiply(_qBogieW);

      rearBogie.node.position.set(0, 0, rearZ);
      _mBogie.makeBasis(_sR.binormal, _sR.normal, _sR.tangent);
      _qBogieW.setFromRotationMatrix(_mBogie);
      rearBogie.node.quaternion.copy(_qCarInv).multiply(_qBogieW);

      const midCurv = 0.5 * (_sF.curvature + _sR.curvature);
      const midCant = 0.5 * (_sF.cantRad + _sR.cantRad);
      const uncompLat = v * v * midCurv - GRAVITY * Math.sin(midCant);
      const suspRoll = clamp(uncompLat * 0.014, -0.022, 0.022);
      const jointHeave = 0.0022 * Math.sin((2 * Math.PI * sCenter) / 18.0) * clamp(v / 4.0, 0, 1);
      bodyNode.position.set(0, jointHeave, 0);
      bodyNode.rotation.set(0, 0, suspRoll);

      const wheelPhase = sCenter / info.wheelRadius;
      api.setWheelPhase(wheelPhase);
      api.setDoorsOpen(doorOpen);

      const pantos = car.userData.pantographs;
      if (Array.isArray(pantos) && pantos.length > 0 && trackData.electrified) {
        car.updateMatrixWorld(true);
        const be = bodyNode.matrixWorld.elements;
        const bodyUpY = Math.max(0.5, be[5]);
        for (let p = 0; p < pantos.length; p++) {
          const panto = pantos[p];
          sampleRailway(trackData, sCenter + panto.z, _sP);
          if (_sP.wireY !== null) {
            const baseWorldY = be[13] + be[9] * panto.z;
            const exactLocalH = (_sP.wireY - baseWorldY) / bodyUpY;
            panto.setHeight(exactLocalH);
          }
        }
      }
    }

    car.userData._evalS = sCenter;
    car.userData._evalFrontS = chord.sFront;
    car.userData._evalRearS = chord.sRear;
  }

  // Primary-spring axle equalization: lock every individual wheelset tread to the railhead plane
  consist.updateMatrixWorld(true);
  for (let i = 0; i < cars.length; i++) {
    const car = cars[i];
    const bogies = car.userData.bogies;
    const pairs = [
      [bogies.front, car.userData._evalFrontS],
      [bogies.rear, car.userData._evalRearS],
    ];
    for (let p = 0; p < pairs.length; p++) {
      const [bogie, bS] = pairs[p];
      for (let wi = 0; wi < bogie.wheels.length; wi++) {
        const w = bogie.wheels[wi];
        if (w.baseY === undefined) w.baseY = w.radius;
        w.node.position.y = w.baseY;
      }
      bogie.node.updateMatrixWorld(true);
      for (let wi = 0; wi < bogie.wheels.length; wi++) {
        const w = bogie.wheels[wi];
        w.node.getWorldPosition(_vA);
        const sW = refineArcS(trackData, _vA, bS + w.z);
        sampleRailway(trackData, sW, _sP);
        _vDiff.subVectors(_vA, _sP.pos);
        const curNormalH = _vDiff.dot(_sP.normal);
        const corr = w.radius - curNormalH;
        w.node.position.y = w.baseY + clamp(corr, -0.006, 0.006);
      }
    }
  }

  // B5: Compressible spring buffers sharing curve overlap (up to 105 mm per buffer!) + fixed-length drawbars
  consist.updateMatrixWorld(true);
  for (let i = 0; i < cars.length - 1; i++) {
    const carA = cars[i];
    const carB = cars[i + 1];
    const rearBufs = carA.userData.buffers?.rear;
    const frontBufs = carB.userData.buffers?.front;
    if (Array.isArray(rearBufs) && Array.isArray(frontBufs) && rearBufs.length === 2 && frontBufs.length === 2) {
      const eA = carA.userData.bodyNode.matrixWorld.elements;
      _vCoupZ.set(eA[8], eA[9], eA[10]).normalize();
      for (let bi = 0; bi < 2; bi++) {
        const bufA = rearBufs[bi];
        const bufB = frontBufs[bi];
        bufA.faceAnchor.getWorldPosition(_vA);
        bufB.faceAnchor.getWorldPosition(_vB);
        const signedSep = _vDiff.subVectors(_vA, _vB).dot(_vCoupZ);
        if (signedSep < 0) {
          const overlap = -signedSep;
          const halfComp = Math.min(bufA.maxCompression ?? 0.105, overlap * 0.5 + 0.0005);
          // Push rear buffer of carA forward (+Z) and front buffer of carB backward (-Z)
          bufA.headNode.position.z = bufA.baseZ - bufA.dirZ * halfComp;
          bufB.headNode.position.z = bufB.baseZ - bufB.dirZ * halfComp;
        }
      }
    }
  }

  // Span inter-car flexible accordion gangway bellows & fixed-length drawbars between adjacent coupler pins
  consist.updateMatrixWorld(true);
  for (let i = 0; i < couplings.length; i++) {
    const cp = couplings[i];
    cp.frontCar.userData.anchors.couplerRear.getWorldPosition(_vA);
    cp.rearCar.userData.anchors.couplerFront.getWorldPosition(_vB);
    _vDiff.subVectors(_vA, _vB);
    const gapDist = _vDiff.length();
    if (gapDist > 1e-5) _vCoupZ.copy(_vDiff).multiplyScalar(1 / gapDist);
    else _vCoupZ.set(0, 0, 1);
    _vCoupX.crossVectors(_vUp, _vCoupZ);
    if (_vCoupX.lengthSq() < 1e-6) _vCoupX.set(1, 0, 0);
    else _vCoupX.normalize();
    _vCoupY.crossVectors(_vCoupZ, _vCoupX).normalize();
    _mCoup.makeBasis(_vCoupX, _vCoupY, _vCoupZ);
    cp.node.quaternion.setFromRotationMatrix(_mCoup);
    cp.node.position.lerpVectors(_vA, _vB, 0.5);
    if (cp.isGangway) {
      cp.node.position.y -= 1.05;
      cp.node.scale.set(1, 1, Math.max(0.55, gapDist + 0.52));
    } else {
      // B5: Fixed-length drawbar on two pins — NEVER stretch/scale the steel drawbar!
      cp.node.scale.set(1, 1, 1);
    }
  }

  return {
    s: sLeadFront,
    v,
    a: state.a ?? 0,
    throttle,
    doorOpen,
    maxChordErr,
  };
}

// ── Automated Railway Physics Audit Gate (Supports `proveAudit()`) ───────────

const _wPos = new T.Vector3();
const _wPos2 = new T.Vector3();
const _wFwd = new T.Vector3();
const _wEndA = new T.Vector3();
const _wEndB = new T.Vector3();
const _wLatA = new T.Vector3();
const _wLatB = new T.Vector3();
const _auditSample = {
  s: 0,
  pos: new T.Vector3(),
  groundPos: new T.Vector3(),
  tangent: new T.Vector3(),
  normal: new T.Vector3(),
  binormal: new T.Vector3(),
  wirePos: new T.Vector3(),
};

function refineArcS(trackData, pt, sGuess) {
  let s = sGuess;
  for (let k = 0; k < 5; k++) {
    sampleRailway(trackData, s, _auditSample);
    const ds =
      (pt.x - _auditSample.pos.x) * _auditSample.tangent.x +
      (pt.y - _auditSample.pos.y) * _auditSample.tangent.y +
      (pt.z - _auditSample.pos.z) * _auditSample.tangent.z;
    s += ds;
    if (Math.abs(ds) < 1e-6) break;
  }
  return s;
}

function captureConsistSnapshot(consist) {
  consist.updateMatrixWorld(true);
  const vals = [];
  consist.traverse((o) => {
    const e = o.matrixWorld.elements;
    for (let k = 0; k < 16; k++) vals.push(e[k]);
    if (o.isMesh && o.userData?.nxAtmospheric) {
      vals.push(o.material?.uniforms?.uOpacity?.value ?? o.material?.opacity ?? 0);
      vals.push(o.visible ? 1 : 0);
    }
  });
  return vals;
}

const _obbA = { c: new T.Vector3(), u: [new T.Vector3(), new T.Vector3(), new T.Vector3()], e: [0, 0, 0] };
const _obbB = { c: new T.Vector3(), u: [new T.Vector3(), new T.Vector3(), new T.Vector3()], e: [0, 0, 0] };
const _satAxis = new T.Vector3();
const _satD = new T.Vector3();
const _cylInv = new T.Matrix4();
const _cylPt = new T.Vector3();

function extractWorldOBB(mesh, out) {
  const geo = mesh.geometry;
  if (!geo) return false;
  if (!geo.boundingBox) geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const cx = 0.5 * (bb.min.x + bb.max.x);
  const cy = 0.5 * (bb.min.y + bb.max.y);
  const cz = 0.5 * (bb.min.z + bb.max.z);
  const hx = 0.5 * (bb.max.x - bb.min.x);
  const hy = 0.5 * (bb.max.y - bb.min.y);
  const hz = 0.5 * (bb.max.z - bb.min.z);
  const e = mesh.matrixWorld.elements;
  out.c.set(cx, cy, cz).applyMatrix4(mesh.matrixWorld);
  const sx = Math.hypot(e[0], e[1], e[2]) || 1;
  const sy = Math.hypot(e[4], e[5], e[6]) || 1;
  const sz = Math.hypot(e[8], e[9], e[10]) || 1;
  out.u[0].set(e[0] / sx, e[1] / sx, e[2] / sx);
  out.u[1].set(e[4] / sy, e[5] / sy, e[6] / sy);
  out.u[2].set(e[8] / sz, e[9] / sz, e[10] / sz);
  out.e[0] = hx * sx;
  out.e[1] = hy * sy;
  out.e[2] = hz * sz;
  return true;
}

function obbProjectRadius(obb, axis) {
  return (
    Math.abs(axis.dot(obb.u[0])) * obb.e[0] +
    Math.abs(axis.dot(obb.u[1])) * obb.e[1] +
    Math.abs(axis.dot(obb.u[2])) * obb.e[2]
  );
}

/**
 * Exact 15-axis Separating Axis Theorem (SAT) OBB penetration depth in meters (0 if separated),
 * with exact radial refinement when an obstacle or moving part is a CylinderGeometry.
 */
function meshPairOverlapM(meshA, meshB) {
  if (!extractWorldOBB(meshA, _obbA) || !extractWorldOBB(meshB, _obbB)) return 0;
  _satD.subVectors(_obbB.c, _obbA.c);

  let minOverlap = Infinity;
  const testAxis = (axis) => {
    const lenSq = axis.lengthSq();
    if (lenSq < 1e-10) return true;
    const invLen = 1 / Math.sqrt(lenSq);
    const ax = axis.x * invLen;
    const ay = axis.y * invLen;
    const az = axis.z * invLen;
    const dist = Math.abs(_satD.x * ax + _satD.y * ay + _satD.z * az);
    const rA =
      Math.abs(_obbA.u[0].x * ax + _obbA.u[0].y * ay + _obbA.u[0].z * az) * _obbA.e[0] +
      Math.abs(_obbA.u[1].x * ax + _obbA.u[1].y * ay + _obbA.u[1].z * az) * _obbA.e[1] +
      Math.abs(_obbA.u[2].x * ax + _obbA.u[2].y * ay + _obbA.u[2].z * az) * _obbA.e[2];
    const rB =
      Math.abs(_obbB.u[0].x * ax + _obbB.u[0].y * ay + _obbB.u[0].z * az) * _obbB.e[0] +
      Math.abs(_obbB.u[1].x * ax + _obbB.u[1].y * ay + _obbB.u[1].z * az) * _obbB.e[1] +
      Math.abs(_obbB.u[2].x * ax + _obbB.u[2].y * ay + _obbB.u[2].z * az) * _obbB.e[2];
    const ov = rA + rB - dist;
    if (ov <= 0) return false;
    if (ov < minOverlap) minOverlap = ov;
    return true;
  };

  for (let i = 0; i < 3; i++) if (!testAxis(_obbA.u[i])) return 0;
  for (let j = 0; j < 3; j++) if (!testAxis(_obbB.u[j])) return 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      _satAxis.crossVectors(_obbA.u[i], _obbB.u[j]);
      if (!testAxis(_satAxis)) return 0;
    }
  }
  if (!Number.isFinite(minOverlap) || minOverlap <= 0) return 0;

  // Exact vertex-in-cylinder refinement when an obstacle is a CylinderGeometry
  // (eliminates rotated-wheel square-AABB corner artifacts while catching true millimeter overlaps!)
  const refineAgainstCylinder = (otherMesh, cylMesh) => {
    const geo = cylMesh.geometry;
    if (geo?.type !== 'CylinderGeometry') return minOverlap;
    const bb = geo.boundingBox;
    const cylR = 0.5 * (bb.max.x - bb.min.x);
    const cylHalfH = 0.5 * (bb.max.y - bb.min.y);
    _cylInv.copy(cylMesh.matrixWorld).invert();
    const posAttr = otherMesh.geometry?.attributes?.position;
    let bestPen = 0;
    if (posAttr && posAttr.count > 0) {
      for (let i = 0; i < posAttr.count; i++) {
        _cylPt.fromBufferAttribute(posAttr, i).applyMatrix4(otherMesh.matrixWorld).applyMatrix4(_cylInv);
        const axialPen = cylHalfH - Math.abs(_cylPt.y);
        const radialPen = cylR - Math.hypot(_cylPt.x, _cylPt.z);
        if (axialPen > 0 && radialPen > 0) {
          const p = Math.min(axialPen, radialPen);
          if (p > bestPen) bestPen = p;
        }
      }
      return bestPen;
    }
    return minOverlap;
  };

  if (meshB.geometry?.type === 'CylinderGeometry' && meshA.geometry?.type !== 'CylinderGeometry') {
    minOverlap = Math.min(minOverlap, refineAgainstCylinder(meshA, meshB));
  } else if (meshA.geometry?.type === 'CylinderGeometry' && meshB.geometry?.type !== 'CylinderGeometry') {
    minOverlap = Math.min(minOverlap, refineAgainstCylinder(meshB, meshA));
  } else if (meshA.geometry?.type === 'CylinderGeometry' && meshB.geometry?.type === 'CylinderGeometry') {
    minOverlap = Math.min(minOverlap, Math.max(refineAgainstCylinder(meshA, meshB), refineAgainstCylinder(meshB, meshA)));
  }

  return Math.max(0, minOverlap);
}

function collectMeshes(root, out = []) {
  root.traverse((o) => {
    if (o.isMesh && o.geometry && !o.userData?.nxAtmospheric) out.push(o);
  });
  return out;
}

/**
 * Strict automated railway physics & mechanism auditor (B12, compatible with `proveAudit()`).
 */
export function auditRailPhysics(consist, track, plan, opts = {}) {
  const L = { ...RAIL_PHYSICS_LIMITS, ...opts };
  const cData = consist?.userData?.consist;
  const trackData = track?.userData?.track || track;
  const violations = [];
  const counts = {};
  const add = (code, data) => {
    violations.push({ code, severity: 'hard', ...data });
    counts[code] = (counts[code] || 0) + 1;
  };

  const sampleCount = opts.samples ?? 16;
  const times = [];
  for (let i = 0; i < sampleCount; i++) {
    times.push((i / Math.max(1, sampleCount - 1)) * plan.duration);
  }

  let maxWheelContactErr = 0;
  let maxWheelLateralErr = 0;
  let maxBogieYawDeg = 0;
  let minCarEndGap = Infinity;
  let maxBufferOverlap = 0;
  let maxRodPinErr = 0;
  let maxRodLengthDrift = 0;
  let maxRodBodyOverlap = 0;
  let maxBogieBodyOverlap = 0;
  let maxPantoErr = 0;
  let maxChordErr = 0;
  let maxStopDecel = 0;
  let maxStopJump = 0;
  let loosePartCount = 0;

  let wheelChecks = 0;
  let lateralChecks = 0;
  let bogieChecks = 0;
  let gapChecks = 0;
  let bufferChecks = 0;
  let rodChecks = 0;
  let rodLenChecks = 0;
  let rodBodyChecks = 0;
  let bogieBodyChecks = 0;
  let pantoChecks = 0;
  let stopChecks = 0;
  let looseChecks = 0;

  // 0. Check longitudinal plan continuity: max braking deceleration & step position jump
  if (typeof plan?.sample === 'function' && Number.isFinite(plan.duration) && Number.isFinite(plan.dt)) {
    const planDt = plan.dt;
    const nSteps = Math.max(2, Math.floor(plan.duration / planDt));
    const stPrev = {};
    const stCurr = {};
    plan.sample(0, stPrev);
    for (let k = 1; k <= nSteps; k++) {
      plan.sample(k * planDt, stCurr);
      const dv = stCurr.v - stPrev.v;
      const effDecel = -dv / planDt;
      const expectedDs = 0.5 * (stPrev.v + stCurr.v) * planDt;
      const jump = Math.abs((stCurr.s - stPrev.s) - expectedDs);
      stopChecks++;
      if (effDecel > maxStopDecel) maxStopDecel = effDecel;
      if (jump > maxStopJump) maxStopJump = jump;
      if (effDecel > L.stopMaxDecelMs2) {
        add(RAIL_PHYSICS_VIOLATIONS.stopJerk, {
          t: stCurr.t,
          subcode: 'DECEL_SPIKE',
          measured: effDecel,
          required: L.stopMaxDecelMs2,
          message: `Braking deceleration spike ${effDecel.toFixed(2)} m/s^2 at t=${stCurr.t.toFixed(2)}s exceeds ${L.stopMaxDecelMs2} m/s^2`,
        });
      }
      if (jump > L.stopMaxJumpM) {
        add(RAIL_PHYSICS_VIOLATIONS.stopJerk, {
          t: stCurr.t,
          subcode: 'POSITION_JUMP',
          measured: jump,
          required: L.stopMaxJumpM,
          message: `Longitudinal position jump ${(jump * 1000).toFixed(2)} mm at t=${stCurr.t.toFixed(2)}s exceeds ${(L.stopMaxJumpM * 1000).toFixed(2)} mm`,
        });
      }
      stPrev.t = stCurr.t;
      stPrev.s = stCurr.s;
      stPrev.v = stCurr.v;
      stPrev.a = stCurr.a;
    }
  }

  const cars = cData.cars;
  const forwardSnaps = new Map();

  // 0B. Run auditLooseParts on each car (B10 + B12)
  if (opts.checkLooseParts !== false) {
    evalTrainConsist(consist, trackData, plan, 0);
    for (let ci = 0; ci < cars.length; ci++) {
      const car = cars[ci];
      const lp = auditLooseParts(car);
      looseChecks += lp.checked?.pieces || 1;
      if (!lp.ok) {
        loosePartCount += lp.violations.length;
        for (const v of lp.violations) {
          add(RAIL_PHYSICS_VIOLATIONS.loosePart, {
            car: car.name,
            part: v.id || v.part,
            measured: v.gap ?? v.measured,
            required: 0.0015,
            message: `${car.name}: ${v.message}`,
          });
        }
      }
    }
  }

  // 1. Forward pass: bogie chord, yaw, wheel vertical + lateral contact, pantograph, inter-car gap & buffer overlap
  for (let ti = 0; ti < times.length; ti++) {
    const t = times[ti];
    const evalRes = evalTrainConsist(consist, trackData, plan, t);
    if (evalRes.maxChordErr > maxChordErr) maxChordErr = evalRes.maxChordErr;
    if (evalRes.maxChordErr > L.bogieChordM) {
      add(RAIL_PHYSICS_VIOLATIONS.bogieChord, {
        t,
        measured: evalRes.maxChordErr,
        required: L.bogieChordM,
        message: `Bogie chord error ${(evalRes.maxChordErr * 1000).toFixed(3)} mm exceeds ${(L.bogieChordM * 1000).toFixed(2)} mm`,
      });
    }

    consist.updateMatrixWorld(true);
    if (ti === 0 || ti === Math.floor(times.length / 2) || ti === times.length - 1) {
      forwardSnaps.set(t, captureConsistSnapshot(consist));
    }

    for (let ci = 0; ci < cars.length; ci++) {
      const car = cars[ci];
      const bogies = car.userData.bogies;

      const bogieList = [
        { b: bogies.front, sGuess: car.userData._evalFrontS, label: 'front' },
        { b: bogies.rear, sGuess: car.userData._evalRearS, label: 'rear' },
      ];

      for (const { b, sGuess, label } of bogieList) {
        b.node.getWorldPosition(_wPos);
        const sExact = refineArcS(trackData, _wPos, sGuess);
        sampleRailway(trackData, sExact, _auditSample);

        const me = b.node.matrixWorld.elements;
        _wFwd.set(me[8], me[9], me[10]).normalize();
        const dot = clamp(_wFwd.dot(_auditSample.tangent), -1, 1);
        const yawErrDeg = Math.acos(dot) / DEG;
        bogieChecks++;
        if (yawErrDeg > maxBogieYawDeg) maxBogieYawDeg = yawErrDeg;
        if (yawErrDeg > L.bogieYawDeg) {
          add(RAIL_PHYSICS_VIOLATIONS.bogieYaw, {
            t,
            car: car.name,
            bogie: label,
            measured: yawErrDeg,
            required: L.bogieYawDeg,
            message: `${car.name} ${label} bogie yaw error ${yawErrDeg.toFixed(3)} deg exceeds ${L.bogieYawDeg} deg`,
          });
        }

        for (let wi = 0; wi < b.wheels.length; wi++) {
          const w = b.wheels[wi];
          w.node.getWorldPosition(_wPos);
          const sW = refineArcS(trackData, _wPos, sExact + w.z);
          sampleRailway(trackData, sW, _auditSample);
          _vDiff.subVectors(_wPos, _auditSample.pos);
          const normalHeight = _vDiff.dot(_auditSample.normal);
          const contactErr = Math.abs(normalHeight - w.radius);
          wheelChecks++;
          if (contactErr > maxWheelContactErr) maxWheelContactErr = contactErr;
          if (contactErr > L.wheelContactM) {
            add(RAIL_PHYSICS_VIOLATIONS.wheelContact, {
              t,
              car: car.name,
              wheel: w.node.name,
              measured: contactErr,
              required: L.wheelContactM,
              message: `${car.name} wheel ${w.node.name} railhead contact error ${(contactErr * 1000).toFixed(3)} mm exceeds ${(L.wheelContactM * 1000).toFixed(2)} mm`,
            });
          }

          // True wheel-rail contact point (bottom of tread at y = 0 in bogie frame) for lateral flange gauge check
          _wLatB.set(me[4], me[5], me[6]).normalize(); // bogie +Y (normal)
          _wPos2.copy(_wPos).addScaledVector(_wLatB, -w.radius);
          _vDiff.subVectors(_wPos2, _auditSample.pos);
          const lateralOffset = Math.abs(_vDiff.dot(_auditSample.binormal));
          lateralChecks++;
          if (lateralOffset > maxWheelLateralErr) maxWheelLateralErr = lateralOffset;
          if (lateralOffset > L.wheelLateralM) {
            add(RAIL_PHYSICS_VIOLATIONS.wheelLateral, {
              t,
              car: car.name,
              wheel: w.node.name,
              measured: lateralOffset,
              required: L.wheelLateralM,
              message: `${car.name} wheel ${w.node.name} lateral flange offset ${(lateralOffset * 1000).toFixed(2)} mm exceeds ${(L.wheelLateralM * 1000).toFixed(1)} mm`,
            });
          }
        }
      }

      // Curve clearance: steam locomotive leading pony bogie vs steam cylinders & cylinder saddle
      const obstacles = car.userData.steamBodyObstacles;
      if (Array.isArray(obstacles) && obstacles.length > 0 && bogies.front?.node) {
        const cylObs = obstacles.filter((o) => o.category === 'cylinder');
        const bogieMeshes = collectMeshes(bogies.front.node);
        for (let bi = 0; bi < bogieMeshes.length; bi++) {
          for (let oi = 0; oi < cylObs.length; oi++) {
            const ov = meshPairOverlapM(bogieMeshes[bi], cylObs[oi].mesh);
            bogieBodyChecks++;
            if (ov > maxBogieBodyOverlap) maxBogieBodyOverlap = ov;
            if (ov > L.bogieBodyOverlapMaxM) {
              add(RAIL_PHYSICS_VIOLATIONS.bogieBodyOverlap, {
                t,
                car: car.name,
                obstacle: cylObs[oi].label,
                measured: ov,
                required: L.bogieBodyOverlapMaxM,
                message: `${car.name} pony bogie overlaps ${cylObs[oi].label} by ${(ov * 1000).toFixed(2)} mm at t=${t.toFixed(2)}s`,
              });
            }
          }
        }
      }

      const pantos = car.userData.pantographs;
      if (trackData.electrified && Array.isArray(pantos) && pantos.length > 0) {
        for (let pi = 0; pi < pantos.length; pi++) {
          const panto = pantos[pi];
          panto.tipAnchor.getWorldPosition(_wPos);
          const sP = refineArcS(trackData, _wPos, car.userData._evalS + panto.z);
          sampleRailway(trackData, sP, _auditSample);
          if (_auditSample.wireY !== null) {
            const wireErr = Math.abs(_wPos.y - _auditSample.wireY);
            pantoChecks++;
            if (wireErr > maxPantoErr) maxPantoErr = wireErr;
            if (wireErr > L.pantographWireM) {
              add(RAIL_PHYSICS_VIOLATIONS.pantographContact, {
                t,
                car: car.name,
                measured: wireErr,
                required: L.pantographWireM,
                message: `${car.name} pantograph-to-wire vertical error ${(wireErr * 1000).toFixed(3)} mm exceeds ${(L.pantographWireM * 1000).toFixed(2)} mm`,
              });
            }
          }
        }
      }
    }

    for (let ci = 0; ci < cars.length - 1; ci++) {
      const carA = cars[ci];
      const carB = cars[ci + 1];
      const lenA = carA.userData.info.bodyLength;
      const lenB = carB.userData.info.bodyLength;
      const halfW = 1.48;
      const mA = carA.userData.bodyNode.matrixWorld;
      const mB = carB.userData.bodyNode.matrixWorld;
      let pairMinGap = Infinity;
      for (const side of [-1, 1]) {
        _wEndA.set(side * halfW, 1.5, -lenA * 0.5).applyMatrix4(mA);
        _wEndB.set(side * halfW, 1.5, +lenB * 0.5).applyMatrix4(mB);
        const eA = mA.elements;
        _wLatA.set(eA[8], eA[9], eA[10]).normalize();
        const signedGap = _vDiff.subVectors(_wEndA, _wEndB).dot(_wLatA);
        if (signedGap < pairMinGap) pairMinGap = signedGap;
      }
      gapChecks++;
      if (pairMinGap < minCarEndGap) minCarEndGap = pairMinGap;
      if (pairMinGap < L.carGapMinM) {
        add(RAIL_PHYSICS_VIOLATIONS.interpenetration, {
          t,
          cars: [carA.name, carB.name],
          measured: pairMinGap,
          required: L.carGapMinM,
          message: `Inter-car body corner interpenetration (${(pairMinGap * 1000).toFixed(2)} mm) between ${carA.name} and ${carB.name}`,
        });
      }

      const rearBufs = carA.userData.buffers?.rear;
      const frontBufs = carB.userData.buffers?.front;
      if (Array.isArray(rearBufs) && Array.isArray(frontBufs) && rearBufs.length === 2 && frontBufs.length === 2) {
        const eA = mA.elements;
        _wLatA.set(eA[8], eA[9], eA[10]).normalize();
        for (let bi = 0; bi < 2; bi++) {
          rearBufs[bi].faceAnchor.getWorldPosition(_wEndA);
          frontBufs[bi].faceAnchor.getWorldPosition(_wEndB);
          const signedSep = _vDiff.subVectors(_wEndA, _wEndB).dot(_wLatA);
          const overlap = Math.max(0, -signedSep);
          bufferChecks++;
          if (overlap > maxBufferOverlap) maxBufferOverlap = overlap;
          if (overlap > L.bufferOverlapMaxM) {
            add(RAIL_PHYSICS_VIOLATIONS.bufferOverlap, {
              t,
              cars: [carA.name, carB.name],
              buffer: bi,
              measured: overlap,
              required: L.bufferOverlapMaxM,
              message: `Buffer head overlap ${(overlap * 1000).toFixed(2)} mm between ${carA.name} and ${carB.name}`,
            });
          }
        }
      }
    }
  }

  // 2. Full 360-degree steam linkage pin-closure, fixed rod-length & 72-angle rod-vs-body clearance sweep
  for (let ci = 0; ci < cars.length; ci++) {
    const car = cars[ci];
    const linkages = car.userData.steamLinkages;
    if (!Array.isArray(linkages) || linkages.length === 0) continue;
    const savedPhase = (car.userData._evalS || 0) / car.userData.info.driverRadius;
    const obstacles = car.userData.steamBodyObstacles || [];
    const steps360 = opts.rodAngleSteps ?? 72;
    const baselineRodLengths = new Map();
    const rodMeshCache = new Map();
    for (let k = 0; k < steps360; k++) {
      const phase = (k / steps360) * Math.PI * 2;
      car.userData.api.setWheelPhase(phase);
      car.updateMatrixWorld(true);
      for (let li = 0; li < linkages.length; li++) {
        const lk = linkages[li];
        lk.wheelCrankPin.getWorldPosition(_wPos);
        lk.couplingMainPin.getWorldPosition(_wPos2);
        const errCoupling = _wPos.distanceTo(_wPos2);

        lk.connRearPin.getWorldPosition(_wEndA);
        const eC = car.matrixWorld.elements;
        _wLatA.set(eC[4], eC[5], eC[6]).normalize();
        _wLatB.set(eC[8], eC[9], eC[10]).normalize();
        _vDiff.subVectors(_wEndA, _wPos);
        const errConnRear = Math.hypot(_vDiff.dot(_wLatA), _vDiff.dot(_wLatB));

        lk.connFrontPin.getWorldPosition(_wEndA);
        lk.crossheadPin.getWorldPosition(_wEndB);
        const errCrosshead = _wEndA.distanceTo(_wEndB);

        let errWalschaerts = 0;
        if (Array.isArray(lk.pinPairs)) {
          for (const [pA, pB] of lk.pinPairs) {
            pA.getWorldPosition(_wEndA);
            pB.getWorldPosition(_wEndB);
            const d = _wEndA.distanceTo(_wEndB);
            if (d > errWalschaerts) errWalschaerts = d;
          }
        }

        const worst = Math.max(errCoupling, errConnRear, errCrosshead, errWalschaerts);
        rodChecks++;
        if (worst > maxRodPinErr) maxRodPinErr = worst;
        if (worst > L.rodPinClosureM) {
          add(RAIL_PHYSICS_VIOLATIONS.rodClosure, {
            car: car.name,
            side: lk.tag,
            phaseDeg: (phase / DEG).toFixed(1),
            measured: worst,
            required: L.rodPinClosureM,
            message: `${car.name} (${lk.tag}) rod pin closure error ${(worst * 1000).toFixed(3)} mm at ${(phase / DEG).toFixed(1)} deg exceeds ${(L.rodPinClosureM * 1000).toFixed(2)} mm`,
          });
        }

        const rodNodes = [
          ['eccRod', lk.eccRod],
          ['radiusRod', lk.radiusRod],
          ['connRod', lk.connRod],
          ['couplingRod', lk.couplingRod],
          ...(lk.returnCrank ? [['returnCrank', lk.returnCrank]] : []),
          ...(lk.expLink ? [['expLink', lk.expLink]] : []),
          ...(lk.combLever ? [['combLever', lk.combLever]] : []),
          ...(lk.unionLink ? [['unionLink', lk.unionLink]] : []),
        ];
        for (const [rName, node] of rodNodes) {
          if (!node) continue;
          const key = `${ci}:${lk.tag}:${rName}`;
          const scaleLen = Math.hypot(node.scale.x, node.scale.y, node.scale.z);
          if (!baselineRodLengths.has(key)) {
            baselineRodLengths.set(key, scaleLen);
          } else {
            const drift = Math.abs(scaleLen - baselineRodLengths.get(key));
            rodLenChecks++;
            if (drift > maxRodLengthDrift) maxRodLengthDrift = drift;
            if (drift > L.rodLengthDriftM) {
              add(RAIL_PHYSICS_VIOLATIONS.rodLength, {
                car: car.name,
                side: lk.tag,
                rod: rName,
                phaseDeg: (phase / DEG).toFixed(1),
                measured: drift,
                required: L.rodLengthDriftM,
                message: `${car.name} (${lk.tag}) ${rName} stretched by ${(drift * 1000).toFixed(2)} mm at ${(phase / DEG).toFixed(1)} deg`,
              });
            }
          }

          // Strict 72-angle SAT rod-vs-body clearance check against cylinders, gussets, brackets & frame!
          if (obstacles.length > 0) {
            let rMeshes = rodMeshCache.get(key);
            if (!rMeshes) {
              rMeshes = collectMeshes(node);
              rodMeshCache.set(key, rMeshes);
            }
            for (let mi = 0; mi < rMeshes.length; mi++) {
              for (let oi = 0; oi < obstacles.length; oi++) {
                const ov = meshPairOverlapM(rMeshes[mi], obstacles[oi].mesh);
                rodBodyChecks++;
                if (ov > maxRodBodyOverlap) maxRodBodyOverlap = ov;
                if (ov > L.rodBodyOverlapMaxM) {
                  add(RAIL_PHYSICS_VIOLATIONS.rodBodyOverlap, {
                    car: car.name,
                    side: lk.tag,
                    rod: rName,
                    obstacle: obstacles[oi].label,
                    phaseDeg: (phase / DEG).toFixed(1),
                    measured: ov,
                    required: L.rodBodyOverlapMaxM,
                    message: `${car.name} (${lk.tag}) ${rName} overlaps ${obstacles[oi].label} by ${(ov * 1000).toFixed(2)} mm at ${(phase / DEG).toFixed(1)} deg`,
                  });
                }
              }
            }
          }
        }
      }
    }
    car.userData.api.setWheelPhase(savedPhase);
  }

  // 3. 3-Order Bit-Exact Seek Parity Check (Forward vs Reverse vs Shuffled)
  const keyTimes = Array.from(forwardSnaps.keys());
  let seekChecks = 0;
  let seekDiffs = 0;
  const orders = [
    ['reverse', keyTimes.slice().reverse()],
    ['shuffled', keyTimes.length >= 3 ? [keyTimes[1], keyTimes[2], keyTimes[0]] : keyTimes.slice().reverse()],
  ];
  for (const [orderName, seq] of orders) {
    for (const t of seq) {
      evalTrainConsist(consist, trackData, plan, t);
      const snap = captureConsistSnapshot(consist);
      const ref = forwardSnaps.get(t);
      seekChecks++;
      if (snap.length !== ref.length) {
        seekDiffs++;
        add(RAIL_PHYSICS_VIOLATIONS.seekParity, {
          order: orderName,
          t,
          measured: snap.length,
          required: ref.length,
          message: `Seek parity (${orderName}) snapshot length mismatch at t=${t}`,
        });
      } else {
        for (let k = 0; k < ref.length; k++) {
          if (!Object.is(snap[k], ref[k])) {
            seekDiffs++;
            add(RAIL_PHYSICS_VIOLATIONS.seekParity, {
              order: orderName,
              t,
              index: k,
              measured: snap[k],
              required: ref[k],
              message: `Seek parity (${orderName}) float mismatch at t=${t}, slot ${k}: ${snap[k]} !== ${ref[k]}`,
            });
            break;
          }
        }
      }
    }
  }

  const checkedCounts = {
    wheels: wheelChecks,
    lateral: lateralChecks,
    bogies: bogieChecks,
    gaps: gapChecks,
    seeks: seekChecks,
    ...(stopChecks > 0 ? { stopProfile: stopChecks } : {}),
    ...(looseChecks > 0 ? { looseParts: looseChecks } : {}),
    ...(bufferChecks > 0 ? { buffers: bufferChecks } : {}),
    ...(rodChecks > 0 ? { rods: rodChecks } : {}),
    ...(rodLenChecks > 0 ? { rodLengths: rodLenChecks } : {}),
    ...(rodBodyChecks > 0 ? { rodBodyClearance: rodBodyChecks } : {}),
    ...(bogieBodyChecks > 0 ? { bogieBodyClearance: bogieBodyChecks } : {}),
    ...(pantoChecks > 0 ? { pantographs: pantoChecks } : {}),
  };

  return withChecked(
    {
      ok: violations.length === 0,
      violations,
      counts,
      metrics: {
        maxWheelContactMm: Number((maxWheelContactErr * 1000).toFixed(4)),
        maxWheelLateralMm: Number((maxWheelLateralErr * 1000).toFixed(3)),
        maxBogieYawDeg: Number(maxBogieYawDeg.toFixed(4)),
        minCarEndGapMm: Number((minCarEndGap * 1000).toFixed(2)),
        maxBufferOverlapMm: Number((maxBufferOverlap * 1000).toFixed(3)),
        maxRodPinClosureMm: Number((maxRodPinErr * 1000).toFixed(4)),
        maxRodLengthDriftMm: Number((maxRodLengthDrift * 1000).toFixed(4)),
        maxRodBodyOverlapMm: Number((maxRodBodyOverlap * 1000).toFixed(4)),
        maxBogieBodyOverlapMm: Number((maxBogieBodyOverlap * 1000).toFixed(4)),
        maxPantographWireMm: Number((maxPantoErr * 1000).toFixed(4)),
        maxBogieChordMm: Number((maxChordErr * 1000).toFixed(4)),
        maxStopDecelMs2: Number(maxStopDecel.toFixed(3)),
        maxStopJumpMm: Number((maxStopJump * 1000).toFixed(3)),
        loosePartCount,
        seekParityDiffs: seekDiffs,
      },
    },
    checkedCounts,
    { name: 'auditRailPhysics' },
  );
}
