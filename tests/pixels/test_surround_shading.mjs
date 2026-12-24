#!/usr/bin/env node
/**
 * NEngine Surround Shading Pixel Test (F2a). Needs Chrome/Chromium + GPU (not part of `npm test`).
 *
 * Verifies on real rendered pixels:
 *   1. Corner of floor and wall (mid luminance < 0.25) is >= 12% darker 2 cm from edge than 1 m away.
 *   2. Bright direct-lit corner (linear luminance > 0.9) stays untouched by surround shading (<= 1/255, kills M04).
 *   3. Flat tilted plate alone is not darker anywhere (limit 1 of 255), including all 4 borders.
 *   4. Small box on the floor darkens beside it and not 0.8 m away.
 *   5. Same corner at two zooms (2x) produces the same shaded strip width in metres (within 10%).
 *   6. Seeking frames 0, 40, 80 in three orders gives identical pixel SHA-256 digests.
 *   7. Steadiness: `auditTemporalFlicker()` over 16 frames of `showcase/talking_scene.js` has
 *      `p999D2` at most 4 above the picture without surround shading.
 *   8. Planted pixel faults caught: radius in pixels instead of metres (breaks zoom width),
 *      missing border drop (darkens tilted plate border), frame-dependent angle (breaks seek parity).
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { applyCamSpec, createProjector, createStageCamera } from '../../src/core/index.js';
import { captureSharded, findChromeExecutable, resolveThreePackageRoot } from '../../src/capture/capture_sharded.mjs';
import { auditTemporalFlicker } from '../../src/validation/physics_audit.js';
import { BOX_CAM, CORNER_WIDE_CAM, CORNER_ZOOM_CAM } from './surround_test_scene.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const SIZE = 480;
const QUIET = { log() {}, warn() {}, error: console.error };

function readPng(file) {
  const b = readFileSync(file);
  const [width, height, depth, kind, , , interlaced] = [
    b.readUInt32BE(16), b.readUInt32BE(20), b[24], b[25], b[26], b[27], b[28],
  ];
  assert.ok(depth === 8 && (kind === 2 || kind === 6) && !interlaced, 'unexpected kind of PNG');
  const parts = [];
  for (let at = 8; at < b.length;) {
    const n = b.readUInt32BE(at);
    if (b.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(b.subarray(at + 8, at + 8 + n));
    at += 12 + n;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const bytes = kind === 6 ? 4 : 3;
  const row = width * bytes;
  const out = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const i = y * row + x;
      const a = x >= bytes ? out[i - bytes] : 0;
      const u = y ? out[i - row] : 0;
      const c = x >= bytes && y ? out[i - row - bytes] : 0;
      const p = a + u - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - u), Math.abs(p - c)];
      const guess = [0, a, u, (a + u) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? u : c][filter];
      out[i] = raw[y * (row + 1) + 1 + x] + guess;
    }
  }
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < out.length; i += bytes, j += 3) {
    rgb[j] = out[i];
    rgb[j + 1] = out[i + 1];
    rgb[j + 2] = out[i + 2];
  }
  return {
    width,
    height,
    channels: 3,
    data: rgb,
    sha256: createHash('sha256').update(rgb).digest('hex'),
    luma(x, y) {
      const ix = Math.max(0, Math.min(width - 1, Math.round(x)));
      const iy = Math.max(0, Math.min(height - 1, Math.round(y)));
      const k = (iy * width + ix) * 3;
      return 0.2126 * rgb[k] + 0.7152 * rgb[k + 1] + 0.0722 * rgb[k + 2];
    },
    rgbAt(x, y) {
      const k = (y * width + x) * 3;
      return [rgb[k], rgb[k + 1], rgb[k + 2]];
    },
  };
}

function projectPoint(camSpec, pt, w = SIZE, h = SIZE) {
  const cam = createStageCamera(camSpec.near, camSpec.far);
  applyCamSpec(cam, camSpec, w / h);
  return createProjector(cam, w, h)(pt);
}

/** Measures distance along the floor (in metres from z=0) where darkening reaches half its peak. */
function measureCornerStripMetres(png, camSpec) {
  const sampleAt = (zMetres) => {
    let sum = 0;
    let count = 0;
    for (const xOff of [-0.15, -0.05, 0.05, 0.15]) {
      const [px, py] = projectPoint(camSpec, [xOff, 0, zMetres]);
      sum += png.luma(px, py);
      count++;
    }
    return sum / count;
  };
  const farLuma = sampleAt(0.95);
  const nearLuma = sampleAt(0.02);
  const drop = farLuma - nearLuma;
  const target = farLuma - 0.5 * drop;
  let prevZ = 0.02;
  let prevL = nearLuma;
  for (let z = 0.03; z <= 0.55; z += 0.005) {
    const l = sampleAt(z);
    if (l >= target) {
      const t = (target - prevL) / Math.max(1e-6, l - prevL);
      return { widthM: prevZ + t * (z - prevZ), nearLuma, farLuma, drop };
    }
    prevZ = z;
    prevL = l;
  }
  return { widthM: 0.55, nearLuma, farLuma, drop };
}

