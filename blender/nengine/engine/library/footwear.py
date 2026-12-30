# SPDX-License-Identifier: MIT
# Translated from src/library/footwear.js. Do not edit.
"""Shoes and boots built on a last.

One description of the foot (outline, heel height, toe spring) carries the sole, the heel, the upper with its opening
and lining, and the details that make a kind: laces and eyestays, straps, elastic, toe caps, welts, foxing. Every part
is a closed surface in metres. A shoe stands on y = 0 with its heel at z = 0 and its toe towards +z.

  createFootwear(K, parent, { kind: 'derby', color: '#5A3420', side: 'right', length: 0.29, x, y, z, yaw })
  createFootwearPair(K, parent, { kind: 'loafer', color: '#2B2322' })
  FOOTWEAR_KINDS   the kinds and their measures

`wearFootwear()` in `nengine/characters` puts the same shoes on a figure.
"""
import math
from ..js import (Map, Obj, RangeError, at as js_at, default, div, entries, fields, filter_with, flat, fold,
    freeze_data, from_end, from_entries, irange, join, keys, length as js_length, map_with, merge, nil, omit, power,
    push, rem, reverse, slice_of, take, text, truthy, undefined, whole)
from ..core import three as T
from ..core.math import clamp, lerp, pi as PI
from ..validation.spatial_tags import tagProp

sin = math.sin
cos = math.cos
hypot = math.hypot
max_ = max
min_ = min
sqrt = math.sqrt

# Length of the last on which all measures below are taken; other sizes are scaled from it.
LAST_LENGTH = 0.29
L = LAST_LENGTH
# Places round the shoe are counted in steps from the toe (0) over the outer side to the heel (36) and back.
ROUND = 72
ROWS = 15
SHAFT_ROWS = 14

def ease(a, b=undefined, x=undefined):
    t = clamp(div(x - a, b - a), 0, 1)
    return t * t * (3 - 2 * t)

def mix3(a, b, t):
    return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]

def apart(a, b=undefined, *_):
    return hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

def curve(points, *_):
    """Smooth curve through [x, y] points."""
    def slope(i, *_):
        a = js_at(points, max_(0, i - 1))
        b = js_at(points, min_(len(points) - 1, i + 1))
        return div(b[1] - a[1], b[0] - a[0])
    slopes = [slope(i) for i, _ in enumerate(points)]
    def fn(x, *_):
        i = 1
        while i < len(points) - 1 and x > points[i][0]:
            i += 1
        b, c = js_at(points, i - 1), points[i]
        h = c[0] - b[0]
        t = clamp(div(x - b[0], h), 0, 1)
        t2, t3 = t * t, t * t * t
        return b[1] * (2 * t3 - 3 * t2 + 1) + js_at(slopes, i - 1) * h * (t3 - 2 * t2 + t) + c[1] * (3 * t2 - 2
            * t3) + slopes[i] * h * (t3 - t2)
    return fn

# Half widths of the last on the outer and the inner side, and how far its middle line swings out, as shares of the length
OUTER = curve([[0, 0.100], [0.10, 0.106], [0.18, 0.112], [0.35, 0.102], [0.50, 0.122], [0.66, 0.166], [0.76, 0.168],
    [0.88, 0.156], [1, 0.138]])
INNER = curve([[0, 0.098], [0.10, 0.102], [0.18, 0.106], [0.35, 0.082], [0.50, 0.090], [0.66, 0.146], [0.76, 0.158],
    [0.88, 0.152], [1, 0.134]])
SWING = curve([[0, 0], [0.3, 0.004], [0.55, 0.022], [0.75, 0.022], [1, -0.012]])

LOW = freeze_data(Obj(heel=0.026, spring=0.010, sole=0.006, welt=0.004, toe=1, width=1, box=0.032, throat=[0.50, 0.074],
    back=[0.030, 0.062], side=0.050, open=0.036, gloss=0.34))

def kind(o):
    return freeze_data(merge(LOW, o))

