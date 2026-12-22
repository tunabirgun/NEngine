/**
 * NEngine Kinematics — Tactile Object & Environmental Dynamics
 *
 * Frame-pure, seek-safe, zero-persistent-state physical prop & environment curves:
 * - Velocity-matched placement deceleration + non-penetrating rim-pivot micro-settle
 * - Two-stage soft-latch hinged door swing (opening detent + two-speed hydraulic closer)
 * - Static pre-load / breakaway yield / mechanical detent lever pull
 * - Hong, Card, & Chen (2006) isometric conical page turn (0.000% paper stretch)
 * - Bridson, Hourihan, & Nordenstam (2007) divergence-free 2D/3D curl-noise steam
 * - Zioma / Sousa (2007) 3-tier irrational-ratio length-preserving wind gusts
 */

import { clamp, minJerk } from './springs.js';

const PI = Math.PI;
const HALF_PI = Math.PI * 0.5;
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const PHI_GOLDEN = 1.618033988749895;
const SQRT7 = Math.sqrt(7);
const LEAF_RATIO = Math.PI * Math.sqrt(13); // ~11.327, irrational ratio for Tier-3 flutter

export const SETTLE_PRESETS = Object.freeze({
  ceramic: Object.freeze({
    rockAngle0: 1.1 * DEG,
    omegaN: 28,
    damping: 0.35,
    baseWidth: 0.08,
    hasBail: false,
  }),
  book: Object.freeze({
    rockAngle0: 2.2 * DEG,
    omegaN: 18,
    damping: 0.55,
    baseWidth: 0.16,
    hasBail: false,
  }),
  lantern: Object.freeze({
    rockAngle0: 1.4 * DEG,
    omegaN: 22,
    damping: 0.38,
    baseWidth: 0.12,
    hasBail: true,
  }),
});

const _tmpV0 = new Float64Array(3);
const _tmpV1 = new Float64Array(3);
const _tmpV2 = new Float64Array(3);
const _doorNow = { doorAngle: 0, handleAngle: 0, stage: 'closed', latched: true };
const _doorPrev = { doorAngle: 0, handleAngle: 0, stage: 'closed', latched: true };
const _doorNext = { doorAngle: 0, handleAngle: 0, stage: 'closed', latched: true };
const _pageSchedScratch = { theta: HALF_PI, rho: 0, apexY: -0.24 };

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

function cubicBezier1D(u, x1, y1, x2, y2) {
  const x = clamp(u, 0, 1);
  if (x <= 0 || x >= 1) return x;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 32; i++) {
    const mid = 0.5 * (lo + hi);
    const m = 1 - mid;
    const bx = 3 * m * m * mid * x1 + 3 * m * mid * mid * x2 + mid * mid * mid;
    if (bx < x) lo = mid;
    else hi = mid;
  }
  const t = 0.5 * (lo + hi);
  const m = 1 - t;
  return 3 * m * m * t * y1 + 3 * m * t * t * y2 + t * t * t;
}

/**
 * Velocity-matched placement deceleration + non-penetrating rim-pivot micro-settle.
 *
 * Guarantees lowestRimY >= surfaceY on every approach and settle frame (0.000 mm penetration).
 */
