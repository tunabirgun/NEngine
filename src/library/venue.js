/**
 * Static venue furniture, tabletop props, framed reliefs and floor coverings.
 * All positions are local metres. Front is +Z. Options include x, y, z, yaw,
 * name and per-part material overrides. Floor coverings sit on existing slabs.
 */
import * as T from '../core/three.js';
import { hash2 } from '../core/math.js';
import { tagProp, tagFurniture, tagSurface } from '../validation/spatial_tags.js';
import { uid, seat, expose, solidSpan } from './common.js';
import { bodySpec } from './bodies.js';
import { defineVariants, designRow } from './physical.js';

const tau = 2 * Math.PI;
const frac = value => value - Math.floor(value);

function palette(K, overrides) {
  const m = K.m;
  return {
    ink: m.night, walnut: m.walnut, wood: m.oak, brass: m.brass, edge: m.bronzeDark,
    paper: m.paper, sepia: m.clay, bakelite: m.castIron, tweed: m.woolTwill,
    navy: m.slate, felt: m.leather, shade: m.amber, grille: m.linen, ...overrides,
  };
}

function dimensions(width, depth) {
  if (![width, depth].every(value => Number.isFinite(value) && value > 0)) {
    throw new RangeError('Expected finite positive dimensions');
  }
}

function inlay(K, parent, kind, opts, width, depth, pigment) {
  const { pixelWidth = 512, pixelHeight = 512 } = opts;
  dimensions(width, depth);
  if (![pixelWidth, pixelHeight].every(value => Number.isInteger(value) && value > 0 && value <= 4096)) {
    throw new RangeError('Texture dimensions must be integers in [1, 4096]');
  }
  const group = seat(K.anchor(parent, uid(kind, opts.name)), opts);
  const pixels = new Uint8ClampedArray(pixelWidth * pixelHeight * 4);
  for (let row = 0; row < pixelHeight; row++) {
    for (let col = 0; col < pixelWidth; col++) {
      const x = ((col + 0.5) / pixelWidth - 0.5) * width;
      const z = (0.5 - (row + 0.5) / pixelHeight) * depth;
      const color = pigment(x, z, col, row);
      const index = (row * pixelWidth + col) * 4;
      pixels[index] = color[0];
      pixels[index + 1] = color[1];
      pixels[index + 2] = color[2];
      pixels[index + 3] = 255;
    }
  }
  const map = new T.DataTexture(new Uint8Array(pixels.buffer), pixelWidth, pixelHeight);
  map.colorSpace = T.SRGBColorSpace;
  map.generateMipmaps = true;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.magFilter = T.LinearFilter;
  map.anisotropy = 4;
  map.needsUpdate = true;
  const material = K.mat('#FFFFFF', 0.85, 0, { map, polygonOffset: true, polygonOffsetFactor: -1 });
  const skin = K.mesh(group, new T.PlaneGeometry(width, depth), material);
  skin.rotation.x = -Math.PI / 2;
  skin.userData.nxOpen = 'inlay';
  skin.receiveShadow = true;
  tagSurface(group, {
    id: group.name + '.floor', type: 'floor', topY: 0,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
  });
  return expose(group, {}, {}, { width, depth, pixelWidth, pixelHeight });
}

/** Square basket-weave parquet with a selectable wear centre and sRGB wood tone. */
export function createParquet(K, parent, opts = {}) {
  const { width = 4, depth = 4, blockSize = 0.546, wearX = 0, wearZ = 0 } = opts;
  dimensions(blockSize, depth);
  const base = K.hexRGB(opts.color ?? K.palette.coal);
  const texture = (x, z, i, j) => {
    // Square oak blocks laid in alternating grain directions.
    const u = (x + width / 2) / blockSize;
    const v = (z + depth / 2) / blockSize;
    const bx = Math.floor(u), bz = Math.floor(v);
    const rotated = (bx + bz) % 2 === 0;
    const across = frac(rotated ? u : v) * 4;
    const along = frac(rotated ? v : u);
    const plank = hash2(bx * 4 + Math.floor(across), bz);
    const grain = 2.1 * Math.sin(23 * across + 1.7 * Math.sin(6 * along + 15 * plank));
    const seam = frac(across) < 0.045 || along < 0.016;
    const traffic = Math.exp(-((x - wearX) ** 2 + (z - wearZ) ** 2) * 0.37);
    const scuff = Math.abs(frac(14 * across + 0.74 * along) - 0.52) < 0.022 && along < 0.27;
    const tone = 45 + plank * 16 + grain + traffic * 8 + (hash2(i, j) - 0.5) * 7
      - (seam ? 11 : 0) + (scuff ? 14 : 0);
    return [tone * base[0] / 56, tone * base[1] / 56, tone * base[2] / 56];
  };
  return inlay(K, parent, 'Parquet', opts, width, depth, texture);
}

