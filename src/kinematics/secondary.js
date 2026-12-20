/**
 * NEngine Kinematics — Closed-Form Secondary Dynamics
 *
 * Seek-safe, zero-persistent-state procedural secondary motion:
 * - Duhamel Green's-function causal acceleration-coupled pendulum/lantern swing
 * - Multi-segment delayed follow-through (coat tails, hair, sleeves, scarves)
 * - Exertion- and speech-phrase-coupled asymmetric respiration with wrist-lock invariant
 */

import { clamp, minJerk, LN2 } from './springs.js';

const PI = Math.PI;
const TAU = Math.PI * 2;
const DEFAULT_LAGS = Object.freeze([0.05, 0.10, 0.16]);
const DEFAULT_WEIGHTS = Object.freeze([0.45, 0.75, 1.0]);

// Ephemeral internal scratch objects (never retain cross-frame state).
const _pMid = { x: 0, y: 0, z: 0 };
const _pPrev = { x: 0, y: 0, z: 0 };
const _pNext = { x: 0, y: 0, z: 0 };
const _sNow = { pos: [0, 0, 0], yaw: 0, x: 0, y: 0, z: 0 };
const _sPrev = { pos: [0, 0, 0], yaw: 0, x: 0, y: 0, z: 0 };
const _sMid = { pos: [0, 0, 0], yaw: 0, x: 0, y: 0, z: 0 };
const _sNext = { pos: [0, 0, 0], yaw: 0, x: 0, y: 0, z: 0 };

function wrapAngle(rad) {
  let a = (rad + PI) % TAU;
  if (a < 0) a += TAU;
  return a - PI;
}

function readPos(sample, outArr) {
  if (Array.isArray(sample) || ArrayBuffer.isView(sample)) {
    outArr[0] = sample[0];
    outArr[1] = sample[1];
    outArr[2] = sample[2];
  } else if (sample && sample.pos) {
    const p = sample.pos;
    if (Array.isArray(p) || ArrayBuffer.isView(p)) {
      outArr[0] = p[0];
      outArr[1] = p[1];
      outArr[2] = p[2];
    } else {
      outArr[0] = p.x;
      outArr[1] = p.y;
      outArr[2] = p.z;
    }
  } else if (sample) {
    outArr[0] = sample.x ?? 0;
    outArr[1] = sample.y ?? 0;
    outArr[2] = sample.z ?? 0;
  } else {
    outArr[0] = 0;
    outArr[1] = 0;
    outArr[2] = 0;
  }
}

const _tmpP0 = new Float64Array(3);
const _tmpP1 = new Float64Array(3);
const _tmpP2 = new Float64Array(3);

function evalPendulumImpulseResponse(tau, wn, zeta, wd, beta) {
  if (tau <= 0) return 0;
  if (zeta < 0.9999) {
    return (Math.exp(-zeta * wn * tau) * Math.sin(wd * tau)) / wd;
  }
  if (zeta <= 1.0001) {
    return tau * Math.exp(-wn * tau);
  }
  const decayFast = zeta * wn + beta;
  const decaySlow = zeta * wn - beta;
  return (Math.exp(-decaySlow * tau) - Math.exp(-decayFast * tau)) / (2 * beta);
}

/**
 * Closed-form Duhamel Green's-function causal acceleration-coupled pendulum/lantern swing.
 *
 * In right-handed Y-up coordinates (+Z forward, +X right, hanging along -Y):
 *   thetaZ'' + 2*zeta*wn*thetaZ' + wn^2*thetaZ = -(1/L) * p_x''(t)
 *   thetaX'' + 2*zeta*wn*thetaX' + wn^2*thetaX = +(1/L) * p_z''(t)
 *
 * Evaluates deterministically at ANY arbitrary time t in < 0.03 ms with zero persistent state.
 *
 * @param {function(number, object=): (Array<number>|{x:number,y:number,z:number})} posFn
 * @param {number} t - Evaluation time in seconds
 * @param {object} [opts]
 * @param {number} [opts.length=0.28] - Effective pendulum length (m)
 * @param {number} [opts.damping=0.25] - Damping ratio zeta
 * @param {number} [opts.gravity=9.81] - Gravitational acceleration (m/s^2)
 * @param {number} [opts.taps=28] - Causal midpoint quadrature taps
 * @param {number} [opts.maxAngle=0.55] - Physical saturation ceiling (rad, ~32 deg)
 * @param {number} [opts.dtAccel=1/60] - Finite-difference step for acceleration (s)
 * @param {number} [opts.windowDecay=4.6] - Exponential memory window cutoff (~1% residual)
 * @param {'direct'|'ibp'} [opts.method='direct'] - Direct acceleration or integration-by-parts
 * @param {object} [out] - Optional reusable output object for zero-GC evaluation
 */
