# SPDX-License-Identifier: MIT
# Translated from src/library/cleaning.js. Do not edit.
"""NEngine Cleaning Tools & Litter

An upright broom of straw or fibre whose bristles bend against the ground, and litter that a broom can move.
`characters.planSweep()` leads both.
"""
import math
from ..js import (Float32Array, JsTypeError, Obj, RangeError, Uint8Array, at, default, div, fields, freeze_data, get,
    irange, is_finite, is_number, length as js_length, map_with, nil, power, rem, take, text, truthy, undefined, whole)
from ..core import three as T
from ..core.math import clamp, hash01, hashSeed, lerp
from .common import (expose, gripAnchor, markDynamic, seat, uid)
from .anchors import tagAnchors

UP = [0, 1, 0]
BACK = [-1, 0, 0]

def fitBroom(stature):
    """Length of a broom for a stature, both in metres: the upper hand lies below the breastbone."""
    if not is_number(stature) or not is_finite(stature) or stature < 1.0 or stature > 2.3:
        raise RangeError(f"fitBroom: expected stature in 1.0 to 2.3 m (got {text(stature)}; use figure.dims.height for a figure)")
    return 0.814 * stature

def fitDustpan(stature, height=0.085):
    """Handle length of a dustpan for a stature, both in metres: the grip lies at 0.473 x stature (0.785 m at 1.66 m)."""
    if not (stature > 0.5 and stature < 2.6):
        raise RangeError("fitDustpan: expected a stature in metres")
    if not (height > 0.025 and height < 0.25):
        raise RangeError("fitDustpan: expected a pan height in metres")
    return 0.473 * stature - height + 0.06