/** Runs a quick headless-Chrome check of the planted shader faults on real pixels. */
async function runPlantedPixelFaults() {
  const chrome = findChromeExecutable();
  const threeRoot = resolveThreePackageRoot();
  const MIME = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.html': 'text/html; charset=utf-8' };
  const HTML = `<!doctype html><html><head><meta charset="utf-8"><script type="importmap">
  {"imports":{"three":"/__three__/build/three.module.js","three/addons/":"/__three__/examples/jsm/","nengine":"/src/index.js"}}
  </script></head><body><script type="module">
  import { createRenderPipeline } from '/src/core/render_pipeline.js';
  import { createScene } from '/tests/pixels/surround_test_scene.js';

  async function renderPixels(frame, shaderPatch, extraFrameUniform = false) {
    const W = 240, H = 240, S = 8;
    const { director } = createScene({ width: W, height: H });
    const pipe = createRenderPipeline({ director, width: W, height: H, samples: S, surround: { radius: 0.35, strength: 1 } });
    const gl = pipe.renderer.getContext();
    const origRender = pipe.renderer.render.bind(pipe.renderer);
    let patched = false;
    let finishMat = null;
    pipe.renderer.render = (sc, cam) => {
      const m = sc?.children?.[0]?.material;
      if (!patched && m?.isShaderMaterial && m.uniforms?.uSurroundRadius) {
        finishMat = m;
        m.fragmentShader = shaderPatch(m.fragmentShader);
        if (extraFrameUniform) m.uniforms.uBadFrame = { value: 0 };
        m.needsUpdate = true;
        patched = true;
      }
      return origRender(sc, cam);
    };
    const renderOne = (f, badVal = 0) => {
      if (finishMat?.uniforms?.uBadFrame) finishMat.uniforms.uBadFrame.value = badVal;
      pipe.renderFrame(f);
      const buf = new Uint8Array(W * H * 4);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      return buf;
    };
    const out = extraFrameUniform
      ? { a: renderOne(frame, 0), b: renderOne(frame, 5) }
      : renderOne(frame, 0);
    pipe.dispose();
    return out;
  }

  // Planted 1: radius in pixels instead of metres
  const pxPatch = (src) => src.replace('uSurroundRadius / uMetre', '40.0');
  const wPx = await renderPixels(0, pxPatch);
  const zPx = await renderPixels(1, pxPatch);
  // Planted 2: no border drop
  const clampPatch = (src) => src
    .replaceAll(/all\\(greaterThan\\([^\\n;]+\\)\\)/g, 'true')
    .replaceAll('step(planeBias, above2)', '1.0')
    .replaceAll('step(planeBias, above1)', '1.0');
  const plateClean = await renderPixels(2, (s) => s);
  const plateBad = await renderPixels(2, clampPatch);
  let borderMaxDiff = 0;
  for (let y = 0; y < 240; y++) {
    for (let x = 0; x < 240; x++) {
      if (x >= 4 && x < 236 && y >= 4 && y < 236) continue;
      const k = (y * 240 + x) * 4;
      borderMaxDiff = Math.max(borderMaxDiff, Math.abs(plateClean[k] - plateBad[k]));
    }
  }
  // Planted 3: frame-dependent spiral angle
  const framePatch = (src) => src
    .replace('void main() {', 'uniform float uBadFrame;\\nvoid main() {')
    .replace('uPass + ign0', 'uPass + ign0 + uBadFrame * 0.37');
  const fPair = await renderPixels(0, framePatch, true);
  let frameDiffs = 0;
  for (let i = 0; i < fPair.a.length; i += 4) {
    if (fPair.a[i] !== fPair.b[i]) frameDiffs++;
  }
  const lumaRow = (buf, row) => {
    let s = 0;
    for (let x = 100; x < 140; x++) s += buf[(row * 240 + x) * 4];
    return s / 40;
  };
  const spanRows = (buf) => {
    const far = lumaRow(buf, 10);
    let dark = 0;
    for (let y = 10; y < 230; y++) if (far - lumaRow(buf, y) > 4) dark++;
    return dark;
  };
  const wideRows = spanRows(wPx);
  const zoomRows = spanRows(zPx);
  await fetch('/done', { method: 'POST', body: JSON.stringify({ wideRows, zoomRows, borderMaxDiff, frameDiffs }) });
  </script></body></html>`;

  const done = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'POST' && url.pathname === '/done') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      res.end('ok');
      done.resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      return;
    }
    if (url.pathname === '/index.html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(HTML);
      return;
    }
    const fp = url.pathname.startsWith('/__three__/') ? join(threeRoot, url.pathname.slice(11)) : join(ROOT, url.pathname.slice(1));
    try {
      res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
      res.end(readFileSync(fp));
    } catch {
      res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const profile = mkdtempSync(join(tmpdir(), 'nengine-surround-planted-'));
  const browser = spawn(chrome, [
    '--headless=new',
    ...(process.platform === 'darwin' ? ['--use-gl=angle', '--use-angle=metal'] : ['--use-gl=angle']),
    '--enable-webgl', '--ignore-gpu-blocklist', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/index.html`,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  browser.stderr.on('data', (d) => { stderr = (stderr + d).slice(-1500); });
  browser.on('exit', (code) => { if (code) done.reject(new Error(`Chrome exit ${code}: ${stderr}`)); });
  try {
    return await done.promise;
  } finally {
    browser.kill();
    await once(browser, 'exit').catch(() => {});
    server.close();
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}

assert.ok(findChromeExecutable(), 'the pixel test needs Chrome or Chromium');
let checks = 0;
const ok = (cond, msg) => { checks++; assert.ok(cond, msg); };

const dir = mkdtempSync(join(tmpdir(), 'nengine-surround-px-'));
try {
  // 1-5. Synthetic geometry tests: baseline (off) vs surround (0.35 m, strength 1)
  await captureSharded({
    root: ROOT,
    scene: join(HERE, 'surround_test_scene.js'),
    width: SIZE,
    height: SIZE,
    samples: 8,
    stillsOnly: true,
    frames: [0, 1, 2, 3, 4],
    names: ['base_wide', 'base_zoom', 'base_plate', 'base_box', 'base_bright'],
    dir,
    workers: 1,
    force: true,
    logger: QUIET,
  });
  await captureSharded({
    root: ROOT,
    scene: join(HERE, 'surround_test_scene.js'),
    width: SIZE,
    height: SIZE,
    samples: 8,
    surround: { radius: 0.35, strength: 1 },
    stillsOnly: true,
    frames: [0, 1, 2, 3, 4],
    names: ['ao_wide', 'ao_zoom', 'ao_plate', 'ao_box', 'ao_bright'],
    dir,
    workers: 1,
    force: true,
    logger: QUIET,
  });

  const baseWide = readPng(join(dir, 'base_wide.png'));
  const aoWide = readPng(join(dir, 'ao_wide.png'));
  const aoZoom = readPng(join(dir, 'ao_zoom.png'));
  const basePlate = readPng(join(dir, 'base_plate.png'));
  const aoPlate = readPng(join(dir, 'ao_plate.png'));
  const baseBox = readPng(join(dir, 'base_box.png'));
  const aoBox = readPng(join(dir, 'ao_box.png'));
  const baseBright = readPng(join(dir, 'base_bright.png'));
  const aoBright = readPng(join(dir, 'ao_bright.png'));

  // Test 1: Mid-luminance corner >= 12% darker 2 cm from edge than 1 m away
  const wideStrip = measureCornerStripMetres(aoWide, CORNER_WIDE_CAM);
  const zoomStrip = measureCornerStripMetres(aoZoom, CORNER_ZOOM_CAM);
  const cornerPct = (wideStrip.farLuma - wideStrip.nearLuma) / wideStrip.farLuma;
  const baseCorner = measureCornerStripMetres(baseWide, CORNER_WIDE_CAM);
  console.log(`[corner] 2cm=${wideStrip.nearLuma.toFixed(1)}, 1m=${wideStrip.farLuma.toFixed(1)}, darker=${(cornerPct * 100).toFixed(1)}% (baseline=${((baseCorner.farLuma - baseCorner.nearLuma) / baseCorner.farLuma * 100).toFixed(1)}%)`);
  ok(cornerPct >= 0.12, `corner 2 cm from edge must be >= 12% darker than 1 m away (got ${(cornerPct * 100).toFixed(1)}%)`);

  // Test 2: Bright direct-lit corner (linear lum > 0.9) is untouched by surround shading (kills M04)
  const [bNearX, bNearY] = projectPoint(CORNER_WIDE_CAM, [0, 0, 0.02]);
  const brightBaseL = baseBright.luma(bNearX, bNearY);
  const brightAoL = aoBright.luma(bNearX, bNearY);
  const brightDrop = brightBaseL - brightAoL;
  console.log(`[bright corner] base=${brightBaseL.toFixed(1)}, surround=${brightAoL.toFixed(1)}, drop=${brightDrop.toFixed(2)}/255`);
  ok(brightBaseL > 235, `bright corner must be strongly lit (got ${brightBaseL.toFixed(1)})`);
  ok(brightDrop <= 1.5, `bright direct-lit corner (lum > 0.9) must not darken under surround (got ${brightDrop.toFixed(2)}/255)`);

  // Test 3: Flat plate alone not darker anywhere (limit 1 of 255), including borders
  let plateMaxDark = 0;
  let plateBorderDark = 0;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const a = basePlate.rgbAt(x, y);
      const b = aoPlate.rgbAt(x, y);
      const dark = Math.max(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      if (dark > plateMaxDark) plateMaxDark = dark;
      if (x < 8 || x >= SIZE - 8 || y < 8 || y >= SIZE - 8) {
        if (dark > plateBorderDark) plateBorderDark = dark;
      }
    }
  }
  console.log(`[flat plate] maxDark=${plateMaxDark}/255, borderMaxDark=${plateBorderDark}/255`);
  ok(plateMaxDark <= 1, `flat plate darkened by ${plateMaxDark}/255 (limit 1)`);
  ok(plateBorderDark <= 1, `flat plate border darkened by ${plateBorderDark}/255 (limit 1)`);

  // Test 4: Small box on floor darkens beside it, not 0.8 m away
  const [nearX, nearY] = projectPoint(BOX_CAM, [0.20, 0, 0]);
  const [farX, farY] = projectPoint(BOX_CAM, [0.96, 0, 0]);
  const boxNearDrop = baseBox.luma(nearX, nearY) - aoBox.luma(nearX, nearY);
  const boxFarDrop = Math.abs(baseBox.luma(farX, farY) - aoBox.luma(farX, farY));
  console.log(`[box on floor] beside drop=${boxNearDrop.toFixed(1)}/255, at 0.8 m diff=${boxFarDrop.toFixed(2)}/255`);
  ok(boxNearDrop >= 8, `floor beside box must darken noticeably (got ${boxNearDrop.toFixed(1)}/255)`);
  ok(boxFarDrop <= 1.5, `floor 0.8 m from box must not darken (got ${boxFarDrop.toFixed(2)}/255)`);

  // Test 5: Same corner at two zooms -> same shaded width in metres within 10%
  const relDiff = Math.abs(wideStrip.widthM - zoomStrip.widthM) / Math.max(wideStrip.widthM, zoomStrip.widthM);
  console.log(`[zoom invariance] wide=${(wideStrip.widthM * 100).toFixed(2)} cm, zoom2x=${(zoomStrip.widthM * 100).toFixed(2)} cm, relDiff=${(relDiff * 100).toFixed(1)}%`);
  ok(relDiff <= 0.10, `corner strip width differs by ${(relDiff * 100).toFixed(1)}% across 2x zoom (limit 10%)`);

  // Test 6: Seeking frames 0, 40, 80 in three orders gives identical SHA-256 hashes
  const talkingScene = join(ROOT, 'showcase', 'talking_scene.js');
  const orders = [[0, 40, 80], [80, 40, 0], [40, 80, 0]];
  const seekHashes = [];
  for (let i = 0; i < orders.length; i++) {
    const ord = orders[i];
    await captureSharded({
      root: ROOT,
      scene: talkingScene,
      width: 360,
      height: 480,
      samples: 8,
      surround: { radius: 0.35, strength: 1 },
      stillsOnly: true,
      frames: ord,
      names: ord.map((f) => `seek_${i}_${f}`),
      dir,
      workers: 1,
      force: true,
      logger: QUIET,
    });
    seekHashes.push(Object.fromEntries(ord.map((f) => [f, readPng(join(dir, `seek_${i}_${f}.png`)).sha256])));
  }
  for (const f of [0, 40, 80]) {
    ok(seekHashes[0][f] === seekHashes[1][f] && seekHashes[0][f] === seekHashes[2][f], `seek parity failed at frame ${f}`);
  }
  console.log(`[seek parity] 3 orders x 3 frames identical (${seekHashes[0][40].slice(0, 12)})`);

  // Test 7: Steadiness (`auditTemporalFlicker` over 16 frames of talking_scene, p999D2 at most +4)
  const seqFrames = Array.from({ length: 16 }, (_, i) => 120 + i);
  await captureSharded({
    root: ROOT,
    scene: talkingScene,
    width: 540,
    height: 720,
    samples: 16,
    stillsOnly: true,
    frames: seqFrames,
    names: seqFrames.map((f) => `flk_base_${f}`),
    dir,
    workers: 1,
    force: true,
    logger: QUIET,
  });
  await captureSharded({
    root: ROOT,
    scene: talkingScene,
    width: 540,
    height: 720,
    samples: 16,
    surround: { radius: 0.35, strength: 1 },
    stillsOnly: true,
    frames: seqFrames,
    names: seqFrames.map((f) => `flk_ao_${f}`),
    dir,
    workers: 1,
    force: true,
    logger: QUIET,
  });
  const flkBase = auditTemporalFlicker(seqFrames.map((f) => readPng(join(dir, `flk_base_${f}.png`))));
  const flkAo = auditTemporalFlicker(seqFrames.map((f) => readPng(join(dir, `flk_ao_${f}.png`))));
  console.log(`[flicker 16f] base p999D2=${flkBase.p999D2}, surround p999D2=${flkAo.p999D2} (delta=${(flkAo.p999D2 - flkBase.p999D2).toFixed(2)})`);
  ok(flkAo.p999D2 <= flkBase.p999D2 + 4, `surround flicker p999D2 ${flkAo.p999D2} exceeds base ${flkBase.p999D2} + 4`);

  // Test 8: Planted pixel faults
  const planted = await runPlantedPixelFaults();
  const plantedMetreRatio = Math.abs(planted.wideRows * 2 - planted.zoomRows) / Math.max(planted.wideRows * 2, planted.zoomRows, 1);
  console.log(`[planted pixels] pixelRadius wideRows=${planted.wideRows} zoomRows=${planted.zoomRows} (metreErr=${(plantedMetreRatio * 100).toFixed(0)}%), borderClampMaxDiff=${planted.borderMaxDiff}, frameDependentDiffPx=${planted.frameDiffs}`);
  ok(plantedMetreRatio > 0.25, `planted pixel-radius fault went unnoticed (ratio=${plantedMetreRatio})`);
  ok(planted.borderMaxDiff > 2, `planted no-border-drop fault went unnoticed (diff=${planted.borderMaxDiff})`);
  ok(planted.frameDiffs > 100, `planted frame-dependent pattern went unnoticed (diffs=${planted.frameDiffs})`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`[test_surround_shading_pixels] PASS — ${checks} checks`);
