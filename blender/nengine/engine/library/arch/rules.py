# SPDX-License-Identifier: MIT
# Translated from src/library/arch/rules.js. Do not edit.
"""NEngine Architectural Proportion Rules (Pure Data & Geometry, No Rendering Dependency)

  1. `ARCH_SOURCES`, `rule`        : citations and the provenance of every proportion
  2. `COLUMN_ORDERS`, ...          : height to diameter, diminution, entasis, spacing
  3. `archCurve`, `ARCH_PROFILES`  : arches built from true circular arcs, with offsets
  4. `STAIR_LIMITS`, `stairPlan`   : rise and going by class, straight and winding flights
  5. `TATAMI`, `tatamiLayout`      : mat modules and arrangements without four-corner joints
  6. `ARCH_RULE_CODES`, `checkArch`: the checks behind `auditArchitecture`

Metres and radians throughout. A quantity is `{ value, lo, hi, basis, src }` as in the physical
registry; `unverified: true` marks a working proportion for which no measured source was read.
"""
import math
from ...js import (Int16Array, Obj, RangeError, Set, at as js_at, default, div, fields, fill as js_fill, fold,
    freeze_data, get, has_own, irange, iround, is_finite, is_number, join, keys, map_with, merge, nil, pairs, pop, push,
    rem, replace, reverse, slice_of, take, text, truthy, undefined)
PI = math.pi

def deepFreeze(value):
    return freeze_data(value, True)

def need(value, label, fn=undefined):
    if not is_number(value) or not is_finite(value) or value <= 0:
        raise RangeError(f"{text(fn)}: {text(label)} must be finite and positive (got {text(value)})")
    return value

def pick(table, key=undefined, fn=undefined, what=undefined):
    if not has_own(table, key):
        raise RangeError(f"{text(fn)}: unknown {text(what)} \"{text(key)}\" (expected one of: {join(keys(table), ", ")})")
    return table[key]

# ── 1. Provenance ────────────────────────────────────────────────────────────
# Citations used by the kit beyond the shared registry; pass as `sources` to `validateVariant`.
ARCH_SOURCES = freeze_data(Obj(GEOMETRY="Derived from the stated geometric construction",
    JAANUS_KYOMA="JAANUS, Columbia University, \"kyoma\" (Kyoto bay of 6.5 shaku)",
    JAANUS_KAMOI="JAANUS, Columbia University, \"kamoi\" (lintel over sliding doors)",
    WASHITSU="Wikipedia, \"Washitsu\" (common room sizes in mats)", STOA_ATTALOS="Wikipedia, \"Stoa of Attalos\"",
    KARNAK="Digital Karnak, University of California, \"Hypostyle Hall\" (column heights and capitals)",
    PERSIAN_COLUMN="Wikipedia, \"Persian column\"", HAGIA_SOPHIA="Wikipedia, \"Hagia Sophia\"",
    PANTHEON="Wikipedia, \"Pantheon, Rome\"", LIONS_COURT="Wikipedia, \"Court of the Lions\"",
    FONTENAY="Wikipedia, \"Abbey of Fontenay\"", AMIENS="Wikipedia, \"Amiens Cathedral\"", IWAN="Wikipedia, \"Iwan\"",
    SULEYMANIYE="Wikipedia, \"Suleymaniye Mosque\"", RAISED_FLOOR="Wikipedia, \"Raised floor\"",
    SAWTOOTH="Wikipedia, \"Saw-tooth roof\"", ST_PANCRAS="Wikipedia, \"St Pancras railway station\"",
    CRYSTAL_PALACE="Wikipedia, \"The Crystal Palace\"", BARCELONA="Wikipedia, \"Barcelona Pavilion\"",
    BARBICAN="Wikipedia, \"Barbican Estate\"", EAMES="Wikipedia, \"Eames House\"", SIHEYUAN="Wikipedia, \"Siheyuan\"",
    VARENGEVILLE="The Metropolitan Museum of Art, 63.228.1, boiserie from the Hotel de Varengeville"))

