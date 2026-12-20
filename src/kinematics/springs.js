/**
 * NEngine Kinematics — Analytical Springs, Inertialization & Dead-Blending
 *
 * 100% pure ESM, frame-pure, seek-safe, zero-persistent-state animation math.
 *
 * References:
 * - Holden, D. (2020–2023). Spring-It-On: The Game Developer's Spring-Roll-Call &
 *   Dead Blending (The Orange Duck, MIT algorithms).
 * - Bollo, D. (2018). Inertialization: High-Performance Animation Transitions
 *   (GDC 2018).
 */

export const LN2 = Math.LN2;
export const HOLDEN_HALFLIFE_K = 4 * Math.LN2; // ~2.772588722239781
export const EXACT_CRITICAL_HALFLIFE_K = 3.3566939800333226; // Exact 50% decay for (1 + gamma*t)*exp(-gamma*t)

const EPS = 1e-9;

// Ephemeral internal scratch buffers (written before read within each call; zero state retention).
const _evScratch = { x: 0, v: 0 };
const _sdScratch = new Float64Array(2);
const _qScratch0 = new Float64Array(4);
const _qScratch1 = new Float64Array(4);
const _qScratch2 = new Float64Array(4);
const _vScratch0 = new Float64Array(3);

/**
 * Clamp scalar x to [a, b].
 */
export function clamp(x, a = 0, b = 1) {
  return x < a ? a : x > b ? b : x;
}

/**
 * C2 minimum-jerk smoothstep: q(u) = 10u^3 - 15u^4 + 6u^5.
 */
export function minJerk(u) {
  const x = clamp(u, 0, 1);
  return x * x * x * (10 + x * (-15 + 6 * x));
}

/**
 * First derivative of C2 minimum-jerk smoothstep: dq/du = 30u^2(1 - u)^2.
 */
export function minJerkDeriv(u) {
  const x = clamp(u, 0, 1);
  const om = 1 - x;
  return 30 * x * x * om * om;
}

/**
 * Derive spring stiffness & damping from artist-friendly half-life (seconds)
 * and damping ratio zeta (1 = critically damped, <1 = underdamped, >1 = overdamped).
 */
export function springParamsFromHalfLife(halfLife, dampingRatio = 1, opts = null) {
  const h = Math.max(EPS, halfLife);
  const zeta = Math.max(0, dampingRatio);
  const exactCritical = Boolean(opts && opts.exactCritical);
  const envelopeOnly = Boolean(opts && opts.envelopeOnly);

  let gamma;
  let omega;
  let damping;
  let stiffness;

  if (!envelopeOnly && Math.abs(zeta - 1) < 1e-6) {
    damping = (exactCritical ? EXACT_CRITICAL_HALFLIFE_K : HOLDEN_HALFLIFE_K) / h;
    gamma = 0.5 * damping;
    omega = gamma;
    stiffness = gamma * gamma;
  } else {
    gamma = LN2 / h;
    damping = 2 * gamma;
    omega = zeta > EPS ? gamma / zeta : 0;
    stiffness = omega * omega;
  }

  return { stiffness, damping, omega, gamma, dampingRatio: zeta };
}

/**
 * Derive spring stiffness & damping from natural frequency (Hz) and damping ratio.
 */
export function springParamsFromFrequency(frequencyHz, dampingRatio = 1) {
  const omega = Math.max(0, frequencyHz) * 2 * Math.PI;
  const zeta = Math.max(0, dampingRatio);
  const stiffness = omega * omega;
  const damping = 2 * zeta * omega;
  return { stiffness, damping, omega, gamma: 0.5 * damping, dampingRatio: zeta };
}

/**
 * Exact closed-form critically damped spring-damper (zeta = 1, stiffness = (damping/2)^2).
 * Solves: x'' + d*x' + s*x = s*xGoal + d*vGoal over elapsed dt >= 0.
 */
