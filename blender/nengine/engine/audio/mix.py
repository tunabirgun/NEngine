# SPDX-License-Identifier: MIT
# Translated from src/audio/mix.js. Do not edit.
"""NEngine Mix: One Distance for Every Sound, and Checks on a Finished Mix

Voices, steps, and hand sounds are recorded close to a microphone. Turned down, they still sound
close; what makes them distant is the tone they lose on the way, a softer beginning, and the
echoes of the place. `planPlacement` gives every source its tone; this module applies it, plans a
sound that comes out of a room through an opening, and measures a mix: voices over the street, what the last limiter
has to take off, and the join of a loop.

It contains no sound. Samples are plain arrays, one `Float32Array` or `Float64Array` per channel.

Basis: the tone curves, openings, and limits are working values, set by ear on three finished
street scenes of one minute, heard from 7 m. Two listeners judged the mixes, without recordings
of real streets to compare with. They are starting points, not measurements of air or walls.
The join is the weakest check: two earlier mixes in which one listener heard the join pass it too.
"""
import math
from ..js import (Float64Array, JsTypeError, Obj, RangeError, at, default, div, every, fields, fixed, fold, freeze_data,
    from_end, get, has_own, irange, iround, is_finite, is_number, join as js_join, keys, length, map_with, merge, nil,
    number, power as js_power, push, put, sort, text, undefined)
from ..validation.proof import withChecked
from .levels import GAIN_LAW, levelAtListener, levelClass, playbackLufs
from .placement import distanceTone, equalPowerPan, resolveSpace, SPEED_OF_SOUND_AIR

MIX_VIOLATION_CODES = freeze_data(["VOICES_TOO_CLOSE", "VOICES_SUNK", "LINE_BURIED", "LIMITER_DEEP", "JOIN_LEVEL",
    "JOIN_EVENT", "JOIN_CLICK"])

def db(power):
    return 10 * math.log10(max(power, 1e-14))

def clamp(x, lo=undefined, hi=undefined):
    return min(hi, max(lo, x))

def isPoint(v):
    return isinstance(v, list) and len(v) == 3 and every(v, is_finite)

def apart(a, b=undefined, *_):
    return math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

# ── Tone of a distance ───────────────────────────────────────────────────────
def biquad(b0, b1, b2, a0, a1, a2):
    return freeze_data(Obj(b=[div(b0, a0), div(b1, a0), div(b2, a0)], a=[1, div(a1, a0), div(a2, a0)]))

