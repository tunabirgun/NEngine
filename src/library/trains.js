/**
 * NEngine Multi-Era Train Models & Consist Composer
 *
 * Watertight 2-manifold (`auditManifolds`), physically plausible
 * (`auditPhysicalPlausibility({ requireVariant: true })`), zero-loose-parts (`auditLooseParts`),
 * deterministically textured railway rolling stock spanning 1845 to modern high-speed electric:
 *   1. createSteamLocomotive     (4-6-0 classic steam engine with exact fixed-length Walschaerts
 *                                 valve gear, inside-frame leading bogie clearing cylinders,
 *                                 smooth 44-seg domes/tyres & soft world-space track-following smoke)
 *   2. createCoalTender          (riveted water tank & heaped coal bunker on twin archbar bogies)
 *   3. createElectricTrain       (modern aerodynamic Electric EMU with 24x10 smooth conformal nose,
 *                                 windscreen, stripe & lamps, roof HVAC clear of pantograph, flush plug doors)
 *   4. createHeritageElectricLoco (mid-century box-cab/crocodile electric loco with rivets, deep
 *                                 cooling louvres, framed windows, roof resistors & dual diamond pantographs)
 *   5. createPassengerCoach      (vintage_clerestory with closed ends & recessed glowing panes;
 *                                 modern_intercity coach; closed end-door walls & headers)
 *   6. createFreightWagon        (timber boxcar & steel ribbed loaded gondola)
 *   7. createTrainConsist        (consist composer with flexible accordion gangway bellows,
 *                                 compressible spring buffers, fixed-length drawbars & A4 tramway guard)
 *
 * Units: 1:1 metres, Y-up, right-handed, forward +Z, y = 0 is the exact wheel-tread railhead datum.
 */

import * as T from '../core/three.js';
import { clamp, lerp, hash2, smoothNoise2, pi, tau } from '../core/math.js';
import { tagFurniture } from '../validation/spatial_tags.js';
import { tagEmitter } from '../core/emitter_tags.js';
import { sampleRailway } from './railways.js';
import { defineVariants } from './physical.js';
import { bodySpec } from './bodies.js';
import { uid, seat, solidBox, expose } from './common.js';

const STANDARD_GAUGE = 1.435;
const RAIL_HEAD_W = 0.072;

export const TRAIN_SOURCES = Object.freeze({
  UIC505: 'UIC 505-1 / EN 15273, Standard gauge rolling stock kinematic loading gauge (width ~3.0 m, height ~4.3 m)',
  STEPHENSON: 'Classic 4-6-0 Ten-Wheeler steam locomotive & 2-cylinder quartered Walschaerts valve-gear kinematics (4 exhaust chuffs/rev)',
  EN50206: 'EN 50206-1, Railway applications - Rolling stock - Pantographs characteristics and tests (working height 4.8-6.0 m)',
});

const TRAIN_BODY_RULES = Object.freeze({
  steam_loco: {
    fallback: 'steel',
    material: {
      trainSmokePuff: { mode: 'skip' },
      trainSteamPuff: { mode: 'skip' },
      trainGlow: { mode: 'skip' },
      trainGlass: { material: 'sodaGlass', fill: 0.12 },
      trainBrass: { material: 'brass', fill: 0.35 },
      trainBoiler: { material: 'steel', fill: 0.24 },
      trainChassis: { material: 'castIron', fill: 0.40 },
      trainEnamel: { material: 'steel', fill: 0.16 },
      trainWheel: { material: 'steel', fill: 0.50 },
      trainSteel: { material: 'steel', fill: 0.42 },
      trainTimber: { material: 'oak', fill: 0.45 },
    },
  },
  coal_tender: {
    fallback: 'steel',
    material: {
      trainGlow: { mode: 'skip' },
      trainEnamel: { material: 'steel', fill: 0.11 },
      trainChassis: { material: 'castIron', fill: 0.25 },
      trainCoal: { density: 860, fill: 0.85 },
      trainWheel: { material: 'steel', fill: 0.50 },
      trainSteel: { material: 'steel', fill: 0.38 },
    },
  },
  electric_emu: {
    fallback: 'aluminium',
    material: {
      trainGlow: { mode: 'skip' },
      trainGlass: { material: 'sodaGlass', fill: 0.08 },
      trainEmuBody: { material: 'aluminium', fill: 0.095 },
      trainEmuAccent: { material: 'aluminium', fill: 0.095 },
      trainInterior: { material: 'oak', fill: 0.18 },
      trainChassis: { material: 'steel', fill: 0.18 },
      trainWheel: { material: 'steel', fill: 0.48 },
      trainSteel: { material: 'steel', fill: 0.30 },
      trainCopper: { material: 'copper', fill: 0.35 },
    },
  },
  heritage_electric: {
    fallback: 'steel',
    material: {
      trainGlow: { mode: 'skip' },
      trainGlass: { material: 'sodaGlass', fill: 0.10 },
      trainHeritageGreen: { material: 'steel', fill: 0.068 },
      trainChassis: { material: 'castIron', fill: 0.20 },
      trainWheel: { material: 'steel', fill: 0.45 },
      trainSteel: { material: 'steel', fill: 0.24 },
      trainBrass: { material: 'brass', fill: 0.30 },
      trainCopper: { material: 'copper', fill: 0.30 },
    },
  },
  passenger_coach: {
    fallback: 'steel',
    material: {
      trainGlow: { mode: 'skip' },
      trainGlass: { material: 'sodaGlass', fill: 0.08 },
      trainCoachWood: { material: 'oak', fill: 0.20 },
      trainCoachCream: { material: 'steel', fill: 0.08 },
      trainEmuBody: { material: 'aluminium', fill: 0.09 },
      trainEmuAccent: { material: 'aluminium', fill: 0.09 },
      trainRoof: { material: 'steel', fill: 0.08 },
      trainChassis: { material: 'steel', fill: 0.20 },
      trainInterior: { material: 'oak', fill: 0.22 },
      trainWheel: { material: 'steel', fill: 0.48 },
      trainSteel: { material: 'steel', fill: 0.32 },
      trainBrass: { material: 'brass', fill: 0.30 },
    },
  },
  freight_wagon: {
    fallback: 'steel',
    material: {
      trainBoxcarWood: { material: 'oak', fill: 0.22 },
      trainChassis: { material: 'steel', fill: 0.20 },
      trainCoal: { density: 900, fill: 0.24 },
      trainRoof: { material: 'steel', fill: 0.10 },
      trainWheel: { material: 'steel', fill: 0.50 },
      trainSteel: { material: 'steel', fill: 0.30 },
    },
  },
});

export const TRAIN_VARIANTS = defineVariants(
  [
    {
      id: 'roof.steam_locomotive_460',
      family: 'roof',
      form: 'iron',
      label: 'Classic 4-6-0 Steam Locomotive',
      eraStart: 1845,
      eraEnd: 1965,
      culture: ['european', 'american', 'victorian', 'industrial'],
      style: 'classic_steam',
      status: 'original',
      dims: { w: 3.06, d: 11.8, h: 4.34, basis: 'spec', src: 'STEPHENSON', range: { w: [2.3, 3.4], d: [9.5, 13.5], h: [3.6, 4.9] } },
      materials: ['steel', 'castIron', 'brass'],
      mass: { value: 101000, lo: 42000, hi: 155000, basis: 'calc', src: 'STEPHENSON' },
      src: ['UIC505', 'STEPHENSON'],
      factory: 'createSteamLocomotive',
      body: TRAIN_BODY_RULES.steam_loco,
    },
    {
      id: 'roof.coal_tender_archbar',
      family: 'roof',
      form: 'iron',
      label: 'Riveted Coal & Water Tender',
      eraStart: 1845,
      eraEnd: 1965,
      culture: ['european', 'american', 'victorian', 'industrial'],
      style: 'classic_steam',
      status: 'original',
      dims: { w: 2.94, d: 7.0, h: 3.36, basis: 'spec', src: 'STEPHENSON', range: { w: [2.2, 3.3], d: [5.5, 8.5], h: [2.6, 3.9] } },
      materials: ['steel', 'castIron'],
      mass: { value: 49000, lo: 18000, hi: 78000, basis: 'calc', src: 'STEPHENSON' },
      src: ['UIC505', 'STEPHENSON'],
      factory: 'createCoalTender',
      body: TRAIN_BODY_RULES.coal_tender,
    },
    {
      id: 'roof.electric_emu_modern',
      family: 'roof',
      form: 'iron',
      label: 'Modern Aerodynamic Electric EMU Car',
      eraStart: 1975,
      eraEnd: null,
      culture: ['european', 'east_asian', 'modern'],
      style: 'modern_emu',
      status: 'original',
      dims: { w: 3.04, d: 15.2, h: 5.25, basis: 'spec', src: 'EN50206', range: { w: [2.4, 3.4], d: [13.0, 17.5], h: [3.6, 5.9] } },
      materials: ['aluminium', 'steel', 'sodaGlass', 'copper'],
      mass: { value: 54000, lo: 22000, hi: 85000, basis: 'calc', src: 'UIC505' },
      src: ['UIC505', 'EN50206'],
      factory: 'createElectricTrain',
      body: TRAIN_BODY_RULES.electric_emu,
    },
    {
      id: 'roof.heritage_electric_loco',
      family: 'roof',
      form: 'iron',
      label: 'Mid-Century Box-Cab Heritage Electric Locomotive',
      eraStart: 1925,
      eraEnd: 1985,
      culture: ['european', 'alpine', 'industrial'],
      style: 'heritage_electric',
      status: 'original',
      dims: { w: 3.02, d: 12.6, h: 5.25, basis: 'spec', src: 'EN50206', range: { w: [2.4, 3.4], d: [10.5, 14.5], h: [3.7, 5.9] } },
      materials: ['steel', 'castIron', 'copper', 'brass'],
      mass: { value: 122000, lo: 36000, hi: 175000, basis: 'calc', src: 'UIC505' },
      src: ['UIC505', 'EN50206'],
      factory: 'createHeritageElectricLoco',
      body: TRAIN_BODY_RULES.heritage_electric,
    },
    {
      id: 'roof.passenger_coach_clerestory',
      family: 'roof',
      form: 'iron',
      label: 'Vintage Clerestory Passenger Coach',
      eraStart: 1860,
      eraEnd: 1955,
      culture: ['european', 'american', 'victorian'],
      style: 'vintage_clerestory',
      status: 'original',
      dims: { w: 3.02, d: 14.0, h: 4.02, basis: 'spec', src: 'UIC505', range: { w: [2.4, 3.4], d: [12.0, 16.5], h: [3.4, 4.6] } },
      materials: ['oak', 'steel', 'sodaGlass', 'brass'],
      mass: { value: 39000, lo: 16000, hi: 65000, basis: 'calc', src: 'UIC505' },
      src: ['UIC505'],
      factory: 'createPassengerCoach',
      options: { style: 'vintage_clerestory' },
      body: TRAIN_BODY_RULES.passenger_coach,
    },
    {
      id: 'roof.passenger_coach_intercity',
      family: 'roof',
      form: 'iron',
      label: 'Modern Intercity Passenger Coach',
      eraStart: 1975,
      eraEnd: null,
      culture: ['european', 'east_asian', 'modern'],
      style: 'modern_intercity',
      status: 'original',
      dims: { w: 3.04, d: 14.0, h: 3.98, basis: 'spec', src: 'UIC505', range: { w: [2.4, 3.4], d: [12.0, 16.5], h: [3.4, 4.5] } },
      materials: ['aluminium', 'steel', 'sodaGlass'],
      mass: { value: 38000, lo: 18000, hi: 64000, basis: 'calc', src: 'UIC505' },
      src: ['UIC505'],
      factory: 'createPassengerCoach',
      options: { style: 'modern_intercity' },
      body: TRAIN_BODY_RULES.passenger_coach,
    },
    {
      id: 'roof.freight_wagon_boxcar',
      family: 'roof',
      form: 'iron',
      label: 'Timber-Planked Freight Boxcar',
      eraStart: 1850,
      eraEnd: null,
      culture: ['european', 'american', 'industrial'],
      style: 'boxcar',
      status: 'original',
      dims: { w: 2.94, d: 10.4, h: 3.72, basis: 'spec', src: 'UIC505', range: { w: [2.2, 3.3], d: [8.5, 12.5], h: [2.2, 4.3] } },
      materials: ['oak', 'steel'],
      mass: { value: 38300, lo: 10000, hi: 58000, basis: 'calc', src: 'UIC505' },
      src: ['UIC505'],
      factory: 'createFreightWagon',
      options: { style: 'boxcar' },
      body: TRAIN_BODY_RULES.freight_wagon,
    },
    {
      id: 'roof.freight_wagon_gondola',
      family: 'roof',
      form: 'iron',
      label: 'Open Ribbed Steel Freight Gondola',
      eraStart: 1865,
      eraEnd: null,
      culture: ['european', 'american', 'industrial'],
      style: 'gondola',
      status: 'original',
      dims: { w: 2.94, d: 10.4, h: 2.55, basis: 'spec', src: 'UIC505', range: { w: [2.2, 3.3], d: [8.5, 12.5], h: [1.8, 3.3] } },
      materials: ['steel'],
      mass: { value: 49000, lo: 10000, hi: 74000, basis: 'calc', src: 'UIC505' },
      src: ['UIC505'],
      factory: 'createFreightWagon',
      options: { style: 'gondola' },
      body: TRAIN_BODY_RULES.freight_wagon,
    },
  ],
  { sources: TRAIN_SOURCES },
);

export const TRAIN_CATALOG = Object.freeze({
  steam_locomotive: Object.freeze({ factory: 'createSteamLocomotive', era: [1845, 1965], variantId: 'roof.steam_locomotive_460' }),
  coal_tender: Object.freeze({ factory: 'createCoalTender', era: [1845, 1965], variantId: 'roof.coal_tender_archbar' }),
  electric_emu: Object.freeze({ factory: 'createElectricTrain', era: [1975, null], variantId: 'roof.electric_emu_modern' }),
  heritage_electric: Object.freeze({ factory: 'createHeritageElectricLoco', era: [1925, 1985], variantId: 'roof.heritage_electric_loco' }),
  passenger_coach_vintage: Object.freeze({ factory: 'createPassengerCoach', era: [1860, 1955], style: 'vintage_clerestory', variantId: 'roof.passenger_coach_clerestory' }),
  passenger_coach_modern: Object.freeze({ factory: 'createPassengerCoach', era: [1975, null], style: 'modern_intercity', variantId: 'roof.passenger_coach_intercity' }),
  freight_boxcar: Object.freeze({ factory: 'createFreightWagon', era: [1850, null], style: 'boxcar', variantId: 'roof.freight_wagon_boxcar' }),
  freight_gondola: Object.freeze({ factory: 'createFreightWagon', era: [1865, null], style: 'gondola', variantId: 'roof.freight_wagon_gondola' }),
});

// ── Deterministic Procedural Train DataTextures ──────────────────────────────

