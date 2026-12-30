# SPDX-License-Identifier: MIT
# Translated from src/library/terrain/kit.js. Do not edit.
"""Shared plumbing of the terrain parts: sources, ground tones, angles of repose, walking limits,
height fields and the layered solids built from them. See `terrain.js` for the part contract.

A height field is sampled once on a grid. `heightAt` interpolates the same triangles the mesh
is made of, so a foot placed by it meets the drawn ground and not a formula behind it. Layers
(snow, turf, a trodden path) are fields of their own that rise above the ground where they show
and dip under it elsewhere, which gives them a clean natural edge without any texture.
"""
import math
from ...js import (Float64Array, Obj, RangeError, Uint8Array, at as js_at, div, entries, fields, freeze_data, has_own,
    includes, irange, iround, is_finite, is_number, is_object, join, keys as js_keys, length, map_with, merge, nil,
    take, text, truthy, undefined)
from ..common import uid, seat, expose, solidSpan
from ...validation.spatial_tags import tagFurniture, tagSurface
from ..arch.parts import archMaterial
from ..arch.geometry import concat, emit, loft, scatter

TAU = 2 * math.pi
abs_ = abs
atan2 = math.atan2
cos = math.cos
floor = math.floor
hypot = math.hypot
max_ = max
min_ = min
round = iround
sin = math.sin
sqrt = math.sqrt

def lerp(a=undefined, b=undefined, t=undefined):
    return a + (b - a) * t

def clamp(v, a=undefined, b=undefined):
    if a is undefined:
        a = 0
    if b is undefined:
        b = 1
    return min_(b, max_(a, v))

def smooth(a, b=undefined, v=undefined):
    u = clamp(div(v - a, b - a))
    return u * u * (3 - 2 * u)

def range_(n=undefined, f=undefined, *_):
    return [f(i) for i in irange(n)]

# ── Provenance ───────────────────────────────────────────────────────────────
# Citations behind the terrain and shelter dimensions, beyond the shared registry.
TERRAIN_SOURCES = freeze_data(Obj(REPOSE="Wikipedia, \"Angle of repose\" (sand, gravel, crushed stone, soil, snow)",
    DUNES_NPS="US National Park Service, \"Aeolian (Dunes) Landforms\" (windward slope, crest, slip face)",
    DUNES_USGS="US Geological Survey, \"Types of Dunes\" (crescentic dune, slip face on the concave side)",
    SAND_RIPPLES="Charru, Andreotti and Claudin (2013), \"Sand Ripples and Dunes\", Annual Review of Fluid Mechanics 45",
    YURT_HEIGHT="National Geographic, \"Yurt\" (a little over two metres, with a domed top rising one more)",
    YURT_CALC="Mueller R. K., \"Yurt Notes & Calculator\" (crown share of the diameter, roof slope)",
    BAZAAR="Wikipedia, \"Grand Bazaar, Istanbul\" (stall width and depth, bedesten on eight piers)",
    RYOANJI="Wikipedia, \"Ryoan-ji\" (25 by 10 m, fifteen stones in groups of 5, 3, 3, 2 and 2)",
    LIONS_COURT="Wikipedia, \"Court of the Lions\" (28.7 by 15.6 m, four rills to a central basin)",
    ADK2013="Approved Document K (2013), stair rise and going",
    VITRUVIUS="Vitruvius, The Ten Books on Architecture, trans. Morgan (1914)",
    ASSUMED="Working proportion for which no measured source was read"))

def q(value, lo=undefined, hi=undefined, basis=undefined, src=undefined, extra=undefined, *_):
    if extra is undefined:
        extra = Obj()
    return freeze_data(merge(Obj(value=value, lo=lo, hi=hi, basis=basis, src=src), extra))

def guess(value, lo, hi, *_):
    return q(value, lo, hi, "assumed", "ASSUMED", Obj(unverified=True))
quantity = q

DEG = math.pi / 180

