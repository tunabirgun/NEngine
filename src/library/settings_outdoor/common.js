/**
 * Shared Framework for High-Detail Outdoor Era Settings
 *
 * Provides:
 *   - Era-varied, wind-coupled curtain builders (`CURTAIN_STYLES`, `createCurtain`) using `drapery.js`
 *   - See-through recessed window interiors (`createWindowInteriorBay`) with period room depth,
 *     furniture/lamp silhouettes, semi-transparent glass panes, and wind-driven curtains
 *   - Sculptural outdoor botanical & vernacular helpers (alpine conifers, Mediterranean citrus,
 *     Japanese maple, stone lantern, tsukubai water basin, cloister wellhead, harbour cargo/crane)
 *   - Unified outdoor environment & wind/weather/lighting coordinator (`createOutdoorSettingHarness`)
 *     coupling every tree, curtain, hanging lamp, flame, water sheet, and weather mark to one shared
 *     `wind_field` + `createWeather` + `createPhysicalLighting({ softShadows: true })` + layered sky.
 */

import * as T from '../../core/three.js';
import { clamp, hash01 } from '../../core/math.js';
import { createWeather, createWeatherState, weatherTones } from '../../core/weather.js';
import { createSurfaceWeather } from '../../core/surface_weather.js';
import { createSkyBackdrop, evalDaylight } from '../../core/daylight.js';
import { createPhysicalLighting } from '../../core/physical_lighting.js';
import { createExposure } from '../../core/photometry.js';
import { createAtmosphereState, evalFogBanks } from '../../core/atmosphere.js';
import { buildLightScheme, chromaticityToLinear, constrainLightColor, linearLuminance } from '../../core/light_color.js';
import { tagEmitter } from '../../core/emitter_tags.js';
import { applyDraught, createWindField, createWindSample } from '../../kinematics/wind_field.js';
import { evalWindGust } from '../../kinematics/tactile_dynamics.js';
import { tagFurniture } from '../../validation/spatial_tags.js';
import { expose, seat, solidSpan, uid } from '../common.js';
import { createDrape } from '../drapery.js';
import { archMaterial } from '../arch/parts.js';
import { bar, beam, block, blockOn, concat, emit, loft, move, ringAt, softBlock, sweep, turned, turnY } from '../arch/geometry.js';
import { groundMaterial } from '../terrain/kit.js';

const TAU = Math.PI * 2;
const { cos, sin, max, min, sqrt } = Math;

// ── 1. Varied Period Curtain System (drapery.js + shared wind_field) ─────────

export const CURTAIN_STYLES = Object.freeze({
  sheer_linen: Object.freeze({
    label: 'Sheer linen / lace curtains',
    color: '#DDD5C5',
    roughness: 0.92,
    opacity: 0.78,
    transparent: true,
    areal: 0.13,
    fullness: 1.9,
    folds: 7,
    layout: 'pair',
    openShare: 0.34,
    rodMaterial: 'brass',
  }),
  heavy_velvet: Object.freeze({
    label: 'Heavy tied-back velvet / wool drapes',
    color: '#6C2F2B',
    roughness: 0.95,
    opacity: 1.0,
    transparent: false,
    areal: 0.50,
    fullness: 2.1,
    folds: 6,
    layout: 'pair',
    openShare: 0.36,
    pelmet: true,
    tieback: true,
    rodMaterial: 'brass',
  }),
  cafe_half: Object.freeze({
    label: 'Half-height pleated cafe / shop curtains',
    color: '#CFC5B2',
    roughness: 0.90,
    opacity: 0.86,
    transparent: true,
    areal: 0.20,
    fullness: 1.85,
    folds: 8,
    layout: 'cafe',
    openShare: 0.44,
    dropFrac: 0.46,
    rodMaterial: 'brass',
  }),
  bazaar_canopy: Object.freeze({
    label: 'Woven bazaar stall drapes & cloth hangings',
    color: '#913E2F',
    roughness: 0.92,
    opacity: 1.0,
    transparent: false,
    areal: 0.30,
    fullness: 1.75,
    folds: 6,
    layout: 'pair',
    openShare: 0.30,
    rodMaterial: 'weathered',
  }),
  arcade_veil: Object.freeze({
    label: 'Translucent courtyard arcade silk/linen hangings',
    color: '#D8CDB8',
    roughness: 0.88,
    opacity: 0.76,
    transparent: true,
    areal: 0.15,
    fullness: 1.8,
    folds: 7,
    layout: 'pair',
    openShare: 0.32,
    rodMaterial: 'brass',
  }),
  tapestry_portiere: Object.freeze({
    label: 'Heavy medieval wool doorway portiere',
    color: '#4E584A',
    roughness: 0.96,
    opacity: 1.0,
    transparent: false,
    areal: 0.56,
    fullness: 1.85,
    folds: 6,
    layout: 'single',
    openShare: 0.46,
    rodMaterial: 'castIron',
  }),
  noren_split: Object.freeze({
    label: 'Japanese split-panel indigo/hemp noren',
    color: '#34465C',
    roughness: 0.92,
    opacity: 1.0,
    transparent: false,
    areal: 0.22,
    fullness: 1.18,
    folds: 3,
    layout: 'noren',
    panels: 3,
    dropFrac: 0.42,
    rodMaterial: 'weathered',
  }),
  greek_parapetasma: Object.freeze({
    label: 'Classical woven doorway drape (parapetasma)',
    color: '#B6894A',
    roughness: 0.93,
    opacity: 1.0,
    transparent: false,
    areal: 0.26,
    fullness: 1.85,
    folds: 6,
    layout: 'single',
    openShare: 0.44,
    rodMaterial: 'bronzeDark',
  }),
  steppe_felt_flap: Object.freeze({
    label: 'Nomadic woven entrance curtain',
    color: '#9C4B33',
    roughness: 0.95,
    opacity: 1.0,
    transparent: false,
    areal: 0.36,
    fullness: 1.45,
    folds: 5,
    layout: 'single',
    openShare: 0.38,
    rodMaterial: 'weathered',
  }),
});

/**
 * Builds one wind-coupled curtain assembly (`style` key of `CURTAIN_STYLES`) with its rod/pelmet
 * and returns `{ group, drapes, style, update(t, wind) }`. Local origin sits at the bottom-centre
 * of the opening; heading sits at `y = height`.
 */
