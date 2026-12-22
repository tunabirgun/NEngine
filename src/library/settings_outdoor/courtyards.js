/**
 * Courtyard & Contemplative Garden Outdoor Era Settings:
 *   3. Ottoman / Nasrid Courtyard (`ottoman_courtyard`, ~1485 CE, Nasrid-Early Ottoman Court)
 *   4. Medieval Cloister Garden (`medieval_cloister`, ~1250 CE, 13th-c. Monastic Cloister)
 *   5. Japanese Zen Garden (`zen_garden`, ~1650 CE, Early Edo Karesansui Temple Garden)
 */

import { tagSurface } from '../../validation/spatial_tags.js';
import { seat, uid } from '../common.js';
import { composeShell } from '../arch_compose.js';
import { createArcade, createCoveredWalk, createMuqarnas, createWallBay } from '../arch_kit.js';
import { archMaterial } from '../arch/parts.js';
import { bar, block, concat, emit, softBlock, turned } from '../arch/geometry.js';
import { createDoor } from '../doors.js';
import { createWindow } from '../windows.js';
import { fitOpening } from '../openings.js';
import { createVessel } from '../vessels.js';
import { hangFixture } from '../hanging_lights.js';
import { createStoneFountain } from '../outdoor.js';
import { createBotanicalTree } from '../organics.js';
import { createClimbingVine, createFloweringShrub, createHedgeRow } from '../botanical_extended.js';
import { createDrips, createFountainWater } from '../water_elements.js';
import { createFallingLeaves } from '../weather_elements.js';
import { createRakedGravelBed, createSteppingStones, createWaterChannel, groundMaterial, waterMaterial } from '../terrain.js';
import {
  addStagingAnchor,
  buildOutdoorHarness,
  createAccentTree,
  createCurtain,
  createStoneBench,
  createStoneLantern,
  createWindowInteriorBay,
} from './common.js';

const PI = Math.PI;

// ── 3. Ottoman / Nasrid Courtyard (~1485 CE) ─────────────────────────────────

export const OTTOMAN_COURTYARD_SPEC = Object.freeze({
  key: 'ottoman_courtyard',
  label: 'Nasrid / Early Ottoman Arcaded Courtyard',
  era: [1460, 1500],
  year: 1485,
  culture: ['islamic', 'andalusi', 'ottoman'],
  style: 'nasrid',
  region: 'mediterranean',
  weatherPreset: 'fair',
  weatherFields: { wind: 2.9, toward: 48, cloud: 0.16, temperature: 25 },
  site: { sunElevation: 23, sunAzimuth: 44 },
  hueScheme: 'warm_key_cool_shadow',
  hueStrength: 'moderate',
  ev: -0.1,
  white: 5500,
  groundAlbedo: 0.30,
  skyHorizon: -0.22,
  skyHold: 0.78,
  clouds: 0.24,
  shadowSpan: 11.5,
  defaultCamera: { target: [0.15, 1.95, 0.15], azimuth: 32, elevation: 18, halfHeight: 4.35, distance: 28 },
});

/**
 * Nasrid / Early Ottoman Courtyard: L-shaped two-wing slender marble arcade (`nasrid_arcade`) with
 * carved stucco spandrels and turquoise-cobalt glazed *zellij* ceramic tilework dado panels,
 * sculpted `muqarnas` hood over a star-carved wooden portal (`door.star_pair`), recessed arched
 * upper gallery windows revealing dim vaulted interiors with translucent billowing `arcade_veil`
 * curtains, central octagonal marble `createStoneFountain({ physical: true })` driven by real
 * ballistic `createFountainWater` fed by four marble water channels (`createWaterChannel`),
 * hanging enamelled `mosque_lamp` fixtures swinging gently in the breeze, fruiting bitter-orange
 * citrus & cypress trees, climbing garden roses, and cobalt blue-and-white trade vessels.
 */
