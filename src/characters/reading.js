/**
 * NEngine Reading Choreography Controller
 *
 * Drives seated (desk-rested or handheld) and standing (handheld) reading across the full
 * written-media catalog:
 * - Books, codices, paperbacks, bound/coil notebooks, and sheaves (`createCodex`,
 *   `createCoilNotebook`, `createSheaf`): two-handed cover hold or desk-rested margin hold,
 *   subtle Proudlock-calibrated line-by-line head/gaze scanning, and the full 5-stage page turn
 *   (reach -> separate -> stiffness-scaled conical sweep following `getLeafCornerWorld(u)` ->
 *   smooth -> return).
 * - Horizontal scrolls (`createScroll`: `papyrus_roll`, `parchment_scroll`): two-handed live
 *   roll grips tracking both `rollLeft`/`rollRight` positions and changing `rollRadius` as
 *   `setScroll(start, span)` unrolls and rolls columns smoothly while preserving sheet length.
 * - Broadsheet newspaper (`createNewspaper`): two-handed abducted outer-edge hold tracking the
 *   moving spread edges through `setUnfold(u)` with wide-sheet head scanning.
 */

import * as T from '../core/three.js';
import { clamp, hash01, lerp } from '../core/math.js';
import { anchorsOf } from '../library/anchors.js';
import { HAND_PRESETS } from './figures.js';
import { HAND_POSES } from './hand_poses.js';
import { fitPinchGrasp, placeGrasp } from './hand_grasp.js';
import { createGripDrift, planHandTransition } from './hand_motion.js';
import { createHandShapeBuffer } from './hand_model.js';
import {
  PI,
  HALF_PI,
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
  nodeStageFrame,
  setPropStageTransform,
  handQuatFromAxes,
  handQuatFromDorsalAndFingers,
  applyGazeToward,
  applyReachLean,
  applyDeskBreath,
  applyStandingSway,
  figureBasis,
} from './activity_kit.js';

// Reusable scratch objects (zero per-call heap allocations in hot loops).
const _fwd = new T.Vector3();
const _right = new T.Vector3();
const _up = new T.Vector3(0, 1, 0);
const _bX = new T.Vector3();
const _bY = new T.Vector3();
const _bZ = new T.Vector3();
const _hX = new T.Vector3();
const _hY = new T.Vector3();
const _hZ = new T.Vector3();
const _vBookPos = new T.Vector3();
const _vHead = new T.Vector3();
const _vL = new T.Vector3();
const _vR = new T.Vector3();
const _vCorner = new T.Vector3();
const _vCorner0 = new T.Vector3();
const _vCorner1 = new T.Vector3();
const _vSmooth0 = new T.Vector3();
const _vSmooth1 = new T.Vector3();
const _vGaze = new T.Vector3();
const _vA = new T.Vector3();
const _vB = new T.Vector3();
const _qBook = new T.Quaternion();
const _qL = new T.Quaternion();
const _qR = new T.Quaternion();
const _qTurn = new T.Quaternion();
const _qSmooth = new T.Quaternion();
const _qBlend = new T.Quaternion();
const _mBasis = new T.Matrix4();
const _pfRight = createStageFrame();
const _pfLeft = createStageFrame();
const _rfLeft = createStageFrame();
const _rfRight = createStageFrame();
const _mInvTmp = new T.Matrix4();
const _scanUV = [0, 0];
const _swayOpts = { amp: 0.55 };
const _breathDesk = { rateHz: 0.18, wristLock: true };
const _breathHeld = { rateHz: 0.18, wristLock: false };
const _gazeOpts = { weight: 0.9, maxYaw: 0.36, maxPitch: 0.62, thoraxShare: 0.14 };

const CORNER_LUT_N = 64;

function buildCornerLUT(media, openAngle, isHeld) {
  const api = media?.userData?.api;
  const node = media?.userData?.anchors?.turningLeaf;
  if (!api || typeof api.getLeafCornerWorld !== 'function' || !node) return null;
  if (typeof api.setHeld === 'function') api.setHeld(isHeld ? 1 : 0);
  if (typeof api.setOpen === 'function') api.setOpen(openAngle);
  media.updateWorldMatrix(true, true);
  _mInvTmp.copy(node.matrixWorld).invert();
  const lut = new Float64Array((CORNER_LUT_N + 1) * 3);
  for (let i = 0; i <= CORNER_LUT_N; i++) {
    api.getLeafCornerWorld(i / CORNER_LUT_N, _vA);
    _vA.applyMatrix4(_mInvTmp);
    lut[i * 3] = _vA.x;
    lut[i * 3 + 1] = _vA.y;
    lut[i * 3 + 2] = _vA.z;
  }
  return lut;
}

function queryLeafCornerStage(plan, stage, pf, pageW, pageH, u, outV) {
  const lut = plan.cornerLUT;
  const node = plan.media.userData.anchors?.turningLeaf;
  if (lut && node) {
    const x = clamp(u, 0, 1) * CORNER_LUT_N;
    const i = Math.min(CORNER_LUT_N - 1, Math.floor(x));
    const f = x - i;
    const o0 = i * 3;
    const o1 = o0 + 3;
    outV.set(
      lerp(lut[o0], lut[o1], f),
      lerp(lut[o0 + 1], lut[o1 + 1], f),
      lerp(lut[o0 + 2], lut[o1 + 2], f),
    );
    node.updateWorldMatrix(true, false);
    outV.applyMatrix4(node.matrixWorld);
    return worldToStage(stage, outV, outV);
  }
  const a = u * PI;
  return outV.copy(pf.origin)
    .addScaledVector(pf.x, Math.cos(a) * pageW * 0.9)
    .addScaledVector(pf.y, Math.sin(a) * pageW * 0.55 + 0.004)
    .addScaledVector(pf.z, pageH * 0.36);
}

