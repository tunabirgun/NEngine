/**
 * NEngine Shared Scene Loader for Validation Gates (`src/validation/gates/load_scene.mjs`)
 *
 * Single Node loader shared by `src/validation/gates/scene.mjs` and `src/validation/gates/bodies.mjs`:
 * mirrors `capture.html`'s importmap (`resolveThreePackageRoot()` + Node 22.0–22.14 `module.register()`
 * fallback), validates context and frame bounds (never silently clamping), rejects misspelled scene
 * exports, discovers figures and world identifiers, partitions multi-world `bodyAccepts` and
 * `gateExceptions` cleanly without overwriting shared names, and runs gate scripts inside an isolated
 * Node `Worker` with a hard timeout (`SCENE_UNSETTLED` / `SCENE_TIMEOUT`).
 */

import { existsSync, readFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { frameRatesMatch, resolveThreePackageRoot } from '../../capture/capture_sharded.mjs';
import { resolveTheme } from '../../core/env.js';

const NENGINE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
let _importMapInstalled = false;

export const DEFAULT_TIMEOUT_MS = 120_000;

const errObj = (code, message) => ({ error: { code, message } });
const failObj = (code, message) => ({ ok: false, code, message });

/**
 * Mirrors `capture.html`'s importmap in Node so scenes outside the NEngine directory can
 * import `'nengine'`, `'nengine/*'`, and `'three'` identically during pre-capture gating.
 * Uses `resolveThreePackageRoot()` (honoring `NENGINE_THREE_PATH`) and falls back to
 * `module.register()` on Node 22.0–22.14 where `registerHooks()` is absent.
 */
export function ensureCaptureImportMap() {
  if (_importMapInstalled) return;
  _importMapInstalled = true;

  const pkg = JSON.parse(readFileSync(join(NENGINE_ROOT, 'package.json'), 'utf8'));
  const routeEntries = Object.entries(pkg.exports || {}).map(([key, rel]) => [
    key === '.' ? 'nengine' : `nengine/${key.slice(2)}`,
    pathToFileURL(resolve(NENGINE_ROOT, rel)).href,
  ]);
  const routeMap = new Map(routeEntries);

  let threeRoot = null;
  let threeUrl = null;
  try {
    threeRoot = resolveThreePackageRoot();
    threeUrl = pathToFileURL(join(threeRoot, 'build', 'three.module.js')).href;
  } catch {
    threeRoot = null;
    threeUrl = null;
  }

  if (typeof nodeModule.registerHooks === 'function') {
    nodeModule.registerHooks({
      resolve(specifier, context, nextResolve) {
        if (routeMap.has(specifier)) return { url: routeMap.get(specifier), shortCircuit: true };
        if (specifier === 'three' && threeUrl) return { url: threeUrl, shortCircuit: true };
        if (threeRoot && (specifier.startsWith('three/addons/') || specifier.startsWith('three/examples/jsm/'))) {
          const sub = specifier.replace(/^three\/(?:addons|examples\/jsm)\//, '');
          return { url: pathToFileURL(join(threeRoot, 'examples', 'jsm', sub)).href, shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
    });
    return;
  }

  if (typeof nodeModule.register === 'function') {
    const loaderSrc = `
      import { join } from 'node:path';
      import { pathToFileURL } from 'node:url';
      let routeMap = new Map(), threeUrl = null, threeRoot = null;
      export function initialize(d) { routeMap = new Map(d.routeEntries); threeUrl = d.threeUrl; threeRoot = d.threeRoot; }
      export async function resolve(specifier, context, nextResolve) {
        if (routeMap.has(specifier)) return { url: routeMap.get(specifier), shortCircuit: true };
        if (specifier === 'three' && threeUrl) return { url: threeUrl, shortCircuit: true };
        if (threeRoot && (specifier.startsWith('three/addons/') || specifier.startsWith('three/examples/jsm/'))) {
          const sub = specifier.replace(/^three\\/(?:addons|examples\\/jsm)\\//, '');
          return { url: pathToFileURL(join(threeRoot, 'examples', 'jsm', sub)).href, shortCircuit: true };
        }
        return nextResolve(specifier, context);
      }
    `;
    nodeModule.register(
      `data:text/javascript;base64,${Buffer.from(loaderSrc, 'utf8').toString('base64')}`,
      { parentURL: import.meta.url, data: { routeEntries, threeUrl, threeRoot } },
    );
  }
}

const BROWSER_GLOBAL_RE =
  /\b(window|document|self|navigator|location|HTMLElement|HTMLCanvasElement|OffscreenCanvas|CanvasRenderingContext2D|WebGLRenderingContext|WebGL2RenderingContext|FontFace|Image|ImageData|AudioContext|OfflineAudioContext|createImageBitmap|requestAnimationFrame|cancelAnimationFrame|devicePixelRatio|DOMMatrix|DOMParser|localStorage|sessionStorage|VideoEncoder|VideoFrame|MutationObserver|ResizeObserver|getComputedStyle)\b/;

const BROWSER_MSG_RE =
  /\b(is not defined|document is undefined|window is undefined|canvas.*not supported|WebGL|DOM is not|browser environment)\b/i;

export function isBrowserError(err) {
  if (!err) return false;
  const msg = String(err.message || err);
  if (err instanceof ReferenceError && BROWSER_GLOBAL_RE.test(msg)) return true;
  if (BROWSER_GLOBAL_RE.test(msg) && BROWSER_MSG_RE.test(msg)) return true;
  if (err.code === 'ERR_UNSUPPORTED_ESM_URL_SCHEME' && /^https?:/i.test(msg)) return true;
  return false;
}

export function shortError(err) {
  return (err?.message || String(err)).split('\n')[0].trim();
}

/** Validates basic gate context (`scene`, `fps`, `width`, `height`) once for both loader and worker callers. */
export function validateGateContext(context, gateName = 'scene') {
  if (!context || typeof context !== 'object') {
    return failObj('INVALID_CONTEXT', `${gateName} gate requires a capture context object`);
  }
  const { scene, fps = 60, width = 1280, height = 720, theme = 'night_study' } = context;
  if (typeof scene !== 'string' || !scene.trim()) {
    return failObj('INVALID_CONTEXT', `${gateName} gate requires a scene module path`);
  }
  const sceneAbs = resolve(scene);
  const label = basename(sceneAbs);
  if (!existsSync(sceneAbs)) {
    return failObj('MISSING_SCENE', `${gateName} gate cannot judge "${label}": scene file does not exist`);
  }
  if (!(Number.isFinite(fps) && fps > 0)) {
    return failObj('INVALID_CONTEXT', `${gateName} gate cannot judge "${label}": fps must be positive (got ${fps})`);
  }
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) {
    return failObj('INVALID_CONTEXT', `${gateName} gate cannot judge "${label}": width and height must be positive`);
  }
  return { ok: true, sceneAbs, label, fps, width, height, theme };
}

export function resolveTimeoutMs(
  context,
  label,
  { gateName = 'scene', envVar = null, defaultMs = DEFAULT_TIMEOUT_MS } = {},
) {
  const raw =
    context.timeoutMs !== undefined
      ? context.timeoutMs
      : envVar && process.env[envVar] !== undefined
        ? Number(process.env[envVar])
        : defaultMs;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !(raw > 0)) {
    return errObj('INVALID_CONTEXT', `${gateName} gate cannot judge "${label}": timeoutMs must be a positive number (got ${raw})`);
  }
  return { timeoutMs: raw };
}

export function resolveFrameList(context, label, gateName = 'scene') {
  if (context.frames != null) {
    if (!Array.isArray(context.frames) || !context.frames.length) {
      return errObj('INVALID_RANGE', `${gateName} gate cannot judge "${label}": frames must be a non-empty list`);
    }
    const list = context.frames.map(Number);
    if (!list.every(Number.isFinite)) {
      return errObj('INVALID_RANGE', `${gateName} gate cannot judge "${label}": every frame number must be finite`);
    }
    return { frames: list };
  }
  const { start, end } = context;
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) {
    return errObj('INVALID_RANGE', `${gateName} gate cannot judge "${label}": invalid frame range [${start}, ${end}) (expected end > start or explicit frames)`);
  }
  const list = [];
  for (let f = Math.round(start); f < Math.round(end); f++) list.push(f);
  if (!list.length) {
    return errObj('INVALID_RANGE', `${gateName} gate cannot judge "${label}": empty frame range [${start}, ${end})`);
  }
  return { frames: list };
}

/** Rejects frame indices outside `[0, totalFrames)` so out-of-range requests never clamp silently. */
export function validateFrameBounds(frameList, totalFrames, label, gateName = 'scene') {
  if (!Number.isFinite(totalFrames) || !(totalFrames > 0)) return null;
  for (let i = 0; i < frameList.length; i++) {
    const f = frameList[i];
    if (f < 0 || f >= totalFrames) {
      return {
        code: 'INVALID_RANGE',
        message: `${gateName} gate cannot judge "${label}": frame ${f} is outside scene range [0, ${totalFrames}); pass frames within [0, ${totalFrames - 1}]`,
      };
    }
  }
  return null;
}

/** Traverses `root` for `userData.figure`, refusing unnamed or duplicate-name figures when `strict` is true. */
export function collectFiguresFromRoot(root, label, gateName = 'scene', { strict = true } = {}) {
  const seenObjects = new Set();
  const seenNames = new Set();
  const figures = [];
  let dupError = null;

  if (root && typeof root.traverse === 'function') {
    root.traverse((obj) => {
      if (dupError) return;
      const fig = obj.userData?.figure;
      if (!fig || typeof fig !== 'object' || seenObjects.has(fig)) return;
      seenObjects.add(fig);
      const figName = typeof fig.name === 'string' ? fig.name.trim() : '';
      if (!figName) {
        if (strict) dupError = { code: 'INVALID_FIGURE', message: `${gateName} gate cannot judge "${label}": a figure is missing a name` };
        return;
      }
      if (strict && seenNames.has(figName)) {
        dupError = { code: 'DUPLICATE_FIGURE_NAME', message: `${gateName} gate cannot judge "${label}": two figures share the name "${figName}"` };
        return;
      }
      seenNames.add(figName);
      figures.push(fig);
    });
  }

  return dupError ? { error: dupError } : { figures, names: seenNames };
}

/** Collects figure names from an inactive world root (non-fatal) for multi-world routing. */
export function collectFigureNamesNonFatal(root) {
  return collectFiguresFromRoot(root, '', 'scene', { strict: false }).names;
}

const FIGURE_SUBPARTS = new Set([
  'left', 'right', 'hair', 'beard', 'head', 'torso', 'trunk',
  'handL', 'handR', 'footL', 'footR', 'armL', 'armR', 'legL', 'legR', 'sleeveL', 'sleeveR',
]);

/** Collects every exact identifier and figure name under `root` for strict multi-world exception matching. */
export function collectWorldIndex(root, figures = []) {
  const ids = new Set();
  const figureNames = new Set();
  const addFigure = (fn) => {
    if (!fn) return;
    figureNames.add(fn);
    ids.add(fn);
    ids.add(`${fn}.left`);
    ids.add(`${fn}.right`);
  };
  for (const f of figures) if (typeof f?.name === 'string') addFigure(f.name.trim());
  if (!root || typeof root.traverse !== 'function') return { ids, figureNames };
  root.traverse((o) => {
    const fig = o.userData?.figure;
    if (fig && typeof fig.name === 'string') addFigure(fig.name.trim());
    if (o.name) ids.add(o.name);
    const nx = o.userData?.nx;
    if (nx?.prop?.id) ids.add(nx.prop.id);
    if (nx?.furniture?.id) ids.add(nx.furniture.id);
    if (nx?.focal?.id) ids.add(nx.focal.id);
    if (nx?.head?.id) ids.add(nx.head.id);
    if (nx?.sign?.id) ids.add(nx.sign.id);
    for (const key of ['walls', 'surfaces', 'corridors', 'doors']) {
      if (Array.isArray(nx?.[key])) for (const x of nx[key]) if (x?.id) ids.add(x.id);
    }
    if (Array.isArray(o.userData?.nxLines)) for (const l of o.userData.nxLines) if (l?.id) ids.add(l.id);
    if (Array.isArray(o.userData?.emitters)) for (const e of o.userData.emitters) if (e?.id) ids.add(e.id);
  });
  return { ids, figureNames };
}

export function collectWorldIds(root, figures = []) {
  return collectWorldIndex(root, figures).ids;
}

/**
 * Matches exact IDs, comma pairs (`Table, BackWall` — every member must exist), and known figure
 * sub-parts (`Ada.left`, `Ada hair`, `Ada beard`) against a world index. Never matches arbitrary
 * `<nonFigure>.typo` suffixes so misspelled exceptions are never silently dropped on sub-ranges.
 */
export function worldHasId(worldIdx, id) {
  if (typeof id !== 'string' || !id) return false;
  const ids = worldIdx instanceof Set ? worldIdx : worldIdx?.ids;
  const figureNames = worldIdx instanceof Set ? null : worldIdx?.figureNames;
  if (!ids) return false;
  if (ids.has(id)) return true;
  if (id.includes(', ')) {
    const parts = id.split(', ').map((s) => s.trim()).filter(Boolean);
    return parts.length > 1 && parts.every((p) => worldHasId(worldIdx, p));
  }
  const spaceIdx = id.indexOf(' ');
  if (spaceIdx > 0 && figureNames) {
    const base = id.slice(0, spaceIdx);
    const rest = id.slice(spaceIdx + 1).trim();
    if (figureNames.has(base) && FIGURE_SUBPARTS.has(rest)) return true;
  }
  const dotIdx = id.indexOf('.');
  if (dotIdx > 0 && figureNames) {
    const base = id.slice(0, dotIdx);
    const rest = id.slice(dotIdx + 1);
    if (figureNames.has(base) && FIGURE_SUBPARTS.has(rest)) return true;
  }
  return false;
}

/** Groups requested frames by active world when a multi-world director is used. */
export function groupFramesByWorld(director, built, frameList) {
  if (Array.isArray(director.worlds) && director.worlds.length > 0 && typeof director.segmentAt === 'function') {
    const byWorld = new Map();
    const lastValid = Number.isFinite(director.totalFrames) && director.totalFrames > 0 ? director.totalFrames - 1 : Infinity;
    for (const f of frameList) {
      const clamped = Math.max(0, Math.min(lastValid, Math.round(f)));
      const seg = director.segmentAt(clamped);
      const world = director.worldByName
        ? director.worldByName(seg?.world)
        : director.worlds.find((w) => w.name === seg?.world);
      if (!world?.root) return null;
      let entry = byWorld.get(world);
      if (!entry) {
        entry = { name: world.name || 'world', root: world.root, world, interactions: world.interactions ?? null, frames: [] };
        byWorld.set(world, entry);
      }
      entry.frames.push(f);
    }
    return [...byWorld.values()];
  }
  const root = built?.root || director.scene || null;
  if (!root) return null;
  return [{ name: root.name || 'scene', root, world: null, interactions: null, frames: [...frameList] }];
}

export function acceptSignature(who, part, withTarget, from, until, depth) {
  const d = Number.isFinite(depth) ? Number(depth).toFixed(5) : '';
  return `${who}|${part}|${withTarget}|${from ?? ''}|${until ?? ''}|${d}`;
}

export function exceptionSignature(gate, code, id, most) {
  const m = Number.isFinite(most) ? Number(most).toFixed(6) : '';
  return `${gate}|${code}|${id}|${m}`;
}

/** Shared multi-world router for both `bodyAccepts` and `gateExceptions`. */
function partitionByWorld(items, activeWorlds, allWorlds, label, cfg) {
  const { gateName, fieldLabel, invalidCode, unknownCode, indexWorld, matchWorld, signatureOf, allowWorldMismatch = false } = cfg;
  const buckets = activeWorlds.map(() => []);
  const sharedWorldCounts = new Map();

  const activeWorldIndexByName = new Map();
  const activeIndices = activeWorlds.map((aw, idx) => {
    activeWorldIndexByName.set(aw.name, idx);
    return indexWorld(aw);
  });
  const activeRootSet = new Set(activeWorlds.map((aw) => aw.root));

  const worldIndexByName = new Map();
  const inactiveIndices = [];
  for (const w of allWorlds) {
    const idxData = indexWorld(w);
    if (w?.name) worldIndexByName.set(w.name, idxData);
    if (w?.root && !activeRootSet.has(w.root)) inactiveIndices.push(idxData);
  }
  const isMultiWorldScene = allWorlds.length > 1;

  for (let i = 0; i < items.length; i++) {
    const raw = items[i];
    if (!raw || typeof raw !== 'object') {
      buckets[0].push(raw);
      continue;
    }

    if (raw.world !== undefined) {
      if (typeof raw.world !== 'string' || !raw.world.trim()) {
        return errObj(invalidCode, `${gateName} gate cannot judge "${label}": ${fieldLabel}[${i}].world must be a non-empty string`);
      }
      const targetWorld = raw.world.trim();
      if (worldIndexByName.size > 0 && !worldIndexByName.has(targetWorld)) {
        return errObj(unknownCode, `${gateName} gate cannot judge "${label}": ${fieldLabel}[${i}] names unknown world "${targetWorld}"`);
      }
      const targetIdxData = worldIndexByName.get(targetWorld);
      if (!allowWorldMismatch && targetIdxData && !matchWorld(targetIdxData, raw)) {
        const badId = raw.id ?? raw.who ?? '';
        return errObj(unknownCode, `${gateName} gate cannot judge "${label}": ${fieldLabel}[${i}] names unknown id "${badId}" in world "${targetWorld}"`);
      }
      const wIdx = activeWorldIndexByName.get(targetWorld);
      if (wIdx !== undefined) {
        const { world: _w, ...clean } = raw;
        buckets[wIdx].push(clean);
      }
      continue;
    }

    const matchedActive = [];
    for (let wIdx = 0; wIdx < activeIndices.length; wIdx++) {
      if (matchWorld(activeIndices[wIdx], raw)) matchedActive.push(wIdx);
    }

    if (matchedActive.length === 1) {
      buckets[matchedActive[0]].push(raw);
    } else if (matchedActive.length > 1) {
      sharedWorldCounts.set(signatureOf(raw), matchedActive.length);
      for (const wIdx of matchedActive) buckets[wIdx].push(raw);
    } else if (isMultiWorldScene && inactiveIndices.some((idxData) => matchWorld(idxData, raw))) {
      continue;
    } else {
      buckets[0].push(raw);
    }
  }

  return { buckets, sharedWorldCounts };
}

/** Partitions `bodyAccepts` per active world without overwriting shared figure names. */
export function partitionAcceptsByWorld(accepts, activeWorlds, allWorlds, label, gateName = 'bodies') {
  const res = partitionByWorld(accepts, activeWorlds, allWorlds, label, {
    gateName,
    fieldLabel: 'accept',
    invalidCode: 'INVALID_ACCEPTS',
    unknownCode: 'ACCEPT_UNKNOWN',
    allowWorldMismatch: true,
    indexWorld: (w) => (w.figures ? new Set(w.figures.map((f) => f.name)) : collectFigureNamesNonFatal(w.root)),
    matchWorld: (figNames, raw) => typeof raw.who === 'string' && figNames.has(raw.who),
    signatureOf: (raw) => acceptSignature(raw.who, raw.part, raw.with, raw.from, raw.to, raw.depth),
  });
  return res.error ? res : { acceptsByWorld: res.buckets, sharedWorldCounts: res.sharedWorldCounts };
}

/** Partitions `gateExceptions` across active worlds, refusing unknown IDs in every world. */
export function partitionExceptionsByWorld(exceptions, activeWorlds, allWorlds, label, gateName = 'scene') {
  const res = partitionByWorld(exceptions, activeWorlds, allWorlds, label, {
    gateName,
    fieldLabel: 'gateExceptions',
    invalidCode: 'INVALID_EXCEPTIONS',
    unknownCode: 'EXCEPTION_UNKNOWN',
    indexWorld: (w) => collectWorldIndex(w.root, w.figures ?? []),
    matchWorld: (wIdx, raw) => {
      const id = typeof raw.id === 'string' ? raw.id.trim() : '';
      return Boolean(id) && (worldHasId(wIdx, id) || id === raw.gate?.trim?.());
    },
    signatureOf: (raw) => exceptionSignature(raw.gate?.trim?.() ?? '', raw.code?.trim?.() ?? '', raw.id?.trim?.() ?? '', raw.most),
  });
  return res.error ? res : { exceptionsByWorld: res.buckets, sharedWorldCounts: res.sharedWorldCounts };
}

const MISSPELLED_EXPORTS = Object.freeze([
  ['gateException', 'gateExceptions'],
  ['exceptions', 'gateExceptions'],
  ['exception', 'gateExceptions'],
  ['bodyAccept', 'bodyAccepts'],
  ['accepts', 'bodyAccepts'],
  ['accept', 'bodyAccepts'],
  ['caption', 'captions'],
  ['sceneGate', 'sceneGates'],
  ['gates', 'sceneGates'],
  ['stills', 'still'],
]);

/**
 * Loads and builds a scene in Node with `bake: false`, validates frame bounds and FPS, and resolves
 * active worlds, all worlds, figures, and optional scene gate exports.
 */
export async function loadSceneForGate(context, { gateName = 'scene', allowDefaultRange = false } = {}) {
  const ctxCheck = validateGateContext(context, gateName);
  if (!ctxCheck.ok) return ctxCheck;
  const { sceneAbs, label, fps, width, height, theme } = ctxCheck;

  ensureCaptureImportMap();
  let sceneModule;
  try {
    sceneModule = await import(pathToFileURL(sceneAbs).href);
  } catch (err) {
    return failObj(
      isBrowserError(err) ? 'SCENE_NEEDS_BROWSER' : 'SCENE_BUILD_FAILED',
      isBrowserError(err)
        ? `${gateName} gate cannot judge "${label}" in Node: the scene requires a browser (${shortError(err)})`
        : `${gateName} gate cannot judge "${label}" in Node: loading the scene module failed (${shortError(err)})`,
    );
  }

  for (const [typo, right] of MISSPELLED_EXPORTS) {
    if (Object.prototype.hasOwnProperty.call(sceneModule, typo) && !Object.prototype.hasOwnProperty.call(sceneModule, right)) {
      return failObj('SCENE_INVALID', `${gateName} gate cannot judge "${label}": scene exports "${typo}" — did you mean "${right}"?`);
    }
  }

  const sceneFactory = sceneModule.createScene || sceneModule.createEssay || sceneModule.default;
  if (typeof sceneFactory !== 'function') {
    return failObj('SCENE_INVALID', `${gateName} gate cannot judge "${label}": scene module must export createScene(), createEssay(), or a default factory`);
  }

  const rawBodyAccepts = sceneModule.bodyAccepts;
  if (rawBodyAccepts !== undefined && !Array.isArray(rawBodyAccepts)) {
    return failObj('INVALID_ACCEPTS', `${gateName} gate cannot judge "${label}": exported bodyAccepts must be an array`);
  }
  const rawExceptions = sceneModule.gateExceptions;
  if (rawExceptions !== undefined && !Array.isArray(rawExceptions)) {
    return failObj('INVALID_EXCEPTIONS', `${gateName} gate cannot judge "${label}": exported gateExceptions must be an array`);
  }
  if (sceneModule.captions !== undefined && typeof sceneModule.captions !== 'boolean') {
    return failObj('SCENE_INVALID', `${gateName} gate cannot judge "${label}": exported captions must be a boolean`);
  }
  if (sceneModule.still !== undefined && typeof sceneModule.still !== 'boolean') {
    return failObj('SCENE_INVALID', `${gateName} gate cannot judge "${label}": exported still must be a boolean`);
  }

  let built;
  try {
    built = await sceneFactory({ theme: resolveTheme(theme), width, height, fps, bake: false });
  } catch (err) {
    return failObj(
      isBrowserError(err) ? 'SCENE_NEEDS_BROWSER' : 'SCENE_BUILD_FAILED',
      isBrowserError(err)
        ? `${gateName} gate cannot judge "${label}" in Node: the scene requires a browser (${shortError(err)})`
        : `${gateName} gate cannot judge "${label}" in Node: building the scene failed (${shortError(err)})`,
    );
  }

  const director = built?.director || built;
  if (!director || typeof director.evaluate !== 'function') {
    return failObj('SCENE_INVALID', `${gateName} gate cannot judge "${label}": scene factory must return a director or { director } with evaluate(frame)`);
  }

  const sceneFps = director.fps ?? built?.fps ?? fps;
  if (context.fps != null && director.fps && !frameRatesMatch(director.fps, fps)) {
    return failObj('FPS_MISMATCH', `${gateName} gate cannot judge "${label}": scene runs at ${director.fps} fps, capture expects ${fps} fps`);
  }

  const totalFrames = built?.totalFrames ?? director.totalFrames ?? 1;
  const rangeCtx = allowDefaultRange && context.frames == null && context.end == null
    ? { start: context.start ?? 0, end: totalFrames }
    : context;
  const range = resolveFrameList(rangeCtx, label, gateName);
  if (range.error) return failObj(range.error.code, range.error.message);
  const frameList = range.frames;

  const boundsErr = validateFrameBounds(frameList, totalFrames, label, gateName);
  if (boundsErr) return failObj(boundsErr.code, boundsErr.message);

  const worldGroups = groupFramesByWorld(director, built, frameList);
  if (!worldGroups || !worldGroups.length) {
    return failObj('SCENE_INVALID', `${gateName} gate cannot judge "${label}": director exposes no scene root`);
  }

  const worlds = [];
  for (const wg of worldGroups) {
    const found = collectFiguresFromRoot(wg.root, label, gateName);
    if (found.error) return failObj(found.error.code, found.error.message);
    worlds.push({ ...wg, figures: found.figures });
  }
  const allWorlds = Array.isArray(director.worlds) && director.worlds.length > 0 ? director.worlds : worlds;

  let ownGates = [];
  if (sceneModule.sceneGates !== undefined) {
    if (typeof sceneModule.sceneGates !== 'function') {
      return failObj('INVALID_SCENE_GATES', `${gateName} gate cannot judge "${label}": exported sceneGates must be a function`);
    }
    try {
      ownGates = sceneModule.sceneGates(built) ?? [];
      if (!Array.isArray(ownGates)) {
        return failObj('INVALID_SCENE_GATES', `${gateName} gate cannot judge "${label}": sceneGates(built) must return an array`);
      }
    } catch (err) {
      return failObj('INVALID_SCENE_GATES', `${gateName} gate cannot judge "${label}": sceneGates(built) threw (${shortError(err)})`);
    }
  }

  const fullTimeline = frameList.length === totalFrames && frameList[0] === 0;
  const talkLoop = Number.isFinite(built?.talk?.loop) && Math.abs(built.talk.loop * sceneFps - totalFrames) < 1;
  const lifeLoop = Number.isFinite(built?.life?.loop) && Math.abs(built.life.loop * sceneFps - totalFrames) < 1;
  const loop =
    context.loop !== undefined
      ? Boolean(context.loop)
      : fullTimeline && (sceneModule.loop === true || built?.loop === true || talkLoop || lifeLoop);

  return {
    ok: true,
    sceneAbs,
    label,
    sceneModule,
    built,
    director,
    worlds,
    allWorlds,
    frames: frameList,
    totalFrames,
    fps: sceneFps,
    width,
    height,
    loop,
    still: sceneModule.still === true,
    captions: sceneModule.captions === true,
    bodyAccepts: rawBodyAccepts ?? [],
    gateExceptions: rawExceptions ?? [],
    sceneGates: ownGates,
    talk: built?.talk ?? null,
    life: built?.life ?? null,
  };
}

/** Makes a theme object safe to send through `workerData` structured cloning. */
export function cloneThemeForWorker(theme) {
  if (!theme || typeof theme !== 'object') return theme;
  try {
    return structuredClone(theme);
  } catch {
    return JSON.parse(JSON.stringify(theme));
  }
}

/** Strips CLI-only flags (`--input-type`, `--eval`, `--print`) that Node forbids inside `Worker` execArgv. */
export function sanitizeWorkerExecArgv(argv = process.execArgv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input-type' || a === '-e' || a === '--eval' || a === '-p' || a === '--print') {
      i++;
      continue;
    }
    if (a.startsWith('--input-type=') || a.startsWith('--eval=') || a.startsWith('--print=')) continue;
    out.push(a);
  }
  return out;
}