# Measures of each kind at `LAST_LENGTH`. `throat` and `back`: [place along the length, height] of the top line in front
# and behind, `side` its height at the ankle, `box` the height of the toe; `toe` below 1 is pointed, above 1 square;
# `shaft`: [height, half width, half depth]; `slim`: size of the heel's foot against its top.
FOOTWEAR_KINDS = freeze_data(Obj(oxford=kind(Obj(laces=5, cap=0.80, toe=0.92)), derby=kind(Obj(laces=4, box=0.035,
    sole=0.008, welt=0.006, throat=[0.52, 0.078])), loafer=kind(Obj(throat=[0.62, 0.060], side=0.044, strap="penny",
    heel=0.020)), monk=kind(Obj(strap="buckle", cap=0.80, throat=[0.50, 0.080])), workBoot=kind(Obj(shaft=[0.150, 0.047,
    0.056], laces=8, cap=0.78, box=0.044, sole=0.012, welt=0.007, heel=0.034, width=1.06, toe=1.15, gloss=0.62,
    lug=True)), chelsea=kind(Obj(shaft=[0.125, 0.043, 0.054], elastic=True, tab=True, box=0.034, heel=0.030)),
    longBoot=kind(Obj(shaft=[0.330, 0.046, 0.058], calf=0.012, heel=0.055, sole=0.005, box=0.029, toe=0.86, width=0.90,
    tab=True, zip=True)), pump=kind(Obj(heel=0.075, slim=0.32, sole=0.0035, welt=0.001, toe=0.66, width=0.86, box=0.024,
    throat=[0.70, 0.036], side=0.030, back=[0.024, 0.052], open=0.033, gloss=0.24)), strapShoe=kind(Obj(heel=0.045,
    slim=0.62, sole=0.0045, welt=0.0015, toe=0.90, width=0.88, box=0.027, throat=[0.66, 0.040], side=0.034,
    instepStrap=True, gloss=0.28)), sneaker=kind(Obj(heel=0, sole=0.026, welt=0.004, spring=0.012, box=0.040, laces=6,
    rubber=True, toe=1.08, width=1.04, throat=[0.52, 0.082], back=[0.026, 0.070], side=0.056, gloss=0.85)),
    slipper=kind(Obj(heel=0.006, sole=0.006, welt=0.002, box=0.036, throat=[0.60, 0.066], back=[0.036, 0.030],
    side=0.034, open=0.038, toe=1.05, gloss=0.8))))

def footwearKind(name):
    k = js_at(FOOTWEAR_KINDS, name)
    if not k:
        raise RangeError(f"footwear: unknown kind '{text(name)}'; known are {join(keys(FOOTWEAR_KINDS), ", ")}")
    return k

# ── Surfaces ────────────────────────────────────────────────────────────────
def loft(rings, opts=undefined, *_):
    """Rings of equal length joined to a surface; `first` and `last` close the ends with a cap."""
    first, last = fields(opts, first=False, last=False)
    n = js_length(rings[0])
    points = flat(rings)
    uvs = flat([[[div(i, n), div(j, len(rings) - 1)] for i, _ in enumerate(r)] for j, r in enumerate(rings)])
    faces = []
    j = 0
    while j + 1 < len(rings):
        for i in irange(n):
            a, b = j * n + i, j * n + rem(i + 1, n)
            faces.extend([[a, b, b + n], [a, b + n, a + n]])
        j += 1
    def cap(j, flip=undefined, *_):
        middle = len(points)
        push(points, [div(fold(rings[j], lambda s, p: s + p[q], 0), n) for q in [0, 1, 2]])
        push(uvs, [0.5, 0.5])
        for i in irange(n):
            a, b = j * n + i, j * n + rem(i + 1, n)
            faces.append([middle, b, a] if flip else [middle, a, b])
    if first:
        cap(0, True)
    if last:
        cap(len(rings) - 1, False)
    return Obj(points=points, uvs=uvs, faces=faces)

def cord(path, radius, sides=6):
    """Round cord along a smooth line through `path`, closed at both ends."""
    line = T.CatmullRomCurve3([T.Vector3(*p) for p in path], False, "centripetal")
    steps = max_(4, (len(path) - 1) * 4)
    src = line.computeFrenetFrames(steps, False)
    normals, binormals = src.normals, src.binormals
    def fn(_, j):
        p = line.getPointAt(div(j, steps))
        def fn(_unused, i):
            a = div(2 * PI * i, sides)
            return [p[q] + radius * (cos(a) * normals[j][q] + sin(a) * binormals[j][q]) for q in ["x", "y", "z"]]
        return [fn(undefined, i) for i in irange(sides)]
    rings = [fn(undefined, i) for i in irange(steps + 1)]
    return loft(rings, Obj(first=True, last=True))

def ball(centre, radius, *_):
    def fn(v):
        def fn_2(_, i):
            a = 2 * PI * i / 10
            return [centre[0] + radius * sin(v) * cos(a), centre[1] + radius * cos(v),
                centre[2] + radius * sin(v) * sin(a)]
        return [fn_2(undefined, i) for i in range(10)]
    rings = [fn(v) for v in [0.35, 0.8, 1.2, 1.57, 1.94, 2.34, 2.79]]
    return loft(rings, Obj(first=True, last=True))

def plate(outside, inside, *_):
    """Two equal sheets of points, `outside` and `inside`, closed along their edges."""
    rows, columns = len(outside), js_length(outside[0])
    points = [*flat(outside), *flat(inside)]
    uvs = [[div(rem(i, columns), columns), div(floorDiv(rem(i, rows * columns), columns), rows)] for i,
        _ in enumerate(points)]
    faces = []
    half = rows * columns
    def quad(a=undefined, b=undefined, c=undefined, d=undefined, *_):
        return push(faces, [a, b, c], [a, c, d])
    j = 0
    while j + 1 < rows:
        i = 0
        while i + 1 < columns:
            a = j * columns + i
            quad(a, a + 1, a + columns + 1, a + columns)
            quad(half + a, half + a + columns, half + a + columns + 1, half + a + 1)
            i += 1
        left, right = j * columns, j * columns + columns - 1
        quad(left, left + columns, half + left + columns, half + left)
        quad(right, half + right, half + right + columns, right + columns)
        j += 1
    i = 0
    while i + 1 < columns:
        top = half - columns + i
        quad(i, half + i, half + i + 1, i + 1)
        quad(top, top + 1, half + top + 1, half + top)
        i += 1
    return Obj(points=points, uvs=uvs, faces=faces)

