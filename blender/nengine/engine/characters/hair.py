# SPDX-License-Identifier: MIT
# Translated from src/characters/hair.js. Do not edit.
"""Hair, beards and headscarves for plain-headed figures.

`dressHair()` replaces the simple hair of `createFigure()` with closed volumes grown from the skull: a scalp whose edge
follows the hairline, locks laid along the way the hair is combed, and single parts where the outline needs them
(fringe, waves, tail, plait, bun, scarf). Colour sits in the vertices, so each lock differs a little and grey comes
lock by lock. Equal options give equal geometry, and `hairFingerprint()` proves it.

  const hair = dressHair(K, figure, { model: 'sidePart', color: '#4A3A2E', age: 58, face: 'moustache', seed: 7 });

Loose lengths hang from the pose alone: they follow plumb as the head nods or tilts, trail a little as it turns and lie
on the back when the head leans back.
"""
import math
from ..js import (Float32Array, Int32Array, Map, Obj, RangeError, Regex, Set, Uint8Array, assign, at as js_at, call,
    default, div, fields, fill, fold, freeze_data, get, has_own, includes, index_of, irange, map_with, merge, nil, omit,
    power, rem, search, slice_of, some, take, text, truthy, undefined, whole)
from ..core import three as T
from ..core.math import (clamp, createDigest, lerp, pi as PI, tau as TAU)
from ..core.steady_material import steadyVertexColors
from .hair_geometry import (RAD, V, createPartBuilder, hash, onSkull, smooth)
from .hair_styles import (FACE_HAIR, HAIRLINES, HAIR_STYLES, lineOf, partAt)

sin = math.sin
cos = math.cos
min_ = min
max_ = max
abs_ = abs
floor = math.floor
ceil = math.ceil
atan2 = math.atan2
hypot = math.hypot
acos = math.acos
tanh = math.tanh

# Names of every mesh and group that belongs to hair, beard or scarf.
HAIR_NAME = Regex("\\.hair(\\.|$)")

def hairAtAge(age):
    """Typical `grey` and `density` at an age. Between 45 and 65 years 74% of people had grey hair, with a mean share of 27%
    (Panhard et al., 2012, https://doi.org/10.1111/j.1365-2133.2012.11095.x), which sets the value at 55. Hair density fell
    from 293 to 211 hairs per square centimetre between 35 and 70 years in women (Birch et al., 2001,
    https://doi.org/10.1046/j.1365-2133.2001.04018.x). The other points are set by eye; people differ widely.
    """
    if not (age >= 0 and age <= 120):
        raise RangeError(f"hairAtAge: age {text(age)} is outside 0..120")
    return Obj(grey=GREY(age), density=DENSITY(age))

def GREY(age):
    return 0.20 * clamp((age - 30) / 25, 0, 1) if age < 55 else lerp(0.20, 0.90, clamp((age - 55) / 33, 0, 1))

def DENSITY(age):
    return clamp(1 - 0.28 * (age - 35) / 35, 0.62, 1)

# ── Colour ──────────────────────────────────────────────────────────────────
# Colours are mixed as the eye sees them; in linear light a little grey would already look white
def eye(hex, *_):
    return T.Color(hex).convertLinearToSRGB()

def palette(opts, *_):
    """Tint of a lock by its number. `grey` is the share of grey hair, stronger at the temples; `roots` colours the first
    two centimetres, `tips` the ends. With `fine` the strands come from `strandMap()` and the vertices only shade.
    """
    color, grey, greyTone, roots, tips, vary, seed, fine = fields(opts, color=undefined, grey=undefined,
        greyTone=undefined, roots=None, tips=None, vary=0.09, seed=undefined, fine=False)
    base = eye(color)
    silver = eye(greyTone)
    root = roots and eye(roots)
    tip = tips and eye(tips)
    o = T.Color()
    def fn(id=undefined, opts=undefined, *_):
        along, relief, temple = fields(opts, along=0.5, relief=0.5, temple=0)
        o.copy(silver if fine else base)
        if not fine and grey > 0:
            g = clamp(grey * (1 + 0.7 * temple), 0, 1)
            o.lerp(silver, clamp(g + 3 * (hash(id, seed, 3) - 0.5) * g * (1 - g), 0, 1) * 0.94)
        if tip:
            o.lerp(tip, smooth(0.35, 0.95, along) * (0.55 + 0.45 * hash(id, seed, 5)))
        if root:
            o.lerp(root, (1 - smooth(0.06, 0.20, along)) * 0.9)
        k = (1 + (0.4 if fine else 1) * vary * 2 * (hash(id, seed, 7) - 0.5)) * lerp(0.70, 1.10, relief)
        o.convertSRGBToLinear()
        return [o.r * k, o.g * k, o.b * k]
    return fn

