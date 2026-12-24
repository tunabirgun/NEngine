#!/usr/bin/env node
/**
 * NEngine Tea Choreography Suite
 *
 *   1. Tulip glass, saucer, spoon and sugar: closed solids, finite transforms, tea volume, level and tilt
 *   2. Sip, rest, stir and session in three conditions (theme, heading, stature, hand, saucer on the
 *      table or in the other hand): contact, clearance, smooth joins, arm posture, motion envelope
 *   3. Pace against the measured reach-to-drink phases; repeats differ, equal seeds do not
 *   4. Three-order seek parity
 *   5. A failing control for every gate
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { THREE, createAtelier } from '../src/core/index.js';
import * as L from '../src/library/index.js';
import * as C from '../src/characters/index.js';
import * as V from '../src/validation/index.js';

const CONDITIONS = [
  { theme: 'night_study', yaw: 0, height: 1.55, hand: 1, saucer: 'table', hands: 'articulated' },
  { theme: 'archival_paper', yaw: Math.PI / 2, height: 1.72, hand: 0, saucer: 'table', hands: 'articulated' },
  { theme: 'night_study', yaw: -0.57, height: 1.89, hand: 0, saucer: 'hand', hands: 'articulated' },
];
const DEPTH = 0.4, FPS = 60;
// A drinking arm reaches 39 +- 13 deg out at the mouth (Alt Murphy et al. 2006); the last drops and
// a tea glass on a high table bring the elbow to shoulder height.
const DRINKING_ARM = { abduction: 58, flexion: 95 };

let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const throws = (fn, pattern, message) => { assert.throws(fn, pattern, message); passed++; };
const codes = (r) => r.violations.map((v) => `${v.code}@${(v.t ?? v.frame / FPS)?.toFixed?.(2)}:${v.measured?.toFixed?.(4)}`).join(' ');

/** A guest on a chair at a desk with a service in front, turned by `yaw`. */
function scene({ theme, yaw, height, hand, saucer, hands }) {
  const K = createAtelier(theme), root = new THREE.Group(), turn = (x, z) => [x * Math.cos(yaw) + z * Math.sin(yaw), -x * Math.sin(yaw) + z * Math.cos(yaw)];
  const [cx, cz] = turn(0, -0.62), desk = L.createExecutiveDesk(K, root, { yaw: yaw + Math.PI }), chair = L.createStudyChair(K, root, { x: cx, z: cz, yaw });
  L.pairChairToDesk(chair, desk);
  // Tea kinematics and glass audits read no cloth; use simple panels for the multi-session sweep.
  const figure = C.createFigure(K, root, { height, hands, garments: 'panels', name: 'Guest' }), sitting = C.poseSitStand(figure, { seat: C.seatSpecOf(figure, chair), u: 0 });
  const [x, z] = turn(hand ? 0.12 : -0.12, 0), set = C.createTeaSet(K, root, { at: [x, desk.userData.info.topY, z], yaw: yaw + Math.PI, hand });
  const base = saucer === 'table' ? C.teaReadyPose(figure, sitting, { set, depth: DEPTH }) : sitting;
  const drinker = C.createTeaDrinker(figure, base, { set, hand, saucer, depth: DEPTH });
  return { K, root, figure, sitting, base, set, drinker, hand };
}

function testGlass() {
  for (const { theme, yaw, hand } of CONDITIONS) {
    const K = createAtelier(theme), root = new THREE.Group(), set = C.createTeaSet(K, root, { at: [0.2, 0.74, -0.1], yaw, hand });
    const solid = V.auditManifolds(root), moved = V.auditTransforms(root);
    ok(solid.ok && solid.checked >= 6, `tea set: closed solids (${theme}, ${solid.checked})`);
    ok(moved.ok, `tea set: finite transforms (${theme})`);
    const tilted = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.3);
    set.glass.userData.api.setTea(0.6 * C.TEA_CAPACITY, tilted);
    ok(V.auditManifolds(root).ok, 'tilted tea stays a closed solid');
    ok(set.glass.userData.info.tea.highest < C.TEA_GLASS.height, 'tilted tea stays under the lip');
  }
  ok(C.TEA_CAPACITY > 100e-6 && C.TEA_CAPACITY < 130e-6, `a small tulip glass holds 100 to 130 ml (${(C.TEA_CAPACITY * 1e6).toFixed(0)})`);
  let last = -1;
  for (const fill of [0.9, 0.7, 0.5, 0.3, 0.1]) {
    const volume = fill * C.TEA_CAPACITY, tilt = C.teaTiltFor(volume);
    ok(tilt > last, `an emptier glass tilts further (${fill})`);
    ok(Math.abs(C.teaVolumeAt(C.teaLevelFor(volume, tilt), tilt) - volume) < 1e-8, `tilting keeps the volume (${fill})`);
    last = tilt;
  }
}

