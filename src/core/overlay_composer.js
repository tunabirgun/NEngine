/**
 * NEngine GPU-Resident Editorial Typography Overlay Composer
 *
 * Renders editorial plates (`part_card`, `dateline`, `quote`, `kinetic`,
 * `fullscreen_words`) onto an offscreen Canvas2D and uploads a dirty-cached
 * `THREE.CanvasTexture` to the GPU display pass. Held frames reuse the texture
 * already resident on the GPU with zero redraws.
 *
 * All layout measurements use 4K reference pixels scaled by `height / 2160`.
 * Runs headlessly in Node.js (without Canvas2D) to evaluate timing, layout
 * cache keys, stage slide shifts, and pure-card fast-path visibility.
 */

import * as T from './three.js';
import { clamp, glide, weightedGlide, cosEase } from './math.js';
import { resolveTheme } from './env.js';

export const PART_CARD_FRAMES = 220;
export const MAX_DATELINES = 6;
export const STAGE_SLIDE_DIP_CLEARANCE_FRAMES = 48;
export const CARD_TYPES = Object.freeze([
  'part_card',
  'dateline',
  'quote',
  'kinetic',
  'fullscreen_words',
]);
export const KINETIC_MODES = Object.freeze(['split', 'swap', 'reveal_clause']);

export const OVERLAY_BEATS = Object.freeze({
  sceneFade: 16,
  textFade: 22,
  plateIn: 26,
  plateOut: 22,
  leadIn: 36,
  slideIn: 34,
  slideOut: 36,
});
const BEATS = OVERLAY_BEATS;
const SLIDE_MIN = 360;
const SLIDE_MAX = 560;

const isInterlude = (card) => card.type === 'part_card' || card.type === 'fullscreen_words';
const hasStageSlide = (card) =>
  (card.type === 'quote' || card.type === 'kinetic') && card.slideStage !== false;

/**
 * Builds dark-out envelopes for every interlude card (`part_card` or `fullscreen_words`).
 * Each envelope describes:
 *   - fadeOutStart -> darkStart: stage dims from 1 -> 0
 *   - darkStart -> darkEnd: stage held at exact 0.0 (pure obsidian)
 *   - darkEnd -> fadeInEnd: stage fades back in 0 -> 1 (Infinity when `holdDark`)
 */
export function buildInterludeEnvelopes(cards = []) {
  const envelopes = [];
  for (const card of cards) {
    if (!isInterlude(card)) continue;
    const holdDark = Boolean(card.holdDark);
    const startFromDark = Boolean(card.startFromDark);
    const fadeOutStart = card.startFrame;
    const darkStart = startFromDark
      ? card.startFrame
      : Math.min(card.startFrame + BEATS.sceneFade, card.endFrame);
    const darkEnd = holdDark
      ? Infinity
      : Math.max(darkStart, card.endFrame - BEATS.sceneFade);
    const fadeInEnd = holdDark ? Infinity : card.endFrame;
    envelopes.push({
      fadeOutStart,
      darkStart,
      darkEnd,
      fadeInEnd,
      outCurve: 'cos',
      inCurve: 'cos',
      kind: card.type,
    });
  }
  return envelopes;
}

/**
 * Merges overlapping or abutting dark envelopes (segment dips, fade-outs, and
 * interlude cards) into sorted disjoint envelopes so incoming worlds NEVER
 * bleed through between an outgoing dip and a subsequent Part Card or interlude.
 */
