/**
 * NEngine Sound Profiles: Comparing a Clip With Its Family
 *
 * Reads the numbers in `learned_profiles.js`, which describe generated audio and not field
 * recordings. A clip outside its family's range is unusual, not necessarily bad.
 */

import { LEARNED_NOTE, SOUND_PROFILES } from './learned_profiles.js';

/** Profile of a family, or of its category as `category:<name>`. */
export function soundProfile(id) {
  if (!Object.hasOwn(SOUND_PROFILES, id)) throw new RangeError(`soundProfile: no profile for "${String(id)}"`);
  return SOUND_PROFILES[id];
}

/**
 * Fields where a measured clip lies outside its family's range, widened on each side by `slack`
 * of the range. Returns `{ reliable, outside: [{ field, value, range }] }`; `reliable` is false for
 * families with too few clips.
 */
export function compareToProfile(measured, id, { slack = 0.5 } = {}) {
  const p = soundProfile(id);
  const outside = [];
  const check = (field, value, range) => {
    if (!range || !Number.isFinite(value)) return;
    const pad = slack * (range[2] - range[1]) + 1e-6 + 0.02 * Math.abs(range[0]);
    if (value < range[1] - pad || value > range[2] + pad) outside.push({ field, value, range });
  };
  for (const [k, r] of Object.entries(p)) if (Array.isArray(r)) check(k, measured[k], r);
  for (const [k, r] of Object.entries(p.bands)) check(`bands.${k}`, measured.bands?.[k], r);
  return { reliable: p.clips >= LEARNED_NOTE.minimumClips, outside };
}
