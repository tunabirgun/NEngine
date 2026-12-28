# SPDX-License-Identifier: MIT
# Translated from src/core/overlay_composer.js. Do not edit.
"""NEngine GPU-Resident Editorial Typography Overlay Composer

Renders editorial plates (`part_card`, `dateline`, `quote`, `kinetic`,
`fullscreen_words`) onto an offscreen Canvas2D and uploads a dirty-cached
`THREE.CanvasTexture` to the GPU display pass. Held frames reuse the texture
already resident on the GPU with zero redraws.

All layout measurements use 4K reference pixels scaled by `height / 2160`.
Runs headlessly in Node.js (without Canvas2D) to evaluate timing, layout
cache keys, stage slide shifts, and pure-card fast-path visibility.
"""
import math
from ..js import (Obj, RangeError, Regex, at, default, div, fields, fill, fold, freeze_data, get, includes, irange,
    iround, is_finite, join, length, nil, same, sort, split, take, text as js_text, truthy, undefined, with_getters)
from . import three as T
from .math import clamp, glide, weightedGlide, cosEase
from .env import resolveTheme

PART_CARD_FRAMES = 220
MAX_DATELINES = 6
STAGE_SLIDE_DIP_CLEARANCE_FRAMES = 48
CARD_TYPES = freeze_data(["part_card", "dateline", "quote", "kinetic", "fullscreen_words"])
KINETIC_MODES = freeze_data(["split", "swap", "reveal_clause"])

OVERLAY_BEATS = freeze_data(Obj(sceneFade=16, textFade=22, plateIn=26, plateOut=22, leadIn=36, slideIn=34, slideOut=36))
BEATS = OVERLAY_BEATS
SLIDE_MIN = 360
SLIDE_MAX = 560

def isInterlude(card):
    return card.type == "part_card" or card.type == "fullscreen_words"

def hasStageSlide(card):
    return (card.type == "quote" or card.type == "kinetic") and card.slideStage is not False

def buildInterludeEnvelopes(cards=undefined):
    """Builds dark-out envelopes for every interlude card (`part_card` or `fullscreen_words`).
    Each envelope describes:
      - fadeOutStart -> darkStart: stage dims from 1 -> 0
      - darkStart -> darkEnd: stage held at exact 0.0 (pure obsidian)
      - darkEnd -> fadeInEnd: stage fades back in 0 -> 1 (Infinity when `holdDark`)
    """
    if cards is undefined:
        cards = []
    envelopes = []
    for card in cards:
        if not isInterlude(card):
            continue
        holdDark = bool(card.holdDark)
        startFromDark = bool(card.startFromDark)
        fadeOutStart = card.startFrame
        darkStart = card.startFrame if startFromDark else min(card.startFrame + BEATS.sceneFade, card.endFrame)
        darkEnd = math.inf if holdDark else max(darkStart, card.endFrame - BEATS.sceneFade)
        fadeInEnd = math.inf if holdDark else card.endFrame
        envelopes.append(Obj(fadeOutStart=fadeOutStart, darkStart=darkStart, darkEnd=darkEnd, fadeInEnd=fadeInEnd,
            outCurve="cos", inCurve="cos", kind=card.type))
    return envelopes

