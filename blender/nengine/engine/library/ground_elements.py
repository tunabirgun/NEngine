# SPDX-License-Identifier: MIT
# Translated from src/library/ground_elements.js. Do not edit.
"""NEngine Terrain Forms: Dunes, Snow Blankets, Scree & Rock Strata

Ground shapes that obey the angle of repose. Fine wind ripples on sand are a material
response (`createSurfaceWeather`), because they are a few centimetres long; dunes, scree,
and bedding planes are real geometry.
"""
import math
from ..js import (Float32Array, Obj, RangeError, assign, default, div, fields, fold, irange, iround, is_integer, power,
    rem, reverse, text, undefined, whole)
from ..core import three as T
from ..core.math import clamp, hash2
from ..kinematics.fallout import REPOSE_ANGLE
from ..validation.spatial_tags import tagFurniture
from .common import expose, seat, solidSpan, uid

DEG = math.pi / 180

def smooth(a, b=undefined, x=undefined):
    u = clamp(div(x - a, b - a))
    return u * u * (3 - 2 * u)

# Smooth value field in [0, 1] with the period of one unit cell.
def field(x, z=undefined, seed=undefined, *_):
    ix = math.floor(x)
    iz = math.floor(z)
    fx = x - ix
    fz = z - iz
    u = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
    v = fz * fz * fz * (fz * (fz * 6 - 15) + 10)
    a = hash2(ix, iz, seed) * (1 - u) + hash2(ix + 1, iz, seed) * u
    b = hash2(ix, iz + 1, seed) * (1 - u) + hash2(ix + 1, iz + 1, seed) * u
    return a * (1 - v) + b * v

def heightBlock(width, length, nx, nz, heightAt, base):
    """Closed block whose top follows `heightAt(x, z)`; sides and base are flat."""
    pos = []
    idx = []
    def at(ix=undefined, iz=undefined, *_):
        x = (div(ix, nx) - 0.5) * width
        z = (div(iz, nz) - 0.5) * length
        return [x, heightAt(x, z), z]
    for iz in irange(0, nz, last=True):
        for ix in irange(0, nx, last=True):
            pos.extend(at(ix, iz))
    for iz in irange(nz):
        for ix in irange(nx):
            a = iz * (nx + 1) + ix
            idx.extend([a, a + nx + 1, a + 1, a + 1, a + nx + 1, a + nx + 2])
    def wall(list_, flip=undefined, *_):
        start = whole(len(pos) / 3)
        for ix, iz, *_ in list_:
            p = at(ix, iz)
            pos.extend([*p, p[0], base, p[2]])
        i = 0
        while i + 1 < len(list_):
            a = start + i * 2
            if flip:
                idx.extend([a, a + 1, a + 2, a + 2, a + 1, a + 3])
            else:
                idx.extend([a, a + 2, a + 1, a + 1, a + 2, a + 3])
            i += 1
    xs = [i for i in irange(nx + 1)]
    zs = [i for i in irange(nz + 1)]
    wall([[i, nz] for i in xs], True)
    wall([[i, 0] for i in xs], False)
    wall([[nx, i] for i in zs], False)
    wall([[0, i] for i in zs], True)
    # The base shares the wall's edge points, so the solid closes without gaps.
    start = whole(len(pos) / 3)
    rim = [*[[i, 0] for i in xs], *[[nx, i] for i in zs[1:]], *[[i, nz] for i in reverse(xs[0:-1])], *[[0,
        i] for i in reverse(zs[1:-1])]]
    pos.extend([0, base, 0])
    for ix, iz, *_ in rim:
        p = at(ix, iz)
        pos.extend([p[0], base, p[2]])
    for i in range(len(rim)):
        idx.extend([start, start + 1 + i, start + 1 + rem(i + 1, len(rim))])
    g = T.BufferGeometry()
    g.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    g.setAttribute("uv", T.Float32BufferAttribute(Float32Array(whole(len(pos) / 3) * 2), 2))
    g.setIndex(idx)
    g.computeVertexNormals()
    return g

