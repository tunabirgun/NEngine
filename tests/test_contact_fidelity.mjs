#!/usr/bin/env node
/**
 * NEngine Contact Fidelity Suite
 *
 * Verifies hand, prop and face contact while a motion runs at the everyday tier, across 3 empirical
 * test conditions:
 *   - C1: 1.55 m   - C2: 1.72 m   - C3: 1.89 m
 * Covers cup sips (seated and standing, both hands, four handle directions), note-to-note travel of
 * the piano, guitar, bass, drum and bowed-string players, a pianist's hands taking turns on neighbouring
 * keys, sticks clear of the ride cymbal, and comfort pats between unequal heights.
 *
 * Run: node NEngine/tests/test_contact_fidelity.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { THREE } from '../src/core/three.js';
import { createAtelier } from '../src/core/atelier.js';
import { clamp } from '../src/core/math.js';
import * as M from '../src/characters/index.js';
import { createHandShapeBuffer, freezeHandShape } from '../src/characters/hand_model.js';
import { createGripDrift } from '../src/characters/hand_motion.js';
import { createCoffeeCupAndSaucer } from '../src/library/props.js';
import { pairChairToDesk } from '../src/library/index.js';
import {
  createUprightPiano, createPianoBench, createJazzDrumKit, createDrumThrone, createDrumstick, createBowedString, createBow,
} from '../src/library/music_instruments.js';
import { createParlorGuitar, createUprightBass } from '../src/library/strings.js';
import { countTriangleIntersections, triTriIntersect } from '../src/validation/geometry.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';
import { auditBodies } from '../src/validation/body_gate.js';

const HEIGHTS = [1.55, 1.72, 1.89];
const PI = Math.PI;
const V = () => new THREE.Vector3();
const mm = (x) => (x * 1e3).toFixed(1);

// A grasp anchor can land on a string even when the visible hand misses it.
function surfaceGap(hand, point) {
  hand.updateWorldMatrix(true, true);
  const tri = new THREE.Triangle();
  const near = V();
  let gap = Infinity;
  hand.traverseVisible((mesh) => {
    if (!mesh.isMesh) return;
    const { index, attributes: { position } } = mesh.geometry;
    const vertex = (v, i) => v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
    for (let i = 0; i < (index || position).count; i += 3) {
      vertex(tri.a, i);
      vertex(tri.b, i + 1);
      vertex(tri.c, i + 2);
      tri.closestPointToPoint(point, near);
      gap = Math.min(gap, near.distanceTo(point));
    }
  });
  return gap;
}

/** World-space triangle soup of all meshes below `root`, leaving out names that contain a skipped part. */
function trianglesOf(root, skip = []) {
  const out = [];
  const v = V();
  root.traverse((o) => {
    if (!o.isMesh || skip.some((name) => o.name.includes(name))) return;
    const { position } = o.geometry.attributes;
    const { index } = o.geometry;
    const count = index ? index.count : position.count;
    for (let i = 0; i < count; i++) {
      v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(o.matrixWorld);
      out.push(v.x, v.y, v.z);
    }
  });
  return new Float32Array(out);
}

const firstOf = (rep) => rep.violations.slice(0, 2).map((v) => `${v.figure} ${v.side || ''} ${v.code} ${v.measured.toPrecision(4)} > ${v.limit} @${v.startFrame}`).join('; ');

function sipScene(height, posture, hand, cupYaw) {
  const K = createAtelier();
  const stage = new THREE.Group();
  const figure = M.createFigure(K, stage, { name: 'Drinker', height, coat: 'shirt' });
  const seated = posture === 'seated';
  const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0.3 }, seated ? { posture, seatHeight: 0.45 } : {});
  const saucer = createCoffeeCupAndSaucer(K, stage, { name: 'Saucer' });
  saucer.position.fromArray(M.rootPoint(base.root, hand ? 0.1 : -0.1, seated ? 0.74 : 1, 0.42));
  saucer.rotation.y = cupYaw;
  stage.updateMatrixWorld(true);
  const cup = saucer.userData.anchors.cup;
  const home = { pos: M.stagePointOf(stage, cup).clone(), quat: figure.stageQuat(cup).clone() };
  return { stage, figure, cup, pose: (u) => M.poseCupSip(figure, base, { hand, cup, home, u: clamp(u) }) };
}

const score = (events, opts) => M.createMusicScoreTrack(events, opts);
const notes = (count, step, pitches, duration, hand, part) =>
  Array.from({ length: count }, (_, k) => ({ t: k * step, pitch: pitches[k % pitches.length], velocity: 0.8, duration, hand, part }));