def rule(value, lo, hi=undefined, basis=undefined, src=undefined, extra=undefined):
    """A proportion with its plausible spread, provenance class and source key."""
    if extra is undefined:
        extra = Obj()
    return merge(Obj(value=value, lo=lo, hi=hi, basis=basis, src=src), extra)

def guess(value, lo, hi):
    return rule(value, lo, hi, "assumed", "ASSUMED", Obj(unverified=True))

def vitruvius(value, lo=undefined, hi=undefined):
    if lo is undefined:
        lo = value
    if hi is undefined:
        hi = value
    return rule(value, lo, hi, "spec", "VITRUVIUS")

# Roman foot in metres, for the treatise rules stated in feet.
ROMAN_FOOT = 0.296

# ── 2. Columns ───────────────────────────────────────────────────────────────
# Supports by order. Lengths are in lower diameters `D`.
#   ratio     total height, base and capital included
#   gap       clear intercolumniation, in D, that the usual lintel or arch can cross
#   taper     upper over lower diameter; `vitruvius` applies the diminution table
#   entasis   greatest swelling over the straight taper, in lower radii
#   base, capital   heights; `abacus` breadth of the topmost block
COLUMN_ORDERS = deepFreeze(Obj(doric=Obj(ratio=vitruvius(7, 5.5, 8), gap=vitruvius(3, 1.25, 3.1), taper="vitruvius",
    entasis=0.02, flutes=20, base=0, capital=0.5, abacus=13 / 12, material="statuary"), ionic=Obj(ratio=vitruvius(9, 8,
    10), gap=vitruvius(2.25, 1.5, 3.1), taper="vitruvius", entasis=0.018, flutes=24, base=0.5, capital=0.5,
    abacus=19 / 18, material="statuary"), corinthian=Obj(ratio=rule(div(29, 3), 8.6, 10.7, "calc", "VITRUVIUS"),
    gap=vitruvius(2.25, 1.5, 3.1), taper="vitruvius", entasis=0.018, flutes=24, base=0.5, capital=1,
    abacus=math.sqrt(2), material="statuary"), tuscan=Obj(ratio=vitruvius(7, 6, 8), gap=vitruvius(3, 1.5, 4.5),
    taper=0.75, entasis=0.03, flutes=0, base=0.5, capital=0.5, abacus=1, material="travertine"),
    papyrus_bud=Obj(ratio=rule(5.4, 4.2, 6.5, "est", "KARNAK"), gap=guess(1.1, 0.7, 1.8), taper=0.86, entasis=0,
    flutes=0, base=0.16, capital=1.15, abacus=0.86, material="sandstone"), papyrus_bell=Obj(ratio=rule(6.2, 5, 7, "est",
    "KARNAK"), gap=guess(1.4, 0.8, 2.2), taper=0.9, entasis=0, flutes=0, base=0.16, capital=1.1, abacus=0.92,
    material="sandstone"), persian=Obj(ratio=guess(11.5, 9.5, 13), gap=guess(3.6, 2.5, 5), taper=0.88, entasis=0,
    flutes=32, base=0.85, capital=3, abacus=2.5, material="limestone"), byzantine=Obj(ratio=guess(7.6, 6, 9.5),
    gap=guess(3, 2, 4.5), taper=0.86, entasis=0.02, flutes=0, base=0.4, capital=1.25, abacus=1.62, material="statuary"),
    nasrid=Obj(ratio=guess(12.5, 9.5, 15), gap=guess(4.5, 3, 9), taper=1, entasis=0, flutes=0, base=0.6, capital=2.5,
    abacus=1.85, material="statuary"), romanesque=Obj(ratio=guess(4.6, 3, 6.5), gap=guess(1.8, 1.2, 3.5), taper=1,
    entasis=0, flutes=0, base=0.42, capital=0.95, abacus=1.36, material="limestone"), colonnette=Obj(ratio=guess(7.8,
    5.5, 11), gap=guess(3.5, 2, 6), taper=1, entasis=0, flutes=0, base=0.42, capital=0.95, abacus=1.36,
    material="limestone"), gothic=Obj(ratio=guess(6.5, 3.5, 12), gap=guess(3, 1.8, 6), taper=1, entasis=0, flutes=0,
    base=0.62, capital=0.42, abacus=1.32, material="limestone"), timber=Obj(ratio=guess(10, 7.5, 14), gap=guess(8, 4,
    13), taper=0.94, entasis=0.012, flutes=0, base=0.34, capital=1.75, abacus=3.6, material="cypress"),
    cast_iron=Obj(ratio=guess(20, 14, 30), gap=guess(16, 8, 45), taper=0.86, entasis=0, flutes=0, base=1.8, capital=1.2,
    abacus=1.9, material="iron"), pilotis=Obj(ratio=guess(9, 5, 16), gap=guess(12, 5, 20), taper=1, entasis=0, flutes=0,
    base=0, capital=0, abacus=1, material="concrete"), mushroom=Obj(ratio=guess(7, 4.5, 14), gap=guess(9, 4, 14),
    taper=1, entasis=0, flutes=0, base=0, capital=1.35, abacus=4.2, material="concrete"), cruciform=Obj(ratio=guess(18,
    14, 24), gap=guess(36, 20, 45), taper=1, entasis=0, flutes=0, base=0, capital=0, abacus=1, material="chrome")))

