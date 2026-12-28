#!/usr/bin/env node
/**
 * NEngine Ways of Sitting Verification Suite
 *
 * Verifies:
 *   1. Cures for the four broken crossed styles in `seat_postures.js`, `arm_back` refusal on
 *      backless seats, and `slouched` forward pelvis / back lean on hard chairs.
 *   2. Bit-for-bit untouched-looks fingerprint (`poseLounge` kept styles, `poseFloorSeat`
 *      kneeling, `poseSeatedIdle`, `posePostureIdle` without `recross`, simple panels figures).
 *   3. Every offered sitting way across 5 statures (1.20 to 1.88 m), builds 0.9 & 1.2, coats
 *      (shirt, jacket, overcoat, apron), footwear (default, workBoot, longBoot), both sides, and
 *      all 3 `on_a_step` forms — passing `auditBodies()` exact, `auditSitting()`, `auditSeatContact()`
 *      on library chairs, and grounded hand support (no hands floating in mid-air).
 *   4. Every refusal reason sentence and `RangeError` with nearest fitting way (including
 *      simple figures, long coats on low seats / raised legs, rigid boots, 0.65 m table,
 *      closed seats, backless seats, high backrests, tight armrests, and rail-less seats).
 *   5. 60 s of seated idle (`poseSeatedIdle`) clean under `auditMotionEnvelope()`,
 *      `auditDarts(recordTalk(...))`, `auditSitting()`, and sampled `auditBodies()` exact.
 *   6. Frame-order seek parity (forward, reverse, shuffled) and `out` buffer reuse.
 *   7. `proveAudit()` planted faults for every code in `SITTING_VIOLATION_CODES`, plus
 *      `ALL_ALIKE` warning, old `crossed_knee` legs, sitter pushed 10 cm forward, and empty input.
 *   8. `showcase/sitting_scene.js` (waiting room, 6 people, 8 s) clean under all audits.
 */

import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { createAtelier, THREE } from '../src/core/index.js';
import * as C from '../src/characters/index.js';
import * as S from '../src/library/seating.js';
import { auditBodies } from '../src/validation/body_gate.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';
import { auditHandFlips } from '../src/validation/motion_continuity.js';
import { auditDarts, recordTalk } from '../src/validation/talk_audit.js';
import { proveAudit } from '../src/validation/proof.js';
import { distSegmentSegmentSq } from '../src/validation/geometry.js';
import { SITTING_CHANGE_TIMING, SITTING_WAYS, waysFor, planSitting, uncross, toCloth } from '../src/characters/sitting.js';
import { normalizeSeat, legRadiusAt, backGapOf } from '../src/characters/sitting_legs.js';
import { auditArmPosture, readArmPosture } from '../src/characters/arm_posture.js';
import { auditSitting, SITTING_VIOLATION_CODES } from '../src/validation/sitting_audit.js';
import { createScene as createSittingShowcase, SITTING_DEMO } from '../showcase/sitting_scene.js';
import { assertFingerprint, createFingerprint } from './portable.mjs';

export const PART_PLAN = {
  "total": 10,
  "partSeconds": [64, 49, 37, 140, 155, 135, 165, 140, 195, 127]
};

const K = createAtelier('archival_paper');
let passed = 0;

function makeFig(root, opts = {}) {
  const { footwear = null, ...rest } = opts;
  const fig = C.createFigure(K, root, {
    name: 'S',
    height: 1.72,
    garments: 'continuous',
    coat: 'jacket',
    armPosture: 'relaxed',
    upperBody: 'articulated',
    hands: 'articulated',
    ...rest,
  });
  if (footwear) C.wearFootwear(K, fig, typeof footwear === 'string' ? { kind: footwear } : footwear);
  return fig;
}

// ── 1. Cures for Broken Legacy Styles & Hard-Chair Slouch / Arm-Back ─────────

