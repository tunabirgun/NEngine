/**
 * NEngine Seek-Safe Multi-World Scene Director
 *
 * Coordinates multiple worlds inside a single scene graph, switching active
 * visibility per frame, evaluating bounded world-local `tLocal` time, story-
 * motivated orthographic camera choreography, the 13-slot fixed lighting rig,
 * editorial typography overlays, and deterministic 64-bit FNV-1a scene
 * signatures for Forward / Reverse / Seeded-Shuffled seek-parity checks.
 */

import * as T from './three.js';
import { clamp, glide, weightedGlide, createDigest } from './math.js';
import {
  createStageCamera,
  applyCamSpec,
  lerpCamSpec,
  bridgeCamSpec,
  fitCameraToBounds,
  cameraBasis,
  pointsOf,
} from './camera.js';
import { createLightingRig } from './lighting_rig.js';
import {
  STAGE_SLIDE_DIP_CLEARANCE_FRAMES,
  createOverlayComposer,
  validateStageSlideSeparation,
} from './overlay_composer.js';
import { CC_SAFE_RATIO, FPS, resolveTheme } from './env.js';

export const SHOT_TYPES = Object.freeze([
  'establishing',
  'macro_push',
  'lateral_track',
  'vertical_crane',
  'stage_slide',
  'hold',
]);
export const MAX_STATIC_HOLD_SECONDS = 15;
export const MAX_DARK_FRAMES = 8;
export const CAMERA_TRANSITION_MODES = Object.freeze(['cut', 'crane', 'track', 'zoom', 'glide']);

const BAND_CENTRE = (0.07 + CC_SAFE_RATIO - 0.022) / 2;

// ---------------------------------------------------------------------------
// ROOM_CAM Shot Builders
// ---------------------------------------------------------------------------

export const ROOM_CAM = Object.freeze({
  /**
   * Slow arrival framing an entire architectural bay or diorama at 18-24 deg
   * elevation. `offsetX` shifts the stage horizontally (fraction of width)
   * to leave a quiet margin for stationary datelines.
   */
  establishing(
    subject,
    { azimuth = 45, elevation = 21, arc = 6, ease = 1.07, aspect = 16 / 9, offsetX = 0 } = {},
  ) {
    const bounds = subject && subject.isObject3D ? pointsOf(subject) : subject;
    const pan = (spec) => ({ ...spec, shiftX: -offsetX * 2 * spec.halfHeight * aspect });
    const to = fitCameraToBounds(bounds, { azimuth, elevation, aspect });
    const from = fitCameraToBounds(bounds, { azimuth: azimuth - arc, elevation, aspect });
    return {
      type: 'establishing',
      from: pan({ ...from, halfHeight: Math.max(from.halfHeight, to.halfHeight) * ease }),
      to: pan(to),
    };
  },

  /**
   * Intimate push onto a hand, latch, instrument, or specimen centered in the
   * caption-safe band.
   */
  macroPush(from, focus, halfHeight, { azimuth = from.azimuth, elevation = from.elevation } = {}) {
    const { up } = cameraBasis(azimuth, elevation);
    const drop = halfHeight * (1 - 2 * BAND_CENTRE);
    return {
      type: 'macro_push',
      from,
      to: {
        ...from,
        azimuth,
        elevation,
        halfHeight,
        ccMatte: 1,
        shiftX: 0,
        target: [
          focus[0] - up.x * drop,
          focus[1] - up.y * drop,
          focus[2] - up.z * drop,
        ],
      },
    };
  },

  lateralTrack(from, distance) {
    const { right } = cameraBasis(from.azimuth, from.elevation);
    return {
      type: 'lateral_track',
      from,
      to: {
        ...from,
        target: [
          from.target[0] + right.x * distance,
          from.target[1],
          from.target[2] + right.z * distance,
        ],
      },
    };
  },

  verticalCrane(from, rise, elevationDelta = 0) {
    return {
      type: 'vertical_crane',
      from,
      to: {
        ...from,
        target: [from.target[0], from.target[1] + rise, from.target[2]],
        elevation: from.elevation + elevationDelta,
      },
    };
  },

  stageSlide(from, metres) {
    return {
      type: 'stage_slide',
      from,
      to: { ...from, shiftX: (from.shiftX || 0) + metres },
    };
  },

  hold(spec) {
    return { type: 'hold', from: spec, to: spec };
  },
});