export function evalExactSpringCritical(x0, v0, xGoal, vGoal, stiffness, damping, dt, out = null) {
  const target = out || { x: 0, v: 0 };
  if (!(dt > 0)) {
    target.x = x0;
    target.v = v0;
    return target;
  }

  const gamma = damping > EPS ? 0.5 * damping : Math.sqrt(Math.max(0, stiffness));
  if (!(gamma > EPS)) {
    target.x = x0 + v0 * dt;
    target.v = v0;
    return target;
  }

  const c = xGoal + (2 * vGoal) / gamma;
  const j0 = x0 - c;
  const j1 = v0 + gamma * j0;
  const e = Math.exp(-gamma * dt);

  target.x = e * (j0 + j1 * dt) + c;
  target.v = e * (v0 - gamma * j1 * dt);
  return target;
}

/**
 * Exact closed-form underdamped spring-damper (0 <= zeta < 1, stiffness > (damping/2)^2).
 * Uses the singularity-free cosine-sine form (no atan jump at u0 = 0).
 */
export function evalExactSpringUnderdamped(x0, v0, xGoal, vGoal, stiffness, damping, dt, out = null) {
  const target = out || { x: 0, v: 0 };
  if (!(dt > 0)) {
    target.x = x0;
    target.v = v0;
    return target;
  }

  const s = Math.max(EPS, stiffness);
  const d = Math.max(0, damping);
  const gamma = 0.5 * d;
  const disc = s - gamma * gamma;
  if (disc <= 1e-12 * Math.max(1, s)) {
    return evalExactSpringCritical(x0, v0, xGoal, vGoal, s, 2 * Math.sqrt(s), dt, target);
  }

  const wd = Math.sqrt(disc);
  const c = xGoal + (d * vGoal) / s;
  const u0 = x0 - c;
  const e = Math.exp(-gamma * dt);
  const angle = wd * dt;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);

  target.x = e * (u0 * cosA + ((v0 + gamma * u0) / wd) * sinA) + c;
  target.v = e * (v0 * cosA - ((gamma * v0 + s * u0) / wd) * sinA);
  return target;
}

/**
 * Exact closed-form overdamped spring-damper (zeta > 1, stiffness < (damping/2)^2).
 * Computes the smaller root via lambda1 = s / lambda0 to prevent catastrophic cancellation.
 */
export function evalExactSpringOverdamped(x0, v0, xGoal, vGoal, stiffness, damping, dt, out = null) {
  const target = out || { x: 0, v: 0 };
  if (!(dt > 0)) {
    target.x = x0;
    target.v = v0;
    return target;
  }

  const s = Math.max(0, stiffness);
  const d = Math.max(0, damping);
  const gamma = 0.5 * d;

  // Degenerate pure viscous damper (stiffness ~ 0)
  if (s <= 1e-12) {
    if (d <= 1e-12) {
      target.x = x0 + v0 * dt;
      target.v = v0;
      return target;
    }
    const e = Math.exp(-d * dt);
    target.x = x0 + vGoal * dt + ((v0 - vGoal) * (1 - e)) / d;
    target.v = vGoal + (v0 - vGoal) * e;
    return target;
  }

  const disc = gamma * gamma - s;
  if (disc <= 1e-12 * Math.max(1, gamma * gamma)) {
    return evalExactSpringCritical(x0, v0, xGoal, vGoal, s, d, dt, target);
  }

  const root = Math.sqrt(disc);
  const l0 = gamma + root;
  const l1 = s / l0; // Cancellation-free minor eigenvalue
  const denom = l0 - l1;
  const c = xGoal + (d * vGoal) / s;
  const u0 = x0 - c;
  const j1 = (v0 + l0 * u0) / denom;
  const j0 = u0 - j1;
  const e0 = Math.exp(-l0 * dt);
  const e1 = Math.exp(-l1 * dt);

  target.x = j0 * e0 + j1 * e1 + c;
  target.v = -l0 * j0 * e0 - l1 * j1 * e1;
  return target;
}