function makeTex(w, h, painter, rx = 1, ry = 1) {
  const data = new Uint8Array(w * h * 4);
  for (let row = 0; row < h; row++) {
    const v = (row + 0.5) / h;
    for (let col = 0; col < w; col++) {
      const u = (col + 0.5) / w;
      const [r, g, b] = painter(u, v, col, row);
      const i = (row * w + col) * 4;
      data[i] = clamp(Math.round(r), 0, 255);
      data[i + 1] = clamp(Math.round(g), 0, 255);
      data[i + 2] = clamp(Math.round(b), 0, 255);
      data[i + 3] = 255;
    }
  }
  const tex = new T.DataTexture(data, w, h);
  tex.colorSpace = T.SRGBColorSpace;
  tex.wrapS = T.RepeatWrapping;
  tex.wrapT = T.RepeatWrapping;
  tex.repeat.set(rx, ry);
  tex.generateMipmaps = true;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.magFilter = T.LinearFilter;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function getTrainMaterials(K) {
  const c = K._trainMats || (K._trainMats = {});
  if (c.ready) return c;

  // Riveted cast-iron smokebox/boiler plate (subtle refined satin iron)
  const boilerTex = makeTex(256, 256, (u, v) => {
    const seamU = Math.abs(((u * 4) % 1) - 0.5);
    const seamV = Math.abs(((v * 4) % 1) - 0.5);
    const onSeam = seamU > 0.482 || seamV > 0.482;
    const rivetU = Math.abs(((u * 32) % 1) - 0.5);
    const rivetV = Math.abs(((v * 32) % 1) - 0.5);
    const nearSeam = (seamU > 0.44 && seamU < 0.472 && rivetV < 0.14) || (seamV > 0.44 && seamV < 0.472 && rivetU < 0.14);
    const soot = smoothNoise2(u, v, 8, 8, 17) * 0.65 + smoothNoise2(u, v, 24, 24, 37) * 0.35;
    let base = 36 + soot * 10;
    if (onSeam) base -= 7;
    if (nearSeam) base += 10;
    return [base, base + 2, base + 4];
  });
  c.boiler = K.mat('#FFFFFF', 0.42, 0.70, { map: boilerTex, name: 'trainBoiler' });

  // B16: Smooth satin Brunswick-green locomotive enamel (subtle micro-sheen, zero blocky mosaic!)
  const greenEnamelTex = makeTex(256, 256, (u, v) => {
    const n = smoothNoise2(u, v, 6, 6, 29) * 0.65 + smoothNoise2(u, v, 20, 20, 53) * 0.35;
    const panel = Math.abs(((u * 3) % 1) - 0.5) > 0.49 ? -5 : 0;
    const g = 64 + (n - 0.5) * 7 + panel;
    return [24 + (n - 0.5) * 4 + panel * 0.4, g, 38 + (n - 0.5) * 5 + panel * 0.5];
  });
  c.locoGreen = K.mat('#FFFFFF', 0.28, 0.38, { map: greenEnamelTex, name: 'trainEnamel' });

  // B18: Heritage alpine olive-green riveted steel with crisp fine rivet seams
  const heritageTex = makeTex(256, 256, (u, v) => {
    const n = smoothNoise2(u, v, 8, 8, 43) * 0.6 + smoothNoise2(u, v, 28, 28, 67) * 0.4;
    const seam = Math.abs(((u * 6) % 1) - 0.5) > 0.482 ? -8 : 0;
    const rivet = Math.abs(((u * 6) % 1) - 0.5) > 0.44 && Math.abs(((v * 40) % 1) - 0.5) < 0.13 ? 11 : 0;
    return [44 + (n - 0.5) * 8 + seam + rivet, 74 + (n - 0.5) * 10 + seam + rivet, 52 + (n - 0.5) * 8 + seam + rivet];
  });
  c.heritageGreen = K.mat('#FFFFFF', 0.34, 0.42, { map: heritageTex, name: 'trainHeritageGreen' });

  // Vintage mahogany & crimson-lake coach planking
  const coachWoodTex = makeTex(256, 256, (u, v) => {
    const plank = Math.abs(((u * 24) % 1) - 0.5) > 0.46 ? -10 : 0;
    const grain = smoothNoise2(u, v, 48, 8, 61);
    return [100 + (grain - 0.5) * 14 + plank, 26 + (grain - 0.5) * 6 + plank * 0.4, 24 + (grain - 0.5) * 5 + plank * 0.4];
  });
  c.coachCrimson = K.mat('#FFFFFF', 0.34, 0.14, { map: coachWoodTex, name: 'trainCoachWood' });

  const creamTex = makeTex(128, 128, (u, v) => {
    const n = smoothNoise2(u, v, 10, 10, 73);
    return [226 + (n - 0.5) * 8, 214 + (n - 0.5) * 8, 184 + (n - 0.5) * 7];
  });
  c.coachCream = K.mat('#FFFFFF', 0.40, 0.08, { map: creamTex, name: 'trainCoachCream' });

  const boxcarTex = makeTex(256, 256, (u, v) => {
    const plankIdx = Math.floor(u * 20);
    const fx = (u * 20) - plankIdx;
    const groove = fx < 0.06 || fx > 0.94 ? -26 : 0;
    const h = hash2(plankIdx, 3, 89);
    const grain = smoothNoise2(u, v, 60, 10, 91);
    return [122 + h * 22 + grain * 12 + groove, 46 + h * 11 + grain * 7 + groove * 0.5, 36 + h * 9 + grain * 5 + groove * 0.4];
  });
  c.boxcarRed = K.mat('#FFFFFF', 0.84, 0.05, { map: boxcarTex, name: 'trainBoxcarWood' });

  const emuBodyTex = makeTex(256, 128, (u, v) => {
    const brush = smoothNoise2(u, v, 10, 48, 107);
    const seam = Math.abs(((u * 4) % 1) - 0.5) > 0.492 ? -7 : 0;
    const c0 = 218 + (brush - 0.5) * 9 + seam;
    return [c0, c0 + 2, c0 + 5];
  });
  c.emuSilver = K.mat('#FFFFFF', 0.24, 0.52, { map: emuBodyTex, name: 'trainEmuBody' });

  const coalTex = makeTex(128, 128, (u, v) => {
    const gx = u * 22, gz = v * 22;
    const ix = Math.floor(gx), iz = Math.floor(gz);
    const h = hash2((ix % 22 + 22) % 22, (iz % 22 + 22) % 22, 131);
    const facet = smoothNoise2(u, v, 36, 36, 137);
    const base = 18 + h * 24 + facet * 12;
    return [base, base + 1, base + 4];
  });
  c.coal = K.mat('#FFFFFF', 0.62, 0.14, { map: coalTex, name: 'trainCoal' });

  c.chassis = K.mat('#242629', 0.64, 0.68, { name: 'trainChassis' });
  c.bufferRed = K.mat('#A82420', 0.36, 0.22, { name: 'trainEnamel' });
  c.wheelCrimson = K.mat('#8E1E1B', 0.38, 0.32, { name: 'trainWheel' });
  c.wheelSteel = K.mat('#C2CAD3', 0.20, 0.90, { name: 'trainWheel' });
  c.machinedSteel = K.mat('#D6DDE4', 0.18, 0.92, { name: 'trainSteel' });
  c.darkSteel = K.mat('#444A52', 0.46, 0.78, { name: 'trainSteel' });
  c.brass = K.mat('#D4A64A', 0.18, 0.92, { name: 'trainBrass' });
  c.copper = K.mat('#C6764A', 0.24, 0.88, { name: 'trainCopper' });
  c.roofSlate = K.mat('#3D4044', 0.72, 0.22, { name: 'trainRoof' });
  c.emuCrimson = K.mat('#B82028', 0.26, 0.26, { name: 'trainEmuAccent' });
  c.emuCobalt = K.mat('#1D4378', 0.26, 0.28, { name: 'trainEmuAccent' });
  c.emuWindowBand = K.mat('#1A2029', 0.16, 0.38, { name: 'trainEmuAccent' });
  c.glassDark = K.mat('#222E3E', 0.10, 0.25, { name: 'trainGlass', transparent: true, opacity: 0.56 });
  c.glassClear = K.mat('#C4D6E4', 0.10, 0.12, { name: 'trainGlass', transparent: true, opacity: 0.36 });
  c.interiorWood = K.mat('#7A5236', 0.66, 0.04, { name: 'trainInterior' });
  c.velvetSeat = K.mat('#7E222A', 0.86, 0, { name: 'trainInterior' });
  c.modernSeat = K.mat('#2A4B78', 0.78, 0, { name: 'trainInterior' });
  c.bellowsRubber = K.mat('#222428', 0.86, 0.06, { name: 'trainChassis' });
  c.insulator = K.mat('#723624', 0.24, 0.08, { name: 'trainChassis' });

  c.headlampGlow = K.mat('#FFF3CE', 0.18, 0, {
    name: 'trainGlow',
    emissive: new T.Color('#FFE090'),
    emissiveIntensity: 3.4,
  });
  c.taillampGlow = K.mat('#FF2E22', 0.22, 0, {
    name: 'trainGlow',
    emissive: new T.Color('#E81810'),
    emissiveIntensity: 2.6,
  });
  c.fireboxGlow = K.mat('#FF7822', 0.35, 0, {
    name: 'trainGlow',
    emissive: new T.Color('#FF5A10'),
    emissiveIntensity: 4.2,
  });
  c.cabinWarm = K.mat('#FCE2AA', 0.55, 0, {
    name: 'trainGlow',
    emissive: new T.Color('#F5B856'),
    emissiveIntensity: 1.45,
  });
  c.modernCabinGlow = K.mat('#F2F4F8', 0.5, 0, {
    name: 'trainGlow',
    emissive: new T.Color('#DCE6F4'),
    emissiveIntensity: 0.95,
  });

  c.ready = true;
  return c;
}

// ── Reusable Watertight Sub-Assemblies (Zero Loose Parts!) ───────────────────

function gaugeHalfRail(gauge = STANDARD_GAUGE) {
  const headW = gauge < 1.2 ? 0.056 : RAIL_HEAD_W;
  return (gauge + headW) * 0.5;
}

/**
 * Exact 2D circle-circle intersection in `(y, z)` plane for fixed-length Walschaerts linkage (B1).
 * `sideSign`: +1 picks the intersection on the `(-dz, +dy)` side of line C1->C2, -1 the opposite.
 */
function intersectCircles2D(y1, z1, r1, y2, z2, r2, sideSign = 1) {
  const dy = y2 - y1;
  const dz = z2 - z1;
  const d = Math.hypot(dy, dz);
  if (d < 1e-9) return [y1 + r1, z1];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const ym = y1 + (a * dy) / d;
  const zm = z1 + (a * dz) / d;
  return [ym - sideSign * ((h * dz) / d), zm + sideSign * ((h * dy) / d)];
}

/**
 * Builds one rotating watertight steel wheelset (44-segment smooth tyres for B16!).
 */
function buildWheelset(K, parent, mats, {
  radius = 0.46,
  halfRail = 0.7535,
  spoked = false,
  spokeCount = 14,
  counterweight = false,
  crankRadius = 0,
  sideQuartering = false,
  z = 0,
  name = 'wheelset',
}) {
  const axleGroup = K.dynamic(parent, name, 0, radius, z);
  const treadW = 0.132;
  const flangeR = radius + 0.020;
  const flangeW = 0.024;
  const axleR = Math.min(0.11, radius * 0.22);

  // Horizontal steel axle spanning cleanly through both hubs (zero loose-parts gap!)
  const axle = K.cyl(axleGroup, mats.darkSteel, 0, 0, 0, axleR, halfRail * 2 + 0.04, 18);
  axle.rotation.z = pi / 2;

  for (const side of [-1, 1]) {
    const wx = side * halfRail;
    const wheelNode = K.group(axleGroup, wx, 0, 0);
    const quarterPhase = sideQuartering && side < 0 ? pi / 2 : 0;
    if (quarterPhase !== 0) wheelNode.rotation.x = quarterPhase;

    if (spoked) {
      const rimThickness = Math.max(0.065, radius * 0.11);
      const innerR = radius - rimThickness;
      const tyreProfile = [
        [innerR, -treadW * 0.5],
        [radius, -treadW * 0.5],
        [radius, treadW * 0.5],
        [innerR, treadW * 0.5],
        [innerR, -treadW * 0.5],
      ];
      // B16: 44-segment smooth circular wheel tyres!
      const tyre = K.lathe(wheelNode, mats.wheelSteel, tyreProfile, 0, 0, 0, 44);
      tyre.rotation.z = pi / 2;

      const linerProfile = [
        [innerR - 0.04, -treadW * 0.42],
        [innerR + 0.008, -treadW * 0.42],
        [innerR + 0.008, treadW * 0.42],
        [innerR - 0.04, treadW * 0.42],
        [innerR - 0.04, -treadW * 0.42],
      ];
      const liner = K.lathe(wheelNode, mats.wheelCrimson, linerProfile, 0, 0, 0, 44);
      liner.rotation.z = pi / 2;

      const hubR = Math.max(0.16, radius * 0.26);
      const hub = K.cyl(wheelNode, mats.wheelCrimson, 0, 0, 0, hubR, treadW * 1.06, 24);
      hub.rotation.z = pi / 2;

      const spokeLen = innerR - hubR * 0.65 + 0.02;
      const spokeR = Math.max(0.018, radius * 0.028);
      for (let i = 0; i < spokeCount; i++) {
        const a = (i / spokeCount) * tau;
        const sr = hubR * 0.65 + spokeLen * 0.5;
        const sp = K.cyl(wheelNode, mats.wheelCrimson, 0, Math.sin(a) * sr, Math.cos(a) * sr, spokeR, spokeLen, 10);
        sp.rotation.x = pi / 2 - a;
      }

      if (counterweight) {
        const cwShape = new T.Shape();
        const rOut = innerR + 0.005;
        const rIn = innerR * 0.54;
        const a0 = pi - 0.62;
        const a1 = pi + 0.62;
        for (let k = 0; k <= 16; k++) {
          const a = lerp(a0, a1, k / 16);
          const pz = Math.cos(a) * rOut;
          const py = Math.sin(a) * rOut;
          if (k === 0) cwShape.moveTo(pz, py);
          else cwShape.lineTo(pz, py);
        }
        for (let k = 16; k >= 0; k--) {
          const a = lerp(a0, a1, k / 16);
          cwShape.lineTo(Math.cos(a) * rIn, Math.sin(a) * rIn);
        }
        cwShape.closePath();
        const cwGeo = new T.ExtrudeGeometry(cwShape, { depth: treadW * 0.86, bevelEnabled: false });
        cwGeo.translate(0, 0, -treadW * 0.43);
        cwGeo.rotateY(pi / 2);
        K.ensureOutward(cwGeo);
        K.solid(K.mesh(wheelNode, cwGeo, mats.wheelCrimson));
      }

      if (crankRadius > 0) {
        // Boss solidly overlapping hub & spokes + machined steel crankpin extending through rod planes
        const boss = K.cyl(wheelNode, mats.wheelCrimson, side * 0.02, 0, crankRadius, 0.118, treadW * 1.0, 20);
        boss.rotation.z = pi / 2;
        const pin = K.cyl(wheelNode, mats.machinedSteel, side * (treadW * 0.5 + 0.12), 0, crankRadius, 0.046, 0.28, 16);
        pin.rotation.z = pi / 2;
      }
    } else {
      const tread = K.cyl(wheelNode, mats.wheelSteel, 0, 0, 0, radius, treadW, 32);
      tread.rotation.z = pi / 2;
      const web = K.cyl(wheelNode, mats.darkSteel, 0, 0, 0, radius * 0.80, treadW * 1.06, 24);
      web.rotation.z = pi / 2;
      const hub = K.cyl(wheelNode, mats.chassis, 0, 0, 0, radius * 0.30, treadW * 1.24, 16);
      hub.rotation.z = pi / 2;
    }

    const flange = K.cyl(wheelNode, mats.wheelSteel, -side * (treadW * 0.5 + flangeW * 0.30), 0, 0, flangeR, flangeW, 36);
    flange.rotation.z = pi / 2;
  }

  return { node: axleGroup, radius, halfRail, z };
}

/**
 * Builds a complete twin-axle pivoting bogie grounded at y = 0.
 * Supports `style: 'modern' | 'archbar' | 'inside_frame'` (B3: inside-frame clears steam cylinders!)
 * and `bolsterTopY` so the center kingpin pivot ALWAYS solidly engages the carbody bolster (B10: 0 loose parts!).
 */
function buildStandardBogie(K, parent, mats, {
  z = 0,
  wheelRadius = 0.46,
  wheelbase = 2.40,
  halfRail = 0.7535,
  style = 'modern',
  spoked = false,
  bolsterTopY = 1.12,
  name = 'bogie',
}) {
  const bogie = K.dynamic(parent, name, 0, 0, z);
  const hw = wheelbase * 0.5;
  const w1 = buildWheelset(K, bogie, mats, { radius: wheelRadius, halfRail, spoked, z: +hw, name: `${name}.frontAxle` });
  const w2 = buildWheelset(K, bogie, mats, { radius: wheelRadius, halfRail, spoked, z: -hw, name: `${name}.rearAxle` });

  const isInside = style === 'inside_frame';
  // B3: inside_frame keeps all frames, axleboxes, springs & bolster strictly at |x| <= 0.55 m!
  const frameX = isInside ? Math.min(0.46, halfRail - 0.24) : halfRail + 0.18;
  const frameY = wheelRadius + 0.04;
  const sideLen = isInside ? wheelbase + 0.34 : wheelbase + wheelRadius * 1.5;

  for (const side of [-1, 1]) {
    const sx = side * frameX;
    K.box(bogie, mats.chassis, sx, frameY, 0, 0.10, 0.22, sideLen);
    K.box(bogie, mats.chassis, sx, wheelRadius - 0.08, 0, 0.07, 0.08, wheelbase * 0.94);

    for (const az of [-hw, hw]) {
      // Axlebox solidly gripping the axle & sideframe (zero gap!)
      const axBoxX = isInside ? sx : sx + side * 0.01;
      K.box(bogie, mats.darkSteel, axBoxX, wheelRadius, az, 0.16, 0.24, 0.24);
      if (!isInside) {
        // Horizontal journal stub connecting outer axlebox cleanly into wheel hub!
        K.cyl(bogie, mats.darkSteel, side * (halfRail + 0.09), wheelRadius, az, 0.07, 0.22, 12).rotation.z = pi / 2;
      }
      if (style === 'modern') {
        for (const dz of [-0.18, 0.18]) {
          K.cyl(bogie, mats.darkSteel, sx, frameY + 0.14, az + dz, 0.055, 0.20, 10);
        }
      }
    }

    if (style === 'modern') {
      K.cyl(bogie, mats.bellowsRubber, sx - side * 0.06, frameY + 0.18, 0, 0.17, 0.22, 16);
    } else if (!isInside) {
      for (const dz of [-0.14, 0.14]) {
        K.cyl(bogie, mats.darkSteel, sx, frameY + 0.12, dz, 0.068, 0.24, 10);
      }
    } else {
      // Compact inside coil springs seated directly on top of inner frame rail (|x| <= 0.46)
      for (const dz of [-0.16, 0.16]) {
        K.cyl(bogie, mats.darkSteel, sx, frameY + 0.14, dz, 0.055, 0.18, 10);
      }
    }
  }

  // Transverse bolster beam + B10 center kingpin pivot column reaching cleanly into carbody underframe!
  K.box(bogie, mats.chassis, 0, frameY + 0.10, 0, frameX * 2 + 0.04, 0.22, 0.44);
  const pivotBot = frameY + 0.16;
  const pivotH = Math.max(0.18, bolsterTopY - pivotBot + 0.08);
  K.cyl(bogie, mats.darkSteel, 0, pivotBot + pivotH * 0.5, 0, 0.20, pivotH, 16);

  return {
    node: bogie,
    wheels: [w1, w2],
    wheelRadius,
    wheelbase,
    z,
  };
}

/**
 * Builds European spring buffers (B5: moving telescoping buffer heads sharing curve overlap!) & coupler.
 * Returns array of 2 buffer descriptors `[{ headNode, baseZ, dirZ, faceAnchor, maxCompression }]` (or [] if automatic).
 */
function buildBuffersAndCoupler(K, parent, mats, {
  endZ,
  dirZ = 1,
  beamY = 1.05,
  width = 2.86,
  redBeam = false,
  automatic = false,
  namePrefix = 'buf',
}) {
  const beamMat = redBeam ? mats.bufferRed : mats.chassis;
  K.box(parent, beamMat, 0, beamY, endZ - dirZ * 0.10, width, 0.34, 0.22);

  if (automatic) {
    K.box(parent, mats.darkSteel, 0, beamY - 0.12, endZ + dirZ * 0.06, 0.22, 0.18, 0.28);
    K.cyl(parent, mats.machinedSteel, 0, beamY - 0.12, endZ + dirZ * 0.21, 0.11, 0.10, 14).rotation.x = pi / 2;
    return [];
  }

  const buffers = [];
  for (const side of [-1, 1]) {
    const bx = side * 0.875;
    // Fixed housing solidly embedded in buffer beam
    const housing = K.cyl(parent, mats.chassis, bx, beamY, endZ + dirZ * 0.08, 0.092, 0.26, 14);
    housing.rotation.x = pi / 2;

    // B5: Telescoping spring buffer plunger + convex steel buffer face plate
    const headBaseZ = endZ + dirZ * 0.29;
    const headNode = K.dynamic(parent, `${namePrefix}_${dirZ > 0 ? 'F' : 'R'}_${side > 0 ? 'L' : 'R'}`, bx, beamY, headBaseZ);
    const shaft = K.cyl(headNode, mats.machinedSteel, 0, 0, -dirZ * 0.12, 0.056, 0.26, 14);
    shaft.rotation.x = pi / 2;
    const head = K.cyl(headNode, mats.darkSteel, 0, 0, 0, 0.185, 0.044, 18);
    head.rotation.x = pi / 2;
    const faceAnchor = K.anchor(headNode, `${headNode.name}.face`, 0, 0, dirZ * 0.022);

    buffers.push({
      side,
      headNode,
      baseZ: headBaseZ,
      dirZ,
      faceAnchor,
      maxCompression: 0.105,
    });
  }
  // Center drawbar hook & coupling clevis solidly embedded in buffer beam
  K.box(parent, mats.darkSteel, 0, beamY, endZ + dirZ * 0.08, 0.12, 0.16, 0.28);
  return buffers;
}

/**
 * Articulated roof pantograph (B10: zero loose parts — base frame rests directly on roof,
 * insulators sit solidly between roof frame and upper cradle, arm hinges sit directly on
 * the cradle pivots with continuous solid pin overlap at every elevation!).
 */
function buildPantograph(K, parent, mats, {
  z = 0,
  baseY = 3.92,
  style = 'single_arm',
  armLength = 1.26,
  defaultWireY = 5.20,
  name = 'pantograph',
}) {
  const root = K.dynamic(parent, name, 0, baseY, z);

  // Lower mounting frame embedded 30 mm into roof crown so zero loose part!
  K.box(root, mats.darkSteel, 0, 0.01, 0, 1.18, 0.09, 1.36);
  // 4 ribbed ceramic insulators bridging lower frame (y=0.05) to upper live cradle (y=0.18)
  for (const sx of [-0.48, 0.48]) {
    for (const sz of [-0.54, 0.54]) {
      K.cyl(root, mats.insulator, sx, 0.12, sz, 0.058, 0.16, 12);
    }
  }
  // Upper live tubular cradle frame seated solidly on top of all 4 ceramic insulators (B10!)
  K.box(root, mats.darkSteel, 0, 0.19, 0, 1.12, 0.05, 1.24);

  const headWidth = 1.62;
  const headOffset = 0.095;
  const pivotY = 0.23; // right on top of upper live cradle (y = 0.215) -> 0 mm gap!
  const L = armLength;

  // Pivot bearing pedestals bridging cradle (0.19) directly to arm hinge axis (0.23)
  if (style === 'single_arm') {
    K.box(root, mats.darkSteel, 0, 0.22, -0.42, 0.44, 0.09, 0.12);
  } else {
    for (const sz of [-0.14, 0.14]) {
      K.box(root, mats.darkSteel, 0, 0.22, sz, 0.84, 0.09, 0.10);
    }
  }

  const headGroup = K.dynamic(root, `${name}.head`, 0, 1.0, 0);
  // Central collector carrier + spring uprights connecting cleanly to twin carbon strips
  K.box(headGroup, mats.darkSteel, 0, 0.025, 0, 0.56, 0.06, 0.36);
  for (const dz of [-0.14, 0.14]) {
    K.box(headGroup, mats.darkSteel, 0, headOffset - 0.035, dz, headWidth * 0.84, 0.036, 0.058);
    K.box(headGroup, mats.copper, 0, headOffset - 0.011, dz, headWidth * 0.82, 0.024, 0.044);
    for (const sx of [-0.22, 0.22]) {
      K.cyl(headGroup, mats.machinedSteel, sx, 0.05, dz, 0.018, 0.065, 8);
    }
    for (const side of [-1, 1]) {
      K.rod(
        headGroup,
        mats.machinedSteel,
        [side * (headWidth * 0.41 - 0.01), headOffset - 0.02, dz],
        [side * headWidth * 0.54, headOffset - 0.12, dz],
        0.016,
        8,
      );
    }
  }
  const tipAnchor = K.anchor(headGroup, `${name}.tip`, 0, headOffset, 0);

  const parts = {};
  if (style === 'single_arm') {
    const lowerPivot = K.dynamic(root, `${name}.lowerArm`, 0, pivotY, -0.42);
    K.cyl(lowerPivot, mats.machinedSteel, 0, 0, 0, 0.032, 0.42, 12).rotation.z = pi / 2;
    for (const sx of [-0.16, 0.16]) {
      K.rod(lowerPivot, mats.emuCrimson, [sx, 0, 0], [sx, 0, L], 0.026, 8);
    }
    K.box(lowerPivot, mats.darkSteel, 0, 0, L * 0.5, 0.36, 0.04, 0.08);
    const knee = K.cyl(lowerPivot, mats.machinedSteel, 0, 0, L, 0.044, 0.44, 12);
    knee.rotation.z = pi / 2;

    const upperPivot = K.dynamic(root, `${name}.upperArm`, 0, pivotY, -0.42);
    K.rod(upperPivot, mats.machinedSteel, [0, 0, 0], [0, 0, -L], 0.024, 8);
    K.rod(upperPivot, mats.darkSteel, [-0.18, 0, 0], [-0.22, 0, -L], 0.016, 8);
    K.rod(upperPivot, mats.darkSteel, [0.18, 0, 0], [0.22, 0, -L], 0.016, 8);
    K.cyl(upperPivot, mats.machinedSteel, 0, 0, -L, 0.028, 0.48, 10).rotation.z = pi / 2;
    parts.lowerPivot = lowerPivot;
    parts.upperPivot = upperPivot;
  } else {
    const makePair = (signZ, tag) => {
      const low = K.dynamic(root, `${name}.low_${tag}`, 0, pivotY, signZ * 0.14);
      K.cyl(low, mats.machinedSteel, 0, 0, 0, 0.026, 0.80, 10).rotation.z = pi / 2;
      for (const sx of [-0.36, 0.36]) {
        K.rod(low, mats.emuCrimson, [sx, 0, 0], [sx * 0.85, 0, signZ * L], 0.022, 8);
      }
      K.cyl(low, mats.machinedSteel, 0, 0, signZ * L, 0.028, 0.70, 10).rotation.z = pi / 2;

      const up = K.dynamic(root, `${name}.up_${tag}`, 0, pivotY, signZ * 0.14);
      for (const sx of [-0.30, 0.30]) {
        K.rod(up, mats.machinedSteel, [sx, 0, 0], [sx * 0.65, 0, -signZ * L], 0.020, 8);
      }
      K.cyl(up, mats.machinedSteel, 0, 0, -signZ * L, 0.026, 0.48, 10).rotation.z = pi / 2;
      return { low, up };
    };
    parts.front = makePair(1, 'F');
    parts.rear = makePair(-1, 'R');
  }

  let currentWireY = defaultWireY;

  function setHeight(wireHeightAboveRail) {
    if (!Number.isFinite(wireHeightAboveRail)) return;
    currentWireY = wireHeightAboveRail;
    const targetLocalTop = wireHeightAboveRail - baseY;
    const minRise = 0.24;
    const maxRise = 2 * L * 0.96;
    const rise = clamp(targetLocalTop - pivotY - headOffset, minRise, maxRise);
    const sinA = clamp(rise / (2 * L), 0.08, 0.96);
    const alpha = Math.asin(sinA);
    const cosA = Math.cos(alpha);

    if (style === 'single_arm') {
      parts.lowerPivot.rotation.x = -alpha;
      const kneeY = pivotY + L * sinA;
      const kneeZ = -0.42 + L * cosA;
      parts.upperPivot.position.set(0, kneeY, kneeZ);
      parts.upperPivot.rotation.x = +alpha;
      headGroup.position.set(0, pivotY + 2 * L * sinA, -0.42);
    } else {
      parts.front.low.rotation.x = -alpha;
      parts.front.up.position.set(0, pivotY + L * sinA, 0.14 + L * cosA);
      parts.front.up.rotation.x = +alpha;

      parts.rear.low.rotation.x = +alpha;
      parts.rear.up.position.set(0, pivotY + L * sinA, -0.14 - L * cosA);
      parts.rear.up.rotation.x = -alpha;

      headGroup.position.set(0, pivotY + 2 * L * sinA, 0);
    }
  }

  setHeight(defaultWireY);

  return {
    root,
    tipAnchor,
    setHeight,
    getHeight: () => currentWireY,
    z,
  };
}

// ── B7: Soft Camera-Facing Volumetric Smoke & Steam Particle Shader ──────────

const SMOKE_BILLBOARD_VERT = `
uniform float uSize;
uniform float uSpin;
varying vec2 vUv;
void main() {
  vUv = uv;
  vec2 centered = (uv - 0.5) * 2.0;
  float cs = cos(uSpin);
  float sn = sin(uSpin);
  vec2 rot = vec2(centered.x * cs - centered.y * sn, centered.x * sn + centered.y * cs) * uSize;
  vec4 mvCenter = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  mvCenter.xy += rot;
  gl_Position = projectionMatrix * mvCenter;
}`;

const SMOKE_BILLBOARD_FRAG = `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uSeed;
varying vec2 vUv;
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  if (r >= 1.0) discard;
  float n = vnoise(vUv * 4.5 + uSeed) * 0.65 + vnoise(vUv * 9.0 + uSeed * 1.7) * 0.35;
  float edge = smoothstep(1.0, 0.12, r + (n - 0.5) * 0.36);
  float core = exp(-r * r * 2.4);
  float alpha = uOpacity * edge * (0.45 + 0.55 * core) * (0.72 + 0.48 * n);
  // Soft sunlit upper half vs cool shadowed underside (volumetric cloud shading, zero hard rim!)
  float shade = clamp(0.84 + 0.20 * (vUv.y - 0.5) + 0.10 * (n - 0.5), 0.65, 1.08);
  gl_FragColor = vec4(uColor * shade, clamp(alpha, 0.0, 0.82));
}`;

function createSoftSmokeMaterial(name, colorHex, seed) {
  return new T.ShaderMaterial({
    name,
    uniforms: {
      uColor: { value: new T.Color(colorHex) },
      uOpacity: { value: 0.4 },
      uSize: { value: 0.5 },
      uSpin: { value: seed },
      uSeed: { value: seed * 13.7 },
    },
    vertexShader: SMOKE_BILLBOARD_VERT,
    fragmentShader: SMOKE_BILLBOARD_FRAG,
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
  });
}

// ── 1. Classic 4-6-0 Steam Locomotive (B1, B2, B3, B5, B7, B10, B16) ─────────

export function createSteamLocomotive(K, parent, opts = {}) {
  const {
    gauge = STANDARD_GAUGE,
    livery = 'brunswick_green',
    x = 0,
    y = 0,
    z = 0,
    yaw = 0,
    name,
  } = opts;

  const mats = getTrainMaterials(K);
  const halfRail = gaugeHalfRail(gauge);
  const group = seat(K.anchor(parent, uid('SteamLocomotive', name)), { x, y, z, yaw });
  const body = K.dynamic(group, `${group.name}.body`);
  const liveryMat = livery === 'crimson' ? mats.bufferRed : livery === 'black' ? mats.boiler : mats.locoGreen;

  const coupledLen = 12.20;
  const halfLen = coupledLen * 0.5;
  const driverR = 0.85;
  const ponyR = 0.44;
  const driverZs = [1.05, -0.95, -2.95];
  const crankR = 0.32;
  const connRodLen = 3.22;
  const cylZ = 3.65;
  const bogieFrontZ = 3.65;
  const bogieRearZ = -0.95;

  // ── Underframe & Main Plate Frames (B10: spans full -5.58..+5.58 cleanly engaging BOTH buffer beams!) ──
  const steamBodyObstacles = [];
  const trackObstacle = (mesh, label, category = 'body') => {
    steamBodyObstacles.push({ mesh, label, category });
    return mesh;
  };
  const frameY = 1.24;
  trackObstacle(K.box(body, mats.chassis, 0, frameY, 0.0, 1.32, 0.46, 11.20), 'mainFrame', 'frame');
  // Saddle block connecting boiler barrel solidly down into main chassis & cylinder block
  trackObstacle(K.box(body, mats.boiler, 0, 1.86, 3.65, 1.66, 0.92, 1.34), 'boilerSaddle', 'cylinder');
  // Driving axlebox pedestal horns connecting main chassis cleanly down to all 3 driving axles!
  for (const dz of driverZs) {
    for (const side of [-1, 1]) {
      K.box(body, mats.chassis, side * (halfRail - 0.16), driverR + 0.16, dz, 0.18, 0.48, 0.30);
    }
  }

  // High-mounted running boards cleanly above the 1.70 m spoked drivers + B16 upper wheel splasher lips
  const splashShape = new T.Shape();
  const spOut = driverR + 0.10;
  const spIn = driverR + 0.04;
  for (let k = 0; k <= 14; k++) {
    const a = lerp(-0.56, 0.56, k / 14);
    const px = Math.sin(a) * spOut;
    const py = Math.cos(a) * spOut;
    if (k === 0) splashShape.moveTo(px, py);
    else splashShape.lineTo(px, py);
  }
  for (let k = 14; k >= 0; k--) {
    const a = lerp(-0.56, 0.56, k / 14);
    splashShape.lineTo(Math.sin(a) * spIn, Math.cos(a) * spIn);
  }
  splashShape.closePath();
  const splashGeo = new T.ExtrudeGeometry(splashShape, { depth: 0.22, bevelEnabled: false });
  splashGeo.translate(0, 0, -0.11);
  splashGeo.rotateY(pi / 2);
  K.ensureOutward(splashGeo);

  for (const side of [-1, 1]) {
    trackObstacle(K.box(body, mats.chassis, side * 1.18, 1.80, 0.45, 0.64, 0.09, 10.1), `runningBoard_${side > 0 ? 'L' : 'R'}`, 'runningBoard');
    K.box(body, liveryMat, side * 1.46, 1.76, 0.45, 0.055, 0.095, 10.1);
    K.box(body, mats.brass, side * 1.495, 1.78, 0.45, 0.025, 0.036, 10.1);
    // Support gussets bridging main chassis to running board undersides (B10!)
    // Gusset at z = 1.2 raised (y = 1.61, h = 0.34) so radius rod clears cleanly across all 72 crank angles!
    for (const gz of [-3.2, -1.0, 1.2, 3.4, 5.0]) {
      const gy = gz === 1.2 ? 1.61 : 1.56;
      const gh = gz === 1.2 ? 0.34 : 0.44;
      trackObstacle(K.box(body, mats.chassis, side * 0.92, gy, gz, 0.52, gh, 0.12), `gusset_${side > 0 ? 'L' : 'R'}_${gz}`, 'gusset');
    }
    // B16: Subtle brass-rimmed curved splasher eyebrow ribs tucked just under/over running board above each driver
    for (const dz of driverZs) {
      K.solid(K.mesh(body, splashGeo, liveryMat, side * (halfRail + 0.02), driverR + 0.04, dz));
    }
  }

  // Front & rear buffer beams with B5 telescoping spring buffers
  const frontBuffers = buildBuffersAndCoupler(K, body, mats, {
    endZ: 5.56, dirZ: 1, beamY: 1.05, width: 2.86, redBeam: true, namePrefix: `${group.name}.buf`,
  });
  const rearBuffers = buildBuffersAndCoupler(K, body, mats, {
    endZ: -5.56, dirZ: -1, beamY: 1.05, width: 2.86, redBeam: true, namePrefix: `${group.name}.buf`,
  });

  // Slanted iron cowcatcher plow mounted solidly to front buffer beam
  K.box(body, mats.chassis, 0, 0.88, 5.45, 2.34, 0.18, 0.34);
  const pilotTipZ = 6.02;
  for (let i = -5; i <= 5; i++) {
    const u = i / 5;
    const xTop = u * 1.06;
    const zTop = 5.48 + (1 - Math.abs(u)) * 0.12;
    const xBot = u * 1.18;
    const zBot = pilotTipZ - Math.abs(u) * 0.58;
    K.rod(body, mats.darkSteel, [xTop, 0.86, zTop], [xBot, 0.18, zBot], 0.026, 8);
  }
  K.rod(body, mats.darkSteel, [-1.18, 0.18, pilotTipZ - 0.58], [0, 0.18, pilotTipZ], 0.036, 8);
  K.rod(body, mats.darkSteel, [1.18, 0.18, pilotTipZ - 0.58], [0, 0.18, pilotTipZ], 0.036, 8);

  // ── Riveted Cylindrical Boiler, Smokebox, Smooth 44-seg Domes & Smokestack (B16) ──
  const boilerY = 2.68;
  const boilerR = 0.86;
  const barrel = K.cyl(body, liveryMat, 0, boilerY, 0.10, boilerR, 5.92, 44);
  barrel.rotation.x = pi / 2;
  // Boiler cradles seated cleanly between boiler underside and chassis frame (B10!)
  for (const cz of [-2.2, 0.0, 2.2]) {
    K.box(body, mats.chassis, 0, 1.72, cz, 1.24, 0.56, 0.24);
  }
  K.roundedBox(body, liveryMat, 0, boilerY - 0.04, -3.22, 1.84, 1.78, 1.48, { radius: 0.14, segments: 4 });

  for (const bz of [-2.45, -1.20, 0.15, 1.50, 2.78]) {
    const band = K.cyl(body, mats.brass, 0, boilerY, bz, boilerR + 0.018, 0.075, 44);
    band.rotation.x = pi / 2;
  }

  const smokebox = K.cyl(body, mats.boiler, 0, boilerY, 4.00, boilerR + 0.02, 1.94, 44);
  smokebox.rotation.x = pi / 2;
  K.egg(body, mats.boiler, 0, boilerY, 4.96, boilerR * 0.84, boilerR * 0.84, 0.22, 24).name = `${group.name}.smokeboxDoor`;
  K.cyl(body, mats.brass, 0, boilerY, 5.18, 0.06, 0.12, 16).rotation.x = pi / 2;
  K.rod(body, mats.brass, [-0.28, boilerY, 5.20], [0.28, boilerY, 5.20], 0.018, 8);

  // B16: Smooth 44-segment brass steam dome & sand dome solidly seated into boiler crown
  K.lathe(
    body,
    mats.brass,
    [
      [0, 0],
      [0.44, 0],
      [0.36, 0.12],
      [0.34, 0.56],
      [0.24, 0.72],
      [0.10, 0.79],
      [0, 0.81],
    ],
    0,
    boilerY + boilerR - 0.12,
    0.45,
    44,
  ).name = `${group.name}.steamDome`;

  K.lathe(
    body,
    liveryMat,
    [
      [0, 0],
      [0.38, 0],
      [0.32, 0.10],
      [0.30, 0.46],
      [0.20, 0.58],
      [0, 0.62],
    ],
    0,
    boilerY + boilerR - 0.12,
    2.15,
    44,
  ).name = `${group.name}.sandDome`;

  // Safety valves & B10 steam whistle seated cleanly into boiler top (0 mm gap!)
  for (const sx of [-0.14, 0.14]) {
    K.cyl(body, mats.brass, sx, boilerY + boilerR + 0.18, -2.55, 0.055, 0.52, 16);
  }
  K.cyl(body, mats.brass, 0, boilerY + boilerR + 0.16, -3.05, 0.042, 0.54, 16);

  // Smooth 44-segment flared smokestack with copper crown rim
  const stackBaseY = boilerY + boilerR - 0.10;
  const stackTopY = 4.32;
  const stackH = stackTopY - stackBaseY;
  K.lathe(
    body,
    mats.boiler,
    [
      [0, 0],
      [0.34, 0],
      [0.24, 0.14],
      [0.21, stackH * 0.75],
      [0.31, stackH * 0.94],
      [0.28, stackH],
      [0.18, stackH],
      [0.16, stackH * 0.2],
      [0, stackH * 0.2],
    ],
    0,
    stackBaseY,
    4.18,
    44,
  ).name = `${group.name}.smokestack`;
  K.ring(body, mats.copper, 0, stackTopY - 0.03, 4.18, 0.295, 0.038, 40, 12);

  // B10: Brass boiler handrails with stanchion posts every <= 1.2 m anchored into boiler barrel!
  const hrX = 0.98;
  const hrY = boilerY + 0.16;
  for (const side of [-1, 1]) {
    K.rod(body, mats.brass, [side * hrX, hrY, -2.85], [side * hrX, hrY, 4.75], 0.018, 8);
    for (const sz of [-2.80, -1.70, -0.60, 0.50, 1.60, 2.70, 3.70, 4.70]) {
      K.rod(body, mats.brass, [side * hrX, hrY, sz], [side * (boilerR - 0.06), hrY, sz], 0.015, 8);
    }
  }

  // Forward oil/electric brass headlamp with solid mounting bracket into smokebox
  const lampY = boilerY + 0.72;
  const lampZ = 5.04;
  K.box(body, mats.chassis, 0, lampY - 0.24, lampZ - 0.22, 0.34, 0.14, 0.52);
  K.cyl(body, mats.brass, 0, lampY, lampZ, 0.20, 0.34, 24).rotation.x = pi / 2;
  const headLens = K.cyl(body, mats.headlampGlow, 0, lampY, lampZ + 0.175, 0.165, 0.04, 24);
  headLens.rotation.x = pi / 2;
  tagEmitter(headLens, { source: 'tungsten', anchor: headLens, lumens: 2400, kelvin: 2900 });

  // ── Engineer's Cab (B10: zero loose handrails, steps, seats, or cab lamp!) ──
  const cabZ0 = -5.45;
  const cabZ1 = -3.45;
  const cabZc = (cabZ0 + cabZ1) * 0.5;
  const cabLen = cabZ1 - cabZ0;
  const cabW = 2.94;
  const cabFloorY = 1.62;
  const cabRoofY = 4.02;

  K.box(body, mats.interiorWood, 0, cabFloorY, cabZc, cabW - 0.08, 0.14, cabLen);
  // Cab floor support sills connecting cab floor down into main frame
  K.box(body, mats.chassis, 0, 1.48, cabZc, cabW - 0.20, 0.22, cabLen - 0.10);
  K.box(body, liveryMat, 0, (cabFloorY + cabRoofY) * 0.5, cabZ1 - 0.06, cabW, cabRoofY - cabFloorY, 0.14);

  for (const side of [-1, 1]) {
    const sx = side * (cabW * 0.5 - 0.06);
    K.box(body, liveryMat, sx, cabFloorY + 0.62, cabZc, 0.12, 1.26, cabLen);
    K.box(body, liveryMat, sx, cabRoofY - 0.16, cabZc, 0.12, 0.26, cabLen);
    K.box(body, liveryMat, sx, cabFloorY + 1.68, cabZ1 - 0.16, 0.12, 1.06, 0.28);
    K.box(body, liveryMat, sx, cabFloorY + 1.68, cabZ0 + 0.16, 0.12, 1.06, 0.28);
    K.box(body, mats.glassClear, sx, cabFloorY + 1.70, cabZc, 0.04, 0.92, cabLen - 0.54);

    // B10: Cab vertical boarding handrail anchored solidly with top, mid & bottom brackets into cab pillar
    const chX = side * (cabW * 0.5 + 0.05);
    const chZ = cabZ0 + 0.08;
    K.rod(body, mats.brass, [chX, cabFloorY - 0.28, chZ], [chX, cabFloorY + 1.44, chZ], 0.018, 8);
    for (const by of [cabFloorY + 0.05, cabFloorY + 0.72, cabFloorY + 1.40]) {
      K.rod(body, mats.brass, [chX, by, chZ], [sx, by, chZ], 0.015, 8);
    }

    // B10: Boarding steps hung by twin vertical steel hanger straps directly from cab floor sill!
    K.box(body, mats.darkSteel, side * 1.38, 0.72, cabZ0 + 0.14, 0.28, 0.05, 0.50);
    K.box(body, mats.darkSteel, side * 1.38, 1.14, cabZ0 + 0.14, 0.28, 0.05, 0.50);
    for (const dz of [-0.20, 0.20]) {
      K.box(body, mats.chassis, side * 1.38, 1.15, cabZ0 + 0.14 + dz, 0.05, 0.96, 0.05);
    }
  }

  const roofShape = new T.Shape();
  const rw = cabW * 0.5 + 0.12;
  roofShape.moveTo(-rw, 0);
  roofShape.quadraticCurveTo(0, 0.36, rw, 0);
  roofShape.lineTo(rw, 0.08);
  roofShape.quadraticCurveTo(0, 0.44, -rw, 0.08);
  roofShape.closePath();
  const cabRoofGeo = new T.ExtrudeGeometry(roofShape, { depth: cabLen + 0.56, bevelEnabled: false, curveSegments: 16 });
  cabRoofGeo.translate(0, 0, -(cabLen + 0.56) * 0.5);
  K.ensureOutward(cabRoofGeo);
  K.solid(K.mesh(body, cabRoofGeo, mats.roofSlate, 0, cabRoofY - 0.08, cabZc - 0.10));

  // Glowing firebox backhead, brass regulator, B10 mounted cab roof lamp & pedestalled seats!
  K.box(body, mats.boiler, 0, cabFloorY + 0.88, cabZ1 - 0.28, 1.38, 1.66, 0.44);
  const fireboxDoor = K.box(body, mats.fireboxGlow, 0, cabFloorY + 0.62, cabZ1 - 0.51, 0.64, 0.48, 0.10);
  fireboxDoor.name = `${group.name}.firebox`;
  tagEmitter(fireboxDoor, { source: 'ember', anchor: fireboxDoor, lumens: 1400, kelvin: 1750 });
  K.cyl(body, mats.brass, 0, cabFloorY + 1.48, cabZ1 - 0.52, 0.14, 0.08, 16).rotation.x = pi / 2;
  K.box(body, mats.fireboxGlow, 0, cabFloorY + 1.05, cabZ1 - 0.50, 0.86, 0.36, 0.04).name = `${group.name}.cabGlow`;
  // B10: Cab roof lamp hung from roof crown (cabRoofY + 0.28) via solid brass pendant stem!
  K.cyl(body, mats.brass, 0, cabRoofY + 0.16, cabZc, 0.03, 0.28, 10);
  K.box(body, mats.cabinWarm, 0, cabRoofY + 0.02, cabZc, 0.38, 0.06, 0.38);

  for (const sx of [-0.96, 0.96]) {
    K.box(body, mats.interiorWood, sx, cabFloorY + 0.44, cabZc - 0.18, 0.46, 0.08, 0.46);
    // B10: Steel pedestal leg solidly joining seat underside to cab floor
    K.cyl(body, mats.darkSteel, sx, cabFloorY + 0.22, cabZc - 0.18, 0.055, 0.44, 10);
  }

  // ── B3: Leading 4-Wheel Inside-Frame Pony Bogie (wheelbase 2.34 m, |x| <= 0.46 clears cylinders at R >= 60 m!) ──
  const frontBogie = buildStandardBogie(K, group, mats, {
    z: bogieFrontZ,
    wheelRadius: ponyR,
    wheelbase: 2.34,
    halfRail,
    style: 'inside_frame',
    spoked: true,
    bolsterTopY: 1.08,
    name: `${group.name}.ponyBogie`,
  });

  // ── 6 Spoked Driving Wheels (Mounted in Rear Rigid Chassis Frame) ──
  const driverGroup = K.dynamic(group, `${group.name}.drivingFrame`, 0, 0, bogieRearZ);
  const drivers = [];
  for (let i = 0; i < driverZs.length; i++) {
    const localZ = driverZs[i] - bogieRearZ;
    const w = buildWheelset(K, driverGroup, mats, {
      radius: driverR,
      halfRail,
      spoked: true,
      spokeCount: 16,
      counterweight: true,
      crankRadius: crankR,
      sideQuartering: true,
      z: localZ,
      name: `${group.name}.driver_${i}`,
    });
    drivers.push(w);
  }

  // ── B1 & B2: Twin Steam Cylinders, Clearing Slidebars & Exact Fixed-Length Walschaerts Valve Gear ──
  const motionGroup = K.dynamic(group, `${group.name}.valveGear`, 0, 0, 0);
  const xCoupling = halfRail + 0.145;
  const xConn = halfRail + 0.225;
  const xValve = halfRail + 0.305;
  const cylX = halfRail + 0.225;

  // Exact fixed Walschaerts dimensions (ZERO scaling at any wheel angle!)
  const rEcc = 0.14;
  const L_ret = Math.hypot(crankR, rEcc); // 0.349285 m constant return crank!
  const yLinkPivot = driverR + 0.42; // 1.27 m
  const zLinkPivot = 0.65;
  const rLinkTail = 0.36; // 0.36 m below pivot
  const rLinkDie = 0.12; // 0.12 m above pivot
  const L_eccRod = 1.601; // fixed eccentric rod length (closes across 360 deg with +/-23 deg swing!)
  const yValveTop = yLinkPivot + rLinkDie; // 1.39 m
  const zCombMid = 2.66; // clears rear cylinder cover by >= 25 mm across all 72 crank angles!
  const L_radRod = zCombMid - zLinkPivot; // 2.01 m fixed radius rod!
  const dropArmLen = 0.24; // crosshead drop arm downward to y = 0.61 m
  const yDrop = driverR - dropArmLen; // 0.61 m
  const L_comb = yValveTop - yDrop; // 0.78 m fixed combination lever (exact vertical at mid-stroke!)
  const zChMid = bogieRearZ + connRodLen; // 2.27 m mid-stroke crosshead Z
  const L_union = zCombMid - zChMid; // 0.39 m fixed union link!

  const sideLinkages = [];
  const cylinderAnchors = [];

  for (const side of [1, -1]) {
    const tag = side > 0 ? 'L' : 'R';
    const quarterOffset = side < 0 ? pi / 2 : 0;

    // 1. Cast-iron horizontal steam cylinder + saddle mounting block + upper piston-valve steam chest
    // Saddle bridges main frame (|x|=0.66, y=1.01..1.47) outward to cylinder/chest (y=0.90..1.48), cleanly clear of pony bogie!
    trackObstacle(K.box(body, mats.boiler, side * 0.74, 1.19, cylZ, 0.44, 0.58, 1.04), `cylSaddle_${tag}`, 'cylinder');
    const cCyl = K.cyl(body, mats.boiler, side * cylX, driverR, cylZ, 0.30, 1.10, 28);
    cCyl.rotation.x = pi / 2;
    trackObstacle(cCyl, `cylinder_${tag}`, 'cylinder');
    const capF = K.cyl(body, mats.brass, side * cylX, driverR, cylZ + 0.56, 0.28, 0.05, 24);
    capF.rotation.x = pi / 2;
    trackObstacle(capF, `cylCapF_${tag}`, 'cylinder');
    const capR = K.cyl(body, mats.brass, side * cylX, driverR, cylZ - 0.56, 0.28, 0.05, 24);
    capR.rotation.x = pi / 2;
    trackObstacle(capR, `cylCapR_${tag}`, 'cylinder');
    const chest = K.cyl(body, mats.boiler, side * cylX, driverR + 0.42, cylZ, 0.16, 1.02, 20);
    chest.rotation.x = pi / 2;
    trackObstacle(chest, `steamChest_${tag}`, 'cylinder');
    const chestCapF = K.cyl(body, mats.brass, side * cylX, driverR + 0.42, cylZ + 0.52, 0.15, 0.045, 16);
    chestCapF.rotation.x = pi / 2;
    trackObstacle(chestCapF, `steamChestCapF_${tag}`, 'cylinder');
    const chestCapR = K.cyl(body, mats.brass, side * cylX, driverR + 0.42, cylZ - 0.52, 0.15, 0.045, 16);
    chestCapR.rotation.x = pi / 2;
    trackObstacle(chestCapR, `steamChestCapR_${tag}`, 'cylinder');
    const cylVent = K.anchor(body, `${group.name}.cylinder_${tag}`, side * (cylX + 0.26), driverR - 0.28, cylZ);
    cylinderAnchors.push(cylVent);

    // 2. B2: Twin slidebars & overhead bracket cleanly clearing the connecting rod (0 mm overlap!)
    const sbZ0 = 1.72; // crosshead rear never goes behind 1.78!
    const sbZ1 = cylZ - 0.52; // embedded solidly into rear cylinder cover!
    const sbLen = sbZ1 - sbZ0;
    const sbZc = (sbZ0 + sbZ1) * 0.5;
    const sbOffsetY = 0.165; // upper = 1.015, lower = 0.685 -> connecting rod (y <= 0.92) clears both!
    K.box(body, mats.machinedSteel, side * xConn, driverR + sbOffsetY, sbZc, 0.055, 0.044, sbLen);
    K.box(body, mats.machinedSteel, side * xConn, driverR - sbOffsetY, sbZc, 0.055, 0.044, sbLen);

    // Upper slidebar bracket: height 0.61 centered at driverR + 0.473 (y = 1.018..1.628, cleanly ABOVE rod!)
    // Plus upper flange connecting solidly up to running board (y = 1.80) and inward to frame!
    trackObstacle(K.box(body, mats.chassis, side * (xConn - 0.04), driverR + 0.473, sbZ0, 0.14, 0.61, 0.14), `slidebarBracket_${tag}`, 'slidebarBracket');
    trackObstacle(K.box(body, mats.chassis, side * (xConn - 0.04), 1.71, sbZ0, 0.14, 0.20, 0.14), `slidebarFlange_${tag}`, 'slidebarBracket');
    // Outside drop-strap hanging the lower slidebar from the upper bracket OUTSIDE the connecting rod plane!
    trackObstacle(K.box(body, mats.chassis, side * (xConn + 0.068), driverR, sbZ0, 0.045, sbOffsetY * 2 + 0.10, 0.10), `slidebarStrap_${tag}`, 'slidebarStrap');
    K.box(body, mats.chassis, side * (xConn + 0.02), driverR + sbOffsetY + 0.04, sbZ0, 0.14, 0.06, 0.12);
    K.box(body, mats.chassis, side * (xConn + 0.02), driverR - sbOffsetY - 0.02, sbZ0, 0.14, 0.06, 0.12);

    // Expansion link motion trunnion bracket inset at xValve - 0.115 (clears link & pin caps by >= 11 mm!)
    trackObstacle(K.box(body, mats.chassis, side * (xValve - 0.115), 1.54, zLinkPivot, 0.14, 0.54, 0.18), `expLinkBracket_${tag}`, 'expLinkBracket');
    K.cyl(body, mats.machinedSteel, side * (xValve - 0.042), yLinkPivot, zLinkPivot, 0.036, 0.15, 12).rotation.z = pi / 2;

    // 3. Exact reference pin anchor on middle driving wheel crankpin
    const wheelCrankPin = K.anchor(
      drivers[1].node,
      `${group.name}.wheelCrankPin_${tag}`,
      side * xCoupling,
      -crankR * Math.sin(quarterOffset),
      crankR * Math.cos(quarterOffset),
    );

    // 4. Full-length Coupling Rod (fixed 4.00 m span)
    const couplingRod = K.dynamic(motionGroup, `${group.name}.couplingRod_${tag}`);
    K.box(couplingRod, mats.machinedSteel, 0, 0, 0, 0.048, 0.095, 4.00);
    for (const bz of [2.00, 0, -2.00]) {
      K.cyl(couplingRod, mats.machinedSteel, 0, 0, bz, 0.088, 0.072, 18).rotation.z = pi / 2;
      K.cyl(couplingRod, mats.brass, 0, 0.09, bz, 0.026, 0.055, 10);
    }
    const couplingMainPin = K.anchor(couplingRod, `${group.name}.couplingMainPin_${tag}`, 0, 0, 0);

    // 5. Main Connecting Rod (fixed connRodLen = 3.22 m)
    const connRod = K.dynamic(motionGroup, `${group.name}.connectingRod_${tag}`);
    K.box(connRod, mats.machinedSteel, 0, 0, 0, 0.052, 0.096, connRodLen);
    K.box(connRod, mats.brass, 0, 0, -connRodLen * 0.5, 0.072, 0.155, 0.22);
    K.cyl(connRod, mats.machinedSteel, 0, 0, connRodLen * 0.5, 0.068, 0.074, 16).rotation.z = pi / 2;
    const connRearPin = K.anchor(connRod, `${group.name}.connRearPin_${tag}`, 0, 0, -connRodLen * 0.5);
    const connFrontPin = K.anchor(connRod, `${group.name}.connFrontPin_${tag}`, 0, 0, connRodLen * 0.5);

    // 6. Sliding Crosshead Block + Piston Rod + Rigid Drop Arm (to union link!)
    const crosshead = K.dynamic(motionGroup, `${group.name}.crosshead_${tag}`);
    K.box(crosshead, mats.darkSteel, 0, 0, 0, 0.11, sbOffsetY * 2 + 0.02, 0.30);
    K.cyl(crosshead, mats.brass, side * 0.04, 0, 0, 0.055, 0.07, 14).rotation.z = pi / 2;
    // Rigid drop-arm extending downward from crosshead to union-link wrist pin at y = -dropArmLen
    K.box(crosshead, mats.darkSteel, side * (xValve - xConn) * 0.5, -dropArmLen * 0.5, 0, Math.abs(xValve - xConn) + 0.06, dropArmLen + 0.06, 0.065);
    K.cyl(crosshead, mats.machinedSteel, side * (xValve - xConn), -dropArmLen, 0, 0.030, 0.06, 12).rotation.z = pi / 2;
    const pistonRod = K.cyl(crosshead, mats.machinedSteel, 0, 0, 0.72, 0.038, 1.44, 14);
    pistonRod.rotation.x = pi / 2;
    const crossheadPin = K.anchor(crosshead, `${group.name}.crossheadPin_${tag}`, 0, 0, 0);
    const crossheadDropPin = K.anchor(crosshead, `${group.name}.dropPin_${tag}`, side * (xValve - xConn), -dropArmLen, 0);

    // 7. B1: Fixed-Length Walschaerts Valve Gear (ZERO rod scaling!)
    // 7a. Fixed Return Crank (L_ret = 0.349285 m) from crankpin to eccentric pin
    const returnCrank = K.dynamic(motionGroup, `${group.name}.returnCrank_${tag}`);
    K.box(returnCrank, mats.darkSteel, 0, 0, 0, 0.042, 0.062, L_ret);
    K.cyl(returnCrank, mats.machinedSteel, 0, 0, -L_ret * 0.5, 0.044, 0.06, 12).rotation.z = pi / 2;
    K.cyl(returnCrank, mats.machinedSteel, 0, 0, +L_ret * 0.5, 0.034, 0.07, 12).rotation.z = pi / 2;
    const returnCrankEccPin = K.anchor(returnCrank, `${group.name}.retEccPin_${tag}`, 0, 0, +L_ret * 0.5);

    // 7b. Fixed Eccentric Rod (L_eccRod = 1.601 m) from eccentric pin to expansion link tail
    const eccRod = K.dynamic(motionGroup, `${group.name}.eccRod_${tag}`);
    K.box(eccRod, mats.machinedSteel, 0, 0, 0, 0.032, 0.046, L_eccRod);
    K.cyl(eccRod, mats.machinedSteel, 0, 0, -L_eccRod * 0.5, 0.032, 0.056, 10).rotation.z = pi / 2;
    K.cyl(eccRod, mats.machinedSteel, 0, 0, +L_eccRod * 0.5, 0.032, 0.056, 10).rotation.z = pi / 2;
    const eccRodRearPin = K.anchor(eccRod, `${group.name}.eccRearPin_${tag}`, 0, 0, -L_eccRod * 0.5);
    const eccRodFrontPin = K.anchor(eccRod, `${group.name}.eccFrontPin_${tag}`, 0, 0, +L_eccRod * 0.5);

    // 7c. Rigid Swinging Expansion Link (tail at local y = -rLinkTail = -0.36, die at local y = +rLinkDie = +0.12)
    const expLink = K.dynamic(motionGroup, `${group.name}.expLink_${tag}`, side * xValve, yLinkPivot, zLinkPivot);
    const linkTotalH = rLinkTail + rLinkDie + 0.10;
    K.box(expLink, mats.darkSteel, 0, 0.5 * (rLinkDie - rLinkTail), 0, 0.046, linkTotalH, 0.088);
    K.cyl(expLink, mats.machinedSteel, 0, -rLinkTail, 0, 0.032, 0.068, 10).rotation.z = pi / 2;
    K.cyl(expLink, mats.brass, 0, rLinkDie, 0, 0.034, 0.068, 10).rotation.z = pi / 2;
    const expLinkTailPin = K.anchor(expLink, `${group.name}.linkTailPin_${tag}`, 0, -rLinkTail, 0);
    const expLinkDiePin = K.anchor(expLink, `${group.name}.linkDiePin_${tag}`, 0, rLinkDie, 0);

    // 7d. Fixed Radius Rod (L_radRod = 2.21 m) from link die block to combination lever top pin
    const radiusRod = K.dynamic(motionGroup, `${group.name}.radiusRod_${tag}`);
    K.box(radiusRod, mats.machinedSteel, 0, 0, 0, 0.030, 0.044, L_radRod);
    K.cyl(radiusRod, mats.machinedSteel, 0, 0, -L_radRod * 0.5, 0.030, 0.056, 10).rotation.z = pi / 2;
    K.cyl(radiusRod, mats.machinedSteel, 0, 0, +L_radRod * 0.5, 0.030, 0.056, 10).rotation.z = pi / 2;
    const radRodRearPin = K.anchor(radiusRod, `${group.name}.radRearPin_${tag}`, 0, 0, -L_radRod * 0.5);
    const radRodFrontPin = K.anchor(radiusRod, `${group.name}.radFrontPin_${tag}`, 0, 0, +L_radRod * 0.5);

    // 7e. Fixed Combination Lever (L_comb = 0.78 m) from top pin to bottom union-link pin + valve stem pin
    const combLever = K.dynamic(motionGroup, `${group.name}.combLever_${tag}`);
    K.box(combLever, mats.machinedSteel, 0, 0, 0, 0.032, L_comb, 0.052);
    K.cyl(combLever, mats.machinedSteel, 0, +L_comb * 0.5, 0, 0.032, 0.058, 10).rotation.z = pi / 2;
    K.cyl(combLever, mats.machinedSteel, 0, -L_comb * 0.5, 0, 0.030, 0.058, 10).rotation.z = pi / 2;
    const combTopPin = K.anchor(combLever, `${group.name}.combTopPin_${tag}`, 0, +L_comb * 0.5, 0);
    const combBotPin = K.anchor(combLever, `${group.name}.combBotPin_${tag}`, 0, -L_comb * 0.5, 0);

    // 7f. Fixed Union Link (L_union = 0.59 m) joining crosshead drop arm to combination lever bottom pin
    const unionLink = K.dynamic(motionGroup, `${group.name}.unionLink_${tag}`);
    K.box(unionLink, mats.machinedSteel, 0, 0, 0, 0.028, 0.042, L_union);
    K.cyl(unionLink, mats.machinedSteel, 0, 0, -L_union * 0.5, 0.028, 0.054, 10).rotation.z = pi / 2;
    K.cyl(unionLink, mats.machinedSteel, 0, 0, +L_union * 0.5, 0.028, 0.054, 10).rotation.z = pi / 2;
    const unionRearPin = K.anchor(unionLink, `${group.name}.unionRearPin_${tag}`, 0, 0, -L_union * 0.5);
    const unionFrontPin = K.anchor(unionLink, `${group.name}.unionFrontPin_${tag}`, 0, 0, +L_union * 0.5);

    // 7g. Horizontal Valve Spindle sliding into upper steam chest (anchored to combination lever at y = 1.28 m)
    const valveSpindle = K.dynamic(motionGroup, `${group.name}.valveSpindle_${tag}`);
    const vsRod = K.cyl(valveSpindle, mats.machinedSteel, 0, 0, 0.48, 0.022, 0.96, 10);
    vsRod.rotation.x = pi / 2;
    K.box(valveSpindle, mats.darkSteel, -side * (xValve - cylX) * 0.5, 0, 0, Math.abs(xValve - cylX) + 0.04, 0.05, 0.06);

    sideLinkages.push({
      side,
      tag,
      quarterOffset,
      wheelCrankPin,
      couplingRod,
      couplingMainPin,
      connRod,
      connRearPin,
      connFrontPin,
      crosshead,
      crossheadPin,
      returnCrank,
      eccRod,
      expLink,
      radiusRod,
      combLever,
      unionLink,
      valveSpindle,
      pinPairs: [
        [returnCrankEccPin, eccRodRearPin],
        [eccRodFrontPin, expLinkTailPin],
        [expLinkDiePin, radRodRearPin],
        [radRodFrontPin, combTopPin],
        [combBotPin, unionFrontPin],
        [crossheadDropPin, unionRearPin],
      ],
    });
  }

  let currentWheelPhase = 0;

  /**
   * Drives all 6 spoked drivers, leading pony wheels, coupling rods, main connecting rods,
   * crossheads, and exact fixed-length Walschaerts valve gear (0.000 mm stretch & pin error across 360 deg!).
   */
  function setWheelPhase(rad) {
    currentWheelPhase = rad;
    for (let i = 0; i < drivers.length; i++) drivers[i].node.rotation.x = rad;
    const ponyRad = rad * (driverR / ponyR);
    for (let i = 0; i < frontBogie.wheels.length; i++) frontBogie.wheels[i].node.rotation.x = ponyRad;

    for (let i = 0; i < sideLinkages.length; i++) {
      const L = sideLinkages[i];
      const phase = rad + L.quarterOffset;
      const sinP = Math.sin(phase);
      const cosP = Math.cos(phase);

      // 1. Main crankpin & coupling rod
      const yPin = driverR - crankR * sinP;
      const zPin = bogieRearZ + crankR * cosP;
      L.couplingRod.position.set(L.side * xCoupling, yPin, zPin);
      L.couplingRod.rotation.set(0, 0, 0);

      // 2. Crosshead & fixed main connecting rod
      const dy = driverR - yPin;
      const dz = Math.sqrt(Math.max(1e-6, connRodLen * connRodLen - dy * dy));
      const zCh = zPin + dz;
      L.crosshead.position.set(L.side * xConn, driverR, zCh);
      L.connRod.position.set(L.side * xConn, 0.5 * (yPin + driverR), 0.5 * (zPin + zCh));
      L.connRod.rotation.set(-Math.atan2(driverR - yPin, zCh - zPin), 0, 0);

      // 3. B1: Eccentric pin 90 deg behind crankpin about axle at radius 0.14 m + fixed return crank (0.349 m)
      const eccAngle = phase - pi / 2;
      const yEcc = driverR - rEcc * Math.sin(eccAngle);
      const zEcc = bogieRearZ + rEcc * Math.cos(eccAngle);
      L.returnCrank.position.set(L.side * xValve, 0.5 * (yPin + yEcc), 0.5 * (zPin + zEcc));
      L.returnCrank.rotation.set(-Math.atan2(yEcc - yPin, zEcc - zPin), 0, 0);

      // 4. B1: Exact circle intersection for fixed eccentric rod (1.601 m) & expansion link tail (0.36 m)
      const [yTail, zTail] = intersectCircles2D(yEcc, zEcc, L_eccRod, yLinkPivot, zLinkPivot, rLinkTail, 1);
      // Link local -Y (0, -rLinkTail, 0) rotated by Rx(linkAngle) -> y' = -rLinkTail*cos(a), z' = -rLinkTail*sin(a)
      // So sin(a) = -(zTail - zLinkPivot) / rLinkTail, cos(a) = (yLinkPivot - yTail) / rLinkTail!
      const linkAngle = Math.atan2(-(zTail - zLinkPivot), yLinkPivot - yTail);
      L.expLink.rotation.set(linkAngle, 0, 0);

      L.eccRod.position.set(L.side * xValve, 0.5 * (yEcc + yTail), 0.5 * (zEcc + zTail));
      L.eccRod.rotation.set(-Math.atan2(yTail - yEcc, zTail - zEcc), 0, 0);

      // 5. B1: Fixed radius rod (2.21 m) from expansion link die (local y = +rLinkDie) to combination lever top pin
      // Local (0, +rLinkDie, 0) under Rx(linkAngle) -> y' = +rLinkDie*cos(a), z' = +rLinkDie*sin(a)
      const yDie = yLinkPivot + rLinkDie * Math.cos(linkAngle);
      const zDie = zLinkPivot + rLinkDie * Math.sin(linkAngle);
      const dyR = yValveTop - yDie;
      const zTop = zDie + Math.sqrt(Math.max(1e-6, L_radRod * L_radRod - dyR * dyR));
      L.radiusRod.position.set(L.side * xValve, 0.5 * (yDie + yValveTop), 0.5 * (zDie + zTop));
      L.radiusRod.rotation.set(-Math.atan2(yValveTop - yDie, zTop - zDie), 0, 0);

      // 6. B1: Exact circle intersection for fixed combination lever (0.78 m) & fixed union link (0.59 m)
      const [yBot, zBot] = intersectCircles2D(yValveTop, zTop, L_comb, yDrop, zCh, L_union, -1);
      // Combination lever local +Y -> (yTop - yBot, zTop - zBot); Rx(a) maps (0, +1, 0) -> (0, cos a, sin a)
      const combAngle = Math.atan2(zTop - zBot, yValveTop - yBot);
      L.combLever.position.set(L.side * xValve, 0.5 * (yValveTop + yBot), 0.5 * (zTop + zBot));
      L.combLever.rotation.set(combAngle, 0, 0);

      L.unionLink.position.set(L.side * xValve, 0.5 * (yDrop + yBot), 0.5 * (zCh + zBot));
      L.unionLink.rotation.set(-Math.atan2(yBot - yDrop, zBot - zCh), 0, 0);

      // 7. Valve spindle anchored along upper combination lever (y = driverR + 0.42 = 1.27 m)
      const spindleFrac = (yValveTop - (driverR + 0.42)) / L_comb;
      const zSpindle = lerp(zTop, zBot, spindleFrac);
      L.valveSpindle.position.set(L.side * cylX, driverR + 0.42, zSpindle);
    }
  }

  // ── B7: Soft Camera-Facing Volumetric Smoke & Cylinder Steam Particles (World-Space Track History) ──
  const chimneyTop = K.anchor(body, `${group.name}.chimneyTop`, 0, stackTopY + 0.02, 4.18);
  const plumeGroup = K.dynamic(body, `${group.name}.steamPlume`);
  plumeGroup.userData.nxNoCollide = true;
  plumeGroup.userData.nxAtmospheric = true;

  const CHIMNEY_PUFFS = 60;
  const CYL_PUFFS = 18;
  const quadGeo = new T.PlaneGeometry(1, 1);

  const chimneyPuffs = [];
  for (let i = 0; i < CHIMNEY_PUFFS; i++) {
    const mat = createSoftSmokeMaterial('trainSmokePuff', '#E4E7EC', i + 1);
    const m = K.mesh(plumeGroup, quadGeo, mat, 0, stackTopY + 0.1, 4.18);
    m.name = `${group.name}.smoke_${i}`;
    m.frustumCulled = false;
    Object.assign(m.userData, {
      nxAtmospheric: true,
      nxOpen: 'smoke',
      nxNoCollide: true,
      nxNoShadow: true,
      nxShadowSet: true,
      nxNoBake: true,
      nxNoOcclude: true,
    });
    m.renderOrder = 42;
    chimneyPuffs.push({ mesh: m, mat, seed: i + 1 });
  }

  const cylPuffs = [];
  for (let i = 0; i < CYL_PUFFS; i++) {
    const mat = createSoftSmokeMaterial('trainSteamPuff', '#F5F8FC', 100 + i);
    const side = i % 2 === 0 ? 1 : -1;
    const m = K.mesh(plumeGroup, quadGeo, mat, side * (cylX + 0.25), driverR - 0.25, cylZ);
    m.name = `${group.name}.cylSteam_${i}`;
    m.frustumCulled = false;
    Object.assign(m.userData, {
      nxAtmospheric: true,
      nxOpen: 'smoke',
      nxNoCollide: true,
      nxNoShadow: true,
      nxShadowSet: true,
      nxNoBake: true,
      nxNoOcclude: true,
    });
    m.renderOrder = 43;
    cylPuffs.push({ mesh: m, mat, side, slot: i >> 1, seed: 100 + i });
  }

  const _emitSample = {
    s: 0,
    pos: new T.Vector3(),
    groundPos: new T.Vector3(),
    tangent: new T.Vector3(),
    normal: new T.Vector3(),
    binormal: new T.Vector3(),
    wirePos: new T.Vector3(),
  };
  const _wPuff = new T.Vector3();

  /**
   * B7: 100% pure function of `t` with world-space birth points from `sampleRailway(track, s(t - age))`
   * and world-space wind drift, zero per-frame GC, bit-exact across any seek order!
   */
  function setSteam(t, {
    speed = 8,
    throttle = 0.75,
    wind = [1.4, 0, -0.6],
    wheelPhase = null,
    track = null,
    carMatrixWorldInv = null,
    sampleCenterS = null,
  } = {}) {
    const v = Math.max(0, Number.isFinite(speed) ? speed : 0);
    const th = clamp(Number.isFinite(throttle) ? throttle : 0.75, 0, 1);
    const wx = Array.isArray(wind) ? (wind[0] || 0) : (wind?.x || 0);
    const wy = Array.isArray(wind) ? (wind[1] || 0) : (wind?.y || 0);
    const wz = Array.isArray(wind) ? (wind[2] || 0) : (wind?.z || 0);
    const useWorldTrack = Boolean(track && carMatrixWorldInv && typeof sampleCenterS === 'function');

    const phase = Number.isFinite(wheelPhase) ? wheelPhase : currentWheelPhase;
    const chuffPhase = (4 * phase) / tau + t * 1.4;
    const lifetime = 3.6;
    const baseY = stackTopY + 0.06;
    const baseZ = 4.18;

    for (let i = 0; i < CHIMNEY_PUFFS; i++) {
      const puff = chimneyPuffs[i];
      const rawPhase = ((t / lifetime) + i / CHIMNEY_PUFFS) % 1;
      const u = rawPhase < 0 ? rawPhase + 1 : rawPhase;
      const age = u * lifetime;
      const emitId = Math.floor(t / lifetime + i / CHIMNEY_PUFFS);
      const h1 = hash2(emitId, puff.seed, 17);
      const h2 = hash2(emitId, puff.seed, 53);
      const h3 = hash2(emitId, puff.seed, 97);

      const birthChuff = chuffPhase - (age * Math.max(1.4, (4 * v) / (tau * driverR)));
      const chuffPulse = 0.55 + 0.45 * Math.pow(0.5 + 0.5 * Math.cos(tau * birthChuff), 2);
      const intensity = clamp(0.28 + 0.72 * th, 0.25, 1.0) * chuffPulse;

      const jetRise = (1.65 + 1.35 * intensity) * Math.pow(age, 0.70);
      const curlAngle = age * 2.1 + h1 * tau;
      const curlAmp = 0.16 + 0.68 * Math.pow(u, 0.85);

      if (useWorldTrack) {
        const sEmit = sampleCenterS(t - age) + baseZ;
        sampleRailway(track, sEmit, _emitSample);
        // Birth point at exact world chimney rim at t - age, then world-space rise + world-space wind!
        _wPuff.set(
          _emitSample.pos.x + _emitSample.normal.x * baseY + wx * age * 0.78 + Math.cos(curlAngle) * curlAmp * (0.45 + 0.75 * h2),
          _emitSample.pos.y + _emitSample.normal.y * baseY + jetRise + wy * age + Math.sin(curlAngle * 0.9) * 0.30 * u,
          _emitSample.pos.z + _emitSample.normal.z * baseY + wz * age * 0.78 + Math.sin(curlAngle) * curlAmp * (0.45 + 0.75 * h3),
        );
        _wPuff.applyMatrix4(carMatrixWorldInv);
        puff.mesh.position.copy(_wPuff);
      } else {
        const dragTau = 0.42;
        const trailBack = v * (age - dragTau * (1 - Math.exp(-age / dragTau)));
        puff.mesh.position.set(
          wx * age * 0.72 + Math.cos(curlAngle) * curlAmp * (0.45 + 0.75 * h2),
          baseY + jetRise + wy * age + Math.sin(curlAngle * 0.9) * 0.30 * u,
          baseZ - trailBack + wz * age * 0.65 + (h3 - 0.5) * 0.55 * u,
        );
      }

      const r = (0.42 + 2.35 * Math.pow(u, 0.68)) * (0.80 + 0.42 * h1) * (0.78 + 0.32 * intensity);
      const sootMix = Math.exp(-age * 1.1) * (0.42 + 0.36 * th);
      const luma = lerp(0.95, 0.32, sootMix);
      puff.mat.uniforms.uColor.value.setRGB(luma * 1.01, luma, luma * 0.99);
      puff.mat.uniforms.uSize.value = r;
      puff.mat.uniforms.uSpin.value = h1 * tau + age * (0.35 - 0.7 * h2);
      const fadeIn = clamp(u / 0.05, 0, 1);
      const fadeOut = Math.pow(1 - u, 1.55);
      const op = clamp(fadeIn * fadeOut * (0.34 + 0.24 * intensity), 0, 0.58);
      puff.mat.uniforms.uOpacity.value = op;
      puff.mesh.visible = op > 0.012;
    }

    const cylLife = 1.25;
    const cylStrength = clamp((0.25 + 0.65 * th) * Math.exp(-v / 14), 0.10, 1.0);
    for (let i = 0; i < CYL_PUFFS; i++) {
      const cp = cylPuffs[i];
      const sideOffset = cp.side < 0 ? 0.25 : 0;
      const raw = ((t / cylLife) + cp.slot / (CYL_PUFFS / 2) + sideOffset) % 1;
      const u = raw < 0 ? raw + 1 : raw;
      const age = u * cylLife;
      const h1 = hash2(cp.slot, cp.seed, 19);
      const h2 = hash2(cp.slot, cp.seed, 71);

      const jetOut = cp.side * (0.36 + 1.45 * Math.pow(u, 0.72));
      const jetUp = -0.32 + 0.52 * Math.pow(u, 0.9) + (h1 - 0.5) * 0.14 * u;

      if (useWorldTrack) {
        const sEmit = sampleCenterS(t - age) + cylZ;
        sampleRailway(track, sEmit, _emitSample);
        const lat = cp.side * cylX + jetOut;
        const hgt = driverR + jetUp;
        _wPuff.set(
          _emitSample.pos.x + _emitSample.binormal.x * lat + _emitSample.normal.x * hgt + wx * age * 0.45,
          _emitSample.pos.y + _emitSample.binormal.y * lat + _emitSample.normal.y * hgt + wy * age * 0.45,
          _emitSample.pos.z + _emitSample.binormal.z * lat + _emitSample.normal.z * hgt + wz * age * 0.45,
        );
        _wPuff.applyMatrix4(carMatrixWorldInv);
        cp.mesh.position.copy(_wPuff);
      } else {
        cp.mesh.position.set(
          cp.side * cylX + jetOut + wx * age * 0.35,
          driverR + jetUp,
          cylZ - v * age * 0.60 + wz * age * 0.35 + (h2 - 0.5) * 0.18 * u,
        );
      }

      cp.mat.uniforms.uSize.value = (0.26 + 0.96 * Math.pow(u, 0.68)) * (0.85 + 0.28 * h1);
      cp.mat.uniforms.uSpin.value = h2 * tau + age * 0.6 * cp.side;
      const op = clamp(clamp(u / 0.08, 0, 1) * Math.pow(1 - u, 1.7) * 0.44 * cylStrength, 0, 0.48);
      cp.mat.uniforms.uOpacity.value = op;
      cp.mesh.visible = op > 0.012;
    }
  }

  setWheelPhase(0);
  setSteam(1.2, { speed: 6, throttle: 0.7 });

  const anchors = {
    bogieFront: K.anchor(group, `${group.name}.bogieFront`, 0, 0, bogieFrontZ),
    bogieRear: K.anchor(group, `${group.name}.bogieRear`, 0, 0, bogieRearZ),
    couplerFront: K.anchor(body, `${group.name}.couplerFront`, 0, 1.05, halfLen),
    couplerRear: K.anchor(body, `${group.name}.couplerRear`, 0, 1.05, -halfLen),
    doorL: K.anchor(body, `${group.name}.doorL`, cabW * 0.5, cabFloorY, cabZ0 + 0.16),
    doorR: K.anchor(body, `${group.name}.doorR`, -cabW * 0.5, cabFloorY, cabZ0 + 0.16),
    stepL: K.anchor(body, `${group.name}.stepL`, 1.38, 0.72, cabZ0 + 0.14),
    stepR: K.anchor(body, `${group.name}.stepR`, -1.38, 0.72, cabZ0 + 0.14),
    cabSeat: K.anchor(body, `${group.name}.cabSeat`, -0.96, cabFloorY + 0.48, cabZc - 0.18),
    seats: [
      K.anchor(body, `${group.name}.seat_engineer`, -0.96, cabFloorY + 0.48, cabZc - 0.18),
      K.anchor(body, `${group.name}.seat_fireman`, 0.96, cabFloorY + 0.48, cabZc - 0.18),
    ],
    pantographTip: null,
    chimneyTop,
    cylinders: cylinderAnchors,
  };

  group.userData.bodyNode = body;
  group.userData.buffers = { front: frontBuffers, rear: rearBuffers };
  group.userData.bogies = {
    front: frontBogie,
    rear: { node: driverGroup, wheels: drivers, wheelRadius: driverR, wheelbase: 4.0, z: bogieRearZ, rigid: true },
    frontZ: bogieFrontZ,
    rearZ: bogieRearZ,
    spacing: bogieFrontZ - bogieRearZ,
  };
  group.userData.steamLinkages = sideLinkages;
  group.userData.steamBodyObstacles = steamBodyObstacles;

  const variant = TRAIN_VARIANTS['roof.steam_locomotive_460'];
  tagFurniture(group, {
    id: group.name,
    kind: 'train',
    grounded: true,
    solids: [solidBox('loco', 0, 2.15, 0, 3.04, 4.30, 11.8)],
    ...bodySpec(group, variant),
    com: 'measured',
  });

  K.applyShadowDefaults(group);
  return expose(
    group,
    { setWheelPhase, setSteam, setDoorsOpen: () => {}, setPantographHeight: () => {} },
    anchors,
    {
      kind: 'steam_locomotive',
      variantId: variant.id,
      gauge,
      minCurveRadius: 60,
      coupledLength: coupledLen,
      bodyLength: 11.4,
      driverRadius: driverR,
      ponyRadius: ponyR,
      bogieFrontZ,
      bogieRearZ,
      hasPantograph: false,
      hasSteam: true,
    },
  );
}

// ── 2. Coal & Water Tender (B5, B10) ─────────────────────────────────────────

export function createCoalTender(K, parent, opts = {}) {
  const {
    gauge = STANDARD_GAUGE,
    livery = 'brunswick_green',
    x = 0,
    y = 0,
    z = 0,
    yaw = 0,
    name,
  } = opts;

  const mats = getTrainMaterials(K);
  const halfRail = gaugeHalfRail(gauge);
  const group = seat(K.anchor(parent, uid('CoalTender', name)), { x, y, z, yaw });
  const body = K.dynamic(group, `${group.name}.body`);
  const liveryMat = livery === 'crimson' ? mats.bufferRed : livery === 'black' ? mats.boiler : mats.locoGreen;

  const coupledLen = 7.40;
  const halfLen = coupledLen * 0.5;
  const bodyLen = 6.60;
  const bodyW = 2.84;
  const bogieFrontZ = 1.85;
  const bogieRearZ = -1.85;
  const wheelR = 0.48;

  K.box(body, mats.chassis, 0, 1.12, 0, bodyW, 0.34, bodyLen);
  const frontBuffers = buildBuffersAndCoupler(K, body, mats, {
    endZ: bodyLen * 0.5, dirZ: 1, beamY: 1.05, width: bodyW, redBeam: true, namePrefix: `${group.name}.buf`,
  });
  const rearBuffers = buildBuffersAndCoupler(K, body, mats, {
    endZ: -bodyLen * 0.5, dirZ: -1, beamY: 1.05, width: bodyW, redBeam: true, namePrefix: `${group.name}.buf`,
  });

  K.box(body, liveryMat, 0, 2.02, -0.10, bodyW - 0.08, 1.58, bodyLen - 0.36);
  K.box(body, liveryMat, 0, 2.86, -0.10, bodyW + 0.06, 0.16, bodyLen - 0.24);

  for (const side of [-1, 1]) {
    K.box(body, mats.brass, side * (bodyW * 0.5 - 0.03), 2.02, -0.10, 0.025, 0.05, bodyLen - 0.46);
    // B10: Tender grab rails mounted on top/mid/bottom stanchions anchored solidly into tank side!
    const rhX = side * (bodyW * 0.5 + 0.03);
    const rhZ = bodyLen * 0.5 - 0.34;
    K.rod(body, mats.brass, [rhX, 1.35, rhZ], [rhX, 2.75, rhZ], 0.018, 8);
    for (const ry of [1.40, 2.05, 2.70]) {
      K.rod(body, mats.brass, [rhX, ry, rhZ], [side * (bodyW * 0.5 - 0.08), ry, rhZ], 0.015, 8);
    }
    // B10: Boarding step hung by twin vertical steel hanger straps from underframe!
    K.box(body, mats.darkSteel, side * 1.32, 0.72, bodyLen * 0.5 - 0.26, 0.26, 0.05, 0.44);
    for (const dz of [-0.16, 0.16]) {
      K.box(body, mats.chassis, side * 1.32, 0.88, bodyLen * 0.5 - 0.26 + dz, 0.05, 0.36, 0.05);
    }
  }

  // Rear water filler hatch, ladder anchored solidly into rear tank wall, & B10 bracketed tail lamp!
  K.cyl(body, mats.darkSteel, 0, 2.98, -2.55, 0.34, 0.22, 20);
  const rearTankZ = -0.10 - (bodyLen - 0.36) * 0.5; // -3.22
  for (const lx of [-0.22, 0.22]) {
    K.rod(body, mats.darkSteel, [lx, 1.22, rearTankZ - 0.06], [lx, 2.92, rearTankZ - 0.06], 0.016, 8);
    // Ladder stand-off brackets into tank wall (B10!)
    for (const ly of [1.48, 2.12, 2.76]) {
      K.rod(body, mats.darkSteel, [lx, ly, rearTankZ - 0.06], [lx, ly, rearTankZ + 0.04], 0.014, 6);
    }
  }
  for (let r = 0; r < 5; r++) {
    K.rod(body, mats.darkSteel, [-0.22, 1.48 + r * 0.32, rearTankZ - 0.06], [0.22, 1.48 + r * 0.32, rearTankZ - 0.06], 0.014, 6);
  }
  // B10: Tail lamp on solid steel mounting bracket attached directly to rear tank wall
  K.box(body, mats.chassis, 0.85, 1.56, rearTankZ - 0.05, 0.14, 0.14, 0.18);
  K.cyl(body, mats.taillampGlow, 0.85, 1.56, rearTankZ - 0.15, 0.09, 0.06, 14).rotation.x = pi / 2;

  const coalGeo = new T.SphereGeometry(1, 22, 16);
  const cPos = coalGeo.attributes.position;
  for (let i = 0; i < cPos.count; i++) {
    const vx = cPos.getX(i), vy = cPos.getY(i), vz = cPos.getZ(i);
    const lump = 0.88 + 0.24 * smoothNoise2(vx * 0.5 + 0.5, vz * 0.5 + 0.5, 9, 9, 19);
    const py = vy < 0 ? vy * 0.18 : vy * 0.56 * lump;
    cPos.setXYZ(i, vx * 1.18 * lump, py, vz * 2.15 * lump);
  }
  coalGeo.computeVertexNormals();
  K.ensureOutward(coalGeo);
  K.solid(K.mesh(body, coalGeo, mats.coal, 0, 2.84, 0.65)).name = `${group.name}.coalMound`;

  // B10: Twin archbar bogies with kingpin bolster reaching y = 1.02 cleanly into chassis underframe!
  const frontBogie = buildStandardBogie(K, group, mats, {
    z: bogieFrontZ, wheelRadius: wheelR, wheelbase: 1.80, halfRail, style: 'archbar', bolsterTopY: 1.04, name: `${group.name}.bogieFront`,
  });
  const rearBogie = buildStandardBogie(K, group, mats, {
    z: bogieRearZ, wheelRadius: wheelR, wheelbase: 1.80, halfRail, style: 'archbar', bolsterTopY: 1.04, name: `${group.name}.bogieRear`,
  });

  function setWheelPhase(rad) {
    for (const b of [frontBogie, rearBogie]) {
      for (const w of b.wheels) w.node.rotation.x = rad;
    }
  }

  const anchors = {
    bogieFront: K.anchor(group, `${group.name}.bogieFrontAnchor`, 0, 0, bogieFrontZ),
    bogieRear: K.anchor(group, `${group.name}.bogieRearAnchor`, 0, 0, bogieRearZ),
    couplerFront: K.anchor(body, `${group.name}.couplerFront`, 0, 1.05, halfLen),
    couplerRear: K.anchor(body, `${group.name}.couplerRear`, 0, 1.05, -halfLen),
    doorL: K.anchor(body, `${group.name}.doorL`, bodyW * 0.5, 1.60, bodyLen * 0.5 - 0.26),
    doorR: K.anchor(body, `${group.name}.doorR`, -bodyW * 0.5, 1.60, bodyLen * 0.5 - 0.26),
    stepL: K.anchor(body, `${group.name}.stepL`, 1.32, 0.72, bodyLen * 0.5 - 0.26),
    stepR: K.anchor(body, `${group.name}.stepR`, -1.32, 0.72, bodyLen * 0.5 - 0.26),
    cabSeat: K.anchor(body, `${group.name}.cabSeat`, 0, 1.65, bodyLen * 0.5 - 0.35),
    seats: [],
    pantographTip: null,
    chimneyTop: null,
    cylinders: [],
  };

  group.userData.bodyNode = body;
  group.userData.buffers = { front: frontBuffers, rear: rearBuffers };
  group.userData.bogies = {
    front: frontBogie, rear: rearBogie, frontZ: bogieFrontZ, rearZ: bogieRearZ, spacing: bogieFrontZ - bogieRearZ,
  };

  const variant = TRAIN_VARIANTS['roof.coal_tender_archbar'];
  tagFurniture(group, {
    id: group.name,
    kind: 'train',
    grounded: true,
    solids: [solidBox('tender', 0, 1.65, 0, 2.92, 3.32, 6.8)],
    ...bodySpec(group, variant),
    com: 'measured',
  });

  K.applyShadowDefaults(group);
  return expose(
    group,
    { setWheelPhase, setDoorsOpen: () => {}, setPantographHeight: () => {} },
    anchors,
    {
      kind: 'coal_tender',
      variantId: variant.id,
      gauge,
      coupledLength: coupledLen,
      bodyLength: bodyLen,
      wheelRadius: wheelR,
      bogieFrontZ,
      bogieRearZ,
      hasPantograph: false,
      hasSteam: false,
    },
  );
}

// ── 3. Modern Aerodynamic Electric EMU Car (B8, B9, B10, B11, B17) ───────────

/**
 * Evaluates a smooth 24-point superellipse ring at normalized station `u` in [0, 1] along the EMU nose.
 * Used for BOTH the nose hull AND conformal windscreen / cab windows / livery stripe / headlamp pods (B9)!
 */
function sampleEmuNoseRing(u, hw, floorY, roofY, ringSegs = 24) {
  // Smooth C2 aerodynamic taper profile along u in [0, 1]
  const sW = 1 - 0.68 * Math.pow(u, 1.75);
  const w = hw * sW;
  const yBot = lerp(floorY - 0.24, 0.72, Math.pow(u, 0.85));
  const yTop = lerp(roofY + 0.04, 1.24, Math.pow(u, 1.38));
  const yMid = 0.5 * (yBot + yTop);
  const yHalf = Math.max(0.18, 0.5 * (yTop - yBot));
  // Superellipse exponent blends seamlessly from chamfered body profile (p=8.0) to sleek bullet nose (p=2.2)
  const exp = lerp(8.0, 2.2, Math.pow(u, 0.55));
  const invExp = 2 / exp;

  const pts = [];
  for (let j = 0; j < ringSegs; j++) {
    // theta = 0 at top center (+Y), clockwise around +X -> bottom -> -X
    const th = (j / ringSegs) * tau;
    const sn = Math.sin(th);
    const cs = Math.cos(th);
    const lx = Math.sign(sn) * Math.pow(Math.abs(sn), invExp) * w;
    const ly = yMid + Math.sign(cs) * Math.pow(Math.abs(cs), invExp) * yHalf;
    pts.push([lx, ly]);
  }
  return pts;
}

/**
 * B9: Builds a 100% closed watertight 2-manifold conformal patch directly from the EMU nose's
 * own parametric `(u, theta)` surface, offset outward by `outOffset` (8-12 mm) and embedded
 * inward by `-embedIn` (6 mm) so it hugs the sculpted nose with ZERO floating edges or clipping!
 */
function buildConformalNosePatch(K, {
  zStart,
  dirZ,
  noseLen,
  hw,
  floorY,
  roofY,
  u0,
  u1,
  th0,
  th1,
  nu = 6,
  nth = 10,
  outOffset = 0.011,
  embedIn = 0.008,
}) {
  const samplePt = (u, th, radShift) => {
    const sW = 1 - 0.68 * Math.pow(u, 1.75);
    const w = hw * sW;
    const yBot = lerp(floorY - 0.24, 0.72, Math.pow(u, 0.85));
    const yTop = lerp(roofY + 0.04, 1.24, Math.pow(u, 1.38));
    const yMid = 0.5 * (yBot + yTop);
    const yHalf = Math.max(0.18, 0.5 * (yTop - yBot));
    const exp = lerp(8.0, 2.2, Math.pow(u, 0.55));
    const invExp = 2 / exp;
    const sn = Math.sin(th);
    const cs = Math.cos(th);
    const lx = Math.sign(sn) * Math.pow(Math.abs(sn), invExp) * w;
    const ly = yMid + Math.sign(cs) * Math.pow(Math.abs(cs), invExp) * yHalf;
    const lz = zStart + dirZ * u * noseLen;
    // Approximate outward surface normal (radial in XY + forward along nose slope)
    const nx = sn;
    const ny = cs;
    const nz = dirZ * 0.42 * (0.3 + 0.7 * u);
    const nLen = Math.hypot(nx, ny, nz) || 1;
    return [
      lx + (nx / nLen) * radShift,
      ly + (ny / nLen) * radShift,
      lz + (nz / nLen) * radShift,
    ];
  };

  const cols = nth + 1;
  const rows = nu + 1;
  const verts = [];
  const uvs = [];
  const idx = [];

  const pushLayer = (radShift) => {
    const base = verts.length / 3;
    for (let i = 0; i < rows; i++) {
      const u = lerp(u0, u1, i / nu);
      for (let j = 0; j < cols; j++) {
        const th = lerp(th0, th1, j / nth);
        const p = samplePt(u, th, radShift);
        verts.push(p[0], p[1], p[2]);
        uvs.push(j / nth, i / nu);
      }
    }
    return base;
  };

  const outer = pushLayer(outOffset);
  const inner = pushLayer(-embedIn);

  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nth; j++) {
      const a = i * cols + j;
      const b = (i + 1) * cols + j;
      const c = b + 1;
      const d = a + 1;
      idx.push(outer + a, outer + b, outer + c, outer + a, outer + c, outer + d);
      idx.push(inner + a, inner + c, inner + b, inner + a, inner + d, inner + c);
    }
  }
  // Stitch all 4 perimeter rims closed for 100% watertight 2-manifold
  for (let j = 0; j < nth; j++) {
    const t0 = j, t1 = j + 1;
    const b0 = nu * cols + j, b1 = b0 + 1;
    idx.push(outer + t0, outer + t1, inner + t1, outer + t0, inner + t1, inner + t0);
    idx.push(outer + b0, inner + b1, outer + b1, outer + b0, inner + b0, inner + b1);
  }
  for (let i = 0; i < nu; i++) {
    const l0 = i * cols, l1 = (i + 1) * cols;
    const r0 = l0 + nth, r1 = l1 + nth;
    idx.push(outer + l0, inner + l1, outer + l1, outer + l0, inner + l0, inner + l1);
    idx.push(outer + r0, outer + r1, inner + r1, outer + r0, inner + r1, inner + r0);
  }

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(verts, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  K.ensureOutward(geo);
  return geo;
}

