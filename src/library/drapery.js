/**
 * NEngine Drapery — hanging cloth that gathers, flares and moves in air
 *
 * A panel keeps its cloth: the narrower its heading is drawn, the deeper its folds, because the
 * width of fabric between two rings does not change. Folds are pinched and nearly even at the
 * heading, wander to unequal widths as they fall, and open into a slight flare at the hem.
 *
 * Air bends the panel as it would a sheet of its own weight: at each height the cloth leans until
 * gravity balances the pressure there, and the lean adds up on the way down. The pressure is
 * averaged over the last half second of air, which gives the lag of real cloth and still makes
 * the shape a pure function of the time asked for.
 */

import * as T from '../core/three.js';
import { hash01 } from '../core/math.js';
import { airVelocity } from '../kinematics/wind_field.js';
import { AIR_DENSITY, GRAVITY } from './physical.js';

const PI = Math.PI;
const TAU = PI * 2;
const { sin, cos, sqrt, abs, exp } = Math;

const PER_FOLD = 10;
const ROWS = 22;
const TAPS = 5; // past moments of air behind each shape
const TAP_STEP = 0.12; // s
const LEVELS = 5; // heights at which air is sampled
const DRAG = 1.2;

/**
 * Builds one panel under `parent`, heading at y = 0, running from x = 0 toward `s`. `w` is the
 * width it covers when closed, `drop` its length. `fullness` is cloth width over `w`, `areal`
 * the cloth's own mass (kg/m^2), `back` how far it may swing toward the wall behind it.
 *
 * Returns `{ mesh, shape(gather), air(t, airAt), edge(y, out), ring(i, count) }`. `gather` is the
 * width of the heading in metres. `airAt(x, y, z, t, out)` writes the world air velocity (m/s)
 * at a world point into `out` and returns it; a wind field does as well, and `null` is still air.
 * Nothing is allocated.
 */
