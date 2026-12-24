#!/usr/bin/env node
/**
 * NEngine Motion Blur (`shutter`) Unit & Contract Suite (F2b, pure Node, no browser)
 *
 * Verifies through `proveAudit()` and `withChecked()`:
 *   1. `shutter: 0` (default) leaves `director.evaluate(frame)` and `renderFrame(frame)`
 *      on the exact existing integer-frame path.
 *   2. Option validation: `shutter` outside `[0, 1]` or non-finite throws `RangeError`;
 *      `shutter > 0` with `samples` other than `8` or `16` throws `RangeError` before
 *      allocating `WebGLRenderer`; CLI rejects empty `--shutter ""`.
 *   3. `director.evaluate(frame, { moment })` & `shutterWindow()`:
 *      - looped films wrap frame 0 negative moments from the end seamlessly;
 *      - non-looped films open one-sided from 0 (`[0, shutter]`) and close one-sided at
 *        the last frame (`[end - 1 - shutter, end - 1]`);
 *      - scene changes and hard camera cuts never mix two shots.
 *   4. Pass-loop shadows, mirrors, and `softShadows`:
 *      - `softShadows` stays jittered even when every pass redraws shadows with no mirror;
 *      - a mirror turned away from the camera never falsely marks shadows redrawn or
 *        corrupts `softBase`.
 *   5. Step appearance/disappearance (`visible = frame >= 30`): all shutter passes sample
 *      only the sub-interval matching whole-frame visibility (no 50% ghost).
 *   6. Startup check probes EVERY distinct world (including world #6+) and rejects rigid
 *      60 fps stepped gaits (`Math.floor` / `Math.round`), naming both world and figure.
 *   7. Capture manifest & worker forwarding (`buildCapturePictureOptions`,
 *      `buildCaptureExtraArgs`, `computeCaptureManifest`, `captureSharded`, `capture.html`).
 *   8. Planted faults caught via `proveAudit()`.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as T from 'three';
import {
  createRenderPipeline,
  normalizeShutterOption,
  shutterMoment,
} from '../src/core/render_pipeline.js';
import {
  ROOM_CAM,
  composeLighting,
  createAtelier,
  createDirector,
  createLightingRig,
  createTheme,
} from '../src/core/index.js';
import { createFigure } from '../src/characters/index.js';
import {
  buildCaptureExtraArgs,
  buildCapturePictureOptions,
  computeCaptureManifest,
} from '../src/capture/capture_sharded.mjs';
import { proveAudit, withChecked } from '../src/validation/proof.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let checks = 0;
const ok = (cond, msg) => {
  checks++;
  assert.ok(cond, msg);
};
const eq = (a, b, msg) => {
  checks++;
  assert.equal(a, b, msg);
};
const near = (a, b, tol, msg) => {
  checks++;
  assert.ok(Math.abs(a - b) <= tol, `${msg} (got ${a}, expected ${b} ± ${tol})`);
};

function makeTwoWorldDirector({
  brokenWorld = false,
  withMirror = false,
  mirrorNormal = [0, 0, 1],
  softShadows = true,
  loop = false,
  stepAppearAt = null,
} = {}) {
  const theme = createTheme('night_study');
  const seen = { worldA: [], worldB: [] };

  const rootA = new T.Group();
  rootA.name = 'world_alpha';
  const boxA = new T.Mesh(new T.BoxGeometry(0.4, 0.4, 0.4), new T.MeshStandardMaterial({ color: 0xaa6644 }));
  boxA.name = 'boxA';
  boxA.castShadow = true;
  rootA.add(boxA);

  let stepBox = null;
  if (stepAppearAt !== null) {
    stepBox = new T.Mesh(new T.BoxGeometry(0.3, 0.3, 0.3), new T.MeshStandardMaterial({ color: 0xcc3322 }));
    stepBox.name = 'stepBox';
    stepBox.position.set(0, 0.5, 0);
    rootA.add(stepBox);
  }

  let mirrorGlass = null;
  if (withMirror) {
    mirrorGlass = new T.Mesh(new T.PlaneGeometry(0.6, 0.8), new T.MeshStandardMaterial({ color: 0x8899aa }));
    mirrorGlass.position.set(0, 0.8, -0.5);
    mirrorGlass.userData.nxMirror = { normal: mirrorNormal };
    rootA.add(mirrorGlass);
  }

  const rootB = new T.Group();
  rootB.name = 'world_beta';
  const boxB = new T.Mesh(new T.BoxGeometry(0.4, 0.4, 0.4), new T.MeshStandardMaterial({ color: 0x4466aa }));
  boxB.name = 'boxB';
  boxB.castShadow = true;
  rootB.add(boxB);

  const lightA = composeLighting('archivalDaylight', { shadowSpan: 6 });
  const lightB = composeLighting('nightStudyWarmHearth', { shadowSpan: 6 });
  const camA1 = { target: [0, 0.5, 0], azimuth: 0, elevation: 0, halfHeight: 1.2, distance: 12, near: 0.5, far: 40 };
  const camA2 = { target: [1, 0.5, 0], azimuth: 45, elevation: 22, halfHeight: 0.9, distance: 12, near: 0.5, far: 40 };
  const camB = { target: [0, 0.5, 0], azimuth: -30, elevation: 18, halfHeight: 1.4, distance: 12, near: 0.5, far: 40 };

  const worldA = {
    name: 'world_alpha',
    root: rootA,
    mirrors: mirrorGlass ? [mirrorGlass] : [],
    update(ctx) {
      seen.worldA.push({ frame: ctx.frame, fLocal: ctx.fLocal, tLocal: ctx.tLocal, stepVisible: stepBox ? stepBox.visible : null });
      boxA.position.x = ctx.frame * 0.05;
      if (stepBox) {
        stepBox.visible = ctx.frame >= stepAppearAt;
        seen.worldA[seen.worldA.length - 1].stepVisible = stepBox.visible;
      }
    },
    lighting: () => lightA,
  };
  const worldB = {
    name: 'world_beta',
    root: rootB,
    mirrors: [],
    update(ctx) {
      if (brokenWorld && !Number.isInteger(ctx.frame)) {
        throw new Error(`Integer frame required, got ${ctx.frame}`);
      }
      seen.worldB.push({ frame: ctx.frame, fLocal: ctx.fLocal, tLocal: ctx.tLocal });
      boxB.position.x = -ctx.fLocal * 0.04;
    },
    lighting: () => lightB,
  };

  const segments = loop
    ? [
        {
          world: 'world_alpha',
          start: 0,
          end: 60,
          loop: true,
          shots: [{ ...ROOM_CAM.hold(camA1), start: 0, end: 60 }],
        },
      ]
    : [
        {
          world: 'world_alpha',
          start: 0,
          end: 60,
          shots: [
            { ...ROOM_CAM.hold(camA1), start: 0, end: 30 },
            { ...ROOM_CAM.hold(camA2), start: 30, end: 60, transition: 'cut' },
          ],
        },
        {
          world: 'world_beta',
          start: 60,
          end: 120,
          transition: 'cut',
          shots: [{ ...ROOM_CAM.hold(camB), start: 60, end: 120 }],
        },
      ];

  const director = createDirector({
    theme,
    width: 640,
    height: 480,
    fps: 60,
    worlds: loop ? [worldA] : [worldA, worldB],
    segments,
    cards: loop ? [] : [{ type: 'dateline', startFrame: 10, endFrame: 50, place: 'Stage', date: 'Test' }],
    lighting: { softShadows },
    loop,
  });

  return { director, seen, boxA, boxB, stepBox, mirrorGlass };
}

function makeMockRenderer(width = 640, height = 480, { invokeUpdateMatrices = false } = {}) {
  const shadowRenderCalls = [];
  const sceneRenderCalls = [];
  const mirrorRenderCalls = [];
  const shadowMatrixAtSceneRender = [];
  const shadowMap = {
    enabled: false,
    type: null,
    autoUpdate: true,
    needsUpdate: false,
  };
  let activeTarget = null;
  function simulateShadowRedraw(scene) {
    if (!shadowMap.needsUpdate) return;
    const lights = [];
    scene?.traverse?.((o) => { if (o.isLight && o.castShadow) lights.push(o); });
    shadowRenderCalls.push({ count: lights.length });
    for (const l of lights) {
      if (!l.shadow) continue;
      if (invokeUpdateMatrices && typeof l.shadow.updateMatrices === 'function') {
        l.shadow.updateMatrices(l);
      } else {
        l.shadow.matrix.makeTranslation(shadowRenderCalls.length, 0, 0);
      }
    }
    shadowMap.needsUpdate = false;
  }
  const renderer = {
    domElement: { width, height },
    capabilities: { isWebGL2: true, maxSamples: 4 },
    shadowMap,
    info: { autoReset: true, render: { calls: 1, triangles: 12 }, programs: [], reset() {} },
    autoClear: true,
    clippingPlanes: [],
    setPixelRatio() {},
    setSize() {},
    setOpaqueSort() {},
    setRenderTarget(t) { activeTarget = t; },
    setClearColor() {},
    clear() {},
    render(scene, cam) {
      if (renderer.clippingPlanes.length > 0) {
        simulateShadowRedraw(scene);
        mirrorRenderCalls.push({ target: activeTarget, cam });
        return;
      }
      if (scene?.name === '' && scene.children?.[0]?.material?.isShaderMaterial) return;
      simulateShadowRedraw(scene);
      let keyLight = null;
      scene?.traverse?.((o) => { if (o.isDirectionalLight && o.castShadow && !keyLight) keyLight = o; });
      if (keyLight) shadowMatrixAtSceneRender.push([...keyLight.shadow.matrix.elements]);
      sceneRenderCalls.push({ target: activeTarget });
    },
    dispose() {},
  };
  return { renderer, shadowRenderCalls, sceneRenderCalls, mirrorRenderCalls, shadowMatrixAtSceneRender };
}

// ---------------------------------------------------------------------------
// 1. Shutter option validation, early sample-count refusal & CLI empty-string guard
// ---------------------------------------------------------------------------
{
  eq(normalizeShutterOption(undefined), 0, 'undefined shutter defaults to 0');
  eq(normalizeShutterOption(null), 0, 'null shutter defaults to 0');
  eq(normalizeShutterOption(0), 0, '0 shutter returns 0');
  eq(normalizeShutterOption(0.5), 0.5, '0.5 shutter accepted');
  eq(normalizeShutterOption(1), 1, '1.0 shutter accepted');

  for (const bad of [-0.1, 1.1, NaN, Infinity, '0.5', '', {}]) {
    let threw = false;
    try {
      normalizeShutterOption(bad);
    } catch (e) {
      threw = e instanceof RangeError;
    }
    ok(threw, `normalizeShutterOption rejects ${JSON.stringify(bad)} with RangeError`);
  }

  // Must reject invalid sample counts BEFORE allocating WebGLRenderer (no explicit renderer in Node)
  const { director } = makeTwoWorldDirector();
  for (const badSamples of [0, 1, 4, 5, 12, NaN, '8']) {
    let err = null;
    try {
      createRenderPipeline({ director, width: 320, height: 240, samples: badSamples, shutter: 0.5 });
    } catch (e) {
      err = e;
    }
    ok(err instanceof RangeError, `shutter=0.5 with samples=${JSON.stringify(badSamples)} throws RangeError before WebGLRenderer (got ${err})`);
  }

  // CLI must reject empty `--shutter ""` instead of silently parsing Number("") === 0 (Repair #9)
  const cliRes = spawnSync(process.execPath, [
    path.join(ROOT, 'src/capture/capture_sharded.mjs'),
    '--scene', path.join(ROOT, 'showcase/talking_scene.js'),
    '--stills-only', '--frames', '0', '--dir', os.tmpdir(),
    '--samples', '8', '--shutter', '', '--force',
  ], { encoding: 'utf8' });
  ok(cliRes.status !== 0 && /RangeError|shutter/i.test(cliRes.stderr), `CLI --shutter "" rejected cleanly (status=${cliRes.status})`);
}

// ---------------------------------------------------------------------------
// 2. director.evaluate(frame, { moment }) & shutterWindow() — loops, non-loops, cuts (Repair #7)
// ---------------------------------------------------------------------------
{
  const { director, boxA } = makeTwoWorldDirector({ loop: false });

  // Without moment: exact rounding as before
  const st0 = director.evaluate(10.4);
  eq(st0.frame, 10, 'without moment, evaluate rounds frameRaw');
  eq(st0.ctx.frame, 10, 'without moment, ctx.frame is integer');

  // Interior frame: centered shutter window
  const wMid = director.shutterWindow(15, 0.5);
  near(wMid.start, 14.75, 1e-12, 'interior frame shutter starts at frame - shutter/2');
  near(wMid.end, 15.25, 1e-12, 'interior frame shutter ends at frame + shutter/2');

  // Non-looped frame 0: one-sided open from 0 on ([0, 0.5])
  const w0 = director.shutterWindow(0, 0.5);
  eq(w0.start, 0, 'non-loop frame 0 shutter starts at 0');
  near(w0.end, 0.5, 1e-12, 'non-loop frame 0 shutter opens one-sided to 0.5');

  // Non-looped last frame before cut (59) and first frame after cut (60)
  const w59 = director.shutterWindow(59, 0.5);
  near(w59.start, 58.5, 1e-12, 'frame 59 before segment cut closes one-sided from 58.5');
  eq(w59.end, 59, 'frame 59 before segment cut never crosses into frame 60');
  const w60 = director.shutterWindow(60, 0.5);
  eq(w60.start, 60, 'frame 60 after segment cut opens one-sided at 60');
  near(w60.end, 60.5, 1e-12, 'frame 60 after segment cut spans [60, 60.5]');

  // Hard intra-world camera cut at 29 -> 30: never mixes two shots
  const w29 = director.shutterWindow(29, 0.5);
  near(w29.start, 28.5, 1e-12, 'frame 29 before hard camera cut stays in shot 0');
  eq(w29.end, 29, 'frame 29 never enters shot 1');
  const w30 = director.shutterWindow(30, 0.5);
  eq(w30.start, 30, 'frame 30 after hard camera cut starts at 30');
  near(w30.end, 30.5, 1e-12, 'frame 30 opens one-sided to 30.5');

  const afterShotCut = director.evaluate(30, { moment: -0.25 });
  eq(afterShotCut.camSpec.target[0], 1, 'hard shot cut at frame 30 never bleeds previous shot camera');
  eq(afterShotCut.ctx.frame, 30, 'hard shot cut clamps negative moment to shot.start');

  // Interior fractional pose
  const stM = director.evaluate(20, { moment: -0.25 });
  eq(stM.frame, 20, 'state.frame stays whole frame');
  near(stM.ctx.frame, 19.75, 1e-12, 'ctx.frame uses frame + moment');
  near(boxA.position.x, 19.75 * 0.05, 1e-12, 'world.update received fractional frame');

  // Looped film (loop: true): frame 0 wraps negative moments from end of film seamlessly
  const looped = makeTwoWorldDirector({ loop: true });
  const wl0 = looped.director.shutterWindow(0, 0.5);
  near(wl0.start, -0.25, 1e-12, 'looped frame 0 shutter starts at -0.25');
  near(wl0.end, 0.25, 1e-12, 'looped frame 0 shutter ends at +0.25');
  eq(wl0.wraps, true, 'looped frame 0 marks wraps=true');
  const wrappedNeg = looped.director.evaluate(0, { moment: -0.25 });
  near(wrappedNeg.ctx.frame, 59.75, 1e-12, 'looped frame 0 moment -0.25 wraps to 59.75');
  const wrappedPos = looped.director.evaluate(59, { moment: 0.25 });
  near(wrappedPos.ctx.frame, 59.25, 1e-12, 'looped frame 59 moment +0.25 stays inside [0, 60)');

  // Multi-shot looped segment with hard cut across the join (`joinCut`, kills M27): must NOT wrap
  const theme = createTheme('night_study');
  const jcRoot = new T.Group();
  const jcLight = composeLighting('archivalDaylight', { shadowSpan: 6 });
  const jcCam1 = { target: [0, 0.5, 0], azimuth: 0, elevation: 15, halfHeight: 1.2, distance: 12, near: 0.5, far: 40 };
  const jcCam2 = { target: [2, 0.5, 0], azimuth: 40, elevation: 20, halfHeight: 1.0, distance: 12, near: 0.5, far: 40 };
  const dirJoinCut = createDirector({
    theme,
    width: 320,
    height: 240,
    fps: 60,
    loop: true,
    worlds: [{ name: 'jc', root: jcRoot, update() {}, lighting: () => jcLight }],
    segments: [{
      world: 'jc',
      start: 0,
      end: 60,
      loop: true,
      shots: [
        { ...ROOM_CAM.hold(jcCam1), start: 0, end: 30 },
        { ...ROOM_CAM.hold(jcCam2), start: 30, end: 60, transition: 'cut' },
      ],
    }],
  });
  const wJc0 = dirJoinCut.shutterWindow(0, 0.5);
  eq(wJc0.wraps, false, 'multi-shot loop with hard joinCut must not wrap across join (M27)');
  eq(wJc0.start, 0, 'joinCut frame 0 opens one-sided at 0');
  near(wJc0.end, 0.5, 1e-12, 'joinCut frame 0 ends at 0.5');
}

// ---------------------------------------------------------------------------
// 3. Repair #5 (softShadows stays jittered without mirror) & Repair #6 (turned-away mirror)
// ---------------------------------------------------------------------------
{
  // Repair #5: moving scene with NO mirror, softShadows=true, real shadow.updateMatrices invoked every pass
  const noMirror = makeTwoWorldDirector({ withMirror: false, softShadows: true });
  const mock5 = makeMockRenderer(640, 480, { invokeUpdateMatrices: true });
  const pipe5 = createRenderPipeline({ director: noMirror.director, width: 640, height: 480, samples: 8, shutter: 0.5, renderer: mock5.renderer });
  mock5.shadowRenderCalls.length = 0;
  mock5.shadowMatrixAtSceneRender.length = 0;
  pipe5.renderFrame(15);
  eq(mock5.shadowRenderCalls.length, 8, 'no-mirror moving frame redraws shadows on all 8 passes');
  // Every pass k=1..7 must receive a DIFFERENT jittered shadow.matrix (not collapsed to un-jittered pass 0!)
  const baseMat = mock5.shadowMatrixAtSceneRender[0];
  let jitteredCount = 0;
  for (let k = 1; k < 8; k++) {
    const m = mock5.shadowMatrixAtSceneRender[k];
    const delta = Math.abs(m[12] - baseMat[12]) + Math.abs(m[13] - baseMat[13]);
    if (delta > 1e-6) jitteredCount++;
  }
  eq(jitteredCount, 7, 'all 7 non-zero passes receive live soft-shadow jitter despite per-pass shadow redraws');
  // Restored shadow.matrix after renderFrame matches un-jittered base (not stuck jittered!)
  const restored = noMirror.director.rig.key.shadow.matrix.elements;
  const restoredDiffFromPass0 = Math.abs(restored[12] - baseMat[12]) + Math.abs(restored[13] - baseMat[13]);
  ok(restoredDiffFromPass0 < 1e-6, 'shadow.matrix restored to un-jittered softBase after renderFrame');
  pipe5.dispose();

  // Repair #6 + M25: mirror facing AWAY from camera (`normal: [0, 0, -1]`) must NOT mark shadows redrawn or corrupt softBase
  const awayMirror = makeTwoWorldDirector({ withMirror: true, mirrorNormal: [0, 0, -1], softShadows: true });
  const mock6 = makeMockRenderer(640, 480, { invokeUpdateMatrices: false });
  let preSceneRebases = 0;
  let sceneRenderSeen = 0;
  const origJitter6 = awayMirror.director.rig.jitterShadows;
  awayMirror.director.rig.jitterShadows = (pass, count, opts) => {
    if (opts?.ifUnrebased && sceneRenderSeen === 0) preSceneRebases++;
    return origJitter6(pass, count, opts);
  };
  const origRender6 = mock6.renderer.render.bind(mock6.renderer);
  mock6.renderer.render = (sc, cam) => {
    if (sc === awayMirror.director.scene && mock6.renderer.clippingPlanes.length === 0) sceneRenderSeen++;
    return origRender6(sc, cam);
  };
  const pipe6 = createRenderPipeline({ director: awayMirror.director, width: 640, height: 480, samples: 8, shutter: 0.5, renderer: mock6.renderer });
  mock6.shadowRenderCalls.length = 0;
  mock6.mirrorRenderCalls.length = 0;
  preSceneRebases = 0;
  sceneRenderSeen = 0;
  pipe6.renderFrame(15);
  eq(mock6.mirrorRenderCalls.length, 0, 'turned-away mirror skips rendering');
  eq(preSceneRebases, 0, 'turned-away mirror never triggers mirrorDrewShadow rebase before main render (M25)');
  eq(mock6.shadowRenderCalls.length, 8, 'main scene redrew shadows on all 8 passes');
  eq(awayMirror.director.rig.key.shadow.matrix.elements[12], 8, 'turned-away mirror leaves softBase rebased to pass 8 (not stale 7)');
  pipe6.dispose();

  // Facing mirror + softShadows + moving frame: mirror redraws per pass, softBase restored to pass 8
  const facing = makeTwoWorldDirector({ withMirror: true, mirrorNormal: [0, 0, 1], softShadows: true });
  const mockF = makeMockRenderer(640, 480, { invokeUpdateMatrices: false });
  const pipeF = createRenderPipeline({ director: facing.director, width: 640, height: 480, samples: 8, shutter: 0.5, renderer: mockF.renderer });
  mockF.shadowRenderCalls.length = 0;
  mockF.mirrorRenderCalls.length = 0;
  pipeF.renderFrame(15);
  eq(mockF.shadowRenderCalls.length, 8, 'facing mirror moving frame redraws shadows 8/8');
  eq(mockF.mirrorRenderCalls.length, 8, 'facing mirror redraws 8/8');
  eq(facing.director.rig.key.shadow.matrix.elements[12], 8, 'facing mirror restores softBase to pass 8');
  pipeF.dispose();
}

// ---------------------------------------------------------------------------
// 4. Step appearance / disappearance cure (no 50% ghost)
// ---------------------------------------------------------------------------
{
  const stepScene = makeTwoWorldDirector({ loop: true, stepAppearAt: 30 });
  const mock = makeMockRenderer();
  const pipe = createRenderPipeline({ director: stepScene.director, width: 640, height: 480, samples: 8, shutter: 0.5, renderer: mock.renderer });
  // Track visibility at the exact moment of each main scene render
  const visAtRender = [];
  const origRender = mock.renderer.render.bind(mock.renderer);
  mock.renderer.render = (sc, cam) => {
    if (sc === stepScene.director.scene) visAtRender.push(stepScene.stepBox.visible);
    return origRender(sc, cam);
  };
  pipe.renderFrame(30);
  eq(visAtRender.length, 8, 'rendered 8 passes at step-appearance frame 30');
  ok(visAtRender.every((v) => v === true), `all 8 passes show step-appearing object solidly (no 50% ghost; got ${JSON.stringify(visAtRender)})`);

  visAtRender.length = 0;
  pipe.renderFrame(29);
  eq(visAtRender.length, 8, 'rendered 8 passes at frame 29 before appearance');
  ok(visAtRender.every((v) => v === false), `all 8 passes keep object hidden at frame 29 (got ${JSON.stringify(visAtRender)})`);
  pipe.dispose();

  // Repair #12 & M26: disappearance right after frame (`<= 30`), double-blink ON/OFF, non-loop f=0 hide at 0.01, 1-axis zero scale
  const theme = createTheme('night_study');
  const light = composeLighting('archivalDaylight', { shadowSpan: 6 });
  const cam = { target: [0, 0.5, 0], azimuth: 0, elevation: 0, halfHeight: 1.2, distance: 12, near: 0.5, far: 40 };
  const runVisCase = (label, frameToRender, loopMode, visFn, expectedVis, scaleAxis = false) => {
    const root = new T.Group();
    const box = new T.Mesh(new T.BoxGeometry(0.3, 0.3, 0.3), new T.MeshStandardMaterial({ color: 0xcc3322 }));
    root.add(box);
    const dir = createDirector({
      theme, width: 320, height: 240, fps: 60, loop: loopMode,
      worlds: [{
        name: label, root, lighting: () => light,
        update(ctx) {
          const on = visFn(ctx.frame);
          if (scaleAxis) box.scale.set(on ? 1 : 0, 1, 1);
          else box.visible = on;
        },
      }],
      segments: [{ world: label, start: 0, end: 60, loop: loopMode, shots: [{ ...ROOM_CAM.hold(cam), start: 0, end: 60 }] }],
    });
    const m = makeMockRenderer(320, 240);
    const seenVis = [];
    const oR = m.renderer.render.bind(m.renderer);
    m.renderer.render = (sc, c) => {
      if (sc === dir.scene) seenVis.push(scaleAxis ? box.scale.x > 0 : box.visible);
      return oR(sc, c);
    };
    const p = createRenderPipeline({ director: dir, width: 320, height: 240, samples: 8, shutter: 0.5, renderer: m.renderer });
    p.renderFrame(frameToRender);
    eq(seenVis.length, 8, `${label}: rendered 8 passes`);
    ok(seenVis.every((v) => v === expectedVis), `${label}: all 8 passes match whole-frame visibility=${expectedVis} (got ${JSON.stringify(seenVis)})`);
    p.dispose();
  };

  runVisCase('step_disappear_after_30_M26', 30, false, (f) => f <= 30, true);
  runVisCase('double_blink_on_R12', 30, false, (f) => f >= 29.9 && f <= 30.1, true);
  runVisCase('double_blink_off_R12', 30, false, (f) => !(f >= 29.9 && f <= 30.1), false);
  runVisCase('nonloop_f0_hide_at_001_R12', 0, false, (f) => f < 0.01, true);
  runVisCase('one_axis_zero_scale_R12', 30, false, (f) => f >= 30, true, true);
}

// ---------------------------------------------------------------------------
// 5. Repair #8 (probe ALL distinct worlds, incl. world #6) & Rigid 60 fps gait rejection
// ---------------------------------------------------------------------------
{
  // 6 distinct worlds where ONLY world #6 (`world_w6`) fails on fractional frames
  const theme = createTheme('night_study');
  const light = composeLighting('archivalDaylight', { shadowSpan: 6 });
  const cam = { target: [0, 0.5, 0], azimuth: 0, elevation: 15, halfHeight: 1.2, distance: 12, near: 0.5, far: 40 };
  const worlds6 = [];
  const segs6 = [];
  for (let i = 0; i < 6; i++) {
    const name = `world_w${i + 1}`;
    const root = new T.Group();
    root.name = name;
    const m = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0.2), new T.MeshStandardMaterial({ color: 0x888888 }));
    root.add(m);
    worlds6.push({
      name,
      root,
      lighting: () => light,
      update(ctx) {
        if (i === 5 && !Number.isInteger(ctx.frame)) throw new Error('world 6 requires integer frame');
        m.position.x = ctx.fLocal * 0.01;
      },
    });
    segs6.push({ world: name, start: i * 20, end: (i + 1) * 20, shots: [{ ...ROOM_CAM.hold(cam), start: i * 20, end: (i + 1) * 20 }] });
  }
  const dir6 = createDirector({ theme, width: 320, height: 240, fps: 60, worlds: worlds6, segments: segs6 });
  let err6 = null;
  try {
    createRenderPipeline({ director: dir6, width: 320, height: 240, samples: 8, shutter: 0.5, renderer: makeMockRenderer(320, 240).renderer });
  } catch (e) {
    err6 = e;
  }
  ok(err6 instanceof Error && /world_w6/.test(err6.message), `6-world startup probe catches world #6 and names it (got ${err6})`);

  // Rigid 60 fps gait with Math.floor / Math.round / Math.ceil (M28) on a real figure ("Ada") -> caught naming world AND "Ada"
  for (const mode of ['floor', 'round', 'ceil']) {
    const K = createAtelier(theme);
    const root = new T.Group();
    root.name = 'rigid_world';
    const ada = createFigure(K, root, { name: 'Ada' });
    const dirRigid = createDirector({
      theme,
      width: 320,
      height: 240,
      fps: 60,
      worlds: [{
        name: 'rigid_world',
        root,
        lighting: () => light,
        update(ctx) {
          const stepped = mode === 'floor' ? Math.floor(ctx.frame) : mode === 'round' ? Math.round(ctx.frame) : Math.ceil(ctx.frame);
          ada.applyPose(ada.restPose({ x: stepped * 0.04, y: 0, z: 0, yaw: 0 }));
        },
      }],
      segments: [{ world: 'rigid_world', start: 0, end: 60, shots: [{ ...ROOM_CAM.hold(cam), start: 0, end: 60 }] }],
    });
    let rigidErr = null;
    try {
      createRenderPipeline({ director: dirRigid, width: 320, height: 240, samples: 8, shutter: 0.5, renderer: makeMockRenderer(320, 240).renderer });
    } catch (e) {
      rigidErr = e;
    }
    ok(
      rigidErr instanceof Error && /rigid_world/.test(rigidErr.message) && /Ada/.test(rigidErr.message),
      `rigid 60 fps ${mode} gait caught at startup naming world and figure Ada (got ${rigidErr})`,
    );

    // Repair #11: opt-out via userData.nxStepped = true allows intentional stepped figure
    ada.root.userData.nxStepped = true;
    const pOptOut = createRenderPipeline({ director: dirRigid, width: 320, height: 240, samples: 8, shutter: 0.5, renderer: makeMockRenderer(320, 240).renderer });
    ok(Boolean(pOptOut), `userData.nxStepped = true opts out ${mode} stepped figure cleanly`);
    pOptOut.dispose();
  }

  // Repair #11: non-figure stepping clock hand (1 Hz & 4 Hz) and smooth start/stop ramps MUST PASS startup
  {
    const clockRoot = new T.Group();
    const hand = new T.Mesh(new T.BoxGeometry(0.02, 0.3, 0.02), new T.MeshStandardMaterial({ color: 0x222222 }));
    hand.name = 'clock_hand';
    clockRoot.add(hand);
    const dirClock = createDirector({
      theme, width: 320, height: 240, fps: 60,
      worlds: [{
        name: 'clock_world', root: clockRoot, lighting: () => light,
        update(ctx) { hand.rotation.z = -Math.floor(ctx.tLocal) * (Math.PI / 30); },
      }],
      segments: [{ world: 'clock_world', start: 0, end: 120, shots: [{ ...ROOM_CAM.hold(cam), start: 0, end: 120 }] }],
    });
    const pClock = createRenderPipeline({ director: dirClock, width: 320, height: 240, samples: 8, shutter: 0.5, renderer: makeMockRenderer(320, 240).renderer });
    ok(Boolean(pClock), '1 Hz ticking clock hand prop is allowed by probeShutterSupport (Repair #11)');
    pClock.dispose();

    // Smooth piecewise motion on a figure starting at f=59.96 or stopping at f=59.04 passes (requires 2 consecutive stepped intervals)
    for (const edge of ['start_59_96', 'stop_59_04']) {
      const K = createAtelier(theme);
      const rRoot = new T.Group();
      const fig = createFigure(K, rRoot, { name: 'Ben' });
      const dirRamp = createDirector({
        theme, width: 320, height: 240, fps: 60,
        worlds: [{
          name: edge, root: rRoot, lighting: () => light,
          update(ctx) {
            const x = edge === 'start_59_96'
              ? Math.max(0, ctx.frame - 59.96) * 0.05
              : Math.min(ctx.frame, 59.04) * 0.05;
            fig.applyPose(fig.restPose({ x, y: 0, z: 0, yaw: 0 }));
          },
        }],
        segments: [{ world: edge, start: 0, end: 120, shots: [{ ...ROOM_CAM.hold(cam), start: 0, end: 120 }] }],
      });
      const pRamp = createRenderPipeline({ director: dirRamp, width: 320, height: 240, samples: 8, shutter: 0.5, renderer: makeMockRenderer(320, 240).renderer });
      ok(Boolean(pRamp), `smooth piecewise ramp (${edge}) on figure is allowed (Repair #11)`);
      pRamp.dispose();
    }
  }
}

// ---------------------------------------------------------------------------
// 6. `proveAudit()` over shutter timing, guards, and softBase rebase
// ---------------------------------------------------------------------------
function auditMotionBlur({ momentFn, createPipeFn, jitterFn }) {
  const violations = [];
  let momentChecks = 0;
  let guardChecks = 0;
  let rebaseChecks = 0;

  for (const n of [8, 16]) {
    for (const sh of [0.25, 0.5, 1.0]) {
      const ms = Array.from({ length: n }, (_, k) => momentFn(k, n, sh));
      const avg = ms.reduce((a, b) => a + b, 0) / n;
      const span = ms[n - 1] - ms[0];
      momentChecks++;
      if (Math.abs(avg) > 1e-9) {
        violations.push({ code: 'MOMENTS_NOT_CENTERED', id: `n${n}_s${sh}`, message: `mean moment ${avg} != 0` });
      }
      if (Math.abs(span - sh * (1 - 1 / n)) > 1e-9) {
        violations.push({ code: 'MOMENT_SPAN_WRONG', id: `n${n}_s${sh}`, message: `span ${span} wrong` });
      }
    }
  }

  guardChecks++;
  let refused4 = false;
  try {
    const { director } = makeTwoWorldDirector();
    const p = createPipeFn({ director, width: 320, height: 240, samples: 4, shutter: 0.5 });
    p.dispose();
  } catch (e) {
    refused4 = e instanceof RangeError;
  }
  if (!refused4) {
    violations.push({ code: 'FOUR_MOMENTS_NOT_REFUSED', id: 'samples=4', message: 'shutter > 0 allowed 4 moments' });
  }

  rebaseChecks++;
  const rig = createLightingRig({ softShadows: true });
  rig.apply(composeLighting('archivalDaylight', { keyShadow: { intensity: 0.8, angularSize: 0.03 } }));
  rig.key.shadow.matrix.makeTranslation(1.0, 0, 0);
  jitterFn(rig, 1, 8, false);
  rig.key.shadow.matrix.makeTranslation(5.0, 0, 0);
  jitterFn(rig, 3, 8, true);
  jitterFn(rig, 8, 8, false);
  if (Math.abs(rig.key.shadow.matrix.elements[12] - 5.0) > 1e-6) {
    violations.push({
      code: 'STALE_SOFT_BASE',
      id: 'key.shadow',
      message: `restored matrix tx=${rig.key.shadow.matrix.elements[12]}, expected 5.0`,
    });
  }

  return withChecked(
    { ok: violations.length === 0, violations },
    { moments: momentChecks, guards: guardChecks, rebase: rebaseChecks },
    { name: 'auditMotionBlur' },
  );
}

{
  const proof = proveAudit(
    () => auditMotionBlur({
      momentFn: shutterMoment,
      createPipeFn: createRenderPipeline,
      jitterFn: (rig, pass, count, rebase) => rig.jitterShadows(pass, count, { rebase }),
    }),
    [
      {
        name: 'moments from 0 to 1 instead of centered around frame',
        code: 'MOMENTS_NOT_CENTERED',
        run: () => auditMotionBlur({
          momentFn: (k, n, sh) => sh * ((k + 0.5) / n),
          createPipeFn: createRenderPipeline,
          jitterFn: (rig, pass, count, rebase) => rig.jitterShadows(pass, count, { rebase }),
        }),
      },
      {
        name: '4 moments allowed with shutter > 0',
        code: 'FOUR_MOMENTS_NOT_REFUSED',
        run: () => auditMotionBlur({
          momentFn: shutterMoment,
          createPipeFn: (opts) => createRenderPipeline({ ...opts, samples: 8, renderer: makeMockRenderer(320, 240).renderer }),
          jitterFn: (rig, pass, count, rebase) => rig.jitterShadows(pass, count, { rebase }),
        }),
      },
      {
        name: 'stale softBase after shadow redraw',
        code: 'STALE_SOFT_BASE',
        run: () => auditMotionBlur({
          momentFn: shutterMoment,
          createPipeFn: createRenderPipeline,
          jitterFn: (rig, pass, count) => rig.jitterShadows(pass, count),
        }),
      },
    ],
    { name: 'auditMotionBlur' },
  );
  ok(proof.ok, `proveAudit(auditMotionBlur) passed: ${JSON.stringify(proof.violations)}`);
  console.log(`[test_motion_blur] proof: checked=${JSON.stringify(proof.checked)}, planted=${proof.planted.map((p) => `${p.name}:${p.found}`).join(', ')}`);
}

// ---------------------------------------------------------------------------
// 7. Capture manifest & browser worker forwarding (kills M12)
// ---------------------------------------------------------------------------
{
  const picOff = buildCapturePictureOptions({ shutter: 0 });
  eq(picOff.shutter, undefined, 'shutter=0 omitted from picture options');
  const picOn = buildCapturePictureOptions({ shutter: 0.5 });
  eq(picOn.shutter, 0.5, 'shutter=0.5 recorded in picture options');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nengine-shutter-manifest-'));
  try {
    const sceneFile = path.join(tmp, 'scene.mjs');
    fs.writeFileSync(sceneFile, 'export const createScene = () => null;\n');
    const common = {
      bitrate: 18_000_000, codec: 'avc1.640034', quantizer: null, hardwareAcceleration: 'prefer-hardware',
      unitFrames: 240, theme: 'night_study', bake: true, shadowCaching: true, requireMetal: false,
    };
    const base = { sceneAbs: sceneFile, width: 1080, height: 1440, fps: 60, samples: 16, gopFrames: 120, startFrame: 0, endFrame: 120 };
    const mOff = computeCaptureManifest({ ...base, extraArgs: buildCaptureExtraArgs(common) });
    const mOn = computeCaptureManifest({ ...base, extraArgs: buildCaptureExtraArgs({ ...common, shutter: 0.5 }) });
    const mFull = computeCaptureManifest({ ...base, extraArgs: buildCaptureExtraArgs({ ...common, shutter: 1.0 }) });
    eq(mOff.extraArgs.shutter, undefined, 'default manifest omits shutter');
    eq(mOn.extraArgs.shutter, 0.5, 'manifest extraArgs records shutter=0.5');
    ok(mOff.manifestHash !== mOn.manifestHash, 'enabling shutter changes manifestHash');
    ok(mOn.manifestHash !== mFull.manifestHash, 'changing shutter changes manifestHash');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const shardedSrc = fs.readFileSync(path.join(ROOT, 'src/capture/capture_sharded.mjs'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/capture/capture.html'), 'utf8');
  ok(/extraArgs:\s*buildCaptureExtraArgs\([\s\S]*?\bshutter\b/.test(shardedSrc), 'captureSharded passes shutter to buildCaptureExtraArgs');
  ok(/createRenderPipeline\(\{[\s\S]*?\bshutter\b/.test(htmlSrc), 'capture.html forwards shutter to createRenderPipeline');
}

console.log(`[test_motion_blur] PASS — ${checks} checks`);
