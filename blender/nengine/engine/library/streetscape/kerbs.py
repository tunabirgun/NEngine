# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/kerbs.js. Do not edit.
"""NEngine Kerbs and Gullies

  createKerb(K, parent, { from: [1.5, -3], to: [1.5, 3], ground: street.userData.api.heightAt, seed: 4 });
  createGully(K, parent, { at: [-1.35, -2.6], ground: street.userData.api.heightAt });

Kerbstones differ in length and stone, follow the ground from end to end and can be lowered at a crossing. A gully is a
cast grate over a real shaft; leave its opening in the paving with `createPaving({ gullies: [{ at, size }] })`.
"""
import math
from ...js import (Float32Array, Obj, RangeError, at, default, div, fold, for_each, from_end, irange, nil, put, take,
    text, undefined)
from ...core import three as T
from ...core.math import hash2
from ..common import uid
from .atlas import createSheetAtlas
from .raster import (fbm, mix, noise, rgb, step)
from .stones import stoneSpec, stoneTint

ceil = math.ceil
floor = math.floor
hypot = math.hypot
max_ = max
min_ = min

# Widest slot of a grate that people walk over, m: ADA Standards (2010) 302.3.
GRATE_OPENING_MAX = 0.013
# Usual height of a kerb over the road, m: Buckinghamshire Council, Technical design information, which also lowers it to 0 to 6 mm at crossings.
KERB_UPSTAND = 0.125

