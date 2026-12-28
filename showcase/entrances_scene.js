/**
 * NEngine Entrances Demo
 *
 * People come from behind a corner and leave behind another one, 16 seconds in a closed loop. There are only two
 * walking figures for four people: each is dressed anew while a corner hides it. Somebody waits in the middle
 * and looks after them. `auditAppearances()` checks that nobody appears, disappears or changes in view.
 */

import { core, characters } from '../src/index.js';

const T = core.THREE;
export const ENTRANCES_DEMO = Object.freeze({ fps: 60, seconds: 16, view: Object.freeze({ azimuth: 12, elevation: 13, target: [0, 1.0, 0], halfHeight: 1.5 }) });

const CORNER = 2.62;
/** Who walks when: figure, way, look. The next look is put on while the walker stands behind the corner. */
const WALKS = [
  { figure: 0, look: 0, from: 1, start: 0.1 },
  { figure: 1, look: 0, from: -1, start: 3.6 },
  { figure: 0, look: 1, from: -1, start: 7.6 },
  { figure: 1, look: 1, from: 1, start: 10.1 },
];

export function createScene({ theme = 'night_study', width = 1280, height = 720, fps = ENTRANCES_DEMO.fps } = {}) {
  const own = core.createTheme(theme, { id: 'entrances_demo', outline: { color: '#E6E2DA', opacity: 0.24, widthPx1080: 1.6 } });
  const K = core.createAtelier(own);
  const root = new T.Group();
  root.name = 'entrances_demo';
  const cloth = (color) => K.mat(color, 0.9, 0);
  K.boxOn(root, K.mat('#D8CFC0', 0.95, 0), 0, -0.04, 0, 9, 0.04, 7).name = 'Ground';
  K.boxOn(root, K.mat('#E3D6C0', 0.93, 0), 0, 0, -1.6, 9, 3.6, 0.2).name = 'Wall';
  K.boxOn(root, K.mat('#C7A98A', 0.93, 0), -CORNER, 0, 1.12, 1.5, 3.4, 0.5).name = 'CornerLeft';
  K.boxOn(root, K.mat('#C7A98A', 0.93, 0), CORNER, 0, 1.12, 1.5, 3.4, 0.5).name = 'CornerRight';
  const dress = { upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', garments: 'continuous' };
  const looks = [
    [{ coatMat: cloth('#A9794F'), trouserMat: cloth('#5B5049') }, { coatMat: cloth('#6F8F6A'), trouserMat: cloth('#6E6A66') }],
    [{ coatMat: cloth('#5F7F93'), trouserMat: cloth('#4F4A46') }, { coatMat: cloth('#B5655A'), trouserMat: cloth('#4F5F6E') }],
  ];
  const make = (i, k) => characters.createFigure(K, root, { ...dress, name: `Walker${i}${k}`, coat: 'jacket', hair: i ? 'bun' : 'short', hairColor: ['#3A322C', '#7A6A58', '#5A3E2B', '#8F8A84'][2 * i + k], height: i ? 1.66 : 1.78, ...looks[i][k] });
  // Each walker is one object that holds both looks; the change is a switch between them.
  const people = [0, 1].map((i) => [0, 1].map((k) => make(i, k)));
  const watcher = characters.createFigure(K, root, { ...dress, name: 'Watcher', coat: 'waistcoat', coatMat: cloth('#8A7BA0'), shirtMat: cloth('#E9E2D3'), trouserMat: cloth('#5B5049'), hair: 'swept', hairColor: '#6B5138', height: 1.72 });
  const base = watcher.restPose({ x: 0.48, y: 0, z: -0.85, yaw: -0.08 });
  // Give the watcher's resting hands a small outward margin so upper-chest follow-through stays clear of the waistcoat.
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const cs = Math.cos(base.root.yaw || 0), sn = Math.sin(base.root.yaw || 0);
    base.hands[i].pos[0] += side * 0.022 * cs;
    base.hands[i].pos[2] -= side * 0.022 * sn;
    base.hands[i].swivel = (base.hands[i].swivel ?? 0) + 0.18;
  }
  K.applyShadowDefaults(root);
  const loop = ENTRANCES_DEMO.seconds;
  const walks = WALKS.map((w) => {
    const figure = people[w.figure][w.look];
    const laneZ = w.figure ? 0.44 : -0.28;
    const plan = characters.planWalk(figure, { waypoints: [[w.from * CORNER, laneZ], [-w.from * CORNER, laneZ]], startFrame: Math.round(w.start * fps), pace: w.figure ? 'medium' : 'usual', fps });
    return { ...w, person: figure, plan, until: plan.endFrame / fps };
  });
  const words = characters.timeSyllables({}, {});
  const placeOf = (name, t) => {
    const w = walks[name];
    const p = w.plan.pose(Math.min(w.plan.endFrame, Math.max(w.plan.startFrame, t * fps)));
    return [p.root.x, 1.55, p.root.z];
  };
  const talk = characters.createTalk({ words, loop, placeOf, score: { actions: walks.map((w, i) => ({ who: 'Watcher', label: `looks after ${i}`, from: w.start + 0.9, until: w.until - 0.2, look: [{ at: i, from: w.start + 1.0 + 0.3 * i, until: w.until - 1.3, take: 0.7, chest: 0.3 }], nods: i % 2 ? [] : [[w.start + 2.4, 9]] })) } });

  function pose(t) {
    for (const [i, own2] of people.entries()) {
      const mine = walks.filter((w) => w.figure === i);
      // Whoever is on the way is shown; behind the corner the next look is on as soon as the last way has ended.
      const now = mine.find((w) => t < w.until) ?? mine[0];
      own2.forEach((figure, k) => { figure.root.visible = k === now.look; });
      const f = t < now.until ? Math.max(now.plan.startFrame, t * fps) : now.plan.startFrame;
      now.person.applyPose(now.plan.pose(f));
      // Keep the hidden twin pure in `t` by returning it smoothly backstage between its end and next start.
      const other = mine[1 - now.look];
      const activeSpan = mine[1].until - mine[0].until;
      const hideDur = now.look === 1 ? activeSpan : loop - activeSpan;
      const hideElapsed = now.look === 1 ? t - mine[0].until : ((t - mine[1].until) % loop + loop) % loop;
      const u = core.glide(0, 1, core.clamp(hideElapsed / Math.max(1e-6, hideDur)));
      other.person.applyPose(characters.blendPose(other.plan.endPose(), other.plan.startPose(), u));
    }
    watcher.applyPose(talk.layer(characters.poseStandingIdle(watcher, base, t, { loopPeriod: loop, seed: 'Watcher' }), watcher, 'Watcher', t));
  }
  const mood = core.daylightMood(core.evalDaylight({ sunElevation: 52, sunAzimuth: 40, cloud: 0.1, clarity: 0.65 }), { daylightFactor: 1, groundAlbedo: 0.34, label: 'day' });
  const light = core.composeLighting(mood, { keyShadow: { intensity: 0.8, angularSize: 0.018 } });
  const cam = { ...ENTRANCES_DEMO.view, distance: 9, near: 0.5, far: 20, ccMatte: 0 };
  const frames = loop * fps;
  const world = { name: 'entrances_demo', root, lighting: () => light, update: ({ frame, tLocal }) => pose(tLocal ?? frame / fps) };
  const director = core.createDirector({ theme: own, width, height, fps, worlds: [world], segments: [{ world: 'entrances_demo', start: 0, end: frames, shots: [{ type: 'hold', start: 0, end: frames, from: cam, to: cam }] }], lighting: { softShadows: true } });
  return { director, root, people, watcher, walks, talk, pose, totalFrames: frames, fps };
}

export default createScene;
