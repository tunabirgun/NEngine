/**
 * NEngine Window & Curtain Actions — sashes, casements, shutters, shoji screens, vents and curtains
 *
 * Every planner reads the operating record of a window (`userData.info.operation`), uses
 * `guideOperation` (`objectGuide`) to inspect stand position and reach envelope (handling crouches
 * for low sashes and refusing vents that are out of reach),
 * and returns a frozen `planInteraction` timeline played with `applyInteraction(figure, plan, frame)`.
 *
 *   planSashWindow      two-handed Georgian / Victorian sash lift or lower with knee & trunk effort
 *   planCasementWindow  mullioned casement latch turn (>= 90% before swing) then inward swing
 *   planShutters        pair of louvred shutters folded open or drawn shut with both hands
 *   planShojiWindow     sliding shoji window panel with lateral weight shift
 *   planHatchVent       mashrabiya hatch, curtain-wall top-hung vent, or clerestory hopper
 *   planCurtainDraw     two-handed drawing of a curtain pair open or closed along its brass rail
 */

import { DEG, clamp } from '../core/math.js';
import { anchorsOf } from '../library/anchors.js';
import { operationOf, planOperation } from '../library/openings.js';
import { bodyRoom, fitOperation, hingedPart, objectGuide, planPasses, untilClear } from './door_geometry.js';
import { gripFor, pinchOn, slideGrip } from './interaction_grips.js';
import { createScript, handleFrame, headingOf, reachSeconds, stageFrameOf, stance } from './interaction.js';

const GRIP_SETTLE = 0.18;
const EYE = 0.93;

const need = (ok, message) => { if (!ok) throw new RangeError(message); };

const clearance = (plan) => { const c = bodyRoom(plan); return { room: c.least, bent: c.bent, why: `${c.what} at ${c.when.toFixed(2)} s` }; };

function windowStageHelpers(figure, win) {
  const f = stageFrameOf(figure, win);
  const origin = f.point([0, 0, 0]);
  const atObj = (x, z, y = 0) => f.point([x, y, z]);
  const wayObj = (x, z) => { const p = atObj(x, z); return [p.x, p.z]; };
  const headObj = (dx, dz) => { const v = f.direction([dx, 0, dz]); return headingOf(v.x, v.z); };
  const stanceObj = (x, z, dx, dz) => { const p = atObj(x, z); return stance(p.x, p.z, headObj(dx, dz)); };
  const floorYObj = -origin.y / f.scale;
  return { f, origin, atObj, wayObj, headObj, stanceObj, floorYObj };
}

// ── Two-handed sash window lift / lower ──────────────────────────────────────

/**
 * Raises or lowers a Georgian or Victorian counterweighted sash window with both hands on its
 * brass lifts, adding knee bend and trunk drive proportional to the lift height.
 */
export function planSashWindow(figure, win, { part = 0, action = 'open', from = null, to = null, approach = 1.0, depart = 0, pace = 1 } = {}) {
  const opInfo = operationOf(win);
  const item = opInfo?.parts[part];
  need(opInfo?.type === 'sash' && item?.frame === 'slider', `planSashWindow: ${win.name} is not a sash window`);
  need(action === 'open' || action === 'close', `planSashWindow: action must be 'open' or 'close' (got ${action})`);
  need(item.handles.length >= 2, `planSashWindow: ${win.name} lower sash needs two lifts`);

  const k = figure.scale;
  const { f, origin, atObj, wayObj, headObj, stanceObj, floorYObj } = windowStageHelpers(figure, win);
  const slider = anchorsOf(win).slider[item.index];
  const opening = action === 'open';
  const startV = clamp(from ?? (opening ? 0 : slider.max * 0.82), 0, slider.max);
  const endV = clamp(to ?? (opening ? slider.max * 0.82 : 0), 0, slider.max);
  need(Math.abs(endV - startV) > 0.02, `planSashWindow: travel from ${startV.toFixed(2)} to ${endV.toFixed(2)} m is too small`);

  // Inspect reach at both ends via `guideOperation`.
  const g = objectGuide(figure, win, { part, action, from: startV, to: endV, pace, through: false, floor: floorYObj });
  const rightH = item.handles.reduce((a, b) => (b.at[0] > a.at[0] ? b : a));
  const leftH = item.handles.find((h) => h !== rightH);

  // Stand squarely facing the window just back from the interior sill stool.
  const frontZ = Math.max(rightH.at[2], 0.14);
  const standZ = frontZ + 0.36 * k;
  const lowY = (rightH.at[1] + Math.min(startV, endV)) * f.scale + origin.y;
  const highY = (rightH.at[1] + Math.max(startV, endV)) * f.scale + origin.y;
  const lowBend = !g.reach.ok || lowY < 0.88 * k;
  const crouchDrop = lowBend ? clamp((0.92 * k - lowY) * 0.65, 0.08 * k, 0.36 * k) : 0.05 * k;
  const bowLean = lowBend ? clamp((1.0 * k - lowY) * 0.6, 0.14, 0.44) : 0.1;

  const s = createScript(figure, win, opening ? 'sash lift' : 'sash lower');
  if (approach > 0) s.walk([wayObj(0, standZ + approach), wayObj(0, standZ)], { startYaw: headObj(0, -1), endYaw: headObj(0, -1), pace: 1.0 * pace });
  else s.stand(0.45, stanceObj(0, standZ, 0, -1));

  const reach = reachSeconds(0.55 * k + crouchDrop * 0.3, 0.82);
  const touch = s.clock + reach - (approach > 0 ? 0.38 : 0.14);
  const op = planOperation(win, { part, action, from: startV, to: endV, pace });
  const t0 = touch + GRIP_SETTLE;
  const done = s.drive(op, t0);
  const span = Math.max(0.6, done - t0);

  // Palm facing upward to push under the lifts when opening, or downward onto the rail when lowering.
  const palmDir = opening ? [0, 1, 0] : [0, -1, 0];
  const gripR = gripFor(figure, win, rightH.index, 0, { palm: palmDir });
  const gripL = gripFor(figure, win, leftH.index, 1, { palm: palmDir });
  const endY = opening ? highY : lowY;
  const retreat = Math.max(0.92, endY > 0.8 * figure.dims.height ? 1.28 : 0.92);
  s.touch(0, { ...gripR, from: touch, to: done + 0.14, reach, retreat, clear: 0.05 });
  s.touch(1, { ...gripL, from: touch + 0.03, to: done + 0.14, reach, retreat, clear: 0.05 });

  // Whole-body lift: knees bend to load the sash at the bottom, then extend smoothly as the sash rises
  // (or rise slightly to take the high sash and settle as it lowers).
  if (opening) {
    const load = [touch - 0.85, t0 - 0.02, t0 + span * 0.28, done + 0.18];
    s.bend('sink', crouchDrop / k, load);
    s.bend('bow', bowLean * 0.52, load);
    s.bend('pitch', bowLean * 0.48, load);
    s.bend('ahead', 0.04, [t0 - 0.25, t0 + span * 0.4, done - 0.1, done + 0.4]);
  } else {
    const settle = [t0 + span * 0.15, done - 0.08, done + 0.15, done + 0.95];
    s.bend('sink', crouchDrop / k, settle);
    s.bend('bow', bowLean * 0.5, settle);
    s.bend('pitch', bowLean * 0.46, settle);
  }
  s.standUntil(done + 0.14 + retreat);

  const midY = (lowY + highY) * 0.5 - origin.y;
  s.look(0, atObj(0, frontZ, midY / f.scale).toArray());
  s.look(touch - reach - 0.25, gripR.frame);
  s.look(done + 0.25, atObj(0, -1.8, (EYE * figure.dims.height - origin.y) / f.scale).toArray());
  s.look(done + 0.75, null);
  if (depart > 0) {
    const away = stanceObj(0, standZ + 0.15, 0, 1);
    s.steps([away], 1.95 / pace, { count: 4, ramp: 0.45 });
    s.walk([[away.x, away.z], wayObj(0, standZ + 0.15 + depart)], { startYaw: away.yaw, endYaw: away.yaw, pace: 1.05 * pace });
  }
  s.mark({ touch, start: t0, done, from: startV, to: endV });
  return s.plan();
}

