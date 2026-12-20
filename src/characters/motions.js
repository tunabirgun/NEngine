/**
 * NEngine Seek-Safe Character Motion Controllers
 *
 * Every controller is a frame-pure function returning a stage-frame pose (see `figures.js`).
 * Nothing accumulates between frames, guaranteeing bit-exact forward, reverse, and shuffled
 * evaluation. Directly wired to `NEngine/src/kinematics/`:
 * - `planWalk` / `applyWalkCurve` / `applyTurnWalkTurn`: `evalTurnWalkTurn` + `evalGaitPose`
 *   + Perry 4-rocker `evalReverseFoot` (`0.000 mm` stance slip) + `evalFollowThroughLag`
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
  distributeSpine,
  evalReverseFoot,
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
} from '../kinematics/index.js';
import { RIG, HAND_PRESETS, blendHandShape, blendPose, clonePose } from './figures.js';
import { evalIdleProfile } from './idle_engine.js';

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
  out.chestLift += profile.torso.chestLift;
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
 * Shared world-pinned footstep engine upgraded with Perry & Burnfield 4-rocker foot roll
 * (`evalReverseFoot`), biomechanical gait pelvis/thorax counter-rotation & flexed arm swing
 * (`evalGaitPose`), White & Panjabi 3-bone spine (`distributeSpine`), and Duhamel coat-tail
 * follow-through (`evalFollowThroughLag`). Guarantees 0.000 mm planted foot slide.
 */
