/**
 * NEngine Door Actions — opening, passing, holding, closing, knocking and fetching with the whole body
 *
 * Every planner reads the operating record of a door (`userData.info.operation`) and returns a
 * frozen plan of `planInteraction`: play it with `applyInteraction(figure, plan, frame)`.
 * Durations come from the leaf-dynamics plans and the reach, step and head-turn planners, so a
 * bronze door takes its time and a cupboard does not. Distances scale with the figure. A plan that
 * would put the body through a leaf, a jamb or a drawer front is not returned: the planner tries
 * small variations and then throws a `RangeError` that says what is in the way.
 *
 *   planDoorPassage        hinged door, pulled or pushed: approach, handle, leaf, passage, and
 *                          the door left open, closed behind, or released to its closer
 *   planDoorClose          close a door that stands open, from either side
 *   planDoorPeek           open a hand's breadth, look in, close
 *   planDoorHold           open for somebody else and hold the door clear of the opening
 *   planDoorKnock          knock and wait
 *   planDoubleDoors        both leaves at once (including heavy bronze doors with body weight)
 *   planSlidingPassage     shoji and barn sliders
 *   planRevolvingPassage   in step with the wing, inside its compartment
 *   planCupboardFetch      cabinet door or drawer: open, crouch if low, reach in, close
 *
 * Which hand does what follows filmed people: the hand nearest the latch opens, the hand nearest
 * the hinges sees the leaf on. A pull door is drawn with the body: one step back at the pace of the
 * handle, a change of hands where the shoulders come round the edge, then straight through. A push
 * door is followed in. The change of hands leaves the leaf to its own momentum for under half a
 * second, and it gains no speed in that time.
 * Step, grip and passage times are those of filmed door actions (`OPERATION_SOURCES`); the push
 * point is 250 to 350 mm from the edge (Chang & Drury 2007).
 */

import * as T from '../core/three.js';
import { DEG, clamp, lerp, pi, wrapAngle } from '../core/math.js';
import { minJerk, planTurnDuration } from '../kinematics/index.js';
import { anchorsOf } from '../library/anchors.js';
import { operationOf, planOperation } from '../library/openings.js';
import { bodyRoom, fitOperation, hingedPart, momentOf, objectGuide, planPasses, positionAt, sideOf, untilClear } from './door_geometry.js';
import { CONTACT_SHAPES, fingerOn, gripFor, palmOn, pinchAt, slideGrip } from './interaction_grips.js';
import { createScript, fixedFrame, handleFrame, headingOf, leafFrame, reachSeconds, stageFrameOf, stance } from './interaction.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const GRIP_SETTLE = 0.2; // s from touching the handle to turning it
const EYE = 0.93; // of the figure's height

const bodyMass = (figure) => 22 * figure.dims.height ** 2;

/*
 * How far a body must lean to push or pull with a force: the weight has to move by F h / m g for
 * the force at hand height h to balance. A light door needs a couple of degrees, a bronze leaf ten.
 */
function leanFor(figure, force, height) {
  const shift = (force * height) / (bodyMass(figure) * 9.81);
  return clamp(shift / figure.dims.hipStand, 0.02, 0.24);
}

const peakForce = (op) => (op.plan.swing || op.plan).peakForce ?? 30;

// Trunk and pelvis work against a leaf while it gains speed; `sign` is +1 to push, -1 to pull.
function putWeight(s, figure, op, at, height, sign) {
  const a = leanFor(figure, peakForce(op), height);
  const start = at + (op.plan.start ?? 0);
  const swing = op.plan.swing || op.plan;
  const rise = swing.t[1] ?? 0.4;
  const times = [start - 0.3, start + 0.35 * rise, start + Math.max(0.25, 0.8 * rise), start + rise + 0.55];
  s.bend('pitch', sign * 0.62 * a, times);
  s.bend('ahead', sign * 0.3 * a, times);
  if (a > 0.1) s.bend('sink', 0.24 * a, times);
  return a;
}

const need = (ok, message) => { if (!ok) throw new RangeError(message); };

// Turn of the wrist that starts a knob early, so the end of the turn stays comfortable.
const preTurn = (note, release) => (note?.sign ? -0.38 * note.sign * release : 0);

// ── Hinged doors ─────────────────────────────────────────────────────────────

/**
 * A hinged door, walked through.
 *
 * `side` is `'pull'` (the leaf comes to the figure) or `'push'`. `after` is `'leave'` (stays
 * open), `'close'` (closed behind) or `'closer'` (its own closer shuts it; needs one). `approach`
 * and `depart` are the metres walked before and after; zero starts or ends at the door. `open`
 * limits the opening angle, `pace` scales hand and feet together (0.8 careful to 1.2 brisk).
 */
export function planDoorPassage(figure, door, { part = 0, side = 'pull', after = null, approach = 1.5, depart = 1.4, open = null, pace = 1 } = {}) {
  const d = hingedPart(figure, door, part);
  need(side === 'pull' || side === 'push', `planDoorPassage: side must be 'pull' or 'push' (got ${side})`);
  const finish = after ?? (d.hinge.closer ? 'closer' : 'leave');
  need(['leave', 'close', 'closer'].includes(finish), `planDoorPassage: unknown ending '${finish}'`);
  need(finish !== 'closer' || d.hinge.closer, `planDoorPassage: ${door.name} has no closer`);
  need(d[side], `planDoorPassage: ${door.name} has no handle on its ${side} side`);
  // A door to be shut again is opened no further than the arm can fetch it back from.
  need(finish !== 'close' || d.w < 1.1, `planDoorPassage: ${door.name} is too wide to be shut in passing; close it with planDoorClose`);
  const fetch = Math.min(50 * DEG, Math.asin(Math.min(1, (0.63 * figure.scale) / d.pull?.a || 1)));
  const limit = Math.min(d.hinge.max, open ?? (finish !== 'close' ? (d.w > 1.1 ? 71 : 85) : side === 'pull' ? fetch / DEG : 60) * DEG);
  if (side !== 'pull') return untilClear((i, last) => pushThrough(figure, door, d, { limit, finish, approach, depart, pace, extra: i, bent: last?.bent }));
  // Take the smallest lead-hand retreat clearance bonus at which the leaf is free and wrists stay comfortable, so build 1.0 stays at 0.
  let best = null;
  let lastErr = null;
  for (const clearPad of [0, 0.015, 0.03]) {
    try {
      const results = new Map();
      const plan = untilClear((i, last) => {
        const made = pullThrough(figure, door, d, { limit, finish, approach, depart, pace, extra: i, bent: last?.bent, clearPad });
        results.set(made.plan, made);
        return made;
      });
      const chosen = results.get(plan);
      const bent = chosen?.bent?.some(Number.isFinite);
      if (!bent || planPasses(plan, ['WRIST_BENT'])) return plan;
      if (!best) best = plan;
    } catch (err) {
      lastErr = err;
    }
  }
  if (best) return best;
  throw lastErr;
}

/*
 * Opening plan whose leaf has stopped gaining speed by `steady` radians, so that it can run on for
 * a moment between one hand and the other without seeming to drive itself, and which is no further
 * than `toes` radians open after `clear` seconds, when the feet have left its arc.
 */
function openSteadily(door, part, limit, pace, steady, toes, clear) {
  let op = planOperation(door, { part, action: 'open', to: limit, pace });
  const start = op.plan.start ?? 0;
  for (let i = 0; i < 24 && (positionAt(op, start + op.plan.swing.t[1]) > steady || positionAt(op, start + clear) > toes); i++) {
    op = planOperation(door, { part, action: 'open', to: limit, pace, peakSpeed: op.plan.swing.peakSpeed * 0.95 });
  }
  return op;
}

// How far the shoulder of `side` stands off the far face of a leaf at angle `q`; negative on the near side.
function shoulderPast(figure, d, r, side, q) {
  const w = (side ? 1 : -1) * figure.dims.shoulderX;
  const [a, n] = d.local({ x: r.x + w * Math.cos(r.yaw), z: r.z - w * Math.sin(r.yaw) });
  return a * Math.sin(q) - n * Math.cos(q);
}

/*
 * Pulled open. The hand nearest the latch turns the handle and draws the leaf while the feet take
 * one step back, clear of its arc. It lets go when the arm would have to reach round the edge. The
 * hand nearest the hinges meets the far face as soon as its shoulder has come round, and the body
 * goes straight through on the line the edge has just left.
 */
