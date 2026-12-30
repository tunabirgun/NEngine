# SPDX-License-Identifier: MIT
# Translated from src/library/smoke.js. Do not edit.
"""NEngine Tobacco Smoke: Tip Plume & Exhaled Cloud

Both effects are frame-pure. A parcel of smoke is placed from the position its source had when
the parcel left it, so a moving hand leaves its smoke behind in the stage and any frame can be
drawn on its own. Setters update fixed vertex buffers and allocate nothing.

Tip plume: thin sheets that rise straight for a few centimetres, then fold. Measured on film,
tip smoke climbs at 0.12 to 0.24 m/s and first kinks 3 to 5 cm above a moving smoker's cigarette.
Exhaled cloud: a slowing jet that widens, drifts upward and stays visible for over 4 s; the
front of quiet mouth breathing peaks near 1.3 m/s (Tang et al. 2013), relaxed smoke at 0.3 to
0.7 m/s.

A source is `(t, out) => out`, writing the stage point `x, y, z`, a `strength` of 0..1 and, for
the cloud, the unit direction `dx, dy, dz` at time `t`. It must be a pure function of time.
"""
import math
from ..js import (Float32Array, Obj, RangeError, Uint8Array, assign, at as js_at, default, div, fields, freeze_data,
    i32, irange, iround, is_finite, keys, last_index_of, length, merge, nil, power, rem, set_item, slice_of, text,
    truthy, u32, undefined, values, whole)
from ..core import three as T
from ..core.math import hash01
from .common import uid

TAU = math.pi * 2

def clamp01(v):
    return 0 if v < 0 else 1 if v > 1 else v

def smooth(u, *_):
    x = clamp01(u)
    return x * x * (3 - 2 * x)

SMOKE_SOURCES = freeze_data(Obj(FILM1954="Timed on public-domain film, Tobacco and the Human Body (1954), scale from head height",
    TANG2013="Tang, J. W. et al. (2013), Airflow dynamics of human jets, PLoS ONE 8(4)"))

# Reference ranges the defaults are tested against.
SMOKE_LIMITS = freeze_data(Obj(tipRise=freeze_data([0.12, 0.24]),  # m/s over the first 10 cm
exhaleFront=1.5,  # m/s
cloudVisible=4,  # s, at least
plumeLife=3,  # s, at least
))

def createSmokeSample():
    return Obj(x=0, y=0, z=0, strength=0, dx=0, dy=0, dz=1)

def smokeMesh(K, parent, name, geometry, material):
    mesh = T.Mesh(geometry, material)
    mesh.name = name
    mesh.frustumCulled = False
    mesh.renderOrder = 40
    assign(mesh.userData, Obj(nxOpen="smoke", nxNoShadow=True, nxShadowSet=True, nxNoCollide=True, nxNoBake=True,
        nxDynamicGeometry=True, nxDynamicVertices=True, nxNoOcclude=True))
    group = K.dynamic(parent, slice_of(name, 0, last_index_of(name, ".")))
    group.add(mesh)
    return Obj(group=group, mesh=mesh)

def attribute(geo, name, array=undefined, size=undefined):
    a = T.BufferAttribute(array, size)
    a.setUsage(T.DynamicDrawUsage)
    geo.setAttribute(name, a)
    return a

# ── Tip plume ────────────────────────────────────────────────────────────────
PLUME_DEFAULTS = freeze_data(Obj(lifetime=3.6,  # s
riseStart=0.15,  # m/s at the coal
riseLate=0.2,  # m/s once the column has gathered
gather=0.6,  # s
laminar=0.055,  # m of straight column in still air
width=0.0026,  # m, half width at the coal
opacity=0.34))

def plumeRise(age, opts=undefined):
    """Height in metres of a parcel `age` seconds old."""
    if opts is undefined:
        opts = PLUME_DEFAULTS
    riseStart, riseLate, gather = opts.riseStart, opts.riseLate, opts.gather
    a = max(0, age)
    return riseStart * a + (riseLate - riseStart) * (a - gather * (1 - math.exp(div(-a, gather))))

SHEET_VERTEX = "\nattribute float aAlpha;\nattribute vec2 aSheet;\nvarying float vAlpha;\nvarying vec2 vSheet;\nvarying float vFacing;\nvoid main() {\n  vAlpha = aAlpha;\n  vSheet = aSheet;\n  vFacing = abs(normalize(normalMatrix * normal).z);\n  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);\n}"
# A sheet seen edge-on is a longer path through the smoke, so its folds read as bright lines.
SHEET_FRAGMENT = "\nuniform vec3 uColor;\nvarying float vAlpha;\nvarying vec2 vSheet;\nvarying float vFacing;\nvoid main() {\n  float s = vSheet.x;\n  float edge = 1.0 - s * s;\n  float path = 0.30 + 0.70 * pow(1.0 - vFacing, 2.0);\n  float a = vAlpha * edge * edge * path;\n  gl_FragColor = vec4(uColor, clamp(a, 0.0, 0.85));\n}"

