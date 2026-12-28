/**
 * Dressed Body-Clearance, Bench/Throne Fit, Arm Posture, Motion Envelope,
 * Hand Continuity & 3-Order Seek Parity Gate for `src/characters/musicians.js`.
 *
 * Matrix:
 *   All 6 instrument families (including variants: upright piano [fitted + fixed bench],
 *   parlor guitar [seated + standing], upright bass, jazz drum kit [fitted throne],
 *   brass horn [trumpet + alto sax], bowed string [violin + cello])
 *   × 3 body sizes (`1.56 m` build `0.90`, `1.72 m` build `1.00`, `1.88 m` build `1.12`)
 *   × 3 garments (`shirt`, `jacket`, `overcoat`, `garments: 'continuous'`,
 *     `upperBody: 'articulated'`, `hands: 'articulated'`)
 *   × 2 arm postures (`standard`, `relaxed`)
 *
 * Also includes a `proveAudit()` negative control verifying a planted
 * instrument-in-body clip is caught by `auditBodies({ stage: 'exact', things: true })`.
 */

import assert from 'node:assert/strict';
import { createAtelier, THREE } from '../src/core/index.js';
import {
  createUprightPiano,
  createPianoBench,
  createParlorGuitar,
  createUprightBass,
  createJazzDrumKit,
  createDrumThrone,
  createDrumstick,
  createBrassHorn,
  createBowedString,
  createBow,
  pairChairToDesk,
} from '../src/library/index.js';
import {
  createFigure,
  seatSpecOf,
  auditArmPosture,
  createMusicScoreTrack,
  applyPianoPlay,
  applyGuitarPlay,
  applyUprightBassPlay,
  applyDrumPlay,
  applyHornPlay,
  applyBowedPlay,
} from '../src/characters/index.js';
import { fitPianoBench, fitDrumThrone } from '../src/characters/musicians.js';
import { auditBodies } from '../src/validation/body_gate.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';
import { auditHandFlips } from '../src/validation/motion_continuity.js';
import { proveAudit } from '../src/validation/proof.js';

const PI = Math.PI;
const FPS = 60;
const END_FRAME = 60;
const BODY_FRAMES = [0, 30, 60];
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

const SIZES = [
  { key: '1.56', height: 1.56, build: 0.90 },
  { key: '1.72', height: 1.72, build: 1.00 },
  { key: '1.88', height: 1.88, build: 1.12 },
];
const COATS = ['shirt', 'jacket', 'overcoat'];
const ARM_POSTURES = ['standard', 'relaxed'];

function makeDressedFigure(K, root, size, coat, armPosture, name) {
  return createFigure(K, root, {
    name,
    height: size.height,
    build: size.build,
    coat,
    garments: 'continuous',
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture,
  });
}

function hashMatrixWorld(root) {
  root.updateMatrixWorld(true);
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const buf = new ArrayBuffer(8);
  const f64 = new Float64Array(buf);
  const u32 = new Uint32Array(buf);
  const mix = (n) => {
    f64[0] = Object.is(n, -0) ? 0 : n;
    h ^= BigInt(u32[0]);
    h = (h * prime) & 0xffffffffffffffffn;
    h ^= BigInt(u32[1]);
    h = (h * prime) & 0xffffffffffffffffn;
  };
  root.traverse((o) => {
    const e = o.matrixWorld.elements;
    for (let i = 0; i < 16; i++) mix(e[i]);
  });
  return h.toString(16).padStart(16, '0');
}

// ── Instrument Scenario Builders ────────────────────────────────────────────

