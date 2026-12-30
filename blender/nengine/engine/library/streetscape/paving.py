# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/paving.js. Do not edit.
"""NEngine Stone Paving

Streets and pavements laid stone by stone, with repairs in other stones. Kerbs and gullies are in `kerbs.js`.

  const street = createPaving(K, parent, {
    rect: [-1.5, 1.5, -3, 3], height: (x, z) => 0.1 * z, year: 1995,
    main: { stone: 'granite', lay: 'rows', age: 90 },
    gutter: { side: 'minX' },
    repairs: [{ cause: 'pipeTrench', at: [0, 1], turn: Math.PI / 2, age: 12, stone: 'greyBlock', lay: 'herringbone' }],
  });

A repair is an event with a cause: `planPatch()` decides its outline, its edge and how far it has sunk, and this module
closes it with stones that keep their own size, direction and joints. Lengths are measured on the ground, along the
slope, so a sett on a hill is as long as one on the flat. The level of a repair and the hollow of a gutter are real
geometry; the normal map holds only the stones. Everything is a function of position and seed.
"""
import math
from ...js import (Float32Array, Float64Array, Int32Array, JsTypeError, Map, Obj, RangeError, Regex, Set, Uint8Array,
    assign, at as js_at, default, div, every, fields, fill as js_fill, find_with, fixed, flat, for_each, get as js_get,
    has_own, i32, irange, iround, is_finite, join, keys, length, map_with, merge, nil, omit, pairs, sort, take, text,
    truthy, undefined)
from ...core import three as T
from ...core.math import hash2
from ..common import uid
from .laying import LAYINGS, at
from .patches import LEVEL_CHANGE_MAX, planPatch
from .raster import (clamp01, fbm, mix, noise, rgb, step)
from .stones import stoneSpec, stoneTint

floor = math.floor
ceil = math.ceil
abs_ = abs
min_ = min
max_ = max
hypot = math.hypot
sqrt = math.sqrt
round = iround
PI = math.pi
MOSS = [92, 106, 58]

# ── The ground, measured along the slope ────────────────────────────────────
def measureGround(item, height):
    """Tables between plan coordinates and distance walked, along x and along z."""
    x0, x1, z0, z1 = take(item, 4)
    N = 256
    def table(a=undefined, b=undefined, y=undefined, *_):
        run = Float64Array(N + 1)
        for i in range(1, N + 1):
            run[i] = js_at(run, i - 1) + hypot((b - a) / N, y(a + (b - a) * i / N) - y(a + (b - a) * (i - 1) / N))
        def walked(v, *_):
            t = min_(N - 1e-9, max_(0, div(v - a, b - a) * N))
            return mix(run[floor(t)], run[floor(t) + 1], t - floor(t))
        def plan(d=undefined, *_):
            lo, hi = 0, N
            while hi - lo > 1:
                m = i32(lo + hi) >> 1
                if run[m] <= d:
                    lo = m
                else:
                    hi = m
            return a + (b - a) * (lo + div(d - run[lo], run[hi] - run[lo])) / N
        return Obj(length=run[N], walked=walked, plan=plan)
    return Obj(u=table(x0, x1, lambda x: height(x, (z0 + z1) / 2)), v=table(z0, z1, lambda z: height((x0 + x1) / 2, z)))

def conditionOf(age):
    """How stones look `age` years after they were laid: sharp and clean at first, then rounded, worn and mossy."""
    k = clamp01(age / 70)
    return Obj(joint=mix(0.007, 0.014, k), round=mix(0.006, 0.02, k), depth=mix(0.005, 0.009, k), worn=mix(0.2, 1, k),
        moss=mix(0, 0.5, k ** 2), ragged=mix(0.002, 0.006, k), uneven=mix(0.0008, 0.0022, k), tilt=mix(0.012, 0.034, k),
        jointTone=[mix(138, 86, k), mix(130, 80, k), mix(114, 68, k)])