function pullThrough(figure, door, d, { limit, finish, approach, depart, pace, extra, bent, clearPad = 0 }) {
  const k = figure.scale;
  const { part } = d;
  const h = d.pull;
  const lead = h.lead;
  const trail = 1 - lead;
  const s = createScript(figure, door, 'pull passage');
  const wide = d.w > 1.1;
  // With a horizontal lever the near hand wraps over the bar. Give it
  // space to peel away before the other arm reaches around the leaf.
  // Shorter arms meet the far face nearer its edge and a little later.
  const transfer = !wide && finish !== 'close' && limit >= 75 * DEG && h.place.frame.kind === 'lever';
  const shortReach = clamp((1 - k) / 0.09);
  const fit = (regular, short) => lerp(regular, short, shortReach);
  const more = (wide ? 0.05 : 0.012) * extra * k;
  const vary = (extra % 2 ? 1 : -1) * Math.ceil(extra / 2);
  const s0 = [h.a - 0.02 * k, h.n + 0.5 * k];
  // A leaf that is to be fetched back stands less open, so the way past it keeps to the latch side.
  const s1 = [h.a + (finish === 'close' ? 0.15 : 0.02) * k + more, 0];
  s1[1] = Math.max(0.9 * k - (finish === 'close' ? 0 : Math.max(0, k - 1)), Math.sqrt(Math.max(0, (d.w + 0.3 * k + 0.5 * Math.max(0, d.w - 1)) ** 2 - s1[0] ** 2))) + more;
  if (transfer) {
    s1[0] += 0.02 * shortReach * k;
    s1[1] += fit(0.167, 0.19) * k;
  }
  // The outer elbow swings past the latch jamb. Move long strides back
  // toward the middle of the opening as the shoulders straighten.
  const tall = transfer ? clamp((k - 1) / 0.06) : 0;
  const centre = passLine(d, k, 0.32) - 0.039 * tall;

  if (approach > 0) s.walk([d.way(s0[0] + 0.03, s0[1] + approach), d.way(...s0)], { startYaw: d.heading(0, -1), endYaw: d.heading(0.03, -1), pace: 1.12 * pace });
  else s.stand(0.4, d.stance(...s0, 0.03, -1));

  const reach = reachSeconds(0.56 * k, 0.72);
  const touch = s.clock + reach - (approach > 0 ? 0.5 : 0.2);
  const op = openSteadily(door, part, limit, pace, (finish === 'close' ? 28 : 34) * DEG, Math.atan2(s0[1] - 0.2 * k, h.a + 0.1 * k), (0.46 + 0.02 * extra) / pace);
  let t0 = touch + GRIP_SETTLE;
  let start = t0 + (op.plan.start ?? 0);

  // The weight goes back first, while the handle turns; start early enough to absorb the pre-step weight shift.
  const stepLead = wide ? 0.68 - 0.04 * extra : finish === 'close' || d.w < 0.7 ? 0.44 : 0.35 - clamp(2 * (k - 1), 0, 0.16);
  // A tall walker can wait for the low handle to come closer before
  // stepping back. Otherwise the trunk folds forward to keep the grip.
  const wait = 0.14 * tall;
  s.standUntil(Math.max(s.clock, start - stepLead + wait));
  const stepStart = s.clock;
  const stepEnd = s.steps([d.stance(...s1, -0.12, -1)], Math.max(0.95 / pace, t0 + momentOf(op, Math.min((wide ? 48 : 43) * DEG, 0.94 * limit)) - s.clock), { count: s1[1] - s0[1] > 0.6 * k ? 4 : 2, first: wide ? trail : lead, ramp: 0.45 });
  // The leaf waits a little longer for the feet each time they were in its way.
  if (!wide) { t0 += 0.05 * extra; start = t0 + (op.plan.start ?? 0); }
  const at43 = t0 + momentOf(op, Math.min((wide ? 48 : 43) * DEG, 0.94 * limit));
  if (!wide && stepEnd > at43 + 0.2) {
    const pad = Math.min(0.45, stepEnd - at43 - 0.12);
    if (!(op.plan.start > 0.05)) { t0 += pad; start = t0 + (op.plan.start ?? 0); }
    else if (finish === 'close' && stepEnd - stepStart > 1.5) { t0 += Math.min(0.24, pad); start = t0 + (op.plan.start ?? 0); }
  }
  const at = (deg) => t0 + momentOf(op, Math.min(deg * DEG, 0.94 * limit));
  const opened = s.drive(op, t0);
  const angle = (t) => positionAt(op, t - t0);

  const p = finish === 'close' ? d.push : null;
  need(p || finish !== 'close', `planDoorPassage: ${door.name} has no handle to close it by from the push side`);
  // The palm works in front of the body, so the body waits for the edge to go by.
  const go = Math.max(s.clock, at(p ? 36 : wide ? 62 : 52) + 0.03 * extra);
  s.standUntil(go);
  const grip = gripFor(figure, door, h.index, lead, { turns: preTurn(h, d.item.latch?.release ?? 0) });
  const mitt = !figure.hands[lead].articulated;
  if (transfer) {
    // Seat the bar at the fitted contact. The shorter generic mitt grasp
    // drives the fingers into the slab and draws the shoulder forward.
    if (mitt) grip.shape = { ...grip.shape, grasp: grip.shape.contact };
    // A low lever sits diagonally across the palm of a tall walker.
    grip.grip.follow = fit(0.55, mitt ? 0.72 : 0.74) + 0.09 * tall;
    grip.grip.slant = fit(0.5, mitt ? 0.65 : 0.8) + 0.1 * tall;
  }
  const doorway = [d.way(...s1), ...(finish === 'close' ? [d.way(d.w * Math.cos(limit) + 0.34 * k + more, 0.62 * d.w)] : []), d.way(centre + (finish === 'close' ? clamp((d.w / k - 0.7) * 0.85 + 0.02 * vary, 0.02, 0.18) : 0.09) * k, 0.24 * k), d.way(centre + (finish === 'close' ? clamp((d.w / k - 0.86) * 0.15 + 0.01 * vary, -0.02, 0.03) : 0) * k, (finish === 'close' ? -0.06 : -0.16) * k)];
  let turning = 0;
  if (p) {
    s.walk(doorway, { startYaw: d.heading(-0.12, -1), endYaw: d.heading(-0.12, -1), pace: (0.72 - 0.02 * extra) * pace });
    turning = s.clock;
    // The turn to the door starts in the doorway and brings the shoulder within reach of the handle.
    const end = d.stance(Math.min(p.a - 0.18 * k, d.w - (0.3 + 0.02 * extra) * k), p.n - (0.48 + 0.01 * extra) * k, -0.8 + 0.05 * extra, 0.6);
    s.steps([d.stance(centre + (0.07 - 0.015 * extra) * k, -(0.33 + 0.015 * extra) * k, -0.9, -0.5), end], 2.45 / pace, { count: 4, first: trail, ramp: 0.45 });
  } else s.walk([...doorway, d.way(centre, -Math.max(0.9, depart))], { startYaw: d.heading(-0.12, -1), endYaw: d.heading(0, -1), pace: 1.06 * pace });

  // Past the edge: `out` along the leaf and `near` off its near face, at the angle it has by then.
  const round = (out, near) => (t) => { const q = angle(t); return d.direction(out * Math.cos(q) - near * Math.sin(q), out * Math.sin(q) + near * Math.cos(q)); };
  // Hands change where the shoulders come round the edge, one after the other.
  const past = s.when((r, t) => shoulderPast(figure, d, r, lead, angle(t)) > (wide ? -0.11 : -0.055) * k, at(12), p ? Math.max(at(60), opened - 0.16) : at(60));
  const across = p ? s.when((r) => Math.abs(wrapAngle(r.yaw - d.heading(0, -1))) > (s.clock - turning > 3.2 ? 0.42 : 0.8) + 0.07 * vary, Math.max(opened + 0.1, turning))
    : Math.max(past + 0.04, s.when((r, t) => shoulderPast(figure, d, r, trail, angle(t)) > ((wide ? 0.27 : 0.19) + vary * 0.02) * k, past, opened - 0.2));
  const take = transfer ? across - fit(0.127, 0.07) : across;
  const off = (p ? opened : take) - ALONE + 0.01;
  const release = transfer ? off : Math.max(past, off);
  if (transfer) {
    // Turn from the hips, leading with the shoulder on the handle side.
    const times = [start + fit(-0.2, 0.14), release, release + 0.19, take + 0.54];
    const sign = lead ? -1 : 1;
    s.bend('yaw', sign * fit(0.212, 0.2), times);
    s.bend('hipYaw', sign * 0.116, times);
  }
  s.touch(lead, {
    ...grip, from: touch, to: release, reach, retreat: (transfer ? 0.785 : 0.72) + 0.03 * extra,
    clear: ((wide ? 0.21 : transfer ? 0.145 : 0.13) - 0.009 * extra + clearPad) * k,
    ride: true, leaveAway: round(0.9, 0.7),
    // Lift the whole mitt over the lever before swinging the arm out.
    ...(transfer && { swivel: fit(1.04, 0.78), reachArc: { out: 0.11, ahead: 0, lift: mitt ? 0.065 : 0.042 },
      leaveArc: { out: 0.231, ahead: fit(0.137, 0.15), lift: mitt ? 0.09 : 0.07, liftDecay: mitt ? 8 : 6 } }),
  });
  const events = { touch, turn: t0, start, take, release, go, opened };

  if (p) {
    const hold = gripFor(figure, door, p.index, trail, {});
    const closeAt = take + 0.12;
    const shut = planOperation(door, { part, action: 'close', from: limit, pace: 0.92 * pace });
    const shutAt = s.drive(shut, closeAt);
    s.touch(trail, { ...hold, swivel: 0.1, carry: (t) => lerp(1, 0, minJerk((t - take - 0.6) / 0.6)), from: take, to: shutAt + 0.16, reach: 0.72, retreat: 0.72, clear: 0.05 });
    s.look(closeAt - 0.6, hold.frame, 0.7);
    putWeight(s, figure, shut, closeAt, p.y, -1);
    Object.assign(events, { closing: closeAt, shut: shutAt });
    s.mark(events);
    if (depart > 0) leaveDoor(s, figure, d, -1, depart, pace, shutAt);
    else s.look(shutAt + 0.4, null);
  } else {
    const edge = transfer ? fit(0.073, 0.04) - 0.01 * tall : 0.1;
    const u = Math.min(d.w - edge * k, s1[1] - 0.14 * k);
    const y = transfer ? Math.max(1.19 * k, h.y + 0.135) : 1.12 * k;
    const palm = palmOn(leafFrame(door, part, { u: u / d.scale, y: y / d.scale, side: 'push' }), { tilt: 0.42 });
    const until = Math.max(take + 0.1, Math.min(opened - 0.14, (bent?.[trail] ?? Infinity) - 0.03, s.within(trail, (t) => d.leafPoint(u, -d.thickness, angle(t)), take + 0.1, s.clock, wide ? 0.82 : 0.6, wide ? -0.05 : 0.08)));
    events.hold = transfer ? Math.min(until, take + 0.245) : until;
    const guide = transfer ? {
      swivel: fit(0.13, 0.11), lift: fit(0.206, 0.18),
      reach: fit(0.695, 0.73), retreat: 0.95, clear: fit(0.111, 0.133),
      reachAway: round(0.95, -0.65),
      reachArc: { out: fit(0.16, 0.134), ahead: fit(0.045, 0.01), over: 0.94 },
    } : { swivel: -0.25, carry: 0.4, reach: wide ? 0.98 : 0.86, retreat: 0.8, clear: 0.24, reachAway: round(0.85, -0.9) };
    s.touch(trail, { ...palm, ...guide, from: take, to: events.hold,
      leaveAway: d.direction(0.4, -0.5).map((v, i) => (i === 1 ? -0.5 : 0.6 * v)) });
    s.mark(events);
    if (finish === 'closer') {
      const clearT = Math.max(opened + 0.02, s.when((r) => d.local(r)[1] < -0.3 * k, go));
      events.shut = s.drive(planOperation(door, { part, action: 'closer', from: limit }), clearT);
    }
    s.look(s.clock - 0.9, null);
  }

  // Past a leaf that stands less than square the gap is narrower than the opening.
  narrowPass(s, figure, d, go, -1, p ? d.w * Math.sin(limit) + 0.06 : d.w);
  putWeight(s, figure, op, t0, h.y, -1);
  s.look(0, d.at(h.a, 0, 1.2 * k).toArray());
  s.look(Math.max(0.02, touch - reach - 0.35), grip.frame);
  s.look(start + 0.25, d.at(centre, -2.6, EYE * figure.dims.height * 0.95).toArray());
  const plan = s.plan();
  return attended({ plan, ...clearance(plan, start - 0.1, finish === 'closer' ? s.clock : plan.seconds) }, p ? opened - release : take - release, opened - (events.hold ?? opened));
}

const ALONE = 0.48; // s
// A leaf may run on alone for less than half a second; a plan that leaves it longer is no better than a tight one.
function attended(made, ...gaps) {
  const longest = Math.max(...gaps);
  return longest > ALONE ? { ...made, room: Math.min(made.room, ALONE - longest), why: `the leaf runs on alone for ${longest.toFixed(2)} s` } : made;
}

/*
 * Shoulders and swinging arms take about 0.6 m. Through anything not much wider a person turns the
 * trunk toward the leaf, and the arm on the latch side goes first.
 */
function narrowPass(s, figure, d, from, dir, width = d.w) {
  const k = figure.scale;
  const turn = clamp((0.78 * k - width) / (0.16 * k)) * 0.95;
  if (turn < 0.05) return;
  const n = (t) => dir * d.local(s.rootAt(t))[1];
  const enter = s.when((r, t) => n(t) > -0.45 * k, from);
  const leave = s.when((r, t) => n(t) > 0.42 * k, enter);
  const sign = Math.sign(wrapAngle(d.heading(-1, dir) - d.heading(0, dir)));
  const times = [enter - 0.35, enter + 0.2, leave - 0.05, leave + 0.6];
  s.bend('hipYaw', 0.55 * sign * turn, times);
  s.bend('yaw', 0.45 * sign * turn, times);
}

