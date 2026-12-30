# SPDX-License-Identifier: MIT
# Translated from src/kinematics/terrain_gait.js. Do not edit.
"""NEngine Terrain Gait — walking on stairs, slopes and uneven ground (Pure CPU)

The ground is a height function `ground(x, z)`. The planner reads risers and grade along the path,
puts one foothold on each tread (or two, for people who bring both feet together), matches the
steps before and after to them, and moves the pelvis from support to support. Climbing, the weight
comes over the leading foot first and that leg then lifts the body; descending, the standing knee
lowers the body while the other leg reaches down. The pelvis therefore rises and sinks in one pulse
per step. Legs adapt as in `createWalkGait`: planted feet never move, heels rise as reach asks.

What the numbers rest on:
  - Stairs of 24 to 42 deg are met with the forefoot first, up and down, and cycle times do not
    depend on the inclination [1]. Peak knee flexion is 83 to 102 deg going up and 83 to 105 going
    down over seven studies, 94 and 91 on steps of 180 x 285 mm [2, table 7]; there the hip bends
    28 deg more going up and the ankle 10 deg more going down [3].
  - 90 steps/min suits young and older men on stairs [4].
  - The trunk is bent forward throughout ascent, 4 to 18 deg, more in shorter people [5].
  - Older people are slower, use the handrail more and clear the steps by less, and on treads of
    175 mm put both feet on one step [6].
  - Uphill the hip, knee and ankle are more flexed at contact and pelvis and trunk tilt forward;
    downhill the knee yields more, steps shorten and the trunk tilts back. People who stand on a
    slope keep the trunk vertical [7]. On grades up to 39%, walked at one speed, the changes in posture
    serve to lift the leg and the body going up and to control the descent going down [8].
Share of a step spent lifting, dip on landing, clearances and the loss of step length with grade are
working values.

References, with what was read of each:
  [1] Riener R, Rabuffetti M, Frigo C (2002). Stair ascent and descent at different inclinations.
      Gait & Posture 15(1):32-44. doi:10.1016/S0966-6362(01)00162-X. Abstract only.
  [2] Zhang L, Liu G, Han B, et al. (2020). Knee joint biomechanics in physiological conditions and
      how pathologies can affect it: a systematic review. Applied Bionics and Biomechanics 2020:7451683.
      doi:10.1155/2020/7451683. Tables, in full text.
  [3] Protopapadaki A, Drechsler WI, Cramp MC, Coutts FJ, Scott OM (2007). Hip, knee, ankle kinematics
      and kinetics during stair ascent and descent in healthy young individuals. Clinical Biomechanics
      22(2):203-210. doi:10.1016/j.clinbiomech.2006.09.010. Abstract only.
  [4] Mian OS, Narici MV, Minetti AE, Baltzopoulos V (2007). Centre of mass motion during stair
      negotiation in young and older men. Gait & Posture 26(3):463-469.
      doi:10.1016/j.gaitpost.2006.11.202. Abstract only; the cadence was set by the authors.
  [5] Livingston LA, Mandigo JL, Irwin JD (1995). Influence of stair dimensions and subject height on
      angular displacement of the trunk during stairclimbing. ISBS Conference Proceedings.
      https://ojs.ub.uni-konstanz.de/cpa/article/view/2996. Full text; six young women.
  [6] Di Giulio I, Reeves ND, Roys M, et al. (2020). Stair gait in older adults worsens with smaller
      step treads and when transitioning between level and stair walking. Frontiers in Sports and
      Active Living 2:63. doi:10.3389/fspor.2020.00063. Abstract and results, in full text.
  [7] Leroux A, Fung J, Barbeau H (2002). Postural adaptation to walking on inclined surfaces: I. Normal
      strategies. Gait & Posture 15(1):64-74. doi:10.1016/S0966-6362(01)00181-3. Abstract only.
  [8] Lay AN, Hass CJ, Gregor RJ (2006). The effects of sloped surfaces on locomotion: a kinematic and
      kinetic analysis. Journal of Biomechanics 39(9):1621-1628. doi:10.1016/j.jbiomech.2005.05.005.
      Abstract only.
"""
import math
from ..js import (Float64Array, Map, Obj, assign, at as js_at, default, div, fields, filter_with, freeze_data, get,
    irange, iround, is_finite, keys, length as js_length, map_with, merge, nil, pairs, power, push as js_push, put, rem,
    sign, sort, take, truthy, undefined)
from .springs import clamp, minJerk
from .gait_cycle import ankleOffset, pelvisExcursion

PI = math.pi
DEG = PI / 180

def lerp(a=undefined, b=undefined, u=undefined):
    return a + (b - a) * u

def softPlus(x, e):
    return 0 if x <= -e else x if x >= e else div((x + e) * (x + e), 4 * e)

# Working values; lengths in metres at 1.77 m, times in seconds.
# Share of step length lost per unit of grade.
TERRAIN_GAIT = freeze_data(Obj(step=0.6, level=0.54, up=0.67, down=0.62, slopeUp=0.6, slopeDown=0.52, shorterUp=0.8,
shorterDown=1.05, double=0.25,  # Double support as a share of a step.
clearance=0.028, nosing=0.03, riser=0.035))

KNEE_MIN = 7 * DEG
MAX_RISE = 1.45
# Samples a second of the body tracks.
TRACK_RATE = 120
RATE = TRACK_RATE

def findRisers(heightAlong, length, least=undefined):
    """Risers along a path: `{ s, dy }` where the ground jumps by more than `least` within 10 mm."""
    if least is undefined:
        least = TERRAIN_GAIT.riser
    out = []
    ds = 0.004
    reach = 0.012
    s = -0.6
    while s < length + 0.6:
        dy = heightAlong(s + reach) - heightAlong(s)
        if abs(dy) < least:
            s += ds
            continue
        # Bisect for the jump, then step past it.
        lo = s
        hi = s + reach
        half = heightAlong(lo) + dy / 2
        for k in range(24):
            m = (lo + hi) / 2
            if (heightAlong(m) - half) * dy > 0:
                hi = m
            else:
                lo = m
        a = heightAlong(lo - 0.004)
        b = heightAlong(hi + 0.004)
        if abs(b - a) >= least:
            out.append(Obj(s=(lo + hi) / 2, dy=b - a))
        s = hi + reach
        s += ds
    return out