# Vitruvian spacing classes: clear gap and column height, both in lower diameters.
INTERCOLUMNIATION = deepFreeze(Obj(pycnostyle=Obj(gap=vitruvius(1.5), ratio=vitruvius(10)),
    systyle=Obj(gap=vitruvius(2), ratio=vitruvius(9.5)), eustyle=Obj(gap=vitruvius(2.25), centre=vitruvius(3),
    ratio=vitruvius(9.5)), diastyle=Obj(gap=vitruvius(3), ratio=vitruvius(8.5)), 
# The widest class carries timber beams, so its upper bound is a choice rather than a rule.
araeostyle=Obj(gap=rule(3.5, 3, 4.5, "assumed", "VITRUVIUS", Obj(unverified=True)), ratio=vitruvius(8))))

# Clear gap in diameters that a stone lintel may bridge; timber, iron and arches go further.
STONE_LINTEL_GAP = deepFreeze(rule(2.25, 1.25, 3.1, "spec", "VITRUVIUS"))

def shaftDiminution(height):
    """Upper over lower shaft diameter for a column of `height` metres (Vitruvius III.3.12)."""
    feet = need(height, "height", "shaftDiminution") / ROMAN_FOOT
    if feet <= 15:
        return div(5, 6)
    if feet <= 20:
        return 5.5 / 6.5
    if feet <= 30:
        return div(6, 7)
    if feet <= 40:
        return 6.5 / 7.5
    return div(7, 8)

def shaftRadius(t, foot, neck, entasis=0):
    """Shaft radius at `t` from foot (0) to neck (1): straight taper plus a shallow entasis."""
    return foot + (neck - foot) * t + entasis * foot * 4 * t * (1 - t)

def columnOrder(order):
    return pick(COLUMN_ORDERS, order, "columnOrder", "order")

def columnSize(order, opts=undefined):
    """Resolves `{ diameter, height, ratio }` from whichever of the two dimensions is given."""
    diameter, height, ratio = fields(opts, diameter=None, height=None, ratio=None)
    spec = columnOrder(order)
    k = (div(height, diameter) if diameter and height else spec.ratio.value) if nil(ratio) else ratio
    if nil(diameter) and nil(height):
        raise RangeError("columnSize: give a diameter or a height")
    d = div(need(height, "height", "columnSize"), k) if nil(diameter) else diameter
    return Obj(diameter=need(d, "diameter", "columnSize"), height=default(height, d * k), ratio=k)

def axialSpacing(diameter, spacing):
    """Axis-to-axis spacing for a spacing class name or a clear gap in diameters."""
    gap = spacing if is_number(spacing) else pick(INTERCOLUMNIATION, spacing, "axialSpacing", "spacing class").gap.value
    return need(diameter, "diameter", "axialSpacing") * (1 + gap)

