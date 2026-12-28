#!/usr/bin/env node
/**
 * NEngine Audio Suite: Catalogs, Levels, Placement, Bridge, Audits, and Client (offline)
 *
 * Every audit rule has three conditions that pass and a negative control that is caught. Clip rows
 * are made up. How the audit compares with a listener is stated in `src/audio/audit.js`.
 *
 * Run: node NEngine/tests/test_audio_library.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as A from '../src/audio/index.js';
import { cuesFromLandings } from '../src/audio/bridge.js';
import NEngine from '../src/index.js';
import { createAtelier } from '../src/core/atelier.js';
import { THREE } from '../src/core/three.js';
import { createWeather, exportWeatherTrack } from '../src/core/weather.js';
import { createFigure, planWalk } from '../src/characters/index.js';
import { INDOOR_SETTINGS_KEYS, createIndoorSetting } from '../src/library/settings_indoor.js';
import { OUTDOOR_SETTING_KEYS } from '../src/library/settings_outdoor.js';
import { planBurn } from '../src/library/burning.js';

const near = (a, b, tol, label) => assert.ok(Math.abs(a - b) <= tol, `${label}: ${a} against ${b}`);
const codes = (r) => r.violations.map((v) => v.code);

// ── Measured rows ───────────────────────────────────────────────────────────

const row = (o) => ({ lufs: -30, clippedRuns: 0, activeFraction: 0.5, narrowPeakShareDb: -15, flatness1to6k: 0.2, voicedFraction: 0.3, peakOverFloorDb: 35, eventSalienceDb: 5, seamJumpDb: -5, seamStepRatio: 0.1, ioiTrend: null, pulseHz: 18, pulseProminenceDb: 5, ...o, bands: { sub: 0.01, bass: 0.2, lowMid: 0.4, mid: 0.29, highMid: 0.08, air: 0.02, ...o.bands } });

/** Rows made up for these tests, with round values a sound of that kind could have. */
const TYPICAL = {
  water_run_brook: row({ lufs: -40, activeFraction: 1, flatness1to6k: 0.5, voicedFraction: 0.1, peakOverFloorDb: 12 }),
  waves_pebbles_small: row({ activeFraction: 0.8, flatness1to6k: 0.75, voicedFraction: 0, eventSalienceDb: 12 }),
  wind_sail: row({ activeFraction: 0.9, flatness1to6k: 0.3, voicedFraction: 0.1, eventSalienceDb: 10, bands: { sub: 0.5 } }),
  crack_wood_twig: row({ activeFraction: 0.25, flatness1to6k: 0.75, voicedFraction: 0, peakOverFloorDb: 45, bands: { highMid: 0.3, air: 0.3 } }),
  birds_town_pigeons_coo: row({ activeFraction: 0.9, flatness1to6k: 0.6, voicedFraction: 0.6 }),
  cat_kitten_mew: row({ narrowPeakShareDb: -5, flatness1to6k: 0.15, voicedFraction: 0.7, bands: { highMid: 0.6 } }),
  football_drop_settle: row({ activeFraction: 0.2, ioiTrend: -0.2, peakOverFloorDb: 50 }),
  small_ball_pingpong_drop: row({ activeFraction: 0.75, ioiTrend: -0.03, peakOverFloorDb: 50 }),
};

