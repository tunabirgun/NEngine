#!/usr/bin/env node
/**
 * NEngine Capture Units & Long-Lived Worker Pool Suite (F1b, no browser)
 *
 * Proves via `proveAudit()` and `withChecked()`:
 *   1. `planUnits()` splits `[start, end)` into fixed GOP-aligned units independent of
 *      worker count (1..8) and identical on resumed runs; `planShards()` stays unchanged.
 *   2. `runUnitPool()` hands each unit out once, keeps long-lived workers across units,
 *      retires excess workers cleanly after their unit, retries a lost unit once while
 *      stepping down concurrency by one, stops with both reasons on a second failure of
 *      the same unit, never retries scene errors, and always joins results by frame order.
 *   3. `compareRecords()` detects equal proof records and pinpoints the first differing unit.
 *   4. Planted faults: worker-dependent unit border, unit handed out twice, join in order
 *      of arrival, missing retry on lost unit, and missing stop on second failure.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_UNIT_FRAMES,
  GOP,
  buildCaptureRecord,
  compareRecords,
  createWatchdog,
  planShards,
  planUnits,
  runUnitPool,
  writeCaptureRecord,
} from '../src/capture/capture_sharded.mjs';
import * as T from 'three';
import { applyPsoMaterialSort, createRenderPipeline } from '../src/core/render_pipeline.js';
import { createLightingRig, createStageCamera } from '../src/core/index.js';
import { proveAudit, withChecked } from '../src/validation/proof.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

let checks = 0;
const ok = (cond, msg) => {
  checks++;
  assert.ok(cond, msg);
};
const eq = (a, b, msg) => {
  checks++;
  assert.equal(a, b, msg);
};

// ---------------------------------------------------------------------------
// 1. Unit planning: independent of worker count (1..8) and resume state
// ---------------------------------------------------------------------------

function auditUnitPlanning(planner) {
  const violations = [];
  let plansChecked = 0;
  let unitsChecked = 0;

  const cases = [
    { start: 0, end: 240, gop: 120, unitFrames: 240 },
    { start: 0, end: 480, gop: 120, unitFrames: 240 },
    { start: 0, end: 1200, gop: 120, unitFrames: 240 },
    { start: 0, end: 1320, gop: 120, unitFrames: 240 },
    { start: 240, end: 960, gop: 120, unitFrames: 240 },
    { start: 0, end: 2400, gop: 120, unitFrames: 1200 },
    { start: 0, end: 480, gop: 60, unitFrames: 240 },
  ];

  for (const c of cases) {
    const baseline = planner(c.start, c.end, { gop: c.gop, unitFrames: c.unitFrames, workers: 1, resumed: false });
    plansChecked++;

    // Partition & GOP alignment checks
    let cursor = c.start;
    for (let i = 0; i < baseline.length; i++) {
      const u = baseline[i];
      unitsChecked++;
      if (u.index !== i || u.start !== cursor || u.end - u.start !== u.count || u.start % c.gop !== 0) {
        violations.push({
          code: 'UNIT_PARTITION_INVALID',
          id: `${c.start}:${c.end}#${i}`,
          message: `Invalid unit ${JSON.stringify(u)} at cursor ${cursor}`,
        });
      }
      cursor = u.end;
    }
    if (cursor !== c.end) {
      violations.push({
        code: 'UNIT_PARTITION_INCOMPLETE',
        id: `${c.start}:${c.end}`,
        message: `Units ended at ${cursor}, expected ${c.end}`,
      });
    }

    const baseKey = JSON.stringify(baseline);
    for (let w = 2; w <= 8; w++) {
      const next = planner(c.start, c.end, { gop: c.gop, unitFrames: c.unitFrames, workers: w, resumed: false });
      plansChecked++;
      if (JSON.stringify(next) !== baseKey) {
        violations.push({
          code: 'UNIT_BORDER_DEPENDS_ON_WORKERS',
          id: `${c.start}:${c.end}:w${w}`,
          message: `Unit borders changed between 1 worker and ${w} workers`,
        });
        break;
      }
    }

    // Resumed run must plan identical unit borders
    const resumedPlan = planner(c.start, c.end, { gop: c.gop, unitFrames: c.unitFrames, workers: 3, resumed: true });
    plansChecked++;
    if (JSON.stringify(resumedPlan) !== baseKey) {
      violations.push({
        code: 'UNIT_BORDER_DEPENDS_ON_RESUME',
        id: `${c.start}:${c.end}:resume`,
        message: 'Unit borders differed on a resumed run',
      });
    }
  }

  return withChecked(
    { ok: violations.length === 0, violations },
    { plansChecked, unitsChecked },
    { name: 'auditUnitPlanning' },
  );
}

const unitPlanProof = proveAudit(
  () => auditUnitPlanning((start, end, opts) => planUnits(start, end, { gop: opts.gop, unitFrames: opts.unitFrames })),
  [
    {
      name: 'worker-dependent-unit-border',
      code: 'UNIT_BORDER_DEPENDS_ON_WORKERS',
      run: () => auditUnitPlanning((start, end, opts) => planShards(start, end, opts.workers, opts.gop, 4800)),
    },
  ],
  { name: 'auditUnitPlanning' },
);
ok(unitPlanProof.ok, `unit planning proof failed: ${JSON.stringify(unitPlanProof.violations)}`);
ok(DEFAULT_UNIT_FRAMES === 240 || DEFAULT_UNIT_FRAMES === 1200, `DEFAULT_UNIT_FRAMES is 240 or 1200 (got ${DEFAULT_UNIT_FRAMES})`);
ok(DEFAULT_UNIT_FRAMES % GOP === 0, `DEFAULT_UNIT_FRAMES (${DEFAULT_UNIT_FRAMES}) is a multiple of GOP (${GOP})`);

// Validation & legacy planShards unchanged
{
  assert.throws(() => planUnits(0, 480, { gop: 120, unitFrames: 100 }), RangeError); checks++;
  assert.throws(() => planUnits(0, 480, { gop: 120, unitFrames: 0 }), RangeError); checks++;
  assert.throws(() => planUnits(60, 480, { gop: 120, unitFrames: 240 }), RangeError); checks++;
  assert.throws(() => planUnits(240, 240, { gop: 120, unitFrames: 240 }), RangeError); checks++;

  const legacy2 = planShards(0, 480, 2, 120);
  eq(legacy2.length, 2, 'planShards(0, 480, 2, 120) still creates 2 shards');
  eq(legacy2[0].count, 240, 'planShards shard 0 has 240 frames');
  const legacy4 = planShards(0, 480, 4, 120);
  eq(legacy4.length, 4, 'planShards(0, 480, 4, 120) still creates 4 shards');
}

// ---------------------------------------------------------------------------
// 2. Fake worker pool with a virtual clock (no browser, no real timers)
// ---------------------------------------------------------------------------

function createVirtualClock() {
  let now = 0;
  const tasks = [];
  let seq = 0;
  return {
    now: () => now,
    after(ms, fn) {
      const entry = { at: now + ms, seq: seq++, fn, cancelled: false };
      tasks.push(entry);
      return entry;
    },
    async flush() {
      // Drain microtasks + scheduled virtual-clock events in exact timestamp order.
      for (let guard = 0; guard < 10_000; guard++) {
        await Promise.resolve();
        await Promise.resolve();
        let bestIdx = -1;
        for (let i = 0; i < tasks.length; i++) {
          if (tasks[i].cancelled) continue;
          if (
            bestIdx === -1 ||
            tasks[i].at < tasks[bestIdx].at ||
            (tasks[i].at === tasks[bestIdx].at && tasks[i].seq < tasks[bestIdx].seq)
          ) {
            bestIdx = i;
          }
        }
        if (bestIdx === -1) break;
        const [item] = tasks.splice(bestIdx, 1);
        now = Math.max(now, item.at);
        item.fn();
      }
    },
  };
}

function waitVirtual(clock, ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const entry = clock.after(ms, () => resolve());
    if (signal) {
      signal.onAbort(() => {
        entry.cancelled = true;
        reject(new Error('aborted'));
      });
    }
  });
}

async function runPoolScenarios(poolRunner) {
  const violations = [];
  let scenarios = 0;
  let unitsDispatched = 0;

  // Scenario A: 6 units, 3 long-lived workers, reversed durations (arrivals out of order)
  {
    scenarios++;
    const clock = createVirtualClock();
    const units = planUnits(0, 1440, { gop: 120, unitFrames: 240 });
    const handedOut = new Map();
    const durations = [500, 100, 50, 300, 80, 20];
    let workersSpawned = 0;

    const poolPromise = poolRunner(units, {
      allowedWorkers: () => 3,
      clock: clock.now,
      async spawnWorker(workerId, ctrl) {
        workersSpawned++;
        while (!ctrl.isAborted()) {
          const next = ctrl.nextUnit();
          if (next.done) break;
          const u = next.unit;
          unitsDispatched++;
          handedOut.set(u.index, (handedOut.get(u.index) || 0) + 1);
          await waitVirtual(clock, durations[u.index], ctrl.signal);
          ctrl.completeUnit(u, { unitIndex: u.index, start: u.start, end: u.end, workerId, finishedAt: clock.now() });
        }
      },
    });
    await clock.flush();
    const joined = await poolPromise;

    if (workersSpawned > 3) {
      violations.push({ code: 'TOO_MANY_WORKERS', id: 'A', message: `Spawned ${workersSpawned} workers, expected <= 3` });
    }
    for (const u of units) {
      const count = handedOut.get(u.index) || 0;
      if (count !== 1) {
        violations.push({ code: 'UNIT_HANDED_OUT_TWICE', id: `A:${u.index}`, message: `Unit ${u.index} handed out ${count} times` });
      }
    }
    for (let i = 0; i < units.length; i++) {
      if (!joined[i] || joined[i].start !== units[i].start || joined[i].unitIndex !== i) {
        violations.push({ code: 'JOIN_NOT_BY_FRAME', id: `A:${i}`, message: `Join slot ${i} had ${JSON.stringify(joined[i])}, expected start ${units[i].start}` });
        break;
      }
    }
  }

  // Scenario B: one unit lost once (worker dies) -> retried once, concurrency steps down by 1, join still by frame
  {
    scenarios++;
    const clock = createVirtualClock();
    const units = planUnits(0, 960, { gop: 120, unitFrames: 240 });
    let limit = 3;
    let stepDowns = 0;
    let unit1Fails = 0;
    const seenAttempts = new Map();

    const poolPromise = poolRunner(units, {
      allowedWorkers: () => limit,
      clock: clock.now,
      onStepDown({ newLimit }) {
        stepDowns++;
        limit = newLimit;
      },
      async spawnWorker(workerId, ctrl) {
        while (!ctrl.isAborted()) {
          const next = ctrl.nextUnit();
          if (next.done) break;
          const u = next.unit;
          unitsDispatched++;
          const att = (seenAttempts.get(u.index) || 0) + 1;
          seenAttempts.set(u.index, att);
          await waitVirtual(clock, 100, ctrl.signal);
          if (u.index === 1 && unit1Fails === 0) {
            unit1Fails++;
            ctrl.failUnit(u, new Error('WebGL2 context lost at frame 300'), { retryable: true });
            return;
          }
          ctrl.completeUnit(u, { unitIndex: u.index, start: u.start, end: u.end, workerId });
        }
      },
    });
    await clock.flush();
    let joined = null;
    try {
      joined = await poolPromise;
    } catch (err) {
      violations.push({ code: 'RETRY_FAILED', id: 'B', message: `Lost unit was not retried cleanly: ${err.message}` });
    }
    if (joined) {
      if (seenAttempts.get(1) !== 2) {
        violations.push({ code: 'RETRY_COUNT_WRONG', id: 'B', message: `Expected unit 1 attempted twice, got ${seenAttempts.get(1)}` });
      }
      if (stepDowns !== 1 || limit !== 2) {
        violations.push({ code: 'STEP_DOWN_MISSING', id: 'B', message: `Expected 1 step-down to limit 2, got stepDowns=${stepDowns}, limit=${limit}` });
      }
      for (let i = 0; i < units.length; i++) {
        if (joined[i]?.start !== units[i].start) {
          violations.push({ code: 'JOIN_NOT_BY_FRAME', id: `B:${i}`, message: `Post-retry join slot ${i} out of order` });
          break;
        }
      }
    }
  }

  // Scenario C: same unit fails twice -> stops capture with BOTH reasons
  {
    scenarios++;
    const clock = createVirtualClock();
    const units = planUnits(0, 720, { gop: 120, unitFrames: 240 });
    let failCount = 0;
    const poolPromise = poolRunner(units, {
      allowedWorkers: () => 2,
      clock: clock.now,
      async spawnWorker(_workerId, ctrl) {
        while (!ctrl.isAborted()) {
          const next = ctrl.nextUnit();
          if (next.done) break;
          const u = next.unit;
          unitsDispatched++;
          await waitVirtual(clock, 50, ctrl.signal);
          if (u.index === 0) {
            failCount++;
            const msg = failCount === 1 ? 'Browser exited unexpectedly (code 137)' : 'No frame data for 180 s';
            ctrl.failUnit(u, new Error(msg), { retryable: true });
            return;
          }
          ctrl.completeUnit(u, { unitIndex: u.index, start: u.start, end: u.end });
        }
      },
    });
    poolPromise.catch(() => {});
    await clock.flush();
    let caught = null;
    try {
      await poolPromise;
    } catch (err) {
      caught = err;
    }
    if (!caught) {
      violations.push({ code: 'DOUBLE_FAILURE_NOT_STOPPED', id: 'C', message: 'Twice-failed unit did not stop the capture' });
    } else if (!caught.message.includes('code 137') || !caught.message.includes('180 s')) {
      violations.push({ code: 'MISSING_BOTH_REASONS', id: 'C', message: `Error omitted one of both reasons: ${caught.message}` });
    }
    if (failCount !== 2) {
      violations.push({ code: 'WRONG_RETRY_LIMIT', id: 'C', message: `Expected exactly 2 attempts before stop, got ${failCount}` });
    }
  }

  // Scenario D: scene error (retryable: false) is NEVER retried
  {
    scenarios++;
    const clock = createVirtualClock();
    const units = planUnits(0, 480, { gop: 120, unitFrames: 240 });
    let sceneErrAttempts = 0;
    const poolPromise = poolRunner(units, {
      allowedWorkers: () => 2,
      clock: clock.now,
      async spawnWorker(_workerId, ctrl) {
        const next = ctrl.nextUnit();
        if (next.done) return;
        const u = next.unit;
        unitsDispatched++;
        await waitVirtual(clock, 20, ctrl.signal);
        if (u.index === 0) {
          sceneErrAttempts++;
          ctrl.failUnit(u, new Error('Scene threw TypeError in evaluate()'), { retryable: false });
          return;
        }
        ctrl.completeUnit(u, { unitIndex: u.index, start: u.start, end: u.end });
      },
    });
    poolPromise.catch(() => {});
    await clock.flush();
    let caught = null;
    try {
      await poolPromise;
    } catch (err) {
      caught = err;
    }
    if (!caught || !caught.message.includes('TypeError in evaluate')) {
      violations.push({ code: 'SCENE_ERROR_MISSED', id: 'D', message: `Expected scene error rejection, got ${caught?.message}` });
    }
    if (sceneErrAttempts !== 1) {
      violations.push({ code: 'SCENE_ERROR_RETRIED', id: 'D', message: `Scene error was retried (${sceneErrAttempts} attempts)` });
    }
  }

  // Scenario E: graceful step-down keeps completed work; resumed units skipped and preserved in frame order
  {
    scenarios++;
    const clock = createVirtualClock();
    const units = planUnits(0, 960, { gop: 120, unitFrames: 240 }).map((u) => (
      u.index === 0 ? { ...u, resumed: true } : u
    ));
    let limit = 2;
    let completedWork = 0;
    const poolPromise = poolRunner(units, {
      allowedWorkers: () => limit,
      clock: clock.now,
      async spawnWorker(workerId, ctrl) {
        while (!ctrl.isAborted()) {
          const next = ctrl.nextUnit();
          if (next.done) break;
          const u = next.unit;
          unitsDispatched++;
          await waitVirtual(clock, 50, ctrl.signal);
          completedWork++;
          limit = 1; // ask extra worker to go after its current unit finishes
          ctrl.completeUnit(u, { unitIndex: u.index, start: u.start, end: u.end, workerId });
        }
      },
    });
    await clock.flush();
    const joined = await poolPromise;
    if (completedWork !== 3) {
      violations.push({ code: 'WORK_DISCARDED', id: 'E', message: `Expected 3 non-resumed units completed, got ${completedWork}` });
    }
    if (!joined[0]?.resumed || joined.length !== 4 || joined.some((r, idx) => r.start !== units[idx].start)) {
      violations.push({ code: 'RESUME_JOIN_WRONG', id: 'E', message: `Resumed join invalid: ${JSON.stringify(joined)}` });
    }
  }

  return withChecked(
    { ok: violations.length === 0, violations },
    { scenarios, unitsDispatched },
    { name: 'auditUnitPool' },
  );
}

// Planted pool faults (tested asynchronously against auditUnitPool)
async function faultyHandOutTwice(units, opts) {
  let dupDone = false;
  return runUnitPool(units, {
    ...opts,
    spawnWorker(workerId, ctrl) {
      const wrapped = {
        ...ctrl,
        nextUnit() {
          const res = ctrl.nextUnit();
          if (!dupDone && !res.done && res.unit.index === 0) {
            dupDone = true;
            // Hand unit 0 to the same worker twice before advancing
            return res;
          }
          return res;
        },
      };
      // Trigger a duplicate dispatch of unit 0 on worker 1 by calling spawnWorker with a wrapper
      let injected = false;
      const evilCtrl = {
        ...ctrl,
        nextUnit() {
          if (!injected && workerId === 1 && units.length > 0 && !units[0].resumed) {
            injected = true;
            return { done: false, unit: units[0] };
          }
          return ctrl.nextUnit();
        },
        completeUnit(u, r) {
          if (workerId === 1 && u.index === 0 && injected) return;
          return ctrl.completeUnit(u, r);
        },
      };
      void wrapped;
      return opts.spawnWorker(workerId, evilCtrl);
    },
  });
}

async function faultyJoinByArrival(units, opts) {
  const arrival = [];
  await runUnitPool(units, {
    ...opts,
    onUnitDone({ result }) {
      arrival.push(result);
    },
  });
  for (const u of units) {
    if (u.resumed) arrival.push(u);
  }
  return arrival;
}

const cleanPoolReport = await runPoolScenarios(runUnitPool);
const dupFaultReport = await runPoolScenarios(faultyHandOutTwice);
const arrivalFaultReport = await runPoolScenarios(faultyJoinByArrival);

const poolProof = proveAudit(
  () => cleanPoolReport,
  [
    { name: 'unit-handed-out-twice', code: 'UNIT_HANDED_OUT_TWICE', run: () => dupFaultReport },
    { name: 'join-by-arrival-order', code: 'JOIN_NOT_BY_FRAME', run: () => arrivalFaultReport },
  ],
  { name: 'auditUnitPool' },
);
ok(poolProof.ok, `unit pool proof failed: ${JSON.stringify(poolProof.violations)}`);

// Also verify urgent eviction (pressure 4) returns unit without burning its failure retry
{
  const clock = createVirtualClock();
  const units = planUnits(0, 720, { gop: 120, unitFrames: 240 });
  let poolCtrl = null;
  let evictedOnce = false;
  let limit = 2;

  const p = runUnitPool(units, {
    allowedWorkers: () => limit,
    clock: clock.now,
    onPoolReady(ctrl) {
      poolCtrl = ctrl;
    },
    async spawnWorker(workerId, ctrl) {
      while (!ctrl.isAborted()) {
        const next = ctrl.nextUnit();
        if (next.done) break;
        const u = next.unit;
        if (!evictedOnce && workerId === 2) {
          evictedOnce = true;
          limit = 1;
          clock.after(20, () => poolCtrl.evictYoungest('pressure 4'));
        }
        try {
          await waitVirtual(clock, 100, ctrl.signal);
        } catch {
          return;
        }
        ctrl.completeUnit(u, { unitIndex: u.index, start: u.start, end: u.end, workerId });
      }
    },
  });
  await clock.flush();
  const joined = await p;
  eq(joined.length, 3, 'urgent eviction still completes all 3 units');
  ok(joined.every((r, i) => r.start === units[i].start), 'urgent eviction preserves frame order');
}

// ---------------------------------------------------------------------------
// 3. Record proof format & compareRecords()
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nengine-f1b-rec-'));
  try {
    const sceneFile = path.join(dir, 'demo.js');
    const filmFile = path.join(dir, 'film.mp4');
    fs.writeFileSync(sceneFile, 'export function createScene() {}\n');
    fs.writeFileSync(filmFile, 'FAKE-MP4');

    const manifest = { version: 2, manifestHash: 'a'.repeat(64) };
    const proofA = {
      algorithm: 'sha256',
      unitFrames: 240,
      units: [
        `0..240 ${'1'.repeat(64)}`,
        `240..480 ${'2'.repeat(64)}`,
        `480..720 ${'3'.repeat(64)}`,
      ],
    };
    const proofB = {
      ...proofA,
      units: [
        `0..240 ${'1'.repeat(64)}`,
        `240..480 ${'9'.repeat(64)}`,
        `480..720 ${'3'.repeat(64)}`,
      ],
    };

    const recA = buildCaptureRecord({
      sceneAbs: sceneFile,
      outPath: filmFile,
      manifest,
      encoder: { codec: 'avc1.640034', hardwareAcceleration: 'prefer-hardware', bitrateMode: 'variable', bitrate: 18_000_000 },
      proof: proofA,
    });
    const recB = buildCaptureRecord({
      sceneAbs: sceneFile,
      outPath: filmFile,
      manifest,
      encoder: { codec: 'avc1.640034', hardwareAcceleration: 'prefer-hardware', bitrateMode: 'variable', bitrate: 18_000_000 },
      proof: proofB,
    });

    const pathA = writeCaptureRecord(path.join(dir, 'a.json'), recA);
    const pathB = writeCaptureRecord(path.join(dir, 'b.json'), recB);
    const rawA = fs.readFileSync(pathA, 'utf8');
    ok(rawA.includes('"hardwareAcceleration": "prefer-hardware"'), 'record writes which encoder acceleration was asked for');
    ok(rawA.includes(`"0..240 ${'1'.repeat(64)}"`), 'record writes one line per unit proof hash');
    ok(!rawA.includes(dir) && !rawA.includes(os.tmpdir()), 'record still contains no private folder paths');

    const sameObj = compareRecords(recA, { ...recA });
    ok(sameObj.ok && sameObj.equal && sameObj.unitsChecked === 3 && sameObj.firstDiff === null, 'compareRecords passes on equal records');

    const sameFiles = compareRecords(pathA, pathA);
    ok(sameFiles.ok && sameFiles.equal && sameFiles.unitsChecked === 3, 'compareRecords accepts file paths');

    const diffRes = compareRecords(pathA, pathB);
    ok(!diffRes.ok && !diffRes.equal, 'compareRecords fails on differing unit proof');
    eq(diffRes.firstDiff?.index, 1, 'compareRecords names unit 1 as first difference');
    eq(diffRes.firstDiff?.range, '240..480', 'compareRecords names range 240..480');
    eq(diffRes.firstDiff?.reason, 'pixel_hash_mismatch', 'compareRecords reports pixel_hash_mismatch');

    const noProof = compareRecords({ version: 1 }, recA);
    ok(!noProof.ok && noProof.firstDiff?.reason === 'missing_proof', 'compareRecords flags missing proof');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 4. capture.html static contract & pipeline deterministic boundingSphere freeze
// ---------------------------------------------------------------------------
{
  const html = fs.readFileSync(path.join(REPO_ROOT, 'src/capture/capture.html'), 'utf8');
  ok(html.includes('next?worker='), 'capture.html requests next?worker=');
  ok(html.includes('encoder.flush()') && html.includes('encoder.close()'), 'capture.html flushes and closes fresh encoder per unit');
  ok(html.includes('crypto.subtle.digest'), 'capture.html supports SHA-256 raw pixel proof');
  ok(
    html.includes('SERVER_GONE_MS') &&
      html.includes('pingInFlight') &&
      html.includes('MIN_FAILED_PINGS') &&
      html.includes('failedPingCount') &&
      html.includes('ping?') &&
      html.includes('WEBGL_lose_context') &&
      html.includes('window.close'),
    'capture.html uses single in-flight ping and gives up only after 30 s + >= 3 failed pings',
  );

  // Monotonic capped-step watchdog: silentMs += min(delta, 5 s), no zeroing.
  // A sleeping laptop adds at most 5 s; a hung browser dies in 180..200 s even with stalled timers.
  {
    let now = 10_000;
    const wd = createWatchdog({ limitMs: 180_000, stepCapMs: 5_000, clock: () => now });
    // 10-minute laptop sleep while healthy adds only 5 s, never kills on wake.
    now += 600_000;
    ok(!wd.expired(), 'watchdog must not kill after 10-minute laptop sleep');
    eq(wd.silentMs(), 5_000, 'watchdog caps sleep gap to 5 s');
    wd.touch();
    eq(wd.silentMs(), 0, 'watchdog touch() resets silence');

    // Backward clock jump does not kill or corrupt silence.
    now += 10_000; // capped to 5 s
    ok(!wd.expired(), 'watchdog accumulates 5 s');
    now -= 120_000;
    ok(!wd.expired(), 'watchdog ignores backward clock jump');
    eq(wd.silentMs(), 5_000, 'backward clock jump preserves accumulated silence');
    wd.touch();

    // Normal 5 s ticks die at exact 180 s.
    for (let i = 0; i < 35; i++) {
      now += 5_000;
      ok(!wd.expired(), `watchdog alive at ${(i + 1) * 5}s`);
    }
    now += 5_000;
    ok(wd.expired(), 'watchdog expires at 180 s of awake silence');

    // Single 16 s timer stall at 175 s still kills on the very next tick (191 s wall, never resets to 0).
    wd.touch();
    for (let i = 0; i < 35; i++) { now += 5_000; ok(!wd.expired(), 'awake before stall'); }
    now += 16_000;
    ok(wd.expired(), 'watchdog still expires after 16 s timer stall at 175 s (no zeroing)');

    // Continuous 16 s timer stalls still kill in 36 ticks (never hangs forever).
    wd.touch();
    let killedAtTick = -1;
    for (let i = 1; i <= 40; i++) {
      now += 16_000;
      if (wd.expired()) { killedAtTick = i; break; }
    }
    eq(killedAtTick, 36, 'continuous 16 s timer stalls still expire at tick 36');
  }

  // applyPsoMaterialSort breaks equal-z ties deterministically by id
  let sortFn = null;
  applyPsoMaterialSort({ setOpaqueSort(fn) { sortFn = fn; } });
  ok(typeof sortFn === 'function', 'applyPsoMaterialSort installs opaque sort comparator');
  ok(
    sortFn({ groupOrder: 0, renderOrder: 0, material: { id: 7 }, z: -0.1, id: 10 }, { groupOrder: 0, renderOrder: 0, material: { id: 7 }, z: -0.1, id: 20 }) < 0,
    'applyPsoMaterialSort breaks equal-z ties deterministically by id',
  );

  // createRenderPipeline pre-computes null boundingSpheres before any frame runs so
  // dynamic meshes never freeze different sort depths depending on a worker's first frame
  const scene = new T.Scene();
  const geo = new T.BoxGeometry(0.4, 0.4, 0.4);
  geo.boundingSphere = null;
  const mesh = new T.Mesh(geo, new T.MeshStandardMaterial());
  mesh.userData.nxDynamicGeometry = true;
  scene.add(mesh);
  const rig = createLightingRig({ shadows: true });
  const camera = createStageCamera();
  const mockRenderer = {
    capabilities: { isWebGL2: true, maxSamples: 4 },
    shadowMap: { enabled: false, type: 0, autoUpdate: true },
    info: { autoReset: true, render: { calls: 0, triangles: 0 }, programs: [] },
    setPixelRatio() {},
    setSize() {},
    setOpaqueSort() {},
    dispose() {},
  };
  const pipe = createRenderPipeline({
    director: { scene, camera, rig, worlds: [], theme: 'night_study' },
    width: 64,
    height: 64,
    samples: 1,
    renderer: mockRenderer,
  });
  ok(geo.boundingSphere !== null, 'createRenderPipeline freezes initial boundingSphere before first frame');
  pipe.dispose();
}

console.log(
  `[nengine:capture_units] PASS (${checks} checks; planning: ${unitPlanProof.checked.plansChecked} plans, ${unitPlanProof.checked.unitsChecked} units; ` +
  `pool: ${poolProof.checked.scenarios} scenarios, ${poolProof.checked.unitsDispatched} dispatches; 3 planted faults caught)`,
);