def createKerb(K, parent, opts):
    """A row of kerbstones along a straight line.

    @param {object} o
    @param {number[]} o.from - `[x, z]` of the start, on the middle line of the kerb
    @param {number[]} o.to - `[x, z]` of the end
    @param {Function} o.ground - `(x, z) => y` of the road beside it
    @param {number} [o.upstand] - Height over the road
    @param {number} [o.width] - 0.15 for a modern kerb, about 0.30 for old granite ones
    @param {number[]} [o.lengths] - Shortest and longest stone, measured along the slope
    @param {string[]} [o.stones] - Keys of the register to pick from
    @param {object[]} [o.drops] - Lowered stretches: `[{ at, width, upstand = 0.006 }]`, `at` in metres from the start
    @param {object} [o.special] - Single stones by number: `{ 5: { stone, paint: '#B68C2C' } }`
    @param {object} [o.atlas] - A sheet atlas shared by a street; finish it yourself
    """
    given = opts.name
    if given is undefined:
        given = None
    from_ = opts["from"]
    to = opts.to
    ground = opts.ground
    if ground is undefined:
        ground = lambda *_: 0
    upstand = opts.upstand
    if upstand is undefined:
        upstand = KERB_UPSTAND
    width = opts.width
    if width is undefined:
        width = 0.15
    bury = opts.bury
    if bury is undefined:
        bury = 0.12
    lengths = opts.lengths
    if lengths is undefined:
        lengths = [0.45, 0.95]
    gap = opts.gap
    if gap is undefined:
        gap = 0.008
    radius = opts.radius
    if radius is undefined:
        radius = 0.014
    stones = opts.stones
    if stones is undefined:
        stones = ["granite", "granite", "granite", "warmGranite", "basalt"]
    drops = opts.drops
    if drops is undefined:
        drops = []
    special = opts.special
    if special is undefined:
        special = Obj()
    wear = opts.wear
    if wear is undefined:
        wear = 1
    seed = opts.seed
    if seed is undefined:
        seed = 1
    year = opts.year
    if year is undefined:
        year = None
    place = opts.place
    if place is undefined:
        place = None
    shared = opts.atlas
    if shared is undefined:
        shared = None
    name = uid("Kerb", given)
    plan = hypot(to[0] - from_[0], to[1] - from_[1])
    if not plan > lengths[0]:
        raise RangeError("createKerb: the kerb is shorter than one stone")
    if not (lengths[0] > 0.1 and lengths[1] >= lengths[0]):
        raise RangeError("createKerb: lengths must be [shortest, longest]")
    for_each(stones, stoneSpec)
    dir = [div(to[0] - from_[0], plan), div(to[1] - from_[1], plan)]
    def roadAt(s, *_):
        return ground(from_[0] + dir[0] * s, from_[1] + dir[1] * s)
    # Lowered stretches end in stones that slope from one height to the other
    ends = [0, plan]
    for d in drops:
        if not (d.at - d.width / 2 > 0.3 and d.at + d.width / 2 < plan - 0.3):
            raise RangeError("createKerb: a lowered stretch needs 0.3 m of kerb at each end")
        ends.extend([d.at - d.width / 2 - 0.45, d.at - d.width / 2, d.at + d.width / 2, d.at + d.width / 2 + 0.45])
    ends.sort()
    def heightOver(s):
        def fn(h, d):
            out = abs(s - d.at) - d.width / 2
            return min_(h, mix(default(d.upstand, 0.006), upstand, min_(1, max_(0, out / 0.45))))
        return fold(drops, fn, upstand)
    def walked(a, b=undefined):
        return hypot(b - a, roadAt(b) - roadAt(a))
    cuts = [0]
    n = 0
    k = 0
    while k + 1 < len(ends):
        a, b = max_(0, ends[k]), min_(plan, ends[k + 1])
        long = walked(a, b)
        if long < 0.05:
            k += 1
            continue
        sizes = []
        sum = 0
        while sum < long - lengths[0] * 0.5:
            sizes.append(mix(lengths[0], lengths[1], hash2((n := n + 1) - 1, 7, seed)))
            sum += from_end(sizes, -1)
        s = a
        for l in sizes:
            # the run is stretched or pressed a little so that the last stone fits
            s += div((b - a) * l, sum)
            cuts.append(s)
        put(cuts, len(cuts) - 1, b)
        k += 1

    atlas = createSheetAtlas(K, Obj(width=1024)) if nil(shared) else shared
    g = K.anchor(parent, name, from_[0], 0, from_[1])
    g.rotation.y = math.atan2(-float(dir[1]), dir[0])
    record = []
    i = 0
    while i + 1 < len(cuts):
        a, b = cuts[i], cuts[i + 1]
        own = default(at(special, i), Obj())
        kind = at(stones, floor(hash2(i, 9, seed) * len(stones))) if nil(own.stone) else own.stone
        paint = rgb(own.paint) if own.paint else None
        q = Obj(kind=kind, h1=hash2(i, 11, seed), h2=hash2(i, 12, seed), x=0, z=0)
        h = upstand + bury
        run = b - a - gap
        l_2 = walked(a, b) - gap
        def fn(sheet=undefined, *_, q=q, i=i, l_2=l_2, paint=paint):
            def fn(u=undefined, v=undefined, *_):
                c = stoneTint(q, u + i * 3, v)
                edge = 0.86 + 0.14 * step(0, 0.014, min_(u, l_2 - u))
                worn = 1 + wear * (0.12 * (noise(u * 5 + i, v * 9, seed) - 0.5) + 0.10 * (fbm(u * 17 + i * 3, v * 17,
                    seed + 2) - 0.5))
                foot = 1 - 0.16 * step(width + upstand * 0.55, width + upstand, v)  # splashed dirt at the road
                keep = step(0.62, 0.46, 0.55 * fbm(u * 11, v * 13, seed + 4) + 0.45 * noise(u * 44, v * 44,
                    seed + 5)) if paint else 0
                return [mix(t, at(paint, k) if paint else 0, keep) * edge * worn * foot for k, t in enumerate(c)]
            return sheet.each(fn)
        face = atlas.face(l_2, width + h, fn, Obj(ppm=200))
        geo = K.roundedBox(T.Group(), atlas.mats.matte, 0, 0, 0, run, h, width, Obj(radius=radius)).geometry.clone()
        p = geo.attributes.position
        normal = geo.attributes.normal
        uv = Float32Array(p.count * 2)
        def inner(t):
            return min_(0.985, max_(0.015, t))
        for k in irange(p.count):
            x, y, z = p.getX(k), p.getY(k), p.getZ(k)
            s = a + gap / 2 + x + run / 2
            # The picture runs along the stone, over the top from the back edge and down the face, on both sides alike
            down = h / 2 - y
            end = abs(normal.getX(k)) > 0.7  # the ends show a cut face of the same stone
            uv[2 * k] = inner(div(z + width / 2, l_2) + 0.1 if end else div(x, run) + 0.5)
            uv[2 * k + 1] = 1 - inner(div(z + width / 2 if down < radius * 1.2 and not end else width + down,
                width + h))
            p.setXYZ(k, s, roadAt(s) + (heightOver(s) + (y - h / 2) if y > 0 else y + h / 2 - bury), z)
        geo.setAttribute("uv", T.BufferAttribute(uv, 2))
        geo.computeVertexNormals()
        m = atlas.piece(g, geo, [[0, p.count, face, False]], "matte")
        m.name = f"{text(name)}.{i}"
        def top(s, *_):
            return roadAt(s) + heightOver(s)
        record.append(Obj({"from": a, "to": b, "length": l_2, "stone": kind, "painted": bool(paint), "top": [top(a),
            top(b)], "over": [heightOver(a), heightOver(b)]}))
        i += 1
    if not shared:
        atlas.finish(g)
    g.userData.nxKerb = Obj({"from": from_, "to": to, "plan": plan, "gap": gap, "width": width, "lengths": lengths,
        "upstand": upstand, "drops": drops, "year": year, "place": place, "stones": record, "road": roadAt})
    return g

