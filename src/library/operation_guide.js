/**
 * NEngine Operation Guide — where a person stands, reaches and walks to work a door or control
 *
 * `guideOperation(obj, options)` turns the operating record of an object (`openings.js`) into the
 * geometry and timing a character controller needs. It poses nobody and moves nothing: every
 * position comes from the record, in the object's own metres, and every query is a pure function
 * of time. Multiply by `obj.matrixWorld` to go to the world.
 *
 * Working habits behind it, set by hand from ordinary use: a pull door is taken about half a metre
 * off the leaf and cleared with one step toward the latch; a push door is let go once it stands
 * about 50 degrees open, a pull door at about 60, where the hand nearest the hinges takes over the
 * free edge; the hand settles for 0.3 s before it turns a handle.
 *
 * Nobody is hurried: at natural pace the hands, the turns and the steps stay inside the calm
 * tier of `MOTION_LIMITS`. Long reaches take longer, a turn starts before the walk it leads into,
 * and a leaf that would drag its closer along is shut more slowly.
 */

import { doorActionState, evalDoorAction, evalLeaf, evalPress, leafState, pressState } from '../kinematics/leaf_dynamics.js';
import { motionLimit, planMinJerkDuration } from '../kinematics/biomech.js';
import { operationOf, planOperation } from './openings.js';

const PI = Math.PI;
const TAU = 2 * PI;
const DEG = PI / 180;
const { abs, atan2, cos, hypot, max, min, sign, sin, sqrt } = Math;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const ease = (u) => { const c = clamp(u, 0, 1); return c * c * c * (10 - 15 * c + 6 * c * c); };
// Walks reach their speed in the first steps, keep it, and stop as they began; `r` is the share
// of the time spent on either.
const stroll = (u, r) => {
  const c = clamp(u, 0, 1);
  const q = min(0.5, r);
  const area = 1 - q;
  const ramp = (v) => { const s = v / q; return q * (s * s * s - (s * s * s * s) / 2); };
  if (c < q) return ramp(c) / area;
  if (c > 1 - q) return 1 - ramp(1 - c) / area;
  return (c - q / 2) / area;
};
const turnBetween = (a, b) => ((((b - a) % TAU) + 3 * PI) % TAU) - PI;
const mod = (a) => ((a % TAU) + TAU) % TAU;
const flat = (v) => { const n = hypot(v[0], v[2]) || 1; return [v[0] / n, v[2] / n]; };
const wingAngle = (h) => atan2(h.at[0] - h.palm[0] * 0.07, h.at[2] - h.palm[2] * 0.07);
const UP = Object.freeze([0, 1, 0]);
const ZERO = Object.freeze([0, 0, 0]);

/** Body measures as shares of standing height, close to the engine's own figure. */
export const BODY_SHARES = Object.freeze({
  shoulder: 0.8, // height of the shoulder joint
  half: 0.104, // midline to shoulder joint
  reach: 0.4, // shoulder joint to the middle of a gripping hand
  radius: 0.145, // plan radius that holds shoulders and hips
  hang: 0.41, // height of a hand hanging at the side
  lean: 0.27, // how far a bent trunk carries the shoulder
});

const HABIT = Object.freeze({
  settle: 0.3, // s from touch to effort
  pullRelease: 60 * DEG,
  pushRelease: 50 * DEG,
  walk: 1, // m/s through a doorway
  gap: 0.03, // m kept between a body and a moving leaf
  ahead: 0.35, // m of path a walker looks along
  steps: 0.45, // s to get up to walking speed
});

/** Calm limits a little inside `MOTION_LIMITS`, so that easing never touches them. */
const CALM = Object.freeze({
  hand: 0.92 * motionLimit('handSpeed', 'calm'), // m/s
  handAccel: 0.9 * motionLimit('handAccel', 'calm'), // m/s^2
  walk: 0.94 * motionLimit('rootSpeed', 'calm'), // m/s
  turn: 0.68 * motionLimit('headingRate', 'calm') * DEG, // rad/s; people turn at up to about 130 deg/s as they walk
});
/** Seconds a free hand takes over a distance, and no less than `least`. */
const reachTime = (distance, least) => max(least, planMinJerkDuration(distance, CALM.hand, CALM.handAccel));
const YIELD = 0.08; // s over which a hand takes up or gives up the motion of what it holds

const contact = () => ({ active: false, at: [0, 0, 0], palm: [0, 0, 1], along: [0, 1, 0] });

/** Result of `guide.at`. Points are `[x, y, z]`, floor places `[x, z]`, in object metres. */
export const guideState = () => ({
  t: 0, phase: '', value: 0, handle: 0, lead: contact(), trail: contact(), body: { at: [0, 0], yaw: 0, moving: false }, gaze: [0, 0, 0],
});

// ── Moving points ────────────────────────────────────────────────────────────

// Turns `v` by `a` about the unit `axis`, through the point `at` when `v` is a place.
function spin(out, v, axis, a, at = ZERO) {
  const c = cos(a);
  const s = sin(a);
  const x = v[0] - at[0], y = v[1] - at[1], z = v[2] - at[2];
  const d = (axis[0] * x + axis[1] * y + axis[2] * z) * (1 - c);
  out[0] = x * c + (axis[1] * z - axis[2] * y) * s + axis[0] * d + at[0];
  out[1] = y * c + (axis[2] * x - axis[0] * z) * s + axis[1] * d + at[1];
  out[2] = z * c + (axis[0] * y - axis[1] * x) * s + axis[2] * d + at[2];
  return out;
}