export function shotAt(shots, frame) {
  for (const shot of shots) if (frame < shot.end) return shot;
  return shots[shots.length - 1];
}

/**
 * Resolves a smooth intra-world camera transition between `prev.to` and `shot.from`.
 * Opt-in via `shot.transition` or `prev.transitionOut` (`'crane' | 'track' | 'zoom' | 'glide'`).
 * Returns `null` when a hard cut is explicitly requested or no bridge is configured.
 */
export function resolveShotTransition(prev, shot) {
  if (!prev || !shot) return null;
  if (shot.transition === false || shot.transition === 'cut' || shot.transition?.mode === 'cut') {
    return null;
  }

  const explicit = shot.transition && typeof shot.transition === 'object' ? shot.transition : null;
  const rawMode =
    explicit?.mode ??
    (typeof shot.transition === 'string' ? shot.transition : null) ??
    (typeof prev.transitionOut === 'string' &&
    ['crane', 'track', 'zoom', 'glide'].includes(prev.transitionOut)
      ? prev.transitionOut
      : null);

  if (!rawMode || rawMode === 'cut') return null;

  const a = prev.to;
  const b = shot.from;
  const dTarget = Math.hypot(
    b.target[0] - a.target[0],
    b.target[1] - a.target[1],
    b.target[2] - a.target[2],
  );
  const dAz = Math.abs(((((b.azimuth - a.azimuth) % 360) + 540) % 360) - 180);
  const dEl = Math.abs(b.elevation - a.elevation);
  const dHH = Math.abs(Math.log(Math.max(1e-6, b.halfHeight) / Math.max(1e-6, a.halfHeight)));
  const dSh = Math.abs((b.shiftX || 0) - (a.shiftX || 0));

  // Already geometrically continuous at the boundary.
  if (dTarget < 1e-4 && dAz < 1e-3 && dEl < 1e-3 && dHH < 1e-4 && dSh < 1e-4) {
    return null;
  }

  let defaultFrames = 120;
  let defaultArcLift = 0;
  let defaultElevLift = 0;
  let defaultMaxHH = null;

  if (rawMode === 'crane') {
    defaultFrames = clamp(Math.round(114 + dTarget * 12), 114, 156);
    defaultArcLift = dTarget > 1.2 ? clamp((dTarget - 1.0) * 0.045, 0.04, 0.14) : 0;
    defaultElevLift = 1.6;
    defaultMaxHH = 2.85;
  } else if (rawMode === 'track') {
    defaultFrames = clamp(Math.round(118 + dTarget * 14), 120, 174);
    defaultArcLift = dTarget > 1.2 ? clamp((dTarget - 1.0) * 0.055, 0.05, 0.16) : 0;
    defaultElevLift = 0.7;
    defaultMaxHH = 2.85;
  }

  const shotLen = Math.max(0, shot.end - shot.start);
  const delayFrames = Math.max(0, Math.round(explicit?.delayFrames ?? 0));
  const maxAllowed = Math.max(0, Math.floor((shotLen - delayFrames) * 0.35));
  const requestedFrames = Math.max(0, Math.round(explicit?.frames ?? defaultFrames));
  const frames = Math.min(requestedFrames, maxAllowed);
  if (frames < 2) return null;

  return {
    mode: rawMode,
    frames,
    delayFrames,
    arcLift: explicit?.arcLift ?? defaultArcLift,
    elevLift: explicit?.elevLift ?? defaultElevLift,
    maxHalfHeight: explicit?.maxHalfHeight !== undefined ? explicit.maxHalfHeight : defaultMaxHH,
  };
}

export function evaluateShots(shots, frame) {
  if (!shots || !shots.length) {
    throw new RangeError('director: a segment requires at least one shot');
  }
  if (frame <= shots[0].start) return shots[0].from;
  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i];
    if (frame < shot.end) {
      const tr = i > 0 ? resolveShotTransition(shots[i - 1], shot) : null;
      if (tr) {
        const tStart = shot.start + tr.delayFrames;
        const tEnd = tStart + tr.frames;
        if (frame <= tStart) return shots[i - 1].to;
        if (frame < tEnd) {
          return bridgeCamSpec(shots[i - 1].to, shot.from, (frame - tStart) / tr.frames, tr);
        }
        return shot.type === 'hold'
          ? shot.from
          : lerpCamSpec(shot.from, shot.to, weightedGlide(frame, tEnd, shot.end - tEnd));
      }
      return shot.type === 'hold'
        ? shot.from
        : lerpCamSpec(shot.from, shot.to, weightedGlide(frame, shot.start, shot.end - shot.start));
    }
  }
  return shots[shots.length - 1].to;
}

