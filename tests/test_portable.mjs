#!/usr/bin/env node
/**
 * NEngine Portable Test Measures Suite
 *
 * Proves the two measures of `portable.mjs` that other suites rely on:
 *   1. A fingerprint notices a change of 1e-5 in one value anywhere in a stream, a lost, added or moved
 *      value, and a changed name, text or switch.
 *   2. It does not notice last-bit differences, even when every value has one.
 *   3. Pace does not depend on the machine but on the work, and too much work fails.
 *
 * Run: node tests/test_portable.mjs
 */

import assert from 'node:assert/strict';
import { FINGERPRINT_TOLERANCE, assertFingerprint, assertPace, createFingerprint, fingerprintOf, measurePace } from './portable.mjs';

let passed = 0;
function test(name, run) {
  const note = run();
  passed++;
  console.log(`  [PASS] ${name}${note ? `: ${note}` : ''}`);
}

const N = 200000;
const stream = Float64Array.from({ length: N }, (_, i) => 3 * Math.sin(i * 0.37) + ((i * 7919) % 101) * 0.05);
const reference = fingerprintOf(stream);
const offBy = (a) => Math.max(...a.sums.map((s, k) => Math.abs(s - reference.sums[k])));
const differs = (value, ref, label) => assert.throws(() => assertFingerprint(fingerprintOf(value), ref, label), assert.AssertionError, label);

test('a change of 1e-5 in one single value is noticed, wherever it is', () => {
  let least = Infinity;
  for (const at of [0, 1, 777, N >> 1, N - 1]) for (const by of [1e-5, -1e-5]) {
    const changed = stream.slice();
    changed[at] += by;
    differs(changed, reference, `value ${at} by ${by}`);
    least = Math.min(least, offBy(fingerprintOf(changed)));
  }
  assert.ok(least > 0.99e-5, `a sum moved by only ${least}`);
  // The weight of every place: a stream of one number after that many zeros.
  const probe = new Float64Array(300);
  for (let i = 0; i < probe.length; i++) {
    probe.fill(0);
    probe[i] = 1;
    for (const w of fingerprintOf(probe).sums) assert.ok(w >= 1 && w < 2, `weight ${w} at ${i}`);
  }
  return `a sum moves by at least ${least.toExponential(1)}, tolerance ${FINGERPRINT_TOLERANCE}`;
});

test('two changes that cancel in a plain sum are noticed', () => {
  const changed = stream.slice();
  changed[10] += 1e-5;
  changed[4711] -= 1e-5;
  differs(changed, reference, 'opposite changes');
  const swapped = stream.slice();
  [swapped[3], swapped[4]] = [swapped[4], swapped[3]];
  differs(swapped, reference, 'two values in the wrong order');
});

test('a last-bit difference in every value is not noticed', () => {
  const bits = new BigUint64Array(1);
  const float = new Float64Array(bits.buffer);
  let off = 0;
  for (const pattern of [() => 1n, (i) => (i % 2 ? 1n : -1n), (i) => ((i * 2654435761) % 7 < 3 ? 1n : -1n)]) {
    const changed = stream.map((v, i) => {
      float[0] = v;
      if (v !== 0) bits[0] += pattern(i);
      return float[0];
    });
    const seen = fingerprintOf(changed);
    assertFingerprint(seen, reference, 'last bits');
    off = Math.max(off, offBy(seen));
  }
  assert.ok(off > 0, 'the control changed nothing');
  return `${N} values, sums off by ${off.toExponential(1)}`;
});

test('names, texts, switches and the number of values have to match', () => {
  const pose = { name: 'A', feet: [{ planted: true, pos: [0.1, 0, 0.2] }, { planted: false, pos: [0.3, 0, 0.2] }], quat: null };
  const ref = fingerprintOf(pose);
  assertFingerprint(fingerprintOf(structuredClone(pose)), ref, 'the same again');
  assertFingerprint(fingerprintOf({ ...pose, extra: undefined }), ref, 'an undefined field does not count');
  for (const [label, change] of [
    ['switch', (p) => { p.feet[0].planted = false; }],
    ['text', (p) => { p.name = 'B'; }],
    ['key', (p) => { p.feet[1].place = p.feet[1].pos; delete p.feet[1].pos; }],
    ['null', (p) => { p.quat = 0; }],
    ['value more', (p) => { p.feet[0].pos.push(0); }],
    ['value less', (p) => { p.feet[1].pos.pop(); }],
    ['grouping', (p) => { p.feet[0].pos = [[0.1, 0], 0.2]; }],
    ['not a number', (p) => { p.feet[0].pos[1] = NaN; }],
  ]) {
    const changed = structuredClone(pose);
    change(changed);
    differs(changed, ref, label);
  }
  class Vector { x = 1; }
  for (const odd of [new Vector(), () => 1, Symbol('a'), undefined]) assert.throws(() => createFingerprint().add(odd), TypeError);
});

test('values may come in pieces', () => {
  const whole = createFingerprint().add(1, 2.5, 'a', 3).result();
  assert.deepEqual(createFingerprint().add(1).add(2.5, 'a').add(3).result(), whole);
  const typed = createFingerprint().add(new Float32Array([1, 2])).result();
  assert.deepEqual(createFingerprint().add([1, 2]).result(), typed);
});

test('pace grows with the work, and too much work fails', () => {
  let sum = 0;
  const work = (n) => () => { for (let i = 0; i < n * 200000; i++) sum += Math.sqrt(i + sum % 3); };
  const one = measurePace(work(4));
  const eight = measurePace(work(32));
  const growth = eight.pace / one.pace;
  assert.ok(growth > 4 && growth < 16, `eight times the work costs ${growth.toFixed(1)} times as much`);
  assert.throws(() => assertPace('too much', work(32), one.pace), /too slow/);
  assert.match(assertPace('own time', () => 0, 0.001), /^own time: 0\.000 units/);
  return `8 times the work, ${growth.toFixed(1)} times the cost`;
});

console.log(`\nPORTABLE MEASURES SUITE PASSED (${passed}/${passed})`);
