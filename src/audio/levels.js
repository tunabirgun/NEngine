/**
 * NEngine Sound Levels: Real-World Reference Levels and One Gain Law
 *
 * Generated clips arrive at arbitrary levels. Here every sound class has a reference level in the
 * real world, so clips can be balanced by what they are: speech above scissors, scissors above a
 * purr. The playback level follows from the reference, the distance, and what stands in between,
 * and one compression law then fits the full range into what a phone can play.
 *
 * Fields of a class: `[ref, low, high, at, measure, basis, source]`
 *   ref, low, high   dB(A), typical value and range
 *   at               'source': level at 1 m, falls with distance
 *                    'listener': level where the listener stands, distance already included
 *   measure          'fast' highest 125 ms level, for short sounds
 *                    'mean' mean level while the sound lasts, for speech and beds
 *   basis            'measured'  a published value at 1 m or without a stated distance
 *                    'converted' a published value moved to 1 m by 6 dB per halving of distance
 *                    'estimate'  a working value set between measured neighbours; no source found
 *   source           key of `LEVEL_SOURCES`, or null
 */

export const LEVEL_SOURCES = Object.freeze({
  navigator: 'Berger, Neitzel and Kladden, Noise Navigator Sound Level Database, version 1.8 (2015). Compiled dB(A) values, often without distance or meter setting.',
  pearsons: 'Pearsons, Bennett and Fidell (1977), speech at about 1 m in an anechoic room, as reported at audiologyblog.phonakpro.com (posts 834360 and 834529).',
  jakobsen: 'Jakobsen et al. (2021), Frontiers in Ecology and Evolution 9, 657254: source levels at 1 m, bird values after Brackenbury (1979).',
  sarradj: 'Sarradj (2001), ICA: rough sound power of one heeled step on laminate, 75 dB. Over a hard floor that is about 67 dB at 1 m.',
  guinness: 'Guinness World Records, loudest purr by a domestic cat: 67.8 dB(A). Used only as an upper bound.',
});

