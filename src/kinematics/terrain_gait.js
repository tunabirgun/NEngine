/**
 * NEngine Terrain Gait — walking on stairs, slopes and uneven ground (Pure CPU)
 *
 * The ground is a height function `ground(x, z)`. The planner reads risers and grade along the path,
 * puts one foothold on each tread (or two, for people who bring both feet together), matches the
 * steps before and after to them, and moves the pelvis from support to support. Climbing, the weight
 * comes over the leading foot first and that leg then lifts the body; descending, the standing knee
 * lowers the body while the other leg reaches down. The pelvis therefore rises and sinks in one pulse
 * per step. Legs adapt as in `createWalkGait`: planted feet never move, heels rise as reach asks.
 *
 * What the numbers rest on:
 *   - Stairs of 24 to 42 deg are met with the forefoot first, up and down, and cycle times do not
 *     depend on the inclination [1]. Peak knee flexion is 83 to 102 deg going up and 83 to 105 going
 *     down over seven studies, 94 and 91 on steps of 180 x 285 mm [2, table 7]; there the hip bends
 *     28 deg more going up and the ankle 10 deg more going down [3].
 *   - 90 steps/min suits young and older men on stairs [4].
 *   - The trunk is bent forward throughout ascent, 4 to 18 deg, more in shorter people [5].
 *   - Older people are slower, use the handrail more and clear the steps by less, and on treads of
 *     175 mm put both feet on one step [6].
 *   - Uphill the hip, knee and ankle are more flexed at contact and pelvis and trunk tilt forward;
 *     downhill the knee yields more, steps shorten and the trunk tilts back. People who stand on a
 *     slope keep the trunk vertical [7]. On grades up to 39%, walked at one speed, the changes in posture
 *     serve to lift the leg and the body going up and to control the descent going down [8].
 * Share of a step spent lifting, dip on landing, clearances and the loss of step length with grade are
 * working values.
 *
 * References, with what was read of each:
 *   [1] Riener R, Rabuffetti M, Frigo C (2002). Stair ascent and descent at different inclinations.
 *       Gait & Posture 15(1):32-44. doi:10.1016/S0966-6362(01)00162-X. Abstract only.
 *   [2] Zhang L, Liu G, Han B, et al. (2020). Knee joint biomechanics in physiological conditions and
 *       how pathologies can affect it: a systematic review. Applied Bionics and Biomechanics 2020:7451683.
 *       doi:10.1155/2020/7451683. Tables, in full text.
 *   [3] Protopapadaki A, Drechsler WI, Cramp MC, Coutts FJ, Scott OM (2007). Hip, knee, ankle kinematics
 *       and kinetics during stair ascent and descent in healthy young individuals. Clinical Biomechanics
 *       22(2):203-210. doi:10.1016/j.clinbiomech.2006.09.010. Abstract only.
 *   [4] Mian OS, Narici MV, Minetti AE, Baltzopoulos V (2007). Centre of mass motion during stair
 *       negotiation in young and older men. Gait & Posture 26(3):463-469.
 *       doi:10.1016/j.gaitpost.2006.11.202. Abstract only; the cadence was set by the authors.
 *   [5] Livingston LA, Mandigo JL, Irwin JD (1995). Influence of stair dimensions and subject height on
 *       angular displacement of the trunk during stairclimbing. ISBS Conference Proceedings.
 *       https://ojs.ub.uni-konstanz.de/cpa/article/view/2996. Full text; six young women.
 *   [6] Di Giulio I, Reeves ND, Roys M, et al. (2020). Stair gait in older adults worsens with smaller
 *       step treads and when transitioning between level and stair walking. Frontiers in Sports and
 *       Active Living 2:63. doi:10.3389/fspor.2020.00063. Abstract and results, in full text.
 *   [7] Leroux A, Fung J, Barbeau H (2002). Postural adaptation to walking on inclined surfaces: I. Normal
 *       strategies. Gait & Posture 15(1):64-74. doi:10.1016/S0966-6362(01)00181-3. Abstract only.
 *   [8] Lay AN, Hass CJ, Gregor RJ (2006). The effects of sloped surfaces on locomotion: a kinematic and
 *       kinetic analysis. Journal of Biomechanics 39(9):1621-1628. doi:10.1016/j.jbiomech.2005.05.005.
 *       Abstract only.
 */

import { clamp, minJerk } from './springs.js';
import { ankleOffset, pelvisExcursion } from './gait_cycle.js';

const PI = Math.PI, DEG = PI / 180;
const lerp = (a, b, u) => a + (b - a) * u;
const softPlus = (x, e) => (x <= -e ? 0 : x >= e ? x : ((x + e) * (x + e)) / (4 * e));

/** Working values; lengths in metres at 1.77 m, times in seconds. */
export const TERRAIN_GAIT = Object.freeze({
  step: 0.6, level: 0.54, up: 0.67, down: 0.62, slopeUp: 0.6, slopeDown: 0.52,
  shorterUp: 0.8, shorterDown: 1.05, // Share of step length lost per unit of grade.
  double: 0.25, // Double support as a share of a step.
  clearance: 0.028, nosing: 0.03, riser: 0.035,
});

const KNEE_MIN = 7 * DEG, MAX_RISE = 1.45;
/** Samples a second of the body tracks. */
export const TRACK_RATE = 120;
const RATE = TRACK_RATE;

/** Risers along a path: `{ s, dy }` where the ground jumps by more than `least` within 10 mm. */
export function findRisers(heightAlong, length, least = TERRAIN_GAIT.riser) {
  const out = [], ds = 0.004, reach = 0.012;
  for (let s = -0.6; s < length + 0.6; s += ds) {
    const dy = heightAlong(s + reach) - heightAlong(s);
    if (Math.abs(dy) < least) continue;
    // Bisect for the jump, then step past it.
    let lo = s, hi = s + reach;
    const half = heightAlong(lo) + dy / 2;
    for (let k = 0; k < 24; k++) { const m = (lo + hi) / 2; if ((heightAlong(m) - half) * dy > 0) hi = m; else lo = m; }
    const a = heightAlong(lo - 0.004), b = heightAlong(hi + 0.004);
    if (Math.abs(b - a) >= least) out.push({ s: (lo + hi) / 2, dy: b - a });
    s = hi + reach;
  }
  return out;
}

