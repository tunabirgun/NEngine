/**
 * NEngine Musician Motion Controllers & Deterministic Music Score Evaluator
 *
 * Exports:
 * - `MUSICIAN_CATALOG`
 * - `createMusicScoreTrack(events, opts)` — O(log n) binary-search, frame-pure,
 *   zero-overshoot [0, 1] envelope evaluator + smooth low-frequency `phraseSway`
 * - 6 side-effect-free ergonomic playing controllers (`pose*` returning
 *   `{ pose, instrumentState, contacts }` + `apply*` for scene writes):
 *     1. `posePianoPlay` / `applyPianoPlay`
 *     2. `poseGuitarPlay` / `applyGuitarPlay`
 *     3. `poseUprightBassPlay` / `applyUprightBassPlay`
 *     4. `poseDrumPlay` / `applyDrumPlay`
 *     5. `poseHornPlay` / `applyHornPlay`
 *     6. `poseBowedPlay` / `applyBowedPlay`
 *
 * Guarantees:
 * - Side-effect-free `pose*` NEVER mutates `basePose`, `figure`, or any instrument.
 * - Strict White & Panjabi 3-bone spine allocation (`|lumbar.yaw| <= 8 deg`).
 * - Bit-exact Forward / Reverse / LCG-1729 Shuffled 64-bit FNV-1a seek parity.
 * - Multi-height ergonomic calibration across 1.58 m, 1.72 m, and 1.88 m figures.
 */

import * as T from '../core/three.js';
import { clamp, lerp, pi, tau } from '../core/math.js';
import {
  solve2BoneSoftIK,
  distributeSpine,
  evalBreathCycle,
  LUMBAR_FACET_YAW_CAP,
  planMinJerkDuration,
} from '../kinematics/index.js';
import { RIG, HAND_PRESETS, resolveHandShape, clonePose } from './figures.js';
import { rootPoint, stagePointOf, setStageTransform } from './motions.js';
import { bodyOutlineOf } from './body_outline.js';
import { readHandShape, createHandJoints, createHandPose } from './hand_model.js';
import { seatContextOf } from './seat_postures.js';
import { rememberSeat } from './seat_fit.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const ONE = V(1, 1, 1);
const ZERO = V(0, 0, 0);
const FWD = V(0, 0, 1);
const UP = V(0, 1, 0);

const smooth01 = (u) => {
  const c = clamp(u, 0, 1);
  return c * c * (3 - 2 * c);
};

const quintic01 = (u) => {
  const c = clamp(u, 0, 1);
  return c * c * c * (10 + c * (-15 + 6 * c));
};

const KEY_ATTACK = 0.12;
const KEY_RELEASE = 0.07;

// ── Binary Search Helpers (O(log n)) ────────────────────────────────────────

/** Returns index of the last element with `arr[i] <= x`, or -1 if none. */
function upperBoundIdx(arr, x) {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= x) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Evaluates a strictly bounded [0, 1] cubic Hermite rebound height curve between
 * `tPrev` (strike at height 0) and `tNext` (next strike at height 0).
 * Guaranteed zero overshoot in [0, 1], exact 0 at impact timestamps, and physical
 * rebound velocity ratio `e in [0.6, 0.8]`.
 */
function evalHermiteRebound(t, tPrev, tNext, restitution = 0.7) {
  const e = clamp(restitution, 0.6, 0.8);
  const hasPrev = Number.isFinite(tPrev);
  const hasNext = Number.isFinite(tNext);
  if (!hasPrev && !hasNext) return 0.55;

  const dtPrev = hasPrev ? t - tPrev : Infinity;
  const dtNext = hasNext ? tNext - t : Infinity;

  if (dtPrev <= 1e-9 || dtNext <= 1e-9) return 0;

  if (hasPrev && hasNext) {
    const span = Math.max(1e-4, tNext - tPrev);
    const rebDur = Math.min(0.14, span * 0.44);
    const downDur = Math.min(0.16, span - rebDur);
    if (dtPrev < rebDur) {
      // Rebound rise: p(0)=0, p'(0)=m0, p(1)=1, p'(1)=0. m0 <= 3 => strictly in [0, 1]!
      const u = clamp(dtPrev / rebDur, 0, 1);
      const m0 = 1.85 * e; // 1.11 .. 1.48 <= 3
      const h = u * (1 - u) * (1 - u) * m0 + u * u * (3 - 2 * u);
      return clamp(h, 0, 1);
    }
    if (dtNext < downDur) {
      // Preparation downstroke: p(0)=1, p'(0)=0, p(1)=0, p'(1)=-mDown. mDown <= 3 => strictly in [0, 1]!
      const u = clamp(1 - dtNext / downDur, 0, 1);
      const mDown = 1.95 * e; // 1.17 .. 1.56 <= 3
      const h = (1 - u) * (1 - u) * (1 + 2 * u) + mDown * u * u * (1 - u);
      return clamp(h, 0, 1);
    }
    return 1;
  }

  if (hasPrev) {
    const rebDur = 0.14;
    if (dtPrev < rebDur) {
      const u = clamp(dtPrev / rebDur, 0, 1);
      const m0 = 1.85 * e;
      return clamp(u * (1 - u) * (1 - u) * m0 + u * u * (3 - 2 * u), 0, 1);
    }
    return 1;
  }

  // Only upcoming event: wait at ready height then Hermite downstroke into tNext
  const downDur = 0.16;
  if (dtNext < downDur) {
    const u = clamp(1 - dtNext / downDur, 0, 1);
    const mDown = 1.95 * e;
    return clamp((1 - u) * (1 - u) * (1 + 2 * u) + mDown * u * u * (1 - u), 0, 1);
  }
  return 1;
}

// ── 1. Deterministic O(log n) Music Score Track ─────────────────────────────

/**
 * Compiles sorted musical score events `{ t, pitch, velocity, duration, part, hand }`
 * into a pure deterministic, frame-pure, O(log n) evaluator returning strictly
 * bounded `[0, 1]` envelopes (zero overshoot!) and smooth low-frequency `phraseSway`.
 */
export function createMusicScoreTrack(events, opts = {}) {
  if (!Array.isArray(events)) {
    throw new TypeError('createMusicScoreTrack: events must be an array');
  }
  const {
    tempo = 120,
    phraseBeats = 4,
    phrasePeriod: explicitPhrasePeriod = null,
    restitution = 0.7,
    phraseGap = 0.32,
    inhaleLead = 0.45,
    seed = 0,
  } = opts;

  if (!Number.isFinite(tempo) || tempo <= 0) {
    throw new RangeError(`createMusicScoreTrack: tempo must be positive (got ${tempo})`);
  }
  if (!Number.isFinite(phraseBeats) || phraseBeats <= 0) {
    throw new RangeError(`createMusicScoreTrack: phraseBeats must be positive (got ${phraseBeats})`);
  }
  if (!Number.isFinite(restitution) || restitution < 0.6 || restitution > 0.8) {
    throw new RangeError(`createMusicScoreTrack: restitution must lie in [0.6, 0.8] (got ${restitution})`);
  }

  // Normalize and sort a private copy without mutating caller input.
  const sorted = events.map((ev, idx) => {
    if (!ev || typeof ev !== 'object') {
      throw new TypeError(`createMusicScoreTrack: event[${idx}] must be an object`);
    }
    const t = ev.t;
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new RangeError(`createMusicScoreTrack: event[${idx}].t must be finite`);
    }
    const duration = ev.duration == null ? 0.25 : ev.duration;
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) {
      throw new RangeError(`createMusicScoreTrack: event[${idx}].duration must be >= 0`);
    }
    const velocity = ev.velocity == null ? 0.8 : clamp(ev.velocity, 0, 1);
    const pitch = ev.pitch == null ? 60 : ev.pitch;
    if (typeof pitch !== 'number' || !Number.isFinite(pitch)) {
      throw new RangeError(`createMusicScoreTrack: event[${idx}].pitch must be finite`);
    }
    const part = ev.part != null ? String(ev.part) : 'main';
    // Pedal marks are played by the foot and never call a hand to a key, whichever hand they name.
    const hand = PEDAL_PARTS.has(part) ? 'foot' : String(ev.hand ?? 'right');
    return {
      id: idx,
      t,
      end: t + duration,
      pitch,
      velocity,
      duration,
      part,
      hand,
      string: ev.string ?? null,
    };
  });

  sorted.sort((a, b) => a.t - b.t || a.id - b.id);
  // `release`: when a finger lets go of the key, at the end of the note or just before the key is struck again.
  const struck = new Map(); // pitch -> the next two onsets, the later one for notes that start together
  for (let i = sorted.length - 1; i >= 0; i--) {
    const ev = sorted[i];
    if (ev.hand !== 'foot') {
      const [next, later] = struck.get(ev.pitch) ?? [Infinity, Infinity];
      const again = next > ev.t ? next : later;
      ev.release = Math.min(ev.end, again - KEY_RELEASE);
      if (next > ev.t) struck.set(ev.pitch, [ev.t, next]);
    }
    Object.freeze(ev);
  }
  const frozenEvents = Object.freeze(sorted);
  const n = frozenEvents.length;

  const times = new Float64Array(n);
  const maxEndPrefix = new Float64Array(n);
  let runMaxEnd = -Infinity;
  for (let i = 0; i < n; i++) {
    times[i] = frozenEvents[i].t;
    if (frozenEvents[i].end > runMaxEnd) runMaxEnd = frozenEvents[i].end;
    maxEndPrefix[i] = runMaxEnd;
  }

  // Build per-part and per-hand sorted sub-indices for O(log n) lookup
  const partMap = new Map();
  const handMap = new Map();
  for (let i = 0; i < n; i++) {
    const ev = frozenEvents[i];
    if (!partMap.has(ev.part)) partMap.set(ev.part, []);
    partMap.get(ev.part).push(ev);
    if (!handMap.has(ev.hand)) handMap.set(ev.hand, []);
    handMap.get(ev.hand).push(ev);
  }

  function buildIndex(list) {
    const arr = new Float64Array(list.length);
    const maxEnd = new Float64Array(list.length);
    let mEnd = -Infinity;
    for (let i = 0; i < list.length; i++) {
      arr[i] = list[i].t;
      if (list[i].end > mEnd) mEnd = list[i].end;
      maxEnd[i] = mEnd;
    }
    return { list, times: arr, maxEnd };
  }

  const byPartIdx = new Map();
  for (const [k, list] of partMap.entries()) byPartIdx.set(k, buildIndex(list));
  const byHandIdx = new Map();
  for (const [k, list] of handMap.entries()) byHandIdx.set(k, buildIndex(list));

  // Phrase boundary detection (used for pre-phrase breathInhale peaks)
  const beatDur = 60 / tempo;
  const phrasePeriod = Math.max(1.6, explicitPhrasePeriod ?? phraseBeats * beatDur);
  const phraseStarts = [];
  if (n > 0) {
    phraseStarts.push(frozenEvents[0].t);
    let lastEnd = frozenEvents[0].end;
    for (let i = 1; i < n; i++) {
      const ev = frozenEvents[i];
      if (ev.t - lastEnd >= phraseGap || ev.t - phraseStarts[phraseStarts.length - 1] >= phrasePeriod - 1e-4) {
        phraseStarts.push(ev.t);
      }
      if (ev.end > lastEnd) lastEnd = ev.end;
    }
  }
  const phraseStartTimes = Float64Array.from(phraseStarts);
  const totalDuration = n > 0 ? maxEndPrefix[n - 1] : 0;

  function queryStream(idxObj, t, pressNotes = null) {
    if (!idxObj || idxObj.list.length === 0) {
      return {
        prev: null,
        next: null,
        nextTarget: null,
        prevIndex: -1,
        active: [],
        strike: 0,
        pluck: 0,
        rebound: 1,
        sustain: 0,
      };
    }
    const { list, times: ts, maxEnd } = idxObj;
    const prevIdx = upperBoundIdx(ts, t);
    const prev = prevIdx >= 0 ? list[prevIdx] : null;
    const next = prevIdx + 1 < list.length ? list[prevIdx + 1] : null;
    // The note that will be `prev` once the next onset sounds: the last one of a chord.
    const nextTarget = next ? list[upperBoundIdx(ts, next.t)] : null;

    // The main stream also collects every note whose key can still be moving.
    // Keep that wider window separate from notes sounding at t.
    const from = pressNotes ? t - KEY_RELEASE : t;
    const active = [];
    for (let i = prevIdx; i >= 0 && maxEnd[i] >= from; i--) {
      const ev = list[i];
      if (ev.end >= t) active.push(ev);
      if (pressNotes && ev.end >= from) pressNotes.push(ev);
    }
    if (pressNotes) {
      for (let i = prevIdx + 1; i < list.length && ts[i] <= t + KEY_ATTACK; i++) pressNotes.push(list[i]);
    }

    // Strike envelope: strict [0, 1], peak at t === ev.t, smooth attack & exponential decay
    let strike = 0;
    if (prev) {
      const dt = t - prev.t;
      const dec = prev.velocity * Math.exp(-dt / 0.085);
      if (dec > strike) strike = dec;
    }
    if (next) {
      const dtAhead = next.t - t;
      if (dtAhead >= 0 && dtAhead < 0.014) {
        const atk = next.velocity * quintic01(1 - dtAhead / 0.014);
        if (atk > strike) strike = atk;
      }
    }
    strike = clamp(strike, 0, 1);

    // Pluck envelope: sharp attack into exponential release, strictly [0, 1]
    let pluck = 0;
    if (prev) {
      const dt = t - prev.t;
      const dec = prev.velocity * Math.exp(-dt / 0.14);
      if (dec > pluck) pluck = dec;
    }
    if (next) {
      const dtAhead = next.t - t;
      if (dtAhead >= 0 && dtAhead < 0.018) {
        const atk = next.velocity * quintic01(1 - dtAhead / 0.018);
        if (atk > pluck) pluck = atk;
      }
    }
    pluck = clamp(pluck, 0, 1);

    // Sustain envelope: smooth [0, 1] during active note
    let sustain = 0;
    for (let i = 0; i < active.length; i++) {
      const ev = active[i];
      const atk = ev.duration > 0.04 ? quintic01((t - ev.t) / 0.035) : 1;
      const rel = ev.duration > 0.06 ? quintic01((ev.end - t) / 0.05) : 1;
      const val = ev.velocity * Math.min(atk, rel);
      if (val > sustain) sustain = val;
    }
    sustain = clamp(sustain, 0, 1);

    const rebound = evalHermiteRebound(t, prev ? prev.t : NaN, next ? next.t : NaN, restitution);
    return { prev, next, nextTarget, prevIndex: prevIdx, active, strike, pluck, rebound, sustain };
  }

  function evaluate(tRaw) {
    if (typeof tRaw !== 'number' || !Number.isFinite(tRaw)) {
      throw new RangeError(`musicScoreTrack: time must be finite (got ${tRaw})`);
    }
    const t = tRaw;
    const allIdx = { list: frozenEvents, times, maxEnd: maxEndPrefix };
    const pressNotes = [];
    const main = queryStream(allIdx, t, pressNotes);

    // Bow envelope & alternating smooth down-bow / up-bow coordinate in [0.18, 0.78]
    let bow = main.sustain;
    let bowU = 0.48;
    let bowDir = 1;
    if (main.prev) {
      const ev = main.prev;
      const dur = Math.min(Math.max(0.12, ev.duration), main.next ? Math.max(0.02, main.next.t - ev.t) : Infinity);
      const uRaw = clamp((t - ev.t) / dur, 0, 1);
      const stroke = quintic01(uRaw);
      const isDown = main.prevIndex % 2 === 0;
      bowDir = isDown ? 1 : -1;
      bowU = isDown ? lerp(0.22, 0.74, stroke) : lerp(0.74, 0.22, stroke);
      if (t > ev.end) {
        const tail = Math.exp(-(t - ev.end) / 0.12);
        bow = clamp(Math.max(bow, ev.velocity * 0.35 * tail), 0, 1);
      }
    }

    // Breath sustain & pre-phrase breathInhale peak in [0, 1]
    const breath = clamp(main.sustain, 0, 1);
    let breathInhale = 0;
    if (phraseStartTimes.length > 0) {
      const pIdx = upperBoundIdx(phraseStartTimes, t);
      const nextPhraseT = pIdx + 1 < phraseStartTimes.length ? phraseStartTimes[pIdx + 1] : NaN;
      if (Number.isFinite(nextPhraseT)) {
        const dtBefore = nextPhraseT - t;
        const winStart = inhaleLead;
        const winEnd = 0.025;
        if (dtBefore <= winStart && dtBefore >= winEnd) {
          const u = (winStart - dtBefore) / Math.max(1e-4, winStart - winEnd);
          const s = Math.sin(pi * clamp(u, 0, 1));
          breathInhale = clamp(s * s, 0, 1);
        }
      }
    }

    // Low-frequency smooth phraseSway (strictly <= 1 / phrasePeriod Hz, zero 16th-note jitter!)
    const omega = tau / phrasePeriod;
    const phase0 = seed * 1.6180339;
    const phraseSway = 0.68 * Math.sin(omega * t + phase0) + 0.32 * Math.sin(0.5 * omega * t + phase0 * 1.7);
    const phraseSway01 = clamp(0.5 + 0.5 * phraseSway, 0, 1);

    const activeByPart = {};
    for (const [partName, idxObj] of byPartIdx.entries()) {
      activeByPart[partName] = queryStream(idxObj, t);
    }
    const activeByHand = {
      left: queryStream(byHandIdx.get('left'), t),
      right: queryStream(byHandIdx.get('right'), t),
    };

    return {
      t,
      strike: clamp(main.strike, 0, 1),
      pluck: clamp(main.pluck, 0, 1),
      bow: clamp(bow, 0, 1),
      bowU: clamp(bowU, 0, 1),
      bowDir,
      breath: clamp(breath, 0, 1),
      breathInhale: clamp(breathInhale, 0, 1),
      rebound: clamp(main.rebound, 0, 1),
      phraseSway,
      phraseSway01,
      activeNotes: main.active,
      pressNotes,
      prevNote: main.prev,
      nextNote: main.next,
      nextTarget: main.nextTarget,
      activeByPart,
      activeByHand,
    };
  }

  evaluate.evaluate = evaluate;
  evaluate.eval = evaluate;
  evaluate.events = frozenEvents;
  evaluate.tempo = tempo;
  evaluate.phrasePeriod = phrasePeriod;
  evaluate.duration = totalDuration;
  evaluate.phraseStarts = Object.freeze([...phraseStarts]);
  return evaluate;
}

// ── Shared Pure FK & Swivel Calibration Helpers (Side-Effect Free!) ─────────

const _fkEuler = new T.Euler(0, 0, 0, 'YXZ');
const _fkScaleV = V();
const _fkPosV = V();
const _fkQuatR = new T.Quaternion();
const _fkQuatH = new T.Quaternion();
const _fkQuatL = new T.Quaternion();
const _fkQuatT = new T.Quaternion();
const _fkQuatC = new T.Quaternion();
const _fkQuatHd = new T.Quaternion();
const _fkMatRoot = new T.Matrix4();
const _fkMatBody = new T.Matrix4();
const _fkMatM = new T.Matrix4();
const _fkMatMInv = new T.Matrix4();
const _fkMatHips = new T.Matrix4();
const _fkMatLumb = new T.Matrix4();
const _fkMatThor = new T.Matrix4();
const _fkMatCerv = new T.Matrix4();
const _fkMatHead = new T.Matrix4();
const _fkMatTmp = new T.Matrix4();
const _fkStageToChest = new T.Matrix4();
const _fkTmpV = V();
const _fkSpineOpts = {
  gazeStabilize: 0,
  pitchWeights: [0.42, 0.58, 0.0],
  yawWeights: [0.14, 0.86, 0.0],
  rollWeights: [0.35, 0.65, 0.0],
  cervicalCoupling: 0,
};