def planFootholds(opts):
    """Footholds along a path: `[{ s, foot, kind }]`, `kind` naming how the step into it goes: 'level',
    'up', 'down', 'slopeUp', 'slopeDown' or 'close' (the feet come together).
    """
    heightAlong, length, risers, foot, scale, step, together, lead, count = fields(opts, heightAlong=undefined,
        length=undefined, risers=undefined, foot=undefined, scale=undefined, step=undefined, together=False, lead=0,
        count=None)
    shoe = foot.heel + foot.ball + foot.toeTip
    marks = []
    inside = [r for r in risers if r.s > -1e-6 and r.s < length + 1e-6]
    for i in range(len(inside)):
        r = inside[i]
        before = js_at(inside, i - 1)
        after = js_at(inside, i + 1)
        up = r.dy > 0
        if not before or r.s - before.s > 0.62 * scale + shoe:
            # The last place before the first riser: toes short of it going up, near the edge going down.
            toe = 0.07 * scale if up else 0.02 * scale
            marks.append(Obj(s=max(0, r.s - toe - foot.ball - foot.toeTip), kind=None, edge=True))
        run = after.s - r.s if after else math.inf
        room = run - shoe
        inset = min(0.3 * max(0, room), room - 0.03 * scale, 0.05 * scale) if up else min(0.35 * room,
            0.06 * scale) if room >= 0 else 0.012
        marks.append(Obj(s=r.s + foot.heel + inset, kind="up" if up else "down", edge=True))
    places = []
    def push(s=undefined, kind=undefined, tread=undefined, *_):
        if tread is undefined:
            tread = False
        return js_push(places, Obj(s=s, kind=kind, tread=tread))
    from_ = 0
    def stretch(to, last):
        nonlocal from_
        gap = to - from_
        grade = (heightAlong(from_ + 0.5 * gap + 0.1) - heightAlong(from_ + 0.5 * gap - 0.1)) / 0.2
        natural = step * (1 - TERRAIN_GAIT.shorterUp * grade if grade > 0 else 1 + TERRAIN_GAIT.shorterDown * grade)
        n = max(1, count - 1) if not nil(count) and not len(marks) else 0 if gap < 0.12 * scale else max(1,
            math.ceil(div(gap, max(0.2 * scale, natural)) - 0.2))
        kind = "slopeUp" if grade > 0.03 else "slopeDown" if grade < -0.03 else "level"
        for k in irange(1, n, last=True):
            push(from_ + div(gap * k, n), kind)
        if last and n == 0 and gap > 1e-3:
            push(to, kind)
        if n:
            from_ = to
    for m in marks:
        if not truthy(m.kind):
            stretch(m.s, False)
            from_ = max(from_, places[len(places) - 1].s if len(places) else 0)
            continue
        push(m.s, m.kind, True)
        if together:
            push(m.s, "close", True)
        from_ = m.s
    stretch(length, True)
    # Alternate feet; whoever brings the feet together leads every step with the same one.
    next_ = lead
    def fn(p):
        nonlocal next_
        h = merge(p, foot=next_)
        next_ = 1 - next_
        return h
    holds = [fn(v) for v in places]
    end = js_at(holds, len(holds) - 1)
    if end and end.kind != "close":
        js_push(holds, Obj(s=end.s, kind="close", tread=end.tread, foot=next_))
    return holds

def denseTrack(values):
    """Uniform cubic B-spline over dense samples at `TRACK_RATE`: C2, evaluated in constant time."""
    n = js_length(values)
    def fn(t, *_):
        x = clamp(t * RATE, 0, n - 1)
        i = min(n - 2, math.floor(x))
        u = x - i
        a = js_at(values, max(0, i - 1))
        b = values[i]
        c = js_at(values, i + 1)
        d = js_at(values, min(n - 1, i + 2))
        v = 1 - u
        u2 = u * u
        u3 = u2 * u
        return (v * v * v * a + (3 * u3 - 6 * u2 + 4) * b + (-3 * u3 + 3 * u2 + 3 * u + 1) * c + u3 * d) / 6
    return fn

def smoothTrack(values, seconds):
    """Two passes of a cosine window of half-width `seconds`; ends held."""
    r = max(1, iround(seconds * RATE))
    n = js_length(values)
    from_ = values
    for pass_ in range(2):
        out = Float64Array(n)
        for i in irange(n):
            sum = 0
            weight = 0
            for k in range(-r, r + 1):
                w = 1 + math.cos(PI * k / (r + 1))
                sum += w * js_at(from_, clamp(i + k, 0, n - 1))
                weight += w
            out[i] = div(sum, weight)
        from_ = out
    return from_

def throughKnots(knots, samples):
    """Monotone piecewise cubic through `[{ t, v }]` (Fritsch-Carlson), sampled on the track grid."""
    n = len(knots)
    d = []
    m = [0] * n
    out = Float64Array(samples)
    for i in range(n - 1):
        d.append(div(knots[i + 1].v - knots[i].v, knots[i + 1].t - knots[i].t))
    for i in range(1, n - 1):
        m[i] = 0 if js_at(d, i - 1) * d[i] <= 0 else div(2 * js_at(d, i - 1) * d[i], js_at(d, i - 1) + d[i])
    k = 0
    for j in irange(samples):
        t = div(j, RATE)
        while k < n - 2 and t > knots[k + 1].t:
            k += 1
        h = knots[k + 1].t - knots[k].t
        u = clamp(div(t - knots[k].t, h))
        u2 = u * u
        u3 = u2 * u
        out[j] = (2 * u3 - 3 * u2 + 1) * knots[k].v + (u3 - 2 * u2 + u) * h * m[k] + (-2 * u3 + 3 * u2) * knots[k
            + 1].v + (u3 - u2) * h * m[k + 1]
    return out