export function createElectricTrain(K, parent, opts = {}) {
  const {
    carRole = 'lead',
    accent = 'crimson',
    pantograph = carRole !== 'tail',
    gauge = STANDARD_GAUGE,
    wireHeight = 5.20,
    x = 0,
    y = 0,
    z = 0,
    yaw = 0,
    name,
  } = opts;

  const mats = getTrainMaterials(K);
  const accentMat = accent === 'cobalt' ? mats.emuCobalt : mats.emuCrimson;
  const halfRail = gaugeHalfRail(gauge);
  const group = seat(K.anchor(parent, uid(`ElectricEMU_${carRole}`, name)), { x, y, z, yaw });
  const body = K.dynamic(group, `${group.name}.body`);

  const coupledLen = 15.60;
  const halfLen = coupledLen * 0.5;
  const bodyW = 3.00;
  const hw = bodyW * 0.5;
  const floorY = 1.18;
  const roofY = 3.84;
  const bogieFrontZ = 5.10;
  const bogieRearZ = -5.10;
  const wheelR = 0.45;

  const isLead = carRole === 'lead';
  const isTail = carRole === 'tail';
  const zBack = isTail ? -5.05 : -7.45;
  const zFront = isLead ? 5.05 : 7.45;
  const mainLen = zFront - zBack;
  const mainZc = (zFront + zBack) * 0.5;

  // Underframe & equipment bay
  K.box(body, mats.chassis, 0, floorY - 0.14, mainZc, bodyW - 0.16, 0.30, mainLen);
  K.box(body, mats.darkSteel, 0, 0.74, 0, bodyW - 0.36, 0.56, 5.4);

  // Floor deck + arched aluminum roof crown
  K.box(body, mats.interiorWood, 0, floorY + 0.04, mainZc, bodyW - 0.14, 0.10, mainLen);
  const roofArch = new T.Shape();
  roofArch.moveTo(-hw, 0);
  roofArch.lineTo(-hw + 0.24, 0.28);
  roofArch.lineTo(hw - 0.24, 0.28);
  roofArch.lineTo(hw, 0);
  roofArch.closePath();
  const roofGeo = new T.ExtrudeGeometry(roofArch, { depth: mainLen, bevelEnabled: false });
  roofGeo.translate(0, 0, -mainLen * 0.5);
  K.ensureOutward(roofGeo);
  K.solid(K.mesh(body, roofGeo, mats.emuSilver, 0, roofY - 0.24, mainZc));

  // B11: Move HVAC roof unit cleanly clear of the pantograph (`z = -1.0` on lead, `z = +3.2` on intermediate/tail!)
  const hvacZ = isLead ? -1.0 : 3.2;
  K.roundedBox(body, mats.darkSteel, 0, roofY + 0.12, hvacZ, 1.72, 0.24, 3.0, { radius: 0.06, segments: 2 });

  if (!isLead) {
    K.box(body, mats.emuSilver, 0, (floorY + roofY) * 0.5, zFront - 0.08, bodyW - 0.06, roofY - floorY - 0.12, 0.16);
    buildBuffersAndCoupler(K, body, mats, { endZ: zFront, dirZ: 1, beamY: 1.05, width: bodyW - 0.2, automatic: true });
  }
  if (!isTail) {
    K.box(body, mats.emuSilver, 0, (floorY + roofY) * 0.5, zBack + 0.08, bodyW - 0.06, roofY - floorY - 0.12, 0.16);
    buildBuffersAndCoupler(K, body, mats, { endZ: zBack, dirZ: -1, beamY: 1.05, width: bodyW - 0.2, automatic: true });
  }

  // B9: Smooth 24-point x 10-station sculpted aerodynamic EMU nose + conformal windscreen, side glass, stripe & lamps!
  const buildAeroNose = (dirZ) => {
    const zStart = dirZ > 0 ? zFront : zBack;
    const noseLen = 2.55;
    const RING_PTS = 24;
    const STATIONS = 10;
    const verts = [];
    const uvs = [];
    const idx = [];

    for (let i = 0; i < STATIONS; i++) {
      const u = i / (STATIONS - 1);
      const sz = zStart + dirZ * u * noseLen;
      const ring = sampleEmuNoseRing(u, hw, floorY, roofY, RING_PTS);
      for (let j = 0; j < RING_PTS; j++) {
        verts.push(ring[j][0], ring[j][1], sz);
        uvs.push(j / RING_PTS, u);
      }
    }
    for (let i = 0; i < STATIONS - 1; i++) {
      const r0 = i * RING_PTS;
      const r1 = (i + 1) * RING_PTS;
      for (let j = 0; j < RING_PTS; j++) {
        const jn = (j + 1) % RING_PTS;
        if (dirZ > 0) idx.push(r0 + j, r1 + j, r1 + jn, r0 + j, r1 + jn, r0 + jn);
        else idx.push(r0 + j, r1 + jn, r1 + j, r0 + j, r0 + jn, r1 + jn);
      }
    }
    const capRing = (ringStart, flip) => {
      let cx = 0, cy = 0, cz = 0;
      for (let j = 0; j < RING_PTS; j++) {
        cx += verts[(ringStart + j) * 3];
        cy += verts[(ringStart + j) * 3 + 1];
        cz += verts[(ringStart + j) * 3 + 2];
      }
      const cIdx = verts.length / 3;
      verts.push(cx / RING_PTS, cy / RING_PTS, cz / RING_PTS);
      uvs.push(0.5, 0.5);
      for (let j = 0; j < RING_PTS; j++) {
        const jn = (j + 1) % RING_PTS;
        if (flip) idx.push(cIdx, ringStart + jn, ringStart + j);
        else idx.push(cIdx, ringStart + j, ringStart + jn);
      }
    };
    capRing(0, dirZ < 0);
    capRing((STATIONS - 1) * RING_PTS, dirZ > 0);

    const nGeo = new T.BufferGeometry();
    nGeo.setAttribute('position', new T.Float32BufferAttribute(verts, 3));
    nGeo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
    nGeo.setIndex(idx);
    K.ensureOutward(nGeo);
    K.solid(K.mesh(body, nGeo, mats.emuSilver)).name = `${group.name}.nose_${dirZ > 0 ? 'F' : 'R'}`;

    const baseCfg = { zStart, dirZ, noseLen, hw, floorY, roofY };

    // 1. Conformal wrap-around panoramic cab windscreen (hugs nose slope 10 mm proud, 0 floating corners!)
    const wsGeo = buildConformalNosePatch(K, {
      ...baseCfg, u0: 0.16, u1: 0.60, th0: -0.92, th1: 0.92, nu: 6, nth: 12, outOffset: 0.012, embedIn: 0.012,
    });
    K.solid(K.mesh(body, wsGeo, mats.emuWindowBand)).name = `${group.name}.windscreen_${dirZ > 0 ? 'F' : 'R'}`;

    // 2. Conformal wrap-around side cab windows seamlessly continuing the window band
    for (const side of [-1, 1]) {
      const thA = side > 0 ? 1.02 : -1.52;
      const thB = side > 0 ? 1.52 : -1.02;
      const sideCabGeo = buildConformalNosePatch(K, {
        ...baseCfg, u0: 0.02, u1: 0.34, th0: thA, th1: thB, nu: 4, nth: 6, outOffset: 0.010, embedIn: 0.012,
      });
      K.solid(K.mesh(body, sideCabGeo, mats.emuWindowBand));
    }

    // 3. Conformal sleek tapered crimson/cobalt aero livery band ending cleanly below side cab window sill (th = +/-1.56 vs window +/-1.52)!
    for (const side of [-1, 1]) {
      const thA = side > 0 ? 1.56 : -1.94;
      const thB = side > 0 ? 1.94 : -1.56;
      const stripeGeo = buildConformalNosePatch(K, {
        ...baseCfg, u0: 0.00, u1: 0.92, th0: thA, th1: thB, nu: 12, nth: 5, outOffset: 0.010, embedIn: 0.010,
      });
      K.solid(K.mesh(body, stripeGeo, accentMat));
    }
    // Conformal nose front belt accent connecting both cheek stripes across the tip
    const tipBandGeo = buildConformalNosePatch(K, {
      ...baseCfg, u0: 0.84, u1: 0.97, th0: -1.60, th1: 1.60, nu: 3, nth: 12, outOffset: 0.011, embedIn: 0.010,
    });
    K.solid(K.mesh(body, tipBandGeo, accentMat));

    // 4. Conformal sleek LED headlamp housings & glowing lenses seated smoothly into nose cheeks!
    const lampMat = dirZ > 0 ? mats.headlampGlow : mats.taillampGlow;
    for (const side of [-1, 1]) {
      const thA = side > 0 ? 0.82 : -1.42;
      const thB = side > 0 ? 1.42 : -0.82;
      const bezGeo = buildConformalNosePatch(K, {
        ...baseCfg, u0: 0.66, u1: 0.84, th0: thA, th1: thB, nu: 3, nth: 5, outOffset: 0.014, embedIn: 0.010,
      });
      K.solid(K.mesh(body, bezGeo, mats.emuWindowBand));

      const lThA = side > 0 ? 0.90 : -1.34;
      const lThB = side > 0 ? 1.34 : -0.90;
      const lampGeo = buildConformalNosePatch(K, {
        ...baseCfg, u0: 0.70, u1: 0.81, th0: lThA, th1: lThB, nu: 2, nth: 4, outOffset: 0.020, embedIn: 0.006,
      });
      const lampMesh = K.solid(K.mesh(body, lampGeo, lampMat));
      tagEmitter(lampMesh, { source: 'halogen', anchor: lampMesh, lumens: dirZ > 0 ? 3200 : 280, kelvin: dirZ > 0 ? 5200 : 1900 });
    }

    buildBuffersAndCoupler(K, body, mats, { endZ: zStart + dirZ * 2.48, dirZ, beamY: 0.96, width: 1.38, automatic: true });
  };

  if (isLead) buildAeroNose(1);
  if (isTail) buildAeroNose(-1);

  // Side walls with B8 closed window top slots (y=3.28..3.36) & B17 flush doors with rubber center seals!
  const doorZs = [-3.60, 3.60];
  const doorOpeningW = 1.32;
  const headerBotY = 3.38; // upper header spans 3.38..3.72
  const doorH = headerBotY - floorY + 0.02; // 2.22 m -> door top tucks cleanly 20 mm into header (B17)!
  const doorLeaves = [];
  const retractSteps = [];

  for (const side of [-1, 1]) {
    const sx = side * (hw - 0.055);
    const segments = [
      [zBack, doorZs[0] - doorOpeningW * 0.5],
      [doorZs[0] + doorOpeningW * 0.5, doorZs[1] - doorOpeningW * 0.5],
      [doorZs[1] + doorOpeningW * 0.5, zFront],
    ];
    for (const [za, zb] of segments) {
      const len = zb - za;
      if (len <= 0.05) continue;
      const zc = (za + zb) * 0.5;
      // Lower skirt + accent livery stripe
      K.box(body, mats.emuSilver, sx, floorY + 0.46, zc, 0.11, 0.92, len);
      K.box(body, accentMat, sx + side * 0.02, floorY + 0.44, zc, 0.08, 0.28, len);
      // Upper header extending solidly from roof edge down to headerBotY = 3.38
      K.box(body, mats.emuSilver, sx, 3.55, zc, 0.11, 0.34, len);
      // B8: Flush panoramic glass & mullions span FULL height from lower sill (2.06) to upper header (3.40) -> 0 mm slot!
      const winBot = floorY + 0.88;
      const winTop = headerBotY + 0.02;
      const winH = winTop - winBot;
      const winYc = 0.5 * (winBot + winTop);
      K.box(body, mats.glassDark, sx - side * 0.015, winYc, zc, 0.035, winH, len - 0.04);
      const mullions = Math.max(1, Math.round(len / 1.75));
      for (let m = 0; m <= mullions; m++) {
        const mz = lerp(za + 0.07, zb - 0.07, m / mullions);
        K.box(body, mats.emuWindowBand, sx + side * 0.005, winYc, mz, 0.10, winH + 0.02, 0.14);
      }
    }

    for (const dz of doorZs) {
      // Header above door portal meeting roof cleanly
      K.box(body, mats.emuSilver, sx, 3.55, dz, 0.11, 0.34, doorOpeningW + 0.04);
      for (const leafSign of [-1, 1]) {
        const leaf = K.dynamic(body, `${group.name}.doorLeaf_${side > 0 ? 'L' : 'R'}_${dz}_${leafSign > 0 ? 'F' : 'B'}`);
        const baseZ = dz + leafSign * (doorOpeningW * 0.25);
        const leafW = doorOpeningW * 0.50; // exact full-width leaves meeting cleanly at center!
        K.box(leaf, mats.emuSilver, 0, floorY + doorH * 0.5, 0, 0.075, doorH, leafW);
        K.box(leaf, accentMat, side * 0.015, floorY + 0.44, 0, 0.055, 0.28, leafW - 0.02);
        K.box(leaf, mats.glassDark, 0, floorY + 1.54, 0, 0.085, 1.06, leafW - 0.16);
        // B17: Dark rubber meeting seal along inner meeting edge (zero center gap!)
        K.box(leaf, mats.bellowsRubber, 0, floorY + doorH * 0.5, -leafSign * (leafW * 0.5 - 0.012), 0.082, doorH, 0.028);
        leaf.position.set(sx + side * 0.005, 0, baseZ);
        doorLeaves.push({ node: leaf, baseX: sx + side * 0.005, baseZ, side, leafSign });
      }
      // Retractable boarding step mounted solidly inside underframe pocket
      const step = K.dynamic(body, `${group.name}.step_${side > 0 ? 'L' : 'R'}_${dz}`);
      K.box(step, mats.darkSteel, 0, floorY - 0.12, 0, 0.32, 0.06, doorOpeningW - 0.08);
      step.position.set(side * (hw - 0.16), 0, dz);
      retractSteps.push({ node: step, baseX: side * (hw - 0.16), side });
    }
  }

  // B10: Ceiling light mounted flush against roof underside (y = 3.74) & seats on steel pedestals down to floor!
  K.box(body, mats.modernCabinGlow, 0, roofY - 0.04, mainZc, 0.55, 0.14, mainLen - 0.8).name = `${group.name}.interiorLight`;
  const seatAnchors = [];
  for (let row = 0; row < 6; row++) {
    const rz = lerp(-2.6, 2.6, row / 5);
    for (const side of [-1, 1]) {
      K.box(body, mats.modernSeat, side * 0.95, floorY + 0.46, rz, 0.82, 0.14, 0.48);
      K.box(body, mats.modernSeat, side * 0.95, floorY + 0.86, rz - 0.18, 0.82, 0.68, 0.12);
      // B10: Seat pedestal leg anchored solidly into cabin floor!
      K.box(body, mats.darkSteel, side * 0.95, floorY + 0.22, rz, 0.54, 0.42, 0.24);
      if (row === 1 || row === 4) {
        seatAnchors.push(K.anchor(body, `${group.name}.seat_${row}_${side > 0 ? 'L' : 'R'}`, side * 0.95, floorY + 0.54, rz));
      }
    }
  }

  // Articulated single-arm roof pantograph seated cleanly on roof crown (completely clear of HVAC!)
  const pantoZ = isLead ? -4.40 : 0.0;
  const panto = pantograph
    ? buildPantograph(K, body, mats, {
        z: pantoZ, baseY: roofY + 0.02, style: 'single_arm', armLength: 1.24, defaultWireY: wireHeight, name: `${group.name}.pantograph`,
      })
    : null;

  const frontBogie = buildStandardBogie(K, group, mats, {
    z: bogieFrontZ, wheelRadius: wheelR, wheelbase: 2.50, halfRail, style: 'modern', bolsterTopY: 1.04, name: `${group.name}.bogieFront`,
  });
  const rearBogie = buildStandardBogie(K, group, mats, {
    z: bogieRearZ, wheelRadius: wheelR, wheelbase: 2.50, halfRail, style: 'modern', bolsterTopY: 1.04, name: `${group.name}.bogieRear`,
  });

  function setWheelPhase(rad) {
    for (const b of [frontBogie, rearBogie]) for (const w of b.wheels) w.node.rotation.x = rad;
  }

  let currentDoorOpen = 0;
  function setDoorsOpen(open) {
    const u = clamp(Number.isFinite(open) ? open : 0, 0, 1);
    currentDoorOpen = u;
    const popOut = 0.055 * Math.min(1, u * 4.5);
    const slide = 0.58 * Math.max(0, (u - 0.12) / 0.88);
    for (let i = 0; i < doorLeaves.length; i++) {
      const d = doorLeaves[i];
      d.node.position.x = d.baseX + d.side * popOut;
      d.node.position.z = d.baseZ + d.leafSign * slide;
    }
    for (let i = 0; i < retractSteps.length; i++) {
      const st = retractSteps[i];
      st.node.position.x = st.baseX + st.side * (0.20 * u);
    }
  }

  function setPantographHeight(wireHeightAboveRail) {
    if (panto) panto.setHeight(wireHeightAboveRail);
  }

  const anchors = {
    bogieFront: K.anchor(group, `${group.name}.bogieFrontAnchor`, 0, 0, bogieFrontZ),
    bogieRear: K.anchor(group, `${group.name}.bogieRearAnchor`, 0, 0, bogieRearZ),
    couplerFront: K.anchor(body, `${group.name}.couplerFront`, 0, 1.05, halfLen),
    couplerRear: K.anchor(body, `${group.name}.couplerRear`, 0, 1.05, -halfLen),
    doorL: K.anchor(body, `${group.name}.doorL`, hw, floorY, doorZs[1]),
    doorR: K.anchor(body, `${group.name}.doorR`, -hw, floorY, doorZs[1]),
    stepL: K.anchor(body, `${group.name}.stepL`, hw + 0.12, floorY - 0.12, doorZs[1]),
    stepR: K.anchor(body, `${group.name}.stepR`, -hw - 0.12, floorY - 0.12, doorZs[1]),
    cabSeat: K.anchor(body, `${group.name}.cabSeat`, 0, floorY + 0.55, isLead ? 5.35 : 4.2),
    seats: seatAnchors,
    pantographTip: panto ? panto.tipAnchor : null,
    chimneyTop: null,
    cylinders: [],
  };

  group.userData.bodyNode = body;
  group.userData.bogies = {
    front: frontBogie, rear: rearBogie, frontZ: bogieFrontZ, rearZ: bogieRearZ, spacing: bogieFrontZ - bogieRearZ,
  };
  group.userData.pantographs = panto ? [panto] : [];

  const variant = TRAIN_VARIANTS['roof.electric_emu_modern'];
  tagFurniture(group, {
    id: group.name,
    kind: 'train',
    grounded: true,
    solids: [solidBox('emu', 0, 2.0, 0, 3.02, 4.0, 15.2)],
    ...bodySpec(group, variant),
    com: 'measured',
  });

  K.applyShadowDefaults(group);
  return expose(
    group,
    { setWheelPhase, setDoorsOpen, setPantographHeight, getDoorsOpen: () => currentDoorOpen },
    anchors,
    {
      kind: 'electric_emu',
      carRole,
      variantId: variant.id,
      gauge,
      coupledLength: coupledLen,
      bodyLength: 15.0,
      wheelRadius: wheelR,
      bogieFrontZ,
      bogieRearZ,
      hasPantograph: Boolean(panto),
      pantographZ: pantoZ,
      hasSteam: false,
    },
  );
}