def dataTexture(data, n, options=undefined, *_):
    if options is undefined:
        options = Obj()
    map = T.DataTexture(data, n, n)
    return assign(map, merge(Obj(colorSpace=T.SRGBColorSpace, magFilter=T.LinearFilter,
        minFilter=T.LinearMipmapLinearFilter, generateMipmaps=True, anisotropy=8, needsUpdate=True), options))

def strandMap(opts):
    """Grey as it grows: single fine strands mixed into the dark hair along the way it is combed, a soft share on top and
    more at the temples and sides. Seen from the crown and relative to the silver in the vertices.
    """
    color = opts.color
    grey = opts.grey
    greyTone = opts.greyTone
    seed = opts.seed
    from_ = opts.comb["from"]
    under = opts.comb.under
    if under is undefined:
        under = from_
    part = opts.comb.part
    if part is undefined:
        part = 0
    n = 512
    base = eye(color)
    silver = eye(greyTone)
    light = T.Color(greyTone)
    o = T.Color()
    data = Uint8Array(n * n * 4)
    def fn(d):
        pole = V(*d).normalize()
        X = V(0, 1, 0).addScaledVector(pole, -pole.y).normalize()
        return Obj(pole=pole, X=X, Y=V().crossVectors(pole, X))
    larger, smaller = take([fn(v) for v in [from_, under]], 2)
    q = V()
    def noise(x, k, *_):
        i = floor(x)
        f = x - i
        return lerp(hash(i, seed, k), hash(i + 1, seed, k), f * f * (3 - 2 * f))
    for y in range(n):
        for x in range(n):
            dx = ((x + 0.5) / n - 0.5) / 0.215
            dz = ((y + 0.5) / n - 0.5) / 0.215
            t = min_(PI, hypot(dx, dz))
            phi = atan2(dx, dz)
            q.set(sin(t) * sin(phi), cos(t), sin(t) * cos(phi))
            src = smaller if partAt(part)(q) * part > 0 else larger
            pole, X, Y = src.pole, src.X, src.Y
            far = acos(clamp(q.dot(pole), -1, 1))
            a = atan2(q.dot(Y), q.dot(X))
            bend = 0.05 * sin(5 * far + 2 * a)
            # Strands about 3 mm and 6 mm wide; each fades in and out along its length
            s1 = noise((a + bend) * 34 + 200, 1)
            s2 = noise((a + 0.6 * bend) * 17 + 400, 2)
            run = noise(far * 4 + 40 * hash(floor((a + bend) * 34), seed, 5), 3)
            side = smooth(0.80, 0.25, q.y) * smooth(155, 80, div(abs_(phi), RAD))
            share = grey + (1 - grey) * (0.28 * side * smooth(0, 0.4, grey) - 0.62 * grey * (1
                - side)) - 0.10 * grey * smooth(110, 175, div(abs_(phi), RAD))
            g = clamp(share + 0.30 * (0.55 * s1 + 0.30 * s2 + 0.15 * run - 0.5) * smooth(0, 0.12, share), 0, 0.86)
            o.copy(base).lerp(silver, g).convertSRGBToLinear()
            o.setRGB(min_(1, div(o.r, light.r)), min_(1, div(o.g, light.g)), min_(1, div(o.b,
                light.b))).convertLinearToSRGB()
            data.set([o.r * 255, o.g * 255, o.b * 255, 255], (y * n + x) * 4)
    return dataTexture(data, n)

