/**
 * NEngine Sound Placement: Distance, Room, Pan, and Gain for One Source
 *
 * Turns a source position, a listener, and a space into plain numbers a mixer can use. Gain comes
 * from the reference levels in `levels.js`, never from the level at which a clip was generated.
 *
 *   pan            equal-power, from the angle to the listener's right axis
 *   delay          travel time at 343 m/s
 *   lowpassHz      where air absorption has taken 3 dB (0.00128 dB per metre and kHz squared, close
 *                  to ISO 9613-1 at 20 degrees C and 50% humidity), lowered further by obstruction
 *   tone           what a close recording has to lose to sound that far away, see `distanceTone`
 *   reverbDb       reverberant level relative to the direct sound, 20 log10(distance / critical
 *                  distance)
 *
 * Indoor spaces come from the acoustics data the indoor settings carry (volume and surfaces),
 * through Sabine's formula. Outdoor spaces are working values: no single formula covers a street.
 */

import { GAIN_LAW, clipGain, levelAtListener, levelClass, playbackLufs } from './levels.js';

export const SPEED_OF_SOUND_AIR = 343;

/**
 * Working absorption coefficients around 500 to 1000 Hz, rounded from common textbook tables.
 * Names match as parts of a material name, and a compound name takes the mean of its parts.
 */
export const ABSORPTION = Object.freeze({
  marble: 0.01, limestone: 0.03, ashlar: 0.03, stone: 0.03, terrazzo: 0.02, granite_gravel: 0.5, tile: 0.02, brick: 0.04, concrete: 0.02,
  plaster: 0.04, limewash: 0.04, fresco: 0.03, glass: 0.04, glazed: 0.04, water: 0.01, oak: 0.08, walnut: 0.08, cypress: 0.09, timber: 0.09, boiserie: 0.09,
  carpet: 0.35, kilim: 0.2, tatami: 0.35, washi: 0.2, earth: 0.08, acoustic_tile: 0.7, access_tile: 0.05,
});
const OPENING_AREA = 1.5; // m2 of open air per opening, counted as fully absorbing
const FURNISHING = 0.18; // absorption added per m2 of floor for people and furniture

export function absorptionOf(material) {
  const name = String(material);
  let keys = Object.keys(ABSORPTION).filter((k) => name.includes(k));
  keys = keys.filter((k) => !keys.some((o) => o !== k && o.includes(k)));
  return keys.length ? keys.reduce((s, k) => s + ABSORPTION[k], 0) / keys.length : 0.06;
}

/**
 * Space from an indoor setting's `userData.info.acoustics` (`{ volume, surfaces, openings }`).
 * `furnishing` replaces the default absorption for people and furniture, per m2 of floor.
 */
export function roomSpace({ volume, surfaces, openings = 0 } = {}, { furnishing = FURNISHING } = {}) {
  if (!(volume > 0) || !Array.isArray(surfaces) || !surfaces.length) throw new RangeError('roomSpace: expected acoustics with a positive volume and a list of surfaces');
  const area = surfaces.reduce((s, r) => s + r.area, 0);
  const absorption = surfaces.reduce((s, r) => s + r.area * absorptionOf(r.material), 0) + openings * OPENING_AREA + surfaces[0].area * furnishing;
  const rt60 = 0.161 * volume / (absorption + 0.008 * volume);
  return Object.freeze({
    id: 'room', indoor: true, rt60: Math.min(12, rt60), criticalDistance: 0.057 * Math.sqrt(volume / rt60),
    preDelayMs: 1000 * (4 * volume / area) / SPEED_OF_SOUND_AIR / 2, maxPan: 0.75,
  });
}

const outdoor = (id, rt60, criticalDistance, preDelayMs, maxPan) => Object.freeze({ id, indoor: false, rt60, criticalDistance, preDelayMs, maxPan });

/** Outdoor spaces, working values. `criticalDistance` is where reflections match the direct sound. */
export const OUTDOOR_SPACES = Object.freeze({
  open: outdoor('open', 0.3, 60, 60, 0.9),
  street: outdoor('street', 0.9, 8, 14, 0.8),
  courtyard: outdoor('courtyard', 1.1, 7, 18, 0.8),
  garden: outdoor('garden', 0.5, 20, 30, 0.85),
  square: outdoor('square', 1.0, 18, 45, 0.85),
  valley: outdoor('valley', 1.8, 40, 220, 0.85),
  forest: outdoor('forest', 1.2, 16, 40, 0.85),
});

const SPACE_BY_SETTING = Object.freeze({
  greek_stoa: 'square', ottoman_courtyard: 'courtyard', medieval_cloister: 'courtyard', zen_garden: 'garden', gas_lit_street: 'street',
  desert_ruins: 'open', steppe_camp: 'open', historic_harbour: 'square', covered_bazaar: 'street', alpine_pass: 'valley',
});

