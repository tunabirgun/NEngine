# SPDX-License-Identifier: MIT
# Translated from src/characters/talking.js. Do not edit.
"""NEngine Talking & Listening

Adds what people do with hands, head and trunk while they talk and listen to a finished pose:
seated, standing, walking or at work. The result depends on the time alone.

- A hand is led through a list of places and home again. Every move is a smooth step with zero speed
  and acceleration at both ends, moves may overlap, and the weights of all places add up to one, so
  preparation, stroke, hold and return run into each other without a corner.
- `hit` is the moment a stroke arrives. Take it from a stressed syllable measured in the recording
  (`timeSyllables`); a time guessed from the text can be half a second off.
- Trunk and head start first, the elbow leads the hand, the wrist and the fingers follow.
- Listeners turn to the speaker after the first word, stay turned to the end and answer once.
- A gaze lets go when its target passes behind the back, so a head never flips from side to side.
- Movement is planned for the size at which it is seen (`talkScale`): what is right in degrees can
  be less than two pixels in a wide shot.
- Rests need no limit. A resting hand may stay where it is for the whole line.

Places are `[outward, up, forward]` in metres for a figure of 1.768 m, counted from the shoulder of
that hand on axes that turn with the chest about the vertical. A move `in: 'home'` counts from where
the hand rests or works, `in: 'head'` from the head, `in: 'world'` in stage metres.
Hand 0 is the right hand. Times are seconds, angles of a score are degrees.
"""
import math
from ..js import (Float64Array, Map, Obj, RangeError, Regex, Set, at as js_at, default, div, entries, every, fields,
    fixed, flat, fold, freeze_data, from_end, from_entries, get, irange, iround, is_finite, is_nan, join, length,
    map_with, merge, nil, number, pairs, push, put, rem, same, slice_of, sort, take as js_take, text, truthy, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, DEG, hash01, hashSeed)
from .figures import RIG, HAND_PRESETS, blendHandShape, clonePose
from .hand_poses import HAND_POSES
from .pose_schema import GAZE_LETS_GO, GAZE_FADE, materializeSpineDistribution
from .body_outline import bodyOutlineOf, armDepth, clearArms, applyRaw
from .clothing import restClothes
from .arm_posture import readArmPosture, ARM_POSTURE_LIMITS

# ── Steps, profiles and slow drift ───────────────────────────────────────────
def step(t, start=undefined, take=undefined):
    """Minimum-jerk step from 0 to 1 over `[start, start + take]`."""
    u = clamp(div(t - start, take), 0, 1)
    return u * u * u * (10 + u * (6 * u - 15))

def bump(t, start, take=undefined):
    """One smooth rise and fall over `[start, start + take]`, 1 in the middle."""
    u = clamp(div(t - start, take), 0, 1)
    return 64 * (u * (1 - u)) ** 3

# Speed profiles, the integral of u^a (1 - u)^b. `soft` leaves quickly and lands gently, `even` is the
# plain reach, `stroke` gathers speed, `drop` lets go late and falls like a tired arm.
POWERS = Obj(soft=[2, 4], even=[2, 2], stroke=[3, 2], drop=[4, 2])

def profileOf(item):
    a, b = js_take(item, 2)
    coef = Float64Array(a + b + 2)
    c = 1
    whole = 0
    for k in irange(0, b, last=True):
        coef[a + k + 1] = div((-1 if k % 2 else 1) * c, a + k + 1)
        whole += coef[a + k + 1]
        c = c * (b - k) / (k + 1)
    def at(x=undefined, *_):
        u = clamp(x, 0, 1)
        y = 0
        for k in range(len(coef) - 1, 0, -1):
            y = (y + coef[k]) * u
        return div(y, whole)
    # Share of its time after which a move has done all but 1.5 percent of its way: it is seen to arrive.
    arrive = 1
    while at(arrive - 0.005) > 0.985:
        arrive -= 0.005
    return freeze_data(Obj(at=at, arrive=arrive))

# `{ soft, even, stroke, drop }`, each with `at(u)` and `arrive`, the share of its time at which it lands.
TALK_PROFILES = freeze_data(from_entries([[k, profileOf(p)] for k, p in entries(POWERS)]))

def go(t, start, take=undefined, profile=undefined):
    return TALK_PROFILES[profile].at(div(t - start, take))

def pick(seed, k=undefined, *_):
    return hash01(seed, k)

def drift(t, seed, gap=undefined):
    """Slow wandering of about -1 to 1 that follows no beat: overlapping steps to hashed places, `gap` seconds apart."""
    n = math.floor(div(t, gap))
    v = 0
    last = 0
    for k in range(n - 4, n + 1 + 1):
        place = 2 * pick(seed, 3 * k) - 1
        begin = (k + 0.55 * (pick(seed, 3 * k + 1) - 0.5)) * gap
        v += (place - last) * step(t, begin, gap * (1.6 + 1.1 * pick(seed, 3 * k + 2)))
        last = place
    return v

# ── Timing and size ──────────────────────────────────────────────────────────
TALK_TIMING = freeze_data(Obj(
# A stroke is seen to arrive this long before the vowel of its syllable.
lead=0.05, 
# Start of each part of a gesture against the hand.
follow=freeze_data(Obj(head=-0.18, chest=-0.12, elbow=-0.05, wrist=0.05, fingers=0.09)), 
# A hand that has arrived goes on after this long, unless its move says `stay`.
parked=0.42, 
# Time from the end of the first word until a listener begins to turn, shortest and longest.
reaction=freeze_data([0.08, 0.34])))

# How far a face has to travel with a phrase to be seen, as a share of the picture height. In films of
# unposed talk the face travels 4 to 8 cm with a phrase, here 6 cm on a main stress, of which about 4 show in
# the picture. At 0.0021 of the height, 6 pixels of 2880, viewers saw a speaker move; below 5 pixels they
# called the same gestures frozen.
SEEN_SHARE = 0.0021
NATURAL_FACE = 0.039
LARGEST = 1.35

def talkScale(view=undefined):
    """Size of head and trunk movement for a picture. `view`: `{ pixelsPerMetre, height }`, see
    `pixelsPerMetre()` in `core`. Returns `size`
    (1 is ordinary talk), `face`, the travel aimed at in metres, `pixels`, the same in pixels, and `enough`.
    Movement never shrinks below ordinary talk and never grows beyond 1.35: `enough: false` means that the
    people are too small in this picture, and the camera has to come closer, not the gestures grow.
    """
    if view is undefined:
        view = None
    if not view:
        return freeze_data(Obj(size=1, face=NATURAL_FACE, pixels=None, needed=None, enough=True))
    ppm, height = view.pixelsPerMetre, view.height
    if not ppm > 0 or not height > 0:
        raise RangeError("Expected a view with positive pixelsPerMetre and height")
    needed = SEEN_SHARE * height
    size = clamp(div(needed, ppm * NATURAL_FACE), 1, LARGEST)
    pixels = ppm * NATURAL_FACE * size
    return freeze_data(Obj(size=size, face=NATURAL_FACE * size, pixels=pixels, needed=needed,
        enough=pixels >= needed - 1e-9))

# ── Hand shapes ──────────────────────────────────────────────────────────────
def relaxedOpen(w):
    return blendHandShape(HAND_POSES.palm_open, HAND_POSES.relaxed, w)

def together(shape, *_):
    """The same hand with its fingers side by side."""
    joints = [*shape.joints]
    for d, q in enumerate([1, 0, -2, -5]):
        put(joints, 4 * (d + 1) + 3, q * DEG)
    return merge(shape, joints=joints)

# Shapes of a hand that talks: never flat, never stretched. Any `HAND_POSES` or `HAND_PRESETS` name works too.
TALK_SHAPES = freeze_data(Obj(open=relaxedOpen(0.2), loose=relaxedOpen(0.42), relaxed=HAND_POSES.relaxed,
    cupped=together(relaxedOpen(0.62)), point=HAND_POSES.point, one=HAND_POSES.count_one, two=HAND_POSES.count_two,
    fist=blendHandShape(HAND_POSES.fist, HAND_POSES.relaxed, 0.3), pinch=HAND_POSES.pinch))

def shapeOf(name, *_):
    if nil(name):
        return TALK_SHAPES.loose
    if not isinstance(name, str):
        return name
    shape = js_at(HAND_PRESETS, name) if nil(got := js_at(HAND_POSES, name) if nil(js_at(TALK_SHAPES,
        name)) else js_at(TALK_SHAPES, name)) else got
    if not shape:
        raise RangeError(f"Unknown hand shape \"{text(name)}\"")
    return shape

