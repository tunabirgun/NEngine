/**
 * NEngine Phone, Texting & Tablet Choreography Controller
 *
 * Drives handheld phones (`slab_phone_2024`, `touch_phone_2007`, `keypad_phone_2000`),
 * desk telephones (`dial_telephone_1937`, `push_button_telephone_1975`), and tablets
 * (`tablet_2010`, `tablet_2025`) from the media catalog across both seated and standing
 * postures, with articulated hands and clean mitt degradation.
 *
 * Supported modes:
 * - `planPhoneUse` / `posePhone` / `applyPhone`:
 *   - `mode: 'scroll'`    — one-handed cradle (`HAND_POSES.phone_hold`) + `createThumbSwipe`
 *                           scrolling with screen content synchronized to thumb contact
 *   - `mode: 'text_one'`  — one-handed thumb texting (~30 WPM, ~380 ms IKI) driving soft keys
 *                           (or physical keypad on `keypad_phone_2000`)
 *   - `mode: 'text_two'`  — two-handed lower-edge cradle with alternating left/right thumbs
 *                           (~38 WPM, ~267 ms IKI, never striking in phase)
 *   - `mode: 'call'`      — raising & lowering a mobile phone OR desk telephone handset cleanly
 *                           to the ear with exact skull-ellipsoid clearance (zero head clipping),
 *                           natural 7 deg head tilt, and cord tracking (`followHandset`)
 * - `planTabletUse` / `poseTablet` / `applyTablet`:
 *   - Seated (desk-rested or held) and standing (forearm-cradled) tapping & swiping with an
 *     articulated index finger (`tabletPoint`) at realistic 85-115 ms tap dwell and smooth
 *     synchronized scrolling.
 */

import * as T from '../core/three.js';
import { clamp, hash01, lerp } from '../core/math.js';
import { anchorsOf } from '../library/anchors.js';
import { HAND_PRESETS } from './figures.js';
import { HAND_POSES } from './hand_poses.js';
import { fitGrasp, fitPinchGrasp, graspSlab, placeGrasp } from './hand_grasp.js';
import { createFingerPress, createGripDrift, createReachGrasp, createThumbSwipe, planHandTransition } from './hand_motion.js';
import { createHandShapeBuffer } from './hand_model.js';
import {
  HALF_PI,
  RAD,
  ACTIVITY_HAND_POSES,
  minJerk,
  minJerkWindow,
  smoothBell,
  isArticulated,
  cloneBasePose,
  setPropHeld,
  deskElbowFloor,
  setHandPos,
  setHandQuat,
  worldToStage,
  createStageFrame,
  anchorStageFrame,
  localOffsetInProp,
  setPropStageTransform,
  alignPropAnchor,
  handQuatFromAxes,
  handQuatFromDorsalAndFingers,
  evalHeadEarFrame,
  enforceSkullClearance,
  applyGazeToward,
  applyReachLean,
  applyDeskBreath,
  applyStandingSway,
  figureBasis,
} from './activity_kit.js';

const DEFAULT_MSG = 'on my way now should arrive in ten minutes see you at the desk';
const LEFT_SOFT = new Set('qwertasdfgzxcvb');

// Pre-allocated scratch variables (zero per-call heap allocations).
const _fwd = new T.Vector3();
const _right = new T.Vector3();
const _up = new T.Vector3(0, 1, 0);
const _pX = new T.Vector3();
const _pY = new T.Vector3();
const _pZ = new T.Vector3();
const _hX = new T.Vector3();
const _hY = new T.Vector3();
const _hZ = new T.Vector3();
const _vA = new T.Vector3();
const _vB = new T.Vector3();
const _vC = new T.Vector3();
const _vReadPos = new T.Vector3();
const _vEarPos = new T.Vector3();
const _vPhonePos = new T.Vector3();
const _vHandPos = new T.Vector3();
const _vGaze = new T.Vector3();
const _vRestPos = new T.Vector3();
const _vCradlePos = new T.Vector3();
const _vPrev = new T.Vector3();
const _vNext = new T.Vector3();
const _qSlab = new T.Quaternion();
const _qReadSlab = new T.Quaternion();
const _qEarSlab = new T.Quaternion();
const _qPhone = new T.Quaternion();
const _qHand = new T.Quaternion();
const _qHand2 = new T.Quaternion();
const _qRest = new T.Quaternion();
const _qBlend = new T.Quaternion();
const _qCradle = new T.Quaternion();
const _qEarHandset = new T.Quaternion();
const _qHalfX = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), HALF_PI);
const _qNegHalfX = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), -HALF_PI);
const _mBasis = new T.Matrix4();
const _screenFrame = createStageFrame();
const _earFrame = {
  headFrame: null,
  earPoint: new T.Vector3(),
  earNormal: new T.Vector3(),
  cheekDown: new T.Vector3(),
  headForward: new T.Vector3(),
  headUp: new T.Vector3(),
  scale: 1,
};
const _gazeOpts = { weight: 0.9, maxYaw: 0.45, maxPitch: 0.64, thoraxShare: 0.16 };
const _breathCall = { rateHz: 0.19, wristLock: false };
const _breathDesk = { rateHz: 0.19, wristLock: true };
const _swayOpts = { amp: 0.5 };
const _placeOpts = { hand: 0, flip: false };
const _defaultTabUV = Object.freeze([0.55, 0.45]);

function tabStartUV(ev) { return ev.kind === 'swipe' ? ev.from : null; }
function tabEndUV(ev) { return ev.kind === 'swipe' ? ev.to : null; }
function screenToStageAt(sf, sw, sh, u, v, lift, target) {
  return target.copy(sf.origin)
    .addScaledVector(sf.x, (u - 0.5) * sw)
    .addScaledVector(sf.y, (v - 0.5) * sh)
    .addScaledVector(sf.z, lift);
}

const _softOut = [0.5, 0.2, -1];
const COS22 = Math.cos(22 * RAD);
const SIN22 = Math.sin(22 * RAD);

// Computes stage-space holding hand orientation from the phone's slab axes `(pX, pY, pZ)`
// matching `HAND_POSES.phone_hold` (`20_grasp_phone.png`) for either hand.
function phoneCradleHandQuat(hand, pX, pY, pZ, out) {
  if (hand === 0) {
    // Right hand: fingers wrap across back toward left edge (-pX), thumb on front (+pZ).
    _hX.copy(pX).multiplyScalar(SIN22).addScaledVector(pY, COS22).normalize();
    _hY.copy(pZ).negate().normalize();
    _hZ.copy(pX).multiplyScalar(-COS22).addScaledVector(pY, SIN22).normalize();
  } else {
    // Left hand (mirrored X in hand_mesh.js): fingers wrap across back toward right edge (+pX).
    _hX.copy(pX).multiplyScalar(SIN22).addScaledVector(pY, -COS22).normalize();
    _hY.copy(pZ).negate().normalize();
    _hZ.copy(pX).multiplyScalar(COS22).addScaledVector(pY, SIN22).normalize();
  }
  return handQuatFromAxes(_hX, _hY, _hZ, out);
}

