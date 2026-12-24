/**
 * NEngine Sitting Posture Audit (`auditSitting`, `SITTING_LIMITS`)
 *
 * Inspects posed seated figures on every frame against anatomical and contact rules:
 * `LEG_FLOATS` (> 6 mm), `LEG_CRUSHED` (> 20% thigh, > 12% calf, > 6% knee/shin), `OFF_THE_SEAT` (< 5 cm behind front edge
 * or > 6 mm above seat), `FOOT_FLOATS` (> 3 mm off ground/step/rail), `CHANGE_HURRIED` (< 1.2 s),
 * `KNEE_WRONG` (> 12 deg sideways knee bend, > 60 deg out, > 30 deg in, > 90 deg shin turn),
 * and `ALL_ALIKE` (warning when half of >= 3 people in a room share way and side).
 * Reports counts via `withChecked({ frames, people, contacts })`.
 */

import * as T from '../core/three.js';
import { clamp } from '../core/math.js';
import { legJoints } from '../characters/figures.js';
import { LEG_SAMPLES, legAnglesOf, measureLegBuffers, normalizeSeat, sampleCurvedLeg, seatHipYRig } from '../characters/sitting_legs.js';
import { SITTING_WAYS } from '../characters/sitting.js';
import { poseFigures } from './motion_envelope.js';
import { withChecked } from './proof.js';

const RAD = Math.PI / 180;
const { sin, cos, max, hypot, abs, acos } = Math;

export const SITTING_LIMITS = Object.freeze({
  legFloat: 0.006, legCrush: 0.20, thighCrush: 0.20, calfCrush: 0.12, kneeShinCrush: 0.06,
  pelvisMargin: 0.050, pelvisGap: 0.006, footFloat: 0.003,
  minChangeSeconds: 1.2, kneeSideDeg: 12, thighOutDeg: 60, thighInDeg: 30, shinTurnDeg: 90,
});

export const SITTING_VIOLATION_CODES = Object.freeze([
  'LEG_FLOATS', 'LEG_CRUSHED', 'OFF_THE_SEAT', 'FOOT_FLOATS', 'CHANGE_HURRIED', 'KNEE_WRONG', 'ALL_ALIKE',
]);

const _buf0 = new Float64Array(LEG_SAMPLES * 5), _buf1 = new Float64Array(LEG_SAMPLES * 5);
const _e = new T.Euler(0, 0, 0, 'YXZ');
const _q0 = new T.Quaternion(), _q1 = new T.Quaternion(), _v0 = new T.Vector3();

function normalizePairs(figures, plans) {
  if (!figures) return [];
  const byName = !Array.isArray(figures) && !figures.root && typeof figures === 'object';
  const figs = Array.isArray(figures) ? figures.filter(Boolean) : figures.root ? [figures] : byName ? Object.values(figures).filter(Boolean) : null;
  if (!figs) throw new TypeError('auditSitting: figures must be a figure, array, or name map');
  return figs.map((fig, idx) => {
    let plan = null;
    if (Array.isArray(plans)) plan = plans[idx] || null;
    else if (plans && typeof plans === 'object') {
      plan = (plans.way && typeof plans.pose === 'function') ? (figs.length === 1 ? plans : null) : (plans[fig.name] || (byName ? Object.values(plans)[idx] : null));
    }
    return { fig, plan };
  });
}

function stageToPlaceLocal(r, p) {
  const dx = p[0] - r.x, dz = p[2] - r.z, cs = cos(r.yaw || 0), sn = sin(r.yaw || 0);
  return [dx * cs - dz * sn, p[1] - (r.y || 0), dx * sn + dz * cs];
}

/** Mediolateral ankle-to-knee hinge twist (degrees), invariant to ankle plantarflexion/dorsiflexion. */
function kneeSideBendDeg(leg, footQuatBody, kneeBendDeg) {
  if (kneeBendDeg < 8) return 0;
  let tx = leg.knee[0] - leg.hip[0], ty = leg.knee[1] - leg.hip[1], tz = leg.knee[2] - leg.hip[2];
  let sx = leg.ankle[0] - leg.knee[0], sy = leg.ankle[1] - leg.knee[1], sz = leg.ankle[2] - leg.knee[2];
  const tl = hypot(tx, ty, tz) || 1, sl = hypot(sx, sy, sz) || 1;
  tx /= tl; ty /= tl; tz /= tl; sx /= sl; sy /= sl; sz /= sl;
  let kx = ty * sz - tz * sy, ky = tz * sx - tx * sz, kz = tx * sy - ty * sx;
  const kl = hypot(kx, ky, kz);
  if (kl < 0.08) return 0;
  kx /= kl; ky /= kl; kz /= kl;
  _v0.set(1, 0, 0).applyQuaternion(footQuatBody);
  const xs = _v0.x * sx + _v0.y * sy + _v0.z * sz;
  let bx = _v0.x - xs * sx, by = _v0.y - xs * sy, bz = _v0.z - xs * sz;
  const bl = hypot(bx, by, bz);
  return bl < 0.08 ? 0 : acos(clamp(abs(kx * (bx / bl) + ky * (by / bl) + kz * (bz / bl)), 0, 1)) / RAD;
}