# Two arcs of radius `r` struck from the springing line, meeting on the axis.
def pointed(half, r):
    cx = r - half
    return [Obj(cx=cx, cy=0, r=r, a0=PI, a1=PI - math.acos(div(cx, r)), side=1)]

# Small haunch arcs from the springing line, then long arcs struck from below it.
def fourCentred(half, haunch, turn, reach):
    r1 = half * haunch
    c1 = -(half - r1)
    r2 = half * reach
    cx = c1 + (r2 - r1) * math.cos(turn)
    cy = -(r2 - r1) * math.sin(turn)
    if cx <= 0:
        raise RangeError("fourCentred: the upper arcs must cross the axis")
    return [Obj(cx=c1, cy=0, r=r1, a0=PI, a1=PI - turn, side=1), Obj(cx=cx, cy=cy, r=r2, a0=PI - turn,
        a1=PI - math.acos(div(cx, r2)), side=1)]

# ── 3. Arches ────────────────────────────────────────────────────────────────
# Arch families. `build(half, opts)` returns the left half as arcs from the springing to the
# crown: `{ cx, cy, r, a0, a1, side }`, angles about `+X`, `side` +1 where the arc bulges out
# of the opening and -1 on the reversed upper sweep of an ogee.
def build(h=undefined, opts=undefined, *_):
    rise = opts.rise
    r = div(h * h + rise * rise, 2 * rise)
    return [Obj(cx=0, cy=rise - r, r=r, a0=math.atan2(r - rise, -float(h)), a1=PI / 2, side=1)]

def build_2(h=undefined, opts=undefined, *_):
    sharpness = opts.sharpness
    if sharpness is undefined:
        sharpness = 1.66
    return pointed(h, 2 * h * sharpness)

def build_3(h=undefined, opts=undefined, *_):
    sharpness = opts.sharpness
    if sharpness is undefined:
        sharpness = 0.76
    return pointed(h, 2 * h * sharpness)

def build_4(h=undefined, opts=undefined, *_):
    lift = opts.lift
    if lift is undefined:
        lift = 0.4
    r = div(h, math.sqrt(1 - lift * lift))
    return [Obj(cx=0, cy=lift * r, r=r, a0=PI + math.asin(lift), a1=PI / 2, side=1)]

def build_5(h=undefined, opts=undefined, *_):
    turn, sweep = fields(opts, turn=0.92, sweep=2.1)
    r2 = max(h * sweep, div(h * math.cos(turn), 1 - math.cos(turn)) * 1.02)
    cx = -(h + r2) * math.cos(turn)
    cy = (h + r2) * math.sin(turn)
    return [Obj(cx=0, cy=0, r=h, a0=PI, a1=PI - turn, side=1), Obj(cx=cx, cy=cy, r=r2, a0=-turn, a1=-math.acos(div(-cx,
        r2)), side=-1)]
ARCH_PROFILES = deepFreeze(Obj(round=Obj(label="Round", eraStart=-400, eraEnd=None, rise=rule(0.5, 0.5, 0.5, "calc",
    "GEOMETRY"), build=lambda h=undefined, *_: [Obj(cx=0, cy=0, r=h, a0=PI, a1=PI / 2, side=1)]),
    segmental=Obj(label="Segmental", eraStart=-400, eraEnd=None, rise=rule(0.18, 0.08, 0.45, "calc", "GEOMETRY"),
    build=build), equilateral=Obj(label="Equilateral pointed", eraStart=1140, eraEnd=None, rise=rule(math.sqrt(3) / 2,
    0.86, 0.87, "calc", "GEOMETRY"), build=lambda h=undefined, *_: pointed(h, 2 * h)), lancet=Obj(label="Lancet",
    eraStart=1180, eraEnd=None, rise=rule(1.19, 0.95, 2.2, "calc", "GEOMETRY"), build=build_2),
    drop=Obj(label="Drop pointed", eraStart=750, eraEnd=None, rise=rule(0.71, 0.52, 0.86, "calc", "GEOMETRY"),
    build=build_3), horseshoe=Obj(label="Horseshoe", eraStart=700, eraEnd=1500, rise=rule(0.87, 0.6, 1.1, "calc",
    "GEOMETRY"), 
# The centre stands above the springing by `lift` of the radius, so the jambs pinch in.
build=build_4), ogee=Obj(label="Ogee", eraStart=1300, eraEnd=1550, rise=rule(0.78, 0.6, 1.05, "calc",
    "GEOMETRY"), build=build_5), tudor=Obj(label="Tudor", eraStart=1450, eraEnd=1620, rise=rule(0.28, 0.22, 0.36,
    "calc", "GEOMETRY"), build=lambda h=undefined, *_: fourCentred(h, 0.4, 1.12, 2.2)),
    keel=Obj(label="Four-centred keel", eraStart=830, eraEnd=1750, rise=rule(0.56, 0.42, 0.72, "calc",
    "GEOMETRY"), build=lambda h=undefined, *_: fourCentred(h, 0.86, 0.95, 2.1))))

