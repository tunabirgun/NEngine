/**
 * NEngine Seek-Safe Character Motion Controllers
 *
 * Every controller is a frame-pure function returning a stage-frame pose (see `figures.js`).
 * Nothing accumulates between frames, guaranteeing bit-exact forward, reverse, and shuffled
 * evaluation. Directly wired to `NEngine/src/kinematics/`:
 * - `planWalk` / `applyWalkCurve` / `applyTurnWalkTurn`: `evalTurnWalkTurn` + `evalGaitPose`
 *   + `createWalkGait` (upright 4-rocker gait, pinned feet) + `evalFollowThroughLag`
 * - `poseSitStand` / `applySitStand` / `poseStandToSit`: Schenkman 4-phase Sit-to-Stand
 *   (forward trunk lean before seat-off!) and Kralj asymmetric Stand-to-Sit
 * - `poseReachAndGrasp` / `planContactHandoff` / `poseCarry` / `posePlaceProp`:
 *   Flash & Hogan curved via-point reach (`evalCurvedReach`), Duhamel acceleration-coupled
 *   pendulum swing (`evalCoupledPendulum`), and rim-pivot tabletop settle (`evalSettleMotion`)
 * - `poseDoorAction` (`evalDoorSwing`), `poseLeverPull` (`evalLeverPull`),
 *   `poseDeskWrite` / `poseTypeHover` (grounded wrist-lock via `evalBreathCycle`),
 *   `poseBookTurn` (`evalConicalPageSchedule` + `evalConicalPageCorner`),
 *   `chainMotionPhases` (`evalQuinticInertialize` zero-overshoot transitions!)
 */

import * as T from '../core/three.js';
import { clamp, lerp, lerpAngle, wrapAngle, glide, hash01, pi, tau } from '../core/math.js';
import {
  evalQuinticInertialize,
  evalCoupledPendulum,
  evalFollowThroughLag,
  evalBreathCycle,
  solve2BoneSoftIK,
  distributeSpine,
  evalGaitPose,
  evalSitToStand,
  evalStandToSit,
  evalTurnWalkTurn,
  evalCurvedReach,
  evalSettleMotion,
  evalDoorSwing,
  evalLeverPull,
  evalConicalPageSchedule,
  evalConicalPageCorner,
  planReachDuration,
  planGait,
  createWalkGait,
  ankleOffset,
  stanceMargin,
} from '../kinematics/index.js';
import { RIG, HAND_PRESETS, resolveHandShape, blendHandShape, reachHandShape, blendPose, clonePose, shoulderSocket } from './figures.js';
import { evalIdleProfile } from './idle_engine.js';
import { materializeSpineDistribution } from './pose_schema.js';
import { evalHeadStageFrame, pivotRimAtLip } from './lip_contact.js';
import { MOTION_TIMING, motionDuration } from './motion_timing.js';
import { planSmoothHandClearance, cachedTurnWalkClearance } from './body_outline.js';
import { seatContextOf, uprightFit } from './seat_postures.js';
import { overFit } from './seat_fit.js';

const _seatRefs = new WeakMap();
const _smooth5 = (u) => { const c = clamp(u, 0, 1); return c * c * c * (10 + c * (6 * c - 15)); };

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const bump = (u) => Math.sin(pi * clamp(u)) ** 2;

const _m = new T.Matrix4();
const _p = new T.Matrix4();
const _s = V();
const _one = V(1, 1, 1);
const _qSwing = new T.Quaternion();
const _qYaw = new T.Quaternion();
const _eSwing = new T.Euler(0, 0, 0, 'XZY');
const _upAxis = V(0, 1, 0);
const GRIP_ENGAGE_THRESHOLD = 0.9;

function resolvePropOwner(obj) {
  for (let o = obj; o; o = o.parent) {
    if (o.userData?.nx?.prop || o.userData?.nx?.furniture || o.userData?.anchors) return o;
  }
  return obj || null;
}

function setPoseGrip(pose, hand, binding) {
  if (!pose || !pose.hands?.[hand]) return;
  pose.hands[hand].grip = binding || null;
  const list = Array.isArray(pose.gripTargets)
    ? pose.gripTargets.filter((g) => g && g.hand !== hand)
    : [];
  if (binding) list.push(binding);
  pose.gripTargets = list;
}

function clearPoseGrip(pose, hand) {
  setPoseGrip(pose, hand, null);
}

/**
 * Stage point for a root-local offset (root at `r`, facing +Z at yaw 0).
 */
export function rootPoint(r, lx, ly, lz) {
  const sn = Math.sin(r.yaw);
  const cs = Math.cos(r.yaw);
  return [r.x + lx * cs + lz * sn, (r.y || 0) + ly, r.z - lx * sn + lz * cs];
}

/**
 * Stage-frame position of a scene object (`stage = figure.root.parent`).
 */
export function stagePointOf(stage, obj, out = V()) {
  obj.getWorldPosition(out);
  return stage ? stage.worldToLocal(out) : out;
}

/**
 * Places `obj` at a stage-frame position and quaternion regardless of parent hierarchy.
 */
export function setStageTransform(obj, stage, pos, quat) {
  _m.compose(pos, quat, _one);
  if (stage) {
    stage.updateWorldMatrix(true, false);
    _m.premultiply(stage.matrixWorld);
  }
  if (obj.parent) {
    obj.parent.updateWorldMatrix(true, false);
    _m.premultiply(_p.copy(obj.parent.matrixWorld).invert());
  }
  _m.decompose(obj.position, obj.quaternion, _s);
  obj.updateWorldMatrix(false, true);
  return obj;
}

/**
 * Moves `prop` so its descendant `anchor` lands on a stage point with a given stage quaternion.
 */
export function alignAnchorTo(prop, anchor, stage, point, quat) {
  const local = V(0, 0, 0);
  for (let o = anchor; o && o !== prop; o = o.parent) {
    o.updateMatrix();
    local.applyMatrix4(o.matrix);
  }
  const pos = V(point[0], point[1], point[2]).sub(local.applyQuaternion(quat));
  return setStageTransform(prop, stage, pos, quat);
}

/**
 * Attach a rigid prop to the solved grasp, including a nested grip offset and
 * authored prop scale. Call after applyPose. The orientation is stage-local.
 * The prop must be a direct child of the figure's stage.
 */
export function createGripBinding(figure, hand, prop, grip, origin = null) {
  if (hand !== 0 && hand !== 1) throw new RangeError('Expected hand 0 or 1');
  const target = grip?.isObject3D ? grip : grip?.node;
  const off = origin || (!grip?.isObject3D && grip?.origin) || null;
  if (!figure.root.parent || figure.root.parent !== prop.parent || !target?.isObject3D) {
    throw new Error('Expected a grip anchor and a common stage for the figure and prop');
  }
  const ox = off ? off[0] : 0, oy = off ? off[1] : 0, oz = off ? off[2] : 0;
  const local = V();
  const chain = [];
  for (let node = target; node !== prop; node = node.parent) {
    if (!node) throw new Error('Grip must belong to the prop');
    chain.push(node);
  }
  return function attach(orientation) {
    local.set(ox, oy, oz);
    for (let i = 0; i < chain.length; i++) {
      const node = chain[i];
      if (node.matrixAutoUpdate) node.updateMatrix();
      local.applyMatrix4(node.matrix);
    }
    prop.quaternion.copy(orientation);
    local.multiply(prop.scale).applyQuaternion(prop.quaternion);
    prop.position.copy(figure.state.hands[hand].grasp).sub(local);
    prop.updateMatrix();
    prop.updateWorldMatrix(true, true);
    return prop;
  };
}

const setHeld = (prop, held) => {
  if (prop?.userData?.nx?.prop) prop.userData.nx.prop.held = held;
};

// ── Idle layering ───────────────────────────────────────────────────────────

/**
 * Layers an idle profile onto a pose while keeping planted feet and desk-locked hands pinned.
 */
export function withIdle(pose, profile) {
  const out = clonePose(pose);
  out.spine.pitch += profile.torso.pitch;
  out.spine.yaw += profile.torso.yaw;
  out.spine.roll += profile.torso.roll;
  out.head.pitch += profile.head.pitch;
  out.head.yaw += profile.head.yaw;
  out.head.roll += profile.head.roll;
  out.chestLift += (profile.torso.chestLift || 0) + (profile.shoulderBreath || 0) * 0.35;
  if (profile.shoulderBreath != null) {
    out.shoulderBreath = (out.shoulderBreath || 0) + profile.shoulderBreath;
  }
  if (out.spineDistribution && profile.spineDistribution) {
    for (const seg of ['lumbar', 'thoracic', 'cervical']) {
      out.spineDistribution[seg].pitch += profile.spineDistribution[seg].pitch;
      out.spineDistribution[seg].yaw += profile.spineDistribution[seg].yaw;
      out.spineDistribution[seg].roll += profile.spineDistribution[seg].roll;
    }
  }
  if (profile.posture !== 'seated') out.hips.dx += profile.weightShift;
  return out;
}

export function poseIdle(figure, base, preset, t, opts = {}) {
  return withIdle(base, evalIdleProfile(preset, t, { seed: figure.name, scale: figure.dims.scale, ...opts }));
}

// ── Locomotion: C2 Cruise, Walk Curves, Perry 4-Rocker Footsteps & Turn-Walk-Turn ─

/**
 * C2 cosine-ramped cruise in [0, 1]: zero velocity & acceleration at both ends, constant cruise between.
 */
export function evalCosCruise(u, r = 0.36) {
  if (!(u > 0)) return 0;
  if (u >= 1) return 1;
  const rr = clamp(r, 0.08, 0.5);
  const ramp = (s) => 0.5 * s - (rr / tau) * Math.sin((pi * s) / rr);
  const area = u < rr ? ramp(u) : u <= 1 - rr ? 0.5 * rr + (u - rr) : 1 - rr - ramp(1 - u);
  return area / (1 - rr);
}

/**
 * Arc-length parameterised walk curve through stage waypoints (`[x, z]` or `[x, y, z]`)
 * with unwrapped heading and smooth start/end facing alignment.
 */
export function buildWalkCurve(waypoints, startYaw = null, endYaw = null, samples = 240) {
  const pts = waypoints.map((p) => (p.length === 2 ? V(p[0], 0, p[1]) : V(p[0], p[1], p[2])));
  const curve = pts.length === 2 ? new T.LineCurve3(pts[0], pts[1]) : new T.CatmullRomCurve3(pts, false, 'centripetal');
  const totalLen = curve.getLength();
  const yaws = new Float64Array(samples + 1);
  const tan = V();
  for (let i = 0; i <= samples; i++) {
    curve.getTangentAt(i / samples, tan);
    const raw = Math.atan2(tan.x, tan.z);
    yaws[i] = i ? yaws[i - 1] + wrapAngle(raw - yaws[i - 1]) : raw;
  }
  const y0 = startYaw == null ? yaws[0] : yaws[0] + wrapAngle(startYaw - yaws[0]);
  const y1 = endYaw == null ? yaws[samples] : yaws[samples] + wrapAngle(endYaw - yaws[samples]);
  const turn = Math.min(0.45, totalLen / 2);
  const pt = V();

  function sample(s) {
    const u = clamp(s / Math.max(1e-6, totalLen));
    const f = u * samples;
    const i = Math.min(samples - 1, Math.floor(f));
    curve.getPointAt(u, pt);
    let yaw = lerp(yaws[i], yaws[i + 1], f - i);
    yaw = lerp(y0, yaw, glide(0, turn, u * totalLen));
    yaw = lerp(yaw, y1, glide(totalLen - turn, totalLen, u * totalLen));
    return { x: pt.x, y: pt.y, z: pt.z, yaw };
  }
  return { totalLen, sample, startYaw: y0, endYaw: y1 };
}

/**
 * Plans a world-pinned walk along arbitrary stage waypoints with Perry 4-rocker footsteps,
 * zero planted-foot slip, gait counter-rotation, and coat-tail follow-through.
 * Omit `endFrame` to walk at `pace` ('slow', 'usual', 'medium', 'fast' or m/s): the body then
 * cruises at that speed. With both frames given, it cruises at 1 / (1 - cruise) of the average.
 */
export function planWalk(figure, {
  waypoints, startFrame, endFrame: lastFrame = null, pace = 'usual', startYaw = null, endYaw = null,
  stride = null, cruise = 0.3, fps = 60, lift = 0.075, pad = null, settleSeconds = 0,
}) {
  if (!Number.isFinite(settleSeconds) || settleSeconds < 0) throw new RangeError('Invalid settling time');
  if (!Number.isFinite(lift) || lift < 0 || (pad != null && (!Number.isFinite(pad) || pad < 0 || pad >= .5))) {
    throw new RangeError('Expected nonnegative foot lift and stance padding in [0, 0.5)');
  }
  const d = figure.dims;
  const curve = buildWalkCurve(waypoints, startYaw, endYaw);
  const L = curve.totalLen;
  const endFrame = lastFrame ?? startFrame + motionDuration('planWalk', { length: L, figure, pace, cruise }, { fps }).frames;
  const span = Math.max(1e-6, endFrame - startFrame);
  const speed = clamp((L * fps) / (span * (1 - cruise)), 0.3, 2.2);
  // Without a stride, step length and cadence follow the walking speed.
  const natural = planGait({ height: d.height, pace: speed });
  const n = Math.max(3, stride != null
    ? Math.round(L / ((1 - cruise) * stride * d.scale)) + 1
    : Math.round((span / fps) * natural.cadence / 60));
  const slot = span / n;
  const margin = pad ?? stanceMargin(speed / Math.sqrt(d.scale));
  const steps = Array.from({ length: n }, (_, k) => ({
    foot: k % 2,
    strike: startFrame + (k + 1 - margin) * slot,
    off: k >= n - 2 ? Infinity : startFrame + (k + 2 + margin) * slot,
    final: k >= n - 2,
  }));
  const gait = createWalkGait({
    ...walkRig(figure),
    steps,
    // Weight shifts before the first heel leaves the ground.
    start: [startFrame + 0.3 * slot, startFrame + (1 + margin) * slot],
    bodyAt: (frame, out) => {
      out.s = L * evalCosCruise((clamp(frame, startFrame, endFrame) - startFrame) / span, cruise);
      return Object.assign(out, curve.sample(out.s));
    },
    placeAt: (s, foot, out) => {
      const c = curve.sample(s);
      const side = foot ? 1 : -1;
      out.x = c.x + side * d.stance * Math.cos(c.yaw);
      out.y = c.y;
      out.z = c.z - side * d.stance * Math.sin(c.yaw);
      out.yaw = c.yaw + side * 0.08;
      return out;
    },
    length: L,
    t0: startFrame,
    t1: endFrame,
    cycle: 2 * slot,
    clearance: 0.2 * lift * d.scale,
  });
  gait.settle(Math.max(2, Math.round(Math.max(0.12, settleSeconds) * fps)));
  const rawPose = (frame) => poseWalk(figure, gait, clamp(frame, startFrame, endFrame), { speed, fps });
  const smoothClear = figure.garments ? planSmoothHandClearance(figure, rawPose, startFrame, endFrame, { step: 2 }) : null;
  const pose = smoothClear ? (frame) => {
    const f = clamp(frame, startFrame, endFrame);
    const u = clamp(gait.pelvisAt(f).env / 0.065, 0, 1);
    return smoothClear.apply(rawPose(f), f, u * u * (3 - 2 * u));
  } : rawPose;
  return {
    pose,
    gait,
    footholds: steps.map((st, k) => {
      const hold = gait.holds[st.foot][(k >> 1) + 1];
      return { pos: [hold.x, hold.y, hold.z], yaw: hold.yaw, foot: st.foot };
    }),
    windows: steps.map((st, k) => [startFrame + (k ? k + margin : 0.3) * slot, st.strike]),
    startFrame,
    endFrame,
    startPose: () => pose(startFrame),
    endPose: () => pose(endFrame),
    curve,
  };
}

/** Leg and shoe geometry of a figure for `createWalkGait`. */
function walkRig(figure) {
  const d = figure.dims;
  const s = d.scale;
  return {
    leg: {
      thigh: RIG.thigh * s, shin: RIG.shin * s, hipX: RIG.hipX * s, stance: d.stance,
      rest: d.hipRest, peak: 0.948 * s, scale: s,
    },
    foot: { ankle: d.ankle, heel: RIG.heel * s, ball: RIG.ball * s, toeTip: 0.073 * s },
  };
}

/** Whole-body walking pose around `createWalkGait`: contralateral arms, counter-rotation, coat lag. */
function poseWalk(figure, gait, t, { speed, fps, armSwing = 0.18, trunkBias = 0 }) {
  const d = figure.dims;
  const p = gait.pelvisAt(t);
  const { env, height } = p;
  const r = { x: p.x, y: p.y, z: p.z, yaw: p.yaw };
  const g = evalGaitPose(p.phase, speed, d.scale, { worldAdvance: false });
  const base = figure.restPose(r);
  if (figure.garments) {
    const cs = Math.cos(r.yaw), sn = Math.sin(r.yaw);
    for (let i = 0; i < 2; i++) {
      const swing = Math.sin(i ? g.leftShoulderPitch : g.rightShoulderPitch) * armSwing * 2.2 * d.scale * env;
      const flex = Math.sin(i ? g.leftElbowFlex : g.rightElbowFlex);
      const ly = height - d.hipRest + 0.025 * d.scale * env * flex + (swing * swing) / (1.05 * d.scale);
      base.hands[i].pos[0] += swing * sn;
      base.hands[i].pos[1] += ly;
      base.hands[i].pos[2] += swing * cs;
      base.hands[i].swivel += -0.06 * env;
      base.hands[i].roll -= 0.14 * env;
    }
  } else {
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const swing = Math.sin(i ? g.leftShoulderPitch : g.rightShoulderPitch) * armSwing * 2.2 * d.scale * env;
      const flex = Math.sin(i ? g.leftElbowFlex : g.rightElbowFlex);
      base.hands[i].pos = rootPoint(
        r,
        side * 0.206 * figure.build * d.scale,
        height - 0.246 * d.scale + 0.025 * d.scale * env * flex + (swing * swing) / (1.05 * d.scale),
        0.052 * d.scale + swing,
      );
      base.hands[i].swivel -= 0.10 * env;
      base.hands[i].roll = -1.32;
    }
  }
  const follow = evalFollowThroughLag(
    (tSec, out) => {
      const b = gait.bodyAt(tSec * fps);
      if (!out) return b;
      out.x = b.x;
      out.y = b.y;
      out.z = b.z;
      out.yaw = b.yaw;
      if (out.pos) {
        out.pos[0] = b.x;
        out.pos[1] = b.y;
        out.pos[2] = b.z;
      }
      return out;
    },
    t / fps,
    { lags: [0.06, 0.12], weights: [0.55, 1.0], dt: 1 / fps },
  );
  const spineYaw = g.thoraxYaw * env - p.turn;
  const spinePitch = (g.trunkPitch + trunkBias) * env;
  return {
    ...base,
    feet: [gait.footAt(0, t), gait.footAt(1, t)],
    hips: { dx: p.sway, dy: height, dz: 0, pitch: g.pelvisPitch * env, yaw: p.turn, roll: p.list },
    spine: { pitch: spinePitch, yaw: spineYaw, roll: -p.list * 0.55 },
    head: { pitch: -0.015 * env, yaw: -spineYaw * 0.4, roll: 0 },
    spineDistribution: distributeSpine(spinePitch, spineYaw, -p.list * 0.55, { gazeStabilize: 0.72 }),
    garmentLag: { trailPitch: follow.tipTrailPitch, lateralWhip: follow.tipLateralWhip },
  };
}