/** Players with their score events and `at(t)`: applies the pose and returns contact errors in metres. */
function players(height) {
  const K = createAtelier();
  const stage = new THREE.Group();
  const f = M.createFigure(K, stage, { name: 'Player', height, coat: 'shirt' });
  const standing = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const seated = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.46 });
  const sitOn = (seat, seatHeight) => {
    const at = M.seatSpecOf(f, seat);
    return f.restPose({ x: at.x, y: at.floorY, z: at.z, yaw: at.yaw }, { posture: 'seated', seatHeight });
  };
  const inStage = (obj, local) => stage.worldToLocal(obj.localToWorld(local));
  const grasp = (hand) => f.state.hands[hand].grasp;
  const contactError = (hand, target) => Math.max(
    grasp(hand).distanceTo(target),
    surfaceGap(f.arms[hand].rig.root, stage.localToWorld(target.clone())),
  );
  const list = [];

  const piano = createUprightPiano(K, stage, {});
  const bench = createPianoBench(K, stage, { z: 0.62, yaw: PI });
  pairChairToDesk(bench, piano);
  const pianoEvents = [...notes(16, 0.25, [60, 64, 67, 72, 67, 64], 0.2, 'right'), ...notes(8, 0.5, [43, 50, 48], 0.4, 'left')];
  const pianoScore = score(pianoEvents);
  const pianoBase = sitOn(bench, 0.48);
  list.push({
    name: 'piano', f, events: pianoEvents, limit: 0.006, play: (t) => M.applyPianoPlay(f, piano, pianoBase, pianoScore, t),
    error: (ev) => contactError(ev.hand === 'left' ? 1 : 0, inStage(piano, piano.userData.api.keyPoint(ev.pitch - 21, V()))),
  });

  const guitar = createParlorGuitar(K, stage, { held: true });
  const guitarEvents = notes(16, 0.25, [40, 47, 52, 55, 59, 64], 0.2, 'right');
  const guitarScore = score(guitarEvents);
  list.push({
    name: 'guitar', f, events: guitarEvents, limit: 0.006, play: (t) => M.applyGuitarPlay(f, guitar, seated, guitarScore, t),
    error: (ev, res) => {
      const at = (u) => inStage(guitar, guitar.userData.api.stringPoint(ev.pitch % 6, u, V()));
      return Math.max(contactError(0, at(res.instrumentState.pickU)), contactError(1, at(0.5 + (0.26 * (ev.pitch % 12)) / 11)));
    },
  });

  const bass = createUprightBass(K, stage, { held: true });
  const bassEvents = notes(8, 0.5, [40, 45, 50, 43], 0.45, 'right');
  const bassScore = score(bassEvents);
  list.push({
    name: 'upright bass', f, events: bassEvents, limit: 0.006, play: (t) => M.applyUprightBassPlay(f, bass, standing, bassScore, t),
    error: (ev, res) => {
      const at = (u) => inStage(bass, bass.userData.api.stringPoint(ev.pitch % 4, u, V()));
      return Math.max(contactError(0, at(res.instrumentState.pluckU)), contactError(1, at(0.58 + (0.22 * (ev.pitch % 12)) / 11)));
    },
  });

  for (const [kind, pitches, base, u] of [['violin', [55, 62, 69, 76], standing, 0.085], ['cello', [36, 43, 50, 57], seated, 0.09]]) {
    const instrument = createBowedString(K, stage, { kind, held: true });
    const bow = createBow(K, stage, { kind, held: true });
    const events = notes(8, 0.5, pitches, 0.45, 'right');
    const track = score(events);
    list.push({
      name: kind, f, events, limit: 0.001, play: (t) => M.applyBowedPlay(f, instrument, bow, base, track, t),
      error: (ev, res) => {
        const string = inStage(instrument, instrument.userData.api.stringPoint(pitches.indexOf(ev.pitch), u, V()));
        const hair = inStage(bow, bow.userData.api.hairPoint(res.instrumentState.bowU, V()));
        return Math.max(hair.distanceTo(string), grasp(0).distanceTo(M.stagePointOf(stage, bow.userData.anchors.frogGrip, V())));
      },
    });
  }

  const kit = createJazzDrumKit(K, stage, {});
  const throne = createDrumThrone(K, stage, { z: 0.58, yaw: PI });
  const sticks = { right: createDrumstick(K, stage, { held: true }), left: createDrumstick(K, stage, { held: true }) };
  const beats = [0, 1, 2, 3].flatMap((k) => [
    { t: k, pitch: 51, velocity: 0.8, duration: 0.1, part: k % 2 ? 'tom' : 'ride', hand: 'right' },
    { t: k + 0.5, pitch: 38, velocity: 0.9, duration: 0.1, part: k % 2 ? 'hihat' : 'snare', hand: 'left' },
    { t: k + 0.5, pitch: 51, velocity: 0.7, duration: 0.1, part: 'ride', hand: 'right' },
  ]);
  const beatScore = score(beats, { restitution: 0.72 });
  const drumBase = sitOn(throne, 0.5);
  const strikes = { ride: 'rideStrike', tom: 'tomStrike', snare: 'snareStrike', hihat: 'hiHatStrike' };
  list.push({
    name: 'drums', f, events: beats, limit: 0.006, onsetOnly: true, stage, kit, stick: sticks.right, play: (t) => M.applyDrumPlay(f, kit, sticks, drumBase, beatScore, t),
    error: (ev) => M.stagePointOf(stage, sticks[ev.hand].userData.anchors.tip, V()).distanceTo(M.stagePointOf(stage, kit.userData.anchors[strikes[ev.part]], V())),
  });
  return list;
}

const note = (t, pitch, hand, duration, velocity = 0.8) => ({ t, pitch, velocity, duration, hand, part: 'piano' });
const keyDepth = (keys, pitch) => keys.find((key) => key.index === pitch - 21)?.depth ?? 0;
const finite = (v) => typeof v === 'number' ? Number.isFinite(v) : !v || typeof v !== 'object' || Object.values(v).every(finite);

function assertKeyStep(pitch, before, depth, t) {
  const step = Math.abs(depth - before);
  assert.ok(step < 0.25, `pitch ${pitch} moves ${step.toFixed(3)} of its way in 1/240 s at ${t.toFixed(4)} s`);
}

