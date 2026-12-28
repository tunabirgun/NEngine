#!/usr/bin/env node
/**
 * NEngine Contact Fidelity Suite
 *
 * Verifies hand, prop and face contact while a motion runs at the everyday tier, across 3 empirical
 * test conditions:
 *   - C1: 1.55 m   - C2: 1.72 m   - C3: 1.89 m
 * Covers cup sips (seated and standing, both hands, four handle directions), note-to-note travel of
 * the piano, guitar, bass, drum and bowed-string players, sticks clear of the ride cymbal, and comfort
 * pats between unequal heights.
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
import { createCoffeeCupAndSaucer } from '../src/library/props.js';
import { pairChairToDesk } from '../src/library/index.js';
import {
  createUprightPiano, createPianoBench, createJazzDrumKit, createDrumThrone, createDrumstick, createBowedString, createBow,
} from '../src/library/music_instruments.js';
import { createParlorGuitar, createUprightBass } from '../src/library/strings.js';
import { countTriangleIntersections, triTriIntersect } from '../src/validation/geometry.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';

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
