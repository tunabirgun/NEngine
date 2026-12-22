/**
 * NEngine Writing Choreography Controller
 *
 * Drives handwriting on any written-media catalog item (codices, bound & coil notebooks,
 * legal pads, loose sheets, wax & clay tablets, and legacy manuscript folios) with any
 * writing instrument (quill, dip pen, fountain pen, pencil, ballpoint, marker, chalk,
 * bronze stylus, touch stylus), synchronized directly with `createInkTrace`.
 *
 * Key properties:
 * - Zero hard-coded pen or page heights: nib contact is derived directly from `anchors.nib`
 *   and the media's `page` frame (`anchorsOf(media).page` / `anchors.page`).
 * - Fitted articulated tripod grip (`fitGrasp` / `placeGrasp`) per figure height, girth and
 *   instrument barrel radius, with clean degradation for default mitt figures.
 * - Realistic word-level strokes, C2 pen-lift hops, forearm re-anchoring every 3-5 words,
 *   line returns, optional thinking pauses, and full ink-dip cycles (dip + rim wipe) for
 *   quills and dip pens.
 */

import * as T from '../core/three.js';
import { clamp, lerp } from '../core/math.js';
import { anchorsOf } from '../library/anchors.js';
import { cursiveStrokes, createInkTrace, WRITING_PACE } from '../library/writing_instruments.js';
import { HAND_PRESETS } from './figures.js';
import { HAND_POSES } from './hand_poses.js';
import { fitGrasp, placeGrasp } from './hand_grasp.js';
import { createGripDrift } from './hand_motion.js';
import { createHandShapeBuffer } from './hand_model.js';
import {
  PI,
  minJerk,
  minJerkWindow,
  smoothBell,
  isArticulated,
  cloneBasePose,
  setPropHeld,
  deskElbowFloor,
  setHandPos,
  setHandQuat,
  nodeToStage,
  createStageFrame,
  anchorStageFrame,
  nodeStageFrame,
  alignPropAnchor,
  handQuatFromDorsalAndFingers,
  applyGazeToward,
  applyReachLean,
  applyDeskBreath,
} from './activity_kit.js';

// Reusable scratch objects (zero per-call heap allocations in hot loops).
const _pageFrame = createStageFrame();
const _nibStage = new T.Vector3();
const _dipStage = new T.Vector3();
const _rimStage = new T.Vector3();
const _prevPt = new T.Vector3();
const _nextPt = new T.Vector3();
const _steadyPt = new T.Vector3();
const _gazePt = new T.Vector3();
const _shaft = new T.Vector3();
const _wristRef = new T.Vector3();
const _penZ = new T.Vector3();
const _penY = new T.Vector3();
const _dorsal = new T.Vector3();
const _fingers = new T.Vector3();
const _sideX = new T.Vector3();
const _penQuat = new T.Quaternion();
const _steadyQuat = new T.Quaternion();
const _mBasis = new T.Matrix4();
const _placeOpts = { hand: 0 };
const _breathDesk = { rateHz: 0.19, wristLock: true };
const _gazeOpts = { weight: 0.9, maxYaw: 0.55, maxPitch: 0.58, thoraxShare: 0.16 };

function writePageToStage(pf, lx, ly, lz, target) {
  return target.copy(pf.origin)
    .addScaledVector(pf.x, lx)
    .addScaledVector(pf.y, ly)
    .addScaledVector(pf.z, lz);
}

/**
 * Resolves the writing page node, ruled lines, and bounding dimensions from any catalog
 * written-media item (codex, coil notebook, legal pad, wax tablet, clay tablet, or folio).
 */
