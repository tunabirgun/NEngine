/**
 * NEngine Living Idle Engine
 *
 * Frame-pure, seek-safe procedural respiration, dwell gaze, sighs, nods, micro-habits,
 * and social acknowledgement. Integrates `evalBreathCycle` (asymmetric ~41% inhale /
 * ~59% passive exhale with exertion, speech-phrase readiness, and tabletop wrist-lock)
 * and `distributeSpine` (White & Panjabi 3-bone spine splitting) from `src/kinematics/`.
 *
 * `loopPeriod`: `null` (essays, irrational-ratio non-repeating drift) or `> 0`
 * (seamless loops where every oscillator snaps to an integer cycle count).
 */

import { clamp, hashSeed, hash01, tau, pi, sin } from '../core/math.js';
import { evalBreathCycle, distributeSpine, planHeadTurnDuration } from '../kinematics/index.js';

const IRRATIONAL_RATIOS = Object.freeze([1.0, 1.6180339887, 2.4142135624, 3.3027756377]);
const DEFAULT_WEIGHTS = Object.freeze([0.58, 0.24, 0.12, 0.06]);

function quintic(x) {
  const t = clamp(x);
  return t * t * t * (10 + t * (-15 + 6 * t));
}

function wrapLoop(t, loopPeriod) {
  if (!(loopPeriod > 0)) return t;
  const r = ((t % loopPeriod) + loopPeriod) % loopPeriod;
  return Math.abs(r - loopPeriod) < 1e-12 ? 0 : r;
}

export const IDLE_PERSONALITIES = Object.freeze({
  calm: Object.freeze({ breathRate: 0.9, breathAmp: 0.92, sighDepth: 1.05, gazeRate: 0.82, gazeAmp: 0.85, gestureFreq: 0.72, gestureAmp: 0.85, weightShiftAmp: 0.85, pitchBias: 0.0, dwellScale: 1.18 }),
  reflective: Object.freeze({ breathRate: 1.0, breathAmp: 1.0, sighDepth: 1.15, gazeRate: 1.0, gazeAmp: 1.0, gestureFreq: 1.0, gestureAmp: 1.0, weightShiftAmp: 1.0, pitchBias: 0.015, dwellScale: 1.0 }),
  restless: Object.freeze({ breathRate: 1.14, breathAmp: 1.08, sighDepth: 0.95, gazeRate: 1.28, gazeAmp: 1.15, gestureFreq: 1.26, gestureAmp: 1.12, weightShiftAmp: 1.2, pitchBias: -0.005, dwellScale: 0.8 }),
  poised: Object.freeze({ breathRate: 0.94, breathAmp: 0.86, sighDepth: 0.75, gazeRate: 0.86, gazeAmp: 0.88, gestureFreq: 0.8, gestureAmp: 0.86, weightShiftAmp: 0.76, pitchBias: -0.025, dwellScale: 1.15 }),
  warm: Object.freeze({ breathRate: 1.04, breathAmp: 1.04, sighDepth: 1.0, gazeRate: 1.06, gazeAmp: 1.08, gestureFreq: 1.18, gestureAmp: 1.12, weightShiftAmp: 1.05, pitchBias: 0.01, dwellScale: 0.94 }),
  weary: Object.freeze({ breathRate: 0.84, breathAmp: 1.16, sighDepth: 1.45, gazeRate: 0.74, gazeAmp: 0.82, gestureFreq: 0.65, gestureAmp: 0.78, weightShiftAmp: 0.9, pitchBias: 0.045, dwellScale: 1.28 }),
  alert: Object.freeze({ breathRate: 1.08, breathAmp: 0.94, sighDepth: 0.7, gazeRate: 1.22, gazeAmp: 1.16, gestureFreq: 1.05, gestureAmp: 0.96, weightShiftAmp: 0.92, pitchBias: -0.02, dwellScale: 0.86 }),
});

const gaze = (rows) => (side, partner) =>
  rows.map(([y, p, r, toPartner]) => [(toPartner ? partner : 0) + side * y, p, -side * r]);

