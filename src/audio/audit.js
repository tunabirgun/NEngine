/**
 * NEngine Sound Audit: Checks on Clips and on Mixes
 *
 * `auditClip` reads measurements of one file and returns `{ ok, violations, notes }`; notes are
 * advice and leave `ok` true. `auditMix` reads planned cues and returns `{ ok, violations }`. An
 * entry is `{ code, id, message, value, limit }`.
 *
 * How well does `auditClip` predict a listener? Poorly. One person judged generated clips:
 *
 *   batch 1, used to set the limits    53 clips, 26 rejected: caught 11, missed 15, false alarms 3
 *   batch 2, held out                 122 clips,  5 rejected: caught  2, missed  3, false alarms 5
 *
 * On the held-out batch both hits came from the loop rule, while the listener objected to other
 * things (ringing drips, creaks without water), so they may be luck. The listener heard clips once
 * and not as loops. No limit was changed after seeing the verdicts of batch 2, but the form of
 * three rules was revised after seeing its measurements. Five more clips were replaced while the
 * listening went on and are left out.
 *
 * Since then the event rule was relaxed and the loop-moment rule became a note. Refitted that way,
 * the audit gives 10, 16, 2 on batch 1 and 0, 5, 0 on batch 2. `GENERAL_CLIP_LIMITS`, set by hand,
 * give 9, 17, 2 and 0, 5, 0. A third batch then tested both, unchanged, on clips not used for them:
 *
 *   batch 3, held out, learned limits 146 clips, 15 rejected: caught  1, missed 14, false alarms 11
 *   batch 3, held out, general limits 146 clips, 15 rejected: caught  1, missed 14, false alarms  1
 *   batch 4, held out, either set      35 clips,  8 rejected: caught  0, missed  8, false alarms  0
 *
 * The verdicts themselves are noisy. Three clips rated 5 of 5 in batch 3 were mixed into batch 4
 * without a name, and the same listener rejected two of them.
 *
 * The learned limits do no better than the hand-set ones and raise more false alarms, so the hand-set
 * ones are the default and the learned ones are opt-in. The rejected clips failed by meaning
 * (sweeping instead of steps, invented or English words, a forced laugh), which these measurements
 * do not see, and nothing measured told a natural voice from a sterile one. The rules find a few
 * specific defects. Only a listener can judge realism.
 *
 * Measurement fields (others are ignored): `lufs`, `truePeakDbtp`, `clippedRuns`, `bands`
 * (`sub`, `highMid`, `air` as shares of energy), `activeFraction` (share within 30 dB of the
 * peak), `narrowPeakShareDb` (a 1/6-octave band around the strongest narrow peak, against the
 * whole), `flatness1to6k` (0 tone .. 1 noise), `voicedFraction`, `peakOverFloorDb` (loudest 50 ms
 * against the 10th percentile), `eventSalienceDb` (loudest half second against the median),
 * `seamJumpDb`, `seamStepRatio`, `ioiTrend`, `pulseHz`, `pulseProminenceDb`.
 */

import { withChecked } from '../validation/proof.js';
import { getSound } from './sound_catalog.js';
import { GAIN_LAW, levelAtListener, playbackLufs } from './levels.js';
import { LANGUAGE_CODE_RE } from './elevenlabs_client.js';

/** Round values from general audio practice, set by hand and not fitted, though batch 1 was known. */
export const GENERAL_CLIP_LIMITS = Object.freeze({
  clippedRuns: 3, // runs of three or more full-scale samples
  quietLufs: -65, // needs about 40 dB of gain, which lifts coding noise with the sound
  subShare: 0.9, // energy below 80 Hz, which a phone cannot play
  pierceShare: 0.95, pierceActive: 0.9, piercePeakShareDb: -6, // sustained and packed into one narrow high band
  hissFlatness: 0.8, hissVoiced: 0.3, hissActive: 0.95, // constant noise where a tone or an event is expected
  eventPeakDb: 10, // a single event must stand out of its own floor
  loopSalienceDb: 15, // note only: one moment that may be heard coming round again
  seamJumpDb: 4, seamStepRatio: 3, // jump across the wrap, beyond what the clip does anyway
  purr: Object.freeze([18, 35, 6]), // Hz, Hz, dB of prominence; cats purr at 20 to 30 Hz
  bounceTrend: 0, // intervals of a dropped ball shrink
});

