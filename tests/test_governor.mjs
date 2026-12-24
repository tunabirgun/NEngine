#!/usr/bin/env node
/**
 * NEngine Self-Adjusting Governor Verification Suite (F1c, no browser, virtual clock)
 *
 * Covers:
 *   1. Parsers & helpers (`estimateCaptureWorkerBytes`, `reserveBytesFor`, `stepUpMarginFor`,
 *      macOS swap/vm_stat, Linux PSI/vmstat).
 *   2. 23 December 36-pair throughput-gain replay (`9/9`, `0/9`, `0/9`, `0/9`; 10% flips `3/9`),
 *      plus +25% kept gain check.
 *   3. 1-hour simulated machine profiles (7 machines + planted faults via `proveAudit`).
 *   4. C-1 monotonic clock immunity (backward jump during graceful drop, judging, waitUntilFits;
 *      forward jump).
 *   5. C-2 anti-swinging (2.5 <-> 4.7 GB oscillation for 600 s <= 4 changes; slow falling edge
 *      on `needBytes`; step-up margin; post-memory-drop barrier; undisturbed reaches optimal).
 *   6. C-3 option validation (`RangeError`) & impossible live readings ignored safely.
 *   7. C-4 laptop sleep (long forward gap discards pre-sleep readings, zero verdict on wake).
 *   8. C-5 post-delivery whole-unit judging (`waitForDelivery: true`, +2% at 4K rejected).
 *   9. C-6 single-line <= 200-char decisions & `kind: 'tests'` preflight memory check.
 *  10. C-7 mutation kills (threshold +25% kept, swap-only > 64 MB drop, self-retire cooldown
 *      offset, 10 s CPU contention window).
 *  11. Browser-import safety (zero static `node:*` imports) & live host reading smoke check.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_COOLDOWN_MS,
  DEFAULT_GAIN_THRESHOLD,
  GiB,
  MiB,
  createGovernor,
  createSystemReadings,
  estimateCaptureWorkerBytes,
  parseLinuxPsiMemory,
  parseLinuxVmstatSwapout,
  parseMacSwapUsage,
  parseMacVmStatAvailable,
  pickMacFreeBytes,
  reserveBytesFor,
  stepUpMarginFor,
} from '../src/runtime/governor.js';
import { proveAudit, withChecked } from '../src/validation/proof.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

let checks = 0;
const ok = (cond, msg) => { checks++; assert.ok(cond, msg); };
const eq = (a, b, msg) => { checks++; assert.equal(a, b, msg); };

// ---------------------------------------------------------------------------
// 1. Helpers & platform parsers
// ---------------------------------------------------------------------------
{
  eq(reserveBytesFor(8 * GiB), 3 * GiB, 'reserve on 8 GB is 3 GB');
  eq(reserveBytesFor(24 * GiB), Math.round(0.15 * 24 * GiB), 'reserve on 24 GB is 3.6 GB');
  eq(reserveBytesFor(64 * GiB), Math.round(0.15 * 64 * GiB), 'reserve on 64 GB is 9.6 GB');

  const need1080 = estimateCaptureWorkerBytes(1080, 1440);
  const need4k = estimateCaptureWorkerBytes(2160, 2880);
  ok(need1080 > 0.9 * GiB && need1080 < 1.05 * GiB, `1080x1440 need ~0.97 GB (got ${(need1080 / GiB).toFixed(2)})`);
  ok(need4k > 1.55 * GiB && need4k < 1.70 * GiB, `2160x2880 need ~1.62 GB (got ${(need4k / GiB).toFixed(2)})`);
  eq(stepUpMarginFor(1.0 * GiB), Math.round(0.5 * GiB), 'margin floors at 0.5 GB');
  eq(stepUpMarginFor(4.0 * GiB), 1.0 * GiB, 'margin scales to 25% of needBytes');

  eq(parseMacSwapUsage('total = 2048.00M  used = 512.00M  free = 1536.00M'), 512 * MiB, 'parseMacSwapUsage MB');
  eq(parseMacSwapUsage('total = 4.00G  used = 1.50G  free = 2.50G'), Math.round(1.5 * GiB), 'parseMacSwapUsage GB');
  eq(parseMacSwapUsage('garbage'), null, 'parseMacSwapUsage invalid');

  const vmText = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                               10000.',
    'Pages active:                            200000.',
    'Pages inactive:                          150000.',
    'Pages speculative:                        20000.',
  ].join('\n');
  eq(parseMacVmStatAvailable(vmText), 180000 * 16384, 'parseMacVmStatAvailable');
  eq(parseLinuxPsiMemory('some avg10=2.50 avg60=1.00 avg300=0.50 total=100\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0'), 1, 'PSI level 1');
  eq(parseLinuxPsiMemory('some avg10=12.40 avg60=4.00\nfull avg10=1.20 avg60=0.50'), 2, 'PSI level 2');
  eq(parseLinuxPsiMemory('some avg10=35.00 avg60=20.00\nfull avg10=6.10 avg60=3.00'), 4, 'PSI level 4');
  eq(parseLinuxVmstatSwapout('pgpgin 123\npswpout 4096\npgfault 99'), 4096 * 4096, 'parseLinuxVmstatSwapout');

  // Node >= 23 takes the smaller, careful value between availableMemory and vm_stat; Node < 23 takes max.
  eq(pickMacFreeBytes(10 * GiB, 10.5 * GiB, 25), 10 * GiB, 'Node 25 picks smaller careful value (Math.min)');
  eq(pickMacFreeBytes(10.5 * GiB, 10 * GiB, 25), 10 * GiB, 'Node 25 picks vm_stat when smaller');
  eq(pickMacFreeBytes(1 * GiB, 10.5 * GiB, 22), 10.5 * GiB, 'Node 22 supplements free-only with vm_stat (Math.max)');
  eq(pickMacFreeBytes(null, 8 * GiB, 25), 8 * GiB, 'null availableMemory falls back to vm_stat');
}

// ---------------------------------------------------------------------------
// 2. 23 December 36-pair throughput-gain replay + C1 mutation kill (+25% kept)
// ---------------------------------------------------------------------------
const DEC23_1080 = {
  1: [44.2, 46.8, 50.9],
  2: [66.5, 67.2, 68.1],
  3: [65.1, 66.8, 67.4],
};
const DEC23_4K = {
  1: [7.4, 7.6, 7.9],
  2: [8.0, 8.3, 8.6],
  3: [7.6, 7.9, 8.1],
};

function replayPair(baseFps, nextFps, fromW, threshold = DEFAULT_GAIN_THRESHOLD) {
  let now = 10_000;
  const g = createGovernor({
    kind: 'capture',
    max: 4,
    initial: fromW,
    needBytes: 1.0 * GiB,
    gainThreshold: threshold,
    clock: () => now,
    log: () => {},
    readings: () => ({
      totalBytes: 24 * GiB,
      freeBytes: 12 * GiB,
      pressure: 1,
      swapBytes: 0,
      idleCores: 8,
      busyCores: 2,
      ownBusyCores: 2,
    }),
  });
  const toW = fromW + 1;
  // Establish steady baseline at fromW
  for (let i = 0; i < fromW; i++) {
    g.report({ frames: 240, seconds: (240 * fromW) / baseFps, startedAt: now });
  }
  now += 2000;
  g.tick();
  eq(g.allowed(), toW, `replay stepped ${fromW} -> ${toW}`);
  // Judge 2 whole units per worker
  for (let i = 0; i < 2 * toW; i++) {
    const start = now;
    now += 2000;
    g.report({ frames: 240, seconds: (240 * toW) / nextFps, startedAt: start });
  }
  const kept = g.allowed() === toW;
  g.stop();
  return kept;
}

{
  const countKept = (table, fromW, threshold = DEFAULT_GAIN_THRESHOLD) => {
    let kept = 0;
    for (const a of table[fromW]) for (const b of table[fromW + 1]) if (replayPair(a, b, fromW, threshold)) kept++;
    return kept;
  };
  eq(countKept(DEC23_1080, 1), 9, '23 Dec 1080p 1->2 kept 9/9 at 20%');
  eq(countKept(DEC23_1080, 2), 0, '23 Dec 1080p 2->3 kept 0/9 at 20%');
  eq(countKept(DEC23_4K, 1), 0, '23 Dec 4K 1->2 kept 0/9 at 20%');
  eq(countKept(DEC23_4K, 2), 0, '23 Dec 4K 2->3 kept 0/9 at 20%');
  eq(countKept(DEC23_4K, 1, 0.10), 3, '23 Dec 4K 1->2 flips 3/9 at 10%');

  // C-7 mutation C1 kill: +25% gain (40 -> 50 fps) MUST be kept at default 20% threshold.
  ok(replayPair(40, 50, 1), '+25% gain (40 -> 50 fps) must be kept at default 20% threshold');
  ok(!replayPair(40, 47.2, 1), '+18% gain (40 -> 47.2 fps) must be rejected at default 20% threshold');
}

// ---------------------------------------------------------------------------
// 3. Simulated 1-hour runs across 7 machine profiles + planted faults
// ---------------------------------------------------------------------------
const MACHINES = [
  {
    name: '24GB-undisturbed-1080p',
    total: 24 * GiB,
    need: estimateCaptureWorkerBytes(1080, 1440),
    max: 4,
    expectFinal: 2,
    fpsByW: [0, 48, 70, 72, 70],
    hostReading: (sec, w) => ({
      totalBytes: 24 * GiB,
      freeBytes: 14 * GiB - w * GiB,
      pressure: 1,
      swapBytes: 0,
      idleCores: Math.max(1, 12 - w * 2),
      busyCores: w * 2,
      ownBusyCores: w * 2,
    }),
  },
  {
    name: '24GB-undisturbed-4k',
    total: 24 * GiB,
    need: estimateCaptureWorkerBytes(2160, 2880),
    max: 4,
    expectFinal: 1,
    fpsByW: [0, 8.0, 8.4, 8.2, 7.9],
    hostReading: (sec, w) => ({
      totalBytes: 24 * GiB,
      freeBytes: 14 * GiB - w * 1.6 * GiB,
      pressure: 1,
      swapBytes: 0,
      idleCores: Math.max(1, 12 - w * 2),
      busyCores: w * 2,
      ownBusyCores: w * 2,
    }),
  },
  {
    name: '24GB-busy-host',
    total: 24 * GiB,
    need: 1.0 * GiB,
    max: 4,
    fpsByW: [0, 45, 70, 85, 88],
    hostReading: (sec, w) => {
      const hog = sec >= 600 && sec < 1200;
      const busyOther = sec >= 1800 && sec < 2100;
      return {
        totalBytes: 24 * GiB,
        freeBytes: (hog ? 2.8 : 13.0) * GiB - (w - 1) * GiB,
        pressure: hog ? 2 : 1,
        swapBytes: 0,
        idleCores: busyOther ? 0.2 : Math.max(2, 10 - w * 2),
        busyCores: busyOther ? 11.8 : w * 2,
        ownBusyCores: w * 2,
      };
    },
  },
  {
    name: '8GB-laptop',
    total: 8 * GiB,
    need: 1.0 * GiB,
    max: 4,
    fpsByW: [0, 35, 55, 60, 58],
    hostReading: (sec, w) => ({
      totalBytes: 8 * GiB,
      freeBytes: Math.max(1 * GiB, 4.3 * GiB - (w - 1) * GiB),
      pressure: w > 1 ? 2 : 1,
      swapBytes: 0,
      idleCores: 4,
      busyCores: 4,
      ownBusyCores: w,
    }),
  },
  {
    name: '64GB-server',
    total: 64 * GiB,
    need: 1.2 * GiB,
    max: 4,
    expectFinal: 4,
    fpsByW: [0, 30, 54, 78, 102],
    hostReading: (sec, w) => ({
      totalBytes: 64 * GiB,
      freeBytes: 42 * GiB - w * 1.2 * GiB,
      pressure: 1,
      swapBytes: 0,
      idleCores: Math.max(2, 24 - w * 2),
      busyCores: w * 2,
      ownBusyCores: w * 2,
    }),
  },
  {
    name: 'linux-4GB-container',
    total: 4 * GiB,
    need: 1.6 * GiB,
    max: 4,
    expectWaitFail: true,
    fpsByW: [0, 20, 32, 34, 34],
    hostReading: () => ({
      totalBytes: 4 * GiB,
      freeBytes: 2.2 * GiB,
      pressure: 2,
      swapBytes: 0,
      idleCores: 2,
      busyCores: 2,
      ownBusyCores: 1,
    }),
  },
  {
    name: 'windows-no-pressure',
    total: 16 * GiB,
    need: 1.0 * GiB,
    max: 4,
    fpsByW: [0, 40, 64, 68, 66],
    hostReading: (sec, w) => ({
      totalBytes: 16 * GiB,
      freeBytes: 10 * GiB - w * GiB,
      pressure: 1,
      swapBytes: null,
      swapSupported: false,
      idleCores: 6,
      busyCores: 2,
      ownBusyCores: w,
    }),
  },
  {
    name: 'all-readings-missing',
    total: 16 * GiB,
    need: 1.0 * GiB,
    max: 4,
    expectFinal: 1,
    fpsByW: [0, 40, 64, 68, 66],
    hostReading: () => ({
      totalBytes: null,
      freeBytes: null,
      pressure: null,
      swapBytes: null,
      idleCores: null,
      busyCores: null,
      ownBusyCores: null,
    }),
  },
];

function auditGovernorProfiles(makeGov) {
  const violations = [];
  let profiles = 0;
  let ticks = 0;

  for (const m of MACHINES) {
    profiles++;
    let now = 0;
    let curW = 1;
    let currentReading = null;
    const g = makeGov({
      kind: 'capture',
      max: m.max,
      initial: 1,
      needBytes: m.need,
      clock: () => now,
      log: () => {},
      readings: () => {
        currentReading = m.hostReading(now / 1000, curW);
        return currentReading;
      },
    });

    let stepUpsInJudging = 0;
    const reserve = reserveBytesFor(m.total);

    for (let sec = 0; sec < 3600; sec += 2) {
      now = sec * 1000;
      const before = g.allowed();
      const judgingBefore = g.state().judging !== null;
      curW = before;
      g.tick();
      ticks++;
      const after = g.allowed();
      curW = after;

      if (after < 1 || after > m.max) {
        violations.push({ code: 'WORKERS_OUT_OF_RANGE', id: `${m.name}@${sec}`, message: `workers=${after}` });
      }
      if (after > before && currentReading?.freeBytes != null) {
        if (currentReading.freeBytes - m.need <= reserve) {
          violations.push({ code: 'STEP_UP_UNDER_RESERVE', id: `${m.name}@${sec}`, message: `stepped up with ${currentReading.freeBytes} <= reserve+need` });
        }
        if (currentReading.pressure != null && currentReading.pressure >= 2) {
          violations.push({ code: 'IGNORED_PRESSURE', id: `${m.name}@${sec}`, message: `stepped up at pressure ${currentReading.pressure}` });
        }
      }
      if (judgingBefore && after > before) stepUpsInJudging++;

      if (sec % 10 === 0) {
        const fps = m.fpsByW[after] || 10;
        for (let i = 0; i < after; i++) {
          g.report({ frames: 240, seconds: (240 * after) / fps, bytes: m.need, startedAt: now });
        }
      }
    }

    if (stepUpsInJudging > 0) {
      violations.push({ code: 'DOUBLE_STEP_IN_JUDGING', id: m.name, message: `${stepUpsInJudging} extra step-ups during judging` });
    }
    if (m.expectFinal != null && g.allowed() !== m.expectFinal) {
      violations.push({ code: 'WRONG_OPTIMAL_WORKERS', id: m.name, message: `ended at ${g.allowed()}, expected ${m.expectFinal}` });
    }
    if (m.name === '24GB-busy-host') {
      const hadPressureDrop = g.decisions.some((d) => d.includes('pressure') || d.includes('under reserve'));
      if (!hadPressureDrop) {
        violations.push({ code: 'IGNORED_PRESSURE', id: m.name, message: 'never stepped down during memory pressure hog' });
      }
    }
    if (m.name === '24GB-undisturbed-1080p' && g.allowed() < 2) {
      violations.push({ code: 'FREEMEM_UNDERUTILIZED', id: m.name, message: 'failed to scale up on clean 24 GB machine' });
    }
    g.stop();
  }

  return withChecked({ ok: violations.length === 0, violations }, { profiles, ticks }, { name: 'auditGovernorProfiles' });
}

const profileProof = proveAudit(
  () => auditGovernorProfiles(createGovernor),
  [
    {
      name: 'uses-os-freemem',
      code: 'WRONG_OPTIMAL_WORKERS',
      run: () => auditGovernorProfiles((opts) => createGovernor({
        ...opts,
        readings: () => ({ ...opts.readings(), freeBytes: Math.round(0.14 * GiB) }),
      })),
    },
    {
      name: 'ignores-pressure',
      code: 'IGNORED_PRESSURE',
      run: () => auditGovernorProfiles((opts) => createGovernor({
        ...opts,
        readings: () => {
          const r = opts.readings();
          return r.pressure >= 2 ? { ...r, pressure: 1, freeBytes: 12 * GiB } : r;
        },
      })),
    },
    {
      name: 'no-20-percent-gain-rule',
      code: 'WRONG_OPTIMAL_WORKERS',
      run: () => auditGovernorProfiles((opts) => createGovernor({ ...opts, gainThreshold: 0 })),
    },
  ],
  { name: 'auditGovernorProfiles' },
);
ok(profileProof.ok, `governor 1-hour profile proof failed: ${JSON.stringify(profileProof.violations)}`);

// Tight 4 GB container refuses after 60 s in waitUntilFits()
{
  let now = 0;
  const g = createGovernor({
    kind: 'capture',
    max: 4,
    needBytes: 1.6 * GiB,
    clock: () => now,
    log: () => {},
    readings: () => ({ totalBytes: 4 * GiB, freeBytes: 2.2 * GiB, pressure: 2, swapBytes: 0, idleCores: 2, busyCores: 2, ownBusyCores: 1 }),
  });
  let err = null;
  try {
    await g.waitUntilFits({ timeoutMs: 60_000, pollMs: 2000, sleep: async (ms) => { now += ms; } });
  } catch (e) {
    err = e;
  }
  eq(err?.code, 'INSUFFICIENT_MEMORY', '4 GB container throws INSUFFICIENT_MEMORY after 60 s');
  g.stop();
}

// ---------------------------------------------------------------------------
// 4. C-1: Monotonic clock — backward jumps AND forward jumps
// ---------------------------------------------------------------------------
{
  // 4a. Backward clock jump during graceful pressure-2 drop must NOT disable second drop.
  let now = 100_000;
  const g = createGovernor({
    kind: 'capture',
    max: 4,
    initial: 3,
    needBytes: 1.0 * GiB,
    clock: () => now,
    log: () => {},
    readings: () => ({ totalBytes: 24 * GiB, freeBytes: 2.0 * GiB, pressure: 2, swapBytes: 0, idleCores: 4, busyCores: 4, ownBusyCores: 2 }),
  });
  g.tick();
  eq(g.allowed(), 2, 'C-1a: first pressure-2 drop 3 -> 2');
  now = 40_000; // jump clock BACK 60 s
  for (let i = 0; i < 10; i++) {
    g.tick();
    now += 2000;
  }
  eq(g.allowed(), 1, 'C-1a: after backward clock jump + 18 s of pressure 2, must still step down 2 -> 1');
  g.stop();
}

{
  // 4b. Backward clock jump during judging must NOT hang judging forever.
  let now = 200_000;
  const g = createGovernor({
    kind: 'capture',
    max: 4,
    initial: 1,
    needBytes: 1.0 * GiB,
    clock: () => now,
    log: () => {},
    readings: () => ({ totalBytes: 24 * GiB, freeBytes: 12 * GiB, pressure: 1, swapBytes: 0, idleCores: 8, busyCores: 2, ownBusyCores: 2 }),
  });
  g.report({ frames: 240, seconds: 10, startedAt: now });
  now += 2000;
  g.tick();
  eq(g.allowed(), 2, 'C-1b: stepped 1 -> 2 into judging');
  now = 50_000; // jump clock BACK 152 s
  for (let i = 0; i < 4; i++) {
    const start = now;
    now += 2000;
    // 0% gain (same 24 fps across 2 workers -> 20 s per unit)
    g.report({ frames: 240, seconds: 20, startedAt: start });
  }
  eq(g.allowed(), 1, 'C-1b: judging finished after backward clock jump and rolled back 0% gain');
  g.stop();
}

{
  // 4c. Backward clock jump during waitUntilFits() must NOT stretch 60 s refusal timeout.
  let now = 500_000;
  let polls = 0;
  const g = createGovernor({
    kind: 'capture',
    max: 4,
    needBytes: 2.0 * GiB,
    clock: () => now,
    log: () => {},
    readings: () => ({ totalBytes: 4 * GiB, freeBytes: 1.5 * GiB, pressure: 2, swapBytes: 0, idleCores: 2, busyCores: 2, ownBusyCores: 0 }),
  });
  let err = null;
  try {
    await g.waitUntilFits({
      timeoutMs: 60_000,
      pollMs: 2000,
      sleep: async (ms) => {
        polls++;
        if (polls === 3) now -= 300_000; // jump clock back 5 minutes
        else now += ms;
        if (polls > 45) throw new Error('WAIT_STRETCHED');
      },
    });
  } catch (e) {
    err = e;
  }
  eq(err?.code, 'INSUFFICIENT_MEMORY', `C-1c: waitUntilFits threw INSUFFICIENT_MEMORY despite -5 min clock jump (polls=${polls})`);
  ok(polls <= 35, `C-1c: waitUntilFits timed out in ~30 polls (got ${polls})`);
  g.stop();
}

{
  // 4d. Forward clock jump (sleep) leaves governor clean without bogus verdict.
  let now = 10_000;
  let free = 12 * GiB;
  const g = createGovernor({
    kind: 'capture',
    max: 4,
    initial: 2,
    needBytes: 1.0 * GiB,
    clock: () => now,
    log: () => {},
    readings: () => ({ totalBytes: 24 * GiB, freeBytes: free, pressure: 1, swapBytes: 0, idleCores: 8, busyCores: 2, ownBusyCores: 2 }),
  });
  g.tick();
  now += 600_000; // +10 min jump forward
  free = 2.0 * GiB; // transient wake reading
  g.tick();
  eq(g.allowed(), 2, 'C-1d: forward sleep jump produces no verdict on wake tick');
  free = 12 * GiB;
  now += 2000;
  g.tick();
  eq(g.allowed(), 2, 'C-1d: normal tick after wake stays stable');
  g.stop();
}

// ---------------------------------------------------------------------------
// 5. C-2 & R2-A/E: Anti-swinging (narrow & wide swings <= 4 changes in 600 s),
//    slow falling edge, memBarrier expiry after 240 s quiet (never stuck for 1 h)
// ---------------------------------------------------------------------------
for (const swing of [
  { name: '24GB 2.5<->4.7 (12s, init 2)', hostGB: 24, lo: 2.5, hi: 4.7, period: 12, initial: 2 },
  { name: '16GB 2.5<->4.7 (12s, init 2)', hostGB: 16, lo: 2.5, hi: 4.7, period: 12, initial: 2 },
  { name: '24GB 3.2<->5.8 (12s, init 2)', hostGB: 24, lo: 3.2, hi: 5.8, period: 12, initial: 2 },
  { name: '24GB 3.2<->7.0 (20s, init 2)', hostGB: 24, lo: 3.2, hi: 7.0, period: 20, initial: 2 },
  { name: '24GB 3.2<->9.5 (20s, init 2)', hostGB: 24, lo: 3.2, hi: 9.5, period: 20, initial: 2 },
  { name: '24GB 3.2<->9.5 (20s, init 1)', hostGB: 24, lo: 3.2, hi: 9.5, period: 20, initial: 1 },
]) {
  let now = 0;
  let freeBytes = swing.hi * GiB;
  const g = createGovernor({
    kind: 'capture',
    max: 4,
    initial: swing.initial,
    needBytes: 1.0 * GiB,
    clock: () => now,
    log: () => {},
    readings: () => ({
      totalBytes: swing.hostGB * GiB,
      freeBytes,
      pressure: 1,
      swapBytes: 0,
      idleCores: 8,
      busyCores: 2,
      ownBusyCores: 2,
    }),
  });
  for (let i = 0; i < swing.initial; i++) g.report({ frames: 240, seconds: 8, startedAt: 0 });
  let changes = 0;
  let prev = g.allowed();
  for (let sec = 0; sec < 600; sec += 2) {
    now = sec * 1000;
    freeBytes = (Math.floor(sec / swing.period) % 2 === 0 ? swing.lo : swing.hi) * GiB;
    g.tick();
    if (g.allowed() !== prev) {
      changes++;
      prev = g.allowed();
    }
  }
  ok(changes <= 4, `C-2/E (${swing.name}): 600 s swing had ${changes} changes (must be <= 4)`);
  g.stop();
}

// R2-A: memBarrier MUST expire after <= 2 quiet cooldowns (240 s) without pressure.
// One-hour simulated runs with pressure/swap ONLY in minute 1 must recover to optimal within 6 minutes.
for (const spike of [
  { name: 'single-2s-p2-zero-delta', p: (s) => (s === 20 ? 2 : 1), free: (s, w) => (11 - w) * GiB, swap: () => 0, max: 2, expectW: 2 },
  { name: '10s-hog-then-150MB-drift', p: (s) => (s >= 20 && s < 30 ? 2 : 1), free: (s, w) => (s >= 20 && s < 30 ? 10.4 - w : 10.85 - w) * GiB, swap: () => 0, max: 2, expectW: 2 },
  { name: '8s-swap-spike-min1', p: () => 1, free: (s, w) => (13 - w) * GiB, swap: (s) => (s >= 22 ? 80 * MiB : 0), max: 4, expectW: 2 },
  { name: '10s-pressure4-min1', p: (s) => (s >= 20 && s < 30 ? 4 : 1), free: (s, w) => (11 - w) * GiB, swap: () => 0, max: 4, expectW: 2 },
]) {
  let now = 0;
  let curW = 2;
  const g = createGovernor({
    kind: 'capture',
    max: spike.max,
    initial: 2,
    needBytes: 1.0 * GiB,
    clock: () => now,
    log: () => {},
    readings: () => ({
      totalBytes: 24 * GiB,
      freeBytes: spike.free(now / 1000, curW),
      pressure: spike.p(now / 1000),
      swapBytes: spike.swap(now / 1000),
      idleCores: 8,
      busyCores: 2,
      ownBusyCores: curW,
    }),
  });
  let droppedAt = null;
  let recoveredAt = null;
  const fpsByW = [0, 48, 72, 74, 72];
  for (let sec = 0; sec < 3600; sec += 2) {
    now = sec * 1000;
    curW = g.allowed();
    g.tick();
    const after = g.allowed();
    curW = after;
    if (droppedAt === null && after === 1) droppedAt = sec;
    if (droppedAt !== null && recoveredAt === null && after >= spike.expectW) recoveredAt = sec;
    if (sec % 10 === 0) {
      const fps = fpsByW[after] || 48;
      for (let i = 0; i < after; i++) g.report({ frames: 240, seconds: (240 * after) / fps, startedAt: now });
    }
  }
  ok(droppedAt !== null && droppedAt < 60, `R2-A (${spike.name}): dropped in minute 1 (at ${droppedAt}s)`);
  ok(recoveredAt !== null && recoveredAt <= 360, `R2-A (${spike.name}): back at ${spike.expectW}w within 6 min (recovered at ${recoveredAt}s)`);
  eq(g.allowed(), spike.expectW, `R2-A (${spike.name}): stayed at optimal ${spike.expectW}w through 1 h`);
  g.stop();
}

{
  // Slow falling edge on needBytes: rises at once, falls only after full 120 s cooldown, floored at base.
  let now = 0;
  const base = 1.0 * GiB;
  const g = createGovernor({ kind: 'capture', max: 4, needBytes: base, clock: () => now, log: () => {}, readings: () => ({}) });
  g.report({ bytes: 2.0 * GiB });
  eq(g.state().needBytes, 2.0 * GiB, 'C-2 slow edge: rises immediately to 2.0 GB');
  for (let s = 2; s < 120; s += 2) {
    now += 2_000;
    g.report({ bytes: 1.2 * GiB });
  }
  eq(g.state().needBytes, 2.0 * GiB, 'C-2 slow edge: holds 2.0 GB through 118 s (before full 120 s cooldown)');
  now += 2_000; // 120 s
  g.report({ bytes: 1.2 * GiB });
  eq(g.state().needBytes, Math.round(1.6 * GiB), 'C-2 slow edge: decays halfway (2.0 -> 1.6 GB) after full 120 s');
  for (let s = 0; s < 60; s++) {
    now += 2_000;
    g.report({ bytes: 0.4 * GiB });
  }
  ok(g.state().needBytes >= base, 'C-2 slow edge: never falls below initial baseNeedBytes');
  g.stop();
}

{
  // Post-memory-drop barrier: after dropping 2 -> 1 at 4.7 GB (pressure 2), 2 is not retried
  // until clearly more is free than failure + worker + margin (4.7 + 1.0 + 0.5 = 6.2 GB).
  let now = 0;
  let r = { totalBytes: 24 * GiB, freeBytes: 4.7 * GiB, pressure: 2, swapBytes: 0, idleCores: 8, busyCores: 2, ownBusyCores: 2 };
  const g = createGovernor({ kind: 'capture', max: 4, initial: 2, needBytes: 1.0 * GiB, clock: () => now, log: () => {}, readings: () => r });
  g.report({ frames: 240, seconds: 8, startedAt: 0 });
  g.report({ frames: 240, seconds: 8, startedAt: 0 });
  g.tick();
  eq(g.allowed(), 1, 'C-2 barrier: dropped 2 -> 1 on pressure 2 at 4.7 GB');

  // Advance past 120 s cooldown in 2 s steps (avoid sleep gap), hold free = 5.8 GB (< 6.2 GB barrier).
  r = { ...r, pressure: 1, freeBytes: 5.8 * GiB };
  for (let i = 0; i < 65; i++) {
    now += 2000;
    g.tick();
  }
  eq(g.allowed(), 1, 'C-2 barrier: refuses retry at 5.8 GB even after 120 s cooldown');

  // Raise free above barrier (6.5 GB >= 6.2 GB) -> steps back up cleanly.
  r = { ...r, freeBytes: 6.5 * GiB };
  now += 2000;
  g.tick();
  eq(g.allowed(), 2, 'C-2 barrier: retries 2 once free (6.5 GB) clearly exceeds failure barrier');
  g.stop();
}

// ---------------------------------------------------------------------------
// 6. C-3: Impossible options throw RangeError; impossible live readings ignored
// ---------------------------------------------------------------------------
{
  const badOpts = [
    { gainThreshold: NaN },
    { gainThreshold: -0.1 },
    { gainThreshold: Infinity },
    { max: 0 },
    { max: 1.5 },
    { initial: 0 },
    { needBytes: 0 },
    { needBytes: -100 },
    { tickMs: -1 },
    { tickMs: NaN },
    { kind: 'invalid' },
  ];
  for (const opt of badOpts) {
    assert.throws(() => createGovernor({ ...opt, clock: () => 0, readings: () => ({}) }), RangeError);
    checks++;
  }

  // Lying readings: freeBytes > totalBytes must NOT scale up; negative cores must NOT step down.
  let now = 0;
  let bad = { totalBytes: 4 * GiB, freeBytes: 100 * GiB, pressure: 1, swapBytes: 0, idleCores: 8, busyCores: 1, ownBusyCores: 1 };
  const g1 = createGovernor({ kind: 'capture', max: 4, initial: 1, needBytes: 1.0 * GiB, clock: () => now, log: () => {}, readings: () => bad });
  g1.report({ frames: 240, seconds: 5, startedAt: 0 });
  for (let i = 0; i < 5; i++) { now += 2000; g1.tick(); }
  eq(g1.allowed(), 1, 'C-3: freeBytes > totalBytes ignored, stays at 1 worker');
  g1.stop();

  now = 0;
  bad = { totalBytes: 24 * GiB, freeBytes: 12 * GiB, pressure: 1, swapBytes: 0, idleCores: -4, busyCores: 8, ownBusyCores: 1 };
  const g2 = createGovernor({ kind: 'capture', max: 4, initial: 2, needBytes: 1.0 * GiB, clock: () => now, log: () => {}, readings: () => bad });
  for (let i = 0; i < 10; i++) { now += 2000; g2.tick(); }
  eq(g2.allowed(), 2, 'C-3: negative idleCores ignored, stays at 2 workers');

  bad = { totalBytes: 24 * GiB, freeBytes: NaN, pressure: 99, swapBytes: -5, idleCores: 8, busyCores: 2, ownBusyCores: 1 };
  now += 2000;
  g2.tick();
  eq(g2.allowed(), 2, 'C-3: NaN / invalid pressure / negative swap ignored, stays at 2');
  g2.stop();
}

// ---------------------------------------------------------------------------
// 7. C-4: Laptop sleep throws away pre-sleep readings, no verdict on wake
// ---------------------------------------------------------------------------
{
  let now = 10_000;
  let r = { totalBytes: 24 * GiB, freeBytes: 12 * GiB, pressure: 1, swapBytes: 0, idleCores: 0.2, busyCores: 8, ownBusyCores: 1 };
  const g = createGovernor({ kind: 'capture', max: 4, initial: 2, needBytes: 1.0 * GiB, clock: () => now, log: () => {}, readings: () => r });
  g.tick(); // 1 pre-sleep low-idle tick
  now += 300_000; // laptop sleeps 5 minutes
  g.report({ frames: 240, seconds: 305, startedAt: 10_000 }); // even if report() sees wake before tick()
  g.tick();
  eq(g.allowed(), 2, 'C-4: laptop sleep throws away pre-sleep contention, no verdict on wake');
  eq(g.decisions.length, 0, 'C-4: zero decisions emitted on wake');
  g.stop();
}

// ---------------------------------------------------------------------------
// 8. C-5: Post-delivery whole-unit judging; 4K 16x +2% second worker given back
// ---------------------------------------------------------------------------
{
  let now = 0;
  const g = createGovernor({
    kind: 'capture',
    max: 4,
    initial: 1,
    needBytes: estimateCaptureWorkerBytes(2160, 2880),
    waitForDelivery: true,
    clock: () => now,
    log: () => {},
    readings: () => ({ totalBytes: 24 * GiB, freeBytes: 12 * GiB, pressure: 1, swapBytes: 0, idleCores: 8, busyCores: 2, ownBusyCores: 2 }),
  });

  // Unit 0 (W1 cold first unit, warmup: true): 8.2 fps -> records memory bytes, throws away cold FPS!
  const u0Start = now;
  now += 2000;
  g.report({ frames: 120, seconds: 120 / 8.2, bytes: 1.65 * GiB, startedAt: u0Start, warmup: true });
  eq(g.state().steadyFps, null, 'C-5: cold warmup unit 0 does not set 1-worker baseline');
  ok(g.state().needBytes >= 1.65 * GiB, 'C-5: warmup unit still records worker memory footprint');
  now += 2000;
  g.tick();
  eq(g.allowed(), 1, 'C-5: stays at 1 worker until warm unit 1 sets baseline');

  // Unit 1 (W1 warm unit, warmup: false): 9.6 fps -> sets warm 1-worker baseline and probes 1 -> 2
  const u1BaseStart = now;
  now += 2000;
  g.report({ frames: 120, seconds: 120 / 9.6, startedAt: u1BaseStart, warmup: false });
  now += 2000;
  g.tick();
  eq(g.allowed(), 2, 'C-5: probed 1 -> 2 after warm unit 1');

  // Startup units started BEFORE W2 delivered OR W2 cold first unit (warmup: true) -> MUST be ignored!
  const u1Start = now;
  const u2Start = now + 500;
  now += 2000;
  g.report({ frames: 120, seconds: 120 / 6.2, startedAt: u1Start }); // before workerDelivered()
  eq(g.state().judging.reports, 0, 'C-5: ignores units reported before workerDelivered()');

  now += 1500;
  g.workerDelivered(); // W2 delivers first chunk
  now += 2000;
  g.report({ frames: 120, seconds: 120 / 6.2, startedAt: u2Start }); // started BEFORE delivery
  eq(g.state().judging.reports, 0, 'C-5: ignores units started before workerDelivered()');
  g.report({ frames: 120, seconds: 120 / 7.0, startedAt: now, warmup: true }); // W2 cold first unit
  eq(g.state().judging.reports, 0, 'C-5: ignores second browser cold first unit (warmup: true)');

  // 4 whole warm post-delivery units at +2% aggregate gain (9.79 fps total vs 9.6 fps warm baseline)
  for (let i = 0; i < 4; i++) {
    const uStart = now;
    now += 2000;
    g.report({ frames: 120, seconds: 240 / 9.79, startedAt: uStart, warmup: false });
  }
  eq(g.allowed(), 1, 'C-5: 4K 16x second worker giving +2% (warm vs warm) is given back (2 -> 1)');
  ok(g.decisions.some((d) => d.includes('2 -> 1 workers') && d.includes('not worth')), 'C-5: logged rejection decision');
  g.stop();
}

// ---------------------------------------------------------------------------
// 9. C-6: Single-line <= 200-char decisions & test runner preflight memory check
// ---------------------------------------------------------------------------
{
  let now = 0;
  const g = createGovernor({ kind: 'capture', max: 4, initial: 2, clock: () => now, log: () => {}, readings: () => ({}) });
  const ugly = `Browser crashed\nsecond line of stderr\n${'x'.repeat(300)}`;
  g.stepDown(ugly);
  eq(g.decisions.length, 1, 'C-6: emitted 1 decision');
  ok(!/[\r\n]/.test(g.decisions[0]), 'C-6: decision is strictly one line');
  const detail = g.decisions[0].split(': ').slice(1).join(': ');
  ok(detail.length <= 200, `C-6: detail truncated to <= 200 chars (got ${detail.length})`);
  g.stop();

  // Tests mode preflight caps initial parallel burst before starting first test.
  const gtTight = createGovernor({
    kind: 'tests',
    max: 12,
    initial: 7,
    needBytes: 0.6 * GiB,
    clock: () => 0,
    log: () => {},
    readings: () => ({ totalBytes: 24 * GiB, freeBytes: 4.5 * GiB, pressure: 1, swapBytes: 0, idleCores: 8, busyCores: 2, ownBusyCores: 0 }),
  });
  await gtTight.waitUntilFits();
  eq(gtTight.allowed(), 1, 'C-6 tests preflight: tight free memory caps 7 -> 1 before first start');
  gtTight.stop();

  const gtPress = createGovernor({
    kind: 'tests',
    max: 12,
    initial: 7,
    needBytes: 0.6 * GiB,
    clock: () => 0,
    log: () => {},
    readings: () => ({ totalBytes: 24 * GiB, freeBytes: 12 * GiB, pressure: 2, swapBytes: 0, idleCores: 8, busyCores: 2, ownBusyCores: 0 }),
  });
  await gtPress.waitUntilFits();
  eq(gtPress.allowed(), 1, 'C-6 tests preflight: pressure 2 caps 7 -> 1 before first start');
  gtPress.stop();

  const gtRoomy = createGovernor({
    kind: 'tests',
    max: 12,
    initial: 7,
    needBytes: 0.6 * GiB,
    clock: () => 0,
    log: () => {},
    readings: () => ({ totalBytes: 24 * GiB, freeBytes: 12 * GiB, pressure: 1, swapBytes: 0, idleCores: 8, busyCores: 2, ownBusyCores: 0 }),
  });
  await gtRoomy.waitUntilFits();
  eq(gtRoomy.allowed(), 7, 'C-6 tests preflight: ample memory keeps initial 7 jobs');
  gtRoomy.stop();
}

// ---------------------------------------------------------------------------
// 10. C-7: Targeted mutation kills (C2 swap-only, C3 pressure 4 urgent drop, C5 self-retire offset, C6 10 s window)
// ---------------------------------------------------------------------------
{
  // C3 kill: critical memory pressure (level 4) triggers onUrgentDrop IMMEDIATELY without 10 s settle delay.
  let now = 10_000;
  const urgentEvents = [];
  const g = createGovernor({
    kind: 'capture',
    max: 4,
    initial: 3,
    needBytes: 1.0 * GiB,
    clock: () => now,
    log: () => {},
    onUrgentDrop: (ev) => urgentEvents.push(ev),
    readings: () => ({ totalBytes: 24 * GiB, freeBytes: 5.0 * GiB, pressure: 4, swapBytes: 0, idleCores: 8, busyCores: 2, ownBusyCores: 2 }),
  });
  g.tick();
  eq(g.allowed(), 2, 'C-7 (C3): pressure 4 drops 3 -> 2 at once');
  eq(urgentEvents.length, 1, 'C-7 (C3): pressure 4 invokes onUrgentDrop');
  ok(g.decisions[0].includes('level 4') && g.decisions[0].includes('at once'), 'C-7 (C3): decision logs critical pressure 4');
  now += 2000; // < 10 s graceful settle — pressure 4 MUST still drop immediately!
  g.tick();
  eq(g.allowed(), 1, 'C-7 (C3): persistent pressure 4 drops 2 -> 1 immediately without 10 s settle');
  eq(urgentEvents.length, 2, 'C-7 (C3): second pressure 4 drop invokes onUrgentDrop');
  g.stop();
}

{
  // C2 kill: swap growth > 64 MB in 10 s alone (pressure=1, plenty of free RAM & idle cores) MUST step down.
  let now = 0;
  let swapBytes = 100 * MiB;
  const g = createGovernor({
    kind: 'capture',
    max: 4,
    initial: 2,
    needBytes: 1.0 * GiB,
    clock: () => now,
    log: () => {},
    readings: () => ({ totalBytes: 24 * GiB, freeBytes: 12 * GiB, pressure: 1, swapBytes, idleCores: 8, busyCores: 2, ownBusyCores: 2 }),
  });
  g.tick();
  now += 4000;
  swapBytes = 180 * MiB; // +80 MiB in 4 s (> 64 MiB limit)
  g.tick();
  eq(g.allowed(), 1, 'C-7 (C2): swap growth +80 MiB alone steps down 2 -> 1');
  ok(g.decisions[0].includes('swap grew'), 'C-7 (C2): decision cites swap growth');
  g.stop();
}

{
  // C5 kill: retiring 1 worker frees `needBytes` itself -> that own-worker bump MUST NOT break 120 s cooldown!
  // Use baseFree (5.5 GB) > reserve + need (3.0 + 2.0 = 5.0 GB) so `retiredOne ? needBytes : 0` is what holds cooldown.
  let now = 0;
  let freeBytes = 5.5 * GiB;
  const need = 2.0 * GiB;
  const g = createGovernor({
    kind: 'capture',
    max: 4,
    initial: 2,
    needBytes: need,
    clock: () => now,
    log: () => {},
    readings: () => ({ totalBytes: 16 * GiB, freeBytes, pressure: 1, swapBytes: 0, idleCores: 8, busyCores: 2, ownBusyCores: 2 }),
  });
  // Establish steadyFps and trigger non-memory stepDown (e.g. failed worker) at 5.5 GB free.
  g.report({ frames: 240, seconds: 8, startedAt: 0 });
  g.report({ frames: 240, seconds: 8, startedAt: 0 });
  g.tick();
  g.stepDown('worker exited');
  eq(g.allowed(), 1, 'C-7 (C5): stepped down 2 -> 1');
  // Self-retire frees 2.0 GB -> freeBytes becomes 5.5 + 2.0 = 7.5 GB (+36.4% over 5.5 GB if
  // `retiredOne ? needBytes : 0` were omitted, which would falsely break the 120 s cooldown!).
  freeBytes = 7.5 * GiB;
  for (let i = 0; i < 5; i++) {
    now += 2000;
    g.tick();
  }
  eq(g.allowed(), 1, 'C-7 (C5): own retired worker memory (+2.0 GB) must NOT break 120 s cooldown');
  g.stop();
}

{
  // C6 kill: brief 4 s CPU contention (< 10 s) must NOT step down; >= 10 s sustained MUST step down.
  let now = 0;
  let idleCores = 0.2;
  const g = createGovernor({
    kind: 'capture',
    max: 4,
    initial: 2,
    needBytes: 1.0 * GiB,
    clock: () => now,
    log: () => {},
    readings: () => ({ totalBytes: 24 * GiB, freeBytes: 12 * GiB, pressure: 1, swapBytes: 0, idleCores, busyCores: 8, ownBusyCores: 1 }),
  });
  g.tick();       // t=0: starts window
  now += 4000;
  g.tick();       // t=4 s: < 10 s -> must stay at 2
  eq(g.allowed(), 2, 'C-7 (C6): 4 s brief CPU contention must NOT step down');
  now += 4000;
  g.tick();       // t=8 s: still < 10 s -> must stay at 2
  eq(g.allowed(), 2, 'C-7 (C6): 8 s CPU contention must NOT step down yet');
  now += 2000;
  g.tick();       // t=10 s: sustained 10 s -> steps down 2 -> 1
  eq(g.allowed(), 1, 'C-7 (C6): sustained 10 s CPU contention steps down 2 -> 1');
  g.stop();
}

// ---------------------------------------------------------------------------
// 11. Browser-import safety & live host readings smoke check
// ---------------------------------------------------------------------------
{
  const src = fs.readFileSync(path.join(REPO_ROOT, 'src/runtime/governor.js'), 'utf8');
  ok(!/^\s*import\s+.*['"]node:/m.test(src), 'governor.js has zero static node:* imports (browser-safe)');
  ok(!/\bDate\.now\b/.test(src), 'governor.js never uses Date.now() for durations');

  const readLive = createSystemReadings();
  const sample = await readLive();
  ok(sample.totalBytes > 0, `live totalBytes > 0 (got ${sample.totalBytes})`);
  ok(sample.freeBytes === null || (sample.freeBytes >= 0 && sample.freeBytes <= sample.totalBytes), 'live freeBytes in [0, totalBytes]');
}

console.log(
  `[nengine:governor] PASS (${checks} checks; 36 Dec-23 pairs verified, ` +
  `${profileProof.checked.profiles} machine profiles x ${profileProof.checked.ticks} ticks, 3 planted faults caught, C-1..C-7 verified)`,
);
