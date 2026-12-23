/**
 * NEngine Sound Bridge: From Engine State to Sound Cues
 *
 * Reads plain data the engine already exports (settings, weather tracks, walk, stick, typing and
 * burn plans, water, fire and vessel info) and returns plain cues. It creates no scene objects and
 * needs no Three.js.
 *
 * A cue: `{ id, sound, file, level, start, duration, loop, position, offsetDb }`
 *   sound     key of `SOUND_CATALOG`            file      recording to play, from `pickTake`
 *   level     class of `levels.js`              offsetDb  change inside the class
 *   start     seconds                           position  metres, or null for beds
 *
 * Offsets that follow wind, rain, or effort are stated working rules, not measurements.
 */

import { getSound, pickTake, querySounds, soundFileKeys } from './sound_catalog.js';
import { levelClass } from './levels.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Moves a sound inside its class: the offset never leaves the class's typical range. */
function within(level, offsetDb) {
  const c = levelClass(level);
  return clamp(offsetDb, c.low - c.ref, c.high - c.ref);
}

/** Builds one cue. `index` chooses the recording, so repeated events do not repeat a file. */
export function makeCue(sound, start, { position = null, index = 0, seed = 1, offsetDb = 0, duration = null, id = null } = {}) {
  const s = getSound(sound);
  if (!Number.isFinite(start)) throw new RangeError(`makeCue: start must be a finite time in seconds (got ${String(start)})`);
  return Object.freeze({
    id: id ?? `${s.key}@${start.toFixed(3)}`, sound: s.key, file: pickTake(s.key, index, seed), level: s.level, start, duration: duration ?? s.seconds, loop: s.loop, position,
    offsetDb: within(s.level, offsetDb),
  });
}

const sorted = (cues) => cues.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

// ── Settings ────────────────────────────────────────────────────────────────

/** Catalog member for every tag the indoor settings list in `acoustics.typicalSources`. */
export const TYPICAL_SOURCES = Object.freeze({
  water_lap: 'water_drip_atrium_pool', footsteps_stone: 'steps_stone_leather_cobble', courtyard_ambience: 'open_place_cloister_garden', distant_street: 'street_sunny_lane',
  quill_scratch: 'writing_quill', parchment_turn: 'paper_parchment_turn', distant_cloister_bell: 'bell_cloister',
  choral_reverberation: 'crowd_chant_far', footsteps_echo: 'steps_stone_church', bronze_door_latch: 'door_bronze_latch', candle_air: 'room_nave_empty',
  quill_and_paper: 'writing_quill', book_pages: 'paper_page_turn', curtain_rustle: 'cloth_curtain_breeze', distant_piazza_bell: 'bell_church_distant',
  brazier_crackle: 'fire_brazier', courtyard_fountain: 'water_run_courtyard_fountain', manuscript_turn: 'paper_parchment_turn', wooden_lattice_creak: 'shutter_lattice',
  shoji_slide: 'door_shoji', garden_wind: 'wind_bamboo', tea_pour: 'pour_kettle_bowl', distant_cicada: 'insects_cicadas',
  hearth_crackle: 'fire_hearth', porcelain_clink: 'tea_cup_saucer', conversation_murmur: 'crowd_cafe_few', crystal_chime: 'drinkware_clink',
  belt_slap_rhythm: 'machine_line_shaft', shaft_bearing_hum: 'machine_line_shaft', steam_hiss: 'machine_steam', metal_bench_tools: 'metalwork_bench_tools',
  vinyl_jazz_soft: 'device_small_vinyl_jazz', glass_clink: 'drinkware_clink', garden_breeze: 'wind_leaves_courtyard', terrazzo_footsteps: 'steps_modern_terrazzo',
  cooling_fan_hum: 'machine_computer_room', crt_flyback_whine: 'machine_crt_monitor', mechanical_keystrokes: 'keyboard_terminal_1980s', tape_drive_chatter: 'machine_computer_room', fluorescent_ballast: 'machine_computer_room',
});