const CORE_IDLE_PRESETS = {
  standing_contemplative: Object.freeze({ posture: 'standing', personality: 'reflective', torsoPitch: 0.045, headPitch: 0.065, weightShift: 0.014, breathHz: 0.19, dwell: 7.6, gaze: gaze([[0.02, 0.06, -0.015], [0.22, 0.04, 0.02], [-0.14, 0.11, -0.02], [0.08, -0.02, 0.01]]) }),
  standing_waiting: Object.freeze({ posture: 'standing', personality: 'calm', torsoPitch: 0.02, headPitch: 0.01, weightShift: 0.017, breathHz: 0.21, dwell: 6.2, gaze: gaze([[0, 0, 0], [0.24, -0.02, 0.012], [-0.22, 0.01, -0.012], [0.05, 0.08, -0.015]]) }),
  standing_lecturer: Object.freeze({ posture: 'standing', personality: 'poised', torsoPitch: 0.028, headPitch: 0.005, weightShift: 0.015, breathHz: 0.2, dwell: 5.0, gaze: gaze([[0.18, -0.03, 0.01], [-0.2, -0.02, -0.01], [0.04, 0.04, 0], [0.3, 0.0, 0.015]]) }),
  standing_observant: Object.freeze({ posture: 'standing', personality: 'alert', torsoPitch: -0.01, headPitch: -0.018, weightShift: 0.011, breathHz: 0.22, dwell: 5.6, gaze: gaze([[0.04, 0.08, 0], [0.3, -0.02, 0.02], [-0.28, 0.01, -0.02], [0.1, 0.1, 0.01]]) }),
  standing_relaxed_shift: Object.freeze({ posture: 'standing', personality: 'warm', torsoPitch: 0.032, headPitch: 0.02, weightShift: 0.019, breathHz: 0.2, dwell: 6.6, gaze: gaze([[0.04, 0.08, 0], [0.26, -0.02, 0.02], [-0.2, 0.01, -0.02], [0.1, 0.1, 0.01]]) }),
  seated_solitude: Object.freeze({ posture: 'seated', personality: 'reflective', torsoPitch: -0.065, headPitch: 0.06, breathHz: 0.18, dwell: 8.4, gaze: gaze([[0.36, 0.05, 0.02], [0.5, 0.01, 0.03], [0.24, 0.09, 0.01], [0.42, 0.03, 0.02]]) }),
  seated_window_gaze: Object.freeze({ posture: 'seated', personality: 'calm', torsoPitch: -0.075, headPitch: 0.025, breathHz: 0.175, dwell: 9.2, torsoShare: 0.34, gaze: gaze([[0.52, -0.01, 0.025], [0.6, 0.03, 0.032], [0.4, 0.06, 0.015], [0.48, 0.0, 0.02]]) }),
  seated_desk_writer: Object.freeze({ posture: 'seated', personality: 'reflective', torsoPitch: 0.16, headPitch: 0.3, breathHz: 0.185, dwell: 8.0, wristLock: true, gaze: gaze([[0.1, 0.06, -0.01], [0.02, 0.1, 0], [0.16, 0.02, 0.012], [0.06, 0.08, 0]]) }),
  seated_chin_rest: Object.freeze({ posture: 'seated', personality: 'reflective', torsoPitch: 0.145, headPitch: 0.065, breathHz: 0.175, dwell: 8.5, wristLock: true, gaze: gaze([[0.32, 0.05, 0.03], [0.44, 0.02, 0.04], [0.24, 0.09, 0.02], [0.38, 0.04, 0.03]]) }),
  conversation_speaker: Object.freeze({ posture: 'any', personality: 'warm', torsoPitch: 0.06, headPitch: 0.015, weightShift: 0.012, breathHz: 0.23, dwell: 4.6, nod: [5.2, 0.34, 0.9, 1, 0.058], gaze: gaze([[0, -0.01, 0.015, 1], [0.16, -0.04, -0.02, 1], [-0.14, 0.02, 0.025, 1], [0.04, 0.04, -0.01, 1]]) }),
  conversation_listener: Object.freeze({ posture: 'any', personality: 'calm', torsoPitch: 0.04, headPitch: 0.025, weightShift: 0.01, breathHz: 0.195, dwell: 5.4, nod: [6.2, 0.34, 0.9, 2, 0.075], gaze: gaze([[0, 0.01, -0.045, 1], [0.06, -0.01, 0.035, 1], [-0.05, 0.03, -0.05, 1], [0, 0, -0.02, 1]]) }),
  seated_reader: Object.freeze({ posture: 'seated', personality: 'calm', torsoPitch: 0.1, headPitch: 0.24, breathHz: 0.18, dwell: 9.0, gaze: gaze([[0.05, 0.05, 0], [-0.06, 0.08, 0], [0.02, 0.0, 0.01], [0.3, -0.12, 0.02]]) }),
};