export function applyWalk(figure, plan, frame) {
  return figure.applyPose(plan.pose(frame));
}

/**
 * Convenience alias accepting either a precomputed `planWalk` plan or raw walk-curve options.
 */
export function applyWalkCurve(figure, planOrOpts, frame) {
  const plan = typeof planOrOpts?.pose === 'function' ? planOrOpts : planWalk(figure, planOrOpts);
  return figure.applyPose(plan.pose(frame));
}

/**
 * Cephalocaudal Turn-Walk-Turn pose evaluator powered by `evalTurnWalkTurn` + `evalGaitPose`
 * (`createWalkGait` for the walk, `0.000 mm` planted foot slip, 180 ms head lead, 100 ms thorax lead,
 * `<= 0.095 * scale` lateral sidestep cap, and coat-tail follow-through).
 */
function poseTurnWalkTurnRaw(figure, config, t) {
  const d = figure.dims;
  const cfg = {
    scale: d.scale,
    pelvisHeight: d.hipRest / d.scale,
    stanceHalfWidth: d.stance / d.scale,
    hipHalfWidth: RIG.hipX,
    ankleHeight: RIG.ankleY,
    thighLen: RIG.thigh,
    shankLen: RIG.shin,
    ...config,
  };
  const twt = evalTurnWalkTurn(t, cfg);
  const pathCfg = { ...cfg, pelvisOnly: true };
  const floorY = cfg.floorY ?? 0;
  const r = { x: twt.pelvisPos[0], y: floorY, z: twt.pelvisPos[2], yaw: twt.pelvisYaw };
  const base = figure.restPose(r);

  // Follow-through coat-tail lag from analytical turn-walk-turn root trajectory.
  const follow = evalFollowThroughLag(
    (tauSec, scratch) => {
      const s = evalTurnWalkTurn(tauSec, pathCfg);
      if (scratch) {
        scratch.x = s.pelvisPos[0];
        scratch.y = floorY;
        scratch.z = s.pelvisPos[2];
        scratch.yaw = s.pelvisYaw;
        if (scratch.pos) {
          scratch.pos[0] = s.pelvisPos[0];
          scratch.pos[1] = floorY;
          scratch.pos[2] = s.pelvisPos[2];
        }
        return scratch;
      }
      return { pos: [s.pelvisPos[0], floorY, s.pelvisPos[2]], yaw: s.pelvisYaw };
    },
    t,
    { lags: [0.06, 0.12], weights: [0.55, 1.0] },
  );

  // feet[0] = rightFoot (-X_local); feet[1] = leftFoot (+X_local).
  const feet = [twt.rightFoot, twt.leftFoot].map((f) => ({
    pos: f.pos.slice(), yaw: f.yaw, pitch: f.pitch, toeBend: f.toeBend, rocker: f.rocker, planted: f.isStance,
  }));
  const hipDy = twt.pelvisPos[1] - floorY;

  // Contralateral arm swing. On one-piece figures hang from the live chest-aligned frame so pivot
  // turns carry the arms round the coat; on panels figures stay bit-identical to before.
  const env = twt.walkEnvelope;
  const speed = cfg.walkSpeed ?? 1.25;
  const gait = evalGaitPose(twt.gaitPhase, speed, d.scale, { worldAdvance: false });
  if (figure.garments) {
    const chestFrame = { x: r.x, y: r.y, z: r.z, yaw: r.yaw + twt.relThoraxYaw };
    const restAtChest = figure.restPose(chestFrame);
    const rCs = Math.cos(r.yaw), rSn = Math.sin(r.yaw);
    const cCs = Math.cos(chestFrame.yaw), cSn = Math.sin(chestFrame.yaw);
    for (let i = 0; i < 2; i++) {
      const swingZ = Math.sin(i ? gait.leftShoulderPitch : gait.rightShoulderPitch) * 0.4 * d.scale * env;
      const ly = hipDy - d.hipRest + 0.028 * env * d.scale + (swingZ * swingZ) / (1.05 * d.scale);
      const h = restAtChest.hands[i];
      h.pos[0] += twt.pelvisSway * rCs + swingZ * cSn;
      h.pos[1] += ly;
      h.pos[2] += -twt.pelvisSway * rSn + swingZ * cCs;
      h.swivel += 0.04 * env;
      base.hands[i] = h;
    }
  } else {
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const swingZ = Math.sin(i ? gait.leftShoulderPitch : gait.rightShoulderPitch) * 0.4 * d.scale * env;
      base.hands[i].pos = rootPoint(
        r,
        side * (0.202 + 0.004 * env) * figure.build * d.scale,
        hipDy - (0.256 - 0.028 * env) * d.scale + (swingZ * swingZ) / (1.05 * d.scale),
        (0.048 + 0.004 * env) * d.scale + swingZ,
      );
      base.hands[i].swivel -= 0.10 * env;
    }
  }
  const spineYaw = twt.relThoraxYaw + gait.thoraxYaw * env - twt.pelvisTurn;
  const spinePitch = twt.spine.lumbar.pitch + twt.spine.thoracic.pitch;

  return {
    ...base,
    hips: { dx: twt.pelvisSway, dy: hipDy, dz: 0, pitch: gait.pelvisPitch * env, yaw: twt.pelvisTurn, roll: twt.pelvisList },
    spine: { pitch: spinePitch, yaw: spineYaw, roll: -twt.pelvisList * 0.55 },
    head: { pitch: 0, yaw: twt.relHeadYaw - (spineYaw - twt.relThoraxYaw) * 0.4, roll: 0 },
    spineDistribution: twt.spine,
    garmentLag: { trailPitch: follow.tipTrailPitch, lateralWhip: follow.tipLateralWhip },
    feet,
    turnWalkTurn: twt,
  };
}

export function poseTurnWalkTurn(figure, config, t) {
  const raw = poseTurnWalkTurnRaw(figure, config, t);
  if (!figure.garments) return raw;
  const tEnd = (raw.turnWalkTurn.timings.t3 ?? 0) + 0.5;
  return cachedTurnWalkClearance(figure, config, (tau) => poseTurnWalkTurnRaw(figure, config, tau), raw, t, tEnd);
}

export function planTurnWalkTurn(figure, config, { fps = 60 } = {}) {
  const sample = evalTurnWalkTurn(config.tStart ?? 0, config);
  if (!figure.garments) {
    return {
      pose: (frame) => poseTurnWalkTurnRaw(figure, config, frame / fps),
      poseAtTime: (t) => poseTurnWalkTurnRaw(figure, config, t),
      timings: sample.timings,
    };
  }
  const tEnd = (sample.timings.t3 ?? 0) + 0.5;
  const smoothClear = planSmoothHandClearance(figure, (t) => poseTurnWalkTurnRaw(figure, config, t), 0, tEnd, { step: 2 / fps, gap: -0.002 });
  const poseAtTime = (t) => smoothClear.apply(poseTurnWalkTurnRaw(figure, config, t), t);
  return {
    pose: (frame) => poseAtTime(frame / fps),
    poseAtTime,
    timings: sample.timings,
  };
}

export function applyTurnWalkTurn(figure, config, t) {
  return figure.applyPose(poseTurnWalkTurn(figure, config, t));
}

/**
 * Tread-locked stair ascent or descent. Each tread holds one pinned foot with zero slide.
 * Omit `endFrame` to climb at a self-paced rate.
 */
export function planStairClimb(figure, { base, yaw, rise, run, steps, startFrame, endFrame: lastFrame = null, ascending = true, fps = 60 }) {
  const endFrame = lastFrame ?? startFrame + motionDuration('planStairClimb', { steps }, { fps }).frames;
  const d = figure.dims;
  const sn = Math.sin(yaw);
  const cs = Math.cos(yaw);
  const face = ascending ? yaw : yaw + pi;

  const spot = (tread, foot) => {
    const dist = tread <= 0 ? -0.42 * run : (tread - 0.5) * run;
    const side = (foot ? 1 : -1) * (ascending ? 1 : -1);
    return {
      pos: [base[0] + sn * dist + side * d.stance * cs, base[1] + Math.max(0, tread) * rise, base[2] + cs * dist - side * d.stance * sn],
      yaw: face,
      foot,
    };
  };

  const place = (f) => ({ x: f.pos[0], y: f.pos[1], z: f.pos[2], yaw: f.yaw });
  const treads = [];
  for (let k = 1; k <= steps; k++) treads.push(ascending ? k : steps - k);
  treads.push(ascending ? steps : 0);
  const footholds = treads.map((t, k) => spot(t, k % 2));
  const startTread = ascending ? 0 : steps;
  const from = ascending ? -0.42 * run : (steps - 0.5) * run;
  const to = ascending ? (steps - 0.5) * run : -0.42 * run;
  const groundY = (dist) => {
    const t = dist / run + 0.5;
    const x = t / 0.06;
    return base[1] + rise * 0.06 * (x > 20 ? x : Math.log1p(Math.exp(x)));
  };

  const n = footholds.length;
  const slot = (endFrame - startFrame) / n;
  const pad = 0.16;
  const span = Math.max(1e-6, endFrame - startFrame);
  const bodyAt = (frame, out) => {
    const dist = lerp(from, to, evalCosCruise((clamp(frame, startFrame, endFrame) - startFrame) / span, 0.16));
    out.s = Math.abs(dist - from);
    out.x = base[0] + sn * dist;
    out.y = Math.min(base[1] + steps * rise, groundY(dist));
    out.z = base[2] + cs * dist;
    out.yaw = face;
    return out;
  };
  const rig = walkRig(figure);
  const { rest, scale } = rig.leg;
  // Pelvis height over the stair line, one value per contact: as high as the legs allow with a knee
  // of 12 deg. That is the support leg going up and the lead leg, on its forefoot, going down.
  // Descent also rides high over mid-stance.
  const straight = Math.sqrt(RIG.thigh ** 2 + RIG.shin ** 2 + 2 * RIG.thigh * RIG.shin * Math.cos((12 * pi) / 180)) * scale;
  const lateral = (d.stance - rig.leg.hipX) * 1.2;
  const reachOver = (f, pitch, frame) => {
    const b = bodyAt(frame, {});
    const offset = ankleOffset(pitch, Math.min(pitch, 0.6), rig.foot, [0, 0]);
    const along = (b.x - f.pos[0]) * Math.sin(face) + (b.z - f.pos[2]) * Math.cos(face) - offset[0];
    return f.pos[1] + offset[1] + Math.sqrt(Math.max(0, straight * straight - along * along - lateral * lateral)) - b.y;
  };
  const knots = [{ at: startFrame + 0.2 * slot, y: rest }];
  for (let k = 0; k < n - 1; k++) {
    const contact = startFrame + (k + 1 - pad) * slot;
    const behind = k ? footholds[k - 1] : spot(startTread, 1);
    knots.push({
      at: contact,
      y: Math.min(
        rest + 0.01 * scale,
        reachOver(behind, 0, contact),
        reachOver(behind, 1.05, contact + 2 * pad * slot),
        reachOver(footholds[k], ascending ? 0 : 0.35, contact),
        reachOver(footholds[k], 0, contact + pad * slot),
      ),
    });
  }
  // The last lead leg still reaches while the body settles onto it. Full standing height comes only with
  // the second foot: until it is down, that leg trails and needs the room.
  for (const [wait, below] of [[0.5, 0.0203], [0.75, 0.0203], [1, 0.0102]]) {
    const at = startFrame + (n - 1 - pad + wait) * slot;
    knots.push({ at, y: Math.min(rest - below * scale, reachOver(footholds[n - 2], 0, at)) });
  }
  knots.push({ at: endFrame, y: rest });
  const heightAt = (frame) => {
    let k = 0;
    while (k < knots.length - 2 && frame >= knots[k + 1].at) k++;
    const q = clamp((frame - knots[k].at) / (knots[k + 1].at - knots[k].at));
    const ride = ascending || k === 0 || k >= n - 1 ? 0 : 0.03 * scale;
    return lerp(knots[k].y, knots[k + 1].y, glide(0, 1, q)) + ride * Math.sin(pi * q) ** 2;
  };
  const plan = createWalkGait({
    ...rig,
    steps: footholds.map((f, k) => ({
      foot: f.foot,
      strike: startFrame + (k + 1 - pad) * slot,
      off: k >= n - 2 ? Infinity : startFrame + (k + 2 + pad) * slot,
      final: k >= n - 2,
    })),
    start: [startFrame + 0.3 * slot, startFrame + (1 + pad) * slot],
    stand: [0, 1].map((i) => place(spot(startTread, i))),
    bodyAt,
    placeAt: (s, foot, out) => Object.assign(out, place(spot(startTread, foot))),
    length: Math.abs(to - from),
    t0: startFrame,
    t1: endFrame,
    cycle: 2 * slot,
    clearance: 0.055 * scale,
    stairs: { up: ascending, places: footholds.map(place), heightAt },
  });
  plan.settle(Math.max(2, Math.round(0.2 * fps)));
  const pose = (frame) => poseWalk(figure, plan, clamp(frame, startFrame, endFrame), {
    speed: 0.85, fps, armSwing: 0.13, trunkBias: ascending ? 0.14 : 0.02,
  });
  return {
    pose,
    gait: plan,
    footholds,
    windows: footholds.map((_, k) => [startFrame + (k ? k + pad : 0.3) * slot, startFrame + (k + 1 - pad) * slot]),
    startFrame,
    endFrame,
    startPose: () => pose(startFrame),
    endPose: () => pose(endFrame),
  };
}

export function applyStairClimb(figure, plan, frame) {
  return figure.applyPose(plan.pose(frame));
}

// ── Seated Transfers: Schenkman 4-Phase Sit-to-Stand & Kralj Stand-to-Sit ───

/**
 * Extracts a stage-frame seat descriptor `{ x, y, z, yaw, floorY }` from a chair object.
 */
export function seatSpecOf(figure, chair, facingYaw = null) {
  const stage = figure.root.parent;
  const anchor = chair.getObjectByName(`${chair.name}.seatAnchor`) || chair;
  chair.updateWorldMatrix(true, true);
  const p = stagePointOf(stage, anchor);
  const f = stagePointOf(stage, chair);
  const ahead = chair.localToWorld(V(0, 0, 1));
  if (stage) stage.worldToLocal(ahead);
  const spec = { x: p.x, y: p.y, z: p.z, yaw: facingYaw ?? Math.atan2(ahead.x - f.x, ahead.z - f.z), floorY: f.y };
  let piece = chair;
  let placeIndex = 0;
  for (let o = chair.parent; o; o = o.parent) {
    const places = o.userData?.anchors?.places;
    if (Array.isArray(places)) {
      const idx = places.indexOf(chair);
      if (idx >= 0) { piece = o; placeIndex = idx; break; }
    }
  }
  _seatRefs.set(spec, { piece, place: chair, placeIndex, orig: [spec.x, spec.y, spec.z, spec.yaw, spec.floorY] });
  return spec;
}

/**
 * Biomechanical Sit-to-Stand (`direction = 'stand'`, Schenkman et al. 1990 4-phase transfer
 * with natural 35–45 deg forward trunk lean BEFORE seat-off!) or asymmetric Stand-to-Sit
 * (`direction = 'sit'`, Kralj et al. 1990 eccentric braking descent + damped cushion settle).
 * Feet remain strictly planted throughout (`0.000 mm` slide).
 */
export function poseSitStand(figure, { seat, u, footForward = null, direction = 'stand', peakTrunkLean = null }) {
  if (!Number.isFinite(u)) throw new RangeError(`poseSitStand: u must be finite (got ${u})`);
  const d = figure.dims;
  const ref = _seatRefs.get(seat);
  const sameSpec = ref && Math.abs(seat.x - ref.orig[0]) < 1e-9 && Math.abs(seat.y - ref.orig[1]) < 1e-9
    && Math.abs(seat.z - ref.orig[2]) < 1e-9 && Math.abs(seat.yaw - ref.orig[3]) < 1e-9 && Math.abs((seat.floorY ?? 0) - ref.orig[4]) < 1e-9;
  const ctx = sameSpec && ref.piece ? seatContextOf(figure, ref.piece, { placeIndex: ref.placeIndex }) : null;
  const fit = ctx ? uprightFit(figure, ctx, footForward) : null;

  const r = { x: seat.x, y: seat.floorY ?? 0, z: seat.z, yaw: seat.yaw };
  let ff = footForward ?? 0.36 * d.scale;
  if (fit && fit.pose.feet[0].planted) {
    const fp = fit.pose.feet[0].pos;
    ff = (fp[0] - r.x) * Math.sin(r.yaw) + (fp[2] - r.z) * Math.cos(r.yaw);
  }
  const seatHeightLocal = seat.y - r.y;
  const seated = figure.restPose(r, { posture: 'seated', seatHeight: seatHeightLocal, footForward: ff });
  const standY = d.hipRest;
  const k = clamp(u, 0, 1);

  const kinOpts = {
    floorY: 0,
    seatHeight: seatHeightLocal / d.scale,
    standPelvisY: standY / d.scale,
    footOffsetZ: ff / d.scale,
    ...(peakTrunkLean != null ? { peakTrunkLean } : {}),
  };

  const transfer = direction === 'sit' ? evalStandToSit(k, d.scale, kinOpts) : evalSitToStand(k, d.scale, kinOpts);
  const pose = clonePose(seated);

  // Align exact seated datum at u = 0 / standing datum at u = 1 while preserving Schenkman / Kralj curves.
  const seatYExact = seatHeightLocal + d.seatDrop;
  const rawSeatY = seatHeightLocal + 0.08 * d.scale;
  const dyOffset = seatYExact - rawSeatY;
  const liftFrac = clamp((transfer.pelvisPos[1] - rawSeatY) / Math.max(1e-6, standY - rawSeatY), -0.05, 1.05);

  pose.hips.dy = transfer.pelvisPos[1] + dyOffset * (1 - clamp(liftFrac, 0, 1));
  pose.hips.dz = transfer.pelvisPos[2];
  pose.spine.pitch = transfer.trunkPitch;
  pose.spineDistribution = transfer.spine;
  pose.head.pitch = -0.35 * transfer.trunkPitch;

  const handW = direction === 'sit' ? 1 - glide(0.14, 0.78, k) : glide(0.22, 0.94, k);
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const stand = rootPoint(r, side * 0.202 * figure.build * d.scale, standY - 0.256 * d.scale, ff + 0.048 * d.scale);
    pose.hands[i].pos = pose.hands[i].pos.map((v, q) => lerp(v, stand[q], handW));
    pose.hands[i].shape = blendHandShape(HAND_PRESETS.rest_flat, HAND_PRESETS.relaxed, handW);
    pose.hands[i].swivel = lerp(seated.hands[i].swivel, figure.standingSwivel ?? -0.72, handW);
    pose.hands[i].roll = lerp(0, -1.32, handW);
  }
  if (fit) {
    const w = 1 - clamp((pose.hips.dy - seatYExact) / Math.max(1e-6, standY - seatYExact), 0, 1);
    overFit(figure, ctx, fit, pose, _smooth5(w), 1 - handW);
  }
  pose.sitStandState = transfer;
  return pose;
}

/**
 * A chair transfer whose standing endpoint is a walk-ready root at the feet.
 * Both feet keep the same stance from the seated pause to the first step.
 * During descent, the pelvis travels back before the torso settles over the seat.
 */
