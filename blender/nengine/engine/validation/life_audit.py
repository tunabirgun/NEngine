# SPDX-License-Identifier: MIT
# Translated from src/validation/life_audit.js. Do not edit.
"""NEngine Life Audit (Pure CPU)

Finds people who turn into statues between two actions, plans in which people move in step or repeat
themselves, small actions that disturb a talk, and loops that do not close. A rest is no fault, whatever its
length; a body without breath, look or shift of weight is.
"""
import math
from ..js import (Obj, RangeError, Set, at as js_at, div, entries, fields, fixed, flat, for_each, freeze_data, get, i32,
    irange, iround, is_finite, keys, max_ as js_max_, max_pair, merge, min_pair, nil, push, put, rem, same, slice_of,
    sort, take, text, truthy, undefined)
from ..characters.daily_life import SMALL_ACTIONS
from .talk_audit import TALK_LIMITS

# V: seen in films of unposed people. E: own estimate.
LIFE_LIMITS = freeze_data(Obj(deadSeconds=Obj({"value": 2,
    "from": "V: within two seconds a resting body has breathed, looked or shifted"}), deadAngle=Obj({"value": 0.15,
    "from": "E: deg of head and trunk"}), deadWay=Obj({"value": 0.0012, "from": "E: m of shoulders and hands"}),
    inStep=Obj({"value": 0.3, "from": "E: s between two people who begin an action"}), sameTogether=Obj({"value": 2,
    "from": "E: s between two people who begin the same action"}), seenShare=Obj({"value": 0.02,
    "from": "E: way of face, hand or foot within a second as a share of the picture height; people who moved less looked frozen to a viewer of stills and of a small picture"}),
    seenWay=Obj({"value": 0.046,
    "from": "E: m of face, hand or foot within a second on the stage; equals 0.02 of the picture height in the close demo (halfHeight 1.14 m) and keeps wide shots from marking living people still"}),
    quietSeconds=Obj({"value": 6,
    "from": "E: s without such movement that are reported; a long rest may be meant, so it is a hint and no fault"}),
    joinStep=Obj({"value": 0.004, "from": "E: m that a hand or face may step at the join beyond the steps beside it"})))

def limit(name, *_):
    return LIFE_LIMITS[name].value

def spread(rows, f=undefined):
    low = None
    high = None
    for r in rows:
        p = f(r)
        if not truthy(low):
            low = [*p]
            high = [*p]
            continue
        for k in range(len(p)):
            if p[k] < low[k]:
                put(low, k, p[k])
            if p[k] > high[k]:
                put(high, k, p[k])
    return js_max_(*[x - low[k] for k, x in enumerate(high)])

