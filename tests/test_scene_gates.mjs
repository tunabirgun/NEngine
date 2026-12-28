/**
 * NEngine Scene Gates Test Suite (`auditScene`, `SCENE_GATES`, `gates/scene.mjs`)
 *
 * Covers:
 *   1. Upfront faults that previously passed silently or went unnamed (zero capture count, stage off,
 *      1 away, all away, arm fault across loop join, throwing gate, missing/zero counts, incomplete
 *      frames, empty scene, baked figure, `expect`, `exceptions`, `NaN` pose).
 *   2. Dressing counts (shared single dressed walk for cloth `watch` gates, 0 dressings for bone
 *      gates inside `restClothes()`, and current 3-walk count for built-in cloth gates until they gain `watch()`).
 *   3. Field-by-field parity between `auditScene()` and direct audit calls on two showcase demos.
 *   4. CLI & capture-gate integration (`src/validation/gates/scene.mjs` + `runCaptureGates`).
 *   5. Planted-fault proof scene (`tests/scenes/gate_scene.js`): 26/26 clean, 3-fault combined scene,
 *      all 27 planted faults caught by their named gate and code, and remove-one-gate-at-a-time check
 *      for every gate in `SCENE_GATES`.
 *   6. All 14 showcase scenes (whole timeline for animated demos, frame 0 for static sheets; `bodies`
 *      left out of demos with an explicit note while demo pose overlaps remain open).
 *
 * Supports `--part i/n` (1-indexed) to split work across processes (e.g. `--part 1/17`).
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import * as T from '../src/core/three.js';
import { composeLighting, createAtelier, createDirector, createTheme, daylightMood, evalDaylight } from '../src/core/index.js';
import { createFigure } from '../src/characters/index.js';
import { auditArmPosture } from '../src/characters/arm_posture.js';
import { restClothes } from '../src/characters/clothing.js';
import { createTumbler, createHandCrankAutomaton } from '../src/library/index.js';
import { buildStreet, STREETS } from '../showcase/paving_sheet.js';
import { runCaptureGates } from '../src/capture/capture_sharded.mjs';
import { auditAppearances } from '../src/validation/appearance_audit.js';
import { auditCollisions } from '../src/validation/collision_gates.js';
import { auditHandFlips } from '../src/validation/motion_continuity.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';
import { auditGullies } from '../src/validation/paving_audit.js';
import { auditAnchorContract, auditPhysicalPlausibility } from '../src/validation/physical_plausibility.js';
import { auditManifolds, auditSeekParity, auditTransforms } from '../src/validation/physics_audit.js';
import { SCENE_GATES, auditScene } from '../src/validation/scene_gates.js';
import { auditSightCrossings } from '../src/validation/sight_crossing_audit.js';
import { auditSceneSpatial, tagSurface, tagWalkCorridor } from '../src/validation/spatial_audit.js';
import { formatSceneGateReport, isSameEntryPoint, runSceneGate } from '../src/validation/gates/scene.mjs';
import { partitionExceptionsByWorld, sanitizeWorkerExecArgv } from '../src/validation/gates/load_scene.mjs';
import { GATE_FAULTS, createGateScene } from './scenes/gate_scene.js';

// Read by scripts/run_tests.mjs: each part runs as a job of its own.
export const PART_PLAN = {
  "total": 17,
  "partSeconds": [44, 19, 84, 7, 3, 9, 11, 9, 10, 11, 11, 34, 1, 3, 5, 8, 5]
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');

let checks = 0;
function check(cond, msg) {
  checks++;
  assert.ok(cond, msg);
}

const OPEN_ITEMS = [
  'NaN hand pose: auditHandFlips, auditArmPosture, and auditCollisions miss a NaN hand pose (caught by motion/bodies/appearances/transforms)',
  'Single cloth walk: built-in cloth gates (bodies, appearances, crossings) do 3 separate dressed walks until watch(input) is added to them',
];

function gateInputOf(built, { frames = null, loop = built.loop, width = 1280, height = 720 } = {}) {
  const frameList = frames ?? Array.from({ length: built.totalFrames }, (_, i) => i);
  return {
    root: built.root,
    figures: built.figures,
    camera: built.director.camera,
    width,
    height,
    evalFrame: (f) => built.director.evaluate(f),
    frames: frameList,
    fps: built.fps,
    loop,
    director: built.director,
    talk: built.talk ?? null,
    life: built.life ?? null,
  };
}

function gateByName(report, name) {
  const g = report.gates.find((x) => x.name === name);
  assert.ok(g, `expected gate "${name}" in report.gates`);
  return g;
}

function matchesCode(actual, expected) {
  return expected instanceof RegExp ? expected.test(actual) : actual === expected;
}

function makeProbeGate(name, overrides = {}) {
  return {
    name,
    needs: ['root'],
    reads: 'first frame',
    mayBeZero: [],
    applies: () => true,
    run: () => ({ ok: true, violations: [], checked: { items: 1 } }),
    ...overrides,
  };
}

// ── Part 1: Core Faults, Contract, Dressing Counts, CLI ──────────────────────

async function runCoreFaultsAndContract() {
  console.log('\n── Part: core faults, contract, dressing counts, and CLI ──');

  check(Object.isFrozen(SCENE_GATES), 'SCENE_GATES must be frozen');
  check(SCENE_GATES.length === 26, `expected 26 built-in SCENE_GATES (got ${SCENE_GATES.length})`);

  // 1. Capture gate with zero count fails unless listed in mayBeZero.
  {
    const zeroFail = {
      name: 'zero_fail',
      run: async () => ({ ok: true, violations: [], checked: { frames: 24, hands: 0 } }),
    };
    const zeroOk = {
      name: 'zero_ok',
      run: async () => ({ ok: true, violations: [], checked: { frames: 24, rays: 0 }, mayBeZero: ['rays'] }),
    };
    await assert.rejects(
      () => runCaptureGates([zeroFail], { scene: 's.js', start: 0, end: 24, fps: 60, width: 1280, height: 720 }),
      (err) => err?.code === 'CAPTURE_REFUSED',
      'runCaptureGates must reject a zero count not in mayBeZero',
    );
    checks++;
    const resOk = await runCaptureGates([zeroOk], { scene: 's.js', start: 0, end: 24, fps: 60, width: 1280, height: 720 });
    check(Array.isArray(resOk) && resOk.length === 1 && resOk[0].ok, 'runCaptureGates must allow a zero count explicitly listed in mayBeZero');
  }

  // 2. Stage switched off -> throws.
  {
    const s = createGateScene({ fault: 'stage_off' });
    assert.throws(
      () => auditScene(gateInputOf(s, { frames: [0] }), { gates: [SCENE_GATES.find((g) => g.name === 'spatial')] }),
      /switched off/i,
      'auditScene must throw when the stage is switched off',
    );
    checks++;
  }

  // 3. One person away -> listed in `away`, excluded from gates (`crossings` -> `not needed`).
  {
    const s = createGateScene({ fault: 'one_away' });
    const subset = SCENE_GATES.filter((g) => ['motion', 'crossings', 'spatial'].includes(g.name));
    const r = auditScene(gateInputOf(s, { frames: [0, 1, 2, 3, 4, 5, 6, 7], loop: false }), { gates: subset });
    check(r.away.length === 1 && r.away[0] === 'Ben', `expected away=['Ben'] (got ${JSON.stringify(r.away)})`);
    const cr = gateByName(r, 'crossings');
    check(cr.state === 'not needed', `crossings must be not needed with 1 active person (got ${cr.state})`);
    check(/two active figures/i.test(cr.why), `crossings why must explain missing second figure (got "${cr.why}")`);
    const mo = gateByName(r, 'motion');
    check(mo.checked?.figures === 1, `motion must see only 1 active figure (got ${JSON.stringify(mo.checked)})`);
  }

  // 4. Both people away -> report fails with ALL_FIGURES_AWAY.
  {
    const s = createGateScene({ fault: 'both_off' });
    const subset = SCENE_GATES.filter((g) => ['motion', 'spatial'].includes(g.name));
    const r = auditScene(gateInputOf(s, { frames: [0, 1, 2, 3] }), { gates: subset });
    check(!r.ok, 'auditScene must fail when all figures are away');
    check(r.away.includes('Ada') && r.away.includes('Ben'), `both figures must be listed in away (got ${JSON.stringify(r.away)})`);
    check(r.violations.some((v) => v.code === 'ALL_FIGURES_AWAY'), 'must report ALL_FIGURES_AWAY');
  }

  // 5. Arm fault split 10+10 across loop join -> caught with loop: true, missed with loop: false.
  {
    const s = createGateScene({ fault: 'arms' });
    const armsOnly = [SCENE_GATES.find((g) => g.name === 'arms')];
    const rLoop = auditScene(gateInputOf(s, { loop: true }), { gates: armsOnly });
    const rNoLoop = auditScene(gateInputOf(s, { loop: false }), { gates: armsOnly });
    check(!rLoop.ok && rLoop.violations.some((v) => v.gate === 'arms' && v.code === 'ELBOW_LEVEL'), 'arms must catch 10+10 loop-join ELBOW_LEVEL with loop: true');
    check(rNoLoop.ok, 'same 10+10 fault is missed without loop wrapping (proving loop extension does the work)');
    // Verify folded frames lie inside [0, totalFrames) and no duplicate finding is emitted.
    const elbowFinds = rLoop.violations.filter((v) => v.code === 'ELBOW_LEVEL');
    check(elbowFinds.length === 1, `loop-join ELBOW_LEVEL should be deduplicated to 1 finding (got ${elbowFinds.length})`);
    check(elbowFinds[0].frame >= 0 && elbowFinds[0].frame < s.totalFrames, `folded frame must be in loop range (got ${elbowFinds[0].frame})`);
  }

  // 6. Blindness conditions: throwing run, throwing watch, no counts, zero count, incomplete frames.
  {
    const s = createGateScene();
    const baseInput = gateInputOf(s, { frames: [0, 1, 2] });

    const rThrowRun = auditScene(baseInput, {
      gates: [makeProbeGate('boom_run', { run: () => { throw new Error('boom in run'); } })],
    });
    check(!rThrowRun.ok && gateByName(rThrowRun, 'boom_run').state === 'blind', 'throwing run must be blind and fail');
    check(rThrowRun.violations.some((v) => v.code === 'GATE_BLIND' && v.gate === 'boom_run'), 'throwing run must emit GATE_BLIND');

    const rThrowWatch = auditScene(baseInput, {
      gates: [
        makeProbeGate('boom_watch', {
          reads: 'bones',
          run: undefined,
          watch: () => ({ frame: () => { throw new Error('boom in frame'); }, report: () => ({ ok: true, checked: { n: 1 } }) }),
        }),
      ],
    });
    check(!rThrowWatch.ok && gateByName(rThrowWatch, 'boom_watch').state === 'blind', 'throwing watch must be blind and fail');

    const rNoCounts = auditScene(baseInput, {
      gates: [makeProbeGate('no_counts', { run: () => ({ ok: true, violations: [] }) })],
    });
    check(!rNoCounts.ok && gateByName(rNoCounts, 'no_counts').state === 'blind', 'gate with no counts must be blind');

    const rZero = auditScene(baseInput, {
      gates: [makeProbeGate('zero_count', { run: () => ({ ok: true, violations: [], checked: { frames: 3, hands: 0 } }) })],
    });
    check(!rZero.ok && gateByName(rZero, 'zero_count').state === 'blind', 'zero count not in mayBeZero must be blind');

    const rZeroAllowed = auditScene(baseInput, {
      gates: [
        makeProbeGate('zero_allowed', {
          mayBeZero: ['changes'],
          run: () => ({ ok: true, violations: [], checked: { frames: 3, changes: 0 } }),
        }),
      ],
    });
    check(rZeroAllowed.ok && gateByName(rZeroAllowed, 'zero_allowed').state === 'clean', 'zero count in mayBeZero must be clean');

    const rIncomplete = auditScene(baseInput, {
      gates: [makeProbeGate('short_run', { run: () => ({ ok: true, violations: [], framesAsked: 3, framesDone: 2, checked: { frames: 2 } }) })],
    });
    check(!rIncomplete.ok && gateByName(rIncomplete, 'short_run').state === 'blind', 'framesDone < framesAsked must be blind');
  }

  // 7. Empty scene (nothing applies) -> NOTHING_CHECKED, ok: false.
  {
    const s = createGateScene({ fault: 'empty' });
    const r = auditScene(gateInputOf(s, { frames: [0], loop: false }));
    check(!r.ok, 'empty scene where no gate runs must fail');
    check(r.violations.some((v) => v.code === 'NOTHING_CHECKED'), `empty scene must report NOTHING_CHECKED (got ${JSON.stringify(r.violations.map((v) => v.code))})`);
  }

  // 8. Baked figure -> bodies is blind with "build the scene with bake: false".
  {
    const s = createGateScene({ fault: 'baked' });
    const bodiesOnly = [SCENE_GATES.find((g) => g.name === 'bodies')];
    const r = auditScene(gateInputOf(s, { frames: [0] }), { gates: bodiesOnly });
    const bg = gateByName(r, 'bodies');
    check(!r.ok && bg.state === 'blind', `baked figure must make bodies blind (got ${bg.state})`);
    check(/build the scene with bake: false/i.test(bg.why), `baked blind why must say "build the scene with bake: false" (got "${bg.why}")`);
  }

  // 9. `expect`: missing gate fails with GATE_EXPECTED; unknown gate throws RangeError.
  {
    const s = createGateScene();
    const rMissing = auditScene(gateInputOf(s, { frames: [0], loop: false }), {
      gates: SCENE_GATES.filter((g) => ['spatial', 'motion'].includes(g.name)),
      expect: ['motion'],
    });
    check(!rMissing.ok && rMissing.violations.some((v) => v.code === 'GATE_EXPECTED' && v.gate === 'motion'), 'expect must fail with GATE_EXPECTED when gate is not needed');

    assert.throws(
      () => auditScene(gateInputOf(s, { frames: [0] }), { expect: ['not_a_real_gate'] }),
      RangeError,
      'unknown gate in expect must throw RangeError',
    );
    checks++;
  }

  // 10. `exceptions`: accepted within `most`, rejected beyond `most`, unused fails EXCEPTION_NOT_NEEDED, bad spec throws.
  {
    const s = createGateScene();
    const baseInput = gateInputOf(s, { frames: [0] });
    const faultGate = makeProbeGate('demo_fault', {
      run: () => ({
        ok: false,
        checked: { items: 1 },
        violations: [{ code: 'TOO_HIGH', id: 'Lamp', measured: 12.5, required: 10, message: 'Lamp is 12.5' }],
      }),
    });

    const rAcc = auditScene(baseInput, {
      gates: [faultGate],
      exceptions: [{ gate: 'demo_fault', code: 'TOO_HIGH', id: 'Lamp', most: 13, why: 'deliberately tall prop' }],
    });
    check(rAcc.ok && rAcc.accepted.length === 1 && rAcc.accepted[0].measured === 12.5, 'exception within most must accept and record measured');
    check(gateByName(rAcc, 'demo_fault').state === 'clean', 'accepted-only gate must report clean');

    const rExceed = auditScene(baseInput, {
      gates: [faultGate],
      exceptions: [{ gate: 'demo_fault', code: 'TOO_HIGH', id: 'Lamp', most: 12, why: 'too tight' }],
    });
    check(!rExceed.ok && rExceed.violations.some((v) => v.code === 'TOO_HIGH'), 'finding beyond most must remain a violation');
    check(rExceed.violations.some((v) => v.code === 'EXCEPTION_NOT_NEEDED'), 'unmatched exception must report EXCEPTION_NOT_NEEDED');

    assert.throws(
      () => auditScene(baseInput, { gates: [faultGate], exceptions: [{ gate: 'demo_fault', code: 'TOO_HIGH', id: 'Lamp*', most: 15, why: 'wild' }] }),
      RangeError,
      'wildcard exception id must throw RangeError',
    );
    assert.throws(
      () => auditScene(baseInput, { gates: [faultGate], exceptions: [{ gate: 'demo_fault', code: 'TOO_HIGH', id: 'Lamp', most: 15, why: '' }] }),
      RangeError,
      'exception without why must throw RangeError',
    );
    checks += 2;
  }

  // 11. NaN hand pose: never ok; verify which gates catch it and print the deferred list.
  {
    const s = createGateScene({ fault: 'nan_pose' });
    const subset = SCENE_GATES.filter((g) => ['motion', 'hands', 'arms', 'appearances', 'collisions'].includes(g.name));
    const r = auditScene(gateInputOf(s, { frames: Array.from({ length: 40 }, (_, i) => 50 + i), loop: false }), { gates: subset });
    check(!r.ok, 'NaN hand pose must never pass auditScene');
    const caughtBy = r.gates.filter((g) => g.state === 'found' || g.state === 'blind').map((g) => g.name);
    const missedBy = r.gates.filter((g) => g.state === 'clean').map((g) => g.name);
    check(caughtBy.includes('motion') && caughtBy.includes('appearances'), `NaN pose must be caught by motion and appearances (caught by: ${caughtBy.join(', ')})`);
    console.log(`  nan_pose: caught by [${caughtBy.join(', ')}]; clean (open): [${missedBy.join(', ')}]`);
  }

  // 12. Dressing counts (counted via real garment position.version increments, never wall-clock timed):
  //     - Bone gates inside restClothes(): 0 dressings per frame (only bookend drapes on frame-0 + rest exits)
  //     - Two custom cloth watch gates: identical dressing count to one (1 shared dressed walk = 1 drape/frame/person)
  //     - Built-in cloth gates (bodies, appearances, crossings): 3 dressed walks until they gain watch(ctx)
  {
    const s = createGateScene();
    const frames = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const nFrames = frames.length;
    const nFigs = Object.keys(s.figures).length;

    // Pick one primary `.garment` mesh per figure; each `drape()` increments its position buffer version by 1.
    const garmentAttrs = Object.values(s.figures).map((fig) => {
      let attr = null;
      fig.root.traverse((o) => {
        if (!attr && o.isMesh && o.userData?.nxGarment && o.geometry?.attributes?.position) {
          attr = o.geometry.attributes.position;
        }
      });
      assert.ok(attr, `expected continuous garment mesh on ${fig.name}`);
      return attr;
    });
    const readDrapes = () => garmentAttrs.reduce((sum, a) => sum + a.version, 0);

    // 12a. All 5 bone gates over the whole 240-frame loop: only bookend drapes (0 inside the 240f loop;
    //      unchanged poses skip redundant geometry updates so boneDrapes is in (0, 3 * nFigs]).
    const beforeBones = readDrapes();
    const boneGates = SCENE_GATES.filter((g) => g.reads === 'bones');
    const rBones = auditScene(gateInputOf(s), { gates: boneGates });
    const boneDrapes = readDrapes() - beforeBones;
    check(rBones.ok && rBones.gates.every((g) => g.state === 'clean'), 'all 5 bone gates must pass clean on full loop');
    check(
      boneDrapes > 0 && boneDrapes <= 3 * nFigs && boneDrapes < nFrames * nFigs,
      `bone gates over 240f must only drape on bookends (1..${3 * nFigs}), got ${boneDrapes}`,
    );

    // 12b. One vs two custom cloth watch gates share ONE dressed walk (adding a second watcher adds 0 drapes).
    const makeWatcher = (name) => ({
      name,
      needs: ['root', 'figures', 'frames'],
      reads: 'cloth',
      mayBeZero: [],
      applies: () => true,
      watch() {
        let seen = 0;
        return {
          frame() { seen++; },
          report: () => ({ ok: true, violations: [], checked: { frames: seen } }),
        };
      },
    });
    const beforeOne = readDrapes();
    const rWatchOne = auditScene(gateInputOf(s, { frames, loop: false }), {
      gates: [makeWatcher('cloth_watch_a')],
    });
    const oneWatchDrapes = readDrapes() - beforeOne;

    const beforeTwo = readDrapes();
    const rWatchTwo = auditScene(gateInputOf(s, { frames, loop: false }), {
      gates: [makeWatcher('cloth_watch_a'), makeWatcher('cloth_watch_b')],
    });
    const twoWatchDrapes = readDrapes() - beforeTwo;

    check(rWatchOne.ok && rWatchTwo.ok, 'custom cloth watch gates must pass');
    const bookends = 2 * nFigs; // initial frame-0 pose + exit of first-look restClothes
    const expectedShared = bookends + nFrames * nFigs;
    check(
      oneWatchDrapes === expectedShared && twoWatchDrapes === expectedShared,
      `1 and 2 cloth watch gates must both take exactly 1 dressed walk (${expectedShared} drapes), got 1=${oneWatchDrapes}, 2=${twoWatchDrapes}`,
    );

    // 12c. Built-in cloth gates (bodies, appearances, crossings) currently do 3 dressed walks until watch(ctx) is added.
    const beforeCloth = readDrapes();
    const clothBuiltIn = SCENE_GATES.filter((g) => ['bodies', 'appearances', 'crossings'].includes(g.name));
    const rCloth = auditScene(gateInputOf(s, { frames, loop: false }), { gates: clothBuiltIn });
    const builtInDrapes = readDrapes() - beforeCloth;
    check(rCloth.ok, 'built-in cloth gates must pass clean on gate_scene');
    const expectedCurrent = bookends + 3 * nFrames * nFigs;
    check(
      builtInDrapes === expectedCurrent,
      `built-in cloth gates take 3 walks until watch() is added (${expectedCurrent} drapes), got ${builtInDrapes}`,
    );
    console.log(
      `  dressings (${nFrames}f x ${nFigs} people): 5 bone gates over 240f=${boneDrapes} (0 in loops), ` +
        `1 cloth watcher=${oneWatchDrapes}, 2 cloth watchers=${twoWatchDrapes} (1 shared walk), ` +
        `3 built-in cloth=${builtInDrapes} (3 walks; pending watch() on built-ins)`,
    );
  }

  // 13. CLI & runCaptureGates integration on clean gate_scene.js.
  {
    const scenePath = resolve(REPO_ROOT, 'tests', 'scenes', 'gate_scene.js');
    const cliPath = resolve(REPO_ROOT, 'src', 'validation', 'gates', 'scene.mjs');

    const rGate = await runSceneGate({ scene: scenePath, start: 0, end: 240, fps: 60, width: 1280, height: 720 });
    check(rGate.ok, `runSceneGate(gate_scene.js) must be ok (violations: ${JSON.stringify(rGate.violations.map((v) => v.gate + '/' + v.code))})`);
    check(rGate.gates.length === 26 && rGate.gates.every((g) => g.state === 'clean'), 'all 26 gates must be clean via runSceneGate');

    const cap = await runCaptureGates([{ name: 'scene', run: runSceneGate }], {
      scene: scenePath,
      start: 0,
      end: 240,
      fps: 60,
      width: 1280,
      height: 720,
    });
    check(Array.isArray(cap) && cap.length === 1 && cap[0].ok, 'runCaptureGates([scene]) must pass on clean gate_scene.js');

    const proc = spawnSync(process.execPath, [cliPath, scenePath, '--start', '0', '--end', '1', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    check(proc.status === 0, `scene.mjs CLI --json on 1 frame must exit 0 (got ${proc.status}: ${proc.stderr})`);
    const parsed = JSON.parse(proc.stdout);
    check(parsed.ok === true && Array.isArray(parsed.gates) && parsed.gates.length === 26, 'CLI --json must output valid 26-gate report');
  }

  // 14. Bodies gate on 1-frame and multi-frame runs (gapsSkipped & betweenFrames contract).
  {
    const s = createGateScene();
    const bodiesOnly = [SCENE_GATES.find((g) => g.name === 'bodies')];
    const r1 = auditScene(gateInputOf(s, { frames: [0], loop: false }), { gates: bodiesOnly });
    check(r1.ok && gateByName(r1, 'bodies').state === 'clean', `1-frame bodies must be clean (got ${gateByName(r1, 'bodies').state}: ${gateByName(r1, 'bodies').why})`);
    const r3 = auditScene(gateInputOf(s, { frames: [0, 1, 2], loop: false }), { gates: bodiesOnly });
    check(r3.ok && gateByName(r3, 'bodies').state === 'clean', `multi-frame bodies must be clean (got ${gateByName(r3, 'bodies').state}: ${gateByName(r3, 'bodies').why})`);
    const rFakeMultiZero = auditScene(gateInputOf(s, { frames: [0, 1, 2], loop: false }), {
      gates: [
        makeProbeGate('fake_bodies', {
          mayBeZero: ['things', 'skipped', 'gapsSkipped'],
          mayBeZeroOf: (ctx) => (ctx.frames.length < 2 ? ['betweenFrames'] : []),
          run: () => ({ ok: true, violations: [], checked: { frames: 3, betweenFrames: 0, gapsSkipped: 0 } }),
        }),
      ],
    });
    check(!rFakeMultiZero.ok && gateByName(rFakeMultiZero, 'fake_bodies').state === 'blind', 'betweenFrames: 0 on multi-frame must still be blind');
    // 14b. Non-contiguous stills spaced > 0.1 s skip between-frame sweeps cleanly (uses body_gate's FRAME_GAPS rule).
    const rBodiesDisjoint = auditScene(gateInputOf(s, { frames: [0, 60, 120], loop: false }), { gates: bodiesOnly });
    check(
      rBodiesDisjoint.ok && gateByName(rBodiesDisjoint, 'bodies').state === 'clean',
      `non-contiguous stills (>0.1 s apart) must run bodies cleanly (got ${gateByName(rBodiesDisjoint, 'bodies').state}: ${gateByName(rBodiesDisjoint, 'bodies').why})`,
    );
  }

  // 15. Silent-pass holes: empty frames, inverted range, explicit empty or partial figures, empty group, all-hidden meshes
  //     (including invisible by material), restClothes guard, zero-count + excepted finding, NaN/null-required/lighting exceptions,
  //     non-numeric counts, typos.
  {
    const s = createGateScene();
    const baseInput = gateInputOf(s, { frames: [0, 1, 2], loop: false });

    assert.throws(() => auditScene({ ...baseInput, frames: [] }), RangeError, 'frames: [] must throw RangeError');
    assert.throws(() => auditScene({ ...baseInput, frames: undefined, start: 10, end: 5 }), RangeError, 'start > end must throw RangeError');
    assert.throws(() => auditScene({ ...baseInput, figures: [] }), RangeError, 'explicit figures: [] when root has figures must throw RangeError');
    assert.throws(
      () => auditScene({ ...baseInput, figures: { Ben: s.figures.Ben } }),
      (err) => err instanceof RangeError && /\bAda\b/.test(err.message),
      'partial figures subset must throw RangeError naming the missing figure(s)',
    );
    assert.throws(() => auditScene({ ...baseInput, cam: s.director.camera }), RangeError, 'misspelled input key must throw RangeError');
    assert.throws(() => auditScene(baseInput, { expects: ['spatial'] }), RangeError, 'misspelled option key must throw RangeError');
    checks += 6;

    // Empty group (0 meshes, 0 tags) -> NOTHING_CHECKED (transforms must not silently pass).
    const emptyRoot = new T.Group();
    emptyRoot.add(new T.Group());
    const rEmptyGroup = auditScene({ root: emptyRoot, frames: [0], fps: 60 });
    check(!rEmptyGroup.ok && rEmptyGroup.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'empty group must fail NOTHING_CHECKED');
    check(gateByName(rEmptyGroup, 'transforms').state === 'not needed', 'transforms must be not needed when there are 0 meshes');

    // Root visible, every child mesh hidden (either .visible=false or invisible material) -> ALL_MESHES_HIDDEN.
    const hiddenRoot = new T.Group();
    const hiddenBox = new T.Mesh(new T.BoxGeometry(0.5, 0.5, 0.5), new T.MeshStandardMaterial());
    hiddenBox.visible = false;
    hiddenRoot.add(hiddenBox);
    const rAllHidden = auditScene({ root: hiddenRoot, frames: [0], fps: 60 });
    check(!rAllHidden.ok && rAllHidden.violations.some((v) => v.code === 'ALL_MESHES_HIDDEN'), 'all-hidden meshes must fail ALL_MESHES_HIDDEN');

    const matHiddenRoot = new T.Group();
    const matVisFalse = new T.Mesh(new T.BoxGeometry(0.5, 0.5, 0.5), new T.MeshStandardMaterial({ visible: false }));
    const matOpacityZero = new T.Mesh(new T.BoxGeometry(0.5, 0.5, 0.5), new T.MeshStandardMaterial({ transparent: true, opacity: 0 }));
    matHiddenRoot.add(matVisFalse, matOpacityZero);
    const rMatHidden = auditScene({ root: matHiddenRoot, frames: [0], fps: 60 });
    check(!rMatHidden.ok && rMatHidden.violations.some((v) => v.code === 'ALL_MESHES_HIDDEN'), 'meshes invisible via material.visible=false / opacity=0 must fail ALL_MESHES_HIDDEN');

    // Out-of-range frames in runSceneGate -> INVALID_RANGE.
    const scenePath = resolve(REPO_ROOT, 'tests', 'scenes', 'gate_scene.js');
    const rPast = await runSceneGate({ scene: scenePath, start: 5000, end: 5010, fps: 60, width: 1280, height: 720 });
    check(!rPast.ok && rPast.violations.some((v) => v.code === 'INVALID_RANGE'), 'frames past totalFrames must fail INVALID_RANGE');
    const rNeg = await runSceneGate({ scene: scenePath, start: -100, end: -90, fps: 60, width: 1280, height: 720 });
    check(!rNeg.ok && rNeg.violations.some((v) => v.code === 'INVALID_RANGE'), 'negative frames must fail INVALID_RANGE');

    // Clothes at rest bypass -> assertClothesDraped throws for cloth and first-frame gates.
    const figList = Object.values(s.figures);
    assert.throws(
      () => restClothes(figList, () => auditScene(gateInputOf(s, { frames: [0, 1, 2], loop: false }), { gates: [SCENE_GATES.find((g) => g.name === 'crossings')] })),
      /restClothes|draped|resting/i,
      'auditScene inside restClothes() must throw before cloth gates',
    );
    assert.throws(
      () => restClothes(figList, () => auditScene(gateInputOf(s, { frames: [0], loop: false }), { gates: [SCENE_GATES.find((g) => g.name === 'spatial')] })),
      /restClothes|draped|resting/i,
      'auditScene inside restClothes() must throw before first-frame gates',
    );
    checks += 2;

    // Zero-count gate that also emits an excepted finding must remain blind (never clean).
    const rZeroMasked = auditScene(baseInput, {
      gates: [
        makeProbeGate('zero_masked', {
          run: () => ({
            ok: false,
            checked: { frames: 3, hands: 0 },
            violations: [{ code: 'DEMO', id: 'X', measured: 5, required: 4, message: 'X is 5' }],
          }),
        }),
      ],
      exceptions: [{ gate: 'zero_masked', code: 'DEMO', id: 'X', most: 6, why: 'must not hide blindness' }],
    });
    check(!rZeroMasked.ok && gateByName(rZeroMasked, 'zero_masked').state === 'blind', 'accepted finding must never mask a zero-count blind gate');

    // Non-numeric counts in auditScene -> blind.
    for (const bad of [{ frames: 3, hands: '0' }, { frames: 3, hands: null }]) {
      const rBadCnt = auditScene(baseInput, {
        gates: [makeProbeGate('bad_cnt', { run: () => ({ ok: true, checked: bad, violations: [] }) })],
      });
      check(!rBadCnt.ok && gateByName(rBadCnt, 'bad_cnt').state === 'blind', `non-numeric checked=${JSON.stringify(bad)} must be blind`);
    }

    // Exception edge cases: NaN measured, null required with numeric measured, range [rLo, rHi] rejection (M05), lighting flux without `most`.
    const rNan = auditScene(baseInput, {
      gates: [
        makeProbeGate('nan_gate', {
          run: () => ({ ok: false, checked: { items: 1 }, violations: [{ code: 'BAD', id: 'A', measured: NaN, required: 10, message: 'A is NaN' }] }),
        }),
      ],
      exceptions: [{ gate: 'nan_gate', code: 'BAD', id: 'A', most: 12, why: 'cannot swallow NaN' }],
    });
    check(!rNan.ok && rNan.violations.some((v) => v.code === 'BAD'), 'withinMost must reject NaN measured');

    const rNullReq = auditScene(baseInput, {
      gates: [
        makeProbeGate('null_req', {
          run: () => ({ ok: false, checked: { items: 1 }, violations: [{ code: 'LOW_SEEN', id: 'A', measured: 0, required: null, message: 'A is 0' }] }),
        }),
      ],
      exceptions: [{ gate: 'null_req', code: 'LOW_SEEN', id: 'A', most: 50, why: 'ambiguous direction' }],
    });
    check(!rNullReq.ok && rNullReq.violations.some((v) => v.code === 'LOW_SEEN'), 'withinMost must reject numeric measured when required is null');

    // Range [rLo, rHi] bound checks (kills M05).
    for (const [val, most, expectOk] of [[22, 23, true], [25, 23, false], [8, 7, true], [5, 7, false]]) {
      const rRange = auditScene(baseInput, {
        gates: [
          makeProbeGate('range_gate', {
            run: () => ({ ok: false, checked: { items: 1 }, violations: [{ code: 'OUT_OF_BAND', id: 'Lamp', measured: val, required: [10, 20], message: `Lamp is ${val}` }] }),
          }),
        ],
        exceptions: [{ gate: 'range_gate', code: 'OUT_OF_BAND', id: 'Lamp', most, why: 'band test' }],
      });
      check(rRange.ok === expectOk, `range withinMost(measured=${val}, req=[10,20], most=${most}) expected ok=${expectOk}, got ${rRange.ok}`);
    }

    // Lighting fault (50,000 lm) must extract `measured` so exception without `most` fails and with `most: 60000` passes.
    const sLight = createGateScene({ fault: 'lighting' });
    const lightGate = [SCENE_GATES.find((g) => g.name === 'lighting')];
    const rLightNoMost = auditScene(gateInputOf(sLight, { frames: [0], loop: false }), {
      gates: lightGate,
      exceptions: [{ gate: 'lighting', code: 'SOURCE_FLUX_RANGE', id: 'CornerLamp', why: 'missing most' }],
    });
    check(!rLightNoMost.ok && rLightNoMost.violations.some((v) => v.code === 'SOURCE_FLUX_RANGE'), 'lighting fault with lumens must require `most`');
    const rLightWithMost = auditScene(gateInputOf(sLight, { frames: [0], loop: false }), {
      gates: lightGate,
      exceptions: [{ gate: 'lighting', code: 'SOURCE_FLUX_RANGE', id: 'CornerLamp', most: 60000, why: 'bounded flux' }],
    });
    check(rLightWithMost.ok && rLightWithMost.accepted.length === 1 && rLightWithMost.accepted[0].measured === 50000, 'lighting fault must pass when within most');
  }

  // 16. 1-frame hair & footwear faults at f=60 of 120 frames (no silent downsampling).
  {
    const frames120 = Array.from({ length: 120 }, (_, i) => i);
    const sHair = createGateScene();
    let beard = null;
    sHair.figures.Ada.root.traverse((o) => {
      if (!beard && o.isMesh && o.name === 'Ada.hair.beard') beard = o;
    });
    assert.ok(beard, 'expected Ada.hair.beard');
    const beardY0 = beard.position.y;
    const beardZ0 = beard.position.z;
    const rHair1 = auditScene(
      {
        ...gateInputOf(sHair, { frames: frames120, loop: false }),
        evalFrame: (f) => {
          sHair.director.evaluate(f);
          if (f === 60) {
            beard.position.y = beardY0 - 0.14;
            beard.position.z = beardZ0 - 0.02;
          } else {
            beard.position.y = beardY0;
            beard.position.z = beardZ0;
          }
        },
      },
      { gates: [SCENE_GATES.find((g) => g.name === 'hair')] },
    );
    check(!rHair1.ok && rHair1.violations.some((v) => v.gate === 'hair' && v.code === 'THROUGH_CLOTHES' && v.frame === 60), 'hair gate must catch a 1-frame fault at f=60 of 120f');

    const sFoot = createGateScene();
    const rFoot1 = auditScene(
      {
        ...gateInputOf(sFoot, { frames: frames120, loop: false }),
        evalFrame: (f) => {
          sFoot.director.evaluate(f);
          if (f === 60) sFoot.figures.Ada.root.position.y -= 0.03;
        },
      },
      { gates: [SCENE_GATES.find((g) => g.name === 'footwear')] },
    );
    check(!rFoot1.ok && rFoot1.violations.some((v) => v.gate === 'footwear' && v.code === 'SOLE_IN_GROUND' && v.frame === 60), 'footwear gate must catch a 1-frame fault at f=60 of 120f');
  }

  // 17. Short ranges (blind unless declared still), non-contiguous stills (incl. arms without fake runs), corridor-only spatialGate.
  {
    const s = createGateScene();
    const shortGates = SCENE_GATES.filter((g) => ['motion', 'hands', 'appearances', 'crossings'].includes(g.name));
    const rShort = auditScene(gateInputOf(s, { frames: [0, 1, 2, 3, 4, 5], loop: false }), { gates: shortGates });
    check(!rShort.ok && gateByName(rShort, 'motion').state === 'blind', 'motion on a 6-frame clip must be blind and fail unless declared still');
    const rShortStill = auditScene({ ...gateInputOf(s, { frames: [0, 1, 2, 3, 4, 5], loop: false }), still: true }, { gates: shortGates });
    check(rShortStill.ok && gateByName(rShortStill, 'motion').state === 'not needed', 'motion on a declared still (still: true) must be not needed');

    const rDisjoint = auditScene(gateInputOf(s, { frames: [0, 60, 120], loop: false }), { gates: shortGates });
    for (const gn of ['motion', 'hands', 'appearances', 'crossings']) {
      check(gateByName(rDisjoint, gn).state === 'not needed', `${gn} must be not needed on non-contiguous frames`);
    }

    // armsGate on 18 non-contiguous stills must not emit fake sustained ELBOW_LEVEL runs across gaps.
    const stills18 = Array.from({ length: 18 }, (_, i) => i * 10);
    const rArmsStills = auditScene(gateInputOf(s, { frames: stills18, loop: false }), {
      gates: [SCENE_GATES.find((g) => g.name === 'arms')],
    });
    check(rArmsStills.ok && gateByName(rArmsStills, 'arms').state === 'clean', `arms on 18 non-contiguous stills must pass clean (got ${JSON.stringify(rArmsStills.violations)})`);

    const corrRoot = new T.Group();
    const corrFloor = new T.Mesh(new T.BoxGeometry(4, 0.04, 4), new T.MeshStandardMaterial());
    corrRoot.add(corrFloor);
    tagWalkCorridor(corrFloor, { id: 'MainWalk', path: [[-1, 0], [1, 0]], floorY: 0.02 });
    const rCorr = auditScene({ root: corrRoot, frames: [0], fps: 60 }, { gates: [SCENE_GATES.find((g) => g.name === 'spatial')] });
    check(rCorr.ok && gateByName(rCorr, 'spatial').state === 'clean' && gateByName(rCorr, 'spatial').checked?.corridors === 1, 'corridor-only scene must pass spatial cleanly');
  }

  // 18. Per-gate isolation (frozen ctx, forbidden pose inside watcher.frame, visibility restore, report/first-frame restore).
  {
    const s = createGateScene();
    const frames = [0, 1, 2, 3, 4];
    const headPos = () => {
      s.root.updateMatrixWorld(true);
      const v = new T.Vector3();
      s.figures.Ada.head.getWorldPosition(v);
      return v.y;
    };
    const expectedY = frames.map((f) => {
      s.director.evaluate(f);
      return headPos();
    });

    // 18a. Watcher #1 calling ctx.pose(120) in frame() fails blind without shifting watcher #2.
    let w2MaxDiff = 0;
    const wPoseAbuse = makeProbeGate('w_pose_abuse', {
      reads: 'bones',
      run: undefined,
      watch: (ctx) => ({
        frame() { ctx.pose(120); },
        report: () => ({ ok: true, checked: { n: 1 } }),
      }),
    });
    const wCheckPose = makeProbeGate('w_check_pose', {
      reads: 'bones',
      run: undefined,
      watch: () => {
        let i = 0;
        return {
          frame() {
            w2MaxDiff = Math.max(w2MaxDiff, Math.abs(headPos() - expectedY[i]));
            i++;
          },
          report: () => ({ ok: true, checked: { n: i } }),
        };
      },
    });
    const rIsoPose = auditScene(gateInputOf(s, { frames, loop: false }), { gates: [wPoseAbuse, wCheckPose] });
    check(!rIsoPose.ok && gateByName(rIsoPose, 'w_pose_abuse').state === 'blind', 'watcher calling pose() inside frame() must go blind');
    check(gateByName(rIsoPose, 'w_check_pose').state === 'clean' && w2MaxDiff < 1e-6, `watcher #2 head must stay unshifted (diff=${w2MaxDiff})`);

    // 18b. Watcher #1 hiding Ada, hiding a prop (CornerSign), mutating ctx, or reading ctx.director cannot poison watcher #2.
    let w2SawAdaVisible = true;
    let w2SawSignVisible = true;
    let w2FigCount = 0;
    let frozenRejected = false;
    let watcherSawDirector = false;
    const wMutate = makeProbeGate('w_mutate', {
      reads: 'bones',
      run: undefined,
      watch: (ctx) => ({
        frame() {
          if (ctx.director !== null) watcherSawDirector = true;
          ctx.figures.Ada.root.visible = false;
          const sign = ctx.root.getObjectByName('CornerSign');
          if (sign) sign.visible = false;
          try {
            ctx.figureList.length = 0;
          } catch {
            frozenRejected = true;
          }
        },
        report: () => ({ ok: true, checked: { n: 1 } }),
      }),
    });
    const wObserve = makeProbeGate('w_observe', {
      reads: 'bones',
      run: undefined,
      watch: (ctx) => ({
        frame() {
          if (!ctx.figures.Ada.root.visible) w2SawAdaVisible = false;
          const sign = ctx.root.getObjectByName('CornerSign');
          if (sign && !sign.visible) w2SawSignVisible = false;
          w2FigCount = ctx.figureList.length;
        },
        report: () => ({ ok: true, checked: { n: 1 } }),
      }),
    });
    const rIsoMut = auditScene(gateInputOf(s, { frames, loop: false }), { gates: [wMutate, wObserve] });
    check(
      rIsoMut.ok && frozenRejected && !watcherSawDirector && w2SawAdaVisible && w2SawSignVisible && w2FigCount === 2,
      'watcher must get frozen ctx without director and restore figure + prop visibility between watchers',
    );

    // 18c. Watcher #1 re-posing in report() restores last frame before watcher #2 report().
    let w2ReportDiff = 0;
    const wRepPose = makeProbeGate('w_rep_pose', {
      reads: 'bones',
      run: undefined,
      watch: (ctx) => ({
        frame() {},
        report() {
          ctx.pose(120);
          return { ok: true, checked: { n: 1 } };
        },
      }),
    });
    const wRepCheck = makeProbeGate('w_rep_check', {
      reads: 'bones',
      run: undefined,
      watch: () => ({
        frame() {},
        report() {
          w2ReportDiff = Math.abs(headPos() - expectedY[expectedY.length - 1]);
          return { ok: true, checked: { n: 1 } };
        },
      }),
    });
    const rIsoRep = auditScene(gateInputOf(s, { frames, loop: false }), { gates: [wRepPose, wRepCheck] });
    check(rIsoRep.ok && w2ReportDiff < 1e-6, `last frame must be restored between watcher reports (diff=${w2ReportDiff})`);

    // 18d. First-frame gate #1 calling ctx.pose(120) restores frames[0] before first-frame gate #2.
    let f2Diff = 0;
    const f1Pose = makeProbeGate('f1_pose', {
      reads: 'first frame',
      run(ctx) {
        ctx.pose(120);
        return { ok: true, checked: { n: 1 } };
      },
    });
    const f2Check = makeProbeGate('f2_check', {
      reads: 'first frame',
      run() {
        f2Diff = Math.abs(headPos() - expectedY[0]);
        return { ok: true, checked: { n: 1 } };
      },
    });
    const rIsoFirst = auditScene(gateInputOf(s, { frames, loop: false }), { gates: [f1Pose, f2Check] });
    check(rIsoFirst.ok && f2Diff < 1e-6, `first frame must be restored between first-frame gates (diff=${f2Diff})`);
  }

  // 19. Mutation killers: M11 (motion loop join), M12 (wrapLoopFindings duplicate-span shadowing),
  //     M14 (real K.bakeStaticGroup via nxSourceOwners/nxShells), M17 (talk+life single recordTalk).
  {
    // M11: smooth linear ramp over 0..totalFrames-1 with jump ONLY across the loop join (239 -> 0).
    const sSeam = createGateScene();
    const motionOnly = [SCENE_GATES.find((g) => g.name === 'motion')];
    const evalSeam = (f) => {
      const k = ((f % sSeam.totalFrames) + sSeam.totalFrames) % sSeam.totalFrames;
      sSeam.director.evaluate(k);
      sSeam.figures.Ada.root.position.y = (k / (sSeam.totalFrames - 1)) * 0.25;
    };
    const rSeamLoop = auditScene({ ...gateInputOf(sSeam, { loop: true }), evalFrame: evalSeam }, { gates: motionOnly });
    const rSeamNoLoop = auditScene({ ...gateInputOf(sSeam, { loop: false }), evalFrame: evalSeam }, { gates: motionOnly });
    check(!rSeamLoop.ok && rSeamLoop.violations.some((v) => v.gate === 'motion'), 'motion loop-join jump must be caught when loop: true (kills M11)');
    check(rSeamNoLoop.ok, 'same seam jump must be absent when loop: false');

    // M12: arms ELBOW_LEVEL over frames 0..35 -> raw audit on 0..269 finds [0..35] AND clipped partial [240..269];
    //      shadowing must deduplicate them into 1 finding (kills M12).
    const sDup = createGateScene();
    const armsOnly = [SCENE_GATES.find((g) => g.name === 'arms')];
    const yaw = sDup.bases.Ada.root.yaw;
    const c = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const evalDup = (f) => {
      const k = ((f % sDup.totalFrames) + sDup.totalFrames) % sDup.totalFrames;
      sDup.director.evaluate(k);
      if (k <= 35) {
        const pose = structuredClone(sDup.bases.Ada);
        pose.hands[1].pos = [
          sDup.bases.Ada.root.x + 0.22 * c + 0.56 * sn,
          1.54,
          sDup.bases.Ada.root.z + 0.22 * -sn + 0.56 * c,
        ];
        pose.hands[1].swivel = 0;
        pose.spine.pitch = -0.45;
        sDup.figures.Ada.applyPose(pose);
      }
    };
    const rDup = auditScene({ ...gateInputOf(sDup, { loop: true }), evalFrame: evalDup }, { gates: armsOnly });
    const elbowDup = rDup.violations.filter((v) => v.code === 'ELBOW_LEVEL');
    check(elbowDup.length === 1, `clipped loop-tail span must be shadowed into 1 finding (got ${elbowDup.length}; kills M12)`);

    // M14: real K.bakeStaticGroup merging Ada's garment with a room mesh onto `root` (zero baked meshes inside Ada.root).
    const K = createAtelier(createTheme('night_study'));
    const bRoot = new T.Group();
    const shared = K.mat('#6A8496', 0.9, 0);
    K.box(bRoot, shared, 2, 0.5, 0, 0.5, 0.5, 0.5);
    const bFig = createFigure(K, bRoot, { name: 'Ada', coat: 'shirt', shirtMat: shared, trouserMat: shared, height: 1.72 });
    bFig.root.traverse((o) => {
      if (o.isMesh && o.material !== shared) o.userData.nxNoBake = true;
      else {
        delete o.userData.nxDynamic;
        delete o.userData.nxNoBake;
      }
    });
    delete bFig.root.userData.nxDynamic;
    K.bakeStaticGroup(bRoot);
    let bakedInsideFig = 0;
    bFig.root.traverse((o) => { if (o.isMesh && (o.userData?.nxBaked || o.userData?.nxBatched)) bakedInsideFig++; });
    check(bakedInsideFig === 0, 'baked mesh must sit on root via nxSourceOwners/nxShells, not inside fig.root');
    const rBakedReal = auditScene(
      { root: bRoot, figures: { Ada: bFig }, frames: [0], fps: 60 },
      { gates: [SCENE_GATES.find((g) => g.name === 'bodies')] },
    );
    check(!rBakedReal.ok && gateByName(rBakedReal, 'bodies').state === 'blind' && /build the scene with bake: false/i.test(gateByName(rBakedReal, 'bodies').why), 'real K.bakeStaticGroup figure must be caught via nxSourceOwners/nxShells (kills M14)');

    // M17: talk + life share one recordTalk pass (same evalFrame call count as talk alone).
    const sTalk = createGateScene();
    let callsTalk = 0;
    auditScene(
      { ...gateInputOf(sTalk), evalFrame: (f) => { callsTalk++; sTalk.director.evaluate(f); } },
      { gates: [SCENE_GATES.find((g) => g.name === 'talk')] },
    );
    let callsBoth = 0;
    auditScene(
      { ...gateInputOf(sTalk), evalFrame: (f) => { callsBoth++; sTalk.director.evaluate(f); } },
      { gates: SCENE_GATES.filter((g) => g.name === 'talk' || g.name === 'life') },
    );
    check(callsBoth === callsTalk, `talk + life must share one recordTalk pass (${callsBoth} vs ${callsTalk}; kills M17)`);
  }

  // 20. Worker hang/unsettled protection, symlink/Windows CLI entry check, unknown scene export, and multi-world routing (M15).
  {
    const cliPath = resolve(REPO_ROOT, 'src', 'validation', 'gates', 'scene.mjs');
    const coreUrl = pathToFileURL(resolve(REPO_ROOT, 'src', 'core', 'index.js')).href;
    const threeUrl = pathToFileURL(resolve(REPO_ROOT, 'src', 'core', 'three.js')).href;
    const libUrl = pathToFileURL(resolve(REPO_ROOT, 'src', 'library', 'index.js')).href;
    const valUrl = pathToFileURL(resolve(REPO_ROOT, 'src', 'validation', 'index.js')).href;

    // Windows drive-letter normalization unit check.
    check(
      isSameEntryPoint('c:\\Users\\dev\\NEngine\\src\\validation\\gates\\scene.mjs', 'C:\\Users\\dev\\NEngine\\src\\validation\\gates\\scene.mjs', 'win32'),
      'isSameEntryPoint must match lowercase Windows drive letters',
    );
    check(
      !isSameEntryPoint('/work/A/scene.mjs', '/work/a/scene.mjs', 'darwin'),
      'isSameEntryPoint must stay case-sensitive on non-win32',
    );

    // Worker execArgv sanitizer strips --input-type so `node --input-type=module -e` can call runSceneGate().
    check(
      JSON.stringify(sanitizeWorkerExecArgv(['--input-type=module', '--input-type', 'module', '-e', 'code', '--expose-gc'])) ===
        JSON.stringify(['--expose-gc']),
      'sanitizeWorkerExecArgv must strip --input-type and eval flags while keeping other flags',
    );
    const evalModProc = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { runSceneGate } from './src/validation/gates/scene.mjs'; const r = await runSceneGate({ scene: 'showcase/sign_sheet.js', frames: [0] }); if (!r.ok) process.exit(1);`,
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    check(evalModProc.status === 0, `runSceneGate inside node --input-type=module -e must succeed (status=${evalModProc.status}, stderr=${evalModProc.stderr})`);

    // Hanging timer & dangling promise with customGates enforce timeoutMs too (tested in child process so
    // an in-process setInterval from the hanging fixture cannot keep the test runner alive).
    {
      const tmpCustom = mkdtempSync(join(tmpdir(), 'nengine-custom-gate-'));
      try {
        const customHang = join(tmpCustom, 'custom_hang.mjs');
        writeFileSync(customHang, 'export async function createScene() { return new Promise(() => { setInterval(() => {}, 250); }); }\n');
        const customUnsettled = join(tmpCustom, 'custom_unsettled.mjs');
        writeFileSync(customUnsettled, 'export async function createScene() { return new Promise(() => {}); }\n');

        for (const [label, sceneFile] of [['hanging timer', customHang], ['dangling promise', customUnsettled]]) {
          const proc = spawnSync(
            process.execPath,
            [
              '--input-type=module',
              '-e',
              `import { runSceneGate } from './src/validation/gates/scene.mjs';
const customProbe = { name: 'custom_probe', needs: ['root'], reads: 'first frame', mayBeZero: [], applies: () => true, run: () => ({ ok: true, checked: { items: 1 } }) };
const r = await runSceneGate({ scene: ${JSON.stringify(sceneFile)}, start: 0, end: 2, fps: 60, width: 640, height: 360, gates: [customProbe], timeoutMs: 600 });
if (r.ok || !r.violations.some((v) => v.code === 'SCENE_TIMEOUT')) process.exit(2);
process.exit(0);`,
            ],
            { cwd: REPO_ROOT, encoding: 'utf8', timeout: 5000 },
          );
          check(proc.status === 0, `customGates must enforce timeoutMs on ${label} (status=${proc.status}, stderr=${proc.stderr})`);
        }

        // Common misspelled scene exports (`exceptions`, `accepts`) are rejected cleanly.
        for (const [bad, right] of [['exceptions', 'gateExceptions'], ['accepts', 'bodyAccepts']]) {
          const p = join(tmpCustom, `${bad}.mjs`);
          writeFileSync(p, `export const ${bad} = [];\nexport function createScene() { return {}; }\n`);
          const r = await runSceneGate({ scene: p, start: 0, end: 1, fps: 60, width: 640, height: 360 });
          check(!r.ok && r.violations.some((v) => v.code === 'SCENE_INVALID' && v.message.includes(right)), `misspelled export "${bad}" must fail SCENE_INVALID suggesting "${right}"`);
        }
      } finally {
        rmSync(tmpCustom, { recursive: true, force: true });
      }
    }

    // One-page fault report formatting: groups equal findings, first 10 groups shown by default, --all prints everything.
    {
      const manyViols = [];
      for (let g = 0; g < 16; g++) {
        for (let k = 0; k < 3; k++) {
          manyViols.push({
            gate: g < 8 ? 'motion' : 'appearances',
            code: g < 8 ? 'HAND_SPEED' : 'PART_JUMPS_IN_VIEW',
            id: `Part${g}`,
            frame: 10 + k,
            until: 10 + k,
            message: `Part${g} moved too fast at frame ${10 + k}`,
            measured: 5,
            required: 2,
          });
        }
      }
      const fakeRep = { ok: false, gates: [], violations: manyViols, accepted: [], away: [], checked: { gates: 2, frames: 30 }, ms: 100, posing: 20 };
      const compactLines = formatSceneGateReport(fakeRep, 'demo.js').split('\n');
      const fullLines = formatSceneGateReport(fakeRep, 'demo.js', { all: true }).split('\n');
      check(
        compactLines.length <= 15 && compactLines.some((l) => /--all/.test(l)) && compactLines.some((l) => /\(\+2 more\)/.test(l)),
        `compact fault report must group equal findings and cap at 10 groups + summary (got ${compactLines.length} lines)`,
      );
      check(fullLines.length === manyViols.length + 2, `formatSceneGateReport(..., { all: true }) must print all ${manyViols.length} findings (got ${fullLines.length - 2})`);
    }

    const tmp = mkdtempSync(join(tmpdir(), 'nengine-gate-test-'));
    try {
      // Symlinked CLI path must exit 1 on missing scene (not 0).
      // Use a directory junction on Windows so unprivileged runs do not require symlink rights.
      let cliLink;
      if (process.platform === 'win32') {
        const gatesDirLink = join(tmp, 'gates_link');
        symlinkSync(dirname(cliPath), gatesDirLink, 'junction');
        cliLink = join(gatesDirLink, 'scene.mjs');
      } else {
        cliLink = join(tmp, 'scene_link.mjs');
        symlinkSync(cliPath, cliLink);
      }
      const linkProc = spawnSync(process.execPath, [cliLink, join(tmp, 'does_not_exist.mjs')], { cwd: REPO_ROOT, encoding: 'utf8' });
      check(linkProc.status === 1, `symlinked scene.mjs CLI must exit 1 on missing scene (got ${linkProc.status})`);

      // Unsettled promise -> SCENE_UNSETTLED (runSceneGate, CLI, and runCaptureGates).
      const unsettledPath = join(tmp, 'unsettled.mjs');
      writeFileSync(unsettledPath, 'export async function createScene() { return new Promise(() => {}); }\n');
      const rUnsettled = await runSceneGate({ scene: unsettledPath, start: 0, end: 2, fps: 60, width: 640, height: 360 });
      check(!rUnsettled.ok && rUnsettled.violations.some((v) => v.code === 'SCENE_UNSETTLED'), `unsettled promise must fail SCENE_UNSETTLED (got ${JSON.stringify(rUnsettled.violations)})`);
      const unsettledCli = spawnSync(process.execPath, [cliPath, unsettledPath, '--start', '0', '--end', '2'], { cwd: REPO_ROOT, encoding: 'utf8' });
      check(unsettledCli.status === 1 && /SCENE_UNSETTLED/.test(unsettledCli.stdout + unsettledCli.stderr), `CLI on unsettled scene must exit 1 with SCENE_UNSETTLED (status=${unsettledCli.status})`);
      await assert.rejects(
        () => runCaptureGates([{ name: 'scene', run: runSceneGate }], { scene: unsettledPath, start: 0, end: 2, fps: 60, width: 640, height: 360 }),
        (err) => err?.code === 'CAPTURE_REFUSED',
        'runCaptureGates must refuse unsettled promise scene',
      );
      checks++;

      // Hanging timer -> SCENE_TIMEOUT within timeoutMs.
      const hangPath = join(tmp, 'hang.mjs');
      writeFileSync(hangPath, 'export async function createScene() { return new Promise(() => { setInterval(() => {}, 250); }); }\n');
      const rTimeout = await runSceneGate({ scene: hangPath, start: 0, end: 2, fps: 60, width: 640, height: 360, timeoutMs: 1200 });
      check(!rTimeout.ok && rTimeout.violations.some((v) => v.code === 'SCENE_TIMEOUT'), `hanging scene must fail SCENE_TIMEOUT (got ${JSON.stringify(rTimeout.violations)})`);

      // Misspelled scene export (`gateException`) -> SCENE_INVALID naming the typo.
      const typoPath = join(tmp, 'typo_export.mjs');
      writeFileSync(typoPath, `export const gateException = [];\nexport function createScene() { return {}; }\n`);
      const rTypo = await runSceneGate({ scene: typoPath, start: 0, end: 1, fps: 60, width: 640, height: 360 });
      check(!rTypo.ok && rTypo.violations.some((v) => v.code === 'SCENE_INVALID' && /gateException/i.test(v.message)), `misspelled scene export must fail SCENE_INVALID naming gateException (got ${JSON.stringify(rTypo.violations)})`);

      // Multi-world routing: shared prop name `Cup` (clean in worldA, floating in worldB),
      // plus world-1-only prop `LampB` (kills M15), explicit `world`, and unknown `world`.
      const makeMultiWorldSource = (cupBFloats, extraExc) => `
import * as T from ${JSON.stringify(threeUrl)};
import { composeLighting, createAtelier, createDirector, createTheme, daylightMood, evalDaylight } from ${JSON.stringify(coreUrl)};
import { createTumbler } from ${JSON.stringify(libUrl)};
import { tagSurface } from ${JSON.stringify(valUrl)};

export const gateExceptions = ${JSON.stringify(extraExc)};

export function createScene({ width = 640, height = 360, fps = 60 } = {}) {
  const theme = createTheme('night_study');
  const K = createAtelier(theme);
  const day = evalDaylight({ sunElevation: 45, sunAzimuth: 45, cloud: 0.1, clarity: 0.7 });
  const light = composeLighting(daylightMood(day, { daylightFactor: 1, groundAlbedo: 0.35, label: 'mw' }));
  const cam = { target: [0, 0.5, 0], azimuth: 0, elevation: 15, halfHeight: 1.5, distance: 12, near: 0.5, far: 40 };

  const makeWorld = (name, cupY, withLampB) => {
    const root = new T.Group();
    root.name = name;
    const floor = K.boxOn(root, K.mat('#CFC6B6', 0.9, 0), 0, -0.04, 0, 4, 0.04, 4);
    tagSurface(floor, { id: 'Floor', type: 'floor', topY: 0.02, rect: { minX: -2, maxX: 2, minZ: -2, maxZ: 2 } });
    const cup = createTumbler(K, root, { name: 'Cup' });
    cup.position.set(0, cupY, 0);
    if (withLampB) {
      const lamp = createTumbler(K, root, { name: 'LampB' });
      lamp.position.set(0.6, 0.45, 0);
    }
    return { name, root, lighting: () => light, update() {} };
  };

  const wA = makeWorld('worldA', 0, false);
  const wB = makeWorld('worldB', ${cupBFloats ? 0.4 : 0}, true);
  const director = createDirector({
    theme, width, height, fps, bake: false,
    worlds: [wA, wB],
    segments: [
      { world: 'worldA', start: 0, end: 2, shots: [{ type: 'hold', start: 0, end: 2, from: cam, to: cam }] },
      { world: 'worldB', start: 2, end: 4, shots: [{ type: 'hold', start: 2, end: 4, from: cam, to: cam }] },
    ],
  });
  return { director };
}
`;
      const mwOkPath = join(tmp, 'mw_ok.mjs');
      writeFileSync(
        mwOkPath,
        makeMultiWorldSource(true, [
          { gate: 'spatial', code: 'UNSUPPORTED_LEVITATION', id: 'Cup', most: 0.5, why: 'floating cup in worldB only' },
          { gate: 'spatial', code: 'UNSUPPORTED_LEVITATION', id: 'LampB', most: 0.6, why: 'floating lamp in worldB only' },
        ]),
      );
      const rMwOk = await runSceneGate({ scene: mwOkPath, start: 0, end: 4, fps: 60, width: 640, height: 360, gates: ['spatial'] });
      check(rMwOk.ok && rMwOk.accepted.length === 2, `shared name + world-1 exception must pass with 0 EXCEPTION_NOT_NEEDED (kills M15; got ${JSON.stringify(rMwOk.violations)})`);

      // When Cup is fixed in BOTH worlds, the unused Cup exception must fail EXCEPTION_NOT_NEEDED.
      const mwUnusedPath = join(tmp, 'mw_unused.mjs');
      writeFileSync(
        mwUnusedPath,
        makeMultiWorldSource(false, [
          { gate: 'spatial', code: 'UNSUPPORTED_LEVITATION', id: 'Cup', most: 0.5, why: 'no longer floating' },
          { gate: 'spatial', code: 'UNSUPPORTED_LEVITATION', id: 'LampB', world: 'worldB', most: 0.6, why: 'explicit worldB' },
        ]),
      );
      const rMwUnused = await runSceneGate({ scene: mwUnusedPath, start: 0, end: 4, fps: 60, width: 640, height: 360, gates: ['spatial'] });
      check(!rMwUnused.ok && rMwUnused.violations.some((v) => v.code === 'EXCEPTION_NOT_NEEDED' && v.id === 'Cup'), 'shared exception unused in ALL worlds must fail EXCEPTION_NOT_NEEDED');

      // Unknown explicit world must be rejected cleanly.
      const rMwBadWorld = await runSceneGate({
        scene: mwOkPath,
        start: 0,
        end: 4,
        fps: 60,
        width: 640,
        height: 360,
        gates: ['spatial'],
        exceptions: [{ gate: 'spatial', code: 'UNSUPPORTED_LEVITATION', id: 'Cup', world: 'no_such_world', most: 0.5, why: 'bad world' }],
      });
      check(!rMwBadWorld.ok && rMwBadWorld.violations.some((v) => v.code === 'EXCEPTION_UNKNOWN'), `unknown explicit world must fail EXCEPTION_UNKNOWN (got ${JSON.stringify(rMwBadWorld.violations)})`);

      // Compound IDs in world 1 (`WalkerB.left`, `WalkerB beard`, `LampB, BackWall`) route to world 1, not world 0;
      // bogus dot-prefixes (`LampB.typo_never_exists`) are NOT matched to any world.
      const mockW0 = { name: 'worldA', root: new T.Group(), figures: [] };
      const mockW1 = { name: 'worldB', root: new T.Group(), figures: [] };
      const propB = new T.Group();
      propB.name = 'LampB';
      const wallB = new T.Group();
      wallB.name = 'BackWall';
      mockW1.root.add(propB, wallB);
      const figB = new T.Group();
      figB.name = 'WalkerB';
      figB.userData.figure = { name: 'WalkerB', root: figB };
      mockW1.root.add(figB);
      const partCmp = partitionExceptionsByWorld(
        [
          { gate: 'arms', code: 'ELBOW_LEVEL', id: 'WalkerB.left', why: 'compound dot' },
          { gate: 'hair', code: 'THROUGH_CLOTHES', id: 'WalkerB beard', why: 'compound space' },
          { gate: 'collisions', code: 'PROP_SOLID_COLLISION', id: 'LampB, BackWall', why: 'compound comma' },
        ],
        [mockW0, mockW1],
        [mockW0, mockW1],
        'mock',
      );
      check(
        !partCmp.error && partCmp.exceptionsByWorld[0].length === 0 && partCmp.exceptionsByWorld[1].length === 3,
        `compound IDs belonging to world 1 must route to world 1 (got w0=${partCmp.exceptionsByWorld?.[0]?.length}, w1=${partCmp.exceptionsByWorld?.[1]?.length})`,
      );

      // Sub-range of multi-world showcase_scene (world_grove only) skips valid world_study exceptions,
      // applies the 720p-only ChevalMirror.glass exception at 1280x720 and skips it cleanly at native 1920x1080,
      // refuses bogus dot-prefix IDs (`GasLamp.typo_never_exists`), and filters scene exceptions to subset `gates`.
      const showcasePath = resolve(REPO_ROOT, 'showcase', 'showcase_scene.js');
      const rSubGrove720 = await runSceneGate({ scene: showcasePath, start: 900, end: 905, fps: 60, width: 1280, height: 720, gates: ['spatial', 'plausibility', 'mirrors'] });
      check(
        rSubGrove720.ok && rSubGrove720.accepted.length === 1 && rSubGrove720.accepted[0].id === 'ChevalMirror.glass',
        `world_grove sub-range at 1280x720 must accept ChevalMirror.glass and skip world_study exceptions (got ${JSON.stringify(rSubGrove720.violations)})`,
      );
      const rSubGrove1080 = await runSceneGate({ scene: showcasePath, start: 900, end: 905, fps: 60, width: 1920, height: 1080, gates: ['spatial', 'plausibility', 'mirrors'] });
      check(
        rSubGrove1080.ok && rSubGrove1080.accepted.length === 0,
        `world_grove sub-range at 1920x1080 must pass clean with 720p exception skipped (got ${JSON.stringify(rSubGrove1080.violations)})`,
      );

      // CLI --width, --height, --timeout flags work on clean scenes (exit 0), skip 720p exception at 1080p, and refuse invalid sizes.
      const signPath = resolve(REPO_ROOT, 'showcase', 'sign_sheet.js');
      const cli1080Clean = spawnSync(
        process.execPath,
        [cliPath, signPath, '--start', '0', '--end', '1', '--width', '1920', '--height', '1080', '--timeout', '60000'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      check(cli1080Clean.status === 0, `scene.mjs CLI --width 1920 --height 1080 --timeout 60000 on sign_sheet must exit 0 (status=${cli1080Clean.status}, out=${cli1080Clean.stdout.slice(-300)})`);
      const cli1080Showcase = spawnSync(
        process.execPath,
        [cliPath, showcasePath, '--start', '900', '--end', '901', '--width', '1920', '--height', '1080', '--json'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      const cli1080Json = JSON.parse(cli1080Showcase.stdout);
      check(
        gateByName(cli1080Json, 'mirrors').state === 'clean' && !cli1080Json.violations.some((v) => v.code === 'EXCEPTION_NOT_NEEDED'),
        'scene.mjs CLI --width 1920 --height 1080 on showcase_scene must pass mirrors cleanly with no EXCEPTION_NOT_NEEDED',
      );
      const cliBadW = spawnSync(process.execPath, [cliPath, signPath, '--start', '0', '--end', '1', '--width', '0'], { cwd: REPO_ROOT, encoding: 'utf8' });
      check(cliBadW.status === 1, `scene.mjs CLI --width 0 must exit 1 (got ${cliBadW.status})`);

      // Size-scoped exception validation: bad size throws RangeError; unused matching size still fails EXCEPTION_NOT_NEEDED.
      const sSz = createGateScene();
      assert.throws(
        () => auditScene(gateInputOf(sSz, { frames: [0], loop: false }), {
          gates: [SCENE_GATES.find((g) => g.name === 'spatial')],
          exceptions: [{ gate: 'spatial', code: 'EDGE_PERCHED', id: 'CornerCup', size: [0, 720], why: 'bad size' }],
        }),
        RangeError,
        'invalid exception size must throw RangeError',
      );
      checks++;
      const rUnusedSize = auditScene(gateInputOf(sSz, { frames: [0], loop: false }), {
        gates: [SCENE_GATES.find((g) => g.name === 'spatial')],
        exceptions: [{ gate: 'spatial', code: 'EDGE_PERCHED', id: 'CornerCup', size: [1280, 720], why: 'unused at 720p' }],
      });
      check(!rUnusedSize.ok && rUnusedSize.violations.some((v) => v.code === 'EXCEPTION_NOT_NEEDED'), 'unused exception whose size matches must still fail EXCEPTION_NOT_NEEDED');
      const rBogusId = await runSceneGate({
        scene: showcasePath,
        start: 900,
        end: 905,
        fps: 60,
        width: 1920,
        height: 1080,
        gates: ['plausibility'],
        exceptions: [{ gate: 'plausibility', code: 'BOGUS_CODE', id: 'GasLamp.typo_never_exists', why: 'bogus dot suffix' }],
      });
      check(!rBogusId.ok && rBogusId.violations.some((v) => v.code === 'EXCEPTION_NOT_NEEDED'), 'bogus dot-prefix exception on inactive world must not be silently dropped');
      const rBogusExplicitWorld = await runSceneGate({
        scene: showcasePath,
        start: 900,
        end: 905,
        fps: 60,
        width: 1920,
        height: 1080,
        gates: ['plausibility'],
        exceptions: [{ gate: 'plausibility', code: 'BOGUS_CODE', id: 'GasLamp.typo_never_exists', world: 'world_study', why: 'bogus in explicit inactive world' }],
      });
      check(!rBogusExplicitWorld.ok && rBogusExplicitWorld.violations.some((v) => v.code === 'EXCEPTION_UNKNOWN'), 'unknown ID with explicit inactive world must fail EXCEPTION_UNKNOWN');

      const rBodiesSubset = await runSceneGate({ scene: showcasePath, frames: [603, 744], fps: 60, width: 1920, height: 1080, gates: ['bodies'] });
      check(
        !rBodiesSubset.violations.some((v) => v.code === 'EXCEPTION_NOT_NEEDED' || v.code === 'GATE_BLIND'),
        `subset gates: ['bodies'] on non-contiguous stills must not emit unrelated EXCEPTION_NOT_NEEDED or betweenFrames GATE_BLIND (got ${JSON.stringify(rBodiesSubset.violations)})`,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  // 21. Message clarity rubric (what, who, when, how much with unit, limit, advice; wrapped loop messages).
  {
    const sMot = createGateScene({ fault: 'motion' });
    const rMot = auditScene(gateInputOf(sMot, { frames: LOCAL_WINDOW_FRAMES, loop: false }), {
      gates: [SCENE_GATES.find((g) => g.name === 'motion')],
    });
    const mFind = rMot.violations[0];
    check(Boolean(mFind) && /m\/s|deg\/s/.test(mFind.message) && /limit/i.test(mFind.message) && /; /.test(mFind.message), `motion message must include unit, limit, and advice (got "${mFind?.message}")`);

    const sArm = createGateScene({ fault: 'arms' });
    const rArm = auditScene(gateInputOf(sArm, { loop: true }), {
      gates: [SCENE_GATES.find((g) => g.name === 'arms')],
    });
    const aFind = rArm.violations.find((v) => v.code === 'ELBOW_LEVEL');
    check(Boolean(aFind) && !/\b(?:2[4-9]\d|[3-9]\d\d)\b/.test(aFind.message) && /; /.test(aFind.message), `wrapped arms message must rewrite out-of-range frames and include advice (got "${aFind?.message}")`);

    const sApp = createGateScene({ fault: 'appearances' });
    const rApp = auditScene(gateInputOf(sApp, { frames: LOCAL_WINDOW_FRAMES, loop: false }), {
      gates: [SCENE_GATES.find((g) => g.name === 'appearances')],
    });
    const appFind = rApp.violations[0];
    check(Boolean(appFind) && /; /.test(appFind.message), `appearances message must include advice (got "${appFind?.message}")`);

    // Showcase sceneGate on short sub-range says `not needed` (not `blind`).
    const sweepPath = resolve(REPO_ROOT, 'showcase', 'sweeping_scene.js');
    const rSweepShort = await runSceneGate({ scene: sweepPath, start: 0, end: 60, fps: 60, width: 1280, height: 720, gates: ['spatial'] });
    const swGate = gateByName(rSweepShort, 'sweep');
    check(swGate.state === 'not needed', `sweeping sceneGate on [0..60) must be not needed (got ${swGate.state}: ${swGate.why})`);
  }

  // 22. Gate cures regression checks: live-geometry anchor contract, multi-street gullies, ccMatte & animated-part appearances.
  {
    const K = createAtelier(createTheme('night_study'));

    // 22a. Anchor contract reads live geometry on animated props (Automaton at theta=0 passes; off-surface handle fails).
    const aRoot = new T.Group();
    const auto = createHandCrankAutomaton(K, aRoot, { name: 'Automaton' });
    auto.userData.api.setCrank(0);
    aRoot.updateMatrixWorld(true);
    check(auditAnchorContract(aRoot).ok, 'Automaton at theta=0 must pass auditAnchorContract from live geometry');
    const origAnchors = auto.userData.nx.anchors;
    auto.userData.nx.anchors = { ...origAnchors, handle: [{ ...origAnchors.handle[0], origin: [0, 0.35, 0] }] };
    check(
      auditAnchorContract(aRoot).violations.some((v) => v.subcode === 'GRIP_OFF_SURFACE'),
      'misplaced handle on dynamic prop must still fail GRIP_OFF_SURFACE',
    );
    auto.userData.nx.anchors = origAnchors;

    // 22b. Multi-street auditGullies transforms to world coordinates (translated streets pass; misplaced grate fails).
    const pRoot = new T.Group();
    buildStreet(K, pRoot, STREETS[0], -2.2);
    const st2 = buildStreet(K, pRoot, STREETS[1], 2.2);
    check(auditGullies(pRoot).ok, 'two translated streets must pass auditGullies');
    const g2 = st2.children.find((c) => c.userData?.nxGully);
    g2.userData.nxGully.at[0] += 0.6;
    check(
      auditGullies(pRoot).violations.some((v) => v.code === 'GRATE_MISSED'),
      'misplaced grate on translated street 2 must still fail GRATE_MISSED',
    );

    // 22c. auditAppearances: ccMatte hides bottom-band jumps, animated/flame tags skip intentional flicker,
    //      opaque sibling mesh hides occluded interior part; visible equivalents still fail.
    const camSpec = { azimuth: 0, elevation: 0, target: [0, 1.0, 0], halfHeight: 1.0, distance: 10, near: 0.5, far: 30 };
    const mRoot = new T.Group();
    const box = new T.Mesh(new T.BoxGeometry(0.15, 0.15, 0.15), new T.MeshStandardMaterial());
    box.name = 'Mover';
    mRoot.add(box);
    const fakeDirector = { state: { ccMatte: 1, pureCard: false, dip: 0 } };
    const rMatteHidden = auditAppearances({
      root: mRoot,
      camera: camSpec,
      width: 640,
      height: 360,
      frames: 12,
      loop: false,
      director: fakeDirector,
      watch: { Mover: box },
      evalFrame: (f) => { box.position.set(f >= 6 ? 0.3 : 0, 0.15, 0); },
    });
    check(rMatteHidden.ok, `jump behind opaque ccMatte must pass (got ${JSON.stringify(rMatteHidden.violations)})`);
    const rMatteShown = auditAppearances({
      root: mRoot,
      camera: camSpec,
      width: 640,
      height: 360,
      frames: 12,
      loop: false,
      director: fakeDirector,
      watch: { Mover: box },
      evalFrame: (f) => { box.position.set(f >= 6 ? 0.3 : 0, 1.0, 0); },
    });
    check(!rMatteShown.ok && rMatteShown.violations.some((v) => v.code === 'PART_JUMPS_IN_VIEW' || v.code === 'JUMPS_IN_VIEW'), 'same jump above ccMatte must fail');

    const fRoot = new T.Group();
    const holder = new T.Group();
    const basePart = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0.2), new T.MeshStandardMaterial());
    const flamePart = new T.Mesh(new T.BoxGeometry(0.05, 0.08, 0.05), new T.MeshStandardMaterial());
    flamePart.position.set(0, 0.18, 0);
    flamePart.userData.nxOpen = 'flame';
    holder.add(basePart, flamePart);
    holder.position.set(0, 1.0, 0);
    fRoot.add(holder);
    const rFlame = auditAppearances({
      root: fRoot,
      camera: camSpec,
      width: 640,
      height: 360,
      frames: 8,
      loop: false,
      watch: { Lamp: holder },
      evalFrame: (f) => { flamePart.scale.set(1, 0.7 + 0.6 * (f % 2), 1); },
    });
    check(rFlame.ok, `flickering nxOpen=flame part must pass auditAppearances (got ${JSON.stringify(rFlame.violations)})`);
    flamePart.userData.nxOpen = undefined;
    const rUntagged = auditAppearances({
      root: fRoot,
      camera: camSpec,
      width: 640,
      height: 360,
      frames: 8,
      loop: false,
      watch: { Lamp: holder },
      evalFrame: (f) => { flamePart.scale.set(1, 0.7 + 0.6 * (f % 2), 1); },
    });
    check(!rUntagged.ok && rUntagged.violations.some((v) => v.code === 'RESIZES_IN_VIEW'), 'same flicker without flame/animated tag must fail RESIZES_IN_VIEW');
  }

  console.log('  open items:');
  for (const line of OPEN_ITEMS) console.log(`    - ${line}`);
}

// ── Part 2: Direct-Call Parity on Three Showcase Demos ───────────────────────

function normKey(f) {
  return JSON.stringify([f.code, f.id, f.frame ?? null, f.until ?? null, f.measured ?? null, f.required ?? null]);
}

function normDirect(gateName, rawList) {
  return rawList.map((raw) => {
    const id =
      (typeof raw.id === 'string' && raw.id) ||
      (Array.isArray(raw.ids) && raw.ids.join(', ')) ||
      (raw.figure ? (raw.side ? `${raw.figure}.${raw.side}` : String(raw.figure)) : null) ||
      (raw.name ? (raw.part ? `${raw.name}.${raw.part}` : String(raw.name)) : null) ||
      raw.mesh ||
      raw.object ||
      gateName;
    const frame = Number.isFinite(raw.frame)
      ? raw.frame
      : Number.isFinite(raw.from)
        ? raw.from
        : Number.isFinite(raw.startFrame)
          ? raw.startFrame
          : null;
    const until = Number.isFinite(raw.until)
      ? raw.until
      : Number.isFinite(raw.endFrame)
        ? raw.endFrame
        : frame;
    const measured =
      raw.measured !== undefined
        ? raw.measured
        : raw.value !== undefined
          ? raw.value
          : raw.code === 'SIGHT_CROSSING' && Number.isFinite(raw.seconds)
            ? raw.seconds
            : raw.depth !== undefined
              ? raw.depth
              : raw.gap !== undefined
                ? raw.gap
                : null;
    const required =
      raw.required !== undefined
        ? raw.required
        : raw.limit !== undefined
          ? raw.limit
          : raw.code === 'SIGHT_CROSSING'
            ? 0.25
            : null;
    return { code: raw.code ?? 'VIOLATION', id, frame, until, measured, required };
  });
}

async function runDirectCallParity() {
  console.log('\n── Part: direct-call parity on three demos (haircut + backgammon + entrances) ──');

  // Compare on three demos that contain real findings when run with exceptions: []
  // (haircut: Barber.right ELBOW_ABDUCTION; backgammon: arms + Table/Stool plausibility; entrances: 1 crossing).
  const cases = [
    { rel: 'showcase/haircut_scene.js', start: 0, end: 240, loop: false },
    { rel: 'showcase/backgammon_scene.js', start: 0, end: 240, loop: false },
    { rel: 'showcase/entrances_scene.js', start: 150, end: 390, loop: false },
  ];

  const parityGateNames = ['motion', 'hands', 'arms', 'appearances', 'crossings', 'spatial', 'plausibility', 'collisions', 'solids', 'transforms', 'purity'];

  for (const c of cases) {
    const mod = await import(pathToFileURL(resolve(REPO_ROOT, c.rel)).href);
    const built = await mod.createScene({ width: 1280, height: 720, fps: 60, bake: false });
    const director = built.director;
    const root = built.root ?? director.scene;
    const figures = {};
    root.traverse((o) => {
      if (o.userData?.figure) figures[o.userData.figure.name] = o.userData.figure;
    });
    const figList = Object.values(figures);
    const frames = Array.from({ length: c.end - c.start }, (_, i) => c.start + i);
    const evalFrame = (f) => { director.evaluate(f); };

    const ownGates = typeof mod.sceneGates === 'function' ? mod.sceneGates(built) : [];
    const gates = [...SCENE_GATES.filter((g) => parityGateNames.includes(g.name)), ...ownGates];

    const report = auditScene(
      {
        root,
        figures,
        camera: director.camera,
        width: 1280,
        height: 720,
        evalFrame,
        frames,
        fps: 60,
        loop: c.loop,
        director,
      },
      { gates, exceptions: [] },
    );

    // Direct calls for every applicable gate (using the exact same active figures & inputs).
    const awaySet = new Set(report.away ?? []);
    const activeFigs = Object.fromEntries(Object.entries(figures).filter(([k]) => !awaySet.has(k)));
    const activeList = Object.values(activeFigs);
    const direct = {};
    restClothes(figList, () => {
      direct.motion = normDirect('motion', auditMotionEnvelope(activeFigs, evalFrame, c.start, c.end - 1, { fps: 60 }).violations);
      direct.hands = normDirect('hands', auditHandFlips(activeFigs, evalFrame, c.start, c.end - 1, { fps: 60, loop: c.loop }).violations);
      const armViols = [];
      for (const fig of activeList) {
        armViols.push(...auditArmPosture(fig, evalFrame, c.start, c.end - 1, { fps: 60 }).violations);
      }
      direct.arms = normDirect('arms', armViols);
    });

    const watch = {};
    for (const [k, f] of Object.entries(activeFigs)) watch[k] = f.root;
    const figRoots = new Set(figList.map((f) => f.root));
    root.traverse((o) => {
      const p = o.userData?.nx?.prop;
      if (!p) return;
      for (let q = o; q; q = q.parent) if (figRoots.has(q)) return;
      const k = p.id || o.name;
      if (k && !watch[k]) watch[k] = o;
    });
    direct.appearances = normDirect(
      'appearances',
      auditAppearances({ root, camera: director.camera, width: 1280, height: 720, evalFrame, frames, fps: 60, loop: c.loop, watch, director }).violations,
    );
    direct.crossings = normDirect(
      'crossings',
      auditSightCrossings({ root, figures: activeFigs, camera: director.camera, width: 1280, height: 720, evalFrame, frames, fps: 60, loop: c.loop }).violations,
    );

    evalFrame(frames[0]);
    direct.spatial = normDirect('spatial', auditSceneSpatial(root).violations);
    direct.plausibility = normDirect('plausibility', auditPhysicalPlausibility(root).violations);
    direct.collisions = normDirect('collisions', auditCollisions(root, { figures: [] }).violations);
    const man = auditManifolds(root);
    direct.solids = [
      ...man.open.map((o) => ({ code: 'OPEN_MANIFOLD', id: o.mesh || 'mesh', frame: null, until: null, measured: o.boundary || o.nonManifold || 1, required: 0 })),
      ...man.inverted.map((o) => ({ code: 'INVERTED_MANIFOLD', id: o.mesh || 'mesh', frame: null, until: null, measured: null, required: null })),
    ];
    const tr = auditTransforms(root);
    direct.transforms = tr.invalid.map((o) => ({ code: 'NON_FINITE_MATRIX', id: o.object || 'object', frame: null, until: null, measured: null, required: null }));
    const sample12 = Array.from({ length: 12 }, (_, i) => frames[Math.floor((i * (frames.length - 1)) / 11)]);
    const pur = auditSeekParity(director, sample12);
    direct.purity = pur.mismatches.map((m) => ({ code: 'SEEK_DIFFERS', id: `${m.order}@${m.frame}`, frame: m.frame, until: m.frame, measured: null, required: null }));

    let totalCompared = 0;
    let totalNonEmpty = 0;
    for (const gName of Object.keys(direct)) {
      const entry = gateByName(report, gName);
      if (entry.state === 'not needed') continue;
      const gotKeys = entry.findings.map(normKey).sort();
      const wantKeys = direct[gName].map(normKey).sort();
      check(
        JSON.stringify(gotKeys) === JSON.stringify(wantKeys),
        `${c.rel} [${gName}] parity mismatch:\n  auditScene: ${JSON.stringify(gotKeys)}\n  direct:     ${JSON.stringify(wantKeys)}`,
      );
      totalCompared++;
      if (wantKeys.length > 0) totalNonEmpty += wantKeys.length;
    }
    console.log(`  ${c.rel} (${frames.length}f): ${totalCompared} gates match direct calls field-by-field (${totalNonEmpty} real findings matched)`);
  }
}

// ── Part 3: Planted Faults on gate_scene.js + Remove-One-Gate-At-A-Time ─────

const STATIC_ONLY_GATES = new Set([
  'spatial', 'borders', 'plausibility', 'frame', 'collisions', 'solids', 'transforms',
  'connections', 'paving', 'kerbs', 'gullies', 'streetscape', 'lighting', 'signs', 'mirrors',
  'hair', 'footwear',
]);

const FULL_LOOP_FAULTS = new Set(['arms', 'talk', 'life']);
const LOCAL_WINDOW_FRAMES = Object.freeze(Array.from({ length: 48 }, (_, i) => 48 + i));
const PURITY_WINDOW_FRAMES = Object.freeze(Array.from({ length: 12 }, (_, i) => i));

function faultInputOf(scene, item) {
  if (STATIC_ONLY_GATES.has(item.gate)) {
    return { ...gateInputOf(scene, { frames: [0], loop: false }), talk: null, life: null };
  }
  if (item.gate === 'purity') {
    return { ...gateInputOf(scene, { frames: PURITY_WINDOW_FRAMES, loop: false }), talk: null, life: null };
  }
  if (FULL_LOOP_FAULTS.has(item.fault)) {
    return gateInputOf(scene);
  }
  // Localised faults around frame 60 (motion, hands, bodies_self, bodies_thing, appearances, crossings 60..86).
  return { ...gateInputOf(scene, { frames: LOCAL_WINDOW_FRAMES, loop: false }), talk: null, life: null };
}

async function runPlantedAndRemoveOne() {
  console.log('\n── Part: gate_scene.js clean, 3-fault scene, 27 planted faults, remove-one-gate ──');

  // 1. Clean gate_scene: all 26 gates run and report clean.
  const cleanScene = createGateScene();
  const cleanReport = auditScene(gateInputOf(cleanScene));
  check(cleanReport.ok, `clean gate_scene must be ok (got ${JSON.stringify(cleanReport.violations.map((v) => v.gate + '/' + v.code))})`);
  check(cleanReport.gates.length === 26, 'clean gate_scene must report all 26 gates');
  for (const g of cleanReport.gates) {
    check(g.state === 'clean', `clean gate_scene gate "${g.name}" must be clean (got ${g.state}: ${g.why})`);
  }
  console.log(`  clean gate_scene (${cleanScene.totalFrames}f): 26/26 clean in ${(cleanReport.ms / 1000).toFixed(2)} s (posing ${(cleanReport.posing / 1000).toFixed(2)} s)`);

  // 2. Three-fault combined scene (arms + connections + signs).
  const triScene = createGateScene({ fault: ['arms', 'connections', 'signs'] });
  const triReport = auditScene(gateInputOf(triScene));
  check(!triReport.ok, '3-fault gate_scene must fail');
  const triFound = triReport.gates.filter((g) => g.state === 'found').map((g) => g.name).sort();
  check(
    JSON.stringify(triFound) === JSON.stringify(['arms', 'connections', 'signs']),
    `3-fault scene must flag exactly arms, connections, signs (got ${JSON.stringify(triFound)})`,
  );
  check(triReport.gates.filter((g) => g.state === 'blind').length === 0, '3-fault scene must have 0 blind gates');

  // 3. All 27 planted faults with full SCENE_GATES.
  //    Also record every other gate that caught each fault, and prove removing the named gate turns the check red.
  const removedTested = new Set();

  for (const item of GATE_FAULTS) {
    const s = createGateScene({ fault: item.fault });
    const input = faultInputOf(s, item);

    // Run full SCENE_GATES.
    const full = auditScene(input, { gates: SCENE_GATES });
    check(!full.ok, `planted fault "${item.fault}" must fail auditScene`);
    const ownHit = full.violations.find((v) => v.gate === item.gate && matchesCode(v.code, item.code));
    check(
      Boolean(ownHit),
      `planted fault "${item.fault}" must be caught by "${item.gate}" with ${item.code} (got ${JSON.stringify(full.violations.map((v) => `${v.gate}/${v.code}`))})`,
    );
    const others = [...new Set(full.violations.filter((v) => v.gate !== item.gate).map((v) => `${v.gate}/${v.code}`))];
    console.log(
      `  planted ${item.fault.padEnd(13)} -> ${item.gate.padEnd(12)} ${ownHit.code.padEnd(22)}` +
        (others.length ? ` (also: ${others.join(', ')})` : ''),
    );

    // Take each gate in SCENE_GATES out once: removing `item.gate` must fail to catch `(item.gate, item.code)`.
    if (!removedTested.has(item.gate)) {
      removedTested.add(item.gate);
      const withoutGate = SCENE_GATES.filter((g) => g.name !== item.gate);
      const s2 = createGateScene({ fault: item.fault });
      const input2 = faultInputOf(s2, item);
      const rWithout = auditScene(input2, { gates: withoutGate });
      const caughtWithout = rWithout.violations.some((v) => v.gate === item.gate && matchesCode(v.code, item.code));
      check(!caughtWithout, `removing "${item.gate}" from SCENE_GATES must fail to produce ${item.gate}/${item.code}`);
      // When no other gate caught the fault, removing the gate must flip `rWithout.ok` back to true!
      if (others.length === 0) {
        check(rWithout.ok, `removing sole detector "${item.gate}" for "${item.fault}" must leave report ok=true (got ${JSON.stringify(rWithout.violations.map((v) => v.gate + '/' + v.code))})`);
      }
    }
  }

  check(
    removedTested.size === SCENE_GATES.length,
    `remove-one-gate must cover all ${SCENE_GATES.length} gates (covered ${removedTested.size})`,
  );
  console.log(`  remove-one-gate: all ${removedTested.size}/${SCENE_GATES.length} gates verified`);
}

// ── Parts 4..17: All 14 Showcase Scenes ──────────────────────────────────────

// `bodies` is omitted on showcase demos while demo pose overlaps remain open (and tested on gate_scene.js above).
const DEMO_GATES = Object.freeze(SCENE_GATES.filter((g) => g.name !== 'bodies'));

const SHOWCASE_SPECS = Object.freeze([
  { rel: 'showcase/talking_scene.js', mode: 'clean' },
  { rel: 'showcase/sweeping_scene.js', mode: 'clean', ownGate: 'sweep' },
  { rel: 'showcase/haircut_scene.js', mode: 'clean', ownGate: 'haircut' },
  { rel: 'showcase/backgammon_scene.js', mode: 'clean', ownGate: 'backgammon' },
  { rel: 'showcase/ball_play_scene.js', mode: 'clean', ownGate: 'ball_play' },
  { rel: 'showcase/turning_scene.js', mode: 'clean', ownGate: 'foot_steps' },
  { rel: 'showcase/daily_life_scene.js', mode: 'clean' },
  { rel: 'showcase/entrances_scene.js', mode: 'clean' },
  // `bodies` omitted on showcase_scene (`world_grove`) until the 3 resting forearm-in-shirt overlaps (14 mm) are cured.
  { rel: 'showcase/showcase_scene.js', mode: 'showcase_multiworld' },
  { rel: 'showcase/mirror_scene.js', mode: 'clean', frames: [0], loop: false },
  { rel: 'showcase/paving_sheet.js', mode: 'clean', frames: [0], loop: false },
  { rel: 'showcase/sign_sheet.js', mode: 'clean', frames: [0], loop: false },
  { rel: 'showcase/hair_sheet.js', mode: 'clean', frames: [0], loop: false },
  // `bodies` omitted on footwear_sheet until the 44 resting forearm-in-shirt overlaps (14 mm) are cured.
  { rel: 'showcase/footwear_sheet.js', mode: 'clean', frames: [0], loop: false, expectedAccepted: 66 },
]);

async function runShowcaseSpec(spec) {
  console.log(`\n── Part: ${spec.rel} (bodies omitted on demos; tested on gate_scene.js) ──`);
  const sceneAbs = resolve(REPO_ROOT, spec.rel);
  const baseCtx = {
    scene: sceneAbs,
    gates: DEMO_GATES,
    timeoutMs: 15 * 60_000, // a whole film on a slow machine; hanging scenes are tested above with short limits
    ...(spec.frames ? { frames: spec.frames } : {}),
    ...(spec.loop !== undefined ? { loop: spec.loop } : {}),
    ...(spec.width ? { width: spec.width, height: spec.height } : {}),
    ...(spec.exceptions ? { exceptions: spec.exceptions } : {}),
  };

  const report = await runSceneGate(baseCtx, { allowDefaultRange: true });
  const worlds = report.worlds ?? [{ world: spec.rel, frames: report.checked?.frames ?? 0, ...report }];

  for (const w of worlds) {
    const blinds = (w.gates ?? []).filter((g) => g.state === 'blind');
    check(blinds.length === 0, `${spec.rel} [${w.world}] must have 0 blind gates (got ${blinds.map((b) => `${b.name}:${b.why}`).join('; ')})`);
    const counts = { clean: 0, found: 0, blind: 0, 'not needed': 0 };
    for (const g of w.gates ?? []) counts[g.state]++;
    console.log(
      `  ${spec.rel} [${w.world}] ${w.frames}f: ${counts.clean} clean, ${counts.found} found, ${counts.blind} blind, ${counts['not needed']} not needed` +
        ` | ${(w.ms / 1000).toFixed(2)} s (posing ${(w.posing / 1000).toFixed(2)} s)` +
        (w.accepted?.length ? ` | ${w.accepted.length} accepted` : '') +
        (spec.note ? ` | ${spec.note}` : ''),
    );
  }

  if (spec.ownGate) {
    const og = gateByName(report, spec.ownGate);
    check(og.state === 'clean', `${spec.rel} own gate "${spec.ownGate}" must run and be clean (got ${og.state}: ${og.why})`);
    check(og.posing > 0, `${spec.rel} own gate "${spec.ownGate}" must time posing via input.pose (got posing=${og.posing})`);
  }

  if (spec.mode === 'clean') {
    check(
      report.ok,
      `${spec.rel} must be clean apart from its exceptions (got ${JSON.stringify(report.violations.map((v) => `${v.gate}/${v.code} ${v.id}: ${v.message}`))})`,
    );
    if (spec.expectedAccepted != null) {
      check(report.accepted.length === spec.expectedAccepted, `${spec.rel} expected ${spec.expectedAccepted} accepted (got ${report.accepted.length})`);
    }
  } else if (spec.mode === 'showcase_multiworld') {
    check(
      report.ok,
      `showcase_scene must be clean apart from its 3 exceptions (got ${JSON.stringify(report.violations.map((v) => `${v.gate}/${v.code} ${v.id}: ${v.message}`))})`,
    );
    check(report.accepted.length === 3, `showcase_scene must accept GasLamp, Bookcase, and ChevalMirror.glass at 720p (got ${report.accepted.length})`);
    const study = worlds.find((w) => w.world === 'world_study');
    const grove = worlds.find((w) => w.world === 'world_grove');
    check(Boolean(study) && Boolean(grove), 'showcase_scene must run both world_study and world_grove');
    check(gateByName(study, 'frame').why === null, 'showcase_scene exports captions=true so frame gate must check caption strip');
    check(gateByName(study, 'frame').state === 'clean', 'showcase_scene world_study frame gate must be clean');
    check(gateByName(grove, 'frame').state === 'clean', 'showcase_scene world_grove frame gate must be clean');
    check(gateByName(grove, 'mirrors').state === 'clean', 'showcase_scene world_grove mirrors must be clean with 720p exception');
  }
}

// ── Runner & --part i/n Dispatch ─────────────────────────────────────────────

const PARTS = [
  { name: 'core_faults_and_contract', fn: runCoreFaultsAndContract },
  { name: 'direct_call_parity', fn: runDirectCallParity },
  { name: 'gate_scene_planted_and_remove_one', fn: runPlantedAndRemoveOne },
  ...SHOWCASE_SPECS.map((spec) => ({ name: spec.rel, fn: () => runShowcaseSpec(spec) })),
];

function parsePart(raw) {
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(raw);
  if (!m) throw new RangeError(`Invalid --part "${raw}": expected i/n (1-indexed)`);
  const index = Number(m[1]);
  const total = Number(m[2]);
  if (index > total) throw new RangeError(`Invalid --part "${raw}": index exceeds total`);
  return { index, total };
}

const { values } = parseArgs({
  options: {
    part: { type: 'string' },
    list: { type: 'boolean', default: false },
  },
});

if (values.list) {
  PARTS.forEach((p, i) => console.log(`${i + 1}/${PARTS.length} ${p.name}`));
  process.exit(0);
}

const part = values.part ? parsePart(values.part) : null;
const selected = part
  ? PARTS.filter((_, i) => (i % part.total) + 1 === part.index)
  : PARTS;

for (const p of selected) {
  await p.fn();
}

console.log(`\nPASS test_scene_gates (${selected.length}/${PARTS.length} parts, ${checks} checks)`);
