/** Physical finish presets and caller-owned maps for Three.js materials. */
import * as T from './three.js';

const finish = (color, roughness, metalness = 0, layers = {}) =>
  Object.freeze({ color, roughness, metalness, ...layers });

// Starting values for the catalogue's finishes, in perceptual roughness units.
export const PBR_FINISHES = Object.freeze({
  oak: finish('#94633C', 0.52, 0, { clearcoat: 0.2, clearcoatRoughness: 0.34 }),
  walnut: finish('#68442C', 0.44, 0, { clearcoat: 0.45, clearcoatRoughness: 0.24 }),
  floorboard: finish('#895B38', 0.55, 0, { clearcoat: 0.32, clearcoatRoughness: 0.31 }),
  mahogany: finish('#6A3626', 0.4, 0, { clearcoat: 0.6, clearcoatRoughness: 0.2 }),
  ebony: finish('#221C19', 0.32, 0, { clearcoat: 0.55, clearcoatRoughness: 0.17 }),
  pine: finish('#B69264', 0.63),
  bamboo: finish('#C0A06C', 0.45, 0, { clearcoat: 0.35, clearcoatRoughness: 0.27 }),
  ashlar: finish('#827D72', 0.82),
  brick: finish('#624032', 0.85),
  tile: finish('#6F6A60', 0.44, 0, { clearcoat: 0.8, clearcoatRoughness: 0.22 }),
  wetSlate: finish('#3E4042', 0.48, 0, { clearcoat: 0.72, clearcoatRoughness: 0.1 }),
  marble: finish('#DEDAD2', 0.28, 0, { ior: 1.52 }),
  porcelain: finish('#D9D4CA', 0.33, 0, { clearcoat: 0.95, clearcoatRoughness: 0.12 }),
  steel: finish('#BCC0C1', 0.36, 1),
  stainless: finish('#BFC1BF', 0.31, 1, { anisotropy: 0.68 }),
  chrome: finish('#D3D3D2', 0.13, 1),
  bronzeDark: finish('#996B48', 0.42, 1),
  brass: finish('#E2C17C', 0.31, 1),
  gold: finish('#FFD780', 0.24, 1),
  copper: finish('#F1B799', 0.32, 1),
  castIron: finish('#737674', 0.64, 1),
  silver: finish('#FAF9F6', 0.18, 1),
  woolTwill: finish('#4A4641', 0.88, 0, { sheen: 0.46, sheenColor: '#CFC4B5', sheenRoughness: 0.82 }),
  linen: finish('#A8A092', 0.82, 0, { sheen: 0.27, sheenColor: '#F2E5CF', sheenRoughness: 0.73 }),
  velvet: finish('#3A2326', 0.91, 0, { sheen: 0.86, sheenColor: '#D98C95', sheenRoughness: 0.53 }),
  leather: finish('#4E2C22', 0.53, 0, { clearcoat: 0.26, clearcoatRoughness: 0.32 }),
  travertine: finish('#C9AE88', 0.74),
  terracotta: finish('#A05B40', 0.76),
  flutedGlass: finish('#D2E2DD', 0.05, 0, { transparent: true, transmission: 0.92, thickness: 0.006, ior: 1.52 }),
  herringboneOak: finish('#976A44', 0.5, 0, { clearcoat: 0.3, clearcoatRoughness: 0.28 }),
  verdigris: finish('#52786C', 0.65, 0.12),
  zellige: finish('#396F6D', 0.28, 0, { clearcoat: 0.88, clearcoatRoughness: 0.19 }),
});

const colorMaps = new Set(['map', 'emissiveMap', 'sheenColorMap', 'specularColorMap', 'envMap', 'lightMap']);

/**
 * Linear HDR studio panorama with a divided window and a narrow rim light.
 * Assign to scene.environment, separately from the visible background.
 * Three prefilters the panorama for each roughness. The caller owns the map.
 */
