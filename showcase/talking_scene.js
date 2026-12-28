/**
 * NEngine Talking Demo
 *
 * Three people in a courtyard, one seated and two standing, talk for 14 seconds in a closed loop. The lines
 * are made-up syllables. In a real scene the same table is measured in the recording.
 */

import * as NEngine from '../src/index.js';

const { core, characters, library } = NEngine;
const T = core.THREE;

export const TALKING_DEMO = Object.freeze({ fps: 60, seconds: 14, view: Object.freeze({ azimuth: 28, elevation: 15, target: [0.14, 0.94, -0.35], halfHeight: 1.14 }) });

/** `[word, stress, vowel length, silence before]` for every syllable. */
const rhythm = (list) => {
  let t = 0.04;
  const words = [];
  const syllables = list.map(([word, stress, long = 0.13, gap = 0.07]) => {
    if (words.at(-1) !== word) words.push(word);
    t += gap;
    const s = { word: words.length - 1, stress, start: t - 0.04, on: t, off: t + long };
    t += long;
    return s;
  });
  return { words, syllables, length: t };
};

export const DEMO_SPEECH = Object.freeze({
  tell: rhythm([['da', 1], ['remo', 0], ['remo', 2, 0.2], ['ti', 0], ['kasa', 0], ['kasa', 1, 0.16], ['nel', 0, 0.12, 0.42], ['toro', 1, 0.15], ['toro', 0], ['bavi', 0], ['bavi', 2, 0.26]]),
  doubt: rhythm([['mo', 1, 0.16], ['sela', 0], ['sela', 2, 0.24], ['ka', 0], ['duri', 1, 0.15], ['duri', 0, 0.18]]),
  join: rhythm([['ne', 2, 0.2], ['tavo', 0], ['tavo', 1, 0.17], ['lira', 0], ['lira', 2, 0.24]]),
  close: rhythm([['sa', 0], ['meno', 2, 0.24], ['meno', 0], ['ru', 0, 0.12, 0.36], ['palo', 1, 0.16], ['palo', 0], ['den', 0], ['vira', 0], ['vira', 2, 0.28]]),
});
const STARTS = { tell: ['Seated', 0.9], doubt: ['Tall', 4.15], join: ['Small', 6.35], close: ['Seated', 8.9] };

export function buildTalk(figures, bases, view = null) {
  const lines = Object.fromEntries(Object.entries(STARTS).map(([id, [speaker, start]]) => [id, { speaker, start, end: start + DEMO_SPEECH[id].length + 0.05 }]));
  const words = characters.timeSyllables(lines, DEMO_SPEECH);
  const { at, end } = words;
  const face = Object.fromEntries(Object.entries(bases).map(([k, p]) => [k, [p.root.x + 0.08 * Math.sin(p.root.yaw), p.root.y + p.hips.dy + 0.66 * figures[k].scale, p.root.z + 0.08 * Math.cos(p.root.yaw)]]));
  return characters.createTalk({
    words, loop: TALKING_DEMO.seconds, view, placeOf: (who) => face[who],
    people: { Seated: { size: 1, seed: 5 }, Tall: { size: 0.9, seed: 21 }, Small: { size: 1, head: 1.1, seed: 37 } },
    score: {
      lines: [
        {
          line: 'tell', to: ['Tall', 'Small'],
          look: [{ at: 'Tall', from: 0.5, until: at('tell', 'nel') - 0.1 }, { at: 'Small', from: at('tell', 'nel') - 0.1, until: at('tell', 'bavi') - 0.15 }, { at: 'Tall', from: at('tell', 'bavi') - 0.15, until: end('tell', 'bavi') + 1.2 }],
          body: [{ from: at('tell', 'remo') - 0.45, until: end('tell', 'kasa') + 0.1, lean: 5, twist: 3 }, { from: at('tell', 'bavi') - 0.4, until: end('tell', 'bavi') + 0.35, lean: -4, tilt: -3 }],
          hands: {
            0: [
              { start: at('tell', 'da') - 0.45, take: 0.6, to: [0.05, -0.34, 0.28], shape: 'loose', palm: 58 },
              { hit: at('tell', 'remo'), take: 0.44, word: 'remo', to: [0.11, -0.13, 0.36], shape: 'open', palm: 88, elbow: -0.05 },
              { hit: at('tell', 'toro') + 0.03, take: 0.5, word: 'toro', to: [0.02, -0.26, 0.32], shape: 'cupped', palm: 40, speed: 'soft' },
              { hit: at('tell', 'bavi'), take: 0.62, word: 'bavi', to: [0.24, -0.20, 0.26], shape: 'open', palm: 126, speed: 'soft' },
              { to: 'home', start: end('tell', 'bavi') + 0.16, take: 1.05 },
            ],
            1: [
              { hit: at('tell', 'bavi') + 0.1, take: 0.66, word: 'bavi', in: 'home', to: [0.05, 0.09, 0.05], shape: 'open', palm: 74 },
              { to: 'home', start: end('tell', 'bavi') + 0.3, take: 0.9 },
            ],
          },
        },
        {
          line: 'doubt', to: ['Seated', 'Small'],
          head: [{ kind: 'shake', from: at('doubt', 'sela') - 0.1, yaw: 9, turns: [1, -0.8] }],
          body: [{ from: at('doubt', 'mo') - 0.4, until: end('doubt', 'sela') + 0.1, lean: -4, tilt: 3 }],
          hands: { 1: [
            { hit: at('doubt', 'sela'), take: 0.95, word: 'sela', to: [0.15, -0.16, 0.30], shape: 'open', palm: 70, speed: 'soft' },
            { to: 'home', start: at('doubt', 'duri'), take: 1.15 },
          ] },
        },
        {
          line: 'join', to: ['Tall', 'Seated'],
          body: [{ from: at('join', 'ne') - 0.4, until: end('join', 'lira') + 0.2, lean: 4, twist: -4 }],
          hands: { 0: [
            { hit: at('join', 'ne'), take: 0.85, word: 'ne', to: [0.08, -0.20, 0.33], shape: 'one', palm: 66, speed: 'soft' },
            { hit: at('join', 'lira'), take: 0.52, word: 'lira', to: [0.18, -0.12, 0.34], shape: 'open', palm: 96 },
            { to: 'home', start: end('join', 'lira') + 0.1, take: 1.1 },
          ] },
        },
        // The last line needs no hands: head, trunk and breath carry it.
        { line: 'close', to: ['Small', 'Tall'], breath: [[at('close', 'vira') + 0.1, -1.2]], body: [{ from: at('close', 'meno') - 0.4, until: end('close', 'meno') + 0.4, lean: 5, tilt: 3 }, { from: at('close', 'vira') - 0.35, until: end('close', 'vira') + 0.5, lean: -4 }] },
      ],
    },
  });
}

