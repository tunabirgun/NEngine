# SPDX-License-Identifier: MIT
# Translated from src/library/cleat_hitch.js. Do not edit.
import math
from ..js import Obj, at as js_at, default, div, from_end, length as js_length, nil, reverse, undefined
from ..core import three as T
from ..core.math import glide, lerp
from .seating.forms import sweep
from .mooring_line import sweepMooringLine

# Local origin on the axis of the horn bar. Millimetres in the fair curves
# below keep the 18 mm line and its two levels of crossings easy to compare.
radius = 0.009
stations = 6
letGo = 7.36

def point(x, y=undefined, z=undefined, *_):
    return T.Vector3(x, y, z).multiplyScalar(0.001)

def fitting(K, cleat, height):
    paint = K.mat("#204255", 0.55, 0.23)
    iron = K.mat("#47565e", 0.39, 0.64)
    steel = K.mat("#98a7ad", 0.29, 0.68)
    rim = K.mat("#24333a", 0.63, 0.43)
    def box(m=undefined, y=undefined, w=undefined, h=undefined, d=undefined, *_):
        return K.roundedBox(cleat, m, 0, y, 0, w, h, d, Obj(radius=0.006))
    box(paint, -height + 0.012, 0.286, 0.024, 0.216).name = "deckFlange"
    K.cylOn(cleat, paint, 0, -height + 0.023, 0, 0.083, height - 0.143, 32, 0.069)
    K.cylOn(cleat, paint, 0, -0.153, 0, 0.072, 0.034, 32, 0.092)
    box(paint, -0.106, 0.32, 0.03, 0.16).name = "capPlate"
    box(iron, -0.084, 0.278, 0.018, 0.105).name = "cleatFoot"
    for s in [-1, 1]:
        for z in [-1, 1]:
            K.cylOn(cleat, iron, s * 0.111, -height + 0.024, z * 0.078, 0.013, 0.013, 6)
            K.cylOn(cleat, rim, s * 0.114, -0.075, z * 0.03, 0.010, 0.002, 16)
            K.cylOn(cleat, steel, s * 0.114, -0.073, z * 0.03, 0.007, 0.005, 6)
        K.cylOn(cleat, iron, s * 0.06, -0.075, 0, 0.019, 0.075, 32).name = "cleatPost"
    half = [[0.076, 0, 0], [0.098, 0.001, 0], [0.126, 0.005, 0], [0.174, 0.017, 0]]
    sweep(K, cleat, iron, [*reverse([[-x, y, 0] for x, y, *_ in half]), *half], Obj(r=lambda u=undefined,
        *_: 0.02 - 0.005 * glide(0.22, 0.5, abs(u - 0.5)), cap=0.014, segments=32)).name = "cleatHorns"

# Uniform cubic B-spline. A bend stays inside its supports, with continuous
# curvature even where the moving part meets the seated turns.
def fair(controls):
    path = []
    for i in range(len(controls) - 1):
        b = controls[i]
        c = js_at(controls, i + 1)
        a = js_at(controls, i - 1) or b.clone().lerp(c, -1)
        d = js_at(controls, i + 2) or c.clone().lerp(b, -1)
        for j in range(stations):
            t = div(j, stations)
            u = 1 - t
            path.append(T.Vector3().addScaledVector(a, u ** 3 / 6).addScaledVector(b,
                (4 - 6 * t * t + 3 * t ** 3) / 6).addScaledVector(c, (4 - 6 * u * u + 3 * u ** 3)
                / 6).addScaledVector(d, t ** 3 / 6))
    path.append(from_end(controls, -1))
    return path

# Straight part across the knuckles. As a turn runs home this shortens
# to the tangent at the post. The hand leaves before the rope can slide in.
def palm(c, at, axis, span=78):
    index = (len(c) + 2) * stations
    for i in range(-2, 2 + 1):
        c.append(at.clone().addScaledVector(axis, 0.0005 * span * i))
    return index