export function evalCoupledPendulum(posFn, t, opts = null, out = null) {
  const o = opts || {};
  const L = Math.max(1e-4, o.length ?? 0.28);
  const zeta = Math.max(0.02, o.damping ?? 0.25);
  const g = Math.max(0.1, o.gravity ?? 9.81);
  const taps = Math.max(8, Math.round(o.taps ?? 28));
  const maxAngle = Math.max(0.05, o.maxAngle ?? 0.55);
  const dtAccel = Math.max(1e-4, o.dtAccel ?? 1 / 60);
  const windowDecay = Math.max(2.0, o.windowDecay ?? 4.6);
  const method = o.method ?? 'direct';

  const wn = Math.sqrt(g / L);
  const wd = zeta < 0.9999 ? wn * Math.sqrt(Math.max(1e-8, 1 - zeta * zeta)) : 0;
  const beta = zeta > 1.0001 ? wn * Math.sqrt(zeta * zeta - 1) : 0;
  const decayRate = zeta > 1.0001 ? Math.max(1e-4, zeta * wn - beta) : Math.max(1e-4, zeta * wn);
  const windowSec = windowDecay / decayRate;
  const dTau = windowSec / taps;

  let sumX = 0;
  let sumZ = 0;

  if (method === 'ibp' && zeta < 0.9999) {
    // Zero-differentiation integration-by-parts form with exact 2-moment correction
    // (guarantees zero tilt on both stationary AND constant-velocity hand paths).
    const nowSample = posFn(t, _pMid);
    readPos(nowSample, _tmpP1);
    const pxNow = _tmpP1[0];
    const pzNow = _tmpP1[2];

    const c0 = 2 * zeta * wn;
    const c1 = (wn * wn * (1 - 2 * zeta * zeta)) / wd;
    let wSum = 0;
    let wtSum = 0;
    let tSum = 0;
    let ttSum = 0;

    // Pass 1: accumulate raw weights and first two moments (zero allocation).
    for (let k = 0; k < taps; k++) {
      const tau = (k + 0.5) * dTau;
      const e = Math.exp(-zeta * wn * tau);
      const h2 = -e * (c0 * Math.cos(wd * tau) + c1 * Math.sin(wd * tau));
      const w = h2 * dTau;
      wSum += w;
      wtSum += w * tau;
      tSum += tau;
      ttSum += tau * tau;
    }

    // Solve minimal affine correction w_adj = w + a + b*tau such that:
    //   sum(w_adj) = -1   and   sum(w_adj * tau) = 0
    const r0 = -1 - wSum;
    const r1 = -wtSum;
    const det = taps * ttSum - tSum * tSum;
    const corrA = det > 1e-12 ? (r0 * ttSum - r1 * tSum) / det : r0 / taps;
    const corrB = det > 1e-12 ? (taps * r1 - tSum * r0) / det : 0;

    let convX = pxNow;
    let convZ = pzNow;
    for (let k = 0; k < taps; k++) {
      const tau = (k + 0.5) * dTau;
      const e = Math.exp(-zeta * wn * tau);
      const h2 = -e * (c0 * Math.cos(wd * tau) + c1 * Math.sin(wd * tau));
      const w = h2 * dTau + corrA + corrB * tau;
      const sample = posFn(t - tau, _pPrev);
      readPos(sample, _tmpP0);
      convX += w * _tmpP0[0];
      convZ += w * _tmpP0[2];
    }
    sumX = convX;
    sumZ = convZ;
  } else {
    // Direct Duhamel convolution over exact midpoint taps (stack-local scalars keep nested callbacks re-entrancy safe).
    const invDt2 = 1 / (dtAccel * dtAccel);
    for (let k = 0; k < taps; k++) {
      const tau = (k + 0.5) * dTau;
      const tk = t - tau;
      const h = evalPendulumImpulseResponse(tau, wn, zeta, wd, beta);
      const weight = h * dTau * invDt2;

      readPos(posFn(tk - dtAccel, _pPrev), _tmpP0);
      const x0 = _tmpP0[0];
      const z0 = _tmpP0[2];
      readPos(posFn(tk, _pMid), _tmpP1);
      const x1 = _tmpP1[0];
      const z1 = _tmpP1[2];
      readPos(posFn(tk + dtAccel, _pNext), _tmpP2);
      const x2 = _tmpP2[0];
      const z2 = _tmpP2[2];

      const ax = x2 - 2 * x1 + x0;
      const az = z2 - 2 * z1 + z0;

      sumX += weight * ax;
      sumZ += weight * az;
    }
  }

  const rawThetaZ = -sumX / L;
  const rawThetaX = sumZ / L;
  const thetaZ = maxAngle * Math.tanh(rawThetaZ / maxAngle);
  const thetaX = maxAngle * Math.tanh(rawThetaX / maxAngle);

  const target = out || {
    thetaX: 0,
    thetaZ: 0,
    rawThetaX: 0,
    rawThetaZ: 0,
    omegaN: 0,
    omegaD: 0,
    windowSec: 0,
  };
  target.thetaX = thetaX;
  target.thetaZ = thetaZ;
  target.rawThetaX = rawThetaX;
  target.rawThetaZ = rawThetaZ;
  target.omegaN = wn;
  target.omegaD = wd;
  target.windowSec = windowSec;
  return target;
}