/** Beds and occasional sounds for the outdoor settings, which carry no acoustics data. */
export const OUTDOOR_SOUNDS = Object.freeze({
  greek_stoa: ['wind_breeze_light', 'insects_cicadas', 'steps_stone_leather_cobble'],
  ottoman_courtyard: ['water_run_courtyard_fountain', 'birds_town_pigeons_coo', 'steps_stone_leather_cobble'],
  medieval_cloister: ['open_place_cloister_garden', 'bell_cloister', 'steps_stone_leather_cobble'],
  zen_garden: ['wind_bamboo', 'water_run_bamboo_spout', 'steps_loose_gravel_boots'],
  gas_lit_street: ['street_gaslit_night', 'horse_walk_cobbles', 'steps_stone_wet_street'],
  desert_ruins: ['wind_desert_sand', 'rock_pebbles_slide'],
  steppe_camp: ['wind_steppe', 'fire_campfire', 'horse_walk_cobbles'],
  historic_harbour: ['waves_quay_lap', 'strain_rope_mooring', 'birds_town_gulls_harbour'],
  covered_bazaar: ['crowd_bazaar', 'metalwork_coppersmith', 'shutter_wood_open'],
  alpine_pass: ['wind_pass', 'steps_loose_snow', 'rock_pebbles_slide'],
});

/**
 * Sounds that suit a setting: `{ beds, events, unknown }` as catalog members. Takes an outdoor
 * setting key or indoor acoustics data (`userData.info.acoustics`).
 */
export function soundsForSetting(setting) {
  let keys;
  const unknown = [];
  if (typeof setting === 'string') {
    keys = OUTDOOR_SOUNDS[setting];
    if (!keys) throw new RangeError(`soundsForSetting: unknown outdoor setting "${setting}" (expected ${Object.keys(OUTDOOR_SOUNDS).join(', ')}, or indoor acoustics data)`);
  } else {
    if (!Array.isArray(setting?.typicalSources)) throw new RangeError('soundsForSetting: expected acoustics data with typicalSources');
    keys = setting.typicalSources.flatMap((tag) => {
      if (Object.hasOwn(TYPICAL_SOURCES, tag)) return [TYPICAL_SOURCES[tag]];
      unknown.push(tag);
      return [];
    });
  }
  const members = [...new Set(keys)].map(getSound);
  return { beds: members.filter((m) => m.loop), events: members.filter((m) => !m.loop), unknown };
}

// ── Weather, water, fire ────────────────────────────────────────────────────

/** Rain bed for a rate in mm/h, or null when it is dry. */
export function rainBed(rate, { indoors = false } = {}) {
  if (!(rate > 0.05)) return null;
  const key = indoors ? 'rain_window_indoor' : rate < 2.5 ? 'rain_cobbles_light' : rate < 15 ? 'rain_leaves' : 'rain_downpour';
  const base = indoors ? 5 : rate < 2.5 ? 1 : rate < 15 ? 5 : 40;
  // Ten times the rate raises the level by about 10 dB.
  return { sound: key, offsetDb: within(getSound(key).level, 10 * Math.log10(rate / base)) };
}

/** Wind bed for a speed in m/s, or null in still air. `cover` is what the wind moves through. */
export function windBed(speed, { cover = 'open', indoors = false } = {}) {
  if (!(speed > 0.5)) return null;
  const outside = { open: 'wind_steppe', street: 'wind_pass', pines: 'wind_pines', leaves: 'wind_leaves_courtyard', grass: 'wind_grass_dry', bamboo: 'wind_bamboo', sand: 'wind_desert_sand', snow: 'wind_winter_snow', rock: 'wind_pass' };
  if (!Object.hasOwn(outside, cover)) throw new RangeError(`windBed: unknown cover "${String(cover)}" (expected ${Object.keys(outside).join(', ')})`);
  const key = indoors ? (speed > 9 ? 'wind_indoors_storm' : 'wind_indoors_window_gap') : speed < 2 && cover === 'open' ? 'wind_breeze_light' : outside[cover];
  // Doubling the speed raises wind noise by about 15 dB; each class limits how far that goes.
  return { sound: key, offsetDb: within(getSound(key).level, 50 * Math.log10(speed / (indoors ? 7 : speed < 2 ? 1.5 : 5))) };
}

/** Thunder by distance in metres. */
export const thunderSound = (distance) => (distance < 1000 ? 'thunder_near' : distance < 4000 ? 'thunder_middle' : 'thunder_far');