export function poseChairTransfer(figure, { seat, u, direction = 'stand', footForward = .265 * figure.scale }) {
  if (direction !== 'stand' && direction !== 'sit') throw new RangeError('Expected stand or sit');
  const start = { x: seat.x, y: seat.floorY ?? 0, z: seat.z, yaw: seat.yaw };
  const [x, y, z] = rootPoint(start, 0, 0, footForward);
  const stand = figure.restPose({ x, y, z, yaw: start.yaw });
  const seated = figure.restPose(start, { posture: 'seated', seatHeight: seat.y - y, footForward });
  const rising = direction === 'stand';
  const phase = clamp(u);
  const advance = rising ? glide(.09, .83, phase) : 1 - glide(.12, .78, phase);
  const height = rising ? glide(.28, .90, phase) : 1 - glide(.16, .79, phase);
  const lean = rising
    ? glide(0, .39, phase) * (1 - glide(.38, 1, phase))
    : glide(0, .53, phase) * (1 - glide(.65, 1, phase));
  const pose = blendPose(seated, stand, height);
  pose.root.x = lerp(start.x, x, advance);
  pose.root.z = lerp(start.z, z, advance);
  pose.spine.pitch = (rising ? .52 : .43) * lean;
  pose.head.pitch = -.33 * pose.spine.pitch;
  pose.feet = stand.feet;
  for (const hand of pose.hands) {
    hand.pos[1] += .055 * figure.scale * lean;
    hand.pos[0] += .085 * figure.scale * lean * Math.sin(start.yaw);
    hand.pos[2] += .085 * figure.scale * lean * Math.cos(start.yaw);
  }
  return pose;
}

/**
 * Turn in place with alternating planted steps, a head lead and lateral loading.
 * Supply linear progress. The turn uses an eased cruise while the feet follow
 * individual arcs, so small finishing steps do not accelerate at mid-turn.
 */
export function poseStepTurn(figure, { root, endYaw, steps, u }) {
  if (!Number.isInteger(steps) || steps < 2) throw new RangeError('A turn needs at least two steps');
  const delta = wrapAngle(endYaw - root.yaw);
  const phase = clamp(u);
  const yaw = root.yaw + delta * evalCosCruise(phase, .22);
  const pose = figure.restPose({ ...root, yaw });
  const first = delta > 0 ? 1 : 0;
  const support = Math.sin(Math.PI * phase);
  const weight = (first ? -1 : 1) * Math.sin(Math.PI * phase * steps);
  pose.hips.dx = .036 * figure.scale * weight * support;
  pose.hips.dy -= .024 * figure.scale * support;
  pose.spine.roll = -.028 * weight * support;
  pose.spine.yaw = delta * (evalCosCruise(phase * 1.12, .22) - evalCosCruise(phase, .22));
  pose.head.yaw = delta * (evalCosCruise(phase * 1.24, .22) - evalCosCruise(phase * 1.12, .22));
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const foot = pose.feet[i];
    let heading = root.yaw;
    let lift = 0;
    for (let j = i === first ? 0 : 1; j < steps; j += 2) {
      const step = glide(j + .065, j + .935, phase * steps);
      const target = j >= steps - 2 ? 1 : (j + 1.45) / steps;
      heading = lerp(heading, root.yaw + delta * target, step);
      lift += Math.sin(Math.PI * step);
    }
    const offset = side * figure.dims.stance;
    foot.pos[0] = root.x + offset * Math.cos(heading);
    foot.pos[1] = (root.y ?? 0) + .026 * figure.scale * lift;
    foot.pos[2] = root.z - offset * Math.sin(heading);
    foot.yaw = heading + side * .09;
    foot.planted = lift < 1e-8;
  }
  return pose;
}

export function applySitStand(figure, opts) {
  return figure.applyPose(poseSitStand(figure, opts));
}

export function poseStandToSit(figure, opts) {
  return poseSitStand(figure, { ...opts, direction: 'sit' });
}

export function applyStandToSit(figure, opts) {
  return figure.applyPose(poseStandToSit(figure, opts));
}

// ── Desk Work with Grounded Wrist-Lock Respiration (`evalBreathCycle`) ──────

/**
 * Seated writing with grounded wrist-lock respiration: thoracic breathing expands the chest
 * via `evalBreathCycle(..., { wristLock: true })` while both hands stay locked on the folio/pen
 * and elbows clear `deskTopY`.
 */
export function poseDeskWrite(figure, { seat, folio, pen, deskTopY, inkU = 0, hand = 0, t = null }) {
  const d = figure.dims;
  const stage = figure.root.parent;
  const pose = poseSitStand(figure, { seat, u: 0 });
  const lines = folio.userData.info.lines;
  const pageTop = folio.userData.info.pageTop;
  const total = clamp(inkU, 0, lines.length - 1e-6);
  const i = Math.floor(total);
  const frac = total - i;
  const line = lines[i];
  const next = lines[Math.min(lines.length - 1, i + 1)];
  const writing = clamp(frac / 0.88);
  const back = clamp((frac - 0.88) / 0.12);
  const sweep = glide(0, 1, back);

  const along = writing * line.length;
  const nibLocal = V(
    lerp(line.x0 + along + 0.0009 * Math.sin(along * 760), next.x0, sweep),
    pageTop + 0.0005 + 0.009 * Math.sin(pi * sweep),
    lerp(line.z + 0.0016 * Math.sin(along * 540 + i), next.z, sweep),
  );
  folio.userData.api.setInk(i + writing);
  folio.updateWorldMatrix(true, false);
  const nib = folio.localToWorld(nibLocal);
  if (stage) stage.worldToLocal(nib);

  const side = hand ? 1 : -1;
  const shoulder = rootPoint(pose.root, side * d.shoulderX, pose.hips.dy + 0.46 * d.scale, 0);
  const lean = V(shoulder[0] - nib.x, 0, shoulder[2] - nib.z).normalize();
  const axis = V(0, 0.66, 0).addScaledVector(lean, 0.62).normalize();
  const quat = new T.Quaternion().setFromUnitVectors(V(1, 0, 0), axis);
  const info = pen.userData.info;
  const nibRoot = V(-info.length / 2, 0.0061, 0);
  const penPos = V().copy(nib).sub(nibRoot.applyQuaternion(quat));
  setStageTransform(pen, stage, penPos, quat);
  setHeld(pen, true);

  const grip = V(-info.length / 2 + info.gripAlong, 0.0061, 0).applyQuaternion(quat).add(penPos);
  const floor = deskTopY + 0.034 * d.scale;
  pose.hands[hand] = {
    pos: grip.toArray(),
    quat: null,
    hold: 0,
    swivel: -0.55,
    roll: 0.35,
    floor,
    shape: HAND_PRESETS.writing_pinch,
  };
  if (pen?.userData?.anchors?.grip) {
    setPoseGrip(pose, hand, { obj: pen, hand, anchor: pen.userData.anchors.grip });
  }
  const other = 1 - hand;
  const rest = folio.localToWorld(V(hand === 0 ? -0.105 : 0.2, pageTop + 0.002, 0.075));
  if (stage) stage.worldToLocal(rest);
  pose.hands[other] = {
    pos: [rest.x, rest.y, rest.z],
    quat: null,
    hold: 0,
    swivel: -0.55,
    roll: 0,
    floor,
    shape: HAND_PRESETS.rest_flat,
  };
  pose.spine.pitch = 0.1;

  // Grounded wrist-lock breathing: thorax expands while wrist targets remain strictly unmoved.
  if (t != null) {
    const bc = evalBreathCycle(t, { rateHz: 0.19, wristLock: true, scale: d.scale });
    pose.chestLift += bc.chestExpansion;
    pose.spine.pitch += bc.thoracicPitch * 0.5;
    pose.wristLocked = bc.wristLocked;
  }
  return pose;
}

export function applyDeskWrite(figure, opts) {
  return figure.applyPose(poseDeskWrite(figure, opts));
}

/**
 * Seated or standing typing with grounded wrist-lock respiration (`evalBreathCycle`).
 */
export function poseTypeHover(figure, { seat = null, base = null, typewriter, deskTopY, t, rate = 4.6 }) {
  const d = figure.dims;
  const stage = figure.root.parent;
  const pose = base ? clonePose(base) : poseSitStand(figure, { seat, u: 0 });
  const A = typewriter.userData.anchors;
  const phase = t * rate;
  const k = Math.floor(phase);
  const frac = phase - k;
  const offset = (q, i) => (hash01(`key${i}`, q) - 0.5) * 0.09;
  const cyc = ((phase / 46) % 1 + 1) % 1;
  const ret = 0.035; // ~0.35 s smooth carriage return at 4.6 keys/s
  typewriter.userData.api.setCarriage(cyc < 1 - ret ? cyc / (1 - ret) : 1 - glide(1 - ret, 1, cyc));

  const bc = evalBreathCycle(t, { rateHz: 0.21, wristLock: true, scale: d.scale });
  pose.chestLift += bc.chestExpansion;
  pose.spine.pitch = (pose.spine.pitch || 0) + 0.07 + bc.thoracicPitch * 0.35;
  pose.wristLocked = bc.wristLocked; // Guarantee: wristOffsetY === 0

  for (let i = 0; i < 2; i++) {
    const home = stagePointOf(stage, i ? A.homeL : A.homeR);
    const active = (idx) => (hash01('hand', idx) > 0.5) === Boolean(i);
    const dip = active(k) ? Math.sin(pi * frac) ** 2 : 0;
    const lateral = lerp(offset(k - 1, i), offset(k, i), glide(0, 1, frac));
    const row = lerp(hash01(`row${i}`, k - 1), hash01(`row${i}`, k), glide(0, 1, frac)) - 0.5;
    const side = V(1, 0, 0).applyQuaternion(figure.stageQuat(typewriter));
    const fore = V(0, 0, 1).applyQuaternion(figure.stageQuat(typewriter));
    home.addScaledVector(side, lateral).addScaledVector(fore, row * 0.05);
    pose.hands[i] = {
      pos: [home.x, home.y + 0.012 * d.scale - 0.009 * dip + bc.wristOffsetY, home.z],
      quat: null,
      hold: 0,
      swivel: -0.55,
      roll: 0,
      floor: deskTopY + 0.034 * d.scale,
      shape: HAND_PRESETS.type_hover,
    };
  }
  return pose;
}

export function applyTypeHover(figure, opts) {
  return figure.applyPose(poseTypeHover(figure, opts));
}

// ── Reach, Grasp, Coupled-Pendulum Carry, Handoff & Tabletop Settle ─────────

/**
 * Bring an elbow floor in from far below, so clearance builds during the reach instead of
 * lifting a hanging elbow on its first frame.
 */
function fadeFloor(from, to, u, scale) {
  if (to == null) return from;
  const w = glide(0, 1, u);
  if (w >= 1) return to;
  if (from != null) return lerp(from, to, w);
  return w > 1e-9 ? to - 0.25 * scale * (1 / w - 1) : null;
}

/**
 * Curved via-point minimum-jerk reach with Jeannerod prehension aperture & early forearm
 * pronation powered by `evalCurvedReach`. `u = 0` leaves `base` untouched; `u = 1` lands
 * identically on the target grip.
 */
export function poseReachAndGrasp(
  figure,
  base,
  {
    hand,
    target,
    u,
    shape = 'handle_grip',
    lift = 0.05,
    bow = 0.028,
    floor = null,
    duration = 0.65,
    objectWidth = 0.075,
    prop = null,
    obj = null,
    anchor = null,
    offset = null,
    localPoint = null,
  },
) {
  const pose = clonePose(base);
  const uc = clamp(u, 0, 1);
  if (uc <= 0) return pose;

  const from = base.hands[hand];
  const to = target.isObject3D ? figure.stagePoint(target).toArray() : target;
  const grip = typeof shape === 'string' ? HAND_PRESETS[shape] : shape;
  const reach = evalCurvedReach(from.pos, to, uc, {
    scale: figure.dims.scale,
    side: hand ? 'left' : 'right',
    arcLift: lift,
    arcBow: bow,
    duration,
    objectWidth,
    pronationStart: from.roll || 0,
    pronationTarget: from.roll || 0,
  });

  // Jeannerod peak grip aperture opens fingers smoothly around 68% MT before closing flush onto grip.
  const openPeak = clamp((reach.gripApertureRatio - 1.0) / 0.25, 0, 1);
  const closeW = glide(0.62, 1, uc);
  const handShape =
    uc >= 1
      ? grip
      : reachHandShape(from.shape, grip, { openW: Math.max(openPeak, glide(0, 0.55, uc) * (1 - closeW)) * 0.9, closeW, u: uc, seconds: duration });

  pose.hands[hand] = {
    ...from,
    pos: reach.position.slice(),
    floor: fadeFloor(from.floor, floor, uc, figure.dims.scale),
    swivel: lerp(from.swivel ?? -0.58, -0.56, reach.transportProgress),
    shape: handShape,
  };
  const gripAnchor = anchor || (target?.isObject3D ? target : null);
  const gripObj = obj || prop || (gripAnchor?.isObject3D ? resolvePropOwner(gripAnchor) : null);
  if (uc >= GRIP_ENGAGE_THRESHOLD && (gripAnchor || gripObj)) {
    const binding = {
      obj: gripObj || gripAnchor,
      hand,
      anchor: gripAnchor || gripObj,
    };
    if (offset) binding.offset = Array.isArray(offset) ? offset.slice() : offset;
    if (localPoint) binding.localPoint = Array.isArray(localPoint) ? localPoint.slice() : localPoint;
    setPoseGrip(pose, hand, binding);
  } else {
    clearPoseGrip(pose, hand);
  }
  return pose;
}

export function applyReachAndGrasp(figure, base, opts) {
  return figure.applyPose(poseReachAndGrasp(figure, base, opts));
}

/**
 * Contact handoff of a carried prop between two figures with Flash & Hogan curved reach arcs
 * AND Duhamel acceleration-coupled pendulum swing (`evalCoupledPendulum`) so lanterns or
 * hanging objects swing naturally under the hand and settle smoothly without grip slip.
 */
export function planContactHandoff({
  giver,
  receiver,
  giverHand = 0,
  receiverHand = 0,
  prop,
  grip,
  meet,
  offset = [0.04, 0, 0],
  giverCarry,
  receiverCarry,
  frames,
  fps = 60,
  pendulum = true,
  pendulumLength = null,
  pendulumDamping = 0.28,
}) {
  if (frames.release - frames.contact < 4) {
    throw new Error('planContactHandoff: the shared window needs at least 4 frames');
  }
  const stage = giver.root.parent;
  const pLen = pendulumLength ?? prop.userData.info?.pendulumLength ?? 0.26;
  const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
  const mix = (a, b, w) => [lerp(a[0], b[0], w), lerp(a[1], b[1], w), lerp(a[2], b[2], w)];

  function evaluate(frame) {
    const toMeet = glide(frames.reach, frames.contact, frame);
    const away = glide(frames.release, frames.retreat, frame);
    const giverTarget = mix(giverCarry(frame), meet, toMeet);
    const propGrip = mix(giverTarget, add(receiverCarry(frame), offset, -1), away);
    const phase = frame < frames.contact ? 'approach' : frame <= frames.release ? 'shared' : 'received';
    return { phase, propGrip, giverTarget, receiverTarget: add(propGrip, offset), toMeet, away };
  }

  const gripAtTime = (tSec) => evaluate(tSec * fps).propGrip;

  function apply(frame, giverBase, receiverBase, { yaw = 0 } = {}) {
    const e = evaluate(frame);
    const gPose = clonePose(giverBase);
    const rPose = clonePose(receiverBase);
    const gh = gPose.hands[giverHand];
    const rh = rPose.hands[receiverHand];
    const hold = HAND_PRESETS.handle_grip;

    // Giver holds through release, opens, and retreats via single-eased Flash & Hogan curved path.
    const retreatSpan = Math.max(1, frames.retreat - frames.release);
    const retreatStart = frames.release + 0.12 * retreatSpan;
    const retreatLin = clamp((frame - retreatStart) / Math.max(1, frames.retreat - retreatStart), 0, 1);
    const giverArc = evalCurvedReach(e.giverTarget, gh.pos, retreatLin, {
      scale: giver.dims.scale,
      side: giverHand ? 'left' : 'right',
      arcLift: 0.025,
      arcBow: 0.015,
    });
    gPose.hands[giverHand] = {
      ...gh,
      pos: retreatLin <= 0 ? e.giverTarget : giverArc.position.slice(),
      swivel: -0.58,
      shape: reachHandShape(hold, gh.shape, {
        openW: glide(0, 0.4, e.away), closeW: glide(0.45, 1, e.away), peak: 0.4,
        u: clamp((frame - frames.release) / retreatSpan), seconds: retreatSpan / fps,
      }),
    };

    // Receiver reaches with single-eased Flash & Hogan curved arc and Jeannerod aperture closing onto contact.
    const reachLin = clamp((frame - frames.reach) / Math.max(1, frames.contact - frames.reach), 0, 1);
    // Reach for the meeting point, not for the prop while it is still at the giver's side.
    const recvArc = evalCurvedReach(rh.pos, add(meet, offset), reachLin, {
      scale: receiver.dims.scale,
      side: receiverHand ? 'left' : 'right',
      arcLift: 0.04,
      arcBow: 0.022,
    });
    rPose.hands[receiverHand] = {
      ...rh,
      pos: reachLin <= 0 ? rh.pos : reachLin >= 1 ? e.receiverTarget : recvArc.position.slice(),
      swivel: -0.58,
      shape: reachHandShape(rh.shape, hold, {
        openW: 0.9 * glide(0, 0.5, reachLin) * (1 - glide(0.6, 1, reachLin)), closeW: glide(0.6, 1, reachLin),
        u: reachLin, seconds: (frames.contact - frames.reach) / fps,
      }),
    };

    // Automatic grip target propagation whenever giver or receiver engagement weight >= 0.9.
    const giverEngage = e.phase !== 'received' ? 1 : 0;
    const receiverEngage = e.phase !== 'approach' ? 1 : 0;
    if (giverEngage >= GRIP_ENGAGE_THRESHOLD) {
      setPoseGrip(gPose, giverHand, { obj: prop, hand: giverHand, anchor: grip });
    } else {
      clearPoseGrip(gPose, giverHand);
    }
    if (receiverEngage >= GRIP_ENGAGE_THRESHOLD) {
      setPoseGrip(rPose, receiverHand, {
        obj: prop,
        hand: receiverHand,
        anchor: grip,
        offset: Array.isArray(offset) ? offset.slice() : offset,
      });
    } else {
      clearPoseGrip(rPose, receiverHand);
    }

    giver.applyPose(gPose);
    receiver.applyPose(rPose);

    // Duhamel causal acceleration-coupled pendulum swing driven by hand trajectory.
    let swing = { thetaX: 0, thetaZ: 0 };
    if (pendulum) {
      swing = evalCoupledPendulum(gripAtTime, frame / fps, {
        length: pLen,
        damping: pendulumDamping,
        dtAccel: 1 / fps,
      });
    }

    _qYaw.setFromAxisAngle(_upAxis, yaw);
    if (typeof prop.userData.api?.setSwing === 'function') {
      // Transform world swing angles into prop-local yaw frame so grip stays 0.000 mm pinned.
      const cy = Math.cos(-yaw);
      const sy = Math.sin(-yaw);
      const localRx = swing.thetaX * cy - swing.thetaZ * sy;
      const localRz = swing.thetaX * sy + swing.thetaZ * cy;
      prop.userData.api.setSwing(localRx, localRz);
      alignAnchorTo(prop, grip, stage, e.propGrip, _qYaw);
    } else if (pendulum) {
      _eSwing.set(swing.thetaX, yaw, swing.thetaZ, 'XZY');
      _qSwing.setFromEuler(_eSwing);
      alignAnchorTo(prop, grip, stage, e.propGrip, _qSwing);
    } else {
      alignAnchorTo(prop, grip, stage, e.propGrip, _qYaw);
    }
    setHeld(prop, true);

    const at = stagePointOf(stage, grip);
    const giverError = e.phase === 'received' ? 0 : giver.state.hands[giverHand].grasp.distanceTo(at);
    const receiverError =
      e.phase === 'approach'
        ? 0
        : receiver.state.hands[receiverHand].grasp.distanceTo(at.add(V(offset[0], offset[1], offset[2])));
    return { ...e, swing, giverError, receiverError, giverPose: gPose, receiverPose: rPose };
  }

  return { evaluate, apply, sharedFrames: frames.release - frames.contact + 1, frames };
}