function copy(out, v) { out[0] = v[0]; out[1] = v[1]; out[2] = v[2]; return out; }

const _at = [0, 0, 0];
const _along = [0, 0, 0];

/** Moves a handle from its rest place to a part value and a handle rotation. */
function carry(joint, handle, value, turn, out) {
  const own = turn && handle.sign ? handle.sign * turn : 0;
  spin(_at, handle.at, handle.palm, own, handle.pivot);
  spin(_along, handle.along, handle.palm, own);
  if (joint.kind === 'hinge' || joint.kind === 'turn') {
    const a = joint.kind === 'hinge' ? -value : value;
    spin(out.at, _at, joint.axis, a, joint.at);
    spin(out.palm, handle.palm, joint.axis, a);
    spin(out.along, _along, joint.axis, a);
  } else {
    for (let i = 0; i < 3; i++) out.at[i] = _at[i] + joint.along[i] * value;
    copy(out.palm, handle.palm);
    copy(out.along, _along);
  }
  return out;
}

/*
 * The leaf on the floor plan: its sector angle at a value, and the clear distance from a floor
 * place to its nearer face. The hinge line runs along the face the leaf opens toward.
 */
function leafPlan({ at, width, thickness }, sector) {
  const way = sign(sector.to - sector.from) || 1;
  const toward = cos(sector.from) * way > 0 ? 1 : -1;
  const angle = (value) => sector.from + way * value;
  const gapTo = (value, x, z) => {
    const a = angle(value);
    const px = x - at[0] - (sin(way * value) * toward * thickness) / 2;
    const pz = z - at[2] + (cos(way * value) * toward * thickness) / 2;
    const u = clamp(px * cos(a) + pz * sin(a), 0, width);
    return hypot(px - cos(a) * u, pz - sin(a) * u) - thickness / 2;
  };
  return { angle, gapTo, toward };
}

/*
 * Track of a body on the floor: legs `{ t0, t1, points, walk }` taken in order, each with a smooth
 * start and stop. The body keeps its facing on a side step and looks along the path on a walk.
 */
function trackOf(place, faceYaw, legs) {
  const made = [{ t0: -Infinity, t1: -Infinity, points: [place, place] }, ...legs].map((leg) => {
    const run = [0];
    for (let i = 1; i < leg.points.length; i++) run.push(run[i - 1] + hypot(leg.points[i][0] - leg.points[i - 1][0], leg.points[i][1] - leg.points[i - 1][1]));
    return { ...leg, run, length: run[run.length - 1] };
  });
  const p = [0, 0];
  const q = [0, 0];
  const along = (leg, d, out) => {
    let k = 0;
    while (k < leg.run.length - 2 && d > leg.run[k + 1]) k++;
    const span = leg.run[k + 1] - leg.run[k];
    const u = span > 1e-9 ? (d - leg.run[k]) / span : 0;
    for (let i = 0; i < 2; i++) out[i] = leg.points[k][i] + (leg.points[k + 1][i] - leg.points[k][i]) * u;
  };
  return (t, out) => {
    let leg = made[0];
    for (let i = 1; i < made.length; i++) if (t >= made[i].t0) leg = made[i];
    const u = leg.t1 > leg.t0 ? clamp((t - leg.t0) / (leg.t1 - leg.t0), 0, 1) : 1;
    const w = leg.walk ? stroll(u, HABIT.steps / max(leg.t1 - leg.t0, 1e-6)) : ease(u);
    if (leg.timed) {
      const f = u * (leg.points.length - 1);
      const k = Math.min(leg.points.length - 2, Math.floor(f));
      const frac = f - k;
      p[0] = leg.points[k][0] + (leg.points[k + 1][0] - leg.points[k][0]) * frac;
      p[1] = leg.points[k][1] + (leg.points[k + 1][1] - leg.points[k][1]) * frac;
    } else {
      along(leg, w * leg.length, p);
    }
    out.at[0] = p[0];
    out.at[1] = p[1];
    out.moving = u > 0 && u < 1 && leg.length > 1e-6;
    if (leg.yaws) {
      const f = (leg.timed ? u : w) * (leg.yaws.length - 1);
      const k = Math.min(leg.yaws.length - 2, Math.floor(f));
      const a = leg.yaws[k];
      out.yaw = a + turnBetween(a, leg.yaws[k + 1]) * (f - k);
    } else if (leg.walk) {
      along(leg, w * leg.length + HABIT.ahead, q);
      out.yaw = faceYaw + turnBetween(faceYaw, atan2(q[0] - p[0], q[1] - p[1])) * ease((t - leg.t0) / 0.5);
    } else {
      out.yaw = leg.yaw ?? faceYaw;
    }
  };
}

/*
 * The same track as a person can follow it, tabled at 60 Hz: turns are spread over the time they
 * need, beginning before the moment that asks for them, and corners are rounded by a tenth of a
 * second. `peak` is the fastest step in m/s.
 */