def createBroom(K, parent, opts=undefined, *_):
    """Upright broom. Origin in the middle of the bristle tips, handle along +Y, wide side along X, sweeping along Z.

    `length` of the whole broom (default 1.40 m, right for a person of 1.72 m; see `fitBroom()`), `width` of the tips, `bristles` their length, `fan`: 'straw' spreads
    towards the tips, 'flat' is a straight head. Grips `upper` and `lower` lie at `grips` metres from the tips.
    A broom in use is worn aslant: `slant` is the slope of the tips along X, so that they lie flat when the handle
    leans that way. `api.settle(ground, bend)` lets the bristles give to the ground, a plane `[nx, ny, nz, d]` in the
    frame of the broom with `d` the height of its origin, and pushes the tips `bend` metres along local Z.
    """
    if opts is undefined:
        opts = Obj()
    length, bristles, fan, radius, slant = fields(opts, length=1.40, bristles=0.34, fan="straw", radius=0.0135,
        slant=0.29)
    width = (0.30 if fan == "straw" else 0.34) if nil(opts.width) else opts.width
    upperY, lowerY = take(default(opts.grips, [0.915 * length, 0.685 * length]), 2)
    if not (length > 0.8 and length < 2) or not (bristles > 0.05 and bristles < 0.5 * length):
        raise RangeError("createBroom: expected a length of 0.8 to 2 m and shorter bristles")
    if fan != "straw" and fan != "flat":
        raise RangeError(f"createBroom: unknown fan \"{text(fan)}\"")
    if not upperY > lowerY + 0.12 or not lowerY > bristles + 0.1 or not upperY < length:
        raise RangeError("createBroom: grips must lie apart on the handle")
    g = markDynamic(seat(K.anchor(parent, uid("Broom", opts.name)), opts))
    name = g.name
    wood = K.mat("#9A7650", 0.8, 0.02) if nil(opts.woodMat) else opts.woodMat
    straw = K.mat("#C9A763" if fan == "straw" else "#7C5A3C", 0.95, 0) if nil(opts.strawMat) else opts.strawMat
    cord = K.mat("#8A4334", 0.85, 0) if nil(opts.cordMat) else opts.cordMat
    K.cylOn(g, wood, 0, bristles - 0.05, 0, radius, length - bristles + 0.05, 14).name = f"{text(name)}.handle"

    # Bundles of straw in rows: closed five-sided prisms, all in one mesh, each a little different in length.
    top = 0.034 if fan == "straw" else 0.9 * width
    deep = 0.03 if fan == "straw" else 0.034
    rows = 3
    cols = 15
    SIDES = 5
    RINGS = 5
    pos = []
    share = []
    foot = []
    index = []
    for r in range(rows):
        for c in range(cols):
            key = hashSeed(name, 100 * r + c)
            u = (c + 0.5 + 0.3 * (hash01(key, 1) - 0.5)) / cols - 0.5
            v = (r + 0.5) / rows - 0.5
            cut = slant * u * width + (0 if r == 1 else 0.010 * hash01(key, 2))
            first = whole(len(pos) / 3)
            for k in range(RINGS):
                y = lerp(cut, bristles, div(k, RINGS - 1))
                w = div(k, RINGS - 1)
                x = u * lerp(width, top, power(w, 0.8) if fan == "straw" else w)
                z = v * lerp(0.07, deep, w)
                thick = lerp(0.0075, 0.0055, w)
                for s in range(SIDES):
                    a = 2 * math.pi * (s + 0.5 * k) / SIDES
                    pos.extend([x + thick * math.cos(a), y, z + thick * math.sin(a)])
                    share.append(w)
                    foot.append(cut)
            k = 0
            while k + 1 < RINGS:
                for s in range(SIDES):
                    a, b = first + k * SIDES + s, first + k * SIDES + (s + 1) % SIDES
                    index.extend([a, a + SIDES, b, b, a + SIDES, b + SIDES])
                k += 1
            last = first + (RINGS - 1) * SIDES
            s = 1
            while s + 1 < SIDES:
                index.extend([first, first + s, first + s + 1])
                index.extend([last, last + s + 1, last + s])
                s += 1
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setIndex(index)
    geo.computeVertexNormals()
    head = K.mesh(g, geo, straw)
    head.name = f"{text(name)}.bristles"
    bandR, bandY = take([0.032, bristles - 0.045] if fan == "straw" else [0, 0], 2)
    if fan == "straw":
        for k, y in enumerate([bandY, bandY - 0.05]):
            band = K.cyl(g, cord, 0, y, 0, bandR + 0.012 * k, 0.014, 18)
            band.scale.z = 0.82 - 0.12 * k
            band.name = f"{text(name)}.cord.{text(k)}"
    else:
        K.box(g, wood, 0, bristles, 0, width * 0.96, 0.036, 0.05).name = f"{text(name)}.stock"

    rest = Float32Array(pos)

    def settle(item=undefined, bend=undefined, *_):
        """Bristles stand on the ground: what would go under it is pressed together, and the tips trail by `bend`."""
        if item is undefined:
            item = [0, 1, 0, 0]
        nx, ny, nz, d = take(item, 4)
        if bend is undefined:
            bend = 0
        b = clamp(bend, -0.6 * bristles, 0.6 * bristles)
        p = geo.attributes.position
        for i in irange(p.count):
            w = share[i]
            low = (1 - w) * (1 - w)
            x = rest[3 * i]
            z = rest[3 * i + 2] + b * low
            ground = div(-(d + nx * x + nz * (rest[3 * i + 2] + b)), ny)
            p.setY(i, lerp(min(max(foot[i], ground), 0.8 * bristles), bristles, w))
            p.setZ(i, z)
        p.needsUpdate = True

    frames = [Obj(name=label, node=gripAnchor(K, g, f"{text(name)}.{text(label)}", 0, y, 0, "power_16"), y=UP, z=BACK,
        radius=radius, length=0.1, hands=1, role="operate", handPose="power_16") for label, y in [["upper", upperY],
        ["lower", lowerY]]]
    tagAnchors(g, Obj(grips=frames))
    return expose(g, Obj(settle=settle), Obj(), Obj(kind="broom", length=length, width=width, bristles=bristles,
        slant=slant, shaftRadius=radius, grips=Obj(upper=upperY, lower=lowerY), tips=Obj(sides=SIDES, rings=RINGS,
        bundles=rows * cols)))