function auditPlan(s, plan, label) {
  const tea = C.auditTeaPlan(plan), end = Math.round(plan.duration * FPS);
  ok(tea.ok, `${label}: contact, clearance and smooth joins (${codes(tea)})`);
  const env = V.auditMotionEnvelope(s.figure, (f) => plan.at(f / FPS), 0, end, { fps: FPS });
  ok(env.ok, `${label}: motion envelope (${codes(env)})`);
  const arm = C.auditArmPosture(s.figure, (f) => plan.at(f / FPS), 0, end, { step: 4, hands: [s.hand], limits: DRINKING_ARM });
  ok(arm.ok, `${label}: arm posture (${codes(arm)})`);
}

function testChoreography(s, { saucer, height }) {
  const o = { drinker: s.drinker }, at = `${height} m, ${s.hand ? 'left' : 'right'}, saucer ${saucer === 'hand' ? 'in hand' : 'on the table'}`;
  auditPlan(s, C.planTeaSip(s.figure, s.base, o), `sip, ${at}`);
  auditPlan(s, C.planTeaSip(s.figure, s.base, { ...o, volume: 0.17 * C.TEA_CAPACITY, seed: 3 }), `last sip, ${at}`);
  auditPlan(s, C.planTeaSip(s.figure, s.base, { ...o, from: 'saucer', to: 'chest', blow: 1, test: true, seed: 4 }), `first cautious sip, ${at}`);
  auditPlan(s, C.planTeaSip(s.figure, s.base, { ...o, from: 'chest', to: 'saucer', seed: 5 }), `sip from the chest, ${at}`);
  if (saucer === 'table') auditPlan(s, C.planTeaStir(s.figure, s.base, o), `sugar and stirring, ${at}`);
  else throws(() => C.planTeaStir(s.figure, s.base, o), /saucer on the table/, 'stirring over a held saucer is refused');
}

const speedAt = (plan, hand, t) => { const e = 1 / 480, a = plan.at(t - e).hands[hand].pos.slice(), b = plan.at(t + e).hands[hand].pos; return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / (2 * e); };

function testPace(s) {
  const plan = C.planTeaSip(s.figure, s.base, { drinker: s.drinker }), ev = Object.fromEntries(plan.events.map((e) => [e.type, e])), h = s.hand;
  const order = ['reach', 'grasp', 'lift', 'contact', 'drink', 'swallow', 'lower', 'land', 'release'];
  ok(order.every((k, i) => i === 0 || ev[k].t > ev[order[i - 1]].t), `phases come in order (${order.map((k) => ev[k].t.toFixed(1)).join(' ')})`);
  ok(ev.reach.t >= 0.3 && ev.reach.t <= 0.9, `the eyes lead the hand by about half a second (${ev.reach.t.toFixed(2)} s)`);
  const reach = ev.grasp.t - ev.reach.t, peak = { v: 0, t: 0 }, carried = { v: 0 };
  for (let t = ev.reach.t; t < ev.grasp.t; t += 1 / 120) { const v = speedAt(plan, h, t); if (v > peak.v) { peak.v = v; peak.t = t; } }
  for (let t = ev.lift.t; t < ev.contact.t; t += 1 / 120) carried.v = Math.max(carried.v, speedAt(plan, h, t));
  ok(reach >= 1.1 && reach <= 2.4, `reach and grasp take 1.1 to 2.4 s (${reach.toFixed(2)})`);
  const share = (peak.t - ev.reach.t) / reach;
  ok(share > 0.24 && share < 0.46, `the reach is fastest in its first half (${(100 * share).toFixed(0)}%)`);
  ok(peak.v > 0.2 && peak.v < 0.8, `an unhurried reach (${peak.v.toFixed(2)} m/s)`);
  ok(carried.v < 0.62, `a full glass travels slower than the empty hand may (${carried.v.toFixed(2)} m/s)`);
  ok(ev.drink.duration >= 0.8 && ev.drink.duration <= 1.3, `a sip is held for about a second (${ev.drink.duration.toFixed(2)})`);
  ok(ev.release.t - ev.land.t >= 0.2, 'the hand rests before it lets go');
  ok(speedAt(plan, h, ev.land.t - 0.1) < 0.06, 'the glass lands softly');
  const level = C.planTeaSip(s.figure, s.base, { drinker: s.drinker, seed: 1 }), other = C.planTeaSip(s.figure, s.base, { drinker: s.drinker, seed: 2 });
  ok(level.duration === plan.duration && Math.abs(other.duration - plan.duration) > 0.02, 'equal seeds repeat, other seeds vary');
  const near = C.planTeaSip(s.figure, s.base, { drinker: s.drinker, volume: 0.2 * C.TEA_CAPACITY });
  ok(near.info.tilt > plan.info.tilt + 0.3, 'the tilt follows the tea that is left');
  const session = C.planTeaSession(s.figure, s.base, { drinker: s.drinker, sips: 2, hold: true });
  ok(session.duration > 40 && session.duration < 90, `sugar, stirring and three sips take their time (${session.duration.toFixed(0)} s)`);
  let gap = 0;
  for (let t = 1 / 120; t < session.duration; t += 1 / 120) gap = Math.max(gap, speedAt(session, h, t));
  ok(gap < 0.95, `no jump where plans join (${gap.toFixed(2)} m/s)`);
  ok(session.info.volume < s.set.glass.userData.info.volume, 'the glass empties');
}