/**
 * Cues from `exportWeatherTrack`: gusts, thunder, and fire pops at their times, and rain and wind
 * beds with their level over time (`curve`, `[seconds, offsetDb]`). `fires` gives the position of
 * each fire in the track.
 */
export function cuesFromWeather(track, { cover = 'open', indoors = false, fires = [], seed = track?.seed ?? 1 } = {}) {
  if (track?.schema !== 'nengine.weather-track/1') throw new RangeError('cuesFromWeather: expected a track from exportWeatherTrack');
  const { fps, start, end, states, events } = track;
  const t0 = start / fps;
  const cues = [];
  const count = {};
  const next = (k) => { count[k] = (count[k] ?? -1) + 1; return count[k]; };
  for (const e of events) {
    const at = e.time - t0;
    if (e.type === 'gust' && !indoors) cues.push(makeCue('gust_trees', Math.max(0, at - 2), { index: next('gust'), seed, offsetDb: 20 * Math.log10(Math.max(0.2, e.peakSpeed / 9)) }));
    else if (e.type === 'thunder') {
      const key = thunderSound(e.distance);
      const ref = { thunder_near: 600, thunder_middle: 2000, thunder_far: 7000 }[key];
      cues.push(makeCue(key, at, { index: next(key), seed, offsetDb: 20 * Math.log10(ref / Math.max(50, e.distance)) - (indoors ? 15 : 0) }));
    } else if (e.type === 'fire_pop') cues.push(makeCue('fire_event_pop', at, { index: next('pop'), seed, position: fires[e.fire] ?? null, offsetDb: 20 * Math.log10(e.strength / 0.6) }));
  }
  const beds = {};
  for (const s of states) {
    const t = s.frame / fps - t0;
    for (const bed of [rainBed(s.rain, { indoors }), windBed(s.windLocal ?? s.windSpeed, { cover, indoors })]) {
      if (bed) (beds[bed.sound] ??= []).push([Number(t.toFixed(3)), Number(bed.offsetDb.toFixed(2))]);
    }
  }
  for (const [key, curve] of Object.entries(beds)) {
    const from = curve[0][0];
    const loudest = Math.max(...curve.map((p) => p[1]));
    cues.push(Object.freeze({ ...makeCue(key, from, { offsetDb: loudest, duration: Math.max(1 / fps, curve.at(-1)[0] - from), seed }), curve: Object.freeze(curve) }));
  }
  return sorted(cues);
}

const CLASS_BY_WATER = Object.freeze({ open_water: 'waves_quay_lap', shore: 'waves_pebbles_small', river: 'water_run_brook', fountain_water: 'water_run_courtyard_fountain', drips: 'water_drip_eaves' });

/**
 * Bed for a water element's `userData.info` (`createOpenWater`, `createShore`, `createRiver`,
 * `createFountainWater`, `createDrips`). `bed` is 'sand' or 'pebbles' for a shore.
 */
export function waterBed(info, { bed = 'pebbles' } = {}) {
  if (!Object.hasOwn(CLASS_BY_WATER, info?.kind)) throw new RangeError(`waterBed: unknown water kind "${String(info?.kind)}" (expected ${Object.keys(CLASS_BY_WATER).join(', ')})`);
  let sound = CLASS_BY_WATER[info.kind], offsetDb = 0;
  if (info.kind === 'shore') {
    const large = info.runup > 4;
    sound = large ? 'waves_surf_heavy' : bed === 'sand' ? 'waves_sand_wash' : sound;
    offsetDb = 12 * Math.log10(Math.max(0.1, info.runup / (large ? 8 : 2)));
  } else if (info.kind === 'river') {
    if (info.width > 6) sound = 'water_run_river';
    offsetDb = 30 * Math.log10(Math.max(0.1, info.speed / 0.8));
  } else if (info.kind === 'open_water' && Number.isFinite(info.speed)) offsetDb = 30 * Math.log10(Math.max(0.1, info.speed / 4));
  return { sound, offsetDb: within(getSound(sound).level, offsetDb) };
}

const FIRE_BED = Object.freeze({ hearth: 'fire_hearth', campfire: 'fire_campfire', bonfire: 'fire_campfire', brazier: 'fire_brazier', torch: 'fire_campfire', stove: 'fire_stove' });