/**
 * Computes a comfortable side-carry stage grip point for one hand of `pose`.
 */
export function carryPoint(figure, pose, hand, { forward = 0.14, out = 0.07, drop = 0.1 } = {}) {
  const d = figure.dims;
  const side = hand ? 1 : -1;
  return rootPoint(
    pose.root,
    side * (d.shoulderX + out * d.scale) + (pose.hips.dx || 0),
    pose.hips.dy - drop * d.scale,
    forward * d.scale + (pose.hips.dz || 0),
  );
}

/**
 * Carries `prop` by `grip` in one hand of `base`, optionally driving coupled pendulum swing
 * when `posFn` and `t` are supplied.
 */
export function poseCarry(
  figure,
  base,
  { hand, prop, grip, point = null, yaw = null, shape = 'handle_grip', posFn = null, t = null, pendulumLength = null, pendulumDamping = 0.28 },
) {
  const pose = clonePose(base);
  const at = point || carryPoint(figure, base, hand);
  const propYaw = yaw ?? base.root.yaw;
  pose.hands[hand] = { ...pose.hands[hand], pos: at, swivel: -0.58, shape: HAND_PRESETS[shape] || shape };

  _qYaw.setFromAxisAngle(_upAxis, propYaw);
  if (posFn && t != null) {
    const swing = evalCoupledPendulum(posFn, t, {
      length: pendulumLength ?? prop.userData.info?.pendulumLength ?? 0.26,
      damping: pendulumDamping,
    });
    if (typeof prop.userData.api?.setSwing === 'function') {
      const cy = Math.cos(-propYaw);
      const sy = Math.sin(-propYaw);
      prop.userData.api.setSwing(swing.thetaX * cy - swing.thetaZ * sy, swing.thetaX * sy + swing.thetaZ * cy);
      alignAnchorTo(prop, grip, figure.root.parent, at, _qYaw);
    } else {
      _eSwing.set(swing.thetaX, propYaw, swing.thetaZ, 'XZY');
      _qSwing.setFromEuler(_eSwing);
      alignAnchorTo(prop, grip, figure.root.parent, at, _qSwing);
    }
  } else {
    alignAnchorTo(prop, grip, figure.root.parent, at, _qYaw);
  }
  setHeld(prop, true);
  setPoseGrip(pose, hand, { obj: prop, hand, anchor: grip });
  return pose;
}

/**
 * Sets a carried prop smoothly down onto a resting surface using `evalSettleMotion`
 * (velocity-matched approach + non-penetrating rim-pivot micro-settle + lantern bail clink).
 */
export function posePlaceProp(
  figure,
  base,
  { hand, prop, grip, startPos, landPos, surfaceY = null, t, tStart = 0, tLand = 0.8, preset = 'lantern', yaw = 0, floor = null, retract = null },
) {
  const stage = figure.root.parent;
  const settle = evalSettleMotion(t, {
    preset,
    startPos,
    landPos,
    surfaceY: surfaceY ?? landPos[1],
    tStart,
    tLand,
  });
  _eSwing.set(0, yaw, settle.rockAngle, 'YXZ');
  _qSwing.setFromEuler(_eSwing);
  setStageTransform(prop, stage, V(settle.position[0], settle.position[1], settle.position[2]), _qSwing);
  if (typeof prop.userData.api?.setSwing === 'function') prop.userData.api.setSwing(0, 0);
  if (typeof prop.userData.api?.setBail === 'function') prop.userData.api.setBail(settle.bailAngle);

  const released = t >= tLand;
  setHeld(prop, !released);
  const home = base.hands[hand].pos;
  const away = stagePointOf(stage, grip);
  const retractSeconds = retract ?? planReachDuration(Math.hypot(home[0] - away.x, home[1] - away.y, home[2] - away.z));
  const retractU = released ? clamp((t - tLand) / Math.max(0.1, retractSeconds), 0, 1) : 0;
  const pose = poseReachAndGrasp(figure, base, {
    hand,
    target: grip,
    u: 1 - retractU,
    shape: 'handle_grip',
    lift: 0.03,
    floor,
    prop,
    anchor: grip,
  });
  pose.settle = settle;
  return pose;
}

export function applyPlaceProp(figure, base, opts) {
  return figure.applyPose(posePlaceProp(figure, base, opts));
}

// ── Everyday Tactile Actions: Cup Sip, Conical Page Turn, Lever Pull, Door ──

/** Copy of `pose` with the trunk pitched forward from the hips and half of it returned at the neck. */
function leanTrunk(pose, pitch) {
  const out = clonePose(pose);
  out.spine.pitch += pitch;
  out.head.pitch -= 0.5 * pitch;
  if (out.spineDistribution) {
    out.spineDistribution.lumbar.pitch += 0.42 * pitch;
    out.spineDistribution.thoracic.pitch += 0.58 * pitch;
  }
  return out;
}

/** Trunk pitch that brings a point `distance` from the shoulder inside a bent-arm reach. */
const leanForReach = (figure, distance) =>
  clamp((1.3 * (distance - 0.93 * figure.dims.armReach)) / (0.46 * figure.dims.scale), 0, 0.42);

/** Stage quaternion of a hand whose back faces `out` and whose fingers point along `fingers`. */
function handBasis(out, fingers) {
  const y = out.clone().normalize();
  const z = fingers.clone().addScaledVector(y, -fingers.dot(y)).normalize();
  return new T.Quaternion().setFromRotationMatrix(_m.makeBasis(y.clone().cross(z), y, z));
}

/**
 * Lifts a cup from its saucer to the lips, drinks and returns it to rest.
 *
 * The rim pivots at the lower lip (`pivotRimAtLip`) and tilts toward the face. The hand stays on its
 * own side of the cup: it takes the handle when that faces the hand and the body otherwise, and it
 * keeps the same hold until the cup is back.
 */
export function poseCupSip(figure, base, { hand, cup, home, u, floor = null }) {
  const stage = figure.root.parent;
  const d = figure.dims;
  const side = hand ? 1 : -1;
  // Linear phase: `evalCurvedReach` supplies the only ease of the reach.
  const reach = u < 0.22 ? u / 0.22 : u <= 0.82 ? 1 : (1 - u) / 0.18;
  const carry = glide(0.22, 0.46, u) * (1 - glide(0.62, 0.82, u));
  const sip = glide(0.44, 0.53, u) * (1 - glide(0.56, 0.65, u));

  // Hold, in the drinker's own horizontal frame: 0 rad is the hand side, positive turns forward.
  const upright = new T.Quaternion().setFromAxisAngle(_upAxis, base.root.yaw || 0);
  const turned = upright.clone().invert().multiply(home.quat);
  const handle = cup.userData.anchors.grip.position;
  const info = cup.userData.info || {};
  const ear = V(handle.x, 0, handle.z).applyQuaternion(turned);
  const earAngle = Math.atan2(ear.z, side * ear.x);
  const byHandle = ear.length() > 0.02 && Math.abs(earAngle - 0.3) < 0.9;
  // A body hold keeps the fingers, which run about 80 deg round the front, clear of the handle, and
  // picks the side from which the handle does not end up at the chin.
  const atMouth = 0.75;
  let holdAngle = 0.3;
  if (byHandle) holdAngle = earAngle;
  else if (earAngle > 0 && earAngle < 1.75) holdAngle = earAngle - 1.45;
  else if (earAngle < -1.2) holdAngle = earAngle > -1.95 ? Math.min(0.3, earAngle + 1.62) : clamp(earAngle + 3.02, 0.3, 1.05);
  // High enough that the lower edge of the hand clears the saucer.
  const holdY = byHandle ? handle.y : Math.min(0.85 * (info.rimY ?? 0.064), 0.01 + 0.038 * d.scale);
  const holdR = byHandle ? ear.length() : (info.bodyRadius ?? 0.038) + 0.003;
  const around = (angle, r = 1) => V(side * r * Math.cos(angle), 0, r * Math.sin(angle));
  const holdPoint = around(holdAngle, holdR).applyQuaternion(turned.clone().invert()).setY(holdY);

  setStageTransform(cup, stage, home.pos, home.quat);
  const gripHome = holdPoint.clone().applyQuaternion(home.quat).add(home.pos);
  // A cup beyond a bent-arm reach is fetched and returned with the trunk, not with a locked elbow.
  const fetch = leanForReach(figure, evalPoseHeadAndShoulders(figure, base).shoulderStage[hand].distanceTo(gripHome));
  const seated = clonePose(fetch > 0 ? leanTrunk(base, fetch * glide(0, 1, reach) * (1 - carry)) : base);
  const tilt = 0.6 * sip;
  const nod = 0.4 * tilt;
  seated.spine.pitch += 0.03 * carry;
  seated.head.pitch -= nod;

  // Cup path: straight up off the saucer, then to the lips, where the near rim stays put.
  const lip = pivotRimAtLip(evalHeadStageFrame(figure, seated), {
    qUpright: upright, follow: sip, tilt: tilt - nod, rimY: info.rimY ?? 0.064, rimRadius: info.rimRadius ?? 0.041,
  });
  // On the way the cup turns until the hand is in front of its shoulder side, clear of the cheek.
  const spin = new T.Quaternion().setFromAxisAngle(_upAxis, -side * (atMouth - holdAngle) * carry);
  const quat = upright.clone().slerp(lip.quat, carry).multiply(spin).multiply(turned);
  const pos = home.pos.clone().lerp(lip.basePos, carry);
  pos.y += 0.03 * Math.sin(pi * carry);
  const lifted = carry > 1e-6;
  if (lifted) setStageTransform(cup, stage, pos, quat);
  setHeld(cup, lifted);

  // The open hand comes in from its own side and a little above, and leaves the same way.
  const toStage = quat.clone().multiply(turned.clone().invert());
  const out = around(holdAngle).applyQuaternion(toStage);
  const apart = 1 - glide(0.45, 0.9, reach);
  const at = holdPoint.clone().applyQuaternion(quat).add(pos).addScaledVector(out, 0.07 * d.scale * apart);
  at.y += 0.05 * d.scale * apart;
  const pose = poseReachAndGrasp(figure, seated, {
    hand,
    target: at.toArray(),
    u: reach,
    shape: 'cup_cradle',
    // From below the table the hand rises before it moves in.
    lift: 0.03 + clamp(0.45 * (gripHome.y - base.hands[hand].pos[1]), 0, 0.12),
    bow: 0.014,
    floor,
    prop: cup,
    anchor: byHandle ? cup.userData.anchors.grip : cup,
    localPoint: byHandle ? null : holdPoint.toArray(),
  });
  // The palm keeps facing the cup axis; fingers run round the front and rise a little at the mouth.
  const rise = lerp(0.1, 0.45, carry);
  const fingers = around(holdAngle + 0.5 * pi).multiplyScalar(Math.cos(rise)).setY(Math.sin(rise));
  const held = handBasis(out, fingers.applyQuaternion(toStage));
  pose.hands[hand].quat = [held.x, held.y, held.z, held.w];
  pose.hands[hand].hold = glide(0, 1, reach);
  // A folded forearm at the mouth needs the carried bend plane before the lift begins.
  pose.hands[hand].elbowCarry = glide(0, 1, reach);
  return pose;
}

export function applyCupSip(figure, base, opts) {
  return figure.applyPose(poseCupSip(figure, base, opts));
}

/**
 * Turns a manuscript leaf using Hong, Card, & Chen (2006) isometric conical page schedule
 * (`evalConicalPageSchedule` + `evalConicalPageCorner`). Synchronises fingertip IK with
 * `createManuscriptFolio`'s `setPageTurn` / `setConicalPage` / `setLeaf`.
 */
export function poseBookTurn(
  figure,
  base,
  { hand, book, pageTopY = 0.014, halfWidth = 0.2, pageHeight = 0.296, u, floor = null, driveBook = false },
) {
  const stage = figure.root.parent;
  const uc = clamp(u, 0, 1);
  const progress = clamp((uc - 0.26) / 0.52, 0, 1);
  // Single-eased reach parameter so evalCurvedReach applies minimum-jerk ONCE (no double-ease velocity spike).
  const reachU = uc < 0.26 ? uc / 0.26 : uc <= 0.78 ? 1 : (1 - uc) / 0.22;
  const headEngage = glide(0, 0.26, uc) * (1 - glide(0.78, 1, uc));

  const info = book?.userData?.info || {};
  const leafW = info.pageWidth ?? halfWidth;
  const leafH = info.pageDepth ?? pageHeight;
  const sched = evalConicalPageSchedule(progress, leafH);
  const corner = evalConicalPageCorner(progress, leafW, leafH);

  if (driveBook && typeof book?.userData?.api?.setConicalPage === 'function') {
    book.userData.api.setConicalPage(sched.theta, sched.rho, sched.apexY);
  }

  // Pin fingertip target directly to the exact world coordinates of the conical leaf corner point.
  const getCornerWorld =
    typeof book?.getLeafCornerWorld === 'function'
      ? (pU) => book.getLeafCornerWorld(pU)
      : typeof book?.userData?.api?.getLeafCornerWorld === 'function'
        ? (pU) => book.userData.api.getLeafCornerWorld(pU)
        : null;

  let p;
  let gripAnchor = null;
  let gripLocalPoint = null;
  if (getCornerWorld) {
    const cw = getCornerWorld(progress);
    p = Array.isArray(cw) || ArrayBuffer.isView(cw) ? V(cw[0], cw[1], cw[2]) : V(cw.x, cw.y, cw.z);
    if (book?.isObject3D) {
      book.updateWorldMatrix(true, true);
      gripAnchor = book;
      const lp = book.worldToLocal(p.clone());
      gripLocalPoint = [lp.x, lp.y, lp.z];
    }
  } else {
    book.updateWorldMatrix(true, true);
    const turningLeaf = book?.userData?.anchors?.turningLeaf || null;
    const pageCorner = book?.userData?.anchors?.pageCorner || null;
    if (turningLeaf) {
      const local = V(corner[0], Math.max(0, corner[2]), leafH * 0.5 - corner[1]);
      p = turningLeaf.localToWorld(local.clone());
      if (driveBook && pageCorner) {
        gripAnchor = pageCorner;
      } else {
        gripAnchor = turningLeaf;
        gripLocalPoint = [local.x, local.y, local.z];
      }
    } else {
      const baseTop = info.pageTop ?? pageTopY;
      const local = V(corner[0], baseTop + 0.0012 + Math.max(0, corner[2]), leafH * 0.5 - corner[1]);
      p = book.localToWorld(local.clone());
      gripAnchor = book;
      gripLocalPoint = [local.x, local.y, local.z];
    }
  }
  if (stage) stage.worldToLocal(p);

  // Lean until the farther page corner is inside a bent-arm reach. One lean serves the whole turn.
  const shoulder = evalPoseHeadAndShoulders(figure, base).shoulderStage[hand];
  let far = shoulder.distanceTo(p);
  if (getCornerWorld) {
    for (const end of [0, 1]) {
      const c = getCornerWorld(end);
      const q = Array.isArray(c) || ArrayBuffer.isView(c) ? V(c[0], c[1], c[2]) : V(c.x, c.y, c.z);
      if (stage) stage.worldToLocal(q);
      far = Math.max(far, shoulder.distanceTo(q));
    }
  }
  const lean = leanForReach(figure, far);
  const seated = lean > 0 ? leanTrunk(base, lean * glide(0, 1, reachU)) : base;

  const pose = poseReachAndGrasp(figure, seated, {
    hand,
    target: p.toArray(),
    u: reachU,
    shape: 'book_hold',
    lift: 0.02,
    bow: 0.012,
    floor,
    prop: book,
    anchor: gripAnchor,
    localPoint: gripLocalPoint,
  });
  pose.leaf = sched.rho;
  pose.pageProgress = progress;
  pose.pageSchedule = sched;
  pose.head.pitch += 0.05 * headEngage;
  return pose;
}

export function applyBookTurn(figure, base, opts) {
  return figure.applyPose(poseBookTurn(figure, base, opts));
}

/**
 * Drives a mechanical lever or crank: supports both discrete preload/breakaway/detent pulls
 * (`u` in [0, 1] evaluated via `evalLeverPull`) AND direct rotary `value` overrides (such as
 * continuous hand cranks). Moves the mechanism first so arm IK lands on the grip with zero slip.
 */
export function poseLeverPull(
  figure,
  base,
  {
    hand,
    grip,
    prop = null,
    obj = null,
    drive = null,
    value = null,
    u = null,
    startAngle = -0.61,
    endAngle = 0.61,
    engage = 1,
    shape = 'lever_pull',
    floor = null,
  },
) {
  let leverState = null;
  let driveVal = value;
  if (u != null) {
    leverState = evalLeverPull(u, { startAngle, endAngle });
    if (driveVal == null) driveVal = leverState.angle;
  }
  if (drive && driveVal != null) drive(driveVal);
  grip.updateWorldMatrix(true, false);
  const pose = poseReachAndGrasp(figure, base, {
    hand,
    target: grip,
    u: engage,
    shape,
    lift: 0.03,
    bow: 0.015,
    floor,
    prop: obj || prop || resolvePropOwner(grip),
    anchor: grip,
  });
  const tensionLean = leverState ? 0.04 * leverState.tension : 0;
  pose.spine.pitch += 0.04 * glide(0, 1, engage) + tensionLean;
  pose.leverState = leverState;
  return pose;
}

export function applyLeverPull(figure, base, opts) {
  return figure.applyPose(poseLeverPull(figure, base, opts));
}

/**
 * Opens or closes a hinged door using `evalDoorSwing` (handle pre-turn detent -> smooth swing ->
 * subtle open settle, or two-speed hydraulic closer on `'close'`). Drives both leaf and handle
 * before solving the hand onto the moving lever grip (`0.000 mm` grip slip).
 * Stand on the latch side, 0.4 to 0.6 m from the closed leaf and clear of its swing: the hand
 * follows the lever wherever it goes.
 */