export function evalSettleMotion(t, opts = null, out = null) {
  const o = opts || {};
  const preset = SETTLE_PRESETS[o.preset || 'ceramic'] || SETTLE_PRESETS.ceramic;
  const tStart = o.tStart ?? 0;
  const tLand = o.tLand ?? 0.8;
  const duration = Math.max(1e-4, tLand - tStart);

  readVec3(o.startPos || [0, 0.35, 0], _tmpV0);
  readVec3(o.landPos || [0, 0, 0], _tmpV1);
  const surfaceY = o.surfaceY !== undefined ? o.surfaceY : _tmpV1[1];
  const baseWidth = Math.max(0.01, o.baseWidth ?? preset.baseWidth);
  const rockAngle0 = o.rockAngle0 ?? preset.rockAngle0;
  const omegaN = Math.max(2, o.omegaN ?? preset.omegaN);
  const zeta = clamp(o.damping ?? preset.damping, 0.05, 0.98);
  const homingExp = clamp(o.homingExponent ?? 1.45, 1.0, 2.2);
  const hasBail = o.hasBail !== undefined ? Boolean(o.hasBail) : preset.hasBail;

  const halfW = 0.5 * baseWidth;
  let px, py, pz, rockAngle, pivotLift, bailAngle, phase, settled;

  if (t < tLand) {
    phase = 'approach';
    settled = false;
    const u = clamp((t - tStart) / duration, 0, 1);
    const uPrec = 1 - Math.pow(Math.max(0, 1 - u), homingExp);
    const s = minJerk(uPrec);

    // One-edge-first release tilt ramps gently over final 35% of approach.
    const tiltRamp = minJerk(clamp((u - 0.65) / 0.35, 0, 1));
    rockAngle = rockAngle0 * tiltRamp;
    pivotLift = halfW * Math.abs(Math.sin(rockAngle));

    px = _tmpV0[0] + (_tmpV1[0] - _tmpV0[0]) * s;
    const baseY = _tmpV0[1] + (surfaceY - _tmpV0[1]) * s;
    py = Math.max(surfaceY, baseY) + pivotLift;
    pz = _tmpV0[2] + (_tmpV1[2] - _tmpV0[2]) * s;
    bailAngle = hasBail ? (o.bailAngle0 ?? 1.05) : 0;
  } else {
    phase = 'settle';
    const tau = t - tLand;
    const wd = omegaN * Math.sqrt(Math.max(1e-4, 1 - zeta * zeta));
    rockAngle = rockAngle0 * Math.exp(-zeta * omegaN * tau) * Math.cos(wd * tau);
    pivotLift = halfW * Math.abs(Math.sin(rockAngle));

    px = _tmpV1[0];
    py = surfaceY + pivotLift;
    pz = _tmpV1[2];
    settled = Math.abs(rockAngle) < 1e-4 && tau > 0.15;

    if (hasBail) {
      const bWn = o.bailOmegaN ?? 12;
      const bZeta = clamp(o.bailDamping ?? 0.25, 0.05, 0.95);
      const bWd = bWn * Math.sqrt(1 - bZeta * bZeta);
      const b0 = o.bailAngle0 ?? 1.05;
      // Non-negative clink settling against lantern shoulder
      bailAngle = b0 * Math.exp(-bZeta * bWn * tau) * Math.abs(Math.cos(bWd * tau));
    } else {
      bailAngle = 0;
    }
  }

  const lowestRimY = py - halfW * Math.abs(Math.sin(rockAngle));

  const res = out || {
    position: [0, 0, 0],
    rockAngle: 0,
    pivotLift: 0,
    lowestRimY: 0,
    bailAngle: 0,
    phase: 'approach',
    settled: false,
  };
  res.position[0] = px;
  res.position[1] = py;
  res.position[2] = pz;
  res.rockAngle = rockAngle;
  res.pivotLift = pivotLift;
  res.lowestRimY = lowestRimY;
  res.bailAngle = bailAngle;
  res.phase = phase;
  res.settled = settled;
  return res;
}

/**
 * Two-stage soft-latch hinged door swing (opening detent + closing two-speed hydraulic closer).
 */
export function evalDoorSwing(t, opts = null, out = null) {
  const o = opts || {};
  const mode = o.mode || 'open';
  const tStart = o.tStart ?? 0;
  const duration = Math.max(0.25, o.duration ?? 1.2);
  const openAngle = Math.max(0.1, o.openAngle ?? 90 * DEG);
  const handleDur = clamp(o.handleDuration ?? 0.16, 0.05, duration * 0.4);
  const handleMax = o.handleAngle ?? 40 * DEG;
  const overshootAngle = o.overshootAngle ?? 2.2 * DEG;
  const latchAngle = Math.min(openAngle * 0.25, o.latchThresholdAngle ?? 10 * DEG);
  const jambRebound = o.jambReboundAngle ?? 0.5 * DEG;

  const evalAngleInto = (time, dst) => {
    const tau = time - tStart;
    if (mode === 'open') {
      const preCreep = 0.8 * DEG;
      if (tau <= 0) {
        dst.doorAngle = 0; dst.handleAngle = 0; dst.stage = 'closed'; dst.latched = true;
        return dst;
      }
      if (tau <= handleDur) {
        const uH = clamp(tau / handleDur, 0, 1);
        const qH = minJerk(uH);
        dst.doorAngle = preCreep * qH;
        dst.handleAngle = handleMax * qH;
        dst.stage = 'handle_preturn';
        dst.latched = true;
        return dst;
      }
      const swingTau = tau - handleDur;
      const swingDur = Math.max(0.15, duration - handleDur);
      const uS = clamp(swingTau / swingDur, 0, 1);
      // A push builds leaf speed from rest: zero speed and acceleration at breakaway, peak near 40%.
      const sweep = minJerk(1 - Math.pow(1 - uS, 1.35));
      const handleRet = handleMax * (1 - minJerk(clamp(swingTau / 0.28, 0, 1)));
      // Subtle wide-open underdamped settle overshoot past ~72% of swing
      const ovT = Math.max(0, swingTau - swingDur * 0.72);
      const ovEnv = minJerk(clamp(ovT / 0.14, 0, 1));
      const overshoot = overshootAngle * ovEnv * Math.exp(-6.5 * ovT) * Math.sin(10.5 * ovT);
      const ang = preCreep + (openAngle - preCreep) * sweep + overshoot;
      dst.doorAngle = Math.max(0, ang);
      dst.handleAngle = handleRet;
      dst.stage = swingTau < swingDur ? 'swing_open' : 'open_settle';
      dst.latched = false;
      return dst;
    }

    // Close mode: two-speed hydraulic closer (65% sweep zone -> 35% soft latch zone -> jamb rebound)
    if (tau <= 0) {
      dst.doorAngle = openAngle; dst.handleAngle = 0; dst.stage = 'open'; dst.latched = false;
      return dst;
    }
    const sweepDur = duration * 0.65;
    const latchDur = duration * 0.35;

    if (tau <= sweepDur) {
      const u = clamp(tau / sweepDur, 0, 1);
      const s = cubicBezier1D(u, 0.32, 0.0, 0.45, 1.0);
      dst.doorAngle = openAngle + (latchAngle - openAngle) * s;
      dst.handleAngle = 0;
      dst.stage = 'sweep_zone';
      dst.latched = false;
      return dst;
    }
    if (tau <= duration) {
      const u = clamp((tau - sweepDur) / latchDur, 0, 1);
      const s = 1 - Math.pow(Math.max(0, 1 - u), 1.85);
      dst.doorAngle = Math.max(0, latchAngle * (1 - s));
      dst.handleAngle = (10 * DEG) * Math.sin(PI * clamp((u - 0.72) / 0.28, 0, 1));
      dst.stage = 'latch_zone';
      dst.latched = u > 0.96;
      return dst;
    }
    // Strictly non-negative jamb stop micro-rebound (never passes through doorstop < 0)
    const dtPost = tau - duration;
    dst.doorAngle = jambRebound * Math.exp(-28 * dtPost) * Math.abs(Math.sin(45 * dtPost));
    dst.handleAngle = 0;
    dst.stage = 'latched';
    dst.latched = true;
    return dst;
  };

  const dtVel = 1e-3;
  evalAngleInto(t, _doorNow);
  evalAngleInto(t - dtVel, _doorPrev);
  evalAngleInto(t + dtVel, _doorNext);
  const angVel = (_doorNext.doorAngle - _doorPrev.doorAngle) / (2 * dtVel);

  const res = out || {
    doorAngle: 0,
    handleAngle: 0,
    angularVelocity: 0,
    stage: 'closed',
    latched: true,
  };
  res.doorAngle = _doorNow.doorAngle;
  res.handleAngle = _doorNow.handleAngle;
  res.angularVelocity = angVel;
  res.stage = _doorNow.stage;
  res.latched = _doorNow.latched;
  return res;
}