export function createStudioEnvironment() {
  const w = 512, h = w / 2;
  const pixels = new Float32Array(w * h * 4);
  for (let row = 0; row < h; row++) {
    const latitude = ((row + 0.5) / h - 0.5) * Math.PI;
    const y = Math.sin(latitude), horizontal = Math.cos(latitude);
    for (let col = 0; col < w; col++) {
      const longitude = ((col + 0.5) / w - 0.5) * 2 * Math.PI;
      const x = Math.cos(longitude) * horizontal, z = Math.sin(longitude) * horizontal;
      // Project light panels onto opposite walls at x = -1 and x = 1.
      const u = z / Math.max(1e-6, Math.abs(x)), v = y / Math.max(1e-6, Math.abs(x));
      const window = x < 0 && Math.abs(u) < 0.66 && Math.abs(u) > 0.023
        && Math.abs(v - 0.44) < 0.63 && Math.abs(v - 0.44) > 0.022;
      const rim = x > 0 && Math.abs(u + 0.47) < 0.115 && Math.abs(v - 0.36) < 0.85;
      const sky = Math.max(0, y), floor = Math.max(0, -y);
      const i = 4 * (row * w + col);
      pixels[i] = 0.07 + sky * 0.32 + floor * 0.16 + (window ? 4.6 : rim ? 2.6 : 0);
      pixels[i+1] = 0.07 + sky * 0.38 + floor * 0.11 + (window ? 4.9 : rim ? 1.8 : 0);
      pixels[i+2] = 0.08 + sky * 0.5 + floor * 0.07 + (window ? 5.5 : rim ? 1.2 : 0);
      pixels[i+3] = 1;
    }
  }
  const map = new T.DataTexture(pixels, w, h, T.RGBAFormat, T.FloatType);
  map.mapping = T.EquirectangularReflectionMapping;
  map.colorSpace = T.LinearSRGBColorSpace;
  map.needsUpdate = true;
  return map;
}

/**
 * Create an independent material. Set texture colour spaces before passing maps.
 * ormMap packs occlusion, roughness and metalness in RGB. Individual maps win.
 */
export function createPBRMaterial(finishName, options = {}) {
  if (typeof finishName !== 'string' || !Object.hasOwn(PBR_FINISHES, finishName))
    throw new RangeError('Unknown PBR finish');
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError('Expected physical material options');
  const { ormMap, ...params } = options;
  for (const [key, map] of Object.entries(options)) {
    if ((key !== 'map' && !key.endsWith('Map')) || map === null) continue;
    if (!map?.isTexture) throw new TypeError(`${key} must be a Three.js texture`);
    if (colorMaps.has(key)) {
      if (map.colorSpace !== T.SRGBColorSpace && map.colorSpace !== T.LinearSRGBColorSpace)
        throw new TypeError(`${key} requires SRGBColorSpace or LinearSRGBColorSpace`);
    } else if (map.colorSpace !== T.NoColorSpace) {
      throw new TypeError(`${key} requires NoColorSpace`);
    }
  }
  if (ormMap) {
    for (const key of ['aoMap', 'roughnessMap', 'metalnessMap']) {
      if (!(key in params)) params[key] = ormMap;
    }
  }
  // Maps carry absolute values unless the caller supplies a tint or scale.
  if (params.map) params.color ??= 0xffffff;
  if (params.roughnessMap) params.roughness ??= 1;
  if (params.metalnessMap) params.metalness ??= 1;
  if (params.emissiveMap) params.emissive ??= 0xffffff;
  for (const key of ['roughness', 'metalness', 'clearcoat', 'clearcoatRoughness', 'sheen', 'sheenRoughness',
    'anisotropy', 'aoMapIntensity', 'specularIntensity', 'transmission']) {
    if (key in params && (!Number.isFinite(params[key]) || params[key] < 0 || params[key] > 1))
      throw new RangeError(`${key} must be in [0, 1]`);
  }
  if ('ior' in params && (!Number.isFinite(params.ior) || params.ior < 1 || params.ior > 2.333))
    throw new RangeError('ior must be in [1, 2.333]');
  return new T.MeshPhysicalMaterial({ name: finishName, ...PBR_FINISHES[finishName], ...params });
}
