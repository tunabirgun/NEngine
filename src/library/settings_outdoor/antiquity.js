/**
 * Antiquity Outdoor Era Settings:
 *   1. Greek Stoa (`greek_stoa`, ~350 BCE, Classical Attica)
 *   2. Desert Ruins (`desert_ruins`, ~185 CE, Palmyrene / Levantine Desert Sanctuary)
 */

import { tagSurface } from '../../validation/spatial_tags.js';
import { seat, uid } from '../common.js';
import { composeShell } from '../arch_compose.js';
import { createArch, createColumn, createEntablature, createWallBay } from '../arch_kit.js';
import { INTERCOLUMNIATION } from '../arch/rules.js';
import { archMaterial } from '../arch/parts.js';
import { concat, emit, softBlock, turned } from '../arch/geometry.js';
import { createKlismos } from '../seating.js';
import { createVessel } from '../vessels.js';
import { createBotanicalTree } from '../organics.js';
import { createFloweringShrub } from '../botanical_extended.js';
import { createFire } from '../fire_elements.js';
import { createDuneField } from '../ground_elements.js';
import { createDustDrift } from '../weather_elements.js';
import { createRuinedColumn, groundMaterial, rock, tuft } from '../terrain.js';
import {
  addStagingAnchor,
  buildOutdoorHarness,
  createCurtain,
  createStoneBench,
  createWindowInteriorBay,
} from './common.js';

const PI = Math.PI;

// ── 1. Greek Stoa (~350 BCE) ─────────────────────────────────────────────────

export const GREEK_STOA_SPEC = Object.freeze({
  key: 'greek_stoa',
  label: 'Greek Stoa & Agora Terrace',
  era: [-420, -320],
  year: -350,
  culture: ['greek'],
  style: 'doric',
  region: 'attica',
  weatherPreset: 'clear',
  weatherFields: { wind: 3.1, toward: 62, cloud: 0.14, temperature: 24 },
  site: { sunElevation: 27, sunAzimuth: 54 },
  hueScheme: 'warm_key_cool_shadow',
  hueStrength: 'moderate',
  ev: -0.15,
  white: 5600,
  groundAlbedo: 0.28,
  skyHorizon: -0.22,
  skyHold: 0.78,
  clouds: 0.22,
  shadowSpan: 11.2,
  defaultCamera: { target: [0.05, 2.25, 0.15], azimuth: 32, elevation: 18, halfHeight: 4.65, distance: 28 },
});

/**
 * Classical Attic Greek Stoa: 4-bay fluted Doric colonnade with triglyph entablature on a
 * 3-step crepidoma stylobate, secondary inner Ionic column bay, coursed ashlar rear wall with
 * recessed doorway into a dim sanctuary interior draped with a wind-stirred Greek parapetasma
 * curtain, geometric mosaic stoa floor & sunlit flagstone agora forecourt, carved marble exedra
 * bench, Klismos chair, Attic black-figure amphora/krater/hydria/kylix vessels, bronze tripod
 * brazier, gnarled olive tree, Mediterranean lavender clumps, and carved marble votive stele.
 */