/** Bed for a fire by kind, louder with its heat release. */
export function fireBed(kind, { heatReleaseKw = 32 } = {}) {
  if (!Object.hasOwn(FIRE_BED, kind)) throw new RangeError(`fireBed: unknown fire "${String(kind)}" (expected ${Object.keys(FIRE_BED).join(', ')})`);
  return { sound: FIRE_BED[kind], offsetDb: within(getSound(FIRE_BED[kind]).level, 10 * Math.log10(Math.max(0.05, heatReleaseKw / 32))) };
}

/**
 * Sound of filling a vessel. `material` is a catalog material ('glass', 'clay', 'metal',
 * 'ceramic'), `hot` picks tea over water, and `fluid` 'wine' picks the wine glass.
 */
export function pourSound({ material = 'glass', capacity = 0.25, hot = false, fluid = 'water' } = {}) {
  if (fluid === 'wine') return getSound('pour_wine_glass');
  if (hot && material === 'glass') return getSound('pour_tea_glass');
  const size = capacity > 0.8 ? 'large' : capacity > 0.2 ? 'medium' : 'small';
  const all = querySounds({ family: 'pour' }).filter((m) => m.material === material);
  if (!all.length) throw new RangeError(`pourSound: no pour for material "${String(material)}" (expected glass, clay, metal, ceramic)`);
  return all.find((m) => m.size === size) ?? all[0];
}

/** Pitch of the air column left in a vessel being filled, Hz: a quarter wave with end correction. */
export function fillPitch({ height, radius, fill }) {
  if (!(height > 0) || !(radius > 0) || !(fill >= 0 && fill <= 1)) throw new RangeError('fillPitch: height and radius must be positive metres and fill within 0..1');
  return 343 / (4 * (height * (1 - fill) + 0.61 * radius));
}

// ── Bodies and hands ────────────────────────────────────────────────────────

const STEP_SOUND = Object.freeze({
  stone: 'steps_stone_leather_cobble', cobble: 'steps_stone_leather_cobble', marble: 'steps_stone_heels_marble', terrazzo: 'steps_modern_terrazzo', wood: 'steps_wood_leather_boards',
  gravel: 'steps_loose_gravel_boots', snow: 'steps_loose_snow', tatami: 'steps_soft_tatami', wet_stone: 'steps_stone_wet_street', asphalt: 'steps_modern_sneakers_asphalt',
});

const stepSound = (surface, caller) => {
  if (!Object.hasOwn(STEP_SOUND, surface)) {
    throw new RangeError(`${caller}: unknown surface "${String(surface)}" (expected ${Object.keys(STEP_SOUND).join(', ')})`);
  }
  return STEP_SOUND[surface];
};

// Small fixed step-to-step variation in dB, shared by `cuesFromWalk` and `cuesFromLandings`.
const stepVariationDb = (index, seed) => 1.5 * Math.sin(2.4 * index + seed);

function makeStepCue(sound, start, { position, id, index, seed, offsetDb, foot }) {
  const single = getSound(sound).takes > 1;
  return Object.freeze({
    ...makeCue(sound, start, { index, position, id, duration: 0.35, seed, offsetDb }),
    loop: false, slice: !single, variant: index, foot,
  });
}

/**
 * One cue per footfall of a `planWalk` plan. Most step clips hold several steps, so their cues carry
 * `slice: true`: a mixer cuts one step from the file and `variant` says which. Members recorded as
 * single steps rotate through their recordings instead. For stairs, work, turns or softer short
 * steps, use `readLandings` with `cuesFromLandings`.
 */
export function cuesFromWalk(plan, { fps = 60, surface = 'stone', seed = 1, effortDb = 0 } = {}) {
  if (!Array.isArray(plan?.windows) || !Array.isArray(plan?.footholds)) throw new RangeError('cuesFromWalk: expected a plan from planWalk');
  const sound = stepSound(surface, 'cuesFromWalk');
  return plan.windows.map(([, strike], i) => makeStepCue(sound, strike / fps, {
    index: i,
    position: [...plan.footholds[i].pos], id: `step.${i}`, seed,
    // Small fixed differences between steps, and a quieter last step.
    offsetDb: effortDb + stepVariationDb(i, seed) - (i >= plan.windows.length - 1 ? 3 : 0),
    foot: plan.footholds[i].foot,
  }));
}