const TICK = 1 / 60;
function settle(raw, end, turn) {
  const n = Math.ceil(end / TICK) + 2;
  const x = new Float64Array(n);
  const z = new Float64Array(n);
  const y = new Float64Array(n);
  const moving = new Uint8Array(n);
  const s = { at: [0, 0], yaw: 0, moving: false };
  for (let i = 0; i < n; i++) {
    raw(i * TICK, s);
    x[i] = s.at[0];
    z[i] = s.at[1];
    y[i] = i ? y[i - 1] + turnBetween(y[i - 1], s.yaw) : s.yaw;
    moving[i] = s.moving ? 1 : 0;
  }
  // Midway between the closest slow-enough curves above and below; it equals the wish wherever
  // that is slow enough itself.
  const step = turn * TICK;
  const hi = y.slice();
  const lo = y.slice();
  for (let i = 1; i < n; i++) { hi[i] = max(hi[i], hi[i - 1] - step); lo[i] = min(lo[i], lo[i - 1] + step); }
  for (let i = n - 2; i >= 0; i--) { hi[i] = max(hi[i], hi[i + 1] - step); lo[i] = min(lo[i], lo[i + 1] + step); }
  for (let i = 1; i < n; i++) y[i] = clamp((hi[i] + lo[i]) / 2, y[i - 1] - step, y[i - 1] + step);
  const soften = (list) => {
    for (let pass = 0; pass < 2; pass++) {
      const from = list.slice();
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let d = -3; d <= 3; d++) sum += from[clamp(i + d, 0, n - 1)];
        list[i] = sum / 7;
      }
    }
  };
  soften(x);
  soften(z);
  soften(y);
  let peak = 0;
  for (let i = 1; i < n; i++) peak = max(peak, hypot(x[i] - x[i - 1], z[i] - z[i - 1]) / TICK);
  const read = (list, i, u) => {
    const a = list[max(0, i - 1)], b = list[i], c = list[i + 1], d = list[min(n - 1, i + 2)];
    return b + 0.5 * u * (c - a + u * (2 * a - 5 * b + 4 * c - d + u * (3 * (b - c) + d - a)));
  };
  const track = (t, res) => {
    const f = clamp(t / TICK, 0, n - 1.000001);
    const i = Math.floor(f);
    res.at[0] = read(x, i, f - i);
    res.at[1] = read(z, i, f - i);
    res.yaw = read(y, i, f - i);
    res.moving = moving[i] === 1;
  };
  return { track, peak };
}

// ── One hand's way of working a part ─────────────────────────────────────────