def archCurve(profile, span, opts=undefined):
    """Intrados of an arch over `span`: `points` run from the left springing `[-span/2, 0]` over the
    crown to the right, `normals` point out of the opening. `rise`, `maxHalf` (a horseshoe swells
    past its jambs), the left-half `arcs` and `offset(d)`, the concentric curve `d` outside it with
    its own crown mitre and its feet on the springing line.
    """
    if opts is undefined:
        opts = Obj()
    spec = pick(ARCH_PROFILES, profile, "archCurve", "arch profile")
    half = need(span, "span", "archCurve") / 2
    segments = max(4, iround(default(opts.segments, 24)))
    rise = spec.rise.value * span if nil(opts.rise) else opts.rise
    if profile == "segmental" and not (rise > 0 and rise <= half):
        raise RangeError("archCurve: a segmental rise must lie in (0, span/2]")
    arcs = spec.build(half, merge(opts, rise=rise))
    total = fold(arcs, lambda s, a: s + abs(a.a1 - a.a0) * a.r, 0)
    left = []
    for i, arc in pairs(arcs):
        n = max(2, iround(segments / 2 * div(abs(arc.a1 - arc.a0) * arc.r, total)))
        for k in range(1 if i else 0, n + 1):
            a = arc.a0 + (arc.a1 - arc.a0) * k / n
            left.append(Obj(arc=i, a=a, x=arc.cx + arc.r * math.cos(a), y=arc.cy + arc.r * math.sin(a),
                nx=arc.side * math.cos(a), ny=arc.side * math.sin(a)))
    left[0].x = -half
    left[0].y = 0
    crown = left[len(left) - 1]
    crown.x = 0
    def mirror(list_):
        return [*list_, *[[-x, y] for x, y, *_ in reverse(slice_of(list_, 0, -1))]]

    def offset(d, *_):
        if d == 0:
            return mirror([[p.x, p.y] for p in left])
        last = arcs[len(arcs) - 1]
        reach = last.r + last.side * d
        # A reversed upper sweep would throw its mitre far up the axis; blunt it to a finial.
        apex = [0, min(last.cy + last.side * math.sqrt(max(0, reach * reach - last.cx * last.cx)), crown.y + 1.9 * d)]
        def fn(p, i):
            if i == len(left) - 1:
                return apex
            if i == 0:
                r = arcs[0].r + d
                return [arcs[0].cx - math.sqrt(max(0, r * r - arcs[0].cy * arcs[0].cy)), 0]
            return [p.x + p.nx * d, p.y + p.ny * d]
        out = map_with(left, fn)
        # Past the mitre the two sides would cross; hold those points on the crown.
        i = 1
        while i < len(out) - 1:
            if out[i][0] > -1e-9 or out[i][1] > apex[1]:
                out[i] = [min(out[i][0], -1e-9), apex[1]]
            i += 1
        return mirror(out)
    points = mirror([[p.x, p.y] for p in left])
    normals = [*[[p.nx, p.ny] for p in left[0:-1]], [0, 1], *[[-p.nx, p.ny] for p in reverse(left[0:-1])]]
    return Obj(profile=profile, span=span, rise=crown.y, half=half, maxHalf=max([abs(p[0]) for p in points],
        default=-math.inf), arcs=arcs, points=points, normals=normals, offset=offset)

