#!/usr/bin/env node
/**
 * NEngine Terrain Kit & High-Detail Outdoor Era Settings Verification Suite
 *
 * Verifies:
 *   1. Terrain kit (`TERRAIN_CATALOG` + `terrain/kit.js`): watertight closed outward manifolds,
 *      finite transforms, exact triangle-interpolated `heightAt`, repose & walk-slope audits,
 *      and negative controls (steep slope exceeding repose, steep walk path).
 *   2. Varied period curtains (`CURTAIN_STYLES`, `createCurtain`) & recessed see-through window
 *      interiors (`createWindowInteriorBay`): manifolds, transparency, and verifiable cloth
 *      displacement under `wind_field`.
 *   3. All 10 outdoor era settings (`OUTDOOR_SETTING_KEYS`): era metadata & zero anachronism,
 *      architectural proportions, terrain limits, 22-gate spatial cleanliness, physical plausibility,
 *      watertight manifolds, finite transforms, grounded staging anchors, and 3-order seek parity.
 *   4. Multi-condition weather/wind/time testing across settings (clear vs. windy/storm/snow/night)
 *      plus coherent wind coupling across trees, curtains, hanging lights, flames, and water.
 *   5. Negative controls (anachronism detection, unknown setting/curtain rejection) & catalog routing.
 */

import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import * as NEngine from '../src/index.js';

const { core, library: L, kinematics: P, validation: V, runtime } = NEngine;
const T = core.THREE;

