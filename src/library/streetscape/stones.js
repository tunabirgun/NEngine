/**
 * NEngine Paving Stones
 *
 * A register of what streets are paved with. Each stone has its tones, how much single stones differ, its grain, and the
 * years and places it belongs to, so that a scene does not mend a street of 1890 with concrete blocks.
 */

import { rgb, mix, noise, fbm, clamp01 } from './raster.js';

/** Sources for periods. `assumed` marks a working assumption. */
export const STONE_SOURCES = Object.freeze({
  VLIST: 'van der Vlist, A. A., The development of concrete paving blocks in The Netherlands, https://www.sept.org/techpapers/72.pdf (rectangular block 1951, interlocking block 1952)',
  IRELAND2015: 'Department of Arts, Heritage and the Gaeltacht (2015), Paving: The Conservation of Historic Ground Surfaces (sizes of setts, kerbs and gutters)',
  ASSUMED: 'working assumption',
});

const GROUPS = Object.freeze(['natural', 'fired', 'cast']);
const row = (label, group, tones, vary, speck, grain, era, basis, more = {}) => ({ label, group, tones, vary, speck, grain, era, places: null, basis, figure: null, ...more });
const ALWAYS = [-3000, null];

// tones to pick from; vary: how much single stones differ; speck: contrast of the grain; grain: its height in metres
const stones = {
  granite: row('grey granite', 'natural', ['#A6A396', '#9B998E', '#B0AA99', '#8F8F88', '#A89F8C'], 15, 17, 0.0007, ALWAYS, 'ASSUMED'),
  warmGranite: row('yellow-grey granite', 'natural', ['#B3AC9A', '#A9A496', '#BDB4A0', '#A29C8D', '#B5A890'], 13, 15, 0.0007, ALWAYS, 'ASSUMED'),
  pinkGranite: row('pink granite', 'natural', ['#B78F82', '#A98074', '#C09A8A'], 9, 14, 0.0006, ALWAYS, 'ASSUMED'),
  basalt: row('basalt', 'natural', ['#6D6F70', '#646667', '#77787A', '#5C5F62', '#706C68'], 13, 9, 0.0006, ALWAYS, 'ASSUMED'),
  darkBasalt: row('dark basalt', 'natural', ['#52555A', '#4A4D51', '#5C5D5F'], 9, 8, 0.0006, ALWAYS, 'ASSUMED'),
  diorite: row('green-grey diorite', 'natural', ['#6E766E', '#646C65', '#7A8078', '#5E6560'], 10, 12, 0.0006, ALWAYS, 'IRELAND2015'),
  limestone: row('white limestone', 'natural', ['#E1DDD0', '#D7D2C4', '#E8E4D8'], 7, 5, 0.0004, ALWAYS, 'ASSUMED'),
  sandstone: row('sandstone', 'natural', ['#B59B76', '#AA8F6B', '#BFA784', '#A08A6C'], 11, 7, 0.0005, ALWAYS, 'ASSUMED'),
  slate: row('slate', 'natural', ['#4F565C', '#474D53', '#5A6066'], 8, 5, 0.0004, ALWAYS, 'ASSUMED'),
  marble: row('marble offcuts', 'natural', ['#D9D4C8', '#CFCBC1', '#DDD6C6', '#C3C2BD'], 7, 3, 0.0002, ALWAYS, 'ASSUMED', { figure: 'vein' }),
  brick: row('paving brick', 'fired', ['#84594C', '#7A5047', '#8E6353', '#735049', '#96705D'], 12, 8, 0.0006, ALWAYS, 'ASSUMED'),
  cementTile: row('leftover cement tiles', 'cast', ['#CFC5AF', '#96594A', '#C2BEB2', '#647680'], 5, 3, 0.0002, [1860, null], 'ASSUMED', { figure: 'tile' }),
  concrete: row('concrete', 'cast', ['#A29D90'], 5, 9, 0.0005, [1880, null], 'ASSUMED'),
  greyBlock: row('grey concrete block', 'cast', ['#8B8982', '#83817B', '#949188'], 9, 9, 0.0005, [1951, null], 'VLIST'),
  ochreBlock: row('ochre concrete block', 'cast', ['#A99A72', '#A0916A', '#B2A37C'], 9, 9, 0.0005, [1951, null], 'VLIST'),
  darkBlock: row('dark concrete block', 'cast', ['#5B5A59', '#646260', '#535354'], 7, 8, 0.0005, [1951, null], 'VLIST'),
  redBlock: row('red concrete block', 'cast', ['#8A5042', '#80493D', '#935948'], 10, 8, 0.0005, [1951, null], 'VLIST'),
  redSlab: row('red concrete slab', 'cast', ['#98604F', '#8F584A', '#A06A58'], 9, 7, 0.0004, [1950, null], 'IRELAND2015'),
};

