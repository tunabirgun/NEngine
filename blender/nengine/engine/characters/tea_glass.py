# SPDX-License-Identifier: MIT
# Translated from src/characters/tea_glass.js. Do not edit.
"""NEngine Tea Glass — the waisted glass, its saucer, spoon and sugar, and the tea inside

The tea is a closed mesh cut by a level plane whatever the glass does: its height follows from
the volume and the tilt, so a sip needs a small tilt from a full glass and a large one from a
nearly empty one. `teaTiltFor(volume)` gives that tilt, `teaVolumeAt` and `teaLevelFor` the rest.
It is clear, coloured by the depth of tea in the line of sight (`tea_liquid.js`), so the glass is a thin
film and not a refracting body: that would show only what is drawn in the solid pass, without the tea.

Proportions were read off an openly licensed close-up (Turkish tea 2015, Wikimedia Commons,
CC BY-SA 4.0): rim width 0.72 of the height, waist 0.76 and belly 0.90 of the rim. The height of
80 mm is an assumed common size. SI units; the origin of every piece is on its resting plane.
"""
import math
from ..js import (Float32Array, Float64Array, Obj, RangeError, assign, at as js_at, div, fields, freeze_data, irange,
    is_integer, length, nil, text, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, lerp
from ..library.common import expose, gripAnchor, uid
from ..library.anchors import tagAnchors
from .tea_liquid import clearTea, teaLight, thinGlass

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)

# Outer wall `[radius, y]`, foot to rim.
OUTLINE = freeze_data([[0.0205, 0], [0.0222, 0.004], [0.0252, 0.012], [0.0260, 0.021], [0.0236, 0.034], [0.0218, 0.046],
    [0.0228, 0.058], [0.0256, 0.070], [0.0288, 0.080]])
WALL = 0.0014
FLOOR = 0.0075
STEPS = 40

# Measures of the glass in metres; the belly below `belly` is too hot to hold.
TEA_GLASS = freeze_data(Obj(height=0.080, rimRadius=0.0288, floor=FLOOR, belly=0.040, 
# Height of the three-finger hold and the outer radius there.
gripY=0.0665, gripRadius=0.0246))
TEA_SAUCER = freeze_data(Obj(radius=0.056, well=0.0045, rimY=0.0135, holdRadius=0.049))
DISH = [[0.0252, 0.0045], [0.034, 0.0062], [0.0515, 0.0141], [0.056, 0.0147]]

def teaSaucerTop(radius, *_):
    """Height of the upper face of the saucer at `radius` from its axis; `-Infinity` past the rim."""
    if radius > DISH[3][0]:
        return -math.inf
    for i in range(1, 4):
        if radius < DISH[i][0]:
            return lerp(js_at(DISH, i - 1)[1], DISH[i][1], clamp(div(radius - js_at(DISH, i - 1)[0],
                DISH[i][0] - js_at(DISH, i - 1)[0])))
    return DISH[3][1]

UNDER = [[0.026, 0], [0.034, 0.0022], [0.052, 0.0108], [0.056, 0.0135]]

def teaSaucerUnder(radius):
    """Height of the underside of the saucer at `radius`; `Infinity` past the rim."""
    if radius > UNDER[3][0]:
        return math.inf
    if radius <= UNDER[0][0]:
        return 0
    for i in range(1, 4):
        if radius < UNDER[i][0]:
            return lerp(js_at(UNDER, i - 1)[1], UNDER[i][1], div(radius - js_at(UNDER, i - 1)[0],
                UNDER[i][0] - js_at(UNDER, i - 1)[0]))
    return UNDER[3][1]

TEA_SPOON = freeze_data(Obj(length=0.112, bowl=0.0095, shaft=0.0016, hold=0.094))

# Wall sampled evenly in height through a Catmull-Rom curve, for fast lookup.
def fn():
    out = Float64Array(STEPS + 1)
    P = OUTLINE
    for i in range(STEPS + 1):
        y = TEA_GLASS.height * i / STEPS
        k = 0
        while k < len(P) - 2 and y > P[k + 1][1]:
            k += 1
        a = js_at(P, max(0, k - 1))
        b = P[k]
        c = js_at(P, k + 1)
        d = js_at(P, min(len(P) - 1, k + 2))
        h = c[1] - b[1]
        u = div(y - b[1], h)
        m0 = (c[0] - a[0]) / max(1e-6, c[1] - a[1]) * h
        m1 = (d[0] - b[0]) / max(1e-6, d[1] - b[1]) * h
        u2 = u * u
        u3 = u2 * u
        out[i] = (2 * u3 - 3 * u2 + 1) * b[0] + (u3 - 2 * u2 + u) * m0 + (3 * u2 - 2 * u3) * c[0] + (u3 - u2) * m1
    return out