/**
 * Unified exact 3-regime analytical spring-damper dispatcher.
 * Automatically selects critical, underdamped, or overdamped closed form with
 * zero integration drift and C1/C2 continuity across the critical boundary.
 */
export function evalExactSpring(x0, v0, xGoal, vGoal, stiffness, damping, dt, out = null) {
  const target = out || { x: 0, v: 0 };
  if (!(dt > 0)) {
    target.x = x0;
    target.v = v0;
    return target;
  }

  const s = Math.max(0, stiffness);
  const d = Math.max(0, damping);
  const gamma = 0.5 * d;
  const delta = s - gamma * gamma;
  const critTol = 1e-7 * Math.max(1, s, gamma * gamma);

  if (Math.abs(delta) <= critTol) {
    return evalExactSpringCritical(x0, v0, xGoal, vGoal, s, d, dt, target);
  }
  if (delta > 0) {
    return evalExactSpringUnderdamped(x0, v0, xGoal, vGoal, s, d, dt, target);
  }
  return evalExactSpringOverdamped(x0, v0, xGoal, vGoal, s, d, dt, target);
}

/**
 * Zero-lag exact spring tracking a linearly moving goal g(tau) = xGoal0 + vGoal * tau.
 */
export function evalExactSpringRamp(x0, v0, xGoal0, vGoal, stiffness, damping, dt, out = null) {
  const target = out || { x: 0, v: 0 };
  if (!(dt > 0)) {
    target.x = x0;
    target.v = v0;
    return target;
  }
  evalExactSpring(x0 - xGoal0, v0 - vGoal, 0, 0, stiffness, damping, dt, target);
  target.x += xGoal0 + vGoal * dt;
  target.v += vGoal;
  return target;
}

function resolveSpringSD(source, fallbackS, fallbackD) {
  if (source && source.stiffness !== undefined && source.damping !== undefined) {
    _sdScratch[0] = source.stiffness;
    _sdScratch[1] = source.damping;
    return _sdScratch;
  }
  if (source && source.halfLife !== undefined) {
    const p = springParamsFromHalfLife(source.halfLife, source.dampingRatio ?? 1, source);
    _sdScratch[0] = p.stiffness;
    _sdScratch[1] = p.damping;
    return _sdScratch;
  }
  if (source && source.frequencyHz !== undefined) {
    const p = springParamsFromFrequency(source.frequencyHz, source.dampingRatio ?? 1);
    _sdScratch[0] = p.stiffness;
    _sdScratch[1] = p.damping;
    return _sdScratch;
  }
  _sdScratch[0] = fallbackS;
  _sdScratch[1] = fallbackD;
  return _sdScratch;
}

/**
 * Evaluate an arbitrary array of spring cue events in closed form at any time t
 * with zero persistent frame-integration state.
 *
 * Each event: { t, g (or xGoal), q (or vGoal, default 0), stiffness?, damping?, halfLife?, dampingRatio? }
 * params: { stiffness, damping, halfLife, dampingRatio, frequencyHz, initialX, initialV, rampTracking }
 */
