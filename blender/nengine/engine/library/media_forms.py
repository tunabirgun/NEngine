# SPDX-License-Identifier: MIT
# Translated from src/library/media_forms.js. Do not edit.
"""NEngine Media Forms: shared shapes for screens, devices and written media

  roundedOutline, loft, ringLoft, faceplate   closed solids for casings, bezels and tube faces
  createSection                               prism whose cross-section is rewritten every frame
  createQuadLayer                             bounded quads for luminous shapes, print and ink
  createLeaf, leafCurl                        one sheet bent out of a gutter, never stretched

Every dynamic form owns its buffers from construction; its setters allocate nothing and write
the whole buffer, so a vertex digest depends only on the current state.
"""
import math
from ..js import (Float32Array, Float64Array, Obj, Uint16Array, Uint32Array, default, div, fields, fill, fold, for_each,
    i32, irange, length, push, rem, same, take, truthy, undefined, whole, with_getters)
from ..core import three as T
from ..core.math import clamp, lerp
from ..kinematics.index import evalConicalPagePoint, evalConicalPageSchedule

PI = math.pi
HALF = PI / 2

def markLive(mesh, opts=undefined):
    """Marks a mesh whose vertices follow the frame: digested, never merged, never collided with."""
    collide, open = fields(opts, collide=False, open=None)
    mesh.userData.nxDynamicGeometry = True
    mesh.userData.nxNoBake = True
    if not collide:
        mesh.userData.nxNoCollide = True
    if open:
        mesh.userData.nxOpen = open
    mesh.frustumCulled = False
    return mesh

def recomputeNormals(geometry):
    """Area-weighted vertex normals of an indexed buffer, written in place."""
    p = geometry.attributes.position.array
    n = geometry.attributes.normal.array
    idx = geometry.index.array
    fill(n, 0)
    for i in range(0, len(idx), 3):
        a = idx[i] * 3
        b = idx[i + 1] * 3
        c = idx[i + 2] * 3
        ux = p[b] - p[a]
        uy = p[b + 1] - p[a + 1]
        uz = p[b + 2] - p[a + 2]
        vx = p[c] - p[a]
        vy = p[c + 1] - p[a + 1]
        vz = p[c + 2] - p[a + 2]
        x = uy * vz - uz * vy
        y = uz * vx - ux * vz
        z = ux * vy - uy * vx
        n[a] += x
        n[a + 1] += y
        n[a + 2] += z
        n[b] += x
        n[b + 1] += y
        n[b + 2] += z
        n[c] += x
        n[c + 1] += y
        n[c + 2] += z
    for i in range(0, len(n), 3):
        l = math.hypot(n[i], n[i + 1], n[i + 2])
        if l > 1e-20:
            n[i] /= l
            n[i + 1] /= l
            n[i + 2] /= l
        else:
            n[i] = 0
            n[i + 1] = 0
            n[i + 2] = 1
    geometry.attributes.normal.needsUpdate = True

def buffer(vertices, index, opts=undefined):
    opts = default(opts, Obj())
    colors = opts.colors
    if colors is undefined:
        colors = False
    geo = T.BufferGeometry()
    def add(name=undefined, size=undefined, *_):
        attr = T.BufferAttribute(Float32Array(vertices * size), size)
        attr.setUsage(T.THREE.DynamicDrawUsage)
        geo.setAttribute(name, attr)
        return attr.array
    add("position", 3)
    add("normal", 3)
    add("uv", 2)
    if colors:
        add("color", 3)
    geo.setIndex(T.BufferAttribute(Uint32Array(index) if vertices > 65535 else Uint16Array(index), 1))
    return geo