function resolveWritingSurface(media, maxLines = 6) {
  const pageContract = anchorsOf(media)?.page || null;
  const named = media?.userData?.anchors || {};
  const info = media?.userData?.info || {};

  let pageNode = pageContract?.node || named.pageRight || named.page || media;
  let surfaceLift = 0.00024;
  let width = pageContract?.leafWidth ?? info.pageWidth ?? info.width ?? 0.16;
  let height = pageContract?.leafHeight ?? info.pageDepth ?? info.depth ?? 0.22;
  let lines = [];

  if (Array.isArray(info.lines) && info.lines.length > 0) {
    // Catalog ruled notebooks, legal pads, wax tablets, and legacy ManuscriptFolio.
    const legacyFolio = !pageContract && !named.pageRight && info.pageTop != null;
    if (legacyFolio) {
      pageNode = media;
      surfaceLift = info.pageTop + 0.0005;
    }
    lines = info.lines.slice(0, maxLines).map((l) => ({
      x0: l.x0 ?? 0.022,
      z: l.z ?? 0,
      length: l.length ?? width * 0.72,
    }));
  } else if (info.face && Array.isArray(info.face)) {
    // Clay tablet: `page` anchor lies at `[-w/2, h, 0]`, face centred inside `[w, d]`.
    const [fw, fd] = info.face;
    const count = Math.min(maxLines, Math.max(3, Math.floor(fd / 0.0085)));
    const pitch = fd / (count + 1);
    const x0 = (width - fw) * 0.5 + 0.002;
    for (let i = 0; i < count; i++) {
      lines.push({ x0, z: -fd * 0.5 + (i + 1) * pitch, length: Math.max(0.014, fw - 0.004) });
    }
  } else {
    // Unruled open codex / sheet: synthesize natural writing lines on the right-hand page.
    const marginIn = width * 0.14;
    const marginOut = width * 0.14;
    const pitch = Math.min(0.011, Math.max(0.0075, height / 24));
    const zStart = -height * 0.36;
    const count = Math.min(maxLines, Math.max(2, Math.floor((height * 0.7) / pitch)));
    for (let i = 0; i < count; i++) {
      lines.push({ x0: marginIn, z: zStart + i * pitch, length: Math.max(0.04, width - marginIn - marginOut) });
    }
  }

  // Approximate page centre and safe steadying-hand target in `pageNode` local space.
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const l of lines) {
    if (l.x0 < minX) minX = l.x0;
    if (l.x0 + l.length > maxX) maxX = l.x0 + l.length;
    if (l.z < minZ) minZ = l.z;
    if (l.z > maxZ) maxZ = l.z;
  }
  const hasLeftPage = Boolean(named.pageLeft);
  return {
    pageContract,
    pageNode,
    pageLeftNode: named.pageLeft || null,
    surfaceLift,
    width,
    height,
    lines,
    bounds: { minX, maxX, minZ, maxZ },
    hasLeftPage,
    isLegacyFolio: !pageContract && !named.pageRight && info.pageTop != null,
  };
}

/**
 * Resolves the writing instrument's nib anchor, contract grip anchor, barrel radius, and lean.
 */
function resolveInstrument(pen) {
  const anchors = pen?.userData?.anchors || {};
  const info = pen?.userData?.info || {};
  const gripAnchor = anchorsOf(pen)?.grips?.[0] || null;
  const nibNode = anchors.nib || null;
  if (!nibNode) throw new RangeError('planHandwriting: writing instrument must expose userData.anchors.nib');
  if (!gripAnchor) throw new RangeError('planHandwriting: writing instrument must expose a contract grips anchor');
  const tip = info.tip || { kind: 'pointed', width: 0.00065, hair: 0.00035, lean: [0.7, 0.9, 1.1], ink: 'ink', wordsPerDip: null };
  return {
    nibNode,
    gripAnchor,
    radius: info.radius ?? gripAnchor.radius ?? 0.0045,
    gripAlong: info.gripAlong ?? 0.034,
    tip,
    lean: tip.lean?.[1] ?? 0.94,
    dipWords: tip.wordsPerDip ?? null,
  };
}

/**
 * Builds a deterministic, seek-safe handwriting choreography plan.
 *
 * Automatically generates cursive strokes along the media's lines (or uses supplied `strokes`),
 * creates and couples a `createInkTrace` ribbon when `K` is given (or uses `trace`), schedules
 * forearm re-anchor hops every 3-5 words, optional composing pauses, and ink-dip excursions
 * whenever an `inkwell` is supplied (or `wordsPerDip` is set for a quill / dip pen).
 */