export function createGreekStoaSetting(K, parent, opts = {}) {
  const name = uid('GreekStoaSetting', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const D = 0.50;
  const pitch = D * (1 + INTERCOLUMNIATION.diastyle.gap.value); // ~2.0 m
  const bays = 4;
  const colH = 7 * D; // 3.5 m
  const stepTop = 3 * 0.2325; // 0.6975 m
  const entH = 1.59 * D;
  const eaveY = stepTop + colH + entH;
  const end = 0.68 * D;

  // Main stoa shell composed via arch_compose on a 2-depth bay grid (shaded portico + sunlit agora apron).
  const stoaSpec = {
    prefix: `${name}.Shell`,
    setting: { era: [-420, -320], year: -350, culture: ['greek'], style: 'doric', space: 'outdoor' },
    grid: { x: [end, pitch, pitch, pitch, pitch, end], z: [3.65, 3.25], storeys: [eaveY] },
    floor: [
      { type: 'mosaic', cells: [0, 0, 5, 0], seed: 3 },
      { type: 'flagstone', cells: [0, 1, 5, 1], size: 0.88, seed: 9 },
    ],
    parts: [
      { part: 'stylobate', id: 'steps', cells: [0, 0, 5, 0], steps: 3, faces: 'front', going: 0.44, material: 'limestone' },
      {
        part: 'colonnade', id: 'doricRow', order: 'doric', diameter: D, height: colH,
        line: { axis: 'x', at: 1, from: 1, to: 5, offset: -0.60 * D }, on: 'steps', carries: 'stone', material: 'statuary',
      },
      // Inner taller Ionic columns dividing the deep stoa aisle (Stoa of Attalos grammar).
      {
        part: 'column', id: 'innerIonicA', order: 'ionic', diameter: 0.42, height: colH + 0.34,
        at: { x: -pitch, z: -1.85 }, on: 'steps', material: 'statuary',
      },
      {
        part: 'column', id: 'innerIonicB', order: 'ionic', diameter: 0.42, height: colH + 0.34,
        at: { x: pitch, z: -1.85 }, on: 'steps', material: 'statuary',
      },
      {
        part: 'entablature', id: 'entablature', style: 'doric', diameter: D, pitch,
        line: { axis: 'x', at: 1, offset: -0.60 * D }, on: 'doricRow', ends: 'flush', material: 'statuary',
      },
      {
        part: 'roof', id: 'roof', type: 'lean_to', cells: [0, 0, 5, 0],
        pitch: 0.23, eave: 0.14, on: 'entablature',
      },
    ],
    walls: {
      back: {
        type: 'ashlar',
        on: 'steps',
        height: colH + entH + 3.65 * Math.tan(0.23),
        course: 0.48,
        block: 1.28,
        material: 'limestone',
        openings: [
          { id: 'sanctuaryDoor', kind: 'doorway', bay: 2, w: 1.24, h: 2.55, beyond: false },
          { id: 'votiveNiche', kind: 'niche', bay: 4, v: 1.02, w: 0.88, h: 1.26, recessDepth: 0.40 },
        ],
      },
      left: {
        type: 'ashlar',
        height: eaveY + 0.55,
        course: 0.48,
        block: 1.28,
        material: 'limestone',
        openings: [
          { id: 'sideWindow', kind: 'window', bay: 0, v: 1.78, w: 0.92, h: 1.18 },
        ],
      },
    },
    base: { drop: 0.42 },
    walkY: stepTop,
    walk: [[3.2, -1.15], [-3.2, -1.15]],
  };

  const shell = composeShell(K, g, stoaSpec, { name: `${name}.stoa` });
  const zBack = shell.userData.info.grid.z[0];
  const xLeft = shell.userData.info.grid.x[0];
  const wallT = shell.userData.info.wallT;

  const windTrees = [];
  const drapes = [];
  const fireElements = [];
  const draughtEmitters = [];

  // ── Recessed see-through interior behind the back sanctuary doorway & side window ──
  const doorOp = shell.userData.info.backOpenings.find((o) => o.id.endsWith('.sanctuaryDoor'));
  const sanctuaryChamber = createWindowInteriorBay(K, g, {
    name: `${name}.sanctuaryChamber`,
    x: doorOp ? doorOp.u : -1.0,
    y: stepTop,
    z: zBack - 0.04,
    width: 1.20,
    height: 2.50,
    depth: 1.35,
    interior: 'sanctuary',
    curtainStyle: 'greek_parapetasma',
    curtainColor: '#B8894B',
    curtainOpen: 0.52,
    windExposure: 0.85,
    lit: 0.55,
    mullions: [1, 1],
    frameMaterial: 'limestone',
    sillMaterial: 'statuary',
    glassOpacity: 0.02,
    seed: 11,
  });
  drapes.push(sanctuaryChamber);

  const sideWin = createWindowInteriorBay(K, g, {
    name: `${name}.sideWindowInterior`,
    x: xLeft - 0.04,
    y: 1.78,
    z: -1.62,
    yaw: PI / 2,
    width: 0.88,
    height: 1.14,
    depth: 1.05,
    interior: 'sanctuary',
    curtainStyle: 'sheer_linen',
    curtainColor: '#DCD2BE',
    curtainOpen: 0.36,
    windExposure: 0.72,
    lit: 0.38,
    mullions: [2, 2],
    frameMaterial: 'oak',
    sillMaterial: 'limestone',
    glassOpacity: 0.14,
    seed: 23,
  });
  drapes.push(sideWin);

  // ── Stoa Furnishing: Carved marble bench, Klismos chair, marble pedestal & Attic vessels ──
  const bench = createStoneBench(K, g, {
    name: `${name}.exedraBench`,
    x: 1.95,
    y: stepTop,
    z: zBack + 0.52,
    width: 1.85,
    depth: 0.50,
    height: 0.45,
    material: 'statuary',
  });

  // Classical Greek Klismos chair placed thoughtfully in the shaded colonnade gallery, clear of inner Ionic shaft.
  const klismos = createKlismos(K, g, {
    name: `${name}.klismos`,
    x: -2.85,
    y: stepTop,
    z: -2.42,
    yaw: 0.42,
    wood: 'walnut',
    cover: 'parchment',
  });

  // Carved marble votive offering table/pedestal holding an Attic kylix & volute krater.
  const pedH = 0.78;
  const pedX = 3.05;
  const pedZ = -2.28;
  const pedGroup = K.anchor(g, `${name}.votivePedestal`, pedX, stepTop, pedZ);
  emit(K, pedGroup, archMaterial(K, 'statuary'), concat(
    softBlock(-0.42, 0.42, 0, 0.10, -0.36, 0.36, 0.014),
    softBlock(-0.30, 0.30, 0.102, pedH - 0.102, -0.26, 0.26, 0.016),
    softBlock(-0.44, 0.44, pedH - 0.10, pedH, -0.38, 0.38, 0.016),
  ), { name: `${name}.votivePedestal.stone` });
  tagSurface(pedGroup, {
    id: `${name}.votivePedestal.top`,
    type: 'table',
    topY: pedH,
    rect: { minX: -0.44, maxX: 0.44, minZ: -0.38, maxZ: 0.38 },
  });

  // Attic black-figure vessels (all strictly verified in -350 BCE, staged cleanly in full view).
  createVessel(K, g, { name: `${name}.panathenaic`, variant: 'amphora_panathenaic', x: -1.15, y: 0, z: 1.52, yaw: 0.35 });
  createVessel(K, g, { name: `${name}.krater`, variant: 'krater_volute', x: 1.22, y: stepTop, z: -1.92, yaw: -0.25 });
  createVessel(K, g, { name: `${name}.hydria`, variant: 'hydria_attic', x: -3.48, y: stepTop, z: -1.88, yaw: 0.65 });
  createVessel(K, g, { name: `${name}.kylix`, variant: 'kylix_attic', x: pedX, y: stepTop + pedH, z: pedZ, yaw: 0.15 });
  // Place a sunlit Attic amphora inside the carved back votive niche so the niche gleams with sculptural craft.
  const nicheOp = shell.userData.info.backOpenings.find((o) => o.id.endsWith('.votiveNiche'));
  if (nicheOp) {
    createVessel(K, g, { name: `${name}.nicheAmphora`, variant: 'amphora_panathenaic', height: 0.56, x: nicheOp.u, y: nicheOp.v, z: zBack - 0.22, yaw: 0.2 });
  }

  // Inscribed Attic marble stele on the right forecourt terrace.
  const stele = K.anchor(g, `${name}.stele`, 3.65, 0, 1.38);
  emit(K, stele, archMaterial(K, 'statuary'), concat(
    softBlock(-0.36, 0.36, 0, 0.18, -0.26, 0.26, 0.014),
    softBlock(-0.26, 0.26, 0.182, 1.48, -0.12, 0.12, 0.014),
    softBlock(-0.30, 0.30, 1.482, 1.62, -0.15, 0.15, 0.016),
  ), { name: `${name}.stele.marble` });

  // Bronze sanctuary brazier on the sunlit agora terrace near the steps.
  const brazier = createFire(K, g, {
    name: `${name}.brazier`,
    kind: 'brazier',
    x: 2.35,
    y: 0,
    z: 1.75,
    heatReleaseKw: 8.5,
    diameter: 0.26,
    smoke: true,
    embers: true,
    seed: 9,
  });
  fireElements.push({ element: brazier, level: 0.72, density: 0.45 });
  if (brazier.userData.emitters?.[0]) {
    draughtEmitters.push({ emitter: brazier.userData.emitters[0], opts: { heatReleaseKw: 0.22, shelter: 0.2 } });
  }

  // ── Agora Botanicals: Gnarled Olive Tree & Mediterranean Lavender Herbs ──
  const oliveRing = K.anchor(g, `${name}.oliveTreeBorder`, -2.65, 0, 2.15);
  emit(K, oliveRing, archMaterial(K, 'limestone'), turned([
    [0.64, 0], [0.76, 0], [0.76, 0.16], [0.64, 0.16],
  ], 18), { name: `${name}.oliveRing` });
  emit(K, oliveRing, groundMaterial(K, 'loam'), turned([[0.01, 0], [0.63, 0], [0.63, 0.12], [0.01, 0.12]], 16), { name: `${name}.oliveSoil` });

  const olive = createBotanicalTree(K, g, {
    name: `${name}.oliveTree`,
    species: 'olive',
    x: -2.65,
    y: 0,
    z: 2.15,
    height: 3.75,
    spread: 1.65,
    planter: false,
    seed: 14,
  });
  windTrees.push(olive);

  const lavA = createFloweringShrub(K, g, {
    name: `${name}.lavenderA`,
    variant: 'lavender',
    potted: true,
    vessel: 'terracotta',
    x: -1.48,
    y: 0,
    z: 2.45,
    height: 0.66,
    spread: 0.48,
    seed: 4,
  });
  const lavB = createFloweringShrub(K, g, {
    name: `${name}.lavenderB`,
    variant: 'lavender',
    potted: true,
    vessel: 'terracotta',
    x: 3.12,
    y: 0,
    z: 2.42,
    height: 0.62,
    spread: 0.45,
    seed: 8,
  });
  windTrees.push(lavA, lavB);

  // ── Exact Height Lookup & Character Staging Anchors ──
  const stepFrontZ = 0.25 + 2 * 0.44; // crepidoma steps descend to ~+1.13
  const heightAt = (x, z) => {
    if (z <= 0.25) return stepTop;
    if (z <= 0.25 + 0.44) return stepTop - 0.2325;
    if (z <= 0.25 + 0.88) return stepTop - 2 * 0.2325;
    return 0;
  };

  const staging = {};
  addStagingAnchor(K, g, staging, 'colonnadeWalkEast', { x: 2.4, y: stepTop, z: -1.15, yaw: -PI / 2, role: 'walkway' });
  addStagingAnchor(K, g, staging, 'colonnadeWalkCenter', { x: 0.0, y: stepTop, z: -1.15, yaw: 0.2, role: 'hero' });
  addStagingAnchor(K, g, staging, 'colonnadeWalkWest', { x: -2.2, y: stepTop, z: -1.15, yaw: PI / 2, role: 'walkway' });
  addStagingAnchor(K, g, staging, 'exedraBenchSeat', { x: 1.95, y: stepTop, z: zBack + 0.56, yaw: 0, role: 'seat', seatY: stepTop + 0.45 });
  addStagingAnchor(K, g, staging, 'klismosSeat', { x: -2.85, y: stepTop, z: -2.42, yaw: 0.42, role: 'seat', seatY: stepTop + 0.44 });
  addStagingAnchor(K, g, staging, 'agoraForecourt', { x: 0.45, y: 0, z: 2.25, yaw: -0.35, role: 'viewpoint' });

  return buildOutdoorHarness(K, g, {
    spec: GREEK_STOA_SPEC,
    heightAt,
    staging,
    drivers: { windTrees, drapes, fireElements, draughtEmitters },
    extraVariants: [
      ...shell.userData.info.setting.variants,
      'chair.klismos',
      'vessel.amphora_panathenaic',
      'vessel.krater_volute',
      'vessel.hydria_attic',
      'vessel.kylix_attic',
    ],
  });
}

// ── 2. Desert Ruins (~185 CE) ────────────────────────────────────────────────

export const DESERT_RUINS_SPEC = Object.freeze({
  key: 'desert_ruins',
  label: 'Desert Sanctuary Ruins & Dunes',
  era: [100, 200],
  year: 185,
  culture: ['roman', 'greek'],
  style: 'corinthian',
  region: 'mediterranean',
  weatherPreset: 'dust_wind',
  weatherFields: { wind: 8.8, toward: 72, gustiness: 1.15, cloud: 0.12, visibility: 7200, temperature: 31 },
  site: { sunElevation: 16, sunAzimuth: 64 },
  hueScheme: 'warm_key_cool_shadow',
  hueStrength: 'moderate',
  ev: -0.25,
  white: 5400,
  groundAlbedo: 0.34,
  skyHorizon: -0.22,
  skyHold: 0.78,
  clouds: 0.16,
  surfaceDust: 0.28,
  shadowSpan: 11.4,
  defaultCamera: { target: [-0.15, 1.72, 0.0], azimuth: 28, elevation: 16, halfHeight: 3.95, distance: 26 },
});

/**
 * Palmyrene / Levantine Desert Sanctuary Ruins: wind-sculpted `createDuneField` with slip faces
 * at the 34° dry-sand angle of repose and fine wind-ripple normals (`surface_weather`), half-buried
 * limestone temple flagging, twin standing fluted Corinthian columns supporting a fractured Ionic
 * entablature beam, a weathered ashlar sanctuary wall pierced by a monumental round stone arch,
 * broken standing fluted shaft + tumbled column drums (`createRuinedColumn`), leaning Roman
 * transport amphorae, sun-parched desert scrub & boulders, and saltation `createDustDrift` wisps
 * hugging the dune crests in a warm raking desert wind.
 */
export function createDesertRuinsSetting(K, parent, opts = {}) {
  const name = uid('DesertRuinsSetting', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const W = 10.6;
  const D = 7.6;

  // Sculpted aeolian sand dunes with 34° slip faces & fine surface-weather wind ripples.
  const dunes = createDuneField(K, g, {
    name: `${name}.dunes`,
    width: W,
    length: D,
    height: 0.88,
    windward: 11,
    slip: 34,
    crescent: 0.055,
    dunes: 2,
    base: -0.44,
    color: '#C8A572',
    seed: 5,
    detail: 1,
  });
  // Dunes form the walkable sand ground itself, not a solid furniture box blocking objects embedded in them.
  if (dunes.userData.nx?.furniture) {
    dunes.userData.nx.furniture.solids = [];
    dunes.userData.nx.furniture.grounded = false;
  }
  const sandH = (x, z) => dunes.userData.api.heightAt(
    Math.max(-W / 2 + 0.05, Math.min(W / 2 - 0.05, x)),
    Math.max(-D / 2 + 0.05, Math.min(D / 2 - 0.05, z)),
  );

  // Partially buried ancient limestone temple paving emerging through the dune trough.
  const paveY = 0.24;
  const paveMat = archMaterial(K, 'sandstone');
  const flags = [];
  for (let ix = -3; ix <= 2; ix++) {
    for (let iz = -2; iz <= 1; iz++) {
      if ((ix === 2 && iz === 1) || (ix === -3 && iz === 1)) continue;
      const fx = ix * 0.92 + 0.2;
      const fz = iz * 0.88 - 0.35;
      flags.push(softBlock(fx - 0.44, fx + 0.44, -0.26, paveY, fz - 0.42, fz + 0.42, 0.016));
    }
  }
  emit(K, g, paveMat, concat(...flags), { name: `${name}.templeFlags`, crease: 0.45 });
  tagSurface(g, {
    id: `${name}.templePaving`,
    type: 'floor',
    topY: paveY,
    rect: { minX: -3.0, maxX: 2.5, minZ: -2.55, maxZ: 0.95 },
  });

  // Monumental ruined sandstone wall with pierced round archway along the back-left terrace.
  const wallY = paveY;
  const ruinWall = createWallBay(K, g, {
    name: `${name}.ruinWall`,
    type: 'ashlar',
    width: 4.3,
    height: 3.45,
    thickness: 0.48,
    course: 0.50,
    block: 1.15,
    material: 'sandstone',
    x: -2.25,
    y: wallY,
    z: -2.15,
    openings: [
      { id: 'sanctuaryArch', kind: 'doorway', u: 0.25, v: 0, w: 1.65, h: 2.55, profile: 'round' },
    ],
    seed: 12,
  });

  // Flanking freestanding arched portal pier on the far left for architectural silhouette complexity.
  createArch(K, g, {
    name: `${name}.sideArch`,
    profile: 'round',
    span: 1.55,
    springY: 1.85,
    depth: 0.48,
    material: 'sandstone',
    x: -3.85,
    y: wallY,
    z: -0.45,
    yaw: PI / 2,
  });

  // Twin tall standing fluted Corinthian columns (Vitruvian slenderness 9.6) carrying a weathered Ionic entablature.
  const colH = 3.55;
  const colD = 0.37;
  createColumn(K, g, { name: `${name}.colA`, order: 'corinthian', diameter: colD, height: colH, x: 0.55, y: wallY, z: -1.75, material: 'sandstone' });
  createColumn(K, g, { name: `${name}.colB`, order: 'corinthian', diameter: colD, height: colH, x: 2.55, y: wallY, z: -1.75, material: 'sandstone' });
  createEntablature(K, g, {
    name: `${name}.entablature`,
    style: 'ionic',
    length: 2.85,
    diameter: colD,
    pitch: 2.0,
    x: 1.55,
    y: wallY + colH,
    z: -1.75,
    material: 'sandstone',
  });

  // Third weathered broken column standing half-height on the right terrace.
  const brokenX = 3.55;
  const brokenZ = -0.35;
  createRuinedColumn(K, g, {
    name: `${name}.brokenCol`,
    state: 'broken',
    diameter: 0.52,
    height: 1.92,
    material: 'sandstone',
    x: brokenX,
    y: max(paveY, sandH(brokenX, brokenZ) - 0.10),
    z: brokenZ,
    yaw: 0.4,
    seed: 7,
  });

  // Tumbled fluted column drums & fallen carved architrave block half-buried in the foreground dune.
  const fallX = -0.85;
  const fallZ = 1.65;
  createRuinedColumn(K, g, {
    name: `${name}.fallenDrums`,
    state: 'fallen',
    diameter: 0.50,
    drums: 3,
    material: 'sandstone',
    x: fallX,
    y: sandH(fallX, fallZ) - 0.08,
    z: fallZ,
    yaw: -0.32,
    seed: 14,
  });

  const lintelX = 2.45;
  const lintelZ = 1.55;
  createRuinedColumn(K, g, {
    name: `${name}.fallenArchitrave`,
    state: 'architrave',
    length: 1.95,
    blockHeight: 0.46,
    blockDepth: 0.52,
    material: 'sandstone',
    x: lintelX,
    y: sandH(lintelX, lintelZ) - 0.06,
    z: lintelZ,
    yaw: 0.54,
    seed: 19,
  });

  // Weathered Roman transport amphora resting in its iron stand on the shaded temple flagging.
  createVessel(K, g, {
    name: `${name}.amphoraA`,
    variant: 'amphora_transport',
    rest: 'stand',
    x: -0.88,
    y: paveY,
    z: -1.45,
    yaw: 0.35,
  });

  // Weathered angular sandstone debris blocks & dry desert scrub tufts rooted cleanly in sand.
  const rockSpots = [
    [-3.65, 1.85, 0.72, 0.42, 0.58, 0.6],
    [0.95, 2.35, 0.56, 0.32, 0.48, 1.8],
    [4.15, -2.15, 0.88, 0.56, 0.72, 0.9],
    [-4.25, -2.55, 0.96, 0.64, 0.76, 2.1],
  ];
  for (let i = 0; i < rockSpots.length; i++) {
    const [rx, rz, rw, rh, rd, yaw] = rockSpots[i];
    emit(K, g, archMaterial(K, 'sandstone'), rock(30 + i * 7, rw, rh, rd, {
      flat: 0.52, sink: 0.12, x: rx, y: sandH(rx, rz), z: rz, yaw,
    }), { name: `${name}.debris.${i}`, crease: 0.42 });
  }

  // Dry desert grass / scrub tufts catching raking sun along dune troughs and masonry edges.
  const scrubCoords = [
    [-3.1, 1.45], [-2.5, 2.25], [-0.2, 2.48], [1.65, 2.22], [3.65, 0.95], [3.85, -1.35], [-1.65, -1.62], [0.15, -2.15],
  ];
  const scrubSoups = scrubCoords.map(([tx, tz], i) => tuft(90 + i * 5, tx, max(sandH(tx, tz), paveY * 0.2), tz, 0.24 + 0.08 * (i % 3), {
    blades: 7, spread: 0.16, width: 0.022,
  }));
  emit(K, g, groundMaterial(K, 'drygrass'), concat(...scrubSoups), { name: `${name}.desertScrub`, crease: 0.88 });

  // Saltation dust wisps skimming the windward dunes and dying behind slip faces & ruin walls.
  const heightAt = (x, z) => {
    const sh = sandH(x, z);
    if (x >= -3.0 && x <= 2.5 && z >= -2.55 && z <= 0.95) return Math.max(sh, paveY);
    return sh;
  };
  const dust = createDustDrift(K, g, {
    name: `${name}.saltationDust`,
    area: { minX: -W / 2 + 0.2, maxX: W / 2 - 0.2, minZ: -D / 2 + 0.2, maxZ: D / 2 - 0.2 },
    capacity: 44,
    color: [0.76, 0.61, 0.42],
    opacity: 0.34,
    height: 0.16,
    heightAt,
    seed: 17,
  });

  const weatherElements = [{
    update(t, { wind, tones, state }) {
      dust.userData.api.update(t, { wind, tones, dryness: 1 - (state?.wetness ?? 0) });
    },
  }];

  const staging = {};
  addStagingAnchor(K, g, staging, 'archwayThreshold', { x: -2.0, y: heightAt(-2.0, -1.35), z: -1.35, yaw: 0.25, role: 'entry' });
  addStagingAnchor(K, g, staging, 'colonnadeShade', { x: 1.45, y: paveY, z: -0.95, yaw: -0.45, role: 'hero' });
  addStagingAnchor(K, g, staging, 'duneCrestView', { x: -2.55, y: heightAt(-2.55, 0.85), z: 0.85, yaw: 0.7, role: 'viewpoint' });
  addStagingAnchor(K, g, staging, 'fallenColumnRest', { x: 0.45, y: heightAt(0.45, 0.65), z: 0.65, yaw: -0.2, role: 'walkway' });

  return buildOutdoorHarness(K, g, {
    spec: DESERT_RUINS_SPEC,
    heightAt,
    staging,
    drivers: { weatherElements },
    surfaceWeatherOpts: {
      dustColor: '#C5A06E',
      ripples: { toward: 72, wavelength: 0.11, strength: 1.0 },
    },
    extraVariants: [
      'wall.ashlar',
      'span.round_arch',
      'column.corinthian',
      'span.ionic_entablature',
      'vessel.amphora_transport',
      'stand.amphora_ring',
    ],
  });
}

function max(a, b) {
  return a > b ? a : b;
}