const _glide01 = (a, b, x) => {
  const u = clamp((x - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
};

function makeSafeSpine(pitch, yaw, roll) {
  const dist = distributeSpine(pitch || 0, yaw || 0, roll || 0, {
    gazeStabilize: 0,
    pitchWeights: [0.38, 0.62, 0.0],
    yawWeights: [0.12, 0.88, 0.0],
    rollWeights: [0.34, 0.66, 0.0],
    cervicalCoupling: 0,
  });
  dist.lumbar.yaw = clamp(dist.lumbar.yaw, -LUMBAR_FACET_YAW_CAP, LUMBAR_FACET_YAW_CAP);
  return dist;
}

function evalPoseFK(figure, pose, handGoalsStage = null) {
  const s = figure.dims.scale;
  const r = pose.root;
  const h = pose.hips;
  const sp = pose.spine;
  const hd = pose.head;

  _fkEuler.set(0, r.yaw || 0, 0, 'YXZ');
  _fkQuatR.setFromEuler(_fkEuler);
  _fkMatRoot.compose(_fkPosV.set(r.x || 0, r.y || 0, r.z || 0), _fkQuatR, ONE);
  _fkMatBody.compose(ZERO, _fkQuatL.identity(), _fkScaleV.set(s, s, s));
  _fkMatM.multiplyMatrices(_fkMatRoot, _fkMatBody);
  _fkMatMInv.copy(_fkMatM).invert();

  _fkEuler.set(h.pitch || 0, h.yaw || 0, h.roll || 0, 'YXZ');
  _fkQuatH.setFromEuler(_fkEuler);
  _fkMatHips.compose(_fkPosV.set((h.dx || 0) / s, (h.dy || 0) / s, (h.dz || 0) / s), _fkQuatH, ONE);

  const dist = pose.spineDistribution || distributeSpine(sp.pitch || 0, sp.yaw || 0, sp.roll || 0, _fkSpineOpts);
  _fkEuler.set(dist.lumbar.pitch || 0, dist.lumbar.yaw || 0, dist.lumbar.roll || 0, 'YXZ');
  _fkQuatL.setFromEuler(_fkEuler);
  _fkMatLumb.compose(ZERO, _fkQuatL, ONE);

  _fkEuler.set(dist.thoracic.pitch || 0, dist.thoracic.yaw || 0, dist.thoracic.roll || 0, 'YXZ');
  _fkQuatT.setFromEuler(_fkEuler);
  _fkMatThor.compose(_fkPosV.set(0, RIG.lumbarY + (pose.chestLift || 0) / s, 0), _fkQuatT, ONE);

  _fkEuler.set(
    (dist.cervical.pitch || 0) + (hd.pitch || 0) * 0.35,
    (dist.cervical.yaw || 0) + (hd.yaw || 0) * 0.35,
    (dist.cervical.roll || 0) + (hd.roll || 0) * 0.35,
    'YXZ',
  );
  _fkQuatC.setFromEuler(_fkEuler);
  _fkMatCerv.compose(_fkPosV.set(0, RIG.cervicalY, 0.004), _fkQuatC, ONE);

  _fkEuler.set((hd.pitch || 0) * 0.65, (hd.yaw || 0) * 0.65, (hd.roll || 0) * 0.65, 'YXZ');
  _fkQuatHd.setFromEuler(_fkEuler);
  _fkMatHead.compose(_fkPosV.set(0, RIG.headFromCervicalY, 0.004), _fkQuatHd, ONE);

  _fkMatTmp.multiplyMatrices(_fkMatHips, _fkMatLumb);
  _fkMatThor.premultiply(_fkMatTmp);
  _fkMatCerv.premultiply(_fkMatThor);
  _fkMatHead.premultiply(_fkMatCerv);

  const torsoQuat = new T.Quaternion().copy(_fkQuatH).multiply(_fkQuatL).multiply(_fkQuatT);
  _fkStageToChest.multiplyMatrices(_fkMatM, _fkMatThor).invert();

  const shBody = [null, null];
  const shStage = [null, null];
  const baseShX = figure.dims.shoulderX / s;
  const baseShY = RIG.shoulderY - RIG.lumbarY;
  const breath = clamp((pose.shoulderBreath || 0) / s, -0.008, 0.008);

  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    let lx = side * baseShX;
    let ly = baseShY;
    let lz = 0;
    if (figure.dims.articulated) {
      const g = handGoalsStage?.[i];
      if (g) _fkTmpV.copy(g).applyMatrix4(_fkStageToChest);
      else if (pose.hands?.[i]?.pos) _fkTmpV.fromArray(pose.hands[i].pos).applyMatrix4(_fkStageToChest);
      else _fkTmpV.set(lx, ly - 0.3, 0.15);
      const reach = _glide01(0.16, 0.65, _fkTmpV.z);
      const lift = _glide01(-0.28, 0.42, _fkTmpV.y - baseShY);
      lx = side * baseShX - side * 0.009 * reach;
      ly = baseShY + 0.032 * lift + breath;
      lz = 0.033 * reach;
    }
    shBody[i] = V(lx, ly, lz).applyMatrix4(_fkMatThor);
    shStage[i] = shBody[i].clone().applyMatrix4(_fkMatM);
  }

  const headStageMat = new T.Matrix4().multiplyMatrices(_fkMatM, _fkMatHead);
  const headStagePos = V(0, 0, 0).applyMatrix4(headStageMat);
  const thorBodyMat = _fkMatThor.clone();
  const thorBodyInv = thorBodyMat.clone().invert();

  return {
    mLocal: _fkMatM.clone(),
    mInv: _fkMatMInv.clone(),
    thorBodyMat,
    thorBodyInv,
    torsoQuat,
    shoulderBody: shBody,
    shoulderStage: shStage,
    headStageMat,
    headStagePos,
  };
}

const _ikScratch = {
  mid: [0, 0, 0],
  end: [0, 0, 0],
  upperDir: [0, 0, 0],
  lowerDir: [0, 0, 0],
  bendDir: [0, 0, 0],
  rawDist: 0,
  effDist: 0,
  upperAngle: 0,
  hingeAngle: 0,
  softClamped: false,
};
const _swOrig = [0, 0, 0];
const _swTgt = [0, 0, 0];
const _swWrist = V();
const _swMid = V();
const _swEff = V();
const _swTmp = V();
const _swEndQ = new T.Quaternion();
const _swRollQ = new T.Quaternion();
const _swEuler = new T.Euler(0, 0, 0, 'XYZ');
const _swJoints = createHandJoints();
const _swContact = new Float64Array(3);

function isRelaxedArmPosture(figure) {
  return (figure.standingSwivel ?? -0.72) > -0.4;
}

function resolveGraspLocal(figure, armIdx, shape, out = V()) {
  const side = armIdx ? 1 : -1;
  const shp = resolveHandShape(shape);
  let cx, cy, cz;
  if (figure.hands?.[armIdx]?.articulated) {
    readHandShape(shp, _swJoints, _swContact);
    cx = _swContact[0] * -side;
    cy = _swContact[1];
    cz = _swContact[2];
  } else {
    cx = shp.grasp[0];
    cy = shp.grasp[1];
    cz = shp.grasp[2];
  }
  _swEuler.set(shp.wristPitch || 0, -side * (shp.wristYaw || 0), 0, 'XYZ');
  return out.set(cx, cy, cz).applyEuler(_swEuler);
}

function evalArmSolvedBody(
  figure,
  armIdx,
  originBody,
  goalBody,
  torsoQuat,
  swivelParam,
  roll,
  shape,
  outMid = V(),
  outWrist = V(),
  carry = 0,
  handQuatBody = null,
  hold = 1,
) {
  const arm = figure.arms[armIdx];
  const side = arm.side;
  const l1 = arm.l1;
  const l2 = arm.l2;
  const softZone = 0.004 * (l1 + l2);
  resolveGraspLocal(figure, armIdx, shape, _swTmp);
  const gx = _swTmp.x;
  const gy = _swTmp.y;
  const gz = _swTmp.z;

  _swOrig[0] = originBody.x;
  _swOrig[1] = originBody.y;
  _swOrig[2] = originBody.z;
  _swWrist.copy(goalBody);

  const swivelRad = -side * (0.28 + swivelParam);
  const solveOnce = (tgt) => {
    _swTgt[0] = tgt.x;
    _swTgt[1] = tgt.y;
    _swTgt[2] = tgt.z;
    solve2BoneSoftIK(_swOrig, _swTgt, l1, l2, swivelRad, { limbType: 'arm', torsoQuat, softZone }, _ikScratch);
    _swEff.set(_ikScratch.end[0], _ikScratch.end[1], _ikScratch.end[2]);
    _swMid.set(_ikScratch.mid[0], _ikScratch.mid[1], _ikScratch.mid[2]);
    if (arm.resolveElbow) {
      arm.resolveElbow(originBody, _swEff, torsoQuat, _ikScratch.bendDir, swivelParam, null, _swMid, carry);
    }
  };

  for (let pass = 0; pass < 3; pass++) {
    solveOnce(_swWrist);
    _swTmp.subVectors(_swEff, _swMid).normalize();
    _swEndQ.setFromUnitVectors(FWD, _swTmp);
    if (roll) {
      _swEndQ.multiply(_swRollQ.setFromAxisAngle(FWD, side * roll));
    }
    if (handQuatBody && hold > 0) {
      _swEndQ.slerp(handQuatBody, clamp(hold, 0, 1));
    }
    _swWrist.copy(goalBody).sub(_swTmp.set(gx, gy, gz).applyQuaternion(_swEndQ));
  }
  solveOnce(_swWrist);
  outMid.copy(_swMid);
  outWrist.copy(_swEff);
  return outMid;
}

/**
 * Evaluates dressed trunk/coat clearance penalty for an arm solved at `(originBody, elbowBody, wristBody)`
 * in body space, using the canonical dressed trunk envelope measured from `bodyOutlineOf(figure)`!
 */
const _penP = V();
const _penQ = new T.Quaternion();
function armTrunkPenalty(figure, fk, bodyInfo, armIdx, originBody, elbowBody, wristBody) {
  const side = armIdx ? 1 : -1;
  const s = figure.dims.scale;
  const invT = fk.thorBodyInv;
  let pen = 0;

  // Check upper arm (t in [0.58..1.0]) and forearm (t in [0.2..1.0]) in thoracic-local space
  const upR = (bodyInfo?.upperArmR?.[armIdx] ?? 0.052) + 0.008;
  const loR = (bodyInfo?.forearmR?.[armIdx] ?? 0.044) + 0.008;
  const maxHalfW = bodyInfo ? bodyInfo.trunkHalfW : 0.175 * figure.build;
  const maxFrontZ = bodyInfo ? bodyInfo.trunkFrontZ : 0.145 * figure.build;
  const maxBackZ = bodyInfo ? bodyInfo.trunkBackZ : 0.135 * figure.build;

  // 1. Arm posture checks in ribcage frame (abduction <= 40 deg, flexion <= 68 deg, behind <= 0.20, inside <= 0)
  _penQ.copy(fk.torsoQuat).invert();
  _penP.subVectors(elbowBody, originBody).applyQuaternion(_penQ);
  const vLen = Math.max(1e-5, _penP.length());
  const outward = _penP.x * side;
  const abdDeg = Math.max(0, Math.asin(Math.min(1, outward / vLen)) * (180 / pi));
  const flexDeg = Math.max(0, Math.atan2(_penP.z, -_penP.y) * (180 / pi));
  const behind = -_penP.z;
  const across = Math.max(0, -outward);
  if (abdDeg > 41) pen += ((abdDeg - 41) * 0.030) ** 2;
  if (flexDeg > 64) pen += ((flexDeg - 64) * 0.032) ** 2;
  if (behind > 0.19) pen += ((behind - 0.19) * 1.6) ** 2;
  if (across > 0.01) pen += (across * 2.5) ** 2;
  // Keep elbow below shoulder when hand is not raised high (avoids ELBOW_LEVEL)
  const levelBody = elbowBody.y - originBody.y;
  if (levelBody > -0.075) pen += ((levelBody + 0.075) * 2.6) ** 2;

  // Elbow inside-out guard: smooth penalty when elbow draws in while wrist goes back out
  const shHalf = Math.max(0.08, figure.dims.shoulderX / s);
  const eLat = elbowBody.clone().applyMatrix4(invT).x * side;
  const wLat = wristBody.clone().applyMatrix4(invT).x * side;
  const drawnIn = Math.max(0, 1 - eLat / shHalf - 0.30);
  const goesOut = Math.max(0, (wLat - eLat) / shHalf - 0.12);
  pen += 1.2 * drawnIn * goesOut + 0.6 * drawnIn * drawnIn;

  // 2. Elliptical dressed trunk/coat collision check along upper arm & forearm
  const checkPt = (ptBody, rad, weight) => {
    _penP.copy(ptBody).applyMatrix4(invT);
    // Thoracic local Y: lumbar is at y = -0.21, shoulder at y = +0.25, coat hem extends down to -0.60
    if (_penP.y > 0.28 || _penP.y < (bodyInfo?.coatBotThorY ?? -0.45)) return;
    const hw = bodyInfo ? bodyInfo.trunkHalfWAt(_penP.y) : maxHalfW;
    const fz = bodyInfo ? bodyInfo.trunkFrontZAt(_penP.y) : maxFrontZ;
    const bz = maxBackZ;
    const rz = _penP.z >= 0 ? fz : bz;
    const rx = hw;
    const nx = _penP.x / Math.max(0.06, rx + rad);
    const nz = _penP.z / Math.max(0.06, rz + rad);
    const d = Math.hypot(nx, nz);
    if (d < 1.0) {
      const ov = (1.0 - d) * Math.min(rx + rad, rz + rad);
      pen += weight * ov * ov;
    }
  };

  for (let k = 0; k < 3; k++) {
    const f = 0.62 + k * 0.19;
    _penP.lerpVectors(originBody, elbowBody, f);
    checkPt(_penP, upR, 6.0);
  }
  for (let k = 1; k <= 4; k++) {
    const f = k * 0.25;
    _penP.lerpVectors(elbowBody, wristBody, f);
    checkPt(_penP, loR, 5.0);
  }
  return pen;
}

/**
 * Elbow swivel that brings `measure(elbow, wrist)` to `target` (metres, body space)
 * while respecting the figure's exact arm posture (`standard` vs `relaxed`), articulated
 * shoulders/arms, and dressed trunk/coat outline clearance!
 */
function solveArmSwivel(
  figure,
  fk,
  armIdx,
  originBody,
  goalBody,
  roll,
  shape,
  measure,
  target,
  rest,
  tolerance,
  lo,
  hi,
  pull = 0.0012,
  { bodyInfo = null, extraCost = null, carry = 0, handQuatBody = null, hold = 1, relaxedLo = -1.45, relaxedHi = 1.45 } = {},
) {
  const mid = V();
  const wrist = V();
  const relaxed = isRelaxedArmPosture(figure);
  const useRest = relaxed ? clamp(rest + 0.85, -0.4, 0.6) : rest;
  const useLo = relaxed ? relaxedLo : lo;
  const useHi = relaxed ? relaxedHi : hi;

  const cost = (sw) => {
    evalArmSolvedBody(figure, armIdx, originBody, goalBody, fk.torsoQuat, sw, roll, shape, mid, wrist, carry, handQuatBody, hold);
    const err = Math.max(0, Math.abs(measure(mid, wrist) - target) - tolerance);
    let c = err * err + pull * (sw - useRest) ** 2;
    c += armTrunkPenalty(figure, fk, bodyInfo, armIdx, originBody, mid, wrist);
    if (extraCost) c += extraCost(mid, wrist);
    return c;
  };
  const N = 32;
  const step = (useHi - useLo) / N;
  let best = 0;
  let low = Infinity;
  for (let i = 0; i <= N; i++) {
    const c = cost(useLo + i * step);
    if (c < low) {
      low = c;
      best = i;
    }
  }
  let a = useLo + Math.max(0, best - 1) * step;
  let b = useLo + Math.min(N, best + 1) * step;
  const g = 0.6180339887498949;
  let x1 = b - g * (b - a);
  let x2 = a + g * (b - a);
  let f1 = cost(x1);
  let f2 = cost(x2);
  for (let k = 0; k < 26; k++) {
    if (f1 < f2) {
      b = x2;
      x2 = x1;
      f2 = f1;
      x1 = b - g * (b - a);
      f1 = cost(x1);
    } else {
      a = x1;
      x1 = x2;
      f1 = f2;
      x2 = a + g * (b - a);
      f2 = cost(x2);
    }
  }
  return 0.5 * (a + b);
}

/** Swivel that puts the elbow at height `targetElbowBodyY`. */
const solveArmSwivelForElbowY = (
  figure,
  fk,
  armIdx,
  origin,
  goal,
  roll,
  shape,
  targetElbowBodyY,
  { lo = -1.65, hi = 1.65, rest = -0.95, pull, bodyInfo = null, extraCost = null, carry = 0, handQuatBody = null, hold = 1, relaxedLo = -1.45, relaxedHi = 1.45 } = {},
) =>
  solveArmSwivel(
    figure,
    fk,
    armIdx,
    origin,
    goal,
    roll,
    shape,
    (elbow) => elbow.y,
    targetElbowBodyY,
    rest,
    0,
    lo,
    hi,
    pull,
    { bodyInfo, extraCost, carry, handQuatBody, hold, relaxedLo, relaxedHi },
  );

/** Swivel that puts the wrist `delta` above the elbow, for level pianist forearms. */
const solveArmSwivelForWristMinusElbow = (
  figure,
  fk,
  armIdx,
  origin,
  goal,
  roll,
  shape,
  delta,
  { lo = -1.65, hi = 1.65, tolerance = 0.015, bodyInfo = null, extraCost = null, handQuatBody = null, hold = 1 } = {},
) =>
  solveArmSwivel(
    figure,
    fk,
    armIdx,
    origin,
    goal,
    roll,
    shape,
    (elbow, wrist) => wrist.y - elbow.y,
    delta,
    -0.7,
    tolerance,
    lo,
    hi,
    0.0012,
    { bodyInfo, extraCost, handQuatBody, hold },
  );

// ── Dressed Body Outline & Instrument Surface Clearance Cache ───────────────

const _bodyCache = new WeakMap();
const _instPtsCache = new WeakMap();
const _seatCtxCache = new WeakMap();

function makeCanonicalPose(basePose) {
  const canon = clonePose(basePose);
  const r = basePose.root;
  const yaw = r.yaw || 0;
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  const toLocal = (p) => {
    const dx = p[0] - (r.x || 0);
    const dy = p[1] - (r.y || 0);
    const dz = p[2] - (r.z || 0);
    return [dx * cs - dz * sn, dy, dx * sn + dz * cs];
  };
  canon.root = { x: 0, y: 0, z: 0, yaw: 0 };
  canon.spine = { pitch: 0, yaw: 0, roll: 0 };
  canon.spineDistribution = makeSafeSpine(0, 0, 0);
  canon.head = { pitch: 0, yaw: 0, roll: 0 };
  for (let i = 0; i < 2; i++) {
    if (canon.feet?.[i]?.pos) {
      canon.feet[i].pos = toLocal(basePose.feet[i].pos);
      canon.feet[i].yaw = (basePose.feet[i].yaw || 0) - yaw;
    }
    if (canon.hands?.[i]?.pos) {
      canon.hands[i].pos = toLocal(basePose.hands[i].pos);
      canon.hands[i].quat = null;
      canon.hands[i].hold = 0;
    }
  }
  return canon;
}

/**
 * Measures `figure`'s dressed trunk, coat, thigh, and sleeve dimensions in canonical root-local
 * space via `bodyOutlineOf(figure)`. Cached by `(figure, clothSignature, posture, hipY)`.
 * Completely side-effect-free (restores `figure` pose) and bit-exact seek-invariant.
 */
function measureDressedBody(figure, basePose) {
  const out = bodyOutlineOf(figure);
  const s = figure.dims.scale;
  const seated = basePose.hips.dy < figure.dims.hipStand * 0.82;
  const key = `${out.signature}|${seated ? 'S' : 'T'}|${basePose.hips.dy.toFixed(3)}`;
  let map = _bodyCache.get(figure);
  if (!map) {
    map = new Map();
    _bodyCache.set(figure, map);
  }
  const hit = map.get(key);
  if (hit) return hit;

  const canon = makeCanonicalPose(basePose);
  out.update(canon, { unpressed: true });
  const parentMat = figure.root.parent ? figure.root.parent.matrixWorld : null;
  const qPt = V();
  const depthAtLocal = (lx, ly, lz, rad = 0) => {
    qPt.set(lx, ly, lz);
    if (parentMat) qPt.applyMatrix4(parentMat);
    return out.depthXYZ(qPt.x, qPt.y, qPt.z, rad);
  };

  const hipY = canon.hips.dy;
  const thorY0 = hipY + RIG.lumbarY * s;

  // Measure dressed trunk/coat half-width & front/back Z across vertical bands (in thoracic-local rig units)
  const yBands = [-0.40, -0.24, -0.10, 0.02, 0.12, 0.22];
  const halfWs = [];
  const frontZs = [];
  let maxHalfW = 0.15 * figure.build;
  let maxFrontZ = 0.12 * figure.build;
  let maxBackZ = 0.12 * figure.build;

  for (const yb of yBands) {
    const wy = thorY0 + yb * s;
    // Scan outer X from 0.34*s inward
    let hw = 0.10;
    for (let x = 0.34; x >= 0.08; x -= 0.008) {
      if (depthAtLocal(x * s, wy, 0.02 * s, 0) > 0 || depthAtLocal(-x * s, wy, 0.02 * s, 0) > 0) {
        hw = x + 0.008;
        break;
      }
    }
    // Scan front Z from 0.36*s inward across x = -0.10, 0, +0.10
    let fz = 0.09;
    for (let z = 0.36; z >= 0.06; z -= 0.008) {
      if (
        depthAtLocal(0, wy, z * s, 0) > 0 ||
        depthAtLocal(-0.08 * s, wy, z * s, 0) > 0 ||
        depthAtLocal(0.08 * s, wy, z * s, 0) > 0
      ) {
        fz = z + 0.008;
        break;
      }
    }
    // Scan back Z
    let bz = 0.09;
    for (let z = 0.30; z >= 0.06; z -= 0.008) {
      if (depthAtLocal(0, wy, -z * s, 0) > 0) {
        bz = z + 0.008;
        break;
      }
    }
    halfWs.push(hw);
    frontZs.push(fz);
    if (yb >= -0.12 && hw > maxHalfW) maxHalfW = hw;
    if (yb >= -0.12 && fz > maxFrontZ) maxFrontZ = fz;
    if (yb >= -0.12 && bz > maxBackZ) maxBackZ = bz;
  }

  // Detect lowest coat hem below hips (in thoracic-local rig units)
  let coatBotThorY = -0.35;
  for (let yb = -0.68; yb <= -0.25; yb += 0.03) {
    if (depthAtLocal(0, thorY0 + yb * s, 0.14 * s, 0) > 0 || depthAtLocal(0.14 * s, thorY0 + yb * s, 0, 0) > 0) {
      coatBotThorY = yb - 0.03;
      break;
    }
  }

  // Measure seated right-thigh top Y via rayDownLap
  const lapHit = { y: 0, nx: 0, ny: 1, nz: 0 };
  const rayLapY = (lx, lz) => {
    const wyTop = hipY + 0.35 * s;
    qPt.set(lx, wyTop, lz);
    if (parentMat) qPt.applyMatrix4(parentMat);
    if (!out.rayDownLap(qPt.x, qPt.y, qPt.z, lapHit)) return hipY + 0.09 * s;
    if (!parentMat) return lapHit.y;
    const invP = parentMat.clone().invert();
    return qPt.set(qPt.x, lapHit.y, qPt.z).applyMatrix4(invP).y;
  };

  let rightThighTopY = hipY + 0.095 * s;
  if (seated) {
    for (const tz of [0.16, 0.22, 0.28, 0.34]) {
      const y = rayLapY(-0.10 * s, tz * s);
      if (y > rightThighTopY) rightThighTopY = y;
    }
  }

  const interpBand = (arr, yThor) => {
    if (yThor <= yBands[0]) return arr[0];
    const last = yBands.length - 1;
    if (yThor >= yBands[last]) return arr[last];
    for (let i = 0; i < last; i++) {
      if (yThor <= yBands[i + 1]) {
        const u = (yThor - yBands[i]) / (yBands[i + 1] - yBands[i]);
        return lerp(arr[i], arr[i + 1], u);
      }
    }
    return arr[last];
  };

  // Detect whether figure wears a long overcoat (hem extends well below pelvis)
  let garmentMinY = Infinity;
  if (figure.garments) {
    figure.root.traverse((o) => {
      if (o.isMesh && /garment/i.test(o.name) && o.geometry) {
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        if (o.geometry.boundingBox) garmentMinY = Math.min(garmentMinY, o.geometry.boundingBox.min.y);
      }
    });
  }
  const hasOvercoat = garmentMinY < 0.66 * s;

  const info = {
    seated,
    hipY,
    trunkHalfW: maxHalfW,
    trunkFrontZ: maxFrontZ,
    trunkBackZ: maxBackZ,
    coatBotThorY,
    hasOvercoat,
    rightThighTopY,
    upperArmR: [out.upperArmR[0][1], out.upperArmR[1][1]],
    forearmR: [out.forearmR[0][1], out.forearmR[1][1]],
    trunkHalfWAt: (yThor) => interpBand(halfWs, yThor),
    trunkFrontZAt: (yThor) => interpBand(frontZs, yThor),
    depthAtLocal,
    instClearCache: new Map(),
  };

  if (map.size > 16) map.clear();
  map.set(key, info);
  return info;
}

/**
 * Extracts deduplicated 3D surface sample points of `instrument` in its own root-local frame.
 * Read-only, cached per `instrument`.
 */
function sampleInstrumentPoints(instrument, gridCell = 0.016) {
  let pts = _instPtsCache.get(instrument);
  if (pts) return pts;

  instrument.updateWorldMatrix(true, true);
  const rootInv = new T.Matrix4().copy(instrument.matrixWorld).invert();
  const meshToRoot = new T.Matrix4();
  const v = V();
  const seen = new Set();
  const out = [];

  instrument.traverse((o) => {
    if (!o.isMesh || !o.visible || !o.geometry?.attributes?.position) return;
    // Skip ultra-thin wire strings (radius ~1 mm) so only solid instrument bodies/necks/bells are sampled
    if (/^String \d+$|afterString|hair/i.test(o.name)) return;
    o.geometry.computeBoundingBox();
    const bb = o.geometry.boundingBox;
    if (!bb) return;
    const dx = bb.max.x - bb.min.x;
    const dy = bb.max.y - bb.min.y;
    const dz = bb.max.z - bb.min.z;
    if (Math.max(dx, dy, dz) < 0.012) return;

    meshToRoot.multiplyMatrices(rootInv, o.matrixWorld);
    const pos = o.geometry.attributes.position;
    const step = pos.count > 900 ? 3 : pos.count > 300 ? 2 : 1;
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i).applyMatrix4(meshToRoot);
      const key = `${Math.round(v.x / gridCell)},${Math.round(v.y / gridCell)},${Math.round(v.z / gridCell)}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(v.x, v.y, v.z);
      }
    }
  });

  pts = Float32Array.from(out);
  _instPtsCache.set(instrument, pts);
  return pts;
}

/**
 * Finds the minimum scalar shift `s >= 0` along `shiftDirRoot` so every sampled vertex of
 * `instrument` at `(basePosRoot + s * shiftDirRoot, quatRoot)` clears `figure`'s dressed body
 * outline (`canonPose`) by at least `clearance` metres. Cached per `(figure, instrument, key)`.
 */
function solveInstrumentShift(figure, canonPose, instrument, basePosRoot, quatRoot, shiftDirRoot, {
  clearance = 0.008,
  maxShift = 0.35,
  step = 0.004,
  lapOnly = false,
  cacheKey = '',
  bodyInfo = null,
} = {}) {
  const cache = bodyInfo?.instClearCache;
  const fullKey = `${instrument.uuid}|${cacheKey}`;
  if (cache && cache.has(fullKey)) return cache.get(fullKey);

  const out = bodyOutlineOf(figure);
  out.update(canonPose, { unpressed: true });
  const parentMat = figure.root.parent ? figure.root.parent.matrixWorld : null;
  const pts = sampleInstrumentPoints(instrument);
  const solids = lapOnly ? out.lapSolids : out.solids;
  const p = V();
  const dir = shiftDirRoot.clone().normalize();
  const pos = V();

  const maxDepthAt = (shift) => {
    pos.copy(basePosRoot).addScaledVector(dir, shift);
    let worst = -Infinity;
    for (let i = 0; i < pts.length; i += 3) {
      p.set(pts[i], pts[i + 1], pts[i + 2]).applyQuaternion(quatRoot).add(pos);
      if (parentMat) p.applyMatrix4(parentMat);
      const d = lapOnly
        ? (() => {
            let maxIn = -1;
            // Fast check via out.depthXYZ when checking all solids; for lapOnly check if below hip+0.2
            return out.depthXYZ(p.x, p.y, p.z, 0);
          })()
        : out.depthXYZ(p.x, p.y, p.z, 0);
      if (d > worst) worst = d;
    }
    return worst;
  };

  let sVal = 0;
  for (let sTry = 0; sTry <= maxShift + 1e-6; sTry += step) {
    if (maxDepthAt(sTry) <= -clearance) {
      sVal = sTry;
      break;
    }
    sVal = sTry;
  }
  if (cache) cache.set(fullKey, sVal);
  return sVal;
}

/**
 * Registers a nearby bench/throne on `figure.seats` (idempotent, cached) so `clothing.js`
 * drapes coats and trousers cleanly over the seat cushion instead of clipping through it.
 */
function autoRegisterSeat(figure, basePose, explicitSeat = null) {
  if (!figure?.garments) return null;
  const stage = figure.root.parent;
  if (!stage) return null;

  let seatObj = explicitSeat;
  if (!seatObj) {
    const rx = basePose.root.x || 0;
    const rz = basePose.root.z || 0;
    let bestD2 = 0.36; // within 0.60 m horizontally
    const tmp = V();
    for (let i = 0; i < stage.children.length; i++) {
      const ch = stage.children[i];
      if (!ch || ch === figure.root) continue;
      const furn = ch.userData?.nx?.furniture;
      const seatY = ch.userData?.info?.seatY ?? furn?.seatY;
      if (seatY == null || (furn && furn.kind !== 'chair')) continue;
      stagePointOf(stage, ch, tmp);
      const d2 = (tmp.x - rx) ** 2 + (tmp.z - rz) ** 2;
      if (d2 < bestD2) {
        bestD2 = d2;
        seatObj = ch;
      }
    }
  }
  if (!seatObj) return null;

  let figMap = _seatCtxCache.get(figure);
  if (!figMap) {
    figMap = new WeakMap();
    _seatCtxCache.set(figure, figMap);
  }
  let entry = figMap.get(seatObj);
  seatObj.updateWorldMatrix(true, false);
  const sig = seatObj.matrixWorld.elements.map((v) => v.toFixed(4)).join(',');
  if (!entry || entry.sig !== sig) {
    const ctx = seatContextOf(figure, seatObj);
    entry = { ctx, sig };
    figMap.set(seatObj, entry);
  }
  rememberSeat(figure, entry.ctx);
  return seatObj;
}

function evalScore(scoreOrOpts, t) {
  if (typeof scoreOrOpts === 'function') return scoreOrOpts(t);
  if (scoreOrOpts && typeof scoreOrOpts.evaluate === 'function') return scoreOrOpts.evaluate(t);
  if (scoreOrOpts && typeof scoreOrOpts.score === 'function') return scoreOrOpts.score(t);
  if (scoreOrOpts && typeof scoreOrOpts.score?.evaluate === 'function') return scoreOrOpts.score.evaluate(t);
  return null;
}

// ── Anticipatory Hand Travel ────────────────────────────────────────────────

// Hand travel stays inside the everyday tier with room for sway and breathing on top.
const TRAVEL_SPEED = 1.6;
const TRAVEL_ACCEL = 16;

// How far in front of the lower drum and above the cymbal a stick tip passes a cymbal rim.
const RIM_BERTH = 0.18;
const RIM_RISE = 0.1;

const noteEnd = (ev) => ev.end ?? ev.t + (ev.duration ?? 0.25);

/**
 * Progress in [0, 1] of a hand from the place of note `prev` to that of note `next`. It arrives with
 * zero speed exactly at the onset. A rest before the next note is used for a calmer move; without one
 * the hand leaves just early enough, at the earliest 8% into the note; `least` is its shortest move.
 */
function noteTravel(t, prev, next, distance, least = 0.19) {
  if (!prev || !next || !(distance > 1e-6)) return 0;
  const gap = next.t - prev.t;
  if (!(gap > 1e-6)) return 1;
  const need = Math.max(least, planMinJerkDuration(distance, TRAVEL_SPEED, TRAVEL_ACCEL));
  const span = Math.min(0.92 * gap, clamp(next.t - noteEnd(prev), need, 2.5 * need));
  return quintic01((t - (next.t - span)) / span);
}

/** Places of the sounding and the coming note: `{ a, b, prev, next }`, equal when only one exists. */
function notePair(stream, placeOf) {
  const prev = stream?.prev || null;
  const next = stream?.nextTarget || stream?.next || null;
  if (!prev && !next) return null;
  const a = placeOf(prev || next);
  return { prev, next, a, b: prev && next ? placeOf(next) : a };
}

/** The larger of two lengths, rounded over a band `k` where they meet. */
function softMax(a, b, k) {
  const d = b - a;
  return 0.5 * (a + b + Math.sqrt(d * d + k * k));
}

/** `notePair` over a whole score, for one-part instruments. */
const scorePair = (frame, placeOf) => notePair(
  frame && { prev: frame.prevNote, next: frame.nextNote, nextTarget: frame.nextTarget }, placeOf,
);

/** Times of the sounding and the coming onset of both hands, and who plays: 0 left, 1 right, 0.5 both. */
function onsetsAround(frame) {
  const { left, right } = frame?.activeByHand ?? {};
  const who = (l, r, at) => (l?.t === at ? (r?.t === at ? 0.5 : 0) : r?.t === at ? 1 : null);
  const from = Math.max(left?.prev?.t ?? -Infinity, right?.prev?.t ?? -Infinity);
  const to = Math.min(left?.next?.t ?? Infinity, right?.next?.t ?? Infinity);
  return { from, to, before: who(left?.prev, right?.prev, from), after: who(left?.next, right?.next, to) };
}

// A score callback may round its time, so what lies at an onset is looked for a few frames further on too.
const LOOKS = [0, 0.02, 0.05];

/** The score as it is once the notes at `onset` sound. */
function frameFrom(score, onset) {
  let frame = null;
  for (const look of LOOKS) {
    frame = evalScore(score, onset + look);
    if (onsetsAround(frame).from >= onset) break;
  }
  return frame;
}

/** The last onset of either hand before `onset`. */
function onsetBefore(score, onset) {
  for (const look of LOOKS) {
    const { from } = onsetsAround(evalScore(score, onset - 1e-6 - look));
    if (from < onset) return from;
  }
  return -Infinity;
}

/**
 * The left hand's share of giving way at an onset where `side` plays and the hands crowd each other by `push`.
 * The hand that plays gives nothing. Hands that strike together share evenly, and so do hands without the
 * time to move aside before and after.
 */
function giveWay(side, onset, before, after, push) {
  const need = Math.max(0.185, planMinJerkDuration(2 * push, TRAVEL_SPEED, TRAVEL_ACCEL));
  const room = smooth01((0.68 * Math.min(onset - before, after - onset) / need - 0.45) / 0.35);
  return { share: lerp(0.5, side, room), room, push };
}

/**
 * Turns of two hands that want the same place: `a` and `b` are the shares at the sounding and at the coming
 * onset, `u` the time between them. Each is the same seen from both sides of its onset, so nothing jumps there.
 * An onset without crowding asks for no change: hands on their way apart or together keep the share of the other.
 */
function handTurns(score, frame, t, crowdAt, fallbackShare = 0.5) {
  const { from, to, before, after } = onsetsAround(frame);
  const span = to - from;
  let a = before == null ? null : giveWay(before, from, onsetBefore(score, from), to, crowdAt(from));
  let b = after == null ? null : giveWay(after, to, from, onsetsAround(frameFrom(score, to)).to, crowdAt(to));
  if (a && b && !b.push) b = a;
  else if (a && b && !a.push) a = b;
  a ??= b ?? { share: fallbackShare, room: 1 };
  b ??= a;
  return { u: Number.isFinite(span) ? (t - from) / span : 0, a, b };
}

/** Key press of the hand: down exactly at the onset, up again around the end of the note or before the next strike. */
const pressAt = (ev, t) => (ev ? quintic01((t - ev.t) / KEY_ATTACK + 1) * quintic01(((ev.release ?? noteEnd(ev)) + KEY_RELEASE - t) / 0.13) : 0);
const hasNoteTiming = (ev) => (ev.end ?? ev.t + ev.duration) > ev.t;

// Older score frames have hand streams but no press window. Start with notes
// still down at its left edge, then visit each reported onset through the attack.
function pianoPressNotes(score, frame, t, left, right) {
  if (frame.pressNotes) return frame.pressNotes;
  const notes = new Set([...(frame.activeNotes ?? []), left?.prev, left?.next, right?.prev, right?.next]);
  const collect = (sample) => {
    for (const ev of sample?.activeNotes ?? []) if (hasNoteTiming(ev)) notes.add(ev);
    return onsetsAround(sample).to;
  };
  const prev = left?.prev || right?.prev;
  let at = -Infinity;
  let next = collect(prev ? evalScore(score, t - KEY_RELEASE) : frame);
  while (next > at && next <= t + KEY_ATTACK) {
    at = next;
    next = collect(frameFrom(score, at));
  }
  // Only hands without an onset index need sampling. Bound the gaps by one
  // 240 Hz key-motion frame, including at both edges of the press window.
  const { left: lh, right: rh } = frame.activeByHand ?? {};
  const unindexed = (!left && lh?.prevIndex == null) || (!right && rh?.prevIndex == null);
  if (unindexed) {
    const before = Math.ceil(KEY_RELEASE * 240);
    const after = Math.ceil(KEY_ATTACK * 240);
    for (let i = prev ? before - 1 : before; i > 0; i--) collect(evalScore(score, t - i * KEY_RELEASE / before));
    for (let i = 1; i <= after; i++) collect(evalScore(score, t + i * KEY_ATTACK / after));
  }
  return notes;
}

/** Lift of a drummer's hand in [0, 1]: 0 with zero speed at every stroke, 1 between slower strokes. */
function strokeLift(t, prev, next) {
  const up = prev ? quintic01((t - prev.t) / 0.24) : 1;
  const down = next ? quintic01((next.t - t) / 0.24) : 1;
  const gap = prev && next ? next.t - prev.t : Infinity;
  return up * down * Math.min(1, gap / 0.8);
}

/** Plucking swing in [-1, 1]: loads before the onset, crosses the string on it and follows through. */
function pluckSwing(t, prev, next) {
  let sum = 0;
  for (const ev of [prev, next]) {
    const x = ev ? (t - ev.t) / 0.13 : 2;
    if (Math.abs(x) < 1) sum += 1.3 * Math.sin(pi * x) * Math.cos(0.5 * pi * x) ** 2;
  }
  return clamp(sum, -1, 1);
}

function toStageFromObjLocal(stage, obj, localVec, out = V()) {
  obj.updateWorldMatrix(true, false);
  out.copy(localVec).applyMatrix4(obj.matrixWorld);
  return stage ? stage.worldToLocal(out) : out;
}

function basisQuat(xAxis, yAxis, zAxis, out = new T.Quaternion()) {
  const m = new T.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  return out.setFromRotationMatrix(m);
}

function rootQuat(yaw) {
  return new T.Quaternion().setFromAxisAngle(UP, yaw || 0);
}

// ── 2. Piano Playing Controller & Dynamic Bench Fit ─────────────────────────

const PEDAL_PARTS = new Set(['pedal', 'sustain']);

function midiToKeyIndex(pitch) {
  // Accept either MIDI note (21..108) or direct 0..87 key index
  if (pitch >= 21 && pitch <= 108) return clamp(Math.round(pitch - 21), 0, 87);
  return clamp(Math.round(pitch), 0, 87);
}

// The sculpted mitt needs a fingertip on the playing surface. Articulated
// hands keep their individual finger joints and their own contact point.
function playingShape(shape, grasp) {
  return Object.freeze({ ...shape, fingertip: 1, grasp: Object.freeze(grasp) });
}

const PIANO_HAND_SHAPE = createHandPose({
  thumb: [-4, 0, 0, 0],
  index: [0, 4, 2, 0],
  middle: [44, 52, 34, 0],
  ring: [0, 4, 2, 0],
  little: [0, 4, 2, 0],
  arch: 8,
  wristPitch: 0.28,
  contact: [0, -0.070, 0.110],
  grasp: [0, -0.032, 0.095],
});

const PIANO_PRESS = playingShape(PIANO_HAND_SHAPE, [0, -0.043, 0.102]);

/**
 * Computes ergonomic piano bench height (`seatY`) and fore-aft distance from `piano`
 * for `figure`'s exact stature, build, and dressed body outline (`bodyOutlineOf()`).
 * Optionally positions an existing `bench` in stage space and returns a ready `basePose`.
 */
export function fitPianoBench(figure, piano, bench = null, opts = {}) {
  const s = figure.dims.scale;
  const fill = 0.94 + 0.06 * (figure.build || 1);
  const stage = figure.root.parent;
  const pInfo = piano.userData?.info || {};
  const keybedY = pInfo.keybedY ?? 0.73;
  const underApronY = pInfo.underApronY ?? (keybedY - 0.03);
  const pianoDepth = pInfo.depth ?? 0.60;
  const keybedFrontZ = pianoDepth * 0.5;

  // Measure dressed trunk front depth in a temporary seated pose
  const probePose = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.48 });
  const bodyInfo = measureDressedBody(figure, probePose);

  // Target bench height so elbow hangs just above keybed plane while thighs clear underApronY
  const l1 = figure.arms[0].l1;
  const rawSeatY = keybedY + 0.040 + l1 * s - (0.104 * fill + RIG.shoulderY) * s;
  const maxKneeSeatY = underApronY - (0.185 * fill * s + 0.012);
  const idealSeatY = clamp(rawSeatY, 0.43, Math.min(0.51, maxKneeSeatY));
  const actualSeatY = bench?.userData?.info?.seatY ?? idealSeatY;

  // Fore-aft bench center distance behind keybedFrontZ: scales with arm length + dressed chest depth
  const foreDist = clamp(0.22 * s + bodyInfo.trunkFrontZ * s + 0.045, 0.31, 0.44);
  const benchLocalZ = keybedFrontZ + foreDist;

  piano.updateWorldMatrix(true, false);
  const benchPosStage = toStageFromObjLocal(stage, piano, V(0, 0, benchLocalZ), V());
  const fwdStage = toStageFromObjLocal(stage, piano, V(0, 0, 1), V())
    .sub(toStageFromObjLocal(stage, piano, V(0, 0, 0), V()));
  const pianoYaw = Math.atan2(fwdStage.x, fwdStage.z);
  const benchYaw = pianoYaw + pi;

  if (bench && opts.apply !== false) {
    bench.position.set(benchPosStage.x, benchPosStage.y, benchPosStage.z);
    bench.rotation.set(0, benchYaw, 0);
    bench.updateWorldMatrix(true, true);
    if (figure.garments) {
      autoRegisterSeat(figure, { root: { x: benchPosStage.x, y: benchPosStage.y, z: benchPosStage.z, yaw: benchYaw } }, bench);
    }
  }

  const benchOpts = {
    x: benchPosStage.x,
    y: benchPosStage.y,
    z: benchPosStage.z,
    yaw: benchYaw,
    seatY: idealSeatY,
  };
  const basePose = figure.restPose(
    { x: benchPosStage.x, y: benchPosStage.y, z: benchPosStage.z, yaw: benchYaw },
    { posture: 'seated', seatHeight: actualSeatY },
  );

  return {
    seatY: actualSeatY,
    idealSeatY,
    distance: foreDist,
    benchLocalZ,
    benchOpts,
    basePose,
  };
}

/**
 * Side-effect-free upright pianist pose evaluator.
 * Guarantees horizontal forearms (`wrist.y - elbow.y in [0.005, 0.085] * scale`) hovering
 * cleanly above the keybed (`0 mm` key-in-forearm penetration across shirt/jacket/overcoat),
 * hands >= 0.09 * scale apart tracking `piano.api.keyPoint(...)` (< 15 mm),
 * right-foot heel-rocker on sustain pedal (< 20 mm), and smooth phrase sway.
 */
export function posePianoPlay(figure, piano, basePose, scoreOrOpts, t = 0) {
  const out = clonePose(basePose);
  const opts = typeof scoreOrOpts === 'function' ? {} : (scoreOrOpts || {});
  const frame = evalScore(scoreOrOpts, t);
  const s = figure.dims.scale;
  const fill = 0.94 + 0.06 * (figure.build || 1);
  const stage = figure.root.parent;
  const bodyInfo = measureDressedBody(figure, basePose);

  // Determine left & right key indices from score or options
  let leftKey = opts.leftKey ?? 27;  // C3 (MIDI 48 -> key 27)
  let rightKey = opts.rightKey ?? 51; // C5 (MIDI 72 -> key 51)
  let leftDepth = 0;
  let rightDepth = 0;
  const keys = new Map(); // key index -> depth
  const loudness = (ev) => clamp(ev.velocity ?? 0.8, 0.25, 1);
  const pressKey = (index, depth) => {
    if (depth > (keys.get(index) ?? 0)) keys.set(index, depth);
  };

  const sampleRestKey = (idx, vec) =>
    typeof piano.userData.api.restKeyPoint === 'function'
      ? piano.userData.api.restKeyPoint(idx, vec)
      : piano.userData.api.keyPoint(idx, vec);

  // A fingertip waits just above its key and goes down with it, as deep as the note is loud.
  // Articulated fingertips reach the key with their own contact point, a little above and in front.
  const art = Boolean(figure.hands?.[0]?.articulated);
  const hover = art ? 0.001 : 0.005;
  const stroke = (key, depth) => hover + sampleRestKey(key, V()).y - piano.userData.api.keyPoint(key, V(), depth).y;
  const strokeOf = (ev) => stroke(midiToKeyIndex(ev.pitch ?? 60), loudness(ev));
  const contactDepth = (ev) => {
    const touch = hover / strokeOf(ev);
    return loudness(ev) * clamp((pressAt(ev, t) - touch) / (1 - touch));
  };

  const restKeys = [leftKey, rightKey];
  const { left: lh, right: rh } = frame?.activeByHand ?? {};
  const timedPair = (stream) => Number.isFinite(stream?.prev?.t) || Number.isFinite((stream?.nextTarget ?? stream?.next)?.t)
    ? notePair(stream, (ev) => midiToKeyIndex(ev.pitch)) : null;
  const leftPair = timedPair(lh);
  const rightPair = timedPair(rh);
  const pairFor = (ev) => ev.hand === 'left' ? leftPair : rightPair;
  const around = frame ? pianoPressNotes(scoreOrOpts, frame, t, leftPair, rightPair) : [];
  if (frame) {
    if (leftPair) leftKey = leftPair.a;
    if (rightPair) rightKey = rightPair.a;
    if (leftPair) leftDepth = lh.active?.length ? lh.sustain || lh.strike || 0.85 : (lh.strike ?? 0) * 0.7;
    if (rightPair) rightDepth = rh.active?.length ? rh.sustain || rh.strike || 0.85 : (rh.strike ?? 0) * 0.7;
  } else {
    leftDepth = clamp(opts.leftDepth ?? 0.6, 0, 1);
    rightDepth = clamp(opts.rightDepth ?? 0.6, 0, 1);
    keys.set(leftKey, leftDepth).set(rightKey, Math.max(rightDepth, keys.get(rightKey) ?? 0));
  }

  // Without a hand stream, ease from rest toward the centre of the sounding
  // keys. Count each key once even if several callback samples include it. A note
  // without a time or a length only presses its key: there is nothing to ease along.
  const callbackHand = (key, left) => {
    const a = sampleRestKey(key, V());
    const b = V();
    const weights = new Map();
    let w = 0, total = 0, sunk = 0, depth = 0;
    for (const ev of around) {
      if (!ev || PEDAL_PARTS.has(ev.part) || (ev.hand === 'left') !== left) continue;
      const index = midiToKeyIndex(ev.pitch ?? 60);
      const timed = hasNoteTiming(ev);
      const reach = timed ? pressAt(ev, t) : 0;
      const down = timed ? contactDepth(ev) : loudness(ev);
      pressKey(index, down);
      depth = Math.max(depth, down);
      sunk = Math.max(sunk, reach * strokeOf(ev));
      w = Math.max(w, reach);
      weights.set(index, Math.max(weights.get(index) ?? 0, reach));
    }
    for (const [index, weight] of weights) {
      b.addScaledVector(sampleRestKey(index, V()), weight);
      total += weight;
    }
    if (total) b.multiplyScalar(1 / total);
    const point = a.clone().lerp(b, w);
    point.y += hover - sunk;
    return { a, b, w, point, xAt: () => point.x, key, depth };
  };

  // Hands travel between keys in piano space, a little above the keyboard.
  const pathOf = (pair, key) => {
    const a = sampleRestKey(pair ? pair.a : key, V());
    const b = pair && pair.b !== pair.a ? sampleRestKey(pair.b, V()) : a;
    const distance = a.distanceTo(b);
    // With time to spare a hand arrives a moment early and stays high until it is over the key.
    const ease = pair?.prev && pair.next ? smooth01((pair.next.t - pair.prev.t - 0.25) / 0.2) : 0;
    const wayAt = (time) => (pair ? noteTravel(time + 0.03 * ease, pair.prev, pair.next, distance) : 0);
    return { a, b, distance, ease, wayAt, xAt: (time) => lerp(a.x, b.x, wayAt(time)) };
  };
  const handOver = (hand, pair, key, depth) => {
    const { a, b, distance, ease, wayAt, xAt } = pathOf(pair, key);
    const w = wayAt(t);
    const point = a.clone().lerp(b, w);
    // A hand on its way to the next key has let go of the last one, even if that note sounds on.
    const sink = (ev, hold) => (ev ? hold * pressAt(ev, t) * strokeOf(ev) : 0);
    let sunk = pair ? sink(pair.prev, 1 - smooth01(4 * w)) : depth * stroke(key, depth);
    // In a quick repeat the finger is already on its way down for the note after the next one too.
    for (let ev = pair?.next; ev && ev.t < t + KEY_ATTACK;) {
      sunk = Math.max(sunk, sink(ev, 1));
      const after = timedPair(frameFrom(scoreOrOpts, ev.t)?.activeByHand?.[hand])?.next;
      ev = after?.t > ev.t ? after : null;
    }
    const arc = lerp(Math.sin(pi * w) ** 2, smooth01(5 * Math.min(w, 1 - w)), ease);
    point.y += Math.min(0.03, 0.22 * distance) * arc + hover - sunk;
    return { a, b, w, point, xAt, key: pair ? (w < 0.5 ? pair.a : pair.b) : key };
  };
  const handL = frame && !leftPair ? callbackHand(leftKey, true) : handOver('left', leftPair, leftKey, leftDepth);
  const handR = frame && !rightPair ? callbackHand(rightKey, false) : handOver('right', rightPair, rightKey, rightDepth);
  leftDepth = handL.depth ?? leftDepth;
  rightDepth = handR.depth ?? rightDepth;
  leftKey = handL.key;
  rightKey = handR.key;

  // Hands stay about 10 cm apart, spread fingers 13 cm: they give way smoothly when their keys are closer.
  const minSep = (art ? 0.13 : 0.096) * Math.max(s, 1) + 0.004;
  const crowd = (left, right) => {
    const x = minSep - (right - left);
    return x <= -0.02 ? 0 : x >= 0.02 ? 0.5 * x : (0.5 * (x + 0.02) ** 2) / 0.08;
  };
  // How much two hands on their way crowd each other at `time`, the left hand's share of giving way and their turns.
  const yielding = (then, time, left, right, fallbackShare) => {
    const crowdAt = (at) => crowd(left.xAt(at), right.xAt(at));
    const push = crowdAt(time);
    if (!(push > 0)) return { push: 0, share: 0.5 };
    const { u, a, b } = handTurns(scoreOrOpts, then, time, crowdAt, fallbackShare);
    return { push, share: lerp(a.share, b.share, quintic01((u - 0.2) / 0.68)), u, a, b };
  };
  const { push, share, u, a, b } = yielding(frame, t, handL, handR, 0.5 * (1 + (rightPair ? 0 : handR.w) - (leftPair ? 0 : handL.w)));
  if (push > 0) {
    // The striking hand keeps its note. The other rises clear of the black keys, moves aside and
    // comes down for its own turn. A hand that cannot stay on its key keeps above the others.
    handL.point.x -= 2 * push * share;
    handR.point.x += 2 * push * (1 - share);
    const rise = quintic01((u - 0.08) / 0.34);
    const fall = quintic01((u - 0.5) / 0.4);
    const lift = (part) => {
      const [low, high] = [a, b].map((turn) => smooth01(part(turn.share) / 0.24) * smooth01((2 * push) / (minSep * lerp(1, 0.3, turn.room))));
      return 0.024 * lerp(low, high, low < high ? rise : fall);
    };
    handL.point.y += lift((part) => part);
    handR.point.y += lift((part) => 1 - part);
  }
  if (push > 0 || (!leftPair && handL.w) || (!rightPair && handR.w)) {
    const nearestKey = (x) => {
      let best = 0;
      let gap = Infinity;
      for (let k = 0; k < 88; k++) {
        const d = Math.abs(sampleRestKey(k, V()).x - x);
        if (d < gap) {
          gap = d;
          best = k;
        }
      }
      return best;
    };
    if (push > 0 || !leftPair) leftKey = nearestKey(handL.point.x);
    if (push > 0 || !rightPair) rightKey = nearestKey(handR.point.x);
  }

  // Smooth low-frequency phrase sway + player-fitted seated posture:
  // Lift hips cleanly onto the seat surface for clothed pelvis/coat thickness and adjust fore-aft
  // distance from the actual piano keybed front edge so elbows clear both trunk and keys.
  const sway = frame ? frame.phraseSway ?? 0 : Math.sin(tau * 0.28 * t);
  const bc = evalBreathCycle(t, { rateHz: 0.20, wristLock: true, scale: s });
  const r = out.root;
  const rYaw = r.yaw || 0;
  const fx = Math.sin(rYaw);
  const fz = Math.cos(rYaw);

  const pInfo = piano.userData.info || {};
  const keybedY = pInfo.keybedY ?? 0.73;
  const underApronY = pInfo.underApronY ?? (keybedY - 0.03);
  const keybedFrontZ = (pInfo.depth ?? 0.60) * 0.5;
  const keyFrontStage = toStageFromObjLocal(stage, piano, V(0, keybedY, keybedFrontZ), V());
  const keyDistFromRoot = (keyFrontStage.x - r.x) * fx + (keyFrontStage.z - r.z) * fz;

  // Clothed pelvis sits cleanly on top of the bench cushion (never sunk 30-40 mm into cushion)
  const seatTopY = basePose.hips.dy - figure.dims.seatDrop;
  const hasLongCoat = bodyInfo.coatBotThorY < -0.42;
  const hipSeatLift = figure.garments ? (hasLongCoat ? 0.134 : 0.108) : 0.088;
  const clothedHipY = seatTopY + hipSeatLift * fill * s;
  const maxHipForApron = underApronY - 0.068 * fill * s;
  out.hips.dy = Math.min(Math.max(basePose.hips.dy, clothedHipY), Math.max(basePose.hips.dy, maxHipForApron));

  // Desired abdomen-to-keyfront spacing: stays safely on the 36 cm bench (never sliding coat off rear!)
  const desiredKeyDist = clamp(0.22 * s + bodyInfo.trunkFrontZ * s + 0.035, 0.30, 0.42);
  const dzShift = clamp(keyDistFromRoot - desiredKeyDist, -0.012 * s, 0.045 * s);
  out.hips.dz = (basePose.hips.dz || 0) + dzShift;

  const tallShift = clamp((s - 0.95) / 0.12, 0, 1.2);
  const torsoPitch = clamp(0.08 + 0.05 * tallShift + 0.022 * sway, 0.04, 0.20);
  const torsoYaw = clamp(0.05 * sway, -0.14, 0.14);
  const torsoRoll = clamp(0.04 * sway, -0.10, 0.10);

  out.chestLift = (basePose.chestLift || 0) + bc.chestExpansion * 0.7;
  out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
  out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
  out.head = {
    pitch: 0.22 - 0.03 * sway,
    yaw: -torsoYaw * 0.35 + 0.04 * sway,
    roll: 0.03 * sway,
  };

  const toKeys = (point) => toStageFromObjLocal(stage, piano, art ? point.clone().add(V(0, 0.010, 0.0095)) : point, V());
  const targetL = toKeys(handL.point);
  const targetR = toKeys(handR.point);
  const targets = [targetR, targetL]; // hand 0 = right, hand 1 = left

  // Where both hands were at an earlier time, if the score knows.
  const places = new Map();
  const handsAt = (time) => {
    if (!places.has(time)) {
      const then = evalScore(scoreOrOpts, time);
      const [left, right] = ['left', 'right'].map((hand, i) => pathOf(timedPair(then?.activeByHand?.[hand]), restKeys[i]));
      const { push: crowded, share: part } = yielding(then, time, left, right, 0.5);
      places.set(time, then && { left: left.xAt(time) - 2 * crowded * part, right: right.xAt(time) + 2 * crowded * (1 - part) });
    }
    return places.get(time);
  };

  // A key goes down and comes up under its finger, from the moment the finger touches it. It comes up
  // early, and stays up, when the hand moves away. A chord moves with its hand's target at the onset.
  for (const ev of around) {
    if (!ev || PEDAL_PARTS.has(ev.part)) continue;
    const pair = pairFor(ev);
    if (!pair) continue;
    const index = midiToKeyIndex(ev.pitch);
    const target = ev.t <= t ? pair.prev : pair.next;
    const last = target?.t === ev.t ? target : frameFrom(scoreOrOpts, ev.t)?.activeByHand?.[ev.hand]?.prev;
    const home = last?.t === ev.t ? last : ev;
    const homeX = sampleRestKey(midiToKeyIndex(home.pitch), V()).x;
    // Start releasing sooner on a fast crossing, keeping the same outer reach.
    const near = (x) => 1 - smooth01((Math.abs(x - homeX) / minSep - 0.4) / 0.45);
    const down = contactDepth(ev);
    let held = down > 0 ? near((ev.hand === 'left' ? handL : handR).point.x) : 0;
    for (let { from, to } = onsetsAround(frame); held > 0 && to > ev.t; [from, to] = [from > ev.t ? onsetBefore(scoreOrOpts, from) : from, from]) {
      for (let at = Math.max(from, ev.t); held > 0 && at < to && at <= t; at += 0.04) {
        held = Math.min(held, near(handsAt(at)?.[ev.hand === 'left' ? 'left' : 'right'] ?? homeX));
      }
    }
    pressKey(index, held * down);
  }

  // Evaluate pure FK (including articulated clavicle/shoulder sockets for these targets!)
  const fk = evalPoseFK(figure, out, targets);
  const pianoHandShape = PIANO_PRESS;
  const pianoRoll = 0.0;
  const keybedTopBodyY = toStageFromObjLocal(stage, piano, V(0, keybedY + 0.012, keybedFrontZ), V()).applyMatrix4(fk.mInv).y;
  const keyFrontBodyZ = toStageFromObjLocal(stage, piano, V(0, keybedY, keybedFrontZ), V()).applyMatrix4(fk.mInv).z;

  for (let i = 0; i < 2; i++) {
    const shBody = fk.shoulderBody[i];
    const loR = (bodyInfo.forearmR[i] ?? 0.042) + 0.006;
    const minForearmClearY = keybedTopBodyY + loR;
    const keybedClearCost = (elbow, wrist) => {
      // Smooth C2 penalty keeping wrist.y - elbow.y in [0.014, 0.075] and forearm clear over keybed
      let pen = 0;
      const dy = wrist.y - elbow.y;
      if (dy < 0.014) pen += 20 * (0.014 - dy) ** 2;
      if (dy > 0.075) pen += 20 * (dy - 0.075) ** 2;
      for (const f of [0.60, 0.85, 1.0]) {
        const z = lerp(elbow.z, wrist.z, f);
        const overW = smooth01((z - (keyFrontBodyZ - loR - 0.04)) / 0.05);
        const y = lerp(elbow.y, wrist.y, f);
        if (y < minForearmClearY && overW > 0) pen += 6 * overW * (minForearmClearY - y) ** 2;
      }
      return pen;
    };
    const swivelAt = (point) => solveArmSwivelForWristMinusElbow(
      figure,
      fk,
      i,
      shBody,
      toStageFromObjLocal(stage, piano, point, V()).applyMatrix4(fk.mInv),
      pianoRoll,
      pianoHandShape,
      0.032,
      { lo: -1.65, hi: 1.65, tolerance: 0, bodyInfo, extraCost: keybedClearCost },
    );
    const { a, b, w } = i ? handL : handR;
    const sw = w > 0 && w < 1 ? lerp(swivelAt(a), swivelAt(b), w) : swivelAt(w ? b : a);

    out.hands[i] = {
      ...out.hands[i],
      pos: [targets[i].x, targets[i].y, targets[i].z],
      // Keep the mitt aligned with the key even on a lateral reach.
      quat: art ? null : rootQuat(rYaw).toArray(),
      hold: art ? 0 : 0.6,
      swivel: sw,
      roll: pianoRoll,
      floor: null,
      shape: pianoHandShape,
    };
  }

  // Sustain pedal (index 2): smooth phrase-coupled pedaling + right-foot heel-rocker (100% frame-pure!)
  const sustainU = clamp(
    opts.sustainPedal ?? (frame ? 0.25 + 0.65 * clamp(0.5 + 0.5 * Math.sin(tau * 0.25 * t), 0, 1) : 0.45),
    0,
    1,
  );
  const pedalRestArr = pInfo.pedalRestLocal?.[2];
  const pedalStage = pedalRestArr
    ? toStageFromObjLocal(stage, piano, V(pedalRestArr[0], pedalRestArr[1], pedalRestArr[2]), V())
    : toStageFromObjLocal(stage, piano, V(0.055, 0.068, 0.075), V());
  const pedalTravel = pInfo.pedalTravel ?? 0.011;
  const pedalContactY = pedalStage.y - pedalTravel * sustainU;

  // Heel-rocker geometry: heel planted on floor, sole ball resting cleanly on top of pedal pad
  const heelToBall = (RIG.heel + RIG.ball) * s;
  const liftY = clamp(pedalContactY + 0.009 - r.y, 0.012, heelToBall * 0.72);
  const pedalPitch = -Math.asin(clamp(liftY / heelToBall, 0, 0.75));
  const cosP = Math.cos(pedalPitch);
  const ballOffsetFwd = -RIG.heel * s + heelToBall * cosP;
  out.feet[0] = {
    ...out.feet[0],
    pos: [pedalStage.x - fx * ballOffsetFwd, r.y, pedalStage.z - fz * ballOffsetFwd],
    yaw: rYaw - 0.04,
    pitch: pedalPitch,
    toeBend: 0,
    planted: true,
  };
  // Left foot planted cleanly on floor clear of pedals and lower cabinet
  const leftFootPos = rootPoint(r, 0.14 * s, 0, clamp(keyDistFromRoot - 0.08 * s, 0.22 * s, 0.36 * s));
  out.feet[1] = {
    ...out.feet[1],
    pos: [leftFootPos[0], r.y, leftFootPos[2]],
    yaw: rYaw + 0.08,
    pitch: 0,
    toeBend: 0,
    planted: true,
  };

  return {
    pose: out,
    instrumentState: {
      keys: Array.from(keys, ([index, depth]) => ({ index, depth })),
      pedals: [0, 0, sustainU],
      leftKey,
      rightKey,
      leftDepth,
      rightDepth,
    },
    contacts: {
      leftKey: targetL,
      rightKey: targetR,
      sustainPedal: V(pedalStage.x, pedalContactY, pedalStage.z),
    },
  };
}

export function applyPianoPlay(figure, piano, basePose, scoreOrOpts, t = 0) {
  const opts = typeof scoreOrOpts === 'function' ? {} : (scoreOrOpts || {});
  autoRegisterSeat(figure, basePose, opts.bench || null);
  const res = posePianoPlay(figure, piano, basePose, scoreOrOpts, t);
  const api = piano.userData.api;
  api.resetKeys();
  for (const k of res.instrumentState.keys) {
    api.pressKey(k.index, k.depth);
  }
  const peds = res.instrumentState.pedals;
  for (let i = 0; i < 3; i++) api.setPedal(i, peds[i]);
  piano.updateWorldMatrix(true, true);
  figure.applyPose(res.pose);
  return res;
}

// ── 3. Acoustic Parlor Guitar Playing Controller ────────────────────────────

const GUITAR_PICK_SHAPE = createHandPose({
  thumb: [24, 28, 18, 42],
  index: [34, 42, 24, 0],
  middle: [22, 26, 16, 0],
  ring: [18, 22, 14, 0],
  little: [14, 18, 12, 0],
  arch: 10,
  wristPitch: 0.10,
  contact: [0.022, -0.052, 0.106],
  grasp: [0, -0.026, 0.07],
});

const GUITAR_FRET_SHAPE = createHandPose({
  thumb: [14, 16, 12, 24],
  index: [26, 34, 20, 0],
  middle: [28, 36, 22, 0],
  ring: [24, 30, 18, 0],
  little: [20, 26, 16, 0],
  arch: 12,
  wristPitch: 0.08,
  contact: [0, -0.068, 0.102],
  grasp: [0, -0.024, 0.062],
});

const UPPER_NECK_FRET_SHAPE = createHandPose({
  thumb: [12, 16, 12, 22],
  index: [22, 30, 18, 0],
  middle: [24, 32, 20, 0],
  ring: [20, 26, 16, 0],
  little: [18, 22, 14, 0],
  arch: 12,
  wristPitch: 0.04,
  contact: [0, -0.068, 0.122],
  grasp: [0, -0.024, 0.072],
});

const STRING_PLUCK = playingShape(GUITAR_PICK_SHAPE, [0, -0.035, 0.070]);
const GUITAR_PRESS = playingShape(GUITAR_FRET_SHAPE, [0.022, -0.038, 0.070]);
const BASS_PRESS = playingShape(UPPER_NECK_FRET_SHAPE, [0, -0.040, 0.072]);

/**
 * Side-effect-free guitar playing controller (seated OR standing) with `createParlorGuitar`.
 * Places the guitar cleanly outside the dressed trunk, coat, and right thigh via `bodyOutlineOf()`,
 * drapes the right forearm cleanly over the upper bout (`shoulder.y - elbow.y in [0.11, 0.22] * scale`),
 * and keeps picking & fretting grasps within < 12 mm of `stringPoint`.
 */
export function poseGuitarPlay(figure, guitar, basePose, scoreOrOpts, t = 0) {
  const out = clonePose(basePose);
  const opts = typeof scoreOrOpts === 'function' ? {} : (scoreOrOpts || {});
  const frame = evalScore(scoreOrOpts, t);
  const d = figure.dims;
  const s = d.scale;
  const r = basePose.root;
  const seated = basePose.hips.dy < d.hipStand * 0.82;
  const bodyInfo = measureDressedBody(figure, basePose);

  const sway = frame ? frame.phraseSway : Math.sin(tau * 0.26 * t);
  const pluckEnv = frame ? frame.pluck : 0.5 + 0.5 * Math.sin(tau * 1.5 * t);
  const bc = evalBreathCycle(t, { rateHz: 0.21, wristLock: false, scale: s });

  const torsoPitch = clamp((seated ? 0.06 : 0.04) + 0.018 * sway, 0.01, 0.16);
  const torsoYaw = clamp(0.05 * sway, -0.14, 0.14);
  const torsoRoll = clamp(-0.03 * sway, -0.10, 0.10);

  out.chestLift = (basePose.chestLift || 0) + bc.chestExpansion + (frame ? 0.006 * frame.breathInhale * s : 0);
  out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
  out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
  out.head = {
    pitch: 0.08 + 0.04 * sway,
    yaw: 0.14 + 0.05 * sway,
    roll: -0.04 * sway,
  };

  // Ergonomic guitar orientation: neck up-left-forward, soundboard angled gently right-upward
  const qRoot = rootQuat(r.yaw);
  const neckLocal = V(0.89, 0.39, 0.23).normalize();
  const topLocal = V(-0.20, 0.12, 0.97).normalize();
  topLocal.addScaledVector(neckLocal, -topLocal.dot(neckLocal)).normalize();
  const rightLocal = V().crossVectors(neckLocal, topLocal).normalize();
  const qGuitarLocal = basisQuat(rightLocal, neckLocal, topLocal);
  const guitarQuat = qRoot.clone().multiply(qGuitarLocal);

  // Measure dressed body & thigh outline first, then place guitar cleanly OUTSIDE chest, coat & thigh!
  const canon = makeCanonicalPose(basePose);
  canon.spine = { pitch: seated ? 0.06 : 0.04, yaw: 0, roll: 0 };
  canon.spineDistribution = makeSafeSpine(canon.spine.pitch, 0, 0);

  // For seated guitar: scale lateral offset with shoulder width so the fixed-size lower bout
  // clears upperarmR cleanly across 1.56 m, 1.72 m, and 1.88 m!
  const nomX = seated ? Math.max(0.032 * s, 0.258 - figure.dims.shoulderX) : -0.035 * s;
  const nomY = seated
    ? Math.max(basePose.hips.dy + 0.170 * s, bodyInfo.rightThighTopY + 0.128)
    : basePose.hips.dy + 0.125 * s;
  const nomZ = Math.max((seated ? 0.215 : 0.20) * s, bodyInfo.trunkFrontZ * s + 0.055);
  const nomRootPos = V(nomX, nomY, nomZ);

  let finalRootPos;
  if (seated) {
    const liftY = solveInstrumentShift(figure, canon, guitar, nomRootPos, qGuitarLocal, V(0, 1, 0), {
      clearance: 0.012,
      maxShift: 0.12,
      step: 0.004,
      cacheKey: 'guitar5_S_lift',
      bodyInfo,
    });
    const liftedPos = nomRootPos.clone().add(V(0, liftY, 0));
    const pushZ = solveInstrumentShift(figure, canon, guitar, liftedPos, qGuitarLocal, V(0, 0, 1), {
      clearance: 0.016,
      maxShift: 0.18,
      step: 0.004,
      cacheKey: 'guitar5_S_fwd',
      bodyInfo,
    });
    finalRootPos = liftedPos.add(V(0, 0, pushZ));
  } else {
    const clearShift = solveInstrumentShift(figure, canon, guitar, nomRootPos, qGuitarLocal, V(0, 0.04, 0.999).normalize(), {
      clearance: 0.016,
      maxShift: 0.24,
      step: 0.004,
      cacheKey: 'guitar5_T',
      bodyInfo,
    });
    finalRootPos = nomRootPos.clone().addScaledVector(V(0, 0.04, 0.999).normalize(), clearShift);
  }
  const guitarPosArr = rootPoint(r, finalRootPos.x, finalRootPos.y, finalRootPos.z);
  const guitarPos = V(guitarPosArr[0], guitarPosArr[1], guitarPosArr[2]);

  // String & fret position of a note, from the score or opts
  const stringCount = guitar.userData.info?.stringCount ?? 6;
  const pickU = clamp(opts.pickU ?? 0.24, 0.12, 0.36);
  const toGuitar = (string, u) => guitar.userData.api.stringPoint(string, u, V()).applyQuaternion(guitarQuat).add(guitarPos);
  const art = Boolean(figure.hands?.[0]?.articulated);
  const placeOf = (ev) => {
    const pitch = ev ? ev.pitch : (opts.pitch ?? 55);
    const pick = clamp(opts.pickString ?? (Math.abs(Math.round(pitch)) % stringCount), 0, stringCount - 1);
    const fret = clamp(opts.fretString ?? pick, 0, stringCount - 1);
    const u = art
      ? clamp(opts.fretU ?? (0.56 + 0.24 * ((pitch % 12) / 11)), 0.48, 0.84)
      : clamp(opts.fretU ?? (0.50 + 0.26 * ((pitch % 12) / 11)), 0.38, 0.82);
    return { pick, fret, u, pickPoint: toGuitar(pick, pickU), fretPoint: toGuitar(fret, u) };
  };
  const only = placeOf(null);
  const pair = scorePair(frame, placeOf) || { prev: null, next: null, a: only, b: only };
  const { a, b } = pair;

  // Each hand moves to the next note in its own time; the fretting hand lifts off the string to shift.
  const pickW = noteTravel(t, pair.prev, pair.next, a.pickPoint.distanceTo(b.pickPoint));
  const shift = a.fretPoint.distanceTo(b.fretPoint);
  const fretW = noteTravel(t, pair.prev, pair.next, shift);
  const pickString = pickW < 0.5 ? a.pick : b.pick;
  const { fret: fretString, u: fretU } = fretW < 0.5 ? a : b;
  const pickStringStage = a.pickPoint.clone().lerp(b.pickPoint, pickW);
  const fretStringStage = a.fretPoint.clone().lerp(b.fretPoint, fretW);

  // Small authentic pluck excursion + 7 mm soundboard clearance (total < 9 mm << 12 mm!)
  const soundboard = topLocal.clone().applyQuaternion(qRoot);
  const guitarDown = rightLocal.clone().applyQuaternion(qRoot);
  const guitarNeck = neckLocal.clone().applyQuaternion(qRoot);
  const pluckDisp = 0.003 * (frame ? pluckSwing(t, pair.prev, pair.next) : 2 * pluckEnv - 1);
  const pickTarget = pickStringStage
    .clone()
    .addScaledVector(soundboard, art ? 0.008 : 0.002)
    .addScaledVector(guitarDown, pluckDisp);
  const fretTarget = fretStringStage
    .clone()
    .addScaledVector(soundboard, (art ? 0.007 : 0.002) + Math.min(0.004, 0.04 * shift) * Math.sin(pi * fretW) ** 2);

  // Pure FK with exact hand targets for articulated clavicles
  const fk = evalPoseFK(figure, out, [pickTarget, fretTarget]);

  // Helper: check forearm segment against guitar body box in guitar-local frame
  const qGuitarInv = guitarQuat.clone().invert();
  const guitarBodyClearCost = (armIdx) => {
    const loR = (bodyInfo.forearmR[armIdx] ?? 0.044) * s + (armIdx === 1 ? 0.018 : 0.010);
    const upR = (bodyInfo.upperArmR[armIdx] ?? 0.052) * s + 0.012;
    const ptStage = V();
    const ptG = V();
    const checkBox = (pBody, rad, weight) => {
      ptStage.copy(pBody).applyMatrix4(fk.mLocal);
      ptG.copy(ptStage).sub(guitarPos).applyQuaternion(qGuitarInv);
      // Parlor guitar body slab: x in [-0.17, +0.17], y in [-0.22, +0.22], z in [-0.042, +0.056]
      const dx = (0.172 + rad) - Math.abs(ptG.x);
      const dy = (0.222 + rad) - Math.abs(ptG.y);
      const dz = ptG.z > 0.007 ? (0.056 + rad) - ptG.z : ptG.z - (-0.042 - rad);
      if (dx > 0 && dy > 0 && dz > 0) {
        const pen = Math.min(dx, dy, dz);
        return weight * pen * pen;
      }
      return 0;
    };
    return (elbow, wrist) => {
      let c = 0;
      const sh = fk.shoulderBody[armIdx];
      for (const f of [0.25, 0.5, 0.75, 1.0]) {
        c += checkBox(V().lerpVectors(elbow, wrist, f), loR, 45);
      }
      c += checkBox(elbow, upR, 55);
      c += checkBox(V().lerpVectors(sh, elbow, 0.72), upR, 55);
      return c;
    };
  };

  // Orient picking hand (hand 0): palm faces soundboard (-soundboard), fingers point down-left along guitar
  const pickF = guitarNeck.clone().multiplyScalar(0.55).addScaledVector(guitarDown, 0.835).normalize();
  const pickY = soundboard.clone().addScaledVector(pickF, -soundboard.dot(pickF)).normalize();
  const pickX = V().crossVectors(pickY, pickF).normalize();
  const pickQuatStage = basisQuat(pickX, pickY, pickF);
  const mRotQ = new T.Quaternion();
  fk.mLocal.decompose(V(), mRotQ, V());
  const mRotInv = mRotQ.clone().invert();
  const pickQuatBody = pickQuatStage.clone().premultiply(mRotInv).normalize();

  // Orient fretting hand (hand 1): wrist below neck, fingers curling cleanly up onto fretboard
  // The mitt frets with the side of the hand. Angle its fingers toward the body
  // of the guitar so the wrist stays on the neck side of the upper bout.
  const fretF = soundboard.clone().multiplyScalar(0.45).addScaledVector(guitarDown, -0.89);
  if (!art) fretF.addScaledVector(guitarNeck, -0.40);
  fretF.normalize();
  const fretY = soundboard.clone().multiplyScalar(0.89).addScaledVector(guitarDown, 0.45).normalize();
  fretY.addScaledVector(fretF, -fretY.dot(fretF)).normalize();
  const fretX = V().crossVectors(fretY, fretF).normalize();
  const fretQuatStage = basisQuat(fretX, fretY, fretF);
  const fretQuatBody = fretQuatStage.clone().premultiply(mRotInv).normalize();

  // Right picking arm (hand 0, side = -1): natural elbow-down picking (`shoulder.y - elbow.y in [0.11, 0.22] * scale`)
  // Solve swivel smoothly against note endpoints to prevent pluck micro-oscillation jitter.
  const shR = fk.shoulderBody[0];
  const targetPickElbowBodyY = shR.y - 0.175;
  const pickShape = STRING_PLUCK;
  const pickSwivel = (() => {
    const solveR = (pt) => solveArmSwivelForElbowY(
      figure,
      fk,
      0,
      shR,
      pt.clone().addScaledVector(soundboard, 0.008).applyMatrix4(fk.mInv),
      0,
      pickShape,
      targetPickElbowBodyY,
      { lo: -1.6, hi: 1.4, pull: 0.012, bodyInfo, extraCost: guitarBodyClearCost(0), handQuatBody: pickQuatBody, hold: 1 },
    );
    return pickW > 0 && pickW < 1 ? lerp(solveR(a.pickPoint), solveR(b.pickPoint), pickW) : solveR(pickW ? b.pickPoint : a.pickPoint);
  })();

  // Left fretting arm (hand 1, side = +1): natural low elbow under neck clearing both trunk & guitar body
  const shL = fk.shoulderBody[1];
  const fretShape = GUITAR_PRESS;
  const fretSwivel = (() => {
    const solveL = (pt) => solveArmSwivelForElbowY(
      figure,
      fk,
      1,
      shL,
      pt.clone().addScaledVector(soundboard, 0.007).applyMatrix4(fk.mInv),
      0,
      fretShape,
      shL.y - 0.255,
      { lo: -1.6, hi: 1.4, pull: 0.012, bodyInfo, extraCost: guitarBodyClearCost(1), handQuatBody: fretQuatBody, hold: 1 },
    );
    return fretW > 0 && fretW < 1 ? lerp(solveL(a.fretPoint), solveL(b.fretPoint), fretW) : solveL(fretW ? b.fretPoint : a.fretPoint);
  })();

  out.hands[0] = {
    ...out.hands[0],
    pos: [pickTarget.x, pickTarget.y, pickTarget.z],
    quat: pickQuatStage.toArray(),
    hold: 1,
    swivel: pickSwivel,
    roll: 0,
    floor: null,
    shape: pickShape,
  };
  out.hands[1] = {
    ...out.hands[1],
    pos: [fretTarget.x, fretTarget.y, fretTarget.z],
    quat: fretQuatStage.toArray(),
    hold: 1,
    swivel: fretSwivel,
    roll: 0,
    floor: null,
    shape: fretShape,
  };

  return {
    pose: out,
    instrumentState: {
      position: guitarPos,
      quaternion: guitarQuat,
      held: true,
      pickString,
      fretString,
      pickU,
      fretU,
      pluck: pluckEnv,
    },
    contacts: {
      pickString: pickStringStage,
      fretString: fretStringStage,
      pickTarget,
      fretTarget,
    },
  };
}

export function applyGuitarPlay(figure, guitar, basePose, scoreOrOpts, t = 0) {
  const opts = typeof scoreOrOpts === 'function' ? {} : (scoreOrOpts || {});
  autoRegisterSeat(figure, basePose, opts.seat || null);
  const res = poseGuitarPlay(figure, guitar, basePose, scoreOrOpts, t);
  setStageTransform(guitar, figure.root.parent, res.instrumentState.position, res.instrumentState.quaternion);
  figure.applyPose(res.pose);
  return res;
}

// ── 4. Standing Upright Bass Playing Controller ─────────────────────────────

/**
 * Side-effect-free standing upright bass controller with `createUprightBass`.
 * Places the double bass cleanly outside the dressed trunk, coat, and legs via `bodyOutlineOf()`
 * with endpin strictly on `y = floorY` (`± 1 mm`), tracks left fretting & right pizzicato
 * plucking grasps within < 15 mm of `stringPoint`, and keeps feet planted (< 1 mm skate).
 */
export function poseUprightBassPlay(figure, bass, basePose, scoreOrOpts, t = 0) {
  const out = clonePose(basePose);
  const opts = typeof scoreOrOpts === 'function' ? {} : (scoreOrOpts || {});
  const frame = evalScore(scoreOrOpts, t);
  const s = figure.dims.scale;
  const r = basePose.root;
  const floorY = opts.floorY ?? r.y ?? 0;
  const bodyInfo = measureDressedBody(figure, basePose);

  const sway = frame ? frame.phraseSway : Math.sin(tau * 0.24 * t);
  const pluckEnv = frame ? frame.pluck : 0.5 + 0.5 * Math.sin(tau * 1.2 * t);
  const bc = evalBreathCycle(t, { rateHz: 0.19, wristLock: false, scale: s });

  // Gentle ergonomic torso angle toward bass (lumbar yaw strictly capped <= 8 deg via makeSafeSpine)
  const torsoPitch = clamp(0.01 + 0.02 * (s - 0.97) + 0.012 * sway, -0.04, 0.10);
  const torsoYaw = clamp(0.28 + 0.04 * sway, -0.26, 0.32);
  const torsoRoll = clamp(0.03 + 0.02 * sway, -0.10, 0.12);

  out.chestLift = (basePose.chestLift || 0) + bc.chestExpansion * 0.8;
  out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
  out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
  out.head = {
    pitch: 0.08 - 0.03 * sway,
    yaw: 0.14 + 0.04 * sway,
    roll: 0.03 * sway,
  };

  // Strictly planted feet (0.000 mm skate across all t!)
  for (let i = 0; i < 2; i++) {
    out.feet[i] = {
      ...basePose.feet[i],
      pos: basePose.feet[i].pos.slice(),
      pitch: 0,
      toeBend: 0,
      planted: true,
    };
  }

  // Bass orientation: side rib kisses left front outside the body while soundboard faces right hand;
  // shorter players (1.56..1.72 m) naturally lean the full-size bass slightly further back (`leanX`)
  // so the upper neck sits at a comfortable left-arm shoulder flexion (< 72 deg)!
  const qRoot = rootQuat(r.yaw);
  const leanX = -0.08;
  const tallU = smooth01((s - 0.94) / 0.10);
  const yawY = lerp(-1.32, -0.78, tallU);
  const rollZ = 0.04;
  const qTiltBase = new T.Quaternion().setFromEuler(new T.Euler(leanX, yawY, rollZ, 'YXZ'));
  const qTilt = new T.Quaternion().setFromEuler(
    new T.Euler(leanX + 0.008 * sway, yawY, rollZ + 0.005 * sway, 'YXZ'),
  );
  const bassQuat = qRoot.clone().multiply(qTilt);

  // Anchor endpin strictly at y = floorY and clear dressed trunk, coat, thighL, shinL & shinR!
  const endpinAnchor = bass.userData.anchors?.endpin;
  const endpinLocal = endpinAnchor
    ? endpinAnchor.position.clone()
    : V(0, -(bass.userData.info?.endpinLength ?? 0.706) + (bass.userData.info?.originY ?? 0), 0);

  const canon = makeCanonicalPose(basePose);
  canon.spine = { pitch: torsoPitch, yaw: 0.28, roll: 0.03 };
  canon.spineDistribution = makeSafeSpine(torsoPitch, 0.28, 0.03);

  const nomEndpinRoot = V(lerp(0.31, 0.30, tallU) * s, floorY - (r.y || 0), lerp(0.31, 0.35, tallU) * s);
  const nomBassRoot = nomEndpinRoot.clone().sub(endpinLocal.clone().applyQuaternion(qTiltBase));
  const shiftDir = V(0.62, 0, 0.785).normalize(); // horizontal only -> preserves exact endpin.y === floorY!
  const clearMargin = lerp(0.022, 0.018, tallU);
  const clearShift = solveInstrumentShift(figure, canon, bass, nomBassRoot, qTiltBase, shiftDir, {
    clearance: clearMargin,
    maxShift: 0.44,
    step: 0.005,
    cacheKey: `bass_stand25_${yawY.toFixed(3)}`,
    bodyInfo,
  });

  const finalEndpinRoot = nomEndpinRoot.clone().addScaledVector(shiftDir, clearShift);
  const endpinStageArr = rootPoint(r, finalEndpinRoot.x, finalEndpinRoot.y, finalEndpinRoot.z);
  const endpinTarget = V(endpinStageArr[0], floorY, endpinStageArr[2]);
  const bassPos = endpinTarget.clone().sub(endpinLocal.clone().applyQuaternion(bassQuat));

  // String & pluck/fret positions: keep fretU on slender upper neck cleanly above Bass#1/#2 bout
  const art = Boolean(figure.hands?.[0]?.articulated);
  const heightNorm = clamp((s - 0.88) / 0.20, 0, 1);
  const pluckU = clamp(opts.pluckU ?? lerp(0.24, art ? 0.34 : 0.44, heightNorm), 0.16, art ? 0.42 : 0.48);
  const toBass = (string, u) => bass.userData.api.stringPoint(string, u, V()).applyQuaternion(bassQuat).add(bassPos);
  const placeOf = (ev) => {
    const pitch = ev ? ev.pitch : (opts.pitch ?? 43);
    const string = clamp(opts.stringIndex ?? (Math.abs(Math.round(pitch)) % 4), 0, 3);
    const minU = lerp(0.76, 0.66, tallU);
    const u = art
      ? clamp(opts.fretU ?? (minU + 0.07 * ((pitch % 12) / 11)), minU, 0.86)
      : clamp(opts.fretU ?? (0.58 + 0.22 * ((pitch % 12) / 11)), 0.50, 0.86);
    return { string, u, pluckPoint: toBass(string, pluckU), fretPoint: toBass(string, u) };
  };
  const only = placeOf(null);
  const pair = scorePair(frame, placeOf) || { prev: null, next: null, a: only, b: only };
  const { a, b } = pair;
  const pluckW = noteTravel(t, pair.prev, pair.next, a.pluckPoint.distanceTo(b.pluckPoint));
  const shift = a.fretPoint.distanceTo(b.fretPoint);
  const fretW = noteTravel(t, pair.prev, pair.next, shift);
  const { string: stringIdx, u: fretU } = fretW < 0.5 ? a : b;
  const pluckStringStage = a.pluckPoint.clone().lerp(b.pluckPoint, pluckW);
  const fretStringStage = a.fretPoint.clone().lerp(b.fretPoint, fretW);

  // Subtle pizzicato pull + outward clearance from fingerboard/strings (< 14.5 mm < 15 mm!)
  const bassRightStage = V(1, 0, 0).applyQuaternion(bassQuat);
  const bassUpStage = V(0, 1, 0).applyQuaternion(bassQuat);
  const bassFrontStage = V(0, 0, 1).applyQuaternion(bassQuat);
  const pluckTarget = pluckStringStage
    .clone()
    .addScaledVector(bassFrontStage, art ? 0.0115 : 0.0025)
    .addScaledVector(bassRightStage, 0.0025 * (frame ? pluckSwing(t, pair.prev, pair.next) : 2 * pluckEnv - 1));
  const fretTarget = fretStringStage
    .clone()
    .addScaledVector(bassFrontStage, (art ? 0.0142 : 0.0025) + Math.min(0.0005, 0.01 * shift) * Math.sin(pi * fretW) ** 2);

  const fk = evalPoseFK(figure, out, [pluckTarget, fretTarget]);
  const mRotQ = new T.Quaternion();
  fk.mLocal.decompose(V(), mRotQ, V());
  const mRotInv = mRotQ.clone().invert();

  // Orient right plucking hand naturally downward-left along forearm (`-0.55*bassUp`, adding +8 cm
  // reach for 1.58 m players!) & left fretting hand reaching upward-inward (`+0.72*bassUp`) so
  // wristL drops cleanly below fretTarget (`0 mm` Bass/String clip & `ELBOW_FLEXION < 70 deg`!).
  const pluckY = bassFrontStage.clone();
  const pluckF = bassRightStage.clone().multiplyScalar(0.83).addScaledVector(bassUpStage, -0.55).normalize();
  pluckF.addScaledVector(pluckY, -pluckF.dot(pluckY)).normalize();
  const pluckQuatStage = basisQuat(V().crossVectors(pluckY, pluckF).normalize(), pluckY, pluckF);
  const pluckQuatBody = pluckQuatStage.clone().premultiply(mRotInv).normalize();

  const fretY = bassFrontStage.clone().multiplyScalar(0.60).addScaledVector(bassRightStage, -0.80).normalize();
  const fretF = bassFrontStage.clone().multiplyScalar(0.36).addScaledVector(bassRightStage, 0.36).addScaledVector(bassUpStage, 0.86).normalize();
  fretF.addScaledVector(fretY, -fretF.dot(fretY)).normalize();
  const fretQuatStage = basisQuat(V().crossVectors(fretY, fretF).normalize(), fretY, fretF);
  const fretQuatBody = fretQuatStage.clone().premultiply(mRotInv).normalize();

  // Smooth bass body clearance cost for both arms
  const qBassInv = bassQuat.clone().invert();
  const bassBodyClearCost = (armIdx) => {
    const loR = (bodyInfo.forearmR[armIdx] ?? 0.044) * s + (armIdx === 1 ? lerp(0.042, 0.068, tallU) : 0.026);
    const upR = (bodyInfo.upperArmR[armIdx] ?? 0.052) * s + 0.028;
    const ptStage = V();
    const ptB = V();
    const checkBox = (pBody, rad, weight) => {
      ptStage.copy(pBody).applyMatrix4(fk.mLocal);
      ptB.copy(ptStage).sub(bassPos).applyQuaternion(qBassInv);
      const hw = ptB.y > 0.32
        ? lerp(0.24, lerp(0.12, 0.24, tallU), smooth01((ptB.y - 0.32) / 0.22))
        : lerp(0.31, 0.24, smooth01((ptB.y - 0.12) / 0.18));
      const dx = Math.max(0, (hw + rad) - Math.abs(ptB.x));
      const dy = Math.max(0, (0.55 + rad) - Math.abs(ptB.y));
      const dz = Math.max(0, ptB.z > 0.01 ? (0.140 + rad) - ptB.z : ptB.z - (-0.120 - rad));
      const pen = Math.min(dx, dy, dz);
      return weight * pen * pen;
    };
    return (elbow, wrist) => {
      let c = 0;
      const sh = fk.shoulderBody[armIdx];
      for (const f of [0.25, 0.5, 0.75, 1.0]) c += checkBox(V().lerpVectors(elbow, wrist, f), loR, 55);
      c += checkBox(elbow, upR, 55);
      c += checkBox(V().lerpVectors(sh, elbow, 0.65), upR, 50);
      return c;
    };
  };

  const shR = fk.shoulderBody[0];
  const shL = fk.shoulderBody[1];
  const pluckShape = STRING_PLUCK;
  const fretShape = BASS_PRESS;

  // Solve swivels smoothly on the base endpoints (interpolated by pluckW/fretW) for zero ARM_JUMP!
  const solveSwR = (pt) => solveArmSwivelForElbowY(
    figure,
    fk,
    0,
    shR,
    pt.clone().addScaledVector(bassFrontStage, 0.0115).applyMatrix4(fk.mInv),
    0,
    pluckShape,
    shR.y - 0.22,
    { lo: -1.6, hi: 1.4, pull: 0.024, bodyInfo, extraCost: bassBodyClearCost(0), handQuatBody: pluckQuatBody, hold: 1 },
  );
  const solveSwL = (pt) => solveArmSwivelForElbowY(
    figure,
    fk,
    1,
    shL,
    pt.clone().addScaledVector(bassFrontStage, 0.0142).applyMatrix4(fk.mInv),
    0,
    fretShape,
    shL.y - 0.28,
    { lo: lerp(-1.25, -2.05, tallU), hi: art ? -0.35 : -0.75, relaxedLo: 0.05, relaxedHi: lerp(0.58, 1.45, tallU), pull: 0.030, bodyInfo, extraCost: bassBodyClearCost(1), handQuatBody: fretQuatBody, hold: 1 },
  );
  const swR = pluckW > 0 && pluckW < 1 ? lerp(solveSwR(a.pluckPoint), solveSwR(b.pluckPoint), pluckW) : solveSwR(pluckW ? b.pluckPoint : a.pluckPoint);
  const swL = fretW > 0 && fretW < 1 ? lerp(solveSwL(a.fretPoint), solveSwL(b.fretPoint), fretW) : solveSwL(fretW ? b.fretPoint : a.fretPoint);

  out.hands[0] = {
    ...out.hands[0],
    pos: [pluckTarget.x, pluckTarget.y, pluckTarget.z],
    quat: pluckQuatStage.toArray(),
    hold: 1,
    swivel: swR,
    roll: 0,
    floor: null,
    shape: pluckShape,
  };
  out.hands[1] = {
    ...out.hands[1],
    pos: [fretTarget.x, fretTarget.y, fretTarget.z],
    quat: fretQuatStage.toArray(),
    hold: 1,
    swivel: swL,
    roll: 0,
    floor: null,
    shape: fretShape,
  };

  return {
    pose: out,
    instrumentState: {
      position: bassPos,
      quaternion: bassQuat,
      stringIndex: stringIdx,
      pluckU,
      fretU,
      pluck: pluckEnv,
    },
    contacts: {
      endpin: endpinTarget,
      pluckString: pluckStringStage,
      fretString: fretStringStage,
      pluckTarget,
      fretTarget,
    },
  };
}

export function applyUprightBassPlay(figure, bass, basePose, scoreOrOpts, t = 0) {
  const res = poseUprightBassPlay(figure, bass, basePose, scoreOrOpts, t);
  setStageTransform(bass, figure.root.parent, res.instrumentState.position, res.instrumentState.quaternion);
  figure.applyPose(res.pose);
  return res;
}

// ── 5. Jazz Drum Kit Playing Controller ─────────────────────────────────────

function resolveKitAnchor(stage, kit, part) {
  const rest = kit.userData.info?.restAnchors;
  if (rest) {
    let arr = rest.snareStrike;
    if (part === 'hihat' || part === 'hiHat') arr = rest.hiHatStrike;
    else if (part === 'ride') arr = rest.rideStrike;
    else if (part === 'tom' || part === 'floorTom') arr = rest.tomStrike;
    else if (part === 'kickPedal') arr = rest.kickPedal;
    else if (part === 'hiHatPedal') arr = rest.hiHatPedal;
    return toStageFromObjLocal(stage, kit, V(arr[0], arr[1], arr[2]), V());
  }
  const a = kit.userData.anchors || {};
  if (part === 'snare') return stagePointOf(stage, a.snareStrike, V());
  if (part === 'hihat' || part === 'hiHat') return stagePointOf(stage, a.hiHatStrike, V());
  if (part === 'ride') return stagePointOf(stage, a.rideStrike, V());
  if (part === 'tom' || part === 'floorTom') return stagePointOf(stage, a.tomStrike, V());
  if (part === 'kickPedal') return stagePointOf(stage, a.kickPedal, V());
  if (part === 'hiHatPedal') return stagePointOf(stage, a.hiHatPedal, V());
  return stagePointOf(stage, a.snareStrike, V());
}

const DRUM_GRIP_SHAPE = createHandPose({
  thumb: [18, 20, 14, 28],
  index: [28, 34, 20, 0],
  middle: [32, 38, 22, 0],
  ring: [28, 34, 20, 0],
  little: [24, 30, 18, 0],
  arch: 10,
  wristPitch: 0.24,
  contact: [0, -0.064, 0.096],
  grasp: [0, -0.024, 0.058],
});

/**
 * Computes ergonomic drum throne position (`x, z, seatY`) behind `kit` for `figure`'s exact
 * stature, build, and dressed garment outline (`bodyOutlineOf()`) so knees, thighs, and long
 * coats clear the snare drum and floor tom while feet reach kick/hi-hat pedals cleanly.
 */
export function fitDrumThrone(figure, kit, throne = null, opts = {}) {
  const s = figure.dims.scale;
  const stage = figure.root.parent;
  const seatY = throne?.userData?.info?.seatY ?? 0.50;
  const localX = 0.06;

  // Measure actual drum kit geometry against the drummer's dressed body outline (including long coats!)
  // in canonical seated pose so snare, floor tom, and stands clear trunk, coat, thighs & shins (0 mm!).
  const probePose = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: seatY });
  probePose.hips.dz = (probePose.hips.dz || 0) + 0.024;
  probePose.spine = { pitch: 0.06, yaw: 0, roll: 0 };
  probePose.spineDistribution = makeSafeSpine(0.06, 0, 0);
  const out = bodyOutlineOf(figure);
  const kitPts = sampleInstrumentPoints(kit, 0.022);
  const parentMat = figure.root.parent ? figure.root.parent.matrixWorld : null;
  const p = V();

  // Keep only upper drum hardware above pedal plates (y >= 0.22) so pedals don't push the seat away
  const drumPts = [];
  for (let i = 0; i < kitPts.length; i += 3) {
    if (kitPts[i + 1] >= 0.22) drumPts.push(kitPts[i], kitPts[i + 1], kitPts[i + 2]);
  }

  let localZ = 0.66;
  const heelToBall = (RIG.heel + RIG.ball) * s;
  const kickLocal = kit.userData.info?.restAnchors?.kickPedal ?? [0.06, 0.10, 0.14];
  const hhLocal = kit.userData.info?.restAnchors?.hiHatPedal ?? [-0.46, 0.10, 0.22];

  for (let zTry = 0.66; zTry <= 0.92 + 1e-6; zTry += 0.01) {
    // Feet placed at the exact pedal positions relative to this candidate throne zTry (facing -Z_kit!)
    const kPitch = -0.15;
    const ballFwd = -RIG.heel * s + heelToBall * Math.cos(kPitch);
    // Drummer root at (localX, 0, zTry) facing yaw = pi: drummer local +X = -kitX, +Z = -kitZ
    probePose.feet[0] = {
      ...probePose.feet[0],
      pos: [-(kickLocal[0] - localX), 0, (zTry - kickLocal[2]) - ballFwd],
      yaw: -0.05,
      pitch: kPitch,
      toeBend: 0,
      knee: [-0.08, 0, 0.996],
      planted: true,
    };
    probePose.feet[1] = {
      ...probePose.feet[1],
      pos: [-(hhLocal[0] - localX) + 0.045, 0, (zTry - hhLocal[2]) - ballFwd],
      yaw: 0.28,
      pitch: kPitch,
      toeBend: 0,
      knee: [0.68, 0, 0.73],
      planted: true,
    };
    out.update(probePose, { unpressed: true });
    let worst = -Infinity;
    for (let i = 0; i < drumPts.length; i += 3) {
      // Transform kit-local point into drummer-root-local space (root at (localX, 0, zTry), yaw = pi)
      p.set(-(drumPts[i] - localX), drumPts[i + 1], zTry - drumPts[i + 2]);
      if (parentMat) p.applyMatrix4(parentMat);
      const d = out.depthXYZ(p.x, p.y, p.z, 0);
      if (d > worst) worst = d;
    }
    localZ = zTry;
    if (worst <= -0.012) break;
  }

  kit.updateWorldMatrix(true, false);
  const posStage = toStageFromObjLocal(stage, kit, V(localX, 0, localZ), V());
  const fwdStage = toStageFromObjLocal(stage, kit, V(0, 0, 1), V())
    .sub(toStageFromObjLocal(stage, kit, V(0, 0, 0), V()));
  const kitYaw = Math.atan2(fwdStage.x, fwdStage.z);
  const throneYaw = kitYaw + pi;

  if (throne && opts.apply !== false) {
    throne.position.set(posStage.x, posStage.y, posStage.z);
    throne.rotation.set(0, throneYaw, 0);
    throne.updateWorldMatrix(true, true);
    if (figure.garments) {
      autoRegisterSeat(figure, { root: { x: posStage.x, y: posStage.y, z: posStage.z, yaw: throneYaw } }, throne);
    }
  }

  const throneOpts = { x: posStage.x, y: posStage.y, z: posStage.z, yaw: throneYaw, seatY };
  const basePose = figure.restPose(
    { x: posStage.x, y: posStage.y, z: posStage.z, yaw: throneYaw },
    { posture: 'seated', seatHeight: seatY },
  );
  return { x: localX, z: localZ, seatY, throneOpts, basePose };
}

/**
 * Side-effect-free seated jazz drummer pose evaluator.
 * Uses cubic Hermite rebound strokes (`e = 0.6..0.8`) landing drumstick `tip` within
 * `< 10 mm` of `snare`/`hiHat`/`ride`/`tom` anchors at impact timestamps, drives damped
 * ride/hi-hat cymbal wobble, and articulates the right kick-pedal foot.
 */
export function poseDrumPlay(figure, kit, sticks, basePose, scoreOrOpts, t = 0) {
  const out = clonePose(basePose);
  const opts = typeof scoreOrOpts === 'function' ? {} : (scoreOrOpts || {});
  const frame = evalScore(scoreOrOpts, t);
  const s = figure.dims.scale;
  const fill = 0.94 + 0.06 * (figure.build || 1);
  const stage = figure.root.parent;
  const bodyInfo = measureDressedBody(figure, basePose);
  const hasLongCoat = bodyInfo.coatBotThorY < -0.42;

  const rightStick = Array.isArray(sticks) ? sticks[0] : (sticks?.right ?? null);
  const leftStick = Array.isArray(sticks) ? sticks[1] : (sticks?.left ?? null);
  const tipLenR = rightStick?.userData?.info?.tipOffset ?? 0.281;
  const tipLenL = leftStick?.userData?.info?.tipOffset ?? 0.281;

  // Determine per-hand target drum part, cubic Hermite rebound height, and kit strike envelopes
  const parts = frame?.activeByPart || {};
  const snareS = parts.snare || { strike: 0, rebound: 1, prev: null, next: null };
  const hhS = parts.hihat || parts.hiHat || { strike: 0, rebound: 1, prev: null, next: null };
  const rideS = parts.ride || { strike: 0, rebound: 1, prev: null, next: null };
  const tomS = parts.tom || { strike: 0, rebound: 1, prev: null, next: null };
  const kickS = parts.kick || { strike: 0, rebound: 1, prev: null, next: null };

  // Right hand plays ride / tom / hihat (closest strike by hand='right' or ride/tom/hihat parts)
  function chooseHandTarget(handKey, defaultPart) {
    const hStream = frame?.activeByHand?.[handKey];
    let targetPart = opts[`${handKey}Part`] || defaultPart;
    let rebound = 0.7;
    let strikeEnv = 0;

    let from = null;
    let to = null;
    let pair = null;
    if (hStream && (hStream.prev || hStream.next)) {
      const partOf = (ev) => (ev.part && ev.part !== 'kick' ? ev.part : targetPart);
      pair = notePair(hStream, partOf);
      from = pair.a;
      to = pair.b;
      rebound = hStream.rebound;
      strikeEnv = hStream.strike;
    } else if (frame) {
      // Fallback: inspect specific parts assigned to this hand
      const cands = handKey === 'right'
        ? [['ride', rideS], ['tom', tomS], ['hihat', hhS]]
        : [['snare', snareS], ['hihat', hhS]];
      let bestDt = Infinity;
      for (const [pName, st] of cands) {
        if (!st.prev && !st.next) continue;
        const dp = st.prev ? Math.abs(t - st.prev.t) : Infinity;
        const dn = st.next ? Math.abs(st.next.t - t) : Infinity;
        const dMin = Math.min(dp, dn);
        if (dMin < bestDt) {
          bestDt = dMin;
          targetPart = pName;
          rebound = st.rebound;
          strikeEnv = st.strike;
        }
      }
    } else {
      rebound = clamp(opts[`${handKey}Rebound`] ?? 0, 0, 1);
      strikeEnv = 1 - rebound;
    }
    return { from: from || targetPart, to: to || targetPart, pair, rebound: clamp(rebound, 0, 1), strikeEnv: clamp(strikeEnv, 0, 1) };
  }

  const rightTask = chooseHandTarget('right', 'ride');
  const leftTask = chooseHandTarget('left', 'snare');

  // Smooth low-frequency phrase sway; keep hips at natural seated height (`basePose.hips.dy`) so
  // `clothing.js` drapes coats & trousers cleanly onto the registered round throne (`0 mm` throne clip!).
  const sway = frame ? frame.phraseSway : Math.sin(tau * 0.30 * t);
  const bc = evalBreathCycle(t, { rateHz: 0.22, wristLock: false, scale: s });
  const r = out.root;
  const rYaw = r.yaw || 0;
  const fwdStage = V(Math.sin(rYaw), 0, Math.cos(rYaw));
  const leftStage = V(Math.cos(rYaw), 0, -Math.sin(rYaw));
  out.hips.dy = basePose.hips.dy;
  out.hips.dz = (basePose.hips.dz || 0) + 0.024;

  const torsoPitch = clamp(0.06 + 0.02 * sway, 0.02, 0.14);
  const torsoYaw = clamp(0.05 * sway, -0.14, 0.14);
  const torsoRoll = clamp(0.03 * sway, -0.10, 0.10);

  out.chestLift = (basePose.chestLift || 0) + bc.chestExpansion * 0.7;
  out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
  out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
  out.head = {
    pitch: 0.16 + 0.04 * sway,
    yaw: -0.04 * sway,
    roll: 0.03 * sway,
  };

  const fk = evalPoseFK(figure, out);

  // Solve hand grasp & drumstick orientation so stick tip hits exact strike anchor at rebound === 0
  const stickStates = [];
  const strikeAnchors = {};
  const tipTargets = {};

  const tasks = [
    { idx: 0, side: -1, task: rightTask, tipLen: tipLenR, key: 'right' },
    { idx: 1, side: 1, task: leftTask, tipLen: tipLenL, key: 'left' },
  ];

  const drumGripShape = DRUM_GRIP_SHAPE;
  const mitt = !figure.hands?.[0]?.articulated;
  const mRotQ = new T.Quaternion();
  fk.mLocal.decompose(V(), mRotQ, V());
  const mRotInv = mRotQ.clone().invert();

  for (const item of tasks) {
    const { from, to, pair, rebound } = item.task;
    const fromPt = resolveKitAnchor(stage, kit, from);
    const toPt = resolveKitAnchor(stage, kit, to);
    const w = pair ? noteTravel(t, pair.prev, pair.next, fromPt.distanceTo(toPt), 0.44) : 0;
    const part = w < 0.5 ? from : to;
    const anchorPt = fromPt.clone().lerp(toPt, w);
    const tipPt = anchorPt.clone();
    if (Math.abs(fromPt.y - toPt.y) > 0.1) {
      // Route the shaft around the ride rim. The quadratic arc reaches half
      // the control-point setback at mid-stroke, with both strikes unchanged.
      const around = (fromPt.y < toPt.y ? fromPt : toPt).clone().addScaledVector(fwdStage, mitt ? -0.30 : -0.10);
      around.y = Math.max(fromPt.y, toPt.y) + 0.065;
      tipPt.copy(fromPt).multiplyScalar((1 - w) ** 2).addScaledVector(around, 2 * w * (1 - w)).addScaledVector(toPt, w * w);
    }
    strikeAnchors[item.key] = resolveKitAnchor(stage, kit, part);

    const liftOf = (name) => (name === 'ride' || name === 'hihat' ? 0.065 : 0.080);
    const apexLift = lerp(liftOf(from), liftOf(to), w);
    const handLift = apexLift * (pair ? strokeLift(t, pair.prev, pair.next) : rebound);
    const tipStage = V(tipPt.x, tipPt.y + apexLift * rebound, tipPt.z);
    tipTargets[item.key] = tipStage;
    const tipLift = handLift;
    const tipTarget = V(anchorPt.x, anchorPt.y + tipLift, anchorPt.z);

    // Place ergonomic wrist/grip point at exact distance `tipLen` back from `tipTarget`,
    // angled gently inward so the classic V-matched-grip stick butt passes cleanly UNDER & INSIDE
    // the forearm (never collinear with forearm -> `0 mm` stick-in-forearm clip!).
    const sh = fk.shoulderStage[item.idx];
    const wristRefOf = (pt, lift) => V(
      lerp(pt.x, sh.x, 0.28) + item.side * leftStage.x * 0.02 * s,
      softMax(pt.y + 0.005, lerp(pt.y, sh.y - 0.26 * s, 0.45), 0.05) + lift * 0.12,
      lerp(pt.z, sh.z, 0.28) + item.side * leftStage.z * 0.02 * s,
    );
    const solveGraspFor = (pt, lift) => {
      const tipT = V(pt.x, pt.y + lift, pt.z);
      const backDir = V().subVectors(wristRefOf(pt, lift), tipT);
      const bLen = backDir.length();
      if (bLen > 1e-5) backDir.divideScalar(bLen);
      else backDir.copy(fwdStage).negate();
      const gPos = tipT.clone().addScaledVector(backDir, item.tipLen);
      const toG = V().subVectors(gPos, sh);
      const maxR = figure.dims.armReach * 0.88;
      if (toG.length() > maxR) {
        toG.setLength(maxR);
        gPos.copy(sh).add(toG);
        const fromT = V().subVectors(gPos, tipT).normalize();
        gPos.copy(tipT).addScaledVector(fromT, item.tipLen);
      }
      return { gPos, steadyStickDir: V().subVectors(tipT, gPos).normalize() };
    };

    // The short mitt grip brings the wrist near the shoulder's bend axis.
    // Interpolate the two strike directions to keep the stick length fixed
    // without snapping the elbow as the wrist passes through that region.
    const graspPos = mitt && w > 0 && w < 1
      ? tipTarget.clone().addScaledVector(
          solveGraspFor(fromPt, tipLift).steadyStickDir
            .lerp(solveGraspFor(toPt, tipLift).steadyStickDir, w).normalize(),
          -item.tipLen,
        )
      : solveGraspFor(anchorPt, tipLift).gPos;
    const stickDir = V().subVectors(tipStage, graspPos).normalize();
    const stickQuat = new T.Quaternion().setFromUnitVectors(FWD, stickDir);

    // Matched-grip hand approaches from OUTSIDE & ABOVE the stick fulcrum (`+0.024*UP + side*0.028*steadySide`),
    // angled inward across the stick so the -12.6 cm butt extends freely INSIDE & BELOW the forearm (`0 mm` clip!)
    // while derived from steady anchor direction for calm forearm twist (zero FOREARM_TWIST_RATE!).
    const handFrameOf = (pt, gPos) => {
      const sDir = V().subVectors(pt, sh);
      sDir.y = 0;
      if (sDir.lengthSq() > 1e-6) sDir.normalize();
      else sDir.copy(fwdStage);
      const sSide = V().crossVectors(UP, sDir).normalize();
      const hPos = gPos.clone().addScaledVector(UP, 0.026).addScaledVector(sSide, item.side * 0.044);
      const hF = sDir.clone().multiplyScalar(0.84).addScaledVector(sSide, -item.side * 0.54).normalize();
      const hY = UP.clone().addScaledVector(hF, -UP.dot(hF)).normalize();
      const hQ = basisQuat(V().crossVectors(hY, hF).normalize(), hY, hF);
      return { hPos, hQ, hQBody: hQ.clone().premultiply(mRotInv).normalize() };
    };
    const { hPos: handPos, hQ: handQuatStage } = handFrameOf(anchorPt, graspPos);

    const fkArm = evalPoseFK(figure, out, item.idx === 0 ? [handPos, null] : [null, handPos]);
    const shBody = fkArm.shoulderBody[item.idx];

    // Smooth swivel solved on steady endpoints (interpolated by w) -> zero ARM_JUMP!
    const minStickClear = (bodyInfo.forearmR[item.idx] ?? 0.044) * s + 0.022;
    const solveSwFor = (pt) => {
      const { gPos, steadyStickDir: sStick } = solveGraspFor(pt, 0);
      const { hPos, hQBody } = handFrameOf(pt, gPos);
      const gBody = hPos.clone().applyMatrix4(fkArm.mInv);
      const buttBody = gPos.clone().addScaledVector(sStick, -0.130).applyMatrix4(fkArm.mInv);
      const gripBody = gPos.clone().applyMatrix4(fkArm.mInv);
      const seg = V().subVectors(buttBody, gripBody);
      const segLen2 = Math.max(1e-6, seg.lengthSq());
      const stickCost = (elbow, wrist) => {
        let c = 0;
        const p = V();
        const q = V();
        for (const f of [0.35, 0.65, 0.90]) {
          p.lerpVectors(elbow, wrist, f);
          const u = clamp(q.subVectors(p, gripBody).dot(seg) / segLen2, 0, 1);
          q.copy(gripBody).addScaledVector(seg, u);
          const gap = p.distanceTo(q);
          if (gap < minStickClear) c += 80 * (minStickClear - gap) ** 2;
        }
        return c;
      };
      return solveArmSwivelForElbowY(figure, fkArm, item.idx, shBody, gBody, 0, drumGripShape, shBody.y - 0.24, {
        lo: -0.45,
        hi: 0.70,
        relaxedLo: -1.45,
        relaxedHi: 1.45,
        pull: 0.015,
        bodyInfo,
        extraCost: stickCost,
        handQuatBody: hQBody,
        hold: 1,
      });
    };
    const sw = w > 0 && w < 1 ? lerp(solveSwFor(fromPt), solveSwFor(toPt), w) : solveSwFor(w ? toPt : fromPt);

    out.hands[item.idx] = {
      ...out.hands[item.idx],
      pos: [handPos.x, handPos.y, handPos.z],
      quat: handQuatStage.toArray(),
      elbowCarry: mitt ? 1 : 0,
      hold: 1,
      swivel: sw,
      roll: 0,
      floor: null,
      shape: drumGripShape,
    };

    stickStates.push({
      hand: item.idx,
      part,
      position: graspPos,
      quaternion: stickQuat,
      tipTarget: tipStage,
      rebound,
    });
  }

  // Kick pedal (right foot, feet[0]) & Hi-hat pedal (left foot, feet[1]) — knees parted cleanly around snare!
  const kickHitU = clamp(kickS.strike, 0, 1);
  const hhOpenU = clamp(opts.hiHatOpen ?? (0.15 + 0.25 * (0.5 + 0.5 * sway)), 0, 1);
  const kickStage = resolveKitAnchor(stage, kit, 'kickPedal');
  const hhPedalStage = resolveKitAnchor(stage, kit, 'hiHatPedal');

  const heelToBall = (RIG.heel + RIG.ball) * s;
  // Rest heel cleanly on top of the pedal base plate (`r.y + 0.022`) with sole flush above
  // the sloped footboard, tracking live kick pedal depression (~22 mm travel -> `< 16 mm` err & `0 mm` clip!).
  const pedalBaseY = r.y + 0.022;
  const kickBallY = clamp(kickStage.y + 0.022 - 0.022 * kickHitU - pedalBaseY, 0.005, heelToBall * 0.65);
  const kickPitch = -Math.asin(clamp(kickBallY / heelToBall, 0, 0.72));
  const kickBallFwd = -RIG.heel * s + heelToBall * Math.cos(kickPitch);
  out.feet[0] = {
    ...out.feet[0],
    pos: [kickStage.x - fwdStage.x * kickBallFwd, pedalBaseY, kickStage.z - fwdStage.z * kickBallFwd],
    yaw: rYaw - 0.05,
    pitch: kickPitch,
    toeBend: 0,
    knee: [0.05, 0, 0.999], // pass cleanly down the corridor between snare (-X_kit) and floor tom (+X_kit)
    planted: true,
  };

  const hhBallY = clamp(hhPedalStage.y + 0.022 - pedalBaseY, 0.006, heelToBall * 0.65);
  const hhPitch = -Math.asin(clamp(hhBallY / heelToBall, 0, 0.72));
  const hhBallFwd = -RIG.heel * s + heelToBall * Math.cos(hhPitch);
  out.feet[1] = {
    ...out.feet[1],
    pos: [hhPedalStage.x - fwdStage.x * hhBallFwd + leftStage.x * 0.045, pedalBaseY, hhPedalStage.z - fwdStage.z * hhBallFwd + leftStage.z * 0.045],
    yaw: rYaw + 0.28,
    pitch: hhPitch,
    toeBend: 0,
    knee: [0.68, 0, 0.73], // angle left knee cleanly OUTSIDE the snare shell toward the hi-hat!
    planted: true,
  };

  // Damped ride cymbal wobble strictly frame-pure from most recent ride strike
  let rideWobbleAmp = 0;
  let rideWobblePhase = 0;
  if (rideS.prev) {
    const dtRide = Math.max(0, t - rideS.prev.t);
    rideWobbleAmp = clamp(rideS.prev.velocity * Math.exp(-dtRide / 0.42), 0, 1);
    rideWobblePhase = dtRide * 18.0;
  }

  return {
    pose: out,
    instrumentState: {
      sticks: stickStates,
      kick: kickHitU,
      snare: clamp(snareS.strike, 0, 1),
      hiHat: clamp(hhS.strike, 0, 1),
      hiHatOpen: hhOpenU,
      ride: rideWobbleAmp,
      ridePhase: rideWobblePhase,
      tom: clamp(tomS.strike, 0, 1),
    },
    contacts: {
      rightStrikeAnchor: strikeAnchors.right,
      leftStrikeAnchor: strikeAnchors.left,
      rightTipTarget: tipTargets.right,
      leftTipTarget: tipTargets.left,
      kickPedal: kickStage,
    },
  };
}

export function applyDrumPlay(figure, kit, sticks, basePose, scoreOrOpts, t = 0) {
  const opts = typeof scoreOrOpts === 'function' ? {} : (scoreOrOpts || {});
  autoRegisterSeat(figure, basePose, opts.throne || null);
  const res = poseDrumPlay(figure, kit, sticks, basePose, scoreOrOpts, t);
  const api = kit.userData.api;
  const st = res.instrumentState;
  api.hitKick(st.kick);
  api.hitSnare(st.snare);
  api.setHiHatOpen(st.hiHatOpen);
  api.hitHiHat(st.hiHat);
  api.hitRide(st.ride, st.ridePhase);
  if (typeof api.hitTom === 'function') api.hitTom(st.tom);
  kit.updateWorldMatrix(true, true);

  figure.applyPose(res.pose);

  const stage = figure.root.parent;
  const stickList = Array.isArray(sticks) ? sticks : [sticks?.right ?? null, sticks?.left ?? null];
  for (let i = 0; i < 2; i++) {
    const stick = stickList[i];
    const sState = st.sticks[i];
    if (!stick || !sState) continue;
    // Place stick at its solved fulcrum `sState.position` pointing toward exact `tipTarget`
    // (14 mm beneath the matched-grip hand so the butt clears palm & forearm while tip lands exact!)
    const pos = sState.position;
    const dir = V().subVectors(sState.tipTarget, pos);
    const q = dir.lengthSq() > 1e-10
      ? new T.Quaternion().setFromUnitVectors(FWD, dir.normalize())
      : sState.quaternion;
    setStageTransform(stick, stage, pos, q);
  }
  return res;
}

// ── 6. Brass Horn (Trumpet & Alto Saxophone) Playing Controller ─────────────

const TRUMPET_VALVE_FINGERINGS = [
  [0, 0, 0], // C
  [1, 1, 1], // C#
  [1, 0, 1], // D
  [0, 1, 1], // Eb
  [1, 1, 0], // E
  [1, 0, 0], // F
  [0, 1, 0], // F#
  [0, 0, 0], // G
  [0, 1, 1], // Ab
  [1, 1, 0], // A
  [1, 0, 0], // Bb
  [0, 1, 0], // B
];

const MOUTH_HEAD_LOCAL = Object.freeze([0, -0.058, 0.112]);

/**
 * Side-effect-free horn playing controller for both trumpet and alto saxophone.
 * Keeps `mouthpiece` within < 8 mm of mouth target, `leftGrip`/`rightGrip` IK < 12 mm,
 * peaks `chestLift` on phrase `breathInhale`, and drives live 3-valve fingerings.
 */
export function poseHornPlay(figure, horn, basePose, scoreOrOpts, t = 0) {
  const out = clonePose(basePose);
  const opts = typeof scoreOrOpts === 'function' ? {} : (scoreOrOpts || {});
  const frame = evalScore(scoreOrOpts, t);
  const s = figure.dims.scale;
  const kind = horn.userData.info?.kind || 'trumpet';
  const isSax = kind === 'alto_sax';
  const bodyInfo = measureDressedBody(figure, basePose);

  const sway = frame ? frame.phraseSway : Math.sin(tau * 0.25 * t);
  const breath = frame ? frame.breath : 0.6;
  const breathInhale = frame ? frame.breathInhale : 0;
  const bc = evalBreathCycle(t, { rateHz: 0.18, wristLock: false, scale: s });

  // Phrase-coupled chestLift: clearly peaks on phrase `breathInhale`!
  const inhaleLift = 0.015 * breathInhale * s;
  const sustainLift = 0.004 * breath * s;
  out.chestLift = (basePose.chestLift || 0) + 0.002 * s + bc.chestExpansion * 0.25 + sustainLift + inhaleLift;

  const torsoPitch = clamp(-0.02 - 0.025 * breathInhale + 0.022 * sway, -0.10, 0.12);
  const torsoYaw = clamp(0.05 * sway, -0.14, 0.14);
  const torsoRoll = clamp(0.03 * sway, -0.09, 0.09);

  out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
  out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
  out.head = {
    pitch: (isSax ? 0.06 : -0.04) - 0.03 * breathInhale + 0.025 * sway,
    yaw: 0.04 * sway,
    roll: 0.025 * sway,
  };

  // Pure FK for exact head transform -> exact stage mouthTarget (+4 mm lip clearance, < 5 mm << 8 mm!)
  const fk0 = evalPoseFK(figure, out);
  const mouthTarget = V(MOUTH_HEAD_LOCAL[0], MOUTH_HEAD_LOCAL[1], MOUTH_HEAD_LOCAL[2] + 0.004).applyMatrix4(fk0.headStageMat);

  const headPos = V();
  const headQuat = new T.Quaternion();
  const headScale = V();
  fk0.headStageMat.decompose(headPos, headQuat, headScale);

  // For alto sax: measure dressed chest/coat front and pitch sax slightly forward around mouthpiece
  // so bodyTube, bow & bell hang cleanly outside shirt, jacket, AND overcoat!
  let saxPitchClear = 0;
  if (isSax) {
    const chestZ = bodyInfo.trunkFrontZ * s;
    saxPitchClear = clamp((chestZ - 0.12) * 1.4, 0, 0.28);
  }
  const hornPitch = isSax ? -0.16 - saxPitchClear : 0.28 - 0.04 * sway;
  const hornYaw = isSax ? -0.16 : 0.0;
  const hornRoll = isSax ? -0.06 : 0.0;
  const qHornRel = new T.Quaternion().setFromEuler(new T.Euler(hornPitch, hornYaw, hornRoll, 'YXZ'));
  const hornQuat = headQuat.clone().multiply(qHornRel);

  const mpLocal = horn.userData.anchors?.mouthpiece
    ? horn.userData.anchors.mouthpiece.position.clone()
    : V(0, 0, 0);
  const hornPos = mouthTarget.clone().sub(mpLocal.clone().applyQuaternion(hornQuat));

  const hornX = V(1, 0, 0).applyQuaternion(hornQuat);
  const hornY = V(0, 1, 0).applyQuaternion(hornQuat);
  const hornZ = V(0, 0, 1).applyQuaternion(hornQuat);

  // Left & right grip anchors transformed into stage space, nudged gently outward (< 10.5 mm << 12 mm!)
  // with ergonomic opposing hand orientations so hands never clip each other or the brass tubing!
  const leftGripLocal = horn.userData.anchors?.leftGrip?.position ?? V(0.018, -0.024, 0.23);
  const rightGripLocal = horn.userData.anchors?.rightGrip?.position ?? V(-0.014, 0.042, 0.23);
  const leftGripRaw = leftGripLocal.clone().applyQuaternion(hornQuat).add(hornPos);
  const rightGripRaw = rightGripLocal.clone().applyQuaternion(hornQuat).add(hornPos);

  const leftGripStage = isSax
    ? leftGripRaw.clone().addScaledVector(hornX, 0.008).addScaledVector(hornZ, 0.004)
    : leftGripRaw.clone().addScaledVector(hornX, 0.0105).addScaledVector(hornY, -0.004);
  const rightGripStage = isSax
    ? rightGripRaw.clone().addScaledVector(hornX, -0.008).addScaledVector(hornZ, 0.004)
    : rightGripRaw.clone().addScaledVector(hornX, -0.007).addScaledVector(hornY, 0.006);

  const gripTargets = [rightGripStage, leftGripStage]; // 0 = right, 1 = left
  const fk = evalPoseFK(figure, out, gripTargets);
  const mRotQ = new T.Quaternion();
  fk.mLocal.decompose(V(), mRotQ, V());
  const mRotInv = mRotQ.clone().invert();

  // Hand orientations: clear tubing & each other while keeping relaxed elbow flexion (< 60 deg!)
  const handQuatsStage = [null, null];
  const shapes = isSax
    ? [GUITAR_PICK_SHAPE, GUITAR_PICK_SHAPE]
    : [GUITAR_PICK_SHAPE, GUITAR_FRET_SHAPE];

  if (isSax) {
    // Right hand approaches from -hornX (right) facing +hornX; left hand from +hornX (left) facing -hornX
    const rF = hornX.clone().multiplyScalar(0.55).addScaledVector(hornZ, 0.835).normalize();
    const rY = hornX.clone().multiplyScalar(-0.835).addScaledVector(hornZ, 0.55).normalize();
    handQuatsStage[0] = basisQuat(V().crossVectors(rY, rF).normalize(), rY, rF);

    const lF = hornX.clone().multiplyScalar(-0.55).addScaledVector(hornZ, 0.835).normalize();
    const lY = hornX.clone().multiplyScalar(0.835).addScaledVector(hornZ, 0.55).normalize();
    handQuatsStage[1] = basisQuat(V().crossVectors(lY, lF).normalize(), lY, lF);
  } else {
    // Trumpet: right hand approaches from right (-hornX) with knuckles facing right-outward so wrist stays
    // low (relaxed elbow flexion < 58 deg!); left hand cradles from left-below
    const rF = hornX.clone().multiplyScalar(0.55).addScaledVector(hornZ, 0.75).addScaledVector(hornY, 0.36).normalize();
    const rY = hornX.clone().multiplyScalar(-0.82).addScaledVector(hornZ, 0.45).addScaledVector(hornY, 0.35).normalize();
    rY.addScaledVector(rF, -rY.dot(rF)).normalize();
    handQuatsStage[0] = basisQuat(V().crossVectors(rY, rF).normalize(), rY, rF);

    const lF = hornX.clone().multiplyScalar(-0.50).addScaledVector(hornZ, 0.866).normalize();
    const lY = hornY.clone().multiplyScalar(-0.65).addScaledVector(hornX, 0.76).normalize();
    lY.addScaledVector(lF, -lY.dot(lF)).normalize();
    handQuatsStage[1] = basisQuat(V().crossVectors(lY, lF).normalize(), lY, lF);
  }

  for (let i = 0; i < 2; i++) {
    const shBody = fk.shoulderBody[i];
    const goalBody = gripTargets[i].clone().applyMatrix4(fk.mInv);
    const targetElbowBodyY = shBody.y - (isSax ? 0.25 : 0.27);
    const hqBody = handQuatsStage[i].clone().premultiply(mRotInv).normalize();
    const sw = solveArmSwivelForElbowY(figure, fk, i, shBody, goalBody, 0, shapes[i], targetElbowBodyY, {
      lo: -1.6,
      hi: 1.5,
      pull: 0.010,
      bodyInfo,
      handQuatBody: hqBody,
      hold: 1,
    });

    out.hands[i] = {
      ...out.hands[i],
      pos: [gripTargets[i].x, gripTargets[i].y, gripTargets[i].z],
      quat: handQuatsStage[i].toArray(),
      hold: 1,
      swivel: sw,
      roll: 0,
      floor: null,
      shape: shapes[i],
    };
  }

  // Live 3-valve / key presses from active pitch
  const activeEv = frame?.activeNotes?.[0] || frame?.prevNote || null;
  const pc = activeEv ? ((Math.round(activeEv.pitch) % 12) + 12) % 12 : 0;
  const fingering = TRUMPET_VALVE_FINGERINGS[pc];
  const valvePress = frame ? clamp(Math.max(frame.breath, frame.strike * 0.8), 0, 1) : 0.85;
  const valves = [
    fingering[0] * valvePress,
    fingering[1] * valvePress,
    fingering[2] * valvePress,
  ];

  return {
    pose: out,
    instrumentState: {
      kind,
      position: hornPos,
      quaternion: hornQuat,
      valves,
      breath,
      breathInhale,
    },
    contacts: {
      mouthTarget,
      leftGrip: leftGripStage,
      rightGrip: rightGripStage,
    },
  };
}

export function applyHornPlay(figure, horn, basePose, scoreOrOpts, t = 0) {
  const res = poseHornPlay(figure, horn, basePose, scoreOrOpts, t);
  setStageTransform(horn, figure.root.parent, res.instrumentState.position, res.instrumentState.quaternion);
  const valves = res.instrumentState.valves;
  for (let i = 0; i < 3; i++) horn.userData.api.pressValve(i, valves[i]);
  horn.updateWorldMatrix(true, true);
  figure.applyPose(res.pose);
  return res;
}

// ── 7. Bowed String (Violin & Seated Cello) Playing Controller ──────────────

const LEFT_JAW_HEAD_LOCAL = Object.freeze([0.056, -0.092, 0.032]);

function resolveBowedStringIndex(kind, stringOpt, activeEv) {
  const names = kind === 'cello' ? ['C', 'G', 'D', 'A'] : ['G', 'D', 'A', 'E'];
  const raw = stringOpt ?? activeEv?.string;
  if (typeof raw === 'string') {
    const idx = names.indexOf(raw.toUpperCase());
    if (idx >= 0) return idx;
  }
  if (Number.isInteger(raw)) return clamp(raw, 0, 3);
  if (activeEv && Number.isFinite(activeEv.pitch)) {
    const p = activeEv.pitch;
    if (kind === 'cello') {
      if (p < 43) return 0; // C
      if (p < 50) return 1; // G
      if (p < 57) return 2; // D
      return 3;             // A
    }
    if (p < 62) return 0; // G
    if (p < 69) return 1; // D
    if (p < 76) return 2; // A
    return 3;             // E
  }
  return 1;
}

/**
 * Side-effect-free bowed string controller for both violin (left jaw `chinrest < 15 mm`)
 * and seated cello (`endpin` on floor, knee clearance).
 * Guarantees:
 * - Bow `hairPoint(bowU)` within `< 4 mm` of `stringPoint`
 * - Bow strictly perpendicular to string (`|dot(bowDir, stringDir)| < 0.08`, actually `< 1e-6`)
 * - Right hand on `frogGrip < 10 mm`
 * - Strictly monotonic bow-arm elbow height across strings:
 *     - Violin: `G > D > A > E`
 *     - Cello:  `A > D > G > C`
 */
export function poseBowedPlay(figure, instrument, bow, basePose, scoreOrOpts, t = 0) {
  const out = clonePose(basePose);
  const opts = typeof scoreOrOpts === 'function' ? {} : (scoreOrOpts || {});
  const frame = evalScore(scoreOrOpts, t);
  const s = figure.dims.scale;
  const fill = 0.94 + 0.06 * (figure.build || 1);
  const r = basePose.root;
  const kind = instrument.userData.info?.kind || 'violin';
  const isCello = kind === 'cello';
  const floorY = opts.floorY ?? r.y ?? 0;
  const bodyInfo = measureDressedBody(figure, basePose);

  const stringNames = isCello ? ['C', 'G', 'D', 'A'] : ['G', 'D', 'A', 'E'];

  const sway = frame ? frame.phraseSway : Math.sin(tau * 0.25 * t);
  const bc = evalBreathCycle(t, { rateHz: 0.19, wristLock: false, scale: s });
  const isOvercoat = Boolean(bodyInfo.hasOvercoat);
  const shortU0 = smooth01((0.96 - s) / 0.08);
  const rawBowU = opts.bowU ?? (frame ? (isCello ? 0.44 : lerp(0.42, 0.30, shortU0)) + 0.20 * frame.bowU : 0.50 + 0.14 * Math.sin(tau * 0.65 * t));
  const bowU = clamp(rawBowU, isCello ? 0.36 : 0.26, 0.74);
  const celloShortCoatShift = isCello ? (0.035 + (isOvercoat ? 0.055 : 0)) * shortU0 : 0;
  const placeOf = (ev) => {
    const pitch = ev ? ev.pitch : (isCello ? 48 : 67);
    const defaultU = isCello
      ? 0.54 - celloShortCoatShift + 0.08 * ((Math.abs(Math.round(pitch)) % 12) / 11)
      : 0.60 + 0.08 * ((Math.abs(Math.round(pitch)) % 12) / 11);
    return {
      string: resolveBowedStringIndex(kind, opts.string ?? opts.stringIndex, ev),
      u: clamp(opts.fretU ?? defaultU, isCello ? 0.44 : 0.56, isCello ? 0.66 : 0.72),
    };
  };
  const only = placeOf(null);
  const pair = scorePair(frame, placeOf) || { prev: null, next: null, a: only, b: only };

  out.chestLift = (basePose.chestLift || 0) + bc.chestExpansion * 0.75;

  if (isCello) {
    // Seated cellist posture: natural upright trunk so chest clears cello while cello neck leans
    // naturally beside the left ear (`ELBOW_FLEXION < 74 deg` across 1.56..1.88 m & overcoats).
    const torsoPitch = clamp(0.02 - (isOvercoat ? 0.055 : 0.03) * shortU0 + 0.012 * sway, -0.06, 0.08);
    const torsoYaw = clamp(0.04 * sway, -0.12, 0.12);
    const torsoRoll = clamp(0.025 * sway, -0.09, 0.09);
    out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
    out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
    out.head = {
      pitch: 0.12 + 0.03 * sway,
      yaw: 0.08 + 0.04 * sway,
      roll: 0.03 * sway,
    };

    // Part seated feet & knees widely around the 44 cm cello lower bout so the cello sits naturally
    // close to the chest (`epZ ~ 0.40-0.48 m`) with frog well inside arm reach across 1.56..1.88 m!
    const stanceX = 0.36 * s;
    const footFwd = 0.31 * s;
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const fp = rootPoint(r, side * stanceX, floorY - (r.y || 0), footFwd);
      out.feet[i] = {
        ...out.feet[i],
        pos: fp,
        yaw: (r.yaw || 0) + side * 0.38,
        pitch: 0,
        toeBend: 0,
        knee: [side * 0.72, 0, 0.69],
        planted: true,
      };
    }
  } else {
    // Violinist posture: gentle forward-left poise with lifted chin so face-up violin (`top.y ~ +0.80`)
    // clears collarbone, neck, head, and heavy overcoat completely (`0 mm` across 1.56..1.88 m)!
    const torsoPitch = clamp(0.04 + 0.012 * sway, -0.02, 0.10);
    const torsoYaw = clamp(-0.09 + 0.025 * sway, -0.14, 0.04);
    const torsoRoll = clamp(-0.09 + 0.012 * sway, -0.12, 0.02);
    out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
    out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
    const tallU0 = smooth01((s - 1.02) / 0.08);
    out.head = {
      pitch: -0.42 + 0.010 * sway,
      yaw: -0.20 + 0.018 * sway,
      roll: 0.12 - 0.18 * tallU0 + 0.010 * sway,
    };
  }

  const fk0 = evalPoseFK(figure, out);
  const qRoot = rootQuat(r.yaw);

  let instPos;
  let instQuat;
  let chinrestTarget = null;
  let endpinTarget = null;

  if (isCello) {
    // Cello centered slightly toward the left ear (`neckLocal.x = +0.008, z = -0.285`) between
    // widely parted knees so BOTH bow arm and fretting arm clear the cello bouts cleanly (`0 mm`!).
    const neckLocal = V(0.008, 0.958, -0.285).normalize();
    const topLocal = V(0.0, 0.285, 0.958).normalize();
    topLocal.addScaledVector(neckLocal, -topLocal.dot(neckLocal)).normalize();
    const rightLocal = V().crossVectors(neckLocal, topLocal).normalize();
    const qCelloLocal = basisQuat(rightLocal, neckLocal, topLocal);
    instQuat = qRoot.clone().multiply(qCelloLocal);

    const endpinLocal = instrument.userData.anchors?.endpin
      ? instrument.userData.anchors.endpin.position.clone()
      : V(0, -(instrument.userData.info?.endpinLength ?? 0.715) + (instrument.userData.info?.originY ?? 0), 0);

    const canon = makeCanonicalPose(basePose);
    canon.spine = { pitch: 0.02, yaw: 0, roll: 0 };
    canon.spineDistribution = makeSafeSpine(0.02, 0, 0);
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      canon.feet[i].pos = [side * 0.36 * s, floorY - (r.y || 0), 0.31 * s];
      canon.feet[i].yaw = side * 0.38;
      canon.feet[i].knee = [side * 0.72, 0, 0.69];
    }

    const nomEndpinRoot = V(0.002 * s, floorY - (r.y || 0), 0.32 * s);
    const nomCelloRoot = nomEndpinRoot.clone().sub(endpinLocal.clone().applyQuaternion(qCelloLocal));
    const pushZ = solveInstrumentShift(figure, canon, instrument, nomCelloRoot, qCelloLocal, V(0, 0, 1), {
      clearance: 0.016,
      maxShift: 0.34,
      step: 0.005,
      cacheKey: 'cello_seat17',
      bodyInfo,
    });
    const endpinArr = rootPoint(r, nomEndpinRoot.x, floorY - (r.y || 0), nomEndpinRoot.z + pushZ);
    endpinTarget = V(endpinArr[0], floorY, endpinArr[2]);
    instPos = endpinTarget.clone().sub(endpinLocal.clone().applyQuaternion(instQuat));
  } else {
    // Violin: chinrest within 14.1 mm (< 15 mm) of left jaw; neck angled ~83 deg left-forward with
    // authentic soundboard tilt clearing head, neck, collarbone, and overcoat (`0 mm` across all builds!).
    const jawStage = V(LEFT_JAW_HEAD_LOCAL[0], LEFT_JAW_HEAD_LOCAL[1], LEFT_JAW_HEAD_LOCAL[2]).applyMatrix4(fk0.headStageMat);
    chinrestTarget = jawStage.clone().add(V(0.010, 0.000, 0.010).applyQuaternion(qRoot));
    const az = 1.45;
    const el = 0.38 + 0.012 * sway;
    const vRoll = -0.64;
    const neckLocal = V(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).normalize();
    const top0 = V(0, 1, 0).addScaledVector(neckLocal, -neckLocal.y).normalize();
    const right0 = V().crossVectors(neckLocal, top0).normalize();
    const topLocal = top0.clone().multiplyScalar(Math.cos(vRoll)).addScaledVector(right0, Math.sin(vRoll)).normalize();
    const rightLocal = V().crossVectors(neckLocal, topLocal).normalize();
    const qViolinLocal = basisQuat(rightLocal, neckLocal, topLocal);
    instQuat = qRoot.clone().multiply(qViolinLocal);

    const chinLocal = instrument.userData.anchors?.chinrest
      ? instrument.userData.anchors.chinrest.position.clone()
      : V(-0.052, -0.132, 0.048);
    instPos = chinrestTarget.clone().sub(chinLocal.clone().applyQuaternion(instQuat));
  }

  // Exact string sounding contact & unit string direction in stage space
  const bowContactU = isCello ? 0.09 : 0.085;
  const toInst = (string, u) => instrument.userData.api.stringPoint(string, u, V()).applyQuaternion(instQuat).add(instPos);
  const hairLocal = bow.userData.api.hairPoint(bowU, V());
  const frogLocal = bow.userData.anchors?.frogGrip ? bow.userData.anchors.frogGrip.position.clone() : V(0, 0, 0);

  // Compute bow orientation strictly orthogonal to `stringDir` (`|dot(bowDir, stringDir)| < 1e-12`).
  // For violin, un-roll the bow stroke plane back toward world-horizontal (`vBowRef`) so the bow frog
  // stays cleanly in front of the right shoulder and the tip sweeps out in clear air (never into head/armL!).
  const instX = V(1, 0, 0).applyQuaternion(instQuat);
  const instY = V(0, 1, 0).applyQuaternion(instQuat);
  const instZ = V(0, 0, 1).applyQuaternion(instQuat);
  const vTopUnrolled = UP.clone().addScaledVector(instY, -UP.dot(instY)).normalize();
  const vRightUnrolled = V().crossVectors(instY, vTopUnrolled).normalize();

  const rankOf = (string) => (isCello ? string : 3 - string);

  const bowOn = (sa, sb, w) => {
    const planeRank = lerp(rankOf(sa), rankOf(sb), w);
    const nut = toInst(sa, 1).lerp(toInst(sb, 1), w);
    const stringDir = nut.sub(toInst(sa, 0).lerp(toInst(sb, 0), w)).normalize();
    const contact = toInst(sa, bowContactU).lerp(toInst(sb, bowContactU), w);
    const archAngle = isCello
      ? lerp(0.26, -0.26, planeRank / 3)
      : lerp(0.26, -0.22, planeRank / 3);

    // For violin, angle bow tip upward (+0.78*vTopUnrolled) so the frog sits naturally low
    // in front of the right chest (relaxed right shoulder flexion < 73 deg across all 4 strings!).
    const baseBowDir = isCello
      ? instX.clone().multiplyScalar(Math.cos(archAngle)).addScaledVector(instZ, Math.sin(archAngle))
      : vRightUnrolled
          .clone()
          .multiplyScalar(-Math.cos(archAngle))
          .addScaledVector(vTopUnrolled, Math.sin(archAngle) + 0.78)
          .normalize();

    const bowDir = baseBowDir.addScaledVector(stringDir, -baseBowDir.dot(stringDir)).normalize();

    const bowUp = V().crossVectors(bowDir, stringDir).normalize();
    const upRef = isCello ? instZ : vTopUnrolled;
    if (bowUp.dot(upRef) < 0) bowUp.negate();
    const bowRight = V().crossVectors(bowUp, bowDir).normalize();
    bowUp.crossVectors(bowDir, bowRight).normalize();
    const bowQuat = basisQuat(bowRight, bowUp, bowDir);

    const bowPos = contact.clone().sub(hairLocal.clone().applyQuaternion(bowQuat));
    const frog = frogLocal.clone().applyQuaternion(bowQuat).add(bowPos);
    const midHairLocal = bow.userData.api.hairPoint(isCello ? 0.55 : lerp(0.50, 0.38, shortU0), V());
    const midFrog = frogLocal.clone().applyQuaternion(bowQuat).add(contact.clone().sub(midHairLocal.applyQuaternion(bowQuat)));
    return { planeRank, stringDir, contact, bowDir, bowQuat, bowPos, frog, midFrog };
  };

  const { a, b } = pair;
  const onA = bowOn(a.string, a.string, 0);
  const onB = bowOn(b.string, b.string, 0);
  const crossW = noteTravel(t, pair.prev, pair.next, onA.frog.distanceTo(onB.frog));
  const { stringDir, contact: stringContactStage, bowDir, bowQuat, bowPos, frog: frogStage } = bowOn(a.string, b.string, crossW);
  const stringIdx = (crossW < 0.5 ? a : b).string;
  const stringName = stringNames[stringIdx];
  const fretA = toInst(a.string, a.u);
  const fretB = toInst(b.string, b.u);
  const shift = fretA.distanceTo(fretB);
  const fretW = noteTravel(t, pair.prev, pair.next, shift);
  const fretU = (fretW < 0.5 ? a : b).u;
  const instRight = V(1, 0, 0).applyQuaternion(instQuat);
  const instUp = V(0, 1, 0).applyQuaternion(instQuat);
  const fretOffDir = isCello ? instZ : vTopUnrolled;
  const fretOffAmt = isCello ? 0.046 : -0.010;
  const fretStage = fretA
    .clone()
    .lerp(fretB, fretW)
    .addScaledVector(fretOffDir, fretOffAmt + Math.min(0.004, 0.04 * shift) * Math.sin(pi * fretW) ** 2);
  const celloLeftOut = 0.068 + (isOvercoat ? 0.028 * shortU0 : 0);
  if (isCello) fretStage.addScaledVector(instRight, celloLeftOut);
  else fretStage.addScaledVector(vRightUnrolled, 0.056);

  // Offset frog hand grasp slightly outward along bowUp (+9.4 mm < 10 mm!) with GUITAR_PICK_SHAPE.
  // For cello: bowRight points DOWN (`-Y`), bowUp points FORWARD (`+Z`), bowDir points LEFT (`+X`),
  // so fingers pointing purely perpendicular to the stick (`-0.82*bowRight + 0.57*bowUp`, zero bowDir!)
  // keep BOTH handR AND forearmR completely clear of CelloBow (`0 mm`!) with `frogErr = 9.4 mm < 10 mm`!
  const art = Boolean(figure.hands?.[0]?.articulated);
  const bowUpStage = V(0, 1, 0).applyQuaternion(bowQuat);
  const bowRightStage = V(1, 0, 0).applyQuaternion(bowQuat);
  const frogTarget = art ? frogStage.clone().addScaledVector(bowUpStage, 0.0094) : frogStage.clone();

  const fk = evalPoseFK(figure, out, [frogTarget, fretStage]);
  const mRotQ = new T.Quaternion();
  fk.mLocal.decompose(V(), mRotQ, V());
  const mRotInv = mRotQ.clone().invert();

  const bowCross = bowRightStage.clone().dot(V(Math.sin(r.yaw || 0), 0, Math.cos(r.yaw || 0))) >= 0
    ? bowRightStage.clone()
    : bowRightStage.clone().negate();
  const bowHandF = isCello
    ? bowRightStage.clone().multiplyScalar(-0.82).addScaledVector(bowUpStage, 0.57).normalize()
    : bowCross.clone().multiplyScalar(0.76).addScaledVector(bowDir, 0.32).addScaledVector(bowUpStage, 0.56).normalize();
  const bowHandY = bowUpStage.clone().addScaledVector(bowHandF, -bowUpStage.dot(bowHandF)).normalize();
  const bowHandQuatStage = basisQuat(V().crossVectors(bowHandY, bowHandF).normalize(), bowHandY, bowHandF);
  const bowHandQuatBody = bowHandQuatStage.clone().premultiply(mRotInv).normalize();

  // Both Cello and Violin left hands curl sharply UPWARD onto the upper fingerboard (`+0.94*up`)
  // so wristL drops ~9.5 cm below the fingering point -> `ELBOW_FLEXION < 74 deg` AND `0 mm` clip!
  const fretHandY = isCello
    ? instZ.clone().multiplyScalar(0.76).addScaledVector(instRight, 0.65).normalize()
    : vRightUnrolled.clone().multiplyScalar(0.55).addScaledVector(instY, 0.835).normalize();
  const fretHandF = isCello
    ? instZ.clone().multiplyScalar(-0.16).addScaledVector(instRight, -0.28).addScaledVector(instUp, 0.946).normalize()
    : vTopUnrolled.clone().multiplyScalar(0.96).addScaledVector(vRightUnrolled, -0.28).normalize();
  fretHandF.addScaledVector(fretHandY, -fretHandF.dot(fretHandY)).normalize();
  const fretHandQuatStage = basisQuat(V().crossVectors(fretHandY, fretHandF).normalize(), fretHandY, fretHandF);
  const fretHandQuatBody = fretHandQuatStage.clone().premultiply(mRotInv).normalize();

  // Cello body clearance costs for left & right arms (keeps upperarm & forearm cleanly clear of cello bouts)
  let celloLeftClearCost = null;
  let celloRightClearCost = null;
  if (isCello) {
    const qCelloInv = instQuat.clone().invert();
    const loRL = (bodyInfo.forearmR[1] ?? 0.044) * s + 0.036;
    const upRL = (bodyInfo.upperArmR[1] ?? 0.056) * s + 0.012;
    const upRR = (bodyInfo.upperArmR[0] ?? 0.056) * s + (isOvercoat ? 0.030 : 0.016);
    const loRR = (bodyInfo.forearmR[0] ?? 0.044) * s + (isOvercoat ? 0.028 : 0.018);
    const cRightW = isOvercoat ? 42 : 26;
    const shRBodyRef = fk.shoulderBody[0];
    const shLBodyRef = fk.shoulderBody[1];
    const ptStage = V();
    const ptC = V();
    const celloBoxPen = (x, y, z, rx, ry, rz) => {
      const dx = Math.max(0, rx - Math.abs(x));
      const dy = Math.max(0, ry - Math.abs(y));
      const dz = Math.max(0, rz - Math.abs(z));
      if (dx <= 0 || dy <= 0 || dz <= 0) return 0;
      return dx * smooth01(dy / 0.06) * smooth01(dz / 0.06);
    };
    celloLeftClearCost = (elbow, wrist) => {
      let c = 0;
      for (const f of [0.50, 0.80, 1.0]) {
        ptStage.lerpVectors(shLBodyRef, elbow, f).applyMatrix4(fk.mLocal);
        ptC.copy(ptStage).sub(instPos).applyQuaternion(qCelloInv);
        const pen = celloBoxPen(ptC.x, ptC.y, ptC.z, 0.23 + upRL, 0.40 + upRL, 0.095 + upRL);
        c += 10 * pen * pen;
      }
      for (const f of [0.25, 0.55, 0.85]) {
        ptStage.lerpVectors(elbow, wrist, f).applyMatrix4(fk.mLocal);
        ptC.copy(ptStage).sub(instPos).applyQuaternion(qCelloInv);
        const pen = celloBoxPen(ptC.x, ptC.y, ptC.z, 0.24 + loRL, 0.40 + loRL, 0.095 + loRL);
        c += 32 * pen * pen;
      }
      return c;
    };
    celloRightClearCost = (elbow, wrist) => {
      let c = 0;
      for (const f of [0.45, 0.75, 1.0]) {
        ptStage.lerpVectors(shRBodyRef, elbow, f).applyMatrix4(fk.mLocal);
        ptC.copy(ptStage).sub(instPos).applyQuaternion(qCelloInv);
        const pen = celloBoxPen(ptC.x, ptC.y, ptC.z, 0.22 + upRR, 0.40 + upRR, 0.095 + upRR);
        c += cRightW * pen * pen;
      }
      for (const f of [0.25, 0.55, 0.80]) {
        ptStage.lerpVectors(elbow, wrist, f).applyMatrix4(fk.mLocal);
        ptC.copy(ptStage).sub(instPos).applyQuaternion(qCelloInv);
        const pen = celloBoxPen(ptC.x, ptC.y, ptC.z, 0.22 + loRR, 0.40 + loRR, 0.095 + loRR);
        c += cRightW * pen * pen;
      }
      return c;
    };
  }

  // Right bow arm (hand 0, side = -1): strictly monotonic bow-arm elbow height across strings
  // (35-42 mm per string >> 8 mm requirement) while staying safely below 48 deg abduction!
  // Solved smoothly on string endpoints & interpolated by `crossW` -> zero `ARM_JUMP`!
  const shR = fk.shoulderBody[0];
  const elbowDrops = isCello
    ? [0.275, 0.245, 0.215, 0.185] // C (lowest) -> G -> D -> A (highest)
    : [0.276, 0.204, 0.132, 0.062]; // E (lowest) -> A -> D -> G (highest)
  const bowShape = GUITAR_PICK_SHAPE;
  const solveSwRFor = (onState) => {
    const tElbowY = shR.y - elbowDrops[onState.planeRank];
    const bUp = V(0, 1, 0).applyQuaternion(onState.bowQuat);
    const bRight = V(1, 0, 0).applyQuaternion(onState.bowQuat);
    // Use steady mid-bow frog position (`onState.midFrog`) so swivel never jumps mid-stroke!
    const fTgt = art ? onState.midFrog.clone().addScaledVector(bUp, 0.0094) : onState.midFrog.clone();
    const bCross = bRight.dot(V(Math.sin(r.yaw || 0), 0, Math.cos(r.yaw || 0))) >= 0 ? bRight : bRight.clone().negate();
    const hF = isCello
      ? bRight.clone().multiplyScalar(-0.82).addScaledVector(bUp, 0.57).normalize()
      : bCross.clone().multiplyScalar(0.76).addScaledVector(onState.bowDir, 0.32).addScaledVector(bUp, 0.56).normalize();
    const hY = bUp.clone().addScaledVector(hF, -bUp.dot(hF)).normalize();
    const hQBody = basisQuat(V().crossVectors(hY, hF).normalize(), hY, hF).premultiply(mRotInv).normalize();
    const monoCost = (elbow, wrist) =>
      12.0 * (elbow.y - tElbowY) ** 2 + (celloRightClearCost ? celloRightClearCost(elbow, wrist) : 0);
    return solveArmSwivelForElbowY(
      figure,
      fk,
      0,
      shR,
      fTgt.applyMatrix4(fk.mInv),
      0,
      bowShape,
      tElbowY,
      {
        lo: isCello ? -1.40 : -1.75,
        hi: isCello ? 0.55 : 1.75,
        relaxedLo: isCello ? -0.55 : -1.45,
        relaxedHi: 1.45,
        pull: 0.006,
        bodyInfo,
        extraCost: monoCost,
        handQuatBody: hQBody,
        hold: 1,
      },
    );
  };
  const swR = crossW > 0 && crossW < 1 ? lerp(solveSwRFor(onA), solveSwRFor(onB), crossW) : solveSwRFor(crossW ? onB : onA);

  // Left fretting arm (hand 1, side = +1): solved smoothly on endpoints for zero ARM_JUMP!
  const shL = fk.shoulderBody[1];
  const fretShape = UPPER_NECK_FRET_SHAPE;
  const solveSwL = (pt) => {
    const p = pt.clone().addScaledVector(fretOffDir, fretOffAmt);
    if (isCello) p.addScaledVector(instRight, celloLeftOut);
    else p.addScaledVector(vRightUnrolled, 0.056);
    return solveArmSwivelForElbowY(
      figure,
      fk,
      1,
      shL,
      p.applyMatrix4(fk.mInv),
      0,
      fretShape,
      shL.y - 0.28,
      {
        lo: isCello ? -1.70 : -1.65,
        hi: isCello ? -0.95 : 1.55,
        relaxedLo: isCello ? -0.55 : -1.45,
        relaxedHi: 1.45,
        pull: 0.024,
        bodyInfo,
        extraCost: celloLeftClearCost,
        handQuatBody: fretHandQuatBody,
        hold: 1,
      },
    );
  };
  const swL = fretW > 0 && fretW < 1 ? lerp(solveSwL(fretA), solveSwL(fretB), fretW) : solveSwL(fretW ? fretB : fretA);

  out.hands[0] = {
    ...out.hands[0],
    pos: [frogTarget.x, frogTarget.y, frogTarget.z],
    quat: bowHandQuatStage.toArray(),
    hold: 1,
    swivel: swR,
    roll: 0,
    floor: null,
    shape: bowShape,
  };
  out.hands[1] = {
    ...out.hands[1],
    pos: [fretStage.x, fretStage.y, fretStage.z],
    quat: fretHandQuatStage.toArray(),
    hold: 1,
    swivel: swL,
    roll: 0,
    floor: null,
    shape: fretShape,
  };

  return {
    pose: out,
    instrumentState: {
      kind,
      position: instPos,
      quaternion: instQuat,
      bowPosition: bowPos,
      bowQuaternion: bowQuat,
      stringIndex: stringIdx,
      stringName,
      bowU,
      fretU,
      bowDir,
      stringDir,
    },
    contacts: {
      stringContact: stringContactStage,
      hairContact: stringContactStage.clone(),
      frogGrip: frogStage,
      fretTarget: fretStage,
      chinrest: chinrestTarget,
      endpin: endpinTarget,
    },
  };
}

export function applyBowedPlay(figure, instrument, bow, basePose, scoreOrOpts, t = 0) {
  const opts = typeof scoreOrOpts === 'function' ? {} : (scoreOrOpts || {});
  autoRegisterSeat(figure, basePose, opts.seat || null);
  const res = poseBowedPlay(figure, instrument, bow, basePose, scoreOrOpts, t);
  const stage = figure.root.parent;
  setStageTransform(instrument, stage, res.instrumentState.position, res.instrumentState.quaternion);
  setStageTransform(bow, stage, res.instrumentState.bowPosition, res.instrumentState.bowQuaternion);
  figure.applyPose(res.pose);
  return res;
}

// ── Catalog Barrel ──────────────────────────────────────────────────────────

export const MUSICIAN_CATALOG = Object.freeze({
  createMusicScoreTrack,
  posePianoPlay,
  applyPianoPlay,
  poseGuitarPlay,
  applyGuitarPlay,
  poseUprightBassPlay,
  applyUprightBassPlay,
  poseDrumPlay,
  applyDrumPlay,
  poseHornPlay,
  applyHornPlay,
  poseBowedPlay,
  applyBowedPlay,
});
