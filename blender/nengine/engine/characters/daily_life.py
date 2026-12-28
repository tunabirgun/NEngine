# SPDX-License-Identifier: MIT
# Translated from src/characters/daily_life.js. Do not edit.
"""NEngine Daily Life

Plans the small things people do while nothing is asked of them, so that a scene goes on before, during and
after a talk and across the join of a loop. The plan is a list of `actions` for `createTalk()`: the same
smooth moves, the same breath, gaze and trunk, over any seated or standing pose.

- Every person has an own choice of actions, an own pace and an own order. Nobody does the same thing twice
  in a row, and two people do not start the same thing together.
- A rest is part of life and has no upper limit. In a longer one the person shifts the weight, looks
  somewhere or breathes out, at times that follow no beat.
- Talk goes first: a speaker does nothing else, and a listener keeps looking and only moves a hand or the trunk.

Times are seconds, angles degrees, places as in `talking.js`. Hand 0 is the right hand.
"""
import math
from ..js import (Obj, RangeError, at as js_at, concat, default, div, entries, fields, filter_with, fixed, freeze_data,
    from_end, from_entries, get, includes, is_finite, join, keys, map_with, merge, nil, pop, power, push, rem, replace,
    same, shift, sort, take as js_take, text as js_text, truthy, undefined, values)
from ..core.math import clamp, hash01, hashSeed, lerp

def at(r=undefined, a=undefined, b=undefined, *_):
    return lerp(a, b, r)

def step(t, start=undefined, take=undefined):
    """Smooth step from 0 to 1 over `[start, start + take]`."""
    u = clamp(div(t - start, take), 0, 1)
    return u * u * u * (10 + u * (6 * u - 15))

# Small actions without an object. `make({ t, side, r })` returns the parts of a talk action that begins at `t`;
# `side` is the hand that does it, `r(k)` a repeatable number from 0 to 1. `takes` is the longest time from the
# first to the last movement. `listening`: may be done while listening, since the face stays with the speaker.
# `quiet`: hardly seen in a wide shot, so two of them never follow each other.
def make(opts=undefined, *_):
    t, r = opts.t, opts.r
    way = -1 if r(1) < 0.5 else 1
    far = at(r(2), 16, 34)
    stay = at(r(3), 0.7, 1.9)
    return Obj(head=[Obj({"kind": "set", "from": t, "until": t + 0.8 + stay, "take": at(r(4), 0.6, 0.9),
        "yaw": way * far, "pitch": at(r(5), -5, 6), "roll": way * at(r(6), -3, 3)})], body=[Obj({"from": t + 0.05,
        "until": t + 0.9 + stay, "take": 0.95, "back": 1.2, "twist": way * far * 0.22, "tilt": at(r(7), -1.5, 1.5)})])

def make_2(opts=undefined, *_):
    t, r = opts.t, opts.r
    way = -1 if r(1) < 0.5 else 1
    stay = at(r(2), 1.0, 2.4)
    return Obj(body=[Obj({"from": t, "until": t + 0.9 + stay, "take": at(r(3), 0.9, 1.3), "back": 1.3,
        "tilt": way * at(r(4), 2.2, 4.2), "lean": at(r(5), -2.5, 2.5), "twist": way * at(r(6), -2, 3)})])

def make_3(opts=undefined, *_):
    t, r = opts.t, opts.r
    return Obj(breath=[[t + 0.6, at(r(1), 0.7, 1.1)], [t + 1.0, -at(r(2), 0.8, 1.3)]], body=[Obj({"from": t + 0.8,
        "until": t + 1.6, "take": 0.7, "back": 1.4, "lean": at(r(3), 1.5, 3.5)})])

def make_4(opts=undefined, *_):
    t, side, r = opts.t, opts.side, opts.r
    lift = at(r(1), 0.045, 0.08)
    return Obj(hands=Obj({js_text(side): [Obj({"start": t, "take": at(r(2), 0.65, 0.85), "in": "home", "to": [at(r(3),
        0.02, 0.05), lift, at(r(4), 0, 0.05)], "shape": "loose", "palm": 40, "kind": "preparation"}), Obj(to="home",
        start=t + at(r(5), 0.75, 1.2), take=at(r(6), 0.9, 1.15))]}))