def layingOf(lay, seed):
    key, options = take(lay if isinstance(lay, list) else [lay, Obj()], 2)
    if not has_own(LAYINGS, key):
        raise RangeError(f"createPaving: unknown way of laying \"{text(key)}\" (expected {join(keys(LAYINGS), ", ")})")
    o = merge(Obj(seed=seed), options)
    return Obj(key=key, options=o, find=LAYINGS[key].make(o), size=LAYINGS[key].size(o),
        angle=(PI / 4 if key == "herringbone" else 0) if nil(o.angle) else o.angle)

def depthOf(mask=undefined, W=undefined, H=undefined):
    """Exact distance in pixels from every pixel of a mask to the nearest one outside it."""
    n = max_(W, H)
    f = Float64Array(n)
    v = Int32Array(n)
    z = Float64Array(n + 1)
    out = Float32Array(W * H)
    def line(count, get=undefined, set_=undefined, *_):
        for q in irange(count):
            f[q] = get(q)
        k = 0
        v[0] = 0
        z[0] = -1e12
        z[1] = 1e12
        for q in irange(1, count):
            s = undefined
            while True:
                s = div(f[q] + q * q - (js_at(f, v[k]) + v[k] * v[k]), 2 * q - 2 * v[k])
                if not (s <= z[k] and (k := k - 1) > -1):
                    break
            k += 1
            v[k] = q
            z[k] = s
            z[k + 1] = 1e12
        k = 0
        for q in irange(count):
            while z[k + 1] < q:
                k += 1
            set_(q, (q - v[k]) ** 2 + js_at(f, v[k]))
    for x in irange(W):
        def fn(q, d):
            out[q * W + x] = d
        line(H, lambda q: 1e9 if js_at(mask, q * W + x) else 0, fn)
    row = Float32Array(W)
    for y in irange(H):
        def fn_2(q, d):
            row[q] = d
        line(W, lambda q: out[y * W + q], fn_2)
        out.set(row, y * W)
    for i in range(len(out)):
        out[i] = 1e3 if out[i] >= 1e8 else sqrt(out[i])
    return out

def layOut(layers, U, V, ppm):
    """Lays all layers: for every pixel its stone and the distance to its edge. Later layers take out whole stones or cut them."""
    W = round(U * ppm)
    H = round(V * ppm)
    id = js_fill(Int32Array(W * H), -1)
    e = Float32Array(W * H)
    stones = []
    def X(i, *_):
        return div(i + 0.5, W) * U
    def Z(j, *_):
        return div(j + 0.5, H) * V
    for n, L in pairs(layers):
        seen = Map()
        first = len(stones)
        seed = L.seed
        def put(k=undefined, *_):
            key = at.i * 131071 + at.j
            s = seen.get(key)
            if s is undefined:
                s = len(stones)
                seen.set(key, s)
                pick = hash2(at.i, at.j, seed + 23)
                stones.append(Obj(layer=n, kind=L.stones[floor(pick * length(L.stones))], x=at.x, z=at.z, h1=hash2(at.i,
                    at.j, seed + 21), h2=hash2(at.i, at.j, seed + 22), a=at.a, px=0, packed=False))
            id[k] = s
            stones[s].px += 1
        if n == 0:
            for j in irange(H):
                for i in irange(W):
                    L.lay.find(X(i), Z(j))
                    put(j * W + i)
                    e[j * W + i] = at.e
        else:
            cut = L.edge == "cut"
            gone = None if cut else Uint8Array([1 if L.outline(q.x, q.z) > 0 else 0 for q in stones])
            inside = Float32Array(W * H) if cut else None
            mask = Uint8Array(W * H)
            any_ = False
            for j in irange(H):
                for i in irange(W):
                    k = j * W + i
                    if cut:
                        inside[k] = L.outline(X(i), Z(j))
                    mask[k] = (1 if inside[k] > 0 else 0) if cut else js_at(gone, id[k])
                    if not any_:
                        any_ = js_at(mask, k) == 1
            if not any_:
                raise RangeError(f"createPaving: {text(L.cause)} lies outside its paving")
            deep = depthOf(mask, W, H)
            for j in irange(H):
                for i in irange(W):
                    k = j * W + i
                    if not js_at(mask, k):
                        if cut and -inside[k] < e[k]:
                            e[k] = -inside[k]
                        continue
                    d = inside[k] if cut else div(deep[k] - 0.5, ppm) + L.joint * 0.2
                    L.lay.find(X(i), Z(j))
                    put(k)
                    e[k] = min_(at.e, d)
        for item in L.odd:
            share, stone, own = fields(item, share=undefined, stone=undefined, seed=5)
            stoneSpec(stone)
            for s in range(first, len(stones)):
                if hash2(round(stones[s].x * 500), round(stones[s].z * 500), own) < share:
                    stones[s].kind = stone
    # A sliver is not worth cutting, and one left standing at a cut breaks out: such gaps are packed with mortar and chips
    left = Int32Array(len(stones))
    for k in range(len(id)):
        left[id[k]] += 1
    for s, q in enumerate(stones):
        q.whole = q.px == js_at(left, s) and (q.layer == 0 or div(left[s], q.a * ppm * ppm) > 0.93)
        q.packed = (q.layer > 0 or not q.whole) and div(left[s], q.a * ppm * ppm) < layers[q.layer].pack
        q.px = left[s]
    return Obj(W=W, H=H, id=id, e=e, stones=stones, X=X, Z=Z)