# ── Syllables ────────────────────────────────────────────────────────────────
def timeSyllables(lines, measured):
    """Times of the syllables of all lines, in seconds of the scene.

    `lines`: `{ id: { speaker, start, end } }`. `measured`: `{ id: { words: [text], syllables: [{ word, on,
    off, start, stress, prominence }] } }` with times from the start of the recording; `word` is an index
    into `words`, `on` and `off` bound the vowel, `start` is the onset of the syllable (default `on`),
    `stress` is 2 for the main stress of a phrase, 1 for others and 0 for none.

    Returns `at(id, word, n)`, the vowel onset of the most stressed syllable of the nth use of a word,
    `end(id, word, n)`, the end of its last vowel, `of(id)`, all syllables, `span(id)`, first onset and last
    vowel end, and `pauses(id)`, silences longer than 0.28 s.
    """
    table = Obj()
    for id, line in entries(lines):
        if not line.end > line.start:
            raise RangeError(f"Line \"{text(id)}\" needs a start before its end")
        m = get(measured, id)
        if not m:
            continue
        def fn(s, i):
            if not s.off > s.on or js_at(m.words, s.word) is undefined:
                raise RangeError(f"Line \"{text(id)}\", syllable {text(i)}: expected a word index and on < off")
            return freeze_data(Obj(word=m.words[s.word], index=s.word, stress=default(s.stress, 0),
                prominence=default(s.prominence, 0), start=line.start + (s.on if nil(s.start) else s.start),
                on=line.start + s.on, off=line.start + s.off))
        table[id] = map_with(m.syllables, fn)
    def find(id=undefined, word=undefined, n=undefined, *_):
        own = [s for s in default(js_at(table, id), []) if s.word == word]
        use = js_at([*Set([s.index for s in own])], n)
        if use is undefined:
            raise RangeError(f"Line \"{text(id)}\" has no word \"{text(word)}\" ({text(n)}); it says: {join([*Set([s.word for s in default(js_at(table, id), [])])], " ")}")
        return [s for s in own if same(s.index, use)]
    def at_2(id=undefined, word=undefined, n=undefined, *_):
        if n is undefined:
            n = 0
        return fold(find(id, word, n), lambda a, b: b if b.stress > a.stress else a).on
    def end(id=undefined, word=undefined, n=undefined, *_):
        if n is undefined:
            n = 0
        return from_end(find(id, word, n), -1).off
    def span(id, *_):
        s = js_at(table, id)
        if not nil(s) and len(s):
            return [s[0].start, from_end(s, -1).off]
        if not js_at(lines, id):
            raise RangeError(f"Unknown line \"{text(id)}\"")
        return [lines[id].start, lines[id].end]
    def firstWord(id, *_):
        s = js_at(table, id)
        if not (not nil(s) and len(s)):
            return lines[id].start + 0.25
        return from_end([q for q in s if same(q.index, s[0].index)], -1).off
    def pauses(id, *_):
        s = default(js_at(table, id), [])
        out = []
        for i in range(1, len(s)):
            if s[i].start - js_at(s, i - 1).off > 0.28:
                out.append([js_at(s, i - 1).off, s[i].start])
        return out
    return freeze_data(Obj(lines=lines, of=lambda id, *_: default(js_at(table, id), []), at=at_2, end=end, span=span, 
# End of the first word, or a quarter second into a line that was not measured.
firstWord=firstWord, pauses=pauses))

# ── Planning of one hand ─────────────────────────────────────────────────────
HOME = "home"
FRAMES = Set(["body", "home", "head", "world"])

def leaveInTime(moves):
    """Hands do not wait in the air: the way home begins soon after the word, and a long wait becomes a slow way back by a third."""
    out = []
    for j, m in pairs(moves):
        out.append(m)
        next_ = js_at(moves, j + 1)
        if not next_ or m.home or m.keep or m.calm or m.stay or m["in"] == "world":
            continue
        there = max(default(m.hit, 0), m.start + TALK_PROFILES[m.speed].arrive * m.take)
        off = there + TALK_TIMING.parked
        if next_.home:
            if next_.start > off:
                next_.start = max(off, m.start + 0.02, m.start + m.take - next_.take + 0.05)
            continue
        until = next_.start + 0.35 * next_.take
        take = min(0.95, until - off)
        if take > 0.42 and off + take > m.start + m.take:
            out.append(merge(m, start=off, take=take, hit=None, word=None, kind="recovery", speed="soft", over=0,
                toward=0.34, arc=[0, 0, 0]))
    return out

def outward(m, *_):
    """A raised open hand is shown to the other person: the higher it is, the less its palm looks up at the own face."""
    if m.aim or m.self or m["in"] == "head" or m["in"] == "world" or not m.palm > 78:
        return m.palm
    rise = clamp((m.to[1] - 0.08) / 0.14 if m["in"] == "home" else (m.to[1] + 0.22) / 0.22, 0, 1)
    return lerp(m.palm, 78, 0.75 * rise)

SPEED_OF = Obj(stroke="stroke", preparation="soft", recovery="drop")

def planMoves(moves, label):
    """Turns `hit` into a start, fills in what a move leaves open and checks the order."""
    if not (not nil(moves) and len(moves)):
        raise RangeError(f"{text(label)}: expected at least one move")
    before = None
    def fn(m):
        nonlocal before
        home = m.to == HOME
        take = (0.85 if home else 0.45) if nil(m.take) else m.take
        kind = ("return" if home else "stroke" if not nil(m.hit) else "preparation") if nil(m.kind) else m.kind
        speed = ("drop" if take > 0.9 else "even") if nil(got := js_at(SPEED_OF,
            kind) if nil(m.speed) else m.speed) else got
        if not js_at(TALK_PROFILES, speed):
            raise RangeError(f"{text(label)}: unknown speed \"{text(speed)}\"")
        if not take > 0:
            raise RangeError(f"{text(label)}: a move needs a positive \"take\"")
        start = m.hit - TALK_TIMING.lead - TALK_PROFILES[speed].arrive * take if nil(m.start) else m.start
        if not is_finite(start):
            raise RangeError(f"{text(label)}: a move needs \"hit\" or \"start\"")
        if before and start < before.start:
            raise RangeError(f"{text(label)}: moves are out of order at {fixed(start, 2)} s")
        if before and start + take < before.start + before.take:
            raise RangeError(f"{text(label)}: a move at {fixed(start, 2)} s ends before the one it follows")
        frame = default(m["in"], "body")
        if not FRAMES.has(frame):
            raise RangeError(f"{text(label)}: unknown frame \"{text(frame)}\"")
        if not home and not (isinstance(m.to, list) and length(m.to) == 3 and every(m.to, is_finite)):
            raise RangeError(f"{text(label)}: a move needs a place [outward, up, forward] or 'home'")
        name = get(before, "name") if nil(m.shape) else m.shape
        own = Obj({"start": start, "take": take, "home": home, "hit": default(m.hit, None), "word": default(m.word,
            None), "kind": kind, "speed": speed, "over": (1 if kind == "stroke" else 0) if nil(m.over) else m.over,
            "in": frame, "to": None if home else m.to, "shape": None if home else shapeOf(name), "name": name,
            "palm": default(get(before, "palm") if nil(m.palm) else m.palm, 70), "wrist": default(m.wrist, 0),
            "turn": default(m.turn, 0), "elbow": default(get(before, "elbow") if nil(m.elbow) else m.elbow, 0),
            "aim": default(m.aim, None), "arc": default(m.arc, [0.03, 0, 0.02]), "loose": default(m.loose, 1),
            "keep": default(m.keep, False), "calm": default(m.calm, False), "stay": default(m.stay, False),
            "self": default(m.self, False), "wide": default(m.wide, False), "toward": 0, "turned": 0})
        if not home:
            own.turned = outward(own)
        before = own
        return own
    out = [fn(v) for v in moves]
    if not from_end(out, -1).home:
        raise RangeError(f"{text(label)}: the last move must go home")
    return leaveInTime(out)

def smallSteps(moves, stressed, seed, size):
    """What a hand does while it stays out: small steps from the wrist on the stressed syllables that follow,
    each a little different, and in between a slow sinking with fingers that let go.
    """
    out = []
    for j, m in pairs(moves):
        next_ = js_at(moves, j + 1)
        if m.home or m.keep or not next_:
            continue
        from_ = m.start + m.take
        until = next_.start
        calm = 0.45 if m.calm else 1
        last = default(m.hit, from_)
        n = 0
        for q in stressed:
            if q.on < last + 0.3 or q.on < from_ + 0.04 or q.on + 0.08 > until:
                continue
            a, b, c = js_take([pick(seed + j, 5 * n + k) for k in [0, 1, 2]], 3)
            last = q.on
            n += 1
            deep = calm * size * (0.026 if q.stress == 2 else 0.016) * (0.7 + 0.7 * b)
            out.append(Obj(hold=False, hit=q.on, down=0.21 + 0.10 * c, up=0.34 + 0.26 * a, back=0.45 + 0.4 * b,
                by=[deep * (c - 0.45), -deep, deep * (0.25 + 0.5 * a)], wrist=calm * (10 if q.stress == 2 else 6) * (0.6
                + 0.8 * c)))
        # The hold runs from the arrival into the next move, so that it ends inside a movement.
        a0 = m.start + 0.72 * m.take
        long = until + 0.45 * next_.take - a0
        if long > 0.25 and m["in"] != "head":
            out.append(Obj({"hold": True, "from": a0, "take": long, "until": until, "by": [0.010 * (pick(seed,
                60 + j) - 0.5), -calm * min(0.050, 0.022 + 0.026 * long), 0.012 * (pick(seed, 70 + j) - 0.6)],
                "wrist": calm * (5 + 5 * pick(seed, 80 + j)), "relax": min(0.62, 0.26 + 0.32 * long)}))
    return out

REACH_OF_TAIL = 1.3

def compileHand(moves, small, chest):
    """A planned hand with its working memory: weights of all places for hand, elbow, wrist, fingers and chest."""
    n = len(moves)
    return freeze_data(Obj({"moves": freeze_data(map_with(moves, (lambda value, *_: freeze_data(value)))),
        "small": freeze_data(small), "chest": chest, "from": moves[0].start - 0.3, "until": js_at(moves,
        n - 1).start + REACH_OF_TAIL * js_at(moves, n - 1).take + 0.2,
        "counts": Regex("two|one|point|count").test(join([m.name for m in moves], " ")),
        "calm": any(m.calm for m in moves), "pos": Float64Array(n), "elbow": Float64Array(n), "wrist": Float64Array(n),
        "fingers": Float64Array(n), "trunk": Float64Array(n), "early": Float64Array(n), "late": Float64Array(n),
        "spots": Float64Array(3 * n)}))

def weigh(out, moves, t, lag, slow=1, least=0):
    """Weights of the places when every move is shifted by `lag` and stretched by `slow`; no move is shorter than
    `least`, since fingers open more slowly than a hand can be flicked. Returns their sum.
    """
    n = length(moves)
    next_ = 0
    sum = 0
    i = n - 1
    while i >= 0:
        k = moves[i]
        own = k.take * slow
        take = max(own, least)
        w = go(t, k.start + lag - 0.45 * (take - own), take, k.speed)
        out[i] = 0 if k.home else w - next_
        sum += out[i]
        next_ = w
        i -= 1
    return sum

