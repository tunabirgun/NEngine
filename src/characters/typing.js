/**
 * NEngine Typing Choreography Controller
 *
 * Drives keyboards from the media catalog (`createKeyboard`, `createLaptop`, and
 * `createPortableTypewriter`) at their real key pitch (18.1-19.05 mm) and real key travel
 * (1.0-13.0 mm), depressing individual keys synchronously with articulated finger strikes
 * via `createFingerPress` from `hand_motion.js`.
 *
 * Key properties:
 * - Natural real-world typing rhythm (~45-75 WPM touch typing, or ~28 WPM hunt-and-peck)
 *   with log-normal inter-key variability, cross-hand rollover, and brief burst pauses
 *   (Dhakal et al. 2018; Feit et al. 2016)—never metronomic flicker.
 * - Fingers hover cleanly over home row (`A S D F` / `J K L ;`) with realistic reach and
 *   return, zero palm/thumb/key clipping, and clean degradation for default mitt figures.
 * - Full mechanical typewriter carriage advance per keystroke + left-hand carriage-return
 *   lever sweep (reach -> press lever -> push carriage across -> return to home row).
 */

import * as T from '../core/three.js';
import { clamp, hash01, lerp } from '../core/math.js';
import { anchorsOf } from '../library/anchors.js';
import { touchTypingFinger } from '../library/devices.js';
import { HAND_PRESETS } from './figures.js';
import { HAND_POSES } from './hand_poses.js';
import { createFingerPress, planHandTransition } from './hand_motion.js';
import { createHandShapeBuffer } from './hand_model.js';
import {
  ACTIVITY_HAND_POSES,
  minJerk,
  minJerkWindow,
  smoothBell,
  isArticulated,
  cloneBasePose,
  deskElbowFloor,
  setHandPos,
  setHandQuat,
  worldToStage,
  createStageFrame,
  anchorStageFrame,
  handQuatFromAxes,
  shapePadOffsetStage,
  applyGazeToward,
  applyReachLean,
  applyDeskBreath,
} from './activity_kit.js';

const DEFAULT_TEXT =
  'the quiet room holds steady light across the desk while each key answers under the hand\n' +
  'lines advance at a measured human pace with brief pauses between thoughts and words\n' +
  'every strike meets the cap at real pitch and travel before the finger lifts cleanly away';

const _kbFrame = createStageFrame();
const _leverFrame = createStageFrame();
const _screenFrame = createStageFrame();
const _vKey = new T.Vector3();
const _vHomeL = new T.Vector3();
const _vHomeR = new T.Vector3();
const _vPad = new T.Vector3();
const _vTarget = new T.Vector3();
const _vNext = new T.Vector3();
const _vPrev = new T.Vector3();
const _vLever = new T.Vector3();
const _vGaze = new T.Vector3();
const _hx = new T.Vector3();
const _hy = new T.Vector3();
const _hz = new T.Vector3();
const _qHand = [new T.Quaternion(), new T.Quaternion()];
const _qLever = new T.Quaternion();
const _qBlend = new T.Quaternion();
const _vTmp = new T.Vector3();
const _vDownPad = new T.Vector3();
const _homes = [_vHomeR, _vHomeL];
const _breathDesk = { rateHz: 0.20, wristLock: true };
const _gazeOpts = { weight: 0.9, maxYaw: 0.45, maxPitch: 0.55, thoraxShare: 0.14 };

// Builds per-digit `createFingerPress` primitives and pre-samples each digit's bottom-of-stroke
// shape (zero per-frame work) so key strikes align directly to the depressed fingertip pad.
function buildPressSet(pressTravel) {
  const safeTravel = clamp(pressTravel, 0.002, 0.0085);
  return [0, 1, 2, 3, 4].map((d) => {
    const press = createFingerPress(ACTIVITY_HAND_POSES.typingHome, d, {
      travel: safeTravel,
      down: 0.34,
      hold: 0.28,
      enslave: 0.20,
    });
    const bottom = press.sample(0.48, createHandShapeBuffer());
    return { press, bottom };
  });
}