// Line through the opening: midway between the open leaf with its handle and the latch jamb.
const passLine = (d, k, off = 0.295) => clamp((d.w + 0.05 - (d.push ? d.push.n : -0.05)) / 2, d.w - 0.46 * k, d.w - off * k);

const clearance = (plan, from, to) => { const r = bodyRoom(plan, { from, to }); return { room: r.least, bent: r.bent, why: `${r.what} at ${r.when.toFixed(2)} s` }; };

/*
 * Pushed open. The hand nearest the latch starts the leaf with some body weight behind it, the
 * feet follow the leaf in, and the other palm takes over once the handle has swung out of reach.
 */
function pushThrough(figure, door, d, { limit, finish, approach, depart, pace, extra, bent }) {
  const k = figure.scale;
  const { part } = d;
  const h = d.push;
  const lead = h.lead;
  const trail = 1 - lead;
  const s = createScript(figure, door, 'push passage');
  const centre = passLine(d, k);
  const s0 = [Math.min(h.a - 0.17 * k, d.w - (0.32 + 0.012 * extra) * k), h.n - 0.45 * k];
  if (approach > 0) s.walk([d.way(s0[0] - 0.02, s0[1] - approach), d.way(...s0)], { startYaw: d.heading(0, 1), endYaw: d.heading(0.06, 1), pace: 1.12 * pace });
  else s.stand(0.4, d.stance(...s0, 0.06, 1));

  const reach = reachSeconds(0.55 * k, 0.7);
  const touch = s.clock + reach - (approach > 0 ? 0.52 : 0.2);
  // The handle goes no faster than the body that follows it.
  const brisk = planOperation(door, { part, action: 'open', to: limit, pace });
  const op = planOperation(door, { part, action: 'open', to: limit, pace, peakSpeed: Math.min(brisk.plan.swing.peakSpeed, ((finish === 'close' ? 0.7 : 0.88) * pace) / h.a) });
  const t0 = touch + GRIP_SETTLE;
  const start = t0 + (op.plan.start ?? 0);
  const at = (deg) => t0 + momentOf(op, Math.min(deg * DEG, 0.94 * limit));
  const opened = s.drive(op, t0);

  // Behind the leaf, never past it: the body is still level with its palm when the leaf is nearly there.
  const go = Math.max(s.clock, at(4) + 0.03 * extra);
  s.standUntil(go);
  const u = Math.min(Math.max(d.w - 0.3, d.w * 0.62), 0.95);
  const beyond = finish === 'close' ? d.w + 0.5 * k : Math.max(d.w + 0.5 * k, depart);
  // To shut it again they round the edge of the leaf with room for the thigh.
  const exit = finish === 'close' ? 0.98 * d.w : centre;
  // Distance to where the palm is still just ahead; a walk is 0.21 of its length late in getting there.
  const level = (d.w > 1.1 || finish === 'close' ? h.a : u) * Math.sin(0.92 * limit) - 0.1 * k - s0[1];
  s.walk([d.way(...s0), d.way(centre, -0.02), ...(finish === 'close' ? [d.way(centre + 0.18 * k, 0.34 * d.w), d.way(1.04 * d.w, 0.95 * d.w)] : [d.way(centre, 0.6 * d.w)]), d.way(exit, beyond)], { startYaw: d.heading(0.06, 1), endYaw: d.heading(0, 1), pace: clamp((level + 0.21 * (beyond - s0[1])) / Math.max(0.3, opened - 0.4 - go) * (1 - 0.04 * extra), 0.36, 1.08) * pace });

  const grip = gripFor(figure, door, h.index, lead, { turns: preTurn(h, d.item.latch?.release ?? 0) });
  const lay = (t) => d.leafPoint(u, -d.thickness, positionAt(op, t - t0));
  const take = s.when((r, t) => s.apart(trail, lay(t), r) < 0.6 * k, at(30));
  // One hand sees the leaf all the way if it is to be shut again, or if the other never comes near it.
  const single = finish === 'close' || take > at(60);
  const held = (t) => d.leafPoint(h.a, h.n, positionAt(op, t - t0));
  const release = single ? Math.min(opened - 0.03, s.within(lead, held, at(40), opened, 0.66, 0.02)) : Math.max(at(46), take + 0.12);
  // A handle close to the jamb is worked with the elbow tucked in.
  const tight = d.w - h.a < 0.09;
  s.touch(lead, { ...grip, swivel: tight ? 0.2 : -0.3, carry: tight ? 0.2 : 0.5, from: touch, to: release, reach, retreat: 0.85, clear: 0.05 });
  const palm = palmOn(leafFrame(door, part, { u: u / d.scale, y: (1.2 * k) / d.scale, side: 'push' }), { tilt: 0.45 });
  const until = Math.min(opened + 0.05, (bent?.[trail] ?? Infinity) - 0.03, s.within(trail, lay, take, s.clock, 0.66, 0.08));
  const letDown = d.direction(0.9, 0.3).map((v, i) => (i === 1 ? -0.45 : 0.85 * v));
  if (!single) s.touch(trail, { ...palm, swivel: 0, carry: 0, from: take, to: until, reach: 0.75, retreat: 0.96 + 0.04 * extra, clear: 0.13, reachAway: d.direction(0.2, -1), leaveAway: letDown });

  narrowPass(s, figure, d, go, 1);
  putWeight(s, figure, op, t0, h.y, 1);
  s.look(0, d.at(h.a, 0, 1.2 * k).toArray());
  s.look(Math.max(0.02, touch - reach - 0.35), grip.frame);
  s.look(start + 0.05, d.at(centre, 2.8, EYE * figure.dims.height * 0.95).toArray());
  s.mark({ touch, turn: t0, start, take, release, go, opened, hold: single ? release : until });
  if (finish === 'closer') {
    const clearT = Math.max(opened + 0.02, s.when((r) => d.local(r)[1] > d.w + 0.3 * k, go));
    s.mark({ shut: s.drive(planOperation(door, { part, action: 'closer', from: limit }), clearT) });
  }
  if (finish === 'close') closeFromPull(s, figure, door, d, { from: limit, after: opened, pace, depart, extra });
  else s.look(s.clock - 0.9, null);
  const plan = s.plan();
  return attended({ plan, ...clearance(plan, start - 0.1, finish === 'closer' ? s.clock : plan.seconds) }, opened - (single ? release : until));
}

// Turns from a shut door and walks off; `dir` is the way along `n`.
function leaveDoor(s, figure, d, dir, depart, pace, from) {
  s.standUntil(from + 0.16);
  const [a, n] = d.local(s.at);
  const end = d.stance(a - 0.03 * figure.scale, n + dir * 0.12 * figure.scale, 0, dir);
  const angle = Math.abs(wrapAngle(end.yaw - s.at.yaw));
  const seconds = Math.max(1.0, planTurnDuration(angle) * 1.05) / pace;
  s.look(from + 0.12, d.at(a, n + dir * 3, EYE * figure.dims.height * 0.96).toArray());
  s.steps([end], seconds, { count: Math.max(2, Math.ceil(angle / 0.95)), ramp: 0.45 });
  if (depart > 0.4) s.walk([[end.x, end.z], d.way(a - 0.03 * figure.scale, n + dir * (0.12 * figure.scale + depart))], { startYaw: end.yaw, endYaw: end.yaw, pace: 1.12 * pace });
  s.look(s.clock - 0.8, null);
}

/*
 * From the side the leaf opens to, a door is pushed shut: the hand nearest the hinges lays its palm
 * on the near face by the edge, one step goes in with the leaf, and the arm finishes the job.
 */
function closeFromPull(s, figure, door, d, { from, after, pace, depart, extra = 0 }) {
  const k = figure.scale;
  const hand = d.pull ? d.pull.trail : d.item.handing === 'left' ? 1 : 0;
  const u = Math.max(d.w - 0.16, 0.78 * d.w);
  const spot = d.local(d.leafPoint(u, 0, from));
  // The shoulder has to be in front of the near face, or the arm would go through the edge.
  const P = [spot[0] + 0.27 * k, Math.max(d.w + (0.3 + 0.03 * extra) * k, spot[1] + 0.52 * k)];
  const short = (0.12 + 0.015 * extra) * k - ((P[1]) * Math.cos(from) - (P[0] - 0.17 * k) * Math.sin(from));
  if (short > 0) P[1] += short / Math.max(0.3, Math.cos(from));
  const stand = d.stance(...P, -0.58, -0.82);
  const angle = Math.abs(wrapAngle(stand.yaw - s.at.yaw));
  const gone = Math.hypot(stand.x - s.at.x, stand.z - s.at.z);
  if (angle > 0.2 || gone > 0.05) s.steps([stand], Math.max(0.9, planTurnDuration(angle) * 1.1, gone / 0.5) / pace, { count: 3, ramp: 0.45 });
  const reach = 0.72;
  const touch = Math.max(after + 0.45, s.clock - 0.06);
  const shutSpec = { part: d.part, action: 'close', from, pace: 0.95 * pace };
  let shut = planOperation(door, shutSpec);
  const at = touch + 0.08;
  const palm = palmOn(leafFrame(door, d.part, { u: u / d.scale, y: (1.3 * k) / d.scale, side: 'pull' }), { tilt: 0.45 });
  s.standUntil(at + 0.04 + 0.05 * extra);
  const stepEnd = s.steps([d.stance(Math.max(u - 0.08 * k, 0.5 * d.w), 0.61 * k, -0.14, -0.99)], Math.max(1.15, shut.plan.duration + 0.11), { count: 2, first: 1 - hand, ramp: 0.45, wide: 0.03 });
  shut = fitOperation(door, shutSpec, shut, stepEnd - at - 0.05);
  const done = s.drive(shut, at);
  s.touch(hand, { ...palm, from: touch, to: done + 0.1, reach, retreat: 0.75, clear: 0.07 });
  s.look(Math.max(0.02, touch - reach - 0.45), palm.frame);
  putWeight(s, figure, shut, at, 1.12 * k, 1);
  s.mark({ closing: at, shut: done });
  if (depart > 0) leaveDoor(s, figure, d, 1, depart, pace, done);
}

