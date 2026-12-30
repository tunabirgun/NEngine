# SPDX-License-Identifier: MIT
# Translated from src/characters/hand_mesh.js. Do not edit.
"""NEngine Articulated Hand Mesh — One Seamless Carved Surface per Hand

The rest surface is a single closed two-manifold: a palm tube whose distal rim splits
into four finger tubes that share their web vertices, with the thumb grown out of an
opening on the radial side. The palm form comes from a smooth union of round cones
sampled once per process; every hand then deforms shared rest data on the CPU.

Each hinge rotates vertices about the joint centre by a share that rises smoothly along
the digit. Distance to the joint is preserved, so knuckles keep their volume and the
palmar side folds without opening a seam at any angle inside the range of motion.
"""
import math
from ..js import (Float32Array, Float64Array, Int32Array, Map, Obj, Set, Uint16Array, Uint8Array, at as js_at, div,
    fill, fold, freeze_data, irange, iround, length, map_with, merge, pairs, power, push, put, rem, replace, slice_of,
    sort, take, text, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, lerp, DEG
from .hand_model import (HAND_SKELETON as S, HAND_FORM, HAND_JOINT_COUNT, ABDUCTION_SIGN, clearThumb, createHandJoints,
    createHandFrame, fingerRay, fingertipPadTo, handMetaTo, palmDistanceTo, readHandShape, solveHandFrame, thumbFrameTo,
    tipShare)

COLS = 6  # dorsal columns per finger
TOP = 4 * COLS
RIM = 2 * (TOP + 1) + 2  # palm ring vertices
DIGIT = 2 * COLS + 4  # digit ring vertices
ROWS = [-0.016, 0.000, 0.0105, 0.0205, 0.0305, 0.0405, 0.0500, 0.0570, 0.0645, 0.0715, 0.0780, 0.0840]
HOLE = 2  # first palm row of the thumb opening
SPAN = div(COLS, 2) + 1  # rows and columns covered by the opening

def smooth(u, *_):
    t = clamp(u)
    return t * t * (3 - 2 * t)

# ── Bind pose ────────────────────────────────────────────────────────────────
# The surface is carved with the fingers a little apart, which leaves room for a rounded web
# between them; closing the hand then folds that web instead of stretching it.
BIND = [ABDUCTION_SIGN[f] * a * DEG for f, a in enumerate([4, 0, 3.5, 6])]

def fn(phi, f):
    Q = fingerRay(f)
    c = math.cos(phi)
    s = math.sin(phi)
    return Float64Array([Q[0] * c - Q[6] * s, Q[1] * c - Q[7] * s, Q[2] * c - Q[8] * s, Q[3], Q[4], Q[5],
        Q[0] * s + Q[6] * c, Q[1] * s + Q[7] * c, Q[2] * s + Q[8] * c])
BIND_RAY = map_with(BIND, fn)
THUMB_RAY = Float64Array(9)
thumbFrameTo([18 * DEG, 30 * DEG], THUMB_RAY)  # middle of its working range
# The thumb leaves the palm along a slanted cut, `CUT` radians off the finger direction.
CUT = 7.5 * DEG

def fn_2():
    n = [math.cos(CUT), 0, -math.sin(CUT)]
    def along(k, *_):
        return n[0] * THUMB_RAY[k] + n[1] * THUMB_RAY[k + 1] + n[2] * THUMB_RAY[k + 2]
    l = math.hypot(along(0), along(3))
    return [div(along(0), l), div(along(3), l)]
CUT_LEAN = fn_2()

def lean(D, c=undefined, s=undefined):
    return D.tilt * (CUT_LEAN[0] * c + CUT_LEAN[1] * s)

def toLocal(D, p=undefined):
    return [(p[0] - D.o[0]) * D.R[k] + (p[1] - D.o[1]) * D.R[k + 1] + (p[2] - D.o[2]) * D.R[k + 2] for k in [0, 3, 6]]

def toHand(D, q):
    return [D.o[i] + D.R[i] * q[0] + D.R[3 + i] * q[1] + D.R[6 + i] * q[2] for i in [0, 1, 2]]

# ── Carved form ──────────────────────────────────────────────────────────────
def smoothMin(a, b, k):
    h = div(max(k - abs(a - b), 0), k)
    return min(a, b) - h * h * k * 0.25

def roundCone(p, c):
    b = [c[4] - c[0], c[5] - c[1], c[6] - c[2]]
    q = [p[0] - c[0], p[1] - c[1], p[2] - c[2]]
    u = clamp(div(q[0] * b[0] + q[1] * b[1] + q[2] * b[2], b[0] * b[0] + b[1] * b[1] + b[2] * b[2]))
    return math.hypot(q[0] - b[0] * u, q[1] - b[1] * u, q[2] - b[2] * u) - lerp(c[3], c[7], u)

def profile(table, lengths=undefined, s=undefined, *_):
    if s <= lengths[0]:
        return lerp(table[0], table[1], smooth(div(s, lengths[0])))
    if s <= lengths[0] + lengths[1]:
        return lerp(table[1], table[2], smooth(div(s - lengths[0], lengths[1])))
    return lerp(table[2], table[3], div(s - lengths[0] - lengths[1], lengths[2]))

# Distance to an elliptical digit whose section follows the width and depth profiles.
def digitField(D, q):
    s = max(0, q[2])
    a = profile(D.width, D.lengths, s)
    b = profile(D.depth, D.lengths, s)
    return (math.hypot(div(q[0], a), div(q[1], b), div(min(0, q[2]), a)) - 1) * min(a, b)

# Distance beyond the MCP at which the web meets the radial and ulnar side of each finger.
WEB = [[0.0120, 0.0172], [0.0162, 0.0162], [0.0176, 0.0142], [0.0162, 0.0100]]

def carve(form, *_):
    """Digits, webs and distance fields of one hand form in the bind pose."""
    def fn(d):
        lengths = list(memoryview(form.lengths)[d * 3:d * 3 + 3])
        l2 = lengths[1]
        row = Obj(o=list(memoryview(form.roots)[d * 3:d * 3 + 3]), R=THUMB_RAY if d == 0 else js_at(BIND_RAY, d - 1),
            lengths=lengths, width=memoryview(form.width)[d * 4:d * 4 + 4], depth=memoryview(form.depth)[d * 4:d * 4
            + 4], dome=form.dome[d])
        if d == 0:
            return merge(row, solid=0.0350, tilt=0.0080, ease=0.22, pip=0.0104, dip=0.0104)
        pip = max(0.55 * l2, row.depth[1] * 1.08)
        return merge(row, solid=min(0.0222, lengths[0] - pip - 0.0008), tilt=0, ease=0.6, pip=pip, dip=min(0.46 * l2,
            0.5 * lengths[2]))
    digits = [fn(v) for v in [0, 1, 2, 3, 4]]
    g = form.girth
    webs = [[*toHand(digits[f + 1], [0, -0.0008, WEB[f][1] - 0.0074]), 0.0056 * g, *toHand(digits[f + 2], [0, -0.0008,
        WEB[f + 1][0] - 0.0074]), 0.0056 * g] for f in [0, 1, 2]]
    # Skin fold between the thumb and the index ray.
    thumbWeb = [*toHand(digits[0], [0, 0, 0.0270]), 0.0070 * g, 0.0235, -0.0036, 0.0640, 0.0070 * g]
    one = Float64Array(1)
    def palmField(p, *_):
        palmDistanceTo(form, None, p, 0, one)
        palm = one[0]
        if p[2] < 0.053:
            return palm  # the finger roots cannot reach this far back
        f = digitField(digits[1], toLocal(digits[1], p))
        for n in range(2, 5):
            f = smoothMin(f, digitField(digits[n], toLocal(digits[n], p)), 0.004)
        for w in webs:
            f = smoothMin(f, roundCone(p, w), 0.0095)
        return smoothMin(palm, f, 0.006)
    def handField(p, *_):
        return smoothMin(smoothMin(palmField(p), roundCone(p, thumbWeb), 0.014), digitField(digits[0],
            toLocal(digits[0], p)), 0.010)
    # Root vertices ease from the merged form into the exact digit section.
    def rootField(D, p, *_):
        q = toLocal(D, p)
        l = got if truthy(got := math.hypot(q[0], q[1])) else 1
        at = D.solid - lean(D, q[0] / l, q[1] / l)
        w = smooth(div(q[2] - at * D.ease, at * (0.97 - D.ease)))
        return digitField(D, q) if w >= 1 else lerp(handField(p), digitField(D, q), w)
    return Obj(digits=digits, palmField=palmField, handField=handField, rootField=rootField)

# First surface point from `from` toward `to`, or null when the ray passes through a gap.
def castTo(field, from_, to):
    d = [to[0] - from_[0], to[1] - from_[1], to[2] - from_[2]]
    L = math.hypot(*d)
    t = 0
    n = 0
    while n < 80 and t < L:
        p = [from_[0] + div(d[0] * t, L), from_[1] + div(d[1] * t, L), from_[2] + div(d[2] * t, L)]
        f = field(p)
        if f < 1e-6:
            return p
        t += max(f * 0.8, 2e-6)
        n += 1
    return None

RING_COS = []
RING_SIN = []
for n in range(DIGIT):
    RING_COS.append(math.cos(n * 2 * math.pi / DIGIT))
    RING_SIN.append(math.sin(n * 2 * math.pi / DIGIT))

def wrap(n, m, *_):
    return rem(rem(n, m) + m, m)

REST = Map()

def restHand(form):
    """Builds the rest surface, skin weights and index buffers once per hand form."""
    known = REST.get(form.key)
    if known:
        return known
    src = carve(form)
    DIGITS, palmField, handField, rootField = src.digits, src.palmField, src.handField, src.rootField
    V = []  # { p, kind: 'palm' | 'root' | 'digit', digit, local }
    def add(p=undefined, data=undefined, *_):
        return push(V, merge(Obj(p=p), data)) - 1
    quads = []
    tris = []

    # Palm grid. Ring order: radial edge, dorsal columns, ulnar edge, palmar columns back.
    def onRay(f, s, x):
        return toHand(DIGITS[f + 1], [x, 0, s])
    rim = []
    for j in range(TOP + 1):
        f = min(3, math.floor(j / COLS))
        c = j - COLS * f
        w = DIGITS[f + 1].width[0]
        if c == 0 and f > 0:
            e = onRay(f - 1, js_at(WEB, f - 1)[1], -w)
            g = onRay(f, WEB[f][0], w)
            rim.append([(v + g[i]) / 2 for i, v in enumerate(e)])
        else:
            rim.append(onRay(f, lerp(WEB[f][0], WEB[f][1], div(c, COLS)), w * math.cos((c + 1) * math.pi / (COLS + 2))))
    lateral = [div(p[0] - rim[TOP][0], rim[0][0] - rim[TOP][0]) * 2 - 1 for p in rim]
    rows = len(ROWS) + 1
    grid = []
    for r in range(rows):
        last = r == rows - 1
        t = 1 if last else div(ROWS[r] - ROWS[0], 0.0962 - ROWS[0])
        def place(j=undefined, *_):
            if last:
                return [rim[j][0], rim[j][2]]
            z = lerp(ROWS[r], ROWS[0] + (rim[j][2] - ROWS[0]) * t, smooth(t * 1.15))
            right = castTo(palmField, [0.09, -0.0015, z], [0, -0.0015, z])
            left = castTo(palmField, [-0.09, -0.0015, z], [0, -0.0015, z])
            mid = (right[0] + left[0]) / 2
            half = (right[0] - left[0]) / 2
            even = div(math.sin((TOP / 2 - j) / (TOP / 2) * (math.pi / 2) * 0.86), math.sin(math.pi / 2 * 0.86))
            return [mid + half * 0.9 * lerp(even, lateral[j], smooth((t - 0.35) / 0.55)), z]
        def face(j, dir=undefined, *_):
            x, z = take(place(j), 2)
            hit = castTo(palmField, [x, 0.05 * dir, z], [x, rim[j][1], z])
            return add(hit or [x, rim[j][1] + 0.0012 * dir, z], Obj(kind="palm"))
        def edge(sign, j=undefined, *_):
            z = place(j)[1]
            y = rim[j][1] if last else -0.0015
            return add(castTo(palmField, [0.09 * sign, y, z], [0, y, z]), Obj(kind="palm"))
        ring = [undefined] * RIM
        ring[0] = edge(1, 0)
        for j in range(TOP + 1):
            ring[1 + j] = face(j, 1)
            ring[RIM - 1 - j] = face(j, -1)
        ring[TOP + 2] = edge(-1, TOP)
        grid.append(ring)
    def inHole(r, n):
        return r >= HOLE and r < HOLE + SPAN and (n == 0 or n > RIM - SPAN)
    for r_2 in range(rows - 1):
        for n in range(RIM):
            if inHole(r_2, n):
                continue
            n1 = (n + 1) % RIM
            quads.append([grid[r_2][n], grid[r_2][n1], grid[r_2 + 1][n1], grid[r_2 + 1][n]])
    base = add([0, -0.001, ROWS[0] - 0.004], Obj(kind="palm"))
    for n in range(RIM):
        tris.append([base, grid[0][(n + 1) % RIM], grid[0][n]])

    # Digit tube: two easing rings above `first`, exact rings from `solid` on, a rounded tip.
    def tube(first, digit=undefined, *_):
        D = DIGITS[digit]
        l1, l2, l3 = take(D.lengths, 3)
        end = l1 + l2 + l3
        dome = D.dome
        prev = first
        def join(ring=undefined, *_):
            nonlocal prev
            for n in range(DIGIT):
                quads.append([prev[n], prev[(n + 1) % DIGIT], ring[(n + 1) % DIGIT], ring[n]])
            prev = ring
        # Every ring shrinks with the rounded tip, wherever that begins.
        def point(n, s=undefined, lift=undefined, *_):
            k = tipShare(max(0, div(s - end + dome, dome)))
            return [k * profile(D.width, D.lengths, s) * RING_COS[n], k * profile(D.depth, D.lengths,
                s) * RING_SIN[n] + lift, s]
        start = [toLocal(D, V[v].p) for v in first]
        mean = fold(start, lambda a, q: a + q[2], 0) / DIGIT
        free = max(1, iround((D.solid - mean) / 0.0032))
        def back(n, *_):
            return lean(D, RING_COS[n], RING_SIN[n])
        for k in range(1, free):
            u = div(k, free)
            join([add(toHand(D, [lerp(q[i], v, min(1, u * 1.6)) if i < 2 else v for i, v in enumerate(point(n,
                lerp(q[2], D.solid - back(n), u), 0))]), Obj(kind="root", digit=digit)) for n, q in enumerate(start)])
        # A tilted digit keeps its rings slanted until the end of the first joint.
        level = l1 + D.pip
        def exact(s, lift):
            def fn(q, n):
                local = point(n, s - back(n) * clamp(div(level - s, level - D.solid)), lift)
                return add(toHand(D, local), Obj(kind="digit", digit=digit, local=local))
            return join(map_with(start, fn))
        at = D.solid
        exact(at, 0)
        def station(s, gap):
            nonlocal at
            if s - at > gap:
                exact(s, 0)
                at = s
        if D.tilt:
            for u_2 in [0.19, 0.38, 0.57, 0.78, 1]:
                station(lerp(D.solid, level, u_2), 0)
        station((D.solid + l1 - D.pip) / 2, 0.0035)
        for k in [-1, -0.64, -0.32, 0, 0.32, 0.64, 1]:
            station(l1 + k * D.pip, 0.0012)
        for k in [-1, -0.5, 0, 0.5, 1]:
            if l1 + l2 + k * D.dip < end - dome * 0.8:
                station(l1 + l2 + k * D.dip, 0.0009)
        # Rings over the tip follow equal turns of its outline, so its shading runs on smoothly.
        TIP_RINGS = 7
        from_ = at
        for k in range(1, TIP_RINGS + 1):
            s = lerp(from_, end, power(math.sin(k / (TIP_RINGS + 1) * (math.pi / 2)), 0.9))
            q = max(0, div(s - end + dome, dome))
            if s - at > 0.0005:
                exact(s, -0.0006 * q)
                at = s
        tip = [0, -0.0007, end]
        pole = add(toHand(D, tip), Obj(kind="digit", digit=digit, local=tip))
        for n in range(DIGIT):
            tris.append([prev[n], prev[(n + 1) % DIGIT], pole])

    # Fingers: the first ring reuses rim vertices, so neighbours share every web edge.
    top = js_at(grid, rows - 1)
    web = [top[0]]
    for f in range(1, 4):
        t_2 = js_at(V, top[1 + COLS * f]).p
        b = js_at(V, js_at(top, RIM - 1 - COLS * f)).p
        web.append(add([(v + b[i]) / 2 + (0.001 if i == 2 else 0) for i, v in enumerate(t_2)], Obj(kind="palm")))
    web.append(top[TOP + 2])
    for f in range(4):
        first = [web[f]]
        for c in range(COLS + 1):
            first.append(top[1 + COLS * f + c])
        first.append(web[f + 1])
        for c in range(COLS, -1, -1):
            first.append(js_at(top, RIM - 1 - (COLS * f + c)))
        tube(first, f + 1)

    # Thumb: the border of the opening moves onto a slanted cut through the thumb root, then
    # turns to line up with the digit sections.
    def at(r=undefined, n=undefined, *_):
        return grid[HOLE + r][wrap(n, RIM)]
    loop = []
    for k in irange(SPAN):
        loop.append(at(0, 1 - k))
    for k in irange(SPAN):
        loop.append(at(k, 1 - SPAN))
    for k in irange(SPAN):
        loop.append(at(SPAN, 1 - SPAN + k))
    for k in irange(SPAN):
        loop.append(at(SPAN - k, 1))
    cut = toHand(DIGITS[0], [0, 0, 0.0180])
    def ringPoint(angle):
        u = math.cos(angle)
        d = [math.sin(CUT) * u, math.sin(angle), math.cos(CUT) * u]
        lo = 0
        hi = 0.004
        def along(t, *_):
            return [v + d[i] * t for i, v in enumerate(cut)]
        while handField(along(hi)) < 0 and hi < 0.05:
            lo = hi
            hi += 0.001
        for n in range(24):
            t = (lo + hi) / 2
            if handField(along(t)) < 0:
                lo = t
            else:
                hi = t
        return along(hi)
    cutRing = [ringPoint(n * 2 * math.pi / DIGIT) for n, _ in enumerate(RING_COS)]
    def gap2(p, q):
        return (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2
    # Best rotation and direction for laying `count` ring slots over the points of `ids`.
    def align(ids, target):
        best = None
        for dir in [1, -1]:
            for o in range(DIGIT):
                e = 0
                for n in range(DIGIT):
                    e += gap2(js_at(V, ids[n]).p, target[wrap(o + dir * n, DIGIT)])
                if not best or e < best.e:
                    best = Obj(e=e, slot=lambda n, *_, o=o, dir=dir: wrap(o + dir * n, DIGIT))
        return best.slot
    onCut = align(loop, cutRing)
    for n, v in enumerate(loop):
        V[v].p = cutRing[onCut(n)]
    onDigit = align(loop, [toHand(DIGITS[0], [0.012 * c, 0.012 * RING_SIN[n], 0.0215]) for n, c in enumerate(RING_COS)])
    seat = [undefined] * DIGIT
    for n, v in enumerate(loop):
        seat[onDigit(n)] = v
    tube(seat, 0)

    # Vertices inside the thumb opening are unused; drop them.
    for a, b_2, c, d, *_ in quads:
        tris.extend([[a, b_2, c], [a, c, d]])
    used = Map()
    for t_2 in tris:
        for v in t_2:
            if not used.has(v):
                used.set(v, used.size)
    verts = [V[v] for v in [*used.keys()]]
    index = [[used.get(v) for v in t] for t in tris]
    near = [Set() for _ in verts]
    for a, b_2, c, *_ in index:
        near[a].add(b_2).add(c)
        near[b_2].add(a).add(c)
        near[c].add(a).add(b_2)
    links = [[*s] for s in near]
    fixed = Set([used.get(v) for v in [base, *grid[0]]])
    def surface(v, *_):
        return (lambda p=undefined, *_: rootField(DIGITS[v.digit], p)) if v.kind == "root" else handField
    relax(verts, links, Set([*fixed, *[used.get(v) for v in loop]]), 26, surface)
    relax(verts, links, fixed, 8, surface)
    rest = bindSkin(verts, index, links, skinWeights(verts, links, fixed, DIGITS), DIGITS)
    REST.set(form.key, rest)
    return rest

# Tangential smoothing of palm and digit roots, projected back onto the carved form.
def relax(verts, links, fixed, passes, surface):
    e = 2e-5
    g = [0, 0, 0]
    q = [0, 0, 0]
    free = [i for i in [i for i, v in enumerate(verts)] if verts[i].kind != "digit" and not fixed.has(i)]
    def pull(p, f, k):
        for i in range(3):
            put(q, 0, p[0])
            put(q, 1, p[1])
            put(q, 2, p[2])
            q[i] += e
            put(g, i, (f(q) - k) / e)
        return got if truthy(got := math.hypot(*g)) else 1
    for pass_ in irange(passes):
        def fn(i):
            v = verts[i]
            f = surface(v)
            d = [0, 0, 0]
            for k in links[i]:
                for a in range(3):
                    d[a] += div(verts[k].p[a] - v.p[a], length(links[i]))
            l = pull(v.p, f, f(v.p))
            n = div(d[0] * g[0] + d[1] * g[1] + d[2] * g[2], l * l)
            p = [x + 0.5 * (d[a] - n * g[a]) for a, x in enumerate(v.p)]
            step = clamp(div(f(p), l), -0.004, 0.004)
            return [x - div(step * g[a], l) for a, x in enumerate(p)]
        next_ = [fn(v) for v in free]
        for n, i in enumerate(free):
            verts[i].p = next_[n]

def skinWeights(verts, links, fixed, DIGITS):
    """Skin weights as harmonic fields over the surface: one per finger, one for the thumb and
    one for the palm arch, held at the digits and at the still part of the palm.
    """
    fields = [Float64Array(len(verts)) for _ in [0, 1, 2, 3, 4, 5]]
    held = [Uint8Array(len(verts)) for _ in fields]
    for i, v in pairs(verts):
        x, _, z = take(v.p, 3)
        def hold(k, w=undefined, *_):
            held[k][i] = 1
            fields[k][i] = w
        if v.kind == "digit":
            for k in range(5):
                hold(k, 1 if v.digit == k else 0)
            hold(5, 0 if v.digit == 0 else js_at(S.arch.share, v.digit - 1))
            continue
        def fn(D):
            q = toLocal(D, v.p)
            return q[2] if abs(q[0]) < 0.012 else -1
        reach = max([fn(v) for v in slice_of(DIGITS, 1)], default=-math.inf)
        if fixed.has(i) or reach < -0.014:
            for k in range(1, 5):
                hold(k, 0)
        if fixed.has(i) or x < -0.006 or z > 0.071:
            hold(0, 0)
        if fixed.has(i) or z < S.arch.z:
            hold(5, 0)
    for k_2, w in enumerate(fields):
        free = [i for i in [i for i, v in enumerate(verts)] if not js_at(held[k_2], i)]
        for pass_ in range(260):
            for i_2 in free:
                sum = 0
                for n in links[i_2]:
                    sum += w[n]
                w[i_2] += 1.5 * (div(sum, length(links[i_2])) - w[i_2])
        if k_2 < 5:
            for i_2 in free:
                w[i_2] = smooth(w[i_2])
    return fields

def rise(s, z=undefined):
    return smooth(div(s + z, 2 * z))

def bindSkin(verts, tris, links, W, DIGITS):
    def rank(v):
        return 1 + v.digit if v.kind == "digit" else 0
    order = sort([i for i, v in enumerate(verts)], lambda a, b: got if truthy(got := rank(verts[a]) - rank(verts[b]))
        else a - b)
    slot = [undefined] * len(verts)
    for i, v in enumerate(order):
        slot[v] = i
    palm = []
    digits = [[], [], [], [], []]
    for old in order:
        v = verts[old]
        if v.kind == "digit":
            x, y, s = take(v.local, 3)
            D = DIGITS[v.digit]
            l1, l2 = take(D.lengths, 2)
            digits[v.digit].extend([x, y, s, rise(s - l1, D.pip), rise(s - l1 - l2, D.dip)])
            continue
        sum = W[1][old] + W[2][old] + W[3][old] + W[4][old]
        along = toLocal(DIGITS[0], v.p)[2] - DIGITS[0].lengths[0]
        palm.extend([*v.p, W[5][old], W[0][old], min(1, sum), W[0][old] ** 2 * rise(along, DIGITS[0].pip)])
        for f in range(4):
            palm.extend([*toLocal(DIGITS[f + 1], v.p), W[f + 1][old] / sum if sum > 1e-6 else 0])
    right = Uint16Array(len(tris) * 3)
    left = Uint16Array(len(tris) * 3)
    volume = 0
    for a, b, c, *_ in tris:
        A, B, C = verts[a].p, verts[b].p, verts[c].p
        volume += A[0] * (B[1] * C[2] - B[2] * C[1]) + A[1] * (B[2] * C[0] - B[0] * C[2]) + A[2] * (B[0] * C[1] - B[1]
            * C[0])
    for i, (a, b, c, *_) in pairs(tris):
        t = [a, b, c] if volume > 0 else [a, c, b]
        right.set([js_at(slot, t[0]), js_at(slot, t[1]), js_at(slot, t[2])], i * 3)
        left.set([js_at(slot, t[0]), js_at(slot, t[2]), js_at(slot, t[1])], i * 3)
    # Vertices around the thumb root, where the skin relaxes after bending, with their neighbours.
    soft = []
    softAt = [0]
    softLinks = []
    softShare = []
    softRest = []
    softOf = fill(Int32Array(len(verts)), -1)
    for i, old_2 in enumerate(order):
        v = verts[old_2]
        t = W[0][old_2]
        # A web vertex follows two fingers at once; the second largest finger weight says how much.
        f = sort([W[k][old_2] for k in [1, 2, 3, 4]], lambda a, b: b - a)[1]
        web = 0 if v.kind == "digit" else smooth(f / 0.3) * WEB_EASE
        if v.kind == "digit" or not (t > 0.015 or web > 0.01):
            continue
        softOf[i] = len(soft)
        soft.append(i * 3)
        softShare.append(max(smooth(t / 0.12) * SKIN_EASE, web))
        # Offset of the resting vertex from the mean of its neighbours: the curvature to keep.
        for a_2 in range(3):
            softRest.append(div(fold(links[old_2], lambda m, k: m + verts[k].p[a_2], 0),
                length(links[old_2])) - v.p[a_2])
        for k in links[old_2]:
            softLinks.append(slot[k] * 3)
        softAt.append(len(softLinks))
    return freeze_data(Obj(soft=Int32Array(soft), softAt=Int32Array(softAt), softLinks=Int32Array(softLinks),
        softShare=Float64Array(softShare), softRest=Float64Array(softRest), softOf=softOf,
        origin=[Float64Array(D.o) for D in DIGITS], reach=[Float64Array([D.lengths[0],
        D.lengths[0] + D.lengths[1]]) for D in DIGITS], count=len(verts), triangles=len(tris), palm=Float64Array(palm),
        digits=[Float64Array(d) for d in digits], right=right, left=left))

# How far each relaxation pass moves the skin of the thumb root toward its neighbours.
SKIN_EASE = 0.5
WEB_EASE = 0.4
SKIN_PASSES = 3
PALM_STRIDE = 23
DIGIT_STRIDE = 5

# ── Deformation ──────────────────────────────────────────────────────────────
_Rt = Float64Array(9)
# Typed copies of the skeleton values read per vertex.
TURN = Float64Array(ABDUCTION_SIGN)
SPLAY = Float64Array(BIND)
SHARE = Float64Array(S.arch.share)
_axis = Float64Array(4)
_arch = Float64Array(8)

# Axis and angle of the thumb metacarpal relative to rest.
def thumbSwing(joints):
    thumbFrameTo(joints, _Rt)
    # Trace and skew part of Rt * bind^T, summed column by column.
    trace = 0
    x = 0
    y = 0
    z = 0
    for k in range(0, 9, 3):
        a = _Rt[k]
        b = _Rt[k + 1]
        c = _Rt[k + 2]
        p = THUMB_RAY[k]
        q = THUMB_RAY[k + 1]
        r = THUMB_RAY[k + 2]
        trace += a * p + b * q + c * r
        x += c * q - b * r
        y += a * r - c * p
        z += b * p - a * q
    angle = math.acos(max(-1, min(1, (trace - 1) / 2)))
    l = math.sqrt(x * x + y * y + z * z)
    _axis[0] = x / l if l > 1e-9 else 0
    _axis[1] = y / l if l > 1e-9 else 0
    _axis[2] = z / l if l > 1e-9 else 1
    _axis[3] = angle if l > 1e-9 else 0

def deformHand(rest, joints, arr, mirror, work=undefined):
    """Writes deformed positions for `joints` into `arr`; `mirror` is 1 (right) or -1 (left)."""
    if work is undefined:
        work = createHandWork(rest)
    out = work.points
    curve = work.curve
    softOf = rest.softOf
    softRest = rest.softRest
    o = 0
    thumbSwing(joints)
    ORIGIN = rest.origin
    REACH = rest.reach
    T0 = ORIGIN[0]
    thumbReach = REACH[0][0]
    kx = _axis[0]
    ky = _axis[1]
    kz = _axis[2]
    A = S.arch
    bend = js_at(joints, HAND_JOINT_COUNT - 1)
    for f in range(4):
        _arch[f * 2] = math.cos(bend * SHARE[f])
        _arch[f * 2 + 1] = math.sin(bend * SHARE[f])

    P = rest.palm
    i = 0
    n = 0
    while i < len(P):
        px = P[i]
        py = P[i + 1]
        pz = P[i + 2]
        x = px
        y = py
        z = pz
        w = P[i + 5]
        f = 0
        while w != 0 and f < 4:
            k = i + 7 + f * 4
            near = P[k + 3]
            if near == 0:
                f += 1
                continue
            F = js_at(ORIGIN, f + 1)
            R = BIND_RAY[f]
            J = 4 + f * 4
            t = w * joints[J]
            a = w * (TURN[f] * joints[J + 1] - SPLAY[f])
            st = math.sin(t)
            ct = math.cos(t)
            sa = math.sin(a)
            ca = math.cos(a)
            qy = P[k + 1] * ct - P[k + 2] * st
            qs = P[k + 1] * st + P[k + 2] * ct
            qx = P[k] * ca + qs * sa
            qz = qs * ca - P[k] * sa
            x += near * (F[0] + R[0] * qx + R[3] * qy + R[6] * qz - px)
            y += near * (F[1] + R[1] * qx + R[4] * qy + R[7] * qz - py)
            z += near * (F[2] + R[2] * qx + R[5] * qy + R[8] * qz - pz)
            f += 1
        if js_at(P, i + 3) != 0 and bend != 0:
            a = bend * P[i + 3]
            c = math.cos(a)
            s = math.sin(a)
            dy = y - A.y
            dz = z - A.z
            y = A.y + dy * c - dz * s
            z = A.z + dy * s + dz * c
        if js_at(P, i + 4) != 0:
            a = _axis[3] * P[i + 4]
            c = math.cos(a)
            s = math.sin(a)
            dx = px - T0[0]
            dy = py - T0[1]
            dz = pz - T0[2]
            if js_at(P, i + 6) != 0:
                # Skin near the thumb MCP already takes part of that joint's bend.
                R = THUMB_RAY
                b = P[i + 6] * joints[2]
                sn = math.sin(b)
                cs = math.cos(b)
                v = dx * R[3] + dy * R[4] + dz * R[5]
                u = dx * R[6] + dy * R[7] + dz * R[8] - thumbReach
                ev = v * (cs - 1) - u * sn
                eu = v * sn + u * (cs - 1)
                ex = R[3] * ev + R[6] * eu
                ey = R[4] * ev + R[7] * eu
                ez = R[5] * ev + R[8] * eu
                dx += ex
                dy += ey
                dz += ez
                x += ex
                y += ey
                z += ez
            g = (kx * dx + ky * dy + kz * dz) * (1 - c)
            x += dx * (c - 1) + (ky * dz - kz * dy) * s + kx * g
            y += dy * (c - 1) + (kz * dx - kx * dz) * s + ky * g
            z += dz * (c - 1) + (kx * dy - ky * dx) * s + kz * g
            m = softOf[n] * 3
            if m >= 0:
                # The resting curvature turns with the skin.
                ex = softRest[m]
                ey = js_at(softRest, m + 1)
                ez = js_at(softRest, m + 2)
                h = (kx * ex + ky * ey + kz * ez) * (1 - c)
                curve[m] = ex * c + (ky * ez - kz * ey) * s + kx * h
                curve[m + 1] = ey * c + (kz * ex - kx * ez) * s + ky * h
                curve[m + 2] = ez * c + (kx * ey - ky * ex) * s + kz * h
        out[(o := o + 1) - 1] = x
        out[(o := o + 1) - 1] = y
        out[(o := o + 1) - 1] = z
        i += PALM_STRIDE
        n += 1

    for d in range(5):
        Q = rest.digits[d]
        thumb = d == 0
        f = d - 1
        J = d * 4
        t1 = 0 if thumb else joints[J]
        a1 = 0 if thumb else TURN[f] * joints[J + 1] - SPLAY[f]
        t2 = js_at(joints, J + 2)
        t3 = js_at(joints, J + 3)
        O = ORIGIN[d]
        R = _Rt if thumb else BIND_RAY[f]
        j2 = REACH[d][0]
        j3 = REACH[d][1]
        sn1 = math.sin(t1)
        cs1 = math.cos(t1)
        sb = math.sin(a1)
        cb = math.cos(a1)
        for i in range(0, len(Q), DIGIT_STRIDE):
            x = Q[i]
            y = js_at(Q, i + 1)
            s = js_at(Q, i + 2)
            w2 = js_at(Q, i + 3)
            w3 = js_at(Q, i + 4)
            if w3 != 0:
                a = w3 * t3
                sn = math.sin(a)
                cs = math.cos(a)
                u = s - j3
                s = j3 + y * sn + u * cs
                y = y * cs - u * sn
            if w2 != 0:
                a = w2 * t2
                sn = math.sin(a)
                cs = math.cos(a)
                u = s - j2
                s = j2 + y * sn + u * cs
                y = y * cs - u * sn
            if not thumb:
                u = y * sn1 + s * cs1
                y = y * cs1 - s * sn1
                s = u * cb - x * sb
                x = x * cb + u * sb
            gx = O[0] + R[0] * x + R[3] * y + R[6] * s
            gy = O[1] + R[1] * x + R[4] * y + R[7] * s
            gz = O[2] + R[2] * x + R[5] * y + R[8] * s
            if not thumb and bend != 0:
                c = _arch[f * 2]
                sn = _arch[f * 2 + 1]
                dy = gy - A.y
                dz = gz - A.z
                gy = A.y + dy * c - dz * sn
                gz = A.z + dy * sn + dz * c
            out[(o := o + 1) - 1] = gx
            out[(o := o + 1) - 1] = gy
            out[(o := o + 1) - 1] = gz
    easeSkin(rest, out, curve)
    for i in range(0, o, 3):
        arr[i] = mirror * out[i]
        arr[i + 1] = out[i + 1]
        arr[i + 2] = out[i + 2]

def createHandWork(rest):
    """Scratch buffers of `deformHand` for one rest surface."""
    return Obj(points=Float64Array(rest.count * 3), curve=Float64Array(length(rest.softRest)))

# Skin between thumb and palm slides: a few passes pull each vertex toward its neighbours
# while keeping the resting curvature, which spreads a sharp fold over the whole web.
def easeSkin(rest, out, curve):
    soft, softAt, softLinks, softShare = rest.soft, rest.softAt, rest.softLinks, rest.softShare
    n = len(soft)
    for pass_ in range(SKIN_PASSES):
        k = 0
        m = 0
        while k < n:
            i = soft[k]
            from_ = softAt[k]
            to = js_at(softAt, k + 1)
            w = softShare[k]
            f = div(1, to - from_)
            x = 0
            y = 0
            z = 0
            for e in irange(from_, to):
                j = softLinks[e]
                x += out[j]
                y += out[j + 1]
                z += out[j + 2]
            out[i] += w * (x * f - out[i] - curve[m])
            out[i + 1] += w * (y * f - out[i + 1] - curve[m + 1])
            out[i + 2] += w * (z * f - out[i + 2] - curve[m + 2])
            k += 1
            m += 3

# Area-weighted vertex normals without temporary vectors.
def shadeHand(pos, idx, nor):
    fill(nor, 0)
    for i in range(0, len(idx), 3):
        a = idx[i] * 3
        b = idx[i + 1] * 3
        c = idx[i + 2] * 3
        ux = pos[b] - pos[a]
        uy = pos[b + 1] - pos[a + 1]
        uz = pos[b + 2] - pos[a + 2]
        vx = pos[c] - pos[a]
        vy = pos[c + 1] - pos[a + 1]
        vz = pos[c + 2] - pos[a + 2]
        nx = uy * vz - uz * vy
        ny = uz * vx - ux * vz
        nz = ux * vy - uy * vx
        nor[a] += nx
        nor[a + 1] += ny
        nor[a + 2] += nz
        nor[b] += nx
        nor[b + 1] += ny
        nor[b + 2] += nz
        nor[c] += nx
        nor[c + 1] += ny
        nor[c + 2] += nz
    for i in range(0, len(nor), 3):
        l = got if truthy(got := math.sqrt(nor[i] * nor[i] + nor[i + 1] * nor[i + 1] + nor[i + 2] * nor[i + 2])) else 1
        nor[i] /= l
        nor[i + 1] /= l
        nor[i + 2] /= l

# ── Skin material ────────────────────────────────────────────────────────────
# The stage lights bias shadow lookups 20 mm along the surface normal, which crosses the
# gaps between fingers and lights the wrong side of them. The articulated skin looks its
# shadows up a little nearer the light instead: it receives the shadow of the body and the
# room, and leaves the modelling between the fingers to diffuse shading.
SHADOW_LIFT = "\nvec3 handShadowLift( mat4 m ) {\n  vec3 w = vec3( m[ 0 ][ 3 ], m[ 1 ][ 3 ], m[ 2 ][ 3 ] );\n  vec3 z = vec3( m[ 0 ][ 2 ], m[ 1 ][ 2 ], m[ 2 ][ 2 ] );\n  return - 0.07 * normalize( dot( w, w ) > 1e-12 ? w : z );\n}\n"
SHADOW_CHUNK = replace(replace(T.ShaderChunk.shadowmap_vertex,
    "shadowWorldNormal * directionalLightShadows[ i ].shadowNormalBias",
    "handShadowLift( directionalShadowMatrix[ i ] )"), "shadowWorldNormal * spotLightShadows[ i ].shadowNormalBias",
    "handShadowLift( spotLightMatrix[ i ] )")

def liftShadows(shader=undefined, *_):
    shader.vertexShader = replace(replace(shader.vertexShader, "#include <shadowmap_pars_vertex>",
        f"#include <shadowmap_pars_vertex>{SHADOW_LIFT}"), "#include <shadowmap_vertex>", SHADOW_CHUNK)
SKINS = Map()

def skinMaterial(material):
    skin = SKINS.get(material)
    if not skin:
        skin = material.clone()
        skin.onBeforeCompile = liftShadows
        SKINS.set(material, skin)
    return skin

def buildArticulatedHand(K, end, material, side, name, resolve, form=undefined):
    """Builds one articulated hand under the wrist anchor `end`. Mirrors the mitt rig contract:
    `root`, `mitt` (the skin mesh), `side`, `shape`, `curl` and `setShape(value)`, and adds
    `contact`, `joints`, `frame` and the fingertip queries.
    """
    if form is undefined:
        form = HAND_FORM
    rest = restHand(form)
    work = createHandWork(rest)
    root = K.anchor(end, f"{text(name)}.hand")
    root.userData.nxDynamic = True
    geo = T.BufferGeometry()
    position = T.Float32BufferAttribute(Float32Array(rest.count * 3), 3)
    normal = T.Float32BufferAttribute(Float32Array(rest.count * 3), 3)
    geo.setAttribute("position", position)
    geo.setAttribute("normal", normal)
    geo.setAttribute("uv", T.Float32BufferAttribute(Float32Array(rest.count * 2), 2))
    geo.setIndex(T.BufferAttribute(rest.right if side < 0 else rest.left, 1))
    geo.boundingSphere = T.Sphere(T.Vector3(0, -0.02, 0.07), 0.13)
    skin = K.solid(K.mesh(root, geo, skinMaterial(material)))
    skin.name = f"{text(name)}.skin"
    skin.userData.nxDynamicGeometry = True
    skin.userData.nxNoBake = True
    skin.frustumCulled = False

    joints = createHandJoints()
    next_ = createHandJoints()
    contact = [0.1, 0.1, 0.1]
    frame = createHandFrame(form)
    pad = Float64Array(3)
    meta = Float64Array(9)
    wrist = Float64Array(2)
    posed = False
    rig = Obj(root=root, mitt=skin, side=side, articulated=True, form=form, shape=None, curl=0.1, joints=joints,
        contact=contact, frame=frame)

    def setShape(value, *_):
        nonlocal posed
        p = resolve(value)
        rig.shape = p
        handMetaTo(p, meta)
        rig.curl = meta[0]
        if not posed or js_at(meta, 4) != js_at(wrist, 0) or js_at(meta, 5) != js_at(wrist, 1):
            wrist[0] = meta[4]
            wrist[1] = meta[5]
            root.rotation.set(wrist[0], -side * wrist[1], 0)
        readHandShape(p, next_, contact)
        contact[0] *= -side
        # Shapes are blended for the default form; fuller or slimmer fingers get their own clearance.
        if form != HAND_FORM:
            clearThumb(next_, form)
        same = posed
        i = 0
        while same and i < HAND_JOINT_COUNT:
            same = js_at(next_, i) == js_at(joints, i)
            i += 1
        if same:
            return
        joints.set(next_)
        posed = True
        solveHandFrame(joints, frame)
        deformHand(rest, joints, position.array, -side, work)
        shadeHand(position.array, geo.index.array, normal.array)
        position.needsUpdate = True
        normal.needsUpdate = True
    rig.setShape = setShape

    # Fingertip pad of `digit` (0 thumb ... 4 little) in the hand root frame.
    def padPoint(digit, out, *_):
        fingertipPadTo(frame, digit, pad)
        return out.set(-side * pad[0], pad[1], pad[2])
    rig.padPoint = padPoint

    rig.setShape("relaxed")
    return rig

def handMeshStats(form=undefined):
    """Vertex and triangle counts of the shared hand surface."""
    if form is undefined:
        form = HAND_FORM
    rest = restHand(form)
    return Obj(vertices=rest.count, triangles=rest.triangles, meshes=1)