def make_5(opts=undefined, *_):
    t, side, r = opts.t, opts.side, opts.r
    stay = at(r(1), 0.7, 1.3)
    inwards = 1 if side else -1
    return Obj(hands=Obj({js_text(side): [Obj(start=t, take=at(r(2), 0.85, 1.05), to=[-0.01, at(r(3), -0.20, -0.14),
        0.35], shape="loose", palm=14, elbow=0.22, kind="preparation", speed="soft", stay=True, self=True),
        Obj(to="home", start=t + 1.05 + stay, take=1.15)]}), head=[Obj({"kind": "set", "from": t + 0.25,
        "until": t + 1.1 + stay, "take": 0.6, "pitch": 20, "yaw": inwards * 5, "roll": inwards * -3})],
        body=[Obj({"from": t + 0.05, "until": t + 1.1 + stay, "take": 0.8, "lean": 2.5})])

def make_6(opts=undefined, *_):
    t, side, r = opts.t, opts.side, opts.r
    # Palm skims cleanly down the front of the garment on the hand's own side without crossing the forearm into the chest.
    down = t + at(r(1), 0.95, 1.1)
    return Obj(hands=Obj({js_text(side): [Obj(start=t, take=at(r(2), 0.95, 1.1), to=[-0.125, -0.20, 0.125],
        shape="flat_rest", palm=96, elbow=0.54, wrist=6, arc=[0.06, 0, 0.10], kind="preparation", speed="soft",
        stay=True, self=True, calm=True), Obj(start=down, take=at(r(3), 1.0, 1.25), to=[-0.115, at(r(4), -0.39, -0.36),
        0.132], shape="flat_rest", palm=96, elbow=0.54, wrist=6, arc=[0, 0, 0], kind="preparation", speed="even",
        stay=True, self=True, calm=True), Obj(to="home", start=down + at(r(5), 1.15, 1.35), take=1.15, arc=[0.08, 0,
        0.11])]}), head=[Obj({"kind": "set", "from": t + 0.5, "until": down + 1.0, "take": 0.6, "pitch": 12})])

def make_7(opts=undefined, *_):
    t, side, r = opts.t, opts.side, opts.r
    stay = at(r(1), 0.7, 1.5)
    way = 1 if side else -1
    return Obj(hands=Obj({js_text(side): [Obj({"start": t, "take": at(r(2), 1.0, 1.2), "in": "head", "to": [0.058,
        -0.152, 0.158], "shape": "cupped", "palm": 118, "elbow": 0.42, "arc": [0.06, 0, 0.14], "kind": "preparation",
        "speed": "soft", "stay": True, "self": True, "calm": True}), Obj(to="home", start=t + 1.15 + stay, take=1.2,
        arc=[0.06, 0, 0.12])]}), 
# The head leans to the hand and moves on while it is there.
head=[Obj({"kind": "set", "from": t + 0.5, "until": t + 1.2, "take": 0.7, "roll": way * at(r(3), 2, 4), "pitch": 3}),
    Obj({"kind": "set", "from": t + 1.25, "until": t + 1.2 + stay, "take": 0.8, "yaw": -way * at(r(4), 4, 7)})])

def make_8(opts=undefined, *_):
    t, side, r = opts.t, opts.side, opts.r
    up = at(r(1), 0.035, 0.055)
    second = t + at(r(2), 0.62, 0.85)
    return Obj(hands=Obj({js_text(side): [Obj({"start": t, "take": 0.34, "in": "home", "to": [0.008, up, 0.012],
        "shape": "relaxed", "palm": 12, "kind": "preparation", "arc": [0, 0, 0], "calm": True}), Obj({"start": t + 0.30,
        "take": 0.26, "in": "home", "to": [0, 0.004, 0], "shape": "relaxed", "palm": 12, "kind": "preparation",
        "speed": "even", "arc": [0, 0, 0], "calm": True}), Obj({"start": second, "take": 0.36, "in": "home",
        "to": [0.004, 0.7 * up, 0.006], "shape": "relaxed", "palm": 12, "kind": "preparation", "arc": [0, 0, 0],
        "calm": True}), Obj(to="home", start=second + 0.32, take=0.42, arc=[0, 0, 0])]}), nods=[[t + 0.5, 4]])