def turn(c, side=undefined, hand=undefined, angle=undefined, seat=undefined, sag=undefined, twist=1):
    free = 1 - seat
    width = (31 - (hand.z * 1000 + 31) * free) * twist
    axis = T.Vector3(side * math.cos(angle * free), math.sin(angle * free), 0)
    entry = point(side * 50, -34, -31).lerp(hand, free)
    index = palm(c, entry, axis, 18 + 60 * free)
    edge = from_end(c, -1)
    r = (27 if side < 0 else 31) + (20 if side < 0 else 24 * twist) * free
    for i in range(1, 8 + 1):
        a = i * math.pi / 8
        u = (1 - math.cos(a)) / 2
        run = r * math.sin(a)
        c.append(edge.clone().add(point(axis.x * run, axis.y * run * (1 - u) - sag * free * u, 2 * width * u)))
    return index

# A hanging span between supports at different heights. Solve the offset
# of the catenary from the endpoint rise. Tension is horizontal force
# per unit weight, in metres.
def span(a, b=undefined, tension=undefined):
    length = math.hypot(b.x - a.x, b.z - a.z)
    run = div(length, tension)
    offset = math.asinh(div(b.y - a.y, 2 * tension * math.sinh(run / 2))) - run / 2
    def fn(u, *_):
        p = a.clone().lerp(b, u)
        p.y = a.y + tension * (math.cosh(offset + u * run) - math.cosh(offset))
        return p
    return fn

# Ease the last two centimetres of lift as the line meets the bar.
def liftAbove(mm):
    if mm <= -20:
        return 0
    return mm if mm >= 20 else (mm + 20) ** 2 / 80