def createTipPlume(K=undefined, parent=undefined, opts=undefined, *_):
    """Sidestream of a cigar, cigarette, pipe bowl or spent match. `setPlume(t, source)` draws the
    smoke that `source` has given off during the last `lifetime` seconds.
    """
    if opts is undefined:
        opts = Obj()
    P = merge(PLUME_DEFAULTS)
    for k in keys(P):
        if js_at(opts, k) is not undefined:
            P[k] = js_at(opts, k)
    if not all(is_finite(v) and v > 0 for v in values(P)) or P.opacity > 1:
        raise RangeError("createTipPlume: every dimension must be positive and opacity at most 1")
    rows, columns, sheets, seed = fields(opts, rows=96, columns=9, sheets=2, seed=7)
    if not (rows >= 8 and rows <= 256 and columns >= 3 and columns <= 24 and sheets >= 1 and sheets <= 4):
        raise RangeError("createTipPlume: rows, columns or sheets out of range")
    name = uid("TipPlume", opts.name)
    count = rows * columns * sheets
    geo = T.BufferGeometry()
    pos = attribute(geo, "position", Float32Array(count * 3), 3)
    nrm = attribute(geo, "normal", Float32Array(count * 3), 3)
    alpha = attribute(geo, "aAlpha", Float32Array(count), 1)
    sheet = Float32Array(count * 2)
    index = []
    for k in irange(sheets):
        for i in irange(rows):
            for j in irange(columns):
                v = k * rows * columns + i * columns + j
                sheet[v * 2] = div(2 * j, columns - 1) - 1
                sheet[v * 2 + 1] = div(i, rows - 1)
                if i + 1 < rows and j + 1 < columns:
                    index.extend([v, v + 1, v + columns, v + 1, v + columns + 1, v + columns])
    geo.setAttribute("aSheet", T.BufferAttribute(sheet, 2))
    geo.setIndex(index)
    material = T.ShaderMaterial(Obj(name="smokeSheet", uniforms=Obj(uColor=Obj(value=T.Color(K.blend(K.palette.ash,
        "#9FB0C0", 0.35) if nil(opts.color) else opts.color))), vertexShader=SHEET_VERTEX,
        fragmentShader=SHEET_FRAGMENT, transparent=True, depthWrite=False, side=T.DoubleSide))
    src = smokeMesh(K, parent, f"{text(name)}.sheets", geo, material)
    group, mesh = src.group, src.mesh

    # Waves that fold the column: metres, cycles per metre, metres per second, phase, heading.
    waves = [Obj(amp=amp, k=k * TAU, c=c, phase=TAU * hash01(seed, 11 + i), turn=TAU * hash01(seed, 31 + i), roll=[0.35,
        0.8, 0.95][i]) for i, (amp, k, c) in enumerate([[0.018, 1 / 0.21, 0.13], [0.0125, 1 / 0.098, 0.125], [0.0062,
        1 / 0.053, 0.118]])]
    spin = [TAU * hash01(seed, 53 + k) * 0.5 + div(k * math.pi, sheets) for k in irange(sheets)]
    now = createSmokeSample()
    before = createSmokeSample()
    p = pos.array
    n = nrm.array
    al = alpha.array
    range_ = Obj(drift=default(opts.drift, 0.02), heading=default(opts.heading, 0.6))

    def setPlume(t, source, *_):
        any_ = False
        for i in irange(rows):
            # Rows crowd toward the coal, where the thread is sharpest.
            u = div(i, rows - 1)
            age = P.lifetime * power(u, 1.25)
            te = t - age
            source(te, now)
            source(te - 0.06, before)
            speed = math.hypot(now.x - before.x, now.y - before.y, now.z - before.z) / 0.06
            h = plumeRise(age, P)
            straight = P.laminar * (1 - 0.65 * clamp01(speed / 0.4))
            wild = smooth((h - straight) / 0.24)
            wide = P.width * power(1 + h / 0.022, 0.72)
            # Smoke is laid down thinner where the tip sweeps along.
            thin = 0.17 / max(0.17, math.hypot(speed, 0.12))
            fade = power(1 - u, 1.3) * smooth(age / 0.035) * now.strength * P.opacity * thin * power(div(P.width, wide),
                0.42)
            gust = range_.drift * wild * (1 + 0.6 * math.sin(0.43 * te + 1.7 * hash01(seed, 71)))
            if fade > 1e-4:
                any_ = True
            for k in irange(sheets):
                angle = spin[k] + 2.6 * h / 0.3 + 0.35 * math.sin(0.31 * t + k)
                ca = math.cos(angle)
                sa = math.sin(angle)
                for j in irange(columns):
                    v = k * rows * columns + i * columns + j
                    s = sheet[v * 2]
                    x = now.x + s * wide * ca + gust * math.cos(range_.heading)
                    y = now.y + h
                    z = now.z + s * wide * sa + gust * math.sin(range_.heading)
                    for w in range(3):
                        q = waves[w]
                        a = q.amp * wild
                        th = q.k * (h - q.c * t) + q.phase + s * (0.5 + 0.55 * w) * wild + k * 0.5
                        c = math.cos(th)
                        e = math.sin(th)
                        d = q.turn + 0.25 * math.sin(0.23 * te + w)
                        # Trochoidal: the crests lean over and curl as in a real rising column.
                        x += a * e * math.cos(d)
                        z += a * e * math.sin(d)
                        y += a * q.roll * c
                    p[v * 3] = x
                    p[v * 3 + 1] = y
                    p[v * 3 + 2] = z
                    al[v] = fade
        # Normals from the grid neighbours.
        for k in irange(sheets):
            for i in irange(rows):
                up = columns if i + 1 < rows else 0
                down = columns if i > 0 else 0
                for j in irange(columns):
                    v = k * rows * columns + i * columns + j
                    r = 1 if j + 1 < columns else 0
                    l = 1 if j > 0 else 0
                    a = (v + r) * 3
                    b = (v - l) * 3
                    c = (v + up) * 3
                    d = (v - down) * 3
                    ux = p[a] - p[b]
                    uy = p[a + 1] - p[b + 1]
                    uz = p[a + 2] - p[b + 2]
                    vx = p[c] - p[d]
                    vy = p[c + 1] - p[d + 1]
                    vz = p[c + 2] - p[d + 2]
                    nx = uy * vz - uz * vy
                    ny = uz * vx - ux * vz
                    nz = ux * vy - uy * vx
                    m = got if truthy(got := math.hypot(nx, ny, nz)) else 1
                    n[v * 3] = nx / m
                    n[v * 3 + 1] = ny / m
                    n[v * 3 + 2] = nz / m
        pos.needsUpdate = nrm.needsUpdate = alpha.needsUpdate = True
        mesh.visible = any_

    mesh.visible = False
    group.userData.api = Obj(setPlume=setPlume)
    group.userData.info = merge(P, vertices=count, triangles=whole(len(index) / 3))
    return group