/**
 * Mechanical lever pull with static friction pre-load, kinetic breakaway yield,
 * and decaying mechanical detent stop rattle.
 */
export function evalLeverPull(u, opts = null, out = null) {
  const o = opts || {};
  const uc = clamp(u, 0, 1);
  const startAngle = o.startAngle ?? -35 * DEG;
  const endAngle = o.endAngle ?? 35 * DEG;
  const dTheta = endAngle - startAngle;
  const preloadEnd = clamp(o.preloadEnd ?? 0.22, 0.08, 0.40);
  const breakawayEnd = clamp(o.breakawayEnd ?? 0.72, preloadEnd + 0.15, 0.90);
  const preloadFrac = clamp(o.preloadFraction ?? 0.04, 0.01, 0.12);
  const rattleFrac = clamp(o.rattleFraction ?? 0.015, 0, 0.06);
  const unidirectionalStop = Boolean(o.unidirectionalStop);

  let normProg = 0;
  let dProgDu = 0;
  let stage = 'preload';
  let tension = 0;

  if (uc <= preloadEnd) {
    // Stage 1: Static friction pre-load (creeps 3–5% while arm tenses)
    const s = uc / preloadEnd;
    normProg = preloadFrac * s * s;
    dProgDu = (2 * preloadFrac * s) / preloadEnd;
    stage = 'preload';
    tension = minJerk(s);
  } else if (uc <= breakawayEnd) {
    // Stage 2: Breakaway yield — C1-matched Hermite throw peaking velocity around u ~ 0.46–0.48
    const span = breakawayEnd - preloadEnd;
    const s = (uc - preloadEnd) / span;
    const remFrac = 1 - preloadFrac;
    const slopeIn = (2 * preloadFrac) / preloadEnd;
    const m0 = (slopeIn * span) / remFrac;
    const h = 3 * s * s - 2 * s * s * s + m0 * (s * s * s - 2 * s * s + s);
    const dhDs = 6 * s * (1 - s) + m0 * (3 * s * s - 4 * s + 1);
    normProg = preloadFrac + remFrac * h;
    dProgDu = (remFrac * dhDs) / span;
    stage = 'breakaway';
    tension = 1 - 0.65 * minJerk(s);
  } else {
    // Stage 3: Mechanical detent stop & decaying structural rattle
    const span = Math.max(1e-4, 1 - breakawayEnd);
    const s = (uc - breakawayEnd) / span;
    const env = Math.exp(-14 * s);
    const osc = unidirectionalStop ? Math.abs(Math.sin(4 * PI * s)) : Math.sin(4 * PI * s);
    normProg = 1 - rattleFrac * env * osc;
    const dOsc = unidirectionalStop
      ? (Math.sin(4 * PI * s) >= 0 ? 1 : -1) * 4 * PI * Math.cos(4 * PI * s)
      : 4 * PI * Math.cos(4 * PI * s);
    dProgDu = (-rattleFrac * env * (dOsc - 14 * osc)) / span;
    stage = 'detent';
    tension = 0.35 * (1 - minJerk(s));
  }

  const res = out || {
    angle: 0,
    normalizedProgress: 0,
    angularVelocity: 0,
    stage: 'preload',
    tension: 0,
  };
  res.angle = startAngle + dTheta * normProg;
  res.normalizedProgress = normProg;
  res.angularVelocity = dTheta * dProgDu;
  res.stage = stage;
  res.tension = tension;
  return res;
}