def surface(name, roughness=undefined, map=undefined, *_):
    if map is undefined:
        map = None
    return steadyVertexColors(assign(T.MeshStandardMaterial(Obj(color="#FFFFFF", map=map, vertexColors=True,
        roughness=roughness, metalness=0)), Obj(name=name)))

plain = Map()

def plainMaterial(K, kind):
    """One hair and one plain cloth material for each atelier."""
    if not plain.has(K):
        plain.set(K, Obj())
    if nil(plain.get(K)[kind]):
        plain.get(K)[kind] = surface("hair", 0.70) if kind == "hair" else surface("headscarf", 0.92)
    return plain.get(K)[kind]

MOTIFS = ["sprig", "dot", "stripe", "plain"]

def scarfMaterial(opts, seed):
    """Printed cotton: a small motif on a plain ground and, with `border`, a line along the edge of the square."""
    ground, print_, border, motif, strength = fields(opts, ground="#7A8C92", print="#D8CDB8", border=None,
        motif="sprig", strength=0.62)
    if not includes(MOTIFS, motif):
        raise RangeError(f"dressHair: unknown scarf motif '{motif}'")
    n = 256
    cells = 19
    g = eye(ground)
    p = eye(print_)
    e = eye(default(border, ground))
    c = T.Color()
    data = Uint8Array(n * n * 4)
    for y in range(n):
        for x in range(n):
            u = div(x, n) * cells
            v = div(y, n) * cells
            row = floor(v)
            su = u if motif == "stripe" else u + rem(row, 2) * 0.5
            col = floor(su)
            dx = su - col - 0.5
            dy = v - row - 0.5
            w = 0
            if motif == "sprig":
                w = smooth(0.05, -0.02, hypot(dx, dy) - 0.30 * (0.55 + 0.45 * cos(5 * (atan2(dy, dx) + hash(col, row,
                    seed) * TAU))))
            if motif == "dot":
                w = smooth(0.24, 0.16, hypot(dx, dy))
            if motif == "stripe":
                w = smooth(0.30, 0.22, abs_(dx))
            if motif == "plain":
                w = 0.25 * hash(floor(u * 9), floor(v * 9), 1)
            c.copy(g).lerp(p, w * strength)
            rim = max_(abs_(div(x, n) - 0.5), abs_(div(y, n) - 0.5))
            if border:
                c.lerp(e, smooth(0.435, 0.445, rim) * smooth(0.475, 0.465, rim))
            data.set([c.r * 255, c.g * 255, c.b * 255, 255], (y * n + x) * 4)
    return surface("headscarf", 0.92, dataTexture(data, n, Obj(wrapS=T.RepeatWrapping, wrapT=T.RepeatWrapping)))

# ── Fitting to the figure ───────────────────────────────────────────────────
def hatLimit(figure):
    """Tells whether a point of the hair stands out of the hat above it, so that hair can stay under a hat."""
    if not figure.hat:
        return None
    figure.root.updateMatrixWorld(True)
    inv = figure.head.matrixWorld.clone().invert()
    shapes = []
    def fn(o, *_):
        if not get(o, "isMesh") or not Regex("\\.(cap|crown)$").test(o.name):
            return
        o.geometry.computeBoundingBox()
        half = o.geometry.boundingBox.getSize(V()).multiplyScalar(0.5)
        middle = o.geometry.boundingBox.getCenter(V())
        shapes.append(Obj(half=half, middle=middle, to=T.Matrix4().multiplyMatrices(inv, o.matrixWorld).invert()))
    figure.hat.traverse(fn)
    v = V()
    def within(p, k, *_):
        def fn(opts):
            half, middle, to = opts.half, opts.middle, opts.to
            v.copy(p).applyMatrix4(to).sub(middle)
            return hypot(div(v.x, half.x), div(v.y, half.y), div(v.z, half.z)) < k
        return some(shapes, fn)
    return lambda p=undefined, q=undefined, *_: within(onSkull(q), 0.98) and not within(p, 0.95)

TORSO = Regex("\\.(garment|torsoUpper|collar\\w*|lapel\\w*|coatFront\\w*|apronStrap)$")
CELL = 0.015
X0, Y0, NX, NY = -0.24, -0.02, 33, 28