# ── Static solids ────────────────────────────────────────────────────────────
def roundedOutline(w, h, r=undefined, steps=undefined, cx=undefined, cy=undefined, sides=0):
    """Counter-clockwise outline of a rounded rectangle as `[x, y]` pairs. Every outline with the same
    `steps` and `sides` has the same number of points in the same order, so any two can be lofted
    together. `sides` adds points along each straight edge, for outlines laid on a curved surface.
    """
    if r is undefined:
        r = 0
    if steps is undefined:
        steps = 6
    if cx is undefined:
        cx = 0
    if cy is undefined:
        cy = 0
    c = clamp(r, 0, min(w, h) / 2)
    out = []
    for q in range(4):
        sx = 1 if q == 0 or q == 3 else -1
        sy = 1 if q < 2 else -1
        for i in irange(0, steps, last=True):
            a = (q + div(i, steps)) * HALF
            out.append([cx + sx * (w / 2 - c) + c * math.cos(a), cy + sy * (h / 2 - c) + c * math.sin(a)])
        # On toward the start of the next corner.
        ax, ay = take(out[len(out) - 1], 2)
        bx = cx + (-1 if q == 0 or q == 1 else 1) * (w / 2 if q % 2 else w / 2 - c)
        by = cy + (1 if q == 0 or q == 3 else -1) * (h / 2 - c if q % 2 else h / 2)
        for i in irange(1, sides, last=True):
            out.append([lerp(ax, bx, div(i, sides + 1)), lerp(ay, by, div(i, sides + 1))])
    return out

def sectionPoints(s, steps, *_):
    return [[x, y, s.z] for x, y, *_ in (s.outline if truthy(s.outline) else roundedOutline(s.w, s.h, default(s.r, 0),
        default(s.steps, steps), default(s.cx, 0), default(s.cy, 0)))]

def finishSolid(K, parent, material, positions, index, crease, uvScale):
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(positions, 3))
    geo.setIndex(index)
    geo = T.toCreasedNormals(geo, crease)
    geo.setAttribute("uv", T.Float32BufferAttribute(Float32Array(geo.attributes.position.count * 2), 2))
    K.applyBoxProjectedUVs(geo, uvScale)
    K.ensureOutward(geo)
    return K.solid(K.mesh(parent, geo, material))

def loft(K, parent=undefined, material=undefined, sections=undefined, opts=undefined):
    """Closed solid through convex `sections` `{ z, w, h, r, cx, cy }` (or `{ z, outline }`), z rising."""
    steps, crease, uvScale = fields(opts, steps=6, crease=0.6, uvScale=1)
    rings = [sectionPoints(s, steps) for s in sections]
    n = length(rings[0])
    pos = []
    idx = []
    for ring in rings:
        for p in ring:
            pos.extend(p)
    k = 0
    while k + 1 < len(rings):
        for i in irange(n):
            j = rem(i + 1, n)
            a = k * n + i
            b = k * n + j
            c = a + n
            d = b + n
            idx.extend([a, b, d, a, d, c])
        k += 1
    for k, flip in [[0, True], [len(rings) - 1, False]]:
        centre = whole(len(pos) / 3)
        sum = fold(rings[k], lambda s, p: [s[0] + div(p[0], n), s[1] + div(p[1], n)], [0, 0])
        pos.extend([sum[0], sum[1], rings[k][0][2]])
        for i in irange(n):
            a = k * n + i
            b = k * n + rem(i + 1, n)
            idx.extend([centre, b if flip else a, a if flip else b])
    return finishSolid(K, parent, material, pos, idx, crease, uvScale)

def ringLoft(K, parent, material, sections, opts=undefined):
    """Closed ring solid through `sections` visited in a loop: outer back, outer front, inner front, inner back."""
    steps, crease, uvScale = fields(opts, steps=6, crease=0.6, uvScale=1)
    rings = [sectionPoints(s, steps) for s in sections]
    n = length(rings[0])
    pos = []
    idx = []
    for ring in rings:
        for p in ring:
            pos.extend(p)
    for k in range(len(rings)):
        next_ = rem(k + 1, len(rings)) * n
        for i in irange(n):
            j = rem(i + 1, n)
            a = k * n + i
            b = k * n + j
            c = next_ + i
            d = next_ + j
            idx.extend([a, b, d, a, d, c])
    return finishSolid(K, parent, material, pos, idx, crease, uvScale)

def screenSurface(curve, sagitta, w, h):
    """Front surface of a display about the centre of its lit area: `depth(x, y)` is zero in the
    middle and falls to `-sagitta` at the corner of the `w` by `h` area.
    """
    if curve == "flat" or not sagitta > 0:
        return Obj(radius=math.inf, depth=lambda *_: 0)
    reach = math.hypot(w, h) / 2 if curve == "sphere" else w / 2
    radius = div(reach * reach + sagitta * sagitta, 2 * sagitta)
    def cap(d2, *_):
        return math.sqrt(max(0, radius * radius - d2)) - radius
    return Obj(radius=radius, depth=(lambda x=undefined, y=undefined, *_: cap(x * x + y * y)) if curve == "sphere"
        else (lambda x=undefined, *_: cap(x * x)))