def make_9(opts=undefined, *_):
    t, side, r = opts.t, opts.side, opts.r
    # Forward over the knee and back, twice, the second time shorter.
    far = at(r(1), 0.085, 0.11)
    lay = Obj({"in": "home", "shape": "rest_flat", "palm": 4, "kind": "preparation", "speed": "even", "arc": [0, 0.006,
        0], "stay": True, "calm": True})
    second = t + at(r(2), 1.5, 1.75)
    return Obj(hands=Obj({js_text(side): [merge(lay, start=t, take=0.95, to=[0, -0.002, far], speed="soft"), merge(lay,
        start=t + 0.86, take=at(r(3), 0.62, 0.72), to=[0.006, 0.006, -0.02]), merge(lay, start=second, take=0.8,
        to=[-0.004, -0.001, 0.7 * far], speed="soft"), Obj(to="home", start=second + 0.8, take=1.1, arc=[0, 0.01,
        0])]}), body=[Obj({"from": t, "until": t + 2.4, "take": 0.7, "back": 1.2, "lean": at(r(4), 7, 10),
        "twist": (-1 if side else 1) * 3})], head=[Obj({"kind": "set", "from": t + 0.05, "until": t + 2.2, "take": 0.6,
        "pitch": 10, "yaw": (1 if side else -1) * 6})])

def make_10(opts=undefined, *_):
    t, r = opts.t, opts.r
    # One foot after the other goes forward onto its heel, stays there and comes back, while the trunk leans back.
    far = at(r(1), 0.15, 0.20)
    first = 0 if r(2) < 0.5 else 1
    stay = at(r(3), 1.3, 2.2)
    legs = [[first, t + 0.1, t + 1.5 + stay + 0.7], [1 - first, t + 0.75, t + 1.5 + stay]]
    def adjust(pose, figure=undefined, now=undefined, *_):
        yaw = pose.root.yaw
        for i, out, back in legs:
            w = step(now, out, 0.9) - step(now, back, 1.0)
            lift = math.sin(math.pi * step(now, out, 0.9)) + math.sin(math.pi * step(now, back, 1.0))
            foot = pose.feet[i]
            way = (far if i == first else 0.8 * far) * figure.scale * w
            foot.pos[0] += way * math.sin(yaw)
            foot.pos[1] += 0.022 * figure.scale * max(0, lift)
            foot.pos[2] += way * math.cos(yaw)
            foot.pitch = (foot.pitch or 0) - 0.30 * w
            if lift > 1e-6:
                foot.planted = False
            h = js_at(pose.hands, i)
            if h and not h.grip and (w > 1e-6 or lift > 1e-6):
                side = 1 if i else -1
                cs = math.cos(yaw)
                sn = math.sin(yaw)
                liftPos = max(0, lift)
                out_2 = side * (0.016 * w + 0.010 * liftPos) * figure.scale
                back_2 = (-0.036 * w - 0.014 * liftPos) * figure.scale
                h.pos[0] += out_2 * cs + back_2 * sn
                h.pos[1] += (0.026 * w + 0.020 * liftPos) * figure.scale
                h.pos[2] += -out_2 * sn + back_2 * cs
    return Obj(body=[Obj({"from": t, "until": t + 1.6 + stay, "take": 1.1, "back": 1.3, "lean": -at(r(4), 7, 10),
        "tilt": at(r(5), -2, 2)})], breath=[[t + 0.7, 0.9], [t + 1.5, -0.8]], adjust=adjust)