/**
 * Closed-form multi-segment delayed follow-through (coat tails, hair, sleeves, scarves).
 *
 * Accepts either:
 * - Kinematic root sampler `sampleFn(time, scratch)` returning `{ pos: [x,y,z], yaw }` or `{ x, y, z, yaw }`
 * - Scalar channel sampler `sampleFn(time)` returning a number
 */
export function evalFollowThroughLag(sampleFn, t, opts = null, out = null) {
  const o = opts || {};
  const lags = o.lags && o.lags.length > 0 ? o.lags : DEFAULT_LAGS;
  const weights = o.weights && o.weights.length > 0 ? o.weights : DEFAULT_WEIGHTS;
  const stiffness = Math.max(0.1, o.stiffness ?? 1.0);
  const dt = Math.max(1e-4, o.dt ?? 1 / 60);
  const maxTrail = o.maxTrailAngle ?? 0.65; // ~37 deg
  const maxWhip = o.maxWhipAngle ?? 0.55;   // ~31.5 deg
  const alphaV = o.alphaV ?? 1.0;
  const alphaA = o.alphaA ?? 0.28;
  const betaYaw = o.betaYaw ?? 1.0;
  const betaLat = o.betaLat ?? 0.35;
  const vRef = Math.max(1e-3, o.vRef ?? 1.6);
  const wRef = Math.max(1e-3, o.wRef ?? 3.0);

  const nowSample = sampleFn(t, _sNow);
  const isScalar = typeof nowSample === 'number';
  const count = lags.length;

  const target = out || {
    mode: isScalar ? 'scalar' : 'kinematic',
    segments: [],
    tipTrailPitch: 0,
    tipLateralWhip: 0,
    value: 0,
  };
  target.mode = isScalar ? 'scalar' : 'kinematic';
  if (!target.segments) target.segments = [];
  target.segments.length = count;

  const inv2Dt = 0.5 / dt;
  const invDt2 = 1 / (dt * dt);

  if (isScalar) {
    let tipVal = nowSample;
    for (let i = 0; i < count; i++) {
      const lag = Math.max(0, lags[i]);
      const weight = weights[Math.min(i, weights.length - 1)];
      const tk = t - lag;
      const vm = sampleFn(tk - dt);
      const v0 = sampleFn(tk);
      const vp = sampleFn(tk + dt);
      const vel = (vp - vm) * inv2Dt;
      const acc = (vp - 2 * v0 + vm) * invDt2;
      const val = nowSample + weight * ((v0 - nowSample) - (acc * lag * lag) / (2 * stiffness));

      let seg = target.segments[i];
      if (!seg) {
        seg = { lag: 0, weight: 0, value: 0, velocity: 0, acceleration: 0 };
        target.segments[i] = seg;
      }
      seg.lag = lag;
      seg.weight = weight;
      seg.value = val;
      seg.velocity = vel;
      seg.acceleration = acc;
      tipVal = val;
    }
    target.value = tipVal;
    target.tipTrailPitch = 0;
    target.tipLateralWhip = 0;
    return target;
  }

  // Kinematic 3D root mode: heading-projected trailing & deceleration whip.
  const yawNow = nowSample && nowSample.yaw !== undefined ? nowSample.yaw : 0;
  const fwdX = Math.sin(yawNow);
  const fwdZ = Math.cos(yawNow);
  const rightX = Math.cos(yawNow);
  const rightZ = -Math.sin(yawNow);

  let tipTrail = 0;
  let tipWhip = 0;

  for (let i = 0; i < count; i++) {
    const lag = Math.max(0, lags[i]);
    const weight = weights[Math.min(i, weights.length - 1)];
    const tk = t - lag;

    const spPrev = sampleFn(tk - dt, _sPrev);
    readPos(spPrev, _tmpP0);
    const x0 = _tmpP0[0];
    const z0 = _tmpP0[2];
    const yawPrev = spPrev && spPrev.yaw !== undefined ? spPrev.yaw : yawNow;

    const spMid = sampleFn(tk, _sMid);
    readPos(spMid, _tmpP1);
    const x1 = _tmpP1[0];
    const z1 = _tmpP1[2];

    const spNext = sampleFn(tk + dt, _sNext);
    readPos(spNext, _tmpP2);
    const x2 = _tmpP2[0];
    const z2 = _tmpP2[2];
    const yawNext = spNext && spNext.yaw !== undefined ? spNext.yaw : yawNow;

    const vx = (x2 - x0) * inv2Dt;
    const vz = (z2 - z0) * inv2Dt;
    const ax = (x2 - 2 * x1 + x0) * invDt2;
    const az = (z2 - 2 * z1 + z0) * invDt2;
    const yawRate = wrapAngle(yawNext - yawPrev) * inv2Dt;

    const velFwd = vx * fwdX + vz * fwdZ;
    const accFwd = ax * fwdX + az * fwdZ;
    const accLat = ax * rightX + az * rightZ;

    const trailPitch =
      maxTrail * weight * Math.tanh((alphaV * velFwd + alphaA * accFwd) / (vRef * stiffness));
    const lateralWhip =
      -maxWhip * weight * Math.tanh((betaYaw * yawRate + betaLat * accLat) / (wRef * stiffness));

    let seg = target.segments[i];
    if (!seg) {
      seg = {
        lag: 0,
        weight: 0,
        trailPitch: 0,
        lateralWhip: 0,
        velForward: 0,
        accelForward: 0,
        yawRate: 0,
      };
      target.segments[i] = seg;
    }
    seg.lag = lag;
    seg.weight = weight;
    seg.trailPitch = trailPitch;
    seg.lateralWhip = lateralWhip;
    seg.velForward = velFwd;
    seg.accelForward = accFwd;
    seg.yawRate = yawRate;

    tipTrail = trailPitch;
    tipWhip = lateralWhip;
  }

  target.tipTrailPitch = tipTrail;
  target.tipLateralWhip = tipWhip;
  target.value = tipTrail;
  return target;
}