function testCatalog() {
  const all = Object.values(A.SOUND_CATALOG);
  assert.ok(all.length >= 200, `catalog holds ${all.length} members`);
  assert.deepEqual(Object.keys(A.SOUND_GROUPS), ['liquids', 'winds', 'cracks']);
  for (const [g, families] of Object.entries(A.SOUND_GROUPS)) assert.ok(families.length >= 3 && A.querySounds({ group: g }).length >= 15, `${g} has members`);
  for (const s of all) {
    assert.ok(A.SOUND_LEVELS[s.level], `${s.key}: level class ${s.level}`);
    // The generator makes at most 30 s; beds built by hand may be longer.
    assert.ok(s.seconds >= 0.5 && s.seconds <= (s.prompt === null ? 120 : 30), `${s.key}: length`);
    for (const f of ['use', 'size', 'distance', 'intensity', 'space']) assert.ok(A.SOUND_FIELDS[f].includes(s[f]), `${s.key}: ${f} ${s[f]}`);
    assert.equal(s.use === 'loop', s.loop, `${s.key}: use and loop agree`);
    assert.equal(s.use === 'takes', s.takes > 1 && !s.loop, `${s.key}: takes`);
    assert.ok(s.prompt === null || s.prompt.length > 20, `${s.key}: prompt`);
  }
  // Three field queries, and members inside a priority family differ in at least one field.
  assert.deepEqual(A.querySounds({ family: 'waves', material: 'pebbles', size: 'small', distance: 'near' }).map((s) => s.key), ['waves_pebbles_small']);
  assert.ok(A.querySounds({ group: 'winds', space: 'indoor' }).every((s) => s.space !== 'outdoor'));
  assert.ok(A.querySounds({ year: 1600, category: 'devices' }).every((s) => s.era[0] === null));
  assert.throws(() => A.querySounds({ colour: 'red' }), /unknown field/);
  assert.throws(() => A.querySounds({ size: 'huge' }), /must be one of/);
  assert.throws(() => A.getSound('cat_opera'), /unknown sound/);
  // Retired members stay readable and leave every default choice; preferred ones come first.
  const retired = A.querySounds({ quality: 'retired' });
  assert.ok(retired.length >= 1);
  for (const r of retired) {
    assert.ok(!A.querySounds({ family: r.family }).includes(r) && A.getSound(r.key) === r, `${r.key} is retired`);
    assert.ok(![...Object.values(A.TYPICAL_SOURCES), ...Object.values(A.OUTDOOR_SOUNDS).flat()].includes(r.key), `${r.key} is not used by a setting`);
  }
  for (const cover of ['open', 'street', 'pines', 'leaves', 'grass', 'bamboo', 'sand', 'snow', 'rock']) for (const v of [1, 6, 14]) assert.notEqual(A.getSound(A.windBed(v, { cover }).sound).quality, 'retired', `wind over ${cover}`);
  for (const family of ['pour', 'crack_wood', 'waves']) assert.equal(A.getSound(family).quality, 'preferred', `${family} starts with a preferred member`);
  for (const [key, n] of [['crack_wood_twig', 4], ['break_brittle_glass', 3], ['fire_event_embers_settle', 2]]) {
    const picks = Array.from({ length: 12 }, (_, i) => A.pickTake(key, i, 7));
    assert.equal(new Set(picks).size, n, `${key} uses every recording`);
    assert.ok(picks.every((p, i) => i === 0 || p !== picks[i - 1]), `${key} never repeats back to back`);
    assert.deepEqual(picks, Array.from({ length: 12 }, (_, i) => A.pickTake(key, i, 7)));
  }
}

function testVoices() {
  const cast = A.queryVoices().filter((v) => v.name);
  assert.equal(new Set(cast.map((v) => v.key)).size, cast.length);
  for (const v of cast) {
    assert.equal(A.getVoice(v.key), v);
    assert.deepEqual(A.queryVoices({ name: v.name, languageCode: v.languageCode }), [v]);
    assert.ok(Object.isFrozen(v) && v.signature && v.pronunciation && v.description);
  }
  assert.equal(A.getVoice('tr_vakif').name, 'Vakıf');
  assert.equal(A.getVoice('en_valeria').name, 'Valeria');
  assert.deepEqual(A.queryVoices({ languageCode: 'en', name: 'Tuğba' }), []);
  for (const v of Object.values(A.VOICE_CATALOG)) {
    assert.match(v.languageCode, A.LANGUAGE_CODE_RE);
    assert.ok(!JSON.stringify(v).match(/[A-Za-z0-9]{20}/), `${v.key} holds no ID`);
  }
  assert.ok(A.queryVoices({ languageCode: 'tr' }).length >= 10);
  assert.ok(new Set(A.queryVoices({ languageCode: 'tr' }).map((v) => v.region)).size >= 7, 'Turkish voices cover seven regions');
  assert.ok(A.queryVoices({ languageCode: 'tr', minAge: 70 }).length >= 5);
  assert.throws(() => A.queryVoices({ colour: 'x' }), /unknown field/);
  for (const c of Object.values(A.VOICE_EFFORT)) assert.ok(A.SOUND_LEVELS[c]);
}