export function poseDoorAction(
  figure,
  base,
  { hand, door, handle = 'handleFront', u, open = 1, mode = 'open', duration = 1.2 },
) {
  const uc = clamp(u, 0, 1);
  const maxAngle = (door.userData.info?.maxAngle ?? (96 * pi) / 180) * open;
  const swingU = clamp((uc - 0.22) / 0.54, 0, 1);
  const doorState = evalDoorSwing(swingU * duration, {
    mode,
    tStart: 0,
    duration,
    openAngle: Math.max(0.1, maxAngle),
  });
  // Linear phase: `evalCurvedReach` supplies the only ease of the reach.
  const engage = uc < 0.25 ? uc / 0.25 : uc <= 0.75 ? 1 : (1 - uc) / 0.25;

  const api = door.userData.api;
  const setDoor = (angle, handleAngle) => {
    if (typeof api.setDoorState === 'function') {
      api.setDoorState(angle, handleAngle);
    } else {
      api.setOpen(angle / Math.max(1e-4, door.userData.info?.maxAngle ?? 1.675));
    }
  };
  const drive = () => setDoor(doorState.doorAngle, doorState.handleAngle);

  // A lever beyond a bent-arm reach is met with the trunk, not with a locked elbow.
  const grip = door.userData.anchors[handle];
  const shoulderGap = (pose, point) => evalPoseHeadAndShoulders(figure, pose).shoulderStage[hand].distanceTo(point);
  const leanAt = (angle) => {
    setDoor(angle, 0);
    const point = figure.stagePoint(grip);
    const gap = shoulderGap(base, point);
    const first = leanForReach(figure, gap);
    if (first <= 0) return 0;
    // One secant step: how much a lean gains depends on the lever height.
    const gain = Math.max(0.05, (gap - shoulderGap(leanTrunk(base, first), point)) / first);
    return clamp((gap - 0.93 * figure.dims.armReach) / gain, 0, 0.6);
  };
  const swung = clamp(doorState.doorAngle / Math.max(0.1, maxAngle));
  const lean = lerp(leanAt(0), leanAt(Math.max(0.1, maxAngle)), swung);

  const pose = poseLeverPull(figure, lean > 0 ? leanTrunk(base, lean * glide(0, 1, engage)) : base, {
    hand,
    prop: door,
    grip,
    drive,
    value: 0,
    engage,
    shape: 'handle_grip',
  });
  pose.doorState = doorState;
  return pose;
}

export function applyDoorAction(figure, base, opts) {
  return figure.applyPose(poseDoorAction(figure, base, opts));
}

/**
 * Living multi-figure background conversation with turn-taking speaker gestures and attentive
 * listener nodding.
 */
export function poseSilentDialogue(figures, bases, { t, seed = 'dialogue', turnSeconds = 6, amp = 1 }) {
  const n = figures.length;
  const turn = Math.floor(t / turnSeconds);
  const frac = t / turnSeconds - turn;
  const speakerOf = (k) => {
    const h = Math.floor(hash01(seed, k) * n) % n;
    const prev = Math.floor(hash01(seed, k - 1) * n) % n;
    return n > 1 && h === prev ? (h + 1) % n : h;
  };
  const now = speakerOf(turn);
  const before = speakerOf(turn - 1);
  const w = glide(0, 0.16, frac);

  return figures.map((figure, i) => {
    const base = bases[i];
    const d = figure.dims;
    const yawTo = (j) =>
      j === i ? 0 : wrapAngle(Math.atan2(bases[j].root.x - base.root.x, bases[j].root.z - base.root.z) - base.root.yaw);
    const target = (s) => clamp(yawTo(s === i ? (i + 1) % n : s), -0.9, 0.9);
    const partnerYaw = lerp(target(before), target(now), w);
    const speaking = lerp(before === i ? 1 : 0, now === i ? 1 : 0, w);
    const seated = base.hips.dy < d.hipStand * 0.8;
    const opts = { seed: figure.name, amp, partnerYaw, scale: d.scale };
    const sp = evalIdleProfile('conversation_speaker', t, opts);
    const ls = evalIdleProfile('conversation_listener', t, opts);
    const mixNum = (a, b) => lerp(b, a, speaking);
    const pose = clonePose(base);

    for (const key of ['pitch', 'yaw', 'roll']) {
      pose.spine[key] += mixNum(sp.torso[key], ls.torso[key]);
      pose.head[key] += mixNum(sp.head[key], ls.head[key]);
    }
    pose.chestLift += mixNum(sp.torso.chestLift, ls.torso.chestLift);
    if (!seated) pose.hips.dx += mixNum(sp.weightShift, ls.weightShift);

    const hand = sp.persona.dominantHand === 'left' ? 1 : 0;
    const g = speaking * sp.habits.primary;
    const side = hand ? 1 : -1;
    if (g > 1e-4) {
      const h = pose.hands[hand];
      const beat = 0.02 * Math.sin(tau * 1.3 * sp.habits.primaryU * 3);
      const lift = rootPoint(
        base.root,
        side * 0.2 * d.scale,
        base.hips.dy + (0.24 + beat) * d.scale,
        (base.hips.dz || 0) + 0.3 * d.scale,
      );
      pose.hands[hand] = {
        ...h,
        pos: h.pos.map((v, q) => lerp(v, lift[q], g)),
        shape: blendHandShape(h.shape, HAND_PRESETS.open_gesture, g),
        roll: lerp(h.roll || 0, 0.9, g),
        swivel: lerp(h.swivel ?? -0.72, -0.62, g),
      };
    }
    return pose;
  });
}

export function applySilentDialogue(figures, bases, opts) {
  return poseSilentDialogue(figures, bases, opts).map((pose, i) => figures[i].applyPose(pose));
}

// ── Expressive Organic Gaze, Inspection, Contemplation, Gesture, Lean, Book & Pacing ──

const _fkEuler = new T.Euler(0, 0, 0, 'YXZ');
const _fkQuatH = new T.Quaternion();
const _fkQuatL = new T.Quaternion();
const _fkQuatT = new T.Quaternion();
const _fkQuatC = new T.Quaternion();
const _fkQuatHd = new T.Quaternion();
const _fkQuatTorso = new T.Quaternion();
const _fkMatRoot = new T.Matrix4();
const _fkMatBody = new T.Matrix4();
const _fkMatM = new T.Matrix4();
const _fkMatMInv = new T.Matrix4();
const _fkMatHips = new T.Matrix4();
const _fkMatLumb = new T.Matrix4();
const _fkMatThor = new T.Matrix4();
const _fkMatCerv = new T.Matrix4();
const _fkMatHead = new T.Matrix4();
const _fkMatTmp = new T.Matrix4();
const _fkScaleV = V();
const _fkPosV = V();
const _fkZero = V(0, 0, 0);
const _fkFwd = V(0, 0, 1);
const _fkSpineOut = {
  lumbar: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  thoracic: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  cervical: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  lumbarYawClamped: false,
};
const _fkSpineLegacy = {
  gazeStabilize: 0,
  pitchWeights: [0.42, 0.58, 0.0],
  yawWeights: [0.14, 0.86, 0.0],
  rollWeights: [0.35, 0.65, 0.0],
  cervicalCoupling: 0,
};
const _swOrig = [0, 0, 0];
const _swTgt = [0, 0, 0];
const _swIkOut = {
  mid: [0, 0, 0],
  end: [0, 0, 0],
  upperDir: [0, 0, 0],
  lowerDir: [0, 0, 0],
  bendDir: [0, 0, 0],
  rawDist: 0,
  effDist: 0,
  upperAngle: 0,
  hingeAngle: 0,
  softClamped: false,
};
const _swOriginV = V();
const _swGoalV = V();
const _swWristV = V();
const _swEffV = V();
const _swMidV = V();
const _swTmpV = V();
const _swEndQ = new T.Quaternion();
const _swGraspEuler = new T.Euler(0, 0, 0, 'XYZ');

function softClamp(x, lim) {
  const cap = Math.max(1e-5, Math.abs(lim));
  const knee = 0.8 * cap;
  const ax = Math.abs(x);
  if (ax <= knee) return x;
  const rem = cap - knee;
  return Math.sign(x) * (knee + rem * Math.tanh((ax - knee) / rem));
}

function resolveStageTarget(figure, target, out = V()) {
  if (!target) return null;
  if (target.isObject3D) {
    return figure.stagePoint(target, out);
  }
  if (Array.isArray(target) || ArrayBuffer.isView(target)) {
    if (target.length === 2) return out.set(target[0], 0, target[1]);
    return out.set(target[0], target[1], target[2]);
  }
  if (Number.isFinite(target.x) && Number.isFinite(target.z)) {
    return out.set(target.x, Number.isFinite(target.y) ? target.y : 0, target.z);
  }
  return null;
}

/**
 * Pure zero-GC forward kinematics for a pose's thoracic shoulders and head frame,
 * matching `figures.js` (`applyPose`) identically without touching the scene graph.
 */
function evalPoseHeadAndShoulders(figure, pose) {
  const s = figure.dims.scale;
  const r = pose.root;
  const h = pose.hips;
  const sp = pose.spine;
  const hd = pose.head;

  _fkEuler.set(0, r.yaw || 0, 0, 'YXZ');
  _fkQuatH.setFromEuler(_fkEuler);
  _fkMatRoot.compose(_fkPosV.set(r.x || 0, r.y || 0, r.z || 0), _fkQuatH, _one);
  _fkMatBody.compose(_fkZero, _fkQuatL.identity(), _fkScaleV.set(s, s, s));
  _fkMatM.multiplyMatrices(_fkMatRoot, _fkMatBody);
  _fkMatMInv.copy(_fkMatM).invert();

  _fkEuler.set(h.pitch || 0, h.yaw || 0, h.roll || 0, 'YXZ');
  _fkQuatH.setFromEuler(_fkEuler);
  _fkMatHips.compose(_fkPosV.set((h.dx || 0) / s, (h.dy || 0) / s, (h.dz || 0) / s), _fkQuatH, _one);

  const dist = pose.spineDistribution || distributeSpine(sp.pitch || 0, sp.yaw || 0, sp.roll || 0, _fkSpineLegacy, _fkSpineOut);
  _fkEuler.set(dist.lumbar.pitch || 0, dist.lumbar.yaw || 0, dist.lumbar.roll || 0, 'YXZ');
  _fkQuatL.setFromEuler(_fkEuler);
  _fkMatLumb.compose(_fkZero, _fkQuatL, _one);

  _fkEuler.set(dist.thoracic.pitch || 0, dist.thoracic.yaw || 0, dist.thoracic.roll || 0, 'YXZ');
  _fkQuatT.setFromEuler(_fkEuler);
  _fkMatThor.compose(_fkPosV.set(0, RIG.lumbarY + (pose.chestLift || 0) / s, 0), _fkQuatT, _one);

  _fkEuler.set(
    (dist.cervical.pitch || 0) + (hd.pitch || 0) * 0.35,
    (dist.cervical.yaw || 0) + (hd.yaw || 0) * 0.35,
    (dist.cervical.roll || 0) + (hd.roll || 0) * 0.35,
    'YXZ',
  );
  _fkQuatC.setFromEuler(_fkEuler);
  _fkMatCerv.compose(_fkPosV.set(0, RIG.cervicalY, 0.004), _fkQuatC, _one);

  _fkEuler.set((hd.pitch || 0) * 0.65, (hd.yaw || 0) * 0.65, (hd.roll || 0) * 0.65, 'YXZ');
  _fkQuatHd.setFromEuler(_fkEuler);
  _fkMatHead.compose(_fkPosV.set(0, RIG.headFromCervicalY, 0.004), _fkQuatHd, _one);

  // Body-local matrices for thoracic and head.
  _fkMatTmp.multiplyMatrices(_fkMatHips, _fkMatLumb);
  _fkMatThor.premultiply(_fkMatTmp);
  _fkMatCerv.premultiply(_fkMatThor);
  _fkMatHead.premultiply(_fkMatCerv);

  _fkQuatTorso.copy(_fkQuatH).multiply(_fkQuatL).multiply(_fkQuatT);

  const toChest = _fkMatTmp.multiplyMatrices(_fkMatM, _fkMatThor).invert();
  const shRBody = shoulderSocket(V(), figure.dims, pose, 0, toChest).applyMatrix4(_fkMatThor);
  const shLBody = shoulderSocket(V(), figure.dims, pose, 1, toChest).applyMatrix4(_fkMatThor);
  const shRStage = shRBody.clone().applyMatrix4(_fkMatM);
  const shLStage = shLBody.clone().applyMatrix4(_fkMatM);
  const headStageMat = new T.Matrix4().multiplyMatrices(_fkMatM, _fkMatHead);
  const headStagePos = V(0, 0, 0).applyMatrix4(headStageMat);

  return {
    mLocal: _fkMatM.clone(),
    mInv: _fkMatMInv.clone(),
    torsoQuat: _fkQuatTorso.clone(),
    shoulderBody: [shRBody, shLBody],
    shoulderStage: [shRStage, shLStage],
    headBodyMat: _fkMatHead.clone(),
    headStageMat,
    headStagePos,
  };
}

/**
 * Evaluates the exact solved elbow body-local coordinates for one arm matching `figures.js`,
 * used by `posePonderChin` to ground elbows cleanly on `supportY` or support them under the
 * opposite forearm with sub-millimetre accuracy across arbitrary body heights.
 */
function evalArmSolvedBody(originBody, goalBody, torsoQuat, arm, swivelParam, roll, shape, floorBody, outMid = V()) {
  const { side, l1, l2 } = arm;
  const softZone = 0.004 * (l1 + l2);
  const shp = resolveHandShape(shape);
  _swGraspEuler.set(shp.wristPitch || 0, -side * (shp.wristYaw || 0), 0, 'XYZ');
  _swTmpV.set(shp.grasp[0], shp.grasp[1], shp.grasp[2]).applyEuler(_swGraspEuler);
  const gx = _swTmpV.x;
  const gy = _swTmpV.y;
  const gz = _swTmpV.z;

  _swOriginV.copy(originBody);
  _swGoalV.copy(goalBody);
  _swWristV.copy(goalBody);
  _swOrig[0] = originBody.x;
  _swOrig[1] = originBody.y;
  _swOrig[2] = originBody.z;

  const swivelRad = -side * (0.28 + swivelParam);

  const solveOne = (targetVec) => {
    _swTgt[0] = targetVec.x;
    _swTgt[1] = targetVec.y;
    _swTgt[2] = targetVec.z;
    solve2BoneSoftIK(_swOrig, _swTgt, l1, l2, swivelRad, { limbType: 'arm', torsoQuat, softZone }, _swIkOut);
    _swEffV.set(_swIkOut.end[0], _swIkOut.end[1], _swIkOut.end[2]);
    _swMidV.set(_swIkOut.mid[0], _swIkOut.mid[1], _swIkOut.mid[2]);
    arm.resolveElbow(_swOriginV, _swEffV, torsoQuat, _swIkOut.bendDir, swivelParam, floorBody, _swMidV);
  };

  for (let pass = 0; pass < 3; pass++) {
    solveOne(_swWristV);
    _swTmpV.subVectors(_swEffV, _swMidV).normalize();
    _swEndQ.setFromUnitVectors(_fkFwd, _swTmpV);
    if (roll) {
      _swEndQ.multiply(_qSwing.setFromAxisAngle(_fkFwd, side * roll));
    }
    _swWristV.copy(_swGoalV).sub(_swTmpV.set(gx, gy, gz).applyQuaternion(_swEndQ));
  }
  solveOne(_swWristV);
  return outMid.copy(_swMidV);
}

function solveElbowSwivelForY(originBody, goalBody, torsoQuat, arm, roll, shape, floorBody, targetElbowBodyY) {
  const N = 28;
  const loAll = -2.2;
  const hiAll = 0.8;
  const midOut = V();
  let bestSwivel = -1.0;
  let bestErr = Infinity;
  let bracketA = null;
  let bracketB = null;
  let prevSw = loAll;
  let prevErr = NaN;
  let prevValid = false;

  for (let i = 0; i <= N; i++) {
    const sw = loAll + ((hiAll - loAll) * i) / N;
    evalArmSolvedBody(originBody, goalBody, torsoQuat, arm, sw, roll, shape, floorBody, midOut);
    const forwardAndOutward =
      midOut.z >= originBody.z + 0.02 && arm.side * (midOut.x - originBody.x) >= -0.08;
    const err = midOut.y - targetElbowBodyY;
    const absErr = Math.abs(err);
    if (forwardAndOutward && absErr < bestErr) {
      bestErr = absErr;
      bestSwivel = sw;
    }
    if (i > 0 && forwardAndOutward && prevValid && Number.isFinite(prevErr) && prevErr * err <= 0) {
      bracketA = prevSw;
      bracketB = sw;
      break;
    }
    prevSw = sw;
    prevErr = err;
    prevValid = forwardAndOutward;
  }

  if (bracketA != null && bracketB != null) {
    let a = bracketA;
    let b = bracketB;
    evalArmSolvedBody(originBody, goalBody, torsoQuat, arm, a, roll, shape, floorBody, midOut);
    let fa = midOut.y - targetElbowBodyY;
    for (let k = 0; k < 12; k++) {
      const m = 0.5 * (a + b);
      evalArmSolvedBody(originBody, goalBody, torsoQuat, arm, m, roll, shape, floorBody, midOut);
      const fm = midOut.y - targetElbowBodyY;
      if (Math.abs(fm) < 1e-5) {
        bestSwivel = m;
        break;
      }
      if (fa * fm <= 0) {
        b = m;
      } else {
        a = m;
        fa = fm;
      }
      bestSwivel = m;
    }
  }
  return bestSwivel;
}

/**
 * Smooth, anatomically clamped gaze tracking toward any 3D stage/world point `target`
 * (`[x, y, z]`, `{ x, y, z }`, or `Object3D`) with coupled cervical-thoracic distribution
 * (head leads, upper spine shares `thoraxShare` within White & Panjabi safe limits).
 */
export function poseTurnHeadGaze(
  figure,
  base,
  { target, weight = 1, maxYaw = 0.72, maxPitch = 0.38, thoraxShare = 0.28 } = {},
) {
  const out = clonePose(base);
  const w = clamp(weight, 0, 1);
  if (w <= 0 || !target) return out;

  const tgt = resolveStageTarget(figure, target, V());
  if (!tgt) return out;

  const fk = evalPoseHeadAndShoulders(figure, base);
  const dx = tgt.x - fk.headStagePos.x;
  const dy = tgt.y - fk.headStagePos.y;
  const dz = tgt.z - fk.headStagePos.z;
  const horiz = Math.hypot(dx, dz);
  if (Math.hypot(dx, dy, dz) < 1e-6) return out;

  const r = base.root;
  const safeMaxYaw = clamp(maxYaw, 0.05, 1.25);
  const safeMaxPitch = clamp(maxPitch, 0.05, 0.78);
  const tShare = clamp(thoraxShare, 0, 0.52);

  // Stage yaw toward target relative to root + pelvis heading; +pitch looks downward (-dy).
  const rawYaw = wrapAngle(Math.atan2(dx, dz) - ((r.yaw || 0) + (base.hips.yaw || 0)));
  const rawPitch = Math.atan2(-dy, Math.max(1e-4, horiz)) - (base.hips.pitch || 0);

  const clampedYaw = softClamp(rawYaw, safeMaxYaw);
  const clampedPitch = softClamp(rawPitch, safeMaxPitch);

  const baseSpineYaw = base.spine.yaw || 0;
  const baseSpinePitch = base.spine.pitch || 0;
  const baseHeadYaw = base.head.yaw || 0;
  const baseHeadPitch = base.head.pitch || 0;

  const deltaYaw = wrapAngle(clampedYaw - (baseSpineYaw + baseHeadYaw));
  const deltaPitch = clampedPitch - (baseSpinePitch + baseHeadPitch);

  // Coupled cervical-thoracic share: head leads while upper spine contributes `thoraxShare`.
  const addSpineYaw = clamp(deltaYaw * tShare, -0.42, 0.42);
  const addHeadYaw = deltaYaw - addSpineYaw;
  const addSpinePitch = clamp(deltaPitch * (tShare * 0.42), -0.22, 0.22);
  const addHeadPitch = deltaPitch - addSpinePitch;
  const addHeadRoll = clamp(addHeadYaw * 0.055, -0.075, 0.075);

  out.spine.yaw = baseSpineYaw + addSpineYaw * w;
  out.spine.pitch = baseSpinePitch + addSpinePitch * w;
  out.head.yaw = baseHeadYaw + addHeadYaw * w;
  out.head.pitch = baseHeadPitch + addHeadPitch * w;
  out.head.roll = (base.head.roll || 0) + addHeadRoll * w;

  // Enforce White & Panjabi 3-bone spine allocation (+/- 8 deg lumbar facet yaw cap).
  const gazeDist = distributeSpine(out.spine.pitch, out.spine.yaw, out.spine.roll || 0, {
    gazeStabilize: 0,
    pitchWeights: [0.34, 0.66, 0.0],
    yawWeights: [0.12, 0.88, 0.0],
    rollWeights: [0.35, 0.65, 0.0],
    cervicalCoupling: 0,
  });
  if (base.spineDistribution) {
    const bd = base.spineDistribution;
    out.spineDistribution = {
      lumbar: {
        pitch: lerp(bd.lumbar.pitch || 0, gazeDist.lumbar.pitch, w),
        yaw: lerp(bd.lumbar.yaw || 0, gazeDist.lumbar.yaw, w),
        roll: lerp(bd.lumbar.roll || 0, gazeDist.lumbar.roll, w),
      },
      thoracic: {
        pitch: lerp(bd.thoracic.pitch || 0, gazeDist.thoracic.pitch, w),
        yaw: lerp(bd.thoracic.yaw || 0, gazeDist.thoracic.yaw, w),
        roll: lerp(bd.thoracic.roll || 0, gazeDist.thoracic.roll, w),
      },
      cervical: {
        pitch: lerp(bd.cervical.pitch || 0, gazeDist.cervical.pitch, w),
        yaw: lerp(bd.cervical.yaw || 0, gazeDist.cervical.yaw, w),
        roll: lerp(bd.cervical.roll || 0, gazeDist.cervical.roll, w),
      },
    };
  } else {
    out.spineDistribution = gazeDist;
  }
  return out;
}

