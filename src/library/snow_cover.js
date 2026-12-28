/**
 * Regular-grid adaptation of the sky exposure and local stability tests in
 * Paul Fearing, Computer Modelling Of Fallen Snow (SIGGRAPH 2000).
 * https://cgl.ethz.ch/Downloads/Seminar_Arbeiten/2002_03/fearingSiggraph2000.pdf
 */
import * as T from '../core/three.js';
import { REPOSE_ANGLE } from '../kinematics/fallout.js';
import { expose, uid } from './common.js';
import { createField } from './terrain/kit.js';

// A central ray and a small disk of oblique rays looking back into the wind.
function skyExposure({ nx, nz, dx, dz, h }, [wx, wz], spread, steps) {
  const exposure = new Float64Array(h.length);
  const rays = 9;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let r = 0; r < rays; r++) {
    const radius = spread * Math.sqrt(r / (rays - 1));
    const u = (radius * Math.cos(r * goldenAngle) - wx) / dx;
    const v = (radius * Math.sin(r * goldenAngle) - wz) / dz;
    const rate = Math.max(Math.abs(u), Math.abs(v));
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const a = j * (nx + 1) + i;
      let clear = true;
      for (let k = 1; rate && k <= steps; k++) {
        const rise = k / rate;
        const x = i + Math.round(u * rise), z = j + Math.round(v * rise);
        if (x < 0 || z < 0 || x > nx || z > nz) break;
        if (h[z * (nx + 1) + x] > h[a] + rise) {
          clear = false;
          break;
        }
      }
      if (clear) exposure[a]++;
    }
  }
  return exposure.map((n) => n / rays);
}

// Simultaneous transfers across each edge once. Each of four neighbours can
// take at most a quarter of the donor's layer, never any of the ground.
function settle({ nx, nz, dx, dz, h }, depth, change, repose, iterations) {
  const slope = Math.tan(repose * Math.PI / 180);
  function transfer(a, b, limit) {
    const drop = (h[a] + depth[a]) - (h[b] + depth[b]);
    const excess = Math.abs(drop) - limit;
    if (excess <= 0) return;
    const flow = Math.sign(drop) * Math.min((drop > 0 ? depth[a] : depth[b]) / 4, 0.24 * excess);
    change[a] -= flow;
    change[b] += flow;
  }
  for (let pass = 0; pass < iterations; pass++) {
    change.fill(0);
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const a = j * (nx + 1) + i;
      if (i < nx) transfer(a, a + 1, dx * slope);
      if (j < nz) transfer(a, a + nx + 1, dz * slope);
    }
    let most = 0;
    for (let i = 0; i < depth.length; i++) {
      depth[i] += change[i];
      most = Math.max(most, Math.abs(change[i]));
    }
    if (most < 1e-7) break;
  }
}

/**
 * Snow over a createField grid. Drift is [x,z] travel per metre fallen.
 * setDepth takes the absolute open-sky depth in metres, or a row-major array
 * of already deposited depths. setFootfalls accepts sole centres in metres
 * {time, x, z, yaw, scale, surface}, yaw from +Z towards +X. Call setTime
 * in seconds before updating snowfall. Only the snow surface takes prints.
 */
