/**
 * NEngine Indoor Era Settings — Renaissance, Ottoman & Japanese
 *
 *   4. createRenaissanceStudioloSetting (1550 AD, Gubbio/Urbino scholar's cabinet)
 *   5. createOttomanMedreseSetting      (1600 AD, Sinan-era domed cell & arcade)
 *   6. createJapaneseWashitsuSetting    (1965 AD, 8-mat sukiya washitsu & veranda)
 */

import { composeShell } from '../arch_compose.js';
import { TATAMI } from '../arch/rules.js';
import { createDoor } from '../doors.js';
import { createWindow } from '../windows.js';
import { createLectern } from '../furniture.js';
import {
  createSavonarola,
  createCassapanca,
  createOttomanDivan,
  createKangTable,
  createZaisu,
  pairSeating,
} from '../seating.js';
import { createVessel, arrangeStems } from '../vessels.js';
import { createCodex } from '../written_media.js';
import { createWritingInstrument } from '../writing_instruments.js';
import { createWovenRug } from '../venue.js';
import {
  PI,
  DEG,
  createSettingBuilder,
  computeAcoustics,
  buildPeriodTable,
  buildRenaissanceCandelabrum,
  buildBrassTray,
  buildKakemonoScroll,
  buildBambooSudare,
} from './common.js';

// ── 4. Renaissance Studiolo (1550 AD) ────────────────────────────────────────

/**
 * Italian Renaissance scholar's studiolo (1550 AD, scaled to the Met Gubbio room
 * 5.18 × 3.84 m). Features herringbone brick flooring, coffered walnut ceiling joists,
 * intarsia walnut cabinet panelling, a recessed mullioned casement window with wind-swaying
 * `createDrape` curtains, carved leaf door, Savonarola chair paired to a panelled scholar's
 * desk, cassapanca bench, lectern, printed quartos, quills, majolica albarello jars, a
 * latten branch chandelier with compound-pendulum swing, and a brass candelabrum.
 */