def faceplate(K, parent, material, surface, opts):
    """Closed glass plate with a curved front, `back` metres behind the centre of that front."""
    w, h, r, back, rings, steps, sides = fields(opts, w=undefined, h=undefined, r=undefined, back=undefined, rings=7,
        steps=6, sides=0)
    outline = roundedOutline(w, h, r, steps, 0, 0, sides)
    n = len(outline)
    pos = [0, 0, 0]
    idx = []
    for k in irange(1, rings, last=True):
        for x, y, *_ in outline:
            pos.extend([div(x * k, rings), div(y * k, rings), surface.depth(div(x * k, rings), div(y * k, rings))])
    def at(k=undefined, i=undefined, *_):
        return 0 if k == 0 else 1 + (k - 1) * n + rem(i, n)
    for k in irange(rings):
        for i in range(n):
            if k > 0:
                idx.extend([at(k, i), at(k + 1, i), at(k + 1, i + 1), at(k, i), at(k + 1, i + 1), at(k, i + 1)])
            else:
                idx.extend([0, at(1, i), at(1, i + 1)])
    rear = whole(len(pos) / 3)
    for x, y, *_ in outline:
        pos.extend([x, y, -back])
    pos.extend([0, 0, -back])
    for i in range(n):
        j = rem(i + 1, n)
        idx.extend([at(rings, i), rear + i, rear + j, at(rings, i), rear + j, at(rings, i + 1), rear + n, rear + j,
            rear + i])
    return finishSolid(K, parent, material, pos, idx, 0.6, 1)

