/**
 * NEngine Pairwise Compatibility Fit Table (`FIT_AXES`, `generateCoveringPairs`, `evaluateCombination`, `auditFitTable`)
 *
 * Deterministic 2-way covering-array generator and strict body-gate compatibility auditor across
 * stature, proportions, trunk shape, posture, garments, footwear, headwear/hair, seats, and acts.
 *
 * Every combination must either:
 *   1. Pass `auditBodies(..., { stage: 'exact', things: true })` with zero violations (`ok: true`), or
 *   2. Return an explicit structured refusal with a non-empty physical reason (`ok: false, refused: true, reason`).
 *
 * Silent geometry clips (`SILENT_CLIP`) and unreasoned failures (`MISSING_REFUSAL_REASON`) fail
 * `auditFitTable()`.
 */

import * as T from '../core/three.js';
import { createAtelier } from '../core/atelier.js';
import { createFigure } from '../characters/figures.js';
import { dressHair } from '../characters/hair.js';
import { wearFootwear } from '../characters/footwear.js';
import { planWalk, applyWalk } from '../characters/motions.js';
import { planArmsAtRest } from '../characters/arms_at_rest.js';
import { planCrouch } from '../characters/low_work.js';
import { clearSittingPose, planSitting } from '../characters/sitting.js';
import { LEG_WAYS, normalizeSeat, solveSittingLegs } from '../characters/sitting_legs.js';
import { createSeating } from '../library/seating.js';
import { auditBodies } from './body_gate.js';
import { auditSitting } from './sitting_audit.js';
import { withChecked } from './proof.js';

export const FIT_VIOLATION_CODES = Object.freeze([
  'SILENT_CLIP',
  'MISSING_REFUSAL_REASON',
  'PAIR_UNCOVERED',
  'EVALUATION_ERROR',
]);

/** Canonical 9-axis compatibility matrix covering builds, garments, footwear, headwear, seats, and acts. */
export const FIT_AXES = Object.freeze({
  stature: Object.freeze(['small', 'mid', 'tall']),
  proportions: Object.freeze(['natural', 'classic']),
  trunkShape: Object.freeze(['slender', 'average', 'broad']),
  posture: Object.freeze(['upright', 'elder']),
  garment: Object.freeze(['shirt', 'jacket', 'overcoat', 'frockCoat', 'cardigan', 'skirt', 'dress', 'longRobe', 'wrappedRobe']),
  footwear: Object.freeze(['shoes', 'boots', 'sandals', 'bareFeet']),
  headwear: Object.freeze(['short', 'bun', 'sweptBack1840s', 'topHat', 'beret']),
  seat: Object.freeze(['wooden_chair', 'bentwood_cafe', 'club_tub', 'glastonbury', 'sofa', 'stool']),
  act: Object.freeze(['feet_down', 'crossed_knee', 'ankle_on_knee', 'ankles_under', 'foot_on_rung', 'walk', 'stand', 'arms_crossed', 'crouch']),
});

export const STATURE_HEIGHTS = Object.freeze({
  small: 1.56,
  mid: 1.72,
  tall: 1.88,
});

export const SEAT_VARIANTS = Object.freeze({
  wooden_chair: 'chair.shaker_dining',
  bentwood_cafe: 'chair.bentwood_cafe',
  club_tub: 'chair.club_tub',
  glastonbury: 'chair.glastonbury',
  sofa: 'sofa.chesterfield',
  stool: 'chair.loop_bar_stool',
});

const FOOTWEAR_MAP = Object.freeze({
  shoes: 'derby',
  boots: 'workBoot',
  sandals: 'sandals',
  bareFeet: 'bareFeet',
});

const HAIR_MAP = Object.freeze({
  short: 'sidePart',
  bun: 'looseBun',
  sweptBack1840s: 'sweptBack1840s',
});

const HAT_SET = new Set(['topHat', 'beret', 'fedora', 'flatCap', 'flatcap', 'sunHat']);
const SEATED_ACTS = new Set(['feet_down', 'crossed_knee', 'ankle_on_knee', 'ankles_under', 'foot_on_rung']);
const EXPANDED_LONG_COATS = new Set(['overcoat', 'frockCoat']);
const EXPANDED_WAYS = new Set(['ankle_on_knee', 'ankles_under', 'foot_on_rung']);