// Computes stage-space hand orientation for two-handed thumb typing on left (1) or right (0) edge.
function twoHandEdgeQuat(hand, pX, pY, pZ, out) {
  const s = hand === 0 ? 1 : -1;
  // Fingers curl behind the phone back (-pZ) toward the midline (-s * pX); palm faces the phone
  // back/edge so the thumb lies naturally in front of the lower soft keyboard (+pZ).
  _hY.copy(pZ).multiplyScalar(-0.78).addScaledVector(pX, s * 0.62).normalize();
  _hZ.copy(pX).multiplyScalar(-s * 0.62).addScaledVector(pZ, -0.76).addScaledVector(pY, 0.16);
  _hZ.addScaledVector(_hY, -_hZ.dot(_hY)).normalize();
  _hX.crossVectors(_hY, _hZ).normalize();
  return handQuatFromAxes(_hX, _hY, _hZ, out);
}

// Builds a reading/texting phone pose in front of the figure's chest at viewing distance `viewDist`.
function evalViewingPhonePose(figure, base, viewDist, standing, outPos, outSlabQuat) {
  const s = figure.dims.scale;
  figureBasis(base, _fwd, _right);
  const headY = (base.root.y || 0) + (base.hips.dy || 0) + 0.68 * s;
  const dist = clamp(viewDist ?? 0.35 * s, 0.27, 0.43);
  // Hold slightly below chest height (~28 deg below eyes -> natural ~32-36 deg neck flexion).
  const drop = dist * (standing ? 0.56 : 0.48);
  const forward = dist * (standing ? 0.80 : 0.85);
  outPos.set(
    base.root.x + _fwd.x * forward,
    headY - drop,
    base.root.z + _fwd.z * forward,
  );
  // Screen normal (+pZ) points straight toward the viewer's head!
  _vA.set(base.root.x, headY, base.root.z);
  _pZ.subVectors(_vA, outPos).normalize();
  // Screen right (+pX) is horizontal to the figure's right.
  _pX.crossVectors(_up, _pZ).normalize();
  _pY.crossVectors(_pZ, _pX).normalize();
  _mBasis.makeBasis(_pX, _pY, _pZ);
  outSlabQuat.setFromRotationMatrix(_mBasis);
}

// Builds the phone-at-ear pose strictly clearing the figure's skull ellipsoid.
function evalEarPhonePose(phone, figure, pose, hand, outPos, outSlabQuat) {
  const info = phone.userData.info || {};
  const w = info.w ?? 0.0715;
  const d = info.d ?? 0.1496;
  const t = info.thickness ?? info.h ?? 0.0085;
  evalHeadEarFrame(figure, pose, hand, _earFrame);
  // Phone +pZ (screen/earpiece) faces inward toward the ear (-earNormal).
  // Phone -pY (ear -> mic) runs along `cheekDown` toward the mouth!
  _pZ.copy(_earFrame.earNormal).negate().normalize();
  _pY.copy(_earFrame.cheekDown).negate();
  _pY.addScaledVector(_pZ, -_pY.dot(_pZ)).normalize();
  _pX.crossVectors(_pY, _pZ).normalize();
  _mBasis.makeBasis(_pX, _pY, _pZ);
  outSlabQuat.setFromRotationMatrix(_mBasis);

  // Place `ear` anchor (at y = +d/2 - 0.0085, z = +t/2 in slab space) 8 mm outside the ear surface.
  const earY = d * 0.5 - 0.0085;
  outPos.copy(_earFrame.earPoint)
    .addScaledVector(_earFrame.earNormal, t * 0.5 + 0.008)
    .addScaledVector(_pY, -earY);

  // Guarantee ALL 8 corners of the phone body clear the skull ellipsoid by >= 5 mm.
  enforceSkullClearance(outPos, outSlabQuat, w * 0.5, d * 0.5, t * 0.5, _earFrame, 0.005);
}

// ── Phone & Desk Telephone Planner ───────────────────────────────────────────

/**
 * Plans a deterministic, seek-safe phone interaction on a handheld phone (`createHandheld`)
 * or desk telephone (`createDeskTelephone`).
 *
 * Options:
 * - `phone`: handheld phone or desk telephone from `devices.js`
 * - `mode`: `'scroll'` | `'text_one'` | `'text_two'` | `'call'` (auto `'call'` for desk telephone)
 * - `hand`: dominant hand `0` (right, default) or `1` (left)
 * - `text`: message string for `'text_one'` / `'text_two'`
 * - `wpm`: typing rate (default 30 for one-thumb, 38 for two-thumb; Palin 2019)
 * - `scrollCycles`: number of scroll strokes for `'scroll'` mode (default 4)
 * - `callHold`: seconds held at ear in `'call'` mode (default 2.4)
 * - `standing`: whether the figure is standing (adds subtle pinned-foot sway)
 * - `viewDistance`: viewing distance in metres (default ~0.35 * scale)
 */