const C = {
  // Voice. Speech levels are long means, so single syllables rise about 6 dB higher.
  voice_soft: [44, 36, 50, 'source', 'mean', 'estimate', null],
  voice_casual: [50, 46, 56, 'source', 'mean', 'measured', 'pearsons'],
  voice_normal: [58, 54, 65, 'source', 'mean', 'measured', 'pearsons'],
  voice_raised: [66, 62, 72, 'source', 'mean', 'estimate', null],
  voice_loud: [74, 72, 76, 'source', 'mean', 'measured', 'pearsons'],
  voice_seller_call: [80, 74, 88, 'source', 'mean', 'estimate', null],
  voice_shout: [85, 82, 89, 'source', 'mean', 'measured', 'pearsons'],
  voice_hum: [50, 42, 58, 'source', 'mean', 'estimate', null],
  laugh_soft: [60, 52, 68, 'source', 'fast', 'estimate', null],
  laugh_loud: [76, 68, 84, 'source', 'fast', 'estimate', null],
  cough: [76, 68, 86, 'source', 'fast', 'estimate', null],
  sigh: [44, 36, 52, 'source', 'fast', 'estimate', null],
  whistling: [74, 66, 84, 'source', 'mean', 'estimate', null],
  applause_small: [72, 66, 80, 'listener', 'mean', 'estimate', null],
  applause_hall: [84, 78, 92, 'listener', 'mean', 'estimate', null],
  crowd_quiet: [52, 46, 60, 'listener', 'mean', 'measured', 'navigator'],
  crowd_cafe: [62, 55, 68, 'listener', 'mean', 'measured', 'navigator'],
  crowd_busy: [70, 65, 80, 'listener', 'mean', 'measured', 'navigator'],
  crowd_far: [48, 40, 56, 'listener', 'mean', 'estimate', null],
  prayer_call_far: [50, 40, 60, 'listener', 'mean', 'estimate', null],
  // Animals
  cat_purr: [38, 28, 55, 'source', 'mean', 'estimate', 'guinness'],
  cat_trill: [54, 46, 62, 'source', 'fast', 'estimate', null],
  cat_meow: [64, 50, 78, 'source', 'fast', 'estimate', null],
  cat_kitten: [56, 46, 66, 'source', 'fast', 'estimate', null],
  cat_quarrel: [86, 76, 94, 'source', 'fast', 'estimate', null],
  dog_bark: [88, 75, 100, 'source', 'fast', 'measured', 'navigator'],
  dog_puppy: [80, 70, 90, 'source', 'fast', 'estimate', null],
  dog_whine: [60, 50, 70, 'source', 'fast', 'estimate', null],
  dog_breath: [44, 36, 54, 'source', 'mean', 'estimate', null],
  dog_body: [54, 46, 64, 'source', 'fast', 'estimate', null],
  gull: [88, 80, 96, 'source', 'fast', 'estimate', null],
  crow: [80, 71, 90, 'source', 'fast', 'converted', 'navigator'],
  pigeon_coo: [58, 50, 66, 'source', 'fast', 'estimate', null],
  wing_flutter: [60, 52, 68, 'source', 'fast', 'estimate', null],
  songbird: [82, 70, 96, 'source', 'fast', 'estimate', null],
  thrush_song: [95, 86, 103, 'source', 'fast', 'measured', 'jakobsen'],
  owl: [84, 74, 92, 'source', 'fast', 'estimate', null],
  rooster: [105, 95, 108, 'source', 'fast', 'measured', 'jakobsen'],
  farm_animal: [82, 70, 92, 'source', 'fast', 'estimate', null],
  herd_bells: [58, 48, 66, 'listener', 'mean', 'estimate', null],
  horse_hooves: [78, 70, 86, 'source', 'fast', 'estimate', null],
  horse_snort: [70, 60, 80, 'source', 'fast', 'estimate', null],
  crickets: [50, 40, 58, 'listener', 'mean', 'measured', 'navigator'],
  birds_far: [48, 40, 60, 'listener', 'mean', 'measured', 'navigator'],
  // Balls and games
  ball_kick: [86, 78, 94, 'source', 'fast', 'estimate', null],
  ball_bounce: [76, 68, 84, 'source', 'fast', 'estimate', null],
  ball_table: [66, 58, 74, 'source', 'fast', 'estimate', null],
  ball_marble: [58, 50, 66, 'source', 'fast', 'estimate', null],
  bowling: [90, 84, 96, 'source', 'fast', 'measured', 'navigator'],
  billiards: [72, 64, 80, 'source', 'fast', 'estimate', null],
  dice_checkers: [70, 62, 78, 'source', 'fast', 'estimate', null],
  chess: [54, 46, 62, 'source', 'fast', 'estimate', null],
  // Steps, canes, doors
  step_soft: [40, 32, 48, 'source', 'fast', 'estimate', null],
  step_shoe: [58, 50, 66, 'source', 'fast', 'estimate', null],
  step_heel: [67, 60, 74, 'source', 'fast', 'converted', 'sarradj'],
  step_loose: [58, 50, 66, 'source', 'fast', 'estimate', null],
  step_running: [66, 58, 74, 'source', 'fast', 'estimate', null],
  cane_tap: [64, 56, 72, 'source', 'fast', 'estimate', null],
  door_soft: [62, 54, 70, 'source', 'fast', 'estimate', null],
  door_heavy: [80, 72, 88, 'source', 'fast', 'estimate', null],
  shutter_wood: [74, 66, 82, 'source', 'fast', 'estimate', null],
  shutter_metal: [90, 82, 98, 'source', 'fast', 'estimate', null],
  window_frame: [62, 54, 72, 'source', 'fast', 'estimate', null],
  cloth: [42, 34, 50, 'source', 'fast', 'estimate', null],
  key_lock: [62, 54, 70, 'source', 'fast', 'estimate', null],
  // Desk
  pen: [36, 28, 44, 'source', 'mean', 'estimate', null],
  chalk: [58, 50, 66, 'source', 'fast', 'estimate', null],
  paper: [54, 44, 64, 'source', 'fast', 'estimate', null],
  typewriter: [76, 68, 84, 'source', 'fast', 'estimate', null],
  keyboard: [56, 46, 66, 'source', 'fast', 'estimate', null],
  telephone_bell: [80, 70, 88, 'source', 'fast', 'measured', 'navigator'],
  telephone_small: [58, 50, 66, 'source', 'fast', 'estimate', null],
  radio_quiet: [54, 46, 62, 'source', 'mean', 'estimate', null],
  // Table, kitchen, smoking
  tea_glass: [62, 54, 70, 'source', 'fast', 'estimate', null],
  tableware: [66, 58, 76, 'source', 'fast', 'converted', 'navigator'],
  pour: [54, 46, 64, 'source', 'mean', 'estimate', null],
  pour_loud: [68, 60, 76, 'source', 'mean', 'estimate', null],
  sip: [44, 36, 54, 'source', 'fast', 'estimate', null],
  kettle: [50, 42, 60, 'source', 'mean', 'estimate', null],
  boiling: [58, 50, 66, 'source', 'mean', 'estimate', null],
  cooking: [66, 58, 76, 'source', 'mean', 'estimate', null],
  match: [60, 52, 68, 'source', 'fast', 'estimate', null],
  smoking_small: [42, 34, 52, 'source', 'fast', 'estimate', null],
  // Craft and street
  scissors: [52, 44, 60, 'source', 'fast', 'estimate', null],
  razor: [54, 46, 62, 'source', 'fast', 'estimate', null],
  broom: [60, 52, 68, 'source', 'mean', 'estimate', null],
  hammer_small: [80, 72, 88, 'source', 'fast', 'estimate', null],
  hammer_metal: [98, 90, 108, 'source', 'fast', 'estimate', null],
  hand_saw: [82, 75, 85, 'source', 'mean', 'measured', 'navigator'],
  stone_chisel: [90, 82, 98, 'source', 'fast', 'estimate', null],
  loom: [80, 72, 90, 'source', 'fast', 'estimate', null],
  sewing_machine: [70, 66, 76, 'source', 'mean', 'measured', 'navigator'],
  chair_scrape: [70, 60, 80, 'source', 'fast', 'estimate', null],
  handcart: [78, 70, 86, 'source', 'mean', 'estimate', null],
  coins: [62, 54, 70, 'source', 'fast', 'estimate', null],
  rope: [52, 44, 62, 'source', 'fast', 'estimate', null],
  // Signals, machines, vehicles
  bell_large: [112, 104, 120, 'source', 'fast', 'estimate', null],
  bell_hand: [90, 80, 98, 'source', 'fast', 'estimate', null],
  bell_bicycle: [84, 76, 92, 'source', 'fast', 'estimate', null],
  ship_horn: [128, 118, 138, 'source', 'fast', 'estimate', null],
  tram: [78, 70, 86, 'listener', 'fast', 'estimate', null],
  factory: [84, 78, 92, 'listener', 'mean', 'estimate', null],
  machine_room: [58, 50, 66, 'listener', 'mean', 'estimate', null],
  hum: [40, 34, 46, 'source', 'mean', 'estimate', null],
  clock_tick: [36, 28, 44, 'source', 'fast', 'estimate', null],
  clock_strike: [64, 56, 72, 'source', 'fast', 'estimate', null],
  car_pass: [70, 62, 78, 'listener', 'fast', 'converted', 'navigator'],
  boat_engine: [66, 58, 74, 'listener', 'mean', 'estimate', null],
  train_far: [52, 42, 60, 'listener', 'mean', 'estimate', null],
  // Weather, water, fire
  wind_light: [32, 24, 40, 'listener', 'mean', 'measured', 'navigator'],
  wind_steady: [46, 38, 56, 'listener', 'mean', 'estimate', null],
  wind_strong: [62, 54, 72, 'listener', 'mean', 'measured', 'navigator'],
  leaves: [38, 20, 48, 'listener', 'mean', 'measured', 'navigator'],
  canvas_flap: [72, 62, 82, 'source', 'fast', 'estimate', null],
  rain_light: [42, 38, 50, 'listener', 'mean', 'measured', 'navigator'],
  rain_moderate: [50, 45, 58, 'listener', 'mean', 'measured', 'navigator'],
  rain_heavy: [68, 60, 80, 'listener', 'mean', 'estimate', null],
  thunder_near: [112, 105, 120, 'listener', 'fast', 'measured', 'navigator'],
  thunder_middle: [90, 80, 100, 'listener', 'fast', 'estimate', null],
  thunder_far: [66, 55, 76, 'listener', 'fast', 'estimate', null],
  snow_hush: [24, 16, 32, 'listener', 'mean', 'estimate', null],
  water_drip: [46, 38, 56, 'source', 'fast', 'estimate', null],
  water_lapping: [46, 38, 54, 'listener', 'mean', 'estimate', null],
  water_run: [54, 46, 62, 'source', 'mean', 'estimate', null],
  river: [58, 50, 68, 'listener', 'mean', 'estimate', null],
  waves_small: [56, 48, 64, 'listener', 'mean', 'estimate', null],
  surf: [70, 64, 80, 'listener', 'mean', 'measured', 'navigator'],
  surf_far: [44, 36, 52, 'listener', 'mean', 'estimate', null],
  splash: [70, 60, 80, 'source', 'fast', 'converted', 'navigator'],
  splash_small: [56, 48, 64, 'source', 'fast', 'estimate', null],
  fire: [60, 50, 67, 'source', 'mean', 'converted', 'navigator'],
  fire_small: [42, 34, 50, 'source', 'mean', 'estimate', null],
  fire_pop: [70, 60, 80, 'source', 'fast', 'estimate', null],
  // Cracking and breaking
  crack_small: [58, 50, 66, 'source', 'fast', 'converted', 'navigator'],
  crack_large: [84, 74, 94, 'source', 'fast', 'estimate', null],
  creak: [52, 42, 62, 'source', 'fast', 'estimate', null],
  break_brittle: [88, 78, 98, 'source', 'fast', 'estimate', null],
  crumble: [50, 42, 60, 'source', 'fast', 'estimate', null],
  ice_deep: [80, 70, 95, 'listener', 'fast', 'estimate', null],
  rope_snap: [94, 84, 104, 'source', 'fast', 'estimate', null],
  rock_fall: [80, 70, 95, 'listener', 'fast', 'estimate', null],
  // Rooms and places, at the listener
  room_quiet: [32, 26, 40, 'listener', 'mean', 'measured', 'navigator'],
  room_lived: [42, 36, 50, 'listener', 'mean', 'measured', 'navigator'],
  place_quiet: [42, 35, 50, 'listener', 'mean', 'estimate', null],
  street_quiet: [50, 44, 58, 'listener', 'mean', 'estimate', null],
  street_city: [62, 55, 70, 'listener', 'mean', 'measured', 'navigator'],
};