function footstepPlan(
  figure,
  { footholds, start, bodyAt, startFrame, endFrame, fps = 60, pad = 0.14, lift = 0.075, armSwing = 0.14, nominalSpeed = 1.25 },
) {
  const d = figure.dims;
  const n = footholds.length;
  const slot = (endFrame - startFrame) / n;
  const ball = RIG.ball * d.scale;
  const windows = footholds.map((_, k) => [startFrame + (k + pad) * slot, startFrame + (k + 1 - pad) * slot]);
  const stands = [[start[0]], [start[1]]];
  footholds.forEach((f) => {
    stands[f.foot].push(f);
  });
  const stepsOf = [0, 1].map((i) => footholds.map((f, k) => (f.foot === i ? k : -1)).filter((k) => k >= 0));
  const bodyOf = (frame) => bodyAt((clamp(frame, startFrame, endFrame) - startFrame) / Math.max(1e-6, endFrame - startFrame));
  const rootSampler = (tSec, out) => {
    const b = bodyOf(tSec * fps);
    if (out) {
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
    }
    return b;
  };

  // Perry & Burnfield Rocker 3/4 heel-off roll derived from body progression past the pinned ball pivot.
  const footDims = {
    ankleHeight: d.ankle,
    heelZ: -RIG.heel * d.scale,
    ballZ: RIG.ball * d.scale,
    toeZ: RIG.toe * d.scale,
  };
  const _rfScratch = {
    ankle: [0, 0, 0],
    heel: [0, 0, 0],
    ball: [0, 0, 0],
    toe: [0, 0, 0],
    contactPoint: [0, 0, 0],
    footPitch: 0,
    toeBend: 0,
    isStance: true,
    rocker: 2,
    rockerName: 'ankle',
    phase: 0,
    cycleIndex: 0,
  };

  const heelOffRocker = (st, body) => {
    const behind = (body.x - st.pos[0]) * Math.sin(st.yaw) + (body.z - st.pos[2]) * Math.cos(st.yaw);
    const prog = glide(0.10 * d.scale, 0.44 * d.scale, behind);
    // Map progression through Perry Rockers 2 -> 3 -> 4 (stance u in [0.45, 0.92]).
    const stanceU = 0.45 + 0.47 * prog;
    evalReverseFoot(stanceU * 0.61, 1.36 * d.scale, lift * d.scale, footDims, {
      stanceFraction: 0.61,
      worldAdvance: false,
      heelStrikeAngle: 0.28,
      ballLiftAngle: 0.46,
      toePushAngle: 0.14,
    }, _rfScratch);
    return {
      pitch: -_rfScratch.footPitch, // figures.js convention: +pitch lifts heel about ball
      toeBend: _rfScratch.toeBend,
      rocker: _rfScratch.rocker,
    };
  };

  function footAt(i, frame, body) {
    const mine = stepsOf[i];
    let done = 0;
    for (let q = 0; q < mine.length; q++) {
      const [a, b] = windows[mine[q]];
      if (frame >= b) {
        done = q + 1;
        continue;
      }
      if (frame > a) {
        const from = stands[i][q];
        const to = stands[i][q + 1];
        const v = (frame - a) / (b - a);
        const e = glide(0, 1, v);
        const rise = lift * d.scale * Math.sin(pi * v) ** 2 + Math.max(0, to.pos[1] - from.pos[1]) * 0.35 * Math.sin(pi * v);
        const liftOff = heelOffRocker(from, bodyOf(a));
        const carry = liftOff.pitch * (1 - glide(0, 0.5, v));
        const toeCarry = liftOff.toeBend * (1 - glide(0, 0.4, v));
        // Perry Rocker 1 dorsiflexion anticipation right before heel-strike.
        const strikePitch = -0.26 * glide(0.48, 0.84, v) * (1 - glide(0.84, 1, v));
        // Follow the curved walk lane on turns so the swing chord never cuts across the planted opposite foot.
        let fx = lerp(from.pos[0], to.pos[0], e);
        const fy = lerp(from.pos[1], to.pos[1], e) + rise;
        let fz = lerp(from.pos[2], to.pos[2], e);
        const side = i ? 1 : -1;
        const lx = Math.cos(body.yaw);
        const lz = -Math.sin(body.yaw);
        const signedLat = ((fx - body.x) * lx + (fz - body.z) * lz) * side;
        const latDeficit = Math.max(0, d.stance - signedLat);
        if (latDeficit > 1e-6) {
          const bow = Math.sin(pi * v) ** 2;
          fx += side * lx * latDeficit * bow;
          fz += side * lz * latDeficit * bow;
        }
        return {
          pos: [fx, fy, fz],
          yaw: lerpAngle(from.yaw, to.yaw, e),
          pitch: carry + strikePitch,
          toeBend: toeCarry,
          rocker: 0,
          planted: false,
        };
      }
      break;
    }
    const st = stands[i][done];
    const rkr = heelOffRocker(st, body);
    return {
      pos: st.pos,
      yaw: st.yaw,
      pitch: rkr.pitch,
      toeBend: rkr.toeBend,
      rocker: rkr.rocker,
      planted: true,
    };
  }

  function reachHeight(frame) {
    const body = bodyOf(frame);
    const sn = Math.sin(body.yaw);
    const cs = Math.cos(body.yaw);
    const reach = d.legReach * 0.984;
    let best = d.hipStand - 0.012 * d.scale;
    for (let i = 0; i < 2; i++) {
      const f = footAt(i, frame, body);
      const side = i ? 1 : -1;
      const p = f.pitch || 0;
      const pivot = p > 0 ? ball : p < 0 ? -RIG.heel * d.scale : 0;
      const forePitch = Math.max(0, p - (f.toeBend || 0));
      const toeExtra = 0.073 * d.scale;
      const fwd =
        pivot - pivot * Math.cos(p) + d.ankle * Math.sin(p) +
        (forePitch > 1e-6 ? toeExtra * (1 - Math.cos(forePitch)) : 0);
      const up =
        d.ankle * Math.cos(p) + pivot * Math.sin(p) +
        (forePitch > 1e-6 ? toeExtra * Math.sin(forePitch) : 0);
      const ax = f.pos[0] + Math.sin(f.yaw) * fwd;
      const az = f.pos[2] + Math.cos(f.yaw) * fwd;
      const horiz = Math.hypot(ax - (body.x + side * RIG.hipX * d.scale * cs), az - (body.z - side * RIG.hipX * d.scale * sn));
      best = Math.min(best, f.pos[1] + up + Math.sqrt(Math.max(0.01, reach * reach - horiz * horiz)) - body.y);
    }
    return best;
  }

  function hipHeight(frame) {
    let acc = 0;
    let count = 0;
    for (let j = -8; j <= 8; j += 2) {
      acc += Math.exp(-reachHeight(frame + j) / 0.004);
      count++;
    }
    const smoothY = -0.004 * Math.log(acc / count);
    const exactY = reachHeight(frame);
    // Guarantee pelvis never exceeds the exact single-frame leg-reach ceiling (zero sole float).
    return 0.5 * (smoothY + exactY - Math.hypot(smoothY - exactY, 0.002 * d.scale));
  }

  function pose(frameRaw) {
    const frame = clamp(frameRaw, startFrame, endFrame);
    const u = (frame - startFrame) / Math.max(1e-6, endFrame - startFrame);
    const body = bodyAt(u);
    const r = { x: body.x, y: body.y, z: body.z, yaw: body.yaw };
    const feet = [footAt(0, frame, body), footAt(1, frame, body)];
    const hipY = hipHeight(frame);

    const gaitPhase = (frame - startFrame) / (2 * slot);
    const env = clamp(Math.sin(pi * u) * 1.65);
    const first = footholds[0].foot === 0 ? 1 : -1;

    // Biomechanical gait calibration from evalGaitPose (vault, lateral sway, obliquity, counter-rotation, flexed elbows).
    const gait = evalGaitPose(gaitPhase + (first < 0 ? 0.5 : 0), nominalSpeed, d.scale, { worldAdvance: false });
    const base = figure.restPose(r);

    // Contralateral flexed arm swing (never locked straight).
    const phaseRad = pi * (frame - startFrame) / slot;
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const armPitch = i === 0 ? gait.rightShoulderPitch : gait.leftShoulderPitch;
      const elbowFlex = i === 0 ? gait.rightElbowFlex : gait.leftElbowFlex;
      const swingZ = clamp(Math.sin(armPitch) * armSwing * 2.2 * d.scale * env, -armSwing * 1.4 * d.scale, armSwing * 1.4 * d.scale);
      const liftY = 0.025 * d.scale * env * Math.sin(elbowFlex) * Math.abs(Math.sin(phaseRad));
      base.hands[i].pos = rootPoint(
        r,
        side * 0.252 * figure.build * d.scale,
        hipY - 0.09 * d.scale + liftY,
        0.075 * d.scale + swingZ,
      );
      base.hands[i].swivel = 0.1 + 0.08 * env;
    }

    // Duhamel follow-through coat-tail & apron lag.
    const follow = evalFollowThroughLag(rootSampler, frame / fps, {
      lags: [0.06, 0.12],
      weights: [0.55, 1.0],
      dt: 1 / fps,
    });

    const pelvisYaw = gait.pelvisYaw * env;
    const thoraxYaw = gait.thoraxYaw * env;
    const spineYaw = thoraxYaw - pelvisYaw;
    const spinePitch = gait.trunkPitch * env;
    const pelvisRoll = gait.pelvisRoll * env;
    const spineDistribution = distributeSpine(spinePitch, spineYaw, -pelvisRoll * 0.55, { gazeStabilize: 0.72 });

    return {
      ...base,
      feet,
      hips: {
        dx: gait.comSwayX * 0.75 * env,
        dy: hipY,
        dz: 0,
        pitch: gait.pelvisPitch * env,
        yaw: pelvisYaw,
        roll: pelvisRoll,
      },
      spine: { pitch: spinePitch, yaw: spineYaw, roll: -pelvisRoll * 0.55 },
      head: { pitch: -0.015 * env, yaw: -spineYaw * 0.4, roll: 0 },
      spineDistribution,
      garmentLag: { trailPitch: follow.tipTrailPitch, lateralWhip: follow.tipLateralWhip },
    };
  }

  return {
    pose,
    footholds,
    windows,
    startFrame,
    endFrame,
    startPose: () => pose(startFrame),
    endPose: () => pose(endFrame),
  };
}