# Steepest slope loose ground holds, in degrees.
REPOSE = freeze_data(Obj(dry_sand=q(34, 33, 35, "measured", "REPOSE"), wet_sand=q(45, 40, 46, "measured", "REPOSE"),
    gravel=q(28, 25, 30, "measured", "REPOSE"), crushed_stone=q(45, 40, 46, "measured", "REPOSE"), soil=q(38, 30, 45,
    "measured", "REPOSE"), snow=q(38, 34, 39, "measured", "REPOSE")))

# What a person walks without using the hands: slope of a path, one step, and the tread to stand on.
WALK_LIMITS = freeze_data(Obj(slope=guess(0.24, 0, 0.36),  # radians along the path; 0.36 is about 20 degrees
step=q(0.17, 0, 0.25, "spec", "VITRUVIUS"),  # metres, up to the ten Roman inches of a temple step
sole=0.02,  # metres a level sole may bridge between two points of the ground
))

# ── Ground tones ─────────────────────────────────────────────────────────────
# Plain tones like the stock of the architectural kit: form and light tell the ground apart.
TONES = freeze_data(Obj(turf=["#6F7550", 0.16, 0.97], meadow=["#7F8054", 0.16, 0.97], drygrass=["#A08E5C", 0.16, 0.97],
    moss=["#56663F", 0.12, 0.98], box=["#40523A", 0.1, 0.96], sand=["#C6A06C", 0.1, 0.96], sandstone=["#B38C62", 0.18,
    0.9], gravel=["#B9AE9A", 0.18, 0.95], shell=["#C9C1B0", 0.12, 0.94], granite=["#7F7D78", 0.14, 0.88],
    schist=["#66686A", 0.12, 0.84], fieldstone=["#8F8778", 0.16, 0.92], dampstone=["#5C5C54", 0.1, 0.7],
    snow=["#D7DBDD", 0.04, 0.82], loam=["#5D4B3A", 0.14, 0.98], trodden=["#9A8262", 0.18, 0.96], felt=["#CFC6B4", 0.1,
    0.97], canvas=["#B9A888", 0.14, 0.94], madder=["#8C3F31", 0.1, 0.9], indigo=["#3E4C61", 0.1, 0.9],
    saffron=["#B98238", 0.12, 0.9], orange=["#B4592B", 0.08, 0.7], tar=["#39322B", 0.08, 0.72], hemp=["#A48C62", 0.14,
    0.95], weathered=["#857A6A", 0.16, 0.9], leadgrey=["#7E8588", 0.1, 0.55], verdigris=["#6E8B7C", 0.12, 0.7]))

def groundMaterial(K, name):
    """Atelier material for a ground tone, a stock name of the kit, or a material passed through."""
    if name and is_object(name):
        return name
    if has_own(TONES, name):
        color, lean, rough = take(TONES[name], 3)
        return K.mat(K.blend(color, K.palette.ash, lean), rough, 0, Obj(name=f"ground.{text(name)}"))
    return archMaterial(K, name)

def waterMaterial(K):
    """Still water as a plain dark sheet; a water model replaces it through the slot that names it."""
    return K.mat(K.blend("#2B3B42", K.palette.blueShade, 0.2), 0.16, 0.12, Obj(name="ground.water"))

# ── Part plumbing ────────────────────────────────────────────────────────────
def positive(fn, dims, *_):
    for k, v in entries(dims):
        if not (is_number(v) and is_finite(v) and v > 0):
            raise RangeError(f"{text(fn)}: {text(k)} must be positive (got {text(v)})")

def choice(fn, what, value, table):
    keys = table if isinstance(table, list) else js_keys(table)
    if not includes(keys, value):
        raise RangeError(f"{text(fn)}: unknown {text(what)} \"{text(value)}\" (expected one of: {join(keys, ", ")})")
    return value if isinstance(table, list) else table[value]

