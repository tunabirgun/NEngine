/**
 * Two measures that hold on every machine a test may run on: another V8, another processor, a busy host.
 *
 * `createFingerprint()` and `assertFingerprint()` compare a long stream of values with a reference written into
 * a test. A hash over raw doubles turns with the last bit of a sine, and that bit differs between V8 versions
 * and between processors. Here the numbers go into a few weighted sums, compared within a tolerance; keys,
 * strings, booleans, and the number and order of the values have to match exactly.
 *
 * `assertPace()` limits what a piece of work may cost, in units of a fixed piece of work timed beside it, so
 * that a slow or busy machine slows both.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';

// ── Fingerprints ─────────────────────────────────────────────────────────────

const SUMS = 3; // changes that cancel in one sum do not in the others

/** Weight in [1, 2) of value `i` in sum `k`: integer arithmetic alone, so the same everywhere. */
function weight(i, k) {
  let h = Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(k + 1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return 1 + ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/**
 * Collects values with `add(...values)`: numbers, strings, booleans, null, arrays, typed arrays and plain
 * objects of them. `result()` is what a test stores: `{ count, exact, sums }`.
 */
export function createFingerprint() {
  const exact = createHash('sha256');
  const sums = new Float64Array(SUMS);
  const lost = new Float64Array(SUMS); // what rounding took from each sum (Neumaier), or millions of values add up to noise
  let count = 0;
  let run = 0;
  const token = (text) => {
    if (run) exact.update(`#${run}`);
    run = 0;
    exact.update(text);
  };
  const number = (v) => {
    for (let k = 0; k < SUMS; k++) {
      const x = v * weight(count, k);
      const s = sums[k] + x;
      lost[k] += Math.abs(sums[k]) >= Math.abs(x) ? sums[k] - s + x : x - s + sums[k];
      sums[k] = s;
    }
    count++;
    run++;
  };
  const visit = (v) => {
    if (typeof v === 'number' && Number.isFinite(v)) {
      number(v);
    } else if (Array.isArray(v) || ArrayBuffer.isView(v)) {
      token('[');
      for (let i = 0; i < v.length; i++) visit(v[i]);
      token(']');
    } else if (v && typeof v === 'object') {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new TypeError(`fingerprint: cannot take a ${proto.constructor?.name}`);
      token('{');
      for (const key of Object.keys(v)) {
        if (v[key] === undefined) continue;
        token(JSON.stringify(key));
        visit(v[key]);
      }
      token('}');
    } else if (v === null || typeof v === 'boolean' || typeof v === 'number') {
      token(`${v};`);
    } else if (typeof v === 'string') {
      token(JSON.stringify(v));
    } else {
      throw new TypeError(`fingerprint: cannot take a ${typeof v}`);
    }
  };
  return {
    add(...values) {
      for (const v of values) visit(v);
      return this;
    },
    result: () => ({
      count,
      exact: exact.copy().update(`#${run}`).digest('hex').slice(0, 16),
      sums: Array.from(sums, (s, k) => s + lost[k]),
    }),
  };
}

export const fingerprintOf = (value) => createFingerprint().add(value).result();

/**
 * Largest difference of a sum that still counts as the same movement. Between Node 22 and 25, on arm64 and
 * x64, the sums of all stored streams differ by at most 1.1e-13; a change of 1e-5 in one value moves them by
 * 1e-5 or more.
 */
export const FINGERPRINT_TOLERANCE = 1e-8;

/** Compares a fingerprint with the reference written into a test. */
export function assertFingerprint(actual, reference, label) {
  const off = Math.max(...actual.sums.map((s, k) => Math.abs(s - reference.sums[k])));
  let what = '';
  if (actual.count !== reference.count) what = `${actual.count} numbers instead of ${reference.count}`;
  else if (actual.exact !== reference.exact) what = 'names, texts, switches or the order of the values differ';
  else if (!(off <= FINGERPRINT_TOLERANCE)) what = `the sums differ by ${off.toExponential(2)} (at most ${FINGERPRINT_TOLERANCE})`;
  assert.ok(!what, `${label}: ${what}; now ${JSON.stringify(actual)}`);
}

// ── Pace ─────────────────────────────────────────────────────────────────────

let sink = 0;

/** The unit of pace: 20,000 products of 4x4 matrices with square roots, a lookup and a small object each. */
function yardstick() {
  const a = new Float64Array(16).map((_, i) => 0.3 + ((i * 7) % 11) * 0.05);
  const b = Array.from(a);
  const seen = new Map();
  for (let n = 0; n < 20000; n++) {
    let norm = 0;
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
      const v = a[r] * b[4 * c] + a[r + 4] * b[4 * c + 1] + a[r + 8] * b[4 * c + 2] + a[r + 12] * b[4 * c + 3];
      norm += v * v;
      b[(4 * c + r + n) & 15] = v;
    }
    const by = 2 / Math.sqrt(norm + 1e-9);
    for (let i = 0; i < 16; i++) b[i] = b[i] * by + 0.01;
    const last = seen.get(n & 255);
    seen.set(n & 255, { by, n: last ? last.n + 1 : 0 });
  }
  sink += b[0] + seen.size;
}

const timed = (work) => {
  const t0 = performance.now();
  const own = work();
  return typeof own === 'number' ? own : performance.now() - t0;
};

/**
 * Cost of `work()` in units of the yardstick. Both take turns `runs` times and the least time of each counts,
 * which leaves out most of what other processes take. `work` may return the milliseconds that count, when only
 * a part of it is meant.
 *
 * Pace takes out most of the speed of a machine, not all: the same work reads up to 2.5 times as much on x64 as
 * on arm64. So the limits in the suites are about five times the largest pace, or more, measured with Node 22 and 25, on
 * both, with other work on every core. An endless loop is for the time limit of `scripts/run_tests.mjs`.
 */
export function measurePace(work, { runs = 5 } = {}) {
  let ms = Infinity;
  let unit = Infinity;
  yardstick();
  for (let i = 0; i < runs; i++) {
    unit = Math.min(unit, timed(yardstick));
    ms = Math.min(ms, timed(work));
  }
  unit = Math.min(unit, timed(yardstick));
  return { pace: ms / unit, ms, unit };
}

/** Fails when `work()` costs more than `limit` units, and returns a line with the numbers. */
export function assertPace(label, work, limit, options) {
  const { pace, ms, unit } = measurePace(work, options);
  const text = `${label}: ${pace.toFixed(3)} units of at most ${limit} (${ms.toFixed(2)} ms, unit ${unit.toFixed(2)} ms)`;
  assert.ok(pace <= limit, `${text}: too slow`);
  return text;
}
