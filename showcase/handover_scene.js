/**
 * NEngine Hand-to-Hand Handover Demo
 *
 * Two standing figures in one-piece clothes (`garments: 'continuous'`) pass a hardcover book: the
 * giver holds it out by one edge, the taker's open hand is already on its way and takes it at another,
 * both hold for a moment, the giver's fingers open and slide out, they share a brief glance, and the
 * taker lays the book far edge first onto a side table and withdraws.
 *
 * Pass `closeup: true` to `createScene()` for the 1.5 s half-speed close-up centered on the two
 * hands during the exchange (3.0 s at 60 fps = 180 frames).
 */

import { core, characters, library } from '../src/index.js';
import { tagAnchors, anchorsOf } from '../src/library/anchors.js';
import { planHandover } from '../src/characters/handover.js';

const T = core.THREE;
const DEG = Math.PI / 180;

export const HANDOVER_DEMO = Object.freeze({
  fps: 60,
  seconds: 8,
  closeupSeconds: 1.5,
  closeupSpeed: 0.5,
  view: Object.freeze({
    azimuth: 6,
    elevation: 13,
    target: [0.02, 0.88, 0.14],
    halfHeight: 1.16,
  }),
});

/** Build a compact solid oak side table standing flush on y = 0. */
function buildSideTable(K, parent, { x, z, topY = 0.84, width = 0.38, depth = 0.34 } = {}) {
  const g = new T.Group();
  g.name = 'SideTable';
  g.position.set(x, 0, z);
  const topMat = K.mat('#8A6342', 0.62, 0.04);
  const legMat = K.mat('#6C4B31', 0.68, 0.04);
  const slab = 0.026;
  const apron = 0.042;
  const legH = topY - slab;
  K.boxOn(g, topMat, 0, topY - slab, 0, width, slab, depth).name = 'SideTable.top';
  const lx = width / 2 - 0.032;
  const lz = depth / 2 - 0.032;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      K.boxOn(g, legMat, sx * lx, 0, sz * lz, 0.03, legH, 0.03).name = `SideTable.leg.${sx > 0 ? 'R' : 'L'}${sz > 0 ? 'F' : 'B'}`;
    }
    K.boxOn(g, legMat, sx * lx, topY - slab - apron, 0, 0.016, apron, 2 * lz - 0.03).name = `SideTable.apron.${sx > 0 ? 'R' : 'L'}`;
  }
  for (const sz of [-1, 1]) {
    K.boxOn(g, legMat, 0, topY - slab - apron, sz * lz, 2 * lx - 0.03, apron, 0.016).name = `SideTable.apron.${sz > 0 ? 'F' : 'B'}`;
  }
  parent.add(g);
  return { table: g, topY, width, depth };
}

/** Build a single hardcover book with opposite fore-edge and spine-edge grip anchors. */
function buildHandoverBook(K, parent) {
  const book = library.createBookStack(K, parent, { name: 'HandoverBook', count: 1 });
  const fore = anchorsOf(book).grips[0];
  tagAnchors(book, {
    grips: [
      {
        node: fore.node,
        at: fore.origin,
        y: fore.y,
        z: fore.z,
        radius: fore.radius,
        length: fore.length,
        hands: 1,
        role: 'support',
        handPose: 'book_hold',
        name: 'foreEdge',
      },
      {
        node: book,
        at: [-fore.origin[0], fore.origin[1], fore.origin[2]],
        y: [0, 0, -1],
        z: [-1, 0, 0],
        radius: fore.radius,
        length: fore.length,
        hands: 1,
        role: 'support',
        handPose: 'book_hold',
        name: 'spineEdge',
      },
    ],
  });
  return book;
}

/** Standing pose with the working hand ahead of the waist; the planner turns the hand to suit the book. */
function giverReadyPose(figure, rootSpec, hand) {
  const pose = characters.clonePose(figure.restPose(rootSpec)), s = figure.dims.scale;
  const lx = (hand ? 1 : -1) * 0.22 * s, lz = 0.29 * s, sn = Math.sin(rootSpec.yaw), cs = Math.cos(rootSpec.yaw);
  pose.hands[hand] = { ...pose.hands[hand], pos: [rootSpec.x + lx * cs + lz * sn, pose.hips.dy + 0.12 * s, rootSpec.z - lx * sn + lz * cs], swivel: 0.02 };
  return pose;
}