def measureTorso(figure):
    """Chest and back of the clothed figure as it stands now: for a grid over the thoracic frame, the foremost and the
    hindmost point of its clothes. Returns `front(x, y)`, the foremost within 3 cm so that cloth on it lies smoothly, and
    `back(x, y)`; where there is no cloth both give 0.
    """
    fore = Float32Array(NX * NY)
    hind = Float32Array(NX * NY)
    figure.root.updateMatrixWorld(True)
    inv = figure.thoracic.matrixWorld.clone().invert()
    m = T.Matrix4()
    a, b, c = V(), V(), V()
    def fn(o, *_):
        if not get(o, "isMesh") or not o.visible or not TORSO.test(o.name):
            return
        p = o.geometry.attributes.position
        index = o.geometry.index.array
        m.multiplyMatrices(inv, o.matrixWorld)
        for t in range(0, len(index), 3):
            a.fromBufferAttribute(p, index[t]).applyMatrix4(m)
            b.fromBufferAttribute(p, index[t + 1]).applyMatrix4(m)
            c.fromBufferAttribute(p, index[t + 2]).applyMatrix4(m)
            area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)
            if abs_(area) < 1e-12:
                continue
            i1 = min_(NX - 1, floor((max_(a.x, b.x, c.x) - X0) / CELL + 1e-4))
            j1 = min_(NY - 1, floor((max_(a.y, b.y, c.y) - Y0) / CELL + 1e-4))
            j = max_(0, ceil((min_(a.y, b.y, c.y) - Y0) / CELL - 1e-4))
            while j <= j1:
                i = max_(0, ceil((min_(a.x, b.x, c.x) - X0) / CELL - 1e-4))
                while i <= i1:
                    x = X0 + i * CELL
                    y = Y0 + j * CELL
                    u = div((b.x - x) * (c.y - y) - (c.x - x) * (b.y - y), area)
                    v = div((c.x - x) * (a.y - y) - (a.x - x) * (c.y - y), area)
                    if u < -1e-3 or v < -1e-3 or u + v > 1.001:
                        # the edges belong to both sides
                        i += 1
                        continue
                    z = u * a.z + v * b.z + (1 - u - v) * c.z
                    fore[j * NX + i] = max_(fore[j * NX + i], z)
                    hind[j * NX + i] = min_(hind[j * NX + i], z)
                    i += 1
                j += 1
    figure.root.traverse(fn)
    def read(grid=undefined, *_):
        def fn(x=undefined, y=undefined, *_):
            u = (x - X0) / CELL
            v = (y - Y0) / CELL
            if not (u >= 0 and v >= 0 and u < NX - 1 and v < NY - 1):
                return 0
            i, j = floor(u), floor(v)
            k = j * NX + i
            return lerp(lerp(grid[k], grid[k + 1], u - i), lerp(grid[k + NX], grid[k + NX + 1], u - i), v - j)
        return fn
    def fn_2(z, k):
        for j in range(-2, 2 + 1):
            for i in range(-2, 2 + 1):
                z = max_(z, default(js_at(fore, k + j * NX + i), 0))
        return z
    wide = map_with(fore, fn_2)
    return Obj(front=read(wide), back=read(hind))

_toBack = T.Matrix4()
_m = T.Matrix4()
_one = V(1, 1, 1)
_v = V()

def matrixWithin(node, ancestor, out):
    """Matrix of a node in the frame of one of its ancestors, from the joints as they are set now."""
    out.identity()
    o = node
    while o and o != ancestor:
        out.premultiply(_m.compose(o.position, o.quaternion, _one))
        o = o.parent
    return out

STEP = 0.012
LEVELS = 40
GIVE_WAY = 0.09  # no more than this; hair pressed further has nowhere to go