def archResidual(curve):
    """Largest distance from the sampled curve to the circles it claims to be struck from."""
    worst = 0
    for x, y, *_ in curve.points:
        lx = -abs(x)
        worst = max(worst, min([abs(math.hypot(lx - a.cx, y - a.cy) - a.r) for a in curve.arcs], default=math.inf))
    return worst

# ── 4. Stairs ────────────────────────────────────────────────────────────────
# Rise and going limits by class; `pace` bounds twice the rise plus the going.
STAIR_LIMITS = deepFreeze(Obj(private=Obj(rise=[0.15, 0.22], going=[0.22, 0.3], pace=[0.55, 0.7], basis="spec",
    src="ADK2013"), general=Obj(rise=[0.15, 0.17], going=[0.25, 0.4], pace=[0.55, 0.7], basis="spec", src="ADK2013"), 
# Nine to ten Roman inches by one and a half to two feet.
temple=Obj(rise=[0.215, 0.25], going=[0.44, 0.6], pace=[0.87, 1.1], basis="spec",
    src="VITRUVIUS"), monumental=Obj(rise=[0.1, 0.18], going=[0.3, 0.7], pace=[0.55, 0.95], basis="assumed",
    src="ASSUMED", unverified=True), veranda=Obj(rise=[0.15, 0.42], going=[0.24, 0.8], pace=[0.55, 1.6],
    basis="assumed", src="ASSUMED", unverified=True)))

def stairPlan(height, opts=undefined):
    """Step count and exact rise for a climb of `height`, aiming at the middle of its class."""
    cls, steps, going = fields(opts, cls="general", steps=None, going=None)
    lim = pick(STAIR_LIMITS, cls, "stairPlan", "stair class")
    need(height, "height", "stairPlan")
    target = (lim.rise[0] + lim.rise[1]) / 2
    n = max(1, math.ceil(div(height, lim.rise[1]) - 1e-9), iround(div(height, target))) if nil(steps) else steps
    rise = div(height, n)
    g = min(lim.going[1], max(lim.going[0], (lim.pace[0] + lim.pace[1]) / 2 - 2 * rise)) if nil(going) else going
    return Obj(cls=cls, steps=n, rise=rise, going=g)

# ── 5. Tatami ────────────────────────────────────────────────────────────────
# Mat sizes: `long` by `short`, always two to one within the border allowance.
TATAMI = deepFreeze(Obj(general=Obj(long=1.82, short=0.91, thickness=0.05, basis="spec", src="JAANUS"),
    kyoto=Obj(long=1.91, short=0.955, thickness=0.05, basis="spec", src="JAANUS")))
# Clear height under the sliding-door lintel and its thickness.
KAMOI = deepFreeze(Obj(height=rule(1.76, 1.7, 2, "assumed", "ASSUMED", Obj(unverified=True)), thickness=rule(0.06, 0.04,
    0.6, "spec", "JAANUS_KAMOI")))
# Room sizes in mats as `[columns, rows]` of half mats.
TATAMI_ROOMS = deepFreeze(Obj({"3": [3, 2], "4.5": [3, 3], "6": [4, 3], "8": [4, 4], "10": [5, 4], "12": [6, 4],
    "15": [6, 5]}))