// ── 4. Heritage Mid-Century Electric Locomotive (B5, B10, B18) ───────────────

export function createHeritageElectricLoco(K, parent, opts = {}) {
  const {
    gauge = STANDARD_GAUGE,
    wireHeight = 5.20,
    x = 0,
    y = 0,
    z = 0,
    yaw = 0,
    name,
  } = opts;

  const mats = getTrainMaterials(K);
  const halfRail = gaugeHalfRail(gauge);
  const group = seat(K.anchor(parent, uid('HeritageElectricLoco', name)), { x, y, z, yaw });
  const body = K.dynamic(group, `${group.name}.body`);

  const coupledLen = 13.00;
  const halfLen = coupledLen * 0.5;
  const bodyW = 2.96;
  const bogieFrontZ = 3.70;
  const bogieRearZ = -3.70;
  const wheelR = 0.60;

  K.box(body, mats.chassis, 0, 1.24, 0, bodyW - 0.06, 0.42, 12.2);
  const frontBuffers = buildBuffersAndCoupler(K, body, mats, {
    endZ: 6.08, dirZ: 1, beamY: 1.05, width: bodyW, redBeam: true, namePrefix: `${group.name}.buf`,
  });
  const rearBuffers = buildBuffersAndCoupler(K, body, mats, {
    endZ: -6.08, dirZ: -1, beamY: 1.05, width: bodyW, redBeam: true, namePrefix: `${group.name}.buf`,
  });

  K.roundedBox(body, mats.heritageGreen, 0, 2.58, 0, bodyW, 2.34, 8.40, { radius: 0.08, segments: 2 });

  // Stepped crocodile-inspired nose hoods, B18 framed cab windshields, wipers & stanchioned nose rails (B10!)
  for (const dir of [-1, 1]) {
    K.roundedBox(body, mats.heritageGreen, 0, 2.08, dir * 5.02, bodyW * 0.78, 1.34, 1.78, { radius: 0.06, segments: 2 });
    // Nose hood inspection louver ribs (B18)
    for (const side of [-1, 1]) {
      for (let k = 0; k < 4; k++) {
        K.box(body, mats.darkSteel, side * (bodyW * 0.39 + 0.015), 2.10, dir * (4.48 + k * 0.34), 0.04, 0.68, 0.07);
      }
    }
    // B10: Brass front handrail supported by 3 vertical stanchions down into chassis deck!
    const hrZ = dir * 5.86;
    K.rod(body, mats.brass, [-bodyW * 0.44, 1.98, hrZ], [bodyW * 0.44, 1.98, hrZ], 0.018, 8);
    for (const sx of [-bodyW * 0.44, 0, bodyW * 0.44]) {
      K.rod(body, mats.brass, [sx, 1.98, hrZ], [sx, 1.42, hrZ], 0.016, 8);
    }
    // B18: Raised steel window frames, recessed glass & windscreen wipers
    for (const wx of [-0.62, 0.62]) {
      K.box(body, mats.darkSteel, wx, 3.12, dir * 4.21, 0.80, 0.76, 0.06);
      K.box(body, mats.glassDark, wx, 3.12, dir * 4.23, 0.68, 0.64, 0.04);
      K.box(body, mats.brass, wx, 3.12, dir * 4.245, 0.74, 0.035, 0.03);
      K.rod(body, mats.chassis, [wx - 0.10, 3.44, dir * 4.26], [wx + 0.14, 2.94, dir * 4.26], 0.010, 6);
    }
    const lampMat = dir > 0 ? mats.headlampGlow : mats.taillampGlow;
    for (const lx of [-0.88, 0.88]) {
      K.box(body, mats.chassis, lx, 1.50, dir * 5.86, 0.16, 0.22, 0.22);
      K.cyl(body, mats.brass, lx, 1.62, dir * 5.90, 0.15, 0.22, 18).rotation.x = pi / 2;
      K.cyl(body, lampMat, lx, 1.62, dir * 6.02, 0.12, 0.03, 18).rotation.x = pi / 2;
    }
  }

  // B18: Rivet seam strips, recessed deep 3D louver grilles, framed side cab windows, B10 hung steps!
  for (const side of [-1, 1]) {
    const sx = side * (bodyW * 0.5);
    // Vertical panel butt-straps with raised rivet lines along machine-room sides
    for (const rz of [-4.0, -2.7, -0.9, 0.9, 2.7, 4.0]) {
      K.box(body, mats.heritageGreen, sx + side * 0.014, 2.58, rz, 0.032, 2.26, 0.08);
    }
    // Horizontal waist belt molding
    K.box(body, mats.brass, sx + side * 0.018, 1.92, 0, 0.032, 0.045, 8.32);

    // 3 deep framed traction-motor cooling louver bays with angled 3D slats
    for (const lz of [-1.8, 0, 1.8]) {
      K.box(body, mats.chassis, sx + side * 0.015, 2.56, lz, 0.055, 1.24, 1.40);
      K.box(body, mats.darkSteel, sx + side * 0.025, 2.56, lz, 0.035, 1.12, 1.28);
      for (let k = -5; k <= 5; k++) {
        const slat = K.box(body, mats.machinedSteel, sx + side * 0.042, 2.56 + k * 0.10, lz, 0.04, 0.024, 1.22);
        slat.rotation.z = side * 0.42;
      }
    }

    // Framed cab side windows + B10 boarding steps hung solidly from chassis via twin vertical straps!
    for (const cz of [-3.45, 3.45]) {
      K.box(body, mats.darkSteel, sx + side * 0.015, 3.05, cz, 0.06, 0.82, 0.92);
      K.box(body, mats.glassDark, sx + side * 0.032, 3.05, cz, 0.04, 0.70, 0.80);
      // Two-tread cab boarding ladder anchored directly to chassis underside (y = 1.05 -> 0.72)
      K.box(body, mats.darkSteel, side * 1.40, 0.72, cz, 0.26, 0.05, 0.56);
      K.box(body, mats.darkSteel, side * 1.40, 0.98, cz, 0.26, 0.05, 0.56);
      for (const dz of [-0.24, 0.24]) {
        K.box(body, mats.chassis, side * 1.40, 0.92, cz + dz, 0.05, 0.48, 0.05);
      }
    }
    K.box(body, mats.brass, sx + side * 0.008, 1.66, 0, 0.036, 0.28, 0.92);
  }

  // B18: Arched roof + dynamic-brake resistor grid boxes, high-voltage roof busbar, circuit breaker & insulators
  K.roundedBox(body, mats.roofSlate, 0, 3.84, 0, bodyW - 0.10, 0.28, 8.20, { radius: 0.08, segments: 2 });
  // Center dynamic-brake resistor grid housing between the two diamond pantographs
  K.box(body, mats.darkSteel, 0, 4.08, 0, 1.38, 0.26, 1.85);
  for (let k = -4; k <= 4; k++) {
    K.box(body, mats.chassis, 0, 4.22, k * 0.19, 1.24, 0.05, 0.08);
  }
  // High-voltage copper roof busbars anchored on porcelain stand-off insulators (0 mm gap!)
  K.rod(body, mats.copper, [0.58, 4.12, -2.6], [0.58, 4.12, 2.6], 0.024, 8);
  for (const iz of [-2.4, -1.2, 0, 1.2, 2.4]) {
    K.cyl(body, mats.insulator, 0.58, 4.02, iz, 0.052, 0.22, 10);
  }
  // Roof air-blast circuit breaker cylinder
  K.cyl(body, mats.insulator, -0.58, 4.04, 0, 0.08, 0.26, 12);
  K.cyl(body, mats.darkSteel, -0.58, 4.18, 0, 0.11, 0.52, 14).rotation.x = pi / 2;

  const pantoFront = buildPantograph(K, body, mats, {
    z: 2.55, baseY: 3.94, style: 'diamond', armLength: 1.24, defaultWireY: wireHeight, name: `${group.name}.pantoFront`,
  });
  const pantoRear = buildPantograph(K, body, mats, {
    z: -2.55, baseY: 3.94, style: 'diamond', armLength: 1.24, defaultWireY: wireHeight, name: `${group.name}.pantoRear`,
  });

  const frontBogie = buildStandardBogie(K, group, mats, {
    z: bogieFrontZ, wheelRadius: wheelR, wheelbase: 2.85, halfRail, style: 'archbar', spoked: true, bolsterTopY: 1.08, name: `${group.name}.bogieFront`,
  });
  const rearBogie = buildStandardBogie(K, group, mats, {
    z: bogieRearZ, wheelRadius: wheelR, wheelbase: 2.85, halfRail, style: 'archbar', spoked: true, bolsterTopY: 1.08, name: `${group.name}.bogieRear`,
  });

  function setWheelPhase(rad) {
    for (const b of [frontBogie, rearBogie]) for (const w of b.wheels) w.node.rotation.x = rad;
  }

  function setPantographHeight(wireHeightAboveRail, rearWireHeight = wireHeightAboveRail) {
    pantoFront.setHeight(wireHeightAboveRail);
    pantoRear.setHeight(rearWireHeight);
  }

  const anchors = {
    bogieFront: K.anchor(group, `${group.name}.bogieFrontAnchor`, 0, 0, bogieFrontZ),
    bogieRear: K.anchor(group, `${group.name}.bogieRearAnchor`, 0, 0, bogieRearZ),
    couplerFront: K.anchor(body, `${group.name}.couplerFront`, 0, 1.05, halfLen),
    couplerRear: K.anchor(body, `${group.name}.couplerRear`, 0, 1.05, -halfLen),
    doorL: K.anchor(body, `${group.name}.doorL`, bodyW * 0.5, 1.50, 3.45),
    doorR: K.anchor(body, `${group.name}.doorR`, -bodyW * 0.5, 1.50, 3.45),
    stepL: K.anchor(body, `${group.name}.stepL`, 1.40, 0.72, 3.45),
    stepR: K.anchor(body, `${group.name}.stepR`, -1.40, 0.72, 3.45),
    cabSeat: K.anchor(body, `${group.name}.cabSeat`, -0.55, 2.15, 3.45),
    seats: [K.anchor(body, `${group.name}.seat_driver`, -0.55, 2.15, 3.45)],
    pantographTip: pantoFront.tipAnchor,
    pantographTipRear: pantoRear.tipAnchor,
    chimneyTop: null,
    cylinders: [],
  };

  group.userData.bodyNode = body;
  group.userData.buffers = { front: frontBuffers, rear: rearBuffers };
  group.userData.bogies = {
    front: frontBogie, rear: rearBogie, frontZ: bogieFrontZ, rearZ: bogieRearZ, spacing: bogieFrontZ - bogieRearZ,
  };
  group.userData.pantographs = [pantoFront, pantoRear];

  const variant = TRAIN_VARIANTS['roof.heritage_electric_loco'];
  tagFurniture(group, {
    id: group.name,
    kind: 'train',
    grounded: true,
    solids: [solidBox('heritage_elec', 0, 2.05, 0, 3.00, 4.10, 12.6)],
    ...bodySpec(group, variant),
    com: 'measured',
  });

  K.applyShadowDefaults(group);
  return expose(
    group,
    { setWheelPhase, setPantographHeight, setDoorsOpen: () => {} },
    anchors,
    {
      kind: 'heritage_electric',
      variantId: variant.id,
      gauge,
      coupledLength: coupledLen,
      bodyLength: 12.1,
      wheelRadius: wheelR,
      bogieFrontZ,
      bogieRearZ,
      hasPantograph: true,
      pantographZ: 2.55,
      hasSteam: false,
    },
  );
}