def paint(plan, layers=undefined, ppm=undefined, opts=undefined, *_):
    """Colour and relief of every pixel, then the normals of the relief."""
    damp, over = opts.damp, opts.over
    W, H, id, e, stones, X, Z = plan.W, plan.H, plan.id, plan.e, plan.stones, plan.X, plan.Z
    px = div(1, ppm)
    color = Uint8Array(W * H * 4)
    normal = Uint8Array(W * H * 4)
    h = Float32Array(W * H)
    for j in irange(H):
        for i in irange(W):
            k = j * W + i
            x, z = X(i), Z(j)
            q = js_at(stones, id[k])
            L = layers[q.layer]
            grain = stoneSpec(q.kind).grain
            rough = (noise(x * 42, z * 42, 17) - 0.5 + (noise(x * 110, z * 110, 19) - 0.5) * 0.5) * L.ragged
            d = e[k] - L.joint / 2 + rough
            body = 0 if q.packed else step(-px * 0.75, px * 0.75, d)
            t = clamp01(div(d, L.round))
            dx, dz = x - q.x, z - q.z
            crown = 0.003 * L.worn * (1 - min_(1, div(2 * (dx * dx + dz * dz), q.a)))
            lean = L.tilt * ((q.h1 - 0.5) * dx + (q.h2 - 0.5) * dz) * 2
            seat = L.uneven * (hash2(q.x * 997, q.z * 997, 31) - 0.5) * 2
            skin = (noise(x * 70, z * 70, 23) - 0.5) * grain * 2 + (noise(x * 24, z * 24,
                25) - 0.5) * grain * 3 * L.worn
            h[k] = body * (L.depth * (sqrt(1 - (1 - t) ** 2) - 1) + crown + lean + seat + skin) + (1 - body) * (-L.depth
                * 1.15 + (noise(x * 85, z * 85, 27) - 0.5) * 0.0016)
            wet = damp(x, z)
            c = stoneTint(q, x, z, L.vary) if body > 0 else None
            if body < 1:
                # sand and dirt in the joint, moss where it is old and damp
                g = (noise(x * 120, z * 120, 41) - 0.5) * 20 + (10 if q.packed else 0)
                m = clamp01(L.moss * 1.6 * step(0.36, 0.66, fbm(x * 1.5, z * 1.5,
                    43) + 0.3 * wet) * (0.55 + 0.75 * noise(x * 30, z * 30, 45)))
                o_2 = [mix(v, MOSS[n], m) + g for n, v in enumerate(L.jointTone)]
                c = [mix(o_2[n], v, body) for n, v in enumerate(c)] if truthy(c) else o_2
            shade = (1 - 0.2 * math.exp(div(-max_(0, d), 0.35 * L.round + 0.002)) * body) * (1 - 0.13 * step(0.45, 0.8,
                fbm(x * 0.9 + 7, z * 0.9, 51)) - 0.16 * wet * (0.5 + 0.5 * noise(x * 6, z * 6,
                53))) * (0.97 + 0.06 * noise(x * 2.6, z * 2.6, 55))
            p = undefined if nil(over) else over(x, z, Obj(layer=q.layer, stone=q, edge=d, body=body))
            o = ((H - 1 - j) * W + i) * 4
            for n in range(3):
                color[o + n] = min_(255, max_(0, mix(c[n] * shade, p[n], p[3]) if truthy(p) else c[n] * shade))
            color[o + 3] = 255
    for j in irange(H):
        for i in irange(W):
            nx = (js_at(h, j * W + max_(0, i - 1)) - js_at(h, j * W + min_(W - 1, i + 1))) * ppm / 2
            ny = (js_at(h, min_(H - 1, j + 1) * W + i) - js_at(h, max_(0, j - 1) * W + i)) * ppm / 2
            m_2 = div(127.5, sqrt(nx * nx + ny * ny + 1))
            o = ((H - 1 - j) * W + i) * 4
            normal[o] = 127.5 + nx * m_2
            normal[o + 1] = 127.5 + ny * m_2
            normal[o + 2] = 127.5 + m_2
            normal[o + 3] = 255
    return Obj(color=color, normal=normal)