export function evalEventSpring(events, t, params = {}, out = null) {
  const target = out || { x: 0, v: 0 };
  const p = params || {};

  let baseS = p.stiffness;
  let baseD = p.damping;
  if (baseS === undefined || baseD === undefined) {
    if (p.halfLife !== undefined) {
      const sp = springParamsFromHalfLife(p.halfLife, p.dampingRatio ?? 1, p);
      baseS = sp.stiffness;
      baseD = sp.damping;
    } else if (p.frequencyHz !== undefined) {
      const sp = springParamsFromFrequency(p.frequencyHz, p.dampingRatio ?? 1);
      baseS = sp.stiffness;
      baseD = sp.damping;
    } else {
      const sp = springParamsFromHalfLife(0.18, 1);
      baseS = sp.stiffness;
      baseD = sp.damping;
    }
  }

  if (!events || events.length === 0) {
    target.x = p.initialX ?? 0;
    target.v = p.initialV ?? 0;
    return target;
  }

  // Zero-allocation fast path when events are already sorted by ascending t.
  let sorted = events;
  for (let i = 1; i < events.length; i++) {
    if (events[i].t < events[i - 1].t) {
      sorted = events.slice().sort((a, b) => a.t - b.t);
      break;
    }
  }

  const ev0 = sorted[0];
  const g0 = ev0.g ?? ev0.xGoal ?? 0;
  const q0 = ev0.q ?? ev0.vGoal ?? 0;
  const initX = p.initialX !== undefined ? p.initialX : g0;
  const initV = p.initialV !== undefined ? p.initialV : q0;

  if (t <= ev0.t) {
    target.x = initX;
    target.v = initV;
    return target;
  }

  const rampTracking = Boolean(p.rampTracking);
  _evScratch.x = initX;
  _evScratch.v = initV;

  const n = sorted.length;
  for (let i = 0; i < n; i++) {
    const ev = sorted[i];
    const tStart = ev.t;
    if (t <= tStart) break;

    const tNext = i + 1 < n ? sorted[i + 1].t : t;
    const tSegEnd = t < tNext ? t : tNext;
    const dt = tSegEnd - tStart;

    if (dt > 0) {
      const g = ev.g ?? ev.xGoal ?? 0;
      const q = ev.q ?? ev.vGoal ?? 0;
      let s = baseS;
      let d = baseD;
      if (
        ev.stiffness !== undefined ||
        ev.damping !== undefined ||
        ev.halfLife !== undefined ||
        ev.frequencyHz !== undefined
      ) {
        const pair = resolveSpringSD(ev, baseS, baseD);
        s = pair[0];
        d = pair[1];
      }

      if (rampTracking) {
        evalExactSpringRamp(_evScratch.x, _evScratch.v, g, q, s, d, dt, _evScratch);
      } else {
        evalExactSpring(_evScratch.x, _evScratch.v, g, q, s, d, dt, _evScratch);
      }
    }

    if (tSegEnd >= t) break;
  }

  target.x = _evScratch.x;
  target.v = _evScratch.v;
  return target;
}

/**
 * David Bollo (2018) overshoot-free factored quintic inertializer.
 * Returns the C3-smooth scalar offset x_off(t) decaying monotonically to 0 with zero overshoot.
 */
export function evalQuinticInertialize(x0, v0, duration, t) {
  if (t <= 0) return x0;
  if (!(duration > 0) || t >= duration) return 0;

  // Velocity sign guard: prevent drifting further away from target.
  const v = x0 * v0 > 0 ? 0 : v0;

  // Overshoot-prevention duration clamp: t1_eff = min(t1, -5*x0/v0) when x0*v < 0.
  let t1Eff = duration;
  if (x0 * v < 0) {
    const tClamp = (-5 * x0) / v;
    if (tClamp < t1Eff) t1Eff = tClamp;
  }

  if (t >= t1Eff || !(t1Eff > 0)) return 0;

  const u = t / t1Eff;
  const om = 1 - u;
  const om2 = om * om;
  return om2 * om2 * (x0 + (4 * x0 + v * t1Eff) * u);
}

/**
 * Bollo overshoot-free factored quintic inertializer returning both offset and derivative { x, v }.
 */
export function evalQuinticInertializeWithVel(x0, v0, duration, t, out = null) {
  const target = out || { x: 0, v: 0 };
  const v = x0 * v0 > 0 ? 0 : v0;
  if (t <= 0) {
    target.x = x0;
    target.v = v;
    return target;
  }
  if (!(duration > 0) || t >= duration) {
    target.x = 0;
    target.v = 0;
    return target;
  }

  let t1Eff = duration;
  if (x0 * v < 0) {
    const tClamp = (-5 * x0) / v;
    if (tClamp < t1Eff) t1Eff = tClamp;
  }

  if (t >= t1Eff || !(t1Eff > 0)) {
    target.x = 0;
    target.v = 0;
    return target;
  }

  const u = t / t1Eff;
  const om = 1 - u;
  const om2 = om * om;
  const om3 = om2 * om;
  const vt1 = v * t1Eff;
  const k = 4 * x0 + vt1;

  target.x = om2 * om2 * (x0 + k * u);
  target.v = (om3 * (vt1 - 5 * k * u)) / t1Eff;
  return target;
}

