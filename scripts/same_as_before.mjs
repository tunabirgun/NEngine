#!/usr/bin/env node
/**
 * NEngine Exact Scene & Catalogue Comparison Ruler
 *
 * Unrounded, bit-exact SHA-256 digests of everything a scene hands to the
 * renderer across all showcase demos (every world, forward and shuffled) and
 * all library catalogue factories. For refactoring invariance ("nothing changed
 * by even one bit") only, never for visual equivalence.
 *
 * Usage:
 *   node scripts/same_as_before.mjs --prove
 *   node scripts/same_as_before.mjs --save baseline.json [--frames 12]
 *   node scripts/same_as_before.mjs --compare baseline.json [--frames 12]
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { assertClothesDraped } from '../src/characters/clothing.js';
import { proveAudit, withChecked } from '../src/validation/proof.js';

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(__filename), '..');
const SKIP = new Set(['uuid', 'id', 'name', 'version', 'userData', 'needsUpdate', '_listeners', 'parent', 'children']);

/** Streaming, unrounded SHA-256 digest of all visual scene state handed to the renderer. */
export function createExactDigest({ seenTex = new Map() } = {}) {
  const h = createHash('sha256');
  const f = new Float64Array(16);
  let numbers = 0, objects = 0, frames = 0;

  const nums = (a) => {
    const t = a.length <= 16 ? f.subarray(0, a.length) : new Float64Array(a.length);
    for (let i = 0; i < a.length; i++) t[i] = a[i];
    h.update(new Uint8Array(t.buffer, t.byteOffset, t.byteLength));
    numbers += a.length;
  };
  const raw = (a) => { h.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)); numbers += a.length; };
  const text = (s) => h.update(`${String(s)}\0`);

  function texture(t) {
    const cached = seenTex.get(t);
    if (!cached || cached.version !== t.version) {
      const g = createHash('sha256');
      const d = t.image?.data;
      if (d && ArrayBuffer.isView(d)) g.update(new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
      g.update([t.image?.width, t.image?.height, t.format, t.type, t.wrapS, t.wrapT, t.magFilter, t.minFilter, t.colorSpace, t.anisotropy, t.flipY, t.generateMipmaps].join(','));
      seenTex.set(t, { version: t.version, hash: g.digest('hex') });
    }
    text(seenTex.get(t).hash);
    nums([t.offset?.x ?? 0, t.offset?.y ?? 0, t.repeat?.x ?? 1, t.repeat?.y ?? 1, t.center?.x ?? 0, t.center?.y ?? 0, t.rotation ?? 0]);
  }

  function value(v, depth = 0) {
    if (v == null || typeof v === 'string' || typeof v === 'boolean') text(v);
    else if (typeof v === 'number') nums([v]);
    else if (typeof v === 'function') text(v.toString());
    else if (typeof v !== 'object') text(String(v));
    else if (v.isTexture) texture(v);
    else if (ArrayBuffer.isView(v)) raw(v);
    else if (typeof v.toArray === 'function' && !v.isObject3D) nums(v.toArray());
    else if (v.isObject3D || v.isRenderTarget || depth > 4) text(v.type ?? 'object');
    else if (Array.isArray(v)) { text(v.length); for (let i = 0; i < v.length; i++) value(v[i], depth + 1); }
    else for (const k of Object.keys(v).sort()) if (!SKIP.has(k)) { text(k); value(v[k], depth + 1); }
  }

  const hashAttr = (attr) => {
    nums([attr.count ?? 0, attr.itemSize ?? 0, attr.normalized ? 1 : 0]);
    const arr = attr.array ?? attr.data?.array;
    if (arr && ArrayBuffer.isView(arr)) raw(arr);
  };

  function object(o) {
    objects++;
    text(o.type);
    nums(o.matrixWorld.elements);
    value([o.castShadow, o.receiveShadow, o.renderOrder, o.layers?.mask ?? 1, o.frustumCulled]);

    if (o.geometry) {
      const g = o.geometry;
      for (const k of Object.keys(g.attributes).sort()) { text(k); hashAttr(g.attributes[k]); }
      if (g.index) { text('index'); hashAttr(g.index); }
      if (g.morphAttributes && typeof g.morphAttributes === 'object') {
        const mKeys = Object.keys(g.morphAttributes).sort();
        if (mKeys.length > 0) {
          text('morph'); value(Boolean(g.morphTargetsRelative));
          for (const k of mKeys) {
            text(k);
            const list = g.morphAttributes[k];
            if (Array.isArray(list)) { text(list.length); for (const attr of list) hashAttr(attr); }
          }
        }
      }
      value([g.drawRange.start, g.drawRange.count === Infinity ? -1 : g.drawRange.count, g.groups]);
    }
    if (o.instanceMatrix) {
      raw(o.instanceMatrix.array);
      nums([o.count]);
      if (o.instanceColor) raw(o.instanceColor.array);
    }
    if (o.morphTargetInfluences) nums(o.morphTargetInfluences);
    if (o.material) {
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (!m) { text('null-mat'); continue; }
        value(m);
        if (typeof m.onBeforeCompile === 'function') text(m.onBeforeCompile.toString());
        if (typeof m.customProgramCacheKey === 'function') text(m.customProgramCacheKey());
      }
    }
    if (Object.hasOwn(o, 'onBeforeRender') && typeof o.onBeforeRender === 'function') text(o.onBeforeRender.toString());
    if (o.isLight) {
      value([o.color, o.intensity, o.distance, o.angle, o.penumbra, o.decay, o.groundColor, o.width, o.height, o.castShadow]);
      if (o.shadow) value([o.shadow.bias, o.shadow.normalBias, o.shadow.radius, o.shadow.mapSize]);
      if (o.target?.isObject3D) { o.target.updateWorldMatrix(true, false); nums(o.target.matrixWorld.elements); }
    }
  }

  return {
    frame(scene, camera) {
      assertClothesDraped(scene, 'same_as_before');
      scene.updateMatrixWorld(true);
      value([scene.background, scene.fog, scene.environment, scene.backgroundIntensity, scene.backgroundBlurriness, scene.environmentIntensity]);
      scene.traverseVisible(object);
      if (camera) {
        camera.updateWorldMatrix(true, false);
        nums(camera.matrixWorld.elements);
        nums(camera.projectionMatrix.elements);
      }
      frames++;
    },
    hex: () => h.copy().digest('hex'),
    get numbers() { return numbers; },
    get objects() { return objects; },
    get frames() { return frames; },
  };
}