/** A flat weave with stepped medallions and a contrasting border. */
export function createWovenRug(K, parent, opts = {}) {
  const { width = 3.5, depth = 2, colors = {} } = opts;
  const p = K.palette;
  const field = K.hexRGB(colors.field ?? p.coal);
  const borderInk = K.hexRGB(colors.border ?? p.brass);
  const motif = K.hexRGB(colors.motif ?? p.ash);
  const diamond = K.hexRGB(colors.diamond ?? colors.motif ?? p.ash);
  const ground = K.hexRGB(colors.ground ?? p.blueShade);
  const center = K.hexRGB(colors.center ?? p.raised);
  const shadow = K.hexRGB(colors.shadow ?? p.recess);
  const tapestry = (x, z, i, j) => {
    const border = Math.min(width / 2 - Math.abs(x), depth / 2 - Math.abs(z));
    const d = Math.abs(x) + 1.5 * Math.abs(z);
    const lattice = Math.abs(frac(x / 0.4) - 0.5) + Math.abs(frac(z / 0.32) - 0.5);
    const stepped = Math.round(Math.abs(z) * 16) / 16 + Math.abs(frac(x / 1.16 + 0.5) - 0.5);
    let rgb = field;
    if (border < 0.033 || (border > 0.131 && border < 0.164)) rgb = borderInk;
    else if (border < 0.125) rgb = lattice > 0.39 && lattice < 0.59 ? motif : ground;
    else if (stepped < 0.30 || d < 0.42) rgb = center;
    else if (stepped < 0.333 || (lattice < 0.125 && border > 0.20)) rgb = diamond;
    else if (stepped < 0.40) rgb = shadow;
    const pile = (0.95 + 0.05 * Math.sin(x * 17 + 0.7 * Math.cos(25 * z))) * (0.84 + hash2(i, j) * 0.25);
    return [rgb[0] * pile, rgb[1] * pile, rgb[2] * pile];
  };
  return inlay(K, parent, 'WovenRug', opts, width, depth, tapestry);
}

/** Wall relief. The placement anchor is the centre of the rear mounting plane. */
export function createFramedPortrait(K, parent, opts = {}) {
  const { width = 0.36, height = 0.46, hat = true, mirror = false, guitar = true } = opts;
  dimensions(width, height);
  if (Math.min(width, height) <= 0.1) throw new RangeError('Frame must exceed 0.1 m on both sides');
  const m = palette(K, opts.materials);
  const { box, egg, rod } = K;
  const mount = seat(K.anchor(parent, uid('FramedPortrait', opts.name)), opts);
  const print = K.group(mount, 0, 0, 0.023);
  box(print, m.walnut, 0, 0, 0, width, height, 0.046);
  box(print, m.paper, 0, 0, 0.027, width - 0.04, height - 0.04, 0.009);
  box(print, m.sepia, 0, 0, 0.033, width - 0.074, height - 0.074, 0.006);
  const subject = K.group(print, 0, -0.012, 0.04);
  subject.scale.setScalar(Math.min(width, height) - 0.10);
  subject.scale.x *= mirror ? -1 : 1;
  egg(subject, m.ink, -0.09, 0.245, 0, 0.105, 0.135, 0.014);
  egg(subject, m.ink, -0.095, -0.068, 0, 0.211, 0.34, 0.020);
  if (hat) {
    egg(subject, m.ink, -0.084, 0.331, 0.009, 0.177, 0.029, 0.011);
    egg(subject, m.ink, -0.091, 0.371, 0.011, 0.112, 0.061, 0.015);
  }
  if (guitar) {
    egg(subject, m.paper, -0.167, -0.155, 0.03, 0.18, 0.167, 0.014);
    egg(subject, m.ink, -0.067, -0.115, 0.047, 0.055, 0.055, 0.016);
    rod(subject, m.paper, [-0.024, -0.094, 0.042], [0.368, 0.123, 0.042], 0.022);
  } else {
    rod(subject, m.ink, [0.34, -0.409, 0], [0.34, 0.23, 0], 0.021);
    rod(subject, m.ink, [0.34, 0.23, 0], [0.12, 0.23, 0], 0.036);
    rod(subject, m.ink, [0, -0.24, 0], [0.203, 0.219, 0], 0.041);
  }
  tagProp(mount, { id: mount.name, mounted: true, bottomY: -height / 2, ...bodySpec(mount, VENUE_VARIANTS['decor.framed_portrait']) });
  return expose(mount, {}, {}, { width, height });
}

