#!/usr/bin/env node
/**
 * NEngine Film Steps Suite: encodeFilm, muxFilm, capture gates, record/pin, drift, routes & theme loading.
 *
 * No browser required. Synthesizes 30-frame video and 24-bit WAV fixtures with ffmpeg across three
 * sizes and frame rates (including one upright orientation). If ffmpeg is missing, runs the pure-JS
 * checks, prints `SKIPPED: ffmpeg not found`, and exits 0 (or 1 when `NENGINE_NEEDS_FFMPEG=1`).
 *
 * Run: node tests/test_film_steps.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildCaptureRecord,
  captureSharded,
  checkCapturePin,
  computeCaptureManifest,
  encodeSceneUrlPath,
  finalizeCapturedFilm,
  formatConcatLine,
  frameRatesMatch,
  loadGateModule,
  resolveThemeOption,
  resolveThreePackageRoot,
  runCaptureGates,
  verifyCaptureInputsUnchanged,
  verifyVideo,
  writeCaptureRecord,
} from '../src/capture/capture_sharded.mjs';
import { encodeFilm, muxFilm, stageForTransfer, verifyMuxedAudioDuration } from '../src/capture/film_steps.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const TOOL_TEXT_RE = /x264|Lavf|Lavc|Chrome/;

const CONDITIONS = [
  { name: 'landscape_60', width: 320, height: 180, fps: 60, frames: 30 },
  { name: 'upright_30', width: 240, height: 320, fps: 30, frames: 30 },
  { name: 'sd_24', width: 320, height: 240, fps: 24, frames: 30 },
];

let passed = 0;
const ok = (value, message) => {
  assert.ok(value, message);
  passed++;
};
const eq = (actual, expected, message) => {
  assert.equal(actual, expected, message);
  passed++;
};
const near = (a, b, tol, message) => {
  assert.ok(Math.abs(a - b) <= tol, `${message}: ${a} against ${b} (tol ${tol})`);
  passed++;
};
const rejects = async (fn, match, message) => {
  await assert.rejects(fn, match, message);
  passed++;
};

function hasFfmpegAndLibx264() {
  const ff = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  if (ff.error || ff.status !== 0) return false;
  const fp = spawnSync('ffprobe', ['-version'], { encoding: 'utf8' });
  if (fp.error || fp.status !== 0) return false;
  return /\blibx264\b/.test(ff.stdout || '');
}

function ffprobeJson(file, extraArgs = []) {
  const raw = execFileSync(
    'ffprobe',
    ['-v', 'error', ...extraArgs, '-of', 'json', file],
    { encoding: 'utf8' },
  );
  return JSON.parse(raw);
}

function videoPacketMd5(file) {
  const buf = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-map', '0:v', '-c', 'copy', '-bsf:v', 'h264_mp4toannexb', '-f', 'h264', '-'],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return createHash('md5').update(buf).digest('hex');
}

function findToolTextMatches(file) {
  const raw = fs.readFileSync(file).toString('latin1');
  const m = raw.match(new RegExp(TOOL_TEXT_RE.source, 'g'));
  return m || [];
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function envWithPath(newPath) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.toUpperCase() === 'PATH') continue;
    env[k] = v;
  }
  env.PATH = newPath;
  return env;
}

function hasProcessMatching(needle) {
  if (process.platform === 'win32') {
    const ps = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf([System.Environment]::GetEnvironmentVariable('NENGINE_PROC_NEEDLE'), [System.StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count",
      ],
      {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
        env: { ...process.env, NENGINE_PROC_NEEDLE: needle },
      },
    );
    if (!ps.error && ps.status === 0) {
      return Number((ps.stdout || '').trim()) > 0;
    }
    const tl = spawnSync('tasklist', ['/FI', 'IMAGENAME eq ffmpeg.exe', '/NH'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    });
    if (!tl.error && tl.status === 0) {
      return /ffmpeg\.exe/i.test(tl.stdout || '');
    }
    return false;
  }
  const pg = spawnSync('pgrep', ['-f', needle], { encoding: 'utf8' });
  return pg.status === 0 && Boolean((pg.stdout || '').trim());
}

function findMp4BoxOffsets(file) {
  const buf = fs.readFileSync(file);
  const offsets = {};
  let pos = 0;
  while (pos + 8 <= buf.length) {
    let size = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    if (!(type in offsets)) offsets[type] = pos;
    if (size === 1) {
      if (pos + 16 > buf.length) break;
      size = Number(buf.readBigUInt64BE(pos + 8));
    } else if (size === 0) {
      break;
    }
    if (size < 8) break;
    pos += size;
  }
  return offsets;
}

// ---------------------------------------------------------------------------
// 1. Routes: capture.html import map covers every package.json export
// ---------------------------------------------------------------------------
function testRoutes() {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const htmlPath = path.join(REPO_ROOT, 'src/capture/capture.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const mapMatch = html.match(/<script\s+type="importmap">\s*([\s\S]*?)\s*<\/script>/);
  ok(Boolean(mapMatch), 'capture.html contains an importmap');
  const importMap = JSON.parse(mapMatch[1]);
  const imports = importMap.imports || {};
  const captureDir = path.dirname(htmlPath);

  const exportEntries = Object.entries(pkg.exports);
  ok(exportEntries.length >= 15, `package.json exposes at least 15 routes (got ${exportEntries.length})`);

  for (const [subpath, target] of exportEntries) {
    const spec = subpath === '.' ? 'nengine' : `nengine/${subpath.slice(2)}`;
    const mapped = imports[spec];
    ok(typeof mapped === 'string' && mapped.length > 0, `capture.html maps route "${spec}"`);
    const resolvedFromHtml = path.resolve(captureDir, mapped);
    const resolvedFromPkg = path.resolve(REPO_ROOT, target);
    eq(resolvedFromHtml, resolvedFromPkg, `route "${spec}" points to package.json target ${target}`);
    ok(fs.existsSync(resolvedFromHtml), `target of route "${spec}" exists on disk`);
  }
}

// ---------------------------------------------------------------------------
// 2. Gates helper (no browser)
// ---------------------------------------------------------------------------
async function testGates() {
  // Empty / absent gates: no-op
  const empty1 = await runCaptureGates(null, { scene: 'a.js', start: 0, end: 24, fps: 60, width: 320, height: 180, theme: 'night_study' });
  eq(empty1.length, 0, 'null gates returns empty report list');
  const empty2 = await runCaptureGates([], { scene: 'a.js', start: 0, end: 24, fps: 60, width: 320, height: 180, theme: 'night_study' });
  eq(empty2.length, 0, 'empty gates returns empty report list');

  // Passing gates in order, receiving exact context (video omits frames; stills includes frames)
  const seen = [];
  const videoCtx = { scene: 'fixtures/scene.js', start: 0, end: 24, fps: 60, width: 480, height: 360, theme: 'night_study' };
  const passReports = await runCaptureGates(
    [
      {
        name: 'first',
        async run(ctx) {
          seen.push({ gate: 'first', ctx });
          return { ok: true, checked: { frames: 24 }, violations: [] };
        },
      },
      {
        name: 'second',
        run(ctx) {
          seen.push({ gate: 'second', ctx });
          return { ok: true, checked: 24, violations: [] };
        },
      },
    ],
    videoCtx,
  );
  eq(passReports.length, 2, 'two passing gates return two reports');
  eq(seen.map((s) => s.gate).join(','), 'first,second', 'gates run in order');
  eq(seen[0].ctx.end, 24, 'video gate receives end');
  eq(seen[0].ctx.frames, undefined, 'video gate has no frames array');
  ok(passReports.every((r) => r.ok === true), 'passing gate reports mark ok: true');

  const stillsSeen = [];
  await runCaptureGates(
    [
      {
        name: 'stills_gate',
        run(ctx) {
          stillsSeen.push(ctx);
          return { ok: true, checked: { frames: ctx.frames.length }, violations: [] };
        },
      },
    ],
    { scene: 'fixtures/scene.js', frames: [0, 12], fps: 60, width: 480, height: 360, theme: 'night_study' },
  );
  eq(stillsSeen[0].frames.join(','), '0,12', 'stills gate receives frames array');

  // Failing gate with > 5 findings: CAPTURE_REFUSED, reports attached, message names first 5 only
  const sevenFindings = Array.from({ length: 7 }, (_, i) => ({
    code: `BODY_HIT_${i + 1}`,
    frame: 10 + i,
    message: `overlap number ${i + 1}`,
  }));
  let failErr = null;
  try {
    await runCaptureGates(
      [{ name: 'bodies', run: () => ({ ok: false, checked: { frames: 24 }, violations: sevenFindings }) }],
      videoCtx,
    );
  } catch (err) {
    failErr = err;
  }
  ok(Boolean(failErr), 'failing gate throws');
  eq(failErr.code, 'CAPTURE_REFUSED', 'failing gate error code is CAPTURE_REFUSED');
  eq(failErr.reports.length, 1, 'failing gate attaches reports');
  eq(failErr.reports[0].ok, false, 'failed report has ok: false');
  for (let i = 1; i <= 5; i++) {
    ok(
      failErr.message.includes('bodies') &&
        failErr.message.includes(`BODY_HIT_${i}`) &&
        failErr.message.includes(String(9 + i)) &&
        failErr.message.includes(`overlap number ${i}`),
      `error message names gate, code, frame, and message of finding #${i}`,
    );
  }
  ok(!failErr.message.includes('BODY_HIT_6') && !failErr.message.includes('BODY_HIT_7'), 'error message lists only the first five findings');

  // No checked / zero / non-numeric checked -> refused (including a partial zero count not in mayBeZero)
  for (const badChecked of [
    undefined,
    null,
    0,
    {},
    { frames: 0, hands: 0 },
    { frames: 24, hands: 0 },
    { frames: 24, hands: -1 },
    { frames: 24, hands: '0' },
    { frames: 24, hands: null },
    { frames: 24, hands: NaN },
  ]) {
    let err = null;
    try {
      await runCaptureGates(
        [{ name: 'blind', run: () => ({ ok: true, checked: badChecked, violations: [] }) }],
        videoCtx,
      );
    } catch (e) {
      err = e;
    }
    ok(Boolean(err) && err.code === 'CAPTURE_REFUSED', `gate with checked=${JSON.stringify(badChecked)} is refused`);
    eq(err.reports[0].ok, false, `blind gate report marked ok: false for checked=${JSON.stringify(badChecked)}`);
  }

  // Zero count explicitly listed in report.mayBeZero passes when another count is above zero; all-zero still fails
  const mayZeroPass = await runCaptureGates(
    [{ name: 'tallies', run: () => ({ ok: true, checked: { frames: 24, rays: 0, changes: 0 }, mayBeZero: ['rays', 'changes'], violations: [] }) }],
    videoCtx,
  );
  eq(mayZeroPass.length, 1, 'gate with zero counts listed in mayBeZero passes');
  eq(mayZeroPass[0].ok, true, 'mayBeZero gate report has ok: true');

  let allZeroMayErr = null;
  try {
    await runCaptureGates(
      [{ name: 'all_zero', run: () => ({ ok: true, checked: { rays: 0, changes: 0 }, mayBeZero: ['rays', 'changes'], violations: [] }) }],
      videoCtx,
    );
  } catch (e) {
    allZeroMayErr = e;
  }
  eq(allZeroMayErr?.code, 'CAPTURE_REFUSED', 'gate with all counts zero is refused even when every key is in mayBeZero');

  // Throwing gate -> refused with CAPTURE_REFUSED and remaining gates still run
  let ranAfterThrow = false;
  let throwErr = null;
  try {
    await runCaptureGates(
      [
        {
          name: 'crasher',
          run() {
            throw new Error('gate crashed mid-check');
          },
        },
        {
          name: 'survivor',
          run() {
            ranAfterThrow = true;
            return { ok: true, checked: { frames: 12 }, violations: [] };
          },
        },
      ],
      videoCtx,
    );
  } catch (err) {
    throwErr = err;
  }
  ok(ranAfterThrow, 'subsequent gate still runs when an earlier gate throws');
  eq(throwErr?.code, 'CAPTURE_REFUSED', 'throwing gate throws CAPTURE_REFUSED');
  eq(throwErr?.reports?.length, 2, 'throwing gate includes all reports');
  ok(throwErr.message.includes('crasher') && throwErr.message.includes('gate crashed mid-check'), 'throwing gate error names gate and message');

  // Two gates: first passes, second fails -> both run, throws CAPTURE_REFUSED
  const order = [];
  let secondErr = null;
  try {
    await runCaptureGates(
      [
        {
          name: 'clean',
          run() {
            order.push('clean');
            return { ok: true, checked: { frames: 24 }, violations: [] };
          },
        },
        {
          name: 'strict',
          run() {
            order.push('strict');
            return {
              ok: false,
              checked: { frames: 24 },
              violations: [{ code: 'ARM_CROSS', frame: 7, message: 'arm passed through ribs' }],
            };
          },
        },
      ],
      videoCtx,
    );
  } catch (err) {
    secondErr = err;
  }
  eq(order.join(','), 'clean,strict', 'both gates ran in order when second fails');
  eq(secondErr?.code, 'CAPTURE_REFUSED', 'second failing gate throws CAPTURE_REFUSED');
  eq(secondErr?.reports?.length, 2, 'reports contains both passing and failing gates');
  eq(secondErr?.reports[0].ok, true, 'first report is ok: true');
  eq(secondErr?.reports[1].ok, false, 'second report is ok: false');
  ok(secondErr.message.includes('strict') && secondErr.message.includes('ARM_CROSS') && secondErr.message.includes('7'), 'message names failing second gate details');

  // Contradictory gate: ok: true with non-empty violations (or faults) MUST still refuse (#7)
  let sneakyErr = null;
  try {
    await runCaptureGates(
      [
        {
          name: 'contradictory',
          run: () => ({
            ok: true,
            checked: { frames: 24 },
            violations: [{ code: 'SNEAKY', frame: 3, message: 'hidden fault' }],
          }),
        },
      ],
      videoCtx,
    );
  } catch (err) {
    sneakyErr = err;
  }
  eq(sneakyErr?.code, 'CAPTURE_REFUSED', 'gate with ok: true and non-empty violations is refused');
  eq(sneakyErr?.reports?.[0]?.ok, false, 'contradictory gate report marked ok: false');
  ok(
    Boolean(sneakyErr) &&
      sneakyErr.message.includes('contradictory') &&
      sneakyErr.message.includes('SNEAKY') &&
      sneakyErr.message.includes('3') &&
      sneakyErr.message.includes('hidden fault'),
    'contradictory gate refusal names gate, code, frame, and message',
  );

  let sneakyFaultErr = null;
  try {
    await runCaptureGates(
      [
        {
          name: 'faults_gate',
          run: () => ({
            ok: true,
            checked: 24,
            faults: [{ code: 'SNEAKY_FAULT', frame: 4, message: 'hidden fault list' }],
          }),
        },
      ],
      videoCtx,
    );
  } catch (err) {
    sneakyFaultErr = err;
  }
  eq(sneakyFaultErr?.code, 'CAPTURE_REFUSED', 'gate with ok: true and non-empty faults is refused');

  // Scene URL encoding preserves #, ?, and % in folder and file names (#7)
  const trickyRel = path.join('dir #1 ?a %50', 's #2 ?b=1 100%.js');
  const encodedSceneUrl = encodeSceneUrlPath('scene', trickyRel);
  ok(!encodedSceneUrl.includes('#') && !encodedSceneUrl.includes('?'), 'encoded scene URL has no raw # or ?');
  const parsedUrl = new URL(`http://127.0.0.1/tok/${encodedSceneUrl}`);
  eq(
    decodeURIComponent(parsedUrl.pathname.slice('/tok/'.length)),
    'scene/dir #1 ?a %50/s #2 ?b=1 100%.js',
    'encoded scene URL round-trips #, ?, and % through URL parsing',
  );

  // Fractional frame rate matching (#4)
  ok(frameRatesMatch('30000/1001', 29.97), '30000/1001 matches 29.97');
  ok(frameRatesMatch('2997/100', 30000 / 1001), '2997/100 matches 30000/1001');
  ok(frameRatesMatch('30000/1001', '29.97'), '30000/1001 matches "29.97"');
  ok(frameRatesMatch('24000/1001', 23.976), '24000/1001 matches 23.976');
  ok(frameRatesMatch('23976/1000', 24000 / 1001), '23976/1000 matches 24000/1001');
  ok(!frameRatesMatch('30/1', 29.97), '30/1 does not match 29.97');
  ok(!frameRatesMatch('30000/1001', 30), '30000/1001 does not match 30');
  ok(!frameRatesMatch('24/1', 23.976), '24/1 does not match 23.976');
  ok(!frameRatesMatch('24000/1001', 24), '24000/1001 does not match 24');
}

// ---------------------------------------------------------------------------
// 3. Record, pin, mid-capture drift & theme module resolution (no browser)
// ---------------------------------------------------------------------------
async function testRecordPinDriftAndTheme() {
  const dir = makeTempDir('nengine-b3-pin-');
  try {
    const engineSrc = path.join(dir, 'engine_src');
    const threeDir = path.join(dir, 'fake_three');
    const sceneDir = path.join(dir, 'scene');
    const outDir = path.join(dir, 'out');
    fs.mkdirSync(path.join(threeDir, 'build'), { recursive: true });
    fs.mkdirSync(engineSrc, { recursive: true });
    fs.mkdirSync(sceneDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });

    const engineFile = path.join(engineSrc, 'mod.js');
    fs.writeFileSync(engineFile, 'export const VERSION = 1;\n');
    fs.writeFileSync(path.join(threeDir, 'package.json'), '{"name":"three","version":"0.187.0"}\n');
    fs.writeFileSync(path.join(threeDir, 'build', 'three.module.js'), 'export const REVISION = "187";\n');

    const helperFile = path.join(sceneDir, 'helper.js');
    fs.writeFileSync(helperFile, 'export const SCALE = 1;\n');
    const sceneFile = path.join(sceneDir, 'demo_scene.js');
    fs.writeFileSync(sceneFile, "import { SCALE } from './helper.js';\nexport function createScene() { return { SCALE }; }\n");

    const filmFile = path.join(outDir, 'demo.mp4');
    const soundFile = path.join(outDir, 'mix.wav');
    fs.writeFileSync(filmFile, 'FAKE-FILM-BYTES');
    fs.writeFileSync(soundFile, 'FAKE-SOUND-BYTES');

    const manifest = computeCaptureManifest({
      sceneAbs: sceneFile,
      nengineSrcDir: engineSrc,
      threeRoot: threeDir,
      width: 320,
      height: 180,
      fps: 60,
      samples: 1,
      gopFrames: 120,
      startFrame: 0,
      endFrame: 24,
      extraArgs: { theme: 'night_study' },
    });

    const recordObj = buildCaptureRecord({
      sceneAbs: sceneFile,
      outPath: filmFile,
      audioPath: soundFile,
      manifest,
      gateReports: [{ name: 'bodies', ok: true, checked: { frames: 24 } }],
    });
    const recordPath = writeCaptureRecord(path.join(outDir, 'film.json'), recordObj);
    const rawJson = fs.readFileSync(recordPath, 'utf8');
    const parsed = JSON.parse(rawJson);

    eq(parsed.film.name, 'demo.mp4', 'record stores film filename only');
    eq(parsed.sound.name, 'mix.wav', 'record stores sound filename only');
    eq(parsed.scene, 'demo_scene.js', 'record stores scene filename only');
    eq(parsed.film.sha256.length, 64, 'record stores 64-hex film SHA-256');
    eq(parsed.sound.sha256.length, 64, 'record stores 64-hex sound SHA-256');
    eq(parsed.manifest.manifestHash, manifest.manifestHash, 'record stores computed manifest');
    eq(parsed.gates.length, 1, 'record stores gate summary');
    eq(parsed.gates[0].name, 'bodies', 'record gate keeps name');
    eq(parsed.gates[0].ok, true, 'record gate keeps ok');
    eq(parsed.gates[0].checked.frames, 24, 'record gate keeps checked');
    ok(!rawJson.includes(dir) && !rawJson.includes(os.tmpdir()) && !rawJson.includes(os.homedir()), 'record contains no folders or user paths');
    ok(!/20\d\d-\d\d-\d\d/.test(rawJson) && !/timestamp|date/i.test(rawJson), 'record contains no dates or timestamps');

    // Pin passes on unchanged engine and three
    const pinOk = checkCapturePin(recordPath, { nengineSrcDir: engineSrc, threeRoot: threeDir });
    ok(pinOk.ok, 'pin passes on unchanged temporary engine and three');

    // Mid-capture drift passes when unchanged
    const unchanged = verifyCaptureInputsUnchanged({
      sceneAbs: sceneFile,
      nengineSrcDir: engineSrc,
      threeRoot: threeDir,
      expected: manifest,
    });
    ok(unchanged.ok, 'mid-capture hash check passes when nothing changed');

    // Change one byte in temporary engine copy -> pin refuses with CAPTURE_REFUSED
    fs.writeFileSync(engineFile, 'export const VERSION = 2;\n');
    let pinErr = null;
    try {
      checkCapturePin(recordPath, { nengineSrcDir: engineSrc, threeRoot: threeDir });
    } catch (err) {
      pinErr = err;
    }
    eq(pinErr?.code, 'CAPTURE_REFUSED', 'pin refuses with CAPTURE_REFUSED after 1-byte engine edit');
    ok(pinErr.message.includes('NEngineSrcHash'), 'pin error names NEngineSrcHash');

    // Mid-capture drift catches engine change
    let driftEngineErr = null;
    try {
      verifyCaptureInputsUnchanged({ sceneAbs: sceneFile, nengineSrcDir: engineSrc, threeRoot: threeDir, expected: manifest });
    } catch (err) {
      driftEngineErr = err;
    }
    ok(Boolean(driftEngineErr) && driftEngineErr.message.includes('engine'), 'mid-capture check names engine change');

    // Restore engine, mutate 1 byte in three -> pin refuses & mid-capture check catches three
    fs.writeFileSync(engineFile, 'export const VERSION = 1;\n');
    fs.writeFileSync(path.join(threeDir, 'build', 'three.module.js'), 'export const REVISION = "188";\n');
    let pinThreeErr = null;
    try {
      checkCapturePin(recordPath, { nengineSrcDir: engineSrc, threeRoot: threeDir });
    } catch (err) {
      pinThreeErr = err;
    }
    eq(pinThreeErr?.code, 'CAPTURE_REFUSED', 'pin refuses with CAPTURE_REFUSED after 1-byte three edit');
    ok(pinThreeErr.message.includes('threePackageHash'), 'pin error names threePackageHash');

    let driftThreeErr = null;
    try {
      verifyCaptureInputsUnchanged({ sceneAbs: sceneFile, nengineSrcDir: engineSrc, threeRoot: threeDir, expected: manifest });
    } catch (err) {
      driftThreeErr = err;
    }
    ok(Boolean(driftThreeErr) && driftThreeErr.message.includes('three'), 'mid-capture check names three change');

    // Restore three, mutate 1 byte in imported helper (WITHOUT touching entry scene) -> M8 sceneGraphHash drift
    fs.writeFileSync(path.join(threeDir, 'build', 'three.module.js'), 'export const REVISION = "187";\n');
    fs.writeFileSync(helperFile, 'export const SCALE = 2;\n');
    let driftHelperErr = null;
    try {
      verifyCaptureInputsUnchanged({ sceneAbs: sceneFile, nengineSrcDir: engineSrc, threeRoot: threeDir, expected: manifest });
    } catch (err) {
      driftHelperErr = err;
    }
    ok(Boolean(driftHelperErr) && driftHelperErr.message.includes('scene'), 'mid-capture check names scene change when only imported helper changes (M8)');

    // Restore helper, mutate 1 byte in entry scene -> mid-capture check catches scene
    fs.writeFileSync(helperFile, 'export const SCALE = 1;\n');
    fs.writeFileSync(sceneFile, "import { SCALE } from './helper.js';\nexport function createScene() { return { SCALE, v: 2 }; }\n");
    let driftSceneErr = null;
    try {
      verifyCaptureInputsUnchanged({ sceneAbs: sceneFile, nengineSrcDir: engineSrc, threeRoot: threeDir, expected: manifest });
    } catch (err) {
      driftSceneErr = err;
    }
    ok(Boolean(driftSceneErr) && driftSceneErr.message.includes('scene'), 'mid-capture check names scene change');

    // End-to-end captureSharded refuses mismatched pin BEFORE starting any browser
    let capPinErr = null;
    try {
      await captureSharded({
        scene: sceneFile,
        out: path.join(outDir, 'never_created.mp4'),
        start: 0,
        end: 120,
        width: 320,
        height: 180,
        pin: recordPath,
        threePath: resolveThreePackageRoot(),
      });
    } catch (err) {
      capPinErr = err;
    }
    eq(capPinErr?.code, 'CAPTURE_REFUSED', 'captureSharded refuses mismatched pin before launching browser');
    ok(!fs.existsSync(path.join(outDir, 'never_created.mp4')), 'refused capture creates no output');

    // End-to-end captureSharded refuses failing gate BEFORE launching browser
    let capGateErr = null;
    try {
      await captureSharded({
        scene: sceneFile,
        out: path.join(outDir, 'never_created_gate.mp4'),
        start: 0,
        end: 120,
        width: 320,
        height: 180,
        gates: [
          {
            name: 'pre_check',
            run: () => ({
              ok: false,
              checked: { frames: 120 },
              violations: [{ code: 'BAD_POSE', frame: 5, message: 'planted pose fault' }],
            }),
          },
        ],
        threePath: resolveThreePackageRoot(),
      });
    } catch (err) {
      capGateErr = err;
    }
    eq(capGateErr?.code, 'CAPTURE_REFUSED', 'captureSharded refuses failing gate before launching browser');
    ok(!fs.existsSync(path.join(outDir, 'never_created_gate.mp4')), 'gate-refused capture creates no output');

    // loadGateModule: valid module, missing file, missing default export
    const gateFile = path.join(dir, 'my_gate.mjs');
    fs.writeFileSync(gateFile, 'export default async function run({ start, end }) { return { ok: true, checked: { frames: end - start }, violations: [] }; }\n');
    const loadedGate = await loadGateModule(gateFile);
    eq(loadedGate.name, 'my_gate', 'loadGateModule uses file stem when default function is named run');
    const loadedRes = await loadedGate.run({ start: 0, end: 24 });
    ok(loadedRes.ok && loadedRes.checked.frames === 24, 'loaded gate executes cleanly');
    await rejects(() => loadGateModule(path.join(dir, 'nope_gate.mjs')), /Missing gate module/i, 'loadGateModule refuses missing file');
    const badGateFile = path.join(dir, 'bad_gate.mjs');
    fs.writeFileSync(badGateFile, 'export const run = () => ({ ok: true });\n');
    await rejects(() => loadGateModule(badGateFile), TypeError, 'loadGateModule refuses module without default export');

    // Theme option resolver: name stays name, module path loads default export
    eq(await resolveThemeOption('night_study'), 'night_study', 'built-in theme name passes through');
    const themeModPath = path.join(dir, 'custom_theme.mjs');
    fs.writeFileSync(themeModPath, "export default { id: 'custom_test', palette: { ground: '#111111', ink: '#EEEEEE' } };\n");
    const loadedTheme = await resolveThemeOption(themeModPath);
    eq(loadedTheme.id, 'custom_test', 'theme module path loads default export');
    await rejects(() => resolveThemeOption(path.join(dir, 'missing_theme.mjs')), /Missing theme module/i, 'missing theme module path throws');
    const badThemeMod = path.join(dir, 'no_default.mjs');
    fs.writeFileSync(badThemeMod, 'export const theme = { id: "x" };\n');
    await rejects(() => resolveThemeOption(badThemeMod), TypeError, 'theme module without default export throws TypeError');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 4. encodeFilm & muxFilm across 3 conditions + planted faults (ffmpeg, no browser)
// ---------------------------------------------------------------------------
async function testEncodeAndMux() {
  const dir = makeTempDir('nengine-b3-ffmpeg-');
  try {
    // 4a. Generate shared 24-bit stereo WAVs (two distinct tones) and one AAC m4a
    const wavA = path.join(dir, 'mix_a.wav');
    const wavB = path.join(dir, 'mix_b.wav');
    const wavShort = path.join(dir, 'mix_short.wav');
    const aacM4a = path.join(dir, 'mix_a.m4a');

    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.5', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', wavA]);
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=2.5', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', wavB]);
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=0.25', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', wavShort]);
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', wavA, '-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', '192k', '-ar', '48000', '-flags:a', '+bitexact', aacM4a]);

    // Planted negative control: raw libx264 WITHOUT SEI strip DOES leak tool text (proves scanner works)
    const rawLeak = path.join(dir, 'raw_leak.mp4');
    execFileSync('ffmpeg', [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=30:duration=0.5',
      '-frames:v', '15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rawLeak,
    ]);
    ok(findToolTextMatches(rawLeak).length > 0, 'negative control: raw libx264 file matches tool-text scanner');

    for (const cond of CONDITIONS) {
      const srcMp4 = path.join(dir, `src_${cond.name}.mp4`);
      const encMp4 = path.join(dir, `enc_${cond.name}.mp4`);
      const muxA = path.join(dir, `muxA_${cond.name}.mp4`);
      const muxB = path.join(dir, `muxB_${cond.name}.mp4`);

      // Build testsrc2 source with dummy audio track (encodeFilm must drop sound with -an)
      execFileSync('ffmpeg', [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', `testsrc2=size=${cond.width}x${cond.height}:rate=${cond.fps}:duration=3`,
        '-f', 'lavfi', '-i', 'sine=frequency=220:duration=3',
        '-frames:v', String(cond.frames), '-shortest',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
        srcMp4,
      ]);

      // encodeFilm (test maxRate + level + gop=10 on upright condition for M5/M7)
      const encOpts = cond.name === 'upright_30'
        ? { crf: 3, preset: 'slow', maxRate: '20M', level: '4.1', gop: 10 }
        : { crf: 3, preset: 'slow', gop: 60 };
      const encRes = await encodeFilm(srcMp4, encMp4, encOpts);

      const expectedSec = cond.frames / cond.fps;
      eq(encRes.out, encMp4, `${cond.name}: encodeFilm returns resolved out path`);
      eq(encRes.frames, cond.frames, `${cond.name}: encodeFilm returns exact frame count`);
      near(encRes.seconds, expectedSec, 0.01, `${cond.name}: encodeFilm duration`);
      eq(encRes.bytes, fs.statSync(encMp4).size, `${cond.name}: encodeFilm bytes match file size`);

      // faststart: moov box precedes mdat box (M6)
      const encBoxes = findMp4BoxOffsets(encMp4);
      ok(
        encBoxes.moov >= 0 && encBoxes.mdat >= 0 && encBoxes.moov < encBoxes.mdat,
        `${cond.name}: encodeFilm writes moov before mdat (faststart)`,
      );

      // Check stream tags & audio stripped
      const streamProbe = ffprobeJson(encMp4, ['-count_frames', '-show_streams']);
      eq(streamProbe.streams.length, 1, `${cond.name}: encodeFilm output has video only (no audio)`);
      const vs = streamProbe.streams[0];
      eq(vs.codec_name, 'h264', `${cond.name}: codec is h264`);
      eq(vs.profile, 'High', `${cond.name}: profile is High`);
      eq(vs.pix_fmt, 'yuv420p', `${cond.name}: pix_fmt is yuv420p`);
      eq(vs.width, cond.width, `${cond.name}: encoded width matches`);
      eq(vs.height, cond.height, `${cond.name}: encoded height matches`);
      eq(Number(vs.nb_read_frames), cond.frames, `${cond.name}: encoded frame count matches`);
      eq(vs.color_primaries, 'bt709', `${cond.name}: stream color_primaries is bt709`);
      eq(vs.color_transfer, 'bt709', `${cond.name}: stream color_transfer is bt709`);
      eq(vs.color_space, 'bt709', `${cond.name}: stream color_space is bt709`);
      eq(vs.color_range, 'tv', `${cond.name}: stream color_range is tv`);

      if (cond.name === 'upright_30') {
        // M5 (-level) and M7 (keyint=gop)
        eq(Number(vs.level), 41, 'upright_30: level 4.1 applied in bitstream');
        const kfProbe = ffprobeJson(encMp4, ['-select_streams', 'v:0', '-show_frames', '-show_entries', 'frame=key_frame']);
        const keyIdx = kfProbe.frames
          .map((fr, idx) => (Number(fr.key_frame) === 1 ? idx : -1))
          .filter((idx) => idx >= 0);
        let maxGap = 0;
        for (let i = 1; i < keyIdx.length; i++) maxGap = Math.max(maxGap, keyIdx[i] - keyIdx[i - 1]);
        ok(keyIdx.length >= 3 && maxGap <= 10, `upright_30: gop=10 produces keyframes <= 10 frames apart (got ${keyIdx.join(',')})`);
      }

      // Check first frame tags
      const frameProbe = ffprobeJson(encMp4, ['-show_frames', '-read_intervals', '%+#1', '-select_streams', 'v:0']);
      const f0 = frameProbe.frames[0];
      eq(f0.color_primaries, 'bt709', `${cond.name}: frame 0 color_primaries is bt709`);
      eq(f0.color_transfer, 'bt709', `${cond.name}: frame 0 color_transfer is bt709`);
      eq(f0.color_space, 'bt709', `${cond.name}: frame 0 color_space is bt709`);
      eq(f0.color_range, 'tv', `${cond.name}: frame 0 color_range is tv`);

      // No tool text in encoded file
      const encLeaks = findToolTextMatches(encMp4);
      eq(encLeaks.length, 0, `${cond.name}: no x264/Lavf/Lavc/Chrome text in encoded film (got ${encLeaks.join(',')})`);

      // muxFilm twice with two different 24-bit WAVs (and start > 0 on second)
      const muxResA = await muxFilm(encMp4, wavA, muxA, { start: 0, bitrate: '320k' });
      if (cond.name === 'upright_30') {
        const mov = await stageForTransfer(muxA, dir);
        eq(path.basename(mov), 'Post.mov', 'Short local transfer name');
        ok(fs.existsSync(muxA) && fs.statSync(mov).size > 0, 'Both copies retained');
        const still = path.join(dir, 'Original image.png');
        execFileSync('ffmpeg', ['-v', 'error', '-i', mov, '-frames:v', '1', still]);
        const image = await stageForTransfer(still, dir, { name: 'Photo' });
        ok(fs.readFileSync(still).equals(fs.readFileSync(image)), 'Photograph unchanged');
        await rejects(() => stageForTransfer(still, dir, { name: '../bad' }), RangeError, 'No name traversal');
      }
      const muxResB = await muxFilm(encMp4, wavB, muxB, { start: 0.5, bitrate: '320k' });

      eq(muxResA.frames, cond.frames, `${cond.name}: muxA frame count matches`);
      eq(muxResB.frames, cond.frames, `${cond.name}: muxB frame count matches`);
      near(muxResA.seconds, expectedSec, 0.01, `${cond.name}: muxA seconds`);
      eq(muxResA.bytes, fs.statSync(muxA).size, `${cond.name}: muxA bytes match file size`);

      // Picture packets byte-identical between muxA and muxB
      eq(videoPacketMd5(muxA), videoPacketMd5(muxB), `${cond.name}: video packet MD5 identical across two mixes`);
      eq(videoPacketMd5(muxA), videoPacketMd5(encMp4), `${cond.name}: video packet MD5 matches unmuxed encode`);

      // Check AAC audio stream & length within 1 AAC packet (1024 samples)
      const muxProbe = ffprobeJson(muxA, ['-count_frames', '-show_streams']);
      const mv = muxProbe.streams.find((s) => s.codec_type === 'video');
      const ma = muxProbe.streams.find((s) => s.codec_type === 'audio');
      ok(Boolean(mv) && Boolean(ma), `${cond.name}: muxed file has both video and audio`);
      eq(ma.codec_name, 'aac', `${cond.name}: 24-bit WAV encoded to AAC`);
      eq(ma.profile, 'LC', `${cond.name}: AAC profile is LC`);
      eq(Number(ma.sample_rate), 48000, `${cond.name}: AAC sample rate is 48 kHz`);
      near(Number(ma.duration), Number(mv.duration), 1024 / 48000 + 1e-6, `${cond.name}: AAC duration within 1024 samples of video`);
      eq(findToolTextMatches(muxA).length, 0, `${cond.name}: no tool text in muxed film`);
      const muxBoxes = findMp4BoxOffsets(muxA);
      ok(
        muxBoxes.moov >= 0 && muxBoxes.mdat >= 0 && muxBoxes.moov < muxBoxes.mdat,
        `${cond.name}: muxFilm writes moov before mdat (faststart)`,
      );
    }

    // M5 (-maxrate / -bufsize): tight maxRate substantially caps output bytes
    const src60ForRate = path.join(dir, `src_${CONDITIONS[0].name}.mp4`);
    const uncappedEnc = path.join(dir, `enc_${CONDITIONS[0].name}.mp4`);
    const cappedEnc = path.join(dir, 'enc_capped.mp4');
    const cappedRes = await encodeFilm(src60ForRate, cappedEnc, { crf: 3, preset: 'slow', maxRate: '180k', gop: 60 });
    ok(
      cappedRes.bytes < fs.statSync(uncappedEnc).size * 0.5,
      `maxRate caps bitrate substantially (${cappedRes.bytes} B vs uncapped ${fs.statSync(uncappedEnc).size} B)`,
    );

    // 4b. copyAudio: true with AAC input succeeds & prints exactly one warning (#2); default re-encode is clean with 0 warnings
    const refEnc = path.join(dir, `enc_${CONDITIONS[0].name}.mp4`);
    const extAac = path.join(dir, 'external_default.m4a');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', wavA, '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', extAac]);
    ok(findToolTextMatches(extAac).length > 0, 'fixture: external default AAC carries encoder text');

    const warningsCopy = [];
    const origWarn = console.warn;
    console.warn = (...a) => warningsCopy.push(a.join(' '));
    let copyRes;
    const muxCopyAac = path.join(dir, 'mux_copy_aac.mp4');
    try {
      copyRes = await muxFilm(refEnc, extAac, muxCopyAac, { start: 0.25, copyAudio: true });
    } finally {
      console.warn = origWarn;
    }
    eq(copyRes.frames, CONDITIONS[0].frames, 'copyAudio with AAC succeeds with exact frame count');
    const copyProbe = ffprobeJson(muxCopyAac, ['-show_streams']);
    const copyAudioStream = copyProbe.streams.find((s) => s.codec_type === 'audio');
    eq(copyAudioStream.codec_name, 'aac', 'copyAudio preserves AAC');
    eq(warningsCopy.length, 1, `copyAudio prints exactly one warning (got ${warningsCopy.length})`);
    ok(/copy|AAC/i.test(warningsCopy[0]) && /tool|encoder/i.test(warningsCopy[0]), 'copyAudio warning explains copied audio keeps tool text');

    const warningsReenc = [];
    console.warn = (...a) => warningsReenc.push(a.join(' '));
    const muxReencAac = path.join(dir, 'mux_reenc_aac.mp4');
    try {
      await muxFilm(refEnc, extAac, muxReencAac, { start: 0.25, copyAudio: false });
    } finally {
      console.warn = origWarn;
    }
    eq(warningsReenc.length, 0, 'default re-encoding prints no copyAudio warning');
    eq(findToolTextMatches(muxReencAac).length, 0, 're-encoding external AAC strips tool text completely');

    // 4c. verifyVideo rejects raw PCM (even at exact length) AND overshooting AAC audio
    const src60 = path.join(dir, `src_${CONDITIONS[0].name}.mp4`);
    const noBVideo = path.join(dir, 'nob.mp4');
    execFileSync('ffmpeg', [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=60:duration=0.2',
      '-frames:v', '12', '-c:v', 'libx264', '-x264-params', 'bframes=0', '-pix_fmt', 'yuv420p', noBVideo,
    ]);
    const exactPcmMp4 = path.join(dir, 'exact_pcm.mp4');
    execFileSync('ffmpeg', [
      '-y', '-v', 'error', '-i', noBVideo, '-i', wavA, '-t', '0.2',
      '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'pcm_s24le', exactPcmMp4,
    ]);
    assert.throws(
      () => verifyVideo(exactPcmMp4, { width: 320, height: 180, fps: 60, frameCount: 12, withAudio: true }),
      /AAC/i,
      'verifyVideo refuses raw PCM audio in MP4 even at exact length',
    );
    passed++;

    const longAacMp4 = path.join(dir, 'long_aac.mp4');
    execFileSync('ffmpeg', [
      '-y', '-v', 'error', '-i', noBVideo, '-i', aacM4a, '-t', '0.235',
      '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'copy', longAacMp4,
    ]);
    assert.throws(
      () => verifyVideo(longAacMp4, { width: 320, height: 180, fps: 60, frameCount: 12, withAudio: true }),
      /duration/i,
      'verifyVideo refuses AAC audio overshooting by ~1.5 packets (between 1024 and 2048 samples)',
    );
    passed++;

    // M1: verifyMuxedAudioDuration enforces 1-packet (1024 sample) tolerance strictly (< 2048 samples)
    verifyMuxedAudioDuration({
      audioSeconds: 1.0 + 900 / 48000,
      videoSeconds: 1.0,
      expectedAudioSeconds: 1.0,
      sampleRate: 48000,
      file: 'ok.mp4',
    });
    passed++;
    assert.throws(
      () =>
        verifyMuxedAudioDuration({
          audioSeconds: 1.0 + 1500 / 48000,
          videoSeconds: 1.0,
          expectedAudioSeconds: 1.0,
          sampleRate: 48000,
          file: 'over_one_packet.mp4',
        }),
      /length|range/i,
      'verifyMuxedAudioDuration refuses +1500 samples (> 1024, < 2048) (M1)',
    );
    passed++;
    assert.throws(
      () =>
        verifyMuxedAudioDuration({
          audioSeconds: 1.0 - 1500 / 48000,
          videoSeconds: 1.0,
          expectedAudioSeconds: 1.0,
          sampleRate: 48000,
          file: 'under_one_packet.mp4',
        }),
      /length|range/i,
      'verifyMuxedAudioDuration refuses -1500 samples (> 1024, < 2048) (M1)',
    );
    passed++;

    // 4c2. Fractional frame rates in verifyVideo (#4): 29.97 (30000/1001, 2997/100) and 23.976 (24000/1001)
    const v2997 = path.join(dir, 'v2997.mp4');
    const v2997Dec = path.join(dir, 'v2997_dec.mp4');
    const v23976 = path.join(dir, 'v23976.mp4');
    const v30NoB = path.join(dir, 'v30_nob.mp4');
    execFileSync('ffmpeg', [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30000/1001:duration=2',
      '-frames:v', '30', '-c:v', 'libx264', '-x264-params', 'bframes=0', '-pix_fmt', 'yuv420p', v2997,
    ]);
    execFileSync('ffmpeg', [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=2997/100:duration=2',
      '-frames:v', '30', '-c:v', 'libx264', '-x264-params', 'bframes=0', '-pix_fmt', 'yuv420p', v2997Dec,
    ]);
    execFileSync('ffmpeg', [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24000/1001:duration=2',
      '-frames:v', '24', '-c:v', 'libx264', '-x264-params', 'bframes=0', '-pix_fmt', 'yuv420p', v23976,
    ]);
    execFileSync('ffmpeg', [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=2',
      '-frames:v', '30', '-c:v', 'libx264', '-x264-params', 'bframes=0', '-pix_fmt', 'yuv420p', v30NoB,
    ]);

    verifyVideo(v2997, { width: 320, height: 180, fps: 29.97, frameCount: 30 });
    passed++;
    verifyVideo(v2997, { width: 320, height: 180, fps: 30000 / 1001, frameCount: 30 });
    passed++;
    verifyVideo(v2997Dec, { width: 320, height: 180, fps: 29.97, frameCount: 30 });
    passed++;
    verifyVideo(v2997Dec, { width: 320, height: 180, fps: 30000 / 1001, frameCount: 30 });
    passed++;
    verifyVideo(v23976, { width: 320, height: 180, fps: 23.976, frameCount: 24 });
    passed++;
    verifyVideo(v23976, { width: 320, height: 180, fps: 24000 / 1001, frameCount: 24 });
    passed++;
    assert.throws(
      () => verifyVideo(v2997, { width: 320, height: 180, fps: 30, frameCount: 30 }),
      /validation failed/i,
      'verifyVideo rejects 30000/1001 when expecting 30 fps',
    );
    passed++;
    assert.throws(
      () => verifyVideo(v30NoB, { width: 320, height: 180, fps: 29.97, frameCount: 30 }),
      /validation failed/i,
      'verifyVideo rejects 30 fps when expecting 29.97 fps',
    );
    passed++;
    assert.throws(
      () => verifyVideo(v23976, { width: 320, height: 180, fps: 24, frameCount: 24 }),
      /validation failed/i,
      'verifyVideo rejects 24000/1001 when expecting 24 fps',
    );
    passed++;

    // 4c3. captureSharded audio + force checks finished film BEFORE overwriting old film (#3)
    {
      const finDir = path.join(dir, 'finalize_audio_force');
      fs.mkdirSync(finDir, { recursive: true });
      const concatBad = path.join(finDir, 'bad_shards.txt');
      // refEnc came from encodeFilm (has_b_frames = 2): muxFilm accepts it, verifyVideoAsync rejects it!
      fs.writeFileSync(concatBad, `${formatConcatLine(refEnc)}\n`);
      const targetOut = path.join(finDir, 'existing_film.mp4');
      const oldFilmBytes = Buffer.from('PREVIOUS-VERIFIED-FILM-BYTES');
      fs.writeFileSync(targetOut, oldFilmBytes);

      await rejects(
        () =>
          finalizeCapturedFilm({
            concatList: concatBad,
            workDir: finDir,
            outPath: targetOut,
            audioPath: wavA,
            start: 0,
            end: CONDITIONS[0].frames,
            width: CONDITIONS[0].width,
            height: CONDITIONS[0].height,
            fps: CONDITIONS[0].fps,
            isHevc: false,
            ffCodecName: 'h264',
            force: true,
          }),
        /has_b_frames|validation failed/i,
        'finalizeCapturedFilm with audio + force fails when verifyVideoAsync rejects the muxed film',
      );
      ok(
        fs.readFileSync(targetOut).equals(oldFilmBytes),
        'after failed audio+force verifyVideoAsync, old film keeps its exact original bytes (#3)',
      );
      ok(
        !fs.readdirSync(finDir).some((f) => f.includes('.part')),
        'no .part file left after failed audio+force finalize (#3)',
      );

      // Clean has_b_frames === 0 shard + external AAC with force: true replaces old film AND warns exactly once (#2 & #3)
      const concatGood = path.join(finDir, 'good_shards.txt');
      fs.writeFileSync(concatGood, `${formatConcatLine(noBVideo)}\n`);
      const finWarnings = [];
      const finLogger = { warn: (m) => finWarnings.push(String(m)), log: () => {} };
      await finalizeCapturedFilm({
        concatList: concatGood,
        workDir: finDir,
        outPath: targetOut,
        audioPath: extAac,
        start: 0,
        end: 12,
        width: 320,
        height: 180,
        fps: 60,
        isHevc: false,
        ffCodecName: 'h264',
        force: true,
        logger: finLogger,
      });
      ok(!fs.readFileSync(targetOut).equals(oldFilmBytes), 'valid audio+force finalize replaces old film cleanly');
      eq(finWarnings.length, 1, 'captureSharded audio AAC copy prints exactly one warning');
    }

    // 4d. Planted fault refusals & boundary tests (M2, M4)
    const refSd = path.join(dir, `enc_${CONDITIONS[2].name}.mp4`); // 30 frames @ 24fps = 1.25s (1 frame = 41.67 ms)

    // M4: exact-length mix (1.250s) and within-1-frame-short mix (1.230s = 20ms short) MUST succeed
    const wavExact = path.join(dir, 'mix_exact_1250.wav');
    const wavHalfFrameShort = path.join(dir, 'mix_half_frame_short.wav');
    const wavOneAndHalfShort = path.join(dir, 'mix_1_5_frames_short.wav');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.25', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', wavExact]);
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.23', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', wavHalfFrameShort]);
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.1875', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', wavOneAndHalfShort]);

    const exactRes = await muxFilm(refSd, wavExact, path.join(dir, 'mux_exact.mp4'));
    eq(exactRes.frames, 30, 'exact-length WAV mix succeeds (M4)');
    const halfShortRes = await muxFilm(refSd, wavHalfFrameShort, path.join(dir, 'mux_half_short.mp4'));
    eq(halfShortRes.frames, 30, 'within-1-frame-short WAV mix (20 ms < 41.67 ms) succeeds (M4)');

    // M2: 1.5 frames shorter (62.5 ms > 41.67 ms and < 83.33 ms) MUST throw and name both lengths
    let nearShortErr = null;
    try {
      await muxFilm(refSd, wavOneAndHalfShort, path.join(dir, 'near_short_fail.mp4'));
    } catch (err) {
      nearShortErr = err;
    }
    ok(
      Boolean(nearShortErr) && nearShortErr.message.includes('1.188') && nearShortErr.message.includes('1.250'),
      `1.5-frame-short mix throws and names both lengths (M2; got: ${nearShortErr?.message})`,
    );

    // Short mix (at start=0): throws and names both lengths
    let shortErr = null;
    try {
      await muxFilm(refSd, wavShort, path.join(dir, 'short_fail.mp4'));
    } catch (err) {
      shortErr = err;
    }
    ok(
      Boolean(shortErr) && shortErr.message.includes('0.25') && shortErr.message.includes('1.25'),
      `short mix throws and names both lengths (got: ${shortErr?.message})`,
    );

    // Short mix because of start offset: 2.5s mix starting at 2.0s gives 0.5s for 1.25s video
    let startShortErr = null;
    try {
      await muxFilm(refSd, wavA, path.join(dir, 'start_short_fail.mp4'), { start: 2.0 });
    } catch (err) {
      startShortErr = err;
    }
    ok(
      Boolean(startShortErr) && startShortErr.message.includes('0.50') && startShortErr.message.includes('1.25'),
      `short mix from start offset throws and names both lengths (got: ${startShortErr?.message})`,
    );

    // Missing input files
    await rejects(() => encodeFilm(path.join(dir, 'nope.mp4'), path.join(dir, 'o1.mp4')), /missing|not found|ENOENT/i, 'encodeFilm refuses missing input');
    await rejects(() => muxFilm(path.join(dir, 'nope.mp4'), wavA, path.join(dir, 'o2.mp4')), /missing|not found|ENOENT/i, 'muxFilm refuses missing video');
    await rejects(() => muxFilm(refEnc, path.join(dir, 'nope.wav'), path.join(dir, 'o3.mp4')), /missing|not found|ENOENT/i, 'muxFilm refuses missing audio');

    // Same input and output (direct, via symlink, AND input === <stem>.part.mp4) (#5)
    await rejects(() => encodeFilm(refEnc, refEnc, { force: true }), /same/i, 'encodeFilm refuses same input and output');
    const symLinkOut = path.join(dir, 'link_to_ref.mp4');
    let linkedFile = false;
    try {
      fs.symlinkSync(refEnc, symLinkOut, process.platform === 'win32' ? 'file' : undefined);
      linkedFile = true;
    } catch (err) {
      if (!(process.platform === 'win32' && (err?.code === 'EPERM' || err?.code === 'EACCES'))) throw err;
    }
    if (linkedFile) {
      await rejects(() => encodeFilm(refEnc, symLinkOut, { force: true }), /same/i, 'encodeFilm refuses symlink to same file');
    }
    await rejects(() => muxFilm(refEnc, wavA, refEnc, { force: true }), /same/i, 'muxFilm refuses same video and output');
    await rejects(() => muxFilm(refEnc, wavA, wavA, { force: true }), /same/i, 'muxFilm refuses same audio and output');

    {
      const partGuardDir = path.join(dir, 'part_collision');
      const partLinkDir = path.join(dir, 'part_collision_link');
      fs.mkdirSync(partGuardDir, { recursive: true });
      fs.symlinkSync(partGuardDir, partLinkDir, process.platform === 'win32' ? 'junction' : undefined);

      const inputPart = path.join(partGuardDir, 'clip.part.mp4');
      fs.copyFileSync(refEnc, inputPart);
      const inputPartBytes = fs.readFileSync(inputPart);

      await rejects(
        () => encodeFilm(inputPart, path.join(partGuardDir, 'clip.mp4'), { force: true }),
        RangeError,
        'encodeFilm refuses input named <stem>.part.mp4 before touching disk (#5)',
      );
      ok(fs.existsSync(inputPart) && fs.readFileSync(inputPart).equals(inputPartBytes), 'encodeFilm preserves <stem>.part.mp4 input untouched (#5)');

      await rejects(
        () => encodeFilm(inputPart, path.join(partLinkDir, 'clip.mp4'), { force: true }),
        RangeError,
        'encodeFilm refuses <stem>.part.mp4 input reached via symlinked folder (#5)',
      );
      ok(fs.existsSync(inputPart) && fs.readFileSync(inputPart).equals(inputPartBytes), 'encodeFilm preserves symlinked <stem>.part.mp4 input untouched (#5)');

      await rejects(
        () => muxFilm(inputPart, wavA, path.join(partGuardDir, 'clip.mp4'), { force: true }),
        RangeError,
        'muxFilm refuses video input named <stem>.part.mp4 (#5)',
      );
      ok(fs.existsSync(inputPart) && fs.readFileSync(inputPart).equals(inputPartBytes), 'muxFilm preserves video <stem>.part.mp4 input untouched (#5)');

      const audioPart = path.join(partGuardDir, 'sound.part.mp4');
      fs.copyFileSync(aacM4a, audioPart);
      const audioPartBytes = fs.readFileSync(audioPart);
      await rejects(
        () => muxFilm(refEnc, audioPart, path.join(partGuardDir, 'sound.mp4'), { copyAudio: true, force: true }),
        RangeError,
        'muxFilm refuses audio input named <stem>.part.mp4 (#5)',
      );
      ok(fs.existsSync(audioPart) && fs.readFileSync(audioPart).equals(audioPartBytes), 'muxFilm preserves audio <stem>.part.mp4 input untouched (#5)');

      const dummyScene = path.join(partGuardDir, 'dummy_scene.js');
      fs.writeFileSync(dummyScene, 'export const createScene = () => ({});\n');
      await rejects(
        () =>
          captureSharded({
            scene: dummyScene,
            audio: audioPart,
            out: path.join(partGuardDir, 'sound.mp4'),
            start: 0,
            end: 120,
            width: 320,
            height: 180,
            force: true,
            threePath: resolveThreePackageRoot(),
          }),
        RangeError,
        'captureSharded refuses audio input colliding with <stem>.part.mp4 (#5)',
      );
      ok(fs.existsSync(audioPart) && fs.readFileSync(audioPart).equals(audioPartBytes), 'captureSharded preserves colliding audio input untouched (#5)');
    }

    // copyAudio with WAV -> RangeError
    await rejects(() => muxFilm(refEnc, wavA, path.join(dir, 'copy_wav_fail.mp4'), { copyAudio: true }), RangeError, 'copyAudio with WAV throws RangeError');

    // Existing output without force refuses and preserves old bytes
    const protectedOut = path.join(dir, 'existing.mp4');
    const sentinel = Buffer.from('OLD-OUTPUT-BYTES-DO-NOT-TOUCH');
    fs.writeFileSync(protectedOut, sentinel);
    await rejects(() => encodeFilm(src60, protectedOut), /exists|force/i, 'encodeFilm refuses existing output without force');
    ok(fs.readFileSync(protectedOut).equals(sentinel), 'encodeFilm leaves existing output untouched');
    await rejects(() => muxFilm(refEnc, wavA, protectedOut), /exists|force/i, 'muxFilm refuses existing output without force');
    ok(fs.readFileSync(protectedOut).equals(sentinel), 'muxFilm leaves existing output untouched');

    // Failed run with force: true preserves old bytes AND leaves no .part file
    const corruptInput = path.join(dir, 'corrupt.mp4');
    fs.writeFileSync(corruptInput, 'NOT-A-REAL-MP4');
    const failDir = path.join(dir, 'atomic_check');
    fs.mkdirSync(failDir, { recursive: true });
    const atomicOut = path.join(failDir, 'kept.mp4');
    fs.writeFileSync(atomicOut, sentinel);

    await rejects(() => encodeFilm(corruptInput, atomicOut, { force: true }), Error, 'encodeFilm fails on corrupt input');
    ok(fs.readFileSync(atomicOut).equals(sentinel), 'after failed encodeFilm, old output keeps its old bytes');
    ok(!fs.readdirSync(failDir).some((f) => f.includes('.part')), 'no .part file left after failed encodeFilm');

    await rejects(() => muxFilm(refSd, wavShort, atomicOut, { force: true }), Error, 'muxFilm fails on short mix with force: true');
    ok(fs.readFileSync(atomicOut).equals(sentinel), 'after failed muxFilm (short mix), old output keeps its old bytes');
    ok(!fs.readdirSync(failDir).some((f) => f.includes('.part')), 'no .part file left after failed muxFilm (short mix)');

    const corruptAudio = path.join(dir, 'corrupt.wav');
    fs.writeFileSync(corruptAudio, 'NOT-A-WAV');
    await rejects(() => muxFilm(refEnc, corruptAudio, atomicOut, { force: true }), Error, 'muxFilm fails on corrupt audio with force: true');
    ok(fs.readFileSync(atomicOut).equals(sentinel), 'after failed muxFilm (corrupt audio), old output keeps its old bytes');
    ok(!fs.readdirSync(failDir).some((f) => f.includes('.part')), 'no .part file left after failed muxFilm (corrupt audio)');

    // 4e. Missing ffmpeg / missing libx264: import always succeeds, call gives clear error
    const filmStepsUrl = new URL('../src/capture/film_steps.js', import.meta.url).href;
    const importNoPath = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', `import { encodeFilm, muxFilm } from ${JSON.stringify(filmStepsUrl)}; console.log(typeof encodeFilm, typeof muxFilm);`],
      { env: envWithPath(''), encoding: 'utf8' },
    );
    eq(importNoPath.status, 0, `importing film_steps.js succeeds without ffmpeg on PATH (${importNoPath.stderr})`);

    const callNoFfmpeg = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { encodeFilm } from ${JSON.stringify(filmStepsUrl)};
         try { await encodeFilm(${JSON.stringify(src60)}, ${JSON.stringify(path.join(dir, 'no_ff.mp4'))}); process.exit(2); }
         catch (e) { console.log(e.message); process.exit(0); }`,
      ],
      { env: envWithPath(''), encoding: 'utf8' },
    );
    eq(callNoFfmpeg.status, 0, 'calling encodeFilm without ffmpeg throws');
    ok(/ffmpeg/i.test(callNoFfmpeg.stdout), `missing ffmpeg gives clear error (got: ${callNoFfmpeg.stdout.trim()})`);

    // Fake ffmpeg without libx264
    const fakeBin = path.join(dir, 'fake_bin');
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.writeFileSync(
      path.join(fakeBin, 'ffmpeg'),
      '#!/bin/sh\nif [ "$2" = "-encoders" ] || [ "$1" = "-encoders" ]; then echo "Encoders: aac"; exit 0; fi\necho "ffmpeg fake"\nexit 0\n',
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(fakeBin, 'ffprobe'),
      '#!/bin/sh\necho "ffprobe fake"\nexit 0\n',
      { mode: 0o755 },
    );
    if (process.platform === 'win32') {
      fs.writeFileSync(
        path.join(fakeBin, 'ffmpeg.cmd'),
        '@echo off\r\nif "%~1"=="-encoders" (\r\n  echo Encoders: aac\r\n  exit /b 0\r\n)\r\nif "%~2"=="-encoders" (\r\n  echo Encoders: aac\r\n  exit /b 0\r\n)\r\necho ffmpeg fake\r\nexit /b 0\r\n',
      );
      fs.writeFileSync(
        path.join(fakeBin, 'ffprobe.cmd'),
        '@echo off\r\necho ffprobe fake\r\nexit /b 0\r\n',
      );
    }
    const callNoX264 = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { encodeFilm } from ${JSON.stringify(filmStepsUrl)};
         try { await encodeFilm(${JSON.stringify(src60)}, ${JSON.stringify(path.join(dir, 'no_x264.mp4'))}); process.exit(2); }
         catch (e) { console.log(e.message); process.exit(0); }`,
      ],
      { env: envWithPath(fakeBin), encoding: 'utf8' },
    );
    eq(callNoX264.status, 0, 'calling encodeFilm without libx264 throws');
    ok(/libx264/i.test(callNoX264.stdout), `missing libx264 gives clear error (got: ${callNoX264.stdout.trim()})`);

    // 4f. Interrupted run (SIGINT, SIGTERM) stops ffmpeg, removes its .part.mp4, keeps old film, exits by signal, and leaks no listeners (#1)
    {
      const sigIntBefore = process.listenerCount('SIGINT');
      const sigTermBefore = process.listenerCount('SIGTERM');
      const checkOut = path.join(dir, 'listener_check.mp4');
      await encodeFilm(src60, checkOut, { crf: 3, preset: 'ultrafast', gop: 30 });
      await muxFilm(checkOut, wavA, path.join(dir, 'listener_mux.mp4'));
      await rejects(() => encodeFilm(corruptInput, checkOut, { force: true }), Error, 'failed encodeFilm cleans listeners too');
      eq(process.listenerCount('SIGINT'), sigIntBefore, 'no SIGINT listener leaked after encodeFilm/muxFilm runs');
      eq(process.listenerCount('SIGTERM'), sigTermBefore, 'no SIGTERM listener leaked after encodeFilm/muxFilm runs');

      const slowSrc = path.join(dir, 'slow_src.mp4');
      execFileSync('ffmpeg', [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=4',
        '-frames:v', '120', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', slowSrc,
      ]);

      if (process.platform === 'win32') {
        // On Windows, child.kill('SIGINT'|'SIGTERM') calls TerminateProcess directly without
        // invoking JS signal handlers; trigger process.emit(sig) inside the child once the part
        // file appears to verify real cleanup, Windows-safe exit codes (130/143), and caller handlers.
        for (const sig of ['SIGINT', 'SIGTERM']) {
          const sigDir = path.join(dir, `win_sig_${sig}`);
          fs.mkdirSync(sigDir, { recursive: true });
          const sigOut = path.join(sigDir, `film_${sig}.mp4`);
          const sigPart = path.join(sigDir, `film_${sig}.part.mp4`);
          const oldBytes = Buffer.from(`SENTINEL-KEEP-FOR-${sig}`);
          fs.writeFileSync(sigOut, oldBytes);

          const res = spawnSync(
            process.execPath,
            [
              '--input-type=module',
              '-e',
              `import fs from 'node:fs';
               import { encodeFilm } from ${JSON.stringify(filmStepsUrl)};
               const poll = setInterval(() => {
                 if (fs.existsSync(${JSON.stringify(sigPart)})) {
                   clearInterval(poll);
                   process.emit(${JSON.stringify(sig)});
                 }
               }, 25);
               poll.unref?.();
               await encodeFilm(${JSON.stringify(slowSrc)}, ${JSON.stringify(sigOut)}, { crf: 3, preset: 'veryslow', force: true });`,
            ],
            { encoding: 'utf8', timeout: 15000 },
          );
          const expectedCode = sig === 'SIGTERM' ? 143 : 130;
          eq(res.status, expectedCode, `win32 ${sig}: exits cleanly with code ${expectedCode} (got ${res.status})`);
          ok(fs.readFileSync(sigOut).equals(oldBytes), `win32 ${sig}: old film bytes survived untouched`);
          ok(!fs.existsSync(sigPart), `win32 ${sig}: part file removed cleanly`);
          ok(!hasProcessMatching(sigPart), `win32 ${sig}: no orphan ffmpeg process left running`);
        }

        const callerDir = path.join(dir, 'win_caller_SIGINT');
        fs.mkdirSync(callerDir, { recursive: true });
        const callerOut = path.join(callerDir, 'film_SIGINT.mp4');
        const callerPart = path.join(callerDir, 'film_SIGINT.part.mp4');
        const oldBytes = Buffer.from('CALLER-SENTINEL-WIN');
        fs.writeFileSync(callerOut, oldBytes);

        const callerRes = spawnSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `import fs from 'node:fs';
             import { encodeFilm } from ${JSON.stringify(filmStepsUrl)};
             let callerHits = 0;
             process.on('SIGINT', () => { callerHits++; });
             const poll = setInterval(() => {
               if (fs.existsSync(${JSON.stringify(callerPart)})) {
                 clearInterval(poll);
                 process.emit('SIGINT');
               }
             }, 25);
             poll.unref?.();
             let caughtCode = null;
             try {
               await encodeFilm(${JSON.stringify(slowSrc)}, ${JSON.stringify(callerOut)}, { crf: 3, preset: 'veryslow', force: true });
             } catch (err) {
               caughtCode = err?.code || null;
             }
             console.log(JSON.stringify({ callerHits, caughtCode, listeners: process.listenerCount('SIGINT') }));`,
          ],
          { encoding: 'utf8', timeout: 15000 },
        );
        eq(callerRes.status, 0, `win32 caller SIGINT exited cleanly (${callerRes.stderr})`);
        const summary = JSON.parse(callerRes.stdout.trim());
        eq(summary.callerHits, 1, 'win32 caller SIGINT: caller handler ran once');
        eq(summary.caughtCode, 'CAPTURE_INTERRUPTED', 'win32 caller SIGINT: rejected with CAPTURE_INTERRUPTED');
        eq(summary.listeners, 1, 'win32 caller SIGINT: shared listener detached cleanly');
        ok(fs.readFileSync(callerOut).equals(oldBytes), 'win32 caller SIGINT: old film untouched');
        ok(!fs.existsSync(callerPart), 'win32 caller SIGINT: part file removed');
        ok(!hasProcessMatching(callerPart), 'win32 caller SIGINT: no orphan ffmpeg');
      } else {
        for (const sig of ['SIGINT', 'SIGTERM']) {
          const sigDir = path.join(dir, `sig_${sig}`);
          fs.mkdirSync(sigDir, { recursive: true });
          const sigOut = path.join(sigDir, `film_${sig}.mp4`);
          const sigPart = path.join(sigDir, `film_${sig}.part.mp4`);
          const oldBytes = Buffer.from(`SENTINEL-KEEP-FOR-${sig}`);
          fs.writeFileSync(sigOut, oldBytes);

          const child = spawn(
            process.execPath,
            [
              '--input-type=module',
              '-e',
              `import { encodeFilm } from ${JSON.stringify(filmStepsUrl)};
               await encodeFilm(${JSON.stringify(slowSrc)}, ${JSON.stringify(sigOut)}, { crf: 3, preset: 'veryslow', force: true });`,
            ],
            { stdio: ['ignore', 'pipe', 'pipe'] },
          );
          const closed = new Promise((resolveExit) => {
            child.once('close', (code, signal) => resolveExit({ code, signal }));
          });

          const deadline = Date.now() + 8000;
          let sawPart = false;
          while (Date.now() < deadline && child.exitCode === null && !child.signalCode) {
            if (fs.existsSync(sigPart)) {
              sawPart = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 25));
          }
          ok(sawPart, `${sig}: observed ${path.basename(sigPart)} while encodeFilm was active`);
          child.kill(sig);

          const exitInfo = await closed;
          await new Promise((r) => setTimeout(r, 200));

          eq(exitInfo.signal, sig, `${sig}: child exits with usual signal ${sig} (code=${exitInfo.code})`);
          ok(fs.readFileSync(sigOut).equals(oldBytes), `${sig}: old film bytes survived untouched`);
          ok(!fs.existsSync(sigPart), `${sig}: part file removed cleanly`);
          ok(!hasProcessMatching(sigPart), `${sig}: no orphan ffmpeg process left running`);
        }

        // (a1) Caller with its own SIGINT and SIGTERM handler: encodeFilm rejects cleanly (never hangs) and runs catch/finally
        for (const sig of ['SIGINT', 'SIGTERM']) {
          const callerDir = path.join(dir, `caller_${sig}`);
          fs.mkdirSync(callerDir, { recursive: true });
          const callerOut = path.join(callerDir, `film_${sig}.mp4`);
          const callerPart = path.join(callerDir, `film_${sig}.part.mp4`);
          const oldBytes = Buffer.from(`CALLER-SENTINEL-${sig}`);
          fs.writeFileSync(callerOut, oldBytes);

          const child = spawn(
            process.execPath,
            [
              '--input-type=module',
              '-e',
              `import { encodeFilm } from ${JSON.stringify(filmStepsUrl)};
               let callerHits = 0;
               const keepAlive = setInterval(() => {}, 1000);
               process.on(${JSON.stringify(sig)}, () => { callerHits++; });
               let caughtCode = null;
               let caughtSig = null;
               let ranFinally = false;
               try {
                 await encodeFilm(${JSON.stringify(slowSrc)}, ${JSON.stringify(callerOut)}, { crf: 3, preset: 'veryslow', force: true });
               } catch (err) {
                 caughtCode = err?.code || null;
                 caughtSig = err?.signal || null;
               } finally {
                 ranFinally = true;
                 clearInterval(keepAlive);
               }
               console.log(JSON.stringify({ callerHits, caughtCode, caughtSig, ranFinally, listeners: process.listenerCount(${JSON.stringify(sig)}) }));`,
            ],
            { stdio: ['ignore', 'pipe', 'pipe'] },
          );

          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
          child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
          const closed = new Promise((resolveExit) => {
            child.once('close', (code, signal) => resolveExit({ code, signal, timedOut: false }));
          });

          const deadline = Date.now() + 8000;
          let sawPart = false;
          while (Date.now() < deadline && child.exitCode === null && !child.signalCode) {
            if (fs.existsSync(callerPart)) {
              sawPart = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 25));
          }
          ok(sawPart, `caller ${sig}: observed ${path.basename(callerPart)}`);
          child.kill(sig);

          const exitInfo = await Promise.race([
            closed,
            new Promise((resolveTimeout) => {
              setTimeout(() => {
                child.kill('SIGKILL');
                resolveTimeout({ code: null, signal: 'TIMEOUT', timedOut: true });
              }, 4000);
            }),
          ]);
          await new Promise((r) => setTimeout(r, 150));

          ok(!exitInfo.timedOut && exitInfo.code === 0, `caller ${sig}: child exited cleanly without hanging (code=${exitInfo.code}, sig=${exitInfo.signal}, stderr=${stderr.trim()})`);
          const summary = JSON.parse(stdout.trim());
          eq(summary.callerHits, 1, `caller ${sig}: caller handler ran once`);
          eq(summary.caughtCode, 'CAPTURE_INTERRUPTED', `caller ${sig}: encodeFilm rejected with CAPTURE_INTERRUPTED`);
          eq(summary.caughtSig, sig, `caller ${sig}: rejection carries signal ${sig}`);
          eq(summary.ranFinally, true, `caller ${sig}: finally block ran`);
          eq(summary.listeners, 1, `caller ${sig}: shared listener removed leaving only caller listener`);
          ok(fs.readFileSync(callerOut).equals(oldBytes), `caller ${sig}: old film untouched`);
          ok(!fs.existsSync(callerPart), `caller ${sig}: part file removed`);
          ok(!hasProcessMatching(callerPart), `caller ${sig}: no orphan ffmpeg`);
        }

        // (a2) Two concurrent encodeFilm runs interrupted by SIGINT (4 trials in a row) and SIGTERM
        for (const [sig, trials] of [['SIGINT', 4], ['SIGTERM', 2]]) {
          for (let t = 0; t < trials; t++) {
            const parDir = path.join(dir, `concurrent_${sig}_${t}`);
            fs.mkdirSync(parDir, { recursive: true });
            const out1 = path.join(parDir, `a_${sig}_${t}.mp4`);
            const out2 = path.join(parDir, `b_${sig}_${t}.mp4`);
            const part1 = path.join(parDir, `a_${sig}_${t}.part.mp4`);
            const part2 = path.join(parDir, `b_${sig}_${t}.part.mp4`);
            const old1 = Buffer.from(`SENTINEL-A-${sig}-${t}`);
            const old2 = Buffer.from(`SENTINEL-B-${sig}-${t}`);
            fs.writeFileSync(out1, old1);
            fs.writeFileSync(out2, old2);

            const child = spawn(
              process.execPath,
              [
                '--input-type=module',
                '-e',
                `import { encodeFilm } from ${JSON.stringify(filmStepsUrl)};
                 await Promise.all([
                   encodeFilm(${JSON.stringify(slowSrc)}, ${JSON.stringify(out1)}, { crf: 3, preset: 'veryslow', force: true }),
                   encodeFilm(${JSON.stringify(slowSrc)}, ${JSON.stringify(out2)}, { crf: 3, preset: 'veryslow', force: true }),
                 ]);`,
              ],
              { stdio: ['ignore', 'pipe', 'pipe'] },
            );
            const closed = new Promise((resolveExit) => {
              child.once('close', (code, signal) => resolveExit({ code, signal }));
            });

            const deadline = Date.now() + 10000;
            let sawBoth = false;
            while (Date.now() < deadline && child.exitCode === null && !child.signalCode) {
              if (fs.existsSync(part1) && fs.existsSync(part2)) {
                sawBoth = true;
                break;
              }
              await new Promise((r) => setTimeout(r, 25));
            }
            ok(sawBoth, `concurrent ${sig} trial ${t}: both part files appeared`);
            child.kill(sig);

            const exitInfo = await closed;
            await new Promise((r) => setTimeout(r, 200));

            eq(exitInfo.signal, sig, `concurrent ${sig} trial ${t}: exited with ${sig} (code=${exitInfo.code})`);
            ok(fs.readFileSync(out1).equals(old1) && fs.readFileSync(out2).equals(old2), `concurrent ${sig} trial ${t}: both old films survived`);
            ok(!fs.existsSync(part1) && !fs.existsSync(part2), `concurrent ${sig} trial ${t}: both part files removed (p1=${fs.existsSync(part1)}, p2=${fs.existsSync(part2)})`);
            ok(
              !hasProcessMatching(part1) && !hasProcessMatching(part2),
              `concurrent ${sig} trial ${t}: no orphan ffmpeg processes`,
            );
          }
        }

        // Deterministic race (fast child + SIGTERM-trapping slow child) AND second Ctrl-C during cleanup
        for (const sendSecondSigint of [false, true]) {
          const detDir = path.join(dir, sendSecondSigint ? 'second_ctrl_c' : 'det_concurrent');
          fs.mkdirSync(detDir, { recursive: true });
          const fastPart = path.join(detDir, 'fast.part.mp4');
          const slowPart = path.join(detDir, 'slow.part.mp4');

          // Each grandchild installs its signal handler BEFORE writing its part file, so
          // seeing both files proves the slow child is already trapping SIGTERM.
          const child = spawn(
            process.execPath,
            [
              '--input-type=module',
              '-e',
              `import { spawn } from 'node:child_process';
               import { withPartSignalGuard } from ${JSON.stringify(filmStepsUrl)};
               const runChild = (partPath, trapTerm) =>
                 withPartSignalGuard(partPath, async (guard) => {
                   guard.markPartOwned();
                   const code = (trapTerm ? "process.on('SIGTERM', () => {}); " : "") +
                     "require('node:fs').writeFileSync(process.argv[1], 'PART-DATA'); setInterval(() => {}, 1000);";
                   await new Promise((res, rej) => {
                     const c = spawn(process.execPath, ['-e', code, partPath], { stdio: 'ignore' });
                     guard.registerChild(c);
                     c.on('close', (st, sg) => rej(new Error('closed ' + st + ' ' + sg)));
                   });
                 });
               await Promise.all([
                 runChild(${JSON.stringify(fastPart)}, false),
                 runChild(${JSON.stringify(slowPart)}, true),
               ]);`,
            ],
            { stdio: ['ignore', 'pipe', 'pipe'] },
          );
          const closed = new Promise((resolveExit) => {
            child.once('close', (code, signal) => resolveExit({ code, signal }));
          });

          const deadline = Date.now() + 5000;
          let sawBoth = false;
          while (Date.now() < deadline && child.exitCode === null && !child.signalCode) {
            if (fs.existsSync(fastPart) && fs.existsSync(slowPart)) {
              sawBoth = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 20));
          }
          const label = sendSecondSigint ? 'second Ctrl-C during cleanup' : 'deterministic fast+slow guards';
          ok(sawBoth, `${label}: both grandchildren ready and part files created`);
          child.kill('SIGINT');
          if (sendSecondSigint) {
            await new Promise((r) => setTimeout(r, 40));
            const stillCleaning = child.exitCode === null && !child.signalCode;
            ok(stillCleaning, `${label}: child still cleaning up at 40 ms when second SIGINT arrives`);
            child.kill('SIGINT');
          }
          const exitInfo = await closed;
          await new Promise((r) => setTimeout(r, 150));

          eq(exitInfo.signal, 'SIGINT', `${label}: exited with SIGINT (code=${exitInfo.code})`);
          ok(!fs.existsSync(fastPart) && !fs.existsSync(slowPart), `${label}: both part files removed (fast=${fs.existsSync(fastPart)}, slow=${fs.existsSync(slowPart)})`);
        }

        // One encode finishes normally while the other is interrupted (shared listener stays active for the second, then detaches)
        {
          const mixDir = path.join(dir, 'one_done_one_interrupted');
          fs.mkdirSync(mixDir, { recursive: true });
          const fastOut = path.join(mixDir, 'fast_done.mp4');
          const slowOut = path.join(mixDir, 'slow_interrupted.mp4');
          const slowPart = path.join(mixDir, 'slow_interrupted.part.mp4');
          const slowSentinel = Buffer.from('SLOW-OLD-SENTINEL');
          fs.writeFileSync(slowOut, slowSentinel);

          const child = spawn(
            process.execPath,
            [
              '--input-type=module',
              '-e',
              `import { encodeFilm } from ${JSON.stringify(filmStepsUrl)};
               process.on('SIGINT', () => {});
               const pFast = encodeFilm(${JSON.stringify(src60)}, ${JSON.stringify(fastOut)}, { crf: 3, preset: 'ultrafast', force: true });
               const pSlow = encodeFilm(${JSON.stringify(slowSrc)}, ${JSON.stringify(slowOut)}, { crf: 3, preset: 'veryslow', force: true });
               const [rFast, rSlow] = await Promise.allSettled([pFast, pSlow]);
               console.log(JSON.stringify({
                 fastStatus: rFast.status,
                 fastFrames: rFast.status === 'fulfilled' ? rFast.value.frames : null,
                 slowStatus: rSlow.status,
                 slowCode: rSlow.status === 'rejected' ? rSlow.reason?.code : null,
                 sigintListeners: process.listenerCount('SIGINT'),
                 sigtermListeners: process.listenerCount('SIGTERM'),
               }));`,
            ],
            { stdio: ['ignore', 'pipe', 'pipe'] },
          );

          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
          child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
          const closed = new Promise((resolveExit) => {
            child.once('close', (code, signal) => resolveExit({ code, signal, timedOut: false }));
          });

          const deadline = Date.now() + 10000;
          let ready = false;
          while (Date.now() < deadline && child.exitCode === null && !child.signalCode) {
            if (fs.existsSync(fastOut) && fs.existsSync(slowPart)) {
              ready = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 25));
          }
          ok(ready, 'one-done/one-interrupted: fast encode finished while slow encode was active');
          child.kill('SIGINT');

          const exitInfo = await Promise.race([
            closed,
            new Promise((resolveTimeout) => {
              setTimeout(() => {
                child.kill('SIGKILL');
                resolveTimeout({ code: null, signal: 'TIMEOUT', timedOut: true });
              }, 5000);
            }),
          ]);
          await new Promise((r) => setTimeout(r, 150));

          ok(!exitInfo.timedOut && exitInfo.code === 0, `one-done/one-interrupted: exited cleanly (code=${exitInfo.code}, stderr=${stderr.trim()})`);
          const res = JSON.parse(stdout.trim());
          eq(res.fastStatus, 'fulfilled', 'fast encode resolved normally');
          eq(res.fastFrames, CONDITIONS[0].frames, 'fast encode wrote valid frame count');
          eq(res.slowStatus, 'rejected', 'slow encode rejected on SIGINT');
          eq(res.slowCode, 'CAPTURE_INTERRUPTED', 'slow encode error code is CAPTURE_INTERRUPTED');
          eq(res.sigintListeners, 1, 'shared SIGINT listener removed after both settled');
          eq(res.sigtermListeners, 0, 'shared SIGTERM listener removed after both settled');
          ok(fs.existsSync(fastOut) && fs.statSync(fastOut).size > 0, 'fast finished film kept intact');
          ok(fs.readFileSync(slowOut).equals(slowSentinel), 'slow old sentinel survived untouched');
          ok(!fs.existsSync(slowPart), 'slow part file removed');
        }
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
testRoutes();
await testGates();
await testRecordPinDriftAndTheme();

if (!hasFfmpegAndLibx264()) {
  console.log('SKIPPED: ffmpeg not found');
  process.exit(process.env.NENGINE_NEEDS_FFMPEG === '1' ? 1 : 0);
}

await testEncodeAndMux();

console.log(`film steps: ${passed}/${passed} checks passed (${CONDITIONS.length} conditions, routes, gates, record/pin, drift, planted faults)`);
