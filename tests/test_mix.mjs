#!/usr/bin/env node
/**
 * NEngine Mix Suite: Distance Tone, Openings, Step-Back, and Checks on a Finished Mix (offline)
 *
 * Every signal is computed here; no recording is used. Three conditions differ in sample rate, length of
 * the loop, and distance. Loudness and peaks are compared with values that follow from their
 * definition, and every rule of `auditSoundtrack` has to find a planted fault.
 *
 * Run: node tests/test_mix.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as A from '../src/audio/index.js';
import { proveAudit } from '../src/validation/index.js';

const CONDITIONS = [
  { rate: 48000, seconds: 12, distance: 5 },
  { rate: 44100, seconds: 10, distance: 9 },
  { rate: 32000, seconds: 14, distance: 20 },
];

let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const near = (a, b, tol, message) => { assert.ok(Math.abs(a - b) <= tol, `${message}: ${a} against ${b}`); passed++; };
const throws = (fn, kind, message) => { assert.throws(fn, kind, message); passed++; };
const codes = (r) => [...new Set(r.violations.map((v) => v.code))].sort();
const says = (r) => r.violations.map((v) => v.message).join(' | ');

const sine = (hz, amp, seconds, rate, phase = 0) => Float64Array.from({ length: Math.round(seconds * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate + phase));
const rms = (x, from = 0) => Math.sqrt(x.slice(from).reduce((s, v) => s + v * v, 0) / (x.length - from));
const dB = (x) => 20 * Math.log10(x);

/** Gain in dB of a filter chain at one frequency, once it has settled. */
function gainAt(filters, hz, rate) {
  const x = sine(hz, 0.5, 0.6, rate), from = Math.round(0.3 * rate);
  return dB(rms(A.filterSamples(x, filters), from) / rms(x, from));
}

function testTone() {
  for (const { rate, distance } of CONDITIONS) {
    const tone = A.distanceTone(distance), filters = A.toneFilters(tone, rate);
    near(gainAt(filters, tone.highHz, rate) - gainAt(filters, 1000, rate), -3, 0.5, `${distance} m: 3 dB of treble are gone at ${tone.highHz} Hz`);
    near(gainAt([filters[1]], 40, rate), -tone.bodyDb, 0.5, `${distance} m: the body is taken off`);
    near(gainAt([filters[1]], 2000, rate), 0, 0.3, 'and the voice itself is not');
    ok(gainAt(filters, 50, rate) < -12, 'the boom of a near microphone is gone');
    const far = A.distanceTone(3 * distance);
    ok(far.highHz < tone.highHz && far.bodyDb >= tone.bodyDb, 'farther is duller and thinner');
    ok(A.distanceTone(distance, { turned: 1 }).highHz < 0.5 * tone.highHz, 'a back turned takes more than half of the treble range');
    const behind = A.distanceTone(distance, { highHz: 900 }).highHz;
    ok(behind < 900 && behind > 800, 'glass takes most of the treble, the way a little more');

    const knock = sine(700, 0.5, 0.1, rate, Math.PI / 2);
    const soft = A.applyTone(knock, A.distanceTone(distance, { event: true }), rate), hard = A.applyTone(knock, tone, rate);
    const n = Math.round(0.004 * rate), first = (x) => rms(x.slice(0, n));
    ok(first(soft) < 0.5 * first(hard), 'a knock loses its hard edge');
    near(dB(rms(soft, Math.round(0.03 * rate)) / rms(hard, Math.round(0.03 * rate))), 0, 0.01, 'and nothing after it');
    ok(soft.length === knock.length && knock[0] === 0.5, 'the samples given are not changed');

    const talk = A.planPlacement({ level: 'voice_normal', position: [0, 1.6, -distance] }, { space: 'street' });
    const step = A.planPlacement({ level: 'step_shoe', position: [0, 0, -distance] }, { space: 'street' });
    ok(talk.tone.softenMs === 0 && step.tone.softenMs > 0, 'steps start softly, voices do not');
    near(step.tone.highHz / talk.tone.highHz, 1, 0.1, 'voices and steps lose the same on the same way');
    ok(A.planPlacement({ level: 'voice_normal', position: [0, 1.6, -distance], obstruction: 'closed_door' }).tone.highHz < talk.tone.highHz, 'a door in between is heard');
    ok(A.planPlacement({ level: 'street_quiet', position: [0, 0, -1] }).tone === null, 'a bed at the listener keeps its tone');
  }
  for (const bad of [0, -1, NaN]) throws(() => A.distanceTone(bad), RangeError, 'a distance is positive');
  throws(() => A.toneFilters(A.distanceTone(5), 0), RangeError, 'a rate is needed');
}

