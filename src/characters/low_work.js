/**
 * NEngine Low-Work Actions (`crouch`, `inspect_floor`, `kneel`, `floor_pickup`)
 *
 * Frame-pure, seek-safe low-level biomechanics calibrated to natural movement timing:
 *   - `crouch` / `inspect_floor`: asymmetric staggered foot stance, progressive knee/hip flexion
 *     with authentic rear heel lift (`~6–8 cm` via Perry 4-rocker `pitch === toeBend`), balanced
 *     forward trunk lean (`~28–34°`) keeping CoM cleanly inside the support polygon, optional
 *     stabilizing hand resting flush on the clothed front knee (`<= 4 mm` gap, `0` clip), and
 *     opposite hand reaching cleanly toward a target floor point before rising smoothly upright.
 *   - `kneel`: smooth half-kneel descending the rear knee to measured ground contact (`y = 0`,
 *     no floating knee, no floor penetration), front foot planted flat, rear toes flexed flat on
 *     the ground, upright/gently leaned torso, and smooth return to standing.
 *   - `floor_pickup`: staggered crouch approach -> open-hand arrival -> exact `anchorsOf` +
 *     `fitGrasp` / `placeGrasp` grasp of a floor prop -> draw close to body -> smooth rise holding
 *     the prop clear of the dressed coat/chest.
 *
 * Pure CPU, O(1) per frame (`<= 0.3 ms/frame`), bit-exact across forward, reverse, and shuffled
 * seek orders, compatible with both `'standard'` and `'relaxed'` arm postures across all statures
 * and garments (shirt, jacket, broad overcoat).
 */

import * as T from '../core/three.js';
import { clamp, lerp, DEG, hash01 } from '../core/math.js';
import { RIG, blendHandShape, clonePose, legJoints, resolveHandShape } from './figures.js';
import { createPoseBuffer, clonePoseInto } from './pose_schema.js';
import { bodyOutlineOf, armDepth } from './body_outline.js';
import { restClothes } from './clothing.js';
import { createHandPose, clearThumb, HAND_FORM } from './hand_model.js';
import { HAND_POSES } from './hand_poses.js';
import { fitGrasp, placeGrasp } from './hand_grasp.js';
import { anchorsOf, anchorPose } from '../library/anchors.js';
import { ARM_POSTURE_LIMITS, readArmPosture } from './arm_posture.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const Q = () => new T.Quaternion();
const M4 = () => new T.Matrix4();

/** Canonical low-work styles and real-life calibrated default timings (seconds). */
export const LOW_WORK_STYLES = Object.freeze({
  crouch: Object.freeze({
    stepDur: 0.55,
    descendDur: 1.18,
    holdDur: 1.80,
    riseDur: 1.50,
    stepBackDur: 0.55,
  }),
  inspect_floor: Object.freeze({
    stepDur: 0.55,
    descendDur: 1.22,
    holdDur: 2.20,
    riseDur: 1.52,
    stepBackDur: 0.55,
  }),
  kneel: Object.freeze({
    stepDur: 0.72,
    descendDur: 1.38,
    holdDur: 2.00,
    riseDur: 1.62,
    stepBackDur: 0.72,
  }),
  floor_pickup: Object.freeze({
    stepDur: 0.58,
    descendDur: 1.44,
    graspDur: 1.44,
    tuckDur: 1.48,
    riseDur: 1.78,
    stepBackDur: 0.60,
    holdCarryDur: 0.90,
  }),
});

function makeCleanPose(spec) {
  const p = createHandPose(spec);
  const j = Float64Array.from(p.joints);
  clearThumb(j, HAND_FORM);
  return Object.freeze({ ...p, joints: j });
}

const LOW_HAND_SHAPES = Object.freeze({
  // Gently cupped palm resting lightly over the front knee/lower thigh.
  kneeSupport: makeCleanPose({
    thumb: [2, 14, 6, 8],
    index: [14, 16, 8, 2],
    middle: [16, 18, 8, 0],
    ring: [18, 18, 8, 2],
    little: [20, 16, 8, 4],
    arch: 5,
    contact: [0, -0.020, 0.056],
  }),
  // Calm open-curled hand inspecting a floorboard/surface.
  inspect: makeCleanPose({
    thumb: [6, 18, 8, 10],
    index: [16, 20, 10, 2],
    middle: [20, 24, 12, 0],
    ring: [24, 26, 12, 2],
    little: [28, 24, 12, 3],
    arch: 6,
    contact: [0, -0.020, 0.062],
  }),
  // Open pre-grasp hand approaching a floor prop.
  preGrasp: makeCleanPose({
    thumb: [0, 24, 6, 8],
    index: [12, 14, 6, 4],
    middle: [14, 16, 6, 0],
    ring: [16, 16, 8, 3],
    little: [18, 16, 8, 6],
    arch: 4,
    contact: [0, -0.020, 0.062],
  }),
  // Fallback power grip when a floor item has no `anchorsOf`.
  fallbackGrip: makeCleanPose({
    thumb: [22, 34, 14, 22],
    index: [48, 56, 30, 0],
    middle: [54, 60, 32, 0],
    ring: [52, 58, 30, 0],
    little: [46, 52, 26, 0],
    arch: 10,
    contact: [0, -0.032, 0.068],
  }),
});

// Zero-GC scratch buffers.
const _v0 = V(), _v1 = V(), _v2 = V(), _v3 = V(), _v4 = V(), _v5 = V();
const _q0 = Q(), _q1 = Q(), _q2 = Q(), _q3 = Q();
const _m0 = M4(), _m1 = M4(), _invParent = M4();
const _legBuf = { hip: [0, 0, 0], knee: [0, 0, 0], ankle: [0, 0, 0] };
const _posture = {};
const _lapHit = { y: 0, nx: 0, ny: 1, nz: 0 };
const _placeOut = { pos: [0, 0, 0], quat: [0, 0, 0, 1], hold: 1, shape: null };

function s5(u) {
  const x = clamp(u, 0, 1);
  return x * x * x * (10 + x * (6 * x - 15));
}

function windowEase(t, start, dur) {
  if (!(dur > 1e-9)) return t >= start ? 1 : 0;
  return s5((t - start) / dur);
}

function smoothMin(a, b, k = 0.015) {
  return 0.5 * (a + b - Math.hypot(a - b, k));
}

/**
 * Guarantees both legs stay strictly inside soft-IK reach so planted feet NEVER lift off `y = 0`
 * while staying identically zero-offset at `wStep === 0` (eliminating any frame 0->1 discontinuity!).
 */
function ensureLegsGrounded(pose, fig, wStep = 1) {
  if (!(wStep > 1e-6)) return;
  const s = fig.dims.scale;
  const maxReach = (RIG.thigh + RIG.shin) * 0.992 * s;
  const root = pose.root;
  const rYaw = root.yaw || 0;
  let maxHipY = Infinity;
  const fLoc = [0, 0, 0];
  for (let i = 0; i < 2; i++) {
    const f = pose.feet[i];
    const side = i ? 1 : -1;
    stageToLocal(root, f.pos[0], f.pos[1], f.pos[2], fLoc);
    const pitch = f.pitch || 0;
    const toeBend = f.toeBend || 0;
    const fYawLocal = (Number.isFinite(f.yaw) ? f.yaw : rYaw) - rYaw;
    const pivot = pitch > 0 ? RIG.ball * s : pitch < 0 ? -RIG.heel * s : 0;
    const forePitch = Math.max(0, pitch - toeBend);
    const along = pivot - pivot * Math.cos(pitch) + fig.dims.ankle * Math.sin(pitch) +
      (forePitch > 1e-6 ? 0.073 * s * (1 - Math.cos(forePitch)) : 0);
    const up = fig.dims.ankle * Math.cos(pitch) + pivot * Math.sin(pitch) +
      (forePitch > 1e-6 ? 0.073 * s * Math.sin(forePitch) : 0);
    const ax = fLoc[0] + Math.sin(fYawLocal) * along;
    const ay = fLoc[1] + up;
    const az = fLoc[2] + Math.cos(fYawLocal) * along;
    const hx = (pose.hips.dx || 0) + side * RIG.hipX * s;
    const hz = (pose.hips.dz || 0);
    const horizSq = (ax - hx) * (ax - hx) + (az - hz) * (az - hz);
    const dyMax = Math.sqrt(Math.max(0.01 * s * s, maxReach * maxReach - horizSq));
    const cap = ay + dyMax;
    if (cap < maxHipY) maxHipY = cap;
  }
  const excess = pose.hips.dy - maxHipY;
  if (excess > -0.025 * s) {
    // C² smooth excess subtraction: zero when pose.hips.dy <= maxHipY - 0.025*s, smooth inside!
    const clamped = clamp((excess + 0.025 * s) / (0.05 * s), 0, 1);
    const softDrop = excess > 0.025 * s ? excess : 0.025 * s * clamped * clamped * (3 - 2 * clamped) * 0.5 + Math.max(0, excess) * 0.5;
    pose.hips.dy -= Math.max(0, softDrop) * wStep;
  }
}

function localToStage(root, lx, ly, lz, out) {
  const yaw = root.yaw || 0, cs = Math.cos(yaw), sn = Math.sin(yaw);
  out[0] = root.x + lx * cs + lz * sn;
  out[1] = (root.y || 0) + ly;
  out[2] = root.z - lx * sn + lz * cs;
  return out;
}

function stageToLocal(root, sx, sy, sz, out) {
  const yaw = root.yaw || 0, cs = Math.cos(yaw), sn = Math.sin(yaw);
  const dx = sx - root.x, dz = sz - root.z;
  out[0] = dx * cs - dz * sn;
  out[1] = sy - (root.y || 0);
  out[2] = dx * sn + dz * cs;
  return out;
}

function makeLocalHandQuat(fwd, palmOut, outQ) {
  _v2.copy(fwd).normalize();
  _v1.copy(palmOut).negate();
  _v1.addScaledVector(_v2, -_v1.dot(_v2));
  if (_v1.lengthSq() < 1e-8) _v1.set(0, 1, 0).addScaledVector(_v2, -_v2.y);
  _v1.normalize();
  _v0.crossVectors(_v1, _v2).normalize();
  _v1.crossVectors(_v2, _v0).normalize();
  return outQ.setFromRotationMatrix(_m0.makeBasis(_v0, _v1, _v2));
}

function localQuatToStage(rootYaw, localQ, outArr) {
  _q3.setFromAxisAngle(_v5.set(0, 1, 0), rootYaw || 0).multiply(localQ).normalize();
  outArr[0] = _q3.x; outArr[1] = _q3.y; outArr[2] = _q3.z; outArr[3] = _q3.w;
  return outArr;
}

function parseArgs(figure, baseOrOpts, maybeOpts, caller) {
  if (!figure?.root || !Array.isArray(figure.arms)) {
    throw new TypeError(`${caller}: expected a figure from createFigure()`);
  }
  let base, opts;
  if (baseOrOpts && baseOrOpts.root && baseOrOpts.hips && Array.isArray(baseOrOpts.hands)) {
    base = baseOrOpts;
    opts = maybeOpts || {};
  } else {
    opts = baseOrOpts || {};
    base = opts.base || figure.pose || figure.restPose({
      x: figure.root.position.x,
      y: figure.root.position.y,
      z: figure.root.position.z,
      yaw: figure.root.rotation.y,
    });
  }
  return { base, opts };
}

function makeCanonicalBase(base) {
  const canon = clonePose(base);
  const rYaw = base.root.yaw || 0;
  canon.root = { x: 0, y: 0, z: 0, yaw: 0 };
  for (let i = 0; i < 2; i++) {
    stageToLocal(base.root, base.feet[i].pos[0], base.feet[i].pos[1], base.feet[i].pos[2], canon.feet[i].pos);
    canon.feet[i].yaw = (base.feet[i].yaw || 0) - rYaw;
    if (base.feet[i].anklePos) stageToLocal(base.root, base.feet[i].anklePos[0], base.feet[i].anklePos[1], base.feet[i].anklePos[2], canon.feet[i].anklePos);
    stageToLocal(base.root, base.hands[i].pos[0], base.hands[i].pos[1], base.hands[i].pos[2], canon.hands[i].pos);
    if (base.hands[i].quat) {
      _q0.setFromAxisAngle(_v5.set(0, 1, 0), -rYaw).multiply(_q1.fromArray(base.hands[i].quat)).normalize();
      canon.hands[i].quat = _q0.toArray();
    }
  }
  return canon;
}

/** Resolves front foot index (`0` right, `1` left). Default `1` (left foot forward, right hand free). */
function resolveFrontFoot(opts) {
  if (opts.frontFoot === 0 || opts.frontFoot === 1) return opts.frontFoot;
  if (opts.side === 'right') return 0;
  if (opts.side === 'left') return 1;
  if (opts.hand === 1) return 0; // if left hand reaches, right foot leads
  return 1;
}

/** Searches optimal swivel for an arm in a low-work pose (compatible with both standard & relaxed armPosture). */
function solveLowSwivel(figure, out, work, hand, { preferSwivel = null, targetAbd = 16, maxAbd = 42, maxBehind = 0.21 } = {}) {
  const s = figure.dims.scale;
  const baseSw = preferSwivel ?? figure.standingSwivel ?? 0;
  let bestSw = baseSw, bestCost = Infinity;

  const evalSw = (sw) => {
    work.hands[hand].swivel = sw;
    figure.applyPose(work);
    figure.root.updateMatrixWorld(true);
    readArmPosture(figure, hand, _posture);
    const dBody = armDepth(figure, hand, { outline: out, includeHand: false, from06: true, signed: true, skipUpdate: true });
    const overBody = Math.max(0, dBody + 0.002 * s);
    const overAbd = Math.max(0, _posture.abduction - maxAbd);
    const overExt = Math.max(0, _posture.extension - 48);
    const overFlex = Math.max(0, _posture.flexion - 72);
    const overBeh = Math.max(0, _posture.behind - maxBehind);
    const overInside = Math.max(0, _posture.inside + 0.004);
    const insideOut = _posture.drawnIn > 0.42 && _posture.goesOut > 0.22 ? 1 : 0;
    const resid = Math.max(0, figure.state.hands[hand].residual - 0.003);
    const cost =
      overBody * 2200 +
      overInside * 1500 +
      insideOut * 700 +
      overAbd * 25 +
      overExt * 25 +
      overFlex * 20 +
      overBeh * 400 +
      resid * 600 +
      Math.abs(_posture.abduction - targetAbd) * 0.15 +
      Math.abs(sw - baseSw) * 0.2;
    if (cost < bestCost) {
      bestCost = cost;
      bestSw = sw;
    }
  };

  for (let sw = -1.45; sw <= 1.25; sw += 0.12) evalSw(sw);
  const c = bestSw;
  for (let sw = c - 0.12; sw <= c + 0.12; sw += 0.02) evalSw(sw);
  work.hands[hand].swivel = bestSw;
  figure.applyPose(work);
  figure.root.updateMatrixWorld(true);
  return bestSw;
}

