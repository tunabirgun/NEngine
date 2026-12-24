/**
 * Pixel-verification scene for shutter motion blur (F2b):
 *   Segment 0 (frames 0..59, world_move): bright square moving right at 20 px/frame
 *     on a dark matte floor with softShadows + a vertical mirror behind it.
 *   Segment 1 (frames 60..119, world_still, hard cut): still scene (blue wall + static box
 *     + mirror + softShadows) -> cut isolation + still parity within 1/255.
 *   Segment 2 (frames 120..179, world_pillar_pebble, NO mirror, softShadows: true):
 *     stationary pillar casting a soft floor shadow + distant moving pebble -> verifies
 *     soft shadows stay soft on moving frames without a mirror (Repair #5).
 *   Segment 3 (frames 180..239, world_loop_box, loop: true): periodic 60-frame moving box
 *     -> verifies frame 0 of a looped segment wraps negative moments from the end (Repair #7).
 *   Segment 4 (frames 240..299, world_nonloop_step, non-looped):
 *     - frame 240 (first frame): one-sided forward shutter [240, 240.5] (Repair #7)
 *     - frame 270: stationary red box appears by a step (`fLocal >= 30`) while a grey box moves
 *       above it -> verifies zero 50% ghost on step appearance.
 */

import * as T from 'three';
import { composeLighting, createAtelier, createDirector, createTheme } from '../../src/core/index.js';

export const SIZE = 480;
export const HALF_HEIGHT = 1.2; // 2.4 m over 480 px => 200 px/m => 20 px/f = 0.10 m/f
export const SPEED_M_PER_FRAME = 20 * ((2 * HALF_HEIGHT) / SIZE); // 0.10 m/frame

export const MOVE_CAM = Object.freeze({
  target: [0, 0.5, 0],
  azimuth: 0,
  elevation: 0,
  halfHeight: HALF_HEIGHT,
  distance: 12,
  near: 0.5,
  far: 40,
  ccMatte: 0,
});

export const STILL_CAM = Object.freeze({
  target: [0, 0.5, 0],
  azimuth: 18,
  elevation: 18,
  halfHeight: HALF_HEIGHT,
  distance: 12,
  near: 0.5,
  far: 40,
  ccMatte: 0,
});

export const PILLAR_CAM = Object.freeze({
  target: [0, 0.45, 0],
  azimuth: 0,
  elevation: 36,
  halfHeight: HALF_HEIGHT,
  distance: 12,
  near: 0.5,
  far: 40,
  ccMatte: 0,
});