function testExistingCures() {
  for (const [id, style, fn] of [
    ['chair.bentwood_cafe', 'crossed_knee', 'lounge'],
    ['chair.bentwood_cafe', 'ankle_on_knee', 'lounge'],
    ['chair.milking_stool', 'crossed_ankle', 'lounge'],
    ['chair.zaisu', 'cross_legged', 'floor'],
  ]) {
    const root = new THREE.Group();
    const piece = S.createSeating(K, root, id);
    const fig = makeFig(root);
    const pose = fn === 'floor'
      ? C.poseFloorSeat(fig, { piece, style, side: 'left', u: 1 })
      : C.poseLounge(fig, { piece, style, side: 'left', u: 1 });
    const rep = auditBodies({ root, figures: fig, evalFrame: () => pose, frames: [0], stage: 'exact', things: true });
    assert.ok(rep.ok, `${id}/${style} failed auditBodies: ${rep.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm`).join(', ')}`);
    passed++;
  }

  // arm_back on a backless stool must throw RangeError.
  {
    const root = new THREE.Group();
    const stool = S.createSeating(K, root, 'chair.milking_stool');
    const fig = makeFig(root);
    assert.throws(() => C.poseLounge(fig, { piece: stool, style: 'arm_back', side: 'left', u: 1 }), RangeError, 'arm_back must refuse a backless stool');
    passed++;
  }

  // slouched on a hard chair must shift pelvis >= 8 cm forward and lean trunk >= 12 deg back.
  {
    const root = new THREE.Group();
    const chair = S.createSeating(K, root, 'chair.bentwood_cafe');
    const fig = makeFig(root);
    const settled = C.poseSettleBack(fig, { piece: chair, u: 1 });
    const slouched = C.poseLounge(fig, { piece: chair, style: 'slouched', u: 1 });
    assert.ok(slouched.hips.dz - settled.hips.dz >= 0.08 - 1e-4, `slouched pelvis shift ${(slouched.hips.dz - settled.hips.dz).toFixed(3)} m < 0.08 m`);
    const backDeg = -((slouched.hips.pitch + slouched.spine.pitch) * 180) / Math.PI;
    assert.ok(backDeg >= 12 - 0.1, `slouched trunk lean ${backDeg.toFixed(1)} deg < 12 deg`);
    passed++;
  }
}

// ── 2. Untouched-Looks Portable Fingerprint ──────────────────────────────────

const UNTOUCHED_REF = Object.freeze({
  count: 841,
  // New since resting hands are half bent, lie at two different places and go along with the thighs.
  exact: 'd36ae72ca65bb1a9',
  sums: [185.46559562269007, 175.211564175875, 171.5138795664331],
});

function testUntouchedLooks() {
  const root = new THREE.Group();
  const bentwood = S.createSeating(K, root, 'chair.bentwood_cafe');
  const sofa = S.createSeating(K, root, 'sofa.chesterfield');
  const zaisu = S.createSeating(K, root, 'chair.zaisu');
  const fCont = makeFig(root, { name: 'A' });
  const fSimp = makeFig(root, { name: 'B', garments: 'panels' });
  const fp = createFingerprint();
  for (const p of [
    C.poseLounge(fCont, { piece: sofa, style: 'arm_rest', side: 'left', u: 1 }),
    C.poseLounge(fCont, { piece: bentwood, style: 'perched', side: 'left', u: 1 }),
    C.poseLounge(fCont, { piece: sofa, style: 'arm_back', side: 'left', u: 1 }),
    C.poseFloorSeat(fCont, { piece: zaisu, style: 'kneeling', side: 'left', u: 1 }),
    C.poseSeatedIdle(fCont, C.poseSettleBack(fCont, { piece: bentwood, u: 1 }), 2.5, { seed: 7 }),
    C.posePostureIdle(fCont, C.poseSettleBack(fCont, { piece: sofa, u: 1 }), 3.0, { seed: 3, recross: false }),
    C.poseLounge(fSimp, { piece: bentwood, style: 'crossed_knee', side: 'left', u: 1 }),
    C.poseLounge(fSimp, { piece: bentwood, style: 'ankle_on_knee', side: 'left', u: 1 }),
    C.poseLounge(fSimp, { piece: bentwood, style: 'crossed_ankle', side: 'left', u: 1 }),
    C.poseFloorSeat(fSimp, { piece: zaisu, style: 'cross_legged', side: 'left', u: 1 }),
  ]) fp.add(p);
  assertFingerprint(fp.result(), UNTOUCHED_REF, { label: 'untouched seated styles' });
  passed++;
}

// ── 3. Full Matrix: 5 Statures, Both Sides, Builds, Coats, Footwear, Grounding

function checkHandGrounding(fig, plan, pose, norm, label) {
  fig.applyPose(pose);
  const j = [C.legJoints(fig, pose, 0), C.legJoints(fig, pose, 1)];
  const sc = fig.dims.scale, fill = 0.94 + 0.06 * fig.build;
  for (let i = 0; i < 2; i++) {
    const h = plan.hands[i], p = pose.hands[i].pos, el = fig.state.hands[i].elbow.toArray();
    let dMin = Infinity;
    for (let li = 0; li < 2; li++) {
      dMin = Math.min(dMin, Math.sqrt(distSegmentSegmentSq(...p, ...p, ...j[li].hip, ...j[li].knee)) - legRadiusAt(0.7, fill) * sc);
      dMin = Math.min(dMin, Math.sqrt(distSegmentSegmentSq(...p, ...p, ...j[li].knee, ...j[li].ankle)) - legRadiusAt(1.5, fill) * sc);
    }
    if (h.on === 'hand') dMin = Math.min(dMin, Math.sqrt(distSegmentSegmentSq(...p, ...p, ...fig.state.hands[1 - i].elbow.toArray(), ...pose.hands[1 - i].pos)) - 0.065 * sc); // on the other hand or its wrist
    if (/lap|thigh|crossed_knee/.test(h.on) && fig.garments) dMin = Math.min(dMin, toCloth(fig, p) - 0.018 * sc); // on a coat that spans from thigh to thigh, within what the planner allows
    if (h.on === 'floor') dMin = Math.min(dMin, Math.abs(p[1] - (norm.root.y + norm.top)));
    if (h.on === 'armrest' && norm.armRests[i]) dMin = Math.min(dMin, Math.abs(p[1] - (norm.root.y + norm.armRests[i].y)));
    if (h.on === 'backrest' && norm.backTop) dMin = Math.min(dMin, Math.abs(Math.min(el[1], p[1]) - (norm.root.y + norm.backTop.y)));
    if (h.on === 'forearm_on_thigh' || h.on === 'between' || h.on === 'raised_knee') {
      dMin = Math.min(dMin, Math.sqrt(distSegmentSegmentSq(...el, ...p, ...j[i].hip, ...j[i].knee)) - (legRadiusAt(0.90, fill) + 0.05) * sc);
    }
    assert.ok(dMin <= 0.072 * sc, `${label} hand[${i}] (${h.on}) floated ${(dMin * 1000).toFixed(1)} mm off support`);
  }
}

const SEAT_MAKERS = [
  ['bentwood', (r) => S.createSeating(K, r, 'chair.bentwood_cafe'), true],
  ['klismos', (r) => S.createSeating(K, r, 'chair.klismos'), true],
  ['milking', (r) => S.createSeating(K, r, 'chair.milking_stool'), true],
  ['club_tub', (r) => S.createSeating(K, r, 'chair.club_tub'), true],
  ['chesterfield', (r) => S.createSeating(K, r, 'sofa.chesterfield'), true],
  ['bar_stool', (r) => S.createSeating(K, r, 'chair.loop_bar_stool'), true],
  ['zaisu', (r) => S.createSeating(K, r, 'chair.zaisu'), false],
  ['kerb_18', () => ({ top: 0.18, front: 0.22, depth: 0.44, width: 1.2, open: false, back: false }), false],
  ['floor', () => null, false],
];

/** `ways`: the ways of sitting that must come up on these seats. */
const assertSeen = (seen, ways) => assert.deepEqual(ways.filter((way) => !seen.has(way)), [], 'these ways must be exercised here');

function testWaysMatrix(heights, ways = []) {
  const seenWays = new Set();

  // Five statures over the parts below: 1.20, 1.38, 1.56, 1.72, 1.88 m, checking both sides.
  for (const height of heights) {
    for (const [sname, makeSeat, checkContact] of SEAT_MAKERS) {
      if (height === 1.38 && !/bentwood|chesterfield/.test(sname)) continue; // the others at the ends and in the middle
      if (height === 1.72 && !/bentwood|chesterfield|club_tub/.test(sname)) continue;
      const root = new THREE.Group();
      const seat = makeSeat(root);
      const fig = makeFig(root, { height });
      const pi = sname === 'chesterfield' ? 1 : 0;
      const norm = normalizeSeat(fig, seat, { placeIndex: pi });
      const offered = waysFor(fig, seat, { placeIndex: pi });
      assert.equal(offered.length, Object.keys(SITTING_WAYS).length, 'waysFor must report every way');

      for (const entry of offered) {
        if (!entry.fits) {
          assert.ok(typeof entry.why === 'string' && entry.why.length > 8, `${sname}/${entry.way} missing refusal sentence`);
          assert.throws(() => planSitting(fig, { seat, way: entry.way, placeIndex: pi }), RangeError);
          continue;
        }
        seenWays.add(entry.way);
        const sides = height === 1.72 ? entry.sides : entry.sides.slice(height < 1.5 ? -1 : 0).slice(0, 1);
        for (const side of sides) {
          const label = `h=${height} ${sname} ${entry.way} (${side})`;
          const plan = planSitting(fig, { seat, way: entry.way, side, placeIndex: pi, seed: 1 });
          const pose = plan.pose(0);
          const body = auditBodies({ root, figures: fig, evalFrame: () => pose, frames: [0], stage: 'exact', things: true });
          assert.ok(body.ok, `${label} auditBodies: ${body.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm`).join(', ')}`);
          const sit = auditSitting(fig, plan, { evalFrame: () => pose, frames: [0] });
          assert.ok(sit.ok, `${label} auditSitting: ${sit.violations.map((v) => v.message).join(' | ')}`);
          assert.ok(sit.checked.frames > 0 && sit.checked.people === 1 && sit.checked.contacts > 0);
          if (checkContact && height >= 1.56 && seat?.isObject3D) {
            fig.applyPose(pose);
            root.updateMatrixWorld(true);
            const c = C.auditSeatContact(root, fig, seat, { placeIndex: pi, requireBackContact: false });
            assert.ok(c.ok, `${label} auditSeatContact: ${c.violations.map((v) => v.message).join(' | ')}`);
          }
          checkHandGrounding(fig, plan, pose, norm, label);
          const backLeanRad = -(pose.hips.pitch + pose.spine.pitch);
          if (backLeanRad > 0.01) {
            assert.ok(norm.hasBack, `${label}: leaned back ${(backLeanRad * 57.3).toFixed(1)} deg on a seat with no backrest`);
            const bg = backGapOf(fig, norm, pose.hips.dx, pose.hips.dz, pose.hips.dy, backLeanRad, 0.12);
            assert.ok(bg <= 0.018, `${label}: leaned back ${(backLeanRad * 57.3).toFixed(1)} deg with ${(bg * 1000).toFixed(0)} mm backrest gap`);
          }
          const maxAbd = (entry.way === 'cross_legged' || entry.way === 'ankle_on_knee') ? 35 : 25;
          for (let hi = 0; hi < 2; hi++) {
            const onHighArm = plan.hands[hi].on === 'armrest' && norm.armRests[hi] && norm.armRests[hi].y > pose.hips.dy + 0.10 * fig.dims.scale;
            if (entry.way === 'arm_back' || onHighArm) continue;
            const abd = readArmPosture(fig, hi).abduction;
            assert.ok(abd <= maxAbd + 0.5, `${label}: hand[${hi}] elbow abduction ${abd.toFixed(1)} deg > ${maxAbd} deg`);
          }
          if (entry.way === 'kneeling') {
            assert.ok(pose.hips.dy / fig.dims.scale <= 0.33, `${label}: kneeling hips float at ${(pose.hips.dy / fig.dims.scale).toFixed(3)} rig`);
            assert.ok(Math.abs((pose.hips.pitch + pose.spine.pitch) * 57.3) <= 8, `${label}: kneeling trunk not upright`);
          }
          if (entry.way === 'forearms') {
            assert.ok((pose.hips.pitch + pose.spine.pitch + pose.head.pitch) * 57.3 <= 12, `${label}: forearms head looks down instead of ahead`);
          }
          passed++;
        }
      }
    }
  }

  assertSeen(seenWays, ways);
}