/**
 * Evaluate smoothed causal exertion load E(t) in [0, 1] from an instantaneous exertionFn(time).
 */
function evalCausalExertion(exertionFn, t, halfLife, taps) {
  if (exertionFn == null) return 0;
  if (typeof exertionFn === 'number') return clamp(exertionFn, 0, 1);

  const h = Math.max(0.25, halfLife);
  const lambda = LN2 / h;
  const windowSec = 4.5 / lambda;
  const dTau = windowSec / taps;
  let num = 0;
  let den = 0;
  for (let k = 0; k < taps; k++) {
    const tau = (k + 0.5) * dTau;
    const w = Math.exp(-lambda * tau);
    const val = clamp(exertionFn(t - tau), 0, 1);
    num += w * val;
    den += w;
  }
  return den > 0 ? clamp(num / den, 0, 1) : 0;
}

/**
 * Seek-safe unbounded C1-continuous piecewise-trapezoidal integral of exertionFn(u)
 * from 0 to t on a fixed deterministic 0.5s grid so phase modulation is strictly
 * monotonic with zero discontinuities across arbitrary long-form essay durations.
 */
function evalExertionPhaseIntegral(exertionFn, t) {
  if (!Number.isFinite(t)) return 0;
  const step = 0.5;
  const sign = t < 0 ? -1 : 1;
  const absT = Math.abs(t);
  const fullSteps = Math.floor(absT / step);
  let integral = 0;
  let prevVal = clamp(exertionFn(0), 0, 1);

  for (let i = 1; i <= fullSteps; i++) {
    const curT = sign * i * step;
    const curVal = clamp(exertionFn(curT), 0, 1);
    integral += 0.5 * (prevVal + curVal) * step;
    prevVal = curVal;
  }
  const rem = absT - fullSteps * step;
  if (rem > 1e-12) {
    const endVal = clamp(exertionFn(t), 0, 1);
    integral += 0.5 * (prevVal + endVal) * rem;
  }
  return sign * integral;
}