export function createOttomanCourtyardSetting(K, parent, opts = {}) {
  const name = uid('OttomanCourtyardSetting', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const bayPitch = 1.65;
  const walkDepth = 2.05;
  const arcadeTop = 3.75;
  const wallH = 4.65;

  const courtSpec = {
    prefix: `${name}.Shell`,
    setting: { era: [1460, 1500], year: 1485, culture: ['islamic', 'andalusi', 'ottoman'], style: 'nasrid', space: 'outdoor' },
    grid: { x: [walkDepth, bayPitch, bayPitch, bayPitch, bayPitch], z: [walkDepth, bayPitch, bayPitch, bayPitch], storeys: [wallH] },
    floor: [
      { type: 'flagstone', cells: [0, 0, 4, 3], size: 0.68, seed: 11 },
    ],
    parts: [
      // Back wing Nasrid marble arcade fronting the courtyard.
      {
        part: 'arcade', id: 'backArcade', style: 'nasrid', bays: 4, pitch: bayPitch, springY: 2.05, depth: 0.34,
        line: { axis: 'x', at: 1, from: 1, to: 5 },
      },
      // Left wing Nasrid marble arcade fronting the courtyard.
      {
        part: 'arcade', id: 'leftArcade', style: 'nasrid', bays: 3, pitch: bayPitch, springY: 2.05, depth: 0.34,
        line: { axis: 'z', at: 1, from: 1, to: 4 },
      },
      // Timber roof over the back arcade gallery.
      { part: 'roof', id: 'backRoof', type: 'lean_to', cells: [0, 0, 4, 0], y: arcadeTop, pitch: 0.22, eave: 0.14 },
      // Carved muqarnas hood crowning the central back portal bay.
      { part: 'muqarnas', id: 'portalMuqarnas', width: 1.55, at: { x: 1.02, z: -3.28 }, y: 2.58 },
    ],
    walls: {
      back: {
        type: 'ashlar',
        material: 'limewash',
        height: wallH,
        course: 0.56,
        block: 1.25,
        openings: [
          { id: 'mainPortal', kind: 'doorway', bay: 2, w: 1.32, h: 2.52 },
          { id: 'backWinLeft', kind: 'window', bay: 1, v: 1.15, w: 0.96, h: 1.48 },
          { id: 'backWinRight', kind: 'window', bay: 3, v: 1.15, w: 0.96, h: 1.48 },
        ],
      },
      left: {
        type: 'ashlar',
        material: 'limewash',
        height: wallH,
        course: 0.56,
        block: 1.25,
        openings: [
          { id: 'leftWinA', kind: 'window', bay: 1, v: 1.15, w: 0.96, h: 1.48 },
          { id: 'leftWinB', kind: 'window', bay: 2, v: 1.15, w: 0.96, h: 1.48 },
        ],
      },
    },
    base: { drop: 0.42 },
    walk: [[3.4, -2.45], [-2.95, -2.45], [-2.95, 2.55]],
  };

  const shell = composeShell(K, g, courtSpec, { name: `${name}.court` });
  const gx = shell.userData.info.grid.x;
  const gz = shell.userData.info.grid.z;
  const x0 = gx[0];
  const z0 = gz[0];

  // Fit period Mamluk/Andalusi star-carved wooden double door into the back portal opening.
  const portalDoor = fitOpening(K, shell, 'mainPortal', createDoor, {
    name: `${name}.starPortal`,
    variant: 'star_pair',
    swing: 'in',
  });
  portalDoor.userData.api.setOpen(0.32, 0.14);

  // Turquoise & cobalt glazed geometric ceramic *zellij* / early-Iznik tilework dado along both arcade walls.
  const tileTurq = K.mat('#2A6B74', 0.24, 0.06, { name: `${name}.tileTurquoise` });
  const tileCobalt = K.mat('#28436A', 0.22, 0.06, { name: `${name}.tileCobalt` });
  const tileGold = K.mat('#C8B48A', 0.36, 0.04, { name: `${name}.tileBorder` });
  const backW = gx[gx.length - 1] - x0;
  const leftD = gz[gz.length - 1] - z0;
  // Back wall dado bands (below window sills, stopping cleanly around portal).
  K.boxOn(g, tileTurq, -2.65, 0.02, z0 + 0.015, 2.75, 0.96, 0.024).name = `${name}.dadoBackL`;
  K.boxOn(g, tileCobalt, -2.65, 0.98, z0 + 0.018, 2.75, 0.11, 0.028).name = `${name}.dadoBackLBorder`;
  K.boxOn(g, tileTurq, 2.38, 0.02, z0 + 0.015, 3.35, 0.96, 0.024).name = `${name}.dadoBackR`;
  K.boxOn(g, tileCobalt, 2.38, 0.98, z0 + 0.018, 3.35, 0.11, 0.028).name = `${name}.dadoBackRBorder`;
  K.boxOn(g, tileGold, 0, 1.09, z0 + 0.018, backW - 0.1, 0.04, 0.024).name = `${name}.dadoBackTrim`;
  // Left wall dado bands.
  K.boxOn(g, tileTurq, x0 + 0.015, 0.02, 0.0, 0.024, 0.96, leftD - 0.12).name = `${name}.dadoLeft`;
  K.boxOn(g, tileCobalt, x0 + 0.018, 0.98, 0.0, 0.028, 0.11, leftD - 0.12).name = `${name}.dadoLeftBorder`;

  const windTrees = [];
  const drapes = [];
  const hangingLights = [];
  const waterElements = [];

  // ── Recessed see-through interior rooms + wind-driven curtains behind every arcade window ──
  const winOpenings = [
    { op: shell.userData.info.backOpenings.find((o) => o.id.endsWith('.backWinLeft')), side: 'back', seed: 11 },
    { op: shell.userData.info.backOpenings.find((o) => o.id.endsWith('.backWinRight')), side: 'back', seed: 17 },
    { op: shell.userData.info.leftOpenings.find((o) => o.id.endsWith('.leftWinA')), side: 'left', seed: 23 },
    { op: shell.userData.info.leftOpenings.find((o) => o.id.endsWith('.leftWinB')), side: 'left', seed: 31 },
  ];
  for (const w of winOpenings) {
    if (!w.op) continue;
    const isBack = w.side === 'back';
    const bay = createWindowInteriorBay(K, g, {
      name: `${name}.win.${w.seed}`,
      x: isBack ? w.op.u : x0 - 0.02,
      y: w.op.v,
      z: isBack ? z0 - 0.02 : -w.op.u,
      yaw: isBack ? 0 : PI / 2,
      width: w.op.w - 0.04,
      height: w.op.h - 0.04,
      depth: 1.15,
      interior: 'alcove',
      curtainStyle: 'arcade_veil',
      curtainColor: w.seed % 2 ? '#DFD5C0' : '#D4C7AD',
      curtainOpen: 0.42,
      windExposure: 0.72,
      lit: 0.58,
      mullions: [2, 3],
      frameMaterial: 'walnut',
      sillMaterial: 'statuary',
      glassOpacity: 0.14,
      arched: true,
      seed: w.seed,
    });
    drapes.push(bay);
  }

  // Translucent breeze-blown silk hangings tucked cleanly under the back arcade arches.
  const veilA = createCurtain(K, g, {
    name: `${name}.arcadeVeilBackA`,
    style: 'arcade_veil',
    color: '#E0D6C3',
    width: 1.38,
    height: 2.28,
    openShare: 0.56,
    windExposure: 0.92,
    x: -1.46,
    y: 0.02,
    z: gz[1] - 0.18,
    seed: 41,
  });
  const veilB = createCurtain(K, g, {
    name: `${name}.arcadeVeilLeft`,
    style: 'arcade_veil',
    color: '#DFD2BA',
    width: 1.36,
    height: 2.28,
    openShare: 0.54,
    windExposure: 0.92,
    x: gx[1] - 0.20,
    y: 0.02,
    z: 1.65,
    yaw: PI / 2,
    seed: 53,
  });
  drapes.push(veilA, veilB);

  // ── Hanging Enamelled Mosque Lamps under the Roofed Back Arcade Wing (1250..1500) ──
  const lampCoords = [
    [-1.46, gz[0] + 1.05],
    [0.20, gz[0] + 1.05],
    [1.84, gz[0] + 1.05],
  ];
  for (let i = 0; i < lampCoords.length; i++) {
    const [lx, lz] = lampCoords[i];
    const fixture = hangFixture(K, g, {
      name: `${name}.mosqueLamp.${i}`,
      variant: 'mosque_lamp',
      ceilingY: arcadeTop - 0.05,
      floorY: 0,
      over: 'walkway',
      x: lx,
      z: lz,
      priority: 2,
    });
    fixture.userData.api.setLit(1);
    hangingLights.push({ fixture, windScale: 0.72, gust: 0.03 });
  }

  // ── Central Marble Octagonal Fountain with Real Dispersion Ripples & Ballistic Water + Four Rills ──
  const cx = 1.15;
  const cz = 0.88;
  const fountain = createStoneFountain(K, g, {
    name: `${name}.centralFountain`,
    shape: 'octagonal',
    radius: 0.98,
    basinHeight: 0.54,
    tierHeight: 1.42,
    x: cx,
    z: cz,
    physical: true,
    waterColor: '#25525E',
    materials: { stone: archMaterial(K, 'statuary'), sandstone: archMaterial(K, 'limestone') },
    seed: 14,
  });
  const fountainWater = createFountainWater(K, fountain, { jetHeight: 0.42, nozzles: 4, sheet: true, seed: 14 });
  waterElements.push({ fountain, element: fountainWater, opts: { flow: 1 } });

  // Four marble courtyard water channels radiating symmetrically from the central basin (Lions Court grammar).
  createWaterChannel(K, g, { name: `${name}.rillWest`, length: 1.55, x: cx - 1.82, z: cz, material: 'statuary' });
  createWaterChannel(K, g, { name: `${name}.rillEast`, length: 1.55, x: cx + 1.82, z: cz, material: 'statuary' });
  createWaterChannel(K, g, { name: `${name}.rillNorth`, length: 1.42, x: cx, z: cz - 1.75, yaw: PI / 2, material: 'statuary' });
  createWaterChannel(K, g, { name: `${name}.rillSouth`, length: 1.38, x: cx, z: cz + 1.72, yaw: PI / 2, material: 'statuary' });

  // ── Courtyard Orange (Citrus) & Cypress Trees, Roses, Marble Benches & Blue-and-White Vessels ──
  const orangeA = createAccentTree(K, g, { name: `${name}.orangeNW`, variant: 'citrus', x: -0.78, z: -0.58, height: 2.75, spread: 0.96, planter: true, seed: 5 });
  const orangeB = createAccentTree(K, g, { name: `${name}.orangeSE`, variant: 'citrus', x: 3.15, z: 2.38, height: 2.65, spread: 0.92, planter: true, seed: 11 });
  const cypressA = createBotanicalTree(K, g, { name: `${name}.cypressNE`, species: 'cypress', x: 3.25, z: -0.58, height: 3.95, spread: 0.72, planter: true, seed: 7 });
  const cypressB = createBotanicalTree(K, g, { name: `${name}.cypressSW`, species: 'cypress', x: -0.72, z: 2.42, height: 3.65, spread: 0.68, planter: true, seed: 13 });
  windTrees.push(orangeA, orangeB, cypressA, cypressB);

  const roseA = createFloweringShrub(K, g, { name: `${name}.roseA`, variant: 'rose', potted: true, vessel: 'ceramic', x: 2.65, z: -0.25, height: 0.65, spread: 0.48, seed: 3 });
  const roseB = createFloweringShrub(K, g, { name: `${name}.roseB`, variant: 'rose', potted: true, vessel: 'ceramic', x: 0.18, z: 2.48, height: 0.62, spread: 0.45, seed: 9 });
  windTrees.push(roseA, roseB);

  // Carved marble courtyard benches & museum-measured cobalt blue-and-white trade vessels (1320..1650).
  createStoneBench(K, g, { name: `${name}.benchBack`, x: 2.85, z: z0 + 0.56, width: 1.52, depth: 0.46, height: 0.44, material: 'statuary' });
  createStoneBench(K, g, { name: `${name}.benchLeft`, x: x0 + 0.56, z: -0.45, yaw: PI / 2, width: 1.52, depth: 0.46, height: 0.44, material: 'statuary' });

  createVessel(K, g, { name: `${name}.meipingA`, variant: 'meiping_yuan', x: -0.92, y: 0, z: z0 + 0.34 });
  createVessel(K, g, { name: `${name}.albarelloA`, variant: 'albarello_maiolica', x: 1.92, y: 0, z: z0 + 0.34 });
  createVessel(K, g, { name: `${name}.meipingB`, variant: 'meiping_yuan', x: x0 + 0.34, y: 0, z: 2.15 });

  const staging = {};
  addStagingAnchor(K, g, staging, 'arcadeWalkNorth', { x: 0.25, y: 0, z: z0 + 1.05, yaw: 0, role: 'walkway' });
  addStagingAnchor(K, g, staging, 'arcadeWalkWest', { x: x0 + 1.05, y: 0, z: 0.95, yaw: PI / 2, role: 'walkway' });
  addStagingAnchor(K, g, staging, 'fountainHero', { x: cx - 0.15, y: 0, z: cz + 1.55, yaw: -PI, role: 'hero' });
  addStagingAnchor(K, g, staging, 'benchBackSeat', { x: 2.85, y: 0, z: z0 + 0.60, yaw: 0, role: 'seat', seatY: 0.44 });
  addStagingAnchor(K, g, staging, 'benchLeftSeat', { x: x0 + 0.60, y: 0, z: -0.45, yaw: PI / 2, role: 'seat', seatY: 0.44 });

  return buildOutdoorHarness(K, g, {
    spec: OTTOMAN_COURTYARD_SPEC,
    heightAt: () => 0,
    staging,
    drivers: { windTrees, drapes, hangingLights, waterElements },
    extraVariants: [
      ...shell.userData.info.setting.variants,
      'door.star_pair',
      'chandelier.mosque_lamp',
      'vessel.meiping_yuan',
      'vessel.albarello_maiolica',
    ],
  });
}

// ── 4. Medieval Cloister Garden (~1250 CE) ───────────────────────────────────

export const MEDIEVAL_CLOISTER_SPEC = Object.freeze({
  key: 'medieval_cloister',
  label: 'Medieval Monastic Cloister Garden',
  era: [1180, 1200],
  year: 1200,
  culture: ['western_european', 'english', 'french'],
  style: 'romanesque',
  region: 'europe',
  weatherPreset: 'fair',
  weatherFields: { wind: 2.6, toward: -42, cloud: 0.34, temperature: 16 },
  site: { sunElevation: 24, sunAzimuth: -50 },
  hueScheme: 'analogous',
  hueStrength: 'restrained',
  ev: -0.05,
  white: 5600,
  groundAlbedo: 0.22,
  skyHorizon: -0.20,
  skyHold: 0.74,
  clouds: 0.38,
  shadowSpan: 11.5,
  defaultCamera: { target: [0.20, 1.95, 0.25], azimuth: 32, elevation: 18, halfHeight: 4.35, distance: 28 },
});

/**
 * 13th-century Monastic Cloister Garden: L-shaped Romanesque-Early Gothic covered cloister walk
 * (`createCoveredWalk({ style: 'cloister' })`) with paired colonnettes on stone dwarf walls and
 * exposed oak lean-to rafters, ashlar chapter-house rear wall with stained-glass `window.lancet`
 * openings & recessed arched chapter doorway showing a dim candlelit scriptorium interior framed
 * by a heavy wool `tapestry_portiere` curtain, enclosing a quadripartite herb garth with stone
 * curbs, boxwood hedges, lavender & cloister roses, climbing wall ivy, carved stone benches, and
 * a central octagonal carved stone wellhead beneath a timber well-roof.
 */
export function createMedievalCloisterSetting(K, parent, opts = {}) {
  const name = uid('MedievalCloisterSetting', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const walkW = 2.15;
  const garthX = 5.4;
  const garthZ = 5.1;
  const wallH = 4.55;

  const cloisterSpec = {
    prefix: `${name}.Shell`,
    setting: { era: [1180, 1200], year: 1200, culture: ['western_european'], style: 'romanesque', space: 'outdoor' },
    grid: { x: [walkW, garthX / 3, garthX / 3, garthX / 3], z: [walkW, garthZ / 3, garthZ / 3, garthZ / 3], storeys: [wallH] },
    floor: [
      { type: 'flagstone', cells: [0, 0, 3, 0], size: 0.65, seed: 5 },
      { type: 'flagstone', cells: [0, 1, 0, 3], size: 0.65, seed: 9 },
      { type: 'earth', cells: [1, 1, 3, 3], seed: 13 },
    ],
    parts: [
      {
        part: 'coveredWalk', id: 'backWalk', style: 'cloister', bays: 3, pitch: garthX / 3, depth: walkW,
        line: { axis: 'x', at: 0, from: 1, to: 4, offset: walkW / 2 }, section: 'stage',
      },
      {
        part: 'coveredWalk', id: 'leftWalk', style: 'cloister', bays: 3, pitch: garthZ / 3, depth: walkW,
        line: { axis: 'z', at: 0, from: 1, to: 4, offset: walkW / 2 }, section: 'stage',
      },
    ],
    walls: {
      back: {
        type: 'ashlar',
        height: wallH,
        thickness: 0.42,
        course: 0.44,
        block: 1.05,
        material: 'limestone',
        openings: [
          { id: 'chapterDoor', kind: 'doorway', bay: 1, w: 1.18, h: 2.42, profile: 'equilateral' },
          { id: 'lancetA', kind: 'window', bay: 2, u: -0.35, v: 1.35, w: 0.56, h: 2.15, profile: 'lancet' },
          { id: 'lancetB', kind: 'window', bay: 3, u: 0.0, v: 1.35, w: 0.56, h: 2.15, profile: 'lancet' },
        ],
      },
      left: {
        type: 'ashlar',
        height: wallH,
        thickness: 0.42,
        course: 0.44,
        block: 1.05,
        material: 'limestone',
        openings: [
          { id: 'leftLancetA', kind: 'window', bay: 1, v: 1.35, w: 0.56, h: 2.15, profile: 'lancet' },
          { id: 'leftLancetB', kind: 'window', bay: 2, v: 1.35, w: 0.56, h: 2.15, profile: 'lancet' },
        ],
      },
    },
    base: { drop: 0.42 },
    walk: [[3.2, -2.55], [-2.75, -2.55], [-2.75, 2.55]],
  };

  const shell = composeShell(K, g, cloisterSpec, { name: `${name}.cloister` });
  const gx = shell.userData.info.grid.x;
  const gz = shell.userData.info.grid.z;
  const x0 = gx[0];
  const z0 = gz[0];

  // Fit period stained-glass lancets (1180..1300) into the chapter-house walls.
  for (const id of ['lancetA', 'lancetB', 'leftLancetA', 'leftLancetB']) {
    const win = fitOpening(K, shell, id, createWindow, { name: `${name}.${id}`, variant: 'lancet' });
    win.userData.api.setDaylight?.(0.62);
  }

  // Recessed candlelit chapter-house / scriptorium interior + heavy medieval wool portiere drape.
  const doorOp = shell.userData.info.backOpenings.find((o) => o.id.endsWith('.chapterDoor'));
  const windTrees = [];
  const drapes = [];
  const hangingLights = [];

  const chapterInterior = createWindowInteriorBay(K, g, {
    name: `${name}.chapterScriptorium`,
    x: doorOp ? doorOp.u : -0.78,
    y: 0,
    z: z0 - 0.04,
    width: 1.14,
    height: 2.34,
    depth: 1.35,
    interior: 'scriptorium',
    curtainStyle: 'tapestry_portiere',
    curtainColor: '#4B5749',
    curtainOpen: 0.54,
    windExposure: 0.65,
    lit: 0.62,
    mullions: [1, 1],
    frameMaterial: 'oak',
    sillMaterial: 'limestone',
    glassOpacity: 0.02,
    seed: 17,
  });
  drapes.push(chapterInterior);

  // Medieval timber cross-beam candle chandelier hanging in the covered cloister corner bay (1000..1650).
  const cloisterLamp = hangFixture(K, g, {
    name: `${name}.cloisterCrossBeam`,
    variant: 'cross_beam',
    ceilingY: 3.15,
    floorY: 0,
    over: 'walkway',
    x: x0 + walkW * 0.52,
    z: z0 + walkW * 0.52,
    priority: 1,
  });
  cloisterLamp.userData.api.setLit(0.85);
  hangingLights.push({ fixture: cloisterLamp, windScale: 0.45, gust: 0.018 });

  // ── Quadripartite Monastic Herb Garden (Garth) ──
  const gcx = (gx[1] + gx[4]) / 2;
  const gcz = (gz[1] + gz[4]) / 2;
  const gw = gx[4] - gx[1];
  const gd = gz[4] - gz[1];

  // Cross-axial flagstone garden paths meeting at the central stone wellhead plaza.
  const stoneMat = archMaterial(K, 'limestone');
  emit(K, g, stoneMat, concat(
    softBlock(gx[1], gx[4], 0, 0.05, gcz - 0.46, gcz + 0.46, 0.01),
    softBlock(gcx - 0.46, gcx + 0.46, 0, 0.052, gz[1], gz[4], 0.01),
    turned([[1.12, 0], [1.12, 0.06]], 8, gcx, gcz),
  ), { name: `${name}.garthPaths` });

  // Four raised stone-curbed herb & medicinal rose quadrants.
  const quadW = gw / 2 - 0.66;
  const quadD = gd / 2 - 0.66;
  const quads = [
    [gcx - 0.56 - quadW / 2, gcz - 0.56 - quadD / 2, 'lavender'],
    [gcx + 0.56 + quadW / 2, gcz - 0.56 - quadD / 2, 'rose'],
    [gcx - 0.56 - quadW / 2, gcz + 0.56 + quadD / 2, 'rose'],
    [gcx + 0.56 + quadW / 2, gcz + 0.56 + quadD / 2, 'lavender'],
  ];
  for (let i = 0; i < quads.length; i++) {
    const [qx, qz, flower] = quads[i];
    emit(K, g, stoneMat, concat(
      softBlock(qx - quadW / 2, qx + quadW / 2, 0, 0.22, qz - quadD / 2, qz - quadD / 2 + 0.11, 0.01),
      softBlock(qx - quadW / 2, qx + quadW / 2, 0, 0.22, qz + quadD / 2 - 0.11, qz + quadD / 2, 0.01),
      softBlock(qx - quadW / 2, qx - quadW / 2 + 0.11, 0, 0.22, qz - quadD / 2 + 0.112, qz + quadD / 2 - 0.112, 0.01),
      softBlock(qx + quadW / 2 - 0.11, qx + quadW / 2, 0, 0.22, qz - quadD / 2 + 0.112, qz + quadD / 2 - 0.112, 0.01),
    ), { name: `${name}.bedCurb.${i}` });
    K.boxOn(g, groundMaterial(K, 'loam'), qx, 0.02, qz, quadW - 0.24, 0.17, quadD - 0.24).name = `${name}.bedSoil.${i}`;
    tagSurface(g, {
      id: `${name}.bedTop.${i}`,
      type: 'floor',
      topY: 0.19,
      rect: { minX: qx - quadW / 2 + 0.12, maxX: qx + quadW / 2 - 0.12, minZ: qz - quadD / 2 + 0.12, maxZ: qz + quadD / 2 - 0.12 },
    });

    // Lush monastic herb bed: 4 varied medicinal shrubs & roses per quadrant.
    const bedSpots = [
      [-0.24, -0.18, flower, 0.62, 0.46],
      [0.24, 0.18, flower === 'rose' ? 'hydrangea' : 'lavender', 0.56, 0.44],
      [-0.22, 0.20, 'lavender', 0.48, 0.38],
      [0.22, -0.18, 'rose', 0.52, 0.40],
    ];
    for (let j = 0; j < bedSpots.length; j++) {
      const [ox, oz, v, hh, sp] = bedSpots[j];
      const sh = createFloweringShrub(K, g, {
        name: `${name}.herb.${i}.${j}`,
        variant: v,
        potted: false,
        x: qx + quadW * ox,
        y: 0.19,
        z: qz + quadD * oz,
        height: hh,
        spread: sp,
        seed: 10 + i * 11 + j * 3,
      });
      windTrees.push(sh);
    }
  }

  // Neat clipped boxwood garden hedges framing the far open corner of the garth.
  const hedgeA = createHedgeRow(K, g, { name: `${name}.boxHedgeA`, x: gcx + 1.55, z: gz[4] - 0.28, length: 2.15, height: 0.62, depth: 0.36, plinth: false, seed: 3 });
  windTrees.push(hedgeA);

  // Climbing ivy vines softening the sunlit cloister wall well clear of the bench.
  const vine = createClimbingVine(K, g, { name: `${name}.cloisterIvy`, x: x0 + 0.14, y: 0, z: gz[3] + 0.72, yaw: PI / 2, width: 1.15, height: 2.45, seed: 7 });
  windTrees.push(vine);

  // ── Central Carved Octagonal Stone Wellhead & Timber Well-Roof ──
  const well = K.anchor(g, `${name}.wellhead`, gcx, 0.05, gcz);
  emit(K, well, stoneMat, concat(
    turned([[0.76, 0], [0.78, 0.09], [0.68, 0.12], [0.66, 0.72], [0.74, 0.78], [0.74, 0.86], [0.54, 0.86], [0.54, 0.14], [0.02, 0.14]], 8),
  ), { name: `${name}.wellhead.stone`, crease: 0.45 });
  // Dark still well water surface inside the basin.
  emit(K, well, waterMaterial(K), turned([[0.02, 0.54], [0.53, 0.54], [0.53, 0.62], [0.02, 0.62]], 16), { name: `${name}.wellhead.water` });
  // Twin oak well-posts, crossbeam, iron crank axle & pitched shingle well-roof.
  const oak = K.m.oak;
  emit(K, well, oak, concat(
    softBlock(-0.62, -0.50, 0.84, 2.02, -0.06, 0.06, 0.008),
    softBlock(0.50, 0.62, 0.84, 2.02, -0.06, 0.06, 0.008),
    softBlock(-0.74, 0.74, 1.98, 2.12, -0.09, 0.09, 0.01),
    // Two sloped timber roof planes
    softBlock(-0.82, 0.82, 2.12, 2.24, -0.58, 0.58, 0.015),
    softBlock(-0.76, 0.76, 2.242, 2.46, -0.36, 0.36, 0.015),
    softBlock(-0.78, 0.78, 2.462, 2.58, -0.14, 0.14, 0.012),
  ), { name: `${name}.wellhead.timber` });
  emit(K, well, K.m.castIron, bar([-0.52, 1.56, 0], [0.52, 1.56, 0], 0.024, 10), { name: `${name}.wellhead.axle` });
  emit(K, well, groundMaterial(K, 'hemp'), concat(
    turned([[0.075, 1.48], [0.075, 1.64]], 14, 0, 0),
    bar([0, 1.54, 0], [0, 0.88, 0], 0.012, 8),
  ), { name: `${name}.wellhead.rope` });

  // Carved stone cloister benches tucked inside the quiet shaded arcades + period Longquan vessel (1200..1300).
  createStoneBench(K, g, { name: `${name}.cloisterBenchBack`, x: 1.55, z: z0 + 0.52, width: 1.55, depth: 0.44, height: 0.44, material: 'limestone' });
  createStoneBench(K, g, { name: `${name}.cloisterBenchLeft`, x: x0 + 0.52, z: 0.95, yaw: PI / 2, width: 1.55, depth: 0.44, height: 0.44, material: 'limestone' });
  createVessel(K, g, { name: `${name}.apothecaryVase`, variant: 'mallet_longquan', x: 2.58, y: 0, z: z0 + 0.55 });

  const staging = {};
  addStagingAnchor(K, g, staging, 'cloisterWalkNorth', { x: 0.65, y: 0, z: z0 + 1.15, yaw: -PI / 2, role: 'walkway' });
  addStagingAnchor(K, g, staging, 'cloisterWalkWest', { x: x0 + 1.15, y: 0, z: 0.95, yaw: 0, role: 'walkway' });
  addStagingAnchor(K, g, staging, 'wellheadHero', { x: gcx + 0.92, y: 0.05, z: gcz + 0.15, yaw: -PI / 2, role: 'hero' });
  addStagingAnchor(K, g, staging, 'benchBackSeat', { x: 1.55, y: 0, z: z0 + 0.56, yaw: 0, role: 'seat', seatY: 0.44 });
  addStagingAnchor(K, g, staging, 'benchLeftSeat', { x: x0 + 0.56, y: 0, z: 0.95, yaw: PI / 2, role: 'seat', seatY: 0.44 });

  return buildOutdoorHarness(K, g, {
    spec: MEDIEVAL_CLOISTER_SPEC,
    heightAt: () => 0,
    staging,
    drivers: { windTrees, drapes, hangingLights },
    extraVariants: [
      ...shell.userData.info.setting.variants,
      'window.lancet',
      'chandelier.cross_beam',
      'vessel.mallet_longquan',
    ],
  });
}

// ── 5. Japanese Zen Garden (Karesansui, ~1650 CE) ────────────────────────────

export const ZEN_GARDEN_SPEC = Object.freeze({
  key: 'zen_garden',
  label: 'Japanese Zen Garden (Karesansui)',
  era: [1600, 1750],
  year: 1650,
  culture: ['japanese'],
  style: 'karesansui',
  region: 'kyoto',
  weatherPreset: 'clear',
  weatherFields: { wind: 2.8, toward: 56, cloud: 0.18, temperature: 17 },
  site: { sunElevation: 19, sunAzimuth: 58 },
  hueScheme: 'analogous',
  hueStrength: 'restrained',
  ev: -0.05,
  white: 5500,
  groundAlbedo: 0.26,
  skyHorizon: -0.22,
  skyHold: 0.78,
  clouds: 0.24,
  shadowSpan: 11.4,
  defaultCamera: { target: [0.15, 1.98, 0.20], azimuth: 32, elevation: 18, halfHeight: 4.55, distance: 27 },
});

/**
 * Edo-period Kyoto Zen Temple Garden (*Karesansui*): sculpted 3D raked gravel wave field
 * (`createRakedGravelBed`) swirling around three moss-collared granite boulder islands, L-corner
 * raised temple veranda (`engawa`) with warm `tatami` interior visible through open `shoji`
 * screens and swaying split indigo *noren* curtain (`noren_split`), earthen plastered temple garden
 * wall (*tsukijibei*) with curved clay tile coping, carved granite *tōrō* stone lantern with live
 * wind-flickered oil flame, quiet bamboo *tsukubai* water basin with dripping water (`createDrips`),
 * stepping stones, Japanese autumn maple & gnarled pine swaying in `wind_field`, and fluttering
 * falling autumn maple leaves (`createFallingLeaves`).
 */
export function createZenGardenSetting(K, parent, opts = {}) {
  const name = uid('ZenGardenSetting', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const deckY = 0.46;
  const matShort = 0.91;
  const templeSpec = {
    prefix: `${name}.Pavilion`,
    setting: { era: [1600, 1750], year: 1650, culture: ['japanese'], style: 'shoin', space: 'outdoor' },
    module: matShort,
    grid: { x: [3, 1.05], z: [3, 1.05], storeys: [2.42] },
    floor: { type: 'tatami', mats: 4.5, cells: [0, 0, 0, 0] },
    wells: [
      { cells: [1, 0, 1, 1], y: -deckY, floor: { type: 'earth' } },
      { cells: [0, 1, 0, 1], y: -deckY, floor: { type: 'earth' } },
    ],
    base: { drop: 0.56 },
    parts: [
      { part: 'screenBay', id: 'shojiRight', type: 'shoji', line: { axis: 'z', at: 1, from: 0, to: 1 }, open: 0.74, transom: 'lattice' },
      { part: 'screenBay', id: 'shojiFront', type: 'shoji', line: { axis: 'x', at: 1, from: 0, to: 1 }, open: 0.68, transom: 'lattice' },
      { part: 'engawa', id: 'engawaFront', line: { axis: 'x', at: 1, from: 0, to: 1, offset: 0.48 }, depth: 0.94, deckY, height: 2.15, y: -deckY, section: 'stage' },
      { part: 'engawa', id: 'engawaRight', line: { axis: 'z', at: 1, from: 0, to: 1, offset: 0.48 }, depth: 0.94, deckY, height: 2.15, y: -deckY, eaves: false },
      { part: 'balustrade', id: 'railBack', style: 'japanese', length: 2.55, at: { x: -0.45, z: 0.92 }, y: 0 },
      { part: 'roof', id: 'templeRoof', type: 'curved_eave', cells: [0, 0, 0, 0], y: 2.42, section: 'full' },
    ],
    walls: {
      back: {
        type: 'post_plaster',
        height: 2.42,
        openings: [{ id: 'tokonoma', kind: 'niche', bay: 0, v: 0.14, w: 1.48, h: 1.88, recessDepth: 0.42 }],
      },
      left: { type: 'post_plaster', height: 2.42 },
    },
    walk: [[-0.65, -0.45], [-0.15, -0.45]],
  };

  // Position the temple pavilion in the back-left corner, lifted by `deckY` so its garden well sits at y = 0.
  const pavilion = composeShell(K, g, templeSpec, { name: `${name}.pavilion`, x: -2.85, y: deckY, z: -1.85 });
  // The Zen garden spans outside the corner tea pavilion, so clear the pavilion's local room enclosure bound.
  if (pavilion.userData.nx?.enclosures) pavilion.userData.nx.enclosures.length = 0;

  // Warm interior tokonoma backdrop scroll & glowing paper andon inside the open shoji pavilion.
  const windTrees = [];
  const drapes = [];
  const draughtEmitters = [];
  const waterElements = [];
  const weatherElements = [];

  const interiorToko = createWindowInteriorBay(K, g, {
    name: `${name}.tokonomaInterior`,
    x: -3.32,
    y: deckY + 0.16,
    z: -3.65,
    width: 1.38,
    height: 1.80,
    depth: 0.65,
    interior: 'tatami',
    curtainStyle: null,
    lit: 0.48,
    mullions: [1, 1],
    frameMaterial: 'oak',
    sillMaterial: 'cypress',
    glassOpacity: 0.01,
    seed: 5,
  });

  // Traditional split-panel indigo hemp *noren* hanging along the open shoji-to-engawa passage.
  const noren = createCurtain(K, g, {
    name: `${name}.noren`,
    style: 'noren_split',
    color: '#31445A',
    width: 1.42,
    height: 1.98,
    dropFrac: 0.38,
    panels: 3,
    windExposure: 0.92,
    x: -1.48,
    y: deckY,
    z: -1.85,
    yaw: PI / 2,
    seed: 19,
  });
  drapes.push(noren);

  // ── Main Karesansui Raked Gravel Sea & Mossy Sculptural Boulders ──
  const gravel = createRakedGravelBed(K, g, {
    name: `${name}.karesansui`,
    x: 1.25,
    y: 0,
    z: 0.72,
    width: 6.4,
    depth: 5.2,
    step: 0.075,
    ridgePitch: 0.165,
    ridgeAmp: 0.016,
    bottom: -0.40,
    seed: 11,
  });

  // Ground apron under the front-left stepping stone & tsukubai entry margin so plinth silhouette is crisp.
  K.boxOn(g, K.m.plinthSlab, -3.28, -0.40, 1.65, 2.75, 0.34, 3.65).name = `${name}.apronPlinth`;
  K.boxOn(g, groundMaterial(K, 'moss'), -3.28, -0.06, 1.65, 2.75, 0.08, 3.65).name = `${name}.mossMargin`;
  tagSurface(g, {
    id: `${name}.mossWalk`,
    type: 'floor',
    topY: 0.02,
    rect: { minX: -4.6, maxX: -1.95, minZ: -0.1, maxZ: 3.4 },
  });

  // Low Kyoto earthen plaster garden wall (tsukijibei) with dark grey tile coping along the back-right edge.
  const gardenWall = createWallBay(K, g, {
    name: `${name}.tsukijibei`,
    type: 'rammed_earth',
    material: 'earthPlaster',
    width: 5.55,
    height: 1.72,
    thickness: 0.34,
    x: 1.65,
    y: 0,
    z: -2.05,
    seed: 7,
  });
  // Sloped dark ceramic tile coping crowning the tsukijibei wall.
  emit(K, g, archMaterial(K, 'greyTile'), concat(
    softBlock(-1.18, 4.48, 1.70, 1.84, -2.56, -1.88, 0.014),
    softBlock(-1.16, 4.46, 1.842, 1.98, -2.40, -2.04, 0.014),
  ), { name: `${name}.wallCoping` });

  // ── Traditional Granite Stone Lantern (Tōrō) & Bamboo Water Basin (Tsukubai) ──
  const lantern = createStoneLantern(K, g, {
    name: `${name}.toroLantern`,
    x: -2.55,
    y: 0.02,
    z: 1.85,
    height: 1.48,
    lit: 0.92,
  });
  if (lantern.userData.info?.emitter) {
    draughtEmitters.push({ emitter: lantern.userData.info.emitter, opts: { heatReleaseKw: 0.06, shelter: 0.35 } });
  }

  // Quiet granite *tsukubai* water basin with bamboo spout (*kakei*) & live dripping water drops!
  const tsX = -3.72;
  const tsZ = 0.85;
  const tsukubai = K.anchor(g, `${name}.tsukubai`, tsX, 0.02, tsZ);
  emit(K, tsukubai, groundMaterial(K, 'granite'), turned([
    [0.34, 0], [0.36, 0.14], [0.33, 0.44], [0.35, 0.48], [0.24, 0.48], [0.22, 0.24], [0.02, 0.24],
  ], 14), { name: `${name}.tsukubai.basin` });
  emit(K, tsukubai, waterMaterial(K), turned([[0.02, 0.36], [0.225, 0.36], [0.225, 0.42], [0.02, 0.42]], 14), { name: `${name}.tsukubai.water` });
  // Bamboo post & tilted water spout (kakei).
  const bambooMat = groundMaterial(K, 'turf');
  emit(K, tsukubai, bambooMat, concat(
    turned([[0.036, 0], [0.034, 0.72]], 10, -0.34, 0),
    bar([-0.34, 0.66, 0], [0.02, 0.57, 0], 0.022, 10),
  ), { name: `${name}.tsukubai.bamboo` });

  const drips = createDrips(K, g, {
    name: `${name}.tsukubaiDrips`,
    points: [[tsX + 0.02, 0.56, tsZ]],
    floorY: 0.43,
    interval: 1.35,
    seed: 12,
  });
  waterElements.push({ element: drips, opts: { rate: 1 } });

  // Dressed granite stepping stones leading from the front garden margin to the engawa veranda.
  createSteppingStones(K, g, {
    name: `${name}.steppingStones`,
    stones: [[-3.45, 2.88], [-3.22, 2.12], [-3.35, 1.38], [-3.05, 0.65], [-2.75, 0.05]],
    heightAt: () => 0.02,
    radius: 0.27,
    thickness: 0.055,
    material: 'granite',
    seed: 9,
  });

  // ── Sculpted Autumn Japanese Maple Overhanging the Tsukijibei Wall & Mountain Pine + Falling Leaves ──
  const maple = createAccentTree(K, g, {
    name: `${name}.japaneseMaple`,
    variant: 'maple',
    x: 2.85,
    y: 0.02,
    z: -2.65,
    height: 3.65,
    spread: 1.55,
    planter: false,
    seed: 7,
  });
  const pine = createBotanicalTree(K, g, {
    name: `${name}.gardenPine`,
    species: 'olive',
    x: -4.15,
    y: 0.02,
    z: 2.35,
    height: 3.25,
    spread: 1.25,
    planter: false,
    seed: 21,
  });
  windTrees.push(maple, pine);

  const leaves = createFallingLeaves(K, g, {
    name: `${name}.mapleLeaves`,
    area: { minX: -1.8, maxX: 4.2, minZ: -1.8, maxZ: 3.1 },
    source: { x: 2.95, y: 3.05, z: -2.35, radius: 1.25 },
    count: 24,
    groundY: 0.02,
    colors: ['#B84B2A', '#CF6C34', '#8F3522'],
    seed: 15,
  });
  weatherElements.push({
    update(t, { wind }) {
      leaves.userData.api.update(t, { amount: 0.85, wind });
    },
  });

  const heightAt = (x, z) => {
    if (x <= -1.05 && z <= 0.05) return deckY;
    if (x >= -1.95 && x <= 4.45 && z >= -1.88 && z <= 3.32) {
      const gh = gravel.userData.api.heightAt(x - 1.25, z - 0.72);
      if (Number.isFinite(gh)) return gh;
    }
    return 0.02;
  };

  const staging = {};
  addStagingAnchor(K, g, staging, 'engawaContemplation', { x: -2.65, y: deckY, z: -0.42, yaw: 0.45, role: 'hero' });
  addStagingAnchor(K, g, staging, 'engawaSideSeat', { x: -1.42, y: deckY, z: -1.15, yaw: 1.15, role: 'seat', seatY: deckY });
  addStagingAnchor(K, g, staging, 'tatamiRoom', { x: -3.25, y: deckY, z: -2.25, yaw: 0.55, role: 'viewpoint' });
  addStagingAnchor(K, g, staging, 'tsukubaiWalk', { x: -3.22, y: 0.07, z: 1.38, yaw: -0.65, role: 'walkway' });

  return buildOutdoorHarness(K, g, {
    spec: ZEN_GARDEN_SPEC,
    heightAt,
    staging,
    drivers: { windTrees, drapes, draughtEmitters, waterElements, weatherElements },
    extraVariants: [
      ...pavilion.userData.info.setting.variants,
      'wall.rammed_earth',
    ],
  });
}