export function createScene({ width = SIZE, height = SIZE, fps = 60 } = {}) {
  const theme = createTheme('night_study', { id: 'motion_blur_test', outline: { color: '#E6E2DA', opacity: 0.24 } });
  const K = createAtelier(theme);
  const light = composeLighting('archivalDaylight', {
    hemi: { sky: [0.8, 0.8, 0.8], ground: [0.4, 0.4, 0.4], intensity: 0.7 },
    key: { color: [1, 1, 1], intensity: 1.4, dir: [-0.3, 0.8, 0.5] },
    fill: { color: [0.8, 0.8, 0.8], intensity: 0.3, dir: [0.4, 0.5, 0.6] },
    keyShadow: { intensity: 0.8, angularSize: 0.025 },
    shadowSpan: 6,
  });

  // World 0: bright square moving right at 20 px/frame (0.10 m/frame), centered at x=0 on fLocal=20
  const moveRoot = new T.Group();
  moveRoot.name = 'world_move';
  K.box(moveRoot, K.mat('#262422', 0.95, 0), 0, 0.5, -1.2, 8, 5, 0.1).name = 'backdrop';
  const mover = K.box(moveRoot, K.mat('#E6DDD0', 0.9, 0), 0, 0.5, 0, 0.4, 0.4, 0.1);
  mover.name = 'mover';
  const mirror = K.mesh(moveRoot, new T.PlaneGeometry(1.6, 0.55), K.mat('#8C9AA0', 0.5, 0));
  mirror.position.set(0, 1.02, -0.5);
  mirror.rotation.x = 0.42;
  mirror.name = 'move_mirror';
  Object.assign(mirror.userData, { nxOpen: 'sheet', nxNoBake: true, nxMirror: { normal: [0, 0, 1] } });
  K.applyShadowDefaults(moveRoot);

  // World 1: still blue-walled room with static box & mirror (hard cut at frame 60)
  const stillRoot = new T.Group();
  stillRoot.name = 'world_still';
  K.box(stillRoot, K.mat('#284B7A', 0.95, 0), 0, 0.5, -1.2, 8, 5, 0.1).name = 'blue_wall';
  K.box(stillRoot, K.mat('#4C6070', 0.95, 0), 0, -0.05, 0, 8, 0.1, 8).name = 'floor';
  K.box(stillRoot, K.mat('#3578A8', 0.9, 0), 0, 0.25, 0, 0.5, 0.5, 0.5).name = 'static_box';
  const stillMirror = K.mesh(stillRoot, new T.PlaneGeometry(0.6, 0.7), K.mat('#8C9AA0', 0.5, 0));
  stillMirror.position.set(-0.65, 0.7, -0.4);
  stillMirror.name = 'still_mirror';
  Object.assign(stillMirror.userData, { nxOpen: 'sheet', nxNoBake: true, nxMirror: { normal: [0, 0, 1] } });
  K.applyShadowDefaults(stillRoot);

  // World 2: static pillar with soft shadow + moving pebble on the far right, NO mirror (Repair #5)
  const pillarRoot = new T.Group();
  pillarRoot.name = 'world_pillar_pebble';
  K.box(pillarRoot, K.mat('#B8B0A0', 0.95, 0), 0, -0.05, 0, 8, 0.1, 8).name = 'floor';
  K.box(pillarRoot, K.mat('#463C34', 0.9, 0), -0.65, 0.65, 0, 0.24, 1.3, 0.24).name = 'static_pillar';
  const pebble = K.box(pillarRoot, K.mat('#8C3D2B', 0.9, 0), 0.9, 0.08, 0.4, 0.14, 0.14, 0.14);
  pebble.name = 'moving_pebble';
  K.applyShadowDefaults(pillarRoot);

  // World 3: periodic 60-frame moving box (20 px/f across loop join at fLocal=0; Repair #7)
  const loopRoot = new T.Group();
  loopRoot.name = 'world_loop_box';
  K.box(loopRoot, K.mat('#1E1E1E', 0.95, 0), 0, 0.5, -1.2, 8, 5, 0.1).name = 'backdrop';
  const loopMover = K.box(loopRoot, K.mat('#DDD5C8', 0.9, 0), 0, 0.5, 0, 0.4, 0.4, 0.1);
  loopMover.name = 'loop_mover';
  K.applyShadowDefaults(loopRoot);

  // World 4: non-looped first-frame one-sided shutter + step appearance, double-blink ON/OFF, f=0 hide (Repair #12)
  const stepRoot = new T.Group();
  stepRoot.name = 'world_nonloop_step';
  K.box(stepRoot, K.mat('#1E1E1E', 0.95, 0), 0, 0.5, -1.2, 8, 5, 0.1).name = 'backdrop';
  const stepGrey = K.box(stepRoot, K.mat('#DDD5C8', 0.9, 0), 0, 0.78, 0, 0.36, 0.36, 0.1);
  stepGrey.name = 'step_grey';
  const stepRed = K.box(stepRoot, K.mat('#B8422E', 0.9, 0), 0, 0.18, 0, 0.36, 0.36, 0.1);
  stepRed.name = 'step_red';
  const blinkBox = K.box(stepRoot, K.mat('#B8422E', 0.9, 0), 0.55, 0.18, 0, 0.30, 0.30, 0.1);
  blinkBox.name = 'blink_box';
  K.applyShadowDefaults(stepRoot);

  // World 5: non-looped segment where box is visible at fLocal=0 and hides at fLocal=0.01 (Repair #12)
  const f0HideRoot = new T.Group();
  f0HideRoot.name = 'world_f0_hide';
  K.box(f0HideRoot, K.mat('#1E1E1E', 0.95, 0), 0, 0.5, -1.2, 8, 5, 0.1).name = 'backdrop';
  const f0Red = K.box(f0HideRoot, K.mat('#B8422E', 0.9, 0), 0, 0.5, 0, 0.4, 0.4, 0.1);
  f0Red.name = 'f0_red';
  K.applyShadowDefaults(f0HideRoot);

  const worlds = [
    {
      name: 'world_move',
      root: moveRoot,
      mirrors: [mirror],
      lighting: () => light,
      update({ fLocal }) {
        mover.position.x = (fLocal - 20) * SPEED_M_PER_FRAME;
      },
    },
    {
      name: 'world_still',
      root: stillRoot,
      mirrors: [stillMirror],
      lighting: () => light,
      update() {},
    },
    {
      name: 'world_pillar_pebble',
      root: pillarRoot,
      mirrors: [],
      lighting: () => light,
      update({ fLocal }) {
        pebble.position.z = 0.25 + 0.55 * Math.sin((fLocal / 24) * Math.PI * 2);
      },
    },
    {
      name: 'world_loop_box',
      root: loopRoot,
      mirrors: [],
      lighting: () => light,
      update({ fLocal }) {
        // Periodic smooth motion with 20 px/f velocity right across fLocal = 0 (mod 60):
        // x(f) = (A) * sin(2*pi*f/60), where dx/df at f=0 is A * 2*pi/60 = SPEED_M_PER_FRAME.
        const amp = (SPEED_M_PER_FRAME * 60) / (2 * Math.PI);
        loopMover.position.x = amp * Math.sin((fLocal / 60) * Math.PI * 2);
      },
    },
    {
      name: 'world_nonloop_step',
      root: stepRoot,
      mirrors: [],
      lighting: () => light,
      update({ fLocal }) {
        stepGrey.position.x = fLocal < 15
          ? fLocal * SPEED_M_PER_FRAME
          : (fLocal - 30) * SPEED_M_PER_FRAME;
        stepRed.visible = fLocal >= 30;
        // Double-blink ON around fLocal=40 [39.9, 40.1], OFF around fLocal=50 !(49.9..50.1)
        if (fLocal >= 35 && fLocal < 45) blinkBox.visible = fLocal >= 39.9 && fLocal <= 40.1;
        else if (fLocal >= 45) blinkBox.visible = !(fLocal >= 49.9 && fLocal <= 50.1);
        else blinkBox.visible = false;
      },
    },
    {
      name: 'world_f0_hide',
      root: f0HideRoot,
      mirrors: [],
      lighting: () => light,
      update({ fLocal }) {
        f0Red.visible = fLocal < 0.01;
      },
    },
  ];

  const segments = [
    { world: 'world_move', start: 0, end: 60, shots: [{ type: 'hold', start: 0, end: 60, from: MOVE_CAM, to: MOVE_CAM }] },
    { world: 'world_still', start: 60, end: 120, transition: 'cut', shots: [{ type: 'hold', start: 60, end: 120, from: STILL_CAM, to: STILL_CAM }] },
    { world: 'world_pillar_pebble', start: 120, end: 180, transition: 'cut', shots: [{ type: 'hold', start: 120, end: 180, from: PILLAR_CAM, to: PILLAR_CAM }] },
    { world: 'world_loop_box', start: 180, end: 240, transition: 'cut', loop: true, shots: [{ type: 'hold', start: 180, end: 240, from: MOVE_CAM, to: MOVE_CAM }] },
    { world: 'world_nonloop_step', start: 240, end: 300, transition: 'cut', shots: [{ type: 'hold', start: 240, end: 300, from: MOVE_CAM, to: MOVE_CAM }] },
    { world: 'world_f0_hide', start: 300, end: 360, transition: 'cut', shots: [{ type: 'hold', start: 300, end: 360, from: MOVE_CAM, to: MOVE_CAM }] },
  ];

  const director = createDirector({
    theme,
    width,
    height,
    fps,
    worlds,
    segments,
    lighting: { softShadows: true },
  });

  return { director };
}