function computeHomeForHand(plan, figure, stage, kbY, hand, keyA, keyB, target) {
  const rcA = resolveKey(plan.api, keyA);
  const rcB = resolveKey(plan.api, keyB);
  plan.api.keyPoint(rcA[0], rcA[1], _vPrev);
  plan.api.keyPoint(rcB[0], rcB[1], _vNext);
  _vKey.addVectors(_vPrev, _vNext).multiplyScalar(0.5);
  worldToStage(stage, _vKey, _vKey);
  _vKey.addScaledVector(kbY, plan.hover);
  if (isArticulated(figure)) {
    shapePadOffsetStage(ACTIVITY_HAND_POSES.typingHome, 2, _qHand[hand], figure, hand, _vPrev);
    shapePadOffsetStage(ACTIVITY_HAND_POSES.typingHome, 3, _qHand[hand], figure, hand, _vNext);
    _vPad.addVectors(_vPrev, _vNext).multiplyScalar(0.5);
    target.copy(_vKey).sub(_vPad);
  } else {
    target.copy(_vKey);
  }
  return target;
}

/**
 * Resolves a character to `[row, col]` on `keyboard`, falling back cleanly for unavailable
 * characters (e.g. punctuation absent from a vintage typewriter bank).
 */
function resolveKey(api, ch) {
  try {
    return api.keyOf(ch);
  } catch {
    try {
      return api.keyOf(' ');
    } catch {
      return [2, 3];
    }
  }
}

/**
 * Plans a deterministic, seek-safe typing session on a catalog keyboard, laptop, or
 * portable typewriter.
 *
 * Options:
 * - `keyboard`: object from `createKeyboard`, `createLaptop`, or `createPortableTypewriter`
 * - `screen`: optional external display to gaze at and advance `setTyped` on
 * - `text`: string to type (newlines trigger carriage return on a typewriter)
 * - `wpm`: target words per minute (default 58 for touch, 28 for peck; realistic 45-75 range)
 * - `skill`: `'touch'` (default, 10-finger home row) or `'peck'` (index fingers)
 * - `lineColumns`: wrap column for typewriter carriage return (default 38)
 * - `seed`: deterministic variability seed
 */