/** Picks `perWorld` evenly spaced integer frames for every world in a director. */
export function worldFramesFor(director, perWorld = 12) {
  const worlds = Array.isArray(director.worlds) && director.worlds.length > 0 ? director.worlds : [{ name: 'scene' }];
  const timeline = Array.isArray(director.timeline) ? director.timeline : null;
  const total = Math.max(1, director.totalFrames ?? 1);
  return worlds.map((w) => {
    const segs = timeline ? timeline.filter((s) => s.world === w.name && s.end > s.start) : [{ start: 0, end: total }];
    const span = segs.reduce((sum, s) => sum + (s.end - s.start), 0);
    if (span <= 0) return { world: w.name, frames: [] };
    const atIndex = (idx) => {
      let rem = idx;
      for (const s of segs) { if (rem < s.end - s.start) return s.start + rem; rem -= s.end - s.start; }
      return segs[segs.length - 1].end - 1;
    };
    const k = Math.min(span, Math.max(1, perWorld));
    const set = new Set();
    for (let i = 0; i < k; i++) set.add(atIndex(k === 1 ? 0 : Math.floor((i * (span - 1)) / (k - 1))));
    return { world: w.name, frames: Array.from(set).sort((a, b) => a - b) };
  });
}

/** Deterministic seeded Fisher-Yates shuffle guaranteed to differ from ascending order when length > 1. */
export function shuffleFrames(frames, seed = 0x5eed1234) {
  const out = frames.slice();
  let x = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    const j = (x >>> 0) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  if (out.length > 1 && out.every((v, i) => v === frames[i])) out.reverse();
  return out;
}

export const listDemoFiles = (rootDir = REPO_ROOT) =>
  fs.readdirSync(path.join(rootDir, 'showcase')).filter((f) => f.endsWith('.js')).sort();