def layOnBack(figure, mesh, bundles, torso):
    """Lets hair or cloth come to lie on the back: where a bundle of points would sink into the clothes, all its points at
    that height move backward together, so a lock keeps its thickness. Computed from the pose alone.
    """
    position = mesh.geometry.attributes.position
    rest = slice_of(position.array)
    count = position.count
    names = [*Set(bundles)]
    row = Int32Array([index_of(names, b) * (LEVELS + 2) for b in bundles])
    push = Float32Array(len(names) * (LEVELS + 2))
    even = Float32Array(len(push))
    # Only what hangs below the ears can reach the back
    top = -0.030 - (0 if mesh.parent == figure.head else mesh.parent.position.y)
    moved = False
    mesh.userData.nxDynamicGeometry = mesh.userData.nxDynamicVertices = True
    mesh.frustumCulled = False

    def lay(*_):
        nonlocal moved
        matrixWithin(mesh, figure.thoracic, _toBack)
        fill(push, 0)
        most = 0
        for i in irange(count):
            down = (top - rest[3 * i + 1]) / STEP
            if down <= 0:
                continue
            _v.fromArray(rest, 3 * i).applyMatrix4(_toBack)
            if _v.z > -0.02:
                continue  # hair in front of the shoulders cannot fall behind them
            deep = _v.z - torso.back(_v.x, _v.y) + 0.003
            if deep <= 0 or torso.back(_v.x, _v.y) == 0:
                continue
            k = row[i] + 1 + min_(LEVELS - 1, floor(down))
            push[k] = max_(push[k], min_(deep, GIVE_WAY))
            most = max_(most, deep)
        if most <= 0 and not moved:
            return
        moved = most > 0
        # Each level takes the greatest push within two steps, then the mean of its neighbours: enough everywhere, and smooth
        for r in range(len(names)):
            at = r * (LEVELS + 2)
            for k in range(LEVELS + 2):
                high = 0
                q = max_(0, k - 2)
                while q <= min_(LEVELS + 1, k + 2):
                    high = max_(high, push[at + q])
                    q += 1
                even[at + k] = high
            for k in range(LEVELS + 2):
                push[at + k] = (js_at(even, at + max_(0, k - 1)) + even[at + k] + even[at + min_(LEVELS + 1,
                    k + 1)]) / 3
        _toBack.invert()
        _v.set(0, 0, -1).transformDirection(_toBack)
        for i in irange(count):
            down = max_(0, (top - rest[3 * i + 1]) / STEP + 0.5)
            k = min_(LEVELS, floor(down))
            w = lerp(push[row[i] + k], push[row[i] + k + 1], min_(1, down - k)) * smooth(0, 1.5, down)
            for c in range(3):
                position.array[3 * i + c] = rest[3 * i + c] + w * _v.getComponent(c)
        position.needsUpdate = True

    return Obj(rest=rest, lay=lay)

_tilt = T.Quaternion()
_turn = T.Quaternion()
_down = V()
_fore = V()

def hangLoose(K, figure, at, opts, seed):
    """Hangs a group of loose hair from the head. Its turn comes from the present pose and from the phase of the air only,
    so frames may be drawn in any order. `give` is the share of the way to plumb, `most` the largest angle in radians.
    """
    give, most, air, turns = fields(opts, give=0.35, most=0.10, air=0.016, turns=[5, 11])
    group = K.dynamic(figure.head, f"{text(figure.name)}.hair.loose", at.x, at.y, at.z)
    def soft(v, *_):
        return most * tanh(div(give * v, most))
    phase = 0

    def hang(*_):
        _tilt.identity()
        o = figure.head
        while o:
            _tilt.premultiply(o.quaternion)
            o = o.parent
        _down.set(0, -1, 0).applyQuaternion(_tilt.invert())
        _turn.copy(figure.cervical.quaternion).multiply(figure.head.quaternion)
        _fore.set(0, 0, 1).applyQuaternion(_turn)
        gust = air * (sin(turns[0] * phase + seed) + 0.5 * sin(turns[1] * phase + 2.1 * seed))
        group.rotation.set(soft(atan2(-_down.z, -_down.y)) + 0.4 * gust, -0.45 * soft(atan2(_fore.x, _fore.z)),
            soft(atan2(_down.x, -_down.y)) + gust)

    def setPhase(value, *_):
        nonlocal phase
        phase = value
    return Obj(group=group, hang=hang, setPhase=setPhase)

hooked = Set()