def floorDiv(a, b):
    return math.floor(div(a, b))

def createCollector(scale, mirrored, *_):
    """Collects surfaces by material and turns each collection into one geometry that knows its closed shells."""
    roles = Map()
    def add(role=undefined, opts=undefined, *_):
        points, uvs, faces = opts.points, opts.uvs, opts.faces
        if not roles.has(role):
            roles.set(role, Obj(positions=[], uvs=[], index=[], shells=[]))
        r = roles.get(role)
        base = whole(js_length(r.positions) / 3)
        volume = 0
        for a, b, c, *_ in faces:
            p, q, s = points[a], points[b], points[c]
            volume += p[0] * (q[1] * s[2] - q[2] * s[1]) + p[1] * (q[2] * s[0] - q[0] * s[2]) + p[2] * (q[0] * s[1]
                - q[1] * s[0])
        turn = (volume < 0) != mirrored
        for p in points:
            r.positions.extend([(-p[0] if mirrored else p[0]) * scale, p[1] * scale, p[2] * scale])
        for u in uvs:
            r.uvs.extend(u)
        r.shells.append(Obj(start=js_length(r.index), count=len(faces) * 3, solid=True, open=None))
        for a, b, c, *_ in faces:
            r.index.extend([base + a, base + (c if turn else b), base + (b if turn else c)])
    def finish(*_):
        def fn(item):
            role, r = take(item, 2)
            g = T.BufferGeometry()
            g.setAttribute("position", T.Float32BufferAttribute(r.positions, 3))
            g.setAttribute("uv", T.Float32BufferAttribute(r.uvs, 2))
            g.setIndex(r.index)
            g.computeVertexNormals()
            g.userData.nxShells = r.shells
            return [role, g]
        return from_entries([fn(v) for v in [*roles]])
    return Obj(add=add, finish=finish)

# ── The last and the upper ──────────────────────────────────────────────────
def createLast(k):
    def outline(i, *_):
        """Outline of the sole at step `i`; round ends close like an ellipse."""
        t = rem(rem(i, ROUND) + ROUND, ROUND) / ROUND
        outer = t < 0.5
        z = 0.5 + 0.5 * cos((t * 2 if outer else 2 - t * 2) * PI)
        tip = sqrt(max_(0, 1 - power((z - 0.70) / 0.30, 1.1 + 1.2 * k.toe))) if z > 0.70 else 1
        tail = sqrt(max_(0, 1 - power((0.16 - z) / 0.16, 2.2))) if z < 0.16 else 1
        point = lerp(1, min_(1.08, 0.50 + 0.50 * k.toe), ease(0.66, 0.97, z))
        w = (OUTER if outer else INNER)(z) * tip * tail * point * k.width
        return [(SWING(z) + (w if outer else -w)) * L, z * L]
    def under(z, *_):
        """Height of the foot's underside: heel seat, arch, ball on the ground, toe lifted."""
        q = clamp(z / L, 0, 1)
        return k.sole + k.heel * (1 - ease(0.20, 0.64, q)) + k.spring * power(ease(0.74, 1.02, q), 1.4)
    return Obj(outline=outline, under=under, centre=lambda z, *_: SWING(z / L) * L)

def createUpper(k, opts):
    """The upper as a function of the step round the shoe and of the height `v`, 0 at the sole and 1 at the top line."""
    outline, under, centre = opts.outline, opts.under, opts.centre
    front, frontY = k.throat[0] * L, k.throat[1]
    rear, rearY = k.back[0] * L, k.back[1]
    def top(i, *_):
        a = 2 * PI * i / ROUND
        c = cos(a)
        z = (front + rear) / 2 + (front - rear) / 2 * c
        y = under(z) + lerp(lerp(k.side, frontY, ease(-0.1, 1, c)), rearY, ease(0.1, 1, -c))
        return [centre(z) + k.open * k.width * sin(a) * (1 - 0.18 * ease(-0.1, 1, c)), y, z]
    def point(i, v=undefined, *_):
        x, z = take(outline(i), 2)
        a = 2 * PI * i / ROUND
        ox, oz = sin(a), cos(a)
        ahead, behind = ease(0.15, 0.95, oz), ease(0.2, 1, -oz)
        from_ = [x, under(z), z]
        to = top(i)
        low = [x + 0.003 * ox, from_[1] + lerp(0.030, k.box * 1.02, ahead), z + 0.004 * oz]
        high = [lerp(to[0] + 0.004 * ox, to[0] * 0.9 + 0.1 * centre(to[2]), ahead),
            to[1] - lerp(0.36 * (to[1] - from_[1]), 0.012, ahead) + behind * 0.004, to[2] + ahead * (L - to[2]) * 0.46
            - behind * 0.004]
        u = 1 - v
        return [u ** 3 * from_[q] + 3 * u * u * v * low[q] + 3 * u * v * v * high[q] + v ** 3 * to[q] for q in [0, 1,
            2]]
    return Obj(top=top, point=point, middle=(front + rear) / 2)

