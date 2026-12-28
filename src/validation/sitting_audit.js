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
import { clamp, lerp } from '../core/math.js';
import { legJoints } from '../characters/figures.js';
import { LEG_SAMPLES, effectiveHemOf, hasApronOf, legAnglesOf, measureLegBuffers, normalizeSeat, sampleCurvedLeg, seatHipYRig } from '../characters/sitting_legs.js';
import { SITTING_WAYS, toCloth } from '../characters/sitting.js';
import { distSegmentSegmentSq } from './geometry.js';
import { poseFigures } from './motion_envelope.js';
import { withChecked } from './proof.js';

const RAD = Math.PI / 180;
const { sin, cos, min, max, hypot, abs, acos, sqrt } = Math;

export const SITTING_LIMITS = Object.freeze({
  legFloat: 0.006, legCrush: 0.20, thighCrush: 0.20, calfCrush: 0.12, kneeShinCrush: 0.06,
  pelvisMargin: 0.050, pelvisGap: 0.006, footFloat: 0.003, handFloat: 0.006,
  minChangeSeconds: 1.2, minSwitchPause: 0.20, kneeSideDeg: 12, thighOutDeg: 60, thighInDeg: 30, shinTurnDeg: 90,
});

export const SITTING_VIOLATION_CODES = Object.freeze([
  'LEG_FLOATS', 'LEG_CRUSHED', 'OFF_THE_SEAT', 'FOOT_FLOATS', 'SEATED_HAND_FLOAT', 'CHANGE_HURRIED', 'KNEE_WRONG', 'ALL_ALIKE',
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

function distPointCurve(px, py, pz, buf, maxQ = 2) {
  let best = Infinity;
  for (let n = 0; n < LEG_SAMPLES - 1; n++) {
    const o0 = n * 5, o1 = (n + 1) * 5;
    if (buf[o0 + 4] > maxQ) break;
    const ax = buf[o0], ay = buf[o0 + 1], az = buf[o0 + 2];
    const ux = buf[o1] - ax, uy = buf[o1 + 1] - ay, uz = buf[o1 + 2] - az;
    const l2 = ux * ux + uy * uy + uz * uz;
    const t = l2 > 1e-12 ? clamp(((px - ax) * ux + (py - ay) * uy + (pz - az) * uz) / l2, 0, 1) : 0;
    const r = buf[o0 + 3] + (buf[o1 + 3] - buf[o0 + 3]) * t;
    const d = hypot(px - (ax + ux * t), py - (ay + uy * t), pz - (az + uz * t)) - r;
    if (d < best) best = d;
  }
  return best;
}

const _vh = new T.Vector3();
const _tri = new T.Triangle(), _tc = new T.Vector3(), _ta = new T.Vector3(), _tb = new T.Vector3(), _td = new T.Vector3();
const _elW = new T.Vector3(), _wrW = new T.Vector3();

function sleeveMeshFor(fig, handIdx) {
  if (!fig.garments?.parts) return null;
  let seen = 0;
  for (const m of fig.garments.parts) {
    if (!m?.isMesh || !m.visible || !/\.sleeve$/i.test(m.name || '')) continue;
    if (seen === handIdx) return m;
    seen++;
  }
  return null;
}

/** Collects world-space vertices of hand skin + distal forearm/sleeve (`0` right, `1` left) for drawn-surface support distance. */
function sampleLimbWorldPoints(fig, handIdx, includeElbow = false) {
  const pts = [];
  const arm = fig.arms?.[handIdx];
  if (!arm) return pts;
  arm.joint.getWorldPosition(_elW);
  arm.end.getWorldPosition(_wrW);
  const fx = _wrW.x - _elW.x, fy = _wrW.y - _elW.y, fz = _wrW.z - _elW.z;
  const fLenSq = max(1e-6, fx * fx + fy * fy + fz * fz);
  const maxForearmR = 0.095 * fig.dims.scale;

  // 1) All hand skin vertices (palm + fingers).
  arm.rig?.root?.traverse((o) => {
    if (!o.isMesh || !o.visible) return;
    const pos = o.geometry?.attributes?.position;
    if (!pos || !pos.count) return;
    o.updateWorldMatrix(true, false);
    const step = max(1, Math.floor(pos.count / 48));
    for (let k = 0; k < pos.count; k += step) {
      _vh.fromBufferAttribute(pos, k).applyMatrix4(o.matrixWorld);
      pts.push(_vh.x, _vh.y, _vh.z);
    }
  });

  // 2) Forearm mesh (simple figures) or distal forearm sleeve (continuous garments), strictly past the elbow (never shoulder!).
  const elbowR2 = (0.11 * fig.dims.scale) ** 2;
  const collectForearm = (m, stride) => {
    if (!m?.isMesh || !m.visible) return;
    const pos = m.geometry?.attributes?.position;
    if (!pos || !pos.count) return;
    m.updateWorldMatrix(true, false);
    // Use odd/prime stride so cylindrical sleeve rings never alias onto only the upper face.
    for (let k = 0; k < pos.count; k += stride) {
      _vh.fromBufferAttribute(pos, k).applyMatrix4(m.matrixWorld);
      if (includeElbow) {
        const ex = _vh.x - _elW.x, ey = _vh.y - _elW.y, ez = _vh.z - _elW.z;
        if (ex * ex + ey * ey + ez * ez <= elbowR2) { pts.push(_vh.x, _vh.y, _vh.z); continue; }
      }
      const t = ((_vh.x - _elW.x) * fx + (_vh.y - _elW.y) * fy + (_vh.z - _elW.z) * fz) / fLenSq;
      if (t < -0.05 || t > 1.05) continue;
      const dx = _vh.x - (_elW.x + fx * t), dy = _vh.y - (_elW.y + fy * t), dz = _vh.z - (_elW.z + fz * t);
      if (dx * dx + dy * dy + dz * dz > maxForearmR * maxForearmR) continue;
      pts.push(_vh.x, _vh.y, _vh.z);
    }
  };
  arm.lower?.traverse((o) => collectForearm(o, 5));
  if (includeElbow) arm.upper?.traverse((o) => collectForearm(o, 7));
  const sleeve = sleeveMeshFor(fig, handIdx);
  if (sleeve) collectForearm(sleeve, 7);
  return pts;
}

/** Exact minimum Euclidean distance (m) from world points `pts` to all triangles of `meshes` overlapping `pts` AABB + `pad`. */
function minDistPointsToMeshes(pts, meshes, pad = 0.08) {
  if (!pts.length || !meshes.length) return Infinity;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let k = 0; k < pts.length; k += 3) {
    const x = pts[k], y = pts[k + 1], z = pts[k + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  x0 -= pad; y0 -= pad; z0 -= pad; x1 += pad; y1 += pad; z1 += pad;

  let bestSq = Infinity;
  for (let mi = 0; mi < meshes.length; mi++) {
    const entry = meshes[mi];
    const m = entry.mesh || entry;
    const isDynamic = Boolean(entry.dynamic);
    if (!m?.isMesh || !m.visible) continue;
    const g = m.geometry, pos = g?.attributes?.position;
    if (!pos || !pos.count) continue;
    m.updateWorldMatrix(true, false);
    const mw = m.matrixWorld;
    // Never trust cached boundingBox on deformed continuous garment meshes!
    if (!isDynamic) {
      if (!g.boundingBox) g.computeBoundingBox();
      const bb = g.boundingBox;
      if (bb) {
        let mx0 = Infinity, my0 = Infinity, mz0 = Infinity, mx1 = -Infinity, my1 = -Infinity, mz1 = -Infinity;
        for (let c = 0; c < 8; c++) {
          _vh.set(c & 1 ? bb.max.x : bb.min.x, c & 2 ? bb.max.y : bb.min.y, c & 4 ? bb.max.z : bb.min.z).applyMatrix4(mw);
          if (_vh.x < mx0) mx0 = _vh.x; if (_vh.x > mx1) mx1 = _vh.x;
          if (_vh.y < my0) my0 = _vh.y; if (_vh.y > my1) my1 = _vh.y;
          if (_vh.z < mz0) mz0 = _vh.z; if (_vh.z > mz1) mz1 = _vh.z;
        }
        if (mx1 < x0 || mx0 > x1 || my1 < y0 || my0 > y1 || mz1 < z0 || mz0 > z1) continue;
      }
    }
    const idx = g.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      _ta.fromBufferAttribute(pos, i0).applyMatrix4(mw);
      _tb.fromBufferAttribute(pos, i1).applyMatrix4(mw);
      _td.fromBufferAttribute(pos, i2).applyMatrix4(mw);
      if (max(_ta.x, _tb.x, _td.x) < x0 || min(_ta.x, _tb.x, _td.x) > x1) continue;
      if (max(_ta.y, _tb.y, _td.y) < y0 || min(_ta.y, _tb.y, _td.y) > y1) continue;
      if (max(_ta.z, _tb.z, _td.z) < z0 || min(_ta.z, _tb.z, _td.z) > z1) continue;
      _tri.set(_ta, _tb, _td);
      for (let k = 0; k < pts.length; k += 3) {
        _vh.set(pts[k], pts[k + 1], pts[k + 2]);
        _tri.closestPointToPoint(_vh, _tc);
        const dSq = _tc.distanceToSquared(_vh);
        if (dSq < bestSq) {
          bestSq = dSq;
          if (bestSq <= 1e-6) return 0;
        }
      }
    }
  }
  return sqrt(bestSq);
}

/** Collects drawn physical support meshes for seated hands: legs/trousers, lap cloth (coat/apron below waist), and seat piece. */
function collectSupportMeshes(fig, seatInfo) {
  const meshes = [];
  for (let i = 0; i < 2; i++) {
    fig.legs?.[i]?.upper?.traverse((o) => { if (o.isMesh && o.visible) meshes.push({ mesh: o, dynamic: false }); });
    fig.legs?.[i]?.lower?.traverse((o) => { if (o.isMesh && o.visible) meshes.push({ mesh: o, dynamic: false }); });
  }
  if (fig.garments?.parts) {
    for (const m of fig.garments.parts) {
      if (!m?.isMesh || !m.visible) continue;
      if (/sleeve|collar|lapel|button/i.test(m.name || '')) continue;
      meshes.push({ mesh: m, dynamic: true });
    }
  }
  if (seatInfo?.piece) {
    seatInfo.piece.updateWorldMatrix(true, true);
    seatInfo.piece.traverse((o) => { if (o.isMesh && o.visible) meshes.push({ mesh: o, dynamic: false }); });
  }
  return meshes;
}

/** Measures signed air gap (m) of actual drawn hand/forearm `i` to drawn legs/lap/cloth/armrests/floor. */
function directHandSupportGap(fig, pose, seatInfo, way, wayInfo, buf0, buf1, scale, i, handPts, supportMeshes) {
  let best = minDistPointsToMeshes(handPts, supportMeshes, 0.08 * scale);
  if (best <= 0.002 * scale) return best;

  // Fallback for synthetic/non-piece seats (e.g., slab/kerb/floor descriptors without a 3D piece mesh).
  if (seatInfo?.root) {
    const armRests = seatInfo.armRests || [];
    for (let ai = 0; ai < armRests.length; ai++) {
      const ar = armRests[ai];
      if (!ar) continue;
      const halfArm = (ar.width || 0.05) * 0.95 + 0.05 * scale;
      for (let k = 0; k < handPts.length; k += 3) {
        const pl = stageToPlaceLocal(seatInfo.root, [handPts[k], handPts[k + 1], handPts[k + 2]]);
        const pTop = ar.topAt ? ar.topAt(pl[2]) : (abs(pl[2] - ar.z) <= (ar.depth || 0.24) * 0.6 ? ar.y : null);
        if (pTop != null && abs(pl[0] - (ar.xAt ? ar.xAt(pl[2]) : ar.x)) <= halfArm) {
          best = min(best, max(0, pl[1] - pTop));
        }
      }
    }
    if (way === 'arm_back' && seatInfo.backTop) {
      const bt = seatInfo.backTop;
      for (let k = 0; k < handPts.length; k += 3) {
        const pl = stageToPlaceLocal(seatInfo.root, [handPts[k], handPts[k + 1], handPts[k + 2]]);
        if (abs(pl[2] - bt.z) <= 0.26 * scale) best = min(best, abs(pl[1] - bt.y));
      }
    }
    if (wayInfo?.floor || seatInfo.floorOnly || seatInfo.top <= 0.14) {
      const floorY = (seatInfo.root.y || 0) + seatInfo.top;
      for (let k = 0; k < handPts.length; k += 3) {
        best = min(best, max(0, handPts[k + 1] - floorY));
      }
    }
  }
  return best;
}

/**
 * Measures the drawn-surface support gap (m) for each seated resting hand `[right, left]`.
 * Returns `[gapR, gapL]` where `0` means flush contact (or non-resting/active hand).
 * Used both by `auditSitting()` (`SEATED_HAND_FLOAT`) and `planSitting()` (`clearPose()`).
 */
export function measureSeatedHandGaps(fig, seatInfo, way, side, pose, handLim = SITTING_LIMITS.handFloat * (fig?.dims?.scale || 1)) {
  if (!fig?.arms || !pose?.hands) return [0, 0];
  const scale = fig.dims.scale;
  const wayInfo = way ? SITTING_WAYS[way] : null;
  const resting = [0, 1].map((i) => {
    const h = pose.hands?.[i];
    if (!h || !h.pos) return false;
    if (h.grip || h.gripAnchor || pose.gripTargets?.some((g) => g?.hand === i)) return false;
    return Boolean(h.hold || h.quat);
  });
  const supportMeshes = (resting[0] || resting[1]) ? collectSupportMeshes(fig, seatInfo) : [];
  const handPts = [null, null];
  const gaps = [0, 0];
  const sideIdx = side === 'left' ? 1 : 0;
  for (let i = 0; i < 2; i++) {
    if (!resting[i]) continue;
    handPts[i] = sampleLimbWorldPoints(fig, i, way === 'knee_up' && i === sideIdx);
    gaps[i] = directHandSupportGap(fig, pose, seatInfo, way, wayInfo, _buf0, _buf1, scale, i, handPts[i], supportMeshes);
  }
  for (let i = 0; i < 2; i++) {
    if (!resting[i] || gaps[i] <= handLim) continue;
    const o = 1 - i;
    if (!resting[o] || gaps[o] > handLim) continue;
    const otherMeshes = [];
    fig.arms?.[o]?.rig?.root?.traverse((m) => { if (m.isMesh && m.visible) otherMeshes.push({ mesh: m, dynamic: false }); });
    fig.arms?.[o]?.lower?.traverse((m) => { if (m.isMesh && m.visible) otherMeshes.push({ mesh: m, dynamic: false }); });
    const otherSleeve = sleeveMeshFor(fig, o);
    if (otherSleeve) otherMeshes.push({ mesh: otherSleeve, dynamic: true });
    gaps[i] = min(gaps[i], minDistPointsToMeshes(handPts[i], otherMeshes, 0.08 * scale));
  }
  return gaps;
}

function activeStateAt(plan, t) {
  if (typeof plan?.stateAt === 'function') {
    const st = plan.stateAt(t);
    return { way: st.way ?? null, side: st.side ?? null, changing: Boolean(st.changing), legs: st.legs || plan?.legs || null };
  }
  let way = plan?.way ?? null, side = plan?.side ?? null, changing = false, legs = plan?.legs || null;
  const list = plan?.changes || [];
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (t >= ch.at - 1e-6 && t <= ch.at + ch.take + 1e-6) changing = true;
    if (t >= ch.at + ch.take) {
      way = typeof ch.to === 'string' ? ch.to : ch.to?.way ?? way;
      side = ch.to?.side ?? side;
      if (ch.legs) legs = ch.legs;
    }
  }
  return { way, side, changing, legs };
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
    let curWay = plan?.way ?? null, curSide = plan?.side ?? null;
    let lastCrossSide = curWay && SITTING_WAYS[curWay]?.crossed ? curSide : null;
    let uncrossedAt = -Infinity;
    for (const ch of plan?.changes || []) {
      const toWay = typeof ch.to === 'string' ? ch.to : ch.to?.way ?? curWay;
      const toSide = ch.to?.side ?? curSide;
      if (ch.take < lim.minChangeSeconds) {
        violations.push({ code: 'CHANGE_HURRIED', id: fig.name, frame: Math.round((ch.at || 0) * fps), measured: ch.take, required: lim.minChangeSeconds, message: `${fig.name}: sitting change takes ${ch.take.toFixed(2)} s (minimum ${lim.minChangeSeconds} s).` });
      }
      const fromCrossed = Boolean(curWay && SITTING_WAYS[curWay]?.crossed);
      const toCrossed = Boolean(toWay && SITTING_WAYS[toWay]?.crossed);
      if (fromCrossed && toCrossed && curSide && toSide && curSide !== toSide && !SITTING_WAYS[curWay]?.floor) {
        violations.push({ code: 'CHANGE_HURRIED', id: fig.name, frame: Math.round((ch.at || 0) * fps), measured: 0, required: lim.minSwitchPause, message: `${fig.name}: switches crossed leg directly from ${curSide} to ${toSide} without pausing with both feet down (${lim.minSwitchPause} s minimum).` });
      } else if (!fromCrossed && toCrossed && lastCrossSide && toSide && lastCrossSide !== toSide && Number.isFinite(uncrossedAt)) {
        const pause = (ch.at || 0) - uncrossedAt;
        if (pause < lim.minSwitchPause - 1e-6) {
          violations.push({ code: 'CHANGE_HURRIED', id: fig.name, frame: Math.round((ch.at || 0) * fps), measured: pause, required: lim.minSwitchPause, message: `${fig.name}: pauses only ${pause.toFixed(2)} s with both feet down before switching crossed leg (minimum ${lim.minSwitchPause} s).` });
        }
      }
      if (fromCrossed && !toCrossed) {
        lastCrossSide = curSide;
        uncrossedAt = (ch.at || 0) + (ch.take || 0);
      } else if (toCrossed) {
        lastCrossSide = toSide;
        uncrossedAt = -Infinity;
      }
      curWay = toWay;
      curSide = toSide;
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
      const { way, side, changing, legs: activeLegs } = activeStateAt(plan, t);
      const wayInfo = way ? SITTING_WAYS[way] : null;
      if (way && side) roomCounts.set(`${way}:${side}`, (roomCounts.get(`${way}:${side}`) || 0) + 1);

      const rawSeat = Array.isArray(seatOverride) ? seatOverride[pi] : (seatOverride && !seatOverride.isObject3D && seatOverride[fig.name]) || seatOverride || null;
      const seatInfo = rawSeat ? normalizeSeat(fig, rawSeat) : (activeLegs?.seat || plan?.legs?.seat || null);

      const j0 = legJoints(fig, pose, 0, { hip: [0, 0, 0], knee: [0, 0, 0], ankle: [0, 0, 0] });
      const j1 = legJoints(fig, pose, 1, { hip: [0, 0, 0], knee: [0, 0, 0], ankle: [0, 0, 0] });
      sampleCurvedLeg(j0, scale, fill, legCut, _buf0);
      sampleCurvedLeg(j1, scale, fill, legCut, _buf1);
      const { minGap, minRatio, maxCrush, worstLimit } = measureLegBuffers(_buf0, _buf1, 0.36);
      contacts++;

      if (wayInfo?.crossed && !changing && (activeLegs?.rest ?? 0.8) > 0 && minGap > lim.legFloat) {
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
        const plannedHipY = activeLegs?.seat?.hipY ?? plan?.legs?.seat?.hipY;
        const restY = plannedHipY && !rawSeat && !changing ? plannedHipY : seatInfo.drawn ? seatHipYRig(fig, seatInfo, hipLoc[2] / scale) * scale : seatInfo.top + 0.102 * scale;
        const gap = hipLoc[1] - restY;
        if (way !== 'kneeling' && gap > lim.pelvisGap) {
          add(violations, `${fig.name}:OFF_THE_SEAT:gap:${frame}`, { code: 'OFF_THE_SEAT', id: fig.name, frame, measured: gap, required: lim.pelvisGap, message: `${fig.name}: pelvis hovers ${(gap * 1000).toFixed(1)} mm above seat at frame ${frame} (limit ${lim.pelvisGap * 1000} mm).` });
        }
      }

      for (let i = 0; i < 2; i++) {
        if (!(pose.feet[i]?.planted || (!changing && activeLegs?.planted?.[i]))) continue;
        contacts++;
        const expectedY = activeLegs?.supportY?.[i] ?? plan?.legs?.supportY?.[i] ?? (seatInfo?.root?.y ?? 0);
        const err = abs(fig.state.feet[i].soleY - expectedY);
        if (err > lim.footFloat) {
          add(violations, `${fig.name}:FOOT_FLOATS:${i}:${frame}`, { code: 'FOOT_FLOATS', id: fig.name, frame, part: i ? 'footL' : 'footR', measured: err, required: lim.footFloat, message: `${fig.name}: ${i ? 'left' : 'right'} foot floats ${(err * 1000).toFixed(1)} mm off support at frame ${frame} (limit ${lim.footFloat * 1000} mm).` });
        }
      }

      // Seated hand-support check: resting hands (not mid-change, not holding a prop, not gesturing)
      // must rest within `lim.handFloat` (6 mm) of thighs/lap, an armrest surface, backrest, floor, or the other supported hand.
      if (!changing) {
        const resting = [0, 1].map((i) => {
          const h = pose.hands?.[i];
          if (!h || !h.pos) return false;
          if (h.grip || h.gripAnchor || pose.gripTargets?.some((g) => g?.hand === i)) return false;
          return Boolean(h.hold || h.quat || plan?.hands?.[i]);
        });
        const supportMeshes = (resting[0] || resting[1]) ? collectSupportMeshes(fig, seatInfo) : [];
        const handPts = [null, null];
        const gaps = [Infinity, Infinity];
        const sideIdx = side === 'left' ? 1 : 0;
        for (let i = 0; i < 2; i++) {
          if (!resting[i]) continue;
          handPts[i] = sampleLimbWorldPoints(fig, i, way === 'knee_up' && i === sideIdx);
          gaps[i] = directHandSupportGap(fig, pose, seatInfo, way, wayInfo, _buf0, _buf1, scale, i, handPts[i], supportMeshes);
        }
        const handLim = lim.handFloat * scale;
        // Second pass: a hand resting on top of the other supported hand/wrist/forearm (folded lap, wrist rest, clasped knee).
        for (let i = 0; i < 2; i++) {
          if (!resting[i] || gaps[i] <= handLim) continue;
          const o = 1 - i;
          if (!resting[o] || gaps[o] > handLim) continue;
          const otherMeshes = [];
          fig.arms?.[o]?.rig?.root?.traverse((m) => { if (m.isMesh && m.visible) otherMeshes.push({ mesh: m, dynamic: false }); });
          fig.arms?.[o]?.lower?.traverse((m) => { if (m.isMesh && m.visible) otherMeshes.push({ mesh: m, dynamic: false }); });
          const otherSleeve = sleeveMeshFor(fig, o);
          if (otherSleeve) otherMeshes.push({ mesh: otherSleeve, dynamic: true });
          const onOther = minDistPointsToMeshes(handPts[i], otherMeshes, 0.08 * scale);
          gaps[i] = min(gaps[i], onOther);
        }
        for (let i = 0; i < 2; i++) {
          if (!resting[i]) continue;
          contacts++;
          if (gaps[i] > handLim) {
            add(violations, `${fig.name}:SEATED_HAND_FLOAT:${i}:${frame}`, {
              code: 'SEATED_HAND_FLOAT',
              id: fig.name,
              frame,
              part: i ? 'handL' : 'handR',
              measured: gaps[i],
              required: handLim,
              message: `${fig.name}: ${i ? 'left' : 'right'} resting hand floats ${(gaps[i] * 1000).toFixed(1)} mm above lap/armrest at frame ${frame} (limit ${(handLim * 1000).toFixed(0)} mm).`,
            });
          }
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