export function planPhoneUse({
  phone,
  mode = null,
  hand = 0,
  text = DEFAULT_MSG,
  wpm = null,
  scrollCycles = 4,
  callHold = 2.4,
  standing = false,
  viewDistance = null,
  seed = 'phone',
} = {}) {
  if (!phone) throw new RangeError('planPhoneUse: phone is required');
  if (hand !== 0 && hand !== 1) throw new RangeError('planPhoneUse: hand must be 0 or 1');
  const isDeskPhone = Boolean(phone.userData?.anchors?.handset);
  const resolvedMode = mode || (isDeskPhone ? 'call' : 'text_two');
  if (!['scroll', 'text_one', 'text_two', 'call'].includes(resolvedMode)) {
    throw new RangeError(`planPhoneUse: unknown mode "${resolvedMode}"`);
  }
  if (isDeskPhone && resolvedMode !== 'call') {
    throw new RangeError('planPhoneUse: desk telephone supports mode "call"');
  }

  const info = phone.userData.info || {};
  const api = phone.userData.api || {};
  const isKeypad = Boolean(info.keyboard);
  const tapPressOne = createFingerPress(HAND_POSES.phone_hold, 0, { travel: 0.0045, down: 0.34, hold: 0.28, enslave: 0.2 });
  const tapPressTwo = createFingerPress(ACTIVITY_HAND_POSES.twoHandPhone, 0, { travel: 0.0045, down: 0.34, hold: 0.28, enslave: 0.2 });
  const minThumbDur = Math.max(tapPressOne.minimum('everyday'), tapPressTwo.minimum('everyday')) * 1.25;
  const strokeDur = Math.max(0.24, minThumbDur);

  const taps = [];
  const handTaps = [[], []];
  const scrolls = [];
  let duration = 4.0;
  let callTiming = null;

  if (resolvedMode === 'scroll') {
    // Realistic scroll cycle: ~0.95 s active thumb swipe + ~1.25 s reading dwell (activities.md 3a).
    let clock = 0.45;
    for (let i = 0; i < scrollCycles; i++) {
      const dur = 0.95 + 0.16 * hash01(`${seed}.sc`, i);
      const dist = 0.020 + 0.004 * hash01(`${seed}.sd`, i);
      scrolls.push({ tStart: clock, tEnd: clock + dur, duration: dur, span: dist, index: i });
      clock += dur + 1.15 + 0.55 * hash01(`${seed}.dw`, i);
    }
    duration = clock + 0.3;
  } else if (resolvedMode === 'text_one' || resolvedMode === 'text_two') {
    const two = resolvedMode === 'text_two';
    const rate = wpm ?? (two ? 38 : 30);
    const meanIki = 12 / rate; // ~0.316 s two-thumb, ~0.400 s one-thumb
    let clock = 0.30;
    const lastEnd = [0, 0];
    let prevH = -1;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i].toLowerCase();
      if (ch === '\n' || ch === '\r') continue;
      let h = hand;
      if (two) {
        if (ch === ' ') h = 0;
        else h = LEFT_SOFT.has(ch) ? 1 : 0;
      }
      const r1 = hash01(`${seed}.ti`, i);
      const r2 = hash01(`${seed}.ti2`, i);
      let iki = meanIki * Math.exp(0.24 * ((r1 + r2 - 1) * 1.4));
      if (two && h === prevH) iki *= 1.16;
      if (ch === ' ') iki *= 1.18;
      iki = clamp(iki, 0.18, 0.65);

      const dur = clamp(strokeDur * (0.95 + 0.16 * hash01(`${seed}.td`, i)), minThumbDur, 0.34);
      const tStart = Math.max(clock, lastEnd[h] + 0.03);
      let uKey = 0.5, vKey = 0.18, keyIdx = -1, kpRow = -1, kpCol = -1;
      if (isKeypad && typeof api.keyOf === 'function') {
        const digits = '1234567890';
        const dCh = digits[i % digits.length];
        const rc = api.keyOf(dCh);
        kpRow = rc[0]; kpCol = rc[1];
      } else if (typeof api.softKey === 'function') {
        try {
          api.softKey(ch, _softOut);
          uKey = _softOut[0]; vKey = _softOut[1]; keyIdx = _softOut[2];
        } catch {
          api.softKey(' ', _softOut);
          uKey = _softOut[0]; vKey = _softOut[1]; keyIdx = _softOut[2];
        }
      }
      const ev = {
        index: taps.length,
        char: ch,
        hand: h,
        uKey,
        vKey,
        keyIdx,
        kpRow,
        kpCol,
        tStart,
        tDown: tStart + dur * 0.34,
        tRelease: tStart + dur * 0.62,
        tEnd: tStart + dur,
        duration: dur,
      };
      taps.push(ev);
      handTaps[h].push(ev);
      lastEnd[h] = ev.tEnd;
      prevH = h;
      clock = tStart + iki;
    }
    duration = Math.max(lastEnd[0], lastEnd[1], clock) + 0.35;
  } else if (resolvedMode === 'call') {
    if (isDeskPhone) {
      // Desk telephone: reach (0.95 s) -> grip (0.20 s) -> lift to ear (1.20 s) -> hold -> return (1.20 s) -> release (0.95 s).
      const tReachEnd = 0.95;
      const tLiftStart = 1.15;
      const tAtEar = 2.35;
      const tLowerStart = tAtEar + Math.max(0.8, callHold);
      const tSeated = tLowerStart + 1.20;
      const tEnd = tSeated + 0.95;
      callTiming = { tReachEnd, tLiftStart, tAtEar, tLowerStart, tSeated, tEnd };
      duration = tEnd;
    } else {
      // Mobile phone: read pose (0.45 s) -> raise to ear (1.05 s) -> talk hold -> lower (1.05 s) -> read (0.40 s).
      const tLiftStart = 0.45;
      const tAtEar = 1.50;
      const tLowerStart = tAtEar + Math.max(0.8, callHold);
      const tLowerEnd = tLowerStart + 1.05;
      const tEnd = tLowerEnd + 0.40;
      callTiming = { tLiftStart, tAtEar, tLowerStart, tLowerEnd, tEnd };
      duration = tEnd;
    }
  }

  // Record initial resting handset transform on desk telephone so seek parity is bit-exact.
  let cradlePos = null;
  let cradleQuat = null;
  if (isDeskPhone) {
    const hs = phone.userData.anchors.handset;
    cradlePos = hs.position.clone();
    cradleQuat = hs.quaternion.clone();
  }

  const swipeCache = new WeakMap();
  const handsetFitCache = new WeakMap();
  const callTransition = planHandTransition(HAND_POSES.phone_hold, ACTIVITY_HAND_POSES.phoneCall, { duration: 0.95, tier: 'everyday' });

  return {
    phone,
    mode: resolvedMode,
    isDeskPhone,
    isKeypad,
    hand,
    standing,
    viewDistance,
    taps,
    handTaps,
    scrolls,
    callTiming,
    callTransition,
    tapPressOne,
    tapPressTwo,
    cradlePos,
    cradleQuat,
    swipeCache,
    handsetFitCache,
    driftOne: createGripDrift(HAND_POSES.phone_hold, { amplitude: 0.9, period: 3.6, seed: 41 }),
    driftCall: createGripDrift(ACTIVITY_HAND_POSES.phoneCall, { amplitude: 0.6, period: 3.8, seed: 47 }),
    shapeBufs: [createHandShapeBuffer(), createHandShapeBuffer()],
    driftBuf: createHandShapeBuffer(),
    duration,
    seed,
  };
}

function getSwipeForFigure(plan, figure) {
  let swipe = plan.swipeCache.get(figure);
  if (!swipe) {
    // Solve thumb swipe in canonical hand space (tangent to the phone face in `phone_hold`),
    // scaling smoothly with the figure via `rig.scale` so joint rates stay uniform across heights.
    swipe = createThumbSwipe(HAND_POSES.phone_hold, { span: 0.018, lift: 0.005 });
    plan.swipeCache.set(figure, swipe);
  }
  return swipe;
}

function getHandsetFit(plan, figure) {
  let entry = plan.handsetFitCache.get(figure);
  if (!entry) {
    const hs = plan.phone.userData.anchors.handset;
    const gripAnchor = anchorsOf(hs)?.grips?.[0];
    const fit = fitGrasp(gripAnchor, { figure });
    const reach = planHandTransition(HAND_POSES.relaxed, fit.shape, { duration: 0.95, tier: 'everyday', figure });
    const drift = createGripDrift(fit.shape, { amplitude: 0.8, period: 3.4, seed: 53 });
    entry = { fit, gripAnchor, reach, drift };
    plan.handsetFitCache.set(figure, entry);
  }
  return entry;
}