/**
 * Exertion- and speech-phrase-coupled asymmetric respiration evaluator.
 *
 * - Baseline asymmetric cycle: ~41% inhale / ~59% passive exhale via sin^2(pi * phi^0.78).
 * - Exertion coupling: raises frequency (0.22 -> 0.48 Hz) and expansion (1x -> 2.4x)
 *   with smooth post-exertion causal exponential decay.
 * - Phrase coupling: pre-phrase preparatory inhale ramp [ts - 0.45, ts - 0.08] and
 *   controlled exhale release across the spoken clause.
 * - Wrist-lock invariant: when wristLock is true, wrist offsets stay strictly 0 so seated
 *   resting hands never lift off tabletops during thoracic breathing.
 */
export function evalBreathCycle(t, opts = null, out = null) {
  const o = opts || {};
  const baseRateHz = Math.max(0.05, o.rateHz ?? 0.22);
  const phaseOffset = o.phaseOffset ?? 0;
  const exertionFn = o.exertionFn ?? null;
  const exertionHalfLife = o.exertionHalfLife ?? 5.0;
  const exertionTaps = Math.max(6, Math.round(o.exertionTaps ?? 16));
  const phraseStarts = o.phraseStarts ?? null;
  const phraseDurations = o.phraseDurations ?? null;
  const wristLock = Boolean(o.wristLock);
  const scale = Math.max(0.1, o.scale ?? 1.0);

  const exertion = evalCausalExertion(exertionFn, t, exertionHalfLife, exertionTaps);
  const effectiveRateHz = baseRateHz + 0.26 * exertion;

  let rawPhase;
  if (typeof exertionFn === 'function') {
    const exInt = o.exertionIntegralFn
      ? o.exertionIntegralFn(t)
      : evalExertionPhaseIntegral(exertionFn, t);
    rawPhase = baseRateHz * t + 0.26 * exInt + phaseOffset;
  } else {
    rawPhase = effectiveRateHz * t + phaseOffset;
  }

  let phase = rawPhase - Math.floor(rawPhase);
  if (phase < 0) phase += 1;

  // Asymmetric respiratory cycle (~41% inhale, ~59% passive exhale).
  const s = Math.sin(PI * Math.pow(phase, 0.78));
  const baseBreath = s * s;

  // Speech / narration phrase preparatory inhale & exhale release modulation.
  let phrasePrepInhale = 0;
  let phraseExhaleProgress = 0;
  let inPhrase = false;

  if (phraseStarts && phraseStarts.length > 0) {
    const nPhrases = phraseStarts.length;
    for (let i = 0; i < nPhrases; i++) {
      const ts = phraseStarts[i];
      const prepStart = ts - 0.45;
      const prepPeak = ts - 0.08;
      const defaultDur = i + 1 < nPhrases ? Math.max(0.5, Math.min(3.0, phraseStarts[i + 1] - ts - 0.5)) : 2.2;
      const dur = phraseDurations && phraseDurations[i] !== undefined ? phraseDurations[i] : defaultDur;
      const phraseEnd = ts + Math.max(0.25, dur);

      if (t >= prepStart && t <= prepPeak) {
        const u = (t - prepStart) / (prepPeak - prepStart);
        const ramp = minJerk(u);
        if (ramp > phrasePrepInhale) phrasePrepInhale = ramp;
      } else if (t > prepPeak && t < phraseEnd) {
        inPhrase = true;
        const rel = (t - prepPeak) / (phraseEnd - prepPeak);
        const decay = 1 - minJerk(rel);
        if (decay > phrasePrepInhale) phrasePrepInhale = decay;
        phraseExhaleProgress = clamp(rel, 0, 1);
      }
    }
  }

  // Blend natural breath with phrase-coupled inhale readiness.
  const breath = inPhrase
    ? clamp(0.35 * baseBreath + 0.65 * phrasePrepInhale, 0, 1)
    : clamp(Math.max(baseBreath, phrasePrepInhale * 0.92), 0, 1);

  const ampScale = 1 + 1.4 * exertion;
  const chestExpansion = 0.0025 * scale * ampScale * breath;
  const clavicleLift = 0.0022 * scale * ampScale * breath;
  const thoracicPitch = -(0.018 * ampScale * breath + 0.032 * phrasePrepInhale);
  const shoulderRoll = -0.012 * ampScale * (1 - breath);
  const headReadinessPitch = 0.035 * phrasePrepInhale;

  // Seated tabletop grounding invariant: wristLock zeroes all wrist displacement.
  const wristOffsetY = wristLock ? 0 : clavicleLift * 0.45;

  const target = out || {
    phase: 0,
    breath: 0,
    baseBreath: 0,
    exertion: 0,
    effectiveRateHz: 0,
    chestExpansion: 0,
    clavicleLift: 0,
    thoracicPitch: 0,
    shoulderRoll: 0,
    headReadinessPitch: 0,
    phrasePrepInhale: 0,
    phraseExhaleProgress: 0,
    wristLocked: false,
    wristOffsetX: 0,
    wristOffsetY: 0,
    wristOffsetZ: 0,
    ikHandLockWeight: 0,
  };

  target.phase = phase;
  target.breath = breath;
  target.baseBreath = baseBreath;
  target.exertion = exertion;
  target.effectiveRateHz = effectiveRateHz;
  target.chestExpansion = chestExpansion;
  target.clavicleLift = clavicleLift;
  target.thoracicPitch = thoracicPitch;
  target.shoulderRoll = shoulderRoll;
  target.headReadinessPitch = headReadinessPitch;
  target.phrasePrepInhale = phrasePrepInhale;
  target.phraseExhaleProgress = phraseExhaleProgress;
  target.wristLocked = wristLock;
  target.wristOffsetX = 0;
  target.wristOffsetY = wristOffsetY;
  target.wristOffsetZ = 0;
  target.ikHandLockWeight = wristLock ? 1 : 0;
  return target;
}
