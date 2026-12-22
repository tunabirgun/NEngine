/**
 * NEngine Wall Control Actions — switches in passing, buttons, lift calls, doorbells, bell pulls & dials
 *
 * Every planner reads the operating record of a wall control (`userData.info.operation`), uses
 * `fingerOn` (single index-finger contact on articulated hands, fingertip-less mitt tip on mitts)
 * for switches and buttons, and returns a frozen `planInteraction` timeline played with
 * `applyInteraction(figure, plan, frame)`.
 *
 *   planSwitchFlick     toggle or rocker switch flicked in passing (the hand arrives within the last step)
 *                       or from a brief stop; exact travel and snap actuation
 *   planButtonPress     industrial push button or lift call plate (lights halo at actuation + wait)
 *   planDoorbell        doorbell push (0.3-1.0 s hold, step back 0.3-0.6 m, look at door) or
 *                       mechanical brass bell pull
 *   planThermostatDial  pinch and turn a fluted thermostat dial to a target angle or temperature
 */

import { DEG, clamp, pi } from '../core/math.js';
import { planTurnDuration } from '../kinematics/index.js';
import { operationOf, planOperation } from '../library/openings.js';
import { sideOf } from './door_geometry.js';
import { fingerOn, gripFor, pinchOn } from './interaction_grips.js';
import { createScript, handleFrame, headingOf, reachSeconds, stageFrameOf, stance } from './interaction.js';

const EYE = 0.93;
const need = (ok, message) => { if (!ok) throw new RangeError(message); };

function controlHelpers(figure, control) {
  const f = stageFrameOf(figure, control);
  const origin = f.point([0, 0, 0]);
  const atObj = (x, z, y = 0) => f.point([x, y, z]);
  const wayObj = (x, z) => { const p = atObj(x, z); return [p.x, p.z]; };
  const headObj = (dx, dz) => { const v = f.direction([dx, 0, dz]); return headingOf(v.x, v.z); };
  const stanceObj = (x, z, dx, dz) => { const p = atObj(x, z); return stance(p.x, p.z, headObj(dx, dz)); };
  return { f, origin, atObj, wayObj, headObj, stanceObj };
}

// Time within a press plan at which depth first crosses `actuation`.
function actuationOffset(op, actuation) {
  const p = op.plan;
  const down = p.down ?? 0.08;
  const travel = p.travel ?? actuation;
  if (!(travel > 0)) return down * 0.5;
  // Minimum-jerk down stroke reaches `ratio` smoothly; binary-search for exact crossing.
  const ratio = clamp(actuation / travel, 0, 1);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = 0.5 * (lo + hi);
    const e = mid * mid * mid * (10 + mid * (6 * mid - 15));
    if (e < ratio) lo = mid; else hi = mid;
  }
  return down * 0.5 * (lo + hi);
}

// ── Toggle & rocker switches (flicked in passing) ────────────────────────────

/**
 * Flicks a wall toggle switch (`toggle_switch`) or presses a rocker switch (`rocker_switch`).
 *
 * With `inPassing: true` (the default) the figure walks along the wall (`direction: 1` toward +X
 * with the left hand at the switch, `-1` the other way with the right). The hand sets out while
 * the figure walks, meets the switch within the last step before it (`events.lastStepStart` to
 * `lastStepEnd`), takes it through its travel with one finger, and the walk goes on without a stop.
 */