/** Measures minimum signed distance from every vertex of hand `hand` to dressed body `out` (negative = penetration). */
function minHandToBodyGap(figure, out, hand) {
  const rig = figure.hands[hand];
  let minSigned = Infinity;
  const probeMesh = (mesh) => {
    const pos = mesh?.geometry?.attributes?.position;
    if (!pos) return;
    const mat = mesh.matrixWorld;
    const step = pos.count > 450 ? 2 : 1;
    for (let i = 0; i < pos.count; i += step) {
      _v0.fromBufferAttribute(pos, i).applyMatrix4(mat);
      const d = -out.depthXYZ(_v0.x, _v0.y, _v0.z, 0);
      if (d < minSigned) minSigned = d;
    }
  };
  if (rig.articulated) {
    probeMesh(rig.mitt);
  } else {
    probeMesh(rig.mitt);
    if (rig.thumb) rig.thumb.traverse((o) => { if (o.isMesh) probeMesh(o); });
  }
  return minSigned;
}

/**
 * Places `supportHand` flush on top of the clothed front knee/lower thigh (`0.5–3.5 mm` gap, `0` clip),
 * returning `{ pos, quat, swivel, shape, kneeLocalOff }` in figure-local space.
 */
function solveKneeSupportHand(figure, out, work, frontFoot, supportHand) {
  const s = figure.dims.scale;
  const side = supportHand ? 1 : -1;
  const lj = legJoints(figure, work, frontFoot, _legBuf);
  const hx = lj.hip[0], hy = lj.hip[1], hz = lj.hip[2];
  const kx = lj.knee[0], ky = lj.knee[1], kz = lj.knee[2];
  // Point squarely on the front knee (90% along hip -> knee) well forward of shirt/jacket/overcoat hem!
  const along = 0.90;
  const px = lerp(hx, kx, along) + side * 0.014 * s;
  const py = lerp(hy, ky, along);
  const pz = lerp(hz, kz, along);

  const parentMat = figure.root.parent ? figure.root.parent.matrixWorld : null;
  if (parentMat) _invParent.copy(parentMat).invert();

  const rayY = (lx, lyTop, lz, fallback) => {
    let wx = lx, wy = lyTop, wz = lz;
    if (parentMat) { _v0.set(lx, lyTop, lz).applyMatrix4(parentMat); wx = _v0.x; wy = _v0.y; wz = _v0.z; }
    if (!out.rayDownLap(wx, wy, wz, _lapHit)) return fallback;
    if (!parentMat) return _lapHit.y;
    return _v0.set(wx, _lapHit.y, wz).applyMatrix4(_invParent).y;
  };

  const yTop = py + 0.30 * s;
  const hitC = rayY(px, yTop, pz, py + 0.088 * s);
  const dF = 0.045 * s;
  const tx = kx - hx, ty = ky - hy, tz = kz - hz;
  const tLen = Math.hypot(tx, ty, tz) || 1;
  const fx = tx / tLen, fz = tz / tLen;
  const hitF = rayY(px + fx * dF, yTop, pz + fz * dF, hitC);
  const hitB = rayY(px - fx * dF, yTop, pz - fz * dF, hitC);

  const fwd = V(fx * 2 * dF, hitF - hitB, fz * 2 * dF).normalize();
  const kneeUp = V(0, 1, 0);
  // Slight inward angle of fingers across the knee cap, palm facing downward onto thigh/knee.
  const fingerDir = V(fwd.x - side * 0.22, fwd.y - 0.14, fwd.z).normalize();
  const palmOut = V(side * 0.10, -0.98, -0.12).normalize();
  const qHand = Q();
  makeLocalHandQuat(fingerDir, palmOut, qHand);

  work.hands[supportHand].quat = qHand.toArray();
  work.hands[supportHand].hold = 1;
  work.hands[supportHand].roll = 0;
  work.hands[supportHand].shape = LOW_HAND_SHAPES.kneeSupport;
  work.hands[supportHand].pos = [px, hitC + 0.022 * s, pz];
  solveLowSwivel(figure, out, work, supportHand, { targetAbd: 16, maxAbd: 38, maxBehind: 0.18 });

  // Binary-search vertical lift so minimum skin-to-cloth gap lands cleanly at ~2.2 mm (strictly inside [0, 4 mm], 0 clip!).
  const targetGap = 0.0022 * Math.min(1.1, s);
  let lo = -0.015 * s, hi = 0.055 * s;
  for (let it = 0; it < 12; it++) {
    const mid = 0.5 * (lo + hi);
    work.hands[supportHand].pos[0] = px;
    work.hands[supportHand].pos[1] = hitC + mid;
    work.hands[supportHand].pos[2] = pz;
    figure.applyPose(work);
    figure.root.updateMatrixWorld(true);
    const gap = minHandToBodyGap(figure, out, supportHand);
    if (gap < targetGap) lo = mid;
    else hi = mid;
  }
  work.hands[supportHand].pos[1] = hitC + hi;
  // Re-verify arm clearance & swivel so forearm never grazes the knee or hip.
  solveLowSwivel(figure, out, work, supportHand, { preferSwivel: work.hands[supportHand].swivel, targetAbd: 18, maxAbd: 40, maxBehind: 0.18 });
  // One quick final gap re-settle after swivel adjustment.
  for (let it = 0; it < 6; it++) {
    figure.applyPose(work);
    figure.root.updateMatrixWorld(true);
    const gap = minHandToBodyGap(figure, out, supportHand);
    if (gap >= 0.0008 * s && gap <= 0.0036 * s) break;
    work.hands[supportHand].pos[1] += clamp(targetGap - gap, -0.012 * s, 0.012 * s);
  }
  figure.applyPose(work);
  figure.root.updateMatrixWorld(true);
  const measuredGap = minHandToBodyGap(figure, out, supportHand);

  return Object.freeze({
    pos: Object.freeze(work.hands[supportHand].pos.slice()),
    quat: Object.freeze(work.hands[supportHand].quat.slice()),
    swivel: work.hands[supportHand].swivel,
    shape: LOW_HAND_SHAPES.kneeSupport,
    measuredGap,
    kneeLocalOff: Object.freeze([
      work.hands[supportHand].pos[0] - kx,
      work.hands[supportHand].pos[1] - ky,
      work.hands[supportHand].pos[2] - kz,
    ]),
  });
}

/** Measures lowest world Y of the rear leg mesh around the knee & upper shin for half-kneel floor contact. */
function measureRearKneeLowestY(figure, rearFoot) {
  if (figure.garments?.drapeBody) figure.garments.drapeBody();
  figure.root.updateMatrixWorld(true);
  const leg = figure.legs[rearFoot];
  const kneeW = V();
  leg.joint.getWorldPosition(kneeW);
  const s = figure.dims.scale;
  const rSearch = 0.24 * s;
  let minY = Infinity;

  const scanMesh = (mesh) => {
    const pos = mesh?.geometry?.attributes?.position;
    if (!pos || !mesh.visible) return;
    const mat = mesh.matrixWorld;
    for (let i = 0; i < pos.count; i++) {
      _v0.fromBufferAttribute(pos, i).applyMatrix4(mat);
      if (Math.hypot(_v0.x - kneeW.x, _v0.z - kneeW.z) <= rSearch && _v0.y < kneeW.y + 0.08 * s) {
        if (_v0.y < minY) minY = _v0.y;
      }
    }
  };

  if (figure.garments?.parts?.length) {
    // Scan ALL trouser meshes within search radius of rear knee so mesh array order never matters!
    const trousers = figure.garments.parts.filter((m) => /\.trouser$/.test(m.name));
    for (let i = 0; i < trousers.length; i++) scanMesh(trousers[i]);
  } else {
    scanMesh(leg.joint);
    scanMesh(leg.a);
    scanMesh(leg.b);
  }
  return Number.isFinite(minY) ? minY : kneeW.y - 0.072 * s;
}

/** Computes world min Y of an object at `(pos, quat, scale)` from its local `Box3`. */
function localBoxOf(obj) {
  const p = obj.position.clone(), q = obj.quaternion.clone(), sc = obj.scale.clone();
  obj.position.set(0, 0, 0); obj.quaternion.identity(); obj.scale.set(1, 1, 1);
  obj.updateMatrix(); obj.updateWorldMatrix(true, true);
  const box = new T.Box3().setFromObject(obj);
  obj.position.copy(p); obj.quaternion.copy(q); obj.scale.copy(sc);
  obj.updateMatrix(); obj.updateWorldMatrix(true, true);
  return box.isEmpty() ? box.set(V(-0.04, 0, -0.04), V(0.04, 0.08, 0.04)) : box;
}

/** Keeps an arm clear of the dressed body `out` by pushing gently outward/forward if needed. */
function ensureArmClear(figure, out, work, hand, side, { maxIter = 10, maxAbd = 42, minClear = 0.004 } = {}) {
  const s = figure.dims.scale;
  for (let it = 0; it < maxIter; it++) {
    figure.applyPose(work);
    figure.root.updateMatrixWorld(true);
    const d = armDepth(figure, hand, { outline: out, includeHand: true, from06: true, signed: true, skipUpdate: true });
    if (d <= -minClear * s) break;
    const push = clamp(d + (minClear + 0.002) * s, 0.003 * s, 0.024 * s);
    work.hands[hand].pos[0] += side * push * 0.7;
    work.hands[hand].pos[2] += push * 0.7;
    solveLowSwivel(figure, out, work, hand, { preferSwivel: work.hands[hand].swivel, targetAbd: 18, maxAbd, maxBehind: 0.20 });
  }
}

// ── 1. Crouch & Inspect Floor ────────────────────────────────────────────────

/**
 * Plans a staggered crouch or floorboard inspection (`style: 'crouch' | 'inspect_floor'`).
 *
 * Options:
 *   - `style`: `'crouch'` | `'inspect_floor'` (default: `'inspect_floor'` if `target` is given, else `'crouch'`)
 *   - `frontFoot` / `side`: `0 | 1` or `'left' | 'right'` (default `'left'` = `1`)
 *   - `kneeSupport`: boolean (default `true` — non-reaching hand braces lightly on front knee)
 *   - `target`: optional `[x, y, z]` floor point in stage coordinates to inspect/reach toward
 *   - `depth`: crouch depth factor `0.6..1.1` (default `1.0`)
 *   - `stepDur`, `descendDur`, `holdDur`, `riseDur`, `stepBackDur`, `returnToRest`, `seed`
 */
