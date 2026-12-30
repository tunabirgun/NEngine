# SPDX-License-Identifier: MIT
# Translated from src/characters/strap_fit.js. Do not edit.
import math
from ..js import (Float64Array, Map, Obj, Regex, at, div, fill, get, irange, length, push, same, splice, take,
    undefined, whole)
from ..core.three import Matrix4, Vector3
from ..core.math import clamp, glide, lerp
from ..validation.body_map import isShown
from ..validation.solid_depth import createSolid

# Distances in metres. Leave room for the thick face of the webbing,
# plus a small allowance for the chord between sampled strap sections.
PAD_GAP = 0.005
WEB_GAP = 0.007
sections = 16

def fn(_, i):
    angle = math.pi * i / sections
    return [math.sin(angle), math.cos(angle)]
normals = [fn(undefined, i) for i in range(sections + 1)]

def outside(d, *_):
    return d * d / 0.012 if d > 0 else 0
panelSolids = Map()

# Support lines of the posed cloth in a band around each strap. The
# quadratic falloff keeps a fold moving into or out of the band continuous.
def contour():
    support = fill(Float64Array(len(normals)), -math.inf)
    def add(u=undefined, v=undefined, allowance=undefined, *_):
        for i in range(len(normals)):
            n = normals[i]
            support[i] = max(support[i], u * n[0] + v * n[1] + allowance)
    def point(angle, origin=undefined, *_):
        u = math.sin(angle)
        v = math.cos(angle)
        r = math.inf
        for i in range(len(normals)):
            n = normals[i]
            dot = n[0] * u + n[1] * v
            if dot > 0:
                r = min(r, (support[i] - origin * n[0]) / dot)
        return [origin + r * u, r * v]
    return Obj(add=add, 
# Intersect a radial line from the section centre with the convex
# boundary. Varying the angle gives a rail over the outside of folds.
point=point, support=support)

def samples(figure, prop):
    """Collect posed meshes in pack coordinates. Garment parts are double
    walled, with the outside in the first half of the position buffer.
    """
    toPack = prop.matrixWorld.clone().invert()
    m = Matrix4()
    p = Vector3()
    parts = []
    def fn(o, *_):
        if not get(o, "isMesh") or not isShown(o):
            return
        cloth = o.userData.nxGarment
        if not cloth and not Regex("\\.(torsoUpper|torsoLower|arm|pelvis|lapel|collarBand|coatFront\\w*Mesh|tail\\w*Mesh)$").test(o.name):
            return
        sleeve = Regex("\\.(arm|sleeve)$").test(o.name)
        if not cloth and not figure.garments:
            # Panel rigs have long triangles between sparse rows. Use the
            # engine's barycentric samples to cover those faces as well.
            if sleeve and any(same(arm.b, o) or arm.joint == o for arm in figure.arms):
                return
            solid = panelSolids.get(o)
            if not solid:
                solid = createSolid(o, Obj(space=0.012))
                panelSolids.set(o, solid)
            solid.load()
            src = solid.points()
            points_2 = Float64Array(length(src))
            for i in irange(0, length(src), 3):
                p.fromArray(src, i).applyMatrix4(toPack).toArray(points_2, i)
            parts.append(Obj(points=points_2, n=len(points_2), sleeve=sleeve))
            return
        src_2 = o.geometry.attributes
        position, uv = src_2.position, src_2.uv
        count = whole(position.count / 2) if cloth else position.count
        points = Float64Array(count * 3)
        m.multiplyMatrices(toPack, o.matrixWorld)
        n = 0
        for i in irange(count):
            # Only the shoulder cap goes under the arch. The forearm can
            # cross the chest in front of the webbing during a reach.
            if sleeve and cloth and uv.getY(i) < -0.15:
                continue
            p.fromBufferAttribute(position, i).applyMatrix4(m).toArray(points, n)
            n += 3
        parts.append(Obj(points=points, n=n, sleeve=sleeve))
    figure.root.traverse(fn)
    return parts