// From the other side it is drawn shut by its handle while the feet back off with it.
function closeFromPush(s, figure, door, d, { from, pace, depart, approach, extra = 0 }) {
  const k = figure.scale;
  const h = d.push;
  need(h, `${door.name} has no handle on its push side`);
  const hand = h.lead;
  const spot = d.local(d.leafPoint(h.a, h.n, from));
  const centre = passLine(d, k);
  const P = [centre, Math.max(spot[1] - 0.58 * k, -0.3 * k)];
  if (approach > 0) s.walk([d.way(P[0], P[1] - approach), d.way(...P)], { startYaw: d.heading(0, 1), endYaw: d.heading(-0.1, 1), pace: 1.08 * pace });
  else s.stand(0.4, d.stance(...P, -0.1, 1));
  const reach = 0.78;
  const touch = s.clock + reach - (approach > 0 ? 0.42 : 0.2);
  const shutSpec = { part: d.part, action: 'close', from, pace: 0.9 * pace };
  let shut = planOperation(door, shutSpec);
  const at = touch + GRIP_SETTLE;
  const grip = gripFor(figure, door, h.index, hand, {});
  s.standUntil(at - 0.05);
  const stepEnd = s.steps([d.stance(clamp(h.a - 0.12 * k, centre, d.w), h.n - (0.47 + 0.02 * extra) * k, 0.04, 1)], Math.max(1.05, 0.78 * shut.plan.duration), { count: 3, first: 1 - hand, ramp: 0.45 });
  shut = fitOperation(door, shutSpec, shut, stepEnd - at - 0.05);
  const done = s.drive(shut, at);
  s.touch(hand, { ...grip, from: touch, to: done + 0.14, reach, retreat: 0.75, clear: 0.05 });
  s.look(0, d.leafPoint(h.a, h.n, from).setY(h.y).toArray());
  putWeight(s, figure, shut, at, h.y, -1);
  s.mark({ touch, closing: at, shut: done });
  if (depart > 0) leaveDoor(s, figure, d, -1, depart, pace, done);
}

/**
 * Closes a door that stands open at `from` radians; `side` is where the figure stands. From the
 * push side the leaf must be within reach of the doorway, so it starts at 55 degrees by default.
 */
export function planDoorClose(figure, door, { part = 0, side = 'pull', from = null, approach = 1.1, depart = 0, pace = 1 } = {}) {
  const d = hingedPart(figure, door, part);
  need(side === 'pull' || side === 'push', `planDoorClose: side must be 'pull' or 'push' (got ${side})`);
  const angle = Math.min(from ?? (side === 'pull' ? 60 : 55) * DEG, d.hinge.max);
  return untilClear((extra) => {
    const s = createScript(figure, door, 'close door');
    if (side === 'push') closeFromPush(s, figure, door, d, { from: angle, pace, depart, approach, extra });
    else {
      const k = figure.scale;
      const P = [d.w * Math.cos(angle) + 0.24 * k, d.w + (0.46 + 0.03 * extra) * k];
      if (approach > 0) s.walk([d.way(P[0] + 0.05, P[1] + approach), d.way(...P)], { startYaw: d.heading(0, -1), endYaw: d.heading(-0.35, -1), pace: 1.08 * pace });
      else s.stand(0.4, d.stance(...P, -0.35, -1));
      s.look(0, d.leafPoint(0.8 * d.w, 0, angle).setY(1.1 * k).toArray());
      closeFromPull(s, figure, door, d, { from: angle, after: s.clock - 0.5, pace, depart, extra });
    }
    if (!depart) s.look(s.spec.events.shut + 0.35, null);
    const plan = s.plan();
    return { plan, ...clearance(plan, 0, plan.seconds) };
  });
}

// ── Partial open (peek), hold for another person, knock ──────────────────────

/**
 * Opens a hinged door a hand's breadth (`open`, default 24 deg), leans forward to look inside,
 * waits `dwell` seconds, and closes it again.
 */
export function planDoorPeek(figure, door, { part = 0, side = 'pull', open = 24 * DEG, dwell = 1.1, approach = 1.0, depart = 0, pace = 0.9 } = {}) {
  const d = hingedPart(figure, door, part);
  need(side === 'pull' || side === 'push', `planDoorPeek: side must be 'pull' or 'push' (got ${side})`);
  const h = d[side];
  need(h, `planDoorPeek: ${door.name} has no handle on its ${side} side`);
  const limit = clamp(open, 14 * DEG, Math.min(42 * DEG, d.hinge.max));
  const pull = side === 'pull';
  const dir = pull ? 1 : -1;

  return untilClear((extra) => {
    const k = figure.scale;
    const lead = h.lead;
    const s = createScript(figure, door, 'door peek');
    const s0 = [h.a + (pull ? 0.12 + 0.025 * extra : -0.1) * k, h.n + dir * (0.48 + (pull ? 0.04 * extra : 0)) * k];
    if (approach > 0) s.walk([d.way(s0[0], s0[1] + dir * approach), d.way(...s0)], { startYaw: d.heading(0, -dir), endYaw: d.heading(pull ? -0.15 : 0.1, -dir), pace: 1.0 * pace });
    else s.stand(0.5, d.stance(...s0, pull ? -0.15 : 0.1, -dir));

    const reach = reachSeconds(0.54 * k, 0.7);
    const touch = s.clock + reach - (approach > 0 ? 0.45 : 0.2);
    const openOp = planOperation(door, { part, action: 'open', to: limit, pace });
    const t0 = touch + GRIP_SETTLE;
    const start = t0 + (openOp.plan.start ?? 0);
    const opened = s.drive(openOp, t0);

    if (pull) {
      s.standUntil(Math.max(s.clock, start - 0.04));
      const back = [d.w + (0.06 + 0.03 * extra) * k, h.n + (0.58 + 0.03 * extra) * k];
      s.steps([d.stance(...back, -0.45, -0.9)], Math.max(0.85, opened - start), { count: 2, first: lead });
    }
    const closeAt = Math.max(s.clock, opened) + dwell;
    const closeOp = planOperation(door, { part, action: 'close', from: limit, pace: 0.9 * pace });
    const shut = s.drive(closeOp, closeAt);

    s.standUntil(shut + 0.25);
    const grip = gripFor(figure, door, h.index, lead, { turns: preTurn(h, d.item.latch?.release ?? 0) });
    s.touch(lead, { ...grip, from: touch, to: shut + 0.14, reach, retreat: 0.7, clear: 0.06 });

    s.bend('pitch', 0.1, [opened - 0.25, opened + 0.15, closeAt - 0.15, closeAt + 0.35]);
    s.bend('ahead', 0.04, [opened - 0.25, opened + 0.15, closeAt - 0.15, closeAt + 0.35]);
    s.look(0, d.at(h.a, 0, 1.25 * k).toArray());
    s.look(touch - reach - 0.3, grip.frame);
    s.look(opened - 0.1, d.at(d.w * 0.55, -dir * 2.2, EYE * figure.dims.height * 0.94).toArray());
    s.look(closeAt + 0.1, grip.frame);
    s.look(shut + 0.4, null);
    if (depart > 0) leaveDoor(s, figure, d, dir, depart, pace, shut);

    s.mark({ touch, turn: t0, start, opened, closing: closeAt, shut });
    const plan = s.plan();
    return { plan, ...clearance(plan, 0, plan.seconds) };
  });
}

/**
 * Opens a hinged door for another person and holds it open while standing clear of the doorway
 * centre, turning gaze toward the passage, then releases (`leave`), lets a closer finish (`closer`),
 * or closes the door (`close`).
 */
export function planDoorHold(figure, door, { part = 0, side = 'pull', open = null, holdSeconds = 2.4, after = 'leave', approach = 1.1, pace = 1 } = {}) {
  const d = hingedPart(figure, door, part);
  need(side === 'pull' || side === 'push', `planDoorHold: side must be 'pull' or 'push' (got ${side})`);
  need(['leave', 'close', 'closer'].includes(after), `planDoorHold: unknown ending '${after}'`);
  need(after !== 'closer' || d.hinge.closer, `planDoorHold: ${door.name} has no closer`);
  const h = d[side];
  need(h, `planDoorHold: ${door.name} has no handle on its ${side} side`);
  const pull = side === 'pull';
  const limit = Math.min(d.hinge.max, open ?? (pull ? 66 : after === 'close' ? 60 : 82) * DEG);

  return untilClear((extra) => {
    const k = figure.scale;
    const lead = h.lead;
    const s = createScript(figure, door, 'door hold');
    const dir = pull ? 1 : -1;
    const s0 = pull
      ? [h.a - 0.2 * k, h.n + 0.62 * k]
      : [h.a - 0.14 * k, h.n - 0.46 * k];
    if (approach > 0) s.walk([d.way(s0[0], s0[1] + dir * approach), d.way(...s0)], { startYaw: d.heading(0, -dir), endYaw: d.heading(pull ? -0.22 : 0.1, -dir), pace: 1.02 * pace });
    else s.stand(0.5, d.stance(...s0, pull ? -0.22 : 0.1, -dir));

    const reach = reachSeconds(0.56 * k, 0.72);
    const touch = s.clock + reach - (approach > 0 ? 0.46 : 0.2);
    const openSpec = { part, action: 'open', to: limit, pace };
    let openOp = planOperation(door, openSpec);
    const t0 = touch + GRIP_SETTLE;
    const start = t0 + (openOp.plan.start ?? 0);
    let opened;

    const grip = gripFor(figure, door, h.index, lead, { turns: preTurn(h, d.item.latch?.release ?? 0) });

    if (pull) {
      // Pull open while stepping back onto the pull side of the open leaf in larger steps.
      s.standUntil(Math.max(s.clock, start - 0.18));
      const holdPt = d.leafPoint(h.a, h.n, limit);
      const [ha, hn] = d.local(holdPt);
      const nx = -Math.sin(limit);
      const nz = Math.cos(limit);
      const off = (0.5 + 0.02 * extra) * k;
      const aside = [ha + nx * off - nz * 0.02 * k, hn + nz * off + nx * 0.02 * k];
      const holdSt = d.stance(...aside, Math.sin(limit), -Math.cos(limit));
      const swingSpan = openOp.plan.duration - (openOp.plan.start ?? 0);
      const stepEnd = s.steps([holdSt], Math.max(1.75, swingSpan + 0.12), { count: 2, first: lead, ramp: 0.45 });
      openOp = fitOperation(door, openSpec, openOp, stepEnd - start - 0.02);
      opened = s.drive(openOp, t0);
      const releaseAt = Math.max(s.clock, opened) + holdSeconds;
      s.standUntil(releaseAt);
      if (after === 'close') {
        const closeOp = planOperation(door, { part, action: 'close', from: limit, pace: 0.9 * pace });
        const shut = s.drive(closeOp, releaseAt);
        s.steps([d.stance(h.a - 0.04 * k, h.n + 0.52 * k, -0.1, -1)], Math.max(1.25, shut - releaseAt + 0.05), { count: 2, first: 1 - lead, ramp: 0.45 });
        s.touch(lead, { ...grip, from: touch, to: shut + 0.12, reach, retreat: 0.72, clear: 0.07 });
        s.mark({ closing: releaseAt, shut });
      } else {
        const pullAway = d.at(nx, nz, 0).sub(d.at(0, 0, 0)).normalize().toArray();
        s.touch(lead, { ...grip, from: touch, to: releaseAt, reach, retreat: 0.72, clear: 0.08, leaveAway: pullAway });
        if (after === 'closer') {
          const closeOp = planOperation(door, { part, action: 'closer', from: limit });
          s.drive(closeOp, releaseAt + 0.08);
        }
      }
      s.mark({ release: releaseAt });
    } else {
      // Push open, walk in behind the leaf until one pair of steps brings the body beside it, and hold it.
      const holdU = Math.max(d.w - 0.16, d.w * 0.78);
      const palm = palmOn(leafFrame(door, part, { u: holdU / d.scale, y: (1.14 * k) / d.scale, side: 'push' }), { tilt: 0.42 });
      const holdSpot = d.leafPoint(holdU, -d.thickness, limit);
      const [ha, hn] = d.local(holdSpot);
      const pnx = Math.sin(limit);
      const pnz = -Math.cos(limit);
      const line = passLine(d, k);
      const through = (aside) => [d.way(...s0), d.way(line, -0.24 * k), d.way(line + 0.04 * k, Math.max(0.16 * k, d.local(aside)[1] - 0.3 * k))];
      const aside = d.stance(ha + pnx * (0.45 + 0.025 * extra) * k, Math.max(0.06 * k, hn + pnz * (0.45 + 0.025 * extra) * k), -pnx, -pnz);
      const swingSpan = openOp.plan.duration - (openOp.plan.start ?? 0);
      const snap = { clock: s.clock, at: s.at, feet: s.feet, len: s.spec.body.length };
      const stepStart0 = Math.max(s.clock, t0 + momentOf(openOp, 6 * DEG) + 0.04 * extra);
      s.standUntil(stepStart0);
      let midEnd;
      const follow = () => {
        midEnd = s.walk(through(aside), { startYaw: s.at.yaw, endYaw: d.heading(-0.4, 1), pace: 0.95 * pace });
        return s.steps([aside], 1.2, { ramp: 0.45 });
      };
      let stepEnd = follow();
      if (stepEnd - start > swingSpan + 0.35) {
        openOp = fitOperation(door, openSpec, openOp, (stepEnd - stepStart0) * 0.88);
        s.clock = snap.clock; s.at = snap.at; s.feet = snap.feet; s.spec.body.length = snap.len;
        s.standUntil(Math.max(s.clock, t0 + momentOf(openOp, 6 * DEG) + 0.04 * extra));
        stepEnd = follow();
      }
      opened = s.drive(openOp, t0);
      const at42 = Math.min(t0 + momentOf(openOp, Math.min(42 * DEG, limit)), midEnd + 0.15);
      const releaseAt = Math.max(s.clock, opened) + holdSeconds;
      s.standUntil(releaseAt);
      const handHold = 1 - lead;
      const takePalm = Math.min(at42 - 0.06, opened - 0.34);
      const pushAway = d.at(0.4, -0.9, 0).sub(d.at(0, 0, 0)).normalize().toArray();
      s.touch(lead, { ...grip, from: touch, to: Math.min(at42, opened - 0.24), reach, retreat: 1.02 + 0.05 * extra, clear: 0.08, leaveAway: pushAway });
      s.touch(handHold, { ...palm, from: takePalm, to: releaseAt, reach: 0.98, retreat: 0.72, clear: 0.08 });
      if (after !== 'leave') {
        // Whoever holds it from here stands in its way, and gets out of that before it shuts.
        s.steps([d.stance(d.w + (0.36 + 0.02 * extra) * k, Math.max(hn, 0.6 * d.w), -1, 0)], (1.5 + 0.1 * extra) / pace, { count: 2, ramp: 0.45 });
        if (after === 'closer') s.drive(planOperation(door, { part, action: 'closer', from: limit }), releaseAt + 0.08);
        else closeFromPull(s, figure, door, d, { from: limit, after: releaseAt, pace, depart: 0, extra });
      }
      s.mark({ release: releaseAt });
    }

    putWeight(s, figure, openOp, t0, h.y, pull ? -1 : 1);
    s.look(0, d.at(h.a, 0, 1.25 * k).toArray());
    s.look(touch - reach - 0.3, grip.frame);
    s.look(opened, d.at(d.w * 0.45, dir * 1.6, EYE * figure.dims.height * 0.96).toArray());
    s.look(s.spec.events.release + 0.4, null);
    s.mark({ touch, turn: t0, start, opened });
    const plan = s.plan();
    return { plan, ...clearance(plan, 0, plan.seconds) };
  });
}

