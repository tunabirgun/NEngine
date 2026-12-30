#!/usr/bin/env node
/**
 * NEngine Clean Contour Pixel Test. Needs Chrome/Chromium + GPU (not part of `npm test`).
 *
 * Proves on real `talking_scene.js` and `haircut_scene.js` renders:
 *   1. Default (`cleanContour` omitted vs `cleanContour: false`) is bit-identical (SHA-256).
 *   2. Today's default shows the outline echo beside trousers on wall (dx=4..8) and floor
 *      (bright band dx=2..3 + dark echo dx=8), beside the sleeve, and beside the haircut torso.
 *   3. `cleanContour: true` eliminates every one of those echoes to 0/255 across the entire
 *      background strip while preserving real wall-floor contact shading and composing cleanly
 *      with `surround: { radius: 0.35 }`.
 */

import assert from 'node:assert/strict';
import { readPng } from './read_png.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureSharded, findChromeExecutable } from '../../src/capture/capture_sharded.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const QUIET = { log() {}, warn() {}, error: console.error };

function maxStripDeviation(png, y, xStart, xEnd, refX) {
  const ref = png.rgbAt(refX, y);
  let worst = 0;
  let signedPeak = 0;
  for (let x = xStart; x <= xEnd; x++) {
    const p = png.rgbAt(x, y);
    for (let c = 0; c < 3; c++) {
      const d = p[c] - ref[c];
      if (Math.abs(d) > worst) {
        worst = Math.abs(d);
        signedPeak = d;
      }
    }
  }
  return { worst, signedPeak };
}

// The strip starts two pixels right of the outline, wherever the clothes hang.
function outlineLeftOf(png, y, refX) {
  let x = refX;
  while (x > 0 && maxStripDeviation(png, y, x, x, refX).worst <= 20) x--;
  assert.ok(x > 0, `no outline left of ${refX} in row ${y}`);
  return x;
}

assert.ok(findChromeExecutable(), 'the pixel test needs Chrome or Chromium');
let checks = 0;
const ok = (cond, msg) => { checks++; assert.ok(cond, msg); };

const dir = mkdtempSync(join(tmpdir(), 'nengine-clean-contour-'));
try {
  const talking = join(ROOT, 'showcase', 'talking_scene.js');
  const haircut = join(ROOT, 'showcase', 'haircut_scene.js');

  await captureSharded({
    root: ROOT, scene: talking, width: 1080, height: 1440, samples: 16,
    stillsOnly: true, frames: [120], names: ['talk_default'], dir, workers: 1, force: true, logger: QUIET,
  });
  await captureSharded({
    root: ROOT, scene: talking, width: 1080, height: 1440, samples: 16, cleanContour: false,
    stillsOnly: true, frames: [120], names: ['talk_false'], dir, workers: 1, force: true, logger: QUIET,
  });
  await captureSharded({
    root: ROOT, scene: talking, width: 1080, height: 1440, samples: 16, cleanContour: true,
    stillsOnly: true, frames: [120], names: ['talk_clean'], dir, workers: 1, force: true, logger: QUIET,
  });
  await captureSharded({
    root: ROOT, scene: talking, width: 1080, height: 1440, samples: 16, cleanContour: true, surround: { radius: 0.35 },
    stillsOnly: true, frames: [120], names: ['talk_both'], dir, workers: 1, force: true, logger: QUIET,
  });
  await captureSharded({
    root: ROOT, scene: haircut, width: 1080, height: 1440, samples: 16,
    stillsOnly: true, frames: [200], names: ['hair_default'], dir, workers: 1, force: true, logger: QUIET,
  });
  await captureSharded({
    root: ROOT, scene: haircut, width: 1080, height: 1440, samples: 16, cleanContour: true,
    stillsOnly: true, frames: [200], names: ['hair_clean'], dir, workers: 1, force: true, logger: QUIET,
  });

  const talkDef = readPng(join(dir, 'talk_default.png'));
  const talkFalse = readPng(join(dir, 'talk_false.png'));
  const talkClean = readPng(join(dir, 'talk_clean.png'));
  const talkBoth = readPng(join(dir, 'talk_both.png'));
  const hairDef = readPng(join(dir, 'hair_default.png'));
  const hairClean = readPng(join(dir, 'hair_clean.png'));

  ok(talkDef.sha256 === talkFalse.sha256, 'cleanContour: false must be bit-identical to default');

  const cases = [
    ['talk wall right of trouser', talkDef, talkClean, 920, 700, 5],
    ['talk floor right of trouser', talkDef, talkClean, 1100, 700, 5],
    ['talk wall right of sleeve', talkDef, talkClean, 500, 820, 3],
    ['hair wall right of torso', hairDef, hairClean, 950, 1030, 4],
  ];
  for (const [label, before, after, y, refX, minBefore] of cases) {
    const x0 = outlineLeftOf(before, y, refX) + 2;
    const x1 = x0 + 10;
    const b = maxStripDeviation(before, y, x0, x1, refX);
    const a = maxStripDeviation(after, y, x0, x1, refX);
    console.log(`[${label}] before worst=${b.worst} (peak=${b.signedPeak}), after cleanContour worst=${a.worst}`);
    ok(b.worst >= minBefore, `expected pre-existing echo >= ${minBefore} in "${label}", got ${b.worst}`);
    ok(a.worst <= 1, `echo remained after cleanContour in "${label}": worst=${a.worst}`);
  }

  const cornerClean = talkClean.rgbAt(750, 1030)[0];
  const cornerBoth = talkBoth.rgbAt(750, 1030)[0];
  const sleeveStart = outlineLeftOf(talkDef, 500, 820) + 2;
  const sleeveBoth = maxStripDeviation(talkBoth, 500, sleeveStart, sleeveStart + 11, 820);
  console.log(`[cleanContour + surround] corner R=${cornerClean} -> ${cornerBoth}, sleeve strip worst=${sleeveBoth.worst}`);
  ok(cornerClean - cornerBoth >= 15, `combined cleanContour+surround must shade wall-floor corner (drop=${cornerClean - cornerBoth})`);
  ok(sleeveBoth.worst <= 1, `combined cleanContour+surround must have no sleeve echo (worst=${sleeveBoth.worst})`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`[test_clean_contour_pixels] PASS — ${checks} checks`);