export function createJukebox(K, parent, opts = {}) {
  const m = palette(K, opts.materials);
  const { box, rod, roundedBox, pipe, cyl } = K;
  const cabinet = seat(K.anchor(parent, uid('Jukebox', opts.name)), opts);
  const { shade, grille } = m;
  roundedBox(cabinet, m.ink, 0, 0.061, 0, 0.648, 0.122, 0.465, { radius: 0.02 });
  roundedBox(cabinet, m.walnut, 0, 0.593, 0, 0.701, 1.09, 0.47, { radius: 0.044 });
  box(cabinet, grille, 0, 0.413, 0.236, 0.51, 0.535, 0.017);
  for (const s of [-1, 1]) {
    box(cabinet, m.brass, 0.269 * s, 0.410, 0.238, 0.018, 0.55, 0.024);
    box(cabinet, m.bakelite, s * 0.296, 0.66, 0.237, 0.043, 0.88, 0.034);
    box(cabinet, shade, s * 0.296, 0.511, 0.257, 0.024, 0.637, 0.012);
    for (let i = -3; i<=3; i++) {
      const offset = i * 0.122;
      const start = Math.max(-0.24, offset - 0.24);
      const end = Math.min(0.24, offset + 0.24);
      rod(cabinet, m.wood, [start * s, 0.414 + start - offset, 0.254], [end * s, 0.414 + end - offset, 0.254], 0.006);
    }
  }
  // Slanted title-card bank above the speaker.
  const titles = K.group(cabinet, 0, 0.932, 0.206);
  titles.rotation.x = -0.38;
  roundedBox(titles, m.bakelite, 0, 0, 0, 0.548, 0.327, 0.075, { radius: 0.018 });
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 6; j++) {
      box(titles, (i + j) % 5 ? shade : m.paper, (i - 1.5) * 0.124, (j - 2.5) * 0.045, 0.037, 0.112, 0.035, 0.005);
    }
  }
  box(cabinet, m.wood, 0, 0.726, 0.258, 0.555, 0.058, 0.094);
  for (let i = 0; i < 12; i++) box(cabinet, m.paper, (i - 5.5) * 0.039, 0.746, 0.306, 0.029, 0.019, 0.033);
  cyl(cabinet, m.brass, 0, 0.424, 0.258, 0.054, 0.017, 18).rotation.x = Math.PI / 2;
  pipe(cabinet, m.brass, [[-0.315, 0.18, 0.252], [-0.315, 1.030, 0.252], [-0.282, 1.113, 0.232], [0, 1.118, 0.22],
    [0.282, 1.113, 0.232], [0.315, 1.030, 0.252], [0.315, 0.18, 0.252]], 0.012, 8, false, 30);
  tagFurniture(cabinet, {
    ...bodySpec(cabinet, VENUE_VARIANTS['device.jukebox']),
    id: cabinet.name, kind: 'jukebox',
    solids: [solidSpan('cabinet', -0.351, 0.351, 0, 1.14, -0.235, 0.323)],
  });
  return expose(cabinet, {}, { titles }, { width: 0.702, height: 1.14, depth: 0.558 });
}

