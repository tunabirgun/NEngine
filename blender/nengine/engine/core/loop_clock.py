# SPDX-License-Identifier: MIT
# Translated from src/core/loop_clock.js. Do not edit.
"""NEngine Seamless Loop Closure Harness (`src/core/loop_clock.js`)

Frame-pure periodic clock and C2-smooth envelope primitives for bit-exact
seamless loops (59 s, 89 s, or any duration):
  - `createLoopClock({ durationSec, fps, seamQuietStart, seamQuietEnd })`
  - Exact integer-cycle harmonics (`harmonic`, `harmonicCos`) where
    `frame 0` and `frame totalFrames` evaluate identically
  - C2 raised-cosine pulse (`pulseEnvelope`) and quintic window (`smoothWindow`)
  - Physiological lub-dub `heartbeatEnvelope` strictly zero at the loop seam
  - Numerical seam continuity audit (`auditLoopClosure`)

Zero external dependencies, zero per-frame allocations, browser- and Node-safe.
"""
import math
from ..js import (JsTypeError, Obj, RangeError, at, default, div, fields, freeze_data, get, iround, is_finite,
    is_integer, is_number, is_object, is_view, keys as js_keys, length, merge, nil, power as js_power, rem, same,
    same_value, sort, text, undefined)
TAU = math.pi * 2

def assertFiniteNumber(value, label, fnName):
    if not is_number(value) or not is_finite(value):
        raise RangeError(f"{text(fnName)}: {text(label)} must be a finite number (got {text(value)})")
    return value

def assertPositive(value, label, fnName=undefined):
    assertFiniteNumber(value, label, fnName)
    if not value > 0:
        raise RangeError(f"{text(fnName)}: {text(label)} must be positive (got {text(value)})")
    return value

def assertNonNegative(value, label, fnName=undefined):
    assertFiniteNumber(value, label, fnName)
    if value < 0:
        raise RangeError(f"{text(fnName)}: {text(label)} must be >= 0 (got {text(value)})")
    return value

def quintic(u, *_):
    """C2 quintic smootherstep on [0, 1]."""
    if u <= 0:
        return 0
    if u >= 1:
        return 1
    return u * u * u * (u * (u * 6 - 15) + 10)

def quinticIntegral(u):
    """Analytical integral of quintic(s) ds from 0 to u in [0, 1]."""
    if u <= 0:
        return 0
    if u >= 1:
        return 0.5
    u4 = u * u * u * u
    return u4 * (2.5 - 3 * u + u * u)

def pulseEnvelope(t, center, halfWidth, power=undefined, *_):
    """C2 raised-cosine pulse centered at `center` with support `[center - halfWidth, center + halfWidth]`.
    Strictly `0` outside the support and `1` at `center`.
    """
    if power is undefined:
        power = 2
    if not halfWidth > 0:
        return 0
    x = div(t - center, halfWidth)
    if x <= -1 or x >= 1:
        return 0
    c = 0.5 * (1 + math.cos(math.pi * x))
    if power == 1:
        return c
    if power == 2:
        return c * c
    return js_power(c, power)

def smoothWindow(t=undefined, start=undefined, end=undefined, rampIn=undefined, rampOut=undefined, *_):
    """C2 quintic window that is strictly `0` for `t <= start` and `t >= end`,
    smoothly ramping in over `rampIn` seconds and out over `rampOut` seconds.
    When `rampIn + rampOut > end - start`, both ramps scale proportionally so
    the transition stays smooth without kinks.
    """
    if rampIn is undefined:
        rampIn = 0.4
    if rampOut is undefined:
        rampOut = 0.4
    if not end > start or t <= start or t >= end:
        return 0
    span = end - start
    rIn = max(0, rampIn)
    rOut = max(0, rampOut)
    sum = rIn + rOut
    if sum > span and sum > 0:
        scale = span / sum
        rIn *= scale
        rOut *= scale
    into = quintic((t - start) / rIn) if rIn > 0 else 1
    out = quintic((end - t) / rOut) if rOut > 0 else 1
    return into if into < out else out