function detectReadingKind(media) {
  const api = media?.userData?.api || {};
  const anchors = media?.userData?.anchors || {};
  if (typeof api.setScroll === 'function' && anchors.rollLeft && anchors.rollRight) return 'scroll';
  if (typeof api.setUnfold === 'function') return 'newspaper';
  if (typeof api.setPageTurn === 'function' || typeof api.setReading === 'function') return 'book';
  throw new RangeError('planReading: media must be a book/codex/notebook/sheaf, scroll, or newspaper');
}

// Computes the held stage pose for a book, scroll, or newspaper facing the reader's eyes.
function evalHeldMediaPose(figure, base, viewDist, standing, tiltBoost, outPos, outQuat) {
  const s = figure.dims.scale;
  figureBasis(base, _fwd, _right);
  const headY = (base.root.y || 0) + (base.hips.dy || 0) + 0.68 * s;
  const dist = clamp(viewDist ?? 0.40 * s, 0.30, 0.56);
  const drop = dist * (standing ? 0.54 : 0.46);
  const forward = dist * (standing ? 0.82 : 0.86);
  outPos.set(
    base.root.x + _fwd.x * forward,
    headY - drop,
    base.root.z + _fwd.z * forward,
  );
  // Media local +X = reader's right, +Y = normal facing reader's eyes, +Z = foot of page.
  _vHead.set(base.root.x, headY + tiltBoost * s, base.root.z);
  _bY.subVectors(_vHead, outPos).normalize();
  _bX.copy(_right);
  _bZ.crossVectors(_bX, _bY).normalize();
  _bY.crossVectors(_bZ, _bX).normalize();
  _mBasis.makeBasis(_bX, _bY, _bZ);
  outQuat.setFromRotationMatrix(_mBasis);
}

/**
 * Plans a deterministic, seek-safe reading choreography on any written-media catalog item.
 *
 * Options:
 * - `media`: codex, paperback, coil notebook, sheaf, scroll, or broadsheet newspaper
 * - `held`: `true` for two-handed held reading, `false` for desk-rested reading (defaults to
 *           `true` when `standing`, otherwise `false`)
 * - `standing`: `true` for standing posture (adds pinned-foot subtle sway)
 * - `turnHand`: hand that turns pages (`0` right default, or `1` left)
 * - `startLeaf`: initial leaf index for books (defaults to current `info.book.leaf` or 24)
 * - `turns`: number of page turns to schedule for books (default `2`)
 * - `readInterval`: seconds spent reading each spread before turning (default `2.6`)
 * - `openAngle`: book open angle in radians (defaults to flat on desk or ~2.35 rad when held)
 * - `scrollSpan`: open sheet width in metres for scrolls (default `0.26`)
 * - `scrollAdvance`: metres of scroll unrolled per column advance (default `0.18`)
 * - `scrollSteps`: number of scroll advances (default `2`)
 * - `unfoldFrom` / `unfoldTo`: newspaper unfold range in `[0, 2]` (default `1.0 -> 1.85`)
 * - `viewDistance`: held viewing distance in metres (auto-read from `info.use.viewingDistance`)
 */