def begin(K=undefined, parent=undefined, prefix=undefined, opts=undefined, *_):
    """Starts a part: a seated group with builders that name meshes and collect walls and pads."""
    name = uid(prefix, opts.name)
    g = seat(K.anchor(parent, name), opts)
    solids = []
    def add(material=undefined, soup=undefined, label=undefined, o=undefined, *_):
        if o is undefined:
            o = Obj()
        return emit(K, g, groundMaterial(K, material), soup, merge(Obj(name=f"{text(name)}.{text(label)}"), o))
    def solid(label, x0=undefined, x1=undefined, y0=undefined, y1=undefined, z0=undefined, z1=undefined, *_):
        solids.append(solidSpan(f"{text(name)}.{text(label)}", x0, x1, y0, y1, z0, z1))
    def water(soup, y=undefined, box=undefined, label=undefined, *_):
        if label is undefined:
            label = "water"
        mesh = emit(K, g, waterMaterial(K), soup, Obj(name=f"{text(name)}.{label}", crease=1.2))
        mesh.userData.nxWaterSurface = freeze_data(merge(Obj(id=f"{text(name)}.{label}", y=y), box))
        return mesh
    return Obj(K=K, g=g, name=name, solids=solids, add=add, 
# Keeps figures and props out of a local box.
solid=solid, 
# Declares a level pad `{ minX, maxX, minZ, maxZ }` at height `y`.
pad=lambda label, y, rect, edges=undefined, *_: tagSurface(g, Obj(id=f"{text(name)}.{text(label)}", type="floor",
    topY=y, rect=rect, edges=edges)), 
# Named water surface: a thin sheet with its top at `y`, hidden once a water model takes over.
water=water)

def finish(p=undefined, variant=undefined, info=undefined, anchors=undefined, api=undefined, *_):
    if info is undefined:
        info = Obj()
    if anchors is undefined:
        anchors = Obj()
    if api is undefined:
        api = Obj()
    if length(p.solids):
        tagFurniture(p.g, Obj(id=f"{text(p.name)}.ground", kind="terrain", grounded=False, solids=p.solids))
    return expose(p.g, api, anchors, merge(info, variant=variant))

# ── Height fields ────────────────────────────────────────────────────────────
def createField(opts, height):
    """Samples `height(x, z)` over `[x0, x1]` by `[z0, z1]` in cells of about `step` (or `[sx, sz]`).
    `heightAt(x, z)` returns the drawn height, or -Infinity off the field, and allocates nothing.
    """
    x0, x1, z0, z1, step = fields(opts, x0=undefined, x1=undefined, z0=undefined, z1=undefined, step=0.25)
    sx, sz = take(step if isinstance(step, list) else [step, step], 2)
    nx = max_(1, round(div(x1 - x0, sx)))
    nz = max_(1, round(div(z1 - z0, sz)))
    dx = div(x1 - x0, nx)
    dz = div(z1 - z0, nz)
    h = Float64Array((nx + 1) * (nz + 1))
    for j in irange(0, nz, last=True):
        for i in irange(0, nx, last=True):
            h[j * (nx + 1) + i] = height(x0 + dx * i, z0 + dz * j)
    def at(i=undefined, j=undefined, *_):
        return h[j * (nx + 1) + i]
    # Each cell folds along its flatter diagonal, so valleys and crests are not notched.
    back = Uint8Array(nx * nz)
    for j in irange(nz):
        for i in irange(nx):
            back[j * nx + i] = 1 if abs_(at(i, j) - at(i + 1, j + 1)) > abs_(at(i + 1, j) - at(i, j + 1)) else 0

    def heightAt(x, z=undefined, *_):
        u = div(x - x0, dx)
        v = div(z - z0, dz)
        if not (u >= -1e-9 and v >= -1e-9 and u <= nx + 1e-9 and v <= nz + 1e-9):
            return -math.inf
        i = min_(nx - 1, max_(0, floor(u)))
        j = min_(nz - 1, max_(0, floor(v)))
        s = u - i
        t = v - j
        a = at(i, j)
        b = at(i + 1, j)
        c = at(i + 1, j + 1)
        d = at(i, j + 1)
        if js_at(back, j * nx + i):
            return a + s * (b - a) + t * (d - a) if s + t <= 1 else c + (1 - s) * (d - c) + (1 - t) * (b - c)
        return a + t * (d - a) + s * (c - d) if t >= s else a + s * (b - a) + t * (c - b)

    return Obj(x0=x0, x1=x1, z0=z0, z1=z1, nx=nx, nz=nz, dx=dx, dz=dz, h=h, at=at, back=back, heightAt=heightAt,
        X=lambda i, *_: x0 + dx * i, Z=lambda j, *_: z0 + dz * j)