export function planCrouch(figure, baseOrOpts = {}, maybeOpts = null) {
  const { base, opts } = parseArgs(figure, baseOrOpts, maybeOpts, 'planCrouch');
  const style = opts.style ?? (opts.target ? 'inspect_floor' : 'crouch');
  if (style !== 'crouch' && style !== 'inspect_floor') {
    throw new RangeError(`planCrouch: expected style 'crouch' or 'inspect_floor' (got "${style}")`);
  }
  const spec = LOW_WORK_STYLES[style];
  const frontFoot = resolveFrontFoot(opts);
  const rearFoot = 1 - frontFoot;
  const supportHand = frontFoot;
  const reachHand = rearFoot;
  const kneeSupport = opts.kneeSupport !== false;
  const depth = clamp(opts.depth ?? 1.0, 0.5, 1.15);
  const returnToRest = opts.returnToRest !== false;
  const seed = opts.seed ?? figure.name ?? 1;

  const stepDur = opts.stepDur ?? spec.stepDur;
  const descendDur = opts.descendDur ?? spec.descendDur;
  const holdDur = opts.holdDur ?? spec.holdDur;
  const riseDur = returnToRest ? (opts.riseDur ?? spec.riseDur) : 0;
  const stepBackDur = returnToRest ? (opts.stepBackDur ?? spec.stepBackDur) : 0;
  for (const [k, v] of [['stepDur', stepDur], ['descendDur', descendDur], ['holdDur', holdDur], ['riseDur', riseDur], ['stepBackDur', stepBackDur]]) {
    if (!Number.isFinite(v) || v < 0) throw new RangeError(`planCrouch: ${k} must be a non-negative finite number`);
  }

  const s = figure.dims.scale;
  const canonBase = makeCanonicalBase(base);
  const out = bodyOutlineOf(figure);
  const savedPose = figure.pose ? clonePose(figure.pose) : null;

  const sFront = frontFoot ? 1 : -1;
  const sRear = -sFront;

  // Staggered foot stance: front foot stays planted at base; rear foot steps back ~25 cm & slightly wide.
  const frontFootLocal = canonBase.feet[frontFoot].pos.slice();
  const rearFootLocal = [
    sRear * Math.max(Math.abs(canonBase.feet[rearFoot].pos[0]), 0.132 * s),
    0,
    canonBase.feet[rearFoot].pos[2] - 0.255 * s,
  ];
  const rearYawLocal = sRear * 0.11;

  // Deep crouch hip & trunk geometry: rear heel lifts ~7.8 cm (pitch = toeBend = 0.48 rad).
  const hipStand = canonBase.hips.dy;
  const crouchHipY = lerp(hipStand, 0.515 * s, clamp(depth, 0.5, 1.1));
  const crouchHipDx = sFront * 0.018 * s;
  const crouchHipDz = -0.095 * s;
  const crouchHipPitch = 0.24 * depth;
  const crouchSpinePitch = 0.34 * depth; // total trunk pitch ~33 deg forward -> CoM cleanly inside support polygon
  const rearHeelPitch = 0.48 * clamp(depth, 0.6, 1.1); // ~27.5 deg -> ~8 cm rear heel lift, toes flat!

  // Resolve target point in figure-local space (if inspecting floor).
  let reachTargetLocal = null;
  if (opts.target) {
    const tArr = Array.isArray(opts.target) ? opts.target : [opts.target.x, opts.target.y, opts.target.z];
    if (!tArr.every(Number.isFinite)) throw new RangeError('planCrouch: target must have finite coordinates');
    reachTargetLocal = stageToLocal(base.root, tArr[0], tArr[1], tArr[2], [0, 0, 0]);
    // Keep hand at least 3.2 cm above floor so fingers never clip the floor plane.
    reachTargetLocal[1] = Math.max(reachTargetLocal[1], 0.036 * s);
  } else if (style === 'inspect_floor') {
    reachTargetLocal = [sRear * 0.055 * s, 0.042 * s, 0.36 * s];
  }

  const baseLocalQuats = [[0, 0, 0, 1], [0, 0, 0, 1]];
  let supportSpec = null;
  let reachSpec = null;
  let headPitchTarget = 0.30;
  let headYawTarget = 0;

  restClothes(figure, () => {
    figure.applyPose(canonBase);
    figure.root.updateMatrixWorld(true);
    for (let i = 0; i < 2; i++) baseLocalQuats[i] = figure.arms[i].end.quaternion.toArray();

    // Build canonical bottom-of-crouch pose for exact body-outline measurement.
    const work = clonePose(canonBase);
    work.hips.dx = crouchHipDx;
    work.hips.dy = crouchHipY;
    work.hips.dz = crouchHipDz;
    work.hips.pitch = crouchHipPitch;
    work.spine.pitch = crouchSpinePitch;
    if (work.spineDistribution) {
      work.spineDistribution.lumbar.pitch = crouchSpinePitch * 0.42;
      work.spineDistribution.thoracic.pitch = crouchSpinePitch * 0.58;
    }
    work.feet[frontFoot].pos = frontFootLocal.slice();
    work.feet[frontFoot].planted = true;
    work.feet[rearFoot].pos = rearFootLocal.slice();
    work.feet[rearFoot].yaw = rearYawLocal;
    work.feet[rearFoot].pitch = rearHeelPitch;
    work.feet[rearFoot].toeBend = rearHeelPitch;
    work.feet[rearFoot].planted = true;

    // Head gazes naturally toward floor target (or ahead-down).
    if (reachTargetLocal) {
      headPitchTarget = clamp(0.32 + (0.28 * s - reachTargetLocal[1]) * 0.4, 0.18, 0.48);
      headYawTarget = clamp(Math.atan2(reachTargetLocal[0], Math.max(0.25 * s, reachTargetLocal[2])) * 0.45, -0.35, 0.35);
    } else {
      headPitchTarget = 0.12;
      headYawTarget = 0;
    }
    work.head.pitch = headPitchTarget;
    work.head.yaw = headYawTarget;

    figure.applyPose(work);
    figure.root.updateMatrixWorld(true);
    out.update(null, { unpressed: true });

    // 1. Solve stabilizing hand on front knee (or relaxed clear hang if kneeSupport is false).
    if (kneeSupport) {
      supportSpec = solveKneeSupportHand(figure, out, work, frontFoot, supportHand);
    } else {
      const ljF = legJoints(figure, work, frontFoot, _legBuf);
      const qS = Q();
      makeLocalHandQuat(V(-sFront * 0.10, -0.92, 0.36), V(-sFront * 0.94, -0.25, 0.10), qS);
      work.hands[supportHand].pos = [ljF.knee[0] + sFront * 0.12 * s, ljF.knee[1] - 0.04 * s, ljF.knee[2] - 0.04 * s];
      work.hands[supportHand].quat = qS.toArray();
      work.hands[supportHand].hold = 1;
      work.hands[supportHand].roll = 0;
      work.hands[supportHand].shape = HAND_POSES.relaxed;
      solveLowSwivel(figure, out, work, supportHand, { targetAbd: 16, maxAbd: 40 });
      ensureArmClear(figure, out, work, supportHand, sFront);
      supportSpec = Object.freeze({
        pos: Object.freeze(work.hands[supportHand].pos.slice()),
        quat: Object.freeze(work.hands[supportHand].quat.slice()),
        swivel: work.hands[supportHand].swivel,
        shape: HAND_POSES.relaxed,
        measuredGap: null,
        kneeLocalOff: null,
      });
    }

    // 2. Solve reaching/inspect hand (or resting free hand for plain crouch).
    const qR = Q();
    if (reachTargetLocal) {
      // Clamp reach target cleanly within arm reach from crouched shoulder.
      const shW = V();
      figure.arms[reachHand].start.getWorldPosition(shW);
      if (figure.root.parent) figure.root.parent.worldToLocal(shW);
      const dx = reachTargetLocal[0] - shW.x;
      const dy = reachTargetLocal[1] - shW.y;
      const dz = reachTargetLocal[2] - shW.z;
      const dist = Math.hypot(dx, dy, dz);
      const maxReach = figure.dims.armReach * 0.96;
      const rx = dist > maxReach ? shW.x + (dx * maxReach) / dist : reachTargetLocal[0];
      const ry = Math.max(0.036 * s, dist > maxReach ? shW.y + (dy * maxReach) / dist : reachTargetLocal[1]);
      const rz = dist > maxReach ? shW.z + (dz * maxReach) / dist : reachTargetLocal[2];

      makeLocalHandQuat(V(-sRear * 0.14, -0.58, 0.80), V(-sRear * 0.15, -0.82, -0.55), qR);
      work.hands[reachHand].pos = [rx, ry, rz];
      work.hands[reachHand].quat = qR.toArray();
      work.hands[reachHand].hold = 1;
      work.hands[reachHand].roll = 0;
      work.hands[reachHand].shape = LOW_HAND_SHAPES.inspect;
      solveLowSwivel(figure, out, work, reachHand, { targetAbd: 16, maxAbd: 42, maxBehind: 0.20 });
      ensureArmClear(figure, out, work, reachHand, sRear, { minClear: 0.014 });
      // Keep hand above floor after any clearance adjustment.
      work.hands[reachHand].pos[1] = Math.max(work.hands[reachHand].pos[1], 0.036 * s);
    } else {
      const ljR = legJoints(figure, work, rearFoot, _legBuf);
      makeLocalHandQuat(V(-sRear * 0.10, -0.86, 0.50), V(-sRear * 0.90, -0.35, -0.15), qR);
      work.hands[reachHand].pos = [ljR.knee[0] + sRear * 0.11 * s, Math.max(0.28 * s, ljR.knee[1] + 0.08 * s), ljR.knee[2] + 0.06 * s];
      work.hands[reachHand].quat = qR.toArray();
      work.hands[reachHand].hold = 1;
      work.hands[reachHand].roll = 0;
      work.hands[reachHand].shape = HAND_POSES.relaxed;
      solveLowSwivel(figure, out, work, reachHand, { targetAbd: 16, maxAbd: 40, maxBehind: 0.20 });
      ensureArmClear(figure, out, work, reachHand, sRear);
    }

    // Align shortest-arc hemispheres with base quaternions.
    const alignQ = (bArr, tArr) => {
      _q0.fromArray(bArr);
      _q1.fromArray(tArr);
      if (_q0.dot(_q1) < 0) _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w);
      return Object.freeze(_q1.toArray());
    };

    supportSpec = Object.freeze({
      ...supportSpec,
      quat: alignQ(baseLocalQuats[supportHand], supportSpec.quat),
      baseQuat: Object.freeze(baseLocalQuats[supportHand].slice()),
    });
    reachSpec = Object.freeze({
      pos: Object.freeze(work.hands[reachHand].pos.slice()),
      quat: alignQ(baseLocalQuats[reachHand], work.hands[reachHand].quat),
      baseQuat: Object.freeze(baseLocalQuats[reachHand].slice()),
      swivel: work.hands[reachHand].swivel,
      shape: work.hands[reachHand].shape,
    });

    if (savedPose) {
      figure.applyPose(savedPose);
      figure.root.updateMatrixWorld(true);
    }
  });

  // Timeline windows (slightly overlapping step -> descent and rise -> stepBack for organic flow).
  const tStepEnd = stepDur;
  const tDescStart = Math.max(0, stepDur * 0.85);
  const tDescEnd = tDescStart + descendDur;
  const tHoldEnd = tDescEnd + holdDur;
  const tRiseEnd = tHoldEnd + riseDur;
  const tStepBackStart = returnToRest ? Math.max(tHoldEnd, tRiseEnd - stepBackDur * 0.15) : tHoldEnd;
  const duration = returnToRest ? tStepBackStart + stepBackDur : tHoldEnd;

  const breathRate = 2 * Math.PI * (0.24 + 0.04 * hash01(seed, 101));
  const breathPhase = 2 * Math.PI * hash01(seed, 103);

  const plan = {
    _kind: 'low_work',
    style,
    figure,
    base: clonePose(base),
    frontFoot,
    rearFoot,
    supportHand,
    reachHand,
    kneeSupport,
    duration,
    timings: Object.freeze({ stepDur, descendDur, holdDur, riseDur, stepBackDur, tStepEnd, tDescStart, tDescEnd, tHoldEnd, tRiseEnd, tStepBackStart, returnToRest }),
    stance: Object.freeze({
      frontFootLocal: Object.freeze(frontFootLocal),
      rearFootLocal: Object.freeze(rearFootLocal),
      rearYawLocal,
      crouchHipY,
      crouchHipDx,
      crouchHipDz,
      crouchHipPitch,
      crouchSpinePitch,
      rearHeelPitch,
      headPitchTarget,
      headYawTarget,
    }),
    hands: Object.freeze(supportHand === 0 ? [supportSpec, reachSpec] : [reachSpec, supportSpec]),
    supportGap: supportSpec.measuredGap,
    breath: Object.freeze({ rate: breathRate, phase: breathPhase }),
    comBalance: Object.freeze({
      supportMinZ: Math.min(frontFootLocal[2], rearFootLocal[2]) - RIG.heel * s,
      supportMaxZ: Math.max(frontFootLocal[2], rearFootLocal[2]) + RIG.toe * s,
      pelvisZ: crouchHipDz,
      trunkPitchDeg: (crouchHipPitch + crouchSpinePitch) / DEG,
      rearHeelLiftM: (RIG.ball + RIG.heel) * s * Math.sin(rearHeelPitch),
    }),
    pose(t, outBuf = null) {
      return poseCrouch(plan, t, outBuf);
    },
    apply(t, outBuf = null) {
      return applyLowWork(plan, t, outBuf);
    },
  };
  return Object.freeze(plan);
}

/** Evaluates a crouch / floor-inspection plan at time `t` (seconds). */
export function poseCrouch(planOrFigure, tOrBase = 0, outOrOpts = null) {
  let plan = planOrFigure;
  let t = tOrBase;
  let out = outOrOpts;

  if (!plan || plan._kind !== 'low_work') {
    const { base, opts } = parseArgs(planOrFigure, tOrBase, outOrOpts, 'poseCrouch');
    plan = planCrouch(planOrFigure, base, opts);
    t = opts.u != null ? clamp(opts.u, 0, 1) * plan.timings.tDescEnd : (opts.t ?? plan.timings.tDescEnd + plan.timings.holdDur * 0.5);
    out = opts.out || null;
  }

  if (!Number.isFinite(t)) throw new RangeError(`poseCrouch: time t must be finite (got ${t})`);
  const pose = out ? clonePoseInto(out, plan.base) : clonePose(plan.base);
  const T0 = plan.timings;
  const st = plan.stance;
  const fig = plan.figure;
  const s = fig.dims.scale;
  const root = pose.root;
  const rYaw = root.yaw || 0;

  if (t <= 0 || (T0.returnToRest && t >= plan.duration)) return pose;

  // 1. Rear foot stagger step (clean lift arc, planted = false only while airborne).
  const stepIn = windowEase(t, 0, T0.stepDur);
  const stepOut = T0.returnToRest && T0.stepBackDur > 0 ? windowEase(t, T0.tStepBackStart, T0.stepBackDur) : 0;
  const wStep = clamp(stepIn * (1 - stepOut), 0, 1);

  const bRearLocal = stageToLocal(root, plan.base.feet[plan.rearFoot].pos[0], plan.base.feet[plan.rearFoot].pos[1], plan.base.feet[plan.rearFoot].pos[2], [0, 0, 0]);
  const liftIn = stepIn > 1e-4 && stepIn < 1 - 1e-4 ? Math.sin(Math.PI * stepIn) : 0;
  const liftOut = stepOut > 1e-4 && stepOut < 1 - 1e-4 ? Math.sin(Math.PI * stepOut) : 0;
  const stepLift = Math.max(liftIn, liftOut) * 0.042 * s;

  const rf = pose.feet[plan.rearFoot];
  const rfx = lerp(bRearLocal[0], st.rearFootLocal[0], wStep);
  const rfy = stepLift;
  const rfz = lerp(bRearLocal[2], st.rearFootLocal[2], wStep);
  localToStage(root, rfx, rfy, rfz, rf.pos);
  rf.yaw = lerp(plan.base.feet[plan.rearFoot].yaw || rYaw, rYaw + st.rearYawLocal, wStep);
  rf.planted = stepLift < 1e-4;

  // 2. Crouch depth envelope (trunk tracks descent smoothly and unfolds slightly later on rise).
  const wDown = windowEase(t, T0.tDescStart, T0.descendDur);
  const wUp = T0.returnToRest && T0.riseDur > 0 ? windowEase(t, T0.tHoldEnd, T0.riseDur) : 0;
  const wCrouch = clamp(wDown * (1 - wUp), 0, 1);
  const wTrunkDown = windowEase(t, T0.tDescStart, T0.descendDur);
  const wTrunkUp = T0.returnToRest && T0.riseDur > 0 ? windowEase(t, T0.tHoldEnd + T0.riseDur * 0.16, T0.riseDur * 0.84) : 0;
  const wTrunk = clamp(wTrunkDown * (1 - wTrunkUp), 0, 1);

  // Subtle breathing during hold.
  const holdEnv = clamp(windowEase(t, T0.tDescEnd - 0.15, 0.30) * (1 - (T0.returnToRest ? windowEase(t, T0.tHoldEnd - 0.15, 0.30) : 0)), 0, 1);
  const breath = holdEnv * Math.sin(plan.breath.rate * t + plan.breath.phase);

  // Rear heel lift during crouch (toes stay 100% flat on floor because toeBend === pitch!).
  const heelW = s5(clamp((wCrouch - 0.12) / 0.88, 0, 1));
  rf.pitch = st.rearHeelPitch * heelW;
  rf.toeBend = rf.pitch;

  // Hips & spine (smooth drop during stagger step + exact leg reach guard).
  const stepHipDz = st.rearFootLocal[2] * 0.42 * wStep;
  const stepHipDrop = 0.022 * s * wStep * (1 - wCrouch);
  pose.hips.dx = lerp(plan.base.hips.dx || 0, st.crouchHipDx, wCrouch);
  pose.hips.dy = lerp(plan.base.hips.dy - stepHipDrop, st.crouchHipY, wCrouch) + 0.0025 * s * breath;
  pose.hips.dz = lerp(stepHipDz, st.crouchHipDz, wCrouch);
  ensureLegsGrounded(pose, fig, wStep);
  pose.hips.pitch = lerp(plan.base.hips.pitch || 0, st.crouchHipPitch, wTrunk);
  const spPitch = lerp(plan.base.spine.pitch || 0, st.crouchSpinePitch, wTrunk);
  const spDelta = spPitch - (plan.base.spine.pitch || 0);
  pose.spine.pitch = spPitch;
  if (pose.spineDistribution) {
    pose.spineDistribution.lumbar.pitch += spDelta * 0.42;
    pose.spineDistribution.thoracic.pitch += spDelta * 0.58;
  }
  pose.chestLift = (pose.chestLift || 0) + 0.002 * s * breath;
  pose.head.pitch = lerp(plan.base.head.pitch || 0, st.headPitchTarget, wTrunk) + 0.015 * breath;
  pose.head.yaw = lerp(plan.base.head.yaw || 0, st.headYawTarget, wTrunk);

  // 3. Hands: slight outward X ease during stagger step so hanging sleeves stay clear of hips; support hand tracks front knee.
  const ljFront = legJoints(fig, pose, plan.frontFoot, _legBuf);
  const frontKneeLocal = stageToLocal(root, ljFront.knee[0], ljFront.knee[1], ljFront.knee[2], [0, 0, 0]);

  const bHandLocal = [0, 0, 0];
  const lPos = [0, 0, 0];
  for (let i = 0; i < 2; i++) {
    const spec = plan.hands[i];
    const h = pose.hands[i];
    const bh = plan.base.hands[i];
    const side = i ? 1 : -1;
    const isSup = i === plan.supportHand;
    const wi = isSup
      ? clamp(windowEase(t, T0.tDescStart + T0.descendDur * 0.10, T0.descendDur * 0.90) * (1 - (T0.returnToRest && T0.riseDur > 0 ? windowEase(t, T0.tHoldEnd + T0.riseDur * 0.08, T0.riseDur * 0.84) : 0)), 0, 1)
      : clamp(windowEase(t, T0.tDescStart + T0.descendDur * 0.16, T0.descendDur * 0.84) * (1 - (T0.returnToRest && T0.riseDur > 0 ? windowEase(t, T0.tHoldEnd + T0.riseDur * 0.14, T0.riseDur * 0.86) : 0)), 0, 1);

    stageToLocal(root, bh.pos[0], bh.pos[1], bh.pos[2], bHandLocal);
    // Smooth continuous outward clearance during stagger step so hanging jacket/coat sleeves clear hips with zero jump!
    bHandLocal[0] += side * 0.018 * s * wStep * (1 - wi);
    if (!(wi > 1e-9)) {
      if (wStep > 1e-5) localToStage(root, bHandLocal[0], bHandLocal[1], bHandLocal[2], h.pos);
      continue;
    }
    const sArc = Math.sin(Math.PI * wi);
    const arc = sArc * sArc;

    if (isSup && spec.kneeLocalOff) {
      // Smoothly arc outside the thigh/coat onto the moving front knee so hand NEVER clips trunk or thigh!
      const midLift = Math.sin(Math.PI * wCrouch) ** 2;
      const ktx = frontKneeLocal[0] + spec.kneeLocalOff[0];
      const kty = frontKneeLocal[1] + spec.kneeLocalOff[1];
      const ktz = frontKneeLocal[2] + spec.kneeLocalOff[2];
      lPos[0] = lerp(bHandLocal[0], ktx, wi) + side * (0.075 * arc + 0.025 * midLift) * s;
      lPos[1] = lerp(bHandLocal[1], kty, wi) + (0.048 * arc + 0.022 * midLift) * s;
      lPos[2] = lerp(bHandLocal[2], ktz, wi) + (0.068 * arc + 0.022 * midLift) * s;
    } else {
      // Gentle floorboard inspection micro-trace during hold for `inspect_floor`.
      const inspectX = plan.style === 'inspect_floor' ? 0.014 * s * holdEnv * Math.sin(plan.breath.rate * 0.8 * t + 0.7) : 0;
      const inspectZ = plan.style === 'inspect_floor' ? 0.010 * s * holdEnv * Math.cos(plan.breath.rate * 0.65 * t) : 0;
      lPos[0] = lerp(bHandLocal[0], spec.pos[0], wi) + side * 0.108 * s * arc + inspectX;
      lPos[1] = lerp(bHandLocal[1], spec.pos[1], wi) + 0.044 * s * arc;
      lPos[2] = lerp(bHandLocal[2], spec.pos[2], wi) + 0.080 * s * arc + inspectZ;
    }

    localToStage(root, lPos[0], lPos[1], lPos[2], h.pos);
    h.swivel = lerp(bh.swivel || 0, spec.swivel, wi);
    h.roll = lerp(bh.roll || 0, 0, wi);
    _q0.fromArray(spec.baseQuat);
    _q1.fromArray(spec.quat);
    _q0.slerp(_q1, wi).normalize();
    if (!h.quat) h.quat = [0, 0, 0, 1];
    localQuatToStage(rYaw, _q0, h.quat);
    h.hold = wi;
    h.shape = blendHandShape(resolveHandShape(bh.shape), spec.shape, wi);
  }

  return pose;
}