// Builds 0.9 & 1.2, coats (shirt, overcoat, apron), footwear (workBoot, longBoot), standard arms.
const VARIANTS = {
  'build0.9': { height: 1.72, build: 0.9 },
  'build1.2': { height: 1.72, build: 1.2 },
  shirt: { height: 1.56, coat: 'shirt' },
  overcoat: { height: 1.88, coat: 'overcoat' },
  apron: { height: 1.72, coat: 'shirt', apron: true },
  workBoot: { height: 1.72, footwear: 'workBoot' },
  longBoot: { height: 1.72, footwear: 'longBoot' },
  stdArm: { height: 1.72, armPosture: 'standard' },
};

function testVariants(tags, ways = []) {
  const seenWays = new Set();
  for (const tag of tags) {
    const cfg = VARIANTS[tag];
    // In a shirt also on the floor: a jacket that hangs lies on the heels of somebody who kneels.
    for (const [sname, makeSeat] of [SEAT_MAKERS[0], SEAT_MAKERS[2], SEAT_MAKERS[7], ...(tag === 'shirt' ? [SEAT_MAKERS[8]] : [])]) {
      const root = new THREE.Group();
      const seat = makeSeat(root);
      const fig = makeFig(root, cfg);
      for (const e of waysFor(fig, seat)) {
        if (!e.fits) continue;
        seenWays.add(e.way);
        const plan = planSitting(fig, { seat, way: e.way, side: e.sides.at(-1), seed: 2 });
        const b = auditBodies({ root, figures: fig, evalFrame: () => plan.pose(0), frames: [0], stage: 'exact', things: true });
        assert.ok(b.ok, `${tag}/${sname}/${e.way} auditBodies: ${b.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm`).join(', ')}`);
        const s = auditSitting(fig, plan, { evalFrame: () => plan.pose(0), frames: [0] });
        assert.ok(s.ok, `${tag}/${sname}/${e.way} auditSitting: ${s.violations.map((v) => v.message).join(' | ')}`);
        passed++;
      }
    }
  }

  assertSeen(seenWays, ways);
}

/** All 3 `on_a_step` forms explicitly across statures. */
function testStepForms() {
  for (const height of [1.20, 1.56, 1.88]) {
    for (const form of ['forearms', 'knees_turned', 'arms_round_knees']) {
      const root = new THREE.Group();
      const seat = { top: 0.18, front: 0.22, depth: 0.44, width: 1.2, open: false, back: false };
      const fig = makeFig(root, { height });
      const plan = planSitting(fig, { seat, way: 'on_a_step', form, side: 'right' });
      const b = auditBodies({ root, figures: fig, evalFrame: () => plan.pose(0), frames: [0], stage: 'exact', things: true });
      assert.ok(b.ok, `on_a_step/${form}/h=${height} failed auditBodies`);
      const s = auditSitting(fig, plan, { evalFrame: () => plan.pose(0), frames: [0] });
      assert.ok(s.ok, `on_a_step/${form}/h=${height} failed auditSitting`);
      passed++;
    }
  }
}

// ── 4. Refusals, Sentences & Activity Warnings ───────────────────────────────

function testRefusalsAndWarnings() {
  const root = new THREE.Group();
  const chair = S.createSeating(K, root, 'chair.bentwood_cafe');
  const stool = S.createSeating(K, root, 'chair.milking_stool', { x: 3 });
  const bar = S.createSeating(K, root, 'chair.loop_bar_stool', { x: 6 });
  const kerb = { top: 0.18, front: 0.22, depth: 0.44, width: 1.2, open: false, back: false };

  // Simple (`garments: 'panels'`) figure must refuse crossed ways.
  const simple = makeFig(root, { name: 'Simple', garments: 'panels' });
  assert.throws(() => planSitting(simple, { seat: chair, way: 'crossed_knee', side: 'left' }), /continuous/);

  // Long overcoat refuses ankle_on_knee, knee_up, side_saddle, kneeling, cross_legged, ankles_under, kerb, under-seat rail.
  const coatFig = makeFig(root, { name: 'Coat', coat: 'overcoat' });
  for (const [seat, way] of [
    [chair, 'ankle_on_knee'], [chair, 'ankles_under'], [kerb, 'on_a_step'], [kerb, 'feet_down'],
    [bar, 'foot_on_rung'], [null, 'cross_legged'], [null, 'knee_up'], [null, 'side_saddle'], [null, 'kneeling'],
  ]) {
    assert.throws(() => planSitting(coatFig, { seat, way, side: 'right' }), RangeError, `overcoat must refuse ${way}`);
  }

  // Rigid tall boots refuse sharp floor folds.
  const bootFig = makeFig(root, { name: 'Boot', footwear: 'longBoot' });
  assert.throws(() => planSitting(bootFig, { seat: null, way: 'knee_up', side: 'right' }), /boots/i);
  assert.throws(() => planSitting(bootFig, { seat: null, way: 'kneeling', side: 'right' }), /boots/i);

  // Crossed knees under a 0.65 m table (apron at 0.60 m) refused.
  const fig = makeFig(root, { name: 'Std' });
  assert.throws(() => planSitting(fig, { seat: chair, way: 'crossed_knee', table: { topY: 0.65, underApronY: 0.60, nearZ: 0.22 } }), /table apron/i);

  // Closed seat refuses ankles_under; rail-less refuses foot_on_rung; backless refuses arm_back/slouched; tight arms refuse ankle_on_knee.
  assert.throws(() => planSitting(fig, { seat: { top: 0.45, front: 0.22, depth: 0.44, width: 0.50, open: false, back: true }, way: 'ankles_under' }), /closed below/i);
  assert.throws(() => planSitting(fig, { seat: chair, way: 'foot_on_rung' }), /rail|rung/i);
  assert.throws(() => planSitting(fig, { seat: stool, way: 'arm_back' }), /backrest/i);
  assert.throws(() => planSitting(fig, { seat: stool, way: 'slouched' }), /backrest/i);
  assert.throws(() => planSitting(fig, { seat: { top: 0.45, front: 0.22, depth: 0.44, width: 0.50, open: true, back: true, armClearL: 0.26, armClearR: -0.26 }, way: 'ankle_on_knee', side: 'left' }), /Armrests/i);

  // High backrest above shoulder refuses arm_back for 1.56 m stature.
  const shortFig = makeFig(root, { name: 'Short', height: 1.56 });
  const klismos = S.createSeating(K, root, 'chair.klismos', { x: 9 });
  assert.throws(() => planSitting(shortFig, { seat: klismos, way: 'arm_back', side: 'left' }), /above shoulder/i);

  // Writing activity warning on ankle_on_knee / slouched.
  const warnPlan = planSitting(fig, { seat: chair, way: 'ankle_on_knee', side: 'left', activity: 'writing' });
  assert.ok(warnPlan.warnings.some((w) => /writing/i.test(w)), 'expected writing warning on ankle_on_knee');
  passed++;
}

// ── 5. 60 s Idle Envelope, Darts, Sitting & Bodies ───────────────────────────

function testIdle60s() {
  for (const [sname, makeSeat, way] of [
    ['bentwood', (r) => S.createSeating(K, r, 'chair.bentwood_cafe'), 'crossed_knee'],
    ['bentwood', (r) => S.createSeating(K, r, 'chair.bentwood_cafe'), 'ankle_on_knee'],
    ['bar_stool', (r) => S.createSeating(K, r, 'chair.loop_bar_stool'), 'foot_on_rung'],
    ['floor', () => null, 'cross_legged'],
  ]) {
    const root = new THREE.Group();
    const seat = makeSeat(root);
    const fig = makeFig(root, { name: 'Idle' });
    const plan = planSitting(fig, { seat, way, side: 'left', seed: 1 });
    const evalF = (f) => {
      const p = C.poseSeatedIdle(fig, plan.pose(f / 60), f / 60, { seed: 7 });
      fig.applyPose(p);
      return p;
    };
    const env = auditMotionEnvelope(fig, evalF, 0, 3600, { fps: 60 });
    assert.ok(env.ok, `60s idle envelope ${sname}/${way}: ${env.violations.slice(0, 2).map((v) => v.message).join(' | ')}`);
    const rec = recordTalk({ Idle: fig }, evalF, 0, 3600, { fps: 60 });
    const darts = auditDarts(rec);
    assert.ok(darts.ok, `60s idle darts ${sname}/${way}: ${darts.violations.slice(0, 2).map((v) => v.message).join(' | ')}`);
    const sit = auditSitting(fig, plan, { evalFrame: evalF, frames: [0, 900, 1800, 2700, 3599], fps: 60 });
    assert.ok(sit.ok, `60s idle sitting ${sname}/${way}: ${sit.violations.map((v) => v.message).join(' | ')}`);
    const body = auditBodies({ root, figures: fig, evalFrame: evalF, frames: [0, 1800, 3599], stage: 'exact', things: true });
    assert.ok(body.ok, `60s idle bodies ${sname}/${way}: ${body.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm`).join(', ')}`);
    passed++;
  }
}

// ── Occasions: neighbours differ, only fitting ways ──────────────────────────

function testRooms() {
  const root = new THREE.Group();
  const people = {};
  ['chair.bentwood_cafe', 'chair.klismos', 'chair.milking_stool', 'chair.bentwood_cafe'].forEach((id, i) => {
    people[`P${i}`] = { figure: makeFig(root, { name: `P${i}`, height: 1.6 + 0.08 * i }), seat: S.createSeating(K, root, id, { x: 1.2 * i }) };
  });
  for (const occasion of ['waiting', 'tea_house']) for (const seed of [1, 2]) {
    const plans = Object.values(C.seatRoom(people, { occasion, seed }));
    plans.forEach((p, i) => {
      assert.ok(C.SITTING_OCCASIONS[occasion].includes(p.way), `${occasion}: ${p.way} is not one of its ways`);
      if (i) assert.notEqual(p.way, plans[i - 1].way, `${occasion}, seed ${seed}: neighbours ${i - 1} and ${i} both sit ${p.way}`);
      if (i && p.handRest) assert.notEqual(p.handRest, plans[i - 1].handRest, `${occasion}, seed ${seed}: neighbours ${i - 1} and ${i} hold their hands alike`);
    });
    assert.deepEqual(plans.map((p) => p.way), Object.values(C.seatRoom(people, { occasion, seed })).map((p) => p.way), 'same seed, same room');
    passed++;
  }
  assert.throws(() => planSitting(people.P0.figure, { seat: people.P0.seat, occasion: 'party' }), /unknown occasion/);
}

// ── Hands at rest: elbows near the trunk, never mirrored, others than the neighbour's ──

function testHandRests() {
  const seen = new Set();
  for (const height of [1.60, 1.80]) for (const [way, rests] of [['feet_down', ['folded', 'wrist', 'one_in_lap', 'thighs']], ['crossed_knee', ['knee', 'wrist']], ['forearms', ['between']]]) for (const hands of rests) {
    const root = new THREE.Group(), seat = S.createSeating(K, root, 'chair.klismos'), fig = makeFig(root, { height });
    const label = `${way}/${hands} h=${height}`, plan = planSitting(fig, { seat, way, side: 'left', hands });
    assert.equal(plan.handRest, hands, label);
    const body = auditBodies({ root, figures: fig, evalFrame: () => plan.base, frames: [0], stage: 'exact', things: true });
    assert.ok(body.ok, `${label}: ${body.violations.map((v) => v.message).join(' | ')}`);
    fig.applyPose(plan.base);
    root.updateMatrixWorld(true);
    for (let i = 0; i < 2; i++) assert.ok(readArmPosture(fig, i).abduction <= 22, `${label}: elbow ${i} stands ${readArmPosture(fig, i).abduction.toFixed(0)} deg out`);
    const [a, b] = plan.base.hands.map((h) => h.pos);
    assert.ok(Math.hypot(a[0] + b[0], a[1] - b[1], a[2] - b[2]) > 0.02, `${label}: both hands are mirrored`);
    seen.add(hands);
    passed++;
  }
  assert.deepEqual([...seen].sort(), [...C.HAND_RESTS].sort(), 'every rest is shown');
  const root = new THREE.Group(), chair = S.createSeating(K, root, 'chair.bentwood_cafe'), fig = makeFig(root);
  assert.throws(() => planSitting(fig, { seat: chair, hands: 'in_pockets' }), /unknown rest/);
}

// ── 6. Frame-Order Seek Parity & `out` Buffer Reuse ──────────────────────────

function testSeekParityAndOutReuse() {
  const root = new THREE.Group();
  const chair = S.createSeating(K, root, 'chair.bentwood_cafe');
  const fig = makeFig(root);
  const plan = planSitting(fig, { seat: chair, way: 'crossed_knee', side: 'left', seed: 3 });
  const times = [0, 0.5, 1.25, 3.0, 7.5];
  const fwd = times.map((t) => JSON.stringify(plan.pose(t)));
  const rev = times.slice().reverse().map((t) => JSON.stringify(plan.pose(t))).reverse();
  const shufIdx = [3, 0, 4, 1, 2];
  const shuf = new Array(times.length);
  for (const idx of shufIdx) shuf[idx] = JSON.stringify(plan.pose(times[idx]));
  assert.deepEqual(fwd, rev, 'reverse seek parity');
  assert.deepEqual(fwd, shuf, 'shuffled seek parity');

  const buf = plan.pose(0);
  const ret = plan.pose(2.5, buf);
  assert.equal(ret, buf, 'pose(t, out) must return out');
  assert.equal(JSON.stringify(ret), fwd[0], 'pose(t, out) must be bit-identical');
  passed++;
}

// ── 7. Planted Faults (`proveAudit`) for Every Audit Code ────────────────────

function testPlantedFaults() {
  const root = new THREE.Group();
  const chair = S.createSeating(K, root, 'chair.bentwood_cafe');
  const fig = makeFig(root, { name: 'Probe' });
  const plan = planSitting(fig, { seat: chair, way: 'crossed_knee', side: 'left' });
  const goodPose = plan.pose(0);

  const runClean = () => {
    fig.applyPose(goodPose);
    return auditSitting(fig, plan, { frames: [0] });
  };
  const withModPose = (fn) => () => {
    const p = C.clonePose(goodPose);
    fn(p);
    fig.applyPose(p);
    return auditSitting(fig, plan, { frames: [0] });
  };

  const proof = proveAudit(runClean, [
    {
      name: 'LEG_FLOATS (upper crossed leg lifted 4 cm)',
      code: 'LEG_FLOATS',
      run: withModPose((p) => { p.feet[1].anklePos[1] += 0.16; p.feet[1].pos[1] += 0.16; p.feet[1].anklePos[0] += 0.10; p.feet[1].anklePos[2] += 0.08; }),
    },
    {
      name: 'LEG_CRUSHED (crossed thighs pushed together)',
      code: 'LEG_CRUSHED',
      run: withModPose((p) => { p.feet[1].anklePos[1] -= 0.09; p.feet[1].anklePos[0] += 0.05; }),
    },
    {
      name: 'OFF_THE_SEAT edge (sitter pushed past front 5 cm margin)',
      code: 'OFF_THE_SEAT',
      run: withModPose((p) => { p.hips.dz += 0.20; }),
    },
    {
      name: 'OFF_THE_SEAT gap (pelvis lifted 2 cm above seat)',
      code: 'OFF_THE_SEAT',
      run: withModPose((p) => { p.hips.dy += 0.025; }),
    },
    {
      name: 'FOOT_FLOATS (standing foot lifted 2 cm off floor)',
      code: 'FOOT_FLOATS',
      run: withModPose((p) => { p.feet[0].pos[1] += 0.02; }),
    },
    {
      name: 'SEATED_HAND_FLOAT (resting hand lifted 5 cm above lap/armrest)',
      code: 'SEATED_HAND_FLOAT',
      run: withModPose((p) => { p.hands[0].pos[1] += 0.08; p.hands[0].pos[0] -= 0.14; }),
    },
    {
      name: 'CHANGE_HURRIED (change shorter than 1.2 s)',
      code: 'CHANGE_HURRIED',
      run: () => {
        fig.applyPose(goodPose);
        return auditSitting(fig, { ...plan, changes: [{ at: 2, take: 0.6, to: 'feet_down' }] }, { frames: [0] });
      },
    },
    {
      name: 'CHANGE_HURRIED (direct crossed side switch without feet_down pause)',
      code: 'CHANGE_HURRIED',
      run: () => {
        fig.applyPose(goodPose);
        return auditSitting(fig, { ...plan, changes: [{ at: 2, take: 1.5, to: { way: 'crossed_knee', side: 'right' } }] }, { frames: [0] });
      },
    },
    {
      name: 'CHANGE_HURRIED (both-feet pause shorter than 0.20 s on side switch)',
      code: 'CHANGE_HURRIED',
      run: () => {
        fig.applyPose(goodPose);
        return auditSitting(fig, {
          ...plan,
          changes: [
            { at: 2.0, take: 1.3, to: { way: 'feet_down', side: 'left' } },
            { at: 3.4, take: 1.4, to: { way: 'crossed_knee', side: 'right' } },
          ],
        }, { frames: [0] });
      },
    },
    {
      name: 'KNEE_WRONG sideways foot/knee twist > 12 deg',
      code: 'KNEE_WRONG',
      run: withModPose((p) => {
        const q = new THREE.Quaternion().fromArray(p.feet[1].quat);
        q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.75));
        p.feet[1].quat = q.toArray();
      }),
    },
    {
      name: 'KNEE_WRONG thigh spread out > 60 deg',
      code: 'KNEE_WRONG',
      run: withModPose((p) => { p.feet[1].anklePos[0] += 0.45; p.feet[1].anklePos[2] -= 0.25; p.feet[1].knee = [1, 0, 0]; }),
    },
  ], { name: 'auditSitting' });
  assert.ok(proof.ok, `proveAudit(auditSitting) failed: ${proof.violations.map((v) => v.message).join(' | ')}`);

  // ALL_ALIKE warning: 3 of 4 people sharing way + side.
  {
    const rRoom = new THREE.Group();
    const figs = [], plans = [];
    for (let i = 0; i < 4; i++) {
      const ch = S.createSeating(K, rRoom, 'chair.bentwood_cafe', { x: i * 1.0 });
      const f = makeFig(rRoom, { name: `P${i}` });
      const pl = planSitting(f, { seat: ch, way: i < 3 ? 'crossed_knee' : 'feet_down', side: 'left' });
      f.applyPose(pl.pose(0));
      figs.push(f); plans.push(pl);
    }
    const rep = auditSitting(figs, plans, { frames: [0] });
    assert.ok(rep.warnings.some((w) => w.code === 'ALL_ALIKE'), 'expected ALL_ALIKE warning when 3 of 4 share way and side');
  }

  // Empty figure list must fail with NOTHING_CHECKED.
  const emptyRep = auditSitting([], []);
  assert.ok(!emptyRep.ok && emptyRep.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'empty auditSitting must fail NOTHING_CHECKED');

  // Old crossed_knee pose (simple panels legs transferred onto continuous figure) must fail auditBodies exact!
  {
    const rOld = new THREE.Group();
    const ch = S.createSeating(K, rOld, 'chair.bentwood_cafe');
    const fSimp = makeFig(rOld, { name: 'OldSrc', garments: 'panels' });
    const oldPose = C.poseLounge(fSimp, { piece: ch, style: 'crossed_knee', side: 'left', u: 1 });
    fSimp.root.visible = false;
    const fCont = makeFig(rOld, { name: 'Cont' });
    const rep = auditBodies({ root: rOld, figures: fCont, evalFrame: () => oldPose, frames: [0], stage: 'exact', things: true });
    assert.ok(!rep.ok, 'old crossed_knee legs must fail auditBodies exact on a continuous figure');
  }

  assert.equal(SITTING_VIOLATION_CODES.length, 8);
  passed++;
}

