#!/usr/bin/env node
/**
 * NoeticEngine Unified Cross-Platform Terminal CLI (`bin/nengine.mjs`)
 *
 * Zero-dependency terminal interface for scaffolding, searching catalogs,
 * auditing scenes and audio, capturing stills/contact sheets/films on macOS, Windows, and Linux.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { pictureArgs, pictureFlags } from '../src/capture/picture_args.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const NENGINE_ROOT = path.resolve(__dirname, '..');
const IS_WIN = process.platform === 'win32';

// ── Terminal Formatting Helpers ──────────────────────────────────────────────

const USE_COLOR = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const ansi = (code, text) => (USE_COLOR ? `\x1b[${code}m${text}\x1b[0m` : String(text));
const bold = (s) => ansi('1', s);
const dim = (s) => ansi('2', s);
const green = (s) => ansi('32', s);
const red = (s) => ansi('31', s);
const yellow = (s) => ansi('33', s);
const cyan = (s) => ansi('36', s);

function readPackageMeta() {
  const pkgPath = path.join(NENGINE_ROOT, 'package.json');
  return JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
}

function parseSizeSpec(raw, fallbackW = 1920, fallbackH = 1080) {
  if (!raw) return { width: fallbackW, height: fallbackH };
  const m = /^(\d+)x(\d+)$/i.exec(String(raw).trim());
  if (!m) {
    throw new RangeError(`Invalid --size "${raw}" (expected WxH such as 1920x1080 or 1080x1920)`);
  }
  const width = Number(m[1]);
  const height = Number(m[2]);
  if (!(width >= 16 && height >= 16)) {
    throw new RangeError(`Invalid --size "${raw}": width and height must be >= 16`);
  }
  return { width, height };
}

function parseAspectDimensions(aspectRaw) {
  const aspect = String(aspectRaw || '16:9').trim();
  if (aspect === '9:16') return { width: 1080, height: 1920, aspect: '9:16' };
  if (aspect === '16:9') return { width: 1920, height: 1080, aspect: '16:9' };
  if (aspect === '1:1') return { width: 1080, height: 1080, aspect: '1:1' };
  if (aspect === '4:5') return { width: 1080, height: 1350, aspect: '4:5' };
  const m = /^(\d+):(\d+)$/.exec(aspect);
  if (m) {
    const aw = Number(m[1]);
    const ah = Number(m[2]);
    if (aw > 0 && ah > 0) {
      const base = 1080;
      return aw >= ah
        ? { width: Math.round((base * aw) / ah), height: base, aspect }
        : { width: base, height: Math.round((base * ah) / aw), aspect };
    }
  }
  throw new RangeError(`Invalid --aspect "${aspectRaw}" (expected 9:16, 16:9, 1:1, 4:5, or W:H)`);
}

function findExecutableOnPath(baseName) {
  const candidates = IS_WIN
    ? (baseName.toLowerCase().endsWith('.exe') ? [baseName] : [`${baseName}.exe`, `${baseName}.cmd`, `${baseName}.bat`, baseName])
    : [baseName];
  const pathEnv = process.env.PATH || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const file of candidates) {
      const full = path.join(dir, file);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    }
  }
  return null;
}

function formatHelp() {
  const pkg = readPackageMeta();
  return [
    `${bold('NoeticEngine')} ${dim(`v${pkg.version}`)} — Procedural 3D animation, validation and audio`,
    '',
    bold('USAGE'),
    '  nengine <command> [options]',
    '',
    bold('COMMANDS'),
    `  ${cyan('new')} <name>                 Scaffold a scene, loop clock, .studio.json & cues.json`,
    `  ${cyan('catalog')} [query]            Search 780+ NoeticEngine catalog routes [--era YYYY] [--kind ...] [--json]`,
    `  ${cyan('audit')} <scene.js>           Run scene gates, document overrides, loop-seam & audio checks [--json]`,
    `  ${cyan('still')} <scene.js>           Capture a hardware-accelerated still frame [--frame N|--time S] [--out file]`,
    `  ${cyan('sheet')} <scene.js>           Capture a labeled multi-frame contact sheet [--count 6|--frames ...]`,
    `  ${cyan('render')} <scene.js>          Full sharded hardware render + audio mux + film audit [--out reel.mp4]`,
    `  ${cyan('audio')} <catalog|audit|plan> Inspect sound/voice catalogs, audit WAV/cue mixes, or plan room beds`,
    `  ${cyan('version')}                    Print NoeticEngine & runtime version info`,
    `  ${cyan('help')}                       Show this help message`,
    '',
    bold('EXAMPLES'),
    '  nengine new nocturnal_study --template gothic-study --duration 89 --aspect 9:16',
    '  nengine catalog chair --kind library --json',
    '  nengine audit showcase/handover_scene.js --frames 30 --json',
    '  nengine still showcase/handover_scene.js --frame 120 --size 1920x1080 --out hero.png',
    '  nengine still showcase/lighting_study.js --ambient-occlusion fine --scattering valley --color-grade amber',
    '  nengine audio catalog rain --json',
  ].join('\n');
}

// ── Scene Scaffolding Templates (`nengine new`) ──────────────────────────────

const VALID_TEMPLATES = Object.freeze([
  'gothic-study',
  'isometric-room',
  'street-reel',
  'dialogue',
  'blank',
]);

function sanitizeSceneName(raw) {
  const name = String(raw || '').trim();
  if (!name) throw new RangeError('nengine new: <name> is required');
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) {
    throw new RangeError(
      `nengine new: invalid scene name "${name}" (use letters, digits, "_" or "-", starting with a letter)`,
    );
  }
  return name;
}

function generateSceneSource({ name, template, durationSec, fps, width, height }) {
  const presetByTemplate = {
    'gothic-study': 'gothic_twilight',
    'isometric-room': 'candlelight_study',
    'street-reel': 'storm_night',
    dialogue: 'golden_afternoon',
    blank: 'archival_daylight',
  };
  const moodFallbackByTemplate = {
    'gothic-study': 'nightStudyWarmHearth',
    'isometric-room': 'nightStudyWarmHearth',
    'street-reel': 'twilightGrove',
    dialogue: 'lectureHall',
    blank: 'archivalDaylight',
  };
  const bgByTemplate = {
    'gothic-study': '#000000',
    'isometric-room': '#000000',
    'street-reel': '#000000',
    dialogue: '#14110E',
    blank: '#14110E',
  };

  const lightingPreset = presetByTemplate[template];
  const fallbackMood = moodFallbackByTemplate[template];
  const bgHex = bgByTemplate[template];

  let stageBody = '';
  let motionBody = '';
  let cameraSpec = '{ azimuth: 32, elevation: 21, target: [0, 0.92, 0], halfHeight: 1.55, distance: 10, near: 0.4, far: 24, ccMatte: 0 }';

  if (template === 'gothic-study') {
    stageBody = `
  const floorMat = K.mat('#3D2E22', 0.82, 0.04);
  const stoneMat = K.mat('#322E2B', 0.90, 0.02);
  const trimMat = K.mat('#513B2A', 0.72, 0.05);

  K.boxOn(root, floorMat, 0, -0.06, 0, 4.4, 0.06, 3.8).name = 'Floor';
  K.boxOn(root, stoneMat, 0, 0, -1.75, 4.4, 3.2, 0.22).name = 'BackWall';
  K.boxOn(root, stoneMat, -2.1, 0, 0, 0.22, 3.2, 3.8).name = 'LeftWall';
  K.boxOn(root, trimMat, 0, 0.85, -1.62, 1.12, 1.55, 0.08).name = 'WindowFrame';

  const desk = library.createSeminarTable(K, root, { name: 'StudyDesk', width: 1.45, depth: 0.74, topY: 0.76, x: 0.0, z: -0.45 });
  const chair = library.createStudyChair(K, root, { name: 'StudyChair', x: 0.0, z: 0.34, yaw: Math.PI });
  const books = library.createBookStack(K, root, { name: 'DeskBooks', count: 3, x: -0.46, y: 0.76, z: -0.52 });
  const candle = library.createTallowCandle(K, root, { name: 'DeskCandle', x: 0.48, y: 0.76, z: -0.54 });

  const scholar = characters.createFigure(K, root, {
    name: 'Scholar',
    height: 1.72,
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
    coat: 'jacket',
    hair: 'swept',
  });
  const scholarRoot = { x: 0.65, y: 0, z: 0.42, yaw: -2.45 };
  const scholarRest = scholar.restPose(scholarRoot);
  K.applyShadowDefaults(root);

  return {
    own,
    K,
    root,
    desk,
    chair,
    books,
    candle,
    figures: { scholar },
    restPoses: { scholar: scholarRest },
    practicals: [
      { id: 'desk_candle', kind: 'candle', priority: 10, pos: [0.48, 0.94, -0.54], intensity: 5.4, distance: 3.1 },
    ],
  };`;
    motionBody = `
  const { scholar } = stage.figures;
  const basePose = stage.restPoses.scholar;
  return (ctx) => {
    const f = ctx?.frame ?? 0;
    const t = clock.time(f);
    const sway = 0.025 * clock.harmonic(2, f);
    const pose = characters.poseStandingIdle(scholar, basePose, t, {
      seed: '${name}_scholar',
      amp: 0.42,
      loopPeriod: clock.durationSec,
    });
    pose.head.yaw = (pose.head.yaw || 0) + sway;
    scholar.applyPose(pose);
  };`;
  } else if (template === 'isometric-room') {
    stageBody = `
  K.boxOn(root, K.mat('#4B3B2D', 0.80, 0.04), 0, -0.06, 0, 4.2, 0.06, 4.2).name = 'Floor';
  K.boxOn(root, K.mat('#585048', 0.92, 0.02), 0, 0, -2.0, 4.2, 2.9, 0.18).name = 'NorthWall';
  K.boxOn(root, K.mat('#4E4740', 0.92, 0.02), -2.0, 0, 0, 0.18, 2.9, 4.2).name = 'WestWall';
  const table = library.createSeminarTable(K, root, { name: 'RoomTable', width: 1.3, depth: 0.72, topY: 0.74, x: 0, z: 0 });
  const chair = library.createStudyChair(K, root, { name: 'RoomChair', x: 0, z: 0.65, yaw: Math.PI });
  const books = library.createBookStack(K, root, { name: 'TableBooks', count: 2, x: -0.35, y: 0.74, z: -0.1 });
  const occupant = characters.createFigure(K, root, {
    name: 'Occupant',
    height: 1.70,
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
  });
  const rest = occupant.restPose({ x: 0.92, y: 0, z: 0.45, yaw: -2.1 });
  K.applyShadowDefaults(root);

  return {
    own,
    K,
    root,
    table,
    chair,
    books,
    figures: { occupant },
    restPoses: { occupant: rest },
    practicals: [
      { id: 'room_lamp', kind: 'candle', priority: 8, pos: [0.35, 1.35, -0.2], intensity: 5.0, distance: 3.6 },
    ],
  };`;
    motionBody = `
  const { occupant } = stage.figures;
  const basePose = stage.restPoses.occupant;
  return (ctx) => {
    const f = ctx?.frame ?? 0;
    const t = clock.time(f);
    const pose = characters.poseStandingIdle(occupant, basePose, t, {
      seed: '${name}_occupant',
      amp: 0.45,
      loopPeriod: clock.durationSec,
    });
    occupant.applyPose(pose);
  };`;
    cameraSpec = '{ azimuth: 45, elevation: 23, target: [0, 0.85, 0], halfHeight: 1.65, distance: 12, near: 0.4, far: 26, ccMatte: 0 }';
  } else if (template === 'street-reel') {
    stageBody = `
  K.boxOn(root, K.mat('#3A3835', 0.92, 0.02), 0, -0.06, 0, 5.2, 0.06, 4.4).name = 'CobbleBase';
  K.boxOn(root, K.mat('#473E36', 0.90, 0.02), 0, 0, -1.65, 5.2, 3.6, 0.24).name = 'FacadeWall';
  const lamp = library.createStreetLamp(K, root, { name: 'CornerLamp', x: -1.25, z: -0.95 });
  const walker = characters.createFigure(K, root, {
    name: 'Passerby',
    height: 1.74,
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
    coat: 'overcoat',
  });
  const rest = walker.restPose({ x: 0.12, y: 0, z: 0.25, yaw: 0.35 });
  K.applyShadowDefaults(root);

  return {
    own,
    K,
    root,
    lamp,
    figures: { walker },
    restPoses: { walker: rest },
    practicals: [
      { id: 'street_lantern', kind: 'candle', priority: 10, pos: [-1.25, 2.55, -0.95], intensity: 7.0, distance: 5.0 },
    ],
  };`;
    motionBody = `
  const { walker } = stage.figures;
  const basePose = stage.restPoses.walker;
  return (ctx) => {
    const f = ctx?.frame ?? 0;
    const t = clock.time(f);
    const pose = characters.poseStandingIdle(walker, basePose, t, {
      seed: '${name}_walker',
      amp: 0.48,
      loopPeriod: clock.durationSec,
    });
    walker.applyPose(pose);
  };`;
    cameraSpec = '{ azimuth: 16, elevation: 18, target: [0, 1.05, 0], halfHeight: 1.75, distance: 12, near: 0.4, far: 26, ccMatte: 0 }';
  } else if (template === 'dialogue') {
    stageBody = `
  K.boxOn(root, K.mat('#D0C6B6', 0.94, 0.0), 0, -0.04, 0, 7.0, 0.04, 5.5).name = 'Ground';
  K.boxOn(root, K.mat('#DFD4C2', 0.92, 0.0), 0, 0, -1.6, 7.0, 3.2, 0.2).name = 'Wall';
  const table = library.createSeminarTable(K, root, { name: 'DialogueTable', width: 1.2, depth: 0.65, topY: 0.74, x: 0, z: 0.55 });
  const speakerA = characters.createFigure(K, root, {
    name: 'SpeakerA',
    height: 1.74,
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
    coat: 'jacket',
  });
  const speakerB = characters.createFigure(K, root, {
    name: 'SpeakerB',
    height: 1.67,
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
    coat: 'shirt',
    hair: 'bun',
  });
  const restA = speakerA.restPose({ x: -0.52, y: 0, z: 0.0, yaw: 1.28 });
  const restB = speakerB.restPose({ x: 0.52, y: 0, z: 0.0, yaw: -1.28 });
  K.applyShadowDefaults(root);

  return {
    own,
    K,
    root,
    table,
    figures: { speakerA, speakerB },
    restPoses: { speakerA: restA, speakerB: restB },
    practicals: [],
  };`;
    motionBody = `
  const { speakerA, speakerB } = stage.figures;
  return (ctx) => {
    const f = ctx?.frame ?? 0;
    const t = clock.time(f);
    const nodA = 0.04 * clock.harmonic(3, f);
    const nodB = 0.04 * clock.harmonic(3, f, Math.PI * 0.5);
    const poseA = characters.poseStandingIdle(speakerA, stage.restPoses.speakerA, t, {
      seed: '${name}_a',
      amp: 0.46,
      loopPeriod: clock.durationSec,
    });
    const poseB = characters.poseStandingIdle(speakerB, stage.restPoses.speakerB, t, {
      seed: '${name}_b',
      amp: 0.46,
      loopPeriod: clock.durationSec,
    });
    poseA.head.pitch = (poseA.head.pitch || 0) + nodA;
    poseB.head.pitch = (poseB.head.pitch || 0) + nodB;
    speakerA.applyPose(poseA);
    speakerB.applyPose(poseB);
  };`;
    cameraSpec = '{ azimuth: 8, elevation: 15, target: [0, 0.92, 0.1], halfHeight: 1.28, distance: 10, near: 0.4, far: 22, ccMatte: 0 }';
  } else {
    // blank
    stageBody = `
  K.boxOn(root, K.mat('#3A3530', 0.92, 0.02), 0, -0.04, 0, 5.0, 0.04, 5.0).name = 'Ground';
  K.boxOn(root, K.mat('#7A6852', 0.68, 0.05), 0, 0, 0, 0.6, 0.6, 0.6).name = 'MarkerBlock';
  K.applyShadowDefaults(root);

  return {
    own,
    K,
    root,
    figures: {},
    restPoses: {},
    practicals: [],
  };`;
    motionBody = `
  const marker = stage.root.getObjectByName('MarkerBlock');
  return (ctx) => {
    const f = ctx?.frame ?? 0;
    if (marker) {
      marker.rotation.y = 0.25 * clock.harmonic(1, f);
    }
  };`;
    cameraSpec = '{ azimuth: 35, elevation: 22, target: [0, 0.35, 0], halfHeight: 1.2, distance: 9, near: 0.4, far: 20, ccMatte: 0 }';
  }

  return `/**
 * ${name} — NoeticEngine Scene (${template})
 *
 * Exports \`createStage(opts)\`, \`createMotion(stage, opts)\`, and \`createScene(opts)\`
 * for independent motion updates and deterministic loop closure.
 */