/**
 * Lighter C1-smooth overshoot-free factored cubic inertializer.
 * Uses t1_eff = min(t1, -3*x0/v0) when x0*v < 0.
 */
export function evalCubicInertialize(x0, v0, duration, t) {
  if (t <= 0) return x0;
  if (!(duration > 0) || t >= duration) return 0;

  const v = x0 * v0 > 0 ? 0 : v0;
  let t1Eff = duration;
  if (x0 * v < 0) {
    const tClamp = (-3 * x0) / v;
    if (tClamp < t1Eff) t1Eff = tClamp;
  }

  if (t >= t1Eff || !(t1Eff > 0)) return 0;

  const u = t / t1Eff;
  const om = 1 - u;
  return om * om * (x0 + (2 * x0 + v * t1Eff) * u);
}

// --- Internal zero-GC quaternion utilities ---

function readQuat(q, dst) {
  if (Array.isArray(q) || ArrayBuffer.isView(q)) {
    dst[0] = q[0];
    dst[1] = q[1];
    dst[2] = q[2];
    dst[3] = q[3];
  } else {
    dst[0] = q.x;
    dst[1] = q.y;
    dst[2] = q.z;
    dst[3] = q.w;
  }
  const len = Math.hypot(dst[0], dst[1], dst[2], dst[3]);
  if (len > EPS) {
    const inv = 1 / len;
    dst[0] *= inv;
    dst[1] *= inv;
    dst[2] *= inv;
    dst[3] *= inv;
  } else {
    dst[0] = 0;
    dst[1] = 0;
    dst[2] = 0;
    dst[3] = 1;
  }
}

function readVec3(v, dst) {
  if (!v) {
    dst[0] = 0;
    dst[1] = 0;
    dst[2] = 0;
    return;
  }
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    dst[0] = v[0];
    dst[1] = v[1];
    dst[2] = v[2];
  } else {
    dst[0] = v.x;
    dst[1] = v.y;
    dst[2] = v.z;
  }
}

function quatMul(ax, ay, az, aw, bx, by, bz, bw, dst) {
  dst[0] = aw * bx + ax * bw + ay * bz - az * by;
  dst[1] = aw * by - ax * bz + ay * bw + az * bx;
  dst[2] = aw * bz + ax * by - ay * bx + az * bw;
  dst[3] = aw * bw - ax * bx - ay * by - az * bz;
}

function writeQuat(qx, qy, qz, qw, out) {
  const len = Math.hypot(qx, qy, qz, qw);
  const inv = len > EPS ? 1 / len : 1;
  const target = out || { x: 0, y: 0, z: 0, w: 1 };
  target.x = qx * inv;
  target.y = qy * inv;
  target.z = qz * inv;
  target.w = qw * inv;
  return target;
}

function quatSlerpInto(ax, ay, az, aw, bx, by, bz, bw, u, out) {
  let dot = ax * bx + ay * by + az * bz + aw * bw;
  let tx = bx;
  let ty = by;
  let tz = bz;
  let tw = bw;
  if (dot < 0) {
    dot = -dot;
    tx = -tx;
    ty = -ty;
    tz = -tz;
    tw = -tw;
  }
  if (dot > 0.999995) {
    return writeQuat(
      ax + (tx - ax) * u,
      ay + (ty - ay) * u,
      az + (tz - az) * u,
      aw + (tw - aw) * u,
      out,
    );
  }
  const theta0 = Math.acos(clamp(dot, -1, 1));
  const sinTheta0 = Math.sin(theta0);
  const w0 = Math.sin((1 - u) * theta0) / sinTheta0;
  const w1 = Math.sin(u * theta0) / sinTheta0;
  return writeQuat(
    w0 * ax + w1 * tx,
    w0 * ay + w1 * ty,
    w0 * az + w1 * tz,
    w0 * aw + w1 * tw,
    out,
  );
}