function assertCallbackMotion({ play, handAt, events }, callback, times) {
  for (const t of times) {
    const full = play(t).instrumentState.keys;
    const actual = play(t, callback).instrumentState.keys;
    for (const { pitch } of events) {
      const depth = keyDepth(actual, pitch);
      const expected = keyDepth(full, pitch);
      assert.ok(expected > 0 && Math.abs(depth - expected) < 1e-9, `pitch ${pitch} at ${t} s: depth ${depth}, expected ${expected}`);
    }
  }
  // The hand must stay continuous as the note enters and leaves the press window.
  const ev = events[0];
  for (const edge of [ev.t - 0.12, ev.t + ev.duration + 0.07]) {
    play(edge - 1e-7, callback);
    const before = handAt(ev).clone();
    play(edge + 1e-7, callback);
    const jump = before.distanceTo(handAt(ev));
    assert.ok(jump < 1e-4, `${ev.hand} hand jumps ${mm(jump)} mm at ${edge.toFixed(3)} s`);
  }
}

/** Six notes `gap` seconds apart for hands that alternate on `left` and `right`, too close for both to stay on their keys. */
const takeTurns = (left, right, gap, velocity) => Array.from({ length: 6 }, (_, k) => {
  const own = k % 2 ? right : left;
  return note(k * gap, own[(k >> 1) % own.length], k % 2 ? 'right' : 'left', 0.8 * gap, velocity);
});

/** A seated pianist who plays `events`. */
function pianist(height, events, hands) {
  const K = createAtelier();
  const stage = new THREE.Group();
  const f = M.createFigure(K, stage, { name: 'Pianist', height, coat: 'shirt', ...(hands && { hands }) });
  const piano = createUprightPiano(K, stage, { name: 'Piano' });
  const bench = createPianoBench(K, stage, { name: 'Bench' });
  const { basePose } = M.fitPianoBench(f, piano, bench);
  const track = score(events);
  const play = (t, source = track) => M.applyPianoPlay(f, piano, basePose, source, t);
  const handAt = (ev) => f.state.hands[ev.hand === 'left' ? 1 : 0].grasp;
  const key = (pitch) => stage.worldToLocal(piano.localToWorld(piano.userData.api.keyPoint(pitch - 21, V())));
  const error = (ev, t) => {
    play(t);
    return handAt(ev).distanceTo(key(ev.pitch));
  };
  const frames = Math.round(60 * Math.max(...events.map((ev) => ev.t))) + 12;
  const assertCalm = (label) => {
    const rep = auditMotionEnvelope(f, (k) => { play(k / 60); }, 0, frames, { tier: 'everyday' });
    assert.ok(rep.ok, `${label}: ${firstOf(rep)}`);
  };
  const assertClear = (label) => {
    const { violations } = auditBodies({
      root: stage, figures: [f], evalFrame: (k) => { play(k / 60); }, frames: Array.from({ length: frames }, (_, k) => k), fps: 60, stage: 'exact', things: true,
    });
    assert.equal(violations.length, 0, `${label}: ${violations.slice(0, 2).map((v) => `${v.partA}~${v.partB} ${mm(v.measured)} mm @${v.frame}`).join('; ')}`);
  };
  return { f, events, track, play, key, handAt, error, frames, assertCalm, assertClear };
}

