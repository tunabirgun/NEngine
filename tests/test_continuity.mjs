#!/usr/bin/env node
/**
 * NEngine Audit Proof & Motion Continuity Suite
 *
 *   1. The helper: counts, zero counts, planted faults that are found and that are missed
 *   2. Existing audits fail when they looked at nothing, and find a planted fault
 *   3. Hand flips, darting limbs, and cut-off layers at 3 statures, both hand styles, and 3 frame
 *      rates: real movements pass, and every planted fault is found, the loop join included
 *
 * Run: node tests/test_continuity.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { THREE } from '../src/core/three.js';
import { createAtelier } from '../src/core/atelier.js';
import { glide } from '../src/core/math.js';
import * as C from '../src/characters/index.js';
import * as V from '../src/validation/index.js';
import { auditMix } from '../src/audio/index.js';

const CONDITIONS = [
  { height: 1.55, yaw: 0, hand: 0, fps: 60 },
  { height: 1.72, yaw: 0.7, hand: 1, fps: 30 },
  { height: 1.89, yaw: -1.9, hand: 0, fps: 24 },
];
const STYLES = ['mitt', 'articulated'];

let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const same = (a, b, message) => { assert.deepEqual(a, b, message); passed++; };
const throws = (fn, kind, message) => { assert.throws(fn, kind, message); passed++; };
const codes = (report) => [...new Set(report.violations.map((v) => v.code))].sort();
const says = (report) => report.violations.slice(0, 3).map((v) => v.message ?? v.code).join(' | ');

// ── 1. The helper ────────────────────────────────────────────────────────────

function testProof() {
  const fine = { ok: true, violations: [], metrics: { a: 1 } };
  const counted = V.withChecked(fine, { hands: 2, steps: 90 });
  ok(counted.ok && counted.metrics.a === 1, 'a report keeps its own fields');
  same(counted.checked, { hands: 2, steps: 90 }, 'and says what it looked at');
  same(V.withChecked(fine, 7).checked, { items: 7 }, 'a bare number counts items');
  same(fine, { ok: true, violations: [], metrics: { a: 1 } }, 'the given report is not changed');
  for (const nothing of [0, { hands: 2, steps: 0 }, {}, { hands: NaN }]) {
    const r = V.withChecked(fine, nothing, { name: 'check' });
    ok(!r.ok && codes(r)[0] === 'NOTHING_CHECKED', 'nothing looked at is a failure');
  }
  ok(V.withChecked(fine, { hands: 2, steps: 0 }, { name: 'check' }).violations[0].message.includes('no steps'), 'and it names what was missing');
  ok(!V.withChecked({ ok: false, violations: [] }, 3).ok, 'a failed report stays failed');
  for (const wrong of [undefined, null, 'many']) throws(() => V.withChecked(fine, wrong), TypeError, 'a count is required');

  // An audit of numbers that must stay under ten, and one that has gone blind.
  const list = [1, 2, 3];
  const audit = (blind) => () => {
    const violations = blind ? [] : list.filter((x) => x >= 10).map((x) => ({ code: 'TOO_LARGE', message: `${x}` }));
    return V.withChecked({ ok: !violations.length, violations }, list.length);
  };
  const plant = () => { list.push(99); return () => list.pop(); };
  const faults = [{ name: 'a large number', code: 'TOO_LARGE', plant }];
  const proved = V.proveAudit(audit(false), faults);
  ok(proved.ok && proved.planted[0].found, 'a planted fault is found');
  same(list, [1, 2, 3], 'and taken out again');
  const blind = V.proveAudit(audit(true), faults, { name: 'blind' });
  same(codes(blind), ['PLANTED_FAULT_MISSED'], 'an audit that misses it fails');
  ok(blind.violations[0].message.includes('a large number'), 'and names the fault');
  ok(!V.proveAudit(audit(false), [{ name: 'other', code: 'ANOTHER_CODE', plant }]).ok, 'the fault has to be found under its own code');
  ok(V.proveAudit(audit(false), [{ name: 'any', plant }]).ok, 'without a code any new violation counts');
  list.push(50);
  const already = V.proveAudit(audit(false), faults);
  ok(!already.ok && already.planted[0].found, 'a real violation does not hide the planted one');
  ok(!V.proveAudit(audit(false), [{ name: 'nothing', code: 'TOO_LARGE', plant: () => () => {} }]).planted[0].found, 'nor does it stand in for it');
  list.pop();
  same(codes(V.proveAudit(() => ({ ok: true, violations: [] }), [{ name: 'f', run: () => ({ ok: false, violations: [{ code: 'X' }] }) }])), ['NOTHING_CHECKED'], 'an audit has to say what it looked at');
  let repaired = false;
  throws(() => V.proveAudit((() => { let n = 0; return () => { if (n++) throw new Error('broken'); return audit(false)(); }; })(), [{ name: 'f', plant: () => () => { repaired = true; } }]), /broken/, 'an error passes through');
  ok(repaired, 'after the scene was repaired');
  throws(() => V.proveAudit(audit(false), []), RangeError, 'no fault, no proof');
  throws(() => V.proveAudit(audit(false), [{ name: 'f' }]), TypeError, 'a fault needs a way in');
  throws(() => V.proveAudit(async () => fine, faults), TypeError, 'promises are not reports');
  same(V.PROOF_VIOLATION_CODES, ['NOTHING_CHECKED', 'PLANTED_FAULT_MISSED']);
}

// ── 2. Audits that were there before ─────────────────────────────────────────

function testExisting() {
  for (const [i, c] of CONDITIONS.entries()) {
    const K = createAtelier(['night_study', 'archival_paper', 'night_study'][i]);
    const root = new THREE.Group();
    root.rotation.y = c.yaw;
    root.scale.setScalar(c.height / 1.72);

    const board = K.box(root, K.m.oak, 0, 0.5, 0, 0.6, 0.04, 0.4);
    const cup = K.box(root, K.m.brass, 0, 0.57, 0, 0.08, 0.1, 0.08);
    const overlap = V.proveAudit(() => V.auditOverlaps({ board, cup }), [{
      name: 'a cup sunk into the board', code: 'PASS_THROUGH', plant: () => { cup.position.y -= 0.02; return () => { cup.position.y += 0.02; }; },
    }]);
    ok(overlap.ok, says(overlap));
    same(overlap.checked, { board: 1, cup: 1 });
    ok(says(V.auditOverlaps({ board, cup: new THREE.Group() })).includes('no cup'), 'a name without a mesh fails the audit');

    const lid = K.group(root, 0, 1, 0);
    K.box(lid, K.m.oak, 0, 0, 0, 0.3, 0.02, 0.3);
    const turning = [() => { lid.position.y = 1; }, () => { lid.position.y = 1.2; }];
    const moving = V.proveAudit(() => V.auditMovingParts(root, { poses: turning }), [{
      name: 'a lid that closes through the cup', code: 'PASS_THROUGH', run: () => V.auditMovingParts(root, { poses: [turning[0], () => { lid.position.y = 0.6; }] }),
    }]);
    ok(moving.ok && moving.checked['moving members'] === 1, says(moving));
    ok(says(V.auditMovingParts(root, { poses: [() => {}, () => {}] })).includes('no moving members'), 'poses that move nothing fail the audit');
    ok(says(V.auditLooseParts(new THREE.Group(), { id: 'empty' })).includes('no pieces'), 'an object without a mesh fails the audit');
    ok(says(V.auditConnections(root)).includes('no lines'), 'a scene without a declared line fails the audit');

    const cue = { id: 'talk', level: 'voice_normal', start: 1, duration: 2, distance: 3 + i, speech: true, languageCode: 'en' };
    const mix = V.proveAudit(() => auditMix([cue], { duration: 10 }), [{ name: 'a voice 9 dB too loud', code: 'LEVEL_WRONG', run: () => auditMix([{ ...cue, lufs: -12 }], { duration: 10 }) }]);
    ok(mix.ok && mix.checked.cues === 1, says(mix));
    same(codes(auditMix([], { duration: 10 })), ['NOTHING_CHECKED'], 'an empty mix fails the audit');
  }
}

// ── 3. Continuity ────────────────────────────────────────────────────────────

function person(c, style) {
  const figure = C.createFigure(createAtelier(), new THREE.Group(), { name: 'Figure', height: c.height, hands: style, coat: 'shirt' });
  return { figure, base: figure.restPose({ x: 0.2, y: 0, z: -0.1, yaw: c.yaw }) };
}

/** A reach out, a hold, and the way back, with rests between; `edit` changes the pose of a frame. */
function reaching(c, { figure, base }, edit = () => {}) {
  const from = base.hands[c.hand].pos;
  const ahead = [Math.sin(c.yaw) * 0.22, 0.24, Math.cos(c.yaw) * 0.22];
  const target = from.map((x, i) => x + ahead[i]);
  const T = C.motionDuration('poseReachAndGrasp', { distance: 0.33 }).seconds;
  const seconds = 2 * T + 1.5;
  const at = (frame) => {
    const t = frame / c.fps;
    const u = t < T + 0.5 ? Math.min(1, Math.max(0, (t - 0.5) / T)) : 1 - Math.min(1, Math.max(0, (t - T - 1) / T));
    const pose = C.clonePose(C.poseReachAndGrasp(figure, base, { hand: c.hand, target, u }));
    edit(pose, frame);
    return pose;
  };
  return { at, end: Math.round(seconds * c.fps) };
}

