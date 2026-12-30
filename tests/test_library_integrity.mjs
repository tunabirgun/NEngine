#!/usr/bin/env node
/**
 * NEngine Complete Library Integrity & Showcase Verification Suite
 *
 * Verifies all 8 NEngine subsystems (`themes`, `runtime`, `core`, `kinematics`,
 * `characters`, `library`, `validation`, `capture`):
 *   1. Top-level API surface, theme contrast/OKLab/OKLCH, Apple Silicon profiler,
 *      zero-GC scratch pools, GOP shard planner & NENG0001 binary stream codec
 *   2. Standalone catalog sweep: all 6 architectural shells + sculptural tree,
 *      14 furniture pieces, 25 props/instruments (closed manifolds & finite transforms)
 *   3. All 4 figure coat variants, wardrobe swatches, 2-mesh hand presets, idle engine
 *      (7 personalities x 12 presets), and kinematics primitives
 *   4. 13-slot lighting rig, overlay composer, display shoulder, and director choreography
 *   5. Two-world showcase (`showcase/showcase_scene.js`): transforms, manifolds,
 *      multi-angle `auditSceneSpatial` + `auditFrameSpatial`, and resting-prop stability
 *   6. Full-timeline biomechanics & motion physics over all 2,000 frames:
 *      foot slide <= 2 mm, grip slip <= 1.5 mm, arm speed <= 4 deg/f, `no_crab_walk`,
 *      `no_floating_idle_hands`, wrist-locked breathing, and coupled pendulum swing
 *   7. Parallel 3-order Forward / Reverse / LCG-1729 Shuffled 64-bit FNV-1a seek parity
 *      via `auditSeekParityParallel` (`node:worker_threads` + `SharedArrayBuffer`)
 *   8. Static batching (`bakeStaticGroup`) preserving closed manifolds & spatial cleanliness
 *
 * Run: node NEngine/tests/test_library_integrity.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as NEngine from '../src/index.js';
import { createScene, SHOWCASE } from '../showcase/showcase_scene.js';

const {
  themes,
  runtime,
  core,
  kinematics,
  characters,
  library,
  validation,
  capture,
} = NEngine;

const T = core.THREE;
const SHOWCASE_URL = new URL('../showcase/showcase_scene.js', import.meta.url);

let failures = 0;
let checks = 0;

function check(ok, label, detail = '') {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? 'pass' : 'FAIL'}  ${label}${detail ? `  [${detail}]` : ''}`);
  return ok;
}

const section = (title) => console.log(`\n${title}`);
const mm = (v) => `${(v * 1000).toFixed(3)} mm`;

const skipNested = new Set((process.env.NENGINE_SKIP_NESTED || '').split(',').map((s) => s.trim()).filter(Boolean));
const skippedNested = [];
async function runNested(file, exportName) {
  if (skipNested.has('*') || skipNested.has(file)) {
    skippedNested.push(file);
    console.log(`skipped here, runs on its own: ${file}`);
    return;
  }
  const mod = await import(`./${file}`);
  if (exportName) await mod[exportName]();
}

// ── 1. Unified Surface, Themes, Runtime & Capture ────────────────────────────
section('1. Unified surface: themes, runtime, capture & binary stream adapter');
{
  const expectedNamespaces = [
    'themes',
    'runtime',
    'core',
    'kinematics',
    'characters',
    'library',
    'validation',
    'capture',
  ];
  check(
    expectedNamespaces.every((ns) => Boolean(NEngine[ns]) && typeof NEngine[ns] === 'object'),
    'top-level entry exposes all 8 NEngine subsystems',
    expectedNamespaces.join(', '),
  );

  const nsTheme = themes.getTheme('night_study');
  const paperTheme = themes.getTheme('archival_paper');
  const nsContrast = themes.validateThemeContrast(nsTheme);
  const paperContrast = themes.validateThemeContrast(paperTheme);
  const customTheme = themes.createTheme('night_study', { id: 'custom_slate' });
  const blended = themes.blendOklch(nsTheme.palette.ground, nsTheme.palette.accent, 0.5);
  const swatch = themes.resolveSwatch(nsTheme, 'walnut');
  check(
    nsContrast.valid && paperContrast.valid && customTheme.id === 'custom_slate' && /^#[0-9A-F]{6}$/.test(blended) && Boolean(swatch.lit),
    'themes: night_study, archival_paper, custom createTheme, OKLCH blend & WCAG 2.1 contrast',
    `night ink=${nsContrast.ratios.inkOnGround}:1, paper ink=${paperContrast.ratios.inkOnGround}:1`,
  );

  const hw = runtime.probeHardware();
  const sched4k = runtime.recommendSchedule({ width: 3840, height: 2160, totalFrames: 240, samples: 4, profile: hw });
  const pool = runtime.createScratchPool();
  const v = pool.acquireVec3(1, 2, 3);
  const q = pool.acquireQuat(0, 0, 0, 1);
  const m = pool.acquireMat4();
  pool.reset();
  check(
    hw.cpu.highPerfCores >= 1 && sched4k.captureWorkers >= 1 && sched4k.shards.every((s) => s.isGopAligned) && v.x === 1 && q.w === 1 && m.elements[0] === 1,
    'runtime: Apple Silicon / host profiler, GOP schedule & zero-GC scratch pool',
    `${hw.cpu.brand}, 4K workers=${sched4k.captureWorkers}, auditWorkers=${sched4k.cpuAuditWorkers}`,
  );

  const fits = [[3072, 4096], [4096, 3072], [3840, 2160], [2160, 3840], [2160, 2880], [1080, 1920]];
  const tooBig = [[3078, 4104], [3842, 2160], [2160, 3842], [2880, 2880], [1081, 1920], [0, 1080]];
  check(
    fits.every(([w, h]) => capture.isCaptureSize(w, h)) && !tooBig.some(([w, h]) => capture.isCaptureSize(w, h)),
    'capture: frame size limit holds in both orientations',
    `${fits.length} sizes accepted, ${tooBig.length} refused`,
  );

  // A helper that still writes into the temporary folder, as a browser does for a moment after it has ended.
  {
    const { spawn } = await import('node:child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nengine-cleanup-'));
    const writer = spawn(process.execPath, ['-e', `const fs = require('node:fs'); const end = Date.now() + 600; let n = 0; process.stdout.write('go'); while (Date.now() < end) { try { fs.mkdirSync(process.argv[1] + '/a', { recursive: true }); fs.writeFileSync(process.argv[1] + '/a/' + n++, 'x'); } catch {} }`, dir], { stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise((resolve) => writer.stdout.once('data', resolve));
    await new Promise((resolve) => setTimeout(resolve, 100));
    let warned = 0;
    let threw = false;
    let once = true;
    try {
      once = capture.removeWorkDir(dir, { warn: () => { warned++; } }, { retries: 0 });
      capture.removeWorkDir(dir, { warn: () => { warned++; } });
    } catch { threw = true; }
    await new Promise((resolve) => (writer.exitCode === null ? writer.once('exit', resolve) : resolve()));
    const last = capture.removeWorkDir(dir, { warn: () => { warned++; } });
    check(!threw && last && !fs.existsSync(dir), 'capture: a busy temporary folder never costs a finished capture', `first try ${once ? 'removed' : 'left behind'}, ${warned} warning(s), folder gone at the end`);
  }

  const shards = capture.planShards(0, 240, 2, 120);
  const chrome = capture.findChromeExecutable();
  const threeRoot = capture.resolveThreePackageRoot();
  check(
    shards.length === 2 && shards[0].start === 0 && shards[0].end === 120 && shards[1].start === 120 && shards[1].end === 240 && Boolean(threeRoot),
    'capture: GOP shard planner & three.js package discovery',
    `${shards.length} shards (0..120, 120..240), chrome=${chrome ? 'found' : 'absent'}`,
  );

  // ExternalStreamBackend NENG0001 header encode/decode round-trip
  const packets = [];
  const extBackend = new core.ExternalStreamBackend({ sink: (pkt, meta) => packets.push({ pkt, meta }) });
  const hdrBytes = extBackend.encodeHeader({ width: 3840, height: 2160, samples: 4, fps: 60, totalFrames: 240, theme: nsTheme });
  const decoded = core.decodeStreamHeader(hdrBytes);
  check(
    decoded.magic === core.STREAM_MAGIC && decoded.width === 3840 && decoded.height === 2160 && decoded.meta.themeId === 'night_study',
    'core: ExternalStreamBackend NENG0001 binary stream header round-trip',
    `${decoded.magic} v${decoded.version} ${decoded.width}x${decoded.height}`,
  );
  await runNested('test_routing_opt.mjs', 'runRoutingOptTests');
}

// ── 2. Full Procedural Library Catalog Sweep ─────────────────────────────────
section('2. Catalog sweep: all 6 shells, 14 furniture, 25 props & instruments');
await runNested('test_outdoor.mjs', 'runOutdoorTests');
await runNested('test_physical.mjs', 'runPhysicalTests');
await runNested('test_seating.mjs', 'runSeatingTests');
await runNested('test_seat_postures.mjs', 'runSeatPostureTests');
await runNested('test_doors_windows.mjs', 'runDoorWindowTests');
await runNested('test_door_actions.mjs', 'runDoorActionTests');
await runNested('test_arch_kit.mjs', 'runArchKitTests');
await runNested('test_vessels_lights.mjs', 'runVesselsLightsTests');
await runNested('test_connections.mjs', 'runConnectionTests');
await runNested('test_indoor_settings.mjs', 'runIndoorSettingsTests');
await runNested('test_outdoor_settings.mjs', 'runOutdoorSettingsTests');
const theme = themes.nightStudyTheme;
const K = core.createAtelier(theme);
const required = {
  materials: [
    'oak', 'walnut', 'wainscot', 'ashlar', 'brick', 'terrazzo', 'tile',
    'steel', 'stainless', 'chrome', 'bronzeDark', 'brass', 'gold', 'copper',
    'castIron', 'woolTwill', 'linen', 'paper', 'leather', 'ember', 'amber',
    'ironGall', 'nightGlass', 'mirror',
  ],
  builders: [
    'extrudePlan', 'roundedSlab', 'curvedArcSolid', 'curvedPanel', 'turnHollow',
    'pipe', 'lathe', 'box', 'cyl', 'egg', 'ring', 'signedVolume', 'ensureOutward',
    'applyBoxProjectedUVs', 'bakeStaticGroup', 'createBatchedStaticGroup',
  ],
  hands: [
    'relaxed', 'writing_pinch', 'type_hover', 'handle_grip',
    'cup_cradle', 'book_hold', 'open_gesture', 'lever_pull',
  ],
};

check(
  required.materials.every((n) => K.m[n]?.isMeshStandardMaterial),
  `atelier exposes all ${required.materials.length} required PBR materials`,
  `${Object.keys(K.m).length} materials total`,
);
check(
  Object.values(K.tex).every((t) => t.isDataTexture) && Object.keys(K.tex).length >= 14,
  'procedural DataTextures are deterministic DataTexture instances',
  `${Object.keys(K.tex).length} textures`,
);
check(
  required.builders.every((n) => typeof K[n] === 'function'),
  'solid geometry builders, box-UV projector & batchers present',
  `${required.builders.length} builders`,
);
check(
  K.m.nightGlass.roughness === 0.96 && K.m.nightGlass.opacity === 0.045 && K.m.nightGlass.transparent && !K.m.nightGlass.depthWrite,
  'nightGlass is quiet architectural glazing',
  `roughness ${K.m.nightGlass.roughness}, opacity ${K.m.nightGlass.opacity}`,
);

const sweepRoot = new T.Group();
const made = { architecture: 0, furniture: 0, props: 0 };
const sweep = (kind, catalog) => {
  for (const [name, make] of Object.entries(catalog)) {
    const o = make(K, sweepRoot, {});
    made[kind]++;
    for (const fn of Object.values(o.userData.api || {})) {
      if (typeof fn === 'function') fn(0.37, 0.5, 0.2);
    }
    const tag = o.userData.nx || {};
    if (kind === 'props' && !tag.prop) check(false, `${name} carries a prop tag`);
    if (kind === 'furniture' && !tag.furniture) check(false, `${name} carries a furniture tag`);
    if (kind === 'architecture' && !(tag.surfaces || []).some((s) => s.type === 'floor')) {
      check(false, `${name} tags a floor`);
    }
    for (const s of tag.surfaces || []) {
      if (!Number.isFinite(s.topY) || s.classes.length !== s.polygon.length) {
        check(false, `${name} surface ${s.id} is well formed`);
      }
    }
    o.position.x += 100 * (made.architecture + made.furniture + made.props);
  }
};

sweep('architecture', library.ARCHITECTURE_CATALOG);
const soloTree = library.createSculpturalTree(K, sweepRoot, { name: 'SweepTree', x: -100, seed: 7 });
soloTree.userData.api.setWind(2.4, 1.0);
sweep('furniture', library.FURNITURE_CATALOG);
sweep('props', { ...library.PROP_CATALOG, ...library.INSTRUMENT_CATALOG });

check(
  made.architecture === 6 && made.furniture === 14 && made.props === 25,
  'exact catalog counts instantiated',
  `${made.architecture} shells (+ sculptural tree), ${made.furniture} furniture, ${made.props} props/instruments`,
);
const sweepManifold = validation.auditManifolds(sweepRoot);
const sweepTransforms = validation.auditTransforms(sweepRoot);
check(
  sweepManifold.ok,
  'all catalog solids are closed outward two-manifolds',
  `${sweepManifold.checked} solids, ${sweepManifold.open.length} open, ${sweepManifold.inverted.length} inverted`,
);
check(
  sweepTransforms.ok,
  'all catalog transforms and vertices are finite',
  `${sweepTransforms.objects} objects, ${sweepTransforms.vertices} vertices`,
);

// Ergonomic knee clearance & safe placement contracts
{
  const g = new T.Group();
  const F = library.FURNITURE_CATALOG;
  const desk = F.createExecutiveDesk(K, g, {});
  const table = F.createSeminarTable(K, g, {});
  const draft = F.createDraftingBench(K, g, {});
  const bench = F.createWorkbench(K, g, {});
  const seats = [F.createStudyChair(K, g, {}), F.createArmchair(K, g, {}), F.createHoverChair(K, g, {})];
  const stool = F.createLectureStool(K, g, {});
  const gaps = [];
  for (const seat of seats) for (const top of [desk, table]) gaps.push(library.pairChairToDesk(seat, top));
  for (const top of [draft, bench]) gaps.push(library.pairChairToDesk(stool, top));
  check(
    Math.min(...gaps) >= library.KNEE_CLEARANCE_MIN - 1e-9,
    'underApronY - seatY >= 0.22 m for every chair/surface pairing',
    `min ${Math.min(...gaps).toFixed(3)} m across ${gaps.length} pairs`,
  );
  let threw = false;
  try {
    library.pairChairToDesk(stool, desk);
  } catch {
    threw = true;
  }
  check(threw, 'pairChairToDesk rejects a lecture stool under a seated desk');
  const lamp = library.PROP_CATALOG.createBankerLamp(K, null, {});
  let strict = false;
  try {
    library.placePropSafely(lamp, desk, { u: 0.01, v: 0.01, strict: true });
  } catch {
    strict = true;
  }
  check(
    strict && library.placePropSafely(lamp, desk, { u: 0.01, v: 0.01 }).userData.placement.clamped,
    'placePropSafely throws in strict mode and clamps safely otherwise',
  );
}

// ── 3. Figures, Wardrobe Swatches, Hands, Idle & Kinematics ──────────────────
section('3. Figures (all 4 coat variants), hands, idle engine & kinematics primitives');
await runNested('test_upper_body.mjs');
{
  const stage = new T.Group();
  const looks = [
    { coat: 'overcoat', wardrobe: 'charcoal', glasses: true, hair: 'swept', collar: 'turtleneck', footwear: 'formal' },
    { coat: 'jacket', wardrobe: 'slate', collar: 'ironGall', footwear: 'formal' },
    { coat: 'waistcoat', wardrobe: 'walnut', apron: true, garments: 'panels', hair: 'bun', height: 1.64, footwear: 'casual' },
    { coat: 'shirt', wardrobe: 'umber', hat: 'fedora', hair: 'cropped', height: 1.8, build: 1.06, footwear: 'boot' },
  ];
  const figs = looks.map((look, i) => characters.createFigure(K, stage, { name: `Variant${i}`, x: i * 2, ...look }));
  check(
    figs.length === 4 &&
      Math.abs(figs[1].dims.height - 1.72) < 1e-9 &&
      Math.abs(figs[1].dims.scale * characters.RIG.height - 1.72) < 1e-9,
    'all 4 figure coat variants instantiated with exact 1.72 m default crown height',
    `coats: ${looks.map((l) => l.coat).join(', ')}`,
  );

  // Confirm no garment swatch is overly bright flat white (every swatch luminance < 0.45 linear)
  const maxSwatchLum = Math.max(
    ...Object.values(characters.GARMENT_SWATCHES).map((sw) => themes.relativeLuminance(sw.color)),
  );
  check(
    maxSwatchLum < 0.45 && Object.values(characters.GARMENT_SWATCHES).every((sw) => Boolean(sw.tex)),
    'all garment swatches use woven wool/linen textures with controlled non-glaring luminance',
    `max relative luminance ${maxSwatchLum.toFixed(3)}`,
  );

  check(
    required.hands.every((n) => characters.HAND_PRESETS[n]),
    'HAND_PRESETS provides all 8 required sculptural hand shapes',
    `${Object.keys(characters.HAND_PRESETS).length} shapes total`,
  );
  let handsOk = true;
  for (const name of Object.keys(characters.HAND_PRESETS)) {
    figs[0].hands[0].setShape(name);
    const geo = figs[0].hands[0].mitt.geometry;
    if (
      !validation.auditManifolds(figs[0].hands[0].root).ok ||
      !Number.isFinite(geo.attributes.position.array.reduce((a, b) => a + b, 0))
    ) {
      handsOk = false;
    }
  }
  check(handsOk, 'two-mesh sculptural hand remains a closed outward manifold in every shape');

  // Articulated 3-panel apron follows leading thigh
  const keeper = figs[2];
  const rest = keeper.restPose({ x: 4, z: 0, yaw: 0 });
  const stride = characters.planWalk(keeper, { waypoints: [[4, 0], [4, 2]], startFrame: 0, endFrame: 200 });
  keeper.applyPose(rest);
  const hang = keeper.panels.apronFront.rotation.x;
  let swing = hang;
  for (let f = 40; f <= 160; f += 4) {
    keeper.applyPose(stride.pose(f));
    swing = Math.min(swing, keeper.panels.apronFront.rotation.x);
  }
  check(
    swing < hang - 0.01,
    '3-panel apron front hinges cleanly with leading thigh',
    `hang ${hang.toFixed(3)} rad -> stride ${swing.toFixed(3)} rad`,
  );

  const figManifold = validation.auditManifolds(stage);
  const figTransforms = validation.auditTransforms(stage);
  check(
    figManifold.ok && figTransforms.ok,
    'all 4 figure variants are closed outward manifolds with finite transforms',
    `${figManifold.checked} solids across ${figs.length} figures`,
  );

  await runNested('test_seated_idle.mjs');
  // Idle engine sweep
  check(
    Object.keys(characters.IDLE_PERSONALITIES).length === 7 && Object.keys(characters.IDLE_PRESETS).length === 12,
    'idle engine provides 7 personalities and 12 posture presets',
  );
  let idleFinite = true;
  for (const preset of Object.keys(characters.IDLE_PRESETS)) {
    for (const pers of Object.keys(characters.IDLE_PERSONALITIES)) {
      for (const t of [0, 3.7, 61.2, 1800.5]) {
        const p = characters.evalIdleProfile(preset, t, { seed: preset + pers, personality: pers });
        for (const v of [
          p.torso.pitch, p.torso.yaw, p.torso.roll,
          p.head.pitch, p.head.yaw, p.head.roll,
          p.breath, p.weightShift,
        ]) {
          if (!Number.isFinite(v) || Math.abs(v) > 1.2) idleFinite = false;
        }
      }
    }
  }
  const loopA = characters.evalIdleProfile('seated_solitude', 0, { seed: 5, loopPeriod: 40 });
  const loopB = characters.evalIdleProfile('seated_solitude', 40, { seed: 5, loopPeriod: 40 });
  const aperiodicA = characters.evalIdleProfile('seated_solitude', 10, { seed: 5 });
  const aperiodicB = characters.evalIdleProfile('seated_solitude', 1810, { seed: 5 });
  check(
    idleFinite && loopA.head.yaw === loopB.head.yaw && aperiodicA.head.yaw !== aperiodicB.head.yaw,
    'idle engine stays finite, closes periodic loops, and stays aperiodic otherwise',
  );

  await runNested('test_standing_idle.mjs');

  // Kinematics subsystem integration smoke check across all 5 modules
  const sp = kinematics.evalExactSpring(1, 0, 0, 0, 64, 16, 0.25);
  const qInert = kinematics.evalQuinticInertialize(1.2, -12, 0.4, 0.15);
  const pend = kinematics.evalCoupledPendulum((t) => [Math.sin(2 * t), 1, 0], 0.8, { length: 0.28, damping: 0.25 });
  const breath = kinematics.evalBreathCycle(2.2, { wristLock: true, scale: 1 });
  const spineDist = kinematics.distributeSpine(0.3, 1.4, 0.1);
  const rf = kinematics.evalReverseFoot(0.3, 1.36, 0.03);
  const gait = kinematics.evalGaitPose(0.25, 1.25, 1);
  const sts = kinematics.evalSitToStand(0.34, 1);
  const sis = kinematics.evalStandToSit(0.73, 1);
  const twt = kinematics.evalTurnWalkTurn(0.5, { startYaw: 0, walkYaw: Math.PI / 2, walkDist: 1.5 });
  const reach = kinematics.evalCurvedReach([0, 0.8, 0], [0.2, 1.0, 0.4], 0.5);
  const settle = kinematics.evalSettleMotion(0.85, { preset: 'lantern', startPos: [0, 1.1, 0], landPos: [0, 0.76, 0], tLand: 0.8 });
  const doorKin = kinematics.evalDoorSwing(0.5, { mode: 'open' });
  const leverKin = kinematics.evalLeverPull(0.5);
  const pagePt = kinematics.evalConicalPagePoint(0.5, 0.5, 0.9, 1.2, -0.3, { width: 0.21, height: 0.29 });
  const steam = kinematics.evalCurlSteam([0.1, 0.15, 0.02], 1.2);
  const wind = kinematics.evalWindGust([0, 0, 0], 1.5, { localPos: [0.3, 2.2, 0.1], maxHeight: 3.0 });
  const kinOk =
    Number.isFinite(sp.x) &&
    Number.isFinite(qInert) &&
    Number.isFinite(pend.thetaZ) &&
    breath.wristOffsetY === 0 &&
    Math.abs(spineDist.lumbar.yaw) <= (8 * Math.PI) / 180 + 1e-9 &&
    rf.isStance &&
    Number.isFinite(gait.comVaultY) &&
    sts.seatContact === true &&
    sis.seatContact === true &&
    Number.isFinite(twt.pelvisYaw) &&
    reach.position.length === 3 &&
    Number.isFinite(settle.rockAngle) &&
    Number.isFinite(doorKin.doorAngle) &&
    Number.isFinite(leverKin.angle) &&
    pagePt.length === 3 &&
    steam.velocity.length === 3 &&
    Number.isFinite(steam.velocity[0]) &&
    Math.abs(wind.preservedLength - Math.hypot(0.3, 2.2, 0.1)) < 1e-9;
  check(kinOk, 'all kinematics primitives (springs, pendulum, breath, IK/spine/foot, locomotion, tactile) verified');
  await runNested('test_pets.mjs', 'runPetTests');
}

// ── 4. Lighting Rig, Overlay Composer, Display Maths & Director ──────────────
section('4. Lighting rig, overlay composer, render maths & director choreography');
await runNested('test_botanical_lighting.mjs', 'runBotanicalLightingTests');
await runNested('test_lighting.mjs', 'runLightingTests');
await runNested('test_elements.mjs', 'runElementTests');
{
  const moodNames = Object.keys(core.MOODS);
  const rig = core.createLightingRig();
  const counts = rig.counts();
  check(
    moodNames.length >= 6 &&
      counts.hemi === core.LIGHT_SLOTS.hemi &&
      counts.dir === core.LIGHT_SLOTS.dir &&
      counts.point === core.LIGHT_SLOTS.point &&
      counts.spot === core.LIGHT_SLOTS.spot,
    'fixed 13-slot lighting pool & mood presets',
    `${moodNames.length} mood entries, pool=${JSON.stringify(counts)}`,
  );

  let ok = true;
  const lightCount = () => {
    let n = 0;
    rig.group.traverse((o) => {
      if (o.isLight) n++;
    });
    return n;
  };
  const before = lightCount();
  for (let i = 0; i < moodNames.length; i++) {
    const A = core.composeLighting(moodNames[i], {
      points: [{ pos: [0, 1, 0] }],
      spots: [{ pos: [0, 3, 0], target: [0, 0, 0] }],
      beams: [{ from: [0, 3, 0], to: [0, 0, 0] }],
      ribbons: [{ origin: [0, 1, 0] }],
    });
    const B = core.composeLighting(moodNames[(i + 1) % moodNames.length], {
      points: [{ pos: [1, 1, 0] }, { pos: [2, 1, 0] }],
    });
    for (const u of [0, 0.25, 0.5, 1]) {
      const st = rig.glide(A, B, u);
      rig.apply(st, { focus: [0.3, 1, 0.2], tLocal: 12.5 });
      for (const l of [...rig.points, ...rig.spots, ...rig.dirs]) {
        if (!Number.isFinite(l.intensity + l.color.r + l.position.x)) ok = false;
      }
    }
  }
  let overflow = false;
  try {
    core.composeLighting('twilightGrove', { points: Array.from({ length: 9 }, () => ({ pos: [0, 0, 0] })) });
  } catch {
    overflow = true;
  }
  check(ok && lightCount() === before && overflow, 'mood glides keep fixed 13-light pool & reject overflow');

  // Chiaroscuro mood contrast, dual shadow spots, 6 beam slots, uTopRatio & createMotivatedLight
  const darkMoodKeys = ['nightStudyWarmHearth', 'lectureHall', 'clinicalGlass', 'gaslitArchive', 'sandstoneDais', 'twilightGrove'];
  const darkHemiOk = darkMoodKeys.every((k) => core.MOODS[k].hemi.intensity >= 0.36 && core.MOODS[k].hemi.intensity <= 0.56);
  const daylightHemiOk = Math.abs(core.MOODS.archivalDaylight.hemi.intensity - 0.95) < 1e-9;
  const decayOk = Object.values(core.MOODS).every((m) => m.practical.decay === 2.0);
  const shadowSpotsOk =
    rig.key.castShadow &&
    Math.abs(rig.key.shadow.intensity - 0.82) < 1e-9 &&
    rig.spots.length === 2 &&
    rig.spots.every((sp) => sp.castShadow && sp.shadow.mapSize.x === 2048 && Math.abs(sp.shadow.intensity - 0.85) < 1e-9);
  const motWindow = NEngine.createMotivatedLight({
    from: [-2.6, 2.3, 0.2],
    to: [-0.6, 0.76, -0.45],
    color: '#CBD8E4',
    intensity: 14,
    beamRadius: 0.64,
    beamTopRadius: 0.4,
    beamAlpha: 0.9,
  });
  const motLamp = core.createMotivatedLight({
    from: [-0.9, 1.05, -0.35],
    to: [-0.6, 0.76, -0.45],
    color: '#E6BE84',
    intensity: 10,
    beamRadius: 0.36,
    beamTopRadius: 0.08,
  });
  const motState = core.composeLighting('nightStudyWarmHearth', {
    motivated: [motWindow, motLamp],
    beams: [
      { from: [0, 3, 0], to: [0, 0, 0], radius: 0.8 },
      { from: [1, 3, 0], to: [1, 0, 0], radius: 0.6, topRadius: 0.3 },
      { from: [2, 3, 0], to: [2, 0, 0], radius: 0.5 },
      { from: [3, 3, 0], to: [3, 0, 0], radius: 0.5 },
    ],
  });
  rig.apply(motState, { focus: [0, 1, 0], tLocal: 4.0 });
  const shDigestA = core.createDigest();
  rig.mixShadowInto(shDigestA);
  const hashSpot1A = shDigestA.hex();
  // Move spots[1] -> mixShadowInto MUST change!
  const movedSpot1 = core.composeLighting('nightStudyWarmHearth', {
    motivated: [motWindow, core.createMotivatedLight({ from: [-0.7, 1.15, -0.25], to: [-0.6, 0.76, -0.45], intensity: 10 })],
  });
  rig.apply(movedSpot1, { focus: [0, 1, 0], tLocal: 4.0 });
  const shDigestB = core.createDigest();
  rig.mixShadowInto(shDigestB);
  const hashSpot1B = shDigestB.hex();
  rig.apply(motState, { focus: [0, 1, 0], tLocal: 4.0 });
  check(
    darkHemiOk &&
      daylightHemiOk &&
      decayOk &&
      shadowSpotsOk &&
      core.FX_SLOTS.beams === 6 &&
      rig.fx.beams.length === 6 &&
      motState.beams.length === 6 &&
      Math.abs(rig.fx.beams[0].material.uniforms.uTopRatio.value - 0.18) < 1e-6 &&
      Math.abs(rig.fx.beams[1].material.uniforms.uTopRatio.value - 0.5) < 1e-6 &&
      Math.abs(rig.fx.beams[4].material.uniforms.uTopRatio.value - 0.4 / 0.64) < 1e-6 &&
      Math.abs(rig.fx.beams[5].material.uniforms.uTopRatio.value - 0.08 / 0.36) < 1e-6 &&
      hashSpot1A !== hashSpot1B,
    'chiaroscuro moods, dual shadow spots (2048^2 + hash), 6 volumetric beam slots, uTopRatio & createMotivatedLight',
    `beams=${rig.fx.beams.length}, spotShadows=${rig.spots.filter((s) => s.castShadow).length}, spot1HashChanged=${hashSpot1A !== hashSpot1B}`,
  );

  let tooMany = false;
  try {
    core.validateCards(Array.from({ length: 7 }, (_, i) => ({ type: 'dateline', startFrame: i * 100, endFrame: i * 100 + 50 })));
  } catch {
    tooMany = true;
  }
  const board = core.createOverlayComposer({
    width: 1920,
    height: 1080,
    theme,
    cards: [
      { type: 'quote', startFrame: 100, endFrame: 300, side: 'right', text: 'x' },
      { type: 'dateline', startFrame: 400, endFrame: 600, place: 'p' },
      { type: 'part_card', startFrame: 700, endFrame: 920, title: 't' },
    ],
  });
  const quote = board.update(200);
  const dateline = board.update(500);
  const card = board.update(810);
  const held = board.update(810);
  check(
    tooMany &&
      quote.stageShiftPx <= -360 &&
      quote.stageShiftPx >= -560 &&
      dateline.stageShiftPx === 0 &&
      card.pureCard &&
      card.stageVisibility === 0 &&
      !held.dirty,
    'overlay composer enforces dateline cap, quote stage slide, pure-card fast path & dirty cache',
    `quote=${quote.stageShiftPx} px, dateline=${dateline.stageShiftPx} px`,
  );

  let peak = 0;
  for (const m of [0.1, 0.62, 0.9, 2, 20, 1e4]) peak = Math.max(peak, m * core.highlightShoulder(m));
  check(
    core.maxDisplaySrgb8() === 243 &&
      peak <= core.SHOULDER_ASYMPTOTE &&
      core.highlightShoulder(0.5) === 1 &&
      core.jitterLattice(4).length === 4 &&
      /scale \* 1\.12/.test(core.FINISH_FRAGMENT) &&
      /uDepthSpan/.test(core.FINISH_FRAGMENT) &&
      /uOverlayTex/.test(core.DISPLAY_FRAGMENT),
    'display shoulder caps radiance <= 243 sRGB; finish & display shaders validated',
    `maxSRGB=${core.maxDisplaySrgb8()}, peakLin=${peak.toFixed(4)}`,
  );
}

const showcase = createScene({ theme, bake: false });
const { director, study, grove } = showcase;
{
  const used = new Set(director.timeline.flatMap((seg) => seg.shots.map((s) => s.type)));
  check(core.SHOT_TYPES.every((t) => used.has(t)), 'showcase exercises every ROOM_CAM shot type', [...used].join(', '));
  check(director.choreography.ok, 'showcase choreography contract holds', director.choreography.issues.join('; ') || 'clean');
  const a = core.ROOM_CAM.hold({ target: [0, 0, 0], azimuth: 45, elevation: 21, halfHeight: 3, distance: 24 }).from;
  const pingPong = core.validateChoreography([
    {
      world: 'x',
      shots: [
        { type: 'macro_push', start: 0, end: 100, from: a, to: { ...a, halfHeight: 1 } },
        { type: 'macro_push', start: 100, end: 200, from: { ...a, halfHeight: 1 }, to: a },
      ],
    },
  ]);
  const frozen = core.validateChoreography([{ world: 'x', shots: [{ type: 'hold', start: 0, end: 1000, from: a, to: a }] }]);
  check(!pingPong.ok && !frozen.ok, 'choreography validator rejects ping-pong zoom and static holds > 15 s');

  for (const fps of [24, 30, 60]) {
    const root = new T.Group();
    const subject = new T.Group();
    subject.name = 'subject';
    root.add(subject);
    const camera = new T.OrthographicCamera(-1, 1, 1, -1, .1, 10);
    camera.position.z = 2;
    camera.updateMatrixWorld();
    const shot = { type: 'hold', start: 0, end: 30 * fps, from: a, to: a, motionSubjects: ['subject'] };
    const timeline = [{ world: 'x', shots: [shot] }];
    const verify = (until, x) => core.validateChoreography(timeline, { fps, playback: {
      root, camera, evaluate(frame) {
        subject.position.x = x + .12 * Math.sin(Math.min(until, frame / fps));
        root.updateMatrixWorld(true);
        return { pureCard: false };
      },
    } }).ok;
    check(verify(30, 0) && !verify(0, 0) && !verify(12, 0) && !verify(30, 3),
      'long locked shots require sustained on-screen subject movement at ' + fps + ' fps');
  }

  const lights = new Set();
  for (const f of [0, 450, 899, 900, 1500, 1999]) {
    director.evaluate(f);
    let n = 0;
    director.scene.traverse((o) => {
      if (o.isLight) n++;
    });
    lights.add(n);
  }
  const sA = director.evaluate(240);
  const visA = [study.root.visible, grove.root.visible];
  const sB = director.evaluate(1500);
  const visB = [study.root.visible, grove.root.visible];
  check(
    lights.size === 1 &&
      [...lights][0] === 13 &&
      visA.join() === 'true,false' &&
      visB.join() === 'false,true' &&
      Math.abs(sB.ctx.tLocal - 10) < 1e-9 &&
      sA.overlay.active &&
      director.evaluate(1000).pureCard &&
      director.evaluate(560).ccMatte === 1,
    'director maintains constant 13 lights, world-local time, pure-card bypass & CC matte',
  );
}

// ── 5. Showcase Worlds: Transforms, Manifolds & Multi-Angle Spatial Audit ───
section('5. Showcase worlds: transforms, manifolds & spatial audit');
await runNested('test_fluid_drinking.mjs', 'runFluidDrinkingTests');
await runNested('test_media.mjs', 'runMediaTests');
await runNested('test_smoking_sticks.mjs', 'runSmokingSticksTests');
await runNested('test_tea.mjs', 'runTeaTests');
await runNested('test_terrain_walk.mjs', 'runTerrainWalkTests');
const catalogIds = (world) => {
  const ids = new Set();
  world.root.traverse((o) => {
    if (o.userData.nx?.prop) ids.add(o.userData.nx.prop.id);
    if (o.userData.nx?.furniture) ids.add(o.userData.nx.furniture.id);
  });
  return ids;
};
{
  const ids = new Set([...catalogIds(study), ...catalogIds(grove)]);
  const furnitureKinds = [
    'Desk', 'SeminarTable', 'DraftingBench', 'Workbench', 'DeskChair', 'Armchair',
    'Stool', 'HoverChair', 'Bookcase', 'Vitrine', 'Cabinet', 'Lectern', 'Pedestal', 'Door',
  ];
  const propKinds = [
    'BankerLamp', 'NicheCandle', 'GasLamp', 'Lantern', 'Folio', 'Pen', 'Typewriter',
    'Saucer', 'Saucer.cup', 'DeskBooks', 'ShelfRow.1', 'Tablet', 'Watch', 'Scales',
    'FunnelCounter', 'RelayBoard', 'TuningFork', 'Geneva', 'Polygraph', 'BinHopper',
    'ChevalMirror', 'ChessTable', 'Gimbal', 'PianoFacade', 'Automaton',
  ];
  const missing = [...furnitureKinds, ...propKinds].filter((id) => !ids.has(id));
  const hasOculusInStudy = Boolean(study.root.getObjectByName('Oculus'));
  const groveTrees = grove.shell.userData.anchors.trees || [];
  check(
    missing.length === 0 && !hasOculusInStudy && groveTrees.length === 3,
    'both worlds place all 14 furniture & 24 grounded showcase props (zero hovering oculus, 3 branching trees)',
    missing.length ? `missing ${missing.join(' ')}` : `${ids.size} tagged objects, ${groveTrees.length} sculptural trees`,
  );
  check(
    study.figures.length + grove.figures.length === 7 && grove.mirrors.length === 1,
    '7 living figures and 1 live RTT planar optical mirror',
  );
}

let worstAudit = 0;
let spatialTotal = 0;
let audited = 0;
const spatialSeen = new Map();
const angles = new Set();
for (let f = 0; f < SHOWCASE.totalFrames; f += 10) {
  const st = director.evaluate(f);
  const world = st.world;
  const sceneAudit = validation.auditSceneSpatial(world.root);
  const frameAudit = validation.auditFrameSpatial(world.root, director.camera, {
    width: 1920,
    height: 1080,
    ccMatte: st.ccMatte >= 1,
    interactions: world.interactions,
    subjects: st.subjects,
  });
  worstAudit = Math.max(worstAudit, sceneAudit.stats.ms + frameAudit.stats.ms);
  audited++;
  angles.add(`${world.name}|${st.camSpec.azimuth.toFixed(0)}|${st.camSpec.elevation.toFixed(0)}|${st.camSpec.halfHeight.toFixed(1)}`);
  for (const v of [...sceneAudit.violations, ...frameAudit.violations]) {
    spatialTotal++;
    const key = `${v.code} :: ${v.message}`;
    spatialSeen.set(key, (spatialSeen.get(key) || []).concat(f));
  }
}
check(
  spatialTotal === 0,
  `0 hard spatial violations across ${audited} audited frames of both worlds`,
  `${angles.size} distinct camera framings, ${validation.VIOLATION_CODES.length} gates`,
);
for (const [key, frames] of [...spatialSeen].slice(0, 12)) {
  console.log(`        ${key} @ ${frames.slice(0, 6).join(',')}`);
}
check(worstAudit < 1500, 'slowest full spatial audit under 1.5 s', `${worstAudit.toFixed(1)} ms`);

for (const [frame, world] of [
  [SHOWCASE.stills.study, study],
  [SHOWCASE.stills.grove, grove],
]) {
  director.evaluate(frame);
  const tr = validation.auditTransforms(world.root);
  const man = validation.auditManifolds(world.root);
  check(tr.ok, `${world.name}: 0 invalid transforms, 0 NaNs`, `${tr.objects} objects, ${tr.vertices} vertices`);
  check(man.ok, `${world.name}: 0 open/inverted manifolds`, `${man.checked} solids, ${man.triangles} triangles`);
}
{
  director.evaluate(100);
  const before = validation.snapshotResting(study.root);
  director.evaluate(400);
  const skate = validation.auditSceneSpatial(study.root, { previous: before });
  check(!skate.counts.RESTING_SKATE, 'resting props hold still across 300 frames', `${skate.stats.props} props compared`);
}

// ── 6. Full-Timeline Biomechanics & Motion Physics (All 2,000 Frames) ───────
section('6. Biomechanics & motion physics across all 2,000 showcase frames');
await runNested('test_transitions.mjs', 'runTransitionTests');
{
  const probeA = validation.createMotionProbe(study.figures);
  const probeB = validation.createMotionProbe(grove.figures);
  const bioProbeA = validation.createBiomechanicalProbe();
  const bioProbeB = validation.createBiomechanicalProbe();
  const h = study.handles;
  const g = grove.handles;

  const writerHandL = [];
  const writerHandR = [];
  const crankerHandL = [];
  const crankerHandR = [];
  const folioPageTopWorld = h.deskTop + h.folio.userData.info.pageTop;

  let penSlip = 0;
  let crankSlip = 0;
  let doorSlip = 0;
  let cupSlip = 0;
  let giveErr = 0;
  let takeErr = 0;
  let shared = 0;
  let maxLanternSwing = 0;
  let wristLockAllOk = true;
  let typing = Infinity;

  const t0 = performance.now();
  for (let f = 0; f < SHOWCASE.totalFrames; f++) {
    director.evaluate(f);
    if (f < SHOWCASE.split) {
      probeA.sample(f);
      bioProbeA.sample(study.root, f, 0);

      penSlip = Math.max(penSlip, validation.measureGripSlip(h.writer, 0, h.pen.userData.anchors.grip));
      if (f >= 230 && f <= 410) {
        doorSlip = Math.max(doorSlip, validation.measureGripSlip(h.visitor, 1, h.door.userData.anchors.handleFront));
      }
      if (f >= 462 && f <= 624) {
        cupSlip = Math.max(cupSlip, validation.measureGripSlip(h.writer, 1, h.cup.userData.anchors.grip));
      }
      if (!h.lastWriterPose?.wristLocked) wristLockAllOk = false;

      // Seated writer hand grounding samples (`no_floating_idle_hands`)
      const wrR = h.writer.state.hands[0].grasp;
      const wrL = h.writer.state.hands[1].grasp;
      const wrS = h.writer.dims.scale;
      const sippingOrTurning = (f >= 400 && f <= 680) || (f >= 690 && f < SHOWCASE.split);
      writerHandR.push({
        frame: f,
        px: wrR.x,
        py: wrR.y,
        pz: wrR.z,
        s: wrS,
        handGap: Math.max(0, wrR.y - folioPageTopWorld),
        grounded: true, // Actively holding fountain pen on folio
      });
      writerHandL.push({
        frame: f,
        px: wrL.x,
        py: wrL.y,
        pz: wrL.z,
        s: wrS,
        handGap: Math.max(0, wrL.y - folioPageTopWorld),
        grounded: sippingOrTurning ? true : Math.abs(wrL.y - folioPageTopWorld) <= 0.003 * wrS,
      });
    } else {
      probeB.sample(f);
      bioProbeB.sample(grove.root, f, 1);

      crankSlip = Math.max(crankSlip, validation.measureGripSlip(g.cranker, 0, g.automaton.userData.anchors.grip));
      const ho = g.lastHandoff;
      giveErr = Math.max(giveErr, ho.giverError);
      takeErr = Math.max(takeErr, ho.receiverError);
      if (ho.phase === 'shared') shared++;
      if (ho.swing) {
        maxLanternSwing = Math.max(maxLanternSwing, Math.hypot(ho.swing.thetaX, ho.swing.thetaZ));
      }
      typing = Math.min(typing, g.keeper.state.hands[0].grasp.y, g.keeper.state.hands[1].grasp.y);

      // Seated cranker hand grounding samples (`no_floating_idle_hands`)
      const crR = g.cranker.state.hands[0].grasp;
      const crL = g.cranker.state.hands[1].grasp;
      const crS = g.cranker.dims.scale;
      crankerHandR.push({
        frame: f,
        px: crR.x,
        py: crR.y,
        pz: crR.z,
        s: crS,
        handGap: 0,
        grounded: true, // Actively gripping automaton hand crank
      });
      crankerHandL.push({
        frame: f,
        px: crL.x,
        py: crL.y,
        pz: crL.z,
        s: crS,
        handGap: Math.max(0, crL.y - g.tableTop),
        grounded: Math.abs(crL.y - g.tableTop) <= 0.003 * crS,
      });
    }
  }

  const ra = probeA.report();
  const rb = probeB.report();
  const bioA = bioProbeA.report({ fps: SHOWCASE.fps });
  const bioB = bioProbeB.report({ fps: SHOWCASE.fps });
  const floatViolations = [
    ...validation.auditNoFloatingIdleHands(writerHandR, { figure: 'Writer', hand: 'right', fps: SHOWCASE.fps }).violations,
    ...validation.auditNoFloatingIdleHands(writerHandL, { figure: 'Writer', hand: 'left', fps: SHOWCASE.fps }).violations,
    ...validation.auditNoFloatingIdleHands(crankerHandR, { figure: 'Cranker', hand: 'right', fps: SHOWCASE.fps }).violations,
    ...validation.auditNoFloatingIdleHands(crankerHandL, { figure: 'Cranker', hand: 'left', fps: SHOWCASE.fps }).violations,
  ];
  const crabViolations = [...bioA.violations, ...bioB.violations].filter((v) => v.code === 'no_crab_walk');

  const seconds = (performance.now() - t0) / 1000;
  const skate = Math.max(ra.footSkate, rb.footSkate);
  const arm = Math.max(ra.armDegPerFrame, rb.armDegPerFrame);
  const dip = Math.max(ra.elbowDip, rb.elbowDip);
  const res = Math.max(ra.residual, rb.residual);
  console.log(`        ${SHOWCASE.totalFrames} consecutive frames, 7 figures, ${seconds.toFixed(1)} s`);

  check(skate <= validation.PHYSICS_LIMITS.footSkate, 'planted-foot slide <= 2 mm (walk, turn, stairs, sit-to-stand)', mm(skate));
  check(
    arm <= validation.PHYSICS_LIMITS.armDegPerFrame,
    'arm angular speed <= 4 deg/frame',
    `${arm.toFixed(2)} deg/f${[...ra.rows, ...rb.rows]
      .filter((r) => r.armDeg > validation.PHYSICS_LIMITS.armDegPerFrame)
      .map((r) => ` ${r.figure}@${r.at.armDeg}`)
      .join('')}`,
  );
  check(dip <= validation.PHYSICS_LIMITS.elbowFloorSlack, 'elbows stay above desk/tabletop floor', mm(Math.max(0, dip)));
  check(res <= validation.PHYSICS_LIMITS.reachResidual, 'every hand and foot target stays within IK reach', mm(res));
  check(
    Math.max(penSlip, crankSlip, doorSlip, cupSlip) <= validation.PHYSICS_LIMITS.gripSlip,
    'grip slip <= 1.5 mm (pen, crank, door handle, cup)',
    `pen ${mm(penSlip)}, crank ${mm(crankSlip)}, door ${mm(doorSlip)}, cup ${mm(cupSlip)}`,
  );
  check(
    shared >= 4 && Math.max(giveErr, takeErr) <= validation.PHYSICS_LIMITS.handoffError && maxLanternSwing > 0.01,
    'ember lantern handoff: >= 4 shared frames, <= 15 mm error, live Duhamel pendulum swing',
    `${shared} shared, giver ${mm(giveErr)}, receiver ${mm(takeErr)}, maxSwing ${(maxLanternSwing * 180 / Math.PI).toFixed(2)} deg`,
  );
  check(wristLockAllOk, 'writer maintains wrist-locked breathing across all Study frames');
  check(
    crabViolations.length === 0,
    'no_crab_walk gate: 0 heading-misaligned locomotion violations across both worlds',
    crabViolations.length ? JSON.stringify(crabViolations[0]) : '7 figures verified',
  );
  check(
    floatViolations.length === 0,
    'no_floating_idle_hands gate: 0 seated hovering hand violations',
    floatViolations.length ? JSON.stringify(floatViolations[0]) : 'Writer & Cranker verified',
  );
  check(typing > g.workbench.userData.info.topY, 'typing hands stay clear above workbench top', `${(typing - g.workbench.userData.info.topY).toFixed(3)} m`);
}

// Isolated motion controller chain checks (sit-to-stand -> walk -> stairs, stand-to-sit, carry, place)
{
  const stage = new T.Group();
  const fig = characters.createFigure(K, stage, { name: 'Solo' });
  const probe = validation.createMotionProbe([fig]);
  const seat = { x: 0, y: 0.45, z: 0, yaw: 0.4, floorY: 0 };
  const standing = characters.poseSitStand(fig, { seat, u: 1 });
  const mid = [
    (standing.feet[0].pos[0] + standing.feet[1].pos[0]) / 2,
    (standing.feet[0].pos[2] + standing.feet[1].pos[2]) / 2,
  ];
  const walk = characters.planWalk(fig, {
    waypoints: [mid, [1.2, 2.0], [1.6, 3.2]],
    startFrame: 160,
    endFrame: 520,
    startYaw: 0.4,
    endYaw: 0,
  });
  const climb = characters.planStairClimb(fig, {
    base: [1.6, 0, 3.2 + 0.42 * 0.29],
    yaw: 0,
    rise: 0.17,
    run: 0.29,
    steps: 5,
    startFrame: 520,
    endFrame: 880,
  });
  const chain = characters.chainMotionPhases([
    { start: 0, end: 160, pose: (f) => characters.poseSitStand(fig, { seat, u: Math.min(1, f / 130) }) },
    { start: 160, end: 520, pose: (f) => walk.pose(f) },
    { start: 520, end: 880, pose: (f) => climb.pose(f) },
  ]);
  let step = 0;
  let prev = null;
  for (let f = 0; f <= 880; f++) {
    fig.applyPose(chain(f));
    probe.sample(f);
    const hip = fig.hips.getWorldPosition(new T.Vector3());
    if (prev) step = Math.max(step, hip.distanceTo(prev));
    prev = hip;
  }
  const r = probe.report();
  check(
    r.footSkate <= validation.PHYSICS_LIMITS.footSkate && r.residual <= validation.PHYSICS_LIMITS.reachResidual && step < 0.03,
    'sit -> walk -> stairs chain: zero-pop quintic inertialization, pinned feet & finite reach',
    `slide ${mm(r.footSkate)}, residual ${mm(r.residual)}, maxHipStep ${mm(step)}`,
  );

  const sisPose = characters.poseStandToSit(fig, { seat, u: 0.73 });
  const base = fig.restPose({ x: 0, z: 0, yaw: 0 });
  const target = [0.22, 1.05, 0.42];
  fig.applyPose(characters.poseReachAndGrasp(fig, base, { hand: 1, target, u: 1 }));
  const lanternSolo = library.PROP_CATALOG.createEmberLantern(K, stage, { name: 'SoloLantern', held: true });
  const carried = characters.poseCarry(fig, base, {
    hand: 0,
    prop: lanternSolo,
    grip: lanternSolo.userData.anchors.grip,
    posFn: (t) => [0.25 + 0.4 * Math.sin(2 * t), 0.9, 0.2],
    t: 0.5,
  });
  const placed = characters.posePlaceProp(fig, base, {
    hand: 0,
    prop: lanternSolo,
    grip: lanternSolo.userData.anchors.grip,
    startPos: [0.25, 1.0, 0.2],
    landPos: [0.25, 0.76, 0.3],
    t: 0.85,
  });
  check(
    sisPose.sitStandState.seatContact === true &&
      fig.state.hands[1].grasp.distanceTo(new T.Vector3(...target)) < 1e-6 &&
      Boolean(carried.hands[0].pos) &&
      Number.isFinite(placed.settle.rockAngle),
    'poseStandToSit, poseReachAndGrasp, poseCarry (pendulum) & posePlaceProp (settle) verified',
  );
}

// ── 7. Parallel 3-Order Seek Parity (`auditSeekParityParallel`) ──────────────
section('7. Parallel 3-order seek parity via worker_threads (`auditSeekParityParallel`)');
{
  const frames = [
    0, 1, 37, 120, 239, 240, 241, 300, 419, 520, 610, 700, 780, 859, 899,
    900, 901, 1000, 1119, 1120, 1260, 1380, 1499, 1500, 1501, 1560, 1640,
    1700, 1799, 1800, 1880, 1950, 1999,
  ];
  const parity = await validation.auditSeekParityParallel(SHOWCASE_URL, frames, {
    seed: 1729,
    moduleOptions: { bake: false },
    workers: 3,
  });
  check(
    parity.ok && parity.workersUsed === 3 && parity.mismatches.length === 0,
    `bit-exact 3-order FNV-1a seek parity via auditSeekParityParallel over ${parity.frames} frames`,
    `${parity.workersUsed} worker_threads, ${parity.distinct} distinct sigs, digest ${parity.digest}, ${parity.ms} ms` +
      (parity.mismatches[0] ? `, first mismatch ${parity.mismatches[0].order}@${parity.mismatches[0].frame}` : ''),
  );

  // Confirm cross-build parity with main-thread instance
  const again = createScene({ theme, bake: false });
  const same = [240, 900, 1500].every((f) => again.director.signature(f) === director.signature(f));
  check(same, 'independent showcase instance reproduces bit-identical FNV-1a signatures');
}

// ── 8. Static Batching & Caption Safe Line ───────────────────────────────────
section('8. Static batching (`bakeStaticGroup`) & caption safe-zone contract');
{
  const baked = createScene({ theme, bake: true });
  const meshCount = (root) => {
    let n = 0;
    root.traverse((o) => {
      if (o.isMesh) n++;
    });
    return n;
  };
  const before = meshCount(study.root) + meshCount(grove.root);
  const after = meshCount(baked.study.root) + meshCount(baked.grove.root);
  check(
    after <= before * 0.5,
    'bakeStaticGroup cuts static mesh draw count by >= 50%',
    `${before} -> ${after} meshes (${(100 * (1 - after / before)).toFixed(0)}% fewer)`,
  );
  baked.director.evaluate(SHOWCASE.stills.study);
  const manA = validation.auditManifolds(baked.study.root);
  const trA = validation.auditTransforms(baked.study.root);
  baked.director.evaluate(SHOWCASE.stills.grove);
  const manB = validation.auditManifolds(baked.grove.root);
  const trB = validation.auditTransforms(baked.grove.root);
  check(
    manA.ok && manB.ok && trA.ok && trB.ok,
    'baked worlds preserve closed outward manifolds and finite transforms',
    `${manA.checked + manB.checked} shells`,
  );
  const spatial = validation.auditSceneSpatial(baked.grove.root);
  check(spatial.ok, 'spatial audit passes cleanly on baked grove world', JSON.stringify(spatial.stats));
  baked.director.evaluate(SHOWCASE.stills.study);
  const bakedStudyFrame = validation.auditFrameSpatial(baked.study.root, baked.director.camera, {
    width: 1920,
    height: 1080,
    interactions: baked.study.interactions,
    subjects: baked.director.state.subjects,
  });
  check(
    bakedStudyFrame.ok && !bakedStudyFrame.counts.FOCAL_OCCLUDED,
    'baked Study frame reports 0 false LampGlow self-occlusions behind baked.lampGlass',
    JSON.stringify(bakedStudyFrame.counts),
  );
  check(Math.abs(core.CC_SAFE_Y_4K - 1814) < 1e-9, 'widescreen CC caption safe line is y = 1814 at 4K');
  await runNested('test_music_instruments.mjs', 'runMusicInstrumentTests');
}

// ── 9. End-to-End P0/P1 Regression Gates (Parallel Director, Locomotion, Garments & Overlays) ─
section('9. End-to-end P0/P1 regression gates: parallel showcase, walks, garments & card blackness');
{
  // 9.1 Full 2,000-frame `auditTimelineParallel` directly on shipped `showcase_scene.js` director wrapper (baked = true)
  const parRes = await validation.auditTimelineParallel(SHOWCASE_URL, {
    startFrame: 0,
    endFrame: SHOWCASE.totalFrames,
    auditSpatial: true,
    auditFrame: true,
    auditManifolds: true,
    auditTransforms: true,
    auditPhysics: true,
    auditBiomechanics: true,
    moduleOptions: { bake: true },
  });
  check(
    parRes.ok &&
      parRes.framesEvaluated === SHOWCASE.totalFrames &&
      !parRes.counts.FOCAL_OCCLUDED &&
      parRes.sampledHandFrames > 0 &&
      parRes.sampledFootFrames > 0 &&
      parRes.bioCoverage.sampledHandFrames > 0 &&
      parRes.manifoldReport?.ok &&
      parRes.transformReport?.ok,
    'auditTimelineParallel passes all 2,000 baked showcase frames via director wrapper with live hand/foot coverage',
    `workers=${parRes.workersUsed}, handFrames=${parRes.sampledHandFrames}, bioHandFrames=${parRes.bioCoverage.sampledHandFrames}, footFrames=${parRes.sampledFootFrames}, ${parRes.ms} ms` +
      (parRes.ok ? '' : `, counts=${JSON.stringify(parRes.counts)}`),
  );

  // 9.2 Walk sole-height <= 2 mm & zero shoe-to-shoe intersection across 1.2 m, 2.4 m, 4.8 m walks
  {
    const walkStage = new T.Group();
    const walkFig = characters.createFigure(K, walkStage, {
      name: 'WalkAuditFig',
      coat: 'overcoat',
      apron: true,
      garments: 'panels',
      footwear: 'formal',
      height: 1.72,
    });
    const shoeTris = (leg) => {
      const out = [];
      const v = new T.Vector3();
      leg.end.traverse((o) => {
        if (!o.isMesh || o.name.endsWith('.ankleCap')) return;
        const pos = o.geometry.attributes.position;
        const idx = o.geometry.index;
        const count = idx ? idx.count : pos.count;
        for (let i = 0; i < count; i++) {
          v.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(o.matrixWorld);
          out.push(v.x, v.y, v.z);
        }
      });
      return new Float32Array(out);
    };
    const shoeMinY = (leg) => {
      let minY = Infinity;
      const v = new T.Vector3();
      leg.end.traverse((o) => {
        if (!o.isMesh || o.name.endsWith('.ankleCap')) return;
        const pos = o.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
          if (v.y < minY) minY = v.y;
        }
      });
      return minY;
    };

    let worstWalkSoleErr = 0;
    let totalShoeHits = 0;
    for (const dist of [1.2, 2.4, 4.8]) {
      const endF = Math.round((dist / 1.1) * 60);
      const plan = characters.planWalk(walkFig, {
        waypoints: [[0, 0], [0, dist]],
        startFrame: 0,
        endFrame: endF,
        stride: 0.48,
      });
      for (let f = 0; f <= endF; f++) {
        walkFig.applyPose(plan.pose(f));
        walkStage.updateMatrixWorld(true);
        for (let i = 0; i < 2; i++) {
          if (!walkFig.state.feet[i].planted) continue;
          worstWalkSoleErr = Math.max(
            worstWalkSoleErr,
            Math.abs(shoeMinY(walkFig.legs[i])),
            Math.abs(walkFig.state.feet[i].soleY),
          );
        }
        if (f % 3 === 0) {
          totalShoeHits += validation.countTriangleIntersections(shoeTris(walkFig.legs[0]), shoeTris(walkFig.legs[1]), 1);
        }
      }
      const twt = characters.planTurnWalkTurn(walkFig, {
        startPos: [0, 0, 0],
        startYaw: 0,
        walkYaw: 0,
        endYaw: 0,
        walkDist: dist,
        tStart: 0,
        turn1Duration: 0,
        turn2Duration: 0,
      });
      const twtEndF = Math.ceil((twt.timings.t3 ?? twt.timings.t2 ?? 3) * 60);
      for (let f = 0; f <= twtEndF; f++) {
        walkFig.applyPose(twt.pose(f));
        walkStage.updateMatrixWorld(true);
        for (let i = 0; i < 2; i++) {
          if (!walkFig.state.feet[i].planted) continue;
          worstWalkSoleErr = Math.max(
            worstWalkSoleErr,
            Math.abs(shoeMinY(walkFig.legs[i])),
            Math.abs(walkFig.state.feet[i].soleY),
          );
        }
        if (f % 3 === 0) {
          totalShoeHits += validation.countTriangleIntersections(shoeTris(walkFig.legs[0]), shoeTris(walkFig.legs[1]), 1);
        }
      }
    }
    check(
      worstWalkSoleErr <= 0.002 && totalShoeHits === 0,
      '1.2/2.4/4.8 m walks maintain sole height <= 2 mm and 0 shoe-to-shoe intersections',
      `maxSoleErr=${mm(worstWalkSoleErr)}, shoeHits=${totalShoeHits}`,
    );

    // 9.3 Coat hem & apron clearance >= 6 mm * s across standing, seated & mid-stride poses
    const distPtSeg = (p, a, b) => {
      const ab = new T.Vector3().subVectors(b, a);
      const ap = new T.Vector3().subVectors(p, a);
      const t = Math.max(0, Math.min(1, ap.dot(ab) / Math.max(1e-12, ab.lengthSq())));
      return p.distanceTo(a.clone().addScaledVector(ab, t));
    };
    const s = walkFig.dims.scale;
    const thighR = 0.088 * (0.94 + 0.06 * walkFig.build) * 1.05 * s;
    const garmentPoses = [
      walkFig.restPose({ x: 0, z: 0, yaw: 0 }),
      characters.poseSitStand(walkFig, { seat: { x: 0, y: 0.45, z: 0, yaw: 0, floorY: 0 }, u: 0 }),
      characters.planWalk(walkFig, { waypoints: [[0, 0], [0, 2.4]], startFrame: 0, endFrame: 120 }).pose(60),
    ];
    let minGarmentClear = Infinity;
    const tmpPt = new T.Vector3();
    for (const pose of garmentPoses) {
      walkFig.applyPose(pose);
      walkStage.updateMatrixWorld(true);
      const thighSegs = [0, 1].map((i) => [
        walkFig.legs[i].start.getWorldPosition(new T.Vector3()),
        walkFig.legs[i].joint.getWorldPosition(new T.Vector3()),
      ]);
      for (const key of ['tailL', 'tailR', 'coatFrontL', 'coatFrontR', 'apronFront', 'apronLeft', 'apronRight']) {
        const panel = walkFig.panels[key];
        if (!panel) continue;
        panel.traverse((o) => {
          if (!o.isMesh) return;
          const pos = o.geometry.attributes.position;
          for (let i = 0; i < pos.count; i++) {
            tmpPt.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
            for (const [a, b] of thighSegs) {
              const clear = distPtSeg(tmpPt, a, b) - thighR;
              if (clear < minGarmentClear) minGarmentClear = clear;
            }
          }
        });
      }
    }
    check(
      minGarmentClear >= 0.006 * s,
      'overcoat hems and apron maintain >= 6 mm * s clearance from thighs across stand, seat & walk',
      `minClear=${mm(minGarmentClear)} (required >= ${mm(0.006 * s)})`,
    );
  }

  // 9.4 Pure black 0% Grove visibility throughout Part II card & Stage-Slide >= 48-frame clearance
  {
    let maxGroveVisDuringCard = 0;
    for (let f = SHOWCASE.split; f <= SHOWCASE.split + 204; f++) {
      const st = director.evaluate(f);
      if (st.overlay.stageVisibility > maxGroveVisDuringCard) {
        maxGroveVisDuringCard = st.overlay.stageVisibility;
      }
    }
    check(
      maxGroveVisDuringCard === 0 && director.stageSlideGuard?.ok === true,
      'Part II card holds pure black 0% Grove visibility and Stage-Slides clear dips by >= 48 frames',
      `maxVis=${maxGroveVisDuringCard}, stageSlideIssues=${director.stageSlideGuard?.issues?.length ?? 0}`,
    );
  }

  // 9.5 Showcase visual clearances (f240 dateline & door/reader, f1500 lantern/scales, exact conical leaf grip)
  {
    const projectBox = (obj, cam, w = 1920, h = 1080) => {
      obj.updateWorldMatrix(true, true);
      cam.updateMatrixWorld(true);
      const m = new T.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      const v = new T.Vector3();
      obj.traverse((o) => {
        if (!o.visible || !o.isMesh) return;
        const pos = o.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
          const W = m[3] * v.x + m[7] * v.y + m[11] * v.z + m[15] || 1;
          const px = (((m[0] * v.x + m[4] * v.y + m[8] * v.z + m[12]) / W) * 0.5 + 0.5) * w;
          const py = (0.5 - ((m[1] * v.x + m[5] * v.y + m[9] * v.z + m[13]) / W) * 0.5) * h;
          if (px < x0) x0 = px; if (px > x1) x1 = px;
          if (py < y0) y0 = py; if (py > y1) y1 = py;
        }
      });
      return { x0, x1, y0, y1 };
    };

    director.evaluate(SHOWCASE.stills.study);
    const leftWallBox = projectBox(study.shell.getObjectByName('Study.leftWall'), director.camera);
    const doorBox = projectBox(study.handles.door, director.camera);
    const readerBox = projectBox(study.handles.reader.root, director.camera);
    const doorReaderGap = Math.max(0, readerBox.x0 - doorBox.x1, doorBox.x0 - readerBox.x1);
    check(
      leftWallBox.x0 >= 750 && doorReaderGap >= 15,
      'Study f240: left wall clears dateline plaque and glazed door clears armchair reader',
      `leftWall.x0=${leftWallBox.x0.toFixed(0)} px, doorReaderGap=${doorReaderGap.toFixed(0)} px`,
    );

    // Exact conical leaf grip during visible page turn
    let maxLeafPinErr = 0;
    const cornerWorld = new T.Vector3();
    for (let f = 755; f <= 853; f += 2) {
      director.evaluate(f);
      study.handles.folio.userData.anchors.pageCorner.getWorldPosition(cornerWorld);
      const err = study.handles.writer.state.hands[1].grasp.distanceTo(cornerWorld);
      if (err > maxLeafPinErr) maxLeafPinErr = err;
    }
    check(
      maxLeafPinErr <= 0.001,
      'Study page-turn fingertip pins to exact conical leaf corner (<= 1 mm)',
      `maxErr=${mm(maxLeafPinErr)}`,
    );

    director.evaluate(SHOWCASE.stills.grove);
    const lanternBox = projectBox(grove.handles.lantern, director.camera);
    const scalesBox = projectBox(grove.handles.scales, director.camera);
    const lsGapX = Math.max(0, lanternBox.x0 - scalesBox.x1, scalesBox.x0 - lanternBox.x1);
    const lsGapY = Math.max(0, lanternBox.y0 - scalesBox.y1, scalesBox.y0 - lanternBox.y1);
    check(
      lsGapX >= 15 && lsGapY >= 15,
      'Grove f1500: ember lantern handoff clears brass scales cleanly in 2D screen space',
      `gapX=${lsGapX.toFixed(0)} px, gapY=${lsGapY.toFixed(0)} px`,
    );
  }
}

// ── 10. Round 2 P0 & P1 Regression Gates (All 8 Fixes End-to-End) ────────────
section('10. Round 2 P0 & P1 regression gates (cloth, apron, grips, manifest, overlays, shadows)');
await runNested('test_gestures.mjs', 'runGestureTests');
await runNested('test_motion_envelope.mjs', 'runMotionEnvelopeTests');
await runNested('test_hands.mjs', 'runHandTests');
await runNested('test_gait_posture.mjs', 'runGaitPostureTests');
await runNested('test_contact_fidelity.mjs', 'runContactFidelityTests');
await runNested('test_audio_library.mjs', 'runAudioLibraryTests');
{
  // 10.1 Smooth cloth blending across f1280..1380 & sub-frame continuity at f1289.57 / f1366.80
  {
    const fig = grove.handles.walker;
    const chain = grove.handles.walkerChain;
    const hipsInv = new T.Matrix4();
    const v = new T.Vector3();
    const snapCoat = (fLocal) => {
      fig.applyPose(chain(fLocal));
      grove.root.updateMatrixWorld(true);
      hipsInv.copy(fig.hips.matrixWorld).invert();
      const m = fig.garments.parts[0];
      const pos = m.geometry.attributes.position;
      const arr = new Float64Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld).applyMatrix4(hipsInv);
        arr[i * 3] = v.x;
        arr[i * 3 + 1] = v.y;
        arr[i * 3 + 2] = v.z;
      }
      return arr;
    };
    const maxGarmentDelta = (a, b, sc) => {
      let dMax = 0;
      for (let i = 0; i < a.length; i += 3) {
        const d = Math.hypot(b[i] - a[i], b[i + 1] - a[i + 1], b[i + 2] - a[i + 2]) * sc;
        if (d > dMax) dMax = d;
      }
      return dMax;
    };
    const maxDelta = (a, b, sc) => {
      let dMax = 0;
      for (const k of ['coatFrontL', 'coatFrontR']) {
        for (let i = 0; i < a[k].length; i += 3) {
          const d = Math.hypot(b[k][i] - a[k][i], b[k][i + 1] - a[k][i + 1], b[k][i + 2] - a[k][i + 2]) * sc;
          if (d > dMax) dMax = d;
        }
      }
      return dMax;
    };

    const subA = maxGarmentDelta(snapCoat(1289.57 - 900 - 0.02), snapCoat(1289.57 - 900 + 0.02), fig.scale);
    const subB = maxGarmentDelta(snapCoat(1366.8 - 900 - 0.02), snapCoat(1366.8 - 900 + 0.02), fig.scale);
    // Measure change of velocity (2nd diff), jerk (3rd diff), and half-frame 2nd diff across every frame,
    // plus 10 sub-steps (0.1 f) across peak intervals and any front/hem half-frame spike — catches even
    // an 8 mm instantaneous jump anywhere in f1280..1380 (R7) as well as 14 mm jumps (M11).
    let maxFront1280_1380 = 0;
    let maxSpeed1280_1380 = 0;
    let maxAcc1280_1380 = 0;
    let maxJerk1280_1380 = 0;
    let maxFrontHalfAcc = 0;
    let maxHemMeanHalfAcc = 0;
    let worstSpeedFrame = 1281;
    let worstAccFrame = 1282;
    let worstJerkFrame = 1283;
    let worstFrontHalfFrame = 1281;
    let worstHemHalfFrame = 1281;
    const halfSpikes = [];
    const hemCols = 49; // outer hem ring (48 segments + seam vertex)
    let prev1 = null;
    let prev2 = null;
    let prev3 = null;
    for (let f = 1280; f <= 1380; f++) {
      const cur = snapCoat(f - 900);
      if (prev1) {
        const mid = snapCoat(f - 0.5 - 900);
        let frameFrontHalfAcc = 0;
        let frameHemHalfSum = 0;
        for (let i = 0; i < cur.length; i += 3) {
          const dx = cur[i] - prev1[i];
          const dy = cur[i + 1] - prev1[i + 1];
          const dz = cur[i + 2] - prev1[i + 2];
          const d = Math.hypot(dx, dy, dz) * fig.scale;
          if (d > maxSpeed1280_1380) {
            maxSpeed1280_1380 = d;
            worstSpeedFrame = f;
          }
          if (cur[i + 1] >= -0.23 && cur[i + 2] >= 0 && d > maxFront1280_1380) maxFront1280_1380 = d;
          const hx = cur[i] - 2 * mid[i] + prev1[i];
          const hy = cur[i + 1] - 2 * mid[i + 1] + prev1[i + 1];
          const hz = cur[i + 2] - 2 * mid[i + 2] + prev1[i + 2];
          const hAcc = Math.hypot(hx, hy, hz) * fig.scale;
          if (cur[i + 2] >= 0.02 && hAcc > frameFrontHalfAcc) frameFrontHalfAcc = hAcc;
          if (i < hemCols * 3) frameHemHalfSum += hAcc;
          if (prev2) {
            const ax = dx - (prev1[i] - prev2[i]);
            const ay = dy - (prev1[i + 1] - prev2[i + 1]);
            const az = dz - (prev1[i + 2] - prev2[i + 2]);
            const acc = Math.hypot(ax, ay, az) * fig.scale;
            if (acc > maxAcc1280_1380) {
              maxAcc1280_1380 = acc;
              worstAccFrame = f;
            }
            if (prev3) {
              const jx = ax - (prev1[i] - 2 * prev2[i] + prev3[i]);
              const jy = ay - (prev1[i + 1] - 2 * prev2[i + 1] + prev3[i + 1]);
              const jz = az - (prev1[i + 2] - 2 * prev2[i + 2] + prev3[i + 2]);
              const jerk = Math.hypot(jx, jy, jz) * fig.scale;
              if (jerk > maxJerk1280_1380) {
                maxJerk1280_1380 = jerk;
                worstJerkFrame = f;
              }
            }
          }
        }
        const frameHemMeanHalfAcc = frameHemHalfSum / hemCols;
        if (frameFrontHalfAcc > maxFrontHalfAcc) {
          maxFrontHalfAcc = frameFrontHalfAcc;
          worstFrontHalfFrame = f;
        }
        if (frameHemMeanHalfAcc > maxHemMeanHalfAcc) {
          maxHemMeanHalfAcc = frameHemMeanHalfAcc;
          worstHemHalfFrame = f;
        }
        if (frameFrontHalfAcc > 0.0055 || frameHemMeanHalfAcc > 0.0050) halfSpikes.push(f);
      }
      prev3 = prev2;
      prev2 = prev1;
      prev1 = cur;
    }
    let maxSub01 = 0;
    const probeFrames = new Set([
      worstSpeedFrame,
      worstAccFrame,
      Math.max(1281, worstAccFrame - 1),
      worstJerkFrame,
      Math.max(1281, worstJerkFrame - 1),
    ]);
    for (const wf of probeFrames) {
      let prevSub = snapCoat(wf - 1 - 900);
      for (let step = 1; step <= 10; step++) {
        const curSub = snapCoat(wf - 1 + step * 0.1 - 900);
        const d = maxGarmentDelta(prevSub, curSub, fig.scale);
        if (d > maxSub01) maxSub01 = d;
        prevSub = curSub;
      }
    }
    let maxFrontSub01 = 0;
    let maxHemMeanSub01 = 0;
    for (const wf of new Set([worstFrontHalfFrame, worstHemHalfFrame, ...halfSpikes])) {
      let prevSub = snapCoat(wf - 1 - 900);
      for (let step = 1; step <= 10; step++) {
        const curSub = snapCoat(wf - 1 + step * 0.1 - 900);
        let hemSum = 0;
        for (let i = 0; i < curSub.length; i += 3) {
          const d = Math.hypot(curSub[i] - prevSub[i], curSub[i + 1] - prevSub[i + 1], curSub[i + 2] - prevSub[i + 2]) * fig.scale;
          if (curSub[i + 2] >= 0.02 && d > maxFrontSub01) maxFrontSub01 = d;
          if (i < hemCols * 3) hemSum += d;
        }
        const hemMean = hemSum / hemCols;
        if (hemMean > maxHemMeanSub01) maxHemMeanSub01 = hemMean;
        prevSub = curSub;
      }
    }

    // Synthetic fine swing sweep across 0.25 -> 0.65 (directly through old 0.45 discontinuity)
    const sweepStage = new T.Group();
    const sweepFig = characters.createFigure(K, sweepStage, { name: 'SweepCloth', coat: 'overcoat', garments: 'panels', height: 1.72 });
    const seatSpec = { x: 0, y: 0.45, z: 0, yaw: 0, floorY: 0 };
    const snapSweep = (u) => {
      sweepFig.applyPose(characters.poseSitStand(sweepFig, { seat: seatSpec, u }));
      sweepStage.updateMatrixWorld(true);
      hipsInv.copy(sweepFig.hips.matrixWorld).invert();
      const out = {};
      for (const k of ['coatFrontL', 'coatFrontR']) {
        const m = sweepFig.panels[k].children[0];
        const pos = m.geometry.attributes.position;
        const arr = new Float64Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld).applyMatrix4(hipsInv);
          arr[i * 3] = v.x;
          arr[i * 3 + 1] = v.y;
          arr[i * 3 + 2] = v.z;
        }
        out[k] = arr;
      }
      return out;
    };
    let maxFineStep = 0;
    let maxFineRatio = 0;
    let prevFine = null;
    let prevKnee = null;
    for (let i = 0; i <= 600; i++) {
      const cur = snapSweep(i / 600);
      const kneeNow = sweepFig.legs[1].joint.getWorldPosition(new T.Vector3()).applyMatrix4(hipsInv);
      if (prevFine) {
        const d = maxDelta(prevFine, cur, sweepFig.scale);
        const kd = kneeNow.distanceTo(prevKnee) * sweepFig.scale;
        if (d > maxFineStep) maxFineStep = d;
        if (kd > 0.001 && d / kd > maxFineRatio) maxFineRatio = d / kd;
      }
      prevFine = cur;
      prevKnee = kneeNow.clone();
    }
    check(
      subA <= 0.002 &&
        subB <= 0.002 &&
        maxSub01 <= 0.005 &&
        maxFrontSub01 <= 0.009 && // hanging cloth lands on the lap row by row; one row settles by up to 7.5 mm
        maxHemMeanSub01 <= 0.0055 &&
        maxFront1280_1380 <= 0.018 &&
        maxAcc1280_1380 <= 0.015 &&
        maxJerk1280_1380 <= 0.020 &&
        maxFineStep <= 0.003 &&
        maxFineRatio <= 1.25,
      'C1 smoothstep cloth blending eliminates garment pops across f1280..1380 & swing=0.45',
      `sub1289.57=${mm(subA)}, sub1366.80=${mm(subB)}, sub0.1f=${mm(maxSub01)}, frontSub0.1f=${mm(maxFrontSub01)}, hemSub0.1f=${mm(maxHemMeanSub01)}, halfFront=${mm(maxFrontHalfAcc)}@${worstFrontHalfFrame}, halfHem=${mm(maxHemMeanHalfAcc)}@${worstHemHalfFrame}, front1280..1380=${mm(maxFront1280_1380)}, acc=${mm(maxAcc1280_1380)}@${worstAccFrame}, jerk=${mm(maxJerk1280_1380)}@${worstJerkFrame}, fineSitStep=${mm(maxFineStep)}, ratio=${maxFineRatio.toFixed(2)}`,
    );
  }

  // 10.2 Coat-vs-apron layer separation: triangle intersections === 0 across stand, seat & walk
  {
    const v = new T.Vector3();
    const trisOf = (panel) => {
      const out = [];
      panel.traverse((o) => {
        if (!o.isMesh) return;
        const pos = o.geometry.attributes.position;
        const idx = o.geometry.index;
        const n = idx ? idx.count : pos.count;
        for (let i = 0; i < n; i++) {
          v.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(o.matrixWorld);
          out.push(v.x, v.y, v.z);
        }
      });
      return new Float32Array(out);
    };
    let totalCoatApronHits = 0;
    for (const coat of ['overcoat', 'jacket']) {
      for (const height of [1.52, 1.72, 1.92]) {
        const caStage = new T.Group();
        const caFig = characters.createFigure(K, caStage, { name: 'CoatApron', coat, apron: true, garments: 'panels', height });
        const walkPlan = characters.planWalk(caFig, { waypoints: [[0, 0], [0, 2.4]], startFrame: 0, endFrame: 120 });
        const poses = [
          caFig.restPose({ x: 0, z: 0, yaw: 0 }),
          characters.poseSitStand(caFig, { seat: { x: 0, y: 0.45, z: 0, yaw: 0, floorY: 0 }, u: 0 }),
          walkPlan.pose(30),
          walkPlan.pose(60),
          walkPlan.pose(90),
        ];
        for (const pose of poses) {
          caFig.applyPose(pose);
          caStage.updateMatrixWorld(true);
          for (const ck of ['coatFrontL', 'coatFrontR', 'tailL', 'tailR']) {
            const ct = trisOf(caFig.panels[ck]);
            for (const ak of ['apronFront', 'apronLeft', 'apronRight']) {
              const at = trisOf(caFig.panels[ak]);
              totalCoatApronHits += validation.countTriangleIntersections(ct, at, 1);
            }
          }
        }
      }
    }
    check(
      totalCoatApronHits === 0,
      'apronFront/Left/Right stay separated outside coatFrontL/R & tails (0 triangle intersections across stand, seat & walk)',
      `hits=${totalCoatApronHits}`,
    );
  }

  // 10.3 Automatic grip propagation (no caller glue): 10 mm displacement caught on door, cup, page, lantern, carry & reach
  {
    const makeDisplacedCheck = (label, setup) => {
      const { fig, applyClean, displace10mm } = setup();
      const probe = validation.createMotionProbe([fig]);
      applyClean();
      probe.sample(0);
      const cleanRep = probe.report();
      const probeDirty = validation.createMotionProbe([fig]);
      applyClean();
      probeDirty.sample(0);
      displace10mm();
      probeDirty.sample(1);
      const dirtyRep = probeDirty.report();
      const caught = !dirtyRep.ok && dirtyRep.violations.some((vv) => vv.code === 'GRIP_SLIP' && vv.measured >= 0.009);
      check(
        cleanRep.ok && caught,
        `automatic grip propagation catches 10 mm displacement on ${label} without caller glue`,
        `cleanSlip=${mm(cleanRep.gripSlip)}, displacedSlip=${mm(dirtyRep.gripSlip)}`,
      );
    };

    // Door
    makeDisplacedCheck('door (poseDoorAction)', () => {
      const st = new T.Group();
      const door = library.FURNITURE_CATALOG.createHingedDoor(K, st, { name: 'GripDoor', x: 0.4, z: 0.5, yaw: 0 });
      const fig = characters.createFigure(K, st, { name: 'DoorFig', x: 0.4, z: 0.95, yaw: Math.PI });
      const base = fig.restPose({ x: 0.4, z: 0.95, yaw: Math.PI });
      return {
        fig,
        applyClean: () => {
          door.position.set(0.4, 0, 0.5);
          const p = characters.poseDoorAction(fig, base, { hand: 1, door, u: 0.5, open: 0.5 });
          fig.applyPose(p);
        },
        displace10mm: () => {
          door.position.x += 0.01;
        },
      };
    });

    // Cup
    makeDisplacedCheck('cup (poseCupSip)', () => {
      const st = new T.Group();
      const desk = library.FURNITURE_CATALOG.createExecutiveDesk(K, st, { name: 'CupDesk', x: 0, z: 0, yaw: Math.PI });
      const chair = library.FURNITURE_CATALOG.createStudyChair(K, st, { name: 'CupChair', x: 0, z: -0.62 });
      const saucer = library.placePropSafely(library.PROP_CATALOG.createCoffeeCupAndSaucer(K, null, { name: 'GripSaucer' }), desk, { u: 0.6, v: 0.65 });
      const cup = saucer.userData.anchors.cup;
      const fig = characters.createFigure(K, st, { name: 'CupFig' });
      st.updateMatrixWorld(true);
      const seat = characters.seatSpecOf(fig, chair);
      const base = characters.poseSitStand(fig, { seat, u: 0 });
      const cupHome = { pos: characters.stagePointOf(st, cup).clone(), quat: fig.stageQuat(cup).clone() };
      return {
        fig,
        applyClean: () => {
          const p = characters.poseCupSip(fig, base, { hand: 1, cup, home: cupHome, u: 0.5 });
          fig.applyPose(p);
        },
        displace10mm: () => {
          cup.position.x += 0.01;
        },
      };
    });

    // Book page
    makeDisplacedCheck('page (poseBookTurn)', () => {
      const st = new T.Group();
      const desk = library.FURNITURE_CATALOG.createExecutiveDesk(K, st, { name: 'BookDesk', x: 0, z: 0, yaw: Math.PI });
      const chair = library.FURNITURE_CATALOG.createStudyChair(K, st, { name: 'BookChair', x: 0, z: -0.62 });
      const folio = library.placePropSafely(library.PROP_CATALOG.createManuscriptFolio(K, null, { name: 'GripFolio' }), desk, { u: 0.5, v: 0.68 });
      const fig = characters.createFigure(K, st, { name: 'BookFig' });
      st.updateMatrixWorld(true);
      const seat = characters.seatSpecOf(fig, chair);
      const base = characters.poseSitStand(fig, { seat, u: 0 });
      const basePos = folio.position.clone();
      return {
        fig,
        applyClean: () => {
          folio.position.copy(basePos);
          const p = characters.poseBookTurn(fig, base, { hand: 1, book: folio, u: 0.5, driveBook: true });
          fig.applyPose(p);
        },
        displace10mm: () => {
          folio.position.x += 0.01;
        },
      };
    });

    // Lantern handoff (both giver & receiver) + poseCarry + poseReachAndGrasp
    {
      const st = new T.Group();
      const giver = characters.createFigure(K, st, { name: 'HandoffGiver' });
      const receiver = characters.createFigure(K, st, { name: 'HandoffReceiver' });
      const lantern = library.PROP_CATALOG.createEmberLantern(K, st, { name: 'GripLantern', held: true });
      const grip = lantern.userData.anchors.grip;
      const gBase = giver.restPose({ x: 0.45, z: 0, yaw: -Math.PI / 2 });
      const rBase = receiver.restPose({ x: -0.45, z: 0, yaw: Math.PI / 2 });
      const ho = characters.planContactHandoff({
        giver,
        receiver,
        giverHand: 0,
        receiverHand: 0,
        prop: lantern,
        grip,
        meet: [0, 1.05, 0],
        offset: [-0.04, 0, 0],
        giverCarry: () => characters.carryPoint(giver, gBase, 0),
        receiverCarry: () => characters.carryPoint(receiver, rBase, 0),
        frames: { reach: 0, contact: 30, release: 50, retreat: 80 },
      });
      const probeClean = validation.createMotionProbe([giver, receiver]);
      ho.apply(40, gBase, rBase);
      probeClean.sample(0);
      const probeDisplaced = validation.createMotionProbe([giver, receiver]);
      ho.apply(40, gBase, rBase);
      probeDisplaced.sample(0);
      lantern.position.x += 0.01;
      probeDisplaced.sample(1);
      const repClean = probeClean.report();
      const repDisp = probeDisplaced.report();
      const bothCaught = repDisp.violations.filter((vv) => vv.code === 'GRIP_SLIP' && vv.measured >= 0.009).length === 2;
      check(
        repClean.ok && bothCaught,
        'automatic grip propagation catches 10 mm lantern displacement on both giver and receiver (planContactHandoff)',
        `cleanSlip=${mm(repClean.gripSlip)}, displacedSlip=${mm(repDisp.gripSlip)}, caught=${repDisp.violations.filter((vv) => vv.code === 'GRIP_SLIP').length}`,
      );

      // poseCarry + poseReachAndGrasp (engaged >= 0.9 vs disengaged < 0.9)
      const carryProbe = validation.createMotionProbe([giver]);
      giver.applyPose(characters.poseCarry(giver, gBase, { hand: 0, prop: lantern, grip }));
      carryProbe.sample(0);
      lantern.position.y += 0.01;
      carryProbe.sample(1);
      const carryRep = carryProbe.report();
      const reachMid = characters.poseReachAndGrasp(giver, gBase, { hand: 0, target: grip, u: 0.5, prop: lantern });
      const reachFull = characters.poseReachAndGrasp(giver, gBase, { hand: 0, target: grip, u: 1.0, prop: lantern });
      check(
        !carryRep.ok &&
          carryRep.violations.some((vv) => vv.code === 'GRIP_SLIP' && vv.measured >= 0.009) &&
          reachMid.hands[0].grip === null &&
          reachFull.hands[0].grip?.obj === lantern &&
          reachFull.hands[0].grip?.anchor === grip,
        'poseCarry catches 10 mm displacement & poseReachAndGrasp binds { obj, hand, anchor } strictly when u >= 0.9',
        `carrySlip=${mm(carryRep.gripSlip)}`,
      );
    }
  }

  // 10.4 Strict Stage-Slide guard rejects quotes/kinetics overlapping earlier part_card or dip windows
  {
    const insidePartCard = core.validateStageSlideSeparation(
      [
        { type: 'part_card', startFrame: 100, endFrame: 320, title: 'Part I' },
        { type: 'quote', startFrame: 180, endFrame: 290, side: 'right', text: 'Overlap inside card' },
      ],
      { strict: false },
    );
    const leadInOverlapCard = core.validateStageSlideSeparation(
      [
        { type: 'part_card', startFrame: 100, endFrame: 320, title: 'Part I' },
        { type: 'quote', startFrame: 340, endFrame: 460, side: 'right', text: 'Lead-in overlaps card' },
      ],
      { strict: false },
    );
    const overlapEarlierDip = core.validateStageSlideSeparation(
      [{ type: 'kinetic', mode: 'swap', startFrame: 130, endFrame: 250, side: 'left', lines: ['A', 'B'] }],
      { dipEnvelopes: [{ fadeOutStart: 100, darkStart: 112, darkEnd: 128, fadeInEnd: 140, kind: 'dip' }], strict: false },
    );
    const cleanAfterCard = core.validateStageSlideSeparation(
      [
        { type: 'part_card', startFrame: 100, endFrame: 320, title: 'Part I' },
        { type: 'quote', startFrame: 400, endFrame: 520, side: 'right', text: 'Clean separation' },
      ],
      { strict: false },
    );
    let strictThrew = false;
    try {
      core.validateCards(
        [
          { type: 'part_card', startFrame: 100, endFrame: 320, title: 'Part I' },
          { type: 'quote', startFrame: 200, endFrame: 300, side: 'right', text: 'Overlap' },
        ],
        { strictStageSlideGap: true },
      );
    } catch (err) {
      strictThrew = err instanceof RangeError;
    }
    check(
      !insidePartCard.ok && !leadInOverlapCard.ok && !overlapEarlierDip.ok && cleanAfterCard.ok && strictThrew,
      'strict Stage-Slide guard rejects quote/kinetic plates overlapping earlier part_card or dip windows',
      `inside=${insidePartCard.issues.length}, leadIn=${leadInOverlapCard.issues.length}, dip=${overlapEarlierDip.issues.length}, clean=${cleanAfterCard.issues.length}`,
    );
  }

  // 10.5 Shadow dirty-hash stability: 30-frame static hold on default one-piece coated figure produces shadowSkips === 29 > 0
  {
    const holdWorldRoot = new T.Group();
    holdWorldRoot.name = 'static_hold_world';
    const holdFig = characters.createFigure(K, holdWorldRoot, {
      name: 'StaticHoldFig',
      coat: 'overcoat',
      apron: true,
      height: 1.72,
    });
    const fixedPose = holdFig.restPose({ x: 0, z: 0, yaw: 0.25 });
    const movedPose = holdFig.restPose({ x: 0.15, z: 0, yaw: 0.45 });
    K.applyShadowDefaults(holdWorldRoot);
    const holdWorld = {
      name: 'static_hold_world',
      root: holdWorldRoot,
      bounds: [-2, 0, -2, 2, 2, 2],
      mirrors: [],
      update({ fLocal }) {
        holdFig.applyPose(fLocal < 30 ? fixedPose : movedPose);
      },
      lighting() {
        return core.composeLighting('nightStudyWarmHearth', { shadowSpan: 4.0 });
      },
    };
    const holdCam = core.ROOM_CAM.hold({
      target: [0, 0.9, 0],
      azimuth: 35,
      elevation: 20,
      halfHeight: 1.4,
      distance: 12,
    });
    const holdDir = core.createDirector({
      theme,
      width: 640,
      height: 360,
      fps: 60,
      worlds: [holdWorld],
      segments: [{ world: 'static_hold_world', start: 0, end: 32, shots: [{ ...holdCam, start: 0, end: 32 }] }],
    });
    const mockRenderer = {
      domElement: { width: 640, height: 360 },
      capabilities: { isWebGL2: true, maxSamples: 4 },
      shadowMap: { enabled: false, type: null, autoUpdate: true, needsUpdate: false },
      info: { autoReset: true, render: { calls: 1, triangles: 10 }, programs: [], reset() {} },
      autoClear: true,
      clippingPlanes: [],
      setPixelRatio() {},
      setSize() {},
      setOpaqueSort() {},
      setRenderTarget() {},
      setClearColor() {},
      clear() {},
      render() {},
      dispose() {},
    };
    const pipe = core.createRenderPipeline({
      director: holdDir,
      width: 640,
      height: 360,
      samples: 1,
      theme,
      renderer: mockRenderer,
      shadowCaching: true,
    });
    holdDir.evaluate(0);
    const versAt0 = holdFig.garments.parts.map((part) => part.geometry.attributes.position.version);
    for (let f = 0; f < 30; f++) pipe.renderFrame(f);
    const versAt29 = holdFig.garments.parts.map((part) => part.geometry.attributes.position.version);
    const holdInfo = pipe.info();
    pipe.renderFrame(30);
    const movedInfo = pipe.info();
    const versAt30 = holdFig.garments.parts.map((part) => part.geometry.attributes.position.version);
    pipe.dispose();
    const partsFrozen = versAt29.every((ver, idx) => ver === versAt0[idx]);
    const partsBumped = versAt30.some((ver, idx) => ver > versAt29[idx]);
    check(
      partsFrozen && partsBumped && holdInfo.shadowUpdates === 1 && holdInfo.shadowSkips === 29 && movedInfo.shadowUpdates === 2,
      'unchanged poses keep default garment posAttr.version frozen & produce shadowSkips > 0 across 30-frame static holds',
      `parts=${versAt0.length}, ver0=${versAt0[0]}->${versAt29[0]}->${versAt30[0]}, updates=${holdInfo.shadowUpdates}->${movedInfo.shadowUpdates}, skips=${holdInfo.shadowSkips}`,
    );
  }

  // 10.6 Transitive-import manifest hashing & per-manifest shard isolation (`capture_sharded.mjs`)
  {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'nengine-manifest-test-'));
    try {
      const sceneDir = path.join(tmpBase, 'scene');
      const nestedDir = path.join(sceneDir, 'nested');
      const fontsDir = path.join(tmpBase, 'fonts');
      const shardRoot = path.join(tmpBase, 'shards');
      fs.mkdirSync(nestedDir, { recursive: true });
      fs.mkdirSync(fontsDir, { recursive: true });

      const configFile = path.join(nestedDir, 'config.mjs');
      const helperFile = path.join(sceneDir, 'helper.mjs');
      const sceneFile = path.join(sceneDir, 'scene.mjs');
      const customFont = path.join(fontsDir, 'CustomSerif.ttf');

      fs.writeFileSync(configFile, 'export const GAIN = 1.0;\n');
      fs.writeFileSync(helperFile, "export { GAIN } from './nested/config.mjs';\nexport const FONT = 'CustomSerif.ttf';\n");
      fs.writeFileSync(sceneFile, "import { GAIN } from './helper.mjs';\nexport const createScene = () => ({ GAIN });\n");
      fs.writeFileSync(customFont, 'FAKE-TTF-V1');

      const deps = capture.collectTransitiveImports(sceneFile);
      const m1 = capture.computeCaptureManifest({
        sceneAbs: sceneFile,
        fontsDir,
        width: 1920,
        height: 1080,
        fps: 60,
        samples: 1,
        gopFrames: 120,
        startFrame: 0,
        endFrame: 240,
      });
      const dir1 = capture.resolveManifestShardDir(shardRoot, m1.manifestHash);
      const mp4_1 = path.join(dir1, 'shard_0000000_0000120.mp4');
      const manifest1Path = path.join(dir1, 'manifest.json');
      const shardSpec = { index: 0, start: 0, end: 120, count: 120 };

      // Before commit: bare MP4 without `.mp4.ok` + `manifest.json` MUST NOT be reusable!
      fs.mkdirSync(dir1, { recursive: true });
      fs.writeFileSync(mp4_1, 'FAKE-MP4-BYTES-V1');
      const beforeCommit = capture.isShardReusable({
        shardMp4: mp4_1,
        manifestPath: manifest1Path,
        expectedManifest: m1,
        shardSpec,
      });

      // After atomic commitVerifiedShard: shard IS reusable for m1!
      capture.commitVerifiedShard({
        shardMp4: mp4_1,
        manifestPath: manifest1Path,
        expectedManifest: m1,
        shardSpec,
      });
      const afterCommit = capture.isShardReusable({
        shardMp4: mp4_1,
        manifestPath: manifest1Path,
        expectedManifest: m1,
        shardSpec,
      });

      // Mutate transitive dependency `nested/config.mjs` (WITHOUT touching `scene.mjs`!)
      fs.writeFileSync(configFile, 'export const GAIN = 2.0;\n');
      const m2 = capture.computeCaptureManifest({
        sceneAbs: sceneFile,
        fontsDir,
        width: 1920,
        height: 1080,
        fps: 60,
        samples: 1,
        gopFrames: 120,
        startFrame: 0,
        endFrame: 240,
      });
      const dir2 = capture.resolveManifestShardDir(shardRoot, m2.manifestHash);
      const reuseChangedInDir1 = capture.isShardReusable({
        shardMp4: mp4_1,
        manifestPath: manifest1Path,
        expectedManifest: m2,
        shardSpec,
      });
      const reuseChangedInDir2 = capture.isShardReusable({
        shardMp4: path.join(dir2, 'shard_0000000_0000120.mp4'),
        manifestPath: path.join(dir2, 'manifest.json'),
        expectedManifest: m2,
        shardSpec,
      });

      // Mutate referenced font file -> fontsHash & manifestHash must change!
      fs.writeFileSync(customFont, 'FAKE-TTF-V2');
      const m3 = capture.computeCaptureManifest({
        sceneAbs: sceneFile,
        fontsDir,
        width: 1920,
        height: 1080,
        fps: 60,
        samples: 1,
        gopFrames: 120,
        startFrame: 0,
        endFrame: 240,
      });

      check(
        deps.length === 3 &&
          m1.version === 2 &&
          Boolean(m1.sceneGraphHash) &&
          Boolean(m1.threePackageHash) &&
          Boolean(m1.fontsHash) &&
          dir1 === path.join(shardRoot, m1.manifestHash.slice(0, 16)) &&
          !beforeCommit.reusable &&
          afterCommit.reusable &&
          m2.sceneFileContentHash === m1.sceneFileContentHash &&
          m2.sceneGraphHash !== m1.sceneGraphHash &&
          m2.manifestHash !== m1.manifestHash &&
          dir2 !== dir1 &&
          !reuseChangedInDir1.reusable &&
          !reuseChangedInDir2.reusable &&
          m3.fontsHash !== m2.fontsHash &&
          m3.manifestHash !== m2.manifestHash,
        'transitive-import + Three.js + font manifest hashing & per-manifest shard isolation block stale MP4 reuse',
        `deps=${deps.length}, subdirs=${path.basename(dir1)} vs ${path.basename(dir2)}`,
      );
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  }
}

// ---------------------------------------------------------------------------
// 11. v0.2.0 Comprehensive Library: Organics, Kinetic Mechanisms, Organic
//     Human Movements & Temporal/Conveyor Gates
// ---------------------------------------------------------------------------
console.log('\n11. v0.2.0 Organics, Kinetic Mechanisms, Organic Human Motions & Temporal Gates');
{
  const Kv2 = core.createAtelier(themes.nightStudyTheme);

  // 11a. All 8 organic models: watertight manifolds, finite transforms, seek parity
  const orgRoot = new T.Group();
  const orgEntries = Object.entries(library.ORGANICS_CATALOG).map(([name, fn]) => ({
    name,
    obj: fn(Kv2, orgRoot, { name: `Org.${name}` }),
  }));
  for (const e of orgEntries) {
    if (e.obj.userData?.api?.setWind) e.obj.userData.api.setWind(2.4, 0.8);
    else if (e.obj.userData?.api?.setTime) e.obj.userData.api.setTime(2.4);
  }
  orgRoot.updateMatrixWorld(true);
  const orgMan = validation.auditManifolds(orgRoot);
  const orgTr = validation.auditTransforms(orgRoot);
  check(
    orgEntries.length === 8 && orgMan.ok && orgTr.ok,
    'all 8 ORGANICS_CATALOG models are closed outward manifolds with finite transforms',
    `models=${orgEntries.length}, solids=${orgMan.solids}, tris=${orgMan.triangles}`,
  );

  // 11b. All 7 deterministic kinetic mechanisms: watertight manifolds + 0 open-air void pops
  const mechRoot = new T.Group();
  const mechEntries = Object.entries(library.MECHANISMS_CATALOG).map(([name, fn]) => ({
    name,
    obj: fn(Kv2, mechRoot, { name: `Mech.${name}` }),
  }));
  const conv = mechEntries.find((e) => e.name === 'createVoidConveyor').obj;
  const chute = mechEntries.find((e) => e.name === 'createHoodedFeedChute').obj;
  const convHistory = [];
  for (let f = 0; f < 180; f++) {
    const t = f / 60;
    for (const e of mechEntries) e.obj.userData?.api?.setTime?.(t);
    convHistory.push(conv.userData.api.getItemStates(t));
  }
  mechRoot.updateMatrixWorld(true);
  const mechMan = validation.auditManifolds(mechRoot);
  const mechTr = validation.auditTransforms(mechRoot);
  const convPerItem = convHistory[0].map((_, idx) => convHistory.map((row) => row[idx]));
  let convViol = 0;
  for (const series of convPerItem) {
    const cRep = validation.auditConveyorContinuity(series, {
      maxJumpMeters: 0.04,
      voidZones: conv.userData.api.getVoidZones(),
    });
    convViol += cRep.violations.length;
  }
  check(
    mechEntries.length === 7 && mechMan.ok && mechTr.ok && convViol === 0 && Boolean(chute.userData?.api?.getVoidZones),
    'all 7 MECHANISMS_CATALOG assemblies are watertight with 0 open-air conveyor pops',
    `mechanisms=${mechEntries.length}, solids=${mechMan.solids}, convViol=${convViol}`,
  );

  // 11c. Expanded organic human movements & 4 extended idle presets
  const fig = characters.createFigure(Kv2, new T.Group(), { name: 'V2Fig', height: 1.72 });
  const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const gaze = characters.poseTurnHeadGaze(fig, base, { target: [0.8, 1.4, 1.2], weight: 1 });
  const insp = characters.poseInspectObject(fig, base, { target: [0.25, 1.18, 0.48], t: 1.5 });
  const pond = characters.posePonderChin(fig, base, { hand: 0, supportY: null, weight: 1, t: 1.0 });
  const expl = characters.poseGestureExplain(fig, base, { t: 1.2, duration: 2.6, hand: 0 });
  const lean = characters.poseLeanRail(fig, base, { railPos: [0, 1.0, 0.42], railY: 1.0, weight: 1 });
  const extNames = Object.keys(characters.EXTENDED_IDLE_PRESETS || {});
  const extIdle = characters.evalIdleProfile('standing_atelier_watch', 2.5, { seed: 'V2Fig' });
  fig.applyPose(gaze);
  fig.applyPose(insp);
  fig.applyPose(pond);
  fig.applyPose(expl);
  fig.applyPose(lean);
  check(
    extNames.length === 4 &&
      Number.isFinite(extIdle.shoulderBreath) &&
      typeof characters.planPaceLoop === 'function' &&
      typeof characters.poseOpenCloseBook === 'function' &&
      validation.auditTransforms(fig.root).ok,
    'all 7 new organic human movements and 4 extended idle profiles evaluate cleanly',
    `extIdles=${extNames.length}, shoulderBreath=${extIdle.shoulderBreath.toFixed(5)}`,
  );

  for (const period of [4, 8, 15]) {
    const at = period - .5;
    const turns = [{ at, speaker: 0, reply: { after: .75, weight: .6 } }];
    const [call, reply] = characters.createExchange(turns, { loopPeriod: period, rise: .25, hold: .5, fall: .25 });
    const both = characters.createReactionTrack([{ at }, { at }], {
      loopPeriod: period, weight: .5, rise: .25, hold: .5, fall: .25,
    });
    check(
      call(at) === 0 && call(0) === 1 && reply(0) === 0 && reply(.5) === .6 &&
      both(period) === .75 && both(-period) === .75 && call(period) === call(0),
      'partner timing, overlap and loop parity at ' + period + ' seconds',
    );
  }
  let rejected = 0;
  for (const cue of [{ at: NaN }, { at: 0, fall: 0 }, { at: 0, weight: 2 }]) {
    try { characters.createReactionTrack([cue]); } catch (error) {
      if (error instanceof RangeError) rejected++;
    }
  }
  check(rejected === 3, 'invalid event timing and reaction strengths rejected');

  const stage = fig.root.parent;
  stage.rotation.y = .61;
  stage.position.set(1.13, .21, -.35);
  const heldProp = new T.Group();
  const handle = new T.Group();
  const grip = new T.Group();
  stage.add(heldProp);
  heldProp.add(handle);
  handle.add(grip);
  handle.position.set(.035, -.08, .06);
  grip.position.set(.017, .04, -.012);
  for (const [hand, scale] of [[0, .75], [1, 1], [0, 1.35]]) {
    const attach = characters.createGripBinding(fig, hand, heldProp, grip);
    heldProp.scale.set(scale, 1.25 * scale, .9 * scale);
    handle.rotation.x = scale;
    fig.applyPose(base);
    attach(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), scale));
    const error = fig.stagePoint(grip).distanceTo(fig.state.hands[hand].grasp);
    check(error < 1e-8, 'nested prop grip follows solved hand at scale ' + scale, mm(error));
  }
  let wrongGrip = false;
  try { characters.createGripBinding(fig, 0, heldProp, stage); } catch { wrongGrip = true; }
  check(wrongGrip, 'refuse a grip outside the prop hierarchy');

  for (const [height, yaw] of [[1.52, 0], [1.72, .7], [1.91, -1.9]]) {
    const model = characters.createFigure(Kv2, new T.Group(), { height, armPosture: 'relaxed' });
    const placement = { x: .24, z: -.7, yaw };
    const pose = model.restPose(placement);
    const turn = { startPos: [0, 0, 0], startYaw: yaw, walkYaw: yaw, endYaw: yaw,
      walkDist: 1.3, walkDuration: 2, turn1Duration: 0, turn2Duration: 0 };
    let valid = true;
    for (const [forward, lift] of [[.06, -.12], [.20, .04], [.36, .04]]) {
      for (const [i, hand] of pose.hands.entries()) {
        hand.pos = characters.rootPoint(placement, (i ? .19 : -.19) * model.scale,
          model.dims.hipStand + lift * model.scale, forward * model.scale);
      }
      model.applyPose(pose);
      for (const hand of model.state.hands) {
        valid &&= hand.shoulder.y - hand.elbow.y > .18 * model.scale && hand.residual < 1e-5;
      }
    }
    const moving = characters.poseTurnWalkTurn(model, turn, 2 - 1e-5);
    const still = characters.poseTurnWalkTurn(model, turn, 2 + 1e-5);
    valid &&= Math.abs(moving.hands[0].swivel - still.hands[0].swivel) < .001;
    check(valid, 'relaxed reach keeps elbows down and preserves swivel after walking at height ' + height);
  }

  for (const count of [1, 6, 18]) {
    const plume = library.createVaporPlume(Kv2, stage, { count, lifetime: 2 });
    const { setAge } = plume.userData.api;
    const snapshot = () => plume.children.map(sprite => [
      ...sprite.position.toArray(), sprite.material.opacity, sprite.scale.x, sprite.visible,
    ]);
    setAge(1);
    const active = JSON.stringify(snapshot());
    const visible = plume.children.some(sprite => sprite.material.opacity > 0);
    setAge(plume.userData.info.duration);
    const expired = JSON.stringify(snapshot());
    setAge(-1);
    const cold = plume.children.every(sprite => !sprite.visible) && expired === JSON.stringify(snapshot());
    setAge(1);
    check(visible && cold && active === JSON.stringify(snapshot()), 'vapour onset, decay and seek parity at count ' + count);
  }
  let badPlume = false;
  try { library.createVaporPlume(Kv2, stage, { lifetime: 0 }); } catch { badPlume = true; }
  check(badPlume, 'reject zero plume lifetime');

  for (const [height, yaw, angle] of [[1.55,-1,.9], [1.72,.1,-1.65], [1.89,2.8,2.92]]) {
    const actor = characters.createFigure(Kv2, new T.Group(), {height, armPosture:'relaxed'});
    const seat = { x: .31, y: .451, z: -.22, yaw };
    const up = u => characters.poseChairTransfer(actor, {seat, u});
    const down = u => characters.poseChairTransfer(actor, {seat, u, direction:'sit'});
    const stand = up(1);
    const turn = u => characters.poseStepTurn(actor, {root:stand.root, endYaw:yaw+angle, u, steps:5});
    const first = up(0);
    let stable = true;
    let high = first.hips.dy;
    let low = stand.hips.dy;
    let last = turn(0);
    for (let frame = 0; frame <= 120; frame++) {
      const u = frame / 120;
      const rise = up(u), sit = down(u), pivot = turn(u);
      stable &&= rise.hips.dy >= high && sit.hips.dy <= low;
      high = rise.hips.dy;
      low = sit.hips.dy;
      for (const pose of [rise,sit,pivot]) {
        actor.applyPose(pose);
        stable &&= actor.state.feet.every((foot,i) => Math.abs(foot.soleY-pose.feet[i].pos[1]) < .001);
      }
      stable &&= pivot.feet.some(foot => foot.planted);
      for (let i=0;i<2;i++) {
        stable &&= rise.feet[i].pos.every((v,k) => v === first.feet[i].pos[k] && v === sit.feet[i].pos[k]);
        if (pivot.feet[i].planted && last.feet[i].planted) {
          stable &&= pivot.feet[i].pos.every((v,k) => Math.abs(v-last.feet[i].pos[k]) < 1e-7);
        }
      }
      last = pivot;
    }
    const walk = characters.planWalk(actor, {
      waypoints: [[0,0], [.24,.67], [.84,.91]], startFrame: 0, endFrame: 180,
      pad: .07, lift: .036, settleSeconds: .15, stride: .28, cruise: .12,
    });
    let lastHip = null;
    let lastDelta = null;
    for (let frame = 0; frame <= 180; frame++) {
      const walking = walk.pose(frame);
      actor.applyPose(walking);
      stable &&= actor.state.feet.every((foot, i) => Math.abs(foot.soleY-walking.feet[i].pos[1]) < .001);
      if (lastHip != null) {
        const delta = walking.hips.dy - lastHip;
        if (lastDelta != null) stable &&= Math.abs(delta-lastDelta) * 3600 < 6;
        lastDelta = delta;
      }
      lastHip = walking.hips.dy;
    }
    const sample = walk.pose(60);
    walk.pose(84);
    stable &&= JSON.stringify(sample) === JSON.stringify(walk.pose(60));
    check(stable && stand.root.x === down(0).root.x && first.root.z === down(1).root.z,
      'continuous seated transfers and pinned turning steps at height ' + height);
  }
  let badTurn = false;
  try { characters.poseStepTurn(fig,{root:base.root,endYaw:1,steps:1,u:.5}); }
  catch (error) { badTurn = error instanceof RangeError; }
  check(badTurn, 'reject turns without alternating support');

  // 11d. Anti-flicker outline constant + auditTemporalFlicker validator
  const mkFrame = (v) => ({ data: new Uint8Array(16 * 16 * 3).fill(v), width: 16, height: 16, channels: 3 });
  const stableRep = validation.auditTemporalFlicker([mkFrame(40), mkFrame(41), mkFrame(42)]);
  const strobeRep = validation.auditTemporalFlicker([mkFrame(20), mkFrame(90), mkFrame(20)]);
  check(
    core.INK_CONTOUR === 0.24 &&
      core.FINISH_FRAGMENT.includes('depBilinear') &&
      stableRep.ok &&
      !strobeRep.ok &&
      strobeRep.maxD2 === 140,
    'anti-flicker bilinear outline shader and auditTemporalFlicker gate pass/fail accurately',
    `INK_CONTOUR=${core.INK_CONTOUR}, stableD2=${stableRep.maxD2}, strobeD2=${strobeRep.maxD2}`,
  );

  // 11e. C2-continuous intra-world camera transitions (crane, track, cut)
  const camA = { target: [-3.0, 0.96, -0.35], azimuth: 32, elevation: 20, halfHeight: 1.82, shiftX: 0, ccMatte: 0 };
  const camB = { target: [-2.75, 1.04, -0.35], azimuth: 35, elevation: 22, halfHeight: 2.35, shiftX: 0, ccMatte: 0 };
  const camC = { target: [1.8, 1.02, -0.38], azimuth: 24, elevation: 19, halfHeight: 2.32, shiftX: -1.15, ccMatte: 0 };
  const craneShots = [
    { type: 'establishing', start: 0, end: 600, from: camA, to: camA, transitionOut: 'crane' },
    { type: 'lateral_track', start: 600, end: 1200, from: camB, to: camB, transitionOut: 'track' },
    { type: 'macro_push', start: 1200, end: 1800, from: camC, to: camC },
  ];
  const cutShots = [
    { type: 'establishing', start: 0, end: 600, from: camA, to: camA },
    { type: 'lateral_track', start: 600, end: 1200, from: camB, to: camB },
  ];
  const cBeforeCrane = core.evaluateShots(craneShots, 599);
  const cAtCrane = core.evaluateShots(craneShots, 600);
  const cMidTrack = core.evaluateShots(craneShots, 1290);
  const cAtCut = core.evaluateShots(cutShots, 600);
  const craneJump = Math.hypot(
    cAtCrane.target[0] - cBeforeCrane.target[0],
    cAtCrane.target[1] - cBeforeCrane.target[1],
    cAtCrane.target[2] - cBeforeCrane.target[2],
  );
  const trackArcLifted = cMidTrack.halfHeight > Math.max(camB.halfHeight, camC.halfHeight);
  const cutPreserved = Math.abs(cAtCut.halfHeight - camB.halfHeight) < 1e-6;
  check(
    craneJump < 1e-6 && trackArcLifted && cutPreserved,
    'C2-continuous camera bridges eliminate intra-world cuts while preserving explicit cut compatibility',
    `craneJump=${craneJump.toFixed(6)}, midTrackHH=${cMidTrack.halfHeight.toFixed(3)}, cutPreserved=${cutPreserved}`,
  );
}

if (skippedNested.length > 0) {
  console.log(`\n${skippedNested.length} nested suite(s) skipped here (run on their own)`);
}
console.log(`\n${checks} checks, ${failures} failed`);
console.log(failures ? 'NENGINE LIBRARY INTEGRITY TEST FAILED' : 'NENGINE LIBRARY INTEGRITY TEST PASSED');
process.exit(failures ? 1 : 0);
