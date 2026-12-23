/**
 * NEngine Arm Posture Audit (Pure CPU)
 *
 * Speed limits and contact checks accept an arm that is solved correctly and still looks wrong: an
 * elbow drawn in before the trunk while the forearm goes back out ("inside out"), an elbow level
 * with the shoulder although the hand hangs, an elbow behind the back, or an upper arm winged out.
 * This gate reads the solved rig in world and ribcage axes and reports those.
 *
 * Angles describe the upper arm: `abduction` is its angle out of the sagittal plane, `flexion`
 * forward and up, `extension` back; 0 hangs along the trunk. `across` is how far the elbow lies on
 * the inner side of its own shoulder and `inside` how deep its centre sits in the trunk, in metres
 * at 1.768 m. `drawnIn` and `goesOut` measure elbow and wrist along the line through both
 * shoulders in half shoulder widths; `level` is elbow minus shoulder height along world up,
 * `raised` wrist minus elbow height along the trunk, and `behind` how far the elbow lies behind the
 * shoulder along chest axes, all in metres at 1.768 m.
 */

import * as T from '../core/three.js';
import { withChecked } from '../validation/proof.js';

const DEG = Math.PI / 180;
// ELBOW_LEVEL measures elbow height along world vertical, so it only applies to an upright trunk:
// forward bends from ~34 deg with arms along the trunk and lying postures exceed 30 deg.
const TILT_LIMIT_DEG = 30;
const COS_TILT_LIMIT = Math.cos(TILT_LIMIT_DEG * DEG);

/**
 * Limits for quiet everyday use. `across` is no longer in the defaults (a chin touch reaches 7 to
 * 14 cm, a page turn 18 cm, sweeping 8 cm), though still measured in `peak` and checked when passed
 * in `limits`. Any limit set to `Infinity` switches its rule off.
 */
export const ARM_POSTURE_LIMITS = Object.freeze({
  abduction: 48, // deg: hanging or resting upper arm stays within about 45 deg of the trunk
  flexion: 75, // deg: quiet everyday forward lift
  extension: 52, // deg: shoulder extension ends near 60 deg
  inside: 0, // m at 1.768 m: elbow centre outside lumbar/thoracic trunk capsules
  drawnIn: 0.45, // half shoulder widths: waist is about 0.8 of the half width, an elbow 0.25 thick
  goesOut: 0.25, // half shoulder widths: forearm returning outside the elbow again
  level: -0.05, // m at 1.768 m: judged fault at 0; accepted table poses reach -0.075 for seconds and -0.044 for 0.2 s
  raised: 0.03, // m at 1.768 m: hand at the ear or mouth reaches >= 0.16 and is fine
  behind: 0.24, // m at 1.768 m: matches TALK_LIMITS.elbowBehind; smoothing a shirt reaches 0.23
  seconds: 0.25, // s: duration ELBOW_LEVEL and ELBOW_BEHIND must hold to count as a fault
});

const MEASURES = Object.freeze([
  'across', 'abduction', 'flexion', 'extension', 'inside',
  'drawnIn', 'goesOut', 'level', 'raised', 'behind',
]);
const SINGLE_MEASURES = Object.freeze(['abduction', 'flexion', 'extension', 'inside']);

const _q = new T.Quaternion();
const _s = new T.Vector3();
const _e = new T.Vector3();
const _w = new T.Vector3();
const _p = new T.Vector3();
const _a = new T.Vector3();
const _b = new T.Vector3();
const _sc = new T.Vector3();

const px = (p) => (Array.isArray(p) ? p[0] : p.x);
const py = (p) => (Array.isArray(p) ? p[1] : p.y);
const pz = (p) => (Array.isArray(p) ? p[2] : p.z);

function depthInCapsule(p, a, b, r) {
  _b.sub(a);
  const t = Math.min(1, Math.max(0, _p.copy(p).sub(a).dot(_b) / _b.lengthSq()));
  return r - _p.copy(p).sub(a).addScaledVector(_b, -t).length();
}

