/**
 * Open Wilderness & Highland Outdoor Era Settings:
 *   9. Steppe Camp (`steppe_camp`, ~1280 CE, Eurasian Steppe Felt Yurt Encampment)
 *  10. Alpine Pass (`alpine_pass`, ~1825 CE, 19th-c. High-Altitude Mountain Switchback Pass)
 */

import { tagSurface } from '../../validation/spatial_tags.js';
import { seat, uid } from '../common.js';
import { bar, concat, emit, softBlock, turned, turnY, move } from '../arch/geometry.js';
import { createVessel } from '../vessels.js';
import { createWovenRug } from '../venue.js';
import { createFire } from '../fire_elements.js';
import { createRockStrata, createScree, createSnowBlanket } from '../ground_elements.js';
import { createSnowfall } from '../weather_elements.js';
import {
  createSwitchbackTrail,
  createTerrainField,
  createYurt,
  groundMaterial,
  relief,
  smooth,
} from '../terrain.js';
import {
  addStagingAnchor,
  buildOutdoorHarness,
  createAlpineConifer,
  createCurtain,
} from './common.js';

const PI = Math.PI;
const TAU = PI * 2;
const { hypot } = Math;

// ── 9. Steppe Camp (~1280 CE) ────────────────────────────────────────────────

export const STEPPE_CAMP_SPEC = Object.freeze({
  key: 'steppe_camp',
  label: 'Eurasian Steppe Yurt Camp at Dusk',
  era: [1200, 1350],
  year: 1280,
  culture: ['central_asian', 'mongol', 'turkic'],
  style: 'nomadic',
  region: 'steppe',
  weatherPreset: 'breezy',
  weatherFields: { wind: 5.6, toward: 64, gustiness: 1.05, cloud: 0.24, temperature: 8 },
  site: { sunElevation: -1.4, sunAzimuth: -76, moonElevation: 26, moonAzimuth: 114, moonPhase: 0.68 },
  hueScheme: 'firelight_and_deep_blue',
  hueStrength: 'moderate',
  ev: -0.55,
  white: 5100,
  groundAlbedo: 0.20,
  skyHorizon: -0.18,
  skyHold: 0.68,
  clouds: 0.30,
  starGain: 1.4,
  shadowSpan: 11.4,
  defaultCamera: { target: [0.05, 1.45, 0.20], azimuth: 28, elevation: 15, halfHeight: 3.65, distance: 26 },
});

/**
 * 13th-century Eurasian Steppe Nomadic Camp: gently rolling sculpted steppe grassland
 * (`createTerrainField`) with trodden camp clearing, dry-grass tufts, and scattered granite
 * rocks; hero circular felt yurt (*ger*, `createYurt`) with woven madder & saffron trim bands,
 * pegged guy-ropes, spoked smoke-ring crown (*toono*), and wind-stirred `steppe_felt_flap`
 * doorway curtain; stone-ringed open campfire (`createFire({ kind: 'bonfire' })`) with wind-tilted
 * flames, downwind smoke plume, popping embers, and forged iron tripod cauldron; tethered timber
 * hitching posts (*serge*) with draped rope & fluttering wind-driven cloth pennants; woven camp
 * rug, carved low nomadic stools, stacked firewood, travel chest, copper ewer, and Silk Road
 * Goryeo celadon vessel (`maebyeong_goryeo`) set beneath a vast golden-indigo twilight sky.
 */
