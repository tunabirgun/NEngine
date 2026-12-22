#!/usr/bin/env node
/**
 * NEngine Articulated Hand Verification Suite
 *
 * Conditions: figure heights 1.55 / 1.72 / 1.89 m, right and left hands, and several poses
 * and object sizes per check. Every audit also has to reject a synthetic fault.
 *
 * Run: node tests/test_hands.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { THREE as T } from '../src/core/three.js';
import { createAtelier } from '../src/core/atelier.js';
import { createDigest, shuffled } from '../src/core/math.js';
import * as C from '../src/characters/index.js';
import * as L from '../src/library/index.js';
import {
  HAND_SKELETON,
  createHandFrame,
  createHandJoints,
  readHandShape,
  solveHandFrame,
} from '../src/characters/hand_model.js';
import { FIG_CAP_STRIDE, snapshotCollisionState } from '../src/validation/collision_gates.js';
import { auditManifolds, auditTransforms } from '../src/validation/physics_audit.js';
import {
  HAND_CONTACT_TOLERANCE,
  auditHandObjectContact,
  auditHandRange,
  auditHandRates,
  auditHandSelfOverlap,
} from '../src/validation/hand_audit.js';

const DEG = Math.PI / 180;
const HEIGHTS = [1.55, 1.72, 1.89];
const SIDES = [0, 1]; // right, left
const REQUIRED_POSES = [
  'relaxed', 'flat_rest', 'fist', 'splay', 'point', 'pinch', 'tripod', 'key_pinch', 'power_10', 'power_16', 'power_25',
  'power_36', 'hook', 'cup_handle', 'book_hold', 'phone_hold', 'cigar_hold', 'pipe_hold', 'cane_crook', 'cane_derby',
  'key_home', 'mouse_grip', 'count_one', 'count_two', 'count_three', 'count_four', 'count_five',
];
// Mitt surfaces over all presets, recorded before articulated hands existed.
const MITT_DIGEST = '98cb6319692b1c0d';

const same = (a, b) => a.length === b.length && Array.from(a).every((v, i) => Math.abs(v - b[i]) < 1e-12);
const jointsOf = (shape) => readHandShape(C.resolveHandShape(shape), createHandJoints(), [0, 0, 0]);

function stageWith(height, opts = {}) {
  const K = createAtelier('night_study');
  const stage = new T.Group();
  const figure = C.createFigure(K, stage, { name: 'HandFig', height, ...opts });
  return { K, stage, figure };
}

// Hand positions within easy reach in front of the chest, scaled with the figure.
function heldPose(figure, shape, { reach = 0.42, lift = 1.12, open = 0.2 } = {}) {
  const pose = figure.restPose({ x: 0, z: 0, yaw: 0 }), s = figure.scale;
  pose.hands.forEach((h, i) => {
    h.pos = [(i === 0 ? -open : open) * s, lift * s, reach * s];
    h.shape = shape;
  });
  return pose;
}

export async function runHandTests() {
  let passed = 0, failed = 0;
  console.log('=== NEngine Articulated Hand Suite ===');
  const test = (name, fn) => {
    try {
      const note = fn();
      passed++;
      console.log(`  ok  ${name}${note ? ` (${note})` : ''}`);
    } catch (e) {
      failed++;
      console.log(`  FAIL ${name}\n       ${e && e.message ? e.message : e}`);
    }
  };

  // ── Mitt default ──────────────────────────────────────────────────────────
  test('default figures keep the mitt, bit for bit', () => {
    const digest = createDigest();
    for (const height of HEIGHTS) {
      const plain = stageWith(height).figure, named = stageWith(height, { hands: 'mitt' }).figure;
      for (const key of Object.keys(C.HAND_PRESETS)) {
        for (const i of SIDES) {
          const a = plain.arms[i].rig, b = named.arms[i].rig;
          a.setShape(key); b.setShape(key);
          const meshes = [];
          a.root.traverse((o) => { if (o.isMesh) meshes.push(o); });
          assert.equal(meshes.length, 2, 'mitt hand must stay two meshes');
          let m = 0;
          b.root.traverse((o) => {
            if (!o.isMesh) return;
            assert.deepEqual(o.geometry.attributes.position.array, meshes[m++].geometry.attributes.position.array);
            for (const v of o.geometry.attributes.position.array) digest.mix(v);
          });
        }
      }
    }
    assert.equal(digest.hex(), MITT_DIGEST);
    assert.throws(() => stageWith(1.72, { hands: 'claw' }), RangeError);
  });

  // ── Surface ───────────────────────────────────────────────────────────────
  test('one closed outward surface per hand in every pose and at joint extremes', () => {
    const stats = C.handMeshStats();
    assert.equal(stats.meshes, 1);
    assert.equal(stats.triangles, 2 * stats.vertices - 4, 'surface must have the topology of a sphere');
    let checked = 0;
    const extremes = [0, 45, 90, 110].map((a) => C.createHandPose({
      thumb: [a * 0.4, a * 0.35, a * 0.5, a * 0.7], index: [a * 0.85, a, null, 8], middle: [a * 0.85, a], ring: [a * 0.85, a], little: [a * 0.85, a, null, 10], arch: a * 0.3,
    }));
    const hyper = C.createHandPose({ thumb: [-35, -18, -22, -30], index: [-30, -5, -8, 20], middle: [-30, -5, -8], ring: [-30, -5, -8, 20], little: [-30, -5, -8, 28] });
    for (const height of HEIGHTS) {
      const { stage, figure } = stageWith(height, { hands: 'articulated' });
      for (const shape of [...C.HAND_POSE_NAMES, ...extremes, hyper]) {
        figure.applyPose(heldPose(figure, shape));
        stage.updateMatrixWorld(true);
        for (const i of SIDES) {
          const rig = figure.arms[i].rig, rep = auditManifolds(rig.root);
          assert.ok(rep.ok && rep.checked === 1, `${typeof shape === 'string' ? shape : 'extreme'} side ${i}: ${JSON.stringify(rep.open.concat(rep.inverted)).slice(0, 160)}`);
          checked++;
        }
      }
      assert.ok(auditTransforms(figure.root).ok);
      assert.ok(auditManifolds(figure.root).ok);
    }
    // Negative control: a missing triangle must be reported.
    const { figure } = stageWith(1.72, { hands: 'articulated' });
    const geo = figure.arms[0].rig.mitt.geometry;
    geo.setIndex(new T.BufferAttribute(geo.index.array.slice(3), 1));
    assert.equal(auditManifolds(figure.arms[0].rig.root).ok, false);
    return `${checked} surfaces, ${stats.triangles} triangles`;
  });

  test('joints stay seamless: bending neither collapses nor swells the hand', () => {
    const { figure } = stageWith(1.768, { hands: 'articulated' });
    const rig = figure.arms[0].rig, pos = rig.mitt.geometry.attributes.position.array, idx = rig.mitt.geometry.index.array;
    const volume = () => {
      let v = 0;
      for (let i = 0; i < idx.length; i += 3) {
        const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
        v += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) + pos[a + 1] * (pos[b + 2] * pos[c] - pos[b] * pos[c + 2]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
      }
      return v / 6;
    };
    rig.setShape('splay');
    const rest = volume();
    let low = 1, high = 1;
    for (let a = 0; a <= 100; a += 5) {
      rig.setShape(C.createHandPose({ thumb: [a * 0.3, 20, a * 0.4, a * 0.6], index: [a * 0.8, a], middle: [a * 0.8, a], ring: [a * 0.8, a], little: [a * 0.8, a], arch: a * 0.15 }));
      const r = volume() / rest;
      low = Math.min(low, r); high = Math.max(high, r);
    }
    assert.ok(low > 0.84 && high < 1.1, `volume ratio ${low.toFixed(3)} to ${high.toFixed(3)}`);
    return `volume ${low.toFixed(3)} to ${high.toFixed(3)} of rest`;
  });

  test('hands scale with height and mirror exactly', () => {
    const spans = HEIGHTS.map((height) => {
      const { stage, figure } = stageWith(height, { hands: 'articulated' });
      const right = figure.arms[0].rig, left = figure.arms[1].rig;
      for (const pose of ['fist', 'tripod', 'splay']) {
        right.setShape(pose); left.setShape(pose);
        const a = right.mitt.geometry.attributes.position.array, b = left.mitt.geometry.attributes.position.array;
        for (let i = 0; i < a.length; i += 3) assert.ok(a[i] === -b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2]);
      }
      stage.updateMatrixWorld(true);
      const tip = right.padPoint(2, new T.Vector3());
      return right.root.localToWorld(tip).distanceTo(right.root.getWorldPosition(new T.Vector3())) / height;
    });
    assert.ok(Math.max(...spans) - Math.min(...spans) < 1e-9);
    return `wrist to middle pad ${(spans[0] * 100).toFixed(1)}% of height`;
  });

  // ── Joint model ───────────────────────────────────────────────────────────
  test('joint model: limits, coupling, enslaving and constant bone lengths', () => {
    assert.equal(C.HAND_JOINTS.length, C.HAND_JOINT_COUNT);
    assert.ok(Object.isFrozen(C.HAND_JOINT_LIMITS) && Object.isFrozen(C.HAND_RATE_LIMITS) && Object.isFrozen(C.HAND_POSES));
    const wild = C.createHandPose({ thumb: [200, 200, 200, 200], index: [200, 200, 200, 90], middle: [-200, -200, -200, -90], ring: [90, 0, 0, 30], little: [0, 0, 0, 90], arch: 300 });
    assert.ok(auditHandRange(wild).ok, 'clamped poses must lie inside the range');
    const j = C.fingerJoint(0), coupled = C.createHandPose({ index: [20, 60] });
    assert.ok(Math.abs(coupled.joints[j + 3] - 60 * DEG * C.HAND_DIP_COUPLING) < 1e-12);
    assert.ok(Math.abs(C.createHandPose({ index: [20, 60, 5] }).joints[j + 3] - 5 * DEG) < 1e-12, 'explicit DIP must override');
    // Ring drags its neighbours most; index and little are the most independent.
    const drag = C.HAND_ENSLAVING.map((row) => row.reduce((a, b) => a + b, 0) - 1);
    assert.ok(drag[2] > drag[0] && drag[1] > drag[0] && drag[2] > drag[3]);
    const q = C.addFingerMotion(createHandJoints(), 2, 0.5, 0.3, 0.1);
    assert.ok(q[C.fingerJoint(2)] === 0.5 && q[C.fingerJoint(3)] > q[C.fingerJoint(0)] && q[C.fingerJoint(0)] > 0);
    for (const name of C.HAND_POSE_NAMES) {
      const P = solveHandFrame(C.HAND_POSES[name].joints).points;
      for (let d = 0; d < 5; d++) {
        const len = (d === 0 ? HAND_SKELETON.thumb : HAND_SKELETON.fingers[d - 1]).lengths;
        for (let k = 0; k < 3; k++) {
          const a = d * 12 + k * 3;
          assert.ok(Math.abs(Math.hypot(P[a + 3] - P[a], P[a + 4] - P[a + 1], P[a + 5] - P[a + 2]) - len[k]) < 1e-12);
        }
      }
    }
  });

  // ── Pose library ──────────────────────────────────────────────────────────
  test('pose library is complete, frozen, inside the range and free of overlap', () => {
    for (const name of REQUIRED_POSES) assert.ok(C.HAND_POSES[name], `missing pose ${name}`);
    let closest = Infinity;
    for (const name of C.HAND_POSE_NAMES) {
      const pose = C.HAND_POSES[name], range = auditHandRange(pose), self = auditHandSelfOverlap(pose);
      assert.ok(Object.isFrozen(pose) && Object.isFrozen(pose.joints) && Object.isFrozen(pose.contact));
      assert.ok(range.ok, `${name}: ${JSON.stringify(range.violations)}`);
      assert.ok(self.ok, `${name}: ${JSON.stringify(self.violations)}`);
      closest = Math.min(closest, self.gap);
    }
    // Negative controls: a joint past its limit, crossed fingers, and a thumb through the fist.
    const over = createHandJoints(); over[C.fingerJoint(1, 2)] = 140 * DEG;
    assert.equal(auditHandRange(over).violations[0].joint, 'middle.pip');
    const wide = createHandJoints(); wide[C.fingerJoint(0)] = 90 * DEG; wide[C.fingerJoint(0, 1)] = 18 * DEG;
    assert.equal(auditHandRange(wide).violations[0].joint, 'index.abd', 'abduction must narrow with flexion');
    const crossed = createHandJoints(); crossed[C.fingerJoint(0, 1)] = -18 * DEG; crossed[C.fingerJoint(1, 1)] = 18 * DEG;
    assert.deepEqual(auditHandSelfOverlap(crossed).violations[0].between, ['index', 'middle']);
    const thumbIn = Array.from(C.HAND_POSES.fist.joints); thumbIn[0] = 54 * DEG; thumbIn[1] = 4 * DEG;
    assert.equal(auditHandSelfOverlap(thumbIn).ok, false, 'thumb pushed through the fingers must be reported');
    return `${C.HAND_POSE_NAMES.length} poses, closest gap ${(closest * 1000).toFixed(2)} mm`;
  });

  // ── Legacy mapping ────────────────────────────────────────────────────────
  test('mitt presets map onto their articulated counterparts', () => {
    const pairs = {
      relaxed: 'relaxed', rest_flat: 'flat_rest', writing_pinch: 'tripod', type_hover: 'key_home', handle_grip: 'power_10',
      cup_cradle: 'power_36', book_hold: 'book_hold', open_gesture: 'palm_open', lever_pull: 'power_16',
    };
    assert.deepEqual(Object.keys(pairs).sort(), Object.keys(C.HAND_PRESETS).sort());
    for (const [key, name] of Object.entries(pairs)) assert.deepEqual(Array.from(jointsOf(C.HAND_PRESETS[key])), Array.from(C.HAND_POSES[name].joints), key);
    assert.deepEqual(Array.from(jointsOf(C.GESTURE_HAND_SHAPES.fist)), Array.from(C.HAND_POSES.fist.joints));
    assert.deepEqual(Array.from(jointsOf(C.GESTURE_HAND_SHAPES.point)), Array.from(C.HAND_POSES.point.joints));
    for (const [key, shape] of Object.entries({ ...C.HAND_PRESETS, ...C.GESTURE_HAND_SHAPES })) {
      assert.ok(auditHandRange(shape).ok && auditHandSelfOverlap(shape).ok, key);
    }
    // Arbitrary mitt parameters in between must stay inside the range as well.
    for (let i = 0; i < 240; i++) {
      const u = (k) => (((i + 1) * k) % 1);
      const shape = { curl: 1.52 * u(0.618), cup: 0.55 * u(0.414), thumbAbduct: 0.6 * u(0.732), thumbOppose: 1.15 * u(0.236), wristPitch: 0, wristYaw: 0, grasp: [0, -0.014 - 0.016 * u(0.854), 0.055 + 0.04 * u(0.541)] };
      assert.ok(auditHandRange(shape).ok);
    }
  });

  test('contact point lands on the target for every preset, height and side', () => {
    let worst = 0;
    const p = new T.Vector3();
    for (const height of HEIGHTS) {
      const { stage, figure } = stageWith(height, { hands: 'articulated' });
      for (const key of [...Object.keys(C.HAND_PRESETS), ...C.HAND_POSE_NAMES]) {
        const pose = heldPose(figure, key);
        figure.applyPose(pose);
        stage.updateMatrixWorld(true);
        for (const i of SIDES) {
          const rig = figure.arms[i].rig;
          p.set(rig.contact[0], rig.contact[1], rig.contact[2]);
          rig.root.localToWorld(p);
          worst = Math.max(worst, Math.hypot(p.x - pose.hands[i].pos[0], p.y - pose.hands[i].pos[1], p.z - pose.hands[i].pos[2]));
        }
      }
    }
    assert.ok(worst < 1e-6, `worst contact error ${(worst * 1000).toFixed(4)} mm`);
    return `worst ${(worst * 1e6).toFixed(3)} um`;
  });

  test('existing controllers run unchanged on articulated figures', () => {
    const stats = [];
    HEIGHTS.forEach((height, c) => {
      const K = createAtelier('night_study'), stage = new T.Group();
      const desk = L.createExecutiveDesk(K, stage, { name: 'Desk', x: 0, z: 0, yaw: Math.PI });
      const chair = L.createStudyChair(K, stage, { name: 'Chair', x: 0, z: -0.62 });
      L.pairChairToDesk(chair, desk);
      const folio = L.placePropSafely(L.createManuscriptFolio(K, null, { name: 'Folio' }), desk, { u: 0.5, v: 0.68 });
      const pen = L.createFountainPen(K, stage, { name: 'Pen', held: true });
      const figure = C.createFigure(K, stage, { name: 'Writer', height, hands: 'articulated' });
      const twin = C.createFigure(createAtelier('night_study'), new T.Group(), { name: 'Writer', height });
      stage.updateMatrixWorld(true);
      const seat = C.seatSpecOf(figure, chair), deskTopY = desk.userData.info.topY, p = new T.Vector3();
      let gap = 0, slip = 0;
      const check = (pose, hands) => {
        figure.applyPose(pose);
        stage.updateMatrixWorld(true);
        for (const i of hands) {
          const rig = figure.arms[i].rig, h = pose.hands[i];
          rig.root.localToWorld(p.set(...rig.contact));
          gap = Math.max(gap, Math.hypot(p.x - h.pos[0], p.y - h.pos[1], p.z - h.pos[2]));
          assert.ok(auditHandRange(rig.joints).ok);
        }
      };
      for (let k = 0; k <= 12; k++) {
        for (const hand of SIDES) {
          check(C.poseDeskWrite(figure, { seat, folio, pen, deskTopY, inkU: 0.1 + k * 0.07, hand, t: k * 0.1 }), [hand]);
          const rig = figure.arms[hand].rig;
          rig.root.localToWorld(p.set(...rig.contact));
          slip = Math.max(slip, p.distanceTo(pen.userData.anchors.grip.getWorldPosition(new T.Vector3())));
        }
      }
      const base = figure.restPose({ x: 0.9, z: 0.8, yaw: 0.4 + c });
      const before = JSON.stringify(base);
      for (let k = 1; k < 10; k++) {
        for (const kind of C.EMOTIONAL_GESTURES) {
          const a = C.poseEmotionalGesture(figure, base, kind, k / 10), b = C.poseEmotionalGesture(twin, base, kind, k / 10);
          assert.deepEqual(a.hands.map((h) => h.pos), b.hands.map((h) => h.pos), 'hand style must not change a controller');
          check(a, SIDES);
        }
        check(C.poseReachAndGrasp(figure, base, { hand: k % 2, target: [1.0, 1.05 * figure.scale, 1.1], u: k / 10 }), []);
      }
      assert.equal(JSON.stringify(base), before);
      assert.ok(slip <= 0.0015, `pen grip slip ${(slip * 1000).toFixed(2)} mm`);
      stats.push(`${height}: slip ${(slip * 1000).toFixed(3)} mm, reach ${(gap * 1000).toFixed(1)} mm`);
    });
    return stats.join('; ');
  });

  // ── Blending, cloning, transitions ────────────────────────────────────────
  test('blending and cloning carry finger data with exact parity', () => {
    for (const height of HEIGHTS) {
      const { figure } = stageWith(height, { hands: 'articulated' });
      const a = figure.restPose({ x: 0, z: 0, yaw: 0 }), b = figure.restPose({ x: 0.4, z: 0, yaw: 0.3 }), out = C.createPoseBuffer();
      const cases = [['fist', 'splay'], ['relaxed', 'tripod'], [C.HAND_PRESETS.cup_cradle, C.HAND_POSES.phone_hold], ['power_16', C.HAND_PRESETS.rest_flat]];
      for (const [sa, sb] of cases) {
        a.hands[0].shape = sa; a.hands[1].shape = sb; b.hands[0].shape = sb; b.hands[1].shape = sa;
        C.clonePoseInto(out, a);
        for (const w of [0, 0.13, 0.5, 0.87, 1]) {
          const ref = C.blendPose(a, b, w), got = C.blendPoseInto(out, a, b, w);
          for (const i of SIDES) {
            assert.deepEqual(Array.from(jointsOf(got.hands[i].shape)), Array.from(jointsOf(ref.hands[i].shape)));
            const ca = [0, 0, 0], cb = [0, 0, 0];
            readHandShape(C.resolveHandShape(got.hands[i].shape), createHandJoints(), ca);
            readHandShape(C.resolveHandShape(ref.hands[i].shape), createHandJoints(), cb);
            assert.deepEqual(ca, cb);
          }
        }
      }
      // Clones own their finger data, even when the source is a live sampling buffer.
      const live = C.createHandShapeBuffer(), move = C.planHandTransition('splay', 'fist');
      a.hands[0].shape = move.sample(0, live);
      for (const copy of [C.clonePose(a), C.clonePoseFull(a), C.clonePoseInto(C.createPoseBuffer(), a)]) {
        const was = copy.hands[0].shape.joints[6];
        move.sample(move.duration, live);
        assert.equal(copy.hands[0].shape.joints[6], was);
        move.sample(0, live);
      }
    }
  });

  test('transition graph and inertialisation move fingers smoothly', () => {
    for (const height of HEIGHTS) {
      const { figure } = stageWith(height, { hands: 'articulated' });
      const a = heldPose(figure, 'power_25'), b = heldPose(figure, 'point', { reach: 0.36, lift: 1.2 });
      const J = C.fingerJoint(1, 2), from = a.hands[0].shape, end = [jointsOf(from)[J], jointsOf('point')[J]];
      for (const run of [
        (u) => C.poseTransition(figure, a, b, u),
        (u) => C.blendPoseSmart(a, b, u, {}),
        (u) => C.evalInertialTransition(() => a, () => b, u, 0, { halfLife: 0.12, duration: 1 }),
      ]) {
        let prev = null, step = 0;
        for (let k = 0; k <= 60; k++) {
          const q = jointsOf(run(k / 60).hands[0].shape);
          assert.ok(q.every(Number.isFinite) && auditHandRange(q).ok);
          if (prev) step = Math.max(step, Math.abs(q[J] - prev[J]));
          prev = Float64Array.from(q);
        }
        assert.ok(Math.abs(prev[J] - end[1]) < 1e-3, `transition must arrive at the target hand (${prev[J]} vs ${end[1]})`);
        assert.ok(step < 0.2 * Math.abs(end[1] - end[0]), `finger jump of ${(step / DEG).toFixed(1)} deg in one frame`);
      }
    }
  });

  // ── Grasp fitting ─────────────────────────────────────────────────────────
  const meshDepth = (figure, side, fit) => {
    // Deepest skin vertex inside the object, measured on the real surface.
    const rig = figure.arms[side].rig, v = rig.mitt.geometry.attributes.position.array, sx = side === 0 ? 1 : -1;
    let deep = 0;
    for (let i = 0; i < v.length; i += 3) deep = Math.min(deep, C.graspDistance(fit.object, sx * v[i], v[i + 1], v[i + 2]));
    return -deep;
  };
  test('power grasps wrap cylinders without penetration', () => {
    let deep = 0, n = 0;
    for (const height of HEIGHTS) {
      const { figure } = stageWith(height, { hands: 'articulated' });
      for (const radius of [0.010, 0.016, 0.025, 0.036, 0.045]) {
        const fit = C.fitCylinderGrasp({ radius, scale: figure.scale });
        const audit = auditHandObjectContact(fit.shape, fit.object, { touching: [1, 2, 3, 4] });
        assert.ok(audit.ok, `r=${radius}: ${JSON.stringify(audit.violations)}`);
        assert.ok(auditHandSelfOverlap(fit.shape).ok && auditHandRange(fit.shape).ok);
        assert.ok(Math.abs(fit.object.radius * figure.scale - radius) < 1e-12);
        for (const side of SIDES) { figure.arms[side].rig.setShape(fit.shape); deep = Math.max(deep, meshDepth(figure, side, fit)); n++; }
        // Negative control: the same hand on a thicker bar must be reported.
        const thick = C.graspCylinder({ ...fit.object, radius: fit.object.radius + 0.004 });
        assert.equal(auditHandObjectContact(fit.shape, thick).ok, false);
        assert.ok(meshDepth(figure, 1, { object: thick }) > 0.0025, 'the skin itself must cut into a thicker bar');
      }
    }
    assert.ok(deep < 0.0025, `skin reaches ${(deep * 1000).toFixed(2)} mm into the bar`);
    const twice = [0, 1].map(() => Array.from(C.fitCylinderGrasp({ radius: 0.021 }).shape.joints));
    assert.deepEqual(twice[0], twice[1]);
    assert.throws(() => C.fitCylinderGrasp({ radius: -1 }), RangeError);
    return `${n} grasps, deepest skin vertex ${(deep * 1000).toFixed(2)} mm`;
  });

  test('spheres, slabs, pens and cigars are held without penetration', () => {
    let deep = 0, n = 0;
    for (const height of HEIGHTS) {
      const { figure } = stageWith(height, { hands: 'articulated' }), scale = figure.scale;
      const fits = [
        ...[0.022, 0.030, 0.038].map((radius) => [C.fitSphereGrasp({ radius, scale }), [0, 1, 2, 3]]),
        ...[0.002, 0.012, 0.030].flatMap((thickness) => [[C.fitPinchGrasp({ thickness, scale }), [0, 1]], [C.fitPinchGrasp({ thickness, scale, style: 'chuck' }), [0, 1]]]),
        ...[0.002, 0.008, 0.020].map((thickness) => [C.fitPinchGrasp({ thickness, scale, style: 'lateral' }), [0, 1]]),
        ...[0.012, 0.020, 0.032].map((thickness) => [C.fitPinchGrasp({ thickness, scale, style: 'book', size: [0.14, 0.2], offset: 0.045 }), [0, 1]]),
        ...[0.0035, 0.0045, 0.006].map((radius) => [C.fitTripodGrasp({ radius, scale }), [0, 1, 2]]),
        ...[0.006, 0.0085, 0.011].map((radius) => [C.fitScissorGrasp({ radius, scale }), [1, 2]]),
      ];
      for (const [fit, touching] of fits) {
        const audit = auditHandObjectContact(fit.shape, fit.object, { touching, reach: 0.003 });
        assert.ok(audit.ok, `${fit.object.kind} ${JSON.stringify(fit.object.radius || fit.object.size)}: ${JSON.stringify(audit.violations)}`);
        const self = auditHandSelfOverlap(fit.shape);
        assert.ok(self.ok && auditHandRange(fit.shape).ok, JSON.stringify(self.violations));
        for (const side of SIDES) { figure.arms[side].rig.setShape(fit.shape); deep = Math.max(deep, meshDepth(figure, side, fit)); n++; }
      }
    }
    assert.ok(deep < 0.0035, `skin reaches ${(deep * 1000).toFixed(2)} mm into the object`);
    // Negative controls: an empty fist does not touch a distant ball, and a fist cuts a held slab.
    const far = C.graspSphere({ center: [0, -0.3, 0.1], radius: 0.03 });
    assert.equal(auditHandObjectContact(C.HAND_POSES.fist, far, { touching: [1] }).violations[0].kind, 'missing contact');
    assert.equal(auditHandObjectContact(C.HAND_POSES.fist, C.graspSlab({ center: [0, -0.02, 0.06], size: [0.1, 0.1, 0.01] })).violations[0].kind, 'penetration');
    assert.throws(() => C.fitPinchGrasp({ thickness: 0.3 }), RangeError);
    return `${n} grasps, deepest skin vertex ${(deep * 1000).toFixed(2)} mm`;
  });

  test('library grips fit their stated sizes', () => {
    for (const [name, radius, touching] of [['power_10', 0.010, [1, 2, 3, 4]], ['power_16', 0.016, [1, 2, 3, 4]], ['power_25', 0.025, [1, 2, 3, 4]], ['power_36', 0.036, [1, 2, 3, 4]]]) {
      const fit = C.fitCylinderGrasp({ radius }), pose = C.HAND_POSES[name];
      pose.contact.forEach((v, i) => assert.ok(Math.abs(v - fit.object.center[i]) < 2e-4, `${name} contact`));
      const audit = auditHandObjectContact(pose, fit.object, { touching });
      assert.ok(audit.ok, `${name}: ${JSON.stringify(audit.violations)}`);
    }
  });

  // ── Motion ────────────────────────────────────────────────────────────────
  test('reaches pre-shape: aperture peaks at 60 to 70% and closes on the object', () => {
    const peaks = [];
    for (const grasp of ['power_10', 'power_36', 'pinch', 'tripod', 'phone_hold', C.fitCylinderGrasp({ radius: 0.03 }).shape]) {
      for (const tier of ['everyday', 'gesture', 'peak']) {
        const reach = C.createReachGrasp({ grasp, tier }), out = C.createHandShapeBuffer();
        let best = 0, at = 0;
        for (let i = 0; i <= 400; i++) {
          const a = C.gripAperture(reach.sample((reach.duration * i) / 400, out));
          if (a > best) { best = a; at = i / 400; }
        }
        const end = reach.sample(reach.duration, out), closed = C.resolveHandShape(grasp);
        assert.ok(at >= 0.6 && at <= 0.7, `aperture peaks at ${at}`);
        assert.ok(best > C.gripAperture(closed) + 0.005);
        assert.ok(same(end.joints, closed.joints));
        const rates = auditHandRates((t) => reach.sample(t, out), { duration: reach.duration, tier });
        assert.ok(rates.ok, JSON.stringify(rates.violations));
        // Negative control: the same reach played in 70% of the time breaks the limit.
        assert.equal(auditHandRates((t) => reach.sample(t / 0.7, out), { duration: reach.duration * 0.7, tier }).ok, false);
        peaks.push(at);
      }
    }
    return `peak at ${Math.min(...peaks)} to ${Math.max(...peaks)}`;
  });

  test('transitions between library poses respect the joint rates', () => {
    const names = C.HAND_POSE_NAMES, out = C.createHandShapeBuffer();
    let n = 0;
    for (const tier of ['everyday', 'gesture', 'peak']) {
      for (let i = 0; i < names.length; i++) {
        const move = C.planHandTransition(names[i], names[(i * 7 + 3) % names.length], { tier });
        const rates = auditHandRates((t) => move.sample(t, out), { duration: move.duration, tier });
        assert.ok(rates.ok, `${names[i]}: ${JSON.stringify(rates.violations)}`);
        n++;
      }
    }
    const short = C.planHandTransition('splay', 'fist', { duration: 0.01 });
    assert.equal(short.duration, short.minimum, 'too short a duration must be raised');
    assert.equal(C.planHandTransition('splay', 'fist', { duration: 9 }).duration, 9);
    assert.throws(() => C.planHandTransition('splay', 'fist', { tier: 'instant' }), RangeError);
    return `${n} transitions`;
  });

  test('single-digit press reaches its travel and moves the others less', () => {
    const f0 = createHandFrame(), f1 = createHandFrame(), out = C.createHandShapeBuffer();
    for (const [shape, digits] of [['key_home', [1, 2, 3, 4]], ['mouse_grip', [1, 2]], ['phone_hold', [0]]]) {
      for (const digit of digits) {
        for (const travel of [0.002, 0.004, 0.007]) {
          const key = C.createFingerPress(shape, digit, { travel });
          solveHandFrame(jointsOf(shape), f0);
          solveHandFrame(key.sample(0.45, out).joints, f1);
          const tip = (d) => { const p = d * 12 + 9; return Math.hypot(f1.points[p] - f0.points[p], f1.points[p + 1] - f0.points[p + 1], f1.points[p + 2] - f0.points[p + 2]); };
          assert.ok(tip(digit) > travel * 0.7 && tip(digit) < travel * 1.6, `digit ${digit} moved ${tip(digit)}`);
          for (let d = 0; d < 5; d++) if (d !== digit) assert.ok(tip(d) < tip(digit) * 0.6);
          assert.equal(key.depth(0.45), 1);
          assert.deepEqual(Array.from(key.sample(0, out).joints), Array.from(jointsOf(shape)));
          for (const tier of ['everyday', 'gesture']) {
            const T0 = key.minimum(tier);
            assert.ok(auditHandRates((t) => key.sample(t / T0, out), { duration: T0, fps: 480, tier }).ok);
            assert.equal(auditHandRates((t) => key.sample(t / (T0 * 0.6), out), { duration: T0 * 0.6, fps: 480, tier }).ok, false);
          }
        }
      }
    }
    assert.throws(() => C.createFingerPress('key_home', 1, { travel: 0.5 }), RangeError);
    assert.throws(() => C.createFingerPress('key_home', 7), RangeError);
  });

  test('thumb swipe keeps to the screen and repeats seamlessly', () => {
    const slab = C.graspSlab({ center: C.HAND_POSES.phone_hold.contact, normal: [0, 1, 0], axis: [Math.cos(22 * DEG), 0, Math.sin(22 * DEG)], size: [0.147, 0.071, 0.008] });
    assert.ok(auditHandObjectContact(C.HAND_POSES.phone_hold, slab, { touching: [1, 2, 3, 4], reach: 0.003 }).ok, JSON.stringify(auditHandObjectContact(C.HAND_POSES.phone_hold, slab)));
    const out = C.createHandShapeBuffer();
    for (const span of [0.012, 0.020, 0.028]) {
      const swipe = C.createThumbSwipe('phone_hold', { span, object: slab }), T0 = swipe.minimum();
      let low = Infinity;
      for (let i = 0; i < 120; i++) {
        const s = swipe.sample(i / 120, out);
        assert.ok(auditHandRange(s).ok);
        low = Math.min(low, auditHandObjectContact(s, slab).gaps[0]);
      }
      assert.ok(low > -HAND_CONTACT_TOLERANCE, `thumb dips ${(low * 1000).toFixed(2)} mm into the screen`);
      assert.deepEqual(Array.from(swipe.sample(0).joints), Array.from(swipe.sample(1).joints));
      assert.ok(auditHandRates((t) => swipe.sample(t / T0, out), { duration: T0, fps: 240 }).ok);
    }
    assert.throws(() => C.createThumbSwipe('phone_hold', { span: 0.2 }), RangeError);
  });

  test('pointing and counting never push digits through each other', () => {
    const out = C.createHandShapeBuffer();
    const sweep = (motion, tier) => {
      for (let i = 0; i <= 300; i++) {
        const s = motion.sample((motion.duration * i) / 300, out), self = auditHandSelfOverlap(s);
        assert.ok(self.ok && auditHandRange(s).ok, JSON.stringify(self.violations));
      }
      const rates = auditHandRates((t) => motion.sample(t, out), { duration: motion.duration, fps: 240, tier });
      assert.ok(rates.ok, JSON.stringify(rates.violations));
    };
    for (const tier of ['everyday', 'gesture', 'peak']) {
      for (const from of ['relaxed', 'palm_open', 'flat_rest']) {
        const point = C.createIndexPoint(from, { tier });
        sweep(point, tier);
        assert.ok(same(point.sample(point.duration).joints, C.HAND_POSES.point.joints));
      }
      for (const [from, to] of [[0, 5], [5, 0], [1, 3]]) {
        const count = C.createFingerCount({ from, to, tier });
        sweep(count, tier);
        const names = ['fist', 'count_one', 'count_two', 'count_three', 'count_four', 'count_five'];
        count.steps.forEach((t, i) => assert.ok(count.sample(t + 0.01).joints.every((v, j) => Math.abs(v - C.HAND_POSES[names[from + Math.sign(to - from) * i]].joints[j]) < 1e-9)));
      }
    }
    assert.throws(() => C.createFingerCount({ from: 2, to: 2 }), RangeError);
  });

  test('grip drift stays small, slow and in contact', () => {
    const pen = C.fitTripodGrasp({ radius: 0.0042 }), cigar = C.fitScissorGrasp({ radius: 0.0085 }), out = C.createHandShapeBuffer();
    for (const [fit, digits] of [[pen, [0, 1, 2]], [cigar, [1, 2]]]) {
      for (const seed of [1, 2, 3]) {
        const drift = C.createGripDrift(fit.shape, { seed });
        let moved = 0;
        for (let i = 0; i < 240; i++) {
          const s = drift.sample(i * 0.1, out), a = auditHandObjectContact(s, fit.object, { tolerance: 0.002, touching: digits, reach: 0.004 });
          assert.ok(a.ok && auditHandSelfOverlap(s).ok, JSON.stringify(a.violations));
          for (let j = 0; j < C.HAND_JOINT_COUNT; j++) moved = Math.max(moved, Math.abs(s.joints[j] - fit.shape.joints[j]));
        }
        assert.ok(moved > 0.4 * DEG && moved < 4 * DEG);
        assert.ok(auditHandRates((t) => drift.sample(t, out), { duration: 12, fps: 60 }).ratio < 0.1);
      }
    }
  });

  // ── Determinism and cost ──────────────────────────────────────────────────
  test('hand surfaces are identical in forward, reverse and shuffled order', () => {
    const { figure } = stageWith(1.72, { hands: 'articulated' });
    const count = C.createFingerCount(), swipe = C.createThumbSwipe('phone_hold'), out = [C.createHandShapeBuffer(), C.createHandShapeBuffer()];
    const at = (f) => {
      const pose = heldPose(figure, null);
      pose.hands[0].shape = count.sample((f / 60) * count.duration, out[0]);
      pose.hands[1].shape = swipe.sample(f / 23, out[1]);
      figure.applyPose(pose);
      const d = createDigest();
      for (const arm of figure.arms) for (const v of arm.rig.mitt.geometry.attributes.position.array) d.mix(v);
      return d.hex();
    };
    const frames = Array.from({ length: 24 }, (_, i) => i * 2.5), ref = new Map(frames.map((f) => [f, at(f)]));
    assert.ok(new Set(ref.values()).size > 20);
    for (const order of [frames.slice().reverse(), shuffled(frames, 7)]) for (const f of order) assert.equal(at(f), ref.get(f));
  });

  test('posing reuses its buffers and stays cheap', () => {
    const { figure } = stageWith(1.72, { hands: 'articulated' });
    const rig = figure.arms[0].rig, out = C.createHandShapeBuffer();
    const moves = [C.createFingerCount(), C.createReachGrasp({ grasp: 'power_25' }), C.planHandTransition('fist', 'splay'), C.createIndexPoint('relaxed')];
    const press = C.createFingerPress('key_home', 2), swipe = C.createThumbSwipe('phone_hold'), drift = C.createGripDrift('tripod');
    const arrays = [rig.joints, rig.mitt.geometry.attributes.position.array, out.joints, out.contact];
    const run = (n) => {
      for (let i = 0; i < n; i++) {
        const k = i % 7, u = (i % 97) / 97;
        rig.setShape(k < 4 ? moves[k].sample(u * moves[k].duration, out) : k === 4 ? press.sample(u, out) : k === 5 ? swipe.sample(u, out) : drift.sample(u * 9, out));
      }
    };
    const mitt = stageWith(1.72).figure.arms[0].rig, presets = [C.HAND_PRESETS.relaxed, C.HAND_PRESETS.cup_cradle];
    const runMitt = (n) => { for (let i = 0; i < n; i++) mitt.setShape(presets[i & 1]); };
    // Median over short windows, so a collection inside one of them cannot hide growth.
    const growth = (fn) => {
      const v = [];
      for (let w = 0; w < 9; w++) { const heap = process.memoryUsage().heapUsed; fn(140); v.push((process.memoryUsage().heapUsed - heap) / 140); }
      return v.sort((x, y) => x - y)[4];
    };
    run(2800); runMitt(2800);
    const t0 = performance.now();
    run(1400);
    const ms = (performance.now() - t0) / 1400, grown = growth(run), grownMitt = growth(runMitt);
    assert.ok(arrays[0] === rig.joints && arrays[1] === rig.mitt.geometry.attributes.position.array && arrays[2] === out.joints && arrays[3] === out.contact);
    assert.ok(grown < 2048 && grown < grownMitt, `${grown.toFixed(0)} bytes per pose, mitt ${grownMitt.toFixed(0)}`);
    assert.ok(ms < 2, `${ms.toFixed(3)} ms per pose`);
    return `${(ms * 1000).toFixed(0)} us per hand, ${grown.toFixed(0)} bytes of transient numbers (mitt ${grownMitt.toFixed(0)})`;
  });

  test('collision capsules reach to the articulated fingers', () => {
    const lengths = HEIGHTS.map((height) => {
      const { stage, figure } = stageWith(height, { hands: 'articulated' }), out = [];
      for (const shape of ['splay', 'fist']) {
        figure.applyPose(heldPose(figure, shape));
        stage.updateMatrixWorld(true);
        const caps = [...snapshotCollisionState(stage, [figure]).figures.values()][0].caps;
        const o = 7 * FIG_CAP_STRIDE;
        out.push(Math.hypot(caps[o + 3] - caps[o], caps[o + 4] - caps[o + 1], caps[o + 5] - caps[o + 2]) / height);
      }
      assert.ok(out[0] > out[1] * 1.4, `open ${out[0]}, closed ${out[1]}`);
      return out[0];
    });
    assert.ok(Math.max(...lengths) - Math.min(...lengths) < 1e-6);
  });

  console.log(`\nHand suite: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
  return { ok: true, passed, failed };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runHandTests();
