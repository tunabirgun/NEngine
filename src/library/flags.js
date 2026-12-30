import * as T from '../core/three.js';
import { clamp, ease, hash01, hashSeed, lerp, pi, tau } from '../core/math.js';
import { crossedAnchors } from './ferry_emblem.js';
import { createWindField } from '../kinematics/wind_field.js';
import { expose, uid } from './common.js';
import { ellipse, rectPath, rgb, Sheet } from './streetscape/raster.js';
import { createTextileCraftTexture } from './surface_craft.js';

const fields = { turkish: '#C6162D', municipal: '#15598A', ferry: '#EBA12D', plain: '#F0ECDD' };
const ivory = '#F7F4E9', stock = new WeakMap();
const columns = 45, rows = 14, stride = columns + 1;

function artwork(variant, ground, aspect) {
  // Keep the national emblem circular on custom cuts. On a cut narrower
  // than the hoist, fit the motif to the available width.
  const sx = 1.5 / Math.max(1, aspect), sy = Math.min(1, aspect);
  const sleeve = sx / 30;
  const sheet = new Sheet(1.5, 1, 336).each(() => ground);
  if (variant === 'turkish') {
    // Turkish Flag Law 2893, dimensions A-F in units of hoist height.
    // A starts at the inside of the sleeve. E runs between the two left tangents.
    const outer = 1 / 30 + 1 / 2, inner = outer + 1 / 16;
    const star = inner - 1 / 5 + 1 / 3 + 1 / 8;
    sheet.fill(ellipse(sx * outer, 0.5, sx / 4, sy / 4, 144), ivory)
      .fill(ellipse(sx * inner, 0.5, sx / 5, sy / 5, 144), ground)
      .fill([Array.from({ length: 10 }, (_, i) => {
        const a = i * pi / 5, r = (i % 2 ? (3 - Math.sqrt(5)) / 2 : 1) / 8;
        return [sx * (star - r * Math.cos(a)), 0.5 + sy * r * Math.sin(a)];
      })], ivory);
  } else if (variant === 'municipal') {
    // A three-span bridge above two currents.
    for (const x of [0.49, 0.75, 1.01])
      sheet.line(ellipse(x, 0.54, 0.13, x === 0.75 ? 0.29 : 0.19, 32, pi, tau)[0], 0.052, ivory);
    for (const y of [0.635, 0.725])
      sheet.line(Array.from({ length: 49 }, (_, i) =>
        [0.315 + 0.87 * i / 48, y + 0.021 * Math.sin(tau * i / 16)]), 0.041, '#8FDACD');
  } else if (variant === 'ferry') {
    sheet.fill(rectPath(0, .125, 1.5, .75), ivory);
    crossedAnchors(sheet,.75,.5,.683,ivory);
  }
  sheet.fill(rectPath(0, 0, sleeve, 1), '#E7E1CE')
    .fill(rectPath(sleeve - 0.005, 0, 0.005, 1), '#A99F88')
    .fill(rectPath(sleeve - 0.011, 0, 0.003, 1), ivory, { keep: (_, y) => +(y * 75 % 1 < 0.68) });
  sheet.line([[sleeve, 0.013], [1.487, 0.013], [1.487, 0.987], [sleeve, 0.987]],
    0.004, '#251E19', { alpha: 0.16 });
  return sheet;
}

function bunting(K, variant, color, aspect) {
  // Bound the shared material set to the standard cuts in each atelier.
  const standard = color === fields[variant] && Math.abs(aspect - 1.5) < 1e-9;
  if (standard && stock.get(K)?.has(variant)) return stock.get(K).get(variant);
  const ground = rgb('#' + new T.Color(color).getHexString());
  const { W, H, data } = artwork(variant, ground, aspect);
  // Three by two repeats of the same linen across the dyes, hems and tape.
  const cloth = createTextileCraftTexture('linen', { width: W / 3, height: H / 2, tile: [1 / 3, 1 / 2] });
  const weave = cloth.bumpMap.image;
  for (let y = 0, i = 0; y < H; y++) {
    for (let x = 0; x < W; x++, i += 4) {
      const thread = weave.data[4 * ((y % weave.height) * weave.width + x % weave.width)];
      const light = 1 + (thread - 128) / 1250;
      for (let k = 0; k < 3; k++) data[i + k] *= light;
    }
  }
  const map = new T.DataTexture(new Uint8Array(data.buffer), W, H);
  Object.assign(map, { colorSpace: T.SRGBColorSpace, magFilter: T.LinearFilter,
    minFilter: T.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 4, needsUpdate: true });
  const material = K.mapped(map, 1, 0, { name: 'flag.' + variant, bumpMap: cloth.bumpMap,
    bumpScale: 0.00065, roughnessMap: cloth.roughnessMap });
  if (standard) {
    if (!stock.has(K)) stock.set(K, new Map());
    stock.get(K).set(variant, material);
  }
  return material;
}

function checkWind(wind) {
  if (!Number.isFinite(wind) || wind < 0) throw new RangeError('createFlag: expected nonnegative wind in m/s');
}

/** Bottom of the hoist at the origin, fly along +X. Seek in seconds, yaw in
 * radians about +Y. Overrides apply to one sample and never accumulate. */