def createShaft(k, last, upper, base):
    """Wall of a boot above the top line; `t` runs from 0 there to 1 at the edge."""
    height, a, b = take(k.shaft, 3)
    middle = upper.middle - 0.010
    def fn(i=undefined, t=undefined, *_):
        q = 2 * PI * i / ROUND
        w = 1 + div(default(k.calf, 0), a) * sin(PI * min_(1, t * 0.9)) - (0.09 * sin(PI * min_(1,
            t * 2.6)) if t < 0.39 else 0)
        from_ = upper.top(i)
        s = ease(0, 0.42, t)
        return [lerp(from_[0], last.centre(middle) + a * w * sin(q), s), lerp(from_[1] + height * t * 0.9,
            base + height * t, s), lerp(from_[2], middle + b * w * cos(q) + 0.006 * t, s)]
    return fn

# ── One shoe ────────────────────────────────────────────────────────────────
def footwearGeometry(opts):
    """Geometry of one shoe by material: `{ parts: { leather, sole, ... }, height, measures }`.

    @param {object} o
    @param {string} o.kind - One of `FOOTWEAR_KINDS`
    @param {'left' | 'right'} [o.side]
    @param {number} [o.length] - Length of the last in metres
    @param {object} [o.measures] - Changes to the measures of the kind, at `LAST_LENGTH`
    @param {number} [o.segments] - Points round the shoe; 72 for close views, 36 for a shelf in the distance
    @param {object} [o.foot] - `{ ankle: [x, y, z], half: [x, z], rise }` at `LAST_LENGTH`: a foot in place of the lining, drawn in to the ankle
    """
    name, side, length, measures, segments, foot = fields(opts, kind=undefined, side="right", length=L, measures=None,
        segments=ROUND, foot=None)
    if side != "left" and side != "right":
        raise RangeError(f"footwear: side '{side}' is neither left nor right")
    if not (length > 0.08 and length < 0.40):
        raise RangeError(f"footwear: length {text(length)} m is outside 0.08..0.40")
    if not (segments >= 24 and rem(segments, 4) == 0):
        raise RangeError("footwear: segments must be a multiple of 4 from 24 on")
    k = merge(footwearKind(name), measures) if measures else footwearKind(name)
    last = createLast(k)
    outline, under, centre = last.outline, last.under, last.centre
    upper = createUpper(k, last)
    # Somebody who looks towards +z has the right foot at -x
    src = createCollector(length / L, side == "right")
    add, finish = src.add, src.finish
    round = [div(j * ROUND, segments) for j in irange(segments)]
    def ring(at=undefined, *_):
        return map_with(round, at)

    def spine(line):
        """The ring drawn together onto the middle line of the shoe: both sides meet there, and the surface keeps its curve."""
        def fn(p, n):
            mate = js_at(line, rem(segments - n, segments))
            z = (p[2] + mate[2]) / 2
            return [centre(z), (p[1] + mate[1]) / 2, z]
        return map_with(line, fn)

    # Outside of the upper, and the shaft above it
    rings = [(lambda _, j: ring(lambda i=undefined, *_: upper.point(i, j / ROWS)))(undefined,
        i) for i in range(ROWS + 1)]
    rim = ring(upper.top)
    wall = None
    if k.shaft:
        wall = createShaft(k, last, upper, div(fold(rim, lambda s, p: s + p[1], 0), segments))
        for j in range(1, SHAFT_ROWS + 1):
            push(rings, ring(lambda i=undefined, *_, j=j: wall(i, div(j, SHAFT_ROWS))))
        rim = from_end(rings, -1)
    def inward(p, d, dy=0):
        dx, dz = p[0] - centre(upper.middle), p[2] - upper.middle
        r = hypot(dx, dz) or 1
        return [p[0] - dx / r * d, p[1] + dy, p[2] - dz / r * d]
    # A thin shell that is open below, where the sole closes it
    add("leather", loft([*rings, [inward(p, 0.0010, 0.0011) for p in rim], [inward(p, 0.0026, 0.0004) for p in rim],
        *[[inward(p, 0.0009) for p in r] for r in reverse(rings[1:-1])], rings[0]]))

    def addFoot():
        # From inside the shoe over the instep to the ankle, and a little up the leg
        rise = foot.rise
        line = ring(lambda i=undefined, *_: instep(i, 0))
        joint = ring(lambda i=undefined, *_: instep(i, 1))
        between = [[instep(i, t) for i in round] for t in [0, 0.2, 0.4, 0.6, 0.8, 1]]
        inside = [[centre(p[2]) + (p[0] - centre(p[2])) * 0.94, max_(under(p[2]) + 0.004, p[1] - 0.012),
            p[2]] for p in line]
        add("sock", loft([inside, *between, [[p[0], p[1] + rise, p[2]] for p in joint]], Obj(first=True, last=True)))

    def instep(i, t):
        """Skin of the foot between the top line (`t` = 0) and the ankle (`t` = 1)."""
        a = 2 * PI * i / ROUND
        ankle, half = foot.ankle, foot.half
        q = mix3(inward(upper.top(i), 0.0030), [ankle[0] + half[0] * sin(a), ankle[1], ankle[2] + half[1] * cos(a)], t)
        q[1] += 0.006 * sin(PI * t) * ease(0, 1, cos(a))  # a little rounded in front
        return q

    def addLining():
        # The waist of a shoe is narrower than its opening, so a point below the opening is held inside the wall beside it
        sides = [[[upper.point(sign * i, v / 20) for i in range(37)] for v in range(21)] for sign in [1, -1]]
        def within(p, d, *_):
            x, y, z = take(p, 3)
            before, limit = None, None
            for line in sides[0 if x >= centre(z) else 1]:
                n = 1
                while n < 36 and line[n][2] > z:
                    n += 1
                a, b = js_at(line, n - 1), line[n]
                here = mix3(a, b, clamp((z - a[2]) / (got if truthy(got := b[2] - a[2]) else 1), 0, 1))
                if here[1] >= y:
                    limit = lerp(before[0], here[0], clamp((y - before[1]) / (got_2 if truthy(got_2 := here[1]
                        - before[1]) else 1), 0, 1)) if truthy(before) else here[0]
                    break
                before = here
            if limit is None:
                return p
            half = max_(0, abs(limit - centre(z)) - d)
            return [centre(z) + clamp(x - centre(z), -half, half), y, z]
        # Where the wall meets the insole; further down there is no lining
        def fn(i):
            low, high = 0, 1
            for n in range(20):
                v = (low + high) / 2
                p = upper.point(i, v)
                if p[1] < under(p[2]) + 0.007:
                    low = v
                else:
                    high = v
            return upper.point(i, high)
        seam = [fn(v) for v in round]
        # The inner wall runs a little inside the outer one behind the instep, and straight down below it
        def deep(d, lift):
            list_ = []
            for j in range(len(rings) - 2, 2 - 1, -1):
                def fn(p, n):
                    i = round[n]
                    outer = rings[j][n] if rings[j][n][1] > seam[n][1] else seam[n]
                    w = 1 if wall and j > ROWS else 1 - ease(0.15, 0.75, cos(2 * PI * i / ROUND))
                    low = upper.top(i)
                    q = inward(outer, d)
                    y = max_(under(low[2]) + 0.007, min_(low[1], outer[1]))
                    at = [lerp(centre(low[2]) + (low[0] - centre(low[2])) * (0.97 - d * 25), q[0], w), lerp(y + lift,
                        max_(under(q[2]) + 0.007, q[1]) + lift, w), lerp(low[2] - d * 1.6, q[2], w)]
                    return at if wall and j > ROWS else within(at, d * 0.6)
                list_.append(map_with(rim, fn))
            # Both sides meet on the middle line, which ends a little before the heel
            lowest = from_end(list_, -1)
            rear = min([p[2] for p in lowest], default=math.inf)
            for s in [0.6, 0.25, 0]:
                def fn_2(p, n):
                    mean = (p[2] + js_at(lowest, rem(segments - n, segments))[2]) / 2
                    z = lerp(mean + 0.016 * (1 - ease(rear, rear + 0.04, mean)), p[2], s)
                    return [centre(z) + (p[0] - centre(p[2])) * s, min_(p[1], under(z) + 0.0075 + lift) if s
                        else under(z) + 0.0075 + lift, z]
                list_.append(map_with(lowest, fn_2))
            return list_
        add("lining", loft([*reverse(deep(0.0038, 0.0004)), [inward(p, 0.0038, -0.0024) for p in rim], [inward(p,
            0.0046, -0.0024) for p in rim], *deep(0.0047, 0.0012)]))

    if foot:
        addFoot()
    else:
        addLining()

    # Sole: the outline a little wider than the upper, following heel, arch and toe
    def brim(d, dy=undefined):
        def fn(i=undefined, *_):
            x, z = take(outline(i), 2)
            ax, az = take(outline(i - 1), 2)
            bx, bz = take(outline(i + 1), 2)
            nx, nz = bz - az, ax - bx
            r = (hypot(nx, nz) or 1) * (1 if nx * x + nz * (z - L / 2) > 0 else -1)
            nx, nz = nx / r, nz / r
            return [x + nx * d, max_(0, under(z) + dy), z + nz * d]
        return ring(fn)
    edge = k.welt
    def slab(role, lines, *_):
        return add(role, loft([spine(lines[0]), *lines, spine(from_end(lines, -1))]))
    slab("rubber" if k.rubber else "sole", [brim(edge - 0.001, -k.sole), brim(edge, -k.sole * 0.75), brim(edge,
        -k.sole * 0.2), brim(edge - 0.0008, 0.0012), brim(-0.004, 0.0014)])
    if k.welt > 0.0035:
        slab("rubber" if k.rubber else "edge", [brim(edge - 0.0016, 0.0008), brim(edge - 0.0010, 0.0022),
            brim(edge * 0.35, 0.0026), brim(edge * 0.35, 0.0008)])

    if k.heel > 0.004:
        # Round behind, straight across in front
        slim = default(k.slim, 1)
        def fn(item):
            _, z = take(item, 2)
            return z <= 0.235 * L
        back = filter_with(map_with(round, outline), fn)
        from_, to = from_end(back, -1), back[0]
        plan = [*back, *[[lerp(from_[0], to[0], q / 6), lerp(from_[1], to[1], q / 6)] for q in [1, 2, 3, 4, 5]]]
        def level(s, y=undefined, *_):
            return [[x * s, y(z), lerp(0.016 * L, z, s)] for x, z, *_ in plan]
        def seat(z=undefined, *_):
            return under(z) - k.sole + 0.0006
        add("leather" if slim < 1 else "edge", loft([level(slim * 0.98, lambda *_: 0), level(slim, lambda *_: 0.004),
            level(lerp(slim, 1, 0.12) if slim < 1 else 1, lambda z: max_(0.004, seat(z) * 0.45)), level(lerp(slim, 1,
            0.45) if slim < 1 else 1, lambda z: max_(0.0042, seat(z) * 0.80)), level(1, lambda z: max_(0.0044,
            seat(z)))], Obj(first=True, last=True)))

    # ── Seams, laces and straps on the upper ──
    def on(i, v=undefined, d=0.0008, *_):
        """Point `d` above the upper."""
        p = upper.point(i, v)
        q = upper.point(i + 0.5, v)
        r = upper.point(i, v - 0.02 if v > 0.97 else v + 0.02)
        a, b = [c - p[j] for j, c in enumerate(q)], [c - p[j] for j, c in enumerate(r)]
        n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
        z = min_(p[2], 0.8 * L)
        outwards = 1 if n[0] * (p[0] - centre(z)) + n[1] * (p[1] - under(z) - 0.012) + n[2] * (p[2] - z) > 0 else -1
        l = math.hypot(*n) or 1
        return [c + outwards * n[j] / l * d for j, c in enumerate(p)]
    def across(share, d=undefined, steps=undefined):
        """Line over the upper at a share of the length, from one sole edge to the other."""
        if d is undefined:
            d = 0.0006
        if steps is undefined:
            steps = 12
        goal = share * L
        def bisect(above, low, high):
            a, b = low, high
            for n in range(22):
                m = (a + b) / 2
                if above(m):
                    a = m
                else:
                    b = m
            return a
        def alongSide(sign):
            def reaches(v, *_):
                return upper.point(0, v)[2] >= goal
            end = 1 if reaches(1) else bisect(reaches, 0, 1)
            list_ = []
            for j in irange(0, steps, last=True):
                v = lerp(0.03, end, sin(div(j, steps) * PI / 2))
                if reaches(v):
                    list_.append(on(sign * bisect(lambda i: upper.point(sign * i, v)[2] > goal, 0, div(ROUND, 2)), v,
                        d))
            return list_
        a, b = alongSide(1), reverse(alongSide(-1))
        return [*a, *slice_of(b, 1)] if apart(from_end(a, -1), b[0]) < 0.002 else [*a, *b]
    def band(share, width=undefined, lift=undefined, *_):
        """Strip of leather over the instep."""
        lines = [across(share, -0.0006), across(share, lift), across(share + width / L, lift), across(share + width / L,
            -0.0006)]
        n = min([js_length(l) for l in lines], default=math.inf)
        add("leather", loft([[l[i] for l in lines] for i in irange(n)], Obj(first=True, last=True)))

    if k.cap:
        add("seam", cord(across(k.cap), 0.0011))
    if k.rubber:
        add("rubber", cord(across(0.86), 0.0016))
        for q in [1, -1]:
            add("trim", cord([on(q * (20 + j), 0.25 + 0.09 * j) for j in range(7)], 0.0028))
    if k.laces:
        def eyelet(j, q):
            s = div(j, k.laces - 1)
            if not wall:
                return on(q * (3 + s * 1.5), lerp(0.60, 0.95, s), 0.0014)
            v = lerp(10, ROWS + SHAFT_ROWS - 2, s)
            p = upper.point(q * 5, v / ROWS) if v <= ROWS else wall(q * 5, (v - ROWS) / SHAFT_ROWS)
            return [p[0] + 0.0006 * q, p[1], p[2] + 0.0018]
        def over(a=undefined, b=undefined, up=undefined, out=undefined):
            return [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + up, (a[2] + b[2]) / 2 + out], b]
        for j_2 in irange(k.laces):
            add("lace", cord(over(eyelet(j_2, 1), eyelet(j_2, -1), 0.0030, 0.0024), 0.0016))
            if j_2 + 1 < k.laces:
                add("lace", cord(over(eyelet(j_2, 1), eyelet(j_2 + 1, -1), 0.0026, 0.0022), 0.0014))
        for q_2 in [1, -1]:
            def fn_2(_, j):
                p = eyelet(j, q_2)
                return [p[0] + 0.0055 * q_2, p[1] - 0.0024, p[2] - (0.0020 if wall else 0)]
            add("seam", cord([fn_2(undefined, i) for i in irange(k.laces)], 0.0010))
        # Bow: two loops and two ends that fall to the sides; under trousers it is tucked in
        _, knot = take(over(eyelet(k.laces - 1, 1), eyelet(k.laces - 1, -1), 0.005, 0.003), 2)
        def from__2(x, y=undefined, z=undefined):
            return [knot[0] + x, knot[1] + y, knot[2] + z]
        for q_3 in [] if k.bow is False else [1, -1]:
            add("lace", cord([knot, from__2(0.014 * q_3, 0.006, 0.004), from__2(0.026 * q_3, -0.006, 0.007),
                from__2(0.014 * q_3, -0.003, 0.009), from__2(0.001 * q_3, 0, 0.001)], 0.0014))
            add("lace", cord([knot, from__2(0.012 * q_3, 0.001, 0.010), from__2(0.024 * q_3, -0.015, 0.014)], 0.0014))
    if k.strap == "penny":
        band(0.625, 0.020, 0.0024)
        add("seam", cord([on((j / 12 - 1) * 10, lerp(0.52, 0.68, (j / 12 - 1) ** 2), 0.0004) for j in range(25)],
            0.0013))
    if k.strap == "buckle":
        band(0.515, 0.021, 0.0032)
        # A square buckle that lies flat on the strap, on the outer side
        a, b = across(0.515, 0.0044), across(0.515 + 0.021 / L, 0.0044)
        i, j_2 = floorDiv(js_length(a), 5), floorDiv(js_length(a) * 8, 25)
        def beyond(p, q):
            return [c + (c - q[n]) * 0.12 for n, c in enumerate(p)]
        corners = [beyond(a[i], b[i]), beyond(a[j_2], b[j_2]), beyond(b[j_2], a[j_2]), beyond(b[i], a[i])]
        for n, p in enumerate(corners):
            add("metal", cord([p, mix3(p, corners[rem(n + 1, 4)], 0.5), corners[rem(n + 1, 4)]], 0.0018))
    if k.instepStrap:
        a_2, b = upper.top(13), upper.top(-13)
        high = [(a_2[0] + b[0]) / 2, a_2[1] + 0.022, a_2[2] + 0.004]
        def arch(p, *_):
            return [lerp(p[0], high[0], 0.5), lerp(p[1], high[1], 0.78), p[2]]
        def onFoot(i):
            """Point on a worn foot straight above the buttons, a little proud of the skin."""
            from_, to = 0, 1
            for n in range(20):
                t = (from_ + to) / 2
                if instep(i, t)[2] > a_2[2]:
                    from_ = t
                else:
                    to = t
            p = instep(i, from_)
            return [p[0] * 1.03, p[1] + 0.0025, p[2] + 0.0015]
        add("leather", cord([a_2, onFoot(10), onFoot(6), onFoot(0), onFoot(-6), onFoot(-10), b] if foot else [a_2,
            arch(a_2), high, arch(b), b], 0.0032))
        add("metal", ball([a_2[0] + 0.001, a_2[1] + 0.003, a_2[2]], 0.004))
    if k.elastic:
        # Gusset on both sides, a little proud of the shaft and wider at the top
        for q_4 in [1, -1]:
            def sheet(d, *_):
                def fn(_, j):
                    def fn_2(o):
                        s = j / 15
                        v = lerp(12, ROWS + SHAFT_ROWS - 2, s)
                        i = q_4 * 18 + o * (0.45 + 0.55 * s)
                        p = upper.point(i, v / ROWS) if v <= ROWS else wall(i, (v - ROWS) / SHAFT_ROWS)
                        return [p[0] + q_4 * d, p[1], p[2]]
                    return [fn_2(v) for v in [-4, -2, 0, 2, 4]]
                return [fn(undefined, i) for i in range(16)]
            add("elastic", plate(sheet(0.0026), sheet(-0.0010)))
    if k.tab:
        p = wall(div(ROUND, 2), 1)
        add("seam", cord([[p[0], p[1] - 0.022, p[2] - 0.0012], [p[0], p[1] + 0.010, p[2] - 0.006], [p[0], p[1] + 0.004,
            p[2] + 0.004]], 0.0030))
    if k.zip:
        def fn_3(_, j):
            p = wall(-20, 0.02 + j / 13 * 0.90)
            return [p[0] - 0.0006, p[1], p[2]]
        add("metal", cord([fn_3(undefined, i) for i in range(14)], 0.0014))

    return Obj(parts=finish(), height=max([p[1] for p in rim], default=-math.inf) * length / L, measures=k)