export function planSwitchFlick(figure, control, { part = null, action = 'on', hand = null, inPassing = true, direction = 1, approach = 1.4, depart = 1.3, pace = 1 } = {}) {
  const opInfo = operationOf(control);
  need(opInfo?.type === 'control', `planSwitchFlick: ${control.name} is not a wall control`);
  const variant = control.userData.info?.variant || '';
  const isRocker = variant.includes('rocker');
  const partIdx = part ?? (isRocker && action === 'off' ? 1 : 0);
  const item = opInfo.parts[partIdx];
  need(item, `planSwitchFlick: ${control.name} has no part ${partIdx}`);
  need(direction === 1 || direction === -1, `planSwitchFlick: direction must be +1 or -1 (got ${direction})`);

  const k = figure.scale;
  const { f, atObj, wayObj, headObj, stanceObj } = controlHelpers(figure, control);
  const h = item.handles[0];
  const sideIdx = hand !== null ? sideOf(hand) : (inPassing ? (direction > 0 ? 1 : 0) : 0);

  const s = createScript(figure, control, inPassing ? 'switch flick in passing' : 'switch flick');
  const op = planOperation(control, {
    part: partIdx,
    action: !isRocker && action === 'off' ? 'close' : 'open',
    hold: 0.05,
    pace,
  });

  // Single-finger contact; `out: [0, 0, 1]` faces straight out of the wall into the room (even on toggle
  // switches whose anchor `z` runs along the hinge axis), and `steady: control` keeps direction fixed as it tilts.
  const frame = { ...handleFrame(control, h.index), out: [0, 0, 1], along: [0, 1, 0], steady: control };
  const press = fingerOn(frame, { follow: inPassing ? 0.75 : 0.42 });

  if (inPassing) {
    // Walk smoothly parallel to the wall (`z = 0.48 * k`) with the near hand flicking the switch in stride.
    const passZ = Math.max(h.at[2] + 0.43 * k, 0.49 * k);
    const startX = -direction * Math.max(0.95, approach);
    const flickX = h.at[0] - direction * 0.04 * k;
    const endX = direction * Math.max(0.95, depart);
    const walkYaw = headObj(direction, 0);
    s.walk([wayObj(startX, passZ), wayObj(flickX, passZ), wayObj(endX, passZ)], {
      startYaw: walkYaw,
      endYaw: walkYaw,
      pace: 0.78 * pace,
    });

    // Locate the exact time the figure arrives alongside the switch; start reaching ahead during
    // the final step before the switch so contact lands slightly forward of the shoulder and
    // finishes right as the body glides past (never dragging the arm behind the back).
    const flickPt = atObj(flickX, passZ);
    const arriveT = s.when((r) => (r.x - flickPt.x) * Math.sin(walkYaw) + (r.z - flickPt.z) * Math.cos(walkYaw) >= -0.02, 0);
    const reach = reachSeconds(0.5 * k, 0.86);
    const touch = Math.max(reach + 0.06, arriveT - 0.42 / pace);
    const pressAt = touch + 0.04;
    const done = s.drive(op, pressAt);
    // On an over-centre snap switch, the finger pushes to the snap point (`press`) and lifts off
    // cleanly as the internal spring fires the dolly home (`press..duration`).
    const releaseAt = op.plan.snap ? pressAt + op.plan.press : done + 0.03;
    const reachStart = touch - reach;
    const stepSpan = 0.58 / pace;
    const lastStepEnd = arriveT;
    const lastStepStart = Math.max(0, lastStepEnd - stepSpan);

    s.touch(sideIdx, { ...press, from: touch, to: releaseAt, reach, retreat: 0.92, clear: 0.12, leaveAway: f.direction([0.75 * direction, 0, 0.5]).toArray().map((v, i) => (i === 1 ? -0.55 : v)) });

    // Brief glance at the switch before contact, then eyes back ahead along the path.
    s.look(0, atObj(endX + direction * 2.0, passZ, (EYE * figure.dims.height - f.point([0, 0, 0]).y) / f.scale).toArray());
    s.look(Math.max(0.05, reachStart - 0.15), frame);
    s.look(done + 0.08, atObj(endX + direction * 2.5, passZ, (EYE * figure.dims.height - f.point([0, 0, 0]).y) / f.scale).toArray());
    s.look(s.clock - 0.6, null);
    s.mark({
      inPassing: true,
      reachStart,
      lastStepStart,
      lastStepEnd,
      touch,
      press: pressAt,
      actuated: pressAt + actuationOffset(op, item.actuation),
      done,
    });
    return s.plan();
  }

  // Stop-and-flick mode: approach facing the wall, start reaching during the last approach step, flick, and optionally depart.
  const standZ = Math.max(h.at[2] + 0.42 * k, 0.46 * k);
  const standX = h.at[0] - (sideIdx ? -0.1 : 0.1) * k;
  let lastStepEnd = 0.45;
  let lastStepStart = 0;
  if (approach > 0) {
    s.walk([wayObj(standX, standZ + approach), wayObj(standX, standZ)], { startYaw: headObj(0, -1), endYaw: headObj(0, -1), pace: 1.0 * pace });
    lastStepEnd = s.clock;
    lastStepStart = Math.max(0, lastStepEnd - 0.55 / pace);
  } else {
    s.stand(0.45, stanceObj(standX, standZ, 0, -1));
  }
  const reach = reachSeconds(0.52 * k, 0.74);
  const touch = s.clock + (approach > 0 ? 0.18 : reach - 0.12);
  const reachStart = touch - reach;
  const pressAt = touch + 0.06;
  const done = s.drive(op, pressAt);
  const releaseAt = op.plan.snap ? pressAt + op.plan.press : done + 0.08;
  s.touch(sideIdx, { ...press, from: touch, to: releaseAt, reach, retreat: 0.82, clear: 0.05 });
  s.standUntil(done + 0.85);
  s.look(0, frame);
  s.look(done + 0.25, null);
  if (depart > 0) {
    const away = stanceObj(standX, standZ + 0.14, 0, 1);
    s.steps([away], Math.max(1.95, planTurnDuration(pi) * 1.15) / pace, { count: 4, ramp: 0.45 });
    s.walk([[away.x, away.z], wayObj(standX, standZ + 0.14 + depart)], { startYaw: away.yaw, endYaw: away.yaw, pace: 1.05 * pace });
  }
  s.mark({
    inPassing: false,
    reachStart,
    lastStepStart,
    lastStepEnd,
    touch,
    press: pressAt,
    actuated: pressAt + actuationOffset(op, item.actuation),
    done,
  });
  return s.plan();
}