export function applyTurnHeadGaze(figure, base, opts) {
  return figure.applyPose(poseTurnHeadGaze(figure, base, opts));
}

/**
 * Organic inquisitive object inspection: figure leans gently forward, tracks `target`
 * with coupled cervical-thoracic gaze, and lifts one hand along a curved minimum-jerk
 * trajectory to a comfortable examining distance (or supports `prop`/`anchor` when provided),
 * with subtle breathing wrist-stabilization.
 */
export function poseInspectObject(
  figure,
  base,
  {
    target,
    t = 0,
    duration = 4.0,
    hand = 0,
    distance = 0.34,
    weight = 1,
    prop = null,
    anchor = null,
    floor = null,
    deskY = null,
  } = {},
) {
  const out = clonePose(base);
  const w = clamp(weight, 0, 1);
  if (w <= 0 || !target) return out;

  const d = figure.dims;
  const s = d.scale;
  const side = hand ? 1 : -1;
  const dur = Math.max(0.6, duration);
  const u = clamp(t / dur, 0, 1);

  const tgt = resolveStageTarget(figure, target, V());
  if (!tgt) return out;

  // Keep ungrounded free-hand inspection within <= 3.15 s at nominal duration = 4.0 s
  // so seated-at-desk inspections never violate prolonged hover limits.
  const riseStart = 0.08;
  const riseEnd = 0.34;
  const holdEnd = 0.66;
  const retEnd = 0.92;

  let reachMode = 'rest';
  let reachLin = 0;
  let engage = 0;
  if (u <= riseStart || u >= retEnd) {
    reachMode = 'rest';
    reachLin = 0;
    engage = 0;
  } else if (u < riseEnd) {
    reachMode = 'rise';
    reachLin = (u - riseStart) / (riseEnd - riseStart);
    engage = glide(riseStart, riseEnd, u);
  } else if (u <= holdEnd) {
    reachMode = 'hold';
    reachLin = 1;
    engage = 1;
  } else {
    reachMode = 'return';
    reachLin = (u - holdEnd) / (retEnd - holdEnd);
    engage = 1 - glide(holdEnd, retEnd, u);
  }
  const effEngage = engage * w;

  // Gentle inquisitive forward lean + subtle breathing wrist stabilization.
  const bc = evalBreathCycle(t, { rateHz: 0.19, wristLock: true, scale: s });
  out.chestLift += bc.chestExpansion * effEngage;
  out.spine.pitch = (out.spine.pitch || 0) + (0.095 + bc.thoracicPitch * 0.35) * effEngage;
  out.spineDistribution = null;

  // Coupled cervical-thoracic gaze tracking toward target.
  const gazed = poseTurnHeadGaze(figure, out, {
    target: tgt,
    weight: effEngage,
    maxYaw: 0.72,
    maxPitch: 0.42,
    thoraxShare: 0.26,
  });

  // Compute comfortable examining hand destination strictly within arm IK reach.
  const fk = evalPoseHeadAndShoulders(figure, gazed);
  const sh = fk.shoulderStage[hand];
  const vecX = tgt.x - sh.x;
  const vecY = tgt.y - sh.y;
  const vecZ = tgt.z - sh.z;
  const distToTarget = Math.hypot(vecX, vecY, vecZ);
  const invDist = distToTarget > 1e-5 ? 1 / distToTarget : 1;
  const dirX = distToTarget > 1e-5 ? vecX * invDist : Math.sin(base.root.yaw);
  const dirY = distToTarget > 1e-5 ? vecY * invDist : 0;
  const dirZ = distToTarget > 1e-5 ? vecZ * invDist : Math.cos(base.root.yaw);

  const gripAnchor = anchor || (prop?.userData?.anchors?.grip ?? null);
  const gripObj = prop || (gripAnchor?.isObject3D ? resolvePropOwner(gripAnchor) : null);
  const supportingProp = Boolean(gripObj || gripAnchor);

  let destX;
  let destY;
  let destZ;
  if (supportingProp) {
    const pPt = gripAnchor?.isObject3D ? figure.stagePoint(gripAnchor, V()) : tgt;
    const dxP = pPt.x - sh.x;
    const dyP = pPt.y - sh.y;
    const dzP = pPt.z - sh.z;
    const dP = Math.hypot(dxP, dyP, dzP);
    const maxR = d.armReach * 0.92;
    const kR = dP > maxR && dP > 1e-5 ? maxR / dP : 1;
    destX = sh.x + dxP * kR;
    destY = sh.y + dyP * kR;
    destZ = sh.z + dzP * kR;
  } else {
    const comfortDist = clamp(distToTarget - clamp(distance, 0.14, 0.55) * s, 0.22 * s, d.armReach * 0.8);
    // Subtle organic inquisitive examining arc during hold so the free hand stays gently alive.
    const holdU = clamp((u - riseEnd) / Math.max(1e-4, holdEnd - riseEnd), 0, 1);
    const holdEnv = Math.sin(pi * holdU) ** 2;
    const lx = Math.cos(base.root.yaw);
    const lz = -Math.sin(base.root.yaw);
    const examLat = (0.045 * side + 0.024 * Math.sin(tau * holdU)) * s * holdEnv;
    const examUp = (-0.02 + 0.014 * Math.sin(pi * holdU)) * s * holdEnv;
    destX = sh.x + dirX * comfortDist + lx * examLat;
    destY = sh.y + dirY * comfortDist + examUp;
    destZ = sh.z + dirZ * comfortDist + lz * examLat;
  }

  const handFloor = floor ?? (deskY != null ? deskY + 0.032 * s : base.hands[hand].floor);
  if (handFloor != null && !supportingProp) {
    destY = Math.max(destY, handFloor + 0.02 * s);
  }

  // Clamp final destination strictly inside soft-IK comfort envelope for zero reach residual.
  {
    const rx = destX - sh.x;
    const ry = destY - sh.y;
    const rz = destZ - sh.z;
    const rDist = Math.hypot(rx, ry, rz);
    const maxR = d.armReach * (supportingProp ? 0.92 : 0.82);
    if (rDist > maxR && rDist > 1e-5) {
      const k = maxR / rDist;
      destX = sh.x + rx * k;
      destY = sh.y + ry * k;
      destZ = sh.z + rz * k;
    }
  }

  const fromHand = gazed.hands[hand];
  const dest = [destX, destY, destZ];
  let pos = fromHand.pos;
  const reachDur = (riseEnd - riseStart) * dur;
  if (reachMode === 'rise') {
    const rc = evalCurvedReach(fromHand.pos, dest, reachLin, {
      scale: s,
      side: hand ? 'left' : 'right',
      arcLift: 0.036,
      arcBow: 0.022,
      duration: reachDur,
    });
    pos = rc.position.map((v, q) => lerp(fromHand.pos[q], v, w));
  } else if (reachMode === 'hold') {
    pos = dest.map((v, q) => lerp(fromHand.pos[q], v, w));
  } else if (reachMode === 'return') {
    const rc = evalCurvedReach(dest, fromHand.pos, reachLin, {
      scale: s,
      side: hand ? 'left' : 'right',
      arcLift: 0.028,
      arcBow: 0.018,
      duration: (retEnd - holdEnd) * dur,
    });
    pos = rc.position.map((v, q) => lerp(fromHand.pos[q], v, w));
  }

  const inspectShape = supportingProp
    ? HAND_PRESETS.cup_cradle
    : blendHandShape(HAND_PRESETS.relaxed, HAND_PRESETS.open_gesture, 0.62);

  gazed.hands[hand] = {
    ...fromHand,
    pos,
    floor: handFloor,
    swivel: lerp(fromHand.swivel ?? -0.65, -0.58, effEngage),
    roll: lerp(fromHand.roll || 0, supportingProp ? 0.22 : 0.48, effEngage),
    shape: blendHandShape(fromHand.shape, inspectShape, effEngage),
  };

  if (supportingProp && reachMode === 'hold' && w >= GRIP_ENGAGE_THRESHOLD) {
    setPoseGrip(gazed, hand, {
      obj: gripObj || gripAnchor,
      hand,
      anchor: gripAnchor || gripObj,
    });
    gazed.wristLocked = true;
  } else if (supportingProp) {
    clearPoseGrip(gazed, hand);
  }
  return gazed;
}

export function applyInspectObject(figure, base, opts) {
  return figure.applyPose(poseInspectObject(figure, base, opts));
}

/**
 * Contemplative seated or standing hand-to-chin pose:
 * - Seated with `supportY`: grounds the pondering elbow cleanly atop `supportY`
 *   (`elbowGap ~ 0.000 mm`, passing `no_floating_idle_hands`), cradles the chin cleanly,
 *   and rests the opposite hand flat on `supportY` (unless already gripping a prop).
 * - Standing (`supportY == null`): cradles the chin with the pondering hand while the
 *   opposite forearm crosses gently beneath to support the pondering elbow.
 */
export function posePonderChin(
  figure,
  base,
  { hand = 0, supportY = null, weight = 1, t = 0, floor = null } = {},
) {
  const out = clonePose(base);
  const w = clamp(weight, 0, 1);
  if (w <= 0) return out;

  const d = figure.dims;
  const s = d.scale;
  const r = base.root;
  const side = hand ? 1 : -1;
  const other = 1 - hand;
  const hasSupport = supportY != null && Number.isFinite(supportY);

  // Subtle contemplative respiration (wrist-locked when grounded on desk/armrest).
  const bc = evalBreathCycle(t, { rateHz: 0.175, wristLock: hasSupport, scale: s });
  out.chestLift += bc.chestExpansion * 0.8 * w;

  let targetSpinePitch;
  let targetHeadPitch;
  let targetHeadRoll;
  let targetHeadYaw;
  if (hasSupport) {
    const shY0 = r.y + base.hips.dy + RIG.shoulderY * s;
    const chinY0 = r.y + base.hips.dy + (RIG.headY - 0.12) * s;
    const targetElbowY = supportY + 0.028 * s;
    const diffRatio = (chinY0 - targetElbowY) / s;
    const dropRatio = (shY0 - targetElbowY) / s;
    targetSpinePitch = clamp(
      0.16 + Math.max(0, diffRatio - 0.27) * 1.35 + Math.max(0, dropRatio - 0.24) * 0.45,
      0.15,
      0.38,
    );
    targetHeadPitch = -targetSpinePitch * 0.42 + 0.08 + bc.thoracicPitch * 0.2;
    targetHeadRoll = -side * 0.065;
    targetHeadYaw = side * 0.04;
  } else {
    targetSpinePitch = (base.spine.pitch || 0) + 0.06 + bc.thoracicPitch * 0.35;
    targetHeadPitch = (base.head.pitch || 0) + 0.085;
    targetHeadRoll = (base.head.roll || 0) - side * 0.07;
    targetHeadYaw = (base.head.yaw || 0) + side * 0.035;
  }

  // Build full-ponder posture (`w = 1`) first to compute exact chin & elbow targets without drift.
  const full = clonePose(base);
  full.chestLift += bc.chestExpansion * 0.8;
  full.spine.pitch = targetSpinePitch;
  full.head.pitch = targetHeadPitch;
  full.head.roll = targetHeadRoll;
  full.head.yaw = targetHeadYaw;
  full.spineDistribution = null;

  out.spine.pitch = lerp(base.spine.pitch || 0, targetSpinePitch, w);
  out.head.pitch = lerp(base.head.pitch || 0, targetHeadPitch, w);
  out.head.roll = lerp(base.head.roll || 0, targetHeadRoll, w);
  out.head.yaw = lerp(base.head.yaw || 0, targetHeadYaw, w);
  out.spineDistribution = null;

  const fkNow = evalPoseHeadAndShoulders(figure, out);
  const fkFull = evalPoseHeadAndShoulders(figure, full);

  // Chin underside contact point in head-local coordinates (natural forward-lateral jaw
  // support so the elbow stays cleanly open >= 45 deg and well outside the chest).
  const chinLocal = V(side * 0.045, -0.105, 0.118);
  const chinStage = chinLocal.clone().applyMatrix4(fkNow.headStageMat);
  const chinFullStage = chinLocal.clone().applyMatrix4(fkFull.headStageMat);
  const chinFullBody = chinFullStage.clone().applyMatrix4(fkFull.mInv);

  const ponderShape = blendHandShape(HAND_PRESETS.relaxed, HAND_PRESETS.cup_cradle, 0.72);
  const ponderRoll = 0.25;
  const handFloor = hasSupport ? supportY + 0.014 * s : (floor ?? base.hands[hand].floor);
  const floorBody = handFloor != null ? (handFloor - r.y) / s : null;

  // Standing ponder positions the elbow naturally downward & outward in front of the shoulder.
  let targetSwivel = -0.88;
  if (hasSupport) {
    const targetElbowBodyY = (supportY + 0.028 * s - r.y) / s;
    // The final reach can elevate the socket relative to the starting pose.
    full.hands[hand].pos = chinFullStage.toArray();
    const support = figure.dims.articulated ? evalPoseHeadAndShoulders(figure, full) : fkFull;
    targetSwivel = solveElbowSwivelForY(
      support.shoulderBody[hand],
      chinFullBody,
      support.torsoQuat,
      figure.arms[hand],
      ponderRoll,
      ponderShape,
      floorBody,
      targetElbowBodyY,
    );
  }

  // Curved shoulder-spherical arc for pondering hand (avoids cutting close to shoulder joint
  // so standing and seated arm angular velocity stays smoothly <= 2.5 deg/f without double-easing).
  const fromH = base.hands[hand];
  const arc = Math.sin(pi * w);
  const lx = Math.cos(r.yaw);
  const lz = -Math.sin(r.yaw);
  const fx = Math.sin(r.yaw);
  const fz = Math.cos(r.yaw);
  const shH = fkNow.shoulderStage[hand];
  const r0x = fromH.pos[0] - shH.x;
  const r0y = fromH.pos[1] - shH.y;
  const r0z = fromH.pos[2] - shH.z;
  const r1x = chinStage.x - shH.x;
  const r1y = chinStage.y - shH.y;
  const r1z = chinStage.z - shH.z;
  const len0 = Math.hypot(r0x, r0y, r0z) || 1e-4;
  const len1 = Math.hypot(r1x, r1y, r1z) || 1e-4;
  const v0x = r0x / len0, v0y = r0y / len0, v0z = r0z / len0;
  const v1x = r1x / len1, v1y = r1y / len1, v1z = r1z / len1;
  const dotH = clamp(v0x * v1x + v0y * v1y + v0z * v1z, -1, 1);
  const omH = Math.acos(dotH);
  // Geodesic spherical-shoulder interpolation with Law-of-Cosines sensitivity compensation
  // (`wArm` eases near extended standing rest) so arm angular velocity stays uniform & <= 2.5 deg/f.
  const wArm = hasSupport ? w : w - 0.3 * w * (1 - w);
  const arcArm = Math.sin(pi * wArm);
  let dxH, dyH, dzH;
  if (omH > 1e-4 && omH < pi - 1e-4) {
    const invSin = 1 / Math.sin(omH);
    const a0 = Math.sin((1 - wArm) * omH) * invSin;
    const a1 = Math.sin(wArm * omH) * invSin;
    dxH = a0 * v0x + a1 * v1x;
    dyH = a0 * v0y + a1 * v1y;
    dzH = a0 * v0z + a1 * v1z;
  } else {
    dxH = lerp(v0x, v1x, wArm);
    dyH = lerp(v0y, v1y, wArm);
    dzH = lerp(v0z, v1z, wArm);
    const dl = Math.hypot(dxH, dyH, dzH) || 1;
    dxH /= dl; dyH /= dl; dzH /= dl;
  }
  const radH = lerp(len0, len1, wArm) + (hasSupport ? 0.018 : -0.022) * s * arcArm;
  const handPos = [
    shH.x + dxH * radH + (hasSupport ? side * lx * 0.016 : fx * 0.012) * s * arcArm,
    shH.y + dyH * radH,
    shH.z + dzH * radH + (hasSupport ? side * lz * 0.016 : fz * 0.012) * s * arcArm,
  ];
  const curSwivel = lerp(fromH.swivel ?? -0.72, targetSwivel, wArm);
  const curRoll = lerp(fromH.roll || 0, ponderRoll, w);
  const effFloor = hasSupport
    ? fromH.floor != null
      ? lerp(fromH.floor, handFloor, w)
      : lerp(Math.min(fromH.pos[1], r.y + 0.35 * s), handFloor, w)
    : handFloor;

  out.hands[hand] = {
    ...fromH,
    pos: handPos,
    floor: effFloor,
    swivel: curSwivel,
    // Without a support the elbow follows the hand to the chin; with one it stays on `supportY`.
    elbowCarry: hasSupport ? fromH.elbowCarry || 0 : glide(0, 0.6, w),
    roll: curRoll,
    shape: blendHandShape(fromH.shape, ponderShape, w),
  };

  // Support opposite hand cleanly (preserve any pre-existing grip on the opposite hand).
  const fromOther = base.hands[other];
  if (!fromOther.grip) {
    if (hasSupport) {
      const restDesk = rootPoint(r, -side * 0.21 * figure.build * s, supportY - r.y + 0.0005, 0.34 * s);
      const otherTargetFloor = supportY + 0.022 * s;
      // Keep an already-grounded opposite palm gliding flush on `supportY` (zero idle hover lift).
      const needsLift = fromOther.pos[1] < supportY - 0.02 * s;
      const otherFloor = fromOther.floor != null
        ? lerp(fromOther.floor, otherTargetFloor, w)
        : lerp(Math.min(fromOther.pos[1], r.y + 0.35 * s), otherTargetFloor, w);
      out.hands[other] = {
        ...fromOther,
        pos: [
          lerp(fromOther.pos[0], restDesk[0], w),
          lerp(fromOther.pos[1], restDesk[1], w) + (needsLift ? 0.018 * s * arc : 0),
          lerp(fromOther.pos[2], restDesk[2], w),
        ],
        floor: otherFloor,
        swivel: lerp(fromOther.swivel ?? -0.58, -0.56, w),
        roll: lerp(fromOther.roll || 0, 0, w),
        shape: blendHandShape(fromOther.shape, HAND_PRESETS.rest_flat, w),
      };
    } else {
      // Standing or unsupported seated contemplative pose: opposite arm stays poised & relaxed
      // naturally at the figure's side / lap (zero awkward cross-chest pretzel or torso clipping).
      const seatedLike = base.hips.dy < d.hipStand * 0.8;
      const relaxTarget = seatedLike
        ? rootPoint(r, -side * 0.195 * figure.build * s, base.hips.dy + 0.06 * s, 0.28 * s)
        : rootPoint(r, -side * 0.212 * figure.build * s, base.hips.dy - 0.252 * s, 0.052 * s);
      const relaxShape = seatedLike ? HAND_PRESETS.rest_flat : HAND_PRESETS.relaxed;
      out.hands[other] = {
        ...fromOther,
        pos: [
          lerp(fromOther.pos[0], relaxTarget[0], w),
          lerp(fromOther.pos[1], relaxTarget[1], w),
          lerp(fromOther.pos[2], relaxTarget[2], w),
        ],
        swivel: lerp(fromOther.swivel ?? (seatedLike ? -0.58 : -0.72), seatedLike ? -0.58 : -0.72, w),
        roll: lerp(fromOther.roll ?? (seatedLike ? 0 : -1.32), seatedLike ? 0 : -1.32, w),
        shape: blendHandShape(fromOther.shape, relaxShape, w),
      };
    }
  }
  if (hasSupport) out.wristLocked = true;
  return out;
}