# ── Dynamic prism ────────────────────────────────────────────────────────────
def createSection(K, parent, name, material, n, opts=undefined):
    """Closed prism between two paths of `n` points in the local XY plane, `lower` and `upper`, drawn
    from `z0` to `z1`. Fill both paths, then call `write`. `mirror` is for sections whose lower path
    runs right to left. With `spans` the same section repeats along z, as spine bands do.
    With `endCurve > 1`, the end cap at `i = n - 1` follows `cap` (`endCurve + 1` `[x, y]` points
    from `lower[n-1]` to `upper[n-1]`), giving books a smoothly curved fore-edge with zero T-junctions.
    """
    mirror, spans, collide, endCurve = fields(opts, mirror=False, spans=1, collide=True, endCurve=1)
    lower = Float64Array(n * 2)
    upper = Float64Array(n * 2)
    M = max(1, i32(endCurve))
    cap = Float64Array((M + 1) * 2) if M > 1 else None
    # Separate vertices per face keep the edges crisp: lower, upper, front, rear, start cap, end cap.
    frontRearCount = (n - 1) * 2 + (M + 1) if M > 1 else n * 2
    endCapCount = (M + 1) * 2 if M > 1 else 4
    each = n * 4 + frontRearCount * 2 + 4 + endCapCount
    index = []
    def tri(a, b, c, *_):
        return push(index, a, c, b) if mirror else push(index, a, b, c)
    def quad(a=undefined, b=undefined, c=undefined, d=undefined, *_):
        tri(a, b, c)
        tri(a, c, d)
    for s in irange(spans):
        o = s * each
        oLower = o
        oUpper = o + n * 2
        oFront = o + n * 4
        oRear = oFront + frontRearCount
        oStart = oRear + frontRearCount
        oEnd = oStart + 4
        i = 0
        while i + 1 < n:
            a = oLower + i * 2
            b = oUpper + i * 2
            quad(a, a + 2, a + 3, a + 1)
            quad(b + 1, b + 3, b + 2, b)
            i += 1
        bodySegs = n - 2 if M > 1 else n - 1
        for i in irange(bodySegs):
            front = oFront + i * 2
            rear = oRear + i * 2
            quad(front, front + 2, front + 3, front + 1)
            quad(rear + 1, rear + 3, rear + 2, rear)
        if M > 1:
            # Fan from lower[n-2] across cap[0..M] and close to upper[n-2]: watertight, zero T-junctions.
            fL = oFront + (n - 2) * 2
            fU = fL + 1
            fCap = oFront + (n - 1) * 2
            rL = oRear + (n - 2) * 2
            rU = rL + 1
            rCap = oRear + (n - 1) * 2
            for k in range(M):
                tri(fL, fCap + k, fCap + k + 1)
                tri(rL, rCap + k + 1, rCap + k)
                ec = oEnd + k * 2
                quad(ec, ec + 2, ec + 3, ec + 1)
            tri(fL, fCap + M, fU)
            tri(rL, rU, rCap + M)
        else:
            quad(oEnd, oEnd + 1, oEnd + 2, oEnd + 3)
        quad(oStart, oStart + 1, oStart + 3, oStart + 2)
    geo = buffer(each * spans, index)
    mesh = markLive(K.solid(K.mesh(parent, geo, material)), Obj(collide=collide))
    mesh.name = name
    pos = geo.attributes.position.array
    uv = geo.attributes.uv.array
    at = 0
    def put(path=undefined, i=undefined, z=undefined, *_):
        nonlocal at
        px = path[i * 2]
        py = path[i * 2 + 1]
        pos[at * 3] = px
        pos[at * 3 + 1] = py
        pos[at * 3 + 2] = z
        uv[at * 2] = px + py
        uv[at * 2 + 1] = z
        at += 1

    def write(z0=undefined, z1=undefined, span=undefined, *_):
        nonlocal at
        if span is undefined:
            span = 0
        at = span * each
        for i in irange(n):
            put(lower, i, z0)
            put(lower, i, z1)
        for i in irange(n):
            put(upper, i, z0)
            put(upper, i, z1)
        frVerts = n - 1 if M > 1 else n
        for i in irange(frVerts):
            put(lower, i, z1)
            put(upper, i, z1)
        if M > 1:
            for k in range(M + 1):
                put(cap, k, z1)
        for i in irange(frVerts):
            put(lower, i, z0)
            put(upper, i, z0)
        if M > 1:
            for k in range(M + 1):
                put(cap, k, z0)
        put(lower, 0, z0)
        put(lower, 0, z1)
        put(upper, 0, z0)
        put(upper, 0, z1)
        if M > 1:
            for k in range(M + 1):
                put(cap, k, z0)
                put(cap, k, z1)
        else:
            put(lower, n - 1, z0)
            put(upper, n - 1, z0)
            put(upper, n - 1, z1)
            put(lower, n - 1, z1)
        if span == spans - 1:
            geo.attributes.position.needsUpdate = True
            geo.attributes.uv.needsUpdate = True
            recomputeNormals(geo)

    return Obj(mesh=mesh, lower=lower, upper=upper, cap=cap, write=write)

