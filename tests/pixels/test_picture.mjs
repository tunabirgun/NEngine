/** GPU regression for the composed scene-linear and display passes. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureSharded } from '../../src/capture/capture_sharded.mjs';
import { picture } from '../../showcase/lighting_study.js';
import { readPng } from './read_png.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'nengine-picture-'));
async function shot(name, settings, samples = 4) {
  await captureSharded({
    root, dir, workers: 1, samples, stillsOnly: true, frames: [45], names: [name],
    width: 480, height: 320, scene: resolve(root, 'showcase/lighting_study.js'),
    force: true, logger: { log() {}, warn: console.warn, error: console.error }, ...settings,
  });
  return readPng(join(dir, name + '.png'));
}
try {
  const clear = await shot('clear', { ambientOcclusion: false });
  const standard = await shot('standard', {
    ambientOcclusion: false, scene: resolve(root, 'tests/pixels/lighting_standard.js'),
  });
  const unshadowed = await shot('unshadowed', {
    ambientOcclusion: false, scene: resolve(root, 'tests/pixels/lighting_unshadowed.js'),
  });
  const shaded = await shot('shaded', { ambientOcclusion: 'fine' });
  const hazy = await shot('hazy', { ...picture, colorGrade: false });
  const graded = await shot('graded', picture);
  const silver = await shot('silver', { ...picture, colorGrade: 'silver' }, 1);
  const repeat = await shot('repeat', picture);
  assert.equal(graded.sha256, repeat.sha256, 'repeating the composed settings must reproduce the same pixels');
  let shadedPixels = 0, shifted = 0, far = 0, near = 0, low = 255, high = 0, shadows = 0, surfaces = 0;
  for (let y = 0; y < 320; y++) for (let x = 0; x < 480; x++) {
    const rgb = silver.rgbAt(x,y);
    assert.ok(Math.max(...rgb) - Math.min(...rgb) <= 1, 'silver must be achromatic');
    const a = clear.rgbAt(x,y), b = shaded.rgbAt(x,y), c = hazy.rgbAt(x,y), d = graded.rgbAt(x,y);
    if (unshadowed.rgbAt(x,y)[0] > a[0] + 10) shadows++;
    if (Math.abs(standard.rgbAt(x,y)[0] - a[0]) > 20) surfaces++;
    low = Math.min(low, ...d);
    high = Math.max(high, ...d);
    if (b[0] < a[0] - 2) shadedPixels++;
    if (Math.abs(c[0] - d[0]) > 2) shifted++;
    const change = Math.abs(b[2] - c[2]);
    if (y < 60) far += change;
    if (y >= 260) near += change;
  }
  assert.ok(high - low > 120, 'composed picture should retain highlights and shadow detail');
  assert.ok(shadows > 500, 'shadow maps must attenuate the key light');
  assert.ok(surfaces > 1000, 'physical surfaces and reflections must affect the picture');
  assert.ok(shadedPixels > 200, 'occlusion must darken contacts');
  assert.ok(shifted > 5000, 'grading must affect the picture');
  assert.ok(far > 10000 && far > 5 * near, 'haze must vary with geometry depth');
  console.log('PASS Metal/WebGL picture controls, depth, grade and reproducibility', { shadows, surfaces, shadedPixels, shifted, far, near });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