def auditLife(recording, life, opts=undefined):
    """`recording` comes from `recordTalk()` and has to cover the whole loop, `life` from `planLife()`. Returns
    `{ ok, violations, warnings, checked, still, quiet }`; `still` is the longest stretch without visible movement of every person,
    in seconds. `catalog` holds the own actions that were passed to `planLife()`.

    With `project` and `height` (see `auditTalk()`) it also measures what a viewer can see: `quiet` lists the
    stretches `{ who, from, until }` in which face, hands and feet of a person hardly move in the picture, whatever
    the plan says, and `warnings` names those of six seconds and more. Pass `quiet` to `lifeTable()`.
    """
    catalog, project, height = fields(opts, catalog=Obj(), project=None, height=None)
    if project and not ((height := get(project, "height")) if nil(height) else height) > 0:
        raise RangeError("auditLife: project needs a positive picture height")
    all_, fps, start = recording.rows, recording.fps, recording.start
    actions = merge(SMALL_ACTIONS, catalog)
    round = is_finite(life.loop)
    end = life.loop if round else life.until
    violations = []
    still = Obj()
    quiet = []
    warnings = []
    checked = Obj(people=0, frames=recording.end - start + 1, windows=0, seconds=0, actions=0, joins=0)
    def add(code=undefined, who=undefined, at=undefined, value=undefined, max_=undefined, message=undefined, *_):
        return push(violations, Obj(code=code, who=who, at=at, value=value, limit=max_,
            message=f"{text(who)}: {text(message)}"))
    def mod(x, *_):
        return rem(rem(x, end) + end, end)
    def apart(a, b=undefined, *_):
        return min_pair(mod(a - b), mod(b - a)) if round else abs(a - b)

    for who, spans in entries(life.spans):
        rows = js_at(all_, who)
        if not nil(rows) and len(rows):
            checked.people += 1
            n = iround(limit("deadSeconds") * fps)
            run = 0
            longest = 0
            from_ = 0
            k = 0
            while k + n <= len(rows):
                w = slice_of(rows, k, k + n)
                checked.windows += 1
                dead = spread(w, lambda r: [*r.head, *r.chest]) < limit("deadAngle") and spread(w,
                    lambda r: [*r.hands[0].shoulder, *r.hands[1].shoulder, *r.hands[0].palm,
                    *r.hands[1].palm]) < limit("deadWay")
                run = run + 1 if dead else 0
                if run and run + div(n, iround(fps / 4)) > longest:
                    longest = run + div(n, iround(fps / 4))
                    from_ = k - (run - 1) * iround(fps / 4)
                k += iround(fps / 4)
            still[who] = div((longest - 1) * iround(fps / 4), fps) if longest else 0
            if longest:
                add("DEAD_SPELL", who, div(start + from_, fps), js_at(still, who), limit("deadSeconds"),
                    f"does not move at all for {fixed(js_at(still, who), 1)} s from {fixed(div(start + from_, fps), 1)} s on")
            if project:
                p = [[slice_of(project(q), 0, 2) for q in [r.face, *r.palms, *r.ankles]] for r in rows]
                hop = iround(fps / 4)
                floor = TALK_LIMITS.faceShare.value * height
                cap = limit("seenShare") * height
                hasScale = callable(get(project, "perMetre"))
                open = None
                def close(k, *_):
                    nonlocal open
                    if not nil(open) and k - open >= limit("quietSeconds") * fps:
                        span = Obj({"who": who, "from": div(start + open, fps), "until": div(start + k, fps)})
                        quiet.append(span)
                        warnings.append(Obj(code="LOOKS_STILL", who=who, at=span["from"],
                            value=span.until - span["from"], limit=limit("quietSeconds"),
                            message=f"{text(who)}: hardly moves in the picture from {fixed(span["from"], 1)} to {fixed(span.until, 1)} s"))
                    open = None
                k = 0
                while k + fps <= len(p):
                    most = 0
                    for c in range(5):
                        x0, x1, y0, y1 = math.inf, -math.inf, math.inf, -math.inf
                        for j in irange(k, k + fps):
                            x, y = take(p[j][c], 2)
                            if x < x0:
                                x0 = x
                            if x > x1:
                                x1 = x
                            if y < y0:
                                y0 = y
                            if y > y1:
                                y1 = y
                        most = max_pair(most, math.hypot(x1 - x0, y1 - y0))
                    need = max_pair(floor, min_pair(cap, limit("seenWay") * project.perMetre(rows[k
                        + (i32(fps) >> 1)].face))) if hasScale else max_pair(floor, cap)
                    checked.seconds += 1
                    if most < need:
                        if nil(open):
                            open = k
                    else:
                        close(k + fps - hop)
                    k += hop
                close(len(p))
            if round and len(rows) >= iround(end * fps):
                checked.joins += 1
                last = iround(end * fps) - 1
                def step(a, b=undefined, f=undefined):
                    return math.hypot(*[x - f(rows[a])[k] for k, x in enumerate(f(rows[b]))])
                for name, f in [["face", lambda r=undefined, *_: r.face], ["right hand", lambda r=undefined,
                        *_: r.palms[0]], ["left hand", lambda r=undefined, *_: r.palms[1]]]:
                    over = step(last, 0, f) - max_pair(step(last - 1, last, f), step(0, 1, f))
                    if over > limit("joinStep"):
                        add("JOIN_JUMPS", who, end, over, limit("joinStep"),
                            f"{text(name)} jumps {fixed(1000 * over, 0)} mm at the join of the loop")
        own = sort([s for s in spans if s.kind == "action"], lambda a, b: a["from"] - b["from"])
        checked.actions += len(own)
        if not len(own) and not any(s.kind == "busy" or s.kind == "talk" for s in spans):
            add("NO_LIFE", who, 0, 0, 1, "has nothing to do in the whole scene")
        choice = Set([s.name for s in own]).size
        for i, s in enumerate(own):
            next_ = (own[0] if round and len(own) > 1 else None) if nil(got := js_at(own, i + 1)) else got
            if next_ and same(next_.name, s.name) and choice > 1:
                add("SAME_AGAIN", who, next_["from"], 0, 1,
                    f"does \"{text(s.name)}\" twice in a row, at {fixed(s["from"], 1)} and {fixed(next_["from"], 1)} s")
            for other in spans:
                if other.kind != "talk" and other.kind != "busy" and not (other.kind == "listen"
                        and not get(js_at(actions, s.name), "listening")):
                    continue
                meets = any(s["from"] + d < other.until and s.until + d > other["from"] for d in ([0, end,
                    -end] if round else [0]))
                if meets:
                    add("TALK_DISTURBED", who, s["from"], 0, 0,
                        f"does \"{text(s.name)}\" at {fixed(s["from"], 1)} s during {text(other.kind)} \"{text(other.name)}\"")
    begun = flat([[merge(Obj(who=who), s) for s in [s for s in spans if s.kind == "action"]] for who,
        spans in entries(life.spans)])
    for i, a in enumerate(begun):
        def fn(b):
            if a.who == b.who:
                return
            d = apart(a["from"], b["from"])
            if same(a.name, b.name) and d < limit("sameTogether"):
                add("IN_STEP", a.who, a["from"], d, limit("sameTogether"),
                    f"and {text(b.who)} both begin \"{text(a.name)}\" at {fixed(a["from"], 1)} s")
            elif d < limit("inStep"):
                add("IN_STEP", a.who, a["from"], d, limit("inStep"),
                    f"and {text(b.who)} begin to move together at {fixed(a["from"], 1)} s")
        for_each(slice_of(begun, i + 1), fn)
    people = len(keys(life.spans))
    if not people or checked.people < people or not truthy(checked.windows):
        add("NOTHING_CHECKED", "-", None, checked.people, people,
            f"movement of {text(checked.people)} of {people} people was checked over {text(checked.windows)} windows")
    return Obj(ok=len(violations) == 0, violations=violations, warnings=warnings, checked=checked, still=still,
        quiet=quiet)