/**
 * Canonical Hong, Card, & Chen (2006) turn parameter schedule over progress u in [0, 1].
 */
export function evalConicalPageSchedule(progress, pageHeight = 0.24, opts = null, out = null) {
  const o = opts || {};
  const u = clamp(progress, 0, 1);
  const thetaMin = clamp(o.thetaMin ?? 0.62, 0.25, HALF_PI - 0.05);
  const sinPiU = Math.sin(PI * u);

  const rho = PI * minJerk(u);
  const theta = HALF_PI - (HALF_PI - thetaMin) * Math.pow(Math.max(0, sinPiU), 0.85);
  const apexY = -pageHeight * (0.35 + 1.80 * (1 - sinPiU));

  const res = out || { theta: HALF_PI, rho: 0, apexY: -pageHeight };
  res.theta = theta;
  res.rho = rho;
  res.apexY = apexY;
  return res;
}

/**
 * Hong, Card, & Chen (2006) exact isometric conical page deformation.
 *
 * Maps flat right-hand page coordinate (u, v) onto a developable cone tangent to the spine
 * x = 0 and sweeps rigidly by rho around the spine Y-axis.
 * Preserves the exact intrinsic metric ds^2 = dx^2 + dy^2 identically -> 0.000% paper stretch!
 *
 * When opts.width / opts.height are provided, (u, v) in [0, 1] x [0, 1] are scaled to
 * (x = u * width, y = v * height); when omitted, width = 1, height = 1 so (u, v) = (x, y).
 */
export function evalConicalPagePoint(u, v, theta, rho, apexY, opts = null, out = null) {
  const width = opts && opts.width !== undefined ? opts.width : 1;
  const height = opts && opts.height !== undefined ? opts.height : 1;
  const x = u * width;
  const y = v * height;

  let xc, yc, zc;
  const clampedTheta = clamp(theta, 0.05, HALF_PI);

  if (HALF_PI - clampedTheta < 1e-7) {
    // Exact flat-page limit (theta -> pi/2)
    xc = x;
    yc = y;
    zc = 0;
  } else {
    const dyRaw = y - apexY;
    const signY = dyRaw >= 0 ? 1 : -1;
    const dyAbs = Math.abs(dyRaw);
    const R = Math.hypot(x, dyAbs);
    if (R < 1e-12) {
      xc = 0;
      yc = apexY;
      zc = 0;
    } else {
      const r = Math.atan2(x, dyAbs);
      const sinT = Math.sin(clampedTheta);
      const cosT = Math.cos(clampedTheta);
      const beta = r / sinT;
      const oneMinusCosB = 1 - Math.cos(beta);

      xc = R * sinT * Math.sin(beta);
      yc = apexY + signY * R * (1 - sinT * sinT * oneMinusCosB);
      zc = R * sinT * cosT * oneMinusCosB;
    }
  }

  // Rigid spine sweep around Y-axis by -rho: u=0 flat on +X, u=1 flat on -X.
  const cosR = Math.cos(rho);
  const sinR = Math.sin(rho);
  const X = xc * cosR - zc * sinR;
  const Y = yc;
  const Z = xc * sinR + zc * cosR;

  const target = out || [0, 0, 0];
  target[0] = X;
  target[1] = Y;
  target[2] = Z;
  return target;
}

/**
 * Evaluate the exact page corner grip target (0.92 * width, 0.86 * height) for fingertip IK sync.
 */
export function evalConicalPageCorner(progress, width = 0.16, height = 0.24, opts = null, out = null) {
  const sched = evalConicalPageSchedule(progress, height, opts, _pageSchedScratch);
  return evalConicalPagePoint(0.92, 0.86, sched.theta, sched.rho, sched.apexY, { width, height }, out);
}

// --- Deterministic C2-smooth 3D Value Noise for Bridson Curl-Noise (Zero GC) ---

function hash3(ix, iy, iz, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 2147483647) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 2147483648 - 1; // [-1, 1)
}