/**
 * Limits `auditClip` uses unless it is given others: the hand-set ones. `LEARNED_CLIP_LIMITS` are
 * opt-in, `auditClip(m, key, { limits: LEARNED_CLIP_LIMITS })`. On 146 held-out clips they caught 1
 * of 15 rejected clips and flagged 11 of 131 accepted ones, against 1 and 1 for the hand-set limits.
 * On 35 more neither set caught any of 8.
 */
export const CLIP_LIMITS = GENERAL_CLIP_LIMITS;

export const MIX_LIMITS = Object.freeze({
  levelErrorDb: 4, // played loudness against the plan
  orderMinDb: 6, // real difference from which order must be audible
  spacingShare: 0.5, // share of the planned spacing that must remain
  dryMarginDb: 8, // how far a voice's reverb may fall under its space
  defaultReverbDb: -30, // taken for a voice that states no reverb
});

const DROPPED_BALLS = Object.freeze(['football_drop_settle', 'small_ball_pingpong_drop', 'small_ball_steel_bearing']);

/** Checks one measured clip against its catalog member. */
export function auditClip(measured, key, { limits = CLIP_LIMITS } = {}) {
  if (!measured?.bands) throw new RangeError('auditClip: expected measurements with energy bands');
  const s = getSound(key);
  const v = [], notes = [];
  const add = (code, message, value, limit, to = v) => to.push({ code, id: key, message, value, limit });
  const { bands: b } = measured;
  const high = b.highMid + b.air;
  if (measured.clippedRuns >= limits.clippedRuns) add('CLIPPED', 'the waveform is cut off at full scale', measured.clippedRuns, limits.clippedRuns);
  if (!(measured.lufs > limits.quietLufs)) add('TOO_QUIET', 'nearly silent; raising it would raise its noise', measured.lufs, limits.quietLufs);
  if (b.sub > limits.subShare) add('SUB_RUMBLE', 'almost all energy lies below 80 Hz', b.sub, limits.subShare);
  if (high > limits.pierceShare && measured.activeFraction > limits.pierceActive && measured.narrowPeakShareDb > limits.piercePeakShareDb) {
    add('PIERCING', 'a sustained narrow band above 2.5 kHz carries the sound', measured.narrowPeakShareDb, limits.piercePeakShareDb);
  }
  if (s.texture !== 'noise' && measured.flatness1to6k > limits.hissFlatness && measured.voicedFraction < limits.hissVoiced && measured.activeFraction > limits.hissActive) {
    add('WHISPER_NOISE', 'hiss where a tone or an event is expected', measured.flatness1to6k, limits.hissFlatness);
  }
  if (!s.loop && s.texture !== 'noise' && measured.peakOverFloorDb < limits.eventPeakDb) add('NO_EVENT', 'nothing stands out of the background', measured.peakOverFloorDb, limits.eventPeakDb);
  if (s.loop) {
    if (measured.eventSalienceDb > limits.loopSalienceDb) add('LOOP_EVENT', 'one moment stands out and may be heard repeating', measured.eventSalienceDb, limits.loopSalienceDb, notes);
    if (measured.seamJumpDb > limits.seamJumpDb) add('LOOP_SEAM', 'the level jumps where the end meets the start', measured.seamJumpDb, limits.seamJumpDb);
    else if (measured.seamStepRatio > limits.seamStepRatio) add('LOOP_SEAM', 'the wave steps where the end meets the start and will click', measured.seamStepRatio, limits.seamStepRatio);
  }
  if (s.family === 'cat_purr' && !(measured.pulseHz >= limits.purr[0] && measured.pulseHz <= limits.purr[1] && measured.pulseProminenceDb >= limits.purr[2])) {
    add('LABEL_PURR', 'no steady pulse near 25 Hz', measured.pulseHz, limits.purr[0]);
  }
  if (DROPPED_BALLS.includes(s.key) && measured.ioiTrend != null && !(measured.ioiTrend < limits.bounceTrend)) add('LABEL_BOUNCE', 'the bounces do not get closer together', measured.ioiTrend, limits.bounceTrend);
  return { ok: v.length === 0, violations: v, notes };
}