def steepestSlope(heightAt, width, length, step=0.04):
    """Steepest slope in degrees of a height function over a rectangle."""
    worst = 0
    x = -width / 2 + step
    while x < width / 2 - step:
        z = -length / 2 + step
        while z < length / 2 - step:
            gx = div(heightAt(x + step, z) - heightAt(x - step, z), 2 * step)
            gz = div(heightAt(x, z + step) - heightAt(x, z - step), 2 * step)
            worst = max(worst, math.hypot(gx, gz))
            z += step
        x += step
    return math.atan(worst) / DEG

def createDuneField(K, parent, opts=undefined):
    """Sand dunes shaped by one wind: a long gentle windward slope, a crest, and a slip face at
    the angle of repose. `crescent` bends the crest so horns point downwind.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createDuneField"
    width, length, height, windward, slip, crescent, dunes, base, color, seed, detail = fields(opts, width=9,
        length=6.6, height=0.85, windward=11, slip=undefined, crescent=0.05, dunes=2, base=-0.35, color="#C2A274",
        seed=1, detail=1)
    if slip is undefined:
        slip = REPOSE_ANGLE.dry_sand
    if not height > 0 or not (windward > 2 and windward < slip) or not slip <= 45:
        raise RangeError(f"{fn}: need height > 0 and 2 < windward < slip <= 45 degrees")
    name = uid("DuneField", opts.name)
    g = seat(K.anchor(parent, name), opts)
    # Slopes are held a little under the limits so rounding at the crest never exceeds them.
    up = math.tan(windward * DEG)
    down = math.tan((slip - 1.2) * DEG)
    span = div(height, up) + div(height, down)
    forms = [Obj(crest=-width / 2 + (i + 0.62) * max(span * 0.93, div(width, dunes)) - 0.2 * hash2(i, 3, seed),
        z=(hash2(i, 5, seed) - 0.5) * length * 0.35, tall=height * (1 if i == 0 else 0.62 + 0.2 * hash2(i, 7,
        seed))) for i in irange(dunes)]
    def single(f, x, z):
        c = z - f.z
        crest = f.crest + crescent * c * c * 1.0
        tall = max(0, f.tall * (1 - div(c, length * 0.92) ** 2))
        s = x - crest
        return tall + s * up * 0.94 if s < 0 else tall - s * down * 0.985
    round = 0.035

    def heightAt(x, z=undefined, *_):
        h = 0.02
        for f in forms:
            # A smooth maximum joins dunes and floor without exceeding either slope.
            b = single(f, x, z)
            d = (h - b) / round
            h = h if d > 12 else b if d < -12 else b + round * math.log1p(math.exp(d))
        return h

    material = K.mat(color, 0.95, 0, Obj(unique=True))
    material.name = "duneSand"
    mesh = K.mesh(g, heightBlock(width, length, iround(120 * detail), iround(64 * detail), heightAt, base), material)
    mesh.name = f"{text(name)}.sand"
    mesh.castShadow = True
    mesh.receiveShadow = True
    mesh.userData.nxSurfaceWeather = "sand"
    top = fold(forms, lambda m, f: max(m, f.tall), 0)
    tagFurniture(g, Obj(id=name, kind="terrain", solids=[solidSpan("dune", -width / 2, width / 2, base, top,
        -length / 2, length / 2)], grounded=True, corridorExempt=True))
    return expose(g, Obj(heightAt=heightAt), Obj(), Obj(kind="dunes", width=width, length=length, height=height,
        windward=windward, slip=slip, crests=[f.crest for f in forms], sand=mesh))

def createSnowBlanket(K, parent, opts=undefined):
    """Snow lying on a flat top: rounded at the edges, faintly uneven, thickness set by
    `api.setDepth(metres)`.

      lie   'cap' thickens in place, for benches, walls, and tables; 'ground' rises out of a
            solid floor, so the first snow shows as patches that grow together
    """
    if opts is undefined:
        opts = Obj()
    width, length, x, y, z, yaw, seed, color, maxDepth, uneven, lie = fields(opts, width=2, length=1, x=0, y=0, z=0,
        yaw=0, seed=1, color="#E6EBEF", maxDepth=0.12, uneven=0.22, lie="cap")
    if lie != "cap" and lie != "ground":
        raise RangeError(f"createSnowBlanket: lie must be 'cap' or 'ground' (got \"{text(lie)}\")")
    if not width > 0.02 or not length > 0.02 or not maxDepth > 0:
        raise RangeError("createSnowBlanket: width, length, and maxDepth must be positive")
    name = uid("SnowBlanket", opts.name)
    g = seat(K.dynamic(parent, name), Obj(x=x, y=y, z=z, yaw=yaw))
    RISE = 0.035
    small = min(width, length)
    edge = min(0.42 * small, 0.10)
    def heightAt(px, pz=undefined, *_):
        d = min(width / 2 - abs(px), length / 2 - abs(pz))
        r = clamp(div(d, edge))
        # Quarter-round shoulder: snow bulges, it does not taper to a knife edge.
        shoulder = math.sqrt(max(0, 1 - (1 - r) ** 2))
        h = 0.12 + (0.88 - uneven + uneven * field(px * 0.9 + 7, pz * 0.9 + 3, seed)) * shoulder
        return h if lie == "cap" else (h - 1) * RISE
    def cells(s, *_):
        return clamp(iround(div(s, edge / 4)), 8, 110)
    material = K.mat(color, 0.9, 0, Obj(unique=True))
    material.name = "snow"
    mesh = K.mesh(g, heightBlock(width, length, cells(width), cells(length), heightAt,
        0 if lie == "cap" else -(maxDepth + RISE)), material)
    mesh.name = f"{text(name)}.snow"
    mesh.castShadow = True
    mesh.receiveShadow = True
    assign(mesh.userData, Obj(nxNoBake=True, nxNoCollide=True))

    def setDepth(depth, *_):
        d = clamp(depth, 0, maxDepth)
        mesh.visible = d > 0.0006
        if lie == "cap":
            mesh.scale.y = max(1e-4, d)
        else:
            mesh.position.y = d
        return g

    setDepth(default(opts.depth, 0.05))
    return expose(g, Obj(setDepth=setDepth), Obj(), Obj(kind="snow_blanket", width=width, length=length,
        maxDepth=maxDepth))

# Angular stone: a coarse solid with planar faces and hashed proportions.
def stoneGeometry(variant, seed):
    g = T.IcosahedronGeometry(1, 0)
    p = g.attributes.position
    def key(i, *_):
        return iround(p.getX(i) * 97) * 7919 + iround(p.getY(i) * 97) * 104729 + iround(p.getZ(i) * 97)
    for i in irange(p.count):
        k = key(i)
        r = 0.74 + 0.42 * hash2(k, variant, seed)
        p.setXYZ(i, p.getX(i) * r * 1.18, p.getY(i) * r * 0.70, p.getZ(i) * r * 0.94)
    g.computeVertexNormals()
    g.setAttribute("uv", T.Float32BufferAttribute(Float32Array(p.count * 2), 2))
    return g

def createScree(K, parent, opts=undefined):
    """Scree: a fan of angular stones lying at the angle of repose of gravel, coarse at the foot
    and fine near the top, because big stones roll furthest.
    """
    if opts is undefined:
        opts = Obj()
    width, height, angle, count, seed, colors = fields(opts, width=4, height=1.5, angle=undefined, count=260, seed=1,
        colors=["#7D7468", "#6A6359", "#8D8375"])
    if angle is undefined:
        angle = REPOSE_ANGLE.gravel
    if not (angle > 5 and angle <= REPOSE_ANGLE.crushed_stone):
        raise RangeError("createScree: angle must be within (5, 45] degrees")
    if not is_integer(count) or count < 8 or count > 1200:
        raise RangeError("createScree: count must be an integer in [8, 1200]")
    name = uid("Scree", opts.name)
    g = seat(K.anchor(parent, name), opts)
    slope = math.tan(angle * DEG)
    run = div(height, slope)
    # The fan spreads as it descends: a half cone against a back wall at z = 0.
    def heightAt(x, z=undefined, *_):
        return max(0, height * (1 - div(math.hypot(div(x, div(width / 2, run)), z), run)))
    bodyMat = K.mat(colors[0], 0.95, 0, Obj(unique=True))
    rows = 18
    around = 36
    pos = [0, height - 0.03, 0]
    idx = []
    for i in range(1, rows + 1):
        for j in range(around + 1):
            a = div(j, around) * math.pi
            r = div(i, rows) * run
            pos.extend([math.cos(a) * r * div(width / 2, run), max(0, height * (1 - div(r, run)) - 0.03),
                math.sin(a) * r])
    w = around + 1
    for j in range(around):
        idx.extend([0, 1 + j + 1, 1 + j])
    for i in range(rows - 1):
        for j in range(around):
            a = 1 + i * w + j
            idx.extend([a, a + 1, a + w, a + 1, a + w + 1, a + w])
    fan = T.BufferGeometry()
    fan.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    fan.setAttribute("uv", T.Float32BufferAttribute(Float32Array(whole(len(pos) / 3) * 2), 2))
    fan.setIndex(idx)
    fan.computeVertexNormals()
    bodyMesh = K.mesh(g, fan, bodyMat)
    bodyMesh.name = f"{text(name)}.fan"
    bodyMesh.receiveShadow = True
    bodyMesh.userData.nxOpen = "terrain"

    variants = 3
    m = T.Matrix4()
    q = T.Quaternion()
    e = T.Euler()
    p = T.Vector3()
    s = T.Vector3()
    tint = T.Color()
    per = math.ceil(count / variants)
    for v in range(variants):
        material = K.mat("#FFFFFF", 0.92, 0, Obj(unique=True))
        material.flatShading = True
        material.name = "screeStone"
        mesh = T.InstancedMesh(stoneGeometry(v, seed), material, per)
        for i in range(per):
            u = math.sqrt(div(i + 0.5, per))
            a = math.pi * hash2(i, 11 + v, seed)
            r = u * run
            x = math.cos(a) * r * div(width / 2, run)
            z = math.sin(a) * r
            size = (0.025 + 0.085 * power(u, 2.2)) * (0.7 + 0.6 * hash2(i, 13 + v, seed))
            e.set((hash2(i, 17 + v, seed) - 0.5) * 0.9 + math.sin(a) * angle * DEG, 6.28 * hash2(i, 19 + v, seed),
                (hash2(i, 23 + v, seed) - 0.5) * 0.9, "YXZ")
            m.compose(p.set(x, heightAt(x, z) + 0.18 * size, z), q.setFromEuler(e), s.setScalar(size))
            mesh.setMatrixAt(i, m)
            mesh.setColorAt(i, tint.set(colors[rem(i + v, len(colors))]))
        mesh.name = f"{text(name)}.stones.{v}"
        mesh.castShadow = True
        mesh.receiveShadow = True
        mesh.userData.nxNoBake = True
        mesh.userData.nxNoCollide = True
        g.add(mesh)
    tagFurniture(g, Obj(id=name, kind="terrain", solids=[solidSpan("scree", -width / 2, width / 2, 0, height, 0, run)],
        grounded=True, corridorExempt=True))
    return expose(g, Obj(heightAt=heightAt), Obj(), Obj(kind="scree", width=width, height=height, angle=angle, run=run,
        count=per * variants))

def createRockStrata(K, parent, opts=undefined):
    """Bedded rock face: hard beds stand proud, soft beds weather back, all dipping together."""
    if opts is undefined:
        opts = Obj()
    width, height, depth, beds, dip, seed, colors = fields(opts, width=4, height=2.4, depth=1.2, beds=19, dip=5, seed=1,
        colors=["#8E7F6B", "#6F6456", "#A29077"])
    if not is_integer(beds) or beds < 2 or beds > 40:
        raise RangeError("createRockStrata: beds must be an integer in [2, 40]")
    if not abs(dip) <= 20:
        raise RangeError("createRockStrata: dip must be within 20 degrees")
    name = uid("RockStrata", opts.name)
    g = seat(K.anchor(parent, name), opts)
    weights = [0.30 + 2.1 * hash2(i, 3, seed) ** 3 for i in irange(beds)]
    total = fold(weights, lambda a, b: a + b, 0)
    steps = 72
    # Relief shared by every bed: buttresses and hollows, plus a few upright joints.
    joints = [(i + 0.2 + 0.6 * hash2(i, 41, seed)) / 6 for i in range(6)]
    def relief(u, *_):
        cut = 0
        for j in joints:
            cut = max(cut, 1 - abs(u - j) / 0.012)
        return 0.42 * field(u * 3.1 + 2, 1.7, seed) + 0.16 * field(u * 7.7, 4.1, seed) + 0.09 * max(0, cut)
    y = 0
    thickness = []
    for i in irange(beds):
        t = div(weights[i], total) * height
        thickness.append(t)
        hard = hash2(i, 9, seed) > 0.42
        def front(u, *_):
            return depth / 2 - (0.0 if hard else 0.07) - relief(u) - 0.09 * field(u * 5.4 + i * 3.7, i * 1.3,
                seed) - 0.03 * field(u * 17.1, i * 2.1 + 5, seed) - 0.22 * div(i, beds)
        def lift(x, *_):
            return y + x * math.tan(dip * DEG) + 0.5 * width * abs(math.tan(dip * DEG))
        bevel = min(0.35 * t, 0.03)
        pos = []
        idx = []
        # Cross-section of a bed: back, bottom, bevelled front, top.
        def section(x, *_):
            f = front(div(x, width) + 0.5)
            b = lift(x)
            bottom = 0 if i == 0 else b
            return [[-depth / 2, bottom], [f - bevel, bottom], [f, bottom + bevel], [f, b + t - bevel], [f - bevel,
                b + t], [-depth / 2, b + t]]
        for s in range(steps + 1):
            x = (div(s, steps) - 0.5) * width
            for zz, yy, *_ in section(x):
                pos.extend([x, yy, zz])
        n = 6
        for s in range(steps):
            for q in range(n):
                a = s * n + q
                b = s * n + (q + 1) % n
                idx.extend([a, a + n, b, b, a + n, b + n])
        for q in range(1, n - 1):
            idx.extend([0, q, q + 1, steps * n, steps * n + q + 1, steps * n + q])
        bed = T.BufferGeometry()
        bed.setAttribute("position", T.Float32BufferAttribute(pos, 3))
        bed.setIndex(idx)
        flat = bed.toNonIndexed()
        flat.computeVertexNormals()
        flat.setAttribute("uv", T.Float32BufferAttribute(Float32Array(flat.attributes.position.count * 2), 2))
        K.ensureOutward(flat)
        flat.computeVertexNormals()
        mesh = K.mesh(g, flat, K.mat(colors[(0 if hash2(i, 15, seed) > 0.5 else 2) if hard else 1], 0.94, 0))
        mesh.name = f"{text(name)}.bed.{i}"
        mesh.castShadow = True
        mesh.receiveShadow = True
        y += t
    rise = width * abs(math.tan(dip * DEG))
    tagFurniture(g, Obj(id=name, kind="terrain", solids=[solidSpan("rock", -width / 2, width / 2, 0, height + rise,
        -depth / 2, depth / 2)], grounded=True, corridorExempt=True))
    return expose(g, Obj(), Obj(), Obj(kind="strata", width=width, height=height, depth=depth, beds=beds, dip=dip,
        thickness=thickness))


__all__ = ["steepestSlope", "createDuneField", "createSnowBlanket", "createScree", "createRockStrata"]