# ── Exhaled cloud ────────────────────────────────────────────────────────────
CLOUD_DEFAULTS = freeze_data(Obj(speed=0.85,  # m/s at the lips
reach=0.42,  # m the jet travels before it stalls
lift=0.075,  # m/s of buoyant rise once slow
spread=0.2,  # half width gained per metre
lifetime=5.6,  # s of one parcel
opacity=0.2))

def cloudFront(age, opts=undefined):
    """Distance from the lips in metres of the front, `age` seconds after it left them."""
    if opts is undefined:
        opts = CLOUD_DEFAULTS
    speed, reach = opts.speed, opts.reach
    return reach * (1 - math.exp(div(-speed * max(0, age), reach)))

def cloudFade(age, opts=undefined):
    """Share of the opacity left at `age` seconds."""
    if opts is undefined:
        opts = CLOUD_DEFAULTS
    lifetime = opts.lifetime
    return 0 if age <= 0 or age >= lifetime else smooth(age / 0.12) * (1 - smooth((div(age, lifetime) - 0.12) / 0.88))

# Smooth value noise on an integer lattice, with quintic interpolation: soft, never grainy.
def drift(x, y, seed=undefined):
    i = math.floor(x)
    j = math.floor(y)
    f = x - i
    g = y - j
    def q(t, *_):
        return t * t * t * (t * (t * 6 - 15) + 10)
    u = q(f)
    v = q(g)
    def at(a=undefined, b=undefined, *_):
        return hash01(seed, (u32(a) & 63) * 64 + (u32(b) & 63))
    return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v

# Four folded density maps in one atlas. The folds come from warping smooth noise by itself.
_atlas = None