export const SOUND_LEVELS = Object.freeze(Object.fromEntries(Object.entries(C).map(([id, [ref, low, high, at, measure, basis, source]]) => [
  id, Object.freeze({ id, ref, low, high, at, measure, basis, source }),
])));

/**
 * The gain law. `anchorDb`, normal speech about 1 m away, plays at `anchorLufs`. A sound 10 dB
 * below the anchor plays 6 dB below it, and one 10 dB above plays 4 dB above. Order never changes.
 * Nothing audible in the scene is pulled lower than `floorDb` under the anchor.
 */
export const GAIN_LAW = Object.freeze({ anchorDb: 58, anchorLufs: -20, below: 0.6, above: 0.4, floorDb: -24, audibleDb: 15, maxTruePeakDbtp: -3 });

export function levelClass(id) {
  if (!Object.hasOwn(SOUND_LEVELS, id)) throw new RangeError(`levelClass: unknown level class "${String(id)}" (see SOUND_LEVELS)`);
  return SOUND_LEVELS[id];
}

/**
 * Level of a sound at the listener, dB(A). `offsetDb` moves it inside the class range, for an old
 * dog or a hard kick. `obstructionDb` is what walls, doors, or corners take away.
 */
export function levelAtListener(id, { distance = 1, offsetDb = 0, obstructionDb = 0 } = {}) {
  const c = levelClass(id);
  if (!(distance > 0) || !Number.isFinite(distance)) throw new RangeError(`levelAtListener: distance must be positive (got ${String(distance)})`);
  if (!(obstructionDb >= 0) || !Number.isFinite(offsetDb)) throw new RangeError('levelAtListener: obstructionDb must be 0 or more and offsetDb finite');
  // Inside 0.3 m the source is no longer a point, so the level stops rising.
  return c.ref + offsetDb - (c.at === 'source' ? 20 * Math.log10(Math.max(0.3, distance)) : 0) - obstructionDb;
}