export function createDrape(K, parent, material, { w, drop, s = 1, folds = 7, fullness = 1.9, areal = 0.3, thickness = 0.003, back = 0.05, seed = 0 }) {
  const cols = folds * PER_FOLD;
  const wide = cols + 1;
  const count = wide * (ROWS + 1);
  const pos = new Float32Array(count * 6);
  const nrm = new Float32Array(count * 6);
  const uv = new Float32Array(count * 4);

  // Share of the heading and of the hem taken by each fold, and how deep each one runs.
  const spread = (name, amount) => {
    const raw = Array.from({ length: folds }, (_, k) => 1 + amount * (2 * hash01(`${name}.${seed}`, k) - 1));
    const sum = raw.reduce((a, b) => a + b, 0);
    return raw.map((v) => v / sum);
  };
  const head = spread('head', 0.12);
  const hem = spread('hem', 0.46);
  const deep = Array.from({ length: folds }, (_, k) => 0.72 + 0.56 * hash01(`deep.${seed}`, k));
  const phase = new Float64Array(wide);
  const headX = new Float64Array(wide);
  const hemX = new Float64Array(wide);
  const headShare = new Float64Array(wide);
  const hemShare = new Float64Array(wide);
  const depthOf = new Float64Array(wide);
  let a = 0;
  let b = 0;
  for (let k = 0; k < folds; k++) {
    for (let q = 0; q < PER_FOLD + (k === folds - 1 ? 1 : 0); q++) {
      const i = k * PER_FOLD + q;
      const f = q / PER_FOLD;
      phase[i] = TAU * f;
      headX[i] = a + head[k] * f;
      hemX[i] = b + hem[k] * f;
      // Neighbouring folds share their depth and width at the valley between them.
      const next = Math.min(folds - 1, k + 1);
      const prev = Math.max(0, k - 1);
      const mix = f < 0.5 ? 0.5 + f : 1.5 - f;
      const other = f < 0.5 ? prev : next;
      depthOf[i] = deep[k] * mix + deep[other] * (1 - mix);
      headShare[i] = head[k] * mix + head[other] * (1 - mix);
      hemShare[i] = hem[k] * mix + hem[other] * (1 - mix);
    }
    a += head[k];
    b += hem[k];
  }

  const idx = [];
  const back0 = count;
  const face = (p, q, r, t) => idx.push(p, q, r, p, r, t);
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < cols; c++) {
    const [p, q] = [r * wide + c, (r + 1) * wide + c];
    face(p, q, q + 1, p + 1);
    face(back0 + p, back0 + p + 1, back0 + q + 1, back0 + q);
  }
  for (let c = 0; c < cols; c++) { const e = ROWS * wide + c; face(c, c + 1, back0 + c + 1, back0 + c); face(e, back0 + e, back0 + e + 1, e + 1); }
  for (let r = 0; r < ROWS; r++) { const [p, q] = [r * wide, (r + 1) * wide]; face(p, back0 + p, back0 + q, q); face(p + cols, q + cols, back0 + q + cols, back0 + p + cols); }
  if (s < 0) for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
  for (let r = 0; r <= ROWS; r++) for (let c = 0; c <= cols; c++) for (const side of [0, count]) {
    const i = side + r * wide + c;
    uv[i * 2] = (c / cols) * w * fullness;
    uv[i * 2 + 1] = (r / ROWS) * drop;
  }

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new T.BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new T.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.boundingBox = new T.Box3();
  const mesh = K.solid(K.mesh(parent, geo, material));
  // Its vertices are written per frame, so it can neither be merged nor culled by a stale bound.
  mesh.userData.nxNoBake = true;
  mesh.frustumCulled = false;

  const lean = new Float64Array(LEVELS); // tangent of the lean at each level, away from the wall
  const drift = new Float64Array(LEVELS); // the same along the rail
  const velocity = [0, 0, 0];
  const grid = new Float64Array(count * 3);
  let gather = w;
  let gust = 0;
  let clock = 0;
  let source = null; // wind last given, and how it is read
  let velocityAt = null;

  // Displacement at height share `v`: the lean summed from the heading down.
  function sway(v, list) {
    const at = v * (LEVELS - 1);
    let sum = 0;
    for (let l = 0; l < LEVELS - 1; l++) {
      const part = Math.min(1, Math.max(0, at - l));
      if (part <= 0) break;
      sum += part * (list[l] + ((list[l + 1] - list[l]) * part) / 2);
    }
    return (sum * drop) / (LEVELS - 1);
  }
  const outward = (d) => (d < 0 ? -back * (1 - exp(d / back)) : d);

  function rebuild() {
    const full = (w * fullness) / gather;
    const packed = 1 - gather / w;
    for (let r = 0; r <= ROWS; r++) {
      const v = r / ROWS;
      const fall = v * v * (3 - 2 * v);
      // The heading holds the folds shallow; weight lets them fall open below it.
      const open = 0.58 + 0.42 * Math.min(1, v * 3.2);
      const flare = 1 + (0.05 + 0.34 * packed) * v ** 2.6;
      const out = outward(sway(v, lean));
      const along = sway(v, drift);
      const tilt = sqrt(1 + (lean[Math.round(v * (LEVELS - 1))] * 0.7) ** 2);
      for (let c = 0; c <= cols; c++) {
        const u = c / cols;
        const share = headShare[c] + (hemShare[c] - headShare[c]) * fall;
        const width = gather * flare;
        const length = Math.max(1.02, full / flare);
        const amp = (width * share * sqrt(length * length - 1)) / 4;
        const p = phase[c] + 0.5 * fall * sin(3.1 * u * PI + seed) * sin(PI * u);
        const ends = Math.min(1, u * cols * 0.4, (1 - u) * cols * 0.4);
        const fold = amp * open * depthOf[c] * (sin(p) + 0.2 * (1 - fall) * sin(2 * p + 0.6)) * ends;
        const place = headX[c] + (hemX[c] - headX[c]) * fall * 0.85;
        const free = 0.5 + 0.5 * u;
        const ripple = 0.011 * gust * v * sin(TAU * (1.1 * clock - 1.3 * v) + 5 * u + seed);
        const k = (r * wide + c) * 3;
        grid[k] = s * (gather * place + (width - gather) * (u - 0.32)) + along * free;
        grid[k + 1] = (-v * drop) / tilt;
        grid[k + 2] = fold + out * free + ripple + 0.01 * v * sin(2.4 * u * PI + seed * 1.7);
      }
    }
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let r = 0; r <= ROWS; r++) for (let c = 0; c <= cols; c++) {
      const i = r * wide + c;
      const l = (c > 0 ? i - 1 : i) * 3;
      const m = (c < cols ? i + 1 : i) * 3;
      const n = (r > 0 ? i - wide : i) * 3;
      const o = (r < ROWS ? i + wide : i) * 3;
      const ux = grid[m] - grid[l], uy = grid[m + 1] - grid[l + 1], uz = grid[m + 2] - grid[l + 2];
      const vx = grid[o] - grid[n], vy = grid[o + 1] - grid[n + 1], vz = grid[o + 2] - grid[n + 2];
      let nx = vy * uz - vz * uy, ny = vz * ux - vx * uz, nz = vx * uy - vy * ux;
      const len = s * (sqrt(nx * nx + ny * ny + nz * nz) || 1);
      nx /= len; ny /= len; nz /= len;
      const h = thickness / 2;
      const f = i * 3;
      const g = (count + i) * 3;
      const q = i * 3;
      const fx = grid[q] + nx * h, fy = grid[q + 1] + ny * h, fz = grid[q + 2] + nz * h;
      const gx = grid[q] - nx * h, gy = grid[q + 1] - ny * h, gz = grid[q + 2] - nz * h;
      pos[f] = fx; pos[f + 1] = fy; pos[f + 2] = fz;
      pos[g] = gx; pos[g + 1] = gy; pos[g + 2] = gz;
      if (fx < minX) minX = fx; if (fx > maxX) maxX = fx;
      if (gx < minX) minX = gx; if (gx > maxX) maxX = gx;
      if (fy < minY) minY = fy; if (fy > maxY) maxY = fy;
      if (gy < minY) minY = gy; if (gy > maxY) maxY = gy;
      if (fz < minZ) minZ = fz; if (fz > maxZ) maxZ = fz;
      if (gz < minZ) minZ = gz; if (gz > maxZ) maxZ = gz;
      nrm[f] = nx; nrm[f + 1] = ny; nrm[f + 2] = nz;
      // The narrow edges are shaded with the front, or sun on the back would light them as threads.
      const rim = r === 0 || r === ROWS || c === 0 || c === cols ? 1 : -1;
      nrm[g] = rim * nx; nrm[g + 1] = rim * ny; nrm[g + 2] = rim * nz;
    }
    geo.boundingBox.min.set(minX, minY, minZ);
    geo.boundingBox.max.set(maxX, maxY, maxZ);
    geo.boundingSphere = null;
    geo.attributes.position.needsUpdate = true;
    geo.attributes.normal.needsUpdate = true;
  }

  /** Draws the heading to `width` metres. */
  function shape(width) {
    gather = Math.min(w, Math.max(w * 0.12, width));
    rebuild();
  }

  /** Bends the panel under the air of the last half second before `t`. */
  function air(t, wind = null) {
    clock = t;
    gust = 0;
    if (wind !== source) { velocityAt = airVelocity(wind); source = wind; }
    const airAt = velocityAt;
    if (!airAt) { lean.fill(0); drift.fill(0); rebuild(); return; }
    mesh.updateWorldMatrix(true, false);
    const e = mesh.matrixWorld.elements;
    const scale = sqrt(e[8] * e[8] + e[9] * e[9] + e[10] * e[10]) || 1;
    const weight = areal * fullness * GRAVITY;
    for (let l = 0; l < LEVELS; l++) {
      const x = (s * gather) / 2;
      const y = (-drop * (l + 0.5)) / LEVELS;
      const wx = e[0] * x + e[4] * y + e[12];
      const wy = e[1] * x + e[5] * y + e[13];
      const wz = e[2] * x + e[6] * y + e[14];
      let through = 0;
      let sideways = 0;
      for (let k = 0; k < TAPS; k++) {
        const v = airAt(wx, wy, wz, t - k * TAP_STEP - 0.05 * l, velocity);
        const n = (v[0] * e[8] + v[1] * e[9] + v[2] * e[10]) / scale;
        const g = (v[0] * e[0] + v[1] * e[1] + v[2] * e[2]) / scale;
        const share = (2 * (TAPS - k)) / (TAPS * (TAPS + 1));
        through += share * n * abs(n);
        sideways += share * g * abs(g);
        if (k === 0) gust += Math.min(1, sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) / 1.5) / LEVELS;
      }
      const press = (0.5 * AIR_DENSITY * DRAG) / weight;
      const soft = (q) => q / (1 + abs(q) / 0.9); // never past about 40 degrees
      lean[l] = soft(press * through);
      drift[l] = soft(press * sideways * 0.35);
    }
    rebuild();
  }

  /** Free edge at height `y` below the heading, in the panel's own metres. */
  function edge(y, out) {
    const v = Math.min(1, Math.max(0, -y / drop));
    out[0] = s * gather + sway(v, drift);
    out[1] = y;
    out[2] = outward(sway(v, lean));
    return out;
  }

  /** Position along the rail where the heading crosses it for the `i`-th time, from 0 to `folds`, clear of the two edges. */
  const ring = (i) => s * Math.min(gather - 0.006, Math.max(0.006, gather * headX[Math.min(cols, Math.max(0, i) * PER_FOLD)]));

  rebuild();
  return { mesh, folds, shape, air, edge, ring };
}