def createCurvedSlab(K, parent, name, material, nx, nz, opts=undefined):
    """Closed watertight curved slab over an `(nx + 1) x (nz + 1)` grid. Fill `top` and `bot`
    (`Float64Array((nx + 1) * (nz + 1) * 3)` with `top` above `bot` along +Y), then call `write()`.
    Separate perimeter wall vertices keep sheet edges crisp while matching top/bottom coordinates.
    """
    opts = default(opts, Obj())
    collide = opts.collide
    if collide is undefined:
        collide = True
    cols = nx + 1
    rows = nz + 1
    N = cols * rows
    top = Float64Array(N * 3)
    bot = Float64Array(N * 3)
    oTop = 0
    oBot = N
    oFront = oBot + N  # j = nz, i = 0..nx (2 * cols verts)
    oBack = oFront + cols * 2  # j = 0,  i = 0..nx (2 * cols verts)
    oRight = oBack + cols * 2  # i = nx, j = 0..nz (2 * rows verts)
    oLeft = oRight + rows * 2  # i = 0,  j = 0..nz (2 * rows verts)
    total = oLeft + rows * 2
    index = []
    def quad(a=undefined, b=undefined, c=undefined, d=undefined, *_):
        return push(index, a, b, c, a, c, d)
    for j in irange(nz):
        for i in irange(nx):
            a = oTop + j * cols + i
            quad(a, a + cols, a + cols + 1, a + 1)
            b = oBot + j * cols + i
            quad(b, b + 1, b + cols + 1, b + cols)
    for i in irange(nx):
        f = oFront + i * 2
        quad(f, f + 1, f + 3, f + 2)
        bk = oBack + i * 2
        quad(bk, bk + 2, bk + 3, bk + 1)
    for j in irange(nz):
        r = oRight + j * 2
        quad(r, r + 2, r + 3, r + 1)
        l = oLeft + j * 2
        quad(l, l + 1, l + 3, l + 2)
    geo = buffer(total, index)
    mesh = markLive(K.solid(K.mesh(parent, geo, material)), Obj(collide=collide))
    mesh.name = name
    pos = geo.attributes.position.array
    uv = geo.attributes.uv.array
    def putV(dst, src, k):
        d3 = dst * 3
        s3 = k * 3
        pos[d3] = src[s3]
        pos[d3 + 1] = src[s3 + 1]
        pos[d3 + 2] = src[s3 + 2]
        uv[dst * 2] = src[s3]
        uv[dst * 2 + 1] = src[s3 + 2]

    def write(*_):
        for k in irange(N):
            putV(oTop + k, top, k)
            putV(oBot + k, bot, k)
        for i in irange(0, nx, last=True):
            kf = nz * cols + i
            putV(oFront + i * 2, top, kf)
            putV(oFront + i * 2 + 1, bot, kf)
            putV(oBack + i * 2, top, i)
            putV(oBack + i * 2 + 1, bot, i)
        for j in irange(0, nz, last=True):
            kr = j * cols + nx
            putV(oRight + j * 2, top, kr)
            putV(oRight + j * 2 + 1, bot, kr)
            kl = j * cols
            putV(oLeft + j * 2, top, kl)
            putV(oLeft + j * 2 + 1, bot, kl)
        geo.attributes.position.needsUpdate = True
        geo.attributes.uv.needsUpdate = True
        recomputeNormals(geo)

    return Obj(mesh=mesh, top=top, bot=bot, nx=nx, nz=nz, cols=cols, rows=rows, write=write)

# ── Quads ────────────────────────────────────────────────────────────────────
def createQuadLayer(K, parent, name, material, capacity):
    """Up to `capacity` coloured quads in one draw call. Between `begin` and `end`, each `push` adds the
    quad held in `corners` (counter-clockwise) and `tone`; the unused tail is zeroed and quads past
    the capacity are dropped. The scratch keeps numbers out of argument lists, so nothing is boxed.
    """
    index = [undefined] * int(capacity * 6)
    for i in irange(capacity):
        v = i * 4
        k = i * 6
        index[k] = v
        index[k + 1] = v + 1
        index[k + 2] = v + 2
        index[k + 3] = v
        index[k + 4] = v + 2
        index[k + 5] = v + 3
    geo = buffer(capacity * 4, index, Obj(colors=True))
    def fn(_, i, a):
        a[i] = 1 if rem(i, 3) == 2 else 0
    for_each(geo.attributes.normal.array, fn)
    mesh = markLive(K.mesh(parent, geo, material), Obj(open="overlay"))
    mesh.name = name
    mesh.userData.nxNoShadow = True
    pos = geo.attributes.position.array
    col = geo.attributes.color.array
    corners = Float64Array(12)
    tone = Float64Array(3)
    used = 0
    before = capacity
    def quads(*_):
        return used
    def begin(*_):
        nonlocal used
        used = 0
    def push_2(*_):
        nonlocal used
        if used >= capacity:
            return
        o = used * 12
        for i in range(12):
            pos[o + i] = corners[i]
        for i in range(0, 12, 3):
            col[o + i] = tone[0]
            col[o + i + 1] = tone[1]
            col[o + i + 2] = tone[2]
        used += 1
    def end(*_):
        nonlocal before
        if before > used:
            fill(pos, 0, used * 12, before * 12)
            fill(col, 0, used * 12, before * 12)
        before = used
        geo.setDrawRange(0, used * 6)
        geo.attributes.position.needsUpdate = True
        geo.attributes.color.needsUpdate = True
        mesh.visible = used > 0
    return with_getters(Obj(mesh=mesh, capacity=capacity, 
# Scratch the caller fills before `push`: four corners and one colour.
corners=corners, tone=tone, quads=undefined, begin=begin, push=push_2, end=end), quads=quads)

def setTone(layer, color):
    """Loads a colour into a quad layer's scratch."""
    layer.tone[0] = color.r
    layer.tone[1] = color.g
    layer.tone[2] = color.b