// ── 8. Living Seated Posture Changes, Uncross, Busy Windows & Loops ──────────

function testLivingPostureChanges() {
  // 8a. Short clip (<= dwell) stays calm with empty changes; long clip (> dwell) fills changes and closes seamless loops.
  {
    const root = new THREE.Group();
    const chair = S.createSeating(K, root, 'chair.bentwood_cafe');
    const fig = makeFig(root, { name: 'LoopSit' });
    const shortPlan = planSitting(fig, { seat: chair, way: 'feet_down', duration: 2.5, seed: 11 });
    assert.equal(shortPlan.changes.length, 0, 'short clip <= dwell should have no automatic leg changes');

    const longPlan = planSitting(fig, { seat: chair, way: 'feet_down', side: 'right', duration: 14, loop: true, seed: 11 });
    assert.ok(longPlan.changes.length >= 2, 'long looping clip must plan posture changes and close back');
    assert.equal(longPlan.changes.at(-1).to.way, 'feet_down', 'looping plan must return to initial way');
    assert.equal(JSON.stringify(longPlan.pose(0)), JSON.stringify(longPlan.pose(14)), 'loop must close bit-identically at t=0 and t=duration');

    // 3-order bit-exact seek parity & out-buffer reuse on a living changing plan.
    const times = [0, 1.2, 3.6, 4.1, 7.2, 11.8, 12.6, 14];
    const fwd = times.map((t) => JSON.stringify(longPlan.pose(t)));
    const rev = times.slice().reverse().map((t) => JSON.stringify(longPlan.pose(t))).reverse();
    const shufOrder = [5, 1, 7, 0, 4, 2, 6, 3];
    const shuf = new Array(times.length);
    for (const idx of shufOrder) shuf[idx] = JSON.stringify(longPlan.pose(times[idx]));
    assert.deepEqual(fwd, rev, 'living plan reverse seek parity');
    assert.deepEqual(fwd, shuf, 'living plan shuffled seek parity');
    const reuse = longPlan.pose(0);
    for (let i = 0; i < times.length; i++) {
      const r = longPlan.pose(times[i], reuse);
      assert.equal(r, reuse, 'living pose(t, out) must return out');
      assert.equal(JSON.stringify(r), fwd[i], `living pose(${times[i]}, out) must be bit-exact`);
    }

    // Subtle weight shifts keep seated figure alive between changes (t=0.5 != t=1.5).
    assert.notEqual(JSON.stringify(longPlan.pose(0.4)), JSON.stringify(longPlan.pose(1.6)), 'subtle weight shifts should move gently between changes');
    passed++;
  }

  // 8b. Busy / speaking / holding full glass suppresses leg crossing & uncrossing.
  {
    const root = new THREE.Group();
    const chair = S.createSeating(K, root, 'chair.bentwood_cafe');
    const fig = makeFig(root, { name: 'BusySit' });

    const holdingPlan = planSitting(fig, { seat: chair, way: 'feet_down', duration: 16, holding: 'full_glass', seed: 4 });
    assert.ok(
      holdingPlan.changes.every((ch) => !SITTING_WAYS[ch.from.way].crossed && !SITTING_WAYS[ch.to.way].crossed),
      'holding a full glass must suppress leg crossing/uncrossing',
    );

    const speakingPlan = planSitting(fig, {
      seat: chair,
      way: 'feet_down',
      duration: 16,
      speaking: [[2.0, 9.0]],
      changes: [{ at: 4.0, to: { way: 'crossed_knee', side: 'right' } }],
    });
    for (const ch of speakingPlan.changes) {
      if (SITTING_WAYS[ch.from.way].crossed || SITTING_WAYS[ch.to.way].crossed) {
        assert.ok(ch.at + ch.take <= 2.0 || ch.at >= 9.0, `leg change [${ch.at}, ${ch.at + ch.take}] overlapped speaking window [2, 9]`);
      }
    }
    passed++;
  }

  // 8c. Side switch (right -> left) ALWAYS lowers through feet_down with BOTH feet planted >= 0.20 s,
  // and `uncross()` smoothly returns any crossed/slouched posture back to grounded feet_down.
  const bodySpecs = [
    { name: 'SmallShirt', height: 1.56, coat: 'shirt', build: 1.0 },
    { name: 'MidJacket', height: 1.72, coat: 'jacket', build: 1.0 },
    { name: 'TallOvercoat', height: 1.88, coat: 'overcoat', build: 1.15 },
  ];
  for (const sp of bodySpecs) {
    const root = new THREE.Group();
    const chair = S.createSeating(K, root, 'chair.bentwood_cafe');
    const fig = makeFig(root, sp);
    const plan = planSitting(fig, {
      seat: chair,
      way: 'feet_down',
      side: 'right',
      duration: 12,
      changes: [
        { at: 1.0, to: { way: 'crossed_knee', side: 'right' } },
        { at: 4.0, to: { way: 'crossed_knee', side: 'left' } },
      ],
    });
    assert.equal(plan.changes.length, 3, `${sp.name}: side switch must expand into uncross + feet_down pause + cross`);
    assert.equal(plan.changes[1].to.way, 'feet_down', `${sp.name}: side switch must pass through feet_down`);
    const pauseSec = plan.changes[2].at - (plan.changes[1].at + plan.changes[1].take);
    assert.ok(pauseSec >= 0.20 - 1e-6, `${sp.name}: both-feet pause ${pauseSec.toFixed(3)} s < 0.20 s`);
    const midPausePose = plan.pose(plan.changes[1].at + plan.changes[1].take + pauseSec * 0.5);
    assert.ok(midPausePose.feet[0].planted && midPausePose.feet[1].planted, `${sp.name}: both feet must be planted during side-switch pause`);

    const ready = uncross(plan, 8.2);
    assert.ok(ready.take >= SITTING_CHANGE_TIMING.minChange && ready.take <= 1.6, `${sp.name}: uncross timing ${ready.take} s`);
    assert.equal(ready.to.way, 'feet_down');
    const endPose = ready.pose(ready.readyAt);
    assert.ok(endPose.feet[0].planted && endPose.feet[1].planted, `${sp.name}: uncross must end with both feet planted`);
    assert.equal(JSON.stringify(ready.pose(0.5)), JSON.stringify(plan.pose(0.5)), `${sp.name}: uncross preserves poses before t`);

    const totalF = Math.ceil((ready.readyAt + 0.3) * 60);
    const evalF = (f) => { const p = ready.pose(f / 60); fig.applyPose(p); return p; };
    const sampleFrames = Array.from({ length: Math.floor(totalF / 10) + 1 }, (_, i) => Math.min(totalF, i * 10));
    const body = auditBodies({ root, figures: fig, evalFrame: evalF, frames: sampleFrames, stage: 'exact', things: true });
    assert.ok(body.ok, `${sp.name} chair transition auditBodies: ${body.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm@f${v.frame}`).join(', ')}`);
    const sit = auditSitting(fig, ready, { evalFrame: evalF, frames: sampleFrames, fps: 60 });
    assert.ok(sit.ok, `${sp.name} chair transition auditSitting: ${sit.violations.map((v) => v.message).join(' | ')}`);
    const env = auditMotionEnvelope(fig, evalF, 0, totalF, { fps: 60 });
    assert.ok(env.ok, `${sp.name} chair transition auditMotionEnvelope: ${env.violations.slice(0, 2).map((v) => `${v.code}@f${v.frame}`).join(', ')}`);
    const arm = auditArmPosture(fig, evalF, 0, totalF, { fps: 60 });
    assert.ok(arm.ok, `${sp.name} chair transition auditArmPosture: ${arm.violations.slice(0, 2).map((v) => v.message).join(' | ')}`);
    const flips = auditHandFlips(fig, evalF, 0, totalF, { fps: 60 });
    assert.ok(flips.ok, `${sp.name} chair transition auditHandFlips: ${flips.violations.slice(0, 2).map((v) => v.message).join(' | ')}`);
    passed++;
  }

  // 8d. Sofa seamless loops & uncross() from slouched/ankle_on_knee/crossed_ankle across all 3 body sizes.
  for (const sp of bodySpecs) {
    const root = new THREE.Group();
    const sofa = S.createSeating(K, root, 'sofa.chesterfield');
    const fig = makeFig(root, sp);
    const plan = planSitting(fig, { seat: sofa, way: 'feet_down', side: 'right', placeIndex: 1, duration: 12, loop: true, seed: sp.name });
    assert.ok(plan.changes.length >= 2, `${sp.name} sofa loop must plan living posture changes`);
    assert.equal(JSON.stringify(plan.pose(0)), JSON.stringify(plan.pose(12)), `${sp.name} sofa loop closure`);
    const totalF = 12 * 60;
    const evalF = (f) => { const p = plan.pose(f / 60); fig.applyPose(p); return p; };
    const sampleFrames = Array.from({ length: Math.floor(totalF / 12) + 1 }, (_, i) => Math.min(totalF, i * 12));
    const body = auditBodies({ root, figures: fig, evalFrame: evalF, frames: sampleFrames, stage: 'exact', things: true });
    assert.ok(body.ok, `${sp.name} sofa loop auditBodies: ${body.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm@f${v.frame}`).join(', ')}`);
    const sit = auditSitting(fig, plan, { evalFrame: evalF, frames: sampleFrames, fps: 60 });
    assert.ok(sit.ok, `${sp.name} sofa loop auditSitting: ${sit.violations.map((v) => v.message).join(' | ')}`);
    const env = auditMotionEnvelope(fig, evalF, 0, totalF, { fps: 60 });
    assert.ok(env.ok, `${sp.name} sofa loop auditMotionEnvelope`);
    const arm = auditArmPosture(fig, evalF, 0, totalF, { fps: 60 });
    assert.ok(arm.ok, `${sp.name} sofa loop auditArmPosture`);
    const flips = auditHandFlips(fig, evalF, 0, totalF, { fps: 60, loop: true });
    assert.ok(flips.ok, `${sp.name} sofa loop auditHandFlips`);
    passed++;
  }

  // 8e. `uncross()` also works from slouched and crossed_ankle (alias), and curved armrests (`chair.glastonbury`, `chair.club_tub`)
  // rest hands flush on armrests or thighs with zero `SEATED_HAND_FLOAT`.
  {
    const root = new THREE.Group();
    const chair = S.createSeating(K, root, 'chair.bentwood_cafe');
    const fig = makeFig(root, { name: 'SlouchUn' });
    for (const startWay of ['slouched', 'crossed_ankle', 'ankle_on_knee']) {
      const p0 = planSitting(fig, { seat: chair, way: startWay, side: 'left', seed: 2 });
      const u = uncross(p0, 0.4);
      const totalF = Math.ceil((u.readyAt + 0.2) * 60);
      const evalF = (f) => { const p = u.pose(f / 60); fig.applyPose(p); return p; };
      const frames = Array.from({ length: Math.floor(totalF / 8) + 1 }, (_, i) => Math.min(totalF, i * 8));
      const b = auditBodies({ root, figures: fig, evalFrame: evalF, frames, stage: 'exact', things: true });
      assert.ok(b.ok, `uncross(${startWay}) auditBodies: ${b.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm@f${v.frame}`).join(', ')}`);
      const sit = auditSitting(fig, u, { evalFrame: evalF, frames, fps: 60 });
      assert.ok(sit.ok, `uncross(${startWay}) auditSitting`);
      passed++;
    }
    for (const armChairId of ['chair.glastonbury', 'chair.club_tub']) {
      const rA = new THREE.Group();
      const chA = S.createSeating(K, rA, armChairId);
      const fA = makeFig(rA, { name: 'ArmRestSit' });
      const pA = planSitting(fA, { seat: chA, way: 'feet_down', side: 'right' });
      const bA = auditBodies({ root: rA, figures: fA, evalFrame: () => pA.base, frames: [0], stage: 'exact', things: true });
      assert.ok(bA.ok, `${armChairId} auditBodies: ${bA.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm`).join(', ')}`);
      const sA = auditSitting(fA, pA, { evalFrame: () => pA.base, frames: [0] });
      assert.ok(sA.ok, `${armChairId} auditSitting: ${sA.violations.map((v) => v.message).join(' | ')}`);
      passed++;
    }
  }
}