export function createSteppeCampSetting(K, parent, opts = {}) {
  const name = uid('SteppeCampSetting', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const W = 10.8;
  const D = 7.8;

  // Gently rolling steppe terrain flattened smoothly around the yurt pad (-1.85, -1.05) & campfire (+1.72, +0.72).
  const yurtX = -1.85;
  const yurtZ = -1.05;
  const fireX = 1.72;
  const fireZ = 0.72;

  const steppeHeight = (x, z) => {
    const swell = 0.28 * relief(x, z, 5.2, 7) + 0.08 * relief(x + 2.5, z - 1.8, 2.3, 19) - 0.05 * z;
    const dYurt = hypot(x - yurtX, z - yurtZ);
    const dFire = hypot(x - fireX, z - fireZ);
    const dRug = hypot(x - 0.05, z - 1.68);
    const flatYurt = 1 - smooth(2.15, 3.65, dYurt);
    const flatFire = 1 - smooth(1.35, 2.85, dFire);
    const flatRug = 1 - smooth(1.15, 2.15, dRug);
    const flat = Math.max(flatYurt, flatFire, flatRug);
    return swell * (1 - flat) + 0.06 * flat;
  };

  const terrain = createTerrainField(K, g, {
    name: `${name}.steppeGround`,
    width: W,
    depth: D,
    step: 0.30,
    material: 'drygrass',
    bottom: -0.46,
    repose: 'soil',
    height: steppeHeight,
    covers: [
      {
        label: 'campClearing',
        material: 'trodden',
        cover: (x, z) => {
          const d = Math.min(hypot(x - yurtX, z - yurtZ) * 0.72, hypot(x - fireX, z - fireZ));
          return 0.032 * (1 - smooth(1.35, 2.45, d)) - 0.035 * smooth(2.2, 3.0, d);
        },
        step: 0.28,
      },
      {
        label: 'meadowPatch',
        material: 'meadow',
        cover: (x, z) => {
          const d = Math.min(hypot(x - yurtX, z - yurtZ), hypot(x - fireX, z - fireZ));
          const patch = relief(x + 1.4, z - 2.1, 3.2, 31);
          return 0.025 * smooth(2.2, 3.3, d) * smooth(-0.1, 0.5, patch) - 0.03 * (1 - smooth(2.0, 2.8, d));
        },
        step: 0.32,
      },
    ],
    boulders: [
      { x: 4.15, z: -2.35, w: 0.88, h: 0.52, d: 0.68, yaw: 0.4, material: 'granite' },
      { x: -4.45, z: 2.25, w: 0.74, h: 0.42, d: 0.62, yaw: 1.5, material: 'granite' },
      { x: 3.85, z: 2.65, w: 0.64, h: 0.36, d: 0.52, yaw: 2.3, material: 'fieldstone' },
    ],
    tufts: {
      count: 42,
      material: 'drygrass',
      height: 0.22,
      gap: 0.45,
      seed: 29,
      fit: (x, z) => hypot(x - yurtX, z - yurtZ) > 2.45 && hypot(x - fireX, z - fireZ) > 1.35,
    },
    walkPath: [[3.6, 2.1], [1.6, 1.85], [-0.15, 0.95], [-1.05, 1.45]],
    pad: false,
    seed: 7,
  });

  const heightAt = (x, z) => terrain.userData.api.heightAt(
    Math.max(-W / 2 + 0.05, Math.min(W / 2 - 0.05, x)),
    Math.max(-D / 2 + 0.05, Math.min(D / 2 - 0.05, z)),
  );

  // ── Hero Circular Felt Yurt (Ger) Facing the Campfire ──
  const yurtYaw = 0.58;
  const yurtY = heightAt(yurtX, yurtZ);
  createYurt(K, g, {
    name: `${name}.heroYurt`,
    x: yurtX,
    y: yurtY,
    z: yurtZ,
    yaw: yurtYaw,
    radius: 2.15,
    wallHeight: 1.82,
    crownHeight: 2.95,
    doorOpen: true,
  });

  const drapes = [];
  const fireElements = [];
  const draughtEmitters = [];

  // Wind-stirred woven felt doorway curtain hanging across the open yurt entrance!
  const doorDist = 2.18;
  const flap = createCurtain(K, g, {
    name: `${name}.yurtDoorFlap`,
    style: 'steppe_felt_flap',
    color: '#96422F',
    width: 0.94,
    height: 1.48,
    openShare: 0.48,
    windExposure: 0.95,
    x: yurtX + Math.sin(yurtYaw) * doorDist,
    y: yurtY + 0.08,
    z: yurtZ + Math.cos(yurtYaw) * doorDist,
    yaw: yurtYaw,
    seed: 13,
  });
  drapes.push(flap);

  // ── Living Open Campfire (createFire: bonfire) + Iron Tripod Cauldron ──
  const fireY = heightAt(fireX, fireZ);
  const campfire = createFire(K, g, {
    name: `${name}.campfire`,
    kind: 'bonfire',
    x: fireX,
    y: fireY,
    z: fireZ,
    heatReleaseKw: 24,
    diameter: 0.58,
    smoke: true,
    embers: true,
    seed: 11,
  });
  fireElements.push({ element: campfire, level: 1.0, density: 0.92 });
  if (campfire.userData.emitters?.[0]) {
    draughtEmitters.push({ emitter: campfire.userData.emitters[0], opts: { heatReleaseKw: 24, shelter: 0 } });
  }

  // Wrought-iron nomad cooking tripod straddling the fire pit with suspended hammered copper cauldron.
  const tripod = K.anchor(g, `${name}.cookingTripod`, fireX, fireY, fireZ);
  const ironLegs = [];
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU + 0.42;
    ironLegs.push(bar([Math.cos(a) * 0.78, -0.02, Math.sin(a) * 0.78], [Math.cos(a) * 0.04, 1.38, Math.sin(a) * 0.04], 0.015, 8));
  }
  ironLegs.push(bar([0, 1.36, 0], [0, 0.78, 0], 0.008, 6));
  emit(K, tripod, K.m.castIron, concat(...ironLegs), { name: `${name}.tripod.iron` });
  emit(K, tripod, K.m.copper, turned([
    [0.02, 0.56], [0.14, 0.58], [0.22, 0.66], [0.23, 0.78], [0.19, 0.84], [0.21, 0.86], [0.17, 0.86], [0.16, 0.80], [0.02, 0.79],
  ], 20), { name: `${name}.tripod.cauldron` });

  // ── Tethered Timber Hitching Posts (Serge) with Draped Rope & Fluttering Wind Pennants ──
  const postA = [2.65, -1.85];
  const postB = [4.15, -1.35];
  const pyA = heightAt(postA[0], postA[1]);
  const pyB = heightAt(postB[0], postB[1]);
  emit(K, g, K.m.walnut, concat(
    turned([[0.095, pyA - 0.06], [0.088, pyA + 1.38], [0.105, pyA + 1.46], [0.072, pyA + 1.62], [0.02, pyA + 1.68]], 10, postA[0], postA[1]),
    turned([[0.095, pyB - 0.06], [0.088, pyB + 1.35], [0.105, pyB + 1.42], [0.072, pyB + 1.58], [0.02, pyB + 1.64]], 10, postB[0], postB[1]),
  ), { name: `${name}.hitchingPosts` });
  // Draped hemp tether line slung between the two posts (two separate watertight spans meeting cleanly at sag knot).
  const midX = (postA[0] + postB[0]) / 2;
  const midY = (pyA + pyB) / 2 + 0.96;
  const midZ = (postA[1] + postB[1]) / 2;
  emit(K, g, groundMaterial(K, 'hemp'), bar([postA[0], pyA + 1.18, postA[1]], [midX - 0.01, midY, midZ], 0.014, 8), { name: `${name}.tetherRopeA` });
  emit(K, g, groundMaterial(K, 'hemp'), bar([midX + 0.01, midY, midZ], [postB[0], pyB + 1.16, postB[1]], 0.014, 8), { name: `${name}.tetherRopeB` });

  // Fluttering nomadic wool streamers/pennants tied to the hitching rail, bending strongly in steppe wind!
  const pennant = createCurtain(K, g, {
    name: `${name}.campPennants`,
    style: 'noren_split',
    color: '#B87C33',
    width: 1.18,
    height: 1.05,
    dropFrac: 0.48,
    panels: 3,
    windExposure: 1.15,
    x: (postA[0] + postB[0]) / 2,
    y: (pyA + pyB) / 2 + 0.08,
    z: (postA[1] + postB[1]) / 2,
    yaw: Math.atan2(postB[0] - postA[0], postB[1] - postA[1]) - PI / 2,
    seed: 31,
  });
  drapes.push(pennant);

  // ── Camp Life: Woven Wool Carpet, Carved Low Stools, Stacked Firewood, Chest & Trade Vessel ──
  const rugX = 0.05;
  const rugZ = 1.68;
  const rugY = heightAt(rugX, rugZ);
  createWovenRug(K, g, { name: `${name}.campRug`, x: rugX, y: rugY + 0.022, z: rugZ, width: 1.85, depth: 1.32, yaw: 0.22 });

  // Two carved low timber nomadic stools beside the fire.
  const stoolCoords = [[0.25, 1.55, 0.4], [2.65, 1.48, -0.8]];
  for (let i = 0; i < stoolCoords.length; i++) {
    const [sx, sz, yaw] = stoolCoords[i];
    const sy = heightAt(sx, sz);
    const st = K.anchor(g, `${name}.campStool.${i}`, sx, sy, sz);
    st.rotation.y = yaw;
    emit(K, st, K.m.oak, concat(
      softBlock(-0.22, 0.22, 0.32, 0.37, -0.17, 0.17, 0.01),
      softBlock(-0.18, -0.12, 0, 0.322, -0.13, 0.13, 0.008),
      softBlock(0.12, 0.18, 0, 0.322, -0.13, 0.13, 0.008),
      softBlock(-0.14, 0.14, 0.10, 0.15, -0.04, 0.04, 0.006),
    ), { name: `${name}.campStool.${i}.wood` });
  }

  // Painted nomadic timber travel chest & Silk Road Goryeo celadon vessel (1050..1350) seated cleanly on chest top.
  const chestX = 1.18;
  const chestZ = -1.78;
  const chestY = heightAt(chestX, chestZ);
  const chest = K.anchor(g, `${name}.travelChest`, chestX, chestY, chestZ);
  chest.rotation.y = -0.28;
  emit(K, chest, groundMaterial(K, 'madder'), softBlock(-0.46, 0.46, 0.02, 0.44, -0.26, 0.26, 0.012), { name: `${name}.chest.body` });
  emit(K, chest, K.m.brass, concat(
    softBlock(-0.47, -0.41, 0.0, 0.45, -0.27, 0.27, 0.006),
    softBlock(0.41, 0.47, 0.0, 0.45, -0.27, 0.27, 0.006),
  ), { name: `${name}.chest.straps` });
  tagSurface(chest, { id: `${name}.chest.top`, type: 'table', topY: 0.44, rect: { minX: -0.46, maxX: 0.46, minZ: -0.26, maxZ: 0.26 } });
  createVessel(K, g, { name: `${name}.tradeMaebyeong`, variant: 'maebyeong_goryeo', x: chestX, y: chestY + 0.44, z: chestZ });

  // Stacked split birch/pine firewood pile near the fire.
  const woodX = 3.15;
  const woodZ = 0.38;
  const woodY = heightAt(woodX, woodZ);
  const logs = [];
  for (let row = 0; row < 3; row++) {
    for (let k = 0; k < 4 - row; k++) {
      const lx = (k - (3 - row) / 2) * 0.11;
      const ly = 0.045 + row * 0.088;
      logs.push(bar([lx, ly, -0.34], [lx, ly, 0.34], 0.046, 8));
    }
  }
  emit(K, g, groundMaterial(K, 'weathered'), move(turnY(concat(...logs), 0.38), woodX, woodY, woodZ), { name: `${name}.firewoodStack` });

  const staging = {};
  addStagingAnchor(K, g, staging, 'yurtEntrance', { x: -0.35, y: heightAt(-0.35, 0.45), z: 0.45, yaw: 0.58, role: 'entry' });
  addStagingAnchor(K, g, staging, 'campfireHero', { x: 0.42, y: heightAt(0.42, 0.88), z: 0.88, yaw: 1.35, role: 'hero' });
  addStagingAnchor(K, g, staging, 'stoolWestSeat', { x: 0.25, y: heightAt(0.25, 1.55), z: 1.55, yaw: 0.4, role: 'seat', seatY: heightAt(0.25, 1.55) + 0.37 });
  addStagingAnchor(K, g, staging, 'stoolEastSeat', { x: 2.65, y: heightAt(2.65, 1.48), z: 1.48, yaw: -0.8, role: 'seat', seatY: heightAt(2.65, 1.48) + 0.37 });
  addStagingAnchor(K, g, staging, 'steppeHorizonView', { x: 2.35, y: heightAt(2.35, -0.75), z: -0.75, yaw: -0.65, role: 'viewpoint' });

  return buildOutdoorHarness(K, g, {
    spec: STEPPE_CAMP_SPEC,
    heightAt,
    staging,
    drivers: { drapes, fireElements, draughtEmitters },
    extraVariants: ['vessel.maebyeong_goryeo'],
  });
}