def fieldSolid(f, under, keep=None):
    """Closed solid between a field and `under(x, z, h)`, over the cells `keep(i, j)` selects. Cells
    that would touch at one corner only are joined, which keeps the solid two-manifold.
    """
    nx, nz, at, X, Z, back = f.nx, f.nz, f.at, f.X, f.Z, f.back
    on = Uint8Array(nx * nz)
    for j in irange(nz):
        for i in irange(nx):
            on[j * nx + i] = 1 if not keep or keep(i, j) else 0
    def is_(i, j):
        return i >= 0 and j >= 0 and i < nx and j < nz and js_at(on, j * nx + i) == 1
    again = True
    while again:
        again = False
        for j in irange(nz - 1):
            for i in irange(nx - 1):
                a = is_(i, j)
                b = is_(i + 1, j)
                c = is_(i, j + 1)
                d = is_(i + 1, j + 1)
                if a and d and not b and not c:
                    on[j * nx + i + 1] = 1
                    again = True
                elif b and c and not a and not d:
                    on[j * nx + i] = 1
                    again = True
    out = []
    def tri(a, b, c, *_):
        out.extend([a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]])
    def top(i, j=undefined, *_):
        return [X(i), at(i, j), Z(j)]
    def low(i, j=undefined, *_):
        x = X(i)
        z = Z(j)
        return [x, under(x, z, at(i, j)), z]
    def wall(i0, j0=undefined, i1=undefined, j1=undefined, *_):
        a = top(i0, j0)
        b = top(i1, j1)
        c = low(i1, j1)
        d = low(i0, j0)
        tri(a, c, b)
        tri(a, d, c)
    for j in irange(nz):
        for i in irange(nx):
            if not is_(i, j):
                continue
            for p, flip in [[top, False], [low, True]]:
                a = p(i, j)
                b = p(i + 1, j)
                c = p(i + 1, j + 1)
                d = p(i, j + 1)
                faces = [[a, d, b], [b, d, c]] if js_at(back, j * nx + i) else [[a, d, c], [a, c, b]]
                for u, v, w, *_ in faces:
                    if flip:
                        tri(u, w, v)
                    else:
                        tri(u, v, w)
            if not is_(i - 1, j):
                wall(i, j, i, j + 1)
            if not is_(i + 1, j):
                wall(i + 1, j + 1, i + 1, j)
            if not is_(i, j - 1):
                wall(i + 1, j, i, j)
            if not is_(i, j + 1):
                wall(i, j + 1, i + 1, j + 1)
    return out

def layGround(p, f, opts=undefined):
    """Ground as the kit shows its floors: a `skin` of ground colour on a dark body cut at `bottom`."""
    material, bottom, skin, crease, label = fields(opts, material="earth", bottom=-0.38, skin=0.07, crease=0.62,
        label="ground")
    p.add(material, fieldSolid(f, lambda x=undefined, z=undefined, h=undefined, *_: h - skin), label,
        Obj(crease=crease))
    p.add(p.K.m.plinthSlab, fieldSolid(merge(f, at=lambda i=undefined, j=undefined, *_: f.at(i, j) - skin),
        lambda *_: bottom), f"{label}.body", Obj(crease=1.2))