// ── Casement window (latch turn + swing) ─────────────────────────────────────

/**
 * Unlatches a mullioned casement window (turning its iron latch >= 90% before the leaf moves)
 * and swings it open or closed while stepping clear of the inward-swinging casement arc.
 */
export function planCasementWindow(figure, win, { part = 0, action = 'open', from = null, to = null, approach = 1.0, depart = 0, pace = 1 } = {}) {
  const opInfo = operationOf(win);
  const item = opInfo?.parts[part];
  need(opInfo?.type === 'casement' && item?.frame === 'hinge', `planCasementWindow: ${win.name} part ${part} is not a hinged casement`);
  need(action === 'open' || action === 'close', `planCasementWindow: action must be 'open' or 'close' (got ${action})`);

  const d = hingedPart(figure, win, part);
  const h = d.pull || d.push;
  need(h, `planCasementWindow: ${win.name} part ${part} has no handle`);
  const opening = action === 'open';
  const openLimit = Math.min(d.hinge.max, (opening ? to : from) ?? 72 * DEG);
  const startA = opening ? (from ?? 0) : openLimit;
  const endA = opening ? openLimit : (to ?? 0);

  return untilClear((extra) => {
    const k = figure.scale;
    // Hinge-side hand (`h.trail`: left hand for left casement, right hand for right casement)
    // keeps the working shoulder on the pull side of the inward-swinging casement.
    const lead = h.trail;
    const s = createScript(figure, win, opening ? 'casement open' : 'casement close');

    const pullSpot = (q, offN, offR) => {
      const ha = h.a * Math.cos(q) - h.n * Math.sin(q);
      const hn = h.a * Math.sin(q) + h.n * Math.cos(q);
      const nx = -Math.sin(q);
      const nz = Math.cos(q);
      const rx = Math.cos(q);
      const rz = Math.sin(q);
      const p = [ha + nx * offN + rx * offR, hn + nz * offN + rz * offR];
      const minR = d.w + (0.27 + 0.025 * extra) * k;
      const r = Math.hypot(p[0], p[1]);
      if (r < minR) { p[0] *= minR / r; p[1] *= minR / r; }
      return p;
    };

    // Stand offset toward the hinge-clear side at the start so opening/closing takes one pair (2 steps)
    // of 0.35..0.52 m while arm reach and a gentle trunk turn follow the sash at real hand speed.
    const closedSt = [h.a - 0.18 * k, h.n + (0.54 + 0.02 * extra) * k];
    const openSt = pullSpot(openLimit, (0.37 + 0.025 * extra) * k, Math.max(0.02 * k, d.w - h.a + 0.02 * k));
    // No further apart than one pair of steps: arm and trunk do the rest.
    const apart = Math.hypot(openSt[0] - closedSt[0], openSt[1] - closedSt[1]);
    if (apart > 0.53 * k) for (const j of [0, 1]) closedSt[j] = openSt[j] + ((closedSt[j] - openSt[j]) * 0.53 * k) / apart;
    const s0 = opening ? closedSt : openSt;
    const s1 = opening ? openSt : closedSt;

    if (approach > 0) s.walk([d.way(s0[0], s0[1] + approach), d.way(...s0)], { startYaw: d.heading(0, -1), endYaw: d.heading(0.06, -1), pace: 1.0 * pace });
    else s.stand(0.45, d.stance(...s0, 0.06, -1));

    const reach = reachSeconds(0.54 * k, 0.92);
    const touch = s.clock + reach - (approach > 0 ? 0.42 : 0.16);
    const opSpec = { part, action, from: startA, to: endA, pace };
    let op = planOperation(win, opSpec);
    const t0 = touch + GRIP_SETTLE;
    const start = t0 + (op.plan.start ?? 0);

    // Step aside/back starting at or just before the sash swings; feet follow the leaf in 2 real steps.
    s.standUntil(Math.max(s.clock, start - 0.18));
    const moveDist = Math.hypot(s1[0] - s0[0], s1[1] - s0[1]);
    const swingDur = op.plan.duration - (op.plan.start ?? 0);
    const moveDur = Math.max(1.55, swingDur + 0.14, moveDist / (0.50 * k)) / Math.sqrt(pace);
    const stepEnd = s.steps([d.stance(...s1, -0.04, -1)], moveDur, { count: 2, first: lead, ramp: 0.48 });
    op = fitOperation(win, opSpec, op, stepEnd - start - 0.14);
    const done = s.drive(op, t0);

    const release = d.item.latch?.release ?? 0;
    const highLatch = h.y > figure.dims.height * 0.72;
    const grip = gripFor(figure, win, h.index, lead, { turns: opening && h.sign && !highLatch ? -0.35 * h.sign * release : 0, follow: highLatch ? 0.45 : undefined });
    const away = d.at(-0.2, 0.98, 0).sub(d.at(0, 0, 0)).normalize().toArray();
    s.touch(lead, { ...grip, from: touch, to: done + 0.12, reach, retreat: 0.92 + 0.05 * extra, clear: 0.08, leaveAway: away });
    s.standUntil(Math.max(s.clock, done + 0.85));

    s.look(0, d.at(h.a, 0, h.y).toArray());
    s.look(touch - reach - 0.25, grip.frame);
    s.look(done + 0.25, opening ? d.at(d.w * 0.5, -1.8, EYE * figure.dims.height).toArray() : null);
    if (depart > 0) {
      const awaySt = d.stance(s1[0], s1[1] + 0.14, 0, 1);
      s.steps([awaySt], 2.0 / pace, { count: 4, ramp: 0.45 });
      s.walk([[awaySt.x, awaySt.z], d.way(s1[0], s1[1] + 0.14 + depart)], { startYaw: awaySt.yaw, endYaw: awaySt.yaw, pace: 1.05 * pace });
    }
    s.mark({ touch, turn: t0, start, done });
    const plan = s.plan();
    return { plan, ...clearance(plan) };
  });
}