export function createCoatStand(K, parent, opts = {}) {
  const m = palette(K, opts.materials);
  const { rod, pipe, lathe, egg, cyl, ring } = K;
  const stand = seat(K.anchor(parent, uid('CoatStand', opts.name)), opts);
  for (let i = 0; i < 4; i++) {
    const a = tau * (i + 0.5) / 4;
    const x = Math.cos(a), z = Math.sin(a);
    pipe(stand, m.walnut, [[0, 0.23, 0], [0.085 * x, 0.142, 0.085 * z], [0.26 * x, 0.083, 0.26 * z], [0.296 * x, 0.021, 0.296 * z]], 0.020);
    pipe(stand, m.wood, [[0, 1.57, 0], [0.154 * x, 1.505, 0.154 * z], [0.255 * x, 1.585, 0.255 * z],
      [0.23 * x, 1.72, 0.23 * z], [0.153 * x, 1.793, 0.153 * z]], 0.015);
    cyl(stand, m.walnut, 0.296 * x, 0.0105, 0.296 * z, 0.019, 0.021, 12);
    egg(stand, m.brass, 0.153 * x, 1.793, 0.153 * z, 0.023);
  }
  cyl(stand, m.walnut, 0, 0.998, 0, 0.028, 1.751, 18, 0.022);
  egg(stand, m.wood, 0, 1.9, 0, 0.04, 0.058, 0.04);
  for (const s of [-1, 1]) {
    const coat = K.group(stand, 0.148 * s, 1.585, 0.154 * s);
    coat.rotation.y = Math.PI / 4;
    coat.rotation.z = 0.04 * s;
    const fabric = s < 0 ? m.tweed : m.navy;
    const drop = s < 0 ? 1.042 : 0.815;
    lathe(coat, fabric, [[0, -drop], [0.17, -drop], [0.16, -drop + 0.10], [0.121, -0.214], [0.145, -0.133],
      [0.099, -0.069], [0.058, -0.028], [0.041, 0.022], [0, 0.018]], 0, 0, 0, 22).scale.z = 0.58;
    for (const side of [-1, 1]) {
      pipe(coat, fabric, [[side * 0.074, -0.076, 0.004], [side * 0.133, -0.112, 0.026],
        [side * 0.139, -0.35, 0.039], [side * 0.135, -0.628, 0.079]], 0.038, 10);
      rod(coat, m.edge, [0.049 * side, -0.054, 0.032], [0.016 * side, -0.228, 0.076], 0.012);
    }
    for (let j = 0; j < 4; j++) egg(coat, m.wood, 0.023, -0.28 - 0.092 * j, 0.082, 0.009);
  }
  const hat = K.group(stand, -0.107, 1.782, 0.11);
  hat.rotation.z = 0.29;
  egg(hat, m.felt, 0, 0, 0, 0.164, 0.014, 0.143);
  lathe(hat, m.felt, [[0, 0], [0.112, 0.003], [0.103, 0.091], [0.053, 0.111], [0, 0.097]]);
  ring(hat, m.edge, 0, 0.031, 0, 0.109, 0.011);
  tagFurniture(stand, {
    ...bodySpec(stand, VENUE_VARIANTS['stand.coat_stand']),
    id: stand.name, kind: 'coatStand',
    solids: [
      solidSpan('feet', -0.23, 0.23, 0, 0.24, -0.23, 0.23),
      solidSpan('post', -0.028, 0.028, 0.24, 1.96, -0.028, 0.028),
      solidSpan('garments', -0.32, 0.36, 0.53, 1.90, -0.27, 0.33),
    ],
  });
  return expose(stand, {}, { hat }, { height: 1.96 });
}

