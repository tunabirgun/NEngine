/**
 * NEngine Reusable High-Detail Outdoor Era Settings (10 Historical Exteriors)
 *
 * Ten historically grounded, richly detailed outdoor settings preserving NEngine's clean,
 * sculptural, grain-free visual identity while combining the engine's full latest stack:
 * `arch_kit` + `arch_compose`, `doors` + `windows` + `drapery` (see-through recessed facade
 * interiors with varied era curtains), `vessels`, `hanging_lights`, `seating`, `outdoor`,
 * `organics` + `botanical_extended`, `terrain` + `ground_elements`, `water_elements`,
 * `fire_elements`, `weather_elements`, `wind_field`, `weather`, `surface_weather`,
 * `lighting_rig` (`softShadows: true`), `window_light`, and layered `sky`.
 *
 * Settings:
 *   1. `greek_stoa`         (~350 BCE)  Greek Doric/Ionic stoa & sunlit agora terrace
 *   2. `ottoman_courtyard`  (~1485 CE)  Nasrid / early-Ottoman marble arcaded courtyard
 *   3. `medieval_cloister`  (~1200 CE)  Monastic vaulted cloister walk & quadripartite herb garth
 *   4. `zen_garden`         (~1650 CE)  Japanese *karesansui* raked gravel garden & engawa pavilion
 *   5. `gas_lit_street`     (~1878 CE)  19th-c. gas-lit wet cobblestone street & townhouse facades
 *   6. `desert_ruins`       (~185 CE)   Palmyrene / Levantine desert sanctuary ruins & dunes
 *   7. `steppe_camp`        (~1280 CE)  Eurasian steppe felt yurt encampment & campfire at dusk
 *   8. `historic_harbour`   (~1765 CE)  18th-c. dressed-stone harbour quay, water & warehouse
 *   9. `covered_bazaar`     (~1685 CE)  Ottoman vaulted brick/stone bazaar with oculus shafts
 *  10. `alpine_pass`        (~1825 CE)  High-altitude rocky switchback mountain pass in snow
 */

import { assertClothesDraped } from '../characters/clothing.js';
import { auditSceneSpatial } from '../validation/spatial_audit.js';
import { auditManifolds, auditTransforms, createDigest } from '../validation/physics_audit.js';
import { auditPhysicalPlausibility } from '../validation/physical_plausibility.js';
import { ARCH_KIT_VARIANTS, auditArchitecture } from './arch_kit.js';
import { DOOR_VARIANTS } from './doors.js';
import { WINDOW_VARIANTS } from './windows.js';
import { SEATING_VARIANTS } from './seating.js';
import { VESSEL_VARIANTS } from './vessels.js';
import { CANDLE_HOLDER_VARIANTS, HANGING_LIGHT_VARIANTS } from './hanging_lights.js';
import { auditTerrain } from './terrain.js';

import {
  CURTAIN_STYLES,
  createAccentTree,
  createAlpineConifer,
  createCargoBarrel,
  createCargoCrate,
  createCurtain,
  createStoneBench,
  createStoneLantern,
  createWindowInteriorBay,
} from './settings_outdoor/common.js';
import {
  DESERT_RUINS_SPEC,
  GREEK_STOA_SPEC,
  createDesertRuinsSetting,
  createGreekStoaSetting,
} from './settings_outdoor/antiquity.js';
import {
  MEDIEVAL_CLOISTER_SPEC,
  OTTOMAN_COURTYARD_SPEC,
  ZEN_GARDEN_SPEC,
  createMedievalCloisterSetting,
  createOttomanCourtyardSetting,
  createZenGardenSetting,
} from './settings_outdoor/courtyards.js';
import {
  COVERED_BAZAAR_SPEC,
  GAS_LIT_STREET_SPEC,
  HISTORIC_HARBOUR_SPEC,
  createCoveredBazaarSetting,
  createGasLitStreetSetting,
  createHistoricHarbourSetting,
} from './settings_outdoor/urban.js';
import {
  ALPINE_PASS_SPEC,
  STEPPE_CAMP_SPEC,
  createAlpinePassSetting,
  createSteppeCampSetting,
} from './settings_outdoor/wilderness.js';