// ── Louvred shutters (two leaves folded back / drawn shut) ───────────────────

/**
 * Opens or closes a pair of interior louvred shutters (`shutters`). When folding wide (> 64 deg),
 * folds each shutter back cleanly in turn (left then right) with a natural side step so both
 * shoulders stay strictly on the clear side of each leaf and even a 1.55 m figure reaches the
 * full 135 deg fold effortlessly.
 */
export function planShutters(figure, win, { action = 'open', from = null, to = null, approach = 1.0, depart = 0, pace = 1 } = {}) {
  const opInfo = operationOf(win);
  need(opInfo?.type === 'shutters' && opInfo.parts.length >= 2, `planShutters: ${win.name} is not a pair of shutters`);
  need(action === 'open' || action === 'close', `planShutters: action must be 'open' or 'close' (got ${action})`);

  const d0 = hingedPart(figure, win, 0);
  const d1 = hingedPart(figure, win, 1);
  const h0 = d0.pull;
  const h1 = d1.pull;
  need(h0 && h1 && d0.push && d1.push, `planShutters: ${win.name} shutters need handles on both faces`);

  const opening = action === 'open';
  const maxAngle = Math.min(d0.hinge.max, d1.hinge.max);
  const openLimit = clamp((opening ? to : from) ?? 120 * DEG, 35 * DEG, Math.min(maxAngle, 148 * DEG));
  const startA = opening ? (from ?? 0) : openLimit;
  const endA = opening ? openLimit : (to ?? 0);

  const { f, origin, atObj, wayObj, headObj, stanceObj } = windowStageHelpers(figure, win);
  const hingeZ = Math.abs(d0.hinge.origin[2]) / f.scale;
  const leafW = Math.max(d0.w, d1.w) / f.scale;
  const k = figure.scale;
  const armLen = (figure.arms[0].l1 + figure.arms[0].l2) / f.scale;

  // Fold one shutter leaf completely from `a0` to `a1` using its pull ring up to 72 deg and its
  // inner push-face ring beyond 72 deg, computing stances directly off each face normal so all
  // heights (1.55..1.89 m) and sill heights (floor-mounted or y = 0.9 m) reach comfortably clear.
  const doLeaf = (s, d, partIdx, extra, ops, isFirst, pushClear = 0.05) => {
    const sx = d.hinge.origin[0] < 0 ? -1 : 1; // -1 left shutter, +1 right shutter
    const pullHand = sx < 0 ? 1 : 0; // outer/hinge-side hand pulls front ring (shoulder on pull side)
    const pushHand = 1 - pullHand; // inner/centre-side hand folds inner push-face ring (shoulder on push side)
    const hx = d.hinge.origin[0] / f.scale;
    const hPull = d.pull;
    const hPush = d.push;
    const gPull = gripFor(figure, win, hPull.index, pullHand, {});
    const gPush = gripFor(figure, win, hPush.index, pushHand, {});
    const awayPull = f.direction([sx * 0.25, 0.08, 0.96]).toArray();
    const awayPullOpen = f.direction([sx * 0.88, -0.1, 0.46]).toArray();
    const awayPush = f.direction([-sx * 0.55, -0.32, 0.77]).toArray();

    // Vertical reach budget: gentle knee flex when a shutter sits near the floor (`y = 0`), zero at sill height (`y = 0.9`).
    const shYBase = 0.818 * figure.dims.height;
    const effArm = armLen + 0.065 * k / f.scale;
    const lowGap = 0.86 * k - hPull.y;
    const sinkAmt = lowGap > 0.04 ? clamp((lowGap * 0.36) / k, 0.04, 0.12) : 0;
    const dy = (hPull.y - (shYBase - sinkAmt * k * 0.92)) / f.scale;
    const highShutter = hPull.y > shYBase + 0.05;
    const hReach = Math.sqrt(Math.max(0.08, (0.9 * effArm) ** 2 - dy * dy));
    // Stay inside horizontal arm reach so short figures never lunge their torso into the leaf.
    const standOff = clamp(hReach * 0.88, 0.30 * k, 0.43 * k) + 0.015 * extra;
    const maxOff = Math.min(0.45 * k, hReach * 0.96);

    // Exact handle position and outward face normal in object XZ at leaf angle `q`.
    const rHandle = Math.abs(hPull.a / f.scale);
    const tVec = (q) => [-sx * Math.cos(q), Math.sin(q)];
    const nPull = (q) => [sx * Math.sin(q), Math.cos(q)];
    const nPush = (q) => [-sx * Math.sin(q), -Math.cos(q)];
    const hPos = (q) => {
      const [tx, tz] = tVec(q);
      return [hx + tx * rHandle, hingeZ + tz * rHandle];
    };

    const midA = 72 * DEG;
    const twoStage = openLimit > 78 * DEG;

    const lowPad = lowGap > 0.04 ? 0.06 * k : 0;
    const closedOff = Math.min(maxOff + 0.08 * k + lowPad, Math.max(0.45 * k + lowPad, standOff + 0.06 * k));
    const closedX = hx - sx * (leafW * (opening ? 0.48 : 0.44));
    const closedZ = hingeZ + Math.abs(hPull.n / f.scale) + closedOff + 0.015 * extra;

    const [pHx, pHz] = hPos(midA);
    const [pNx, pNz] = nPull(midA);
    const [pTx, pTz] = tVec(midA);
    const peakOff = Math.min(maxOff, Math.max(0.35 * k, standOff));
    const peakX = pHx + pNx * peakOff + pTx * (0.04 * k);
    const peakZ = pHz + pNz * peakOff + pTz * (0.08 * k) + 0.015 * extra;
    const peakFaceX = -sx * 0.36;
    const peakFaceZ = -0.93;

    const [mNx, mNz] = nPush(midA);
    const midOff = Math.min(maxOff, Math.max(0.36 * k, standOff + 0.02 * k));
    const pushMidX = pHx + mNx * midOff + pTx * (0.14 * k);
    const pushMidZ = Math.max(hingeZ + leafW + 0.22 * k, pHz + mNz * midOff + pTz * (0.20 * k)) + 0.015 * extra;

    // Place the working (`pushHand`) shoulder square along the push-face normal so the arm never
    // reaches diagonally across the torso or grazes the folded leaf edge.
    const [fHx, fHz] = hPos(openLimit);
    const [fNx, fNz] = nPush(openLimit);
    const foldFaceX = sx * 0.28;
    const foldFaceZ = -0.96;
    // Right vector for facing `(foldFaceX, foldFaceZ)` is `(-foldFaceZ, foldFaceX)`.
    const shSide = pushHand === 0 ? 1 : -1;
    const shOffX = shSide * (-foldFaceZ) * (0.165 * k);
    const shOffZ = shSide * foldFaceX * (0.165 * k);
    const foldOff = Math.min(maxOff + lowPad, Math.max(0.34 * k + lowPad, standOff * 0.92));
    const foldX = fHx + fNx * foldOff - shOffX;
    const foldZ = Math.max(hingeZ + 0.44 * k + lowPad, fHz + fNz * foldOff - shOffZ);

    const moveTo = (x, z, dx, dz) => {
      if (isFirst && s.clock < 1e-6) {
        if (approach > 0) s.walk([wayObj(x, z + approach), wayObj(x, z)], { startYaw: headObj(0, -1), endYaw: headObj(dx, dz), pace: 1.0 * pace });
        else s.stand(0.45, stanceObj(x, z, dx, dz));
      } else {
        const cur = s.at;
        const p = atObj(x, z);
        const dist = Math.hypot(p.x - cur.x, p.z - cur.z);
        const dur = (Math.max(1.25, dist / (0.48 * k)) * (1 + 0.05 * extra)) / Math.sqrt(pace);
        s.steps([stanceObj(x, z, dx, dz)], dur, { count: 2, first: pullHand, ramp: 0.48 });
      }
      isFirst = false;
    };

    const addBend = (fromT, toT, retT) => {
      if (sinkAmt > 0.01) {
        const w = [fromT - 0.85, fromT - 0.05, toT + retT * 0.52, toT + retT + 0.25];
        s.bend('sink', sinkAmt, w);
      }
    };

    const reach = reachSeconds(0.55 * k, highShutter ? 1.48 : 1.02) + 0.05 * extra;
    const ret1 = highShutter ? 1.48 : 0.90;
    const ret2 = highShutter ? 1.65 : 0.96;
    const reach2 = (highShutter ? 1.52 : 1.06) + 0.05 * extra;
    if (!isFirst && !opening) {
      // Step around the front of the second open shutter in calm two-step moves.
      const clearZ = Math.max(peakZ, pushMidZ) + 0.14;
      const dstX = twoStage ? foldX : peakX;
      moveTo(0, clearZ, 0, -1);
      moveTo(dstX, clearZ, 0, -1);
    }
    const driveStep = (opSpec, tStart, prePad, target, minDur, first) => {
      let op = planOperation(win, opSpec);
      s.standUntil(Math.max(s.clock, tStart - Math.max(prePad, 0.16)));
      const baseDur = Math.max(minDur, op.plan.duration + 0.08) / Math.sqrt(pace);
      const stepEnd = s.steps([target], baseDur, { count: 2, first, ramp: 0.46 });
      op = fitOperation(win, opSpec, op, stepEnd - tStart - (op.plan.start ?? 0) - 0.08);
      const done = s.drive(op, tStart);
      ops.push([op, tStart]);
      return done;
    };

    if (opening) {
      moveTo(closedX, closedZ, 0, -1);
      const touch1 = s.clock + (s.clock < 1.2 ? reach - 0.14 : 0.16);
      const t1 = touch1 + GRIP_SETTLE;
      const to1 = twoStage ? midA : endA;
      const done1 = driveStep({ part: partIdx, action: 'open', from: startA, to: to1, pace: 0.92 * pace }, t1, 0.14, stanceObj(peakX, peakZ, peakFaceX, peakFaceZ), 1.48, pullHand);
      s.touch(pullHand, { ...gPull, from: touch1, to: done1 + 0.06, reach, retreat: ret1, clear: 0.08, leaveAway: awayPullOpen });
      addBend(touch1, done1 + 0.06, ret1);

      if (twoStage) {
        s.standUntil(Math.max(s.clock, done1 + 0.06 + 0.28 * ret1));
        moveTo(pushMidX, pushMidZ, sx * 0.35, -0.94);
        const touch2 = s.clock + 0.16;
        const t2 = touch2 + 0.14;
        const done2 = driveStep({ part: partIdx, action: 'open', from: midA, to: endA, pace: 0.90 * pace }, t2, 0.12, stanceObj(foldX, foldZ, foldFaceX, foldFaceZ), 1.50, pushHand);
        s.touch(pushHand, { ...gPush, from: touch2, to: done2 + 0.08, reach: reach2, retreat: ret2, clear: pushClear, reachAway: awayPush, leaveAway: awayPush });
        addBend(touch2, done2 + 0.08, ret2);
        s.standUntil(Math.max(s.clock, done2 + 0.08 + 0.34 * ret2));
      } else {
        s.standUntil(Math.max(s.clock, done1 + 0.06 + ret1));
      }
    } else if (twoStage) {
      moveTo(foldX, foldZ, foldFaceX, foldFaceZ);
      const touch1 = s.clock + (s.clock < 1.2 ? reach2 - 0.14 : 0.16);
      const t1 = touch1 + GRIP_SETTLE;
      const done1 = driveStep({ part: partIdx, action: 'close', from: startA, to: midA, pace: 0.90 * pace }, t1, 0.14, stanceObj(pushMidX, pushMidZ, sx * 0.35, -0.94), 1.50, pushHand);
      s.touch(pushHand, { ...gPush, from: touch1, to: done1 + 0.06, reach: reach2, retreat: ret2, clear: pushClear, reachAway: awayPush, leaveAway: awayPush });
      addBend(touch1, done1 + 0.06, ret2);

      s.standUntil(Math.max(s.clock, done1 + 0.06 + 0.28 * ret2));
      moveTo(peakX, peakZ, peakFaceX, peakFaceZ);
      const touch2 = s.clock + 0.16;
      const t2 = touch2 + 0.14;
      const done2 = driveStep({ part: partIdx, action: 'close', from: midA, to: endA, pace: 0.92 * pace }, t2, 0.12, stanceObj(closedX, closedZ, 0, -1), 1.48, pullHand);
      s.touch(pullHand, { ...gPull, from: touch2, to: done2 + 0.08, reach, retreat: ret1, clear: 0.11, reachAway: awayPullOpen, leaveAway: awayPull });
      addBend(touch2, done2 + 0.08, ret1);
      s.standUntil(Math.max(s.clock, done2 + 0.08 + 0.34 * ret1));
    } else {
      moveTo(peakX, peakZ, peakFaceX, peakFaceZ);
      const touch1 = s.clock + (s.clock < 1.2 ? reach - 0.14 : 0.16);
      const t1 = touch1 + GRIP_SETTLE;
      const done1 = driveStep({ part: partIdx, action: 'close', from: startA, to: endA, pace: 0.92 * pace }, t1, 0.14, stanceObj(closedX, closedZ, 0, -1), 1.48, pullHand);
      s.touch(pullHand, { ...gPull, from: touch1, to: done1 + 0.08, reach, retreat: ret1, clear: 0.11, reachAway: awayPullOpen, leaveAway: awayPull });
      addBend(touch1, done1 + 0.08, ret1);
      s.standUntil(Math.max(s.clock, done1 + 0.08 + ret1));
    }
  };

  // Take the smallest push-hand retreat clearance at which the leaf is free so build 1.0 stays at 0.05.
  let best = null;
  let lastErr = null;
  for (const pushClear of [0.05, 0.065, 0.08]) {
    try {
      const rooms = new Map();
      const plan = untilClear((extra) => {
        const s = createScript(figure, win, opening ? 'shutters open' : 'shutters close');
        const ops0 = [];
        const ops1 = [];
        // When closing, leave leaf 1 held at `startA` until its turn; when opening, leave leaf 1 at `startA` until its turn.
        doLeaf(s, d0, 0, extra, ops0, true, pushClear);
        doLeaf(s, d1, 1, extra, ops1, false, pushClear);
        const done = s.clock;
        s.stand(0.75);
        s.look(0, atObj(0, hingeZ, (h0.y - origin.y) / f.scale).toArray());
        s.look(done - 0.3, opening ? atObj(0, -1.8, (EYE * figure.dims.height - origin.y) / f.scale).toArray() : null);
        if (depart > 0) {
          const cur = s.at;
          const backP = f.direction([0, 0, 1]);
          const awaySt = stance(cur.x + backP.x * 0.14, cur.z + backP.z * 0.14, headObj(0, 1));
          s.steps([awaySt], 2.0 / pace, { count: 4, ramp: 0.45 });
          s.walk([[awaySt.x, awaySt.z], [awaySt.x + backP.x * depart, awaySt.z + backP.z * depart]], { startYaw: awaySt.yaw, endYaw: awaySt.yaw, pace: 1.05 * pace });
        }
        s.mark({ done, openLimit });
        const made = s.plan();
        const c = clearance(made);
        rooms.set(made, c.room);
        return { plan: made, ...c };
      });
      const room = rooms.get(plan);
      const free = room > 0.014 || (room > 0 && planPasses(plan, ['BODY_IN_SWEEP']));
      if (free) return plan;
      if (!best || room > best.room) best = { plan, room };
    } catch (err) {
      lastErr = err;
    }
  }
  if (best) return best.plan;
  throw lastErr;
}