// ── 2. Half-Kneel ────────────────────────────────────────────────────────────

/**
 * Plans a smooth half-kneel descending the rear knee to measured ground contact (`y = 0`),
 * front foot planted flat, rear toes flexed flat on the ground, and smooth return to standing.
 */
export function planKneel(figure, baseOrOpts = {}, maybeOpts = null) {
  const { base, opts } = parseArgs(figure, baseOrOpts, maybeOpts, 'planKneel');
  const spec = LOW_WORK_STYLES.kneel;
  const frontFoot = resolveFrontFoot(opts);
  const rearFoot = 1 - frontFoot;
  const supportHand = frontFoot;
  const freeHand = rearFoot;
  const kneeSupport = opts.kneeSupport !== false;
  const returnToRest = opts.returnToRest !== false;
  const seed = opts.seed ?? figure.name ?? 1;

  const stepDur = opts.stepDur ?? spec.stepDur;
  const descendDur = opts.descendDur ?? spec.descendDur;
  const holdDur = opts.holdDur ?? spec.holdDur;
  const riseDur = returnToRest ? (opts.riseDur ?? spec.riseDur) : 0;
  const stepBackDur = returnToRest ? (opts.stepBackDur ?? spec.stepBackDur) : 0;
  for (const [k, v] of [['stepDur', stepDur], ['descendDur', descendDur], ['holdDur', holdDur], ['riseDur', riseDur], ['stepBackDur', stepBackDur]]) {
    if (!Number.isFinite(v) || v < 0) throw new RangeError(`planKneel: ${k} must be a non-negative finite number`);
  }

  const s = figure.dims.scale;
  const canonBase = makeCanonicalBase(base);
  const out = bodyOutlineOf(figure);
  const savedPose = figure.pose ? clonePose(figure.pose) : null;

  const sFront = frontFoot ? 1 : -1;
  const sRear = -sFront;

  // Front foot stays planted at base; rear foot steps ~65 cm back so thigh drops vertically to knee on floor!
  const frontFootLocal = canonBase.feet[frontFoot].pos.slice();
  const rearFootLocal = [
    sRear * Math.max(Math.abs(canonBase.feet[rearFoot].pos[0]), 0.125 * s),
    0,
    canonBase.feet[rearFoot].pos[2] - 0.65 * s,
  ];
  const rearYawLocal = sRear * 0.05;
  const rearToePitch = 0.96; // ~55 deg heel lift with toeBend === pitch -> toes flat on floor!
  const rearToeLiftY = 0.0065 * s; // compensates curved shoe-ball sole bevel at 55 deg pitch -> 0 mm floor clip!

  const kneelHipDx = sFront * 0.015 * s;
  const kneelHipDz = -0.155 * s;
  const kneelHipPitch = 0.07;
  const kneelSpinePitch = 0.09; // upright/slightly leaned torso (~9 deg total)

  const baseLocalQuats = [[0, 0, 0, 1], [0, 0, 0, 1]];
  let kneelHipY = 0.48 * s;
  let rearKneeGroundY = 0.002;
  let supportSpec = null;
  let freeSpec = null;

  restClothes(figure, () => {
    figure.applyPose(canonBase);
    figure.root.updateMatrixWorld(true);
    for (let i = 0; i < 2; i++) baseLocalQuats[i] = figure.arms[i].end.quaternion.toArray();

    const work = clonePose(canonBase);
    work.hips.dx = kneelHipDx;
    work.hips.dz = kneelHipDz;
    work.hips.pitch = kneelHipPitch;
    work.spine.pitch = kneelSpinePitch;
    if (work.spineDistribution) {
      work.spineDistribution.lumbar.pitch = kneelSpinePitch * 0.42;
      work.spineDistribution.thoracic.pitch = kneelSpinePitch * 0.58;
    }
    work.feet[rearFoot].pos = [rearFootLocal[0], rearToeLiftY, rearFootLocal[2]];
    work.feet[rearFoot].yaw = rearYawLocal;
    work.feet[rearFoot].pitch = rearToePitch;
    work.feet[rearFoot].toeBend = rearToePitch;
    work.feet[rearFoot].planted = true;

    // Binary search `kneelHipY` so the lowest rear-knee/shin vertex sits cleanly at y = 0.004 m (0 clip, no float!).
    const targetKneeY = 0.0040 * Math.min(1.1, s);
    let lo = 0.34 * s, hi = 0.58 * s;
    for (let it = 0; it < 12; it++) {
      const mid = 0.5 * (lo + hi);
      work.hips.dy = mid;
      figure.applyPose(work);
      figure.root.updateMatrixWorld(true);
      const minY = measureRearKneeLowestY(figure, rearFoot);
      if (minY < targetKneeY) lo = mid;
      else hi = mid;
    }
    kneelHipY = hi;
    work.hips.dy = kneelHipY;
    figure.applyPose(work);
    figure.root.updateMatrixWorld(true);
    rearKneeGroundY = measureRearKneeLowestY(figure, rearFoot);
    out.update(null, { unpressed: true });

    // Stabilizing hand on front knee.
    if (kneeSupport) {
      supportSpec = solveKneeSupportHand(figure, out, work, frontFoot, supportHand);
    } else {
      const ljF = legJoints(figure, work, frontFoot, _legBuf);
      const qS = Q();
      makeLocalHandQuat(V(-sFront * 0.12, -0.88, 0.46), V(-sFront * 0.92, -0.32, 0), qS);
      work.hands[supportHand].pos = [ljF.knee[0] + sFront * 0.11 * s, ljF.knee[1] + 0.02 * s, ljF.knee[2] - 0.06 * s];
      work.hands[supportHand].quat = qS.toArray();
      work.hands[supportHand].hold = 1;
      work.hands[supportHand].roll = 0;
      work.hands[supportHand].shape = HAND_POSES.relaxed;
      solveLowSwivel(figure, out, work, supportHand, { targetAbd: 16, maxAbd: 38 });
      ensureArmClear(figure, out, work, supportHand, sFront);
      supportSpec = Object.freeze({
        pos: Object.freeze(work.hands[supportHand].pos.slice()),
        quat: Object.freeze(work.hands[supportHand].quat.slice()),
        swivel: work.hands[supportHand].swivel,
        shape: HAND_POSES.relaxed,
        measuredGap: null,
        kneeLocalOff: null,
      });
    }

    // Opposite hand rests naturally alongside the rear thigh/hip (or reaches toward optional `opts.target`).
    const qF = Q();
    if (opts.target) {
      const tArr = Array.isArray(opts.target) ? opts.target : [opts.target.x, opts.target.y, opts.target.z];
      const tLoc = stageToLocal(base.root, tArr[0], tArr[1], tArr[2], [0, 0, 0]);
      tLoc[1] = Math.max(tLoc[1], 0.04 * s);
      makeLocalHandQuat(V(-sRear * 0.12, -0.52, 0.84), V(-sRear * 0.16, -0.84, -0.52), qF);
      work.hands[freeHand].pos = tLoc;
      work.hands[freeHand].shape = LOW_HAND_SHAPES.inspect;
    } else {
      makeLocalHandQuat(V(-sRear * 0.08, -0.94, 0.32), V(-sRear * 0.95, -0.22, -0.10), qF);
      work.hands[freeHand].pos = [sRear * 0.235 * figure.build * s, kneelHipY - 0.165 * s, kneelHipDz + 0.085 * s];
      work.hands[freeHand].shape = HAND_POSES.relaxed;
    }
    work.hands[freeHand].quat = qF.toArray();
    work.hands[freeHand].hold = 1;
    work.hands[freeHand].roll = 0;
    solveLowSwivel(figure, out, work, freeHand, { targetAbd: 16, maxAbd: 40, maxBehind: 0.20 });
    ensureArmClear(figure, out, work, freeHand, sRear);

    const alignQ = (bArr, tArr) => {
      _q0.fromArray(bArr);
      _q1.fromArray(tArr);
      if (_q0.dot(_q1) < 0) _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w);
      return Object.freeze(_q1.toArray());
    };

    supportSpec = Object.freeze({
      ...supportSpec,
      quat: alignQ(baseLocalQuats[supportHand], supportSpec.quat),
      baseQuat: Object.freeze(baseLocalQuats[supportHand].slice()),
    });
    freeSpec = Object.freeze({
      pos: Object.freeze(work.hands[freeHand].pos.slice()),
      quat: alignQ(baseLocalQuats[freeHand], work.hands[freeHand].quat),
      baseQuat: Object.freeze(baseLocalQuats[freeHand].slice()),
      swivel: work.hands[freeHand].swivel,
      shape: work.hands[freeHand].shape,
    });

    if (savedPose) {
      figure.applyPose(savedPose);
      figure.root.updateMatrixWorld(true);
    }
  });

  const tDescStart = Math.max(0, stepDur * 0.85);
  const tDescEnd = tDescStart + descendDur;
  const tHoldEnd = tDescEnd + holdDur;
  const tRiseEnd = tHoldEnd + riseDur;
  const tStepBackStart = returnToRest ? Math.max(tHoldEnd, tRiseEnd - stepBackDur * 0.15) : tHoldEnd;
  const duration = returnToRest ? tStepBackStart + stepBackDur : tHoldEnd;

  const breathRate = 2 * Math.PI * (0.22 + 0.04 * hash01(seed, 131));
  const breathPhase = 2 * Math.PI * hash01(seed, 137);

  const plan = {
    _kind: 'low_work',
    style: 'kneel',
    figure,
    base: clonePose(base),
    frontFoot,
    rearFoot,
    supportHand,
    freeHand,
    kneeSupport,
    duration,
    rearKneeGroundY,
    supportGap: supportSpec.measuredGap,
    timings: Object.freeze({ stepDur, descendDur, holdDur, riseDur, stepBackDur, tDescStart, tDescEnd, tHoldEnd, tRiseEnd, tStepBackStart, returnToRest }),
    stance: Object.freeze({
      frontFootLocal: Object.freeze(frontFootLocal),
      rearFootLocal: Object.freeze(rearFootLocal),
      rearYawLocal,
      rearToePitch,
      rearToeLiftY,
      kneelHipY,
      kneelHipDx,
      kneelHipDz,
      kneelHipPitch,
      kneelSpinePitch,
    }),
    hands: Object.freeze(supportHand === 0 ? [supportSpec, freeSpec] : [freeSpec, supportSpec]),
    breath: Object.freeze({ rate: breathRate, phase: breathPhase }),
    pose(t, outBuf = null) {
      return poseKneel(plan, t, outBuf);
    },
    apply(t, outBuf = null) {
      return applyLowWork(plan, t, outBuf);
    },
  };
  return Object.freeze(plan);
}

