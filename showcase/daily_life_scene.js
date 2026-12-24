/**
 * NEngine Daily Life Demo
 *
 * The three people of the talking demo for 26 seconds in a closed loop. They wait, rub a knee, stretch their legs,
 * smooth a waistcoat or look about, exchange three short lines in the middle and go on with their own small things.
 * At the join of the loop somebody is in the middle of an action.
 */

import { core, characters } from '../src/index.js';
import { DEMO_SPEECH, TALKING_DEMO, buildPeople } from './talking_scene.js';

const T = core.THREE;
export const LIFE_DEMO = Object.freeze({ fps: 60, seconds: 26, view: TALKING_DEMO.view });

const STARTS = { join: ['Small', 10.2], doubt: ['Tall', 11.75], close: ['Seated', 13.7] };

export function planScene(figures, bases, seeds = [167, 23, 5]) {
  const lines = Object.fromEntries(Object.entries(STARTS).map(([id, [speaker, start]]) => [id, { speaker, start, end: start + DEMO_SPEECH[id].length + 0.05 }]));
  const words = characters.timeSyllables(lines, DEMO_SPEECH);
  const { at, end } = words;
  const talk = [
    { line: 'join', to: ['Seated', 'Tall'], body: [{ from: at('join', 'ne') - 0.4, until: end('join', 'lira') + 0.2, lean: 4, twist: 3 }], hands: { 0: [
      { hit: at('join', 'lira'), take: 0.95, word: 'lira', to: [0.13, -0.20, 0.33], shape: 'open', palm: 90, speed: 'soft' },
      { to: 'home', start: end('join', 'lira') + 0.12, take: 1.1 },
    ] } },
    { line: 'doubt', to: ['Small', 'Seated'], head: [{ kind: 'shake', from: at('doubt', 'sela') - 0.1, yaw: 9, turns: [1, -0.8] }] },
    { line: 'close', to: ['Small', 'Tall'], hands: { 1: [
      { hit: at('close', 'meno'), take: 0.7, word: 'meno', to: [0.12, -0.24, 0.32], shape: 'open', palm: 80, speed: 'soft' },
      { to: 'home', start: end('close', 'meno') + 0.2, take: 1.1 },
    ] }, body: [{ from: at('close', 'meno') - 0.4, until: end('close', 'meno') + 0.4, lean: 5, tilt: 3 }] },
  ];
  const loop = LIFE_DEMO.seconds;
  const life = characters.planLife({ loop, words, lines: talk, people: {
    Seated: { posture: 'seated', seed: seeds[0], rest: [0.4, 2.8], does: ['look_about', 'shift_weight', 'rub_knee', 'stretch_legs', 'pick_lint', 'touch_chin'] },
    Tall: { seed: seeds[1], rest: [0.4, 3.4], does: ['look_about', 'shift_weight', 'smooth_front', 'look_at_wrist', 'breathe_out'] },
    Small: { seed: seeds[2], rest: [0.4, 3.4], pace: 1.15, does: ['look_about', 'shift_weight', 'touch_chin', 'lay_hand_anew', 'look_at_wrist'] },
  } });
  const face = Object.fromEntries(Object.entries(bases).map(([k, p]) => [k, [p.root.x + 0.08 * Math.sin(p.root.yaw), p.root.y + p.hips.dy + 0.66 * figures[k].scale, p.root.z + 0.08 * Math.cos(p.root.yaw)]]));
  return { life, talk: characters.createTalk({ words, loop, placeOf: (who) => face[who], people: { Seated: { seed: 5 }, Tall: { size: 0.9, seed: 21 }, Small: { seed: 37 } }, score: { lines: talk, actions: life.actions } }) };
}

export function createScene({ theme = 'night_study', width = 1280, height = 720, fps = LIFE_DEMO.fps } = {}) {
  const look = core.createTheme(theme, { id: 'daily_life_demo', outline: { color: '#E6E2DA', opacity: 0.24, widthPx1080: 1.6 } });
  const K = core.createAtelier(look);
  const root = new T.Group();
  root.name = 'daily_life_demo';
  K.boxOn(root, K.mat('#D8CFC0', 0.95, 0), 0, -0.04, 0, 9, 0.04, 9).name = 'Ground';
  K.boxOn(root, K.mat('#E3D6C0', 0.93, 0), 0, 0, -1.9, 9, 3.2, 0.2).name = 'Wall';
  const { figures, bases } = buildPeople(K, root);
  K.applyShadowDefaults(root);
  const plan = planScene(figures, bases);
  const { seconds, view } = LIFE_DEMO;
  function pose(t) {
    for (const [who, figure] of Object.entries(figures)) {
      const opts = { loopPeriod: seconds, seed: who };
      const idle = who === 'Seated' ? characters.poseSeatedIdle(figure, bases[who], t, opts) : characters.poseStandingIdle(figure, bases[who], t, { ...opts, amp: 0.8 });
      figure.applyPose(plan.talk.layer(idle, figure, who, t));
    }
  }
  const mood = core.daylightMood(core.evalDaylight({ sunElevation: 46, sunAzimuth: 62, cloud: 0.1, clarity: 0.65 }), { daylightFactor: 1, groundAlbedo: 0.34, label: 'day' });
  const light = core.composeLighting(mood, { keyShadow: { intensity: 0.8, angularSize: 0.018 } });
  const cam = { ...view, distance: 9, near: 0.5, far: 20, ccMatte: 0 };
  const frames = seconds * fps;
  const world = { name: 'daily_life_demo', root, lighting: () => light, update: ({ frame, tLocal }) => pose(tLocal ?? frame / fps) };
  const director = core.createDirector({ theme: look, width, height, fps, worlds: [world], segments: [{ world: 'daily_life_demo', start: 0, end: frames, shots: [{ type: 'hold', start: 0, end: frames, from: cam, to: cam }] }], lighting: { softShadows: true } });
  return { director, root, figures, bases, ...plan, pose, totalFrames: frames, fps };
}

export const gateExceptions = Object.freeze([
  Object.freeze({
    gate: 'arms',
    code: 'ELBOW_INSIDE',
    id: 'Small.left',
    most: 0.015,
    why: 'chin touch brings the left elbow 1.05 cm inside the lumbar capsule',
  }),
]);

export default createScene;