// Downward sole speed in m/s at which a vertical impact reaches full stride strength (0 dB);
// calm steps/climbs sit at 0.00-0.38 m/s while fast stamps and jumps hit 1.8-4.0 m/s.
const FULL_SPEED_MPS = 1.5;
// Extra loudness above `FULL_SPEED_MPS` (2 dB per m/s, capped at +2 dB) so stamps and jumps stand
// out above walks and climbs while staying inside the level class ceiling.
const IMPACT_SLOPE_DB = 2;
const MAX_IMPACT_DB = 2;

/**
 * One cue per footfall from `readLandings()` or a planner's `landings` list (`{ t, foot, position, way }`;
 * `lift`, `speed`, and `who` may be omitted). Short steps land softer: with `speed` (downward sole
 * speed in m/s over the last 0.05 s), `share = min(1, max(way / full, speed / 1.5))` plus up to
 * `+2 dB` above `1.5 m/s` (still clamped to the level class); without `speed` (planner lists),
 * `share = min(1, max(way, lift) / full)`. Defaults `-7` dB and `0.5` m are working values from
 * listened mixes: 0 dB at a 0.5 m stride or 1.5 m/s impact, -4.2 dB at a 20 cm low step, -5.6 dB
 * at 10 cm. `surfaceAt(position)` picks the surface per step and wins over `surface`.
 *
 * Cue IDs are `${prefix}.${who}.${n}` starting at 0 per person in each call (default `prefix = 'step'`);
 * pass a distinct `prefix` or combine landings into one call when merging multiple calls into one mix.
 */
export function cuesFromLandings(landings, { surface = 'stone', surfaceAt = null, seed = 1, effortDb = 0, full = 0.5, softest = -7, prefix = 'step' } = {}) {
  const list = Array.isArray(landings) ? landings : landings?.landings;
  if (!Array.isArray(list)) throw new RangeError('cuesFromLandings: expected a landings list or an object with a landings list');
  if (surfaceAt != null && typeof surfaceAt !== 'function') throw new TypeError('cuesFromLandings: surfaceAt must be a function or null');
  if (!Number.isFinite(seed)) throw new RangeError(`cuesFromLandings: seed must be finite (got ${String(seed)})`);
  if (!Number.isFinite(effortDb)) throw new RangeError(`cuesFromLandings: effortDb must be finite (got ${String(effortDb)})`);
  if (!Number.isFinite(full) || !(full > 0)) throw new RangeError(`cuesFromLandings: full must be positive metres (got ${String(full)})`);
  if (!Number.isFinite(softest) || softest > 0) throw new RangeError(`cuesFromLandings: softest must be <= 0 dB (got ${String(softest)})`);
  if (typeof prefix !== 'string' || !prefix.trim().length) throw new RangeError('cuesFromLandings: prefix must be a non-empty string');
  const defaultSound = surfaceAt ? null : stepSound(surface, 'cuesFromLandings');

  const ordered = list.map((l, idx) => {
    if (!l || typeof l !== 'object') throw new RangeError(`cuesFromLandings: landing ${idx} must be an object`);
    if (!Number.isFinite(l.t)) throw new RangeError(`cuesFromLandings: landing ${idx} has invalid t (${String(l.t)})`);
    const way = l.way;
    const lift = l.lift ?? 0;
    const speed = l.speed == null ? null : l.speed;
    if (!Number.isFinite(way) || way < 0) throw new RangeError(`cuesFromLandings: landing ${idx} has invalid way (${String(way)})`);
    if (!Number.isFinite(lift) || lift < 0) throw new RangeError(`cuesFromLandings: landing ${idx} has invalid lift (${String(lift)})`);
    if (speed !== null && (!Number.isFinite(speed) || speed < 0)) {
      throw new RangeError(`cuesFromLandings: landing ${idx} has invalid speed (${String(l.speed)})`);
    }
    let pos = null;
    if (l.position != null) {
      if (!Array.isArray(l.position) || l.position.length < 3 || !l.position.slice(0, 3).every(Number.isFinite)) {
        throw new RangeError(`cuesFromLandings: landing ${idx} has invalid position`);
      }
      pos = [l.position[0], l.position[1], l.position[2]];
    }
    const who = l.who != null && String(l.who) !== '' ? String(l.who) : 'figure';
    return { t: l.t, foot: l.foot ?? null, pos, way, lift, speed, who, idx };
  }).sort((a, b) => a.t - b.t || a.idx - b.idx);

  const whoCount = Object.create(null);
  const soundCount = Object.create(null);
  const next = (map, key) => { map[key] = (map[key] ?? -1) + 1; return map[key]; };

  return ordered.map((l) => {
    const sound = surfaceAt ? stepSound(surfaceAt(l.pos ? [...l.pos] : null), 'cuesFromLandings') : defaultSound;
    const n = next(whoCount, l.who);
    const index = next(soundCount, sound);
    const share = l.speed == null
      ? Math.min(1, Math.max(l.way, l.lift) / full)
      : Math.min(1, Math.max(l.way / full, l.speed / FULL_SPEED_MPS));
    const impactDb = l.speed != null && l.speed > FULL_SPEED_MPS
      ? Math.min(MAX_IMPACT_DB, IMPACT_SLOPE_DB * (l.speed - FULL_SPEED_MPS))
      : 0;
    const strengthDb = softest * (1 - share) + impactDb;
    return makeStepCue(sound, l.t, {
      index,
      position: l.pos,
      id: `${prefix}.${l.who}.${n}`,
      seed,
      offsetDb: effortDb + strengthDb + stepVariationDb(index, seed),
      foot: l.foot,
    });
  });
}