export function createCashRegister(K, parent, opts = {}) {
  const m = palette(K, opts.materials);
  const { box, roundedBox, cyl } = K;
  const till = seat(K.anchor(parent, uid('CashRegister', opts.name)), opts);
  roundedBox(till, m.walnut, 0, 0.039, 0, 0.365, 0.078, 0.321, { radius: 0.012 });
  box(till, m.wood, 0, 0.039, 0.165, 0.328, 0.052, 0.013);
  box(till, m.brass, 0, 0.04, 0.178, 0.079, 0.011, 0.019);
  roundedBox(till, m.bakelite, 0, 0.145, -0.046, 0.344, 0.169, 0.229, { radius: 0.023 });
  roundedBox(till, m.walnut, 0, 0.257, -0.073, 0.332, 0.147, 0.164, { radius: 0.035 });
  box(till, m.brass, 0, 0.27, -0.163, 0.272, 0.095, 0.019);
  box(till, m.ink, 0, 0.27, -0.174, 0.25, 0.076, 0.009);
  const shoulder = box(till, m.bakelite, 0, 0.107, 0.074, 0.326, 0.063, 0.172);
  shoulder.rotation.x = 0.63;
  for (let i = 0; i < 4; i++) {
    box(till, m.paper, (i - 1.5) * 0.042, 0.27, -0.180, 0.029, 0.033, 0.005);
    for (let j = 0; j < 5; j++) {
      cyl(till, m.wood, (j - 2) * 0.054, 0.111 + i * 0.028, 0.139 - i * 0.036, 0.014, 0.052, 10);
      cyl(till, i === 3 ? m.brass : m.paper, (j - 2) * 0.054, 0.14 + i * 0.028, 0.139 - i * 0.036, 0.016, 0.008, 10);
    }
  }
  tagProp(till, { id: till.name, restOn: opts.restOn, ...bodySpec(till, VENUE_VARIANTS['device.cash_register']) });
  return expose(till, {}, {}, { width: 0.365, height: 0.3305 });
}

export function createRotaryPhone(K, parent, opts = {}) {
  const m = palette(K, opts.materials);
  const { roundedBox, cyl, pipe, egg } = K;
  const phone = seat(K.anchor(parent, uid('RotaryPhone', opts.name)), opts);
  roundedBox(phone, m.bakelite, 0, 0.041, 0, 0.206, 0.082, 0.186, { radius: 0.018 });
  const dial = K.group(phone, 0, 0.083, 0.031);
  dial.rotation.x = 0.23;
  cyl(dial, m.brass, 0, 0.002, 0, 0.061, 0.008, 24);
  cyl(dial, m.paper, 0, 0.009, 0, 0.026, 0.004, 16);
  for (let j = 0; j < 9; j++) cyl(dial, m.ink, 0.044 * Math.cos(tau * j / 10), 0.008, 0.044 * Math.sin(tau * j / 10), 0.008, 0.005, 8);
  pipe(phone, m.ink, [[-0.115, 0.113, -0.042], [-0.094, 0.145, -0.046], [0, 0.15, -0.052],
    [0.094, 0.145, -0.046], [0.115, 0.113, -0.042]], 0.024);
  for (const side of [-1, 1]) egg(phone, m.bakelite, side * 0.111, 0.104, -0.041, 0.039, 0.032, 0.034);
  pipe(phone, m.ink, [[-0.129, 0.101, -0.042], [-0.126, 0.04, 0.061], [-0.09, 0.014, 0.103], [0.036, 0.012, 0.119], [0.095, 0.018, 0.068]], 0.005);
  tagProp(phone, { id: phone.name, restOn: opts.restOn, ...bodySpec(phone, VENUE_VARIANTS['device.rotary_phone']) });
  return expose(phone, {}, { dial }, { width: 0.30 });
}

export const VENUE_CATALOG = Object.freeze({
  createParquet, createWovenRug, createFramedPortrait, createJukebox, createCoatStand,
  createCashRegister, createRotaryPhone,
});

/**
 * Variant rows of the venue factories. Floor coverings are drawn as inlays without thickness,
 * so their rows state a nominal one and no body is measured.
 */
