/** At the tasting counter. At 60 fps the three sips centre on frames 174, 276 and 378. */
import { core, characters as C, library as L } from '../src/index.js';
import { thinGlass } from '../src/characters/tea_liquid.js';

export function createScene({ width = 1280, height = 720, fps = 60, fluid = 'lager', shadows = true } = {}) {
  const theme = core.createTheme('night_study', { id: 'tasting_counter', outline: { opacity: 0 } });
  const K = core.createAtelier(theme), root = K.group();
  root.name = 'TastingCounter';
  const person = C.createFigure(K, root, {
    name: 'Patron', height: 1.72, upperBody: 'articulated', hands: 'articulated', garments: 'continuous',
    coat: 'waistcoat', coatMat: K.mat('#255451', 0.78), shirtMat: K.mat('#D6DFD6', 0.82),
    trouserMat: K.mat('#34413F', 0.91), hair: 'swept', hairColor: '#4A3028', armPosture: 'relaxed',
  });
  const base = person.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  person.applyPose(base);
  const top = base.hips.dy + 0.06, surfaceY = top + 0.005;
  const { brass, walnut, oak } = K.m;
  const green = K.mat('#214D47', 0.71), plaster = K.mat('#8EA79E', 0.91);
  const linen = K.mat('#DECFAC', 0.94);
  const wall = K.anchor(root, 'Panelling');
  K.box(wall, plaster, 0, 1.5, -1.15, 5.2, 3.2, 0.10);
  K.box(wall, green, -1.24, 1.5, 0.5, 0.12, 3.2, 3.2);
  for (const z of [-0.76, -0.32, 0.12, 0.56, 1, 1.44]) {
    K.roundedBox(wall, green, -1.17, 1.41, z, 0.055, 1.22, 0.038);
    K.box(wall, brass, -1.141, 1.41, z, 0.003, 1.13, 0.004);
  }
  for (const y of [0.83, 1.19, 1.89]) {
    K.box(wall, walnut, -1.072, y, 0.23, 0.22, 0.041, 2.55);
    K.box(wall, brass, -0.96, y, 0.23, 0.006, 0.009, 2.55);
  }
  for (let i = 0; i < 12; i++) {
    const z = -0.78 + i * 0.177;
    L.createBottle(K, wall, { variant: (i * 5) % 7, x: -1.055, y: 0.8505, z });
    if (i < 3 || i > 8) L.createBottle(K, wall, { variant: i + 1, x: -1.06, y: 1.2105, z });
  }
  K.roundedBox(root, walnut, 0, top - 0.104, 0.54, 2.3, 0.15, 0.55);
  K.roundedBox(root, oak, 0, top - 0.024, 0.54, 2.34, 0.048, 0.59, { radius: 0.007 });
  K.box(root, brass, 0, top - 0.022, 0.836, 2.33, 0.004, 0.003);
  L.createSnackDish(K, root, { x: -0.391, y: top, z: 0.475, kind: 'olives', radius: 0.072, bowl: green });

  // The brass inlay and light coaster mark the rest height before and after drinking.
  const glass = thinGlass(K);
  function sample(name, kind, x, z, volumeMl) {
    K.cyl(root, linen, x, top + 0.0025, z, 0.057, 0.005, 64);
    K.ring(root, brass, x, top + 0.005, z, 0.052, 0.00075, 64);
    const cup = L.createTumbler(K, root, { name, glass, level: 0, x, y: surfaceY, z });
    const body = C.createFluidVesselVisual(K, cup, { name: name + '.drink', fluid: kind, volumeMl, segments: 64 });
    K.ring(cup, K.mat('#B6CCC7', 0.13, 0.25, { transparent: true, opacity: 0.60, depthWrite: false }),
      0, 0.083, 0, 0.042, 0.00105, 64).renderOrder = 7;
    return { cup, body };
  }
  const initial = 226, sips = [32, 36, 40];
  const homePos = [-0.16, surfaceY, 0.36];
  const { cup, body } = sample('House', fluid, homePos[0], homePos[2], initial);
  const flight = [['water', 186], ['tea', 155], ['coffee', 118], ['whiskey', 74]]
    .map(([kind, volume], i) => sample(kind, kind, -0.008 + i * 0.144, 0.395 + 0.039 * i, volume));
  const seconds = 8.4, at = t => Math.round(t * fps), totalFrames = at(seconds);
  function pose(frame) {
    return C.applyDrinkSequence(person, base, {
      t: frame / fps, duration: seconds, vessel: cup, fluidVisual: body,
      homePos, surfaceY, volumeMl: initial, sips, fluid,
    });
  }
  pose(0);
  K.applyShadowDefaults(root);
  const light = core.composeLighting('archivalDaylight', {
    hemi: { intensity: 1.05 }, key: { color: [1, 0.88, 0.72], intensity: 3.4, dir: [0.55, 0.86, 0.65] },
    fill: { intensity: 1.17 }, shadowSpan: 2.3, keyShadow: { angularSize: 0.06 },
  });
  const lens = (target, h, azimuth, elevation) => ({
    target, halfHeight: h * Math.max(1, 1.65 * height / width), azimuth, elevation, distance: 6,
    near: 0.1, far: 16, ccMatte: 0,
  });
  const counter = lens([0.10, top + 0.061, 0.435], 0.232, 7, 18);
  const raised = lens([-0.05, 1.313, 0.15], 0.438, 41, 9);
  const mouth = lens([0, 1.536, 0.071], 0.228, 67, 7);
  const close = lens([0, 1.546, 0.095], 0.193, 78, 5);
  const finish = lens([-0.137, top + 0.057, 0.376], 0.135, 24, 13);
  const shots = [
    [0, 1.4, counter, counter], [1.4, 2.38, raised, raised],
    [2.38, 6.92, mouth, close], [6.92, 7.79, raised, raised], [7.79, seconds, finish, finish],
  ].map(([start, end, from, to]) => ({ type: from === to ? 'hold' : 'macro_push', start: at(start), end: at(end), from, to }));
  const world = { name: root.name, root, update: ({ frame }) => pose(frame), lighting: () => light };
  const director = core.createDirector({
    theme, width, height, fps, shadows, worlds: [world], lighting: { softShadows: true },
    segments: [{ world: world.name, start: 0, end: totalFrames, shots, transition: { mode: 'cut' } }],
  });
  director.scene.background.set('#365550');
  return { director, root, person, cup, body, flight, pose, fps, seconds, totalFrames, shots };
}

export default createScene;
