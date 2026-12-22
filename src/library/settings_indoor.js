/**
 * NEngine Reusable High-Detail Indoor Era Settings Catalog (1:1 Metres, Y-up)
 *
 * Ten historically grounded, richly detailed indoor settings spanning 60 AD to 1985 AD,
 * composed through `composeShell()` + `arch_kit` and dressed with NEngine's operable doors
 * and windows (`fitOpening`), stained glass light projections (`createGlassLight`), wind-swaying
 * drapery (`createDrape`), historical seating & tables, museum-measured vessels & stem
 * arrangements, era-accurate hanging lights with compound-pendulum swing & candle holders,
 * written media, screens & devices, dispersion water, flickering hearth/brazier fires,
 * overhead power mechanisms, and dust/vapor atmospheres.
 *
 * Every factory `(K, parent, opts)` returns a composed shell carrying:
 *   userData.info.dressing         `{ placed: [{ id, family, variant }], slots: [...] }`
 *   userData.info.lightingPresets  `{ <name>: <createPhysicalLighting-compatible spec> }`
 *   userData.info.views            `[{ id, target, halfHeight, azimuth, elevation }]`
 *   userData.info.acoustics        `{ space: 'indoor', volume, surfaces, openings, typicalSources }`
 *   userData.info.staging          `{ seats, standing, walkPath }`
 *   userData.api.setLighting(name)
 *   userData.api.fillSlot(id, object)
 *   userData.api.setTime(t, opts)
 *   userData.api.setWind(windField)
 *   userData.api.setWeather(weather)
 *   userData.api.createLighting(name, opts)
 */

import {
  createRomanAtriumSetting,
  createMedievalScriptoriumSetting,
  createGothicNaveBaySetting,
} from './indoor/ancient_medieval.js';
import {
  createRenaissanceStudioloSetting,
  createOttomanMedreseSetting,
  createJapaneseWashitsuSetting,
} from './indoor/early_modern.js';
import {
  createEnlightenmentSalonSetting,
  createLineShaftFactorySetting,
  createModernistPavilionSetting,
  createComputerLab1980sSetting,
} from './indoor/industrial_modern.js';
import { ALL_VARIANT_ROWS, resolveVariantRow, auditSettingEra } from './indoor/common.js';

export {
  createRomanAtriumSetting,
  createMedievalScriptoriumSetting,
  createGothicNaveBaySetting,
  createRenaissanceStudioloSetting,
  createOttomanMedreseSetting,
  createJapaneseWashitsuSetting,
  createEnlightenmentSalonSetting,
  createLineShaftFactorySetting,
  createModernistPavilionSetting,
  createComputerLab1980sSetting,
  ALL_VARIANT_ROWS,
  resolveVariantRow,
  auditSettingEra,
};

/** Frozen factory catalog registered with NEngine catalog routing (`library/indoor_settings/*`). */
export const INDOOR_SETTINGS_CATALOG = Object.freeze({
  createRomanAtriumSetting,
  createMedievalScriptoriumSetting,
  createGothicNaveBaySetting,
  createRenaissanceStudioloSetting,
  createOttomanMedreseSetting,
  createJapaneseWashitsuSetting,
  createEnlightenmentSalonSetting,
  createLineShaftFactorySetting,
  createModernistPavilionSetting,
  createComputerLab1980sSetting,
});