function solve(ctx) {
  const { obj, op, part, action, pace, floor, lead, wall, doorway, handles } = ctx;
  const { joint } = part;
  const body = Object.fromEntries(Object.entries(BODY_SHARES).map(([k, v]) => [k, v * ctx.height]));
  const hand = lead === 'right' ? 1 : -1;
  const revolving = part.frame === 'revolve';
  const control = part.frame === 'handle';
  const hinged = joint.kind === 'hinge';
  const upright = hinged && abs(joint.axis[1]) > 0.5;
  const sweep = op.sweep.find((s) => s.part === part.id) || null;
  const leaf = upright ? leafPlan(joint, sweep) : null;
  const facing = handles[0].toward[2] < 0 ? 1 : -1;
  const comes = hinged && (handles[0].side === 'pull') === (action === 'open');

  // Two pulls side by side on one part are for two hands, as on a sash.
  const both = !revolving && !control && handles.length === 2 && abs(handles[0].at[0] - handles[1].at[0]) > 0.2;
  let handle = both && hand * facing * (handles[1].at[0] - handles[0].at[0]) > 0 ? handles[1] : handles[0];
  const second = both ? handles.find((h) => h !== handle) : null;

  // From the shoulder of one hand to a point, for a body on the floor.
  const seen = contact();
  const where = { at: [0, 0], yaw: 0, moving: false };
  const span = (side, point) => hypot(
    point[0] - where.at[0] + cos(where.yaw) * side * body.half, point[1] - floor - body.shoulder, point[2] - where.at[1] - sin(where.yaw) * side * body.half,
  );

  // ── Start value ──
  let { from } = ctx;
  if (revolving) {
    // A wing stands half a compartment ahead of the walker, who takes that one.
    const step = TAU / part.handles.length;
    from = from ?? mod(step / 2 - wingAngle(part.handles[0])) % step;
    handle = part.handles.reduce((a, b) => (mod(wingAngle(b) + from) < mod(wingAngle(a) + from) ? b : a));
  }
  const behind = [handle.at[0] - facing * hand * body.half, handle.at[2] + facing * (body.radius + 0.1)];
  if (doorway && comes && action === 'close') {
    // From outside the frame a hand cannot fetch the leaf from full swing: start where it can.
    where.at = behind;
    where.yaw = facing > 0 ? PI : 0;
    from = from ?? abs(sweep.to - sweep.from);
    while (from > 0.2 && span(hand, carry(joint, handle, from, 0, seen).at) > body.reach + 0.75 * body.lean) from -= DEG;
  }

  // ── The part's own motion ──
  const plan = planOperation(obj, { part: ctx.index, action: control && action === 'open' ? 'press' : action, from, to: ctx.to, pace: pace * ctx.slow });
  const scratch = plan.kind === 'door' ? doorActionState() : plan.kind === 'press' ? pressState() : leafState();
  const read = (tau) => {
    const t = max(0, tau);
    if (plan.kind === 'door') return evalDoorAction(t, plan.plan, scratch).angle;
    if (plan.kind === 'press') { evalPress(t, plan.plan, scratch); return plan.back ? plan.travel - scratch.depth : plan.sign * scratch.depth; }
    return evalLeaf(t, plan.plan, scratch).position;
  };
  const length = plan.plan.duration;
  const first = read(0);
  const last = read(plan.kind === 'press' ? plan.plan.press : length);
  const travel = last - first;

  // ── Where to stand ──
  const start = carry(joint, handle, first, 0, seen).at.slice();
  const rest = [-handle.toward[0], 0, -handle.toward[2]];
  const out = flat(upright ? spin([0, 0, 0], rest, joint.axis, -first) : rest);
  const right = [out[1], -out[0]];
  let faceYaw = atan2(-out[0], -out[1]);
  const level = sqrt(max(0.05 ** 2, body.reach ** 2 - (start[1] - floor - body.shoulder) ** 2));
  const comfortable = clamp(0.84 * level, 0.3, 0.62);
  const middle = [both ? (handle.at[0] + second.at[0]) / 2 : start[0], start[2]];
  // Keeps a place in front of the wall unless it lies in the opening.
  const inFront = (p) => {
    const open = doorway && abs(p[0] - ctx.middle) + body.radius < ctx.opening / 2;
    return open ? p : [p[0], facing * max(facing * p[1], wall + body.radius + 0.02)];
  };
  const before = (depth) => inFront([0, 1].map((i) => middle[i] + out[i] * depth - (both ? 0 : right[i] * hand * body.half)));
  // Floor spot clear of a closing upright leaf at angle `v`, facing its handle.
  const closeSpot = (v) => {
    const hAt = carry(joint, handle, v, 0, seen).at;
    const oV = flat(spin([0, 0, 0], rest, joint.axis, -v));
    const rV = [oV[1], -oV[0]];
    const depth = max(comfortable, body.radius + HABIT.gap + 0.04);
    let pt = inFront([hAt[0] + oV[0] * depth - rV[0] * hand * body.half, hAt[2] + oV[1] * depth - rV[1] * hand * body.half]);
    const need = body.radius + HABIT.gap + 0.015;
    if (leaf.gapTo(v, pt[0], pt[1]) < need) {
      // Push outward from the leaf's face (or into the room when the leaf is folded past 90 deg).
      const pushX = oV[0];
      const pushZ = facing * oV[1] >= 0 ? oV[1] : facing;
      const nrm = hypot(pushX, pushZ) || 1;
      for (let k = 0; k < 40 && leaf.gapTo(v, pt[0], pt[1]) < need; k++) {
        pt = inFront([pt[0] + (pushX / nrm) * 0.025, pt[1] + (pushZ / nrm) * 0.025]);
      }
    }
    const yaw = atan2(hAt[0] - pt[0], hAt[2] - pt[1]);
    return { pt, yaw };
  };
  let place = before(comfortable);
  let aside = null;
  if (upright && comes) {
    const clear = joint.width + body.radius + HABIT.gap + 0.01;
    const free = (p) => hypot(p[0] - joint.at[0], p[1] - joint.at[2]) > clear;
    if (doorway && action === 'close') place = behind;
    else {
      // A small leaf is worked from beyond its arc if the arm allows; a door from beside it.
      for (let d = comfortable; !doorway && !free(place) && d < level + 0.7 * body.lean; d += 0.02) place = before(d);
      if (!free(place)) aside = inFront([joint.at[0] + (sign(handle.at[0] - joint.at[0]) || 1) * clear, joint.at[2] + facing * max(body.radius + 0.06, 0.34)]);
    }
  } else if (upright && action === 'close' && !comes) {
    const firstSpot = closeSpot(first);
    place = firstSpot.pt;
    faceYaw = firstSpot.yaw;
  } else if (joint.kind === 'slide' && abs(joint.along[2]) > 0.5) {
    // A drawer starts within reach and the body steps back as it pulls out.
    place = before(max(comfortable, body.radius + 0.05));
  } else if (hinged && !upright && comes && sweep.min[1] - floor < ctx.height) {
    // A flap that tilts into the room at body height needs its whole depth.
    place = before(max(comfortable, (facing > 0 ? sweep.max[2] : -sweep.min[2]) - facing * start[2] + body.radius + HABIT.gap));
  } else if (revolving) place = [0, joint.width + body.radius + 0.3];

  // ── Clock ──
  const hang = (state, side, res) => {
    res[0] = state.at[0] - cos(state.yaw) * side * body.half;
    res[1] = floor + body.hang;
    res[2] = state.at[1] + sin(state.yaw) * side * body.half;
    return res;
  };
  const side0 = hang({ at: place, yaw: faceYaw }, hand, [0, 0, 0]);
  const swing = reachTime(hypot(start[0] - side0[0], start[1] - side0[1], start[2] - side0[2]), 0.45) / pace;
  const touch = revolving ? max(swing, 0.9 / pace) : swing;
  const grip = touch + (control ? 0.04 : HABIT.settle) / pace;
  const moves = grip + (plan.kind === 'door' ? plan.plan.start : 0);
  const rests = grip + length;
  // First moment at which the part has come to a value.
  const when = (value) => {
    const share = travel ? (value - first) / travel : 1;
    if (share >= 1) return rests;
    let lo = 0;
    let hi = length;
    for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if ((read(mid) - first) / travel < share) lo = mid; else hi = mid; }
    return grip + hi;
  };

  // ── Steps, walk and release ──
  const legs = [];
  let path = null;
  let track = null;
  let release = control ? grip + plan.plan.press + (Number.isFinite(plan.plan.hold) ? plan.plan.hold : 0) + 0.02 : rests + 0.08;
  if (revolving) {
    const ring = joint.width * 0.58;
    const gone = joint.width + body.radius + 0.35;
    release = when(first + 0.97 * PI);
    path = { points: [place, [0, ring], [ring, 0], [0, -ring], [0, -gone]], from: 0, to: release + max(0.9, planMinJerkDuration(gone - ring, 0.9 * CALM.walk)) / pace, tight: false };
    const enter = trackOf(place, faceYaw, [{ t0: 0, t1: touch, points: [place, [0, ring]], walk: true }]);
    const state = leafState();
    // Inside, the walker keeps the middle of the compartment and leaves half a turn later.
    track = (t, res) => {
      if (t <= grip) { enter(t, res); return; }
      const a = min(evalLeaf(t - grip, plan.plan, state).position - first, PI);
      const leave = ease((t - release + 0.15) / (path.to - release + 0.15));
      const r = ring + (gone - ring) * leave;
      res.at[0] = r * sin(a);
      res.at[1] = r * cos(a);
      res.yaw = PI + (a - PI / 2) * (1 - leave) * ease((t - grip) / 0.8);
      res.moving = leave < 1;
    };
  } else {
    if (aside) {
      // Out of the way before the leaf gets there, but not before the hand is on the handle.
      const lasts = max(0.5, planMinJerkDuration(hypot(aside[0] - place[0], aside[1] - place[1]), CALM.walk)) / pace;
      const clears = (t0) => {
        const go = trackOf(place, faceYaw, [{ t0, t1: t0 + lasts, points: [place, aside] }]);
        for (let t = t0; leaf && t <= t0 + lasts; t += 0.02) {
          go(t, where);
          if (leaf.gapTo(read(t - grip), where.at[0], where.at[1]) < body.radius + HABIT.gap / 2) return false;
        }
        return true;
      };
      let t0 = moves - 0.12;
      while (t0 - 0.04 > touch && !clears(t0)) t0 -= 0.04;
      legs.push({ t0, t1: t0 + lasts, points: [place, aside] });
    }
    if (upright && action === 'close' && !comes) {
      // Walk the leaf shut around the outside of its arc, keeping clear of its face at every instant.
      const steps = max(8, Math.ceil(abs(first - last) / (10 * DEG)));
      const points = [];
      const yaws = [];
      for (let i = 0; i <= steps; i++) {
        const ti = moves + ((rests - moves) * i) / steps;
        const sp = closeSpot(read(ti - grip));
        points.push(sp.pt);
        yaws.push(sp.yaw);
      }
      legs.push({ t0: moves, t1: rests, points, yaws, timed: true });
    }
    if (joint.kind === 'slide' && abs(joint.along[2]) > 0.5) {
      const endDepth = action === 'open'
        ? max(comfortable, abs(travel) + body.radius + 0.05)
        : max(body.radius + 0.05, comfortable - abs(travel));
      const endAt = before(endDepth);
      if (hypot(endAt[0] - place[0], endAt[1] - place[1]) > 0.02) {
        legs.push({ t0: moves, t1: rests, points: [place, endAt] });
      }
    }
    if (joint.kind === 'slide' && abs(joint.along[0]) > 0.5) {
      const follow = sign(travel) * joint.along[0] * max(0, abs(travel) - 0.3);
      if (follow) legs.push({ t0: moves, t1: rests, points: [place, [place[0] + follow, place[1]]] });
    }
    if (upright && doorway && action === 'open') release = when(comes ? HABIT.pullRelease : HABIT.pushRelease);
    if (ctx.walks) {
      const here = legs.length ? legs[legs.length - 1].points[1] : place;
      const room = hinged ? joint.width - joint.thickness : abs(travel);
      const centre = hinged
        ? joint.at[0] + cos(sweep.from) * ((joint.width + joint.thickness) / 2)
        : (joint.box.min[0] + joint.box.max[0]) / 2 + (joint.along[0] * (abs(travel) - joint.box.max[0] + joint.box.min[0])) / 2;
      const tight = room < 2 * (body.radius + HABIT.gap);
      const girth = tight ? max(0.12, room / 2 - 0.03) : body.radius;
      const near = wall + body.radius + 0.04;
      const points = [here, [centre, facing * near], [centre, -facing * (near + 0.66)]];
      const lasts = (hypot(centre - here[0], points[1][1] - here[1]) + 2 * near + 0.66) / (HABIT.walk * pace) + 0.25;
      // Set off as early as the leaf allows over the whole walk.
      const safe = (t0) => {
        if (!leaf) return true;
        const go = trackOf(place, faceYaw, [...legs, { t0, t1: t0 + lasts, points, walk: true }]);
        for (let t = t0; t <= max(t0 + lasts, rests); t += 0.02) {
          go(t, where);
          if (leaf.gapTo(read(t - grip), where.at[0], where.at[1]) < girth + HABIT.gap / 2) return false;
        }
        return true;
      };
      let t0 = max(legs.length ? legs[legs.length - 1].t1 : 0, leaf ? moves - 0.2 : when(first + 0.85 * travel));
      while (t0 < rests && !safe(t0)) t0 += 0.04;
      legs.push({ t0, t1: t0 + lasts, points, walk: true });
      path = { points, from: t0, to: t0 + lasts, tight };
    }
    track = trackOf(place, faceYaw, legs);
  }
  // As far as a body can follow it, and how fast its feet have to go.
  const { track: followed, peak } = settle(track, max(rests, release, path ? path.to : 0, legs.length ? legs[legs.length - 1].t1 : 0) + 2, CALM.turn * max(1, pace));
  track = followed;
  // Whether the leaf ever comes closer to the body than its girth.
  let clear = true;
  if (leaf && !revolving) {
    const girth = path?.tight ? max(0.12, (joint.width - joint.thickness) / 2 - 0.03) : body.radius;
    for (let t = 0; clear && t <= max(rests, release, path ? path.to : 0); t += 0.02) {
      track(t, where);
      clear = leaf.gapTo(read(t - grip), where.at[0], where.at[1]) >= girth;
    }
  }

  // ── How long each arm can hold on ──
  const easy = body.reach + 0.8 * body.lean;
  if (upright && action === 'open') {
    // A leaf already on its way may be let go and swing on, so no arm is stretched for it.
    for (let t = moves; t < release; t += 0.02) {
      track(t, where);
      const value = read(t - grip);
      if (value > 0.35 && span(hand, carry(joint, handle, value, scratch.handle, seen).at) > easy) release = t;
    }
  }
  const edge = upright ? {
    at: [joint.at[0] + cos(sweep.from) * joint.width, floor + clamp(0.62 * ctx.height, 0.7, 1.2), joint.at[2] - (leaf.toward * joint.thickness) / 2],
    palm: [cos(sweep.from), 0, 0], along: UP, pivot: ZERO, sign: 0,
  } : null;
  let follow = null;
  if (path && upright && comes && cos(sweep.from) * facing * hand > 0) {
    // The hand nearest the hinges takes the free edge and sees the leaf on.
    const on = max(moves + 0.6 * swing, release - 0.12);
    const stop = when(first + 0.97 * travel);
    let off = on;
    for (; off < stop; off += 0.02) {
      track(off, where);
      if (span(-hand, carry(joint, edge, read(off - grip), 0, seen).at) > easy) break;
    }
    if (off - on > 0.25) follow = { on, off };
  }
  let needed = 0;
  for (let t = touch; t <= release; t += 0.02) {
    track(t, where);
    const value = read(t - grip);
    const turn = plan.kind === 'door' ? scratch.handle : 0;
    needed = max(needed, span(hand, carry(joint, handle, value, turn, seen).at));
    if (both) needed = max(needed, span(-hand, carry(joint, second, value, turn, seen).at));
  }
  // One hand from the body's side to a contact and back. The way there and back is laid out in the
  // body's own frame, so walking and turning carry the arm along instead of whipping it, and it
  // takes up the motion of what it grips and gives it up again without a jerk.
  const holdOf = (side, what, on, off, turns) => {
    const idle = [-side * body.half, body.hang, 0];
    const place3 = (t) => {
      track(t, where);
      const value = read(t - grip);
      carry(joint, what, value, turns && plan.kind === 'door' ? scratch.handle : 0, seen);
      const dx = seen.at[0] - where.at[0];
      const dz = seen.at[2] - where.at[1];
      return [dx * cos(where.yaw) - dz * sin(where.yaw), seen.at[1] - floor, dx * sin(where.yaw) + dz * cos(where.yaw)];
    };
    const tick = 1 / 120;
    const at0 = place3(on);
    const next = place3(on + tick);
    const at1 = place3(off);
    const before1 = place3(off - tick);
    const far = (p) => hypot(p[0] - idle[0], p[1] - idle[1], p[2] - idle[2]);
    return {
      side, what, on, off, turns, idle, at0, at1,
      v0: at0.map((q, i) => (next[i] - q) / tick), v1: at1.map((q, i) => (q - before1[i]) / tick),
      reach: min(on, reachTime(far(at0), 0.45) / pace), leave: reachTime(far(at1), 0.35) / pace,
    };
  };
  const leading = holdOf(hand, handle, touch, release, true);
  const trailing = both ? holdOf(-hand, second, touch, release, true) : follow ? holdOf(-hand, edge, follow.on, follow.off, false) : null;
  return {
    lead, hand, body, both, handle, plan, scratch, read, first, last, place, faceYaw, touch, grip, moves, rests, release, path, track, peak, clear,
    follow, leaf, sweep, needed, leading, trailing, seconds: max(release + leading.leave, rests, path ? path.to : 0, trailing ? trailing.off + trailing.leave : 0),
  };
}

