/**
 * NEngine Kinematics & Secondary Dynamics — Comprehensive 3-Condition Verification Suite
 *
 * Verifies every module in `../src/kinematics/` across 3 empirical test conditions
 * (scales s = 0.85, 1.00, 1.15 + 3 distinct dynamic parameter regimes per solver):
 *   1. Exact 3-regime analytical spring-damper & multi-cue event spring
 *   2. Bollo overshoot-free quintic/cubic/quaternion inertializers & Holden deadBlend
 *   3. Duhamel Green's-function coupled pendulum (< 0.05 ms/call, < 0.03 ms target)
 *   4. Multi-segment delayed follow-through & exertion/phrase-coupled respiration (wristLock)
 *   5. Tolani 2-bone soft-reach IK, White & Panjabi 3-bone spine, 4-rocker reverse foot (0.000 mm slip)
 *   6. CMU/100STYLE gait, Schenkman STS / Kralj SIS, cephalocaudal Turn-Walk-Turn, Flash-Hogan/Jeannerod reach
 *   7. Tactile settle, two-stage door, breakaway lever, isometric conical page (0.000% stretch),
 *      divergence-free curl steam, and Sousa length-preserving 3-tier wind gusts
 *   8. Bit-exact forward / reverse / shuffled seek parity across EVERY module
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as K from '../src/kinematics/index.js';
import { assertPace } from './portable.mjs';

const DEG = Math.PI / 180;
const SCALES = [0.85, 1.00, 1.15];

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err && err.stack ? err.stack : err}`);
  }
}

// Deterministic seeded LCG & 64-bit FNV-1a float64 digest for bit-exact seek parity
function lcg(seed = 1729) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function shuffled(arr, seed = 1729) {
  const out = arr.slice();
  const next = lcg(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function createDigest() {
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  const f64 = new Float64Array(1);
  const bytes = new Uint8Array(f64.buffer);
  const step = (b) => {
    lo = (lo ^ b) >>> 0;
    const t0 = (lo & 0xffff) * 0x1b3;
    const t1 = (lo >>> 16) * 0x1b3 + (t0 >>> 16);
    hi = (Math.imul(hi, 0x1b3) + (t1 >>> 16) + ((lo << 8) >>> 0)) >>> 0;
    lo = (((t1 & 0xffff) << 16) | (t0 & 0xffff)) >>> 0;
  };
  return {
    mix(v) {
      assert.ok(Number.isFinite(v), `Non-finite float encountered: ${v}`);
      f64[0] = v === 0 ? 0 : v;
      for (let i = 0; i < 8; i++) step(bytes[i]);
    },
    hex() {
      return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
    },
  };
}

function mixRecursive(digest, val) {
  if (typeof val === 'number') {
    digest.mix(val);
  } else if (typeof val === 'boolean') {
    digest.mix(val ? 1 : 0);
  } else if (Array.isArray(val) || ArrayBuffer.isView(val)) {
    for (let i = 0; i < val.length; i++) mixRecursive(digest, val[i]);
  } else if (val && typeof val === 'object') {
    const keys = Object.keys(val).sort();
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (typeof val[k] !== 'string') mixRecursive(digest, val[k]);
    }
  }
}

function assertSeekParity(label, times, evalAt) {
  const forward = new Map();
  for (const t of times) {
    const d = createDigest();
    mixRecursive(d, evalAt(t));
    forward.set(t, d.hex());
  }
  const revTimes = times.slice().reverse();
  for (const t of revTimes) {
    const d = createDigest();
    mixRecursive(d, evalAt(t));
    assert.equal(d.hex(), forward.get(t), `${label}: reverse seek mismatch at t=${t}`);
  }
  const shufTimes = shuffled(times, 4242);
  for (const t of shufTimes) {
    const d = createDigest();
    mixRecursive(d, evalAt(t));
    assert.equal(d.hex(), forward.get(t), `${label}: shuffled seek mismatch at t=${t}`);
  }
}

console.log('\n=== NEngine Kinematics & Secondary Dynamics Verification Suite ===\n');

// ============================================================================
// 1. SPRINGS, INERTIALIZATION & DEAD-BLENDING (springs.js)
// ============================================================================
console.log('1. Analytical Springs, Inertialization & Dead-Blending');

test('Motion tracks preserve samples, extrema, plateaus and seek order', () => {
  for (const hz of [24, 50, 120]) {
    const values = [0, .25, .9, .9, -.4, .1];
    const track = K.createMotionTrack(values, hz);
    for (const i of shuffled([0, 1, 2, 3, 4, 5])) {
      assert.equal(track(i / hz), values[i]);
      if (i === 5) continue;
      for (let j = 1; j < 50; j++) {
        const value = track((i + j / 50) / hz);
        assert(value >= Math.min(values[i], values[i + 1]));
        assert(value <= Math.max(values[i], values[i + 1]));
      }
      const h = 1e-6;
      const left = (track(i / hz) - track((i - h) / hz)) / h;
      const right = (track((i + h) / hz) - track(i / hz)) / h;
      assert(Math.abs(left - right) < 1e-5);
    }
    values[0] = 1;
    assert.equal(track(-1), 0);
    assert.equal(track(30), .1);
    assert.equal(K.createMotionTrack([2], hz)(.73), 2);
  }
  for (const magnitude of [1e-200, 1e170, Number.MAX_VALUE]) {
    const track = K.createMotionTrack([-magnitude, 0, magnitude], 50);
    assert.equal(track(.01), -.625 * magnitude);
    assert.equal(track(.03), .625 * magnitude);
    assert.equal(K.createMotionTrack([-magnitude, magnitude], 50)(.01), 0);
  }
  assert.throws(() => K.createMotionTrack([0, NaN], 60), TypeError);
  assert.throws(() => K.createMotionTrack([], 60), RangeError);
  assert.throws(() => K.createMotionTrack([1], 0), RangeError);
});

test('Exact 3-regime analytical spring satisfies ODE residual < 1e-4 across 3 conditions', () => {
  const cases = [
    { name: 'critical', s: 64, d: 16, x0: -1.4, v0: 3.2, g: 2.1, q: 0.4 },
    { name: 'underdamped', s: 120, d: 6.5, x0: 2.0, v0: -4.5, g: -0.7, q: -0.2 },
    { name: 'overdamped', s: 25, d: 18, x0: 1.8, v0: 5.0, g: 0.25, q: 0.6 },
  ];
  const h = 1e-4;
  for (const c of cases) {
    for (const dt of [0.02, 0.15, 0.45, 1.1]) {
      const cur = K.evalExactSpring(c.x0, c.v0, c.g, c.q, c.s, c.d, dt);
      const prev = K.evalExactSpring(c.x0, c.v0, c.g, c.q, c.s, c.d, dt - h);
      const next = K.evalExactSpring(c.x0, c.v0, c.g, c.q, c.s, c.d, dt + h);
      const fdV = (next.x - prev.x) / (2 * h);
      const fdA = (next.v - prev.v) / (2 * h);
      assert.ok(Math.abs(fdV - cur.v) < 1e-5, `${c.name} velocity mismatch at dt=${dt}`);
      const residual = Math.abs(fdA + c.d * cur.v + c.s * cur.x - (c.s * c.g + c.d * c.q));
      assert.ok(residual < 1e-4, `${c.name} ODE residual ${residual} at dt=${dt}`);
    }
    // Check exact continuity across the critical boundary (zeta = 0.9999, 1.0, 1.0001)
    const sB = 100;
    const dCrit = 2 * Math.sqrt(sB);
    const rUnder = K.evalExactSpring(1, -2, 0, 0, sB, dCrit * 0.9999, 0.25);
    const rCrit = K.evalExactSpring(1, -2, 0, 0, sB, dCrit, 0.25);
    const rOver = K.evalExactSpring(1, -2, 0, 0, sB, dCrit * 1.0001, 0.25);
    assert.ok(Math.abs(rUnder.x - rCrit.x) < 1e-4, 'Under/critical boundary jump');
    assert.ok(Math.abs(rOver.x - rCrit.x) < 1e-4, 'Over/critical boundary jump');
  }
  // Exact Lambert-W critical half-life gives 50.00% remaining at t = halfLife
  const pExact = K.springParamsFromHalfLife(0.35, 1.0, { exactCritical: true });
  const atHalf = K.evalExactSpringCritical(1, 0, 0, 0, pExact.stiffness, pExact.damping, 0.35);
  assert.ok(Math.abs(atHalf.x - 0.5) < 1e-7, `Exact critical half-life decay = ${atHalf.x}`);

  // Direct regime entry points + zero-lag ramp tracking
  const uDirect = K.evalExactSpringUnderdamped(1, 0, 0, 0, 100, 4, 0.2);
  const oDirect = K.evalExactSpringOverdamped(1, 0, 0, 0, 25, 20, 0.2);
  assert.ok(Number.isFinite(uDirect.x) && Number.isFinite(oDirect.x));
  const rampSteady = K.evalExactSpringRamp(0, 0, 0, 2.5, 100, 20, 3.0);
  assert.ok(Math.abs(rampSteady.x - 7.5) < 1e-6 && Math.abs(rampSteady.v - 2.5) < 1e-6, 'Ramp spring must track with zero steady-state lag');
});

test('evalEventSpring zero-state multi-cue continuity & seek parity across 3 damping regimes', () => {
  const events = [
    { t: 0.0, g: 0.0, q: 0 },
    { t: 0.5, g: 1.5, q: 0 },
    { t: 1.25, g: -0.8, q: 0 },
    { t: 2.1, g: 0.4, q: 0.2 },
  ];
  const regimes = [
    { halfLife: 0.14, dampingRatio: 1.0 },
    { halfLife: 0.22, dampingRatio: 0.45 },
    { halfLife: 0.28, dampingRatio: 1.65 },
  ];
  const scratch = { x: 0, v: 0 };
  for (const params of regimes) {
    // Continuity across cue boundaries (dt = 1e-5)
    for (const ev of events) {
      if (ev.t <= 0) continue;
      const before = K.evalEventSpring(events, ev.t - 1e-5, params);
      const after = K.evalEventSpring(events, ev.t + 1e-5, params);
      assert.ok(Math.abs(after.x - before.x) < 1e-3, `Cue position jump at t=${ev.t}`);
    }
    // Zero-GC scratch reuse
    const r = K.evalEventSpring(events, 1.7, params, scratch);
    assert.strictEqual(r, scratch);
    // Bit-exact seek parity
    const times = Array.from({ length: 60 }, (_, i) => i * 0.06);
    assertSeekParity(`evalEventSpring(zeta=${params.dampingRatio})`, times, (t) =>
      K.evalEventSpring(events, t, params),
    );
  }
});

test('Bollo quintic & cubic inertializers: zero overshoot & strict monotonicity across 3 velocity regimes', () => {
  const cases = [
    { x0: 1.5, v0: -45.0, dur: 0.6 }, // Aggressive toward-target velocity (triggers t1_eff = -5*x0/v0 clamp!)
    { x0: 1.2, v0: +10.0, dur: 0.5 }, // Moving away from target (triggers v0 -> 0 sign guard!)
    { x0: -0.9, v0: +22.0, dur: 0.4 }, // Negative offset, fast positive velocity
  ];
  for (const c of cases) {
    const sign = Math.sign(c.x0);
    let prevQ = c.x0;
    let prevC = c.x0;
    const steps = 400;
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * (c.dur + 0.05);
      const xq = K.evalQuinticInertialize(c.x0, c.v0, c.dur, t);
      const xc = K.evalCubicInertialize(c.x0, c.v0, c.dur, t);

      // Zero overshoot: sign never crosses zero!
      assert.ok(xq * sign >= -1e-12, `Quintic overshot zero: x0=${c.x0}, v0=${c.v0}, t=${t}, x=${xq}`);
      assert.ok(xc * sign >= -1e-12, `Cubic overshot zero: x0=${c.x0}, v0=${c.v0}, t=${t}, x=${xc}`);

      // Strict monotonic decay toward 0
      assert.ok(Math.abs(xq) <= Math.abs(prevQ) + 1e-12, `Quintic non-monotonic at t=${t}`);
      assert.ok(Math.abs(xc) <= Math.abs(prevC) + 1e-12, `Cubic non-monotonic at t=${t}`);
      prevQ = xq;
      prevC = xc;
    }
    assert.equal(K.evalQuinticInertialize(c.x0, c.v0, c.dur, 0), c.x0);
    assert.equal(K.evalQuinticInertialize(c.x0, c.v0, c.dur, c.dur), 0);
    assert.equal(K.evalCubicInertialize(c.x0, c.v0, c.dur, 0), c.x0);
    assert.equal(K.evalCubicInertialize(c.x0, c.v0, c.dur, c.dur), 0);

    // Check analytical velocity derivative matches finite difference
    const sampleT = Math.min(c.dur * 0.25, Math.abs(c.v0) > 1e-3 && c.x0 * c.v0 < 0 ? (-2.5 * c.x0) / c.v0 : c.dur * 0.25);
    const wv = K.evalQuinticInertializeWithVel(c.x0, c.v0, c.dur, sampleT);
    const fd = (K.evalQuinticInertialize(c.x0, c.v0, c.dur, sampleT + 1e-5) - K.evalQuinticInertialize(c.x0, c.v0, c.dur, sampleT - 1e-5)) / 2e-5;
    assert.ok(Math.abs(wv.v - fd) < 1e-4, `Quintic derivative mismatch: ${wv.v} vs ${fd}`);
  }
});

test('Quaternion inertializer & Holden deadBlend: exact endpoints, unit length & seek parity', () => {
  const axisAngleQ = (ax, ay, az, ang) => {
    const n = Math.hypot(ax, ay, az);
    const s = Math.sin(0.5 * ang) / n;
    return { x: ax * s, y: ay * s, z: az * s, w: Math.cos(0.5 * ang) };
  };
  const qDotAbs = (a, b) => Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w);

  const pairs = [
    [axisAngleQ(0, 1, 0, 1.4), axisAngleQ(0, 1, 0, -0.3), [0, -2.5, 0]],
    [axisAngleQ(1, 0.5, 0, 2.2), axisAngleQ(0, 0, 1, 0.8), [1.2, 0.4, -0.9]],
    [axisAngleQ(0, 0, 1, -2.6), axisAngleQ(1, 0, 0, 1.1), [0, 0, 4.0]],
  ];
  const qOut = { x: 0, y: 0, z: 0, w: 1 };
  for (const [qSrc, qDst, wSrc] of pairs) {
    const q0 = K.evalQuatInertialize(qSrc, wSrc, qDst, [0, 0, 0], qDst, 0.35, 0, qOut);
    assert.strictEqual(q0, qOut);
    assert.ok(qDotAbs(q0, qSrc) > 1 - 1e-9, 'Quat inertializer t=0 must match qSrc');

    const qEnd = K.evalQuatInertialize(qSrc, wSrc, qDst, [0, 0, 0], qDst, 0.35, 0.35);
    assert.ok(qDotAbs(qEnd, qDst) > 1 - 1e-9, 'Quat inertializer t=T must match qDst');

    let prevErr = Math.PI;
    for (let i = 0; i <= 40; i++) {
      const t = (i / 40) * 0.35;
      const qt = K.evalQuatInertialize(qSrc, wSrc, qDst, [0, 0, 0], qDst, 0.35, t);
      const norm = Math.hypot(qt.x, qt.y, qt.z, qt.w);
      assert.ok(Math.abs(norm - 1) < 1e-12, `Quat not unit length: ${norm}`);
      const err = 2 * Math.acos(K.clamp(qDotAbs(qt, qDst), -1, 1));
      assert.ok(err <= prevErr + 1e-9, `Quat angular error increased: ${err} > ${prevErr}`);
      prevErr = err;
    }

    // Holden deadBlend scalar, vec3, and quat endpoint & C1 velocity continuity
    const db0 = K.deadBlend(1.0, 4.0, -0.5, 0.4, 0);
    const dbEps = K.deadBlend(1.0, 4.0, -0.5, 0.4, 1e-5);
    const dbEnd = K.deadBlend(1.0, 4.0, -0.5, 0.4, 0.4);
    assert.equal(db0, 1.0);
    assert.equal(dbEnd, -0.5);
    assert.ok(Math.abs((dbEps - db0) / 1e-5 - 4.0) < 0.05, 'deadBlend initial slope should match vSrc');

    const dbQ0 = K.deadBlendQuat(qSrc, wSrc, qDst, 0.4, 0);
    const dbQEnd = K.deadBlendQuat(qSrc, wSrc, qDst, 0.4, 0.4);
    assert.ok(qDotAbs(dbQ0, qSrc) > 1 - 1e-9);
    assert.ok(qDotAbs(dbQEnd, qDst) > 1 - 1e-9);

    const vOut = [0, 0, 0];
    const dbV0 = K.deadBlendVec3([1, 2, 3], [0.5, -1, 2], [4, 5, 6], 0.4, 0, 0.2, vOut);
    assert.strictEqual(dbV0, vOut);
    assert.deepEqual(dbV0, [1, 2, 3]);
    const dbVEnd = K.deadBlendVec3([1, 2, 3], [0.5, -1, 2], [4, 5, 6], 0.4, 0.4, 0.2, vOut);
    assert.deepEqual(dbVEnd, [4, 5, 6]);
  }
});

// ============================================================================
// 2. CLOSED-FORM SECONDARY DYNAMICS (secondary.js)
// ============================================================================
console.log('\n2. Secondary Dynamics (Coupled Pendulum, Follow-Through, Breath)');

test('evalCoupledPendulum: zero drift on stationary/constant-v, authentic overshoot, < 0.03 ms speed & seek parity', () => {
  // 1. Zero tilt on stationary & constant-velocity hand paths (both direct & ibp)
  const statFn = () => [1.2, 0.9, -0.4];
  const constVelFn = (t) => [0.5 + 1.4 * t, 1.0, -0.3 - 0.8 * t];
  for (const method of ['direct', 'ibp']) {
    const rStat = K.evalCoupledPendulum(statFn, 3.2, { length: 0.28, damping: 0.25, taps: 28, method });
    assert.ok(Math.abs(rStat.thetaX) < 1e-9 && Math.abs(rStat.thetaZ) < 1e-9, `${method} stationary tilt`);
    const rVel = K.evalCoupledPendulum(constVelFn, 3.2, { length: 0.28, damping: 0.25, taps: 28, method });
    assert.ok(Math.abs(rVel.thetaX) < 1e-6 && Math.abs(rVel.thetaZ) < 1e-6, `${method} const-vel tilt`);
  }

  // 2. Smooth start -> cruise -> abrupt stop trajectory (tests acceleration sign + post-stop damped swing)
  const handPos = (t, out) => {
    const u = K.clamp(t / 1.2, 0, 1);
    const x = 1.6 * K.minJerk(u);
    const z = 0.8 * K.minJerk(K.clamp((t - 0.1) / 1.2, 0, 1));
    if (out) {
      out.x = x; out.y = 1.0; out.z = z;
      return out;
    }
    return [x, 1.0, z];
  };

  // Test across 3 distinct pendulum physical configurations
  const configs = [
    { length: 0.22, damping: 0.18, gravity: 9.81, taps: 28 },
    { length: 0.28, damping: 0.25, gravity: 9.81, taps: 28 },
    { length: 0.42, damping: 0.34, gravity: 9.81, taps: 28 },
  ];

  for (const cfg of configs) {
    // Early acceleration in +X -> bob lags in -X -> negative thetaZ!
    const early = K.evalCoupledPendulum(handPos, 0.30, cfg);
    assert.ok(early.thetaZ < -0.02, `Expected negative thetaZ lag on +X accel, got ${early.thetaZ}`);
    assert.ok(early.thetaX > 0.005, `Expected positive thetaX lag on +Z accel, got ${early.thetaX}`);

    // Post-stop overshoot oscillation (hand is 100% motionless for t > 1.2, yet pendulum swings forward then back!)
    let posPeak = 0;
    let negPeak = 0;
    for (let t = 1.25; t <= 2.6; t += 0.04) {
      const s = K.evalCoupledPendulum(handPos, t, cfg);
      if (s.thetaZ > posPeak) posPeak = s.thetaZ;
      if (s.thetaZ < negPeak) negPeak = s.thetaZ;
    }
    assert.ok(posPeak > 0.01 && negPeak < -0.005, `Expected damped post-stop oscillation (${posPeak}, ${negPeak})`);

    // Seek parity
    const times = Array.from({ length: 45 }, (_, i) => i * 0.08);
    assertSeekParity(`evalCoupledPendulum(L=${cfg.length})`, times, (t) =>
      K.evalCoupledPendulum(handPos, t, cfg),
    );
  }

  // 3. Performance benchmark
  const perfOut = { thetaX: 0, thetaZ: 0, rawThetaX: 0, rawThetaZ: 0, omegaN: 0, omegaD: 0, windowSec: 0 };
  const benchCfg = { length: 0.28, damping: 0.25, gravity: 9.81, taps: 28 };
  // Warmup V8 JIT
  for (let i = 0; i < 500; i++) K.evalCoupledPendulum(handPos, (i % 100) * 0.03, benchCfg, perfOut);
  const N = 4000;
  const calls = () => { for (let i = 0; i < N; i++) K.evalCoupledPendulum(handPos, (i % 200) * 0.015, benchCfg, perfOut); };
  console.log(`         (${assertPace(`${N} evalCoupledPendulum calls, 28 taps`, calls, 75)})`);
});

test('evalFollowThroughLag: trail, halt whip-kick, turn whip & seek parity across 3 stiffnesses', () => {
  // Root walks forward along +Z, halts sharply at t = 1.5, turns smoothly at t = 2.5..3.2
  const rootFn = (t, out) => {
    const moveU = K.clamp(t / 1.5, 0, 1);
    const z = 2.8 * (moveU < 0.8 ? moveU / 0.8 * 0.85 : 0.85 + 0.15 * K.minJerk((moveU - 0.8) / 0.2));
    const yaw = 1.2 * K.minJerk(K.clamp((t - 2.4) / 0.7, 0, 1));
    if (out) {
      out.pos[0] = 0; out.pos[1] = 0; out.pos[2] = z;
      out.yaw = yaw;
      return out;
    }
    return { pos: [0, 0, z], yaw };
  };

  for (const stiffness of [0.7, 1.0, 1.6]) {
    const opts = { lags: [0.045, 0.095, 0.15], weights: [0.4, 0.75, 1.0], stiffness };
    const cruise = K.evalFollowThroughLag(rootFn, 0.8, opts);
    assert.ok(cruise.tipTrailPitch > 0.05, 'Coat/hair must trail behind during forward walk');
    assert.ok(
      Math.abs(cruise.segments[2].trailPitch) > Math.abs(cruise.segments[0].trailPitch),
      'Tip segment must deflect more than waist/collar root',
    );
    const turn = K.evalFollowThroughLag(rootFn, 2.85, opts);
    assert.ok(turn.tipLateralWhip < -0.05, 'Positive yaw turn must whip hem laterally opposite turn');

    // Sharp deceleration halt must kick garment hem forward (trailPitch < 0) before settling
    let sawForwardKick = false;
    for (let t = 1.32; t <= 1.72; t += 0.02) {
      const f = K.evalFollowThroughLag(rootFn, t, opts);
      if (f.tipTrailPitch < -0.02) sawForwardKick = true;
    }
    assert.ok(sawForwardKick, `Expected deceleration forward whip-kick at stiffness=${stiffness}`);

    // Scalar 1D channel mode
    const scalarRes = K.evalFollowThroughLag((tau) => Math.sin(2.5 * tau), 1.2, opts);
    assert.equal(scalarRes.mode, 'scalar');
    assert.equal(scalarRes.segments.length, 3);

    const times = Array.from({ length: 40 }, (_, i) => i * 0.1);
    assertSeekParity(`evalFollowThroughLag(k=${stiffness})`, times, (t) =>
      K.evalFollowThroughLag(rootFn, t, opts),
    );
  }
});

test('evalBreathCycle: asymmetric 40/60 cycle, exertion scaling, phrase inhale & wristLock across 3 scales', () => {
  // Verify asymmetric peak near ~41% of breath cycle
  let peakPhi = 0;
  let peakVal = -1;
  const baseRate = 0.22;
  const period = 1 / baseRate;
  for (let i = 0; i <= 200; i++) {
    const phi = i / 200;
    const r = K.evalBreathCycle(phi * period, { rateHz: baseRate });
    if (r.baseBreath > peakVal) {
      peakVal = r.baseBreath;
      peakPhi = phi;
    }
  }
  assert.ok(peakPhi >= 0.36 && peakPhi <= 0.45, `Expected asymmetric peak ~0.41, got ${peakPhi}`);

  // Exertion ramp: vigorous activity t in [0, 6], then rest
  const exertionFn = (t) => (t >= 0 && t <= 6 ? 1.0 : 0.0);
  const phraseStarts = [2.0, 5.5, 9.0];

  for (const s of SCALES) {
    const rest = K.evalBreathCycle(1.85, { rateHz: 0.22, exertionFn: 0, scale: s, wristLock: true });
    const exerted = K.evalBreathCycle(5.5, { rateHz: 0.22, exertionFn, scale: s, wristLock: true });
    const recovered = K.evalBreathCycle(32.0, { rateHz: 0.22, exertionFn, scale: s, wristLock: true });

    assert.ok(exerted.exertion > 0.55, `Expected high exertion at t=5.5, got ${exerted.exertion}`);
    assert.ok(exerted.effectiveRateHz > rest.effectiveRateHz + 0.12, 'Exertion must elevate breath rate');
    assert.ok(recovered.exertion < 0.1, `Expected exertion recovery by t=32, got ${recovered.exertion}`);

    // Pre-phrase preparatory inhale ramp [ts - 0.45, ts - 0.08]
    const prePhrase = K.evalBreathCycle(2.0 - 0.10, { rateHz: 0.22, phraseStarts, scale: s, wristLock: true });
    assert.ok(prePhrase.phrasePrepInhale > 0.85, `Expected pre-phrase inhale ramp, got ${prePhrase.phrasePrepInhale}`);

    // Seated wristLock invariant: strictly 0 wrist displacement across all times!
    for (let t = 0; t <= 12; t += 0.25) {
      const b = K.evalBreathCycle(t, { rateHz: 0.22, exertionFn, phraseStarts, scale: s, wristLock: true });
      assert.equal(b.wristOffsetX, 0);
      assert.equal(b.wristOffsetY, 0);
      assert.equal(b.wristOffsetZ, 0);
      assert.equal(b.ikHandLockWeight, 1);
    }

    assertSeekParity(`evalBreathCycle(s=${s})`, [0.3, 1.9, 5.4, 8.92, 15.2], (t) =>
      K.evalBreathCycle(t, { rateHz: 0.22, exertionFn, phraseStarts, scale: s, wristLock: true }),
    );
  }

  // Round 2 P1 Fix #7: Unbounded continuous breath phase across long-form essay durations
  // (zero discontinuity at t = 600 s, t = 1,200 s, or t = 1,775 s).
  const longExertionFn = (t) => {
    if ((t >= 10 && t <= 40) || (t >= 585 && t <= 615) || (t >= 1185 && t <= 1215) || (t >= 1750 && t <= 1775)) {
      return 0.75;
    }
    return 0.1;
  };
  const wrapDelta = (a, b) => {
    let d = b - a;
    if (d < -0.5) d += 1;
    if (d > 0.5) d -= 1;
    return d;
  };
  for (const boundary of [600, 1200, 1775]) {
    const dt = 0.02;
    const before = K.evalBreathCycle(boundary - dt * 0.5, { rateHz: 0.22, exertionFn: longExertionFn, wristLock: true });
    const after = K.evalBreathCycle(boundary + dt * 0.5, { rateHz: 0.22, exertionFn: longExertionFn, wristLock: true });
    const dPhase = wrapDelta(before.phase, after.phase);
    const expectedDPhase = dt * (0.22 + 0.26 * longExertionFn(boundary));
    assert.ok(
      Number.isFinite(before.phase) && Number.isFinite(after.phase) && Math.abs(dPhase - expectedDPhase) < 1e-3,
      `Breath phase discontinuity across t=${boundary} s: dPhase=${dPhase}, expected=${expectedDPhase}`,
    );
    assert.ok(
      Math.abs(after.breath - before.breath) < 0.04,
      `Breath amplitude jump across t=${boundary} s (dt=0.02): ${before.breath} -> ${after.breath}`,
    );
    const eps = 1e-4;
    const bFine = K.evalBreathCycle(boundary - eps, { rateHz: 0.22, exertionFn: longExertionFn, wristLock: true });
    const aFine = K.evalBreathCycle(boundary + eps, { rateHz: 0.22, exertionFn: longExertionFn, wristLock: true });
    assert.ok(
      Math.abs(aFine.breath - bFine.breath) < 0.001,
      `Breath micro-step discontinuity across t=${boundary} s: ${bFine.breath} -> ${aFine.breath}`,
    );
  }
  assertSeekParity('evalBreathCycle(long-form 1775s)', [599.99, 600.01, 1199.99, 1200.01, 1775.0], (t) =>
    K.evalBreathCycle(t, { rateHz: 0.22, exertionFn: longExertionFn, wristLock: true }),
  );
});

// ============================================================================
// 3. IK, SPINE & 4-ROCKER REVERSE FOOT (ik_spine_foot.js)
// ============================================================================
console.log('\n3. Analytical 2-Bone Soft IK, 3-Bone Spine & 4-Rocker Reverse Foot');

test('solve2BoneSoftIK: exact bone lengths, C1 soft-reach clamp, zero flips & zero-GC reuse across 3 scales', () => {
  const out = {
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

  for (const s of SCALES) {
    const L1 = 0.30 * s;
    const L2 = 0.28 * s;
    const L = L1 + L2;
    const soft = 0.05 * L;
    const dStart = L - soft;

    // 1. C1 continuity at d = L - s_soft (left value & slope === right value & slope)
    const eps = 1e-6;
    const fL = K.evalSoftReachDist(dStart - eps, L1, L2, soft);
    const f0 = K.evalSoftReachDist(dStart, L1, L2, soft);
    const fR = K.evalSoftReachDist(dStart + eps, L1, L2, soft);
    const slopeL = (f0 - fL) / eps;
    const slopeR = (fR - f0) / eps;
    assert.ok(Math.abs(slopeL - 1.0) < 1e-4 && Math.abs(slopeR - 1.0) < 1e-4, `Soft-reach slope break: ${slopeL} vs ${slopeR}`);

    // 2. Over-reach cushions smoothly & never snaps straight to 180 deg singularity
    const nearOver = K.solve2BoneSoftIK([0, 1.4 * s, 0], [0, 1.4 * s, 1.08 * L], L1, L2, 0.35, { limbType: 'arm', softZone: soft }, out);
    assert.strictEqual(nearOver, out);
    assert.ok(nearOver.softClamped, 'Expected softClamped = true on 1.08x reach');
    assert.ok(nearOver.effDist < L, 'Soft reach must asymptotically stay < L1 + L2');
    assert.ok(nearOver.hingeAngle > 0.08, `Expected smooth elbow cushion on 1.08x reach, got ${nearOver.hingeAngle}`);

    const farOver = K.solve2BoneSoftIK([0, 1.4 * s, 0], [0, 1.4 * s, 2.0 * L], L1, L2, 0.35, { limbType: 'arm', softZone: soft }, out);
    assert.ok(farOver.effDist < L && farOver.hingeAngle > 0, 'Extreme 2x over-reach must remain strictly < L without NaN');

    // 3. Zero flips & exact bone lengths across continuous forward -> overhead -> desk arc sweep
    // (explicitly sweeps right through the antipodal ray (0, +0.882, +0.471)!)
    let prevBend = null;
    const origin = [0.18 * s, 1.42 * s, 0];
    for (let i = 0; i <= 90; i++) {
      const ang = -0.8 + (i / 90) * 2.4; // Sweeps from low desk reach through exact antipode up overhead
      const r = 0.82 * L;
      const target = [origin[0], origin[1] + r * Math.sin(ang), r * Math.cos(ang)];
      const ik = K.solve2BoneSoftIK(origin, target, L1, L2, 0.35, { limbType: 'arm' });
      const d1 = Math.hypot(ik.mid[0] - origin[0], ik.mid[1] - origin[1], ik.mid[2] - origin[2]);
      const d2 = Math.hypot(ik.end[0] - ik.mid[0], ik.end[1] - ik.mid[1], ik.end[2] - ik.mid[2]);
      assert.ok(Math.abs(d1 - L1) < 1e-11, `Upper bone length drift: ${d1} vs ${L1}`);
      assert.ok(Math.abs(d2 - L2) < 1e-11, `Lower bone length drift: ${d2} vs ${L2}`);
      if (prevBend) {
        const dot = prevBend[0] * ik.bendDir[0] + prevBend[1] * ik.bendDir[1] + prevBend[2] * ik.bendDir[2];
        assert.ok(dot > 0.985, `Elbow flip detected at step ${i}: bendDir dot = ${dot}`);
      }
      prevBend = ik.bendDir.slice();
    }

    // 4. Leg IK knee bends cleanly forward (+Z) in pelvis frame
    const legIK = K.solve2BoneSoftIK([0, 0.92 * s, 0], [0, 0.12 * s, 0.05 * s], 0.43 * s, 0.43 * s, 0, { limbType: 'leg' });
    assert.ok(legIK.mid[2] > 0.05 * s, `Expected forward knee bend (+Z), got z=${legIK.mid[2]}`);
  }
});

test('distributeSpine: White & Panjabi 42/35/23 pitch, 12/38/50 yaw, +/-8 deg lumbar cap & cephalocaudal lag', () => {
  // 1. Exact moderate-angle weight split
  const mod = K.distributeSpine(20 * DEG, 20 * DEG, 10 * DEG, { cervicalCoupling: 0 });
  assert.ok(Math.abs(mod.lumbar.pitch / (20 * DEG) - 0.42) < 1e-9);
  assert.ok(Math.abs(mod.thoracic.pitch / (20 * DEG) - 0.35) < 1e-9);
  assert.ok(Math.abs(mod.cervical.pitch / (20 * DEG) - 0.23) < 1e-9);
  assert.ok(Math.abs(mod.lumbar.yaw / (20 * DEG) - 0.12) < 1e-9);
  assert.ok(Math.abs(mod.thoracic.yaw / (20 * DEG) - 0.38) < 1e-9);
  assert.ok(Math.abs(mod.cervical.yaw / (20 * DEG) - 0.50) < 1e-9);

  // 2. Strict rigid lumbar facet cap (+/- 8 deg) across 3 extreme turn requests
  for (const extremeYaw of [75 * DEG, -90 * DEG, 110 * DEG]) {
    const sp = K.distributeSpine(15 * DEG, extremeYaw, 0);
    assert.ok(Math.abs(sp.lumbar.yaw) <= 8 * DEG + 1e-12, `Lumbar facet cap violated: ${sp.lumbar.yaw / DEG} deg`);
    assert.ok(sp.lumbarYawClamped, 'Expected lumbarYawClamped flag on extreme yaw');
    assert.ok(Math.abs(sp.cervical.yaw) > Math.abs(sp.thoracic.yaw), 'Cervical must carry largest axial share');
  }

  // 3. Cephalocaudal phase ordering on ramp turn starting at t = 0.50
  const turnYawFn = (t) => 60 * DEG * K.minJerk(K.clamp((t - 0.5) / 0.5, 0, 1));
  const atEarly = K.distributeSpine(0, turnYawFn, 0, { t: 0.62 });
  assert.ok(atEarly.cervical.yaw > 0, 'Cervical must lead turn onset');
  assert.ok(atEarly.thoracic.yaw > 0, 'Thoracic follows cervical (90 ms lag)');
  assert.equal(atEarly.lumbar.yaw, 0, 'Lumbar (170 ms lag) must still be at 0 at t=0.62');
});

test('evalReverseFoot: 0.000 mm stance foot slip, zero floor penetration & multi-stride continuity across 3 scales', () => {
  for (const s of SCALES) {
    const strideLen = 1.36 * s;
    const stepHeight = 0.030 * s;
    const floorY = 0.05; // Non-zero floor elevation test
    let maxStanceSlip = 0;
    let maxSwingToeClearance = 0;

    // Track pinned landmarks across 3 continuous strides (phase 0.0 -> 3.0)
    let prevHeel = null, prevBall = null, prevToe = null;
    let prevCycle = -1;

    const totalSamples = 1800;
    for (let i = 0; i <= totalSamples; i++) {
      const phase = (i / totalSamples) * 3.0;
      const rf = K.evalReverseFoot(phase, strideLen, stepHeight, null, { scale: s, floorY });

      // Zero floor penetration on every single landmark (stance & swing!)
      const minY = Math.min(rf.heel[1], rf.ball[1], rf.toe[1]);
      assert.ok(minY >= floorY - 1e-12, `Floor penetration at s=${s}, phase=${phase}: minY=${minY}`);

      if (rf.isStance) {
        if (rf.cycleIndex === prevCycle) {
          // Any landmark touching the ground (within 1e-9 of floorY) must have 0.000 mm horizontal slip!
          if (Math.abs(rf.heel[1] - floorY) < 1e-9 && prevHeel && Math.abs(prevHeel[1] - floorY) < 1e-9) {
            const slip = Math.hypot(rf.heel[0] - prevHeel[0], rf.heel[2] - prevHeel[2]);
            if (slip > maxStanceSlip) maxStanceSlip = slip;
          }
          if (Math.abs(rf.ball[1] - floorY) < 1e-9 && prevBall && Math.abs(prevBall[1] - floorY) < 1e-9) {
            const slip = Math.hypot(rf.ball[0] - prevBall[0], rf.ball[2] - prevBall[2]);
            if (slip > maxStanceSlip) maxStanceSlip = slip;
          }
          if (Math.abs(rf.toe[1] - floorY) < 1e-9 && prevToe && Math.abs(prevToe[1] - floorY) < 1e-9) {
            const slip = Math.hypot(rf.toe[0] - prevToe[0], rf.toe[2] - prevToe[2]);
            if (slip > maxStanceSlip) maxStanceSlip = slip;
          }
        }
        prevHeel = rf.heel.slice();
        prevBall = rf.ball.slice();
        prevToe = rf.toe.slice();
        prevCycle = rf.cycleIndex;
      } else {
        const clear = minY - floorY;
        if (clear > maxSwingToeClearance) maxSwingToeClearance = clear;
        prevHeel = prevBall = prevToe = null;
      }
    }

    assert.ok(maxStanceSlip < 1e-12, `Stance slip detected at s=${s}: ${(maxStanceSlip * 1000).toFixed(6)} mm`);
    assert.ok(
      maxSwingToeClearance >= 0.020 * s && maxSwingToeClearance <= 0.065 * s,
      `Swing clearance out of range at s=${s}: ${maxSwingToeClearance}`,
    );

    // Continuity across toe-off (0.61) and stride boundary (1.00)
    const preTO = K.evalReverseFoot(0.61 - 1e-5, strideLen, stepHeight, null, { scale: s, floorY });
    const postTO = K.evalReverseFoot(0.61 + 1e-5, strideLen, stepHeight, null, { scale: s, floorY });
    const jumpTO = Math.hypot(
      postTO.ankle[0] - preTO.ankle[0],
      postTO.ankle[1] - preTO.ankle[1],
      postTO.ankle[2] - preTO.ankle[2],
    );
    assert.ok(jumpTO < 1e-3, `Toe-off discontinuity: ${jumpTO}`);

    const preHS = K.evalReverseFoot(1.0 - 1e-5, strideLen, stepHeight, null, { scale: s, floorY });
    const postHS = K.evalReverseFoot(1.0 + 1e-5, strideLen, stepHeight, null, { scale: s, floorY });
    const jumpHS = Math.hypot(
      postHS.ankle[0] - preHS.ankle[0],
      postHS.ankle[1] - preHS.ankle[1],
      postHS.ankle[2] - preHS.ankle[2],
    );
    assert.ok(jumpHS < 1e-3, `Heel-strike stride boundary discontinuity: ${jumpHS}`);

    // Verify all 4 rockers + swing occur in strict order with rotated footYaw = 45 deg
    const seen = [];
    for (let i = 0; i < 100; i++) {
      const rfYaw = K.evalReverseFoot(i / 100, strideLen, stepHeight, null, { scale: s, floorY, footYaw: Math.PI / 4 });
      if (seen[seen.length - 1] !== rfYaw.rockerName) seen.push(rfYaw.rockerName);
    }
    assert.deepEqual(seen, ['heel', 'ankle', 'ball', 'toe', 'swing']);
  }
});

// ============================================================================
// 4. BIOMECHANICAL LOCOMOTION, TRANSFERS, TURNS & REACHING (locomotion.js)
// ============================================================================
console.log('\n4. Locomotion, Sit-to-Stand / Stand-to-Sit, Turn-Walk-Turn & Curved Reach');

test('evalGaitPose: 61/39 ratio, 4.5 cm vault, 2.5 cm sway, +/-4.5 deg obliq, 15-35 deg elbow & 0.000 mm slip across 3 scales', () => {
  for (const s of SCALES) {
    let minY = Infinity, maxY = -Infinity;
    let minX = Infinity, maxX = -Infinity;
    let maxRoll = 0;
    let minElbow = Infinity, maxElbow = -Infinity;
    let maxSlipR = 0, maxSlipL = 0;
    let prevR = null, prevL = null;

    const samples = 400;
    for (let i = 0; i <= samples; i++) {
      const phase = (i / samples) * 2.0;
      const g = K.evalGaitPose(phase, 1.3, s);

      if (i === 0) {
        assert.ok(Math.abs(g.stanceFraction - 0.61) < 1e-9, `Expected 61% stance, got ${g.stanceFraction}`);
        assert.ok(Math.abs(g.doubleSupportFraction - 0.11) < 1e-9, `Expected 11% DS, got ${g.doubleSupportFraction}`);
        assert.ok(g.pelvisThoraxPhaseDeg > 155, `Expected anti-phase counter-rotation at 1.3 m/s, got ${g.pelvisThoraxPhaseDeg}`);
      }

      if (g.comVaultY < minY) minY = g.comVaultY;
      if (g.comVaultY > maxY) maxY = g.comVaultY;
      if (g.comSwayX < minX) minX = g.comSwayX;
      if (g.comSwayX > maxX) maxX = g.comSwayX;
      if (Math.abs(g.pelvisRoll) > maxRoll) maxRoll = Math.abs(g.pelvisRoll);
      minElbow = Math.min(minElbow, g.rightElbowFlex, g.leftElbowFlex);
      maxElbow = Math.max(maxElbow, g.rightElbowFlex, g.leftElbowFlex);

      // Verify rigid lumbar cap during gait
      assert.ok(Math.abs(g.spine.lumbar.yaw) <= 8 * DEG + 1e-12);

      // Verify 0.000 mm stance slip on both feet
      const checkFoot = (ft, prev) => {
        let slip = 0;
        if (ft.isStance && prev && prev.cycleIndex === ft.cycleIndex) {
          for (const k of ['heel', 'ball', 'toe']) {
            if (Math.abs(ft[k][1]) < 1e-9 && Math.abs(prev[k][1]) < 1e-9) {
              slip = Math.max(slip, Math.hypot(ft[k][0] - prev[k][0], ft[k][2] - prev[k][2]));
            }
          }
        }
        return slip;
      };
      maxSlipR = Math.max(maxSlipR, checkFoot(g.rightFoot, prevR));
      maxSlipL = Math.max(maxSlipL, checkFoot(g.leftFoot, prevL));
      prevR = g.rightFoot.isStance
        ? { cycleIndex: g.rightFoot.cycleIndex, heel: g.rightFoot.heel.slice(), ball: g.rightFoot.ball.slice(), toe: g.rightFoot.toe.slice() }
        : null;
      prevL = g.leftFoot.isStance
        ? { cycleIndex: g.leftFoot.cycleIndex, heel: g.leftFoot.heel.slice(), ball: g.leftFoot.ball.slice(), toe: g.leftFoot.toe.slice() }
        : null;
    }

    const vaultP2P = maxY - minY;
    const swayHalf = 0.5 * (maxX - minX);
    assert.ok(Math.abs(vaultP2P - 0.045 * s) < 0.002 * s, `Vault P2P mismatch at s=${s}: ${vaultP2P}`);
    assert.ok(Math.abs(swayHalf - 0.025 * s) < 0.0015 * s, `Sway half-amp mismatch at s=${s}: ${swayHalf}`);
    assert.ok(Math.abs(maxRoll / DEG - 4.5) < 0.15, `Pelvic obliquity mismatch: ${maxRoll / DEG} deg`);
    assert.ok(minElbow >= 14.9 * DEG && maxElbow <= 35.1 * DEG, `Elbow range [${minElbow / DEG}, ${maxElbow / DEG}] deg`);
    assert.ok(maxSlipR < 1e-12 && maxSlipL < 1e-12, `Gait stance slip: R=${maxSlipR}, L=${maxSlipL}`);

    // Speed-dependent pelvis/thorax coordination shifts more in-phase at slow speed (0.5 m/s)
    const slowGait = K.evalGaitPose(0.25, 0.5, s);
    assert.ok(slowGait.pelvisThoraxPhaseDeg < 75, `Slow walk should be more in-phase, got ${slowGait.pelvisThoraxPhaseDeg}`);

    assertSeekParity(`evalGaitPose(s=${s})`, [0.0, 0.21, 0.54, 0.87, 1.63], (ph) =>
      K.evalGaitPose(ph, 1.3, s),
    );
  }
});

test('Schenkman 4-phase Sit-to-Stand & Kralj asymmetric Stand-to-Sit across 3 scales', () => {
  for (const s of SCALES) {
    // Schenkman Phase I invariant: trunk leans 35–45 deg forward BEFORE seat-off while pelvis remains on seat!
    const preSeatOff = K.evalSitToStand(0.345, s);
    assert.equal(preSeatOff.seatContact, true, 'Pelvis must still be on seat before u=0.35');
    assert.ok(Math.abs(preSeatOff.pelvisLift) < 1e-9, `Pelvis lifted before seat-off: ${preSeatOff.pelvisLift}`);
    assert.ok(
      preSeatOff.trunkPitch >= 35 * DEG && preSeatOff.trunkPitch <= 45 * DEG,
      `Pre-seat-off trunk pitch must be 35-45 deg, got ${preSeatOff.trunkPitch / DEG}`,
    );

    const postSeatOff = K.evalSitToStand(0.52, s);
    assert.equal(postSeatOff.seatContact, false);
    assert.ok(postSeatOff.ankleDorsiflexion >= 20 * DEG && postSeatOff.ankleDorsiflexion <= 25 * DEG);

    const standEnd = K.evalSitToStand(1.0, s);
    assert.ok(Math.abs(standEnd.trunkPitch) < 1e-6);
    assert.ok(standEnd.pelvisLift > 0.30 * s);

    // Kralj Stand-to-Sit asymmetry (NOT time-reversal of STS!)
    const sisMid = K.evalStandToSit(0.50, s);
    const stsMirror = K.evalSitToStand(0.50, s);
    assert.ok(
      Math.abs(sisMid.pelvisPos[1] - stsMirror.pelvisPos[1]) > 0.03 * s,
      'SIS must be genuinely asymmetric from time-reversed STS',
    );
    const sisTouchdown = K.evalStandToSit(0.73, s);
    assert.equal(sisTouchdown.seatContact, true);
    assert.ok(sisTouchdown.cushionCompression > 0.002 * s && sisTouchdown.cushionCompression <= 0.008 * s);
    assert.ok(sisTouchdown.trunkPitch > 30 * DEG, 'Trunk must stay leaned forward at seat touchdown before unfolding');

    const sisEnd = K.evalStandToSit(1.0, s);
    assert.ok(Math.abs(sisEnd.trunkPitch) < 1e-6 && Math.abs(sisEnd.pelvisLift) < 1e-9);
  }
});

test('evalTurnWalkTurn: 180ms head lead, 100ms thorax lead, <=0.095*s sidestep cap & 0.000 mm slip across 3 scales', () => {
  for (const s of SCALES) {
    const cfg = {
      startPos: [0, 0, 0],
      startYaw: 0,
      walkYaw: Math.PI * 0.5,
      endYaw: Math.PI * 1.25,
      walkDist: 2.2 * s,
      walkSpeed: 1.25,
      tStart: 0.5,
      scale: s,
    };

    // 1. Cephalocaudal lead cascade BEFORE pelvis turn starts at tStart = 0.50
    const atHeadLead = K.evalTurnWalkTurn(0.50 - 0.14, cfg); // 140 ms before pelvis: head moving, thorax & pelvis still 0!
    assert.ok(Math.abs(atHeadLead.headYaw) > 1e-4, 'Head must initiate 180 ms before pelvis');
    assert.equal(atHeadLead.thoraxYaw, 0, 'Thorax (100 ms lead) must still be 0 at -140 ms');
    assert.equal(atHeadLead.pelvisYaw, 0, 'Pelvis must still be 0 before tStart');

    const atThoraxLead = K.evalTurnWalkTurn(0.50 - 0.05, cfg); // 50 ms before pelvis: head & thorax moving, pelvis still 0!
    assert.ok(Math.abs(atThoraxLead.thoraxYaw) > 1e-4, 'Thorax must initiate 100 ms before pelvis');
    assert.ok(Math.abs(atThoraxLead.headYaw) > Math.abs(atThoraxLead.thoraxYaw), 'Head must lead thorax');
    assert.equal(atThoraxLead.pelvisYaw, 0, 'Pelvis still at 0 before tStart');

    // 2. Scan entire sequence: zero slip on planted feet, never both airborne, sidestep <= 0.095*s, caps respected
    const totalDur = atHeadLead.timings.t3 + 0.3;
    let maxSlip = 0;
    let prevL = null, prevR = null;
    for (let i = 0; i <= 500; i++) {
      const t = (i / 500) * totalDur;
      const st = K.evalTurnWalkTurn(t, cfg);
      assert.ok(st.leftFoot.isStance || st.rightFoot.isStance, `Both feet airborne at t=${t}`);
      assert.ok(st.maxSidestepDist <= 0.095 * s + 1e-12, `Sidestep cap exceeded: ${st.maxSidestepDist} > ${0.095 * s}`);
      assert.ok(Math.abs(st.relThoraxYaw) <= 22 * DEG + 1e-9, 'Thorax relative yaw cap exceeded');
      assert.ok(Math.abs(st.relHeadYaw) <= 45 * DEG + 1e-9, 'Head relative yaw cap exceeded');

      if (st.leftFoot.isStance && prevL && prevL.isStance) {
        maxSlip = Math.max(maxSlip, Math.hypot(st.leftFoot.pos[0] - prevL.pos[0], st.leftFoot.pos[2] - prevL.pos[2]));
      }
      if (st.rightFoot.isStance && prevR && prevR.isStance) {
        maxSlip = Math.max(maxSlip, Math.hypot(st.rightFoot.pos[0] - prevR.pos[0], st.rightFoot.pos[2] - prevR.pos[2]));
      }
      prevL = { isStance: st.leftFoot.isStance, pos: st.leftFoot.pos.slice() };
      prevR = { isStance: st.rightFoot.isStance, pos: st.rightFoot.pos.slice() };
    }
    assert.ok(maxSlip < 1e-12, `Turn-Walk-Turn planted foot slip at s=${s}: ${maxSlip}`);

    // Also test right-hand (-180 deg) turn direction for symmetric zero-slip & sidestep cap
    const rightTurnCfg = { ...cfg, startYaw: 0, walkYaw: -Math.PI, endYaw: -Math.PI * 1.5 };
    const rLead = K.evalTurnWalkTurn(0.50 - 0.14, rightTurnCfg);
    assert.ok(rLead.headYaw < -1e-4 && rLead.pelvisYaw === 0, 'Right turn head must lead negatively');
    assert.ok(rLead.maxSidestepDist <= 0.095 * s + 1e-12, 'Right 180 deg turn sidestep exceeded cap');

    assertSeekParity(`evalTurnWalkTurn(s=${s})`, [0.38, 0.72, 1.5, 2.3, 3.1], (t) =>
      K.evalTurnWalkTurn(t, cfg),
    );
  }
});

test('evalCurvedReach: Flash-Hogan psi_0.5 curved via-point + Jeannerod velocity, PGA & early pronation across 3 scales', () => {
  assert.equal(K.evalViaPointBasis(0, 0.5), 0);
  assert.equal(K.evalViaPointBasis(0.5, 0.5), 1.0);
  assert.equal(K.evalViaPointBasis(1, 0.5), 0);

  for (const s of SCALES) {
    const p0 = [0.22 * s, 0.85 * s, 0.12 * s];
    const pf = [0.05 * s, 0.78 * s, 0.52 * s];
    const objW = 0.075 * s;
    const opts = { scale: s, objectWidth: objW, pronationStart: 0, pronationTarget: 60 * DEG };

    const r0 = K.evalCurvedReach(p0, pf, 0, opts);
    const r1 = K.evalCurvedReach(p0, pf, 1, opts);
    assert.ok(Math.hypot(r0.position[0] - p0[0], r0.position[1] - p0[1], r0.position[2] - p0[2]) < 1e-12);
    assert.ok(Math.hypot(r1.position[0] - pf[0], r1.position[1] - pf[1], r1.position[2] - pf[2]) < 1e-12);
    assert.ok(r0.speed < 1e-12 && r1.speed < 1e-12, 'Minimum-jerk reach must have zero endpoint velocity');
    assert.ok(Math.abs(r1.gripAperture - objW) < 1e-12, 'Grip aperture must close flush to objectWidth at u=1');

    let peakSpeedU = 0, peakSpeed = -1;
    let peakAperU = 0, peakAperRatio = -1;
    let maxArcDev = 0;

    for (let i = 0; i <= 200; i++) {
      const u = i / 200;
      const r = K.evalCurvedReach(p0, pf, u, opts);
      if (r.speed > peakSpeed) { peakSpeed = r.speed; peakSpeedU = u; }
      if (r.gripApertureRatio > peakAperRatio) { peakAperRatio = r.gripApertureRatio; peakAperU = u; }
      const straightY = p0[1] + (pf[1] - p0[1]) * r.transportProgress;
      maxArcDev = Math.max(maxArcDev, Math.abs(r.position[1] - straightY));
    }

    assert.ok(maxArcDev > 0.04 * s, `Curved via-point arc deviation too small: ${maxArcDev}`);
    assert.ok(peakSpeedU >= 0.37 && peakSpeedU <= 0.45, `Peak speed timing ${peakSpeedU} outside Jeannerod 38-45%`);
    assert.ok(peakAperU >= 0.65 && peakAperU <= 0.72, `Peak grip aperture timing ${peakAperU} outside 65-72%`);
    assert.ok(peakAperRatio >= 1.20 && peakAperRatio <= 1.30, `PGA ratio ${peakAperRatio} outside 1.20-1.30x`);

    const atHalf = K.evalCurvedReach(p0, pf, 0.50, opts);
    assert.ok(atHalf.pronationProgress >= 0.80, `Forearm pronation must be >=80% by 50% MT, got ${atHalf.pronationProgress}`);

    // Explicit viaPoint verification (with homingExponent = 1.0 so uTr = u = 0.5 hits exact viaPoint)
    const viaPt = [0.20 * s, 1.02 * s, 0.34 * s];
    const atVia = K.evalCurvedReach(p0, pf, 0.5, { homingExponent: 1.0, viaPoint: viaPt, viaU: 0.5 });
    assert.ok(Math.hypot(atVia.position[0] - viaPt[0], atVia.position[1] - viaPt[1], atVia.position[2] - viaPt[2]) < 1e-12);

    assertSeekParity(`evalCurvedReach(s=${s})`, [0.0, 0.2, 0.42, 0.68, 0.9, 1.0], (u) =>
      K.evalCurvedReach(p0, pf, u, opts),
    );
  }
});

// ============================================================================
// 5. TACTILE OBJECT & ENVIRONMENTAL DYNAMICS (tactile_dynamics.js)
// ============================================================================
console.log('\n5. Tactile Dynamics (Settle, Door, Lever, Conical Page, Curl Steam, Wind)');

test('evalSettleMotion: non-penetrating rim-pivot micro-settle across 3 material presets', () => {
  for (const preset of ['ceramic', 'book', 'lantern']) {
    const surfaceY = 0.75;
    const opts = {
      preset,
      tStart: 0.0,
      tLand: 0.80,
      startPos: [0.2, 1.05, 0.1],
      landPos: [0.2, surfaceY, 0.1],
      surfaceY,
    };

    for (let t = 0; t <= 1.6; t += 0.01) {
      const st = K.evalSettleMotion(t, opts);
      assert.ok(st.lowestRimY >= surfaceY - 1e-12, `${preset} penetrated table at t=${t}: ${st.lowestRimY}`);
    }

    // Touchdown continuity at t = tLand
    const pre = K.evalSettleMotion(0.80 - 1e-4, opts);
    const post = K.evalSettleMotion(0.80 + 1e-4, opts);
    assert.ok(Math.abs(post.position[1] - pre.position[1]) < 1e-3, `${preset} Y jump at touchdown`);
    const vLand = Math.abs(pre.position[1] - K.evalSettleMotion(0.79, opts).position[1]) / 0.01;
    assert.ok(vLand < 0.05, `${preset} touchdown vertical speed too harsh: ${vLand} m/s`);

    // Settled at rest after tLand + 0.8 s
    const end = K.evalSettleMotion(1.6, opts);
    assert.ok(Math.abs(end.rockAngle) < 1e-3 && Math.abs(end.position[1] - surfaceY) < 1e-4);
  }
});

test('evalDoorSwing & evalLeverPull: multi-stage tactile kinematics across 3 angular throws', () => {
  for (const openAngle of [75 * DEG, 90 * DEG, 105 * DEG]) {
    // Door open: handle turns before door breaks away
    const preTurn = K.evalDoorSwing(0.10, { mode: 'open', openAngle });
    assert.ok(preTurn.handleAngle > 15 * DEG && preTurn.doorAngle < 1.0 * DEG, 'Handle must pre-turn before breakaway');
    const swung = K.evalDoorSwing(1.5, { mode: 'open', openAngle });
    assert.ok(Math.abs(swung.doorAngle - openAngle) < 3.0 * DEG);

    // Door close: strictly non-negative across sweep, latch & post-contact jamb rebound
    for (let t = 0; t <= 1.6; t += 0.015) {
      const cl = K.evalDoorSwing(t, { mode: 'close', openAngle, duration: 1.2 });
      assert.ok(Number.isFinite(cl.doorAngle) && cl.doorAngle >= -1e-12, `Door passed through jamb stop: ${cl.doorAngle}`);
    }
    // Exact endpoint finiteness check at u = 0, 0.5, 1 for both 'open' and 'close' across 3 durations
    for (const dur of [0.9, 1.2, 1.4]) {
      for (const mode of ['open', 'close']) {
        for (const u of [0, 0.5, 1]) {
          const st = K.evalDoorSwing(u * dur, { mode, openAngle, duration: dur });
          assert.ok(
            Number.isFinite(st.doorAngle) &&
              Number.isFinite(st.handleAngle) &&
              Number.isFinite(st.angularVelocity) &&
              st.doorAngle >= 0,
            `evalDoorSwing non-finite/negative at mode=${mode}, dur=${dur}, u=${u}: ${JSON.stringify(st)}`,
          );
          if (mode === 'close' && u === 1) {
            assert.ok(Math.abs(st.doorAngle) < 1e-12, `Expected 0 doorAngle at close u=1, got ${st.doorAngle}`);
          }
        }
      }
    }
    const midSweep = K.evalDoorSwing(0.40, { mode: 'close', openAngle, duration: 1.2 });
    const midLatch = K.evalDoorSwing(1.05, { mode: 'close', openAngle, duration: 1.2 });
    assert.ok(Math.abs(midSweep.angularVelocity) > Math.abs(midLatch.angularVelocity) * 2.0, 'Latch zone must be distinctly slower than sweep zone');

    // Lever pull: preload <= 5%, peak velocity near breakaway midpoint, clean detent arrive
    const leverOpts = { startAngle: -openAngle * 0.4, endAngle: openAngle * 0.4 };
    const preEnd = K.evalLeverPull(0.22, leverOpts);
    assert.ok(preEnd.normalizedProgress <= 0.05 && preEnd.normalizedProgress >= 0.03);
    let peakVelU = 0, peakVel = 0;
    for (let i = 0; i <= 200; i++) {
      const u = i / 200;
      const lv = K.evalLeverPull(u, leverOpts);
      if (Math.abs(lv.angularVelocity) > peakVel && lv.stage === 'breakaway') {
        peakVel = Math.abs(lv.angularVelocity);
        peakVelU = u;
      }
    }
    assert.ok(peakVelU >= 0.40 && peakVelU <= 0.54, `Lever breakaway velocity peak at u=${peakVelU}`);
    const lvEnd = K.evalLeverPull(1.0, leverOpts);
    assert.ok(Math.abs(lvEnd.angle - leverOpts.endAngle) < 1e-9);
  }
});

test('evalConicalPagePoint: Hong-Card-Chen 0.000% isometric paper stretch across 3 curl regimes', () => {
  const configs = [
    { width: 0.14, height: 0.21, progress: 0.25, thetaMin: 0.55 },
    { width: 0.16, height: 0.24, progress: 0.50, thetaMin: 0.62 },
    { width: 0.20, height: 0.28, progress: 0.78, thetaMin: 0.75 },
  ];
  const eps = 1e-5;
  let maxStretchPct = 0;

  for (const cfg of configs) {
    const sched = K.evalConicalPageSchedule(cfg.progress, cfg.height, { thetaMin: cfg.thetaMin });
    const opts = { width: cfg.width, height: cfg.height };

    // 1. Spine x = 0 stays strictly fixed at (0, y, 0)
    for (const v of [0, 0.25, 0.5, 0.75, 1.0]) {
      const sp = K.evalConicalPagePoint(0, v, sched.theta, sched.rho, sched.apexY, opts);
      assert.ok(Math.abs(sp[0]) < 1e-12 && Math.abs(sp[2]) < 1e-12 && Math.abs(sp[1] - v * cfg.height) < 1e-12);
    }

    // 2. Verify exact first fundamental form: |dP/dx| === 1, |dP/dy| === 1, (dP/dx).(dP/dy) === 0!
    for (const u of [0.1, 0.35, 0.65, 0.92]) {
      for (const v of [0.1, 0.4, 0.7, 0.95]) {
        const pxP = K.evalConicalPagePoint(u + eps / cfg.width, v, sched.theta, sched.rho, sched.apexY, opts);
        const pxM = K.evalConicalPagePoint(u - eps / cfg.width, v, sched.theta, sched.rho, sched.apexY, opts);
        const pyP = K.evalConicalPagePoint(u, v + eps / cfg.height, sched.theta, sched.rho, sched.apexY, opts);
        const pyM = K.evalConicalPagePoint(u, v - eps / cfg.height, sched.theta, sched.rho, sched.apexY, opts);

        const dPx = [(pxP[0] - pxM[0]) / (2 * eps), (pxP[1] - pxM[1]) / (2 * eps), (pxP[2] - pxM[2]) / (2 * eps)];
        const dPy = [(pyP[0] - pyM[0]) / (2 * eps), (pyP[1] - pyM[1]) / (2 * eps), (pyP[2] - pyM[2]) / (2 * eps)];

        const lenX = Math.hypot(dPx[0], dPx[1], dPx[2]);
        const lenY = Math.hypot(dPy[0], dPy[1], dPy[2]);
        const shear = Math.abs(dPx[0] * dPy[0] + dPx[1] * dPy[1] + dPx[2] * dPy[2]);

        const stretchPct = Math.max(Math.abs(lenX - 1), Math.abs(lenY - 1)) * 100;
        if (stretchPct > maxStretchPct) maxStretchPct = stretchPct;

        assert.ok(stretchPct < 1e-4, `Paper stretched ${stretchPct.toFixed(6)}% at (${u}, ${v})`);
        assert.ok(shear < 1e-6, `Paper sheared ${shear} at (${u}, ${v})`);
      }
    }

    // 3. Page corner sync helper matches exact (0.92, 0.86) point
    const corner = K.evalConicalPageCorner(cfg.progress, cfg.width, cfg.height, { thetaMin: cfg.thetaMin });
    const direct = K.evalConicalPagePoint(0.92, 0.86, sched.theta, sched.rho, sched.apexY, opts);
    assert.ok(Math.hypot(corner[0] - direct[0], corner[1] - direct[1], corner[2] - direct[2]) < 1e-12);
  }
  // 4. Direct 5-arg signature evalConicalPagePoint(u, v, theta, rho, apexY) & zero-GC out reuse
  const pOut = [0, 0, 0];
  const p5 = K.evalConicalPagePoint(0.5, 0.5, 0.7, 1.1, -0.4, null, pOut);
  assert.strictEqual(p5, pOut);
  assert.ok(Number.isFinite(p5[0]) && Number.isFinite(p5[1]) && Number.isFinite(p5[2]));

  console.log(`         (measured max conical page stretch = ${maxStretchPct.toExponential(3)}%)`);
});

test('evalCurlSteam: Bridson divergence-free 2D/3D curl field (< 1e-7 div), solid boundary ramp & seek parity', () => {
  // 4th-order central difference stencil: (-f(x+2h) + 8f(x+h) - 8f(x-h) + f(x-2h)) / (12h)
  // eliminates O(h^2) truncation error so we measure true mathematical divergence.
  const h = 1e-4;
  const points = [
    [0.12, 0.85, -0.04], // Free flow
    [-0.31, 0.77, 0.27], // Inside solid boundary ramp zone (0.75..0.79)
    [0.44, 1.12, 0.51],  // High plume
  ];

  let maxDiv = 0;
  for (const mode of ['3d', '2d']) {
    for (const p of points) {
      const opts = { mode, frequency: 3.2, octaves: 3, solidSurfaceY: 0.75, boundaryRampWidth: 0.04 };
      const deriv = (axis) => {
        const q = (delta) => {
          const pt = [p[0], p[1], p[2]];
          pt[axis] += delta;
          return K.evalCurlSteam(pt, 2.4, opts).velocity[axis];
        };
        return (-q(2 * h) + 8 * q(h) - 8 * q(-h) + q(-2 * h)) / (12 * h);
      };
      const div = Math.abs(deriv(0) + deriv(1) + deriv(2));
      if (div > maxDiv) maxDiv = div;
      assert.ok(div < 1e-7, `${mode} curl-noise divergence too large at [${p}]: ${div}`);
    }
  }
  console.log(`         (measured max 2D/3D curl-noise divergence = ${maxDiv.toExponential(3)})`);

  // Solid boundary ramp zeroes velocity cleanly at solid surface (y <= solidSurfaceY - eps)
  const atSolid = K.evalCurlSteam([0.1, 0.74, 0.1], 1.5, { solidSurfaceY: 0.75, eps: 0.002 });
  assert.equal(atSolid.boundaryRamp, 0);
  assert.equal(Math.hypot(atSolid.velocity[0], atSolid.velocity[1], atSolid.velocity[2]), 0);

  // Plume ribbon alpha fades cleanly to 0 at age = 0 and age = 1
  const a0 = K.evalCurlSteam([0, 0.75, 0], 1.2, { age: 0, plumeHeight: 0.35 });
  const aMid = K.evalCurlSteam([0, 0.75, 0], 1.2, { age: 0.4, plumeHeight: 0.35 });
  const a1 = K.evalCurlSteam([0, 0.75, 0], 1.2, { age: 1, plumeHeight: 0.35 });
  assert.equal(a0.alpha, 0);
  assert.ok(aMid.alpha > 0.5);
  assert.equal(a1.alpha, 0);

  assertSeekParity('evalCurlSteam', [0.1, 1.4, 3.7, 8.2, 14.9], (t) =>
    K.evalCurlSteam([0.1, 0.75, -0.2], t, { age: 0.5, plumeHeight: 0.35, solidSurfaceY: 0.75 }),
  );
});

test('evalWindGust: Sousa exact length preservation (< 1e-12) & 3-tier irrational ratios across 3 heights', () => {
  const heights = [1.5, 3.0, 5.2];
  for (const H of heights) {
    const localPos = [0.25, H, -0.15];
    const r0 = Math.hypot(localPos[0], localPos[1], localPos[2]);
    let minGust = Infinity, maxGust = -Infinity;

    for (let t = 0; t <= 16; t += 0.2) {
      const w = K.evalWindGust([3.5, 0, -2.0], t, { localPos, maxHeight: 5.5, windDir: [0.8, 0, 0.6], seed: 3 });
      const r1 = Math.hypot(w.localPosition[0], w.localPosition[1], w.localPosition[2]);
      assert.ok(Math.abs(r1 - r0) < 1e-12, `Trunk stretched at H=${H}, t=${t}: |${r1} - ${r0}|`);
      if (w.gustEnvelope < minGust) minGust = w.gustEnvelope;
      if (w.gustEnvelope > maxGust) maxGust = w.gustEnvelope;

      // Irrational frequency ratios verified
      assert.ok(Math.abs(w.frequencies[1] / w.frequencies[0] - Math.sqrt(7)) < 1e-12);
      assert.ok(Math.abs(w.frequencies[2] / w.frequencies[0] - Math.PI * Math.sqrt(13)) < 1e-12);
    }
    assert.ok(maxGust - minGust > 0.25, 'Gust envelope must modulate dynamically over time');

    assertSeekParity(`evalWindGust(H=${H})`, [0.0, 2.3, 6.8, 11.4, 24.7], (t) =>
      K.evalWindGust([3.5, 0, -2.0], t, { localPos, maxHeight: 5.5 }),
    );
  }
});

// ============================================================================
// 6. GLOBAL STANDALONE HYGIENE & CLEAN PROVENANCE CHECK
// ============================================================================
console.log('\n6. Standalone Pure ESM & Provenance Hygiene Audit');

test('Zero-GC out-object reuse across every structured kinematics evaluator', () => {
  const sOut = K.evalExactSpring(0, 0, 1, 0, 64, 16, 0.1);
  assert.strictEqual(K.evalExactSpring(0, 0, 1, 0, 64, 16, 0.2, sOut), sOut);

  const pOut = K.evalCoupledPendulum(() => [0, 1, 0], 1.0);
  assert.strictEqual(K.evalCoupledPendulum(() => [0, 1, 0], 1.5, null, pOut), pOut);

  const fOut = K.evalFollowThroughLag((t) => ({ pos: [0, 0, t], yaw: 0 }), 1.0);
  assert.strictEqual(K.evalFollowThroughLag((t) => ({ pos: [0, 0, t], yaw: 0 }), 1.2, null, fOut), fOut);

  const bOut = K.evalBreathCycle(1.0);
  assert.strictEqual(K.evalBreathCycle(2.0, null, bOut), bOut);

  const spOut = K.distributeSpine(0.2, 0.3, 0.1);
  assert.strictEqual(K.distributeSpine(0.4, 0.5, 0.05, null, spOut), spOut);

  const rfOut = K.evalReverseFoot(0.2, 1.36, 0.03);
  assert.strictEqual(K.evalReverseFoot(0.7, 1.36, 0.03, null, null, rfOut), rfOut);

  const gOut = K.evalGaitPose(0.2, 1.3, 1.0);
  assert.strictEqual(K.evalGaitPose(0.6, 1.3, 1.0, null, gOut), gOut);

  const stsOut = K.evalSitToStand(0.3, 1.0);
  assert.strictEqual(K.evalSitToStand(0.7, 1.0, null, stsOut), stsOut);

  const sisOut = K.evalStandToSit(0.3, 1.0);
  assert.strictEqual(K.evalStandToSit(0.7, 1.0, null, sisOut), sisOut);

  const twtOut = K.evalTurnWalkTurn(0.5, { scale: 1.0 });
  assert.strictEqual(K.evalTurnWalkTurn(1.2, { scale: 1.0 }, twtOut), twtOut);

  const rcOut = K.evalCurvedReach([0, 0.8, 0], [0, 0.8, 0.5], 0.3);
  assert.strictEqual(K.evalCurvedReach([0, 0.8, 0], [0, 0.8, 0.5], 0.7, null, rcOut), rcOut);

  const stOut = K.evalSettleMotion(0.5);
  assert.strictEqual(K.evalSettleMotion(0.9, null, stOut), stOut);

  const drOut = K.evalDoorSwing(0.5);
  assert.strictEqual(K.evalDoorSwing(0.9, null, drOut), drOut);

  const lvOut = K.evalLeverPull(0.3);
  assert.strictEqual(K.evalLeverPull(0.8, null, lvOut), lvOut);

  const csOut = K.evalCurlSteam([0, 0.9, 0], 1.0);
  assert.strictEqual(K.evalCurlSteam([0, 0.9, 0], 2.0, null, csOut), csOut);

  const wgOut = K.evalWindGust([0, 0, 0], 1.0);
  assert.strictEqual(K.evalWindGust([0, 0, 0], 2.0, null, wgOut), wgOut);
});

test('All files in src/kinematics/ are zero-dependency pure ESM with zero hardcoded host paths', () => {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const kinDir = path.resolve(thisDir, '../src/kinematics');
  const files = fs.readdirSync(kinDir).filter((f) => f.endsWith('.js')).sort();
  assert.deepEqual(files, [
    'beverage_flow.js',
    'biomech.js',
    'fallout.js',
    'fire_plume.js',
    'fluid_dynamics.js',
    'gait_cycle.js',
    'ik_spine_foot.js',
    'index.js',
    'leaf_dynamics.js',
    'locomotion.js',
    'motion_track.js',
    'rail_physics.js',
    'sea_field.js',
    'secondary.js',
    'springs.js',
    'tactile_dynamics.js',
    'terrain_gait.js',
    'vehicle_physics.js',
    'voyage.js',
    'water_waves.js',
    'wind_field.js',
  ]);

  const absHomeRegex = new RegExp('\\x2fUsers\\x2f|\\x2fhome\\x2f|C:\\\\Users\\\\', 'i');
  const internalOnly = new Set(['rail_physics.js', 'sea_field.js', 'vehicle_physics.js', 'voyage.js']);
  for (const f of files) {
    const src = fs.readFileSync(path.join(kinDir, f), 'utf8');
    assert.ok(!absHomeRegex.test(src), `Hardcoded host path found in ${f}`);
    // Standalone kinematics files allow only sibling imports; vehicle, rail, sea and voyage physics allow relative internal src/ imports only (no external packages).
    const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of imports) {
      const ok = internalOnly.has(f)
        ? (spec.startsWith('./') || spec.startsWith('../'))
        : spec.startsWith('./');
      assert.ok(ok, `External/non-sibling import "${spec}" in ${f}`);
    }
  }
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.\n`);
if (failed > 0) {
  process.exit(1);
}