export function planTyping({
  keyboard,
  screen = null,
  text = DEFAULT_TEXT,
  wpm = null,
  skill = 'touch',
  lineColumns = 38,
  seed = 'type',
} = {}) {
  if (!keyboard) throw new RangeError('planTyping: keyboard is required');
  if (skill !== 'touch' && skill !== 'peck') throw new RangeError(`planTyping: unknown skill "${skill}"`);
  const keyPlane = anchorsOf(keyboard)?.keyPlane;
  const api = keyboard.userData?.api;
  const kbInfo = keyboard.userData?.info?.keyboard;
  if (!keyPlane || !api || !kbInfo) {
    throw new RangeError('planTyping: keyboard must expose a keyPlane contract anchor and key API');
  }

  const targetWpm = wpm ?? (skill === 'peck' ? 28 : 58);
  if (!(targetWpm >= 15 && targetWpm <= 105)) {
    throw new RangeError('planTyping: wpm must lie in [15, 105]');
  }

  const isTypewriter = typeof api.setCarriage === 'function' && typeof api.setReturnLever === 'function';
  const leverAnchor = isTypewriter ? anchorsOf(keyboard)?.handle?.[0] || null : null;
  const travel = keyPlane.travel;
  const hover = 0.004; // 4 mm finger clearance above caps at rest
  const pressTravel = Math.min(0.0075, travel + hover);
  const extraDip = Math.max(0, travel + hover - pressTravel);
  const presses = buildPressSet(pressTravel);
  const minPressDur = Math.max(...presses.map((p) => p.press.minimum('everyday'))) * 1.25;
  // Real key hold is ~116 ms (Dhakal 2018); full press-hold-release cycle >= 0.26 s stays well
  // inside everyday finger joint rates while delivering authentic 55-70 WPM with cross-hand rollover.
  const baseStrokeDur = Math.max(0.26, minPressDur);

  const leverTransition = isTypewriter
    ? planHandTransition(ACTIVITY_HAND_POSES.typingHome, HAND_POSES.flat_rest, { tier: 'everyday', duration: 0.42 })
    : null;

  // Mean inter-key interval: 60 / (wpm * 5) = 12 / wpm seconds.
  const meanIki = 12 / targetWpm;
  const events = [];
  const handEvents = [[], []];
  const returns = [];
  const glanceWindows = [];

  let clock = 0.25; // Brief calm settle on home row before the first strike.
  const lastHandEnd = [0, 0];
  let prevHand = -1;
  let wordsInBurst = 0;
  let colOnLine = 0;
  let lineIndex = 0;
  let totalTyped = 0;
  const maxCols = isTypewriter ? Math.min(lineColumns, keyboard.userData.info.columns || 60) : Infinity;

  const scheduleReturn = (fromCol) => {
    // Wait until the left hand has finished returning smoothly to home row (`retDur = 0.34 s`
    // after `tRelease`, i.e. ~0.25 s after `tEnd`) before lifting to the carriage return lever.
    const start = Math.max(clock + 0.20, lastHandEnd[1] + 0.28, lastHandEnd[0] + 0.08);
    const dur = skill === 'peck' ? 1.95 : 1.65; // Matches trained/casual carriage return (0.9-2.2 s).
    const ret = {
      kind: 'return',
      hand: 1,
      fromCol: Math.max(1, fromCol),
      toCol: 0,
      lineBefore: lineIndex,
      typedBefore: totalTyped,
      tStart: start,
      tReach: start + dur * 0.30,
      tLever: start + dur * 0.42,
      tSweepEnd: start + dur * 0.72,
      tEnd: start + dur,
    };
    returns.push(ret);
    events.push(ret);
    // Reserve clean settling time after returning to home row before next left-hand strike.
    lastHandEnd[1] = ret.tEnd + 0.26;
    clock = ret.tEnd + 0.28;
    colOnLine = 0;
    lineIndex++;
  };

  for (let i = 0; i < text.length; i++) {
    const raw = text[i];
    if (raw === '\r') continue;
    if (raw === '\n') {
      if (isTypewriter) {
        scheduleReturn(colOnLine);
        continue;
      }
      // On electronic keyboards, Enter is struck by the right little finger.
    }

    const ch = raw === '\n' ? '\n' : raw.toLowerCase();
    const rc = resolveKey(api, ch);
    const assign = touchTypingFinger(ch);
    const hand = assign.hand;
    const finger = skill === 'peck' ? (ch === ' ' ? 0 : 1) : assign.finger;

    // Realistic non-metronomic IKI with log-normal-like spread (CV ~ 0.32), faster on
    // alternating hands and slightly longer on spaces or same-hand sequences.
    const r1 = hash01(`${seed}.iki`, i);
    const r2 = hash01(`${seed}.iki2`, i);
    // Box-Muller-like symmetric spread centered at 1.0, skewed slightly right.
    const spread = Math.exp(0.30 * ((r1 + r2 - 1) * 1.45));
    let iki = meanIki * spread;
    if (hand === prevHand) iki *= 1.18;
    else iki *= 0.90;
    if (ch === ' ' || ch === '\n') iki *= 1.24;
    iki = clamp(iki, 0.11, 0.65);

    // Natural brief thinking pauses every 6-10 words (never mechanical nonstop stream).
    if (ch === ' ') {
      wordsInBurst++;
      const burstLimit = 6 + Math.floor(4 * hash01(`${seed}.burst`, i));
      if (wordsInBurst >= burstLimit) {
        iki += 0.45 + 0.45 * hash01(`${seed}.pause`, i);
        wordsInBurst = 0;
      }
    }

    // Ensure non-overlapping press cycles on the SAME hand (guarantees C1 finger continuity)
    // while preserving authentic cross-hand rollover between left and right hands.
    const strokeDur = clamp(baseStrokeDur * (0.94 + 0.18 * hash01(`${seed}.dur`, i)), minPressDur, 0.36);
    const tStart = Math.max(clock, lastHandEnd[hand] + 0.015);
    const ev = {
      kind: 'key',
      index: totalTyped,
      char: ch,
      row: rc[0],
      col: rc[1],
      hand,
      finger,
      tStart,
      tDown: tStart + strokeDur * 0.34,
      tRelease: tStart + strokeDur * 0.62,
      tEnd: tStart + strokeDur,
      strokeDur,
      line: lineIndex,
      colOnLine,
    };
    events.push(ev);
    handEvents[hand].push(ev);
    lastHandEnd[hand] = ev.tEnd;
    prevHand = hand;
    clock = tStart + iki;
    totalTyped++;
    colOnLine++;

    // Periodic brief glances down to the keys (~20% touch typist, ~50% hunt-and-peck).
    const glanceChance = skill === 'peck' ? 0.55 : 0.14;
    if (i > 2 && hash01(`${seed}.glance`, i) < glanceChance) {
      const prevG = glanceWindows[glanceWindows.length - 1];
      if (!prevG || tStart > prevG.tEnd + 1.2) {
        glanceWindows.push({ tStart: tStart - 0.12, tEnd: tStart + (skill === 'peck' ? 1.15 : 0.65), row: rc[0], col: rc[1] });
      }
    }

    if (isTypewriter && colOnLine >= maxCols && i + 1 < text.length) {
      scheduleReturn(colOnLine);
    }
  }

  const duration = Math.max(lastHandEnd[0], lastHandEnd[1], clock) + 0.35;

  return {
    keyboard,
    screen,
    keyPlane,
    api,
    kbInfo,
    isTypewriter,
    leverAnchor,
    skill,
    targetWpm,
    travel,
    hover,
    pressTravel,
    extraDip,
    presses,
    leverTransition,
    events,
    handEvents,
    returns,
    glanceWindows,
    totalTyped,
    duration,
    shapeBufs: [createHandShapeBuffer(), createHandShapeBuffer()],
    seed,
  };
}