/**
 * Axis-angle quaternion inertializer (Bollo 2018, seek-safe).
 *
 * Computes shortest-arc relative rotation q0 = qSrc(t_c) * qDst(t_c)^-1,
 * projects relative angular velocity onto the axis n0, decays scalar angle theta(t)
 * via overshoot-free quintic inertialization, and composes exp(0.5 * theta(t) * n0) * qDst(t).
 */
export function evalQuatInertialize(
  qSrcAtCut,
  wSrcAtCut,
  qDstAtCut,
  wDstAtCut,
  qDstNow,
  duration,
  t,
  out = null,
) {
  readQuat(qDstNow, _qScratch2);
  if (!(duration > 0) || t >= duration) {
    return writeQuat(_qScratch2[0], _qScratch2[1], _qScratch2[2], _qScratch2[3], out);
  }

  readQuat(qSrcAtCut, _qScratch0);
  readQuat(qDstAtCut, _qScratch1);

  // q0 = qSrcAtCut * conj(qDstAtCut)
  quatMul(
    _qScratch0[0], _qScratch0[1], _qScratch0[2], _qScratch0[3],
    -_qScratch1[0], -_qScratch1[1], -_qScratch1[2], _qScratch1[3],
    _qScratch0,
  );

  // Enforce shortest-arc double-cover hemisphere (w >= 0).
  if (_qScratch0[3] < 0) {
    _qScratch0[0] = -_qScratch0[0];
    _qScratch0[1] = -_qScratch0[1];
    _qScratch0[2] = -_qScratch0[2];
    _qScratch0[3] = -_qScratch0[3];
  }

  const sinHalf = Math.hypot(_qScratch0[0], _qScratch0[1], _qScratch0[2]);
  const theta0 = 2 * Math.atan2(sinHalf, _qScratch0[3]);

  if (theta0 < 1e-8 || sinHalf < 1e-8) {
    return writeQuat(_qScratch2[0], _qScratch2[1], _qScratch2[2], _qScratch2[3], out);
  }

  const invSin = 1 / sinHalf;
  const nx = _qScratch0[0] * invSin;
  const ny = _qScratch0[1] * invSin;
  const nz = _qScratch0[2] * invSin;

  // Relative angular velocity projected onto rotation axis n0.
  readVec3(wSrcAtCut, _vScratch0);
  let wx = _vScratch0[0];
  let wy = _vScratch0[1];
  let wz = _vScratch0[2];
  readVec3(wDstAtCut, _vScratch0);
  wx -= _vScratch0[0];
  wy -= _vScratch0[1];
  wz -= _vScratch0[2];
  const omega0 = wx * nx + wy * ny + wz * nz;

  const theta = evalQuinticInertialize(theta0, omega0, duration, t);
  const half = 0.5 * theta;
  const s = Math.sin(half);
  const c = Math.cos(half);

  // q(t) = exp(0.5 * theta * n0) * qDstNow
  quatMul(
    nx * s, ny * s, nz * s, c,
    _qScratch2[0], _qScratch2[1], _qScratch2[2], _qScratch2[3],
    _qScratch1,
  );

  return writeQuat(_qScratch1[0], _qScratch1[1], _qScratch1[2], _qScratch1[3], out);
}

/**
 * Daniel Holden Dead-Blending (scalar, 100% closed-form & seek-safe).
 * Exponentially decays captured source velocity and minimum-jerk crossfades into destination.
 */
export function deadBlend(pSrcAtCut, vSrcAtCut, pDstAtT, duration, t, halfLife = duration * 0.5) {
  if (t <= 0) return pSrcAtCut;
  if (!(duration > 0) || t >= duration) return pDstAtT;

  const h = Math.max(1e-6, halfLife);
  const lambda = LN2 / h;
  const extrapScale = (1 - Math.exp(-lambda * t)) / lambda;
  const pExtrap = pSrcAtCut + extrapScale * vSrcAtCut;
  const w = minJerk(t / duration);
  return pExtrap + (pDstAtT - pExtrap) * w;
}