def mergeDarkEnvelopes(envelopes=undefined):
    """Merges overlapping or abutting dark envelopes (segment dips, fade-outs, and
    interlude cards) into sorted disjoint envelopes so incoming worlds NEVER
    bleed through between an outgoing dip and a subsequent Part Card or interlude.
    """
    if envelopes is undefined:
        envelopes = []
    if not truthy(envelopes) or len(envelopes) == 0:
        return []
    sorted_ = sort([Obj(fadeOutStart=e.fadeOutStart, darkStart=e.darkStart, darkEnd=e.darkEnd, fadeInEnd=e.fadeInEnd,
        outCurve=e.outCurve or "cos", inCurve=e.inCurve or "cos", kind=e.kind if truthy(e.kind) else "dip") for e in [v
        for v in envelopes if truthy(v)]], lambda a, b: got if truthy(got := a.fadeOutStart - b.fadeOutStart)
        else a.darkStart - b.darkStart)

    merged = [sorted_[0]]
    for i in range(1, len(sorted_)):
        next_ = sorted_[i]
        cur = merged[len(merged) - 1]
        if next_.fadeOutStart <= cur.fadeInEnd:
            if next_.darkStart < cur.darkStart:
                cur.darkStart = next_.darkStart
                if next_.fadeOutStart == cur.fadeOutStart:
                    cur.outCurve = next_.outCurve
            if next_.darkEnd > cur.darkEnd:
                cur.darkEnd = next_.darkEnd
            if next_.fadeInEnd >= cur.fadeInEnd:
                cur.fadeInEnd = next_.fadeInEnd
                cur.inCurve = next_.inCurve
            if not same(cur.kind, next_.kind) and not includes(cur.kind, next_.kind):
                cur.kind = f"{js_text(cur.kind)}+{js_text(next_.kind)}"
        else:
            merged.append(next_)
    return merged

def evaluateDarkEnvelopes(mergedEnvelopes, frame):
    """Evaluates merged dark envelopes at `frame`, returning dip opacity in `[0, 1]`
    (`0` = fully visible 3D stage, `1` = pure obsidian canvas).
    """
    dip = 0
    for i in range(len(mergedEnvelopes)):
        env = mergedEnvelopes[i]
        if frame < env.fadeOutStart:
            break
        if frame > env.fadeInEnd:
            continue
        d = 0
        if frame <= env.fadeOutStart:
            d = 1 if env.fadeOutStart == env.darkStart else 0
        elif frame < env.darkStart:
            u = (frame - env.fadeOutStart) / max(1e-9, env.darkStart - env.fadeOutStart)
            d = cosEase(u) if env.outCurve == "cos" else glide(0, 1, u)
        elif frame <= env.darkEnd:
            d = 1
        elif frame < env.fadeInEnd:
            u = (frame - env.darkEnd) / max(1e-9, env.fadeInEnd - env.darkEnd)
            d = 1 - (cosEase(u) if env.inCurve == "cos" else glide(0, 1, u))
        if d > dip:
            dip = d
    return clamp(dip)