/** One cue per plant of a stick walk (`planStickWalk`), beside the footfall cues. */
export function cuesFromStick(plan, { fps = plan?.fps ?? 60, floor = 'stone', seed = 1 } = {}) {
  if (!Array.isArray(plan?.plants)) throw new RangeError('cuesFromStick: expected a plan from planStickWalk');
  const key = { stone: 'cane_walk_stone', wood: 'cane_tap_wood', tile: 'cane_rubber_tile' }[floor];
  if (!key) throw new RangeError(`cuesFromStick: unknown floor "${String(floor)}" (expected stone, wood, tile)`);
  return plan.plants.filter((p) => Number.isFinite(p.from)).map((p, i) => Object.freeze({ ...makeCue(key, p.from / fps, { position: [...p.tip], id: `cane.${i}`, duration: 0.3, seed }), slice: true, variant: i }));
}

/** Key presses and carriage returns of a `planTyping` plan, at the bottom of each stroke. */
export function cuesFromTyping(plan, { position = null, seed = 1 } = {}) {
  if (!Array.isArray(plan?.events)) throw new RangeError('cuesFromTyping: expected a plan from planTyping');
  const key = plan.isTypewriter ? 'typewriter_steady' : 'keyboard_terminal_1980s';
  return plan.events.map((e, i) => (e.kind === 'return'
    ? makeCue('typewriter_carriage', e.tLever, { position, id: `return.${i}`, seed })
    : Object.freeze({ ...makeCue(key, e.tDown, { position, id: `key.${i}`, duration: 0.12, seed, offsetDb: e.char === ' ' ? 2 : 1.5 * Math.sin(1.7 * i) }), loop: false, slice: true, variant: i })));
}

/** Match and draws from a `planBurn` plan. Stubbing out has no cue: no convincing sound for it exists yet. */
export function cuesFromBurn(plan, { article = 'cigar', position = null, seed = 1 } = {}) {
  if (!Array.isArray(plan?.draws) || !Array.isArray(plan?.lights)) throw new RangeError('cuesFromBurn: expected a plan from planBurn');
  const draw = article === 'pipe' ? 'pipe_puffs' : 'cigar_draw';
  return sorted([
    ...plan.lights.map((e, i) => makeCue('match_strike', e.t - 0.6, { position, index: i, seed })),
    ...plan.draws.map((e, i) => makeCue(draw, e.t, { position, index: i, seed, duration: e.duration })),
  ]);
}

/** Every recording a list of cues needs, once each, for generation or preloading. */
export function filesNeeded(cues) {
  return [...new Set(cues.flatMap((c) => (c.loop ? soundFileKeys(c.sound) : [c.file])))].sort();
}
