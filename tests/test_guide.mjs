#!/usr/bin/env node
/**
 * NoeticEngine Guide Verification Suite (`docs/javascript.md`)
 *
 * Extracts every JavaScript-kind fenced code block from `docs/javascript.md` (including `js`, `javascript`,
 * `mjs`, `ts`, tilde, indented, and multi-backtick fences, while failing on unclosed fences and
 * duplicate first lines) and runs it verbatim against the engine's real exports. Any unrecognized
 * block fails with `UNKNOWN_BLOCK` and a clear prompt asking for an entry.
 *
 * Nothing in this process may leave the machine: `fetch`, `WebSocket`, `http`, `https`, `net`,
 * `tls`, `dgram`, `dns`, `worker_threads`, `child_process`, and dynamic `import()` are all
 * blocked and proven before the guide runs. Any `console.error`, `console.warn`, or late error
 * (including microtasks and one turn of the event loop after a block) fails unless expected.
 * Every entry proves the results of the calls its block shows, and the parse-only live audio
 * client entry proves its methods exist and its `maxCredits` covers the request estimate.
 *
 * Limits (this suite catches honest guide mistakes, not adversarial obfuscation):
 *   - Parse-only checks inspect dot-called `client.<method>()` on the primary `client` binding
 *     (bracket indexing `client['fake']()` or secondary client bindings are not statically parsed).
 *   - Fence extraction covers standard JS/TS fenced blocks (`js`, `javascript`, `mjs`, `cjs`,
 *     `jsx`, `ts`, `tsx`, `typescript`, backtick/tilde, indented, multi-char, info strings), not
 *     uncommon aliases (`es6`, `ecmascript`, `node`), blockquoted fences, or 4-space code blocks.
 *   - `topLevelDeclarations()` checks single-line top-level `const`/`let`/`var`/`import` names
 *     (multi-variable `const a = 1, b = 2` or multiline destructuring declarations are out of scope).
 *   - Runnable entries assert call execution and audit results rather than auditing every literal
 *     parameter value for domain plausibility beyond what the engine's own audits check.
 *
 * Run: node tests/test_guide.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { syncBuiltinESMExports } from 'node:module';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dns from 'node:dns';
import workerThreads from 'node:worker_threads';
import childProcess from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ── Process-wide network, DNS, worker & child-process isolation ──────────────
const blockedAttempts = [];
const lateEvents = [];

process.on('unhandledRejection', (reason) => {
  lateEvents.push({ kind: 'unhandledRejection', message: reason instanceof Error ? reason.message : String(reason) });
});

function forbid(channel, detail) {
  blockedAttempts.push({ channel, detail });
  throw new Error(`test_guide: ${channel} access is forbidden (${detail})`);
}

function patchMethod(obj, key, channel) {
  if (!obj || !(key in obj)) return;
  obj[key] = (...args) => forbid(channel, `${key}(${typeof args[0] === 'string' ? args[0] : ''})`);
}

function installExternalBlocks() {
  globalThis.fetch = (url) => forbid('fetch', String(url ?? ''));
  globalThis.WebSocket = class BlockedWebSocket {
    constructor(url) {
      forbid('WebSocket', String(url ?? ''));
    }
  };

  const httpMod = process.getBuiltinModule('node:http');
  for (const k of ['request', 'get', 'createServer']) patchMethod(httpMod, k, 'http');
  if (httpMod?.Agent?.prototype) patchMethod(httpMod.Agent.prototype, 'createConnection', 'http');

  const httpsMod = process.getBuiltinModule('node:https');
  for (const k of ['request', 'get', 'createServer']) patchMethod(httpsMod, k, 'https');
  if (httpsMod?.Agent?.prototype) patchMethod(httpsMod.Agent.prototype, 'createConnection', 'https');

  const netMod = process.getBuiltinModule('node:net');
  for (const k of ['connect', 'createConnection', 'createServer']) patchMethod(netMod, k, 'net');
  if (netMod?.Socket?.prototype) patchMethod(netMod.Socket.prototype, 'connect', 'net');
  if (netMod?.Server?.prototype) patchMethod(netMod.Server.prototype, 'listen', 'net');

  const tlsMod = process.getBuiltinModule('node:tls');
  for (const k of ['connect', 'createServer']) patchMethod(tlsMod, k, 'tls');

  const dgramMod = process.getBuiltinModule('node:dgram');
  patchMethod(dgramMod, 'createSocket', 'dgram');

  const dnsMod = process.getBuiltinModule('node:dns');
  const dnsFns = [
    'lookup', 'lookupService', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa',
    'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa',
    'resolveSrv', 'resolveTxt', 'reverse',
  ];
  for (const k of dnsFns) {
    patchMethod(dnsMod, k, 'dns');
    patchMethod(dnsMod?.promises, k, 'dns');
  }
  if (dnsMod?.Resolver?.prototype) patchMethod(dnsMod.Resolver.prototype, 'resolve', 'dns');

  const wtMod = process.getBuiltinModule('node:worker_threads');
  if (wtMod) {
    wtMod.Worker = class BlockedWorker {
      constructor(filename) {
        forbid('worker_threads', `Worker(${String(filename ?? '')})`);
      }
    };
  }

  const cpMod = process.getBuiltinModule('node:child_process');
  for (const k of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
    patchMethod(cpMod, k, 'child_process');
  }
  if (cpMod?.ChildProcess?.prototype) patchMethod(cpMod.ChildProcess.prototype, 'spawn', 'child_process');

  syncBuiltinESMExports();
}

installExternalBlocks();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

// Preload `three` and every package.json subpath export so `import` statements in README blocks
// are validated against the exact public export map of the package.
const THREE = await import('three');
const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
const EXPORTED_MODULES = { three: THREE };
for (const [subpath, target] of Object.entries(pkg.exports)) {
  if (subpath === './package.json') continue;
  const spec = subpath === '.' ? 'nengine' : `nengine/${subpath.slice(2)}`;
  EXPORTED_MODULES[spec] = await import(pathToFileURL(path.join(REPO_ROOT, target)).href);
}

const { createAtelier, nightStudyTheme, core, library, characters, validation, audio, runtime } = EXPORTED_MODULES.nengine;
const { anchorsOf } = EXPORTED_MODULES['nengine/anchors'];
const { withChecked, proveAudit } = EXPORTED_MODULES['nengine/validation'];

const JS_FENCE_LANGS = new Set(['js', 'javascript', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'typescript']);

/**
 * Extracts every JavaScript-kind fenced code block from markdown text (backtick or tilde,
 * optional indentation, multi-character fences, case-insensitive JS/TS tags, info attributes).
 * An unclosed fence at EOF is emitted with `unclosed: true` so `runGuide` fails on it.
 */
export function extractJsBlocks(markdown) {
  const lines = markdown.split(/\r?\n/);
  const blocks = [];
  let inBlock = false;
  let fenceChar = '';
  let fenceLen = 0;
  let lang = '';
  let startLine = 0;
  let buf = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inBlock) {
      const m = line.match(/^\s*(`{3,}|~{3,})\s*(.*)$/);
      if (m) {
        const marker = m[1];
        const info = m[2].trim();
        // Per CommonMark, backtick fence info strings cannot contain backticks.
        if (marker[0] === '`' && info.includes('`')) continue;
        inBlock = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
        lang = (info.split(/[\s,:;{]+/)[0] ?? '').toLowerCase();
        startLine = i + 1;
        buf = [];
      }
    } else {
      const close = line.match(/^\s*(`{3,}|~{3,})\s*$/);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        inBlock = false;
        if (JS_FENCE_LANGS.has(lang)) {
          const firstLine = (buf.find((l) => l.trim().length > 0) ?? '').trim();
          blocks.push({ index: blocks.length + 1, line: startLine, lang, firstLine, code: buf.join('\n'), unclosed: false });
        }
      } else {
        buf.push(line);
      }
    }
  }

  if (inBlock) {
    const firstLine = (buf.find((l) => l.trim().length > 0) ?? '').trim();
    blocks.push({ index: blocks.length + 1, line: startLine, lang, firstLine, code: buf.join('\n'), unclosed: true });
  }
  return blocks;
}

/**
 * Single-pass lexer stripping string literals, static template text (preserving `${...}`
 * expressions), and `//` / `/* ... *\/` comments left-to-right so strings and templates are
 * always parsed before comment tokens (e.g. `'http://...'` never starts a comment).
 */