export const VENUE_VARIANTS = defineVariants([
  {
    ...designRow({
      id: 'decor.parquet', family: 'decor', label: 'Basket-weave oak parquet',
      factory: 'createParquet', eraStart: 1680, eraEnd: null, culture: ['french', 'european'], style: 'basket_weave',
      size: [4, 4, 0.022], range: { w: [0.5, 12], d: [0.5, 12] }, kg: 248, materials: ['oak'],
    }),
    note: 'Nominal board thickness; the inlay itself is a plane',
  },
  {
    ...designRow({
      id: 'decor.woven_rug', family: 'decor', label: 'Flat-woven medallion rug',
      factory: 'createWovenRug', eraStart: 1600, eraEnd: null, culture: ['anatolian', 'persian'], style: 'medallion',
      size: [3.5, 2, 0.008], range: { w: [0.5, 7], d: [0.5, 5] }, kg: 14, materials: ['wool'],
    }),
    note: 'Nominal pile thickness; the inlay itself is a plane',
  },
  designRow({
    id: 'decor.framed_portrait', family: 'decor', label: 'Framed relief portrait',
    factory: 'createFramedPortrait', eraStart: 1880, eraEnd: null, culture: ['european', 'american'], style: 'silhouette',
    size: [0.36, 0.08, 0.46], range: { w: [0.12, 1.2], d: [0.03, 0.12], h: [0.12, 1.5] }, kg: 3, materials: ['walnut', 'paper'],
    body: { material: { walnut: { fill: 0.3 }, clay: { material: 'paper' }, night: { material: 'paper' } }, fallback: 'paper' },
  }),
  designRow({
    id: 'device.jukebox', family: 'device', form: 'cabinet', label: 'Mid-century jukebox',
    factory: 'createJukebox', eraStart: 1940, eraEnd: 1965, culture: ['american'], style: 'mid_century',
    size: [0.701, 0.557, 1.139], kg: 99, materials: ['walnut', 'bakelite', 'brass', 'acrylic', 'oak', 'linen', 'paper'],
    body: {
      material: {
        walnut: { density: 210 }, castIron: { material: 'bakelite', fill: 0.25 }, night: { material: 'oak', fill: 0.3 },
        amber: { material: 'acrylic' }, brass: { fill: 0.4 },
      },
      fallback: 'walnut',
    },
  }),
  designRow({
    id: 'stand.coat_stand', family: 'stand', form: 'frame', label: 'Coat stand with two coats and a hat',
    factory: 'createCoatStand', eraStart: 1860, eraEnd: null, culture: ['austrian', 'european'], style: 'bentwood',
    size: [0.669, 0.592, 1.958], kg: 9.8, materials: ['walnut', 'oak', 'brass', 'wool', 'felt'],
    body: {
      material: {
        woolTwill: { density: 45 }, slate: { density: 45 }, leather: { density: 60 }, bronzeDark: { material: 'wool' },
      },
      fallback: 'wool',
    },
  }),
  designRow({
    id: 'device.cash_register', family: 'device', form: 'desktop', label: 'Counter cash register',
    factory: 'createCashRegister', eraStart: 1890, eraEnd: 1960, culture: ['american'], style: 'key_register',
    size: [0.365, 0.37, 0.331], kg: 25, materials: ['walnut', 'steel', 'brass', 'oak', 'paper', 'bakelite'],
    body: { material: { walnut: { fill: 0.45 }, castIron: { density: 900 }, night: { material: 'bakelite' } }, fallback: 'bakelite' },
  }),
  designRow({
    id: 'device.rotary_phone', family: 'device', form: 'desktop', label: 'Rotary desk telephone',
    factory: 'createRotaryPhone', eraStart: 1930, eraEnd: 1985, culture: ['european', 'american'], style: 'bakelite',
    size: [0.3, 0.22, 0.175], kg: 3, materials: ['bakelite', 'brass', 'paper'],
    body: { material: { castIron: { material: 'bakelite', fill: 0.35 }, night: { material: 'bakelite' } }, fallback: 'bakelite' },
  }),
]);