const SCENARIOS = [
  {
    key: 'piano_fitted',
    build(size, coat, armPosture) {
      const K = createAtelier();
      const root = new THREE.Group();
      const piano = createUprightPiano(K, root, { name: 'Piano' });
      const fig = makeDressedFigure(K, root, size, coat, armPosture, 'Pianist');
      const fit = fitPianoBench(fig, piano);
      const bench = createPianoBench(K, root, { name: 'Bench', ...fit.benchOpts });
      root.updateMatrixWorld(true);
      const score = createMusicScoreTrack([
        { t: 0.0, pitch: 48, velocity: 0.85, duration: 0.45, part: 'piano', hand: 'left' },
        { t: 0.0, pitch: 67, velocity: 0.90, duration: 0.45, part: 'piano', hand: 'right' },
        { t: 0.5, pitch: 52, velocity: 0.80, duration: 0.45, part: 'piano', hand: 'left' },
        { t: 0.5, pitch: 72, velocity: 0.92, duration: 0.45, part: 'piano', hand: 'right' },
        { t: 1.0, pitch: 55, velocity: 0.82, duration: 0.45, part: 'piano', hand: 'left' },
        { t: 1.0, pitch: 76, velocity: 0.88, duration: 0.45, part: 'piano', hand: 'right' },
      ]);
      const evalFrame = (f) => applyPianoPlay(fig, piano, fit.basePose, score, f / FPS);
      const checkContact = () => {
        const res = evalFrame(6); // t = 0.1 s
        const keyR = root.worldToLocal(piano.localToWorld(piano.userData.api.keyPoint(res.instrumentState.rightKey, V())));
        const keyL = root.worldToLocal(piano.localToWorld(piano.userData.api.keyPoint(res.instrumentState.leftKey, V())));
        assert.ok(fig.state.hands[0].grasp.distanceTo(keyR) < 0.015, 'piano right key > 15 mm');
        assert.ok(fig.state.hands[1].grasp.distanceTo(keyL) < 0.015, 'piano left key > 15 mm');
      };
      return { root, fig, bench, evalFrame, checkContact };
    },
  },
  {
    key: 'guitar_seated',
    build(size, coat, armPosture) {
      const K = createAtelier();
      const root = new THREE.Group();
      const guitar = createParlorGuitar(K, root, { name: 'Guitar', held: true });
      const fig = makeDressedFigure(K, root, size, coat, armPosture, 'Guitarist');
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.46 });
      const score = createMusicScoreTrack([
        { t: 0.0, pitch: 52, velocity: 0.85, duration: 0.4, part: 'guitar', hand: 'right' },
        { t: 0.5, pitch: 57, velocity: 0.80, duration: 0.4, part: 'guitar', hand: 'right' },
        { t: 1.0, pitch: 62, velocity: 0.90, duration: 0.4, part: 'guitar', hand: 'right' },
      ]);
      const evalFrame = (f) => applyGuitarPlay(fig, guitar, base, score, f / FPS);
      const checkContact = () => {
        const res = evalFrame(3);
        guitar.updateWorldMatrix(true, true);
        const pickPt = root.worldToLocal(guitar.localToWorld(guitar.userData.api.stringPoint(res.instrumentState.pickString, res.instrumentState.pickU, V())));
        const fretPt = root.worldToLocal(guitar.localToWorld(guitar.userData.api.stringPoint(res.instrumentState.fretString, res.instrumentState.fretU, V())));
        assert.ok(fig.state.hands[0].grasp.distanceTo(pickPt) < 0.012, 'guitar pick > 12 mm');
        assert.ok(fig.state.hands[1].grasp.distanceTo(fretPt) < 0.012, 'guitar fret > 12 mm');
      };
      return { root, fig, evalFrame, checkContact };
    },
  },
  {
    key: 'guitar_standing',
    build(size, coat, armPosture) {
      const K = createAtelier();
      const root = new THREE.Group();
      const guitar = createParlorGuitar(K, root, { name: 'Guitar', held: true });
      const fig = makeDressedFigure(K, root, size, coat, armPosture, 'Guitarist');
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
      const score = createMusicScoreTrack([
        { t: 0.0, pitch: 52, velocity: 0.85, duration: 0.4, part: 'guitar', hand: 'right' },
        { t: 0.5, pitch: 57, velocity: 0.80, duration: 0.4, part: 'guitar', hand: 'right' },
        { t: 1.0, pitch: 62, velocity: 0.90, duration: 0.4, part: 'guitar', hand: 'right' },
      ]);
      const evalFrame = (f) => applyGuitarPlay(fig, guitar, base, score, f / FPS);
      return { root, fig, evalFrame };
    },
  },
  {
    key: 'upright_bass',
    build(size, coat, armPosture) {
      const K = createAtelier();
      const root = new THREE.Group();
      const bass = createUprightBass(K, root, { name: 'Bass', held: true });
      const fig = makeDressedFigure(K, root, size, coat, armPosture, 'Bassist');
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
      const score = createMusicScoreTrack([
        { t: 0.0, pitch: 40, velocity: 0.90, duration: 0.45, part: 'bass', hand: 'right' },
        { t: 0.5, pitch: 45, velocity: 0.85, duration: 0.45, part: 'bass', hand: 'right' },
        { t: 1.0, pitch: 50, velocity: 0.88, duration: 0.45, part: 'bass', hand: 'right' },
      ]);
      const evalFrame = (f) => applyUprightBassPlay(fig, bass, base, score, f / FPS);
      const checkContact = () => {
        const res = evalFrame(3);
        bass.updateWorldMatrix(true, true);
        const ep = root.worldToLocal(bass.userData.anchors.endpin.getWorldPosition(V()));
        assert.ok(Math.abs(ep.y) < 0.001, `bass endpin off floor: ${ep.y}`);
        const pluckPt = root.worldToLocal(bass.localToWorld(bass.userData.api.stringPoint(res.instrumentState.stringIndex, res.instrumentState.pluckU, V())));
        const fretPt = root.worldToLocal(bass.localToWorld(bass.userData.api.stringPoint(res.instrumentState.stringIndex, res.instrumentState.fretU, V())));
        assert.ok(fig.state.hands[0].grasp.distanceTo(pluckPt) < 0.015, 'bass pluck > 15 mm');
        assert.ok(fig.state.hands[1].grasp.distanceTo(fretPt) < 0.015, 'bass fret > 15 mm');
      };
      return { root, fig, evalFrame, checkContact };
    },
  },
  {
    key: 'drums_fitted',
    build(size, coat, armPosture) {
      const K = createAtelier();
      const root = new THREE.Group();
      const kit = createJazzDrumKit(K, root, { name: 'DrumKit' });
      const sticks = {
        right: createDrumstick(K, root, { name: 'StickR', held: true }),
        left: createDrumstick(K, root, { name: 'StickL', held: true }),
      };
      const fig = makeDressedFigure(K, root, size, coat, armPosture, 'Drummer');
      const fit = fitDrumThrone(fig, kit);
      createDrumThrone(K, root, { name: 'Throne', ...fit.throneOpts });
      root.updateMatrixWorld(true);
      const score = createMusicScoreTrack([
        { t: 0.0, pitch: 36, velocity: 0.90, duration: 0.1, part: 'kick', hand: 'foot' },
        { t: 0.0, pitch: 51, velocity: 0.85, duration: 0.1, part: 'ride', hand: 'right' },
        { t: 0.5, pitch: 38, velocity: 0.90, duration: 0.1, part: 'snare', hand: 'left' },
        { t: 1.0, pitch: 42, velocity: 0.85, duration: 0.1, part: 'hihat', hand: 'left' },
        { t: 1.0, pitch: 45, velocity: 0.88, duration: 0.1, part: 'tom', hand: 'right' },
      ]);
      const evalFrame = (f) => applyDrumPlay(fig, kit, sticks, fit.basePose, score, f / FPS);
      const checkContact = () => {
        evalFrame(30); // t = 0.5 s snare impact
        const tipL = root.worldToLocal(sticks.left.userData.anchors.tip.getWorldPosition(V()));
        const snare = root.worldToLocal(kit.userData.anchors.snareStrike.getWorldPosition(V()));
        assert.ok(tipL.distanceTo(snare) < 0.010, 'drum snare tip > 10 mm');
      };
      return { root, fig, evalFrame, checkContact };
    },
  },
  {
    key: 'trumpet',
    build(size, coat, armPosture) {
      const K = createAtelier();
      const root = new THREE.Group();
      const horn = createBrassHorn(K, root, { name: 'Trumpet', kind: 'trumpet', held: true });
      const fig = makeDressedFigure(K, root, size, coat, armPosture, 'Trumpeter');
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
      const score = createMusicScoreTrack([
        { t: 0.0, pitch: 62, velocity: 0.85, duration: 0.6, part: 'horn', hand: 'right' },
        { t: 0.7, pitch: 65, velocity: 0.88, duration: 0.6, part: 'horn', hand: 'right' },
      ]);
      const evalFrame = (f) => applyHornPlay(fig, horn, base, score, f / FPS);
      const checkContact = () => {
        evalFrame(18);
        const mp = root.worldToLocal(horn.userData.anchors.mouthpiece.getWorldPosition(V()));
        fig.head.updateWorldMatrix(true, false);
        const mouth = root.worldToLocal(V(0, -0.058, 0.112).applyMatrix4(fig.head.matrixWorld));
        assert.ok(mp.distanceTo(mouth) < 0.008, 'trumpet mouthpiece > 8 mm');
      };
      return { root, fig, evalFrame, checkContact };
    },
  },
  {
    key: 'alto_sax',
    build(size, coat, armPosture) {
      const K = createAtelier();
      const root = new THREE.Group();
      const horn = createBrassHorn(K, root, { name: 'AltoSax', kind: 'alto_sax', held: true });
      const fig = makeDressedFigure(K, root, size, coat, armPosture, 'Saxophonist');
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
      const score = createMusicScoreTrack([
        { t: 0.0, pitch: 62, velocity: 0.85, duration: 0.6, part: 'horn', hand: 'right' },
        { t: 0.7, pitch: 65, velocity: 0.88, duration: 0.6, part: 'horn', hand: 'right' },
      ]);
      const evalFrame = (f) => applyHornPlay(fig, horn, base, score, f / FPS);
      return { root, fig, evalFrame };
    },
  },
  {
    key: 'violin',
    build(size, coat, armPosture) {
      const K = createAtelier();
      const root = new THREE.Group();
      const inst = createBowedString(K, root, { name: 'Violin', kind: 'violin', held: true });
      const bow = createBow(K, root, { name: 'ViolinBow', kind: 'violin', held: true });
      const fig = makeDressedFigure(K, root, size, coat, armPosture, 'Violinist');
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
      const score = createMusicScoreTrack([
        { t: 0.0, pitch: 58, velocity: 0.85, duration: 0.45, part: 'violin', hand: 'right', string: 'G' },
        { t: 0.5, pitch: 65, velocity: 0.85, duration: 0.45, part: 'violin', hand: 'right', string: 'D' },
        { t: 1.0, pitch: 72, velocity: 0.85, duration: 0.45, part: 'violin', hand: 'right', string: 'A' },
      ]);
      const evalFrame = (f) => applyBowedPlay(fig, inst, bow, base, score, f / FPS);
      const checkContact = () => {
        const res = evalFrame(21);
        inst.updateWorldMatrix(true, true);
        bow.updateWorldMatrix(true, true);
        const hair = root.worldToLocal(bow.localToWorld(bow.userData.api.hairPoint(res.instrumentState.bowU, V())));
        const str = root.worldToLocal(inst.localToWorld(inst.userData.api.stringPoint(res.instrumentState.stringIndex, 0.085, V())));
        assert.ok(hair.distanceTo(str) < 0.004, 'violin hair contact > 4 mm');
        const frog = root.worldToLocal(bow.userData.anchors.frogGrip.getWorldPosition(V()));
        assert.ok(fig.state.hands[0].grasp.distanceTo(frog) < 0.010, 'violin frog > 10 mm');
        const cr = root.worldToLocal(inst.userData.anchors.chinrest.getWorldPosition(V()));
        fig.head.updateWorldMatrix(true, false);
        const jaw = root.worldToLocal(V(0.056, -0.092, 0.032).applyMatrix4(fig.head.matrixWorld));
        assert.ok(cr.distanceTo(jaw) < 0.015, 'violin chinrest > 15 mm');
      };
      return { root, fig, evalFrame, checkContact };
    },
  },
  {
    key: 'cello',
    build(size, coat, armPosture) {
      const K = createAtelier();
      const root = new THREE.Group();
      const inst = createBowedString(K, root, { name: 'Cello', kind: 'cello', held: true });
      const bow = createBow(K, root, { name: 'CelloBow', kind: 'cello', held: true });
      const fig = makeDressedFigure(K, root, size, coat, armPosture, 'Cellist');
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.46 });
      const score = createMusicScoreTrack([
        { t: 0.0, pitch: 38, velocity: 0.85, duration: 0.45, part: 'cello', hand: 'right', string: 'C' },
        { t: 0.5, pitch: 45, velocity: 0.85, duration: 0.45, part: 'cello', hand: 'right', string: 'G' },
        { t: 1.0, pitch: 52, velocity: 0.85, duration: 0.45, part: 'cello', hand: 'right', string: 'D' },
      ]);
      const evalFrame = (f) => applyBowedPlay(fig, inst, bow, base, score, f / FPS);
      const checkContact = () => {
        const res = evalFrame(21);
        inst.updateWorldMatrix(true, true);
        bow.updateWorldMatrix(true, true);
        const ep = root.worldToLocal(inst.userData.anchors.endpin.getWorldPosition(V()));
        assert.ok(Math.abs(ep.y) < 0.001, `cello endpin off floor: ${ep.y}`);
        const hair = root.worldToLocal(bow.localToWorld(bow.userData.api.hairPoint(res.instrumentState.bowU, V())));
        const str = root.worldToLocal(inst.localToWorld(inst.userData.api.stringPoint(res.instrumentState.stringIndex, 0.09, V())));
        assert.ok(hair.distanceTo(str) < 0.004, 'cello hair contact > 4 mm');
        const frog = root.worldToLocal(bow.userData.anchors.frogGrip.getWorldPosition(V()));
        assert.ok(fig.state.hands[0].grasp.distanceTo(frog) < 0.010, 'cello frog > 10 mm');
      };
      return { root, fig, evalFrame, checkContact };
    },
  },
];

