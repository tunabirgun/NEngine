/**
 * NEngine Arm Posture Audit (Pure CPU)
 *
 * Speed limits and contact checks accept an arm that is solved correctly and still looks wrong: an
 * elbow drawn across the chest, winged out, or thrust up behind the back. This gate reads the
 * solved rig in the frame of the ribcage and reports those.
 *
 * Angles describe the upper arm: `abduction` is its angle out of the
 * sagittal plane, `flexion` forward and up, `extension` back; 0 hangs along the trunk. `across` is how far the elbow lies on the inner side
 * of its own shoulder and `inside` how deep its centre sits in the trunk, in metres at 1.77 m.
 */

import * as T from '../core/three.js';

const DEG = Math.PI / 180;

/**
 * Limits for quiet everyday use. Working ranges, not measured ones: a hanging or resting upper arm
 * stays within about 45 deg of the trunk, and shoulder extension ends near 60 deg.
 */
export const ARM_POSTURE_LIMITS = Object.freeze({ across: 0.06, abduction: 48, flexion: 75, extension: 52, inside: 0 });

const _q = new T.Quaternion(), _s = new T.Vector3(), _e = new T.Vector3(), _p = new T.Vector3(), _a = new T.Vector3(), _b = new T.Vector3();

function depthInCapsule(p, a, b, r) {
  _b.sub(a);
  const t = Math.min(1, Math.max(0, _p.copy(p).sub(a).dot(_b) / _b.lengthSq()));
  return r - _p.copy(p).sub(a).addScaledVector(_b, -t).length();
}

/** Upper-arm measures of one side (0 right, 1 left) of the pose the figure now holds. */
export function readArmPosture(figure, hand, out = {}) {
  figure.root.updateWorldMatrix(true, true);
  const s = figure.dims.scale, side = hand ? 1 : -1, arm = figure.arms[hand];
  const toRibs = figure.thoracic.getWorldQuaternion(_q).invert();
  arm.start.getWorldPosition(_s);
  arm.joint.getWorldPosition(_e);
  let inside = -Infinity;
  for (const [bone, y0, y1, r] of [[figure.lumbar, -0.01, 0.18, 0.106], [figure.thoracic, 0.04, 0.24, 0.122]]) {
    bone.localToWorld(_a.set(0, y0, 0));
    bone.localToWorld(_b.set(0, y1, 0));
    inside = Math.max(inside, depthInCapsule(_e, _a, _b, r * s) / s);
  }
  const v = _e.sub(_s).applyQuaternion(toRibs).divideScalar(s), outward = v.x * side;
  out.across = Math.max(0, -outward);
  out.abduction = Math.max(0, Math.asin(Math.min(1, outward / v.length())) / DEG);
  out.flexion = Math.max(0, Math.atan2(v.z, -v.y) / DEG);
  out.extension = Math.max(0, Math.atan2(-v.z, -v.y) / DEG);
  out.inside = inside;
  return out;
}

/**
 * Audits the arms over frames `[start, end]`. `evalFrame(frame)` returns the figure pose or applies
 * it. `hands` picks the arms and `limits` overrides single limits for a task. Returns
 * `{ ok, violations, peak }` with the worst value of every measure per arm.
 */
export function auditArmPosture(figure, evalFrame, start, end, { hands = [0, 1], limits = {}, step = 2 } = {}) {
  if (!(end >= start) || !(step > 0)) throw new RangeError('Expected end >= start and a positive step');
  const L = { ...ARM_POSTURE_LIMITS, ...limits }, now = {}, violations = [];
  const peak = [0, 1].map(() => Object.fromEntries(Object.keys(L).map((k) => [k, { value: -Infinity, frame: null }])));
  for (let f = start; f <= end; f += step) {
    const result = evalFrame(f), pose = result?.pose ?? result;
    if (pose?.root && pose?.hands) figure.applyPose(pose);
    for (const h of hands) {
      readArmPosture(figure, h, now);
      for (const k in L) if (now[k] > peak[h][k].value) peak[h][k] = { value: now[k], frame: f };
    }
  }
  for (const h of hands) for (const k in L) {
    if (peak[h][k].value > L[k]) violations.push({ code: `ELBOW_${k.toUpperCase()}`, side: h ? 'left' : 'right', figure: figure.name || 'figure', measured: peak[h][k].value, limit: L[k], frame: peak[h][k].frame });
  }
  return { ok: violations.length === 0, violations, peak };
}