function activeStateAt(plan, t) {
  let way = plan?.way ?? null, side = plan?.side ?? null, changing = false;
  const list = plan?.changes || [];
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (t >= ch.at - 1e-6 && t <= ch.at + ch.take + 1e-6) changing = true;
    if (t >= ch.at + ch.take) {
      way = typeof ch.to === 'string' ? ch.to : ch.to?.way ?? way;
      side = ch.to?.side ?? side;
    }
  }
  return { way, side, changing };
}

/** Audits seated poses over a frame range (or the current posed state when no range is passed). */
export function auditSitting(figures, plans, options = {}) {
  const { evalFrame = null, start = 0, end = null, frames: givenFrames = null, fps = 60, seat: seatOverride = null, limits: limitOverrides = null } = options;
  const lim = limitOverrides ? { ...SITTING_LIMITS, ...limitOverrides } : SITTING_LIMITS;
  const pairs = normalizePairs(figures, plans);
  const frameList = Array.isArray(givenFrames) ? givenFrames.slice() : (end != null && end > start ? Array.from({ length: end - start }, (_, k) => start + k) : [0]);

  const violations = [], warnings = [], seen = new Set();
  const add = (arr, key, entry) => { if (!seen.has(key)) { seen.add(key); arr.push(entry); } };

  for (let pi = 0; pi < pairs.length; pi++) {
    const { fig, plan } = pairs[pi];
    for (const ch of plan?.changes || []) {
      if (ch.take < lim.minChangeSeconds) {
        violations.push({ code: 'CHANGE_HURRIED', id: fig.name, frame: Math.round((ch.at || 0) * fps), measured: ch.take, required: lim.minChangeSeconds, message: `${fig.name}: sitting change takes ${ch.take.toFixed(2)} s (minimum ${lim.minChangeSeconds} s).` });
      }
    }
  }

  let contacts = 0;
  const figList = pairs.map((p) => p.fig);
  const multiFrame = frameList.length > 1 || typeof evalFrame === 'function';

  for (let fi = 0; fi < frameList.length; fi++) {
    const frame = frameList[fi], t = frame / fps;
    if (typeof evalFrame === 'function') { const res = evalFrame(frame); if (res !== undefined) poseFigures(figList, res); }
    else if (multiFrame) for (let pi = 0; pi < pairs.length; pi++) if (pairs[pi].plan?.pose) pairs[pi].fig.applyPose(pairs[pi].plan.pose(t));

    const roomCounts = new Map();
    for (let pi = 0; pi < pairs.length; pi++) {
      const { fig, plan } = pairs[pi], pose = fig.pose;
      if (!pose) continue;
      fig.root.updateMatrixWorld(true);
      const scale = fig.dims.scale, fill = 0.94 + 0.06 * fig.build, legCut = fig.footwear?.legCut || null;
      const { way, side, changing } = activeStateAt(plan, t);
      const wayInfo = way ? SITTING_WAYS[way] : null;
      if (way && side) roomCounts.set(`${way}:${side}`, (roomCounts.get(`${way}:${side}`) || 0) + 1);

      const rawSeat = Array.isArray(seatOverride) ? seatOverride[pi] : (seatOverride && !seatOverride.isObject3D && seatOverride[fig.name]) || seatOverride || null;
      const seatInfo = rawSeat ? normalizeSeat(fig, rawSeat) : (plan?.legs?.seat || null);

      const j0 = legJoints(fig, pose, 0, { hip: [0, 0, 0], knee: [0, 0, 0], ankle: [0, 0, 0] });
      const j1 = legJoints(fig, pose, 1, { hip: [0, 0, 0], knee: [0, 0, 0], ankle: [0, 0, 0] });
      sampleCurvedLeg(j0, scale, fill, legCut, _buf0);
      sampleCurvedLeg(j1, scale, fill, legCut, _buf1);
      const { minGap, minRatio, maxCrush, worstLimit } = measureLegBuffers(_buf0, _buf1, 0.36);
      contacts++;

      if (wayInfo?.crossed && !changing && (plan?.legs?.rest ?? 0.8) > 0 && minGap > lim.legFloat) {
        add(violations, `${fig.name}:LEG_FLOATS:${frame}`, { code: 'LEG_FLOATS', id: fig.name, frame, measured: minGap, required: lim.legFloat, message: `${fig.name}: crossed leg floats ${(minGap * 1000).toFixed(1)} mm off the other leg at frame ${frame} (limit ${lim.legFloat * 1000} mm).` });
      }
      const crushLim = worstLimit <= 0.85 ? lim.thighCrush : worstLimit <= 0.95 ? lim.calfCrush : lim.kneeShinCrush;
      const worstCrush = max(1 - minRatio > lim.legCrush ? 1 - minRatio : 0, maxCrush > 0 ? maxCrush + (1 - worstLimit) : 0);
      if (worstCrush > crushLim || 1 - minRatio > lim.legCrush) {
        const meas = max(worstCrush, 1 - minRatio), req = worstCrush > crushLim ? crushLim : lim.legCrush;
        add(violations, `${fig.name}:LEG_CRUSHED:${frame}`, { code: 'LEG_CRUSHED', id: fig.name, frame, measured: meas, required: req, message: `${fig.name}: legs flatten by ${(meas * 100).toFixed(1)}% of their radius at frame ${frame} (limit ${(req * 100).toFixed(0)}%).` });
      }

      if (seatInfo) {
        const cs = cos(pose.root.yaw || 0), sn = sin(pose.root.yaw || 0);
        const hipLoc = stageToPlaceLocal(seatInfo.root, [pose.root.x + pose.hips.dx * cs + pose.hips.dz * sn, (pose.root.y || 0) + pose.hips.dy, pose.root.z - pose.hips.dx * sn + pose.hips.dz * cs]);
        contacts++;
        if (!seatInfo.floorOnly && !wayInfo?.floor && seatInfo.front - hipLoc[2] < lim.pelvisMargin) {
          const margin = seatInfo.front - hipLoc[2];
          add(violations, `${fig.name}:OFF_THE_SEAT:edge:${frame}`, { code: 'OFF_THE_SEAT', id: fig.name, frame, measured: margin, required: lim.pelvisMargin, message: `${fig.name}: pelvis centre is ${(margin * 100).toFixed(1)} cm behind front edge at frame ${frame} (need ${lim.pelvisMargin * 100} cm).` });
        }
        // How high the hips rest: as planned, on the drawn seat, or on a plain slab.
        const restY = plan?.legs?.seat?.hipY && !rawSeat ? plan.legs.seat.hipY : seatInfo.drawn ? seatHipYRig(fig, seatInfo, hipLoc[2] / scale) * scale : seatInfo.top + 0.102 * scale;
        const gap = hipLoc[1] - restY;
        if (way !== 'kneeling' && gap > lim.pelvisGap) {
          add(violations, `${fig.name}:OFF_THE_SEAT:gap:${frame}`, { code: 'OFF_THE_SEAT', id: fig.name, frame, measured: gap, required: lim.pelvisGap, message: `${fig.name}: pelvis hovers ${(gap * 1000).toFixed(1)} mm above seat at frame ${frame} (limit ${lim.pelvisGap * 1000} mm).` });
        }
      }

      for (let i = 0; i < 2; i++) {
        if (!(pose.feet[i]?.planted || (!changing && plan?.legs?.planted?.[i]))) continue;
        contacts++;
        const expectedY = plan?.legs?.supportY?.[i] ?? (seatInfo?.root?.y ?? 0);
        const err = abs(fig.state.feet[i].soleY - expectedY);
        if (err > lim.footFloat) {
          add(violations, `${fig.name}:FOOT_FLOATS:${i}:${frame}`, { code: 'FOOT_FLOATS', id: fig.name, frame, part: i ? 'footL' : 'footR', measured: err, required: lim.footFloat, message: `${fig.name}: ${i ? 'left' : 'right'} foot floats ${(err * 1000).toFixed(1)} mm off support at frame ${frame} (limit ${lim.footFloat * 1000} mm).` });
        }
      }

      const hipQInv = _q0.setFromEuler(_e.set(pose.hips.pitch || 0, pose.hips.yaw || 0, pose.hips.roll || 0, 'YXZ')).invert();
      for (let i = 0; i < 2; i++) {
        const j = i ? j1 : j0;
        const legLoc = { hip: stageToPlaceLocal(pose.root, j.hip), knee: stageToPlaceLocal(pose.root, j.knee), ankle: stageToPlaceLocal(pose.root, j.ankle) };
        const ang = legAnglesOf(legLoc, hipQInv, i ? 1 : -1);
        const sideBend = kneeSideBendDeg(legLoc, _q1.copy(fig.legs[i].end.quaternion), ang.bend);
        if (ang.out > lim.thighOutDeg || -ang.out > lim.thighInDeg || abs(ang.turn) > lim.shinTurnDeg || sideBend > lim.kneeSideDeg) {
          add(violations, `${fig.name}:KNEE_WRONG:${i}:${frame}`, { code: 'KNEE_WRONG', id: fig.name, frame, part: i ? 'legL' : 'legR', measured: max(sideBend, ang.out, -ang.out, abs(ang.turn)), message: `${fig.name}: ${i ? 'left' : 'right'} leg exceeds joint limits (side=${sideBend.toFixed(1)}, out=${ang.out.toFixed(1)}, turn=${ang.turn.toFixed(1)} deg) at frame ${frame}.` });
        }
      }
    }

    if (pairs.length >= 3) {
      for (const [key, count] of roomCounts.entries()) {
        if (count >= pairs.length / 2) {
          add(warnings, `ALL_ALIKE:${key}`, { code: 'ALL_ALIKE', frame, measured: count, required: pairs.length / 2, message: `${count} of ${pairs.length} seated people share "${key}" at frame ${frame}.` });
        }
      }
    }
  }

  return withChecked({ ok: violations.length === 0, violations, warnings }, { frames: frameList.length, people: pairs.length, contacts }, { name: 'auditSitting' });
}