import { core, characters, library } from 'nengine';

const T = core.THREE;
const TAU = Math.PI * 2;

export const SCENE_META = Object.freeze({
  name: '${name}',
  template: '${template}',
  durationSec: ${durationSec},
  fps: ${fps},
  width: ${width},
  height: ${height},
  lightingPreset: '${lightingPreset}',
});

function makeLoopClock({ durationSec, fps }) {
  if (typeof core.createLoopClock === 'function') {
    return core.createLoopClock({ durationSec, fps });
  }
  const totalFrames = Math.max(2, Math.round(durationSec * fps));
  const wrapFrame = (f) => {
    const m = f % totalFrames;
    const w = m < 0 ? m + totalFrames : m;
    return w === 0 || w === totalFrames ? 0 : w;
  };
  const phase = (f) => wrapFrame(f) / totalFrames;
  return Object.freeze({
    durationSec: totalFrames / fps,
    fps,
    totalFrames,
    phase,
    time: (f) => wrapFrame(f) / fps,
    harmonic: (k, f, phaseRad = 0) => Math.sin(TAU * k * phase(f) + phaseRad),
    harmonicCos: (k, f, phaseRad = 0) => Math.cos(TAU * k * phase(f) + phaseRad),
  });
}

export function createStage({ theme = 'night_study' } = {}) {
  const own = core.createTheme(theme, {
    id: '${name}',
    palette: { ground: '${bgHex}' },
    outline: { color: '#E6E2DA', opacity: 0.22, widthPx1080: 1.5 },
  });
  const K = core.createAtelier(own);
  const root = new T.Group();
  root.name = '${name}';
${stageBody}
}