function testLevels() {
  for (const c of Object.values(A.SOUND_LEVELS)) {
    assert.ok(c.low <= c.ref && c.ref <= c.high, `${c.id}: range`);
    assert.ok(c.basis === 'estimate' || A.LEVEL_SOURCES[c.source], `${c.id}: a measured level names its source`);
  }
  // A worked example: a barber's voice, then scissors, then a purr.
  const at = (id, d = 1) => A.levelAtListener(id, { distance: d });
  assert.ok(at('voice_normal') > at('scissors') && at('scissors') > at('cat_purr'));
  near(at('dog_bark', 1) - at('dog_bark', 2), 6.02, 0.01, 'level falls 6 dB per doubling');
  assert.equal(at('surf', 1), at('surf', 50), 'beds already include distance');
  near(A.playbackLufs(58), -20, 1e-9, 'the anchor');
  near(A.playbackLufs(48), -26, 1e-9, 'below the anchor');
  near(A.playbackLufs(68), -16, 1e-9, 'above the anchor');
  let last = -Infinity;
  for (let d = 20; d <= 130; d++) { const v = A.playbackLufs(d); assert.ok(v > last, `order kept at ${d} dB`); last = v; }
  const g = A.clipGain('voice_normal', { loudness: -31, truePeak: -8 });
  near(g.gainDb, 11, 1e-9, 'gain to the planned loudness');
  near(g.limitDb, 6, 1e-9, 'limiter work is stated and the gain is kept');
  assert.throws(() => A.levelClass('loud'), /unknown level class/);
  assert.throws(() => A.levelAtListener('surf', { distance: 0 }), /distance must be positive/);
}

function testPlacement() {
  // Sabine by hand: 200 m3, 40 m2 floor and ceiling and 130 m2 of wall, all plaster.
  const surfaces = [{ material: 'plaster', area: 40 }, { material: 'plaster', area: 130 }, { material: 'plaster', area: 40 }];
  const bare = A.roomSpace({ volume: 200, surfaces }, { furnishing: 0 });
  near(bare.rt60, 0.161 * 200 / (210 * 0.04 + 0.008 * 200), 1e-9, 'reverberation time');
  assert.ok(A.roomSpace({ volume: 200, surfaces }).rt60 < bare.rt60, 'furnishing shortens it');
  near(A.absorptionOf('limestone_flagstone_and_wool_kilim'), (0.03 + 0.2) / 2, 0.06, 'compound materials average');
  for (const [x, side] of [[-3, 'left'], [0, null], [3, 'right']]) {
    const p = A.planPlacement({ level: 'voice_normal', position: [x, 1.6, -3] }, { space: 'street' });
    near(p.gains.left ** 2 + p.gains.right ** 2, 1, 1e-12, 'equal power');
    if (side) assert.ok(p.gains[side] > p.gains[side === 'left' ? 'right' : 'left'], `x ${x} plays ${side}`);
  }
  const close = A.planPlacement({ level: 'voice_normal', position: [0, 1.6, -1] }, { space: 'street' });
  const far = A.planPlacement({ level: 'voice_normal', position: [0, 1.6, -20] }, { space: 'street' });
  assert.ok(far.lufs < close.lufs && far.reverbDb > close.reverbDb && far.lowpassHz < close.lowpassHz && far.delay > close.delay, 'distance quiets, wets, dulls and delays');
  const behind = A.planPlacement({ level: 'voice_normal', position: [0, 1.6, -1], obstruction: 'closed_door' }, { space: 'street' });
  near(close.levelDb - behind.levelDb, 15, 1e-9, 'a closed door');
  assert.ok(behind.lowpassHz < close.lowpassHz);
  for (const key of OUTDOOR_SETTING_KEYS) assert.ok(A.resolveSpace(key).rt60 > 0, key);
  assert.throws(() => A.planPlacement({ level: 'scissors', position: [0, 1] }), /must be \[x, y, z\]/);
  assert.throws(() => A.resolveSpace('moon'), /unknown space/);
}