# ── Planning of head and trunk ───────────────────────────────────────────────
def posed(t, k):
    """A pose of head or trunk that is taken and given up: a little too far, back, and sinking by a third while it lasts."""
    w = go(t, k["from"], k.take, k.speed) - step(t, k.until, k.back)
    long = k.until - k["from"] - k.take
    if long < 0.15:
        return w
    return w + 0.14 * bump(t, k["from"] + 0.62 * k.take, 0.62) - min(0.36, 0.16 + 0.16 * long) * (step(t,
        k["from"] + k.take, long + 0.4 * k.back) - step(t, k.until, k.back))

TURN_TAKES = [0.22, 0.41, 0.27, 0.56, 0.34]

def headMove(k, label):
    if k.kind == "nod":
        return merge(Obj(trunk=0.42, down=0.26, up=0.5, pitch=0, yaw=0, roll=0), k)
    if k.kind == "shake":
        # Side to side and dying away, no two turns of the same length.
        turns = default(k.turns, [1, -1.15, 0.7, -0.3])
        at = k["from"]
        def fn(to, i):
            nonlocal at
            take = TURN_TAKES[rem(i, 5)] * (0.94 + 0.12 * pick(label, 20 + i)) * default(k.pace, 1)
            part = Obj(at=at, take=take * 1.35, by=to - (js_at(turns, i - 1) if i else 0))
            at += take
            return part
        parts = map_with(turns, fn)
        push(parts, Obj(at=at, take=0.6, by=-from_end(turns, -1)))
        return merge(Obj(yaw=7), k, parts=parts, end=at + 0.6)
    if k.kind != "set":
        raise RangeError(f"{text(label)}: a head move is a 'nod', a 'shake' or a 'set'")
    take = default(k.take, 0.55)
    return merge(Obj(pitch=0, yaw=0, roll=0, speed="even"), k, take=take, back=default(k.back, take * 1.2))

def bodyMove(k=undefined, *_):
    return merge(Obj(lean=0, tilt=0, twist=0, speed="soft", take=0.6, back=0.9), k)

def headFromSpeech(words, id, size, seed, own, quiet):
    """Single nods on stressed syllables and a new settling of the head after every pause, none like the other."""
    moves = [*own]
    s = words.of(id)
    if not len(s):
        return moves
    # A written nod or shake has the head to itself; a written pose is held while the voice goes on in it.
    def near(k, t=undefined, *_):
        return t > (k.hit - 0.35 if nil(k["from"]) else k["from"]) - 0.05 and t < (k.hit + 0.45 if nil(got := k.end
            if nil(k.until) else k.until) else got)
    def taken(t):
        return any(k.kind != "set" and near(k, t) for k in own)
    def heldAt(t):
        return any(k.kind == "set" and near(k, t) for k in own)
    last = -math.inf
    if not quiet:
        for i, q in pairs(s):
            main = q.stress == 2
            if not q.stress or q.on - last < (0.3 if main else 0.62) or taken(q.on):
                continue
            a, b, c, skip = js_take([pick(seed, 4 * i + k) for k in [0, 1, 2, 3]], 4)
            # Not every lesser stress gets a nod, or an even rhythm of the voice becomes a beat of the head.
            if not main and skip < 0.3:
                continue
            last = q.on
            free = 0.4 if heldAt(q.on) else 1
            depth = (0.72 if free < 1 else 1) * size * (8.7 + 6.1 * a if main else 3.8 + 3.2 * a) * clamp(1 + 0.18
                * q.prominence, 0.7, 1.35)
            moves.append(headMove(Obj(kind="nod", hit=q.on, down=0.24 + 0.10 * b, up=0.42 + 0.26 * c, pitch=depth,
                yaw=(b - 0.5) * 9.4 * size * (1.2 if main else 1) * free, roll=(c - 0.5) * 8 * size * free,
                trunk=0.375 if main else 0.22), id))
    marks = [s[0].start - 0.25, *[until - 0.12 for _, until, *_ in words.pauses(id)], from_end(s, -1).off + 0.15]
    i_2 = 0
    while i_2 + 1 < len(marks):
        moves.append(headMove(Obj({"kind": "set", "from": marks[i_2], "until": marks[i_2 + 1],
            "take": 0.5 + 0.25 * pick(seed, 40 + i_2), "pitch": (pick(seed, 50 + i_2) - 0.55) * 8.7 * size,
            "yaw": (pick(seed, 60 + i_2) - 0.5) * 14.5 * size, "roll": (pick(seed, 70 + i_2) - 0.5) * 13 * size}), id))
        i_2 += 1
    return moves

# A turn takes longer the further it goes: from 35 degrees on, by this share for every radian.
LONG_TURN = 0.45
SHORT_TURN = 35 * DEG
FARTHEST = 1.35

# First and last moment at which each kind of movement differs from zero.
def breath(item=undefined, *_):
    at, deep = js_take(item, 2)
    return [at - 0.52, at + 1.75 if deep > 0 else at + 2.3]
PARTS = Obj(head=lambda k, *_: [k.hit - k.down * 1.35 - 0.12, k.hit + 0.16 + 1.25 * k.up] if k.kind == "nod"
    else [k["from"], k.end] if k.kind == "shake" else [k["from"], k.until + k.back], body=lambda k, *_: [k["from"],
    k.until + k.back], breath=breath, look=lambda k=undefined, *_: [k["from"], k.until + 0.12 + 1.5 * k.take * (1
    + LONG_TURN * (FARTHEST - SHORT_TURN))])

# ── Body frames of a pose ────────────────────────────────────────────────────
_euler = T.Euler(0, 0, 0, "YXZ")
_one = T.Vector3(1, 1, 1)
_p = T.Vector3()
_q = T.Quaternion()
_m = T.Matrix4()
_spine = Obj(lumbar=Obj(pitch=0, yaw=0, roll=0), thoracic=Obj(pitch=0, yaw=0, roll=0), cervical=Obj(pitch=0, yaw=0,
    roll=0))

def link(out, x, y, z=undefined, pitch=undefined, yaw=undefined, roll=undefined):
    return out.multiply(_m.compose(_p.set(x, y, z), _q.setFromEuler(_euler.set(pitch or 0, yaw or 0, roll or 0)), _one))

def chestOf(out, pose, scale, head=None):
    """Chest and, when asked for, head of a pose as matrices in stage metres."""
    r = pose.root
    h = pose.hips
    d = materializeSpineDistribution(pose, _spine)
    out.compose(_p.set(r.x if truthy(r.x) else 0, r.y if truthy(r.y) else 0, r.z if truthy(r.z) else 0),
        _q.setFromEuler(_euler.set(0, r.yaw or 0, 0)), _one).scale(_p.set(scale, scale, scale))
    link(out, div(h.dx or 0, scale), div(h.dy or 0, scale), div(h.dz or 0, scale), h.pitch, h.yaw, h.roll)
    link(out, 0, 0, 0, d.lumbar.pitch, d.lumbar.yaw, d.lumbar.roll)
    link(out, 0, RIG.lumbarY + div(pose.chestLift or 0, scale), 0, d.thoracic.pitch, d.thoracic.yaw, d.thoracic.roll)
    if head:
        k = pose.head
        link(head.copy(out), 0, RIG.cervicalY, 0.004, d.cervical.pitch + 0.35 * (k.pitch or 0),
            d.cervical.yaw + 0.35 * (k.yaw or 0), d.cervical.roll + 0.35 * (k.roll or 0))
        link(head, 0, RIG.headFromCervicalY, 0.004, 0.65 * (k.pitch or 0), 0.65 * (k.yaw or 0), 0.65 * (k.roll or 0))
    return out

LUMBAR_SHARE = Obj(pitch=0.42, yaw=0.14, roll=0.35)

def bend(pose=undefined, axis=undefined, v=undefined, *_):
    """Bends the trunk; a pose that spells out its spine segments gets the shares there."""
    if not v:
        return
    pose.spine[axis] = (js_at(pose.spine, axis) or 0) + v
    d = pose.spineDistribution
    if not get(d, "lumbar"):
        return
    d.lumbar[axis] = (js_at(d.lumbar, axis) or 0) + LUMBAR_SHARE[axis] * v
    d.thoracic[axis] = (js_at(d.thoracic, axis) or 0) + (1 - LUMBAR_SHARE[axis]) * v

# ── Talk ─────────────────────────────────────────────────────────────────────
# Share of a turn of the trunk that a resting hand follows.
REST_TURN = 0.6

# Pause after which a look at the same person starts anew, in seconds.
SAME_TALK = 1.6

def asList(x):
    return [] if nil(x) else x if isinstance(x, list) else [x]