def lowpass(hz, rate):
    w = div(2 * math.pi * min(hz, 0.45 * rate), rate)
    c = math.cos(w)
    al = math.sin(w) * math.sqrt(0.5)
    return biquad((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al)

def highpass(hz, rate, q=undefined):
    if q is undefined:
        q = math.sqrt(0.5)
    w = div(2 * math.pi * hz, rate)
    c = math.cos(w)
    al = div(math.sin(w), 2 * q)
    return biquad((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al)

def lowShelf(hz, gainDb, rate):
    A = js_power(10, gainDb / 40)
    w = div(2 * math.pi * hz, rate)
    c = math.cos(w)
    al = math.sin(w) * math.sqrt(0.5)
    r = 2 * math.sqrt(A) * al
    return biquad(A * (A + 1 - (A - 1) * c + r), 2 * A * (A - 1 - (A + 1) * c), A * (A + 1 - (A - 1) * c - r),
        A + 1 + (A - 1) * c + r, -2 * (A - 1 + (A + 1) * c), A + 1 + (A - 1) * c - r)

def peak(hz, gainDb, q, rate):
    A = js_power(10, gainDb / 40)
    w = div(2 * math.pi * hz, rate)
    c = math.cos(w)
    al = div(math.sin(w), 2 * q)
    return biquad(1 + al * A, -2 * c, 1 - al * A, 1 + div(al, A), -2 * c, 1 - div(al, A))

def checkRate(rate, *_):
    if not rate >= 8000:
        raise RangeError(f"mix: expected a sample rate in Hz (got {text(rate)})")

def toneFilters(tone, sampleRate=48000):
    """Biquad coefficients `{ b: [3], a: [3] }` of a tone, for any mixer or audio library."""
    checkRate(sampleRate)
    return freeze_data([highpass(tone.lowHz, sampleRate), lowShelf(tone.bodyHz, -tone.bodyDb, sampleRate),
        lowpass(tone.highHz, sampleRate)])

def filterSamples(samples, filters):
    """Runs biquads over one channel and returns a new array."""
    out = Float64Array(samples)
    for item in filters:
        b, a = item.b, item.a
        x1 = 0
        x2 = 0
        y1 = 0
        y2 = 0
        for i in range(len(out)):
            x = out[i]
            y = b[0] * x + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2
            x2 = x1
            x1 = x
            y2 = y1
            y1 = y
            out[i] = y
    return out

def applyTone(samples, tone, sampleRate=48000):
    """One channel as it sounds from the distance of `tone`; its level is left to `planPlacement`."""
    out = filterSamples(samples, toneFilters(tone, sampleRate))
    n = min(len(out), iround(tone.softenMs / 1000 * sampleRate))
    for i in range(n):
        out[i] *= 0.2 + 0.8 * math.sin(math.pi / 2 * div(i, n)) ** 2
    return out

# ── Echoes of house fronts and rooms ─────────────────────────────────────────
# Close walls ring between about 500 and 1200 Hz and turn a street into a corridor. In the open
# that part escapes upwards; both listeners called the boxy sound gone once it was taken out of the
# echoes, and only of the echoes.
ECHO_DIP = freeze_data(Obj(hz=780, db=-7, q=0.7))

def echoFilters(sampleRate=48000):
    return freeze_data([lowpass(3800, sampleRate), peak(ECHO_DIP.hz, ECHO_DIP.db, ECHO_DIP.q, sampleRate)])

def firstEchoes(source, listener, surfaces):
    """First echoes from flat surfaces, by mirror sources. A surface is `{ axis, at, strength }`: 0, 1, or
    2 for x, y, or z, its position, and the share of the sound it throws back. Surfaces between source
    and listener give none. `delay` is in seconds after the direct sound, `gain` relative to it.
    """
    if not isPoint(source) or not isPoint(listener) or not isinstance(surfaces, list):
        raise RangeError("firstEchoes: expected two points and a list of surfaces")
    direct = max(0.3, apart(source, listener))
    def fn(s):
        image = [*source]
        put(image, s.axis, 2 * s.at - image[s.axis])
        way = apart(image, listener)
        return freeze_data(Obj({"delay": div(way - direct, SPEED_OF_SOUND_AIR), "gain": s.strength * direct / max(way,
            direct), "from": freeze_data(image)}))
    return sort([fn(v) for v in [s for s in surfaces if (source[s.axis] - s.at) * (listener[s.axis] - s.at) > 0]],
        lambda a, b: a.delay - b.delay)

# ── Out of a room ────────────────────────────────────────────────────────────
# Loss in dB and highest frequency that comes through, for what stands between a room and the street.
# the source stands just inside
OPENINGS = freeze_data(Obj(open_door=freeze_data(Obj(lossDb=6, highHz=2600)), at_the_door=freeze_data(Obj(lossDb=3,
    highHz=3800)),
open_window=freeze_data(Obj(lossDb=5, highHz=3000)), glass=freeze_data(Obj(lossDb=14, highHz=900))))

# A small furnished room around a source, `[ms, gain]`: heard with the sound that leaves it.
ROOM_ECHOES = freeze_data(map_with([[3.7, 0.3], [6.1, 0.26], [9.4, 0.2], [13.8, 0.15], [19.5, 0.1]], (lambda value,
    *_: freeze_data(value))))

def planThroughOpening(opts, opts_2=undefined):
    """A source inside a room, heard outside. The sound goes to the opening and from there to the
    listener: it comes from the direction of the opening, over the length of both ways, with the
    treble the opening lets through and the echoes of the room on it.

      source    `{ level, position, offsetDb, event }`, as for `planPlacement`
      opening   `{ position, kind }`, a key of `OPENINGS`
      room      acoustics data or a space for `resolveSpace`; without it `ROOM_ECHOES` stand alone
    """
    level, position, offsetDb, event = fields(opts, level=undefined, position=undefined, offsetDb=0, event=undefined)
    if event is undefined:
        event = levelClass(level).measure == "fast"
    opening, room, listener, space, law = fields(opts_2, opening=undefined, room=None, listener=Obj(), space="street",
        law=GAIN_LAW)
    fn = "planThroughOpening"
    ear, right = fields(listener, position=[0, 1.6, 0], right=[1, 0, 0])
    if not isPoint(position) or not isPoint(get(opening, "position")) or not isPoint(ear) or not isPoint(right):
        raise RangeError(f"{fn}: source, opening, listener, and right axis must be [x, y, z]")
    if not has_own(OPENINGS, default(opening.kind, "open_door")):
        raise RangeError(f"{fn}: unknown opening \"{text(opening.kind)}\" (expected {js_join(keys(OPENINGS), ", ")})")
    src = OPENINGS[default(opening.kind, "open_door")]
    lossDb, highHz = src.lossDb, src.highHz
    inside = apart(position, opening.position)
    outside = apart(opening.position, ear)
    distance = max(0.3, inside + outside)
    s = resolveSpace(space)
    side = fold([0, 1, 2], lambda sum, i: sum + (opening.position[i] - ear[i]) * right[i], 0) / max(0.3, outside)
    pan = clamp(side, -s.maxPan, s.maxPan)
    levelDb = levelAtListener(level, Obj(distance=distance, offsetDb=offsetDb, obstructionDb=lossDb))
    inner = resolveSpace(room) if room else None
    return freeze_data(Obj(level=level, distance=distance, inside=inside, outside=outside, levelDb=levelDb,
        lufs=playbackLufs(levelDb, law), audible=levelDb >= law.audibleDb, pan=pan,
        gains=freeze_data(equalPowerPan(pan)), delay=div(distance, SPEED_OF_SOUND_AIR), tone=distanceTone(distance,
        Obj(event=event, highHz=highHz)), echoes=ROOM_ECHOES, roomRt60=default(get(inner, "rt60"), None),
        roomReverbDb=max(-30, 20 * math.log10(div(max(0.3, inside), inner.criticalDistance))) if inner else None,
        rt60=s.rt60, preDelayMs=s.preDelayMs, space=s.id))

# ── Stepping back ────────────────────────────────────────────────────────────
# How the rest of a mix gives way to a voice. At 5 dB listeners heard the street pump.
STEP_BACK = freeze_data(Obj(db=2, before=0.5, after=0.6))

def stepBackDb(t, lines, opts=undefined):
    """Gain in dB of everything but the voices at time `t`; `period` wraps the lines around a loop."""
    amount, before, after, period = fields(opts, db=undefined, before=undefined, after=undefined, period=None)
    if amount is undefined:
        amount = STEP_BACK.db
    if before is undefined:
        before = STEP_BACK.before
    if after is undefined:
        after = STEP_BACK.after
    near = 0
    for item in lines:
        start, end = item.start, item.end
        for shift in [-period, 0, period] if period else [0]:
            x = t + shift
            near = max(near, clamp(min(div(x - start + before, before), div(end + after - x, after)), 0, 1))
    return -amount * (0.5 - 0.5 * math.cos(math.pi * near))

# ── Measuring ────────────────────────────────────────────────────────────────
def kFilters(rate):
    """K-weighting of ITU-R BS.1770 at any sample rate."""
    def shelf(*_):
        f = 1681.974450955533
        g = 3.999843853973347
        q = 0.7071752369554196
        K = math.tan(div(math.pi * f, rate))
        Vh = js_power(10, g / 20)
        Vb = js_power(Vh, 0.4996667741545416)
        return biquad(Vh + Vb * K / q + K * K, 2 * (K * K - Vh), Vh - Vb * K / q + K * K, 1 + K / q + K * K,
            2 * (K * K - 1), 1 - K / q + K * K)
    def high(*_):
        K = math.tan(div(math.pi * 38.13547087602444, rate))
        q = 0.5003270373238773
        n = 1 + K / q + K * K
        return freeze_data(Obj(b=[1, -2, 1], a=[1, div(2 * (K * K - 1), n), div(1 - K / q + K * K, n)]))
    return [shelf(), high()]

def channelsOf(x):
    return x if isinstance(x, list) and len(x) and not is_number(x[0]) else [x]

def weighted(channels, rate):
    """Weighted power summed over channels, as a running sum so that any span costs two look-ups."""
    filters = kFilters(rate)
    ways = [filterSamples(c, filters) for c in channelsOf(channels)]
    n = length(ways[0])
    if any(length(w) != n for w in ways):
        raise RangeError("mix: channels differ in length")
    sum = Float64Array(n + 1)
    for i in irange(n):
        p = 0
        for w in ways:
            p += w[i] * w[i]
        sum[i + 1] = sum[i] + p
    return Obj(sum=sum, n=n, rate=rate)

def spanPower(w, from_, to):
    a = clamp(iround(from_), 0, w.n)
    b = clamp(iround(to), 0, w.n)

    return div(w.sum[b] - w.sum[a], b - a) if b > a else 0

def activeLoudness(w, from_, to):
    """Loudness of the part that sounds, LUFS: 50 ms blocks within 20 dB of the loudest one."""
    hop = iround(0.05 * w.rate)
    blocks = []
    i = iround(from_ * w.rate)
    while i < min(w.n, iround(to * w.rate)):
        blocks.append(spanPower(w, i, min(i + hop, iround(to * w.rate))))
        i += hop
    top = max([0, *blocks])
    kept = [p for p in blocks if p > 0.01 * top]
    return -0.691 + db(div(fold(kept, lambda s, p: s + p, 0), len(kept)) if len(kept) else 0)

def integratedLoudness(channels, sampleRate=48000):
    """Integrated loudness of a mix in LUFS, gated as in ITU-R BS.1770."""
    checkRate(sampleRate)
    return integrated(weighted(channels, sampleRate))

def integrated(w):
    size = iround(0.4 * w.rate)
    hop = iround(0.1 * w.rate)
    blocks = []
    i = 0
    while i + size <= w.n:
        blocks.append(spanPower(w, i, i + size))
        i += hop
    loud = [p for p in blocks if -0.691 + db(p) > -70]
    if not len(loud):
        return -math.inf
    gate = div(fold(loud, lambda s, p: s + p, 0), len(loud)) / 10
    kept = [p for p in loud if p > gate]
    return -0.691 + db(div(fold(kept, lambda s, p: s + p, 0), len(kept)))

def voicesOverStreet(voices, rest, lines, opts=undefined):
    """How far the voices stand over everything else while they speak: weighted loudness of voices and
    rest, one value per line, then the plain mean over the lines. Without the weighting the figure
    moves by about 4 dB with the low hum of a town, so compare only values taken this way.

      voices, rest   samples as they go into the mix, with the same gain on both
      lines          `{ id, start, end }` in seconds
    """
    opts = default(opts, Obj())
    sampleRate = opts.sampleRate
    if sampleRate is undefined:
        sampleRate = 48000
    checkRate(sampleRate)
    if not isinstance(lines, list):
        raise JsTypeError("voicesOverStreet: expected a list of lines")
    v = weighted(voices, sampleRate)
    r = weighted(rest, sampleRate)
    def fn(l, i):
        if not l.end > l.start:
            raise RangeError(f"voicesOverStreet: line \"{text(default(l.id, i))}\" needs start < end")
        return Obj(id=f"line.{text(i)}" if nil(l.id) else l.id, start=l.start, end=l.end, over=activeLoudness(v,
            l.start, l.end) - activeLoudness(r, l.start, l.end))
    rows = map_with(lines, fn)
    return Obj(mean=div(fold(rows, lambda s, x: s + x.over, 0), len(rows)) if len(rows) else math.nan, lines=rows)

# Four points between two samples, by windowed sinc: enough to see peaks between samples.
def fn(k):
    def fn_2(_, j):
        x = j - 7 - k / 4
        return div(math.sin(math.pi * x), math.pi * x) * (0.5 + 0.5 * math.cos(math.pi * x / 8.5))
    return [fn_2(undefined, i) for i in range(16)]
BETWEEN = [fn(v) for v in [1, 2, 3]]

def limiterReserve(channels, opts=undefined):
    """What a limiter in front of the ceiling has to take off once the mix is raised to `targetLufs`.
    A few dB on single peaks pass unnoticed; at 6.5 dB both listeners heard loud calls pressed flat.
    """
    targetLufs, ceilingDbtp, sampleRate = fields(opts, targetLufs=None, ceilingDbtp=undefined, sampleRate=48000)
    if ceilingDbtp is undefined:
        ceilingDbtp = GAIN_LAW.maxTruePeakDbtp
    checkRate(sampleRate)
    ways = channelsOf(channels)
    gainDb = 0 if targetLufs is None else targetLufs - integratedLoudness(ways, sampleRate)
    if not is_finite(gainDb):
        return Obj(gainDb=0, deepestDb=0, peakDbtp=-math.inf, spots=[])
    gain = js_power(10, gainDb / 20)
    ceiling = js_power(10, ceilingDbtp / 20)
    n = length(ways[0])
    gap = iround(0.1 * sampleRate)
    spots = []
    top = 0
    for i in irange(n):
        p = 0
        for w in ways:
            x = abs(w[i]) * gain
            p = max(p, x)
            # Look between samples only where a peak could reach the ceiling at all.
            if x > 0.5 * ceiling:
                for h in BETWEEN:
                    s = 0
                    for j in range(16):
                        s += h[j] * default(at(w, i - 7 + j), 0)
                    p = max(p, abs(s) * gain)
        top = max(top, p)
        if p <= ceiling:
            continue
        over = 20 * math.log10(div(p, ceiling))
        last = from_end(spots, -1)
        if last and i - last.at < gap:
            last.at = i
            if over > last.overDb:
                last.overDb = over
                last.time = div(i, sampleRate)
        else:
            spots.append(Obj(at=i, time=div(i, sampleRate), overDb=over))
    return Obj(gainDb=gainDb, deepestDb=max([0, *[s.overDb for s in spots]]), peakDbtp=20 * math.log10(max(top, 1e-9)),
        spots=[Obj(time=it.time, overDb=it.overDb) for it in spots])

def measureJoin(channels, opts=undefined):
    """The join of a loop: the end against the beginning.

      floorDb    quiet level (20th percentile of 50 ms blocks) of the first `span` seconds minus that of
                 the last ones: the bed that must run through
      eventDb    loudest 125 ms in the last or first half second over that bed
      stepRatio  step from the last to the first sample over the largest usual step around it
    """
    sampleRate, span, edge = fields(opts, sampleRate=48000, span=2, edge=0.5)
    checkRate(sampleRate)
    ways = channelsOf(channels)
    w = weighted(ways, sampleRate)
    seconds = div(w.n, sampleRate)
    if not seconds >= 2 * span:
        raise RangeError(f"measureJoin: expected at least {text(2 * span)} s of sound")
    block = iround(0.05 * sampleRate)
    def quiet(from_, to):
        p = []
        i = iround(from_ * sampleRate)
        while i + block <= iround(to * sampleRate):
            p.append(spanPower(w, i, i + block))
            i += block
        p.sort()
        return -0.691 + db(p[math.floor(0.2 * len(p))])
    def loudest(from_, to):
        size = iround(0.125 * sampleRate)
        hop = iround(0.02 * sampleRate)
        best = 0
        i = iround(from_ * sampleRate)
        while i + size <= iround(to * sampleRate):
            best = max(best, spanPower(w, i, i + size))
            i += hop
        return -0.691 + db(best)
    before = quiet(seconds - span, seconds)
    after = quiet(0, span)
    bed = min(before, after)
    ratio = 0
    for c in ways:
        near = iround(0.05 * sampleRate)
        n = len(c)
        usual = 1e-7
        for i in range(1, near):
            usual = max(usual, abs(c[i] - at(c, i - 1)), abs(at(c, n - i) - at(c, n - i - 1)))
        ratio = max(ratio, div(abs(c[0] - at(c, n - 1)), usual))
    return Obj(floorDb=after - before, endEventDb=loudest(seconds - edge, seconds) - bed, startEventDb=loudest(0,
        edge) - bed, stepRatio=ratio)

# Limits of `auditSoundtrack`. `over` is the band in which all three finished mixes lay.
SOUNDTRACK_LIMITS = freeze_data(Obj(over=freeze_data([5, 8]),  # dB, mean of voices over the rest
lineOver=2,  # dB, the least any line may stand over the rest
limiterDb=3.5,  # dB, the most the last limiter may take off
joinFloorDb=2,  # dB, the finished mixes stayed under 0.8
joinEventDb=5,  # dB, the finished mixes stayed under 2.1
joinStep=3))

def auditSoundtrack(opts, opts_2=undefined):
    """Checks a finished mix from two stems.

      voices, rest   samples as they go into the mix, with the same gain
      lines          `{ id, start, end }`, seconds
      loop           true when the end meets the start
      targetLufs     loudness the mix is raised to before the limiter; null leaves it as it is
    """
    voices, rest, lines = opts.voices, opts.rest, opts.lines
    sampleRate, loop, targetLufs, ceilingDbtp, limits = fields(opts_2, sampleRate=48000, loop=False, targetLufs=None,
        ceilingDbtp=undefined, limits=None)
    if ceilingDbtp is undefined:
        ceilingDbtp = GAIN_LAW.maxTruePeakDbtp
    t = merge(SOUNDTRACK_LIMITS, limits)
    v = channelsOf(voices)
    r = channelsOf(rest)
    violations = []
    def add(code=undefined, message=undefined, value=undefined, limit=undefined, more=undefined, *_):
        if more is undefined:
            more = Obj()
        return push(violations, merge(Obj(code=code, message=message, value=number(fixed(value, 2)), limit=limit),
            more))
    over = voicesOverStreet(v, r, lines, Obj(sampleRate=sampleRate))
    if length(lines):
        if over.mean > t.over[1]:
            add("VOICES_TOO_CLOSE", f"the voices stand {fixed(over.mean, 1)} dB over the rest and sound pasted on",
                over.mean, t.over[1])
        if over.mean < t.over[0]:
            add("VOICES_SUNK", f"the voices stand only {fixed(over.mean, 1)} dB over the rest", over.mean, t.over[0])
        for l in over.lines:
            if l.over < t.lineOver:
                add("LINE_BURIED", f"\"{text(l.id)}\" stands {fixed(l.over, 1)} dB over the rest", l.over, t.lineOver,
                    Obj(id=l.id, time=l.start))
    ways = max(length(v), length(r))
    def fn(_, k):
        a = at(v, min(k, length(v) - 1))
        b = at(r, min(k, length(r) - 1))
        if length(a) != length(b):
            raise RangeError("auditSoundtrack: voices and rest differ in length")
        return Float64Array([x + b[i] for i, x in enumerate(a)])
    mix = [fn(undefined, i) for i in irange(ways)]
    limiter = limiterReserve(mix, Obj(targetLufs=targetLufs, ceilingDbtp=ceilingDbtp, sampleRate=sampleRate))
    if limiter.deepestDb > t.limiterDb:
        worst = fold(limiter.spots, lambda a, b: b if b.overDb > a.overDb else a)
        add("LIMITER_DEEP",
            f"the limiter has to take {fixed(worst.overDb, 1)} dB off at {fixed(worst.time, 2)} s; lower that sound before it",
            worst.overDb, t.limiterDb, Obj(time=worst.time))
    join = None
    if loop:
        join = measureJoin(mix, Obj(sampleRate=sampleRate))
        if abs(join.floorDb) > t.joinFloorDb:
            add("JOIN_LEVEL",
                f"the bed {"rises" if join.floorDb > 0 else "falls"} by {fixed(abs(join.floorDb), 1)} dB where the loop begins again",
                join.floorDb, t.joinFloorDb)
        for where, value in [["last", join.endEventDb], ["first", join.startEventDb]]:
            if value > t.joinEventDb:
                add("JOIN_EVENT",
                    f"a sound {fixed(value, 1)} dB over the bed lies in the {text(where)} half second and marks the join",
                    value, t.joinEventDb, Obj(where=where))
        if join.stepRatio > t.joinStep:
            add("JOIN_CLICK", "the wave steps where the end meets the start and will click", join.stepRatio, t.joinStep)
    return withChecked(Obj(ok=len(violations) == 0, violations=violations, voicesOver=over, limiter=limiter, join=join),
        Obj(lines=length(lines), samples=length(mix[0])), Obj(name="auditSoundtrack"))