def followPose(figure):
    """Keeps the loose hair hanging after every `figure.applyPose()`."""
    if hooked.has(figure):
        return
    hooked.add(figure)
    applyPose = figure.applyPose
    def applyPoseAndHang_2(pose, *_):
        result = applyPose(pose)
        undefined if nil(figure.hair) else figure.hair.settle()
        return result
    figure.applyPose = applyPoseAndHang_2

def WHORL(*_):
    """Where the strands of a cut run away from: a direction, and for parted hair a second one with the place of the parting,
    for the smaller side. Grey is drawn strand by strand along them; curls turn grey one by one. Takes the cut's options.
    """
    return Obj({"from": [0.09, 0.86, -0.50]})

def PARTED(usual):
    def fn(opts=undefined, *_):
        side = opts.side
        if side is undefined:
            side = usual
        return Obj({"from": [0.95 * side, 0.62, 0.40], "under": [0.42 * side, 0.95, 0.25],
            "part": 0.30 * side}) if side else Obj({"from": [0, 0.95, 0.20]})
    return fn

def sidePart(opts=undefined, *_):
    side = opts.side
    if side is undefined:
        side = 1
    return Obj({"from": [0.96 * side, 0.55, 0.35], "under": [0.60 * side, 0.95, 0.25], "part": 0.42 * side})

def thin(opts, *_):
    side = opts.side
    if side is undefined:
        side = 1
    return Obj({"from": [0.95 * side, 0.60, 0.20]})

def wavy(opts=undefined, *_):
    side = opts.side
    if side is undefined:
        side = 1
    return Obj({"from": [0.45 * side, 0.72, 0.62]})

def underCap(opts=undefined, *_):
    curl = opts.curl
    return None if curl else Obj({"from": [0, 0.8, 0.6]})
STRANDS_FROM = freeze_data(Obj(crop=WHORL, fade=WHORL, fringe=WHORL, tousled=WHORL, sidePart=sidePart, thin=thin,
    wavy=wavy, brushedBack=lambda *_: Obj({"from": [0, 0.42, 0.95]}), receding=lambda *_: Obj({"from": [0, 0.42,
    0.95]}), crown=lambda *_: Obj({"from": [0, 0.75, 0.66]}), underCap=underCap, bob=PARTED(1), shoulder=PARTED(-1),
    plait=PARTED(0), pinned=PARTED(0), ponytail=lambda *_: Obj({"from": [0, -0.35, 0.93]}),
    looseBun=lambda *_: Obj({"from": [0, -0.65, 0.74]})))