def tatamiLayout(mats):
    """Auspicious arrangement for a room of `mats`: rectangles `{ c, r, w, h }` in half mats, with no
    point where four mats meet. Deterministic search; an odd half mat goes to the centre.
    """
    cols, rows = take(pick(TATAMI_ROOMS, mats, "tatamiLayout", "room size"), 2)
    cell = js_fill(Int16Array(cols * rows), -1)
    out = []
    if truthy(rem(cols * rows, 2)):
        c = int((cols - 1) / 2)
        r = int((rows - 1) / 2)
        cell[r * cols + c] = 0
        out.append(Obj(c=c, r=r, w=1, h=1))
    def at(c=undefined, r=undefined, *_):
        return -2 if c < 0 or r < 0 or c >= cols or r >= rows else cell[r * cols + c]
    # Four different mats around an inner point is the joint the arrangement must avoid.
    def crossed(c, r):
        q = [at(c - 1, r - 1), at(c, r - 1), at(c - 1, r), at(c, r)]
        return all(v >= 0 for v in q) and Set(q).size == 4
    def fill(w=undefined, h=undefined, c=undefined, r=undefined, id=undefined):
        for j in irange(h):
            for i in irange(w):
                cell[(r + j) * cols + c + i] = id
    def place(k=undefined, *_):
        while k < cols * rows and js_at(cell, k) != -1:
            k += 1
        if k == cols * rows:
            return True
        c = rem(k, cols)
        r = div(k - c, cols)
        tries = [[1, 2], [2, 1]] if truthy(rem(c + r, 2)) else [[2, 1], [1, 2]]
        for w, h, *_ in tries:
            if at(c + w - 1, r + h - 1) != -1:
                continue
            id = len(out)
            fill(w, h, c, r, id)
            good = True
            j = 0
            while j <= h and good:
                i = 0
                while i <= w and good:
                    if crossed(c + i, r + j):
                        good = False
                    i += 1
                j += 1
            if good:
                out.append(Obj(c=c, r=r, w=w, h=h))
                if place(k):
                    return True
                pop(out)
            fill(w, h, c, r, -1)
        return False
    if not place(0):
        raise RangeError(f"tatamiLayout: no arrangement of {text(mats)} mats")
    return Obj(cols=cols, rows=rows, mats=out)

def tatamiFaults(opts):
    """Points where four mats meet, and mats that leave the grid, overlap, or break the 2:1 module."""
    cols, rows, mats = opts.cols, opts.rows, opts.mats
    faults = []
    cell = js_fill(Int16Array(cols * rows), -1)
    for id, item in pairs(mats):
        c, r, w, h = item.c, item.r, item.w, item.h
        full = max(w, h) == 2 and min(w, h) == 1
        if not full and not (w == 1 and h == 1):
            faults.append(Obj(code="MODULE", at=[c, r]))
        for j in irange(r, r + h):
            for i in irange(c, c + w):
                if i < 0 or j < 0 or i >= cols or j >= rows or js_at(cell, j * cols + i) != -1:
                    faults.append(Obj(code="OVERLAP", at=[i, j]))
                else:
                    cell[j * cols + i] = id
    for v in cell:
        if v == -1:
            faults.append(Obj(code="GAP"))
            break
    for r in irange(1, rows):
        for c in irange(1, cols):
            if Set([js_at(cell, (r - 1) * cols + c - 1), js_at(cell, (r - 1) * cols + c), js_at(cell, r * cols + c - 1),
                    cell[r * cols + c]]).size == 4:
                faults.append(Obj(code="FOUR_CORNERS", at=[c, r]))
    return faults

# ── 6. Checks ────────────────────────────────────────────────────────────────
ARCH_RULE_CODES = freeze_data(["COLUMN_SLENDERNESS", "COLUMN_SPACING", "ARCH_GEOMETRY", "STAIR_RISE_GOING",
    "TATAMI_MODULE", "ERA_MISMATCH"])

def outside(v, lo=undefined, hi=undefined, slack=1e-6):
    return v < lo - slack or v > hi + slack

def fmt(v):
    return div(iround(v * 1000), 1000)

