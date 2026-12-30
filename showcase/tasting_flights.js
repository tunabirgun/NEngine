/** The same brass taps, glass and 202 mL measure for every drink. */
import { core, characters as C, kinematics as D, library as L } from '../src/index.js';
import { thinGlass } from '../src/characters/tea_liquid.js';
import { fitText } from '../src/library/streetscape/lettering.js';
import { createSheetAtlas } from '../src/library/streetscape/atlas.js';
import { move } from '../src/library/streetscape/raster.js';

export const flights = Object.freeze([
  ['sparklingWater', 'orangeJuice', 'smoothie', 'cappuccino'],
  ['espresso', 'latte', 'matcha', 'hotChocolate'],
  ['cola', 'gingerAle', 'lemonade', 'appleJuice'],
  ['milk', 'oatMilk', 'milkshake', 'ayran'],
  ['lager', 'stout', 'beer', 'cider'],
  ['wine', 'roseWine', 'whiteWine', 'champagne'],
  ['whiskey', 'vodka', 'rum', 'liquor'],
  ['coffee', 'tea', 'water', 'sparklingWater'],
].map(row => Object.freeze(row)));

const SECONDS = 4.2;
const label = id => id === 'roseWine' ? 'ROSÉ WINE' : id.replace(/[A-Z]/g, c => ' ' + c).toUpperCase();

function nameplate(K, root, atlas, fluid, x) {
  const w = 0.115, h = 0.022;
  const face = atlas.face(w, h, s => {
    const lettering = fitText('roman', label(fluid), w - 0.012, { cap: 0.009, tracking: 0.055 });
    s.each(() => [24, 61, 58]);
    s.text(move(lettering.contours, (w - lettering.width) / 2, (h + lettering.cap) / 2), '#FFF0CA');
  }, { ppm: 4600 });
  K.roundedBox(root, K.m.brass, x, -0.029, 0.083, w + 0.004, h + 0.004, 0.006, { radius: 0.002 });
  atlas.box(root, '#A97C45', x, -0.029, 0.086, w, h, 0.001, { faces: { pz: face } });
}

function glassAt(K, root, fluid, x) {
  const cup = L.createTumbler(K, root, { x, y: 0, z: 0, glass: thinGlass(K), name: fluid, level: 0 });
  const glint = K.mat('#D2EAE7', 0.13, 0.20, { transparent: true, opacity: 0.63, depthWrite: false });
  K.ring(cup, glint, 0, 0.0834, 0, 0.042, 0.00095, 64).renderOrder = 7;
  K.ring(cup, glint, 0, 0.0015, 0, 0.0343, 0.0011, 64).renderOrder = 7;
  const body = C.createFluidVesselVisual(K, cup, { fluid, fill: 0, segments: 72 });
  const jet = C.createPourStreamMesh(K, cup, { fluid, samples: 24, radialSegments: 16 });
  const opts = { tStart: 0.24, fluid, volumeMl: 202, samples: 24 };
  const at = [0, 0.161, 0], launch = [0, -1.12, 0];
  function update(t) {
    // The glass fills while the jet is falling. Solve for the height of
    // impact at this instant from the arriving volume, even on a seek.
    let height = body.profile.yMin, stream = null;
    for (let i = 0; i < 6; i++) {
      stream = D.evalPourStream(at, launch, height, t, opts, stream);
      const next = D.vesselHeightForFill(body.profile, stream.volumeArrived * 1e6 / body.profile.capacityMl);
      if (Math.abs(next - height) < 1e-7) break;
      height = next;
    }
    const state = body.setState({ volumeMl: stream.volumeArrived * 1e6, time: Math.max(0, t - opts.tStart) });
    jet.setState(stream);
    return { fluid, state, stream };
  }
  return { body, jet, update };
}

export function createScene({ width = 1440, height = 810, fps = 60, shadows = true } = {}) {
  const theme = core.createTheme('night_study', { outline: { opacity: 0 } });
  const K = core.createAtelier(theme), root = K.group(), atlas = createSheetAtlas(K);
  const { brass, walnut, travertine, zellige } = K.m;
  const enamel = K.mat('#194D49', 0.52);
  K.box(root, walnut, 0, -0.066, -0.05, 1.26, 0.108, 0.26);
  K.roundedBox(root, travertine, 0, -0.006, -0.05, 1.28, 0.012, 0.289, { radius: 0.002 });
  K.box(root, brass, 0, -0.052, 0.081, 1.26, 0.002, 0.003);
  K.box(root, zellige, 0, 0.196, -0.146, 1.26, 0.4, 0.02);
  K.box(root, enamel, 0, 0.232, -0.05, 1.26, 0.085, 0.182);
  K.box(root, brass, 0, 0.198, 0.041, 1.26, 0.003, 0.002);
  const slot = i => (i - 1.5) * 0.143;
  for (let i = 0; i < 4; i++) {
    const x = slot(i);
    K.lathe(root, brass, [[0.01, 0.16], [0.013, 0.16], [0.013, 0.164], [0.012, 0.165],
      [0.012, 0.178], [0.017, 0.183], [0.020, 0.184], [0.020, 0.19], [0.01, 0.19], [0.01, 0.16]], x, 0, 0, 48);
    K.cyl(root, enamel, x, 0.171, 0, 0.0125, 0.006, 48);
    K.ring(root, brass, x, 0, 0, 0.051, 0.00075, 64);
  }
  const rows = flights.map((row, index) => {
    const group = K.anchor(root, 'Flight ' + (index + 1));
    const labels = K.anchor(group, 'Enamel plaques');
    const glasses = row.map((id, i) => {
      nameplate(K, labels, atlas, id, slot(i));
      return glassAt(K, group, id, slot(i));
    });
    return { group, labels, glasses };
  });
  atlas.finish(...rows.map(row => row.labels));
  K.applyShadowDefaults(root);
  const frames = Math.round(SECONDS * fps), totalFrames = frames * rows.length;
  function pour(frame) {
    const index = Math.min(rows.length - 1, Math.max(0, Math.floor(frame / frames)));
    for (const row of rows) row.group.visible = row === rows[index];
    return rows[index].glasses.map(g => g.update((frame - index * frames) / fps));
  }
  pour(0);
  const light = core.composeLighting('archivalDaylight', {
    hemi: { intensity: 1.33 }, key: { color: [1, 0.91, 0.78], intensity: 3.6, dir: [0.65, 0.72, 0.82] },
    fill: { intensity: 1.18 }, shadowSpan: 0.84, keyShadow: { angularSize: 0.08 },
  });
  const camera = { target: [0, 0.058, 0], halfHeight: Math.max(0.139, 0.303 * height / width),
    azimuth: 0, elevation: 10, distance: 2, near: 0.1, far: 6, ccMatte: 0 };
  const shots = rows.map((_, i) => ({ type: 'hold', start: i * frames, end: (i + 1) * frames,
    from: camera, to: camera, transition: 'cut' }));
  const director = core.createDirector({ theme, width, height, fps, shadows,
    lighting: { softShadows: true }, worlds: [{ root, name: 'Taps', lighting: () => light, update: ({ frame }) => pour(frame) }],
    segments: [{ world: 'Taps', start: 0, end: totalFrames, shots }] });
  return { root, director, pour, rows, frames, totalFrames, fps };
}

export default createScene;