function fadeC2(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function fadeC2Deriv(t) {
  const om = 1 - t;
  return 30 * t * t * om * om;
}

/**
 * C2-smooth 3D value noise with exact analytical gradient [val, dn/dx, dn/dy, dn/dz].
 * Because fadeC2'(0)=fadeC2'(1)=0 and fadeC2''(0)=fadeC2''(1)=0, mixed partials commute
 * everywhere (including across integer lattice boundaries), guaranteeing div(curl(psi)) === 0.
 */
function noise3DWithGrad(x, y, z, seed, out4) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;

  const u = fadeC2(fx);
  const v = fadeC2(fy);
  const w = fadeC2(fz);
  const du = fadeC2Deriv(fx);
  const dv = fadeC2Deriv(fy);
  const dw = fadeC2Deriv(fz);

  const c000 = hash3(ix, iy, iz, seed);
  const c100 = hash3(ix + 1, iy, iz, seed);
  const c010 = hash3(ix, iy + 1, iz, seed);
  const c110 = hash3(ix + 1, iy + 1, iz, seed);
  const c001 = hash3(ix, iy, iz + 1, seed);
  const c101 = hash3(ix + 1, iy, iz + 1, seed);
  const c011 = hash3(ix, iy + 1, iz + 1, seed);
  const c111 = hash3(ix + 1, iy + 1, iz + 1, seed);

  const d00 = c100 - c000;
  const d10 = c110 - c010;
  const d01 = c101 - c001;
  const d11 = c111 - c011;

  const x00 = c000 + d00 * u;
  const x10 = c010 + d10 * u;
  const x01 = c001 + d01 * u;
  const x11 = c011 + d11 * u;

  const y0 = x00 + (x10 - x00) * v;
  const y1 = x01 + (x11 - x01) * v;
  const omW = 1 - w;

  const gx0 = d00 + (d10 - d00) * v;
  const gx1 = d01 + (d11 - d01) * v;

  out4[0] = y0 + (y1 - y0) * w;
  out4[1] = (gx0 * omW + gx1 * w) * du;
  out4[2] = ((x10 - x00) * omW + (x11 - x01) * w) * dv;
  out4[3] = (y1 - y0) * dw;
}

const _nGradTmp = new Float64Array(4);
const _fbmX = new Float64Array(4);
const _fbmY = new Float64Array(4);
const _fbmZ = new Float64Array(4);
const _rampGrad = new Float64Array(4); // [alpha, dAlpha/dx, dAlpha/dy, dAlpha/dz]

function fbmPotentialWithGrad(x, y, z, freq, octaves, seed, out4) {
  let val = 0, gx = 0, gy = 0, gz = 0;
  let amp = 1.0;
  let f = freq;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    noise3DWithGrad(x * f, y * f, z * f, seed + i * 97, _nGradTmp);
    val += amp * _nGradTmp[0];
    const af = amp * f;
    gx += af * _nGradTmp[1];
    gy += af * _nGradTmp[2];
    gz += af * _nGradTmp[3];
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  const invN = 1 / norm;
  out4[0] = val * invN;
  out4[1] = gx * invN;
  out4[2] = gy * invN;
  out4[3] = gz * invN;
}

function evalBoundaryRampWithGrad(x, y, z, o, out4) {
  const rampWidth = Math.max(1e-4, o.boundaryRampWidth ?? 0.04);
  if (typeof o.boundaryDistFn === 'function') {
    const d = o.boundaryDistFn(x, y, z);
    if (!Number.isFinite(d) || d >= rampWidth) {
      out4[0] = 1; out4[1] = 0; out4[2] = 0; out4[3] = 0;
      return;
    }
    if (d <= 0) {
      out4[0] = 0; out4[1] = 0; out4[2] = 0; out4[3] = 0;
      return;
    }
    const r = d / rampWidth;
    const h = 1e-5;
    const dr = fadeC2Deriv(r) / rampWidth;
    const ddx = (o.boundaryDistFn(x + h, y, z) - o.boundaryDistFn(x - h, y, z)) / (2 * h);
    const ddy = (o.boundaryDistFn(x, y + h, z) - o.boundaryDistFn(x, y - h, z)) / (2 * h);
    const ddz = (o.boundaryDistFn(x, y, z + h) - o.boundaryDistFn(x, y, z - h)) / (2 * h);
    out4[0] = fadeC2(r);
    out4[1] = dr * ddx;
    out4[2] = dr * ddy;
    out4[3] = dr * ddz;
    return;
  }
  if (o.solidSurfaceY !== undefined) {
    const d = y - o.solidSurfaceY;
    if (d >= rampWidth) {
      out4[0] = 1; out4[1] = 0; out4[2] = 0; out4[3] = 0;
      return;
    }
    if (d <= 0) {
      out4[0] = 0; out4[1] = 0; out4[2] = 0; out4[3] = 0;
      return;
    }
    const r = d / rampWidth;
    out4[0] = fadeC2(r);
    out4[1] = 0;
    out4[2] = fadeC2Deriv(r) / rampWidth;
    out4[3] = 0;
    return;
  }
  out4[0] = 1; out4[1] = 0; out4[2] = 0; out4[3] = 0;
}

/**
 * Bridson, Hourihan, & Nordenstam (2007) divergence-free 2D/3D curl-noise steam evaluator.
 *
 * Computes exact analytical curl v = curl(alpha(d) * psi(x - [0, v_b*t, 0])) over C2 quintic fBM.
 * Guarantees div(v_curl) === 0 (incompressible vortices) and zero flow penetration across solid boundaries.
 * When `opts.age` (s in [0, 1]) is given, also computes seek-safe plume ribbon position and fade alpha.
 */