export function planHandwriting({
  media,
  pen,
  inkwell = null,
  K = null,
  strokes = null,
  trace = null,
  rate = 92,
  maxLines = 5,
  wordsPerDip = null,
  compose = false,
  hand = 0,
  seed = 'write',
  xHeight = null,
  advance = null,
} = {}) {
  if (!media || !pen) throw new RangeError('planHandwriting: media and pen are required');
  if (hand !== 0 && hand !== 1) throw new RangeError('planHandwriting: hand must be 0 (right) or 1 (left)');
  if (!(rate > 15 && rate <= 220)) throw new RangeError('planHandwriting: rate must lie in (15, 220] letters/min');

  // Ensure any open codex/sheaf starts with its turning leaf lying flat (no stray mid-turn leaf).
  if (typeof media.userData?.api?.setPageTurn === 'function') {
    media.userData.api.setPageTurn(0);
  }

  const surface = resolveWritingSurface(media, maxLines);
  const tool = resolveInstrument(pen);

  // Scale stroke height slightly for small clay tablets or broad markers.
  const isSmallTablet = surface.width < 0.09;
  const strokeXHeight = xHeight ?? (isSmallTablet ? 0.0014 : tool.tip.width > 0.002 ? 0.0036 : 0.0023);
  const strokeAdvance = advance ?? (isSmallTablet ? 0.0020 : tool.tip.width > 0.002 ? 0.0046 : 0.0031);
  const strokeList = strokes || cursiveStrokes(surface.lines, {
    xHeight: strokeXHeight,
    advance: strokeAdvance,
    rate,
    seed,
  });

  const activeTrace = trace || (K && !surface.isLegacyFolio
    ? createInkTrace(K, surface.pageNode, strokeList, {
        tip: tool.tip,
        above: surface.surfaceLift,
        progress: 0,
      })
    : null);

  // Flatten stroke points & times into typed arrays matching `createInkTrace` exactly.
  const cleanStrokes = strokeList.filter((s) => s.length > 1);
  const total = cleanStrokes.reduce((a, s) => a + s.length, 0);
  const px = new Float64Array(total);
  const pz = new Float64Array(total);
  const at = new Float64Array(total);
  const first = new Uint8Array(total);
  const strokeEnds = [];
  let idx = 0;
  let clock = 0;
  for (let si = 0; si < cleanStrokes.length; si++) {
    const st = cleanStrokes[si];
    for (let k = 0; k < st.length; k++) {
      const p = st[k];
      px[idx] = p[0];
      pz[idx] = p[1];
      first[idx] = k === 0 ? 1 : 0;
      const step = idx ? Math.hypot(px[idx] - px[idx - 1], pz[idx] - pz[idx - 1]) : 0;
      if (k) {
        clock += step / WRITING_PACE.trace;
      } else if (idx) {
        const down = pz[idx] - pz[idx - 1];
        clock += px[idx] < px[idx - 1] - 0.02 && down > 0
          ? WRITING_PACE.lineReturn
          : step > WRITING_PACE.wordGap * 0.7
            ? WRITING_PACE.liftBetweenWords
            : WRITING_PACE.liftInWord;
      }
      if (p.length > 2) clock = p[2];
      at[idx] = clock;
      idx++;
    }
    strokeEnds.push(idx - 1);
  }
  const traceDuration = at[total - 1];

  // Decide ink-dip cadence: active whenever an inkwell is provided (default from tool or 3 words).
  const dipEvery = inkwell
    ? Math.max(1, Math.round(wordsPerDip ?? (tool.dipWords ? tool.dipWords[1] : 3)))
    : 0;

  // Build master-clock segments: write segments interleaved with dip and thinking pauses.
  const DIP_DURATION = 2.8;
  const THINK_DURATION = 2.2;
  const segments = [];
  let master = 0;
  let traceStart = 0;
  let wordsSinceDip = 0;
  let wordsSinceThink = 0;

  for (let si = 0; si < strokeEnds.length; si++) {
    const endIdx = strokeEnds[si];
    const nextStart = endIdx + 1 < total ? endIdx + 1 : -1;
    // Detect word boundary (gap >= 0.3 s between this stroke's end and next stroke's start).
    const isWordEnd = nextStart < 0 || (at[nextStart] - at[endIdx] >= 0.3);
    if (!isWordEnd) continue;
    wordsSinceDip++;
    wordsSinceThink++;

    const wantDip = dipEvery > 0 && nextStart >= 0 && wordsSinceDip >= dipEvery;
    const wantThink = !wantDip && compose && nextStart >= 0 && wordsSinceThink >= 9;

    if (wantDip || wantThink) {
      const pauseTraceT = at[endIdx];
      if (pauseTraceT > traceStart) {
        segments.push({
          kind: 'write',
          t0: master,
          t1: master + (pauseTraceT - traceStart),
          traceT0: traceStart,
          traceT1: pauseTraceT,
        });
        master += pauseTraceT - traceStart;
      }
      if (wantDip) {
        segments.push({
          kind: 'dip',
          t0: master,
          t1: master + DIP_DURATION,
          traceTime: pauseTraceT,
          fromX: px[endIdx],
          fromZ: pz[endIdx],
          toX: px[nextStart],
          toZ: pz[nextStart],
        });
        master += DIP_DURATION;
        wordsSinceDip = 0;
        // Resume directly at the start of the next word (skip duplicate lift wait).
        traceStart = at[nextStart];
      } else {
        segments.push({
          kind: 'think',
          t0: master,
          t1: master + THINK_DURATION,
          traceTime: pauseTraceT,
          fromX: px[endIdx],
          fromZ: pz[endIdx],
          toX: px[nextStart],
          toZ: pz[nextStart],
        });
        master += THINK_DURATION;
        wordsSinceThink = 0;
        traceStart = at[nextStart];
      }
    }
  }
  if (traceDuration > traceStart || segments.length === 0) {
    segments.push({
      kind: 'write',
      t0: master,
      t1: master + Math.max(1e-6, traceDuration - traceStart),
      traceT0: traceStart,
      traceT1: traceDuration,
    });
    master += Math.max(1e-6, traceDuration - traceStart);
  }

  // Forearm re-anchor knots (piecewise constant over clusters of ~35 mm along each line).
  const anchorT = [];
  const anchorX = [];
  const anchorZ = [];
  let clusterX = px[0];
  let clusterZ = pz[0];
  anchorT.push(at[0]); anchorX.push(clusterX); anchorZ.push(clusterZ);
  for (let k = 1; k < total; k++) {
    if (!first[k]) continue;
    const dx = px[k] - clusterX;
    const dz = Math.abs(pz[k] - clusterZ);
    if (dx > 0.034 || dx < -0.02 || dz > 0.005) {
      clusterX = px[k];
      clusterZ = pz[k];
      anchorT.push(at[k]); anchorX.push(clusterX); anchorZ.push(clusterZ);
    }
  }

  // Cache fitted tripod grasps & grip drift per figure identity (zero per-frame fitting).
  const fitCache = new WeakMap();
  const shapeBuf = createHandShapeBuffer();

  const plan = {
    media,
    pen,
    inkwell,
    hand,
    surface,
    tool,
    trace: activeTrace,
    px,
    pz,
    at,
    first,
    total,
    traceDuration,
    duration: master,
    segments,
    dipCount: segments.filter((s) => s.kind === 'dip').length,
    anchorT: Float64Array.from(anchorT),
    anchorX: Float64Array.from(anchorX),
    anchorZ: Float64Array.from(anchorZ),
    fitCache,
    shapeBuf,
    seed,
  };
  return plan;
}