/**
 * Footholds along a path: `[{ s, foot, kind }]`, `kind` naming how the step into it goes: 'level',
 * 'up', 'down', 'slopeUp', 'slopeDown' or 'close' (the feet come together).
 */
export function planFootholds({ heightAlong, length, risers, foot, scale, step, together = false, lead = 0, count = null }) {
  const shoe = foot.heel + foot.ball + foot.toeTip, marks = [];
  const inside = risers.filter((r) => r.s > -1e-6 && r.s < length + 1e-6);
  for (let i = 0; i < inside.length; i++) {
    const r = inside[i], before = inside[i - 1], after = inside[i + 1], up = r.dy > 0;
    if (!before || r.s - before.s > 0.62 * scale + shoe) {
      // The last place before the first riser: toes short of it going up, near the edge going down.
      const toe = up ? 0.07 * scale : 0.02 * scale;
      marks.push({ s: Math.max(0, r.s - toe - foot.ball - foot.toeTip), kind: null, edge: true });
    }
    const run = after ? after.s - r.s : Infinity, room = run - shoe;
    const inset = up ? Math.min(0.3 * Math.max(0, room), room - 0.03 * scale, 0.05 * scale) : room >= 0 ? Math.min(0.35 * room, 0.06 * scale) : 0.012;
    marks.push({ s: r.s + foot.heel + inset, kind: up ? 'up' : 'down', edge: true });
  }
  const places = [], push = (s, kind, tread = false) => places.push({ s, kind, tread });
  let from = 0;
  const stretch = (to, last) => {
    const gap = to - from, grade = (heightAlong(from + 0.5 * gap + 0.1) - heightAlong(from + 0.5 * gap - 0.1)) / 0.2;
    const natural = step * (grade > 0 ? 1 - TERRAIN_GAIT.shorterUp * grade : 1 + TERRAIN_GAIT.shorterDown * grade);
    const n = count != null && !marks.length ? Math.max(1, count - 1) : gap < 0.12 * scale ? 0 : Math.max(1, Math.ceil(gap / Math.max(0.2 * scale, natural) - 0.2));
    const kind = grade > 0.03 ? 'slopeUp' : grade < -0.03 ? 'slopeDown' : 'level';
    for (let k = 1; k <= n; k++) push(from + (gap * k) / n, kind);
    if (last && n === 0 && gap > 1e-3) push(to, kind);
    if (n) from = to;
  };
  for (const m of marks) {
    if (!m.kind) { stretch(m.s, false); from = Math.max(from, places.length ? places[places.length - 1].s : 0); continue; }
    push(m.s, m.kind, true);
    if (together) push(m.s, 'close', true);
    from = m.s;
  }
  stretch(length, true);
  // Alternate feet; whoever brings the feet together leads every step with the same one.
  let next = lead;
  const holds = places.map((p) => { const h = { ...p, foot: next }; next = 1 - next; return h; });
  const end = holds[holds.length - 1];
  if (end && end.kind !== 'close') holds.push({ s: end.s, kind: 'close', tread: end.tread, foot: next });
  return holds;
}

/** Uniform cubic B-spline over dense samples at `TRACK_RATE`: C2, evaluated in constant time. */
export function denseTrack(values) {
  const n = values.length;
  return (t) => {
    const x = clamp(t * RATE, 0, n - 1), i = Math.min(n - 2, Math.floor(x)), u = x - i;
    const a = values[Math.max(0, i - 1)], b = values[i], c = values[i + 1], d = values[Math.min(n - 1, i + 2)];
    const v = 1 - u, u2 = u * u, u3 = u2 * u;
    return (v * v * v * a + (3 * u3 - 6 * u2 + 4) * b + (-3 * u3 + 3 * u2 + 3 * u + 1) * c + u3 * d) / 6;
  };
}

/** Two passes of a cosine window of half-width `seconds`; ends held. */
export function smoothTrack(values, seconds) {
  const r = Math.max(1, Math.round(seconds * RATE)), n = values.length;
  let from = values;
  for (let pass = 0; pass < 2; pass++) {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let sum = 0, weight = 0;
      for (let k = -r; k <= r; k++) { const w = 1 + Math.cos((PI * k) / (r + 1)); sum += w * from[clamp(i + k, 0, n - 1)]; weight += w; }
      out[i] = sum / weight;
    }
    from = out;
  }
  return from;
}

/** Monotone piecewise cubic through `[{ t, v }]` (Fritsch-Carlson), sampled on the track grid. */
function throughKnots(knots, samples) {
  const n = knots.length, d = [], m = new Array(n).fill(0), out = new Float64Array(samples);
  for (let i = 0; i < n - 1; i++) d.push((knots[i + 1].v - knots[i].v) / (knots[i + 1].t - knots[i].t));
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]);
  let k = 0;
  for (let j = 0; j < samples; j++) {
    const t = j / RATE;
    while (k < n - 2 && t > knots[k + 1].t) k++;
    const h = knots[k + 1].t - knots[k].t, u = clamp((t - knots[k].t) / h), u2 = u * u, u3 = u2 * u;
    out[j] = (2 * u3 - 3 * u2 + 1) * knots[k].v + (u3 - 2 * u2 + u) * h * m[k] + (-2 * u3 + 3 * u2) * knots[k + 1].v + (u3 - u2) * h * m[k + 1];
  }
  return out;
}