/** Evaluates a half-kneel plan at time `t` (seconds). */
export function poseKneel(planOrFigure, tOrBase = 0, outOrOpts = null) {
  let plan = planOrFigure;
  let t = tOrBase;
  let out = outOrOpts;

  if (!plan || plan._kind !== 'low_work') {
    const { base, opts } = parseArgs(planOrFigure, tOrBase, outOrOpts, 'poseKneel');
    plan = planKneel(planOrFigure, base, opts);
    t = opts.u != null ? clamp(opts.u, 0, 1) * plan.timings.tDescEnd : (opts.t ?? plan.timings.tDescEnd + plan.timings.holdDur * 0.5);
    out = opts.out || null;
  }

  if (!Number.isFinite(t)) throw new RangeError(`poseKneel: time t must be finite (got ${t})`);
  const pose = out ? clonePoseInto(out, plan.base) : clonePose(plan.base);
  const T0 = plan.timings;
  const st = plan.stance;
  const fig = plan.figure;
  const s = fig.dims.scale;
  const root = pose.root;
  const rYaw = root.yaw || 0;

  if (t <= 0 || (T0.returnToRest && t >= plan.duration)) return pose;

  const stepIn = windowEase(t, 0, T0.stepDur);
  const stepOut = T0.returnToRest && T0.stepBackDur > 0 ? windowEase(t, T0.tStepBackStart, T0.stepBackDur) : 0;
  const wStep = clamp(stepIn * (1 - stepOut), 0, 1);

  const bRearLocal = stageToLocal(root, plan.base.feet[plan.rearFoot].pos[0], plan.base.feet[plan.rearFoot].pos[1], plan.base.feet[plan.rearFoot].pos[2], [0, 0, 0]);
  const liftIn = stepIn > 1e-4 && stepIn < 1 - 1e-4 ? Math.sin(Math.PI * stepIn) : 0;
  const liftOut = stepOut > 1e-4 && stepOut < 1 - 1e-4 ? Math.sin(Math.PI * stepOut) : 0;
  const stepLift = Math.max(liftIn, liftOut) * 0.048 * s;

  const rf = pose.feet[plan.rearFoot];
  localToStage(root, lerp(bRearLocal[0], st.rearFootLocal[0], wStep), stepLift, lerp(bRearLocal[2], st.rearFootLocal[2], wStep), rf.pos);
  rf.yaw = lerp(plan.base.feet[plan.rearFoot].yaw || rYaw, rYaw + st.rearYawLocal, wStep);
  rf.planted = stepLift < 1e-4;

  const wDown = windowEase(t, T0.tDescStart, T0.descendDur);
  const wUp = T0.returnToRest && T0.riseDur > 0 ? windowEase(t, T0.tHoldEnd, T0.riseDur) : 0;
  const wKneel = clamp(wDown * (1 - wUp), 0, 1);

  const holdEnv = clamp(windowEase(t, T0.tDescEnd - 0.15, 0.30) * (1 - (T0.returnToRest ? windowEase(t, T0.tHoldEnd - 0.15, 0.30) : 0)), 0, 1);
  const breath = holdEnv * Math.sin(plan.breath.rate * t + plan.breath.phase);

  // Rear foot rolls smoothly onto flexed toes (`toeBend === pitch` -> toes stay flat on y = 0).
  const toeW = s5(clamp((wKneel - 0.05) / 0.95, 0, 1));
  rf.pitch = st.rearToePitch * toeW;
  rf.toeBend = rf.pitch;
  rf.pos[1] = (root.y || 0) + stepLift + st.rearToeLiftY * toeW;

  // Brief mid-descent/rise forward counterbalance lean so CoM transitions gracefully over the front foot.
  const transLean = Math.sin(Math.PI * wKneel) * 0.14;
  const stepHipDz = st.rearFootLocal[2] * 0.46 * wStep;
  const stepHipDrop = 0.075 * s * wStep * (1 - wKneel);
  pose.hips.dx = lerp(plan.base.hips.dx || 0, st.kneelHipDx, wKneel);
  // Subtle rise-only breathing (+0..+1.5 mm) so knee NEVER dips below y = 0!
  pose.hips.dy = lerp(plan.base.hips.dy - stepHipDrop, st.kneelHipY, wKneel) + 0.0012 * s * (0.5 + 0.5 * breath) * holdEnv;
  pose.hips.dz = lerp(stepHipDz, st.kneelHipDz, wKneel);
  ensureLegsGrounded(pose, fig, wStep);
  pose.hips.pitch = lerp(plan.base.hips.pitch || 0, st.kneelHipPitch, wKneel) + transLean * 0.45;
  const spPitch = lerp(plan.base.spine.pitch || 0, st.kneelSpinePitch, wKneel) + transLean * 0.55;
  const spDelta = spPitch - (plan.base.spine.pitch || 0);
  pose.spine.pitch = spPitch;
  if (pose.spineDistribution) {
    pose.spineDistribution.lumbar.pitch += spDelta * 0.42;
    pose.spineDistribution.thoracic.pitch += spDelta * 0.58;
  }
  pose.chestLift = (pose.chestLift || 0) + 0.0022 * s * breath;
  pose.head.pitch = lerp(plan.base.head.pitch || 0, 0.12, wKneel) + 0.01 * breath;

  const ljFront = legJoints(fig, pose, plan.frontFoot, _legBuf);
  const frontKneeLocal = stageToLocal(root, ljFront.knee[0], ljFront.knee[1], ljFront.knee[2], [0, 0, 0]);
  const bHandLocal = [0, 0, 0];
  const lPos = [0, 0, 0];

  for (let i = 0; i < 2; i++) {
    const spec = plan.hands[i];
    const h = pose.hands[i];
    const bh = plan.base.hands[i];
    const side = i ? 1 : -1;
    const isSup = i === plan.supportHand;
    const wi = isSup
      ? clamp(windowEase(t, T0.tDescStart, T0.descendDur * 0.82) * (1 - (T0.returnToRest && T0.riseDur > 0 ? windowEase(t, T0.tHoldEnd + T0.riseDur * 0.14, T0.riseDur * 0.80) : 0)), 0, 1)
      : wKneel;

    if (!(wi > 1e-9)) continue;
    stageToLocal(root, bh.pos[0], bh.pos[1], bh.pos[2], bHandLocal);
    const sArc = Math.sin(Math.PI * wi);
    const arc = sArc * sArc;

    if (isSup && spec.kneeLocalOff) {
      const midLift = Math.sin(Math.PI * wKneel) ** 2;
      lPos[0] = lerp(bHandLocal[0], frontKneeLocal[0] + spec.kneeLocalOff[0], wi) + side * (0.075 * arc + 0.025 * midLift) * s;
      lPos[1] = lerp(bHandLocal[1], frontKneeLocal[1] + spec.kneeLocalOff[1], wi) + (0.048 * arc + 0.022 * midLift) * s;
      lPos[2] = lerp(bHandLocal[2], frontKneeLocal[2] + spec.kneeLocalOff[2], wi) + (0.068 * arc + 0.022 * midLift) * s;
    } else {
      lPos[0] = lerp(bHandLocal[0], spec.pos[0], wi) + side * 0.060 * s * arc;
      lPos[1] = lerp(bHandLocal[1], spec.pos[1], wi) + 0.025 * s * arc;
      lPos[2] = lerp(bHandLocal[2], spec.pos[2], wi) + 0.045 * s * arc;
    }

    localToStage(root, lPos[0], lPos[1], lPos[2], h.pos);
    h.swivel = lerp(bh.swivel || 0, spec.swivel, wi);
    h.roll = lerp(bh.roll || 0, 0, wi);
    _q0.fromArray(spec.baseQuat);
    _q1.fromArray(spec.quat);
    _q0.slerp(_q1, wi).normalize();
    if (!h.quat) h.quat = [0, 0, 0, 1];
    localQuatToStage(rYaw, _q0, h.quat);
    h.hold = wi;
    h.shape = blendHandShape(resolveHandShape(bh.shape), spec.shape, wi);
  }

  return pose;
}

// ── 3. Floor Pickup (with `anchorsOf` fitted grasp & rigid item carry) ───────

/**
 * Plans a complete floor pickup of a prop (`item`, ideally tagged with `anchorsOf(item).grips`):
 * staggered crouch -> open-hand approach -> fitted grasp -> draw close to body -> smooth rise holding item.
 */