export function evalCurlSteam(pos, t, opts = null, out = null) {
  const o = opts || {};
  readVec3(pos, _tmpV0);

  const buoyancy = o.buoyancySpeed ?? 0.12;
  const freq = o.frequency ?? 3.5;
  const octaves = clamp(Math.round(o.octaves ?? 3), 1, 4);
  const seed = o.seed ?? 1729;
  const amp = o.amplitude ?? 0.045;
  const plumeHeight = o.plumeHeight ?? 0.35;
  const hasAge = o.age !== undefined && o.age !== null;
  const age = hasAge ? clamp(o.age, 0, 1) : 0;

  const qx = _tmpV0[0];
  const qy = _tmpV0[1] + (hasAge ? plumeHeight * age : 0);
  const qz = _tmpV0[2];
  const yAdv = qy - buoyancy * t;

  evalBoundaryRampWithGrad(qx, qy, qz, o, _rampGrad);
  const rVal = _rampGrad[0];
  const rDx = _rampGrad[1];
  const rDy = _rampGrad[2];
  const rDz = _rampGrad[3];

  let vx = 0, vy = 0, vz = 0;

  if (rVal > 0 || rDx !== 0 || rDy !== 0 || rDz !== 0) {
    if (o.mode === '2d') {
      fbmPotentialWithGrad(qx, yAdv, 0, freq, octaves, seed + 313, _fbmZ);
      const dPsiZ_dx = rDx * _fbmZ[0] + rVal * _fbmZ[1];
      const dPsiZ_dy = rDy * _fbmZ[0] + rVal * _fbmZ[2];
      vx = dPsiZ_dy;
      vy = -dPsiZ_dx;
      vz = 0;
    } else {
      fbmPotentialWithGrad(qx + 17.3, yAdv, qz - 5.1, freq, octaves, seed + 101, _fbmX);
      fbmPotentialWithGrad(qx - 11.7, yAdv + 23.1, qz + 8.9, freq, octaves, seed + 211, _fbmY);
      fbmPotentialWithGrad(qx + 3.7, yAdv - 19.4, qz + 31.2, freq, octaves, seed + 313, _fbmZ);

      // Product rule: d(alpha * psi_i)/d_j = (dAlpha/d_j)*psi_i + alpha*(dPsi_i/d_j)
      const dPsiZ_dy = rDy * _fbmZ[0] + rVal * _fbmZ[2];
      const dPsiY_dz = rDz * _fbmY[0] + rVal * _fbmY[3];

      const dPsiX_dz = rDz * _fbmX[0] + rVal * _fbmX[3];
      const dPsiZ_dx = rDx * _fbmZ[0] + rVal * _fbmZ[1];

      const dPsiY_dx = rDx * _fbmY[0] + rVal * _fbmY[1];
      const dPsiX_dy = rDy * _fbmX[0] + rVal * _fbmX[2];

      vx = dPsiZ_dy - dPsiY_dz;
      vy = dPsiX_dz - dPsiZ_dx;
      vz = dPsiY_dx - dPsiX_dy;
    }
  }

  const ageScale = hasAge ? Math.pow(age, 1.35) : 1.0;
  const dispX = amp * ageScale * vx;
  const dispY = amp * ageScale * vy;
  const dispZ = amp * ageScale * vz;
  const alpha = hasAge
    ? Math.pow(Math.max(0, Math.sin(PI * age)), 1.4) * Math.pow(Math.max(0, 1 - age), 0.6)
    : 1.0;

  const res = out || {
    velocity: [0, 0, 0],
    displacement: [0, 0, 0],
    position: [0, 0, 0],
    alpha: 1,
    boundaryRamp: 1,
  };
  res.velocity[0] = vx; res.velocity[1] = vy; res.velocity[2] = vz;
  res.displacement[0] = dispX; res.displacement[1] = dispY; res.displacement[2] = dispZ;
  res.position[0] = qx + dispX; res.position[1] = qy + dispY; res.position[2] = qz + dispZ;
  res.alpha = alpha;
  res.boundaryRamp = rVal;
  return res;
}

// Wind at which the library's sway amplitudes were tuned: a gentle to moderate breeze.
const FIELD_REFERENCE_SPEED = 5;
const _heading = [0, 0, 0];