// Finds active tap in a per-hand tap list.
function activeTapAt(list, t) {
  for (let i = 0; i < list.length; i++) {
    const ev = list[i];
    if (t >= ev.tStart && t <= ev.tEnd) return ev;
    if (ev.tStart > t) break;
  }
  return null;
}

/**
 * Evaluates a frame-pure phone or desk-telephone pose at time `t` (seconds) along `plan`.
 */
export function posePhone(figure, base, {
  plan,
  t = 0,
  deskTopY = null,
  drive = true,
  gazeWeight = 0.92,
  out = null,
} = {}) {
  if (!plan) throw new RangeError('posePhone: plan from planPhoneUse is required');
  const pose = cloneBasePose(base, out);
  const stage = figure.root.parent;
  const s = figure.dims.scale;
  const tc = clamp(t, 0, plan.duration);
  const hand = plan.hand;
  const other = 1 - hand;
  const api = plan.phone.userData.api || {};
  const floor = deskElbowFloor(deskTopY, s);

  if (plan.standing) {
    _swayOpts.amp = 0.5;
    applyStandingSway(figure, pose, tc, _swayOpts);
  }
  applyDeskBreath(figure, pose, tc, _breathCall);

  // ── Desk telephone handset call ────────────────────────────────────────────
  if (plan.isDeskPhone) {
    const tel = plan.phone;
    const hs = tel.userData.anchors.handset;
    const { fit, gripAnchor, reach, drift } = getHandsetFit(plan, figure);
    const ct = plan.callTiming;

    // Head tilts naturally 7 deg toward the calling ear while handset is raised.
    const callW = minJerkWindow(tc, ct.tLiftStart, ct.tAtEar, ct.tLowerStart, ct.tSeated);
    const side = hand ? 1 : -1;
    pose.head.roll = (pose.head.roll || 0) + side * 0.11 * callW;
    pose.head.yaw = (pose.head.yaw || 0) - side * 0.05 * callW;
    // Gentle listening nods during hold.
    if (tc > ct.tAtEar && tc < ct.tLowerStart) {
      const talkU = (tc - ct.tAtEar) / Math.max(1e-6, ct.tLowerStart - ct.tAtEar);
      pose.head.pitch = (pose.head.pitch || 0) + 0.04 * Math.sin(talkU * Math.PI * 3) * smoothBell(talkU);
    }

    // Restore cradle rest transform first to query exact stage cradle pose.
    hs.position.copy(plan.cradlePos);
    hs.quaternion.copy(plan.cradleQuat);
    tel.updateWorldMatrix(true, true);
    hs.getWorldPosition(_vCradlePos);
    worldToStage(stage, _vCradlePos, _vCradlePos);
    hs.getWorldQuaternion(_qCradle);
    if (stage) {
      stage.getWorldQuaternion(_qHand2);
      _qCradle.premultiply(_qHand2.invert());
    }

    // Compute exact ear-target handset stage pose with zero skull penetration.
    // Handset local: -X is ear cap, +X is mic cap, -Y is cap opening (+Z of ear anchor after rotX(+HALF)).
    evalHeadEarFrame(figure, pose, hand, _earFrame);
    const hsLen = hs.userData.info?.length ?? 0.208;
    // Handset +X runs from ear toward mic (cheekDown); handset -Y faces the ear (-earNormal).
    _pX.copy(_earFrame.cheekDown).normalize();
    _pY.copy(_earFrame.earNormal).normalize(); // +Y points away from ear so cap openings (-Y) face ear!
    _pZ.crossVectors(_pX, _pY).normalize();
    _pY.crossVectors(_pZ, _pX).normalize();
    _mBasis.makeBasis(_pX, _pY, _pZ);
    _qEarHandset.setFromRotationMatrix(_mBasis);

    localOffsetInProp(hs, tel.userData.anchors.ear, _vA);
    _vA.applyQuaternion(_qEarHandset);
    _vEarPos.copy(_earFrame.earPoint)
      .addScaledVector(_earFrame.earNormal, 0.008)
      .sub(_vA);
    enforceSkullClearance(_vEarPos, _qEarHandset, hsLen * 0.5, 0.030, 0.028, _earFrame, 0.005);

    // Drive handset position & orientation along raise/hold/return path.
    let liftArc = 0;
    if (tc >= ct.tLiftStart && tc < ct.tAtEar) {
      const u = (tc - ct.tLiftStart) / Math.max(1e-9, ct.tAtEar - ct.tLiftStart);
      liftArc = smoothBell(u) * 0.06;
    } else if (tc > ct.tLowerStart && tc <= ct.tSeated) {
      const u = (tc - ct.tLowerStart) / Math.max(1e-9, ct.tSeated - ct.tLowerStart);
      liftArc = smoothBell(u) * 0.06;
    }
    _vPhonePos.lerpVectors(_vCradlePos, _vEarPos, callW);
    _vPhonePos.y += liftArc;
    _vPhonePos.addScaledVector(_earFrame.earNormal, liftArc * 0.5);
    _qPhone.slerpQuaternions(_qCradle, _qEarHandset, callW);

    if (drive) {
      if (callW > 1e-5) {
        setPropStageTransform(hs, stage, _vPhonePos, _qPhone);
        setPropHeld(hs, true);
      } else {
        hs.position.copy(plan.cradlePos);
        hs.quaternion.copy(plan.cradleQuat);
        hs.updateMatrix();
        hs.updateWorldMatrix(false, true);
        setPropHeld(hs, false);
      }
      if (typeof api.setHook === 'function') api.setHook(0.006 * (1 - clamp(callW * 4, 0, 1)));
      if (typeof api.followHandset === 'function') api.followHandset();
    }

    // Place hand: reach -> grip & carry -> release & return.
    // Pick the `placeGrasp` flip whose finger axis (+Z) aligns forward along the figure's reach
    // (evaluated at the cradle so flip choice is constant across the whole call!).
    const hState = pose.hands[hand];
    const basePos = base.hands[hand].pos;
    _vRestPos.set(basePos[0], basePos[1], basePos[2]);
    figureBasis(pose, _fwd, _right);
    // Test cradle orientation once using `_vPrev` to pick the natural forearm-aligned grip sign.
    const savedPos = _vA.copy(hs.position);
    const savedQuat = _qRest.copy(hs.quaternion);
    hs.position.copy(plan.cradlePos);
    hs.quaternion.copy(plan.cradleQuat);
    hs.updateMatrix();
    hs.updateWorldMatrix(true, true);
    _placeOpts.hand = hand;
    _placeOpts.flip = false;
    placeGrasp(hState, fit, gripAnchor, figure, _placeOpts);
    _qHand.set(hState.quat[0], hState.quat[1], hState.quat[2], hState.quat[3]);
    _vB.set(0, 0, 1).applyQuaternion(_qHand);
    const flipGrip = _vB.dot(_fwd) < 0;
    // Restore live handset transform and place the hand cleanly on it.
    hs.position.copy(savedPos);
    hs.quaternion.copy(savedQuat);
    hs.updateMatrix();
    hs.updateWorldMatrix(true, true);
    _placeOpts.flip = flipGrip;
    placeGrasp(hState, fit, gripAnchor, figure, _placeOpts);
    _vHandPos.set(hState.pos[0], hState.pos[1], hState.pos[2]);
    _qHand.set(hState.quat[0], hState.quat[1], hState.quat[2], hState.quat[3]);

    if (tc < ct.tReachEnd) {
      const u = clamp(tc / Math.max(1e-9, ct.tReachEnd), 0, 1);
      const k = minJerk(u);
      _vA.lerpVectors(_vRestPos, _vHandPos, k);
      _vA.y += smoothBell(u) * 0.032;
      setHandPos(hState, _vA.x, _vA.y, _vA.z);
      // Ramp orientation hold smoothly over the second half of reach so forearm twist stays gentle.
      hState.hold = minJerk(clamp((u - 0.15) / 0.85, 0, 1));
      if (isArticulated(figure)) {
        reach.sample(u * reach.duration, plan.shapeBufs[hand]);
        hState.shape = plan.shapeBufs[hand];
      } else {
        hState.shape = HAND_PRESETS.handle_grip;
      }
    } else if (tc <= ct.tSeated) {
      if (isArticulated(figure)) {
        drift.sample(tc, plan.shapeBufs[hand]);
        hState.shape = plan.shapeBufs[hand];
      } else {
        hState.shape = HAND_PRESETS.handle_grip;
      }
    } else {
      const u = clamp((tc - ct.tSeated) / Math.max(1e-9, ct.tEnd - ct.tSeated), 0, 1);
      const k = minJerk(u);
      _vA.lerpVectors(_vHandPos, _vRestPos, k);
      _vA.y += smoothBell(u) * 0.032;
      setHandPos(hState, _vA.x, _vA.y, _vA.z);
      hState.hold = 1 - minJerk(clamp(u / 0.85, 0, 1));
      if (isArticulated(figure)) {
        reach.sample((1 - u) * reach.duration, plan.shapeBufs[hand]);
        hState.shape = plan.shapeBufs[hand];
      } else {
        hState.shape = HAND_PRESETS.relaxed;
      }
    }
    const reachEng = tc < ct.tReachEnd
      ? minJerk(clamp(tc / ct.tReachEnd, 0, 1))
      : tc > ct.tSeated
        ? 1 - minJerk(clamp((tc - ct.tSeated) / (ct.tEnd - ct.tSeated), 0, 1))
        : 1;
    // Let the elbow travel smoothly on its natural IK path without a hard vertical floor clamp
    // (a hard floor creates a C0 corner as the elbow lifts off the desk toward the ear).
    hState.floor = null;
    const baseSw = base.hands[hand].swivel ?? -0.45;
    hState.swivel = lerp(lerp(baseSw, -0.32, reachEng), 0.0, callW);
    hState.elbowCarry = callW * 0.35;
    applyReachLean(figure, pose, hand, _vHandPos, reachEng * (1 - callW), 0.22);

    pose.activity = pose._actBuf || (pose._actBuf = { kind: 'phone', mode: 'call', callWeight: 0, typedCount: 0, scroll: 0 });
    pose.activity.kind = 'phone';
    pose.activity.mode = 'call';
    pose.activity.callWeight = callW;
    return pose;
  }

  // ── Handheld smartphone / keypad phone ─────────────────────────────────────
  const phone = plan.phone;
  const info = phone.userData.info || {};
  const phoneW = info.w ?? 0.0715;
  const phoneD = info.d ?? 0.1496;
  const phoneT = info.thickness ?? info.h ?? 0.0085;
  const slabNode = phone.userData.anchors.slab;

  evalViewingPhonePose(figure, pose, plan.viewDistance, plan.standing, _vReadPos, _qReadSlab);

  let callW = 0;
  if (plan.mode === 'call') {
    const ct = plan.callTiming;
    callW = minJerkWindow(tc, ct.tLiftStart, ct.tAtEar, ct.tLowerStart, ct.tLowerEnd);
    const side = hand ? 1 : -1;
    pose.head.roll = (pose.head.roll || 0) + side * 0.12 * callW;
    pose.head.yaw = (pose.head.yaw || 0) - side * 0.06 * callW;
    if (tc > ct.tAtEar && tc < ct.tLowerStart) {
      const talkU = (tc - ct.tAtEar) / Math.max(1e-6, ct.tLowerStart - ct.tAtEar);
      pose.head.pitch = (pose.head.pitch || 0) + 0.035 * Math.sin(talkU * Math.PI * 3) * smoothBell(talkU);
    }
    evalEarPhonePose(phone, figure, pose, hand, _vEarPos, _qEarSlab);
    _vPhonePos.lerpVectors(_vReadPos, _vEarPos, callW);
    // Gentle outward arc during raise/lower so phone never brushes shoulder or chin.
    const arc = (tc >= ct.tLiftStart && tc < ct.tAtEar)
      ? smoothBell((tc - ct.tLiftStart) / Math.max(1e-9, ct.tAtEar - ct.tLiftStart))
      : (tc > ct.tLowerStart && tc <= ct.tLowerEnd)
        ? smoothBell((tc - ct.tLowerStart) / Math.max(1e-9, ct.tLowerEnd - ct.tLowerStart))
        : 0;
    _vPhonePos.addScaledVector(_earFrame.earNormal, arc * 0.04);
    _qSlab.slerpQuaternions(_qReadSlab, _qEarSlab, callW);
  } else {
    _vPhonePos.copy(_vReadPos);
    _qSlab.copy(_qReadSlab);
  }

  // Convert slab orientation back to phone root orientation (`slab.rotation.x = -HALF_PI`).
  _qPhone.copy(_qSlab).multiply(_qHalfX);
  if (drive) {
    alignPropAnchor(phone, slabNode, stage, _vPhonePos, _qPhone);
    setPropHeld(phone, true);
  }

  // Extract phone slab unit axes in stage space from `_qSlab`.
  _pX.set(1, 0, 0).applyQuaternion(_qSlab).normalize();
  _pY.set(0, 1, 0).applyQuaternion(_qSlab).normalize();
  _pZ.set(0, 0, 1).applyQuaternion(_qSlab).normalize();

  let scrollMetres = 0;
  let typedCount = 0;
  let highlight = -1;

  if (plan.mode === 'scroll' || plan.mode === 'text_one' || plan.mode === 'call') {
    const hState = pose.hands[hand];
    phoneCradleHandQuat(hand, _pX, _pY, _pZ, _qHand);
    // Align hand contact onto the phone slab centre; during a call shift slightly behind the back
    // face and lower on the body so fingers cradle the back & rails with zero cheek/ear clipping.
    _vHandPos.copy(_vPhonePos)
      .addScaledVector(_pZ, -(0.0006 + 0.008 * s * callW))
      .addScaledVector(_pY, -0.012 * callW);
    setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z);
    setHandQuat(hState, _qHand, 1);
    hState.floor = floor;
    hState.swivel = lerp(-0.48, -0.62, callW);
    hState.elbowCarry = callW * 0.50;

    if (plan.mode === 'scroll') {
      if (drive && typeof api.setContent === 'function') api.setContent('list');
      const swipe = getSwipeForFigure(plan, figure);
      let activeSwipe = null;
      for (let i = 0; i < plan.scrolls.length; i++) {
        const sc = plan.scrolls[i];
        if (tc >= sc.tEnd) {
          scrollMetres += sc.span;
        } else if (tc >= sc.tStart) {
          activeSwipe = sc;
          const u = (tc - sc.tStart) / sc.duration;
          // Scroll advances strictly during the contact half-cycle (u in [0, 0.5]).
          scrollMetres += sc.span * minJerk(clamp(u / 0.5, 0, 1));
          break;
        }
      }
      if (isArticulated(figure)) {
        // Rest cleanly at `swipe.sample(0)` between swipes (zero velocity at u = 0 and u = 1)
        // with subtle grip-drift layered on the non-thumb digits so there is zero thumb step!
        const u = activeSwipe ? clamp((tc - activeSwipe.tStart) / activeSwipe.duration, 0, 1) : 0;
        swipe.sample(u, plan.shapeBufs[hand]);
        plan.driftOne.sample(tc, plan.driftBuf);
        const dst = plan.shapeBufs[hand].joints;
        const dr = plan.driftBuf.joints;
        const baseJ = HAND_POSES.phone_hold.joints;
        for (let j = 4; j < dst.length; j++) dst[j] += (dr[j] - baseJ[j]) * 0.8;
        hState.shape = plan.shapeBufs[hand];
      } else {
        hState.shape = HAND_PRESETS.cup_cradle;
      }
      if (drive && typeof api.setScroll === 'function') api.setScroll(scrollMetres);
    } else if (plan.mode === 'text_one') {
      if (drive && !plan.isKeypad && typeof api.setContent === 'function') api.setContent('message');
      if (drive && plan.isKeypad && typeof api.releaseKeys === 'function') api.releaseKeys();
      const ev = activeTapAt(plan.handTaps[hand], tc);
      for (let i = 0; i < plan.taps.length; i++) {
        if (tc >= plan.taps[i].tDown) typedCount = i + 1;
        else break;
      }
      if (isArticulated(figure)) {
        if (ev) {
          const u = clamp((tc - ev.tStart) / ev.duration, 0, 1);
          plan.tapPressOne.sample(u, plan.shapeBufs[hand]);
          const depth = plan.tapPressOne.depth(u);
          // Subtle lateral thumb aim toward the target key column (well inside thumbBaseRate).
          const aim = (ev.uKey - 0.5) * 0.14 * depth;
          plan.shapeBufs[hand].joints[0] += aim;
          if (depth > 0.55) {
            highlight = ev.keyIdx;
            if (drive && plan.isKeypad && ev.kpRow >= 0) api.pressKey(ev.kpRow, ev.kpCol, (info.keyboard?.travel ?? 0.0006) * depth);
          }
        } else {
          plan.driftOne.sample(tc, plan.shapeBufs[hand]);
        }
        hState.shape = plan.shapeBufs[hand];
      } else {
        hState.shape = HAND_PRESETS.cup_cradle;
      }
      if (drive) {
        if (typeof api.setTyped === 'function') api.setTyped(typedCount);
        if (typeof api.setHighlight === 'function') api.setHighlight(highlight);
        if (typeof api.setTime === 'function') api.setTime(tc);
      }
    } else {
      // Mobile call: smoothly open thumb & fingertips onto the side rails (`phoneCall`) as the
      // phone rises to the ear so zero hand skin ever protrudes past the front glass into the skull.
      if (isArticulated(figure)) {
        const ct = plan.callTiming;
        let shapeU = callW;
        if (tc >= ct.tLiftStart && tc <= ct.tAtEar) {
          shapeU = clamp((tc - ct.tLiftStart) / Math.max(1e-9, ct.tAtEar - ct.tLiftStart), 0, 1);
        } else if (tc >= ct.tLowerStart && tc <= ct.tLowerEnd) {
          shapeU = 1 - clamp((tc - ct.tLowerStart) / Math.max(1e-9, ct.tLowerEnd - ct.tLowerStart), 0, 1);
        }
        plan.callTransition.sample(shapeU * plan.callTransition.duration, plan.shapeBufs[hand]);
        hState.shape = plan.shapeBufs[hand];
      } else {
        hState.shape = HAND_PRESETS.cup_cradle;
      }
    }

    // Free hand stays relaxed at rest (from `base`).
    pose.hands[other].floor = floor;
  } else {
    // Two-handed thumb texting (`mode: 'text_two'`).
    if (drive && !plan.isKeypad && typeof api.setContent === 'function') api.setContent('message');
    if (drive && plan.isKeypad && typeof api.releaseKeys === 'function') api.releaseKeys();
    for (let i = 0; i < plan.taps.length; i++) {
      if (tc >= plan.taps[i].tDown) typedCount = i + 1;
      else break;
    }

    for (let h = 0; h < 2; h++) {
      const hState = pose.hands[h];
      const side = h === 0 ? 1 : -1; // right edge = +pX, left edge = -pX
      twoHandEdgeQuat(h, _pX, _pY, _pZ, _qHand);
      // Cradle the lower-left and lower-right edges behind the phone back so both thumbs sit
      // squarely over the lower soft QWERTY keyboard zone.
      _vHandPos.copy(_vPhonePos)
        .addScaledVector(_pX, side * (phoneW * 0.5 + 0.011 * s))
        .addScaledVector(_pY, -phoneD * 0.34)
        .addScaledVector(_pZ, -(phoneT * 0.5 + 0.011 * s));
      setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z);
      setHandQuat(hState, _qHand, 1);
      hState.floor = floor;
      hState.swivel = -0.50;
      hState.roll = 0;

      const ev = activeTapAt(plan.handTaps[h], tc);
      if (isArticulated(figure)) {
        if (ev) {
          const u = clamp((tc - ev.tStart) / ev.duration, 0, 1);
          plan.tapPressTwo.sample(u, plan.shapeBufs[h]);
          const depth = plan.tapPressTwo.depth(u);
          // Gentle thumb swing inward toward the key column, capped safely inside thumbBaseRate.
          const reachU = clamp(h === 0 ? 1 - ev.uKey : ev.uKey, 0, 0.65);
          plan.shapeBufs[h].joints[0] += (reachU - 0.25) * 0.16 * depth;
          plan.shapeBufs[h].joints[1] += (ev.vKey - 0.18) * 0.18 * depth;
          if (depth > 0.55) {
            highlight = ev.keyIdx;
            if (drive && plan.isKeypad && ev.kpRow >= 0) api.pressKey(ev.kpRow, ev.kpCol, (info.keyboard?.travel ?? 0.0006) * depth);
          }
          hState.shape = plan.shapeBufs[h];
        } else {
          hState.shape = ACTIVITY_HAND_POSES.twoHandPhone;
        }
      } else {
        hState.shape = HAND_PRESETS.book_hold;
      }
    }

    if (drive) {
      if (typeof api.setTyped === 'function') api.setTyped(typedCount);
      if (typeof api.setHighlight === 'function') api.setHighlight(highlight);
      if (typeof api.setTime === 'function') api.setTime(tc);
    }
  }

  // Screen-gaze alignment (neck flexed ~30-36 deg when looking at phone, easing out during call).
  const screenGazeW = gazeWeight * (1 - callW);
  if (screenGazeW > 1e-4) {
    _vGaze.copy(_vPhonePos);
    _gazeOpts.weight = screenGazeW;
    _gazeOpts.maxYaw = 0.42;
    _gazeOpts.maxPitch = 0.66;
    _gazeOpts.thoraxShare = 0.15;
    applyGazeToward(figure, pose, _vGaze, _gazeOpts);
  }

  pose.activity = pose._actBuf || (pose._actBuf = { kind: 'phone', mode: plan.mode, callWeight: 0, typedCount: 0, scroll: 0, highlight: -1 });
  pose.activity.kind = 'phone';
  pose.activity.mode = plan.mode;
  pose.activity.callWeight = callW;
  pose.activity.typedCount = typedCount;
  pose.activity.scroll = scrollMetres;
  pose.activity.highlight = highlight;
  return pose;
}