export async function digestDemo(demoFile, { rootDir = REPO_ROOT, framesPerWorld = 12, checkShuffled = true } = {}) {
  const mod = await import(pathToFileURL(path.join(rootDir, 'showcase', demoFile)).href);
  const tWall0 = performance.now(), tCpu0 = process.cpuUsage();
  const built = await mod.createScene();
  const cpuBuild = process.cpuUsage(tCpu0), buildWallMs = performance.now() - tWall0;
  const buildCpuMs = (cpuBuild.user + cpuBuild.system) / 1000;

  const director = built.director ?? built;
  const plans = worldFramesFor(director, framesPerWorld);
  const allFrames = Array.from(new Set(plans.flatMap((p) => p.frames))).sort((a, b) => a - b);

  const evalWall0 = performance.now(), fwdTex = new Map(), fwdHex = new Map();
  let numbers = 0, objects = 0;
  for (const f of allFrames) {
    director.evaluate(f);
    const d = createExactDigest({ seenTex: fwdTex });
    d.frame(director.scene, director.camera);
    fwdHex.set(f, d.hex());
    numbers += d.numbers; objects += d.objects;
  }

  const parityDiffs = [];
  if (checkShuffled && allFrames.length > 1) {
    const shufTex = new Map();
    for (const f of shuffleFrames(allFrames)) {
      director.evaluate(f);
      const d = createExactDigest({ seenTex: shufTex });
      d.frame(director.scene, director.camera);
      if (d.hex() !== fwdHex.get(f)) parityDiffs.push(f);
    }
  }
  const evalWallMs = performance.now() - evalWall0;

  const demoHash = createHash('sha256'), worlds = {};
  for (const p of plans) {
    const wh = createHash('sha256');
    wh.update(`${p.world}\0`);
    for (const f of p.frames) wh.update(`${f}:${fwdHex.get(f)}\0`);
    const hex = wh.digest('hex');
    worlds[p.world] = { hex, frames: p.frames };
    demoHash.update(`${p.world}:${hex}\0`);
  }
  return {
    file: demoFile, hex: demoHash.digest('hex'), worlds,
    parityOk: parityDiffs.length === 0, parityDiffs, frames: allFrames.length, numbers, objects,
    buildCpuMs: +buildCpuMs.toFixed(1), buildWallMs: +buildWallMs.toFixed(1), evalWallMs: +evalWallMs.toFixed(1),
  };
}

export async function digestCatalogue({ rootDir = REPO_ROOT, part = 0, parts = 1, only = null } = {}) {
  const N = await import(pathToFileURL(path.join(rootDir, 'src/index.js')).href);
  const T = N.core.THREE;
  const routes = N.listCatalogRoutes('library').filter((r) => typeof N.resolveCatalog(r) === 'function');
  let list = [...new Map(routes.map((r) => [N.resolveCatalog(r), r])).values()].sort();
  if (only) list = list.filter((r) => r.includes(only));

  const cam = new T.PerspectiveCamera(), whole = createHash('sha256'), factories = {}, skipped = [];
  let numbers = 0;
  const tWall0 = performance.now(), tCpu0 = process.cpuUsage();
  for (let i = part; i < list.length; i += parts) {
    const route = list[i];
    try {
      const K = N.core.createAtelier('night_study'), g = new T.Group();
      const res = N.resolveCatalog(route)(K, g, { name: 'x' });
      if (!g.children.length && res?.isObject3D) g.add(res);
      let drawn = 0;
      g.traverse((o) => { if (o.isMesh || o.isLine || o.isPoints) drawn++; });
      if (!drawn) { skipped.push(`${route} (nothing drawn)`); continue; }
      const d = createExactDigest();
      d.frame(g, cam);
      const hex = d.hex();
      factories[route] = hex;
      whole.update(`${route}:${hex}\0`);
      numbers += d.numbers;
    } catch (err) {
      skipped.push(`${route} (${err.message.slice(0, 80)})`);
    }
  }
  const cpu = process.cpuUsage(tCpu0);
  return {
    hex: whole.digest('hex'), built: Object.keys(factories).length, skipped, factories, numbers,
    wallMs: +(performance.now() - tWall0).toFixed(1), cpuMs: +((cpu.user + cpu.system) / 1000).toFixed(1),
  };
}