export function planReading({
  media,
  held = null,
  standing = false,
  turnHand = 0,
  startLeaf = null,
  turns = 2,
  readInterval = 2.6,
  openAngle = null,
  scrollStart = 0.65,
  scrollSpan = 0.26,
  scrollAdvance = 0.18,
  scrollSteps = 2,
  unfoldFrom = 1.0,
  unfoldTo = 1.85,
  viewDistance = null,
  seed = 'read',
} = {}) {
  if (!media) throw new RangeError('planReading: media is required');
  if (turnHand !== 0 && turnHand !== 1) throw new RangeError('planReading: turnHand must be 0 or 1');

  const kind = detectReadingKind(media);
  const info = media.userData.info || {};
  const isHeld = held ?? (standing || kind === 'newspaper');
  const maxOpen = info.maxOpen ?? PI;
  const resolvedOpen = openAngle != null
    ? clamp(openAngle, 0.6, maxOpen)
    : isHeld
      ? Math.min(maxOpen, 2.35)
      : Math.min(maxOpen, PI);

  const paper = info.paper || {};
  const stiffness = paper.stiffness ?? 2.2e-4;
  // Stiffness scale: thin book paper (~1e-4 N*m) -> 0.0, heavy parchment (~7.6e-3 N*m) -> 1.0.
  const stiffFactor = clamp(Math.log10(Math.max(1e-5, stiffness) / 1.5e-4) / 1.8, 0, 1);

  const useDist = info.use?.viewingDistance?.[1] ?? 0.40;
  const resolvedDist = viewDistance ?? useDist;

  // Build transitions for smooth everyday-tier articulated hand shape changes.
  const pinchIn = planHandTransition(HAND_POSES.flat_rest, ACTIVITY_HAND_POSES.pagePinch, { duration: 0.96, tier: 'everyday' });
  const pinchToSmooth = planHandTransition(ACTIVITY_HAND_POSES.pagePinch, ACTIVITY_HAND_POSES.pageSmooth, { duration: 0.88, tier: 'everyday' });
  const smoothToFlat = planHandTransition(ACTIVITY_HAND_POSES.pageSmooth, HAND_POSES.flat_rest, { duration: 0.72, tier: 'everyday' });
  const holdToPinch = planHandTransition(HAND_POSES.book_hold, ACTIVITY_HAND_POSES.pagePinch, { duration: 0.96, tier: 'everyday' });
  const smoothToHold = planHandTransition(ACTIVITY_HAND_POSES.pageSmooth, HAND_POSES.book_hold, { duration: 0.80, tier: 'everyday' });

  const turnEvents = [];
  const scrollEvents = [];
  let unfoldEvent = null;
  let duration = 4.0;
  const initLeaf = Math.floor(startLeaf ?? info.book?.leaf ?? Math.min(24, Math.max(2, Math.floor((paper.leaves ?? 40) * 0.3))));

  if (kind === 'book') {
    const turnSpec = info.turn || { reach: 0.72, separate: 1.15, sweep: [0.55, 0.95], smooth: [0.55, 0.78], back: 0.85 };
    const tReach = Math.max(0.96, turnSpec.reach ?? 0.72);
    const tSep = Math.max(0.95, (turnSpec.separate ?? 1.15) * (0.85 + 0.30 * stiffFactor));
    const swRange = Array.isArray(turnSpec.sweep) ? turnSpec.sweep : [0.65, 1.05];
    const tSweep = Math.max(0.90, lerp(swRange[0], swRange[1], stiffFactor) * 1.42);
    const smRange = Array.isArray(turnSpec.smooth) ? turnSpec.smooth : [0.55, 0.75];
    const tSmooth = Math.max(0.96, lerp(smRange[0], smRange[1], stiffFactor) * 1.25);
    const tBack = Math.max(0.96, (turnSpec.back ?? 0.85) * 1.18);

    let clock = Math.max(0.8, readInterval);
    for (let i = 0; i < turns; i++) {
      const r0 = clock;
      const r1 = r0 + tReach;
      const r2 = r1 + tSep;
      const r3 = r2 + tSweep;
      const r4 = r3 + tSmooth;
      const r5 = r4 + tBack;
      turnEvents.push({
        index: i,
        leaf: initLeaf + i,
        tStart: r0,
        tPinch: r1,
        tSweepStart: r2,
        tSweepEnd: r3,
        tSmoothEnd: r4,
        tEnd: r5,
        duration: r5 - r0,
      });
      clock = r5 + Math.max(0.9, readInterval * (0.88 + 0.24 * hash01(`${seed}.ri`, i)));
    }
    duration = Math.max(clock, 3.0);
  } else if (kind === 'scroll') {
    const maxLen = info.length ?? 6.0;
    const span = clamp(scrollSpan, 0.16, Math.min(0.36, maxLen * 0.4));
    let start = clamp(scrollStart, 0.25, Math.max(0.25, maxLen - span - scrollAdvance * scrollSteps - 0.25));
    let clock = 1.25;
    for (let i = 0; i < scrollSteps; i++) {
      const dur = 1.65 + 0.25 * hash01(`${seed}.sc`, i);
      const nextStart = clamp(start + scrollAdvance, 0.15, maxLen - span - 0.15);
      scrollEvents.push({
        index: i,
        tStart: clock,
        tEnd: clock + dur,
        fromStart: start,
        toStart: nextStart,
        span,
      });
      start = nextStart;
      clock += dur + 1.55 + 0.35 * hash01(`${seed}.sd`, i);
    }
    duration = Math.max(clock, 4.0);
  } else {
    // Broadsheet newspaper: read front -> smooth spread open -> read wide columns -> partial close.
    const tOpenStart = 1.45;
    const tOpenEnd = 3.85;
    const tCloseStart = 5.80;
    const tCloseEnd = 8.20;
    unfoldEvent = {
      from: clamp(unfoldFrom, 0.2, 2),
      to: clamp(unfoldTo, 0.2, 2),
      tOpenStart,
      tOpenEnd,
      tCloseStart,
      tCloseEnd,
    };
    duration = tCloseEnd + 0.85;
  }

  const bookFitCache = new WeakMap();
  const cornerLUT = kind === 'book' ? buildCornerLUT(media, resolvedOpen, isHeld) : null;
  return {
    media,
    kind,
    held: isHeld,
    standing,
    turnHand,
    openAngle: resolvedOpen,
    stiffness,
    stiffFactor,
    viewDistance: resolvedDist,
    initLeaf,
    cornerLUT,
    turnEvents,
    scrollStart: scrollEvents[0]?.fromStart ?? scrollStart,
    scrollSpan: scrollEvents[0]?.span ?? scrollSpan,
    scrollEvents,
    unfoldEvent,
    pinchIn,
    pinchToSmooth,
    smoothToFlat,
    holdToPinch,
    smoothToHold,
    driftFlat: createGripDrift(HAND_POSES.flat_rest, { amplitude: 0.45, period: 4.2, seed: 71 }),
    driftHold: createGripDrift(HAND_POSES.book_hold, { amplitude: 0.65, period: 3.9, seed: 79 }),
    shapeBufs: [createHandShapeBuffer(), createHandShapeBuffer()],
    mittBuf: { curl: 0.12, cup: 0.05, thumbAbduct: 0.25, thumbOppose: 0.1, wristPitch: 0, wristYaw: 0, grasp: [0, -0.02, 0.068] },
    bookFitCache,
    duration,
    seed,
  };
}

// Zero-GC mitt shape blend between two `HAND_PRESETS` entries (keeps mitt page turns C2 smooth).
function blendMittInto(dst, a, b, k) {
  dst.curl = lerp(a.curl, b.curl, k);
  dst.cup = lerp(a.cup, b.cup, k);
  dst.thumbAbduct = lerp(a.thumbAbduct, b.thumbAbduct, k);
  dst.thumbOppose = lerp(a.thumbOppose, b.thumbOppose, k);
  dst.wristPitch = lerp(a.wristPitch || 0, b.wristPitch || 0, k);
  dst.wristYaw = lerp(a.wristYaw || 0, b.wristYaw || 0, k);
  dst.grasp[0] = lerp(a.grasp[0], b.grasp[0], k);
  dst.grasp[1] = lerp(a.grasp[1], b.grasp[1], k);
  dst.grasp[2] = lerp(a.grasp[2], b.grasp[2], k);
  return dst;
}

function getBookHoldFit(plan, figure) {
  let fit = plan.bookFitCache.get(figure);
  if (!fit) {
    const thickness = clamp(plan.media.userData.info?.height ?? 0.018, 0.004, 0.032);
    fit = fitPinchGrasp({ style: 'book', thickness, size: [0.09, 0.14], offset: 0.028, edge: true, figure });
    plan.bookFitCache.set(figure, fit);
  }
  return fit;
}

