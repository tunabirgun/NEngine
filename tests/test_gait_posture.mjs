#!/usr/bin/env node
/**
 * NEngine Gait Posture Suite
 *
 * Holds every walking path to an upright human gait (`auditGaitPosture`) across 3 empirical test
 * conditions, each at a slow and a usual speed:
 *   - C1: 1.55 m   - C2: 1.72 m   - C3: 1.89 m
 * Negative controls: a flat-footed crouch at 0.918 of standing height (it satisfies every speed
 * limit), a backward lean, a missing heel rise, a sliding foot and a sunken shoe.
 *
 * Run: node NEngine/tests/test_gait_posture.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { THREE } from '../src/core/three.js';
import { createAtelier } from '../src/core/atelier.js';
import * as M from '../src/characters/index.js';
import * as kin from '../src/kinematics/index.js';
import { auditGaitPosture, expectedExcursion, GAIT_LIMITS } from '../src/validation/gait_posture.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';

const HEIGHTS = [1.55, 1.72, 1.89];
const SPEEDS = [0.9, 1.3];
const FPS = 60;
const PI = Math.PI;

const codes = (rep) => rep.violations.map((v) => `${v.code} ${v.measured == null ? '' : v.measured.toFixed(2)}@${v.frame}`).join(', ');

export async function runGaitPostureTests() {
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (error) {
      failed++;
      console.log(`  [FAIL] ${name}\n         ${error.message}`);
    }
  };
  console.log('Gait posture: upright walking on every path');
  const K = createAtelier();
  const actors = HEIGHTS.map((height) => M.createFigure(K, new THREE.Group(), { name: `Walker${height * 100}`, height, coat: 'shirt', garments: 'panels' }));

  /** Every level walking path of a figure at a cruising speed: `[name, pose(frame), endFrame]`. */
  function pathsOf(f, v) {
    const s = f.dims.scale;
    const speed = v * Math.sqrt(f.dims.height / 1.72);
    const bend = [[0, 0], [0.6 * s, 1.8 * s], [2 * s, 3.2 * s], [4 * s, 3.6 * s]];
    const straight = M.planWalk(f, { waypoints: [[0, 0], [0, 5]], startFrame: 0, pace: speed });
    const curved = M.planWalk(f, { waypoints: bend, startFrame: 0, pace: speed });
    const twt = M.planTurnWalkTurn(f, { startPos: [0, 0, 0], startYaw: 0, walkYaw: 1.2, endYaw: 2.4, walkDist: 4, tStart: 0, walkSpeed: speed });
    const loop = M.planPaceLoop(f, { from: [0, 0], to: [0, 4], startFrame: 0, endFrame: 700, walkSpeed: speed * 0.75 });
    return [
      ['straight', straight.pose, straight.endFrame],
      ['curved', curved.pose, curved.endFrame],
      ['turn-walk-turn', twt.pose, Math.round(twt.timings.t3 * FPS)],
      ['pace loop', loop.pose, 700],
    ];
  }

  const seen = {};
  for (const [i, name] of ['straight', 'curved', 'turn-walk-turn', 'pace loop'].entries()) {
    check(`${name}: upright gait at 1.55 / 1.72 / 1.89 m, slow and usual speed`, () => {
      for (const f of actors) {
        for (const v of SPEEDS) {
          const [, pose, end] = pathsOf(f, v)[i];
          const rep = auditGaitPosture(f, pose, 0, end);
          assert.ok(rep.ok, `${f.dims.height} m at ${v} m/s: ${codes(rep)}`);
          assert.ok(rep.strides.length >= 2);
          for (const [channel, value] of Object.entries(rep.metrics)) (seen[channel] ||= []).push(value);
          const speeds = auditMotionEnvelope(f, pose, 0, end);
          assert.ok(speeds.ok, `${f.dims.height} m at ${v} m/s: ${speeds.violations.map((q) => `${q.code} ${q.measured.toFixed(2)}`).join(', ')}`);
        }
      }
    });
  }

  check('Mean knee curve, heel rise and pelvis stay near the reference gait', () => {
    const mean = (channel) => seen[channel].reduce((a, b) => a + b, 0) / seen[channel].length;
    for (const [channel, target, tolerance] of [
      ['kneeContact', 5, 7], ['kneeLoading', 19, 4], ['kneeTerminal', 5, 5], ['kneeToeOff', 40, 6],
      ['kneeSwing', 60, 4], ['toeOff', 62, 4], ['heelOff', 40, 9], ['pelvisHeight', 0.985, 0.012], ['pelvisExcursion', 1, 0.15],
    ]) {
      assert.ok(Math.abs(mean(channel) - target) <= tolerance, `${channel}: ${mean(channel).toFixed(2)} against ${target}`);
    }
    assert.ok(Math.min(...seen.trunkLean) > 0);
  });

  check('A flat-footed crouch passes the speed limits but fails the posture gate', () => {
    for (const f of actors) {
      for (const v of SPEEDS) {
        const [, walk, end] = pathsOf(f, v)[0];
        const s = f.dims.scale;
        const crouch = (k) => {
          const pose = M.clonePose(walk(k));
          pose.hips = { ...pose.hips, dy: 0.918 * f.dims.hipStand, pitch: 0, roll: 0 };
          for (const hand of pose.hands) hand.pos[1] -= 0.03 * s;
          for (const foot of pose.feet) {
            foot.pitch = 0;
            foot.toeBend = 0;
          }
          return pose;
        };
        const rep = auditGaitPosture(f, crouch, 0, end);
        const found = new Set(rep.violations.map((q) => q.code));
        for (const code of ['GAIT_KNEE_LOADING', 'GAIT_KNEE_TERMINAL', 'GAIT_PELVIS_HEIGHT', 'GAIT_PELVIS_EXCURSION', 'NO_HEEL_RISE']) {
          assert.ok(found.has(code), `${f.dims.height} m at ${v} m/s misses ${code}: ${codes(rep)}`);
        }
        assert.ok(auditMotionEnvelope(f, crouch, 0, end).ok, 'the speed gate alone accepts the crouch');
      }
    }
  });

  check('Backward lean, sliding foot, sunken shoe and empty coverage are reported', () => {
    for (const f of actors) {
      const [, walk, end] = pathsOf(f, 1.3)[0];
      const edit = (change) => (k) => {
        const pose = M.clonePose(walk(k));
        change(pose, k);
        return pose;
      };
      const has = (pose, code) => auditGaitPosture(f, pose, 0, end).violations.some((q) => q.code === code);
      assert.ok(has(edit((p) => {
        p.spine.pitch -= 0.14;
        p.spineDistribution = null;
      }), 'GAIT_TRUNK_LEAN'));
      assert.ok(has(edit((p, k) => {
        for (const foot of p.feet) foot.pos[2] += 0.003 * k;
        p.root.z += 0.003 * k;
      }), 'GAIT_SLIP'));
      assert.ok(has(edit((p) => {
        for (const foot of p.feet) foot.pos[1] -= 0.004;
        p.hips.dy -= 0.004;
      }), 'GAIT_SOLE_DEPTH'));
      assert.equal(auditGaitPosture(f, () => f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }), 0, 60).violations[0].code, 'ZERO_GAIT_COVERAGE');
      assert.throws(() => auditGaitPosture(f, walk, 10, 10), RangeError);
    }
  });

  check('Starts, stops and short strides keep one foot down, reach every foothold and stay smooth', () => {
    for (const f of actors) {
      for (const waypoints of [[[0, 0], [0, 1]], [[0, 0], [0, 2.2]], [[0, 0], [0.6, 0.9], [1.8, 1]], [[0, 0], [1, 0.2], [1, 1.4], [0, 1.6]]]) {
        for (const stride of [null, 0.3, 0.46]) {
          const walk = M.planWalk(f, { waypoints, startFrame: 0, pace: 0.8, stride });
          for (let k = 0; k <= walk.endFrame; k++) {
            const pose = walk.pose(k);
            f.applyPose(pose);
            assert.ok(pose.feet.some((foot) => foot.planted), `no support at ${k}`);
            f.state.feet.forEach((foot, i) => {
              assert.ok(foot.residual < 1e-3, `foot ${i} misses by ${(foot.residual * 1e3).toFixed(2)} mm at ${k}`);
              assert.ok(foot.soleY > -1.5e-3, `foot ${i} sinks ${(foot.soleY * 1e3).toFixed(2)} mm at ${k}`);
            });
          }
          const rest = f.restPose(walk.startPose().root).hips.dy;
          for (const pose of [walk.startPose(), walk.endPose()]) {
            assert.ok(Math.abs(pose.hips.dy - rest) < 1e-6 && pose.feet.every((foot) => foot.pitch === 0), 'walks start and end standing');
          }
        }
      }
    }
  });

  check('A stand-to-walk seam keeps the height of the walk while the first leg reaches out', () => {
    for (const f of actors) {
      const TT = M.MOTION_TYPES;
      const rest = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const walk = M.planWalk(f, { waypoints: [[0, 0], [0, 2.2]], startFrame: 90, endFrame: 270, startYaw: 0, endYaw: 0 });
      const graph = M.createTransitionGraph(f, [
        { type: TT.IDLE_STAND, start: 0, end: 90, pose: (q) => M.poseIdle(f, rest, 'standing_contemplative', q / FPS) },
        { type: TT.WALK, start: 90, end: 270, pose: (q) => walk.pose(q) },
      ], { fps: FPS });
      const rep = auditMotionEnvelope(f, (q) => graph.pose(q), 0, 270, { tier: 'everyday' });
      assert.ok(rep.ok, `${f.dims.height} m: ${codes(rep)}`);
      for (let q = 100; q <= 130; q++) {
        const drop = walk.pose(q).hips.dy - graph.pose(q).hips.dy;
        assert.ok(drop < 0.007 * f.dims.scale, `${f.dims.height} m: the seam lowers the pelvis by ${(drop * 1e3).toFixed(1)} mm at frame ${q}`);
      }
    }
  });

  check('Arms swing against the legs; the pelvis turns with the lead leg and sways over the support leg', () => {
    for (const f of actors) {
      const [, walk, end] = pathsOf(f, 1.3)[0];
      for (let k = Math.round(end * 0.3); k < end * 0.7; k++) {
        for (const i of [0, 1]) {
          if (!(walk(k).feet[i].rocker === 1 && walk(k - 1).feet[i].rocker === 0)) continue;
          const p = walk(k);
          const other = 1 - i;
          assert.ok(p.hands[other].pos[2] - p.hands[i].pos[2] > 0.12 * f.dims.scale, 'the opposite hand leads at contact');
          assert.ok((i ? -1 : 1) * p.hips.yaw > 0.04, 'the hip of the lead leg is forward');
          const mid = walk(k + 0.15 * 2 * FPS * 0.5);
          assert.ok((i ? 1 : -1) * mid.hips.dx > 0, 'the pelvis moves over the support foot');
          assert.ok((i ? 1 : -1) * mid.hips.roll > 0, 'the pelvis drops on the swing side');
        }
      }
    }
  });

  check('Stairs: the support knee extends, the pelvis climbs steadily and both feet hold their treads', () => {
    for (const [i, f] of actors.entries()) {
      for (const ascending of [true, false]) {
        const [rise, run, steps] = [[0.15, 0.32, 3], [0.17, 0.3, 4], [0.19, 0.29, 5]][i];
        const climb = M.planStairClimb(f, { base: [0, 0, 0], yaw: 0.4, rise, run, steps, startFrame: 0, ascending });
        const legs = [[], []];
        const straightest = [];
        for (let k = 0; k <= climb.endFrame; k++) {
          const pose = climb.pose(k);
          f.applyPose(pose);
          f.root.updateWorldMatrix(true, true);
          assert.ok(pose.feet.some((foot) => foot.planted));
          for (const j of [0, 1]) {
            assert.ok(f.state.feet[j].residual < 1e-3, `foot ${j} misses by ${(f.state.feet[j].residual * 1e3).toFixed(2)} mm at ${k}`);
            const [a, b, c] = ['start', 'joint', 'end'].map((part) => f.legs[j][part].getWorldPosition(new THREE.Vector3()));
            const knee = (b.clone().sub(a).angleTo(c.sub(b)) * 180) / PI;
            if (pose.feet[j].planted) legs[j].push(knee);
            else if (legs[j].length) straightest.push(Math.min(...legs[j].splice(0)));
          }
        }
        // The first two entries are the standing feet.
        assert.ok(straightest.length > 3 && straightest.slice(2).every((knee) => knee < 24), `${f.dims.height} m: ${straightest.map((q) => q.toFixed(0)).join(' ')}`);
        const rep = auditMotionEnvelope(f, climb.pose, 0, climb.endFrame, { tier: 'calm' });
        assert.ok(rep.ok, rep.violations.map((q) => `${q.code} ${q.measured.toFixed(2)}`).join(', '));
      }
    }
  });

  check('Stairs of every size climb steadily for figures from 1.50 to 1.92 m', () => {
    for (let height = 1.5; height < 1.93; height += 0.02) {
      const f = M.createFigure(K, new THREE.Group(), { name: 'Climber', height, coat: 'shirt', garments: 'panels' });
      for (const [rise, run, steps] of [[0.15, 0.32, 2], [0.17, 0.3, 3], [0.18, 0.28, 3], [0.19, 0.29, 4], [0.17, 0.29, 5]]) {
        for (const ascending of [true, false]) {
          const end = 50 * steps + 40;
          const climb = M.planStairClimb(f, { base: [0, 0, 0], yaw: 0, rise, run, steps, startFrame: 0, endFrame: end, ascending });
          let last = null;
          for (let q = 0; q <= end; q++) {
            const p = climb.pose(q);
            const y = p.root.y + p.hips.dy;
            const speed = last == null ? 0 : Math.abs(y - last) * FPS;
            assert.ok(speed < 1.2, `${height.toFixed(2)} m, ${steps} steps of ${rise} x ${run} m: pelvis at ${speed.toFixed(2)} m/s on frame ${q}`);
            last = y;
          }
        }
      }
    }
  });

  check('The gait is seek-pure and its reference tables are frozen', () => {
    assert.ok(Object.isFrozen(GAIT_LIMITS) && Object.isFrozen(kin.GAIT_TARGETS));
    assert.ok(expectedExcursion(1.6) > expectedExcursion(0.7));
    for (const f of actors) {
      for (const [, pose, end] of pathsOf(f, 1.3)) {
        const frames = Array.from({ length: 11 }, (_, q) => (q * end) / 10);
        const snap = (k) => JSON.stringify([pose(k).hips, pose(k).feet, pose(k).hands.map((h) => h.pos)]);
        const forward = frames.map(snap);
        for (const q of [10, 3, 7, 0, 5, 9, 1, 8, 2, 6, 4]) assert.equal(snap(frames[q]), forward[q]);
      }
    }
  });

  if (failed > 0) {
    console.log(`\nGAIT POSTURE TEST SUITE FAILED (${failed} / ${passed + failed} tests failed)`);
    process.exit(1);
  }
  console.log(`\nGAIT POSTURE TEST SUITE PASSED (${passed}/${passed} tests passed)`);
  return { ok: true, passed, failed };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runGaitPostureTests();
}