TABLE = fn()

def teaGlassRadius(y):
    """Outer radius of the glass at height `y`."""
    x = clamp(div(y, TEA_GLASS.height)) * STEPS
    i = min(STEPS - 1, math.floor(x))
    return TABLE[i] + (TABLE[i + 1] - TABLE[i]) * (x - i)

def innerRadius(y, *_):
    return teaGlassRadius(y) - WALL

def teaGlassDistance(x, y, z):
    """Signed distance from a point of the glass frame to its outer surface; negative inside."""
    rad = math.hypot(x, z)
    H = TEA_GLASS.height
    best = math.inf
    for i in range(STEPS):
        r0 = TABLE[i]
        r1 = js_at(TABLE, i + 1)
        y0 = H * i / STEPS
        dy = H / STEPS
        dr = r1 - r0
        u = clamp(div((rad - r0) * dr + (y - y0) * dy, dr * dr + dy * dy))
        d = math.hypot(rad - r0 - dr * u, y - y0 - dy * u)
        if d < best:
            best = d
    if y >= 0 and y <= H and rad < teaGlassRadius(y):
        return -best
    # Over the open mouth or under the foot the nearest wall is a ring or the foot disc.
    return -y if y < 0 and rad < TABLE[0] else best

# ── Tea volume, level and tilt ───────────────────────────────────────────────
SLICES = 44

def teaVolumeAt(level, tilt=0):
    """Volume in cubic metres under a level plane that crosses the axis at `level`, glass tilted by `tilt`."""
    top = TEA_GLASS.height - 0.0005
    dy = (top - FLOOR) / SLICES
    slope = math.tan(min(1.54, abs(tilt)))
    sum = 0
    for i in range(SLICES):
        y = FLOOR + (i + 0.5) * dy
        R = innerRadius(y)
        if slope < 1e-4:
            if y < level:
                sum += math.pi * R * R
            continue
        t = div(y - level, slope)
        if t <= -R:
            sum += math.pi * R * R
        elif t < R:
            sum += R * R * math.acos(div(t, R)) - t * math.sqrt(R * R - t * t)
    return sum * dy

def teaLevelFor(volume, tilt=0):
    """Height at which the tea surface crosses the axis for a volume and a tilt; the inverse of `teaVolumeAt`."""
    slope = math.tan(min(1.54, abs(tilt)))
    lo = FLOOR - 0.03 * slope
    hi = TEA_GLASS.height + 0.03 * slope
    for k in range(30):
        mid = (lo + hi) / 2
        if teaVolumeAt(mid, tilt) < volume:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2

# Brim-full volume of the upright glass, in cubic metres.
TEA_CAPACITY = teaVolumeAt(TEA_GLASS.height, 0)

def fn_2():
    # Volume left when the surface just touches the lip, against tilt.
    out = Float64Array(61)
    R = TEA_GLASS.rimRadius - WALL
    for i in range(60 + 1):
        a = div(i, 60) * 1.52
        out[i] = teaVolumeAt(TEA_GLASS.height - R * math.tan(a), a)
    return out
TILTS = fn_2()

def teaTiltFor(volume):
    """Tilt in radians at which the tea of `volume` cubic metres reaches the lip."""
    i = 0
    while i < 59 and TILTS[i + 1] > volume:
        i += 1
    u = clamp((TILTS[i] - volume) / max(1e-12, TILTS[i] - TILTS[i + 1]))
    return (i + u) / 60 * 1.52

# ── Objects ──────────────────────────────────────────────────────────────────
RINGS = 9
AROUND = 32