// ── 10. Alpine Pass (~1825 CE) ───────────────────────────────────────────────

export const ALPINE_PASS_SPEC = Object.freeze({
  key: 'alpine_pass',
  label: 'High-Altitude Alpine Switchback Pass',
  era: [1790, 1860],
  year: 1825,
  culture: ['western_european', 'swiss'],
  style: 'alpine',
  region: 'alps',
  weatherPreset: 'clear',
  weatherFields: { wind: 6.4, toward: 74, gustiness: 1.15, snow: 0.14, snowType: 'dendrite', cloud: 0.28, visibility: 9000, temperature: -4 },
  weatherStart: { snowDepth: 0.055 },
  site: { sunElevation: 26, sunAzimuth: -48 },
  hueScheme: 'warm_key_cool_shadow',
  hueStrength: 'restrained',
  ev: -0.15,
  white: 5800,
  groundAlbedo: 0.48,
  skyHorizon: -0.22,
  skyHold: 0.78,
  clouds: 0.30,
  shadowSpan: 11.8,
  defaultCamera: { target: [-0.15, 2.05, 0.0], azimuth: 32, elevation: 18, halfHeight: 4.45, distance: 28 },
});

/**
 * 19th-Century High-Altitude Alpine Pass: dipping stratified granite & schist rock cliffs
 * (`createRockStrata`), cascading angular frost-shattered scree fan (`createScree`) obeying the
 * gravel angle of repose, stepped stone switchback trail (`createSwitchbackTrail`) with walkable
 * slope, dry-stone parapet retaining wall, stacked stone cairn, weathered timber mountain pass
 * waymarker, layered wind-drifted snow blanket + `createSnowBlanket` caps & `surface_weather`
 * frost, wind-bent snow-dusted mountain conifers (`createAlpineConifer`) swaying in `wind_field`,
 * and crisp diagonal `createSnowfall({ type: 'dendrite' })` beneath a high-altitude sky.
 */