// ── Push button & lift call plate (with lit halo and natural wait) ───────────

/**
 * Presses an industrial mushroom push button (`push_button`) or a lift call button (`lift_call`).
 * On `lift_call`, illuminates the call button's amber halo right at actuation depth via a
 * frame-pure custom drive and waits naturally looking toward the lift indicator.
 */
export function planButtonPress(figure, control, { part = 0, hand = 'right', hold = 0.2, wait = 1.6, approach = 1.0, depart = 0, pace = 1 } = {}) {
  const opInfo = operationOf(control);
  need(opInfo?.type === 'control', `planButtonPress: ${control.name} is not a wall control`);
  const item = opInfo.parts[part];
  need(item, `planButtonPress: ${control.name} has no part ${part}`);

  const k = figure.scale;
  const sideIdx = sideOf(hand);
  const { f, origin, atObj, wayObj, headObj, stanceObj } = controlHelpers(figure, control);
  const h = item.handles[0];
  const isLift = Boolean(control.userData.api?.setLit);

  const standZ = Math.max(h.at[2] + 0.42 * k, 0.46 * k);
  const standX = h.at[0] - (sideIdx ? -0.1 : 0.1) * k;
  const s = createScript(figure, control, isLift ? 'lift call' : 'button press');
  if (approach > 0) s.walk([wayObj(standX, standZ + approach), wayObj(standX, standZ)], { startYaw: headObj(0, -1), endYaw: headObj(0, -1), pace: 1.0 * pace });
  else s.stand(0.45, stanceObj(standX, standZ, 0, -1));

  const reach = reachSeconds(0.52 * k, 0.76);
  const touch = s.clock + (approach > 0 ? 0.28 : reach - 0.14);
  const pressAt = touch + 0.08;
  const op = planOperation(control, { part, action: 'open', hold: clamp(hold, 0.08, 0.8), pace });
  const done = s.drive(op, pressAt);
  const actuated = pressAt + actuationOffset(op, item.actuation);

  // Frame-pure indicator illumination on `lift_call` triggered strictly at actuation depth.
  if (isLift) {
    const litOp = {
      kind: 'custom',
      item: { id: `${item.id}.lit`, set: 'setLit' },
      set: (slot, v) => control.userData.api.setLit(slot, v),
      slot: item.slot ?? part,
      handle: null,
      plan: { duration: 0.08 },
      eval: (dt) => (dt < 0 ? 0 : dt >= 0.08 ? 1 : dt / 0.08),
    };
    s.drive(litOp, actuated);
  }

  const frame = { ...handleFrame(control, h.index), steady: control };
  const press = fingerOn(frame, { follow: 0.45 });
  s.touch(sideIdx, { ...press, from: touch, to: done + 0.08, reach, retreat: 0.8, clear: 0.05 });

  s.standUntil(done + 0.78);
  if (isLift && wait > 0) {
    // Relax slightly back on the heels and watch the floor indicator / lift doors while waiting.
    const waitSt = stanceObj(standX, standZ + 0.18 * k, -0.14, -0.99);
    s.steps([waitSt], 0.95 / pace, { count: 2, first: 1 - sideIdx, ramp: 0.45 });
    s.stand(Math.max(0.4, wait));
    s.look(done + 0.35, atObj(-0.35, 0, (1.85 * k - origin.y) / f.scale).toArray(), 0.7);
  } else if (wait > 0 && depart <= 0) {
    s.stand(Math.min(0.6, wait));
  }

  s.look(0, frame);
  if (!isLift) s.look(done + 0.3, null);
  if (depart > 0) {
    const cur = s.at;
    const backP = f.direction([0, 0, 1]);
    const away = stance(cur.x + backP.x * 0.14, cur.z + backP.z * 0.14, headObj(0, 1));
    s.steps([away], Math.max(1.95, planTurnDuration(pi) * 1.15) / pace, { count: 4, ramp: 0.45 });
    s.walk([[away.x, away.z], [away.x + backP.x * depart, away.z + backP.z * depart]], { startYaw: away.yaw, endYaw: away.yaw, pace: 1.05 * pace });
  }
  s.mark({ touch, press: pressAt, actuated, done, lit: isLift });
  return s.plan();
}