/**
 * Approaches a closed door, delivers `knocks` (default 3) crisp knuckle knocks on the upper panel
 * with a fist, lowers the hand, steps slightly back and waits attentively.
 */
export function planDoorKnock(figure, door, { part = 0, side = 'pull', hand = 'right', knocks = 3, wait = 1.4, approach = 1.0, pace = 1 } = {}) {
  const d = hingedPart(figure, door, part);
  need(side === 'pull' || side === 'push', `planDoorKnock: side must be 'pull' or 'push' (got ${side})`);
  need(Number.isInteger(knocks) && knocks >= 1 && knocks <= 6, `planDoorKnock: knocks must be 1..6 (got ${knocks})`);
  const k = figure.scale;
  const sideIdx = sideOf(hand);
  const pull = side === 'pull';
  const dir = pull ? 1 : -1;
  const s = createScript(figure, door, 'door knock');

  const panelA = clamp(d.w * 0.56, 0.28, d.w - 0.16);
  const lateral = (sideIdx ? -1 : 1) * 0.11 * k;
  const s0 = [panelA + dir * lateral, dir * (0.48 * k + (pull ? 0.02 : d.thickness + 0.02))];
  if (approach > 0) s.walk([d.way(s0[0], s0[1] + dir * approach), d.way(...s0)], { startYaw: d.heading(0, -dir), endYaw: d.heading(0, -dir), pace: 1.02 * pace });
  else s.stand(0.45, d.stance(...s0, 0, -dir));

  const reach = reachSeconds(0.55 * k, 0.68);
  const firstKnock = s.clock + reach - (approach > 0 ? 0.42 : 0.16);
  const beat = 0.34 / pace;
  const knockSpan = knocks * beat;
  const endKnocks = firstKnock + knockSpan;

  // Knuckles meet the door face while the forearm angles away cleanly so the sleeve stays clear of the leaf.
  const faceZ = pull ? 0.024 : -d.thickness - 0.024;
  const knockY = clamp(1.36 * k, 0.95, (d.item.joint?.height ?? 1.95) * d.scale - 0.25);
  const normal = d.at(0, dir, 0).sub(d.at(0, 0, 0)).normalize();
  const basePt = d.at(panelA, faceZ, knockY);
  const knockAt = (t) => {
    const u = (t - firstKnock) / beat;
    if (u < 0 || u > knocks) return [basePt.x + normal.x * 0.042, basePt.y, basePt.z + normal.z * 0.042];
    const phase = u - Math.floor(u);
    const back = 0.042 * (0.5 + 0.5 * Math.cos(2 * pi * clamp((phase - 0.02) / 0.96)));
    return [basePt.x + normal.x * back, basePt.y, basePt.z + normal.z * back];
  };
  const knockFrame = fixedFrame(knockAt, normal.toArray(), [0, 1, 0]);
  s.touch(sideIdx, {
    frame: knockFrame,
    shape: CONTACT_SHAPES.knock,
    grip: { kind: 'finger', rise: 0.2, follow: 0.35 },
    from: firstKnock - 0.04,
    to: endKnocks + 0.04,
    reach,
    retreat: 0.68,
    clear: 0.06,
  });

  s.bend('pitch', 0.045, [firstKnock - 0.25, firstKnock + 0.1, endKnocks, endKnocks + 0.4]);
  s.standUntil(endKnocks + 0.22);
  const waitSpot = d.stance(s0[0], s0[1] + dir * 0.16 * k, 0, -dir);
  s.steps([waitSpot], 0.9 / pace, { count: 2, first: 1 - sideIdx });
  s.stand(Math.max(0.4, wait));

  s.look(0, [basePt.x, basePt.y + 0.1 * k, basePt.z]);
  s.look(endKnocks + 0.2, d.at(d.w * 0.5, 0, EYE * figure.dims.height * 0.94).toArray());
  s.mark({ firstKnock, endKnocks, waitEnd: s.clock });
  return s.plan();
}

// ── Double doors (including heavy bronze doors with body weight) ─────────────

/**
 * Opens both leaves of a double door (`salon_pair`, `star_pair`, `swahili_pair`, `bronze_pair`)
 * together with both hands and walks through the centre. Heavy cast bronze doors automatically
 * use their longer real inertia-governed swing duration and full-body weight lean.
 */