// Finds the active keystroke (if any) AND the enclosing plateau-to-plateau travel pair
// `[fromEv, toEv]` whose plateaus span `[ev.tDown, ev.tRelease]`. Interpolating hand position
// across `[prev.tRelease, next.tDown]` gives a full >= 0.18 s smooth glide between keys!
const _winOut = { active: null, holdEv: null, fromEv: null, toEv: null };
function findHandWindow(list, t) {
  _winOut.active = null;
  _winOut.holdEv = null;
  _winOut.fromEv = null;
  _winOut.toEv = null;
  const n = list.length;
  if (!n) return _winOut;
  // Binary search for last event with tStart <= t.
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (list[mid].tStart <= t) lo = mid;
    else hi = mid - 1;
  }
  const cur = list[lo];
  if (t >= cur.tStart && t <= cur.tEnd) _winOut.active = cur;

  // Locate position segment relative to `[tDown, tRelease]` plateaus.
  // Check cur, cur-1, cur+1 (since tDown/tRelease are strictly ordered with tStart).
  let pIdx = lo;
  if (t < cur.tDown) pIdx = lo - 1;
  if (pIdx < 0) {
    _winOut.toEv = list[0];
    return _winOut;
  }
  const pEv = list[pIdx];
  if (t <= pEv.tRelease) {
    _winOut.holdEv = pEv;
    return _winOut;
  }
  _winOut.fromEv = pEv;
  _winOut.toEv = pIdx + 1 < n ? list[pIdx + 1] : null;
  return _winOut;
}

