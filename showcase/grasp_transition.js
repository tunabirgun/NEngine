/** A passenger reaches for a handrail and settles back into a breathing idle. */
import { core, characters as C, library as L } from '../src/index.js';

export function createScene({ theme = 'night_study', width = 1280, height = 720, fps = 60 } = {}) {
  const own = core.createTheme(theme, { id: 'handrail', outline: { opacity: 0.12, widthPx1080: 0.8 } });
  const K = core.createAtelier(own), root = K.group();
  root.name = 'Handrail';
  const figure = C.createFigure(K, root, {
    name: 'Passenger', height: 1.72, upperBody: 'articulated', hands: 'articulated',
    garments: 'continuous', coat: 'jacket', hair: 'cropped', hairColor: '#3C302C',
    coatMat: K.mat('#306269', 0.9, 0), shirtMat: K.mat('#EEE1C7', 0.87, 0),
    trouserMat: K.mat('#354455', 0.94, 0), footwear: { kind: 'derby', color: '#49352A' },
  });
  const pack = L.createBackpack(K, root, { name: 'Daypack', color: '#BD713A', accentMat: K.mat('#91532C', 0.89, 0) });
  const rail = K.anchor(root, 'GrabRail', -0.21, 1.1, 0.33);
  const enamel = K.mat('#D3A454', 0.38, 0.26);
  K.cyl(rail, enamel, 0, -0.43, 0, 0.018, 1.34, 48).name = 'GrabRail.tube';
  for (const [y, r, h] of [[0.237, 0.0186, 0.008], [-0.13, 0.022, 0.013], [-1.072, 0.036, 0.056]])
    K.cyl(rail, K.m.brass, 0, y, 0, r, h, 48).name = 'GrabRail.collar';
  K.box(root, K.mat('#A4AEA9', 0.96, 0), 0, -0.035, 0, 9, 0.07, 9).name = 'Floor';
  const grip = L.tagAnchors(rail, { grips: {
    y: [0, 1, 0], z: [-1, 0, 0], radius: 0.018, length: 0.19, hands: 1, role: 'steady',
    handPose: 'handle_grip', gripShape: 'cylinder', name: 'Rail',
  } }).grips[0];
  const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const idle = t => C.poseIdle(figure, base, 'standing_waiting', t);
  const plan = C.planGripInteraction(figure, idle, { anchor: grip, reach: 1.15, hold: 2, withdraw: 1.08 });
  const lead = 0.65, totalFrames = Math.ceil((lead + plan.duration + 0.7) * fps);
  function pose(frame) {
    const t = frame / fps;
    return C.applyCarry(figure, plan.pose(t - lead, idle(t)), { prop: pack, mode: 'backpack', t });
  }
  pose(0);
  K.applyShadowDefaults(root);
  const light = core.composeLighting('archivalDaylight', {
    hemi: { intensity: 1.35 }, key: { intensity: 3.2 }, fill: { intensity: 1.75 }, shadowSpan: 2.4,
  });
  const cam = (target, halfHeight, azimuth, elevation) => ({
    target, halfHeight, azimuth, elevation, distance: 8, near: 0.25, far: 20, ccMatte: 0,
  });
  const wide = cam([0, 1.22, 0.03], 0.63, -69, 9);
  const close = cam([-0.21, 1.1, 0.29], 0.15, -44, 16);
  const at = seconds => Math.round(seconds * fps);
  const a = at(lead + plan.contactAt + 0.1), b = at(lead + plan.releaseAt - 0.06);
  const shots = [
    { type: 'hold', start: 0, end: a, from: wide, to: wide },
    { type: 'hold', start: a, end: b, from: close, to: close },
    { type: 'hold', start: b, end: totalFrames, from: wide, to: wide },
  ];
  const world = { name: root.name, root, figures: [figure], update: ({ frame }) => pose(frame), lighting: () => light };
  const director = core.createDirector({
    theme: own, width, height, fps, worlds: [world], lighting: { softShadows: true },
    segments: [{ world: world.name, start: 0, end: totalFrames, shots }],
  });
  director.scene.background.set('#D5DDD7');
  return { director, root, figure, pack, rail, grip, plan, pose, fps, lead, totalFrames, seconds: totalFrames / fps };
}
export default createScene;