/**
 * Shoe set down flat at a place: sole reference under the ankle, with the grade and the cross fall of
 * the ground as `tilt` (positive toes down) and `roll`.
 */
export function settleShoe({ ground, foot, scale }, x, z, yaw, side) {
  const fx = Math.sin(yaw), fz = Math.cos(yaw), y = (d) => ground(x + fx * d, z + fz * d), mid = y(0), pts = [];
  for (const d of [-0.9 * foot.heel, -0.5 * foot.heel, 0, 0.5 * foot.ball, 0.95 * foot.ball, foot.ball + 0.95 * foot.toeTip]) {
    const h = y(d);
    if (Math.abs(h - mid) < 0.025 + 0.6 * Math.abs(d)) pts.push([d, h]);
  }
  // A plane through the parts of the sole that have ground, then raised until none is inside it.
  let n = pts.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [d, h] of pts) { sx += d; sy += h; sxx += d * d; sxy += d * h; }
  const det = n * sxx - sx * sx, slope = n > 2 && det > 1e-9 ? (n * sxy - sx * sy) / det : 0;
  let base = -Infinity;
  for (const [d, h] of pts) base = Math.max(base, h - slope * d);
  const ls = 0.03 * scale, cross = (ground(x + ls * fz, z - ls * fx) - ground(x - ls * fz, z + ls * fx)) / (2 * ls);
  return { x, y: base, z, yaw, tilt: -Math.atan(slope), roll: Math.abs(cross) < 0.6 ? Math.atan(cross) : 0, side };
}

/**
 * Builds a walk over the ground.
 *
 * @param {object} spec
 * - `leg`: { thigh, shin, hipX, stance, rest, stand, scale }, `rest` the hip height in motion, `stand` at rest;
 *  , `foot`: { ankle, heel, ball, toeTip } in metres
 * - `ground(x, z)`: height of the ground; steps are jumps in it
 * - `path(s, out)`: writes { x, z, yaw } at arc length `s`; `length` of the path
 * - `seconds`: total time, or null to keep the natural pace; `count`: number of steps on plain ground
 * - `pace`: 1 is calm everyday, more is quicker; `together`: both feet on each tread
 * - `lead`: foot that moves first, 0 right or 1 left; `lift`: factor on toe clearance
 * - `stand`: places { x, z, yaw } of the right and left foot at the start, if not side by side
 * - `places`: [{ foot, x, z, yaw }] footholds to use as they are; the body follows between the feet
 * - `pauses`: [{ after, seconds }] rests with both feet down after the given foothold index
 */
