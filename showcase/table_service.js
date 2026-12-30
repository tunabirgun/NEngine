/** Eight service pieces on two tiers of a tiled café counter. */
import { core, library as L } from '../src/index.js';

export function createScene({ width = 1440, height = 810, fps = 60, shadows = true } = {}) {
  const theme = core.createTheme('night_study', { outline: { opacity: 0 } });
  const K = core.createAtelier(theme), root = K.group();
  const { brass, walnut, travertine, zellige } = K.m;
  const panel = K.mat('#244E49', 0.74);
  K.roundedBox(root, walnut, 0, -0.069, 0, 1.6, 0.10, 0.69);
  K.roundedBox(root, travertine, 0, -0.010, 0, 1.62, 0.020, 0.696, { radius: 0.003 });
  K.box(root, brass, 0, -0.023, 0.346, 1.6, 0.0025, 0.002);
  K.roundedBox(root, walnut, 0, 0.028, -0.155, 1.59, 0.056, 0.293, { radius: 0.003 });
  K.box(root, brass, 0, 0.044, -0.008, 1.58, 0.0018, 0.002);
  K.box(root, panel, 0, 0.060, -0.154, 1.59, 0.008, 0.306);
  K.box(root, panel, 0, 0.22, -0.314, 1.62, 0.44, 0.024);
  K.box(root, zellige, 0, 0.58, -0.333, 1.62, 0.31, 0.06);
  K.roundedBox(root, walnut, 0, 0.413, -0.301, 1.62, 0.019, 0.024, { radius: 0.003 });
  K.box(root, brass, 0, 0.413, -0.288, 1.62, 0.002, 0.002);
  for (const x of [-0.458, -0.158, 0.158, 0.458]) {
    K.roundedBox(root, walnut, x, 0.227, -0.295, 0.014, 0.354, 0.018, { radius: 0.003 });
    K.box(root, brass, x, 0.227, -0.285, 0.0015, 0.354, 0.002);
  }
  const pieces = new Map();
  for (const [variant, x, fluid, volumeMl] of [
    ['waterCarafe', -0.285, 'sparklingWater', 635], ['pitcher', -0.025, 'lemonade', 722],
    ['wineCarafe', 0.267, 'wine', 512],
  ]) {
    pieces.set(variant, L.createCarafe(K, root, { name: variant, variant, x, y: 0.064, z: -0.125, fluid, volumeMl }));
  }
  for (const [variant, x, volumeMl, saucer] of [
    ['stoneware', -0.371, 247, false], ['teaGlass', -0.19, 111, true], ['teacup', -0.026, 176, true],
    ['latte', 0.184, 290, false], ['demitasse', 0.325, 46, true],
  ]) {
    pieces.set(variant, L.createCup(K, root, { name: variant, variant, x, z: 0.135, yaw: -0.23, volumeMl, saucer }));
  }
  K.applyShadowDefaults(root);
  const light = core.composeLighting('archivalDaylight', {
    hemi: { intensity: 0.75 }, key: { color: [1, 0.91, 0.77], intensity: 3.45, dir: [-0.53, 0.85, 0.44] },
    fill: { intensity: 0.65 }, shadowSpan: 1.5, keyShadow: { angularSize: 0.1 },
  });
  const totalFrames = Math.round(6 * fps);
  const view = azimuth => ({ target: [0, 0.134, 0], halfHeight: Math.max(0.238, 0.512 * height / width),
    azimuth, elevation: 18, distance: 3, near: 0.1, far: 10, ccMatte: 0 });
  const director = core.createDirector({
    theme, width, height, fps, shadows, lighting: { softShadows: true },
    worlds: [{ name: 'Service', root, lighting: () => light, update({ tLocal }) {
      for (const piece of pieces.values()) {
        const visual = piece.userData.api.fluidVisual;
        visual.setState({ volumeMl: visual.initialVolumeMl, time: tLocal });
      }
    } }],
    segments: [{ world: 'Service', start: 0, end: totalFrames,
      shots: [{ type: 'glide', start: 0, end: totalFrames, from: view(-9), to: view(9) }] }],
  });
  director.scene.environment = core.createStudioEnvironment();
  director.scene.environmentIntensity = 0.55;
  return { root, director, pieces, totalFrames, fps };
}

export default createScene;