function testBridge() {
  const K = createAtelier();
  for (const key of INDOOR_SETTINGS_KEYS) {
    const { acoustics } = createIndoorSetting(K, new THREE.Group(), key).userData.info;
    const s = A.soundsForSetting(acoustics);
    assert.deepEqual(s.unknown, [], `${key}: every typical source has a sound`);
    assert.ok(s.beds.length + s.events.length >= 2, `${key}: sounds`);
    const { rt60 } = A.roomSpace(acoustics);
    assert.ok(rt60 > 0.2 && rt60 < 10, `${key}: rt60 ${rt60.toFixed(2)} s`);
  }
  for (const key of OUTDOOR_SETTING_KEYS) assert.ok(A.soundsForSetting(key).beds.length >= 1, `${key}: a bed`);
  assert.deepEqual(A.soundsForSetting({ typicalSources: ['theremin'] }).unknown, ['theremin']);

  for (const [preset, duration] of [['thunderstorm', 40], ['steady_rain', 30], ['breezy', 30]]) {
    const track = exportWeatherTrack(createWeather({ timeline: [{ preset }], duration, seed: 5 }), { fps: 30, end: duration * 30, fires: [{ seed: 3 }] });
    const cues = A.cuesFromWeather(track, { cover: 'street' });
    for (const [type, family] of [['thunder', 'thunder'], ['fire_pop', 'fire_event'], ['gust', 'gust']]) {
      const events = track.events.filter((e) => e.type === type);
      const got = cues.filter((c) => A.getSound(c.sound).family === family);
      assert.equal(got.length, events.length, `${preset}: ${type}`);
      if (type !== 'gust') events.forEach((e, i) => near(got[i].start, e.time, 1e-9, `${preset}: ${type} time`));
    }
    assert.equal(cues.some((c) => A.getSound(c.sound).family === 'rain'), track.states.some((s) => s.rain > 0.05), `${preset}: rain bed`);
    assert.ok(cues.every((c) => { const r = A.levelClass(c.level); return c.offsetDb >= r.low - r.ref && c.offsetDb <= r.high - r.ref; }), 'offsets stay inside the class');
    assert.deepEqual(cues, A.cuesFromWeather(track, { cover: 'street' }), 'same track, same cues');
  }
  assert.equal(A.thunderSound(400), 'thunder_near');
  assert.equal(A.thunderSound(9000), 'thunder_far');
  assert.throws(() => A.cuesFromWeather({}), /exportWeatherTrack/);

  for (const [height, surface] of [[1.55, 'stone'], [1.72, 'wood'], [1.89, 'snow'], [1.72, 'terrazzo']]) {
    const f = createFigure(K, new THREE.Group(), { name: 'Walker', height });
    const plan = planWalk(f, { waypoints: [[0, 0], [0, 4]], startFrame: 0, fps: 60 });
    const cues = A.cuesFromWalk(plan, { fps: 60, surface });
    assert.equal(cues.length, plan.windows.length);
    // Single steps change recording from one footfall to the next; longer clips are sliced.
    assert.ok(cues.every((c, i) => c.slice === (surface !== 'terrazzo') && (c.slice || i === 0 || c.file !== cues[i - 1].file)), `${surface}: recordings`);
    cues.forEach((c, i) => { near(c.start, plan.windows[i][1] / 60, 1e-9, 'footfall time'); assert.deepEqual(c.position, plan.footholds[i].pos); });
  }
  const landCues = cuesFromLandings([
    { who: 'Ada', foot: 0, t: 0.5, position: [-1, 0, 0.2], way: 0.15, lift: 0.02 },
    { who: 'Bora', foot: 1, t: 1.0, position: [1, 0, 0.6], way: 0.60, lift: 0.05 },
  ], { surface: 'stone', surfaceAt: (pos) => (pos[0] < 0 ? 'stone' : 'wood'), seed: 1 });
  assert.deepEqual(landCues.map((c) => c.id), ['step.Ada.0', 'step.Bora.0']);
  assert.deepEqual(landCues.map((c) => c.sound), ['steps_stone_leather_cobble', 'steps_wood_leather_boards']);
  assert.ok(landCues[1].offsetDb - landCues[0].offsetDb >= 4, '60 cm step is at least 4 dB louder than 15 cm step');
  const shortOnly = cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0.15 }], { seed: 1 })[0];
  const longOnly = cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0.60 }], { seed: 1 })[0];
  near(longOnly.offsetDb - shortOnly.offsetDb, 4.9, 1e-9, 'cuesFromLandings strength law');
  const gentle20 = cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0, lift: 0.20, speed: 0.20 }], { seed: 0 })[0];
  const stamp15 = cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0, lift: 0.12, speed: 1.50 }], { seed: 0 })[0];
  const stamp30 = cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0, lift: 0.20, speed: 3.00 }], { seed: 0 })[0];
  near(gentle20.offsetDb, -7 * (1 - 0.20 / 1.5), 1e-9, 'cuesFromLandings gentle lower stays soft');
  near(stamp15.offsetDb, 0, 1e-9, 'cuesFromLandings 1.5 m/s impact reaches full strength');
  near(stamp30.offsetDb, 2, 1e-9, 'cuesFromLandings fast stamp gains up to +2 dB');
  const prefA = cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0.5 }], { prefix: 'clipA' })[0];
  const prefB = cuesFromLandings([{ t: 2, foot: 1, position: [0, 0, 1], way: 0.5 }], { prefix: 'clipB' })[0];
  assert.deepEqual([prefA.id, prefB.id], ['clipA.figure.0', 'clipB.figure.0']);
  assert.throws(() => cuesFromLandings([], { prefix: '   ' }), RangeError);
  assert.throws(() => cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0.5 }], { surfaceAt: () => 'mud' }), /unknown surface "mud"/);
  const burn = A.cuesFromBurn(planBurn({ burnable: 0.1, rate: 2e-5, events: [{ type: 'light', t: 2 }, { type: 'draw', t: 12 }, { type: 'stub', t: 60 }] }));
  assert.deepEqual(burn.map((c) => c.sound), ['match_strike', 'cigar_draw']);
  assert.equal(A.waterBed({ kind: 'river', width: 12, speed: 1.2 }).sound, 'water_run_river');
  assert.equal(A.waterBed({ kind: 'shore', runup: 1.5 }, { bed: 'sand' }).sound, 'waves_sand_wash');
  assert.ok(A.fireBed('hearth', { heatReleaseKw: 80 }).offsetDb > A.fireBed('hearth', { heatReleaseKw: 10 }).offsetDb);
  assert.ok(A.rainBed(40).offsetDb <= 12 && A.rainBed(0) === null && A.windBed(0.2) === null);
  assert.equal(A.pourSound({ material: 'clay', capacity: 2 }).key, 'pour_clay_jug');
  const pitch = [0, 0.5, 0.95].map((fill) => A.fillPitch({ height: 0.12, radius: 0.03, fill }));
  assert.ok(pitch[0] < pitch[1] && pitch[1] < pitch[2], 'a filling glass rises in pitch');
}