def dressHair(K, figure, spec=undefined):
    """Dresses the head of a figure. Put hat, glasses and clothes on first; a later call replaces the hair again.

    @param {object} K - Atelier instance
    @param {object} figure - Result of `createFigure()`
    @param {object} [spec]
    @param {string} [spec.model] - A key of `HAIR_STYLES`, or 'none'. Its own options (`length`, `volume`, `side`, ...) go here too.
    @param {string} [spec.color] - Natural colour; `roots` and `tips` colour the ends of dyed or bleached hair
    @param {number} [spec.age] - Years; sets `grey` and `density` as `hairAtAge()` does, unless they are given
    @param {number} [spec.grey] - Share of grey hair, 0 to 1, in the tone `greyTone`
    @param {number} [spec.density] - 1 is full hair, down to 0.4 for thin hair with the skin showing through, up to 1.4
    @param {string} [spec.face] - A key of `FACE_HAIR`, with `faceOptions`, `beard` (colour) and `beardGrey`
    @param {object} [spec.scarf] - `{ ground, print, border, motif: 'sprig' | 'dot' | 'stripe' | 'plain' }`
    @param {string} [spec.band] - Colour of a hair tie
    @param {object} [spec.hang] - Loose hair: `{ give, most, air, turns }`
    @returns {object} Also stored as `figure.hair`: `{ model, meshes, triangles, settle(), setAir(phase), restShape(mesh) }`.
      `setAir()` moves loose hair in a light breeze; a phase from 0 to 2 pi makes a loop.
      Measures drawn torso/garment geometry; call outside `restClothes()` so clothes match the pose.
    """
    if spec is undefined:
        spec = Obj()
    model = spec.model
    if model is undefined:
        model = "crop"
    color = spec.color
    if color is undefined:
        color = "#3A2E26"
    age = spec.age
    if age is undefined:
        age = None
    greyTone = spec.greyTone
    if greyTone is undefined:
        greyTone = "#C9C5BD"
    roots = spec.roots
    if roots is undefined:
        roots = None
    tips = spec.tips
    if tips is undefined:
        tips = None
    vary = spec.vary
    face = spec.face
    if face is undefined:
        face = None
    faceOptions = spec.faceOptions
    if faceOptions is undefined:
        faceOptions = Obj()
    beard = spec.beard
    if beard is undefined:
        beard = color
    seed = spec.seed
    if seed is undefined:
        seed = 1
    band = spec.band
    if band is undefined:
        band = "#3B3030"
    scarf = spec.scarf
    if scarf is undefined:
        scarf = Obj()
    hang = spec.hang
    if hang is undefined:
        hang = Obj()
    _setting = spec.figure
    own = omit(spec, "model", "color", "age", "greyTone", "roots", "tips", "vary", "face", "faceOptions", "beard",
        "seed", "band", "scarf", "hang", "figure")
    if model != "none" and not has_own(HAIR_STYLES, model):
        raise RangeError(f"dressHair: unknown model '{text(model)}'")
    if face and not has_own(FACE_HAIR, face):
        raise RangeError(f"dressHair: unknown face hair '{text(face)}'")
    usual = Obj(grey=0, density=1) if age is None else hairAtAge(age)
    grey, density, beardGrey = fields(own, grey=undefined, density=undefined, beardGrey=undefined)
    if grey is undefined:
        grey = usual.grey
    if density is undefined:
        density = usual.density
    if beardGrey is undefined:
        beardGrey = grey
    if not (grey >= 0 and grey <= 1 and beardGrey >= 0 and beardGrey <= 1):
        raise RangeError("dressHair: grey is a share from 0 to 1")
    if not (density >= 0.4 and density <= 1.4):
        raise RangeError(f"dressHair: density {text(density)} is outside 0.4..1.4")

    old = []
    def fn(o, *_):
        if HAIR_NAME.test(o.name):
            old.append(o)
    figure.head.traverse(fn)
    for joint in [figure.cervical, figure.thoracic]:
        for o in joint.children:
            if HAIR_NAME.test(o.name):
                old.append(o)
    for o in old:
        undefined if nil(o.parent) else o.parent.remove(o)

    # Dyed roots and tips keep their own colour, so there the grey stays lock by lock
    comb = call(STRANDS_FROM[model], own) if grey > 0 and not roots and not tips else None
    fine = bool(comb)
    cloth = model.startswith("scarf")
    tint = palette(Obj(color=color, grey=grey, greyTone=greyTone, roots=roots, tips=tips, vary=vary, seed=seed,
        fine=fine))
    skin = default(undefined if nil(got := next((o for o in figure.head.children if Regex("\\.skull$").test(o.name)),
        undefined)) else got.material.color.toArray(), [0.6, 0.4, 0.3])
    glasses = any(Regex("\\.temple$").test(o.name) for o in figure.head.children)
    limit = hatLimit(figure)
    torso = measureTorso(figure)
    # With glasses on, the side hair begins behind the end of their arms
    def behindGlasses(line, *_):
        return (lambda phi=undefined, *_: max_(line(phi), lerp(0.24, -1, smooth(93, 98,
            abs_(phi))))) if glasses else line
    def base(line, lean=undefined, *_):
        if lean is undefined:
            lean = 0
        return Obj(line=behindGlasses(lineOf(HAIRLINES[line], lean)), tint=tint, limit=limit, seed=seed, skin=skin,
            density=density)
    h = Obj(head=createPartBuilder(), loose=createPartBuilder(), under=createPartBuilder(), face=createPartBuilder(),
        neck=createPartBuilder(), chest=createPartBuilder(), seed=seed, skin=skin, tint=tint,
        behindGlasses=behindGlasses, lengthTint=palette(Obj(color=color, grey=grey, greyTone=greyTone, vary=vary,
        seed=seed)) if fine else tint, beardTint=palette(Obj(color=beard, grey=beardGrey, greyTone=greyTone, vary=vary,
        seed=seed + 3)), band=T.Color(band).toArray(), body=1 if density == 1 else power(density, 0.6), 
# What every scalp shares: the hairline on this head, colour, hat and density.
base=base, 
# Cloth is a little darker along its hem.
print=lambda u, v, *_: [0.78, 0.78, 0.78] if v > 0.93 else [1, 1, 1], chestFront=torso.front)
    if model != "none":
        HAIR_STYLES[model](h, own)
    if face:
        FACE_HAIR[face](h, faceOptions)

    meshes = []
    def add(part=undefined, parent=undefined, material=undefined, suffix=undefined, *_):
        m = part.mesh(K, parent, material(), f"{text(figure.name)}.hair{text(suffix)}") if part.triangles else None
        if m:
            meshes.append(m)
        return m
    def hair(*_):
        return plainMaterial(K, "hair")
    printed = scarfMaterial(scarf, seed) if cloth else None
    worn = (lambda *_: printed) if printed else hair
    if fine:
        h.head.unfold()
        map = strandMap(Obj(color=color, grey=grey, greyTone=greyTone, seed=seed, comb=comb))
        worn = lambda *_: surface("hairStrands", 0.70, map)
    add(h.head, figure.head, worn, ".scarf" if cloth else "")
    add(h.under, figure.head, hair, ".front")
    add(h.face, figure.head, hair, ".beard")
    add(h.neck, figure.cervical, worn, ".wrap")
    add(h.chest, figure.thoracic, worn, ".end")
    loose = None
    resting = Map()  # meshes that give way on the back, with their shape at rest
    if h.loose.triangles:
        at = V(0, 0.030, -0.020)
        loose = hangLoose(K, figure, at, hang, seed)
        lengths = add(h.loose, loose.group, worn if cloth else hair, ".length")
        lengths.geometry.translate(-at.x, -at.y, -at.z)
        resting.set(lengths, layOnBack(figure, lengths, h.loose.bundles, torso))
    if cloth:
        resting.set(meshes[0], layOnBack(figure, meshes[0], h.head.bundles, torso))
    def settle(pitch=undefined, roll=undefined, *_):
        if pitch is undefined:
            pitch = 0
        if roll is undefined:
            roll = 0
        undefined if nil(loose) else loose.hang()
        # Resolve the back contact at the final angle, including any walking swing.
        if loose and (pitch or roll):
            loose.group.rotation.x += pitch
            loose.group.rotation.z += roll
        for part in resting.values():
            part.lay()
    def setAir(phase=undefined, pitch=undefined, roll=undefined, *_):
        if pitch is undefined:
            pitch = 0
        if roll is undefined:
            roll = 0
        undefined if nil(loose) else loose.setPhase(phase)
        own_2.settle(pitch, roll)
    figure.hair = (own_2 := Obj(model=model, meshes=meshes, triangles=fold(meshes, lambda n,
        m: n + whole(m.geometry.index.count / 3), 0), settle=settle, setAir=setAir, 
# Points of a mesh before hair or cloth gave way anywhere.
restShape=lambda mesh, *_: mesh.geometry.attributes.position.array if nil(got := get(resting.get(mesh),
    "rest")) else got))
    if truthy(resting.size):
        followPose(figure)
    figure.hair.settle()
    return figure.hair

def hairFingerprint(hair):
    """Fingerprint of the shape and colours of a dressed head, 16 hexadecimal digits. It does not depend on the pose or the
    name of the figure, so a list of fingerprints from before and after a change shows which heads it touched.
    """
    digest = createDigest()
    for m in hair.meshes:
        digest.mixBytes(slice_of(m.name, search(m.name, HAIR_NAME)))
        digest.mixArray(hair.restShape(m))
        for key in ["color", "uv"]:
            digest.mixArray(m.geometry.attributes[key].array)
        digest.mixArray(m.geometry.index.array)
        if m.material.map:
            digest.mixArray(m.material.map.image.data, 61)
    return digest.hex()

from .hair_styles import (FACE_HAIR, HAIRLINES, HAIR_EXAMPLES, HAIR_STYLES)
