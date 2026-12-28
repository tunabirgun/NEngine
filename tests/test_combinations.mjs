#!/usr/bin/env node
/**
 * NEngine Pairwise Compatibility & Overcoat/Boot Seating Fit Suite
 *
 * Verifies:
 *   1. Deterministic 2-way pairwise covering array over `FIT_AXES` covers 100% of pairs
 *      (stature x proportions x trunkShape x posture x garment x footwear x headwear x seat x act).
 *   2. `proveAudit()` proves `auditFitTable()` catches planted silent geometry clips,
 *      missing refusal reasons, uncovered pairs, and empty input (`NOTHING_CHECKED`).
 *   3. 100% overcoat, frockCoat, workBoot, and longBoot parity with jacket on `ankle_on_knee`,
 *      `ankles_under`, and `foot_on_rung` across every seat where jacket fits — passing BOTH
 *      `auditBodies(..., { stage: 'exact', things: true })` and `auditSitting()` with 0 violations.
 *   4. Every single combination in the 2-way covering array either passes `auditBodies` exact
 *      cleanly (`ok: true`) or returns a clean explicit structured refusal (`ok: false, reason`),
 *      with zero silent clips and zero unreasoned failures.
 *
 * Run:
 *   node tests/test_combinations.mjs
 *   node tests/test_combinations.mjs --part 1/12
 */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { createAtelier, THREE } from '../src/core/index.js';
import * as C from '../src/characters/index.js';
import * as S from '../src/library/seating.js';
import { auditBodies } from '../src/validation/body_gate.js';
import { auditSitting } from '../src/validation/sitting_audit.js';
import { proveAudit } from '../src/validation/proof.js';
import {
  FIT_AXES,
  FIT_VIOLATION_CODES,
  auditFitTable,
  evaluateCombination,
  generateCoveringPairs,
  verifyPairCoverage,
} from '../src/validation/fit_table.js';
import { clearSittingPose } from '../src/characters/sitting.js';
import { LEG_WAYS, normalizeSeat, solveSittingLegs } from '../src/characters/sitting_legs.js';

export const PART_PLAN = {
  "total": 12,
  "partSeconds": [24, 34, 38, 42, 33, 33, 20, 26, 24, 48, 26, 36]
};

const K = createAtelier('archival_paper');
const ALL_COMBOS = generateCoveringPairs(FIT_AXES, 1);
let passed = 0;