export function applyPhone(figure, base, opts) {
  return figure.applyPose(posePhone(figure, base, opts));
}

// ── Tablet Tap & Swipe Controller ────────────────────────────────────────────

/**
 * Plans a deterministic sequence of taps and scroll swipes on a catalog tablet (`createHandheld`
 * with `tablet_2010` / `tablet_2025`, or any object with a `screen` contract anchor).
 */
export function planTabletUse({
  tablet,
  hand = 0,
  held = false,
  standing = false,
  actions = null,
  seed = 'tablet',
} = {}) {
  if (!tablet) throw new RangeError('planTabletUse: tablet is required');
  if (hand !== 0 && hand !== 1) throw new RangeError('planTabletUse: hand must be 0 or 1');
  const screenAnchor = anchorsOf(tablet)?.screen;
  if (!screenAnchor) throw new RangeError('planTabletUse: tablet must expose a screen contract anchor');

  const specs = actions || [
    { kind: 'tap', u: 0.36, v: 0.64 },
    { kind: 'tap', u: 0.62, v: 0.52 },
    { kind: 'swipe', from: [0.52, 0.30], to: [0.52, 0.66] },
    { kind: 'tap', u: 0.48, v: 0.44 },
    { kind: 'swipe', from: [0.50, 0.32], to: [0.50, 0.68] },
  ];

  const timeline = [];
  let clock = 0.45;
  for (let i = 0; i < specs.length; i++) {
    const a = specs[i];
    if (a.kind === 'swipe') {
      const dur = a.duration ?? (0.52 + 0.08 * hash01(`${seed}.sw`, i));
      const settle = 0.36;
      timeline.push({
        kind: 'swipe',
        from: a.from || [0.5, 0.32],
        to: a.to || [0.5, 0.66],
        tMoveEnd: clock,
        tTouch: clock + 0.18,
        tLift: clock + 0.18 + dur,
        tEnd: clock + 0.18 + dur + 0.18,
        distance: Math.hypot((a.to[0] - a.from[0]) * screenAnchor.width, (a.to[1] - a.from[1]) * screenAnchor.height),
      });
      clock += 0.36 + dur + settle;
    } else {
      const dwell = a.dwell ?? 0.10; // ~100 ms touch tap contact (Hafez 2026: 85 ms mean).
      const dip = 0.16;
      timeline.push({
        kind: 'tap',
        u: a.u ?? 0.5,
        v: a.v ?? 0.5,
        row: a.row ?? (i % 6),
        tTouch: clock + dip,
        tLift: clock + dip + dwell,
        tStart: clock,
        tEnd: clock + 2 * dip + dwell,
      });
      clock += 2 * dip + dwell + 0.48 + 0.22 * hash01(`${seed}.tp`, i);
    }
  }

  const gripCache = new WeakMap();
  return {
    tablet,
    screenAnchor,
    hand,
    held,
    standing,
    timeline,
    duration: clock + 0.35,
    gripCache,
    shapeBuf: createHandShapeBuffer(),
    seed,
  };
}

