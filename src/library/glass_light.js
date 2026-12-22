/**
 * NEngine Glass Light — coloured light that stained windows throw into a room
 *
 * Stained panes stop the renderer's white sun, so what passes them has to be put back in colour.
 * The window's own panes and leads are drawn once into a small transmission map; the parallel
 * rays of the sun or moon carry that map onto the floor and walls, sheared and stretched as real
 * rays would, and clipped where a surface ends. The panes themselves glow with the sky behind
 * them. Furniture does not cut the thrown light.
 *
 * Works with the physical lighting system: pass the same `sky` and `exposure`, and hand `tone`
 * and `tint` on to `createWindowLight` so the shaft and the soft skylight take the colour too.
 */

import * as T from '../core/three.js';
import { linearLuminance } from '../core/light_color.js';

const TEXEL = 0.008; // m
const SUN_WIDTH = 0.0093; // rad, full angular width of the sun and the moon

/** Panes and leads of a stained window in its own XY metres, or `null` for clear glass. */
export const glazingOf = (window) => window?.userData?.info?.glazing ?? null;

/**
 * Light passed by a glazing as `{ width, height, x0, y0, data, tint }`: linear RGB per texel, row
 * 0 at the foot, softened by the sun's own width after `throwLength` metres. `tint` is the mean.
 */
export function transmissionMap(glazing, throwLength = 3) {
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const pane of glazing.panes) for (const [x, y] of pane.points) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const texel = Math.max(TEXEL, Math.max(x1 - x0, y1 - y0) / 480);
  const width = Math.ceil((x1 - x0) / texel) + 6;
  const height = Math.ceil((y1 - y0) / texel) + 6;
  x0 -= 3 * texel;
  y0 -= 3 * texel;
  let data = new Float32Array(width * height * 3);
  // Even-odd scan fill, so holes cost nothing extra.
  const fill = (loops, color) => {
    for (let j = 0; j < height; j++) {
      const y = y0 + (j + 0.5) * texel;
      const cuts = [];
      for (const loop of loops) for (let i = 0; i < loop.length; i++) {
        const [ax, ay] = loop[i];
        const [bx, by] = loop[(i + 1) % loop.length];
        if (ay > y !== by > y) cuts.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
      }
      cuts.sort((p, q) => p - q);
      for (let c = 0; c + 1 < cuts.length; c += 2) {
        for (let i = Math.max(0, Math.ceil((cuts[c] - x0) / texel - 0.5)); i < width && x0 + (i + 0.5) * texel < cuts[c + 1]; i++) {
          const k = (j * width + i) * 3;
          data[k] = color[0]; data[k + 1] = color[1]; data[k + 2] = color[2];
        }
      }
    }
  };
  for (const pane of glazing.panes) fill([pane.points, ...(pane.holes || [])], pane.color);
  for (const lead of glazing.leads) {
    const n = lead.points.length;
    for (let i = 0; i < (lead.closed ? n : n - 1); i++) {
      const [ax, ay] = lead.points[i];
      const [bx, by] = lead.points[(i + 1) % n];
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const [ox, oy] = [(-(by - ay) / len) * (lead.width / 2), ((bx - ax) / len) * (lead.width / 2)];
      fill([[[ax + ox, ay + oy], [bx + ox, by + oy], [bx - ox, by - oy], [ax - ox, ay - oy]]], [0, 0, 0]);
    }
  }
  const tint = [0, 0, 0];
  let lit = 0;
  for (let k = 0; k < data.length; k += 3) { const on = data[k] + data[k + 1] + data[k + 2] > 0; if (on) { lit++; for (let c = 0; c < 3; c++) tint[c] += data[k + c]; } }
  for (let c = 0; c < 3; c++) tint[c] /= Math.max(1, lit);
  // Two box passes approximate the disc of the sun.
  const reach = Math.max(1, Math.round((SUN_WIDTH * throwLength) / 2 / texel));
  for (const [step, line, across] of [[3, width * 3, height], [width * 3, 3, width]]) {
    for (let pass = 0; pass < 2; pass++) {
      const next = new Float32Array(data.length);
      const along = step === 3 ? width : height;
      for (let a = 0; a < across; a++) for (let i = 0; i < along; i++) for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let d = -reach; d <= reach; d++) { const q = i + d; if (q >= 0 && q < along) sum += data[a * line + q * step + c]; }
        next[a * line + i * step + c] = sum / (2 * reach + 1);
      }
      data = next;
    }
  }
  return { width, height, x0, y0, x1: x0 + width * texel, y1: y0 + height * texel, data, tint };
}