export function createFlag(K, parent, opts = {}) {
  const { variant = 'turkish', width = 1.8, height = 1.2, wind = 5, seed = 1,
    x = 0, y = 0, z = 0, yaw = 0, name } = opts;
  if (typeof variant !== 'string' || !Object.hasOwn(fields, variant)) throw new RangeError('createFlag: unknown variant');
  if (![width, height, x, y, z, yaw].every(Number.isFinite) || width <= 0 || height <= 0
      || width > Number.MAX_SAFE_INTEGER || height > Number.MAX_SAFE_INTEGER)
    throw new RangeError('createFlag: expected finite placement and positive dimensions');
  if (typeof seed !== 'string' && !Number.isFinite(seed)) throw new RangeError('createFlag: invalid seed');
  checkWind(wind);

  // Keep the two faces and their narrow returns closed. All copies of a point
  // follow the same material coordinates, including the reverse of the emblem.
  const geometry = new T.BoxGeometry(columns, rows, 2, columns, rows, 1);
  const { position, normal, uv } = geometry.attributes;
  const point = new Uint16Array(position.count), offset = new Float32Array(position.count);
  const surface = new Float32Array(3 * stride * (rows + 1));
  for (let k = 0; k < position.count; k++) {
    const i = (normal.getZ(k) < 0 ? -1 : 1) * position.getX(k) + columns / 2;
    const j = position.getY(k) + rows / 2;
    uv.setXY(k, i / columns, 1 - j / rows);
    point[k] = 3 * (j * stride + i);
    offset[k] = position.getZ(k) * height * (i <= 1 ? 0.0016 : 0.0006);
  }
  // Mirror the back's winding with its grid. Matching diagonals keep opposite
  // faces of a twisted cell apart even when the cloth is thinner than the fold.
  const index = geometry.index.array;
  for (let k = 0; k < index.length; k += 3) {
    if (normal.getZ(index[k]) < 0) [index[k], index[k + 1]] = [index[k + 1], index[k]];
  }
  position.setUsage(T.DynamicDrawUsage);
  normal.setUsage(T.DynamicDrawUsage);
  const material = bunting(K, variant, opts.color ?? fields[variant], width / height);
  const g = K.dynamic(parent, uid('Flag', name), x, y, z);
  const mesh = K.solid(K.mesh(g, geometry, material));
  mesh.name = 'flagCloth';
  mesh.castShadow = mesh.receiveShadow = true;
  Object.assign(mesh.userData, { nxNoBake: true, nxDynamicVertices: true });
  geometry.userData.nxShells = [{ name: mesh.name, start: 0, count: geometry.index.count, solid: true, open: null }];

  const air = createWindField({ speed: 5, toward: 90, roughness: 'open_sea', seed: hashSeed(seed) });
  const phase = tau * hash01(seed, 1), ripple = tau * hash01(seed, 2);
  const step = width / columns, rate = clamp(Math.sqrt(1.8 / width), 0.6, 1.5);
  const twist = Math.min(1, 1.5 * height / width);
  function update(t, { wind: speed = wind, yaw: heading = yaw } = {}) {
    if (!Number.isFinite(t) || Math.abs(t) > Number.MAX_SAFE_INTEGER || !Number.isFinite(heading))
      throw new RangeError('createFlag: expected a safe time in seconds and finite yaw');
    checkWind(speed);
    // Interpolate the damped gust from luff to fly. Crossfade travelling modes
    // as the breeze rises so changing the wind never resets the wave phase.
    const head = air.respond(0, 10, 0, t, 0.82, 0.76) / air.speed;
    const tail = air.respond(width, 10, 0, t, 0.82, 0.76) / air.speed;
    const clock = tau * rate * t;
    for (let j = 0; j <= rows; j++) {
      const v = j / rows, across = (v - 0.5) * twist;
      let px = 0, py = height * v, pz = 0;
      let k = j * stride * 3;
      surface[k++] = px; surface[k++] = py; surface[k++] = pz;
      for (let i = 1; i <= columns; i++) {
        const u = (i - 0.5) / columns, gust = lerp(head, tail, u);
        const local = speed * (1 + gust), slack = 1 / (1 + (local / 2.05) ** 2);
        const fast = ease(3, 10, local), load = (1 - slack) * (0.21 + 0.79 * u);
        const a = tau * 1.09 * u - 0.97 * clock + phase + 0.85 * across - gust;
        const b = tau * 1.64 * u - 1.89 * clock + ripple - 1.16 * across - 1.5 * gust;
        const curl = Math.sin(tau * 2.8 * u - 2.83 * clock + phase + 2.5 * across);
        const fold = Math.sin(tau * (2.6 * u - 0.57 * across) + ripple);
        const turn = 0.86 * slack * fold + load * ((0.92 - 0.61 * fast) * Math.sin(a)
          + (0.27 + 0.48 * fast) * Math.sin(b) + 0.22 * u * curl);
        const pitch = -slack * (1.13 + 0.27 * u) + load * (0.083 * Math.cos(a) + 0.052 * curl);
        // Integrate unit tangents along each strip to keep the cut length,
        // even when gravity gathers the whole fly down alongside the pole.
        const run = step * Math.cos(pitch);
        px += run * Math.cos(turn);
        py += step * Math.sin(pitch);
        pz += run * Math.sin(turn);
        surface[k++] = px; surface[k++] = py; surface[k++] = pz;
      }
    }
    for (let k = 0; k < position.count; k++) {
      const p = point[k];
      position.setXYZ(k, surface[p], surface[p + 1], surface[p + 2] + offset[k]);
    }
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    g.rotation.y = heading;
    return g;
  }
  update(0);
  return expose(g, { update }, {}, { variant, width, height, seed, wind });
}