// Computes exact stage contact target so the bottom-of-stroke pad of `digit` lands dead-centre
// on key `[row, col]` at depth `travel`, while hovering cleanly at `+hover` above the cap at rest.
function keyContactTarget(plan, figure, hand, row, col, digit, handQuat, homePos, out) {
  const stage = figure.root.parent;
  plan.api.keyPoint(row, col, _vKey);
  worldToStage(stage, _vKey, _vKey);
  if (isArticulated(figure)) {
    // Align exact bottom-of-stroke pad directly onto `keyTop - travel` (accounting for both
    // finger flexion arc and `extraDip`), so the fingertip meets the depressed cap dead-centre!
    shapePadOffsetStage(plan.presses[digit].bottom, digit, handQuat, figure, hand, _vDownPad);
    out.copy(_vKey)
      .sub(_vDownPad)
      .addScaledVector(_kbFrame.y, plan.extraDip - plan.travel);
  } else {
    out.copy(_vKey).addScaledVector(_kbFrame.y, plan.hover);
  }
  if (plan.skill === 'touch') {
    const dx = out.x - homePos.x;
    const dz = out.z - homePos.z;
    const dist = Math.hypot(dx, dz);
    const maxShift = 0.075;
    if (dist > maxShift) {
      const k = maxShift / dist;
      out.x = homePos.x + dx * k;
      out.z = homePos.z + dz * k;
    }
  }
  return out;
}

/**
 * Evaluates a frame-pure typing pose at time `t` (seconds) along `plan`.
 *
 * Resets keys via `releaseKeys()`, depresses every active key synchronously with its
 * striking fingertip (`pressKey`), advances typed text (`setTyped`), drives typewriter
 * carriage & return lever during carriage-return sweeps, and tracks gaze naturally.
 */