// ── Suite Execution ─────────────────────────────────────────────────────────

console.log('\n=== NEngine Musicians Dressed Body-Clearance & Bench Fit Gate ===\n');

const failures = [];
let totalCases = 0;

// 1. Full Matrix: 9 instrument configs × 3 sizes × 3 coats × 2 arm postures = 162 cases
for (const sc of SCENARIOS) {
  let scPass = 0;
  let scFail = 0;
  for (const size of SIZES) {
    for (const coat of COATS) {
      for (const armPosture of ARM_POSTURES) {
        totalCases++;
        const label = `${sc.key} [${size.key}m ${coat} ${armPosture}]`;
        const { root, fig, evalFrame, checkContact } = sc.build(size, coat, armPosture);

        const body = auditBodies({
          root,
          figures: fig,
          evalFrame,
          frames: BODY_FRAMES,
          stage: 'exact',
          things: true,
          fps: FPS,
        });
        const env = auditMotionEnvelope(fig, evalFrame, 0, END_FRAME, { fps: FPS });
        const arm = auditArmPosture(fig, evalFrame, 0, END_FRAME, { fps: FPS });
        const flip = auditHandFlips(fig, evalFrame, 0, END_FRAME, { fps: FPS });
        const flipV = flip.violations.filter((v) => v.code !== 'NOTHING_CHECKED');

        let contactErr = null;
        if (checkContact) {
          try {
            checkContact();
          } catch (err) {
            contactErr = err.message;
          }
        }

        if (body.violations.length || !env.ok || !arm.ok || flipV.length || contactErr) {
          scFail++;
          const parts = [];
          if (body.violations.length) {
            const worst = body.violations.slice().sort((a, b) => b.measured - a.measured)[0];
            parts.push(`body(${body.violations.length}, max ${Math.round(worst.measured * 1000)}mm ${worst.partA}~${worst.with || worst.partB})`);
          }
          if (!env.ok) parts.push(`env(${env.violations.map((v) => v.code).slice(0, 3).join(',')})`);
          if (!arm.ok) parts.push(`arm(${arm.violations.map((v) => `${v.code}:${v.side}`).slice(0, 3).join(',')})`);
          if (flipV.length) parts.push(`flip(${flipV.length})`);
          if (contactErr) parts.push(`contact(${contactErr})`);
          failures.push(`${label}: ${parts.join(' | ')}`);
        } else {
          scPass++;
        }
      }
    }
  }
  console.log(`  [${scFail === 0 ? 'PASS' : 'FAIL'}] ${sc.key.padEnd(16)} : ${scPass}/${scPass + scFail} dressed body/env/arm/flip/contact cases clean`);
}