export const EXTENDED_IDLE_PRESETS = Object.freeze({
  standing_atelier_watch: Object.freeze({
    posture: 'standing',
    personality: 'alert',
    torsoPitch: 0.032,
    headPitch: 0.055,
    weightShift: 0.013,
    breathHz: 0.21,
    dwell: 4.4,
    torsoShare: 0.24,
    gazePulse: Object.freeze([3.8, 0.26, 0.85, 0.045]),
    gaze: gaze([[0.0, 0.04, 0.0], [0.22, 0.02, 0.016], [-0.18, 0.07, -0.014], [0.1, -0.03, 0.01], [-0.08, 0.09, -0.01]]),
  }),
  seated_craftsman: Object.freeze({
    posture: 'seated',
    personality: 'poised',
    torsoPitch: 0.14,
    headPitch: 0.24,
    breathHz: 0.18,
    dwell: 8.8,
    wristLock: true,
    torsoShare: 0.2,
    gaze: gaze([[0.04, 0.05, -0.008], [-0.05, 0.07, 0.008], [0.14, 0.02, 0.012], [0.0, 0.09, 0.0]]),
  }),
  standing_balcony_lean: Object.freeze({
    posture: 'standing',
    personality: 'calm',
    torsoPitch: 0.085,
    headPitch: -0.015,
    weightShift: 0.018,
    breathHz: 0.17,
    dwell: 9.6,
    torsoShare: 0.25,
    gaze: gaze([[0.06, -0.01, 0.012], [0.28, -0.025, 0.022], [-0.22, 0.015, -0.018], [0.14, 0.035, 0.01]]),
  }),
  seated_listener_nod: Object.freeze({
    posture: 'seated',
    personality: 'warm',
    torsoPitch: 0.055,
    headPitch: 0.03,
    breathHz: 0.19,
    dwell: 5.8,
    torsoShare: 0.24,
    nod: Object.freeze([5.4, 0.3, 0.92, 2, 0.068]),
    gaze: gaze([[0.0, 0.01, -0.032, 1], [0.07, -0.01, 0.026, 1], [-0.06, 0.025, -0.036, 1], [0.02, 0.0, -0.015, 1]]),
  }),
});

export const ALL_IDLE_PRESETS = Object.freeze({
  ...CORE_IDLE_PRESETS,
  ...EXTENDED_IDLE_PRESETS,
});

// Keep the 12 core presets enumerable for backwards-compatible key-count contracts
// while exposing all 4 extended organic profiles directly on `IDLE_PRESETS`.
const _idlePresets = { ...CORE_IDLE_PRESETS };
for (const [k, v] of Object.entries(EXTENDED_IDLE_PRESETS)) {
  Object.defineProperty(_idlePresets, k, {
    value: v,
    enumerable: false,
    writable: false,
    configurable: false,
  });
}
export const IDLE_PRESETS = Object.freeze(_idlePresets);

/**
 * Resolves a seeded, slightly individualised version of a named idle personality.
 */