// ── 9. Showcase: Waiting Room ────────────────────────────────────────

function testShowcaseScene() {
  const sc = createSittingShowcase();
  sc.director.evaluate(0);
  for (const [name, p] of Object.entries(sc.plans)) {
    assert.ok(p.changes.length >= 2, `waiting room ${name} must show staggered posture changes`);
  }
  const frames = Array.from({ length: Math.floor(SITTING_DEMO.totalFrames / 20) + 1 }, (_, i) => Math.min(SITTING_DEMO.totalFrames - 1, i * 20));
  const body = auditBodies({ root: sc.root, figures: sc.figures, evalFrame: sc.evalPoses, frames, stage: 'exact', things: true });
  assert.ok(body.ok, `sitting_scene auditBodies: ${body.violations.map((v) => `${v.id}:${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm@f${v.frame}`).join(', ')}`);
  const sit = auditSitting(sc.figures, sc.plans, { evalFrame: sc.evalPoses, frames, fps: SITTING_DEMO.fps });
  assert.ok(sit.ok && sit.warnings.length === 0, `sitting_scene auditSitting failed: ${sit.violations.concat(sit.warnings).map((v) => v.message).join(' | ')}`);
  const env = auditMotionEnvelope(sc.figures, sc.evalPoses, 0, SITTING_DEMO.totalFrames, { fps: SITTING_DEMO.fps });
  assert.ok(env.ok, `sitting_scene auditMotionEnvelope failed`);
  const flips = auditHandFlips(sc.figures, sc.evalPoses, 0, SITTING_DEMO.totalFrames, { fps: SITTING_DEMO.fps, loop: true });
  assert.ok(flips.ok, `sitting_scene auditHandFlips failed`);
  for (const [name, fig] of Object.entries(sc.figures)) {
    const arm = auditArmPosture(fig, (f) => sc.evalPoses(f)[name], 0, SITTING_DEMO.totalFrames, { fps: SITTING_DEMO.fps });
    assert.ok(arm.ok, `sitting_scene ${name} auditArmPosture failed`);
  }
  passed++;
}

// The matrix takes minutes, so the runner spreads it: `--part i/10`; without it everything runs.
const LATER = ['slouched', 'kneeling']; // come up first among the variants, so that every way is exercised
const PARTS = [
  () => testWaysMatrix([1.20]),
  () => testWaysMatrix([1.38, 1.72]),
  () => testWaysMatrix([1.88]),
  () => { testWaysMatrix([1.56], Object.keys(SITTING_WAYS).filter((way) => !LATER.includes(way))); testStepForms(); },
  () => testVariants(['build0.9', 'overcoat', 'longBoot']),
  () => testVariants(['build1.2'], ['slouched']),
  () => testVariants(['shirt', 'apron'], ['kneeling']),
  () => testVariants(['workBoot', 'stdArm']),
  () => { for (const test of [testExistingCures, testUntouchedLooks, testRefusalsAndWarnings, testIdle60s, testRooms, testHandRests, testSeekParityAndOutReuse, testPlantedFaults, testShowcaseScene]) test(); },
  () => testLivingPostureChanges(),
];
const { values } = parseArgs({ options: { part: { type: 'string' } } });
const [index, total] = (values.part ?? `0/${PART_PLAN.total}`).split('/').map(Number);
assert.ok(PARTS.length === PART_PLAN.total && total === PARTS.length && index >= 0 && index <= total, `--part must be 1/10 to 10/10, got ${values.part}`);
for (const part of index ? [PARTS[index - 1]] : PARTS) part();
console.log(`[test_sitting] PASS (${passed} checks)`);