/**
 * Builds dark-out dip envelopes for segment transitions and optional closing
 * fade-out. When passed into `mergeDarkEnvelopes` alongside interlude cards,
 * outgoing dips and subsequent Part Cards fuse into one unbroken obsidian hold
 * with zero incoming-world bleed.
 */
export function buildSegmentDipEnvelopes(timeline, { fadeOutFrames = 0, cards = [] } = {}) {
  const envelopes = [];
  if (!timeline || !timeline.length) return envelopes;
  const totalFrames = timeline[timeline.length - 1].end;

  for (let i = 1; i < timeline.length; i++) {
    const prev = timeline[i - 1];
    const seg = timeline[i];
    if (seg.transition === 'cut') {
      // If a cut lands directly on an interlude card start, anchor darkness at seg.start
      // so the incoming world never flashes during the card's scene-fade lead.
      const startsInterlude = cards.some(
        (c) => (c.type === 'part_card' || c.type === 'fullscreen_words') && c.startFrame === seg.start,
      );
      if (startsInterlude) {
        envelopes.push({
          fadeOutStart: seg.start,
          darkStart: seg.start,
          darkEnd: seg.start,
          fadeInEnd: seg.start,
          outCurve: 'glide',
          inCurve: 'glide',
          kind: 'cut_to_card',
        });
      }
      continue;
    }
    const rampOut = prev.dipFrames ?? 14;
    const darkOut = Math.min(MAX_DARK_FRAMES, prev.darkFrames ?? 4) / 2;
    const rampIn = seg.dipFrames ?? 14;
    const darkIn = Math.min(MAX_DARK_FRAMES, seg.darkFrames ?? 4) / 2;
    envelopes.push({
      fadeOutStart: prev.end - darkOut - rampOut,
      darkStart: prev.end - darkOut,
      darkEnd: seg.start + darkIn,
      fadeInEnd: seg.start + darkIn + rampIn,
      outCurve: 'glide',
      inCurve: 'glide',
      kind: 'segment_dip',
    });
  }

  if (fadeOutFrames > 0) {
    envelopes.push({
      fadeOutStart: totalFrames - 1 - fadeOutFrames,
      darkStart: totalFrames - 1,
      darkEnd: Infinity,
      fadeInEnd: Infinity,
      outCurve: 'glide',
      inCurve: 'glide',
      kind: 'fade_out',
    });
  }
  return envelopes;
}

/**
 * Long locked shots need visible action in every window. Sample the declared
 * subject anchors at 3 Hz in screen space. Depth-only or hidden motion is
 * insufficient. Use only with frame-pure worlds, since this seeks the scene.
 */
function checkLockedAction(shot, fps, playback) {
  if (!playback || !Array.isArray(shot.motionSubjects) || !shot.motionSubjects.length) return false;
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isSafeInteger(shot.start) ||
      !Number.isSafeInteger(shot.end) || shot.end <= shot.start) return false;
  const { camera, evaluate, root } = playback;
  const anchors = shot.motionSubjects.map(name => root.getObjectByName(name));
  if (anchors.some(anchor => !anchor)) return false;
  const count = Math.ceil((shot.end - shot.start) / (fps * MAX_STATIC_HOLD_SECONDS));
  const span = (shot.end - shot.start) / count;
  const projected = new T.Vector3();
  const samples = anchors.map(() => new T.Box2());
  for (let i = 0; i < count; i++) {
    for (const box of samples) box.makeEmpty();
    const stop = shot.start + (i + 1) * span;
    let active = false;
    for (let f = Math.ceil(shot.start + i * span); f < stop; f += Math.max(1, Math.round(fps / 3))) {
      if (evaluate(f).pureCard) continue;
      for (let j = 0; j < anchors.length; j++) {
        let node = anchors[j];
        while (node && node.visible) node = node.parent;
        if (node) continue;
        projected.setFromMatrixPosition(anchors[j].matrixWorld).project(camera);
        if (Math.max(Math.abs(projected.x), Math.abs(projected.y), Math.abs(projected.z)) > 1) continue;
        const box = samples[j];
        box.expandByPoint(projected);
        if (box.max.x - box.min.x >= .01 || box.max.y - box.min.y >= .01) active = true;
      }
      if (active) break;
    }
    if (!active) return false;
  }
  return count > 0;
}