export function resolveIdlePersona(seed = 0, personality = 'reflective') {
  const custom = personality && typeof personality === 'object';
  const name = custom
    ? IDLE_PERSONALITIES[personality.base]
      ? personality.base
      : 'reflective'
    : IDLE_PERSONALITIES[personality]
      ? personality
      : 'reflective';
  const base = IDLE_PERSONALITIES[name];
  const u = Array.from({ length: 10 }, (_, i) => hash01(seed, 101 + i * 37));
  const pick = (key, jitter, lo, hi) => {
    const raw = custom && Number.isFinite(personality[key]) ? personality[key] : base[key];
    return clamp(
      raw * (1 + jitter * (2 * hash01(seed, 409 + key.length * 19 + key.charCodeAt(0) * 7) - 1)),
      lo,
      hi,
    );
  };
  return Object.freeze({
    seed,
    name,
    u: Object.freeze(u),
    phases: Object.freeze(u.map((v) => v * tau)),
    dominantHand: u[0] >= 0.35 ? 'right' : 'left',
    side: u[1] >= 0.5 ? 1 : -1,
    breathRate: pick('breathRate', 0.06, 0.65, 1.45),
    breathAmp: pick('breathAmp', 0.07, 0.55, 1.5),
    sighDepth: pick('sighDepth', 0.08, 0.4, 1.75),
    gazeRate: pick('gazeRate', 0.08, 0.55, 1.5),
    gazeAmp: pick('gazeAmp', 0.08, 0.55, 1.45),
    gestureFreq: pick('gestureFreq', 0.08, 0.45, 1.55),
    gestureAmp: pick('gestureAmp', 0.07, 0.5, 1.45),
    weightShiftAmp: pick('weightShiftAmp', 0.08, 0.45, 1.45),
    pitchBias: base.pitchBias + (u[3] - 0.5) * 0.016,
    dwellScale: pick('dwellScale', 0.08, 0.65, 1.55),
  });
}

/**
 * Sum of sines at irrational frequency ratios in [-1, 1]; when `loopPeriod > 0`,
 * every partial snaps to a distinct integer harmonic so `f(0) === f(loopPeriod)`.
 */
export function evalIdleOscillator(
  t,
  { seed = 0, salt = 0, loopPeriod = null, freqHz = 0.2, ratios = IRRATIONAL_RATIOS, weights = DEFAULT_WEIGHTS, phase = 0 } = {},
) {
  const loop = loopPeriod > 0;
  const tv = loop ? wrapLoop(t, loopPeriod) : t;
  const used = loop ? new Set() : null;
  let acc = 0;
  let sum = 0;
  for (let i = 0; i < Math.min(ratios.length, weights.length); i++) {
    const ph = phase + hash01(seed, salt + 73 * (i + 1)) * tau;
    let angle;
    if (loop) {
      let k = Math.max(1, Math.round(freqHz * ratios[i] * loopPeriod));
      while (used.has(k)) k++;
      used.add(k);
      angle = tau * k * (tv / loopPeriod) + ph;
    } else {
      angle = tau * freqHz * ratios[i] * tv + ph;
    }
    acc += weights[i] * sin(angle);
    sum += Math.abs(weights[i]);
  }
  return sum > 1e-9 ? acc / sum : 0;
}

/**
 * Smooth quintic plateau window in [0, 1] over one event of `duration` seconds from `start`.
 */
export function evalIdleWindow(t, start, duration, { loopPeriod = null, rise = 0.28, fall = 0.3 } = {}) {
  if (!(duration > 1e-6)) return 0;
  let age = t - start;
  if (loopPeriod > 0) {
    age = wrapLoop(t, loopPeriod) - wrapLoop(start, loopPeriod);
    if (age < 0) age += loopPeriod;
  }
  if (age <= 0 || age >= duration) return 0;
  const u = age / duration;
  if (u < rise) return quintic(u / rise);
  if (u <= 1 - fall) return 1;
  return 1 - quintic((u - (1 - fall)) / fall);
}

/**
 * Compile authored cues (seconds) into an actor's response envelope.
 * Per-cue overrides let partners follow the same event at different latencies.
 * Combine overlapping reactions as a bounded union, preserving smooth releases.
 */
export function createReactionTrack(events, {
  delay = 0, rise = 0.5, hold = 1, fall = 0.8, weight = 1, loopPeriod = null,
} = {}) {
  if (loopPeriod != null && !(Number.isFinite(loopPeriod) && loopPeriod > 0)) {
    throw new RangeError('Expected a positive loop period');
  }
  const cues = events.map(event => {
    const { at, delay: lag = delay, rise: attack = rise, hold: dwell = hold,
      fall: release = fall, weight: strength = weight } = event;
    const duration = attack + dwell + release;
    if (![at, lag, attack, dwell, release, strength, at + lag, duration].every(Number.isFinite)
        || attack <= 0 || release <= 0 || dwell < 0 || strength < 0 || strength > 1
        || duration <= 1e-6 || (loopPeriod != null && duration > loopPeriod)) {
      throw new RangeError('Invalid reaction timing or weight');
    }
    return {
      start: at + lag, duration, strength,
      shape: { rise: attack / duration, fall: release / duration, loopPeriod },
    };
  });

  return function evaluate(time) {
    if (!Number.isFinite(time)) throw new TypeError('Expected a finite reaction time');
    let rest = 1;
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      rest *= 1 - cue.strength * evalIdleWindow(time, cue.start, cue.duration, cue.shape);
    }
    return 1 - rest;
  };
}