// 2. Fixed-bench piano backward compatibility (default pairChairToDesk across 3 sizes × 3 coats)
{
  let fbPass = 0;
  let fbFail = 0;
  for (const size of SIZES) {
    for (const coat of COATS) {
      const K = createAtelier();
      const root = new THREE.Group();
      const piano = createUprightPiano(K, root, { name: 'Piano' });
      const bench = createPianoBench(K, root, { name: 'Bench', z: 0.6, yaw: PI });
      pairChairToDesk(bench, piano);
      const fig = makeDressedFigure(K, root, size, coat, 'relaxed', 'Pianist');
      root.updateMatrixWorld(true);
      const sp = seatSpecOf(fig, bench);
      const base = fig.restPose({ x: sp.x, y: sp.floorY, z: sp.z, yaw: sp.yaw }, { posture: 'seated', seatHeight: 0.48 });
      const score = createMusicScoreTrack([
        { t: 0.0, pitch: 48, velocity: 0.85, duration: 0.45, part: 'piano', hand: 'left' },
        { t: 0.0, pitch: 72, velocity: 0.90, duration: 0.45, part: 'piano', hand: 'right' },
        { t: 0.5, pitch: 55, velocity: 0.82, duration: 0.45, part: 'piano', hand: 'left' },
        { t: 0.5, pitch: 76, velocity: 0.88, duration: 0.45, part: 'piano', hand: 'right' },
      ]);
      const evalFrame = (f) => applyPianoPlay(fig, piano, base, score, f / FPS);
      const body = auditBodies({ root, figures: fig, evalFrame, frames: BODY_FRAMES, stage: 'exact', things: true, fps: FPS });
      if (body.violations.length) {
        fbFail++;
        const w = body.violations[0];
        failures.push(`piano_fixed_bench [${size.key}m ${coat}]: body(${body.violations.length}, ${Math.round(w.measured * 1000)}mm ${w.partA}~${w.with || w.partB})`);
      } else {
        fbPass++;
      }
    }
  }
  console.log(`  [${fbFail === 0 ? 'PASS' : 'FAIL'}] piano_fixed_bench: ${fbPass}/${fbPass + fbFail} legacy pairChairToDesk cases clean`);
}