def make_11(opts=undefined, *_):
    t, side, r = opts.t, opts.side, opts.r
    # Thumb and finger to the other sleeve, a short pull, and off with it to the side.
    y = at(r(1), -0.33, -0.29)
    pull = t + at(r(2), 1.5, 1.8)
    inwards = -1 if side else 1
    hand = Obj(shape="pinch", palm=34, elbow=0.28, kind="preparation", stay=True, self=True, calm=True)
    return Obj(hands=Obj({js_text(side): [merge(hand, start=t, take=1.05, to=[-0.26, y, 0.275], arc=[0.05, 0, 0.08],
        speed="soft"), merge(hand, start=pull, take=0.4, to=[-0.22, y + 0.06, 0.30], speed="even"), merge(hand,
        start=pull + 0.5, take=0.62, to=[0.13, -0.27, 0.30], shape="loose", palm=58, speed="soft"), Obj(to="home",
        start=pull + 1.2, take=1.05)]}), head=[Obj({"kind": "set", "from": t + 0.2, "until": pull + 0.7, "take": 0.7,
        "pitch": 24, "yaw": inwards * 20})], body=[Obj({"from": t + 0.1, "until": pull + 0.6, "take": 0.9, "lean": 4,
        "twist": inwards * 5})])

def make_12(opts=undefined, *_):
    t, r = opts.t, opts.r
    stay = at(r(1), 0.8, 2.0)
    return Obj(breath=[[t + 0.5, 1.1]], body=[Obj({"from": t, "until": t + 0.9 + stay, "take": 0.9, "back": 1.4,
        "lean": -at(r(2), 5, 8), "tilt": at(r(3), -2, 2)})])
SMALL_ACTIONS = freeze_data(Obj(look_about=Obj(takes=4.2, hands=0, posture="any", listening=False, make=make),
    shift_weight=Obj(takes=4.6, hands=0, posture="any", listening=True, quiet=True, make=make_2),
    breathe_out=Obj(takes=3.4, hands=0, posture="any", listening=True, quiet=True, make=make_3),
    lay_hand_anew=Obj(takes=2.6, hands=1, posture="any", listening=True, make=make_4), look_at_wrist=Obj(takes=4.4,
    hands=1, posture="any", listening=False, make=make_5), smooth_front=Obj(takes=4.6, hands=1, posture="standing",
    listening=True, make=make_6), touch_chin=Obj(takes=4.8, hands=1, posture="any", listening=True, make=make_7),
    tap_knee=Obj(takes=3.0, hands=1, posture="seated", listening=True, make=make_8), rub_knee=Obj(takes=4.4, hands=1,
    posture="seated", listening=True, make=make_9), stretch_legs=Obj(takes=6.2, hands=0, posture="seated",
    listening=True, make=make_10), pick_lint=Obj(takes=5.2, hands=1, posture="seated", listening=False, make=make_11),
    sit_up=Obj(takes=4.2, hands=0, posture="seated", listening=False, make=make_12)))

# Actions that carry a long rest: no hand, nothing to see at first glance.
QUIET = ["shift_weight", "breathe_out", "look_about"]

def handsHome(hands):
    """When the hands of a line are back home."""
    return max([0, *[from_end(moves, -1).start + 1.1 * default(from_end(moves, -1).take,
        0.85) for moves in values(default(hands, Obj()))]])

def mod(x, n=undefined, *_):
    return rem(rem(x, n) + n, n) if is_finite(n) else x