// Same three tiers as `evalWindGust`, driven by a scene wind field. `_tmpV0` holds the anchor.
function evalFieldGust(t, o, out) {
  const field = o.field;
  const maxHeight = Math.max(0.05, o.maxHeight ?? 4.0);
  if (o.localPos) readVec3(o.localPos, _tmpV1);
  else {
    _tmpV1[0] = 0;
    _tmpV1[1] = o.height !== undefined ? o.height : maxHeight;
    _tmpV1[2] = 0;
  }
  field.heading(t, _heading);
  const wx = _heading[0];
  const wz = _heading[2];
  const x = _tmpV0[0];
  const y = _tmpV0[1] + maxHeight;
  const z = _tmpV0[2];
  const seed = o.seed ?? 0;
  // Broadleaf sway frequency falls with the root of height, about 0.9 / sqrt(H) (design rule).
  const f0 = Math.max(0.05, o.naturalFreq ?? 0.9 / Math.sqrt(maxHeight));
  const f1 = f0 * SQRT7;
  const f2 = Math.min(5, f0 * LEAF_RATIO);
  const damping = clamp(o.damping ?? 0.09, 0.02, 0.95);
  const mean = field.mean(y, t);
  const ref = FIELD_REFERENCE_SPEED * FIELD_REFERENCE_SPEED;
  const pressure = Math.max(0, (mean * mean + 2 * mean * field.respond(x, y, z, t, f0, damping)) / ref);
  // Crowns streamline, so load grows more slowly than pressure in strong wind.
  const load = pressure / (1 + 0.14 * pressure);
  const local = Math.max(0, mean + field.respond(x + _tmpV1[0], y, z + _tmpV1[2], t, f1, 0.16));
  const breeze = local / FIELD_REFERENCE_SPEED;
  const shake = (local - mean) / FIELD_REFERENCE_SPEED;

  const hNorm = clamp(_tmpV1[1] / maxHeight, 0, 1);
  const trunk = (o.trunkAmp ?? 0.22) * load * hNorm * hNorm;
  const branchAmp = o.branchAmp ?? 0.08;
  const branch = branchAmp * hNorm * (0.45 * load + 2.2 * shake * Math.min(2, mean / FIELD_REFERENCE_SPEED));
  const rustle = (o.leafAmp ?? 0.025) * Math.min(2.2, breeze * Math.sqrt(breeze)) * (0.3 + 0.7 * hNorm);
  const p2 = seed * 4.19 + 2.3;
  const flutter = rustle * Math.sin(TAU * f2 * t + p2);
  const across = rustle * Math.cos(TAU * f2 * t * 1.07 + p2);
  const along = trunk + branch + flutter;
  const bob = -0.3 * branchAmp * hNorm * shake;

  const r0 = Math.hypot(_tmpV1[0], _tmpV1[1], _tmpV1[2]);
  let lx = _tmpV1[0] + along * wx - across * wz;
  let ly = _tmpV1[1] + bob;
  let lz = _tmpV1[2] + along * wz + across * wx;
  const r1 = Math.hypot(lx, ly, lz);
  if (r0 > 1e-12 && r1 > 1e-12) {
    lx *= r0 / r1;
    ly *= r0 / r1;
    lz *= r0 / r1;
  }
  const res = out || {
    gustEnvelope: 0, trunkDeflection: 0, branchDeflection: 0, leafFlutter: 0, frequencies: [0, 0, 0],
    rawDisplacement: [0, 0, 0], localPosition: [0, 0, 0], displacement: [0, 0, 0], preservedLength: 0,
  };
  res.gustEnvelope = load;
  res.trunkDeflection = trunk;
  res.branchDeflection = branch;
  res.leafFlutter = flutter;
  res.frequencies[0] = f0;
  res.frequencies[1] = f1;
  res.frequencies[2] = f2;
  res.rawDisplacement[0] = along * wx - across * wz;
  res.rawDisplacement[1] = bob;
  res.rawDisplacement[2] = along * wz + across * wx;
  res.localPosition[0] = lx;
  res.localPosition[1] = ly;
  res.localPosition[2] = lz;
  res.displacement[0] = lx - _tmpV1[0];
  res.displacement[1] = ly - _tmpV1[1];
  res.displacement[2] = lz - _tmpV1[2];
  res.preservedLength = Math.hypot(lx, ly, lz);
  return res;
}

/**
 * Zioma (2007) / Sousa (2007) 3-tier irrational-ratio length-preserving wind gust evaluator.
 *
 * Combines:
 * - Traveling spatial gust envelope G(x, t) with golden-ratio frequency modulation
 * - Tier 1: Quadratic cantilever main trunk sway (f0)
 * - Tier 2: Primary branch sway (f1 = sqrt(7) * f0)
 * - Tier 3: Leaf/twig flutter (f2 = pi * sqrt(13) * f0) scaled by G^1.5
 * - Sousa radius-preserving arc renormalization: ||p'_local|| === ||p_local|| (zero trunk stretch!)
 *
 * The built-in envelope crosses the scene at a fixed 1.2 to 3.1 m/s whatever the strength.
 * Pass `opts.field` (from `createWindField`) for physical wind: gusts then travel at the wind
 * speed, deflection follows dynamic pressure, and the trunk rings at its own frequency.
 */
