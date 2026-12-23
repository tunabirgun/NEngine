/**
 * NEngine Kerbs and Gullies
 *
 *   createKerb(K, parent, { from: [1.5, -3], to: [1.5, 3], ground: street.userData.api.heightAt, seed: 4 });
 *   createGully(K, parent, { at: [-1.35, -2.6], ground: street.userData.api.heightAt });
 *
 * Kerbstones differ in length and stone, follow the ground from end to end and can be lowered at a crossing. A gully is a
 * cast grate over a real shaft; leave its opening in the paving with `createPaving({ gullies: [{ at, size }] })`.
 */

import * as T from '../../core/three.js';
import { hash2 } from '../../core/math.js';
import { uid } from '../common.js';
import { createSheetAtlas } from './atlas.js';
import { fbm, mix, noise, rgb, step } from './raster.js';
import { stoneSpec, stoneTint } from './stones.js';

const { ceil, floor, hypot, max, min } = Math;

/** Widest slot of a grate that people walk over, m: ADA Standards (2010) 302.3. */
export const GRATE_OPENING_MAX = 0.013;
/** Usual height of a kerb over the road, m: Buckinghamshire Council, Technical design information, which also lowers it to 0 to 6 mm at crossings. */
export const KERB_UPSTAND = 0.125;

/**
 * A row of kerbstones along a straight line.
 *
 * @param {object} o
 * @param {number[]} o.from - `[x, z]` of the start, on the middle line of the kerb
 * @param {number[]} o.to - `[x, z]` of the end
 * @param {Function} o.ground - `(x, z) => y` of the road beside it
 * @param {number} [o.upstand] - Height over the road
 * @param {number} [o.width] - 0.15 for a modern kerb, about 0.30 for old granite ones
 * @param {number[]} [o.lengths] - Shortest and longest stone, measured along the slope
 * @param {string[]} [o.stones] - Keys of the register to pick from
 * @param {object[]} [o.drops] - Lowered stretches: `[{ at, width, upstand = 0.006 }]`, `at` in metres from the start
 * @param {object} [o.special] - Single stones by number: `{ 5: { stone, paint: '#B68C2C' } }`
 * @param {object} [o.atlas] - A sheet atlas shared by a street; finish it yourself
 */