function worldScaleOf(figure) {
  figure.root.getWorldScale(_sc);
  const ax = Math.abs(_sc.x), ay = Math.abs(_sc.y), az = Math.abs(_sc.z);
  const maxS = Math.max(ax, ay, az);
  if (!(maxS > 1e-12) || Math.max(Math.abs(ax - ay), Math.abs(ay - az), Math.abs(ax - az)) > 1e-6 * maxS) {
    throw new RangeError(`readArmPosture: the figure needs a parent scaled evenly, got (${_sc.x.toFixed(4)}, ${_sc.y.toFixed(4)}, ${_sc.z.toFixed(4)})`);
  }
  return Math.abs(ax - 1) < 1e-12 ? figure.dims.scale : figure.dims.scale * ax;
}

function isTrunkTilted(figure) {
  figure.thoracic.getWorldQuaternion(_q);
  // Y-component of thoracic +Y rotated into world space equals cos(tilt from world vertical).
  return 1 - 2 * (_q.x * _q.x + _q.z * _q.z) < COS_TILT_LIMIT;
}

/**
 * Projects `elbow` and `wrist` onto the 3D line through `shoulder` and `other`, in half shoulder
 * widths: `drawnIn` is 0 at the own shoulder and 1 at the midline; `goesOut` is how far the wrist
 * lies outside the elbow again (negative when the hand reaches further in). Matches the horizontal
 * projection identically when both shoulders are level and stays valid when lying on a side.
 * Accepts `{ x, y, z }` vectors or `[x, y, z]` arrays.
 */
export function elbowLine(shoulder, other, elbow, wrist, out = {}) {
  const sx = px(shoulder), sy = py(shoulder), sz = pz(shoulder);
  const ox = px(other), oy = py(other), oz = pz(other);
  const ax = (sx - ox) * 0.5, ay = (sy - oy) * 0.5, az = (sz - oz) * 0.5;
  const a2 = ax * ax + ay * ay + az * az;
  if (!(a2 > 1e-12)) {
    out.drawnIn = 0;
    out.goesOut = 0;
    return out;
  }
  const mx = (sx + ox) * 0.5, my = (sy + oy) * 0.5, mz = (sz + oz) * 0.5;
  const eLine = ((px(elbow) - mx) * ax + (py(elbow) - my) * ay + (pz(elbow) - mz) * az) / a2;
  const wLine = ((px(wrist) - mx) * ax + (py(wrist) - my) * ay + (pz(wrist) - mz) * az) / a2;
  out.drawnIn = 1 - eLine;
  out.goesOut = wLine - eLine;
  return out;
}

/** Upper-arm measures of one side (0 right, 1 left) of the pose the figure now holds. */
export function readArmPosture(figure, hand, out = {}) {
  if (hand !== 0 && hand !== 1) throw new RangeError(`Expected hand index 0 (right) or 1 (left), got ${String(hand)}`);
  figure.root.updateWorldMatrix(true, true);
  const s = worldScaleOf(figure), side = hand ? 1 : -1, arm = figure.arms[hand];
  const toRibs = figure.thoracic.getWorldQuaternion(_q).invert();
  arm.start.getWorldPosition(_s);
  arm.joint.getWorldPosition(_e);
  arm.end.getWorldPosition(_w);
  const level = (_e.y - _s.y) / s;
  const raised = _w.sub(_e).applyQuaternion(toRibs).divideScalar(s).y;
  let inside = -Infinity;
  for (const [bone, y0, y1, r] of [[figure.lumbar, -0.01, 0.18, 0.106], [figure.thoracic, 0.04, 0.24, 0.122]]) {
    bone.localToWorld(_a.set(0, y0, 0));
    bone.localToWorld(_b.set(0, y1, 0));
    inside = Math.max(inside, depthInCapsule(_e, _a, _b, r * s) / s);
  }
  const v = _e.sub(_s).applyQuaternion(toRibs).divideScalar(s);
  // Three.js Matrix4.decompose() absorbs negative determinant into scale.x, flipping local X in toRibs.
  if (figure.thoracic.matrixWorld.determinant() < 0) v.x = -v.x;
  const outward = v.x * side;
  out.across = Math.max(0, -outward);
  out.abduction = Math.max(0, Math.asin(Math.min(1, outward / v.length())) / DEG);
  out.flexion = Math.max(0, Math.atan2(v.z, -v.y) / DEG);
  out.extension = Math.max(0, Math.atan2(-v.z, -v.y) / DEG);
  out.inside = inside;
  const h = figure.state.hands;
  elbowLine(h[hand].shoulder, h[1 - hand].shoulder, h[hand].elbow, h[hand].wrist, out);
  out.level = level;
  out.raised = raised;
  out.behind = -v.z;
  return out;
}