// 3. 3-Order Bit-Exact Seek Parity across dressed articulated musicians (Forward / Reverse / Shuffled)
{
  const seekFrames = [0, 12, 24, 36, 48, 60];
  const revFrames = [...seekFrames].reverse();
  const shufFrames = [36, 0, 60, 12, 48, 24];
  let parityFail = 0;

  for (const sc of SCENARIOS) {
    const { root, evalFrame } = sc.build(SIZES[1], 'overcoat', 'relaxed');
    const runOrder = (order) => {
      const map = new Map();
      for (const f of order) {
        evalFrame(f);
        map.set(f, hashMatrixWorld(root));
      }
      return map;
    };
    const fwd = runOrder(seekFrames);
    const rev = runOrder(revFrames);
    const shuf = runOrder(shufFrames);
    for (const f of seekFrames) {
      if (fwd.get(f) !== rev.get(f) || fwd.get(f) !== shuf.get(f)) {
        parityFail++;
        failures.push(`seek_parity ${sc.key} f=${f}: fwd=${fwd.get(f)} rev=${rev.get(f)} shuf=${shuf.get(f)}`);
        break;
      }
    }
  }
  console.log(`  [${parityFail === 0 ? 'PASS' : 'FAIL'}] seek_parity_3ord : ${SCENARIOS.length - parityFail}/${SCENARIOS.length} bit-exact across Forward / Reverse / Shuffled`);
}