export function createScene({
  theme = 'night_study',
  width = 1280,
  height = 720,
  fps = HANDOVER_DEMO.fps,
  garments = 'continuous',
  closeup = false,
} = {}) {
  const own = core.createTheme(theme, {
    id: 'handover_demo',
    outline: { color: '#E6E2DA', opacity: 0.24, widthPx1080: 1.6 },
  });
  const K = core.createAtelier(own);
  const root = new T.Group();
  root.name = 'handover_demo';
  const cloth = (color) => K.mat(color, 0.9, 0);

  K.boxOn(root, K.mat('#D8CFC0', 0.95, 0), 0, -0.04, 0, 9, 0.04, 7).name = 'Ground';
  K.boxOn(root, K.mat('#E6DCC9', 0.93, 0), 0, 0, -1.4, 9, 3.4, 0.2).name = 'Wall';

  const giver = characters.createFigure(K, root, {
    name: 'Giver',
    height: 1.74,
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
    garments,
    coat: 'shirt',
    shirtMat: cloth('#7A96AA'),
    trouserMat: cloth('#3A4552'),
    footwear: { kind: 'derby', color: '#5A3420' },
    hair: 'swept',
    hairColor: '#3B2E24',
  });

  const taker = characters.createFigure(K, root, {
    name: 'Taker',
    height: 1.68,
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
    garments,
    coat: 'shirt',
    shirtMat: cloth('#C9BFA9'),
    trouserMat: cloth('#4A433E'),
    footwear: { kind: 'oxford', color: '#24201E' },
    hair: 'bun',
    hairColor: '#48382B',
  });

  const tableInfo = buildSideTable(K, root, { x: 0.16, z: 0.66, topY: 0.84, width: 0.38, depth: 0.34 });
  const book = buildHandoverBook(K, root);
  K.applyShadowDefaults(root);

  // Stand facing each other in natural three-quarter profile so faces and both hands read clearly.
  const giverRoot = { x: -0.46, y: 0, z: 0.02, yaw: 76 * DEG };
  const takerRoot = { x: 0.46, y: 0, z: 0.02, yaw: -76 * DEG };
  const gRest = giver.restPose(giverRoot);
  const gReady = giverReadyPose(giver, giverRoot, 0);
  const tRest = taker.restPose(takerRoot);

  // The fore edge comes to lie toward the taker: the far edge touches down first, the near one follows
  // when the open hand has left.
  const layPos = new T.Vector3(0.17, tableInfo.topY, 0.62);
  const layQuat = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), 62 * DEG);

  const plan = planHandover({
    prop: book,
    giver: {
      figure: giver,
      base: (t) => characters.poseStandingIdle(giver, gReady, t, { seed: 'handover_giver', amp: 0.5, freeHands: [false, true] }),
      hand: 0,
      grip: 'spineEdge',
      away: gRest.hands[0].pos,
    },
    taker: {
      figure: taker,
      base: (t) => characters.poseStandingIdle(taker, tRest, t, { seed: 'handover_taker', amp: 0.5 }),
      hand: 1,
      grip: 'foreEdge',
    },
    start: 1.80,
    shared: 0.11,
    lay: { position: layPos, quaternion: layQuat },
    seed: 11,
  });

  const closeupStart = Math.max(0, plan.events.taken - 0.52);
  const closeupEnd = closeupStart + HANDOVER_DEMO.closeupSeconds;
  const clipSeconds = closeup ? HANDOVER_DEMO.closeupSeconds / HANDOVER_DEMO.closeupSpeed : HANDOVER_DEMO.seconds;
  const totalFrames = Math.round(clipSeconds * fps);

  function pose(t) {
    return plan.apply(t);
  }

  const mood = core.daylightMood(
    core.evalDaylight({ sunElevation: 48, sunAzimuth: -36, cloud: 0.1, clarity: 0.65 }),
    { daylightFactor: 1, groundAlbedo: 0.34, label: 'day' },
  );
  const light = core.composeLighting(mood, { keyShadow: { intensity: 0.8, angularSize: 0.018 } });

  const cam = closeup
    ? { azimuth: 0, elevation: 14, target: plan._meta.meet.position.toArray(), halfHeight: 0.22, distance: 6, near: 0.5, far: 16, ccMatte: 0 }
    : { ...HANDOVER_DEMO.view, distance: 9, near: 0.5, far: 20, ccMatte: 0 };

  const world = {
    name: 'handover_demo',
    root,
    lighting: () => light,
    update: ({ frame, tLocal }) => {
      const tClip = tLocal ?? frame / fps;
      const tScene = closeup ? closeupStart + tClip * HANDOVER_DEMO.closeupSpeed : tClip;
      return pose(tScene);
    },
  };

  const director = core.createDirector({
    theme: own,
    width,
    height,
    fps,
    worlds: [world],
    segments: [{ world: 'handover_demo', start: 0, end: totalFrames, shots: [{ type: 'hold', start: 0, end: totalFrames, from: cam, to: cam }] }],
    lighting: { softShadows: true },
  });

  return {
    director,
    root,
    figures: { giver, taker },
    book,
    table: tableInfo.table,
    plan,
    closeupWindow: Object.freeze({ start: closeupStart, end: closeupEnd }),
    pose,
    totalFrames,
    fps,
  };
}

export default createScene;
