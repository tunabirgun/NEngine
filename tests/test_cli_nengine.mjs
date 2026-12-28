#!/usr/bin/env node
/**
 * NEngine Unified CLI (`bin/nengine.mjs`) Integration & Contract Test Suite
 *
 * Verifies:
 *   1. `nengine --help` & `nengine version [--json]`
 *   2. `nengine catalog chair --json` and `--kind library --limit 5 --json`
 *   3. `nengine new temp_test_scene --template gothic-study --duration 89 --dir <tmp>`
 *      AND imports + evaluates the scaffolded Tier-2 scene cleanly in Node
 *   4. Additional templates (`dialogue`, `blank`) scaffold and evaluate cleanly
 *   5. `nengine audio catalog --json` and `nengine audio audit cues.json --loop --json`
 *   6. `nengine audit` CLI execution, `--document` override verification, and error exit codes
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureCaptureImportMap } from '../src/validation/gates/load_scene.mjs';
import { createEmptyDocument, loadStudioDocument } from '../src/studio/document.js';
import {
  buildCaptureExtraArgs,
  computeCaptureManifest,
  findChromeExecutable,
  resolveCaptureDocument,
} from '../src/capture/capture_sharded.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'nengine.mjs');

let checks = 0;
const ok = (cond, msg) => {
  checks++;
  assert.ok(cond, msg);
};

function runCli(args, { expectCode = 0, cwd = REPO_ROOT } = {}) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.equal(0, expectCode, `Expected exit ${expectCode} for "nengine ${args.join(' ')}", got 0`);
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    const status = err.status ?? 1;
    assert.equal(
      status,
      expectCode,
      `Expected exit ${expectCode} for "nengine ${args.join(' ')}", got ${status}\nstdout: ${err.stdout}\nstderr: ${err.stderr}`,
    );
    return { status, stdout: err.stdout || '', stderr: err.stderr || '' };
  }
}

// ── 1. Help & Version ────────────────────────────────────────────────────────

{
  const help = runCli(['--help']);
  for (const sub of ['new', 'catalog', 'audit', 'still', 'sheet', 'render', 'audio', 'version']) {
    ok(help.stdout.includes(sub), `--help lists "${sub}" subcommand`);
  }

  for (const sub of ['studio', 'serve', 'mcp']) {
    const result = runCli([sub], { expectCode: 2 });
    ok(result.stderr.includes('unknown command'), `rejects removed command "${sub}"`);
  }

  const verText = runCli(['version']);
  const { version } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  ok(verText.stdout.includes(`nengine ${version}`), 'version prints package version');

  const verJson = JSON.parse(runCli(['version', '--json']).stdout);
  ok(verJson.name === 'nengine' && verJson.version === version, 'version --json returns structured metadata');
}

// ── 2. Catalog Search ────────────────────────────────────────────────────────

{
  const chairRes = JSON.parse(runCli(['catalog', 'chair', '--json']).stdout);
  ok(chairRes.total >= 700, `catalog exposes 700+ routes (got ${chairRes.total})`);
  ok(chairRes.matched > 0 && Array.isArray(chairRes.routes), 'catalog chair returns matches');
  ok(
    chairRes.routes.some((r) => r.route.toLowerCase().includes('chair')),
    'catalog chair routes include chair entries',
  );

  const libRes = JSON.parse(runCli(['catalog', '--kind', 'library', '--limit', '5', '--json']).stdout);
  ok(libRes.shown === 5 && libRes.routes.every((r) => r.domain === 'library'), 'catalog --kind library --limit 5 works');

  // Full `catalog --json` piped through a backpressured reader (> 64 KB) must not truncate on exit.
  const piped = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, 'catalog', '--json'], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.pause();
    const outChunks = [];
    const errChunks = [];
    child.stderr.on('data', (c) => errChunks.push(c));
    child.on('error', reject);
    const timer = setTimeout(() => {
      child.stdout.on('data', (c) => outChunks.push(c));
      child.stdout.resume();
    }, 150);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
      });
    });
  });
  ok(piped.code === 0, `piped catalog --json exits 0 (got ${piped.code}, stderr: ${piped.stderr})`);
  const pipedBytes = Buffer.byteLength(piped.stdout, 'utf8');
  ok(pipedBytes > 65536, `piped catalog --json exceeds 64 KB pipe buffer (got ${pipedBytes} bytes)`);
  const fullCatalog = JSON.parse(piped.stdout);
  ok(
    fullCatalog.total >= 700 && fullCatalog.shown === fullCatalog.total && fullCatalog.routes.length === fullCatalog.total,
    `piped catalog --json contains all ${fullCatalog.total} routes without truncation (got ${fullCatalog.routes.length})`,
  );
}

// ── 3. Audio Catalog & Plan ──────────────────────────────────────────────────

{
  const audioCat = JSON.parse(runCli(['audio', 'catalog', '--json']).stdout);
  ok(audioCat.soundsCount > 100 && audioCat.voicesCount >= 10, 'audio catalog returns sounds and voices');

  const rainCat = JSON.parse(runCli(['audio', 'catalog', 'rain', '--sounds', '--json']).stdout);
  ok(rainCat.soundsCount > 0 && rainCat.voicesCount === 0, 'audio catalog rain --sounds filters cleanly');
}

// ── 4. `nengine new` Scaffolding + Live Node Evaluation + Audio & Scene Audit

const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'nengine-cli-test-'));
try {
  if (process.platform !== 'win32') {
    const link = path.join(tmpDir, 'nengine');
    fs.symlinkSync(CLI_PATH, link);
    const linked = execFileSync(process.execPath, [link, 'version', '--json'], { encoding: 'utf8', cwd: tmpDir });
    ok(linked === runCli(['version', '--json']).stdout, 'npm-style executable link runs the same CLI');
  }
  const created = JSON.parse(
    runCli([
      'new',
      'temp_test_scene',
      '--template',
      'gothic-study',
      '--duration',
      '89',
      '--aspect',
      '9:16',
      '--dir',
      tmpDir,
      '--json',
    ]).stdout,
  );

  ok(created.ok === true && created.name === 'temp_test_scene', 'nengine new returns ok');
  ok(created.durationSec === 89 && created.width === 1080 && created.height === 1920, 'duration & 9:16 dimensions set');
  ok(fs.existsSync(created.files.scene), 'scaffolded scene .js exists');
  ok(fs.existsSync(created.files.studioDocument), 'scaffolded .studio.json exists');
  ok(fs.existsSync(created.files.cues), 'scaffolded cues.json exists');

  // Validate scaffolded .studio.json
  const loadedDoc = await loadStudioDocument(created.files.studioDocument);
  ok(loadedDoc.version === 1 && loadedDoc.scene === 'temp_test_scene.js', 'scaffolded .studio.json loads cleanly');

  // Audit scaffolded cues.json via CLI
  const cuesAudit = JSON.parse(runCli(['audio', 'audit', created.files.cues, '--loop', '--json']).stdout);
  ok(cuesAudit.ok === true && cuesAudit.kind === 'cues', 'scaffolded cues.json passes nengine audio audit');

  // Actually import and evaluate the scaffolded gothic-study scene in Node!
  ensureCaptureImportMap();
  const mod = await import(pathToFileURL(created.files.scene).href);
  ok(typeof mod.createStage === 'function', 'scaffolded scene exports createStage()');
  ok(typeof mod.createMotion === 'function', 'scaffolded scene exports createMotion()');
  ok(typeof mod.createScene === 'function', 'scaffolded scene exports createScene()');

  const built = mod.createScene({ width: 540, height: 960 });
  ok(built.totalFrames === 89 * 60, `scaffolded scene totalFrames === ${89 * 60}`);
  const sig0 = built.director.signature(0);
  const sigMid = built.director.signature(240);
  const sigEnd = built.director.signature(built.totalFrames - 1);
  const sig0Again = built.director.signature(0);
  ok(typeof sig0 === 'string' && sig0.length > 0, 'scaffolded scene evaluates frame 0 cleanly');
  ok(sig0 !== sigMid && sig0 !== sigEnd, 'scaffolded scene animates across frames');
  ok(sig0 === sig0Again, 'scaffolded scene seek-parity stable at frame 0');

  // Also test dialogue and blank templates scaffold & evaluate cleanly
  for (const tmpl of ['dialogue', 'blank']) {
    const res = JSON.parse(
      runCli(['new', `tmpl_${tmpl}`, '--template', tmpl, '--duration', '10', '--dir', tmpDir, '--json']).stdout,
    );
    const tMod = await import(pathToFileURL(res.files.scene).href);
    const tBuilt = tMod.createScene({ width: 640, height: 360 });
    const sA = tBuilt.director.signature(0);
    const sB = tBuilt.director.signature(0);
    ok(sA === sB && sA.length > 0, `template "${tmpl}" scaffolds and evaluates cleanly`);
  }

  // Test `nengine audit` with `--frames 10` + `--document` on scaffolded blank scene (clean pass -> exit 0)
  const blankDir = path.join(tmpDir, 'tmpl_blank');
  const blankAudit = JSON.parse(
    runCli([
      'audit',
      path.join(blankDir, 'tmpl_blank.js'),
      '--frames',
      '10',
      '--document',
      path.join(blankDir, 'tmpl_blank.studio.json'),
      '--json',
    ]).stdout,
  );
  ok(blankAudit.ok === true, 'nengine audit tmpl_blank.js --frames 10 --document passes cleanly');
  ok(blankAudit.seekParity && blankAudit.seekParity.ok === true, 'nengine audit verified seekParity with --document');

  // Test `nengine audit` on scaffolded gothic-study scene with `--frames 10` + `--document`
  const studyAudit = JSON.parse(
    runCli([
      'audit',
      created.files.scene,
      '--frames',
      '10',
      '--document',
      created.files.studioDocument,
      '--json',
    ]).stdout,
  );
  ok(studyAudit.ok === true, 'nengine audit temp_test_scene.js (gothic-study) --frames 10 --document passes all scene gates');
  ok(studyAudit.seekParity && studyAudit.seekParity.ok === true, 'nengine audit gothic-study verified seekParity');

  // ── 4b. `still` and `render` apply `--document` ────────────────────────────
  const blankScenePath = path.join(blankDir, 'tmpl_blank.js');
  const emptyDocPath = path.join(blankDir, 'tmpl_blank.studio.json');
  const overrideDocPath = path.join(blankDir, 'override.studio.json');
  const overrideDocPayload = {
    version: 1,
    scene: 'tmpl_blank.js',
    objects: { Artifact: { pos: [0.35, 0.25, 0], scale: 1.5 } },
    materials: { Artifact: { color: '#FF2080', roughness: 0.2 } },
    light: { exposure: 2.2 },
    camera: { azimuth: -55, halfHeight: 0.7 },
  };
  fs.writeFileSync(overrideDocPath, JSON.stringify(overrideDocPayload, null, 2));

  // Manifest contract: empty/null document keeps bit-identical hash; non-empty document changes manifestHash.
  ok((await resolveCaptureDocument(null)) === null, 'resolveCaptureDocument(null) is null');
  ok((await resolveCaptureDocument(emptyDocPath)) === null, 'resolveCaptureDocument(empty) is null');
  const resolvedDoc = await resolveCaptureDocument(overrideDocPath);
  ok(resolvedDoc?.materials?.Artifact?.color === '#FF2080', 'resolveCaptureDocument loads and normalizes studio document');

  const manifestBase = computeCaptureManifest({
    sceneAbs: blankScenePath,
    width: 160,
    height: 90,
    fps: 60,
    samples: 1,
    gopFrames: 120,
    startFrame: 0,
    endFrame: 4,
    extraArgs: buildCaptureExtraArgs({
      bitrate: 18_000_000,
      codec: 'avc1.640034',
      hardwareAcceleration: 'prefer-hardware',
      unitFrames: 240,
      theme: 'night_study',
      bake: true,
      shadowCaching: true,
      requireMetal: false,
      document: null,
    }),
  });
  const manifestEmpty = computeCaptureManifest({
    sceneAbs: blankScenePath,
    width: 160,
    height: 90,
    fps: 60,
    samples: 1,
    gopFrames: 120,
    startFrame: 0,
    endFrame: 4,
    extraArgs: buildCaptureExtraArgs({
      bitrate: 18_000_000,
      codec: 'avc1.640034',
      hardwareAcceleration: 'prefer-hardware',
      unitFrames: 240,
      theme: 'night_study',
      bake: true,
      shadowCaching: true,
      requireMetal: false,
      document: createEmptyDocument('tmpl_blank.js'),
    }),
  });
  const manifestWithDoc = computeCaptureManifest({
    sceneAbs: blankScenePath,
    width: 160,
    height: 90,
    fps: 60,
    samples: 1,
    gopFrames: 120,
    startFrame: 0,
    endFrame: 4,
    extraArgs: buildCaptureExtraArgs({
      bitrate: 18_000_000,
      codec: 'avc1.640034',
      hardwareAcceleration: 'prefer-hardware',
      unitFrames: 240,
      theme: 'night_study',
      bake: true,
      shadowCaching: true,
      requireMetal: false,
      document: resolvedDoc,
    }),
  });
  ok(manifestBase.manifestHash === manifestEmpty.manifestHash, 'empty studio document preserves default capture manifest hash');
  ok(manifestBase.manifestHash !== manifestWithDoc.manifestHash, 'non-empty studio document updates capture manifest hash');

  // Verify capture.html loads document, disables static bake for objects/materials, and invokes applyDocument().
  const captureHtmlSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'capture', 'capture.html'), 'utf8');
  ok(captureHtmlSrc.includes('applyDocument(built, document)'), 'capture.html applies studio document to built scene');

  // End-to-end CLI config.json forwarding check via fake browser (runs headless on every POSIX host).
  if (process.platform !== 'win32') {
    const fakeBrowser = path.join(tmpDir, 'fake_chrome.mjs');
    const capturedConfigPath = path.join(tmpDir, 'captured_config.json');
    fs.writeFileSync(
      fakeBrowser,
      `#!${process.execPath}
import fs from 'node:fs';
const pageUrl = process.argv.find((a) => /^https?:\\/\\//.test(a));
const u = new URL(pageUrl);
const configUrl = new URL('../../../config.json' + u.search, u);
const cfg = await (await fetch(configUrl)).json();
fs.writeFileSync(${JSON.stringify(capturedConfigPath)}, JSON.stringify(cfg));
const errUrl = new URL('../../../error' + u.search, u);
await fetch(errUrl, { method: 'POST', headers: { Origin: u.origin }, body: 'probe-done' });
`,
      { mode: 0o755 },
    );

    const runWithFakeChrome = (cliArgs) =>
      spawnSync(process.execPath, [CLI_PATH, ...cliArgs], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, NENGINE_CHROME_PATH: fakeBrowser },
      });

    for (const [label, cliArgs] of [
      ['still', ['still', blankScenePath, '--frame', '0', '--size', '160x90', '--samples', '1', '--document', overrideDocPath, '--out', path.join(tmpDir, 'fake_still.png')]],
      ['render', ['render', blankScenePath, '--range', '0:4', '--size', '160x90', '--samples', '1', '--workers', '1', '--document', overrideDocPath, '--out', path.join(tmpDir, 'fake_render.mp4')]],
    ]) {
      fs.rmSync(capturedConfigPath, { force: true });
      runWithFakeChrome(cliArgs);
      ok(fs.existsSync(capturedConfigPath), `nengine ${label} --document served config.json to browser worker`);
      const cfg = JSON.parse(fs.readFileSync(capturedConfigPath, 'utf8'));
      ok(
        cfg.document?.materials?.Artifact?.color === '#FF2080' &&
          cfg.document?.camera?.azimuth === -55 &&
          cfg.document?.light?.exposure === 2.2,
        `nengine ${label} --document forwards full studio document in config.json`,
      );
    }
  }

  // Real browser pixel proof for `nengine still --document` and `nengine render --document` when Chrome + ffmpeg are available.
  const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
  if (process.platform === 'darwin' && findChromeExecutable() && hasFfmpeg) {
    const stillBase = path.join(tmpDir, 'real_still_base.png');
    const stillDoc = path.join(tmpDir, 'real_still_doc.png');
    runCli(['still', blankScenePath, '--frame', '0', '--size', '160x90', '--samples', '1', '--out', stillBase]);
    runCli(['still', blankScenePath, '--frame', '0', '--size', '160x90', '--samples', '1', '--document', overrideDocPath, '--out', stillDoc]);

    const mp4Base = path.join(tmpDir, 'real_render_base.mp4');
    const mp4Doc = path.join(tmpDir, 'real_render_doc.mp4');
    runCli(['render', blankScenePath, '--range', '0:4', '--size', '160x90', '--samples', '1', '--workers', '1', '--out', mp4Base]);
    runCli(['render', blankScenePath, '--range', '0:4', '--size', '160x90', '--samples', '1', '--workers', '1', '--document', overrideDocPath, '--out', mp4Doc]);

    const decodeFirstRgb = (mediaPath) =>
      execFileSync('ffmpeg', ['-v', 'error', '-i', mediaPath, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {
        maxBuffer: 4 * 1024 * 1024,
      });
    const meanAbsDiff = (a, b) => {
      assert.equal(a.length, b.length);
      let sum = 0;
      for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
      return sum / a.length;
    };

    const stillDiff = meanAbsDiff(decodeFirstRgb(stillBase), decodeFirstRgb(stillDoc));
    const renderDiff = meanAbsDiff(decodeFirstRgb(mp4Base), decodeFirstRgb(mp4Doc));
    ok(stillDiff > 10, `nengine still --document visibly changes rendered PNG pixels (mean diff ${stillDiff.toFixed(2)})`);
    ok(renderDiff > 10, `nengine render --document visibly changes rendered MP4 pixels (mean diff ${renderDiff.toFixed(2)})`);
  }
} finally {
  await rm(tmpDir, { recursive: true, force: true });
}

// ── 5. Argument Parsing & Error Handling ─────────────────────────────────────

{
  runCli(['nonexistent_subcommand'], { expectCode: 2 });
  runCli(['audit'], { expectCode: 2 });
  runCli(['audit', 'does_not_exist_scene.js', '--json'], { expectCode: 1 });
  runCli(['new', '123_bad_name'], { expectCode: 2 });
  runCli(['new', 'good_name', '--template', 'unknown_template'], { expectCode: 2 });
  runCli(['still'], { expectCode: 2 });
  runCli(['sheet'], { expectCode: 2 });
  runCli(['render'], { expectCode: 2 });
  runCli(['audio', 'unknown_sub'], { expectCode: 2 });
  ok(true, 'all CLI invalid argument and missing-file cases return expected non-zero exit codes');
}

console.log(`[test_cli_nengine] PASS (${checks} checks)`);