export function createSnowCover(K, parent, opts = {}) {
  const { field, drift = [0, 0], spread = 0.32, steps = 24, iterations = 24,
    repose = REPOSE_ANGLE.snow, color = '#E6EBEF', depth: initial = 0 } = opts;
  const { x0, x1, z0, z1, nx, nz, dx, dz, h, back } = field ?? {};
  if (![x0, x1, z0, z1, dx, dz].every(Number.isFinite) || !(dx > 0 && dz > 0) ||
      ![nx, nz].every((n) => Number.isSafeInteger(n) && n > 0) ||
      dx !== (x1 - x0) / nx || dz !== (z1 - z0) / nz || back?.length !== nx * nz ||
      !(h instanceof Float64Array) || h.length !== (nx + 1) * (nz + 1) || !h.every(Number.isFinite)) {
    throw new RangeError('createSnowCover: expected a finite terrain field from createField');
  }
  if (!Array.isArray(drift) || drift.length !== 2 || !Number.isFinite(drift[0]) || !Number.isFinite(drift[1]) ||
      !Number.isFinite(spread) || spread < 0 || !Number.isSafeInteger(steps) || steps < 1 ||
      !Number.isFinite(repose) || repose < 0 || repose >= 90 || !Number.isSafeInteger(iterations) || iterations < 0) {
    throw new RangeError('createSnowCover: invalid drift, spread, steps, repose angle or iterations');
  }
  function checkDepth(amount) {
    if (Number.isFinite(amount) && amount >= 0) return;
    if ((!Array.isArray(amount) && !ArrayBuffer.isView(amount)) || amount.length !== h.length) {
      throw new RangeError('createSnowCover: expected nonnegative depth or one depth per grid point');
    }
    for (const v of amount) {
      if (!Number.isFinite(v) || v < 0) throw new RangeError('createSnowCover: invalid deposit depth');
    }
  }
  checkDepth(initial);
  const exposure = skyExposure(field, drift, spread, steps);
  const depth = new Float64Array(h.length);
  const change = new Float64Array(h.length);
  const top = createField({ x0, x1, z0, z1, step: [dx, dz] }, () => 0);
  top.back.set(back);
  const geometry = new T.BufferGeometry();
  const pos = new T.Float32BufferAttribute(new Float32Array(3 * h.length), 3);
  geometry.setAttribute('position', pos);
  geometry.setIndex(new T.BufferAttribute(new Uint32Array(6 * nx * nz), 1));
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    pos.setXYZ(j * (nx + 1) + i, top.X(i), 0, top.Z(j));
  }
  const g = K.dynamic(parent, uid('SnowCover', opts.name));
  const mesh = K.mesh(g, geometry, K.mat(color, 0.9, 0, { unique: true }));
  mesh.name = `${g.name}.snow`;
  mesh.castShadow = mesh.receiveShadow = true;
  Object.assign(mesh.userData, { nxOpen: 'sheet', nxNoBake: true, nxNoCollide: true, nxDynamicGeometry: true });

  // Same tread, roll and compression as Blender solver/footprints.py.
  // Store only touched vertices. Re-evaluate on seeks from the settled field.
  let hits = [], seconds = 0;
  const cells = new Map();
  const clamp = x => Math.min(1, Math.max(0, x));
  function indexTracks() {
    for (const i of cells.keys()) pos.setY(i, top.h[i] = h[i] + depth[i]);
    cells.clear();
    for (const { time, x, z, yaw, scale, surface } of hits) {
      if (surface !== 'snow') continue;
      const r = .27 * scale, c = Math.cos(yaw), s = Math.sin(yaw);
      const left = Math.max(0, Math.ceil((x - r - x0) / dx)), right = Math.min(nx, Math.floor((x + r - x0) / dx));
      const start = Math.max(0, Math.ceil((z - r - z0) / dz)), end = Math.min(nz, Math.floor((z + r - z0) / dz));
      for (let j = start; j <= end; j++) for (let i = left; i <= right; i++) {
        const k = j * (nx + 1) + i, d = depth[k];
        if (!d) continue;
        const px = (top.X(i) - x) / scale, pz = (top.Z(j) - z) / scale;
        const u = px * c - pz * s, v = px * s + pz * c;
        const sole = Math.min(Math.hypot(u / .070, (v + .073) / .065), Math.hypot(u / .077, (v - .052) / .101));
        if (sole >= 1.94) continue;
        const tread = clamp((1.2 - sole) / .3);
        const rim = Math.min(.007, d * .25) * Math.exp(-(((sole - 1.43) / .27) ** 2));
        const relief = -Math.min(.027, d) * tread + rim * (1 - tread);
        const strike = time + .041 * clamp((v + .11) / .26);
        const old = cells.get(k);
        if (!old || (relief < 0 && old.relief >= 0) || ((relief < 0) === (old.relief < 0) && strike < old.strike))
          cells.set(k, { strike, relief });
      }
    }
    return setTime(seconds, true);
  }

  function setFootfalls(events) {
    hits = Array.from(events, ({ time, x, z, yaw = 0, scale = 1, surface = 'snow' }) => {
      if (![time, x, z, yaw, scale].every(Number.isFinite) || scale <= 0 || !surface)
        throw new RangeError('Expected finite footfalls with positive scale and a surface');
      return { time, x, z, yaw, scale, surface };
    }).sort((a, b) => a.time - b.time);
    return indexTracks();
  }

  function setTime(t, dirty = false) {
    if (!Number.isFinite(t)) throw new RangeError('Expected finite seconds');
    seconds = t;
    for (const [i, { strike, relief }] of cells) {
      const y = h[i] + depth[i] + relief * clamp((t - strike) / .042);
      if (top.h[i] !== y) {
        dirty = true;
        pos.setY(i, top.h[i] = y);
      }
    }
    if (dirty) {
      pos.needsUpdate = true;
      geometry.computeVertexNormals();
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
    }
    return g;
  }

  function setDepth(amount) {
    checkDepth(amount);
    if (typeof amount === 'number') {
      for (let i = 0; i < depth.length; i++) depth[i] = amount * exposure[i];
    } else {
      depth.set(amount);
    }
    settle(field, depth, change, repose, iterations);
    for (let i = 0; i < depth.length; i++) pos.setY(i, top.h[i] = h[i] + depth[i]);
    // Match the terrain diagonals and omit bare triangles to avoid z-fighting.
    let count = 0;
    function face(a, b, c) {
      if (!(depth[a] || depth[b] || depth[c])) return;
      geometry.index.array[count++] = a;
      geometry.index.array[count++] = b;
      geometry.index.array[count++] = c;
    }
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, d = a + nx + 1, c = d + 1;
      if (back[j * nx + i]) { face(a, d, b); face(b, d, c); }
      else { face(a, d, c); face(a, c, b); }
    }
    geometry.index.array.fill(0, count);
    geometry.setDrawRange(0, count);
    geometry.index.needsUpdate = true;
    mesh.visible = count > 0;
    return indexTracks();
  }
  setDepth(initial);
  return expose(g, { setDepth, setFootfalls, setTime, heightAt: top.heightAt }, {}, { kind: 'snow_cover', depth, exposure, mesh });
}