function testPlaces() {
  for (const { distance: d, rate } of CONDITIONS) {
    const ear = [0, 1.6, d], source = [0, 1.6, 0];
    const [echo, ...more] = A.firstEchoes(source, ear, [{ axis: 0, at: -3, strength: 0.4 }]);
    const way = Math.hypot(6, d);
    ok(!more.length, 'one wall, one echo');
    near(echo.delay, (way - d) / A.SPEED_OF_SOUND_AIR, 1e-9, 'late by the longer way');
    near(echo.gain, (0.4 * d) / way, 1e-9, 'and weaker by it');
    ok(!A.firstEchoes(source, ear, [{ axis: 2, at: d / 2, strength: 0.4 }]).length, 'a wall between the two throws nothing back');
    const list = A.firstEchoes(source, ear, [{ axis: 0, at: -9, strength: 0.4 }, { axis: 1, at: 0, strength: 0.3 }]);
    ok(list.length === 2 && list[0].delay < list[1].delay, 'the nearer surface answers first');
    ok(gainAt(A.echoFilters(rate), A.ECHO_DIP.hz, rate) < -6, 'echoes lose what makes a corridor');

    // A person two metres inside a room to the right, the door straight ahead.
    const listener = { position: [0, 1.6, d], right: [1, 0, 0] };
    const inside = { level: 'voice_normal', position: [1.5, 1.6, -1.5] }, door = { position: [0, 1.6, 0] };
    const out = A.planThroughOpening(inside, { opening: door, listener });
    near(out.distance, Math.hypot(1.5, 1.5) + d, 1e-9, 'the sound goes to the door and on');
    ok(Math.abs(out.pan) < 1e-9, 'and comes from the door, not through the wall');
    const free = A.planPlacement(inside, { listener, space: 'street' });
    ok(out.lufs < free.lufs - 2 && out.tone.highHz < free.tone.highHz, 'weaker and duller than in the open');
    ok(A.planThroughOpening(inside, { opening: { ...door, kind: 'glass' }, listener }).lufs < out.lufs, 'glass takes more');
    const room = { volume: 60, surfaces: [{ area: 20, material: 'oak' }, { area: 70, material: 'plaster' }] };
    const deep = (z) => A.planThroughOpening({ ...inside, position: [0, 1.6, z] }, { opening: door, listener, room }).roomReverbDb;
    ok(deep(-4) > deep(-1), 'deeper in the room, more room');
    ok(out.roomReverbDb === null && out.echoes === A.ROOM_ECHOES, 'without a room the short echoes stand in for it');
    throws(() => A.planThroughOpening(inside, { opening: { ...door, kind: 'curtain' }, listener }), RangeError, 'an unknown opening is refused');
    throws(() => A.planThroughOpening(inside, { listener }), RangeError, 'an opening has a place');
  }
}

function testStepBack() {
  const lines = [{ start: 4, end: 6 }];
  near(A.stepBackDb(5, lines), -2, 1e-12, 'the rest gives way by 2 dB');
  for (const t of [0, 3.5, 6.6, 9]) near(A.stepBackDb(t, lines), 0, 1e-9, `and is back at ${t} s`);
  let fastest = 0;
  for (let t = 3; t < 7; t += 0.01) fastest = Math.max(fastest, Math.abs(A.stepBackDb(t + 0.01, lines) - A.stepBackDb(t, lines)));
  ok(fastest < 0.08, 'slowly, without a step');
  near(A.stepBackDb(11.8, [{ start: 0, end: 1 }], { period: 12 }), A.stepBackDb(-0.2, [{ start: 0, end: 1 }]), 1e-12, 'a loop makes way before its first line');
}