def validateStageSlideSeparation(cards=undefined, opts=undefined):
    """Validates that every Stage-Slide plate (`quote` or `kinetic` with
    `slideStage !== false`) settles at least `minGapFrames` (default 48) clear of
    any subsequent dip, interlude card, or following editorial card.
    """
    if cards is undefined:
        cards = []
    dipEnvelopes, minGapFrames, strict = fields(opts, dipEnvelopes=[], minGapFrames=STAGE_SLIDE_DIP_CLEARANCE_FRAMES,
        strict=False)
    issues = []
    darkEvents = mergeDarkEnvelopes([*dipEnvelopes, *buildInterludeEnvelopes(cards)])

    for i in range(len(cards)):
        card = cards[i]
        if not hasStageSlide(card):
            continue
        slideStartFrame = card.startFrame - BEATS.leadIn
        settleFrame = card.endFrame - 2 + BEATS.slideOut

        # 1. Check against ALL dark envelopes (segment dips / fade-outs / interlude cards):
        # - Reject ANY overlap with an earlier dark envelope (active or slide lead-in window).
        # - Require >= minGapFrames clearance after settleFrame before the earliest subsequent dark envelope.
        checkedSubsequentDark = False
        for j in range(len(darkEvents)):
            env = darkEvents[j]
            if env.fadeOutStart < card.startFrame:
                if env.fadeInEnd > slideStartFrame:
                    gapFrames_2 = slideStartFrame - env.fadeInEnd
                    issues.append(Obj(cardIndex=i, cardType=card.type, cardStartFrame=card.startFrame,
                        cardEndFrame=card.endFrame, slideStartFrame=slideStartFrame, settleFrame=settleFrame,
                        targetKind=env.kind, targetFrame=env.fadeInEnd, gapFrames=gapFrames_2, requiredFrames=0,
                        message=f"Stage-Slide {js_text(card.type)} (f{js_text(card.startFrame)}..{js_text(card.endFrame)}, slide window f{js_text(slideStartFrame)}..{js_text(settleFrame)}) overlaps earlier {js_text(env.kind)} (f{js_text(env.fadeOutStart)}..{js_text(env.fadeInEnd)}) by {js_text(-gapFrames_2)} frames"))
                continue
            if checkedSubsequentDark:
                continue
            checkedSubsequentDark = True
            gapFrames = env.fadeOutStart - settleFrame
            if gapFrames < minGapFrames:
                issues.append(Obj(cardIndex=i, cardType=card.type, cardStartFrame=card.startFrame,
                    cardEndFrame=card.endFrame, slideStartFrame=slideStartFrame, settleFrame=settleFrame,
                    targetKind=env.kind, targetFrame=env.fadeOutStart, gapFrames=gapFrames, requiredFrames=minGapFrames,
                    message=f"Stage-Slide {js_text(card.type)} (f{js_text(card.startFrame)}..{js_text(card.endFrame)}, settles at f{js_text(settleFrame)}) has only {js_text(gapFrames)} frames before subsequent {js_text(env.kind)} at f{js_text(env.fadeOutStart)}; >= {js_text(minGapFrames)} frames required"))

        # 2. Check against any other non-interlude card whose window overlaps or encroaches.
        for j in range(len(cards)):
            if j == i:
                continue
            other = cards[j]
            if isInterlude(other):
                continue
            if other.startFrame < card.startFrame:
                # Earlier Stage-Slide cards already check `card` in their own subsequent-card pass;
                # check earlier non-Stage-Slide cards (e.g. dateline) so overlaps are never missed.
                if not hasStageSlide(other) and other.endFrame > slideStartFrame:
                    gapFrames_2 = slideStartFrame - other.endFrame
                    issues.append(Obj(cardIndex=i, cardType=card.type, cardStartFrame=card.startFrame,
                        cardEndFrame=card.endFrame, slideStartFrame=slideStartFrame, settleFrame=settleFrame,
                        targetKind=other.type, targetFrame=other.endFrame, gapFrames=gapFrames_2, requiredFrames=0,
                        message=f"Stage-Slide {js_text(card.type)} (f{js_text(card.startFrame)}..{js_text(card.endFrame)}, slide window f{js_text(slideStartFrame)}..{js_text(settleFrame)}) overlaps earlier {js_text(other.type)} (f{js_text(other.startFrame)}..{js_text(other.endFrame)}) by {js_text(-gapFrames_2)} frames"))
                continue
            targetFrame = other.startFrame - BEATS.leadIn if hasStageSlide(other) else other.startFrame
            gapFrames = targetFrame - settleFrame
            if gapFrames < minGapFrames:
                issues.append(Obj(cardIndex=i, cardType=card.type, cardStartFrame=card.startFrame,
                    cardEndFrame=card.endFrame, slideStartFrame=slideStartFrame, settleFrame=settleFrame,
                    targetKind=other.type, targetFrame=targetFrame, gapFrames=gapFrames, requiredFrames=minGapFrames,
                    message=f"Stage-Slide {js_text(card.type)} (f{js_text(card.startFrame)}..{js_text(card.endFrame)}, settles at f{js_text(settleFrame)}) has only {js_text(gapFrames)} frames before subsequent {js_text(other.type)} at f{js_text(targetFrame)}; >= {js_text(minGapFrames)} frames required"))

    report = Obj(ok=len(issues) == 0, minGapFrames=minGapFrames, issues=issues)
    if strict and not report.ok:
        raise RangeError(f"overlay: Stage-Slide separation guard failed: {join([x.message for x in issues], "; ")}")
    return report