export function poseTyping(figure, base, {
  plan,
  t = 0,
  deskTopY = null,
  drive = true,
  gazeWeight = 0.85,
  out = null,
} = {}) {
  if (!plan) throw new RangeError('poseTyping: plan from planTyping is required');
  const pose = cloneBasePose(base, out);
  const stage = figure.root.parent;
  const s = figure.dims.scale;
  const tc = clamp(t, 0, plan.duration);

  // Always start frame-pure with all keys at rest so keyPoint reads exact rest cap height.
  if (drive) plan.api.releaseKeys();

  // Extract keyboard plane frame in stage space.
  anchorStageFrame(plan.keyPlane, stage, _kbFrame);
  const { x: kbX, y: kbY, z: kbZ } = _kbFrame;

  // Hand bases aligned cleanly to the key plane (slight 6 deg natural toe-in).
  for (let h = 0; h < 2; h++) {
    const side = h === 0 ? 1 : -1;
    const ang = side * 0.11;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    // +Z_hand points away from typist (-kbZ); +Y_hand is key normal (+kbY); +X_hand is -kbX.
    _hz.copy(kbZ).multiplyScalar(-ca).addScaledVector(kbX, -sa).normalize();
    _hy.copy(kbY).normalize();
    _hx.crossVectors(_hy, _hz).normalize();
    handQuatFromAxes(_hx, _hy, _hz, _qHand[h]);
  }

  // Exact home-row hand positions derived directly from actual `s/d` and `k/l` key caps.
  computeHomeForHand(plan, figure, stage, kbY, 0, 'k', 'l', _vHomeR);
  computeHomeForHand(plan, figure, stage, kbY, 1, 's', 'd', _vHomeL);
  const homes = _homes;

  // Check if a typewriter carriage return is active at `tc`.
  let activeReturn = null;
  for (let i = 0; i < plan.returns.length; i++) {
    const r = plan.returns[i];
    if (tc >= r.tStart && tc <= r.tEnd) {
      activeReturn = r;
      break;
    }
  }

  // Count typed characters (and typewriter line/column) strictly from `tc`.
  let typedCount = 0;
  let currentLine = 0;
  let currentCol = 0;
  for (let i = 0; i < plan.events.length; i++) {
    const ev = plan.events[i];
    if (ev.kind === 'key') {
      if (tc >= ev.tDown) {
        typedCount = ev.index + 1;
        currentLine = ev.line;
        currentCol = ev.colOnLine + 1;
      } else {
        break;
      }
    } else if (ev.kind === 'return') {
      if (tc >= ev.tSweepEnd) {
        currentLine = ev.lineBefore + 1;
        currentCol = 0;
      } else if (tc >= ev.tStart) {
        break;
      }
    }
  }

  // Drive typewriter carriage & lever first so `leverAnchor` is at its exact live position!
  let leverU = 0;
  if (drive && plan.isTypewriter) {
    const cols = plan.keyboard.userData.info.columns || 60;
    if (activeReturn) {
      const r = activeReturn;
      plan.api.setTyped(r.lineBefore * cols + r.fromCol);
      if (tc < r.tReach) {
        plan.api.setCarriage(r.fromCol);
        leverU = 0;
      } else if (tc < r.tLever) {
        const u = minJerk((tc - r.tReach) / Math.max(1e-9, r.tLever - r.tReach));
        plan.api.setCarriage(r.fromCol);
        leverU = u;
      } else if (tc < r.tSweepEnd) {
        const u = minJerk((tc - r.tLever) / Math.max(1e-9, r.tSweepEnd - r.tLever));
        plan.api.setCarriage(lerp(r.fromCol, 0, u));
        leverU = 1;
      } else {
        const u = minJerk((tc - r.tSweepEnd) / Math.max(1e-9, r.tEnd - r.tSweepEnd));
        plan.api.setTyped((r.lineBefore + 1) * cols);
        plan.api.setCarriage(0);
        leverU = 1 - u;
      }
      plan.api.setReturnLever(leverU);
    } else {
      plan.api.setReturnLever(0);
      plan.api.setTyped(currentLine * cols + currentCol);
    }
  } else if (drive) {
    if (typeof plan.api.setTyped === 'function') plan.api.setTyped(typedCount);
    if (typeof plan.screen?.userData?.api?.setTyped === 'function') plan.screen.userData.api.setTyped(typedCount);
    if (typeof plan.api.setTime === 'function') plan.api.setTime(tc);
    if (typeof plan.screen?.userData?.api?.setTime === 'function') plan.screen.userData.api.setTime(tc);
  }

  // Surface floor for elbows.
  const surfaceY = deskTopY ?? (_kbFrame.origin.y - 0.035);
  const floor = deskElbowFloor(surfaceY, s);

  let activeKeys = 0;
  for (let h = 0; h < 2; h++) {
    const handState = pose.hands[h];
    const homePos = homes[h];
    const shapeBuf = plan.shapeBufs[h];

    // Left-hand mechanical typewriter carriage return sweep.
    if (h === 1 && activeReturn && plan.leverAnchor) {
      const r = activeReturn;
      anchorStageFrame(plan.leverAnchor, stage, _leverFrame);
      _vLever.copy(_leverFrame.origin).addScaledVector(kbY, 0.012 * s);
      // Gentle ~24 deg supination tilt so the radial edge of the left hand sweeps the lever
      // cleanly across without large forearm twist rate spikes.
      _hy.copy(kbY).multiplyScalar(0.91).addScaledVector(kbX, -0.41).normalize();
      _hz.copy(kbZ).multiplyScalar(-0.92).addScaledVector(kbX, 0.39);
      _hz.addScaledVector(_hy, -_hz.dot(_hy)).normalize();
      _hx.crossVectors(_hy, _hz).normalize();
      handQuatFromAxes(_hx, _hy, _hz, _qLever);

      if (tc < r.tReach) {
        const u = clamp((tc - r.tStart) / Math.max(1e-9, r.tReach - r.tStart), 0, 1);
        const k = minJerk(u);
        _vTarget.lerpVectors(homePos, _vLever, k).addScaledVector(kbY, smoothBell(u) * 0.042);
        _qBlend.slerpQuaternions(_qHand[1], _qLever, k);
        // Pass linear `u` (not double-eased `k`) into `planHandTransition`!
        if (isArticulated(figure) && plan.leverTransition) {
          plan.leverTransition.sample(u * plan.leverTransition.duration, shapeBuf);
          handState.shape = shapeBuf;
        } else {
          handState.shape = HAND_PRESETS.rest_flat;
        }
      } else if (tc <= r.tSweepEnd) {
        _vTarget.copy(_vLever);
        _qBlend.copy(_qLever);
        handState.shape = isArticulated(figure) ? HAND_POSES.flat_rest : HAND_PRESETS.rest_flat;
      } else {
        const u = clamp((tc - r.tSweepEnd) / Math.max(1e-9, r.tEnd - r.tSweepEnd), 0, 1);
        const k = minJerk(u);
        _vTarget.lerpVectors(_vLever, homePos, k).addScaledVector(kbY, smoothBell(u) * 0.042);
        _qBlend.slerpQuaternions(_qLever, _qHand[1], k);
        if (isArticulated(figure) && plan.leverTransition) {
          plan.leverTransition.sample((1 - u) * plan.leverTransition.duration, shapeBuf);
          handState.shape = shapeBuf;
        } else {
          handState.shape = HAND_PRESETS.type_hover;
        }
      }
      setHandPos(handState, _vTarget.x, _vTarget.y, _vTarget.z);
      setHandQuat(handState, _qBlend, 1);
      handState.floor = floor;
      handState.swivel = -0.54;
      handState.roll = 0;
      continue;
    }

    const win = findHandWindow(plan.handEvents[h], tc);

    // 1. Horizontal & hover position: smooth C2 glide across plateau-to-plateau windows
    //    `[fromEv.tRelease, toEv.tDown]` (always >= 0.18 s, zero single-frame jumps!).
    if (win.holdEv) {
      const ev = win.holdEv;
      keyContactTarget(plan, figure, h, ev.row, ev.col, ev.finger, _qHand[h], homePos, _vTarget);
    } else if (win.fromEv && win.toEv) {
      const fromEv = win.fromEv;
      const toEv = win.toEv;
      const gap = toEv.tDown - fromEv.tRelease;
      keyContactTarget(plan, figure, h, fromEv.row, fromEv.col, fromEv.finger, _qHand[h], homePos, _vPrev);
      keyContactTarget(plan, figure, h, toEv.row, toEv.col, toEv.finger, _qHand[h], homePos, _vNext);
      if (gap <= 0.85) {
        const u = clamp((tc - fromEv.tRelease) / Math.max(1e-9, gap), 0, 1);
        const k = minJerk(u);
        _vTarget.lerpVectors(_vPrev, _vNext, k).addScaledVector(kbY, smoothBell(u) * 0.004);
      } else {
        const retDur = 0.34;
        const leadDur = 0.30;
        if (tc < fromEv.tRelease + retDur) {
          const k = minJerk((tc - fromEv.tRelease) / retDur);
          _vTarget.lerpVectors(_vPrev, homePos, k);
        } else if (tc > toEv.tDown - leadDur) {
          const k = minJerk((tc - (toEv.tDown - leadDur)) / leadDur);
          _vTarget.lerpVectors(homePos, _vNext, k);
        } else {
          _vTarget.copy(homePos);
        }
      }
    } else if (win.toEv) {
      const toEv = win.toEv;
      const leadDur = Math.min(0.30, Math.max(0.16, toEv.tDown));
      if (tc > toEv.tDown - leadDur) {
        keyContactTarget(plan, figure, h, toEv.row, toEv.col, toEv.finger, _qHand[h], homePos, _vNext);
        const k = minJerk((tc - (toEv.tDown - leadDur)) / leadDur);
        _vTarget.lerpVectors(homePos, _vNext, k);
      } else {
        _vTarget.copy(homePos);
      }
    } else if (win.fromEv) {
      const fromEv = win.fromEv;
      const retDur = 0.34;
      if (tc < fromEv.tRelease + retDur) {
        keyContactTarget(plan, figure, h, fromEv.row, fromEv.col, fromEv.finger, _qHand[h], homePos, _vPrev);
        const k = minJerk((tc - fromEv.tRelease) / retDur);
        _vTarget.lerpVectors(_vPrev, homePos, k);
      } else {
        _vTarget.copy(homePos);
      }
    } else {
      _vTarget.copy(homePos);
    }

    // 2. Finger strike & synchronous key depression via `createFingerPress`.
    if (win.active) {
      const ev = win.active;
      const u = clamp((tc - ev.tStart) / Math.max(1e-9, ev.strokeDur), 0, 1);
      const press = plan.presses[ev.finger].press;
      const depthShare = press.depth(u);
      const totalDescent = depthShare * (plan.pressTravel + plan.extraDip);
      const keyDepth = clamp(totalDescent - plan.hover, 0, plan.travel);
      if (drive && keyDepth > 1e-6) {
        plan.api.pressKey(ev.row, ev.col, keyDepth);
        activeKeys++;
      }

      const dipOffset = isArticulated(figure)
        ? depthShare * plan.extraDip
        : depthShare * Math.min(0.011, plan.travel + plan.hover);
      _vTarget.addScaledVector(kbY, -dipOffset);

      if (isArticulated(figure)) {
        press.sample(u, shapeBuf);
        handState.shape = shapeBuf;
      } else {
        handState.shape = HAND_PRESETS.type_hover;
      }
    } else {
      handState.shape = isArticulated(figure) ? ACTIVITY_HAND_POSES.typingHome : HAND_PRESETS.type_hover;
    }

    setHandPos(handState, _vTarget.x, _vTarget.y, _vTarget.z);
    setHandQuat(handState, _qHand[h], 1);
    handState.floor = floor;
    handState.swivel = -0.54;
    handState.roll = 0;
  }

  // Gaze: primarily on the display (laptop screen, external monitor, or typewriter typeLine),
  // with occasional brief glances down to the keys.
  const screenAnchor = anchorsOf(plan.screen)?.screen || anchorsOf(plan.keyboard)?.screen || null;
  if (screenAnchor) {
    anchorStageFrame(screenAnchor, stage, _screenFrame);
    _vGaze.copy(_screenFrame.origin);
  } else if (plan.keyboard.userData.anchors?.typeLine) {
    plan.keyboard.userData.anchors.typeLine.getWorldPosition(_vGaze);
    worldToStage(stage, _vGaze, _vGaze);
  } else {
    // No monitor passed: look slightly ahead and above the keyboard where a display sits.
    _vGaze.copy(_kbFrame.origin).addScaledVector(kbZ, -0.26).addScaledVector(kbY, 0.26);
  }

  let glanceW = 0;
  for (let i = 0; i < plan.glanceWindows.length; i++) {
    const gw = plan.glanceWindows[i];
    if (tc >= gw.tStart && tc <= gw.tEnd) {
      const u = (tc - gw.tStart) / Math.max(1e-9, gw.tEnd - gw.tStart);
      glanceW = minJerkWindow(u, 0, 0.28, 0.72, 1);
      plan.api.keyPoint(gw.row, gw.col, _vTmp);
      worldToStage(stage, _vTmp, _vTmp);
      _vGaze.lerp(_vTmp, glanceW * 0.75);
      break;
    }
  }
  if (activeReturn && plan.leverAnchor) {
    const ru = (tc - activeReturn.tStart) / Math.max(1e-9, activeReturn.tEnd - activeReturn.tStart);
    const rw = minJerkWindow(ru, 0, 0.22, 0.75, 1);
    _vGaze.lerp(_leverFrame.origin, rw * 0.45);
  }

  pose.spine.pitch = (pose.spine.pitch || 0) + 0.08;
  applyReachLean(figure, pose, 0, _vHomeR, 1, 0.24);
  applyReachLean(figure, pose, 1, _vHomeL, 1, 0.24);
  applyDeskBreath(figure, pose, tc, _breathDesk);
  _gazeOpts.weight = gazeWeight;
  applyGazeToward(figure, pose, _vGaze, _gazeOpts);

  pose.activity = pose._actBuf || (pose._actBuf = { kind: 'typing', phase: 'type', typedCount: 0, activeKeys: 0, carriageReturn: false, glanceWeight: 0 });
  pose.activity.kind = 'typing';
  pose.activity.phase = activeReturn ? 'carriage_return' : 'type';
  pose.activity.typedCount = typedCount;
  pose.activity.activeKeys = activeKeys;
  pose.activity.carriageReturn = Boolean(activeReturn);
  pose.activity.glanceWeight = glanceW;
  return pose;
}

/**
 * Evaluates and applies a typing pose directly to `figure`.
 */
export function applyTyping(figure, base, opts) {
  return figure.applyPose(poseTyping(figure, base, opts));
}

export const TYPING_ACTIVITY_CATALOG = Object.freeze({
  planTyping,
  poseTyping,
  applyTyping,
});