// ── Doorbell push & mechanical brass bell pull ───────────────────────────────

/**
 * Rings a doorbell (`doorbell`: finger press for `hold` 0.3-1.0 s, step back 0.3-0.6 m, gaze to
 * door) or pulls a mechanical front-door bell pull (`bell_pull`: grasp brass knob, pull cleanly
 * through 45 mm travel past 28 mm actuation, ease back, step back, look at door).
 */
export function planDoorbell(figure, control, { hand = 'right', hold = 0.55, stepBack = 0.42, wait = 1.4, doorPoint = null, approach = 1.0, pace = 1 } = {}) {
  const opInfo = operationOf(control);
  const item = opInfo?.parts[0];
  need(opInfo?.type === 'control' && item, `planDoorbell: ${control.name} is not a doorbell or bell pull`);

  const k = figure.scale;
  const sideIdx = sideOf(hand);
  const isPull = item.joint?.kind === 'press' && control.userData.info?.variant?.includes('bell_pull');
  const { f, origin, atObj, wayObj, headObj, stanceObj } = controlHelpers(figure, control);
  const h = item.handles[0];

  const backDist = clamp(stepBack, 0.3, 0.6);
  const holdSec = clamp(hold, 0.3, 1.0);
  const standZ = Math.max(h.at[2] + (isPull ? 0.46 : 0.42) * k, 0.48 * k);
  const standX = h.at[0] - (sideIdx ? -0.1 : 0.1) * k;

  const s = createScript(figure, control, isPull ? 'bell pull' : 'doorbell');
  if (approach > 0) s.walk([wayObj(standX, standZ + approach), wayObj(standX, standZ)], { startYaw: headObj(0, -1), endYaw: headObj(0, -1), pace: 1.0 * pace });
  else s.stand(0.45, stanceObj(standX, standZ, 0, -1));

  const reach = reachSeconds(0.54 * k, 0.78);
  const touch = s.clock + (approach > 0 ? 0.28 : reach - 0.14);
  const opAt = touch + (isPull ? 0.14 : 0.08);
  const op = planOperation(control, { part: 0, action: 'open', hold: holdSec, pace });
  const done = s.drive(op, opAt);
  const actuated = opAt + actuationOffset(op, item.actuation);

  if (isPull) {
    // Grasp the brass knob (`pinch` via `gripFor`, since r = 21.5 mm) and pull cleanly outward 45 mm.
    const grip = gripFor(figure, control, h.index, sideIdx, { follow: 0.45 });
    s.touch(sideIdx, { ...grip, from: touch, to: done + 0.1, reach, retreat: 0.82, clear: 0.06 });
    s.bend('pitch', -0.055, [opAt - 0.18, actuated, done - 0.12, done + 0.25]);
    s.look(0, grip.frame);
  } else {
    const frame = { ...handleFrame(control, h.index), steady: control };
    const press = fingerOn(frame, { follow: 0.45 });
    s.touch(sideIdx, { ...press, from: touch, to: done + 0.08, reach, retreat: 0.8, clear: 0.05 });
    s.look(0, frame);
  }

  // Step back 0.3-0.6 m after ringing and turn gaze attentively toward the door.
  s.standUntil(done + 0.45);
  const doorLook = doorPoint || atObj(standX - 0.55, 0, (EYE * figure.dims.height - origin.y) / f.scale).toArray();
  const waitSt = stanceObj(standX, standZ + backDist, -0.22, -0.97);
  s.steps([waitSt], Math.max(1.05, backDist / (0.42 * k)) / pace, { count: 2, first: 1 - sideIdx, ramp: 0.46 });
  s.stand(Math.max(0.5, wait));
  s.look(done + 0.3, doorLook, 0.65);

  s.mark({ touch, press: opAt, actuated, done, hold: holdSec, stepBack: backDist, isPull });
  return s.plan();
}