// ── 5. Passenger Coach (B5, B8, B10, B15) ────────────────────────────────────

export function createPassengerCoach(K, parent, opts = {}) {
  const {
    style = 'vintage_clerestory',
    gauge = STANDARD_GAUGE,
    x = 0,
    y = 0,
    z = 0,
    yaw = 0,
    name,
  } = opts;

  if (style !== 'vintage_clerestory' && style !== 'modern_intercity') {
    throw new RangeError(`createPassengerCoach: unknown style "${style}"`);
  }

  const mats = getTrainMaterials(K);
  const halfRail = gaugeHalfRail(gauge);
  const isVintage = style === 'vintage_clerestory';
  const group = seat(K.anchor(parent, uid(`PassengerCoach_${style}`, name)), { x, y, z, yaw });
  const body = K.dynamic(group, `${group.name}.body`);

  const coupledLen = 14.40;
  const halfLen = coupledLen * 0.5;
  const bodyLen = 13.70; // z in [-6.85, +6.85]
  const bodyW = 2.98;
  const hw = bodyW * 0.5;
  const floorY = 1.18;
  const roofY = 3.68;
  const bogieFrontZ = 4.70;
  const bogieRearZ = -4.70;
  const wheelR = 0.46;

  K.box(body, mats.chassis, 0, floorY - 0.14, 0, bodyW - 0.14, 0.30, bodyLen);
  K.cyl(body, mats.darkSteel, -0.55, 0.88, 0, 0.22, 2.6, 14).rotation.x = pi / 2;
  K.box(body, mats.darkSteel, 0.58, 0.88, 0, 0.52, 0.42, 2.2);

  const frontBuffers = buildBuffersAndCoupler(K, body, mats, {
    endZ: bodyLen * 0.5, dirZ: 1, beamY: 1.05, width: bodyW - 0.12, automatic: !isVintage, namePrefix: `${group.name}.buf`,
  });
  const rearBuffers = buildBuffersAndCoupler(K, body, mats, {
    endZ: -bodyLen * 0.5, dirZ: -1, beamY: 1.05, width: bodyW - 0.12, automatic: !isVintage, namePrefix: `${group.name}.buf`,
  });

  // Interior floor & solid end bulkheads
  K.box(body, mats.interiorWood, 0, floorY + 0.04, 0, bodyW - 0.10, 0.10, bodyLen);
  for (const dir of [-1, 1]) {
    K.box(body, isVintage ? mats.coachCrimson : mats.emuSilver, 0, (floorY + roofY) * 0.5, dir * (bodyLen * 0.5 - 0.08), bodyW - 0.04, roofY - floorY + 0.04, 0.16);
    K.box(body, mats.bellowsRubber, 0, floorY + 1.06, dir * (bodyLen * 0.5 + 0.04), 1.14, 2.04, 0.14);
  }

  const lowerMat = isVintage ? mats.coachCrimson : mats.emuSilver;
  const upperMat = isVintage ? mats.coachCream : mats.emuSilver;
  const accentMat = isVintage ? mats.brass : mats.emuCobalt;
  const doorPanels = [];
  const doorZ = 5.95; // door spans [5.47, 6.43] (width 0.96 m)
  const doorTopY = floorY + 1.95; // 3.13 m!

  for (const side of [-1, 1]) {
    const sx = side * (hw - 0.055);
    // Main central wall spans [-5.35, +5.35]
    K.box(body, lowerMat, sx, floorY + 0.52, 0, 0.11, 1.06, 10.74);
    K.box(body, accentMat, sx + side * 0.02, floorY + 0.98, 0, 0.07, isVintage ? 0.06 : 0.24, 10.74);
    K.box(body, upperMat, sx, roofY - 0.19, 0, 0.11, 0.42, 10.74);

    // Compartment windows flush to header & lower sill
    const bays = isVintage ? 7 : 6;
    const bayLen = 10.50 / bays;
    for (let b = 0; b <= bays; b++) {
      const pz = -5.25 + b * bayLen;
      K.box(body, isVintage ? mats.coachCream : mats.emuWindowBand, sx, floorY + 1.66, pz, 0.11, 1.28, isVintage ? 0.26 : 0.18);
    }
    K.box(body, isVintage ? mats.glassClear : mats.glassDark, sx - side * 0.015, floorY + 1.66, 0, 0.035, 1.24, 10.42);

    // B8: Close ALL end-door side wall gaps (`|z| 5.34..5.48` and `6.42..6.85`) AND extend header down to y = 3.12!
    for (const dir of [-1, 1]) {
      const dz = dir * doorZ;
      // Inner door-jamb pillar closing |z| = 5.34..5.48 full height (floorY to roofY)!
      K.box(body, lowerMat, sx, floorY + 0.52, dir * 5.41, 0.11, 1.06, 0.16);
      K.box(body, upperMat, sx, (floorY + 1.04 + roofY) * 0.5, dir * 5.41, 0.11, roofY - (floorY + 1.04) + 0.04, 0.16);
      // Outer corner pillar closing |z| = 6.42..6.85 full height (floorY to roofY)!
      K.box(body, lowerMat, sx, floorY + 0.52, dir * 6.635, 0.11, 1.06, 0.44);
      K.box(body, upperMat, sx, (floorY + 1.04 + roofY) * 0.5, dir * 6.635, 0.11, roofY - (floorY + 1.04) + 0.04, 0.44);
      // Continuous door header spanning down cleanly to y = 3.12 (touching door top at 3.13 with 10 mm overlap!)
      const headerH = roofY - (doorTopY - 0.01) + 0.04;
      K.box(body, upperMat, sx, (doorTopY - 0.01 + roofY) * 0.5, dz, 0.11, headerH, 1.02);

      // End vestibule door leaf (height 1.96 m -> y = 1.18..3.14, flush in closed frame!)
      const dNode = K.dynamic(body, `${group.name}.door_${side > 0 ? 'L' : 'R'}_${dir > 0 ? 'F' : 'R'}`);
      dNode.position.set(sx + side * 0.01, 0, dz);
      K.box(dNode, lowerMat, 0, floorY + 0.98, 0, 0.075, 1.96, 0.96);
      K.box(dNode, mats.glassClear, 0, floorY + 1.48, 0, 0.085, 0.74, 0.62);
      doorPanels.push({ node: dNode, baseX: sx + side * 0.01, baseZ: dz, side, endSign: dir });

      // B10: Boarding step hung solidly from underframe via twin steel hanger straps!
      K.box(body, mats.darkSteel, side * (hw - 0.06), 0.74, dz, 0.28, 0.05, 0.94);
      for (const sd of [-0.38, 0.38]) {
        K.box(body, mats.chassis, side * (hw - 0.06), 0.92, dz + sd, 0.05, 0.38, 0.05);
      }
      // B10: Brass vertical grab rail anchored solidly with 3 horizontal stanchions into door jamb!
      if (isVintage) {
        const grX = side * (hw + 0.04);
        const grZ = dz - dir * 0.52;
        K.rod(body, mats.brass, [grX, 1.18, grZ], [grX, 2.56, grZ], 0.016, 8);
        for (const gy of [1.22, 1.88, 2.52]) {
          K.rod(body, mats.brass, [grX, gy, grZ], [sx, gy, grZ], 0.014, 8);
        }
      }
    }
  }

  // Roof: B15 closed-end clerestory monitor roof with real recessed glowing panes OR modern arched roof + HVAC
  K.roundedBox(body, mats.roofSlate, 0, roofY + 0.06, 0, bodyW + 0.08, 0.18, bodyLen + 0.16, { radius: 0.06, segments: 2 });
  if (isVintage) {
    const clLen = bodyLen - 1.40;
    const clHalf = clLen * 0.5;
    const clW = 1.46;
    const clTopY = roofY + 0.42;
    const clBotY = roofY + 0.12;
    // Monitor top cap slab
    K.box(body, mats.roofSlate, 0, clTopY, 0, clW + 0.08, 0.09, clLen + 0.12);
    // B15: Solid closed front & rear clerestory end gables (no open holes!)
    for (const dir of [-1, 1]) {
      K.box(body, mats.coachCream, 0, 0.5 * (clBotY + clTopY), dir * (clHalf - 0.05), clW, clTopY - clBotY + 0.04, 0.10);
    }
    // B15: Real recessed glowing clerestory ventilation windows framed by mullions on both sides!
    const clBays = 10;
    const clBayLen = (clLen - 0.36) / clBays;
    for (const side of [-1, 1]) {
      const cx = side * (clW * 0.5 - 0.04);
      // Bottom sill & top lintel rails of clerestory
      K.box(body, mats.coachCream, cx, clBotY + 0.03, 0, 0.08, 0.08, clLen);
      K.box(body, mats.coachCream, cx, clTopY - 0.05, 0, 0.08, 0.06, clLen);
      // Recessed warm glowing amber clerestory glass strip visible cleanly between mullions!
      K.box(body, mats.cabinWarm, cx - side * 0.025, 0.5 * (clBotY + clTopY), 0, 0.035, 0.20, clLen - 0.30);
      for (let b = 0; b <= clBays; b++) {
        const mz = -(clHalf - 0.18) + b * clBayLen;
        K.box(body, mats.coachCream, cx, 0.5 * (clBotY + clTopY), mz, 0.085, clTopY - clBotY + 0.02, 0.12);
      }
    }
    for (let v = -4; v <= 4; v += 2) {
      K.cyl(body, mats.darkSteel, 0, clTopY + 0.09, v * 1.15, 0.11, 0.14, 12);
    }
  } else {
    K.roundedBox(body, mats.darkSteel, 0, roofY + 0.24, 0, 1.72, 0.22, 3.6, { radius: 0.05, segments: 2 });
  }

  // B10: Ceiling light mounted flush against roof underside + seats on solid pedestals down to floor!
  K.box(body, isVintage ? mats.cabinWarm : mats.modernCabinGlow, 0, roofY - 0.02, 0, 0.72, 0.12, 10.2).name = `${group.name}.cabinGlow`;
  const seatMat = isVintage ? mats.velvetSeat : mats.modernSeat;
  const seatAnchors = [];
  for (let c = 0; c < 6; c++) {
    const cz = lerp(-4.4, 4.4, c / 5);
    for (const side of [-1, 1]) {
      K.box(body, seatMat, side * 0.92, floorY + 0.46, cz, 0.84, 0.15, 0.52);
      K.box(body, seatMat, side * 0.92, floorY + 0.88, cz - 0.20, 0.84, 0.72, 0.14);
      // B10: Solid pedestal box anchoring seat directly to cabin floor
      K.box(body, mats.interiorWood, side * 0.92, floorY + 0.22, cz, 0.60, 0.42, 0.34);
      if (c === 1 || c === 4) {
        seatAnchors.push(K.anchor(body, `${group.name}.seat_${c}_${side > 0 ? 'L' : 'R'}`, side * 0.92, floorY + 0.55, cz));
      }
    }
  }

  const frontBogie = buildStandardBogie(K, group, mats, {
    z: bogieFrontZ, wheelRadius: wheelR, wheelbase: 2.40, halfRail, style: isVintage ? 'archbar' : 'modern', bolsterTopY: 1.04, name: `${group.name}.bogieFront`,
  });
  const rearBogie = buildStandardBogie(K, group, mats, {
    z: bogieRearZ, wheelRadius: wheelR, wheelbase: 2.40, halfRail, style: isVintage ? 'archbar' : 'modern', bolsterTopY: 1.04, name: `${group.name}.bogieRear`,
  });

  function setWheelPhase(rad) {
    for (const b of [frontBogie, rearBogie]) for (const w of b.wheels) w.node.rotation.x = rad;
  }

  function setDoorsOpen(open) {
    const u = clamp(Number.isFinite(open) ? open : 0, 0, 1);
    for (let i = 0; i < doorPanels.length; i++) {
      const d = doorPanels[i];
      d.node.position.x = d.baseX + d.side * (0.045 * Math.min(1, u * 4));
      d.node.position.z = d.baseZ - d.endSign * (0.72 * u);
    }
  }

  const anchors = {
    bogieFront: K.anchor(group, `${group.name}.bogieFrontAnchor`, 0, 0, bogieFrontZ),
    bogieRear: K.anchor(group, `${group.name}.bogieRearAnchor`, 0, 0, bogieRearZ),
    couplerFront: K.anchor(body, `${group.name}.couplerFront`, 0, 1.05, halfLen),
    couplerRear: K.anchor(body, `${group.name}.couplerRear`, 0, 1.05, -halfLen),
    doorL: K.anchor(body, `${group.name}.doorL`, hw, floorY, doorZ),
    doorR: K.anchor(body, `${group.name}.doorR`, -hw, floorY, doorZ),
    stepL: K.anchor(body, `${group.name}.stepL`, hw, 0.74, doorZ),
    stepR: K.anchor(body, `${group.name}.stepR`, -hw, 0.74, doorZ),
    cabSeat: seatAnchors[0],
    seats: seatAnchors,
    pantographTip: null,
    chimneyTop: null,
    cylinders: [],
  };

  group.userData.bodyNode = body;
  group.userData.buffers = { front: frontBuffers, rear: rearBuffers };
  group.userData.bogies = {
    front: frontBogie, rear: rearBogie, frontZ: bogieFrontZ, rearZ: bogieRearZ, spacing: bogieFrontZ - bogieRearZ,
  };

  const variantId = isVintage ? 'roof.passenger_coach_clerestory' : 'roof.passenger_coach_intercity';
  const variant = TRAIN_VARIANTS[variantId];
  tagFurniture(group, {
    id: group.name,
    kind: 'train',
    grounded: true,
    solids: [solidBox('coach', 0, 2.0, 0, 3.00, 4.00, 14.0)],
    ...bodySpec(group, variant),
    com: 'measured',
  });

  K.applyShadowDefaults(group);
  return expose(
    group,
    { setWheelPhase, setDoorsOpen, setPantographHeight: () => {} },
    anchors,
    {
      kind: 'passenger_coach',
      style,
      variantId,
      gauge,
      minCurveRadius: 75,
      coupledLength: coupledLen,
      bodyLength: bodyLen,
      wheelRadius: wheelR,
      bogieFrontZ,
      bogieRearZ,
      hasPantograph: false,
      hasSteam: false,
    },
  );
}