export async function runContactFidelityTests() {
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (error) {
      failed++;
      console.log(`  [FAIL] ${name}\n         ${error.message}`);
    }
  };
  console.log('Contact fidelity: sips, musicians and pats');

  check('Cup sip: rim at the lips, opening toward the face, hand clear of cup and head', () => {
    for (const [i, height] of HEIGHTS.entries()) {
      for (const posture of ['seated', 'standing']) {
        for (const [q, cupYaw] of [0, PI / 2, PI, -PI / 2].entries()) {
          const hand = (i + q) % 2;
          const label = `${height} m ${posture}, hand ${hand}, handle ${q * 90} deg`;
          const { stage, figure, cup, pose } = sipScene(height, posture, hand, cupYaw);
          for (const u of [0.24, 0.3, 0.38, 0.46, 0.5, 0.545, 0.58, 0.66, 0.74, 0.8]) {
            figure.applyPose(pose(u));
            stage.updateMatrixWorld(true);
            const arm = figure.arms[hand];
            const mitt = trianglesOf(arm.rig.root);
            const forearm = trianglesOf(arm.joint, ['hand', 'mitt', 'thumb']);
            const body = trianglesOf(cup, ['handle', 'coffee']);
            const head = trianglesOf(figure.head);
            assert.equal(countTriangleIntersections(mitt, body, 1), 0, `${label}: hand cuts the cup at u ${u}`);
            assert.equal(countTriangleIntersections(forearm, body, 1), 0, `${label}: wrist cuts the cup at u ${u}`);
            assert.equal(countTriangleIntersections(mitt, head, 1), 0, `${label}: hand cuts the face at u ${u}`);
            assert.equal(countTriangleIntersections(trianglesOf(cup), head, 1), 0, `${label}: cup cuts the face at u ${u}`);
            assert.ok(figure.state.hands[hand].residual < 1e-3, `${label}: hold misses by ${mm(figure.state.hands[hand].residual)} mm`);
            if (u < 0.53 || u > 0.56) continue;
            const lip = new THREE.Vector3(0, -0.055, 0.101).applyMatrix4(figure.head.matrixWorld);
            let near = Infinity;
            for (let k = 0; k < 90; k++) {
              const a = (k * PI) / 45;
              near = Math.min(near, new THREE.Vector3(0.041 * Math.cos(a), 0.064, 0.041 * Math.sin(a)).applyMatrix4(cup.matrixWorld).distanceTo(lip));
            }
            assert.ok(near < 0.008, `${label}: rim is ${mm(near)} mm from the lips`);
            const up = new THREE.Vector3(0, 1, 0).transformDirection(cup.matrixWorld);
            const face = new THREE.Vector3(0, 0, 1).transformDirection(figure.head.matrixWorld);
            assert.ok(-up.dot(face) > 0.25, `${label}: opening turns ${up.dot(face).toFixed(2)} from the face`);
          }
        }
      }
    }
  });

  check('Cup sip control: a hand pushed 25 mm inward is found inside the cup', () => {
    for (const height of HEIGHTS) {
      const { stage, figure, cup, pose } = sipScene(height, 'seated', 1, PI / 2);
      const p = M.clonePose(pose(0.545));
      const centre = M.stagePointOf(stage, cup, V());
      const at = new THREE.Vector3().fromArray(p.hands[1].pos);
      const inward = centre.sub(at).setY(0).setLength(0.025);
      p.hands[1].pos = at.add(inward).toArray();
      figure.applyPose(p);
      stage.updateMatrixWorld(true);
      assert.ok(countTriangleIntersections(trianglesOf(figure.arms[1].rig.root), trianglesOf(cup, ['handle', 'coffee']), 1) > 0);
    }
  });

  check('Playing mitts bend to the contact point without folding through themselves', () => {
    for (const { name, f, play } of players(1.72)) {
      play(0);
      f.root.updateMatrixWorld(true);
      for (const { rig } of f.arms) {
        if (!rig.shape.fingertip) continue;
        const triangles = trianglesOf(rig.mitt);
        const indices = rig.mitt.geometry.index.array;
        for (let a = 0; a < indices.length; a += 3) {
          const face = indices.subarray(a, a + 3);
          for (let b = 0; b < a; b += 3) {
            if (face.includes(indices[b]) || face.includes(indices[b + 1]) || face.includes(indices[b + 2])) continue;
            assert.ok(!triTriIntersect(triangles, 3 * a, triangles, 3 * b), `${name} folded mitt at triangles ${a / 3}, ${b / 3}`);
          }
        }
      }
    }
  });

  check('A playing mitt forms and relaxes gradually, without a snap or a fold', () => {
    for (const { name, f, play } of players(1.72).filter((p) => ['piano', 'guitar', 'upright bass'].includes(p.name))) {
      play(0);
      for (const { rig } of f.arms) {
        const shape = rig.shape;
        const { position } = rig.mitt.geometry.attributes;
        let before = null;
        for (let k = 0; k <= 40; k++) {
          rig.setShape(M.blendHandShape('relaxed', shape, k / 40));
          const now = Float32Array.from(position.array);
          if (before) {
            let step = 0;
            for (let i = 0; i < now.length; i += 3) step = Math.max(step, Math.hypot(now[i] - before[i], now[i + 1] - before[i + 1], now[i + 2] - before[i + 2]));
            assert.ok(step < 0.004, `${name}: a mitt vertex moves ${mm(step)} mm between blend steps ${k - 1} and ${k}`);
          }
          before = now;
        }
        rig.setShape(shape);
      }
    }
    // A reused buffer keeps nothing of the last shape, and a hand that does not play carries no fingertip.
    const press = freezeHandShape({ ...createHandShapeBuffer(), fingertip: 1 });
    const buffer = createGripDrift(press).sample(0.3);
    assert.equal(buffer.fingertip, 1);
    assert.equal(createGripDrift(freezeHandShape(createHandShapeBuffer())).sample(0.3, buffer).fingertip, 0);
    assert.ok(!('fingertip' in M.blendHandShape('relaxed', 'open_gesture', 0.5)));
  });

  check('Pianist hands on neighbouring keys take turns: on every note, inside the limits, clear of other keys', () => {
    for (const height of HEIGHTS) {
      for (const [left, right, gap] of [[[60, 59, 57], [62, 64, 60], 0.5], [[61, 58], [63, 66], 0.33], [[60, 58], [62, 63], 0.25]]) {
        const label = `${height} m, ${gap} s apart`;
        const { events, error, assertCalm, assertClear } = pianist(height, takeTurns(left, right, gap));
        for (const ev of events) {
          for (const later of [0, 0.05]) {
            const off = error(ev, ev.t + later);
            assert.ok(off < 0.006, `${label}: ${mm(off)} mm off at ${(ev.t + later).toFixed(2)} s`);
          }
        }
        assertCalm(label);
        assertClear(label);
      }
    }
  });

  check('Pianist hands stay calm and clear in awkward scores, and keys move with the hand that plays them', () => {
    const scores = {
      'struck together': [note(0, 60, 'left', 0.4), note(0, 62, 'right', 0.4), note(1, 59, 'left', 0.4), note(1, 64, 'right', 0.4)],
      'uneven gaps': [note(0, 60, 'left', 0.4), note(0.5, 62, 'right', 0.1), note(0.65, 60, 'left', 0.3), note(1.3, 62, 'right', 0.2)],
      'fast and crossed': takeTurns([67], [60], 0.25),
      'same key': takeTurns([60], [60], 0.25),
      quiet: takeTurns([60], [62], 0.4, 0.2),
      loud: takeTurns([60], [62], 0.4, 1),
      legato: takeTurns([60, 59], [62, 64], 0.5).map((ev) => ({ ...ev, duration: 0.8 })),
      crossover: [note(0, 60, 'left', 0.3), note(0.5, 62, 'right', 0.3), note(1, 67, 'left', 0.3), note(1.5, 62, 'right', 0.3)],
      'held under a repeat': [note(0, 60, 'left', 1.2), note(0.5, 62, 'left', 0.3), note(0.9, 74, 'right', 0.3), note(1.5, 60, 'left', 0.2)],
      'quick uneven repeats': [note(0.2, 60, 'right', 0.5), note(0.3, 60, 'right', 0.5), note(0.35, 60, 'right', 0.5)],
      'pickup before zero': [note(-0.1, 58, 'left', 0.08), note(0, 60, 'left', 0.4), note(1, 62, 'right', 0.3)],
    };
    for (const height of [1.72, 1.89]) {
      for (const [name, events] of Object.entries(scores)) {
        const label = `${height} m, ${name}`;
        const { f, play, key, handAt, frames, assertCalm, assertClear } = pianist(height, events);
        assertCalm(label);
        assertClear(label);
        for (const { t } of events) {
          const [before, after] = [t - 1e-6, t + 1e-6].map((at) => {
            play(at);
            return f.state.hands.map((h) => h.grasp.clone());
          });
          before.forEach((p, i) => assert.ok(p.distanceTo(after[i]) < 1e-4, `${label}: a hand jumps ${mm(p.distanceTo(after[i]))} mm at ${t} s`));
        }
        let was = new Map();
        for (let k = 0; k < 4 * frames; k++) {
          const now = new Map(play(k / 240).instrumentState.keys.map(({ index, depth }) => [index, depth]));
          for (const index of k ? new Set([...was.keys(), ...now.keys()]) : []) {
            const step = Math.abs((now.get(index) ?? 0) - (was.get(index) ?? 0));
            assert.ok(step < 0.25, `${label}: key ${index} moves ${step.toFixed(2)} of its way in 1/240 s at frame ${k / 4}`);
          }
          for (const [index, depth] of now) {
            const off = Math.min(...events.filter((ev) => ev.pitch - 21 === index).map((ev) => Math.abs(handAt(ev).x - key(ev.pitch).x)));
            assert.ok(depth < 0.2 || off < 0.09, `${label}: key ${index} stays down with its hand ${mm(off)} mm away at frame ${k / 4}`);
          }
          was = now;
        }
      }
    }
  });

  for (const duration of [0.4, 0.1, 0.05]) {
    check(`All notes of a ${duration} s chord press and release together and gradually`, () => {
      const pitches = [48, 52, 55];
      const player = pianist(1.72, pitches.map((pitch) => note(0.5, pitch, 'left', duration)));
      const { play, events } = player;
      const end = Math.round((0.5 + duration) * 240);
      let was = [0, 0, 0];
      for (let k = 60; k <= end + 24; k++) {
        const { keys } = play(k / 240).instrumentState;
        const now = pitches.map((pitch) => keyDepth(keys, pitch));
        now.forEach((depth, i) => {
          assertKeyStep(pitches[i], was[i], depth, k / 240);
          assert.ok(Math.abs(depth - now[0]) < 1e-9, `chord depths ${now} differ at ${(k / 240).toFixed(4)} s`);
        });
        if (k === 120) assert.ok(now[0] > 0.75, `the chord is only ${now[0].toFixed(2)} down on its onset`);
        if (k >= 120 && k <= (120 + end) / 2) assert.ok(now[0] > 0.5, `chord released early at ${k / 240} s`);
        if (k === end + 1) assert.ok(now[0] > 0, 'chord lost its release immediately after note-off');
        was = now;
      }
      assert.ok(was.every((depth) => depth < 0.01), `chord still down at depths ${was}`);
      const callback = (t) => ({ activeNotes: t >= 0.5 && t < 0.5 + duration ? events : [] });
      assertCallbackMotion(player, callback, [0.47, 0.5, 0.5 + duration + 0.001]);
    });
  }

  check('A key is let go before it is struck again, and a long note never presses it again by itself', () => {
    const depthAt = ({ play }, t, pitch = 60) => keyDepth(play(t).instrumentState.keys, pitch);
    const repeat = pianist(1.72, [note(0, 60, 'left', 3, 1), note(0.8, 60, 'left', 0.2, 0.3), note(1.3, 62, 'left', 0.3)]);
    const least = Math.min(...Array.from({ length: 25 }, (_, k) => depthAt(repeat, 0.7 + k / 240)));
    assert.ok(least < 0.2, `a repeated key comes up only to ${least.toFixed(2)}`);
    assert.ok(Math.abs(depthAt(repeat, 0.85) - 0.3) < 0.02, `a soft repeat of a loud note is ${depthAt(repeat, 0.85).toFixed(2)} deep`);
    const stays = {
      'after its repeat': [repeat, 1.1],
      'after the other hand struck it': [pianist(1.72, [note(0, 60, 'left', 3), note(0.8, 60, 'right', 0.2)]), 1.1],
      'when its hand comes back': [pianist(1.72, [note(0, 60, 'left', 3), note(0.5, 74, 'left', 0.3), note(1, 62, 'left', 0.3)]), 0.5],
      'when its hand stepped aside': [pianist(1.72, [note(0, 60, 'left', 3), note(0.5, 58, 'right', 0.3), note(1.25, 74, 'right', 0.3)]), 0.5],
    };
    for (const [name, [player, from]] of Object.entries(stays)) {
      for (let t = from; t < 1.7; t += 1 / 60) assert.ok(depthAt(player, t) < 0.01, `${name}: the key is ${depthAt(player, t).toFixed(2)} down at ${t.toFixed(2)} s`);
      const { keys } = player.play(1.5, (t) => player.track(Math.round(60 * t) / 60)).instrumentState;
      assert.deepEqual(keys, player.play(1.5).instrumentState.keys, `${name}: a callback that rounds its time moves other keys`);
    }
  });

  check('A held key stays down while the other hand leaves, whatever the onsets and the rounding of a callback', () => {
    const depthAt = ({ play }, t) => keyDepth(play(t).instrumentState.keys, 60);
    const leaving = pianist(1.72, [note(-0.6, 61, 'right', 0.3), note(0, 60, 'left', 5, 1), note(2.5, 84, 'right', 0.3)]);
    for (let t = 0; t < 4; t += 0.05) assert.ok(depthAt(leaving, t) > 0.99, `the held key is ${depthAt(leaving, t).toFixed(2)} down at ${t.toFixed(2)} s`);
    // Two onsets closer than the engine tells apart, then callbacks that round their time.
    const twins = pianist(1.72, [note(0.3, 60, 'left', 3), note(0.1 + 0.2, 62, 'left', 0.3)]);
    assert.ok(depthAt(twins, 0.5) > 0.7);
    const { play, track } = pianist(1.72, [note(0, 60, 'left', 0.4), note(0.51, 62, 'right', 0.4), note(1.25, 74, 'right', 0.3)]);
    const leap = pianist(1.72, [note(0, 72, 'left', 0.2), note(0.305, 60, 'left', 3), note(0.8, 62, 'left', 0.3)]);
    for (const way of ['floor', 'ceil', 'round']) {
      const rounded = (score) => (t) => score(Math[way](30 * t) / 30);
      for (const t of [0.35, 0.9, 1.3]) assert.ok(keyDepth(leap.play(t, rounded(leap.track)).instrumentState.keys, 60) > 0.7, `${way}: the held key is up at ${t} s`);
      for (let k = 0; k <= 90; k++) {
        const [before, after] = [-1e-6, 1e-6].map((dt) => play(k / 60 + dt, rounded(track)).pose.hands.map(({ pos }) => new THREE.Vector3(...pos)));
        before.forEach((p, i) => assert.ok(p.distanceTo(after[i]) < 1e-4, `${way}: a hand jumps ${mm(p.distanceTo(after[i]))} mm at ${(k / 60).toFixed(3)} s`));
      }
    }
  });

  check('A 25 ms activeNotes chord follows the compiled key depths at 240 Hz', () => {
    const events = [48, 52, 55].map((pitch) => note(0.5, pitch, 'left', 0.025));
    const { play } = pianist(1.72, events);
    const byEnd = events.map(({ duration, ...ev }) => ({ ...ev, end: ev.t + duration }));
    for (const [field, notes] of [['duration', events], ['end', byEnd]]) {
      const callback = (t) => ({ activeNotes: t >= events[0].t && t < byEnd[0].end ? notes : [] });
      const was = [0, 0, 0];
      for (let k = 90; k <= 144; k++) {
        const t = k / 240;
        const full = play(t).instrumentState.keys;
        const actual = play(t, callback).instrumentState.keys;
        for (const [i, { pitch }] of events.entries()) {
          const depth = keyDepth(actual, pitch);
          const expected = keyDepth(full, pitch);
          assertKeyStep(pitch, was[i], depth, t);
          assert.ok(Math.abs(depth - expected) < 1e-9, `${field}: pitch ${pitch} at ${t} s: depth ${depth}, expected ${expected}`);
          if (t === events[0].t) assert.ok(depth > 0.5, `pitch ${pitch} only ${depth} down at onset`);
          was[i] = depth;
        }
      }
    }
  });

  check('Score callbacks without pressNotes preserve the whole chord through attack and release', () => {
    const pitches = [48, 52, 55];
    const player = pianist(1.72, pitches.map((pitch) => note(0.5, pitch, 'left', 0.2)));
    const legacy = (t) => {
      const { pressNotes, ...frame } = player.track(t);
      return frame;
    };
    assertCallbackMotion(player, legacy, [0.47, 0.55, 0.701]);
  });

  for (const [height, velocity, phase] of [[1.72, 0.8, 0], [1.89, 0.8, 0], [1.72, 1, 0.75], [1.89, 1, 0.75]]) {
    check(`Crossed hands at ${height} m release keys gradually between strikes 0.3 s apart at velocity ${velocity}`, () => {
      const events = takeTurns([67], [60], 0.3, velocity);
      const { play, key, handAt } = pianist(height, events);
      for (const ev of events) {
        const depth = keyDepth(play(ev.t).instrumentState.keys, ev.pitch);
        const off = handAt(ev).distanceTo(key(ev.pitch));
        assert.ok(depth > velocity - 0.05 && off < 0.006, `pitch ${ev.pitch} at ${ev.t} s: depth ${depth}, hand ${mm(off)} mm away`);
      }
      const hands = events.slice(0, 2);
      const last = events.at(-1);
      const was = [0, 0];
      for (let k = -30; k <= Math.ceil(240 * (last.t + last.duration + 0.1)); k++) {
        const t = (k + phase) / 240;
        const { keys } = play(t).instrumentState;
        for (const [i, ev] of hands.entries()) {
          const depth = keyDepth(keys, ev.pitch);
          assertKeyStep(ev.pitch, was[i], depth, t);
          const off = Math.abs(handAt(ev).x - key(ev.pitch).x);
          assert.ok(depth < 0.2 || off < 0.09, `pitch ${ev.pitch} stays down with its hand ${mm(off)} mm away at ${t} s`);
          was[i] = depth;
        }
      }
      assert.ok(was.every((depth) => depth < 0.01), `keys still down at depths ${was}`);
    });
  }

  check('Callback notes without a time or a length press their keys and leave the hands where they are', () => {
    const { play } = pianist(1.72, []);
    const hands = (t, activeNotes) => play(t, () => ({ activeNotes })).pose.hands.map(({ pos }) => [...pos]);
    for (const ev of [{ pitch: 60, velocity: 0.8, hand: 'left' }, { ...note(0.5, 60, 'left', 0) }]) {
      assert.ok(keyDepth(play(0.5, () => ({ activeNotes: [ev] })).instrumentState.keys, 60) > 0.2);
      assert.deepEqual(hands(0.5, [ev]), hands(0.5, []));
    }
  });

  check('A function score with only activeNotes plays both hands and ignores pedal marks', () => {
    const played = [{ ...note(0.5, 36, 'left', 0.4), end: 0.9 }, note(0.5, 84, 'right', 0.2, 0.55)];
    const events = [...played, { ...note(0.5, 48, 'left', 0.6), part: 'pedal' }, { ...note(0.5, 72, 'right', 0.6), part: 'sustain' }];
    const track = (t) => ({ activeNotes: events.filter((ev) => ev.t <= t && t < ev.t + ev.duration) });
    const { play } = pianist(1.72, events);
    for (const t of [0.5, 0.6, 0.8, 1, 1.2]) {
      const { pose, instrumentState: { keys } } = play(t, track);
      for (const ev of played) {
        const depth = keyDepth(keys, ev.pitch);
        const expected = t < ev.t + ev.duration ? ev.velocity : 0;
        assert.ok(Math.abs(depth - expected) < 0.01, `pitch ${ev.pitch} at ${t} s: depth ${depth}, expected ${expected}`);
      }
      assert.ok(finite(pose) && finite(keys), `non-finite piano pose or keys at ${t} s`);
      assert.ok(keys.every(({ index }) => played.some((ev) => ev.pitch - 21 === index)), `pedal pressed a key at ${t} s`);
    }
    assert.deepEqual(play(0.5, null).instrumentState.keys, [{ index: 27, depth: 0.6 }, { index: 51, depth: 0.6 }]);
  });

  check('Timed callbacks match key attack and release while untimed notes press directly', () => {
    const left = note(0.5, 50, 'left', 0.3);
    const player = pianist(1.72, [left]);
    const { t, duration, ...untimed } = left;
    for (const ev of [left, { ...untimed, t, end: t + duration }]) {
      const callback = (at) => ({ activeNotes: t <= at && at < t + duration ? [ev] : [] });
      assertCallbackMotion(player, callback, [0.47, 0.5, 0.799, 0.801]);
    }
    const { keys } = player.play(0.55, () => ({ activeNotes: [untimed] })).instrumentState;
    assert.equal(keyDepth(keys, left.pitch), left.velocity);
  });

  check('A timed right-hand stream still lets activeNotes play the left hand', () => {
    const activeNotes = [note(0.5, 36, 'left', 0.2), note(0.5, 84, 'right', 0.2)].map((ev) => ({ ...ev, end: 0.7 }));
    const [left, right] = activeNotes;
    const { play } = pianist(1.72, activeNotes);
    for (const streams of [{}, { left: {} }, { left: { active: [left] } }]) {
      const activeByHand = { ...streams, right: { prev: right, active: [right] } };
      const { keys } = play(0.55, () => ({ activeNotes, activeByHand })).instrumentState;
      for (const ev of activeNotes) assert.equal(keyDepth(keys, ev.pitch), ev.velocity, `pitch ${ev.pitch} with only the right hand timed`);
    }
  });

  for (const structured of [false, true]) {
    check(`Notes with duration but no end play with ${structured ? 'a right-hand stream' : 'empty activeByHand'}`, () => {
      const ev = note(0.5, 84, 'right', 0.3);
      const { play } = pianist(1.72, [ev]);
      const activeByHand = structured ? { right: { prev: ev, active: [ev], sustain: ev.velocity } } : {};
      const { pose, contacts, instrumentState } = play(0.6, () => ({ activeNotes: [ev], activeByHand }));
      assert.ok(finite(pose.hands) && finite(contacts) && finite(instrumentState), 'non-finite hand or key state');
      const depth = keyDepth(instrumentState.keys, ev.pitch);
      assert.ok(Math.abs(depth - ev.velocity) < 0.01, `pitch ${ev.pitch} at 0.6 s: depth ${depth}, expected ${ev.velocity}`);
    });
  }

  check('A pedal mark in the score leaves the hands where they are', () => {
    const events = [{ t: 0, pitch: 60, duration: 0.4, hand: 'left' }, { t: 1, pitch: 64, duration: 0.4, hand: 'right' }];
    const plain = score(events);
    for (const part of ['pedal', 'sustain']) {
      const pedalled = score([...events, { t: 0.45, pitch: 0, duration: 0.2, part }, { t: 0.7, pitch: 72, duration: 0.2, hand: 'right', part }]);
      for (const t of [0, 0.3, 0.44, 0.5, 0.8, 1, 1.2]) {
        for (const hand of ['left', 'right']) {
          const [a, b] = [plain, pedalled].map((track) => track(t).activeByHand[hand]);
          assert.deepEqual([b.prev?.pitch, b.next?.pitch], [a.prev?.pitch, a.next?.pitch], `${part}: ${hand} hand at ${t} s`);
        }
      }
      const { play } = pianist(1.72, [...events, { t: 0.7, pitch: 72, duration: 0.2, hand: 'right', part }]);
      assert.ok(play(0.75).instrumentState.keys.every((key) => key.depth < 0.01), `${part}: a mark with a hand presses a key`);
    }
  });

  check('Articulated pianist hands take turns on neighbouring keys', () => {
    // The contact point of the articulated hand rides 13.8 mm above and in front of the key point.
    for (const height of HEIGHTS) {
      const { events, error, assertCalm, assertClear } = pianist(height, takeTurns([60, 59], [62, 64], 0.33), 'articulated');
      for (const ev of events) {
        const off = error(ev, ev.t);
        assert.ok(off < 0.015, `${height} m: ${mm(off)} mm off at ${ev.t.toFixed(2)} s`);
      }
      assertCalm(`${height} m`);
      assertClear(`${height} m`);
    }
  });

  check('Musicians reach every note on its onset and hold it', () => {
    for (const height of HEIGHTS) {
      for (const { name, events, limit, onsetOnly, play, error } of players(height)) {
        for (const ev of events) {
          for (const later of onsetOnly ? [0] : [0, 0.05]) {
            const off = error(ev, play(ev.t + later));
            assert.ok(off < limit, `${name} ${height} m: ${mm(off)} mm off at ${(ev.t + later).toFixed(2)} s`);
          }
        }
      }
    }
  });

  check('Musicians travel between notes within the everyday tier', () => {
    for (const height of HEIGHTS) {
      for (const { name, f, play } of players(height)) {
        const rep = auditMotionEnvelope(f, (k) => {
          play(k / 60);
        }, 0, 230, { tier: 'everyday' });
        assert.ok(rep.ok, `${name} ${height} m: ${firstOf(rep)}`);
      }
    }
  });

  check('A stick goes around the ride cymbal between ride and tom; a lowered stick is found in it', () => {
    for (const height of HEIGHTS) {
      const { f, stage, kit, stick, play } = players(height).find((p) => p.name === 'drums');
      const ride = [];
      kit.traverse((o) => o.isMesh && o.name.endsWith('rideCymbal') && ride.push(o));
      assert.equal(ride.length, 1);
      const crossings = () => {
        stage.updateMatrixWorld(true);
        const cymbal = trianglesOf(ride[0]);
        return countTriangleIntersections(trianglesOf(stick), cymbal)
          + countTriangleIntersections(trianglesOf(f.root, ['leg', 'torso', 'pelvis', 'skull', 'hair', 'Sole', 'shoe', 'toeCap', 'ankleCap']), cymbal);
      };
      // Ride at 0.5 s, tom at 1 s, ride at 1.5 s, in quarter frames between the strikes.
      for (let q = 32; q <= 88; q += 0.25) {
        play(q / 60);
        assert.equal(crossings(), 0, `${height} m: stick or hand in the ride cymbal at frame ${q}`);
      }
      play(1.5);
      stick.position.y -= 0.03;
      assert.ok(crossings() > 0, 'control: a stick 30 mm lower crosses the cymbal');
    }
  });

  check('Musicians are seek-pure in shuffled order', () => {
    for (const { name, f, play } of players(1.72)) {
      const snap = (t) => {
        play(t);
        return JSON.stringify(f.state.hands.map((h) => [h.grasp.toArray(), h.elbow.toArray()]));
      };
      const times = [0, 0.21, 0.24, 0.25, 0.4, 0.49, 0.5, 0.83, 1.3];
      const forward = times.map(snap);
      for (const k of [4, 8, 1, 6, 0, 3, 7, 2, 5]) assert.equal(snap(times[k]), forward[k], `${name} at ${times[k]} s`);
    }
  });

  check('A chord sends the hand to the note it will rest on', () => {
    const track = score([
      { t: 0, pitch: 60, duration: 0.3, hand: 'right' },
      { t: 1, pitch: 64, duration: 0.3, hand: 'right' },
      { t: 1, pitch: 72, duration: 0.3, hand: 'right' },
    ]);
    const before = track(0.9).activeByHand.right;
    assert.equal(before.next.pitch, 64);
    assert.equal(before.nextTarget.pitch, track(1).activeByHand.right.prev.pitch);
  });

  check('Comfort pat passes at its natural 3.5 s for givers from 1.50 to 1.89 m', () => {
    for (const giver of [1.5, 1.55, 1.62, 1.72, 1.89]) {
      for (const receiver of HEIGHTS) {
        const K = createAtelier();
        const stage = new THREE.Group();
        const a = M.createFigure(K, stage, { name: 'Giver', height: giver, coat: 'shirt' });
        const b = M.createFigure(K, stage, { name: 'Receiver', height: receiver, coat: 'shirt' });
        const baseA = a.restPose({ x: -0.3, y: 0, z: -0.3, yaw: 0.6 });
        const baseB = b.restPose({ x: 0, y: 0, z: 0.12, yaw: 0.4 });
        const rep = auditMotionEnvelope([a, b], (k) => {
          const r = M.poseComfortPat(a, b, baseA, baseB, clamp(k / 210));
          return [r.poseG, r.poseR];
        }, -4, 214, { tier: 'everyday' });
        assert.ok(rep.ok, `${giver} m to ${receiver} m: ${firstOf(rep)}`);
      }
    }
  });

  if (failed > 0) {
    console.log(`\nCONTACT FIDELITY TEST SUITE FAILED (${failed} / ${passed + failed} tests failed)`);
    process.exit(1);
  }
  console.log(`\nCONTACT FIDELITY TEST SUITE PASSED (${passed}/${passed} tests passed)`);
  return { ok: true, passed, failed };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runContactFidelityTests();
}
