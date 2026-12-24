#!/usr/bin/env node
/**
 * NEngine Motion Blur (`shutter`) Pixel Test (F2b). Needs Chrome/Chromium + GPU (not part of `npm test`).
 *
 * Verifies on real rendered pixels:
 *   1. `shutter: 0` gives bit-identical pictures to omitting `shutter`.
 *   2. Box moving 20 px/frame gets an edge ~10 px wide at `shutter: 0.5` (tolerance 2 px)
 *      and its middle does NOT move (< 0.75 px shift); mirror reflection blurs too.
 *   3. Still scene with `softShadows: true` and a mirror matches `shutter: 0` within 1/255.
 *   4. No-mirror moving `softShadows` scene (static pillar + moving pebble, Repair #5):
 *      the stationary pillar's soft shadow stays identical to `shutter: 0` (<= 2/255 diff).
 *   5. Looped segment frame 0 (Repair #7): symmetric ~10 px edges (no half-blur hitch) and
 *      centered middle (< 0.75 px shift).
 *   6. Non-looped segment frame 0 (Repair #7): one-sided forward shutter gives full ~10 px
 *      blur with no sharp piled-up ghost edge.
 *   7. Step appearance (`visible = fLocal >= 30`): solid appearance with ZERO 50% ghost
 *      (<= 1/255 diff vs sharp on the red box) while moving box blurs cleanly.
 *   8. Hard cut at frame 59 -> 60 has zero bleed between worlds.
 *   9. Seeking in three orders gives identical pixel SHA-256 hashes.
 *  10. Planted pixel faults caught: moments from 0..1 instead of centered (middle shifts ~5 px),
 *      4 moments instead of 16 (discrete stepped copies).
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { captureSharded, findChromeExecutable, resolveThreePackageRoot } from '../../src/capture/capture_sharded.mjs';
import { SIZE } from './motion_blur_test_scene.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const QUIET = { log() {}, warn() {}, error: console.error };

function readPng(file) {
  const b = readFileSync(file);
  const [width, height, depth, kind, , , interlaced] = [
    b.readUInt32BE(16), b.readUInt32BE(20), b[24], b[25], b[26], b[27], b[28],
  ];
  assert.ok(depth === 8 && (kind === 2 || kind === 6) && !interlaced, 'unexpected PNG format');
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
    data: rgb,
    sha256: createHash('sha256').update(rgb).digest('hex'),
    rgbAt(x, y) {
      const k = (y * width + x) * 3;
      return [rgb[k], rgb[k + 1], rgb[k + 2]];
    },
  };
}

const srgbToLin = (u) => (u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4);

function measureBoxEdge(png, yRow = Math.floor(png.height / 2)) {
  const lin = (x) => {
    const [r, g, b] = png.rgbAt(x, yRow);
    return 0.2126 * srgbToLin(r / 255) + 0.7152 * srgbToLin(g / 255) + 0.0722 * srgbToLin(b / 255);
  };
  const bg = lin(20);
  let peak = bg;
  for (let x = 0; x < png.width; x++) peak = Math.max(peak, lin(x));
  const lo = bg + 0.05 * (peak - bg);
  const hi = bg + 0.95 * (peak - bg);
  const mid = bg + 0.5 * (peak - bg);

  let l0 = -1, l1 = -1, r0 = -1, r1 = -1;
  let midL = -1, midR = -1;
  for (let x = 1; x < png.width; x++) {
    const a = lin(x - 1);
    const b = lin(x);
    if (l0 < 0 && b >= lo) l0 = x - 1 + (lo - a) / Math.max(1e-6, b - a);
    if (l1 < 0 && b >= hi) l1 = x - 1 + (hi - a) / Math.max(1e-6, b - a);
    if (midL < 0 && b >= mid) midL = x - 1 + (mid - a) / Math.max(1e-6, b - a);
  }
  for (let x = png.width - 2; x >= 0; x--) {
    const a = lin(x + 1);
    const b = lin(x);
    if (r1 < 0 && b >= lo) r1 = x + 1 - (lo - a) / Math.max(1e-6, b - a);
    if (r0 < 0 && b >= hi) r0 = x + 1 - (hi - a) / Math.max(1e-6, b - a);
    if (midR < 0 && b >= mid) midR = x + 1 - (mid - a) / Math.max(1e-6, b - a);
  }
  const leftEdgePx = (l1 - l0) / 0.9;
  const rightEdgePx = (r1 - r0) / 0.9;
  return {
    leftEdgePx,
    rightEdgePx,
    edgePx: 0.5 * (leftEdgePx + rightEdgePx),
    centerPx: 0.5 * (midL + midR),
    bg,
    peak,
  };
}

async function runPlantedBlurFaults() {
  const chrome = findChromeExecutable();
  const threeRoot = resolveThreePackageRoot();
  const MIME = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.html': 'text/html; charset=utf-8' };
  const HTML = `<!doctype html><html><head><meta charset="utf-8"><script type="importmap">
  {"imports":{"three":"/__three__/build/three.module.js","three/addons/":"/__three__/examples/jsm/","nengine":"/src/index.js"}}
  </script></head><body><script type="module">
  import { createRenderPipeline } from '/src/core/render_pipeline.js';
  import { createScene, SIZE } from '/tests/pixels/motion_blur_test_scene.js';

  function rowProfile(buf, w, h) {
    const y = Math.floor(h / 2);
    const out = [];
    for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4;
      out.push(0.2126 * buf[k] + 0.7152 * buf[k + 1] + 0.0722 * buf[k + 2]);
    }
    return out;
  }

  function centerOf(row) {
    const bg = row[20];
    const peak = Math.max(...row);
    const mid = bg + 0.5 * (peak - bg);
    let l = -1, r = -1;
    for (let x = 1; x < row.length; x++) if (l < 0 && row[x] >= mid) l = x - 1 + (mid - row[x - 1]) / Math.max(1e-6, row[x] - row[x - 1]);
    for (let x = row.length - 2; x >= 0; x--) if (r < 0 && row[x] >= mid) r = x + 1 - (mid - row[x + 1]) / Math.max(1e-6, row[x] - row[x + 1]);
    return 0.5 * (l + r);
  }

  const { director: d1 } = createScene({ width: SIZE, height: SIZE });
  const p1 = createRenderPipeline({ director: d1, width: SIZE, height: SIZE, samples: 16, shutter: 0.5 });
  const gl1 = p1.renderer.getContext();
  p1.renderFrame(20);
  const bGood = new Uint8Array(SIZE * SIZE * 4);
  gl1.readPixels(0, 0, SIZE, SIZE, gl1.RGBA, gl1.UNSIGNED_BYTE, bGood);
  const goodCenter = centerOf(rowProfile(bGood, SIZE, SIZE));

  // Planted 1: uncentered 0..1 moments (shift by +0.25)
  const origEval = d1.evaluate;
  d1.evaluate = (f, opts) => origEval(f, opts && opts.moment ? { moment: opts.moment + 0.25 } : opts);
  p1.renderFrame(20);
  const bShift = new Uint8Array(SIZE * SIZE * 4);
  gl1.readPixels(0, 0, SIZE, SIZE, gl1.RGBA, gl1.UNSIGNED_BYTE, bShift);
  const shiftCenter = centerOf(rowProfile(bShift, SIZE, SIZE));
  p1.dispose();

  // Planted 2: 4 quantized moments inside 16 passes -> staircase derivatives
  const { director: d2 } = createScene({ width: SIZE, height: SIZE });
  const p2 = createRenderPipeline({ director: d2, width: SIZE, height: SIZE, samples: 16, shutter: 0.5 });
  const gl2 = p2.renderer.getContext();
  const origEval2 = d2.evaluate;
  let k2 = 0;
  d2.evaluate = (f, opts) => {
    if (opts && typeof opts.moment === 'number') {
      const q = Math.floor((k2++ % 16) / 4);
      return origEval2(f, { moment: 0.5 * ((q + 0.5) / 4 - 0.5) });
    }
    return origEval2(f, opts);
  };
  p2.renderFrame(20);
  const b4 = new Uint8Array(SIZE * SIZE * 4);
  gl2.readPixels(0, 0, SIZE, SIZE, gl2.RGBA, gl2.UNSIGNED_BYTE, b4);
  p2.dispose();

  const maxStepD2 = (row) => {
    const bg = row[20], peak = Math.max(...row);
    const lo = bg + 0.12 * (peak - bg), hi = bg + 0.88 * (peak - bg);
    let m = 0;
    for (let x = 2; x < row.length - 2; x++) {
      if (row[x] > lo && row[x] < hi) m = Math.max(m, Math.abs(row[x + 1] - 2 * row[x] + row[x - 1]));
    }
    return m;
  };
  const d2Good = maxStepD2(rowProfile(bGood, SIZE, SIZE));
  const d2Four = maxStepD2(rowProfile(b4, SIZE, SIZE));

  await fetch('/done', { method: 'POST', body: JSON.stringify({ goodCenter, shiftCenter, d2Good, d2Four }) });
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
  const profile = mkdtempSync(join(tmpdir(), 'nengine-blur-planted-'));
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

const dir = mkdtempSync(join(tmpdir(), 'nengine-blur-px-'));
try {
  const scenePath = join(HERE, 'motion_blur_test_scene.js');
  const allFrames = [20, 59, 60, 80, 140, 180, 181, 240, 270, 280, 290, 300];

  // 1. Default (no shutter) vs shutter: 0 -> bit-identical
  await captureSharded({
    root: ROOT, scene: scenePath, width: SIZE, height: SIZE, samples: 16,
    stillsOnly: true, frames: allFrames, names: allFrames.map((f) => `def_${f}`),
    dir, workers: 1, force: true, logger: QUIET,
  });
  await captureSharded({
    root: ROOT, scene: scenePath, width: SIZE, height: SIZE, samples: 16, shutter: 0,
    stillsOnly: true, frames: [20, 59, 60, 80], names: ['sh0_20', 'sh0_59', 'sh0_60', 'sh0_80'],
    dir, workers: 1, force: true, logger: QUIET,
  });
  for (const f of [20, 59, 60, 80]) {
    const a = readPng(join(dir, `def_${f}.png`));
    const b = readPng(join(dir, `sh0_${f}.png`));
    ok(a.sha256 === b.sha256, `shutter: 0 differs from default at frame ${f}`);
  }
  console.log('[shutter: 0] bit-identical to default on 4/4 frames');

  // 2. shutter: 0.5 at 16 samples on all test frames
  await captureSharded({
    root: ROOT, scene: scenePath, width: SIZE, height: SIZE, samples: 16, shutter: 0.5,
    stillsOnly: true, frames: allFrames, names: allFrames.map((f) => `sh5_${f}`),
    dir, workers: 1, force: true, logger: QUIET,
  });

  const sharp20 = readPng(join(dir, 'def_20.png'));
  const blur20 = readPng(join(dir, 'sh5_20.png'));
  const mSharp = measureBoxEdge(sharp20);
  const mBlur = measureBoxEdge(blur20);
  const centerShift = Math.abs(mBlur.centerPx - mSharp.centerPx);
  console.log(`[moving box 20 px/f] sharp edge=${mSharp.edgePx.toFixed(2)} px center=${mSharp.centerPx.toFixed(2)}; shutter=0.5 edge=${mBlur.edgePx.toFixed(2)} px (expected 10±2) center=${mBlur.centerPx.toFixed(2)} (shift=${centerShift.toFixed(2)} px)`);
  ok(Math.abs(mBlur.edgePx - 10) <= 2, `blurred edge width ${mBlur.edgePx.toFixed(2)} px outside 10 ± 2 px`);
  ok(centerShift <= 0.75, `moving box center shifted by ${centerShift.toFixed(2)} px`);

  // Mirror reflection blur
  let mirrorDiffs = 0;
  for (let y = 80; y < 180; y++) {
    for (let x = 80; x < 400; x++) {
      const a = sharp20.rgbAt(x, y);
      const b = blur20.rgbAt(x, y);
      if (Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) > 3) mirrorDiffs++;
    }
  }
  console.log(`[mirror blur] ${mirrorDiffs} reflection pixels blurred in upper mirror`);
  ok(mirrorDiffs > 100, `mirror reflection did not blur with shutter=0.5 (changed=${mirrorDiffs})`);

  // 3. Still scene (frame 80, softShadows + mirror) matches shutter: 0 within 1/255
  const still0 = readPng(join(dir, 'def_80.png'));
  const still5 = readPng(join(dir, 'sh5_80.png'));
  let stillWorst = 0;
  for (let i = 0; i < still0.data.length; i++) {
    stillWorst = Math.max(stillWorst, Math.abs(still0.data[i] - still5.data[i]));
  }
  console.log(`[still scene w/ mirror & softShadows] worst channel diff=${stillWorst}/255 (limit 1)`);
  ok(stillWorst <= 1, `still scene differed by ${stillWorst}/255 with shutter=0.5 (limit 1)`);

  // 4. No-mirror moving softShadows scene (frame 140, Repair #5): static pillar + its soft shadow (left 65% of image) stays soft!
  const pilDef = readPng(join(dir, 'def_140.png'));
  const pilBlur = readPng(join(dir, 'sh5_140.png'));
  let pillarShadowWorst = 0;
  let pillarShadowChanged = 0;
  let pebbleMoved = 0;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const a = pilDef.rgbAt(x, y);
      const b = pilBlur.rgbAt(x, y);
      const d = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
      if (x < 340) {
        if (d > pillarShadowWorst) pillarShadowWorst = d;
        if (d > 2) pillarShadowChanged++;
      } else if (d > 3) {
        pebbleMoved++;
      }
    }
  }
  console.log(`[no-mirror softShadows moving, Repair #5] static pillar shadow worstDiff=${pillarShadowWorst}/255 (changed>2: ${pillarShadowChanged} px), moving pebble blurred=${pebbleMoved} px`);
  ok(pillarShadowWorst <= 2, `static pillar soft shadow hardened under shutter=0.5 (worstDiff=${pillarShadowWorst}/255)`);
  ok(pebbleMoved > 20, `moving pebble did not blur on frame 140 (blurred=${pebbleMoved} px)`);

  // 5. Looped segment frame 0 (frame 180) vs frame 1 (frame 181) — Repair #7 symmetric wrap
  const loopDef0 = readPng(join(dir, 'def_180.png'));
  const loopBlur0 = readPng(join(dir, 'sh5_180.png'));
  const loopBlur1 = readPng(join(dir, 'sh5_181.png'));
  const mLoopDef0 = measureBoxEdge(loopDef0);
  const mLoop0 = measureBoxEdge(loopBlur0);
  const mLoop1 = measureBoxEdge(loopBlur1);
  const loopCenterShift = Math.abs(mLoop0.centerPx - mLoopDef0.centerPx);
  console.log(`[loop frame 0, Repair #7] L=${mLoop0.leftEdgePx.toFixed(2)} px R=${mLoop0.rightEdgePx.toFixed(2)} px (frame 1: L=${mLoop1.leftEdgePx.toFixed(2)} R=${mLoop1.rightEdgePx.toFixed(2)}), centerShift=${loopCenterShift.toFixed(2)} px`);
  ok(Math.abs(mLoop0.leftEdgePx - mLoop0.rightEdgePx) <= 1.5, `loop frame 0 asymmetric edges (${mLoop0.leftEdgePx.toFixed(2)} vs ${mLoop0.rightEdgePx.toFixed(2)})`);
  ok(Math.abs(mLoop0.edgePx - 10) <= 2, `loop frame 0 blur width ${mLoop0.edgePx.toFixed(2)} px outside 10±2`);
  ok(loopCenterShift <= 0.75, `loop frame 0 centroid shifted by ${loopCenterShift.toFixed(2)} px`);

  // 6. Non-looped segment frame 0 (frame 240, grey box at y ~ 184) — one-sided forward shutter [0, 0.5]
  const nonLoopBlur0 = readPng(join(dir, 'sh5_240.png'));
  const yGrey = Math.round(SIZE / 2 - (0.28 / (2 * 1.2)) * SIZE); // y=0.78 vs target y=0.50 -> +0.28 m up
  const mNonLoop0 = measureBoxEdge(nonLoopBlur0, yGrey);
  console.log(`[non-loop frame 0, Repair #7] one-sided L=${mNonLoop0.leftEdgePx.toFixed(2)} px R=${mNonLoop0.rightEdgePx.toFixed(2)} px (expected ~10±2 px, no half-blur ghost)`);
  ok(Math.abs(mNonLoop0.leftEdgePx - 10) <= 2 && Math.abs(mNonLoop0.rightEdgePx - 10) <= 2, `non-loop frame 0 edges (${mNonLoop0.leftEdgePx.toFixed(2)}, ${mNonLoop0.rightEdgePx.toFixed(2)}) not full ~10±2 px`);

  // 7. Step appearance at frame 270 (fLocal=30): stationary red box at y ~ 304 must be 100% solid (NO 50% ghost!)
  const stepDef = readPng(join(dir, 'def_270.png'));
  const stepBlur = readPng(join(dir, 'sh5_270.png'));
  const yRed = Math.round(SIZE / 2 + (0.32 / (2 * 1.2)) * SIZE); // y=0.18 vs target y=0.50 -> -0.32 m down
  const redDefRgb = stepDef.rgbAt(Math.floor(SIZE / 2), yRed);
  const redBlurRgb = stepBlur.rgbAt(Math.floor(SIZE / 2), yRed);
  const redDiff = Math.max(Math.abs(redDefRgb[0] - redBlurRgb[0]), Math.abs(redDefRgb[1] - redBlurRgb[1]), Math.abs(redDefRgb[2] - redBlurRgb[2]));
  console.log(`[step appearance f=270] red box sharp=${JSON.stringify(redDefRgb)} vs shutter=0.5=${JSON.stringify(redBlurRgb)} (diff=${redDiff}/255, limit 1)`);
  ok(redDefRgb[0] > 100 && redDefRgb[0] > redDefRgb[2] + 40, `red box must be visible at center (got ${JSON.stringify(redDefRgb)})`);
  ok(redDiff <= 1, `step-appearing red box rendered as ghost under shutter=0.5 (diff=${redDiff}/255)`);

  // 7b. Repair #12: double-blink ON (f=280), double-blink OFF (f=290), and non-loop f=0 hide at 0.01 (f=300)
  const xBlink = Math.round(SIZE / 2 + (0.55 / (2 * 1.2)) * SIZE);
  for (const [label, fr, px, py] of [
    ['double-blink ON f=280', 280, xBlink, yRed],
    ['double-blink OFF f=290', 290, xBlink, yRed],
    ['non-loop f=0 hide@0.01 f=300', 300, Math.floor(SIZE / 2), Math.floor(SIZE / 2)],
  ]) {
    const a = readPng(join(dir, `def_${fr}.png`)).rgbAt(px, py);
    const b = readPng(join(dir, `sh5_${fr}.png`)).rgbAt(px, py);
    const d = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
    console.log(`[${label}, Repair #12] sharp=${JSON.stringify(a)} vs shutter=0.5=${JSON.stringify(b)} (diff=${d}/255)`);
    ok(d <= 1, `${label} ghosted or vanished under shutter=0.5 (diff=${d}/255)`);
  }

  // 8. Cut isolation at frame 59 -> 60
  const cut60Def = readPng(join(dir, 'def_60.png'));
  const cut60Blur = readPng(join(dir, 'sh5_60.png'));
  let cutWorst = 0;
  for (let i = 0; i < cut60Def.data.length; i++) {
    cutWorst = Math.max(cutWorst, Math.abs(cut60Def.data[i] - cut60Blur.data[i]));
  }
  const cut59Blur = readPng(join(dir, 'sh5_59.png'));
  let blueBleed = 0;
  for (let i = 0; i < cut59Blur.data.length; i += 3) {
    if (cut59Blur.data[i + 2] > cut59Blur.data[i] + 30) blueBleed++;
  }
  console.log(`[cut 59->60] frame 60 maxDiff vs sharp=${cutWorst}/255, frame 59 blue bleed=${blueBleed} px`);
  ok(cutWorst <= 1, `frame 60 bled across cut (maxDiff=${cutWorst})`);
  ok(blueBleed === 0, `frame 59 bled world_still across cut (${blueBleed} blue pixels)`);

  // 9. Seeking in three orders gives identical SHA-256 hashes
  const orders = [[15, 20, 25], [25, 20, 15], [20, 25, 15]];
  const hashes = [];
  for (let i = 0; i < orders.length; i++) {
    const ord = orders[i];
    await captureSharded({
      root: ROOT, scene: scenePath, width: 240, height: 240, samples: 8, shutter: 0.5,
      stillsOnly: true, frames: ord, names: ord.map((f) => `seek_${i}_${f}`),
      dir, workers: 1, force: true, logger: QUIET,
    });
    hashes.push(Object.fromEntries(ord.map((f) => [f, readPng(join(dir, `seek_${i}_${f}.png`)).sha256])));
  }
  for (const f of [15, 20, 25]) {
    ok(hashes[0][f] === hashes[1][f] && hashes[0][f] === hashes[2][f], `seek parity failed at frame ${f}`);
  }
  console.log(`[seek parity] 3 orders x 3 frames identical (${hashes[0][20].slice(0, 12)})`);

  // 10. Planted faults: uncentered 0..1 moments & 4 moments
  const planted = await runPlantedBlurFaults();
  const plantedShift = Math.abs(planted.shiftCenter - planted.goodCenter);
  console.log(`[planted blur] uncentered shift=${plantedShift.toFixed(2)} px (expected ~5 px); ramp maxD2 16-moment=${planted.d2Good.toFixed(1)} vs 4-moment=${planted.d2Four.toFixed(1)}`);
  ok(plantedShift >= 3.5, `planted 0..1 moment fault went unnoticed (shift=${plantedShift.toFixed(2)} px)`);
  ok(planted.d2Four > planted.d2Good * 1.5, `planted 4-moment stepping went unnoticed (d2: ${planted.d2Four.toFixed(1)} vs ${planted.d2Good.toFixed(1)})`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`[test_motion_blur_pixels] PASS — ${checks} checks`);