function testSeek(s) {
  const plan = C.planTeaSip(s.figure, s.base, { drinker: s.drinker }), frames = Array.from({ length: 13 }, (_, i) => i);
  const run = (order) => { const out = []; for (const i of order) { plan.apply((i / 12) * plan.duration); out[i] = `${V.poseSignature?.(s.figure.pose) ?? ''}${V.computeSceneSignature(s.root)}`; } return out; };
  const forward = run(frames);
  assert.deepEqual(run(frames.slice().reverse()), forward); passed++;
  assert.deepEqual(run(V.shuffled(frames, 1729)), forward); passed++;
  ok(new Set(forward).size >= 10, 'the scene changes over the sip');
}

function testControls(s) {
  const plan = C.planTeaSip(s.figure, s.base, { drinker: s.drinker }), glass = s.set.glass, h = s.hand, ev = Object.fromEntries(plan.events.map((e) => [e.type, e])), mid = ev.drink.t + 0.3;
  const caught = (code, label, observe, p = plan) => { const r = C.auditTeaPlan(p, observe ? { observe } : {}); ok(r.violations.some((v) => v.code === code), `control: ${label} raises ${code} (${codes(r)})`); };
  const spoil = (from, to, fn) => (t) => { plan.apply(t); if (t >= from && t <= to) fn(t); };
  caught('RIM_OFF_MOUTH', 'a glass 10 mm short of the lips', spoil(mid - 0.2, mid + 0.2, () => { glass.position.y -= 0.01; }));
  caught('FINGER_OFF_GLASS', 'a glass 8 mm out of the fingers', spoil(ev.lift.t, ev.contact.t, () => { glass.position.x += 0.008; }));
  caught('FINGER_ON_HOT_BELLY', 'a hand 25 mm lower on the glass', spoil(ev.lift.t, ev.contact.t, () => { glass.position.y += 0.025; }));
  caught('FREE_FINGER_TOUCHES', 'a ring finger closed onto the glass', (t) => {
    plan.apply(t);
    if (t < ev.lift.t || t > ev.contact.t) return;
    const pose = C.clonePose(plan.at(t)), joints = Float64Array.from(pose.hands[h].shape.joints);
    for (const [j, a] of [[12, 0.75], [14, 0.7], [15, 0.4]]) joints[j] += a;
    pose.hands[h].shape = C.handShapeFromJoints(joints, pose.hands[h].shape.contact);
    s.figure.applyPose(pose);
  });
  caught('GLASS_OFF_SAUCER', 'a glass 4 mm beside its place', spoil(0, ev.reach.t, () => { glass.position.x += 0.004; }));
  const lean = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.5);
  caught('GLASS_NOT_LEVEL', 'a glass carried askew', spoil(ev.lift.t + 0.4, ev.lift.t + 1.2, () => { glass.quaternion.multiply(lean); }));
  caught('TEA_OVER_RIM', 'a full glass tilted by 29 deg', spoil(ev.lift.t, ev.contact.t, () => { glass.userData.api.setTea(0.9 * C.TEA_CAPACITY, lean); }));
  // The same path at an even pace, and with a five-point stroke that stops with a step in jerk.
  const restroke = (ease) => ({ ...plan, at(t) {
    const g = plan.segments[h].findLast((x) => x.t0 <= t) ?? plan.segments[h][0], u = Math.min(1, (t - g.t0) / Math.max(1e-6, g.t1 - g.t0));
    const a = plan.at(g.t0).hands[h].pos.slice(), b = plan.at(g.t1 - 1e-6).hands[h].pos.slice(), pose = plan.at(t), w = ease(u);
    for (let i = 0; i < 3; i++) pose.hands[h].pos[i] = a[i] + (b[i] - a[i]) * w;
    return pose;
  } });
  caught('HAND_ACCEL', 'constant speed between keys', null, restroke((u) => u));
  caught('JERK_STEP', 'a stroke that ends with a step in jerk', null, restroke((u) => u * u * u * (10 + u * (6 * u - 15))));
  caught('HAND_SPEED', 'the sip at three times its pace', null, { ...plan, duration: plan.duration / 3, at: (t) => plan.at(3 * t), propAt: (o, t, p, q) => plan.propAt(o, 3 * t, p, q), segments: plan.segments.map((list) => list.map((g) => ({ ...g, t0: g.t0 / 3, t1: g.t1 / 3 }))) });
  // Hands that start in the lap come up through the table.
  const lap = C.createTeaDrinker(s.figure, s.sitting, { set: s.set, hand: h, depth: DEPTH });
  caught('ARM_IN_TABLE', 'a reach from under the table', null, C.planTeaSip(s.figure, s.sitting, { drinker: lap }));
  caught('HAND_IN_SERVICE', 'a hand 30 mm too low', (t) => { const pose = C.clonePose(plan.at(t)); pose.hands[h].pos[1] -= 0.03; plan.apply(t); s.figure.applyPose(pose); });
  const winged = C.clonePose(plan.at(mid));
  winged.hands[h].swivel = -1.7; winged.hands[h].floor = null;
  const arm = C.auditArmPosture(s.figure, () => winged, 0, 0, { hands: [h], limits: DRINKING_ARM });
  ok(arm.violations.some((v) => v.code === 'ELBOW_FLEXION'), `control: an elbow above the shoulder is caught (${codes(arm)})`);
  s.figure.applyPose(winged);
  const aside = C.clonePose(winged), sh = s.figure.state.hands[h].shoulder, out = h ? 1 : -1, yaw = s.base.root.yaw;
  aside.hands[h].pos = [sh.x + 0.5 * out * Math.cos(yaw), sh.y - 0.1, sh.z - 0.5 * out * Math.sin(yaw)];
  const wide = C.auditArmPosture(s.figure, () => aside, 0, 0, { hands: [h], limits: DRINKING_ARM });
  ok(wide.violations.some((v) => v.code === 'ELBOW_ABDUCTION'), `control: an arm held out sideways is caught (${codes(wide)})`);
  winged.hands[h].swivel = 1.2;
  const crossed = C.auditArmPosture(s.figure, () => winged, 0, 0, { hands: [h], limits: DRINKING_ARM });
  ok(crossed.violations.some((v) => v.code === 'ELBOW_INSIDE_OUT'), `control: an elbow over the chest is caught (${codes(crossed)})`);
  throws(() => C.createTeaDrinker(s.figure, s.base, { set: C.createTeaSet(s.K, s.root, { at: [3, 0.7, 3] }), hand: h }), /out of reach/, 'a service out of reach is refused');
  throws(() => C.createTeaDrinker(s.figure, s.base, { set: s.set, saucer: 'lap' }), /saucer must be/, 'unknown saucer place is refused');
}

function testHeldSaucerControl(s) {
  const plan = C.planTeaSip(s.figure, s.base, { drinker: s.drinker }), h = s.hand, other = 1 - h;
  const r = C.auditTeaPlan(plan, { observe(t) { const pose = C.clonePose(plan.at(t)); plan.apply(t); if (t < 0.4) { pose.hands[h].pos = pose.hands[other].pos.slice(); s.figure.applyPose(pose); } } });
  ok(r.violations.some((v) => v.code === 'HANDS_OVERLAP'), `control: one hand inside the other is caught (${codes(r)})`);
}

export async function runTeaTests() {
  passed = 0;
  testGlass();
  const scenes = CONDITIONS.map(scene);
  scenes.forEach((s, i) => testChoreography(s, CONDITIONS[i]));
  testPace(scenes[1]);
  testSeek(scenes[1]);
  testControls(scenes[1]);
  testHeldSaucerControl(scenes[2]);
  console.log(`Tea choreography passed (${passed} checks, 3-condition sweep).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runTeaTests();