export function applyPonderChin(figure, base, opts) {
  return figure.applyPose(posePonderChin(figure, base, opts));
}

/**
 * Natural, grounded explanatory/lecturing gesture: open-palm lift from rest/desk ->
 * calm sweeping arc -> gentle return to grounded rest strictly within `<= 3.0 s`
 * (never tripping prolonged hover limits) with peak arm velocity `<= 2.5 deg/f`.
 */
export function poseGestureExplain(
  figure,
  base,
  { t, startTime = 0, duration = 3.2, hand = 0, emphasis = 0.6, side = 1, deskY = null } = {},
) {
  const out = clonePose(base);
  const d = figure.dims;
  const s = d.scale;
  const r = base.root;
  const handSide = hand ? 1 : -1;
  const arcDir = handSide * (side >= 0 ? 1 : -1);
  const emp = clamp(emphasis, 0.1, 1.0);
  const hasDesk = deskY != null && Number.isFinite(deskY);

  // Ensure seated/desk resting hands stay grounded on `deskY` whenever a desk datum is supplied.
  if (hasDesk) {
    for (let i = 0; i < 2; i++) {
      const h = out.hands[i];
      if (!h.grip && Math.abs(h.pos[1] - deskY) > 0.003 * s) {
        const sd = i ? 1 : -1;
        out.hands[i] = {
          ...h,
          pos: rootPoint(r, sd * 0.2 * figure.build * s, deskY - r.y + 0.0005, 0.33 * s),
          floor: deskY + 0.032 * s,
          shape: HAND_PRESETS.rest_flat,
        };
      } else if (h.floor == null) {
        out.hands[i] = { ...h, floor: deskY + 0.032 * s };
      }
    }
  }

  // Cap active ungrounded gesture window strictly <= 2.85 s (well inside 3.0 s / 3.5 s limits)
  // centered inside `[startTime, startTime + duration]`.
  const totalDur = Math.max(0.8, duration);
  const activeDur = Math.min(totalDur, 2.85);
  const pad = 0.5 * (totalDur - activeDur);
  const t0 = startTime + pad;
  const t1 = t0 + activeDur;
  if (t <= t0 || t >= t1) return out;

  const u = clamp((t - t0) / activeDur, 0, 1);
  const liftW = u < 0.36 ? glide(0, 0.36, u) : u <= 0.68 ? 1 : 1 - glide(0.68, 1, u);
  const sweepW = glide(0.22, 0.78, u);
  const beat = 0.016 * emp * s * Math.sin(tau * u) * liftW;

  const restHand = out.hands[hand];
  const baseY = hasDesk ? deskY : base.hips.dy + 0.1 * s;
  const liftY = Math.min(
    d.shoulderHeight - 0.04 * s,
    Math.max(baseY + (0.12 + 0.08 * emp) * s, base.hips.dy + (0.16 + 0.07 * emp) * s),
  );
  const apexA = rootPoint(
    r,
    (handSide * 0.21 + arcDir * 0.055 * emp) * figure.build * s,
    liftY - r.y + beat,
    (base.hips.dz || 0) + (0.29 + 0.06 * emp) * s,
  );
  const apexB = rootPoint(
    r,
    (handSide * 0.23 + arcDir * 0.135 * emp) * figure.build * s,
    liftY - r.y - 0.022 * emp * s + beat,
    (base.hips.dz || 0) + (0.32 + 0.04 * emp) * s,
  );
  const arcTarget = [
    lerp(apexA[0], apexB[0], sweepW),
    lerp(apexA[1], apexB[1], sweepW),
    lerp(apexA[2], apexB[2], sweepW),
  ];

  // Subtle coordinated torso/head emphasis without shifting planted feet or opposite hand.
  out.spine.yaw = (out.spine.yaw || 0) + arcDir * 0.05 * emp * liftW;
  out.spine.pitch = (out.spine.pitch || 0) + 0.028 * emp * liftW;
  out.head.yaw = (out.head.yaw || 0) + arcDir * 0.038 * emp * liftW;
  out.head.pitch = (out.head.pitch || 0) - 0.018 * emp * liftW;
  out.spineDistribution = null;

  // Clamp arcTarget comfortably inside arm reach after torso update.
  const fk = evalPoseHeadAndShoulders(figure, out);
  const sh = fk.shoulderStage[hand];
  const dx = arcTarget[0] - sh.x;
  const dy = arcTarget[1] - sh.y;
  const dz = arcTarget[2] - sh.z;
  const dist = Math.hypot(dx, dy, dz);
  const maxR = d.armReach * 0.84;
  if (dist > maxR && dist > 1e-5) {
    const k = maxR / dist;
    arcTarget[0] = sh.x + dx * k;
    arcTarget[1] = sh.y + dy * k;
    arcTarget[2] = sh.z + dz * k;
  }

  const lx = Math.cos(r.yaw);
  const lz = -Math.sin(r.yaw);
  const transitBow = Math.sin(pi * liftW) * 0.022 * s;
  out.hands[hand] = {
    ...restHand,
    pos: [
      lerp(restHand.pos[0], arcTarget[0], liftW) + arcDir * lx * transitBow,
      lerp(restHand.pos[1], arcTarget[1], liftW) + transitBow * 0.65,
      lerp(restHand.pos[2], arcTarget[2], liftW) + arcDir * lz * transitBow,
    ],
    floor: hasDesk ? deskY + 0.032 * s : restHand.floor,
    swivel: lerp(restHand.swivel ?? -0.65, -0.60, liftW),
    roll: lerp(restHand.roll || 0, 0.85 * emp, liftW),
    shape: blendHandShape(restHand.shape, HAND_PRESETS.open_gesture, liftW),
  };
  return out;
}

export function applyGestureExplain(figure, base, opts) {
  return figure.applyPose(poseGestureExplain(figure, base, opts));
}

/**
 * Organic balcony/bench/console lean with subtle hip weight shift, gentle torso pitch,
 * wrist-locked breathing, and both palms resting squarely atop `railY` (`0.000 mm` slip).
 */
export function poseLeanRail(
  figure,
  base,
  { railPos = null, railY = null, weight = 1, t = 0, handSpan = null, floor = null } = {},
) {
  const out = clonePose(base);
  const w = clamp(weight, 0, 1);
  if (w <= 0) return out;

  const d = figure.dims;
  const s = d.scale;
  const r = base.root;
  const sn = Math.sin(r.yaw);
  const cs = Math.cos(r.yaw);
  const lx = cs;
  const lz = -sn;

  let railCenter;
  if (railPos) {
    const rp = resolveStageTarget(figure, railPos, V());
    railCenter = rp ? [rp.x, rp.y, rp.z] : rootPoint(r, 0, 1.02 * s, 0.36 * s);
  } else {
    railCenter = rootPoint(r, 0, 1.02 * s, 0.36 * s);
  }
  const topY =
    railY != null && Number.isFinite(railY)
      ? railY
      : Array.isArray(railPos) && railPos.length >= 3
        ? railPos[1]
        : railPos?.y != null && Number.isFinite(railPos.y)
          ? railPos.y
          : r.y + 1.02 * s;

  // Determine natural forward lean adapted to rail/console height relative to shoulder height.
  const dropRatio = (d.shoulderHeight - (topY - r.y)) / s;
  const leanPitch = clamp(0.11 + Math.max(0, dropRatio - 0.16) * 0.82, 0.1, 0.54);

  // Subtle living hip weight shift + wrist-locked asymmetric respiration (`0.000 mm` palm slip).
  const bc = evalBreathCycle(t, { rateHz: 0.18, wristLock: true, scale: s });
  const weightShift = 0.014 * s * Math.sin(tau * 0.055 * t) * w;
  const forwardHipShift = clamp(Math.max(0, dropRatio - 0.32) * 0.09, 0, 0.045) * s * w;
  const kneeSoften = clamp(Math.max(0, dropRatio - 0.45) * 0.08, 0, 0.032) * s * w;

  out.hips.dx = (base.hips.dx || 0) + weightShift;
  out.hips.dz = (base.hips.dz || 0) + forwardHipShift;
  out.hips.dy = (base.hips.dy || d.hipRest) - kneeSoften;
  // Ensure pelvis height respects leg-reach ceiling during forward hip shift (0.000 mm soleErr).
  {
    const maxShift = Math.hypot(out.hips.dx, out.hips.dz);
    const maxHipY = d.ankle + Math.sqrt(Math.max(0.01 * s * s, d.legStand ** 2 - maxShift * maxShift));
    if (out.hips.dy > maxHipY) out.hips.dy = maxHipY;
  }

  out.chestLift += bc.chestExpansion * w;
  out.spine.pitch = lerp(base.spine.pitch || 0, leanPitch + bc.thoracicPitch * 0.4, w);
  out.spine.roll = (base.spine.roll || 0) - 0.018 * Math.sin(tau * 0.055 * t) * w;
  out.head.pitch = lerp(base.head.pitch || 0, -leanPitch * 0.54 + 0.018 * Math.sin(tau * 0.07 * t), w);
  out.head.yaw = (base.head.yaw || 0) + 0.045 * Math.sin(tau * 0.042 * t + 0.6) * w;
  out.spineDistribution = null;

  // Resolve rail center in figure-local XZ, keeping hands comfortably reachable along the rail.
  const relX = railCenter[0] - r.x;
  const relZ = railCenter[2] - r.z;
  const latLocal = relX * lx + relZ * lz;
  const fwdLocal = relX * sn + relZ * cs;
  const effFwd = clamp(fwdLocal > 0.08 * s ? fwdLocal : 0.36 * s, 0.22 * s, 0.48 * s);
  const effLat = clamp(latLocal, -0.14 * s, 0.14 * s);
  const halfSpan = (handSpan ?? 0.21) * figure.build * s;
  const handFloor = floor ?? topY + 0.014 * s;
  const arc = Math.sin(pi * w);

  const fk = evalPoseHeadAndShoulders(figure, out);

  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const fromH = base.hands[i];
    const palm = rootPoint(r, effLat + side * halfSpan, topY - r.y + 0.0005, effFwd);

    // Verify palm sits within arm reach (preserving exact `topY + 0.0005` height on the rail).
    const sh = fk.shoulderStage[i];
    const dy = palm[1] - sh.y;
    const dx = palm[0] - sh.x;
    const dz = palm[2] - sh.z;
    const maxR = d.armReach * 0.96;
    const maxHorizSq = Math.max(0.01 * s * s, maxR * maxR - dy * dy);
    const horiz = Math.hypot(dx, dz);
    if (horiz * horiz > maxHorizSq && horiz > 1e-5) {
      const k = Math.sqrt(maxHorizSq) / horiz;
      palm[0] = sh.x + dx * k;
      palm[2] = sh.z + dz * k;
    }

    // Adapt outward swivel smoothly for higher rails (shorter heights) so elbows clear
    // `railY` organically without abrupt floor-plane flips, and ramp `floor` linearly with `w`.
    const targetSwivel = -0.58 - clamp((0.36 - dropRatio) * 0.55, 0, 0.32);
    const restFloor = Math.min(fromH.pos[1] + 0.12 * s, handFloor);
    const effFloor = fromH.floor != null ? lerp(fromH.floor, handFloor, w) : lerp(restFloor, handFloor, w);

    out.hands[i] = {
      ...fromH,
      pos: [
        lerp(fromH.pos[0], palm[0], w) + side * lx * 0.02 * s * arc,
        lerp(fromH.pos[1], palm[1], w) + 0.028 * s * arc,
        lerp(fromH.pos[2], palm[2], w) + side * lz * 0.02 * s * arc,
      ],
      floor: effFloor,
      swivel: lerp(fromH.swivel ?? -0.65, targetSwivel, w),
      roll: lerp(fromH.roll || 0, 0, w),
      shape: blendHandShape(fromH.shape, HAND_PRESETS.rest_flat, w),
    };
  }
  out.wristLocked = true;
  return out;
}

export function applyLeanRail(figure, base, opts) {
  return figure.applyPose(poseLeanRail(figure, base, opts));
}

/**
 * Curved reach to a book cover edge, smooth opening/closing arc driving
 * `book.userData.api?.setCoverOpen?.(val)`, automatic grip binding strictly while
 * engaged (`u in [0.22, 0.78]`), and clean release.
 */
// Self-paced time of the whole action; paces the fingers of articulated hands.
const BOOK_SECONDS = 3.5;

export function poseOpenCloseBook(
  figure,
  base,
  { book, hand = 0, u, mode = 'open', floor = null } = {},
) {
  const stage = figure.root.parent;
  const s = figure.dims.scale;
  const uc = clamp(u, 0, 1);
  const isClose = mode === 'close';

  const driveProg = evalCosCruise(clamp((uc - 0.22) / 0.56, 0, 1), 0.32);
  const coverVal = isClose ? 1 - driveProg : driveProg;
  const engaged = uc >= 0.22 && uc <= 0.78;

  // Always drive `setCoverOpen` unconditionally so reverse/shuffled seeks stay bit-exact.
  if (typeof book?.userData?.api?.setCoverOpen === 'function') {
    book.userData.api.setCoverOpen(coverVal);
  }
  if (book?.isObject3D) {
    book.updateWorldMatrix(true, true);
  }

  const info = book?.userData?.info || {};
  const coverAnchor =
    book?.userData?.anchors?.coverEdge ||
    book?.userData?.anchors?.coverGrip ||
    book?.userData?.anchors?.frontCover ||
    null;

  const evalCoverEdge = (val) => {
    if (coverAnchor?.isObject3D) {
      if (val !== coverVal && typeof book?.userData?.api?.setCoverOpen === 'function') {
        book.userData.api.setCoverOpen(val);
        book.updateWorldMatrix(true, true);
      }
      const p = stagePointOf(stage, coverAnchor, V());
      if (val !== coverVal && typeof book?.userData?.api?.setCoverOpen === 'function') {
        book.userData.api.setCoverOpen(coverVal);
        book.updateWorldMatrix(true, true);
      }
      return { point: p.toArray(), anchor: coverAnchor, localPoint: null };
    }
    const coverW = info.coverWidth ?? info.pageWidth ?? 0.2;
    const topY = info.coverTop ?? info.pageTop ?? info.height ?? 0.032;
    const spineX = info.spineX ?? (info.pageWidth ? 0 : -coverW * 0.5);
    const edgeR = info.edgeRadius ?? coverW * 0.78;
    const edgeZ = info.coverGripZ ?? 0.035;
    const theta = clamp(val, 0, 1) * pi;
    const lx = spineX + edgeR * Math.cos(theta);
    const ly = topY + 0.002 + edgeR * Math.sin(theta);
    const lz = edgeZ;
    const localPt = [lx, ly, lz];
    const p = V(lx, ly, lz);
    if (book?.isObject3D) {
      book.localToWorld(p);
      if (stage) stage.worldToLocal(p);
    }
    return { point: p.toArray(), anchor: book?.isObject3D ? book : null, localPoint: localPt };
  };

  const out = clonePose(base);
  const fromHand = base.hands[hand];
  const handFloor = floor ?? fromHand.floor;
  const engageEnv = glide(0, 0.22, uc) * (1 - glide(0.78, 1, uc));

  const currentEdge = evalCoverEdge(coverVal);
  let pos = fromHand.pos;
  let handShape = fromHand.shape;
  let swivel = fromHand.swivel ?? -0.62;

  let pendingGrip = null;
  if (uc <= 0 || uc >= 1) {
    pendingGrip = null;
  } else if (uc < 0.22) {
    const aU = uc / 0.22;
    const q = evalCosCruise(aU, 0.32);
    const psi = 64 * (q * (1 - q)) ** 3;
    const bowSide = hand ? -1 : 1;
    pos = [
      lerp(fromHand.pos[0], currentEdge.point[0], q) + bowSide * 0.015 * s * psi,
      lerp(fromHand.pos[1], currentEdge.point[1], q) + 0.026 * s * psi,
      lerp(fromHand.pos[2], currentEdge.point[2], q),
    ];
    const closeW = glide(0.62, 1, aU);
    handShape = reachHandShape(fromHand.shape, HAND_PRESETS.book_hold, {
      openW: glide(0, 0.55, aU) * (1 - closeW) * 0.85, closeW, u: aU, seconds: 0.22 * BOOK_SECONDS,
    });
    swivel = lerp(fromHand.swivel ?? -0.62, -0.58, q);
    pendingGrip = null;
  } else if (engaged) {
    pos = currentEdge.point.slice();
    handShape = HAND_PRESETS.book_hold;
    swivel = -0.58;
    if (currentEdge.anchor) {
      pendingGrip = {
        obj: book || currentEdge.anchor,
        hand,
        anchor: currentEdge.anchor,
      };
      if (currentEdge.localPoint) pendingGrip.localPoint = currentEdge.localPoint.slice();
    }
  } else {
    const rU = (uc - 0.78) / 0.22;
    const q = evalCosCruise(rU, 0.32);
    const psi = 64 * (q * (1 - q)) ** 3;
    const bowSide = hand ? -1 : 1;
    pos = [
      lerp(currentEdge.point[0], fromHand.pos[0], q) + bowSide * 0.014 * s * psi,
      lerp(currentEdge.point[1], fromHand.pos[1], q) + 0.024 * s * psi,
      lerp(currentEdge.point[2], fromHand.pos[2], q),
    ];
    handShape = reachHandShape(HAND_PRESETS.book_hold, fromHand.shape, {
      openW: glide(0, 0.4, rU), closeW: glide(0.45, 1, rU), u: rU, seconds: 0.22 * BOOK_SECONDS, peak: 0.4,
    });
    swivel = lerp(-0.58, fromHand.swivel ?? -0.62, q);
    pendingGrip = null;
  }

  out.hands[hand] = {
    ...fromHand,
    pos,
    floor: handFloor,
    swivel,
    shape: handShape,
  };
  if (pendingGrip) {
    setPoseGrip(out, hand, pendingGrip);
  } else {
    clearPoseGrip(out, hand);
  }
  out.head.pitch = (base.head.pitch || 0) + 0.055 * engageEnv;
  out.spine.pitch = (base.spine.pitch || 0) + 0.035 * engageEnv;
  out.spineDistribution = null;
  out.coverOpen = coverVal;
  out.coverMode = mode;
  return out;
}

