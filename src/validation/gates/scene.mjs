#!/usr/bin/env node
/**
 * NEngine Scene Gate (`--gate src/validation/gates/scene.mjs` and CLI)
 *
 * Loads a scene inside an isolated Node worker with a hard timeout and `bake: false`, groups
 * frames by world, partitions multi-world `gateExceptions` and `bodyAccepts`, runs `auditScene()`
 * per active world with `SCENE_GATES` plus any `sceneGates(built)`, prints one line per gate and
 * a compact one-page fault summary (or every finding with `--all`), and exits 1 when not `ok`.
 *
 * Usage:
 *   node src/validation/gates/scene.mjs showcase/talking_scene.js [--start 0 --end 240] [--width 1280 --height 720] [--timeout 300000] [--json] [--all]
 */

import { realpathSync } from 'node:fs';
import { basename, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { withChecked } from '../proof.js';
import { SCENE_GATES, auditScene, surfaceClearanceGate } from '../scene_gates.js';
import { supportTransferGate } from '../support_transfers.js';
import {
  acceptSignature,
  cloneThemeForWorker,
  exceptionSignature,
  isBrowserError,
  loadSceneForGate,
  partitionAcceptsByWorld,
  partitionExceptionsByWorld,
  resolveFrameList,
  resolveTimeoutMs,
  runGateInWorker,
  shortError,
  validateGateContext,
} from './load_scene.mjs';

export const name = 'scene';
export const DEFAULT_TIMEOUT_MS = 300_000;

const ZERO_CHECKED = Object.freeze({ gates: 0, frames: 0 });
const SCENE_GATE_BY_NAME = new Map([...SCENE_GATES, supportTransferGate, surfaceClearanceGate].map((g) => [g.name, g]));
const COMPACT_FINDING_GROUPS = 10;

function refuse(code, message) {
  return {
    ok: false,
    violations: [{ gate: name, code, id: name, frame: null, until: null, message, measured: null, required: null }],
    warnings: [],
    accepted: [],
    away: [],
    gates: [],
    checked: ZERO_CHECKED,
  };
}

/** Strips non-cloneable raw Three.js/audit reports before posting across worker boundary or serializing JSON. */
function stripRawReports(report) {
  const cleanGates = (gates) => (gates ?? []).map(({ report: _raw, ...rest }) => rest);
  return {
    ...report,
    gates: cleanGates(report.gates),
    ...(report.worlds ? { worlds: report.worlds.map((w) => ({ ...w, gates: cleanGates(w.gates) })) } : {}),
  };
}

function formatFindingLine(v, extraCount = 0) {
  const at =
    v.frame != null
      ? v.until != null && v.until !== v.frame
        ? ` frames ${v.frame}..${v.until}`
        : ` frame ${v.frame}`
      : '';
  const tail = extraCount > 0 ? ` (+${extraCount} more)` : '';
  return `    - [${v.gate}] ${v.code} ${v.id}${at}: ${v.message}${tail}`;
}

/**
 * Formats one `auditScene()` or multi-world report as compact plain text (one line per gate).
 * By default (`all: false`) equal `(gate, code, id)` findings are grouped and the first 10 groups
 * are printed in full with the remainder counted so faulty runs stay on one screen; pass `{ all: true }`
 * (`--all`) to list every finding individually.
 */
export function formatSceneGateReport(report, label = 'scene', { all = false } = {}) {
  const lines = [];
  const worlds =
    Array.isArray(report.worlds) && report.worlds.length > 0
      ? report.worlds
      : [{ world: label, frames: report.checked?.frames ?? 0, ...report }];

  for (const w of worlds) {
    const counts = { clean: 0, found: 0, blind: 0, 'not needed': 0 };
    for (const g of w.gates ?? []) counts[g.state] = (counts[g.state] ?? 0) + 1;
    const status = w.ok ? 'CLEAN' : 'FAIL';
    const timePart =
      w.ms != null ? ` | ${(w.ms / 1000).toFixed(2)} s (posing ${((w.posing ?? 0) / 1000).toFixed(2)} s)` : '';
    lines.push(
      `# ${label}${w.world && w.world !== label ? ` [${w.world}]` : ''}: ${w.frames ?? w.checked?.frames ?? 0} frames | ${status} ` +
        `(${counts.clean} clean, ${counts.found} found, ${counts.blind} blind, ${counts['not needed']} not needed)${timePart}`,
    );
    if (w.away?.length) lines.push(`  away: ${w.away.join(', ')}`);
    for (const g of w.gates ?? []) {
      const timing =
        g.state === 'not needed'
          ? ''
          : g.posing > 0
            ? `${g.ms.toFixed(0).padStart(5)} ms (+${g.posing.toFixed(0)} ms posing)`
            : `${g.ms.toFixed(0).padStart(5)} ms`;
      const detail =
        g.state === 'not needed' || g.state === 'blind'
          ? g.why || ''
          : `${g.why ? `${g.why}; ` : ''}${g.checked ? JSON.stringify(g.checked) : ''}`;
      lines.push(`  ${g.name.padEnd(16)} ${g.state.padEnd(10)} ${timing.padEnd(27)} ${detail}`.trimEnd());
    }
    if (w.accepted?.length) {
      lines.push(`  accepted (${w.accepted.length}):`);
      for (const a of w.accepted) {
        const val = a.measured != null ? ` measured=${a.measured} most=${a.most}` : '';
        lines.push(`    - [${a.gate}] ${a.code} ${a.id}${val} (${a.why})`);
      }
    }
    if (w.violations?.length) {
      if (all) {
        lines.push(`  findings (${w.violations.length}):`);
        for (const v of w.violations) lines.push(formatFindingLine(v));
      } else {
        const groups = [];
        const byKey = new Map();
        for (const v of w.violations) {
          const key = `${v.gate}|${v.code}|${v.id}`;
          let g = byKey.get(key);
          if (!g) {
            g = { sample: v, count: 0 };
            byKey.set(key, g);
            groups.push(g);
          }
          g.count++;
        }
        const shown = groups.slice(0, COMPACT_FINDING_GROUPS);
        const rest = groups.slice(COMPACT_FINDING_GROUPS);
        const hdr =
          rest.length > 0
            ? `findings (${w.violations.length} across ${groups.length} groups; first ${shown.length} shown, --all for all):`
            : `findings (${w.violations.length}):`;
        lines.push(`  ${hdr}`);
        for (const g of shown) lines.push(formatFindingLine(g.sample, g.count - 1));
        if (rest.length > 0) {
          const byGate = new Map();
          let restCount = 0;
          for (const g of rest) {
            restCount += g.count;
            byGate.set(g.sample.gate, (byGate.get(g.sample.gate) ?? 0) + g.count);
          }
          const summary = [...byGate.entries()].map(([gn, n]) => `${gn} ${n}`).join(', ');
          lines.push(`    ... +${rest.length} more groups (${restCount} findings: ${summary}) — pass --all for everything`);
        }
      }
    }
  }
  return lines.join('\n');
}

function mergeMultiWorldSceneReports(worldReports, sharedExcCounts, sharedAccCounts) {
  if (worldReports.length === 1) return worldReports[0];

  const trackers = [
    {
      counts: sharedExcCounts,
      unused: new Map(),
      first: new Map(),
      sigOf: (v) => (v.code === 'EXCEPTION_NOT_NEEDED' ? exceptionSignature(v.gate, v.forCode ?? '', v.id, v.required) : null),
    },
    {
      counts: sharedAccCounts,
      unused: new Map(),
      first: new Map(),
      sigOf: (v) =>
        v.gate === 'bodies' && v.code === 'ACCEPT_NOT_NEEDED'
          ? acceptSignature(v.id, v.partA ?? '', v.with ?? '', v.from ?? null, v.until ?? null, v.required)
          : null,
    },
  ];
  const violations = [];

  for (const w of worldReports) {
    const keptForWorld = [];
    for (const v of w.violations ?? []) {
      let absorbed = false;
      for (const tr of trackers) {
        const sig = tr.sigOf(v);
        if (sig && tr.counts.has(sig)) {
          tr.unused.set(sig, (tr.unused.get(sig) ?? 0) + 1);
          if (!tr.first.has(sig)) tr.first.set(sig, v);
          absorbed = true;
          break;
        }
      }
      if (!absorbed) {
        keptForWorld.push(v);
        violations.push(v);
      }
    }
    w.violations = keptForWorld;
    w.ok = keptForWorld.length === 0;
  }

  for (const tr of trackers) {
    for (const [sig, needed] of tr.counts) {
      if (tr.unused.get(sig) === needed) violations.push(tr.first.get(sig));
    }
  }

  const gatesRan = worldReports.reduce((s, r) => s + (r.checked?.gates ?? 0), 0);
  const totalFrames = worldReports.reduce((s, r) => s + (r.checked?.frames ?? 0), 0);
  return withChecked(
    {
      ok: violations.length === 0 && worldReports.every((r) => r.ok),
      violations,
      warnings: worldReports.flatMap((r) => r.warnings),
      accepted: worldReports.flatMap((r) => r.accepted),
      away: [...new Set(worldReports.flatMap((r) => r.away))],
      gates: worldReports.flatMap((r) => r.gates.map((g) => ({ ...g, world: r.world }))),
      worlds: worldReports,
      ms: Number(worldReports.reduce((s, r) => s + (r.ms ?? 0), 0).toFixed(2)),
      posing: Number(worldReports.reduce((s, r) => s + (r.posing ?? 0), 0).toFixed(2)),
    },
    { gates: gatesRan, frames: totalFrames },
    { name },
  );
}

async function evaluateSceneGateInProcess(context, { allowDefaultRange = false, customGates = null } = {}) {
  const loaded = await loadSceneForGate(context, { gateName: name, allowDefaultRange });
  if (!loaded.ok) return refuse(loaded.code, loaded.message);

  const {
    label, director, worlds, allWorlds, fps, width, height, loop, still,
    captions, bodyAccepts, gateExceptions, sceneGates, talk, life,
  } = loaded;

  let baseGates = SCENE_GATES;
  const subsetRequested = Boolean(customGates) || Array.isArray(context.gateNames);
  if (customGates) {
    baseGates = customGates;
  } else if (Array.isArray(context.gateNames)) {
    baseGates = [];
    for (const gn of context.gateNames) {
      const g = SCENE_GATE_BY_NAME.get(gn);
      if (!g) return refuse('INVALID_CONTEXT', `scene gate cannot judge "${label}": unknown gate "${gn}"`);
      baseGates.push(g);
    }
  }

  const gates = [...baseGates, ...sceneGates];
  // A transfer belongs to the world containing both objects. A single-world scene
  // can also return its list directly from createScene.
  const transfers = w => w.world?.supportTransfers ?? (allWorlds.length === 1 ? loaded.built?.supportTransfers : null);
  const pairs = w => w.world?.surfacePairs ?? (allWorlds.length === 1 ? loaded.built?.surfacePairs : null);
  if (!subsetRequested && worlds.some(w => pairs(w) != null) && !gates.includes(surfaceClearanceGate)) gates.push(surfaceClearanceGate);
  if (!subsetRequested && worlds.some(w => transfers(w) != null) && !gates.includes(supportTransferGate)) {
    gates.push(supportTransferGate);
  }
  const activeGateNames = new Set(gates.map((g) => g.name));
  // When the caller asks for a subset of gates, keep scene-exported exceptions only for gates that will run.
  const activeSceneExceptions = subsetRequested
    ? gateExceptions.filter((e) => !e || typeof e !== 'object' || typeof e.gate !== 'string' || activeGateNames.has(e.gate.trim()))
    : gateExceptions;
  const activeBodyAccepts = !subsetRequested || activeGateNames.has('bodies') ? bodyAccepts : [];

  const extraExceptions = Array.isArray(context.exceptions) ? context.exceptions : [];
  const allExceptions = [...activeSceneExceptions, ...extraExceptions];
  const expect = context.expect ?? [];

  const partExc = partitionExceptionsByWorld(allExceptions, worlds, allWorlds, label, name);
  if (partExc.error) return refuse(partExc.error.code, partExc.error.message);
  const partAcc = partitionAcceptsByWorld(activeBodyAccepts, worlds, allWorlds, label, name);
  if (partAcc.error) return refuse(partAcc.error.code, partAcc.error.message);

  const evalFrame = (frame) => {
    director.evaluate(frame);
  };

  const worldReports = [];
  for (let i = 0; i < worlds.length; i++) {
    const w = worlds[i];
    try {
      const rep = auditScene(
        {
          root: w.root,
          figures: w.figures,
          camera: director.camera ?? null,
          width,
          height,
          evalFrame,
          frames: w.frames,
          fps,
          loop: worlds.length === 1 ? loop : false,
          still: context.still !== undefined ? Boolean(context.still) : still,
          director,
          talk: worlds.length === 1 ? talk : null,
          life: worlds.length === 1 ? life : null,
          captions,
          interactions: w.interactions,
          supportTransfers: transfers(w),
          surfacePairs: pairs(w),
          bodyAccepts: partAcc.acceptsByWorld[i],
        },
        { gates, expect, exceptions: partExc.exceptionsByWorld[i] },
      );
      worldReports.push({ world: w.name, frames: w.frames.length, ...rep });
    } catch (err) {
      const msg = shortError(err);
      return isBrowserError(err)
        ? refuse('SCENE_NEEDS_BROWSER', `scene gate cannot judge "${label}" in Node: evaluating the scene requires a browser (${msg})`)
        : refuse('SCENE_GATE_ERROR', `scene gate cannot judge "${label}": ${msg}`);
    }
  }

  return mergeMultiWorldSceneReports(worldReports, partExc.sharedWorldCounts, partAcc.sharedWorldCounts);
}

/**
 * Capture gate entry point (`--gate src/validation/gates/scene.mjs`).
 *
 * Runs scene loading, building, and auditing inside an isolated Node worker with a hard timeout
 * so dangling promises (`SCENE_UNSETTLED`) and hanging loops/timers (`SCENE_TIMEOUT`) always fail
 * cleanly with exit 1. Custom in-process gate objects enforce the same `timeoutMs` deadline.
 *
 * @param {object} context - `{ scene, start, end, frames, fps, width, height, theme, gates?, expect?, exceptions?, timeoutMs?, still? }`
 * @returns {Promise<object>} Common audit report (`{ ok, violations, warnings, accepted, away, gates, checked }`)
 */
export async function runSceneGate(context, { allowDefaultRange = false } = {}) {
  const ctxCheck = validateGateContext(context, name);
  if (!ctxCheck.ok) return refuse(ctxCheck.code, ctxCheck.message);
  const { sceneAbs, label, width, height, theme } = ctxCheck;

  if (!allowDefaultRange || context.frames != null || context.end != null) {
    const range = resolveFrameList(context, label, name);
    if (range.error) return refuse(range.error.code, range.error.message);
  }

  const timeoutCheck = resolveTimeoutMs(context, label, {
    gateName: name,
    envVar: 'NENGINE_SCENE_GATE_TIMEOUT_MS',
    defaultMs: DEFAULT_TIMEOUT_MS,
  });
  if (timeoutCheck.error) return refuse(timeoutCheck.error.code, timeoutCheck.error.message);
  const { timeoutMs } = timeoutCheck;

  let gateNames = null;
  let customGates = null;
  if (context.gates !== undefined) {
    if (!Array.isArray(context.gates)) {
      return refuse('INVALID_CONTEXT', `scene gate cannot judge "${label}": gates must be an array`);
    }
    const allBuiltIn = context.gates.every((g) => {
      const gn = typeof g === 'string' ? g : g?.name;
      return typeof gn === 'string' && SCENE_GATE_BY_NAME.has(gn) && (typeof g === 'string' || g === SCENE_GATE_BY_NAME.get(gn));
    });
    if (allBuiltIn) {
      gateNames = context.gates.map((g) => (typeof g === 'string' ? g : g.name));
    } else {
      customGates = context.gates;
    }
  }

  if (customGates) {
    const sec = Number((timeoutMs / 1000).toFixed(1));
    return new Promise((resolvePromise) => {
      let settled = false;
      const finish = (rep) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise(rep);
      };
      const timer = setTimeout(
        () => finish(refuse('SCENE_TIMEOUT', `scene gate cannot judge "${label}": timed out after ${sec}s (scene promise never settled or evaluation looped)`)),
        timeoutMs,
      );
      evaluateSceneGateInProcess(context, { allowDefaultRange, customGates })
        .then(finish)
        .catch((err) =>
          finish(
            isBrowserError(err)
              ? refuse('SCENE_NEEDS_BROWSER', `scene gate cannot judge "${label}" in Node: the scene requires a browser (${shortError(err)})`)
              : refuse('SCENE_GATE_ERROR', `scene gate cannot judge "${label}": ${shortError(err)}`),
          ),
        );
    });
  }

  const payload = {
    context: {
      scene: sceneAbs,
      start: context.start,
      end: context.end,
      frames: context.frames ?? null,
      fps: context.fps,
      width,
      height,
      theme: cloneThemeForWorker(theme),
      loop: context.loop,
      still: context.still,
      gateNames,
      expect: context.expect ?? [],
      exceptions: context.exceptions ?? [],
    },
    allowDefaultRange,
  };

  return runGateInWorker({
    workerUrl: new URL(import.meta.url),
    workerKey: '__sceneGateWorker',
    payload,
    label,
    gateName: name,
    timeoutMs,
    errorCode: 'SCENE_GATE_ERROR',
    refuse,
  });
}