export function planDoubleDoors(figure, door, { side = 'pull', after = 'leave', approach = 1.5, depart = 1.4, open = null, pace = 1 } = {}) {
  const opInfo = operationOf(door);
  need(opInfo?.parts.length >= 2 && opInfo.parts[0].frame === 'hinge' && opInfo.parts[1].frame === 'hinge', `planDoubleDoors: ${door.name} is not a hinged double door`);
  need(side === 'pull' || side === 'push', `planDoubleDoors: side must be 'pull' or 'push' (got ${side})`);
  need(['leave', 'close'].includes(after), `planDoubleDoors: after must be 'leave' or 'close' (got ${after})`);

  const d0 = hingedPart(figure, door, 0);
  const d1 = hingedPart(figure, door, 1);
  const h0 = d0[side];
  const h1 = d1[side];
  need(h0 && h1, `planDoubleDoors: ${door.name} needs handles on its ${side} side for both leaves`);
  const pull = side === 'pull';
  const maxOpen = Math.min(d0.hinge.max, d1.hinge.max);
  const wideLeaf = Math.max(d0.w, d1.w) > 0.75;
  const limit = Math.min(maxOpen, open ?? (pull ? (wideLeaf ? 54 : 62) : 74) * DEG);

  const f = stageFrameOf(figure, door);
  const pullZ = Math.sign(d0.hinge.z[2]) || 1;
  const sideZ = pull ? pullZ : -pullZ;
  const atObj = (x, z, y = 0) => f.point([x, y, z]);
  const wayObj = (x, z) => { const p = atObj(x, z); return [p.x, p.z]; };
  const headObj = (dx, dz) => { const v = f.direction([dx, 0, dz]); return headingOf(v.x, v.z); };
  const stanceObj = (x, z, dx, dz) => { const p = atObj(x, z); return stance(p.x, p.z, headObj(dx, dz)); };

  const faceDir = f.direction([0, 0, -sideZ]);
  const leftDir = V().crossVectors(V(0, 1, 0), faceDir).normalize();
  const p0Left = h0.place.point.clone().sub(h1.place.point).dot(leftDir) > 0;
  const hand0 = p0Left ? 1 : 0;
  const hand1 = 1 - hand0;

  const hz0 = (h0.n * pullZ) / f.scale;
  const hingeZ = Math.abs(d0.hinge.origin[2]) / f.scale;
  const leafW = Math.max(d0.w, d1.w) / f.scale;
  const k = figure.scale;

  return untilClear((extra, last) => {
    const s = createScript(figure, door, 'double doors');
    const letGo = (hand, t) => Math.min(t, (last?.bent?.[hand] ?? Infinity) - 0.03);
    const standZ = sideZ * (hingeZ + Math.abs(hz0) + 0.48 * k + (pull ? 0.03 * extra : 0));
    if (approach > 0) s.walk([wayObj(0, standZ + sideZ * approach), wayObj(0, standZ)], { startYaw: headObj(0, -sideZ), endYaw: headObj(0, -sideZ), pace: 1.02 * pace });
    else s.stand(0.55, stanceObj(0, standZ, 0, -sideZ));

    const reach = reachSeconds(0.58 * k, 0.74);
    const touch = s.clock + reach - (approach > 0 ? 0.48 : 0.2);

    const op0 = planOperation(door, { part: 0, action: 'open', to: limit, pace });
    const latchLead = op0.plan.start ?? 0;
    const op1 = planOperation(door, { part: 1, action: 'open', to: limit, pace });
    const t0 = touch + GRIP_SETTLE;
    const t1 = t0 + Math.max(0, latchLead - (op1.plan.start ?? 0));
    const start = t0 + latchLead;
    s.drive(op0, t0);
    s.drive(op1, t1);
    const opened = Math.max(t0 + op0.plan.duration, t1 + op1.plan.duration);

    // Body-weight lean proportional to combined leaf force (clearly visible on heavy cast bronze doors!).
    const combinedForce = peakForce(op0) + peakForce(op1);
    const a = leanFor(figure, combinedForce, h0.y);
    const swing = op0.plan.swing || op0.plan;
    const rise = swing.t[1] ?? 0.5;
    const leanTimes = [start - 0.35, start + 0.35 * rise, start + Math.max(0.3, 0.85 * rise), start + rise + 0.7];
    s.bend('pitch', (pull ? -0.68 : 0.72) * a, leanTimes);
    s.bend('ahead', (pull ? -0.32 : 0.34) * a, leanTimes);
    if (a > 0.08) s.bend('sink', 0.3 * a, leanTimes);

    const g0 = gripFor(figure, door, h0.index, hand0, { turns: preTurn(h0, d0.item.latch?.release ?? 0) * 0.6 });
    const g1 = gripFor(figure, door, h1.index, hand1, { turns: preTurn(h1, d1.item.latch?.release ?? 0) * 0.6 });

    if (pull) {
      // Step straight back outside both leaves' swept arcs (hinges are at x = +-leafW, z = hingeZ, body at x = 0).
      s.standUntil(Math.max(s.clock, start - 0.1));
      const clearR = leafW + (0.46 + 0.04 * extra) * k;
      const backZ = sideZ * (hingeZ + Math.max(0.72 * k, Math.sqrt(Math.max(0.01, clearR * clearR - leafW * leafW))));
      const backDist = Math.abs(backZ - standZ);
      const backDur = Math.max(1.25, opened - start + 0.1) / Math.sqrt(pace);
      s.steps([stanceObj(0, backZ, 0, -sideZ)], backDur, { count: Math.max(3, Math.ceil(backDist / (0.28 * k))) });
      const go = Math.max(s.clock, opened + (wideLeaf ? 0.42 : 0.08));
      s.standUntil(go);
      s.walk([wayObj(0, backZ), wayObj(0, 0), wayObj(0, -sideZ * Math.max(1.0, depart))], { startYaw: headObj(0, -sideZ), endYaw: headObj(0, -sideZ), pace: 1.02 * pace });
      const awayVec = f.direction([0, 0.08, sideZ]).toArray();
      s.touch(hand0, { ...g0, from: touch, to: letGo(hand0, opened + 0.04), reach, retreat: 0.75, clear: 0.07, leaveAway: awayVec });
      s.touch(hand1, { ...g1, from: touch + 0.04, to: letGo(hand1, opened + 0.04), reach, retreat: 0.75, clear: 0.07, leaveAway: awayVec });
    } else {
      // Push both leaves open with body weight, keeping hands on the handles until the leaves finish opening.
      const go = Math.max(s.clock, start + 0.04) + 0.08 * extra;
      s.standUntil(go);
      const swingSpan = Math.max(1.5, opened - start);
      const beyond = Math.max(leafW + 0.55 * k, depart);
      s.walk(
        [wayObj(0, standZ), wayObj(0, 0), wayObj(0, -sideZ * leafW * 0.65), wayObj(0, -sideZ * beyond)],
        { startYaw: headObj(0, -sideZ), endYaw: headObj(0, -sideZ), pace: clamp((leafW + 0.9) / swingSpan, 0.55, 1.02 * pace) },
      );
      s.touch(hand0, { ...g0, from: touch, to: letGo(hand0, opened + 0.04), reach, retreat: 1.44, clear: 0.07 });
      s.touch(hand1, { ...g1, from: touch + 0.04, to: letGo(hand1, opened + 0.04), reach, retreat: 1.44, clear: 0.07 });
    }

    s.look(0, atObj(0, 0, 1.25 * k).toArray());
    s.look(touch - reach - 0.3, g0.frame);
    s.look(start + 0.15, atObj(0, -sideZ * 2.8, EYE * figure.dims.height * 0.95).toArray());
    s.look(s.clock - 0.8, null);
    s.mark({ touch, turn: t0, start, opened });
    const plan = s.plan();
    return { plan, ...clearance(plan, start - 0.1, plan.seconds) };
  });
}

// ── Sliding doors (shoji and barn slider) ────────────────────────────────────

// Fingers in a flush pull lie along the forearm, thumb up, so the hand stands on edge beside the jamb.
const FLUSH = Object.freeze({ rise: 0.16, follow: 0.9, roll: 1.2 });

/**
 * Slides a shoji screen or barn door open, steps through the opening, and optionally slides it
 * shut behind (`after: 'close'`). It works from either side; `side` is the one the figure starts on.
 *
 * Places along the opening are `u` metres the way the leaf goes. A flush pull that lies in the
 * opening beside a jamb is taken slantwise from the open side, with the body a pace over from it.
 */
export function planSlidingPassage(figure, door, { part = 0, side = 'front', after = 'leave', approach = 1.3, depart = 1.3, open = null, pace = 1 } = {}) {
  const opInfo = operationOf(door);
  const item = opInfo?.parts[part];
  need(item && item.frame === 'slider', `planSlidingPassage: ${door.name} part ${part} is not a sliding leaf`);
  need(side === 'front' || side === 'back', `planSlidingPassage: side must be 'front' or 'back' (got ${side})`);
  need(['leave', 'close'].includes(after), `planSlidingPassage: after must be 'leave' or 'close' (got ${after})`);

  const slider = anchorsOf(door).slider[item.index];
  const f = stageFrameOf(figure, door);
  const k = figure.scale;
  const faceZ = side === 'front' ? 1 : -1;
  const matchHandle = (wantFace) => item.handles.find((h) => Math.sign(h.palm[2] || h.toward[2] * -1) === wantFace) || item.handles[0];
  const nearH = matchHandle(faceZ);
  const farH = matchHandle(-faceZ);
  need(nearH, `planSlidingPassage: ${door.name} has no handle on its ${side} side`);
  const travel = Math.min(slider.max, open ?? slider.max);
  const alongX = Math.sign(item.joint.along[0]) || 1;
  const wallHalf = (door.userData.info.fit?.depth ?? door.userData.info.wallDepth ?? 0.14) / 2;

  // Jambs, and whether a pull is seen between them from `face` or lies behind one.
  const jambs = (door.userData.nx?.furniture?.solids || []).filter((b) => /^jamb/.test(b.name));
  const deep = (h, face) => jambs.some((b) => face * h.at[2] < Math.max(face * b.min[2], face * b.max[2]) - 0.05);
  const hidden = (h, face, slid) => { const x = h.at[0] + alongX * slid; return deep(h, face) && jambs.some((b) => x > b.min[0] - 0.01 && x < b.max[0] + 0.01); };
  need(!hidden(nearH, faceZ, 0), `planSlidingPassage: the ${side} pull of ${door.name} is behind its jamb while the leaf is shut`);
  need(!hidden(nearH, faceZ, travel), `planSlidingPassage: the ${side} pull of ${door.name} goes behind its jamb when the leaf is slid ${travel.toFixed(2)} m`);
  need(after !== 'close' || !(hidden(farH, -faceZ, 0) || hidden(farH, -faceZ, travel)), `planSlidingPassage: ${door.name} cannot be shut from the far side, its pull goes behind the jamb`);

  const at = (u, z, y = 0) => f.point([alongX * u, y, z]);
  const way = (u, z) => { const p = at(u, z); return [p.x, p.z]; };
  const head = (du, dz) => { const v = f.direction([alongX * du, 0, dz]); return headingOf(v.x, v.z); };
  const place = (u, z, du, dz) => { const p = at(u, z); return stance(p.x, p.z, head(du, dz)); };

  // The hand on the side the leaf comes from: the body goes ahead of it and draws the leaf along.
  const lead = sideOf(faceZ * alongX > 0 ? 'left' : 'right');
  const hold = (h, face) => {
    const flush = jambs.length > 0 && deep(h, face);
    const u = alongX * h.at[0];
    const grip = flush && anchorsOf(door).handle[h.index].kind !== 'bar'
      ? fingerOn(handleFrame(door, h.index), FLUSH) : slideGrip(figure, door, h.index, lead);
    return { u, z: h.at[2] + face * 0.48 * k, grip, flush, before: (flush ? 0.5 : 0.2) * k, behind: (flush ? 0.36 : 0.14) * k };
  };
  const near = hold(nearH, faceZ);
  const far = farH ? hold(farH, -faceZ) : null;

  // The way through lies between the jamb and the trailing edge of the open leaf.
  const { box } = item.joint;
  const edge = Math.min(alongX * box.min[0], alongX * box.max[0]) + travel;
  const inner = jambs.map((b) => [alongX * b.min[0], alongX * b.max[0]].sort((p, q) => p - q));
  const left = Math.max(edge - travel, ...inner.filter(([a, b]) => a + b < 0).map(([, b]) => b));
  const right = Math.min(edge, ...inner.filter(([a, b]) => a + b > 0).map(([a]) => a));
  const mid = (left + right) / 2;
  const give = Math.max(0, (right - left) / 2 - 0.29 * k);

  // Where the leaf passes in front of the body, the weight goes over with it and the feet stay.
  const stay = (from, to) => (Math.abs(to - from) < 0.2 * k ? from : to);
  const sway = (s, from, to) => {
    const over = (lead ? 1 : -1) * 0.055;
    s.bend('aside', -over, [lerp(from, to, 0.35), to - 0.15, to + 0.1, to + 0.75]);
    s.bend('yaw', (lead ? -1 : 1) * 0.12, [lerp(from, to, 0.35), to - 0.1, to + 0.1, to + 0.75]);
  };

  return untilClear((extra) => {
    const s = createScript(figure, door, 'sliding passage');
    // A little ahead of an open pull, so that the wrist stays straight at the end of the slide.
    const startU = near.u + near.before + (near.flush ? 0 : 0.03 * k);
    // One pair of steps goes along with the leaf; the arm sees it the rest of the way.
    const followU = Math.min(startU + 0.53 * k, near.flush ? stay(startU, near.u + travel - near.behind) : Math.max(startU + 0.2, near.u + travel - near.behind + 0.05 * k));
    const passU = clamp(followU, mid - give, mid + 0.3 * give);
    const calm = (1 + 0.05 * extra) / pace;
    if (approach > 0) s.walk([way(startU, near.z + faceZ * approach), way(startU, near.z)], { startYaw: head(0, -faceZ), endYaw: head(0, -faceZ), pace: 1.05 * pace });
    else s.stand(0.5, place(startU, near.z, 0, -faceZ));

    const reach = reachSeconds(0.54 * k, 0.68);
    const touch = s.clock + reach - (approach > 0 ? 0.45 : 0.18);
    const t0 = touch + GRIP_SETTLE;
    const openSpec = { part, action: 'open', to: travel, pace };
    let openOp = planOperation(door, openSpec);

    // Side steps go with the leaf in 1 pair (2 steps), starting at or before the leaf moves.
    const along = (from, to) => Math.max(2, Math.ceil(Math.abs(to - from) / (0.48 * k)));
    s.standUntil(Math.max(s.clock, t0 - 0.14));
    const baseStepDur = Math.max(1.52, openOp.plan.duration + 0.14, (followU - startU) / (0.58 * k));
    const stepEnd = followU !== startU ? s.steps([place(followU, near.z, 0, -faceZ)], baseStepDur, { count: along(startU, followU), first: 1 - lead, ramp: 0.48 }) : s.clock;
    if (followU !== startU) openOp = fitOperation(door, openSpec, openOp, stepEnd - t0 - 0.02);
    const opened = s.drive(openOp, t0);
    if (followU === startU) sway(s, t0, opened);
    else s.bend('yaw', (lead ? -1 : 1) * 0.16, [t0, t0 + 0.35, opened - 0.1, opened + 0.3]);
    s.touch(lead, { ...near.grip, from: touch, to: opened + 0.08, reach, retreat: 0.68, clear: 0.05 });
    s.standUntil(opened + 0.08);

    // From the side the leaf hangs on the way bends round its edge; from the other it runs straight in.
    const through = (z) => s.walk(
      [way(followU, near.z), ...(near.flush ? [] : [way(passU, faceZ * 0.2)]), way(passU, -faceZ * 0.25), way(passU, z)],
      { startYaw: head(0, -faceZ), endYaw: head(0, -faceZ), pace: (near.flush ? 1.04 : 0.98) / calm },
    );
    if (after === 'close' && far) {
      through(far.z);
      // Turn in 3 steps to face the leaf at an open angle while the hand already begins reaching for the pull.
      const backU = far.u + travel - far.before + 0.03 * extra * k;
      s.steps([place(backU, far.z, -0.78, faceZ)], Math.max(1.95, planTurnDuration(2.4) * 1.05) * calm, { count: 3, ramp: 0.45 });
      const closeTouch = s.clock + 0.08;
      const closeAt = closeTouch + GRIP_SETTLE;
      const closeSpec = { part, action: 'close', from: travel, pace };
      let closeOp = planOperation(door, closeSpec);
      s.standUntil(closeAt - 0.12);
      const endU = far.flush ? stay(backU, far.u + far.behind) : Math.min(backU - 0.2, far.u + far.behind);
      const closeStepEnd = endU !== backU ? s.steps([place(endU, far.z, 0, faceZ)], Math.max(1.25, closeOp.plan.duration + 0.1), { count: along(backU, endU), first: 1 - lead, ramp: 0.45 }) : s.clock;
      if (endU !== backU) closeOp = fitOperation(door, closeSpec, closeOp, closeStepEnd - closeAt - 0.14);
      const shut = s.drive(closeOp, closeAt);
      if (endU === backU) sway(s, closeAt, shut);
      s.touch(lead, { ...far.grip, from: closeTouch, to: shut + 0.1, reach: 0.68, retreat: 0.68, clear: 0.05 });
      s.look(closeTouch - 0.55, far.grip.frame, 0.65);
      s.mark({ closing: closeAt, shut });
      if (depart > 0) {
        s.standUntil(shut + 0.26);
        const away = place(endU, far.z - faceZ * 0.12, 0, -faceZ);
        s.steps([away], Math.max(1.95, planTurnDuration(2.4) * 1.05) * calm, { count: 3, ramp: 0.45 });
        s.walk([[away.x, away.z], way(endU, far.z - faceZ * (0.12 + depart))], { startYaw: away.yaw, endYaw: away.yaw, pace: 1.08 * pace });
      }
    } else through(-faceZ * Math.max(wallHalf + 0.65 * k, depart));

    s.look(0, at(near.u, nearH.at[2], 1.15 * k).toArray());
    s.look(touch - reach - 0.3, near.grip.frame);
    s.look(opened - 0.15, at(passU, -faceZ * 2.5, EYE * figure.dims.height * 0.95).toArray(), 0.65);
    s.look(s.clock - 0.7, null);
    s.mark({ touch, start: t0, opened });
    const plan = s.plan();
    return { plan, ...clearance(plan, touch - reach, plan.seconds) };
  });
}