function testMeters() {
  for (const { rate } of CONDITIONS) {
    // By definition a 1 kHz tone at -23 dBFS peak in both channels reads -23 LUFS.
    const tone = sine(997, 10 ** (-23 / 20), 4, rate);
    near(A.integratedLoudness([tone, tone], rate), -23, 0.1, `${rate} Hz: loudness of a tone`);
    near(A.integratedLoudness(tone, rate), -26, 0.1, 'one channel reads 3 dB less');
    const quiet = Float64Array.from([...tone, ...new Float64Array(tone.length)]);
    near(A.integratedLoudness([quiet, quiet], rate), -23, 0.25, 'silence does not count');
    ok(A.integratedLoudness(new Float64Array(rate), rate) === -Infinity, 'silence alone has no loudness');
    // A quarter-rate tone whose samples all miss its crest by 3 dB.
    const between = sine(rate / 4, 10 ** (-1 / 20), 0.5, rate, Math.PI / 4);
    const peak = A.limiterReserve(between, { ceilingDbtp: -1.5, sampleRate: rate });
    near(peak.peakDbtp, -1, 0.35, 'a crest between two samples is seen');
    ok(peak.spots.length > 0 && A.limiterReserve(between, { ceilingDbtp: -0.5, sampleRate: rate }).spots.length === 0, 'and only counted above the ceiling');
  }
}

const streets = new Map();
/** Many steady tones that close their circle, at -30 dB. */
function streetOf({ rate, seconds }) {
  if (streets.has(rate)) return streets.get(rate);
  const n = rate * seconds, street = new Float64Array(n);
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let k = 0; k < 90; k++) {
    const cycles = Math.round(seconds * (120 * 2 ** (random() * 5))), phase = 2 * Math.PI * random();
    for (let i = 0; i < n; i++) street[i] += Math.sin((2 * Math.PI * cycles * i) / n + phase);
  }
  const level = 10 ** ((-30 - dB(rms(street))) / 20);
  streets.set(rate, street.map((v) => v * level));
  return streets.get(rate);
}

/** Three lines of buzzing speech over such a street; every option plants one fault. */
function scene({ rate, seconds }, { over = 6.5, quietLine = 0, spike = 0, drift = 0, knock = null, click = 0, hum = 0 } = {}) {
  const n = rate * seconds, street = streetOf({ rate, seconds }), voice = new Float64Array(n);
  const lines = [[1.5, 3], [4, 5.2], [6.5, 8]].map(([start, end], k) => ({ id: `line.${k}`, start, end }));
  lines.forEach((l, k) => {
    for (let i = Math.round(l.start * rate); i < Math.round(l.end * rate); i++) {
      const t = i / rate - l.start, beat = Math.abs(Math.sin(Math.PI * 4 * t)) ** 0.5;
      let s = 0;
      for (let h = 1; h < 12; h++) s += Math.sin(2 * Math.PI * 150 * h * t) / h;
      voice[i] = s * beat * (k === 1 ? 10 ** (-quietLine / 20) : 1);
    }
  });
  const scale = (x, db) => x.map((v) => v * 10 ** (db / 20));
  let rest = Float64Array.from(street);
  if (hum) rest = rest.map((v, i) => v + hum * Math.sin((2 * Math.PI * Math.round(40 * seconds) * i) / n));
  const loud = scale(voice, over - A.voicesOverStreet(voice, street, lines, { sampleRate: rate }).mean);
  rest = rest.map((v, i) => v * 10 ** ((drift * (i < 3 * rate ? 1 : 0)) / 20));
  const hit = (at, amp) => { for (let i = 0; i < 0.08 * rate; i++) { const j = Math.round(at * rate) + i; if (j < n) rest[j] += amp * Math.exp((-60 * i) / rate) * Math.sin((2 * Math.PI * 900 * i) / rate); } };
  if (spike) hit(9, spike);
  if (knock !== null) hit(knock, 0.45);
  if (click) for (let i = 0; i < 40; i++) rest[i] += click * (1 - i / 40);
  return { stems: { voices: loud, rest: Float64Array.from(rest), lines }, options: { sampleRate: rate, loop: true, targetLufs: -20, ceilingDbtp: -3 } };
}