function stripCommentsAndStrings(code) {
  let out = '';
  let i = 0;
  const n = code.length;
  const templateBraceDepths = [];

  const scanTemplateText = () => {
    while (i < n) {
      const ch = code[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '`') {
        i++;
        return;
      }
      if (ch === '$' && code[i + 1] === '{') {
        templateBraceDepths.push(0);
        out += ' ${ ';
        i += 2;
        return;
      }
      if (ch === '\n') out += '\n';
      i++;
    }
  };

  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += quote;
      i++;
      while (i < n) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i++;
          break;
        }
        if (code[i] === '\n') out += '\n';
        i++;
      }
      out += quote;
      continue;
    }
    if (ch === '`') {
      out += '``';
      i++;
      scanTemplateText();
      continue;
    }
    if (ch === '/' && next === '/') {
      out += ' ';
      i += 2;
      while (i < n && code[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      out += ' ';
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '{' && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1]++;
      out += ch;
      i++;
      continue;
    }
    if (ch === '}' && templateBraceDepths.length > 0) {
      const top = templateBraceDepths[templateBraceDepths.length - 1];
      if (top === 0) {
        templateBraceDepths.pop();
        out += ' } ';
        i++;
        scanTemplateText();
        continue;
      }
      templateBraceDepths[templateBraceDepths.length - 1] = top - 1;
      out += ch;
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Extracts top-level declared names from a guide block to detect cross-block const clashes. */
function topLevelDeclarations(code) {
  const names = [];
  const cleaned = stripCommentsAndStrings(code);
  let depth = 0;
  for (const line of cleaned.split('\n')) {
    const startDepth = depth;
    if (startDepth === 0) {
      const trimmed = line.trim();
      const imp = trimmed.match(/^import\s+([\s\S]*?)\s+from\s+''|^import\s+([\s\S]*?)\s+from\s+""/);
      if (imp) {
        const clause = (imp[1] ?? imp[2] ?? '').trim();
        const ns = clause.match(/^\*\s+as\s+([A-Za-z_$][\w$]*)$/);
        if (ns) names.push(ns[1]);
        else if (clause.startsWith('{') && clause.endsWith('}')) {
          for (const part of clause.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean)) {
            const pieces = part.split(/\s+as\s+/).map((s) => s.trim());
            names.push(pieces[1] || pieces[0]);
          }
        }
      } else {
        const decl = trimmed.match(/^(?:const|let|var)\s+(.+?)(?:=|;|$)/);
        if (decl) {
          const lhs = decl[1].trim();
          if (lhs.startsWith('{') && lhs.endsWith('}')) {
            for (const part of lhs.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean)) {
              const alias = part.split(':').at(-1).trim().split('=')[0].trim();
              if (/^[A-Za-z_$][\w$]*$/.test(alias)) names.push(alias);
            }
          } else if (lhs.startsWith('[') && lhs.endsWith(']')) {
            for (const part of lhs.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean)) {
              const id = part.replace(/^\.\.\./, '').split('=')[0].trim();
              if (/^[A-Za-z_$][\w$]*$/.test(id)) names.push(id);
            }
          } else if (/^[A-Za-z_$][\w$]*$/.test(lhs)) {
            names.push(lhs);
          }
        } else {
          const fn = trimmed.match(/^(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/);
          if (fn) names.push(fn[1]);
        }
      }
    }
    for (const ch of line) {
      if (ch === '{' || ch === '(' || ch === '[') depth++;
      else if (ch === '}' || ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    }
  }
  return names;
}

/**
 * Strips static ESM `import` declarations from a snippet, verifying each specifier against
 * `package.json` exports and each imported binding against the loaded module. Refuses dynamic
 * `import(...)` expressions so blocks cannot reach unexported or Node built-in modules.
 */
function resolveBlockImports(code, moduleOverrides = null) {
  const bindings = {};
  const importRe = /^import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?\s*$/gm;
  const body = code.replace(importRe, (full, clause, spec) => {
    const mod = moduleOverrides?.[spec] ?? EXPORTED_MODULES[spec];
    if (!mod) throw new ReferenceError(`unknown module "${spec}" in import`);
    const trimmed = clause.trim();
    const ns = trimmed.match(/^\*\s+as\s+([A-Za-z_$][\w$]*)$/);
    if (ns) {
      bindings[ns[1]] = mod;
    } else if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      const inner = trimmed.slice(1, -1).trim();
      for (const part of inner.split(',').map((s) => s.trim()).filter(Boolean)) {
        const [orig, alias] = part.split(/\s+as\s+/).map((s) => s.trim());
        if (!Object.prototype.hasOwnProperty.call(mod, orig) && !(orig in mod)) {
          throw new SyntaxError(`module "${spec}" does not export "${orig}"`);
        }
        bindings[alias || orig] = mod[orig];
      }
    } else {
      throw new SyntaxError(`unsupported import form in guide block: ${full}`);
    }
    return '';
  });
  if (/\bimport\s*\(/.test(stripCommentsAndStrings(body))) {
    throw new Error('test_guide: dynamic import() is forbidden in guide blocks');
  }
  return { bindings, body };
}

/**
 * Executes a guide snippet inside a fresh VM context (`microtaskMode: 'afterEvaluate'` so VM
 * microtasks drain synchronously before returning) with external access blocked and both
 * `console.error` and `console.warn` (sandbox and host) failing the block unless expected.
 */
function runSnippet(
  code,
  env,
  returnExpr = '',
  { allowConsoleError = false, allowConsoleWarn = false, moduleOverrides = null } = {},
) {
  const { bindings, body } = resolveBlockImports(code, moduleOverrides);
  const logs = [];
  const errors = [];
  const warns = [];
  let finished = false;
  const formatArgs = (a) => a.map((x) => (typeof x === 'string' ? x : String(x))).join(' ');
  const recordErr = (...a) => {
    const message = formatArgs(a);
    if (finished) lateEvents.push({ kind: 'late console.error', message });
    else errors.push(message);
  };
  const recordWarn = (...a) => {
    const message = formatArgs(a);
    if (finished) lateEvents.push({ kind: 'late console.warn', message });
    else warns.push(message);
  };
  const ctx = vm.createContext(
    {
      console: { log: (...a) => logs.push(a), warn: recordWarn, error: recordErr },
      fetch: (url) => forbid('fetch', String(url ?? '')),
      WebSocket: globalThis.WebSocket,
      process: { env: {} },
      ...env,
      ...bindings,
    },
    { microtaskMode: 'afterEvaluate' },
  );
  if (typeof env._bindContext === 'function') env._bindContext(ctx);
  const src = `(() => {\n'use strict';\n${body}\n${returnExpr ? `return (${returnExpr});` : ''}\n})()`;
  blockedAttempts.length = 0;
  const origConsoleError = console.error;
  const origConsoleWarn = console.warn;
  console.error = recordErr;
  console.warn = recordWarn;
  let value;
  try {
    value = vm.runInContext(src, ctx, { filename: 'docs/javascript.md' });
  } finally {
    console.error = origConsoleError;
    console.warn = origConsoleWarn;
    finished = true;
  }
  if (blockedAttempts.length > 0) {
    const first = blockedAttempts[0];
    throw new Error(`test_guide: blocked ${first.channel} access (${first.detail})`);
  }
  if (!allowConsoleError && errors.length > 0) {
    throw new Error(`test_guide: unexpected console.error in guide block: ${errors[0]}`);
  }
  if (!allowConsoleWarn && warns.length > 0) {
    throw new Error(`test_guide: unexpected console.warn in guide block: ${warns[0]}`);
  }
  return { value, logs, errors, warns, ctx };
}

/** Waits one turn of the event loop and returns any late errors, warnings, rejections, or blocked attempts. */
export async function drainGuideTurn() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  const out = { events: [...lateEvents], blocked: [...blockedAttempts] };
  lateEvents.length = 0;
  blockedAttempts.length = 0;
  return out;
}

/** Syntax-checks a guide snippet (including top-level `await`) without executing it. */
function parseSnippetOnly(code) {
  const { body } = resolveBlockImports(code);
  // Compile without running; catches syntax errors while guaranteeing zero side effects or network calls.
  new vm.Script(`(async () => {\n'use strict';\n${body}\n})`, { filename: 'docs/javascript.md' });
}

const K = createAtelier(nightStudyTheme);
const CLOSE_WORK = Object.freeze({
  hands: 'articulated',
  upperBody: 'articulated',
  armPosture: 'relaxed',
  garments: 'continuous',
});

/**
 * One entry per JavaScript block in `docs/javascript.md`, keyed by its exact first line.
 * When a new example is added to `docs/javascript.md`, add its setup and checks here.
 */