# ── Materials and props ─────────────────────────────────────────────────────
stock = Map()

def footwearMaterials(K, opts=undefined):
    """Leather, sole, laces and the rest for one colour; shared between shoes of the same colour."""
    name, color, trim = fields(opts, kind="oxford", color="#3A2318", trim=None)
    k = footwearKind(name)
    if not stock.has(K):
        stock.set(K, Map())
    known = stock.get(K)
    key = f"{name}/{color}/{text(trim)}"
    if not known.has(key):
        dark = f"#{text(T.Color(color).multiplyScalar(0.55).getHexString())}"
        def mat(hex=undefined, roughness=undefined, metalness=undefined, *_):
            if metalness is undefined:
                metalness = 0
            return K.mat(hex, roughness, metalness, Obj(name="footwear"))
        known.set(key, freeze_data(Obj(leather=mat(color, k.gloss, 0.02), lining=mat("#6F5B43", 0.95),
            sole=mat("#7C5A3C", 0.8), edge=mat("#241E1A" if k.lug else "#2E211A", 0.7), rubber=mat("#D8D3C6", 0.85),
            seam=mat(dark, 0.7), lace=mat(("#E6E1D5" if k.rubber else dark) if nil(trim) else trim, 0.9),
            trim=mat(default(trim, "#7A2F2A"), 0.7), elastic=mat("#211D1B", 0.95), metal=mat("#B09A62", 0.35, 0.6),
            sock=mat("#3A3734", 0.95))))
    return known.get(key)

