/**
 * Swing of a hung fixture as a compound pendulum under declared disturbances and moving air.
 *
 * Two horizontal axes share one equation of motion: gravity on the measured body, air drag that
 * grows with the square of the speed relative to the local wind, optional hook friction, and the
 * change of length while the fixture is raised or lowered. The motion is integrated once, when
 * the plan is made, on a fixed grid that starts at rest; sampling interpolates that grid, so
 * every frame is a pure function of time in any order, and allocates nothing.
 *
 * Leans are angles from the vertical: `x` carries the fixture toward +X and `z` toward +Z.
 */

import { AIR_DENSITY, GRAVITY, airDampingRatio, swingAmplitude } from '../physical.js';

/** Amplitude at which `suspension.zeta` states the equivalent damping of quadratic air drag. */
export const REFERENCE_SWING = (5 * Math.PI) / 180;

const SUBSTEPS = 2;

function direction(d, index) {
  const { toward = [1, 0] } = d;
  const v = Array.isArray(toward) ? toward : [Math.sin(toward), Math.cos(toward)];
  const n = Math.hypot(v[0], v[1]);
  if (!(n > 0)) throw new RangeError(`planSwing: disturbance ${index} needs a non-zero horizontal direction`);
  return [v[0] / n, v[1] / n];
}

/**
 * Plans the swing of one fixture.
 *
 *   mass, length, equivalentLength   from the measured body: kilograms, pivot to centre of mass,
 *                                    and the length of the matching simple pendulum
 *   dragArea       drag coefficient times frontal area, m^2
 *   hookZeta       extra linear damping ratio of a stiff hook or cord (default 0)
 *   disturbances   schedule of `{ at, kind, toward, duration, ... }`; `toward` is `[x, z]` or an
 *                  azimuth in radians (0 is +Z)
 *                    `push`  `impulse` in N s applied `reach` metres below the pivot, or the
 *                            `swing` in radians it should cause
 *                    `gust`  `speed` in m/s, rising and dying over `duration`, as from a slammed door
 *   wind           `(t, out) => out`, local air velocity `[x, y, z]` in m/s; must be pure
 *   paidOut        `(t) => metres`, chain paid out beyond `length` while lowering; must be pure
 *   duration       seconds covered by the grid; later times decay freely from its last state
 *   maxAngle       largest lean allowed; the plan throws when the motion exceeds it
 */