def settleShoe(opts, x, z, yaw, side):
    """Shoe set down flat at a place: sole reference under the ankle, with the grade and the cross fall of
    the ground as `tilt` (positive toes down) and `roll`.
    """
    ground, foot, scale = opts.ground, opts.foot, opts.scale
    fx = math.sin(yaw)
    fz = math.cos(yaw)
    def y(d):
        return ground(x + fx * d, z + fz * d)
    mid = y(0)
    pts = []
    for d in [-0.9 * foot.heel, -0.5 * foot.heel, 0, 0.5 * foot.ball, 0.95 * foot.ball, foot.ball + 0.95 * foot.toeTip]:
        h = y(d)
        if abs(h - mid) < 0.025 + 0.6 * abs(d):
            pts.append([d, h])
    # A plane through the parts of the sole that have ground, then raised until none is inside it.
    n = len(pts)
    sx = 0
    sy = 0
    sxx = 0
    sxy = 0
    for d, h, *_ in pts:
        sx += d
        sy += h
        sxx += d * d
        sxy += d * h
    det = n * sxx - sx * sx
    slope = (n * sxy - sx * sy) / det if n > 2 and det > 1e-9 else 0
    base = -math.inf
    for d, h, *_ in pts:
        base = max(base, h - slope * d)
    ls = 0.03 * scale
    cross = div(ground(x + ls * fz, z - ls * fx) - ground(x - ls * fz, z + ls * fx), 2 * ls)
    return Obj(x=x, y=base, z=z, yaw=yaw, tilt=-math.atan(slope), roll=math.atan(cross) if abs(cross) < 0.6 else 0,
        side=side)

