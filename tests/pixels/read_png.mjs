import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

export function readPng(file) {
  const b = readFileSync(file);
  const [width, height, depth, kind, , , interlaced] = [
    b.readUInt32BE(16), b.readUInt32BE(20), b[24], b[25], b[26], b[27], b[28],
  ];
  assert.ok(depth === 8 && (kind === 2 || kind === 6) && !interlaced, 'unexpected PNG');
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
    sha256: createHash('sha256').update(rgb).digest('hex'),
    rgbAt(x, y) {
      const k = (y * width + x) * 3;
      return [rgb[k], rgb[k + 1], rgb[k + 2]];
    },
  };
}
