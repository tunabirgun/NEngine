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
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { THREE as T } from '../src/core/three.js';
import { createAtelier } from '../src/core/atelier.js';
import { createDigest, shuffled } from '../src/core/math.js';
import * as C from '../src/characters/index.js';
import * as L from '../src/library/index.js';
import {
  HAND_SKELETON,
  REACH,
  createHandFrame,
  createHandJoints,
  digitGap,
  reachTo,
  readHandShape,
  solveHandFrame,
} from '../src/characters/hand_model.js';
import { reachHandShape } from '../src/characters/figures.js';
import { motionDuration } from '../src/characters/motion_timing.js';
import { MOTION_LIMITS, MOTION_TIERS } from '../src/kinematics/biomech.js';
import { anchorAxis, anchorPoint, anchorsOf } from '../src/library/anchors.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';
import { FIG_CAP_STRIDE, snapshotCollisionState } from '../src/validation/collision_gates.js';
import { auditManifolds, auditTransforms } from '../src/validation/physics_audit.js';
import {
  HAND_CONTACT_TOLERANCE,
  auditHandObjectContact,
  auditHandRange,
  auditHandRates,
  auditHandSelfOverlap,
} from '../src/validation/hand_audit.js';

import { assertFingerprint, assertPace, createFingerprint } from './portable.mjs';