// Smooth C-infinity reading gaze scan over a spread or column (zero modulo wraps or branch jumps).
// Reflects Proudlock et al. (2003) reading head kinematics: gentle horizontal sweep + slow vertical drift.
function readingScanUV(t, linePeriod = 2.6, pagePeriod = 7.4) {
  _scanUV[0] = 0.5 + 0.44 * Math.sin((2 * PI * t) / linePeriod - 0.6);
  _scanUV[1] = 0.5 + 0.42 * Math.sin((2 * PI * t) / pagePeriod - 1.1);
  return _scanUV;
}

/**
 * Evaluates a frame-pure reading pose at time `t` (seconds) along `plan`.
 */
export function poseRead(figure, base, {
  plan,
  t = 0,
  deskTopY = null,
  drive = true,
  gazeWeight = 0.9,
  out = null,
} = {}) {
  if (!plan) throw new RangeError('poseRead: plan from planReading is required');
  const pose = cloneBasePose(base, out);
  const stage = figure.root.parent;
  const s = figure.dims.scale;
  const tc = clamp(t, 0, plan.duration);
  const api = plan.media.userData.api || {};
  const info = plan.media.userData.info || {};
  const anchors = plan.media.userData.anchors || {};
  const floor = deskElbowFloor(deskTopY, s);

  if (plan.standing) applyStandingSway(figure, pose, tc, _swayOpts);
  applyDeskBreath(figure, pose, tc, plan.held ? _breathHeld : _breathDesk);

  // ── 1. Books, codices, notebooks & sheaves ─────────────────────────────────
  if (plan.kind === 'book') {
    const turnHand = plan.turnHand;
    const steadyHand = 1 - turnHand;

    // Determine current leaf count & active page-turn stage.
    let completed = 0;
    let activeTurn = null;
    let sinceLastTurn = tc;
    let untilNextTurn = plan.duration;
    for (let i = 0; i < plan.turnEvents.length; i++) {
      const ev = plan.turnEvents[i];
      if (tc >= ev.tEnd) {
        completed = i + 1;
        sinceLastTurn = tc - ev.tEnd;
      } else if (tc >= ev.tStart) {
        activeTurn = ev;
        break;
      } else {
        untilNextTurn = ev.tStart - (i > 0 ? plan.turnEvents[i - 1].tEnd : 0);
        break;
      }
    }

    let turnProgress = 0;
    let turnStage = 'read';
    if (activeTurn) {
      if (tc < activeTurn.tPinch) {
        turnStage = 'reach';
        turnProgress = 0;
      } else if (tc < activeTurn.tSweepStart) {
        turnStage = 'separate';
        const u = (tc - activeTurn.tPinch) / Math.max(1e-9, activeTurn.tSweepStart - activeTurn.tPinch);
        turnProgress = 0.08 * minJerk(u);
      } else if (tc < activeTurn.tSweepEnd) {
        turnStage = 'sweep';
        const u = (tc - activeTurn.tSweepStart) / Math.max(1e-9, activeTurn.tSweepEnd - activeTurn.tSweepStart);
        turnProgress = lerp(0.08, 0.94, minJerk(u));
      } else if (tc < activeTurn.tSmoothEnd) {
        turnStage = 'smooth';
        const u = (tc - activeTurn.tSweepEnd) / Math.max(1e-9, activeTurn.tSmoothEnd - activeTurn.tSweepEnd);
        turnProgress = lerp(0.94, 1.0, minJerk(u));
      } else {
        turnStage = 'return';
        turnProgress = 1.0;
      }
    }

    // Drive book geometry deterministically BEFORE querying `pageRight`, `pageLeft`, `getLeafCornerWorld`.
    const currentLeaf = plan.initLeaf + completed;
    if (drive) {
      if (typeof api.setHeld === 'function') api.setHeld(plan.held ? 1 : 0);
      if (typeof api.setOpen === 'function') api.setOpen(plan.openAngle);
      if (typeof api.setReading === 'function') api.setReading(currentLeaf + (turnProgress >= 1 ? 1 : turnProgress));
      else if (typeof api.setPageTurn === 'function') api.setPageTurn(turnProgress >= 1 ? 0 : turnProgress);
    }

    if (plan.held) {
      evalHeldMediaPose(figure, pose, plan.viewDistance, plan.standing, 0.04, _vBookPos, _qBook);
      if (drive) {
        setPropStageTransform(plan.media, stage, _vBookPos, _qBook);
        setPropHeld(plan.media, true);
      }
    }

    plan.media.updateWorldMatrix(true, true);
    const pageRightNode = anchors.pageRight || anchors.page || anchorsOf(plan.media)?.page?.node || plan.media;
    const pageLeftNode = anchors.pageLeft || null;
    nodeStageFrame(pageRightNode, stage, _pfRight);
    if (pageLeftNode) nodeStageFrame(pageLeftNode, stage, _pfLeft);
    else {
      _pfLeft.origin.copy(_pfRight.origin);
      _pfLeft.x.copy(_pfRight.x);
      _pfLeft.y.copy(_pfRight.y);
      _pfLeft.z.copy(_pfRight.z);
    }

    const pageW = info.pageWidth ?? anchorsOf(plan.media)?.page?.leafWidth ?? 0.15;
    const pageH = info.pageDepth ?? anchorsOf(plan.media)?.page?.leafHeight ?? 0.22;
    const flatLift = 0.0155 * s;

    // Rest positions & orientations for left (`1`) and right (`0`) hands on the book.
    if (plan.held) {
      // Two-handed cover-edge hold on the outer left & right margins of the open V spread.
      const leftEdgeX = pageLeftNode ? -pageW * 0.88 : pageW * 0.06;
      const rightEdgeX = pageW * 0.88;
      _vL.copy(_pfLeft.origin)
        .addScaledVector(_pfLeft.x, leftEdgeX)
        .addScaledVector(_pfLeft.z, pageH * 0.16)
        .addScaledVector(_pfLeft.y, -0.010 * s);
      _vR.copy(_pfRight.origin)
        .addScaledVector(_pfRight.x, rightEdgeX)
        .addScaledVector(_pfRight.z, pageH * 0.16)
        .addScaledVector(_pfRight.y, -0.010 * s);

      // Palms wrap underneath/outside each cover with thumbs resting onto the outer front margin.
      _hY.copy(_pfLeft.x).multiplyScalar(-0.78).addScaledVector(_pfLeft.y, -0.62).normalize();
      _hZ.copy(_pfLeft.z).multiplyScalar(-0.74).addScaledVector(_pfLeft.x, 0.52).addScaledVector(_pfLeft.y, 0.18);
      handQuatFromDorsalAndFingers(_hY, _hZ, _qL);

      _hY.copy(_pfRight.x).multiplyScalar(0.78).addScaledVector(_pfRight.y, -0.62).normalize();
      _hZ.copy(_pfRight.z).multiplyScalar(-0.74).addScaledVector(_pfRight.x, -0.52).addScaledVector(_pfRight.y, 0.18);
      handQuatFromDorsalAndFingers(_hY, _hZ, _qR);
    } else {
      // Desk-rested reading: steadying hand rests cleanly on the outer lower-left margin (well
      // clear of the turning leaf's landing zone!), turning hand rests on the outer right margin.
      const leftMarginX = pageLeftNode ? -pageW * 0.96 : -pageW * 0.08;
      const rightMarginX = pageW * 0.86;
      _vL.copy(_pfLeft.origin)
        .addScaledVector(_pfLeft.x, leftMarginX)
        .addScaledVector(_pfLeft.z, pageH * 0.36)
        .addScaledVector(_pfLeft.y, flatLift);
      _vR.copy(_pfRight.origin)
        .addScaledVector(_pfRight.x, rightMarginX)
        .addScaledVector(_pfRight.z, pageH * 0.28)
        .addScaledVector(_pfRight.y, flatLift);

      // Fingers angle naturally along the outer borders (not pointing across into the spine).
      _hZ.copy(_pfLeft.z).multiplyScalar(-0.98).addScaledVector(_pfLeft.x, 0.14).normalize();
      handQuatFromDorsalAndFingers(_pfLeft.y, _hZ, _qL);

      _hZ.copy(_pfRight.z).multiplyScalar(-0.92).addScaledVector(_pfRight.x, -0.34).normalize();
      handQuatFromDorsalAndFingers(_pfRight.y, _hZ, _qR);
    }

    // Steadying hand stays cleanly planted on its margin / cover with subtle living drift.
    const steadyPos = steadyHand === 1 ? _vL : _vR;
    const steadyQuat = steadyHand === 1 ? _qL : _qR;
    const stH = pose.hands[steadyHand];
    setHandPos(stH, steadyPos.x, steadyPos.y, steadyPos.z);
    setHandQuat(stH, steadyQuat, 1);
    stH.floor = null;
    stH.swivel = -0.44;
    if (isArticulated(figure)) {
      (plan.held ? plan.driftHold : plan.driftFlat).sample(tc, plan.shapeBufs[steadyHand]);
      stH.shape = plan.shapeBufs[steadyHand];
    } else {
      stH.shape = plan.held ? HAND_PRESETS.book_hold : HAND_PRESETS.rest_flat;
    }

    // Turning hand: rests at margin/cover between turns, or executes the 5-stage page turn!
    const restPos = turnHand === 0 ? _vR : _vL;
    const restQuat = turnHand === 0 ? _qR : _qL;
    const trH = pose.hands[turnHand];
    const hasCornerFn = typeof api.getLeafCornerWorld === 'function';

    if (!activeTurn) {
      setHandPos(trH, restPos.x, restPos.y, restPos.z);
      setHandQuat(trH, restQuat, 1);
      trH.floor = null;
      trH.swivel = -0.44;
      if (isArticulated(figure)) {
        (plan.held ? plan.driftHold : plan.driftFlat).sample(tc + 1.3, plan.shapeBufs[turnHand]);
        trH.shape = plan.shapeBufs[turnHand];
      } else {
        trH.shape = plan.held ? HAND_PRESETS.book_hold : HAND_PRESETS.rest_flat;
      }
    } else {
      queryLeafCornerStage(plan, stage, _pfRight, pageW, pageH, 0, _vCorner0);
      queryLeafCornerStage(plan, stage, _pfRight, pageW, pageH, turnProgress, _vCorner);
      queryLeafCornerStage(plan, stage, _pfRight, pageW, pageH, 0.94, _vCorner1);

      // Pinch orientation: kept upright over the page corner so thumb-index pinch tracks the leaf
      // edge cleanly while palm & curled ulnar digits stay clear above-right of the rising sheet.
      const sideSign = turnHand === 0 ? 1 : -1;
      const rollAcross = lerp(0.14, -0.14, minJerk(clamp((turnProgress - 0.08) / 0.86, 0, 1)));
      _hY.copy(_pfRight.y).multiplyScalar(0.95)
        .addScaledVector(_pfRight.x, sideSign * (0.24 + rollAcross * 0.34))
        .addScaledVector(_pfRight.z, -0.06)
        .normalize();
      _hZ.copy(_pfRight.z).multiplyScalar(-0.96).addScaledVector(_pfRight.x, -sideSign * 0.22).normalize();
      handQuatFromDorsalAndFingers(_hY, _hZ, _qTurn);

      // Smooth orientation on the newly turned left page (`pageSmooth` flat over the gutter/left page).
      _hZ.copy(_pfLeft.z).multiplyScalar(-0.82).addScaledVector(_pfLeft.x, -sideSign * 0.52).normalize();
      handQuatFromDorsalAndFingers(_pfLeft.y, _hZ, _qSmooth);

      // Smooth stroke runs gently from outer left page toward the gutter crease, staying safely above page.
      const smLift = 0.015 * s;
      _vSmooth0.copy(_pfLeft.origin)
        .addScaledVector(_pfLeft.x, pageLeftNode ? -pageW * 0.62 : pageW * 0.16)
        .addScaledVector(_pfLeft.z, pageH * 0.14)
        .addScaledVector(_pfLeft.y, smLift);
      _vSmooth1.copy(_pfLeft.origin)
        .addScaledVector(_pfLeft.x, pageLeftNode ? -pageW * 0.24 : pageW * 0.34)
        .addScaledVector(_pfLeft.z, pageH * 0.04)
        .addScaledVector(_pfLeft.y, smLift);

      const enterTr = plan.held ? plan.holdToPinch : plan.pinchIn;
      const exitTr = plan.held ? plan.smoothToHold : plan.smoothToFlat;
      const cornerLift = 0.009 * s; // Pinch fingertips sit cleanly on the corner with zero page/desk clip.

      if (turnStage === 'reach') {
        const u = clamp((tc - activeTurn.tStart) / Math.max(1e-9, activeTurn.tPinch - activeTurn.tStart), 0, 1);
        const k = minJerk(u);
        _vA.copy(_vCorner0).addScaledVector(_pfRight.y, cornerLift);
        _vB.lerpVectors(restPos, _vA, k).addScaledVector(_pfRight.y, smoothBell(u) * 0.028);
        _qBlend.slerpQuaternions(restQuat, _qTurn, k);
        setHandPos(trH, _vB.x, _vB.y, _vB.z);
        setHandQuat(trH, _qBlend, 1);
        if (isArticulated(figure)) {
          enterTr.sample(u * enterTr.duration, plan.shapeBufs[turnHand]);
          trH.shape = plan.shapeBufs[turnHand];
        } else {
          trH.shape = blendMittInto(plan.mittBuf, plan.held ? HAND_PRESETS.book_hold : HAND_PRESETS.rest_flat, HAND_PRESETS.writing_pinch, k);
        }
      } else if (turnStage === 'separate' || turnStage === 'sweep') {
        // Pinch tracks the live conical `getLeafCornerWorld(turnProgress)` with zero drift!
        _vA.copy(_vCorner).addScaledVector(_pfRight.y, cornerLift);
        setHandPos(trH, _vA.x, _vA.y, _vA.z);
        setHandQuat(trH, _qTurn, 1);
        trH.shape = isArticulated(figure) ? ACTIVITY_HAND_POSES.pagePinch : HAND_PRESETS.writing_pinch;
      } else if (turnStage === 'smooth') {
        const u = clamp((tc - activeTurn.tSweepEnd) / Math.max(1e-9, activeTurn.tSmoothEnd - activeTurn.tSweepEnd), 0, 1);
        const k = minJerk(u);
        _vA.copy(_vCorner1).addScaledVector(_pfRight.y, cornerLift);
        if (u < 0.45) {
          const w = minJerk(u / 0.45);
          _vB.lerpVectors(_vA, _vSmooth0, w).addScaledVector(_pfLeft.y, smoothBell(u / 0.45) * 0.016);
        } else {
          const w = minJerk((u - 0.45) / 0.55);
          _vB.lerpVectors(_vSmooth0, _vSmooth1, w);
        }
        _qBlend.slerpQuaternions(_qTurn, _qSmooth, k);
        setHandPos(trH, _vB.x, _vB.y, _vB.z);
        setHandQuat(trH, _qBlend, 1);
        if (isArticulated(figure)) {
          plan.pinchToSmooth.sample(u * plan.pinchToSmooth.duration, plan.shapeBufs[turnHand]);
          trH.shape = plan.shapeBufs[turnHand];
        } else {
          trH.shape = blendMittInto(plan.mittBuf, HAND_PRESETS.writing_pinch, HAND_PRESETS.rest_flat, k);
        }
      } else {
        // Return smoothly over the spread back to the resting right margin / cover grip.
        const u = clamp((tc - activeTurn.tSmoothEnd) / Math.max(1e-9, activeTurn.tEnd - activeTurn.tSmoothEnd), 0, 1);
        const k = minJerk(u);
        _vB.lerpVectors(_vSmooth1, restPos, k).addScaledVector(_pfRight.y, smoothBell(u) * 0.036);
        _qBlend.slerpQuaternions(_qSmooth, restQuat, k);
        setHandPos(trH, _vB.x, _vB.y, _vB.z);
        setHandQuat(trH, _qBlend, 1);
        if (isArticulated(figure)) {
          exitTr.sample(u * exitTr.duration, plan.shapeBufs[turnHand]);
          trH.shape = plan.shapeBufs[turnHand];
        } else {
          trH.shape = blendMittInto(plan.mittBuf, HAND_PRESETS.rest_flat, plan.held ? HAND_PRESETS.book_hold : HAND_PRESETS.rest_flat, k);
        }
      }
      trH.floor = null;
      trH.swivel = -0.44;
    }

    // Reading posture & subtle line-by-line head/gaze scan (smooth C-infinity, zero jumps).
    pose.spine.pitch = (pose.spine.pitch || 0) + (plan.held ? 0.05 : 0.18);
    if (!plan.held) {
      applyReachLean(figure, pose, turnHand, _pfRight.origin, 1, 0.24);
    }

    readingScanUV(tc, 2.8, 7.6);
    const sx = _scanUV[0], sy = _scanUV[1];
    const spreadSpanX = pageLeftNode ? pageW * 0.75 : pageW * 0.42;
    const midX = pageLeftNode ? 0 : pageW * 0.5;
    _vGaze.copy(_pfRight.origin)
      .addScaledVector(_pfRight.x, midX + spreadSpanX * (sx - 0.5) * 0.55)
      .addScaledVector(_pfRight.z, pageH * (sy - 0.5) * 0.52);

    if (activeTurn) {
      const turnGazeW = minJerkWindow(tc, activeTurn.tStart, activeTurn.tPinch, activeTurn.tSweepEnd, activeTurn.tSmoothEnd);
      _vGaze.lerp(_vCorner, turnGazeW * 0.55);
    }
    _gazeOpts.weight = gazeWeight;
    _gazeOpts.maxYaw = 0.36;
    _gazeOpts.maxPitch = 0.62;
    _gazeOpts.thoraxShare = 0.14;
    applyGazeToward(figure, pose, _vGaze, _gazeOpts);

    pose.activity = pose._actBuf || (pose._actBuf = { kind: 'read_book', stage: turnStage, leaf: currentLeaf, turnProgress: 0 });
    pose.activity.kind = 'read_book';
    pose.activity.stage = turnStage;
    pose.activity.leaf = currentLeaf + (turnProgress >= 1 ? 1 : turnProgress);
    pose.activity.turnProgress = turnProgress;
    return pose;
  }

  // ── 2. Horizontal Scrolls (papyrus / parchment) ────────────────────────────
  if (plan.kind === 'scroll') {
    let curStart = plan.scrollStart;
    const curSpan = plan.scrollSpan;
    let rollRate = 0;
    let scrolling = false;

    for (let i = 0; i < plan.scrollEvents.length; i++) {
      const ev = plan.scrollEvents[i];
      if (tc >= ev.tEnd) {
        curStart = ev.toStart;
      } else if (tc >= ev.tStart) {
        const u = clamp((tc - ev.tStart) / Math.max(1e-9, ev.tEnd - ev.tStart), 0, 1);
        curStart = lerp(ev.fromStart, ev.toStart, minJerk(u));
        rollRate = smoothBell(u);
        scrolling = true;
        break;
      } else {
        break;
      }
    }

    if (drive && typeof api.setScroll === 'function') {
      api.setScroll(curStart, curSpan);
    }
    if (plan.held) {
      evalHeldMediaPose(figure, pose, plan.viewDistance, plan.standing, 0.02, _vBookPos, _qBook);
      if (drive) {
        setPropStageTransform(plan.media, stage, _vBookPos, _qBook);
        setPropHeld(plan.media, true);
      }
    }

    plan.media.updateWorldMatrix(true, true);
    nodeStageFrame(anchors.rollLeft, stage, _rfLeft);
    nodeStageFrame(anchors.rollRight, stage, _rfRight);
    const live = info.scroll || {};
    const rL = live.radiusLeft ?? 0.022;
    const rR = live.radiusRight ?? 0.026;
    const sheetH = info.sheetHeight ?? 0.24;

    // Hands clasp the outer flanks of both moving rolls, adapting to live `radiusLeft`/`radiusRight`.
    const twistPulse = 0.14 * rollRate * Math.sin(tc * 3.8);
    // Left roll (`hand = 1`): clasp outer flank of `rollLeft` (`-x`), fingers wrapping cleanly behind/over.
    _vL.copy(_rfLeft.origin)
      .addScaledVector(_rfLeft.x, -(rL * 0.72 + 0.002 * s))
      .addScaledVector(_rfLeft.y, plan.held ? -rL * 0.22 : Math.max(0.015 * s, rL * 0.50))
      .addScaledVector(_rfLeft.z, sheetH * 0.12);
    _hY.copy(_rfLeft.y).multiplyScalar(plan.held ? 0.35 : 0.76).addScaledVector(_rfLeft.x, plan.held ? -0.94 : -0.65).normalize();
    _hZ.copy(_rfLeft.z).multiplyScalar(-0.78).addScaledVector(_rfLeft.x, 0.56 + twistPulse * 0.35).normalize();
    handQuatFromDorsalAndFingers(_hY, _hZ, _qL);

    // Right roll (`hand = 0`): clasp outer flank of `rollRight` (`+x`), fingers wrapping cleanly behind/over.
    _vR.copy(_rfRight.origin)
      .addScaledVector(_rfRight.x, rR * 0.72 + 0.002 * s)
      .addScaledVector(_rfRight.y, plan.held ? -rR * 0.22 : Math.max(0.015 * s, rR * 0.50))
      .addScaledVector(_rfRight.z, sheetH * 0.12);
    _hY.copy(_rfRight.y).multiplyScalar(plan.held ? 0.35 : 0.76).addScaledVector(_rfRight.x, plan.held ? 0.94 : 0.65).normalize();
    _hZ.copy(_rfRight.z).multiplyScalar(-0.78).addScaledVector(_rfRight.x, -0.56 + twistPulse * 0.35).normalize();
    handQuatFromDorsalAndFingers(_hY, _hZ, _qR);

    for (let h = 0; h < 2; h++) {
      const hState = pose.hands[h];
      const pos = h === 0 ? _vR : _vL;
      const q = h === 0 ? _qR : _qL;
      setHandPos(hState, pos.x, pos.y, pos.z);
      setHandQuat(hState, q, 1);
      hState.floor = plan.held ? null : floor;
      hState.swivel = -0.46;
      if (isArticulated(figure)) {
        plan.driftHold.sample(tc + h * 1.7 + rollRate * 0.4, plan.shapeBufs[h]);
        hState.shape = plan.shapeBufs[h];
      } else {
        hState.shape = HAND_PRESETS.cup_cradle;
      }
    }

    pose.spine.pitch = (pose.spine.pitch || 0) + (plan.held ? 0.06 : 0.18);
    // Gaze scans smoothly across the open column between `rollLeft` and `rollRight`.
    readingScanUV(tc, 3.2, 8.2);
    _vGaze.lerpVectors(_rfLeft.origin, _rfRight.origin, lerp(0.32, 0.68, _scanUV[0]))
      .addScaledVector(_rfLeft.z, sheetH * lerp(-0.22, 0.22, _scanUV[1]));
    _gazeOpts.weight = gazeWeight;
    _gazeOpts.maxYaw = 0.34;
    _gazeOpts.maxPitch = 0.60;
    _gazeOpts.thoraxShare = 0.14;
    applyGazeToward(figure, pose, _vGaze, _gazeOpts);

    pose.activity = pose._actBuf || (pose._actBuf = { kind: 'read_scroll', start: curStart, span: curSpan, scrolling });
    pose.activity.kind = 'read_scroll';
    pose.activity.start = curStart;
    pose.activity.span = curSpan;
    pose.activity.scrolling = scrolling;
    return pose;
  }

  // ── 3. Broadsheet Newspaper ────────────────────────────────────────────────
  const uf = plan.unfoldEvent;
  const openW = minJerkWindow(tc, uf.tOpenStart, uf.tOpenEnd, uf.tCloseStart, uf.tCloseEnd);
  const unfold = lerp(uf.from, uf.to, openW);

  if (drive && typeof api.setUnfold === 'function') {
    api.setUnfold(unfold);
  }
  if (plan.held) {
    evalHeldMediaPose(figure, pose, Math.max(0.44 * s, plan.viewDistance), plan.standing, 0.06, _vBookPos, _qBook);
    if (drive) {
      setPropStageTransform(plan.media, stage, _vBookPos, _qBook);
      setPropHeld(plan.media, true);
    }
  }

  plan.media.updateWorldMatrix(true, true);
  // Read live outer grip anchors (`left` on `front`, `right` on `body`) directly!
  const grips = anchorsOf(plan.media)?.grips || [];
  const gLeft = grips.find((g) => g.name === 'left') || grips[0];
  const gRight = grips.find((g) => g.name === 'right') || grips[1];
  const sheetW = info.pageWidth ?? 0.3745;
  const sheetH = info.pageDepth ?? 0.597;

  // Clamp abducted hand span comfortably within figure's arm span (`<= 0.56 * s`), tracking
  // the outer edges smoothly without any hard radial-clamp corner during the cross-spread unfold.
  const maxHalfSpan = 0.27 * s;
  nodeStageFrame(plan.media, stage, _pfRight);
  const spreadFactor = clamp(unfold - 1, 0, 1);
  const rightEdgeX = Math.min(maxHalfSpan, sheetW * 0.48);
  const leftEdgeX = -Math.min(maxHalfSpan, sheetW * lerp(0.48, 0.72, spreadFactor));

  const edgeY = plan.held ? -0.004 * s : 0.018 * s;
  _vL.copy(_pfRight.origin)
    .addScaledVector(_pfRight.x, leftEdgeX)
    .addScaledVector(_pfRight.y, edgeY + 0.018 * smoothBell(spreadFactor))
    .addScaledVector(_pfRight.z, sheetH * 0.04);
  _vR.copy(_pfRight.origin)
    .addScaledVector(_pfRight.x, rightEdgeX)
    .addScaledVector(_pfRight.y, edgeY)
    .addScaledVector(_pfRight.z, sheetH * 0.04);
  const halfSpan = Math.max(Math.abs(leftEdgeX), Math.abs(rightEdgeX));

  _hY.copy(_pfRight.x).multiplyScalar(-0.74).addScaledVector(_pfRight.y, -0.67).normalize();
  _hZ.copy(_pfRight.z).multiplyScalar(-0.78).addScaledVector(_pfRight.x, 0.56).normalize();
  handQuatFromDorsalAndFingers(_hY, _hZ, _qL);

  _hY.copy(_pfRight.x).multiplyScalar(0.74).addScaledVector(_pfRight.y, -0.67).normalize();
  _hZ.copy(_pfRight.z).multiplyScalar(-0.78).addScaledVector(_pfRight.x, -0.56).normalize();
  handQuatFromDorsalAndFingers(_hY, _hZ, _qR);

  for (let h = 0; h < 2; h++) {
    const hState = pose.hands[h];
    const pos = h === 0 ? _vR : _vL;
    const q = h === 0 ? _qR : _qL;
    setHandPos(hState, pos.x, pos.y, pos.z);
    setHandQuat(hState, q, 1);
    hState.floor = plan.held ? null : floor;
    hState.swivel = -0.36; // Slightly abducted arms for broadsheet width.
    if (isArticulated(figure)) {
      plan.driftHold.sample(tc + h * 1.4, plan.shapeBufs[h]);
      hState.shape = plan.shapeBufs[h];
    } else {
      hState.shape = HAND_PRESETS.book_hold;
    }
  }

  pose.spine.pitch = (pose.spine.pitch || 0) + (plan.held ? 0.04 : 0.16);
  // Wide-sheet head scanning across broadsheet columns (~40% head share).
  readingScanUV(tc, 4.0, 9.2);
  _vGaze.copy(_pfRight.origin)
    .addScaledVector(_pfRight.x, halfSpan * lerp(-0.85, 0.85, _scanUV[0]))
    .addScaledVector(_pfRight.z, sheetH * lerp(-0.24, 0.18, _scanUV[1]));
  _gazeOpts.weight = gazeWeight;
  _gazeOpts.maxYaw = 0.52;
  _gazeOpts.maxPitch = 0.58;
  _gazeOpts.thoraxShare = 0.18;
  applyGazeToward(figure, pose, _vGaze, _gazeOpts);

  pose.activity = pose._actBuf || (pose._actBuf = { kind: 'read_newspaper', unfold });
  pose.activity.kind = 'read_newspaper';
  pose.activity.unfold = unfold;
  return pose;
}

export function applyRead(figure, base, opts) {
  return figure.applyPose(poseRead(figure, base, opts));
}

export const READING_ACTIVITY_CATALOG = Object.freeze({
  planReading,
  poseRead,
  applyRead,
});
