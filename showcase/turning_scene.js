/**
 * NEngine Calm Turn-in-Place Demo
 *
 * Two figures turn on the spot foot by foot in 14 s: 24 degrees, 90 more and 180 back. One stands
 * idle with free hands; the other carries a tray, starts later and turns the other way.
 */

import { core, characters, library } from '../src/index.js';
import { planTurnInPlace } from '../src/characters/foot_steps.js';

const T = core.THREE;
const DEG = Math.PI / 180;

export const TURNING_DEMO = Object.freeze({
  fps: 60,
  seconds: 14,
  view: Object.freeze({
    azimuth: 0,
    elevation: 16,
    target: [0, 0.86, 0.05],
    halfHeight: 1.04,
  }),
});

/** Turns of each figure: degrees and the second they begin. The delays (0.6 to 0.9 s) differ, so nobody moves in step. */
const TURNS = Object.freeze({
  free: [[24, 0.50], [90, 3.60], [-180, 7.70]],
  tray: [[-24, 1.10], [-90, 4.50], [180, 8.40]],
});

/** Headings in degrees a figure stands in, one before each turn and one at the end. */
const headings = (turns) => turns.reduce((list, [deg]) => [...list, list.at(-1) + deg], [0]);

/** Hands hold the tray this far behind its middle (m), so that its back corners stay clear of the cuffs. */
const GRIP_BACK = 0.06;

/** Natural tray-cradle hand shape: four fingers flat under the deck, thumb beside the rim. */
const TRAY_HOLD = characters.createHandPose({
  thumb: [20, 14, 18, 22],
  index: [14, 12, 8, 2],
  middle: [14, 12, 8, 0],
  ring: [15, 12, 8, 2],
  little: [17, 12, 8, 4],
  arch: 4,
  contact: [0, -0.020, 0.062],
});

/** Hand-to-tray edge offsets: palms cradle beneath the side deck edges, clear of the rim walls. */
const TRAY_GRIP_OUT = 0.017;
const TRAY_GRIP_DROP = 0.014;

/** Build a solid wooden serving tray with two seated tumblers and left/right rim grip anchors. */
function buildTrayWithGlasses(K, parent) {
  const tray = new T.Group();
  tray.name = 'ServingTray';
  const wood = K.mat('#7A5638', 0.68, 0.04);
  const rimMat = K.mat('#5E3F27', 0.65, 0.04);
  const width = 0.36;
  const depth = 0.24;
  const deckH = 0.012;
  const rimH = 0.016;
  const wall = 0.010;
  K.boxOn(tray, wood, 0, 0, 0, width, deckH, depth).name = 'ServingTray.deck';
  K.boxOn(tray, rimMat, -width / 2 + wall / 2, deckH, 0, wall, rimH, depth).name = 'ServingTray.rimR';
  K.boxOn(tray, rimMat, width / 2 - wall / 2, deckH, 0, wall, rimH, depth).name = 'ServingTray.rimL';
  K.boxOn(tray, rimMat, 0, deckH, -depth / 2 + wall / 2, width - 2 * wall, rimH, wall).name = 'ServingTray.rimB';
  K.boxOn(tray, rimMat, 0, deckH, depth / 2 - wall / 2, width - 2 * wall, rimH, wall).name = 'ServingTray.rimF';
  library.createTumbler(K, tray, { name: 'TrayGlassL', x: 0.075, y: deckH, z: 0.01 });
  library.createTumbler(K, tray, { name: 'TrayGlassR', x: -0.075, y: deckH, z: -0.015 });
  const gripR = K.anchor(tray, 'ServingTray.gripR', -width / 2 - TRAY_GRIP_OUT, -TRAY_GRIP_DROP, -GRIP_BACK);
  const gripL = K.anchor(tray, 'ServingTray.gripL', width / 2 + TRAY_GRIP_OUT, -TRAY_GRIP_DROP, -GRIP_BACK);
  parent.add(tray);
  return { tray, grips: [gripR, gripL], width, depth, deckH };
}