function testSoundtrack() {
  for (const c of CONDITIONS) {
    const run = (o) => { const s = scene(c, o); return A.auditSoundtrack(s.stems, s.options); };
    const proof = proveAudit(() => run({}), [
      { name: 'voices pasted on top', code: 'VOICES_TOO_CLOSE', run: () => run({ over: 12 }) },
      { name: 'voices that sink into the street', code: 'VOICES_SUNK', run: () => run({ over: 2 }) },
      { name: 'one line that is buried', code: 'LINE_BURIED', run: () => run({ quietLine: 12 }) },
      { name: 'a knock that the limiter has to press', code: 'LIMITER_DEEP', run: () => run({ spike: 1.2 }) },
      { name: 'a bed that jumps at the join', code: 'JOIN_LEVEL', run: () => run({ drift: 5 }) },
      { name: 'a knock in the last half second', code: 'JOIN_EVENT', run: () => run({ knock: c.seconds - 0.3 }) },
      { name: 'a knock in the first half second', code: 'JOIN_EVENT', run: () => run({ knock: 0.1 }) },
      { name: 'a wave that does not close', code: 'JOIN_CLICK', run: () => run({ click: 0.5 }) },
    ], { name: 'auditSoundtrack' });
    ok(proof.ok, `${c.rate} Hz: ${says(proof)}`);
    near(proof.voicesOver.mean, 6.5, 0.05, 'the voices stand where they were put');
    ok(proof.checked.lines === 3 && proof.checked.samples === c.rate * c.seconds, 'and all of it was looked at');
    ok(new Set(proof.planted.flatMap((p) => p.codes)).size === A.MIX_VIOLATION_CODES.length, 'every rule has found its fault');
    const pressed = run({ spike: 1.2 }).violations.find((v) => v.code === 'LIMITER_DEEP');
    near(pressed.time, 9, 0.05, 'the place is named');
    ok(run({ knock: c.seconds / 2 + 2 }).join.endEventDb < 5, 'the same knock elsewhere does not mark the join');

    // A low hum that nobody hears must not move the measure, although it doubles the plain level.
    const plain = scene(c), low = scene(c, { hum: 0.06 });
    const over = (s) => A.voicesOverStreet(s.stems.voices, s.stems.rest, s.stems.lines, { sampleRate: c.rate }).mean;
    ok(dB(rms(low.stems.rest) / rms(plain.stems.rest)) > 3, 'a hum of 40 Hz raises the plain level');
    near(over(low), over(plain), 1.6, 'and hardly the weighted one');
    const stereo = (x) => [x, x];
    near(A.voicesOverStreet(stereo(plain.stems.voices), stereo(plain.stems.rest), plain.stems.lines, { sampleRate: c.rate }).mean, over(plain), 1e-9, 'one or two channels, one answer');
  }
  const s = scene(CONDITIONS[2]);
  assert.deepEqual(codes(A.auditSoundtrack({ ...s.stems, lines: [] }, s.options)), ['NOTHING_CHECKED']); passed++;
  throws(() => A.auditSoundtrack({ ...s.stems, rest: s.stems.rest.slice(1) }, s.options), RangeError, 'stems have one length');
  throws(() => A.voicesOverStreet(s.stems.voices, s.stems.rest, [{ id: 'x', start: 2, end: 2 }]), RangeError, 'a line has a length');
  throws(() => A.measureJoin(new Float64Array(100)), RangeError, 'a join needs sound on both sides');
}

export function runMixTests() {
  passed = 0;
  testTone();
  testPlaces();
  testStepBack();
  testMeters();
  testSoundtrack();
  console.log(`Mix suite passed (${passed} checks, 3 sample rates, ${A.MIX_VIOLATION_CODES.length} rules with planted faults).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) runMixTests();