// ── Revolving door ───────────────────────────────────────────────────────────

/**
 * Walks into a revolving door compartment in step with the wing, pushes the brass bar round half
 * a turn without exceeding the rotor's speed limit, and steps cleanly out on the far side while
 * the rotor coasts to rest.
 */
export function planRevolvingPassage(figure, door, { approach = 1.4, depart = 1.4, pace = 1 } = {}) {
  const opInfo = operationOf(door);
  const item = opInfo?.parts[0];
  need(item && item.frame === 'revolve', `planRevolvingPassage: ${door.name} is not a revolving door`);

  const g = objectGuide(figure, door, { part: 0, action: 'open', pace, through: true });
  const rev = anchorsOf(door).revolve;
  const R = rev.radius;
  const wings = rev.wings;
  const f = g.frame;
  const k = figure.scale;
  const from = g.values[0];

  const wingAngle = (h) => Math.atan2(h.at[0] - h.palm[0] * 0.07, h.at[2] - h.palm[2] * 0.07);
  const mod = (a) => ((a % (2 * pi)) + 2 * pi) % (2 * pi);
  const leadHandle = item.handles.reduce((a, b) => (mod(wingAngle(b) + from) < mod(wingAngle(a) + from) ? b : a));
  const op = planOperation(door, { part: 0, action: 'turn', from, through: pi, walkSpeed: (0.55 / Math.max(1, k)) * clamp(pace, 0.75, 1.1) });
  const pushDuration = op.plan.releasedAt ?? op.plan.duration * 0.75;

  const atObj = (x, z, y = 0) => f.point([x, y, z]);
  const wayObj = (x, z) => { const p = atObj(x, z); return [p.x, p.z]; };
  const headObj = (dx, dz) => { const v = f.direction([dx, 0, dz]); return headingOf(v.x, v.z); };
  const stanceObj = (x, z, dx, dz) => { const p = atObj(x, z); return stance(p.x, p.z, headObj(dx, dz)); };

  const ring = R * 0.6;
  const entryZ = R + 0.42 * k;
  return untilClear((extra) => {
  const s = createScript(figure, door, 'revolving passage');

  const arcYaw = (a) => {
    const yawObj = pi + (a - pi / 2) * 0.70;
    return [Math.sin(yawObj), Math.cos(yawObj)];
  };
  const reach = reachSeconds(0.55 * k, 0.72);
  let enterStart = 0;
  let enterEnd = 0;
  if (approach > 0) {
    enterStart = s.walk([wayObj(0.06, entryZ + approach), wayObj(0.06, entryZ)], { startYaw: headObj(0, -1), endYaw: headObj(0, -1), pace: 0.9 * pace });
    enterEnd = s.steps([stanceObj(0, ring, ...arcYaw(0))], 1.4 / pace, { ramp: 0.4 });
  } else {
    s.stand(0.45, stanceObj(0.06, entryZ, 0.1, -1));
    enterStart = s.clock;
    enterEnd = s.steps([stanceObj(0, ring, ...arcYaw(0))], 1.55 / pace, { count: 3, ramp: 0.4 });
  }
  const enterDur = enterEnd - enterStart;
  const touch = enterStart + enterDur * 0.76;
  const turnAt = Math.max(enterEnd, touch + 0.14);

  const makeArc = (revOp, pushDur) => {
    const list = [];
    for (let i = 1; i <= 8; i++) {
      const a = clamp(positionAt(revOp, (i / 8) * pushDur) - from, 0, pi);
      list.push(stanceObj(ring * Math.sin(a), ring * Math.cos(a), ...arcYaw(a)));
    }
    return list;
  };
  s.standUntil(turnAt);
  const snap = { clock: s.clock, at: s.at, feet: s.feet, len: s.spec.body.length };
  let revOp = op;
  let actPush = pushDuration;
  let ws = (0.55 / Math.max(1, k)) * clamp(pace, 0.75, 1.1);
  let arcEnd = s.steps(makeArc(revOp, actPush), actPush, { count: Math.max(9, Math.round(actPush / 0.42)), ramp: 0.32 });
  for (let i = 0; i < 4 && Math.abs(actPush - (arcEnd - turnAt)) > 0.04; i++) {
    ws = clamp(ws * (actPush / (arcEnd - turnAt)), 0.15, 0.9);
    revOp = planOperation(door, { part: 0, action: 'turn', from, through: pi, walkSpeed: ws });
    actPush = revOp.plan.releasedAt ?? revOp.plan.duration * 0.75;
    s.clock = snap.clock; s.at = snap.at; s.feet = snap.feet; s.spec.body.length = snap.len;
    arcEnd = s.steps(makeArc(revOp, actPush), actPush, { count: Math.max(9, Math.round(actPush / 0.42)), ramp: 0.32 });
  }
  s.drive(revOp, turnAt);

  const barGripR = gripFor(figure, door, leadHandle.index, 0, { shift: 0.05 });
  const releaseAt = turnAt + actPush;
  s.touch(0, { ...barGripR, from: touch, to: releaseAt, reach, retreat: 1.08, clear: 0.04 });

  s.bend('pitch', 0.075, [turnAt - 0.2, turnAt + 0.35, releaseAt - 0.3, releaseAt + 0.3]);

  // Walk cleanly out of the exit quadrant ahead of the coasting trailing wing.
  const exitSt = stanceObj(0, -(R + 0.32 * k), 0, -1);
  const exitZ = -(R + Math.max(0.55 * k, depart));
  const exitPts = [[s.at.x, s.at.z], [exitSt.x, exitSt.z], ...(depart > 0.35 ? [wayObj(0, exitZ)] : [])];
  s.walk(exitPts, { startYaw: s.at.yaw, endYaw: headObj(0, -1), pace: (0.82 + 0.03 * extra) * pace });

  s.look(0, atObj(0, ring, 1.15 * k).toArray());
  s.look(touch - reach - 0.2, barGripR.frame);
  s.look(turnAt + actPush * 0.55, atObj(0, exitZ - 1.5, EYE * figure.dims.height * 0.95).toArray(), 0.7);
  s.look(s.clock - 0.7, null);
  s.mark({ touch, start: turnAt, release: releaseAt, exit: turnAt + actPush, wings });
  const plan = s.plan();
  return { plan, room: wingRoom(plan) };
  });
}

// Distance from the middle of the body to the nearest wing while it is inside the drum.
function wingRoom(plan) {
  const { figure, object } = plan;
  const { wings, radius } = anchorsOf(object).revolve;
  const f = stageFrameOf(figure, object).matrix.invert();
  const p = V();
  let least = Infinity;
  for (let i = 0; i <= plan.frames(); i++) {
    const { pose, values } = plan.sample(i / 60, plan.state);
    p.set(pose.root.x, 0, pose.root.z).applyMatrix4(f);
    const r = Math.hypot(p.x, p.z);
    if (r < 0.12 || r > radius - 0.04) continue;
    for (let w = 0; w < wings; w++) {
      const a = values[0].value + (w * 2 * pi) / wings + pi / 4;
      if (p.x * Math.cos(a) - p.z * Math.sin(a) > 0) least = Math.min(least, Math.abs(p.x * Math.sin(a) + p.z * Math.cos(a)));
    }
  }
  return least - 0.032 + 0.014;
}