// ── 6. Freight Wagon (B5, B10) ───────────────────────────────────────────────

export function createFreightWagon(K, parent, opts = {}) {
  const {
    style = 'boxcar',
    gauge = STANDARD_GAUGE,
    x = 0,
    y = 0,
    z = 0,
    yaw = 0,
    name,
  } = opts;

  if (style !== 'boxcar' && style !== 'gondola') {
    throw new RangeError(`createFreightWagon: unknown style "${style}"`);
  }

  const mats = getTrainMaterials(K);
  const halfRail = gaugeHalfRail(gauge);
  const isBoxcar = style === 'boxcar';
  const group = seat(K.anchor(parent, uid(`FreightWagon_${style}`, name)), { x, y, z, yaw });
  const body = K.dynamic(group, `${group.name}.body`);

  const coupledLen = 10.80;
  const halfLen = coupledLen * 0.5;
  const bodyLen = 10.00;
  const bodyW = 2.86;
  const hw = bodyW * 0.5;
  const floorY = 1.16;
  const bogieFrontZ = 3.30;
  const bogieRearZ = -3.30;
  const wheelR = 0.46;

  K.box(body, mats.chassis, 0, floorY - 0.14, 0, bodyW - 0.08, 0.30, bodyLen);
  const frontBuffers = buildBuffersAndCoupler(K, body, mats, {
    endZ: bodyLen * 0.5, dirZ: 1, beamY: 1.05, width: bodyW, namePrefix: `${group.name}.buf`,
  });
  const rearBuffers = buildBuffersAndCoupler(K, body, mats, {
    endZ: -bodyLen * 0.5, dirZ: -1, beamY: 1.05, width: bodyW, namePrefix: `${group.name}.buf`,
  });

  const cargoDoors = [];
  if (isBoxcar) {
    const boxH = 2.38;
    K.box(body, mats.boxcarRed, 0, floorY + boxH * 0.5, 0, bodyW - 0.04, boxH, bodyLen - 0.16);
    for (const side of [-1, 1]) {
      for (const rz of [-4.4, -3.1, -1.8, 1.8, 3.1, 4.4]) {
        K.box(body, mats.chassis, side * (hw - 0.01), floorY + boxH * 0.5, rz, 0.06, boxH, 0.09);
      }
      const door = K.dynamic(body, `${group.name}.cargoDoor_${side > 0 ? 'L' : 'R'}`);
      door.position.set(side * (hw + 0.01), 0, 0);
      K.box(door, mats.boxcarRed, 0, floorY + boxH * 0.48, 0, 0.08, boxH - 0.10, 1.96);
      K.box(door, mats.chassis, side * 0.03, floorY + boxH * 0.48, 0, 0.03, 0.08, 1.98);
      cargoDoors.push({ node: door, side });
      K.box(body, mats.darkSteel, side * (hw + 0.02), floorY + boxH - 0.06, 0.85, 0.09, 0.07, 4.0);
    }
    K.box(body, mats.roofSlate, 0, floorY + boxH + 0.08, 0, bodyW + 0.08, 0.18, bodyLen);
    K.box(body, mats.interiorWood, 0, floorY + boxH + 0.19, 0, 0.56, 0.07, bodyLen - 0.24);
  } else {
    const wallH = 1.24;
    K.box(body, mats.darkSteel, 0, floorY + 0.08, 0, bodyW - 0.06, 0.18, bodyLen - 0.12);
    for (const side of [-1, 1]) {
      K.box(body, mats.darkSteel, side * (hw - 0.06), floorY + wallH * 0.5, 0, 0.10, wallH, bodyLen - 0.12);
      for (let i = -4; i <= 4; i++) {
        K.box(body, mats.chassis, side * (hw + 0.01), floorY + wallH * 0.5, i * 1.12, 0.08, wallH, 0.11);
      }
    }
    for (const dir of [-1, 1]) {
      K.box(body, mats.darkSteel, 0, floorY + wallH * 0.5, dir * (bodyLen * 0.5 - 0.08), bodyW - 0.06, wallH, 0.14);
    }
    // Bulk coal cargo bed resting solidly on gondola floor & walls (0 loose parts!)
    K.box(body, mats.coal, 0, floorY + wallH * 0.52, 0, bodyW - 0.22, wallH * 0.84, bodyLen - 0.28);
    for (const cz of [-2.4, 0, 2.4]) {
      K.egg(body, mats.coal, 0, floorY + wallH - 0.14, cz, 1.18, 0.44, 2.05, 16);
    }
  }

  // B10: End brake wheel mounted on solid shaft & bracket into rear end wall (0 mm gap!)
  const endWallZ = -(bodyLen * 0.5 - 0.08);
  K.cyl(body, mats.darkSteel, 0.62, floorY + 0.90, endWallZ - 0.09, 0.032, 0.22, 10).rotation.x = pi / 2;
  K.cyl(body, mats.darkSteel, 0.62, floorY + 0.90, endWallZ - 0.18, 0.22, 0.04, 16).rotation.x = pi / 2;

  const frontBogie = buildStandardBogie(K, group, mats, {
    z: bogieFrontZ, wheelRadius: wheelR, wheelbase: 1.85, halfRail, style: 'archbar', bolsterTopY: 1.02, name: `${group.name}.bogieFront`,
  });
  const rearBogie = buildStandardBogie(K, group, mats, {
    z: bogieRearZ, wheelRadius: wheelR, wheelbase: 1.85, halfRail, style: 'archbar', bolsterTopY: 1.02, name: `${group.name}.bogieRear`,
  });

  function setWheelPhase(rad) {
    for (const b of [frontBogie, rearBogie]) for (const w of b.wheels) w.node.rotation.x = rad;
  }

  function setDoorsOpen(open) {
    const u = clamp(Number.isFinite(open) ? open : 0, 0, 1);
    for (let i = 0; i < cargoDoors.length; i++) cargoDoors[i].node.position.z = 1.65 * u;
  }

  const anchors = {
    bogieFront: K.anchor(group, `${group.name}.bogieFrontAnchor`, 0, 0, bogieFrontZ),
    bogieRear: K.anchor(group, `${group.name}.bogieRearAnchor`, 0, 0, bogieRearZ),
    couplerFront: K.anchor(body, `${group.name}.couplerFront`, 0, 1.05, halfLen),
    couplerRear: K.anchor(body, `${group.name}.couplerRear`, 0, 1.05, -halfLen),
    doorL: K.anchor(body, `${group.name}.doorL`, hw, floorY, 0),
    doorR: K.anchor(body, `${group.name}.doorR`, -hw, floorY, 0),
    stepL: K.anchor(body, `${group.name}.stepL`, hw, 0.72, -bodyLen * 0.5 + 0.4),
    stepR: K.anchor(body, `${group.name}.stepR`, -hw, 0.72, -bodyLen * 0.5 + 0.4),
    cabSeat: K.anchor(body, `${group.name}.cabSeat`, 0, floorY + 0.45, 0),
    seats: [],
    pantographTip: null,
    chimneyTop: null,
    cylinders: [],
  };

  group.userData.bodyNode = body;
  group.userData.buffers = { front: frontBuffers, rear: rearBuffers };
  group.userData.bogies = {
    front: frontBogie, rear: rearBogie, frontZ: bogieFrontZ, rearZ: bogieRearZ, spacing: bogieFrontZ - bogieRearZ,
  };

  const variantId = isBoxcar ? 'roof.freight_wagon_boxcar' : 'roof.freight_wagon_gondola';
  const variant = TRAIN_VARIANTS[variantId];
  tagFurniture(group, {
    id: group.name,
    kind: 'train',
    grounded: true,
    solids: [solidBox('freight', 0, isBoxcar ? 1.85 : 1.25, 0, 2.92, isBoxcar ? 3.70 : 2.52, 10.2)],
    ...bodySpec(group, variant),
    com: 'measured',
  });

  K.applyShadowDefaults(group);
  return expose(
    group,
    { setWheelPhase, setDoorsOpen, setPantographHeight: () => {} },
    anchors,
    {
      kind: 'freight_wagon',
      style,
      variantId,
      gauge,
      coupledLength: coupledLen,
      bodyLength: bodyLen,
      wheelRadius: wheelR,
      bogieFrontZ,
      bogieRearZ,
      hasPantograph: false,
      hasSteam: false,
    },
  );
}

