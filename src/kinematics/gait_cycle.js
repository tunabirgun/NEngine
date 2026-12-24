/**
 * NEngine Gait Cycle — upright level walking from leg geometry.
 *
 * The pelvis follows its own path at near standing height. The feet adapt to it: the lead foot lands
 * where the leg is almost straight, and the trailing heel rises about the ball, then the toe tip, as
 * far as the leg needs. The four pivots are those of `evalReverseFoot`; here leg reach sets their
 * timing instead of a fixed schedule, so planted feet never slide and the pelvis never sinks to meet
 * a flat trailing foot.
 *
 * Knee targets follow Perry & Burnfield (2010), Gait Analysis: about 5 deg at initial contact, 20 at
 * loading response, 5 in terminal stance, 40 at toe-off and 60 in initial swing. Pelvis excursion
 * follows Orendurff et al. (2004), The effect of walking speed on center of mass displacement.
 */

import { clamp, minJerk } from './springs.js';

const PI = Math.PI;
const TAU = 2 * PI;
const DEG = PI / 180;
const lerp = (a, b, u) => a + (b - a) * u;
const lerpAngle = (a, b, u) => a + (b - a - TAU * Math.round((b - a) / TAU)) * u;

/** Reference sagittal gait values for figures of any height. Angles in degrees, `cycle` in percent. */
export const GAIT_TARGETS = Object.freeze({
  kneeContact: 5,
  kneeLoading: 18,
  kneeTerminal: 5,
  kneeToeOff: 38,
  kneeSwing: 60,
  heelOffCycle: 31,
  toeOffCycle: 62,
  source: 'Perry & Burnfield (2010), Gait Analysis: Normal and Pathological Function',
});

// The leg solver softens the last 0.4% of extension, so 7 deg is the straightest exact knee.
const KNEE_MIN = 7 * DEG;
const KNEE_OFF = GAIT_TARGETS.kneeToeOff * DEG;
const KNEE_SWING = GAIT_TARGETS.kneeSwing * DEG;
const STRIKE_PITCH = 0.30; // Toes-up shoe angle at contact, about 17 deg.
const SLAP = 0.14; // Share of stance until the foot is flat.
const HEEL_RISE = 1.28; // Usual limit, about 73 deg. Beyond it the knee stays straighter instead.
const MAX_HEEL_RISE = 1.5;
const LIFT_PITCH = 1.25; // Steepest shoe at lift-off that `settle` accepts.

/**
 * Share of a step slot between contact and the next slot boundary, half the double support. Stance
 * takes 64% of the cycle when slow, 61% at 1.3 m/s and 57% when brisk; `speed` is for a 1.77 m figure.
 */
export const stanceMargin = (speed) => 0.14 - 0.03 * clamp((speed - 0.6) / 0.7, 0, 1) - 0.04 * clamp((speed - 1.3) / 0.5, 0, 1);

/** Vertical pelvis excursion (m) for a step length, both in units of figure scale. */
export const pelvisExcursion = (step) => Math.max(0, step) * (0.044 + 0.034 * Math.max(0, step));

/** Forward and upward ankle offsets of a shoe pitched about heel, ball and toe tip. */
export function ankleOffset(pitch, toeBend, foot, out) {
  const pivot = pitch > 0 ? foot.ball : pitch < 0 ? -foot.heel : 0;
  const fore = Math.max(0, pitch - toeBend);
  const c = Math.cos(pitch);
  const s = Math.sin(pitch);
  out[0] = pivot * (1 - c) + foot.ankle * s + foot.toeTip * (1 - Math.cos(fore));
  out[1] = foot.ankle * c + pivot * s + foot.toeTip * Math.sin(fore);
  return out;
}

/**
 * Toe-box bend for a heel rise: the ball carries the first 35 deg, then the toe tip takes over.
 * `roll` in [0, 1] admits the toe-tip share, which belongs to the last moments before lift-off.
 * The shoe is rigid for a few millimetres past the ball, so the tip always takes `SOLE_LEAD` of the
 * pitch; that keeps this strip on the floor instead of below it.
 */
const SOLE_LEAD = 0.09;
function toeBendFor(pitch, roll) {
  const x = pitch - 0.6;
  if (pitch <= 0) return 0;
  return (1 - SOLE_LEAD) * pitch - (x <= 0 ? 0 : (roll * 0.55 * x * x) / (x + 0.3));
}