export function mergeDarkEnvelopes(envelopes = []) {
  if (!envelopes || envelopes.length === 0) return [];
  const sorted = envelopes
    .filter(Boolean)
    .map((e) => ({
      fadeOutStart: e.fadeOutStart,
      darkStart: e.darkStart,
      darkEnd: e.darkEnd,
      fadeInEnd: e.fadeInEnd,
      outCurve: e.outCurve || 'cos',
      inCurve: e.inCurve || 'cos',
      kind: e.kind || 'dip',
    }))
    .sort((a, b) => a.fadeOutStart - b.fadeOutStart || a.darkStart - b.darkStart);

  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i];
    const cur = merged[merged.length - 1];
    if (next.fadeOutStart <= cur.fadeInEnd) {
      if (next.darkStart < cur.darkStart) {
        cur.darkStart = next.darkStart;
        if (next.fadeOutStart === cur.fadeOutStart) cur.outCurve = next.outCurve;
      }
      if (next.darkEnd > cur.darkEnd) {
        cur.darkEnd = next.darkEnd;
      }
      if (next.fadeInEnd >= cur.fadeInEnd) {
        cur.fadeInEnd = next.fadeInEnd;
        cur.inCurve = next.inCurve;
      }
      if (cur.kind !== next.kind && !cur.kind.includes(next.kind)) {
        cur.kind = `${cur.kind}+${next.kind}`;
      }
    } else {
      merged.push(next);
    }
  }
  return merged;
}

/**
 * Evaluates merged dark envelopes at `frame`, returning dip opacity in `[0, 1]`
 * (`0` = fully visible 3D stage, `1` = pure obsidian canvas).
 */
export function evaluateDarkEnvelopes(mergedEnvelopes, frame) {
  let dip = 0;
  for (let i = 0; i < mergedEnvelopes.length; i++) {
    const env = mergedEnvelopes[i];
    if (frame < env.fadeOutStart) break;
    if (frame > env.fadeInEnd) continue;
    let d = 0;
    if (frame <= env.fadeOutStart) {
      d = env.fadeOutStart === env.darkStart ? 1 : 0;
    } else if (frame < env.darkStart) {
      const u = (frame - env.fadeOutStart) / Math.max(1e-9, env.darkStart - env.fadeOutStart);
      d = env.outCurve === 'cos' ? cosEase(u) : glide(0, 1, u);
    } else if (frame <= env.darkEnd) {
      d = 1;
    } else if (frame < env.fadeInEnd) {
      const u = (frame - env.darkEnd) / Math.max(1e-9, env.fadeInEnd - env.darkEnd);
      d = 1 - (env.inCurve === 'cos' ? cosEase(u) : glide(0, 1, u));
    }
    if (d > dip) dip = d;
  }
  return clamp(dip);
}

/**
 * Validates that every Stage-Slide plate (`quote` or `kinetic` with
 * `slideStage !== false`) settles at least `minGapFrames` (default 48) clear of
 * any subsequent dip, interlude card, or following editorial card.
 */