const DEG = Math.PI / 180;
const HEIGHTS = [1.55, 1.72, 1.89];
const SIDES = [0, 1]; // right, left
const REQUIRED_POSES = [
  'relaxed', 'flat_rest', 'fist', 'splay', 'point', 'pinch', 'tripod', 'key_pinch', 'power_10', 'power_16', 'power_25',
  'power_36', 'hook', 'cup_handle', 'book_hold', 'phone_hold', 'cigar_hold', 'pipe_hold', 'cane_crook', 'cane_derby',
  'key_home', 'mouse_grip', 'count_one', 'count_two', 'count_three', 'count_four', 'count_five',
];
// Mitt surfaces over all presets, recorded before articulated hands existed.
const MITT_SURFACES = { count: 42768, exact: 'dfa7d2ec62ad3a68', sums: [1002.123518497927, 1006.781656983097, 1006.568177681079] };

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
  const allocations = startAllocationCheck();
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
  test('default figures keep the mitt', () => {
    const seen = createFingerprint();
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
            seen.add(o.geometry.attributes.position.array);
          });
        }
      }
    }
    assertFingerprint(seen.result(), MITT_SURFACES, 'mittSurfaces');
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

  test('the thumb rests on the folded fingers and leaves nothing to chance', () => {
    const f = createHandFrame(), report = [];
    for (const [name, digits] of [['fist', [1, 2]], ['point', [2]], ['count_one', [2]], ['count_two', [3]], ['count_three', [4]], ['key_pinch', [1]]]) {
      solveHandFrame(C.HAND_POSES[name].joints, f);
      const gap = Math.min(...digits.map((d) => digitGap(f, 0, d)));
      // The key grip closes on 3 mm of metal between two rounded pads; the others touch skin.
      const limit = name === 'key_pinch' ? 0.006 : 0.0008;
      assert.ok(gap > -0.0002 && gap < limit, `${name}: thumb is ${(gap * 1000).toFixed(2)} mm from its finger`);
      report.push(`${name} ${(gap * 1000).toFixed(2)}`);
    }
    return `${report.join(', ')} mm`;
  });

  test('proportions follow the measured hand', () => {
    const { fingers } = HAND_SKELETON;
    fingers.forEach((F, i) => {
      const [p, m, d] = F.lengths;
      assert.ok(Math.abs(p / (m + d) - 1) < 1e-9, 'proximal segment equals the rest of the finger');
      assert.ok(Math.abs(m / d - (i === 3 ? 1 : 1.3)) < 1e-9);
    });
    assert.ok(Math.abs(fingers[0].length / fingers[2].length - 0.915) < 0.004);
    // Circumference at the widest joint over hand length, survey values in mm.
    [72, 69, 71, 67, 59].forEach((mm, d) => {
      const { width, depth } = C.HAND_FORM, k = d * 4 + (d === 0 ? 2 : 1);
      assert.ok(Math.abs((Math.PI * (width[k] + depth[k])) / 0.1712 / (mm / 190) - 1) < 0.01);
    });
  });

  test('girth follows build, and grips refit exactly at every girth and taper', () => {
    const seen = [];
    for (const build of [0.85, 1, 1.2]) {
      const { figure } = stageWith(1.72, { hands: 'articulated', build }), rig = figure.arms[0].rig;
      assert.equal(rig.form, C.handForm({ girth: C.girthOfBuild(build) }));
      seen.push(rig.form.girth);
      const cyl = C.fitCylinderGrasp({ radius: 0.03, figure }), pen = C.fitTripodGrasp({ radius: 0.0045, figure });
      for (const [fit, touching] of [[cyl, [0, 1, 2, 3, 4]], [pen, [0, 1, 2]]]) {
        const audit = auditHandObjectContact(fit.shape, fit.object, { touching, form: rig.form, tolerance: 0.0006, reach: 0.0015 });
        assert.ok(audit.ok, `build ${build}: ${JSON.stringify(audit.violations)}`);
        assert.ok(auditHandSelfOverlap(fit.shape, { form: rig.form }).ok);
      }
      for (const name of C.HAND_POSE_NAMES) { rig.setShape(name); assert.ok(auditHandSelfOverlap(rig.joints, { form: rig.form }).ok, `${name} at build ${build}`); }
      assert.ok(auditManifolds(rig.root).ok);
      if (build > 1) assert.equal(auditHandObjectContact(C.fitCylinderGrasp({ radius: 0.03, scale: figure.scale }).shape, cyl.object, { form: rig.form, tolerance: 0.0006 }).ok, false, 'a grip fitted for slimmer fingers must be reported');
    }
    assert.ok(seen[0] < seen[1] && seen[1] === 1 && seen[2] > 1);
    const blunt = C.handForm({ taper: 0 }), slim = C.handForm({ taper: 1.4 });
    assert.ok(blunt.width[7] > C.HAND_FORM.width[7] && slim.width[7] < C.HAND_FORM.width[7] && blunt.width[5] === slim.width[5]);
    assert.throws(() => C.handForm({ girth: 3 }), RangeError);
    return `girth ${seen.join(', ')}`;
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

  test('contract anchors are grasped directly, both hands, on six catalog objects', () => {
    let error = 0, deep = Infinity, far = 0, n = 0;
    for (const height of HEIGHTS) {
      const { K, stage, figure } = stageWith(height, { hands: 'articulated' }), s = figure.scale;
      const objects = [
        [L.createTumbler(K, stage, { name: 'Tumbler', y: s, z: 0.4 * s }), 'grips', 0, 0.2], [L.createBottle(K, stage, { name: 'Bottle', y: 0.95 * s, z: 0.4 * s }), 'grips', 0, 0.2],
        [L.createEmberLantern(K, stage, { name: 'Lantern', held: true, y: 0.6 * s, z: 0.35 * s }), 'grips', 0, 0.25], [L.createFountainPen(K, stage, { name: 'Pen', held: true, y: s, z: 0.4 * s }), 'grips', 0, 0.2],
        [L.createCoffeeCupAndSaucer(K, stage, { name: 'Cup', y: s, z: 0.4 * s }), 'grips', 0, 0.2], [L.createHingedDoor(K, stage, { name: 'Door', z: 0.47 * s }), 'handle', 1, 0.16],
      ];
      for (const [object, kind, index, x] of objects) {
        let frames = null;
        object.traverse((o) => { const a = anchorsOf(o); if (!frames && a && a[kind]) frames = a[kind]; });
        const anchor = frames[index], fit = C.fitGrasp(anchor, { figure }), origin = new T.Vector3(), axis = new T.Vector3(), v = new T.Vector3();
        assert.ok(Math.abs((fit.object.radius || fit.object.size[2] / 2) * s - anchor.radius) < 1e-9, 'the grip must be fitted to the anchor radius');
        assert.ok(auditHandSelfOverlap(fit.shape).ok);
        for (const hand of SIDES) {
          object.position.x = 0;
          stage.updateMatrixWorld(true);
          object.position.x = (hand ? x : -x) * s - anchorPoint(anchor, origin).x;
          stage.updateMatrixWorld(true);
          const pose = figure.restPose({ x: 0, z: 0, yaw: 0 }), rig = figure.arms[hand].rig;
          C.placeGrasp(pose.hands[hand], fit, anchor, figure, { hand });
          figure.applyPose(pose);
          stage.updateMatrixWorld(true);
          anchorPoint(anchor, origin); anchorAxis(anchor, 'y', axis);
          const miss = rig.root.localToWorld(v.set(...rig.contact)).distanceTo(origin);
          assert.ok(miss < 1e-6, `${object.name}, height ${height}, hand ${hand}: contact misses by ${(miss * 1000).toFixed(2)} mm`);
          error = Math.max(error, miss);
          // Distance of the real skin from the gripped section in the world.
          const p = rig.mitt.geometry.attributes.position;
          let gap = Infinity;
          for (let i = 0; i < p.count; i++) {
            v.fromBufferAttribute(p, i).applyMatrix4(rig.root.matrixWorld).sub(origin);
            const t = v.dot(axis);
            if (Math.abs(t) < anchor.length / 2) gap = Math.min(gap, Math.sqrt(Math.max(0, v.lengthSq() - t * t)) - anchor.radius);
          }
          deep = Math.min(deep, gap); far = Math.max(far, gap); n++;
        }
      }
    }
    assert.ok(error < 1e-6, `contact misses its anchor by ${(error * 1000).toFixed(3)} mm`);
    assert.ok(deep > -0.0008 && far < 0.0015, `skin ${(deep * 1000).toFixed(2)} to ${(far * 1000).toFixed(2)} mm from the grips`);
    assert.throws(() => C.fitGrasp({ node: {}, y: [0, 1, 0], z: [0, 0, 1], origin: [0, 0, 0] }), RangeError);
    return `${n} grips, skin ${(deep * 1000).toFixed(2)} to ${(far * 1000).toFixed(2)} mm from the object`;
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
  test('reaches pre-shape: aperture peaks at 72 to 81% and closes on the object', () => {
    const peaks = [];
    for (const grasp of ['power_10', 'power_36', 'pinch', 'tripod', 'phone_hold', C.fitCylinderGrasp({ radius: 0.03 }).shape]) {
      for (const tier of MOTION_TIERS) {
        const reach = C.createReachGrasp({ grasp, tier }), out = C.createHandShapeBuffer();
        let best = 0, at = 0;
        for (let i = 0; i <= 400; i++) {
          const a = C.gripAperture(reach.sample((reach.duration * i) / 400, out));
          if (a > best) { best = a; at = i / 400; }
        }
        const end = reach.sample(reach.duration, out), closed = C.resolveHandShape(grasp);
        assert.ok(at >= 0.72 && at <= 0.81, `aperture peaks at ${at}`);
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

  // Every shape a controller can blend: mitt and gesture presets, library poses and fitted grips.
  const everyShape = () => ({
    ...Object.fromEntries(Object.entries(C.HAND_PRESETS).map(([k, v]) => [`preset ${k}`, v])),
    ...Object.fromEntries(Object.entries(C.GESTURE_HAND_SHAPES).map(([k, v]) => [`gesture ${k}`, v])),
    ...C.HAND_POSES,
    'fit cylinder': C.fitCylinderGrasp({ radius: 0.03 }).shape, 'fit sphere': C.fitSphereGrasp({ radius: 0.033 }).shape,
    'fit book': C.fitPinchGrasp({ thickness: 0.018, style: 'book', size: [0.14, 0.2], offset: 0.04 }).shape, 'fit pen': C.fitTripodGrasp({ radius: 0.005 }).shape,
  });

  test('every pair of shapes blends without overlap and inside the joint rates', () => {
    const shapes = everyShape(), names = Object.keys(shapes), out = C.createHandShapeBuffer(), frame = createHandFrame();
    let pairs = 0, worst = Infinity, longest = 0, raw = 0;
    for (const a of names) {
      for (const b of names) {
        if (a === b) continue;
        pairs++;
        for (let i = 1; i < 16; i++) {
          const self = auditHandSelfOverlap(C.blendHandShape(shapes[a], shapes[b], i / 16));
          assert.ok(self.ok, `${a} to ${b} at ${i / 16}: ${JSON.stringify(self.violations)}`);
          worst = Math.min(worst, self.gap);
        }
        const move = C.planHandTransition(shapes[a], shapes[b]);
        longest = Math.max(longest, move.duration);
        const rates = auditHandRates((t) => move.sample(t, out), { duration: move.duration, fps: 60 });
        assert.ok(rates.ok, `${a} to ${b}: ${JSON.stringify(rates.violations)}`);
        // Negative control: the straight line between the same joints.
        const qa = jointsOf(shapes[a]), qb = jointsOf(shapes[b]);
        for (let i = 1; i < 8; i++) {
          solveHandFrame(C.blendHandJoints(qa, qb, i / 8, frame.q ||= createHandJoints()), frame);
          if (digitGap(frame, 0, 1) < -HAND_CONTACT_TOLERANCE) { raw++; break; }
        }
      }
    }
    assert.ok(longest < 1.6, `longest transition ${longest.toFixed(2)} s`);
    assert.ok(raw > 20, 'straight blends must be caught pushing the thumb through the index');
    return `${pairs} pairs, least gap ${(worst * 1000).toFixed(2)} mm, longest ${longest.toFixed(2)} s; ${raw} straight blends rejected`;
  });

  test('fuller and slimmer hands blend without overlap and inside the joint rates', () => {
    const shapes = { ...C.HAND_PRESETS, ...C.HAND_POSES }, names = Object.keys(shapes), out = C.createHandShapeBuffer(), q = createHandJoints();
    let paths = 0, blind = 0;
    for (const build of [0.85, 1.2]) {
      const { figure } = stageWith(1.72, { hands: 'articulated', build }), form = figure.arms[0].rig.form;
      for (const a of names) {
        for (const b of names) {
          if (a === b) continue;
          // What the figure's own rig shows for a plain blend.
          for (let i = 1; i < 8; i++) {
            q.set(jointsOf(C.blendHandShape(shapes[a], shapes[b], i / 8)));
            const self = auditHandSelfOverlap(C.clearThumb(q, form), { form });
            assert.ok(self.ok, `build ${build}, ${a} to ${b}: ${JSON.stringify(self.violations)}`);
          }
          const move = C.planHandTransition(shapes[a], shapes[b], { figure }), rates = auditHandRates((t) => move.sample(t, out), { duration: move.duration, fps: 60 });
          assert.ok(rates.ok, `build ${build}, ${a} to ${b}: ${JSON.stringify(rates.violations)}`);
          paths++;
          // Negative control: a plan made for the average hand, shown on this one.
          const plain = C.planHandTransition(shapes[a], shapes[b]);
          if (!auditHandRates((t) => { plain.sample(t, out); C.clearThumb(out.joints, form); return out; }, { duration: plain.duration, fps: 60 }).ok) blind++;
        }
      }
    }
    assert.ok(blind > 5, 'plans that ignore the build must be caught');
    return `${paths} paths, ${blind} plans that ignore the build rejected`;
  });

  test('non-unit builds route and pre-shape grips against their own form without duration spikes', () => {
    const out = C.createHandShapeBuffer();
    let longest = 0, tested = 0;
    for (const build of [0.75, 0.85, 0.9, 1.15, 1.25, 1.3]) {
      const { figure } = stageWith(1.72, { hands: 'articulated', build }), form = figure.arms[0].rig.form;
      const grips = [
        ['cyl_11', C.fitCylinderGrasp({ radius: 0.011, figure }).shape],
        ['cyl_18', C.fitCylinderGrasp({ radius: 0.018, figure }).shape],
        ['cyl_28', C.fitCylinderGrasp({ radius: 0.028, figure }).shape],
        ['pinch', C.fitPinchGrasp({ thickness: 0.014, style: 'precision', figure }).shape],
        ['power_10', C.HAND_POSES.power_10],
        ['fist', C.HAND_POSES.fist],
      ];
      for (const [label, grip] of grips) {
        const move = C.planHandTransition('relaxed', grip, { figure });
        const reach = C.createReachGrasp({ from: 'relaxed', grasp: grip, overshoot: 0.028, figure });
        const same = C.planHandTransition(grip, grip, { figure });
        longest = Math.max(longest, move.minimum, reach.minimum);
        assert.ok(move.minimum < 1.2, `build ${build} relaxed->${label} transition spiked to ${move.minimum.toFixed(2)} s`);
        assert.ok(reach.minimum < (label === 'fist' ? 2.6 : 1.7), `build ${build} reach ${label} spiked to ${reach.minimum.toFixed(2)} s`);
        assert.equal(same.minimum, 0, `build ${build} ${label}->${label} must need 0 s, got ${same.minimum.toFixed(4)} s`);
        assert.ok(auditHandRates((t) => move.sample(t, out), { duration: move.duration, fps: 60 }).ok, `build ${build} move ${label} rates`);
        assert.ok(auditHandRates((t) => reach.sample(t, out), { duration: reach.duration, fps: 60 }).ok, `build ${build} reach ${label} rates`);
        for (let i = 1; i < 8; i++) {
          assert.ok(auditHandSelfOverlap(move.sample((move.duration * i) / 8, out), { form }).ok, `build ${build} move ${label} overlap`);
          assert.ok(auditHandSelfOverlap(reach.sample((reach.duration * i) / 8, out), { form }).ok, `build ${build} reach ${label} overlap`);
        }
        tested++;
      }
    }
    // Direct `reachTo(..., form)` must clear the thumb against the figure's own form, not `HAND_FORM`.
    const stockyForm = stageWith(1.72, { hands: 'articulated', build: 1.3 }).figure.arms[0].rig.form;
    const qa = jointsOf('relaxed'), qc = C.clearThumb(jointsOf('fist'), stockyForm), qOwn = createHandJoints(), qDef = createHandJoints();
    let formMatters = 0;
    for (const u of [0.65, 0.78, 0.84, 0.90, 0.95]) {
      REACH[0] = u; REACH[1] = 1e6; REACH[2] = 0.75; REACH[3] = 0.028;
      reachTo(qa, qc, qOwn, stockyForm);
      assert.ok(auditHandSelfOverlap(qOwn, { form: stockyForm }).ok, `reachTo(form) self-overlap at u=${u}`);
      reachTo(qa, qc, qDef, C.HAND_FORM);
      if (!auditHandSelfOverlap(qDef, { form: stockyForm }).ok || qOwn.some((v, j) => Math.abs(v - qDef[j]) > 0.01)) formMatters++;
    }
    assert.ok(formMatters > 0, 'reachTo(..., form) must differ from HAND_FORM on a stocky build');
    return `${tested} grips across 6 builds, longest ${longest.toFixed(2)} s`;
  });

  test('transitions between library poses respect the joint rates', () => {
    const names = C.HAND_POSE_NAMES, out = C.createHandShapeBuffer();
    let n = 0;
    for (const tier of MOTION_TIERS) {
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
    assert.equal(auditHandRates((t) => short.sample(t / 0.6, out), { duration: short.duration * 0.6 }).ok, false, 'a hurried transition must be reported');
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
          for (const tier of ['calm', 'everyday']) {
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
    for (const tier of MOTION_TIERS) {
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
    // From every posture and between every two counts, on average and stocky hands.
    for (const figure of [null, stageWith(1.72, { hands: 'articulated', build: 1.2 }).figure]) {
      const form = figure ? figure.arms[0].rig.form : C.HAND_FORM, moves = [];
      for (const from of [...Object.values(C.HAND_PRESETS), ...Object.values(C.HAND_POSES)]) moves.push(C.createIndexPoint(from, { figure }));
      for (const move of moves) assert.ok(move.duration < 1.5, `pointing takes ${move.duration.toFixed(2)} s`);
      for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) if (a !== b) moves.push(C.createFingerCount({ from: a, to: b, figure }));
      for (const move of moves) {
        for (let i = 0; i <= 40; i++) assert.ok(auditHandSelfOverlap(move.sample((move.duration * i) / 40, out), { form }).ok);
        assert.ok(auditHandRates((t) => move.sample(t, out), { duration: move.duration, fps: 60 }).ok);
      }
    }
    assert.throws(() => C.createFingerCount({ from: 2, to: 2 }), RangeError);
  });

  test('finger limits come from the motion envelope, and its audit reads articulated hands', () => {
    for (const tier of MOTION_TIERS) {
      C.HAND_RATE_CHANNELS.forEach((channel, j) => assert.equal(C.HAND_RATE_LIMITS[tier][j], MOTION_LIMITS[channel][tier] * DEG));
    }
    const fingers = ['fingerJointRate', 'thumbBaseRate', 'thumbMcpRate', 'palmArchRate', 'fingerCurlRate'];
    const timing = { surprise: 'poseSurprise', anger: 'poseAnger', explain: 'poseRhetoric', laugh: 'poseLaugh', grief_sigh: 'poseGriefSigh', shrug: 'poseShrug', beckon: 'poseBeckon', dismiss: 'poseDismiss' };
    let runs = 0, fastest = 0;
    for (const [height, build] of [[1.55, 1.2], [1.72, 1], [1.89, 0.85]]) {
      const { stage, figure } = stageWith(height, { hands: 'articulated', build }), base = figure.restPose({ x: 0, z: 0, yaw: 0 });
      const audit = (seconds, evaluate, tier = 'everyday') => {
        const n = Math.round(seconds * 60), report = auditMotionEnvelope(figure, (i) => evaluate(Math.max(0, Math.min(1, i / n))), -5, n + 5, { channels: fingers, tier });
        for (let i = 0; i <= 24; i++) { figure.applyPose(evaluate(i / 24)); for (const arm of figure.arms) assert.ok(auditHandSelfOverlap(arm.rig.joints, { form: arm.rig.form }).ok); }
        runs++;
        if (report.ok) fastest = Math.max(fastest, report.rows[0].peaks.fingerJointRate.value);
        return report;
      };
      for (const kind of C.EMOTIONAL_GESTURES) { const r = audit(motionDuration(timing[kind]).seconds, (u) => C.poseEmotionalGesture(figure, base, kind, u)); assert.ok(r.ok, `${kind}: ${JSON.stringify(r.violations[0])}`); }
      const target = [-0.22 * figure.scale, figure.scale, 0.42 * figure.scale];
      for (const shape of ['handle_grip', 'cup_cradle', 'writing_pinch', C.HAND_POSES.power_25, C.fitCylinderGrasp({ radius: 0.03, figure }).shape]) {
        const seconds = motionDuration('poseReachAndGrasp', { distance: 0.45 }).seconds;
        const r = audit(seconds, (u) => C.poseReachAndGrasp(figure, base, { hand: 0, target, u, shape, duration: seconds }));
        assert.ok(r.ok, JSON.stringify(r.violations[0]));
      }
      const cup = L.createTumbler(createAtelier('night_study'), stage, { name: 'Glass', x: -0.2, y: 1.0, z: 0.42 });
      stage.updateMatrixWorld(true);
      const drink = audit(motionDuration('poseDrinkSequence', { standing: true }).seconds, (u) => { const d = C.poseDrinkSequence(figure, base, { hand: 0, vessel: cup, u, standing: true }); return d.pose || d; });
      assert.ok(drink.ok, JSON.stringify(drink.violations[0]));
      // Negative control: a fist snapped shut in a tenth of a second.
      const snap = audit(0.1, (u) => { const p = figure.restPose({ x: 0, z: 0, yaw: 0 }); p.hands[0].shape = C.blendHandShape('splay', 'fist', u); return p; });
      assert.ok(snap.violations.some((v) => v.channel === 'fingerJointRate'));
    }
    const mitt = stageWith(1.72).figure, rows = auditMotionEnvelope(mitt, () => mitt.restPose({ x: 0, z: 0, yaw: 0 }), 0, 12, {}).rows;
    assert.equal(rows[0].peaks.fingerJointRate, undefined, 'a mitt has no finger joints to audit');
    return `${runs} runs, fastest joint ${fastest.toFixed(0)} deg/s`;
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

  test('posing stays cheap', () => {
    const { figure } = stageWith(1.72, { hands: 'articulated' });
    const rig = figure.arms[0].rig, out = C.createHandShapeBuffer(), move = C.createFingerCount();
    const run = (n) => { for (let i = 0; i < n; i++) rig.setShape(move.sample(((i % 97) / 97) * move.duration, out)); };
    run(1500);
    return assertPace('1000 hand poses', () => run(1000), 750);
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

  const alloc = await allocations;
  test('posing, blending, primitives and fitting allocate nothing', () => {
    assert.equal(alloc.status, 0, alloc.text.slice(-1200));
    return alloc.text.trim().split('\n').pop();
  });

  console.log(`\nHand suite: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
  return { ok: true, passed, failed };
}

// The allocation check runs beside the suite in its own process, where collections can be
// forced and code compiles early.
function startAllocationCheck() {
  // One thread: on a busy host the compiler's own thread may wait for a core until the check is over. A new
  // space of 64 MB: a small collection in the middle of a measurement would hide what was allocated before it.
  const flags = ['--expose-gc', '--single-threaded', '--min-semi-space-size=64', '--invocation-count-for-turbofan=60', '--invocation-count-for-maglev=20'];
  const child = spawn(process.execPath, [...flags, fileURLToPath(import.meta.url), '--allocations']);
  return new Promise((resolve) => {
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    child.stderr.on('data', (d) => { text += d; });
    child.on('close', (status) => resolve({ status, text }));
  });
}

// Bytes per call of every per-frame path and fitter, measured between forced collections.
function measureAllocations() {
  const { figure } = stageWith(1.72, { hands: 'articulated' }), rig = figure.arms[0].rig, out = C.createHandShapeBuffer(), grip = C.createGraspBuffer();
  const P = C.HAND_POSES, H = C.HAND_PRESETS;
  // Arguments are boxed once here, so the harness itself allocates nothing.
  const values = (k) => [null, ...Array.from({ length: 97 }, (_, i) => ((i + 0.5) / 97) * k)].slice(1);
  const cycle = (list, fn) => { let i = 0; return () => fn(list[i = (i + 1) % list.length]); };
  const sampler = (m, k) => cycle(values(k), (t) => m.sample(t, out));
  const poses = (a, b, c, d) => { const p = figure.restPose({ x: 0, z: 0, yaw: 0 }), q = figure.restPose({ x: 0.2, z: 0, yaw: 0.2 }), buf = C.createPoseBuffer(); p.hands[0].shape = a; q.hands[0].shape = b; p.hands[1].shape = c; q.hands[1].shape = d; return cycle(values(1), (w) => C.blendPoseInto(buf, p, q, w)); };
  const count = C.createFingerCount(), reach = C.createReachGrasp({ grasp: 'power_25' }), plan = C.planHandTransition('fist', 'splay'), point = C.createIndexPoint('relaxed');
  const slab = C.graspSlab({ center: P.phone_hold.contact, size: [0.147, 0.071, 0.008] });
  const jobs = {
    'pose library': cycle([P.fist, P.splay], rig.setShape), 'pose preset': cycle([H.relaxed, H.cup_cradle], rig.setShape),
    'pose preset blend': cycle(values(1).map((w) => C.blendHandShape(H.relaxed, H.handle_grip, w)), rig.setShape),
    'pose reach': cycle(values(1).map((u) => reachHandShape(H.relaxed, H.cup_cradle, { openW: 0.5, closeW: u, u, seconds: 0.8 })), rig.setShape),
    'blend library': poses(P.fist, P.splay, P.tripod, P.hook), 'blend presets': poses(H.relaxed, H.cup_cradle, H.rest_flat, H.handle_grip),
    transition: sampler(plan, plan.duration), reach: sampler(reach, reach.duration), count: sampler(count, count.duration), point: sampler(point, point.duration),
    press: sampler(C.createFingerPress('key_home', 2), 1), swipe: sampler(C.createThumbSwipe('phone_hold'), 1), drift: sampler(C.createGripDrift('tripod'), 9),
    'fit cylinder': cycle([{ radius: 0.016 }, { radius: 0.03 }], (o) => C.fitCylinderGraspInto(grip, o)), 'fit sphere': cycle([{ radius: 0.03 }], (o) => C.fitSphereGraspInto(grip, o)),
    'fit pinch': cycle([{ thickness: 0.004, style: 'lateral' }, { thickness: 0.012, style: 'precision' }], (o) => C.fitPinchGraspInto(grip, o)), 'fit pen': cycle([{ radius: 0.0045 }], (o) => C.fitTripodGraspInto(grip, o)),
    'fit cigar': cycle([{ radius: 0.0085 }], (o) => C.fitScissorGraspInto(grip, o)), 'fit slab': cycle([{ thumb: 'rest' }], (o) => C.fitGraspInto(grip, slab, o)),
  };
  const measure = (fn, n) => {
    globalThis.gc();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < n; i++) fn();
    return process.memoryUsage().heapUsed - before;
  };
  // Bytes per call as the slope between short and long runs, so the constant cost of measuring
  // drops out. The compiler sometimes adds a one-off, never the same one twice; taking the
  // least of several runs removes it and cannot hide what every call allocates.
  const least = (fn, n) => Math.min(measure(fn, n), measure(fn, n), measure(fn, n));
  const slope = (fn, n) => (least(fn, 3 * n) - least(fn, n)) / (2 * n);
  let failed = 0;
  for (const [name, fn] of Object.entries(jobs)) {
    // Retry count rather than wall clock, so JIT warm-up does not fail on a busy host.
    const fit = name.startsWith('fit'), n = fit ? 6 : 400, maxTries = fit ? 12 : 40;
    let bytes = Infinity;
    for (let i = 0; i < (fit ? 90 : 1200); i++) fn();
    for (let tries = 0; tries < maxTries && Math.abs(bytes) >= 1; tries++) {
      for (let i = 0; i < n * 4; i++) fn();
      bytes = slope(fn, n);
    }
    if (Math.abs(bytes) >= 1) { failed++; console.log(`${name}: ${bytes.toFixed(1)} bytes per call`); }
  }
  // Negative control: the same loop must notice an allocating path.
  const boxed = cycle([0.25], (w) => { out.probe = C.blendHandShape(H.relaxed, H.handle_grip, w); });
  for (let i = 0; i < 2000; i++) boxed();
  if (slope(boxed, 60) < 100) { failed++; console.log('the harness missed an allocating blend'); }
  if (failed) process.exit(1);
  console.log(`0 bytes per call on ${Object.keys(jobs).length} paths`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes('--allocations')) measureAllocations();
  else await runHandTests();
}
