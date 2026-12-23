/**
 * One room, three times: with a plain pane (frame 0), with a mirror as the pipeline draws it (frame 1), and with one that is drawn in
 * the old way, in the middle of the first sample (frame 2). A figure and a post stand beyond the plane of the glass, where a
 * cutting plane that leaks out of the mirror's own drawing would take them away.
 */

import * as T from 'three';
import { composeLighting, createAtelier, createDirector, createTheme, daylightMood, evalDaylight, mirrorPane } from '../../src/core/index.js';
import { lookFromMirror } from '../../src/core/mirror.js';
import { createFigure } from '../../src/characters/index.js';

export const CAMERA = Object.freeze({ target: [0, 0.8, 0], azimuth: 30, elevation: 33, halfHeight: 1.5, distance: 24, near: 0.5, far: 60, ccMatte: 0 });
export const GLASS = Object.freeze({ at: [-0.35, 0.9, 0], size: [0.6, 0.8] });
const BEYOND = -0.9;

function room(K, root) {
  K.box(root, K.mat('#B9AE9A', 0.8, 0), 0, -0.02, 0, 3, 0.04, 3).name = 'floor';
  for (const [x, z] of [[0.55, BEYOND], [-0.35, 1.0]]) {
    const figure = createFigure(K, root, { name: `figure.${z}`, coat: 'shirt', garments: 'continuous', height: 1.7, shirtMat: K.mat('#6F8792', 0.88, 0) });
    figure.applyPose(figure.restPose({ x, y: 0, z, yaw: z < 0 ? 0 : Math.PI }));
  }
  K.boxOn(root, K.mat('#8E3026', 0.7, 0), -1.2, 0, BEYOND, 0.12, 1.5, 0.12).name = 'post';
  const glass = K.mesh(root, new T.PlaneGeometry(...GLASS.size), K.mat('#8C9AA0', 0.6, 0));
  glass.position.set(...GLASS.at);
  glass.name = 'glass';
  Object.assign(glass.userData, { nxOpen: 'sheet', nxNoBake: true, nxMirror: { normal: [0, 0, 1] } });
  K.applyShadowDefaults(root);
  return glass;
}

/**
 * The planted fault: the mirror draws itself while the frame is being drawn, with a cutting plane of its own, once a frame. The
 * pane comes first in the order of drawing, so all that follows in that sample is at stake. Returns what a new frame calls.
 */
function drawInside(glass) {
  const target = new T.WebGLRenderTarget(512, 512, { type: T.HalfFloatType });
  const camera = new T.OrthographicCamera();
  const pane = mirrorPane(glass);
  const plane = new T.Plane();
  const matrix = new T.Matrix4();
  let drawing = false;
  let done = false;
  glass.renderOrder = -1;
  glass.onBeforeRender = (renderer, scene, outer) => {
    if (drawing || done || !outer.isOrthographicCamera) return;
    drawing = done = true;
    lookFromMirror(outer, pane, camera, matrix, plane);
    const was = [renderer.getRenderTarget(), renderer.clippingPlanes];
    renderer.clippingPlanes = [plane];
    glass.visible = false;
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    glass.visible = true;
    renderer.setRenderTarget(was[0]);
    renderer.clippingPlanes = was[1];
    drawing = false;
  };
  return () => { done = false; };
}

export function createScene({ width = 480, height = 480 } = {}) {
  const theme = createTheme('night_study', { id: 'mirror_clip' });
  const K = createAtelier(theme);
  const day = evalDaylight({ sunElevation: 44, sunAzimuth: 70, cloud: 0, clarity: 0.65 });
  const light = composeLighting(daylightMood(day, { daylightFactor: 1, groundAlbedo: 0.34, label: 'mirror' }), { hemi: { intensity: 2.0 }, key: { intensity: 3.6 }, shadowSpan: 4 });
  let newFrame = () => {};
  const worlds = ['plain', 'mirror', 'old'].map((name) => {
    const root = new T.Group();
    root.name = name;
    const glass = room(K, root);
    if (name === 'old') newFrame = drawInside(glass);
    return { name, root, mirrors: name === 'mirror' ? [glass] : [], lighting: () => light, update() {} };
  });
  const segments = worlds.map((w, i) => ({ world: w.name, start: i * 60, end: (i + 1) * 60, shots: [{ type: 'hold', start: i * 60, end: (i + 1) * 60, from: CAMERA, to: CAMERA }] }));
  const director = createDirector({ theme, width, height, fps: 60, worlds, segments, lighting: { softShadows: true } });
  const { evaluate } = director;
  director.evaluate = (n) => {
    newFrame();
    return evaluate(n * 60 + 30);
  };
  return { director };
}