export function validateStageSlideSeparation(
  cards = [],
  {
    dipEnvelopes = [],
    minGapFrames = STAGE_SLIDE_DIP_CLEARANCE_FRAMES,
    strict = false,
  } = {},
) {
  const issues = [];
  const darkEvents = mergeDarkEnvelopes([
    ...dipEnvelopes,
    ...buildInterludeEnvelopes(cards),
  ]);

  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (!hasStageSlide(card)) continue;
    const slideStartFrame = card.startFrame - BEATS.leadIn;
    const settleFrame = card.endFrame - 2 + BEATS.slideOut;

    // 1. Check against ALL dark envelopes (segment dips / fade-outs / interlude cards):
    //    - Reject ANY overlap with an earlier dark envelope (active or slide lead-in window).
    //    - Require >= minGapFrames clearance after settleFrame before the earliest subsequent dark envelope.
    let checkedSubsequentDark = false;
    for (let j = 0; j < darkEvents.length; j++) {
      const env = darkEvents[j];
      if (env.fadeOutStart < card.startFrame) {
        if (env.fadeInEnd > slideStartFrame) {
          const gapFrames = slideStartFrame - env.fadeInEnd;
          issues.push({
            cardIndex: i,
            cardType: card.type,
            cardStartFrame: card.startFrame,
            cardEndFrame: card.endFrame,
            slideStartFrame,
            settleFrame,
            targetKind: env.kind,
            targetFrame: env.fadeInEnd,
            gapFrames,
            requiredFrames: 0,
            message: `Stage-Slide ${card.type} (f${card.startFrame}..${card.endFrame}, slide window f${slideStartFrame}..${settleFrame}) overlaps earlier ${env.kind} (f${env.fadeOutStart}..${env.fadeInEnd}) by ${-gapFrames} frames`,
          });
        }
        continue;
      }
      if (checkedSubsequentDark) continue;
      checkedSubsequentDark = true;
      const gapFrames = env.fadeOutStart - settleFrame;
      if (gapFrames < minGapFrames) {
        issues.push({
          cardIndex: i,
          cardType: card.type,
          cardStartFrame: card.startFrame,
          cardEndFrame: card.endFrame,
          slideStartFrame,
          settleFrame,
          targetKind: env.kind,
          targetFrame: env.fadeOutStart,
          gapFrames,
          requiredFrames: minGapFrames,
          message: `Stage-Slide ${card.type} (f${card.startFrame}..${card.endFrame}, settles at f${settleFrame}) has only ${gapFrames} frames before subsequent ${env.kind} at f${env.fadeOutStart}; >= ${minGapFrames} frames required`,
        });
      }
    }

    // 2. Check against any other non-interlude card whose window overlaps or encroaches.
    for (let j = 0; j < cards.length; j++) {
      if (j === i) continue;
      const other = cards[j];
      if (isInterlude(other)) continue;
      if (other.startFrame < card.startFrame) {
        // Earlier Stage-Slide cards already check `card` in their own subsequent-card pass;
        // check earlier non-Stage-Slide cards (e.g. dateline) so overlaps are never missed.
        if (!hasStageSlide(other) && other.endFrame > slideStartFrame) {
          const gapFrames = slideStartFrame - other.endFrame;
          issues.push({
            cardIndex: i,
            cardType: card.type,
            cardStartFrame: card.startFrame,
            cardEndFrame: card.endFrame,
            slideStartFrame,
            settleFrame,
            targetKind: other.type,
            targetFrame: other.endFrame,
            gapFrames,
            requiredFrames: 0,
            message: `Stage-Slide ${card.type} (f${card.startFrame}..${card.endFrame}, slide window f${slideStartFrame}..${settleFrame}) overlaps earlier ${other.type} (f${other.startFrame}..${other.endFrame}) by ${-gapFrames} frames`,
          });
        }
        continue;
      }
      const targetFrame = hasStageSlide(other)
        ? other.startFrame - BEATS.leadIn
        : other.startFrame;
      const gapFrames = targetFrame - settleFrame;
      if (gapFrames < minGapFrames) {
        issues.push({
          cardIndex: i,
          cardType: card.type,
          cardStartFrame: card.startFrame,
          cardEndFrame: card.endFrame,
          slideStartFrame,
          settleFrame,
          targetKind: other.type,
          targetFrame,
          gapFrames,
          requiredFrames: minGapFrames,
          message: `Stage-Slide ${card.type} (f${card.startFrame}..${card.endFrame}, settles at f${settleFrame}) has only ${gapFrames} frames before subsequent ${other.type} at f${targetFrame}; >= ${minGapFrames} frames required`,
        });
      }
    }
  }

  const report = { ok: issues.length === 0, minGapFrames, issues };
  if (strict && !report.ok) {
    throw new RangeError(
      `overlay: Stage-Slide separation guard failed: ${issues.map((x) => x.message).join('; ')}`,
    );
  }
  return report;
}

/**
 * Validates an editorial card list against timing and exclusivity invariants.
 */