/**
 * Checks a mix.
 *
 * A cue: `{ id, level, start, duration, distance, obstructionDb, offsetDb, lufs, loop }`, where
 * `lufs` is the loudness it plays at; without it the planned value is taken. Speech cues add
 * `speech: true`, `languageCode`, and `reverbDb` (relative to the direct sound); `planReverbDb`
 * is what `planPlacement` gave for the same place.
 *
 *   duration   length of the timeline, seconds
 *   loop       true when the timeline wraps around
 */
export function auditMix(cues, { duration, loop = false, law = GAIN_LAW, limits = MIX_LIMITS } = {}) {
  if (!Array.isArray(cues)) throw new TypeError('auditMix: cues must be an array');
  if (!(duration > 0)) throw new RangeError(`auditMix: duration must be positive (got ${String(duration)})`);
  const v = [];
  const add = (code, id, message, value, limit) => v.push({ code, id, message, value, limit });
  const rows = cues.map((c, i) => {
    const id = c.id ?? `cue.${i}`;
    if (!Number.isFinite(c.start) || !(c.duration >= 0)) throw new RangeError(`auditMix: "${id}" needs a finite start and a duration of 0 or more`);
    const levelDb = levelAtListener(c.level, { distance: c.distance ?? 1, offsetDb: c.offsetDb ?? 0, obstructionDb: c.obstructionDb ?? 0 });
    const plan = playbackLufs(levelDb, law);
    return { c, id, levelDb, plan, played: c.lufs ?? plan, end: c.start + c.duration };
  });
  for (const { c, id, plan, played, end } of rows) {
    if (Math.abs(played - plan) > limits.levelErrorDb) add('LEVEL_WRONG', id, `plays ${(played - plan).toFixed(1)} dB away from its natural level`, played - plan, limits.levelErrorDb);
    if (loop && !c.loop && (c.start < 0 || end > duration + 1e-9)) add('CROSSES_SEAM', id, `runs from ${c.start.toFixed(2)} to ${end.toFixed(2)} s in a loop of ${duration} s and would be cut`, end, duration);
    if (c.speech) {
      if (!LANGUAGE_CODE_RE.test(c.languageCode ?? '')) add('NO_LANGUAGE', id, 'speech without a language code may come back in another language', c.languageCode ?? null, null);
      if (Number.isFinite(c.planReverbDb)) {
        const wet = c.reverbDb ?? limits.defaultReverbDb;
        if (wet < c.planReverbDb - limits.dryMarginDb) add('DRY_VOICE', id, 'sounds close and dry for its place', wet, c.planReverbDb - limits.dryMarginDb);
      }
    }
  }
  for (let i = 0; i < rows.length; i++) {
    for (let j = 0; j < rows.length; j++) {
      const a = rows[i], b = rows[j];
      const real = a.levelDb - b.levelDb;
      if (real < limits.orderMinDb || a.c.start >= b.end || b.c.start >= a.end) continue;
      const planned = a.plan - b.plan, heard = a.played - b.played;
      if (heard <= 0) add('LEVEL_ORDER', b.id, `is played louder than "${a.id}", which is ${real.toFixed(0)} dB louder in reality`, heard, 0);
      else if (heard < limits.spacingShare * planned) add('LEVEL_SPACING', b.id, `is only ${heard.toFixed(1)} dB under "${a.id}" where ${planned.toFixed(1)} dB is planned`, heard, limits.spacingShare * planned);
    }
  }
  return withChecked({ ok: v.length === 0, violations: v }, { cues: rows.length }, { name: 'auditMix' });
}