def layCover(p, f, cover, opts=undefined):
    """A second ground over field `f` where `cover(x, z)` is positive: it stands that many metres
    proud and sinks out of sight beyond. Returns the layer's own field for `heightAt`.
    """
    material, label, step, crease, depth = fields(opts, material=undefined, label="cover", step=None, crease=0.9,
        depth=0.12)
    size = [f.dx, f.dz] if nil(step) else step
    top = createField(Obj(x0=f.x0, x1=f.x1, z0=f.z0, z1=f.z1, step=size), lambda x, z: f.heightAt(clamp(x, f.x0, f.x1),
        clamp(z, f.z0, f.z1)) + max_(-0.05, cover(x, z)))
    def shown(i, j=undefined):
        x = top.X(i)
        z = top.Z(j)
        return top.at(i, j) - f.heightAt(clamp(x, f.x0, f.x1), clamp(z, f.z0, f.z1)) > -0.045
    def keep(i, j, *_):
        return shown(i, j) or shown(i + 1, j) or shown(i, j + 1) or shown(i + 1, j + 1)
    soup = fieldSolid(top, lambda x=undefined, z=undefined, h=undefined, *_: h - depth, keep)
    if len(soup):
        p.add(material, soup, label, Obj(crease=crease))
    return top

def relief(x, z=undefined, size=undefined, seed=undefined):
    """Smooth repeatable relief in [-1, 1]; `size` is the span of one swell in metres."""
    u = div(x, size)
    v = div(z, size)
    i = floor(u)
    j = floor(v)
    s = u - i
    t = v - j
    a = s * s * (3 - 2 * s)
    b = t * t * (3 - 2 * t)
    def n(p, r=undefined):
        return 2 * scatter(seed, i + p, j + r) - 1
    return lerp(lerp(n(0, 0), n(1, 0), a), lerp(n(0, 1), n(1, 1), a), b)

def bend(points=undefined, n=undefined, *_):
    """Polyline `[[x, z], ...]` rounded at its bends into `n` samples per leg."""
    if n is undefined:
        n = 14
    if len(points) < 3:
        return [[*p] for p in points]
    out = []
    def at(i=undefined, *_):
        return js_at(points, clamp(i, 0, len(points) - 1))
    for i in range(len(points) - 1):
        for k in irange(n):
            t = div(k, n)
            a = at(i - 1)
            b = at(i)
            c = at(i + 1)
            d = at(i + 2)
            out.append([0.5 * (2 * b[m] + (c[m] - a[m]) * t + (2 * a[m] - 5 * b[m] + 4 * c[m] - d[m]) * t * t + (3
                * b[m] - a[m] - 3 * c[m] + d[m]) * t ** 3) for m, _ in enumerate(b)])
    out.append([*points[len(points) - 1]])
    return out

def nearest(line, x, z):
    """Distance from `(x, z)` to a polyline and the share of its length at the nearest point."""
    best = math.inf
    along = 0
    run = 0
    for i in range(1, len(line)):
        ax, az = take(js_at(line, i - 1), 2)
        bx, bz = take(line[i], 2)
        dx = bx - ax
        dz = bz - az
        l2 = got if truthy(got := dx * dx + dz * dz) else 1e-12
        l = sqrt(l2)
        t = clamp(((x - ax) * dx + (z - az) * dz) / l2)
        d = hypot(x - ax - dx * t, z - az - dz * t)
        if d < best:
            best = d
            along = run + l * t
        run += l
    return Obj(d=best, s=along / (run or 1), length=run)