/** Quintic through (x0, v0, a0) at 0 and (x1, v1, a1) at `T`. */
function quintic(t, T, x0, v0, a0, x1, v1, a1) {
  const u = clamp(t / T, 0, 1);
  const p = v0 * T;
  const q = v1 * T;
  const a = a0 * T * T;
  const b = a1 * T * T;
  const d = x1 - x0;
  const c3 = 10 * d - 6 * p - 4 * q - 1.5 * a + 0.5 * b;
  const c4 = -15 * d + 8 * p + 7 * q + 1.5 * a - b;
  const c5 = 6 * d - 3 * p - 3 * q - 0.5 * a + 0.5 * b;
  return x0 + u * (p + u * (0.5 * a + u * (c3 + u * (c4 + u * c5))));
}

const smoothstep = (x) => {
  const u = clamp(x, 0, 1);
  return u * u * (3 - 2 * u);
};

/** C1 positive part: 0 below -e, x above e. */
const softPlus = (x, e) => (x <= -e ? 0 : x >= e ? x : ((x + e) * (x + e)) / (4 * e));

/**
 * Pelvis height above the ground at arc length `s`. `marks` holds the arc positions where the hip
 * tops out over each support foot, starting and ending with the standing poses.
 */
export function evalPelvisRise(s, marks, count, { rest, peak, scale }) {
  if (s <= marks[0] || count < 2) return rest;
  if (s >= marks[count - 1]) return rest;
  let j = 0;
  while (j < count - 2 && s >= marks[j + 1]) j++;
  const span = marks[j + 1] - marks[j];
  if (!(span > 1e-9)) return rest;
  const q = (s - marks[j]) / span;
  const a = j === 0 ? rest : peak;
  const b = j === count - 2 ? rest : peak;
  return lerp(a, b, minJerk(q)) - pelvisExcursion(span / scale) * scale * Math.sin(PI * q) ** 2;
}

/**
 * Builds a level walk.
 *
 * @param {object} spec
 * - `leg`: { thigh, shin, hipX, stance, rest, peak, scale } in metres; `foot`: { ankle, heel, ball, toeTip }
 * - `steps`: [{ foot: 0 right | 1 left, strike, off, final }] in time order; times share one unit
 * - `start`: [off0, off1] lift-off times of the two standing feet; `stand`: their places, if not at s = 0
 * - `bodyAt(t, out)`: writes { x, y, z, yaw, s } (root on the ground and arc length)
 * - `placeAt(s, foot, out)`: writes { x, y, z, yaw } of a flat foot whose path position is `s`
 * - `length`, `t0`, `t1`: path length and time range; `cycle`: gait cycle duration at time t
 * - `clearance`: mid-swing shoe clearance in metres
 * - `stairs`: { up, places, heightAt } for treads: fixed foot places per step and a pelvis height
 *   above the body path; the leg then adapts exactly as on level ground
 */