# A straight tangent from shoulder to waist bridges the hollow of the
# chest. The webbing can settle into it, especially below a lapel.
def fitChest(path, parts, shift, shoulderY, chestY):
    start = path[sections]
    end = at(path, sections + 1)
    splice(path, sections + 1, 0, *[start.clone().lerp(end, t) for t in [0.25, 0.5, 0.75]])
    for k in range(sections - 4, sections + 6 + 1):
        pt = path[k]
        front = -math.inf
        for item in parts:
            p, n = item.points, item.n
            for i in irange(0, n, 3):
                # Include both edges of the 34 mm strap and the 18 mm buckle.
                inset = outside(abs(p[i] - pt.x) - 0.017) + outside(abs(p[i + 1] - pt.y) - 0.009)
                front = max(front, p[i + 2] - shift - inset)
        weight = glide(chestY - 0.065, chestY, pt.y) * (1 - glide(shoulderY + 0.08, shoulderY + 0.135, pt.y))
        pt.z = lerp(pt.z, front + 0.009, weight)

def fitBackpack(figure, prop, params):
    """Fit both straps to the current drape. Nothing is read from the previous
    strap positions, including on a backwards seek or an abrupt change of pose.
    """
    if get(figure.garments, "resting"):
        return None
    src = prop.userData.info
    height, halfWidth, backZ = src.bodyHeight, src.halfWidth, src.backZ
    scale = figure.scale
    parts = samples(figure, prop)
    if not len(parts):
        return None
    rear = math.inf
    for item in parts:
        p, n, sleeve = item.points, item.n, item.sleeve
        if sleeve:
            continue
        for i in irange(0, n, 3):
            x = abs(p[i])
            y = p[i + 1]
            z = p[i + 2]
            rear = min(rear, z + outside(x - halfWidth) + outside(max(-y, y - height)))
    shift = min(0.024, rear - backZ - PAD_GAP)
    shoulderY = height - 0.095 * scale
    waistY = max(height * 0.15, height - 0.38 * scale)
    chestY = waistY + (shoulderY - waistY) * 0.47
    midZ = backZ + params.forwardZ * 0.46 - shift
    spread = clamp(params.spread, 0.088, 0.69 * figure.dims.shoulderX)
    paths = []

    for side in [-1, 1]:
        top = contour()
        waist = contour()
        for item_2 in parts:
            p, n, sleeve = item_2.points, item_2.n, item_2.sleeve
            for i in irange(0, n, 3):
                x = side * p[i]
                y = p[i + 1]
                z = p[i + 2] - shift - midZ
                band = outside(abs(x - spread) - 0.022)
                shoulder = band + outside(shoulderY - 0.03 - y)
                if shoulder < 0.12:
                    top.add(y, -z, 0.0048 + WEB_GAP - shoulder)
                if sleeve or x < -0.03:
                    continue
                belt = outside(max(waistY - 0.012 - y, y - chestY - 0.025))
                if belt < 0.12:
                    waist.add(x, z, 0.012 - belt)
        path = []
        def add(x=undefined, y=undefined, z=undefined, *_):
            return push(path, Vector3(side * x, y, midZ + z))
        # The top and bottom stitches stay embedded in the back cushions.
        stitchZ = backZ - 0.007 - midZ
        add(halfWidth * 0.46, height * 0.83, stitchZ)
        for i in range(1, sections + 1):
            y, z = take(top.point(math.pi * i / sections, shoulderY), 2)
            add(spread, y, -z)
        front = math.atan2(spread, waist.support[0])
        for i in range(12 + 1):
            u = div(i, 12)
            x, z = take(waist.point(front + (math.pi * 0.78 - front) * u, 0), 2)
            add(x, waistY + (chestY - waistY) * (1 - u) ** 3, z)
        add(halfWidth * 0.69, height * 0.17, stitchZ)
        fitChest(path, parts, shift, shoulderY, chestY)
        paths.append(path)
    return Obj(shift=shift, paths=paths)