def createTalk(opts):
    """Plans who talks and who listens. Returns a talk with
      `pose(figure, base, who, t, { busy, gaze })`   a new pose
      `layer(pose, figure, who, t, { busy, gaze })`  the same, written into a pose that the caller owns
      `values(who, t)`                               head and trunk alone, in radians and metres
      `acts`, `scale`, `warnings`

    `score.lines`: `[{ line, who, to, hands, look, head, body, breath, lean, quiet, still }]`. `who` defaults to
      the speaker of the line. `to` names the people spoken to: the speaker looks at the first of them, and
      everybody named listens. `hands`: `{ 0: [move], 1: [move] }`. `head`: `[{ kind: 'nod', hit, pitch } |
      { kind: 'shake', from, yaw } | { kind: 'set', from, until, pitch, yaw, roll }]` on top of the nods that come
      from the syllables; `quiet` keeps only the written ones, `still` none. `body`: `[{ from, until, lean, tilt,
      twist }]`. `breath`: `[[time, depth]]`, below 0 a sigh. `look`: `[{ at, from, until }]`.
    `score.listeners`: `[{ line, who, look, nods, tilt, hands, body, still }]` for listeners who do something of
      their own. What an entry leaves out is planned: the turn to the speaker and one late answer.
    `score.actions`: `[{ who, from, until, hands, look, nods, body, adjust }]` for movement without a line.
      `adjust(pose, figure, t)` may change hips and feet; it has to leave the pose as it is at both ends.

    A move of a hand: `{ hit | start, to, take, in, shape, palm, wrist, elbow, speed, aim, arc, over, stay, calm,
      keep }`. `palm`: 0 looks down, 90 to the middle, 170 up. `stay` holds the place until the next move, `keep`
      leaves grip and turn of a hand that carries something, `aim: { fingers, palm }` gives directions instead.

    `people`: `{ who: { size, head, seed } }`, the manner of a person. `placeOf(name, t)` returns the stage point
    somebody looks at, for a person the face. `loop` in seconds: movement runs on across the join. `view`: see
    `talkScale`.
    """
    words, score, people, placeOf, loop, view = fields(opts, words=undefined, score=undefined, people=Obj(),
        placeOf=None, loop=math.inf, view=None)
    scale = talkScale(view)
    acts = []
    actsOf = Map()
    warnings = []
    if not scale.enough:
        warnings.append(f"At {fixed(view.pixelsPerMetre, 0)} pixels per metre a face travels {fixed(scale.pixels, 1)} pixels with a phrase and needs {fixed(scale.needed, 1)}: bring the camera closer.")
    def personOf(who):
        return merge(Obj(size=1, head=1, seed=hashSeed(who)), people[who])

    def handsOf(source, label, seed, size, stressed):
        out = [None, None]
        for i, moves in entries(default(source, Obj())):
            if i != "0" and i != "1":
                raise RangeError(f"{text(label)}: hands are 0 (right) and 1 (left)")
            plan = planMoves(moves, f"{text(label)}, hand {text(i)}")
            # How much each place takes the shoulder along: twist, tilt and lean of the chest.
            side = 1 if truthy(number(i)) else -1
            def fn(m):
                if m.home:
                    return [0, 0, 0]
                o, u, f = js_take(m.to if m["in"] == "body" else [m.to[0], -0.42,
                    0.14 + m.to[2]] if m["in"] == "home" else [0.02, -0.02, 0.24], 3)
                return [-side * (0.17 * (f - 0.12) - 0.10 * max(0, o)) * size, side * 0.05 * clamp(u + 0.42, 0,
                    0.7) * size, 0.03 * clamp(f - 0.2, -0.1, 0.3)]
            chest = [fn(v) for v in plan]
            put(out, i, compileHand(plan, smallSteps(plan, stressed, seed + 17 * number(i), size), chest))
        return out

    drafts = []
    def add(a=undefined, *_):
        return push(drafts, a)

    def settle(a=undefined, *_):
        """Every part of an act lies inside its span, so nothing is cut off before it has come to rest."""
        from_ = a["from"]
        until = a.until
        def cover(item, *_):
            nonlocal from_, until
            x, y = js_take(item, 2)
            if not is_finite(x) or not is_finite(y):
                raise RangeError(f"{text(a.label)}: a movement has no time")
            from_ = min(from_, x - 0.02)
            until = max(until, y + 0.02)
        for h in a.hands:
            if h:
                cover([h["from"], h.until])
        for part, spanOf in entries(PARTS):
            for k in js_at(a, part):
                cover(spanOf(k))
        if until - from_ > loop:
            raise RangeError(f"{text(a.label)} is longer than the loop")
        act = freeze_data(merge(a, Obj({"look": freeze_data(map_with(a.look, (lambda value, *_: freeze_data(value)))),
            "from": from_, "until": until})))
        acts.append(act)
        if not actsOf.has(a.who):
            actsOf.set(a.who, [])
        actsOf.get(a.who).append(act)

    def looksOf(list_, chest, planned):
        def fn(k):
            if not isinstance(k.at, list) and not placeOf:
                raise RangeError(f"A look at \"{text(k.at)}\" needs placeOf(name, t)")
            return merge(Obj(take=0.5, w=1, chest=chest, own=0.5, planned=planned), k)
        return [fn(v) for v in list_]

    listeners = [*default(score.listeners, [])]
    for e in default(score.lines, []):
        line = js_at(words.lines, e.line)
        if not line:
            raise RangeError(f"Unknown line \"{text(e.line)}\"")
        who = line.speaker if nil(e.who) else e.who
        person = personOf(who)
        seed = hashSeed(e.line, person.seed)
        first, last = js_take(words.span(e.line), 2)
        stressed = [q for q in words.of(e.line) if q.stress]
        own = [headMove(k, e.line) for k in default(e.head, [])]
        to = asList(e.to)
        for other in to:
            if not any(k.line == e.line and k.who == other for k in listeners):
                listeners.append(Obj(line=e.line, who=other))
        look = ([Obj({"at": to[0], "from": first - 0.45, "until": last + 0.4})] if len(to) and placeOf
            else []) if nil(e.look) else e.look
        add(Obj({"label": e.line, "line": e.line, "who": who, "role": "speaker", "to": freeze_data(to),
            "from": first - 0.75, "until": last + 1.55, "first": first, "last": last, "hands": handsOf(e.hands, e.line,
            seed, person.size, stressed), "head": own if e.still else headFromSpeech(words, e.line, person.head, seed,
            own, e.quiet), "breath": [[first, 1], *[[b, clamp((b - a) / 0.8, 0.35, 0.8)] for a, b,
            *_ in words.pauses(e.line)], *default(e.breath, [])], "look": looksOf(look, 0.2, not truthy(e.look)),
            "body": [bodyMove(v) for v in default(e.body, [])], "lean": default(e.lean, 1.5), "person": person,
            "seed": seed, "still": bool(e.still)}))
    for e_2 in listeners:
        line = js_at(words.lines, e_2.line)
        if not line:
            raise RangeError(f"Unknown line \"{text(e_2.line)}\"")
        label = f"{text(e_2.line)}, {text(e_2.who)}"
        person = personOf(e_2.who)
        seed_2 = hashSeed(label, person.seed)
        first, last = js_take(words.span(e_2.line), 2)
        soon, late = js_take(TALK_TIMING.reaction, 2)
        turn = words.firstWord(e_2.line) + lerp(soon, late, pick(seed_2, 1))
        # One answer after the last word, once, and a slight lean towards the speaker after the main stress.
        main = 0.5 * (first + last) if nil(got := get(fold(words.of(e_2.line), lambda a,
            b: b if b.stress > default(get(a, "stress"), 0) else a, None), "on")) else got
        nods = ([] if e_2.still else [[last + lerp(0.12, 0.42, pick(seed_2, 2)), lerp(11, 17, pick(seed_2,
            3))]]) if nil(e_2.nods) else e_2.nods
        head = [headMove(Obj(kind="nod", hit=hit, pitch=pitch, down=0.26 + 0.06 * pick(seed_2, 10 + i),
            up=0.48 + 0.2 * pick(seed_2, 20 + i)), label) for i, (hit, pitch, *_) in enumerate(nods)]
        if e_2.tilt:
            push(head, headMove(Obj({"kind": "set", "from": e_2.tilt[0], "until": e_2.tilt[1], "take": 0.7,
                "roll": e_2.tilt[2]}), label))
        body = ([] if e_2.still else [Obj({"from": main + 0.15, "until": last + 0.5, "take": 0.9, "back": 1.1,
            "lean": lerp(1.9, 4.2, pick(seed_2, 4)), "tilt": 3.8 * (pick(seed_2, 5)
            - 0.5)})]) if nil(e_2.body) else e_2.body
        look = ([Obj({"at": line.speaker, "from": turn, "until": last + lerp(0.6, 1.1, pick(seed_2, 6)),
            "take": lerp(0.5, 0.7, pick(seed_2, 7))})] if placeOf else []) if nil(e_2.look) else e_2.look
        add(Obj({"label": label, "line": e_2.line, "who": e_2.who, "role": "listener",
            "to": freeze_data([line.speaker]), "from": first - 0.75, "until": last + 1.55, "first": first, "last": last,
            "hands": handsOf(e_2.hands, label, seed_2, person.size, []), "head": head, "breath": [],
            "look": looksOf(look, 0.3, not truthy(e_2.look)), "body": [bodyMove(v) for v in body], "lean": 0,
            "person": person, "seed": seed_2, "still": bool(e_2.still)}))
    for e_2 in default(score.actions, []):
        label_2 = f"{text(e_2.who)} at {text(e_2["from"])} s" if nil(e_2.label) else e_2.label
        if not e_2.until > e_2["from"]:
            raise RangeError(f"{text(label_2)}: expected from < until")
        person = personOf(e_2.who)
        seed_3 = hashSeed(label_2, person.seed)
        def fn(item, i):
            hit, pitch, yaw = js_take(item, 3)
            if yaw is undefined:
                yaw = 0
            return headMove(Obj(kind="nod", hit=hit, pitch=pitch, yaw=yaw, down=0.26 + 0.07 * pick(seed_3, 10 + i),
                up=0.45 + 0.2 * pick(seed_3, 20 + i)), label_2)
        head = [*map_with(default(e_2.nods, []), fn), *[headMove(k, label_2) for k in default(e_2.head, [])]]
        add(Obj({"label": label_2, "line": None, "who": e_2.who, "role": "action", "to": freeze_data([]),
            "from": e_2["from"], "until": e_2.until, "first": e_2["from"] + 0.75, "last": e_2.until - 1.55,
            "hands": handsOf(e_2.hands, label_2, seed_3, person.size, []), "head": head, "breath": default(e_2.breath,
            []), "adjust": default(e_2.adjust, None), "look": looksOf(default(e_2.look, []), 0.2, False),
            "body": [bodyMove(v) for v in default(e_2.body, [])], "lean": 0, "person": person, "seed": seed_3,
            "still": bool(e_2.still)}))

    # Whoever answers does not look away between the question and the own words: a planned look goes on into the next one.
    planned = sort(flat([[Obj(who=a.who, k=k) for k in a.look] for a in drafts]), lambda a,
        b: a.k["from"] - b.k["from"])
    for i, item in enumerate(planned):
        who_2, k = item.who, item.k
        next_ = next((q for q in slice_of(planned, i + 1) if q.who == who_2), undefined)
        if k.planned and next_ and same(next_.k.at, k.at) and next_.k["from"] - k.until < SAME_TALK:
            k.until = max(k.until, next_.k["from"] + 1.5 * next_.k.take)
    for a in drafts:
        settle(a)

    wraps = [0, loop, -loop] if is_finite(loop) else [0]

    def within(a, now, *_):
        """The time an act sees; what runs over the end of the loop goes on at its beginning. NaN outside the act."""
        for i in range(len(wraps)):
            t = now + wraps[i]
            if t > a["from"] and t < a.until:
                return t
        return math.nan

    grow = scale.size
    angle = grow * DEG

    def clear(v=undefined, *_):
        v.pitch = 0
        v.yaw = 0
        v.roll = 0
        v.lean = 0
        v.twist = 0
        v.tilt = 0
        v.lift = 0
        v.speaking = 0
        v.awake = 0
        return v

    def values(who=undefined, now=undefined, out=undefined, *_):
        """What head and trunk do at time `now`, in radians and metres of a 1.768 m figure."""
        if out is undefined:
            out = Obj()
        v = clear(out)
        mine = actsOf.get(who)
        if not truthy(mine):
            return v
        for n in range(len(mine)):
            a = mine[n]
            t = within(a, now)
            if is_nan(t):
                continue
            # Awake from the breath before the first word to a while after the last; listeners less than speakers.
            long = 1 if a.last > a.first else 0
            on = long * step(t, a.first - 0.75, 0.75) * (1 - step(t, a.last + 0.35, 1.2))
            speaks = a.role == "speaker"
            if speaks:
                v.speaking = max(v.speaking, on)
            v.awake = max(v.awake, on)
            awake = 0 if a.still else on * (1 if speaks else 0.55)
            if awake > 0:
                d = angle * a.person.head * awake
                k = a.seed
                v.lean += a.lean * DEG * awake + 2.7 * d * drift(t, k + 1, 0.95)
                v.twist += 3.2 * d * drift(t, k + 2, 1.1)
                v.tilt += 2.3 * d * drift(t, k + 3, 1.25)
                v.pitch += 3.8 * d * drift(t, k + 4, 0.55)
                v.yaw += 5.4 * d * drift(t, k + 5, 0.7)
                v.roll += 4.0 * d * drift(t, k + 6, 0.8)
            for i in irange(length(a.head)):
                k = a.head[i]
                if k.kind == "shake":
                    for j in range(length(k.parts)):
                        v.yaw += k.parts[j].by * angle * k.yaw * step(t, k.parts[j].at, k.parts[j].take)
                    continue
                nod = k.kind == "nod"
                w = angle * (go(t, k.hit - TALK_TIMING.lead - TALK_PROFILES.stroke.arrive * k.down, k.down,
                    "stroke") - go(t, k.hit + 0.02, k.up, "soft") if nod else posed(t, k))
                v.pitch += k.pitch * w
                v.yaw += k.yaw * w
                v.roll += k.roll * w
                # A deep nod begins in the chest.
                if nod:
                    v.lean += angle * k.trunk * k.pitch * (step(t, k.hit - TALK_PROFILES.even.arrive * k.down - 0.09,
                        k.down * 1.3) - step(t, k.hit + 0.16, k.up * 1.25))
            for i in range(length(a.body)):
                k = a.body[i]
                w = angle * posed(t, k)
                v.lean += k.lean * w
                v.tilt += k.tilt * w
                v.twist += k.twist * w
            # Air in just before a phrase and out while it is spoken; a sigh lets it all go.
            for i in range(length(a.breath)):
                at = a.breath[i][0]
                deep = a.breath[i][1]
                w = go(t, at - 0.52, 0.5, "soft") - step(t, at + 0.05, 1.7) if deep > 0 else go(t, at - 0.05, 0.75,
                    "soft") - step(t, at + 0.9, 1.4)
                v.lift += 0.020 * deep * w
                v.lean -= 2.5 * deep * DEG * w
            for i in range(2):
                h = js_at(a.hands, i)
                if not h:
                    continue
                weigh(h.trunk, h.moves, t, TALK_TIMING.follow.chest, 1.12)
                for j in range(length(h.moves)):
                    q = h.trunk[j]
                    v.twist += h.chest[j][0] * q
                    v.tilt += h.chest[j][1] * q
                    v.lean += h.chest[j][2] * q
        return v

    def gaze(pose, figure=undefined, mine=undefined, now=undefined):
        """Turns chest and head toward the places of the score."""
        r = pose.root
        eye = (r.y if truthy(r.y) else 0) + pose.hips.dy + RIG.headY * figure.scale
        for n in range(len(mine)):
            a = mine[n]
            if not length(a.look):
                continue
            t = within(a, now)
            if is_nan(t):
                continue
            for i in range(length(a.look)):
                k = a.look[i]
                if t <= k["from"]:
                    continue
                p = k.at if isinstance(k.at, list) else placeOf(k.at, now)
                if not truthy(p):
                    continue
                dx = p[0] - r.x
                dz = p[2] - r.z
                yaw = math.atan2(dx, dz) - (r.yaw or 0) - (pose.hips.yaw or 0)
                yaw = math.atan2(math.sin(yaw), math.cos(yaw))
                ahead = 1 - step(abs(yaw), GAZE_LETS_GO, GAZE_FADE)
                if ahead <= 0:
                    continue
                yaw = clamp(yaw, -FARTHEST, FARTHEST)
                take = k.take * (1 + LONG_TURN * max(0, abs(yaw) - SHORT_TURN))
                w = k.w * (step(t, k["from"], take) - step(t, k.until, take * 1.25))
                late = k.w * (step(t, k["from"] + 0.1, take * 1.3) - step(t, k.until + 0.12, take * 1.5))
                pitch = clamp(math.atan2(eye - p[1], max(0.4, math.hypot(dx, dz))), -0.6, 0.7)
                trunk = k.chest * yaw
                bend(pose, "yaw", (trunk - (pose.spine.yaw or 0) * k.own) * late * ahead)
                pose.head.yaw = lerp(pose.head.yaw, clamp(yaw - trunk, -0.95, 0.95), w * ahead)
                pose.head.pitch = lerp(pose.head.pitch, clamp(0.7 * pitch - 0.5 * (pose.spine.pitch or 0), -0.4, 0.5),
                    w * ahead)

    chest0 = T.Matrix4()
    chest1 = T.Matrix4()
    headM = T.Matrix4()
    X = T.Vector3()
    Z = T.Vector3()
    shoulder = T.Vector3()
    v1 = T.Vector3()
    v2 = T.Vector3()
    v3 = T.Vector3()
    aimQ = T.Quaternion()
    partQ = T.Quaternion()
    basis = T.Matrix4()
    at = Float64Array(3)
    rest = Float64Array(3)

    def shoulderOf(out, figure, chest, side):
        return out.set(div(side * figure.dims.shoulderX, figure.dims.scale), RIG.shoulderY - RIG.lumbarY,
            0).applyMatrix4(chest)

    def shift(p=undefined, side=undefined, o=undefined, u=undefined, f=undefined, k=undefined):
        """Adds `[outward, up, forward]` in metres to a point, on the axes of the chest."""
        p[0] += k * (side * o * X.x + f * Z.x)
        p[1] += k * u
        p[2] += k * (side * o * X.z + f * Z.z)

    def placeSpots(h, figure, side, size, seedless, clearShifts=undefined):
        """Stage point of every place of a hand."""
        if clearShifts is undefined:
            clearShifts = None
        s = figure.scale
        reach = 0.90 * (RIG.upperArm + RIG.forearm) * s
        for j in range(length(h.moves)):
            m = h.moves[j]
            o = 3 * j
            if m.home:
                for k in range(3):
                    put(h.spots, o + k, rest[k])
            elif m.toward:
                for k in range(3):
                    put(h.spots, o + k, lerp(js_at(h.spots, o - 3 + k), rest[k], m.toward))
            elif m["in"] == "world":
                # Out of reach it is pointed at with a nearly straight arm.
                v1.fromArray(m.to).sub(shoulder)
                l = v1.length() or 1
                near = l - 0.5 * (l - reach + math.hypot(l - reach, 0.03 * s))
                v1.multiplyScalar(near / l).add(shoulder).toArray(h.spots, o)
            elif m["in"] == "head":
                v1.set(side * m.to[0], m.to[1], m.to[2]).applyMatrix4(headM).toArray(h.spots, o)
            else:
                own = m["in"] == "home"
                seedless[0] = rest[0] if own else shoulder.x
                seedless[1] = rest[1] if own else shoulder.y
                seedless[2] = rest[2] if own else shoulder.z
                up = m.to[1] * size if own else m.to[1] if m.to[1] < -0.3 else lerp(-0.3, m.to[1], size)
                shift(seedless, side, m.to[0] * size, up, m.to[2] * size, s)
                for k in range(3):
                    put(h.spots, o + k, seedless[k])
            if truthy(clearShifts) and not m.home and not m.toward:
                cs = js_at(clearShifts, j)
                if truthy(cs) and (js_at(cs, 0) or js_at(cs, 1) or js_at(cs, 2)):
                    seedless[0] = h.spots[o]
                    seedless[1] = h.spots[o + 1]
                    seedless[2] = h.spots[o + 2]
                    shift(seedless, side, cs[0], cs[1], cs[2], s)
                    put(h.spots, o, seedless[0])
                    put(h.spots, o + 1, seedless[1])
                    put(h.spots, o + 2, seedless[2])

    work = Float64Array(3)
    _postureBuf = Obj()
    _headInv = T.Matrix4()
    _headV = T.Vector3()
    _planningClear = False

    def smoothPos(x, eps=0.014):
        return 0.5 * (x + math.hypot(x, eps) - eps)

    def canonicalBase(figure, pose):
        """Builds a canonical root-at-origin rest pose matching `pose`'s posture (standing or seated)."""
        s = figure.dims.scale
        seated = pose.hips.dy < figure.dims.hipStand * 0.82
        if not seated:
            return figure.restPose(Obj(x=0, y=0, z=0, yaw=0))
        seatH = clamp(pose.hips.dy - figure.dims.seatDrop, 0.25 * s, 0.70 * s)
        r = pose.root
        sn = math.sin(r.yaw or 0)
        cs = math.cos(r.yaw or 0)
        fp = pose.feet[0].pos
        ff = clamp((fp[0] - r.x) * sn + (fp[2] - r.z) * cs, 0.14 * s, 0.55 * s)
        return figure.restPose(Obj(x=0, y=0, z=0, yaw=0), Obj(posture="seated", seatHeight=seatH, footForward=ff))

    def headNeckDepthOf(figure, i):
        """Head ellipsoid + neck cylinder penetration depth of hand `i` (used for `in: 'head'` gestures)."""
        s = figure.dims.scale
        figure.root.updateMatrixWorld(True)
        _headInv.copy(figure.head.matrixWorld).invert()
        worst = 0
        def checkPt(wx, wy, wz=undefined, rad=undefined):
            nonlocal worst
            _headV.set(wx, wy, wz).applyMatrix4(_headInv)
            q = math.hypot(_headV.x / 0.10, _headV.y / 0.136, _headV.z / 0.11)
            dH = (1 - q) * 0.10 * s + rad
            if dH > worst:
                worst = dH
            if _headV.y >= -0.22 and _headV.y <= -0.02:
                dN = (0.056 - math.hypot(_headV.x, _headV.z)) * s + rad
                if dN > worst:
                    worst = dN
        rig = figure.hands[i]
        posA = get(get(get(rig.mitt, "geometry"), "attributes"), "position")
        if posA:
            mw = rig.mitt.matrixWorld
            for k in irange(0, posA.count, 4):
                _headV.fromBufferAttribute(posA, k).applyMatrix4(mw)
                checkPt(_headV.x, _headV.y, _headV.z, 0.002 * s)
        el = figure.state.hands[i].elbow
        wr = figure.state.hands[i].wrist
        for k in range(1, 4 + 1):
            f = k * 0.25
            checkPt(lerp(el.x, wr.x, f), lerp(el.y, wr.y, f), lerp(el.z, wr.z, f), 0.038 * s)
        return worst

    def planHandClearance(figure, pose, a, i):
        """Plans ONE constant natural elbow swivel offset + minimal smooth per-move & transit clearance
        against `figure`'s dressed body outline for act `a`, hand `i`. Cached per `(outline, act, hand, posture)`.
        """
        plan = js_at(a.hands, i)
        if not figure.garments or not plan or plan.moves[0].keep:
            return None
        outl = bodyOutlineOf(figure)
        if not outl._talkActClear:
            outl._talkActClear = Map()
        actMap = outl._talkActClear.get(a)
        if not actMap:
            actMap = Map()
            outl._talkActClear.set(a, actMap)
        seated = pose.hips.dy < figure.dims.hipStand * 0.82
        key = f"{text(i)}|{"s" if seated else "u"}|{iround(pose.hips.dy * 40)}"
        hit = actMap.get(key)
        if hit is not undefined:
            return hit

        s = figure.dims.scale
        side = 1 if i else -1
        relaxed = default(figure.standingSwivel, -0.72) > -0.4
        moves = plan.moves
        n = len(moves)
        hasHeadMove = any(m["in"] == "head" for m in moves)
        cBase = canonicalBase(figure, pose)
        saved = clonePose(figure.pose) if figure.pose else None
        savedChest1 = chest1.clone()
        savedHeadM = headM.clone()
        savedX = X.clone()
        savedZ = Z.clone()

        probeTimes = []
        for j in range(n):
            m = moves[j]
            if not m.home:
                tSettle = min(m.start + m.take, moves[j + 1].start) if js_at(moves, j + 1) else m.start + m.take
                probeTimes.append(tSettle)
                probeTimes.append(m.start + 0.5 * m.take)
        moveShifts = [[0, 0, 0] for _ in range(n)]
        arcShifts = [[0, 0, 0] for _ in range(n)]
        bestDsw = 0

        def evalWith(tEval, dSw, mSh, aSh):
            nonlocal _planningClear
            p = clonePose(cBase)
            prevPlan = _planningClear
            _planningClear = True
            try:
                v = values(a.who, tEval, Obj())
                bend(p, "pitch", v.lean)
                bend(p, "yaw", v.twist)
                bend(p, "roll", v.tilt)
                p.head.pitch += v.pitch
                p.head.yaw += v.yaw - 0.55 * v.twist
                p.head.roll += v.roll - 0.5 * v.tilt
                p.chestLift = (p.chestLift or 0) + v.lift * figure.scale
                p.shoulderBreath = (p.shoulderBreath or 0) + 0.55 * v.lift * figure.scale
                chestOf(chest1, p, figure.scale, headM)
                Z.set(0, 0, 1).transformDirection(chest1).setY(0).normalize()
                X.set(Z.z, 0, -Z.x)
                placeHand(p, figure, a, i, tEval, 1, Obj(dSwivel=dSw, moveShifts=mSh, arcShifts=aSh))
            finally:
                _planningClear = prevPlan
            return p

        swCands = [0, 0.14, 0.28, 0.42, 0.58, 0.74, 0.92, 1.12, -0.14] if relaxed else [0, -0.16, 0.16, 0.32, 0.48,
            0.66, -0.32]

        def fn(*_):
            nonlocal bestDsw
            # 1. Choose ONE constant natural elbow swivel offset for the whole act.
            bestCost = math.inf
            isHomeAct = all(m.home or m["in"] == "home" for m in moves)
            isSelfAct = any(m.self for m in moves)
            swMargin = -0.002 * s if isHomeAct else 0.001 * s if isSelfAct else 0.003 * s
            for ci in range(len(swCands)):
                dSw = swCands[ci]
                worstD = 0
                worstAbd = 0
                badP = 0
                for pi in range(len(probeTimes)):
                    p = evalWith(probeTimes[pi], dSw, moveShifts, arcShifts)
                    applyRaw(figure, p)
                    outl.update(None, Obj(unpressed=True))
                    bd = armDepth(figure, i, Obj(outline=outl, includeHand=True, from06=False, signed=True,
                        skipUpdate=True))
                    hd = headNeckDepthOf(figure, i) if hasHeadMove else 0
                    pen = max(0, bd + swMargin) + hd
                    if pen > worstD:
                        worstD = pen
                    readArmPosture(figure, i, _postureBuf)
                    if _postureBuf.abduction > worstAbd:
                        worstAbd = _postureBuf.abduction
                    if _postureBuf.drawnIn > ARM_POSTURE_LIMITS.drawnIn and _postureBuf.goesOut > ARM_POSTURE_LIMITS.goesOut:
                        badP += 10
                    if _postureBuf.behind > ARM_POSTURE_LIMITS.behind:
                        badP += 8 * (_postureBuf.behind - ARM_POSTURE_LIMITS.behind)
                    if _postureBuf.raised < ARM_POSTURE_LIMITS.raised and _postureBuf.level > ARM_POSTURE_LIMITS.level:
                        badP += 8 * (_postureBuf.level - ARM_POSTURE_LIMITS.level)
                cost = worstD * 1000 + badP * 40 + max(0, worstAbd - 46.0) * 12 + abs(dSw) * 0.5
                if cost < bestCost:
                    bestCost = cost
                    bestDsw = dSw
                if worstD <= 1e-5 and badP == 0 and worstAbd <= 46.0 and dSw == 0:
                    break

            # 2. If any move target still touches trunk/thigh/head with the chosen swivel, gently shift it forward/outward.
            for j in range(n):
                m = moves[j]
                if m.home or m.toward or m["in"] == "world":
                    continue
                tSettle = min(m.start + m.take, moves[j + 1].start) if js_at(moves, j + 1) else m.start + m.take
                p = evalWith(tSettle, bestDsw, moveShifts, arcShifts)
                applyRaw(figure, p)
                outl.update(None, Obj(unpressed=True))
                bd = armDepth(figure, i, Obj(outline=outl, includeHand=True, from06=False, signed=True,
                    skipUpdate=True))
                hd = headNeckDepthOf(figure, i) if m["in"] == "head" else 0
                thresh = 0.002 * s if m["in"] == "home" else 0.0005 * s if m.self else -0.003 * s
                if bd > thresh or hd > 0.001 * s:
                    p0 = slice_of(p.hands[i].pos)
                    if bd > thresh:
                        clearArms(figure, p, Obj(hands=[i], outline=outl, gap=(0.003 if m["in"] == "home" else 0.001
                            if m.self else 0.007) * s, rounds=10, swivelWeight=6.0, posWeights=[0.06,
                            0.50 if m["in"] == "home" else 0.14, 0.04], maxAbduction=46, includeHand=True))
                    dx = p.hands[i].pos[0] - p0[0]
                    dy = p.hands[i].pos[1] - p0[1]
                    dz = p.hands[i].pos[2] - p0[2]
                    dOut = div(side * (dx * X.x + dz * X.z), s)
                    dUp = 0 if m["in"] == "home" else div(dy, s)
                    dFwd = div(dx * Z.x + dz * Z.z, s)
                    if hd > 0.001 * s:
                        dOut += 0.012 + div(0.5 * hd, s)
                        dFwd += 0.018 + div(hd, s)
                    moveShifts[j] = [dOut, dUp, dFwd]

            # 3. Check transit midpoints (including return home) and boost outward/forward arc smoothly if needed.
            for j in range(n):
                m = moves[j]
                if m.toward:
                    continue
                # Fast in-home micro-gestures (e.g. knee tap) cannot absorb a large horizontal bump without kinking acceleration.
                if m["in"] == "home" and m.take < 0.55:
                    continue
                tMid = m.start + 0.5 * m.take
                midThresh = 0.002 * s if m.home or m["in"] == "home" else 0.0005 * s if m.self else -0.002 * s
                arcStep = 0.008 if m.self else 0.025
                arcRounds = 6 if m.self else 4
                for stepA in range(arcRounds + 1):
                    p = evalWith(tMid, bestDsw, moveShifts, arcShifts)
                    applyRaw(figure, p)
                    outl.update(None, Obj(unpressed=True))
                    bd = armDepth(figure, i, Obj(outline=outl, includeHand=True, from06=False, signed=True,
                        skipUpdate=True))
                    if bd <= midThresh:
                        break
                    arcShifts[j][0] += arcStep
                    arcShifts[j][2] += arcStep
            if saved:
                applyRaw(figure, saved)
                figure.root.updateMatrixWorld(True)
        restClothes(figure, fn)
        chest1.copy(savedChest1)
        headM.copy(savedHeadM)
        X.copy(savedX)
        Z.copy(savedZ)

        anyShift = any(js_at(q, 0) or js_at(q, 1) or js_at(q, 2) for q in moveShifts) or any(js_at(q, 0) or js_at(q,
            1) or js_at(q, 2) for q in arcShifts)
        res = Obj(dSwivel=bestDsw, moveShifts=moveShifts,
            arcShifts=arcShifts) if abs(bestDsw) > 1e-6 or anyShift else None
        actMap.set(key, res)
        return res

    def restingClearCalib(figure, pose):
        """Calibrates once per `(figure, posture)` how much smooth outward/swivel clearance each resting arm
        needs when the trunk leans forward, twists left/right, or tilts during speech/listening.
        """
        outl = bodyOutlineOf(figure)
        if not outl._talkRestClear:
            outl._talkRestClear = Map()
        seated = pose.hips.dy < figure.dims.hipStand * 0.82
        key = f"{"s" if seated else "u"}|{iround(pose.hips.dy * 40)}"
        hit = outl._talkRestClear.get(key)
        if hit:
            return hit

        s = figure.dims.scale
        cBase = canonicalBase(figure, pose)
        saved = clonePose(figure.pose) if figure.pose else None
        CASES = [["lean", "pitch", 0.18], ["yawP", "yaw", 0.35], ["yawN", "yaw", -0.35], ["tiltP", "roll", 0.10],
            ["tiltN", "roll", -0.10]]
        calib = [Obj(), Obj()]

        def fn(*_):
            for name, axis, mag in CASES:
                p = clonePose(cBase)
                bend(p, axis, mag)
                p0 = [slice_of(p.hands[0].pos), slice_of(p.hands[1].pos)]
                sw0 = [p.hands[0].swivel or 0, p.hands[1].swivel or 0]
                # Try elbow swivel ONLY first so resting hands stay anchored whenever opening the elbow clears the coat.
                clearArms(figure, p, Obj(hands=[0, 1], hold=[True, True], outline=outl,
                    gap=(0.004 if seated else 0.008) * s, rounds=10, swivelWeight=0.010, maxAbduction=44,
                    includeHand=True))
                applyRaw(figure, p)
                outl.update(None, Obj(unpressed=True))
                needPos = []
                for i in range(2):
                    if armDepth(figure, i, Obj(outline=outl, includeHand=True, from06=False, signed=True,
                            skipUpdate=True)) > (0.0 if seated else -0.002 * s):
                        needPos.append(i)
                if len(needPos):
                    clearArms(figure, p, Obj(hands=needPos, outline=outl, gap=(0.003 if seated else 0.008) * s,
                        rounds=10, swivelWeight=0.010, posWeights=[0.08 if seated else 0.04, 0.80 if seated else 0.14,
                        0.14 if seated else 0.05], maxAbduction=44, includeHand=True))
                for i in range(2):
                    side = 1 if i else -1
                    dx = p.hands[i].pos[0] - p0[i][0]
                    dy = p.hands[i].pos[1] - p0[i][1]
                    dz = p.hands[i].pos[2] - p0[i][2]
                    calib[i][name] = Obj(sw=(p.hands[i].swivel or 0) - sw0[i], out=div(side * dx, s), up=max(0, div(dy,
                        s)) if seated else div(dy, s), fwd=div(dz, s))
            if saved:
                applyRaw(figure, saved)
                figure.root.updateMatrixWorld(True)
        restClothes(figure, fn)
        if outl._talkRestClear.size > 16:
            outl._talkRestClear.clear()
        outl._talkRestClear.set(key, calib)
        return calib

    def placeHand(pose, figure, a, i, t, free, overrideClear=undefined):
        """Leads one hand of a pose. `free` is the share of the hand that nothing else needs."""
        if overrideClear is undefined:
            overrideClear = undefined
        plan = a.hands[i]
        moves = plan.moves
        n = len(moves)
        h = pose.hands[i]
        s = figure.scale
        side = 1 if i else -1
        size = a.person.size
        F = TALK_TIMING.follow
        all_ = weigh(plan.pos, moves, t, 0)
        we0 = weigh(plan.elbow, moves, t, F.elbow)
        ww0 = weigh(plan.wrist, moves, t, F.wrist, 1.06)
        wf = weigh(plan.fingers, moves, t, F.fingers, 1.12, 0.72)
        if all_ <= 0 and wf <= 0 and we0 <= 0 and ww0 <= 0:
            return
        clearAct = overrideClear if overrideClear is not undefined else None
        shoulderOf(shoulder, figure, chest1, side)
        for k in range(3):
            rest[k] = h.pos[k]
        placeSpots(plan, figure, side, size, work, default(get(clearAct, "moveShifts"), None))

        floor = rest[1]
        for k in range(3):
            at[k] = rest[k] * (1 - all_)
        for j in range(n):
            o = 3 * j
            w = js_at(plan.pos, j)
            if w:
                for k in range(3):
                    at[k] += w * plan.spots[o + k]
            floor = min(floor, plan.spots[o + 1])
            b = bump(t, moves[j].start, moves[j].take)
            if b > 0:
                aSh = get(get(clearAct, "arcShifts"), j)
                ao = moves[j].arc[0] + (js_at(aSh, 0) if truthy(aSh) else 0)
                au = moves[j].arc[1] + (js_at(aSh, 1) if truthy(aSh) else 0)
                af = moves[j].arc[2] + (js_at(aSh, 2) if truthy(aSh) else 0)
                shift(at, side, ao, au, af, b * s)
        flick = 0
        letGo = 0
        home = js_at(moves, n - 1)
        lag = F.wrist * 0.6
        for j in irange(length(plan.small)):
            q = plan.small[j]
            w = undefined
            turn = undefined
            if q.hold:
                w = step(t, q["from"], q.take) - step(t, home.start, home.take)
                turn = step(t, q["from"] + 0.08, q.take) - step(t, home.start + 0.05, home.take)
                letGo += q.relax * (step(t, q["from"] + 0.1, q.take) - step(t, q.until + 0.05, 0.4))
            else:
                start = q.hit - TALK_PROFILES.even.arrive * q.down
                w = step(t, start, q.down) - q.back * step(t, q.hit + 0.02, q.up) - (1 - q.back) * step(t, home.start,
                    home.take)
                turn = step(t, start + lag, q.down) - step(t, q.hit + 0.02 + lag, q.up)
            if w:
                shift(at, side, q.by[0], q.by[1], q.by[2], w * s)
            flick += q.wrist * DEG * turn
        # Never quite still in the air, and a little beyond the place at the end of a stroke.
        seed = a.seed + 40 * i
        airy = all_ * (0.5 if plan.calm else 1)
        if airy > 0:
            shift(at, side, 0.017 * drift(t, seed + 7, 0.62), 0.014 * drift(t, seed + 8, 0.5), 0.016 * drift(t,
                seed + 9, 0.7), airy * s)
            flick += airy * 6.5 * DEG * drift(t, seed + 10, 0.55)
        past = 0
        for j in range(n):
            m = moves[j]
            if not m.over or m.home:
                continue
            top = m.start + TALK_PROFILES[m.speed].arrive * m.take
            o = 3 * j
            l = 0
            for k in range(3):
                work[k] = plan.spots[o + k] - (js_at(plan.spots, o - 3 + k) if j else rest[k])
                l += work[k] * work[k]
            l = got if truthy(got := math.sqrt(l)) else 1
            b = 0.055 * m.over * bump(t, top - 0.17, 0.36) * min(1, div(0.3 * s, l))
            for k in range(3):
                at[k] += b * work[k]
            past += m.over * bump(t, top - 0.13, 0.42) * min(1, div(l, 0.25 * s))
        # Table, sill or knee under a resting hand is a floor: nothing sinks below it unless a place lies lower.
        high = at[1] - floor
        at[1] = floor + 0.5 * (high + math.hypot(high, 0.006 * s * clamp(all_, 0, 1)))
        for k in range(3):
            put(h.pos, k, lerp(rest[k], at[k], free))

        # A hand that carries something keeps its grip and turn.
        if moves[0].keep:
            return

        e = 0
        palm = 0
        wrist = 0
        turned = 0
        for j in range(n):
            e += plan.elbow[j] * moves[j].elbow
            palm += plan.wrist[j] * moves[j].turned
            wrist += plan.wrist[j] * moves[j].wrist
            turned += plan.wrist[j] * moves[j].turn
        # Elbow: outward from where a hanging arm has it, whatever arm posture the figure has.
        we = we0 * free
        if figure.standingSwivel > -0.4:
            h.swivel = (h.swivel or 0) * (1 - we) + e * free
        else:
            out = clamp(abs(e) / 0.3, 0, 1)
            h.swivel = (h.swivel or 0) * (1 - we) - (0.6 * we + e * free)
            h.elbowCarry = (h.elbowCarry or 0) * (1 - we) + we * (1 - out)
        if get(clearAct, "dSwivel"):
            h.swivel = (h.swivel or 0) + clearAct.dSwivel * we
        if not nil(h.floor):
            h.floor -= 0.6 * we
        ww = ww0 * free
        h.roll = (h.roll or 0) * (1 - ww) - palm * free * DEG

        # A loose hand hangs back while it is carried: it bends against the movement, a little late.
        weigh(plan.early, moves, t - 0.07, 0)
        weigh(plan.late, moves, t - 0.03, 0)
        sx = 0
        sy = 0
        sz = 0
        for j in range(n):
            d = (plan.late[j] - plan.early[j]) / 0.04 * moves[j].loose
            o = 3 * j
            sx += d * (plan.spots[o] - rest[0])
            sy += d * (plan.spots[o + 1] - rest[1])
            sz += d * (plan.spots[o + 2] - rest[2])
        facing = -h.roll
        across = side * (sx * X.x + sz * X.z)
        flex = math.cos(facing) * sy + math.sin(facing) * across
        dev = -math.sin(facing) * sy + math.cos(facing) * across
        bendBy = (flick + 0.13 * past + wrist * DEG + 0.42 * math.tanh(div(0.62 * flex, s))) * free
        turnBy = (turned * DEG + 0.14 * math.tanh(div(0.5 * dev, s))) * free

        shape = h.shape
        if wf > 0:
            have = 0
            mixed = None
            for j in range(n):
                w = plan.fingers[j]
                if w <= 1e-6 or moves[j].home:
                    continue
                have += w
                mixed = blendHandShape(mixed, moves[j].shape, div(w, have)) if mixed else moves[j].shape
            # Presets and jointed poses hold at slightly different points, so a preset lets go as a preset.
            if mixed and letGo > 0.001:
                mixed = blendHandShape(mixed, HAND_POSES.relaxed if truthy(mixed.joints) else HAND_PRESETS.relaxed,
                    clamp(letGo * (0.35 if plan.counts else 1), 0, 0.6))
            if mixed:
                shape = blendHandShape(shape, mixed, clamp(have * free, 0, 1))
        plain = shapeOf(shape) if isinstance(shape, str) else HAND_PRESETS.relaxed if nil(shape) else shape
        h.shape = merge(plain, wristPitch=(plain.wristPitch or 0) + bendBy, wristYaw=(plain.wristYaw or 0)
            + turnBy) if abs(bendBy) + abs(turnBy) > 1e-7 else plain

        # Hands that touch something are turned outright; all others follow the forearm.
        held = (default(h.hold, 1) if truthy(h.quat) else 0) * (1 - ww)
        wa = 0
        for j in range(n):
            m = moves[j]
            if not m.aim:
                continue
            next_ = js_at(moves, j + 1)
            w = max(0, step(t, m.start + 0.02, m.take * 1.04) - (step(t, next_.start - 0.02, min(0.42,
                next_.take * 0.7)) if next_ else 0)) * free
            if w <= 0:
                continue
            direction(v1, m.aim.fingers, side, m.aim["in"])
            direction(v2, m.aim.palm, side, m.aim["in"]).negate()
            v2.addScaledVector(v1, -v2.dot(v1)).normalize()
            partQ.setFromRotationMatrix(basis.makeBasis(v3.crossVectors(v2, v1), v2, v1))
            wa += w
            if wa == w:
                aimQ.copy(partQ)
            else:
                aimQ.slerp(partQ, div(w, wa))
        if wa > 0:
            if truthy(h.quat) and held > 0:
                aimQ.slerp(partQ.fromArray(h.quat), div(held, held + wa))
            h.quat = aimQ.toArray(h.quat if isinstance(h.quat, list) else [])
            h.hold = clamp(held + wa, 0, 1)
        else:
            h.hold = held

    def direction(out, item=undefined, side=undefined, frame=undefined, *_):
        o, u, f = js_take(item, 3)
        if frame == "head":
            return out.set(side * o, u, f).transformDirection(headM)
        return out.set(side * o * X.x + f * Z.x, u, side * o * X.z + f * Z.z).normalize()

    def follow(pose=undefined, figure=undefined, on=undefined):
        """A nearly straight arm goes along when its shoulder rises or leans away, instead of being pulled off its place."""
        s = figure.scale
        reach = 0.975 * (RIG.upperArm + RIG.forearm + 0.062) * s
        for i in range(2):
            p = pose.hands[i].pos
            side = 1 if i else -1
            was = v3.fromArray(p).distanceTo(shoulderOf(v1, figure, chest0, side))
            l = v3.distanceTo(shoulderOf(v2, figure, chest1, side))
            over = l - max(min(was, 1.02 * reach), reach)
            back = div(0.5 * on * (over + math.hypot(over, 0.016 * s)), l)
            if back > 1e-5:
                v3.lerp(v2, back).toArray(p)

    live = Obj()
    upright = T.Vector3(0, 1, 0)

    def swivelRest(pose, turn):
        """A hand that only lies on a knee or a table turns a little with its forearm when the trunk turns over it."""
        if abs(turn) < 1e-9:
            return
        for i in range(2):
            h = pose.hands[i]
            if h.shape != HAND_PRESETS.rest_flat or not truthy(h.quat) or h.grip:
                continue
            aimQ.setFromAxisAngle(upright, REST_TURN * turn).multiply(partQ.fromArray(h.quat)).toArray(h.quat)

    def layer(pose, figure, who, now=undefined, opts=undefined, *_):
        busy, looks = fields(opts, busy=None, gaze=True)
        mine = actsOf.get(who)
        if not truthy(mine):
            return pose
        any_ = False
        n = 0
        while n < len(mine) and not any_:
            any_ = not is_nan(within(mine[n], now))
            n += 1
        if not any_:
            return pose
        for n in range(len(mine)):
            if not mine[n].adjust:
                continue
            t = within(mine[n], now)
            if not is_nan(t):
                mine[n].adjust(pose, figure, t)
        basePitch = pose.spine.pitch or 0
        facing = pose.spine.yaw or 0
        baseRoll = pose.spine.roll or 0
        # Warm up per-act active-hand clearance caches BEFORE filling live chest1/headM/X/Z/plan buffers.
        actClears = []
        if figure.garments and not _planningClear:
            for n in range(len(mine)):
                a = mine[n]
                t = within(a, now)
                if is_nan(t):
                    continue
                for i in range(2):
                    need = busy(i, now) if callable(busy) else default(get(busy, i), 0)
                    if not js_at(a.hands, i) or need >= 1 or t <= a.hands[i]["from"] or t >= a.hands[i].until:
                        continue
                    actClears.append([a, i, planHandClearance(figure, pose, a, i)])
        if looks:
            gaze(pose, figure, mine, now)
        v = values(who, now, live)
        chestOf(chest0, pose, figure.scale)
        bend(pose, "pitch", v.lean)
        bend(pose, "yaw", v.twist)
        bend(pose, "roll", v.tilt)
        # The head keeps its direction while the chest turns and tilts under it.
        pose.head.pitch += v.pitch
        pose.head.yaw += v.yaw - 0.55 * v.twist
        pose.head.roll += v.roll - 0.5 * v.tilt
        pose.chestLift = (pose.chestLift or 0) + v.lift * figure.scale
        pose.shoulderBreath = (pose.shoulderBreath or 0) + 0.55 * v.lift * figure.scale
        swivelRest(pose, pose.spine.yaw - facing)
        # Keep resting/listening arms gently outside the dressed coat BEFORE active gestures blend off them
        # (guarantees C2 continuity with zero kink when an act begins or ends).
        if figure.garments and not _planningClear:
            dP = (pose.spine.pitch or 0) - basePitch
            dY = (pose.spine.yaw or 0) - facing
            dR = (pose.spine.roll or 0) - baseRoll
            if abs(dP) + abs(dY) + abs(dR) > 1e-4:
                calib = restingClearCalib(figure, pose)
                wL = smoothPos(dP) / 0.18
                wYP = smoothPos(dY) / 0.35
                wYN = smoothPos(-dY) / 0.35
                wTP = smoothPos(dR) / 0.10
                wTN = smoothPos(-dR) / 0.10
                rYaw = pose.root.yaw or 0
                csR = math.cos(rYaw)
                snR = math.sin(rYaw)
                s = figure.dims.scale
                for i in range(2):
                    need = busy(i, now) if callable(busy) else default(get(busy, i), 0)
                    h = js_at(pose.hands, i)
                    if need >= 1 or not h or h.grip:
                        continue
                    free = 1 - need
                    c = calib[i]
                    side = 1 if i else -1
                    dSwRaw = (wL * c.lean.sw + wYP * c.yawP.sw + wYN * c.yawN.sw + wTP * c.tiltP.sw + wTN
                        * c.tiltN.sw) * free
                    # Smoothly cap combined multi-axis swivel so simultaneous lean + turn never wings a resting elbow past 48 deg.
                    dSw = 0.92 * math.tanh(dSwRaw / 0.92)
                    dOut = (wL * c.lean.out + wYP * c.yawP.out + wYN * c.yawN.out + wTP * c.tiltP.out + wTN
                        * c.tiltN.out) * free * s
                    dUp = (wL * c.lean.up + wYP * c.yawP.up + wYN * c.yawN.up + wTP * c.tiltP.up + wTN
                        * c.tiltN.up) * free * s
                    dFwd = (wL * c.lean.fwd + wYP * c.yawP.fwd + wYN * c.yawN.fwd + wTP * c.tiltP.fwd + wTN
                        * c.tiltN.fwd) * free * s
                    if abs(dSw) + abs(dOut) + abs(dUp) + abs(dFwd) > 1e-6:
                        h.swivel = (h.swivel or 0) + dSw
                        h.pos[0] += side * dOut * csR + dFwd * snR
                        h.pos[1] += dUp
                        h.pos[2] += -side * dOut * snR + dFwd * csR
        chestOf(chest1, pose, figure.scale, headM)
        # Axes turn with the chest about the vertical, so a lean does not carry the hand down with it.
        Z.set(0, 0, 1).transformDirection(chest1).setY(0).normalize()
        X.set(Z.z, 0, -Z.x)
        acIdx = 0
        for n in range(len(mine)):
            a = mine[n]
            t = within(a, now)
            if is_nan(t):
                continue
            for i in range(2):
                need = busy(i, now) if callable(busy) else default(get(busy, i), 0)
                if not js_at(a.hands, i) or need >= 1 or t <= a.hands[i]["from"] or t >= a.hands[i].until:
                    continue
                cEntry = get(js_at(actClears, (acIdx := acIdx + 1) - 1),
                    2) if figure.garments and not _planningClear else None
                placeHand(pose, figure, a, i, t, 1 - need, cEntry)
        if v.awake > 0:
            follow(pose, figure, v.awake)
        return pose

    return freeze_data(Obj(pose=lambda figure=undefined, base=undefined, who=undefined, t=undefined, opts=undefined,
        *_: layer(clonePose(base), figure, who, t, opts), layer=layer, values=values, within=within,
        acts=freeze_data(acts), words=words, loop=loop, scale=scale, warnings=freeze_data(warnings), placeOf=placeOf))