// Binary search for last index with array[i] <= value.
function locate(arr, n, value) {
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arr[mid] <= value) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function getToolFit(plan, figure) {
  let entry = plan.fitCache.get(figure);
  if (!entry) {
    const fit = fitGrasp(plan.tool.gripAnchor, { figure, tip: plan.tool.gripAlong });
    const drift = createGripDrift(fit.shape, { amplitude: 1.3, period: 2.8, seed: 17 });
    entry = { fit, drift };
    plan.fitCache.set(figure, entry);
  }
  return entry;
}

// Evaluates local `(x, y, z)` nib position on `pageNode` at `traceTime`, with C2 smooth hops.
const _nibLocal = [0, 0, 0];
function evalTraceLocal(plan, traceTime) {
  const { px, pz, at, first, total, surface, tool } = plan;
  const c = clamp(traceTime, at[0], plan.traceDuration);
  const k = Math.min(total - 2, locate(at, total, c));
  const span = Math.max(1e-9, at[k + 1] - at[k]);
  const u = clamp((c - at[k]) / span, 0, 1);
  const lifting = first[k + 1] === 1;
  const raise = tool.tip.width > 0.003 ? 0.016 : 0.0035;
  if (lifting) {
    const ddx = px[k + 1] - px[k];
    const ddz = pz[k + 1] - pz[k];
    const dist = Math.sqrt(ddx * ddx + ddz * ddz);
    const e = minJerk(u);
    const hop = smoothBell(u) * raise * (dist > 0.03 ? 2.8 : 1.0);
    _nibLocal[0] = lerp(px[k], px[k + 1], e);
    _nibLocal[1] = surface.surfaceLift + hop;
    _nibLocal[2] = lerp(pz[k], pz[k + 1], e);
    return false;
  }
  _nibLocal[0] = lerp(px[k], px[k + 1], u);
  _nibLocal[1] = surface.surfaceLift;
  _nibLocal[2] = lerp(pz[k], pz[k + 1], u);
  return true;
}