export function createKerb(K, parent, {
  name: given = null, from, to, ground = () => 0, upstand = KERB_UPSTAND, width = 0.15, bury = 0.12, lengths = [0.45, 0.95], gap = 0.008, radius = 0.014,
  stones = ['granite', 'granite', 'granite', 'warmGranite', 'basalt'], drops = [], special = {}, wear = 1, seed = 1, year = null, place = null, atlas: shared = null,
}) {
  const name = uid('Kerb', given);
  const plan = hypot(to[0] - from[0], to[1] - from[1]);
  if (!(plan > lengths[0])) throw new RangeError('createKerb: the kerb is shorter than one stone');
  if (!(lengths[0] > 0.1 && lengths[1] >= lengths[0])) throw new RangeError('createKerb: lengths must be [shortest, longest]');
  stones.forEach(stoneSpec);
  const dir = [(to[0] - from[0]) / plan, (to[1] - from[1]) / plan];
  const roadAt = (s) => ground(from[0] + dir[0] * s, from[1] + dir[1] * s);
  // Lowered stretches end in stones that slope from one height to the other
  const ends = [0, plan];
  for (const d of drops) {
    if (!(d.at - d.width / 2 > 0.3 && d.at + d.width / 2 < plan - 0.3)) throw new RangeError('createKerb: a lowered stretch needs 0.3 m of kerb at each end');
    ends.push(d.at - d.width / 2 - 0.45, d.at - d.width / 2, d.at + d.width / 2, d.at + d.width / 2 + 0.45);
  }
  ends.sort((a, b) => a - b);
  const heightOver = (s) => drops.reduce((h, d) => {
    const out = Math.abs(s - d.at) - d.width / 2;
    return min(h, mix(d.upstand ?? 0.006, upstand, min(1, max(0, out / 0.45))));
  }, upstand);
  const walked = (a, b) => hypot(b - a, roadAt(b) - roadAt(a));
  const cuts = [0];
  let n = 0;
  for (let k = 0; k + 1 < ends.length; k++) {
    const [a, b] = [max(0, ends[k]), min(plan, ends[k + 1])];
    const long = walked(a, b);
    if (long < 0.05) continue;
    const sizes = [];
    let sum = 0;
    while (sum < long - lengths[0] * 0.5) {
      sizes.push(mix(lengths[0], lengths[1], hash2(n++, 7, seed)));
      sum += sizes.at(-1);
    }
    let s = a;
    for (const l of sizes) { // the run is stretched or pressed a little so that the last stone fits
      s += ((b - a) * l) / sum;
      cuts.push(s);
    }
    cuts[cuts.length - 1] = b;
  }

  const atlas = shared ?? createSheetAtlas(K, { width: 1024 });
  const g = K.anchor(parent, name, from[0], 0, from[1]);
  g.rotation.y = Math.atan2(-dir[1], dir[0]);
  const record = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [a, b] = [cuts[i], cuts[i + 1]];
    const own = special[i] ?? {};
    const kind = own.stone ?? stones[floor(hash2(i, 9, seed) * stones.length)];
    const paint = own.paint ? rgb(own.paint) : null;
    const q = { kind, h1: hash2(i, 11, seed), h2: hash2(i, 12, seed), x: 0, z: 0 };
    const h = upstand + bury;
    const run = b - a - gap;
    const l = walked(a, b) - gap;
    const face = atlas.face(l, width + h, (sheet) => sheet.each((u, v) => {
      const c = stoneTint(q, u + i * 3, v);
      const edge = 0.86 + 0.14 * step(0, 0.014, min(u, l - u));
      const worn = 1 + wear * (0.12 * (noise(u * 5 + i, v * 9, seed) - 0.5) + 0.10 * (fbm(u * 17 + i * 3, v * 17, seed + 2) - 0.5));
      const foot = 1 - 0.16 * step(width + upstand * 0.55, width + upstand, v); // splashed dirt at the road
      const keep = paint ? step(0.62, 0.46, 0.55 * fbm(u * 11, v * 13, seed + 4) + 0.45 * noise(u * 44, v * 44, seed + 5)) : 0;
      return c.map((t, k) => mix(t, paint ? paint[k] : 0, keep) * edge * worn * foot);
    }), { ppm: 200 });
    const geo = K.roundedBox(new T.Group(), atlas.mats.matte, 0, 0, 0, run, h, width, { radius }).geometry.clone();
    const p = geo.attributes.position;
    const normal = geo.attributes.normal;
    const uv = new Float32Array(p.count * 2);
    const inner = (t) => min(0.985, max(0.015, t));
    for (let k = 0; k < p.count; k++) {
      const [x, y, z] = [p.getX(k), p.getY(k), p.getZ(k)];
      const s = a + gap / 2 + x + run / 2;
      // The picture runs along the stone, over the top from the back edge and down the face, on both sides alike
      const down = h / 2 - y;
      const end = Math.abs(normal.getX(k)) > 0.7; // the ends show a cut face of the same stone
      uv[2 * k] = inner(end ? (z + width / 2) / l + 0.1 : x / run + 0.5);
      uv[2 * k + 1] = 1 - inner((down < radius * 1.2 && !end ? z + width / 2 : width + down) / (width + h));
      p.setXYZ(k, s, roadAt(s) + (y > 0 ? heightOver(s) + (y - h / 2) : y + h / 2 - bury), z);
    }
    geo.setAttribute('uv', new T.BufferAttribute(uv, 2));
    geo.computeVertexNormals();
    const m = atlas.piece(g, geo, [[0, p.count, face, false]], 'matte');
    m.name = `${name}.${i}`;
    const top = (s) => roadAt(s) + heightOver(s);
    record.push({ from: a, to: b, length: l, stone: kind, painted: Boolean(paint), top: [top(a), top(b)], over: [heightOver(a), heightOver(b)] });
  }
  if (!shared) atlas.finish(g);
  g.userData.nxKerb = { from, to, plan, gap, width, lengths, upstand, drops, year, place, stones: record, road: roadAt };
  return g;
}