export function planSwing({
  mass, length, equivalentLength = length, dragArea = 0, hookZeta = 0, disturbances = [], wind = null, paidOut = null, duration = 30, maxAngle = 0.6, step = 1 / 60,
}) {
  for (const [v, k] of [[mass, 'mass'], [length, 'length'], [equivalentLength, 'equivalentLength'], [duration, 'duration'], [step, 'step']]) {
    if (!(v > 0) || !Number.isFinite(v)) throw new RangeError(`planSwing: ${k} must be positive (got ${v})`);
  }
  if (equivalentLength < length * (1 - 1e-6)) throw new RangeError('planSwing: a body cannot swing faster than a point mass at its centre');
  const own = mass * length * Math.max(0, equivalentLength - length); // about the centre of mass
  const omega = Math.sqrt(GRAVITY / equivalentLength);
  const inertia0 = mass * length * equivalentLength;
  const events = disturbances.map((d, i) => {
    const dir = direction(d, i);
    if (!(d.at >= 0)) throw new RangeError(`planSwing: disturbance ${i} needs a time \`at\` of 0 s or later`);
    if (d.kind === 'push') {
      const reach = d.reach ?? length;
      const time = d.duration ?? 0.2;
      const impulse = d.impulse ?? (d.swing * omega * inertia0) / reach;
      if (!(impulse > 0)) throw new RangeError(`planSwing: push ${i} needs a positive impulse or swing`);
      return { push: true, at: d.at, end: d.at + time, time, dir, reach, impulse, kick: (impulse * reach) / inertia0 };
    }
    if (d.kind === 'gust') {
      if (!(d.speed > 0)) throw new RangeError(`planSwing: gust ${i} needs a positive speed`);
      const time = d.duration ?? 0.6;
      return { push: false, at: d.at, end: d.at + time, time, dir, speed: d.speed, kick: 0 };
    }
    throw new RangeError(`planSwing: unknown disturbance "${d.kind}" (expected push, gust)`);
  });

  const count = Math.ceil(duration / step) + 1;
  const table = new Float64Array(count * 4);
  const air = [0, 0, 0];
  const f = [0, 0, 0, 0];
  const h = step / SUBSTEPS;
  const drag = 0.5 * AIR_DENSITY * dragArea;

  // Derivative of [x, x', z, z'] at time t.
  function slope(t, x, vx, z, vz, out) {
    const extra = paidOut ? paidOut(t) : 0;
    const L = length + extra;
    const inertia = own + mass * L * L;
    const rate = paidOut ? (2 * mass * L * (paidOut(t + 1e-3) - paidOut(Math.max(0, t - 1e-3)))) / (t < 1e-3 ? t + 1e-3 : 2e-3) : 0;
    air[0] = air[1] = air[2] = 0;
    if (wind) wind(t, air);
    let ax = air[0];
    let az = air[2];
    let px = 0;
    let pz = 0;
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (t <= e.at || t >= e.end) continue;
      const phase = (Math.PI * (t - e.at)) / e.time;
      if (e.push) {
        const force = ((e.impulse * Math.PI) / (2 * e.time)) * Math.sin(phase) * (e.reach + extra);
        px += force * e.dir[0];
        pz += force * e.dir[1];
      } else {
        const v = e.speed * Math.sin(phase) ** 2;
        ax += v * e.dir[0];
        az += v * e.dir[1];
      }
    }
    const ux = ax - L * vx;
    const uz = az - L * vz;
    const push = drag * Math.sqrt(ux * ux + uz * uz) * L;
    const lose = (2 * hookZeta * omega * inertia + rate);
    out[0] = vx;
    out[1] = (px + push * ux - mass * GRAVITY * L * Math.sin(x) - lose * vx) / inertia;
    out[2] = vz;
    out[3] = (pz + push * uz - mass * GRAVITY * L * Math.sin(z) - lose * vz) / inertia;
  }

  const k1 = [0, 0, 0, 0], k2 = [0, 0, 0, 0], k3 = [0, 0, 0, 0], k4 = [0, 0, 0, 0];
  let peak = 0;
  for (let i = 1; i < count; i++) {
    for (let j = 0; j < SUBSTEPS; j++) {
      const t = (i - 1) * step + j * h;
      slope(t, f[0], f[1], f[2], f[3], k1);
      slope(t + h / 2, f[0] + (h / 2) * k1[0], f[1] + (h / 2) * k1[1], f[2] + (h / 2) * k1[2], f[3] + (h / 2) * k1[3], k2);
      slope(t + h / 2, f[0] + (h / 2) * k2[0], f[1] + (h / 2) * k2[1], f[2] + (h / 2) * k2[2], f[3] + (h / 2) * k2[3], k3);
      slope(t + h, f[0] + h * k3[0], f[1] + h * k3[1], f[2] + h * k3[2], f[3] + h * k3[3], k4);
      for (let q = 0; q < 4; q++) f[q] += (h / 6) * (k1[q] + 2 * k2[q] + 2 * k3[q] + k4[q]);
    }
    table.set(f, i * 4);
    peak = Math.max(peak, Math.hypot(f[0], f[2]));
  }
  if (peak > maxAngle) throw new RangeError(`planSwing: swings ${peak.toFixed(3)} rad, beyond the ${maxAngle} rad this fixture has room for; weaken the disturbance`);

  // Tail after the grid: the registry's own decay law, with the same linear and quadratic loss.
  const airK = ((4 / (3 * Math.PI)) * AIR_DENSITY * dragArea * length * length * omega) / (2 * mass * equivalentLength);
  const end = (count - 1) * step;
  const tail = [0, 2].map((q) => {
    const a = table[(count - 1) * 4 + q];
    const v = table[(count - 1) * 4 + q + 1];
    return { law: { amplitude: Math.hypot(a, v / omega), omega, zeta: hookZeta, airK }, phase: Math.atan2(-v / omega, a) };
  });

  /** Lean `[x, z]` in radians at time `t`, written to `out`. */
  function sample(t, out) {
    if (!(t > 0)) { out[0] = 0; out[1] = 0; return out; }
    if (t >= end) {
      for (let q = 0; q < 2; q++) out[q] = swingAmplitude(t - end, tail[q].law) * Math.cos(omega * (t - end) + tail[q].phase);
      return out;
    }
    const i = Math.min(count - 2, Math.floor(t / step));
    const u = t / step - i;
    const u2 = u * u;
    const u3 = u2 * u;
    const a = 2 * u3 - 3 * u2 + 1;
    const b = (u3 - 2 * u2 + u) * step;
    const c = 3 * u2 - 2 * u3;
    const d = (u3 - u2) * step;
    for (let q = 0; q < 2; q++) {
      const p = i * 4 + q * 2;
      out[q] = a * table[p] + b * table[p + 1] + c * table[p + 4] + d * table[p + 5];
    }
    return out;
  }

  /**
   * Lean of light pendants relative to the fixture they hang on, `depth` metres below the pivot
   * and `drop` metres long. They follow the fixture's own apparent gravity, so near the centre of
   * swing they barely part from it; a push sets them ringing for a second or two.
   */
  function sampleDrops(t, depth, drop, out, limit = 0.09) {
    sample(t, out);
    const lag = -(1 - depth / equivalentLength);
    let rx = out[0] * lag;
    let rz = out[1] * lag;
    const own2 = Math.sqrt(GRAVITY / drop);
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      const since = t - e.at;
      if (!e.push || since <= 0 || since > 6) continue;
      const ring = -((e.kick * depth) / Math.sqrt(GRAVITY * drop)) * Math.exp(-0.07 * own2 * since) * Math.sin(own2 * since);
      rx += ring * e.dir[0];
      rz += ring * e.dir[1];
    }
    out[0] = limit * Math.tanh(rx / limit);
    out[1] = limit * Math.tanh(rz / limit);
    return out;
  }

  return Object.freeze({ sample, sampleDrops, peak, period: (2 * Math.PI) / omega, omega, duration: end, airK, zeta: hookZeta + airDampingRatio({ mass, length, dragArea, amplitude: REFERENCE_SWING }) });
}

/** Rocks a pivot node to a lean `[x, z]`; the node's own +Y points at the support. */
export function applyLean(node, lean) {
  node.rotation.set(-lean[1], 0, lean[0], 'XZY');
}