export function createAlpinePassSetting(K, parent, opts = {}) {
  const name = uid('AlpinePassSetting', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const W = 10.4;
  const D = 7.6;

  // 1. Sculpted Stepped Switchback Mountain Trail, Snow Drifts, Dry-Stone Parapet, Cairn & Waymarker.
  const pass = createSwitchbackTrail(K, g, {
    name: `${name}.switchback`,
    width: W,
    depth: D,
    step: 0.28,
    bottom: -0.58,
    snowCover: 0.78,
    seed: 11,
  });
  const heightAt = (x, z) => pass.userData.api.heightAt(
    Math.max(-W / 2 + 0.05, Math.min(W / 2 - 0.05, x)),
    Math.max(-D / 2 + 0.05, Math.min(D / 2 - 0.05, z)),
  );

  // 2. Dipping Stratified Alpine Cliff Wall Towering Behind the Back-Left Pass Rim (`ground_elements`).
  const cliffColors = ['#787C80', '#5B6066', '#92969A'];
  const cliffBack = createRockStrata(K, g, {
    name: `${name}.cliffBack`,
    width: 5.8,
    height: 3.55,
    depth: 1.35,
    beds: 18,
    dip: 7,
    colors: cliffColors,
    x: -1.95,
    y: heightAt(-1.95, -3.15) - 0.28,
    z: -3.22,
    seed: 7,
  });
  const cliffLeft = createRockStrata(K, g, {
    name: `${name}.cliffLeft`,
    width: 3.6,
    height: 2.85,
    depth: 0.92,
    beds: 15,
    dip: -6,
    colors: cliffColors,
    x: -4.75,
    y: heightAt(-4.65, -1.65) - 0.24,
    z: -1.65,
    yaw: PI / 2,
    seed: 15,
  });

  // 3. Cascading Angular Frost-Shattered Scree Fan Spilling From the Cliff Foot (`ground_elements`).
  const cliffScree = createScree(K, g, {
    name: `${name}.cliffScree`,
    width: 3.15,
    height: 1.05,
    angle: 28,
    count: 220,
    colors: ['#797A7B', '#64676A', '#909294'],
    x: -2.25,
    y: heightAt(-2.25, -2.95) - 0.14,
    z: -3.05,
    seed: 9,
  });
  // Interlocking geological strata and scree fans blend organically into the mountain terrain.
  for (const geo of [cliffBack, cliffLeft, cliffScree]) {
    if (geo.userData.nx?.furniture) {
      geo.userData.nx.furniture.solids = [];
      geo.userData.nx.furniture.grounded = false;
    }
  }

  // 4. Sculpted Snow Blanket Caps Resting on Upper Ledges & Trail Margins (`ground_elements`).
  const snowCaps = [
    createSnowBlanket(K, g, {
      name: `${name}.snowCapNorth`,
      width: 2.45,
      length: 1.25,
      x: 2.35,
      y: heightAt(2.35, -3.05) + 0.02,
      z: -3.05,
      maxDepth: 0.12,
      depth: 0.065,
      seed: 5,
    }),
    createSnowBlanket(K, g, {
      name: `${name}.snowCapSouth`,
      width: 2.15,
      length: 1.05,
      x: -2.45,
      y: heightAt(-2.45, 2.85) + 0.02,
      z: 2.85,
      maxDepth: 0.12,
      depth: 0.06,
      seed: 13,
    }),
  ];

  // 5. Wind-Bent Snow-Dusted Mountain Conifers Gripping the Rocky Pass Outcrops!
  const windTrees = [];
  const coniferSpecs = [
    { x: 2.85, z: -2.95, height: 4.15, radius: 1.02, lean: [0.28, 0.08], seed: 3 },
    { x: 4.15, z: -1.45, height: 3.45, radius: 0.88, lean: [0.24, 0.06], seed: 9 },
    { x: -3.15, z: 2.55, height: 3.65, radius: 0.94, lean: [0.26, 0.10], seed: 17 },
  ];
  for (let i = 0; i < coniferSpecs.length; i++) {
    const c = coniferSpecs[i];
    const tree = createAlpineConifer(K, g, {
      name: `${name}.conifer.${i}`,
      x: c.x,
      y: heightAt(c.x, c.z) - 0.08,
      z: c.z,
      height: c.height,
      radius: c.radius,
      snow: 0.82,
      lean: c.lean,
      seed: c.seed,
    });
    windTrees.push(tree);
  }

  // 6. Swirling High-Altitude Dendrite Snowfall Carried Across the Pass by Mountain Wind!
  const snowfall = createSnowfall(K, g, {
    name: `${name}.alpineSnow`,
    area: { minX: -W / 2 + 0.2, maxX: W / 2 - 0.2, minZ: -D / 2 + 0.2, maxZ: D / 2 - 0.2 },
    top: 6.8,
    groundY: 0.15,
    capacity: 850,
    type: 'dendrite',
    seed: 21,
  });

  const weatherElements = [{
    update(t, { wind, state, tones }) {
      snowfall.userData.api.update(t, { intensity: state?.snow ?? 0.42, wind, tones });
      const depth = state?.snowDepth ?? 0.055;
      for (let i = 0; i < snowCaps.length; i++) snowCaps[i].userData.api.setDepth(depth);
    },
  }];

  const staging = {};
  addStagingAnchor(K, g, staging, 'trailEntrySouth', { x: 3.25, y: heightAt(3.25, 2.35), z: 2.35, yaw: -1.35, role: 'walkway' });
  addStagingAnchor(K, g, staging, 'switchbackMidHero', { x: -1.15, y: heightAt(-1.15, 0.95), z: 0.95, yaw: -0.75, role: 'hero' });
  addStagingAnchor(K, g, staging, 'cairnHairpin', { x: -2.85, y: heightAt(-2.85, -0.35), z: -0.35, yaw: 0.65, role: 'viewpoint' });
  addStagingAnchor(K, g, staging, 'upperPassExit', { x: 1.95, y: heightAt(1.95, -2.25), z: -2.25, yaw: 1.45, role: 'walkway' });

  return buildOutdoorHarness(K, g, {
    spec: ALPINE_PASS_SPEC,
    heightAt,
    staging,
    drivers: { windTrees, weatherElements },
    surfaceWeatherOpts: {
      snowColor: '#E3E9EE',
    },
    extraVariants: [],
  });
}