/** Standing base pose holding the serving tray level in front of the waist in both hands. */
function trayCarryPose(figure, rest, trayInfo) {
  const pose = characters.clonePose(rest);
  const s = figure.dims.scale;
  const r = pose.root;
  const sn = Math.sin(r.yaw);
  const cs = Math.cos(r.yaw);
  const trayY = (r.y || 0) + pose.hips.dy + 0.14 * s;
  const trayFwd = 0.34 * s;
  const cx = r.x + trayFwd * sn;
  const cz = r.z + trayFwd * cs;
  const halfW = trayInfo.width / 2;
  const qBase = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), r.yaw);
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const lx = side * (halfW + TRAY_GRIP_OUT);
    // Palms cradle beneath the tray's side deck edges, fingers supporting from below, thumbs outside the rim.
    const qSide = qBase.clone()
      .multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), -side * 12 * DEG))
      .multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), -side * 158 * DEG));
    pose.hands[i] = {
      ...pose.hands[i],
      pos: [cx + lx * cs, trayY - TRAY_GRIP_DROP, cz - lx * sn],
      quat: qSide.toArray(),
      hold: 1,
      swivel: 0.06,
      roll: 0,
      shape: TRAY_HOLD,
      grip: { obj: trayInfo.tray, hand: i, anchor: trayInfo.grips[i] },
    };
  }
  return pose;
}

/** Place the tray cleanly between both hands on each frame. */
function placeTrayInHands(trayInfo, pose) {
  const h0 = pose.hands[0].pos;
  const h1 = pose.hands[1].pos;
  const yaw = Math.atan2(h0[2] - h1[2], h1[0] - h0[0]);
  trayInfo.tray.position.set(
    0.5 * (h0[0] + h1[0]) + GRIP_BACK * Math.sin(yaw),
    0.5 * (h0[1] + h1[1]) + TRAY_GRIP_DROP,
    0.5 * (h0[2] + h1[2]) + GRIP_BACK * Math.cos(yaw),
  );
  trayInfo.tray.rotation.set(0, yaw, 0);
}

/** Add subtle stone floor direction ticks outside a figure's stance so shoes rest flush on y = 0. */
function addFloorDial(K, parent, cx, cz, name, degrees) {
  const tick = K.mat('#8F8575', 0.94, 0);
  const g = new T.Group();
  g.name = name;
  for (const deg of degrees) {
    const a = deg * DEG;
    const m = K.boxOn(g, tick, cx + 0.36 * Math.sin(a), 0, cz + 0.36 * Math.cos(a), 0.016, 0.002, 0.11);
    m.rotation.y = a;
    m.name = `${name}.tick.${deg}`;
  }
  parent.add(g);
}

/** Chain calm turns `[degrees, start]` on top of a standing idle. */
function buildTurnSequence(figure, x, z, list, { seed, trayInfo = null }) {
  const mkBase = (yaw) => {
    const rest = figure.restPose({ x, y: 0, z, yaw });
    const stand = trayInfo ? trayCarryPose(figure, rest, trayInfo) : rest;
    const opts = trayInfo ? { seed, amp: 0.45, freeHands: [false, false] } : { seed };
    return (t) => characters.poseStandingIdle(figure, stand, t, opts);
  };
  const from = headings(list);
  const turns = list.map(([deg, start], i) => planTurnInPlace(figure, mkBase(from[i] * DEG), deg * DEG, { start }));
  const out = characters.createPoseBuffer();

  // Each plan holds its turned idle after its end, so the next one takes over at any frame before it begins.
  function poseAt(t) {
    let i = 0;
    while (i < list.length - 1 && t >= list[i + 1][1]) i++;
    return turns[i].pose(t, out);
  }
  return { turns, poseAt };
}

