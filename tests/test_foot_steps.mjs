#!/usr/bin/env node
/**
 * NEngine Foot Steps and Calm Turn-in-Place Verification Suite
 *
 * Tests `planFootSteps`, `planTurnInPlace`, `auditFootSteps`, and `FOOT_STEP_LIMITS`:
 * - Five turn angles at three statures, with standing idle, carried tray, raised ground,
 *   `spineDistribution` lumbar cap, `fixedHands`, and stage-point targeting.
 * - Ball-of-foot pivot trajectory, foot/leg self-clearance, landings list, and end-pose parity.
 * - `planFootSteps` side step of 15 cm and back.
 * - Frame-order independence and zero-allocation `out` buffer reuse.
 * - Input validation refusals (moving base, overlapping steps, out-of-order same-foot steps).
 * - `proveAudit` with one planted fault per violation code plus `NOTHING_CHECKED`.
 * - Existing `poseStepTurn` at 24 deg via `observe` (must report `STEP_HURRIED` and `HIPS_DROP`).
 * - The four existing engine turns are unchanged.
 *
 * Run: node tests/test_foot_steps.mjs
 */

import assert from 'node:assert/strict';
import { core, characters as C, kinematics as Kin, validation as V } from '../src/index.js';
import {
  FOOT_STEP_LIMITS,
  planFootSteps,
  planTurnInPlace,
  auditFootSteps,
} from '../src/characters/foot_steps.js';
import createTurningDemo, { TURNING_DEMO } from '../showcase/turning_scene.js';
import { assertFingerprint, createFingerprint } from './portable.mjs';

const T = core.THREE;
const DEG = Math.PI / 180;

let passed = 0;
let failed = 0;