def validateCards(cards, opts=undefined):
    """Validates an editorial card list against timing and exclusivity invariants."""
    dipEnvelopes, minSlideDipGap, strictStageSlideGap, onWarn = fields(opts, dipEnvelopes=[],
        minSlideDipGap=STAGE_SLIDE_DIP_CLEARANCE_FRAMES, strictStageSlideGap=False, onWarn=None)
    datelines = 0
    for card in cards:
        if not includes(CARD_TYPES, card.type):
            raise RangeError(f"overlay: unknown card type \"{js_text(card.type)}\"")
        if not card.endFrame > card.startFrame:
            raise RangeError("overlay: card requires endFrame > startFrame")
        if card.type == "dateline":
            datelines += 1
        if card.type == "kinetic" and not includes(KINETIC_MODES, card.mode):
            raise RangeError(f"overlay: unknown kinetic mode \"{js_text(card.mode)}\"")
    if datelines > MAX_DATELINES:
        raise RangeError(f"overlay: {datelines} datelines exceeds limit of {MAX_DATELINES}")
    fullscreens = [c for c in cards if c.type == "fullscreen_words"]
    for fs in fullscreens:
        if any(c != fs and c.startFrame < fs.endFrame and c.endFrame > fs.startFrame for c in cards):
            raise RangeError("overlay: fullscreen_words cards must exclusively own their frames")
    slideGuard = validateStageSlideSeparation(cards, Obj(dipEnvelopes=dipEnvelopes, minGapFrames=minSlideDipGap,
        strict=strictStageSlideGap))
    if not slideGuard.ok and callable(onWarn):
        for issue in slideGuard.issues:
            onWarn(issue.message, issue)
    return True

def evaluateEditorialStageShift(cards, frame):
    """Horizontal stage slide in 4K reference pixels for `quote` and `kinetic`
    plates (never applied to stationary `dateline` plaques or interlude cards).
    Anticipates plate appearance and settles smoothly before text appears.
    """
    total = 0
    for card in cards:
        if not hasStageSlide(card):
            continue
        start = card.startFrame - BEATS.leadIn
        out = card.endFrame - 2
        if frame < start or frame > out + BEATS.slideOut:
            continue
        env = clamp(weightedGlide(frame, start, BEATS.slideIn) * (1 - weightedGlide(frame, out, BEATS.slideOut)))
        dir = 1 if card.side == "left" else -1
        total += dir * clamp(default(card.slidePx, 480), SLIDE_MIN, SLIDE_MAX) * env
    return clamp(total, -SLIDE_MAX, SLIDE_MAX)

def evaluateStageVisibility(cards, frame, dipEnvelopes=undefined):
    """Returns 1 while the 3D scene is visible and 0 while an interlude card
    (`part_card` or `fullscreen_words`) or merged dip envelope owns the frame.
    """
    if dipEnvelopes is undefined:
        dipEnvelopes = []
    merged = mergeDarkEnvelopes([*dipEnvelopes, *buildInterludeEnvelopes(cards)])
    return clamp(1 - evaluateDarkEnvelopes(merged, frame))

def cardState(card, frame):
    if frame < card.startFrame or frame > card.endFrame:
        return None
    lead = BEATS.sceneFade if isInterlude(card) else 0
    fadeIn = BEATS.textFade if isInterlude(card) else BEATS.plateIn
    fadeOut = BEATS.textFade if isInterlude(card) else BEATS.plateOut
    a = cosEase(div(frame - card.startFrame - lead, fadeIn))
    b = cosEase(div(frame - (card.endFrame - lead - fadeOut), fadeOut))
    alpha = clamp(a * (1 - b))
    if alpha <= 0:
        return None
    span = max(1, card.endFrame - card.startFrame - 2 * lead)
    return Obj(alpha=alpha, progress=clamp((frame - card.startFrame - lead) / span), reveal=a, frame=frame)

def wrapText(ctx, text, maxWidth):
    paragraphs = split(js_text(text), Regex("\\r?\\n"))
    lines = []
    for para in paragraphs:
        words = [v for v in split(para.strip(), Regex("\\s+")) if truthy(v)]
        if not len(words):
            continue
        line = ""
        for word in words:
            next_ = f"{js_text(line)} {js_text(word)}" if line else word
            if line and ctx.measureText(next_).width > maxWidth:
                lines.append(line)
                line = word
            else:
                line = next_
        if line:
            lines.append(line)
    return lines