export function validateCards(
  cards,
  {
    dipEnvelopes = [],
    minSlideDipGap = STAGE_SLIDE_DIP_CLEARANCE_FRAMES,
    strictStageSlideGap = false,
    onWarn = null,
  } = {},
) {
  let datelines = 0;
  for (const card of cards) {
    if (!CARD_TYPES.includes(card.type)) {
      throw new RangeError(`overlay: unknown card type "${card.type}"`);
    }
    if (!(card.endFrame > card.startFrame)) {
      throw new RangeError('overlay: card requires endFrame > startFrame');
    }
    if (card.type === 'dateline') datelines++;
    if (card.type === 'kinetic' && !KINETIC_MODES.includes(card.mode)) {
      throw new RangeError(`overlay: unknown kinetic mode "${card.mode}"`);
    }
  }
  if (datelines > MAX_DATELINES) {
    throw new RangeError(`overlay: ${datelines} datelines exceeds limit of ${MAX_DATELINES}`);
  }
  const fullscreens = cards.filter((c) => c.type === 'fullscreen_words');
  for (const fs of fullscreens) {
    if (cards.some((c) => c !== fs && c.startFrame < fs.endFrame && c.endFrame > fs.startFrame)) {
      throw new RangeError('overlay: fullscreen_words cards must exclusively own their frames');
    }
  }
  const slideGuard = validateStageSlideSeparation(cards, {
    dipEnvelopes,
    minGapFrames: minSlideDipGap,
    strict: strictStageSlideGap,
  });
  if (!slideGuard.ok && typeof onWarn === 'function') {
    for (const issue of slideGuard.issues) onWarn(issue.message, issue);
  }
  return true;
}

/**
 * Horizontal stage slide in 4K reference pixels for `quote` and `kinetic`
 * plates (never applied to stationary `dateline` plaques or interlude cards).
 * Anticipates plate appearance and settles smoothly before text appears.
 */
export function evaluateEditorialStageShift(cards, frame) {
  let total = 0;
  for (const card of cards) {
    if (!hasStageSlide(card)) continue;
    const start = card.startFrame - BEATS.leadIn;
    const out = card.endFrame - 2;
    if (frame < start || frame > out + BEATS.slideOut) continue;
    const env = clamp(
      weightedGlide(frame, start, BEATS.slideIn) *
        (1 - weightedGlide(frame, out, BEATS.slideOut)),
    );
    const dir = card.side === 'left' ? 1 : -1;
    total += dir * clamp(card.slidePx ?? 480, SLIDE_MIN, SLIDE_MAX) * env;
  }
  return clamp(total, -SLIDE_MAX, SLIDE_MAX);
}

/**
 * Returns 1 while the 3D scene is visible and 0 while an interlude card
 * (`part_card` or `fullscreen_words`) or merged dip envelope owns the frame.
 */
export function evaluateStageVisibility(cards, frame, dipEnvelopes = []) {
  const merged = mergeDarkEnvelopes([
    ...dipEnvelopes,
    ...buildInterludeEnvelopes(cards),
  ]);
  return clamp(1 - evaluateDarkEnvelopes(merged, frame));
}

function cardState(card, frame) {
  if (frame < card.startFrame || frame > card.endFrame) return null;
  const lead = isInterlude(card) ? BEATS.sceneFade : 0;
  const fadeIn = isInterlude(card) ? BEATS.textFade : BEATS.plateIn;
  const fadeOut = isInterlude(card) ? BEATS.textFade : BEATS.plateOut;
  const a = cosEase((frame - card.startFrame - lead) / fadeIn);
  const b = cosEase((frame - (card.endFrame - lead - fadeOut)) / fadeOut);
  const alpha = clamp(a * (1 - b));
  if (alpha <= 0) return null;
  const span = Math.max(1, card.endFrame - card.startFrame - 2 * lead);
  return { alpha, progress: clamp((frame - card.startFrame - lead) / span), reveal: a, frame };
}