def setBar(layer, x0, x1, y, z, h):
    """Loads a bar lying in the XZ plane at height `y`, `h` deep about `z`, facing +Y."""
    v = layer.corners
    v[0] = x0
    v[1] = y
    v[2] = z + h / 2
    v[3] = x1
    v[4] = y
    v[5] = z + h / 2
    v[6] = x1
    v[7] = y
    v[8] = z - h / 2
    v[9] = x0
    v[10] = y
    v[11] = z - h / 2

# ── One turning leaf ─────────────────────────────────────────────────────────
def bendingLength(stiffness, grammage=undefined):
    """Length over which a sheet held at one edge bends under its own weight, (D / sigma g)^(1/3)."""
    return math.cbrt(div(stiffness, grammage * 9.80665))

def leafCurl(stiffness, grammage, width):
    """Smallest cone half-angle a leaf reaches in its turn. Soft paper curls more than board: the
    angle grows with bending length over leaf width and meets the page-turn model's own default of
    0.62 rad at the 212 mm, 80 g/m^2 leaf that model was tuned on.
    """
    reference = bendingLength(3.8e-4, 0.08) / 0.212
    ratio = div(bendingLength(stiffness, grammage), width)
    return clamp(math.atan(div(math.tan(0.62) * ratio, reference)), 0.25, HALF - 0.05)

DEFAULT_CURL = 0.62