// Evaluates forearm anchor `(x, z)` smoothly across cluster hops.
const _anchorLocal = [0, 0];
function evalForearmAnchor(plan, traceTime) {
  const { anchorT, anchorX, anchorZ } = plan;
  const n = anchorT.length;
  const i = locate(anchorT, n, traceTime);
  if (i === 0) {
    _anchorLocal[0] = anchorX[0];
    _anchorLocal[1] = anchorZ[0];
    return;
  }
  const hopDur = 0.34;
  const u = clamp((traceTime - anchorT[i]) / hopDur, 0, 1);
  const e = minJerk(u);
  _anchorLocal[0] = lerp(anchorX[i - 1], anchorX[i], e);
  _anchorLocal[1] = lerp(anchorZ[i - 1], anchorZ[i], e);
}

/**
 * Evaluates a frame-pure handwriting pose at time `t` (seconds) along `plan`.
 *
 * Drives the writing instrument transform and coupled `inkTrace` (when `drive = true`),
 * computes exact nib-to-paper contact from `anchors.nib` and the media's `page` frame,
 * fits the articulated tripod grip (with clean mitt degradation), positions the steadying
 * hand on the opposite margin, and tracks gaze gently across the writing line and inkwell.
 */
export function poseHandwrite(figure, base, {
  plan,
  t = 0,
  deskTopY = null,
  hand = null,
  drive = true,
  gazeWeight = 0.9,
  out = null,
} = {}) {
  if (!plan) throw new RangeError('poseHandwrite: plan from planHandwriting is required');
  const pose = cloneBasePose(base, out);
  const stage = figure.root.parent;
  const d = figure.dims;
  const s = d.scale;
  const writeHand = hand ?? plan.hand;
  const otherHand = 1 - writeHand;
  const sideSign = writeHand === 0 ? 1 : -1; // +1 for right hand (+pageX), -1 for left hand (-pageX)

  const tc = clamp(t, 0, plan.duration);

  // Locate active timeline segment (linear scan on tiny segment list; zero alloc).
  let seg = plan.segments[plan.segments.length - 1];
  for (let i = 0; i < plan.segments.length; i++) {
    if (tc <= plan.segments[i].t1 || i === plan.segments.length - 1) {
      seg = plan.segments[i];
      break;
    }
  }

  // Ensure any open codex/sheaf turning leaf stays flat BEFORE querying the page anchor frame.
  if (drive && typeof plan.media.userData?.api?.setPageTurn === 'function') {
    plan.media.userData.api.setPageTurn(0);
  }

  // Extract live page stage frame directly from contract anchor or node.
  if (plan.surface.pageContract) {
    anchorStageFrame(plan.surface.pageContract, stage, _pageFrame);
  } else {
    nodeStageFrame(plan.surface.pageNode, stage, _pageFrame);
  }
  const { origin: pO, x: pX, y: pY, z: pZ } = _pageFrame;

  let traceTime = 0;
  let penDown = false;
  let dipWeight = 0;
  let lean = plan.tool.lean;
  let phaseName = seg.kind;

  if (seg.kind === 'write') {
    traceTime = seg.traceT0 + clamp(tc - seg.t0, 0, seg.t1 - seg.t0);
    penDown = evalTraceLocal(plan, traceTime);
    writePageToStage(_pageFrame, _nibLocal[0], _nibLocal[1], _nibLocal[2], _nibStage);
    _gazePt.copy(_nibStage);
  } else if (seg.kind === 'dip' && plan.inkwell) {
    traceTime = seg.traceTime;
    const u = clamp((tc - seg.t0) / Math.max(1e-9, seg.t1 - seg.t0), 0, 1);
    writePageToStage(_pageFrame, seg.fromX, plan.surface.surfaceLift, seg.fromZ, _prevPt);
    writePageToStage(_pageFrame, seg.toX, plan.surface.surfaceLift, seg.toZ, _nextPt);
    const iwAnchors = plan.inkwell.userData.anchors;
    nodeToStage(stage, iwAnchors.dip, _dipStage);
    nodeToStage(stage, iwAnchors.rimTouch, _rimStage);
    const mouthLift = 0.022;
    const dipDepth = 0.0045;
    const overDipX = _dipStage.x;
    const overDipY = _rimStage.y + mouthLift;
    const overDipZ = _dipStage.z;

    if (u < 0.32) {
      // Smooth curved transport from page to hover directly above inkwell mouth.
      const k = minJerk(u / 0.32);
      const arc = smoothBell(u / 0.32) * 0.055;
      _nibStage.set(
        lerp(_prevPt.x, overDipX, k),
        lerp(_prevPt.y, overDipY, k) + arc,
        lerp(_prevPt.z, overDipZ, k),
      );
      dipWeight = k;
    } else if (u < 0.44) {
      // Dip straight down into inkwell pool (4.5 mm below ink surface).
      const k = minJerk((u - 0.32) / 0.12);
      _nibStage.set(overDipX, lerp(overDipY, _dipStage.y - dipDepth, k), overDipZ);
      dipWeight = 1;
    } else if (u < 0.52) {
      // Withdraw vertically out of neck to mouth clearance.
      const k = minJerk((u - 0.44) / 0.08);
      _nibStage.set(overDipX, lerp(_dipStage.y - dipDepth, _rimStage.y + 0.008, k), overDipZ);
      dipWeight = 1;
    } else if (u < 0.66) {
      // Gentle wipe against the inkwell rim to shed the drop.
      const v = (u - 0.52) / 0.14;
      const toRim = minJerkWindow(v, 0, 0.35, 0.68, 1);
      _nibStage.set(
        lerp(overDipX, _rimStage.x, toRim),
        lerp(_rimStage.y + 0.008, _rimStage.y + 0.001, toRim),
        lerp(overDipZ, _rimStage.z, toRim),
      );
      dipWeight = 1;
    } else {
      // Smooth curved return to the next word start on the page.
      const w = (u - 0.66) / 0.34;
      const k = minJerk(w);
      const arc = smoothBell(w) * 0.055;
      _nibStage.set(
        lerp(overDipX, _nextPt.x, k),
        lerp(_rimStage.y + 0.008, _nextPt.y, k) + arc,
        lerp(overDipZ, _nextPt.z, k),
      );
      dipWeight = 1 - k;
    }
    lean = lerp(plan.tool.lean, 1.30, dipWeight);
    // Gaze leads the hand slightly to the inkwell and back to the page.
    const gazeToWell = minJerkWindow(u, 0.04, 0.24, 0.68, 0.88);
    _gazePt.lerpVectors(_nextPt, _rimStage, gazeToWell);
    phaseName = u >= 0.32 && u <= 0.52 ? 'dip_pool' : u > 0.52 && u < 0.66 ? 'dip_rim' : 'dip_transfer';
  } else {
    // Thinking pause: nib hovers smoothly 6 mm above the page while head lifts slightly.
    traceTime = seg.traceTime;
    const u = clamp((tc - seg.t0) / Math.max(1e-9, seg.t1 - seg.t0), 0, 1);
    const hover = minJerkWindow(u, 0, 0.22, 0.78, 1);
    writePageToStage(_pageFrame, lerp(seg.fromX, seg.toX, minJerk(u)), plan.surface.surfaceLift + 0.007 * hover, lerp(seg.fromZ, seg.toZ, minJerk(u)), _nibStage);
    _gazePt.copy(_nibStage).addScaledVector(pY, 0.06 * hover);
  }

  // Synchronize ink trace accumulation strictly with `traceTime`.
  if (drive) {
    if (plan.trace) {
      plan.trace.setTime(traceTime);
    } else if (plan.surface.isLegacyFolio && typeof plan.media.userData?.api?.setInk === 'function') {
      const ratio = clamp(traceTime / Math.max(1e-6, plan.traceDuration), 0, 1);
      plan.media.userData.api.setInk(ratio * plan.surface.lines.length);
    }
  }

  // Forearm re-anchor state shapes gentle wrist azimuth without shifting nib contact.
  evalForearmAnchor(plan, traceTime);
  const wristLag = clamp((_nibLocal[0] - _anchorLocal[0]) * 2.2, -0.14, 0.14) * (1 - dipWeight);

  // Pen shaft direction: leans up by `lean` above the page, angled back toward the writer's
  // writing-side shoulder/web, smoothly steeper during inkwell dips.
  const writeLean = clamp(Math.max(lean, 1.04), 0.78, 1.34);
  const cosL = Math.cos(writeLean);
  const sinL = Math.sin(writeLean);
  const az = sideSign * (0.22 - wristLag * 0.4);
  _shaft
    .copy(pY).multiplyScalar(sinL)
    .addScaledVector(pZ, cosL * Math.cos(az))
    .addScaledVector(pX, cosL * Math.sin(az))
    .normalize();

  // `anchor.z` of the pen grip maps to `fit.grip.palm` (~ -Z of hand = toward the writer's wrist).
  // Approaching from the writing side (+sideX, +pZ) orthogonal to `_shaft` keeps `penZ.y >= -0.22`
  // so the wrist sits comfortably above the page while the curled ulnar fingers graze the paper
  // cleanly with zero skin penetration at all figure heights.
  _sideX.copy(pX).multiplyScalar(sideSign);
  _wristRef
    .copy(_sideX).multiplyScalar(0.86)
    .addScaledVector(pZ, 0.46 - wristLag * 0.3)
    .addScaledVector(pY, lerp(0.16, 0.08, dipWeight))
    .normalize();
  _penZ.copy(_wristRef).addScaledVector(_shaft, -_wristRef.dot(_shaft)).normalize();
  _penY.crossVectors(_penZ, _shaft).normalize();
  _mBasis.makeBasis(_shaft, _penY, _penZ);
  _penQuat.setFromRotationMatrix(_mBasis);

  // Place writing instrument so `anchors.nib` lands on `_nibStage` with 0.000 mm error.
  if (drive) {
    alignPropAnchor(plan.pen, plan.tool.nibNode, stage, _nibStage, _penQuat);
    setPropHeld(plan.pen, true);
  }

  // Fit & place the writing hand directly on the pen's contract tripod grip anchor.
  const { fit, drift } = getToolFit(plan, figure);
  const writeH = pose.hands[writeHand];
  if (drive) {
    plan.pen.updateWorldMatrix(true, true);
  }
  _placeOpts.hand = writeHand;
  placeGrasp(writeH, fit, plan.tool.gripAnchor, figure, _placeOpts);
  // Slide the tripod hold gently up the barrel for taller hands / short nib offsets so the
  // curled middle/ring/little fingers clear the page cleanly while remaining within gripReach.
  const minGripAlong = 0.037 * s;
  const gripClimb = Math.max(0, minGripAlong - plan.tool.gripAlong);
  if (gripClimb > 0) {
    writeH.pos[0] += _shaft.x * gripClimb;
    writeH.pos[1] += _shaft.y * gripClimb;
    writeH.pos[2] += _shaft.z * gripClimb;
  }

  // Living tripod micro-articulation while writing (zero allocations, inside calm rates).
  if (isArticulated(figure)) {
    drift.sample(tc, plan.shapeBuf);
    writeH.shape = plan.shapeBuf;
  } else {
    writeH.shape = HAND_PRESETS.writing_pinch;
  }

  const surfaceY = deskTopY ?? (pO.y - 0.014);
  const floor = deskElbowFloor(surfaceY, s);
  writeH.floor = floor;
  writeH.swivel = -0.52;
  writeH.roll = 0;

  // Non-writing steadying hand rests flat on the opposite page margin, sliding subtly down lines.
  // `flat_rest` skin extends 12.5 mm * s below its contact point; lifting contact by 14.8 mm * s
  // places the actual palmar skin flush on the page with zero penetration.
  const flatPalmLift = isArticulated(figure) ? 0.0148 * s : 0.004 * s;
  const lineProgressZ = clamp(_nibLocal[2], plan.surface.bounds.minZ, plan.surface.bounds.maxZ);
  if (plan.surface.hasLeftPage && writeHand === 0) {
    // Open codex: rest left palm on the facing left page.
    nodeStageFrame(plan.surface.pageLeftNode, stage, _pageFrame);
    _steadyPt.copy(_pageFrame.origin)
      .addScaledVector(_pageFrame.x, -plan.surface.width * 0.46)
      .addScaledVector(_pageFrame.y, flatPalmLift)
      .addScaledVector(_pageFrame.z, clamp(lineProgressZ + 0.025, -plan.surface.height * 0.3, plan.surface.height * 0.34));
    _dorsal.copy(_pageFrame.y);
    _fingers.copy(_pageFrame.z).multiplyScalar(-0.88).addScaledVector(_pageFrame.x, 0.47).normalize();
  } else {
    const steadyX = writeHand === 0
      ? Math.min(plan.surface.bounds.minX - 0.025, plan.surface.width * 0.08)
      : Math.max(plan.surface.bounds.maxX + 0.025, plan.surface.width * 0.88);
    const steadyZ = clamp(lineProgressZ + 0.03, plan.surface.bounds.minZ, plan.surface.bounds.maxZ + 0.04);
    writePageToStage(_pageFrame, steadyX, plan.surface.surfaceLift + flatPalmLift, steadyZ, _steadyPt);
    _dorsal.copy(pY);
    _fingers.copy(pZ).multiplyScalar(-0.86).addScaledVector(pX, sideSign * 0.50).normalize();
  }
  handQuatFromDorsalAndFingers(_dorsal, _fingers, _steadyQuat);

  const otherH = pose.hands[otherHand];
  setHandPos(otherH, _steadyPt.x, _steadyPt.y, _steadyPt.z);
  setHandQuat(otherH, _steadyQuat, 1);
  otherH.floor = floor;
  otherH.swivel = -0.54;
  otherH.roll = 0;
  otherH.shape = isArticulated(figure) ? HAND_POSES.flat_rest : HAND_PRESETS.rest_flat;

  // Gentle seated writing lean + wrist-locked breathing + gaze tracking nib / inkwell.
  pose.spine.pitch = (pose.spine.pitch || 0) + 0.14;
  applyReachLean(figure, pose, writeHand, _nibStage, 1, 0.28);
  applyDeskBreath(figure, pose, tc, _breathDesk);
  _gazeOpts.weight = gazeWeight;
  applyGazeToward(figure, pose, _gazePt, _gazeOpts);

  pose.activity = pose._actBuf || (pose._actBuf = { kind: 'writing', phase: '', traceTime: 0, penDown: false, dipWeight: 0 });
  pose.activity.kind = 'writing';
  pose.activity.phase = phaseName;
  pose.activity.traceTime = traceTime;
  pose.activity.penDown = penDown;
  pose.activity.dipWeight = dipWeight;
  return pose;
}

/**
 * Evaluates and applies a handwriting pose directly to `figure`.
 */
export function applyHandwrite(figure, base, opts) {
  return figure.applyPose(poseHandwrite(figure, base, opts));
}

export const WRITING_ACTIVITY_CATALOG = Object.freeze({
  planHandwriting,
  poseHandwrite,
  applyHandwrite,
});