function wrapText(ctx, text, maxWidth) {
  const paragraphs = String(text).split(/\r?\n/);
  const lines = [];
  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

function fullscreenWordReveal(card, st, i, n) {
  const timings = Array.isArray(card.wordTimings) ? card.wordTimings : null;
  if (timings && timings[i] && Number.isFinite(timings[i].startFrame) && Number.isFinite(st.frame)) {
    const wStart = timings[i].startFrame;
    const wFade = Math.max(6, Math.min(14, (timings[i].endFrame ?? wStart + 10) - wStart));
    return cosEase(clamp((st.frame - wStart) / wFade));
  }
  return cosEase(clamp(st.progress * (n + 1.2) * 1.4 - i * 0.9));
}

function cardVisualKey(card, idx, st) {
  const a = Math.round(st.alpha * 255);
  const r = Math.round(st.reveal * 255);
  if (card.type === 'dateline' || card.type === 'part_card' || card.type === 'quote') {
    // Only alpha and reveal affect drawn pixels; omit raw progress so steady hold
    // plateaus (alpha === 1, reveal === 1) render once instead of redrawing every frame.
    return `${idx}:${a}:${r}`;
  }
  if (card.type === 'kinetic') {
    const p = st.progress;
    let k;
    if (card.mode === 'split') k = cosEase(clamp((p - 0.12) / 0.3));
    else if (card.mode === 'swap') k = cosEase(clamp((p - 0.42) / 0.22));
    else k = cosEase(clamp((p - 0.3) / 0.34));
    return `${idx}:${a}:${r}:${Math.round(k * 2000)}`;
  }
  if (card.type === 'fullscreen_words') {
    const n = Math.max(1, (card.words || []).length);
    const ks = [];
    for (let i = 0; i < n; i++) {
      ks.push(Math.round(fullscreenWordReveal(card, st, i, n) * 255));
    }
    return `${idx}:${a}:${ks.join(',')}`;
  }
  return `${idx}:${a}:${Math.round(st.progress * 2000)}:${r}`;
}

/**
 * Creates a dirty-cached GPU overlay composer.
 *
 * Options:
 *   { width, height, theme = nightStudyTheme, cards = [], dipEnvelopes = [],
 *     minSlideDipGap = 48, strictStageSlideGap = false, warn = true }
 */
export function createOverlayComposer({
  width,
  height,
  theme = undefined,
  cards = [],
  dipEnvelopes = [],
  minSlideDipGap = STAGE_SLIDE_DIP_CLEARANCE_FRAMES,
  strictStageSlideGap = false,
  warn = true,
}) {
  validateCards(cards, {
    dipEnvelopes,
    minSlideDipGap,
    strictStageSlideGap,
    onWarn:
      typeof warn === 'function'
        ? warn
        : warn
          ? (msg) => console.warn(`[nengine:overlay] ${msg}`)
          : null,
  });
  const stageSlideGuard = validateStageSlideSeparation(cards, {
    dipEnvelopes,
    minGapFrames: minSlideDipGap,
    strict: false,
  });
  const mergedEnvelopes = mergeDarkEnvelopes([
    ...dipEnvelopes,
    ...buildInterludeEnvelopes(cards),
  ]);
  const resolved = resolveTheme(theme);
  const S = height / 2160;
  const ink = resolved.typography?.spokenColor ?? resolved.palette.ink;
  const muted = resolved.typography?.unspokenColor ?? resolved.palette.mutedText ?? resolved.palette.lit;
  const accent = resolved.typography?.accentColor ?? resolved.palette.accent;
  const fontFamily = resolved.typography?.fontFamily ?? "'EB Garamond', Georgia, serif";

  let canvas = null;
  let ctx = null;
  let texture = null;

  if (typeof OffscreenCanvas !== 'undefined') {
    canvas = new OffscreenCanvas(width, height);
  } else if (typeof document !== 'undefined') {
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
  }

  if (canvas) {
    ctx = canvas.getContext('2d');
    texture = new T.CanvasTexture(canvas);
    texture.colorSpace = T.NoColorSpace;
    texture.minFilter = T.LinearFilter;
    texture.magFilter = T.LinearFilter;
    texture.generateMipmaps = false;
    texture.premultiplyAlpha = true;
  }

  const px = (v) => Math.round(v * S);
  const font = (size, weight = 500, italic = false) =>
    `${italic ? 'italic ' : ''}${weight} ${px(size)}px ${fontFamily}`;

  let lastKey = null;
  let redraws = 0;

  function drawPartCard(card, st) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const cx = width / 2;
    const cy = height / 2;
    ctx.globalAlpha = st.alpha;
    ctx.fillStyle = muted;
    ctx.font = font(54, 500, true);
    ctx.fillText(card.kicker || '', cx, cy - px(74));
    ctx.fillStyle = ink;
    ctx.font = font(132, 500);

    const title = card.title || '';
    const w = ctx.measureText(title).width;
    const reveal = clamp(st.reveal * 1.15);
    ctx.save();
    ctx.beginPath();
    ctx.rect(cx - w / 2 - px(8), cy - px(40), (w + px(16)) * reveal, px(200));
    ctx.clip();
    ctx.fillText(title, cx, cy + px(96));
    ctx.restore();

    ctx.fillStyle = accent;
    ctx.fillRect(cx - px(60) * reveal, cy + px(150), px(120) * reveal, Math.max(1, px(3)));
  }

  function drawSideVeil(side, alpha) {
    if (!(alpha > 1e-3)) return;
    const left = side === 'left';
    const x0 = left ? 0 : width;
    const x1 = left ? Math.round(width * 0.54) : Math.round(width * 0.46);
    const grad = ctx.createLinearGradient(x0, 0, x1, 0);
    grad.addColorStop(0.0, 'rgba(20, 17, 14, 0.96)');
    grad.addColorStop(0.58, 'rgba(20, 17, 14, 0.90)');
    grad.addColorStop(0.80, 'rgba(20, 17, 14, 0.52)');
    grad.addColorStop(1.0, 'rgba(20, 17, 14, 0.0)');
    ctx.save();
    ctx.globalAlpha = clamp(alpha);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  function drawDatelineVeil(x, y, alpha) {
    if (!(alpha > 1e-3)) return;
    const cx = x + px(190);
    const cy = y + px(8);
    const rx = px(440);
    const ry = px(210);
    ctx.save();
    ctx.globalAlpha = clamp(alpha);
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    const grad = ctx.createRadialGradient(0, 0, rx * 0.16, 0, 0, rx);
    grad.addColorStop(0.0, 'rgba(20, 17, 14, 0.86)');
    grad.addColorStop(0.55, 'rgba(20, 17, 14, 0.62)');
    grad.addColorStop(1.0, 'rgba(20, 17, 14, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawDateline(card, st) {
    // Stationary plaque in the middle-left margin: spine rule at x = 954, y = 1040 (4K ref).
    const x = px(954);
    const y = px(1040);
    if (card.veil !== false) drawDatelineVeil(x, y, st.alpha);
    ctx.globalAlpha = st.alpha;
    ctx.fillStyle = accent;
    ctx.fillRect(x, y - px(58), Math.max(1, px(4)), px(116) * clamp(st.reveal * 1.2));
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = ink;
    ctx.font = font(64, 520);
    ctx.fillText(card.place || '', x + px(34), y + px(2));
    ctx.fillStyle = muted;
    ctx.font = font(44, 500, true);
    ctx.fillText(card.date || '', x + px(34), y + px(56));
  }

  function plateOrigin(card) {
    const left = card.side === 'left';
    return { x: px(left ? 240 : 2520), maxW: px(1044) };
  }

  function drawQuote(card, st) {
    const { x, maxW } = plateOrigin(card);
    if (card.veil !== false) drawSideVeil(card.side, st.alpha);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = font(60, 520, true);
    const lines = wrapText(ctx, card.text || '', maxW);
    const lh = px(84);
    const block = lines.length * lh + px(70);
    const top = Math.round(height * 0.42 - block / 2);

    ctx.globalAlpha = st.alpha;
    ctx.fillStyle = accent;
    ctx.fillRect(x, top - px(46), Math.max(1, px(4)), block * clamp(st.reveal * 1.2));
    ctx.fillStyle = ink;
    lines.forEach((line, i) => {
      ctx.globalAlpha = st.alpha * clamp(st.reveal * (lines.length + 1) - i);
      ctx.fillText(line, x + px(40), top + i * lh);
    });
    ctx.globalAlpha = st.alpha * clamp(st.reveal * 2 - 1);
    ctx.fillStyle = muted;
    ctx.font = font(40, 500);
    ctx.fillText(card.attribution || '', x + px(40), top + lines.length * lh + px(18));
  }

  function drawKinetic(card, st) {
    const { x } = plateOrigin(card);
    if (card.veil !== false) drawSideVeil(card.side, st.alpha);
    const [a = '', b = ''] = card.lines || [];
    const y = Math.round(height * 0.4);
    const lh = px(118);
    const p = st.progress;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = font(96, 520);
    ctx.globalAlpha = st.alpha;
    ctx.fillStyle = accent;
    ctx.fillRect(x, y - px(96), Math.max(1, px(4)), px(250) * clamp(st.reveal * 1.2));
    const tx = x + px(40);

    if (card.mode === 'split') {
      const open = cosEase(clamp((p - 0.12) / 0.3));
      ctx.fillStyle = ink;
      ctx.fillText(a, tx, y + lh * 0.5 - lh * 0.5 * open);
      ctx.globalAlpha = st.alpha * open;
      ctx.fillStyle = card.accent === false ? ink : accent;
      ctx.fillText(b, tx, y + lh * 0.5 + lh * 0.5 * open);
    } else if (card.mode === 'swap') {
      const k = cosEase(clamp((p - 0.42) / 0.22));
      ctx.fillStyle = muted;
      ctx.globalAlpha = st.alpha * (1 - k);
      ctx.fillText(a, tx, y - px(24) * k);
      ctx.fillStyle = ink;
      ctx.globalAlpha = st.alpha * k;
      ctx.fillText(b, tx, y + px(24) * (1 - k));
    } else {
      ctx.fillStyle = ink;
      ctx.fillText(a, tx, y);
      const w = ctx.measureText(b).width;
      const k = cosEase(clamp((p - 0.3) / 0.34));
      ctx.save();
      ctx.beginPath();
      ctx.rect(tx, y + px(20), w * k + 1, lh * 1.2);
      ctx.clip();
      ctx.fillStyle = card.accent === false ? ink : accent;
      ctx.fillText(b, tx, y + lh);
      ctx.restore();
    }
  }

  function drawFullscreenWords(card, st) {
    const words = card.words || [];
    const n = Math.max(1, words.length);
    const timings = Array.isArray(card.wordTimings) ? card.wordTimings : null;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const fontSize = n > 5 ? 124 : 150;
    ctx.font = font(fontSize, 500);
    const gap = px(n > 5 ? 36 : 46);
    const widths = words.map((w) => ctx.measureText(w).width);
    const totalW = widths.reduce((s, w) => s + w, 0) + gap * (n - 1);
    const maxLineW = width * 0.78;

    // Partition into balanced centered lines whenever a slogan exceeds safe width,
    // regardless of word count (including 2-3 wide words on portrait 1080x1920 frames).
    const maxWordW = widths.reduce((m, w) => Math.max(m, w), 0);
    let activeFontSize = fontSize;
    let activeGap = gap;
    let activeWidths = widths;
    if (maxWordW > maxLineW && maxWordW > 0) {
      const shrink = maxLineW / maxWordW;
      activeFontSize = Math.max(36, Math.floor(fontSize * shrink));
      ctx.font = font(activeFontSize, 500);
      activeWidths = words.map((w) => ctx.measureText(w).width);
      while (activeFontSize > 36 && activeWidths.some((w) => w > maxLineW)) {
        activeFontSize--;
        ctx.font = font(activeFontSize, 500);
        activeWidths = words.map((w) => ctx.measureText(w).width);
      }
      activeGap = px(Math.max(14, Math.round((n > 5 ? 36 : 46) * (activeFontSize / fontSize))));
    }
    const activeTotalW = activeWidths.reduce((s, w) => s + w, 0) + activeGap * (n - 1);

    const rows = [];
    if (activeTotalW <= maxLineW) {
      rows.push(words.map((_, i) => i));
    } else {
      let cur = [];
      let curW = 0;
      const targetRowW = Math.min(maxLineW, Math.max(maxWordW, activeTotalW * 0.56));
      for (let i = 0; i < n; i++) {
        const addW = cur.length ? activeGap + activeWidths[i] : activeWidths[i];
        if (cur.length && (curW + addW > maxLineW || curW + addW > targetRowW)) {
          rows.push(cur);
          cur = [i];
          curW = activeWidths[i];
        } else {
          cur.push(i);
          curW += addW;
        }
      }
      if (cur.length) rows.push(cur);
    }

    const lineH = px(Math.round(activeFontSize * 1.38));
    const startY =
      height / 2 - ((rows.length - 1) * lineH) / 2 + px(Math.round(activeFontSize * 0.32));

    rows.forEach((row, rIdx) => {
      const rowW =
        row.reduce((s, i) => s + activeWidths[i], 0) + activeGap * Math.max(0, row.length - 1);
      let x = width / 2 - rowW / 2;
      const y = startY + rIdx * lineH;
      for (const i of row) {
        const k = fullscreenWordReveal(card, st, i, n);
        ctx.globalAlpha = st.alpha * k;
        const explicitAccent = timings?.[i]?.tone === 'accent' || timings?.[i]?.emphasis;
        const useAccent =
          card.accent !== false && (timings ? Boolean(explicitAccent) : i === n - 1);
        ctx.fillStyle = useAccent ? accent : ink;
        ctx.fillText(words[i], x + activeWidths[i] / 2, y);
        x += activeWidths[i] + activeGap;
      }
    });
  }

  const draw = {
    part_card: drawPartCard,
    dateline: drawDateline,
    quote: drawQuote,
    kinetic: drawKinetic,
    fullscreen_words: drawFullscreenWords,
  };

  function update(frame) {
    const live = [];
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      const st = cardState(card, frame);
      if (st) live.push({ card, idx: i, st });
    }
    const key = live
      .map(({ card, idx, st }) => cardVisualKey(card, idx, st))
      .join('|');
    const dirty = key !== lastKey;

    if (dirty) {
      lastKey = key;
      redraws++;
      if (ctx) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.clearRect(0, 0, width, height);
        for (const { card, st } of live) {
          ctx.save();
          draw[card.type](card, st);
          ctx.restore();
        }
        texture.needsUpdate = true;
      }
    }

    const stageVisibility = clamp(1 - evaluateDarkEnvelopes(mergedEnvelopes, frame));
    return {
      texture,
      active: live.length > 0,
      dirty,
      key,
      stageShiftPx: evaluateEditorialStageShift(cards, frame),
      stageVisibility,
      pureCard: stageVisibility <= 1e-6,
    };
  }

  function dispose() {
    if (texture) texture.dispose();
  }

  return {
    update,
    dispose,
    cards,
    theme: resolved,
    mergedEnvelopes,
    stageSlideGuard,
    get redraws() {
      return redraws;
    },
    get texture() {
      return texture;
    },
    hasCanvas: Boolean(ctx),
  };
}