export function createWalkGait({ leg, foot, steps, start, stand = null, bodyAt, placeAt, length, t0, t1, cycle, clearance, stairs = null }) {
  const { thigh, shin, hipX, rest, peak, scale } = leg;
  const sumSq = thigh * thigh + shin * shin;
  const prod = 2 * thigh * shin;
  const legFor = (flex) => Math.sqrt(sumSq + prod * Math.cos(flex));
  const flexOf = (len) => Math.acos(clamp((len * len - sumSq) / prod, -1, 1));
  const straight = legFor(KNEE_MIN);
  const h = cycle / 480; // Finite-difference step for joining stance and swing.
  const smooth = cycle / 90;

  const body = { x: 0, y: 0, z: 0, yaw: 0, s: 0 };
  const probe = { x: 0, y: 0, z: 0, yaw: 0, s: 0 };
  const off = [0, 0];
  const n = steps.length;

  // Hip apexes. The apex leads mid-stance slightly, which puts the lowest point just after contact.
  const marks = new Float64Array(n + 2);
  let count = 1;
  const arc = (t) => bodyAt(t, probe).s;
  const centres = steps.map((st) => (st.final ? length : 0.5 * (arc(st.strike) + arc(st.off))));
  for (let k = 0; k < n; k++) {
    if (steps[k].final) break;
    const gap = 0.5 * ((k + 1 < n ? centres[k + 1] : length) - (k ? centres[k - 1] : 0));
    const lead = 0.45 * Math.max(0, gap / scale - 0.52) * gap;
    const m = centres[k] - lead;
    if (m > marks[count - 1] + 0.05 * scale && m < length - 0.05 * scale) marks[count++] = m;
  }
  marks[count++] = length;

  // Cycle phase: whole numbers at right contact, halves at left contact.
  const phases = [];
  for (const st of steps) phases.push({ t: st.strike, side: st.foot });
  const firstPhase = phases[0].side === 0 ? 0 : 0.5;
  function phaseAt(t) {
    const step = cycle / 2;
    if (n < 2 || t <= phases[0].t) return firstPhase + (t - phases[0].t) / (2 * step);
    let k = 0;
    while (k < n - 2 && t >= phases[k + 1].t) k++;
    return firstPhase + 0.5 * (k + (t - phases[k].t) / Math.max(1e-9, phases[k + 1].t - phases[k].t));
  }

  /** 0 while standing, 1 in steady walking. */
  function envelope(t) {
    const ramp = 0.75 * cycle;
    return minJerk((t - t0) / ramp) * minJerk((t1 - t) / ramp);
  }

  const rise = { rest, peak, scale };
  let drop = null; // Extra lowering per time unit, filled by `settle` where a leg cannot reach.
  function dropAt(t) {
    const x = clamp(t - t0, 0, drop.length - 1);
    const i = Math.min(drop.length - 2, Math.floor(x));
    return lerp(drop[i], drop[i + 1], x - i);
  }
  function pelvisHeight(t) {
    let sum = 0;
    let weights = 0;
    for (let i = -3; i <= 3; i++) {
      const w = 1 + Math.cos((PI * i) / 4);
      sum += w * (stairs ? stairs.heightAt(t + i * smooth) : evalPelvisRise(arc(t + i * smooth), marks, count, rise));
      weights += w;
    }
    return sum / weights - (drop ? dropAt(t) : 0);
  }

  // Pelvis list, transverse rotation and sway (Perry & Burnfield, 2010), phased to foot contact.
  const pelvis = { x: 0, y: 0, z: 0, yaw: 0, height: 0, sway: 0, turn: 0, list: 0, phase: 0, env: 0 };
  function pelvisAt(t, out = pelvis) {
    bodyAt(t, body);
    const env = envelope(t);
    const phase = phaseAt(t);
    out.x = body.x;
    out.y = body.y;
    out.z = body.z;
    out.yaw = body.yaw;
    out.height = pelvisHeight(t);
    out.phase = phase;
    out.env = env;
    out.turn = 4.5 * DEG * env * Math.cos(TAU * phase);
    out.list = -4 * DEG * env * Math.sin(TAU * (phase - 0.04));
    out.sway = -0.018 * scale * env * Math.sin(TAU * phase);
    return out;
  }

  const hipState = { ...pelvis };
  /** Stage position of a hip socket. */
  function hipAt(i, t, out) {
    const p = pelvisAt(t, hipState);
    const x = (i ? 1 : -1) * hipX;
    const lx = p.sway + x * Math.cos(p.list) * Math.cos(p.turn);
    const lz = -x * Math.cos(p.list) * Math.sin(p.turn);
    const cs = Math.cos(p.yaw);
    const sn = Math.sin(p.yaw);
    out[0] = p.x + lx * cs + lz * sn;
    out[1] = p.y + p.height + x * Math.sin(p.list);
    out[2] = p.z - lx * sn + lz * cs;
    return out;
  }

  // Footholds: land where the leg reaches at `KNEE_MIN`, or at mid-stance centre if that is nearer.
  const hip = [0, 0, 0];
  const holds = [0, 1].map((i) => [{ ...(stand ? stand[i] : placeAt(0, i, {})), strike: -Infinity, off: start[i], pitch: 0, pace: Math.min(1, (0.7 * (start[i] - t0)) / (0.28 * cycle)), roll: 0.4 * (i === steps[0].foot ? 0.1 * cycle : start[i] - steps[0].strike) }]);
  /** Shoe angle over the heel at share x of the heel contact; already rotating down at x = 0. */
  const heelPitch = (pitch, x) => pitch * (1 - x) ** 2 * (1 + x);
  const lands = [0, 1, 2, 3, 4].map(() => [0, 0, 0]);
  /** True while the leg reaches a foothold from contact until the sole is down. */
  const reaches = (place, pitch) => lands.every((from, j) => {
    ankleOffset(heelPitch(pitch, j / 4), 0, foot, off);
    return Math.hypot(
      place.x + Math.sin(place.yaw) * off[0] - from[0],
      place.y + off[1] - from[1],
      place.z + Math.cos(place.yaw) * off[0] - from[2],
    ) <= straight;
  });
  for (let k = 0; k < n; k++) {
    const st = steps[k];
    const at = arc(st.strike);
    const place = {};
    const travel = clamp((centres[k] - (k > 1 ? centres[k - 2] : 0)) / (0.9 * scale), 0, 1);
    // Stairs are met flat going up and with the forefoot going down.
    const pitch = stairs ? (stairs.up || st.final ? 0 : 0.35) : st.final && k === n - 1 ? 0 : -STRIKE_PITCH * travel;
    // The sole is down before the trailing foot starts to roll over its toe tip.
    const both = (k ? steps[k - 1].off : start[1 - st.foot]) - st.strike;
    const slap = Math.min(SLAP * 0.62 * cycle, Number.isFinite(both) && both > 0 ? 0.6 * both : Infinity);
    let s = centres[k];
    if (stairs) Object.assign(place, stairs.places[k]);
    else if (!st.final) {
      lands.forEach((from, j) => hipAt(st.foot, st.strike + (j / 4) * slap, from));
      if (!reaches(placeAt(s, st.foot, place), pitch)) {
        let lo = Math.min(at, s);
        let hi = s;
        for (let j = 0; j < 40; j++) {
          const mid = 0.5 * (lo + hi);
          if (reaches(placeAt(mid, st.foot, place), pitch)) lo = mid;
          else hi = mid;
        }
        s = lo;
      }
    }
    if (!stairs) {
      placeAt(s, st.foot, place);
      // On sharp S-bends a mid-stance foothold can lie inside the midline at strike; nudge it outward into its lane.
      if (!st.final) {
        const side = st.foot ? 1 : -1;
        bodyAt(st.strike, probe);
        const lx = Math.cos(probe.yaw);
        const lz = -Math.sin(probe.yaw);
        const lat = ((place.x - probe.x) * lx + (place.z - probe.z) * lz) * side;
        if (lat < 0.45 * leg.stance && Math.hypot(place.x - probe.x, place.z - probe.z) < 0.42 * scale) {
          const push = Math.min(0.06 * scale, 0.7 * leg.stance - lat);
          place.x += side * lx * push;
          place.z += side * lz * push;
        }
      }
    }
    holds[st.foot].push({ ...place, s, strike: st.strike, off: st.off, pitch, slap, pace: 1, roll: 0.4 * (k + 1 < n && Number.isFinite(st.off) ? st.off - steps[k + 1].strike : cycle) });
  }

  /** Knee flexion the trailing leg aims for; rises steeply to toe-off. */
  const lateKnee = (toOff) => KNEE_MIN + (KNEE_OFF - KNEE_MIN) * clamp(1 - toOff / 0.22, 0, 1) ** 2.7;

  /** Smallest heel rise that brings the ankle within `len` of the hip. */
  function heelRise(hold, len, roll) {
    const fx = Math.sin(hold.yaw);
    const fz = Math.cos(hold.yaw);
    const ahead = (hip[0] - hold.x) * fx + (hip[2] - hold.z) * fz;
    if (ahead <= 0) return 0;
    const lateral = (hip[0] - hold.x) * fz - (hip[2] - hold.z) * fx;
    const up = hip[1] - hold.y;
    const dist = (pitch) => {
      ankleOffset(pitch, toeBendFor(pitch, roll), foot, off);
      return Math.hypot(ahead - off[0], lateral, up - off[1]);
    };
    const flat = dist(0);
    const gain = (foot.ball * (up - foot.ankle) + foot.ankle * ahead) / flat;
    const need = (flat - len) / gain;
    if (need <= -0.06) return 0;
    if (need <= 0) return softPlus(need, 0.06);
    const solve = (goal, top) => {
      let lo = 0;
      let hi = top;
      for (let j = 0; j < 30; j++) {
        const mid = 0.5 * (lo + hi);
        if (dist(mid) > goal) lo = mid;
        else hi = mid;
      }
      return hi;
    };
    const rise = softPlus(solve(len, MAX_HEEL_RISE), 0.06);
    // With the hip barely past the foot a heel rise no longer shortens the leg, so little is allowed.
    const over = softPlus(rise - Math.min(HEEL_RISE, 0.35 + (2.6 * ahead) / scale), 0.12);
    return over > 0 ? Math.max(rise - over, solve(straight, MAX_HEEL_RISE)) : rise;
  }

  const stance = { pitch: 0, toeBend: 0, ax: 0, ay: 0, az: 0, knee: 0 };
  function stanceAt(i, hold, t, out = stance) {
    hipAt(i, t, hip);
    const x = Number.isFinite(hold.strike) && hold.pitch ? (t - hold.strike) / hold.slap : 1;
    const slap = x < 1 ? heelPitch(hold.pitch, x) : 0;
    // Push-off starts 28% of a cycle before lift-off; a standing foot fits it into
    // the time it has, after a moment of quiet standing.
    const toOff = (hold.off - t) / (cycle * hold.pace);
    const roll = minJerk(1 - (hold.off - t) / hold.roll);
    let pitch = slap;
    if (!slap) {
      // Terminal stance lifts the heel on schedule; reach may ask for more, never for less.
      const plan = 30 * DEG * clamp((0.28 - toOff) / 0.28, 0, 1) ** 2.5;
      const need = heelRise(hold, legFor(lateKnee(toOff)), roll);
      pitch = plan > 0 ? plan + softPlus(need - plan, Math.min(0.05, plan)) : need;
    }
    out.pitch = pitch;
    out.toeBend = toeBendFor(pitch, roll);
    ankleOffset(pitch, out.toeBend, foot, off);
    out.ax = hold.x + Math.sin(hold.yaw) * off[0];
    out.ay = hold.y + off[1];
    out.az = hold.z + Math.cos(hold.yaw) * off[0];
    out.knee = flexOf(Math.hypot(out.ax - hip[0], out.ay - hip[1], out.az - hip[2]));
    return out;
  }

  const a0 = { ...stance };
  const a1 = { ...stance };
  const b0 = { ...stance };
  const b1 = { ...stance };
  const wrapYaw = (a) => a - TAU * Math.round(a / TAU);

  // Aim knees forward-outward in root frame when a tight curve turns a foot yaw inward or crosses its lane.
  // Always writes `res.knee = null` when inactive so reused `out` buffers carry zero stale state and zero allocations.
  function aimCurveKnee(res, i, yaw, bodyYaw, env, laneIn = 0) {
    const side = i ? 1 : -1;
    const localYaw = wrapYaw(yaw - bodyYaw);
    const kneeIn = -side * localYaw;
    const laneW = clamp((laneIn - 0.052 * scale) / (0.04 * scale), 0, 1);
    const inLane = Math.max(clamp((laneIn + 0.075 * scale) / (0.04 * scale), 0, 1), clamp((kneeIn - 0.35) / 0.15, 0, 1));
    const angW = clamp((kneeIn - 0.10) / 0.08, 0, 1) * inLane;
    const w = Math.max(angW, laneW);
    if (w > 0) {
      const kb = res._knee || (res._knee = [0, 0, 0]);
      const outBias = 0.24 + 0.38 * clamp(Math.max(0, kneeIn - 0.10), 0, 0.7) * inLane + 0.42 * laneW;
      const outAng = lerp(localYaw, side * outBias, w);
      kb[0] = Math.sin(outAng);
      kb[1] = 0;
      kb[2] = Math.cos(outAng);
      res.knee = kb;
    } else {
      res.knee = null;
    }
    return kneeIn;
  }

  /**
   * Shoe pose at time t in the figure convention: `pos` is the pivot-corrected sole reference.
   * `planted` means the sole or forefoot is down. `rocker` 1 marks the heel contact before it and 4
   * the last roll over the toe tip.
   */
  function footAt(i, t, out = null) {
    const res = out || { pos: [0, 0, 0], yaw: 0, pitch: 0, toeBend: 0, rocker: 2, planted: true, knee: null };
    const list = holds[i];
    let k = 0;
    while (k < list.length - 1 && t >= list[k + 1].strike) k++;
    const from = list[k];
    if (t <= from.off || k === list.length - 1) {
      const st = stanceAt(i, from, t);
      res.pos[0] = from.x;
      res.pos[1] = from.y;
      res.pos[2] = from.z;
      res.yaw = from.yaw;
      res.pitch = st.pitch;
      res.toeBend = st.toeBend;
      res.rocker = st.pitch < 0 ? 1 : st.pitch < 1e-3 ? 2 : st.pitch * (1 - SOLE_LEAD) - st.toeBend > 1e-3 ? 4 : 3;
      res.planted = res.rocker === 2 || res.rocker === 3;
      const side = i ? 1 : -1;
      const lx = Math.cos(hipState.yaw);
      const lz = -Math.sin(hipState.yaw);
      const laneIn = leg.stance - ((from.x - hipState.x) * lx + (from.z - hipState.z) * lz) * side;
      aimCurveKnee(res, i, from.yaw, hipState.yaw, hipState.env, laneIn);
      return res;
    }

    const to = list[k + 1];
    const T = to.strike - from.off;
    const tau = t - from.off;
    const v = tau / T;
    stanceAt(i, from, from.off - h, a0);
    stanceAt(i, from, from.off, a1);
    stanceAt(i, to, to.strike, b0);
    stanceAt(i, to, to.strike + h, b1);
    const reach = Math.hypot(b0.ax - a1.ax, b0.az - a1.az);

    let ax = quintic(tau, T, a1.ax, (a1.ax - a0.ax) / h, 0, b0.ax, (b1.ax - b0.ax) / h, 0);
    let az = quintic(tau, T, a1.az, (a1.az - a0.az) / h, 0, b0.az, (b1.az - b0.az) / h, 0);

    // Shoe angle: toes clear the ground by 60% of swing and stay raised until contact.
    const pitchOff = (a1.pitch - a0.pitch) / h;
    const pitchOn = (b1.pitch - b0.pitch) / h;
    const turn = 0.8 * T;
    const spin = 0.07 * cycle; // The push-off spin of the shoe dies out within 7% of a cycle.
    const pitch =
      tau < turn
        ? lerp(a1.pitch, b0.pitch, minJerk(tau / turn)) + pitchOff * tau * Math.max(0, 1 - tau / spin) ** 3
        : quintic(tau - turn, T - turn, b0.pitch, 0, 0, b0.pitch, pitchOn, 0);
    const toeBend = a1.toeBend * (1 - minJerk(v / 0.4));

    hipAt(i, t, hip);
    bodyAt(t, body);
    const yaw = lerpAngle(from.yaw, to.yaw, minJerk(v));
    // Follow the lane on curves so the swing chord never cuts across the planted foot.
    const side = i ? 1 : -1;
    const lx = Math.cos(body.yaw);
    const lz = -Math.sin(body.yaw);
    const lane = leg.stance - ((ax - body.x) * lx + (az - body.z) * lz) * side;
    const kneeIn = aimCurveKnee(res, i, yaw, body.yaw, envelope(t), lane);
    if (lane > -0.02 * scale && (kneeIn > 0.10 || lane > 0.052 * scale)) {
      const extra = Math.min(0.045 * scale, Math.max(0, kneeIn - 0.10) * 0.14 * scale + Math.max(0, lane - 0.052 * scale) * 0.25);
      const bow = minJerk(v / 0.18) * minJerk((1 - v) / 0.18) * (Math.max(0, lane) + extra) * side;
      ax += lx * bow;
      az += lz * bow;
    } else if (lane > 0) {
      const bow = Math.sin(PI * v) ** 2 * lane * side;
      ax += lx * bow;
      az += lz * bow;
    }

    // Knee: toe-off value, swing peak, then extension for contact. Ankle height follows from it.
    const top = Math.max(a1.knee + 4 * DEG, lerp(35 * DEG, KNEE_SWING, clamp(reach / (0.95 * scale), 0, 1)));
    const tp = 0.27 * T;
    const bend = -550 * DEG / (T * T) * ((top - 5 * DEG) / (55 * DEG));
    const knee =
      tau < tp
        ? quintic(tau, tp, a1.knee, (a1.knee - a0.knee) / h, 0, top, 0, bend)
        : quintic(tau - tp, T - tp, top, 0, bend, b0.knee, (b1.knee - b0.knee) / h, 0);
    const len = legFor(Math.max(KNEE_MIN, knee));
    const flatDist = Math.hypot(ax - hip[0], az - hip[2]);
    const ay = hip[1] - Math.sqrt(Math.max(0.01 * scale * scale, len * len - flatDist * flatDist));

    ankleOffset(pitch, toeBend, foot, off);
    const ground = lerp(from.y, to.y, minJerk(v));
    const arch = Math.sin(PI * v) ** 2;
    let height;
    if (stairs) {
      // Clear the nosing first when climbing, last when descending.
      const share = to.y > from.y ? minJerk(v / 0.6) : minJerk((v - 0.35) / 0.65);
      height = lerp(from.y, to.y, share) + clearance * arch;
    } else {
      // The shoe clears the ground at once after lift-off and stays clear until just before contact.
      const open = smoothstep(tau / Math.min(0.045 * cycle, 0.3 * T)) * smoothstep((T - tau) / Math.min(0.04 * cycle, 0.3 * T));
      const sole = ay - off[1] - ground;
      height = ground + sole + (open > 1e-9 ? softPlus(clearance * open - sole, 0.008 * scale * open) : 0);
    }
    res.pos[0] = ax - Math.sin(yaw) * off[0];
    res.pos[1] = height;
    res.pos[2] = az - Math.cos(yaw) * off[0];
    res.yaw = yaw;
    res.pitch = pitch;
    res.toeBend = toeBend;
    res.rocker = 0;
    res.planted = false;
    return res;
  }

  /**
   * Lowers the pelvis, smoothly and only where needed, until every shoe is within reach. Unusual
   * paths, strides and stairs need it; an ordinary walk does not. Samples whole time units and every
   * lift-off. Support feet come first, with the heel rise kept short of its limit, where the shoe
   * angle turns too fast to swing on from; the swinging foot counts once they all reach.
   */
  function settle(radius) {
    const count = Math.ceil(t1 - t0) + 1;
    const pose = { pos: [0, 0, 0], yaw: 0, pitch: 0, toeBend: 0, rocker: 2, planted: true };
    let total = 0;
    const lackAt = (i, t, limit) => {
      footAt(i, t, pose);
      hipAt(i, t, hip);
      ankleOffset(Math.min(pose.pitch, limit), Math.min(pose.toeBend, limit), foot, off);
      const dx = pose.pos[0] + Math.sin(pose.yaw) * off[0] - hip[0];
      const dz = pose.pos[2] + Math.cos(pose.yaw) * off[0] - hip[2];
      return hip[1] - pose.pos[1] - off[1] - Math.sqrt(Math.max(0, straight * straight - dx * dx - dz * dz));
    };
    const swings = (i, t) => holds[i].some((hold, k) => t > hold.off && t < (holds[i][k + 1]?.strike ?? Infinity));
    const lifts = holds.flatMap((list, i) => list.filter((hold) => hold.off > t0 && hold.off < t1).map((hold) => [i, hold.off]));
    for (let pass = 0; pass < 12; pass++) {
      const need = new Float64Array(count);
      let worst = 0;
      const ask = (j, lack) => {
        need[j] = Math.max(need[j], lack);
        worst = Math.max(worst, lack);
      };
      for (const swinging of [false, true]) {
        for (let j = 0; j < count; j++) {
          for (let i = 0; i < 2; i++) {
            if (swings(i, t0 + j) === swinging) ask(j, lackAt(i, t0 + j, swinging ? Infinity : LIFT_PITCH));
          }
        }
        if (!swinging) for (const [i, t] of lifts) ask(Math.round(t - t0), lackAt(i, t, LIFT_PITCH));
        if (worst >= 1e-5) break;
      }
      if (worst < 1e-5) break;
      total = Math.max(total, worst);
      // Window maxima, then a cosine average: every window holds its own sample, so the need is met.
      const next = new Float64Array(count);
      const peakOf = (j) => {
        let m = 0;
        for (let q = -radius; q <= radius; q++) m = Math.max(m, need[clamp(j + q, 0, count - 1)]);
        return m;
      };
      const peaks = Float64Array.from(need, (_, j) => peakOf(j));
      for (let j = 0; j < count; j++) {
        let sum = 0;
        let weights = 0;
        for (let q = -radius; q <= radius; q++) {
          const w = 1 + Math.cos((PI * q) / (radius + 1));
          sum += w * peaks[clamp(j + q, 0, count - 1)];
          weights += w;
        }
        // On level ground nothing is lowered at the very ends, where the figure stands.
        const still = stairs ? 1 : minJerk(Math.min(j, count - 1 - j) / 3);
        next[j] = (drop ? drop[j] : 0) + 1.02 * still * (sum / weights);
      }
      drop = next;
    }
    return total;
  }

  return { settle, bodyAt: (t) => bodyAt(t, { x: 0, y: 0, z: 0, yaw: 0, s: 0 }), pelvisAt, footAt, hipAt, phaseAt, marks: marks.slice(0, count), holds };
}