def planLife(opts):
    """Plans the life of everybody over `[0, loop)`, or over `[0, until]` when the scene does not loop.

    `people`: `{ who: { does, posture, busy, hands, rest, pace, seed, own } }`
      `does`     names from `SMALL_ACTIONS` or `own`; default everything that fits the posture
      `posture`  'standing' (default) or 'seated'
      `busy`     `[[from, until, what]]`, times of work, walking or absence that are planned elsewhere
      `hands`    `[true, true]`, which hand is free for small actions
      `rest`     `[shortest, longest]` pause between two actions, default `[0.8, 5]`; any length is allowed
      `own`      `{ name: { takes, hands, posture, listening, make } }`, actions of this person alone
    `words` and `lines` (`[{ line, who, to }]`, as in the score of a talk) tell who speaks and who listens.

    Returns `{ actions, spans, loop, until }`. Pass `actions` to `createTalk()`; `spans` lists for every person
    what happens when: `{ kind: 'talk' | 'listen' | 'busy' | 'action' | 'rest', name, from, until }`.
    """
    people, words, lines, loop, until = fields(opts, people=undefined, words=None, lines=[], loop=math.inf,
        until=undefined)
    if until is undefined:
        until = loop
    if not is_finite(until) or not until > 0:
        raise RangeError("Expected a loop or an end in seconds")
    round = is_finite(loop)
    actions = []
    spans = Obj()
    begun = []
    def apart(a, b=undefined, *_):
        return min(mod(a - b, loop), mod(b - a, loop)) if round else abs(a - b)
    # Whether [a, b] and [c, d] meet, on the circle of the loop.
    def meets(a, b, c, d):
        return mod(c - a, loop) < b - a or mod(a - c, loop) < d - c if round else a < d and c < b

    for who, person in entries(people):
        posture, busy, hands, rest, pace, own = fields(person, posture="standing", busy=[], hands=[True, True],
            rest=[0.8, 5], pace=1, own=Obj())
        if posture != "standing" and posture != "seated":
            raise RangeError(f"{js_text(who)}: unknown posture \"{js_text(posture)}\"")
        if not rest[0] >= 0 or not rest[1] >= rest[0]:
            raise RangeError(f"{js_text(who)}: expected rest as [shortest, longest]")
        catalog = merge(SMALL_ACTIONS, own)
        free = len([v for v in hands if truthy(v)])
        def fits(name=undefined, *_, catalog=catalog, free=free, posture=posture):
            return catalog[name].hands <= free and (catalog[name].posture == "any" or catalog[name].posture == posture)
        does = filter_with(keys(catalog), fits) if nil(person.does) else person.does
        for name in does:
            if not js_at(catalog, name):
                raise RangeError(f"{js_text(who)}: unknown action \"{js_text(name)}\"")
            if not fits(name):
                raise RangeError(f"{js_text(who)}: \"{js_text(name)}\" does not fit the posture or the free hands")
        mixed = any(not catalog[name].quiet for name in does)
        seed = hashSeed(who) if nil(person.seed) else person.seed
        def fn(item):
            from_, end, what = js_take(item, 3)
            if what is undefined:
                what = "busy"
            return Obj({"kind": "busy", "name": what, "from": from_, "until": end})
        mine = [fn(v) for v in busy]
        for e in lines:
            first, last = js_take(words.span(e.line), 2)
            if (words.lines[e.line].speaker if nil(e.who) else e.who) == who:
                push(mine, Obj({"kind": "talk", "name": e.line, "from": first - 0.75, "until": max(last + 0.9,
                    handsHome(e.hands))}))
            elif includes(concat([], default(e.to, [])), who):
                push(mine, Obj({"kind": "listen", "name": e.line, "from": first - 0.2, "until": last + 0.7}))
        planned = []
        n = 0
        t = hash01(seed, 1) * loop if round else at(hash01(seed, 1), 0.2, rest[0] + 0.5)
        end = t + loop if round else until
        recent = []
        while t < end:
            def draw(k=undefined, *_):
                return hash01(seed, 1000 + 97 * n + k)
            n += 1
            pause = div(at(power(draw(0), 1.4), rest[0], rest[1]), pace)
            # Something quiet carries a long pause.
            wanted = [q for q in QUIET if includes(does, q)] if pause > 3.4 and draw(1) < 0.6 else does
            listening = any(s.kind == "listen" and meets(t, t + 1.5, s["from"], s.until) for s in mine)
            # What does not fit in before the first action of the next round, or before the end, stays out.
            room = end - t - (0.3 if round and len(planned) else 0)
            if not any(catalog[name].takes <= room for name in does):
                break
            def open(list_):
                return [name for name in list_ if catalog[name].takes <= room and not includes(recent,
                    name) and (not listening or catalog[name].listening) and not (mixed and catalog[name].quiet
                    and get(js_at(catalog, from_end(recent, -1)), "quiet")) and not any(same(b.name,
                    name) and b.who != who and apart(b.at, mod(t, loop)) < 2.5 for b in begun)]
            list_ = open(wanted) if len(open(wanted)) else open(does)
            if not len(list_):
                t += 0.35
                continue
            name_2 = list_[rem(math.floor(draw(2) * len(list_)), len(list_))]
            takes = catalog[name_2].takes
            last_2 = t + takes
            clash = any((s.kind != "listen" or not catalog[name_2].listening) and meets(t, last_2, s["from"],
                s.until) for s in mine)
            if clash or any(apart(b.at, mod(t, loop)) < 0.35 for b in begun):
                t += 0.3
                continue
            side = (0 if draw(3) < 0.55 else 1) if js_at(hands, 0) and js_at(hands, 1) else 0 if js_at(hands, 0) else 1
            from_ = mod(t, loop)
            parts = catalog[name_2].make(Obj(t=from_, side=side, r=lambda k=undefined, *_, draw=draw: draw(10 + k),
                who=who))
            actions.append(merge(Obj({"who": who, "label": f"{js_text(who)} {js_text(name_2)} at {fixed(from_, 2)} s",
                "from": from_, "until": from_ + takes}), parts))
            planned.append(Obj({"kind": "action", "name": name_2, "from": from_, "until": from_ + takes}))
            begun.append(Obj(who=who, name=name_2, at=from_))
            recent.append(name_2)
            while len(recent) > min(2, len(does) - 1):
                shift(recent)
            t = last_2 + pause
        # The round does not end with what it begins with.
        if round and len(planned) > 2 and same(from_end(planned, -1).name, planned[0].name):
            pop(planned)
            pop(actions)
            pop(begun)
        push(mine, *planned)
        spans[who] = freeze_data(map_with(withRests(mine, loop if round else until, round), (lambda value,
            *_: freeze_data(value))))
    return freeze_data(Obj(actions=actions, spans=freeze_data(spans), loop=loop, until=until))

