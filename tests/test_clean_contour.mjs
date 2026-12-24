#!/usr/bin/env node
/**
 * NEngine Clean Contour Option Unit Suite (pure Node, no browser)
 *
 * Verifies through `proveAudit()` and `withChecked()`:
 *   1. Default (`cleanContour` omitted / `false`) produces the exact untouched
 *      `FINISH_FRAGMENT` and `FINISH_ATMOSPHERE_FRAGMENT` strings, byte for byte.
 *   2. `cleanContour: true` replaces bilinear `dep(k * rAo)` with nearest-texel
 *      `texelFetch` minus the local 5-tap depth plane, eliminating phantom
 *      silhouette echoes and sloped-floor self-occlusion halos.
 *   3. Composes cleanly with `surround`, `fogged`, and `fogBanks` without duplicate
 *      normal reconstruction or variable collisions.
 *   4. Rejects non-boolean invalid values with `RangeError` before `WebGLRenderer`.
 *   5. Capture manifest & browser worker forwarding (`buildCapturePictureOptions`,
 *      `buildCaptureExtraArgs`, `computeCaptureManifest`, `captureSharded`, `capture.html`;
 *      kills M15 and M16).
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
  buildFinishFragment,
  createRenderPipeline,
} from '../src/core/render_pipeline.js';
import { ROOM_CAM, composeLighting, createDirector, createTheme } from '../src/core/index.js';
import {
  buildCaptureExtraArgs,
  buildCapturePictureOptions,
  computeCaptureManifest,
} from '../src/capture/capture_sharded.mjs';
import { proveAudit, withChecked } from '../src/validation/proof.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let checks = 0;
const ok = (cond, msg) => { checks++; assert.ok(cond, msg); };
const eq = (a, b, msg) => { checks++; assert.equal(a, b, msg); };

function makeDirector({ atmosphere = false } = {}) {
  const theme = createTheme('night_study');
  const root = new T.Group();
  root.name = 'contour_unit_world';
  root.add(new T.Mesh(new T.BoxGeometry(0.4, 0.4, 0.4), new T.MeshStandardMaterial({ color: 0x888888 })));
  const light = composeLighting('archivalDaylight');
  const cam = { target: [0, 0.5, 0], azimuth: 30, elevation: 20, halfHeight: 1.2, distance: 12, near: 0.5, far: 40 };
  const world = { name: 'contour_unit_world', root, update() {}, lighting: () => light };
  return createDirector({
    theme,
    width: 640,
    height: 480,
    fps: 60,
    worlds: [world],
    segments: [{ world: 'contour_unit_world', start: 0, end: 60, shots: [{ ...ROOM_CAM.hold(cam), start: 0, end: 60 }] }],
    lighting: atmosphere ? { atmosphere: true } : null,
  });
}

function makeMockRenderer() {
  let finishMat = null;
  const renderer = {
    domElement: { width: 640, height: 480 },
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
      const m = scene?.children?.[0]?.material;
      if (m?.isShaderMaterial && m.uniforms?.uAo) finishMat = m;
    },
    dispose() {},
  };
  return { renderer, getFinishMat: () => finishMat };
}

// 1. Default off is exact string match
{
  eq(buildFinishFragment({ fogged: false, cleanContour: false }), FINISH_FRAGMENT, 'cleanContour: false keeps FINISH_FRAGMENT exact');
  eq(buildFinishFragment({ fogged: true, cleanContour: false }), FINISH_ATMOSPHERE_FRAGMENT, 'cleanContour: false keeps FINISH_ATMOSPHERE_FRAGMENT exact');

  const dir = makeDirector();
  const mock = makeMockRenderer();
  const pipe = createRenderPipeline({ director: dir, width: 640, height: 480, samples: 4, renderer: mock.renderer });
  pipe.renderFrame(0);
  eq(mock.getFinishMat().fragmentShader, FINISH_FRAGMENT, 'default pipeline uses exact FINISH_FRAGMENT');
  pipe.dispose();
}

// 2. Rejects non-boolean cleanContour before allocating WebGLRenderer
{
  const dir = makeDirector();
  for (const bad of ['yes', 'true', '', 0, 1, NaN, {}, []]) {
    let err = null;
    try {
      createRenderPipeline({ director: dir, width: 640, height: 480, samples: 4, cleanContour: bad });
    } catch (e) {
      err = e;
    }
    ok(err instanceof RangeError, `cleanContour rejects ${JSON.stringify(bad)} with RangeError before WebGLRenderer (got ${err})`);
  }
}

// 3. Structural audit & composition with surround + fog via proveAudit
function auditCleanContour(buildFn) {
  const violations = [];
  let combos = 0;

  for (const fogged of [false, true]) {
    for (const surround of [null, { radius: 0.35, strength: 1 }]) {
      const src = buildFn({ fogged, fogBanks: 0, surround, cleanContour: true, samples: 8 });
      combos++;

      if (/dep\s*\(\s*k\s*\*\s*rAo\s*\)/.test(src)) {
        violations.push({ code: 'BILINEAR_CONTACT_AO_TAP', id: `f${fogged}_s${Boolean(surround)}`, message: 'CONTACT_AO still uses bilinear dep(k * rAo)' });
      }
      if (!/texelFetch\s*\(\s*depthMap\s*,\s*aoQ\s*,\s*0\s*\)/.test(src)) {
        violations.push({ code: 'MISSING_NEAREST_CONTACT_AO', id: `f${fogged}_s${Boolean(surround)}`, message: 'cleanContour missing nearest-texel texelFetch for rAo' });
      }
      if (!/dzdx\s*\*\s*aoOff\.x\s*\+\s*dzdy\s*\*\s*aoOff\.y/.test(src)) {
        violations.push({ code: 'MISSING_SLOPE_PLANE', id: `f${fogged}_s${Boolean(surround)}`, message: 'cleanContour missing local surface slope subtraction' });
      }
      if (!/float dzdx = \(\(dDl < dDr\) \? \(dC0 - dL1\) : \(dR1 - dC0\)\) \* uDepthSpan;/.test(src)) {
        violations.push({ code: 'NORMAL_GRADIENT_SIGN', id: `f${fogged}_s${Boolean(surround)}`, message: 'depth normal gradient sign mismatch' });
      }
      const dzdxDecls = (src.match(/\bfloat\s+dzdx\b/g) || []).length;
      if (dzdxDecls !== 1) {
        violations.push({ code: 'DUPLICATE_NORMAL_DECL', id: `f${fogged}_s${Boolean(surround)}`, message: `expected 1 dzdx declaration, got ${dzdxDecls}` });
      }
      if (!/dep\s*\(\s*k\s*\*\s*r1\s*\)/.test(src) || !/dep\s*\(\s*k\s*\*\s*r2\s*\)/.test(src)) {
        violations.push({ code: 'OUTLINE_CHANGED', id: `f${fogged}_s${Boolean(surround)}`, message: '2-ring outline filter was altered' });
      }
    }
  }
  return withChecked({ ok: violations.length === 0, violations }, { combos }, { name: 'auditCleanContour' });
}

{
  const proof = proveAudit(
    () => auditCleanContour(buildFinishFragment),
    [
      {
        name: 'bilinear dep(k * rAo) left in place',
        code: 'BILINEAR_CONTACT_AO_TAP',
        run: () => auditCleanContour(() => FINISH_FRAGMENT),
      },
      {
        name: 'missing surface slope plane subtraction',
        code: 'MISSING_SLOPE_PLANE',
        run: () => auditCleanContour((opts) => buildFinishFragment(opts).replace('z0 + dzdx * aoOff.x + dzdy * aoOff.y', 'z0')),
      },
      {
        name: 'duplicate normal declaration when combined with surround',
        code: 'DUPLICATE_NORMAL_DECL',
        run: () => auditCleanContour((opts) => buildFinishFragment(opts) + '\n// float dzdx;'.replace('// ', '')),
      },
    ],
    { name: 'auditCleanContour' },
  );
  ok(proof.ok, `proveAudit(auditCleanContour) passed: ${JSON.stringify(proof.violations)}`);
  console.log(`[test_clean_contour] proof: checked=${JSON.stringify(proof.checked)}, planted=${proof.planted.map((p) => `${p.name}:${p.found}`).join(', ')}`);
}

// 4. Capture manifest & browser worker forwarding (kills M15 & M16)
{
  const picOff = buildCapturePictureOptions({ cleanContour: false });
  eq(picOff.cleanContour, undefined, 'cleanContour=false omitted from picture options');
  const picOn = buildCapturePictureOptions({ cleanContour: true });
  eq(picOn.cleanContour, true, 'cleanContour=true recorded in picture options');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nengine-contour-manifest-'));
  try {
    const sceneFile = path.join(tmp, 'scene.mjs');
    fs.writeFileSync(sceneFile, 'export const createScene = () => null;\n');
    const common = {
      bitrate: 18_000_000, codec: 'avc1.640034', quantizer: null, hardwareAcceleration: 'prefer-hardware',
      unitFrames: 240, theme: 'night_study', bake: true, shadowCaching: true, requireMetal: false,
    };
    const base = { sceneAbs: sceneFile, width: 1080, height: 1440, fps: 60, samples: 8, gopFrames: 120, startFrame: 0, endFrame: 120 };
    const mOff = computeCaptureManifest({ ...base, extraArgs: buildCaptureExtraArgs(common) });
    const mOn = computeCaptureManifest({ ...base, extraArgs: buildCaptureExtraArgs({ ...common, cleanContour: true }) });
    eq(mOff.extraArgs.cleanContour, undefined, 'default manifest omits cleanContour');
    eq(mOn.extraArgs.cleanContour, true, 'manifest extraArgs records cleanContour: true');
    ok(mOff.manifestHash !== mOn.manifestHash, 'enabling cleanContour changes manifestHash');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const shardedSrc = fs.readFileSync(path.join(ROOT, 'src/capture/capture_sharded.mjs'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/capture/capture.html'), 'utf8');
  ok(/extraArgs:\s*buildCaptureExtraArgs\([\s\S]*?\bcleanContour\b/.test(shardedSrc), 'captureSharded passes cleanContour to buildCaptureExtraArgs (M15)');
  ok(/cleanContour\s*=\s*false/.test(htmlSrc) && /createRenderPipeline\(\{[\s\S]*?\bcleanContour\b/.test(htmlSrc), 'capture.html forwards cleanContour to createRenderPipeline (M16)');
}

console.log(`[test_clean_contour] PASS — ${checks} checks`);
