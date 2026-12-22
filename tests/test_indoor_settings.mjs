#!/usr/bin/env node
/**
 * NEngine Reusable Indoor Era Settings Verification Suite
 *
 * Verifies all 10 indoor era settings (`roman_atrium`, `medieval_scriptorium`,
 * `gothic_nave_bay`, `renaissance_studiolo`, `ottoman_medrese`, `japanese_washitsu`,
 * `enlightenment_salon`, `line_shaft_factory`, `modernist_pavilion`, `computer_lab_1980s`):
 *   1. Catalog registry, top-level re-exports, metadata queries & unknown-key errors
 *   2. Plain-data contract (dressing, slots, lightingPresets, views, acoustics, staging, api)
 *   3. Multi-condition full audit sweep (default + alternate lighting preset + archival theme):
 *      architecture, shell/setting era, spatial, borders, collisions, physical plausibility,
 *      manifolds, transforms, operation, media interfaces, and lighting photometry/era
 *   4. Wind-field & weather coupling (drapery, chandeliers, flame draughts, blinds, mechanisms)
 *   5. Deterministic 3-order seek parity (Forward, Reverse, Shuffled 64-bit FNV-1a digest)
 *   6. Reserved slot filling (`fillSlot`) + negative error controls
 *   7. 1.72 m figure staging (walking `walkPath` + seating on declared seat anchors)
 *   8. Static batching (`bakeStaticGroup`) draw-call reduction & post-bake audit integrity
 *   9. Synthetic negative controls (anachronism, prop collision, figure wall intrusion)
 *
 * Run: node tests/test_indoor_settings.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as NEngine from '../src/index.js';
import { auditShellEra } from '../src/library/arch_compose.js';
import { auditOperation } from '../src/library/openings.js';
import { auditMediaInterfaces } from '../src/validation/media_interfaces.js';
import { auditLighting, auditEraConsistency } from '../src/validation/lighting_audit.js';
import { collectEmitters } from '../src/core/lighting.js';

const { core, library: L, validation: V, characters: M } = NEngine;
const T = core.THREE;

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const equal = (a, b, msg) => { assert.deepEqual(a, b, msg); passed++; };
const throws = (fn, pattern, msg) => { assert.throws(fn, pattern, msg); passed++; };
const tell = (r) => (r.violations || r.issues || []).slice(0, 3).map((v) => `${v.code || ''}: ${v.message || v.detail || v.id}`).join(' | ');

function meshCount(root) {
  let n = 0;
  root.traverse((o) => { if (o.isMesh) n++; });
  return n;
}

function sceneDigest(root) {
  const d = core.createDigest();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh) return;
    d.mixBytes(`${o.name}|${o.material?.name || ''}`);
    d.mixArray(o.matrixWorld.elements);
    if (o.geometry?.attributes?.position) d.mixArray(o.geometry.attributes.position.array);
  });
  return d.hex();
}

function runAllAudits(setting, presetName, t) {
  const info = setting.userData.info;
  const pspec = info.lightingPresets[presetName];
  const lr = setting.userData.api.createLighting(presetName);
  lr.update(t);
  setting.updateMatrixWorld(true);
  const state = lr.evaluate(t);

  const checks = [
    ['arch', L.auditArchitecture(setting)],
    ['shellEra', auditShellEra(setting)],
    ['settingEra', L.auditSettingEra(setting)],
    ['spatial', V.auditSceneSpatial(setting)],
    ['borders', V.auditPhysicalBorders(setting)],
    ['collisions', V.auditCollisions(setting)],
    ['plausibility', V.auditPhysicalPlausibility(setting)],
    ['manifolds', V.auditManifolds(setting)],
    ['transforms', V.auditTransforms(setting)],
    ['operation', auditOperation(setting)],
    ['media', auditMediaInterfaces(setting)],
    ['lighting', auditLighting({ root: setting, pool: lr.lighting.pool, year: pspec.year, allow: info.allow, state, t })],
  ];
  for (const [label, res] of checks) {
    const v = res.violations || res.issues || [];
    ok(res.ok !== false && v.length === 0, `${info.id} [${presetName} @ t=${t}] ${label}: ${tell(res)}`);
  }
}

// ── 1. Registry & Metadata Queries ───────────────────────────────────────────

function testRegistry() {
  equal(L.INDOOR_SETTINGS_KEYS.length, 10, 'exactly 10 indoor era settings are registered');
  for (const key of L.INDOOR_SETTINGS_KEYS) {
    const meta = L.INDOOR_SETTINGS_META[key];
    ok(meta && Number.isFinite(meta.year) && Array.isArray(meta.era) && meta.era.length === 2, `${key} has valid era metadata`);
    ok(typeof L.INDOOR_SETTINGS_CATALOG[meta.factory] === 'function', `${key} has catalog factory ${meta.factory}`);
    ok(typeof L[meta.factory] === 'function' && typeof NEngine.INDOOR_SETTINGS_CATALOG[meta.factory] === 'function', `${meta.factory} is exposed on library & top-level catalog`);
  }
  ok(L.queryIndoorSettings({ year: 60 }).some((m) => m.id === 'roman_atrium'), 'queryIndoorSettings finds roman_atrium in 60 AD');
  ok(L.queryIndoorSettings({ year: 1550 }).some((m) => m.id === 'renaissance_studiolo'), 'queryIndoorSettings finds renaissance_studiolo in 1550');
  ok(L.queryIndoorSettings({ culture: 'ottoman' }).some((m) => m.id === 'ottoman_medrese'), 'queryIndoorSettings filters by culture');
  ok(L.queryIndoorSettings({ style: 'high_tech' }).some((m) => m.id === 'computer_lab_1980s'), 'queryIndoorSettings filters by style');
  const K = core.createAtelier('night_study');
  throws(() => L.createIndoorSetting(K, new T.Group(), 'unknown_room'), /unknown setting/, 'unknown indoor setting throws');
}

// ── 2–5. Contract, Multi-Condition Audits, Wind Coupling & 3-Order Seek Parity

function testAllSettingsMultiCondition() {
  const seekTimes = [0, 0.75, 1.5, 2.8, 4.2];
  const orders = [
    seekTimes,
    [...seekTimes].reverse(),
    [2.8, 0, 4.2, 0.75, 1.5],
  ];

  for (const id of L.INDOOR_SETTINGS_KEYS) {
    // Condition 1: night_study theme, default lighting preset, t = 0
    const K1 = core.createAtelier('night_study');
    const root1 = new T.Group();
    const s1 = L.createIndoorSetting(K1, root1, id);
    const { info, anchors, api } = s1.userData;

    // Plain-data contract checks
    ok(info.id === id && typeof info.label === 'string' && info.label.length > 0, `${id}: id & label`);
    ok(info.setting?.space === 'indoor' && Number.isFinite(info.setting.year), `${id}: setting era metadata`);
    ok(Array.isArray(info.dressing?.placed) && info.dressing.placed.length >= 6, `${id}: dressing.placed (${info.dressing?.placed?.length})`);
    ok(Array.isArray(info.dressing?.slots) && info.dressing.slots.length >= 2, `${id}: dressing.slots (${info.dressing?.slots?.length})`);
    const presetNames = Object.keys(info.lightingPresets || {});
    ok(presetNames.length >= 2, `${id}: >= 2 lightingPresets (${presetNames.join(', ')})`);
    for (const pn of presetNames) {
      const p = info.lightingPresets[pn];
      ok(Number.isFinite(p.year) && p.softShadows === true && typeof p.hue === 'string', `${id}.${pn}: valid preset fields`);
    }
    ok(Array.isArray(info.views) && info.views.length >= 3, `${id}: >= 3 camera views`);
    ok(info.acoustics?.space === 'indoor' && info.acoustics.volume > 10 && info.acoustics.surfaces.length >= 3, `${id}: SI acoustics`);
    ok(info.staging?.seats?.length >= 1 && info.staging?.standing?.length >= 2 && info.walkPath?.length >= 2, `${id}: staging anchors & walkPath`);
    ok(Object.keys(anchors.staging?.seats || {}).length >= 1 && Object.keys(anchors.staging?.standing || {}).length >= 2, `${id}: anchor nodes`);
    for (const fn of ['setLighting', 'fillSlot', 'setTime', 'setWind', 'setWeather', 'createLighting']) {
      ok(typeof api[fn] === 'function', `${id}: api.${fn}`);
    }

    runAllAudits(s1, info.activeLighting, 0);

    // Condition 3: Wind-field & weather coupling reacts coherently to stronger gusts
    const digestCalm = sceneDigest(s1);
    const flameEmitters = collectEmitters(s1).filter(
      (e) => e.flicker && (e.flicker.class === 'candle' || e.flicker.class === 'oil' || e.flicker.class === 'hearth'),
    );
    s1.userData.api.setWind({ speed: 7.5, toward: 35, gustiness: 0.9, roughness: 'parkland', seed: 19 });
    s1.userData.api.setTime(2.1);
    const digestWindy = sceneDigest(s1);
    ok(digestCalm !== digestWindy, `${id}: wind/time evaluation updates dynamic scene elements`);
    if (flameEmitters.length > 0) {
      ok(flameEmitters.some((e) => e.flicker.draught > 0.01), `${id}: flame emitters receive room wind draught`);
    }

    // 3-order deterministic seek parity (Forward, Reverse, Shuffled)
    const perOrder = orders.map((seq) => {
      const map = new Map();
      for (const t of seq) {
        s1.userData.api.setTime(t);
        map.set(t, sceneDigest(s1));
      }
      return seekTimes.map((t) => map.get(t));
    });
    equal(perOrder[1], perOrder[0], `${id}: Reverse seek parity matches Forward`);
    equal(perOrder[2], perOrder[0], `${id}: Shuffled seek parity matches Forward`);

    // Condition 2: archival_paper theme + alternate lighting preset @ t = 2.4
    const K2 = core.createAtelier('archival_paper');
    const root2 = new T.Group();
    const s2 = L.createIndoorSetting(K2, root2, id);
    const altPreset = presetNames.find((n) => n !== s2.userData.info.activeLighting) || presetNames[1];
    s2.userData.api.setLighting(altPreset);
    equal(s2.userData.info.activeLighting, altPreset, `${id}: setLighting switches activeLighting`);
    runAllAudits(s2, altPreset, 2.4);
  }
}

// ── 6. Reserved Slot Filling & Error Controls ────────────────────────────────

function testSlotsAndControls() {
  const K = core.createAtelier('night_study');
  const atrium = L.createRomanAtriumSetting(K, new T.Group());
  const vase = L.createVessel(K, null, { variant: 'bottle_iznik', height: 0.24, name: 'SlotVessel' });
  atrium.userData.api.fillSlot('lararium_left', vase);
  atrium.updateMatrixWorld(true);
  const sp = V.auditSceneSpatial(atrium);
  const co = V.auditCollisions(atrium);
  ok(sp.ok && co.ok, `fillSlot on roman_atrium.lararium_left stays audit-clean: ${tell(sp)} ${tell(co)}`);
  throws(() => atrium.userData.api.fillSlot('lararium_left', L.createVessel(K, null, { variant: 'bottle_studio', height: 0.2 })), /already filled/, 'filling an occupied slot throws');
  throws(() => atrium.userData.api.fillSlot('nonexistent_slot', vase), /unknown slot/, 'unknown slot throws');
  throws(() => atrium.userData.api.setLighting('nonexistent_preset'), /unknown preset/, 'unknown lighting preset throws');
  throws(() => atrium.userData.api.setTime(Number.NaN), /must be finite/, 'non-finite setTime throws');

  const washitsu = L.createJapaneseWashitsuSetting(K, new T.Group());
  const bud = L.createVessel(K, null, { variant: 'bud_vase_smaland', height: 0.16, name: 'TokonomaIncense' });
  washitsu.userData.api.fillSlot('tokonoma_incense', bud);
  washitsu.updateMatrixWorld(true);
  ok(V.auditSceneSpatial(washitsu).ok && V.auditCollisions(washitsu).ok, 'fillSlot on japanese_washitsu.tokonoma_incense stays audit-clean');
}

// ── 7. 1.72 m Character Staging (Walking & Seating) ──────────────────────────

function testCharacterStaging() {
  const K = core.createAtelier('night_study');
  for (const id of L.INDOOR_SETTINGS_KEYS) {
    const root = new T.Group();
    const setting = L.createIndoorSetting(K, root, id);
    const { info, anchors } = setting.userData;

    // 1.72 m figure walks the declared walkPath cleanly with grounded soles
    const ground = new T.Group();
    ground.name = `${id}.walkerGround`;
    setting.add(ground);
    const walker = M.createFigure(K, ground, { name: `${id}.Walker`, coat: 'jacket' });
    const walk = M.planWalk(walker, { waypoints: info.walkPath, startFrame: 0, endFrame: 240, speed: 0.95 });
    for (const f of [0, 80, 160, 240]) {
      walker.applyPose(walk.pose(f));
      root.updateMatrixWorld(true);
      const b = V.auditPhysicalBorders(root);
      const s = V.auditSceneSpatial(root);
      const c = V.auditCollisions(root);
      ok(b.ok && s.ok && c.ok, `${id} walker @ f=${f}: ${tell(b)} ${tell(s)} ${tell(c)}`);
      const soles = walker.state.feet.map((ft) => ft.soleY);
      ok(Math.min(...soles) > -0.005 && Math.min(...soles) < 0.005, `${id} walker sole meets floor @ f=${f} (${Math.min(...soles).toFixed(4)})`);
    }
    setting.remove(ground);

    // 1.72 m figure seats onto the first declared seat anchor via seatSpecOf + poseSitStand
    const seatKey = Object.keys(anchors.staging.seats)[0];
    const seatNode = anchors.staging.seats[seatKey];
    const sitter = M.createFigure(K, setting, { name: `${id}.Sitter`, coat: 'waistcoat' });
    const seatSpec = M.seatSpecOf(sitter, seatNode);
    const stance = L.stanceFor ? L.stanceFor(sitter, seatNode) : undefined;
    sitter.applyPose(M.poseSitStand(sitter, { seat: seatSpec, u: 0, ...(stance !== undefined ? { footForward: stance } : {}) }));
    root.updateMatrixWorld(true);
    ok(V.auditTransforms(sitter.root).ok, `${id} seated figure on "${seatKey}" has finite transforms`);
    setting.remove(sitter.root);
  }
}

// ── 8. Static Batching Draw-Call Reduction ───────────────────────────────────

function testStaticBatching() {
  const K = core.createAtelier('night_study');
  const stats = [];
  for (const id of L.INDOOR_SETTINGS_KEYS) {
    const root = new T.Group();
    const s = L.createIndoorSetting(K, root, id);
    const before = meshCount(root);
    K.applyShadowDefaults(root);
    K.bakeStaticGroup(root);
    const after = meshCount(root);
    ok(after < before * 0.65, `${id}: bakeStaticGroup reduced meshes ${before} -> ${after}`);
    const m = V.auditManifolds(root);
    const sp = V.auditSceneSpatial(root);
    const bd = V.auditPhysicalBorders(root);
    ok(m.ok && sp.ok && bd.ok, `${id} keeps manifolds/spatial/borders after bake: ${tell(sp)} ${tell(bd)}`);
    stats.push(`${id} ${before}->${after}`);
  }
  return stats;
}

// ── 9. Synthetic Negative Controls ───────────────────────────────────────────

function testNegativeControls() {
  const K = core.createAtelier('night_study');

  // Control A: 1910 enamel electric pendant injected into 1420 AD medieval scriptorium
  {
    const root = new T.Group();
    const s = L.createMedievalScriptoriumSetting(K, root);
    L.hangFixture(K, s, { variant: 'enamel_pendant', x: 0.9, z: 0.4, ceilingY: 3.6, over: 'walkway', drop: 1.4 });
    s.updateMatrixWorld(true);
    const era = L.auditSettingEra(s);
    ok(!era.ok && era.violations.some((v) => v.code === 'ERA_MISMATCH'), 'negative control: 1910 electric pendant in 1420 scriptorium caught by auditSettingEra');
    const lightEra = auditEraConsistency(s, { year: 1420, allow: s.userData.info.allow });
    ok(!lightEra.ok && lightEra.violations.some((v) => v.code === 'ANACHRONISTIC_SOURCE'), 'negative control: tungsten source in 1420 caught by auditEraConsistency');
  }

  // Control B: overlapping furniture & floating prop caught by auditCollisions / auditSceneSpatial
  {
    const root = new T.Group();
    const s = L.createRomanAtriumSetting(K, root);
    const badChair = L.createIronCurule(K, s, { x: 2.22, z: 0.0, name: 'BadOverlapChair' });
    badChair.updateMatrixWorld(true);
    const floating = L.createVessel(K, s, { variant: 'bottle_iznik', height: 0.24, x: 0.2, y: 1.5, z: 1.8, name: 'FloatingVessel' });
    floating.updateMatrixWorld(true);
    s.updateMatrixWorld(true);
    const coll = V.auditCollisions(s);
    const sp = V.auditSceneSpatial(s);
    ok(!coll.ok, 'negative control: curule chair overlapping romanCouch is caught by auditCollisions');
    ok(!sp.ok, 'negative control: floating vessel at y=1.5 is caught by auditSceneSpatial');
  }

  // Control C: figure placed inside a solid masonry wall
  {
    const root = new T.Group();
    const s = L.createEnlightenmentSalonSetting(K, root);
    const fig = M.createFigure(K, s, { name: 'WallIntruder' });
    fig.applyPose(fig.restPose({ x: 2.2, z: -s.userData.info.depth / 2 - 0.02, yaw: 0 }));
    root.updateMatrixWorld(true);
    const borders = V.auditPhysicalBorders(root);
    ok(!borders.ok, 'negative control: figure inside salon back wall is caught by auditPhysicalBorders');
  }
}

export async function runIndoorSettingsTests() {
  passed = 0;
  testRegistry();
  testAllSettingsMultiCondition();
  testSlotsAndControls();
  testCharacterStaging();
  const batchStats = testStaticBatching();
  testNegativeControls();
  console.log(`Indoor era settings passed (${passed} checks across 10 eras; batching: ${batchStats.join(', ')}).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runIndoorSettingsTests();