/**
 * Plans a world-pinned walk along arbitrary stage waypoints with Perry 4-rocker footsteps,
 * zero planted-foot slip, gait counter-rotation, and coat-tail follow-through.
 */
export function planWalk(figure, { waypoints, startFrame, endFrame, startYaw = null, endYaw = null, stride = 0.5, cruise = 0.3, fps = 60 }) {
  const d = figure.dims;
  const curve = buildWalkCurve(waypoints, startYaw, endYaw);
  const L = curve.totalLen;
  const n = Math.max(3, Math.round(L / ((1 - cruise) * stride * d.scale)) + 1);
  const slot = (endFrame - startFrame) / n;
  const pad = 0.14;
  const bodyS = (frame) => L * evalCosCruise((clamp(frame, startFrame, endFrame) - startFrame) / Math.max(1e-6, endFrame - startFrame), cruise);
  const strike = (k) => startFrame + (k + 1 - pad) * slot;
  const liftOff = (k) => startFrame + (k + pad) * slot;

  const footAtS = (s, foot) => {
    const c = curve.sample(s);
    const side = foot ? 1 : -1;
    return {
      pos: [c.x + side * d.stance * Math.cos(c.yaw), c.y, c.z - side * d.stance * Math.sin(c.yaw)],
      yaw: c.yaw + side * 0.08,
      foot,
    };
  };

  const footholds = [];
  for (let k = 0; k < n; k++) {
    const s = k >= n - 2 ? L : Math.min(L, 0.5 * (bodyS(strike(k)) + bodyS(liftOff(k + 2))));
    footholds.push(footAtS(s, k % 2));
  }

  const nominalSpeed = clamp(L / Math.max(0.25, (endFrame - startFrame) / fps), 0.5, 2.0);
  const plan = footstepPlan(figure, {
    footholds,
    start: [footAtS(0, 0), footAtS(0, 1)],
    startFrame,
    endFrame,
    fps,
    pad,
    nominalSpeed,
    bodyAt: (u) => curve.sample(L * evalCosCruise(u, cruise)),
  });
  return { ...plan, curve };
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
 * + `evalReverseFoot` (`0.000 mm` planted foot slip, 180 ms head lead, 100 ms thorax lead,
 * `<= 0.095 * scale` lateral sidestep cap, and coat-tail follow-through).
 */
export function poseTurnWalkTurn(figure, config, t) {
  const d = figure.dims;
  const cfg = {
    scale: d.scale,
    pelvisHeight: d.hipStand / d.scale - 0.012,
    stanceHalfWidth: d.stance / d.scale,
    hipHalfWidth: RIG.hipX,
    ankleHeight: RIG.ankleY,
    thighLen: RIG.thigh,
    shankLen: RIG.shin,
    ...config,
  };
  const twt = evalTurnWalkTurn(t, cfg);
  const floorY = cfg.floorY ?? 0;
  const r = { x: twt.pelvisPos[0], y: floorY, z: twt.pelvisPos[2], yaw: twt.pelvisYaw };
  const base = figure.restPose(r);

  // Follow-through coat-tail lag from analytical turn-walk-turn root trajectory.
  const follow = evalFollowThroughLag(
    (tauSec, scratch) => {
      const s = evalTurnWalkTurn(tauSec, cfg);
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

  // Unified right-handed Y-up (+Z forward) foot mapping:
  // feet[0] = rightFoot (-X_local, side = -1); feet[1] = leftFoot (+X_local, side = +1).
  const rf = twt.rightFoot;
  const lf = twt.leftFoot;
  const stepH = Math.max(1e-4, (cfg.stepHeight ?? 0.032) * d.scale);
  const feet = [
    {
      pos: rf.pos.slice(),
      yaw: rf.yaw,
      pitch: rf.isStance ? 0 : -0.14 * Math.sin(pi * clamp(rf.lift / stepH)),
      toeBend: 0,
      planted: rf.isStance,
    },
    {
      pos: lf.pos.slice(),
      yaw: lf.yaw,
      pitch: lf.isStance ? 0 : -0.14 * Math.sin(pi * clamp(lf.lift / stepH)),
      toeBend: 0,
      planted: lf.isStance,
    },
  ];

  // Enforce true leg-reach ceiling on `hips.dy` against actual pitched/planted ankles so soles never float.
  const sn = Math.sin(r.yaw);
  const cs = Math.cos(r.yaw);
  const safeReach = d.legReach * 0.986;
  let hipDy = twt.pelvisPos[1] - floorY;
  for (let i = 0; i < 2; i++) {
    const f = feet[i];
    const side = i ? 1 : -1;
    const p = f.pitch || 0;
    const pivot = p > 0 ? RIG.ball * d.scale : p < 0 ? -RIG.heel * d.scale : 0;
    const fwd = pivot - pivot * Math.cos(p) + d.ankle * Math.sin(p);
    const up = d.ankle * Math.cos(p) + pivot * Math.sin(p);
    const ax = f.pos[0] + Math.sin(f.yaw) * fwd;
    const az = f.pos[2] + Math.cos(f.yaw) * fwd;
    const hipX = r.x + side * RIG.hipX * d.scale * cs;
    const hipZ = r.z - side * RIG.hipX * d.scale * sn;
    const horiz = Math.hypot(ax - hipX, az - hipZ);
    const maxDy = f.pos[1] - floorY + up + Math.sqrt(Math.max(0.01 * d.scale * d.scale, safeReach * safeReach - horiz * horiz));
    if (hipDy > maxDy) hipDy = maxDy;
  }

  // Subtle biomechanical contralateral arm swing during the walk segment.
  if (twt.phaseName === 'walk' && twt.timings.t2 > twt.timings.t1) {
    const wU = clamp((t - twt.timings.t1) / (twt.timings.t2 - twt.timings.t1), 0, 1);
    const gait = evalGaitPose((t - twt.timings.t1) * 0.9, cfg.walkSpeed ?? 1.25, d.scale, { worldAdvance: false });
    const env = Math.sin(pi * wU);
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const shPitch = i === 0 ? gait.rightShoulderPitch : gait.leftShoulderPitch;
      base.hands[i].pos = rootPoint(
        r,
        side * 0.252 * figure.build * d.scale,
        hipDy - 0.09 * d.scale + 0.018 * d.scale * env,
        0.075 * d.scale + Math.sin(shPitch) * 0.28 * d.scale * env,
      );
    }
  }

  return {
    ...base,
    hips: { dx: 0, dy: hipDy, dz: 0, pitch: 0, yaw: 0, roll: 0 },
    spine: { pitch: twt.spine.lumbar.pitch + twt.spine.thoracic.pitch, yaw: twt.relThoraxYaw, roll: 0 },
    head: { pitch: 0, yaw: twt.relHeadYaw, roll: 0 },
    spineDistribution: twt.spine,
    garmentLag: { trailPitch: follow.tipTrailPitch, lateralWhip: follow.tipLateralWhip },
    feet,
    turnWalkTurn: twt,
  };
}

export function planTurnWalkTurn(figure, config, { fps = 60 } = {}) {
  const sample = evalTurnWalkTurn(config.tStart ?? 0, config);
  return {
    pose: (frame) => poseTurnWalkTurn(figure, config, frame / fps),
    poseAtTime: (t) => poseTurnWalkTurn(figure, config, t),
    timings: sample.timings,
  };
}

export function applyTurnWalkTurn(figure, config, t) {
  return figure.applyPose(poseTurnWalkTurn(figure, config, t));
}

/**
 * Tread-locked stair ascent or descent. Each tread holds one pinned foot with zero slide.
 */
export function planStairClimb(figure, { base, yaw, rise, run, steps, startFrame, endFrame, ascending = true, fps = 60 }) {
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

  return footstepPlan(figure, {
    footholds,
    start: [spot(startTread, 0), spot(startTread, 1)],
    startFrame,
    endFrame,
    fps,
    pad: 0.16,
    lift: 0.06,
    armSwing: 0.07,
    nominalSpeed: 0.85,
    bodyAt: (u) => {
      const dist = lerp(from, to, evalCosCruise(u, 0.16));
      return { x: base[0] + sn * dist, y: Math.min(base[1] + steps * rise, groundY(dist)), z: base[2] + cs * dist, yaw: face };
    },
  });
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
  return { x: p.x, y: p.y, z: p.z, yaw: facingYaw ?? Math.atan2(ahead.x - f.x, ahead.z - f.z), floorY: f.y };
}

/**
 * Biomechanical Sit-to-Stand (`direction = 'stand'`, Schenkman et al. 1990 4-phase transfer
 * with natural 35–45 deg forward trunk lean BEFORE seat-off!) or asymmetric Stand-to-Sit
 * (`direction = 'sit'`, Kralj et al. 1990 eccentric braking descent + damped cushion settle).
 * Feet remain strictly planted throughout (`0.000 mm` slide).
 */
export function poseSitStand(figure, { seat, u, footForward = null, direction = 'stand', peakTrunkLean = null }) {
  const d = figure.dims;
  const r = { x: seat.x, y: seat.floorY ?? 0, z: seat.z, yaw: seat.yaw };
  const ff = footForward ?? 0.36 * d.scale;
  const seatHeightLocal = seat.y - r.y;
  const seated = figure.restPose(r, { posture: 'seated', seatHeight: seatHeightLocal, footForward: ff });
  const standY = d.hipStand - 0.012 * d.scale;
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

  const handW = direction === 'sit' ? 1 - glide(0.14, 0.72, k) : glide(0.35, 0.92, k);
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const stand = rootPoint(r, side * 0.252 * figure.build * d.scale, standY - 0.09 * d.scale, ff + 0.05 * d.scale);
    pose.hands[i].pos = pose.hands[i].pos.map((v, q) => lerp(v, stand[q], handW));
    pose.hands[i].shape = blendHandShape(HAND_PRESETS.rest_flat, HAND_PRESETS.relaxed, handW);
    pose.hands[i].swivel = lerp(0.18, 0.1, handW);
  }
  pose.sitStandState = transfer;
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
    swivel: 0.28,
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
    swivel: 0.2,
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
  typewriter.userData.api.setCarriage((phase / 46) % 1);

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
      swivel: 0.22,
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
      : blendHandShape(blendHandShape(from.shape, HAND_PRESETS.open_gesture, Math.max(openPeak, glide(0, 0.55, uc) * (1 - closeW)) * 0.9), grip, closeW);

  pose.hands[hand] = {
    ...from,
    pos: reach.position.slice(),
    floor: floor ?? from.floor,
    swivel: lerp(from.swivel || 0, 0.16, reach.transportProgress),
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
    const open = HAND_PRESETS.open_gesture;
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
      swivel: 0.1,
      shape: blendHandShape(blendHandShape(hold, open, glide(0, 0.4, e.away)), gh.shape, glide(0.45, 1, e.away)),
    };

    // Receiver reaches with single-eased Flash & Hogan curved arc and Jeannerod aperture closing onto contact.
    const reachLin = clamp((frame - frames.reach) / Math.max(1, frames.contact - frames.reach), 0, 1);
    const recvArc = evalCurvedReach(rh.pos, e.receiverTarget, reachLin, {
      scale: receiver.dims.scale,
      side: receiverHand ? 'left' : 'right',
      arcLift: 0.04,
      arcBow: 0.022,
    });
    rPose.hands[receiverHand] = {
      ...rh,
      pos: reachLin <= 0 ? rh.pos : reachLin >= 1 ? e.receiverTarget : recvArc.position.slice(),
      swivel: 0.1,
      shape: blendHandShape(
        blendHandShape(rh.shape, open, 0.9 * glide(0, 0.5, reachLin) * (1 - glide(0.6, 1, reachLin))),
        hold,
        glide(0.6, 1, reachLin),
      ),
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
  pose.hands[hand] = { ...pose.hands[hand], pos: at, swivel: 0.08, shape: HAND_PRESETS[shape] || shape };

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
  { hand, prop, grip, startPos, landPos, surfaceY = null, t, tStart = 0, tLand = 0.8, preset = 'lantern', yaw = 0, floor = null },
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
  const retractU = released ? clamp((t - tLand) / 0.45, 0, 1) : 0;
  const pose = poseReachAndGrasp(figure, base, {
    hand,
    target: grip,
    u: 1 - glide(0, 1, retractU),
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

/**
 * Lifts a cup from its saucer to the lips and returns it smoothly to rest.
 */
export function poseCupSip(figure, base, { hand, cup, home, u, floor = null }) {
  const stage = figure.root.parent;
  const d = figure.dims;
  const grip = cup.userData.anchors.grip;
  const reach = glide(0, 0.22, u) * (1 - glide(0.8, 1, u));
  const carry = glide(0.22, 0.46, u) * (1 - glide(0.58, 0.8, u));
  const tip = bump(clamp((u - 0.42) / 0.2));

  setStageTransform(cup, stage, home.pos, home.quat);
  const gripHome = stagePointOf(stage, grip).toArray();
  const lean = base.spine.pitch || 0;
  const mouth = rootPoint(
    base.root,
    (hand ? 1 : -1) * 0.02 * d.scale,
    base.hips.dy + (0.688 * Math.cos(lean) - 0.055) * d.scale,
    (base.hips.dz || 0) + (0.688 * Math.sin(lean) + 0.125) * d.scale,
  );
  const at = [
    lerp(gripHome[0], mouth[0], carry),
    lerp(gripHome[1], mouth[1], carry) + 0.03 * Math.sin(pi * carry),
    lerp(gripHome[2], mouth[2], carry),
  ];
  const lifted = carry > 1e-6;
  if (lifted) {
    const tilt = new T.Quaternion().setFromAxisAngle(V(1, 0, 0).applyQuaternion(home.quat), -0.5 * tip);
    alignAnchorTo(cup, grip, stage, at, tilt.multiply(home.quat));
  }
  setHeld(cup, lifted);
  const pose = poseReachAndGrasp(figure, base, {
    hand,
    target: at,
    u: reach,
    shape: 'cup_cradle',
    lift: 0.03,
    bow: 0.014,
    floor,
    prop: cup,
    anchor: grip,
  });
  pose.head.pitch += -0.12 * tip;
  pose.spine.pitch += 0.03 * carry;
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

  const pose = poseReachAndGrasp(figure, base, {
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
  pose.spine.pitch += 0.04 * engage + tensionLean;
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
 */
export function poseDoorAction(
  figure,
  base,
  { hand, door, handle = 'handleFront', u, open = 1, mode = 'open', duration = 1.2 },
) {
  const uc = clamp(u, 0, 1);
  const maxAngle = (door.userData.info?.maxAngle ?? (96 * pi) / 180) * open;
  const swingU = clamp((uc - 0.16) / 0.66, 0, 1);
  const doorState = evalDoorSwing(swingU * duration, {
    mode,
    tStart: 0,
    duration,
    openAngle: Math.max(0.1, maxAngle),
  });
  const engage = glide(0, 0.18, uc) * (1 - glide(0.82, 1, uc));

  const api = door.userData.api;
  const drive = () => {
    if (typeof api.setDoorState === 'function') {
      api.setDoorState(doorState.doorAngle, doorState.handleAngle);
    } else {
      api.setOpen(doorState.doorAngle / Math.max(1e-4, door.userData.info?.maxAngle ?? 1.675));
    }
  };

  const pose = poseLeverPull(figure, base, {
    hand,
    prop: door,
    grip: door.userData.anchors[handle],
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
        swivel: lerp(h.swivel || 0, 0.3, g),
      };
    }
    return pose;
  });
}

export function applySilentDialogue(figures, bases, opts) {
  return poseSilentDialogue(figures, bases, opts).map((pose, i) => figures[i].applyPose(pose));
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
  out.spineDistribution = null; // Re-distributed smoothly by figures.js from inertialized spine angles.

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
export function chainMotionPhases(phases, { blend = 24, mode = 'inertialize' } = {}) {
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
  const dtStep = 1;
  return function pose(frame) {
    let i = 0;
    while (i < list.length - 1 && frame >= list[i].end) i++;
    const cur = list[i];
    if (i > 0) {
      const prev = list[i - 1];
      const dur = Math.min(blend, cur.end - cur.start, prev.end - prev.start);
      const elapsed = frame - cur.start;
      if (dur > 0 && elapsed >= 0 && elapsed < dur) {
        const cut = cur.start;
        const srcCut = prev.pose(cut);
        const srcPrev = prev.pose(Math.max(prev.start, cut - dtStep));
        const dstCut = cur.pose(cut);
        const dstNext = cur.pose(Math.min(cur.end, cut + dtStep));
        const dstNow = cur.pose(frame);
        return inertializePose(dstNow, srcCut, srcPrev, dstCut, dstNext, dtStep, dur, elapsed);
      }
    }
    return cur.pose(frame);
  };
}

export const MOTION_CATALOG = Object.freeze({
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
  chainMotionPhases,
  poseIdle,
  withIdle,
});