// ── Guide ────────────────────────────────────────────────────────────────────

/**
 * Plans one operation for one person.
 *
 *   part         index of the operable part (default 0)
 *   action       'open' (also slides, turns and presses) or 'close'
 *   side         'pull' or 'push' for a hinged leaf, by default the first handle's side
 *   height       standing height, in metres of the object
 *   handedness   'right' or 'left': the hand that leads unless only the other can reach
 *   pace         1 natural, 0.7 careful, 1.35 brisk
 *   through      walk through afterwards; true for doors that are opened, false for the rest
 *   from, to     part values to work between, by default the ends of its range
 *   floor        height of the floor under the person in the object's metres; by default the
 *                object's own foot, or the usual sill or mounting height below it
 *
 * Returns a frozen guide:
 *
 *   seconds, timeline   whole length, and `{ touch, grip, start, release, end, pass }` in seconds:
 *                       first touch, effort, the part's first movement, the lead hand's release,
 *                       the part at rest, and `[from, to]` of the walk or null
 *   plan                the part's motion: `driveOperation(plan, t - timeline.grip)` poses it in
 *                       step with the guide
 *   stand               `{ at: [x, z], yaw }` before the reach; yaw 0 faces +Z, as for figures
 *   hands               `{ lead, trail, both }`: `trail` is null when no second hand is needed
 *   reach               `{ needed, limit, lean, ok }` in metres: the longest stretch from the
 *                       shoulder, an arm's length, and what the trunk has to add. `ok` is false
 *                       beyond a bent trunk, as for a clerestory ring that needs a pole
 *   values, floor       `[from, to]` of the part, and the floor height used
 *   radius              plan radius of the body
 *   path                `{ points: [[x, z], ...], from, to, tight }` or null; `tight` means the
 *                       shoulders have to turn to pass
 *   at(t, out)          everything at a moment, see `guideState`. A hand that is not `active` is
 *                       on its way to or from the body's side
 *   keepOut(t, horizon, out)   floor region the part sweeps from `t` to `t + horizon`:
 *                       `{ shape: 'sector', hinge, radius, from, to, thickness }` with angles from
 *                       +X toward +Z and the leaf's thickness behind them, or `{ shape: 'box',
 *                       min, max }`, or null for a control. With `inside: true`, for a person in
 *                       a revolving door, the sector is the compartment to stay in
 *
 * Both queries reuse their result when `out` is left out, and allocate nothing.
 */