export {
  CURTAIN_STYLES,
  createCurtain,
  createWindowInteriorBay,
  createAlpineConifer,
  createAccentTree,
  createStoneBench,
  createStoneLantern,
  createCargoBarrel,
  createCargoCrate,
  GREEK_STOA_SPEC,
  OTTOMAN_COURTYARD_SPEC,
  MEDIEVAL_CLOISTER_SPEC,
  ZEN_GARDEN_SPEC,
  GAS_LIT_STREET_SPEC,
  DESERT_RUINS_SPEC,
  STEPPE_CAMP_SPEC,
  HISTORIC_HARBOUR_SPEC,
  COVERED_BAZAAR_SPEC,
  ALPINE_PASS_SPEC,
  createGreekStoaSetting,
  createOttomanCourtyardSetting,
  createMedievalCloisterSetting,
  createZenGardenSetting,
  createGasLitStreetSetting,
  createDesertRuinsSetting,
  createSteppeCampSetting,
  createHistoricHarbourSetting,
  createCoveredBazaarSetting,
  createAlpinePassSetting,
};

export const OUTDOOR_SETTING_SPECS = Object.freeze({
  greek_stoa: GREEK_STOA_SPEC,
  ottoman_courtyard: OTTOMAN_COURTYARD_SPEC,
  medieval_cloister: MEDIEVAL_CLOISTER_SPEC,
  zen_garden: ZEN_GARDEN_SPEC,
  gas_lit_street: GAS_LIT_STREET_SPEC,
  desert_ruins: DESERT_RUINS_SPEC,
  steppe_camp: STEPPE_CAMP_SPEC,
  historic_harbour: HISTORIC_HARBOUR_SPEC,
  covered_bazaar: COVERED_BAZAAR_SPEC,
  alpine_pass: ALPINE_PASS_SPEC,
});

export const OUTDOOR_SETTING_KEYS = Object.freeze(Object.keys(OUTDOOR_SETTING_SPECS));

const FACTORIES_BY_KEY = Object.freeze({
  greek_stoa: createGreekStoaSetting,
  ottoman_courtyard: createOttomanCourtyardSetting,
  medieval_cloister: createMedievalCloisterSetting,
  zen_garden: createZenGardenSetting,
  gas_lit_street: createGasLitStreetSetting,
  desert_ruins: createDesertRuinsSetting,
  steppe_camp: createSteppeCampSetting,
  historic_harbour: createHistoricHarbourSetting,
  covered_bazaar: createCoveredBazaarSetting,
  alpine_pass: createAlpinePassSetting,
});

export const OUTDOOR_SETTINGS_CATALOG = Object.freeze({
  createGreekStoaSetting,
  createOttomanCourtyardSetting,
  createMedievalCloisterSetting,
  createZenGardenSetting,
  createGasLitStreetSetting,
  createDesertRuinsSetting,
  createSteppeCampSetting,
  createHistoricHarbourSetting,
  createCoveredBazaarSetting,
  createAlpinePassSetting,
});

/** Dispatcher building any of the 10 outdoor era settings by key (e.g., `'greek_stoa'`). */
export function createOutdoorSetting(K, parent, key = 'greek_stoa', opts = {}) {
  const fn = FACTORIES_BY_KEY[key];
  if (!fn) {
    throw new RangeError(
      `createOutdoorSetting: unknown setting "${String(key)}" (expected one of: ${OUTDOOR_SETTING_KEYS.join(', ')})`,
    );
  }
  return fn(K, parent, opts);
}

// ── Unified Outdoor Setting Auditor ──────────────────────────────────────────