export function createRenaissanceStudioloSetting(K, parent, opts = {}) {
  const W = 5.10;
  const D = 3.90;
  const H = 3.85;

  const shell = composeShell(K, parent, {
    prefix: 'RenaissanceStudiolo',
    name: opts.name,
    setting: { era: [1480, 1560], year: 1550, culture: ['italian'], style: 'renaissance', space: 'indoor' },
    grid: { x: [W], z: [D], storeys: [H] },
    floor: { type: 'herringbone', seed: 13 },
    parts: [
      { part: 'joistCeiling', id: 'ceiling', cell: [0, 0], y: H, joist: 0.09, spacing: 0.62, beams: 2, material: 'walnut' },
    ],
    walls: {
      back: {
        type: 'ashlar',
        height: H,
        thickness: 0.38,
        material: 'limewash',
        course: 0.52,
        block: 1.2,
        openings: [
          { id: 'door', kind: 'doorway', u: -1.68, w: 0.94, h: 2.18 },
          { id: 'niche_a', kind: 'niche', u: 0.42, v: 1.32, w: 0.62, h: 0.96, recessDepth: 0.28 },
          { id: 'niche_b', kind: 'niche', u: 1.62, v: 1.32, w: 0.62, h: 0.96, recessDepth: 0.28 },
        ],
      },
      left: {
        type: 'ashlar',
        height: H,
        thickness: 0.38,
        material: 'limewash',
        course: 0.52,
        block: 1.2,
        openings: [
          { id: 'casement', kind: 'window', u: -0.32, sill: 0.96, w: 1.38, h: 1.54 },
        ],
      },
      right: { type: 'ashlar', height: H, thickness: 0.38, material: 'limewash' },
      front: { type: 'ashlar', height: H, thickness: 0.38, material: 'limewash' },
    },
    walk: [[-1.68, -0.78], [0.28, -0.32], [0.68, 1.28]],
  }, opts);

  const b = createSettingBuilder(K, shell, {
    wind: { speed: 2.4, toward: 78, gustiness: 0.72, roughness: 'suburb', indoorScale: 0.42, seed: 41 },
  });

  // Fitted Renaissance carved door & recessed mullioned casement window
  const door = b.fit('studiolo_door', 'door', createDoor, { variant: 'door.carved_leaf', swing: 'in' }, 'door');
  door.userData.api.setOpen(0.14);

  const casement = b.fit('mullioned_casement', 'casement', createWindow, { variant: 'window.mullioned_casement' }, 'window');
  casement.userData.api.setOpen?.(0.32);

  // Intarsia walnut panelled cabinet wainscoting on inner back & left walls (watertight reliefs)
  const intarsia = K.anchor(shell, `${shell.name}.intarsiaPanelling`);
  const walnut = K.m.walnut;
  const oakInlay = K.m.oak;
  const brass = K.m.brass;
  // Back wall intarsia band right of doorway (x: -0.96 .. +2.48 -> width 3.44, center +0.76)
  K.boxOn(intarsia, walnut, 0.76, 0, -D / 2 + 0.018, 3.42, 1.22, 0.036).name = `${shell.name}.intarsia.backDado`;
  K.boxOn(intarsia, walnut, 0.76, 1.22, -D / 2 + 0.026, 3.44, 0.055, 0.052).name = `${shell.name}.intarsia.backCornice`;
  K.boxOn(intarsia, walnut, 0.76, 2.46, -D / 2 + 0.024, 3.44, 0.07, 0.048).name = `${shell.name}.intarsia.backFrieze`;
  for (let i = 0; i < 6; i++) {
    const px = -0.78 + i * 0.62;
    K.boxOn(intarsia, oakInlay, px, 0.14, -D / 2 + 0.039, 0.44, 0.94, 0.010).name = `${shell.name}.intarsia.bPanel.${i}`;
    K.boxOn(intarsia, walnut, px, 0.24, -D / 2 + 0.045, 0.32, 0.74, 0.008).name = `${shell.name}.intarsia.bInset.${i}`;
  }
  for (const px of [-0.94, -0.02, 1.02, 2.26]) {
    K.boxOn(intarsia, walnut, px, 1.27, -D / 2 + 0.022, 0.10, 1.19, 0.044).name = `${shell.name}.intarsia.pilaster.${px.toFixed(1)}`;
  }
  // Left wall intarsia dado below and flanking the casement window (window is z = -0.37 .. +1.01)
  K.boxOn(intarsia, walnut, -W / 2 + 0.018, 0, -1.24, 0.036, 2.46, 1.26).name = `${shell.name}.intarsia.leftBack`;
  K.boxOn(intarsia, oakInlay, -W / 2 + 0.039, 0.22, -1.24, 0.010, 0.88, 0.86).name = `${shell.name}.intarsia.leftBackInlay`;
  K.boxOn(intarsia, walnut, -W / 2 + 0.018, 0, 0.32, 0.036, 0.92, 1.80).name = `${shell.name}.intarsia.leftSillDado`;
  K.boxOn(intarsia, walnut, -W / 2 + 0.018, 0, 1.54, 0.036, 2.46, 0.76).name = `${shell.name}.intarsia.leftFront`;
  K.boxOn(intarsia, walnut, -W / 2 + 0.024, 2.46, 0, 0.048, 0.07, D - 0.04).name = `${shell.name}.intarsia.leftFrieze`;

  // Heavy woven Florentine tapestry/wool hangings + carved walnut pelmet valance on the casement
  const drapeHolder = K.anchor(shell, `${shell.name}.casementDrapes`, -W / 2 + 0.16, 2.66, 0.32);
  drapeHolder.rotation.y = PI / 2;
  K.boxOn(drapeHolder, walnut, 0, -0.02, -0.055, 1.88, 0.125, 0.15).name = `${shell.name}.drapePelmet`;
  K.boxOn(drapeHolder, oakInlay, 0, 0.015, 0.024, 1.80, 0.045, 0.012).name = `${shell.name}.drapePelmetTrim`;
  K.rod(drapeHolder, brass, [-0.88, -0.015, 0], [0.88, -0.015, 0], 0.012, 14).name = `${shell.name}.drapeRod`;
  for (const sx of [-1, 1]) {
    K.egg(drapeHolder, brass, sx * 0.91, -0.015, 0, 0.024, 0.022, 0.022, 12).name = `${shell.name}.drapeFinial.${sx > 0 ? 'r' : 'l'}`;
  }
  const drapeMat = K.mat('#6C322A', 0.90, 0, { name: 'studioloTapestryWool' });
  const leftDrapeNode = K.dynamic(drapeHolder, `${shell.name}.drapeL`, -0.84, -0.035, 0);
  const rightDrapeNode = K.dynamic(drapeHolder, `${shell.name}.drapeR`, 0.84, -0.035, 0);
  b.addDrapePanel('curtain_left', leftDrapeNode, drapeMat, { w: 0.84, drop: 2.52, s: 1, folds: 6, fullness: 2.05, gather: 0.34, areal: 0.42, back: 0.09, seed: 3 });
  b.addDrapePanel('curtain_right', rightDrapeNode, drapeMat, { w: 0.84, drop: 2.52, s: -1, folds: 6, fullness: 2.05, gather: 0.34, areal: 0.42, back: 0.09, seed: 7 });

  // Florentine cassapanca bench along the back intarsia wall below the display niches
  const cassapanca = createCassapanca(K, shell, {
    name: `${shell.name}.cassapanca`,
    x: 0.88,
    z: -1.40,
    yaw: 0,
    wood: 'walnut',
    cover: 'umber.shaded',
  });
  b.place('cassapanca', 'sofa', cassapanca);
  b.addSeatsFrom('cassapanca', cassapanca, 'Cassapanca bench');

  // Carved walnut Renaissance scholar's panelled desk & paired Savonarola chair
  const desk = buildPeriodTable(K, shell, {
    name: `${shell.name}.scholarDesk`,
    width: 1.44,
    depth: 0.76,
    topY: 0.76,
    wood: 'walnut',
    surfaceType: 'desk',
    x: -1.16,
    z: 0.62,
    yaw: PI / 2,
  });
  b.place('scholar_desk', 'desk', desk, null);

  const savonarola = createSavonarola(K, shell, {
    name: `${shell.name}.savonarola`,
    wood: 'walnut',
    cover: 'leather',
  });
  pairSeating(savonarola, desk, { yaw: 0, reach: 0.24, move: true });
  b.place('savonarola', 'chair', savonarola);
  b.addSeatsFrom('savonarola', savonarola, 'Savonarola desk chair');

  // Humanist reading lectern on the right side
  const lectern = createLectern(K, shell, { name: `${shell.name}.lectern`, x: 1.78, z: 0.72, yaw: -0.92 });
  b.place('lectern', 'stand', lectern);

  // Renaissance codices, quill, bronze candelabrum & majolica albarello jars
  const quartoDesk = createCodex(K, null, { variant: 'book.quarto_1600', name: `${shell.name}.quartoDesk` });
  b.seatOn('desk_quarto', 'book', quartoDesk, desk, { u: 0.46, v: 0.54, yaw: 0.06 });

  const quartoClosed = createCodex(K, null, { variant: 'book.quarto_1600', name: `${shell.name}.quartoStack` });
  b.seatOn('desk_quarto_closed', 'book', quartoClosed, desk, { u: 0.80, v: 0.30, yaw: -0.18 });

  const quill = createWritingInstrument(K, null, { variant: 'quill', name: `${shell.name}.quill` });
  b.seatOn('desk_quill', 'book', quill, desk, { u: 0.72, v: 0.66, yaw: 0.45 });

  const candelabrum = buildRenaissanceCandelabrum(K, null, { name: `${shell.name}.candelabrum` });
  b.seatOn('brass_candelabrum', 'lamp', candelabrum, desk, { u: 0.19, v: 0.30, yaw: 0.2 });
  b.addUpdater((_t, ctx) => {
    candelabrum.userData.api.setLevel(ctx.preset?.artificialLevel ?? 1);
  });

  const albarelloA = createVessel(K, null, { variant: 'albarello_maiolica', name: `${shell.name}.albarelloA` });
  b.seatOn('albarello_left', 'vessel', albarelloA, shell, { surfaceId: `${shell.name}.niche_a`, u: 0.50, v: 0.55, yaw: 0.15 });

  const albarelloB = createVessel(K, null, {
    variant: 'albarello_maiolica',
    content: { fill: 0.45, fluid: 'water' },
    name: `${shell.name}.albarelloB`,
  });
  arrangeStems(K, albarelloB, { stems: [{ kind: 'olive', count: 3, length: 0.52 }, { kind: 'lavender', count: 3, length: 0.56 }], seed: 9 });
  b.seatOn('albarello_right', 'vessel', albarelloB, shell, { surfaceId: `${shell.name}.niche_b`, u: 0.50, v: 0.55, yaw: -0.2 });

  // Latten branch chandelier hanging from the coffered ceiling with wind-driven pendulum swing
  b.addHangingLight('latten_chandelier', 'latten_branch', {
    x: 0.35,
    z: 0.15,
    ceilingY: H - 0.05,
    over: 'walkway',
    drop: 1.56,
    swingDisturbance: [{ at: 0.4, kind: 'gust', speed: 1.8, duration: 1.6, toward: [0.9, 0.2] }],
  });

  // Sunbeam dust motes drifting across the casement light
  b.addSunbeamMotes('casement_motes', { x: -1.1, y: 1.55, z: 0.35, width: 2.1, height: 2.1, depth: 1.9, count: 44, seed: 37 });

  // Staging anchors & reserved slots
  b.addStand('at_lectern', [1.22, 0, 1.15], 0.65, 'Reading at studiolo lectern');
  b.addStand('by_casement', [-1.85, 0, -0.35], 1.45, 'Looking out mullioned casement');
  b.addStand('studiolo_center', [0.35, 0, 1.18], 2.95, 'Standing in the studiolo');

  b.addSlot({ id: 'desk_astrolabe', family: 'instrument', surface: 'scholar_desk', uv: [0.80, 0.72], yaw: 0.2, clearance: 0.16, note: 'Scholar desk instrument or inkpot slot' });
  b.addSlot({ id: 'casement_sill', family: 'vessel', surface: shell.name, surfaceId: `${shell.name}.casement`, uv: [0.5, 0.5], yaw: 0, clearance: 0.24, note: 'Recessed casement window ledge' });

  return b.finalize({
    id: 'renaissance_studiolo',
    label: 'Renaissance Studiolo',
    notes: 'High Italian Renaissance scholar cabinet (1550 AD, Gubbio proportions) with intarsia panelling, swaying drapery on a mullioned casement, Savonarola + cassapanca seating, majolica albarello jars, and latten chandelier.',
    defaultLighting: 'studiolo_afternoon',
    lightingPresets: {
      studiolo_afternoon: {
        label: 'Tuscan Afternoon',
        year: 1550,
        hue: 'warm_key_cool_shadow',
        strength: 'restrained',
        hueBlend: 0.18,
        softShadows: true,
        daylight: { sunElevation: 28, sunAzimuth: -86, cloud: 0.1 },
        daylightFactor: 0.18,
        exposure: { keyLux: 10500, biasStops: 0.38 },
        white: 5000,
        artificialLevel: 0.85,
        shaftCols: 2,
        shaftRows: 3,
        shaftVisibility: 22,
        shaftGain: 1.15,
        settingBand: 'daylit_room',
        focus: [-0.4, 1.05, 0.3],
      },
      candle_study: {
        label: 'Evening Candle Study',
        year: 1550,
        hue: 'firelight_and_deep_blue',
        strength: 'moderate',
        hueBlend: 0.24,
        softShadows: true,
        daylight: { sunElevation: -8, sunAzimuth: -92, moonElevation: 32, moonPhase: 0.65 },
        daylightFactor: 0.22,
        exposure: { meterAt: [-0.35, 1.1, 0.25], biasStops: 0.16 },
        white: 3100,
        artificialLevel: 1.0,
        settingBand: 'candlelit_room',
        focus: [-0.35, 1.1, 0.25],
      },
    },
    views: [
      { id: 'hero', target: [0.05, 1.40, -0.10], halfHeight: 2.85, azimuth: 34, elevation: 19 },
      { id: 'desk_window', target: [-0.75, 1.15, 0.35], halfHeight: 2.05, azimuth: 42, elevation: 15 },
      { id: 'intarsia_wall', target: [0.45, 1.35, -0.65], halfHeight: 2.35, azimuth: 18, elevation: 12 },
    ],
    acoustics: computeAcoustics(shell.userData.info, {
      floorMaterial: 'terracotta_brick',
      wallMaterial: 'walnut_intarsia_and_plaster',
      ceilingMaterial: 'coffered_walnut',
      typicalSources: ['quill_and_paper', 'book_pages', 'curtain_rustle', 'distant_piazza_bell'],
    }),
  });
}