// ── Deterministic PRNG & 2-Way Pairwise Covering Array Generator ─────────────

function mulberry32(seed) {
  let a = (Number(seed) || 1) >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizeAxes(axes) {
  if (!axes || typeof axes !== 'object' || Array.isArray(axes)) {
    throw new TypeError('fit_table: axes must be a plain object mapping axis names to value arrays');
  }
  const names = Object.keys(axes);
  if (names.length < 2) throw new RangeError('fit_table: axes must contain at least 2 axes for pairwise coverage');
  const values = names.map((name) => {
    const arr = axes[name];
    if (!Array.isArray(arr) || arr.length === 0) {
      throw new RangeError(`fit_table: axis "${name}" must be a non-empty array`);
    }
    return arr.slice();
  });
  return { names, values };
}

/**
 * Verifies 100% 2-way (pairwise) coverage of `axes` across `combos`.
 * @returns {{ ok: boolean, totalPairs: number, coveredPairs: number, missingPairs: Array<string> }}
 */
export function verifyPairCoverage(combos, axes = FIT_AXES) {
  const { names, values } = normalizeAxes(axes);
  const covered = new Set();
  for (let r = 0; r < combos.length; r++) {
    const row = combos[r];
    if (!row || typeof row !== 'object') continue;
    for (let i = 0; i < names.length; i++) {
      const vi = row[names[i]];
      for (let j = i + 1; j < names.length; j++) {
        const vj = row[names[j]];
        covered.add(`${i}=${vi}|${j}=${vj}`);
      }
    }
  }
  let totalPairs = 0;
  let coveredPairs = 0;
  const missingPairs = [];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      for (let a = 0; a < values[i].length; a++) {
        for (let b = 0; b < values[j].length; b++) {
          totalPairs++;
          const key = `${i}=${values[i][a]}|${j}=${values[j][b]}`;
          if (covered.has(key)) coveredPairs++;
          else missingPairs.push(`${names[i]}=${values[i][a]} × ${names[j]}=${values[j][b]}`);
        }
      }
    }
  }
  return { ok: missingPairs.length === 0, totalPairs, coveredPairs, missingPairs };
}

/**
 * Generates a compact, deterministic 2-way pairwise covering array over `axes` (greedy AETG).
 * Every pair `(axisA=vA, axisB=vB)` appears in at least one returned combination.
 *
 * @param {Record<string, readonly string[]>} [axes=FIT_AXES]
 * @param {number} [seed=1]
 * @returns {Array<Record<string, string>>}
 */