/** Complementary gesture weights for authored two-person exchanges, with independent replies. */
export function createExchange(turns, options = {}) {
  const lanes = [[], []];
  for (const turn of turns) {
    if (turn.speaker !== 0 && turn.speaker !== 1) throw new RangeError('Expected partner 0 or 1');
    lanes[turn.speaker].push(turn);
    if (turn.reply) {
      const { after, ...response } = turn.reply;
      if (!Number.isFinite(after) || after < 0) throw new RangeError('Invalid reply delay');
      lanes[1 - turn.speaker].push({ ...response, at: turn.at + after });
    }
  }
  return lanes.map(lane => createReactionTrack(lane, options));
}

/**
 * Non-periodic hashed event stream: one jittered window per cell of `period` seconds.
 */
export function evalIdleEvents(
  t,
  { seed = 0, salt = 17, loopPeriod = null, period = 14, duty = 0.36, rise = 0.28, fall = 0.3, chance = 1 } = {},
) {
  const loop = loopPeriod > 0;
  const count = loop ? Math.max(1, Math.round(loopPeriod / period)) : 0;
  const slot = loop ? loopPeriod / count : Math.max(1.2, period);
  const tv = loop ? wrapLoop(t, loopPeriod) : t;
  const cell = Math.floor(tv / slot);
  let best = { weight: 0, u: 0, variant: 0.5 };
  for (let dc = -1; dc <= 1; dc++) {
    let k = cell + dc;
    if (loop) k = ((k % count) + count) % count;
    if (hash01(seed, salt + k * 131 + 3) > chance) continue;
    const dur = Math.min(slot * 0.86, Math.max(0.8, slot * duty * (0.84 + 0.32 * hash01(seed, salt + k * 131 + 29))));
    const start = k * slot + Math.max(0.05, slot - dur) * (0.12 + 0.76 * hash01(seed, salt + k * 131 + 17));
    const weight = evalIdleWindow(tv, start, dur, { loopPeriod, rise, fall });
    if (weight > best.weight) {
      let age = tv - start;
      if (loop && age < 0) age += loopPeriod;
      best = { weight, u: clamp(age / dur), variant: hash01(seed, salt + k * 131 + 43) };
    }
  }
  return best;
}

/**
 * Dwell gaze: rests on one hashed waypoint, then quintic-glides to the next. Returns `[yaw, pitch, roll]`.
 * The glide lasts as long as a self-paced head turn of that size at `vigor`; an explicit `move`
 * fraction of the dwell overrides it.
 */
export function evalDwellGaze(t, waypoints, { seed = 0, salt = 511, loopPeriod = null, dwell = 7.5, move = null, vigor = 1 } = {}) {
  const n = waypoints.length;
  if (!n) return [0, 0, 0];
  if (n === 1) return waypoints[0];
  const loop = loopPeriod > 0;
  const count = loop ? Math.max(n, Math.round(loopPeriod / Math.max(2.5, dwell))) : 0;
  const step = loop ? loopPeriod / count : Math.max(2.5, dwell);
  const tv = loop ? wrapLoop(t, loopPeriod) : t;
  const pick = (i) => {
    const m = loop ? ((i % count) + count) % count : i;
    const prev = loop ? (((m - 1) % count) + count) % count : m - 1;
    const h = hashSeed(seed, salt + m * 67) % n;
    const hp = hashSeed(seed, salt + prev * 67) % n;
    return h === hp ? (h + 1) % n : h;
  };
  const f = tv / step;
  const seg = Math.floor(f);
  const frac = f - seg;
  const a = waypoints[pick(seg)];
  const b = waypoints[pick(seg + 1)];
  const share = move ?? Math.min(0.5, planHeadTurnDuration(Math.hypot(b[0] - a[0], b[1] - a[1]), { vigor }) / step);
  const w = !(share > 0) || frac <= 1 - share ? 0 : quintic((frac - (1 - share)) / share);
  return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
}

