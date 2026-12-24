/**
 * NEngine Sweeping Demo
 *
 * Somebody sweeps dry leaves to the side of a yard: a bout of strokes, a small step on, another bout, a look round.
 */

import { core, characters, library } from '../src/index.js';

const T = core.THREE;
export const SWEEPING_DEMO = Object.freeze({ fps: 60, seconds: 17, view: Object.freeze({ azimuth: -24, elevation: 17, target: [0.10, 0.80, 0.3], halfHeight: 1.03 }) });

export function createScene({ theme = 'night_study', width = 1280, height = 720, fps = SWEEPING_DEMO.fps, garments = 'continuous' } = {}) {
  const own = core.createTheme(theme, { id: 'sweeping_demo', outline: { color: '#E6E2DA', opacity: 0.24, widthPx1080: 1.6 } });
  const K = core.createAtelier(own);
  const root = new T.Group();
  root.name = 'sweeping_demo';
  const cloth = (color) => K.mat(color, 0.9, 0);
  K.boxOn(root, K.mat('#D8CFC0', 0.95, 0), 0, -0.04, 0, 9, 0.04, 7).name = 'Ground';
  K.boxOn(root, K.mat('#E3D6C0', 0.93, 0), 0, 0, -1.3, 9, 3.4, 0.2).name = 'Wall';
  const figure = characters.createFigure(K, root, {
    name: 'Sweeper', height: 1.70, upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', garments, coat: 'shirt', apron: true,
    shirtMat: cloth('#8FA7B5'), trouserMat: cloth('#5B5049'), apronMat: cloth('#B5603F'), hair: 'bun', hairColor: '#4A3A2E',
  });
  const broom = library.createBroom(K, root, { name: 'Broom', length: library.fitBroom(1.70) });
  const litter = library.createLitter(K, root, { name: 'Leaves', count: 120, area: [-0.26, 0.49, 0.42, 0.76], size: 0.052 });
  K.applyShadowDefaults(root);

  // One step to the side between the bouts, laid under the sweeping as a moving base.
  const s = figure.dims.scale;
  const from = { x: 0.06, z: -0.02 };
  const far = 0.20;
  const [t0, t1] = [6.7, 8.4];
  const plain = figure.restPose({ x: from.x, y: 0, z: from.z, yaw: 0 });
  const glide = (t, a, b) => { const u = Math.min(1, Math.max(0, (t - a) / (b - a))); return u * u * u * (10 + u * (6 * u - 15)); };
  function base(t) {
    const pose = characters.clonePose(plain);
    const way = far * glide(t, t0 + 0.1, t1 - 0.1);
    pose.root.x += way;
    pose.hands.forEach((h) => { h.pos[0] += way; });
    // The leading foot first, then the other; weight goes over before a foot is lifted.
    const steps = [glide(t, t0 + 0.85, t1 - 0.1), glide(t, t0, t0 + 0.75)];
    pose.feet.forEach((f, i) => {
      f.pos[0] += far * steps[i];
      const lift = Math.sin(Math.PI * steps[i]);
      f.pos[1] += 0.035 * s * lift;
      f.planted = lift < 1e-6;
    });
    pose.hips.dx += 0.022 * s * (Math.sin(Math.PI * steps[0]) - Math.sin(Math.PI * steps[1]));
    pose.hips.dy -= 0.012 * s * Math.sin(Math.PI * glide(t, t0, t1));
    return pose;
  }
  const plan = characters.planSweep(figure, base, { broom, litter, bouts: [[0.9, 4], [8.9, 4]], seed: 11, duration: SWEEPING_DEMO.seconds });
  const pose = (t) => plan.apply(t);
  const mood = core.daylightMood(core.evalDaylight({ sunElevation: 50, sunAzimuth: -58, cloud: 0.1, clarity: 0.65 }), { daylightFactor: 1, groundAlbedo: 0.34, label: 'day' });
  const light = core.composeLighting(mood, { keyShadow: { intensity: 0.8, angularSize: 0.018 } });
  const cam = { ...SWEEPING_DEMO.view, distance: 9, near: 0.5, far: 20, ccMatte: 0 };
  const frames = SWEEPING_DEMO.seconds * fps;
  const world = { name: 'sweeping_demo', root, lighting: () => light, update: ({ frame, tLocal }) => pose(tLocal ?? frame / fps) };
  const director = core.createDirector({ theme: own, width, height, fps, worlds: [world], segments: [{ world: 'sweeping_demo', start: 0, end: frames, shots: [{ type: 'hold', start: 0, end: frames, from: cam, to: cam }] }], lighting: { softShadows: true } });
  return { director, root, figure, broom, litter, plan, pose, totalFrames: frames, fps };
}

export const sceneGates = (built) => [
  Object.freeze({
    name: 'sweep',
    needs: Object.freeze(['frames']),
    reads: 'bones',
    applies(input) {
      if (input.frames.length < 2) return 'single frame';
      const from = input.frames[0] / input.fps;
      const to = input.frames[input.frames.length - 1] / input.fps;
      const hasStroke = built.plan.strokes.some((s) => s.t >= from && s.until <= to);
      return hasStroke ? true : 'no planned sweep stroke in frame range';
    },
    run: (input) => characters.auditSweep(built.figure, built.plan, {
      fps: input.fps,
      from: input.frames[0] / input.fps,
      to: input.frames[input.frames.length - 1] / input.fps,
      observe: (t) => { input.pose(() => built.pose(t)); },
    }),
  }),
];

export default createScene;