export function planFloorPickup(figure, baseOrOpts = {}, maybeOpts = null) {
  const { base, opts } = parseArgs(figure, baseOrOpts, maybeOpts, 'planFloorPickup');
  const spec = LOW_WORK_STYLES.floor_pickup;
  const item = opts.item ?? null;
  if (!item || !item.isObject3D) {
    throw new TypeError('planFloorPickup: opts.item must be a Three.js Object3D');
  }

  const frontFoot = resolveFrontFoot(opts);
  const rearFoot = 1 - frontFoot;
  const supportHand = frontFoot;
  const pickHand = opts.hand === 0 || opts.hand === 1 ? opts.hand : rearFoot;
  const kneeSupport = opts.kneeSupport !== false && supportHand !== pickHand;
  const gripIndex = opts.gripIndex ?? 0;
  const seed = opts.seed ?? figure.name ?? 1;

  const stepDur = opts.stepDur ?? spec.stepDur;
  const descendDur = opts.descendDur ?? spec.descendDur;
  const graspDur = opts.graspDur ?? spec.graspDur;
  const tuckDur = opts.tuckDur ?? spec.tuckDur;
  const riseDur = opts.riseDur ?? spec.riseDur;
  const stepBackDur = opts.stepBackDur ?? spec.stepBackDur;
  const holdCarryDur = opts.holdCarryDur ?? spec.holdCarryDur;

  for (const [k, v] of [['stepDur', stepDur], ['descendDur', descendDur], ['graspDur', graspDur], ['tuckDur', tuckDur], ['riseDur', riseDur], ['stepBackDur', stepBackDur], ['holdCarryDur', holdCarryDur]]) {
    if (!Number.isFinite(v) || v < 0) throw new RangeError(`planFloorPickup: ${k} must be a non-negative finite number`);
  }

  // Ensure world matrices of item & stage are up-to-date before reading initial item pose & grip anchor.
  item.updateWorldMatrix(true, true);
  if (figure.root.parent) figure.root.parent.updateWorldMatrix(true, true);

  const stage = figure.root.parent;
  const itemStartPos = V();
  const itemStartQuat = Q();
  const itemScale = V();
  item.getWorldPosition(itemStartPos);
  item.getWorldQuaternion(itemStartQuat);
  item.getWorldScale(itemScale);
  if (stage) {
    _m0.copy(stage.matrixWorld).invert().multiply(item.matrixWorld);
    _m0.decompose(itemStartPos, itemStartQuat, itemScale);
  }
  const itemBox = localBoxOf(item);
  const itemRadius = Math.max(
    0.035,
    0.5 * Math.hypot(
      (itemBox.max.x - itemBox.min.x) * itemScale.x,
      (itemBox.max.z - itemBox.min.z) * itemScale.z,
    ),
  );

  // Check `anchorsOf(item)` for exact fitted grasp!
  const itemAnchors = anchorsOf(item);
  const gripAnchor = itemAnchors?.grips?.[gripIndex] ?? itemAnchors?.handle?.[0] ?? null;

  const s = figure.dims.scale;
  const rYaw = base.root.yaw || 0;
  const canonBase = makeCanonicalBase(base);
  const out = bodyOutlineOf(figure);
  const savedPose = figure.pose ? clonePose(figure.pose) : null;

  const sFront = frontFoot ? 1 : -1;
  const sRear = -sFront;
  const sPick = pickHand ? 1 : -1;

  // Compute item center in figure-local space.
  const itemLocal = stageToLocal(base.root, itemStartPos.x, itemStartPos.y, itemStartPos.z, [0, 0, 0]);

  // Fit grasp & determine exact stage hand placement on the floor prop (searching ergonomic approach angles around cylindrical grips!).
  let graspShape = LOW_HAND_SHAPES.fallbackGrip;
  let preGraspShape = LOW_HAND_SHAPES.preGrasp;
  const graspStagePos = [itemStartPos.x, Math.max(itemStartPos.y + 0.04, 0.045 * s), itemStartPos.z];
  const graspStageQuat = [0, 0, 0, 1];
  let approachDirLocal = [0, 1, 0];
  let fitCandidates = [];
  let isThinBail = false;

  if (gripAnchor) {
    // For curved thin handles (e.g. lantern bail radius <= 10 mm), pick stature-calibrated digits & arch drop so outer fingers clear the curve!
    isThinBail = gripAnchor.radius <= 0.010 && gripAnchor.handPose === 'handle_grip' && gripAnchor.role === 'support';
    const bailAnchor = isThinBail && s < 0.92 ? { ...gripAnchor, radius: gripAnchor.radius + 0.0025 } : gripAnchor;
    const fit = isThinBail
      ? fitGrasp(bailAnchor, { figure, tilt: 10, seat: 0.073, thumb: 'wrap', digits: s < 0.92 ? [1, 2] : [1, 2, 3] })
      // The body continues beyond the marked pickup band. Keep the outer
      // fingertips outside the wall throughout the upward pull.
      : fitGrasp(gripAnchor, { figure, tilt: 10, half: Math.max(gripAnchor.length / 2, 0.05 * s) });
    graspShape = fit.shape;
    // Build a matched open pre-grasp shape sharing the EXACT same `contact` standoff as `graspShape` so blending preGrasp->grasp NEVER plunges the wrist into the prop!
    const preContact = graspShape.contact ? graspShape.contact.slice() : [0, -0.020, 0.062];
    preGraspShape = Object.freeze({
      ...LOW_HAND_SHAPES.preGrasp,
      contact: Object.freeze(preContact),
      grasp: Object.freeze(preContact),
    });

    const isCyl = fit.object.kind === 'cylinder' && gripAnchor.handPose !== 'writing_pinch' && gripAnchor.handPose !== 'tripod';
    const flips = opts.flip != null ? [Boolean(opts.flip)] : [false];
    const spins = isThinBail ? [0] : (isCyl ? [0, Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2, (3 * Math.PI) / 4, -(3 * Math.PI) / 4, Math.PI] : [0]);

    for (const flip of flips) {
      for (const spin of spins) {
        let useAnchor = gripAnchor;
        if (Math.abs(spin) > 1e-6) {
          const cs = Math.cos(spin), sn = Math.sin(spin);
          const ax = gripAnchor.x, ay = gripAnchor.y, az = gripAnchor.z;
          useAnchor = {
            ...gripAnchor,
            x: [ax[0] * cs + az[0] * sn, ax[1] * cs + az[1] * sn, ax[2] * cs + az[2] * sn],
            y: ay,
            z: [-ax[0] * sn + az[0] * cs, -ax[1] * sn + az[1] * cs, -ax[2] * sn + az[2] * cs],
          };
        }
        const cand = { pos: [0, 0, 0], quat: [0, 0, 0, 1], hold: 1, shape: fit.shape };
        placeGrasp(cand, fit, useAnchor, figure, { hand: pickHand, flip });
        const aPos = V(), aQuat = Q();
        anchorPose(useAnchor, aPos, aQuat);
        // For curved top bail handles, drop stage Y by stature-calibrated 8–10 mm so the palm & curled digits clear the downward-curving arch!
        if (isThinBail) {
          cand.pos[1] -= (s < 0.92 || s > 1.02) ? 0.010 : 0.008;
        }
        // Approach cleanly along palm-normal (+Z of anchor) so side-gripped bottles aren't entered through their neck!
        const outZ = V(0, 0, 1).applyQuaternion(aQuat);
        if (stage) outZ.applyQuaternion(_q2.copy(stage.getWorldQuaternion(_q1)).invert());
        _q2.setFromAxisAngle(_v5.set(0, 1, 0), -rYaw);
        outZ.applyQuaternion(_q2);
        outZ.y = isThinBail ? Math.max(0.75, outZ.y + 0.40) : clamp(outZ.y + 0.12, 0.05, 0.30);
        outZ.normalize();
        fitCandidates.push({
          stagePos: cand.pos,
          stageQuat: cand.quat,
          localPos: stageToLocal(base.root, cand.pos[0], cand.pos[1], cand.pos[2], [0, 0, 0]),
          localQuat: Q().setFromAxisAngle(_v5.set(0, 1, 0), -rYaw).multiply(_q1.fromArray(cand.quat)).normalize().toArray(),
          approachDir: [outZ.x, outZ.y, outZ.z],
        });
      }
    }
    const c0 = fitCandidates[0];
    graspStagePos[0] = c0.stagePos[0]; graspStagePos[1] = c0.stagePos[1]; graspStagePos[2] = c0.stagePos[2];
    graspStageQuat[0] = c0.stageQuat[0]; graspStageQuat[1] = c0.stageQuat[1]; graspStageQuat[2] = c0.stageQuat[2]; graspStageQuat[3] = c0.stageQuat[3];
    approachDirLocal = c0.approachDir;
  } else {
    const qFallback = Q();
    makeLocalHandQuat(V(-sPick * 0.14, -0.58, 0.80), V(-sPick * 0.14, -0.82, -0.55), qFallback);
    localQuatToStage(rYaw, qFallback, graspStageQuat);
    approachDirLocal = [0, 0.88, -0.47];
  }

  // Convert grasp target to canonical figure-local space.
  let graspLocalPos = stageToLocal(base.root, graspStagePos[0], graspStagePos[1], graspStagePos[2], [0, 0, 0]);
  const graspLocalQuatQ = Q().setFromAxisAngle(_v5.set(0, 1, 0), -rYaw).multiply(_q1.fromArray(graspStageQuat)).normalize();

  // Automatic natural approach half-step when the floor prop sits close to the standing feet (e.g. heavy coat clearance!).
  const isTallHandle = graspLocalPos[1] > 0.24 * s;
  const isOvercoat = figure.build > 1.06;
  const minItemZ = isTallHandle
    ? (0.39 + Math.max(0, figure.build - 0.96) * 0.36) * s
    : (0.36 + Math.max(0, figure.build - 0.96) * 0.24) * s;
  const stepBackZ = Math.max(0, minItemZ - itemLocal[2]);
  const stepSideX = Math.max(0, 0.165 * s - sPick * itemLocal[0]) * (figure.build > 1.02 ? 0.72 : 0.44);
  const hasFrontStep = stepBackZ > 0.012 * s || stepSideX > 0.012 * s;
  const frontStepDur = hasFrontStep ? 0.52 : 0;
  const stanceShiftX = hasFrontStep ? -sPick * stepSideX : 0;
  const stanceShiftZ = hasFrontStep ? -stepBackZ : 0;

  // Staggered foot stance (with optional natural approach half-step so coat hem & knees clear the floor prop!).
  const frontFootLocal = [
    canonBase.feet[frontFoot].pos[0] + stanceShiftX,
    0,
    canonBase.feet[frontFoot].pos[2] + stanceShiftZ,
  ];
  const rearFootLocal = [
    sRear * Math.max(Math.abs(canonBase.feet[rearFoot].pos[0]), 0.132 * s) + stanceShiftX,
    0,
    canonBase.feet[rearFoot].pos[2] - 0.26 * s + stanceShiftZ,
  ];
  const rearYawLocal = sRear * 0.11;

  // Crouch depth adapts automatically while keeping rear shin AND overcoat hem cleanly above y = 0!
  const minSafeHipY = (isOvercoat ? 0.505 : 0.478) * s;
  const lowBonus = clamp((0.20 * s - graspLocalPos[1]) / (0.14 * s), 0, 1);
  const broad = Math.max(0, figure.build - 1.04);
  let crouchHipY = clamp((0.520 - 0.035 * lowBonus) * s + Math.max(0, graspLocalPos[1] - 0.14 * s) * 0.16, minSafeHipY, 0.57 * s);
  let crouchHipDx = clamp(stanceShiftX + sFront * 0.015 * s + (graspLocalPos[0] - stanceShiftX) * 0.20, stanceShiftX - 0.10 * s, stanceShiftX + 0.10 * s);
  let crouchHipDz = stanceShiftZ + (isTallHandle
    ? -0.095 * s
    : clamp((-0.055 + 0.055 * lowBonus) * s + Math.max(0, (graspLocalPos[2] - stanceShiftZ) - 0.36 * s) * 0.32, -0.11 * s, 0.05 * s));
  let crouchHipPitch = isTallHandle ? 0.20 : 0.27 + 0.07 * lowBonus;
  let crouchSpinePitch = isTallHandle ? 0.25 : 0.35 + 0.07 * lowBonus;
  const rearHeelPitch = 0.50 + 0.04 * lowBonus; // ~8.2-8.8 cm rear heel lift

  const baseLocalQuats = [[0, 0, 0, 1], [0, 0, 0, 1]];
  let supportSpec = null;
  let pickGraspSwivel = figure.standingSwivel ?? 0;
  let pickTuckSpec = null;
  let pickCarrySpec = null;
  const handToItemPos = [0, 0, 0];
  const handToItemQuat = [0, 0, 0, 1];

  const alignQ = (bArr, tArr) => {
    _q0.fromArray(bArr);
    _q1.fromArray(tArr);
    if (_q0.dot(_q1) < 0) _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w);
    return Object.freeze(_q1.toArray());
  };

  restClothes(figure, () => {
    figure.applyPose(canonBase);
    figure.root.updateMatrixWorld(true);
    out.update(null, { unpressed: true });
    for (let i = 0; i < 2; i++) baseLocalQuats[i] = figure.arms[i].end.quaternion.toArray();

    // Measure standing chest front Z so carried item stays cleanly clear of dressed coat/chest!
    const standHipY = canonBase.hips.dy;
    let chestFrontZ = 0.12 * s;
    const parentMat = figure.root.parent ? figure.root.parent.matrixWorld : null;
    for (const ly of [standHipY + 0.04 * s, standHipY + 0.12 * s, standHipY + 0.20 * s]) {
      for (let z = 0.32 * s; z >= 0.06 * s; z -= 0.004 * s) {
        let wx = sPick * 0.14 * s, wy = ly, wz = z;
        if (parentMat) { _v0.set(wx, wy, wz).applyMatrix4(parentMat); wx = _v0.x; wy = _v0.y; wz = _v0.z; }
        if (out.depthXYZ(wx, wy, wz, 0.003 * s) > 0) {
          if (z > chestFrontZ) chestFrontZ = z;
          break;
        }
      }
    }

    // Build bottom-of-crouch pose and solve grasp + knee support.
    const work = clonePose(canonBase);
    work.hips.dx = crouchHipDx;
    work.hips.dy = crouchHipY;
    work.hips.dz = crouchHipDz;
    work.hips.pitch = crouchHipPitch;
    work.spine.pitch = crouchSpinePitch;
    if (work.spineDistribution) {
      work.spineDistribution.lumbar.pitch = crouchSpinePitch * 0.42;
      work.spineDistribution.thoracic.pitch = crouchSpinePitch * 0.58;
    }
    work.feet[frontFoot].pos = frontFootLocal.slice();
    work.feet[frontFoot].planted = true;
    work.feet[rearFoot].pos = rearFootLocal.slice();
    work.feet[rearFoot].yaw = rearYawLocal;
    work.feet[rearFoot].pitch = rearHeelPitch;
    work.feet[rearFoot].toeBend = rearHeelPitch;
    work.feet[rearFoot].planted = true;
    work.head.pitch = 0.36;
    work.head.yaw = clamp(Math.atan2(itemLocal[0], Math.max(0.25 * s, itemLocal[2])) * 0.45, -0.35, 0.35);

    figure.applyPose(work);
    figure.root.updateMatrixWorld(true);
    out.update(null, { unpressed: true });

    // Knee support hand.
    if (kneeSupport) {
      supportSpec = solveKneeSupportHand(figure, out, work, frontFoot, supportHand);
      supportSpec = Object.freeze({
        ...supportSpec,
        quat: alignQ(baseLocalQuats[supportHand], supportSpec.quat),
        baseQuat: Object.freeze(baseLocalQuats[supportHand].slice()),
      });
    }

    // Picking hand at floor grasp: pick the candidate orientation with zero residual, zero body clip, and natural wrist alignment!
    let chosenCand = fitCandidates[0] || null;
    if (fitCandidates.length > 1) {
      let bestScore = Infinity;
      for (const cand of fitCandidates) {
        const qCand = alignQ(baseLocalQuats[pickHand], cand.localQuat);
        work.hands[pickHand].pos = cand.localPos.slice();
        work.hands[pickHand].quat = qCand.slice();
        work.hands[pickHand].hold = 1;
        work.hands[pickHand].roll = 0;
        work.hands[pickHand].shape = graspShape;
        const sw = solveLowSwivel(figure, out, work, pickHand, { targetAbd: 16, maxAbd: 42, maxBehind: 0.20 });
        figure.applyPose(work);
        figure.root.updateMatrixWorld(true);
        const dBody = armDepth(figure, pickHand, { outline: out, includeHand: true, from06: true, signed: true, skipUpdate: true });
        const resid = figure.state.hands[pickHand].residual;
        // Measure natural wrist-to-forearm alignment (+Z of hand along forearm) AND prefer outer-side approach on vertical cylinders so forearm clears bottle body!
        const fDir = _v0.subVectors(figure.arms[pickHand].end.position, figure.arms[pickHand].joint.position).normalize();
        const hFwd = _v1.set(0, 0, 1).applyQuaternion(_q1.fromArray(qCand));
        const alignPen = Math.max(0, 0.45 - fDir.dot(hFwd));
        // For vertical cylindrical props (e.g. bottles), approach from the NEAR/OUTER body side (`approachDir.z <= 0`,
        // `approachDir.x * sPick >= -0.1`) AND keep palm-forward (`hFwd.z > 0.15`) so wrist clears thighR, trunk, & carry forearm!
        const nearSidePen = !isThinBail ? Math.max(0, cand.approachDir[2] + 0.20) * 45 : 0;
        const innerLegPen = !isThinBail ? Math.max(0, -0.05 - cand.approachDir[0] * sPick) * 35 : 0;
        const carryAlignPen = !isThinBail ? Math.max(0, 0.25 - hFwd.z) * 40 : 0;
        const qDist = _q0.fromArray(baseLocalQuats[pickHand]).angleTo(_q1);
        const score = Math.max(0, dBody + 0.004 * s) * 2500 + resid * 1200 + nearSidePen + innerLegPen + carryAlignPen + alignPen * 18 + qDist * 0.4 + Math.abs(sw - (figure.standingSwivel ?? 0)) * 0.3;
        if (score < bestScore) {
          bestScore = score;
          chosenCand = cand;
        }
      }
      graspStagePos[0] = chosenCand.stagePos[0]; graspStagePos[1] = chosenCand.stagePos[1]; graspStagePos[2] = chosenCand.stagePos[2];
      graspStageQuat[0] = chosenCand.stageQuat[0]; graspStageQuat[1] = chosenCand.stageQuat[1]; graspStageQuat[2] = chosenCand.stageQuat[2]; graspStageQuat[3] = chosenCand.stageQuat[3];
      graspLocalPos = chosenCand.localPos.slice();
      graspLocalQuatQ.fromArray(chosenCand.localQuat);
      approachDirLocal = chosenCand.approachDir;
    }

    const alignedGraspQ = alignQ(baseLocalQuats[pickHand], graspLocalQuatQ.toArray());
    work.hands[pickHand].pos = graspLocalPos.slice();
    work.hands[pickHand].quat = alignedGraspQ.slice();
    work.hands[pickHand].hold = 1;
    work.hands[pickHand].roll = 0;
    work.hands[pickHand].shape = graspShape;
    pickGraspSwivel = solveLowSwivel(figure, out, work, pickHand, { targetAbd: 16, maxAbd: 42, maxBehind: 0.20 });

    // If the hand is still short of the floor prop (`residual > 0.8 mm`), refine crouch until residual === 0 (never dipping shin or overcoat into floor)!
    for (let it = 0; it < 10 && figure.state.hands[pickHand].residual > 0.0008; it++) {
      crouchHipY = Math.max(minSafeHipY, crouchHipY - 0.006 * s);
      crouchHipDz = Math.min(stanceShiftZ + 0.075 * s, crouchHipDz + 0.016 * s);
      crouchHipPitch = Math.min(0.40, crouchHipPitch + 0.022);
      crouchSpinePitch = Math.min(0.48, crouchSpinePitch + 0.024);
      work.hips.dy = crouchHipY;
      work.hips.dx = crouchHipDx;
      work.hips.dz = crouchHipDz;
      work.hips.pitch = crouchHipPitch;
      work.spine.pitch = crouchSpinePitch;
      if (work.spineDistribution) {
        work.spineDistribution.lumbar.pitch = crouchSpinePitch * 0.42;
        work.spineDistribution.thoracic.pitch = crouchSpinePitch * 0.58;
      }
      figure.applyPose(work);
      figure.root.updateMatrixWorld(true);
      out.update(null, { unpressed: true });
      pickGraspSwivel = solveLowSwivel(figure, out, work, pickHand, { preferSwivel: pickGraspSwivel, targetAbd: 20, maxAbd: 42, maxBehind: 0.20 });
    }
    // If picking forearm or item grazes a dressed chest/coat at grasp, greedily optimize hip (dx, dy, dz, pitch) checking BOTH item mid & top!
    const itemHeightFull = Math.max(0.06, (itemBox.max.y - itemBox.min.y) * itemScale.y);
    const evalClearance = (dx, dy, dz, hp, sp) => {
      work.hips.dx = dx;
      work.hips.dy = dy;
      work.hips.dz = dz;
      work.hips.pitch = hp;
      work.spine.pitch = sp;
      if (work.spineDistribution) {
        work.spineDistribution.lumbar.pitch = sp * 0.42;
        work.spineDistribution.thoracic.pitch = sp * 0.58;
      }
      figure.applyPose(work);
      figure.root.updateMatrixWorld(true);
      out.update(null, { unpressed: true });
      const sw = solveLowSwivel(figure, out, work, pickHand, { preferSwivel: pickGraspSwivel, targetAbd: 24, maxAbd: 44, maxBehind: 0.20 });
      const dArm = armDepth(figure, pickHand, { outline: out, includeHand: true, from06: true, signed: true, skipUpdate: true });
      let dItem = -Infinity;
      for (const hFrac of [0.35, 0.65, 0.92]) {
        const wx = itemLocal[0], wy = itemLocal[1] + itemHeightFull * hFrac, wz = itemLocal[2];
        const di = out.depthXYZ(wx, wy, wz, itemRadius + 0.032 * s);
        if (di > dItem) dItem = di;
      }
      const resid = figure.state.hands[pickHand].residual;
      return { score: Math.max(0, dArm + 0.010 * s) * 2000 + Math.max(0, dItem + 0.010 * s) * 2600 + resid * 4000, dArm, dItem, sw };
    };
    let curClear = evalClearance(crouchHipDx, crouchHipY, crouchHipDz, crouchHipPitch, crouchSpinePitch);
    if (curClear.dArm > -0.010 * s || curClear.dItem > -0.008 * s) {
      const candidates = [
        [crouchHipDx, crouchHipY, crouchHipDz, crouchHipPitch, crouchSpinePitch],
        [crouchHipDx, Math.max(0.43 * s, crouchHipY - 0.08 * s), crouchHipDz - 0.04 * s, 0.16, 0.20],
        [crouchHipDx - sPick * 0.04 * s, Math.max(0.43 * s, crouchHipY - 0.08 * s), stanceShiftZ - 0.12 * s, 0.16, 0.20],
        [stanceShiftX + 0.04 * s, Math.max(0.43 * s, crouchHipY - 0.09 * s), stanceShiftZ - 0.09 * s, 0.18, 0.24],
        [crouchHipDx - sPick * 0.05 * s, crouchHipY, stanceShiftZ - 0.14 * s, 0.18, 0.24],
        [stanceShiftX + 0.02 * s, Math.max(0.43 * s, crouchHipY - 0.06 * s), stanceShiftZ - 0.12 * s, 0.22, 0.28],
      ];
      let best = [crouchHipDx, crouchHipY, crouchHipDz, crouchHipPitch, crouchSpinePitch];
      for (const [cdx, cdy, cdz, chp, csp] of candidates) {
        const dxC = clamp(cdx, stanceShiftX - 0.14 * s, stanceShiftX + 0.14 * s);
        const dyC = clamp(cdy, minSafeHipY, 0.58 * s);
        const dzC = clamp(cdz, stanceShiftZ - 0.18 * s, stanceShiftZ + 0.06 * s);
        const r = evalClearance(dxC, dyC, dzC, chp, csp);
        if (r.score < curClear.score) {
          curClear = r;
          best = [dxC, dyC, dzC, chp, csp];
        }
      }
      [crouchHipDx, crouchHipY, crouchHipDz, crouchHipPitch, crouchSpinePitch] = best;
      evalClearance(crouchHipDx, crouchHipY, crouchHipDz, crouchHipPitch, crouchSpinePitch);
      pickGraspSwivel = curClear.sw;
    }
    if (kneeSupport) {
      // Re-settle front knee support hand after any crouch depth adjustment!
      supportSpec = solveKneeSupportHand(figure, out, work, frontFoot, supportHand);
      supportSpec = Object.freeze({
        ...supportSpec,
        quat: alignQ(baseLocalQuats[supportHand], supportSpec.quat),
        baseQuat: Object.freeze(baseLocalQuats[supportHand].slice()),
      });
    }

    // Measure exact rigid wrist-to-item transform in the REAL stage pose so `applyLowWork` moves `item` with 0 mm drift!
    const stageGraspPose = clonePose(base);
    stageGraspPose.hips.dx = crouchHipDx;
    stageGraspPose.hips.dy = crouchHipY;
    stageGraspPose.hips.dz = crouchHipDz;
    stageGraspPose.hips.pitch = crouchHipPitch;
    stageGraspPose.spine.pitch = crouchSpinePitch;
    if (stageGraspPose.spineDistribution) {
      stageGraspPose.spineDistribution.lumbar.pitch = crouchSpinePitch * 0.42;
      stageGraspPose.spineDistribution.thoracic.pitch = crouchSpinePitch * 0.58;
    }
    localToStage(base.root, frontFootLocal[0], 0, frontFootLocal[2], stageGraspPose.feet[frontFoot].pos);
    localToStage(base.root, rearFootLocal[0], 0, rearFootLocal[2], stageGraspPose.feet[rearFoot].pos);
    stageGraspPose.feet[rearFoot].yaw = rYaw + rearYawLocal;
    stageGraspPose.feet[rearFoot].pitch = rearHeelPitch;
    stageGraspPose.feet[rearFoot].toeBend = rearHeelPitch;
    stageGraspPose.hands[pickHand].pos = graspStagePos.slice();
    stageGraspPose.hands[pickHand].quat = graspStageQuat.slice();
    stageGraspPose.hands[pickHand].hold = 1;
    stageGraspPose.hands[pickHand].roll = 0;
    stageGraspPose.hands[pickHand].swivel = pickGraspSwivel;
    stageGraspPose.hands[pickHand].shape = graspShape;
    figure.applyPose(stageGraspPose);
    figure.root.updateMatrixWorld(true);

    // Compute rigid offset in `arm.end` local space!
    const endNode = figure.arms[pickHand].end;
    _m0.copy(endNode.matrixWorld).invert().multiply(item.matrixWorld);
    _m0.decompose(_v0, _q0, _v1);
    handToItemPos[0] = _v0.x; handToItemPos[1] = _v0.y; handToItemPos[2] = _v0.z;
    handToItemQuat[0] = _q0.x; handToItemQuat[1] = _q0.y; handToItemQuat[2] = _q0.z; handToItemQuat[3] = _q0.w;

    // Solve tucked-close-to-body position while still crouched — anchored to shifted stance so forearm never flips!
    const itemHeight = Math.max(0.06, (itemBox.max.y - itemBox.min.y) * itemScale.y);
    const leanForwardZ = 0.22 * s * Math.sin(crouchHipPitch + crouchSpinePitch);
    const tuckPos = [
      stanceShiftX + sPick * Math.max(0.285 * figure.build * s, 0.21 * s + itemRadius * 1.45),
      isTallHandle ? Math.max(crouchHipY + 0.08 * s, itemHeight + 0.06 * s) : crouchHipY - 0.11 * s,
      stanceShiftZ + Math.max(0.40 * s, chestFrontZ + leanForwardZ + itemRadius + 0.18 * s),
    ];
    work.hands[pickHand].pos = tuckPos.slice();
    work.hands[pickHand].quat = alignedGraspQ.slice();
    const tuckSwivel = solveLowSwivel(figure, out, work, pickHand, { preferSwivel: pickGraspSwivel, targetAbd: 20, maxAbd: 44 });
    ensureArmClear(figure, out, work, pickHand, sPick);
    work.hands[pickHand].pos[2] = Math.max(work.hands[pickHand].pos[2], stanceShiftZ + chestFrontZ + leanForwardZ + itemRadius + 0.14 * s);
    pickTuckSpec = Object.freeze({
      pos: Object.freeze(work.hands[pickHand].pos.slice()),
      quat: alignedGraspQ,
      swivel: work.hands[pickHand].swivel,
    });

    // Solve upright standing carry pose holding item cleanly clear of coat/chest (and wide overcoat forearm!).
    const standWork = clonePose(canonBase);
    const carryPos = [
      sPick * Math.max(0.22 * figure.build * s, 0.17 * s + itemRadius * 1.20),
      standHipY + 0.065 * s,
      Math.max(0.32 * s, chestFrontZ + itemRadius + 0.15 * s),
    ];
    const carryQ = alignQ(alignedGraspQ, alignedGraspQ);
    standWork.hands[pickHand].pos = carryPos.slice();
    standWork.hands[pickHand].quat = carryQ.slice();
    standWork.hands[pickHand].hold = 1;
    standWork.hands[pickHand].roll = 0;
    standWork.hands[pickHand].shape = graspShape;
    figure.applyPose(standWork);
    figure.root.updateMatrixWorld(true);
    out.update(null, { unpressed: true });
    solveLowSwivel(figure, out, standWork, pickHand, { preferSwivel: tuckSwivel, targetAbd: 16, maxAbd: 40 });
    ensureArmClear(figure, out, standWork, pickHand, sPick);
    // Guarantee extra front clearance for the held item itself so item never touches the overcoat!
    standWork.hands[pickHand].pos[2] = Math.max(standWork.hands[pickHand].pos[2], chestFrontZ + itemRadius + 0.075 * s);
    solveLowSwivel(figure, out, standWork, pickHand, { preferSwivel: standWork.hands[pickHand].swivel, targetAbd: 16, maxAbd: 40 });

    pickCarrySpec = Object.freeze({
      pos: Object.freeze(standWork.hands[pickHand].pos.slice()),
      quat: carryQ,
      swivel: standWork.hands[pickHand].swivel,
    });

    if (savedPose) {
      figure.applyPose(savedPose);
      figure.root.updateMatrixWorld(true);
    }
  });

  const tFrontStepStart = stepDur;
  const tDescStart = Math.max(0, stepDur + frontStepDur * 0.85);
  const tDescEnd = tDescStart + descendDur;
  const tGraspEnd = tDescEnd + graspDur;
  const tTuckEnd = tGraspEnd + tuckDur;
  const tRiseStart = tGraspEnd + tuckDur * 0.88;
  const tRiseEnd = tRiseStart + riseDur;
  const tFrontReturnStart = tRiseEnd;
  const tStepBackStart = hasFrontStep ? tFrontReturnStart + frontStepDur : Math.max(tRiseStart, tRiseEnd - stepBackDur * 0.20);
  const tStepBackEnd = tStepBackStart + stepBackDur;
  const duration = tStepBackEnd + holdCarryDur;

  const breathRate = 2 * Math.PI * (0.24 + 0.04 * hash01(seed, 163));
  const breathPhase = 2 * Math.PI * hash01(seed, 167);

  const plan = {
    _kind: 'low_work',
    style: 'floor_pickup',
    figure,
    base: clonePose(base),
    item,
    itemName: item.name || 'floor_item',
    hasAnchor: Boolean(gripAnchor),
    frontFoot,
    rearFoot,
    supportHand,
    pickHand,
    kneeSupport,
    duration,
    supportGap: supportSpec?.measuredGap ?? null,
    timings: Object.freeze({
      stepDur, frontStepDur, descendDur, graspDur, tuckDur, riseDur, stepBackDur, holdCarryDur,
      tFrontStepStart, tDescStart, tDescEnd, tGraspEnd, tTuckEnd, tRiseStart, tRiseEnd, tFrontReturnStart, tStepBackStart, tStepBackEnd,
    }),
    stance: Object.freeze({
      frontFootLocal: Object.freeze(frontFootLocal),
      rearFootLocal: Object.freeze(rearFootLocal),
      stanceShiftX,
      stanceShiftZ,
      hasFrontStep,
      rearYawLocal,
      crouchHipY,
      crouchHipDx,
      crouchHipDz,
      crouchHipPitch,
      crouchSpinePitch,
      rearHeelPitch,
      headYawTarget: clamp(Math.atan2(itemLocal[0], Math.max(0.25 * s, itemLocal[2])) * 0.45, -0.35, 0.35),
    }),
    support: supportSpec,
    pick: Object.freeze({
      graspPos: Object.freeze(graspLocalPos.slice()),
      graspQuat: alignQ(baseLocalQuats[pickHand], graspLocalQuatQ.toArray()),
      baseQuat: Object.freeze(baseLocalQuats[pickHand].slice()),
      graspSwivel: pickGraspSwivel,
      graspShape,
      preGraspShape,
      approachDir: Object.freeze(approachDirLocal),
      isThinBail,
      tuck: pickTuckSpec,
      carry: pickCarrySpec,
    }),
    itemRig: Object.freeze({
      startPos: Object.freeze([itemStartPos.x, itemStartPos.y, itemStartPos.z]),
      startQuat: Object.freeze([itemStartQuat.x, itemStartQuat.y, itemStartQuat.z, itemStartQuat.w]),
      handToItemPos: Object.freeze(handToItemPos),
      handToItemQuat: Object.freeze(handToItemQuat),
    }),
    breath: Object.freeze({ rate: breathRate, phase: breathPhase }),
    pose(t, outBuf = null) {
      return poseFloorPickup(plan, t, outBuf);
    },
    apply(t, outBuf = null) {
      return applyLowWork(plan, t, outBuf);
    },
  };
  return Object.freeze(plan);
}