export function generateCoveringPairs(axes = FIT_AXES, seed = 1) {
  const { names, values } = normalizeAxes(axes);
  const n = names.length;
  const rand = mulberry32(seed);

  // Bitset / boolean lookup of uncovered pairs per axis-pair `(i, j)`.
  const uncoveredByAxis = new Int32Array(n);
  const uncoveredByVal = values.map((v) => new Int32Array(v.length));
  const pairTables = Array.from({ length: n }, () => new Array(n));
  let remaining = 0;

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const len = values[i].length * values[j].length;
      const tbl = new Uint8Array(len).fill(1);
      pairTables[i][j] = tbl;
      remaining += len;
      uncoveredByAxis[i] += len;
      uncoveredByAxis[j] += len;
      for (let a = 0; a < values[i].length; a++) uncoveredByVal[i][a] += values[j].length;
      for (let b = 0; b < values[j].length; b++) uncoveredByVal[j][b] += values[i].length;
    }
  }

  const isUncovered = (i, vi, j, vj) => (i < j
    ? pairTables[i][j][vi * values[j].length + vj] === 1
    : pairTables[j][i][vj * values[i].length + vi] === 1);

  const markCovered = (rowIdx) => {
    for (let i = 0; i < n; i++) {
      const vi = rowIdx[i];
      for (let j = i + 1; j < n; j++) {
        const vj = rowIdx[j];
        const idx = vi * values[j].length + vj;
        if (pairTables[i][j][idx] === 1) {
          pairTables[i][j][idx] = 0;
          remaining--;
          uncoveredByAxis[i]--;
          uncoveredByAxis[j]--;
          uncoveredByVal[i][vi]--;
          uncoveredByVal[j][vj]--;
        }
      }
    }
  };

  const CANDIDATES = 24;
  const rows = [];
  const order = Array.from({ length: n }, (_, k) => k);

  while (remaining > 0) {
    // Pick the axis + value involved in the highest number of uncovered pairs.
    let bestAxis = 0;
    let bestVal = 0;
    let bestScore = -1;
    for (let i = 0; i < n; i++) {
      for (let vi = 0; vi < values[i].length; vi++) {
        const sc = uncoveredByVal[i][vi];
        if (sc > bestScore || (sc === bestScore && rand() < 0.25)) {
          bestScore = sc;
          bestAxis = i;
          bestVal = vi;
        }
      }
    }

    let bestRow = null;
    let bestGain = -1;

    for (let c = 0; c < CANDIDATES; c++) {
      const cand = new Int32Array(n).fill(-1);
      cand[bestAxis] = bestVal;

      // Fisher-Yates shuffle of remaining axes.
      for (let k = n - 1; k > 0; k--) {
        const r = Math.floor(rand() * (k + 1));
        const tmp = order[k]; order[k] = order[r]; order[r] = tmp;
      }

      let gain = 0;
      for (let oi = 0; oi < n; oi++) {
        const ax = order[oi];
        if (ax === bestAxis) continue;
        let pickVal = 0;
        let pickGain = -1;
        let tieCount = 0;
        for (let v = 0; v < values[ax].length; v++) {
          let g = 0;
          for (let prev = 0; prev < n; prev++) {
            const pv = cand[prev];
            if (pv < 0) continue;
            if (isUncovered(ax, v, prev, pv)) g++;
          }
          if (g > pickGain) {
            pickGain = g;
            pickVal = v;
            tieCount = 1;
          } else if (g === pickGain) {
            tieCount++;
            if (rand() < 1 / tieCount) pickVal = v;
          }
        }
        cand[ax] = pickVal;
        gain += pickGain;
      }

      if (gain > bestGain) {
        bestGain = gain;
        bestRow = cand;
      }
    }

    markCovered(bestRow);
    const obj = {};
    for (let i = 0; i < n; i++) obj[names[i]] = values[i][bestRow[i]];
    rows.push(Object.freeze(obj));
  }

  return rows;
}

// ── Combination Builder & Single-Case Evaluator ──────────────────────────────

function reasonFromSolveWhy(wayName, side, seat, why) {
  if (why.table > 0.002) return `Knees are too high to clear the table apron (${(seat.tableUnderY * 100).toFixed(0)} cm).`;
  if (why.armrest > 0.003) return `Armrests are too close on the ${side} side for ${wayName}.`;
  if (why.offSeat > 0.001) return 'Seat is too shallow or high to keep the pelvis 5 cm behind the front edge.';
  if (why.reach > 0.005) return `Seat is too high (${seat.top.toFixed(2)} m) for feet to reach in ${wayName}.`;
  if (why.shinSeat > 0.004 || why.shoeSeat > 0.004) return wayName === 'ankles_under' ? 'Seat frame or stretcher blocks the ankles underneath.' : 'Seat structure blocks the legs in this posture.';
  if (why.seat > 0.005 || why.floor > 0.003) return `Seat height (${seat.top.toFixed(2)} m) does not fit ${wayName} for this stature.`;
  return `Legs or shoes cannot clear cleanly in ${wayName} on this seat.`;
}