export function createMotion(stage, { durationSec = SCENE_META.durationSec, fps = SCENE_META.fps } = {}) {
  const clock = makeLoopClock({ durationSec, fps });
  const update = (() => {${motionBody}
  })();

  const roomLighting = typeof core.createRoomLighting === 'function'
    ? core.createRoomLighting(null, SCENE_META.lightingPreset, {
        practicals: stage.practicals,
        loopPeriod: clock.durationSec,
      })
    : null;

  const fallbackLight = core.composeLighting('${fallbackMood}', {
    points: (stage.practicals || []).filter((p) => p.pos).map((p) => ({
      pos: p.pos,
      intensity: p.intensity,
      distance: p.distance,
    })),
    keyShadow: { intensity: 0.84, angularSize: 0.018 },
  });

  const lighting = (ctx) => (roomLighting ? roomLighting.apply(clock.time(ctx?.frame ?? 0), { candleFlicker: 0.7 }) : fallbackLight);
  return { clock, update, lighting };
}

export function createScene({
  theme = 'night_study',
  width = SCENE_META.width,
  height = SCENE_META.height,
  fps = SCENE_META.fps,
  durationSec = SCENE_META.durationSec,
} = {}) {
  const stage = createStage({ theme });
  const motion = createMotion(stage, { durationSec, fps });
  const totalFrames = motion.clock.totalFrames;
  const cam = ${cameraSpec};

  const world = {
    name: '${name}',
    root: stage.root,
    lighting: motion.lighting,
    update: motion.update,
  };

  const director = core.createDirector({
    theme: stage.own,
    width,
    height,
    fps,
    loop: true,
    worlds: [world],
    segments: [
      {
        world: '${name}',
        start: 0,
        end: totalFrames,
        loop: true,
        shots: [{ type: 'hold', start: 0, end: totalFrames, from: cam, to: cam }],
      },
    ],
    lighting: { softShadows: true },
  });

  return {
    director,
    root: stage.root,
    figures: stage.figures,
    clock: motion.clock,
    totalFrames,
    fps,
    loop: true,
  };
}