function checkSeatWayParity(seatIds, way) {
  const outfits = [
    ['jacket', { coat: 'jacket' }],
    ['overcoat', { coat: 'overcoat' }],
    ['frockCoat', { coat: 'frockCoat' }],
    ['overcoat+workBoot', { coat: 'overcoat', fw: 'workBoot' }],
    ['overcoat+longBoot', { coat: 'overcoat', fw: 'longBoot' }],
  ];
  const counts = Object.fromEntries(outfits.map(([k]) => [k, 0]));

  for (const id of seatIds) {
    const outcomes = {};
    for (const [label, opts] of outfits) {
      const root = new THREE.Group();
      const seat = S.createSeating(K, root, id, { name: 'Seat' });
      const fig = C.createFigure(K, root, {
        name: 'P',
        height: 1.72,
        coat: opts.coat,
        garments: 'continuous',
        armPosture: 'relaxed',
        hands: 'articulated',
        upperBody: 'articulated',
      });
      if (opts.fw) C.wearFootwear(K, fig, { kind: opts.fw });
      root.updateMatrixWorld(true);
      const pi = id.startsWith('sofa.') ? 1 : 0;
      const norm = normalizeSeat(fig, seat, { placeIndex: pi });
      let solved = solveSittingLegs(fig, way, 'left', norm);
      if (!solved.ok && way === 'foot_on_rung') {
        solved = solveSittingLegs(fig, way, 'left', norm, { bothOnRail: true });
      }
      assert.ok(solved.ok, `${way} on ${id} (${label}) failed leg solve: ${JSON.stringify(solved.why)}`);
      const built = clearSittingPose(fig, norm, solved);
      const body = auditBodies({ root, figures: fig, evalFrame: () => built.pose, frames: [0], stage: 'exact', things: true });
      assert.ok(
        body.ok,
        `${way} on ${id} (${label}) failed auditBodies exact: ${body.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm`).join(', ')}`,
      );
      const planShell = {
        way,
        side: 'left',
        base: built.pose,
        pose: () => built.pose,
        changes: [],
        hands: built.hands,
        legs: {
          rest: LEG_WAYS[way].rest,
          planted: [solved.legs[0].planted, solved.legs[1].planted],
          supportY: solved.legs.map((l) => (l.planted ? norm.root.y + (l.supportY || 0) * fig.dims.scale : null)),
          seat: {
            root: norm.root,
            top: norm.top,
            hipY: built.pose.hips.dy,
            front: norm.front,
            floorOnly: norm.floorOnly,
            railY: norm.rail ? norm.root.y + norm.rail.y : null,
            armRests: norm.armRests,
            backTop: norm.backTop,
            piece: norm.piece,
          },
        },
      };
      fig.applyPose(built.pose);
      const sit = auditSitting(fig, planShell, { frames: [0] });
      assert.ok(sit.ok, `${way} on ${id} (${label}) failed auditSitting: ${sit.violations.map((v) => v.message).join(' | ')}`);
      outcomes[label] = true;
      counts[label]++;
      passed++;
    }
    assert.equal(outcomes.overcoat, outcomes.jacket, `${way} on ${id}: overcoat must match jacket`);
    assert.equal(outcomes.frockCoat, outcomes.jacket, `${way} on ${id}: frockCoat must match jacket`);
    assert.equal(outcomes['overcoat+workBoot'], outcomes.jacket, `${way} on ${id}: overcoat+workBoot must match jacket`);
    assert.equal(outcomes['overcoat+longBoot'], outcomes.jacket, `${way} on ${id}: overcoat+longBoot must match jacket`);
  }
  return counts;
}

// ── Part 1: Covering-Array Invariants, proveAudit, foot_on_rung & ankles_under Parity ──

function testCoveringArrayAndProof() {
  // 1a. Determinism and 100% 2-way coverage.
  const a = generateCoveringPairs(FIT_AXES, 1);
  const b = generateCoveringPairs(FIT_AXES, 1);
  assert.deepEqual(a, b, 'generateCoveringPairs must be deterministic for a fixed seed');
  const cov = verifyPairCoverage(a, FIT_AXES);
  assert.ok(cov.ok && cov.coveredPairs === cov.totalPairs && cov.totalPairs > 700, `Expected 100% pair coverage, got ${cov.coveredPairs}/${cov.totalPairs}`);
  assert.equal(FIT_VIOLATION_CODES.length, 4);
  passed++;

  // 1b. proveAudit on auditFitTable: catches real planted geometry clip, silent failure without reason, and missing pair.
  const miniAxes = {
    stature: ['mid', 'tall'],
    garment: ['jacket', 'overcoat'],
    act: ['stand', 'foot_on_rung'],
  };
  const miniCombos = generateCoveringPairs(miniAxes, 1).map((c) => ({
    proportions: 'classic',
    trunkShape: 'average',
    posture: 'upright',
    footwear: 'shoes',
    headwear: 'short',
    seat: 'bentwood_cafe',
    ...c,
  }));
  const cleanResults = miniCombos.map((c) => evaluateCombination(c, { atelier: K }));
  const runClean = () => auditFitTable(cleanResults, { axes: miniAxes });

  // Build a real drawn-body clip by pushing a standing figure's right hand 90 mm inside its own chest.
  const plantedClipResult = (() => {
    const root = new THREE.Group();
    const fig = C.createFigure(K, root, {
      name: 'ClipProbe',
      height: 1.72,
      coat: 'jacket',
      garments: 'continuous',
      armPosture: 'relaxed',
      upperBody: 'articulated',
      hands: 'articulated',
    });
    const badPose = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    badPose.hands[0].pos = [0.02, badPose.hips.dy + 0.24, 0.02];
    const body = auditBodies({ root, figures: fig, evalFrame: () => badPose, frames: [0], stage: 'exact', things: true });
    assert.ok(!body.ok, 'planted hand-in-chest pose must trigger auditBodies violation');
    return {
      combo: miniCombos[0],
      ok: false,
      refused: false,
      reason: null,
      body,
      sitting: null,
      violations: body.violations,
    };
  })();

  const proof = proveAudit(
    runClean,
    [
      {
        name: 'planted real geometry clip (hand pushed into trunk)',
        code: 'SILENT_CLIP',
        run: () => auditFitTable([plantedClipResult, ...cleanResults.slice(1)], { axes: miniAxes }),
      },
      {
        name: 'silent failure without refusal flag or reason',
        code: 'MISSING_REFUSAL_REASON',
        run: () => auditFitTable([{ combo: miniCombos[0], ok: false, refused: false, reason: null, violations: [] }, ...cleanResults.slice(1)], { axes: miniAxes }),
      },
      {
        name: 'refusal with empty reason string',
        code: 'MISSING_REFUSAL_REASON',
        run: () => auditFitTable([{ combo: miniCombos[0], ok: false, refused: true, reason: '   ', violations: [] }, ...cleanResults.slice(1)], { axes: miniAxes }),
      },
      {
        name: 'missing required pair in covering table',
        code: 'PAIR_UNCOVERED',
        run: () => auditFitTable(cleanResults.slice(1), { axes: miniAxes }),
      },
    ],
    { name: 'auditFitTable' },
  );
  assert.ok(proof.ok, `proveAudit(auditFitTable) failed: ${proof.violations.map((v) => v.message).join(' | ')}`);

  // Empty combos array must fail with NOTHING_CHECKED.
  const emptyRep = auditFitTable([]);
  assert.ok(!emptyRep.ok && emptyRep.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'empty auditFitTable must fail NOTHING_CHECKED');
  passed++;
}

function testFootOnRungParity() {
  const rungCounts = checkSeatWayParity(['chair.horseshoe_folding', 'chair.loop_bar_stool'], 'foot_on_rung');
  assert.equal(rungCounts.overcoat, rungCounts.jacket, 'foot_on_rung overcoat parity');
  console.log(`  [parity] foot_on_rung=${rungCounts.overcoat}/${rungCounts.jacket}`);
}

function testAnklesUnderParityA() {
  const counts = checkSeatWayParity([
    'chair.bentwood_cafe', 'chair.klismos', 'chair.horseshoe_folding', 'chair.strap_tube',
  ], 'ankles_under');
  assert.equal(counts.overcoat, counts.jacket, 'ankles_under A overcoat parity');
  console.log(`  [parity] ankles_under(1/2)=${counts.overcoat}/${counts.jacket}`);
}

function testAnklesUnderParityB() {
  const counts = checkSeatWayParity([
    'chair.milking_stool', 'chair.glastonbury', 'sofa.luohan_bed', 'sofa.backed_bench',
  ], 'ankles_under');
  assert.equal(counts.overcoat, counts.jacket, 'ankles_under B overcoat parity');
  console.log(`  [parity] ankles_under(2/2)=${counts.overcoat}/${counts.jacket}`);
}

function testAnkleOnKneeParityA() {
  const counts = checkSeatWayParity([
    'chair.bentwood_cafe', 'chair.klismos', 'chair.horseshoe_folding', 'chair.shell_lounge',
  ], 'ankle_on_knee');
  assert.equal(counts.overcoat, counts.jacket, 'ankle_on_knee A overcoat parity');
  console.log(`  [parity] ankle_on_knee(1/3)=${counts.overcoat}/${counts.jacket}`);
}

function testAnkleOnKneeParityB() {
  const counts = checkSeatWayParity([
    'chair.strap_tube', 'chair.milking_stool', 'sofa.chesterfield',
  ], 'ankle_on_knee');
  assert.equal(counts.overcoat, counts.jacket, 'ankle_on_knee B overcoat parity');
  console.log(`  [parity] ankle_on_knee(2/3)=${counts.overcoat}/${counts.jacket}`);
}

function testAnkleOnKneeParityC() {
  const counts = checkSeatWayParity([
    'sofa.luohan_bed', 'sofa.backed_bench', 'chair.shaker_dining',
  ], 'ankle_on_knee');
  assert.equal(counts.overcoat, counts.jacket, 'ankle_on_knee C overcoat parity');
  console.log(`  [parity] ankle_on_knee(3/3)=${counts.overcoat}/${counts.jacket}`);
}

function runComboShard(shardIdx, shardCount) {
  const start = Math.floor((shardIdx * ALL_COMBOS.length) / shardCount);
  const end = Math.floor(((shardIdx + 1) * ALL_COMBOS.length) / shardCount);
  const slice = ALL_COMBOS.slice(start, end);
  const rep = auditFitTable(slice, { atelier: K });
  assert.ok(
    rep.ok,
    `Pairwise shard ${shardIdx + 1}/${shardCount} (${start}..${end - 1}) failed:\n${rep.violations.map((v) => `  - ${v.code}: ${v.message}`).join('\n')}`,
  );
  passed += slice.length;
  console.log(`  [pairs ${shardIdx + 1}/${shardCount}] combos=${slice.length} passed=${rep.summary.passed} refused=${rep.summary.refused} clips=${rep.summary.silentClips}`);
}

const PARTS = [
  () => { testCoveringArrayAndProof(); testFootOnRungParity(); },
  () => testAnklesUnderParityA(),
  () => testAnklesUnderParityB(),
  () => testAnkleOnKneeParityA(),
  () => testAnkleOnKneeParityB(),
  () => testAnkleOnKneeParityC(),
  () => runComboShard(0, 6),
  () => runComboShard(1, 6),
  () => runComboShard(2, 6),
  () => runComboShard(3, 6),
  () => runComboShard(4, 6),
  () => runComboShard(5, 6),
];

const t0 = performance.now();
const { values } = parseArgs({ options: { part: { type: 'string' } } });
const [index, total] = (values.part ?? `0/${PARTS.length}`).split('/').map(Number);
assert.ok(total === PARTS.length && index >= 0 && index <= total, `--part must be 1/${PARTS.length} to ${PARTS.length}/${PARTS.length}, got ${values.part}`);
for (const part of index ? [PARTS[index - 1]] : PARTS) part();
const sec = ((performance.now() - t0) / 1000).toFixed(1);
console.log(`[test_combinations] PASS (${passed} checks, part=${values.part ?? 'all'}, ${sec}s)`);