def createFootwear(K, parent, opts=undefined, *_):
    """One shoe that stands on y = 0 of its parent.

    @param {object} K - Atelier instance
    @param {object} parent
    @param {object} [o] - `{ kind, color, trim, side, length, segments, measures, materials, x, y, z, yaw, name }`; `trim` colours laces and
      stripes, `materials` replaces the result of `footwearMaterials()`
    @returns {object} Group with `userData.footwear`: `{ kind, side, length, height }`
    """
    name, color, trim, side, length, segments, measures, materials, x, y, z, yaw, label = fields(opts, kind="oxford",
        color="#3A2318", trim=None, side="right", length=L, segments=ROUND, measures=None, materials=None, x=0, y=0,
        z=0, yaw=0, name=undefined)
    if label is undefined:
        label = f"Footwear.{name}"
    src = footwearGeometry(Obj(kind=name, side=side, length=length, measures=measures, segments=segments))
    parts, height = src.parts, src.height
    m = footwearMaterials(K, Obj(kind=name, color=color, trim=trim)) if nil(materials) else materials
    g = K.anchor(parent, label, x, y, z)
    g.rotation.y = yaw
    for role, geometry in entries(parts):
        K.solid(K.mesh(g, geometry, js_at(m, role))).name = f"{label}.{text(role)}"
    g.userData.footwear = freeze_data(Obj(kind=name, side=side, length=length, height=height))
    tagProp(g, Obj(id=label))
    return g