export default createScene;
`;
}

function generateStarterCues({ name, template, durationSec }) {
  const starterByTemplate = {
    'gothic-study': [
      { id: 'room_bed', sound: 'room_scriptorium', level: 'room_quiet', start: 0, duration: durationSec, distance: 2.0, loop: true },
      { id: 'rain_window', sound: 'rain_window_indoor', level: 'rain_light', start: 0, duration: durationSec, distance: 2.4, obstructionDb: 6, loop: true },
    ],
    'isometric-room': [
      { id: 'room_bed', sound: 'room_scriptorium', level: 'room_quiet', start: 0, duration: durationSec, distance: 2.0, loop: true },
    ],
    'street-reel': [
      { id: 'street_bed', sound: 'street_gaslit_night', level: 'street_quiet', start: 0, duration: durationSec, distance: 4.5, loop: true },
    ],
    dialogue: [
      { id: 'room_bed', sound: 'room_scriptorium', level: 'room_quiet', start: 0, duration: durationSec, distance: 2.0, loop: true },
    ],
    blank: [
      { id: 'room_bed', sound: 'room_scriptorium', level: 'room_quiet', start: 0, duration: durationSec, distance: 2.0, loop: true },
    ],
  };
  return {
    scene: `${name}.js`,
    duration: durationSec,
    loop: true,
    sampleRate: 48000,
    cues: starterByTemplate[template] || starterByTemplate.blank,
  };
}

// ── Minimal Pure-JS WAV PCM Reader (for `nengine audio audit <wav>`) ─────────

function readWavFile(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new RangeError(`Not a valid RIFF/WAVE file: "${filePath}"`);
  }
  let offset = 12;
  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataStart = -1;
  let dataLength = 0;

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      audioFormat = buf.readUInt16LE(body);
      numChannels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bitsPerSample = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataStart = body;
      dataLength = Math.min(size, buf.length - body);
      break;
    }
    offset = body + size + (size % 2);
  }

  if (dataStart < 0 || !numChannels || !sampleRate || !bitsPerSample) {
    throw new RangeError(`Incomplete WAV header or missing data chunk in "${filePath}"`);
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new RangeError(`Unsupported WAV format code ${audioFormat} (expected PCM=1 or IEEE float=3)`);
  }

  const bytesPerSample = bitsPerSample / 8;
  const frameSize = bytesPerSample * numChannels;
  const numFrames = Math.floor(dataLength / frameSize);
  const channels = Array.from({ length: numChannels }, () => new Float64Array(numFrames));

  for (let i = 0; i < numFrames; i++) {
    const frameOff = dataStart + i * frameSize;
    for (let ch = 0; ch < numChannels; ch++) {
      const p = frameOff + ch * bytesPerSample;
      let sample = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        sample = buf.readFloatLE(p);
      } else if (bitsPerSample === 16) {
        sample = buf.readInt16LE(p) / 32768;
      } else if (bitsPerSample === 24) {
        const b0 = buf[p];
        const b1 = buf[p + 1];
        const b2 = buf[p + 2];
        let v = b0 | (b1 << 8) | (b2 << 16);
        if (v & 0x800000) v |= ~0xffffff;
        sample = v / 8388608;
      } else if (bitsPerSample === 32) {
        sample = buf.readInt32LE(p) / 2147483648;
      } else if (bitsPerSample === 8) {
        sample = (buf[p] - 128) / 128;
      } else {
        throw new RangeError(`Unsupported WAV bit depth: ${bitsPerSample}`);
      }
      channels[ch][i] = sample;
    }
  }

  return { channels, sampleRate, numChannels, bitsPerSample, numFrames, durationSec: numFrames / sampleRate };
}

// ── Subcommand Implementations ───────────────────────────────────────────────

async function cmdVersion(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { json: { type: 'boolean', default: false } },
  });
  const pkg = readPackageMeta();
  const info = {
    name: pkg.name,
    version: pkg.version,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
  };
  if (values.json) {
    console.log(JSON.stringify(info, null, 2));
  } else {
    console.log(`NoeticEngine · ${info.name} ${info.version} (node ${info.node}, ${info.platform}/${info.arch})`);
  }
  return 0;
}

async function cmdNew(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      template: { type: 'string', default: 'gothic-study' },
      duration: { type: 'string', default: '59' },
      aspect: { type: 'string', default: '16:9' },
      fps: { type: 'string', default: '60' },
      dir: { type: 'string' },
      force: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length < 1) {
    console.error('Usage: nengine new <name> [--template gothic-study|isometric-room|street-reel|dialogue|blank] [--duration 59|89] [--aspect 9:16|16:9] [--dir path]');
    return 2;
  }

  const name = sanitizeSceneName(positionals[0]);
  const template = String(values.template || 'gothic-study').trim();
  if (!VALID_TEMPLATES.includes(template)) {
    throw new RangeError(`Unknown --template "${template}" (expected one of: ${VALID_TEMPLATES.join(', ')})`);
  }

  const durationSec = Number(values.duration);
  if (!Number.isFinite(durationSec) || !(durationSec > 0)) {
    throw new RangeError(`Invalid --duration "${values.duration}" (must be a positive number of seconds)`);
  }
  const fps = Number(values.fps);
  if (!Number.isFinite(fps) || !(fps > 0)) {
    throw new RangeError(`Invalid --fps "${values.fps}" (must be a positive number)`);
  }

  const { width, height, aspect } = parseAspectDimensions(values.aspect);
  const parentDir = values.dir ? path.resolve(values.dir) : process.cwd();
  const projectDir = path.join(parentDir, name);
  const sceneFile = path.join(projectDir, `${name}.js`);
  const studioDocFile = path.join(projectDir, `${name}.studio.json`);
  const cuesFile = path.join(projectDir, 'cues.json');

  if (!values.force && fs.existsSync(sceneFile)) {
    throw new Error(`Refusing to overwrite existing scene "${sceneFile}" (pass --force to overwrite)`);
  }

  const { createEmptyDocument, saveStudioDocument } = await import('../src/studio/document.js');
  await mkdir(projectDir, { recursive: true });

  const sceneSource = generateSceneSource({ name, template, durationSec, fps, width, height });
  await writeFile(sceneFile, sceneSource, 'utf8');

  const studioDoc = createEmptyDocument(`${name}.js`);
  studioDoc.export = { width, height, fps, aspect, durationSec };
  await saveStudioDocument(studioDocFile, studioDoc);

  const cues = generateStarterCues({ name, template, durationSec });
  await writeFile(cuesFile, `${JSON.stringify(cues, null, 2)}\n`, 'utf8');

  const result = {
    ok: true,
    name,
    template,
    durationSec,
    fps,
    width,
    height,
    aspect,
    dir: projectDir,
    files: {
      scene: sceneFile,
      studioDocument: studioDocFile,
      cues: cuesFile,
    },
  };

  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`${green('Created')} NoeticEngine scene ${bold(name)} (${template}, ${durationSec}s @ ${fps} fps, ${width}x${height})`);
    console.log(`  scene:    ${sceneFile}`);
    console.log(`  document: ${studioDocFile}`);
    console.log(`  audio:    ${cuesFile}`);
    console.log('');
    console.log(dim(`Next: nengine audit "${sceneFile}" --frames 12`));
  }
  return 0;
}

function extractEraFromEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (Array.isArray(entry.era) && entry.era.length >= 2) return entry.era;
  if (entry.meta && Array.isArray(entry.meta.era)) return entry.meta.era;
  return null;
}

function matchesEra(era, year) {
  if (!era) return false;
  const from = era[0] ?? -Infinity;
  const to = era[1] ?? Infinity;
  return year >= from && year <= to;
}

async function cmdCatalog(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      era: { type: 'string' },
      kind: { type: 'string' },
      limit: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  const query = positionals.join(' ').trim();
  const kindFilter = values.kind ? String(values.kind).trim().toLowerCase() : null;
  const eraYear = values.era !== undefined ? Number(values.era) : null;
  if (values.era !== undefined && !Number.isFinite(eraYear)) {
    throw new RangeError(`nengine catalog: --era must be a numeric year (got "${values.era}")`);
  }
  const limit = values.limit !== undefined ? Number(values.limit) : (values.json ? Infinity : 50);
  if (values.limit !== undefined && (!Number.isFinite(limit) || limit < 1)) {
    throw new RangeError(`nengine catalog: --limit must be >= 1 (got "${values.limit}")`);
  }

  const nengine = await import('../src/index.js');
  const allRoutes = nengine.listCatalogRoutes();
  const tokens = query ? query.toLowerCase().split(/\s+/).filter(Boolean) : [];

  const matched = [];
  for (let i = 0; i < allRoutes.length; i++) {
    const route = allRoutes[i];
    const parts = route.split('/');
    const domain = parts[0] || '';
    const category = parts[1] || '';
    const entryName = parts.slice(2).join('/');

    if (kindFilter) {
      const kindMatch =
        domain.toLowerCase() === kindFilter ||
        category.toLowerCase() === kindFilter ||
        category.toLowerCase().includes(kindFilter) ||
        `${domain}/${category}`.toLowerCase() === kindFilter;
      if (!kindMatch) continue;
    }

    let resolved = null;
    let era = null;
    if (eraYear !== null || tokens.length > 0 || values.json) {
      try {
        resolved = nengine.resolveCatalog(route);
        era = extractEraFromEntry(resolved);
      } catch {
        resolved = null;
      }
    }

    if (eraYear !== null && !matchesEra(era, eraYear)) continue;

    if (tokens.length > 0) {
      const haystack = [
        route,
        typeof resolved === 'object' && resolved ? (resolved.label || resolved.prompt || resolved.description || '') : '',
      ].join(' ').toLowerCase();
      if (!tokens.every((tok) => haystack.includes(tok))) continue;
    }

    const entryType = typeof resolved === 'function' ? 'factory' : typeof resolved === 'object' && resolved ? 'spec' : typeof resolved;
    const usage = entryType === 'factory'
      ? `resolveCatalog('${route}')(K, root, { name: '...' })`
      : `resolveCatalog('${route}')`;

    matched.push({
      route,
      domain,
      category,
      name: entryName,
      type: entryType,
      usage,
      ...(era ? { era } : {}),
    });
  }

  const shown = Number.isFinite(limit) ? matched.slice(0, limit) : matched;
  const payload = {
    total: allRoutes.length,
    matched: matched.length,
    shown: shown.length,
    query: query || null,
    kind: kindFilter,
    era: eraYear,
    routes: shown,
  };

  if (values.json) {
    console.log(JSON.stringify(payload, null, 2));
    return 0;
  }

  console.log(`${bold('NoeticEngine Catalog')} — ${matched.length} of ${allRoutes.length} routes${query ? ` matching "${query}"` : ''}${kindFilter ? ` [${kindFilter}]` : ''}${eraYear !== null ? ` (era ${eraYear})` : ''}`);
  if (shown.length === 0) {
    console.log(dim('  No matching routes found.'));
    return 0;
  }
  for (const item of shown) {
    const eraTag = item.era ? dim(` [${item.era[0] ?? '..'}..${item.era[1] ?? '..'}]`) : '';
    console.log(`  ${cyan(item.route.padEnd(48))} ${dim(item.type.padEnd(8))} ${item.usage}${eraTag}`);
  }
  if (matched.length > shown.length) {
    console.log(dim(`  ... +${matched.length - shown.length} more (pass --limit N or --json)`));
  }
  return 0;
}

async function runDocumentAndLoopChecks(sceneAbs, { docPath, loopCheck, exactCheck, framesList, width, height }) {
  const { ensureCaptureImportMap } = await import('../src/validation/gates/load_scene.mjs');
  const { loadStudioDocument, applyDocument } = await import('../src/studio/document.js');
  const { auditSeekParity } = await import('../src/validation/index.js');

  ensureCaptureImportMap();
  const mod = await import(pathToFileURL(sceneAbs).href);
  const factory = mod.createScene || mod.default;
  if (typeof factory !== 'function') {
    throw new Error(`Scene "${sceneAbs}" does not export createScene()`);
  }

  const built = await factory({ width, height, bake: false });
  const director = built?.director;
  if (!director || typeof director.evaluate !== 'function') {
    throw new Error(`Scene "${sceneAbs}" did not return a director`);
  }

  let docResult = null;
  let appliedHandle = null;
  if (docPath) {
    const doc = await loadStudioDocument(docPath);
    appliedHandle = applyDocument(built, doc);
    docResult = {
      path: path.resolve(docPath),
      applied: appliedHandle.applied,
      summary: appliedHandle.summary,
    };
  }

  const totalFrames = built.totalFrames ?? director.totalFrames ?? 1;
  let seekParity = null;
  if (docPath || exactCheck) {
    const sampleFrames = Array.isArray(framesList) && framesList.length > 0
      ? framesList.filter((f) => f >= 0 && f < totalFrames)
      : [0, Math.floor(totalFrames * 0.25), Math.floor(totalFrames * 0.5), Math.max(0, totalFrames - 1)];
    const uniqueFrames = [...new Set(sampleFrames)].sort((a, b) => a - b);
    const parity = auditSeekParity(
      (f) => director.signature(f),
      uniqueFrames,
      { seed: 7 },
    );
    seekParity = {
      ok: Boolean(parity.ok),
      framesChecked: uniqueFrames.length,
      mismatches: parity.mismatches?.length ?? 0,
    };
  }

  let loopReport = null;
  if (loopCheck) {
    const lastIdx = Math.max(0, totalFrames - 1);
    const sig0 = director.signature(0);
    const sigEnd = director.signature(lastIdx);
    const sig0Again = director.signature(0);
    const identical = sig0 === sigEnd;
    loopReport = {
      ok: identical && sig0 === sig0Again,
      frame0: 0,
      frameEnd: lastIdx,
      frame0Digest: sig0,
      frameEndDigest: sigEnd,
      identical,
      seekStable: sig0 === sig0Again,
    };
  }

  if (appliedHandle) appliedHandle.restore();
  return { document: docResult, seekParity, loop: loopReport };
}

async function cmdAudit(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      exact: { type: 'boolean', default: false },
      loop: { type: 'boolean', default: false },
      frames: { type: 'string' },
      start: { type: 'string' },
      end: { type: 'string' },
      width: { type: 'string', default: '1280' },
      height: { type: 'string', default: '720' },
      document: { type: 'string' },
      audio: { type: 'string' },
      timeout: { type: 'string' },
      all: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length !== 1) {
    console.error('Usage: nengine audit <scene.js> [--exact] [--loop] [--frames N|f0,f1] [--document file.studio.json] [--audio path] [--json]');
    return 2;
  }

  const sceneArg = positionals[0];
  const sceneAbs = path.resolve(sceneArg);
  if (!fs.existsSync(sceneAbs)) {
    const msg = `Scene file not found: "${sceneArg}"`;
    if (values.json) console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
    else console.error(`${red('FAIL')} ${msg}`);
    return 1;
  }

  const width = Number(values.width);
  const height = Number(values.height);
  const ctx = { scene: sceneAbs, width, height };

  let explicitFrameList = null;
  if (values.frames !== undefined) {
    const raw = String(values.frames).trim();
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      if (!(n >= 1)) throw new RangeError('--frames count must be >= 1');
      ctx.start = 0;
      ctx.end = n;
    } else if (/^\d+(,\d+)+$/.test(raw)) {
      explicitFrameList = raw.split(',').map(Number);
      ctx.frames = explicitFrameList;
    } else {
      throw new RangeError(`Invalid --frames "${raw}" (expected positive integer count or comma-separated frame indices)`);
    }
  }
  if (values.start !== undefined) ctx.start = Number(values.start);
  if (values.end !== undefined) ctx.end = Number(values.end);
  if (values.timeout !== undefined) ctx.timeoutMs = Number(values.timeout);
  if (values.loop) ctx.loop = true;

  const { runSceneGate, formatSceneGateReport } = await import('../src/validation/gates/scene.mjs');
  const gateReport = await runSceneGate(ctx, { allowDefaultRange: true });

  let extra = null;
  if (values.document || values.loop || values.exact) {
    extra = await runDocumentAndLoopChecks(sceneAbs, {
      docPath: values.document || null,
      loopCheck: values.loop,
      exactCheck: values.exact,
      framesList: explicitFrameList,
      width,
      height,
    });
  }

  let audioReport = null;
  if (values.audio) {
    audioReport = await auditAudioPath(values.audio, { loop: values.loop });
  }

  const ok =
    Boolean(gateReport.ok) &&
    (!extra?.seekParity || extra.seekParity.ok) &&
    (!extra?.loop || extra.loop.ok) &&
    (!audioReport || audioReport.ok);

  const combined = {
    ok,
    scene: sceneAbs,
    exact: values.exact,
    gates: gateReport,
    ...(extra?.document ? { document: extra.document } : {}),
    ...(extra?.seekParity ? { seekParity: extra.seekParity } : {}),
    ...(extra?.loop ? { loop: extra.loop } : {}),
    ...(audioReport ? { audio: audioReport } : {}),
  };

  if (values.json) {
    console.log(JSON.stringify(combined, null, 2));
  } else {
    console.log(formatSceneGateReport(gateReport, sceneArg, { all: values.all }));
    if (extra?.document) {
      console.log(`  document: ${extra.document.path} (${JSON.stringify(extra.document.summary)})`);
    }
    if (extra?.seekParity) {
      const s = extra.seekParity;
      console.log(`  seek-parity: ${s.ok ? green('PASS') : red('FAIL')} (${s.framesChecked} frames, ${s.mismatches} mismatches)`);
    }
    if (extra?.loop) {
      const l = extra.loop;
      console.log(`  loop-seam:   ${l.ok ? green('PASS') : red('FAIL')} (frame ${l.frame0} ${l.identical ? '===' : '!=='} frame ${l.frameEnd})`);
    }
    if (audioReport) {
      console.log(`  audio:       ${audioReport.ok ? green('PASS') : red('FAIL')} (${audioReport.kind})`);
    }
  }

  return ok ? 0 : 1;
}

async function cmdStill(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ...pictureFlags,
      frame: { type: 'string' },
      time: { type: 'string' },
      size: { type: 'string', default: '1920x1080' },
      samples: { type: 'string', default: '4' },
      fps: { type: 'string', default: '60' },
      theme: { type: 'string', default: 'night_study' },
      document: { type: 'string' },
      out: { type: 'string', default: 'still.png' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length !== 1) {
    console.error('Usage: nengine still <scene.js> [--frame 0|--time 1.5] [--size 1920x1080] [--samples 4] [--document file.studio.json] [--out still.png]');
    return 2;
  }

  const sceneAbs = path.resolve(positionals[0]);
  if (!fs.existsSync(sceneAbs)) {
    throw new Error(`nengine still: scene file not found "${positionals[0]}"`);
  }

  const { width, height } = parseSizeSpec(values.size);
  const fps = Number(values.fps);
  const samples = Number(values.samples);
  const frame = values.frame !== undefined
    ? Math.max(0, Math.round(Number(values.frame)))
    : values.time !== undefined
      ? Math.max(0, Math.round(Number(values.time) * fps))
      : 0;

  if (!Number.isFinite(frame) || !Number.isFinite(samples) || samples < 1) {
    throw new RangeError('nengine still: invalid --frame/--time/--samples value');
  }

  let loadedDocument = null;
  if (values.document) {
    const { loadStudioDocument } = await import('../src/studio/document.js');
    loadedDocument = await loadStudioDocument(values.document);
  }

  const outAbs = path.resolve(values.out);
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'nengine-still-'));
  try {
    const { captureSharded, resolveThemeOption } = await import('../src/capture/index.js');
    const theme = await resolveThemeOption(values.theme);
    await captureSharded({
      ...pictureArgs(values),
      scene: sceneAbs,
      stillsOnly: true,
      frames: [frame],
      names: ['still'],
      dir: tmpDir,
      width,
      height,
      samples,
      fps,
      theme,
      document: loadedDocument,
      requireMetal: process.platform === 'darwin',
    });
    const rendered = path.join(tmpDir, 'still.png');
    await mkdir(path.dirname(outAbs), { recursive: true });
    await rename(rendered, outAbs);

    if (values.json) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            scene: sceneAbs,
            frame,
            width,
            height,
            samples,
            ...(values.document ? { document: path.resolve(values.document) } : {}),
            out: outAbs,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(`${green('Captured still')} frame ${frame} (${width}x${height}, ${samples}x) -> ${outAbs}`);
    }
    return 0;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function cmdSheet(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ...pictureFlags,
      frames: { type: 'string' },
      count: { type: 'string', default: '6' },
      range: { type: 'string' },
      size: { type: 'string', default: '1920x1080' },
      samples: { type: 'string', default: '1' },
      fps: { type: 'string', default: '60' },
      theme: { type: 'string', default: 'night_study' },
      out: { type: 'string', default: 'sheet.png' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length !== 1) {
    console.error('Usage: nengine sheet <scene.js> [--frames 0,60,120|--count 6] [--range 0..359] [--size 1920x1080] [--out sheet.png]');
    return 2;
  }

  const sceneAbs = path.resolve(positionals[0]);
  if (!fs.existsSync(sceneAbs)) {
    throw new Error(`nengine sheet: scene file not found "${positionals[0]}"`);
  }

  const { width, height } = parseSizeSpec(values.size);
  const samples = Number(values.samples);
  const fps = Number(values.fps);

  let frameList;
  if (values.frames) {
    if (!/^\d+(,\d+)*$/.test(values.frames.trim())) {
      throw new RangeError(`nengine sheet: --frames must be comma-separated integers (got "${values.frames}")`);
    }
    frameList = values.frames.trim().split(',').map(Number);
  } else {
    const count = Math.max(1, Math.round(Number(values.count)));
    let startF = 0;
    let endF = 300;
    if (values.range) {
      const m = /^(\d+)(?:\.\.|:)(\d+)$/.exec(values.range.trim());
      if (!m) throw new RangeError(`nengine sheet: invalid --range "${values.range}" (expected start..end or start:end)`);
      startF = Number(m[1]);
      endF = Number(m[2]);
    } else {
      const { ensureCaptureImportMap } = await import('../src/validation/gates/load_scene.mjs');
      ensureCaptureImportMap();
      const mod = await import(pathToFileURL(sceneAbs).href);
      const factory = mod.createScene || mod.default;
      const built = await factory({ width, height, bake: false });
      endF = Math.max(1, (built?.totalFrames ?? built?.director?.totalFrames ?? 60) - 1);
    }
    frameList = [];
    for (let i = 0; i < count; i++) {
      const u = count === 1 ? 0 : i / (count - 1);
      frameList.push(Math.round(startF + u * (endF - startF)));
    }
    frameList = [...new Set(frameList)];
  }

  const outAbs = path.resolve(values.out);
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'nengine-sheet-'));
  try {
    const { captureSharded, resolveThemeOption } = await import('../src/capture/index.js');
    const theme = await resolveThemeOption(values.theme);
    const names = frameList.map((_, i) => `frame_${String(i).padStart(4, '0')}`);
    const cols = Math.min(frameList.length, Math.ceil(Math.sqrt(frameList.length)));
    const rows = Math.ceil(frameList.length / cols);
    const tileW = Math.max(64, Math.floor(width / cols));
    const tileH = Math.max(64, Math.floor(height / rows));

    await captureSharded({
      ...pictureArgs(values),
      scene: sceneAbs,
      stillsOnly: true,
      frames: frameList,
      names,
      dir: tmpDir,
      width: tileW,
      height: tileH,
      samples,
      fps,
      theme,
      requireMetal: process.platform === 'darwin',
    });

    const ffmpeg = findExecutableOnPath('ffmpeg');
    if (!ffmpeg) {
      throw new Error('nengine sheet: ffmpeg not found on PATH to compose contact sheet');
    }

    await mkdir(path.dirname(outAbs), { recursive: true });
    const pattern = path.join(tmpDir, 'frame_%04d.png');
    const ff = spawnSync(
      ffmpeg,
      ['-y', '-i', pattern, '-vf', `tile=${cols}x${rows}:padding=4:color=black`, outAbs],
      { stdio: 'pipe', encoding: 'utf8' },
    );
    if (ff.status !== 0) {
      throw new Error(`nengine sheet: ffmpeg failed: ${ff.stderr || ff.stdout}`);
    }

    if (values.json) {
      console.log(JSON.stringify({ ok: true, scene: sceneAbs, frames: frameList, cols, rows, out: outAbs }, null, 2));
    } else {
      console.log(`${green('Captured contact sheet')} (${frameList.length} frames, ${cols}x${rows}) -> ${outAbs}`);
    }
    return 0;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function cmdRender(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ...pictureFlags,
      audio: { type: 'string' },
      size: { type: 'string', default: '1920x1080' },
      fps: { type: 'string', default: '60' },
      samples: { type: 'string', default: '4' },
      range: { type: 'string' },
      total: { type: 'string' },
      theme: { type: 'string', default: 'night_study' },
      document: { type: 'string' },
      workers: { type: 'string', default: 'auto' },
      'audit-film': { type: 'boolean', default: false },
      out: { type: 'string', default: 'reel.mp4' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length !== 1) {
    console.error('Usage: nengine render <scene.js> [--audio mix.wav] [--size 1080x1920] [--fps 60] [--samples 4] [--out reel.mp4]');
    return 2;
  }

  const sceneAbs = path.resolve(positionals[0]);
  if (!fs.existsSync(sceneAbs)) {
    throw new Error(`nengine render: scene file not found "${positionals[0]}"`);
  }

  const { width, height } = parseSizeSpec(values.size);
  const fps = Number(values.fps);
  const samples = Number(values.samples);

  let loadedDocument = null;
  if (values.document) {
    const { loadStudioDocument } = await import('../src/studio/document.js');
    loadedDocument = await loadStudioDocument(values.document);
  }

  let start = 0;
  let end = 0;
  if (values.range) {
    const m = /^(\d+)(?::|\.\.)(\d+)$/.exec(values.range.trim());
    if (!m) throw new RangeError(`nengine render: invalid --range "${values.range}" (expected start:end)`);
    start = Number(m[1]);
    end = Number(m[2]);
  } else if (values.total) {
    end = Number(values.total);
  } else {
    const { ensureCaptureImportMap } = await import('../src/validation/gates/load_scene.mjs');
    ensureCaptureImportMap();
    const mod = await import(pathToFileURL(sceneAbs).href);
    const factory = mod.createScene || mod.default;
    const built = await factory({ width, height, fps, bake: false });
    end = built?.totalFrames ?? built?.director?.totalFrames ?? 0;
  }

  if (!(end > start)) {
    throw new RangeError(`nengine render: invalid frame range [${start}, ${end})`);
  }

  const outAbs = path.resolve(values.out);
  const { captureSharded, resolveThemeOption, auditFilm } = await import('../src/capture/index.js');
  const theme = await resolveThemeOption(values.theme);
  await captureSharded({
    ...pictureArgs(values),
    scene: sceneAbs,
    out: outAbs,
    start,
    end,
    width,
    height,
    samples,
    fps,
    theme,
    document: loadedDocument,
    workers: values.workers === 'auto' ? 'auto' : Number(values.workers),
    audio: values.audio ? path.resolve(values.audio) : null,
    requireMetal: process.platform === 'darwin',
  });

  let filmAudit = null;
  if (values['audit-film'] && typeof auditFilm === 'function') {
    filmAudit = await auditFilm(outAbs);
  }

  if (values.json) {
    console.log(
      JSON.stringify(
        {
          ok: !filmAudit || filmAudit.ok,
          scene: sceneAbs,
          start,
          end,
          width,
          height,
          fps,
          ...(values.document ? { document: path.resolve(values.document) } : {}),
          out: outAbs,
          filmAudit,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`${green('Rendered film')} [${start}..${end}) (${width}x${height} @ ${fps} fps) -> ${outAbs}`);
  }
  return !filmAudit || filmAudit.ok ? 0 : 1;
}

async function auditAudioPath(targetPath, { loop = false, duration = null } = {}) {
  const abs = path.resolve(targetPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Audio file not found: "${targetPath}"`);
  }
  const ext = path.extname(abs).toLowerCase();
  const audioMod = await import('../src/audio/index.js');

  if (ext === '.json') {
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf8'));
    const cues = Array.isArray(parsed) ? parsed : parsed.cues;
    const dur = duration ?? parsed.duration ?? 60;
    const isLoop = Boolean(loop || parsed.loop);
    const rep = audioMod.auditMix(cues || [], { duration: dur, loop: isLoop });
    return {
      kind: 'cues',
      path: abs,
      duration: dur,
      loop: isLoop,
      ok: rep.ok,
      violations: rep.violations,
      checked: rep.checked,
    };
  }

  if (ext === '.wav') {
    const wav = readWavFile(abs);
    const lufs = audioMod.integratedLoudness(wav.channels, wav.sampleRate);
    const limiter = audioMod.limiterReserve(wav.channels, { sampleRate: wav.sampleRate });
    const join = loop && wav.durationSec >= 4 ? audioMod.measureJoin(wav.channels, { sampleRate: wav.sampleRate }) : null;
    const violations = [];
    if (limiter.peakDbtp > -0.5) {
      violations.push({ code: 'TRUE_PEAK_HIGH', message: `true peak ${limiter.peakDbtp.toFixed(2)} dBTP exceeds -0.5 dBTP`, value: limiter.peakDbtp, limit: -0.5 });
    }
    if (join) {
      if (Math.abs(join.floorDb) > audioMod.SOUNDTRACK_LIMITS.joinFloorDb) {
        violations.push({ code: 'JOIN_LEVEL', message: `loop floor delta ${join.floorDb.toFixed(2)} dB`, value: join.floorDb, limit: audioMod.SOUNDTRACK_LIMITS.joinFloorDb });
      }
      if (join.stepRatio > audioMod.SOUNDTRACK_LIMITS.joinStep) {
        violations.push({ code: 'JOIN_CLICK', message: `loop step ratio ${join.stepRatio.toFixed(2)}`, value: join.stepRatio, limit: audioMod.SOUNDTRACK_LIMITS.joinStep });
      }
    }
    return {
      kind: 'wav',
      path: abs,
      sampleRate: wav.sampleRate,
      channels: wav.numChannels,
      bitsPerSample: wav.bitsPerSample,
      durationSec: Number(wav.durationSec.toFixed(3)),
      lufs: Number.isFinite(lufs) ? Number(lufs.toFixed(2)) : null,
      peakDbtp: Number.isFinite(limiter.peakDbtp) ? Number(limiter.peakDbtp.toFixed(2)) : null,
      deepestLimiterDb: Number(limiter.deepestDb.toFixed(2)),
      ...(join ? { join } : {}),
      ok: violations.length === 0,
      violations,
    };
  }

  throw new RangeError(`nengine audio audit: unsupported file extension "${ext}" (expected .wav or .json)`);
}