def heartbeatEnvelope(t, opts=undefined):
    """Smooth physiological lub-dub heartbeat curve over `[start, end]`, peaking in
    rate and amplitude at `peak`. Strictly `0.0` at and outside `[start, end]`
    (so placing `[start, end]` inside the non-quiet interior keeps the loop seam
    strictly `0.0`). Pure closed-form analytical integral of instantaneous BPM:
    forward, reverse, and shuffled seeks agree bit for bit.
    """
    start, peak, end, bpmStart, bpmPeak, doublePeakDelay = fields(opts, start=1.5, peak=None, end=10, bpmStart=60,
        bpmPeak=108, doublePeakDelay=0.23)
    if not end > start or t <= start or t >= end:
        return 0
    mid = max(start + 1e-6, min(end - 1e-6, peak)) if peak is not None and peak is not undefined else 0.5 * (start
        + end)
    riseSpan = max(1e-6, mid - start)
    fallSpan = max(1e-6, end - mid)

    # Macro intensity envelope: C2 quintic rise to 1 at `peak`, then C2 quintic fall to 0 at `end`.
    macro = quintic((t - start) / riseSpan) if t <= mid else quintic((end - t) / fallSpan)
    if macro <= 0:
        return 0

    # Analytical beat phase integral of f(s) = (bpmStart + (bpmPeak - bpmStart) * macro(s)) / 60.
    f0 = bpmStart / 60
    df = (bpmPeak - bpmStart) / 60
    beatPhase = undefined
    if t <= mid:
        u = (t - start) / riseSpan
        beatPhase = f0 * (t - start) + df * riseSpan * quinticIntegral(u)
    else:
        riseArea = 0.5 * riseSpan
        u = (t - mid) / fallSpan
        # Integral of quintic(1 - s) from 0 to u equals 0.5 - quinticIntegral(1 - u).
        fallArea = fallSpan * (0.5 - quinticIntegral(1 - u))
        beatPhase = f0 * (t - start) + df * (riseArea + fallArea)

    phi = beatPhase - math.floor(beatPhase)
    lubCenter = 0.08
    dubCenter = min(0.82, lubCenter + max(0.08, doublePeakDelay))
    lub = pulseEnvelope(phi, lubCenter, 0.08, 2)
    dub = 0.62 * pulseEnvelope(phi, dubCenter, 0.075, 2)
    beat = lub if lub > dub else dub
    return macro * beat

def flattenSample(value, prefix, out):
    """Recursively collects comparable numeric values from a frame evaluation sample."""
    if is_number(value):
        out.append(Obj(path=prefix or "value", value=value))
        return
    if value is None or value is undefined or not is_object(value):
        return
    if is_view(value) or isinstance(value, list):
        len_ = len(value)
        for i in range(len_):
            v = value[i]
            if is_number(v):
                out.append(Obj(path=f"{text(prefix)}[{i}]", value=v))
            else:
                flattenSample(v, f"{text(prefix)}[{i}]", out)
        return
    keys = sort(js_keys(value))
    for i in range(len(keys)):
        k = keys[i]
        nextPath = f"{text(prefix)}.{text(k)}" if prefix else k
        flattenSample(value[k], nextPath, out)

def compareSamples(sampleA, sampleB, eps):
    a = []
    b = []
    flattenSample(sampleA, "", a)
    flattenSample(sampleB, "", b)
    len_ = max(len(a), len(b))
    maxDelta = 0
    mismatches = []
    for i in range(len_):
        ea = at(a, i)
        eb = at(b, i)
        if not ea or not eb or not same(ea.path, eb.path):
            path = get(ea or eb, "path") or f"[{i}]"
            mismatches.append(Obj(path=path, a=default(get(ea, "value"), None), b=default(get(eb, "value"), None),
                delta=math.inf))
            maxDelta = math.inf
            continue
        va = ea.value
        vb = eb.value
        delta = 0 if same_value(va, vb) else abs(va - vb)
        if not is_finite(delta) or delta > maxDelta:
            maxDelta = delta
        if not is_finite(delta) or delta > eps:
            mismatches.append(Obj(path=ea.path, a=va, b=vb, delta=delta))
    return Obj(maxDelta=maxDelta, mismatches=mismatches, compared=len_)