function testClipAudit() {
  const { water_run_brook: brook, cat_kitten_mew: kitten } = TYPICAL;
  // Each row fails one rule clearly.
  const controls = [
    ['CLIPPED', 'dog_bark_puppy', row({ clippedRuns: 20 })],
    ['TOO_QUIET', 'cat_kitten_mew', { ...kitten, lufs: -70 }],
    ['SUB_RUMBLE', 'street_sunny_lane', row({ bands: { sub: 0.97 } })],
    ['PIERCING', 'birds_song_swallows', row({ activeFraction: 1, narrowPeakShareDb: -2, bands: { highMid: 0.2, air: 0.8 } })],
    ['WHISPER_NOISE', 'birds_town_pigeons_coo', row({ activeFraction: 1, flatness1to6k: 0.9, voicedFraction: 0 })],
    ['NO_EVENT', 'cat_kitten_mew', { ...kitten, peakOverFloorDb: 6 }],
    ['LOOP_SEAM', 'water_run_brook', { ...brook, seamJumpDb: 9 }],
    ['LOOP_SEAM', 'water_run_brook', { ...brook, seamStepRatio: 6 }],
    ['LABEL_BOUNCE', 'football_drop_settle', { ...TYPICAL.football_drop_settle, ioiTrend: 0.05 }],
    ['LABEL_PURR', 'cat_purr_sleepy', row({ pulseHz: 16, pulseProminenceDb: 4 })],
  ];
  const hiss = row({ activeFraction: 1, flatness1to6k: 0.9, voicedFraction: 0, bands: { highMid: 0.4, air: 0.5 }, narrowPeakShareDb: -11 });
  for (const limits of [A.GENERAL_CLIP_LIMITS, A.LEARNED_CLIP_LIMITS]) {
    assert.deepEqual(Object.keys(limits), Object.keys(A.GENERAL_CLIP_LIMITS), 'both sets hold the same limits');
    for (const [key, m] of Object.entries(TYPICAL)) assert.deepEqual(codes(A.auditClip(m, key, { limits })), [], `${key} passes`);
    for (const [code, key, m] of controls) assert.ok(codes(A.auditClip(m, key, { limits })).includes(code), `${code} is caught on ${key}`);
    // The same hiss is a defect in a pigeon and correct in leaves.
    assert.deepEqual(codes(A.auditClip(hiss, 'wind_leaves_courtyard', { limits })), []);
    for (const f of [26, 22, 30]) assert.ok(!codes(A.auditClip(row({ pulseHz: f, pulseProminenceDb: 12 }), 'cat_purr_sleepy', { limits })).includes('LABEL_PURR'), `purr at ${f} Hz`);
    // A standout moment in a loop is advice, not a fault.
    const loud = A.auditClip(row({ eventSalienceDb: 20 }), 'crowd_cafe_few', { limits });
    assert.ok(loud.ok && loud.notes[0].code === 'LOOP_EVENT');
  }
  // The hand-set limits are the default; the learned ones apply only when asked for.
  assert.equal(A.CLIP_LIMITS, A.GENERAL_CLIP_LIMITS);
  const between = [
    ['WHISPER_NOISE', 'birds_town_pigeons_coo', row({ activeFraction: 1, flatness1to6k: 0.72, voicedFraction: 0.1 })],
    ['SUB_RUMBLE', 'street_sunny_lane', row({ bands: { sub: 0.85 } })],
    ['PIERCING', 'birds_song_swallows', row({ activeFraction: 1, narrowPeakShareDb: -7, bands: { highMid: 0.5, air: 0.47 } })],
  ];
  for (const [code, key, m] of between) {
    assert.deepEqual(codes(A.auditClip(m, key)), [], `${key} passes by default`);
    assert.ok(codes(A.auditClip(m, key, { limits: A.LEARNED_CLIP_LIMITS })).includes(code), `${code} is flagged when the learned limits are asked for`);
  }
}