function singleMessage(side, key, measured, limit, frame) {
  if (key === 'inside') return `${side} elbow sits ${(measured * 100).toFixed(1)} cm inside the trunk at frame ${frame}`;
  if (key === 'across') return `${side} elbow lies ${(measured * 100).toFixed(1)} cm across its shoulder at frame ${frame}`;
  return `${side} upper arm ${key} reaches ${measured.toFixed(1)} deg (limit ${limit} deg) at frame ${frame}`;
}

function stepRun(open, active, frame, value, aux, flush) {
  if (active) {
    if (!open) return { start: frame, end: frame, worst: value, aux };
    open.end = frame;
    if (value > open.worst) {
      open.worst = value;
      open.aux = aux;
    }
    return open;
  }
  if (open) flush(open);
  return null;
}

/**
 * Audits the arms over frames `[start, end]`. `evalFrame(frame)` returns the figure pose or applies
 * it. `hands` picks the arms, `limits` overrides single limits for a task, `step` defaults to 1,
 * and `fps` (default 60) converts `limits.seconds` for duration rules. Returns
 * `{ ok, violations, warnings, peak, checked }` through `withChecked()`.
 */
export function auditArmPosture(figure, evalFrame, start, end, { hands = [0, 1], limits = {}, step = 1, fps = 60 } = {}) {
  if (!(end >= start) || !(step > 0) || !(fps > 0)) {
    throw new RangeError('Expected end >= start, a positive step and a positive fps');
  }
  if (!Array.isArray(hands)) throw new TypeError('Expected hands to be an array of arm indices (0 or 1)');
  const sideList = [];
  for (const h of hands) {
    if (h !== 0 && h !== 1) throw new RangeError(`Expected hand index 0 (right) or 1 (left), got ${String(h)}`);
    if (!sideList.includes(h)) sideList.push(h);
  }
  const L = { ...ARM_POSTURE_LIMITS, ...limits };
  const figName = figure.name || 'figure';
  const now = {};
  const violations = [];
  const warnings = [];
  const peak = [0, 1].map(() => Object.fromEntries(MEASURES.map((k) => [k, { value: -Infinity, frame: null }])));
  const runs = [0, 1].map(() => ({ insideOut: null, level: null, behind: null }));
  const minSpan = L.seconds * fps - 1e-9;
  const longEnough = (run) => (L.seconds <= 0 || run.end > run.start) && (run.end - run.start + 1 >= minSpan);
  const levelEnabled = L.level !== Infinity && L.raised !== Infinity && L.raised !== -Infinity && L.seconds !== Infinity;

  const push = (code, h, frame, until, measured, limit, message) => {
    const side = h ? 'left' : 'right';
    violations.push({ code, id: `${figName}.${side}`, side, figure: figName, frame, until, measured, limit, required: limit, message });
  };
  const flushInsideOut = (h) => (run) => {
    const side = h ? 'left' : 'right';
    const when = run.end > run.start ? `from frame ${run.start} to ${run.end}` : `at frame ${run.start}`;
    push(
      'ELBOW_INSIDE_OUT', h, run.start, run.end, run.worst, L.drawnIn,
      `${side} elbow drawn inside its shoulder (${run.worst.toFixed(2)}) while forearm goes out (${run.aux.toFixed(2)}) ${when}`,
    );
  };
  const flushLevel = (h) => (run) => {
    if (!longEnough(run)) return;
    const side = h ? 'left' : 'right';
    const heightText = run.worst >= 0
      ? `${(run.worst * 100).toFixed(1)} cm above the shoulder`
      : `${(-run.worst * 100).toFixed(1)} cm below the shoulder`;
    push(
      'ELBOW_LEVEL', h, run.start, run.end, run.worst, L.level,
      `${side} elbow stays ${heightText} with hand hanging (raised ${(run.aux * 100).toFixed(1)} cm) from frame ${run.start} to ${run.end}`,
    );
  };
  const flushBehind = (h) => (run) => {
    if (!longEnough(run)) return;
    const side = h ? 'left' : 'right';
    push(
      'ELBOW_BEHIND', h, run.start, run.end, run.worst, L.behind,
      `${side} elbow stays ${(run.worst * 100).toFixed(1)} cm behind the shoulder from frame ${run.start} to ${run.end}`,
    );
  };

  let frames = 0;
  let skipRun = null;
  const flushSkip = () => {
    if (!skipRun) return;
    const span = skipRun.start === skipRun.end ? `frame ${skipRun.start}` : `frames ${skipRun.start} to ${skipRun.end}`;
    warnings.push({
      code: 'ELBOW_LEVEL_SKIPPED',
      id: figName,
      frame: skipRun.start,
      until: skipRun.end,
      measured: skipRun.count,
      required: 0,
      message: `ELBOW_LEVEL skipped on ${skipRun.count} arm-frame${skipRun.count === 1 ? '' : 's'} with trunk tilted more than ${TILT_LIMIT_DEG} deg (${span})`,
    });
    skipRun = null;
  };
  for (let f = start; f <= end; f += step) {
    frames++;
    const result = evalFrame(f), pose = result?.pose ?? result;
    if (pose?.root && pose?.hands) figure.applyPose(pose);
    let tilted = false;
    if (sideList.length > 0) {
      figure.root.updateWorldMatrix(true, true);
      tilted = isTrunkTilted(figure);
      if (tilted && levelEnabled) {
        if (!skipRun) skipRun = { start: f, end: f, count: sideList.length };
        else { skipRun.end = f; skipRun.count += sideList.length; }
      } else {
        flushSkip();
      }
    }
    for (const h of sideList) {
      readArmPosture(figure, h, now);
      for (const k of MEASURES) {
        if (now[k] > peak[h][k].value) peak[h][k] = { value: now[k], frame: f };
      }
      const r = runs[h];
      r.insideOut = stepRun(r.insideOut, now.drawnIn > L.drawnIn && now.goesOut > L.goesOut, f, now.drawnIn, now.goesOut, flushInsideOut(h));
      const levelActive = !tilted && levelEnabled && now.level > L.level && now.raised < L.raised;
      r.level = stepRun(r.level, levelActive, f, now.level, now.raised, flushLevel(h));
      r.behind = stepRun(r.behind, now.behind > L.behind, f, now.behind, 0, flushBehind(h));
    }
  }
  for (const h of sideList) {
    const r = runs[h];
    if (r.insideOut) flushInsideOut(h)(r.insideOut);
    if (r.level) flushLevel(h)(r.level);
    if (r.behind) flushBehind(h)(r.behind);
  }
  flushSkip();

  const singles = L.across != null ? ['across', ...SINGLE_MEASURES] : SINGLE_MEASURES;
  for (const h of sideList) for (const k of singles) {
    if (peak[h][k].value > L[k]) {
      const side = h ? 'left' : 'right';
      push(`ELBOW_${k.toUpperCase()}`, h, peak[h][k].frame, peak[h][k].frame, peak[h][k].value, L[k], singleMessage(side, k, peak[h][k].value, L[k], peak[h][k].frame));
    }
  }
  return withChecked({ ok: violations.length === 0, violations, warnings, peak }, { frames, arms: sideList.length }, { name: 'auditArmPosture' });
}