function testFlips() {
  for (const style of STYLES) for (const c of CONDITIONS) {
    const p = person(c, style);
    const label = `${style} ${c.height} m at ${c.fps} frames`;
    const clean = reaching(c, p);
    const run = (edit, opts = {}) => { const m = reaching(c, p, edit); return V.auditHandFlips(p.figure, m.at, 0, m.end, { fps: c.fps, ...opts }); };
    const mid = Math.round(clean.end / 2);
    const other = 1 - c.hand;
    const grip = (pose) => { pose.hands[other].shape = 'fist'; };
    const turn = (pose) => { pose.hands[other].roll = (pose.hands[other].roll ?? 0) + 1.34; };
    const proved = V.proveAudit(() => run(), [
      { name: 'a grip that closes within one frame', code: 'GRIP_FLIP', run: () => run((pose, f) => { if (f >= mid) grip(pose); }) },
      { name: 'a grip that closes for one frame only', code: 'GRIP_FLIP', run: () => run((pose, f) => { if (f === mid) grip(pose); }) },
      { name: 'a hand turned by 77 degrees within one frame', code: 'HAND_TURN_FLIP', run: () => run((pose, f) => { if (f >= mid) turn(pose); }) },
      { name: 'a grip that changes across the loop join', code: 'GRIP_FLIP', run: () => run((pose, f) => { if (f > mid) grip(pose); else if (f > mid - c.fps / 2) pose.hands[other].shape = C.blendHandShape(pose.hands[other].shape, 'fist', glide(mid - c.fps / 2, mid, f)); }, { loop: true }) },
    ]);
    ok(proved.ok, `${label}: ${says(proved)}`);
    ok(proved.checked.hands === 2 && proved.checked.steps === 2 * clean.end, `${label}: every step of both hands is looked at`);
    const looped = run(() => {}, { loop: true });
    ok(looped.ok && looped.checked.steps === 2 * clean.end, `${label}: ${says(looped)}`);
    const hit = run((pose, f) => { if (f >= mid) grip(pose); }).violations;
    ok(hit.length === 1 && hit[0].frame === mid && hit[0].side === (other ? 'left' : 'right') && !hit[0].blip, `${label}: named once, with its frame and side`);
    ok(run((pose, f) => { if (f === mid) grip(pose); }).violations.every((v) => v.blip), `${label}: a change for one frame is called that`);
    ok(run((pose, f) => { if (f >= mid) grip(pose); }, { cuts: [mid] }).ok, `${label}: a change of shot is no flip`);
    const behind = (hideFrom, hideTo) => run((pose, f) => { p.figure.root.visible = f < hideFrom || f >= hideTo; if (f >= mid) grip(pose); });
    ok(behind(mid - 3, mid + 3).ok, `${label}: a grip changed while the figure is out of sight passes`);
    ok(behind(mid - 6, mid).ok && !behind(mid - 6, mid - 1).ok, `${label}: up to the frame in which it is seen again`);
    same(codes(behind(0, Infinity)), ['NOTHING_CHECKED'], `${label}: a figure never seen was never checked`);
    p.figure.root.visible = true;
    const eased = run((pose, f) => { pose.hands[other].shape = C.blendHandShape(pose.hands[other].shape, 'fist', glide(mid, mid + 0.4 * c.fps, f)); });
    ok(eased.ok, `${label}: the same grip closed in 0.4 s passes: ${says(eased)}`);
  }
  throws(() => V.auditHandFlips([], () => {}, 10, 10), RangeError, 'an empty range is refused');
  same(codes(V.auditHandFlips([], () => {}, 0, 10)), ['NOTHING_CHECKED'], 'no figure, no pass');
  same(codes(V.auditHandFlips({}, () => {}, 0, 10)), ['NOTHING_CHECKED'], 'empty map, no pass');

  // Map { name: figure } and list [figure, ...] produce identical reports, clean and faulty.
  {
    const K = createAtelier();
    const root = new THREE.Group();
    const ada = C.createFigure(K, root, { name: 'Ada', height: 1.70, hands: 'articulated', coat: 'shirt', garments: 'continuous' });
    const ben = C.createFigure(K, root, { name: 'Ben', height: 1.78, hands: 'articulated', coat: 'shirt', garments: 'continuous' });
    const baseA = ada.restPose({ x: -0.4, y: 0, z: 0, yaw: 0 });
    const baseB = ben.restPose({ x: 0.4, y: 0, z: 0, yaw: 0 });
    const evalBoth = (flip) => (f) => {
      const pA = C.clonePose(baseA);
      const pB = C.clonePose(baseB);
      const w = Math.sin((Math.PI * f) / 60) * 0.08;
      pA.hands[0].pos[1] += w;
      pB.hands[1].pos[1] += w;
      if (flip && f >= 30) pA.hands[0].shape = 'fist';
      ada.applyPose(pA);
      ben.applyPose(pB);
    };
    for (const flip of [false, true]) {
      const byList = V.auditHandFlips([ada, ben], evalBoth(flip), 0, 60);
      const byMap = V.auditHandFlips({ Ada: ada, Ben: ben }, evalBoth(flip), 0, 60);
      same(JSON.stringify(byMap), JSON.stringify(byList), `auditHandFlips map equals list (flip=${flip})`);
      ok(byMap.ok === !flip, `map flip=${flip} verdict`);
    }

    // Resting cloth produces byte-identical report, drapes once on moving parts, and leaves cloth equal to posing last frame anew.
    const figs = [ada, ben];
    const snap = (fig) => fig.garments.parts.map((part) => Float32Array.from(part.geometry.attributes.position.array));
    const partVersions = () => figs.map((fig) => fig.garments.parts.map((part) => part.geometry.attributes.position.version));
    evalBoth(false)(30); // start from a mid-wave pose distinct from f=60 so the final drape writes moved vertices once
    const vBefore = partVersions();
    const rested = V.auditHandFlips({ Ada: ada, Ben: ben }, evalBoth(false), 0, 60);
    const vAfter = partVersions();
    same(
      vAfter.map((vers, i) => Math.max(...vers.map((v, p) => v - vBefore[i][p]))),
      [1, 1],
      'auditHandFlips drapes each figure once',
    );
    const clothAfterAudit = figs.map(snap);
    evalBoth(false)(60);
    same(clothAfterAudit, figs.map(snap), 'cloth after auditHandFlips matches posing last frame anew');
    const orig = figs.map((fig) => fig.garments.rest);
    figs.forEach((fig) => { fig.garments.rest = (w) => w(); });
    let draped;
    try { draped = V.auditHandFlips({ Ada: ada, Ben: ben }, evalBoth(false), 0, 60); } finally { figs.forEach((fig, i) => { fig.garments.rest = orig[i]; }); }
    same(JSON.stringify(rested), JSON.stringify(draped), 'auditHandFlips report byte-identical with and without resting');
  }
}