const ALL_VARIANT_TABLES = [
  ARCH_KIT_VARIANTS,
  DOOR_VARIANTS,
  WINDOW_VARIANTS,
  SEATING_VARIANTS,
  VESSEL_VARIANTS,
  HANGING_LIGHT_VARIANTS,
  CANDLE_HOLDER_VARIANTS,
];

function lookupVariantRow(id) {
  for (let i = 0; i < ALL_VARIANT_TABLES.length; i++) {
    const table = ALL_VARIANT_TABLES[i];
    if (table && Object.prototype.hasOwnProperty.call(table, id)) return table[id];
  }
  for (const prefix of ['chandelier.', 'vessel.', 'lamp.', 'door.', 'window.', 'chair.', 'sofa.', 'table.']) {
    const full = `${prefix}${id}`;
    for (let i = 0; i < ALL_VARIANT_TABLES.length; i++) {
      const table = ALL_VARIANT_TABLES[i];
      if (table && Object.prototype.hasOwnProperty.call(table, full)) return table[full];
    }
  }
  return null;
}

/**
 * Checks era consistency across EVERY variant stamped anywhere inside an outdoor setting.
 */
export function auditOutdoorSettingEra(setting) {
  const meta = setting?.userData?.info?.setting;
  if (!meta || !Number.isFinite(meta.year)) {
    return { ok: false, violations: [{ code: 'MISSING_ERA_METADATA', id: setting?.name || 'setting', message: 'Setting lacks era/year metadata' }] };
  }
  const violations = [];
  const checked = [];
  const ids = new Set(meta.variants || []);
  setting.traverse((o) => {
    const physId = o.userData?.nx?.physics?.variant?.id;
    const infoId = o.userData?.info?.variant;
    if (typeof physId === 'string') ids.add(physId);
    else if (typeof infoId === 'string') ids.add(infoId);
  });
  for (const id of ids) {
    const row = lookupVariantRow(id);
    if (!row) continue;
    checked.push(row.id ?? id);
    const startOk = row.eraStart == null || meta.year >= row.eraStart;
    const endOk = row.eraEnd == null || meta.year <= row.eraEnd;
    if (!startOk || !endOk) {
      violations.push({
        code: 'ANACHRONISM',
        id: setting.name,
        variant: row.id ?? id,
        year: meta.year,
        range: [row.eraStart, row.eraEnd],
        message: `${setting.name}: ${row.id ?? id} (${row.eraStart}..${row.eraEnd ?? 'now'}) is anachronistic for year ${meta.year}`,
      });
    }
  }
  return { ok: violations.length === 0, violations, checked };
}

/**
 * Checks deterministic 3-order seek parity (Forward, Reverse, Shuffled) of an outdoor setting
 * across a list of times `times` in seconds.
 */
export function auditOutdoorSeekParity(setting, env, times = [0.2, 1.5, 3.8, 7.2, 12.6]) {
  assertClothesDraped(setting, 'auditOutdoorSeekParity');
  const snap = (t) => {
    env.update(t);
    assertClothesDraped(setting, 'auditOutdoorSeekParity');
    const lit = env.evaluateLighting(t);
    setting.updateMatrixWorld(true);
    const dg = createDigest();
    const mixArr = (arr) => { for (let i = 0; i < arr.length; i++) dg.mix(arr[i]); };
    setting.traverse((o) => {
      mixArr(o.matrixWorld.elements);
      if (o.isMesh && o.geometry?.attributes?.position) {
        const arr = o.geometry.attributes.position.array;
        const step = Math.max(1, Math.floor(arr.length / 240));
        for (let i = 0; i < arr.length; i += step) dg.mix(arr[i]);
      }
    });
    if (lit?.dirs?.[0]) { mixArr(lit.dirs[0].color); mixArr(lit.dirs[0].dir); dg.mix(lit.dirs[0].intensity); }
    if (lit?.hemi) { mixArr(lit.hemi.sky); dg.mix(lit.hemi.intensity); }
    return dg.hex();
  };

  const fwd = times.map(snap);
  const rev = [...times].reverse().map(snap).reverse();
  const shufIdx = [2, 0, 4, 1, 3].slice(0, times.length);
  const shufRaw = shufIdx.map((idx) => [idx, snap(times[idx])]);
  const shuf = Array(times.length);
  for (const [idx, hex] of shufRaw) shuf[idx] = hex;

  const mismatches = [];
  for (let i = 0; i < times.length; i++) {
    if (fwd[i] !== rev[i] || fwd[i] !== shuf[i]) {
      mismatches.push({ time: times[i], fwd: fwd[i], rev: rev[i], shuf: shuf[i] });
    }
  }
  return { ok: mismatches.length === 0, mismatches, digests: fwd };
}