// ── Cabinet door and chest drawer ────────────────────────────────────────────

/**
 * Opens a cabinet door (`createCabinetUnit`) or chest drawer (`createDrawerUnit`), reaches inside
 * for an object (or `reachPoint`), withdraws, and closes it. Uses `guideOperation` to detect
 * low drawers (`reach.ok === false` or knee-level pulls) and adds a natural knee-bend crouch.
 */
export function planCupboardFetch(figure, storage, { part = 0, item = null, reachPoint = null, approach = 1.0, depart = 0, pace = 1 } = {}) {
  const opInfo = operationOf(storage);
  const itemOp = opInfo?.parts[part];
  need(itemOp && (itemOp.frame === 'hinge' || itemOp.frame === 'slider'), `planCupboardFetch: ${storage.name} has no operable door or drawer ${part}`);

  const f = stageFrameOf(figure, storage);
  const k = figure.scale;
  const atObj = (x, z, y = 0) => f.point([x, y, z]);
  const wayObj = (x, z) => { const p = atObj(x, z); return [p.x, p.z]; };
  const headObj = (dx, dz) => { const v = f.direction([dx, 0, dz]); return headingOf(v.x, v.z); };
  const stanceObj = (x, z, dx, dz) => { const p = atObj(x, z); return stance(p.x, p.z, headObj(dx, dz)); };

  if (itemOp.frame === 'slider') {
    const slider = anchorsOf(storage).slider[itemOp.index];
    const h0 = itemOp.handles[0];
    const h1 = itemOp.handles[1] || null;
    const hy = h0.at[1] * f.scale;
    const frontZ = itemOp.joint.box.max[2];
    /*
     * The feet stay where the open drawer will still clear shins and knees. From there the trunk
     * folds, the hips go back over the heels, and they sink as far as the arms need: `low` runs from
     * 0 for a drawer at the hips to 1 for one at the floor, which is not drawn right out.
     */
    const low = clamp((0.76 * k - hy) / (0.58 * k));
    const travel = slider.max * (1 - 0.25 * low);
    const fold = 0.62 + 0.5 * low;
    const standZ = frontZ + travel + (0.31 + 0.07 * low + 0.12 * low * (1 - low)) * k;
    const back = 0.02 + 0.12 * low;
    const over = standZ + back * k - 0.44 * k * Math.sin(fold) - frontZ;
    const shoulderY = hy + Math.sqrt(Math.max(0.05, (0.6 * k) ** 2 - over * over));
    const crouch = clamp((figure.dims.hipStand - shoulderY) / k + 0.44 * Math.cos(fold), 0, 0.58);

    const s = createScript(figure, storage, 'drawer fetch');
    if (approach > 0) s.walk([wayObj(0, standZ + approach), wayObj(0, standZ)], { startYaw: headObj(0, -1), endYaw: headObj(0, -1), pace: 1.0 * pace });
    else s.stand(0.45, stanceObj(0, standZ, 0, -1));

    const reach = reachSeconds(0.55 * k + crouch * 0.4 * k, 0.88);
    const down = 0.75 + 0.85 * low * k;
    const touch = s.clock + Math.max(reach, down) - (approach > 0 ? 0.3 : 0.1);
    const openOp = planOperation(storage, { part, action: 'open', to: travel, pace });
    const t0 = touch + GRIP_SETTLE;
    const opened = s.drive(openOp, t0);

    // Facing -Z toward the drawer front, the figure's right hand (+X) takes the +X pull and left hand (-X) takes -X.
    const rightPull = itemOp.handles.reduce((a, b) => (b.at[0] > a.at[0] ? b : a));
    const leftPull = h1 ? itemOp.handles.find((h) => h !== rightPull) : null;
    const gripR = gripFor(figure, storage, rightPull.index, 0, { palm: [0, 1, 0] });
    const gripL = leftPull ? gripFor(figure, storage, leftPull.index, 1, { palm: [0, 1, 0] }) : null;

    const fetchPt = reachPoint
      ? V(...reachPoint)
      : item
        ? item.getWorldPosition(V()).applyMatrix4(figure.root.parent ? figure.root.parent.matrixWorld.clone().invert() : new T.Matrix4())
        : atObj(0.05, frontZ + travel * 0.72, itemOp.joint.box.min[1] + 0.09);
    const fetchAt = opened + 1.05;
    const fetchDone = fetchAt + 0.55;
    const closeTouch = fetchDone + 1.05;
    const closeOp = planOperation(storage, { part, action: 'close', from: travel, pace });
    const closeAt = closeTouch + 0.14;
    const shut = s.drive(closeOp, closeAt);

    s.touch(0, { ...gripR, from: touch, to: opened + 0.06, reach, retreat: 0.55, clear: 0.04 });
    if (gripL) s.touch(1, { ...gripL, from: touch + 0.03, to: opened + 0.08, reach, retreat: 0.58, clear: 0.04 });
    const fetchFrame = fixedFrame(fetchPt.toArray(), [0, 1, 0], [1, 0, 0]);
    s.touch(0, { ...pinchAt(figure, fetchFrame, 0.02), from: fetchAt, to: fetchDone, reach: 0.72, retreat: 0.68, clear: 0.08, lift: 0.06 });
    s.touch(0, { ...gripR, from: closeTouch, to: shut + 0.1, reach: 0.72, retreat: 0.85, clear: 0.04, lift: 0.05 });
    if (gripL) s.touch(1, { ...gripL, from: closeTouch + 0.03, to: shut + 0.1, reach: 0.68, retreat: 0.85, clear: 0.04, lift: 0.05 });

    const up = shut + 0.3;
    s.standUntil(up + down + 0.25);
    const hold = [touch - down, touch - 0.05, up, up + down + 0.15];
    s.bend('sink', crouch, hold);
    s.bend('ahead', -back, hold);
    s.bend('bow', fold * 0.42, hold);
    s.bend('pitch', fold * 0.33, hold);
    // The last of the fold is for the drawer when it is shut and furthest off.
    s.bend('pitch', fold * 0.25, [touch - 0.6 * down, touch - 0.05, t0 + 0.15, opened + 0.15]);
    s.bend('pitch', fold * 0.25, [closeAt, shut - 0.05, up, up + 0.8 * down]);

    s.look(0, atObj(0, frontZ, Math.max(0.3, itemOp.joint.box.min[1] + 0.1)).toArray());
    s.look(opened, fetchPt.toArray());
    s.look(up + 0.2, null);
    if (depart > 0) {
      const awaySt = stanceObj(0, standZ + 0.16, 0, 1);
      s.steps([awaySt], Math.max(1.6, planTurnDuration(pi)) / pace, { count: 4, ramp: 0.45 });
      s.walk([[awaySt.x, awaySt.z], wayObj(0, standZ + 0.16 + depart)], { startYaw: awaySt.yaw, endYaw: awaySt.yaw, pace: 1.05 * pace });
    }
    s.mark({ touch, open: t0, opened, fetch: fetchAt, closing: closeAt, shut, crouched: crouch > 0.12 });
    return s.plan();
  }

  // Cabinet door (hinged): hinge-side hand (`trail`) opens the cabinet door so the open-centre hand (`lead`) reaches straight into the shelf.
  const d = hingedPart(figure, storage, part);
  const h = d.pull;
  need(h, `planCupboardFetch: ${storage.name} has no pull handle on part ${part}`);
  const limit = Math.min(d.hinge.max, 76 * DEG);

  return untilClear((extra) => {
    const s = createScript(figure, storage, 'cabinet fetch');
    const openHand = h.trail; // left hand opens left cabinet door, right hand opens right door
    const fetchHand = h.lead; // far/centre hand reaches into shelf without crossing the open door
    // Stand centered on the cabinet (`a = d.w + 0.04`) so the hinge-side shoulder stays on the pull side of the open door.
    const s0 = [d.w * 0.85 + 0.02 * extra, h.n + (0.64 + 0.03 * extra) * k];
    while (Math.hypot(...s0) < d.w + 0.38 * k + 0.03 * extra) s0[1] += 0.02;
    if (approach > 0) s.walk([d.way(s0[0], s0[1] + approach), d.way(...s0)], { startYaw: d.heading(0, -1), endYaw: d.heading(-0.08, -0.99), pace: 1.0 * pace });
    else s.stand(0.45, d.stance(...s0, -0.08, -0.99));

    const reach = reachSeconds(0.54 * k, 0.72);
    const touch = s.clock + reach - (approach > 0 ? 0.42 : 0.16);
    const openOp = planOperation(storage, { part, action: 'open', to: limit, pace });
    const t0 = touch + GRIP_SETTLE;
    const opened = s.drive(openOp, t0);

    const shelfPt = reachPoint
      ? V(...reachPoint)
      : item
        ? item.getWorldPosition(V()).applyMatrix4(figure.root.parent ? figure.root.parent.matrixWorld.clone().invert() : new T.Matrix4())
        : d.at(d.w * 0.76, -0.02, 0.62 * f.scale);
    const fetchAt = opened + 0.85;
    const fetchDone = fetchAt + 0.55;
    const closeAt = fetchDone + 0.85;
    const closeOp = planOperation(storage, { part, action: 'close', from: limit, pace });
    const shut = s.drive(closeOp, closeAt);

    const grip = gripFor(figure, storage, h.index, openHand, {});
    const fetchFrame = fixedFrame(shelfPt.toArray(), d.at(0, 1, 0).sub(d.at(0, 0, 0)).normalize().toArray(), [0, 1, 0]);
    const pullAway = d.at(-0.2, 0.98, 0).sub(d.at(0, 0, 0)).normalize().toArray();
    const fetchAway = d.at(0.5, 0.86, 0).sub(d.at(0, 0, 0)).normalize().toArray();
    s.touch(openHand, { ...grip, from: touch, to: opened + 0.1, reach, retreat: 0.72, clear: 0.08, leaveAway: pullAway });
    s.touch(fetchHand, { ...pinchAt(figure, fetchFrame, 0.025), from: fetchAt, to: fetchDone, reach: 0.9, retreat: 0.85, clear: 0.1, reachAway: fetchAway, leaveAway: fetchAway });
    s.touch(openHand, { ...grip, from: closeAt - 0.12, to: shut + 0.1, reach: 0.82, retreat: 0.78, clear: 0.08, reachAway: pullAway });

    const crouchWindow = [opened - 0.15, fetchAt - 0.05, fetchDone + 0.05, closeAt + 0.25];
    const drop = clamp((0.88 * k - shelfPt.y) * 0.55, 0.08 * k, 0.24 * k);
    s.bend('sink', drop / k, crouchWindow);
    s.bend('bow', 0.16, crouchWindow);
    s.bend('pitch', 0.18, crouchWindow);
    s.standUntil(shut + 0.35);

    s.look(0, d.at(h.a, 0, h.y).toArray());
    s.look(opened - 0.1, shelfPt.toArray());
    s.look(shut + 0.3, null);
    if (depart > 0) leaveDoor(s, figure, d, 1, depart, pace, shut);

    s.mark({ touch, open: t0, opened, fetch: fetchAt, closing: closeAt, shut });
    const plan = s.plan();
    return { plan, ...clearance(plan, 0, plan.seconds) };
  });
}
