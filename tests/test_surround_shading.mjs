#!/usr/bin/env node
/**
 * NEngine Surround Shading Unit & Contract Suite (F2a, pure Node, no browser)
 *
 * Verifies through `proveAudit()` and `withChecked()`:
 *   1. Default (`surround` omitted / `null` / `false`) produces the exact untouched
 *      `FINISH_FRAGMENT` and `FINISH_ATMOSPHERE_FRAGMENT` strings, byte for byte,
 *      with no surround uniforms added.
 *   2. Option normalization & early `RangeError` guards before `WebGLRenderer` creation
 *      (`samples` outside `{4, 8, 16}` including `1, 5, NaN, '8'`).
 *   3. Per-pass uniforms (`uMetre` divided by `camera.zoom`, `uPass`, `uPasses`).
 *   4. Shader algebraic & structural audit (normal gradient signs, falloff bounds
 *      `0.6 * R .. 1.6 * R`, horizon base signs, luminance fade, border drop,
 *      frame-pure IGN, fog ordering) with `proveAudit()` planted faults.
 *   5. Capture manifest & browser worker forwarding (`buildCapturePictureOptions`,
 *      `buildCaptureExtraArgs`, `computeCaptureManifest`, `captureSharded`, `capture.html`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as T from 'three';
import {
  FINISH_FRAGMENT,
  FINISH_ATMOSPHERE_FRAGMENT,
  createRenderPipeline,
  normalizeSurroundOption,
  buildFinishFragment,
} from '../src/core/render_pipeline.js';
import {
  ROOM_CAM,
  composeLighting,
  createDirector,
  createTheme,
} from '../src/core/index.js';
import {
  buildCaptureExtraArgs,
  buildCapturePictureOptions,
  captureSharded,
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

function makeDirector({ atmosphere = false, fogBanks = 0, halfHeight = 1.2 } = {}) {
  const theme = createTheme('night_study');
  const root = new T.Group();
  root.name = 'surround_unit_world';
  const mesh = new T.Mesh(new T.BoxGeometry(0.4, 0.4, 0.4), new T.MeshStandardMaterial({ color: 0x888888 }));
  root.add(mesh);
  const light = composeLighting('archivalDaylight');
  const cam = { target: [0, 0.5, 0], azimuth: 30, elevation: 20, halfHeight, distance: 12, near: 0.5, far: 40 };
  const world = { name: 'surround_unit_world', root, update() {}, lighting: () => light };
  const lighting = atmosphere ? { atmosphere: fogBanks > 0 ? { banks: fogBanks } : true } : null;
  return createDirector({
    theme,
    width: 640,
    height: 480,
    fps: 60,
    worlds: [world],
    segments: [{ world: 'surround_unit_world', start: 0, end: 60, shots: [{ ...ROOM_CAM.hold(cam), start: 0, end: 60 }] }],
    lighting,
  });
}

function makeMockRenderer(width = 640, height = 480) {
  const renderedFinishMaterials = [];
  const passSnapshots = [];
  const renderer = {
    domElement: { width, height },
    capabilities: { isWebGL2: true, maxSamples: 4 },
    shadowMap: { enabled: false, type: null, autoUpdate: true, needsUpdate: false },
    info: { autoReset: true, render: { calls: 1, triangles: 12 }, programs: [], reset() {} },
    autoClear: true,
    clippingPlanes: [],
    setPixelRatio() {},
    setSize() {},
    setOpaqueSort() {},
    setRenderTarget() {},
    setClearColor() {},
    clear() {},
    render(scene) {
      const first = scene?.children?.[0];
      if (first?.material?.isShaderMaterial && first.material.uniforms?.uAo) {
        const mat = first.material;
        if (!renderedFinishMaterials.includes(mat)) renderedFinishMaterials.push(mat);
        if (mat.uniforms.uPass) {
          passSnapshots.push({
            pass: mat.uniforms.uPass.value,
            passes: mat.uniforms.uPasses.value,
            metre: mat.uniforms.uMetre.value,
            radius: mat.uniforms.uSurroundRadius.value,
            strength: mat.uniforms.uSurroundStrength.value,
          });
        }
      }
    },
    dispose() {},
  };
  return { renderer, renderedFinishMaterials, passSnapshots };
}

// ---------------------------------------------------------------------------
// 1. Default shader string is untouched, bit-for-bit
// ---------------------------------------------------------------------------
{
  const expectedFragment = FINISH_FRAGMENT;
  const expectedAtmo = FINISH_ATMOSPHERE_FRAGMENT;

  eq(normalizeSurroundOption(null), null, 'null disables surround');
  eq(normalizeSurroundOption(undefined), null, 'undefined disables surround');
  eq(normalizeSurroundOption(false), null, 'false disables surround');

  eq(buildFinishFragment({ fogged: false, fogBanks: 0, surround: null, samples: 4 }), expectedFragment, 'default finish shader equals FINISH_FRAGMENT');
  eq(buildFinishFragment({ fogged: true, fogBanks: 0, surround: null, samples: 4 }), expectedAtmo, 'default atmosphere finish shader equals FINISH_ATMOSPHERE_FRAGMENT');

  for (const fogged of [false, true]) {
    const director = makeDirector({ atmosphere: fogged });
    const mock = makeMockRenderer(640, 480);
    const pipe = createRenderPipeline({ director, width: 640, height: 480, samples: 4, renderer: mock.renderer });
    pipe.renderFrame(0);
    eq(mock.renderedFinishMaterials.length, 1, `captured finish material (fogged=${fogged})`);
    const mat = mock.renderedFinishMaterials[0];
    eq(mat.fragmentShader, fogged ? expectedAtmo : expectedFragment, `pipeline default fragmentShader is byte-identical (fogged=${fogged})`);
    eq(mat.uniforms.uSurroundRadius, undefined, 'default pipeline adds no uSurroundRadius uniform');
    eq(mat.uniforms.uMetre, undefined, 'default pipeline adds no uMetre uniform');
    eq(mat.uniforms.uPass, undefined, 'default pipeline adds no uPass uniform');
    pipe.dispose();
  }
}

// ---------------------------------------------------------------------------
// 2. Option normalization & early RangeError guards (before WebGLRenderer)
// ---------------------------------------------------------------------------
{
  const def = normalizeSurroundOption(true);
  eq(def.radius, 0.35, 'true uses default radius 0.35');
  eq(def.strength, 1, 'true uses default strength 1');

  const num = normalizeSurroundOption(0.5);
  eq(num.radius, 0.5, 'number sets radius');
  eq(num.strength, 1, 'number uses default strength 1');

  const obj = normalizeSurroundOption({ radius: 0.4, strength: 0.8 });
  eq(obj.radius, 0.4, 'object radius preserved');
  eq(obj.strength, 0.8, 'object strength preserved');

  for (const bad of [0, -0.2, NaN, Infinity, { radius: 0 }, { radius: -1 }, { radius: 0.35, strength: -0.1 }, { radius: 0.35, strength: NaN }, '0.35', '']) {
    let threw = false;
    try {
      normalizeSurroundOption(bad);
    } catch (e) {
      threw = e instanceof RangeError;
    }
    ok(threw, `normalizeSurroundOption rejects invalid value ${JSON.stringify(bad)} with RangeError`);
  }

  // Must throw RangeError BEFORE allocating WebGLRenderer (no explicit renderer in Node)
  const director = makeDirector();
  for (const badSamples of [0, 1, 2, 3, 5, 12, NaN, '8']) {
    let err = null;
    try {
      createRenderPipeline({ director, width: 320, height: 240, samples: badSamples, surround: 0.35 });
    } catch (e) {
      err = e;
    }
    ok(err instanceof RangeError, `samples=${JSON.stringify(badSamples)} with surround throws RangeError before WebGLRenderer (got ${err})`);
  }
}

// ---------------------------------------------------------------------------
// 3. Per-pass uniforms (uMetre with camera.zoom, uPass, uPasses)
// ---------------------------------------------------------------------------
{
  for (const [samples, halfHeight, zoom] of [[4, 1.2, 1], [8, 0.6, 1], [16, 2.4, 2]]) {
    const director = makeDirector({ halfHeight });
    const mock = makeMockRenderer(640, 480);
    const origEval = director.evaluate.bind(director);
    director.evaluate = (f, o) => {
      const st = origEval(f, o);
      director.camera.zoom = zoom;
      director.camera.updateProjectionMatrix();
      return st;
    };
    const pipe = createRenderPipeline({
      director,
      width: 640,
      height: 480,
      samples,
      surround: { radius: 0.35, strength: 0.9 },
      renderer: mock.renderer,
    });
    pipe.renderFrame(10);
    eq(mock.passSnapshots.length, samples, `samples=${samples}: rendered ${samples} finish passes`);
    const expectedMetre = (2 * halfHeight) / (480 * zoom);
    for (let k = 0; k < samples; k++) {
      const snap = mock.passSnapshots[k];
      eq(snap.pass, k, `samples=${samples} pass ${k} uPass=${k}`);
      eq(snap.passes, samples, `samples=${samples} pass ${k} uPasses=${samples}`);
      ok(Math.abs(snap.metre - expectedMetre) < 1e-9, `samples=${samples} zoom=${zoom} uMetre=${snap.metre} matches ${expectedMetre}`);
      eq(snap.radius, 0.35, 'uSurroundRadius matches option');
      eq(snap.strength, 0.9, 'uSurroundStrength matches option');
    }
    pipe.dispose();
  }
}

// ---------------------------------------------------------------------------
// 4. Shader structural & algebraic audit with `proveAudit()` & planted faults
// ---------------------------------------------------------------------------
function auditSurroundShader(buildFn, createPipeFn) {
  const violations = [];
  let shadersChecked = 0;
  let guardChecks = 0;

  for (const samples of [4, 8, 16]) {
    for (const fogged of [false, true]) {
      const src = buildFn({ fogged, fogBanks: 0, surround: { radius: 0.35, strength: 1 }, samples });
      shadersChecked++;

      // World-space radius scaled by orthographic metres per pixel
      if (!/uSurroundRadius\s*\/\s*uMetre/.test(src)) {
        violations.push({ code: 'RADIUS_NOT_IN_METRES', id: `s${samples}_f${fogged}`, message: 'surround radius does not divide by uMetre' });
      }
      // Normal gradient signs: both sides must represent +dz/dx and +dz/dy
      if (!/float dzdx = \(\(dDl < dDr\) \? \(dC0 - dL1\) : \(dR1 - dC0\)\) \* uDepthSpan;/.test(src) ||
          !/float dzdy = \(\(dDb < dDt\) \? \(dC0 - dB1\) : \(dT1 - dC0\)\) \* uDepthSpan;/.test(src)) {
        violations.push({ code: 'NORMAL_GRADIENT_SIGN', id: `s${samples}_f${fogged}`, message: 'depth normal gradient sign mismatch' });
      }
      // Distance falloff bounds [0.6 * R, 1.6 * R] prevent far-wall halos
      if (!/float fNear = 0\.6 \* uSurroundRadius;/.test(src) || !/float fFar = 1\.6 \* uSurroundRadius;/.test(src)) {
        violations.push({ code: 'FALLOFF_BOUNDS', id: `s${samples}_f${fogged}`, message: 'surround distance falloff bounds altered' });
      }
      // Horizon base signs match tap signs (cosH1 for -offUv -> +nx; cosH2 for +offUv -> -nx)
      if (!/float cosH1Base = nx;\s*float cosH2Base = -nx;/.test(src)) {
        violations.push({ code: 'HORIZON_BASE_SIGN', id: `s${samples}_f${fogged}`, message: 'horizon base signs swapped relative to tap directions' });
      }
      // Direct-light luminance fade protects bright surfaces (lum > 0.9)
      if (!/c \*= mix\(shade, 1\.0, smoothstep\(0\.25, 0\.9, lum\)\);/.test(src)) {
        violations.push({ code: 'MISSING_LUMA_FADE', id: `s${samples}_f${fogged}`, message: 'direct-light luminance fade missing' });
      }
      // Off-screen samples dropped instead of clamped to border depth
      if (!/greaterThan\s*\([^)]*\(\s*1\.0\s*-\s*[^)]+\)/.test(src)) {
        violations.push({ code: 'MISSING_BORDER_DROP', id: `s${samples}_f${fogged}`, message: 'surround shader lacks insideScreen border drop' });
      }
      // Frame-pure: must not depend on frame index or time uniforms
      if (/\buFrame\b|\buTime\b|\bframeIndex\b/.test(src)) {
        violations.push({ code: 'FRAME_DEPENDENT_SAMPLING', id: `s${samples}_f${fogged}`, message: 'surround sampling depends on frame number' });
      }
      // Must apply surround shading before atmosphere fog
      if (fogged) {
        const occIdx = src.indexOf('uSurroundStrength * occ');
        const fogIdx = src.indexOf('c = applyAtmosphere(');
        if (!(occIdx > 0 && fogIdx > occIdx)) {
          violations.push({ code: 'SURROUND_AFTER_FOG', id: `s${samples}`, message: 'surround shading must run before applyAtmosphere' });
        }
      }
      // Must keep shade floor >= 0.35
      if (!/clamp\([^;]*0\.35\s*,\s*1\.0\)/.test(src)) {
        violations.push({ code: 'MISSING_SHADE_FLOOR', id: `s${samples}_f${fogged}`, message: 'surround shade missing 0.35 floor clamp' });
      }
    }
  }

  // Guard: invalid sample counts (1, 5, NaN) must throw RangeError before WebGLRenderer
  guardChecks++;
  let refused = true;
  for (const s of [1, 5, NaN]) {
    let threw = false;
    try {
      const dir = makeDirector();
      const p = createPipeFn({ director: dir, width: 320, height: 240, samples: s, surround: { radius: 0.35 } });
      p.dispose();
    } catch (e) {
      threw = e instanceof RangeError;
    }
    if (!threw) refused = false;
  }
  if (!refused) {
    violations.push({ code: 'LOW_SAMPLES_NOT_REFUSED', id: 'samples', message: 'surround allowed invalid sample count without RangeError' });
  }

  return withChecked({ ok: violations.length === 0, violations }, { shaders: shadersChecked, guards: guardChecks }, { name: 'auditSurroundShader' });
}

{
  const proof = proveAudit(
    () => auditSurroundShader(buildFinishFragment, createRenderPipeline),
    [
      {
        name: 'radius in pixels instead of metres',
        code: 'RADIUS_NOT_IN_METRES',
        run: () => auditSurroundShader(
          (opts) => buildFinishFragment(opts).replace('uSurroundRadius / uMetre', 'uSurroundRadius * 100.0'),
          createRenderPipeline,
        ),
      },
      {
        name: 'dzdx normal gradient sign flipped (M01)',
        code: 'NORMAL_GRADIENT_SIGN',
        run: () => auditSurroundShader(
          (opts) => buildFinishFragment(opts).replace('(dC0 - dL1) : (dR1 - dC0)', '(dL1 - dC0) : (dC0 - dR1)'),
          createRenderPipeline,
        ),
      },
      {
        name: 'falloff limits doubled (M02)',
        code: 'FALLOFF_BOUNDS',
        run: () => auditSurroundShader(
          (opts) => buildFinishFragment(opts).replace('0.6 * uSurroundRadius', '1.2 * uSurroundRadius'),
          createRenderPipeline,
        ),
      },
      {
        name: 'horizon base signs swapped (M03)',
        code: 'HORIZON_BASE_SIGN',
        run: () => auditSurroundShader(
          (opts) => buildFinishFragment(opts).replace('float cosH1Base = nx;\n      float cosH2Base = -nx;', 'float cosH1Base = -nx;\n      float cosH2Base = nx;'),
          createRenderPipeline,
        ),
      },
      {
        name: 'direct-light luminance fade removed (M04)',
        code: 'MISSING_LUMA_FADE',
        run: () => auditSurroundShader(
          (opts) => buildFinishFragment(opts).replace('c *= mix(shade, 1.0, smoothstep(0.25, 0.9, lum));', 'c *= shade;'),
          createRenderPipeline,
        ),
      },
      {
        name: 'no border drop (clamping outside UV)',
        code: 'MISSING_BORDER_DROP',
        run: () => auditSurroundShader(
          (opts) => buildFinishFragment(opts).replaceAll(/all\(greaterThan\([^\n;]+\)\)/g, 'true'),
          createRenderPipeline,
        ),
      },
      {
        name: 'spiral depending on frame number',
        code: 'FRAME_DEPENDENT_SAMPLING',
        run: () => auditSurroundShader(
          (opts) => buildFinishFragment(opts).replace('uPass + ign0', 'uPass + ign0 + uFrame * 0.13'),
          createRenderPipeline,
        ),
      },
      {
        name: 'surround allowed at 1/5/NaN samples',
        code: 'LOW_SAMPLES_NOT_REFUSED',
        run: () => auditSurroundShader(
          buildFinishFragment,
          (opts) => createRenderPipeline({ ...opts, samples: 4, renderer: makeMockRenderer(320, 240).renderer }),
        ),
      },
    ],
    { name: 'auditSurroundShader' },
  );
  ok(proof.ok, `proveAudit(auditSurroundShader) passed: ${JSON.stringify(proof.violations)}`);
  console.log(`[test_surround_shading] proof: checked=${JSON.stringify(proof.checked)}, planted=${proof.planted.map((p) => `${p.name}:${p.found}`).join(', ')}`);
}

// ---------------------------------------------------------------------------
// 5. Capture manifest & browser worker forwarding (kills M05)
// ---------------------------------------------------------------------------
{
  const picOff = buildCapturePictureOptions({});
  eq(Object.keys(picOff).length, 0, 'disabled picture options object is empty');
  const picOn = buildCapturePictureOptions({ surround: 0.35 });
  eq(picOn.surround.radius, 0.35, 'buildCapturePictureOptions records normalized surround radius');
  eq(picOn.surround.strength, 1, 'buildCapturePictureOptions records normalized surround strength');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nengine-surround-manifest-'));
  try {
    const sceneFile = path.join(tmp, 'scene.mjs');
    fs.writeFileSync(sceneFile, 'export const createScene = () => null;\n');
    const common = {
      bitrate: 18_000_000, codec: 'avc1.640034', quantizer: null, hardwareAcceleration: 'prefer-hardware',
      unitFrames: 240, theme: 'night_study', bake: true, shadowCaching: true, requireMetal: false,
    };
    const base = { sceneAbs: sceneFile, width: 1080, height: 1440, fps: 60, samples: 8, gopFrames: 120, startFrame: 0, endFrame: 120 };
    const mOff = computeCaptureManifest({ ...base, extraArgs: buildCaptureExtraArgs(common) });
    const mOn = computeCaptureManifest({ ...base, extraArgs: buildCaptureExtraArgs({ ...common, surround: 0.35 }) });
    const mStrong = computeCaptureManifest({ ...base, extraArgs: buildCaptureExtraArgs({ ...common, surround: 0.5 }) });
    eq(mOff.extraArgs.surround, undefined, 'default manifest omits surround');
    eq(mOn.extraArgs.surround.radius, 0.35, 'manifest extraArgs records surround radius');
    ok(mOff.manifestHash !== mOn.manifestHash, 'enabling surround changes manifestHash');
    ok(mOn.manifestHash !== mStrong.manifestHash, 'changing surround radius changes manifestHash');

    // Verify captureSharded validates surround before launching Chrome
    let errSamples = null;
    try {
      await captureSharded({ scene: sceneFile, out: path.join(tmp, 'out.mp4'), start: 0, end: 120, width: 320, height: 240, samples: 1, surround: 0.35, force: true });
    } catch (e) {
      errSamples = e;
    }
    ok(errSamples instanceof RangeError, 'captureSharded rejects surround at samples=1');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Verify capture_sharded.mjs uses buildCaptureExtraArgs & pictureOptions, and capture.html forwards surround
  const shardedSrc = fs.readFileSync(path.join(ROOT, 'src/capture/capture_sharded.mjs'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/capture/capture.html'), 'utf8');
  ok(/extraArgs:\s*buildCaptureExtraArgs\([\s\S]*?\bsurround\b/.test(shardedSrc), 'captureSharded passes surround to buildCaptureExtraArgs');
  ok((shardedSrc.match(/\.\.\.pictureOptions/g) || []).length >= 2, 'captureSharded forwards pictureOptions to unit and still configs');
  ok(/createRenderPipeline\(\{[\s\S]*?\bsurround\b/.test(htmlSrc), 'capture.html forwards surround to createRenderPipeline');
}

console.log(`[test_surround_shading] PASS — ${checks} checks`);