export function createTerrainGait({ leg, foot, ground, path, length, seconds = null, count = null, pace = 1, together = false, lead = 0, lift = 1, pauses = [], step = null, stand = null, places = null }) {
  const { thigh, shin, hipX, stance, rest, scale } = leg, G = TERRAIN_GAIT;
  const sq = thigh * thigh + shin * shin, prod = 2 * thigh * shin, legFor = (flex) => Math.sqrt(sq + prod * Math.cos(flex)), flexOf = (len) => Math.acos(clamp((len * len - sq) / prod, -1, 1));
  const straight = legFor(KNEE_MIN), P = { x: 0, z: 0, yaw: 0 }, size = Math.sqrt(scale);
  // The path runs on straight past its ends, so shoes there still find ground.
  const at = (s, out = P) => {
    const c = clamp(s, 0, length);
    path(c, out);
    if (s !== c) { out.x += Math.sin(out.yaw) * (s - c); out.z += Math.cos(out.yaw) * (s - c); }
    return out;
  };
  const heightAlong = (s) => { at(s); return ground(P.x, P.z); };
  const risers = findRisers(heightAlong, length);
  const plan = places ? places.map((p) => ({ ...p })) : planFootholds({ heightAlong, length, risers, foot, scale, step: step ?? G.step * scale, together, lead, count });

  /** Foot on the ground at path position `s`. */
  function settleFoot(s, side) {
    at(s);
    const lat = (side ? 1 : -1) * stance;
    return settleShoe({ ground, foot, scale }, P.x + lat * Math.cos(P.yaw), P.z - lat * Math.sin(P.yaw), P.yaw + (side ? 1 : -1) * 0.08, side);
  }

  /** With given places the body keeps to the middle of the feet, turned as they are on average. */
  function followFeet() {
    const feet = [0, 1].map((i) => holds[i][0]), mid = () => ({ x: 0.5 * (feet[0].x + feet[1].x), z: 0.5 * (feet[0].z + feet[1].z), yaw: 0.5 * (feet[0].yaw + feet[1].yaw) });
    const line = [{ s: 0, ...mid() }];
    plan.forEach((p) => {
      const was = line[line.length - 1], old = feet[p.foot], far = Math.hypot(p.x - old.x, p.z - old.z);
      let turn = (p.yaw - old.yaw) % (2 * PI);
      if (turn > PI) turn -= 2 * PI; else if (turn < -PI) turn += 2 * PI;
      p.place = settleShoe({ ground, foot, scale }, p.x, p.z, old.yaw + turn, p.foot);
      feet[p.foot] = p.place;
      // Small steps ride at the mean height of the feet and do not bob from one to the other.
      p.level = 0.5 * (feet[0].y + feet[1].y);
      const now = mid();
      // Path length stands for effort: a turn on the spot still takes its share.
      p.s = was.s + Math.max(0.05 * scale, Math.hypot(now.x - was.x, now.z - was.z), 0.12 * scale * Math.abs(turn));
      p.kind = Math.abs(p.place.y - old.y) > 0.07 * scale ? (p.place.y > old.y ? 'up' : 'down') : far > 0.4 * scale ? 'level' : 'shuffle';
      line.push({ s: p.s, ...now });
    });
    return line;
  }

  // ── Timing ──
  const kindTime = { level: G.level, up: G.up, down: G.down, slopeUp: G.slopeUp, slopeDown: G.slopeDown, close: 0.56, shuffle: 0.52 };
  const shift = 0.42 * size / pace;
  const holds = [0, 1].map((i) => [{ ...(stand ? settleShoe({ ground, foot, scale }, stand[i].x, stand[i].z, stand[i].yaw, i) : settleFoot(0, i)), s: 0, strike: -Infinity, off: Infinity, r0: 0, slap: 1, push: 1, kind: 'stand' }]);
  const given = places ? followFeet() : null, riserNear = (s) => { let best = 0, near = Infinity; for (const e of risers) { const d = Math.abs(e.s - s); if (d < near) { near = d; best = Math.abs(e.dy); } } return best; };
  // A slow start, a shorter breath before the first riser and a little slower toward the top.
  const ease = (k) => (k === 0 ? 1.15 : 1) * (plan[k + 1]?.kind === 'up' && plan[k].kind !== 'up' ? 1.1 : 1) * (plan[k].kind === 'up' && plan[k + 2] && plan[k + 2].kind !== 'up' ? 1.06 : 1);
  const steps = [];
  let clock = shift;
  plan.forEach((p, k) => {
    const was = plan[k - 1]?.kind, left = p.kind === 'level' && (was === 'up' || was === 'down'), climbs = p.kind === 'up' || p.kind === 'down' || left, tall = climbs ? clamp(riserNear(p.s) / (0.165 * scale), 0.8, 1.7) ** 0.7 : 1, T = ((left ? kindTime[was] : kindTime[p.kind]) * size * tall * ease(k)) / pace, D = G.double * T, rest_ = pauses.find((q) => q.after === k)?.seconds ?? 0;
    clock += k === 0 ? 0.8 * T : T;
    steps.push({ ...p, k, T, D, hold: D + rest_, pause: rest_, strike: clock });
    clock += rest_;
  });
  // The last step and the closing one ease out.
  for (const [back, extra] of [[1, 0.16], [2, 0.08]]) { const i = steps.length - back; if (i > 0) { for (let k = i; k < steps.length; k++) steps[k].strike += extra * size / pace; clock += extra * size / pace; } }
  let total = clock + 0.7 * size / pace;
  if (seconds != null) {
    const f = seconds / total;
    for (const st of steps) for (const key of ['T', 'D', 'hold', 'pause', 'strike']) st[key] *= f;
    total = seconds;
  }
  const speedUp = seconds != null ? seconds / (clock + 0.7 * size / pace) : 1, first = shift * speedUp;
  let last = [holds[0][0], holds[1][0]];
  steps.forEach((st, k) => {
    const place = st.place ?? settleFoot(st.s, st.foot), up = st.kind === 'up', down = st.kind === 'down', grade = Math.tan(-place.tilt);
    // Shoe angle against the ground at contact: the forefoot meets a stair first, the heel plain
    // ground, and less so the steeper it climbs.
    const travel = clamp((st.s - last[st.foot].s) / (0.9 * scale));
    const r0 = up ? 0.06 : down ? 0.36 : st.kind === 'close' || st.kind === 'shuffle' ? 0.02 : -0.28 * travel * clamp(grade > 0 ? 1 - grade / 0.2 : 1 - Math.abs(grade) / 0.6);
    last[st.foot].off = k ? steps[k - 1].strike + steps[k - 1].hold : first;
    // A short step needs little push-off; a full stride the whole of it.
    last[st.foot].push = clamp(Math.hypot(place.x - last[st.foot].x, place.z - last[st.foot].z) / (0.45 * scale), 0.2, 1);
    const h = { ...place, push: 1, s: st.s, strike: st.strike, off: Infinity, r0, slap: down ? 0.75 * st.D : 0.6 * st.D, kind: st.kind, k };
    holds[st.foot].push(h);
    last[st.foot] = h;
    st.place = h;
  });

  // ── Body tracks ──
  const span = given ? given[given.length - 1].s : length;
  const samples = Math.ceil(total * RATE) + 1, start = holds[0][0], standY = 0.5 * (holds[0][0].y + holds[1][0].y);
  const support = (k) => (k < 0 ? { s: 0, y: standY } : { s: steps[k].s, y: steps[k].kind === 'shuffle' ? steps[k].level : steps[k].place.y });
  const along = [{ t: 0, v: 0 }, { t: 0.45 * first, v: 0.004 }], grades = [];
  const lifts = [], dips = [], leans = [];
  steps.forEach((st, k) => {
    const a = support(k - 1), b = support(k), gap = b.s - a.s, up = st.kind === 'up', down = st.kind === 'down', next = steps[k + 1];
    const single = (next ? next.strike - st.strike - st.hold : 0.4 * st.T), dy = b.y - a.y, stair = Math.abs(dy) > 0.06 * scale;
    const f = st.kind === 'close' ? 0.8 : next?.kind === 'close' && k === steps.length - 2 ? 0.42 : up ? 0.56 : down ? 0.66 : st.kind === 'slopeDown' ? 0.56 : st.kind === 'slopeUp' ? 0.5 : 0.5;
    const over = up ? 0.045 * scale : down ? 0.02 * scale : st.kind === 'slopeDown' ? 0.16 * gap : st.kind === 'slopeUp' ? 0.2 * gap : 0.24 * gap;
    if (gap > 1e-3) {
      along.push({ t: st.strike, v: a.s + f * gap });
      if (st.pause > 0.3) along.push({ t: st.strike + 0.3 * st.D + 0.08, v: a.s + (f + 0.1) * gap }, { t: st.strike + st.hold - 0.6 * st.D, v: a.s + (f + 0.13) * gap });
      if (next?.kind === 'close' && Math.abs(next.s - st.s) < 1e-6 && k === steps.length - 2) along.push({ t: next.strike - 0.1 * st.T, v: b.s - 0.004 * scale });
      else along.push({ t: st.strike + st.hold, v: Math.max(a.s + (f + 0.16) * gap, b.s - over) });
    }
    if (stair && up) lifts.push({ from: st.strike + st.hold - 0.22 * st.D, to: st.strike + st.hold + 0.93 * single, dy });
    else if (stair) {
      const before = steps[k - 1], free = before ? before.strike + before.hold : first;
      lifts.push({ from: lerp(free, st.strike, 0.1), to: st.strike + 1.05 * st.D, dy });
      dips.push({ from: st.strike - 0.1 * st.T, to: st.strike + st.D + 0.8 * single, by: 0.022 * scale });
    } else {
      const mid = (j) => (j < 0 ? 0.5 * first : steps[j].strike + steps[j].hold + 0.5 * ((steps[j + 1]?.strike ?? steps[j].strike + steps[j].T) - steps[j].strike - steps[j].hold));
      // Uphill the leading leg takes the weight first and then lifts, as on stairs but softer.
      const uphill = st.kind === 'slopeUp';
      lifts.push({ from: uphill ? lerp(mid(k - 1), st.strike, 0.75) : mid(k - 1), to: Math.min(total, uphill ? mid(k) + 0.42 * single : mid(k)), dy });
      if (gap > 1e-3) dips.push({ from: mid(k - 1), to: Math.min(total, mid(k)), by: pelvisExcursion(gap / scale) * scale * (steps[k - 1]?.kind === 'up' ? 0.35 : 1) });
    }
    grades.push(dy / Math.max(0.12 * scale, gap));
  });
  along.push({ t: total - 0.1 * size / pace, v: span }, { t: total, v: span });
  const knots = along.sort((p, q) => p.t - q.t).filter((p, i, all) => i === 0 || p.t - all[i - 1].t > 0.02);
  for (let i = 1; i < knots.length; i++) knots[i].v = Math.max(knots[i].v, knots[i - 1].v);
  const sTrack = smoothTrack(throughKnots(knots, samples), 0.1 * size);
  const hTrack = new Float64Array(samples), side = new Float64Array(samples), moving = new Float64Array(samples), climb = new Float64Array(samples), slope = new Float64Array(samples);
  for (let j = 0; j < samples; j++) {
    const t = j / RATE;
    let y = standY + rest;
    for (const l of lifts) y += l.dy * minJerk(clamp((t - l.from) / Math.max(0.05, l.to - l.from)));
    for (const d of dips) { const u = clamp((t - d.from) / (d.to - d.from)); y -= d.by * Math.sin(PI * u) ** 2; }
    hTrack[j] = y;
    // Support side: -1 on the right foot, 1 on the left, 0 in double support at the ends.
    let k = -1;
    while (k < steps.length - 1 && t >= steps[k + 1].strike + 0.5 * steps[k + 1].hold) k++;
    const lastOne = k === steps.length - 1;
    side[j] = t < 0.35 * first ? 0 : lastOne ? 0 : k < 0 ? (steps[0].foot ? -1 : 1) : steps[k].foot ? 1 : -1;
    let g = -1;
    while (g < steps.length - 1 && t >= steps[g + 1].strike - 0.55 * steps[g + 1].T) g++;
    const st = steps[Math.max(0, g)];
    climb[j] = g < 0 || lastOne ? 0 : st.kind === 'up' ? 1 : st.kind === 'down' ? -1 : 0;
    slope[j] = g < 0 || lastOne || climb[j] ? 0 : clamp(grades[g], -0.5, 0.5);
    moving[j] = t < 0.4 * first || t > total - 0.35 ? 0 : 1;
  }
  const hSmooth = smoothTrack(hTrack, 0.025), sideTrack = denseTrack(smoothTrack(side, 0.13 * size / pace)), moveTrack = denseTrack(smoothTrack(moving, 0.22)), climbTrack = denseTrack(smoothTrack(climb, 0.24)), slopeTrack = denseTrack(smoothTrack(slope, 0.24));
  // Place and heading of the body in time, eased once more so corners in the path do not show.
  const route = { x: new Float64Array(samples), z: new Float64Array(samples), yaw: new Float64Array(samples) }, spot = { x: 0, z: 0, yaw: 0 };
  const lineAt = (s, out) => {
    let k = 0;
    while (k < given.length - 2 && s > given[k + 1].s) k++;
    const a = given[k], b = given[k + 1], u = clamp((s - a.s) / (b.s - a.s));
    out.x = lerp(a.x, b.x, u); out.z = lerp(a.z, b.z, u); out.yaw = lerp(a.yaw, b.yaw, u);
    return out;
  };
  if (given) {
    for (let j = 0; j < samples; j++) { lineAt(sTrack[j], spot); route.x[j] = spot.x; route.z[j] = spot.z; route.yaw[j] = spot.yaw; }
    for (const key in route) route[key] = denseTrack(smoothTrack(route[key], 0.1 * size));
  }
  const sAt = denseTrack(sTrack), hAt = denseTrack(hSmooth);
  let drop = null, dropAt = () => 0;

  const pelvis = { x: 0, y: 0, z: 0, yaw: 0, s: 0, sway: 0, list: 0, turn: 0, side: 0, moving: 0, climb: 0, slope: 0 };
  /** Pelvis centre on the path, with sway, list and turn in the figure's own axes. */
  function pelvisAt(t, out = pelvis) {
    // Going up a slope the whole body leans from the ankles, so the pelvis runs ahead of the feet.
    out.slope = slopeTrack(t);
    out.s = sAt(t) + 0.14 * scale * Math.max(0, out.slope);
    if (given) { out.x = route.x(t); out.z = route.z(t); out.yaw = route.yaw(t); } else at(out.s, out);
    out.side = sideTrack(t); out.moving = moveTrack(t); out.climb = climbTrack(t); out.slope = slopeTrack(t);
    // Going down, the knees stay a little softer.
    out.y = hAt(t) - dropAt(t) - scale * (0.09 * Math.max(0, -out.slope) + 0.008 * Math.max(0, -out.climb)) + ((leg.stand ?? rest) - rest) * (1 - out.moving);
    out.sway = (0.02 + 0.016 * Math.abs(out.climb)) * scale * out.side;
    out.list = 3 * DEG * out.side * out.moving;
    out.turn = 0;
    return out;
  }
  const pv = { ...pelvis }, hip = [0, 0, 0], off = [0, 0];
  function hipAt(i, t, out) {
    pelvisAt(t, pv);
    const x = (i ? 1 : -1) * hipX, lx = pv.sway + x * Math.cos(pv.list), cs = Math.cos(pv.yaw), sn = Math.sin(pv.yaw);
    out[0] = pv.x + lx * cs; out[1] = pv.y + x * Math.sin(pv.list); out[2] = pv.z - lx * sn;
    return out;
  }

  // ── Feet ──
  const bendFor = (r, roll) => { const x = r - 0.6; return r <= 0 ? 0 : 0.91 * r - (x <= 0 ? 0 : (roll * 0.55 * x * x) / (x + 0.3)); };
  /** Ankle over a foothold with the shoe turned by `r` against the ground. */
  function ankleOver(h, r, bend, out) {
    ankleOffset(r, bend, foot, off);
    const c = Math.cos(h.tilt), s = Math.sin(h.tilt), fwd = off[0] * c + off[1] * s, up = off[1] * c - off[0] * s;
    out.ax = h.x + Math.sin(h.yaw) * fwd; out.ay = h.y + up; out.az = h.z + Math.cos(h.yaw) * fwd;
    return out;
  }
  const lateKnee = (toOff, push) => KNEE_MIN + 33 * DEG * push * clamp(1 - toOff / 0.24) ** 2.5;
  const probe = { ax: 0, ay: 0, az: 0 };
  function heelRise(h, len, roll) {
    const dist = (r) => { ankleOver(h, r, bendFor(r, roll), probe); return Math.hypot(probe.ax - hip[0], probe.ay - hip[1], probe.az - hip[2]); };
    const flat = dist(0), small = dist(0.05), gain = (flat - small) / 0.05;
    if (gain <= 0.004) return 0;
    const need = (flat - len) / gain;
    if (need <= -0.06) return 0;
    if (need <= 0) return softPlus(need, 0.06);
    let lo = 0, hi = MAX_RISE;
    for (let j = 0; j < 26; j++) { const m = 0.5 * (lo + hi); if (dist(m) > len) lo = m; else hi = m; }
    return softPlus(hi, 0.06);
  }
  const stanceState = () => ({ r: 0, bend: 0, pitch: 0, ax: 0, ay: 0, az: 0, knee: 0 });
  function stanceAt(i, h, t, out) {
    hipAt(i, t, hip);
    const x = Number.isFinite(h.strike) && h.r0 ? (t - h.strike) / h.slap : 1, slap = x < 1 ? h.r0 * (1 - x) ** 2 * (1 + x) : 0;
    const toOff = h.off - t, roll = minJerk(clamp(1 - toOff / 0.2)), strong = Number.isFinite(h.off) ? 1 : 0;
    // Push-off lifts the heel over the last quarter second; reach may ask for more, never less.
    const plan_ = strong * 30 * DEG * h.push * clamp((0.26 - toOff) / 0.26) ** 2.4, need = heelRise(h, legFor(lateKnee(toOff, h.push)), roll);
    const late = plan_ > 0 ? plan_ + softPlus(need - plan_, Math.min(0.05, plan_)) : need;
    out.r = slap > 0 ? slap + Math.max(0, late) * minJerk(clamp(x)) : slap < 0 ? slap : late;
    out.bend = bendFor(out.r, roll) * (slap > 0 ? minJerk(clamp(x * 1.4)) : 1);
    out.pitch = h.tilt + out.r;
    ankleOver(h, out.r, out.bend, out);
    out.knee = flexOf(Math.hypot(out.ax - hip[0], out.ay - hip[1], out.az - hip[2]));
    return out;
  }

  const a0 = stanceState(), a1 = stanceState(), b0 = stanceState(), b1 = stanceState(), sh = { ax: 0, ay: 0, az: 0, pitch: 0, bend: 0 };
  const DIES = 0.45, wing = (x) => { const v = Math.min(1, x / DIES); return DIES * (v - 6 * v ** 3 + 8 * v ** 4 - 3 * v ** 5); }; // Lets the lift-off velocity die out.
  const fall = (v) => -wing(1 - v);
  /** Ankle and shoe angle of a swing at share `v`, for one trial of its shape. */
  function swingPath(sw, v, tau, out) {
    const { a, b, va, vb, T, shape, from } = sw, fw = minJerk(clamp((v - shape.wait) / (1 - shape.wait - shape.early))), vert = shape.up > 0 ? minJerk(clamp(v / 0.72)) : shape.up < 0 ? minJerk(clamp((v - 0.3) / 0.7)) : minJerk(v);
    const w0 = wing(v) * T, w1 = fall(v) * T, arch = shape.arch * Math.sin(PI * v ** shape.skew) ** 2;
    // Climbing, the bending knee first draws the foot up and a little back from the riser.
    const back = shape.back * Math.sin(PI * clamp(v / 0.56)) ** 2;
    out.ax = lerp(a.ax, b.ax, fw) + va[0] * w0 + vb[0] * w1 - back * sw.fx;
    out.az = lerp(a.az, b.az, fw) + va[2] * w0 + vb[2] * w1 - back * sw.fz;
    out.ay = lerp(a.ay, b.ay, vert) + va[1] * w0 + vb[1] * w1 + arch;
    const settle = minJerk(clamp(v / shape.level));
    out.pitch = lerp(a.pitch, b.pitch, settle) + va[3] * T * v * Math.max(0, 1 - v / 0.3) ** 3 - shape.toes * Math.sin(PI * v) ** 2;
    // The toe box stays along the ground while the shoe turns level.
    out.bend = a.bend * clamp((out.pitch - from.tilt) / Math.max(0.05, a.r));
    return out;
  }
  const shoePoints = [[-foot.heel, 0], [0.4 * foot.ball, 0], [foot.ball, 0], [foot.ball + foot.toeTip, 1]];
  const edges = risers.map((e) => {
    const c = { ...at(e.s) }, fx = Math.sin(c.yaw), fz = Math.cos(c.yaw), side = (d) => ground(c.x + fx * d, c.z + fz * d);
    return { s: e.s, x: c.x, z: c.z, fx, fz, top: Math.max(side(0.02), side(-0.02)) };
  });
  const shoe = new Float64Array(12);
  /** Heel, mid-sole, ball and toe tip of a swing at share `v`, in stage space. */
  function shoeAt(sw, v) {
    swingPath(sw, v, 0, sh);
    const yaw = lerp(sw.from.yaw, sw.to.yaw, minJerk(v)), fx = Math.sin(yaw), fz = Math.cos(yaw), c = Math.cos(sh.pitch), s = Math.sin(sh.pitch);
    shoePoints.forEach(([d, toe], k) => {
      const beyond = toe ? foot.toeTip : 0, along_ = d - beyond, tp = sh.pitch - sh.bend;
      const fwd = along_ * c - foot.ankle * s + beyond * Math.cos(tp), up = -foot.ankle * c - along_ * s - beyond * Math.sin(tp);
      shoe[3 * k] = sh.ax + fx * fwd; shoe[3 * k + 1] = sh.ay + up; shoe[3 * k + 2] = sh.az + fz * fwd;
    });
    return shoe;
  }
  /** Least room between the shoe and the ground at one moment of a swing. */
  function roomUnder(sw, v) {
    shoeAt(sw, v);
    const near = 0.014 * Math.min(1, v / 0.4, (1 - v) / 0.4) ** 2, fx = sw.fx, fz = sw.fz;
    let room = Infinity;
    for (let k = 0; k < 12; k += 3) {
      // A little room fore and aft too, so nosings are cleared and not grazed.
      let g = ground(shoe[k], shoe[k + 2]);
      for (const e of [-near, near]) g = Math.max(g, ground(shoe[k] + fx * e, shoe[k + 2] + fz * e));
      room = Math.min(room, shoe[k + 1] - g);
    }
    return room;
  }
  function planSwing(i, from, to) {
    const T = to.strike - from.off, h = Math.min(0.01, 0.05 * T);
    const a = { ...stanceAt(i, from, from.off, a1) }, p = stanceAt(i, from, from.off - h, a0), b = { ...stanceAt(i, to, to.strike, b0) }, n = stanceAt(i, to, to.strike + h, b1);
    const cap = (v, m) => clamp(v, -m, m);
    const va = [(a.ax - p.ax) / h, (a.ay - p.ay) / h, (a.az - p.az) / h, (a.pitch - p.pitch) / h].map((v, q) => cap(v, q === 3 ? 6 : q === 1 ? 0.7 : 1.4)), vb = [(n.ax - b.ax) / h, (n.ay - b.ay) / h, (n.az - b.az) / h].map((v) => cap(v, 0.5));
    const dy = to.y - from.y, stair = risers.some((e) => e.s > from.s + 1e-3 && e.s < to.s + 1e-3);
    if (stair && dy > 0) for (const q of [0, 2]) va[q] = cap(va[q], 0.5);
    const shape = { up: stair ? Math.sign(dy) || 0 : 0, wait: 0, early: 0, arch: 0, back: 0, toes: stair && dy > 0 ? 0.14 : 0.05, skew: stair ? (dy > 0 ? 0.62 : 0.72) : 0.85, level: stair && dy > 0 ? 0.45 : 0.62 };
    const reach = Math.hypot(to.x - from.x, to.z - from.z) || 1, sw = { i, from, to, a, b, va, vb, T, shape, fx: (to.x - from.x) / reach, fz: (to.z - from.z) / reach, edges: edges.filter((e) => e.s > from.s && e.s < to.s + 1e-3) }, want = (stair ? G.nosing : 0.62 * G.clearance) * scale * lift, N = 28;
    const was = new Float64Array(4 * 2 * sw.edges.length);
    const fits = () => {
      let lack = 0;
      for (let k = 1; k < N; k++) {
        const v = k / N, open = Math.min(1, v / 0.16, (1 - v) / 0.14);
        lack = Math.max(lack, want * open * open - 0.002 * scale - roomUnder(sw, v));
        // Every part of the shoe passes over each edge with some room.
        sw.edges.forEach((e, q) => {
          for (let p = 0; p < 4; p++) {
            const d = (shoe[3 * p] - e.x) * e.fx + (shoe[3 * p + 2] - e.z) * e.fz, y = shoe[3 * p + 1], o = 8 * q + 2 * p;
            if (k > 1 && was[o] * d < 0) lack = Math.max(lack, 0.021 * scale * lift - (lerp(was[o + 1], y, was[o] / (was[o] - d)) - e.top));
            was[o] = d; was[o + 1] = y;
          }
        });
      }
      return lack;
    };
    // Tilt of the shank behind the knee; past some 60 deg a climbing step looks like a kick.
    const kick = () => {
      let worst = 0;
      for (let k = 1; k < 8; k++) {
        const v = 0.07 * k;
        swingPath(sw, v, 0, sh); hipAt(i, from.off + v * T, hip);
        const fx = (hip[0] - sh.ax) * Math.sin(from.yaw) + (hip[2] - sh.az) * Math.cos(from.yaw), up = hip[1] - sh.ay, len = Math.min(Math.hypot(fx, up), straight);
        const at_ = Math.acos(clamp((shin * shin + len * len - thigh * thigh) / (2 * shin * len), -1, 1));
        worst = Math.max(worst, Math.atan2(fx, up) + at_);
      }
      return worst;
    };
    let best = null;
    for (const skew of shape.up > 0 ? [0.62, 0.75, 0.9] : [shape.skew]) for (const wait of shape.up > 0 ? [0, 0.08, 0.16, 0.24] : [0]) for (const early of shape.up ? [0, 0.1, 0.2] : [0]) for (const back of shape.up > 0 ? [0, 0.03 * scale, 0.06 * scale] : [0]) {
      Object.assign(shape, { skew, wait, early, back });
      let lo = 0, hi = 0.45 * scale;
      shape.arch = hi;
      if (fits() > 0.002 * scale) { const c = 10 + fits(); if (!best || c < best.cost) best = { cost: c, skew, wait, early, back, arch: hi }; continue; }
      for (let k = 0; k < 14; k++) { shape.arch = (lo + hi) / 2; if (fits() > 1e-4) lo = shape.arch; else hi = shape.arch; }
      const cost = hi + 0.25 * (wait + early) * scale + 0.3 * back + (shape.up > 0 ? 0.5 * scale * Math.max(0, kick() - 52 * DEG) : 0);
      if (!best || cost < best.cost) best = { cost, skew, wait, early, back, arch: hi };
    }
    Object.assign(shape, { skew: best.skew, wait: best.wait, early: best.early, back: best.back, arch: Math.max(best.arch, shape.up ? 0.02 * scale : 0.012 * scale) });
    sw.room = -fits(); sw.kick = kick() / DEG;
    return sw;
  }
  let swings = [new Map(), new Map()];

  /**
   * Shoe at time `t`: `anklePos`, `pitch` and `toeBend` for the figure, `pos` the sole reference.
   * `planted` while the sole or the forefoot is down.
   */
  function footAt(i, t, out = null) {
    const res = out || { pos: [0, 0, 0], anklePos: [0, 0, 0], yaw: 0, pitch: 0, toeBend: 0, roll: 0, rocker: 2, planted: true };
    const list = holds[i];
    let k = 0;
    while (k < list.length - 1 && t >= list[k + 1].strike) k++;
    const h = list[k];
    if (t <= h.off || k === list.length - 1) {
      const st = stanceAt(i, h, t, a0);
      res.pos[0] = h.x; res.pos[1] = h.y; res.pos[2] = h.z;
      res.anklePos[0] = st.ax; res.anklePos[1] = st.ay; res.anklePos[2] = st.az;
      res.yaw = h.yaw; res.pitch = st.pitch; res.toeBend = st.bend; res.roll = h.roll * (1 - minJerk(clamp(Math.abs(st.r) / 0.4)));
      res.rocker = st.r < -1e-3 ? 1 : st.r < 1e-3 ? 2 : st.r - st.bend > 0.09 * st.r + 0.02 ? 4 : 3;
      res.planted = true;
      return res;
    }
    const to = list[k + 1], sw = swings[i].get(k), v = clamp((t - h.off) / (to.strike - h.off));
    swingPath(sw, v, t - h.off, sh);
    ankleOffset(0, 0, foot, off);
    res.anklePos[0] = sh.ax; res.anklePos[1] = sh.ay; res.anklePos[2] = sh.az;
    res.pos[0] = sh.ax; res.pos[1] = sh.ay - foot.ankle; res.pos[2] = sh.az;
    res.yaw = lerp(h.yaw, to.yaw, minJerk(v)); res.pitch = sh.pitch; res.toeBend = sh.bend; res.roll = to.roll * minJerk(clamp((v - 0.6) / 0.4));
    res.rocker = 0; res.planted = false;
    return res;
  }
  const planSwings = () => { swings = holds.map((list, i) => { const m = new Map(); for (let k = 0; k < list.length - 1; k++) m.set(k, planSwing(i, list[k], list[k + 1])); return m; }); };

  /** Lowers the pelvis, smoothly and only where a leg would have to be straighter than it can be. */
  function settle() {
    const pose = footAt(0, 0), win = Math.round(0.14 * RATE);
    let worst = 0;
    for (let pass = 0; pass < 6; pass++) {
      planSwings();
      const need = new Float64Array(samples);
      worst = 0;
      for (let j = 0; j < samples; j += 2) for (let i = 0; i < 2; i++) {
        footAt(i, j / RATE, pose); hipAt(i, j / RATE, hip);
        const dx = pose.anklePos[0] - hip[0], dz = pose.anklePos[2] - hip[2], lack = hip[1] - pose.anklePos[1] - Math.sqrt(Math.max(0, straight * straight - dx * dx - dz * dz));
        if (lack > 0) { need[j] = Math.max(need[j], lack); if (j + 1 < samples) need[j + 1] = need[j]; worst = Math.max(worst, lack); }
      }
      if (worst < 2e-4) break;
      const peaks = Float64Array.from(need, (_, j) => { let m = 0; for (let q = -win; q <= win; q++) m = Math.max(m, need[clamp(j + q, 0, samples - 1)]); return m; });
      const soft = smoothTrack(peaks, 0.07);
      drop = Float64Array.from(soft, (v, j) => (drop ? drop[j] : 0) + 1.03 * v);
      dropAt = denseTrack(drop);
    }
    return worst;
  }
  const lack = settle();

  return {
    duration: total, steps, holds, risers, lack, pelvisAt, footAt, hipAt, first,
    swings: () => swings,
    /** Deepest extra lowering of the pelvis that reach asked for, in metres. */
    lowered: drop ? Math.max(...drop) : 0,
    start,
  };
}