const outAndBack = (t, at, seconds) => (t <= at || t >= at + seconds ? 0 : Math.sin((Math.PI * (t - at)) / seconds) ** 2);

function testDarts() {
  for (const [i, c] of CONDITIONS.entries()) {
    const { figure, base } = person(c, 'mitt');
    const total = 6;
    const record = (edit) => V.recordTalk({ A: figure }, (f) => { const pose = C.clonePose(base); edit(pose, f / c.fps); figure.applyPose(pose); }, 0, total * c.fps, { fps: c.fps });
    const run = (edit, opts = {}) => V.auditDarts(record(edit), opts);
    // A knee that snaps while the foot stays where it is, written into the recording itself.
    const knee = (at, seconds, reach = 0.16, step = 0) => { const r = record(() => {}); r.rows.A.forEach((row, f) => { row.knees[c.hand][2] += reach * outAndBack(f / c.fps, at, seconds); row.feet[c.hand][0] += step * glide(at, at + seconds, f / c.fps); }); return V.auditDarts(r); };
    const forward = (pos, d) => { pos[0] += Math.sin(c.yaw) * d; pos[2] += Math.cos(c.yaw) * d; };
    const foot = (at, seconds, reach = 0.09) => (pose, t) => { const w = outAndBack(t, at, seconds); forward(pose.feet[c.hand].pos, reach * w); pose.feet[c.hand].pos[1] += reach * w / 3; };
    const hand = (at, seconds, reach = 0.12) => (pose, t) => forward(pose.hands[c.hand].pos, reach * outAndBack(t, at, seconds));
    const proved = V.proveAudit(() => run(() => {}), [
      { name: 'a leg that darts out in a long rest', code: 'DART', run: () => run(foot(2.5, 0.35)) },
      { name: 'an arm that darts out in a long rest', code: 'DART', run: () => run(hand(2.5, 0.3)) },
      { name: 'a knee that snaps', code: 'DART', run: () => knee(2.5, 0.35) },
      { name: 'a dart across the loop join', code: 'DART', run: () => run((pose, t) => { foot(-0.17, 0.35)(pose, t); foot(total - 0.17, 0.35)(pose, t); }, { loop: true }) },
    ]);
    ok(proved.ok, `${c.height} m: ${says(proved)}`);
    const fresh = (rest) => run((pose, t) => { pose.feet[c.hand].pos[1] += 0.1 * (1 - glide(2, 2.5, t)); foot(2.5 + rest, 0.35, 0.25)(pose, t); });
    ok(!fresh(0.1).ok, `${c.height} m: a foot only just put down that darts is caught`);
    const hidden = run((pose, t) => { figure.root.visible = t < 2 || t > 3.4; foot(2.5, 0.35)(pose, t); });
    figure.root.visible = true;
    ok(hidden.ok, `${c.height} m: out of sight it does not matter`);
    const three = run((pose, t) => { for (const at of [1, 2.5, 4]) foot(at, 0.35)(pose, t); });
    ok(three.violations.length === 3 && three.violations[0].limb === (c.hand ? 'left foot' : 'right foot'), `${c.height} m: every dart is named once: ${says(three)}`);
    const v = three.violations[0];
    ok(knee(2.5, 0.35, 0.06).ok, 'a knee that gives a little is none');
    ok(knee(2.5, 0.35, 0.16, 0.06).ok, 'a knee that bends for a small step is none');
    ok(v.from <= v.frame && v.frame <= v.to && Math.abs(v.frame / c.fps - 1.175) < 0.1, 'with the frames it lies between');
    ok(run(foot(2, 0.9)).ok, 'the same way in 0.9 s is a movement');
    ok(run(foot(2.5, 0.35, 0.02)).ok, 'two centimetres are a small shift');
    ok(run((pose, t) => { hand(2.5, 0.35)(pose, t); pose.hips.dx += 0.05 * glide(2.2, 3.4, t); }).ok, 'with the trunk in motion it belongs to the whole body');
    ok(run((pose, t) => { for (let k = 0; k < 4; k++) hand(2 + 0.3 * k, 0.3)(pose, t); }).ok, 'four strokes in a row are knocking');
    ok(run(hand(2.5, 0.3), { allow: [{ start: 2.4 * c.fps, end: 3 * c.fps, limb: c.hand ? 'left hand' : 'right hand' }] }).ok, 'a wanted stroke can be allowed');
    ok(!run(hand(2.5, 0.3), { allow: [{ start: 2.4 * c.fps, end: 3 * c.fps, limb: 'left foot' }] }).ok, 'for that limb only');
    const idle = V.auditDarts(V.recordTalk({ A: figure }, (f) => figure.applyPose(C.poseStandingIdle(figure, base, f / c.fps, { seed: i, loopPeriod: 20 })), 0, 20 * c.fps, { fps: c.fps }), { loop: true });
    ok(idle.ok, `a living rest has no darts: ${says(idle)}`);
  }
}