/**
 * Social acknowledgement: brief glance toward a partner, subtle nod, and optional hand lift.
 */
export function evalIdleAcknowledge(
  t,
  {
    start = 0,
    duration = 2.6,
    loopPeriod = null,
    yaw = 0.46,
    pitch = -0.13,
    nod = 0.11,
    roll = 0.035,
    torsoShare = 0.24,
    hand = 'right',
    handLift = 0.026,
    intensity = 1,
    style = 'thank_you',
  } = {},
) {
  let age = t - start;
  if (loopPeriod > 0) {
    age = wrapLoop(t, loopPeriod) - wrapLoop(start, loopPeriod);
    if (age < 0) age += loopPeriod;
  }
  const none = {
    active: false,
    weight: 0,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    torsoYaw: 0,
    torsoPitch: 0,
    handLift: 0,
    hand,
  };
  if (intensity <= 1e-6 || age <= 0 || age >= duration) return none;
  const u = age / duration;
  const glance = u < 0.28 ? quintic(u / 0.28) : u <= 0.62 ? 1 : 1 - quintic((u - 0.62) / 0.38);
  const nodW =
    u <= 0.22 || u >= 0.72
      ? 0
      : u < 0.445
        ? quintic((u - 0.22) / 0.225)
        : 1 - quintic((u - 0.445) / 0.275);
  const handW =
    hand === 'none' || style === 'quiet_nod' || u <= 0.18 || u >= 0.76
      ? 0
      : u < 0.38
        ? quintic((u - 0.18) / 0.2)
        : u <= 0.52
          ? 1
          : 1 - quintic((u - 0.52) / 0.24);
  const yawK = style === 'quiet_nod' ? 0.55 : style === 'warm_greeting' ? 1.15 : 1;
  const torsoYaw = intensity * yaw * yawK * torsoShare * glance;
  return {
    active: true,
    u,
    weight: Math.max(glance, nodW, handW) * intensity,
    headYaw: intensity * yaw * yawK * glance - torsoYaw,
    headPitch: intensity * (pitch * glance + nod * nodW),
    headRoll: intensity * Math.sign(yaw || 1) * roll * glance,
    torsoYaw,
    torsoPitch: intensity * (-0.025 * glance + 0.018 * nodW),
    handLift: intensity * handLift * handW * (style === 'warm_greeting' ? 1.45 : 1),
    hand,
  };
}

/**
 * Full living idle profile for a posture preset at time `t` (seconds).
 *
 * Uses `evalBreathCycle` for physiological asymmetric respiration (~41% inhale / ~59% passive
 * exhale) with exertion, speech-phrase readiness, and `wristLock` tabletop grounding, plus
 * `distributeSpine` for White & Panjabi 3-bone spine allocation.
 *
 * @param {string} [presetName='standing_contemplative']
 * @param {number} [t=0]
 * @param {object} [opts] - `{ seed, personality, loopPeriod, amp, side, partnerYaw, acknowledge,
 *   exertionFn, phraseStarts, phraseDurations, wristLock, scale }`
 */