def createTerrainGait(opts):
    """Builds a walk over the ground.

    @param {object} spec
    - `leg`: { thigh, shin, hipX, stance, rest, stand, scale }, `rest` the hip height in motion, `stand` at rest;
     , `foot`: { ankle, heel, ball, toeTip } in metres
    - `ground(x, z)`: height of the ground; steps are jumps in it
    - `path(s, out)`: writes { x, z, yaw } at arc length `s`; `length` of the path
    - `seconds`: total time, or null to keep the natural pace; `count`: number of steps on plain ground
    - `pace`: 1 is calm everyday, more is quicker; `together`: both feet on each tread
    - `lead`: foot that moves first, 0 right or 1 left; `lift`: factor on toe clearance
    - `stand`: places { x, z, yaw } of the right and left foot at the start, if not side by side
    - `places`: [{ foot, x, z, yaw }] footholds to use as they are; the body follows between the feet
    - `pauses`: [{ after, seconds }] rests with both feet down after the given foothold index
    """
    leg, foot, ground, path, length, seconds, count, pace, together, lead, lift, pauses, step, stand, places = fields(opts,
        leg=undefined, foot=undefined, ground=undefined, path=undefined, length=undefined, seconds=None, count=None,
        pace=1, together=False, lead=0, lift=1, pauses=[], step=None, stand=None, places=None)
    thigh, shin, hipX, stance, rest, scale = leg.thigh, leg.shin, leg.hipX, leg.stance, leg.rest, leg.scale
    G = TERRAIN_GAIT
    sq = thigh * thigh + shin * shin
    prod = 2 * thigh * shin
    def legFor(flex):
        return math.sqrt(sq + prod * math.cos(flex))
    def flexOf(len_):
        return math.acos(clamp(div(len_ * len_ - sq, prod), -1, 1))
    straight = legFor(KNEE_MIN)
    P = Obj(x=0, z=0, yaw=0)
    size = math.sqrt(scale)
    # The path runs on straight past its ends, so shoes there still find ground.
    def at(s=undefined, out=undefined, *_):
        if out is undefined:
            out = P
        c = clamp(s, 0, length)
        path(c, out)
        if s != c:
            out.x += math.sin(out.yaw) * (s - c)
            out.z += math.cos(out.yaw) * (s - c)
        return out
    def heightAlong(s, *_):
        at(s)
        return ground(P.x, P.z)
    risers = findRisers(heightAlong, length)
    plan = [merge(p) for p in places] if truthy(places) else planFootholds(Obj(heightAlong=heightAlong, length=length,
        risers=risers, foot=foot, scale=scale, step=G.step * scale if nil(step) else step, together=together, lead=lead,
        count=count))

    def settleFoot(s, side):
        """Foot on the ground at path position `s`."""
        at(s)
        lat = (1 if side else -1) * stance
        return settleShoe(Obj(ground=ground, foot=foot, scale=scale), P.x + lat * math.cos(P.yaw),
            P.z - lat * math.sin(P.yaw), P.yaw + (1 if side else -1) * 0.08, side)

    def followFeet():
        """With given places the body keeps to the middle of the feet, turned as they are on average."""
        feet = [holds[i][0] for i in [0, 1]]
        def mid(*_):
            return Obj(x=0.5 * (feet[0].x + feet[1].x), z=0.5 * (feet[0].z + feet[1].z),
                yaw=0.5 * (feet[0].yaw + feet[1].yaw))
        line = [merge(Obj(s=0), mid())]
        for p in plan:
            was = line[len(line) - 1]
            old = feet[p.foot]
            far = math.hypot(p.x - old.x, p.z - old.z)
            turn = rem(p.yaw - old.yaw, 2 * PI)
            if turn > PI:
                turn -= 2 * PI
            elif turn < -PI:
                turn += 2 * PI
            p.place = settleShoe(Obj(ground=ground, foot=foot, scale=scale), p.x, p.z, old.yaw + turn, p.foot)
            feet[p.foot] = p.place
            # Small steps ride at the mean height of the feet and do not bob from one to the other.
            p.level = 0.5 * (feet[0].y + feet[1].y)
            now = mid()
            # Path length stands for effort: a turn on the spot still takes its share.
            p.s = was.s + max(0.05 * scale, math.hypot(now.x - was.x, now.z - was.z), 0.12 * scale * abs(turn))
            p.kind = ("up" if p.place.y > old.y else "down") if abs(p.place.y
                - old.y) > 0.07 * scale else "level" if far > 0.4 * scale else "shuffle"
            line.append(merge(Obj(s=p.s), now))
        return line

    # ── Timing ──
    kindTime = Obj(level=G.level, up=G.up, down=G.down, slopeUp=G.slopeUp, slopeDown=G.slopeDown, close=0.56,
        shuffle=0.52)
    shift = div(0.42 * size, pace)
    holds = [[merge(settleShoe(Obj(ground=ground, foot=foot, scale=scale), stand[i].x, stand[i].z, stand[i].yaw,
        i) if stand else settleFoot(0, i), s=0, strike=-math.inf, off=math.inf, r0=0, slap=1, push=1,
        kind="stand")] for i in [0, 1]]
    given = followFeet() if truthy(places) else None
    def riserNear(s):
        best = 0
        near = math.inf
        for e in risers:
            d = abs(e.s - s)
            if d < near:
                near = d
                best = abs(e.dy)
        return best
    # A slow start, a shorter breath before the first riser and a little slower toward the top.
    def ease(k, *_):
        return (1.15 if k == 0 else 1) * (1.1 if get(js_at(plan, k + 1), "kind") == "up" and plan[k].kind != "up"
            else 1) * (1.06 if plan[k].kind == "up" and js_at(plan, k + 2) and plan[k + 2].kind != "up" else 1)
    steps = []
    clock = shift
    for k, p in enumerate(plan):
        was = get(js_at(plan, k - 1), "kind")
        left = p.kind == "level" and (was == "up" or was == "down")
        climbs = p.kind == "up" or p.kind == "down" or left
        tall = power(clamp(div(riserNear(p.s), 0.165 * scale), 0.8, 1.7), 0.7) if climbs else 1
        T = div((kindTime[was] if left else kindTime[p.kind]) * size * tall * ease(k), pace)
        D = G.double * T
        rest_ = default(get(next((q for q in pauses if q.after == k), undefined), "seconds"), 0)
        clock += 0.8 * T if k == 0 else T
        steps.append(merge(p, k=k, T=T, D=D, hold=D + rest_, pause=rest_, strike=clock))
        clock += rest_
    # The last step and the closing one ease out.
    for back, extra in [[1, 0.16], [2, 0.08]]:
        i = len(steps) - back
        if i > 0:
            for k_2 in irange(i, len(steps)):
                steps[k_2].strike += div(extra * size, pace)
            clock += div(extra * size, pace)
    total = clock + div(0.7 * size, pace)
    if not nil(seconds):
        f = div(seconds, total)
        for st in steps:
            for key in ["T", "D", "hold", "pause", "strike"]:
                st[key] *= f
        total = seconds
    speedUp = div(seconds, clock + div(0.7 * size, pace)) if not nil(seconds) else 1
    first = shift * speedUp
    last = [holds[0][0], holds[1][0]]
    for k_2, st in enumerate(steps):
        place = settleFoot(st.s, st.foot) if nil(st.place) else st.place
        up = st.kind == "up"
        down = st.kind == "down"
        grade = math.tan(-place.tilt)
        # Shoe angle against the ground at contact: the forefoot meets a stair first, the heel plain
        # ground, and less so the steeper it climbs.
        travel = clamp(div(st.s - last[st.foot].s, 0.9 * scale))
        r0 = 0.06 if up else 0.36 if down else 0.02 if st.kind == "close" or st.kind == "shuffle" else -0.28 * travel * clamp(1
            - grade / 0.2 if grade > 0 else 1 - abs(grade) / 0.6)
        last[st.foot].off = js_at(steps, k_2 - 1).strike + js_at(steps, k_2 - 1).hold if k_2 else first
        # A short step needs little push-off; a full stride the whole of it.
        last[st.foot].push = clamp(div(math.hypot(place.x - last[st.foot].x, place.z - last[st.foot].z), 0.45 * scale),
            0.2, 1)
        h = merge(place, push=1, s=st.s, strike=st.strike, off=math.inf, r0=r0, slap=0.75 * st.D if down else 0.6
            * st.D, kind=st.kind, k=k_2)
        holds[st.foot].append(h)
        put(last, st.foot, h)
        st.place = h

    # ── Body tracks ──
    span = given[len(given) - 1].s if truthy(given) else length
    samples = math.ceil(total * RATE) + 1
    start = holds[0][0]
    standY = 0.5 * (holds[0][0].y + holds[1][0].y)
    def support(k):
        return Obj(s=0, y=standY) if k < 0 else Obj(s=steps[k].s, y=steps[k].level if steps[k].kind == "shuffle"
            else steps[k].place.y)
    along = [Obj(t=0, v=0), Obj(t=0.45 * first, v=0.004)]
    grades = []
    lifts = []
    dips = []
    leans = []
    for k_2, st in enumerate(steps):
        a = support(k_2 - 1)
        b = support(k_2)
        gap = b.s - a.s
        up = st.kind == "up"
        down = st.kind == "down"
        next_ = js_at(steps, k_2 + 1)
        single = next_.strike - st.strike - st.hold if next_ else 0.4 * st.T
        dy = b.y - a.y
        stair = abs(dy) > 0.06 * scale
        f = 0.8 if st.kind == "close" else 0.42 if get(next_,
            "kind") == "close" and k_2 == len(steps) - 2 else 0.56 if up else 0.66 if down else 0.56 if st.kind == "slopeDown" else 0.5 if st.kind == "slopeUp" else 0.5
        over = 0.045 * scale if up else 0.02 * scale if down else 0.16 * gap if st.kind == "slopeDown" else 0.2 * gap if st.kind == "slopeUp" else 0.24 * gap
        if gap > 1e-3:
            along.append(Obj(t=st.strike, v=a.s + f * gap))
            if st.pause > 0.3:
                along.extend([Obj(t=st.strike + 0.3 * st.D + 0.08, v=a.s + (f + 0.1) * gap),
                    Obj(t=st.strike + st.hold - 0.6 * st.D, v=a.s + (f + 0.13) * gap)])
            if get(next_, "kind") == "close" and abs(next_.s - st.s) < 1e-6 and k_2 == len(steps) - 2:
                along.append(Obj(t=next_.strike - 0.1 * st.T, v=b.s - 0.004 * scale))
            else:
                along.append(Obj(t=st.strike + st.hold, v=max(a.s + (f + 0.16) * gap, b.s - over)))
        if stair and up:
            lifts.append(Obj({"from": st.strike + st.hold - 0.22 * st.D, "to": st.strike + st.hold + 0.93 * single,
                "dy": dy}))
        elif stair:
            before = js_at(steps, k_2 - 1)
            free = before.strike + before.hold if before else first
            lifts.append(Obj({"from": lerp(free, st.strike, 0.1), "to": st.strike + 1.05 * st.D, "dy": dy}))
            dips.append(Obj({"from": st.strike - 0.1 * st.T, "to": st.strike + st.D + 0.8 * single,
                "by": 0.022 * scale}))
        else:
            def mid(j=undefined):
                return 0.5 * first if j < 0 else steps[j].strike + steps[j].hold + 0.5 * ((steps[j].strike + steps[j].T
                    if nil(got := get(js_at(steps, j + 1), "strike")) else got) - steps[j].strike - steps[j].hold)
            # Uphill the leading leg takes the weight first and then lifts, as on stairs but softer.
            uphill = st.kind == "slopeUp"
            lifts.append(Obj({"from": lerp(mid(k_2 - 1), st.strike, 0.75) if uphill else mid(k_2 - 1), "to": min(total,
                mid(k_2) + 0.42 * single if uphill else mid(k_2)), "dy": dy}))
            if gap > 1e-3:
                dips.append(Obj({"from": mid(k_2 - 1), "to": min(total, mid(k_2)), "by": pelvisExcursion(div(gap,
                    scale)) * scale * (0.35 if get(js_at(steps, k_2 - 1), "kind") == "up" else 1)}))
        grades.append(div(dy, max(0.12 * scale, gap)))
    along.extend([Obj(t=total - div(0.1 * size, pace), v=span), Obj(t=total, v=span)])
    knots = filter_with(sort(along, lambda p, q: p.t - q.t), lambda p, i, all_: i == 0 or p.t - js_at(all_,
        i - 1).t > 0.02)
    for i in range(1, len(knots)):
        knots[i].v = max(knots[i].v, js_at(knots, i - 1).v)
    sTrack = smoothTrack(throughKnots(knots, samples), 0.1 * size)
    hTrack = Float64Array(samples)
    side = Float64Array(samples)
    moving = Float64Array(samples)
    climb = Float64Array(samples)
    slope = Float64Array(samples)
    for j in range(samples):
        t = div(j, RATE)
        y = standY + rest
        for l in lifts:
            y += l.dy * minJerk(clamp((t - l["from"]) / max(0.05, l.to - l["from"])))
        for d in dips:
            u = clamp(div(t - d["from"], d.to - d["from"]))
            y -= d.by * math.sin(PI * u) ** 2
        hTrack[j] = y
        # Support side: -1 on the right foot, 1 on the left, 0 in double support at the ends.
        k_2 = -1
        while k_2 < len(steps) - 1 and t >= steps[k_2 + 1].strike + 0.5 * steps[k_2 + 1].hold:
            k_2 += 1
        lastOne = k_2 == len(steps) - 1
        side[j] = 0 if t < 0.35 * first else 0 if lastOne else (-1 if steps[0].foot
            else 1) if k_2 < 0 else 1 if steps[k_2].foot else -1
        g = -1
        while g < len(steps) - 1 and t >= steps[g + 1].strike - 0.55 * steps[g + 1].T:
            g += 1
        st = steps[max(0, g)]
        climb[j] = 0 if g < 0 or lastOne else 1 if st.kind == "up" else -1 if st.kind == "down" else 0
        slope[j] = 0 if g < 0 or lastOne or js_at(climb, j) else clamp(grades[g], -0.5, 0.5)
        moving[j] = 0 if t < 0.4 * first or t > total - 0.35 else 1
    hSmooth = smoothTrack(hTrack, 0.025)
    sideTrack = denseTrack(smoothTrack(side, div(0.13 * size, pace)))
    moveTrack = denseTrack(smoothTrack(moving, 0.22))
    climbTrack = denseTrack(smoothTrack(climb, 0.24))
    slopeTrack = denseTrack(smoothTrack(slope, 0.24))
    # Place and heading of the body in time, eased once more so corners in the path do not show.
    route = Obj(x=Float64Array(samples), z=Float64Array(samples), yaw=Float64Array(samples))
    spot = Obj(x=0, z=0, yaw=0)
    def lineAt(s, out=undefined, *_):
        k = 0
        while k < len(given) - 2 and s > given[k + 1].s:
            k += 1
        a = given[k]
        b = js_at(given, k + 1)
        u = clamp(div(s - a.s, b.s - a.s))
        out.x = lerp(a.x, b.x, u)
        out.z = lerp(a.z, b.z, u)
        out.yaw = lerp(a.yaw, b.yaw, u)
        return out
    if truthy(given):
        for j in range(samples):
            lineAt(sTrack[j], spot)
            put(route.x, j, spot.x)
            put(route.z, j, spot.z)
            route.yaw[j] = spot.yaw
        for key in keys(route):
            route[key] = denseTrack(smoothTrack(js_at(route, key), 0.1 * size))
    sAt = denseTrack(sTrack)
    hAt = denseTrack(hSmooth)
    drop = None
    def dropAt(*_):
        return 0

    pelvis = Obj(x=0, y=0, z=0, yaw=0, s=0, sway=0, list=0, turn=0, side=0, moving=0, climb=0, slope=0)

    def pelvisAt(t, out=undefined, *_):
        """Pelvis centre on the path, with sway, list and turn in the figure's own axes."""
        if out is undefined:
            out = pelvis
        # Going up a slope the whole body leans from the ankles, so the pelvis runs ahead of the feet.
        out.slope = slopeTrack(t)
        out.s = sAt(t) + 0.14 * scale * max(0, out.slope)
        if truthy(given):
            out.x = route.x(t)
            out.z = route.z(t)
            out.yaw = route.yaw(t)
        else:
            at(out.s, out)
        out.side = sideTrack(t)
        out.moving = moveTrack(t)
        out.climb = climbTrack(t)
        out.slope = slopeTrack(t)
        # Going down, the knees stay a little softer.
        out.y = hAt(t) - dropAt(t) - scale * (0.09 * max(0, -out.slope) + 0.008 * max(0,
            -out.climb)) + (default(leg.stand, rest) - rest) * (1 - out.moving)
        out.sway = (0.02 + 0.016 * abs(out.climb)) * scale * out.side
        out.list = 3 * DEG * out.side * out.moving
        out.turn = 0
        return out

    pv = merge(pelvis)
    hip = [0, 0, 0]
    off = [0, 0]

    def hipAt(i, t, out, *_):
        pelvisAt(t, pv)
        x = (1 if i else -1) * hipX
        lx = pv.sway + x * math.cos(pv.list)
        cs = math.cos(pv.yaw)
        sn = math.sin(pv.yaw)
        out[0] = pv.x + lx * cs
        out[1] = pv.y + x * math.sin(pv.list)
        out[2] = pv.z - lx * sn
        return out

    # ── Feet ──
    def bendFor(r, roll):
        x = r - 0.6
        return 0 if r <= 0 else 0.91 * r - (0 if x <= 0 else div(roll * 0.55 * x * x, x + 0.3))

    def ankleOver(h, r, bend, out):
        """Ankle over a foothold with the shoe turned by `r` against the ground."""
        ankleOffset(r, bend, foot, off)
        c = math.cos(h.tilt)
        s = math.sin(h.tilt)
        fwd = off[0] * c + off[1] * s
        up = off[1] * c - off[0] * s
        out.ax = h.x + math.sin(h.yaw) * fwd
        out.ay = h.y + up
        out.az = h.z + math.cos(h.yaw) * fwd
        return out

    def lateKnee(toOff, push=undefined):
        return KNEE_MIN + 33 * DEG * push * power(clamp(1 - toOff / 0.24), 2.5)
    probe = Obj(ax=0, ay=0, az=0)

    def heelRise(h, len_, roll, *_):
        def dist(r, *_):
            ankleOver(h, r, bendFor(r, roll), probe)
            return math.hypot(probe.ax - hip[0], probe.ay - hip[1], probe.az - hip[2])
        flat = dist(0)
        small = dist(0.05)
        gain = (flat - small) / 0.05
        if gain <= 0.004:
            return 0
        need = div(flat - len_, gain)
        if need <= -0.06:
            return 0
        if need <= 0:
            return softPlus(need, 0.06)
        lo = 0
        hi = MAX_RISE
        for j in range(26):
            m = 0.5 * (lo + hi)
            if dist(m) > len_:
                lo = m
            else:
                hi = m
        return softPlus(hi, 0.06)

    def stanceState():
        return Obj(r=0, bend=0, pitch=0, ax=0, ay=0, az=0, knee=0)

    def stanceAt(i, h, t, out=undefined):
        hipAt(i, t, hip)
        x = div(t - h.strike, h.slap) if is_finite(h.strike) and h.r0 else 1
        slap = h.r0 * (1 - x) ** 2 * (1 + x) if x < 1 else 0
        toOff = h.off - t
        roll = minJerk(clamp(1 - toOff / 0.2))
        strong = 1 if is_finite(h.off) else 0
        # Push-off lifts the heel over the last quarter second; reach may ask for more, never less.
        plan_ = strong * 30 * DEG * h.push * power(clamp((0.26 - toOff) / 0.26), 2.4)
        need = heelRise(h, legFor(lateKnee(toOff, h.push)), roll)
        late = plan_ + softPlus(need - plan_, min(0.05, plan_)) if plan_ > 0 else need
        out.r = slap + max(0, late) * minJerk(clamp(x)) if slap > 0 else slap if slap < 0 else late
        out.bend = bendFor(out.r, roll) * (minJerk(clamp(x * 1.4)) if slap > 0 else 1)
        out.pitch = h.tilt + out.r
        ankleOver(h, out.r, out.bend, out)
        out.knee = flexOf(math.hypot(out.ax - hip[0], out.ay - hip[1], out.az - hip[2]))
        return out

    a0 = stanceState()
    a1 = stanceState()
    b0 = stanceState()
    b1 = stanceState()
    sh = Obj(ax=0, ay=0, az=0, pitch=0, bend=0)
    DIES = 0.45
    def wing(x):
        v = min(1, x / DIES)  # Lets the lift-off velocity die out.
        return DIES * (v - 6 * v ** 3 + 8 * v ** 4 - 3 * v ** 5)
    def fall(v, *_):
        return -wing(1 - v)

    def swingPath(sw, v, tau, out):
        """Ankle and shoe angle of a swing at share `v`, for one trial of its shape."""
        a = sw.a
        b = sw.b
        va = sw.va
        vb = sw.vb
        T = sw.T
        shape = sw.shape
        from_ = sw["from"]
        fw = minJerk(clamp(div(v - shape.wait, 1 - shape.wait - shape.early)))
        vert = minJerk(clamp(v / 0.72)) if shape.up > 0 else minJerk(clamp((v - 0.3)
            / 0.7)) if shape.up < 0 else minJerk(v)
        w0 = wing(v) * T
        w1 = fall(v) * T
        arch = shape.arch * math.sin(PI * power(v, shape.skew)) ** 2
        # Climbing, the bending knee first draws the foot up and a little back from the riser.
        back = shape.back * math.sin(PI * clamp(v / 0.56)) ** 2
        out.ax = lerp(a.ax, b.ax, fw) + va[0] * w0 + vb[0] * w1 - back * sw.fx
        out.az = lerp(a.az, b.az, fw) + va[2] * w0 + vb[2] * w1 - back * sw.fz
        out.ay = lerp(a.ay, b.ay, vert) + va[1] * w0 + vb[1] * w1 + arch
        settle = minJerk(clamp(div(v, shape.level)))
        out.pitch = lerp(a.pitch, b.pitch, settle) + va[3] * T * v * max(0, 1 - v / 0.3) ** 3 - shape.toes * math.sin(PI
            * v) ** 2
        # The toe box stays along the ground while the shoe turns level.
        out.bend = a.bend * clamp((out.pitch - from_.tilt) / max(0.05, a.r))
        return out

    shoePoints = [[-foot.heel, 0], [0.4 * foot.ball, 0], [foot.ball, 0], [foot.ball + foot.toeTip, 1]]
    def fn(e):
        c = merge(at(e.s))
        fx = math.sin(c.yaw)
        fz = math.cos(c.yaw)
        def side(d, *_):
            return ground(c.x + fx * d, c.z + fz * d)
        return Obj(s=e.s, x=c.x, z=c.z, fx=fx, fz=fz, top=max(side(0.02), side(-0.02)))
    edges = [fn(v) for v in risers]
    shoe = Float64Array(12)

    def shoeAt(sw, v):
        """Heel, mid-sole, ball and toe tip of a swing at share `v`, in stage space."""
        swingPath(sw, v, 0, sh)
        yaw = lerp(sw["from"].yaw, sw.to.yaw, minJerk(v))
        fx = math.sin(yaw)
        fz = math.cos(yaw)
        c = math.cos(sh.pitch)
        s = math.sin(sh.pitch)
        for k, item in enumerate(shoePoints):
            d, toe = take(item, 2)
            beyond = foot.toeTip if toe else 0
            along_ = d - beyond
            tp = sh.pitch - sh.bend
            fwd = along_ * c - foot.ankle * s + beyond * math.cos(tp)
            up = -foot.ankle * c - along_ * s - beyond * math.sin(tp)
            shoe[3 * k] = sh.ax + fx * fwd
            shoe[3 * k + 1] = sh.ay + up
            shoe[3 * k + 2] = sh.az + fz * fwd
        return shoe

    def roomUnder(sw, v):
        """Least room between the shoe and the ground at one moment of a swing."""
        shoeAt(sw, v)
        near = 0.014 * min(1, v / 0.4, (1 - v) / 0.4) ** 2
        fx = sw.fx
        fz = sw.fz
        room = math.inf
        for k in range(0, 12, 3):
            # A little room fore and aft too, so nosings are cleared and not grazed.
            g = ground(shoe[k], shoe[k + 2])
            for e in [-near, near]:
                g = max(g, ground(shoe[k] + fx * e, shoe[k + 2] + fz * e))
            room = min(room, shoe[k + 1] - g)
        return room

    def planSwing(i, from_=undefined, to=undefined):
        T = to.strike - from_.off
        h = min(0.01, 0.05 * T)
        a = merge(stanceAt(i, from_, from_.off, a1))
        p = stanceAt(i, from_, from_.off - h, a0)
        b = merge(stanceAt(i, to, to.strike, b0))
        n = stanceAt(i, to, to.strike + h, b1)
        def cap(v, m=undefined, *_):
            return clamp(v, -m, m)
        va = [cap(v, 6 if q == 3 else 0.7 if q == 1 else 1.4) for q, v in enumerate([div(a.ax - p.ax, h),
            div(a.ay - p.ay, h), div(a.az - p.az, h), div(a.pitch - p.pitch, h)])]
        vb = [cap(v, 0.5) for v in [div(n.ax - b.ax, h), div(n.ay - b.ay, h), div(n.az - b.az, h)]]
        dy = to.y - from_.y
        stair = any(e.s > from_.s + 1e-3 and e.s < to.s + 1e-3 for e in risers)
        if stair and dy > 0:
            for q in [0, 2]:
                va[q] = cap(va[q], 0.5)
        shape = Obj(up=(got if truthy(got := sign(dy)) else 0) if stair else 0, wait=0, early=0, arch=0, back=0,
            toes=0.14 if stair and dy > 0 else 0.05, skew=(0.62 if dy > 0 else 0.72) if stair else 0.85,
            level=0.45 if stair and dy > 0 else 0.62)
        reach = got_2 if truthy(got_2 := math.hypot(to.x - from_.x, to.z - from_.z)) else 1
        sw = Obj({"i": i, "from": from_, "to": to, "a": a, "b": b, "va": va, "vb": vb, "T": T, "shape": shape,
            "fx": (to.x - from_.x) / reach, "fz": (to.z - from_.z) / reach, "edges": [e for e in edges if e.s > from_.s
            and e.s < to.s + 1e-3]})
        want = (G.nosing if stair else 0.62 * G.clearance) * scale * lift
        N = 28
        was = Float64Array(4 * 2 * js_length(sw.edges))
        def fits(*_):
            lack = 0
            for k in range(1, N):
                v = div(k, N)
                open = min(1, v / 0.16, (1 - v) / 0.14)
                lack = max(lack, want * open * open - 0.002 * scale - roomUnder(sw, v))
                # Every part of the shoe passes over each edge with some room.
                for q, e in pairs(sw.edges):
                    for p in range(4):
                        d = (shoe[3 * p] - e.x) * e.fx + (shoe[3 * p + 2] - e.z) * e.fz
                        y = shoe[3 * p + 1]
                        o = 8 * q + 2 * p
                        if k > 1 and was[o] * d < 0:
                            lack = max(lack, 0.021 * scale * lift - (lerp(was[o + 1], y, div(was[o],
                                was[o] - d)) - e.top))
                        was[o] = d
                        was[o + 1] = y
            return lack
        # Tilt of the shank behind the knee; past some 60 deg a climbing step looks like a kick.
        def kick():
            worst = 0
            for k in range(1, 8):
                v = 0.07 * k
                swingPath(sw, v, 0, sh)
                hipAt(i, from_.off + v * T, hip)
                fx = (hip[0] - sh.ax) * math.sin(from_.yaw) + (hip[2] - sh.az) * math.cos(from_.yaw)
                up = hip[1] - sh.ay
                len_ = min(math.hypot(fx, up), straight)
                at_ = math.acos(clamp(div(shin * shin + len_ * len_ - thigh * thigh, 2 * shin * len_), -1, 1))
                worst = max(worst, math.atan2(fx, up) + at_)
            return worst
        best = None
        for skew in [0.62, 0.75, 0.9] if shape.up > 0 else [shape.skew]:
            for wait in [0, 0.08, 0.16, 0.24] if shape.up > 0 else [0]:
                for early in [0, 0.1, 0.2] if shape.up else [0]:
                    for back in [0, 0.03 * scale, 0.06 * scale] if shape.up > 0 else [0]:
                        assign(shape, Obj(skew=skew, wait=wait, early=early, back=back))
                        lo = 0
                        hi = 0.45 * scale
                        shape.arch = hi
                        if fits() > 0.002 * scale:
                            c = 10 + fits()
                            if not best or c < best.cost:
                                best = Obj(cost=c, skew=skew, wait=wait, early=early, back=back, arch=hi)
                            continue
                        for k in range(14):
                            shape.arch = (lo + hi) / 2
                            if fits() > 1e-4:
                                lo = shape.arch
                            else:
                                hi = shape.arch
                        cost = hi + 0.25 * (wait + early) * scale + 0.3 * back + (0.5 * scale * max(0,
                            kick() - 52 * DEG) if shape.up > 0 else 0)
                        if not best or cost < best.cost:
                            best = Obj(cost=cost, skew=skew, wait=wait, early=early, back=back, arch=hi)
        assign(shape, Obj(skew=best.skew, wait=best.wait, early=best.early, back=best.back, arch=max(best.arch,
            0.02 * scale if shape.up else 0.012 * scale)))
        sw.room = -fits()
        sw.kick = kick() / DEG
        return sw

    swings = [Map(), Map()]

    def footAt(i, t, out=None, *_):
        """Shoe at time `t`: `anklePos`, `pitch` and `toeBend` for the figure, `pos` the sole reference.
        `planted` while the sole or the forefoot is down.
        """
        res = out or Obj(pos=[0, 0, 0], anklePos=[0, 0, 0], yaw=0, pitch=0, toeBend=0, roll=0, rocker=2, planted=True)
        list_ = holds[i]
        k = 0
        while k < len(list_) - 1 and t >= list_[k + 1].strike:
            k += 1
        h = list_[k]
        if t <= h.off or k == len(list_) - 1:
            st = stanceAt(i, h, t, a0)
            put(res.pos, 0, h.x)
            put(res.pos, 1, h.y)
            put(res.pos, 2, h.z)
            res.anklePos[0] = st.ax
            res.anklePos[1] = st.ay
            res.anklePos[2] = st.az
            res.yaw = h.yaw
            res.pitch = st.pitch
            res.toeBend = st.bend
            res.roll = h.roll * (1 - minJerk(clamp(abs(st.r) / 0.4)))
            res.rocker = 1 if st.r < -1e-3 else 2 if st.r < 1e-3 else 4 if st.r - st.bend > 0.09 * st.r + 0.02 else 3
            res.planted = True
            return res
        to = js_at(list_, k + 1)
        sw = swings[i].get(k)
        v = clamp(div(t - h.off, to.strike - h.off))
        swingPath(sw, v, t - h.off, sh)
        ankleOffset(0, 0, foot, off)
        res.anklePos[0] = sh.ax
        res.anklePos[1] = sh.ay
        res.anklePos[2] = sh.az
        put(res.pos, 0, sh.ax)
        put(res.pos, 1, sh.ay - foot.ankle)
        put(res.pos, 2, sh.az)
        res.yaw = lerp(h.yaw, to.yaw, minJerk(v))
        res.pitch = sh.pitch
        res.toeBend = sh.bend
        res.roll = to.roll * minJerk(clamp((v - 0.6) / 0.4))
        res.rocker = 0
        res.planted = False
        return res

    def planSwings():
        nonlocal swings
        def fn(list_, i):
            m = Map()
            for k in range(len(list_) - 1):
                m.set(k, planSwing(i, list_[k], list_[k + 1]))
            return m
        swings = map_with(holds, fn)

    def settle(*_):
        """Lowers the pelvis, smoothly and only where a leg would have to be straighter than it can be."""
        nonlocal drop, dropAt
        pose = footAt(0, 0)
        win = iround(0.14 * RATE)
        worst = 0
        for pass_ in range(6):
            planSwings()
            need = Float64Array(samples)
            worst = 0
            for j in range(0, samples, 2):
                for i in range(2):
                    footAt(i, div(j, RATE), pose)
                    hipAt(i, div(j, RATE), hip)
                    dx = pose.anklePos[0] - hip[0]
                    dz = pose.anklePos[2] - hip[2]
                    lack = hip[1] - pose.anklePos[1] - math.sqrt(max(0, straight * straight - dx * dx - dz * dz))
                    if lack > 0:
                        need[j] = max(need[j], lack)
                        if j + 1 < samples:
                            need[j + 1] = need[j]
                        worst = max(worst, lack)
            if worst < 2e-4:
                break
            def fn(_, j):
                m = 0
                for q in range(-win, win + 1):
                    m = max(m, js_at(need, clamp(j + q, 0, samples - 1)))
                return m
            peaks = Float64Array(map_with(need, fn))
            soft = smoothTrack(peaks, 0.07)
            drop = Float64Array([(js_at(drop, j) if drop else 0) + 1.03 * v for j, v in enumerate(soft)])
            dropAt = denseTrack(drop)
        return worst

    lack = settle()

    return Obj(duration=total, steps=steps, holds=holds, risers=risers, lack=lack, pelvisAt=pelvisAt, footAt=footAt,
        hipAt=hipAt, first=first, swings=lambda *_: swings, 
# Deepest extra lowering of the pelvis that reach asked for, in metres.
lowered=max(drop, default=-math.inf) if drop else 0, start=start)