def createFootwearPair(K, parent, opts=undefined, *_):
    """Two shoes side by side: `gap` between their middle lines, one `step` ahead of the other, toes turned out by `turn`."""
    opts = default(opts, Obj())
    x = opts.x
    if x is undefined:
        x = 0
    y = opts.y
    if y is undefined:
        y = 0
    z = opts.z
    if z is undefined:
        z = 0
    yaw = opts.yaw
    if yaw is undefined:
        yaw = 0
    gap = opts.gap
    if gap is undefined:
        gap = None
    step = opts.step
    if step is undefined:
        step = 0
    turn = opts.turn
    if turn is undefined:
        turn = 0.05
    label = opts.name
    if label is undefined:
        label = "FootwearPair"
    shoe = omit(opts, "x", "y", "z", "yaw", "gap", "step", "turn", "name")
    g = K.anchor(parent, label, x, y, z)
    g.rotation.y = yaw
    s = default(js_length(shoe), L) / L
    half = ((0.142 if footwearKind(default(shoe.kind, "oxford")).calf else 0.116) if nil(gap) else gap) * s / 2
    createFootwear(K, g, merge(shoe, side="right", x=-half, z=step, yaw=-turn, name=f"{label}.right"))
    createFootwear(K, g, merge(shoe, side="left", x=half, yaw=turn, name=f"{label}.left"))
    return g

FOOTWEAR_CATALOG = freeze_data(Obj(createFootwear=createFootwear, createFootwearPair=createFootwearPair))