export function buildPeople(K, root) {
  const bench = library.createParkBench(K, root, { name: 'Bench', seats: 2, x: -0.75, z: 0.1, yaw: 1.0 });
  const cloth = (color) => K.mat(color, 0.9, 0);
  const dress = { upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', garments: 'continuous' };
  const figures = {
    Seated: characters.createFigure(K, root, { ...dress, name: 'Seated', coat: 'jacket', coatMat: cloth('#A9794F'), trouserMat: cloth('#6E6A66'), hair: 'swept', hairColor: '#8F8A84', height: 1.70 }),
    Tall: characters.createFigure(K, root, { ...dress, name: 'Tall', coat: 'waistcoat', coatMat: cloth('#5F7F93'), shirtMat: cloth('#E9E2D3'), trouserMat: cloth('#5B5049'), hair: 'short', hairColor: '#3A322C', height: 1.84 }),
    Small: characters.createFigure(K, root, { ...dress, name: 'Small', coat: 'shirt', shirtMat: cloth('#D79A78'), trouserMat: cloth('#4F5F6E'), hair: 'bun', hairColor: '#5A3E2B', height: 1.62 }),
  };
  root.updateMatrixWorld(true);
  const seat = characters.seatSpecOf(figures.Seated, bench);
  const seatedBase = characters.poseSitStand(figures.Seated, { seat, u: 0 });
  for (const h of seatedBase.hands) { h.quat = null; h.hold = 0; }
  const bases = {
    Seated: seatedBase,
    Tall: figures.Tall.restPose({ x: -0.02, y: 0, z: -0.80, yaw: -0.32 }),
    Small: figures.Small.restPose({ x: 1.30, y: 0, z: -0.64, yaw: -1.02 }),
  };
  return { figures, bases };
}

export function createScene({ theme = 'night_study', width = 1280, height = 720, fps = TALKING_DEMO.fps } = {}) {
  const own = core.createTheme(theme, { id: 'talking_demo', outline: { color: '#E6E2DA', opacity: 0.24, widthPx1080: 1.6 } });
  const K = core.createAtelier(own);
  const root = new T.Group();
  root.name = 'talking_demo';
  K.boxOn(root, K.mat('#D8CFC0', 0.95, 0), 0, -0.04, 0, 9, 0.04, 9).name = 'Ground';
  K.boxOn(root, K.mat('#E3D6C0', 0.93, 0), 0, 0, -1.9, 9, 3.2, 0.2).name = 'Wall';
  const { figures, bases } = buildPeople(K, root);
  K.applyShadowDefaults(root);
  const talk = buildTalk(figures, bases, { pixelsPerMetre: height / (2 * TALKING_DEMO.view.halfHeight), height });
  const { seconds, view } = TALKING_DEMO;
  function pose(t) {
    for (const [who, figure] of Object.entries(figures)) {
      const opts = { loopPeriod: seconds, seed: who };
      const idle = who === 'Seated' ? characters.poseSeatedIdle(figure, bases[who], t, opts) : characters.poseStandingIdle(figure, bases[who], t, { ...opts, amp: 0.7 });
      figure.applyPose(talk.layer(idle, figure, who, t));
    }
  }
  const mood = core.daylightMood(core.evalDaylight({ sunElevation: 46, sunAzimuth: 62, cloud: 0.1, clarity: 0.65 }), { daylightFactor: 1, groundAlbedo: 0.34, label: 'day' });
  const light = core.composeLighting(mood, { keyShadow: { intensity: 0.8, angularSize: 0.018 } });
  const cam = { ...view, distance: 9, near: 0.5, far: 20, ccMatte: 0 };
  const frames = seconds * fps;
  const world = { name: 'talking_demo', root, lighting: () => light, update: ({ frame, tLocal }) => pose(tLocal ?? frame / fps) };
  const director = core.createDirector({ theme: own, width, height, fps, worlds: [world], segments: [{ world: 'talking_demo', start: 0, end: frames, shots: [{ type: 'hold', start: 0, end: frames, from: cam, to: cam }] }], lighting: { softShadows: true } });
  return { director, root, figures, bases, talk, pose, totalFrames: frames, fps };
}

export default createScene;
