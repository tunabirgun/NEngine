import { hashSeed } from '../core/math.js';
import { fbm, mix, noise, step } from './streetscape/raster.js';

// Amplify shallow slopes for byte precision and undo it with the material's normalScale.
const normalScale = 0.125;

// Differentiate in metres. The opposite eave is never a neighbour, even at the edges.
function reliefNormals(height, w, h, dx, dz) {
  const normal = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    const back = Math.max(0, j - 1), front = Math.min(h - 1, j + 1);
    for (let i = 0; i < w; i++) {
      const left = Math.max(0, i - 1), right = Math.min(w - 1, i + 1);
      const nx = (height[j*w + left] - height[j*w + right]) / ((right - left) * dx);
      const nz = (height[back*w + i] - height[front*w + i]) / ((front - back) * dz);
      const scale = 127.5 / Math.sqrt(normalScale*normalScale + nx*nx + nz*nz);
      const k = 4 * (j*w + i);
      normal[k] = Math.round(127.5 + nx * scale);
      normal[k+1] = Math.round(127.5 + nz * scale);
      normal[k+2] = Math.round(127.5 + normalScale * scale);
      normal[k+3] = 255;
    }
  }
  return normal;
}

/**
 * Use one material for the whole roof, including seams. In local metres,
 * u = (x - xMin) / width and v = (z - zMin) / depth. Runoff follows the shorter axis.
 */
export function createRoofMetal(K, { width, depth, seed = 1729, finish = 'verdigris' } = {}) {
  if (![width, depth].every(n => Number.isFinite(n) && n > 0))
    throw new RangeError('Expected positive roof dimensions in metres');
  if (finish !== 'verdigris' && finish !== 'zinc') throw new RangeError('Unknown roof metal finish');
  if (!Number.isFinite(seed) && typeof seed !== 'string') throw new TypeError('Expected a numeric or string seed');

  const { T } = K;
  const zinc = finish === 'zinc', s = hashSeed(seed);
  const ppm = Math.min(48, 1536 / Math.max(width, depth));
  const w = Math.max(2, Math.round(width * ppm)), h = Math.max(2, Math.round(depth * ppm));
  const dx = width / w, dz = depth / h;
  const color = new Uint8Array(w * h * 4), packed = new Uint8Array(w * h * 4);
  const height = new Float32Array(w * h);
  for (let j = 0; j < h; j++) {
    const z = (j + 0.5) * dz;
    for (let i = 0; i < w; i++) {
      const x = (i + 0.5) * dx, k = 4 * (j*w + i);
      // Rotate the broad washes off the seam grid. Runoff bends slightly within each wash.
      const wash = fbm(0.32*x + 0.18*z, 0.32*z - 0.18*x, s) - 0.5;
      const across = width < depth ? z : x, down = width < depth ? x : z;
      const streak = noise(9*across + 1.4*wash, 0.85*down, s+19) - 0.5;
      const grain = noise(6.4*x - 4.8*z, 6.4*z + 4.8*x, s+31) - 0.5;
      const tone = 45*wash + 14*streak + 7*grain;
      const wear = step(0.2, 0.72, grain + 0.35*streak - 0.57*wash);
      if (zinc) {
        color[k] = Math.round(171 + 0.72*tone);
        color[k+1] = Math.round(178 + 0.72*tone);
        color[k+2] = Math.round(181 + 0.68*tone);
      } else {
        color[k] = Math.round(mix(94 + 0.8*tone, 168, wear));
        color[k+1] = Math.round(mix(139 + tone, 123, wear));
        color[k+2] = Math.round(mix(127 + tone + 9*wash, 88, wear));
      }
      color[k+3] = 255;
      const oxide = 0.18*wash + 0.09*streak + 0.05*grain;
      const rough = (zinc ? 0.51 : 0.66) + oxide;
      const metal = (zinc ? 0.48 : 0.12) - 0.13*wash;
      packed[k] = 255;
      packed[k+1] = Math.round(255 * mix(rough, 0.36, wear));
      packed[k+2] = Math.round(255 * mix(metal, 0.68, wear));
      packed[k+3] = 255;
      height[j*w + i] = 0.024*oxide - 0.0012*wear;
    }
  }
  function texture(data, colorSpace = T.NoColorSpace) {
    const map = new T.DataTexture(data, w, h);
    map.colorSpace = colorSpace;
    map.magFilter = T.LinearFilter;
    map.minFilter = T.LinearMipmapLinearFilter;
    map.generateMipmaps = true;
    map.anisotropy = 8;
    map.needsUpdate = true;
    return map;
  }
  const orm = texture(packed);
  return K.mat('#FFFFFF', 1, 1, {
    name: finish, map: texture(color, T.SRGBColorSpace),
    roughnessMap: orm, metalnessMap: orm, normalMap: texture(reliefNormals(height, w, h, dx, dz)),
    normalScale: new T.Vector2(normalScale, normalScale),
  });
}
