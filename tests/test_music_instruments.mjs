#!/usr/bin/env node
/**
 * NEngine Musical Instruments & Musicians Verification Suite
 *
 * Covers 4 comprehensive suites:
 *   1. Watertight closed-manifold (`auditManifolds`: 0 open, 0 inverted), grounding
 *      (`|minY| < 1e-6`), held `nxNoBake`, up-front `RangeError` validation before
 *      parent attachment, `pairChairToDesk(pianoBench, uprightPiano)`, and geometric
 *      `keyPoint` / `stringPoint` / `hairPoint` accuracy + `RangeError` bounds across
 *      all 10 factories & aliases.
 *   2. `createMusicScoreTrack` zero-overshoot `[0, 1]` envelopes, low-frequency smooth
 *      `phraseSway` immunity to 16th-note jitter, and bit-exact 3-order seek parity.
 *   3. 3-condition multi-height matrix (`1.58 m`, `1.72 m`, `1.88 m`) across ALL 6
 *      musician controllers: contact tolerances, piano forearm level, guitar elbow-down
 *      picking, upright bass floor endpin & zero foot skate, drumstick Hermite impact
 *      landing & damped cymbal tilt, horn mouthpiece + inhale `chestLift`, violin/cello
 *      strictly monotonic bow-arm elbow planes (`G > D > A > E`; `A > D > G > C`),
 *      non-mutating `pose*`, and lumbar yaw cap `<= 8 deg`.
 *   4. Full 6-musician ensemble 3-order Forward / Reverse / LCG-1729 Shuffled 64-bit
 *      FNV-1a seek parity (`computeSceneSignature`).
 *
 * Run: node tests/test_music_instruments.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAtelier, THREE } from '../src/core/index.js';
import { LUMBAR_FACET_YAW_CAP } from '../src/kinematics/index.js';
import { createParlorGuitar, createUprightBass } from '../src/library/strings.js';
import { pairChairToDesk, KNEE_CLEARANCE_MIN } from '../src/library/furniture.js';
import { createFigure, RIG } from '../src/characters/figures.js';
import { seatSpecOf, stagePointOf } from '../src/characters/motions.js';
import {
  auditManifolds,
  auditTransforms,
  computeSceneSignature,
  createDigest,
  shuffled,
} from '../src/validation/physics_audit.js';

import {
  MUSIC_INSTRUMENT_CATALOG,
  createUprightPiano,
  createPianoBench,
  createJazzDrumKit,
  createDrumThrone,
  createDrumstick,
  createBrassHorn,
  createTrumpet,
  createSaxophone,
  createBowedString,
  createViolin,
  createCello,
  createBow,
  createMusicStand,
  createVintageMicStand,
} from '../src/library/music_instruments.js';

import {
  MUSICIAN_CATALOG,
  createMusicScoreTrack,
  posePianoPlay,
  applyPianoPlay,
  poseGuitarPlay,
  applyGuitarPlay,
  poseUprightBassPlay,
  applyUprightBassPlay,
  poseDrumPlay,
  applyDrumPlay,
  poseHornPlay,
  applyHornPlay,
  poseBowedPlay,
  applyBowedPlay,
} from '../src/characters/musicians.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const HEIGHTS = [1.58, 1.72, 1.88];

function mixRecursive(digest, val) {
  if (typeof val === 'number') {
    assert.ok(Number.isFinite(val), `Non-finite value in digest: ${val}`);
    digest.mix(val);
  } else if (typeof val === 'boolean') {
    digest.mix(val ? 1 : 0);
  } else if (Array.isArray(val) || ArrayBuffer.isView(val)) {
    for (let i = 0; i < val.length; i++) mixRecursive(digest, val[i]);
  } else if (val && typeof val === 'object') {
    const keys = Object.keys(val).sort();
    for (const k of keys) {
      if (typeof val[k] !== 'string') mixRecursive(digest, val[k]);
    }
  }
}

function getFootBallStage(figure, footIdx) {
  const leg = figure.legs[footIdx];
  leg.end.updateWorldMatrix(true, false);
  const ballWorld = V(0, -RIG.ankleY, RIG.ball).applyMatrix4(leg.end.matrixWorld);
  const stage = figure.root.parent;
  return stage ? stage.worldToLocal(ballWorld) : ballWorld;
}

function getHeadLocalStage(figure, lx, ly, lz) {
  figure.head.updateWorldMatrix(true, false);
  const pt = V(lx, ly, lz).applyMatrix4(figure.head.matrixWorld);
  const stage = figure.root.parent;
  return stage ? stage.worldToLocal(pt) : pt;
}

export async function runMusicInstrumentTests() {
  let passed = 0;
  let failed = 0;

  function test(name, fn) {
    try {
      fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      failed++;
      console.error(`  [FAIL] ${name}`);
      console.error(`         ${err && err.stack ? err.stack : err}`);
    }
  }

  console.log('\n=== NEngine Musical Instruments & Musicians Verification Suite ===\n');

  // ==========================================================================
  // SUITE 1: Watertight Closed-Manifold, Grounding, Validation & Geometry API
  // ==========================================================================
  console.log('Suite 1. Instrument Catalog: Watertight Manifolds, Grounding & Geometric Accuracy');

  test('MUSIC_INSTRUMENT_CATALOG exposes all 10 primary factories + aliases', () => {
    assert.equal(Object.keys(MUSIC_INSTRUMENT_CATALOG).length, 10);
    for (const fn of [
      createUprightPiano,
      createPianoBench,
      createJazzDrumKit,
      createDrumThrone,
      createDrumstick,
      createBrassHorn,
      createTrumpet,
      createSaxophone,
      createBowedString,
      createViolin,
      createCello,
      createBow,
      createMusicStand,
      createVintageMicStand,
    ]) {
      assert.equal(typeof fn, 'function');
    }
    assert.equal(Object.keys(MUSICIAN_CATALOG).length, 13);
  });

  test('All 10 factories & variants are closed outward 2-manifolds grounded at y = 0', () => {
    const K = createAtelier();
    const root = new THREE.Group();

    const instances = [
      ['UprightPiano', createUprightPiano(K, root, { x: 0 })],
      ['PianoBench', createPianoBench(K, root, { x: 3 })],
      ['JazzDrumKit', createJazzDrumKit(K, root, { x: 6 })],
      ['DrumThrone', createDrumThrone(K, root, { x: 9 })],
      ['Drumstick', createDrumstick(K, root, { x: 11, variant: 'stick', held: false })],
      ['JazzBrush', createDrumstick(K, root, { x: 12, variant: 'brush', held: false })],
      ['Trumpet', createTrumpet(K, root, { x: 14, held: false })],
      ['AltoSax', createSaxophone(K, root, { x: 16, held: false })],
      ['Violin', createViolin(K, root, { x: 18, held: false })],
      ['Cello', createCello(K, root, { x: 20, held: false })],
      ['ViolinBow', createBow(K, root, { x: 22, kind: 'violin', held: false })],
      ['CelloBow', createBow(K, root, { x: 24, kind: 'cello', held: false })],
      ['MusicStand', createMusicStand(K, root, { x: 26 })],
      ['VintageMicStand', createVintageMicStand(K, root, { x: 28 })],
    ];

    root.updateMatrixWorld(true);
    const manifold = auditManifolds(root);
    assert.equal(
      manifold.open.length,
      0,
      `Open manifold edges found: ${JSON.stringify(manifold.open.slice(0, 5))}`,
    );
    assert.equal(
      manifold.inverted.length,
      0,
      `Inverted manifold solids found: ${JSON.stringify(manifold.inverted.slice(0, 5))}`,
    );
    assert.ok(manifold.ok && manifold.checked > 200, `Expected >200 closed solids, got ${manifold.checked}`);

    const xform = auditTransforms(root);
    assert.ok(xform.ok, `Invalid transforms: ${JSON.stringify(xform.invalid.slice(0, 5))}`);

    for (const [label, obj] of instances) {
      const box = new THREE.Box3().setFromObject(obj, true);
      assert.ok(
        Math.abs(box.min.y) < 1e-6,
        `${label}: expected grounded minY === 0, got ${box.min.y}`,
      );
    }

    // Ergonomic knee clearance pairing: PianoBench + UprightPiano
    const piano = instances[0][1];
    const bench = instances[1][1];
    const clear = pairChairToDesk(bench, piano);
    assert.ok(
      clear >= KNEE_CLEARANCE_MIN - 1e-9,
      `Expected knee clearance >= ${KNEE_CLEARANCE_MIN} m, got ${clear}`,
    );
  });

  test('Held instruments pivot cleanly with nxNoBake = true and validate options before parent attach', () => {
    const K = createAtelier();
    const stage = new THREE.Group();

    const heldItems = [
      createDrumstick(K, stage, { held: true }),
      createTrumpet(K, stage, { held: true }),
      createSaxophone(K, stage, { held: true }),
      createViolin(K, stage, { held: true }),
      createCello(K, stage, { held: true }),
      createBow(K, stage, { held: true }),
    ];
    for (const item of heldItems) {
      assert.equal(item.userData.nxNoBake, true, `${item.name} missing root nxNoBake`);
      assert.equal(item.userData.nxDynamic, true, `${item.name} missing root nxDynamic`);
      assert.equal(item.userData.nx.prop.held, true);
      assert.equal(item.userData.nx.prop.instrument, true);
      item.traverse((o) => {
        if (o.isMesh) assert.equal(o.userData.nxNoBake, true, `${o.name} missing mesh nxNoBake`);
      });
    }
    const mRep = auditManifolds(stage);
    assert.ok(mRep.ok, `Held instruments manifold failure: ${JSON.stringify(mRep.open)}`);

    // Up-front validation throws RangeError BEFORE attaching to parent
    const guardParent = new THREE.Group();
    const badCalls = [
      () => createUprightPiano(K, guardParent, { width: -1 }),
      () => createUprightPiano(K, guardParent, { x: NaN }),
      () => createPianoBench(K, guardParent, { seatY: 0.1 }),
      () => createJazzDrumKit(K, guardParent, { snareY: 5 }),
      () => createDrumThrone(K, guardParent, { radius: 0.01 }),
      () => createDrumstick(K, guardParent, { variant: 'mallet' }),
      () => createBrassHorn(K, guardParent, { kind: 'tuba' }),
      () => createBowedString(K, guardParent, { kind: 'viola' }),
      () => createBow(K, guardParent, { length: 2.0 }),
      () => createMusicStand(K, guardParent, { tiltDeg: 120 }),
      () => createVintageMicStand(K, guardParent, { height: -2 }),
    ];
    for (const fn of badCalls) {
      assert.throws(fn, RangeError);
      assert.equal(guardParent.children.length, 0, 'Failed factory must NOT attach to parent');
    }
  });

  test('Geometric accuracy & RangeError bounds for keyPoint, stringPoint, and hairPoint', () => {
    const K = createAtelier();
    const stage = new THREE.Group();
    stage.position.set(1.2, 0.25, -0.7);
    stage.rotation.y = 0.42;

    // 1. UprightPiano 88-key keyPoint accuracy (at rest AND depressed)
    const piano = createUprightPiano(K, stage, { x: 0.5, yaw: -0.3 });
    const { api: pApi, info: pInfo } = piano.userData;
    assert.equal(pInfo.keyCount, 88);
    assert.equal(pInfo.whiteKeyCount, 52);
    assert.equal(pInfo.blackKeyCount, 36);
    assert.throws(() => pApi.keyPoint(-1, V()), RangeError);
    assert.throws(() => pApi.keyPoint(88, V()), RangeError);
    assert.throws(() => pApi.keyPoint(1.5, V()), RangeError);
    assert.throws(() => pApi.pressKey(88, 1), RangeError);
    assert.throws(() => pApi.setPedal(3, 0.5), RangeError);

    const pt = V();
    for (const idx of [0, 1, 27, 39, 40, 51, 86, 87]) {
      for (const depth of [0, 0.6, 1.0]) {
        pApi.pressKey(idx, depth);
        piano.updateWorldMatrix(true, true);
        pApi.keyPoint(idx, pt);
        const keyWorld = piano.localToWorld(pt.clone());
        const mesh = piano.getObjectByName(`${piano.name}.key.${idx}`);
        assert.ok(mesh?.isMesh, `Missing key mesh ${idx}`);
        mesh.geometry.computeBoundingBox();
        const bb = mesh.geometry.boundingBox;
        const meshTopCenterWorld = mesh.localToWorld(
          V(0.5 * (bb.min.x + bb.max.x), bb.max.y, 0.5 * (bb.min.z + bb.max.z)),
        );
        const err = keyWorld.distanceTo(meshTopCenterWorld);
        assert.ok(err < 1e-4, `Piano key ${idx} (depth=${depth}) keyPoint error ${err} >= 1e-4 m`);
      }
    }
    pApi.resetKeys();

    // Verify 10 mm front dip on white key (idx 39 = C4)
    pApi.pressKey(39, 0);
    const kRest = pApi.keyPoint(39, V());
    pApi.pressKey(39, 1);
    const kDown = pApi.keyPoint(39, V());
    assert.ok(kRest.y - kDown.y > 0.0055 && kRest.y - kDown.y < 0.011, `Unexpected key dip delta ${kRest.y - kDown.y}`);

    // 2. Violin & Cello stringPoint exact match with wire meshes + RangeError
    for (const factory of [createViolin, createCello]) {
      for (const held of [false, true]) {
        const inst = factory(K, stage, { held, x: -0.4, yaw: 0.25 });
        inst.updateWorldMatrix(true, true);
        const { api } = inst.userData;
        for (let i = 0; i < 4; i++) {
          const wire = inst.getObjectByName(`String ${i + 1}`);
          assert.ok(wire?.isMesh);
          wire.geometry.computeBoundingBox();
          const { min, max } = wire.geometry.boundingBox;
          for (const u of [0, 0.25, 0.5, 0.85, 1]) {
            assert.equal(api.stringPoint(i, u, pt), pt);
            const gPt = V(0, min.y + u * (max.y - min.y), 0);
            const err = inst.localToWorld(pt.clone()).distanceTo(wire.localToWorld(gPt));
            assert.ok(err < 1e-5, `${inst.name} string ${i} u=${u} error ${err}`);
          }
        }
        assert.throws(() => api.stringPoint(-1, 0.5, pt), RangeError);
        assert.throws(() => api.stringPoint(4, 0.5, pt), RangeError);
        assert.throws(() => api.stringPoint(0, -0.01, pt), RangeError);
        assert.throws(() => api.stringPoint(0, 1.01, pt), RangeError);
      }
    }

    // 3. Bow hairPoint exact match with closed ribbon mesh + RangeError
    for (const held of [false, true]) {
      const bow = createBow(K, stage, { held, x: 0.8, yaw: -0.5 });
      bow.updateWorldMatrix(true, true);
      const hair = bow.getObjectByName(`${bow.name}.hair`);
      assert.ok(hair?.isMesh);
      hair.geometry.computeBoundingBox();
      const { min, max } = hair.geometry.boundingBox;
      for (const u of [0, 0.2, 0.5, 0.8, 1]) {
        bow.userData.api.hairPoint(u, pt);
        const gPt = V(0, 0.5 * (min.y + max.y), min.z + u * (max.z - min.z));
        const err = bow.localToWorld(pt.clone()).distanceTo(hair.localToWorld(gPt));
        assert.ok(err < 1e-5, `Bow hairPoint u=${u} error ${err}`);
      }
      assert.throws(() => bow.userData.api.hairPoint(-0.01, pt), RangeError);
      assert.throws(() => bow.userData.api.hairPoint(1.01, pt), RangeError);
      assert.throws(() => bow.userData.api.hairPoint(NaN, pt), RangeError);
    }

    // 4. Horn valves RangeError bounds
    const tpt = createTrumpet(K, stage, { held: true });
    assert.throws(() => tpt.userData.api.pressValve(-1, 0.5), RangeError);
    assert.throws(() => tpt.userData.api.pressValve(3, 0.5), RangeError);
    assert.throws(() => tpt.userData.api.pressValve(0, NaN), RangeError);
  });

  // ==========================================================================
  // SUITE 2: createMusicScoreTrack Envelopes, Smooth Phrase Sway & Seek Parity
  // ==========================================================================
  console.log('\nSuite 2. createMusicScoreTrack: Zero-Overshoot [0, 1], Smooth Sway & Seek Parity');

  test('Zero-overshoot [0, 1] envelopes, smooth low-freq phraseSway under 16th-note stream, and bit-exact seek parity', () => {
    // Rapid 16th-note stream (8 notes/sec at 120 bpm) across 2 phrases with a phrase gap
    const rawEvents = [];
    for (let i = 0; i < 32; i++) {
      const phraseBreak = i >= 16 ? 0.5 : 0;
      rawEvents.push({
        t: i * 0.125 + phraseBreak,
        pitch: 60 + (i % 12),
        velocity: 0.65 + 0.35 * ((i % 4) === 0 ? 1 : 0.4),
        duration: 0.10,
        part: i % 2 === 0 ? 'snare' : 'ride',
        hand: i % 2 === 0 ? 'left' : 'right',
      });
    }
    // Deliberately pass unsorted copy to ensure track sorts internally without mutating input
    const unsorted = rawEvents.slice().reverse();
    const origFirstT = unsorted[0].t;
    const track = createMusicScoreTrack(unsorted, { tempo: 120, phraseBeats: 4, restitution: 0.72 });
    assert.equal(unsorted[0].t, origFirstT, 'createMusicScoreTrack must not mutate caller events');

    const dt = 0.01;
    const sways = [];
    const sampleTimes = [];
    for (let k = 0; k <= 500; k++) {
      const t = k * dt;
      sampleTimes.push(t);
      const s = track(t);
      for (const field of ['strike', 'pluck', 'bow', 'bowU', 'breath', 'breathInhale', 'rebound', 'phraseSway01']) {
        assert.ok(
          Number.isFinite(s[field]) && s[field] >= 0 && s[field] <= 1,
          `Envelope ${field}=${s[field]} out of [0, 1] at t=${t}`,
        );
      }
      assert.ok(s.phraseSway >= -1 && s.phraseSway <= 1, `phraseSway=${s.phraseSway} out of [-1, 1]`);
      sways.push(s.phraseSway);
    }

    // Verify zero 16th-note jitter on phraseSway: max second derivative <= 12 rad/s^2 (vs >2000 for 8Hz!)
    let maxAccel = 0;
    for (let k = 1; k < sways.length - 1; k++) {
      const accel = Math.abs((sways[k + 1] - 2 * sways[k] + sways[k - 1]) / (dt * dt));
      if (accel > maxAccel) maxAccel = accel;
    }
    assert.ok(maxAccel < 15, `phraseSway has high-frequency jitter: max |d2/dt2| = ${maxAccel.toFixed(2)}`);

    // Verify pre-phrase breathInhale peaks strictly > 0.85 before phrase 2 onset (t = 2.5 s)
    const inhalePeak = track(2.5 - 0.2375).breathInhale;
    assert.ok(inhalePeak > 0.85, `Expected breathInhale peak > 0.85 before phrase 2, got ${inhalePeak}`);

    // Bit-exact 3-order seek parity (Forward, Reverse, LCG-1729 Shuffled)
    const checkTimes = Array.from({ length: 80 }, (_, i) => i * 0.0625);
    const fwd = new Map();
    for (const t of checkTimes) {
      const d = createDigest();
      mixRecursive(d, track(t));
      fwd.set(t, d.hex());
    }
    for (const t of checkTimes.slice().reverse()) {
      const d = createDigest();
      mixRecursive(d, track(t));
      assert.equal(d.hex(), fwd.get(t), `Reverse seek mismatch at t=${t}`);
    }
    for (const t of shuffled(checkTimes, 1729)) {
      const d = createDigest();
      mixRecursive(d, track(t));
      assert.equal(d.hex(), fwd.get(t), `Shuffled seek mismatch at t=${t}`);
    }
  });

  // ==========================================================================
  // SUITE 3: 3-Condition Multi-Height Matrix (1.58 m, 1.72 m, 1.88 m) x 6 Musicians
  // ==========================================================================
  console.log('\nSuite 3. Multi-Height Matrix (1.58 m, 1.72 m, 1.88 m) Across All 6 Musician Controllers');

  test('Piano controller: forearm level, hand separation, keyPoint < 15 mm, pedal < 20 mm, lumbar <= 8 deg', () => {
    const score = createMusicScoreTrack([
      { t: 0.0, pitch: 48, velocity: 0.85, duration: 0.45, part: 'piano', hand: 'left' },
      { t: 0.0, pitch: 67, velocity: 0.90, duration: 0.45, part: 'piano', hand: 'right' },
      { t: 0.5, pitch: 52, velocity: 0.80, duration: 0.45, part: 'piano', hand: 'left' },
      { t: 0.5, pitch: 72, velocity: 0.92, duration: 0.45, part: 'piano', hand: 'right' },
      { t: 1.0, pitch: 55, velocity: 0.82, duration: 0.45, part: 'piano', hand: 'left' },
      { t: 1.0, pitch: 76, velocity: 0.88, duration: 0.45, part: 'piano', hand: 'right' },
    ]);

    for (const height of HEIGHTS) {
      const K = createAtelier();
      const stage = new THREE.Group();
      const piano = createUprightPiano(K, stage, {});
      const bench = createPianoBench(K, stage, { z: 0.60, yaw: Math.PI });
      pairChairToDesk(bench, piano);

      const fig = createFigure(K, stage, { height, name: `Pianist_${height}` });
      const s = fig.dims.scale;
      const spec = seatSpecOf(fig, bench);
      const basePose = fig.restPose({ x: spec.x, y: spec.floorY, z: spec.z, yaw: spec.yaw }, { posture: 'seated', seatHeight: 0.48 });
      const baseSnap = JSON.stringify(basePose);

      for (const t of [0.1, 0.6, 1.15]) {
        const res = applyPianoPlay(fig, piano, basePose, score, t);
        assert.equal(JSON.stringify(basePose), baseSnap, 'posePianoPlay mutated basePose');
        assert.ok(
          Math.abs(res.pose.spineDistribution.lumbar.yaw) <= LUMBAR_FACET_YAW_CAP + 1e-6,
          `Piano lumbar yaw exceeded 8 deg: ${res.pose.spineDistribution.lumbar.yaw}`,
        );

        // Key tracking < 15 mm
        const keyRStage = stage.worldToLocal(piano.localToWorld(piano.userData.api.keyPoint(res.instrumentState.rightKey, V())));
        const keyLStage = stage.worldToLocal(piano.localToWorld(piano.userData.api.keyPoint(res.instrumentState.leftKey, V())));
        const errR = fig.state.hands[0].grasp.distanceTo(keyRStage);
        const errL = fig.state.hands[1].grasp.distanceTo(keyLStage);
        assert.ok(errR < 0.015, `Piano h=${height} t=${t}: right hand key error ${(errR * 1000).toFixed(2)} mm >= 15 mm`);
        assert.ok(errL < 0.015, `Piano h=${height} t=${t}: left hand key error ${(errL * 1000).toFixed(2)} mm >= 15 mm`);

        // Hand separation >= 0.09 * scale
        const handSep = fig.state.hands[0].grasp.distanceTo(fig.state.hands[1].grasp);
        assert.ok(handSep >= 0.09 * s, `Piano h=${height} t=${t}: hand separation ${handSep.toFixed(3)} < ${(0.09 * s).toFixed(3)}`);

        // Horizontal forearms: wrist.y - elbow.y in [0.005, 0.085] * scale
        for (let hi = 0; hi < 2; hi++) {
          const dy = fig.state.hands[hi].wrist.y - fig.state.hands[hi].elbow.y;
          assert.ok(
            dy >= 0.005 * s && dy <= 0.085 * s,
            `Piano h=${height} hand=${hi} t=${t}: wrist.y-elbow.y=${(dy / s).toFixed(4)}*s outside [0.005, 0.085]*s`,
          );
        }

        // Right foot heel-rocker on sustain pedal < 20 mm
        const pedalStage = stagePointOf(stage, piano.userData.anchors.sustainPedal, V());
        const ballStage = getFootBallStage(fig, 0);
        const pedalErr = ballStage.distanceTo(pedalStage);
        assert.ok(
          pedalErr < 0.020,
          `Piano h=${height} t=${t}: sustain pedal foot error ${(pedalErr * 1000).toFixed(2)} mm >= 20 mm`,
        );
      }
    }
  });

  test('Guitar controller (seated & standing): elbow-down picking, string grasps < 12 mm, lumbar <= 8 deg', () => {
    const score = createMusicScoreTrack([
      { t: 0.0, pitch: 52, velocity: 0.85, duration: 0.4, part: 'guitar', hand: 'right' },
      { t: 0.5, pitch: 57, velocity: 0.80, duration: 0.4, part: 'guitar', hand: 'right' },
      { t: 1.0, pitch: 62, velocity: 0.90, duration: 0.4, part: 'guitar', hand: 'right' },
    ]);

    for (const posture of ['seated', 'standing']) {
      for (const height of HEIGHTS) {
        const K = createAtelier();
        const stage = new THREE.Group();
        const guitar = createParlorGuitar(K, stage, { held: true });
        const fig = createFigure(K, stage, { height, name: `Guitarist_${posture}_${height}` });
        const s = fig.dims.scale;
        const basePose = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0.2 }, { posture, seatHeight: 0.46 });
        const baseSnap = JSON.stringify(basePose);

        for (const t of [0.05, 0.55, 1.05]) {
          const res = applyGuitarPlay(fig, guitar, basePose, score, t);
          assert.equal(JSON.stringify(basePose), baseSnap, 'poseGuitarPlay mutated basePose');
          assert.ok(Math.abs(res.pose.spineDistribution.lumbar.yaw) <= LUMBAR_FACET_YAW_CAP + 1e-6);

          // Natural elbow-down picking arm: shoulder.y - elbow.y in [0.11, 0.22] * scale
          const drop = fig.state.hands[0].shoulder.y - fig.state.hands[0].elbow.y;
          assert.ok(
            drop >= 0.11 * s && drop <= 0.22 * s,
            `Guitar ${posture} h=${height} t=${t}: shoulder.y-elbow.y=${(drop / s).toFixed(4)}*s outside [0.11, 0.22]*s`,
          );

          // Picking & fretting grasps within < 12 mm of exact stringPoint on guitar
          guitar.updateWorldMatrix(true, true);
          const pickPt = stage.worldToLocal(
            guitar.localToWorld(guitar.userData.api.stringPoint(res.instrumentState.pickString, res.instrumentState.pickU, V())),
          );
          const fretPt = stage.worldToLocal(
            guitar.localToWorld(guitar.userData.api.stringPoint(res.instrumentState.fretString, res.instrumentState.fretU, V())),
          );
          const pickErr = fig.state.hands[0].grasp.distanceTo(pickPt);
          const fretErr = fig.state.hands[1].grasp.distanceTo(fretPt);
          assert.ok(pickErr < 0.012, `Guitar ${posture} h=${height}: pick error ${(pickErr * 1000).toFixed(2)} mm >= 12 mm`);
          assert.ok(fretErr < 0.012, `Guitar ${posture} h=${height}: fret error ${(fretErr * 1000).toFixed(2)} mm >= 12 mm`);
        }
      }
    }
  });

  test('Upright bass controller: endpin y = 0 ± 1 mm, string grasps < 15 mm, foot skate < 1 mm, lumbar <= 8 deg', () => {
    const score = createMusicScoreTrack([
      { t: 0.0, pitch: 40, velocity: 0.90, duration: 0.45, part: 'bass', hand: 'right' },
      { t: 0.5, pitch: 45, velocity: 0.85, duration: 0.45, part: 'bass', hand: 'right' },
      { t: 1.0, pitch: 50, velocity: 0.88, duration: 0.45, part: 'bass', hand: 'right' },
    ]);

    for (const height of HEIGHTS) {
      const K = createAtelier();
      const stage = new THREE.Group();
      const bass = createUprightBass(K, stage, { held: true });
      const fig = createFigure(K, stage, { height, name: `Bassist_${height}` });
      const basePose = fig.restPose({ x: 0.5, y: 0, z: -0.3, yaw: -0.25 }, { posture: 'standing' });
      const baseSnap = JSON.stringify(basePose);

      let prevFeet = null;
      for (const t of [0.05, 0.35, 0.65, 1.05]) {
        const res = applyUprightBassPlay(fig, bass, basePose, score, t);
        assert.equal(JSON.stringify(basePose), baseSnap, 'poseUprightBassPlay mutated basePose');
        assert.ok(Math.abs(res.pose.spineDistribution.lumbar.yaw) <= LUMBAR_FACET_YAW_CAP + 1e-6);

        // Endpin strictly on y = 0 ± 1 mm
        const endpinStage = stagePointOf(stage, bass.userData.anchors.endpin, V());
        assert.ok(
          Math.abs(endpinStage.y) < 0.001,
          `Bass h=${height} t=${t}: endpin y=${(endpinStage.y * 1000).toFixed(3)} mm outside ±1 mm`,
        );

        // Plucking & fretting grasps < 15 mm of stringPoint
        bass.updateWorldMatrix(true, true);
        const pluckPt = stage.worldToLocal(
          bass.localToWorld(bass.userData.api.stringPoint(res.instrumentState.stringIndex, res.instrumentState.pluckU, V())),
        );
        const fretPt = stage.worldToLocal(
          bass.localToWorld(bass.userData.api.stringPoint(res.instrumentState.stringIndex, res.instrumentState.fretU, V())),
        );
        const pluckErr = fig.state.hands[0].grasp.distanceTo(pluckPt);
        const fretErr = fig.state.hands[1].grasp.distanceTo(fretPt);
        assert.ok(pluckErr < 0.015, `Bass h=${height}: pluck error ${(pluckErr * 1000).toFixed(2)} mm >= 15 mm`);
        assert.ok(fretErr < 0.015, `Bass h=${height}: fret error ${(fretErr * 1000).toFixed(2)} mm >= 15 mm`);

        // Planted feet: skate < 1 mm
        const curFeet = [fig.state.feet[0].contact.clone(), fig.state.feet[1].contact.clone()];
        if (prevFeet) {
          for (let fi = 0; fi < 2; fi++) {
            const skate = curFeet[fi].distanceTo(prevFeet[fi]);
            assert.ok(skate < 0.001, `Bass h=${height} foot=${fi}: skate ${(skate * 1000).toFixed(3)} mm >= 1 mm`);
          }
        }
        prevFeet = curFeet;
      }
    }
  });

  test('Drum controller: Hermite rebound strikes < 10 mm on snare/hiHat/ride/tom, damped ride tilt, kick foot, lumbar <= 8 deg', () => {
    const score = createMusicScoreTrack(
      [
        { t: 0.0, pitch: 36, velocity: 0.90, duration: 0.1, part: 'kick', hand: 'foot' },
        { t: 0.0, pitch: 51, velocity: 0.85, duration: 0.1, part: 'ride', hand: 'right' },
        { t: 0.5, pitch: 38, velocity: 0.92, duration: 0.1, part: 'snare', hand: 'left' },
        { t: 0.5, pitch: 51, velocity: 0.82, duration: 0.1, part: 'ride', hand: 'right' },
        { t: 1.0, pitch: 42, velocity: 0.86, duration: 0.1, part: 'hihat', hand: 'left' },
        { t: 1.0, pitch: 45, velocity: 0.88, duration: 0.1, part: 'tom', hand: 'right' },
      ],
      { restitution: 0.72 },
    );

    for (const height of HEIGHTS) {
      const K = createAtelier();
      const stage = new THREE.Group();
      const kit = createJazzDrumKit(K, stage, {});
      const throne = createDrumThrone(K, stage, { z: 0.58, yaw: Math.PI });
      const sticks = {
        right: createDrumstick(K, stage, { held: true }),
        left: createDrumstick(K, stage, { held: true }),
      };
      const fig = createFigure(K, stage, { height, name: `Drummer_${height}` });
      const spec = seatSpecOf(fig, throne);
      const basePose = fig.restPose({ x: spec.x, y: spec.floorY, z: spec.z, yaw: spec.yaw }, { posture: 'seated', seatHeight: 0.50 });
      const baseSnap = JSON.stringify(basePose);

      // Verify impact timestamps: t=0.0 (ride), t=0.5 (snare & ride), t=1.0 (hihat & tom)
      const impacts = [
        { t: 0.0, stick: sticks.right, anchor: kit.userData.anchors.rideStrike, label: 'ride' },
        { t: 0.5, stick: sticks.left, anchor: kit.userData.anchors.snareStrike, label: 'snare' },
        { t: 1.0, stick: sticks.left, anchor: kit.userData.anchors.hiHatStrike, label: 'hihat' },
        { t: 1.0, stick: sticks.right, anchor: kit.userData.anchors.tomStrike, label: 'tom' },
      ];
      for (const imp of impacts) {
        const res = applyDrumPlay(fig, kit, sticks, basePose, score, imp.t);
        assert.equal(JSON.stringify(basePose), baseSnap, 'poseDrumPlay mutated basePose');
        assert.ok(Math.abs(res.pose.spineDistribution.lumbar.yaw) <= LUMBAR_FACET_YAW_CAP + 1e-6);
        const tipStage = stagePointOf(stage, imp.stick.userData.anchors.tip, V());
        const anchorStage = stagePointOf(stage, imp.anchor, V());
        const err = tipStage.distanceTo(anchorStage);
        assert.ok(err < 0.010, `Drum h=${height} ${imp.label} impact tip error ${(err * 1000).toFixed(2)} mm >= 10 mm`);
      }

      // Verify rebound lift between impacts & damped ride cymbal wobble
      applyDrumPlay(fig, kit, sticks, basePose, score, 0.20);
      const midTip = stagePointOf(stage, sticks.right.userData.anchors.tip, V());
      const rideAnchor = stagePointOf(stage, kit.userData.anchors.rideStrike, V());
      assert.ok(midTip.y > rideAnchor.y + 0.04, `Drum h=${height}: expected rebound lift between strokes`);

      const ridePivot = kit.getObjectByName(`${kit.name}.ridePivot`);
      applyDrumPlay(fig, kit, sticks, basePose, score, 0.52);
      const wobA = Math.abs(ridePivot.rotation.x - 0.12) + Math.abs(ridePivot.rotation.z);
      applyDrumPlay(fig, kit, sticks, basePose, score, 1.80);
      const wobLate = Math.abs(ridePivot.rotation.x - 0.12) + Math.abs(ridePivot.rotation.z);
      assert.ok(wobA > 0.04 && wobLate < wobA * 0.25, `Expected damped ride cymbal wobble (${wobA} -> ${wobLate})`);

      // Verify kick pedal foot contact
      applyDrumPlay(fig, kit, sticks, basePose, score, 0.0);
      const kickBall = getFootBallStage(fig, 0);
      const kickAnchor = stagePointOf(stage, kit.userData.anchors.kickPedal, V());
      assert.ok(kickBall.distanceTo(kickAnchor) < 0.025, `Kick foot too far from pedal: ${kickBall.distanceTo(kickAnchor)}`);
    }
  });

  test('Horn controller (trumpet & alto sax): mouthpiece < 8 mm, grips < 12 mm, inhale chestLift peak, live valves, lumbar <= 8 deg', () => {
    const score = createMusicScoreTrack(
      [
        { t: 0.0, pitch: 62, velocity: 0.85, duration: 0.6, part: 'horn', hand: 'right' },
        { t: 0.65, pitch: 64, velocity: 0.88, duration: 0.6, part: 'horn', hand: 'right' },
        // Phrase gap of 0.75 s -> breathInhale peaks around t = 1.78 s before phrase 2 at t = 2.0 s
        { t: 2.0, pitch: 65, velocity: 0.92, duration: 0.7, part: 'horn', hand: 'right' },
      ],
      { phraseGap: 0.35, inhaleLead: 0.45 },
    );

    for (const kind of ['trumpet', 'alto_sax']) {
      for (const height of HEIGHTS) {
        const K = createAtelier();
        const stage = new THREE.Group();
        const horn = createBrassHorn(K, stage, { kind, held: true });
        const fig = createFigure(K, stage, { height, name: `Horn_${kind}_${height}` });
        const basePose = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0.15 }, { posture: 'standing' });
        const baseSnap = JSON.stringify(basePose);

        const resPlay = applyHornPlay(fig, horn, basePose, score, 0.30);
        assert.equal(JSON.stringify(basePose), baseSnap, 'poseHornPlay mutated basePose');
        assert.ok(Math.abs(resPlay.pose.spineDistribution.lumbar.yaw) <= LUMBAR_FACET_YAW_CAP + 1e-6);

        // Mouthpiece within < 8 mm of mouth target
        const mpStage = stagePointOf(stage, horn.userData.anchors.mouthpiece, V());
        const mouthStage = getHeadLocalStage(fig, 0, -0.058, 0.112);
        const mpErr = mpStage.distanceTo(mouthStage);
        assert.ok(mpErr < 0.008, `Horn ${kind} h=${height}: mouthpiece error ${(mpErr * 1000).toFixed(2)} mm >= 8 mm`);

        // Left & right grips < 12 mm
        const lgStage = stagePointOf(stage, horn.userData.anchors.leftGrip, V());
        const rgStage = stagePointOf(stage, horn.userData.anchors.rightGrip, V());
        const errL = fig.state.hands[1].grasp.distanceTo(lgStage);
        const errR = fig.state.hands[0].grasp.distanceTo(rgStage);
        assert.ok(errL < 0.012, `Horn ${kind} h=${height}: leftGrip error ${(errL * 1000).toFixed(2)} mm >= 12 mm`);
        assert.ok(errR < 0.012, `Horn ${kind} h=${height}: rightGrip error ${(errR * 1000).toFixed(2)} mm >= 12 mm`);

        // Live valves pressed for D (MIDI 62 -> valves [1, 0, 1])
        assert.ok(resPlay.instrumentState.valves[0] > 0.5 && resPlay.instrumentState.valves[2] > 0.5);

        // chestLift peaks on phrase breathInhale (~1.76 s) compared to mid-rest (~1.40 s) and sustain (~0.30 s)
        const resRest = poseHornPlay(fig, horn, basePose, score, 1.40);
        const resInhale = poseHornPlay(fig, horn, basePose, score, 1.76);
        assert.ok(
          resInhale.pose.chestLift > resRest.pose.chestLift + 0.008 &&
            resInhale.pose.chestLift > resPlay.pose.chestLift + 0.005,
          `Horn ${kind} h=${height}: expected chestLift peak on inhale (${resInhale.pose.chestLift.toFixed(4)} vs play ${resPlay.pose.chestLift.toFixed(4)}, rest ${resRest.pose.chestLift.toFixed(4)})`,
        );
      }
    }
  });

  test('Bowed string controller (violin & cello): contact < 4 mm, perpendicularity < 0.08, frog < 10 mm, strictly monotonic bow-arm elbow height', () => {
    for (const kind of ['violin', 'cello']) {
      const isCello = kind === 'cello';
      const orderedStrings = isCello ? ['A', 'D', 'G', 'C'] : ['G', 'D', 'A', 'E'];

      for (const height of HEIGHTS) {
        const K = createAtelier();
        const stage = new THREE.Group();
        const inst = createBowedString(K, stage, { kind, held: true });
        const bow = createBow(K, stage, { kind, held: true });
        const fig = createFigure(K, stage, { height, name: `Bowed_${kind}_${height}` });
        const basePose = fig.restPose(
          { x: 0, y: 0, z: 0, yaw: -0.1 },
          { posture: isCello ? 'seated' : 'standing', seatHeight: 0.46 },
        );
        const baseSnap = JSON.stringify(basePose);

        const elbowYs = [];
        for (const strName of orderedStrings) {
          const res = applyBowedPlay(fig, inst, bow, basePose, { string: strName, bowU: 0.44 }, 0.35);
          assert.equal(JSON.stringify(basePose), baseSnap, 'poseBowedPlay mutated basePose');
          assert.ok(Math.abs(res.pose.spineDistribution.lumbar.yaw) <= LUMBAR_FACET_YAW_CAP + 1e-6);

          // 1. Hair-to-string contact < 4 mm
          inst.updateWorldMatrix(true, true);
          bow.updateWorldMatrix(true, true);
          const hairStage = stage.worldToLocal(bow.localToWorld(bow.userData.api.hairPoint(res.instrumentState.bowU, V())));
          const strStage = stage.worldToLocal(
            inst.localToWorld(inst.userData.api.stringPoint(res.instrumentState.stringIndex, isCello ? 0.09 : 0.085, V())),
          );
          const contactErr = hairStage.distanceTo(strStage);
          assert.ok(
            contactErr < 0.004,
            `Bowed ${kind} h=${height} ${strName}: hair-to-string error ${(contactErr * 1000).toFixed(2)} mm >= 4 mm`,
          );

          // 2. Bow perpendicular to string: |dot(bowDir, stringDir)| < 0.08
          const h0 = stage.worldToLocal(bow.localToWorld(bow.userData.api.hairPoint(0, V())));
          const h1 = stage.worldToLocal(bow.localToWorld(bow.userData.api.hairPoint(1, V())));
          const s0 = stage.worldToLocal(inst.localToWorld(inst.userData.api.stringPoint(res.instrumentState.stringIndex, 0, V())));
          const s1 = stage.worldToLocal(inst.localToWorld(inst.userData.api.stringPoint(res.instrumentState.stringIndex, 1, V())));
          const bDir = V().subVectors(h1, h0).normalize();
          const sDir = V().subVectors(s1, s0).normalize();
          const dot = Math.abs(bDir.dot(sDir));
          assert.ok(dot < 0.08, `Bowed ${kind} h=${height} ${strName}: |dot(bowDir, stringDir)|=${dot.toFixed(4)} >= 0.08`);

          // 3. Right hand on frogGrip < 10 mm
          const frogStage = stagePointOf(stage, bow.userData.anchors.frogGrip, V());
          const frogErr = fig.state.hands[0].grasp.distanceTo(frogStage);
          assert.ok(frogErr < 0.010, `Bowed ${kind} h=${height} ${strName}: frogGrip error ${(frogErr * 1000).toFixed(2)} mm >= 10 mm`);

          // 4. Violin chinrest < 15 mm OR Cello endpin on floor ± 1 mm + knee clearance
          if (isCello) {
            const epStage = stagePointOf(stage, inst.userData.anchors.endpin, V());
            assert.ok(Math.abs(epStage.y) < 0.001, `Cello h=${height}: endpin y=${epStage.y} outside ±1 mm`);
            // Knee clearance: left/right knees stay parted wider than cello waist half-width (0.118 m)
            const kR = stagePointOf(stage, fig.legs[0].joint, V());
            const kL = stagePointOf(stage, fig.legs[1].joint, V());
            const kneeSpan = Math.hypot(kL.x - kR.x, kL.z - kR.z);
            assert.ok(kneeSpan > 0.24, `Cello h=${height}: knee clearance span ${kneeSpan.toFixed(3)} m too narrow`);
          } else {
            const crStage = stagePointOf(stage, inst.userData.anchors.chinrest, V());
            const jawStage = getHeadLocalStage(fig, 0.056, -0.092, 0.032);
            const jawErr = crStage.distanceTo(jawStage);
            assert.ok(jawErr < 0.015, `Violin h=${height}: chinrest error ${(jawErr * 1000).toFixed(2)} mm >= 15 mm`);
          }

          elbowYs.push(fig.state.hands[0].elbow.y);
        }

        // 5. STRICTLY MONOTONIC bow-arm elbow height: G > D > A > E (violin), A > D > G > C (cello)!
        for (let i = 0; i < 3; i++) {
          assert.ok(
            elbowYs[i] > elbowYs[i + 1] + 0.008,
            `Bowed ${kind} h=${height}: non-monotonic bow-arm elbow ${orderedStrings[i]}=${elbowYs[i].toFixed(4)} <= ${orderedStrings[i + 1]}=${elbowYs[i + 1].toFixed(4)}`,
          );
        }
      }
    }
  });

  // ==========================================================================
  // SUITE 4: Full 6-Musician Ensemble 3-Order 64-Bit FNV-1a Seek Parity
  // ==========================================================================
  console.log('\nSuite 4. Full 6-Musician Ensemble: 3-Order Forward / Reverse / LCG-1729 Shuffled Seek Parity');

  test('6-musician ensemble produces bit-identical 64-bit FNV-1a scene signatures across Forward, Reverse & LCG-1729 Shuffled seeks', () => {
    const K = createAtelier();
    const stage = new THREE.Group();

    // 1. Pianist + UprightPiano + PianoBench
    const piano = createUprightPiano(K, stage, { x: -3.2, z: -1.0 });
    const bench = createPianoBench(K, stage, { x: -3.2, z: -0.40, yaw: Math.PI });
    const pianist = createFigure(K, stage, { height: 1.72, name: 'EnsemblePianist' });
    const pSpec = seatSpecOf(pianist, bench);
    const pianistBase = pianist.restPose({ x: pSpec.x, y: pSpec.floorY, z: pSpec.z, yaw: pSpec.yaw }, { posture: 'seated', seatHeight: 0.48 });

    // 2. Guitarist + ParlorGuitar
    const guitar = createParlorGuitar(K, stage, { held: true });
    const guitarist = createFigure(K, stage, { height: 1.66, name: 'EnsembleGuitarist' });
    const guitaristBase = guitarist.restPose({ x: -1.2, y: 0, z: 0.2, yaw: 0.15 }, { posture: 'seated', seatHeight: 0.46 });

    // 3. Upright Bassist + UprightBass
    const bass = createUprightBass(K, stage, { held: true });
    const bassist = createFigure(K, stage, { height: 1.84, name: 'EnsembleBassist' });
    const bassistBase = bassist.restPose({ x: 0.4, y: 0, z: -0.6, yaw: -0.1 }, { posture: 'standing' });

    // 4. Drummer + JazzDrumKit + DrumThrone + 2 Drumsticks
    const kit = createJazzDrumKit(K, stage, { x: 2.4, z: -1.1 });
    const throne = createDrumThrone(K, stage, { x: 2.4, z: -0.52, yaw: Math.PI });
    const sticks = {
      right: createDrumstick(K, stage, { held: true }),
      left: createDrumstick(K, stage, { held: true }),
    };
    const drummer = createFigure(K, stage, { height: 1.76, name: 'EnsembleDrummer' });
    const dSpec = seatSpecOf(drummer, throne);
    const drummerBase = drummer.restPose({ x: dSpec.x, y: dSpec.floorY, z: dSpec.z, yaw: dSpec.yaw }, { posture: 'seated', seatHeight: 0.50 });

    // 5. Hornist + Trumpet + VintageMicStand
    const trumpet = createTrumpet(K, stage, { held: true });
    createVintageMicStand(K, stage, { x: -0.2, z: 1.2, yaw: Math.PI });
    const hornist = createFigure(K, stage, { height: 1.78, name: 'EnsembleHornist' });
    const hornistBase = hornist.restPose({ x: -0.2, y: 0, z: 0.65, yaw: 0.05 }, { posture: 'standing' });

    // 6. Violinist + Violin + Bow + MusicStand
    const violin = createViolin(K, stage, { held: true });
    const bow = createBow(K, stage, { kind: 'violin', held: true });
    createMusicStand(K, stage, { x: 1.4, z: 1.15, yaw: Math.PI });
    const violinist = createFigure(K, stage, { height: 1.62, name: 'EnsembleViolinist' });
    const violinistBase = violinist.restPose({ x: 1.4, y: 0, z: 0.45, yaw: -0.12 }, { posture: 'standing' });

    // Shared deterministic scores
    const pianoScore = createMusicScoreTrack([
      { t: 0.0, pitch: 48, velocity: 0.8, duration: 0.5, part: 'piano', hand: 'left' },
      { t: 0.0, pitch: 67, velocity: 0.85, duration: 0.4, part: 'piano', hand: 'right' },
      { t: 0.5, pitch: 53, velocity: 0.8, duration: 0.5, part: 'piano', hand: 'left' },
      { t: 0.5, pitch: 72, velocity: 0.9, duration: 0.4, part: 'piano', hand: 'right' },
      { t: 1.0, pitch: 55, velocity: 0.82, duration: 0.5, part: 'piano', hand: 'left' },
      { t: 1.0, pitch: 74, velocity: 0.88, duration: 0.45, part: 'piano', hand: 'right' },
    ]);
    const guitarScore = createMusicScoreTrack([
      { t: 0.0, pitch: 55, velocity: 0.8, duration: 0.4, part: 'guitar', hand: 'right' },
      { t: 0.5, pitch: 60, velocity: 0.85, duration: 0.4, part: 'guitar', hand: 'right' },
      { t: 1.0, pitch: 64, velocity: 0.82, duration: 0.4, part: 'guitar', hand: 'right' },
    ]);
    const bassScore = createMusicScoreTrack([
      { t: 0.0, pitch: 40, velocity: 0.9, duration: 0.45, part: 'bass', hand: 'right' },
      { t: 0.5, pitch: 43, velocity: 0.85, duration: 0.45, part: 'bass', hand: 'right' },
      { t: 1.0, pitch: 45, velocity: 0.88, duration: 0.45, part: 'bass', hand: 'right' },
    ]);
    const drumScore = createMusicScoreTrack([
      { t: 0.0, pitch: 36, velocity: 0.9, duration: 0.1, part: 'kick', hand: 'foot' },
      { t: 0.0, pitch: 51, velocity: 0.85, duration: 0.1, part: 'ride', hand: 'right' },
      { t: 0.5, pitch: 38, velocity: 0.9, duration: 0.1, part: 'snare', hand: 'left' },
      { t: 1.0, pitch: 42, velocity: 0.85, duration: 0.1, part: 'hihat', hand: 'left' },
      { t: 1.0, pitch: 45, velocity: 0.88, duration: 0.1, part: 'tom', hand: 'right' },
    ]);
    const hornScore = createMusicScoreTrack([
      { t: 0.0, pitch: 62, velocity: 0.85, duration: 0.55, part: 'horn', hand: 'right' },
      { t: 1.0, pitch: 67, velocity: 0.9, duration: 0.55, part: 'horn', hand: 'right' },
    ]);
    const violinScore = createMusicScoreTrack([
      { t: 0.0, pitch: 58, velocity: 0.85, duration: 0.45, part: 'violin', hand: 'right', string: 'G' },
      { t: 0.5, pitch: 65, velocity: 0.85, duration: 0.45, part: 'violin', hand: 'right', string: 'D' },
      { t: 1.0, pitch: 72, velocity: 0.85, duration: 0.45, part: 'violin', hand: 'right', string: 'A' },
      { t: 1.5, pitch: 79, velocity: 0.85, duration: 0.45, part: 'violin', hand: 'right', string: 'E' },
    ]);

    function updateEnsemble(t) {
      applyPianoPlay(pianist, piano, pianistBase, pianoScore, t);
      applyGuitarPlay(guitarist, guitar, guitaristBase, guitarScore, t);
      applyUprightBassPlay(bassist, bass, bassistBase, bassScore, t);
      applyDrumPlay(drummer, kit, sticks, drummerBase, drumScore, t);
      applyHornPlay(hornist, trumpet, hornistBase, hornScore, t);
      applyBowedPlay(violinist, violin, bow, violinistBase, violinScore, t);
    }

    // Verify manifolds & finite transforms across the entire live 6-musician ensemble
    updateEnsemble(0.5);
    const ensManifold = auditManifolds(stage);
    assert.ok(ensManifold.ok, `Ensemble manifold failure: open=${ensManifold.open.length}, inv=${ensManifold.inverted.length}`);
    const ensXform = auditTransforms(stage);
    assert.ok(ensXform.ok, `Ensemble invalid transforms: ${ensXform.invalid.length}`);

    // 3-order Forward / Reverse / LCG-1729 Shuffled 64-bit FNV-1a seek parity
    const times = Array.from({ length: 24 }, (_, i) => Number((i * 0.08).toFixed(4)));
    const forwardSigs = new Map();
    for (const t of times) {
      updateEnsemble(t);
      forwardSigs.set(t, computeSceneSignature(stage));
    }
    for (const t of times.slice().reverse()) {
      updateEnsemble(t);
      const sig = computeSceneSignature(stage);
      assert.equal(sig, forwardSigs.get(t), `Ensemble reverse seek parity mismatch at t=${t}`);
    }
    for (const t of shuffled(times, 1729)) {
      updateEnsemble(t);
      const sig = computeSceneSignature(stage);
      assert.equal(sig, forwardSigs.get(t), `Ensemble LCG-1729 shuffled seek parity mismatch at t=${t}`);
    }
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    throw new Error(`test_music_instruments failed with ${failed} failing test(s)`);
  }
  return { passed, failed };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  runMusicInstrumentTests().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