/** Ordered setting identifiers paired with era metadata and factory names. */
export const INDOOR_SETTINGS_META = Object.freeze({
  roman_atrium: Object.freeze({
    id: 'roman_atrium',
    label: 'Roman Atrium (Domus)',
    factory: 'createRomanAtriumSetting',
    era: Object.freeze([-100, 200]),
    year: 60,
    culture: Object.freeze(['roman']),
    style: 'tuscan',
    space: 'indoor',
  }),
  medieval_scriptorium: Object.freeze({
    id: 'medieval_scriptorium',
    label: 'Medieval Monastic Scriptorium',
    factory: 'createMedievalScriptoriumSetting',
    era: Object.freeze([1300, 1480]),
    year: 1420,
    culture: Object.freeze(['western_european']),
    style: 'gothic',
    space: 'indoor',
  }),
  gothic_nave_bay: Object.freeze({
    id: 'gothic_nave_bay',
    label: 'Gothic Cathedral Nave Bay',
    factory: 'createGothicNaveBaySetting',
    era: Object.freeze([1300, 1500]),
    year: 1440,
    culture: Object.freeze(['western_european']),
    style: 'gothic',
    space: 'indoor',
  }),
  renaissance_studiolo: Object.freeze({
    id: 'renaissance_studiolo',
    label: 'Renaissance Studiolo',
    factory: 'createRenaissanceStudioloSetting',
    era: Object.freeze([1480, 1560]),
    year: 1550,
    culture: Object.freeze(['italian']),
    style: 'renaissance',
    space: 'indoor',
  }),
  ottoman_medrese: Object.freeze({
    id: 'ottoman_medrese',
    label: 'Ottoman Medrese Cell & Arcade',
    factory: 'createOttomanMedreseSetting',
    era: Object.freeze([1530, 1700]),
    year: 1600,
    culture: Object.freeze(['ottoman', 'islamic']),
    style: 'ottoman',
    space: 'indoor',
  }),
  japanese_washitsu: Object.freeze({
    id: 'japanese_washitsu',
    label: 'Japanese Washitsu & Engawa',
    factory: 'createJapaneseWashitsuSetting',
    era: Object.freeze([1951, 2020]),
    year: 1965,
    culture: Object.freeze(['japanese']),
    style: 'shoin',
    space: 'indoor',
  }),
  enlightenment_salon: Object.freeze({
    id: 'enlightenment_salon',
    label: '18th-Century Enlightenment Salon',
    factory: 'createEnlightenmentSalonSetting',
    era: Object.freeze([1760, 1800]),
    year: 1780,
    culture: Object.freeze(['french', 'western_european']),
    style: 'rococo',
    space: 'indoor',
  }),
  line_shaft_factory: Object.freeze({
    id: 'line_shaft_factory',
    label: 'Line-Shaft Factory Floor',
    factory: 'createLineShaftFactorySetting',
    era: Object.freeze([1890, 1915]),
    year: 1910,
    culture: Object.freeze(['british', 'american']),
    style: 'industrial',
    space: 'indoor',
  }),
  modernist_pavilion: Object.freeze({
    id: 'modernist_pavilion',
    label: 'Mid-Century Modernist Pavilion',
    factory: 'createModernistPavilionSetting',
    era: Object.freeze([1958, 1972]),
    year: 1962,
    culture: Object.freeze(['american', 'international']),
    style: 'mid_century',
    space: 'indoor',
  }),
  computer_lab_1980s: Object.freeze({
    id: 'computer_lab_1980s',
    label: '1980s Computer Lab',
    factory: 'createComputerLab1980sSetting',
    era: Object.freeze([1983, 1989]),
    year: 1985,
    culture: Object.freeze(['american', 'international']),
    style: 'high_tech',
    space: 'indoor',
  }),
});

/** Canonical ordered list of all 10 indoor era setting ids. */
export const INDOOR_SETTINGS_KEYS = Object.freeze(Object.keys(INDOOR_SETTINGS_META));

/** Builds any indoor era setting by its canonical id (e.g. `'roman_atrium'`). */
export function createIndoorSetting(K, parent, id, opts = {}) {
  const row = INDOOR_SETTINGS_META[id];
  if (!row) {
    throw new RangeError(
      `createIndoorSetting: unknown setting "${String(id)}" (expected ${INDOOR_SETTINGS_KEYS.join(', ')})`,
    );
  }
  return INDOOR_SETTINGS_CATALOG[row.factory](K, parent, opts);
}

/** Filters `INDOOR_SETTINGS_META` by `year`, `culture`, or `style`. */
export function queryIndoorSettings({ year = null, culture = null, style = null } = {}) {
  return Object.values(INDOOR_SETTINGS_META).filter((row) => {
    if (year !== null && (year < row.era[0] || (row.era[1] !== null && year > row.era[1]))) return false;
    if (culture !== null && !row.culture.includes(culture)) return false;
    if (style !== null && row.style !== style) return false;
    return true;
  });
}