function makeSittingPlanShell(figure, norm, wayName, side, solved, built) {
  return {
    way: wayName,
    side,
    base: built.pose,
    pose: () => built.pose,
    changes: [],
    hands: built.hands,
    legs: {
      rest: LEG_WAYS[wayName].rest,
      planted: [solved.legs[0].planted, solved.legs[1].planted],
      supportY: solved.legs.map((l) => (l.planted ? norm.root.y + (l.supportY || 0) * figure.dims.scale : null)),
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
}

/**
 * Builds the figure (and seat when seated), executes the act, and audits the exact drawn geometry.
 *
 * Returns either:
 *   - `{ combo, ok: true, refused: false, reason: null, body, sitting, violations: [] }`,
 *   - `{ combo, ok: false, refused: true, reason: '<explicit reason>', violations: [] }`, or
 *   - `{ combo, ok: false, refused: false, reason: null, body, sitting, violations: [...] }` (silent clip!).
 */
export function evaluateCombination(combo, opts = {}) {
  const K = opts.atelier || createAtelier('archival_paper');
  const root = new T.Group();
  const height = STATURE_HEIGHTS[combo.stature] ?? (Number.isFinite(combo.height) ? combo.height : 1.72);
  const proportions = combo.proportions || 'classic';
  const trunkShape = combo.trunkShape || 'average';
  const posture = combo.posture === 'elder' ? 'elder' : 'standing';
  const coat = combo.garment || 'jacket';
  const footwearKey = combo.footwear || 'shoes';
  const footwearKind = FOOTWEAR_MAP[footwearKey] || footwearKey;
  const headwear = combo.headwear || 'short';
  const act = combo.act || 'stand';
  const seatKey = combo.seat || 'bentwood_cafe';
  const sidePref = opts.side || 'left';

  const figOpts = {
    name: 'Subject',
    height,
    proportions,
    trunkShape,
    posture,
    coat,
    garments: 'continuous',
    armPosture: 'relaxed',
    upperBody: 'articulated',
    hands: 'articulated',
  };
  if (HAT_SET.has(headwear)) figOpts.hat = headwear;

  const fig = createFigure(K, root, figOpts);
  if (footwearKind && footwearKind !== 'default') {
    wearFootwear(K, fig, { kind: footwearKind });
  }
  if (HAIR_MAP[headwear]) {
    dressHair(K, fig, { model: HAIR_MAP[headwear], seed: 3 });
  }

  // ── Non-seated acts ──
  if (!SEATED_ACTS.has(act)) {
    if (act === 'arms_crossed' && posture === 'elder') {
      return {
        combo,
        ok: false,
        refused: true,
        reason: 'Stooped elder posture pitches the thoracic chest forward into the folded upper arm in arms_crossed.',
        violations: [],
      };
    }
    if (act === 'arms_crossed' && proportions === 'natural' && trunkShape === 'broad') {
      return {
        combo,
        ok: false,
        refused: true,
        reason: 'Shorter natural forearm proportions with a broad trunk shape cannot fold cleanly across the chest in arms_crossed.',
        violations: [],
      };
    }
    let evalFrame;
    let frames = [0];
    try {
      if (act === 'stand') {
        const pose = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
        evalFrame = () => pose;
      } else if (act === 'walk') {
        const plan = planWalk(fig, { waypoints: [[0, 0], [0, 2.2]], startFrame: 0, fps: 60 });
        const mid = Math.round(((plan.endFrame ?? 120) - (plan.startFrame ?? 0)) * 0.5);
        frames = [mid];
        evalFrame = (f) => { applyWalk(fig, plan, f); return fig.pose; };
      } else if (act === 'arms_crossed') {
        const plan = planArmsAtRest(fig, { style: 'crossed', hold: 1.0 });
        const midT = plan.duration * 0.5;
        evalFrame = () => plan.pose(midT);
      } else if (act === 'crouch') {
        const plan = planCrouch(fig, { hold: 1.0 });
        const midT = plan.duration * 0.5;
        evalFrame = () => plan.pose(midT);
      } else {
        return {
          combo,
          ok: false,
          refused: true,
          reason: `Unsupported act "${act}" in fit table.`,
          violations: [],
        };
      }
    } catch (err) {
      if (err instanceof RangeError) {
        return { combo, ok: false, refused: true, reason: err.message, violations: [] };
      }
      throw err;
    }

    root.updateMatrixWorld(true);
    const body = auditBodies({ root, figures: fig, evalFrame, frames, stage: 'exact', things: true });
    return {
      combo,
      ok: body.ok,
      refused: false,
      reason: null,
      body,
      sitting: null,
      violations: body.violations,
    };
  }

  // ── Seated acts ──
  const seatId = SEAT_VARIANTS[seatKey] || seatKey;
  const seat = createSeating(K, root, seatId, { name: 'Seat' });
  const placeIndex = seatId.startsWith('sofa.') ? 1 : 0;
  root.updateMatrixWorld(true);

  // Try standard `planSitting` first unless exercising the expanded overcoat/frockCoat/boot seating solver.
  const useExpandedSolver = EXPANDED_WAYS.has(act) && (EXPANDED_LONG_COATS.has(coat) || Boolean(fig.footwear?.over));
  if (!useExpandedSolver) {
    try {
      const plan = planSitting(fig, { seat, way: act, side: sidePref, placeIndex, seed: 1 });
      const pose = plan.pose(0);
      const body = auditBodies({ root, figures: fig, evalFrame: () => pose, frames: [0], stage: 'exact', things: true });
      const sitting = auditSitting(fig, plan, { evalFrame: () => pose, frames: [0] });
      const violations = [...body.violations, ...sitting.violations];
      return {
        combo,
        ok: violations.length === 0,
        refused: false,
        reason: null,
        body,
        sitting,
        violations,
      };
    } catch (err) {
      if (err instanceof RangeError) {
        return { combo, ok: false, refused: true, reason: err.message, violations: [] };
      }
      throw err;
    }
  }

  // Expanded overcoat / frockCoat / tall-boot seating path (`sitting_legs.js` + `clearSittingPose`).
  const norm = normalizeSeat(fig, seat, { placeIndex });
  const s = fig.dims.scale;
  if (act === 'ankles_under' && !norm.open) {
    return { combo, ok: false, refused: true, reason: `Seat "${seatKey}" is closed below, so the ankles cannot tuck underneath.`, violations: [] };
  }
  if (act === 'foot_on_rung' && !norm.rail) {
    return { combo, ok: false, refused: true, reason: `Seat "${seatKey}" has no foot rail or rung.`, violations: [] };
  }
  const sidesToTry = sidePref === 'right' ? ['right', 'left'] : ['left', 'right'];
  let solved = null;
  let chosenSide = sidePref;
  let lastFailReason = '';

  for (const side of sidesToTry) {
    if (act === 'ankle_on_knee') {
      const room = side === 'left' ? norm.armClearL : -norm.armClearR;
      if (room < 0.35 * s) {
        lastFailReason = `Armrests are too close on the ${side} side (${(room * 100).toFixed(0)} cm) for ${act}.`;
        continue;
      }
    }
    let cand = solveSittingLegs(fig, act, side, norm);
    if (!cand.ok && act === 'foot_on_rung') {
      const both = solveSittingLegs(fig, act, side, norm, { bothOnRail: true });
      if (both.ok) cand = both;
    }
    if (cand.ok) {
      solved = cand;
      chosenSide = side;
      break;
    }
    lastFailReason = reasonFromSolveWhy(act, side, norm, cand.why);
  }

  if (!solved) {
    return {
      combo,
      ok: false,
      refused: true,
      reason: lastFailReason || `Legs or shoes cannot clear cleanly in ${act} on "${seatKey}".`,
      violations: [],
    };
  }

  const built = clearSittingPose(fig, norm, solved);
  const body = auditBodies({ root, figures: fig, evalFrame: () => built.pose, frames: [0], stage: 'exact', things: true });
  const planShell = makeSittingPlanShell(fig, norm, act, chosenSide, solved, built);
  fig.applyPose(built.pose);
  const sitting = auditSitting(fig, planShell, { frames: [0] });
  const violations = [...body.violations, ...sitting.violations];

  return {
    combo,
    ok: violations.length === 0,
    refused: false,
    reason: null,
    body,
    sitting,
    violations,
  };
}

// ── Fit Table Audit Gate (`auditFitTable`) ───────────────────────────────────

/**
 * Audits an array of combinations (or pre-evaluated combination results) for zero silent clips,
 * explicit refusal reasons on every non-passing case, and optional 100% pairwise coverage.
 *
 * @param {Array<object>} combos - Combination specs (evaluated via `evaluator`) or pre-evaluated results
 * @param {object} [opts]
 * @param {Function} [opts.evaluator=evaluateCombination]
 * @param {object} [opts.axes=null] - When set, verifies 100% 2-way pair coverage across `combos`
 * @param {object} [opts.atelier=null] - Shared atelier reused across evaluations
 * @returns {object} Report wrapped in `withChecked()`
 */
export function auditFitTable(combos, opts = {}) {
  if (!Array.isArray(combos)) throw new TypeError('auditFitTable: combos must be an array');
  const evaluator = opts.evaluator || evaluateCombination;
  const atelier = opts.atelier || createAtelier('archival_paper');
  const violations = [];
  const results = [];

  let passed = 0;
  let refused = 0;
  let silentClips = 0;
  let unreasoned = 0;

  for (let i = 0; i < combos.length; i++) {
    const item = combos[i];
    const isPreEvaluated = item && typeof item === 'object' && typeof item.ok === 'boolean' && 'combo' in item;
    let res;
    try {
      res = isPreEvaluated ? item : evaluator(item, { ...opts, atelier });
    } catch (err) {
      violations.push({
        code: 'EVALUATION_ERROR',
        index: i,
        combo: isPreEvaluated ? item.combo : item,
        message: `Combination #${i} threw an unhandled error: ${err?.message || String(err)}`,
      });
      continue;
    }
    results.push(res);

    if (res.ok === true) {
      if (Array.isArray(res.violations) && res.violations.length > 0) {
        silentClips++;
        violations.push({
          code: 'SILENT_CLIP',
          index: i,
          combo: res.combo,
          violations: res.violations,
          message: `Combination #${i} marked ok=true despite ${res.violations.length} body/sitting violation(s).`,
        });
      } else {
        passed++;
      }
    } else if (res.refused === true) {
      if (typeof res.reason !== 'string' || res.reason.trim().length < 4) {
        unreasoned++;
        violations.push({
          code: 'MISSING_REFUSAL_REASON',
          index: i,
          combo: res.combo,
          message: `Combination #${i} refused without a clear non-empty reason.`,
        });
      } else {
        refused++;
      }
    } else if (Array.isArray(res.violations) && res.violations.length > 0) {
      silentClips++;
      const top = res.violations.slice(0, 3).map((v) => `${v.code || 'CLIP'}:${v.partA || ''}/${v.partB || v.with || ''}${Number.isFinite(v.measured) ? `(${Math.round(v.measured * 1000)}mm)` : ''}`).join(', ');
      violations.push({
        code: 'SILENT_CLIP',
        index: i,
        combo: res.combo,
        violations: res.violations,
        message: `Combination #${i} (${JSON.stringify(res.combo)}) clipped silently: ${top}`,
      });
    } else {
      unreasoned++;
      violations.push({
        code: 'MISSING_REFUSAL_REASON',
        index: i,
        combo: res.combo,
        message: `Combination #${i} failed (ok=false) without refusal flag or reason.`,
      });
    }
  }

  let coverage = null;
  if (opts.axes) {
    const rawCombos = results.map((r) => r.combo);
    coverage = verifyPairCoverage(rawCombos, opts.axes);
    if (!coverage.ok) {
      violations.push({
        code: 'PAIR_UNCOVERED',
        missing: coverage.missingPairs.slice(0, 10),
        message: `Fit table missed ${coverage.missingPairs.length}/${coverage.totalPairs} required pairs (e.g., ${coverage.missingPairs.slice(0, 3).join(', ')}).`,
      });
    }
  }

  const checked = {
    combinations: results.length,
    outcomes: passed + refused + silentClips + unreasoned,
    ...(coverage ? { pairs: coverage.coveredPairs } : {}),
  };

  return withChecked(
    {
      ok: violations.length === 0,
      violations,
      results,
      summary: Object.freeze({
        total: results.length,
        passed,
        refused,
        silentClips,
        unreasoned,
        coverage,
      }),
    },
    checked,
    { name: 'auditFitTable' },
  );
}