export function applyOpenCloseBook(figure, base, opts) {
  return figure.applyPose(poseOpenCloseBook(figure, base, opts));
}

/**
 * Continuous deterministic contemplative pacing between `from` and `to` using
 * `planTurnWalkTurn` (cephalocaudal 180 ms head lead, 100 ms thorax lead, planted-pivot
 * turns, `0` crab walk, `0.000 mm` foot slip) interleaved with `standing_contemplative`
 * pauses at each turnaround.
 */
export function planPaceLoop(
  figure,
  {
    from,
    to,
    startFrame,
    endFrame,
    pauseFrames = 90,
    fps = 60,
    floorY = 0,
    walkSpeed = null,
    turnDuration = 1.9,
  },
) {
  const d = figure.dims;
  const s = d.scale;
  const fPt = Array.isArray(from) ? [from[0], from.length === 2 ? from[1] : from[2]] : [from.x, from.z];
  const tPt = Array.isArray(to) ? [to[0], to.length === 2 ? to[1] : to[2]] : [to.x, to.z];
  const dx = tPt[0] - fPt[0];
  const dz = tPt[1] - fPt[1];
  const dist = Math.hypot(dx, dz);
  const pauseF = Math.max(0, Math.round(pauseFrames));

  if (dist < 1e-4 || endFrame <= startFrame) {
    const restBase = figure.restPose({ x: fPt[0], y: floorY, z: fPt[1], yaw: 0 });
    const pose = (frameRaw) => {
      const frame = clamp(frameRaw, startFrame, Math.max(startFrame, endFrame));
      return poseIdle(figure, restBase, 'standing_contemplative', frame / fps);
    };
    return {
      pose,
      poseAtTime: (tSec) => pose(tSec * fps),
      startFrame,
      endFrame,
      startPose: () => pose(startFrame),
      endPose: () => pose(endFrame),
      legs: [],
      totalLegs: 0,
      cycleFrames: 0,
    };
  }

  const yawFwd = Math.atan2(dx, dz);
  const yawBack = wrapAngle(yawFwd + pi);
  const speed = walkSpeed != null ? clamp(walkSpeed, 0.45, 1.8) : 1.02 * Math.sqrt(s);
  const preTurnSec = 0.25; // Exceeds 180 ms head lead so pause->turn seam is C2-exact.
  const settleSec = 0.20;  // Exceeds 120 ms coat-tail lag so walk->pause seam is C2-exact.
  const turnSec = Math.max(0.9, turnDuration);
  const walkSec = Math.max(0.5, dist / speed);

  const preTurnF = Math.round(preTurnSec * fps);
  const settleF = Math.round(settleSec * fps);
  const turnF = Math.round(turnSec * fps);
  const walkF = Math.max(Math.round(0.5 * fps), Math.round(walkSec * fps));

  const segments = [];
  let cursor = startFrame;
  let legIdx = 0;

  while (cursor < endFrame || segments.length === 0) {
    const isForward = legIdx % 2 === 0;
    const isFirst = legIdx === 0;
    const origin = isForward ? fPt : tPt;
    const prevYaw = isForward ? (isFirst ? yawFwd : yawBack) : yawFwd;
    const legYaw = isForward ? yawFwd : yawBack;
    const hasTurn1 = !isFirst;

    const legPreF = hasTurn1 ? preTurnF : 0;
    const legTurnF = hasTurn1 ? turnF : 0;
    const legDurF = legPreF + legTurnF + walkF + settleF;

    const cfg = {
      startPos: [origin[0], floorY, origin[1]],
      startYaw: prevYaw,
      walkYaw: legYaw,
      endYaw: legYaw,
      walkDist: dist,
      walkSpeed: dist / (walkF / fps),
      tStart: legPreF / fps,
      turn1Duration: legTurnF / fps,
      walkDuration: walkF / fps,
      turn2Duration: 0,
      floorY,
    };
    const twtPlan = planTurnWalkTurn(figure, cfg, { fps });
    const legStart = cursor;
    const legEnd = cursor + legDurF;
    segments.push({
      kind: 'leg',
      legIdx,
      start: legStart,
      end: legEnd,
      plan: twtPlan,
      endTimeSec: legDurF / fps,
    });
    cursor = legEnd;
    legIdx++;

    if (pauseF > 0 && cursor < endFrame) {
      const pauseBase = twtPlan.poseAtTime(legDurF / fps);
      segments.push({
        kind: 'pause',
        legIdx,
        start: cursor,
        end: cursor + pauseF,
        base: pauseBase,
      });
      cursor += pauseF;
    }
  }

  function evalPausePose(seg, frame) {
    const dur = Math.max(1, seg.end - seg.start);
    const localF = clamp(frame - seg.start, 0, dur);
    const fadeF = Math.min(24, dur * 0.35);
    const env = glide(0, fadeF, localF) * (1 - glide(dur - fadeF, dur, localF));
    if (env <= 1e-6) return clonePose(seg.base);
    const prof = evalIdleProfile('standing_contemplative', frame / fps, {
      seed: figure.name,
      scale: s,
      amp: env,
    });
    const out = clonePose(seg.base);
    out.spine.pitch += prof.torso.pitch * env;
    out.spine.yaw += prof.torso.yaw * env;
    out.spine.roll += prof.torso.roll * env;
    out.head.pitch += prof.head.pitch * env;
    out.head.yaw += prof.head.yaw * env;
    out.head.roll += prof.head.roll * env;
    out.chestLift += (prof.torso.chestLift + (prof.shoulderBreath || 0) * 0.35) * env;
    out.shoulderBreath += (prof.shoulderBreath || 0) * env;
    out.hips.dx += prof.weightShift * env;
    out.spineDistribution = null;
    // Keep pelvis safely inside leg-reach ceiling during subtle lateral weight shift.
    const maxShift = Math.hypot(out.hips.dx, out.hips.dz || 0);
    const maxHipY = d.ankle + Math.sqrt(Math.max(0.01 * s * s, d.legStand ** 2 - maxShift * maxShift));
    if (out.hips.dy > maxHipY) out.hips.dy = maxHipY;
    return out;
  }

  function pose(frameRaw) {
    const frame = clamp(frameRaw, startFrame, endFrame);
    let seg = segments[segments.length - 1];
    for (let i = 0; i < segments.length; i++) {
      if (frame < segments[i].end || i === segments.length - 1) {
        seg = segments[i];
        break;
      }
    }
    if (seg.kind === 'leg') {
      const localT = clamp((frame - seg.start) / fps, 0, seg.endTimeSec);
      return seg.plan.poseAtTime(localT);
    }
    return evalPausePose(seg, frame);
  }

  const fullLegF = preTurnF + turnF + walkF + settleF + pauseF;
  return {
    pose,
    poseAtTime: (tSec) => pose(tSec * fps),
    startFrame,
    endFrame,
    startPose: () => pose(startFrame),
    endPose: () => pose(endFrame),
    legs: segments.filter((seg) => seg.kind === 'leg'),
    totalLegs: legIdx,
    cycleFrames: fullLegF * 2,
  };
}

export function applyPaceLoop(figure, plan, frame) {
  return figure.applyPose(plan.pose(frame));
}

// ── Phase Chaining: Bollo Overshoot-Free Quintic Inertialization ────────────

function addInertialScalar(dstVal, srcCut, srcPrev, dstCut, dstNext, dtStep, dur, elapsed) {
  const x0 = srcCut - dstCut;
  if (Math.abs(x0) < 1e-10) return dstVal;
  const vSrc = (srcCut - srcPrev) / dtStep;
  const vDst = (dstNext - dstCut) / dtStep;
  return dstVal + evalQuinticInertialize(x0, vSrc - vDst, dur, elapsed);
}

function addInertialAngle(dstVal, srcCut, srcPrev, dstCut, dstNext, dtStep, dur, elapsed) {
  const x0 = wrapAngle(srcCut - dstCut);
  if (Math.abs(x0) < 1e-10) return dstVal;
  const vSrc = wrapAngle(srcCut - srcPrev) / dtStep;
  const vDst = wrapAngle(dstNext - dstCut) / dtStep;
  return dstVal + evalQuinticInertialize(x0, vSrc - vDst, dur, elapsed);
}

function inertializePose(dstNow, srcCut, srcPrev, dstCut, dstNext, dtStep, dur, elapsed) {
  const out = clonePose(dstNow);
  const sc = (dv, a, ap, b, bn) => addInertialScalar(dv, a || 0, ap || 0, b || 0, bn || 0, dtStep, dur, elapsed);
  const an = (dv, a, ap, b, bn) => addInertialAngle(dv, a || 0, ap || 0, b || 0, bn || 0, dtStep, dur, elapsed);

  out.root.x = sc(dstNow.root.x, srcCut.root.x, srcPrev.root.x, dstCut.root.x, dstNext.root.x);
  out.root.y = sc(dstNow.root.y, srcCut.root.y, srcPrev.root.y, dstCut.root.y, dstNext.root.y);
  out.root.z = sc(dstNow.root.z, srcCut.root.z, srcPrev.root.z, dstCut.root.z, dstNext.root.z);
  out.root.yaw = an(dstNow.root.yaw, srcCut.root.yaw, srcPrev.root.yaw, dstCut.root.yaw, dstNext.root.yaw);

  out.hips.dx = sc(dstNow.hips.dx, srcCut.hips.dx, srcPrev.hips.dx, dstCut.hips.dx, dstNext.hips.dx);
  out.hips.dy = sc(dstNow.hips.dy, srcCut.hips.dy, srcPrev.hips.dy, dstCut.hips.dy, dstNext.hips.dy);
  out.hips.dz = sc(dstNow.hips.dz, srcCut.hips.dz, srcPrev.hips.dz, dstCut.hips.dz, dstNext.hips.dz);
  out.hips.pitch = an(dstNow.hips.pitch, srcCut.hips.pitch, srcPrev.hips.pitch, dstCut.hips.pitch, dstNext.hips.pitch);
  out.hips.yaw = an(dstNow.hips.yaw, srcCut.hips.yaw, srcPrev.hips.yaw, dstCut.hips.yaw, dstNext.hips.yaw);
  out.hips.roll = an(dstNow.hips.roll, srcCut.hips.roll, srcPrev.hips.roll, dstCut.hips.roll, dstNext.hips.roll);

  for (const key of ['pitch', 'yaw', 'roll']) {
    out.spine[key] = an(dstNow.spine[key], srcCut.spine[key], srcPrev.spine[key], dstCut.spine[key], dstNext.spine[key]);
    out.head[key] = an(dstNow.head[key], srcCut.head[key], srcPrev.head[key], dstCut.head[key], dstNext.head[key]);
  }
  out.chestLift = sc(dstNow.chestLift, srcCut.chestLift, srcPrev.chestLift, dstCut.chestLift, dstNext.chestLift);
  out.shoulderBreath = sc(out.shoulderBreath, srcCut.shoulderBreath, srcPrev.shoulderBreath,
    dstCut.shoulderBreath, dstNext.shoulderBreath);
  // Decay the segment offsets too: dropping an explicit distribution here snaps the head when the seam ends.
  out.spineDistribution = null;
  if (dstNow.spineDistribution || srcCut.spineDistribution) {
    const [now, cut, prev, dst, next] = [dstNow, srcCut, srcPrev, dstCut, dstNext].map((p) => materializeSpineDistribution(p));
    for (const seg of ['lumbar', 'thoracic', 'cervical']) {
      for (const key of ['pitch', 'yaw', 'roll']) {
        now[seg][key] = an(now[seg][key], cut[seg][key], prev[seg][key], dst[seg][key], next[seg][key]);
      }
    }
    out.spineDistribution = now;
  }

  const shapeBlend = glide(0, dur, elapsed);
  for (let i = 0; i < 2; i++) {
    const sf = srcCut.feet[i];
    const sfp = srcPrev.feet[i];
    const df = dstCut.feet[i];
    const dfn = dstNext.feet[i];
    const nf = dstNow.feet[i];
    const gap = Math.hypot(sf.pos[0] - df.pos[0], sf.pos[1] - df.pos[1], sf.pos[2] - df.pos[2]);
    if (gap > 1e-6) {
      out.feet[i].pos = [
        sc(nf.pos[0], sf.pos[0], sfp.pos[0], df.pos[0], dfn.pos[0]),
        sc(nf.pos[1], sf.pos[1], sfp.pos[1], df.pos[1], dfn.pos[1]),
        sc(nf.pos[2], sf.pos[2], sfp.pos[2], df.pos[2], dfn.pos[2]),
      ];
      out.feet[i].planted = false;
    }
    out.feet[i].yaw = an(nf.yaw, sf.yaw, sfp.yaw, df.yaw, dfn.yaw);
    out.feet[i].pitch = an(nf.pitch, sf.pitch, sfp.pitch, df.pitch, dfn.pitch);
    out.feet[i].toeBend = sc(nf.toeBend, sf.toeBend, sfp.toeBend, df.toeBend, dfn.toeBend);

    const sh = srcCut.hands[i];
    const shp = srcPrev.hands[i];
    const dh = dstCut.hands[i];
    const dhn = dstNext.hands[i];
    const nh = dstNow.hands[i];
    out.hands[i].pos = [
      sc(nh.pos[0], sh.pos[0], shp.pos[0], dh.pos[0], dhn.pos[0]),
      sc(nh.pos[1], sh.pos[1], shp.pos[1], dh.pos[1], dhn.pos[1]),
      sc(nh.pos[2], sh.pos[2], shp.pos[2], dh.pos[2], dhn.pos[2]),
    ];
    out.hands[i].swivel = sc(nh.swivel, sh.swivel, shp.swivel, dh.swivel, dhn.swivel);
    out.hands[i].elbowCarry = lerp(sh.elbowCarry ?? 0, nh.elbowCarry ?? 0, shapeBlend);
    out.hands[i].roll = an(nh.roll, sh.roll, shp.roll, dh.roll, dhn.roll);
    out.hands[i].shape = blendHandShape(sh.shape, nh.shape, shapeBlend);
  }
  return out;
}

/**
 * Chains contiguous motion phases with overshoot-free Bollo quintic inertialization
 * (`evalQuinticInertialize`, default) or symmetric minimum-jerk cross-blending (`mode: 'crossfade'`).
 * 100% pure and seek-safe in forward, reverse, and shuffled order.
 */
export function chainMotionPhases(phases, { blend = 24, mode = 'inertialize', memoizeSeams = false } = {}) {
  const list = phases.slice().sort((a, b) => a.start - b.start);
  for (let i = 1; i < list.length; i++) {
    if (Math.abs(list[i].start - list[i - 1].end) > 1e-9) {
      throw new Error('chainMotionPhases: phases must be contiguous');
    }
  }

  if (mode === 'crossfade') {
    return function pose(frame) {
      let i = 0;
      while (i < list.length - 1 && frame >= list[i].end) i++;
      const cur = list[i];
      const half = (j) => Math.min(blend / 2, (list[j].end - list[j].start) / 2, (list[j + 1].end - list[j + 1].start) / 2);
      if (i < list.length - 1 && frame > cur.end - half(i)) {
        const h = half(i);
        return blendPose(cur.pose(frame), list[i + 1].pose(frame), glide(cur.end - h, cur.end + h, frame));
      }
      if (i > 0 && frame < cur.start + half(i - 1)) {
        const h = half(i - 1);
        return blendPose(list[i - 1].pose(frame), cur.pose(frame), glide(cur.start - h, cur.start + h, frame));
      }
      return cur.pose(frame);
    };
  }

  // Causal overshoot-free Bollo quintic inertialization at every boundary (zero pop, zero anticipation artifact).
  // Opt-in `memoizeSeams: true` caches constant boundary poses for pure phases; default `false` preserves live-scene seek parity.
  const dtStep = 1;
  const boundaryCache = memoizeSeams ? new Array(list.length) : null;
  let cacheHits = 0;
  let cacheMisses = 0;
  function pose(frame) {
    let i = 0;
    while (i < list.length - 1 && frame >= list[i].end) i++;
    const cur = list[i];
    if (i > 0) {
      const prev = list[i - 1];
      const dur = Math.min(blend, cur.end - cur.start, prev.end - prev.start);
      const elapsed = frame - cur.start;
      if (dur > 0 && elapsed >= 0 && elapsed < dur) {
        let seam;
        if (boundaryCache) {
          seam = boundaryCache[i];
          if (!seam) {
            const cut = cur.start;
            seam = {
              srcCut: prev.pose(cut),
              srcPrev: prev.pose(Math.max(prev.start, cut - dtStep)),
              dstCut: cur.pose(cut),
              dstNext: cur.pose(Math.min(cur.end, cut + dtStep)),
            };
            boundaryCache[i] = seam;
            cacheMisses++;
          } else {
            cacheHits++;
          }
        } else {
          const cut = cur.start;
          seam = {
            srcCut: prev.pose(cut),
            srcPrev: prev.pose(Math.max(prev.start, cut - dtStep)),
            dstCut: cur.pose(cut),
            dstNext: cur.pose(Math.min(cur.end, cut + dtStep)),
          };
        }
        const dstNow = cur.pose(frame);
        return inertializePose(dstNow, seam.srcCut, seam.srcPrev, seam.dstCut, seam.dstNext, dtStep, dur, elapsed);
      }
    }
    return cur.pose(frame);
  }
  Object.defineProperty(pose, 'cacheStats', {
    enumerable: false,
    get: () => ({ hits: cacheHits, misses: cacheMisses }),
  });
  return pose;
}

// `timing` holds the duration metadata and stays off the enumerable controller list.
export const MOTION_CATALOG = Object.freeze(Object.defineProperty({
  buildWalkCurve,
  evalCosCruise,
  planWalk,
  applyWalk,
  applyWalkCurve,
  planTurnWalkTurn,
  poseTurnWalkTurn,
  applyTurnWalkTurn,
  planStairClimb,
  applyStairClimb,
  seatSpecOf,
  poseSitStand,
  poseChairTransfer,
  poseStepTurn,
  applySitStand,
  poseStandToSit,
  applyStandToSit,
  poseDeskWrite,
  applyDeskWrite,
  poseTypeHover,
  applyTypeHover,
  poseReachAndGrasp,
  applyReachAndGrasp,
  planContactHandoff,
  carryPoint,
  poseCarry,
  posePlaceProp,
  applyPlaceProp,
  poseCupSip,
  applyCupSip,
  poseBookTurn,
  applyBookTurn,
  poseLeverPull,
  applyLeverPull,
  poseDoorAction,
  applyDoorAction,
  poseSilentDialogue,
  applySilentDialogue,
  poseTurnHeadGaze,
  applyTurnHeadGaze,
  poseInspectObject,
  applyInspectObject,
  posePonderChin,
  applyPonderChin,
  poseGestureExplain,
  applyGestureExplain,
  poseLeanRail,
  applyLeanRail,
  poseOpenCloseBook,
  applyOpenCloseBook,
  planPaceLoop,
  applyPaceLoop,
  chainMotionPhases,
  poseIdle,
  withIdle,
}, 'timing', { value: MOTION_TIMING }));