export function compareSnapshots(before, after) {
  const violations = [];
  let demos = 0, worlds = 0, frames = 0, factories = 0;

  if (before.demos && after.demos) {
    for (const file of new Set([...Object.keys(before.demos), ...Object.keys(after.demos)].sort())) {
      const a = before.demos[file], b = after.demos[file];
      if (!a || !b) { violations.push({ code: 'DEMO_MISSING', id: file, message: `${file} missing on ${!a ? 'before' : 'after'}` }); continue; }
      demos++; frames += b.frames ?? 0;
      if (!b.parityOk) violations.push({ code: 'SHUFFLE_PARITY', id: file, message: `${file}: shuffled order differed on frames ${b.parityDiffs.join(',')}` });
      for (const w of new Set([...Object.keys(a.worlds || {}), ...Object.keys(b.worlds || {})].sort())) {
        worlds++;
        if (a.worlds?.[w]?.hex !== b.worlds?.[w]?.hex) {
          violations.push({ code: 'WORLD_DIFF', id: `${file}:${w}`, message: `${file} world "${w}" changed (${a.worlds?.[w]?.hex?.slice(0, 16)} -> ${b.worlds?.[w]?.hex?.slice(0, 16)})` });
        }
      }
      if (a.hex !== b.hex && !violations.some((v) => v.id.startsWith(`${file}:`))) {
        violations.push({ code: 'DEMO_DIFF', id: file, message: `${file} digest changed (${a.hex.slice(0, 16)} -> ${b.hex.slice(0, 16)})` });
      }
    }
  }
  if (before.catalogue && after.catalogue) {
    const aFac = before.catalogue.factories || {}, bFac = after.catalogue.factories || {};
    for (const r of new Set([...Object.keys(aFac), ...Object.keys(bFac)].sort())) {
      if (!(r in aFac) || !(r in bFac)) { violations.push({ code: 'FACTORY_MISSING', id: r, message: `${r} missing on ${!(r in aFac) ? 'before' : 'after'}` }); continue; }
      factories++;
      if (aFac[r] !== bFac[r]) violations.push({ code: 'FACTORY_DIFF', id: r, message: `${r} changed (${aFac[r].slice(0, 16)} -> ${bFac[r].slice(0, 16)})` });
    }
  }

  const checked = {};
  if (before.demos || after.demos) Object.assign(checked, { demos, worlds, frames });
  if (before.catalogue || after.catalogue) checked.factories = factories;
  return withChecked({ ok: violations.length === 0, violations }, checked, { name: 'same_as_before' });
}

/** Proves via `proveAudit` that exact comparison catches a normal, shader line, 0.1 mm shift, and shadow switch. */
export async function proveExactComparison({ rootDir = REPO_ROOT } = {}) {
  const mod = await import(pathToFileURL(path.join(rootDir, 'showcase/talking_scene.js')).href);
  const { director } = await mod.createScene();
  const sampleFrames = [0, 211, 500];
  let wall = null;
  director.scene.traverse((o) => { if (!wall && o.name === 'Wall') wall = o; });
  if (!wall) throw new Error('proveExactComparison: Wall mesh not found in talking_scene.js');

  const measure = () => {
    const d = createExactDigest();
    for (const f of sampleFrames) { director.evaluate(f); d.frame(director.scene, director.camera); }
    return { hex: d.hex(), frames: d.frames, numbers: d.numbers, objects: d.objects };
  };
  const base = measure();
  const audit = () => {
    const cur = measure();
    const violations = cur.hex === base.hex ? [] : [{ code: 'EXACT_DIFF', id: 'talking_scene', message: `${base.hex.slice(0, 16)} -> ${cur.hex.slice(0, 16)}` }];
    return withChecked({ ok: violations.length === 0, violations, hex: cur.hex }, { frames: cur.frames, objects: cur.objects, numbers: cur.numbers }, { name: 'exactComparison' });
  };

  return proveAudit(audit, [
    { name: 'one normal perturbed', code: 'EXACT_DIFF', plant() { const n = wall.geometry.attributes.normal.array, prev = n[0]; n[0] = prev + 0.1; return () => { n[0] = prev; }; } },
    { name: 'one shader line changed', code: 'EXACT_DIFF', plant() { const prev = wall.material, copy = prev.clone(); copy.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace('}', 'gl_FragColor.r = 1.0; }'); }; wall.material = copy; return () => { wall.material = prev; }; } },
    { name: '0.1 mm position shift', code: 'EXACT_DIFF', plant() { const prev = wall.position.x; wall.position.x = prev + 0.0001; wall.updateMatrix(); return () => { wall.position.x = prev; wall.updateMatrix(); }; } },
    { name: 'shadow switch flipped', code: 'EXACT_DIFF', plant() { const prev = wall.castShadow; wall.castShadow = !prev; return () => { wall.castShadow = prev; }; } },
  ], { name: 'exactComparison' });
}