async function cmdAudio(argv) {
  const sub = argv[0];
  const rest = argv.slice(1);
  if (!sub || sub === '--help' || sub === '-h') {
    console.log([
      bold('Usage: nengine audio <subcommand> [options]'),
      '',
      'Subcommands:',
      '  catalog [query] [--voices] [--sounds] [--space indoor|outdoor] [--use event|takes|loop] [--json]',
      '  audit <wav_or_cues.json> [--loop] [--duration S] [--json]',
      '  plan [setting] [--json]',
    ].join('\n'));
    return sub ? 0 : 2;
  }

  const audioMod = await import('../src/audio/index.js');

  if (sub === 'catalog') {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        voices: { type: 'boolean', default: false },
        sounds: { type: 'boolean', default: false },
        space: { type: 'string' },
        use: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
    });
    const q = positionals.join(' ').trim().toLowerCase();
    const wantSounds = values.sounds || !values.voices;
    const wantVoices = values.voices || !values.sounds;

    const sounds = wantSounds
      ? Object.values(audioMod.SOUND_CATALOG).filter((s) => {
          if (values.space && s.space !== values.space && s.space !== 'any') return false;
          if (values.use && s.use !== values.use) return false;
          if (!q) return true;
          return `${s.key} ${s.family} ${s.category} ${s.prompt || ''}`.toLowerCase().includes(q);
        })
      : [];

    const voices = wantVoices
      ? Object.values(audioMod.VOICE_CATALOG).filter((v) => {
          if (!q) return true;
          return `${v.key} ${v.languageCode} ${v.region} ${v.manner} ${v.description}`.toLowerCase().includes(q);
        })
      : [];

    const payload = {
      query: q || null,
      soundsCount: sounds.length,
      voicesCount: voices.length,
      sounds: sounds.map((s) => ({
        key: s.key,
        family: s.family,
        use: s.use,
        space: s.space,
        level: s.level,
        quality: s.quality,
      })),
      voices: voices.map((v) => ({
        key: v.key,
        languageCode: v.languageCode,
        region: v.region,
        age: v.age,
        gender: v.gender,
        manner: v.manner,
        accent: v.accent,
      })),
    };

    if (values.json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(`${bold('NoeticEngine Audio Catalog')} — ${sounds.length} sounds, ${voices.length} voices`);
      for (const s of payload.sounds.slice(0, 30)) {
        console.log(`  ${cyan(s.key.padEnd(36))} ${dim(`${s.use}/${s.space}`.padEnd(16))} level=${s.level} (${s.quality})`);
      }
      if (payload.sounds.length > 30) console.log(dim(`  ... +${payload.sounds.length - 30} more sounds`));
      for (const v of payload.voices.slice(0, 20)) {
        console.log(`  ${yellow(v.key.padEnd(36))} ${dim(`${v.languageCode}/${v.region}`.padEnd(20))} ${v.manner} (${v.accent})`);
      }
    }
    return 0;
  }

  if (sub === 'audit') {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        loop: { type: 'boolean', default: false },
        duration: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
    });
    if (positionals.length !== 1) {
      console.error('Usage: nengine audio audit <mix.wav|cues.json> [--loop] [--duration S] [--json]');
      return 2;
    }
    const rep = await auditAudioPath(positionals[0], {
      loop: values.loop,
      duration: values.duration !== undefined ? Number(values.duration) : null,
    });
    if (values.json) {
      console.log(JSON.stringify(rep, null, 2));
    } else {
      console.log(`${rep.ok ? green('PASS') : red('FAIL')} audio audit (${rep.kind}): ${rep.path}`);
      if (rep.kind === 'wav') {
        console.log(`  ${rep.durationSec}s | ${rep.sampleRate} Hz | ${rep.channels} ch | ${rep.lufs ?? '-inf'} LUFS | peak ${rep.peakDbtp ?? '-inf'} dBTP`);
      }
      for (const v of rep.violations) {
        console.log(`  - [${v.code}] ${v.message}`);
      }
    }
    return rep.ok ? 0 : 1;
  }

  if (sub === 'plan') {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: { json: { type: 'boolean', default: false } },
    });
    const setting = positionals[0];
    if (!setting) {
      const settings = Object.keys(audioMod.TYPICAL_SOURCES || {}).sort();
      if (values.json) console.log(JSON.stringify({ settings }, null, 2));
      else console.log(`${bold('Available audio settings:')} ${settings.join(', ')}`);
      return 0;
    }
    const planned = audioMod.soundsForSetting(setting);
    if (values.json) {
      console.log(JSON.stringify({ setting, sounds: planned }, null, 2));
    } else {
      console.log(`${bold(`Audio plan for "${setting}"`)} (${planned.length} sources):`);
      for (const item of planned) {
        console.log(`  - ${typeof item === 'string' ? item : JSON.stringify(item)}`);
      }
    }
    return 0;
  }

  console.error(`nengine audio: unknown subcommand "${sub}" (expected catalog, audit, or plan)`);
  return 2;
}