/** Evaluates a floor-pickup plan at time `t` (seconds). */
export function poseFloorPickup(planOrFigure, tOrBase = 0, outOrOpts = null) {
  let plan = planOrFigure;
  let t = tOrBase;
  let out = outOrOpts;

  if (!plan || plan._kind !== 'low_work') {
    const { base, opts } = parseArgs(planOrFigure, tOrBase, outOrOpts, 'poseFloorPickup');
    plan = planFloorPickup(planOrFigure, base, opts);
    t = opts.u != null ? clamp(opts.u, 0, 1) * plan.duration : (opts.t ?? plan.timings.tGraspEnd);
    out = opts.out || null;
  }

  if (!Number.isFinite(t)) throw new RangeError(`poseFloorPickup: time t must be finite (got ${t})`);
  const pose = out ? clonePoseInto(out, plan.base) : clonePose(plan.base);
  const T0 = plan.timings;
  const st = plan.stance;
  const fig = plan.figure;
  const s = fig.dims.scale;
  const root = pose.root;
  const rYaw = root.yaw || 0;

  if (t <= 0) return pose;

  // 1. Staggered approach step (rear foot first, then optional small front half-step for coat clearance) & clean return.
  const stepIn = windowEase(t, 0, T0.stepDur);
  const stepOut = windowEase(t, T0.tStepBackStart, T0.stepBackDur);
  const wStep = clamp(stepIn * (1 - stepOut), 0, 1);

  const fStepIn = st.hasFrontStep ? windowEase(t, T0.tFrontStepStart, T0.frontStepDur) : 0;
  const fStepOut = st.hasFrontStep ? windowEase(t, T0.tFrontReturnStart, T0.frontStepDur) : 0;
  const wFrontStep = clamp(fStepIn * (1 - fStepOut), 0, 1);

  const bFrontLocal = stageToLocal(root, plan.base.feet[plan.frontFoot].pos[0], plan.base.feet[plan.frontFoot].pos[1], plan.base.feet[plan.frontFoot].pos[2], [0, 0, 0]);
  const fLiftIn = fStepIn > 1e-4 && fStepIn < 1 - 1e-4 ? Math.sin(Math.PI * fStepIn) : 0;
  const fLiftOut = fStepOut > 1e-4 && fStepOut < 1 - 1e-4 ? Math.sin(Math.PI * fStepOut) : 0;
  const frontLift = Math.max(fLiftIn, fLiftOut) * 0.032 * s;
  const ff = pose.feet[plan.frontFoot];
  localToStage(root, lerp(bFrontLocal[0], st.frontFootLocal[0], wFrontStep), frontLift, lerp(bFrontLocal[2], st.frontFootLocal[2], wFrontStep), ff.pos);
  ff.planted = frontLift < 1e-4;

  const bRearLocal = stageToLocal(root, plan.base.feet[plan.rearFoot].pos[0], plan.base.feet[plan.rearFoot].pos[1], plan.base.feet[plan.rearFoot].pos[2], [0, 0, 0]);
  const liftIn = stepIn > 1e-4 && stepIn < 1 - 1e-4 ? Math.sin(Math.PI * stepIn) : 0;
  const liftOut = stepOut > 1e-4 && stepOut < 1 - 1e-4 ? Math.sin(Math.PI * stepOut) : 0;
  const stepLift = Math.max(liftIn, liftOut) * 0.042 * s;

  const rf = pose.feet[plan.rearFoot];
  localToStage(root, lerp(bRearLocal[0], st.rearFootLocal[0], wStep), stepLift, lerp(bRearLocal[2], st.rearFootLocal[2], wStep), rf.pos);
  rf.yaw = lerp(plan.base.feet[plan.rearFoot].yaw || rYaw, rYaw + st.rearYawLocal, wStep);
  rf.planted = stepLift < 1e-4;

  // 2. Crouch descent & smooth rise.
  const wDown = windowEase(t, T0.tDescStart, T0.descendDur);
  const wUp = windowEase(t, T0.tRiseStart, T0.riseDur);
  const wCrouch = clamp(wDown * (1 - wUp), 0, 1);
  const wTrunkDown = windowEase(t, T0.tDescStart, T0.descendDur);
  const wTrunkUp = windowEase(t, T0.tRiseStart + T0.riseDur * 0.16, T0.riseDur * 0.84);
  const wTrunk = clamp(wTrunkDown * (1 - wTrunkUp), 0, 1);

  const heelW = s5(clamp((wCrouch - 0.12) / 0.88, 0, 1));
  rf.pitch = st.rearHeelPitch * heelW;
  rf.toeBend = rf.pitch;

  const carryEnv = windowEase(t, T0.tRiseEnd - 0.2, 0.4);
  const breath = carryEnv * Math.sin(plan.breath.rate * t + plan.breath.phase);

  const stepHipDx = st.stanceShiftX * 0.5 * (wStep + wFrontStep);
  const stepHipDz = (st.rearFootLocal[2] - st.stanceShiftZ) * 0.42 * wStep + st.stanceShiftZ * 0.5 * (wStep + wFrontStep);
  const stepHipDrop = 0.022 * s * Math.max(wStep, wFrontStep) * (1 - wCrouch);
  pose.hips.dx = lerp((plan.base.hips.dx || 0) + stepHipDx, st.crouchHipDx, wCrouch);
  pose.hips.dy = lerp(plan.base.hips.dy - stepHipDrop, st.crouchHipY, wCrouch) + 0.002 * s * breath;
  pose.hips.dz = lerp(stepHipDz, st.crouchHipDz, wCrouch);
  ensureLegsGrounded(pose, fig, Math.max(wStep, wFrontStep));
  pose.hips.pitch = lerp(plan.base.hips.pitch || 0, st.crouchHipPitch, wTrunk);
  const spPitch = lerp(plan.base.spine.pitch || 0, st.crouchSpinePitch, wTrunk);
  const spDelta = spPitch - (plan.base.spine.pitch || 0);
  pose.spine.pitch = spPitch;
  if (pose.spineDistribution) {
    pose.spineDistribution.lumbar.pitch += spDelta * 0.42;
    pose.spineDistribution.thoracic.pitch += spDelta * 0.58;
  }
  pose.chestLift = (pose.chestLift || 0) + 0.002 * s * breath;
  pose.head.pitch = lerp(plan.base.head.pitch || 0, 0.36, wTrunk) + 0.06 * carryEnv;
  pose.head.yaw = lerp(plan.base.head.yaw || 0, st.headYawTarget, wTrunk);

  // 3. Support hand on front knee during crouch & mid-rise.
  if (plan.kneeSupport && plan.support) {
    const sup = plan.support;
    const h = pose.hands[plan.supportHand];
    const bh = plan.base.hands[plan.supportHand];
    const side = plan.supportHand ? 1 : -1;
    const wSup = clamp(
      windowEase(t, T0.tDescStart + T0.descendDur * 0.10, T0.descendDur * 0.90) * (1 - windowEase(t, T0.tRiseStart + T0.riseDur * 0.10, T0.riseDur * 0.82)),
      0,
      1,
    );
    const wStepAny = Math.max(wStep, wFrontStep);
    const stepArmClear = side * 0.042 * s * wStepAny;
    if (wSup > 1e-9) {
      const ljFront = legJoints(fig, pose, plan.frontFoot, _legBuf);
      const fkLocal = stageToLocal(root, ljFront.knee[0], ljFront.knee[1], ljFront.knee[2], [0, 0, 0]);
      const bLocal = stageToLocal(root, bh.pos[0], bh.pos[1], bh.pos[2], [0, 0, 0]);
      const sArc = Math.sin(Math.PI * wSup);
      const arc = sArc * sArc;
      const midLift = Math.sin(Math.PI * wCrouch) ** 2;
      const lx = lerp(bLocal[0] + stepHipDx + stepArmClear, fkLocal[0] + sup.kneeLocalOff[0], wSup) + side * (0.075 * arc + 0.025 * midLift) * s;
      const ly = lerp(bLocal[1], fkLocal[1] + sup.kneeLocalOff[1], wSup) + (0.048 * arc + 0.022 * midLift) * s;
      const lz = lerp(bLocal[2] + stepHipDz, fkLocal[2] + sup.kneeLocalOff[2], wSup) + (0.068 * arc + 0.022 * midLift) * s;
      localToStage(root, lx, ly, lz, h.pos);
      h.swivel = lerp(bh.swivel || 0, sup.swivel, wSup);
      h.roll = lerp(bh.roll || 0, 0, wSup);
      _q0.fromArray(sup.baseQuat);
      _q1.fromArray(sup.quat);
      _q0.slerp(_q1, wSup).normalize();
      if (!h.quat) h.quat = [0, 0, 0, 1];
      localQuatToStage(rYaw, _q0, h.quat);
      h.hold = wSup;
      h.shape = blendHandShape(resolveHandShape(bh.shape), sup.shape, wSup);
    } else if (wStepAny > 1e-6) {
      const bLocal = stageToLocal(root, bh.pos[0], bh.pos[1], bh.pos[2], [0, 0, 0]);
      localToStage(root, bLocal[0] + stepHipDx + stepArmClear, bLocal[1], bLocal[2] + stepHipDz, h.pos);
    }
  }

  // 4. Picking hand: reach -> open pre-grasp -> close onto anchor -> tuck close -> rise to carry.
  const pk = plan.pick;
  const h = pose.hands[plan.pickHand];
  const bh = plan.base.hands[plan.pickHand];
  const bLocal = stageToLocal(root, bh.pos[0], bh.pos[1], bh.pos[2], [0, 0, 0]);

  const wReach = windowEase(t, T0.tDescStart + T0.descendDur * 0.12, T0.descendDur * 0.88);
  const wClose = windowEase(t, T0.tDescEnd, T0.graspDur);
  const wTuck = windowEase(t, T0.tGraspEnd, T0.tuckDur);
  const wCarry = windowEase(t, T0.tRiseStart, T0.riseDur);

  const lPos = [0, 0, 0];
  let swivel = bh.swivel || 0;
  let holdW = 0;

  const sPick = plan.pickHand ? 1 : -1;
  bLocal[0] += sPick * 0.024 * s * wStep * (1 - wReach);

  if (t <= T0.tGraspEnd) {
    // Approach cleanly along outward palm-normal:
    // - curved top bail: seat open hand down onto bail BEFORE fingers curl underneath
    // - vertical cylinder (bottle): curl fingers smoothly around glass AS the palm seats
    const sArc = Math.sin(Math.PI * wReach);
    const wSlideIn = pk.isThinBail
      ? windowEase(t, T0.tDescEnd, T0.graspDur * 0.36)
      : windowEase(t, T0.tDescEnd + T0.graspDur * 0.08, T0.graspDur * 0.72);
    const standoff = 0.072 * s * wReach * (1 - wSlideIn) + 0.048 * s * sArc * sArc;
    const outArc = pk.isThinBail ? 0.075 : 0.135;
    lPos[0] = lerp(bLocal[0] + stepHipDx, pk.graspPos[0], wReach) + (pk.approachDir[0] * standoff + sPick * outArc * s * sArc * sArc);
    lPos[1] = lerp(bLocal[1], pk.graspPos[1], wReach) + pk.approachDir[1] * standoff + (pk.isThinBail ? 0 : 0.045 * s * sArc * sArc);
    lPos[2] = lerp(bLocal[2] + stepHipDz, pk.graspPos[2], wReach) + pk.approachDir[2] * standoff;
    swivel = lerp(bh.swivel || 0, pk.graspSwivel, wReach);
    holdW = s5(clamp(wReach / 0.15, 0, 1));
    _q0.fromArray(pk.baseQuat);
    _q1.fromArray(pk.graspQuat);
    _q0.slerp(_q1, wReach).normalize();
    // Smoothly open into matched-contact pre-grasp on approach, then close gently onto anchor!
    const preW = windowEase(t, T0.tDescStart + T0.descendDur * 0.18, T0.descendDur * 0.52);
    const openShape = blendHandShape(resolveHandShape(bh.shape), pk.preGraspShape, preW);
    const closeW = pk.isThinBail
      ? windowEase(t, T0.tDescEnd + T0.graspDur * 0.24, T0.graspDur * 0.76)
      : windowEase(t, T0.tDescEnd + T0.graspDur * 0.04, T0.graspDur * 0.78);
    h.shape = blendHandShape(openShape, pk.graspShape, closeW);
  } else {
    // Lift close to body (tuck), then rise smoothly into upright carry pose!
    const tx = lerp(pk.graspPos[0], pk.tuck.pos[0], wTuck);
    const ty = lerp(pk.graspPos[1], pk.tuck.pos[1], wTuck);
    const tz = lerp(pk.graspPos[2], pk.tuck.pos[2], wTuck);
    lPos[0] = lerp(tx, pk.carry.pos[0] + stepHipDx, wCarry);
    lPos[1] = lerp(ty, pk.carry.pos[1], wCarry) + 0.002 * s * breath;
    lPos[2] = lerp(tz, pk.carry.pos[2] + stepHipDz, wCarry);
    const swTuck = lerp(pk.graspSwivel, pk.tuck.swivel, wTuck);
    swivel = lerp(swTuck, pk.carry.swivel, wCarry);
    holdW = 1;
    _q0.fromArray(pk.graspQuat);
    _q1.fromArray(pk.carry.quat);
    _q0.slerp(_q1, wCarry).normalize();
    h.shape = pk.graspShape;
  }

  localToStage(root, lPos[0], lPos[1], lPos[2], h.pos);
  h.swivel = swivel;
  h.roll = lerp(bh.roll || 0, 0, holdW);
  if (holdW > 1e-9) {
    if (!h.quat) h.quat = [0, 0, 0, 1];
    localQuatToStage(rYaw, _q0, h.quat);
    h.hold = holdW;
  }

  // Mark prop as held once hand seats into the contact shell so `auditBodies({ things: true })` applies `handHeld`.
  const gripOnFrac = pk.isThinBail ? 0.35 : 0.12;
  if (t >= T0.tDescEnd + T0.graspDur * gripOnFrac) {
    h.grip = { hand: plan.pickHand, target: plan.itemName, active: true };
  } else {
    h.grip = null;
  }

  return pose;
}

