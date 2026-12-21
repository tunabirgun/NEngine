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
} from '../kinematics/index.js';
import { RIG, HAND_PRESETS, resolveHandShape, clonePose } from './figures.js';
import { rootPoint, stagePointOf, setStageTransform } from './motions.js';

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
    const hand = ev.hand != null ? String(ev.hand) : 'right';
    return Object.freeze({
      id: idx,
      t,
      end: t + duration,
      pitch,
      velocity,
      duration,
      part,
      hand,
      string: ev.string ?? null,
    });
  });

  sorted.sort((a, b) => a.t - b.t || a.id - b.id);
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

  function queryStream(idxObj, t) {
    if (!idxObj || idxObj.list.length === 0) {
      return {
        prev: null,
        next: null,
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

    // Collect active notes at t walking backward only while maxEnd >= t (O(log n + k))
    const active = [];
    for (let i = prevIdx; i >= 0; i--) {
      if (maxEnd[i] < t - 0.08) break;
      const ev = list[i];
      if (t >= ev.t && t <= ev.end) active.push(ev);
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
    return { prev, next, prevIndex: prevIdx, active, strike, pluck, rebound, sustain };
  }

  function evaluate(tRaw) {
    if (typeof tRaw !== 'number' || !Number.isFinite(tRaw)) {
      throw new RangeError(`musicScoreTrack: time must be finite (got ${tRaw})`);
    }
    const t = tRaw;
    const allIdx = { list: frozenEvents, times, maxEnd: maxEndPrefix };
    const main = queryStream(allIdx, t);

    // Bow envelope & alternating smooth down-bow / up-bow coordinate in [0.18, 0.78]
    let bow = main.sustain;
    let bowU = 0.48;
    let bowDir = 1;
    if (main.prev) {
      const ev = main.prev;
      const dur = Math.max(0.12, ev.duration);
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
      prevNote: main.prev,
      nextNote: main.next,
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
const _fkSpineOpts = {
  gazeStabilize: 0,
  pitchWeights: [0.42, 0.58, 0.0],
  yawWeights: [0.14, 0.86, 0.0],
  rollWeights: [0.35, 0.65, 0.0],
  cervicalCoupling: 0,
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

function evalPoseFK(figure, pose) {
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
  const shRBody = V(-RIG.shoulderX * figure.build, RIG.shoulderY - RIG.lumbarY, 0).applyMatrix4(_fkMatThor);
  const shLBody = V(RIG.shoulderX * figure.build, RIG.shoulderY - RIG.lumbarY, 0).applyMatrix4(_fkMatThor);
  const shRStage = shRBody.clone().applyMatrix4(_fkMatM);
  const shLStage = shLBody.clone().applyMatrix4(_fkMatM);
  const headStageMat = new T.Matrix4().multiplyMatrices(_fkMatM, _fkMatHead);
  const headStagePos = V(0, 0, 0).applyMatrix4(headStageMat);

  return {
    mLocal: _fkMatM.clone(),
    mInv: _fkMatMInv.clone(),
    torsoQuat,
    shoulderBody: [shRBody, shLBody],
    shoulderStage: [shRStage, shLStage],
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

function evalArmSolvedBody(originBody, goalBody, torsoQuat, side, swivelParam, roll, shape, outMid = V(), outWrist = V()) {
  const l1 = RIG.upperArm;
  const l2 = RIG.forearm;
  const softZone = 0.004 * (l1 + l2);
  const shp = resolveHandShape(shape);
  _swEuler.set(shp.wristPitch || 0, -side * (shp.wristYaw || 0), 0, 'XYZ');
  _swTmp.set(shp.grasp[0], shp.grasp[1], shp.grasp[2]).applyEuler(_swEuler);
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
  };

  for (let pass = 0; pass < 3; pass++) {
    solveOnce(_swWrist);
    _swTmp.subVectors(_swEff, _swMid).normalize();
    _swEndQ.setFromUnitVectors(FWD, _swTmp);
    if (roll) {
      _swEndQ.multiply(_swRollQ.setFromAxisAngle(FWD, side * roll));
    }
    _swWrist.copy(goalBody).sub(_swTmp.set(gx, gy, gz).applyQuaternion(_swEndQ));
  }
  solveOnce(_swWrist);
  outMid.copy(_swMid);
  outWrist.copy(_swEff);
  return outMid;
}

/**
 * Solves the exact `hand.swivel` parameter so the solved elbow lands at `targetElbowBodyY`
 * in body-local space while keeping the elbow laterally outward and natural.
 */
function solveArmSwivelForElbowY(
  originBody,
  goalBody,
  torsoQuat,
  side,
  roll,
  shape,
  targetElbowBodyY,
  { lo = -1.65, hi = 1.65, preferOutward = true } = {},
) {
  const N = 32;
  const mid = V();
  const wrist = V();
  let bestSw = -0.35;
  let bestScore = Infinity;
  let bA = null;
  let bB = null;
  let prevSw = lo;
  let prevErr = NaN;
  let prevOut = false;

  for (let i = 0; i <= N; i++) {
    const sw = lo + ((hi - lo) * i) / N;
    evalArmSolvedBody(originBody, goalBody, torsoQuat, side, sw, roll, shape, mid, wrist);
    const err = mid.y - targetElbowBodyY;
    const latOut = side * (mid.x - originBody.x);
    const isOutward = !preferOutward || latOut >= -0.06;
    const penalty = isOutward ? 0 : 0.45 + Math.abs(latOut);
    const score = Math.abs(err) + penalty;
    if (score < bestScore) {
      bestScore = score;
      bestSw = sw;
    }
    if (i > 0 && isOutward && prevOut && Number.isFinite(prevErr) && prevErr * err <= 0) {
      if (bA == null) {
        bA = prevSw;
        bB = sw;
      }
    }
    prevSw = sw;
    prevErr = err;
    prevOut = isOutward;
  }

  if (bA != null && bB != null) {
    let a = bA;
    let b = bB;
    evalArmSolvedBody(originBody, goalBody, torsoQuat, side, a, roll, shape, mid, wrist);
    let fa = mid.y - targetElbowBodyY;
    for (let k = 0; k < 14; k++) {
      const m = 0.5 * (a + b);
      evalArmSolvedBody(originBody, goalBody, torsoQuat, side, m, roll, shape, mid, wrist);
      const fm = mid.y - targetElbowBodyY;
      if (Math.abs(fm) < 1e-5) {
        bestSw = m;
        break;
      }
      if (fa * fm <= 0) b = m;
      else {
        a = m;
        fa = fm;
      }
      bestSw = m;
    }
  }
  return bestSw;
}

/**
 * Solves the exact `hand.swivel` parameter so `wrist.y - elbow.y === targetDeltaBodyY`
 * in body-local space (used for level pianist forearms across all heights).
 */
function solveArmSwivelForWristMinusElbow(
  originBody,
  goalBody,
  torsoQuat,
  side,
  roll,
  shape,
  targetDeltaBodyY,
  { lo = -1.65, hi = 1.65, preferOutward = true } = {},
) {
  const N = 36;
  const mid = V();
  const wrist = V();
  let bestSw = -0.35;
  let bestScore = Infinity;
  let bA = null;
  let bB = null;
  let prevSw = lo;
  let prevErr = NaN;
  let prevOut = false;

  for (let i = 0; i <= N; i++) {
    const sw = lo + ((hi - lo) * i) / N;
    evalArmSolvedBody(originBody, goalBody, torsoQuat, side, sw, roll, shape, mid, wrist);
    const err = (wrist.y - mid.y) - targetDeltaBodyY;
    const latOut = side * (mid.x - originBody.x);
    const isOutward = !preferOutward || latOut >= -0.06;
    const penalty = isOutward ? 0 : 0.45 + Math.abs(latOut);
    const score = Math.abs(err) + penalty;
    if (score < bestScore) {
      bestScore = score;
      bestSw = sw;
    }
    if (i > 0 && isOutward && prevOut && Number.isFinite(prevErr) && prevErr * err <= 0) {
      if (bA == null) {
        bA = prevSw;
        bB = sw;
      }
    }
    prevSw = sw;
    prevErr = err;
    prevOut = isOutward;
  }

  if (bA != null && bB != null) {
    let a = bA;
    let b = bB;
    evalArmSolvedBody(originBody, goalBody, torsoQuat, side, a, roll, shape, mid, wrist);
    let fa = (wrist.y - mid.y) - targetDeltaBodyY;
    for (let k = 0; k < 14; k++) {
      const m = 0.5 * (a + b);
      evalArmSolvedBody(originBody, goalBody, torsoQuat, side, m, roll, shape, mid, wrist);
      const fm = (wrist.y - mid.y) - targetDeltaBodyY;
      if (Math.abs(fm) < 1e-5) {
        bestSw = m;
        break;
      }
      if (fa * fm <= 0) b = m;
      else {
        a = m;
        fa = fm;
      }
      bestSw = m;
    }
  }
  return bestSw;
}

function evalScore(scoreOrOpts, t) {
  if (typeof scoreOrOpts === 'function') return scoreOrOpts(t);
  if (scoreOrOpts && typeof scoreOrOpts.evaluate === 'function') return scoreOrOpts.evaluate(t);
  if (scoreOrOpts && typeof scoreOrOpts.score === 'function') return scoreOrOpts.score(t);
  if (scoreOrOpts && typeof scoreOrOpts.score?.evaluate === 'function') return scoreOrOpts.score.evaluate(t);
  return null;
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

// ── 2. Piano Playing Controller ─────────────────────────────────────────────

function midiToKeyIndex(pitch) {
  // Accept either MIDI note (21..108) or direct 0..87 key index
  if (pitch >= 21 && pitch <= 108) return clamp(Math.round(pitch - 21), 0, 87);
  return clamp(Math.round(pitch), 0, 87);
}

/**
 * Side-effect-free upright pianist pose evaluator.
 * Guarantees horizontal forearms (`wrist.y - elbow.y in [0.005, 0.085] * scale`),
 * hands >= 0.09 * scale apart tracking `piano.api.keyPoint(...)` (< 15 mm),
 * right-foot heel-rocker on sustain pedal (< 20 mm), and smooth phrase sway.
 */
export function posePianoPlay(figure, piano, basePose, scoreOrOpts, t = 0) {
  const out = clonePose(basePose);
  const opts = typeof scoreOrOpts === 'function' ? {} : (scoreOrOpts || {});
  const frame = evalScore(scoreOrOpts, t);
  const s = figure.dims.scale;
  const stage = figure.root.parent;

  // Determine left & right key indices from score or options
  let leftKey = opts.leftKey ?? 27;  // C3 (MIDI 48 -> key 27)
  let rightKey = opts.rightKey ?? 51; // C5 (MIDI 72 -> key 51)
  let leftDepth = 0;
  let rightDepth = 0;
  const pressedKeys = [];

  if (frame) {
    const lh = frame.activeByHand?.left;
    const rh = frame.activeByHand?.right;
    if (lh?.active?.length) {
      leftKey = midiToKeyIndex(lh.active[0].pitch);
      leftDepth = lh.sustain || lh.strike || 0.85;
    } else if (lh?.prev) {
      leftKey = midiToKeyIndex(lh.prev.pitch);
      leftDepth = lh.strike * 0.7;
    } else if (lh?.next) {
      leftKey = midiToKeyIndex(lh.next.pitch);
    }

    if (rh?.active?.length) {
      rightKey = midiToKeyIndex(rh.active[0].pitch);
      rightDepth = rh.sustain || rh.strike || 0.85;
    } else if (rh?.prev) {
      rightKey = midiToKeyIndex(rh.prev.pitch);
      rightDepth = rh.strike * 0.7;
    } else if (rh?.next) {
      rightKey = midiToKeyIndex(rh.next.pitch);
    }

    for (const ev of frame.activeNotes) {
      if (ev.part === 'pedal' || ev.part === 'sustain') continue;
      pressedKeys.push({ index: midiToKeyIndex(ev.pitch), depth: clamp(ev.velocity, 0.25, 1) });
    }
  } else {
    leftDepth = clamp(opts.leftDepth ?? 0.6, 0, 1);
    rightDepth = clamp(opts.rightDepth ?? 0.6, 0, 1);
    pressedKeys.push({ index: leftKey, depth: leftDepth }, { index: rightKey, depth: rightDepth });
  }

  // Ensure hands stay >= 0.095 * scale apart (frame-pure using restKeyPoint!)
  const sampleRestKey = (idx, vec) =>
    typeof piano.userData.api.restKeyPoint === 'function'
      ? piano.userData.api.restKeyPoint(idx, vec)
      : piano.userData.api.keyPoint(idx, vec);

  const minSep = Math.max(0.096 * s, 0.096);
  const pLocalL = sampleRestKey(leftKey, V());
  const pLocalR = sampleRestKey(rightKey, V());
  if (pLocalR.x - pLocalL.x < minSep) {
    // Spread keys symmetrically while staying inside valid [0, 87]
    while ((leftKey > 0 || rightKey < 87) && sampleRestKey(rightKey, pLocalR).x - sampleRestKey(leftKey, pLocalL).x < minSep) {
      if (leftKey > 0) leftKey--;
      if (rightKey < 87) rightKey++;
    }
  }

  // Smooth low-frequency phrase sway + natural seated posture:
  // Taller pianists sit slightly further back on the 36 cm bench so their longer forearms
  // hang comfortably level without pushing the elbows behind the torso.
  const sway = frame ? frame.phraseSway : Math.sin(tau * 0.28 * t);
  const bc = evalBreathCycle(t, { rateHz: 0.20, wristLock: true, scale: s });
  const tallShift = clamp((s - 0.95) / 0.12, 0, 1.2);
  out.hips.dz = (basePose.hips.dz || 0) - 0.085 * tallShift;
  const torsoPitch = clamp(0.12 + 0.08 * tallShift + 0.025 * sway, 0.06, 0.25);
  const torsoYaw = clamp(0.055 * sway, -0.14, 0.14);
  const torsoRoll = clamp(0.045 * sway, -0.10, 0.10);

  out.chestLift = (basePose.chestLift || 0) + bc.chestExpansion * 0.7;
  out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
  out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
  out.head = {
    pitch: 0.24 - 0.03 * sway,
    yaw: -torsoYaw * 0.35 + 0.04 * sway,
    roll: 0.03 * sway,
  };

  // Compute exact frame-pure stage coordinates for left/right key targets and sustain pedal
  const keyLocalL = sampleRestKey(leftKey, V());
  const keyLocalR = sampleRestKey(rightKey, V());
  // Account for current-frame key dip so grasp matches depressed key top center cleanly
  const keyDip = piano.userData.info?.keyDip ?? 0.010;
  keyLocalL.y -= keyDip * leftDepth * 0.7;
  keyLocalR.y -= keyDip * rightDepth * 0.7;

  const targetL = toStageFromObjLocal(stage, piano, keyLocalL, V());
  const targetR = toStageFromObjLocal(stage, piano, keyLocalR, V());

  // Slight natural finger lift when hand is between strikes (<= 5 mm so always << 15 mm)
  targetL.y += (1 - leftDepth) * 0.005;
  targetR.y += (1 - rightDepth) * 0.005;

  // Evaluate pure FK for shoulders and calibrate swivels so wrist.y - elbow.y === 0.042 * scale
  // (dead center of [0.005, 0.085] * scale across 1.58 m, 1.72 m, and 1.88 m!)
  const fk = evalPoseFK(figure, out);
  const targets = [targetR, targetL]; // hand 0 = right, hand 1 = left
  const pianoHandShape = HAND_PRESETS.type_hover;
  const pianoRoll = 0.0;

  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const goalBody = targets[i].clone().applyMatrix4(fk.mInv);
    const shBody = fk.shoulderBody[i];

    const sw = solveArmSwivelForWristMinusElbow(shBody, goalBody, fk.torsoQuat, side, pianoRoll, pianoHandShape, 0.042, {
      lo: -1.65,
      hi: 1.65,
      preferOutward: true,
    });

    out.hands[i] = {
      ...out.hands[i],
      pos: [targets[i].x, targets[i].y, targets[i].z],
      quat: null,
      hold: 0,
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
  const pedalRestArr = piano.userData.info?.pedalRestLocal?.[2];
  const pedalStage = pedalRestArr
    ? toStageFromObjLocal(stage, piano, V(pedalRestArr[0], pedalRestArr[1], pedalRestArr[2]), V())
    : toStageFromObjLocal(stage, piano, V(0.055, 0.068, 0.075), V());
  const pedalTravel = piano.userData.info?.pedalTravel ?? 0.011;
  const pedalContactY = pedalStage.y - pedalTravel * sustainU;

  // Heel-rocker geometry: heel planted on floor, foot pitched negative (`pitch < 0`) so ball meets pedal!
  const rYaw = out.root.yaw || 0;
  const fx = Math.sin(rYaw);
  const fz = Math.cos(rYaw);
  const heelToBall = (RIG.heel + RIG.ball) * s;
  const liftY = clamp(pedalContactY - out.root.y, 0.012, heelToBall * 0.72);
  const pedalPitch = -Math.asin(clamp(liftY / heelToBall, 0, 0.75));
  const cosP = Math.cos(pedalPitch);
  // In figures.js, with pitch < 0, pivot is at -RIG.heel*s, so ball forward offset from foot.pos is:
  // -RIG.heel*s + heelToBall * cos(pedalPitch). Invert to find foot.pos from desired ball stage point:
  const ballOffsetFwd = -RIG.heel * s + heelToBall * cosP;
  out.feet[0] = {
    ...out.feet[0],
    pos: [pedalStage.x - fx * ballOffsetFwd, out.root.y, pedalStage.z - fz * ballOffsetFwd],
    yaw: rYaw - 0.04,
    pitch: pedalPitch,
    toeBend: 0,
    planted: true,
  };
  // Left foot planted cleanly on floor
  out.feet[1] = {
    ...out.feet[1],
    pos: out.feet[1].pos.slice(),
    pitch: 0,
    toeBend: 0,
    planted: true,
  };

  return {
    pose: out,
    instrumentState: {
      keys: pressedKeys,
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

/**
 * Side-effect-free guitar playing controller (seated OR standing) with `createParlorGuitar`.
 * Guarantees natural elbow-down picking arm (`shoulder.y - elbow.y in [0.11, 0.22] * scale`),
 * picking & fretting grasps within < 12 mm of `stringPoint`, and vocal phrase head/breath sway.
 */
export function poseGuitarPlay(figure, guitar, basePose, scoreOrOpts, t = 0) {
  const out = clonePose(basePose);
  const opts = typeof scoreOrOpts === 'function' ? {} : (scoreOrOpts || {});
  const frame = evalScore(scoreOrOpts, t);
  const d = figure.dims;
  const s = d.scale;
  const r = basePose.root;
  const seated = basePose.hips.dy < d.hipStand * 0.82;

  const sway = frame ? frame.phraseSway : Math.sin(tau * 0.26 * t);
  const pluckEnv = frame ? frame.pluck : 0.5 + 0.5 * Math.sin(tau * 1.5 * t);
  const bc = evalBreathCycle(t, { rateHz: 0.21, wristLock: false, scale: s });

  const torsoPitch = clamp((seated ? 0.09 : 0.05) + 0.02 * sway, 0.01, 0.20);
  const torsoYaw = clamp(0.06 * sway, -0.14, 0.14);
  const torsoRoll = clamp(-0.04 * sway, -0.10, 0.10);

  out.chestLift = (basePose.chestLift || 0) + bc.chestExpansion + (frame ? 0.006 * frame.breathInhale * s : 0);
  out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
  out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
  out.head = {
    pitch: 0.08 + 0.05 * sway,
    yaw: 0.14 + 0.06 * sway,
    roll: -0.04 * sway,
  };

  // Compute ergonomic guitar stage transform relative to guitarist's torso
  const qRoot = rootQuat(r.yaw);
  const neckLocal = V(0.92, 0.36, 0.14).normalize();
  const topLocal = V(-0.12, 0.08, 0.99).normalize();
  // Gram-Schmidt orthonormal basis for guitar: +Y = neck, +Z = soundboard, +X = Y x Z
  topLocal.addScaledVector(neckLocal, -topLocal.dot(neckLocal)).normalize();
  const rightLocal = V().crossVectors(neckLocal, topLocal).normalize();
  const qGuitarLocal = basisQuat(rightLocal, neckLocal, topLocal);
  const guitarQuat = qRoot.clone().multiply(qGuitarLocal);

  const gBodyY = seated
    ? basePose.hips.dy + 0.155 * s
    : basePose.hips.dy + 0.105 * s;
  const guitarPosArr = rootPoint(r, -0.05 * s, gBodyY, (seated ? 0.24 : 0.22) * s);
  const guitarPos = V(guitarPosArr[0], guitarPosArr[1], guitarPosArr[2]);

  // Select active string & fret position from score or opts
  const activeEv = frame?.activeNotes?.[0] || frame?.prevNote || null;
  const pitch = activeEv ? activeEv.pitch : (opts.pitch ?? 55);
  const stringCount = guitar.userData.info?.stringCount ?? 6;
  const pickString = clamp(opts.pickString ?? (Math.abs(Math.round(pitch)) % stringCount), 0, stringCount - 1);
  const fretString = clamp(opts.fretString ?? pickString, 0, stringCount - 1);
  const pickU = clamp(opts.pickU ?? 0.24, 0.12, 0.36);
  const fretU = clamp(opts.fretU ?? (0.50 + 0.26 * ((pitch % 12) / 11)), 0.38, 0.82);

  // Sample exact string points in guitar-local frame and map into stage frame via (guitarPos, guitarQuat)
  const pickLocalPt = guitar.userData.api.stringPoint(pickString, pickU, V());
  const fretLocalPt = guitar.userData.api.stringPoint(fretString, fretU, V());

  const pickStringStage = pickLocalPt.clone().applyQuaternion(guitarQuat).add(guitarPos);
  const fretStringStage = fretLocalPt.clone().applyQuaternion(guitarQuat).add(guitarPos);

  // Small authentic pluck excursion (<= 5 mm so always << 12 mm from stringPoint)
  const pluckDisp = (pluckEnv - 0.5) * 0.008;
  const pickTarget = pickStringStage.clone().addScaledVector(rightLocal.clone().applyQuaternion(qRoot), pluckDisp);
  const fretTarget = fretStringStage.clone();

  // Pure FK + strict elbow-down picking arm calibration (`shoulder.y - elbow.y in [0.11, 0.22] * scale`)
  const fk = evalPoseFK(figure, out);

  // Right picking arm (hand 0, side = -1)
  const shR = fk.shoulderBody[0];
  const goalR = pickTarget.clone().applyMatrix4(fk.mInv);
  const targetPickElbowBodyY = shR.y - 0.165; // 0.165 * scale -> exact center of [0.11, 0.22] * scale!
  const pickShape = HAND_PRESETS.writing_pinch;
  const pickSwivel = solveArmSwivelForElbowY(shR, goalR, fk.torsoQuat, -1, 0.18, pickShape, targetPickElbowBodyY, {
    lo: -1.6,
    hi: 1.4,
    preferOutward: true,
  });

  // Left fretting arm (hand 1, side = +1): natural low elbow under neck
  const shL = fk.shoulderBody[1];
  const goalL = fretTarget.clone().applyMatrix4(fk.mInv);
  const targetFretElbowBodyY = shL.y - 0.21;
  const fretShape = HAND_PRESETS.cup_cradle;
  const fretSwivel = solveArmSwivelForElbowY(shL, goalL, fk.torsoQuat, 1, 0.55, fretShape, targetFretElbowBodyY, {
    lo: -1.6,
    hi: 1.4,
    preferOutward: true,
  });

  out.hands[0] = {
    ...out.hands[0],
    pos: [pickTarget.x, pickTarget.y, pickTarget.z],
    quat: null,
    hold: 0,
    swivel: pickSwivel,
    roll: 0.18,
    floor: null,
    shape: pickShape,
  };
  out.hands[1] = {
    ...out.hands[1],
    pos: [fretTarget.x, fretTarget.y, fretTarget.z],
    quat: null,
    hold: 0,
    swivel: fretSwivel,
    roll: 0.55,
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
  const res = poseGuitarPlay(figure, guitar, basePose, scoreOrOpts, t);
  setStageTransform(guitar, figure.root.parent, res.instrumentState.position, res.instrumentState.quaternion);
  figure.applyPose(res.pose);
  return res;
}

// ── 4. Standing Upright Bass Playing Controller ─────────────────────────────

/**
 * Side-effect-free standing upright bass controller with `createUprightBass`.
 * Places endpin strictly on `y = floorY` (`± 1 mm`), tracks left fretting & right
 * pizzicato plucking grasps within < 15 mm of `stringPoint`, and keeps feet planted (< 1 mm skate).
 */
export function poseUprightBassPlay(figure, bass, basePose, scoreOrOpts, t = 0) {
  const out = clonePose(basePose);
  const opts = typeof scoreOrOpts === 'function' ? {} : (scoreOrOpts || {});
  const frame = evalScore(scoreOrOpts, t);
  const s = figure.dims.scale;
  const r = basePose.root;
  const floorY = opts.floorY ?? r.y ?? 0;

  const sway = frame ? frame.phraseSway : Math.sin(tau * 0.24 * t);
  const pluckEnv = frame ? frame.pluck : 0.5 + 0.5 * Math.sin(tau * 1.2 * t);
  const bc = evalBreathCycle(t, { rateHz: 0.19, wristLock: false, scale: s });

  // Gentle ergonomic torso angle toward bass (lumbar yaw strictly capped <= 8 deg via makeSafeSpine)
  const torsoPitch = clamp(0.08 + 0.03 * (s - 0.97) + 0.02 * sway, 0.03, 0.18);
  const torsoYaw = clamp(0.14 + 0.05 * sway, -0.24, 0.26);
  const torsoRoll = clamp(0.04 + 0.03 * sway, -0.10, 0.12);

  out.chestLift = (basePose.chestLift || 0) + bc.chestExpansion * 0.8;
  out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
  out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
  out.head = {
    pitch: 0.08 - 0.03 * sway,
    yaw: 0.12 + 0.04 * sway,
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

  // Bass orientation: leaned gently back toward left shoulder, angled so soundboard faces player-right & audience
  const qRoot = rootQuat(r.yaw);
  const qTilt = new T.Quaternion().setFromEuler(
    new T.Euler(-0.18 + 0.015 * sway, -0.44, 0.05 + 0.01 * sway, 'YXZ'),
  );
  const bassQuat = qRoot.clone().multiply(qTilt);

  // Anchor endpin strictly at y = floorY (exact 0.000 mm floor contact!)
  const endpinAnchor = bass.userData.anchors?.endpin;
  const endpinLocal = endpinAnchor
    ? endpinAnchor.position.clone()
    : V(0, -(bass.userData.info?.endpinLength ?? 0.706) + (bass.userData.info?.originY ?? 0), 0);
  const endpinStageArr = rootPoint(r, 0.20 * s, floorY - (r.y || 0), 0.30 * s);
  const endpinTarget = V(endpinStageArr[0], floorY, endpinStageArr[2]);
  const bassPos = endpinTarget.clone().sub(endpinLocal.clone().applyQuaternion(bassQuat));

  // Choose active string & pluck/fret positions adapted slightly for tall players so reach stays effortless
  const activeEv = frame?.activeNotes?.[0] || frame?.prevNote || null;
  const pitch = activeEv ? activeEv.pitch : (opts.pitch ?? 43);
  const stringIdx = clamp(opts.stringIndex ?? (Math.abs(Math.round(pitch)) % 4), 0, 3);
  const pluckU = clamp(opts.pluckU ?? lerp(0.24, 0.34, clamp((s - 0.88) / 0.20, 0, 1)), 0.16, 0.42);
  const fretU = clamp(opts.fretU ?? (0.58 + 0.22 * ((pitch % 12) / 11)), 0.44, 0.86);

  const pluckLocal = bass.userData.api.stringPoint(stringIdx, pluckU, V());
  const fretLocal = bass.userData.api.stringPoint(stringIdx, fretU, V());
  const pluckStringStage = pluckLocal.clone().applyQuaternion(bassQuat).add(bassPos);
  const fretStringStage = fretLocal.clone().applyQuaternion(bassQuat).add(bassPos);

  // Subtle pizzicato pull (<= 6 mm displacement -> always << 15 mm)
  const bassRightStage = V(1, 0, 0).applyQuaternion(bassQuat);
  const pluckTarget = pluckStringStage.clone().addScaledVector(bassRightStage, (pluckEnv - 0.5) * 0.010);
  const fretTarget = fretStringStage.clone();

  const fk = evalPoseFK(figure, out);
  const shR = fk.shoulderBody[0];
  const shL = fk.shoulderBody[1];
  const goalR = pluckTarget.clone().applyMatrix4(fk.mInv);
  const goalL = fretTarget.clone().applyMatrix4(fk.mInv);

  const pluckShape = HAND_PRESETS.writing_pinch;
  const fretShape = HAND_PRESETS.cup_cradle;
  const swR = solveArmSwivelForElbowY(shR, goalR, fk.torsoQuat, -1, 0.25, pluckShape, shR.y - 0.19, {
    lo: -1.6,
    hi: 1.4,
    preferOutward: true,
  });
  const swL = solveArmSwivelForElbowY(shL, goalL, fk.torsoQuat, 1, 0.35, fretShape, shL.y - 0.16, {
    lo: -1.6,
    hi: 1.4,
    preferOutward: true,
  });

  out.hands[0] = {
    ...out.hands[0],
    pos: [pluckTarget.x, pluckTarget.y, pluckTarget.z],
    quat: null,
    hold: 0,
    swivel: swR,
    roll: 0.25,
    floor: null,
    shape: pluckShape,
  };
  out.hands[1] = {
    ...out.hands[1],
    pos: [fretTarget.x, fretTarget.y, fretTarget.z],
    quat: null,
    hold: 0,
    swivel: swL,
    roll: 0.35,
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
  const stage = figure.root.parent;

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

    if (hStream && (hStream.prev || hStream.next)) {
      const dtPrev = hStream.prev ? t - hStream.prev.t : Infinity;
      const dtNext = hStream.next ? hStream.next.t - t : Infinity;
      const chosen = dtNext < dtPrev && dtNext < 0.18 ? hStream.next : (hStream.prev || hStream.next);
      if (chosen && chosen.part && chosen.part !== 'kick') targetPart = chosen.part;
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
    return { part: targetPart, rebound: clamp(rebound, 0, 1), strikeEnv: clamp(strikeEnv, 0, 1) };
  }

  const rightTask = chooseHandTarget('right', 'ride');
  const leftTask = chooseHandTarget('left', 'snare');

  // Smooth low-frequency phrase sway (zero 16th-note torso jitter)
  const sway = frame ? frame.phraseSway : Math.sin(tau * 0.30 * t);
  const bc = evalBreathCycle(t, { rateHz: 0.22, wristLock: false, scale: s });
  const torsoPitch = clamp(0.11 + 0.025 * sway, 0.05, 0.20);
  const torsoYaw = clamp(0.06 * sway, -0.14, 0.14);
  const torsoRoll = clamp(0.04 * sway, -0.10, 0.10);

  out.chestLift = (basePose.chestLift || 0) + bc.chestExpansion * 0.7;
  out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
  out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
  out.head = {
    pitch: 0.16 + 0.04 * sway,
    yaw: -0.04 * sway,
    roll: 0.03 * sway,
  };

  const fk = evalPoseFK(figure, out);
  const r = out.root;
  const rYaw = r.yaw || 0;
  const fwdStage = V(Math.sin(rYaw), 0, Math.cos(rYaw));
  const leftStage = V(Math.cos(rYaw), 0, -Math.sin(rYaw));

  // Solve hand grasp & drumstick orientation so stick tip hits exact strike anchor at rebound === 0
  const stickStates = [];
  const strikeAnchors = {};
  const tipTargets = {};

  const tasks = [
    { idx: 0, side: -1, task: rightTask, tipLen: tipLenR, key: 'right' },
    { idx: 1, side: 1, task: leftTask, tipLen: tipLenL, key: 'left' },
  ];

  for (const item of tasks) {
    const anchorPt = resolveKitAnchor(stage, kit, item.task.part);
    strikeAnchors[item.key] = anchorPt;

    // Apex lift height scaled naturally (0.000 m at impact rebound === 0!)
    const apexLift = item.task.part === 'ride' || item.task.part === 'hihat' ? 0.11 : 0.14;
    const tipLift = apexLift * item.task.rebound;
    const tipTarget = V(anchorPt.x, anchorPt.y + tipLift, anchorPt.z);
    tipTargets[item.key] = tipTarget;

    // Place ergonomic wrist/grip point at exact distance `tipLen` back from `tipTarget`
    // along natural forearm approach direction from the drummer's shoulder!
    const sh = fk.shoulderStage[item.idx];
    const wristRef = V(
      lerp(anchorPt.x, sh.x, 0.42) + item.side * leftStage.x * 0.04 * s - fwdStage.x * 0.08 * s,
      Math.max(anchorPt.y + 0.04, lerp(anchorPt.y + 0.06, sh.y - 0.22 * s, 0.50)) + tipLift * 0.16,
      lerp(anchorPt.z, sh.z, 0.42) + item.side * leftStage.z * 0.04 * s - fwdStage.z * 0.08 * s,
    );
    const backDir = V().subVectors(wristRef, tipTarget);
    const bLen = backDir.length();
    if (bLen > 1e-5) backDir.divideScalar(bLen);
    else backDir.copy(fwdStage).negate();

    const graspPos = tipTarget.clone().addScaledVector(backDir, item.tipLen);
    // Clamp grasp strictly within 92% of armReach toward shoulder while preserving exact `tipLen` sphere if needed
    const toGrasp = V().subVectors(graspPos, sh);
    const maxR = figure.dims.armReach * 0.90;
    if (toGrasp.length() > maxR) {
      toGrasp.setLength(maxR);
      graspPos.copy(sh).add(toGrasp);
      // Project onto sphere of radius `tipLen` around `tipTarget` so tip STILL lands exact!
      const fromTip = V().subVectors(graspPos, tipTarget).normalize();
      graspPos.copy(tipTarget).addScaledVector(fromTip, item.tipLen);
    }

    const stickDir = V().subVectors(tipTarget, graspPos).normalize();
    const stickQuat = new T.Quaternion().setFromUnitVectors(FWD, stickDir);

    const goalBody = graspPos.clone().applyMatrix4(fk.mInv);
    const shBody = fk.shoulderBody[item.idx];
    const sw = solveArmSwivelForElbowY(shBody, goalBody, fk.torsoQuat, item.side, 0.1, HAND_PRESETS.handle_grip, shBody.y - 0.20, {
      lo: -1.6,
      hi: 1.4,
      preferOutward: true,
    });

    out.hands[item.idx] = {
      ...out.hands[item.idx],
      pos: [graspPos.x, graspPos.y, graspPos.z],
      quat: null,
      hold: 0,
      swivel: sw,
      roll: 0.1,
      floor: null,
      shape: HAND_PRESETS.handle_grip,
    };

    stickStates.push({
      hand: item.idx,
      part: item.task.part,
      position: graspPos,
      quaternion: stickQuat,
      tipTarget,
      rebound: item.task.rebound,
    });
  }

  // Kick pedal (right foot, feet[0]) & Hi-hat pedal (left foot, feet[1]) — 100% frame-pure!
  const kickHitU = clamp(kickS.strike, 0, 1);
  const hhOpenU = clamp(opts.hiHatOpen ?? (0.15 + 0.25 * (0.5 + 0.5 * sway)), 0, 1);
  const kickStage = resolveKitAnchor(stage, kit, 'kickPedal');
  const hhPedalStage = resolveKitAnchor(stage, kit, 'hiHatPedal');

  const heelToBall = (RIG.heel + RIG.ball) * s;
  const kickBallY = clamp(kickStage.y - 0.022 * kickHitU - r.y, 0.012, heelToBall * 0.65);
  const kickPitch = -Math.asin(clamp(kickBallY / heelToBall, 0, 0.72));
  const kickBallFwd = -RIG.heel * s + heelToBall * Math.cos(kickPitch);
  out.feet[0] = {
    ...out.feet[0],
    pos: [kickStage.x - fwdStage.x * kickBallFwd, r.y, kickStage.z - fwdStage.z * kickBallFwd],
    yaw: rYaw - 0.08,
    pitch: kickPitch,
    toeBend: 0,
    planted: true,
  };

  const hhBallY = clamp(hhPedalStage.y - r.y, 0.012, heelToBall * 0.65);
  const hhPitch = -Math.asin(clamp(hhBallY / heelToBall, 0, 0.72));
  const hhBallFwd = -RIG.heel * s + heelToBall * Math.cos(hhPitch);
  out.feet[1] = {
    ...out.feet[1],
    pos: [hhPedalStage.x - fwdStage.x * hhBallFwd, r.y, hhPedalStage.z - fwdStage.z * hhBallFwd],
    yaw: rYaw + 0.14,
    pitch: hhPitch,
    toeBend: 0,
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
    // Anchor stick grip directly to solved grasp and point tip toward exact tipTarget
    const grasp = figure.state.hands[i].grasp;
    const dir = V().subVectors(sState.tipTarget, grasp);
    const q = dir.lengthSq() > 1e-10
      ? new T.Quaternion().setFromUnitVectors(FWD, dir.normalize())
      : sState.quaternion;
    setStageTransform(stick, stage, grasp, q);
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

  const sway = frame ? frame.phraseSway : Math.sin(tau * 0.25 * t);
  const breath = frame ? frame.breath : 0.6;
  const breathInhale = frame ? frame.breathInhale : 0;
  const bc = evalBreathCycle(t, { rateHz: 0.18, wristLock: false, scale: s });

  // Phrase-coupled chestLift: clearly peaks on phrase `breathInhale`!
  const inhaleLift = 0.015 * breathInhale * s;
  const sustainLift = 0.004 * breath * s;
  out.chestLift = (basePose.chestLift || 0) + 0.002 * s + bc.chestExpansion * 0.25 + sustainLift + inhaleLift;

  const torsoPitch = clamp(-0.02 - 0.025 * breathInhale + 0.025 * sway, -0.10, 0.12);
  const torsoYaw = clamp(0.06 * sway, -0.14, 0.14);
  const torsoRoll = clamp(0.035 * sway, -0.09, 0.09);

  out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
  out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
  out.head = {
    pitch: (isSax ? 0.08 : -0.04) - 0.03 * breathInhale + 0.03 * sway,
    yaw: 0.04 * sway,
    roll: 0.03 * sway,
  };

  // Pure FK for exact head transform -> exact stage mouthTarget
  const fk = evalPoseFK(figure, out);
  const mouthTarget = V(MOUTH_HEAD_LOCAL[0], MOUTH_HEAD_LOCAL[1], MOUTH_HEAD_LOCAL[2]).applyMatrix4(fk.headStageMat);

  // Extract head orientation in stage space (strip scale from headStageMat)
  const headPos = V();
  const headQuat = new T.Quaternion();
  const headScale = V();
  fk.headStageMat.decompose(headPos, headQuat, headScale);

  // Orient horn cleanly from mouthTarget:
  // Trumpet tilts slightly downward ~12 deg; alto sax hangs vertically-forward slightly angled toward right hip
  const hornPitch = isSax ? -0.06 : 0.20 - 0.05 * sway;
  const hornYaw = isSax ? -0.16 : 0.0;
  const hornRoll = isSax ? -0.06 : 0.0;
  const qHornRel = new T.Quaternion().setFromEuler(new T.Euler(hornPitch, hornYaw, hornRoll, 'YXZ'));
  const hornQuat = headQuat.clone().multiply(qHornRel);

  const mpLocal = horn.userData.anchors?.mouthpiece
    ? horn.userData.anchors.mouthpiece.position.clone()
    : V(0, 0, 0);
  const hornPos = mouthTarget.clone().sub(mpLocal.clone().applyQuaternion(hornQuat));

  // Left & right grip anchors transformed into stage space
  const leftGripLocal = horn.userData.anchors?.leftGrip?.position ?? V(0.018, -0.024, 0.23);
  const rightGripLocal = horn.userData.anchors?.rightGrip?.position ?? V(-0.014, 0.042, 0.23);
  const leftGripStage = leftGripLocal.clone().applyQuaternion(hornQuat).add(hornPos);
  const rightGripStage = rightGripLocal.clone().applyQuaternion(hornQuat).add(hornPos);

  const gripTargets = [rightGripStage, leftGripStage]; // 0 = right, 1 = left
  const shapes = [isSax ? HAND_PRESETS.handle_grip : HAND_PRESETS.type_hover, HAND_PRESETS.handle_grip];

  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const shBody = fk.shoulderBody[i];
    const goalBody = gripTargets[i].clone().applyMatrix4(fk.mInv);
    const targetElbowBodyY = shBody.y - (isSax ? 0.22 : 0.17);
    const sw = solveArmSwivelForElbowY(shBody, goalBody, fk.torsoQuat, side, 0.15, shapes[i], targetElbowBodyY, {
      lo: -1.6,
      hi: 1.5,
      preferOutward: true,
    });

    out.hands[i] = {
      ...out.hands[i],
      pos: [gripTargets[i].x, gripTargets[i].y, gripTargets[i].z],
      quat: null,
      hold: 0,
      swivel: sw,
      roll: 0.15,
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
  const r = basePose.root;
  const kind = instrument.userData.info?.kind || 'violin';
  const isCello = kind === 'cello';
  const floorY = opts.floorY ?? r.y ?? 0;

  const activeEv = frame?.activeNotes?.[0] || frame?.prevNote || null;
  const stringIdx = resolveBowedStringIndex(kind, opts.string ?? opts.stringIndex, activeEv);
  const stringNames = isCello ? ['C', 'G', 'D', 'A'] : ['G', 'D', 'A', 'E'];
  const stringName = stringNames[stringIdx];

  const sway = frame ? frame.phraseSway : Math.sin(tau * 0.25 * t);
  const bc = evalBreathCycle(t, { rateHz: 0.19, wristLock: false, scale: s });
  const bowU = clamp(opts.bowU ?? (frame ? frame.bowU : 0.42 + 0.22 * Math.sin(tau * 0.65 * t)), 0.18, 0.72);
  const pitch = activeEv ? activeEv.pitch : (isCello ? 48 : 67);
  const fretU = clamp(opts.fretU ?? (0.52 + 0.26 * ((Math.abs(Math.round(pitch)) % 12) / 11)), 0.42, 0.84);

  out.chestLift = (basePose.chestLift || 0) + bc.chestExpansion * 0.75;

  if (isCello) {
    // Seated cellist posture: upright slight forward lean, knees parted cleanly around cello waist
    const torsoPitch = clamp(0.09 + 0.025 * sway, 0.03, 0.18);
    const torsoYaw = clamp(0.05 * sway, -0.12, 0.12);
    const torsoRoll = clamp(0.03 * sway, -0.09, 0.09);
    out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
    out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
    out.head = {
      pitch: 0.14 + 0.03 * sway,
      yaw: 0.08 + 0.04 * sway,
      roll: 0.04 * sway,
    };

    // Part seated feet slightly so knees clear the cello lower bout comfortably
    const stanceX = 0.20 * s;
    const footFwd = 0.36 * s;
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const fp = rootPoint(r, side * stanceX, floorY - (r.y || 0), footFwd);
      out.feet[i] = {
        ...out.feet[i],
        pos: fp,
        yaw: (r.yaw || 0) + side * 0.22,
        pitch: 0,
        toeBend: 0,
        planted: true,
      };
    }
  } else {
    // Violinist posture: head inclined gently left onto chinrest
    const torsoPitch = clamp(0.03 + 0.02 * sway, -0.04, 0.14);
    const torsoYaw = clamp(-0.04 + 0.05 * sway, -0.14, 0.14);
    const torsoRoll = clamp(-0.03 + 0.03 * sway, -0.10, 0.10);
    out.spine = { pitch: torsoPitch, yaw: torsoYaw, roll: torsoRoll };
    out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll);
    out.head = {
      pitch: 0.11 + 0.02 * sway,
      yaw: 0.26 + 0.03 * sway,
      roll: 0.16 + 0.02 * sway,
    };
  }

  const fk = evalPoseFK(figure, out);
  const qRoot = rootQuat(r.yaw);

  let instPos;
  let instQuat;
  let chinrestTarget = null;
  let endpinTarget = null;

  if (isCello) {
    // Cello upright between knees, leaning back ~23 deg toward player's left chest, endpin at exact y = floorY
    const neckLocal = V(0.07, 0.91, -0.40).normalize();
    const topLocal = V(0.0, 0.40, 0.91).normalize();
    topLocal.addScaledVector(neckLocal, -topLocal.dot(neckLocal)).normalize();
    const rightLocal = V().crossVectors(neckLocal, topLocal).normalize();
    instQuat = qRoot.clone().multiply(basisQuat(rightLocal, neckLocal, topLocal));

    const endpinLocal = instrument.userData.anchors?.endpin
      ? instrument.userData.anchors.endpin.position.clone()
      : V(0, -(instrument.userData.info?.endpinLength ?? 0.715) + (instrument.userData.info?.originY ?? 0), 0);
    const endpinArr = rootPoint(r, 0.0, floorY - (r.y || 0), 0.56 * s);
    endpinTarget = V(endpinArr[0], floorY, endpinArr[2]);
    instPos = endpinTarget.clone().sub(endpinLocal.clone().applyQuaternion(instQuat));
  } else {
    // Violin: chinrest locked directly to left jaw (`< 1 mm << 15 mm`), neck extending forward-left
    chinrestTarget = V(LEFT_JAW_HEAD_LOCAL[0], LEFT_JAW_HEAD_LOCAL[1], LEFT_JAW_HEAD_LOCAL[2]).applyMatrix4(fk.headStageMat);
    const neckLocal = V(0.56, 0.08 + 0.03 * sway, 0.82).normalize();
    const topLocal = V(-0.32, 0.93, 0.18).normalize();
    topLocal.addScaledVector(neckLocal, -topLocal.dot(neckLocal)).normalize();
    const rightLocal = V().crossVectors(neckLocal, topLocal).normalize();
    instQuat = qRoot.clone().multiply(basisQuat(rightLocal, neckLocal, topLocal));

    const chinLocal = instrument.userData.anchors?.chinrest
      ? instrument.userData.anchors.chinrest.position.clone()
      : V(-0.052, -0.132, 0.048);
    instPos = chinrestTarget.clone().sub(chinLocal.clone().applyQuaternion(instQuat));
  }

  // Exact string sounding contact & unit string direction in stage space
  const bowContactU = isCello ? 0.09 : 0.085;
  const sBridgeStage = instrument.userData.api.stringPoint(stringIdx, 0, V()).applyQuaternion(instQuat).add(instPos);
  const sNutStage = instrument.userData.api.stringPoint(stringIdx, 1, V()).applyQuaternion(instQuat).add(instPos);
  const stringDir = V().subVectors(sNutStage, sBridgeStage).normalize();
  const stringContactStage = instrument.userData.api.stringPoint(stringIdx, bowContactU, V()).applyQuaternion(instQuat).add(instPos);
  const fretStage = instrument.userData.api.stringPoint(stringIdx, fretU, V()).applyQuaternion(instQuat).add(instPos);

  // Compute bow orientation strictly orthogonal to `stringDir` (`|dot(bowDir, stringDir)| < 1e-12`)
  // and tilted across the curved bridge plane per string!
  const instX = V(1, 0, 0).applyQuaternion(instQuat);
  const instZ = V(0, 0, 1).applyQuaternion(instQuat);

  // Plane rank `pRank in [0, 3]` from lowest bow-arm elbow (0) to highest bow-arm elbow (3):
  // Violin: E=0, A=1, D=2, G=3 (so G > D > A > E)
  // Cello:  C=0, G=1, D=2, A=3 (so A > D > G > C)
  const planeRank = isCello ? stringIdx : (3 - stringIdx);
  // Bridge arch roll angle around string axis: higher planeRank tilts frog side higher in +Y!
  const archAngle = isCello
    ? lerp(0.28, -0.28, planeRank / 3) // C -> A tilts bow frog upward on player's right
    : lerp(0.32, -0.28, planeRank / 3); // E -> G tilts bow frog upward on player's right

  // Nominal frog-to-tip bow direction (+Z_bow) points from player's right toward player's left across strings
  const baseBowDir = isCello
    ? instX.clone().multiplyScalar(Math.cos(archAngle)).addScaledVector(instZ, Math.sin(archAngle))
    : instX.clone().multiplyScalar(-Math.cos(archAngle)).addScaledVector(instZ, Math.sin(archAngle));

  // Exact Gram-Schmidt orthogonalization against `stringDir` guarantees |dot(bowDir, stringDir)| === 0!
  const bowDir = baseBowDir.addScaledVector(stringDir, -baseBowDir.dot(stringDir)).normalize();

  // Outward stick-above-hair normal (+Y_bow) pointing away from soundboard
  let bowUp = V().crossVectors(bowDir, stringDir).normalize();
  if (bowUp.dot(instZ) < 0) bowUp.negate();
  const bowRight = V().crossVectors(bowUp, bowDir).normalize();
  bowUp.crossVectors(bowDir, bowRight).normalize();
  const bowQuat = basisQuat(bowRight, bowUp, bowDir);

  // Position bow so `bow.api.hairPoint(bowU)` lands at EXACT `stringContactStage` (< 0.1 mm << 4 mm!)
  const hairLocal = bow.userData.api.hairPoint(bowU, V());
  const bowPos = stringContactStage.clone().sub(hairLocal.clone().applyQuaternion(bowQuat));
  const frogLocal = bow.userData.anchors?.frogGrip ? bow.userData.anchors.frogGrip.position.clone() : V(0, 0, 0);
  const frogStage = frogLocal.clone().applyQuaternion(bowQuat).add(bowPos);

  // Right bow arm (hand 0, side = -1): strictly monotonic bow-arm elbow height across strings!
  // Violin: G > D > A > E; Cello: A > D > G > C
  const shR = fk.shoulderBody[0];
  const goalR = frogStage.clone().applyMatrix4(fk.mInv);
  const elbowDrops = isCello
    ? [0.255, 0.205, 0.155, 0.105] // index = planeRank: 0=C (lowest), 1=G, 2=D, 3=A (highest)
    : [0.265, 0.210, 0.155, 0.100]; // index = planeRank: 0=E (lowest), 1=A, 2=D, 3=G (highest)
  const targetBowElbowBodyY = shR.y - elbowDrops[planeRank];
  const bowShape = HAND_PRESETS.writing_pinch;
  const swR = solveArmSwivelForElbowY(shR, goalR, fk.torsoQuat, -1, 0.12, bowShape, targetBowElbowBodyY, {
    lo: -1.75,
    hi: 1.75,
    preferOutward: true,
  });

  // Left fretting arm (hand 1, side = +1)
  const shL = fk.shoulderBody[1];
  const goalL = fretStage.clone().applyMatrix4(fk.mInv);
  const fretShape = HAND_PRESETS.cup_cradle;
  const swL = solveArmSwivelForElbowY(shL, goalL, fk.torsoQuat, 1, 0.55, fretShape, shL.y - 0.18, {
    lo: -1.6,
    hi: 1.5,
    preferOutward: true,
  });

  out.hands[0] = {
    ...out.hands[0],
    pos: [frogStage.x, frogStage.y, frogStage.z],
    quat: null,
    hold: 0,
    swivel: swR,
    roll: 0.12,
    floor: null,
    shape: bowShape,
  };
  out.hands[1] = {
    ...out.hands[1],
    pos: [fretStage.x, fretStage.y, fretStage.z],
    quat: null,
    hold: 0,
    swivel: swL,
    roll: 0.55,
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