// 4. Negative Control via `proveAudit()` — verify a planted instrument-in-body penetration IS caught!
{
  const K = createAtelier();
  const root = new THREE.Group();
  const guitar = createParlorGuitar(K, root, { name: 'Guitar', held: true });
  const fig = makeDressedFigure(K, root, SIZES[1], 'jacket', 'relaxed', 'Guitarist');
  const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.46 });
  const score = createMusicScoreTrack([{ t: 0, pitch: 55, velocity: 0.85, duration: 0.5, part: 'guitar', hand: 'right' }]);

  const proof = proveAudit(
    () =>
      auditBodies({
        root,
        figures: fig,
        evalFrame: (f) => applyGuitarPlay(fig, guitar, base, score, f / FPS),
        frames: [0, 30],
        stage: 'exact',
        things: true,
        fps: FPS,
      }),
    [
      {
        name: 'guitar-into-chest 120mm penetration',
        code: 'BODY_THROUGH_THING',
        run: () =>
          auditBodies({
            root,
            figures: fig,
            evalFrame: (f) => {
              applyGuitarPlay(fig, guitar, base, score, f / FPS);
              // Plant severe 120 mm guitar-into-chest penetration
              guitar.position.z -= 0.12;
              guitar.updateMatrixWorld(true);
            },
            frames: [0, 30],
            stage: 'exact',
            things: true,
            fps: FPS,
          }),
      },
    ],
    { name: 'musicians-body-gate' },
  );
  assert.ok(proof.ok, `proveAudit negative control failed: ${JSON.stringify(proof.violations)}`);
  assert.ok(proof.planted[0]?.found, 'planted guitar-in-trunk fault was not detected');
  console.log('  [PASS] proveAudit       : planted 120 mm guitar-in-trunk penetration reliably caught by auditBodies');
}

console.log(`\nTotal matrix cases checked: ${totalCases}`);
if (failures.length) {
  console.error(`\nFAILED (${failures.length}):`);
  for (const line of failures.slice(0, 40)) console.error(`  - ${line}`);
  if (failures.length > 40) console.error(`  ... and ${failures.length - 40} more`);
  process.exit(1);
}
console.log('ALL DRESSED MUSICIAN BODY-CLEARANCE GATES PASSED (0 violations).\n');