async function runCli() {
  const { values } = parseArgs({
    options: {
      save: { type: 'string' }, compare: { type: 'string' }, prove: { type: 'boolean', default: false },
      frames: { type: 'string', default: '12' }, 'demos-only': { type: 'boolean', default: false },
      'catalogue-only': { type: 'boolean', default: false }, 'no-shuffle': { type: 'boolean', default: false },
      only: { type: 'string' }, part: { type: 'string' }, root: { type: 'string' },
    },
  });
  const rootDir = values.root ? path.resolve(values.root) : REPO_ROOT;
  const framesPerWorld = Math.max(1, Number.parseInt(values.frames, 10) || 12);

  if (values.prove) {
    const r = await proveExactComparison({ rootDir });
    console.log(`[same_as_before] prove: ok=${r.ok} checked=${JSON.stringify(r.checked)} planted=${r.planted.map((p) => `${p.name}:${p.found ? 'caught' : 'MISSED'}`).join(', ')}`);
    process.exit(r.ok ? 0 : 1);
  }

  let part = 0, parts = 1;
  if (values.part) {
    const m = /^(\d+)\/(\d+)$/.exec(values.part);
    if (!m) throw new RangeError(`invalid --part "${values.part}" (expected i/n, 1-indexed)`);
    part = Number(m[1]) - 1; parts = Number(m[2]);
    if (part < 0 || part >= parts) throw new RangeError(`--part out of range: ${values.part}`);
  }

  const snap = { framesPerWorld, node: process.version };
  if (!values['catalogue-only']) {
    let demoFiles = listDemoFiles(rootDir);
    if (values.only) demoFiles = demoFiles.filter((f) => f.includes(values.only));
    demoFiles = demoFiles.filter((_, idx) => idx % parts === part);
    snap.demos = {};
    for (const file of demoFiles) {
      const rec = await digestDemo(file, { rootDir, framesPerWorld, checkShuffled: !values['no-shuffle'] });
      snap.demos[file] = rec;
      const wList = Object.entries(rec.worlds).map(([w, info]) => `${w}:${info.frames.length}f`).join(',');
      console.log(`${file.padEnd(22)} ${rec.hex.slice(0, 16)}  [${wList}] parity=${rec.parityOk ? 'ok' : 'FAIL'}  ${(rec.numbers / 1e6).toFixed(1)}M nums  build=${rec.buildCpuMs}ms  eval=${rec.evalWallMs}ms`);
    }
  }
  if (!values['demos-only']) {
    snap.catalogue = await digestCatalogue({ rootDir, part, parts, only: values.only || null });
    console.log(`catalogue              ${snap.catalogue.hex.slice(0, 16)}  ${snap.catalogue.built} factories, ${snap.catalogue.skipped.length} skipped, cpu=${snap.catalogue.cpuMs}ms, wall=${snap.catalogue.wallMs}ms`);
  }
  if (values.save) {
    fs.mkdirSync(path.dirname(path.resolve(values.save)), { recursive: true });
    fs.writeFileSync(path.resolve(values.save), `${JSON.stringify(snap, null, 2)}\n`);
    console.log(`[same_as_before] saved baseline to ${values.save}`);
  }
  if (values.compare) {
    const before = JSON.parse(fs.readFileSync(path.resolve(values.compare), 'utf8'));
    const report = compareSnapshots(before, snap);
    console.log(`[same_as_before] compare: ok=${report.ok} checked=${JSON.stringify(report.checked)}`);
    for (const v of report.violations) console.error(`  - [${v.code}] ${v.id}: ${v.message}`);
    process.exit(report.ok ? 0 : 1);
  }
  if (snap.demos && Object.values(snap.demos).some((d) => !d.parityOk)) process.exit(1);
}

const isMain = process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
if (isMain) runCli().catch((err) => { console.error(`[same_as_before] ERROR: ${err?.stack || err}`); process.exit(2); });