def texture(data, W=undefined, H=undefined, colorSpace=undefined):
    t = T.DataTexture(data, W, H, T.RGBAFormat)
    return assign(t, Obj(colorSpace=colorSpace, magFilter=T.LinearFilter, minFilter=T.LinearMipmapLinearFilter,
        generateMipmaps=True, anisotropy=16, needsUpdate=True))

def listOf(v):
    return v if isinstance(v, list) else [v]

def createPaving(K, parent, opts):
    """Lays a street, a yard or a pavement.

    @param {object} K - Atelier instance
    @param {object} parent
    @param {object} o
    @param {number[]} o.rect - `[x0, x1, z0, z1]` in plan, metres
    @param {Function} [o.height] - `(x, z) => y` of the ground; should slope along x or z without sudden breaks
    @param {object} o.main - `{ stone, lay, age, odd, vary }`: `stone` a key of the register or a list to pick from, `lay` a key
      of `LAYINGS` or `[key, options]`, `age` in years, `odd` single stones of another kind as `[{ share, stone }]`
    @param {object[]} [o.repairs] - Oldest first: what `planPatch()` takes (`cause`, `at` in plan, `size`, `turn`, `age`) plus
      `stone`, `lay`, `odd`, and `level` for a measured step in metres
    @param {object} [o.gutter] - `{ side: 'minX' | 'maxX' | 'minZ' | 'maxZ' | 'middleX' | 'middleZ', rows = 2, stone, depth = 0.016, age }`:
      a channel of long stones along the street, hollowed by `depth`
    @param {object[]} [o.gullies] - `{ at, size }` of the openings left for `createGully()`
    @param {number} [o.stepMax] - Largest step at the edge of a repair, m. The step a cause leads to is held to it; a
      `level` beyond it is refused.
    @param {number} [o.year] - With `place`, the audit asks whether the stones belong there
    @returns {object} Group with `userData.api.heightAt(x, z)`, the walked surface, and `userData.nxPaving`, the record for `auditPaving()`
    """
    given, rect, height, main, repairs, gutter, gullies, stepMax, year, place, damp, over, ppm, seed, cell, open, roughness = fields(opts,
        name=None, rect=undefined, height=undefined, main=undefined, repairs=[], gutter=None, gullies=[],
        stepMax=LEVEL_CHANGE_MAX, year=None, place=None, damp=None, over=None, ppm=230, seed=1, cell=0.05, open=["minX",
        "maxX", "minZ", "maxZ"], roughness=0.88)
    if height is undefined:
        height = lambda *_: 0
    name = uid("Paving", given)
    if not (isinstance(rect, list) and len(rect) == 4 and every(rect, is_finite) and rect[1] > rect[0]
            and rect[3] > rect[2]):
        raise RangeError("createPaving: rect must be [x0, x1, z0, z1]")
    if not js_get(main, "stone"):
        raise JsTypeError("createPaving: main.stone is required")
    if not (stepMax >= 0 and stepMax <= 0.05):
        raise RangeError(f"createPaving: stepMax {text(stepMax)} is outside 0..0.05")
    x0, x1, z0, z1 = take(rect, 4)
    ground = measureGround(rect, height)
    U, V = length(ground.u), length(ground.v)
    if max_(U, V) * ppm > 4096:
        raise RangeError(f"createPaving: {fixed(max_(U, V), 1)} m at {text(ppm)} px/m needs more than 4096 px; lower ppm or use two pavings")

    def layer(spec, n, more, *_):
        own = default(spec.seed, seed * 101 + n * 17)
        stoneKeys = listOf(spec.stone)
        for_each(stoneKeys, stoneSpec)
        age = default(spec.age, 40)
        return merge(conditionOf(age), Obj(pack=0.2, vary=1, odd=[]), spec, Obj(age=age, seed=own, stones=stoneKeys,
            lay=layingOf(default(spec.lay, "rows"), own)), more)
    layers = [layer(main, 0, Obj(cause=None, why=None, level=0, dish=0, edge=None))]
    def middleOf(x=undefined, z=undefined, *_):
        src = find_with(layers[0].lay, x)
        a, b = src.x, src.z
        return [a, b]
    if gutter:
        side = gutter.side
        if side is undefined:
            side = "minX"
        rows = gutter.rows
        if rows is undefined:
            rows = 2
        depth = gutter.depth
        if depth is undefined:
            depth = 0.016
        stone = gutter.stone
        if stone is undefined:
            stone = ["granite", "warmGranite", "granite", "basalt"]
        age = gutter.age
        if age is undefined:
            age = default(main.age, 60)
        rest = omit(gutter, "side", "rows", "depth", "stone", "age")
        along = "x" if Regex("Z$").test(side) else "z"
        across = V if along == "x" else U
        w = default(rest.width, 0.108)
        wide = rows * w
        middle = wide / 2 if side.startswith("min") else across - wide / 2 if side.startswith("max") else across / 2
        if not side in ("minX", "maxX", "minZ", "maxZ", "middleX", "middleZ",):
            raise RangeError(f"createPaving: unknown gutter side \"{text(side)}\"")
        lay = ["rows", Obj(l=0.26, w=w, vary=0.45, rowVary=0.06, angle=PI / 2 if along == "z" else 0,
            ox=middle + wide / 2 if along == "z" else 0, oz=0 if along == "z" else middle - wide / 2, corner=0.02)]
        layers.append(layer(merge(Obj(stone=stone, age=age, vary=1.3, pack=0.12, lay=lay), rest), 1, Obj(cause="gutter",
            why="rows of long stones carry the rain along the street", level=0, dish=depth, dishAt=wide / 2, edge="cut",
            outline=lambda x, z=undefined, *_: wide / 2 - abs_((x if along == "z" else z) - middle))))
    def fn(r, i):
        stone = r.stone
        lay = r.lay
        odd = r.odd
        level = r.level
        if level is undefined:
            level = None
        vary = r.vary
        event = omit(r, "stone", "lay", "odd", "level", "vary")
        if not stone:
            raise JsTypeError(f"createPaving: repair \"{text(event.cause)}\" needs a stone")
        if truthy(event.at) and not (event.at[0] >= x0 and event.at[0] <= x1 and event.at[1] >= z0
                and event.at[1] <= z1):
            raise RangeError(f"createPaving: {text(event.cause)} at {join(event.at, ", ")} lies outside its paving")
        p = planPatch(Obj(kind="paving", w=U, h=V, seed=seed * 7 + 3, cell=middleOf),
            merge(Obj(seed=seed * 101 + i * 17), event, Obj(stones=True), Obj(at=[ground.u.walked(event.at[0]),
            ground.v.walked(event.at[1])]) if truthy(event.at) else Obj()))
        if level is not None and abs_(level) > stepMax:
            raise RangeError(f"createPaving: {text(p.cause)} asks for a step of {fixed(level * 1000, 1)} mm, the limit is {fixed(stepMax * 1000, 1)} mm")
        p.heightStep = min_(stepMax, max_(-stepMax, p.heightStep)) if nil(level) else level
        p.walkable = abs_(p.heightStep) <= LEVEL_CHANGE_MAX
        cut = p.edge.kind == "cut"
        # Slabs and tiles are not cut to a curve: for them the hole is squared first
        cs, sn = math.cos(p.turn), math.sin(p.turn)
        def squared(x=undefined, z=undefined, *_):
            dx, dz = x - p.at[0], z - p.at[1]
            return min_(p.size[0] / 2 - abs_(dx * cs + dz * sn), p.size[1] / 2 - abs_(dz * cs - dx * sn))
        about = ["rings", merge(Obj(x=p.at[0], z=p.at[1]), lay[1])] if truthy(lay) and isinstance(lay,
            list) and js_at(lay, 0) == "rings" else lay
        layers.append(layer(Obj(stone=stone, lay=about, odd=default(odd, []), vary=default(vary, 1), age=p.age,
            seed=p.seed), len(layers), Obj(cause=p.cause, why=p.why, level=p.heightStep, dish=0, edge=p.edge.kind,
            outline=p.outline if not cut else squared if Regex("^(slabs|offcuts)$").test(listOf(lay)[0])
            else p.inside)))
        return p
    patches = map_with(repairs, fn)

    plan = layOut(layers, U, V, ppm)
    wetness = (lambda x=undefined, z=undefined, *_: damp(ground.u.plan(x),
        ground.v.plan(z))) if damp else (lambda x=undefined, z=undefined, *_: step(-0.35, 0.05, layers[1].outline(x,
        z)) if js_get(js_at(layers, 1), "cause") == "gutter" else 0)
    painted = paint(plan, layers, ppm, Obj(damp=wetness, over=over and (lambda x=undefined, z=undefined, info=undefined,
        *_: over(ground.u.plan(x), ground.v.plan(z), info))))

    # Height over the bare ground at a place measured along it. A repair across the gutter keeps its hollow, as water has to
    # pass; round a gully the paving falls to the bottom of the gutter, where the grate lies.
    channel = layers[1] if js_get(js_at(layers, 1), "cause") == "gutter" else None
    def relief(u, v=undefined, *_):
        hollow = -channel.dish * step(0, channel.dishAt, channel.outline(u, v)) if channel else 0
        for n in range(len(layers) - 1, 0, -1):
            L = layers[n]
            if L == channel:
                continue
            d = L.outline(u, v)
            if d > 0:
                return mix(hollow, (-default(js_get(channel, "dish"), 0) if L.cause == "gully" else hollow) + L.level,
                    step(0, 0.05, d))
        return hollow
    def heightAt(x, z=undefined, *_):
        return height(x, z) + relief(ground.u.walked(x), ground.v.walked(z))

    # A grid fine enough for the steps, with lines on the edges of the openings
    def fn_2(opts):
        x, z = take(opts.at, 2)
        size = opts.size
        if size is undefined:
            size = 0.3
        a, b = take(size if length(listOf(size)) == 2 else [size, size], 2)
        return [x - a / 2, x + a / 2, z - b / 2, z + b / 2]
    holes = [fn_2(v) for v in gullies]
    def lines(a, b, extra=undefined):
        n = max_(1, ceil(div(b - a, cell)))
        all_ = sort([*[a + div((b - a) * i, n) for i in irange(n + 1)], *[v for v in extra if v > a and v < b]],
            lambda p, q: p - q)
        return [v for i, v in enumerate(all_) if i == 0 or v - js_at(all_, i - 1) > 1e-6]
    xs = lines(x0, x1, flat([[q[0], q[1]] for q in holes]))
    zs = lines(z0, z1, flat([[q[2], q[3]] for q in holes]))
    positions = []
    normals = []
    uvs = []
    index = []
    E = 0.012
    n = T.Vector3()
    for z in zs:
        for x in xs:
            positions.extend([x, heightAt(x, z), z])
            n.set(div(heightAt(max_(x0, x - E), z) - heightAt(min_(x1, x + E), z), min_(x1, x + E) - max_(x0, x - E)),
                1, div(heightAt(x, max_(z0, z - E)) - heightAt(x, min_(z1, z + E)), min_(z1, z + E) - max_(z0,
                z - E))).normalize()
            normals.extend([n.x, n.y, n.z])
            uvs.extend([div(ground.u.walked(x), U), 1 - div(ground.v.walked(z), V)])
    j = 0
    while j + 1 < len(zs):
        i = 0
        while i + 1 < len(xs):
            mx, mz = (xs[i] + xs[i + 1]) / 2, (zs[j] + zs[j + 1]) / 2
            if any(mx > a and mx < b and mz > c and mz < d for a, b, c, d, *_ in holes):
                i += 1
                continue
            a = j * len(xs) + i
            b = a + len(xs)
            index.extend([a, b, a + 1, a + 1, b, b + 1])
            i += 1
        j += 1
    geometry = T.BufferGeometry()
    geometry.setAttribute("position", T.Float32BufferAttribute(positions, 3))
    geometry.setAttribute("normal", T.Float32BufferAttribute(normals, 3))
    geometry.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geometry.setIndex(index)
    material = K.mat("#FFFFFF", roughness, 0.01, Obj(map=texture(painted.color, plan.W, plan.H, T.SRGBColorSpace),
        normalMap=texture(painted.normal, plan.W, plan.H, T.NoColorSpace), unique=True, name="paving"))
    group = K.anchor(parent, name)
    mesh = K.mesh(group, geometry, material)
    mesh.name = f"{text(name)}.stones"
    mesh.castShadow = False
    mesh.receiveShadow = True
    assign(mesh.userData, Obj(nxOpen="sheet", nxNoBake=True, nxShadowSet=True, nxNoShadow=True))
    group.userData.api = Obj(heightAt=heightAt)
    def fn_3(opts):
        inside = opts.inside
        outline = opts.outline
        fill = opts.fill
        p = omit(opts, "inside", "outline", "fill")
        return p
    group.userData.nxPatches = [fn_3(v) for v in patches]
    group.userData.nxPaving = Obj(rect=rect, year=year, place=place, stepMax=stepMax, open=open, holes=holes, ppm=ppm,
        W=plan.W, H=plan.H, id=plan.id, stones=plan.stones, size=[U, V], plan=lambda u=undefined, v=undefined,
        *_: [ground.u.plan(u), ground.v.plan(v)], heightAt=heightAt, layers=[Obj(cause=it.cause, why=it.why,
        stones=[*Set([*it.stones, *[q.stone for q in it.odd]])], lay=it.lay.key, stone=it.lay.size, angle=it.lay.angle,
        level=it.level, dish=it.dish, edge=it.edge, age=it.age, outline=it.outline) for it in layers])
    return group