/**
 * Runs a gate script inside an isolated Node `Worker` with a hard timeout so dangling promises
 * (`SCENE_UNSETTLED`), hanging timers, and infinite loops (`SCENE_TIMEOUT`) always return a clear
 * refusal report instead of silently exiting 0 or hanging forever.
 */
export function runGateInWorker({
  workerUrl,
  workerKey,
  payload,
  label,
  gateName = 'scene',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  errorCode = 'SCENE_GATE_ERROR',
  refuse,
}) {
  return new Promise((resolvePromise) => {
    let settled = false;
    let worker;
    const finish = (report, terminateWorker = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (terminateWorker && worker) worker.terminate().catch(() => {});
      resolvePromise(report);
    };

    const sec = Number((timeoutMs / 1000).toFixed(1));
    const timer = setTimeout(
      () => finish(refuse('SCENE_TIMEOUT', `${gateName} gate cannot judge "${label}": timed out after ${sec}s (scene promise never settled or evaluation looped)`), true),
      timeoutMs,
    );

    try {
      worker = new Worker(workerUrl, {
        workerData: { [workerKey]: true, payload },
        execArgv: sanitizeWorkerExecArgv(),
      });
    } catch (err) {
      finish(refuse(errorCode, `${gateName} gate cannot judge "${label}": failed to start worker (${shortError(err)})`));
      return;
    }

    worker.on('message', (msg) =>
      finish(
        msg && typeof msg === 'object' && msg.report
          ? msg.report
          : refuse(errorCode, `${gateName} gate cannot judge "${label}": worker returned malformed response`),
        true,
      ),
    );

    worker.on('error', (err) =>
      finish(
        isBrowserError(err)
          ? refuse('SCENE_NEEDS_BROWSER', `${gateName} gate cannot judge "${label}" in Node: the scene requires a browser (${shortError(err)})`)
          : refuse('SCENE_BUILD_FAILED', `${gateName} gate cannot judge "${label}" in Node: unhandled scene error (${shortError(err)})`),
        true,
      ),
    );

    worker.on('exit', (code) => {
      if (settled) return;
      finish(
        code === 0
          ? refuse('SCENE_UNSETTLED', `${gateName} gate cannot judge "${label}": scene promise never settled before Node exited`)
          : refuse('SCENE_BUILD_FAILED', `${gateName} gate cannot judge "${label}": scene worker exited with code ${code}`),
      );
    });
  });
}