/** The helper reads the reports of audits that count for themselves. */
function testOthers() {
  const K = createAtelier();
  const figure = C.createFigure(K, new THREE.Group(), { name: 'Head', height: 1.72, coat: 'shirt' });
  figure.applyPose(figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 }));
  C.dressHair(K, figure, { model: 'ponytail', seed: 3 });
  const tail = figure.hair.meshes.find((m) => /length$/.test(m.name)).geometry;
  const report = V.proveAudit(() => V.auditHair(figure, {}), [{
    name: 'a tail pushed into the head', code: 'IN_HEAD', plant: () => { tail.translate(0, -0.02, 0.11); return () => tail.translate(0, 0.02, -0.11); },
  }], { name: 'hair' });
  ok(report.ok && report.planted[0].found, `the hair audit: ${report.violations.map((v) => v.code).join(', ')}`);
  same(codes(V.proveAudit(() => ({ ok: true, faults: [], checks: { head: { tested: 0 } } }), [{ name: 'f', run: () => ({ ok: false, faults: [{ code: 'X' }] }) }])), ['NOTHING_CHECKED'], 'its zero counts too');
}

function testLayers() {
  for (const c of CONDITIONS) {
    const { base } = person(c, 'mitt');
    const swell = (t, end) => glide(1, 1.4, t) * (1 - glide(end - 0.8, end, t));
    // A nod and a lift of the hand laid over a pose; the fade needs until `end`.
    const nod = (end) => (t) => {
      const pose = C.clonePose(base);
      pose.head.pitch = (pose.head.pitch ?? 0) + 0.12 * swell(t, end);
      pose.hands[c.hand].pos[1] += 0.06 * swell(t, end);
      return V.poseOffsets(base, pose);
    };
    const layer = (over) => ({ name: 'nod', start: 1, end: 3, value: nod(3), ...over });
    const run = (over) => V.auditLayerEnds([layer(over), { name: 'breath', start: 0, end: 4, value: (t) => 0.004 * Math.sin((Math.PI * t) / 4) ** 2 }], { fps: c.fps });
    const proved = V.proveAudit(() => run({}), [
      { name: 'a fade that is cut off', code: 'LAYER_CUT_OFF', run: () => run({ value: nod(3.4) }) },
      { name: 'a layer that starts in the middle', code: 'LAYER_POPS_IN', run: () => run({ start: 1.2 }) },
      { name: 'a value that is not a number', code: 'NON_FINITE_LAYER', run: () => run({ value: (t) => (t > 2 ? NaN : 0) }) },
    ]);
    ok(proved.ok, `${c.fps} frames: ${says(proved)}`);
    ok(proved.checked.layers === 2 && proved.checked.samples > 6 * c.fps, 'both layers are read on every frame');
    ok(Math.abs(proved.peaks.nod - 0.12) < 1e-9, 'the largest offset is the nod');
    const late = run({ value: nod(3.1) });
    ok(!late.ok && late.violations[0].time === 3 && /cut off at/.test(says(late)), 'a tenth of a second is enough to be caught');
    ok(run({ value: nod(3.1), visible: 0.01 }).ok, 'unless what is left is too small to be seen');
    same(V.poseOffsets(base, base).filter((x) => x !== 0), [], 'a pose differs from itself by nothing');
  }
  same(codes(V.auditLayerEnds([])), ['NOTHING_CHECKED'], 'no layer, no pass');
  throws(() => V.auditLayerEnds([{ name: 'x', start: 1, end: 1, value: () => 0 }]), RangeError, 'a window has a length');
}

export function runContinuityTests() {
  passed = 0;
  testProof();
  testExisting();
  testFlips();
  testDarts();
  testLayers();
  testOthers();
  console.log(`Audit proof and motion continuity passed (${passed} checks, 3 statures, 2 hand styles, 3 frame rates).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) runContinuityTests();