def cloudAtlas():
    global _atlas
    if _atlas:
        return _atlas
    cell = 128
    size = cell * 2
    pixels = Uint8Array(size * size * 4)
    for q in range(4):
        for y in range(cell):
            for x in range(cell):
                a = (x + 0.5) / cell * 2 - 1
                b = (y + 0.5) / cell * 2 - 1
                r = math.hypot(a, b)
                wx = 1.5 * drift(2.1 * a + 9, 2.1 * b + 4, 70 + q)
                wy = 1.5 * drift(2.1 * a + 3, 2.1 * b + 13, 80 + q)
                folds = drift(2.6 * (a + wx) + 7, 2.6 * (b + wy) + 7, 90 + q)
                fine = drift(5.4 * (a + 0.7 * wy) + 5, 5.4 * (b + 0.7 * wx) + 5, 60 + q)
                ridge = 1 - abs(2 * folds - 1)
                body = max(0, 1 - r * r)
                o = 4 * (x + q % 2 * cell + (y + (q >> 1) * cell) * size)
                pixels[o] = set_item(pixels, o + 1, set_item(pixels, o + 2, 255))
                pixels[o + 3] = iround(255 * power(body, 1.6) * min(1, 0.16 + 0.62 * power(ridge,
                    1.8) + 0.3 * fine * ridge))
    _atlas = T.DataTexture(pixels, size, size)
    _atlas.magFilter = _atlas.minFilter = T.LinearFilter
    _atlas.needsUpdate = True
    return _atlas

CLOUD_VERTEX = "\nattribute vec2 aCorner;\nattribute vec4 aLook;\nattribute vec2 aCell;\nvarying vec2 vUv;\nvarying float vAlpha;\nvarying float vHigh;\nvarying float vThin;\nvoid main() {\n  vAlpha = aLook.z;\n  vThin = aLook.w;\n  float c = cos(aLook.y), s = sin(aLook.y);\n  vec2 turned = vec2(c * aCorner.x - s * aCorner.y, s * aCorner.x + c * aCorner.y);\n  vUv = (aCell + (aCorner * 0.98 + 1.0) * 0.5) * 0.5;\n  vHigh = turned.y;\n  vec4 view = modelViewMatrix * vec4(position, 1.0);\n  view.xy += turned * aLook.x;\n  gl_Position = projectionMatrix * view;\n}"
CLOUD_FRAGMENT = "\nuniform sampler2D uMap;\nuniform vec3 uColor;\nvarying vec2 vUv;\nvarying float vAlpha;\nvarying float vHigh;\nvarying float vThin;\nvoid main() {\n  // With age the thin parts go first and the folds are left standing as wisps.\n  float d = texture2D(uMap, vUv).a, a = d * smoothstep(vThin * 0.5, vThin * 0.5 + 0.45, d + 0.12) * vAlpha;\n  gl_FragColor = vec4(uColor * (0.88 + 0.12 * vHigh), a);\n}"