if (!isMainThread && workerData?.__sceneGateWorker === true && parentPort) {
  (async () => {
    const label = workerData.payload?.context?.scene ? basename(workerData.payload.context.scene) : 'scene';
    try {
      const report = await evaluateSceneGateInProcess(workerData.payload.context, {
        allowDefaultRange: Boolean(workerData.payload.allowDefaultRange),
      });
      parentPort.postMessage({ report: stripRawReports(report) });
    } catch (err) {
      const report = isBrowserError(err)
        ? refuse('SCENE_NEEDS_BROWSER', `scene gate cannot judge "${label}" in Node: the scene requires a browser (${shortError(err)})`)
        : refuse('SCENE_GATE_ERROR', `scene gate cannot judge "${label}": ${shortError(err)}`);
      parentPort.postMessage({ report });
    }
  })();
}

export default runSceneGate;

// ── CLI Entry Point ──────────────────────────────────────────────────────────

export function isSameEntryPoint(argv1, modulePathOrUrl = import.meta.url, platform = process.platform) {
  if (!argv1) return false;
  const modPath =
    typeof modulePathOrUrl === 'string' && modulePathOrUrl.startsWith('file:')
      ? fileURLToPath(modulePathOrUrl)
      : String(modulePathOrUrl);
  const res = platform === 'win32' ? win32.resolve : resolve;
  const norm = (p) => {
    let out;
    if (platform === process.platform) {
      try {
        out = realpathSync(res(p));
      } catch {
        out = res(p);
      }
    } else {
      out = res(p);
    }
    return platform === 'win32' ? out.toLowerCase() : out;
  };
  return norm(argv1) === norm(modPath);
}

async function runCli() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      start: { type: 'string' },
      end: { type: 'string' },
      width: { type: 'string' },
      height: { type: 'string' },
      json: { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      timeout: { type: 'string' },
    },
  });

  if (positionals.length !== 1) {
    console.error('Usage: node src/validation/gates/scene.mjs <scene.js> [--start N --end M] [--width W --height H] [--timeout ms] [--json] [--all]');
    process.exit(2);
  }

  const scene = positionals[0];
  const ctx = { scene };
  if (values.start !== undefined) ctx.start = Number(values.start);
  if (values.end !== undefined) ctx.end = Number(values.end);
  if (values.width !== undefined) ctx.width = Number(values.width);
  if (values.height !== undefined) ctx.height = Number(values.height);
  if (values.timeout !== undefined) ctx.timeoutMs = Number(values.timeout);

  const report = await runSceneGate(ctx, { allowDefaultRange: true });
  if (values.json) {
    console.log(JSON.stringify(stripRawReports(report), null, 2));
  } else {
    console.log(formatSceneGateReport(report, scene, { all: values.all }));
  }
  if (!report.ok) process.exit(1);
}

if (isMainThread && isSameEntryPoint(process.argv[1])) {
  runCli().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}