export function guideOperation(obj, { part: index = 0, action = 'open', side = null, height = 1.72, handedness = 'right', pace = 1, through = true, from = null, to = null, floor = null } = {}) {
  const fn = 'guideOperation';
  const op = operationOf(obj);
  const part = op?.parts[index];
  if (!part) throw new RangeError(`${fn}: ${obj?.name || 'object'} has no operable part ${index}`);
  if (!(height >= 0.9 && height <= 2.3)) throw new RangeError(`${fn}: height must be a standing height from 0.9 to 2.3 m (got ${height})`);
  if (handedness !== 'right' && handedness !== 'left') throw new RangeError(`${fn}: handedness must be 'right' or 'left' (got ${handedness})`);
  if (action !== 'open' && action !== 'close') throw new RangeError(`${fn}: action must be 'open' or 'close' (got ${action})`);
  if (!(pace > 0)) throw new RangeError(`${fn}: pace must be positive (got ${pace})`);
  const wanted = side || part.handles[0]?.side;
  const sided = part.handles.filter((h) => h.side === wanted);
  if (!sided.length) throw new RangeError(`${fn}: ${obj.name} ${part.id} has no ${wanted || ''} handle (it has ${part.handles.map((h) => h.side).join(', ') || 'none'})`);

  const { info } = obj.userData;
  const { joint } = part;
  const ground = floor ?? -(info.mountY ?? info.sill ?? 0);
  const [foot, top] = joint.box ? [joint.box.min[1], joint.box.max[1]] : [joint.at?.[1] ?? 0, (joint.at?.[1] ?? 0) + (joint.height ?? 0)];
  const doorway = part.frame !== 'handle' && op.type !== 'curtain' && foot - ground < 0.3 && top - foot > 1.4 && (joint.width ?? 1) > 0.38;
  const spans = op.sweep.filter((s) => s.shape === 'sector').flatMap((s) => [s.hinge[0], s.hinge[0] + cos(s.from) * s.radius]);
  const ctx = {
    obj, op, part, index, action, height, pace, floor: ground, from, to, doorway, walks: doorway && action === 'open' && through,
    handles: sided.filter((h) => h.toward[2] === sided[0].toward[2]), wall: (info.fit?.depth ?? info.wallDepth ?? 0) / 2,
    opening: spans.length ? max(...spans) - min(...spans) : 0, middle: spans.length ? (max(...spans) + min(...spans)) / 2 : 0,
  };
  // A part that drags the person along faster than a calm walk, or that would catch a person
  // stepping clear, is worked more slowly.
  const unhurried = (lead) => {
    let slow = 1;
    let best = solve({ ...ctx, lead, slow });
    for (let k = 0; k < 6; k++) {
      const hurried = best.peak > CALM.walk * max(1, pace) * 1.02;
      if (!hurried && best.clear) break;
      slow *= hurried ? clamp((0.97 * CALM.walk * max(1, pace)) / best.peak, 0.5, 0.95) : 0.85;
      best = solve({ ...ctx, lead, slow });
    }
    return best;
  };
  let made = unhurried(handedness);
  const reachMax = made.body.reach + made.body.lean;
  if (!made.both && made.needed > reachMax) {
    const swapped = unhurried(handedness === 'right' ? 'left' : 'right');
    if (swapped.needed <= reachMax || swapped.needed < made.needed - 0.05) made = swapped;
  }
  const { lead, hand, body, both, handle, plan, scratch, read, first, last, place, touch, grip, moves, rests, release, path, track, follow, leaf, sweep, needed, leading, trailing, seconds } = made;
  const revolving = part.frame === 'revolve';
  const end = path?.points[path.points.length - 1];
  const goal = end ? [end[0], ground + 0.93 * height, end[1]] : null;
  const grab = contact();
  const own = guideState();
  const ownRegion = {};

  // Writes one hand at time `t`; without a hold it hangs at the body's side.
  const pose = (res, side, h, t, body0) => {
    const c = cos(body0.yaw);
    const s = sin(body0.yaw);
    res.active = Boolean(h) && t >= h.on - 1e-9 && t <= h.off + 1e-9;
    if (h) {
      // Before and after the contact the palm keeps the pose it has at its ends.
      const value = read(clamp(t, h.on, h.off) - grip);
      carry(joint, h.what, value, h.turns && plan.kind === 'door' ? scratch.handle : 0, grab);
      copy(res.palm, grab.palm);
      copy(res.along, grab.along);
      if (res.active) { copy(res.at, grab.at); return; }
    }
    let x = -side * body.half;
    let y = body.hang;
    let z = 0;
    if (h) {
      const early = t < h.on;
      const w = early ? ease((t - h.on + h.reach) / h.reach) : 1 - ease((t - h.off) / h.leave);
      const lag = early ? -YIELD * (1 - Math.exp((t - h.on) / YIELD)) : YIELD * (1 - Math.exp((h.off - t) / YIELD));
      const p = early ? h.at0 : h.at1;
      const v = early ? h.v0 : h.v1;
      x += (p[0] + v[0] * lag - x) * w;
      y += (p[1] + v[1] * lag - y) * w;
      z += (p[2] + v[2] * lag - z) * w;
    }
    res.at[0] = body0.at[0] + x * c + z * s;
    res.at[1] = ground + y;
    res.at[2] = body0.at[1] - x * s + z * c;
  };

  function at(t, out = own) {
    track(t, out.body);
    pose(out.trail, -hand, trailing, t, out.body);
    pose(out.lead, hand, leading, t, out.body);
    const value = read(t - grip);
    const turn = plan.kind === 'door' ? scratch.handle : 0;
    out.t = t;
    out.value = value;
    out.handle = turn;
    carry(joint, handle, value, turn, grab);
    copy(out.gaze, goal && t >= release - 0.3 ? goal : grab.at);
    out.phase = t < touch ? 'reach' : t < grip ? 'grip' : t < moves ? 'handle' : t < min(release, rests) ? 'move' : t < rests ? 'follow' : path && t < path.to ? 'pass' : t < seconds ? 'withdraw' : 'done';
    return out;
  }

  function keepOut(t, horizon = 0.25, out = ownRegion) {
    if (part.frame === 'handle') return null;
    const a = read(t - grip);
    const b = read(t + horizon - grip);
    out.shape = leaf || revolving ? 'sector' : 'box';
    out.inside = false;
    if (leaf) {
      out.hinge = sweep.hinge;
      out.from = leaf.angle(a);
      out.to = leaf.angle(b);
      out.thickness = joint.thickness;
    } else if (revolving) {
      // The compartment behind the wing that is pushed, where that wing stands at `t`.
      out.hinge = sweep.center;
      out.inside = t > 0 && t < path.to;
      out.to = PI / 2 - wingAngle(handle) - a;
      out.from = out.to + (out.inside ? TAU / part.handles.length : TAU);
      out.thickness = 0;
    } else {
      const box = joint.box || sweep;
      out.min = copy(out.min || [0, 0, 0], box.min);
      out.max = copy(out.max || [0, 0, 0], box.max);
      for (let i = 0; joint.box && i < 3; i++) { out.min[i] += min(joint.along[i] * a, joint.along[i] * b); out.max[i] += max(joint.along[i] * a, joint.along[i] * b); }
      return out;
    }
    out.radius = joint.width;
    return out;
  }

  return Object.freeze({
    object: obj.name, part: part.id, type: op.type, action, side: wanted, height, handedness, seconds, plan,
    timeline: Object.freeze({ touch, grip, start: moves, release, end: rests, pass: path ? Object.freeze([path.from, path.to]) : null }),
    stand: Object.freeze({ at: Object.freeze(place.slice()), yaw: made.faceYaw }),
    hands: Object.freeze({ lead, trail: both || follow ? (lead === 'right' ? 'left' : 'right') : null, both }),
    reach: Object.freeze({ needed, limit: body.reach, lean: max(0, needed - body.reach), ok: needed <= body.reach + body.lean }),
    values: Object.freeze([first, last]), floor: ground, radius: body.radius,
    path: path ? Object.freeze({ ...path, points: Object.freeze(path.points.map((p) => Object.freeze(p.slice()))) }) : null,
    at, keepOut,
  });
}