/**
 * Validates camera choreography invariants: known shot types, contiguous shot
 * ranges, establishing elevation bounds, anti-ping-pong zoom, static hold limits,
 * and (when `cards` is provided) >= 48-frame Stage-Slide dip/card separation.
 */
export function validateChoreography(
  segments,
  {
    fps = FPS,
    cards = null,
    fadeOutFrames = 0,
    minSlideDipGap = STAGE_SLIDE_DIP_CLEARANCE_FRAMES,
    playback = null,
  } = {},
) {
  const issues = [];
  for (const seg of segments) {
    const shots = seg.shots || [];
    let still = 0;
    shots.forEach((shot, i) => {
      if (!SHOT_TYPES.includes(shot.type)) {
        issues.push(`${seg.world}: unknown shot type "${shot.type}"`);
      }
      if (i && Math.abs(shot.start - shots[i - 1].end) > 1e-9) {
        issues.push(`${seg.world}: shot ${i} does not follow shot ${i - 1}`);
      }
      if (shot.type === 'establishing' && (shot.to.elevation < 18 || shot.to.elevation > 24)) {
        issues.push(`${seg.world}: establishing elevation ${shot.to.elevation} outside 18-24 deg`);
      }
      const moved = shot.type !== 'hold' && JSON.stringify(shot.from) !== JSON.stringify(shot.to);
      const lockedAction = shot.type === 'hold' && shot.motionSubjects && shot.end - shot.start > fps * MAX_STATIC_HOLD_SECONDS &&
        checkLockedAction(shot, fps, playback);
      still = moved || lockedAction ? 0 : still + (shot.end - shot.start);
      if (still / fps > MAX_STATIC_HOLD_SECONDS) {
        issues.push(
          `${seg.world}: camera static for ${(still / fps).toFixed(1)} s (limit ${MAX_STATIC_HOLD_SECONDS} s)`,
        );
      }
      if (i >= 1) {
        const prev = shots[i - 1];
        const a = Math.log(prev.to.halfHeight / prev.from.halfHeight);
        const b = Math.log(shot.to.halfHeight / shot.from.halfHeight);
        const back = Math.hypot(
          shot.to.target[0] - prev.from.target[0],
          shot.to.target[1] - prev.from.target[1],
          shot.to.target[2] - prev.from.target[2],
        );
        if (Math.abs(a) > 0.08 && Math.abs(a + b) < 0.03 && back < 0.05) {
          issues.push(`${seg.world}: shots ${i - 1} and ${i} ping-pong zoom`);
        }
      }
    });
  }
  if (Array.isArray(cards) && cards.length > 0) {
    const sorted = segments.slice().sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
    const dipEnvelopes = buildSegmentDipEnvelopes(sorted, { fadeOutFrames, cards });
    const slideGuard = validateStageSlideSeparation(cards, {
      dipEnvelopes,
      minGapFrames: minSlideDipGap,
      strict: false,
    });
    for (const issue of slideGuard.issues) {
      issues.push(issue.message);
    }
  }
  return { ok: issues.length === 0, issues };
}

/**
 * Creates a frame-pure multi-world scene director.
 *
 * Options:
 *   { theme = nightStudyTheme, width = 1920, height = 1080, fps = 60,
 *     worlds: [{ name, root, update(ctx), lighting(ctx), mirrors? }],
 *     segments: [{ world, start, end, tOffset?, shots, transition? }],
 *     cards = [], fadeOutFrames = 0, shadows = true,
 *     lighting = null }   // opt-in rig options: { areaLights: 0..4, atmosphere: true }
 */