def fullscreenWordReveal(card, st, i, n):
    timings = card.wordTimings if isinstance(card.wordTimings, list) else None
    if timings and at(timings, i) and is_finite(timings[i].startFrame) and is_finite(st.frame):
        wStart = timings[i].startFrame
        wFade = max(6, min(14, (wStart + 10 if nil(timings[i].endFrame) else timings[i].endFrame) - wStart))
        return cosEase(clamp((st.frame - wStart) / wFade))
    return cosEase(clamp(st.progress * (n + 1.2) * 1.4 - i * 0.9))

def cardVisualKey(card, idx, st):
    a = iround(st.alpha * 255)
    r = iround(st.reveal * 255)
    if card.type == "dateline" or card.type == "part_card" or card.type == "quote":
        # Only alpha and reveal affect drawn pixels; omit raw progress so steady hold
        # plateaus (alpha === 1, reveal === 1) render once instead of redrawing every frame.
        return f"{js_text(idx)}:{a}:{r}"
    if card.type == "kinetic":
        p = st.progress
        k = undefined
        if card.mode == "split":
            k = cosEase(clamp((p - 0.12) / 0.3))
        elif card.mode == "swap":
            k = cosEase(clamp((p - 0.42) / 0.22))
        else:
            k = cosEase(clamp((p - 0.3) / 0.34))
        return f"{js_text(idx)}:{a}:{r}:{iround(k * 2000)}"
    if card.type == "fullscreen_words":
        n = max(1, length(card.words or []))
        ks = []
        for i in irange(n):
            ks.append(iround(fullscreenWordReveal(card, st, i, n) * 255))
        return f"{js_text(idx)}:{a}:{join(ks, ",")}"
    return f"{js_text(idx)}:{a}:{iround(st.progress * 2000)}:{r}"