/** Playback loudness in LUFS for a level at the listener, after the documented compression. */
export function playbackLufs(levelDb, law = GAIN_LAW) {
  if (!Number.isFinite(levelDb)) throw new RangeError(`playbackLufs: levelDb must be finite (got ${String(levelDb)})`);
  const d = levelDb - law.anchorDb;
  return law.anchorLufs + (d >= 0 ? law.above * d : Math.max(law.floorDb, law.below * d));
}

/**
 * Gain in dB for one clip. `clip` holds `loudness`, measured the way the class asks for ('fast' or
 * 'mean', K-weighted), and optionally `truePeak`. When the gain would push the peak past the
 * ceiling, `limitDb` says how much a limiter must take off; the gain itself is not reduced, so the
 * balance stays right.
 */
export function clipGain(id, clip, options = {}, law = GAIN_LAW) {
  if (!Number.isFinite(clip?.loudness)) throw new RangeError('clipGain: clip.loudness must be a finite LUFS value');
  const levelDb = levelAtListener(id, options);
  const lufs = playbackLufs(levelDb, law);
  const gainDb = lufs - clip.loudness;
  const peak = Number.isFinite(clip.truePeak) ? clip.truePeak + gainDb : null;
  return { levelDb, lufs, gainDb, audible: levelDb >= law.audibleDb, truePeak: peak, limitDb: peak === null ? 0 : Math.max(0, peak - law.maxTruePeakDbtp) };
}