function testMixAudit() {
  const cue = (id, level, o = {}) => ({ id, level, start: 2, duration: 4, distance: 1, ...o });
  const scene = [cue('barber', 'voice_normal', { speech: true, languageCode: 'tr', reverbDb: -6, planReverbDb: -5 }), cue('scissors', 'scissors'), cue('cat', 'cat_purr')];
  const run = (cues, o = {}) => codes(A.auditMix(cues, { duration: 20, ...o }));
  // Three scenes at natural level pass.
  assert.deepEqual(run(scene), []);
  assert.deepEqual(run([cue('dog', 'dog_bark', { distance: 12 }), cue('steps', 'step_shoe', { distance: 3 }), cue('rain', 'rain_light', { start: 0, duration: 20, loop: true })], { loop: true }), []);
  assert.deepEqual(run([cue('thunder', 'thunder_far'), cue('page', 'paper'), cue('clock', 'clock_tick', { distance: 2 })]), []);
  // Negative control: a purr louder than speech.
  const purr = run([scene[0], { ...scene[2], lufs: -18 }]);
  assert.ok(purr.includes('LEVEL_ORDER') && purr.includes('LEVEL_WRONG'), `purr over speech: ${purr}`);
  assert.ok(run([scene[0], { ...scene[2], lufs: -21.5 }]).includes('LEVEL_SPACING'), 'a purr just under speech is too close');
  assert.deepEqual(run([scene[0], { ...scene[2], start: 10 }]), [], 'sounds that never overlap are not compared');
  for (const [lufs, bad] of [[-20, false], [-23, false], [-12, true]]) assert.equal(run([cue('v', 'voice_normal', { lufs })]).includes('LEVEL_WRONG'), bad, `voice at ${lufs} LUFS`);
  // Language codes.
  for (const languageCode of ['tr', 'en', 'pt-BR']) assert.ok(!run([cue('v', 'voice_normal', { speech: true, languageCode })]).includes('NO_LANGUAGE'));
  for (const languageCode of [undefined, 'turkish', '']) assert.ok(run([cue('v', 'voice_normal', { speech: true, languageCode })]).includes('NO_LANGUAGE'));
  // Dry close voices, with the plan taken from three spaces.
  for (const space of ['street', 'courtyard', 'forest']) {
    const { reverbDb } = A.planPlacement({ level: 'voice_normal', position: [0, 1.6, -6] }, { space });
    const v = (wet) => run([cue('v', 'voice_normal', { distance: 6, speech: true, languageCode: 'tr', planReverbDb: reverbDb, reverbDb: wet })]);
    assert.ok(!v(reverbDb - 2).includes('DRY_VOICE'), `${space}: placed voice`);
    assert.ok(v(undefined).includes('DRY_VOICE'), `${space}: bare voice`);
  }
  // Loop seam.
  for (const [start, duration, bad] of [[0, 4, false], [16, 4, false], [18, 4, true]]) assert.equal(run([cue('v', 'voice_normal', { start, duration })], { loop: true }).includes('CROSSES_SEAM'), bad);
  assert.ok(!run([cue('v', 'voice_normal', { start: 18 })]).includes('CROSSES_SEAM'), 'no seam without a loop');
  assert.ok(!run([cue('sea', 'surf', { start: 0, duration: 24, loop: true })], { loop: true }).includes('CROSSES_SEAM'), 'beds may wrap');
  assert.throws(() => A.auditMix(scene, {}), /duration must be positive/);
}