export function evalWindGust(pos, t, opts = null, out = null) {
  const o = opts || {};
  readVec3(pos, _tmpV0);
  if (o.field) return evalFieldGust(t, o, out);

  const maxHeight = Math.max(0.05, o.maxHeight ?? 4.0);
  if (o.localPos) {
    readVec3(o.localPos, _tmpV1);
  } else {
    _tmpV1[0] = 0;
    _tmpV1[1] = o.height !== undefined ? o.height : maxHeight;
    _tmpV1[2] = 0;
  }

  // Normalize horizontal wind direction w
  readVec3(o.windDir || [1, 0, 0], _tmpV2);
  let wx = _tmpV2[0];
  let wz = _tmpV2[2];
  const wLen = Math.hypot(wx, wz);
  if (wLen > 1e-6) {
    wx /= wLen;
    wz /= wLen;
  } else {
    wx = 1;
    wz = 0;
  }
  // Transverse unit vector perpendicular to wind
  const tx = -wz;
  const tz = wx;

  const baseGust = o.baseGust ?? 0.25;
  const gustAmp = o.gustAmp ?? 0.75;
  const wavelength = Math.max(0.5, o.wavelength ?? 12.0);
  const gustPeriod = Math.max(0.5, o.gustPeriod ?? 10.0);
  const f0 = Math.max(0.05, o.trunkFreq ?? 0.28);
  const f1 = f0 * SQRT7;
  const f2 = f0 * LEAF_RATIO;

  const trunkAmp = o.trunkAmp ?? 0.22;
  const branchAmp = o.branchAmp ?? 0.08;
  const leafAmp = o.leafAmp ?? 0.025;
  const seed = o.seed ?? 0;

  // 1. Traveling spatial gust envelope with golden-ratio modulation
  const k1 = TAU / wavelength;
  const k2 = k1 / PHI_GOLDEN;
  const wg1 = TAU / gustPeriod;
  const wg2 = wg1 * PHI_GOLDEN;
  const proj1 = _tmpV0[0] * wx + _tmpV0[2] * wz;
  const proj2 = _tmpV0[0] * (wx * 0.8 + tx * 0.6) + _tmpV0[2] * (wz * 0.8 + tz * 0.6);

  const w1 = 0.5 + 0.5 * Math.sin(k1 * proj1 - wg1 * t);
  const w2 = 0.5 + 0.5 * Math.sin(k2 * proj2 - wg2 * t + 1.37);
  const gustEnvelope = baseGust + gustAmp * w1 * w1 * w2;

  // 2. 3-tier cantilever bending hierarchy
  const hNorm = clamp(_tmpV1[1] / maxHeight, 0, 1);
  const phase0 = seed * 1.13;
  const phase1 = seed * 2.71 + 0.9;
  const phase2 = seed * 4.19 + 2.3;

  const trunkDeflection =
    trunkAmp * gustEnvelope * (hNorm * hNorm) * (0.65 + 0.35 * Math.sin(TAU * f0 * t + phase0));
  const branchDeflection =
    branchAmp * gustEnvelope * hNorm * Math.sin(TAU * f1 * t + phase1);
  const branchBobY =
    0.45 * branchAmp * gustEnvelope * hNorm * Math.cos(TAU * f1 * t + phase1 + 0.7);
  const gustPow15 = Math.pow(Math.max(0, gustEnvelope), 1.5);
  const leafFlutter =
    leafAmp * gustPow15 * (0.3 + 0.7 * hNorm) * Math.sin(TAU * f2 * t + phase2);
  const leafTransverse =
    leafAmp * gustPow15 * (0.3 + 0.7 * hNorm) * Math.cos(TAU * f2 * t * 1.07 + phase2);

  const rawDx = (trunkDeflection + branchDeflection + leafFlutter) * wx + leafTransverse * tx;
  const rawDy = branchBobY;
  const rawDz = (trunkDeflection + branchDeflection + leafFlutter) * wz + leafTransverse * tz;

  // 3. Sousa length-preserving arc renormalization: ||p'_local|| === ||p_local||
  const r0 = Math.hypot(_tmpV1[0], _tmpV1[1], _tmpV1[2]);
  let lx = _tmpV1[0] + rawDx;
  let ly = _tmpV1[1] + rawDy;
  let lz = _tmpV1[2] + rawDz;
  const r1 = Math.hypot(lx, ly, lz);

  if (r0 > 1e-12 && r1 > 1e-12) {
    const scaleR = r0 / r1;
    lx *= scaleR;
    ly *= scaleR;
    lz *= scaleR;
  }

  const res = out || {
    gustEnvelope: 0,
    trunkDeflection: 0,
    branchDeflection: 0,
    leafFlutter: 0,
    frequencies: [0, 0, 0],
    rawDisplacement: [0, 0, 0],
    localPosition: [0, 0, 0],
    displacement: [0, 0, 0],
    preservedLength: 0,
  };
  res.gustEnvelope = gustEnvelope;
  res.trunkDeflection = trunkDeflection;
  res.branchDeflection = branchDeflection;
  res.leafFlutter = leafFlutter;
  res.frequencies[0] = f0;
  res.frequencies[1] = f1;
  res.frequencies[2] = f2;
  res.rawDisplacement[0] = rawDx;
  res.rawDisplacement[1] = rawDy;
  res.rawDisplacement[2] = rawDz;
  res.localPosition[0] = lx;
  res.localPosition[1] = ly;
  res.localPosition[2] = lz;
  res.displacement[0] = lx - _tmpV1[0];
  res.displacement[1] = ly - _tmpV1[1];
  res.displacement[2] = lz - _tmpV1[2];
  res.preservedLength = r0;
  return res;
}