def createTea(K, glass, name, glow):
    rows = RINGS + 1
    count = AROUND * rows + 2
    pos = Float32Array(count * 3)
    index = []
    foot = count - 2
    cap = count - 1
    for j in range(RINGS):
        for i in range(AROUND):
            a = j * AROUND + i
            b = j * AROUND + (i + 1) % AROUND
            c = a + AROUND
            d = b + AROUND
            index.extend([a, c, b, b, c, d])
    for i in range(AROUND):
        n = (i + 1) % AROUND
        up_2 = RINGS * AROUND
        index.extend([foot, i, n, cap, up_2 + n, up_2 + i])
    geo = T.BufferGeometry()
    attr = T.BufferAttribute(pos, 3)
    normals = T.BufferAttribute(Float32Array(count * 3), 3)
    geo.setAttribute("position", attr)
    geo.setAttribute("normal", normals)
    geo.setAttribute("uv", T.BufferAttribute(Float32Array(count * 2), 2))
    geo.setIndex(index)
    mesh = T.Mesh(geo)
    mesh.name = f"{text(name)}.tea"
    assign(mesh.userData, Obj(nxSolid=True, nxNoBake=True, nxDynamic=True, nxDynamicGeometry=True,
        nxDynamicVertices=True, nxNoCollide=True))
    mesh.frustumCulled = False
    liquid = clearTea(mesh, Obj(wall=innerRadius, floor=FLOOR, high=TEA_GLASS.height, glow=glow))
    glass.add(mesh)
    cosA = Float64Array([math.cos(2 * math.pi * i / AROUND) for i in range(AROUND)])
    sinA = Float64Array([math.sin(2 * math.pi * i / AROUND) for i in range(AROUND)])
    up = V()
    turn = T.Quaternion()
    state = Obj(volume=0, tilt=0, level=0, highest=0)

    def setTea(volume, orientation=undefined, *_):
        """Fills the glass to `volume` cubic metres; `orientation` is the glass quaternion in a frame whose +Y is up."""
        if orientation is undefined:
            orientation = None
        if orientation:
            up.set(0, 1, 0).applyQuaternion(turn.copy(orientation).invert())
        else:
            up.set(0, 1, 0)
        flat = math.hypot(up.x, up.z)
        tilt = math.atan2(flat, up.y)
        slope = math.tan(min(1.54, tilt))
        ex = -up.x / flat if flat > 1e-6 else 1
        ez = -up.z / flat if flat > 1e-6 else 0
        level = teaLevelFor(volume, tilt)
        brim = TEA_GLASS.height - 0.0004
        # Where the surface would stand at the lowest side of the lip; past the lip it spills.
        highest = level + innerRadius(TEA_GLASS.height) * slope if volume > 0 else 0
        cx = 0
        cy = 0
        cz = 0
        for i in range(AROUND):
            along = (cosA[i] * ex + sinA[i] * ez) * slope
            lo = FLOOR
            hi = brim
            if hi - level - innerRadius(hi) * along > 0:
                for k in range(18):
                    y = (lo + hi) / 2
                    if y - level - innerRadius(y) * along > 0:
                        hi = y
                    else:
                        lo = y
            else:
                lo = brim
            edge = max(FLOOR + 1e-5, lo)
            for j in range(rows):
                y = FLOOR + (edge - FLOOR) * j / RINGS
                R_2 = innerRadius(y) - 0.0003
                o = (j * AROUND + i) * 3
                pos[o] = R_2 * cosA[i]
                pos[o + 1] = y
                pos[o + 2] = R_2 * sinA[i]
            R = innerRadius(edge) - 0.0003
            cx += R * cosA[i]
            cy += edge
            cz += R * sinA[i]
        pos[foot * 3] = 0
        pos[foot * 3 + 1] = FLOOR
        pos[foot * 3 + 2] = 0
        pos[cap * 3] = cx / AROUND
        pos[cap * 3 + 1] = cy / AROUND
        pos[cap * 3 + 2] = cz / AROUND
        attr.needsUpdate = True
        geo.computeVertexNormals()
        liquid.setSurface(level, up)
        mesh.visible = volume > 2e-7
        state.volume = volume
        state.tilt = tilt
        state.level = level
        state.highest = highest
        return state

    return Obj(mesh=mesh, setTea=setTea, state=state, liquid=liquid)

def seatAt(o, at):
    if truthy(at):
        o.position.set(at[0], at[1], at[2])

    return o