/** Space from a name, an outdoor setting key, indoor acoustics data, or a space object. */
export function resolveSpace(space = 'open') {
  if (typeof space === 'string') {
    const key = SPACE_BY_SETTING[space] ?? space;
    if (Object.hasOwn(OUTDOOR_SPACES, key)) return OUTDOOR_SPACES[key];
    throw new RangeError(`resolveSpace: unknown space "${space}" (expected ${[...Object.keys(OUTDOOR_SPACES), ...Object.keys(SPACE_BY_SETTING)].join(', ')}, or acoustics data)`);
  }
  if (space?.surfaces) return roomSpace(space);
  if (space?.rt60 > 0 && space.criticalDistance > 0) return { id: 'custom', indoor: false, preDelayMs: 20, maxPan: 0.85, ...space };
  throw new RangeError('resolveSpace: expected a space name, indoor acoustics data, or { rt60, criticalDistance }');
}

/** Working obstruction losses in dB. */
export const OBSTRUCTION_DB = Object.freeze({ none: 0, open_window: 5, corner: 10, closed_door: 15, closed_window: 20, wall: 40 });

export function equalPowerPan(pan) {
  const a = 0.25 * Math.PI * (Math.max(-1, Math.min(1, pan)) + 1);
  return { left: Math.cos(a), right: Math.sin(a) };
}

const isPoint = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

/**
 * What a close recording loses on the way to a listener `distance` metres off.
 *
 *   highHz     where 3 dB of the treble are gone, 12 dB per octave above
 *   bodyDb     taken off below `bodyHz`: the chest and the boom of a near microphone
 *   lowHz      nothing useful comes through below
 *   softenMs   time in which a step or a hand sound comes in; 0 for a voice
 *
 * `turned` runs from 0, facing the listener, to 1, facing away. `highHz` is what an opening or
 * a wall lets through; way and wall each take their share, one after the other. A take that still sounds near may be given the tone of a longer way than its real one.
 */
export function distanceTone(distance, { turned = 0, event = false, highHz = Infinity } = {}) {
  if (!(distance > 0) || !(turned >= 0 && turned <= 1)) throw new RangeError('distanceTone: expected a positive distance and turned from 0 to 1');
  const air = (9500 / (1 + distance / 13)) * (1 - 0.55 * turned);
  return Object.freeze({ distance, highHz: Math.round(1 / Math.hypot(1 / air, 1 / highHz)), bodyDb: Math.min(11, 3 + 0.35 * distance), bodyHz: 250, lowHz: 110, softenMs: event ? 12 : 0 });
}

/**
 * Plans one source.
 *
 *   source    `{ level, position, offsetDb, obstruction, turned, clip }`: a class of `levels.js`, metres,
 *             a key of `OBSTRUCTION_DB` or dB, how far a speaker faces away (0 to 1), and optionally
 *             the clip's `{ loudness, truePeak }`
 *   listener  `{ position, right }`; `right` is the unit axis to the listener's right
 *   space     see `resolveSpace`
 */
export function planPlacement({ level, position, offsetDb = 0, obstruction = 0, turned = 0, clip = null }, { listener = {}, space = 'open', law = GAIN_LAW } = {}) {
  const fn = 'planPlacement';
  const { position: ear = [0, 1.6, 0], right = [1, 0, 0] } = listener;
  if (!isPoint(position) || !isPoint(ear) || !isPoint(right)) throw new RangeError(`${fn}: positions and the right axis must be [x, y, z]`);
  const obstructionDb = typeof obstruction === 'string' ? OBSTRUCTION_DB[obstruction] : obstruction;
  if (!(obstructionDb >= 0)) throw new RangeError(`${fn}: unknown obstruction "${String(obstruction)}" (expected ${Object.keys(OBSTRUCTION_DB).join(', ')} or dB)`);
  const c = levelClass(level);
  const s = resolveSpace(space);
  const d = [0, 1, 2].map((i) => position[i] - ear[i]);
  const distance = Math.max(0.3, Math.hypot(...d));
  const options = { distance, offsetDb, obstructionDb };
  const levelDb = levelAtListener(level, options);
  const side = (d[0] * right[0] + d[1] * right[1] + d[2] * right[2]) / distance;
  // Beds and far fields surround the listener, so they are not panned to a point.
  const pan = c.at === 'listener' ? 0 : Math.max(-s.maxPan, Math.min(s.maxPan, side));
  const air = 1000 * Math.sqrt(3 / (0.00128 * distance));
  return Object.freeze({
    level, distance, levelDb, lufs: playbackLufs(levelDb, law), audible: levelDb >= law.audibleDb,
    pan, gains: Object.freeze(equalPowerPan(pan)), delay: distance / SPEED_OF_SOUND_AIR,
    lowpassHz: Math.round(Math.min(20000, air, 16000 * 10 ** (-obstructionDb / 24))),
    // Sounds given at the listener already carry their distance.
    tone: c.at === 'listener' ? null : distanceTone(distance, { turned, event: c.measure === 'fast', highHz: 16000 * 10 ** (-obstructionDb / 24) }),
    reverbDb: c.at === 'listener' ? null : Math.max(-30, 20 * Math.log10(distance / s.criticalDistance)) + obstructionDb / 2,
    rt60: s.rt60, preDelayMs: s.preDelayMs, space: s.id,
    clip: clip ? Object.freeze(clipGain(level, clip, options, law)) : null,
  });
}
