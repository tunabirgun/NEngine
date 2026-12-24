/**
 * Synthetic pixel-verification scenes for surround shading (F2a):
 *   frame 0: floor + wall corner at halfHeight = 1.4 m (mid luminance ~0.22)
 *   frame 1: same corner at 2x zoom (halfHeight = 0.7 m)
 *   frame 2: single tilted flat plate covering the entire viewport including all 4 borders
 *   frame 3: 0.32 m box resting on an open floor (near darkening vs 0.8 m away)
 *   frame 4: bright-lit corner (linear luminance > 0.9, verifies direct-light luminance fade)
 */

import * as T from 'three';
import { composeLighting, createAtelier, createDirector, createTheme } from '../../src/core/index.js';

export const CORNER_WIDE_CAM = Object.freeze({
  target: [0, 0.25, 0],
  azimuth: 0,
  elevation: 28,
  halfHeight: 1.4,
  distance: 16,
  near: 0.5,
  far: 40,
  ccMatte: 0,
});

export const CORNER_ZOOM_CAM = Object.freeze({
  ...CORNER_WIDE_CAM,
  halfHeight: 0.7,
});

export const PLATE_CAM = Object.freeze({
  target: [0, 0, 0],
  azimuth: 22,
  elevation: 24,
  halfHeight: 1.2,
  distance: 16,
  near: 0.5,
  far: 40,
  ccMatte: 0,
});

export const BOX_CAM = Object.freeze({
  target: [0, 0.1, 0],
  azimuth: 0,
  elevation: 42,
  halfHeight: 1.2,
  distance: 16,
  near: 0.5,
  far: 40,
  ccMatte: 0,
});

export function createScene({ width = 480, height = 480 } = {}) {
  const theme = createTheme('night_study', { id: 'surround_test', outline: { color: '#E6E2DA', opacity: 0 } });
  const K = createAtelier(theme);
  // Even, shadow-free illumination with linear luminance ~0.22 so surround shading is measured cleanly.
  const light = composeLighting('archivalDaylight', {
    hemi: { sky: [0.75, 0.75, 0.75], ground: [0.55, 0.55, 0.55], intensity: 0.85 },
    key: { color: [0.9, 0.9, 0.9], intensity: 0.25, dir: [0.2, 0.9, 0.35] },
    fill: { color: [0.8, 0.8, 0.8], intensity: 0.1, dir: [-0.4, 0.6, 0.5] },
    shadowSpan: 8,
  });
  // Bright direct sunlight corner (linear luminance > 1.0) so smoothstep(0.25, 0.9, lum) fades shading out.
  const brightLight = composeLighting('archivalDaylight', {
    hemi: { sky: [1, 1, 1], ground: [0.9, 0.9, 0.9], intensity: 2.2 },
    key: { color: [1, 1, 1], intensity: 3.4, dir: [0.15, 0.85, 0.5] },
    fill: { color: [1, 1, 1], intensity: 1.4, dir: [-0.2, 0.6, 0.7] },
    shadowSpan: 8,
  });

  const matte = () => K.mat('#B8B2A6', 0.95, 0);
  const brightMatte = () => K.mat('#F2F0EC', 0.95, 0);

  const cornerRoot = new T.Group();
  cornerRoot.name = 'corner';
  K.box(cornerRoot, matte(), 0, -0.05, 1.5, 12, 0.1, 8).name = 'floor';
  K.box(cornerRoot, matte(), 0, 2.5, -0.05, 12, 5.0, 0.1).name = 'wall';

  const plateRoot = new T.Group();
  plateRoot.name = 'plate';
  K.box(plateRoot, matte(), 0, -0.05, 0, 18, 0.1, 18).name = 'flat_plate';

  const boxRoot = new T.Group();
  boxRoot.name = 'box_scene';
  K.box(boxRoot, matte(), 0, -0.05, 0, 14, 0.1, 14).name = 'floor';
  K.box(boxRoot, matte(), 0, 0.16, 0, 0.32, 0.32, 0.32).name = 'cube';

  const brightCornerRoot = new T.Group();
  brightCornerRoot.name = 'bright_corner';
  K.box(brightCornerRoot, brightMatte(), 0, -0.05, 1.5, 12, 0.1, 8).name = 'floor';
  K.box(brightCornerRoot, brightMatte(), 0, 2.5, -0.05, 12, 5.0, 0.1).name = 'wall';

  const worlds = [
    { name: 'corner_wide', root: cornerRoot, lighting: () => light, update() {} },
    { name: 'plate', root: plateRoot, lighting: () => light, update() {} },
    { name: 'box_scene', root: boxRoot, lighting: () => light, update() {} },
    { name: 'bright_corner', root: brightCornerRoot, lighting: () => brightLight, update() {} },
  ];

  const segments = [
    { world: 'corner_wide', start: 0, end: 60, shots: [{ type: 'hold', start: 0, end: 60, from: CORNER_WIDE_CAM, to: CORNER_WIDE_CAM }] },
    { world: 'corner_wide', start: 60, end: 120, shots: [{ type: 'hold', start: 60, end: 120, from: CORNER_ZOOM_CAM, to: CORNER_ZOOM_CAM }] },
    { world: 'plate', start: 120, end: 180, shots: [{ type: 'hold', start: 120, end: 180, from: PLATE_CAM, to: PLATE_CAM }] },
    { world: 'box_scene', start: 180, end: 240, shots: [{ type: 'hold', start: 180, end: 240, from: BOX_CAM, to: BOX_CAM }] },
    { world: 'bright_corner', start: 240, end: 300, shots: [{ type: 'hold', start: 240, end: 300, from: CORNER_WIDE_CAM, to: CORNER_WIDE_CAM }] },
  ];

  const director = createDirector({
    theme,
    width,
    height,
    fps: 60,
    worlds,
    segments,
    shadows: false,
  });

  const { evaluate } = director;
  director.evaluate = (n) => evaluate(n * 60 + 30);
  return { director };
}