export function createCurtain(K, parent, opts = {}) {
  const styleKey = opts.style ?? 'sheer_linen';
  const spec = CURTAIN_STYLES[styleKey];
  if (!spec) throw new RangeError(`createCurtain: unknown style "${styleKey}" (expected ${Object.keys(CURTAIN_STYLES).join(', ')})`);

  const width = opts.width ?? 1.1;
  const height = opts.height ?? 1.8;
  const seed = opts.seed ?? 1;
  const windExposure = opts.windExposure ?? 0.65;
  const openShare = opts.openShare ?? spec.openShare ?? 0.35;
  const name = uid('Curtain', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const clothColor = opts.color ?? spec.color;
  const mat = K.mat(clothColor, spec.roughness, 0, {
    name: `${name}.cloth`,
    unique: true,
    transparent: spec.transparent,
    opacity: opts.opacity ?? spec.opacity,
  });
  if (spec.transparent) mat.depthWrite = true;

  const rodMat = spec.rodMaterial === 'weathered'
    ? groundMaterial(K, 'weathered')
    : (K.m[spec.rodMaterial] ?? K.m.brass);

  const dropFrac = opts.dropFrac ?? spec.dropFrac ?? 0.96;
  const drop = height * dropFrac;
  const rodY = spec.layout === 'cafe' ? drop + 0.02 : height - 0.03;

  // Curtain rod & end finials (watertight closed solids).
  K.rod(g, rodMat, [-width / 2 - 0.04, rodY, 0], [width / 2 + 0.04, rodY, 0], 0.011, 10).name = `${name}.rod`;
  for (const sx of [-1, 1]) {
    K.egg(g, rodMat, sx * (width / 2 + 0.055), rodY, 0, 0.02, 0.02, 0.02, 10).name = `${name}.finial.${sx > 0 ? 'r' : 'l'}`;
  }
  if (spec.pelmet) {
    K.boxOn(g, K.m.walnut, 0, rodY - 0.045, 0.035, width + 0.14, 0.095, 0.09).name = `${name}.pelmet`;
  }

  const drapes = [];
  const makeHalf = (x0, s, w, dLen, idx, gatherW) => {
    const holder = K.anchor(g, `${name}.panel.${idx}`, x0, rodY - 0.012, 0.01);
    const drape = createDrape(K, holder, mat, {
      w,
      drop: dLen,
      s,
      folds: opts.folds ?? spec.folds,
      fullness: opts.fullness ?? spec.fullness,
      areal: opts.areal ?? spec.areal,
      thickness: spec.transparent ? 0.0025 : 0.004,
      back: opts.back ?? 0.04,
      seed: seed * 17 + idx * 5,
    });
    drape.mesh.name = `${name}.drape.${idx}`;
    drape.mesh.userData.nxNoCollide = true;
    drape.shape(gatherW);
    drapes.push(drape);
    if (spec.tieback) {
      const ty = rodY - dLen * 0.62;
      const tx = x0 + s * (gatherW * 0.45);
      K.ring(g, rodMat, tx, ty, 0.04, gatherW * 0.32, 0.008, 16, 6).name = `${name}.tieback.${idx}`;
    }
  };

  if (spec.layout === 'pair' || spec.layout === 'cafe') {
    const halfW = width * 0.50;
    const gatherW = halfW * clamp(1 - openShare, 0.24, 0.96);
    makeHalf(-width / 2, 1, halfW, drop, 0, gatherW);
    makeHalf(width / 2, -1, halfW, drop, 1, gatherW);
  } else if (spec.layout === 'noren') {
    const count = opts.panels ?? spec.panels ?? 3;
    const gap = 0.022;
    const pw = (width - gap * (count - 1)) / count;
    for (let i = 0; i < count; i++) {
      const x0 = -width / 2 + i * (pw + gap);
      makeHalf(x0, 1, pw, drop, i, pw * 0.96);
    }
  } else {
    // Single full-height panel drawn neatly to one side.
    const side = opts.side === 'right' ? -1 : 1;
    const x0 = side > 0 ? -width / 2 : width / 2;
    const gatherW = width * clamp(1 - openShare, 0.28, 0.92);
    makeHalf(x0, side, width, drop, 0, gatherW);
  }

  const inwardOnly = Boolean(opts.inwardOnly);
  const wSample = createWindSample();
  function update(t, wind) {
    if (!wind || !wind.isWindField) {
      for (let i = 0; i < drapes.length; i++) drapes[i].air(t, null);
      return;
    }
    let nx = 0;
    let nz = 1;
    if (inwardOnly) {
      g.updateWorldMatrix(true, false);
      const e = g.matrixWorld.elements;
      const len = Math.hypot(e[8], e[10]) || 1;
      nx = e[8] / len;
      nz = e[10] / len;
    }
    const airAt = (x, y, z, ts, out) => {
      wind.sample(x, max(0.3, y), z, ts, wSample);
      // Add subtle convective fluttering component so partially sheltered indoor drapes stay visibly alive.
      const puff = 0.28 * sin(ts * 1.9 + seed + x * 1.3) + 0.16 * cos(ts * 3.1 + z * 2.1);
      let ax = wSample.x * windExposure + puff * 0.25 * windExposure;
      let az = wSample.z * windExposure + puff * 0.45 * windExposure;
      if (inwardOnly) {
        // Glazed window drapes billow inward into the recessed interior room and never poke out through glass/mullions.
        const outward = ax * nx + az * nz;
        if (outward > 0) {
          ax -= outward * 1.45 * nx;
          az -= outward * 1.45 * nz;
        }
      }
      out[0] = ax;
      out[1] = 0;
      out[2] = az;
      return out;
    };
    for (let i = 0; i < drapes.length; i++) drapes[i].air(t, airAt);
  }

  return expose(g, { update, setWind: update }, {}, { style: styleKey, width, height, drop, drapes: drapes.length, windExposure });
}

// ── 2. See-Through Recessed Window Interior Bay ──────────────────────────────

const INTERIOR_THEMES = Object.freeze({
  parlor: { wall: '#C9B694', floor: '#5A4331', ceil: '#B8A689', lampColor: '#F3B462', accent: '#6B342D' },
  shop: { wall: '#B49A76', floor: '#4B3A2C', ceil: '#8D7A62', lampColor: '#F2B86A', accent: '#3F565E' },
  counting_house: { wall: '#B9AE9A', floor: '#564636', ceil: '#73624D', lampColor: '#EDA955', accent: '#4A5861' },
  alcove: { wall: '#D6CCBA', floor: '#9E8F78', ceil: '#C4B8A4', lampColor: '#EBA44E', accent: '#2D6B75' },
  scriptorium: { wall: '#ADA28E', floor: '#6F685E', ceil: '#968B79', lampColor: '#E59F4E', accent: '#6D4C38' },
  stall: { wall: '#9A836B', floor: '#64503D', ceil: '#7E6B58', lampColor: '#F0AE58', accent: '#8E3D2E' },
  sanctuary: { wall: '#B4A791', floor: '#8E8371', ceil: '#9D917D', lampColor: '#E09D4F', accent: '#8B6842' },
  tatami: { wall: '#C6BBA2', floor: '#A69D7C', ceil: '#8A7355', lampColor: '#F2BA6A', accent: '#5A4A39' },
});

/**
 * Builds a recessed see-through window bay with real interior room depth behind semi-transparent
 * glass panes, period interior silhouettes (bookshelf, desk, table/lamp, alcove arch, shelves),
 * warm interior glow appropriate to the setting's time of day, and period-matched wind-coupled
 * `createCurtain` drapery. Local origin sits at bottom-centre of the window opening on the wall's
 * outer face (`z = 0`), with the interior extending toward `-Z` (`-depth` to `0`).
 */
export function createWindowInteriorBay(K, parent, opts = {}) {
  const {
    width = 1.05,
    height = 1.65,
    depth = 1.15,
    interior = 'parlor',
    curtainStyle = 'sheer_linen',
    curtainColor = undefined,
    curtainOpen = undefined,
    windExposure = 0.42,
    lit = 0.75,
    mullions = [2, 3], // [cols, rows]
    frameMaterial = 'walnut',
    sillMaterial = 'limestone',
    glassTint = '#A4BAC7',
    glassOpacity = 0.17,
    arched = false,
    seed = 1,
  } = opts;

  const theme = INTERIOR_THEMES[interior] ?? INTERIOR_THEMES.parlor;
  const name = uid('WinInterior', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const hw = width / 2;
  const frameMat = typeof frameMaterial === 'string' ? (K.m[frameMaterial] ?? archMaterial(K, frameMaterial)) : frameMaterial;
  const sillMat = typeof sillMaterial === 'string' ? archMaterial(K, sillMaterial) : sillMaterial;

  // ── Interior recessed room box (-Z behind the glass) ──
  const roomW = width + 0.46;
  const roomH = height + 0.34;
  const wallT = 0.05;
  const warmEmit = lit > 0.05 ? new T.Color(theme.lampColor) : new T.Color('#000000');
  const wallMat = K.mat(theme.wall, 0.92, 0, {
    name: `${name}.intWall`,
    unique: true,
    emissive: warmEmit,
    emissiveIntensity: 0.24 * lit,
  });
  const backMat = K.mat(theme.wall, 0.90, 0, {
    name: `${name}.intBack`,
    unique: true,
    emissive: warmEmit,
    emissiveIntensity: 0.34 * lit,
  });
  const floorMat = K.mat(theme.floor, 0.88, 0, { name: `${name}.intFloor`, unique: true, emissive: warmEmit, emissiveIntensity: 0.14 * lit });
  const ceilMat = K.mat(theme.ceil, 0.92, 0, { name: `${name}.intCeil`, unique: true, emissive: warmEmit, emissiveIntensity: 0.18 * lit });
  const propMat = K.mat(K.blend(theme.floor, '#1C1816', 0.45), 0.82, 0.04, { name: `${name}.intProp`, unique: true });
  const accentMat = K.mat(theme.accent, 0.85, 0.02, { name: `${name}.intAccent`, unique: true, emissive: warmEmit, emissiveIntensity: 0.10 * lit });

  const zFront = -0.10;
  const zBack = -depth;
  const boxD = depth - 0.10;
  const zMid = (zFront + zBack) / 2;

  // Back wall, side walls, floor, ceiling (closed manifold slabs; zero collisions outside wall).
  const addBox = (mat, x, y, z, w, h, d, label) => {
    const m = K.boxOn(g, mat, x, y, z, w, h, d);
    m.name = `${name}.${label}`;
    m.userData.nxNoCollide = true;
    m.castShadow = false;
    return m;
  };
  addBox(backMat, 0, -0.14, zBack - wallT / 2, roomW, roomH + 0.08, wallT, 'backWall');
  addBox(wallMat, -roomW / 2 - wallT / 2, -0.14, zMid, wallT, roomH + 0.08, boxD, 'leftWall');
  addBox(wallMat, roomW / 2 + wallT / 2, -0.14, zMid, wallT, roomH + 0.08, boxD, 'rightWall');
  addBox(floorMat, 0, -0.14 - wallT, zMid, roomW, wallT, boxD, 'floor');
  addBox(ceilMat, 0, roomH - 0.12, zMid, roomW, wallT, boxD, 'ceil');

  // ── Period-authentic interior furniture & warm lamp silhouette ──
  const lampGlowMat = K.mat(theme.lampColor, 0.35, 0, {
    name: `${name}.lampShade`,
    unique: true,
    emissive: theme.lampColor,
    emissiveIntensity: 1.55 * lit,
  });

  if (interior === 'parlor' || interior === 'counting_house') {
    // Interior dado rail + wooden table + warm shaded interior lamp + framed picture / bookcase silhouette.
    addBox(propMat, 0, -0.12, zBack + 0.24, width * 0.72, 0.44, 0.34, 'table');
    addBox(propMat, -hw * 0.45, -0.12, zBack + 0.09, width * 0.42, height * 0.78, 0.16, 'bookcase');
    addBox(accentMat, hw * 0.32, height * 0.44, zBack + 0.03, width * 0.34, height * 0.34, 0.03, 'frame');
    // Warm glowing table lamp silhouette right in the middle-depth view.
    const lampX = hw * 0.14 * (seed % 2 ? 1 : -1);
    const lampZ = zBack + 0.28;
    const stem = K.cylOn(g, K.m.brass, lampX, 0.32, lampZ, 0.032, 0.26, 10);
    stem.name = `${name}.lampStem`;
    stem.userData.nxNoCollide = true;
    const shade = K.cylOn(g, lampGlowMat, lampX, 0.54, lampZ, 0.135, 0.18, 16, 0.082);
    shade.name = `${name}.lampShade`;
    shade.userData.nxNoCollide = true;
  } else if (interior === 'shop' || interior === 'stall') {
    // Tiered shop display shelves stocked with jar/book/vessel silhouettes + hanging warm pendant.
    for (let s = 0; s < 3; s++) {
      const sy = 0.16 + s * (height * 0.26);
      addBox(propMat, 0, sy, zBack + 0.14, width * 0.86, 0.032, 0.24, `shelf.${s}`);
      for (let k = 0; k < 4; k++) {
        const kx = -width * 0.32 + k * (width * 0.21);
        const kh = 0.11 + 0.08 * hash01(seed + s, k);
        const item = K.cylOn(g, k % 2 ? accentMat : K.m.copper, kx, sy + 0.032, zBack + 0.15, 0.044, kh, 10);
        item.name = `${name}.ware.${s}.${k}`;
        item.userData.nxNoCollide = true;
      }
    }
    const orb = K.egg(g, lampGlowMat, 0, height * 0.72, zMid, 0.09, 0.11, 0.09, 12);
    orb.name = `${name}.pendantGlow`;
    orb.userData.nxNoCollide = true;
  } else if (interior === 'alcove' || interior === 'scriptorium' || interior === 'sanctuary') {
    // Low divan / lectern / pedestal silhouette + suspended brass/oil glow.
    addBox(accentMat, 0, -0.12, zBack + 0.28, width * 0.78, 0.34, 0.42, 'lowBench');
    const glow = K.egg(g, lampGlowMat, 0, height * 0.64, zMid, 0.075, 0.10, 0.075, 12);
    glow.name = `${name}.interiorLantern`;
    glow.userData.nxNoCollide = true;
  } else if (interior === 'tatami') {
    // Hanging tokonoma scroll + warm paper andon lantern silhouette.
    addBox(accentMat, 0, height * 0.26, zBack + 0.03, width * 0.44, height * 0.56, 0.02, 'scroll');
    const andon = K.boxOn(g, lampGlowMat, hw * 0.34, -0.06, zBack + 0.34, 0.18, 0.36, 0.18);
    andon.name = `${name}.andon`;
    andon.userData.nxNoCollide = true;
  }

  // ── Period-appropriate wind-coupled curtain recessed behind the glass (-0.18 m) ──
  let curtain = null;
  if (curtainStyle) {
    curtain = createCurtain(K, g, {
      name: `${name}.curtain`,
      style: curtainStyle,
      color: curtainColor,
      width: width - 0.11,
      height: height - 0.08,
      openShare: curtainOpen,
      windExposure,
      inwardOnly: glassOpacity >= 0.05,
      z: -0.18,
      y: 0.03,
      seed: seed + 13,
    });
  }

  // ── Recessed exterior stone sill, timber/iron sash frame & mullions ──
  const frameT = 0.048;
  const frameD = 0.09;
  const frameParts = [
    softBlock(-hw, -hw + frameT, 0, height, -frameD, 0.01, 0.006),
    softBlock(hw - frameT, hw, 0, height, -frameD, 0.01, 0.006),
    softBlock(-hw + frameT + 0.002, hw - frameT - 0.002, height - frameT, height, -frameD, 0.01, 0.006),
    softBlock(-hw + frameT + 0.002, hw - frameT - 0.002, 0, frameT, -frameD, 0.01, 0.006),
  ];
  const [cols, rows] = mullions;
  for (let c = 1; c < cols; c++) {
    const mx = -hw + (width * c) / cols;
    frameParts.push(block(mx - 0.012, mx + 0.012, frameT + 0.002, height - frameT - 0.002, -0.055, -0.025));
  }
  for (let r = 1; r < rows; r++) {
    const my = (height * r) / rows;
    const barH = r === Math.floor(rows / 2) ? 0.026 : 0.014;
    frameParts.push(block(-hw + frameT + 0.002, hw - frameT - 0.002, my - barH, my + barH, -0.058, -0.022));
  }
  const frameMesh = emit(K, g, frameMat, concat(...frameParts), { name: `${name}.frame`, crease: 0.5 });
  frameMesh.userData.nxNoCollide = true;

  // Stone sill ledge & lintel/arch trim on the facade face.
  const trimParts = [
    softBlock(-hw - 0.08, hw + 0.08, -0.075, 0.002, -0.05, 0.075, 0.01),
    softBlock(-hw - 0.09, hw + 0.09, height - 0.002, height + 0.11, -0.05, 0.055, 0.012),
  ];
  if (arched) {
    trimParts.push(softBlock(-hw - 0.05, hw + 0.05, height + 0.105, height + 0.17, -0.04, 0.065, 0.012));
  }
  const trimMesh = emit(K, g, sillMat, concat(...trimParts), { name: `${name}.stoneTrim`, crease: 0.45 });
  trimMesh.userData.nxNoCollide = true;

  // Semi-transparent glazing pane allowing clear view into the curtain & recessed interior.
  const glassMat = K.mat(glassTint, 0.14, 0.08, {
    name: `${name}.glass`,
    unique: true,
    transparent: true,
    opacity: glassOpacity,
    depthWrite: false,
  });
  const glassMesh = K.boxOn(g, glassMat, 0, frameT, -0.042, width - frameT * 2, height - frameT * 2, 0.006);
  glassMesh.name = `${name}.glass`;
  glassMesh.renderOrder = 3;
  Object.assign(glassMesh.userData, { nxNoShadow: true, nxShadowSet: true, nxNoCollide: true, nxNoOcclude: true, nxNoBake: true });

  const setLit = (level) => {
    const u = clamp(level, 0, 2);
    wallMat.emissiveIntensity = 0.24 * u;
    backMat.emissiveIntensity = 0.34 * u;
    floorMat.emissiveIntensity = 0.14 * u;
    ceilMat.emissiveIntensity = 0.18 * u;
    accentMat.emissiveIntensity = 0.10 * u;
    lampGlowMat.emissiveIntensity = 1.55 * u;
  };
  const update = (t, wind) => {
    if (curtain) curtain.userData.api.update(t, wind);
  };

  return expose(g, { update, setLit }, { curtain }, { width, height, depth, interior, curtainStyle });
}

// ── 3. Sculptural Outdoor Botanical & Vernacular Helpers ─────────────────────

/**
 * Wind-bent alpine conifer (spruce/larch) with tiered sculptural evergreen boughs, optional snow
 * dusting on upper branches, and shared `wind_field` sway.
 */
export function createAlpineConifer(K, parent, opts = {}) {
  const { height = 4.2, radius = 1.05, snow = 0.7, lean = [0.22, 0.08], seed = 1 } = opts;
  const name = uid('AlpineConifer', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const barkMat = K.mat(K.blend('#5B4A3A', K.palette.ash, 0.18), 0.94, 0, { name: `${name}.bark` });
  const needleDark = K.mat(K.blend('#2F4437', K.palette.ash, 0.14), 0.88, 0, { name: `${name}.needleDark` });
  const needleMid = K.mat(K.blend('#3E5846', K.palette.ash, 0.14), 0.86, 0, { name: `${name}.needleMid` });
  const snowMat = groundMaterial(K, 'snow');

  // Gently wind-bent trunk rising from flared root collar.
  const trunkSteps = 7;
  const trunkRings = Array.from({ length: trunkSteps + 1 }, (_, i) => {
    const u = i / trunkSteps;
    const r = lerp(0.14, 0.025, u ** 0.82) * (i === 0 ? 1.35 : 1);
    const bend = u * u;
    return ringAt(u * height * 0.88, 10, r, lean[0] * bend, lean[1] * bend);
  });
  emit(K, g, barkMat, loft(trunkRings), { name: `${name}.trunk`, crease: 0.72 });

  const tiers = 6;
  const pivots = [];
  const gustOut = evalWindGust([0, 0, 0], 0);
  const dirScratch = [0, 0, 0];
  const anchorPos = [0, 0, 0];

  for (let i = 0; i < tiers; i++) {
    const u = i / (tiers - 1);
    const ty = height * (0.24 + 0.68 * u);
    const bend = (ty / (height * 0.88)) ** 2;
    const tx = lean[0] * bend;
    const tz = lean[1] * bend;
    const tierR = radius * (1 - 0.74 * u ** 0.95);
    const tierH = height * (0.18 - 0.06 * u);
    const pivot = K.dynamic(g, `${name}.tier.${i}`, tx, ty, tz);

    const lobes = 5 + (i < 3 ? 2 : 0);
    for (let k = 0; k < lobes; k++) {
      const a = (k / lobes) * TAU + i * 0.72 + hash01(seed + i, k) * 0.28;
      // Wind-flagged conifers grow fuller downwind (+X).
      const flag = 1 + 0.24 * cos(a - Math.atan2(lean[1], lean[0] || 0.01));
      const reach = tierR * (0.48 + 0.22 * hash01(seed + 13, i * 10 + k)) * flag;
      const mat = k % 2 ? needleDark : needleMid;
      const bough = K.egg(pivot, mat, cos(a) * reach * 0.65, -tierH * 0.14, sin(a) * reach * 0.65, reach * 0.62, tierH * 0.42, reach * 0.50, 9);
      bough.rotation.set(0.18 * sin(a), -a, -0.18 * cos(a));
      bough.name = `${name}.bough.${i}.${k}`;
      bough.userData.nxNoCollide = true;
      if (snow > 0.15 && (k + i) % 2 === 0) {
        const cap = K.egg(pivot, snowMat, cos(a) * reach * 0.64, tierH * 0.14, sin(a) * reach * 0.64, reach * 0.46, 0.055 * snow, reach * 0.36, 8);
        cap.name = `${name}.snow.${i}.${k}`;
        cap.userData.nxNoCollide = true;
      }
    }
    const core = K.egg(pivot, needleDark, 0, tierH * 0.08, 0, tierR * 0.56, tierH * 0.56, tierR * 0.56, 10);
    core.name = `${name}.core.${i}`;
    core.userData.nxNoCollide = true;
    pivots.push({ node: pivot, home: [tx, ty, tz], seed: seed * 19 + i });
  }

  // Soft sculptural conifer spire crown aligned cleanly to the upper tier pivot.
  const topPivot = pivots[pivots.length - 1]?.node ?? g;
  const spire = K.egg(topPivot, needleMid, 0, height * 0.075, 0, radius * 0.17, height * 0.085, radius * 0.17, 10);
  spire.name = `${name}.spire`;
  spire.userData.nxNoCollide = true;
  if (snow > 0.2) {
    const tipCap = K.egg(topPivot, snowMat, 0, height * 0.135, 0, radius * 0.11, 0.048, radius * 0.11, 8);
    tipCap.name = `${name}.spireSnow`;
    tipCap.userData.nxNoCollide = true;
  }

  function setWind(t, wind) {
    anchorPos[0] = g.position.x;
    anchorPos[1] = g.position.y;
    anchorPos[2] = g.position.z;
    const field = wind?.isWindField ? wind : null;
    const dir = field ? field.heading(t, dirScratch) : [0.85, 0, 0.52];
    const ampScale = field ? clamp(field.speed / 5, 0.15, 2.2) : (Number.isFinite(wind) ? wind : 1);
    for (let i = 0; i < pivots.length; i++) {
      const pv = pivots[i];
      evalWindGust(anchorPos, t, {
        localPos: pv.home,
        maxHeight: height,
        windDir: dir,
        trunkAmp: 0.075 * ampScale,
        branchAmp: 0.032 * ampScale,
        leafAmp: 0.014 * ampScale,
        seed: pv.seed,
        field,
      }, gustOut);
      pv.node.position.set(gustOut.localPosition[0], gustOut.localPosition[1], gustOut.localPosition[2]);
      const tilt = (gustOut.branchDeflection + gustOut.leafFlutter) * 0.65;
      pv.node.rotation.set(tilt * dir[2], 0, -tilt * dir[0]);
    }
  }
  setWind(0, 0.6);

  tagFurniture(g, {
    id: name,
    kind: 'botanical_tree',
    solids: [solidSpan('trunk', -0.22, 0.22, 0, height * 0.7, -0.22, 0.22)],
    grounded: true,
    corridorExempt: true,
  });
  return expose(g, { setWind, setTime: setWind }, {}, { kind: 'alpine_conifer', height, radius });
}

/**
 * Sculpted Mediterranean courtyard bitter-orange tree or Japanese autumn maple (`variant: 'citrus' | 'maple'`)
 * with gnarled organic trunk, layered sculptural foliage, optional bright citrus fruit orbs, and
 * `wind_field` sway.
 */
export function createAccentTree(K, parent, opts = {}) {
  const { variant = 'citrus', height = 2.85, spread = 1.05, planter = true, seed = 1 } = opts;
  const name = uid(variant === 'maple' ? 'MapleTree' : 'CitrusTree', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const isMaple = variant === 'maple';

  const barkMat = K.mat(isMaple ? '#5E5348' : '#6F614E', 0.94, 0, { name: `${name}.bark` });
  const folDeep = K.mat(isMaple ? '#7D3526' : '#3C593A', 0.85, 0, { name: `${name}.folDeep` });
  const folMid = K.mat(isMaple ? '#A5492D' : '#4E6F45', 0.84, 0, { name: `${name}.folMid` });
  const folLit = K.mat(isMaple ? '#C46838' : '#648554', 0.82, 0, { name: `${name}.folLit` });
  const fruitMat = groundMaterial(K, 'orange');

  let baseY = 0;
  if (planter) {
    emit(K, g, archMaterial(K, isMaple ? 'limestone' : 'statuary'), concat(
      softBlock(-0.48, 0.48, 0, 0.24, -0.48, 0.48, 0.015),
    ), { name: `${name}.curb` });
    K.boxOn(g, groundMaterial(K, 'loam'), 0, 0.20, 0, 0.82, 0.05, 0.82).name = `${name}.soil`;
    baseY = 0.22;
  }

  // Sculpted crooked trunk splitting into 3 primary branches.
  const trunkH = height * (isMaple ? 0.56 : 0.48);
  const leanX = isMaple ? 0.28 : 0.06;
  const leanZ = isMaple ? 0.14 : -0.04;
  const trunkRings = Array.from({ length: 6 }, (_, i) => {
    const u = i / 5;
    const r = lerp(0.095, 0.048, u) * (i === 0 ? 1.35 : 1);
    return ringAt(baseY + u * trunkH, 10, r, leanX * u * u, leanZ * u * u);
  });
  emit(K, g, barkMat, loft(trunkRings), { name: `${name}.trunk` });

  const branches = isMaple
    ? [
        [leanX + 0.68, baseY + trunkH + 0.38, leanZ + 0.34],
        [leanX - 0.56, baseY + trunkH + 0.52, leanZ - 0.16],
        [leanX + 0.18, baseY + trunkH + 0.72, leanZ - 0.36],
        [leanX + 0.52, baseY + trunkH + 0.88, leanZ + 0.08],
        [leanX - 0.22, baseY + trunkH + 1.02, leanZ + 0.24],
      ]
    : [[0.42, baseY + trunkH + 0.48, 0.22], [-0.38, baseY + trunkH + 0.52, 0.18], [0.02, baseY + trunkH + 0.62, -0.36], [0.0, baseY + trunkH + 0.86, 0.04]];

  const clusters = [];
  const gustOut = evalWindGust([0, 0, 0], 0);
  const dirScratch = [0, 0, 0];
  const anchorPos = [0, 0, 0];

  for (let i = 0; i < branches.length; i++) {
    const [bx, by, bz] = branches[i];
    emit(K, g, barkMat, bar([leanX, baseY + trunkH * 0.88, leanZ], [bx, by - 0.08, bz], 0.042, 8, 0.022), { name: `${name}.limb.${i}` });
    const node = K.dynamic(g, `${name}.crown.${i}`, bx, by, bz);
    const rx = spread * (isMaple ? 0.46 : 0.46) * (0.84 + 0.26 * hash01(seed, i + 1));
    const ry = spread * (isMaple ? 0.16 : 0.38);
    const rz = spread * (isMaple ? 0.40 : 0.44);
    const c1 = K.egg(node, i % 3 === 0 ? folDeep : i % 3 === 1 ? folMid : folLit, 0, 0, 0, rx, ry, rz, 12);
    c1.name = `${name}.lobe.${i}.a`;
    c1.userData.nxNoCollide = true;
    const c2 = K.egg(node, folLit, rx * 0.38, ry * 0.42, -rz * 0.20, rx * 0.66, ry * 0.64, rz * 0.64, 10);
    c2.name = `${name}.lobe.${i}.b`;
    c2.userData.nxNoCollide = true;

    // Bright burnt-orange citrus fruits gleaming cleanly on the outer rim of the canopy.
    if (!isMaple) {
      for (let f = 0; f < 6; f++) {
        const a = (f / 6) * TAU + i * 0.95;
        const fruit = K.egg(node, fruitMat, cos(a) * rx * 0.95, -ry * 0.05 + 0.18 * (f % 3 - 1), sin(a) * rz * 0.95, 0.052, 0.048, 0.052, 8);
        fruit.name = `${name}.orange.${i}.${f}`;
        fruit.userData.nxNoCollide = true;
      }
    }
    clusters.push({ node, home: [bx, by, bz], seed: seed * 23 + i });
  }

  function setWind(t, wind) {
    anchorPos[0] = g.position.x;
    anchorPos[1] = g.position.y;
    anchorPos[2] = g.position.z;
    const field = wind?.isWindField ? wind : null;
    const dir = field ? field.heading(t, dirScratch) : [0.85, 0, 0.52];
    const amp = field ? clamp(field.speed / 4.2, 0.15, 2.2) : (Number.isFinite(wind) ? wind : 1);
    for (let i = 0; i < clusters.length; i++) {
      const cl = clusters[i];
      evalWindGust(anchorPos, t, {
        localPos: cl.home,
        maxHeight: height,
        windDir: dir,
        trunkAmp: 0.068 * amp,
        branchAmp: 0.036 * amp,
        leafAmp: 0.018 * amp,
        seed: cl.seed,
        field,
      }, gustOut);
      cl.node.position.set(gustOut.localPosition[0], gustOut.localPosition[1], gustOut.localPosition[2]);
      const tilt = (gustOut.branchDeflection + gustOut.leafFlutter) * 0.72;
      cl.node.rotation.set(tilt * dir[2], 0, -tilt * dir[0]);
    }
  }
  setWind(0, 0.7);

  tagFurniture(g, {
    id: name,
    kind: 'botanical_tree',
    solids: [solidSpan('base', planter ? -0.48 : -0.18, planter ? 0.48 : 0.18, 0, baseY + trunkH, planter ? -0.48 : -0.18, planter ? 0.48 : 0.18)],
    grounded: true,
    corridorExempt: true,
  });
  return expose(g, { setWind, setTime: setWind }, {}, { kind: variant, height, spread });
}

/**
 * Carved stone garden bench (for Greek Stoa, Ottoman Court, Medieval Cloister) with moulded seat
 * slab and scrolled stone leg supports, grounded at y = 0.
 */
export function createStoneBench(K, parent, opts = {}) {
  const { width = 1.65, depth = 0.48, height = 0.45, material = 'statuary' } = opts;
  const name = uid('StoneBench', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const mat = archMaterial(K, material);
  const hw = width / 2;
  const hd = depth / 2;
  const soup = concat(
    // Moulded top slab
    softBlock(-hw, hw, height - 0.08, height, -hd, hd, 0.014),
    // Recessed under-lip
    softBlock(-hw + 0.06, hw - 0.06, height - 0.12, height - 0.082, -hd + 0.05, hd - 0.05, 0.008),
    // Two sculpted stone leg piers
    softBlock(-hw + 0.14, -hw + 0.30, 0, height - 0.122, -hd + 0.05, hd - 0.05, 0.014),
    softBlock(hw - 0.30, hw - 0.14, 0, height - 0.122, -hd + 0.05, hd - 0.05, 0.014),
    // Plinth shoes
    softBlock(-hw + 0.11, -hw + 0.33, 0, 0.06, -hd + 0.02, hd - 0.02, 0.01),
    softBlock(hw - 0.33, hw - 0.11, 0, 0.06, -hd + 0.02, hd - 0.02, 0.01),
  );
  emit(K, g, mat, soup, { name: `${name}.stone`, crease: 0.45 });
  tagFurniture(g, {
    id: name,
    kind: 'bench',
    solids: [solidSpan('bench', -hw, hw, 0, height, -hd, hd)],
    grounded: true,
    corridorExempt: true,
  });
  const seatLeft = K.anchor(g, `${name}.seatLeft`, -width * 0.25, height, 0.04);
  const seatRight = K.anchor(g, `${name}.seatRight`, width * 0.25, height, 0.04);
  return expose(g, {}, { seatLeft, seatRight }, { width, depth, height, seatY: height });
}

/**
 * Carved granite Japanese stone lantern (*tōrō*) with warm flickering oil flame inside its pierced
 * firebox (`tagEmitter` coupled to `applyDraught`).
 */
export function createStoneLantern(K, parent, opts = {}) {
  const { height = 1.52, lit = 1.0 } = opts;
  const name = uid('StoneLantern', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const stone = groundMaterial(K, 'granite');
  const s = height / 1.52;

  // Base pedestal, octagonal shaft, middle platform (chudai), pierced firebox posts, sweeping roof (kasa), jewel finial (hoju).
  emit(K, g, stone, turned([
    [0.26 * s, 0], [0.27 * s, 0.06 * s], [0.20 * s, 0.14 * s], [0.105 * s, 0.20 * s],
    [0.095 * s, 0.72 * s], [0.18 * s, 0.80 * s], [0.24 * s, 0.88 * s], [0.22 * s, 0.93 * s],
  ], 8), { name: `${name}.pedestal`, crease: 0.45 });

  // Four slim corner piers of the firebox (hibukuro) leaving open glowing windows.
  const posts = [];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    const px = cos(a) * 0.14 * s;
    const pz = sin(a) * 0.14 * s;
    posts.push(softBlock(px - 0.028 * s, px + 0.028 * s, 0.92 * s, 1.16 * s, pz - 0.028 * s, pz + 0.028 * s, 0.005));
  }
  emit(K, g, stone, concat(...posts), { name: `${name}.firebox`, crease: 0.45 });

  // Broad sweeping hexagonal/octagonal roof (kasa) & lotus finial (hoju).
  emit(K, g, stone, turned([
    [0.34 * s, 1.16 * s], [0.35 * s, 1.20 * s], [0.26 * s, 1.29 * s], [0.14 * s, 1.36 * s],
    [0.06 * s, 1.40 * s], [0.08 * s, 1.44 * s], [0.05 * s, 1.49 * s], [0.008 * s, 1.52 * s],
  ], 8), { name: `${name}.roof`, crease: 0.45 });

  const flameMat = K.mat('#F2B158', 0.35, 0, { name: `${name}.flameMat`, unique: true, emissive: '#EE9E42', emissiveIntensity: 2.1 * lit });
  const flameMesh = K.egg(g, flameMat, 0, 1.03 * s, 0, 0.032 * s, 0.052 * s, 0.032 * s, 10);
  flameMesh.name = `${name}.flame`;
  flameMesh.userData.nxNoShadow = true;
  flameMesh.userData.nxNoCollide = true;

  const lightAnchor = K.anchor(g, `${name}.light`, 0, 1.04 * s, 0);
  const emitter = tagEmitter(g, {
    id: name,
    source: 'olive_oil_lamp',
    anchor: lightAnchor,
    lumens: 110,
    kelvin: 1950,
    look: { color: '#E8A556', intensity: 1.8, distance: 4.5, decay: 2 },
    drive: (f, level) => {
      flameMesh.visible = level > 0.02;
      flameMat.emissiveIntensity = 2.0 * f.gain * level;
      flameMesh.rotation.set(f.leanX * 0.7, 0, f.leanZ * 0.7);
      flameMesh.scale.set(f.width, f.height, f.width);
    },
  });
  emitter.state.level = lit;

  tagFurniture(g, {
    id: name,
    kind: 'lantern',
    solids: [solidSpan('lantern', -0.30 * s, 0.30 * s, 0, height, -0.30 * s, 0.30 * s)],
    grounded: true,
    corridorExempt: true,
  });
  return expose(g, { setLit: (u) => { emitter.state.level = clamp(u, 0, 2); } }, { light: lightAnchor }, { height, emitter });
}

/**
 * Coopered oak cargo barrel with forged iron hoops, grounded cleanly at y = 0.
 */
export function createCargoBarrel(K, parent, opts = {}) {
  const { height = 0.84, radius = 0.28, laid = false } = opts;
  const name = uid('Barrel', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const wood = K.m.oak;
  const iron = K.m.castIron;
  const belly = radius * 1.14;
  const profile = [
    [radius * 0.88, 0], [radius * 0.90, 0.05], [belly * 0.98, height * 0.28],
    [belly, height * 0.50], [belly * 0.98, height * 0.72], [radius * 0.90, height - 0.05], [radius * 0.88, height],
  ];
  const body = turned(profile, 20);
  const hoops = [0.09, 0.26, 0.74, 0.91].map((u) => {
    const r = lerp(radius * 0.90, belly, sin(Math.PI * u)) + 0.008;
    const y0 = u * height - 0.018;
    return turned([[r - 0.01, y0], [r, y0], [r, y0 + 0.036], [r - 0.01, y0 + 0.036]], 20);
  });
  const place = (soup) => (laid ? move(soup, 0, belly, 0) : soup);
  const orient = (soup) => {
    if (!laid) return soup;
    const out = [];
    for (let i = 0; i < soup.length; i += 3) out.push(soup[i + 1] - height / 2, soup[i + 2] + belly, -soup[i]);
    return out;
  };
  emit(K, g, wood, orient(body), { name: `${name}.staves`, crease: 0.75 });
  emit(K, g, iron, orient(concat(...hoops)), { name: `${name}.hoops`, crease: 0.45 });
  if (laid) {
    tagFurniture(g, { id: name, kind: 'barrel', solids: [solidSpan('barrel', -height / 2, height / 2, 0, belly * 2, -belly, belly)], grounded: true, corridorExempt: true });
  } else {
    tagFurniture(g, { id: name, kind: 'barrel', solids: [solidSpan('barrel', -belly, belly, 0, height, -belly, belly)], grounded: true, corridorExempt: true });
  }
  return expose(g, {}, {}, { height, radius: belly, laid });
}

/**
 * Strapped timber shipping crate with battened frame & recessed planks, grounded at y = 0.
 */
export function createCargoCrate(K, parent, opts = {}) {
  const { width = 0.82, height = 0.68, depth = 0.64, material = 'pine' } = opts;
  const name = uid('Crate', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const mat = K.m[material] ?? groundMaterial(K, 'weathered');
  const hw = width / 2;
  const hd = depth / 2;
  const b = 0.055;
  const parts = [
    softBlock(-hw + 0.025, hw - 0.025, 0.02, height - 0.02, -hd + 0.025, hd - 0.025, 0.006),
    // Corner vertical battens
    softBlock(-hw, -hw + b, 0, height, -hd, -hd + b, 0.005),
    softBlock(hw - b, hw, 0, height, -hd, -hd + b, 0.005),
    softBlock(-hw, -hw + b, 0, height, hd - b, hd, 0.005),
    softBlock(hw - b, hw, 0, height, hd - b, hd, 0.005),
    // Horizontal rail battens front & back
    softBlock(-hw + b + 0.002, hw - b - 0.002, 0, b, hd - 0.032, hd, 0.004),
    softBlock(-hw + b + 0.002, hw - b - 0.002, height - b, height, hd - 0.032, hd, 0.004),
    softBlock(-hw + b + 0.002, hw - b - 0.002, 0, b, -hd, -hd + 0.032, 0.004),
    softBlock(-hw + b + 0.002, hw - b - 0.002, height - b, height, -hd, -hd + 0.032, 0.004),
  ];
  emit(K, g, mat, concat(...parts), { name: `${name}.wood`, crease: 0.45 });
  tagFurniture(g, {
    id: name,
    kind: 'crate',
    solids: [solidSpan('crate', -hw, hw, 0, height, -hd, hd)],
    grounded: true,
    corridorExempt: true,
  });
  return expose(g, {}, {}, { width, height, depth });
}

// ── 4. Shared Outdoor Setting Environment & Coordinator ──────────────────────

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Stamps a named character staging anchor onto `parent` at exact walkable ground `(x, y, z)`
 * facing `yaw`, recording its role (`walkway`, `seat`, `viewpoint`, `hero`, `entry`).
 */
export function addStagingAnchor(K, parent, table, key, { x, y, z, yaw = 0, role = 'walkway', seatY = null }) {
  const node = K.anchor(parent, `${parent.name}.stage.${key}`, x, y, z);
  node.rotation.y = yaw;
  node.userData.staging = Object.freeze({ key, role, x, y, z, yaw, seatY });
  table[key] = node;
  return node;
}

/**
 * Builds the shared live environment wrapper for any outdoor era setting:
 *   - Shared `createWeather` + `wind` field
 *   - `createPhysicalLighting({ softShadows: true, constrained: true, ... })` + named hue scheme
 *   - Layered `createSkyBackdrop({ layers: true })`
 *   - Optional `createSurfaceWeather` (wetness, puddles, snow, dust, sand ripples)
 *   - Coherent `update(t)` & `evaluateLighting(t)` methods ready for `createDirector`
 */
export function buildOutdoorHarness(K, setting, {
  spec,
  heightAt,
  staging,
  drivers = {},
  emitters = [],
  lampReflections = [],
  surfaceWeatherOpts = null,
  windowShafts = null,
  extraVariants = [],
  bounds = null,
} = {}) {
  const root = setting;
  const {
    windTrees = [],
    drapes = [],
    hangingLights = [],
    draughtEmitters = [],
    waterElements = [],
    fireElements = [],
    weatherElements = [],
    customUpdaters = [],
  } = drivers;

  // Gather all variants present under this setting for era & integrity verification.
  const variantSet = new Set(extraVariants);
  root.traverse((o) => {
    const v = o.userData?.info?.variant || o.userData?.nx?.physics?.variant?.id;
    if (typeof v === 'string') variantSet.add(v);
    if (Array.isArray(o.userData?.info?.setting?.variants)) {
      for (const sv of o.userData.info.setting.variants) variantSet.add(sv);
    }
  });

  // Collect any tagged emitters automatically if not explicitly listed.
  const allEmitters = [...emitters];
  root.traverse((o) => {
    if (Array.isArray(o.userData?.emitters)) {
      for (const e of o.userData.emitters) {
        if (!allEmitters.includes(e)) allEmitters.push(e);
      }
    }
  });

  // Pre-build hanging light pendulum plans once per wind field (WeakMap cache).
  const hangPlans = new WeakMap();
  const getHangPlans = (wind) => {
    let plans = hangPlans.get(wind);
    if (!plans) {
      const sampleScratch = createWindSample();
      plans = hangingLights.map(({ fixture, windScale = 0.65, gust = 0.025 }) => {
        const anchor = fixture.userData.anchors?.swing ?? fixture;
        const pos = new T.Vector3();
        anchor.getWorldPosition(pos);
        const windFn = (t, out) => {
          wind.sample(pos.x, max(1.0, pos.y), pos.z, t, sampleScratch);
          out[0] = sampleScratch.x * windScale;
          out[1] = 0;
          out[2] = sampleScratch.z * windScale;
          return out;
        };
        const plan = fixture.userData.api.planSwing({
          wind: windFn,
        });
        return { fixture, plan, windFn };
      });
      hangPlans.set(wind, plans);
    }
    return plans;
  };

  // Optional shared surface weather (puddles, wetness, sand ripples, snow, dust).
  let surfaceWeather = null;
  if (surfaceWeatherOpts) {
    surfaceWeather = createSurfaceWeather(surfaceWeatherOpts);
    surfaceWeather.apply(root);
  }

  // Default steady wind field so `setting.userData.api.update(t)` works even standalone.
  const defaultWeather = createWeather({
    timeline: spec.weatherTimeline ?? { preset: spec.weatherPreset, ...(spec.weatherFields ?? {}) },
    site: spec.site,
    start: spec.weatherStart ?? null,
    seed: spec.seed ?? 7,
    duration: 120,
  });
  const defaultState = createWeatherState();
  const defaultWind = defaultWeather.wind;

  function update(t, overrides = {}) {
    const weather = overrides.weather ?? defaultWeather;
    const state = overrides.state ?? defaultState;
    if (!overrides.state) weather.at(t, state);
    const wind = overrides.wind ?? weather.wind ?? defaultWind;
    const tones = overrides.tones ?? undefined;

    for (let i = 0; i < windTrees.length; i++) {
      const tr = windTrees[i];
      if (tr?.userData?.api?.setWind) tr.userData.api.setWind(t, wind);
    }
    for (let i = 0; i < drapes.length; i++) {
      const dr = drapes[i];
      if (dr?.userData?.api?.update) dr.userData.api.update(t, wind);
      else if (typeof dr?.update === 'function') dr.update(t, wind);
    }
    if (hangingLights.length) {
      const plans = getHangPlans(wind);
      for (let i = 0; i < plans.length; i++) {
        const { fixture, plan, windFn } = plans[i];
        fixture.userData.api.poseSwing(plan, t);
        fixture.userData.api.setTime(t, windFn);
      }
    }
    for (let i = 0; i < draughtEmitters.length; i++) {
      const de = draughtEmitters[i];
      if (de.emitter?.anchor) applyDraught(de.emitter, wind, t, de.opts);
    }
    for (let i = 0; i < waterElements.length; i++) {
      const w = waterElements[i];
      if (w.fountain?.userData?.api?.setTime) w.fountain.userData.api.setTime(t);
      if (w.element?.userData?.api?.update) w.element.userData.api.update(t, { tones, ...(w.opts ?? {}) });
    }
    for (let i = 0; i < fireElements.length; i++) {
      const f = fireElements[i];
      if (f.element?.userData?.api?.update) f.element.userData.api.update(t, { wind, tones, level: f.level ?? 1, density: f.density ?? 1 });
    }
    for (let i = 0; i < weatherElements.length; i++) {
      const we = weatherElements[i];
      we.update(t, { weather, wind, state, tones });
    }
    for (let i = 0; i < customUpdaters.length; i++) {
      customUpdaters[i](t, { weather, wind, state, tones });
    }
    if (surfaceWeather) {
      const sw = overrides.surface ?? {};
      surfaceWeather.set({
        wetness: sw.wetness ?? state.wetness,
        puddles: sw.puddles ?? state.puddles,
        snow: sw.snow ?? clamp(state.snowDepth / 0.025, 0, 1),
        dust: sw.dust ?? (spec.surfaceDust ?? 0),
        tones,
      });
    }
    return root;
  }

  /**
   * Builds a complete, director-ready outdoor lighting, sky, weather & update environment for this setting.
   */
  function createEnvironment({
    weatherTimeline = null,
    site = null,
    weatherStart = null,
    ev = null,
    hueScheme = null,
    hueStrength = null,
    view = null,
    skyParent = null,
  } = {}) {
    const activeSite = { ...spec.site, ...(site ?? {}) };
    const activeWeather = createWeather({
      timeline: weatherTimeline ?? spec.weatherTimeline ?? { preset: spec.weatherPreset, ...(spec.weatherFields ?? {}) },
      site: activeSite,
      start: weatherStart ?? spec.weatherStart ?? null,
      seed: spec.seed ?? 7,
      duration: 120,
    });
    const activeView = view ?? spec.defaultCamera;
    const sky = createSkyBackdrop(K, skyParent ?? root, {
      name: `${root.name}.sky`,
      horizon: spec.skyHorizon ?? -0.24,
      fov: spec.skyFov ?? 52,
      layers: true,
    });

    const day0 = evalDaylight(activeWeather.daylight(0));
    const keyLux = spec.keyLux ?? max(1.5, day0.totalLux);
    const lighting = createPhysicalLighting({
      emitters: allEmitters.length ? allEmitters : null,
      daylight: activeWeather.daylight(0),
      exposure: createExposure({ keyLux, biasStops: ev ?? spec.ev ?? 0 }),
      groundAlbedo: spec.groundAlbedo ?? 0.22,
      white: spec.white ?? 5400,
      adaptation: spec.adaptation ?? 0.78,
      constrained: true,
      strength: hueStrength ?? spec.hueStrength ?? 'moderate',
      focus: spec.focus ?? [0, 1.0, 0],
      softShadows: true,
      maxPoints: 4,
      maxSpots: 2,
    });

    const state = createWeatherState();
    const banks = [];
    let tones = null;
    const activeScheme = hueScheme ?? spec.hueScheme ?? null;
    const activeStrength = hueStrength ?? spec.hueStrength ?? 'moderate';

    const resolvedLampPositions = () => {
      root.updateMatrixWorld(true);
      const out = [];
      for (let i = 0; i < lampReflections.length; i++) {
        const lr = lampReflections[i];
        const e = lr.anchor.matrixWorld.elements;
        const c = constrainLightColor(chromaticityToLinear({ kelvin: lr.kelvin ?? 2150 }), { strength: activeStrength });
        out.push({
          pos: [e[12], e[13], e[14]],
          color: c,
          power: ((lr.lumens ?? 420) / 12.57) * lighting.exposure.scale / max(1e-6, linearLuminance(c)),
        });
      }
      return out;
    };

    let cachedLamps = null;
    function step(t, surfaceOverrides = {}) {
      activeWeather.at(t, state);
      evalDaylight(activeWeather.daylight(t), lighting.sky);
      if (!cachedLamps) cachedLamps = resolvedLampPositions();
      tones = weatherTones(lighting.sky, {
        exposure: lighting.exposure,
        tone: lighting.tone,
        lamps: cachedLamps,
        flash: 0.8 * state.flash,
      }, tones);
      update(t, { weather: activeWeather, wind: activeWeather.wind, state, tones, surface: surfaceOverrides });
      lighting.update(t);
      return state;
    }

    function evaluateLighting(t) {
      activeWeather.at(t, state);
      evalDaylight(activeWeather.daylight(t), lighting.sky);
      sky.userData.api.setDaylight(lighting.sky, {
        exposure: lighting.exposure,
        tone: lighting.tone,
        hold: spec.skyHold ?? 0.72,
        clouds: spec.clouds ?? clamp(0.18 + 0.55 * state.cloud, 0, 1),
        drift: activeWeather.cloudDrift(t),
        starGain: spec.starGain ?? 1.0,
      });
      const hasFog = state.fogBanks > 0.02;
      const atmosphere = createAtmosphereState({
        visibility: min(state.visibility, 22000),
        scaleHeight: hasFog ? 1.8 : 0,
        distanceScale: hasFog ? (spec.fogDistanceScale ?? 2.8) : (spec.hazeDistanceScale ?? 14),
        start: -1,
        daylight: lighting.sky,
        exposure: lighting.exposure,
        tone: lighting.tone,
        viewAzimuth: activeView.azimuth,
        viewElevation: activeView.elevation,
        backgroundDistance: hasFog ? 26 : 0,
        banks: hasFog
          ? evalFogBanks(t, {
              wind: activeWeather.wind,
              area: spec.fogArea ?? { minX: -5, maxX: 5, minZ: -4, maxZ: 4 },
              count: 4,
              density: 0.56 * state.fogBanks,
              height: 0.68,
              length: 2.6,
              seed: spec.seed ?? 7,
            }, banks)
          : null,
      });
      const shaftExtras = windowShafts ? windowShafts(lighting, t, state) : {};
      let litState = lighting.evaluate(t, {
        shadowSpan: spec.shadowSpan ?? 9.2,
        atmosphere,
        ...shaftExtras,
      });
      if (activeScheme) {
        const scheme = buildLightScheme(activeScheme, { strength: activeStrength });
        const mixWeight = activeStrength === 'vivid' ? 0.30 : activeStrength === 'moderate' ? 0.18 : 0.10;
        const harmonize = (col, target) => {
          const lum0 = max(1e-6, linearLuminance(col));
          const mixed = [
            col[0] * (1 - mixWeight) + target[0] * mixWeight,
            col[1] * (1 - mixWeight) + target[1] * mixWeight,
            col[2] * (1 - mixWeight) + target[2] * mixWeight,
          ];
          const lum1 = max(1e-6, linearLuminance(mixed));
          return mixed.map((v) => v * (lum0 / lum1));
        };
        if (litState.dirs?.[0]) litState.dirs[0] = { ...litState.dirs[0], color: harmonize(litState.dirs[0].color, scheme.key) };
        if (litState.dirs?.[1]) litState.dirs[1] = { ...litState.dirs[1], color: harmonize(litState.dirs[1].color, scheme.fill) };
      }
      return litState;
    }

    step(0);
    return { weather: activeWeather, lighting, sky, state, view: activeView, update: step, evaluateLighting, get tones() { return tones; } };
  }

  // Compute bounding box cleanly once.
  root.updateMatrixWorld(true);
  const box = new T.Box3();
  const partBox = new T.Box3();
  const inv = new T.Matrix4().copy(root.matrixWorld).invert();
  const loc = new T.Matrix4();
  root.traverse((o) => {
    if (!o.isMesh || o.userData.nxAtmospheric || o.userData.nxOpen === 'screen') return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    if (o.geometry.boundingBox) {
      partBox.copy(o.geometry.boundingBox).applyMatrix4(loc.multiplyMatrices(inv, o.matrixWorld));
      box.union(partBox);
    }
  });
  const computedBounds = bounds ?? [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z];

  // Ensure initial resting pose is evaluated cleanly at t = 0.
  update(0);

  return expose(
    root,
    { update, heightAt, createEnvironment },
    { staging, emitters: allEmitters },
    {
      settingKey: spec.key,
      label: spec.label,
      setting: Object.freeze({
        eraStart: spec.era[0],
        eraEnd: spec.era[1],
        year: spec.year,
        culture: Object.freeze([...spec.culture]),
        style: spec.style,
        region: spec.region,
        space: 'outdoor',
        variants: Object.freeze([...variantSet].sort()),
      }),
      weatherPreset: spec.weatherPreset,
      site: Object.freeze({ ...spec.site }),
      hueScheme: spec.hueScheme,
      hueStrength: spec.hueStrength,
      defaultCamera: Object.freeze({ ...spec.defaultCamera }),
      stagingNames: Object.freeze(Object.keys(staging)),
      surfaceWeather,
      bounds: computedBounds,
    },
  );
}