// ── Thermostat dial ──────────────────────────────────────────────────────────

/**
 * Approaches a round dial thermostat (`thermostat`), pinches its fluted ivory ring, and turns it
 * smoothly to a target angle `to` (radians) or target `temperature` (degrees C), inspecting the scale.
 */
export function planThermostatDial(figure, control, { from = null, to = null, temperature = null, hand = 'right', approach = 1.0, depart = 0, pace = 1 } = {}) {
  const opInfo = operationOf(control);
  const item = opInfo?.parts[0];
  need(opInfo?.type === 'control' && item?.joint?.kind === 'turn', `planThermostatDial: ${control.name} is not a rotary dial`);

  const sweep = item.travel;
  const scale = control.userData.info?.scale;
  let targetAngle = to;
  if (temperature !== null && scale) {
    const u = clamp((temperature - scale.low) / (scale.high - scale.low), 0, 1);
    targetAngle = -sweep + 2 * sweep * u;
  }
  const startA = clamp(from ?? 0, -sweep, sweep);
  const endA = clamp(targetAngle ?? 36 * DEG, -sweep, sweep);
  need(Math.abs(endA - startA) > 2 * DEG, `planThermostatDial: rotation from ${startA.toFixed(2)} to ${endA.toFixed(2)} rad is too small`);

  const k = figure.scale;
  const sideIdx = sideOf(hand);
  const { f, atObj, wayObj, headObj, stanceObj } = controlHelpers(figure, control);
  const h = item.handles[0];

  const standZ = Math.max(h.at[2] + 0.4 * k, 0.44 * k);
  const standX = h.at[0] - (sideIdx ? -0.09 : 0.09) * k;
  const s = createScript(figure, control, 'thermostat dial');
  if (approach > 0) s.walk([wayObj(standX, standZ + approach), wayObj(standX, standZ)], { startYaw: headObj(0, -1), endYaw: headObj(0, -1), pace: 1.0 * pace });
  else s.stand(0.45, stanceObj(standX, standZ, 0, -1));

  const reach = reachSeconds(0.54 * k, 0.98);
  const touch = s.clock + (approach > 0 ? 0.34 : reach - 0.14);
  const turnAt = touch + 0.16;
  const turnDur = Math.max(0.75, Math.abs(endA - startA) / (1.05 * pace));
  const op = {
    kind: 'custom',
    item,
    set: (v) => control.userData.api.setHandle(v),
    slot: null,
    handle: null,
    plan: { duration: turnDur, from: startA, to: endA },
    eval: (dt) => {
      if (dt <= 0) return startA;
      if (dt >= turnDur) return endA;
      const u = dt / turnDur;
      const e = u * u * u * (10 + u * (6 * u - 15));
      return startA + (endA - startA) * e;
    },
  };
  const done = s.drive(op, turnAt);

  // Pinch the fluted dial rim; handleFrame follows the ring rotation smoothly as `setHandle` turns it.
  const dialFrame = handleFrame(control, h.index);
  const grip = pinchOn(figure, dialFrame, 0.018, { kind: 'knob', follow: 0.45 });
  s.touch(sideIdx, { ...grip, from: touch, to: done + 0.16, reach, retreat: 0.85, clear: 0.05 });
  s.standUntil(done + 0.95);

  s.look(0, atObj(0, 0.03, 0).toArray());
  s.look(done + 0.35, null);
  if (depart > 0) {
    const away = stanceObj(standX, standZ + 0.14, 0, 1);
    s.steps([away], Math.max(1.95, planTurnDuration(pi) * 1.15) / pace, { count: 4, ramp: 0.45 });
    s.walk([[away.x, away.z], wayObj(standX, standZ + 0.14 + depart)], { startYaw: away.yaw, endYaw: away.yaw, pace: 1.05 * pace });
  }
  s.mark({ touch, turn: turnAt, done, from: startA, to: endA });
  return s.plan();
}