export const GUIDE_ENTRIES = Object.freeze([
  {
    name: 'Quickstart',
    firstLine: "import * as THREE from 'three';",
    run(code) {
      let paired = 0;
      let turned = 0;
      let swung = 0;
      const wrappedLibrary = {
        ...library,
        pairChairToDesk(chair, desk) {
          paired++;
          return library.pairChairToDesk(chair, desk);
        },
        createManuscriptFolio(...args) {
          const f = library.createManuscriptFolio(...args);
          const orig = f.userData.api.setPageTurn;
          f.userData.api.setPageTurn = (v) => { turned++; return orig(v); };
          return f;
        },
        createEmberLantern(...args) {
          const l = library.createEmberLantern(...args);
          const orig = l.userData.api.setSwing;
          l.userData.api.setSwing = (a, b) => { swung++; return orig(a, b); };
          return l;
        },
      };
      const wrappedNengine = { ...EXPORTED_MODULES.nengine, library: wrappedLibrary };
      const { value, logs } = runSnippet(
        code,
        {},
        '{ stage, shell, desk, chair, lamp, folio, lantern, scholar, seat, risePose, spatial, manifolds }',
        { moduleOverrides: { nengine: wrappedNengine } },
      );
      assert.ok(value.stage.getObjectByName('Study'), 'expected Study shell');
      assert.ok(value.stage.getObjectByName('Desk'), 'expected Desk');
      assert.ok(value.stage.getObjectByName('Chair'), 'expected Chair');
      assert.ok(value.stage.getObjectByName('Lamp') && value.lamp.position.y > 0.5, 'expected Lamp placed on desk');
      assert.ok(value.stage.getObjectByName('Folio') && value.folio.position.y > 0.5, 'expected Folio placed on desk');
      assert.ok(value.stage.getObjectByName('Lantern'), 'expected Lantern');
      assert.ok(paired === 1, 'pairChairToDesk must be called');
      assert.ok(value.seat && value.risePose && value.scholar.root.position.length() > 0.1, 'scholar must be posed on chair');
      assert.ok(turned === 1, 'folio.userData.api.setPageTurn must be called');
      assert.ok(swung === 1, 'lantern.userData.api.setSwing must be called');
      assert.equal(value.spatial.ok, true, `spatial violations: ${JSON.stringify(value.spatial.violations?.slice(0, 2))}`);
      assert.equal(value.manifolds.ok, true, `manifold violations: ${JSON.stringify(value.manifolds.violations?.slice(0, 2))}`);
      assert.ok(value.manifolds.checked > 0, 'expected manifolds.checked > 0');
      assert.equal(logs.length, 1);
      assert.deepEqual({ ...logs[0][0] }, { spatialOk: true, manifoldsOk: true, solids: value.manifolds.checked });
      return `spatial=ok, manifolds=ok (${value.manifolds.checked} solids)`;
    },
  },
  {
    name: 'One-Piece Clothing',
    firstLine: "const cook = characters.createFigure(K, stage, { name: 'Cook', coat: 'shirt', garments: 'panels' });",
    run(code) {
      const stage = new THREE.Group();
      const linen = K.mat('#D8CFC0', 0.88, 0);
      const cotton = K.mat('#E6E2D8', 0.9, 0);
      const { value: cook } = runSnippet(code, { K, stage, characters, linen, cotton }, 'cook');
      cook.applyPose(cook.restPose({ x: 0, y: 0, z: 0, yaw: 0 }));
      const partNames = cook.garments?.parts?.map((p) => p.name) ?? [];
      assert.ok(partNames.some((n) => n.endsWith('.garment')), 'expected continuous .garment part');
      assert.ok(partNames.some((n) => n.endsWith('.apron')), 'expected continuous .apron part');
      const m = validation.auditManifolds(stage);
      assert.equal(m.ok, true, `manifolds failed: ${JSON.stringify(m.violations?.slice(0, 2))}`);
      return `${cook.garments.parts.length} parts, manifolds=ok`;
    },
  },
  {
    name: 'Soft Things',
    firstLine: 'const bed = library.createFeatherBed(K, stage, { x: -2 });',
    run(code) {
      const at = (t) => {
        const stage = new THREE.Group();
        const { value: bed } = runSnippet(code, { K, stage, library, t }, 'bed');
        const mattress = bed.children.find((m) => m.name.endsWith('.mattress'));
        const p = mattress.geometry.attributes.position;
        let low = Infinity;
        for (let i = 0; i < p.count; i++) if (Math.hypot(p.getX(i), p.getZ(i) - 0.12) < 0.1) low = Math.min(low, p.getY(i) > 0.385 ? p.getY(i) : Infinity);
        return low;
      };
      const [before, during] = [at(0), at(3)];
      assert.ok(before - during > 0.10, `expected the bed to give way by more than 10 cm (${before} -> ${during})`);
      return `bed gives way ${Math.round((before - during) * 1000)} mm`;
    },
  },
  {
    name: 'Shoes and Boots',
    firstLine: "const ada = characters.createFigure(K, stage, { name: 'Ada', footwear: { kind: 'chelsea', color: '#22201F' } });",
    run(code) {
      const stage = new THREE.Group();
      let poseCalls = 0;
      const poseFrame = () => {
        poseCalls++;
        const fig = stage.children.find((c) => c.userData?.figure)?.userData.figure;
        if (fig) fig.applyPose(fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }));
      };
      const { value: ada, logs } = runSnippet(code, { K, stage, characters, library, validation, poseFrame }, 'ada');
      assert.ok(ada.footwear, 'expected ada.footwear');
      const pairAudit = validation.auditFootwear(stage);
      assert.equal(pairAudit.ok, true, `standing footwear pair failed: ${JSON.stringify(pairAudit.violations?.slice(0, 2))}`);
      assert.equal(pairAudit.checked.shoes, 2, 'expected createFootwearPair to place 2 standing shoes');
      assert.equal(poseCalls, 180, 'expected auditWornFootwear to evaluate 180 frames');
      assert.equal(logs.length, 1);
      assert.deepEqual(logs[0][0], [], `unexpected footwear violations: ${JSON.stringify(logs[0][0])}`);
      return '0 violations, 2 standing shoes';
    },
  },
  {
    name: 'Hair, Beards and Headscarves',
    firstLine: "const hair = characters.dressHair(K, figure, { model: 'sidePart', color: '#4A3A2E', age: 58, face: 'moustache', seed: 7 });",
    run(code) {
      const stage = new THREE.Group();
      const figure = characters.createFigure(K, stage, { name: 'Person', coat: 'shirt', hands: 'articulated' });
      const pose = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const restHandPos = pose.hands[0].pos ? [...pose.hands[0].pos] : null;
      let poseCalls = 0;
      const poseFrame = () => { poseCalls++; figure.applyPose(pose); };
      const { value, logs } = runSnippet(code, { K, figure, pose, poseFrame, characters, validation }, '{ hair, surface, hairReport }');
      assert.ok(value.hair.meshes.length >= 2, 'expected scalp and moustache hair meshes');
      assert.ok(value.surface, 'expected createHeadSurface result');
      assert.notDeepEqual(pose.hands[0].pos, restHandPos, 'layHandOnHead must move hand 0 onto head');
      assert.equal(value.hairReport.ok, true, `auditHair failed: ${JSON.stringify(value.hairReport.faults?.slice(0, 2))}`);
      assert.equal(value.hairReport.frames, 240);
      assert.equal(poseCalls, 240, 'expected auditHair to evaluate 240 frames');
      assert.ok(value.hairReport.checks.hands.tested > 0, 'expected hand-on-head check');
      assert.equal(logs.length, 1);
      assert.ok(typeof logs[0]?.[0] === 'string' && logs[0][0].includes('head'), 'expected formatted hair audit');
      return `ok (${value.hair.meshes.length} meshes, 240 frames)`;
    },
  },
  {
    name: 'Articulated Hands',
    firstLine: "const reader = characters.createFigure(K, stage, { name: 'Reader', hands: 'articulated' });",
    run(code) {
      const stage = new THREE.Group();
      const bottle = library.createBottle(K, stage, { name: 'Bottle' });
      const shapeHistory = [];
      const calls = { fitCyl: 0, fitGrasp: 0, placeGrasp: 0, reach: 0, buf: 0, anchors: 0 };
      const wrappedChars = {
        ...characters,
        createFigure(...a) {
          const fig = characters.createFigure(...a);
          const origRestPose = fig.restPose;
          fig.restPose = (...ra) => {
            const p = origRestPose(...ra);
            let currentShape = p.hands[0].shape;
            Object.defineProperty(p.hands[0], 'shape', {
              enumerable: true,
              configurable: true,
              get: () => currentShape,
              set: (val) => {
                if (typeof val === 'string') {
                  assert.ok(
                    Object.hasOwn(characters.HAND_PRESETS, val) || Object.hasOwn(characters.HAND_POSES, val),
                    `unknown hand preset "${val}"`,
                  );
                }
                shapeHistory.push(val);
                currentShape = val;
              },
            });
            return p;
          };
          return fig;
        },
        fitCylinderGrasp(...a) { calls.fitCyl++; return characters.fitCylinderGrasp(...a); },
        fitGrasp(...a) { calls.fitGrasp++; return characters.fitGrasp(...a); },
        placeGrasp(...a) { calls.placeGrasp++; return characters.placeGrasp(...a); },
        createReachGrasp(...a) { calls.reach++; return characters.createReachGrasp(...a); },
        createHandShapeBuffer(...a) { calls.buf++; return characters.createHandShapeBuffer(...a); },
      };
      const wrappedAnchorsOf = (...a) => { calls.anchors++; return anchorsOf(...a); };
      const { value } = runSnippet(
        code,
        { K, stage, characters: wrappedChars, anchorsOf: wrappedAnchorsOf, bottle, t: 0.5 },
        '{ reader, pose, shape, grip, reach, buffer }',
      );
      assert.equal(value.reader.arms[0].rig.articulated, true);
      assert.equal(calls.fitCyl, 1, 'fitCylinderGrasp must be called');
      assert.equal(calls.anchors, 1, 'anchorsOf must be called');
      assert.equal(calls.fitGrasp, 1, 'fitGrasp must be called');
      assert.equal(calls.placeGrasp, 1, 'placeGrasp must be called');
      assert.equal(calls.reach, 1, 'createReachGrasp must be called');
      assert.equal(calls.buf, 1, 'createHandShapeBuffer must be called');
      assert.ok(shapeHistory.includes('tripod'), 'pose.hands[0].shape must be set to a valid preset');
      assert.equal(value.pose.hands[0].shape, value.buffer, 'reach.sample must populate pose.hands[0].shape');
      assert.equal(value.pose.hands[0].shape.joints.length, 21);
      assert.equal(validation.auditHandRange(value.pose.hands[0].shape).ok, true, 'sampled hand shape must stay in range');
      value.reader.applyPose(value.pose);
      return 'articulated 21 joints, grasp + reach verified';
    },
  },
  {
    name: 'Choosing and animating a grasp',
    firstLine: "const idle = t => characters.poseIdle(reader, pose, 'standing_waiting', t)",
    run(code) {
      const stage = new THREE.Group();
      const reader = characters.createFigure(K, stage, { name: 'Reader', hands: 'articulated' });
      const pose = reader.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const bottle = library.createBottle(K, stage, { name: 'Bottle' });
      bottle.position.set(-0.22, 1, 0.33);
      const grip = anchorsOf(bottle).grips[0];
      const { value } = runSnippet(code, { characters, validation, reader, pose, grip }, '{ idle, action, contact }');
      const { idle, action, contact } = value;
      assert.equal(action.anchor, grip);
      assert.equal(reader.pose.hands[0].grip.contactFrame, grip);
      assert.equal(contact.ok, true);
      assert.equal(contact.checked.digits, 5);
      assert.ok(Math.abs(action.releaseAt - action.contactAt - 1.2) < 1e-9);
      assert.deepEqual(action.pose(action.duration), characters.clonePose(idle(action.duration)));
      return 'five digits on the bottle and return to idle verified';
    },
  },
  {
    name: 'Talking and Listening',
    firstLine: "const words = characters.timeSyllables({ hello: { speaker: 'Ada', start: 1, end: 2.2 } }, {",
    run(code) {
      const stage = new THREE.Group();
      // Default createFigure() options — proves the README claim that Talking works with defaults.
      const ada = characters.createFigure(K, stage, { name: 'Ada' });
      const ben = characters.createFigure(K, stage, { name: 'Ben' });
      let adaApplies = 0;
      const origApply = ada.applyPose;
      ada.applyPose = (p) => { adaApplies++; return origApply(p); };
      const basePose = ada.restPose({ x: -0.6, y: 0, z: 0, yaw: Math.PI / 2 });
      const benBase = ben.restPose({ x: 0.6, y: 0, z: 0, yaw: -Math.PI / 2 });
      const camera = core.createStageCamera();
      core.applyCamSpec(camera, { target: [0, 1, 0], azimuth: 0, elevation: 25, halfHeight: 1.8 }, 16 / 9);
      const faceOf = (who) => (who === 'Ada' ? [-0.6, 1.55, 0] : [0.6, 1.55, 0]);
      const { value } = runSnippet(
        code,
        { characters, core, validation, camera, faceOf, ada, ben, basePose, benBase, t: 1.5 },
        '{ words, talk, end, talkReport }',
      );
      assert.ok(value.words && value.talk, 'expected words and talk');
      assert.equal(value.end, 719, 'expected end = 12 * 60 - 1');
      assert.equal(adaApplies, 721, 'expected 1 direct ada.applyPose + 720 recordTalk frames');
      assert.equal(value.talkReport.ok, true, `auditTalk failed: ${JSON.stringify(value.talkReport.violations?.slice(0, 3))}`);
      assert.equal(value.talkReport.checked.frames, 720);
      assert.equal(value.talkReport.checked.lines, 1);
      assert.equal(value.talkReport.checked.listeners, 1);
      return `ok (default figures, ${value.talkReport.checked.frames} frames, ${value.talkReport.checked.lines} line, ${value.talkReport.checked.listeners} listener)`;
    },
  },
  {
    name: 'Life Between the Lines',
    firstLine: "const life = characters.planLife({ loop: 26, words, lines, people: {",
    run(code) {
      const words = characters.timeSyllables({ hello: { speaker: 'Ada', start: 1, end: 2.2 } }, {
        hello: { words: ['good', 'morning'], syllables: [{ word: 0, on: 0.1, off: 0.3, stress: 1 }, { word: 1, on: 0.5, off: 0.8, stress: 2 }, { word: 1, on: 0.9, off: 1.1 }] },
      });
      const lines = [{ line: 'hello', to: 'Ben' }];
      const placeOf = (who) => (who === 'Ada' ? [-0.6, 1.25, 0] : [0.6, 1.55, 0]);
      const { value } = runSnippet(code, { characters, words, lines, placeOf }, '{ life, lifeTalk }');
      assert.ok(value.life.actions.length > 0, 'expected planned life actions');
      assert.ok(value.lifeTalk.acts.length > 0, 'expected talk acts');
      const table = characters.lifeTable(value.life, { every: 5 });
      assert.ok(typeof table.text === 'string' && table.text.includes('Ada'), 'lifeTable returns { text, rows, empty, every, starts }');
      assert.ok(table.rows && Array.isArray(table.empty) && table.every === 5 && Array.isArray(table.starts));
      return `${value.life.actions.length} actions, lifeTable ok`;
    },
  },
  {
    name: 'Entrances and Exits',
    firstLine: "const options = { root: stage, camera, evalFrame, frames: 960, width: 1280, height: 720, watch: { Ada: ada.root, Cart: cart } };",
    run(code) {
      const stage = new THREE.Group();
      const ada = characters.createFigure(K, stage, { name: 'Ada', coat: 'shirt' });
      const base = ada.restPose({ x: 0, y: 0, z: 0, yaw: Math.PI / 2 });
      ada.applyPose(base);
      const cart = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), K.mat('#887766'));
      cart.name = 'Cart';
      cart.position.set(1, 0.25, 0);
      stage.add(cart);
      const camera = core.createStageCamera();
      core.applyCamSpec(camera, { target: [0, 1, 0], azimuth: 0, elevation: 25, halfHeight: 2.0 }, 16 / 9);
      // Ada walks steadily across the frame from off-screen left to off-screen right.
      const evalFrame = (f) => {
        ada.root.position.x = -5.5 + f * 0.018;
        ada.root.updateMatrixWorld(true);
      };
      let hiddenResult = null;
      let appearanceCalled = 0;
      const wrappedValidation = {
        ...validation,
        findHidden(...args) {
          hiddenResult = validation.findHidden(...args);
          return hiddenResult;
        },
        auditAppearances(...args) {
          appearanceCalled++;
          return validation.auditAppearances(...args);
        },
      };
      const { value } = runSnippet(
        code,
        { stage, camera, evalFrame, ada, cart, validation: wrappedValidation },
        '{ options, appearanceReport }',
      );
      assert.ok(Array.isArray(hiddenResult) && hiddenResult.length >= 2, `block must call findHidden() and find >= 2 spans, got ${JSON.stringify(hiddenResult)}`);
      assert.equal(appearanceCalled, 1, 'block must call auditAppearances()');
      assert.equal(value.appearanceReport.ok, true, `auditAppearances failed: ${JSON.stringify(value.appearanceReport.violations?.slice(0, 3))}`);
      assert.equal(value.appearanceReport.checked.frames, 960);
      return `ok (${value.appearanceReport.checked.frames} frames, ${hiddenResult.length} hidden spans)`;
    },
  },
  {
    name: 'Sweeping',
    firstLine: "const broom = library.createBroom(K, stage, { length: library.fitBroom(1.70) });",
    run(code) {
      const stage = new THREE.Group();
      const ada = characters.createFigure(K, stage, {
        name: 'Ada',
        height: 1.70,
        hands: 'articulated',
        upperBody: 'articulated',
        armPosture: 'relaxed',
      });
      const basePose = ada.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      let applied = 0;
      const wrappedChars = {
        ...characters,
        planSweep(...args) {
          const w = characters.planSweep(...args);
          const orig = w.apply;
          return { ...w, apply: (...a) => { applied++; return orig(...a); } };
        },
      };
      const { value } = runSnippet(code, { K, stage, library, characters: wrappedChars, ada, basePose, t: 1.5 }, '{ broom, litter, work }');
      assert.ok(value.broom && value.litter, 'expected broom and litter');
      assert.equal(value.work.strokes.length, 8);
      assert.equal(applied, 1, 'work.apply(t) must be called');
      assert.ok(value.broom.position.length() > 0.05, 'broom must be posed by work.apply(t)');
      const audit = characters.auditSweep(ada, value.work);
      assert.equal(audit.ok, true, `auditSweep failed: ${JSON.stringify(audit.violations?.slice(0, 3))}`);
      return `ok (${value.work.strokes.length} strokes)`;
    },
  },
  {
    name: 'Backgammon',
    firstLine: "const set = library.createBackgammonSet(K, stage, { y: tableTop });",
    run(code) {
      const stage = new THREE.Group();
      const tableTop = 0.70;
      library.createSeminarTable(K, stage, { name: 'Table', width: 0.95, depth: 0.70, topY: tableTop });
      const stoolA = library.createLectureStool(K, stage, { name: 'StoolA', seatY: 0.47, x: 0, z: 0.57, yaw: Math.PI });
      const stoolB = library.createLectureStool(K, stage, { name: 'StoolB', seatY: 0.47, x: 0, z: -0.57, yaw: 0 });
      const ada = characters.createFigure(K, stage, { name: 'Ada', ...CLOSE_WORK });
      const ben = characters.createFigure(K, stage, { name: 'Ben', ...CLOSE_WORK });
      stage.updateMatrixWorld(true);
      const adaSeated = characters.poseSitStand(ada, { seat: characters.seatSpecOf(ada, stoolA), u: 0 });
      const benSeated = characters.poseSitStand(ben, { seat: characters.seatSpecOf(ben, stoolB), u: 0 });
      let applied = 0;
      const wrappedChars = {
        ...characters,
        planBackgammon(...args) {
          const p = characters.planBackgammon(...args);
          const orig = p.apply;
          return { ...p, apply: (...a) => { applied++; return orig(...a); } };
        },
      };
      const { value } = runSnippet(
        code,
        { K, stage, tableTop, library, characters: wrappedChars, ada, adaSeated, ben, benSeated, t: 2.0 },
        '{ set, game, play }',
      );
      assert.ok(value.set && value.game.turns.length === 4, 'expected set and 4-turn game');
      assert.deepEqual(value.play.warnings, [], `unexpected warnings: ${JSON.stringify(value.play.warnings)}`);
      assert.ok(value.play.sounds.length > 0);
      assert.equal(applied, 1, 'play.apply(t) must be called');
      const audit = characters.auditBackgammon(value.play);
      assert.equal(audit.ok, true, `auditBackgammon failed: ${JSON.stringify(audit.violations?.slice(0, 3))}`);
      return `ok (${audit.checked.boards} turns)`;
    },
  },
  {
    name: 'Ball Play',
    firstLine: "const ball = library.createFootball(K, stage);",
    run(code) {
      const stage = new THREE.Group();
      // Default createFigure() options: ball play must work without close-work flags.
      const ada = characters.createFigure(K, stage, { name: 'Ada' });
      const ben = characters.createFigure(K, stage, { name: 'Ben' });
      let applied = 0;
      const wrappedChars = {
        ...characters,
        planBallPlay(...args) {
          const r = characters.planBallPlay(...args);
          const orig = r.apply;
          return { ...r, apply: (...a) => { applied++; return orig(...a); } };
        },
      };
      const { value } = runSnippet(code, { K, stage, library, characters: wrappedChars, ada, ben, t: 1.0 }, '{ ball, round }');
      assert.ok(value.round.sounds.length > 0);
      assert.equal(applied, 1, 'round.apply(t) must be called');
      assert.ok(value.ball.position.length() > 0.05, 'ball must be posed by round.apply(t)');
      const audit = characters.auditBallPlay(value.round);
      assert.equal(audit.ok, true, `auditBallPlay failed: ${JSON.stringify(audit.violations?.slice(0, 3))}`);
      return `ok (${value.round.sounds.length} sounds)`;
    },
  },
  {
    name: 'Haircut',
    firstLine: "const scissors = library.createHairScissors(K, stage);",
    run(code) {
      const stage = new THREE.Group();
      const stool = library.createLectureStool(K, stage, { name: 'Stool', seatY: 0.56 });
      // Continuous cloth rests during planning, cutting haircut planning from ~17 s to ~5 s.
      const ada = characters.createFigure(K, stage, { name: 'Ada', height: 1.76, ...CLOSE_WORK });
      const ben = characters.createFigure(K, stage, { name: 'Ben', height: 1.70, hair: 'short', garments: 'continuous' });
      stage.updateMatrixWorld(true);
      const benSeated = characters.poseSitStand(ben, { seat: characters.seatSpecOf(ben, stool), u: 0 });
      const benNow = characters.poseSeatedIdle(ben, benSeated, 1.5, { loopPeriod: 12, seed: 'Ben' });
      let applied = 0;
      const wrappedChars = {
        ...characters,
        planHaircut(...args) {
          const c = characters.planHaircut(...args);
          const orig = c.apply;
          return { ...c, apply: (...a) => { applied++; return orig(...a); } };
        },
      };
      const { value } = runSnippet(
        code,
        { K, stage, library, characters: wrappedChars, ada, ben, benSeated, benNow, t: 1.5 },
        '{ scissors, comb, cut }',
      );
      assert.deepEqual(value.cut.warnings, [], `unexpected warnings: ${JSON.stringify(value.cut.warnings)}`);
      assert.ok(value.cut.sounds.length > 0);
      assert.equal(applied, 1, 'cut.apply(t, { client: benNow }) must be called');
      assert.ok(value.scissors.position.length() > 0.05 && value.comb.position.length() > 0.05, 'tools must be posed by cut.apply');
      const audit = characters.auditHaircut(value.cut);
      assert.equal(audit.ok, true, `auditHaircut failed: ${JSON.stringify(audit.violations?.slice(0, 3))}`);
      return `ok (${audit.checked.snips} snips)`;
    },
  },
  {
    name: 'Stone Paving',
    firstLine: "import { createGully, createKerb, createPaving } from 'nengine/streetscape';",
    run(code) {
      const stage = new THREE.Group();
      runSnippet(code, { K, stage });
      const ap = validation.auditPaving(stage);
      const ak = validation.auditKerbs(stage);
      const ag = validation.auditGullies(stage);
      assert.equal(ap.ok, true, `auditPaving failed: ${JSON.stringify(ap.violations?.slice(0, 2))}`);
      assert.equal(ak.ok, true, `auditKerbs failed: ${JSON.stringify(ak.violations?.slice(0, 2))}`);
      assert.equal(ag.ok, true, `auditGullies failed: ${JSON.stringify(ag.violations?.slice(0, 2))}`);
      assert.ok(ap.checked.stones > 0 && ak.checked.kerbstones > 0 && ag.checked.grates === 1);
      return `paving=${ap.checked.stones} stones, kerbs=${ak.checked.kerbstones}, grates=${ag.checked.grates}`;
    },
  },
  {
    name: 'Snow on terrain',
    firstLine: "import { core as winter, library as L } from 'nengine';",
    run(code) {
      const { value } = runSnippet(code, { K, stage: new THREE.Group() }, '{ cover, snowAt }');
      const height = t => {
        value.snowAt(t);
        return value.cover.userData.api.heightAt(1, 0);
      };
      const before = height(0);
      assert.ok(height(1) < before);
      assert.equal(height(0), before);
      return 'forward and reverse footprints';
    },
  },
  {
    name: 'Painted Signs',
    firstLine: "import { createSheetAtlas, createSign } from 'nengine/streetscape';",
    run(code) {
      const scene = new THREE.Group();
      const wall = new THREE.Group();
      scene.add(wall);
      const evaluate = () => {};
      let seenReport = null;
      let finishCalls = 0;
      const wrappedStreetscape = {
        ...EXPORTED_MODULES['nengine/streetscape'],
        createSheetAtlas(...args) {
          const a = EXPORTED_MODULES['nengine/streetscape'].createSheetAtlas(...args);
          const origFinish = a.finish;
          a.finish = (...fArgs) => { finishCalls++; return origFinish(...fArgs); };
          return a;
        },
      };
      const wrappedValidation = {
        ...EXPORTED_MODULES['nengine/validation'],
        auditSignsSeen(...args) {
          seenReport = validation.auditSignsSeen(...args);
          return seenReport;
        },
      };
      runSnippet(
        code,
        { K, scene, wall, evaluate },
        '',
        { moduleOverrides: { 'nengine/streetscape': wrappedStreetscape, 'nengine/validation': wrappedValidation } },
      );
      assert.equal(finishCalls, 1, 'atlas.finish(wall) must be called');
      assert.ok(seenReport !== null, 'block must call auditSignsSeen()');
      assert.equal(seenReport.ok, true, `auditSignsSeen failed: ${JSON.stringify(seenReport.violations?.slice(0, 2))}`);
      assert.equal(seenReport.checked.signs, 2, 'expected both signs to be checked');
      return `ok (${seenReport.checked.signs} signs)`;
    },
  },
  {
    name: 'True Mirrors',
    firstLine: "import { aimMirror } from 'nengine/core';",
    run(code) {
      const root = new THREE.Group();
      const shot = { azimuth: 30, elevation: 33, halfHeight: 1.5 };
      // Place the target solid so [0, 1.23, 0] lies on its front surface facing the mirror at z = -0.5,
      // and clear of the camera ray into the glass.
      const subject = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.24, 0.18), K.mat('#887766'));
      subject.name = 'Subject';
      subject.position.set(0, 1.23, 0.09);
      root.add(subject);
      const frame = new THREE.Group();
      frame.position.set(0, 1.02, -0.5);
      const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.5), K.mat('#CCCCCC'));
      glass.name = 'MirrorGlass';
      frame.add(glass);
      root.add(frame);
      const { value } = runSnippet(
        code,
        { root, shot, frame, glass, lighting: null, update: () => {} },
        '{ yaw, pitch, world, mirrorReport }',
      );
      assert.ok(Number.isFinite(value.yaw) && Number.isFinite(value.pitch) && (Math.abs(value.yaw) > 0 || Math.abs(value.pitch) > 0));
      assert.equal(frame.rotation.order, 'YXZ', 'frame.rotation.set must be called with YXZ');
      assert.equal(value.world?.mirrors?.[0], glass, 'world.mirrors must list glass');
      assert.equal(value.mirrorReport.ok, true, `auditMirrors failed: ${JSON.stringify(value.mirrorReport.violations?.slice(0, 3))}`);
      assert.equal(value.mirrorReport.checked.mirrors, 1);
      assert.equal(value.mirrorReport.checked.subjects, 1);
      return `ok (${value.mirrorReport.checked.mirrors} mirror, ${value.mirrorReport.checked.subjects} subject)`;
    },
  },
  {
    name: 'Karaköy waterfront',
    firstLine: "import { createScene, conversation } from 'nengine/karakoy';",
    run(code) {
      const { value } = runSnippet(code, {}, '{ director, totalFrames, conversation, bridge, seats, gates, boards }');
      assert.equal(value.totalFrames, 59 * 24);
      assert.ok(value.director.camera.isPerspectiveCamera && value.bridge.isObject3D);
      assert.equal(value.conversation.length, 14);
      assert.equal(value.seats.length, 220);
      assert.equal(value.gates.length, 6);
      assert.equal(value.boards.length, 5);
      return 'ok (portrait camera, passenger deck and conversation)';
    },
  },
  {
    name: 'Sound and Voices (offline)',
    firstLine: "import { audio, core } from 'nengine';",
    run(code) {
      const weather = core.createWeather({ seed: 1, duration: 10 });
      let exported = 0;
      let cuesCalled = 0;
      const wrappedNengine = {
        ...EXPORTED_MODULES.nengine,
        core: {
          ...core,
          exportWeatherTrack(...args) { exported++; return core.exportWeatherTrack(...args); },
        },
        audio: {
          ...audio,
          cuesFromWeather(...args) { cuesCalled++; return audio.cuesFromWeather(...args); },
        },
      };
      const { value } = runSnippet(
        code,
        { weather },
        '{ wave, barber, purr, cues }',
        { moduleOverrides: { nengine: wrappedNengine } },
      );
      assert.ok(value.wave?.key, 'expected matched wave sound');
      assert.ok(value.barber.lufs > value.purr.lufs && value.barber.levelDb > value.purr.levelDb, 'voice_normal must be louder than cat_purr');
      assert.equal(exported, 1, 'core.exportWeatherTrack must be called');
      assert.equal(cuesCalled, 1, 'audio.cuesFromWeather must be called');
      assert.ok(Array.isArray(value.cues));
      return `wave=${value.wave.key}, cues=${value.cues.length}`;
    },
  },
  {
    name: 'Sound and Voices (optional live client)',
    firstLine: "const client = audio.createAudioClient({ mode: 'live', dir: 'sounds', maxCredits: 1000, voices: { tr_aegean_man_80s: process.env.VOICE_ID } });",
    parseOnly: true,
    run(code) {
      parseSnippetOnly(code);
      const stripped = stripCommentsAndStrings(code);
      // Verify every audio.<fn>( call in the block exists on `audio`.
      const audioCalls = [...stripped.matchAll(/\baudio\.([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]);
      assert.ok(audioCalls.length > 0, 'expected audio.createAudioClient() call in live client block');
      for (const fn of audioCalls) {
        assert.equal(typeof audio[fn], 'function', `audio.${fn} does not exist`);
      }
      // Parse maxCredits and prove it covers the estimated cost of the `wave` request from above.
      const creditsMatch = stripped.match(/\bmaxCredits\s*:\s*([0-9_]+(?:\.[0-9_]+)?)/);
      assert.ok(creditsMatch, 'expected numeric maxCredits in live client example');
      const maxCredits = Number(creditsMatch[1].replaceAll('_', ''));
      const [wave] = audio.querySounds({ family: 'waves', material: 'pebbles', size: 'small', distance: 'near' });
      const estimate = audio.estimateCredits('sound', wave);
      assert.ok(
        Number.isFinite(maxCredits) && maxCredits >= estimate,
        `live client maxCredits (${maxCredits}) is below estimated cost (${estimate}) for ${wave.key}`,
      );
      // Instantiate an offline client (zero network, zero fs) and prove every client.<method>( call exists.
      const offlineClient = audio.createAudioClient({ mode: 'offline', dir: null, maxCredits, voices: {} });
      const clientMethods = [...stripped.matchAll(/\bclient\.([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]);
      assert.ok(clientMethods.length > 0, 'expected at least one client.<method>() call in live client block');
      for (const method of clientMethods) {
        assert.equal(typeof offlineClient[method], 'function', `client.${method} does not exist on createAudioClient()`);
      }
      // Verify every voice key in `voices: { ... }` exists in VOICE_CATALOG.
      const voicesMatch = code.match(/voices\s*:\s*\{([^}]+)\}/);
      assert.ok(voicesMatch, 'expected voices map in live client example');
      for (const m of voicesMatch[1].matchAll(/([A-Za-z_$][\w$]*)\s*:/g)) {
        assert.ok(Object.hasOwn(audio.VOICE_CATALOG, m[1]), `voice key "${m[1]}" does not exist in VOICE_CATALOG`);
      }
      return `parsed only (${clientMethods.map((m) => `client.${m}`).join(', ')} verified; estimate ${estimate} <= maxCredits ${maxCredits}; network never touched)`;
    },
  },
  {
    name: 'Checks That Prove Themselves',
    firstLine: "const run = () => validation.auditHandFlips(figures, evalFrame, 0, 3600, { loop: true });",
    run(code) {
      const stage = new THREE.Group();
      const ada = characters.createFigure(K, stage, { name: 'Ada', ...CLOSE_WORK });
      const base = ada.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const flipped = characters.clonePose(base);
      flipped.hands[0].shape = 'fist';
      let ctxRef = null;
      const evalFrame = (f) => {
        ada.applyPose(ctxRef.broken && f === 5 ? flipped : base);
      };
      const { value: proof } = runSnippet(code, {
        validation,
        figures: { Ada: ada },
        evalFrame,
        broken: false,
        _bindContext: (ctx) => { ctxRef = ctx; },
      }, 'proof');
      assert.equal(proof.ok, true, `proveAudit failed: ${JSON.stringify(proof.violations?.slice(0, 2))}`);
      assert.equal(proof.planted.length, 1);
      assert.equal(proof.planted[0].found, true);
      assert.equal(proof.checked.hands, 2);
      assert.ok(proof.checked.steps > 0);
      return `ok (${proof.checked.steps} steps, planted fault found)`;
    },
  },
]);

/**
 * Audits every JavaScript-kind fenced block in `markdown` against `entries`.
 * Fails on unclosed fences (`UNCLOSED_FENCE`), duplicate first lines (`DUPLICATE_BLOCK`),
 * unrecognized blocks (`UNKNOWN_BLOCK`), runtime/console.error/isolation failures (`BLOCK_FAILED`),
 * or guides with zero blocks (`NOTHING_CHECKED`).
 */
export function runGuide(markdown, entries = GUIDE_ENTRIES, { verbose = false } = {}) {
  const blocks = extractJsBlocks(markdown);
  const violations = [];
  const results = [];
  const seenFirstLines = new Map();
  let ran = 0;
  let parsed = 0;

  for (const block of blocks) {
    if (block.unclosed) {
      const message = `docs/javascript.md:${block.line}: unclosed fenced code block (${block.lang || 'plain'})`;
      violations.push({ code: 'UNCLOSED_FENCE', line: block.line, lang: block.lang, message });
      results.push({ name: `line ${block.line}`, ok: false, ms: 0, error: message });
      if (verbose) console.log(`  [FAIL] line ${block.line}: ${message}`);
      continue;
    }
    if (seenFirstLines.has(block.firstLine)) {
      const prevLine = seenFirstLines.get(block.firstLine);
      const message =
        `docs/javascript.md:${block.line}: duplicate js block sharing first line ${JSON.stringify(block.firstLine)} with line ${prevLine} — ` +
        'give every guide block a distinct first line and its own entry in GUIDE_ENTRIES';
      violations.push({ code: 'DUPLICATE_BLOCK', line: block.line, firstLine: block.firstLine, message });
      results.push({ name: `line ${block.line}`, ok: false, ms: 0, error: message });
      if (verbose) console.log(`  [FAIL] line ${block.line}: ${message}`);
      continue;
    }
    seenFirstLines.set(block.firstLine, block.line);

    const entry = entries.find((e) => e.firstLine === block.firstLine);
    if (!entry) {
      const message =
        `docs/javascript.md:${block.line}: unknown ${block.lang || 'js'} block starting with ${JSON.stringify(block.firstLine)} — ` +
        'add an entry to GUIDE_ENTRIES in tests/test_guide.mjs';
      violations.push({ code: 'UNKNOWN_BLOCK', line: block.line, firstLine: block.firstLine, message });
      results.push({ name: `line ${block.line}`, ok: false, ms: 0, error: message });
      if (verbose) console.log(`  [FAIL] line ${block.line}: ${message}`);
      continue;
    }
    const t0 = process.hrtime.bigint();
    try {
      const note = entry.run(block.code);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      if (entry.parseOnly) parsed++;
      else ran++;
      results.push({ name: entry.name, ok: true, ms: Math.round(ms), note, parseOnly: Boolean(entry.parseOnly) });
      if (verbose) console.log(`  [PASS] ${entry.name} (${Math.round(ms)} ms): ${note}`);
    } catch (error) {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      const message = `docs/javascript.md:${block.line} (${entry.name}): ${error.name}: ${error.message}`;
      violations.push({ code: 'BLOCK_FAILED', name: entry.name, line: block.line, message });
      results.push({ name: entry.name, ok: false, ms: Math.round(ms), error: message });
      if (verbose) console.log(`  [FAIL] ${entry.name} (${Math.round(ms)} ms): ${error.name}: ${error.message}`);
    }
  }

  return withChecked(
    { ok: violations.length === 0, violations, results, ran, parsed },
    { blocks: blocks.length },
    { name: 'test_guide' },
  );
}

/** Proves every external-access channel (fetch, WebSocket, http, https, net, dns, worker_threads, child_process) is blocked. */
function proveExternalBlocks() {
  const checks = [
    ['globalThis.fetch', () => globalThis.fetch('http://127.0.0.1:1')],
    ['globalThis.WebSocket', () => new globalThis.WebSocket('ws://127.0.0.1:1')],
    ['http.get', () => http.get('http://127.0.0.1:1')],
    ['http.request', () => http.request('http://127.0.0.1:1')],
    ['http.createServer', () => http.createServer()],
    ['https.get', () => https.get('https://127.0.0.1:1')],
    ['https.request', () => https.request('https://127.0.0.1:1')],
    ['net.connect', () => net.connect(1, '127.0.0.1')],
    ['net.createConnection', () => net.createConnection(1, '127.0.0.1')],
    ['net.Socket.connect', () => new net.Socket().connect(1, '127.0.0.1')],
    ['net.createServer', () => net.createServer()],
    ['dns.lookup', () => dns.lookup('example.com', () => {})],
    ['dns.resolve', () => dns.resolve('example.com', () => {})],
    ['dns.promises.lookup', () => dns.promises.lookup('example.com')],
    ['worker_threads.Worker', () => new workerThreads.Worker('data:text/javascript,1', { eval: true })],
    ['child_process.spawn', () => childProcess.spawn('echo', ['hi'])],
    ['child_process.spawnSync', () => childProcess.spawnSync('echo', ['hi'])],
    ['child_process.exec', () => childProcess.exec('echo hi')],
    ['child_process.execSync', () => childProcess.execSync('echo hi')],
    ['child_process.execFile', () => childProcess.execFile('echo', ['hi'])],
    ['child_process.execFileSync', () => childProcess.execFileSync('echo', ['hi'])],
    ['child_process.fork', () => childProcess.fork('noop.mjs')],
  ];
  for (const [label, fn] of checks) {
    assert.throws(fn, /test_guide: .* is forbidden/, `${label} must be blocked in test_guide`);
  }
  blockedAttempts.length = 0;
  return checks.length;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const blockedCount = proveExternalBlocks();

  // Verify GUIDE_ENTRIES has no duplicate first lines.
  const entryFirstLines = GUIDE_ENTRIES.map((e) => e.firstLine);
  assert.equal(new Set(entryFirstLines).size, entryFirstLines.length, 'GUIDE_ENTRIES contains duplicate firstLine entries');

  const readmePath = path.join(REPO_ROOT, 'docs/javascript.md');
  const readme = fs.readFileSync(readmePath, 'utf8');
  const readmeBlocks = extractJsBlocks(readme);

  // Verify no two README js blocks declare the same top-level identifier (pasteable together without SyntaxError).
  const declaredBy = new Map();
  const clashes = [];
  for (const block of readmeBlocks) {
    for (const id of topLevelDeclarations(block.code)) {
      if (declaredBy.has(id)) {
        clashes.push(`${id} (lines ${declaredBy.get(id)} and ${block.line})`);
      } else {
        declaredBy.set(id, block.line);
      }
    }
  }
  assert.deepEqual(clashes, [], `docs/javascript.md blocks clash on top-level names: ${clashes.join(', ')}`);

  console.log('\ndocs/javascript.md js blocks');
  const live = GUIDE_ENTRIES.find((e) => e.parseOnly);
  const blockByFirst = (first) => readmeBlocks.find((b) => b.firstLine === first);
  const quickstartBlock = blockByFirst("import * as THREE from 'three';");
  const handsBlock = blockByFirst("const reader = characters.createFigure(K, stage, { name: 'Reader', hands: 'articulated' });");
  const entrancesBlock = blockByFirst("const options = { root: stage, camera, evalFrame, frames: 960, width: 1280, height: 720, watch: { Ada: ada.root, Cart: cart } };");
  const signsBlock = blockByFirst("import { createSheetAtlas, createSign } from 'nengine/streetscape';");
  const mirrorBlock = blockByFirst("import { aimMirror } from 'nengine/core';");
  const soundOffline = blockByFirst("import { audio, core } from 'nengine';");

  // Helper entry for proving host-realm escape isolation inside snippets.
  const escapeEntries = [
    ...GUIDE_ENTRIES,
    {
      name: 'ProbeEscape',
      firstLine: '// escape-probe',
      run(code) {
        runSnippet(code, { audio, runtime });
        return 'ok';
      },
    },
  ];

  const proof = proveAudit(
    () => runGuide(readme, GUIDE_ENTRIES, { verbose: true }),
    [
      {
        name: 'a block with a wrong name',
        code: 'BLOCK_FAILED',
        run: () => runGuide(`\`\`\`js\n${soundOffline.code.replace('core.exportWeatherTrack', 'core.noSuchWeatherTrack')}\n\`\`\`\n`),
      },
      {
        name: 'a block with a wrong import name',
        code: 'BLOCK_FAILED',
        run: () => runGuide(`\`\`\`js\n${mirrorBlock.code.replace('auditMirrors', 'noSuchAuditMirrors')}\n\`\`\`\n`),
      },
      {
        name: 'a block nobody knows',
        code: 'UNKNOWN_BLOCK',
        run: () => {
          const r = runGuide("```js\nconst mystery = characters.createFigure(K, stage, { name: 'Unknown' });\n```\n");
          assert.match(r.violations[0]?.message ?? '', /add an entry to GUIDE_ENTRIES/);
          return r;
        },
      },
      {
        name: 'a console.error, console.warn, or microtask error inside a block',
        code: 'BLOCK_FAILED',
        run: () => {
          const r1 = runGuide(`\`\`\`js\n${soundOffline.code}\nconsole.error('silent failure');\n\`\`\`\n`);
          const r2 = runGuide(`\`\`\`js\n${soundOffline.code}\nconsole.warn('silent warning');\n\`\`\`\n`);
          const r3 = runGuide(`\`\`\`js\n${soundOffline.code}\nPromise.resolve().then(() => console.error('late microtask error'));\n\`\`\`\n`);
          const r4 = runGuide(`\`\`\`js\n${soundOffline.code}\nPromise.resolve().then(() => console.warn('late microtask warn'));\n\`\`\`\n`);
          assert.equal(r1.ok, false, 'console.error must fail');
          assert.equal(r2.ok, false, 'console.warn must fail');
          assert.equal(r3.ok, false, 'microtask console.error must fail');
          assert.equal(r4.ok, false, 'microtask console.warn must fail');
          return r1;
        },
      },
      {
        name: 'a duplicate first line (runnable block)',
        code: 'DUPLICATE_BLOCK',
        run: () => runGuide(`\`\`\`js\n${soundOffline.code}\n\`\`\`\n\n\`\`\`js\n${soundOffline.code}\n\`\`\`\n`),
      },
      {
        name: 'a duplicate first line (parse-only live client)',
        code: 'DUPLICATE_BLOCK',
        run: () => runGuide(`\`\`\`js\n${live.firstLine}\nawait client.sound(wave);\n\`\`\`\n\n\`\`\`js\n${live.firstLine}\nawait client.sound(wave);\n\`\`\`\n`),
      },
      {
        name: 'unclosed fenced code block',
        code: 'UNCLOSED_FENCE',
        run: () => runGuide(`\`\`\`js\n${soundOffline.code}\n`),
      },
      {
        name: 'all JavaScript-kind fence variants (javascript/JavaScript/JS/mjs/ts/info/tilde/indented/4-backtick)',
        code: 'UNKNOWN_BLOCK',
        run: () => {
          const variants = [
            '```javascript\nconst a = 1;\n```',
            '```JavaScript\nconst b = 2;\n```',
            '```JS\nconst c = 3;\n```',
            '```mjs\nconst d = 4;\n```',
            '```ts\nconst e = 5;\n```',
            '```js title="demo"\nconst f = 6;\n```',
            '~~~js\nconst g = 7;\n~~~',
            '   ```js\nconst h = 8;\n   ```',
            '````js\nconst i = 9;\n````',
          ];
          const r = runGuide(variants.join('\n\n'));
          assert.equal(r.checked.blocks, variants.length, `expected all ${variants.length} fence variants extracted, got ${r.checked.blocks}`);
          assert.equal(r.violations.length, variants.length);
          return r;
        },
      },
      {
        name: 'a syntax error in the parse-only live client block',
        code: 'BLOCK_FAILED',
        run: () => runGuide(`\`\`\`js\n${live.firstLine}\nawait client.sound(((\n\`\`\`\n`),
      },
      {
        name: 'a non-existent method, template/URL-hidden method, or low maxCredits in the parse-only live client block',
        code: 'BLOCK_FAILED',
        run: () => {
          const r1 = runGuide(`\`\`\`js\n${live.firstLine}\nawait client.COMPLETELY_FAKE_METHOD(wave);\n\`\`\`\n`);
          const r2 = runGuide(`\`\`\`js\n${live.firstLine}\nconst s = \`\${client.COMPLETELY_FAKE_METHOD(wave)}\`;\nawait client.sound(wave);\n\`\`\`\n`);
          const r3 = runGuide(`\`\`\`js\n${live.firstLine}\nconst u = 'http://example.com';\nclient.COMPLETELY_FAKE_METHOD(wave);\nconst q = 'end';\nawait client.sound(wave);\n\`\`\`\n`);
          const r4 = runGuide(`\`\`\`js\n${live.firstLine.replace('maxCredits: 1000', 'maxCredits: 500')}\nawait client.sound(wave, { name: wave.key });\n\`\`\`\n`, [
            ...GUIDE_ENTRIES.filter((e) => !e.parseOnly),
            { ...live, firstLine: live.firstLine.replace('maxCredits: 1000', 'maxCredits: 500') },
          ]);
          assert.equal(r1.ok, false, 'fake method must fail');
          assert.equal(r2.ok, false, 'template-hidden fake method must fail');
          assert.equal(r3.ok, false, 'URL-string-followed fake method must fail');
          assert.equal(r4.ok, false, 'maxCredits below estimate (500 < 560) must fail');
          return r4;
        },
      },
      {
        name: 'host globalThis.fetch escape (kills M9) & caught fetch()',
        code: 'BLOCK_FAILED',
        run: () => {
          const r1 = runGuide("```js\n// escape-probe\ntry { fetch('http://127.0.0.1:1'); } catch {}\n```\n", escapeEntries);
          const r2 = runGuide("```js\n// escape-probe\nconst g = audio.querySounds.constructor('return globalThis')();\ntry { g.fetch('http://127.0.0.1:1'); } catch {}\n```\n", escapeEntries);
          assert.equal(r1.ok, false, 'caught fetch() must fail');
          assert.equal(r2.ok, false, 'host globalThis.fetch must fail (kills M9)');
          return r2;
        },
      },
      {
        name: 'host-realm http, https, net, dns, worker_threads, WebSocket, child_process, probeHardware, and dynamic import()',
        code: 'BLOCK_FAILED',
        run: () => {
          const probes = [
            "const p = audio.querySounds.constructor('return process')(); p.getBuiltinModule('node:http').get('http://127.0.0.1:1');",
            "const p = audio.querySounds.constructor('return process')(); p.getBuiltinModule('node:https').get('https://127.0.0.1:1');",
            "const p = audio.querySounds.constructor('return process')(); p.getBuiltinModule('node:net').connect(1, '127.0.0.1');",
            "const p = audio.querySounds.constructor('return process')(); p.getBuiltinModule('node:dns').lookup('example.com', () => {});",
            "const p = audio.querySounds.constructor('return process')(); const { Worker } = p.getBuiltinModule('node:worker_threads'); new Worker('1', { eval: true });",
            "const g = audio.querySounds.constructor('return globalThis')(); new g.WebSocket('ws://127.0.0.1:1');",
            "const p = audio.querySounds.constructor('return process')(); p.getBuiltinModule('node:child_process').execFileSync('echo', ['hi']);",
            "runtime.probeHardware({ mock: { platform: 'darwin' } });", // the macOS path starts sysctl; elsewhere nothing is started
            "import('node:http').catch(() => {});",
            "const x = `${import('node:http').catch(() => {})}`;",
            "const u = 'http://x';\nimport('node:http').catch(() => {}); const q = 'end';",
          ];
          let last = null;
          for (const probe of probes) {
            const r = runGuide(`\`\`\`js\n// escape-probe\n${probe}\n\`\`\`\n`, escapeEntries);
            assert.equal(r.ok, false, `escape probe must fail: ${probe}`);
            last = r;
          }
          return last;
        },
      },
      {
        name: 'deleting shown calls turns entries red (setPageTurn, setSwing, findHidden, auditSignsSeen, placeGrasp, bogus preset)',
        code: 'BLOCK_FAILED',
        run: () => {
          const mutations = [
            ['Quickstart -setPageTurn', quickstartBlock.code.replace('folio.userData.api.setPageTurn(0.42);', '')],
            ['Quickstart -setSwing', quickstartBlock.code.replace('lantern.userData.api.setSwing(0.08, -0.05);', '')],
            ['Entrances -findHidden', entrancesBlock.code.replace("validation.findHidden(options, 'Ada');", '')],
            ['Painted Signs -auditSignsSeen', signsBlock.code.replace(/^auditSignsSeen\(.*$/m, '')],
            ['Articulated Hands -placeGrasp', handsBlock.code.replace(/^characters\.placeGrasp\(.*$/m, '')],
            ['Articulated Hands bogus preset', handsBlock.code.replace("'tripod'", "'NOT_A_REAL_PRESET'")],
          ];
          let last = null;
          for (const [label, mutated] of mutations) {
            const r = runGuide(`\`\`\`js\n${mutated}\n\`\`\`\n`);
            assert.equal(r.ok, false, `mutation "${label}" must fail`);
            last = r;
          }
          return last;
        },
      },
      {
        name: 'a guide without blocks',
        code: 'NOTHING_CHECKED',
        run: () => runGuide('# Empty Guide\n\nNo fenced js examples here.\n'),
      },
    ],
    { name: 'test_guide' },
  );

  // Also check that every entry in GUIDE_ENTRIES matched a real block in docs/javascript.md (no stale entries).
  const readmeFirstLines = new Set(readmeBlocks.map((b) => b.firstLine));
  const stale = GUIDE_ENTRIES.filter((e) => !readmeFirstLines.has(e.firstLine)).map((e) => e.name);
  assert.deepEqual(stale, [], `stale entries in GUIDE_ENTRIES not present in docs/javascript.md: ${stale.join(', ')}`);
  assert.equal(proof.parsed, 1, 'expected exactly 1 parse-only (live client) block');

  // Wait one turn of the event loop after running the guide and assert zero late errors/warnings/rejections.
  const afterGuide = await drainGuideTurn();
  assert.deepEqual(afterGuide.events, [], `unexpected late events after README blocks: ${JSON.stringify(afterGuide.events)}`);
  assert.deepEqual(afterGuide.blocked, [], `unexpected late external access attempts: ${JSON.stringify(afterGuide.blocked)}`);

  // Prove the live audio example's request actually fits its printed maxCredits via mode: 'plan' (offline).
  {
    const [wave] = audio.querySounds({ family: 'waves', material: 'pebbles', size: 'small', distance: 'near' });
    const liveBlock = blockByFirst(live.firstLine);
    const maxCredits = Number(liveBlock.code.match(/\bmaxCredits\s*:\s*([0-9_]+)/)[1].replaceAll('_', ''));
    const planClient = audio.createAudioClient({ mode: 'plan', dir: null, maxCredits, voices: {} });
    const planned = await planClient.sound(wave, { name: wave.key });
    assert.equal(planned.planned, true, 'mode: plan must return planned request');
    assert.ok(planned.estimate <= maxCredits, `planned estimate ${planned.estimate} exceeds maxCredits ${maxCredits}`);
  }

  // Prove one-turn late-event detection catches late unhandled rejections and timer console.error/warn.
  {
    const lateProbeEntries = [{
      name: 'LateProbe',
      firstLine: '// late-probe',
      run(code) { runSnippet(code, { scheduleLate: (fn) => setTimeout(fn, 0) }); return 'ok'; },
    }];
    runGuide("```js\n// late-probe\nPromise.reject(new Error('late-unhandled'));\nscheduleLate(() => console.error('late-timer-err'));\nscheduleLate(() => console.warn('late-timer-warn'));\n```\n", lateProbeEntries);
    const caught = await drainGuideTurn();
    assert.ok(caught.events.some((e) => e.kind === 'unhandledRejection'), 'expected late unhandledRejection to be caught');
    assert.ok(caught.events.some((e) => e.kind === 'late console.error'), 'expected late timer console.error to be caught');
    assert.ok(caught.events.some((e) => e.kind === 'late console.warn'), 'expected late timer console.warn to be caught');
  }

  console.log('\nIsolation & planted faults');
  console.log(`  [PASS] external access guards verified directly (${blockedCount} channels: fetch, WebSocket, http, https, net, dns, worker_threads, child_process)`);
  console.log(`  [PASS] cross-block top-level names disjoint (${declaredBy.size} unique declarations across ${readmeBlocks.length} blocks)`);
  console.log('  [PASS] one-turn late error/warning/rejection trap and live mode:plan credit ceiling verified');
  for (const p of proof.planted) {
    console.log(`  [${p.found ? 'PASS' : 'FAIL'}] ${p.name}: ${p.codes.join(', ')}`);
  }

  if (!proof.ok) {
    console.error('\nGUIDE TEST SUITE FAILED:');
    for (const v of proof.violations) console.error(`  - [${v.code}] ${v.message}`);
    process.exit(1);
  }
  console.log(
    `\nGUIDE TEST SUITE PASSED (${proof.checked.blocks} blocks: ${proof.ran} ran, ${proof.parsed} parsed; ${proof.planted.length}/${proof.planted.length} planted faults caught; ${blockedCount} isolation guards proven)`,
  );
}