// ── Sliding shoji window screen ──────────────────────────────────────────────

/**
 * Slides one panel of a shoji window (`shoji_screen`) open or closed with a lateral step and
 * gentle knee/trunk bend when mounted at a traditional low sill.
 */
export function planShojiWindow(figure, win, { part = 0, action = 'open', from = null, to = null, approach = 1.0, depart = 0, pace = 1 } = {}) {
  const opInfo = operationOf(win);
  const item = opInfo?.parts[part];
  need(opInfo?.type === 'sliding' && item?.frame === 'slider', `planShojiWindow: ${win.name} part ${part} is not a sliding window panel`);
  need(action === 'open' || action === 'close', `planShojiWindow: action must be 'open' or 'close' (got ${action})`);

  const slider = anchorsOf(win).slider[item.index];
  const h = item.handles[0];
  need(h, `planShojiWindow: ${win.name} panel ${part} has no pull`);
  const opening = action === 'open';
  const startV = clamp(from ?? (opening ? 0 : slider.max), 0, slider.max);
  const endV = clamp(to ?? (opening ? slider.max : 0), 0, slider.max);
  const alongX = Math.sign(item.joint.along[0]) || 1;
  const moveDir = opening ? alongX : -alongX;
  const lead = moveDir > 0 ? 1 : 0; // left hand pushes right across front, or right hand pulls right

  const k = figure.scale;
  const { f, origin, atObj, wayObj, headObj, stanceObj } = windowStageHelpers(figure, win);
  const hxStart = h.at[0] + alongX * startV;
  const hxEnd = h.at[0] + alongX * endV;
  const standZ = h.at[2] + 0.44 * k;
  const pullY = h.at[1] * f.scale + origin.y;
  const lowBend = pullY < 0.92 * k;
  const drop = lowBend ? clamp((0.94 * k - pullY) * 0.52, 0.06 * k, 0.24 * k) : 0;
  const bow = lowBend ? clamp((1.0 * k - pullY) * 0.45, 0.08, 0.3) : 0;

  const s = createScript(figure, win, opening ? 'shoji window open' : 'shoji window close');
  const s0X = hxStart + moveDir * 0.2 * k;
  const s1X = hxEnd - moveDir * 0.21 * k;
  if (approach > 0) s.walk([wayObj(s0X, standZ + approach), wayObj(s0X, standZ)], { startYaw: headObj(0, -1), endYaw: headObj(0, -1), pace: 1.0 * pace });
  else s.stand(0.45, stanceObj(s0X, standZ, 0, -1));

  const reach = reachSeconds(0.54 * k, 0.76);
  const touch = s.clock + reach - (approach > 0 ? 0.4 : 0.15);
  const opSpec = { part, action, from: startV, to: endV, pace };
  let op = planOperation(win, opSpec);
  const t0 = touch + GRIP_SETTLE;

  const slideDist = Math.abs(s1X - s0X);
  s.standUntil(Math.max(s.clock, t0 - 0.04));
  if (slideDist > 0.05) {
    const dur = Math.max(1.5, op.plan.duration + 0.16, slideDist / (0.58 * k)) / Math.sqrt(pace);
    const stepEnd = s.steps([stanceObj(s1X, standZ, moveDir * 0.18, -1)], dur, { count: Math.max(3, Math.ceil(slideDist / (0.28 * k))), first: lead, ramp: 0.48 });
    op = fitOperation(win, opSpec, op, stepEnd - t0 - 0.16);
  }
  const done = s.drive(op, t0);
  const grip = slideGrip(figure, win, h.index, lead);
  s.touch(lead, { ...grip, from: touch, to: done + 0.12, reach, retreat: 0.78, clear: 0.05 });
  s.standUntil(Math.max(s.clock, done + 0.9));

  if (drop > 0.01) {
    const bendWin = [touch - 0.75, touch - 0.04, done + 0.14, done + 0.95];
    s.bend('sink', drop / k, bendWin);
    s.bend('bow', bow * 0.95, bendWin);
    s.bend('pitch', bow * 0.95, bendWin);
  }
  s.look(0, atObj(hxStart, h.at[2], h.at[1]).toArray());
  s.look(touch - reach - 0.25, grip.frame);
  s.look(done + 0.25, null);
  if (depart > 0) {
    const awaySt = stanceObj(s1X, standZ + 0.14, 0, 1);
    s.steps([awaySt], 2.0 / pace, { count: 4, ramp: 0.45 });
    s.walk([[awaySt.x, awaySt.z], wayObj(s1X, standZ + 0.14 + depart)], { startYaw: awaySt.yaw, endYaw: awaySt.yaw, pace: 1.05 * pace });
  }
  s.mark({ touch, start: t0, done });
  return s.plan();
}