export function createScene({
  theme = 'night_study',
  width = 1280,
  height = 720,
  fps = TURNING_DEMO.fps,
  garments = 'continuous',
} = {}) {
  const own = core.createTheme(theme, {
    id: 'turning_demo',
    outline: { color: '#E6E2DA', opacity: 0.24, widthPx1080: 1.6 },
  });
  const K = core.createAtelier(own);
  const root = new T.Group();
  root.name = 'turning_demo';
  const cloth = (color) => K.mat(color, 0.9, 0);

  K.boxOn(root, K.mat('#D8CFC0', 0.95, 0), 0, -0.04, 0, 9, 0.04, 7).name = 'Ground';
  K.boxOn(root, K.mat('#E5DAC7', 0.93, 0), 0, 0, -1.5, 9, 3.6, 0.2).name = 'Wall';
  addFloorDial(K, root, -0.56, 0, 'DialFree', headings(TURNS.free));
  addFloorDial(K, root, 0.56, 0, 'DialTray', headings(TURNS.tray));

  const freeFigure = characters.createFigure(K, root, {
    name: 'TurnFree',
    height: 1.72,
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
    garments,
    coat: 'shirt',
    shirtMat: cloth('#8BA4B4'),
    trouserMat: cloth('#3E4A56'),
    footwear: { kind: 'derby', color: '#5A3420' },
    hair: 'swept',
    hairColor: '#3E3026',
  });

  const trayFigure = characters.createFigure(K, root, {
    name: 'TurnTray',
    height: 1.70,
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
    garments,
    coat: 'shirt',
    shirtMat: cloth('#C7BDA8'),
    trouserMat: cloth('#4C4540'),
    footwear: { kind: 'oxford', color: '#221E1D' },
    hair: 'bun',
    hairColor: '#4A3A2E',
  });

  const trayInfo = buildTrayWithGlasses(K, root);
  K.applyShadowDefaults(root);

  const freeSeq = buildTurnSequence(freeFigure, -0.56, 0, TURNS.free, { seed: 'turn_free' });
  const traySeq = buildTurnSequence(trayFigure, 0.56, 0, TURNS.tray, { seed: 'turn_tray', trayInfo });

  function pose(t) {
    const pFree = freeSeq.poseAt(t);
    freeFigure.applyPose(pFree);
    const pTray = traySeq.poseAt(t);
    placeTrayInHands(trayInfo, pTray);
    trayFigure.applyPose(pTray);
    return [pFree, pTray];
  }

  const mood = core.daylightMood(
    core.evalDaylight({ sunElevation: 48, sunAzimuth: -38, cloud: 0.1, clarity: 0.65 }),
    { daylightFactor: 1, groundAlbedo: 0.34, label: 'day' },
  );
  const light = core.composeLighting(mood, { keyShadow: { intensity: 0.8, angularSize: 0.018 } });
  const cam = { ...TURNING_DEMO.view, distance: 9, near: 0.5, far: 20, ccMatte: 0 };
  const totalFrames = Math.round(TURNING_DEMO.seconds * fps);
  const world = {
    name: 'turning_demo',
    root,
    lighting: () => light,
    update: ({ frame, tLocal }) => pose(tLocal ?? frame / fps),
  };
  const director = core.createDirector({
    theme: own,
    width,
    height,
    fps,
    worlds: [world],
    segments: [{ world: 'turning_demo', start: 0, end: totalFrames, shots: [{ type: 'hold', start: 0, end: totalFrames, from: cam, to: cam }] }],
    lighting: { softShadows: true },
  });

  return {
    director,
    root,
    figures: { free: freeFigure, tray: trayFigure },
    tray: trayInfo.tray,
    sequences: { free: freeSeq, tray: traySeq },
    pose,
    totalFrames,
    fps,
  };
}

export const gateExceptions = Object.freeze([
  Object.freeze({
    gate: 'spatial',
    code: 'UNSUPPORTED_LEVITATION',
    id: 'TrayGlassL',
    why: 'glass rests on a carried serving tray without a tagged support surface',
  }),
  Object.freeze({
    gate: 'spatial',
    code: 'UNSUPPORTED_LEVITATION',
    id: 'TrayGlassR',
    why: 'glass rests on a carried serving tray without a tagged support surface',
  }),
]);

export const sceneGates = (built) => [
  Object.freeze({
    name: 'foot_steps',
    needs: Object.freeze(['frames']),
    reads: 'bones',
    applies(input) {
      if (input.frames.length < 2) return 'single frame';
      const from = input.frames[0] / input.fps;
      const to = input.frames[input.frames.length - 1] / input.fps;
      const allTurns = [...built.sequences.free.turns, ...built.sequences.tray.turns];
      const hasStep = allTurns.some((tn) => tn.steps.some((st) => st.at >= from && st.at + st.take <= to));
      return hasStep ? true : 'no planned turn step in frame range';
    },
    run(input) {
      const startSec = input.frames[0] / input.fps;
      const durSec = (input.frames[input.frames.length - 1] - input.frames[0]) / input.fps;
      const figs = [built.figures.free, built.figures.tray];
      const reports = figs.map((fig) => characters.auditFootSteps(fig, { duration: durSec }, {
        fps: input.fps,
        observe: (t) => { input.pose(() => built.pose(startSec + t)); },
      }));
      const violations = reports.flatMap((r) => r.violations.map((v) => ({
        ...v,
        frame: Number.isFinite(v.frame) ? v.frame + input.frames[0] : v.frame,
        until: Number.isFinite(v.until) ? v.until + input.frames[0] : v.until,
      })));
      const warnings = reports.flatMap((r) => r.warnings ?? []);
      const checked = {
        frames: reports[0]?.checked?.frames ?? 0,
        steps: reports.reduce((s, r) => s + (r.checked?.steps ?? 0), 0),
      };
      return { ok: violations.length === 0 && reports.every((r) => r.ok), violations, warnings, checked, reports };
    },
  }),
];

export default createScene;