def lineAt(t, draw=undefined, haul=undefined):
    if draw is undefined:
        draw = 0
    if haul is undefined:
        haul = 0
    base = glide(0.12, 1.96, t)
    reach = glide(0.18, 2.13, t)
    drop = glide(1.72, 2.97, t)
    seat = glide(2.98, 4.4, t)
    carry = glide(3.04, 4.97, t)
    lower = glide(4.78, 5.96, t)
    lock = glide(5.98, 7.18, t)
    pull = glide(6.51, 7.16, t)
    take = glide(4.13, 5.04, t)
    release = glide(letGo, 8, t)
    c = [point(1680, 15, 532), point(865, -56, 299), point(270, -61, 126), point(20, -61, 53), point(-60, -61, 29)]
    for i in range(1, 12 + 1):
        a = i * math.pi / 12
        c.append(point(-60 - 29 * math.sin(a), -61, 29 * math.cos(a)))
    c.append(point(0, -61, -29))
    for i in range(10 + 1):
        a = i * math.pi / 10
        r = lerp(29 + 15 * math.sin(a) + 5 * math.sin(a / 2), 29, base)
        c.append(point(60 + r * math.sin(a), -61 + (1 - base) * i, -r * math.cos(a)))
    c.append(point(32, -55 + 10 * (1 - base), 33 + 4 * (1 - base)))

    right = point(-165 - 52 * reach - draw * 1000, 149 + 50 * reach - 211 * drop, -66 - 19 * reach)
    gather = glide(2.69, 3.98, t)
    left = point(118 + 36 * gather + 65 * carry, 220 - 32 * reach + 25 * gather - 20 * carry - 207 * lower,
        25 - 120 * carry)
    roll = -0.34 - 0.03 * carry + 0.16 * glide(4.57, 5.65, t)
    lift = liftAbove(right.y * 1000 - 42)
    c.extend([point(21, -26, 35), point(26, 1 + 0.12 * lift, 34), point(30, 21 + 0.22 * lift, 29), point(17,
        30 + 0.27 * lift, 22), point(-13, 30 + 0.36 * lift, 4), point(-43, 30 + 0.45 * lift, -14)])
    dip = -0.24 * drop
    # After the fingers clear, the unsupported crown falls below the
    # wrist. Take the weight back onto the horn as the opening narrows.
    fall = glide(2.93, 3.23, t) - glide(3.26, 3.87, t)
    lowerRight = right.clone().add(point(0, -43 * fall, 0))
    entry = lowerRight.clone().add(point(78 * math.cos(dip), -78 * math.sin(dip), 0))
    crown = from_end(c, -1)
    c.extend([crown.clone().lerp(entry, 0.22).add(point(0, -3, -7)).lerp(point(-49, 21, -28), seat),
        crown.clone().lerp(entry, 0.53).add(point(0, -7, -10)).lerp(point(-37, 2, -34), seat), crown.clone().lerp(entry,
        0.8).add(point(0, -5, -5)).lerp(point(-21, -22, -32), seat)])
    first = turn(c, -1, lowerRight, dip, seat, 58 + 12 * drop)

    # Only the strand between the two hands passes above the bar. It comes
    # to rest against the first turn as the second hand lowers.
    spill = glide(5.91, 6.21, t) - glide(6.24, 6.68, t)
    lowerLeft = left.clone().add(point(0, -44 * spill, 0))
    approach = lowerLeft.clone().add(point(-78 * math.cos(roll), -78 * math.sin(roll), 0))
    loose = span(from_end(c, -1), approach, 0.29)
    c.extend([loose(0.1).lerp(point(-45, -27, 34), seat), loose(0.2).lerp(point(-42, 8, 34), seat),
        loose(0.3).lerp(point(-38, 32, 31), seat)])
    across = span(from_end(c, -1), approach, 0.34)
    lay = glide(4.44, 5.12, t)
    c.extend([across(div(1, 7)).lerp(point(-25, 48, 17), lay), across(div(2, 7)).lerp(point(0, 48.8, 0), lay),
        across(div(3, 7)).lerp(point(25, 48, -17), lay), across(div(4, 7)).lerp(point(39, 32, -31), lay)])
    under = span(from_end(c, -1), approach, 0.32)
    c.extend([under(div(1, 3)).lerp(point(37, 2, -34), lock), under(div(2, 3)).lerp(point(21, -22, -32), lock)])
    second = turn(c, 1, lowerLeft, roll, lock, 110 - 55 * carry + 16 * lower, carry)

    # The running end drapes over the bar below the crossing. Lift it from
    # the near side, pull back to lock, then let it fall clear of the hand.
    edge = from_end(c, -1)
    guide = point(64, 3 + 0.72 * liftAbove(edge.y * 1000 - 18), 34)
    c.extend([edge.clone().lerp(guide, 0.34).lerp(point(52, -29, 34), lock), edge.clone().lerp(guide,
        0.72).lerp(point(51, -11, 38), lock)])
    c.extend([guide, point(56, 24 + 0.36 * liftAbove(1000 * guide.y - 24), 26), point(42, 30, 13), point(13, 30, -5),
        point(-17, 30, -23)])
    drawBack = glide(5.56, 7.17, t)
    tail = point(-100 - 37 * take - 90 * drawBack - 100 * pull - haul * 1000 + 120 * release,
        -50 + 115 * take + 14 * pull - 145 * release, -129 - 22 * take - 12 * pull)
    axis = T.Vector3(-0.65 - 0.35 * take + 0.46 * release, -0.8 + 0.97 * take - 1.04 * release,
        -0.11 - 0.16 * take).normalize()
    start = tail.clone().addScaledVector(axis, -0.078)
    c.append(point(-39, 27 + 5 * take - 4 * release, -52))
    running = span(from_end(c, -1), start, 0.31 + 0.31 * pull)
    c.extend([running(div(1, 3)), running(div(2, 3))])
    end = palm(c, tail, axis)
    last = from_end(c, -1)
    c.extend([last.clone().addScaledVector(axis, 0.052).add(point(0, -9, 0)), last.clone().addScaledVector(axis,
        0.071).add(point(0, -89, 0)), last.clone().addScaledVector(axis, 0.071).add(point(0, -158, 0))])
    return Obj(path=fair(c), first=first, second=second, end=end, roll=roll, dip=dip, right=right, left=left,
        release=release)

def mark(frame=undefined, key=undefined, *_):
    length = 0
    j = 1
    while j <= frame[key]:
        length += frame.path[j].distanceTo(js_at(frame.path, j - 1))
        j += 1
    return length

# Hold the same strand through the draw and the final pull. Solve against
# the swept chords (also the texture coordinate), independently on every seek.
startMark = mark(lineAt(0), "first")
lockMark = mark(lineAt(7.22), "end")

def hold(frame, key=undefined, target=undefined, sample=undefined):
    offset = 0
    slope = 1
    error = target - mark(frame, key)
    i = 0
    while i < 5 and abs(error) > 1e-7:
        step = div(error, slope)
        offset += step
        frame = sample(offset)
        next_ = target - mark(frame, key)
        slope = div(error - next_, step)
        error = next_
        i += 1
    return frame