function test(name, run) {
  try {
    const note = run();
    passed++;
    console.log(`  [PASS] ${name}${note ? `: ${note}` : ''}`);
  } catch (error) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${error.message.split('\n').slice(0, 8).join('\n         ')}`);
  }
}

const K = core.createAtelier();

// Recorded from the four older turns and clear turns; hands[0..1].elbowSpread (0 here) was added to the pose schema so carried elbows can clear moving obstacles, with zero change to any turn pose or joint position.
const UNCHANGED = {
  clearTurns: { count: 183690, exact: 'f258b8b53e55a432', sums: [33243.98900667107, 33181.08200091873, 33184.54660252825] },
  poseStepTurn: { count: 2627, exact: 'f2c72590d15e3a75', sums: [260.8936544212508, 258.1435507085692, 251.03275187253962] },
  locomotionTurn: { count: 2757, exact: '1f794cddc0a46ee9', sums: [390.53999064397925, 374.03334749940103, 376.31422716243407] },
  turnWalkTurn: { count: 5535, exact: 'f09876dfc6061f9e', sums: [1147.4838171238332, 1139.6544888537546, 1146.225695984439] },
  terrainWalk: { count: 12648, exact: '3e123bd30f61e211', sums: [1877.7958903746028, 1900.8823774763441, 1903.6453716659066] },
};

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeFigure(height, opts = {}) {
  const root = new T.Group();
  const figure = C.createFigure(K, root, {
    name: opts.name ?? `Walker_${height}`,
    height,
    build: opts.build ?? 1,
    hands: 'articulated',
    coat: 'shirt',
    garments: opts.garments ?? 'panels',
    ...(opts.footwear ? { footwear: opts.footwear } : {}),
  });
  return { root, figure };
}

/** Build a simple rectangular serving tray with left and right rim grip anchors. */
function createTray(parent, width = 0.36, depth = 0.24) {
  const tray = new T.Group();
  tray.name = 'Tray';
  const mat = K.mat('#7A5638', 0.65, 0.05);
  K.boxOn(tray, mat, 0, 0, 0, width, 0.012, depth).name = 'Tray.deck';
  const rim = 0.014;
  K.boxOn(tray, mat, -width / 2 + 0.006, 0.012, 0, 0.012, rim, depth).name = 'Tray.rimR';
  K.boxOn(tray, mat, width / 2 - 0.006, 0.012, 0, 0.012, rim, depth).name = 'Tray.rimL';
  const gripR = K.anchor(tray, 'Tray.gripR', -width / 2, 0.012, 0);
  const gripL = K.anchor(tray, 'Tray.gripL', width / 2, 0.012, 0);
  parent.add(tray);
  return { tray, grips: [gripR, gripL], width, depth };
}

/** Standing pose holding a tray comfortably in front of the waist in both hands. */
function trayCarryPose(figure, rest, trayInfo) {
  const pose = C.clonePose(rest);
  const s = figure.dims.scale;
  const r = pose.root;
  const sn = Math.sin(r.yaw);
  const cs = Math.cos(r.yaw);
  const trayY = (r.y || 0) + pose.hips.dy + 0.14 * s;
  const trayFwd = 0.34 * s;
  const cx = r.x + trayFwd * sn;
  const cz = r.z + trayFwd * cs;
  const halfW = trayInfo.width / 2;

  // Palm upward along the tray rim: +Z fingers point forward, -Y palm faces up slightly inward.
  const qBase = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), r.yaw);
  const qPalmUp = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), Math.PI);
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const lx = side * halfW;
    const qSide = qBase.clone().multiply(qPalmUp).multiply(
      new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), -side * 0.12),
    );
    pose.hands[i] = {
      ...pose.hands[i],
      pos: [cx + lx * cs, trayY, cz - lx * sn],
      quat: qSide.toArray(),
      hold: 1,
      swivel: 0,
      roll: 0,
      shape: C.HAND_PRESETS.rest_flat,
      grip: { obj: trayInfo.tray, hand: i, anchor: trayInfo.grips[i] },
    };
  }
  return pose;
}

/** Update tray transform to stay centered between the figure's two hand targets. */
function placeTrayInHands(trayInfo, pose) {
  const h0 = pose.hands[0].pos;
  const h1 = pose.hands[1].pos;
  trayInfo.tray.position.set(
    0.5 * (h0[0] + h1[0]),
    0.5 * (h0[1] + h1[1]) - 0.012,
    0.5 * (h0[2] + h1[2]),
  );
  // +X of tray runs from right hand (h0) to left hand (h1): (cos yaw, 0, -sin yaw).
  const dx = h1[0] - h0[0];
  const dz = h1[2] - h0[2];
  const yaw = Math.atan2(-dz, dx);
  trayInfo.tray.rotation.set(0, yaw, 0);
  trayInfo.tray.updateMatrixWorld(true);
}

/** Rotate a reference pose rigidly about its root by `angle` around +Y. */
function turnPoseRigid(pose, angle) {
  const out = C.clonePose(pose);
  const r = out.root;
  const c = Math.cos(angle);
  const n = Math.sin(angle);
  const rot = (p) => {
    const dx = p[0] - r.x;
    const dz = p[2] - r.z;
    return [r.x + dx * c + dz * n, p[1], r.z - dx * n + dz * c];
  };
  const q = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), angle);
  r.yaw += angle;
  for (const f of out.feet) {
    f.pos = rot(f.pos);
    f.yaw = (f.yaw || 0) + angle;
  }
  for (const h of out.hands) {
    h.pos = rot(h.pos);
    if (h.quat) h.quat = q.clone().multiply(new T.Quaternion(...h.quat)).toArray();
  }
  return out;
}

/** Assert two poses agree on all kinematic fields within `eps`. */
function assertPosesClose(a, b, eps, label) {
  const chk = (x, y, field) => {
    assert.ok(Math.abs(x - y) <= eps, `${label}: ${field} differs by ${Math.abs(x - y)} (got ${x}, expected ${y})`);
  };
  for (const k of ['x', 'y', 'z', 'yaw']) chk(a.root[k] || 0, b.root[k] || 0, `root.${k}`);
  for (const k of ['dx', 'dy', 'dz', 'pitch', 'yaw', 'roll']) chk(a.hips[k] || 0, b.hips[k] || 0, `hips.${k}`);
  for (const k of ['pitch', 'yaw', 'roll']) chk(a.spine[k] || 0, b.spine[k] || 0, `spine.${k}`);
  for (const k of ['pitch', 'yaw', 'roll']) chk(a.head[k] || 0, b.head[k] || 0, `head.${k}`);
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 3; j++) chk(a.feet[i].pos[j], b.feet[i].pos[j], `feet[${i}].pos[${j}]`);
    chk(a.feet[i].yaw || 0, b.feet[i].yaw || 0, `feet[${i}].yaw`);
    chk(a.feet[i].pitch || 0, b.feet[i].pitch || 0, `feet[${i}].pitch`);
    assert.equal(Boolean(a.feet[i].planted), Boolean(b.feet[i].planted), `${label}: feet[${i}].planted`);
    for (let j = 0; j < 3; j++) chk(a.hands[i].pos[j], b.hands[i].pos[j], `hands[${i}].pos[${j}]`);
    if (b.hands[i].quat) {
      assert.ok(a.hands[i].quat, `${label}: hands[${i}].quat missing`);
      const qa = a.hands[i].quat;
      const qb = b.hands[i].quat;
      const dot = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3];
      const sign = dot < 0 ? -1 : 1;
      for (let j = 0; j < 4; j++) chk(qa[j] * sign, qb[j], `hands[${i}].quat[${j}]`);
    }
  }
}

const _u = new T.Vector3();
const _w = new T.Vector3();
const _r = new T.Vector3();
const _p1 = new T.Vector3();
const _p2 = new T.Vector3();
function segmentDistance(a1, b1, a2, b2) {
  _u.subVectors(b1, a1);
  _w.subVectors(b2, a2);
  _r.subVectors(a1, a2);
  const a = _u.dot(_u);
  const e = _w.dot(_w);
  const f = _w.dot(_r);
  const c = _u.dot(_r);
  const b = _u.dot(_w);
  const den = a * e - b * b;
  let s = den > 1e-12 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
  let t = (b * s + f) / e;
  if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -c / a)); }
  else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (b - c) / a)); }
  _p1.copy(a1).addScaledVector(_u, s);
  _p2.copy(a2).addScaledVector(_w, t);
  return _p1.distanceTo(_p2);
}

/** Measure minimum shoe box clearance and shin/thigh capsule gaps between left and right legs. */
function measureLegFootClearance(figure) {
  figure.root.updateMatrixWorld(true);
  const bbs = figure.legs.map((leg) => {
    const inv = leg.end.matrixWorld.clone().invert();
    const box = new T.Box3();
    const v = new T.Vector3();
    leg.end.traverse((o) => {
      if (o.isMesh && o.visible) {
        const pos = o.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).applyMatrix4(inv);
          box.expandByPoint(v);
        }
      }
    });
    return { box, inv };
  });
  let shoeMin = Infinity;
  const v = new T.Vector3();
  for (let i = 0; i < 2; i++) {
    const { box, inv } = bbs[1 - i];
    figure.legs[i].end.traverse((o) => {
      if (o.isMesh && o.visible) {
        const pos = o.geometry.attributes.position;
        for (let k = 0; k < pos.count; k++) {
          v.fromBufferAttribute(pos, k).applyMatrix4(o.matrixWorld).applyMatrix4(inv);
          const d = box.distanceToPoint(v);
          if (d < shoeMin) shoeMin = d;
        }
      }
    });
  }
  const s = figure.dims.scale;
  const L0 = figure.legs[0];
  const L1 = figure.legs[1];
  const h0 = L0.start.getWorldPosition(new T.Vector3());
  const k0 = figure.body.localToWorld(L0.mid.clone());
  const a0 = L0.end.getWorldPosition(new T.Vector3());
  const h1 = L1.start.getWorldPosition(new T.Vector3());
  const k1 = figure.body.localToWorld(L1.mid.clone());
  const a1 = L1.end.getWorldPosition(new T.Vector3());
  return {
    shoeGap: shoeMin * s,
    shinGap: segmentDistance(k0, a0, k1, a1) - 2 * 0.074 * s,
    thighGap: segmentDistance(h0, k0, h1, k1) - 2 * 0.088 * s,
  };
}

// ── 1. Five angles x three statures, with idle, tray, and raised ground ─────

console.log('\nCalm turns across angles and statures');
const ANGLES_DEG = [24, 60, 90, 180, -45];
const STATURES = [1.56, 1.72, 1.88];

for (const height of STATURES) {
  const { root, figure } = makeFigure(height, {
    footwear: height === 1.88 ? { kind: 'workBoot', color: '#8A5A34' } : 'formal',
    build: height === 1.88 ? 1.1 : 1.0,
  });
  const trayInfo = createTray(root);
  const rest = figure.restPose({ x: 0.25, y: 0.42, z: -0.15, yaw: 0.35 });

  for (const deg of ANGLES_DEG) {
    test(`${height} m, ${deg} deg (idle + tray + ground 0.42 m)`, () => {
      const angle = deg * DEG;
      const trayBase = trayCarryPose(figure, rest, trayInfo);
      const baseFn = (t) => C.poseStandingIdle(figure, trayBase, t, {
        seed: `turn_${height}_${deg}`,
        freeHands: [false, false],
      });
      const plan = planTurnInPlace(figure, baseFn, angle);
      assert.ok(Object.isFrozen(plan), 'plan must be frozen');
      assert.ok(Object.isFrozen(plan.steps) && Object.isFrozen(plan.landings), 'steps and landings frozen');
      assert.equal(plan.landings.length, plan.steps.length, 'one landing per step');

      // Landings ordered in time with valid horizontal ball path
      for (let i = 0; i < plan.landings.length; i++) {
        const ld = plan.landings[i];
        assert.ok(ld.foot === 0 || ld.foot === 1);
        assert.equal(ld.position.length, 3);
        assert.ok(Math.abs(ld.position[1] - 0.42) < 1e-6, `landing y=${ld.position[1]}`);
        assert.ok(ld.way > 0.01, `landing way=${ld.way}`);
        if (i > 0) assert.ok(ld.t > plan.landings[i - 1].t, 'landings sorted by time');
      }

      // Audit foot steps
      const footReport = auditFootSteps(figure, plan, { fps: 60 });
      assert.ok(footReport.ok, footReport.violations.map((v) => `${v.code}: ${v.message}`).join('\n'));
      assert.ok(footReport.checked.frames > 100 && footReport.checked.steps === plan.steps.length);
      assert.ok(Array.isArray(footReport.warnings), 'report includes warnings array');

      // Audit motion envelope & darts
      const endFrame = Math.round(plan.duration * 60);
      const env = V.auditMotionEnvelope(figure, (f) => figure.applyPose(plan.pose(f / 60)), 0, endFrame);
      assert.ok(env.ok, env.violations.slice(0, 4).map((v) => `${v.code}@${v.frame}: ${v.measured.toFixed(1)}/${v.limit}`).join('\n'));
      const darts = V.auditDarts(V.recordTalk({ P: figure }, (f) => figure.applyPose(plan.pose(f / 60)), 0, endFrame));
      assert.ok(darts.ok, darts.violations.map((v) => v.message).join('\n'));

      // Tray grip error <= 0.5 mm and leg/foot clearance > 0 across every frame
      let worstTrayMm = 0;
      let minShoeMm = Infinity;
      let minShinMm = Infinity;
      let minThighMm = Infinity;
      const gPos = new T.Vector3();
      for (let f = 0; f <= endFrame; f++) {
        const p = plan.pose(f / 60);
        placeTrayInHands(trayInfo, p);
        figure.applyPose(p);
        figure.root.updateWorldMatrix(true, true);
        for (let h = 0; h < 2; h++) {
          trayInfo.grips[h].getWorldPosition(gPos);
          const err = figure.state.hands[h].grasp.distanceTo(gPos) * 1000;
          if (err > worstTrayMm) worstTrayMm = err;
        }
        const clr = measureLegFootClearance(figure);
        if (clr.shoeGap * 1000 < minShoeMm) minShoeMm = clr.shoeGap * 1000;
        if (clr.shinGap * 1000 < minShinMm) minShinMm = clr.shinGap * 1000;
        if (clr.thighGap * 1000 < minThighMm) minThighMm = clr.thighGap * 1000;
      }
      assert.ok(worstTrayMm <= 0.5, `tray drifted ${worstTrayMm.toFixed(3)} mm (> 0.5 mm)`);
      assert.ok(minShoeMm > 5, `shoes came within ${minShoeMm.toFixed(1)} mm`);
      assert.ok(minShinMm > 0, `shins overlapped (${minShinMm.toFixed(1)} mm)`);
      assert.ok(minThighMm > 0, `thighs overlapped (${minThighMm.toFixed(1)} mm)`);

      // End pose equals rigidly turned base(duration) to 1e-9
      const expectedEnd = turnPoseRigid(baseFn(plan.duration), angle);
      const actualEnd = plan.pose(plan.duration);
      assertPosesClose(actualEnd, expectedEnd, 1e-9, `${height}m ${deg}deg end`);

      return `${plan.duration.toFixed(2)}s, ${footReport.checked.frames}f/${footReport.checked.steps}s, tray ${worstTrayMm.toFixed(3)}mm, shoe>=${minShoeMm.toFixed(1)}mm`;
    });
  }
}

// ── 2. Stage-point targeting, ball pivot, spineDistribution, fixedHands ─────

console.log('\nTurn details: stage point, ball pivot, spineDistribution, fixedHands');

test('planTurnInPlace faces a stage point [x, z] and respects start and pace', () => {
  const { figure } = makeFigure(1.72);
  const rest = figure.restPose({ x: 1.0, y: 0, z: -0.5, yaw: 0.2 });
  // Target 90 deg to the left of current yaw (0.2 + pi/2)
  const targetYaw = 0.2 + Math.PI / 2;
  const pt = [1.0 + 2.5 * Math.sin(targetYaw), -0.5 + 2.5 * Math.cos(targetYaw)];
  const plan = planTurnInPlace(figure, rest, pt, { start: 1.0 });
  assert.ok(plan.duration > 3.9 && plan.duration < 4.2, `duration=${plan.duration}`);
  // Before start, pose equals rest
  assertPosesClose(plan.pose(0.5), rest, 1e-9, 'before start');
  // At end, root yaw faces pt
  const end = plan.pose(plan.duration);
  assert.ok(Math.abs(end.root.yaw - targetYaw) < 1e-9, `end yaw ${end.root.yaw} vs ${targetYaw}`);
  const r = auditFootSteps(figure, plan);
  assert.ok(r.ok, r.violations.map((v) => v.message).join('\n'));
  return `dur=${plan.duration.toFixed(2)}s, checked ${r.checked.frames}f/${r.checked.steps}s`;
});

test('far foot pivots on its ball in first half and translates in second half', () => {
  const { figure } = makeFigure(1.72);
  const rest = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const plan = planTurnInPlace(figure, rest, 45 * DEG);
  const farStep = plan.steps[1];
  assert.equal(farStep.ball, true);
  const ballLen = 0.12 * figure.dims.scale;
  const ballAt = (t) => {
    const f = plan.pose(t).feet[farStep.foot];
    return [f.pos[0] + ballLen * Math.sin(f.yaw), f.pos[2] + ballLen * Math.cos(f.yaw)];
  };
  const b0 = ballAt(farStep.at);
  const bHalf = ballAt(farStep.at + 0.5 * farStep.take);
  const bEnd = ballAt(farStep.at + farStep.take);
  const yaw0 = plan.pose(farStep.at).feet[farStep.foot].yaw;
  const yawHalf = plan.pose(farStep.at + 0.5 * farStep.take).feet[farStep.foot].yaw;
  const yawEnd = plan.pose(farStep.at + farStep.take).feet[farStep.foot].yaw;

  // First half: ball stays stationary, foot completes its turn
  const firstHalfDriftMm = Math.hypot(bHalf[0] - b0[0], bHalf[1] - b0[1]) * 1000;
  assert.ok(firstHalfDriftMm < 0.2, `ball drifted ${firstHalfDriftMm.toFixed(2)} mm during pivot`);
  assert.ok(Math.abs(yawHalf - yawEnd) < 1e-6 && Math.abs(yawHalf - yaw0 - 45 * DEG) < 1e-6, 'yaw turns in first half');
  // Second half: ball moves to final place
  const secondHalfMoveMm = Math.hypot(bEnd[0] - bHalf[0], bEnd[1] - bHalf[1]) * 1000;
  assert.ok(secondHalfMoveMm > 80, `second half ball move ${secondHalfMoveMm.toFixed(1)} mm`);
  return `first-half ball drift ${firstHalfDriftMm.toFixed(3)} mm, second-half travel ${secondHalfMoveMm.toFixed(1)} mm`;
});

test('spineDistribution receives chest lead with lumbar yaw capped at LUMBAR_FACET_YAW_CAP', () => {
  const { figure } = makeFigure(1.72);
  const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  base.spineDistribution = {
    lumbar: { pitch: 0.05, yaw: 7.5 * DEG, roll: 0 },
    thoracic: { pitch: 0.08, yaw: 4 * DEG, roll: 0 },
    cervical: { pitch: 0, yaw: 0, roll: 0 },
  };
  const plan = planTurnInPlace(figure, base, 60 * DEG);
  let maxLumbarYaw = 0;
  let maxThoracicDelta = 0;
  for (let f = 0; f <= Math.round(plan.duration * 60); f++) {
    const p = plan.pose(f / 60);
    assert.ok(p.spineDistribution, 'spineDistribution preserved');
    maxLumbarYaw = Math.max(maxLumbarYaw, Math.abs(p.spineDistribution.lumbar.yaw));
    maxThoracicDelta = Math.max(maxThoracicDelta, Math.abs(p.spineDistribution.thoracic.yaw - 4 * DEG));
  }
  assert.ok(maxLumbarYaw <= Kin.LUMBAR_FACET_YAW_CAP + 1e-9, `lumbar yaw ${(maxLumbarYaw / DEG).toFixed(2)} deg exceeded cap`);
  assert.ok(maxThoracicDelta > 3 * DEG, `thoracic did not receive chest lead (${(maxThoracicDelta / DEG).toFixed(2)} deg)`);
  // End returns to exact base spineDistribution
  const end = plan.pose(plan.duration);
  assert.ok(Math.abs(end.spineDistribution.lumbar.yaw - 7.5 * DEG) < 1e-9);
  assert.ok(Math.abs(end.spineDistribution.thoracic.yaw - 4 * DEG) < 1e-9);
  return `lumbar max ${(maxLumbarYaw / DEG).toFixed(2)} deg <= 8 deg, thoracic delta ${(maxThoracicDelta / DEG).toFixed(2)} deg`;
});

test('fixedHands keeps a gripped hand fixed in stage space while free hand turns with body', () => {
  const { figure } = makeFigure(1.72);
  const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const railAnchor = new T.Object3D();
  railAnchor.position.set(0.28, 0.96, 0.25);
  base.hands[1].pos = [0.28, 0.96, 0.25];
  base.hands[1].quat = [0, 0, 0, 1];
  base.hands[1].hold = 1;
  base.hands[1].gripAnchor = railAnchor;

  const plan = planTurnInPlace(figure, base, 24 * DEG, { fixedHands: [false, true] });
  const end = plan.pose(plan.duration);
  // Hand 1 stayed at [0.28, 0.96, 0.25] with identity quat
  for (let j = 0; j < 3; j++) assert.ok(Math.abs(end.hands[1].pos[j] - base.hands[1].pos[j]) < 1e-9);
  assert.deepEqual(end.hands[1].quat, [0, 0, 0, 1]);
  // Hand 0 turned with the body
  const turned = turnPoseRigid(base, 24 * DEG);
  for (let j = 0; j < 3; j++) assert.ok(Math.abs(end.hands[0].pos[j] - turned.hands[0].pos[j]) < 1e-9);
  return 'left hand fixed on anchor, right hand carried';
});

test('a tray turns with the chest, so the chest does not turn into the forearms', () => {
  const { root, figure } = makeFigure(1.72);
  const base = trayCarryPose(figure, figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 }), createTray(root));
  const plan = planTurnInPlace(figure, base, 90 * DEG);
  let lead = 0;
  let off = 0;
  for (let f = 0; f <= Math.round(plan.duration * 60); f++) {
    const p = plan.pose(f / 60);
    const [r, l] = p.hands;
    const tray = Math.atan2(r.pos[2] - l.pos[2], l.pos[0] - r.pos[0]);
    lead = Math.max(lead, p.spine.yaw - base.spine.yaw);
    off = Math.max(off, Math.abs(tray - p.root.yaw - (p.spine.yaw - base.spine.yaw)));
  }
  assert.ok(lead > 3 * DEG, `chest leads by only ${(lead / DEG).toFixed(2)} deg`);
  assert.ok(off < 1e-9, `tray and chest ${(off / DEG).toFixed(2)} deg apart`);
  return `chest leads by up to ${(lead / DEG).toFixed(1)} deg, tray with it`;
});

test('landings come at the end of each step, at the place where the foot then stands', () => {
  const { figure } = makeFigure(1.72);
  const plan = planTurnInPlace(figure, figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 }), 90 * DEG);
  plan.landings.forEach((ld, i) => {
    const step = plan.steps[i];
    assert.equal(ld.t, step.at + step.take, `landing ${i} at ${ld.t} s, step ${step.at} to ${step.at + step.take} s`);
    assert.equal(plan.pose(ld.t - 1e-3).feet[ld.foot].planted, false, `foot ${ld.foot} is down before its landing`);
    const foot = plan.pose(ld.t).feet[ld.foot];
    assert.equal(foot.planted, true, `foot ${ld.foot} is not down at its landing`);
    assert.deepEqual(foot.pos, [...ld.position]);
  });
  return `${plan.landings.length} landings at ${plan.landings.map((l) => l.t.toFixed(2)).join(', ')} s`;
});

test('head goes ahead of the chest, toes stay level in the ball turn, hanging hands keep clear of the hip', () => {
  const { figure } = makeFigure(1.72);
  const s = figure.dims.scale;
  const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const plan = planTurnInPlace(figure, base, 60 * DEG);
  let head = 0;
  for (let f = 0; f <= plan.duration * 60; f++) head = Math.max(head, plan.pose(f / 60).head.yaw);
  assert.ok(head > 5 * DEG, `head leads the chest by ${(head / DEG).toFixed(1)} deg`);
  const far = plan.steps[1];
  const toes = plan.pose(far.at + far.take / 2).feet[far.foot];
  assert.ok(toes.pitch > 0.09 && Math.abs(toes.toeBend - toes.pitch) < 1e-12, `pitch ${toes.pitch}, toeBend ${toes.toeBend}`);
  // On one foot: the hand on the side of the shifted hip keeps 2 cm more room than the hip took.
  const step = plan.steps[0];
  const p = plan.pose(step.at + step.take / 2);
  const out = (hand, q) => {
    const c = Math.cos(q.root.yaw + q.spine.yaw);
    const n = Math.sin(q.root.yaw + q.spine.yaw);
    return (q.hands[hand].pos[0] - q.root.x) * c - (q.hands[hand].pos[2] - q.root.z) * n;
  };
  for (const hand of [0, 1]) {
    const side = hand ? 1 : -1;
    const moved = side * (out(hand, p) - out(hand, base)) / s;
    assert.ok(moved > 0.02, `hand ${hand} moved out by ${(moved * 1000).toFixed(1)} mm`);
  }
  return `head ${(head / DEG).toFixed(1)} deg ahead, toes level`;
});

test('keeps shoulders and grips of the base, and lets go of an ankle the base holds', () => {
  const { figure } = makeFigure(1.72);
  const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  base.shoulders = [{ elev: 0.03, protract: 0.01 }, { elev: 0, protract: 0.02 }];
  const rail = new T.Object3D();
  base.gripTargets = [{ hand: 0, obj: rail }];
  figure.applyPose(base);
  base.feet.forEach((foot, i) => { foot.anklePos = figure.legs[i].end.getWorldPosition(new T.Vector3()).toArray(); });
  const plan = planTurnInPlace(figure, base, 60 * DEG);
  const p = plan.pose(1.2);
  assert.deepEqual(p.shoulders, base.shoulders);
  assert.equal(p.gripTargets[0].hand, 0);
  assert.equal(p.gripTargets[0].obj, rail);
  assert.ok(p.feet.every((foot) => foot.anklePos == null), 'a foot is still held by its ankle');
  const r = auditFootSteps(figure, plan);
  assert.ok(r.ok, r.violations.map((v) => v.message).join('\n'));
  return 'shoulders, grips, ankles';
});

test('a long rest between two steps brings the weight back to the middle', () => {
  const { figure } = makeFigure(1.72);
  const rest = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const step = (foot, at) => ({ foot, at, take: 0.6, z: rest.feet[foot].pos[2] + 0.04 });
  const plan = planFootSteps(figure, rest, [step(1, 0.3), step(0, 3.0)]);
  assert.ok(Math.abs(plan.pose(0.6).hips.dx) > 0.02);
  for (const t of [1.3, 2.0, 2.65]) assert.ok(Math.abs(plan.pose(t).hips.dx) < 1e-9, `hips still ${(plan.pose(t).hips.dx * 1000).toFixed(1)} mm aside at ${t} s`);
  assert.ok(auditFootSteps(figure, plan).ok);
  return 'hips in the middle from 1.3 to 2.65 s';
});

// ── 2b. Legs and fixed hands: led round, or refused while planning ──────────

console.log('\nLegs that would meet, hands that cannot stay');

/** How deep (mm) the drawn shin of one leg is in the other: its points against the outline of the other. */
function drawnShinDepth(figure) {
  figure.root.updateWorldMatrix(true, true);
  const v = new T.Vector3();
  let depth = -Infinity;
  for (const i of [0, 1]) {
    const [mine, other] = [figure.legs[i].b, figure.legs[1 - i].b];
    const outline = new Map();
    const pts = other.geometry.attributes.position;
    for (let k = 0; k < pts.count; k++) outline.set(pts.getY(k).toFixed(4), Math.max(outline.get(pts.getY(k).toFixed(4)) ?? 0, Math.hypot(pts.getX(k), pts.getZ(k))));
    const rings = [...outline].map(([y, r]) => [Number(y), r]).sort((a, b) => a[0] - b[0]);
    const toOther = other.matrixWorld.clone().invert().multiply(mine.matrixWorld);
    const mesh = mine.geometry.attributes.position;
    for (let k = 0; k < mesh.count; k++) {
      v.fromBufferAttribute(mesh, k).applyMatrix4(toOther);
      const n = rings.findIndex(([y]) => y >= v.y);
      if (n < 1) continue;
      const w = (v.y - rings[n - 1][0]) / (rings[n][0] - rings[n - 1][0]);
      depth = Math.max(depth, rings[n - 1][1] * (1 - w) + rings[n][1] * w - Math.hypot(v.x, v.z));
    }
  }
  return depth * figure.dims.scale * 1000;
}

/** Stance with the ankles `half` m (at 1.768 m) to each side of the middle. */
function stanceOf(figure, half) {
  const pose = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  pose.feet.forEach((foot, i) => { foot.pos[0] = (i ? 1 : -1) * half * figure.dims.scale; });
  return pose;
}

test('turns whose legs stay clear are the same as before the check of the legs', () => {
  const seen = createFingerprint();
  let poses = 0;
  for (const height of STATURES) {
    const { figure } = makeFigure(height);
    const rest = figure.restPose({ x: 0.1, y: 0.42, z: 0, yaw: 0.3 });
    const idle = (t) => C.poseStandingIdle(figure, rest, t, { seed: 'clear' });
    const plans = [
      ...ANGLES_DEG.map((deg) => planTurnInPlace(figure, rest, deg * DEG)),
      planTurnInPlace(figure, idle, 90 * DEG),
      planTurnInPlace(figure, rest, 30 * DEG, { lead: 0 }),
      planTurnInPlace(figure, rest, 35 * DEG, { lead: 0 }),
      planTurnInPlace(figure, stanceOf(figure, 0.07), 60 * DEG),
      planTurnInPlace(figure, stanceOf(figure, 0.06), 60 * DEG, { most: 30 * DEG }),
    ];
    for (const plan of plans) {
      seen.add([plan.duration, plan.steps, plan.landings]);
      for (let f = 0; f <= plan.duration * 30; f++, poses++) seen.add(plan.pose(f / 30));
    }
  }
  assertFingerprint(seen.result(), UNCHANGED.clearTurns, 'clearTurns');
  return `${poses} poses of 30 plans`;
});

test('a foot that leads against the turn goes round the standing leg, or the plan is refused', () => {
  const { figure } = makeFigure(1.72);
  const rest = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  let deep = -Infinity;
  for (const sign of [1, -1]) {
    const lead = sign > 0 ? 0 : 1;
    const plan = planTurnInPlace(figure, rest, sign * 40 * DEG, { lead });
    for (let f = 0; f <= plan.duration * 60; f++) {
      figure.applyPose(plan.pose(f / 60));
      deep = Math.max(deep, drawnShinDepth(figure));
    }
    assert.ok(deep < 4, `shins ${deep.toFixed(1)} mm in each other`);
    assertPosesClose(plan.pose(plan.duration), turnPoseRigid(rest, sign * 40 * DEG), 1e-9, 'end after a detour');
    const ball = (t) => { const f = plan.pose(t).feet[plan.steps[1].foot]; const b = 0.12 * figure.dims.scale; return [f.pos[0] + b * Math.sin(f.yaw), f.pos[2] + b * Math.cos(f.yaw)]; };
    let way = 0;
    for (let k = 0; k < 400; k++) { const [a, b] = [k, k + 1].map((n) => ball(plan.steps[1].at + plan.steps[1].take * n / 400)); way += Math.hypot(b[0] - a[0], b[1] - a[1]); }
    assert.ok(Math.abs(way - plan.landings[1].way) < 1e-3, `landing says ${plan.landings[1].way} m, the ball went ${way} m`);
    const env = V.auditMotionEnvelope(figure, (f) => figure.applyPose(plan.pose(f / 60)), 0, Math.round(plan.duration * 60));
    assert.ok(env.ok, env.violations.slice(0, 3).map((v) => v.code).join(', '));
    assert.throws(
      () => planTurnInPlace(figure, rest, sign * 60 * DEG, { lead }),
      (e) => e instanceof RangeError && /step \d \(foot [01]\).* mm into each other at .*(most|lead)/.test(e.message),
    );
  }
  return `40 deg led round (shins ${deep.toFixed(1)} mm deep), 60 deg refused, both sides`;
});

test('a narrow stance is refused where the legs would meet, and the figure is put back', () => {
  const { figure } = makeFigure(1.72);
  const narrow = stanceOf(figure, 0.06);
  figure.applyPose(narrow);
  assert.throws(() => planTurnInPlace(figure, narrow, 60 * DEG), (e) => e instanceof RangeError && /into each other/.test(e.message));
  assert.equal(figure.pose, narrow, 'planning left the figure in another pose');
  assert.ok(auditFootSteps(figure, planTurnInPlace(figure, narrow, 60 * DEG, { most: 30 * DEG })).ok);
  assert.throws(
    () => planFootSteps(figure, narrow, [{ foot: 1, at: 0.3, take: 0.6, x: narrow.feet[0].pos[0], z: 0 }]),
    (e) => e instanceof RangeError && /into each other/.test(e.message),
    'one foot set on the other',
  );
  return '60 deg refused at once, taken in pairs of 30 deg';
});

test('a fixed hand out of reach is refused with hand, angle and distance, and found by the audit', () => {
  const { figure } = makeFigure(1.72);
  const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  base.hands[1] = { ...base.hands[1], pos: [0.45, 0.98, 0.45], quat: [0, 0, 0, 1], hold: 1 };
  let said = '';
  assert.throws(() => planTurnInPlace(figure, base, 90 * DEG, { fixedHands: [false, true] }), (e) => {
    said = e.message;
    const [, mm, deg] = said.match(/left hand \(1\).*: (\d+) mm .* (\d+) deg,/) ?? [];
    return e instanceof RangeError && Math.abs(mm - 186) < 5 && deg > 80 && deg <= 90;
  });
  const mirrored = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  mirrored.hands[0] = { ...mirrored.hands[0], pos: [-0.45, 0.98, 0.45], quat: [0, 0, 0, 1], hold: 1 };
  assert.throws(() => planTurnInPlace(figure, mirrored, -90 * DEG, { fixedHands: [true, false] }), /right hand \(0\)/);
  assert.ok(planTurnInPlace(figure, base, 90 * DEG).duration > 3, 'the same hand carried along is fine');

  // The same movement without the planner's refusal: carried by hand, looked at by the audit.
  const plan = planTurnInPlace(figure, base, 90 * DEG);
  const r = auditFootSteps(figure, plan, {
    observe: (t) => {
      const p = plan.pose(t);
      p.hands[1].pos = [0.45, 0.98, 0.45];
      p.hands[1].quat = [0, 0, 0, 1];
      return p;
    },
  });
  const off = r.violations.find((v) => v.code === 'HAND_OFF_PLACE');
  assert.ok(off && off.measured > 0.15 && off.required === 0.002 && off.id === `${figure.name}.left`, `found ${r.violations.map((v) => v.code)}`);
  return said.slice(said.indexOf('the fixed'));
});

// ── 3. planFootSteps: side step of 15 cm and back ───────────────────────────

console.log('\nplanFootSteps: side step 15 cm and back');

test('side step 15 cm right and back passes all audits and returns to base', () => {
  const { figure } = makeFigure(1.72);
  const rest = figure.restPose({ x: 0.1, y: 0, z: 0.2, yaw: 0.3 });
  const c = Math.cos(rest.root.yaw);
  const sn = Math.sin(rest.root.yaw);
  // 15 cm to figure's right (-local X)
  const dx = -0.15 * c;
  const dz = 0.15 * sn;
  const f0 = rest.feet[0];
  const f1 = rest.feet[1];
  const steps = [
    { foot: 0, at: 0.30, take: 0.62, x: f0.pos[0] + dx, z: f0.pos[2] + dz, yaw: f0.yaw, lift: 0.024, ball: false },
    { foot: 1, at: 1.12, take: 0.56, x: f1.pos[0] + dx, z: f1.pos[2] + dz, yaw: f1.yaw, lift: 0.020, ball: false },
    { foot: 1, at: 2.00, take: 0.62, x: f1.pos[0], z: f1.pos[2], yaw: f1.yaw, lift: 0.024, ball: false },
    { foot: 0, at: 2.82, take: 0.56, x: f0.pos[0], z: f0.pos[2], yaw: f0.yaw, lift: 0.020, ball: false },
  ];
  const plan = planFootSteps(figure, rest, steps);
  const r = auditFootSteps(figure, plan);
  assert.ok(r.ok, r.violations.map((v) => `${v.code}: ${v.message}`).join('\n'));
  assert.equal(r.checked.steps, 4);
  assert.equal(plan.landings.length, 4);
  for (const ld of plan.landings) assert.ok(Math.abs(ld.way - 0.15) < 1e-3, `landing way=${ld.way}`);

  const endFrame = Math.round(plan.duration * 60);
  const env = V.auditMotionEnvelope(figure, (f) => figure.applyPose(plan.pose(f / 60)), 0, endFrame);
  assert.ok(env.ok, env.violations.slice(0, 4).map((v) => `${v.code}@${v.frame}: ${v.measured.toFixed(1)}/${v.limit}`).join('\n'));
  const darts = V.auditDarts(V.recordTalk({ P: figure }, (f) => figure.applyPose(plan.pose(f / 60)), 0, endFrame));
  assert.ok(darts.ok, darts.violations.map((v) => v.message).join('\n'));

  // Clearance on every frame
  let minShoeMm = Infinity;
  for (let f = 0; f <= endFrame; f++) {
    figure.applyPose(plan.pose(f / 60));
    const clr = measureLegFootClearance(figure);
    assert.ok(clr.shinGap > 0 && clr.thighGap > 0, `leg overlap at frame ${f}`);
    minShoeMm = Math.min(minShoeMm, clr.shoeGap * 1000);
  }
  assert.ok(minShoeMm > 20, `shoe gap ${minShoeMm.toFixed(1)} mm`);
  assertPosesClose(plan.pose(plan.duration), rest, 1e-9, 'side step end');
  return `4 steps, dur=${plan.duration.toFixed(2)}s, shoe>=${minShoeMm.toFixed(1)}mm, checked ${r.checked.frames}f`;
});

// ── 4. Frame-order independence and zero-allocation `out` reuse ─────────────

console.log('\nFrame-order independence and zero-allocation out reuse');

test('same result in any order of frames and with out reused', () => {
  const { figure } = makeFigure(1.72);
  const rest = figure.restPose({ x: 0.2, y: 0, z: -0.1, yaw: 0.5 });
  rest.hands[0].quat = [0, 0, 0, 1];
  rest.hands[0].hold = 1;
  rest.spineDistribution = {
    lumbar: { pitch: 0.02, yaw: 0.01, roll: 0 },
    thoracic: { pitch: 0.03, yaw: 0.02, roll: 0 },
    cervical: { pitch: 0, yaw: 0, roll: 0 },
  };
  const plan = planTurnInPlace(figure, rest, 90 * DEG);
  const times = [0, 0.25, 0.61, 1.15, 1.80, 2.42, plan.duration];
  const fresh = times.map((t) => plan.pose(t));
  const order = [5, 1, 6, 0, 3, 2, 4];

  const out = C.createPoseBuffer();
  const refs = {
    root: out.root,
    hips: out.hips,
    spine: out.spine,
    head: out.head,
    f0: out.feet[0].pos,
    f1: out.feet[1].pos,
    h0: out.hands[0].pos,
    h1: out.hands[1].pos,
  };
  // Prime out once and grab pooled quat / spineDistribution refs
  plan.pose(times[0], out);
  const h0QuatRef = out.hands[0].quat;
  const sdRef = out.spineDistribution;

  for (const idx of order) {
    const res = plan.pose(times[idx], out);
    assert.equal(res, out, 'returns out itself');
    assert.equal(out.root, refs.root);
    assert.equal(out.hips, refs.hips);
    assert.equal(out.feet[0].pos, refs.f0);
    assert.equal(out.feet[1].pos, refs.f1);
    assert.equal(out.hands[0].pos, refs.h0);
    assert.equal(out.hands[1].pos, refs.h1);
    assert.equal(out.hands[0].quat, h0QuatRef, 'reuses hand quat buffer');
    assert.equal(out.spineDistribution, sdRef, 'reuses spineDistribution buffer');
    assertPosesClose(res, fresh[idx], 0, `shuffled[${idx}]`);
  }
  return `${order.length} shuffled queries, 0 nested reallocations`;
});

// ── 5. Refusals (RangeError) ────────────────────────────────────────────────

console.log('\nInput refusals');

test('refuses base that moves its own feet, overlapping steps, and bad same-foot order', () => {
  const { figure } = makeFigure(1.72);
  const rest = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

  // Base that moves its own feet
  const movingBase = (t) => {
    const p = C.clonePose(rest);
    p.feet[0].pos[0] += 0.05 * Math.min(1, t);
    return p;
  };
  assert.throws(() => planTurnInPlace(figure, movingBase, 24 * DEG), RangeError);

  // The same through one buffer handed back again and again, and a foot that only turns
  const buffer = C.createPoseBuffer();
  const reused = (move) => (t) => {
    C.clonePoseInto(buffer, rest);
    move(buffer.feet[0], t);
    return buffer;
  };
  assert.throws(() => planTurnInPlace(figure, reused((f, t) => { f.pos[0] += 0.05 * t; }), 24 * DEG), RangeError, 'slides through one buffer');
  assert.throws(() => planTurnInPlace(figure, reused((f, t) => { f.yaw += 0.3 * t; }), 24 * DEG), RangeError, 'turns through one buffer');
  assert.throws(() => planTurnInPlace(figure, (t) => { const p = C.clonePose(rest); p.feet[1].yaw += 0.02 * t; return p; }, 24 * DEG), RangeError, 'turns in fresh poses');
  const still = planTurnInPlace(figure, reused(() => {}), 24 * DEG);
  assertPosesClose(still.pose(1.1), planTurnInPlace(figure, rest, 24 * DEG).pose(1.1), 0, 'a base in one buffer that stands still');

  // Overlapping steps must throw RangeError naming both
  const f0 = rest.feet[0];
  const f1 = rest.feet[1];
  assert.throws(
    () => planFootSteps(figure, rest, [
      { foot: 0, at: 0.30, take: 0.60, x: f0.pos[0], z: f0.pos[2], yaw: f0.yaw, lift: 0.02 },
      { foot: 1, at: 0.70, take: 0.50, x: f1.pos[0], z: f1.pos[2], yaw: f1.yaw, lift: 0.02 },
    ]),
    (err) => err instanceof RangeError && /0/.test(err.message) && /1/.test(err.message),
  );

  // Two steps of one foot in a row without `at` later must throw RangeError naming both
  assert.throws(
    () => planFootSteps(figure, rest, [
      { foot: 0, at: 1.20, take: 0.50, x: f0.pos[0], z: f0.pos[2], yaw: f0.yaw, lift: 0.02 },
      { foot: 0, at: 0.30, take: 0.50, x: f0.pos[0], z: f0.pos[2], yaw: f0.yaw, lift: 0.02 },
    ]),
    (err) => err instanceof RangeError && /0/.test(err.message) && /1/.test(err.message),
  );

  // Invalid pace / most / lead
  assert.throws(() => planTurnInPlace(figure, rest, 24 * DEG, { pace: 0 }), RangeError);
  assert.throws(() => planTurnInPlace(figure, rest, 24 * DEG, { most: 0 }), RangeError);
  assert.throws(() => planTurnInPlace(figure, rest, 24 * DEG, { lead: 2 }), RangeError);
  assert.throws(() => planTurnInPlace(figure, rest, [0, 0, 1]), RangeError, 'a point of three numbers');
  assert.throws(() => planFootSteps(figure, rest, [{ foot: 1, at: 0.3, take: 0.6 }], { chestLead: NaN }), RangeError);
  return '11 RangeErrors checked';
});

// ── 6. proveAudit with one planted fault per code + NOTHING_CHECKED ─────────

console.log('\nproveAudit: planted faults for every code');

test('proveAudit catches all 9 codes and NOTHING_CHECKED', () => {
  const { figure } = makeFigure(1.72);
  const rest = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const cleanPlan = planTurnInPlace(figure, rest, 45 * DEG);

  const faults = [
    {
      name: 'both feet off ground by 0.05 s (poseStepTurn-like overlap)',
      code: 'FEET_TOGETHER',
      run: () => {
        const dur = 1.2;
        const obs = (t) => {
          const p = C.clonePose(rest);
          const s0 = t > 0.15 && t < 0.65 ? Math.sin(Math.PI * (t - 0.15) / 0.50) : 0;
          const s1 = t > 0.60 && t < 1.10 ? Math.sin(Math.PI * (t - 0.60) / 0.50) : 0;
          p.feet[0].pos[1] += 0.024 * figure.dims.scale * s0;
          p.feet[0].planted = s0 <= 0;
          p.feet[0].rocker = s0 <= 0 ? 2 : 0;
          p.feet[1].pos[1] += 0.024 * figure.dims.scale * s1;
          p.feet[1].planted = s1 <= 0;
          p.feet[1].rocker = s1 <= 0 ? 2 : 0;
          return p;
        };
        return auditFootSteps(figure, { duration: dur }, { observe: obs });
      },
    },
    {
      name: 'hurried step (pace 2.5)',
      code: 'STEP_HURRIED',
      run: () => auditFootSteps(figure, planTurnInPlace(figure, rest, 24 * DEG, { pace: 2.5 })),
    },
    {
      name: 'gap between steps only 0.05 s',
      code: 'NO_REST_BETWEEN',
      run: () => {
        const f0 = rest.feet[0];
        const f1 = rest.feet[1];
        const p = planFootSteps(figure, rest, [
          { foot: 1, at: 0.30, take: 0.55, x: f1.pos[0], z: f1.pos[2] + 0.05, yaw: f1.yaw, lift: 0.020 },
          { foot: 0, at: 0.90, take: 0.55, x: f0.pos[0], z: f0.pos[2] + 0.05, yaw: f0.yaw, lift: 0.020 },
        ]);
        return auditFootSteps(figure, p);
      },
    },
    {
      name: 'foot lifted 4.5 cm',
      code: 'FOOT_HIGH',
      run: () => {
        const f1 = rest.feet[1];
        const p = planFootSteps(figure, rest, [
          { foot: 1, at: 0.30, take: 0.65, x: f1.pos[0], z: f1.pos[2] + 0.04, yaw: f1.yaw, lift: 0.045 },
        ]);
        return auditFootSteps(figure, p);
      },
    },
    {
      name: 'standing foot slips 3 mm during stand',
      code: 'FOOT_SLIPS',
      run: () => auditFootSteps(figure, cleanPlan, {
        observe: (t) => {
          const p = cleanPlan.pose(t);
          if (p.feet[0].planted && t > 0.3 && t < 1.0) p.feet[0].pos[0] += 0.003 * (t - 0.3) / 0.7;
          return p;
        },
      }),
    },
    {
      name: 'weight shift sign reversed',
      code: 'WEIGHT_WRONG',
      run: () => auditFootSteps(figure, cleanPlan, {
        observe: (t) => {
          const p = cleanPlan.pose(t);
          p.hips.dx = -p.hips.dx;
          return p;
        },
      }),
    },
    {
      name: 'knees bend past 45 deg',
      code: 'KNEES_BEND',
      run: () => auditFootSteps(figure, cleanPlan, {
        observe: (t) => {
          const p = cleanPlan.pose(t);
          if (t > 0.4 && t < 0.9) {
            p.hips.dy -= 0.055 * figure.dims.scale * Math.sin(Math.PI * (t - 0.4) / 0.5);
          }
          return p;
        },
      }),
    },
    {
      name: 'hips drop 2.3 cm during turn',
      code: 'HIPS_DROP',
      run: () => auditFootSteps(figure, cleanPlan, {
        observe: (t) => {
          const p = cleanPlan.pose(t);
          p.hips.dy -= 0.023 * figure.dims.scale * Math.sin(Math.PI * t / cleanPlan.duration);
          return p;
        },
      }),
    },
  ];

  faults.push({
    name: 'hanging hand sent 10 cm below its reach',
    code: 'HAND_OFF_PLACE',
    run: () => auditFootSteps(figure, cleanPlan, {
      observe: (t) => {
        const p = cleanPlan.pose(t);
        if (t > 1) p.hands[0].pos[1] -= 0.10;
        return p;
      },
    }),
  });

  const proof = V.proveAudit(() => auditFootSteps(figure, cleanPlan), faults, { name: 'auditFootSteps' });
  assert.ok(proof.ok, proof.violations.map((v) => `${v.code}: ${v.message}`).join('\n'));
  assert.equal(proof.planted.length, Object.keys(FOOT_STEP_LIMITS).length);
  assert.ok(proof.planted.every((p) => p.found), 'every planted fault found');
  assert.ok(proof.checked.frames > 0 && proof.checked.steps === 2);

  // NOTHING_CHECKED when no steps take place
  const emptyAudit = auditFootSteps(figure, { duration: 0.5 }, { observe: () => rest });
  assert.equal(emptyAudit.ok, false);
  assert.ok(emptyAudit.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'empty steps triggers NOTHING_CHECKED');

  // Verify agreed finding shape on every planted fault
  const sampleErr = auditFootSteps(figure, cleanPlan, {
    observe: (t) => {
      const p = cleanPlan.pose(t);
      p.hips.dx = -p.hips.dx;
      return p;
    },
  });
  const f0 = sampleErr.violations.find((v) => v.code === 'WEIGHT_WRONG');
  assert.ok(f0 && typeof f0.id === 'string' && Number.isInteger(f0.frame) && typeof f0.message === 'string' && typeof f0.measured === 'number' && typeof f0.required === 'number');

  return `9/9 faults caught, checked { frames: ${proof.checked.frames}, steps: ${proof.checked.steps} }`;
});

test('each limit finds a fault just beyond it and lets pass what lies just inside', () => {
  const { figure } = makeFigure(1.72);
  const s = figure.dims.scale;
  const rest = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const clean = planTurnInPlace(figure, rest, 45 * DEG);
  const first = clean.steps[0];
  const mid = first.at + first.take / 2;
  const codesOf = (r) => new Set(r.violations.map((v) => v.code));
  const change = (fn) => auditFootSteps(figure, clean, { observe: (t) => { const p = clean.pose(t); fn(p, t); return p; } });
  const two = (take, gap) => auditFootSteps(figure, planFootSteps(figure, rest, [
    { foot: 1, at: 0.3, take, z: rest.feet[1].pos[2] + 0.02, lift: 0.012 },
    { foot: 0, at: 0.3 + take + gap, take, z: rest.feet[0].pos[2] + 0.02, lift: 0.012 },
  ]));
  const lifted = (cm) => auditFootSteps(figure, planFootSteps(figure, rest, [{ foot: 1, at: 0.3, take: 0.7, lift: cm / 100 }]));
  const bump = (t) => Math.max(0, 1 - ((t - mid) / 0.15) ** 2);
  // Depth of the hips that gives a knee bend, and hips.dx that gives a share, by halving.
  const solve = (measure, lo, hi, want) => { for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (measure(m) < want) lo = m; else hi = m; } return (lo + hi) / 2; };
  const at = clean.pose(mid);
  const kneeAt = (dy) => {
    const p = clean.pose(mid);
    p.hips.dy -= dy;
    figure.applyPose(p);
    figure.root.updateWorldMatrix(true, true);
    return Math.max(...figure.legs.map((leg) => {
      const hip = leg.start.getWorldPosition(new T.Vector3());
      const knee = figure.body.localToWorld(leg.mid.clone());
      return knee.clone().sub(hip).angleTo(leg.end.getWorldPosition(new T.Vector3()).sub(knee)) / DEG;
    }));
  };
  const shareAt = (dx) => {
    const p = clean.pose(mid);
    p.hips.dx = dx;
    figure.applyPose(p);
    figure.root.updateWorldMatrix(true, true);
    const [a, b] = [first.foot, 1 - first.foot].map((i) => figure.legs[i].end.getWorldPosition(new T.Vector3()));
    const hips = figure.hips.getWorldPosition(new T.Vector3());
    return ((hips.x - a.x) * (b.x - a.x) + (hips.z - a.z) * (b.z - a.z)) / ((b.x - a.x) ** 2 + (b.z - a.z) ** 2);
  };
  const kneeDrop = (deg) => solve(kneeAt, 0, 0.1, deg);
  const shareDx = (share) => (first.foot ? -1 : 1) * solve((m) => shareAt((first.foot ? -1 : 1) * m), -0.05, 0.05, share);
  const cases = [
    ['STEP_HURRIED', two(0.33, 0.2), two(0.36, 0.2)],
    ['NO_REST_BETWEEN', two(0.5, 0.075), two(0.5, 0.11)],
    ['FOOT_HIGH', lifted(3.7), lifted(3.3)],
    ['FOOT_SLIPS', change((p, t) => { p.feet[0].pos[0] += t > 0.5 && t < 1 ? 0.0013 : 0; }), change((p, t) => { p.feet[0].pos[0] += t > 0.5 && t < 1 ? 0.0007 : 0; })],
    ['WEIGHT_WRONG', change((p, t) => { if (bump(t) > 0) p.hips.dx = shareDx(0.46); }), change((p, t) => { if (bump(t) > 0) p.hips.dx = shareDx(0.56); })],
    ['KNEES_BEND', change((p, t) => { if (Math.abs(t - mid) < 0.02) p.hips.dy -= kneeDrop(46.5); }), change((p, t) => { if (Math.abs(t - mid) < 0.02) p.hips.dy -= kneeDrop(43.5); })],
    ['HIPS_DROP', change((p, t) => { p.hips.dy -= 0.0145 * s * bump(t); }), change((p, t) => { p.hips.dy -= 0.0095 * s * bump(t); })],
  ];
  assert.ok(at.hips.dx !== 0);
  for (const [code, beyond, inside] of cases) {
    assert.ok(codesOf(beyond).has(code), `${code}: missed just beyond its limit (${[...codesOf(beyond)]})`);
    assert.ok(!codesOf(inside).has(code), `${code}: false alarm just inside its limit`);
  }
  return `${cases.length} limits from both sides`;
});

test('looks at every frame, and reports a fault that lasts to the end', () => {
  const { figure } = makeFigure(1.72);
  const plan = planTurnInPlace(figure, figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 }), 45 * DEG);
  const last = Math.round(plan.duration * 60);
  const shoved = (bad) => auditFootSteps(figure, plan, { observe: (t, f) => { const p = plan.pose(t); if (bad(f)) p.feet[0].pos[2] += 0.004; return p; } });
  for (const at of [5, 6, 121, 122]) {
    const slip = shoved((f) => f === at).violations.filter((v) => v.code === 'FOOT_SLIPS');
    assert.ok(slip.length === 1 && slip[0].frame === at && slip[0].until === undefined, `frame ${at}: ${JSON.stringify(slip)}`);
  }
  const open = shoved((f) => f > last - 10).violations.find((v) => v.code === 'FOOT_SLIPS');
  assert.ok(open && open.until === last, `a slip up to the last frame ${last}: ${JSON.stringify(open)}`);
  assert.equal(shoved(() => false).checked.frames, last + 1);
  return `${last + 1} frames, single faults on odd and even ones`;
});

test('the ground is where the feet stand: hops, lowered hips and other planners', () => {
  const { figure } = makeFigure(1.72);
  const rest = figure.restPose({ x: 0.2, y: 0.3, z: 0.1, yaw: 0.3 });
  const plan = planTurnInPlace(figure, rest, 60 * DEG);
  const look = (fn) => auditFootSteps(figure, plan, { observe: (t) => { const p = plan.pose(t); fn(p, t); return p; } });
  const codesOf = (r) => [...new Set(r.violations.map((v) => v.code))].sort().join();
  const wave = (t) => Math.sin(Math.PI * t / plan.duration) ** 2;

  const hop = look((p, t) => { const up = t > 1.95 ? 0.06 * Math.sin(Math.PI * (t - 1.95) / 0.18) ** 2 : 0; p.root.y += up; p.feet.forEach((f) => { f.pos[1] += up; }); });
  assert.ok(codesOf(hop).includes('FEET_TOGETHER'), `hop of the whole body: ${codesOf(hop)}`);
  const byRoot = look((p, t) => { p.root.y -= 0.05 * wave(t); });
  const byHips = look((p, t) => { p.hips.dy -= 0.05 * wave(t); });
  const drop = (r) => r.violations.find((v) => v.code === 'HIPS_DROP')?.measured;
  assert.ok(drop(byRoot) > 0.04 && Math.abs(drop(byRoot) - drop(byHips)) < 1e-6, `hips lowered: root.y ${drop(byRoot)}, hips.dy ${drop(byHips)}`);
  assert.ok(!codesOf(byRoot).includes('FEET_TOGETHER'));

  const to = figure.restPose({ x: 0.2, y: 0.3, z: 0.1, yaw: 0.3 + 24 * DEG });
  const walk = C.planTerrainWalk(figure, {
    ground: () => 0.3,
    feet: rest.feet.map((f) => ({ x: f.pos[0], z: f.pos[2], yaw: f.yaw })),
    places: [1, 0].map((i) => ({ foot: i, x: to.feet[i].pos[0], z: to.feet[i].pos[2], yaw: to.feet[i].yaw })),
    startFrame: 0,
  });
  const r = auditFootSteps(figure, { duration: walk.endFrame / 60 }, { observe: (t, f) => walk.pose(f) });
  assert.ok(!codesOf(r).includes('FEET_TOGETHER'), `planTerrainWalk: ${codesOf(r)}`);
  assert.equal(r.checked.steps, 2);
  const high = Math.max(...r.violations.filter((v) => v.code === 'FOOT_HIGH').map((v) => v.measured));
  assert.ok(Math.abs(high - 0.080) < 0.003, `planTerrainWalk lifts ${(high * 100).toFixed(1)} cm`);
  return `hop found, hips ${(drop(byRoot) * 100).toFixed(1)} cm, planTerrainWalk two steps of ${(high * 100).toFixed(1)} cm`;
});

test('no false alarm at 24, 25 and 30 frames a second, whenever the turn starts', () => {
  const { figure } = makeFigure(1.72);
  const rest = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  let turns = 0;
  for (const fps of [24, 25, 30]) for (const [deg, pace] of [[24, 1.2], [90, 1], [90, 1.15], [90, 1.2], [180, 1.15]]) for (let k = 0; k < 12; k++, turns++) {
    const r = auditFootSteps(figure, planTurnInPlace(figure, rest, deg * DEG, { pace, start: k / 12 / fps }), { fps });
    assert.ok(r.ok, `${deg} deg, pace ${pace}, ${fps} fps, start ${k}/12 of a frame: ${r.violations.map((v) => v.message).join('; ')}`);
  }
  const dur = C.motionDuration('poseStepTurn', { angle: 24 * DEG }).seconds;
  for (const fps of [24, 25, 30]) {
    const r = auditFootSteps(figure, { duration: dur }, { fps, observe: (t) => C.poseStepTurn(figure, { root: rest.root, endYaw: 24 * DEG, steps: 2, u: Math.min(1, t / dur) }) });
    assert.ok(r.violations.some((v) => v.code === 'STEP_HURRIED'), `the hurried turn passes at ${fps} fps`);
  }
  return `${turns} turns pass, the hurried one is still found`;
});

// ── 7. Existing poseStepTurn at 24 degrees via observe ──────────────────────

console.log('\nAgainst existing poseStepTurn at 24 degrees');

test('poseStepTurn at 24 deg reports STEP_HURRIED and HIPS_DROP', () => {
  const { figure } = makeFigure(1.72);
  const rest = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const dur = C.motionDuration('poseStepTurn', { angle: 24 * DEG }).seconds;
  const r = auditFootSteps(figure, { duration: dur }, {
    observe: (t) => C.poseStepTurn(figure, { root: rest.root, endYaw: 24 * DEG, steps: 2, u: Math.min(1, t / dur) }),
  });
  assert.equal(r.ok, false);
  const codes = new Set(r.violations.map((v) => v.code));
  assert.ok(codes.has('STEP_HURRIED'), `expected STEP_HURRIED, got ${[...codes].join(', ')}`);
  assert.ok(codes.has('HIPS_DROP'), `expected HIPS_DROP, got ${[...codes].join(', ')}`);
  return `reported ${[...codes].join(', ')} (${r.checked.frames} frames, ${r.checked.steps} steps)`;
});

// ── 8. All four existing turns are unchanged ────────────────────────────────

console.log('\nExisting four turns stay as they were');

test('all four existing turns match their recorded fingerprints', () => {
  const { figure } = makeFigure(1.72, { name: 'P' });
  const base0 = figure.restPose({ x: 0.2, y: 0, z: 0.1, yaw: 0.3 });
  const base1 = figure.restPose({ x: 0.2, y: 0, z: 0.1, yaw: 0.3 + 24 * DEG });
  const unchanged = (name, fn, n) => {
    const seen = createFingerprint();
    for (let i = 0; i <= n; i++) seen.add(fn(i));
    assertFingerprint(seen.result(), UNCHANGED[name], name);
  };
  unchanged('poseStepTurn', (i) => C.poseStepTurn(figure, { root: base0.root, endYaw: 0.3 + 24 * DEG, steps: 2, u: i / 36 }), 36);
  unchanged('locomotionTurn', (i) => C.poseTransition(figure, base0, base1, i / 36, { profile: 'locomotion_turn' }), 36);
  const twt = C.planTurnWalkTurn(figure, { startPos: [0.2, 0, 0.1], startYaw: 0.3, walkYaw: 0.3 + 24 * DEG, endYaw: 0.3 + 24 * DEG, walkDist: 0, tStart: 0 });
  unchanged('turnWalkTurn', (i) => twt.poseAtTime(i / 60), 40);
  const tw = C.planTerrainWalk(figure, {
    ground: () => 0,
    feet: base0.feet.map((f) => ({ x: f.pos[0], z: f.pos[2], yaw: f.yaw })),
    places: [
      { foot: 1, x: base1.feet[1].pos[0], z: base1.feet[1].pos[2], yaw: base1.feet[1].yaw },
      { foot: 0, x: base1.feet[0].pos[0], z: base1.feet[0].pos[2], yaw: base1.feet[0].yaw },
    ],
    startFrame: 0,
  });
  unchanged('terrainWalk', (i) => tw.pose(i), tw.endFrame);
  return '4/4 fingerprints match';
});

console.log('\nDemo scene');

test('turning_scene 14 s demo passes foot, envelope, dart, arm, and leg-clearance checks', () => {
  const s = createTurningDemo({ width: 640, height: 360, garments: 'panels' });
  assert.equal(s.totalFrames, TURNING_DEMO.seconds * TURNING_DEMO.fps);
  const worst = { shoe: Infinity, leg: Infinity };
  for (const who of ['free', 'tray']) {
    const fig = s.figures[who];
    const r = auditFootSteps(fig, { duration: TURNING_DEMO.seconds }, { observe: (t) => { s.pose(t); } });
    assert.ok(r.ok, `${who} foot audit: ${r.violations.map((v) => v.message).join('\n')}`);
    assert.equal(r.checked.steps, 12, `${who} steps`);
    const env = V.auditMotionEnvelope(fig, (fr) => s.pose(fr / 60), 0, s.totalFrames);
    assert.ok(env.ok, `${who} env: ${env.violations.slice(0, 3).map((v) => v.code).join(', ')}`);
    const darts = V.auditDarts(V.recordTalk({ [who]: fig }, (fr) => s.pose(fr / 60), 0, s.totalFrames));
    assert.ok(darts.ok, `${who} darts: ${darts.violations.map((v) => v.message).join('\n')}`);
    const arm = C.auditArmPosture(fig, (fr) => { s.pose(fr / 60); return fig.pose; }, 0, s.totalFrames, { step: 1 });
    assert.ok(arm.ok, `${who} arm: ${arm.violations.map((v) => v.code).join(', ')}`);
    for (let f = 0; f <= s.totalFrames; f++) {
      s.pose(f / 60);
      const gap = measureLegFootClearance(fig);
      worst.shoe = Math.min(worst.shoe, gap.shoeGap * 1000);
      worst.leg = Math.min(worst.leg, gap.shinGap * 1000, gap.thighGap * 1000);
    }
  }
  assert.ok(worst.shoe > 5 && worst.leg > 0, `shoes ${worst.shoe.toFixed(1)} mm, legs ${worst.leg.toFixed(1)} mm apart`);
  const starts = ['free', 'tray'].map((who) => s.sequences[who].turns.flatMap((t) => t.steps.map((x) => x.at)));
  for (let i = 0; i < 12; i++) assert.ok(Math.abs(starts[0][i] - starts[1][i]) > 0.5, `step ${i}: both figures move in step`);
  return `2 figures x ${s.totalFrames + 1} frames, 12 steps each, shoes >= ${worst.shoe.toFixed(1)} mm, legs >= ${worst.leg.toFixed(1)} mm`;
});

console.log(`\nSummary: ${passed} passed, ${failed} failed (FOOT_STEP_LIMITS keys: ${Object.keys(FOOT_STEP_LIMITS).length})`);
process.exit(failed > 0 ? 1 : 0);