def checkArch(record, id=undefined):
    """Checks one `userData.arch` record and returns its violations. Records come from the kit:
    `{ kind: 'column', order, diameter, height }`, `{ kind: 'spacing', gap, limit }`,
    `{ kind: 'arch', profile, span, rise, points, opts }`, `{ kind: 'stair', cls, rise, going }`,
    `{ kind: 'tatami', module, long, short, layout }`.
    """
    if id is undefined:
        id = get(record, "kind")
    out = []
    def fail(code, message=undefined, measured=undefined, required=undefined, suggestedFix=undefined, *_):
        return push(out, Obj(code=code, id=id, measured=measured, required=required,
            message=f"{text(id)}: {text(message)}", suggestedFix=suggestedFix))
    if record.kind == "column":
        ratio = columnOrder(record.order).ratio
        k = div(record.height, record.diameter)
        if outside(k, ratio.lo, ratio.hi, 1e-4):
            fail("COLUMN_SLENDERNESS", f"{text(record.order)} column is {text(fmt(k))} diameters tall", fmt(k),
                [ratio.lo, ratio.hi], Obj(action="resize", diameter=fmt(div(record.height, ratio.value))))
    elif record.kind == "spacing":
        lo, hi = take(record.limit, 2)
        if outside(record.gap, lo, hi, 1e-4):
            fail("COLUMN_SPACING", f"clear gap is {text(fmt(record.gap))} diameters", fmt(record.gap), [lo, hi],
                Obj(action="respace", gap=fmt(min(hi, max(lo, record.gap)))))
    elif record.kind == "arch":
        curve = archCurve(record.profile, record.span, record.opts)
        residual = archResidual(merge(curve, points=record.points)) if truthy(record.points) else 0
        src = ARCH_PROFILES[record.profile].rise
        lo, hi = src.lo, src.hi
        k = div(record.rise, record.span)
        if residual > 1e-4:
            fail("ARCH_GEOMETRY", f"{text(record.profile)} arch strays {text(fmt(residual))} m from its circles",
                fmt(residual), 1e-4, Obj(action="rebuild", profile=record.profile))
        elif abs(record.rise - curve.rise) > 1e-4:
            fail("ARCH_GEOMETRY", f"rise {text(fmt(record.rise))} m does not follow from the construction",
                fmt(record.rise), fmt(curve.rise), Obj(action="rebuild", profile=record.profile))
        elif outside(k, lo, hi, 0.005):
            fail("ARCH_GEOMETRY", f"rises {text(fmt(k))} of its span", fmt(k), [lo, hi], Obj(action="chooseProfile"))
    elif record.kind == "stair":
        lim = pick(STAIR_LIMITS, record.cls, "checkArch", "stair class")
        pace = 2 * record.rise + record.going
        for name, v, (lo, hi, *_) in [["rise", record.rise, lim.rise], ["going", record.going, lim.going], ["pace",
                pace, lim.pace]]:
            if outside(v, lo, hi, 1e-4):
                fail("STAIR_RISE_GOING", f"{text(name)} {text(fmt(v))} m is outside the {text(record.cls)} range",
                    fmt(v), [lo, hi], merge(Obj(action="replan"), stairPlan(record.rise * (record.steps
                    if truthy(record.steps) else 1), Obj(cls=record.cls))))
    elif record.kind == "tatami":
        mat = pick(TATAMI, record.module, "checkArch", "mat module")
        if abs(record.long - mat.long) > 0.012 or abs(record.short - mat.short) > 0.012:
            fail("TATAMI_MODULE",
                f"mat {text(fmt(record.long))} x {text(fmt(record.short))} m is off the {text(record.module)} module",
                [record.long, record.short], [mat.long, mat.short], Obj(action="resize", long=mat.long,
                short=mat.short))
        for f in tatamiFaults(record.layout):
            fail("TATAMI_MODULE", f"{text(replace(f.code.lower(), "_", " "))} at {text(default(f.at, "the grid"))}",
                f.code, "none", Obj(action="relayout"))
    return out

def erasOverlap(a, b):
    """Whether two year ranges share a year; `null` ends are open."""
    return a[0] <= default(js_at(b, 1), math.inf) and b[0] <= default(js_at(a, 1), math.inf)

def eraIntersection(ranges):
    """Common years of several ranges, or `null` when they never coexist."""
    lo = -math.inf
    hi = math.inf
    for item in ranges:
        a, b = take(item, 2)
        lo = max(lo, a)
        hi = min(hi, default(b, math.inf))
    return [lo, hi if is_finite(hi) else None] if lo <= hi else None