def createLoopClock(optsOrDuration, fpsArg=undefined, *_):
    """Creates a deterministic, frame-pure seamless loop clock.

    Accepts either an options object `{ durationSec, fps, seamQuietStart, seamQuietEnd }`
    or positional `(durationSec, fps)` for one-line authoring ergonomics.
    """
    opts = Obj(durationSec=optsOrDuration, fps=default(fpsArg,
        60)) if is_number(optsOrDuration) else optsOrDuration or Obj()

    durationSec = assertPositive(opts.durationSec, "durationSec", "createLoopClock")
    fps = assertPositive(default(opts.fps, 60), "fps", "createLoopClock")
    seamQuietStart = assertNonNegative(default(opts.seamQuietStart, 1.2), "seamQuietStart", "createLoopClock")
    seamQuietEnd = assertNonNegative(default(opts.seamQuietEnd, 1.5), "seamQuietEnd", "createLoopClock")

    totalFrames = max(2, iround(durationSec * fps))
    periodSec = div(totalFrames, fps)
    loopSpan = div(totalFrames - 1, fps)

    def wrapFrame(frame, *_):
        """Wraps any integer or fractional frame index cleanly into `[0, totalFrames)`."""
        m = rem(frame, totalFrames)
        w = m + totalFrames if m < 0 else m
        return 0 if w == 0 or w == totalFrames else w

    def wrapPhase(frame=undefined, *_):
        """Normalized periodic phase `u(f) = wrapFrame(f) / totalFrames` in `[0, 1)`."""
        return wrapFrame(frame) / totalFrames

    def phase(frame, *_):
        """Periodic phase in `[0, 1)`; `phase(0) === 0` and `phase(totalFrames) === 0` bit-identically."""
        return wrapFrame(frame) / totalFrames

    def closedPhase(frame=undefined, *_):
        """Closed endpoint phase `f / (totalFrames - 1)` in `[0, 1]`."""
        if frame <= 0:
            return 0
        if frame >= totalFrames - 1:
            return 1
        return div(frame, totalFrames - 1)

    def time(frame, *_):
        """Periodic time in seconds for `frame`, wrapping identically across `frame 0` and `frame totalFrames`."""
        return div(wrapFrame(frame), fps)

    def harmonic(k=undefined, frame=undefined, phaseRad=undefined, *_):
        """Exact integer-cycle sine harmonic `sin(2*pi*k*u + phaseRad)`.
        Guarantees bit-identical `harmonic(k, 0, p) === harmonic(k, totalFrames, p)`.
        """
        if phaseRad is undefined:
            phaseRad = 0
        if not is_integer(k):
            raise RangeError(f"loopClock.harmonic: cycle count k must be an integer (got {text(k)})")
        u = phase(frame)
        return math.sin(TAU * k * u + phaseRad)

    def harmonicCos(k=undefined, frame=undefined, phaseRad=undefined, *_):
        """Exact integer-cycle cosine harmonic `cos(2*pi*k*u + phaseRad)`.
        Guarantees bit-identical `harmonicCos(k, 0, p) === harmonicCos(k, totalFrames, p)`.
        """
        if phaseRad is undefined:
            phaseRad = 0
        if not is_integer(k):
            raise RangeError(f"loopClock.harmonicCos: cycle count k must be an integer (got {text(k)})")
        u = phase(frame)
        return math.cos(TAU * k * u + phaseRad)

    def isSeamQuiet(t=undefined, *_):
        """True when time `t` (in seconds) falls inside the quiet seam buffer near loop start or end."""
        m = rem(t, periodSec)
        tw = m + periodSec if m < 0 else m
        return tw <= seamQuietStart or tw >= periodSec - seamQuietEnd

    def boundHeartbeat(t=undefined, cfg=undefined, *_):
        """Bound heartbeat envelope defaulting to the seam-safe interior
        `[seamQuietStart, periodSec - seamQuietEnd]`.
        """
        if cfg is undefined:
            cfg = Obj()
        start = default(cfg.start, seamQuietStart)
        end = max(start + 0.5, periodSec - seamQuietEnd) if nil(cfg.end) else cfg.end
        return heartbeatEnvelope(t, merge(cfg, start=start, end=end))

    def auditLoopClosure(evalAtFrame=undefined, opts=undefined, *_):
        """Audits numerical loop closure on an evaluator `evalAtFrame(frame)`.

        Compares `frame 0` against `frame totalFrames - 1` (`seamMaxDelta`) and
        `frame 0` against `frame totalFrames` (`wrapMaxDelta`).

        `mode`:
          - `'endpoint'` (default): requires `seamMaxDelta <= eps` (`Frame N-1 === Frame 0`)
          - `'periodic'`: requires `wrapMaxDelta <= eps` (`Frame N === Frame 0`)
        """
        eps, mode = fields(opts, eps=1e-6, mode="endpoint")
        if not callable(evalAtFrame):
            raise JsTypeError("auditLoopClosure: evalAtFrame must be a function")
        assertNonNegative(eps, "eps", "auditLoopClosure")
        if mode != "endpoint" and mode != "periodic":
            raise RangeError(f"auditLoopClosure: mode must be \"endpoint\" or \"periodic\" (got \"{text(mode)}\")")

        sample0 = evalAtFrame(0)
        sample1 = evalAtFrame(1) if totalFrames > 1 else sample0
        sampleEnd = evalAtFrame(totalFrames - 1)
        sampleWrap = evalAtFrame(totalFrames)

        seam = compareSamples(sample0, sampleEnd, eps)
        wrap = compareSamples(sample0, sampleWrap, eps)
        step = compareSamples(sample0, sample1, math.inf)

        active = wrap if mode == "periodic" else seam
        return Obj(ok=length(active.mismatches) == 0 and active.maxDelta <= eps, mode=mode, eps=eps,
            totalFrames=totalFrames, fps=fps, frame0=0, frameEnd=totalFrames - 1, frameWrap=totalFrames,
            maxDelta=active.maxDelta, seamMaxDelta=seam.maxDelta, wrapMaxDelta=wrap.maxDelta,
            stepMaxDelta=step.maxDelta, seamOk=length(seam.mismatches) == 0 and seam.maxDelta <= eps,
            wrapOk=length(wrap.mismatches) == 0 and wrap.maxDelta <= eps, compared=active.compared,
            mismatches=active.mismatches)

    return freeze_data(Obj(durationSec=periodSec, requestedDurationSec=durationSec, fps=fps, totalFrames=totalFrames,
        loopSpan=loopSpan, periodSec=periodSec, seamQuietStart=seamQuietStart, seamQuietEnd=seamQuietEnd,
        wrapFrame=wrapFrame, wrapPhase=wrapPhase, phase=phase, closedPhase=closedPhase, time=time, harmonic=harmonic,
        harmonicCos=harmonicCos, pulseEnvelope=pulseEnvelope, smoothWindow=smoothWindow,
        heartbeatEnvelope=boundHeartbeat, isSeamQuiet=isSeamQuiet, auditLoopClosure=auditLoopClosure))

default_export = createLoopClock