// ── 4. Unified Apply Helper (updates figure + held item deterministically!) ──

/**
 * Evaluates and applies any `low_work` plan (`crouch`, `inspect_floor`, `kneel`, `floor_pickup`)
 * to its figure — and for `floor_pickup`, updates the picked `item` transform deterministically
 * (100% bit-exact seek-safe in any frame order).
 */
export function applyLowWork(planOrFigure, tOrBase = 0, outOrOpts = null) {
  let plan = planOrFigure;
  let t = tOrBase;
  let out = outOrOpts;

  if (!plan || plan._kind !== 'low_work') {
    const { base, opts } = parseArgs(planOrFigure, tOrBase, outOrOpts, 'applyLowWork');
    const style = opts.style ?? (opts.item ? 'floor_pickup' : 'crouch');
    if (style === 'kneel') plan = planKneel(planOrFigure, base, opts);
    else if (style === 'floor_pickup') plan = planFloorPickup(planOrFigure, base, opts);
    else plan = planCrouch(planOrFigure, base, opts);
    t = opts.t ?? (opts.u != null ? clamp(opts.u, 0, 1) * plan.duration : plan.duration * 0.5);
    out = opts.out || null;
  }

  let pose;
  if (plan.style === 'kneel') pose = poseKneel(plan, t, out);
  else if (plan.style === 'floor_pickup') pose = poseFloorPickup(plan, t, out);
  else pose = poseCrouch(plan, t, out);

  const fig = plan.figure;
  fig.applyPose(pose);

  // For floor_pickup, place `item` deterministically on floor before lift, or rigidly in the picking hand after lift!
  if (plan.style === 'floor_pickup' && plan.item) {
    const item = plan.item;
    const ir = plan.itemRig;
    const liftStart = plan.timings.tGraspEnd;
    if (t <= liftStart) {
      item.position.set(ir.startPos[0], ir.startPos[1], ir.startPos[2]);
      item.quaternion.set(ir.startQuat[0], ir.startQuat[1], ir.startQuat[2], ir.startQuat[3]);
    } else {
      fig.root.updateWorldMatrix(true, true);
      const endNode = fig.arms[plan.pickHand].end;
      _m0.compose(
        _v0.set(ir.handToItemPos[0], ir.handToItemPos[1], ir.handToItemPos[2]),
        _q0.set(ir.handToItemQuat[0], ir.handToItemQuat[1], ir.handToItemQuat[2], ir.handToItemQuat[3]),
        _v1.set(1, 1, 1),
      );
      _m1.multiplyMatrices(endNode.matrixWorld, _m0);
      if (item.parent) {
        item.parent.updateWorldMatrix(true, false);
        _invParent.copy(item.parent.matrixWorld).invert();
        _m1.premultiply(_invParent);
      }
      _m1.decompose(_v2, _q1, _v3);
      item.position.copy(_v2);
      item.quaternion.copy(_q1);
    }
    item.updateMatrix();
    item.updateWorldMatrix(true, true);
  }

  return pose;
}

void ARM_POSTURE_LIMITS;