def createGully(K, parent, opts):
    """A cast grate over a shaft, lying in the paving.

    @param {object} o
    @param {number[]} o.at - `[x, z]` of its middle, the same as in `createPaving({ gullies })`
    @param {Function} o.ground - Height of the paving; the grate takes its slope
    @param {number|number[]} [o.size] - Outer size of the frame along x and z
    @param {'x'|'z'} [o.travel] - The way people and wheels pass: the slots lie across it
    @param {number} [o.slot] - Width of the slots
    """
    given = opts.name
    if given is undefined:
        given = None
    x, z = take(opts.at, 2)
    ground = opts.ground
    if ground is undefined:
        ground = lambda *_: 0
    size = opts.size
    if size is undefined:
        size = 0.3
    travel = opts.travel
    if travel is undefined:
        travel = "z"
    slot = opts.slot
    if slot is undefined:
        slot = 0.012
    bar = opts.bar
    if bar is undefined:
        bar = 0.016
    frame = opts.frame
    if frame is undefined:
        frame = 0.026
    depth = opts.depth
    if depth is undefined:
        depth = 0.3
    tone = opts.tone
    if tone is undefined:
        tone = "#45423F"
    seed = opts.seed
    if seed is undefined:
        seed = 1
    shared = opts.atlas
    if shared is undefined:
        shared = None
    name = uid("Gully", given)
    w, d = take(size if isinstance(size, list) else [size, size], 2)
    if not (slot > 0.004 and slot < 0.08 and w > 4 * frame and d > 4 * frame):
        raise RangeError("createGully: slot or size is out of range")
    atlas = createSheetAtlas(K, Obj(width=256)) if nil(shared) else shared
    # Just outside the frame, where the paving meets it
    l, r, n, f = ground(x - w / 2, z), ground(x + w / 2, z), ground(x, z - d / 2), ground(x, z + d / 2)
    top = (l + r + n + f) / 4 - 0.001
    g = atlas.ground(parent, x, top, z, Obj(pitchX=math.atan(div(r - l, w)), pitchZ=math.atan(div(f - n, d)),
        name=name))
    def rust(W, H, *_):
        def fn(s=undefined, *_):
            c = rgb(tone)
            def fn(u=undefined, v=undefined, *_):
                k = 12 * (noise(u * 30, v * 30, seed) - 0.5)
                a = 0.4 * step(0.5, 0.75, fbm(u * 14, v * 14, seed + 1))
                return [mix(c[0] + k, 112, a), mix(c[1] + k, 82, a), mix(c[2] + k, 62, a)]
            s.each(fn)
        return atlas.face(W, H, fn, Obj(ppm=200))
    def iron(px, py, a, b):
        return atlas.box(g, tone, px, py, -0.014, a, b, 0.028, Obj(metal=True, faces=Obj(pz=rust(a, b))))
    iron(0, d / 2 - frame / 2, w, frame).name = f"{text(name)}.frame"
    iron(0, -d / 2 + frame / 2, w, frame).name = f"{text(name)}.frame"
    iron(w / 2 - frame / 2, 0, frame, d - 2 * frame).name = f"{text(name)}.frame"
    iron(-w / 2 + frame / 2, 0, frame, d - 2 * frame).name = f"{text(name)}.frame"
    # Bars run across the way people pass; the slots between them are equal
    across = travel == "z"
    long, span = take([w - 2 * frame, d - 2 * frame] if across else [d - 2 * frame, w - 2 * frame], 2)
    count = ceil(div(span - slot, slot + bar))
    open = div(span - count * bar, count + 1)
    for i in irange(count):
        c = -span / 2 + open * (i + 1) + bar * (i + 0.5)
        (iron(0, c, long + 0.002, bar) if across else iron(c, 0, bar, long + 0.002)).name = f"{text(name)}.bar"
    wall = 0.012
    for s in [-1, 1]:
        atlas.box(g, "#2B2926", s * (w / 2 - wall / 2), 0, -0.028 - depth / 2, wall, d,
            depth).name = f"{text(name)}.shaft"
        atlas.box(g, "#2B2926", 0, s * (d / 2 - wall / 2), -0.028 - depth / 2, w - 2 * wall, wall,
            depth).name = f"{text(name)}.shaft"
    atlas.box(g, "#161514", 0, 0, -0.028 - depth + 0.006, w - 2 * wall, d - 2 * wall,
        0.012).name = f"{text(name)}.floor"
    if not shared:
        atlas.finish(g)
    g.userData.nxGully = Obj(at=[x, z], size=[w, d], slot=open, bars=count, travel=travel,
        slotsAcross="x" if across else "z", top=top, slope=[div(r - l, w), div(f - n, d)])
    return g