def createTeaSet(K, parent, opts=undefined):
    """Tea service for one: `{ glass, saucer, spoon, dish, cubes, place }`. Every piece is a separate child of
    `parent`, so hands can take them apart; `place(x, y, z, yaw)` lays the service out on a surface
    at `y`. `fill` is the share of the brim-full volume, `sugar` the number of cubes in the dish.
    `glow` is the light standing in the glass, 1 in sun and about 0.6 in shade; `sun`, a direction toward it,
    adds the warm patch that the tea throws on the saucer.
    `hand` is the drinking hand of the guest, 0 right or 1 left; +Z of the service faces the guest.
    """
    name, fill, sugar, at, yaw, hand, glow, sun = fields(opts, name=None, fill=0.84, sugar=2, at=[0, 0, 0], yaw=0,
        hand=0, glow=0.8, sun=None)
    if not (fill >= 0 and fill <= 0.95):
        raise RangeError("createTeaSet: fill must be between 0 and 0.95")
    if not (is_integer(sugar) and sugar >= 0 and sugar <= 2):
        raise RangeError("createTeaSet: sugar must be 0, 1 or 2")
    id = uid("TeaSet", name)
    G = TEA_GLASS
    S = TEA_SAUCER

    glass = K.dynamic(parent, f"{text(id)}.glass")
    outer = [[teaGlassRadius(G.height * i / 32), G.height * i / 32] for i in range(33)]
    def fn(_, i):
        y = G.height - (G.height - FLOOR) * i / 28
        return [innerRadius(y), y]
    inner = [fn(undefined, i) for i in range(29)]
    body = K.turnHollow(glass, thinGlass(K), [[0, 0], *outer], [*inner, [0, FLOOR]], 0, 0, 0, 40)
    body.name = f"{text(id)}.glass.body"
    body.userData.nxNoOcclude = True
    K.ring(glass, K.mat("#EEF5F3", 0.08, 0.02, Obj(name="glassEdge", transparent=True, opacity=0.5, depthWrite=False)),
        0, G.height - 0.0006, 0, G.rimRadius - 0.0007, 0.0008, 36, 6).name = f"{text(id)}.glass.rim"
    # Thick clear foot: an edge of light round its base and where the tea stands on it
    for y, r, t, opacity in [[0.0011, TABLE[0] - 0.0002, 0.0008, 0.5], [FLOOR - 0.0012,
            teaGlassRadius(FLOOR - 0.0012) - 0.0004, 0.0005, 0.22]]:
        K.ring(glass, K.mat("#EEF5F3", 0.08, 0.02, Obj(name="glassEdge", transparent=True, opacity=opacity,
            depthWrite=False)), 0, y, 0, r, t, 36, 6).name = f"{text(id)}.glass.foot"
    tea = createTea(K, glass, f"{text(id)}.glass", glow)
    tea.setTea(fill * TEA_CAPACITY)
    tagAnchors(glass, Obj(grips=Obj(node=gripAnchor(K, glass, f"{text(id)}.glass.grip", 0, G.gripY, 0, "chuck"), y=[0,
        1, 0], z=[1, 0, 0], radius=G.gripRadius, length=0.012, hands=1, role="operate", handPose="chuck", name="rim"),
        mouthpiece=Obj(at=[0, G.height, -G.rimRadius], y=[0, 1, 0], z=[0, 0, -1], radius=G.rimRadius), vessel=Obj(at=[0,
        G.height, 0], y=[0, 1, 0], z=[0, 0, 1], radius=G.rimRadius - WALL, depth=G.height - FLOOR,
        capacity=TEA_CAPACITY)))
    expose(glass, Obj(setTea=tea.setTea), Obj(), Obj(kind="tea_glass", rimY=G.height, rimRadius=G.rimRadius,
        bodyRadius=0.026, volume=fill * TEA_CAPACITY, tea=tea.state))

    saucer = K.dynamic(parent, f"{text(id)}.saucer")
    K.lathe(saucer, K.m.porcelain, [[0, 0], [0.026, 0], [0.034, 0.0022], [0.052, 0.0108], [S.radius, S.rimY], [S.radius,
        S.rimY + 0.0012], [0.0515, S.rimY + 0.0006], [0.034, 0.0062], [0.0252, S.well], [0, S.well]], 0, 0, 0,
        40).name = f"{text(id)}.saucer.body"
    band = K.lathe(saucer, K.mat("#A33125", 0.4, 0, Obj(name="saucerBand")) if nil(K.m.redLacquer) else K.m.redLacquer,
        [[0.0455, 0.0112], [0.0505, 0.0136], [0.0505, 0.0142], [0.0455, 0.0118], [0.0455, 0.0112]], 0, 0, 0, 40)
    band.name = f"{text(id)}.saucer.band"
    tagAnchors(saucer, Obj(grips=Obj(node=gripAnchor(K, saucer, f"{text(id)}.saucer.grip", S.holdRadius, 0.0125, 0,
        "book_hold"), y=[0, 1, 0], z=[1, 0, 0], radius=0.0022, length=0.03, hands=1, role="support",
        handPose="book_hold", name="edge")))
    expose(saucer, Obj(), Obj(), Obj(kind="saucer", well=S.well, radius=S.radius))

    if sun:
        teaLight(K, saucer, Obj(sun=sun, top=teaSaucerTop, foot=0.0225, reach=0.050, name=f"{text(id)}.saucer.light"))

    # The spoon lies along its own +Y: bowl at the origin, end of the handle at `length`.
    spoon = K.dynamic(parent, f"{text(id)}.spoon")
    P = TEA_SPOON
    K.lathe(spoon, K.m.silver, [[0, 0.010], [0.0012, 0.0105], [0.00115, 0.04], [P.shaft, 0.085], [0.0021, 0.106],
        [0.0012, length(P)], [0, length(P)]], 0, 0, 0, 14).name = f"{text(id)}.spoon.handle"
    K.egg(spoon, K.m.silver, 0, 0, 0, 0.0082, 0.0125, 0.0026).name = f"{text(id)}.spoon.bowl"
    tagAnchors(spoon, Obj(grips=Obj(node=gripAnchor(K, spoon, f"{text(id)}.spoon.grip", 0, P.hold, 0, "pinch"), y=[0, 1,
        0], z=[0, 0, 1], radius=0.0019, length=0.02, hands=1, role="operate", handPose="pinch", name="handle")))
    expose(spoon, Obj(), Obj(), Obj(kind="tea_spoon", length=length(P)))

    # Sugar comes in a small footed dish of its own beside the saucer.
    dish = K.dynamic(parent, f"{text(id)}.dish")
    K.lathe(dish, K.m.porcelain, [[0, 0], [0.018, 0], [0.0185, 0.002], [0.0135, 0.006], [0.0145, 0.011], [0.030,
        0.0185], [0.0325, 0.0225], [0.0315, 0.0228], [0.029, 0.0205], [0.018, 0.0165], [0, 0.0165]], 0, 0, 0,
        36).name = f"{text(id)}.dish.body"
    expose(dish, Obj(), Obj(), Obj(kind="sugar_dish", radius=0.0325, well=0.0165))
    dish.visible = sugar > 0
    def fn_2(_, i):
        c = K.dynamic(parent, f"{text(id)}.sugar.{text(i)}")
        K.boxOn(c, K.mat("#EFEAE0", 0.92, 0, Obj(name="sugar")), 0, 0, 0, 0.015, 0.015,
            0.010).name = f"{text(id)}.sugar.{text(i)}.body"
        tagAnchors(c, Obj(grips=Obj(node=gripAnchor(K, c, f"{text(id)}.sugar.{text(i)}.grip", 0, 0.0115, 0, "pinch"),
            y=[1, 0, 0], z=[0, 0, 1], radius=0.005, length=0.014, hands=1, role="operate", handPose="pinch")))
        return expose(c, Obj(), Obj(), Obj(kind="sugar_cube", size=0.015))
    cubes = [fn_2(undefined, i) for i in irange(sugar)]

    def layout(x, y=undefined, z=undefined, turn=undefined, *_):
        """Places of every piece for a service standing at `(x, y, z)`; +Z of the service faces the guest."""
        if turn is undefined:
            turn = 0
        own = -1 if hand else 1
        q = T.Quaternion().setFromAxisAngle(V(0, 1, 0), turn)
        def put(lx=undefined, ly=undefined, lz=undefined, local=undefined):
            if local is undefined:
                local = None
            return freeze_data(Obj(position=V(lx, ly, lz).applyQuaternion(q).add(V(x, y, z)),
                quaternion=q.clone().multiply(local) if local else q.clone()))
        # The sugar dish stands on the side of the drinking hand, the spoon lies on the other.
        # The spoon rests across the slope of the saucer beside the foot of the glass.
        lie = T.Quaternion().setFromEuler(T.Euler(math.pi / 2 - 0.075, 0, 0,
            "YXZ")).premultiply(T.Quaternion().setFromAxisAngle(V(0, 1, 0), -0.2 * own))
        return freeze_data(Obj(saucer=put(0, 0, 0), glass=put(0, S.well, 0), spoon=put(-0.0355 * own, 0.0125, -0.030,
            lie), dish=put(0.116 * own, 0, 0.012), cubes=freeze_data([put(0.116 * own + dx * own, 0.0165, 0.012 + dz,
            T.Quaternion().setFromAxisAngle(V(0, 1, 0), a * own)) for dx, dz, a in [[0.002, 0.0085, 0.15], [-0.003,
            -0.0065, -0.2]]])))

    def place(x=undefined, y=undefined, z=undefined, turn=undefined, *_):
        if turn is undefined:
            turn = 0
        L = layout(x, y, z, turn)
        for o, p, *_ in [[saucer, L.saucer], [glass, L.glass], [spoon, L.spoon], [dish, L.dish], *[[c,
                L.cubes[i]] for i, c in enumerate(cubes)]]:
            seatAt(o, [p.position.x, p.position.y, p.position.z]).quaternion.copy(p.quaternion)
        set_.home = L
        return set_

    set_ = Obj(id=id, glass=glass, saucer=saucer, spoon=spoon, dish=dish, cubes=cubes, layout=layout, home=None,
        place=place)
    return place(at[0], at[1], at[2], yaw)