function getTabletHoldFit(plan, figure) {
  let fit = plan.gripCache.get(figure);
  if (!fit) {
    const t = plan.tablet.userData.info?.thickness ?? plan.tablet.userData.info?.h ?? 0.010;
    fit = fitPinchGrasp({ style: 'book', thickness: clamp(t, 0.005, 0.025), size: [0.10, 0.14], offset: 0.032, edge: true, figure });
    plan.gripCache.set(figure, fit);
  }
  return fit;
}

/**
 * Evaluates a frame-pure tablet tapping and swiping pose at time `t` (seconds).
 */
export function poseTablet(figure, base, {
  plan,
  t = 0,
  deskTopY = null,
  drive = true,
  gazeWeight = 0.9,
  out = null,
} = {}) {
  if (!plan) throw new RangeError('poseTablet: plan from planTabletUse is required');
  const pose = cloneBasePose(base, out);
  const stage = figure.root.parent;
  const s = figure.dims.scale;
  const tc = clamp(t, 0, plan.duration);
  const hand = plan.hand;
  const other = 1 - hand;
  const api = plan.tablet.userData.api || {};
  const floor = deskElbowFloor(deskTopY, s);

  if (plan.standing) {
    _swayOpts.amp = 0.45;
    applyStandingSway(figure, pose, tc, _swayOpts);
  }
  applyDeskBreath(figure, pose, tc, plan.held ? _breathCall : _breathDesk);

  // If held, place the tablet in front of the torso and cradle its opposite edge with `other`.
  if (plan.held) {
    evalViewingPhonePose(figure, pose, 0.40 * s, plan.standing, _vPhonePos, _qSlab);
    _qPhone.copy(_qSlab).multiply(_qHalfX);
    if (drive) {
      alignPropAnchor(plan.tablet, plan.tablet.userData.anchors.slab, stage, _vPhonePos, _qPhone);
      setPropHeld(plan.tablet, true);
    }
    const grips = anchorsOf(plan.tablet)?.grips;
    let edgeAnchor = null;
    if (grips) {
      const want = other === 1 ? 'left' : 'right';
      for (let i = 0; i < grips.length; i++) if (grips[i].name === want) { edgeAnchor = grips[i]; break; }
      if (!edgeAnchor) edgeAnchor = grips[1];
    }
    if (edgeAnchor) {
      plan.tablet.updateWorldMatrix(true, true);
      const fit = getTabletHoldFit(plan, figure);
      _placeOpts.hand = other;
      _placeOpts.flip = false;
      placeGrasp(pose.hands[other], fit, edgeAnchor, figure, _placeOpts);
      pose.hands[other].floor = floor;
      pose.hands[other].swivel = -0.52;
      if (!isArticulated(figure)) pose.hands[other].shape = HAND_PRESETS.book_hold;
    }
  }

  // Read live tablet screen frame directly from contract anchor.
  anchorStageFrame(plan.screenAnchor, stage, _screenFrame);
  const { x: sX, y: sY, z: sZ } = _screenFrame;
  const sw = plan.screenAnchor.width;
  const sh = plan.screenAnchor.height;

  // Determine current `(u, v)` and hover height `lift` of the pointing index fingertip.
  const hoverH = 0.022;
  const contactH = 0.0005; // Exact glass contact with zero penetration!
  let curU = 0.55;
  let curV = 0.45;
  let lift = hoverH;
  let scrollTotal = 0;
  let highlight = -1;
  let phase = 'hover';

  const list = plan.timeline;
  let handled = false;
  for (let i = 0; i < list.length; i++) {
    const ev = list[i];
    const evStart = ev.kind === 'swipe' ? ev.tMoveEnd : ev.tStart;
    if (tc >= ev.tEnd) {
      if (ev.kind === 'swipe') scrollTotal += ev.distance;
      continue;
    }
    if (tc < evStart) {
      const prev = i > 0 ? list[i - 1] : null;
      const fromPt = prev ? tabEndUV(prev) : _defaultTabUV;
      const fx = fromPt ? fromPt[0] : prev.u;
      const fy = fromPt ? fromPt[1] : prev.v;
      const toPt = tabStartUV(ev);
      const tx = toPt ? toPt[0] : ev.u;
      const ty = toPt ? toPt[1] : ev.v;
      const t0 = prev ? prev.tEnd : 0;
      const u = clamp((tc - t0) / Math.max(1e-6, evStart - t0), 0, 1);
      const k = minJerk(u);
      curU = lerp(fx, tx, k);
      curV = lerp(fy, ty, k);
      lift = hoverH + smoothBell(u) * 0.012;
      phase = 'travel';
      handled = true;
      break;
    }
    if (ev.kind === 'tap') {
      curU = ev.u;
      curV = ev.v;
      const downW = minJerkWindow(tc, ev.tStart, ev.tTouch, ev.tLift, ev.tEnd);
      lift = lerp(hoverH, contactH, downW);
      if (downW > 0.7) highlight = ev.row;
      phase = downW > 0.7 ? 'tap_contact' : 'tap';
      handled = true;
      break;
    } else {
      // Swipe: lower onto `from` -> glide smoothly on glass to `to` -> lift off.
      const touchW = minJerkWindow(tc, ev.tMoveEnd, ev.tTouch, ev.tLift, ev.tEnd);
      lift = lerp(hoverH, contactH, touchW);
      const slideU = minJerk(clamp((tc - ev.tTouch) / Math.max(1e-6, ev.tLift - ev.tTouch), 0, 1));
      curU = lerp(ev.from[0], ev.to[0], slideU);
      curV = lerp(ev.from[1], ev.to[1], slideU);
      scrollTotal += ev.distance * slideU;
      phase = touchW > 0.7 ? 'swipe_contact' : 'swipe';
      handled = true;
      break;
    }
  }
  if (!handled && list.length > 0) {
    const last = list[list.length - 1];
    const lp = tabEndUV(last);
    curU = lp ? lp[0] : last.u;
    curV = lp ? lp[1] : last.v;
    lift = hoverH;
  }

  screenToStageAt(_screenFrame, sw, sh, curU, curV, lift, _vHandPos);

  // Orient pointing hand pitched ~30 deg above the screen plane so ONLY the index tip meets
  // the glass while the curled middle/ring/little fingers and thumb stay >= 25 mm clear!
  const sideSign = hand === 0 ? 1 : -1;
  _hZ.copy(sY).multiplyScalar(0.76).addScaledVector(sX, -sideSign * 0.36).addScaledVector(sZ, -0.54).normalize();
  _hY.copy(sZ).addScaledVector(_hZ, -sZ.dot(_hZ)).normalize();
  _hX.crossVectors(_hY, _hZ).normalize();
  handQuatFromAxes(_hX, _hY, _hZ, _qHand);

  const actH = pose.hands[hand];
  setHandPos(actH, _vHandPos.x, _vHandPos.y, _vHandPos.z);
  setHandQuat(actH, _qHand, 1);
  actH.floor = floor;
  actH.swivel = -0.50;
  actH.roll = 0;
  actH.shape = isArticulated(figure) ? ACTIVITY_HAND_POSES.tabletPoint : HAND_PRESETS.writing_pinch;

  if (drive) {
    if (typeof api.setContent === 'function') api.setContent('list');
    if (typeof api.setScroll === 'function') api.setScroll(scrollTotal);
    if (typeof api.setHighlight === 'function') api.setHighlight(highlight);
  }

  pose.spine.pitch = (pose.spine.pitch || 0) + (plan.held ? 0.04 : 0.12);
  applyReachLean(figure, pose, hand, _vHandPos, 1, 0.24);
  _gazeOpts.weight = gazeWeight;
  _gazeOpts.maxYaw = 0.45;
  _gazeOpts.maxPitch = 0.64;
  _gazeOpts.thoraxShare = 0.16;
  applyGazeToward(figure, pose, _vHandPos, _gazeOpts);

  pose.activity = pose._actBuf || (pose._actBuf = { kind: 'tablet', phase, u: curU, v: curV, lift, scroll: scrollTotal, highlight });
  pose.activity.kind = 'tablet';
  pose.activity.phase = phase;
  pose.activity.u = curU;
  pose.activity.v = curV;
  pose.activity.lift = lift;
  pose.activity.scroll = scrollTotal;
  pose.activity.highlight = highlight;
  return pose;
}

export function applyTablet(figure, base, opts) {
  return figure.applyPose(poseTablet(figure, base, opts));
}

export const PHONE_ACTIVITY_CATALOG = Object.freeze({
  planPhoneUse,
  posePhone,
  applyPhone,
  planTabletUse,
  poseTablet,
  applyTablet,
});