// ── 5. Ottoman Medrese (1600 AD) ─────────────────────────────────────────────

/**
 * Classical Sinan-era Ottoman medrese cell and arcaded courtyard threshold (1600 AD).
 * Features a square domed bay on pendentives with a drum window ring, a two-bay pointed
 * Ottoman portico arcade, dense turned `window.mashrabiya` & carved stone `window.jali`
 * screens casting geometric shadow nets across an Ottoman divan and woven kilim rug,
 * Iznik ceramic flasks, enamelled hanging `mosque_lamp` heirloom with pendulum swing,
 * bronze mangal brazier fire, and low timber reading table with brass tray and manuscripts.
 */
export function createOttomanMedreseSetting(K, parent, opts = {}) {
  const cellW = 4.40;
  const cellD = 4.40;
  const porchD = 1.35;
  const springY = 3.15;

  const shell = composeShell(K, parent, {
    prefix: 'OttomanMedrese',
    name: opts.name,
    setting: { era: [1530, 1700], year: 1600, culture: ['ottoman', 'islamic'], style: 'ottoman', space: 'indoor' },
    allow: ['column.nasrid'],
    grid: { x: [cellW], z: [cellD, porchD], storeys: [springY] },
    floor: { type: 'flagstone', size: 0.72, seed: 21 },
    parts: [
      { part: 'dome', id: 'dome', type: 'pendentive', cell: [0, 0], y: springY, side: cellW, drum: 0.48, windows: 12 },
      { part: 'arcade', id: 'porticoArcade', style: 'ottoman', line: { axis: 'x', at: 1, from: 0, to: 1 }, bays: 2, pitch: cellW / 2, springY: 2.15, depth: 0.40 },
    ],
    walls: {
      back: {
        type: 'ashlar',
        height: springY + 0.16,
        thickness: 0.26,
        course: 0.46,
        block: 1.10,
        openings: [
          { id: 'door', kind: 'doorway', u: -1.32, w: 0.96, h: 2.48, profile: 'round' },
          { id: 'niche_left', kind: 'niche', u: 0.18, v: 0.94, w: 0.68, h: 1.08, recessDepth: 0.30 },
          { id: 'niche_right', kind: 'niche', u: 1.32, v: 0.94, w: 0.68, h: 1.08, recessDepth: 0.30 },
        ],
      },
      left: {
        type: 'ashlar',
        height: springY + 0.16,
        thickness: 0.22,
        course: 0.46,
        block: 1.10,
        openings: [
          { id: 'mashrabiya_win', kind: 'window', u: 1.25, sill: 0.86, w: 1.04, h: 1.56 },
          { id: 'jali_win', kind: 'window', u: -0.35, sill: 0.96, w: 0.74, h: 1.28 },
        ],
      },
      right: { type: 'ashlar', height: springY + 0.16, thickness: 0.22 },
      front: { type: 'ashlar', height: springY + 0.16, thickness: 0.22 },
    },
    walk: [[1.05, 2.25], [1.05, 0.85], [0.75, -0.55], [0.45, -1.80], [-0.95, -1.80]],
  }, opts);

  const b = createSettingBuilder(K, shell, {
    wind: { speed: 2.0, toward: 66, gustiness: 0.6, roughness: 'suburb', indoorScale: 0.34, seed: 47 },
  });

  // Fitted carved wooden cell door + dense mashrabiya & carved jali geometric lattice windows
  const door = b.fit('medrese_door', 'door', createDoor, { variant: 'door.carved_leaf', swing: 'in' }, 'door');
  door.userData.api.setOpen(0.16);

  const mash = b.fit('mashrabiya', 'mashrabiya_win', createWindow, { variant: 'window.mashrabiya', projection: 0.26 }, 'window');
  mash.userData.api.setOpen?.(0.36);

  b.fit('jali_screen', 'jali_win', createWindow, { variant: 'window.jali' }, 'window');

  // Translucent ivory-gold Ottoman silk curtains framing the courtyard arcade threshold
  const silkRod = K.anchor(shell, `${shell.name}.arcadeSilk`, 0, 2.38, 1.24);
  K.rod(silkRod, K.m.bronzeDark, [-2.06, 0, 0], [2.06, 0, 0], 0.011, 14).name = `${shell.name}.silkRod`;
  const silkMat = K.mat('#E6D9BE', 0.72, 0.04, { name: 'ottomanSilkSheer', transparent: true, opacity: 0.64 });
  const silkL = K.dynamic(silkRod, `${shell.name}.silkL`, -2.02, -0.02, 0);
  const silkR = K.dynamic(silkRod, `${shell.name}.silkR`, 2.02, -0.02, 0);
  b.addDrapePanel('arcade_silk_left', silkL, silkMat, { w: 0.92, drop: 2.26, s: 1, folds: 7, fullness: 1.78, gather: 0.34, areal: 0.14, back: 0.10, seed: 13 });
  b.addDrapePanel('arcade_silk_right', silkR, silkMat, { w: 0.92, drop: 2.26, s: -1, folds: 7, fullness: 1.78, gather: 0.34, areal: 0.14, back: 0.10, seed: 19 });

  // Restrained Iznik cobalt-turquoise ceramic tile dado accents along the back ashlar wall
  const iznik = K.anchor(shell, `${shell.name}.iznikTiles`);
  const iznikCobalt = K.mat('#234A6E', 0.32, 0.04, { name: 'iznikCobalt' });
  const iznikTurquoise = K.mat('#2E7678', 0.30, 0.04, { name: 'iznikTurquoise' });
  const zBack = -shell.userData.info.depth / 2 + 0.012;
  K.boxOn(iznik, iznikCobalt, 0.76, 0.18, zBack, 2.66, 0.68, 0.018).name = `${shell.name}.iznik.dado`;
  K.boxOn(iznik, iznikTurquoise, 0.76, 0.86, zBack + 0.002, 2.66, 0.065, 0.022).name = `${shell.name}.iznik.borderTop`;
  K.boxOn(iznik, iznikTurquoise, 0.76, 0.12, zBack + 0.002, 2.66, 0.06, 0.022).name = `${shell.name}.iznik.borderBot`;

  // Woven Ottoman kilim rug laid centrally inside the domed cell
  const rug = createWovenRug(K, shell, {
    name: `${shell.name}.kilimRug`,
    width: 2.86,
    depth: 2.38,
    x: 0.18,
    z: -0.62,
    colors: { field: '#5C2C26', border: '#B98C4B', motif: '#CBB994', ground: '#243C54', center: '#7B3C2E' },
  });
  b.place('kilim_rug', 'decor', rug, 'decor.woven_rug');

  // Low Ottoman divan positioned directly beneath the mashrabiya lattice window
  const divan = createOttomanDivan(K, shell, {
    name: `${shell.name}.divan`,
    x: -1.66,
    z: -0.35,
    yaw: PI / 2,
    wood: 'walnut',
    cover: 'umber.shaded',
  });
  b.place('ottoman_divan', 'sofa', divan);
  b.addSeatsFrom('divan', divan, 'Ottoman divan');

  // Low carved study table in front of the divan with brass tray, open manuscripts & quill
  const lowTable = createKangTable(K, shell, {
    name: `${shell.name}.lowTable`,
    x: -0.25,
    z: -0.45,
    yaw: PI / 2,
    wood: 'walnut',
  });
  b.place('low_table', 'table', lowTable);

  const tray = buildBrassTray(K, null, { name: `${shell.name}.brassTray`, radius: 0.15 });
  b.seatOn('brass_tray', 'vessel', tray, lowTable, { u: 0.76, v: 0.34, yaw: 0 });

  const folio = createCodex(K, null, { variant: 'book.printed_folio_1623', name: `${shell.name}.manuscript` });
  b.seatOn('open_manuscript', 'book', folio, lowTable, { u: 0.28, v: 0.48, yaw: 0.04 });

  const quill = createWritingInstrument(K, null, { variant: 'quill', name: `${shell.name}.reedPen` });
  b.seatOn('calligraphy_pen', 'book', quill, lowTable, { u: 0.74, v: 0.78, yaw: -0.12 });

  // Iznik ceramic bottles in the recessed arched wall niches
  const iznikA = createVessel(K, null, { variant: 'bottle_iznik', height: 0.38, name: `${shell.name}.iznikFlaskA` });
  b.seatOn('iznik_niche_right', 'vessel', iznikA, shell, { surfaceId: `${shell.name}.niche_right`, u: 0.50, v: 0.55, yaw: 0.2 });

  const iznikB = createVessel(K, null, {
    variant: 'bottle_iznik',
    height: 0.34,
    content: { fill: 0.5, fluid: 'water' },
    name: `${shell.name}.iznikFlaskB`,
  });
  arrangeStems(K, iznikB, { stems: [{ kind: 'olive', count: 3, length: 0.54 }], seed: 14 });
  b.seatOn('iznik_niche_left', 'vessel', iznikB, shell, { surfaceId: `${shell.name}.niche_left`, u: 0.50, v: 0.55, yaw: -0.15 });

  // Bronze Ottoman mangal brazier fire warming the stone cell
  b.addFire('mangal_brazier', {
    kind: 'brazier',
    x: 1.38,
    z: -1.72,
    smoke: true,
    embers: true,
    seed: 19,
  });

  // Enamelled hanging mosque lamp suspended from the pendentive dome crown (earlier heirloom allowed)
  b.addHangingLight('mosque_lamp', 'mosque_lamp', {
    x: 0.0,
    z: -0.68,
    ceilingY: springY + cellW / 2 + 0.38,
    over: 'walkway',
    drop: 3.42,
    swingDisturbance: [{ at: 0.5, kind: 'gust', speed: 1.6, duration: 2.0, toward: [0.85, 0.45] }],
  });

  // Subtle sunbeam motes drifting through the mashrabiya lattice
  b.addSunbeamMotes('mashrabiya_motes', { x: -0.75, y: 1.45, z: -0.75, width: 2.4, height: 2.0, depth: 2.4, count: 42, seed: 53 });

  // Staging & reserved slots
  b.addStand('arcade_threshold', [1.10, 0, 2.15], 2.95, 'Under Ottoman courtyard arcade');
  b.addStand('by_brazier', [0.58, 0, -1.25], 0.85, 'Warming by mangal brazier');
  b.addStand('courtyard_entry', [-1.25, 0, -1.65], 0.35, 'Entering medrese cell');

  b.addSlot({ id: 'tray_cup', family: 'vessel', surface: 'low_table', uv: [0.76, 0.50], yaw: 0, clearance: 0.15, note: 'Coffee or sherbet cup on the brass tray' });
  b.addSlot({ id: 'courtyard_bench', family: 'sofa', at: [-1.10, 0, 2.22], yaw: 0, clearance: 0.9, note: 'Portico gallery seating' });

  return b.finalize({
    id: 'ottoman_medrese',
    label: 'Ottoman Medrese Cell & Arcade',
    notes: 'Sinan-era Ottoman medrese cell (1600 AD; 15th-c. enamelled mosque_lamp allowed as prized endowment heirloom) with pendentive dome, pointed arcade, mashrabiya lattice shadows, Ottoman divan, Iznik flasks, and mangal brazier.',
    customAllow: ['chandelier.mosque_lamp'],
    defaultLighting: 'medrese_afternoon',
    lightingPresets: {
      medrese_afternoon: {
        label: 'Anatolian Lattice Afternoon',
        year: 1600,
        hue: 'warm_key_cool_shadow',
        strength: 'restrained',
        hueBlend: 0.18,
        softShadows: true,
        daylight: { sunElevation: 32, sunAzimuth: -84, cloud: 0.08 },
        daylightFactor: 0.20,
        exposure: { keyLux: 13500, biasStops: 0.34 },
        white: 5100,
        artificialLevel: 0.95,
        fireLevel: 0.85,
        shaftCols: 3,
        shaftRows: 3,
        shaftVisibility: 24,
        shaftGain: 0.95,
        settingBand: 'daylit_room',
        focus: [-0.25, 0.95, -0.55],
      },
      lantern_evening: {
        label: 'Mosque-Lamp & Brazier Night',
        year: 1600,
        hue: 'firelight_and_deep_blue',
        strength: 'moderate',
        hueBlend: 0.26,
        softShadows: true,
        daylight: { sunElevation: -9, sunAzimuth: -88, moonElevation: 38, moonPhase: 0.75 },
        daylightFactor: 0.22,
        exposure: { meterAt: [-0.25, 1.0, -0.55], biasStops: 0.14 },
        white: 3100,
        artificialLevel: 1.0,
        fireLevel: 1.0,
        settingBand: 'firelit_room',
        focus: [-0.25, 1.0, -0.55],
      },
    },
    views: [
      { id: 'hero', target: [0.0, 1.95, -0.25], halfHeight: 3.65, azimuth: 32, elevation: 18 },
      { id: 'divan_lattice', target: [-0.45, 1.15, -0.65], halfHeight: 2.35, azimuth: 38, elevation: 16 },
      { id: 'dome_crown', target: [0.0, 2.85, -0.65], halfHeight: 3.15, azimuth: 24, elevation: 10 },
    ],
    acoustics: computeAcoustics(shell.userData.info, {
      floorMaterial: 'limestone_flagstone_and_wool_kilim',
      wallMaterial: 'ashlar_and_iznik_tile',
      ceilingMaterial: 'plastered_pendentive_dome',
      typicalSources: ['brazier_crackle', 'courtyard_fountain', 'manuscript_turn', 'wooden_lattice_creak'],
    }),
  });
}