// ── Hatch, curtain-wall vent, and clerestory hopper ──────────────────────────

/**
 * Operates a mashrabiya hatch, curtain-wall top-hung vent (turning its latch lever before pushing
 * outward), or clerestory sill-hung hopper. Throws when `guideOperation` finds the handle out of
 * reach, as on a high clerestory: working one takes a pole or a step, which is not modelled.
 */
export function planHatchVent(figure, win, { part = 0, action = 'open', from = null, to = null, approach = 1.0, depart = 0, pace = 1 } = {}) {
  const opInfo = operationOf(win);
  const item = opInfo?.parts[part];
  need(item && item.frame === 'hinge', `planHatchVent: ${win.name} part ${part} is not a hinged hatch or vent`);
  need(action === 'open' || action === 'close', `planHatchVent: action must be 'open' or 'close' (got ${action})`);

  const opening = action === 'open';
  const hinge = anchorsOf(win).hinge[item.index];
  const h = item.handles[0];
  need(h, `planHatchVent: ${win.name} part ${part} has no handle`);

  const k = figure.scale;
  const { f, origin, atObj, wayObj, headObj, stanceObj, floorYObj } = windowStageHelpers(figure, win);
  const openLimit = Math.min(hinge.max, (opening ? to : from) ?? hinge.max * 0.85);
  const startA = opening ? (from ?? 0) : openLimit;
  const endA = opening ? openLimit : (to ?? 0);

  const g = objectGuide(figure, win, { part, action, from: startA, to: endA, pace, through: false, floor: floorYObj });
  // Account for any projecting interior ledge (e.g. curtain-wall convector ledge at z = 0.285).
  const ledgeZ = (win.userData.info?.solids || []).reduce((m, b) => Math.max(m, b.z1 ?? 0), 0);
  const handleWorldY = h.at[1] * f.scale + origin.y;
  const maxDirectY = figure.dims.height * 1.12;
  const needsPole = !g.reach.ok || handleWorldY > maxDirectY;

  const s = createScript(figure, win, opening ? 'hatch vent open' : 'hatch vent close');
  const op = planOperation(win, { part, action, from: startA, to: endA, pace });

  need(!needsPole, `planHatchVent: ${win.name} part ${part} is ${(handleWorldY - maxDirectY > 0 ? 'above' : 'outside')} the reach of ${figure.name}; it needs a pole or a step`);

  // Direct reach (mashrabiya hatch, low clerestory, or reachable vent).
  const lead = 0; // right hand
  const highDirect = handleWorldY > 1.48 * k;
  const standZ = Math.max(ledgeZ + 0.24 * k, h.at[2] + (highDirect ? 0.44 : 0.38) * k) + (opening ? 0 : Math.max(0, Math.sign(hinge.z[2])) * item.joint.width * Math.abs(Math.sin(endA) - Math.sin(startA)));
  const standX = h.at[0] - 0.08 * k;
  if (approach > 0) s.walk([wayObj(standX, standZ + approach), wayObj(standX, standZ)], { startYaw: headObj(0, -1), endYaw: headObj(0, -1), pace: 1.0 * pace });
  else s.stand(0.45, stanceObj(standX, standZ, 0, -1));

  const reach = reachSeconds(0.56 * k, highDirect ? 1.56 : 0.8);
  const retreat = highDirect ? 1.78 : 0.82;
  const touch = s.clock + reach - (approach > 0 ? 0.38 : 0.14);
  const t0 = touch + GRIP_SETTLE;
  const start = t0 + (op.plan.start ?? 0);
  const done = s.drive(op, t0);

  const grip = gripFor(figure, win, h.index, lead, {});
  s.touch(lead, { ...grip, from: touch, to: done + 0.12, reach, retreat, clear: 0.06 });
  if (opening) s.bend('pitch', 0.08, [start - 0.2, start + 0.25, done, done + 0.5]);
  // A flap that tilts into the room comes at the face, so the feet give way before it.
  const inward = Math.sign(hinge.z[2]) > 0 ? item.joint.width * Math.abs(Math.sin(endA) - Math.sin(startA)) : 0;
  const endZ = standZ + (opening ? 1 : -1) * inward;
  if (inward > 0.05) {
    s.standUntil(Math.max(s.clock, start - 0.15));
    s.steps([stanceObj(standX, endZ, 0, -1)], Math.max(1, done - start + 0.1), { count: 2, first: opening ? lead : 1 - lead, ramp: 0.45 });
  }
  s.standUntil(done + 0.12 + retreat);

  s.look(0, atObj(h.at[0], h.at[2], h.at[1]).toArray());
  s.look(touch - reach - 0.25, grip.frame);
  s.look(done + 0.3, null);
  if (depart > 0) {
    const awaySt = stanceObj(standX, endZ + 0.14, 0, 1);
    s.steps([awaySt], 2.0 / pace, { count: 4, ramp: 0.45 });
    s.walk([[awaySt.x, awaySt.z], wayObj(standX, endZ + 0.14 + depart)], { startYaw: awaySt.yaw, endYaw: awaySt.yaw, pace: 1.05 * pace });
  }
  s.mark({ touch, turn: t0, start, done });
  return s.plan();
}