function testProfiles() {
  // Numbers only: no path, file name, long token, or data URI in the learned file.
  const text = fs.readFileSync(new URL('../src/audio/learned_profiles.js', import.meta.url), 'utf8').replace(/https?:\/\/\S+|elevenlabs\.io\/\S+/g, '');
  assert.ok(!/\.(mp3|wav|ogg)\b|data:|[A-Za-z0-9+/=]{40,}/.test(text), 'the learned file holds numbers only');
  assert.equal(A.LEARNED_NOTE.basis, 'generated audio');
  for (const g of Object.values(A.SOUND_GROUPS).flat()) if (A.querySounds({ family: g }).length) assert.ok(A.SOUND_PROFILES[g], `profile for ${g}`);
  for (const [id, p] of Object.entries(A.SOUND_PROFILES)) {
    assert.ok(p.clips >= 1 && p.lufs[1] <= p.lufs[0] && p.lufs[0] <= p.lufs[2], id);
    assert.ok(Object.values(p.bands).reduce((s, b) => s + b[1], 0) <= 1.01, `${id}: lowest shares add up to at most 1, up to rounding`);
  }
  for (const id of ['waves', 'wind', 'crack_wood']) {
    const p = A.soundProfile(id);
    const typical = { ...Object.fromEntries(Object.entries(p).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, v[0]])), bands: Object.fromEntries(Object.entries(p.bands).map(([k, v]) => [k, v[0]])) };
    assert.deepEqual(A.compareToProfile(typical, id).outside, [], `${id}: its own median fits`);
    assert.ok(A.compareToProfile({ ...typical, centroidHz: 15000 }, id).outside.some((o) => o.field === 'centroidHz'), `${id}: a stray is seen`);
  }
  assert.throws(() => A.soundProfile('unicorn'), /no profile/);
}