// ── 6. Japanese Washitsu (1965 AD) ───────────────────────────────────────────

/**
 * Eight-mat Japanese washitsu and cypress engawa veranda (1965 AD sukiya room).
 * Built strictly on the tatami module (`TATAMI.general.short = 0.92 m`), featuring
 * sliding shoji screens casting crisp kumiko lattice shadows, raked karesansui gravel
 * wells, a tokonoma alcove with a kakemono scroll and studio ceramic ikebana vase,
 * low timber table paired with zaisu floor chairs, and a suspended ribbed paper lantern.
 */
export function createJapaneseWashitsuSetting(K, parent, opts = {}) {
  const half = TATAMI.general.short;
  const ground = -0.42;
  const H = 2.46;

  const shell = composeShell(K, parent, {
    prefix: 'JapaneseWashitsu',
    name: opts.name,
    setting: { era: [1951, 2020], year: 1965, culture: ['japanese'], style: 'shoin', space: 'indoor' },
    module: half,
    grid: { x: [1.15, 4], z: [4, 1.15], storeys: [H] },
    floor: { type: 'tatami', module: 'general', mats: 8, cells: [1, 0, 1, 0] },
    wells: [
      { cells: [0, 0, 0, 1], y: ground, floor: { type: 'raked_gravel' } },
      { cells: [1, 1, 1, 1], y: ground, floor: { type: 'raked_gravel' } },
    ],
    base: { drop: 0.60 },
    parts: [
      { part: 'screenBay', id: 'shoji', type: 'shoji', line: { axis: 'z', at: 1, from: 0, to: 1 }, open: 0.56, transom: 'lattice' },
      { part: 'engawa', id: 'sideWalk', line: { axis: 'z', at: 1, from: 0, to: 1, offset: -0.12 - half / 2 }, yaw: PI, depth: half, deckY: -ground - 0.02, height: 2.12, y: ground, eaves: false },
      { part: 'engawa', id: 'frontWalk', line: { axis: 'x', at: 1, from: 1, to: 2, offset: half / 2 + 0.004 }, depth: half, deckY: -ground - 0.02, y: ground, posts: false },
      { part: 'dais', id: 'stepStone', material: 'limestone', width: 0.74, depth: 0.34, height: 0.20, at: { x: 1.32, z: half * 2.575 - 0.18 }, y: ground },
      { part: 'joistCeiling', id: 'ceiling', cells: [1, 0, 1, 0], y: H, joist: 0.045, spacing: 0.455, beams: 0, material: 'cypress' },
    ],
    walls: {
      back: {
        type: 'post_plaster',
        height: H,
        openings: [
          { id: 'tokonoma', kind: 'niche', bay: 1, u: 0.55, v: 0.12, w: 1.72, h: 1.96, recessDepth: 0.46 },
        ],
      },
    },
    walk: [[1.92, 0.88], [0.54, 0.88], [-0.62, 0.88]],
  }, opts);

  const b = createSettingBuilder(K, shell, {
    wind: { speed: 1.7, toward: 74, gustiness: 0.52, roughness: 'parkland', indoorScale: 0.35, seed: 61 },
  });

  // Woven bamboo sudare sun-blind hung across the upper open shoji veranda bay, swaying in the breeze
  const sudare = buildBambooSudare(K, shell, {
    name: `${shell.name}.verandaSudare`,
    x: -1.24,
    y: 2.02,
    z: -0.45,
    yaw: PI / 2,
    width: 1.52,
    drop: 0.44,
  });
  b.place('veranda_sudare', 'decor', sudare, null);
  b.addUpdater((t) => {
    sudare.userData.api.setWind(t, b.airAt);
  });

  // Tokonoma hanging kakemono scroll & minimalist ikebana branch arrangement in stoneware studio vase
  const scroll = buildKakemonoScroll(K, shell, {
    name: `${shell.name}.tokonomaScroll`,
    x: 1.08,
    y: 0.78,
    z: -shell.userData.info.depth / 2 - 0.43,
    width: 0.46,
    height: 1.08,
  });
  b.place('tokonoma_scroll', 'decor', scroll, null);

  const ikebanaVase = createVessel(K, null, {
    variant: 'bottle_studio',
    height: 0.21,
    content: { fill: 0.55, fluid: 'water' },
    name: `${shell.name}.tokonomaVase`,
  });
  arrangeStems(K, ikebanaVase, {
    stems: [
      { kind: 'camellia', count: 2, length: 0.62 },
      { kind: 'olive', count: 2, length: 0.76 },
    ],
    seed: 11,
  });
  b.seatOn('tokonoma_vase', 'vessel', ikebanaVase, shell, { surfaceId: `${shell.name}.tokonoma`, u: 0.24, v: 0.55, yaw: 0.35 });

  // Staggered cypress chigaidana side shelf accent on the left of the tokonoma
  const shelf = K.anchor(shell, `${shell.name}.chigaidana`);
  const cypress = K.m.oak;
  const zBack = -shell.userData.info.depth / 2;
  K.boxOn(shelf, cypress, -0.62, 0.62, zBack + 0.16, 0.92, 0.028, 0.30).name = `${shell.name}.chigaidana.low`;
  K.boxOn(shelf, cypress, -0.44, 1.04, zBack + 0.16, 0.62, 0.028, 0.28).name = `${shell.name}.chigaidana.high`;
  K.boxOn(shelf, cypress, -0.74, 0.648, zBack + 0.16, 0.028, 0.392, 0.028).name = `${shell.name}.chigaidana.post`;

  // Low timber chabudai/kang table centred on the 8-mat tatami grid + paired zaisu floor chairs
  const lowTable = createKangTable(K, shell, {
    name: `${shell.name}.teaTable`,
    x: 0.54,
    z: -0.48,
    yaw: 0,
    wood: 'walnut',
  });
  b.place('tea_table', 'table', lowTable);

  const zaisuFront = createZaisu(K, shell, { name: `${shell.name}.zaisuFront`, wood: 'walnut', cover: 'linen' });
  pairSeating(zaisuFront, lowTable, { yaw: 0, reach: 0.24, move: true });
  b.place('zaisu_front', 'chair', zaisuFront);
  b.addSeatsFrom('zaisu_front', zaisuFront, 'Front zaisu seat');

  const zaisuBack = createZaisu(K, shell, { name: `${shell.name}.zaisuBack`, wood: 'walnut', cover: 'linen' });
  pairSeating(zaisuBack, lowTable, { yaw: PI, reach: 0.24, move: true });
  b.place('zaisu_back', 'chair', zaisuBack);
  b.addSeatsFrom('zaisu_back', zaisuBack, 'Back zaisu seat');

  // Tabletop tea & study pieces (glass tea vessel, studio bud vessel, bound journal, pencil)
  const teaGlass = createVessel(K, null, {
    variant: 'cylinder_glass',
    height: 0.14,
    content: { fill: 0.55, fluid: 'water' },
    name: `${shell.name}.teaGlass`,
  });
  b.seatOn('table_tea_vessel', 'vessel', teaGlass, lowTable, { u: 0.24, v: 0.44, yaw: 0 });

  const budVase = createVessel(K, null, {
    variant: 'bud_vase_smaland',
    height: 0.16,
    content: { fill: 0.48, fluid: 'water' },
    name: `${shell.name}.budVase`,
  });
  b.seatOn('table_bud_vase', 'vessel', budVase, lowTable, { u: 0.78, v: 0.34, yaw: 0 });

  const journal = createCodex(K, null, { variant: 'book.bound_notebook_1900', name: `${shell.name}.journal` });
  b.seatOn('table_journal', 'book', journal, lowTable, { u: 0.48, v: 0.52, yaw: -0.08 });

  const pencil = createWritingInstrument(K, null, { variant: 'pencil', name: `${shell.name}.pencil` });
  b.seatOn('table_pencil', 'book', pencil, lowTable, { u: 0.78, v: 0.74, yaw: 0.38 });

  // Ribbed Akari paper lantern hanging cleanly over the low timber table with veranda breeze swing
  b.addHangingLight('paper_lantern', 'paper_lantern', {
    x: 0.54,
    z: -0.48,
    ceilingY: H - 0.02,
    over: 'table',
    tableY: 0.29,
    drop: 0.98,
    swingDisturbance: [{ at: 0.3, kind: 'gust', speed: 1.7, duration: 1.9, toward: [0.95, 0.25] }],
  });

  // Staging anchors & reserved slots
  b.addStand('veranda_gaze', [-1.52, -0.02, -0.45], 1.25, 'Standing on cypress engawa in open shoji frame');
  b.addStand('tokonoma_view', [1.42, 0, -1.18], 2.75, 'Admiring tokonoma alcove');
  b.addStand('tatami_entry', [1.65, 0, 0.68], -1.35, 'Stepping onto tatami');

  b.addSlot({ id: 'tokonoma_incense', family: 'vessel', surface: shell.name, surfaceId: `${shell.name}.tokonoma`, uv: [0.78, 0.55], yaw: 0, clearance: 0.24, note: 'Right tokonoma incense burner or vessel' });
  b.addSlot({ id: 'table_teapot', family: 'vessel', surface: 'tea_table', uv: [0.24, 0.72], yaw: 0, clearance: 0.16, note: 'Low table teapot spot' });

  return b.finalize({
    id: 'japanese_washitsu',
    label: 'Japanese Washitsu & Engawa',
    notes: 'Eight-mat sukiya washitsu (1965 AD) on the 0.92 m tatami module with open sliding shoji lattice, raked gravel garden, tokonoma scroll & ikebana stoneware vase, paired zaisu & kang table, and Akari paper lantern.',
    defaultLighting: 'shoji_afternoon',
    lightingPresets: {
      shoji_afternoon: {
        label: 'Afternoon Lattice Shadows',
        year: 1965,
        hue: 'warm_key_cool_shadow',
        strength: 'restrained',
        hueBlend: 0.14,
        softShadows: true,
        daylight: { sunElevation: 23, sunAzimuth: -78, cloud: 0.08 },
        daylightFactor: 0.16,
        exposure: { keyLux: 14500, biasStops: 0.34 },
        white: 5300,
        glow: 0.52,
        artificialLevel: 0.35,
        windowShafts: false,
        settingBand: 'daylit_room',
        focus: [0.54, 0.75, -0.48],
      },
      lantern_twilight: {
        label: 'Paper Lantern Twilight',
        year: 1965,
        hue: 'moon_and_candle',
        strength: 'moderate',
        hueBlend: 0.22,
        softShadows: true,
        daylight: { sunElevation: -7, sunAzimuth: -86, moonElevation: 36, moonPhase: 0.65 },
        daylightFactor: 0.28,
        exposure: { meterAt: [0.54, 0.85, -0.48], biasStops: 0.12 },
        white: 3300,
        glow: 0.08,
        artificialLevel: 1.0,
        windowShafts: false,
        settingBand: 'electric_home',
        focus: [0.54, 0.85, -0.48],
      },
    },
    views: [
      { id: 'hero', target: [0.15, 0.88, -0.15], halfHeight: 2.68, azimuth: 36, elevation: 20 },
      { id: 'tokonoma', target: [0.65, 0.95, -0.85], halfHeight: 1.95, azimuth: 24, elevation: 14 },
      { id: 'engawa_shoji', target: [-0.45, 0.95, -0.25], halfHeight: 2.25, azimuth: 44, elevation: 16 },
    ],
    acoustics: computeAcoustics(shell.userData.info, {
      floorMaterial: 'woven_rush_tatami',
      wallMaterial: 'earth_plaster_and_washi_paper',
      ceilingMaterial: 'cypress_planks',
      extraSurfaces: [{ material: 'raked_granite_gravel', area: 9.8 }],
      typicalSources: ['shoji_slide', 'garden_wind', 'tea_pour', 'distant_cicada'],
    }),
  });
}
