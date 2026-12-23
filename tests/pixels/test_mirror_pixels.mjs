#!/usr/bin/env node
/**
 * NEngine Mirror Pixel Test. Needs Chrome or Chromium and a graphics card, so it is not part of `npm test`: `npm run test:pixels`
 *
 * A mirror cuts away what lies behind its glass, but only in its own picture. When that cutting plane leaks into the frame, everything
 * beyond it is missing from one sample and looks partly transparent. The test draws a room with a figure beyond the glass
 *
 *   - with a plain pane, with a mirror, and with a mirror drawn in the old way, in the middle of the first sample;
 *   - at 4 and at 16 samples.
 *
 * Outside the pane the mirror must not change a single pixel, inside it must; the old way must be caught.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { applyCamSpec, createProjector, createStageCamera } from '../../src/core/index.js';
import { captureSharded, findChromeExecutable } from '../../src/capture/capture_sharded.mjs';
import { CAMERA, GLASS } from './mirror_clip_scene.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SIZE = 480;

/** Pixels of an 8-bit PNG without interlacing, as RGB. */
function readPng(file) {
  const b = readFileSync(file);
  const [width, height, depth, kind, , , interlaced] = [b.readUInt32BE(16), b.readUInt32BE(20), b[24], b[25], b[26], b[27], b[28]];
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
  return { width, height, at: (x, y) => out.subarray((y * width + x) * bytes, (y * width + x) * bytes + 3) };
}

// The pane in the picture, a little larger: the drawn outline of the glass is as wide as a few pixels
const camera = createStageCamera();
applyCamSpec(camera, CAMERA, 1);
const project = createProjector(camera, SIZE, SIZE);
const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => project([GLASS.at[0] + (a * GLASS.size[0]) / 2, GLASS.at[1] + (b * GLASS.size[1]) / 2, GLASS.at[2]]).slice(0, 2));
const middle = corners.reduce((m, [x, y]) => [m[0] + x / 4, m[1] + y / 4], [0, 0]);
const inPane = (x, y, margin) => {
  const signs = corners.map(([x0, y0], i) => {
    const [x1, y1] = corners[(i + 1) % 4];
    const side = (px, py) => ((x1 - x0) * (py - y0) - (y1 - y0) * (px - x0)) / Math.hypot(x1 - x0, y1 - y0);
    return side(x, y) * Math.sign(side(...middle));
  });
  return Math.min(...signs) > -margin;
};

function compare(a, b) {
  const r = { outside: 0, outsideChanged: 0, worst: 0, inside: 0, insideChanged: 0 };
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const [p, q] = [a.at(x, y), b.at(x, y)];
      const d = Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]), Math.abs(p[2] - q[2]));
      if (inPane(x + 0.5, y + 0.5, -3)) {
        r.inside++;
        if (d > 0) r.insideChanged++;
      } else if (!inPane(x + 0.5, y + 0.5, 3)) {
        r.outside++;
        if (d > 0) r.outsideChanged++;
        r.worst = Math.max(r.worst, d);
      }
    }
  }
  return r;
}

assert.ok(findChromeExecutable(), 'the pixel test needs Chrome or Chromium');
let checks = 0;
const ok = (value, message) => { checks++; assert.ok(value, message); };
for (const samples of [4, 16]) {
  const dir = mkdtempSync(join(tmpdir(), 'nengine-mirror-'));
  await captureSharded({ root: resolve(HERE, '../..'), scene: join(HERE, 'mirror_clip_scene.js'), width: SIZE, height: SIZE, samples, stillsOnly: true, frames: [0, 1, 2], names: ['plain', 'mirror', 'old'], dir, workers: 1, force: true });
  const [plain, mirror, old] = ['plain', 'mirror', 'old'].map((name) => readPng(join(dir, `${name}.png`)));
  const now = compare(plain, mirror);
  const before = compare(plain, old);
  console.log(`${samples} samples, ${now.outside} pixels outside the pane: ${now.outsideChanged} changed by the mirror; the old way changed ${before.outsideChanged}, by up to ${before.worst} of 255; inside the pane ${now.insideChanged} of ${now.inside} changed`);
  ok(now.outside > 150000 && now.inside > 2000, 'too few pixels compared');
  ok(now.outsideChanged === 0, `the mirror changed ${now.outsideChanged} pixels outside its pane, by up to ${now.worst}`);
  ok(now.insideChanged > 0.5 * now.inside, 'the pane shows no reflection');
  ok(before.outsideChanged > 500, 'planted fault: the leaking plane went unnoticed');
}
console.log(`[test_mirror_pixels] PASS — ${checks} checks`);