/**
 * Holden Dead-Blending for 3D vectors (arrays [x,y,z] or {x,y,z}).
 */
export function deadBlendVec3(
  pSrcAtCut,
  vSrcAtCut,
  pDstAtT,
  duration,
  t,
  halfLife = duration * 0.5,
  out = null,
) {
  const target = out || [0, 0, 0];
  readVec3(pSrcAtCut, _vScratch0);
  const sx = _vScratch0[0], sy = _vScratch0[1], sz = _vScratch0[2];
  readVec3(pDstAtT, _vScratch0);
  const dx = _vScratch0[0], dy = _vScratch0[1], dz = _vScratch0[2];

  if (t <= 0) {
    target[0] = sx; target[1] = sy; target[2] = sz;
    return target;
  }
  if (!(duration > 0) || t >= duration) {
    target[0] = dx; target[1] = dy; target[2] = dz;
    return target;
  }

  readVec3(vSrcAtCut, _vScratch0);
  const vx = _vScratch0[0], vy = _vScratch0[1], vz = _vScratch0[2];
  const h = Math.max(1e-6, halfLife);
  const lambda = LN2 / h;
  const extrapScale = (1 - Math.exp(-lambda * t)) / lambda;
  const w = minJerk(t / duration);

  const ex = sx + extrapScale * vx;
  const ey = sy + extrapScale * vy;
  const ez = sz + extrapScale * vz;
  target[0] = ex + (dx - ex) * w;
  target[1] = ey + (dy - ey) * w;
  target[2] = ez + (dz - ez) * w;
  return target;
}

/**
 * Holden Dead-Blending for 3D unit quaternions.
 * Extrapolates source orientation with exponentially decaying angular velocity,
 * then slerps into qDstAtT by C2 minimum-jerk weight.
 */
export function deadBlendQuat(
  qSrcAtCut,
  wSrcAtCut,
  qDstAtT,
  duration,
  t,
  halfLife = duration * 0.5,
  out = null,
) {
  readQuat(qSrcAtCut, _qScratch0);
  readQuat(qDstAtT, _qScratch2);

  if (t <= 0) {
    return writeQuat(_qScratch0[0], _qScratch0[1], _qScratch0[2], _qScratch0[3], out);
  }
  if (!(duration > 0) || t >= duration) {
    return writeQuat(_qScratch2[0], _qScratch2[1], _qScratch2[2], _qScratch2[3], out);
  }

  readVec3(wSrcAtCut, _vScratch0);
  const wMag = Math.hypot(_vScratch0[0], _vScratch0[1], _vScratch0[2]);
  if (wMag > 1e-8) {
    const h = Math.max(1e-6, halfLife);
    const lambda = LN2 / h;
    const angle = ((1 - Math.exp(-lambda * t)) / lambda) * wMag;
    const invW = 1 / wMag;
    const half = 0.5 * angle;
    const s = Math.sin(half);
    const c = Math.cos(half);
    quatMul(
      _vScratch0[0] * invW * s,
      _vScratch0[1] * invW * s,
      _vScratch0[2] * invW * s,
      c,
      _qScratch0[0], _qScratch0[1], _qScratch0[2], _qScratch0[3],
      _qScratch1,
    );
  } else {
    _qScratch1[0] = _qScratch0[0];
    _qScratch1[1] = _qScratch0[1];
    _qScratch1[2] = _qScratch0[2];
    _qScratch1[3] = _qScratch0[3];
  }

  const w = minJerk(t / duration);
  return quatSlerpInto(
    _qScratch1[0], _qScratch1[1], _qScratch1[2], _qScratch1[3],
    _qScratch2[0], _qScratch2[1], _qScratch2[2], _qScratch2[3],
    w,
    out,
  );
}