// ── Drawing a curtain open or closed ─────────────────────────────────────────

/**
 * Draws a pair of curtains (`curtain`) smoothly open or closed with both hands gripping the
 * inner cloth edges along the brass rail.
 */
export function planCurtainDraw(figure, curtain, { action = 'open', from = null, to = null, approach = 1.0, depart = 0, pace = 1 } = {}) {
  const opInfo = operationOf(curtain);
  need(opInfo?.type === 'curtain' && opInfo.parts.length >= 2, `planCurtainDraw: ${curtain.name} is not a curtain pair`);
  need(action === 'open' || action === 'close', `planCurtainDraw: action must be 'open' or 'close' (got ${action})`);

  const opening = action === 'open';
  const leftPart = opInfo.parts[0];
  const rightPart = opInfo.parts[1];
  const sliderL = anchorsOf(curtain).slider[leftPart.index];
  const sliderR = anchorsOf(curtain).slider[rightPart.index];
  const k = figure.scale;
  const { f, origin, atObj, wayObj, headObj, stanceObj } = windowStageHelpers(figure, curtain);

  // Limit simultaneous two-handed sweep to comfortable bilateral arm span (or user-specified travel).
  const maxBilateral = Math.min(sliderL.max, sliderR.max, (0.64 * k) / f.scale);
  const startV = clamp(from ?? (opening ? 0 : maxBilateral), 0, Math.min(sliderL.max, sliderR.max));
  const endV = clamp(to ?? (opening ? maxBilateral : 0), 0, Math.min(sliderL.max, sliderR.max));

  const hL = leftPart.handles[0];
  const hR = rightPart.handles[0];
  const edgeZ = Math.max(hL.at[2], hR.at[2], 0.145);
  const standZ = edgeZ + 0.42 * k;

  const s = createScript(figure, curtain, opening ? 'curtain open' : 'curtain close');
  if (approach > 0) s.walk([wayObj(0, standZ + approach), wayObj(0, standZ)], { startYaw: headObj(0, -1), endYaw: headObj(0, -1), pace: 1.0 * pace });
  else s.stand(0.45, stanceObj(0, standZ, 0, -1));

  const reach = reachSeconds(0.54 * k, 0.9);
  const touch = s.clock + reach - (approach > 0 ? 0.38 : 0.14);
  const opL = planOperation(curtain, { part: 0, action, from: startV, to: endV, pace });
  const opR = planOperation(curtain, { part: 1, action, from: startV, to: endV, pace });
  const t0 = touch + GRIP_SETTLE;
  const done = Math.max(s.drive(opL, t0), s.drive(opR, t0));

  // Facing -Z toward the curtain, right hand (0) takes the +X (`rightPart`) fold and left hand (1) takes -X (`leftPart`).
  const frameR = handleFrame(curtain, hR.index);
  const frameL = handleFrame(curtain, hL.index);
  const pinchR = pinchOn(figure, frameR, 0.024, { kind: 'knob', follow: 0.45 });
  const pinchL = pinchOn(figure, frameL, 0.024, { kind: 'knob', follow: 0.45 });
  s.touch(0, { ...pinchR, from: touch, to: done + 0.12, reach, retreat: 0.85, clear: 0.06 });
  s.touch(1, { ...pinchL, from: touch + 0.03, to: done + 0.12, reach, retreat: 0.85, clear: 0.06 });

  // Subtle step-back as the curtains part wide to open the light cleanly.
  if (opening) {
    s.standUntil(Math.max(s.clock, t0 + 0.1));
    s.steps([stanceObj(0, standZ + 0.12 * k, 0, -1)], Math.max(1.3, done - t0), { count: 2, ramp: 0.46 });
  }
  s.standUntil(done + 0.95);

  const gazeY = hL.at[1];
  s.look(0, atObj(0, edgeZ, gazeY).toArray());
  s.look(done + 0.2, opening ? atObj(0, -1.8, (EYE * figure.dims.height - origin.y) / f.scale).toArray() : null);
  if (depart > 0) {
    const curZ = opening ? standZ + 0.12 * k : standZ;
    const awaySt = stanceObj(0, curZ + 0.14, 0, 1);
    s.steps([awaySt], 2.0 / pace, { count: 4, ramp: 0.45 });
    s.walk([[awaySt.x, awaySt.z], wayObj(0, curZ + 0.14 + depart)], { startYaw: awaySt.yaw, endYaw: awaySt.yaw, pace: 1.05 * pace });
  }
  s.mark({ touch, start: t0, done, from: startV, to: endV });
  return s.plan();
}