// ── Main Dispatcher ──────────────────────────────────────────────────────────

export async function runCli(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  const rest = argv.slice(1);

  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    console.log(formatHelp());
    return 0;
  }
  if (cmd === 'version' || cmd === '--version' || cmd === '-v') {
    return await cmdVersion(rest);
  }
  if (cmd === 'new') return await cmdNew(rest);
  if (cmd === 'catalog') return await cmdCatalog(rest);
  if (cmd === 'audit') return await cmdAudit(rest);
  if (cmd === 'still') return await cmdStill(rest);
  if (cmd === 'sheet') return await cmdSheet(rest);
  if (cmd === 'render') return await cmdRender(rest);
  if (cmd === 'audio') return await cmdAudio(rest);

  console.error(`nengine: unknown command "${cmd}". Run "nengine --help" for usage.`);
  return 2;
}

// npm links the command from node_modules/.bin on POSIX. Older Node 22
// versions lack import.meta.main, so compare the resolved files there.
const isMain = import.meta.main ?? (process.argv[1] && fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename));
if (isMain) {
  runCli()
    .then((code) => { process.exitCode = code ?? 0; })
    .catch((err) => {
      console.error(`${red('Error:')} ${err?.message || err}`);
      process.exitCode = err instanceof RangeError || err instanceof TypeError ? 2 : 1;
    });
}