/**
 * Lights a stained `window` standing in the frame of `parent` (a room or its shell).
 *
 *   surfaces   planes that can catch the light: `{ origin, u, v, width, height, albedo }`, with
 *              unit axes `u` and `v` whose cross product faces the room, in metres of `parent`.
 *              `floorOf(shell)` gives a shell's floor
 *   depth      metres the panes sit behind the plane of the window's own origin
 *
 * Returns `{ update(sky, exposure, tone), tint, tone(tone), meshes }`. `update` is pure in the
 * sky it is given and allocates nothing; the sun or the moon, whichever is brighter, throws the
 * pattern. `tone(base)` colours a tone function by the glass, for `createWindowLight`.
 */
export function createGlassLight(K, parent, window, { surfaces, throwLength = 3, transmission = 1, glow = 1, name = `${window.name}.light` } = {}) {
  const fn = 'createGlassLight';
  const glazing = glazingOf(window);
  if (!glazing) throw new RangeError(`${fn}: ${window?.name || 'object'} has no stained glazing`);
  if (!Array.isArray(surfaces) || !surfaces.length) throw new RangeError(`${fn}: at least one surface is needed to catch the light`);
  const map = transmissionMap(glazing, throwLength);
  const rgba = new Uint16Array(map.width * map.height * 4);
  for (let i = 0; i < map.width * map.height; i++) {
    for (let c = 0; c < 3; c++) rgba[i * 4 + c] = T.DataUtils.toHalfFloat(map.data[i * 3 + c]);
    rgba[i * 4 + 3] = T.DataUtils.toHalfFloat(1);
  }
  const texture = new T.DataTexture(rgba, map.width, map.height, T.RGBAFormat, T.HalfFloatType);
  texture.magFilter = T.LinearFilter;
  texture.minFilter = T.LinearFilter;
  texture.needsUpdate = true;

  // Window plane in the parent's metres: origin at the map's foot corner, axes along its sides.
  window.updateWorldMatrix(true, false);
  parent.updateWorldMatrix(true, false);
  const local = new T.Matrix4().copy(parent.matrixWorld).invert().multiply(window.matrixWorld);
  const at = (x, y) => new T.Vector3(x, y, glazing.z ?? 0).applyMatrix4(local);
  const corner = at(map.x0, map.y0);
  const right = at(map.x1, map.y0).sub(corner);
  const up = at(map.x0, map.y1).sub(corner);
  const normal = new T.Vector3().crossVectors(right, up);
  const size = [right.length(), up.length()];

  const patches = surfaces.map((s, i) => {
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(8 * 3), 3));
    geometry.setAttribute('uv', new T.BufferAttribute(new Float32Array(8 * 2), 2));
    geometry.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 6, 0, 6, 7]);
    const material = new T.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide, toneMapped: false, fog: false });
    material.name = 'glassLight';
    const mesh = new T.Mesh(geometry, material);
    mesh.name = `${name}.${i}`;
    mesh.frustumCulled = false;
    mesh.visible = false;
    Object.assign(mesh.userData, { nxShadowSet: true, nxNoCollide: true, nxNoBake: true, nxAtmospheric: true, nxOpen: 'sheet', nxNoFrame: true, nxNoOcclude: true });
    parent.add(mesh);
    const u = new T.Vector3(...s.u);
    const v = new T.Vector3(...s.v);
    return { mesh, material, geometry, s, u, v, n: new T.Vector3().crossVectors(u, v).normalize(), o: new T.Vector3(...s.origin) };
  });

  const ray = new T.Vector3();
  const p = new T.Vector3();
  let from = new Float64Array(32);
  let to = new Float64Array(32);
  const white = [1, 1, 1];

  // Shadow of the window rectangle on a surface, clipped to it: `a, b, mapU, mapV` per corner.
  function project(patch) {
    const { s, u, v, n, o } = patch;
    const facing = -ray.dot(n);
    if (facing < 0.02) return 0;
    let count = 4;
    for (let c = 0; c < 4; c++) {
      const mu = c === 1 || c === 2 ? 1 : 0;
      const mv = c > 1 ? 1 : 0;
      p.copy(corner).addScaledVector(right, mu).addScaledVector(up, mv).sub(o);
      const t = p.dot(n) / facing;
      if (t < 0) return 0;
      p.addScaledVector(ray, t);
      from[c * 4] = p.dot(u); from[c * 4 + 1] = p.dot(v); from[c * 4 + 2] = mu; from[c * 4 + 3] = mv;
    }
    for (let side = 0; side < 4; side++) {
      const k = side >> 1;
      const limit = side % 2 ? (k ? s.height : s.width) : 0;
      const sign = side % 2 ? -1 : 1;
      let m = 0;
      for (let i = 0; i < count; i++) {
        const q = i * 4;
        const r = ((i + 1) % count) * 4;
        const da = (from[q + k] - limit) * sign;
        const db = (from[r + k] - limit) * sign;
        if (da >= 0) { for (let e = 0; e < 4; e++) to[m * 4 + e] = from[q + e]; m++; }
        if (da * db < 0) { const w = da / (da - db); for (let e = 0; e < 4; e++) to[m * 4 + e] = from[q + e] + (from[r + e] - from[q + e]) * w; m++; }
      }
      const swap = from; from = to; to = swap;
      count = m;
      if (count < 3) return 0;
    }
    return count;
  }

  function update(sky, exposure, tone = null) {
    const sun = sky.sunLux >= sky.moonLux;
    const lux = (sun ? sky.sunLux : sky.moonLux) * transmission;
    const toward = sun ? sky.sunDir : sky.moonDir;
    const color = tone ? tone(sun ? sky.sunColor : sky.moonColor, 'key') : sun ? sky.sunColor : sky.moonColor;
    ray.set(-toward[0], -toward[1], -toward[2]);
    // Light has to come from behind the glass.
    const through = ray.dot(normal) > 0;
    const y = Math.max(1e-6, linearLuminance(color));
    for (let i = 0; i < patches.length; i++) {
      const patch = patches[i];
      const count = through && lux * exposure.scale > 1e-6 ? project(patch) : 0;
      patch.mesh.visible = count > 0;
      if (!count) continue;
      const { position, uv } = patch.geometry.attributes;
      for (let c = 0; c < 8; c++) {
        const q = Math.min(c, count - 1) * 4;
        p.copy(patch.o).addScaledVector(patch.u, from[q]).addScaledVector(patch.v, from[q + 1]).addScaledVector(patch.n, 0.0025);
        position.setXYZ(c, p.x, p.y, p.z);
        uv.setXY(c, from[q + 2], from[q + 3]);
      }
      position.needsUpdate = true;
      uv.needsUpdate = true;
      // Reflected radiance of a matt surface under the light the glass lets by.
      const radiance = (lux * exposure.scale * -ray.dot(patch.n) * (patch.s.albedo ?? 0.3)) / Math.PI / y;
      patch.material.color.setRGB(color[0] * radiance, color[1] * radiance, color[2] * radiance);
    }
    // Each pane shows the sky behind it, or a little of the sun when that stands in line.
    const nits = sky.skyLux / Math.PI + (through ? 0.012 * lux : 0);
    window.userData.api.setDaylight(Math.min(1.3, nits * exposure.scale * glow));
  }

  const peak = Math.max(...map.tint, 1e-6);
  const tint = Object.freeze(map.tint.map((c) => c / peak));
  return {
    update,
    tint,
    /** Mean transmitted share of white light. */
    transmittance: linearLuminance(map.tint),
    tone: (base = null) => (c, role) => (base ? base(c, role) : c || white).map((v, i) => v * tint[i]),
    meshes: Object.freeze(patches.map((q) => q.mesh)),
    size,
  };
}

/** Floor of a room shell as a light-catching surface. */
export function floorOf(shell, { albedo = 0.25 } = {}) {
  const { width, depth } = shell.userData.info || {};
  if (!(width > 0) || !(depth > 0)) throw new RangeError('floorOf: expected a shell with a width and a depth');
  return { origin: [-width / 2, 0, depth / 2], u: [1, 0, 0], v: [0, 0, -1], width, height: depth, albedo };
}