/**
 * A cast grate over a shaft, lying in the paving.
 *
 * @param {object} o
 * @param {number[]} o.at - `[x, z]` of its middle, the same as in `createPaving({ gullies })`
 * @param {Function} o.ground - Height of the paving; the grate takes its slope
 * @param {number|number[]} [o.size] - Outer size of the frame along x and z
 * @param {'x'|'z'} [o.travel] - The way people and wheels pass: the slots lie across it
 * @param {number} [o.slot] - Width of the slots
 */
export function createGully(K, parent, { name: given = null, at: [x, z], ground = () => 0, size = 0.3, travel = 'z', slot = 0.012, bar = 0.016, frame = 0.026, depth = 0.3, tone = '#45423F', seed = 1, atlas: shared = null }) {
  const name = uid('Gully', given);
  const [w, d] = Array.isArray(size) ? size : [size, size];
  if (!(slot > 0.004 && slot < 0.08 && w > 4 * frame && d > 4 * frame)) throw new RangeError('createGully: slot or size is out of range');
  const atlas = shared ?? createSheetAtlas(K, { width: 256 });
  // Just outside the frame, where the paving meets it
  const [l, r, n, f] = [ground(x - w / 2, z), ground(x + w / 2, z), ground(x, z - d / 2), ground(x, z + d / 2)];
  const top = (l + r + n + f) / 4 - 0.001;
  const g = atlas.ground(parent, x, top, z, { pitchX: Math.atan((r - l) / w), pitchZ: Math.atan((f - n) / d), name });
  const rust = (W, H) => atlas.face(W, H, (s) => {
    const c = rgb(tone);
    s.each((u, v) => {
      const k = 12 * (noise(u * 30, v * 30, seed) - 0.5);
      const a = 0.4 * step(0.5, 0.75, fbm(u * 14, v * 14, seed + 1));
      return [mix(c[0] + k, 112, a), mix(c[1] + k, 82, a), mix(c[2] + k, 62, a)];
    });
  }, { ppm: 200 });
  const iron = (px, py, a, b) => atlas.box(g, tone, px, py, -0.014, a, b, 0.028, { metal: true, faces: { pz: rust(a, b) } });
  iron(0, d / 2 - frame / 2, w, frame).name = `${name}.frame`;
  iron(0, -d / 2 + frame / 2, w, frame).name = `${name}.frame`;
  iron(w / 2 - frame / 2, 0, frame, d - 2 * frame).name = `${name}.frame`;
  iron(-w / 2 + frame / 2, 0, frame, d - 2 * frame).name = `${name}.frame`;
  // Bars run across the way people pass; the slots between them are equal
  const across = travel === 'z';
  const [long, span] = across ? [w - 2 * frame, d - 2 * frame] : [d - 2 * frame, w - 2 * frame];
  const count = ceil((span - slot) / (slot + bar));
  const open = (span - count * bar) / (count + 1);
  for (let i = 0; i < count; i++) {
    const c = -span / 2 + open * (i + 1) + bar * (i + 0.5);
    (across ? iron(0, c, long + 0.002, bar) : iron(c, 0, bar, long + 0.002)).name = `${name}.bar`;
  }
  const wall = 0.012;
  for (const s of [-1, 1]) {
    atlas.box(g, '#2B2926', s * (w / 2 - wall / 2), 0, -0.028 - depth / 2, wall, d, depth).name = `${name}.shaft`;
    atlas.box(g, '#2B2926', 0, s * (d / 2 - wall / 2), -0.028 - depth / 2, w - 2 * wall, wall, depth).name = `${name}.shaft`;
  }
  atlas.box(g, '#161514', 0, 0, -0.028 - depth + 0.006, w - 2 * wall, d - 2 * wall, 0.012).name = `${name}.floor`;
  if (!shared) atlas.finish(g);
  g.userData.nxGully = { at: [x, z], size: [w, d], slot: open, bars: count, travel, slotsAcross: across ? 'x' : 'z', top, slope: [(r - l) / w, (f - n) / d] };
  return g;
}