# ── Stones and tufts ─────────────────────────────────────────────────────────
def rock(seed, w, h, d, opts=undefined):
    """One boulder standing on y = 0, `w` by `h` by `d`, dressed by a few flat cuts so it reads as
    carved stone. `lean` shifts the crown, `flat` widens the top.
    """
    sides, lean, flat, cuts, sink, x, y, z, yaw = fields(opts, sides=11, lean=[0, 0], flat=0.55, cuts=6, sink=0.06, x=0,
        y=0, z=0, yaw=0)
    prof = [[-sink, 0.84], [0.08, 0.98], [0.3, 1], [0.56, 0.94], [0.78, lerp(0.66, 0.88, flat)], [0.93, lerp(0.36, 0.7,
        flat)], [1, lerp(0.1, 0.46, flat)]]
    def fn(k):
        a = div(TAU * (k + 0.7 * scatter(seed, "cut", k)), cuts)
        up = 0.1 + 0.62 * scatter(seed, "up", k)
        n = [cos(a) * sqrt(1 - up * up), up, sin(a) * sqrt(1 - up * up)]
        return [*n, 0.62 + 0.24 * scatter(seed, "at", k)]
    planes = range_(cuts, fn)
    c = cos(yaw)
    s = sin(yaw)
    def fn_2(item, i):
        t, r = take(item, 2)
        def fn(k):
            a = div(TAU * (k + 0.25 * scatter(seed, "turn", k)), sides)
            wob = 0.9 + 0.16 * scatter(seed, "r", k) + 0.06 * scatter(seed, i, k)
            v = [cos(a) * r * wob, t, sin(a) * r * wob]
            for nx, ny, nz, at, *_ in planes:
                over = v[0] * nx + (v[1] - 0.25) * ny + v[2] * nz - at
                if over > 0:
                    v = [v[0] - nx * over, v[1] - ny * over * 0.7, v[2] - nz * over]
            px = v[0] * w / 2 + lean[0] * max_(0, t)
            pz = v[2] * d / 2 + lean[1] * max_(0, t)
            return [x + c * px + s * pz, y + v[1] * h, z + c * pz - s * px]
        return range_(sides, fn)
    return loft(map_with(prof, fn_2))

def tuft(seed, x, y, z, h, opts=undefined):
    """Clump of flat blades standing at `(x, y, z)`; each blade is one closed sliver."""
    blades, spread, width = fields(opts, blades=6, spread=0.12, width=0.02)
    out = []
    for i in irange(blades):
        a = div(TAU * (i + scatter(seed, i, "a")), blades)
        l = h * (0.6 + 0.4 * scatter(seed, i, "h"))
        o = spread * (0.6 + 0.8 * scatter(seed, i, "s"))
        bx = x + cos(a) * spread * 0.25
        bz = z + sin(a) * spread * 0.25
        tx = -sin(a) * width / 2
        tz = cos(a) * width / 2
        A = [bx - tx, y - 0.02, bz - tz]
        B = [bx + tx, y - 0.02, bz + tz]
        C = [bx + cos(a) * width * 0.5, y - 0.02, bz + sin(a) * width * 0.5]
        D = [x + cos(a) * o, y + l, z + sin(a) * o]
        # Counter-clockwise seen from outside: base down, three sides up.
        out.extend([*A, *B, *C, *A, *D, *B, *B, *D, *C, *C, *D, *A])
    return out

def sow(f, opts):
    """Scatters `count` positions over a field where `fit(x, z, u)` agrees, `gap` metres apart."""
    count, seed, gap, fit, margin = fields(opts, count=undefined, seed=undefined, gap=0, fit=None, margin=0.15)
    out = []
    i = 0
    while i < count * 6 and len(out) < count:
        x = lerp(f.x0 + margin, f.x1 - margin, scatter(seed, i, "x"))
        z = lerp(f.z0 + margin, f.z1 - margin, scatter(seed, i, "z"))
        if fit and not fit(x, z, scatter(seed, i, "u")):
            i += 1
            continue
        if gap and not all(hypot(p[0] - x, p[1] - z) >= gap for p in out):
            i += 1
            continue
        out.append([x, z, scatter(seed, i, "k")])
        i += 1
    return out

def slopeAt(heightAt, x=undefined, z=undefined, e=undefined):
    """Rise over run of a field at a point, measured across `e` metres, in radians."""
    if e is undefined:
        e = 0.05
    gx = div(heightAt(x + e, z) - heightAt(x - e, z), 2 * e)
    gz = div(heightAt(x, z + e) - heightAt(x, z - e), 2 * e)
    return math.atan(hypot(gx, gz))