def createExhaledCloud(K=undefined, parent=undefined, opts=undefined, *_):
    """Cloud blown from the lips. `setCloud(t, breaths, source)` draws every breath in `breaths`
    (`[{ t, duration, strength? }]`); `source` gives the lips and the direction of the jet.
    """
    if opts is undefined:
        opts = Obj()
    P = merge(CLOUD_DEFAULTS)
    for k in keys(P):
        if js_at(opts, k) is not undefined:
            P[k] = js_at(opts, k)
    if not all(is_finite(v) and v > 0 for v in values(P)) or P.opacity > 1:
        raise RangeError("createExhaledCloud: every dimension must be positive and opacity at most 1")
    parcels, breathsVisible, seed = fields(opts, parcels=44, breathsVisible=2, seed=5)
    if not (parcels >= 4 and parcels <= 96 and breathsVisible >= 1 and breathsVisible <= 4):
        raise RangeError("createExhaledCloud: parcels or breathsVisible out of range")
    name = uid("ExhaledCloud", opts.name)
    quads = parcels * breathsVisible
    count = quads * 4
    geo = T.BufferGeometry()
    pos = attribute(geo, "position", Float32Array(count * 3), 3)
    look = attribute(geo, "aLook", Float32Array(count * 4), 4)
    corner = Float32Array(count * 2)
    cell = Float32Array(count * 2)
    index = []
    for i in irange(quads):
        q = math.floor(4 * hash01(seed, 300 + i))
        for j, (x, y, *_) in enumerate([[-1, -1], [1, -1], [1, 1], [-1, 1]]):
            v = i * 4 + j
            corner[v * 2] = x
            corner[v * 2 + 1] = y
            cell[v * 2] = rem(q, 2)
            cell[v * 2 + 1] = i32(q) >> 1
        index.extend([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3])
    geo.setAttribute("aCorner", T.BufferAttribute(corner, 2))
    geo.setAttribute("aCell", T.BufferAttribute(cell, 2))
    geo.setIndex(index)
    material = T.ShaderMaterial(Obj(name="smokeCloud", uniforms=Obj(uMap=Obj(value=cloudAtlas()),
        uColor=Obj(value=T.Color(K.blend(K.palette.ash, "#9AA2AA", 0.25) if nil(opts.color) else opts.color))),
        vertexShader=CLOUD_VERTEX, fragmentShader=CLOUD_FRAGMENT, transparent=True, depthWrite=False))
    src = smokeMesh(K, parent, f"{text(name)}.parcels", geo, material)
    group, mesh = src.group, src.mesh
    out = createSmokeSample()
    p = pos.array
    l = look.array
    rand = [[hash01(seed, i * 5), hash01(seed, i * 5 + 1), hash01(seed, i * 5 + 2), hash01(seed,
        i * 5 + 3)] for i in irange(quads)]

    # Newest breath that owns block `q`, or -1. A breath keeps its block for life.
    def breathOf(q, t, breaths):
        b = length(breaths) - 1
        while b >= 0:
            if rem(b, breathsVisible) == q and t > breaths[b].t:
                return b if t < breaths[b].t + breaths[b].duration + P.lifetime else -1
            b -= 1
        return -1

    def setCloud(t, breaths, source, *_):
        any_ = False
        for q in irange(breathsVisible):
            breath = default(js_at(breaths, breathOf(q, t, breaths)), None)
            for i in irange(parcels):
                k = q * parcels + i
                r = rand[k]
                share = div(i + r[0], parcels)
                te = breath.t + breath.duration * share if breath else 0
                age = t - te if breath else 0
                alpha = 0
                size = 0
                turn = 0
                thin = 0
                x = 0
                y = 0
                z = 0
                if age > 0 and age < P.lifetime:
                    source(te, out)
                    # The breath swells and then runs out.
                    push = power(math.sin(math.pi * min(1, 0.12 + 0.88 * share)), 0.6)
                    v = P.speed * (0.62 + 0.38 * push)
                    along = P.reach * (0.72 + 0.28 * push) * (1 - math.exp(div(-v * age, P.reach)))
                    radius = 0.007 + P.spread * along + 0.017 * math.sqrt(age)
                    swirl = TAU * r[1] + (r[2] - 0.5) * 2.4 * math.log1p(age)
                    off = radius * 0.62 * math.sqrt(r[3])
                    # Any two directions across the jet will do: the cone is round.
                    flat = got if truthy(got := math.hypot(out.dx, out.dz)) else 1
                    ax = out.dz / flat
                    az = -out.dx / flat
                    bx = out.dy * az
                    by = out.dz * ax - out.dx * az
                    bz = -out.dy * ax
                    c = math.cos(swirl) * off
                    s = math.sin(swirl) * off
                    x = out.x + out.dx * along + ax * c + bx * s + 0.012 * age * math.sin(1.1 * age + TAU * r[1])
                    y = out.y + out.dy * along + by * s + P.lift * (age - 0.9 * (1 - math.exp(-age / 0.9)))
                    z = out.z + out.dz * along + az * c + bz * s
                    size = radius * (1.25 + 0.5 * r[2])
                    turn = TAU * r[0] + (r[1] - 0.5) * 0.7 * math.log1p(age)
                    alpha = P.opacity * default(breath.strength, 1) * out.strength * cloudFade(age,
                        P) * (0.35 + 0.65 * push) * min(1, power(div(0.03, radius), 0.8) + 0.12)
                    thin = min(1, div(age, 0.75 * P.lifetime))
                    any_ = True
                for j in range(4):
                    v = (k * 4 + j) * 3
                    w = (k * 4 + j) * 4
                    p[v] = x
                    p[v + 1] = y
                    p[v + 2] = z
                    l[w] = size
                    l[w + 1] = turn
                    l[w + 2] = alpha
                    l[w + 3] = thin
        pos.needsUpdate = look.needsUpdate = True
        mesh.visible = any_

    mesh.visible = False
    group.userData.api = Obj(setCloud=setCloud)
    group.userData.info = merge(P, vertices=count, triangles=quads * 2)
    return group

SMOKE_CATALOG = freeze_data(Obj(createTipPlume=createTipPlume, createExhaledCloud=createExhaledCloud))
