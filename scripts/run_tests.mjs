#!/usr/bin/env node
/**
 * NEngine Headless Test Runner
 *
 * Discovers every top-level `tests/test_*.mjs` (excluding `tests/pixels/`), runs
 * each in its own Node process, prints one line per file (`ok` or `FAILED`,
 * elapsed seconds, name), and prints bounded tail output only for failed files.
 *
 * Files whose source calls `performance.now(`, `assertPace(` or `measurePace(` may limit what work costs and
 * run one at a time after all parallel files finish.
 *
 * Usage:
 *   node scripts/run_tests.mjs [--shard i/n] [--jobs k] [--only text] [--skip text] [--all-parts] [--list]
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { GiB, createGovernor } from '../src/runtime/governor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_TESTS_DIR = path.join(REPO_ROOT, 'tests');

const DEFAULT_SECONDS = 3;
export const DEFAULT_LIMIT_SECONDS = 20 * 60;
export const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const REAP_GRACE_MS = 250;
const ABORT_GRACE_MS = 300;
const PERF_BUDGET_RE = /\b(performance\.now|assertPace|measurePace)\s*\(/;
const PART_PLAN_START_RE = /^export\s+const\s+PART_PLAN\s*=\s*(?:Object\.freeze\s*\(\s*)?\{/m;
const SKIP_LINE_RE = /^skipped here, runs on its own:\s+(\S+)\s*$/;

// Measured run times (seconds) for suites over 5 s, used only to balance shards
// longest-first. Missing files still run and count as 3 s.
const KNOWN_SECONDS = Object.freeze({
  'test_library_integrity.mjs': 464.9,
  'test_sweeping.mjs': 179.8,
  'test_seat_fit.mjs': 121.2,
  'test_body_outline.mjs': 86.0,
  'test_hanging_cloth.mjs': 67.0,
  'test_sight_crossings.mjs': 79.8,
  'test_leg_clearance.mjs': 60.0,
  'test_body_gate.mjs': 51.8,
  'test_door_actions.mjs': 51.8,
  'test_seat_postures.mjs': 247.1,
  'test_handover.mjs': 1150,
  'test_seating.mjs': 81.7,
  'test_indoor_settings.mjs': 44.1,
  'test_terrain_walk.mjs': 42.0,
  'test_smoking_sticks.mjs': 37.0,
  'test_tea.mjs': 34.2,
  'test_media.mjs': 32.9,
  'test_arm_posture.mjs': 32.6,
  'test_footwear.mjs': 31.5,
  'test_guide.mjs': 30.0,
  'test_soft_legs.mjs': 19.0,
  'test_same_bits.mjs': 5.0,
  'test_audit_input.mjs': 29.8,
  'test_hands.mjs': 28.3,
  'test_haircut.mjs': 27.1,
  'test_connections.mjs': 26.4,
  'test_film_audit.mjs': 24.9,
  'test_gestures.mjs': 22.0,
  'test_backgammon.mjs': 21.8,
  'test_clothing.mjs': 18.8,
  'test_film_steps.mjs': 18.5,
  'test_transitions.mjs': 17.7,
  'test_appearances.mjs': 16.3,
  'test_hair.mjs': 14.3,
  'test_landings.mjs': 14.0,
  'test_doors_windows.mjs': 13.5,
  'test_desk_activities.mjs': 12.9,
  'test_signs.mjs': 11.3,
  'test_scene_fingerprint.mjs': 11.2,
  'test_motion_envelope.mjs': 11.1,
  'test_runner.mjs': 10.9,
  'test_talking.mjs': 10.6,
  'test_physical.mjs': 9.9,
  'test_arch_kit.mjs': 9.5,
  'test_vessels_lights.mjs': 9.5,
  'test_paving.mjs': 9.2,
  'test_foot_steps.mjs': 9.0,
  'test_standing_idle.mjs': 8.6,
  'test_outdoor_settings.mjs': 8.5,
  'test_contact_fidelity.mjs': 45,
  'test_mix.mjs': 7.4,
  'test_upper_body.mjs': 6.0,
  'test_music_instruments.mjs': 5.6,
  'test_daily_life.mjs': 5.4,
  'test_gait_posture.mjs': 5.3,
  // Additional character, library, and studio suites (balanced longest-first across shards)
  'test_two_people.mjs': 240.0,
  'test_musicians_body.mjs': 65.0,
  'test_cloth_everywhere.mjs': 45.0,
  'test_drinks_phones_keys.mjs': 42.0,
  'test_carrying.mjs': 35.0,
  'test_dustpan_work.mjs': 32.0,
  'test_low_work.mjs': 30.0,
  'test_vehicle_use.mjs': 28.0,
  'test_trains_railways.mjs': 26.0,
  'test_arms_at_rest.mjs': 24.0,
  'test_soul_craft.mjs': 22.0,
  'test_missing_gates.mjs': 20.0,
  'test_seat_softness.mjs': 18.0,
  'test_cloth_swing.mjs': 16.0,
  'test_proportions_and_wardrobe.mjs': 15.0,
  'test_walk_manner.mjs': 130,
  'test_jog_and_stairs.mjs': 14.0,
  'test_gothic_models.mjs': 12.0,
  'test_vehicles.mjs': 10.0,
});

const cmpName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function parsePositiveInt(raw, flag) {
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(`Invalid ${flag} value "${raw}": expected a positive integer`);
  }
  return Number.parseInt(raw, 10);
}

function parseShard(raw) {
  const m = raw.match(/^([1-9]\d*)\/([1-9]\d*)$/);
  if (!m) {
    throw new Error(`Invalid --shard value "${raw}": expected i/n (e.g. 1/3)`);
  }
  const index = Number.parseInt(m[1], 10);
  const total = Number.parseInt(m[2], 10);
  if (index > total) {
    throw new Error(`Invalid --shard value "${raw}": shard index ${index} exceeds total ${total}`);
  }
  return { index, total };
}

function parseCli(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      shard: { type: 'string' },
      jobs: { type: 'string' },
      only: { type: 'string', multiple: true },
      skip: { type: 'string', multiple: true },
      'all-parts': { type: 'boolean', default: false },
      list: { type: 'boolean', default: false },
      dir: { type: 'string' },
      limit: { type: 'string' },
    },
  });

  const cores = os.availableParallelism();
  const defaultJobs = Math.max(1, Math.floor(cores / 2));
  const jobsExplicit = values.jobs !== undefined;
  const jobs = jobsExplicit ? parsePositiveInt(values.jobs, '--jobs') : defaultJobs;
  const shard = values.shard !== undefined ? parseShard(values.shard) : null;

  let limitSeconds = DEFAULT_LIMIT_SECONDS;
  if (values.limit !== undefined) {
    limitSeconds = Number(values.limit);
    if (!Number.isFinite(limitSeconds) || limitSeconds <= 0) {
      throw new Error(`Invalid --limit value "${values.limit}": expected a positive number of seconds`);
    }
  }

  const only = values.only ?? [];
  const skip = values.skip ?? [];
  for (const term of only) {
    if (!term) throw new Error('Invalid --only value: must be non-empty');
  }
  for (const term of skip) {
    if (!term) throw new Error('Invalid --skip value: must be non-empty');
  }

  const rawDir = values.dir !== undefined ? path.resolve(values.dir) : DEFAULT_TESTS_DIR;
  if (!fs.existsSync(rawDir) || !fs.statSync(rawDir).isDirectory()) {
    throw new Error(`Test directory not found: ${rawDir}`);
  }
  // Canonicalize so Node ESM realpath `import.meta.url` matches `process.argv[1]`.
  const testsDir = fs.realpathSync(rawDir);

  return { jobs, jobsExplicit, shard, only, skip, allParts: values['all-parts'], list: values.list, testsDir, limitSeconds };
}

function discoverTests(testsDir) {
  const names = [];
  for (const entry of fs.readdirSync(testsDir, { withFileTypes: true })) {
    if (!/^test_.*\.mjs$/.test(entry.name)) continue;
    if (entry.isFile()) {
      names.push(entry.name);
      continue;
    }
    if (entry.isSymbolicLink()) {
      const full = path.join(testsDir, entry.name);
      if (!fs.existsSync(full)) {
        throw new Error(`Broken symlink in test directory: ${entry.name}`);
      }
      if (fs.statSync(full).isFile()) names.push(entry.name);
    }
  }
  names.sort(cmpName);
  return names;
}

function extractPartPlanJson(source) {
  const m = source.match(PART_PLAN_START_RE);
  if (!m) return null;
  const openIdx = m.index + m[0].length - 1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openIdx; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(openIdx, i + 1);
    }
  }
  return null;
}

function inspectEntry(testsDir, name) {
  const filePath = fs.realpathSync(path.join(testsDir, name));
  const source = fs.readFileSync(filePath, 'utf8');
  let partPlan = null;
  if (PART_PLAN_START_RE.test(source)) {
    const jsonText = extractPartPlanJson(source);
    if (!jsonText) {
      throw new Error(`${name}: PART_PLAN must be a balanced JSON object literal`);
    }
    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    } catch (err) {
      throw new Error(`${name}: PART_PLAN must be a JSON object literal (${err.message})`);
    }
    const { total, ordinary, partSeconds, ordinarySummary, omittedSummary } = parsed;
    if (!Number.isInteger(total) || total < 1) {
      throw new Error(`${name}: PART_PLAN.total must be a positive integer`);
    }
    if (ordinary !== undefined && !Array.isArray(ordinary)) {
      throw new Error(`${name}: PART_PLAN.ordinary must be an array of unique 1..${total} part numbers`);
    }
    const ordList = ordinary !== undefined ? ordinary : Array.from({ length: total }, (_, i) => i + 1);
    if (!ordList.length || new Set(ordList).size !== ordList.length || !ordList.every((p) => Number.isInteger(p) && p >= 1 && p <= total)) {
      throw new Error(`${name}: PART_PLAN.ordinary must contain unique valid 1..${total} part numbers`);
    }
    if (partSeconds !== undefined && !Array.isArray(partSeconds)) {
      throw new Error(`${name}: PART_PLAN.partSeconds must be an array of numbers`);
    }
    partPlan = { total, ordinary: ordList, partSeconds, ordinarySummary, omittedSummary };
  }
  return {
    name,
    baseName: name,
    filePath,
    args: [],
    seconds: KNOWN_SECONDS[name] ?? DEFAULT_SECONDS,
    serial: PERF_BUDGET_RE.test(source),
    partPlan,
  };
}

function expandEntries(entries, allParts) {
  const expanded = [];
  const omitted = [];
  for (const entry of entries) {
    if (!entry.partPlan) {
      expanded.push(entry);
      continue;
    }
    const { total, ordinary, partSeconds, ordinarySummary, omittedSummary } = entry.partPlan;
    const chosen = allParts ? Array.from({ length: total }, (_, i) => i + 1) : ordinary;
    const chosenSet = new Set(chosen);
    const leftOut = [];
    for (let p = 1; p <= total; p++) {
      if (!chosenSet.has(p)) leftOut.push(p);
    }
    for (const p of chosen) {
      const est = Array.isArray(partSeconds) && Number.isFinite(partSeconds[p - 1])
        ? partSeconds[p - 1]
        : entry.seconds;
      expanded.push({
        name: `${entry.name} --part ${p}/${total}`,
        baseName: entry.name,
        filePath: entry.filePath,
        args: ['--part', `${p}/${total}`],
        seconds: est,
        serial: entry.serial,
      });
    }
    if (leftOut.length > 0) {
      omitted.push({
        file: entry.name,
        total,
        ran: chosen,
        leftOut,
        ordinarySummary: ordinarySummary || `${chosen.length} of ${total} parts`,
        omittedSummary: omittedSummary || `parts ${leftOut.join(', ')} of ${total}`,
      });
    }
  }
  return { expanded, omitted };
}

function formatOmittedLines(omitted, { isList = false, isSharded = false } = {}) {
  const phrase = isSharded ? 'ordinary cover uses' : isList ? 'selects' : 'ran';
  return omitted.map(
    (o) =>
      `Omitted (ordinary run): ${o.file} ${phrase} ${o.ran.length}/${o.total} parts (${o.ordinarySummary}); left out ${o.leftOut.length} part(s) (${o.omittedSummary}) — pass --all-parts for the complete matrix`,
  );
}

function selectShard(entries, shard) {
  const sorted = [...entries].sort((a, b) => b.seconds - a.seconds || cmpName(a.name, b.name));
  if (!shard) return sorted;

  const buckets = Array.from({ length: shard.total }, () => ({ total: 0, items: [] }));
  for (const item of sorted) {
    let best = buckets[0];
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i].total < best.total) best = buckets[i];
    }
    best.items.push(item);
    best.total += item.seconds;
  }
  return buckets[shard.index - 1].items;
}

function killTree(child, signal) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], {
        stdio: 'ignore',
        timeout: 5000,
        windowsHide: true,
      });
      return;
    } catch {
      // Fall back to direct child kill if taskkill is unavailable or process already exited.
    }
    try {
      child.kill();
    } catch {
      // Already gone.
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
    return;
  } catch {
    // Fall back to direct child signal if process group already exited.
  }
  try {
    child.kill(signal);
  } catch {
    // Already gone.
  }
}

function isGroupAlive(pid) {
  if (!pid) return false;
  const target = process.platform !== 'win32' ? -pid : pid;
  try {
    process.kill(target, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function reapProcessGroup(child, signal = 'SIGTERM', graceMs = REAP_GRACE_MS) {
  if (!child?.pid) return;
  killTree(child, signal);
  if (!isGroupAlive(child.pid)) return;
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && isGroupAlive(child.pid)) {
    await delay(25);
  }
  if (isGroupAlive(child.pid)) {
    killTree(child, 'SIGKILL');
    const hardDeadline = Date.now() + 2000;
    while (Date.now() < hardDeadline && isGroupAlive(child.pid)) {
      await delay(10);
    }
  }
}

function createTailBuffer(maxBytes) {
  let chunks = [];
  let keptBytes = 0;
  let totalBytes = 0;
  let hasNonWhitespace = false;

  return {
    push(chunk) {
      totalBytes += chunk.length;
      if (!hasNonWhitespace) {
        for (let i = 0; i < chunk.length; i++) {
          const b = chunk[i];
          if (b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) {
            hasNonWhitespace = true;
            break;
          }
        }
      }
      if (chunk.length >= maxBytes) {
        const kept = chunk.subarray(chunk.length - maxBytes);
        chunks = [kept];
        keptBytes = kept.length;
        return;
      }
      chunks.push(chunk);
      keptBytes += chunk.length;
      while (keptBytes > maxBytes) {
        const overflow = keptBytes - maxBytes;
        if (chunks[0].length <= overflow) {
          keptBytes -= chunks.shift().length;
        } else {
          chunks[0] = chunks[0].subarray(overflow);
          keptBytes -= overflow;
        }
      }
    },
    get totalBytes() { return totalBytes; },
    get keptBytes() { return keptBytes; },
    get droppedBytes() { return totalBytes - keptBytes; },
    get hasNonWhitespace() { return hasNonWhitespace; },
    writeTo(stream) {
      for (const buf of chunks) stream.write(buf);
      const last = chunks[chunks.length - 1];
      return Boolean(last && last.length > 0 && last[last.length - 1] === 0x0a);
    },
  };
}

function runTestFile(entry, limitSeconds, activeChildren, skipEnvValue) {
  return new Promise((resolve) => {
    const startNs = process.hrtime.bigint();
    const limitMs = Math.round(limitSeconds * 1000);
    const graceMs = Math.min(1000, Math.max(200, Math.round(limitMs * 0.2)));
    const tail = createTailBuffer(MAX_OUTPUT_BYTES);
    const skippedInChild = new Set();
    let stdoutLineBuf = '';
    let timedOut = false;
    let settled = false;
    let killTimer = null;

    const childEnv = { ...process.env };
    if (skipEnvValue) childEnv.NENGINE_SKIP_NESTED = skipEnvValue;
    else delete childEnv.NENGINE_SKIP_NESTED;

    const child = spawn(process.execPath, [entry.filePath, ...(entry.args ?? [])], {
      cwd: REPO_ROOT,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    activeChildren.add(child);

    const scanSkipLines = (text, flush = false) => {
      stdoutLineBuf += text;
      const parts = stdoutLineBuf.split(/\r?\n/);
      stdoutLineBuf = flush ? '' : parts.pop();
      for (const line of parts) {
        const m = line.match(SKIP_LINE_RE);
        if (m) skippedInChild.add(m[1]);
      }
    };

    child.stdout.on('data', (chunk) => {
      tail.push(chunk);
      scanSkipLines(chunk.toString('utf8'));
    });
    child.stderr.on('data', (chunk) => tail.push(chunk));

    // Reap any lingering non-detached helpers as soon as the suite exits.
    child.on('exit', () => {
      if (!timedOut) killTree(child, 'SIGTERM');
    });

    const finish = async (code, signal, spawnErr = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);

      await reapProcessGroup(child, timedOut ? 'SIGKILL' : 'SIGTERM', REAP_GRACE_MS);
      activeChildren.delete(child);
      scanSkipLines('', true);

      const seconds = Number(process.hrtime.bigint() - startNs) / 1e9;
      const silent = !spawnErr && !timedOut && code === 0 && !signal && !tail.hasNonWhitespace;
      const passed = !spawnErr && !timedOut && code === 0 && !signal && tail.hasNonWhitespace;
      if (passed) {
        console.log(`ok     ${seconds.toFixed(1).padStart(6)}s  ${entry.name}`);
      } else {
        const reason = spawnErr
          ? `spawn error: ${spawnErr.message}`
          : timedOut
            ? `timeout after ${limitSeconds}s`
            : signal
              ? `signal ${signal}`
              : silent
                ? 'no output; ran nothing'
                : `exit ${code}`;
        console.log(`FAILED ${seconds.toFixed(1).padStart(6)}s  ${entry.name} (${reason})`);
        if (tail.totalBytes > 0) {
          process.stdout.write(`--- output of ${entry.name} ---\n`);
          if (tail.droppedBytes > 0) {
            process.stdout.write(
              `... (${tail.droppedBytes} bytes omitted, showing last ${tail.keptBytes} bytes) ...\n`,
            );
          }
          const endedWithNewline = tail.writeTo(process.stdout);
          if (!endedWithNewline) process.stdout.write('\n');
          process.stdout.write(`--- end of ${entry.name} ---\n`);
        }
      }
      resolve({ ok: passed, name: entry.name, baseName: entry.baseName ?? entry.name, seconds, skipped: [...skippedInChild] });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child, 'SIGTERM');
      killTimer = setTimeout(() => {
        killTree(child, 'SIGKILL');
        // Destroy pipes so a detached grandchild holding stdio cannot hang the runner.
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(null, 'SIGKILL');
      }, graceMs);
      killTimer.unref();
    }, limitMs);

    child.on('error', (err) => finish(1, null, err));
    child.on('close', (code, signal) => finish(code, signal));
  });
}

export function createRunnerGovernor({
  cores = os.availableParallelism(),
  initial = Math.max(1, Math.floor(cores / 2)),
  needBytes = Math.round(0.6 * GiB),
  readings = null,
  clock = null,
  log = (line) => console.log(line),
  childPids = null,
  onChange = null,
} = {}) {
  return createGovernor({
    kind: 'tests',
    max: Math.max(1, cores - 2),
    initial,
    needBytes,
    readings,
    clock,
    log,
    childPids,
    onChange,
  });
}

async function main() {
  let opts;
  let discovered;
  try {
    opts = parseCli(process.argv.slice(2));
    discovered = discoverTests(opts.testsDir);
  } catch (err) {
    console.error(`[run_tests] ${err.message}`);
    process.exitCode = 1;
    return;
  }

  if (discovered.length === 0) {
    console.error(`[run_tests] No test_*.mjs files found in ${opts.testsDir}`);
    process.exitCode = 1;
    return;
  }

  let selected = discovered;
  if (opts.only.length > 0) {
    selected = selected.filter((name) => opts.only.some((needle) => name.includes(needle)));
  }
  if (opts.skip.length > 0) {
    selected = selected.filter((name) => !opts.skip.some((needle) => name.includes(needle)));
  }
  if (selected.length === 0) {
    console.error('[run_tests] Zero test files selected after --only / --skip filters');
    process.exitCode = 1;
    return;
  }
  const unmatched = opts.only.filter((needle) => !discovered.some((name) => name.includes(needle)));
  if (unmatched.length > 0) {
    console.error(`[run_tests] No test file matches --only ${unmatched.join(', ')}`);
    process.exitCode = 1;
    return;
  }

  let rawEntries;
  try {
    rawEntries = selected.map((name) => inspectEntry(opts.testsDir, name));
  } catch (err) {
    console.error(`[run_tests] ${err.message}`);
    process.exitCode = 1;
    return;
  }
  const { expanded: entries, omitted } = expandEntries(rawEntries, opts.allParts);
  const chosen = selectShard(entries, opts.shard);
  const parallel = chosen.filter((e) => !e.serial);
  const serial = chosen.filter((e) => e.serial);
  const ordered = [...parallel, ...serial];
  const shardTag = opts.shard ? ` [shard ${opts.shard.index}/${opts.shard.total}]` : '';

  if (opts.list) {
    let expectedTotal = 0;
    for (const entry of ordered) {
      expectedTotal += entry.seconds;
      const mode = entry.serial ? 'serial' : 'parallel';
      console.log(`${entry.seconds.toFixed(1).padStart(6)}s  ${mode.padEnd(8)}  ${entry.name}`);
    }
    console.log(
      `Total: ${ordered.length} files (${parallel.length} parallel, ${serial.length} serial), expected ${expectedTotal.toFixed(1)}s${shardTag}`,
    );
    for (const line of formatOmittedLines(omitted, { isList: true, isSharded: Boolean(opts.shard) })) {
      console.log(line);
    }
    return;
  }

  if (chosen.length === 0) {
    console.error(`[run_tests] Zero test files assigned to shard ${opts.shard.index}/${opts.shard.total}`);
    process.exitCode = 1;
    return;
  }

  const activeChildren = new Set();
  let aborted = false;
  let aborting = false;
  const abortChildren = async (signal) => {
    const exitCode = signal === 'SIGTERM' ? 143 : 130;
    aborted = true;
    if (aborting) {
      for (const child of activeChildren) killTree(child, 'SIGKILL');
      process.exit(exitCode);
    }
    aborting = true;
    const targets = [...activeChildren];
    await Promise.all(targets.map((child) => reapProcessGroup(child, signal, ABORT_GRACE_MS)));
    process.exit(exitCode);
  };
  process.on('SIGINT', () => { void abortChildren('SIGINT'); });
  process.on('SIGTERM', () => { void abortChildren('SIGTERM'); });

  const callerSkipRaw = (process.env.NENGINE_SKIP_NESTED || '').trim();
  const callerSkipItems = callerSkipRaw
    ? callerSkipRaw.split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  const wildcardSkip = callerSkipItems.includes('*');
  const callerNamedSkips = callerSkipItems.filter((s) => s !== '*');
  const runNames = [...new Set(ordered.map((e) => e.baseName ?? e.name))];
  const skipEnvFor = (entry) => {
    if (wildcardSkip) return callerSkipRaw;
    const selfBase = entry.baseName ?? entry.name;
    const otherRun = runNames.filter((n) => n !== selfBase);
    const combined = [...new Set([...callerNamedSkips, ...otherRun])];
    return combined.length > 0 ? combined.join(',') : null;
  };

  const wallStart = process.hrtime.bigint();
  const results = [];
  let reportedJobs = opts.jobs;

  if (parallel.length > 0) {
    let governor = null;
    let nextIdx = 0;
    let running = 0;
    let resolveDone = null;
    const allDone = new Promise((r) => {
      resolveDone = r;
    });

    const scheduleMore = () => {
      if (aborted) {
        if (running === 0) resolveDone();
        return;
      }
      const limit = governor ? governor.allowed() : opts.jobs;
      while (!aborted && nextIdx < parallel.length && running < limit) {
        const entry = parallel[nextIdx++];
        running++;
        governor?.setPending(parallel.length - nextIdx + running);
        void runTestFile(entry, opts.limitSeconds, activeChildren, skipEnvFor(entry))
          .then((res) => {
            results.push(res);
          })
          .finally(() => {
            running--;
            governor?.setPending(parallel.length - nextIdx + running);
            governor?.report({ frames: 1, seconds: 1 });
            if ((aborted || nextIdx >= parallel.length) && running === 0) {
              resolveDone();
            } else {
              scheduleMore();
            }
          });
      }
      if ((aborted || nextIdx >= parallel.length) && running === 0) {
        resolveDone();
      }
    };

    if (!opts.jobsExplicit) {
      const cores = os.availableParallelism();
      governor = createRunnerGovernor({
        cores,
        initial: opts.jobs,
        childPids: () => [...activeChildren].map((c) => c.pid).filter(Boolean),
        onChange: ({ from, to }) => {
          if (to > from) scheduleMore();
        },
      });
      governor.setPending(parallel.length);
      // Check free memory and pressure before launching the initial parallel burst.
      await governor.waitUntilFits();
    }

    try {
      scheduleMore();
      await allDone;
      if (governor) reportedJobs = governor.allowed();
    } finally {
      governor?.stop();
    }
  }

  for (const entry of serial) {
    if (aborted) break;
    results.push(await runTestFile(entry, opts.limitSeconds, activeChildren, skipEnvFor(entry)));
  }

  if (aborted) return;

  const failedBaseNames = new Set(results.filter((r) => !r.ok).map((r) => r.baseName ?? r.name));
  const passedNames = new Set(
    results.filter((r) => r.ok && !failedBaseNames.has(r.baseName ?? r.name)).map((r) => r.baseName ?? r.name),
  );
  const ranNames = new Set(results.map((r) => r.baseName ?? r.name));
  const mustHavePassed = new Set(callerNamedSkips);
  if (!wildcardSkip) {
    for (const r of results) {
      for (const skippedName of r.skipped) mustHavePassed.add(skippedName);
    }
    if (runNames.length > 1) {
      for (const name of runNames) {
        if (!ranNames.has(name)) mustHavePassed.add(name);
      }
    }
  }
  const unverifiedSkips = [...mustHavePassed].filter((name) => !passedNames.has(name)).sort(cmpName);
  for (const name of unverifiedSkips) {
    console.error(`[run_tests] FAILED skip check: "${name}" was in NENGINE_SKIP_NESTED but did not run and pass in this invocation`);
  }

  const wallSec = Number(process.hrtime.bigint() - wallStart) / 1e9;
  const failed = results.filter((r) => !r.ok);
  const passed = results.length - failed.length;
  console.log(
    `Summary: ${passed} ok, ${failed.length} failed in ${wallSec.toFixed(1)}s (jobs=${reportedJobs}, serial=${serial.length})${shardTag}`,
  );
  for (const line of formatOmittedLines(omitted, { isList: false, isSharded: Boolean(opts.shard) })) {
    console.log(line);
  }
  if (failed.length > 0 || unverifiedSkips.length > 0) {
    process.exitCode = 1;
  }
}

export function isSameScriptPath(a, b, platform = process.platform) {
  if (!a || !b) return false;
  const res = platform === 'win32' ? path.win32.resolve : path.resolve;
  const norm = (p) => {
    let out;
    if (platform === process.platform) {
      try {
        out = fs.realpathSync(res(p));
      } catch {
        out = res(p);
      }
    } else {
      out = res(p);
    }
    return platform === 'win32' ? out.toLowerCase() : out;
  };
  return norm(a) === norm(b);
}

const isMain = Boolean(process.argv[1]) && isSameScriptPath(process.argv[1], __filename);
if (isMain) {
  await main();
}