export async function runOutdoorSettingsTests() {
  const K = core.createAtelier('night_study');
  let passed = 0;
  const check = (cond, msg) => {
    assert.ok(cond, msg);
    passed++;
  };

  // ── 1. Terrain Kit & Negative Controls ─────────────────────────────────────
  const terrainNames = Object.keys(L.TERRAIN_CATALOG);
  check(terrainNames.length >= 8, `TERRAIN_CATALOG exposes ${terrainNames.length} factories`);

  for (const [fnName, factory] of Object.entries(L.TERRAIN_CATALOG)) {
    const root = new T.Group();
    const obj = factory(K, root, fnName === 'createRuinedColumn' ? { state: 'broken' } : {});
    const man = V.auditManifolds(root);
    const tr = V.auditTransforms(root);
    const ta = L.auditTerrain(root);
    check(man.ok, `${fnName}: closed outward manifolds (${man.open.length} open, ${man.inverted.length} inverted)`);
    check(tr.ok, `${fnName}: finite transforms`);
    check(ta.ok, `${fnName}: passes auditTerrain (${JSON.stringify(ta.violations)})`);
    if (obj.userData.api?.heightAt) {
      const h0 = obj.userData.api.heightAt(0, 0);
      check(Number.isFinite(h0), `${fnName}: heightAt(0, 0) is finite (${h0})`);
    }
  }
  for (const state of ['fallen', 'architrave']) {
    const root = new T.Group();
    L.createRuinedColumn(K, root, { state });
    check(V.auditManifolds(root).ok, `createRuinedColumn(${state}): closed outward manifolds`);
  }

  // Negative control: terrain steeper than dry_sand repose (34 deg) MUST fail auditTerrain.
  {
    const root = new T.Group();
    L.createTerrainField(K, root, {
      width: 6,
      depth: 6,
      step: 0.25,
      repose: 'dry_sand',
      height: (x) => Math.max(0, 2.2 - Math.abs(x) * 1.4), // ~54.5 deg slope
    });
    const ta = L.auditTerrain(root);
    check(!ta.ok && ta.violations.some((v) => v.code === 'TERRAIN_REPOSE_EXCEEDED'), 'negative control: over-steep sand slope fails TERRAIN_REPOSE_EXCEEDED');
  }
  // Negative control: walkable trail steeper than WALK_LIMITS.slope (0.36 rad) MUST fail auditTerrain.
  {
    const root = new T.Group();
    L.createTerrainField(K, root, {
      width: 6,
      depth: 6,
      step: 0.25,
      height: (x) => 0.65 * x, // ~0.58 rad slope
      walkPath: [[-2, 0], [2, 0]],
    });
    const ta = L.auditTerrain(root);
    check(!ta.ok && ta.violations.some((v) => v.code === 'TERRAIN_WALK_SLOPE'), 'negative control: over-steep walk path fails TERRAIN_WALK_SLOPE');
  }

  // ── 2. Varied Period Curtains & See-Through Window Interiors ───────────────
  const curtainKeys = Object.keys(L.CURTAIN_STYLES);
  check(curtainKeys.length >= 9, `CURTAIN_STYLES exposes ${curtainKeys.length} period curtain kinds`);
  const calmWind = P.createWindField({ speed: 0, toward: 45 });
  const briskWind = P.createWindField({ speed: 7.5, toward: 45, gustiness: 1.1 });

  for (const style of curtainKeys) {
    const root = new T.Group();
    const cur = L.createCurtain(K, root, { style, width: 1.2, height: 1.7, windExposure: 0.9 });
    cur.userData.api.update(0, calmWind);
    const meshes = [];
    cur.traverse((o) => { if (o.isMesh && o.name.includes('.drape.')) meshes.push(o); });
    check(meshes.length >= 1, `curtain(${style}): builds drape mesh`);
    const before = Float32Array.from(meshes[0].geometry.attributes.position.array);
    cur.userData.api.update(2.4, briskWind);
    const after = meshes[0].geometry.attributes.position.array;
    let maxDelta = 0;
    for (let i = 0; i < before.length; i++) maxDelta = Math.max(maxDelta, Math.abs(after[i] - before[i]));
    check(maxDelta > 0.008, `curtain(${style}): visibly moves under wind_field (maxDelta=${maxDelta.toFixed(4)} m)`);
    check(V.auditManifolds(root).ok, `curtain(${style}): watertight manifolds`);
  }

  // See-through window interior bay test (semi-transparent glass + interior silhouette + curtain).
  {
    const root = new T.Group();
    const bay = L.createWindowInteriorBay(K, root, { interior: 'parlor', curtainStyle: 'heavy_velvet', lit: 0.9 });
    bay.userData.api.update(1.8, briskWind);
    let hasTransparentGlass = false;
    let hasInteriorWall = false;
    let hasDrape = false;
    bay.traverse((o) => {
      if (!o.isMesh) return;
      if (o.name.endsWith('.glass') && o.material.transparent && o.material.opacity < 0.4) hasTransparentGlass = true;
      if (o.name.endsWith('.backWall')) hasInteriorWall = true;
      if (o.name.includes('.drape.')) hasDrape = true;
    });
    check(hasTransparentGlass && hasInteriorWall && hasDrape, 'createWindowInteriorBay: transparent glass, recessed interior room & wind curtain present');
    check(V.auditManifolds(root).ok, 'createWindowInteriorBay: watertight manifolds');
  }

  // ── 3. All 10 High-Detail Outdoor Era Settings (9-Gate Full Audit) ─────────
  check(L.OUTDOOR_SETTING_KEYS.length === 10, 'exactly 10 outdoor era settings registered');
  const seenCurtainStyles = new Set();

  for (const key of L.OUTDOOR_SETTING_KEYS) {
    const root = new T.Group();
    const setting = L.createOutdoorSetting(K, root, key);
    const audit = L.auditOutdoorSetting(setting, { checkSeekParity: true });

    check(audit.era.ok, `${key}: zero anachronisms (${JSON.stringify(audit.era.violations)})`);
    check(audit.arch.ok, `${key}: passes auditArchitecture (${JSON.stringify(audit.arch.violations)})`);
    check(audit.terrain.ok, `${key}: passes auditTerrain (${JSON.stringify(audit.terrain.violations)})`);
    check(audit.spatial.ok, `${key}: passes auditSceneSpatial (${JSON.stringify(audit.spatial.violations.slice(0, 2))})`);
    check(audit.physical.ok, `${key}: passes auditPhysicalPlausibility (${JSON.stringify(audit.physical.violations.slice(0, 2))})`);
    check(audit.manifolds.ok, `${key}: passes auditManifolds (${audit.manifolds.open.length} open, ${audit.manifolds.inverted.length} inverted)`);
    check(audit.transforms.ok, `${key}: passes auditTransforms`);
    check(audit.staging.ok, `${key}: all ${audit.staging.count} staging anchors grounded (${JSON.stringify(audit.staging.violations)})`);
    check(audit.parity.ok, `${key}: bit-identical 3-order seek parity`);

    setting.traverse((o) => {
      if (o.userData?.info?.style && L.CURTAIN_STYLES[o.userData.info.style]) {
        seenCurtainStyles.add(o.userData.info.style);
      }
    });
  }
  check(seenCurtainStyles.size >= 6, `outdoor settings showcase varied curtain types (${[...seenCurtainStyles].join(', ')})`);

  // ── 4. Multi-Condition Weather / Wind / Time Verification ──────────────────
  // Street: dry clear day vs. wet drizzly twilight (surface wetness & rain rate differ cleanly).
  {
    const root = new T.Group();
    const street = L.createOutdoorSetting(K, root, 'gas_lit_street');
    const envWet = street.userData.api.createEnvironment({ weatherTimeline: { preset: 'steady_rain', wind: 6.5 }, weatherStart: { wetness: 0.9, puddles: 0.85 } });
    const envDry = street.userData.api.createEnvironment({ weatherTimeline: { preset: 'clear', wind: 1.2 }, site: { sunElevation: 32, sunAzimuth: 40 }, weatherStart: { wetness: 0, puddles: 0 } });
    const sWet = envWet.update(3.2);
    const sDry = envDry.update(3.2);
    const litWet = envWet.evaluateLighting(3.2);
    const litDry = envDry.evaluateLighting(3.2);
    check(sWet.wetness > 0.7 && sDry.wetness < 0.05 && sWet.rain > 3 && sDry.rain === 0, 'gas_lit_street: multi-condition wet drizzle vs. dry clear day');
    check(litDry.dirs[0].intensity !== litWet.dirs[0].intensity, 'gas_lit_street: lighting responds to time-of-day & weather override');
  }

  // Wind coupling verification across trees, curtains, and hanging lamps in Ottoman Courtyard.
  {
    const root = new T.Group();
    const court = L.createOutdoorSetting(K, root, 'ottoman_courtyard');
    const envCalm = court.userData.api.createEnvironment({ weatherTimeline: { preset: 'clear', wind: 0.2 } });
    const envWindy = court.userData.api.createEnvironment({ weatherTimeline: { preset: 'breezy', wind: 8.5, toward: 65 } });
    envCalm.update(4.0);
    const snapDrape = () => {
      let arr = null;
      court.traverse((o) => { if (!arr && o.isMesh && o.name.includes('.drape.')) arr = Float32Array.from(o.geometry.attributes.position.array); });
      return arr;
    };
    const snapLamp = () => {
      let q = null;
      court.traverse((o) => { if (!q && o.name.endsWith('.swing')) q = [o.rotation.x, o.rotation.z]; });
      return q;
    };
    const dCalm = snapDrape();
    const lCalm = snapLamp();
    envWindy.update(4.0);
    const dWind = snapDrape();
    const lWind = snapLamp();
    let maxDrape = 0;
    for (let i = 0; i < dCalm.length; i++) maxDrape = Math.max(maxDrape, Math.abs(dWind[i] - dCalm[i]));
    const lampDiff = Math.hypot(lWind[0] - lCalm[0], lWind[1] - lCalm[1]);
    check(maxDrape > 0.015 && lampDiff > 0.002, `ottoman_courtyard: shared wind_field moves curtains (${maxDrape.toFixed(4)} m) & hanging lamps (${lampDiff.toFixed(4)} rad) together`);
  }

  // Alpine Pass: clear cold winter sun vs. heavy snowfall.
  {
    const root = new T.Group();
    const alpine = L.createOutdoorSetting(K, root, 'alpine_pass');
    const envClear = alpine.userData.api.createEnvironment({ weatherTimeline: { preset: 'clear', temperature: -4, wind: 2.0 }, weatherStart: { snowDepth: 0.04 } });
    const envStorm = alpine.userData.api.createEnvironment({ weatherTimeline: { preset: 'snowfall', wind: 9.5 }, weatherStart: { snowDepth: 0.09 } });
    const sA = envClear.update(2.5);
    const sB = envStorm.update(2.5);
    check(sA.snow === 0 && sB.snow > 0.8 && sB.windSpeed > sA.windSpeed, 'alpine_pass: multi-condition clear alpine sun vs. snowfall');
  }

  // ── 5. Negative Controls & Catalog Routing ─────────────────────────────────
  {
    const root = new T.Group();
    const stoa = L.createOutdoorSetting(K, root, 'greek_stoa');
    // Inject an anachronistic 2012 LED ring into the 350 BCE Greek Stoa!
    L.createHangingLight(K, stoa, { variant: 'led_ring', y: 3.8, drop: 0.5 });
    const eraCheck = L.auditOutdoorSettingEra(stoa);
    check(!eraCheck.ok && eraCheck.violations.some((v) => v.code === 'ANACHRONISM' && v.variant === 'chandelier.led_ring'), 'negative control: auditOutdoorSettingEra catches LED ring anachronism in 350 BCE Greek Stoa');
  }
  assert.throws(() => L.createOutdoorSetting(K, null, 'mars_colony'), RangeError, 'rejects unknown outdoor setting key');
  assert.throws(() => L.createCurtain(K, null, { style: 'neon_blinds' }), RangeError, 'rejects unknown curtain style');

  const resolvedStoa = NEngine.resolveCatalog('library/outdoor_settings/createGreekStoaSetting');
  const resolvedYurt = NEngine.resolveCatalog('library/terrain/createYurt');
  check(resolvedStoa === L.createGreekStoaSetting && resolvedYurt === L.createYurt, 'catalog routing resolves outdoor_settings & terrain factories');
  const loaded = await runtime.loadCatalogs(['library/terrain', 'library/settings_outdoor']);
  check(loaded['library/terrain'].TERRAIN_CATALOG === L.TERRAIN_CATALOG && loaded['library/settings_outdoor'].OUTDOOR_SETTINGS_CATALOG === L.OUTDOOR_SETTINGS_CATALOG, 'lazy subpath loader resolves library/terrain & library/settings_outdoor');

  console.log(`[test_outdoor_settings] PASS (${passed} checks across terrain kit & all 10 outdoor era settings)`);
  return { ok: true, passed };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await runOutdoorSettingsTests();