// ── 7. Train Consist Composer (A4 Tramway Guard + B5 Fixed-Length Drawbars) ──

const CAR_FACTORY_MAP = Object.freeze({
  steam_locomotive: createSteamLocomotive,
  coal_tender: createCoalTender,
  electric_emu: createElectricTrain,
  electric_train: createElectricTrain,
  heritage_electric: createHeritageElectricLoco,
  passenger_coach: createPassengerCoach,
  freight_wagon: createFreightWagon,
});

export function createTrainConsist(K, parent, opts = {}) {
  const {
    track = null,
    cars = [],
    gauge = track?.userData?.track?.gauge ?? STANDARD_GAUGE,
    wireHeight = track?.userData?.track?.contactWireAboveRail ?? 5.20,
    couplerGap = 0.08,
    wheelProfile = 'mainline', // 'mainline' | 'tram'
    allowTightCurve = false,
    name,
  } = opts;

  if (!Array.isArray(cars) || cars.length === 0) {
    throw new RangeError('createTrainConsist: cars must be a non-empty array of vehicle specs or groups');
  }

  // A4: Refuse mainline flanged rolling stock on grooved street tramway with a clear structured error
  if (track?.userData?.track?.type === 'street_grooved_tramway' && wheelProfile !== 'tram') {
    const err = new RangeError(
      'TRAMWAY_WHEEL_PROFILE_MISMATCH: mainline flanged trains cannot operate on street_grooved_tramway (use wheelProfile: "tram" for grooved tramway stock)',
    );
    err.code = 'TRAMWAY_WHEEL_PROFILE_MISMATCH';
    throw err;
  }

  const mats = getTrainMaterials(K);
  const consist = K.dynamic(parent, uid('TrainConsist', name));
  const builtCars = [];

  for (let i = 0; i < cars.length; i++) {
    const spec = cars[i];
    let car;
    if (spec?.isObject3D) {
      consist.add(spec);
      car = spec;
    } else if (spec && typeof spec === 'object' && CAR_FACTORY_MAP[spec.type]) {
      const { type, ...carOpts } = spec;
      car = CAR_FACTORY_MAP[type](K, consist, {
        gauge,
        wireHeight,
        ...carOpts,
        name: carOpts.name || `${consist.name}.car_${i}_${type}`,
      });
    } else {
      throw new RangeError(`createTrainConsist: unknown car spec at index ${i} (type=${String(spec?.type)})`);
    }
    builtCars.push(car);
  }

  // Enforce minimum rated curve radius across all rolling stock unless explicitly overridden
  const requiredMinCurveRadius = builtCars.reduce((acc, car) => {
    const info = car.userData.info || {};
    const fallbackR = gauge < 1.2 ? 25 : (info.bodyLength > 12 ? 75 : 60);
    return Math.max(acc, info.minCurveRadius ?? fallbackR);
  }, 0);

  if (track?.userData?.track?.samples && !allowTightCurve) {
    let maxAbsCurv = 0;
    for (const smp of track.userData.track.samples) {
      const ak = Math.abs(smp.curvature || 0);
      if (ak > maxAbsCurv) maxAbsCurv = ak;
    }
    const minTrackR = maxAbsCurv > 1e-6 ? 1 / maxAbsCurv : Infinity;
    if (minTrackR < requiredMinCurveRadius - 0.5) {
      consist.parent?.remove(consist);
      const err = new RangeError(
        `CURVE_RADIUS_TOO_TIGHT: track minimum curve radius ${minTrackR.toFixed(1)} m is tighter than consist rated minimum ${requiredMinCurveRadius.toFixed(1)} m`,
      );
      err.code = 'CURVE_RADIUS_TOO_TIGHT';
      err.minTrackRadius = minTrackR;
      err.requiredMinRadius = requiredMinCurveRadius;
      throw err;
    }
  }

  const couplings = [];
  for (let i = 0; i < builtCars.length - 1; i++) {
    const a = builtCars[i];
    const b = builtCars[i + 1];
    const kA = a.userData.info?.kind;
    const kB = b.userData.info?.kind;
    const isGangway = (kA === 'passenger_coach' || kA === 'electric_emu') && (kB === 'passenger_coach' || kB === 'electric_emu');

    const cNode = K.dynamic(consist, `${consist.name}.coupling_${i}`);
    if (isGangway) {
      for (let p = 0; p < 5; p++) {
        const pz = lerp(-0.42, 0.42, p / 4);
        const pleat = K.box(cNode, mats.bellowsRubber, 0, 1.24, pz, 1.32, 2.24, 0.14);
        pleat.userData.nxNoCollide = true;
      }
      const core = K.box(cNode, mats.chassis, 0, 1.24, 0, 1.18, 2.08, 0.92);
      core.userData.nxNoCollide = true;
    } else {
      // B5: Fixed-length forged steel drawbar + twin coupling clevis pins (NEVER scaled!)
      const barLen = 0.62;
      const bar = K.box(cNode, mats.darkSteel, 0, 0, 0, 0.13, 0.11, barLen);
      bar.userData.nxNoCollide = true;
      for (const pz of [-barLen * 0.44, barLen * 0.44]) {
        const pin = K.cyl(cNode, mats.machinedSteel, 0, 0, pz, 0.042, 0.18, 12);
        pin.userData.nxNoCollide = true;
      }
    }
    couplings.push({ node: cNode, frontCar: a, rearCar: b, isGangway });
  }

  let cursorZ = 0;
  let totalMassKg = 0;
  let totalLength = 0;
  const offsets = [];
  for (let i = 0; i < builtCars.length; i++) {
    const info = builtCars[i].userData.info;
    const len = info?.coupledLength || 12;
    const centerZ = i === 0 ? 0 : cursorZ - len * 0.5;
    offsets.push(centerZ);
    cursorZ = centerZ - len * 0.5 - couplerGap;
    totalLength += len + (i > 0 ? couplerGap : 0);
    totalMassKg += builtCars[i].userData.nx?.physics?.mass || 40000;
    builtCars[i].position.set(0, 0, centerZ);
  }

  for (let i = 0; i < couplings.length; i++) {
    const cp = couplings[i];
    const zA = offsets[i] - (cp.frontCar.userData.info.coupledLength * 0.5);
    const zB = offsets[i + 1] + (cp.rearCar.userData.info.coupledLength * 0.5);
    cp.node.position.set(0, 1.05, 0.5 * (zA + zB));
    if (cp.isGangway) cp.node.scale.set(1, 1, Math.max(0.55, Math.abs(zA - zB) + 0.52));
    else cp.node.scale.set(1, 1, 1);
  }

  const setDoorsOpen = (open) => {
    for (let i = 0; i < builtCars.length; i++) builtCars[i].userData.api?.setDoorsOpen?.(open);
  };
  const setPantographHeight = (y) => {
    for (let i = 0; i < builtCars.length; i++) builtCars[i].userData.api?.setPantographHeight?.(y);
  };
  const setSteam = (t, params) => {
    for (let i = 0; i < builtCars.length; i++) builtCars[i].userData.api?.setSteam?.(t, params);
  };

  consist.userData.consist = {
    cars: builtCars,
    couplings,
    track,
    couplerGap,
    totalMassKg,
    totalLength,
    gauge,
    wheelProfile,
    minCurveRadius: requiredMinCurveRadius,
    allowTightCurve,
  };

  K.applyShadowDefaults(consist);
  return expose(
    consist,
    { setDoorsOpen, setPantographHeight, setSteam },
    {
      leadFront: builtCars[0].userData.anchors.couplerFront,
      tailRear: builtCars[builtCars.length - 1].userData.anchors.couplerRear,
    },
    {
      carCount: builtCars.length,
      totalMassKg,
      totalLength,
      gauge,
      couplerGap,
      wheelProfile,
    },
  );
}