def createOverlayComposer(opts):
    """Creates a dirty-cached GPU overlay composer.

    Options:
      { width, height, theme = nightStudyTheme, cards = [], dipEnvelopes = [],
        minSlideDipGap = 48, strictStageSlideGap = false, warn = true }
    """
    width, height, theme, cards, dipEnvelopes, minSlideDipGap, strictStageSlideGap, warn = fields(opts, width=undefined,
        height=undefined, theme=undefined, cards=[], dipEnvelopes=[], minSlideDipGap=STAGE_SLIDE_DIP_CLEARANCE_FRAMES,
        strictStageSlideGap=False, warn=True)
    validateCards(cards, Obj(dipEnvelopes=dipEnvelopes, minSlideDipGap=minSlideDipGap,
        strictStageSlideGap=strictStageSlideGap, onWarn=warn if callable(warn) else (lambda msg=undefined,
        *_: print(f"[nengine:overlay] {js_text(msg)}")) if warn else None))
    stageSlideGuard = validateStageSlideSeparation(cards, Obj(dipEnvelopes=dipEnvelopes, minGapFrames=minSlideDipGap,
        strict=False))
    mergedEnvelopes = mergeDarkEnvelopes([*dipEnvelopes, *buildInterludeEnvelopes(cards)])
    resolved = resolveTheme(theme)
    S = height / 2160
    ink = resolved.palette.ink if nil(got := get(resolved.typography, "spokenColor")) else got
    muted = resolved.palette.lit if nil(got_2 := resolved.palette.mutedText if nil(got_3 := get(resolved.typography,
        "unspokenColor")) else got_3) else got_2
    accent = resolved.palette.accent if nil(got_4 := get(resolved.typography, "accentColor")) else got_4
    fontFamily = default(get(resolved.typography, "fontFamily"), "'EB Garamond', Georgia, serif")

    canvas = None
    ctx = None
    texture = None

    if not True:
        canvas = OffscreenCanvas(width, height)
    elif not True:
        canvas = document.createElement("canvas")
        canvas.width = width
        canvas.height = height

    if canvas:
        ctx = canvas.getContext("2d")
        texture = T.CanvasTexture(canvas)
        texture.colorSpace = T.NoColorSpace
        texture.minFilter = T.LinearFilter
        texture.magFilter = T.LinearFilter
        texture.generateMipmaps = False
        texture.premultiplyAlpha = True

    def px(v, *_):
        return iround(v * S)
    def font(size, weight=500, italic=False):
        return f"{"italic " if italic else ""}{js_text(weight)} {px(size)}px {js_text(fontFamily)}"

    lastKey = None
    redraws = 0

    def drawPartCard(card=undefined, st=undefined, *_):
        ctx.textAlign = "center"
        ctx.textBaseline = "alphabetic"
        cx = width / 2
        cy = height / 2
        ctx.globalAlpha = st.alpha
        ctx.fillStyle = muted
        ctx.font = font(54, 500, True)
        ctx.fillText(card.kicker or "", cx, cy - px(74))
        ctx.fillStyle = ink
        ctx.font = font(132, 500)

        title = card.title or ""
        w = ctx.measureText(title).width
        reveal = clamp(st.reveal * 1.15)
        ctx.save()
        ctx.beginPath()
        ctx.rect(cx - w / 2 - px(8), cy - px(40), (w + px(16)) * reveal, px(200))
        ctx.clip()
        ctx.fillText(title, cx, cy + px(96))
        ctx.restore()

        ctx.fillStyle = accent
        ctx.fillRect(cx - px(60) * reveal, cy + px(150), px(120) * reveal, max(1, px(3)))

    def drawSideVeil(side, alpha):
        if not alpha > 1e-3:
            return
        left = side == "left"
        x0 = 0 if left else width
        x1 = iround(width * 0.54) if left else iround(width * 0.46)
        grad = ctx.createLinearGradient(x0, 0, x1, 0)
        grad.addColorStop(0.0, "rgba(20, 17, 14, 0.96)")
        grad.addColorStop(0.58, "rgba(20, 17, 14, 0.90)")
        grad.addColorStop(0.80, "rgba(20, 17, 14, 0.52)")
        grad.addColorStop(1.0, "rgba(20, 17, 14, 0.0)")
        ctx.save()
        ctx.globalAlpha = clamp(alpha)
        ctx.fillStyle = grad
        ctx.fillRect(0, 0, width, height)
        ctx.restore()

    def drawDatelineVeil(x, y, alpha):
        if not alpha > 1e-3:
            return
        cx = x + px(190)
        cy = y + px(8)
        rx = px(440)
        ry = px(210)
        ctx.save()
        ctx.globalAlpha = clamp(alpha)
        ctx.translate(cx, cy)
        ctx.scale(1, div(ry, rx))
        grad = ctx.createRadialGradient(0, 0, rx * 0.16, 0, 0, rx)
        grad.addColorStop(0.0, "rgba(20, 17, 14, 0.86)")
        grad.addColorStop(0.55, "rgba(20, 17, 14, 0.62)")
        grad.addColorStop(1.0, "rgba(20, 17, 14, 0.0)")
        ctx.fillStyle = grad
        ctx.beginPath()
        ctx.arc(0, 0, rx, 0, math.pi * 2)
        fill(ctx)
        ctx.restore()

    def drawDateline(card=undefined, st=undefined, *_):
        # Stationary plaque in the middle-left margin: spine rule at x = 954, y = 1040 (4K ref).
        x = px(954)
        y = px(1040)
        if card.veil is not False:
            drawDatelineVeil(x, y, st.alpha)
        ctx.globalAlpha = st.alpha
        ctx.fillStyle = accent
        ctx.fillRect(x, y - px(58), max(1, px(4)), px(116) * clamp(st.reveal * 1.2))
        ctx.textAlign = "left"
        ctx.textBaseline = "alphabetic"
        ctx.fillStyle = ink
        ctx.font = font(64, 520)
        ctx.fillText(card.place or "", x + px(34), y + px(2))
        ctx.fillStyle = muted
        ctx.font = font(44, 500, True)
        ctx.fillText(card.date or "", x + px(34), y + px(56))

    def plateOrigin(card):
        left = card.side == "left"
        return Obj(x=px(240 if left else 2520), maxW=px(1044))

    def drawQuote(card=undefined, st=undefined, *_):
        src = plateOrigin(card)
        x, maxW = src.x, src.maxW
        if card.veil is not False:
            drawSideVeil(card.side, st.alpha)
        ctx.textAlign = "left"
        ctx.textBaseline = "alphabetic"
        ctx.font = font(60, 520, True)
        lines = wrapText(ctx, card.text or "", maxW)
        lh = px(84)
        block = len(lines) * lh + px(70)
        top = iround(height * 0.42 - block / 2)

        ctx.globalAlpha = st.alpha
        ctx.fillStyle = accent
        ctx.fillRect(x, top - px(46), max(1, px(4)), block * clamp(st.reveal * 1.2))
        ctx.fillStyle = ink
        for i, line in enumerate(lines):
            ctx.globalAlpha = st.alpha * clamp(st.reveal * (len(lines) + 1) - i)
            ctx.fillText(line, x + px(40), top + i * lh)
        ctx.globalAlpha = st.alpha * clamp(st.reveal * 2 - 1)
        ctx.fillStyle = muted
        ctx.font = font(40, 500)
        ctx.fillText(card.attribution or "", x + px(40), top + len(lines) * lh + px(18))

    def drawKinetic(card=undefined, st=undefined, *_):
        x = plateOrigin(card).x
        if card.veil is not False:
            drawSideVeil(card.side, st.alpha)
        a, b = take(card.lines if truthy(card.lines) else [], 2)
        if a is undefined:
            a = ""
        if b is undefined:
            b = ""
        y = iround(height * 0.4)
        lh = px(118)
        p = st.progress

        ctx.textAlign = "left"
        ctx.textBaseline = "alphabetic"
        ctx.font = font(96, 520)
        ctx.globalAlpha = st.alpha
        ctx.fillStyle = accent
        ctx.fillRect(x, y - px(96), max(1, px(4)), px(250) * clamp(st.reveal * 1.2))
        tx = x + px(40)

        if card.mode == "split":
            open = cosEase(clamp((p - 0.12) / 0.3))
            ctx.fillStyle = ink
            ctx.fillText(a, tx, y + lh * 0.5 - lh * 0.5 * open)
            ctx.globalAlpha = st.alpha * open
            ctx.fillStyle = ink if card.accent is False else accent
            ctx.fillText(b, tx, y + lh * 0.5 + lh * 0.5 * open)
        elif card.mode == "swap":
            k = cosEase(clamp((p - 0.42) / 0.22))
            ctx.fillStyle = muted
            ctx.globalAlpha = st.alpha * (1 - k)
            ctx.fillText(a, tx, y - px(24) * k)
            ctx.fillStyle = ink
            ctx.globalAlpha = st.alpha * k
            ctx.fillText(b, tx, y + px(24) * (1 - k))
        else:
            ctx.fillStyle = ink
            ctx.fillText(a, tx, y)
            w = ctx.measureText(b).width
            k = cosEase(clamp((p - 0.3) / 0.34))
            ctx.save()
            ctx.beginPath()
            ctx.rect(tx, y + px(20), w * k + 1, lh * 1.2)
            ctx.clip()
            ctx.fillStyle = ink if card.accent is False else accent
            ctx.fillText(b, tx, y + lh)
            ctx.restore()

    def drawFullscreenWords(card=undefined, st=undefined, *_):
        words = card.words or []
        n = max(1, len(words))
        timings = card.wordTimings if isinstance(card.wordTimings, list) else None
        ctx.textAlign = "center"
        ctx.textBaseline = "alphabetic"
        fontSize = 124 if n > 5 else 150
        ctx.font = font(fontSize, 500)
        gap = px(36 if n > 5 else 46)
        widths = [ctx.measureText(w).width for w in words]
        totalW = fold(widths, lambda s, w: s + w, 0) + gap * (n - 1)
        maxLineW = width * 0.78

        # Partition into balanced centered lines whenever a slogan exceeds safe width,
        # regardless of word count (including 2-3 wide words on portrait 1080x1920 frames).
        maxWordW = fold(widths, lambda m, w: max(m, w), 0)
        activeFontSize = fontSize
        activeGap = gap
        activeWidths = widths
        if maxWordW > maxLineW and maxWordW > 0:
            shrink = maxLineW / maxWordW
            activeFontSize = max(36, math.floor(fontSize * shrink))
            ctx.font = font(activeFontSize, 500)
            activeWidths = [ctx.measureText(w).width for w in words]
            while activeFontSize > 36 and any(w > maxLineW for w in activeWidths):
                activeFontSize -= 1
                ctx.font = font(activeFontSize, 500)
                activeWidths = [ctx.measureText(w).width for w in words]
            activeGap = px(max(14, iround((36 if n > 5 else 46) * (activeFontSize / fontSize))))
        activeTotalW = fold(activeWidths, lambda s, w: s + w, 0) + activeGap * (n - 1)

        rows = []
        if activeTotalW <= maxLineW:
            rows.append([i for i, _ in enumerate(words)])
        else:
            cur = []
            curW = 0
            targetRowW = min(maxLineW, max(maxWordW, activeTotalW * 0.56))
            for i in range(n):
                addW = activeGap + activeWidths[i] if len(cur) else activeWidths[i]
                if len(cur) and (curW + addW > maxLineW or curW + addW > targetRowW):
                    rows.append(cur)
                    cur = [i]
                    curW = activeWidths[i]
                else:
                    cur.append(i)
                    curW += addW
            if len(cur):
                rows.append(cur)

        lineH = px(iround(activeFontSize * 1.38))
        startY = height / 2 - div((len(rows) - 1) * lineH, 2) + px(iround(activeFontSize * 0.32))

        for rIdx, row in enumerate(rows):
            rowW = fold(row, lambda s, i: s + activeWidths[i], 0) + activeGap * max(0, len(row) - 1)
            x = width / 2 - rowW / 2
            y = startY + rIdx * lineH
            for i in row:
                k = fullscreenWordReveal(card, st, i, n)
                ctx.globalAlpha = st.alpha * k
                explicitAccent = get(get(timings, i), "tone") == "accent" or get(get(timings, i), "emphasis")
                useAccent = card.accent is not False and (bool(explicitAccent) if timings else i == n - 1)
                ctx.fillStyle = accent if useAccent else ink
                ctx.fillText(words[i], x + activeWidths[i] / 2, y)
                x += activeWidths[i] + activeGap

    draw = Obj(part_card=drawPartCard, dateline=drawDateline, quote=drawQuote, kinetic=drawKinetic,
        fullscreen_words=drawFullscreenWords)

    def update(frame=undefined, *_):
        nonlocal lastKey, redraws
        live = []
        for i in range(len(cards)):
            card = cards[i]
            st = cardState(card, frame)
            if st:
                live.append(Obj(card=card, idx=i, st=st))
        key = "|".join([cardVisualKey(it.card, it.idx, it.st) for it in live])
        dirty = key != lastKey

        if dirty:
            lastKey = key
            redraws += 1
            if ctx:
                ctx.setTransform(1, 0, 0, 1, 0, 0)
                ctx.globalAlpha = 1
                ctx.clearRect(0, 0, width, height)
                for item in live:
                    card, st = item.card, item.st
                    ctx.save()
                    draw[card.type](card, st)
                    ctx.restore()
                texture.needsUpdate = True

        stageVisibility = clamp(1 - evaluateDarkEnvelopes(mergedEnvelopes, frame))
        return Obj(texture=texture, active=len(live) > 0, dirty=dirty, key=key,
            stageShiftPx=evaluateEditorialStageShift(cards, frame), stageVisibility=stageVisibility,
            pureCard=stageVisibility <= 1e-6)

    def dispose(*_):
        if texture:
            texture.dispose()

    def redraws_2(*_):
        return redraws
    def texture_2(*_):
        return texture
    return with_getters(Obj(update=update, dispose=dispose, cards=cards, theme=resolved,
        mergedEnvelopes=mergedEnvelopes, stageSlideGuard=stageSlideGuard, redraws=undefined, texture=undefined,
        hasCanvas=bool(ctx)), redraws=redraws_2, texture=texture_2)