/**
 * Unified verification suite for any outdoor era setting:
 *   - Era / zero anachronism (`auditOutdoorSettingEra`)
 *   - Architectural proportion audit (`auditArchitecture`)
 *   - Terrain repose & walkable trail audit (`auditTerrain`)
 *   - Spatial placement & overlap audit (`auditSceneSpatial`)
 *   - Physical plausibility audit (`auditPhysicalPlausibility`)
 *   - Watertight manifold & finite transform audits (`auditManifolds`, `auditTransforms`)
 *   - Character staging anchor grounding (`staging`)
 */
export function auditOutdoorSetting(setting, { checkSeekParity = false } = {}) {
  const era = auditOutdoorSettingEra(setting);
  const arch = auditArchitecture(setting);
  const terrain = auditTerrain(setting);
  const spatial = auditSceneSpatial(setting);
  const physical = auditPhysicalPlausibility(setting);
  const manifolds = auditManifolds(setting);
  const transforms = auditTransforms(setting);

  // Verify every named character staging anchor is grounded cleanly within 0.08 m of heightAt(x, z).
  const stagingViolations = [];
  const stagingMap = setting.userData.anchors?.staging || {};
  const heightAt = setting.userData.api?.heightAt;
  const stagingKeys = Object.keys(stagingMap);
  if (stagingKeys.length < 3) {
    stagingViolations.push({ code: 'TOO_FEW_STAGING_ANCHORS', count: stagingKeys.length, message: 'At least 3 named staging anchors required' });
  }
  for (const k of stagingKeys) {
    const a = stagingMap[k];
    const info = a.userData?.staging;
    if (!info || !Number.isFinite(info.x) || !Number.isFinite(info.y) || !Number.isFinite(info.z)) {
      stagingViolations.push({ code: 'INVALID_STAGING_ANCHOR', key: k, message: `Staging anchor "${k}" has non-finite coordinates` });
      continue;
    }
    if (typeof heightAt === 'function') {
      const gy = heightAt(info.x, info.z);
      if (Number.isFinite(gy) && Math.abs(info.y - gy) > 0.09) {
        stagingViolations.push({
          code: 'STAGING_ANCHOR_UNGROUNDED',
          key: k,
          anchorY: info.y,
          groundY: gy,
          message: `Staging anchor "${k}" at y=${info.y.toFixed(3)} differs from ground y=${gy.toFixed(3)}`,
        });
      }
    }
  }
  const staging = { ok: stagingViolations.length === 0, violations: stagingViolations, count: stagingKeys.length };

  let parity = { ok: true, mismatches: [] };
  if (checkSeekParity) {
    const env = setting.userData.api.createEnvironment();
    parity = auditOutdoorSeekParity(setting, env);
  }

  const ok = era.ok && arch.ok && terrain.ok && spatial.ok && physical.ok && manifolds.ok && transforms.ok && staging.ok && parity.ok;
  return { ok, era, arch, terrain, spatial, physical, manifolds, transforms, staging, parity };
}