def createLeaf(K, parent, name, material, opts):
    """A single sheet bound along local Z, in the plane of the spine: +X toward the right-hand page,
    +Y out of the book. It leaves the gutter at `rise` (radians from +X), bends through a circular
    arc of the shoulder, then follows the conical page-turn model. Both parts are developable, so
    the sheet keeps its size at every progress.

    `pose(progress, shape)` with `shape = { x, y, rise, right, left, arcRight, arcLeft }`: gutter
    position, resting directions of the two pages and the arc length spent in each shoulder.
    """
    width, height, curl, segArc, segU, segV = fields(opts, width=undefined, height=undefined, curl=DEFAULT_CURL,
        segArc=6, segU=14, segV=12)
    cols = segArc + segU + 1
    rows = segV + 1
    index = []
    for v in irange(segV):
        u = 0
        while u + 1 < cols:
            a = v * cols + u
            index.extend([a, a + 1, a + cols + 1, a, a + cols + 1, a + cols])
            u += 1
    geo = buffer(cols * rows, index)
    uv = geo.attributes.uv.array
    mesh = markLive(K.mesh(parent, geo, material), Obj(open="sheet"))
    mesh.name = name
    pos = geo.attributes.position.array
    cone = Obj(width=width, height=height)
    point = [0, 0, 0]
    schedule = Obj(theta=HALF, rho=0, apexY=-height)
    s = Obj(theta=HALF, turn=0, apexY=-height, arc=0, x=0, y=0, rise=HALF, jx=0, jy=0)

    def shapeFor(theta, rho, apexY, shape):
        """Fixes the leaf's shape for raw cone parameters; `theta` is given for the reference leaf."""
        # Rescale the cone angle from the reference leaf to this one.
        depth = clamp(div(HALF - theta, HALF - DEFAULT_CURL), 0, 1)
        own = HALF - (HALF - curl) * depth
        w = clamp(rho / PI, 0, 1)
        s.theta = own
        s.apexY = apexY
        s.x = shape.x
        s.y = shape.y
        s.rise = shape.rise
        s.arc = lerp(shape.arcRight, shape.arcLeft, w)
        cone.width = width - s.arc
        # The curl reaches ahead of the spine line, so stop the sweep where its edge meets the page.
        ahead = 0
        for i in range(1, 4 + 1):
            for j in range(4 + 1):
                evalConicalPagePoint(div(i, 4), div(j, 4), own, 0, apexY, cone, point)
                ahead = max(ahead, math.atan2(point[2], point[0]))
        s.turn = min(shape.right + w * (shape.left - shape.right), shape.left - ahead)
        s.turn = max(s.turn, shape.right)
        arcPoint(s.arc, point)
        s.jx = point[0]
        s.jy = point[1]

    # Point at distance `l` along the shoulder arc.
    def arcPoint(l, out):
        bend = s.turn - s.rise
        if s.arc < 1e-9 or abs(bend) < 1e-9:
            out[0] = s.x + l * math.cos(s.rise)
            out[1] = s.y + l * math.sin(s.rise)
        else:
            a = s.rise + div(bend * l, s.arc)
            r = div(s.arc, bend)
            out[0] = s.x + r * (math.sin(a) - math.sin(s.rise))
            out[1] = s.y - r * (math.cos(a) - math.cos(s.rise))
        return out

    def pointAt(l, v, out, *_):
        """Point of the sheet at `l` metres from the gutter and `v` in [0, 1] from foot to head."""
        if l <= s.arc:
            arcPoint(l, out)
            out[2] = height / 2 - v * height
            return out
        evalConicalPagePoint(div(l - s.arc, cone.width), v, s.theta, s.turn, s.apexY, cone, point)
        out[0] = s.jx + point[0]
        out[1] = s.jy + point[2]
        out[2] = height / 2 - point[1]
        return out

    tmp = [0, 0, 0]

    def write(*_):
        for j in irange(rows):
            v = div(j, segV)
            for i in irange(cols):
                l = div(s.arc * i, segArc) if i <= segArc else s.arc + div((width - s.arc) * (i - segArc), segU)
                pointAt(l, v, tmp)
                k = j * cols + i
                pos[k * 3] = tmp[0]
                pos[k * 3 + 1] = tmp[1]
                pos[k * 3 + 2] = tmp[2]
                uv[k * 2] = l
                uv[k * 2 + 1] = v * height
        geo.attributes.position.needsUpdate = True
        geo.attributes.uv.needsUpdate = True
        recomputeNormals(geo)

    # What the buffer shows now; a repeated pose costs nothing.
    drawn = Obj(theta=math.nan, turn=math.nan, apexY=math.nan, arc=math.nan, x=math.nan, y=math.nan, rise=math.nan)

    def changed():
        if drawn.theta == s.theta and drawn.turn == s.turn and drawn.apexY == s.apexY and drawn.arc == s.arc and same(drawn.x,
                s.x) and same(drawn.y, s.y) and drawn.rise == s.rise:
            return False
        drawn.theta = s.theta
        drawn.turn = s.turn
        drawn.apexY = s.apexY
        drawn.arc = s.arc
        drawn.x = s.x
        drawn.y = s.y
        drawn.rise = s.rise
        return True

    def poseCone(theta, rho, apexY, shape, draw=undefined, *_):
        if draw is undefined:
            draw = True
        shapeFor(theta, rho, apexY, shape)
        if draw and changed():
            write()

    def pose(progress=undefined, shape=undefined, draw=undefined, *_):
        if draw is undefined:
            draw = True
        evalConicalPageSchedule(progress, height, None, schedule)
        poseCone(schedule.theta, schedule.rho, schedule.apexY, shape, draw)

    nor = geo.attributes.normal.array

    def sample(at, *_):
        """Point of the drawn sheet at `at = [l, v]`, raised `at[2]` metres off it, written back into
        `at`. Read from the mesh itself, so ink can neither float over a facet nor sink into it.
        """
        l = at[0]
        i0 = (l / s.arc * segArc if s.arc > 1e-9 else 0) if l <= s.arc else segArc + div(l - s.arc,
            width - s.arc) * segU
        i = min(cols - 2, math.floor(i0))
        j0 = at[1] * segV
        j = min(segV - 1, math.floor(j0))
        a = i0 - i
        b = j0 - j
        lift = at[2]
        k = (j * cols + i) * 3
        r = k + 3
        d = k + cols * 3
        e = d + 3
        # Same split of each cell into triangles as the index buffer.
        upper = b > a
        wk = 1 - b if upper else 1 - a
        wr = 0 if upper else a - b
        wd = b - a if upper else 0
        we = a if upper else b
        for c in range(3):
            at[c] = pos[k + c] * wk + pos[r + c] * wr + pos[d + c] * wd + pos[e + c] * we + lift * (nor[k + c] * wk
                + nor[r + c] * wr + nor[d + c] * wd + nor[e + c] * we)

    return Obj(mesh=mesh, pose=pose, poseCone=poseCone, pointAt=pointAt, sample=sample, state=s, columns=cols,
        rows=rows, width=width, height=height)