export function evalIdleProfile(presetName = 'standing_contemplative', t = 0, opts = {}) {
  const key = IDLE_PRESETS[presetName] ? presetName : 'standing_contemplative';
  const spec = IDLE_PRESETS[key];
  const {
    seed = 0,
    personality = spec.personality,
    loopPeriod = null,
    amp = 1,
    side = null,
    partnerYaw = 0,
    acknowledge = null,
    exertionFn = null,
    phraseStarts = null,
    phraseDurations = null,
    wristLock = Boolean(spec.wristLock),
    scale = 1.0,
  } = opts;
  const a = clamp(amp, 0, 1.5);
  const persona = resolveIdlePersona(seed, personality);
  const tv = loopPeriod > 0 ? wrapLoop(t, loopPeriod) : t;
  const sd = side === 1 || side === -1 ? side : persona.side;
  const osc = (salt, freqHz, phase, time = tv, weights) =>
    evalIdleOscillator(time, {
      seed,
      salt,
      loopPeriod,
      freqHz,
      phase,
      ...(weights ? { ratios: [1, 1.98, 2.97], weights } : {}),
    });

  // Snap fundamental breath frequency to exact integer cycles when looping seamlessly.
  const rawBreathHz = spec.breathHz * persona.breathRate;
  const breathHz = loopPeriod > 0 ? Math.max(1, Math.round(rawBreathHz * loopPeriod)) / loopPeriod : rawBreathHz;
  const phaseOffset = persona.u[0];
  const breathCycle = evalBreathCycle(tv, {
    rateHz: breathHz,
    phaseOffset,
    exertionFn: loopPeriod > 0 ? null : exertionFn,
    phraseStarts: loopPeriod > 0 ? null : phraseStarts,
    phraseDurations: loopPeriod > 0 ? null : phraseDurations,
    wristLock,
    scale,
  });
  const breathCycleLag = evalBreathCycle(tv - 0.16, {
    rateHz: breathHz,
    phaseOffset,
    exertionFn: loopPeriod > 0 ? null : exertionFn,
    phraseStarts: loopPeriod > 0 ? null : phraseStarts,
    phraseDurations: loopPeriod > 0 ? null : phraseDurations,
    wristLock,
    scale,
  });

  // Centered [-1, 1] respiratory signal derived from asymmetric evalBreathCycle.
  const breath = 2 * breathCycle.breath - 1;
  const breathLag = 2 * breathCycleLag.breath - 1;

  const sighEvent = evalIdleEvents(tv, {
    seed,
    salt: 211,
    loopPeriod,
    period: 22 / Math.max(0.7, persona.breathRate),
    duty: 0.22,
    rise: 0.34,
    fall: 0.48,
    chance: 0.85,
  });
  const sigh = sighEvent.weight * sin(pi * sighEvent.u) * persona.sighDepth;
  const slow = osc(37, 0.062 * persona.gazeRate, persona.phases[1]);
  const shift =
    (Math.tanh(1.55 * osc(53, 0.052 * persona.gestureFreq, persona.phases[2])) / Math.tanh(1.55)) *
    persona.weightShiftAmp;

  const points = spec.gaze(sd, partnerYaw);
  const dwell = spec.dwell * persona.dwellScale;
  const now = evalDwellGaze(tv, points, { seed, loopPeriod, dwell, vigor: persona.gazeRate });
  const lag = evalDwellGaze(tv - 0.14, points, { seed, loopPeriod, dwell, vigor: persona.gazeRate });
  const microYaw = 0.022 * persona.gazeAmp * osc(613, 0.13 * persona.gazeRate, persona.phases[3]);
  const microPitch = 0.014 * persona.gazeAmp * osc(641, 0.15 * persona.gazeRate, persona.phases[4]);

  // Attentive periodic micro-gaze pulses (e.g., watching a running atelier mechanism).
  let pulseYaw = 0;
  let pulsePitch = 0;
  if (spec.gazePulse) {
    const [pPeriod, pDuty, pChance, pAmp] = spec.gazePulse;
    const pulseEv = evalIdleEvents(tv, {
      seed,
      salt: 677,
      loopPeriod,
      period: pPeriod / Math.max(0.7, persona.gazeRate),
      duty: pDuty,
      rise: 0.25,
      fall: 0.35,
      chance: pChance,
    });
    const pulseSign = pulseEv.variant >= 0.5 ? 1 : -1;
    pulseYaw = pulseEv.weight * sin(pi * pulseEv.u) * pAmp * pulseSign * persona.gazeAmp;
    pulsePitch = pulseEv.weight * sin(pi * pulseEv.u) * pAmp * 0.45 * persona.gazeAmp;
  }

  const [nodPeriod, nodDuty, nodChance, nodCycles, nodAmp] = spec.nod || [14.5, 0.18, 0.65, 1, 0.022];
  const nodEvent = evalIdleEvents(tv, {
    seed,
    salt: 709,
    loopPeriod,
    period: nodPeriod,
    duty: nodDuty,
    rise: 0.26,
    fall: 0.3,
    chance: nodChance,
  });
  const nod = nodEvent.weight * sin(pi * nodCycles * nodEvent.u) * nodAmp * persona.gestureAmp;
  const habitA = evalIdleEvents(tv, {
    seed,
    salt: 821,
    loopPeriod,
    period: 15 / Math.max(0.65, persona.gestureFreq),
    duty: 0.44,
    chance: 0.92,
  });
  const habitB = evalIdleEvents(tv, {
    seed,
    salt: 919,
    loopPeriod,
    period: 18.5 / Math.max(0.65, persona.gestureFreq),
    duty: 0.38,
    chance: 0.86,
  });
  const ack = acknowledge ? evalIdleAcknowledge(tv, { loopPeriod, ...acknowledge }) : evalIdleAcknowledge(-1);
  const quiet = clamp(1 - ack.weight * 0.85);
  const seated = spec.posture === 'seated';
  const share = spec.torsoShare ?? (seated ? 0.26 : 0.22);
  const yawNow = (now[0] * persona.gazeAmp + microYaw + pulseYaw) * quiet;
  const yawLag = (lag[0] * persona.gazeAmp + microYaw + pulseYaw * 0.6) * quiet;
  const lean = seated ? 0.028 * slow : 0.012 * slow;

  const torsoPitch =
    spec.torsoPitch +
    persona.pitchBias +
    a * (lean + breathCycle.thoracicPitch * persona.breathAmp - 0.028 * sigh) +
    ack.torsoPitch;
  const torsoYaw = a * (yawLag * share + 0.012 * shift * (seated ? 0.35 : 1)) + ack.torsoYaw;
  const torsoRoll = a * ((seated ? 0.014 * slow : -0.022 * shift) + 0.006 * sin(persona.phases[5] + breath));
  const shoulderBreath = a * (breathCycle.clavicleLift * persona.breathAmp + 0.0024 * scale * sigh);
  const chestLift = a * (breathCycle.chestExpansion * persona.breathAmp + breathCycle.clavicleLift * 0.5 + 0.0065 * sigh);

  const headPitch =
    spec.headPitch +
    a *
      ((now[1] * persona.gazeAmp + microPitch + pulsePitch) * quiet +
        0.012 * persona.breathAmp * breathLag +
        breathCycle.headReadinessPitch +
        0.02 * sigh +
        nod * quiet) +
    ack.headPitch;
  const headYaw = a * (yawNow - yawLag * share) + ack.headYaw;
  const headRoll = a * (now[2] * persona.gazeAmp * quiet + 0.012 * osc(769, 0.09, persona.phases[6])) + ack.headRoll;

  const spineDistribution = distributeSpine(torsoPitch, torsoYaw, torsoRoll, {
    gazeStabilize: 0,
    pitchWeights: [0.42, 0.58, 0.0],
    yawWeights: [0.14, 0.86, 0.0],
    rollWeights: [0.35, 0.65, 0.0],
  });

  return {
    preset: key,
    posture: spec.posture,
    t: tv,
    persona,
    side: sd,
    breath: breath * a * persona.breathAmp,
    breathCycle,
    shoulderBreath,
    wristLocked: breathCycle.wristLocked,
    sigh: sigh * a,
    weightShift: shift * a * (spec.weightShift || 0),
    slow: slow * a,
    torso: {
      pitch: torsoPitch,
      yaw: torsoYaw,
      roll: torsoRoll,
      chestLift,
      shoulderBreath,
    },
    head: {
      pitch: headPitch,
      yaw: headYaw,
      roll: headRoll,
    },
    spineDistribution,
    habits: {
      primary: habitA.weight * a * quiet,
      primaryU: habitA.u,
      primaryVariant: habitA.variant,
      secondary: habitB.weight * a * quiet,
      secondaryU: habitB.u,
      secondaryVariant: habitB.variant,
    },
    ankle: seated
      ? {
          left: a * 0.028 * Math.max(0, osc(1151, 0.068, persona.phases[7])),
          right: a * 0.028 * Math.max(0, -osc(1187, 0.059, persona.phases[8])),
        }
      : { left: 0, right: 0 },
    ack,
  };
}

export const idleEngine = Object.freeze({
  IDLE_PRESETS,
  EXTENDED_IDLE_PRESETS,
  ALL_IDLE_PRESETS,
  IDLE_PERSONALITIES,
  resolveIdlePersona,
  evalIdleOscillator,
  evalIdleWindow,
  evalIdleEvents,
  evalDwellGaze,
  evalIdleAcknowledge,
  evalIdleProfile,
  evalBreathCycle,
});