async function testClient() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nengine-audio-'));
  try {
    const calls = [];
    const fake = (cost, status = 200) => async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body), key: init.headers.get('xi-api-key') });
      return new Response(status === 200 ? new Uint8Array(1000) : `bad key ${init.headers.get('xi-api-key')}`, { status, headers: { 'character-cost': String(cost) } });
    };
    const env = { ELEVENLABS_API_KEY: 'test-key-value' };
    const live = A.createAudioClient({ mode: 'live', dir, env, maxCredits: 700, fetchImpl: fake(55), voices: { narrator: 'abcdefghij0123456789' }, blockedVoices: ['zzzzzzzzzz0123456789'] });
    const twig = A.getSound('crack_wood_twig');
    const first = await live.sound(twig, { name: 'twig' });
    assert.equal(first.credits, 55);
    assert.equal(calls[0].body.model_id, A.AUDIO_API.soundModel);
    assert.equal((await live.sound(twig, { name: 'twig' })).cached, true, 'the second request is free');
    assert.equal(calls.length, 1);
    assert.equal((await live.sound(twig, { name: 'twig__2', take: 2 })).cached, false, 'a second take is a new request');
    assert.ok(!fs.readFileSync(path.join(dir, 'twig.meta.json'), 'utf8').includes('test-key-value'), 'metadata holds no key');

    await live.speech({ voice: 'narrator', text: 'Kolay gelsin.', languageCode: 'tr' });
    assert.equal(calls.at(-1).body.language_code, 'tr');
    await assert.rejects(live.speech({ voice: 'narrator', text: 'Kolay gelsin.' }), /languageCode/);
    await assert.rejects(live.speech({ voice: 'nobody', text: 'a', languageCode: 'tr' }), /no voice ID/);
    await assert.rejects(live.speech({ voice: 'zzzzzzzzzz0123456789', text: 'a', languageCode: 'tr' }), /blocked/);
    // Parallel requests reserve before they are sent, so the ceiling holds.
    const burst = await Promise.allSettled([1, 2, 3, 4].map((n) => live.sound({ prompt: `ceiling test number ${n}`, seconds: 5 })));
    assert.deepEqual(burst.map((r) => r.status), ['fulfilled', 'fulfilled', 'rejected', 'rejected']);
    assert.match(burst[2].reason.message, /credit ceiling/);

    const offline = A.createAudioClient({ dir, env, fetchImpl: () => assert.fail('offline client used the network') });
    assert.equal(offline.mode, 'offline', 'offline is the default');
    assert.equal((await offline.sound(twig, { name: 'twig' })).cached, true);
    await assert.rejects(offline.sound(A.getSound('cat_meow_friendly')), /not in the cache/);
    const plan = await A.createAudioClient({ mode: 'plan', fetchImpl: () => assert.fail('plan used the network') }).sound(twig);
    assert.equal(plan.estimate, 40 * twig.seconds);
    const bad = A.createAudioClient({ mode: 'live', dir, env, retries: 0, fetchImpl: fake(0, 401) });
    await assert.rejects(bad.sound({ prompt: 'refused request', seconds: 1 }), (e) => e.status === 401 && !e.message.includes('test-key-value'));
    await assert.rejects(A.createAudioClient({ mode: 'live', dir, env: {} }).sound({ prompt: 'no key at all', seconds: 1 }), /no API key/);
    await assert.rejects(live.sound({ prompt: 'too long', seconds: 31 }), /within \[0.5, 30\]/);
    await assert.rejects(live.sound(A.getSound('call_to_prayer_distant')), /prompt must be/);
    await assert.rejects(live.sound(twig, { name: '../twig' }), /file names/);
    assert.equal(A.audioCacheKey('sound', { a: 1, b: 2 }), A.audioCacheKey('sound', { b: 2, a: 1 }));
    assert.throws(() => A.createAudioClient({ mode: 'fast' }), /unknown mode/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testWiring() {
  assert.equal(NEngine.audio, A);
  assert.equal(NEngine.audio.SOUND_CATALOG, A.SOUND_CATALOG);
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['./audio'], './src/audio/index.js');
}

export async function runAudioLibraryTests() {
  let passed = 0, failed = 0;
  const tests = [
    ['sound catalog', testCatalog], ['voice catalog', testVoices], ['levels and gain law', testLevels], ['placement', testPlacement], ['bridge from engine state', testBridge],
    ['clip audit', testClipAudit], ['mix audit', testMixAudit], ['learned numbers', testProfiles], ['generation client', testClient], ['wiring', testWiring],
  ];
  for (const [name, fn] of tests) {
    try { await fn(); passed++; console.log(`pass  audio: ${name}`); } catch (e) { failed++; console.error(`FAIL  audio: ${name}\n${e.stack}`); }
  }
  console.log(`\nAUDIO LIBRARY TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} tests passed)`);
  if (failed) process.exit(1);
  return { ok: true, passed, failed };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runAudioLibraryTests();