def draw(t=undefined, *_):
    return hold(lineAt(t), "first", startMark, lambda d: lineAt(t, d))
released = lineAt(2.98).right.x - draw(2.98).right.x

def hitchPath(t):
    if t < 2.98:
        return draw(t)
    frame = lineAt(t, released)
    if t <= 6.7 or t >= 7.18:
        return frame
    target = lerp(mark(frame, "end"), lockMark, glide(6.7, 6.9, t))
    return hold(frame, "end", target, lambda d: lineAt(t, released, d))

def createCleatHitch(K, root, height, reach):
    """Raised two-post fitting and a single swept boat line in the same local frame."""
    cleat = K.anchor(root, "boatCleat", 0, height, reach)
    fitting(K, cleat, height)
    initial = hitchPath(0)
    fall = 22
    bend = 12
    turn = 24
    run = 48
    count = js_length(initial.path) - 1 + fall + bend + turn + 2 * run
    points = [K.V() for _ in range(count + 1)]
    tube = sweepMooringLine(K, cleat, radius, points)
    line = tube.mesh
    line.name = "boatLine"
    line.material.map.repeat.x = 2.6
    anchors = Obj(first=initial.first, second=initial.second, tail=initial.end, radius=radius, points=points,
        lead=points[0], end=from_end(points, -1))
    lineLength = 4.65 + height
    def fn(_, i):
        a = math.pi * i / run
        return -math.sin(2 * a) * math.sin(a)
    wave = [fn(undefined, i) for i in range(run + 1)]

    def foldLength(width, depth):
        length = 0
        for i in range(1, run + 1):
            length += math.hypot(width / run, depth * (wave[i] - js_at(wave, i - 1)))
        return length

    relaxed = foldLength(1, 0.16)

    def fill(opts=undefined, fixedWidth=undefined, *_):
        path = opts.path
        # Pay spare line out along the deck, maintaining the same total length.
        tip = from_end(path, -1)
        floor = radius - height
        n = 0
        length = 0

        def append(p):
            nonlocal length, n
            if n:
                length += js_at(points, n - 1).distanceTo(p)
            points[(n := n + 1) - 1].copy(p)

        for p in path:
            append(p)
        # Gravity straightens the hanging part into a fixed touchdown. A
        # round flake takes up the balance without dragging the tip backwards.
        foot = K.V(-0.344, floor + 0.092, -0.137)
        for i in range(1, fall + 1):
            u = div(i, fall)
            p = tip.clone().lerp(foot, u * u * (3 - 2 * u))
            p.y = lerp(tip.y, foot.y, u)
            append(p)
        for i in range(1, bend + 1):
            a = i * math.pi / (2 * bend)
            append(K.V(foot.x - 0.092 * (1 - math.cos(a)), floor + 0.092 * (1 - math.sin(a)), foot.z))
        deck = js_at(points, n - 1)
        loopRadius = 0.094
        endX = -0.51
        arc = 2 * loopRadius * turn * math.sin(math.pi / (2 * turn))
        # After the final pull friction holds the outside bend. The falling
        # line feeds a deeper S at the foot of the hanging part.
        available = lineLength - length - arc + deck.x - endX
        out = default(fixedWidth, div(available, 1 + relaxed))
        depth = 0.16 * out
        if not nil(fixedWidth):
            low = depth
            high = 0.24
            for i in range(26):
                depth = (low + high) / 2
                if foldLength(out, depth) < available - out:
                    low = depth
                else:
                    high = depth
        for i in range(1, run + 1):
            append(K.V(deck.x - out * i / run, floor, deck.z + depth * wave[i]))
        for i in range(1, turn + 1):
            a = i * math.pi / turn
            append(K.V(deck.x - out - loopRadius * math.sin(a), floor, deck.z + loopRadius * (1 - math.cos(a))))
        back = js_at(points, n - 1)
        for i in range(1, run + 1):
            append(K.V(lerp(back.x, endX, div(i, run)), floor, back.z))
        return out

    restingWidth = fill(hitchPath(letGo))

    def update(frame=undefined, *_):
        fill(frame, restingWidth if frame.release else undefined)
        tube.update()

    update(initial)
    return Obj(cleat=cleat, line=line, anchors=anchors, update=update)