def withRests(list_, end, round):
    """Fills what lies between the spans of a person with rests, in order of time."""
    cuts = []
    for s in list_:
        if round and s["from"] < 0:
            cuts.extend([[s["from"] + end, end], [0, s.until]])
        elif round and s.until > end:
            cuts.extend([[s["from"], end], [0, s.until - end]])
        else:
            cuts.append([max(0, s["from"]), min(end, s.until)])
    cuts.sort(key=lambda a: a[0])
    rests = []
    t = 0
    for a, b, *_ in cuts:
        if a > t + 0.05:
            rests.append(Obj({"kind": "rest", "name": "rest", "from": t, "until": a}))
        t = max(t, b)
    if t < end - 0.05:
        rests.append(Obj({"kind": "rest", "name": "rest", "from": t, "until": end}))
    return sort([*list_, *rests], lambda a, b: a["from"] - b["from"])

def lifeTable(life, opts=undefined):
    """Who does what in every stretch of `every` seconds, as rows and as a Markdown table. `empty` lists the stretches
    in which nothing at all is planned for a person, or in which what is planned cannot be seen: look at them in the
    picture. They are allowed to be rests. `quiet` comes from `auditLife()`.
    """
    every, quiet = fields(opts, every=5, quiet=[])
    end = life.loop if is_finite(life.loop) else life.until
    starts = [i * every for i in range(math.ceil(div(end, every) - 1e-9))]
    empty = []
    def fn(item):
        who, spans = js_take(item, 2)
        def fn_2(a):
            b = min(end, a + every)
            here = [s for s in spans if s.kind != "rest" and any((d == 0 or is_finite(life.loop)) and s["from"] + d < b
                and s.until + d > a for d in [0, end, -end])]
            unseen = any(q.who == who and q["from"] <= a + 0.1 * every and q.until >= b - 0.1 * every for q in quiet)
            if not len(here) or unseen:
                empty.append(Obj({"who": who, "from": a, "until": b}))
            text = ", ".join([f"says {js_text(s.name)}" if s.kind == "talk" else f"hears {js_text(s.name)}"
                if s.kind == "listen" else replace(s.name, "_", " ", every=True) for s in here])
            return f"(not seen: {text})" if text and unseen else text
        return [who, [fn_2(v) for v in starts]]
    rows = from_entries([fn(v) for v in entries(life.spans)])
    names = keys(rows)
    text = join([f"| From | {join(names, " | ")} |", f"| ---: |{"".join([" :--- |" for _ in names])}",
        *[f"| {js_text(a)} s | {join([js_at(rows[k], i) or "(rest)" for k in names], " | ")} |" for i,
        a in enumerate(starts)]], "\n")
    return Obj(every=every, starts=starts, rows=rows, empty=empty, text=text)