def createDustpan(K=undefined, parent=undefined, opts=undefined, *_):
    """Long-handled dustpan. Origin in the middle of the lip on the ground, into the pan along +Z, handle upright at the
    back. Floor, two sides and back are closed solids with thickness; grip `top` lies 6 cm under the end of the handle.
    `info.floor(z)` gives the height of the inside floor above the ground at depth `z`.
    """
    if opts is undefined:
        opts = Obj()
    width, depth, height, stick = fields(opts, width=0.25, depth=0.22, height=0.085, stick=0.76)
    if not (width > 0.1 and width < 0.8) or not (depth > 0.08 and depth < 0.6) or not (height > 0.025
            and height < 0.25):
        raise RangeError("createDustpan: expected width 0.1 to 0.8 m, depth 0.08 to 0.6 m and height 0.025 to 0.25 m")
    if not (stick > 0.15 and stick < 1.8):
        raise RangeError("createDustpan: expected a handle length of 0.15 to 1.8 m")
    g = markDynamic(seat(K.anchor(parent, uid("Dustpan", opts.name)), opts))
    name = g.name
    pan = K.mat("#9BA7AD", 0.48, 0.35) if nil(opts.panMat) else opts.panMat
    wood = K.mat("#9A7650", 0.8, 0.02) if nil(opts.woodMat) else opts.woodMat
    # Pan shell geometry (E: own estimate sized to match commercial standing dustpans, ~25 x 22 x 8.5 cm).
    t = 0.003  # wall thickness (E: 3 mm solid shell for clean rendering and watertightness)
    lipTop = 0.0018  # front lip height at z = 0 (E: thin swept edge flush with ground)
    backTop = 0.0045  # rear inside floor height at z = depth (E: slight inward slope)
    def floor(z=undefined, *_):
        return lerp(lipTop, backTop, clamp(div(z, depth)))

    # Closed solid prism from two matching convex rings `a` and `b`.
    def prism(part, a, b, mat=undefined):
        n = js_length(a)
        pos = []
        for ring in [a, b]:
            for q in ring:
                pos.extend([q[0], q[1], q[2]])
        idx = []
        i = 1
        while i + 1 < n:
            idx.extend([0, i + 1, i, n, n + i, n + i + 1])
            i += 1
        for i in irange(n):
            j = rem(i + 1, n)
            idx.extend([i, j, n + i, j, n + j, n + i])
        geo = T.BufferGeometry()
        geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
        geo.setIndex(idx)
        K.ensureOutward(geo)
        flat = geo.toNonIndexed()
        flat.computeVertexNormals()
        K.applyBoxProjectedUVs(flat, 0.25)
        m = K.solid(K.mesh(g, flat, mat))
        m.name = f"{text(name)}.{text(part)}"
        return m

    hw = 0.5 * width
    # Floor sits flat on y = 0 under the whole pan; inside rises slightly from a thin lip to the back.
    prism("floor", [[-hw, 0, 0], [hw, 0, 0], [hw, 0, depth], [-hw, 0, depth]], [[-hw, lipTop, 0], [hw, lipTop, 0], [hw,
        backTop, depth], [-hw, backTop, depth]], pan)
    # Two sides on top of the floor (no coplanar outer overlap): low front flare rising to `height` at the back (E).
    zLead = min(0.012, 0.1 * depth)
    zRise = min(0.026, 0.2 * depth)
    noseH = min(0.030, 0.55 * height)
    def sideProfile(x):
        return [[x, floor(zLead), zLead], [x, noseH, zRise], [x, height, depth], [x, floor(depth), depth]]
    prism("side.left", sideProfile(-hw), sideProfile(-hw + t), pan)
    prism("side.right", sideProfile(hw - t), sideProfile(hw), pan)
    # Back wall closing the rear of the pan.
    prism("back", [[-hw, 0, depth], [hw, 0, depth], [hw, height, depth], [-hw, height, depth]], [[-hw, 0, depth + t],
        [hw, 0, depth + t], [hw, height, depth + t], [-hw, height, depth + t]], pan)
    # Socket at the top of the back wall and upright handle (handle radius 0.0105 m per grip spec; socket dimensions E).
    radius = 0.0105
    handleZ = depth - 0.012
    sockDrop = min(0.014, 0.3 * height)
    K.cylOn(g, pan, 0, height - sockDrop, handleZ, 0.014, sockDrop + 0.036, 16).name = f"{text(name)}.socket"
    K.cylOn(g, wood, 0, height, handleZ, radius, stick, 14).name = f"{text(name)}.handle"

    gripY = height + stick - 0.06
    grip = Obj(name="top", node=gripAnchor(K, g, f"{text(name)}.top", 0, gripY, handleZ, "power_16"), y=UP, z=BACK,
        radius=radius, length=0.1, hands=1, role="operate", handPose="power_16")
    tagAnchors(g, Obj(grips=[grip]))
    return expose(g, Obj(), Obj(), Obj(kind="dustpan", width=width, depth=depth, height=height, stick=stick,
        floor=floor))