export function createDirector({
  theme = undefined,
  width = 1920,
  height = 1080,
  fps = FPS,
  worlds,
  segments,
  cards = [],
  fadeOutFrames = 0,
  shadows = true,
  lighting = null,
  loop = false,
  minSlideDipGap = STAGE_SLIDE_DIP_CLEARANCE_FRAMES,
  strictStageSlideGap = false,
  warnStageSlideGap = true,
}) {
  const resolvedTheme = resolveTheme(theme);
  const scene = new T.Scene();
  scene.background = new T.Color(resolvedTheme.palette.ground);

  const rig = createLightingRig({ shadows, ...(lighting || {}) });
  scene.add(rig.group);

  const byName = new Map();
  for (const world of worlds) {
    if (byName.has(world.name)) {
      throw new RangeError(`director: duplicate world "${world.name}"`);
    }
    byName.set(world.name, world);
    scene.add(world.root);
    world.root.visible = false;
  }

  const timeline = segments.slice().sort((a, b) => a.start - b.start);
  timeline.forEach((seg, i) => {
    if (!byName.has(seg.world)) {
      throw new RangeError(`director: segment references unknown world "${seg.world}"`);
    }
    if (i && seg.start !== timeline[i - 1].end) {
      throw new RangeError('director: segments must be contiguous');
    }
  });

  const totalFrames = timeline[timeline.length - 1].end;
  const aspect = width / height;
  const camera = createStageCamera();
  const segmentDipEnvelopes = buildSegmentDipEnvelopes(timeline, { fadeOutFrames, cards });
  const overlay = createOverlayComposer({
    width,
    height,
    theme: resolvedTheme,
    cards,
    dipEnvelopes: segmentDipEnvelopes,
    minSlideDipGap,
    strictStageSlideGap,
    warn: warnStageSlideGap,
  });
  let last = null;

  function segmentAt(frame) {
    for (const seg of timeline) if (frame < seg.end) return seg;
    return timeline[timeline.length - 1];
  }

  function shotIndexAt(shots, frame) {
    for (let i = 0; i < shots.length; i++) if (frame < shots[i].end) return i;
    return shots.length - 1;
  }

  function segmentShutterInfo(frame) {
    const seg = segmentAt(frame);
    const shotIdx = shotIndexAt(seg.shots, frame);
    const shot = seg.shots[shotIdx];
    const segLoops = Boolean(seg.loop || (loop && timeline.length === 1));
    const joinCut =
      seg.shots.length > 1 &&
      !resolveShotTransition(seg.shots[seg.shots.length - 1], seg.shots[0]);
    const wraps = segLoops && !joinCut;
    const prevCut = shotIdx > 0 && !resolveShotTransition(seg.shots[shotIdx - 1], shot);
    const nextCut =
      shotIdx + 1 < seg.shots.length && !resolveShotTransition(shot, seg.shots[shotIdx + 1]);
    const minF = prevCut ? shot.start : (wraps && shotIdx === 0 ? -Infinity : seg.start);
    const maxF = nextCut
      ? Math.max(shot.start, shot.end - 1)
      : (wraps && shotIdx === seg.shots.length - 1 ? Infinity : Math.max(seg.start, seg.end - 1));
    return { seg, shotIdx, shot, wraps, minF, maxF };
  }

  /**
   * Computes the continuous frame interval `[start, end]` sampled by a shutter of
   * length `shutter` around integer `frame`. Looped films wrap seamlessly across
   * frame 0 and the end; non-looped films and hard scene/camera cuts stay inside
   * the shot by opening one-sided at the first frame and closing one-sided at the last.
   */
  function shutterWindow(frameRaw, shutter) {
    const frame = clamp(Math.round(frameRaw), 0, totalFrames - 1);
    if (!(shutter > 0)) return { start: frame, end: frame, wraps: false };
    const { wraps, minF, maxF } = segmentShutterInfo(frame);
    let start = frame - 0.5 * shutter;
    let end = frame + 0.5 * shutter;
    if (start < minF) {
      start = minF;
      end = Math.min(maxF, minF + shutter);
    } else if (end > maxF) {
      end = maxF;
      start = Math.max(minF, maxF - shutter);
    }
    return { start, end, wraps };
  }

  function evaluate(frameRaw, { moment = 0 } = {}) {
    if (typeof moment !== 'number' || !Number.isFinite(moment)) {
      throw new RangeError(`director.evaluate: moment must be a finite number (got ${moment})`);
    }
    const frame = clamp(Math.round(frameRaw), 0, totalFrames - 1);
    const { seg, shot, wraps, minF, maxF } = segmentShutterInfo(frame);
    const world = byName.get(seg.world);

    for (const w of worlds) w.root.visible = w === world;

    let poseFrame = frame;
    let camFrame = frame;
    if (moment !== 0) {
      const raw = frame + moment;
      if (wraps && raw >= minF && raw <= maxF) {
        const len = Math.max(1, seg.end - seg.start);
        poseFrame = seg.start + ((((raw - seg.start) % len) + len) % len);
        camFrame = poseFrame;
      } else {
        poseFrame = clamp(raw, Math.max(seg.start, minF), Math.min(Math.max(seg.start, seg.end - 1e-6), maxF));
        camFrame = poseFrame;
      }
    }

    const ctx = {
      frame: poseFrame,
      fLocal: poseFrame - seg.start,
      tLocal: (seg.tOffset || 0) + (poseFrame - seg.start) / fps,
      u: (poseFrame - seg.start) / Math.max(1, seg.end - seg.start),
      fps,
      segment: seg,
    };

    world.update(ctx);
    const board = overlay.update(frame);
    const spec = { ...evaluateShots(seg.shots, camFrame) };
    // Convert editorial 4K-reference stage slide into an orthographic frustum pan in metres.
    spec.shiftX = (spec.shiftX || 0) - (board.stageShiftPx / 3840) * (2 * spec.halfHeight * aspect);
    applyCamSpec(camera, spec, aspect);

    // Update only the active world and rig hierarchies (skip hidden worlds).
    world.root.updateMatrixWorld(true);
    rig.apply(world.lighting(ctx), { focus: spec.target, tLocal: ctx.tLocal });

    // Unified merged envelope: segment dips + Part Card / interlude holds never fight or bleed.
    const dip = clamp(1 - board.stageVisibility);

    last = {
      frame,
      world,
      segment: seg,
      shot,
      subjects: shot.subjects || null,
      ctx,
      camSpec: spec,
      dip,
      ccMatte: spec.ccMatte || 0,
      overlay: board,
      pureCard: board.pureCard || dip >= 1 - 1e-9,
      mirrors: world.mirrors || [],
    };
    return last;
  }

  /**
   * Streaming 64-bit FNV-1a digest of every visible transform, dynamic vertex
   * buffer, emitter intensity, light/FX state, camera matrix, dip, and overlay.
   */
  function signature(frame) {
    if (frame !== undefined) evaluate(frame);
    const digest = createDigest();
    const visit = (o) => {
      if (!o.visible) return;
      if (o.userData?.figure?.garments?.resting === true || o.userData?.nxGarments?.resting === true) {
        const who = o.userData.figure?.name || o.userData.nxFigureName || o.name || 'unnamed figure';
        throw new Error(
          `computeSceneSignature: clothes of ${who} are resting (frozen inside restClothes() / garments.rest()). ` +
          'Run checks that read drawn clothes outside restClothes() so garments drape for each pose.',
        );
      }
      digest.mixArray(o.matrixWorld.elements);
      if (o.isMesh) {
        const mat = o.material;
        if (mat?.emissiveIntensity !== undefined) digest.mix(mat.emissiveIntensity);
        if (mat?.opacity !== undefined) digest.mix(mat.opacity);
        if (o.userData.nxDynamicGeometry && o.geometry?.attributes?.position) {
          digest.mixArray(o.geometry.attributes.position.array);
        }
      }
      for (const child of o.children) visit(child);
    };
    visit(scene);
    rig.mixInto(digest);
    digest.mixArray(camera.matrixWorld.elements);
    digest.mixArray(camera.projectionMatrix.elements);
    digest.mix(last.dip);
    digest.mix(last.ccMatte);
    digest.mix(last.overlay.stageShiftPx);
    digest.mix(last.overlay.stageVisibility);
    digest.mixBytes(last.overlay.key);
    digest.mixBytes(last.world.name);
    return digest.hex();
  }

  const choreography = validateChoreography(timeline, { fps, playback: { camera, evaluate, root: scene } });
  if (last) evaluate(timeline[0].start);

  return {
    scene,
    camera,
    rig,
    overlay,
    theme: resolvedTheme,
    worlds,
    timeline,
    totalFrames,
    fps,
    width,
    height,
    aspect,
    loop: Boolean(loop),
    choreography,
    stageSlideGuard: overlay.stageSlideGuard,
    dipEnvelopes: overlay.mergedEnvelopes,
    evaluate,
    shutterWindow,
    signature,
    segmentAt,
    worldByName: (name) => byName.get(name),
    get state() {
      return last;
    },
  };
}

export function computeSceneSignature(director, frame) {
  return director.signature(frame);
}
