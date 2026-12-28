#!/usr/bin/env node
/**
 * NEngine Test Runner Suite (`scripts/run_tests.mjs`)
 *
 * Verifies discovery, realpath symlink handling, filtering, sharding, serial
 * scheduling for timed tests, output suppression on pass, bounded tail output
 * on failure, process-group cleanup (timeout, exit 0, SIGINT/SIGTERM), and
 * planted faults on temporary folders via `--dir` (never starts real suites).
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const RUNNER = path.resolve(__dirname, '..', 'scripts', 'run_tests.mjs');

let checks = 0;
const ok = (cond, msg) => { checks++; assert.ok(cond, msg); };
const eq = (a, b, msg) => { checks++; assert.equal(a, b, msg); };
const deepEq = (a, b, msg) => { checks++; assert.deepEqual(a, b, msg); };

const cleanupPids = new Set();

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function run(args, { timeout = 15000, cwd, env } = {}) {
  const childEnv = { ...process.env };
  delete childEnv.NENGINE_SKIP_NESTED;
  if (env) {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete childEnv[k];
      else childEnv[k] = v;
    }
  }
  const res = spawnSync(process.execPath, [RUNNER, ...args], {
    cwd,
    env: childEnv,
    encoding: 'utf8',
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    status: res.status,
    signal: res.signal,
    error: res.error || null,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    out: `${res.stdout || ''}\n${res.stderr || ''}`,
  };
}

function writeTest(dir, relPath, body) {
  const full = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body, 'utf8');
  return full;
}

function parseListedEntries(stdout) {
  const entries = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+(?:\.\d+)?)s\s+(parallel|serial)\s+(test_\S+\.mjs(?:\s+--part\s+\d+\/\d+)?)\s*$/);
    if (m) entries.push({ seconds: Number(m[1]), mode: m[2], name: m[3] });
  }
  return entries;
}

function parseListedFiles(stdout) {
  return parseListedEntries(stdout).map((e) => e.name);
}

async function waitForFile(filePath, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) {
      const text = fs.readFileSync(filePath, 'utf8').trim();
      if (text.length > 0) return text;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nengine-runner-test-'));

try {
  // ── 0. Default 20-minute timeout constant ──────────────────────────────────
  {
    const mod = await import(pathToFileURL(RUNNER).href);
    eq(mod.DEFAULT_LIMIT_SECONDS, 20 * 60, 'default per-file timeout must be 20 minutes (1200 s)');
  }

  // ── 1. Three passing files + ignored helper + ignored pixels/ + default jobs ─
  const passDir = path.join(tmpRoot, 'pass');
  writeTest(passDir, 'test_alpha.mjs', "console.log('ALPHA_HIDDEN_OUT');\n");
  writeTest(passDir, 'test_beta.mjs', "console.log('BETA_HIDDEN_OUT');\n");
  writeTest(passDir, 'test_gamma.mjs', "console.error('GAMMA_HIDDEN_ERR');\n");
  writeTest(passDir, 'helper.mjs', "throw new Error('helper.mjs must not run');\n");
  writeTest(passDir, 'pixels/test_pixels_ignored.mjs', "throw new Error('pixels/ must not run');\n");

  {
    // Omit --jobs to verify default jobs stay within [1, floor(availableParallelism()/2)]
    // regardless of live host free memory (hosted CI runners may cap below half cores).
    const expectedDefaultJobs = Math.max(1, Math.floor(os.availableParallelism() / 2));
    const res = run(['--dir', passDir]);
    eq(res.status, 0, `three passing files exit 0 with default jobs, got ${res.status}:\n${res.out}`);
    const okLines = res.stdout.split(/\r?\n/).filter((l) => /^ok\s+\d+(?:\.\d+)?s\s+test_\S+\.mjs/.test(l));
    eq(okLines.length, 3, `expected 3 ok lines, got:\n${res.stdout}`);
    const mJobs = /\bjobs=(\d+)\b/.exec(res.stdout);
    const reportedJobs = mJobs ? Number(mJobs[1]) : 0;
    ok(
      reportedJobs >= 1 && reportedJobs <= expectedDefaultJobs,
      `expected default jobs in [1, ${expectedDefaultJobs}], got ${reportedJobs} in:\n${res.stdout}`,
    );
    ok(!res.out.includes('ALPHA_HIDDEN_OUT'), 'passing stdout is not printed');
    ok(!res.out.includes('BETA_HIDDEN_OUT'), 'passing stdout is not printed');
    ok(!res.out.includes('GAMMA_HIDDEN_ERR'), 'passing stderr is not printed');
    ok(!res.out.includes('helper.mjs'), 'non-test helper ignored');
    ok(!res.out.includes('test_pixels_ignored.mjs'), 'pixels/ subdirectory ignored');

    // Deterministic job sizing from explicit readings (independent of live host free memory).
    const GiB = 1024 ** 3;
    const mod = await import(pathToFileURL(RUNNER).href);
    for (const c of [
      { name: 'roomy-16c-24GB', cores: 16, r: { totalBytes: 24 * GiB, freeBytes: 12 * GiB, pressure: 1, swapBytes: 0, idleCores: 12, busyCores: 2, ownBusyCores: 0 }, want: 8 },
      { name: 'hosted-4c-7GB-5GBfree', cores: 4, r: { totalBytes: 7 * GiB, freeBytes: 5.0 * GiB, pressure: 1, swapBytes: null, idleCores: 3, busyCores: 1, ownBusyCores: 0 }, want: 2 },
      { name: 'hosted-4c-7GB-3.5GBfree', cores: 4, r: { totalBytes: 7 * GiB, freeBytes: 3.5 * GiB, pressure: 1, swapBytes: null, idleCores: 3, busyCores: 1, ownBusyCores: 0 }, want: 1 },
      { name: 'pressure-2-caps-to-1', cores: 16, r: { totalBytes: 24 * GiB, freeBytes: 12 * GiB, pressure: 2, swapBytes: 0, idleCores: 12, busyCores: 2, ownBusyCores: 0 }, want: 1 },
      { name: 'tight-4GB-container', cores: 4, r: { totalBytes: 4 * GiB, freeBytes: 2.5 * GiB, pressure: 1, swapBytes: 0, idleCores: 3, busyCores: 1, ownBusyCores: 0 }, want: 1 },
    ]) {
      const gov = mod.createRunnerGovernor({ cores: c.cores, readings: () => c.r, clock: () => 0, log: () => {} });
      await gov.waitUntilFits();
      eq(gov.allowed(), c.want, `deterministic runner jobs (${c.name}): expected ${c.want}, got ${gov.allowed()}`);
      gov.stop();
    }
  }

  // ── 2a. Planted fault: file that exits 1 ───────────────────────────────────
  const exitDir = path.join(tmpRoot, 'fail_exit');
  writeTest(exitDir, 'test_p1.mjs', "console.log('PASS1_SILENT');\n");
  writeTest(exitDir, 'test_p2.mjs', "console.log('PASS2_SILENT');\n");
  writeTest(exitDir, 'test_p3.mjs', "console.log('PASS3_SILENT');\n");
  writeTest(exitDir, 'test_bad_exit.mjs', "console.log('EXIT1_STDOUT_MARKER');\nconsole.error('EXIT1_STDERR_MARKER');\nprocess.exit(1);\n");

  {
    const res = run(['--dir', exitDir, '--jobs', '2']);
    eq(res.status, 1, `exit-1 fault must exit 1, got ${res.status}`);
    ok(/^FAILED\s+\d+(?:\.\d+)?s\s+test_bad_exit\.mjs/m.test(res.out), `expected FAILED line for test_bad_exit.mjs:\n${res.out}`);
    ok(res.out.includes('EXIT1_STDOUT_MARKER'), 'failed test stdout is printed');
    ok(res.out.includes('EXIT1_STDERR_MARKER'), 'failed test stderr is printed');
    ok(!res.out.includes('PASS1_SILENT'), 'passing sibling stdout stays hidden');
    const okCount = res.stdout.split(/\r?\n/).filter((l) => /^ok\s+\d+(?:\.\d+)?s\s+test_p\d\.mjs/.test(l)).length;
    eq(okCount, 3, 'all 3 passing siblings still ran and printed ok');
  }

  // ── 2b. Planted fault: file that throws ────────────────────────────────────
  const throwDir = path.join(tmpRoot, 'fail_throw');
  writeTest(throwDir, 'test_ok1.mjs', "console.log('ok1');\n");
  writeTest(throwDir, 'test_ok2.mjs', "console.log('ok2');\n");
  writeTest(throwDir, 'test_ok3.mjs', "console.log('ok3');\n");
  writeTest(throwDir, 'test_bad_throw.mjs', "throw new Error('THROWN_FAULT_MARKER');\n");

  {
    const res = run(['--dir', throwDir, '--jobs', '2']);
    eq(res.status, 1, `thrown fault must exit 1, got ${res.status}`);
    ok(/^FAILED\s+\d+(?:\.\d+)?s\s+test_bad_throw\.mjs/m.test(res.out), `expected FAILED line for test_bad_throw.mjs:\n${res.out}`);
    ok(res.out.includes('THROWN_FAULT_MARKER'), 'thrown error stack is printed');
  }

  // ── 2c. Planted fault: death by signal (SIGKILL) ───────────────────────────
  const sigDir = path.join(tmpRoot, 'fail_signal');
  writeTest(sigDir, 'test_sigkill.mjs', "import fs from 'node:fs';\nfs.writeSync(1, 'BEFORE_SIGKILL\\n');\nprocess.kill(process.pid, 'SIGKILL');\n");
  {
    const res = run(['--dir', sigDir]);
    eq(res.status, 1, `signal-killed test must exit 1, got ${res.status}:\n${res.out}`);
    const sigPattern =
      process.platform === 'win32'
        ? /^FAILED\s+\d+(?:\.\d+)?s\s+test_sigkill\.mjs\s+\((?:signal SIGKILL|exit 1)\)/m
        : /^FAILED\s+\d+(?:\.\d+)?s\s+test_sigkill\.mjs\s+\(signal SIGKILL\)/m;
    ok(sigPattern.test(res.out), `expected signal SIGKILL failure:\n${res.out}`);
    ok(res.out.includes('BEFORE_SIGKILL'), 'output before signal death is printed');
  }

  // ── 2d. Planted fault: silent exit-0 ("ran nothing" safety net) ────────────
  const silentDir = path.join(tmpRoot, 'fail_silent');
  writeTest(silentDir, 'test_silent.mjs', 'export {};\n');
  writeTest(silentDir, 'test_whitespace.mjs', "console.log('   ');\n");
  {
    const res = run(['--dir', silentDir, '--jobs', '2']);
    eq(res.status, 1, `silent exit-0 tests must fail, got ${res.status}:\n${res.out}`);
    ok(/^FAILED\s+\d+(?:\.\d+)?s\s+test_silent\.mjs\s+\(no output/m.test(res.out), `expected no-output failure for test_silent.mjs:\n${res.out}`);
    ok(/^FAILED\s+\d+(?:\.\d+)?s\s+test_whitespace\.mjs\s+\(no output/m.test(res.out), `expected no-output failure for test_whitespace.mjs:\n${res.out}`);
  }

  // ── 2e. Planted fault: symlinked --dir and symlinked file with isMain guard ─
  const symRealDir = path.join(tmpRoot, 'sym_real');
  const guardedSource = (shouldFail) => `
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const isMain = process.argv[1] && norm(path.resolve(process.argv[1])) === norm(fileURLToPath(import.meta.url));
if (isMain) {
  console.log(${JSON.stringify(shouldFail ? 'GUARDED_FAIL_RAN' : 'GUARDED_PASS_RAN')});
  ${shouldFail ? "throw new Error('SYMLINK_ISMAIN_MUST_FAIL');" : ''}
}
`;
  const realFailFile = writeTest(symRealDir, 'test_guarded_fail.mjs', guardedSource(true));
  const realPassFile = writeTest(symRealDir, 'test_guarded_pass.mjs', guardedSource(false));
  const symDirLink = path.join(tmpRoot, 'sym_dir_link');
  fs.symlinkSync(symRealDir, symDirLink, process.platform === 'win32' ? 'junction' : undefined);

  {
    const res = run(['--dir', symDirLink, '--only', 'guarded_fail']);
    eq(res.status, 1, `symlinked --dir must execute isMain-guarded failing test, got ${res.status}:\n${res.out}`);
    ok(res.out.includes('SYMLINK_ISMAIN_MUST_FAIL'), `expected guarded throw through symlinked --dir:\n${res.out}`);

    const resPass = run(['--dir', symDirLink, '--only', 'guarded_pass']);
    eq(resPass.status, 0, `symlinked --dir executes isMain-guarded passing test:\n${resPass.out}`);
  }

  const tryFileSymlink = (target, linkPath) => {
    try {
      fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'file' : undefined);
      return true;
    } catch (err) {
      if (process.platform === 'win32' && (err?.code === 'EPERM' || err?.code === 'EACCES')) {
        return false;
      }
      throw err;
    }
  };

  const symFileDir = path.join(tmpRoot, 'sym_files');
  fs.mkdirSync(symFileDir, { recursive: true });
  if (
    tryFileSymlink(realFailFile, path.join(symFileDir, 'test_link_fail.mjs')) &&
    tryFileSymlink(realPassFile, path.join(symFileDir, 'test_link_pass.mjs'))
  ) {
    const res = run(['--dir', symFileDir, '--only', 'link_fail']);
    eq(res.status, 1, `symlinked test file must be discovered and fail isMain guard, got ${res.status}:\n${res.out}`);
    ok(res.out.includes('SYMLINK_ISMAIN_MUST_FAIL'), `expected guarded throw through symlinked file:\n${res.out}`);

    const resPass = run(['--dir', symFileDir, '--only', 'link_pass']);
    eq(resPass.status, 0, `symlinked passing test file runs cleanly:\n${resPass.out}`);
  }

  const brokenSymDir = path.join(tmpRoot, 'broken_sym');
  fs.mkdirSync(brokenSymDir, { recursive: true });
  if (tryFileSymlink(path.join(tmpRoot, 'does_not_exist_target.mjs'), path.join(brokenSymDir, 'test_broken.mjs'))) {
    const res = run(['--dir', brokenSymDir]);
    eq(res.status, 1, `broken symlink must exit 1, got ${res.status}`);
    ok(res.stderr.includes('[run_tests]'), `broken symlink prints clean [run_tests] error:\n${res.stderr}`);
  }

  // ── 2f. Planted fault: empty folder / unmatched filter / empty shard ───────
  const emptyDir = path.join(tmpRoot, 'empty');
  fs.mkdirSync(emptyDir, { recursive: true });
  {
    const res = run(['--dir', emptyDir]);
    eq(res.status, 1, `empty folder must exit 1, got ${res.status}`);
    const resList = run(['--dir', emptyDir, '--list']);
    eq(resList.status, 1, `empty folder with --list must exit 1, got ${resList.status}`);
  }

  const noMatchFilesDir = path.join(tmpRoot, 'no_test_files');
  writeTest(noMatchFilesDir, 'not_a_test.mjs', "console.log('x');\n");
  writeTest(noMatchFilesDir, 'pixels/test_nested.mjs', "console.log('x');\n");
  {
    const res = run(['--dir', noMatchFilesDir]);
    eq(res.status, 1, `folder without top-level test_*.mjs must exit 1, got ${res.status}`);
  }

  {
    const res = run(['--dir', passDir, '--only', 'no_such_suite']);
    eq(res.status, 1, `--only matching nothing must exit 1, got ${res.status}`);
    const resList = run(['--dir', passDir, '--only', 'no_such_suite', '--list']);
    eq(resList.status, 1, `--only matching nothing with --list must exit 1, got ${resList.status}`);
    const resOneGone = run(['--dir', passDir, '--only', 'alpha', '--only', 'no_such_suite']);
    eq(resOneGone.status, 1, `one --only name without a file must exit 1, got ${resOneGone.status}`);
    ok(resOneGone.stderr.includes('no_such_suite'), `the missing name is printed:\n${resOneGone.stderr}`);
    const resSkip = run(['--dir', passDir, '--skip', 'test_']);
    eq(resSkip.status, 1, `--skip removing all files must exit 1, got ${resSkip.status}`);
    // Empty shard fails on run, succeeds in --list.
    const resEmptyShard = run(['--dir', passDir, '--shard', '4/5']);
    eq(resEmptyShard.status, 1, `empty shard on run must exit 1, got ${resEmptyShard.status}:\n${resEmptyShard.out}`);
    ok(resEmptyShard.stderr.includes('[run_tests]'), `empty shard prints [run_tests] error:\n${resEmptyShard.stderr}`);
    const resEmptyShard2 = run(['--dir', passDir, '--only', 'alpha', '--shard', '2/2']);
    eq(resEmptyShard2.status, 1, `empty filtered shard on run must exit 1, got ${resEmptyShard2.status}`);
    const resEmptyShardList = run(['--dir', passDir, '--shard', '4/5', '--list']);
    eq(resEmptyShardList.status, 0, `empty shard in --list exits 0:\n${resEmptyShardList.out}`);
  }

  // ── 2g. Timeout + process-group cleanup (hang, grandchild, exit 0, detached) ─
  const hangDir = path.join(tmpRoot, 'hang');
  const gcHangPidFile = path.join(tmpRoot, 'gc_hang.pid');
  writeTest(hangDir, 'test_fast.mjs', "console.log('fast');\n");
  writeTest(
    hangDir,
    'test_never_ends.mjs',
    `
import { spawn } from 'node:child_process';
import fs from 'node:fs';
process.on('SIGTERM', () => {});
const gc = spawn(
  process.execPath,
  ['-e', "const fs = require('node:fs'); process.on('SIGTERM', () => {}); fs.writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000);", ${JSON.stringify(gcHangPidFile)}],
  { stdio: 'ignore' },
);
void gc;
while (!fs.existsSync(${JSON.stringify(gcHangPidFile)})) {}
fs.writeSync(1, 'HANG_STARTED\\n');
setInterval(() => {}, 1000);
`,
  );
  {
    const t0 = Date.now();
    const res = run(['--dir', hangDir, '--jobs', '2', '--limit', '1'], { timeout: 15000 });
    const elapsedMs = Date.now() - t0;
    const gcPid = fs.existsSync(gcHangPidFile) ? Number(fs.readFileSync(gcHangPidFile, 'utf8').trim()) : 0;
    if (gcPid > 0) cleanupPids.add(gcPid);
    eq(res.status, 1, `hung file must exit 1, got ${res.status}`);
    ok(/^FAILED\s+\d+(?:\.\d+)?s\s+test_never_ends\.mjs/m.test(res.out), `expected FAILED line for hung file:\n${res.out}`);
    ok(elapsedMs < 8000, `hung file should stop promptly after 1s limit, took ${elapsedMs} ms`);
    ok(res.out.includes('HANG_STARTED'), 'output captured before timeout is shown');
    ok(gcPid > 0 && !isPidAlive(gcPid), `non-detached grandchild (pid ${gcPid}) must be killed by process group on timeout`);
  }

  // Non-detached grandchild (SIGTERM-ignoring, stdio: 'ignore') spawned by a test that exits 0 must be reaped.
  const orphanDir = path.join(tmpRoot, 'orphan_exit0');
  const gcOrphanPidFile = path.join(tmpRoot, 'gc_orphan.pid');
  writeTest(
    orphanDir,
    'test_spawns_orphan.mjs',
    `
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const gc = spawn(
  process.execPath,
  ['-e', "const fs = require('node:fs'); process.on('SIGTERM', () => {}); fs.writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000);", ${JSON.stringify(gcOrphanPidFile)}],
  { stdio: 'ignore' },
);
void gc;
while (!fs.existsSync(${JSON.stringify(gcOrphanPidFile)})) {}
console.log('exiting 0 with lingering child');
process.exit(0);
`,
  );
  {
    const res = run(['--dir', orphanDir]);
    const gcPid = fs.existsSync(gcOrphanPidFile) ? Number(fs.readFileSync(gcOrphanPidFile, 'utf8').trim()) : 0;
    if (gcPid > 0) cleanupPids.add(gcPid);
    eq(res.status, 0, `exit-0 child-spawning test completes:\n${res.out}`);
    if (process.platform !== 'win32') {
      ok(gcPid > 0 && !isPidAlive(gcPid), `non-detached grandchild (pid ${gcPid}) must not survive after exit 0`);
    } else {
      ok(gcPid > 0, `exit-0 child-spawning test wrote grandchild pid (${gcPid})`);
    }
  }

  // Detached grandchild holding stdio open past --limit must NOT hang the runner forever.
  const detDir = path.join(tmpRoot, 'detached_stdio');
  const gcDetPidFile = path.join(tmpRoot, 'gc_det.pid');
  writeTest(
    detDir,
    'test_detached_stdio.mjs',
    `
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { detached: true, stdio: 'inherit' });
fs.writeFileSync(${JSON.stringify(gcDetPidFile)}, String(gc.pid));
gc.unref();
console.log('parent exiting while detached child holds stdio');
`,
  );
  {
    const t0 = Date.now();
    const res = run(['--dir', detDir, '--limit', '1'], { timeout: 6000 });
    const elapsedMs = Date.now() - t0;
    const gcPid = fs.existsSync(gcDetPidFile) ? Number(fs.readFileSync(gcDetPidFile, 'utf8').trim()) : 0;
    if (gcPid > 0) cleanupPids.add(gcPid);
    eq(res.error, null, `runner must not hang past --limit on detached stdio holder (err=${res.error?.code}, elapsed=${elapsedMs}ms)`);
    eq(res.status, 1, `detached stdio holder hitting --limit must fail, got ${res.status}:\n${res.out}`);
    ok(elapsedMs < 5000, `runner must end soon after --limit 1, took ${elapsedMs} ms`);
  }

  // ── 2h. SIGINT / SIGTERM to runner kills signal-ignoring children ──────────
  // POSIX delivers SIGINT/SIGTERM to the runner's JS handlers; on win32 child.kill()
  // calls TerminateProcess directly without delivering JS signals.
  if (process.platform !== 'win32') {
    for (const sig of ['SIGINT', 'SIGTERM']) {
      const intDir = path.join(tmpRoot, `interrupt_${sig}`);
      const childPidFile = path.join(tmpRoot, `child_${sig}.pid`);
      writeTest(
        intDir,
        'test_ignore_sig.mjs',
        `
import fs from 'node:fs';
process.on(${JSON.stringify(sig)}, () => {});
fs.writeFileSync(${JSON.stringify(childPidFile)}, String(process.pid));
console.log('ready');
setInterval(() => {}, 1000);
`,
      );
      const intEnv = { ...process.env };
      delete intEnv.NENGINE_SKIP_NESTED;
      const runnerChild = spawn(process.execPath, [RUNNER, '--dir', intDir], { env: intEnv, stdio: ['ignore', 'pipe', 'pipe'] });
      const childPid = Number(await waitForFile(childPidFile, 5000));
      cleanupPids.add(childPid);
      const exitPromise = new Promise((resolve) => runnerChild.on('close', (code, signal) => resolve({ code, signal })));
      runnerChild.kill(sig);
      const exited = await Promise.race([
        exitPromise,
        new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 5000)),
      ]);
      if (exited.timeout) {
        try { runnerChild.kill('SIGKILL'); } catch {}
      }
      const expectedCode = sig === 'SIGTERM' ? 143 : 130;
      eq(exited.code, expectedCode, `runner on ${sig} must exit ${expectedCode}, got ${JSON.stringify(exited)}`);
      ok(!isPidAlive(childPid), `${sig}-ignoring child (pid ${childPid}) must not survive runner ${sig}`);
    }
  }

  // ── 2i. Bounded output memory + truncation notice on large failure ─────────
  const bigDir = path.join(tmpRoot, 'big_output');
  writeTest(bigDir, 'test_z_sibling.mjs', "console.log('sibling ok');\n");
  writeTest(
    bigDir,
    'test_a_big_fail.mjs',
    `
process.stdout.write('HEAD_DROPPED_MARKER\\n');
const chunk = 'x'.repeat(65535) + '\\n';
for (let i = 0; i < 96; i++) process.stdout.write(chunk); // ~6 MiB
process.stdout.write('TAIL_KEPT_MARKER\\n');
process.exitCode = 1;
`,
  );
  {
    const res = run(['--dir', bigDir, '--jobs', '2']);
    eq(res.status, 1, `large failing test exits 1 cleanly (no crash), got ${res.status}`);
    ok(res.out.includes('TAIL_KEPT_MARKER'), 'tail of large failure output is preserved');
    ok(res.out.includes('bytes omitted'), `truncation notice must state omitted bytes:\n${res.out.slice(0, 500)}`);
    ok(!res.out.includes('HEAD_DROPPED_MARKER'), 'old head bytes beyond cap are dropped');
    ok(/^ok\s+\d+(?:\.\d+)?s\s+test_z_sibling\.mjs/m.test(res.stdout), 'sibling test completes alongside large failure');
  }

  // ── 2j. Planted faults: invalid CLI flags produce clean [run_tests] error ──
  for (const badArgs of [
    ['--dir', passDir, '--shard', '0/3'],
    ['--dir', passDir, '--shard', '4/3'],
    ['--dir', passDir, '--shard', 'bad'],
    ['--dir', passDir, '--jobs', '0'],
    ['--dir', passDir, '--limit', '0'],
    ['--dir', path.join(tmpRoot, 'does_not_exist')],
  ]) {
    const res = run(badArgs);
    eq(res.status, 1, `invalid args (${badArgs.join(' ')}) must exit 1, got ${res.status}`);
    ok(res.stderr.includes('[run_tests]'), `invalid args (${badArgs.join(' ')}) must print clean [run_tests] error, got:\n${res.stderr}`);
    ok(!res.stderr.includes('TypeError'), `invalid args (${badArgs.join(' ')}) must not crash with TypeError:\n${res.stderr}`);
  }

  // ── 3. Repeated --only and --skip ──────────────────────────────────────────
  {
    const res = run(['--dir', passDir, '--only', 'alpha', '--only', 'gamma', '--list']);
    eq(res.status, 0, `--only repeated exits 0:\n${res.out}`);
    deepEq(parseListedFiles(res.stdout).sort(), ['test_alpha.mjs', 'test_gamma.mjs'], 'repeated --only union');

    const res2 = run(['--dir', passDir, '--skip', 'alpha', '--skip', 'gamma', '--list']);
    eq(res2.status, 0, `--skip repeated exits 0:\n${res2.out}`);
    deepEq(parseListedFiles(res2.stdout).sort(), ['test_beta.mjs'], 'repeated --skip removes both');

    const res3 = run(['--dir', passDir, '--only', 'test_', '--skip', 'beta', '--list']);
    eq(res3.status, 0, `combined --only and --skip exits 0:\n${res3.out}`);
    deepEq(parseListedFiles(res3.stdout).sort(), ['test_alpha.mjs', 'test_gamma.mjs'], '--skip applies after --only');
  }

  // ── 4. Timed files (performance.now, assertPace, measurePace) run serially after parallel files ─
  const orderDir = path.join(tmpRoot, 'order');
  const logFile = path.join(tmpRoot, 'events.log');
  const sleepScript = (name, extraLine = '') => `
import fs from 'node:fs';
${extraLine}
const log = ${JSON.stringify(logFile)};
const t0 = Date.now();
fs.appendFileSync(log, JSON.stringify({ name: ${JSON.stringify(name)}, ev: 'start', t: t0 }) + '\\n');
await new Promise((r) => setTimeout(r, 120));
fs.appendFileSync(log, JSON.stringify({ name: ${JSON.stringify(name)}, ev: 'end', t: Date.now() }) + '\\n');
console.log(${JSON.stringify(name)});
`;
  const perfCall = `const _t = performance.${'now'}();`;
  // Name timed files alphabetically before parallel files so order only holds
  // when serial scheduling genuinely defers them until after the parallel phase.
  writeTest(orderDir, 'test_a_timed1.mjs', sleepScript('timed_a', perfCall));
  writeTest(orderDir, 'test_a_timed2.mjs', sleepScript('timed_b', `const assert${'Pace'} = () => {}; assert${'Pace'}();`));
  writeTest(orderDir, 'test_a_timed3.mjs', sleepScript('timed_c', `const measure${'Pace'} = () => {}; measure${'Pace'}();`));
  writeTest(orderDir, 'test_z_par1.mjs', sleepScript('par_a'));
  writeTest(orderDir, 'test_z_par2.mjs', sleepScript('par_b'));

  {
    const listRes = run(['--dir', orderDir, '--list']);
    eq(listRes.status, 0, `--list on orderDir exits 0:\n${listRes.out}`);
    ok(/parallel\s+test_z_par1\.mjs/.test(listRes.stdout), 'z_par1 listed as parallel');
    for (const k of [1, 2, 3]) ok(new RegExp(`serial\\s+test_a_timed${k}\\.mjs`).test(listRes.stdout), `a_timed${k} listed as serial`);

    const res = run(['--dir', orderDir, '--jobs', '2']);
    eq(res.status, 0, `orderDir run exits 0:\n${res.out}`);
    const events = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const idx = (name, ev) => events.findIndex((e) => e.name === name && e.ev === ev);
    const parDone = Math.max(idx('par_a', 'end'), idx('par_b', 'end'));
    const timedStart = Math.min(idx('timed_a', 'start'), idx('timed_b', 'start'));
    ok(parDone < timedStart, `timed files must start after all parallel files end (events: ${JSON.stringify(events)})`);
    const aStartsBeforeB = idx('timed_a', 'start') < idx('timed_b', 'start');
    const [first, second] = aStartsBeforeB ? ['timed_a', 'timed_b'] : ['timed_b', 'timed_a'];
    ok(
      idx(first, 'end') < idx(second, 'start'),
      `timed files must not overlap (events: ${JSON.stringify(events)})`,
    );
  }

  // ── 5. Sharding union for n = 1, 2, 3, 5 + strict longest-first LPT order ──
  const shardDir = path.join(tmpRoot, 'shards');
  const shardFiles = [
    'test_smoking_sticks.mjs',
    'test_indoor_settings.mjs',
    'test_body_gate.mjs',
    'test_tea.mjs',
    'test_unknown_a.mjs',
    'test_unknown_b.mjs',
    'test_unknown_c.mjs',
  ];
  for (const name of shardFiles) {
    writeTest(shardDir, name, "console.log('ok');\n");
  }

  for (const dirInfo of [
    { label: '7-file', dir: shardDir, expected: [...shardFiles].sort() },
    { label: '3-file', dir: passDir, expected: ['test_alpha.mjs', 'test_beta.mjs', 'test_gamma.mjs'] },
  ]) {
    for (const n of [1, 2, 3, 5]) {
      const seen = [];
      const perShard = [];
      const totals = [];
      for (let i = 1; i <= n; i++) {
        const res = run(['--dir', dirInfo.dir, '--shard', `${i}/${n}`, '--list']);
        eq(res.status, 0, `${dirInfo.label} --shard ${i}/${n} --list exits 0:\n${res.out}`);
        const entries = parseListedEntries(res.stdout);
        perShard.push(entries.map((e) => e.name));
        seen.push(...entries.map((e) => e.name));
        totals.push(entries.reduce((sum, e) => sum + e.seconds, 0));
        // Within each shard, parallel entries must stay longest-first.
        const parSecs = entries.filter((e) => e.mode === 'parallel').map((e) => e.seconds);
        for (let k = 1; k < parSecs.length; k++) {
          ok(parSecs[k - 1] >= parSecs[k], `${dirInfo.label} shard ${i}/${n} must list longest-first: ${parSecs}`);
        }
      }
      eq(seen.length, dirInfo.expected.length, `${dirInfo.label} n=${n}: total count matches without duplicates`);
      deepEq([...seen].sort(), dirInfo.expected, `${dirInfo.label} n=${n}: union holds every file once`);
      if (dirInfo.label === '7-file' && n === 3) {
        const heavy = ['test_smoking_sticks.mjs', 'test_indoor_settings.mjs', 'test_body_gate.mjs'];
        const heavyShards = new Set(heavy.map((f) => perShard.findIndex((s) => s.includes(f))));
        eq(heavyShards.size, 3, `n=3 LPT puts 3 heaviest files on 3 different shards: ${JSON.stringify(perShard)}`);
        // LPT puts 51.8 + 3 = 54.8, 44.1 + 3 + 3 = 50.1, 37.0 + 34.2 = 71.2 (max <= 75).
        // Shortest-first would pile 3 + 34.2 + 51.8 = 89.0 onto shard 1.
        ok(Math.max(...totals) <= 75, `n=3 LPT max shard total must be <= 75s, got ${totals.map((t) => t.toFixed(1))}`);
      }
    }
  }

  // End-to-end execution across shards on 3-file folder (also from another cwd)
  {
    const ran = [];
    for (const shard of ['1/2', '2/2']) {
      const res = run(['--dir', passDir, '--shard', shard, '--jobs', '2'], { cwd: tmpRoot });
      eq(res.status, 0, `run --shard ${shard} from external cwd exits 0:\n${res.out}`);
      for (const line of res.stdout.split(/\r?\n/)) {
        const m = line.match(/^ok\s+\d+(?:\.\d+)?s\s+(test_\S+\.mjs)/);
        if (m) ran.push(m[1]);
      }
    }
    deepEq(ran.sort(), ['test_alpha.mjs', 'test_beta.mjs', 'test_gamma.mjs'], 'executing shards 1/2 + 2/2 runs every file once');
  }

  // ── 6. Nested suite deduplication (`NENGINE_SKIP_NESTED`) ──────────────────
  const nestedDir = path.join(tmpRoot, 'nested');
  const nestedLog = path.join(tmpRoot, 'nested_exec.log');
  const childCode = (file, shouldFail = false) => `
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export async function runChild() {
  fs.appendFileSync(${JSON.stringify(nestedLog)}, ${JSON.stringify(file)} + '\\n');
  console.log(${JSON.stringify('ran ' + file)});
  ${shouldFail ? 'process.exit(1);' : ''}
}
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runChild();
`;
  writeTest(nestedDir, 'test_child_a.mjs', childCode('test_child_a.mjs'));
  writeTest(nestedDir, 'test_child_b.mjs', childCode('test_child_b.mjs'));
  writeTest(
    nestedDir,
    'test_parent.mjs',
    `
import fs from 'node:fs';
const skip = new Set((process.env.NENGINE_SKIP_NESTED || '').split(',').map((s) => s.trim()).filter(Boolean));
const skipped = [];
async function runNested(file) {
  if (skip.has('*') || skip.has(file)) {
    skipped.push(file);
    console.log('skipped here, runs on its own: ' + file);
    return;
  }
  const mod = await import('./' + file);
  await mod.runChild();
}
fs.appendFileSync(${JSON.stringify(nestedLog)}, 'test_parent.mjs\\n');
await runNested('test_child_a.mjs');
await runNested('test_child_b.mjs');
if (skipped.length > 0) console.log(skipped.length + ' nested suite(s) skipped here (run on their own)');
console.log('ran test_parent.mjs');
`,
  );

  // 6a. Standalone parent without skip runs parent + both children
  {
    fs.writeFileSync(nestedLog, '', 'utf8');
    const cleanEnv = { ...process.env };
    delete cleanEnv.NENGINE_SKIP_NESTED;
    const standalone = spawnSync(process.execPath, [path.join(nestedDir, 'test_parent.mjs')], {
      env: cleanEnv,
      encoding: 'utf8',
    });
    eq(standalone.status, 0, `standalone parent exits 0:\n${standalone.stdout}\n${standalone.stderr}`);
    const withoutSkip = fs.readFileSync(nestedLog, 'utf8').trim().split('\n');
    deepEq([...withoutSkip].sort(), ['test_child_a.mjs', 'test_child_b.mjs', 'test_parent.mjs'], 'standalone parent executes all 3 suites');
    ok(!standalone.stdout.includes('skipped here, runs on its own:'), 'standalone parent skips nothing');

    // 6b. Runner on full folder deduplicates: exact same set executed, each exactly once
    fs.writeFileSync(nestedLog, '', 'utf8');
    const full = run(['--dir', nestedDir, '--jobs', '2'], { env: { NENGINE_SKIP_NESTED: undefined } });
    eq(full.status, 0, `runner on nestedDir exits 0:\n${full.out}`);
    const withSkip = fs.readFileSync(nestedLog, 'utf8').trim().split('\n');
    eq(withSkip.length, 3, `runner with skip executes each suite exactly once, got: ${JSON.stringify(withSkip)}`);
    deepEq([...withSkip].sort(), [...withoutSkip].sort(), 'executed suite set with skip equals set without skip');

    // 6c. Runner on single file (`--only parent`) does not skip children
    fs.writeFileSync(nestedLog, '', 'utf8');
    const onlyParent = run(['--dir', nestedDir, '--only', 'parent'], { env: { NENGINE_SKIP_NESTED: undefined } });
    eq(onlyParent.status, 0, `runner --only parent exits 0:\n${onlyParent.out}`);
    const singleRun = fs.readFileSync(nestedLog, 'utf8').trim().split('\n');
    deepEq([...singleRun].sort(), [...withoutSkip].sort(), 'runner --only parent executes all nested children');

    // 6d. Explicit skip list naming a suite that did not run in this invocation MUST fail
    const badSkip = run(['--dir', nestedDir, '--only', 'parent'], { env: { NENGINE_SKIP_NESTED: 'test_child_a.mjs' } });
    eq(badSkip.status, 1, `skip list naming unrun suite must fail, got ${badSkip.status}:\n${badSkip.out}`);
    ok(badSkip.stderr.includes('test_child_a.mjs'), `stderr must name unverified skipped suite:\n${badSkip.stderr}`);

    // 6e. Wildcard '*' allows cross-job skip (as used in ci.yml)
    fs.writeFileSync(nestedLog, '', 'utf8');
    const starRun = run(['--dir', nestedDir, '--only', 'parent'], { env: { NENGINE_SKIP_NESTED: '*' } });
    eq(starRun.status, 0, `NENGINE_SKIP_NESTED='*' on --only parent exits 0:\n${starRun.out}`);
    deepEq(fs.readFileSync(nestedLog, 'utf8').trim().split('\n'), ['test_parent.mjs'], "NENGINE_SKIP_NESTED='*' skips children");

    // 6f. Skipping prints exact message and count when invoked directly
    const directSkip = spawnSync(process.execPath, [path.join(nestedDir, 'test_parent.mjs')], {
      env: { ...cleanEnv, NENGINE_SKIP_NESTED: 'test_child_a.mjs,test_child_b.mjs' },
      encoding: 'utf8',
    });
    eq(directSkip.status, 0, 'direct skip exits 0');
    ok(directSkip.stdout.includes('skipped here, runs on its own: test_child_a.mjs'), 'prints exact skip line for child_a');
    ok(directSkip.stdout.includes('skipped here, runs on its own: test_child_b.mjs'), 'prints exact skip line for child_b');
    ok(directSkip.stdout.includes('2 nested suite(s) skipped here'), 'prints skipped count at end');
  }

  // 6g. Skip list naming a suite that ran and failed MUST fail skip verification too
  const nestedFailDir = path.join(tmpRoot, 'nested_fail');
  writeTest(nestedFailDir, 'test_child_bad.mjs', childCode('test_child_bad.mjs', true));
  writeTest(
    nestedFailDir,
    'test_parent_bad.mjs',
    `
const skip = new Set((process.env.NENGINE_SKIP_NESTED || '').split(',').map((s) => s.trim()).filter(Boolean));
if (skip.has('test_child_bad.mjs')) {
  console.log('skipped here, runs on its own: test_child_bad.mjs');
} else {
  const mod = await import('./test_child_bad.mjs');
  await mod.runChild();
}
console.log('parent finished');
`,
  );
  {
    const res = run(['--dir', nestedFailDir, '--jobs', '2'], { env: { NENGINE_SKIP_NESTED: undefined } });
    eq(res.status, 1, `failing skipped child must fail runner:\n${res.out}`);
    ok(res.stderr.includes('test_child_bad.mjs'), `runner must report unverified skip for failing child:\n${res.stderr}`);
  }

  // 6h. Real suite list proof: every runNested() target in real tests/ is in run_tests --list
  {
    const realTestsDir = path.resolve(__dirname);
    const listRes = run(['--list'], { env: { NENGINE_SKIP_NESTED: undefined } });
    eq(listRes.status, 0, `real --list exits 0:\n${listRes.out}`);
    const topLevel = new Set(parseListedFiles(listRes.stdout));
    const checkNestedTargets = (hostFile, expectedMin) => {
      const src = fs.readFileSync(path.join(realTestsDir, hostFile), 'utf8');
      const targets = [...src.matchAll(/\brunNested\(\s*'(test_[^']+\.mjs)'/g)].map((m) => m[1]);
      ok(targets.length >= expectedMin, `${hostFile} should declare >= ${expectedMin} runNested() suites, found ${targets.length}`);
      const missing = targets.filter((t) => !topLevel.has(t));
      deepEq(missing, [], `every nested suite in ${hostFile} must appear in top-level --list`);
      // Union with skip (topLevel) equals union without skip (topLevel U targets).
      const withoutSkipSet = new Set([...topLevel, ...targets]);
      deepEq([...topLevel].sort(), [...withoutSkipSet].sort(), `${hostFile}: executed suite set with and without skip is identical`);
    };
    checkNestedTargets('test_library_integrity.mjs', 32);
    checkNestedTargets('test_spatial_audit.mjs', 3);
  }

  // ── 7. Multi-part suites (`PART_PLAN` & `--all-parts`) ────────────────────
  const partsDir = path.join(tmpRoot, 'parts_suite');
  const partsLog = path.join(tmpRoot, 'parts.log');
  const splitPlan = JSON.stringify({
    total: 5,
    ordinary: [1, 2],
    partSeconds: [25, 2, 2, 2, 2],
    ordinarySummary: '2 parts covering every activity once',
    omittedSummary: 'extra figure outfits',
    meta: { nested: '{ok}' },
  });
  writeTest(
    partsDir,
    'test_split.mjs',
    [
      "import fs from 'node:fs';",
      "import { fileURLToPath } from 'node:url';",
      `export const PART_PLAN = Object.freeze(${splitPlan});`,
      "const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);",
      'const isMain = process.argv[1] && norm(fs.realpathSync(process.argv[1])) === norm(fs.realpathSync(fileURLToPath(import.meta.url)));',
      'if (isMain) {',
      "  const idx = process.argv.indexOf('--part');",
      "  const part = idx >= 0 ? process.argv[idx + 1] : 'none';",
      `  fs.appendFileSync(${JSON.stringify(partsLog)}, part + '\\n');`,
      "  console.log('ran part ' + part);",
      '  if (process.env.FAIL_PART === part) process.exit(1);',
      '}',
    ].join('\n') + '\n',
  );

  {
    // 7a. Ordinary --list shows only ordinary parts, per-part partSeconds, and explicit Omitted notice
    const listOrd = run(['--dir', partsDir, '--list']);
    eq(listOrd.status, 0, `PART_PLAN ordinary --list exits 0:\n${listOrd.out}`);
    ok(/\b25\.0s\s+parallel\s+test_split\.mjs --part 1\/5/.test(listOrd.stdout),
      `ordinary --list uses partSeconds[0] (25.0s):\n${listOrd.stdout}`);
    ok(/\b2\.0s\s+parallel\s+test_split\.mjs --part 2\/5/.test(listOrd.stdout),
      `ordinary --list uses partSeconds[1] (2.0s):\n${listOrd.stdout}`);
    ok(!listOrd.stdout.includes('test_split.mjs --part 3/5'), 'ordinary --list omits part 3/5');
    ok(listOrd.stdout.includes('Omitted (ordinary run):') && listOrd.stdout.includes('selects 2/5 parts')
      && listOrd.stdout.includes('extra figure outfits') && listOrd.stdout.includes('--all-parts'),
      `ordinary --list states what was omitted:\n${listOrd.stdout}`);

    // 7b. --all-parts --list shows all 5 parts, NO Omitted notice, and partSeconds drives LPT shard balance
    const listAll = run(['--dir', partsDir, '--all-parts', '--list']);
    eq(listAll.status, 0, `PART_PLAN --all-parts --list exits 0:\n${listAll.out}`);
    for (let p = 1; p <= 5; p++) {
      ok(listAll.stdout.includes(`test_split.mjs --part ${p}/5`), `--all-parts --list includes part ${p}/5`);
    }
    ok(!listAll.stdout.includes('Omitted (ordinary run):'), '--all-parts --list has no omitted notice');
    const sh1List = run(['--dir', partsDir, '--all-parts', '--shard', '1/2', '--list']);
    const sh2List = run(['--dir', partsDir, '--all-parts', '--shard', '2/2', '--list']);
    eq(sh1List.status, 0, '--all-parts --shard 1/2 --list exits 0');
    eq(sh2List.status, 0, '--all-parts --shard 2/2 --list exits 0');
    // With partSeconds [25, 2, 2, 2, 2], LPT puts part 1 (25s) alone on shard 1/2 and parts 2..5 (8s) on shard 2/2.
    deepEq(parseListedFiles(sh1List.stdout), ['test_split.mjs --part 1/5'], 'partSeconds LPT puts 25s part 1 alone on shard 1/2');
    deepEq(parseListedFiles(sh2List.stdout).sort(), [
      'test_split.mjs --part 2/5',
      'test_split.mjs --part 3/5',
      'test_split.mjs --part 4/5',
      'test_split.mjs --part 5/5',
    ], 'partSeconds LPT puts four 2s parts together on shard 2/2');

    // 7c. Ordinary execution runs only parts 1/5 & 2/5 and prints Omitted notice
    fs.writeFileSync(partsLog, '', 'utf8');
    const runOrd = run(['--dir', partsDir, '--jobs', '2']);
    eq(runOrd.status, 0, `PART_PLAN ordinary run exits 0:\n${runOrd.out}`);
    deepEq(fs.readFileSync(partsLog, 'utf8').trim().split('\n').sort(), ['1/5', '2/5'], 'ordinary run executes only ordinary parts');
    ok(runOrd.stdout.includes('Omitted (ordinary run):') && runOrd.stdout.includes('ran 2/5 parts') && runOrd.stdout.includes('left out 3 part(s)'),
      `ordinary run prints omitted parts:\n${runOrd.stdout}`);

    // 7d. Sharded ordinary --list and run use "ordinary cover uses K/N parts" wording (never "ran K/N parts")
    const ordShardList = run(['--dir', partsDir, '--shard', '1/2', '--list']);
    eq(ordShardList.status, 0, `sharded ordinary --list exits 0:\n${ordShardList.out}`);
    ok(ordShardList.stdout.includes('Omitted (ordinary run): test_split.mjs ordinary cover uses 2/5 parts'),
      `sharded ordinary --list uses honest shard wording:\n${ordShardList.stdout}`);
    ok(!ordShardList.stdout.includes('selects 2/5 parts'), 'sharded ordinary --list does not claim shard selects all 2/5 parts');

    const ordShardRun = run(['--dir', partsDir, '--shard', '1/2', '--jobs', '1']);
    eq(ordShardRun.status, 0, `sharded ordinary run exits 0:\n${ordShardRun.out}`);
    ok(ordShardRun.stdout.includes('Omitted (ordinary run): test_split.mjs ordinary cover uses 2/5 parts'),
      `sharded ordinary run uses honest shard wording:\n${ordShardRun.stdout}`);
    ok(!ordShardRun.stdout.includes('ran 2/5 parts'), 'sharded ordinary run does not claim shard ran all 2/5 parts');

    // 7e. --all-parts execution runs all 5 parts with no omitted notice
    fs.writeFileSync(partsLog, '', 'utf8');
    const runAll = run(['--dir', partsDir, '--all-parts', '--jobs', '2']);
    eq(runAll.status, 0, `PART_PLAN --all-parts run exits 0:\n${runAll.out}`);
    deepEq(fs.readFileSync(partsLog, 'utf8').trim().split('\n').sort(), ['1/5', '2/5', '3/5', '4/5', '5/5'], '--all-parts runs every part');
    ok(!runAll.stdout.includes('Omitted (ordinary run):'), '--all-parts run prints no omitted notice');

    // 7f. Sharding distributes expanded parts across shards cleanly
    fs.writeFileSync(partsLog, '', 'utf8');
    for (const sh of ['1/2', '2/2']) {
      const sRes = run(['--dir', partsDir, '--all-parts', '--shard', sh, '--jobs', '2']);
      eq(sRes.status, 0, `PART_PLAN --all-parts --shard ${sh} exits 0:\n${sRes.out}`);
    }
    deepEq(fs.readFileSync(partsLog, 'utf8').trim().split('\n').sort(), ['1/5', '2/5', '3/5', '4/5', '5/5'], 'shards cover all 5 parts once');

    // 7g. Failure in one part fails the runner and prints that part's name
    const failPart = run(['--dir', partsDir, '--all-parts', '--jobs', '2'], { env: { FAIL_PART: '4/5' } });
    eq(failPart.status, 1, 'failure in part 4/5 fails runner');
    ok(/FAILED.*test_split\.mjs --part 4\/5/.test(failPart.out), `failed part named cleanly:\n${failPart.out}`);

    // 7h. Malformed PART_PLAN (duplicate ordinary or non-array ordinary) refuses cleanly
    const badPartDir = path.join(tmpRoot, 'bad_part_plan');
    writeTest(badPartDir, 'test_bad_plan.mjs', 'export const PART_PLAN = Object.freeze({"total":3,"ordinary":[1,1]});\n');
    const badPlanRes = run(['--dir', badPartDir, '--list']);
    eq(badPlanRes.status, 1, 'duplicate ordinary part numbers fail cleanly');
    ok(badPlanRes.stderr.includes('[run_tests]'), `duplicate part plan prints [run_tests] error:\n${badPlanRes.stderr}`);

    const badOrdTypeDir = path.join(tmpRoot, 'bad_ord_type');
    writeTest(badOrdTypeDir, 'test_bad_ord.mjs', 'export const PART_PLAN = Object.freeze({"total":3,"ordinary":5});\n');
    const badOrdTypeRes = run(['--dir', badOrdTypeDir, '--list']);
    eq(badOrdTypeRes.status, 1, 'non-array PART_PLAN.ordinary fails cleanly instead of falling back');
    ok(badOrdTypeRes.stderr.includes('[run_tests]'), `non-array ordinary prints [run_tests] error:\n${badOrdTypeRes.stderr}`);

    // 7i. Runner never accepts --write-list or --write-worker
    const writeFlagRes = run(['--dir', partsDir, '--write-list']);
    eq(writeFlagRes.status, 1, 'runner rejects --write-list');
    ok(writeFlagRes.stderr.includes('[run_tests]'), `runner rejection prints [run_tests] error:\n${writeFlagRes.stderr}`);
    const workerFlagRes = run(['--dir', partsDir, '--write-worker']);
    eq(workerFlagRes.status, 1, 'runner rejects --write-worker');
  }

  console.log(`Runner test checks: ${checks}/${checks} passed`);
  console.log('TEST RUNNER SUITE PASSED 100%');
} finally {
  for (const pid of cleanupPids) {
    try { process.kill(pid, 'SIGKILL'); } catch {}
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