def createLitter(K, parent, opts=undefined, *_):
    """Dry leaves or scraps on the ground, all in one mesh. `count` pieces over `area` (`[x0, z0, x1, z1]` in metres of the
    parent). `ground: (x, z) => y` in stage metres lays each piece onto sloped paving. `api.place(i, x, z, turn, lift)`
    puts one on the ground; `api.put(i, position, quaternion)` sets any 3D place and turn (for heaps and dustpans);
    `info.start[i]` is `[x, z, turn]`.
    """
    if opts is undefined:
        opts = Obj()
    count, area, size, colors, ground = fields(opts, count=40, area=[-0.5, -0.5, 0.5, 0.5], size=0.042,
        colors=["#A9743C", "#8C5A33", "#C29149", "#6F5A3A"], ground=None)
    if not (count >= 1 and count <= 2000):
        raise RangeError("createLitter: expected 1 to 2000 pieces")
    if not nil(ground) and not callable(ground):
        raise JsTypeError("createLitter: expected ground to be a function (x, z) => y")
    g = markDynamic(seat(K.anchor(parent, uid("Litter", opts.name)), opts))
    name = g.name
    # A leaf is a thin curled lens: closed, so that it casts a shadow like everything else.
    SEG = 8
    shape = []
    for k in range(SEG):
        a = 2 * math.pi * k / SEG
        shape.append([math.cos(a), 0.52 * math.sin(a) * (1 - 0.25 * math.cos(a))])
    start = []
    parts = [Obj(pos=[], index=[], color=None) for _ in colors]
    where = []
    for i in irange(count):
        def r(k=undefined, *_):
            return hash01(hashSeed(name, i), k)
        start.append(freeze_data([lerp(area[0], area[2], r(1)), lerp(area[1], area[3], r(2)), 2 * math.pi * r(3)]))
        c = rem(math.floor(r(4) * len(colors)), len(colors))
        part = parts[c]
        first = whole(js_length(part.pos) / 3)
        s = 0.5 * size * lerp(0.7, 1.25, r(5))
        curl = lerp(0.10, 0.34, r(6)) * s
        local = []
        for lift in [0.0016, 0]:
            for x, z, *_ in shape:
                local.append([x * s, lift + 0.0004 + curl * x * x, z * s])
            local.append([0, lift + 0.0004, 0])
        for p in local:
            part.pos.extend(p)
        mid = first + SEG
        low = first + SEG + 1
        for k in range(SEG):
            n = (k + 1) % SEG
            part.index.extend([mid, first + n, first + k, low + SEG, low + k, low + n, first + k, first + n, low + k,
                first + n, low + n, low + k])
        where.append(Obj(c=c, first=first, local=local))
    def fn(part, c):
        if not js_length(part.pos):
            return None
        geo = T.BufferGeometry()
        geo.setAttribute("position", T.Float32BufferAttribute(part.pos, 3))
        geo.setIndex(part.index)
        geo.computeVertexNormals()
        m = K.mesh(g, geo, K.mat(colors[c], 0.95, 0))
        m.name = f"{text(name)}.{text(c)}"
        m.frustumCulled = False
        return m
    meshes = map_with(parts, fn)
    baseNormals = [Float32Array(m.geometry.attributes.normal.array) if m else None for m in meshes]
    turned = Uint8Array(count)
    def surfaceY(surface, wx, wz):
        gx = g.position.x
        gy = g.position.y
        gz = g.position.z
        yaw = g.rotation.y
        if not gx and not gy and not gz and not yaw:
            return surface(wx, wz)
        cs = math.cos(yaw)
        sn = math.sin(yaw)
        return surface(gx + wx * cs + wz * sn, gz - wx * sn + wz * cs) - gy

    def place(i=undefined, x=undefined, z=undefined, turn=undefined, lift=undefined, surface=undefined, *_):
        if turn is undefined:
            turn = 0
        if lift is undefined:
            lift = 0
        if surface is undefined:
            surface = ground
        src = where[i]
        c, first, local = src.c, src.first, src.local
        geo = meshes[c].geometry
        p = geo.attributes.position
        cs = math.cos(turn)
        sn = math.sin(turn)
        if surface:
            for k in range(len(local)):
                u, v, w = take(local[k], 3)
                wx = x + u * cs + w * sn
                wz = z - u * sn + w * cs
                p.setXYZ(first + k, wx, v + lift + surfaceY(surface, wx, wz), wz)
        else:
            for k in range(len(local)):
                u, v, w = take(local[k], 3)
                p.setXYZ(first + k, x + u * cs + w * sn, v + lift, z - u * sn + w * cs)
        p.needsUpdate = True
        # Restore resting vertex normals only if put() previously rotated this piece.
        if at(turned, i):
            n = geo.attributes.normal
            bn = baseNormals[c]
            for k in range(len(local)):
                b = 3 * (first + k)
                n.setXYZ(first + k, bn[b], bn[b + 1], bn[b + 2])
            n.needsUpdate = True
            turned[i] = 0

    _pv = T.Vector3()
    _pq = T.Quaternion()

    def put(i=undefined, position=undefined, quaternion=undefined, *_):
        if quaternion is undefined:
            quaternion = None
        src = where[i]
        c, first, local = src.c, src.first, src.local
        geo = meshes[c].geometry
        p = geo.attributes.position
        n = geo.attributes.normal
        bn = baseNormals[c]
        px = position[0] if isinstance(position, list) else get(position, "x")
        py = position[1] if isinstance(position, list) else get(position, "y")
        pz = position[2] if isinstance(position, list) else get(position, "z")
        if not truthy(quaternion):
            _pq.identity()
        elif isinstance(quaternion, list):
            _pq.set(quaternion[0], quaternion[1], quaternion[2], quaternion[3]).normalize()
        else:
            _pq.copy(quaternion).normalize()
        for k in range(len(local)):
            u, v, w = take(local[k], 3)
            _pv.set(u, v, w).applyQuaternion(_pq)
            p.setXYZ(first + k, px + _pv.x, py + _pv.y, pz + _pv.z)
            b = 3 * (first + k)
            _pv.set(bn[b], bn[b + 1], bn[b + 2]).applyQuaternion(_pq)
            n.setXYZ(first + k, _pv.x, _pv.y, _pv.z)
        p.needsUpdate = True
        n.needsUpdate = True
        turned[i] = 1

    for i_2, item in enumerate(start):
        x, z, turn = take(item, 3)
        place(i_2, x, z, turn)
    return expose(g, Obj(place=place, put=put), Obj(), Obj(kind="litter", count=count, start=freeze_data(start),
        size=size))

CLEANING_CATALOG = freeze_data(Obj(createBroom=createBroom, createDustpan=createDustpan, createLitter=createLitter))