const isYear = (v) => Number.isFinite(v);
const HEX = /^#[0-9a-f]{6}$/i;
function checked(key, spec) {
  const bad = (what) => { throw new RangeError(`registerStone: "${key}" ${what}`); };
  if (!spec || !GROUPS.includes(spec.group)) bad(`needs a group (${GROUPS.join(', ')})`);
  if (!Array.isArray(spec.tones) || !spec.tones.length || !spec.tones.every((t) => HEX.test(t))) bad('needs tones as #rrggbb');
  if (!Array.isArray(spec.era) || spec.era.length !== 2 || !isYear(spec.era[0]) || !(spec.era[1] === null || (isYear(spec.era[1]) && spec.era[1] > spec.era[0]))) bad('needs era: [first year, last year or null]');
  if (!(spec.places === null || (Array.isArray(spec.places) && spec.places.length && spec.places.every((p) => typeof p === 'string')))) bad('needs places: a list of names, or null for everywhere');
  if (![null, 'vein', 'tile'].includes(spec.figure ?? null)) bad('has an unknown figure');
  return { label: key, vary: 10, speck: 9, grain: 0.0005, figure: null, basis: 'ASSUMED', ...spec };
}

/**
 * Adds a stone: `{ label, group: 'natural' | 'fired' | 'cast', tones, vary, speck, grain, figure, era: [from, to], places, basis }`.
 * `places` names the regions or towns it was used in; scenes pass the same names as `place`.
 */
export function registerStone(key, spec) {
  if (Object.hasOwn(stones, key)) throw new RangeError(`registerStone: "${key}" exists already`);
  stones[key] = checked(key, spec);
  return key;
}
export function stoneSpec(key) {
  if (!Object.hasOwn(stones, key)) throw new RangeError(`stoneSpec: unknown stone "${key}" (expected ${Object.keys(stones).join(', ')})`);
  return stones[key];
}
/** Whether a stone was in use in a year and at a place; without either, that side is not asked. */
export function stoneBelongs(key, { year = null, place = null } = {}) {
  const s = stoneSpec(key);
  const inTime = year === null || (year >= s.era[0] && (s.era[1] === null || year <= s.era[1]));
  return { inTime, inPlace: place === null || s.places === null || s.places.includes(place) };
}
/** Keys of the stones that fit a year, a place and a group. */
export const stoneKeys = ({ year = null, place = null, group = null } = {}) => Object.keys(stones).filter((k) => {
  const { inTime, inPlace } = stoneBelongs(k, { year, place });
  return inTime && inPlace && (group === null || stones[k].group === group);
});

/**
 * Colour of a stone at a point. `q` is one stone: its `kind`, its middle `x`, `z` and two numbers from 0 to 1 of its own,
 * `h1` and `h2`. `vary` scales how much it differs from its neighbours.
 */
export function stoneTint(q, x, z, vary = 1) {
  const s = stoneSpec(q.kind);
  s.rgb ??= s.tones.map(rgb);
  const t = s.rgb[Math.min(s.rgb.length - 1, Math.floor(q.h1 * s.rgb.length))];
  const g = (noise(x * 150, z * 150, 3) - 0.5) * s.speck + (noise(x * 55, z * 55, 5) - 0.5) * s.speck * 0.6 + (q.h2 - 0.5) * 2 * s.vary * vary;
  let [r, h, b] = [t[0] + g, t[1] + g, t[2] + g * 0.95];
  if (s.figure === 'vein') {
    const a = 1.2 + q.h2 * 4;
    const w = Math.abs(Math.sin((x * Math.cos(a) + z * Math.sin(a)) * 17 + 3 * fbm(x * 9, z * 9, 7) + q.h1 * 9));
    const d = 30 * clamp01(1 - w / 0.17);
    [r, h, b] = [r - d, h - d, b - d * 0.85];
  }
  if (s.figure === 'tile') { // plain, speckled or with a drawn pattern
    const [u, v] = [Math.abs(x - q.x) / 0.1, Math.abs(z - q.z) / 0.1];
    const k = Math.floor(q.h2 * 3);
    if (k === 1 && noise(x * 95, z * 95, 9) > 0.7) [r, h, b] = [r - 46, h - 50, b - 50];
    if (k === 2 && (Math.abs(Math.hypot(u, v) - 0.62) < 0.13 || Math.abs(Math.hypot(1 - u, 1 - v) - 0.34) < 0.1 || u + v < 0.24)) [r, h, b] = [mix(r, 92, 0.75), mix(h, 70, 0.75), mix(b, 62, 0.75)];
  }
  return [r, h, b];
}
