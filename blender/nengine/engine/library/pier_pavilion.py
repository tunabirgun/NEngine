# SPDX-License-Identifier: MIT
# Translated from src/library/pier_pavilion.js. Do not edit.
import math
from ..js import (Obj, RangeError, at as js_at, div, irange, iround, is_finite, length as js_length, map_with, merge,
    push, rem, take, text, undefined)
from .arch.rules import archCurve
from .arch.geometry import (archRing, bar, beam, blockOn, concat, emit, freeSpans, loft, plate, profileX, scatter,
    shell, wallPieces)
from .arch.edges import createRoof
from .joinery import starPath
from .outdoor import createParkBench
from .roof_metal import createRoofMetal
from ..core.emitter_tags import tagEmitter

sides = [-1, 1]
halfPi = math.pi / 2

def frieze(K, parent, width, height, y, z):
    K.box(parent, K.m.zellige, 0, y, z, width, height, 0.09).name = "tileFrieze"
    count = math.floor(div(width, 2.1 * height))
    stars = [plate(starPath((div(i + 0.5, count) - 0.5) * width, y, 0.39 * height, 0.202 * height, 4), 0.02,
        z + 0.05) for i in range(count)]
    emit(K, parent, K.m.porcelain, concat(*stars), Obj(name="tileRosettes"))

def weatherboards(K, wall, paint, width, openings):
    planks = []
    stones = []
    # The butt of each board stands proud of the one below it. Cut back around each fanlight.
    for i in range(19):
        y = 0.27 + i * 0.15
        def fn(op):
            h = max(0, y - (op.y + op.h - op.rise))
            r = div(op.w ** 2 / 4 + op.rise ** 2, 2 * op.rise)
            return merge(op, w=2 * math.sqrt(max(0, r * r - (r - op.rise + h) ** 2)))
        cuts = [fn(v) for v in openings]
        for a, b, *_ in freeSpans(width, y, y + 0.149, cuts):
            planks.append(profileX([[-0.003, y], [0.046, y], [0.019, y + 0.149], [-0.003, y + 0.149]], b - a,
                (a + b) / 2))
    for a, b, *_ in freeSpans(width, 0, 0.27, openings):
        count = math.ceil((b - a) / 0.85)
        step = div(b - a, count)
        for i in range(count):
            stones.append(blockOn(a + (i + 0.5) * step, 0, 0, step - 0.009, 0.234, 0.266))
        K.box(wall, K.m.travertine, (a + b) / 2, 0.252, 0, b - a, 0.055, 0.308)
    emit(K, wall, paint.boards, concat(*planks), Obj(name="lapSiding", uv="grain"))
    emit(K, wall, K.m.travertine, concat(*stones), Obj(name="plinthBlocks"))

# A pierced timber knee, drawn once in the plane of each supporting beam.
def knee(reach, drop, thickness):
    points = [[0, 0], [1, 0], [1, 0.12], [0.91, 0.16], [0.86, 0.25], [0.74, 0.23], [0.59, 0.29], [0.45, 0.4], [0.33,
        0.55], [0.24, 0.74], [0.26, 0.85], [0.16, 0.9], [0.12, 1], [0, 1]]
    return plate([[reach * u, -drop * v] for u, v in points], thickness, 0, [starPath(0.243 * reach, -0.228 * drop,
        min(reach, drop) * 0.154, 0.052, 4)])

# Small static geraniums on the projecting sill. Batch the leaves and flower heads by finish.
def windowBox(K, wall):
    trough = K.group(wall, 0, 0.765, 0.668)
    foliage = [[], []]
    blooms = []
    K.boxOn(trough, K.m.oak, 0, 0, 0, 1.49, 0.17, 0.258)
    K.box(trough, K.m.walnut, 0, 0.171, 0, 1.424, 0.02, 0.217)
    K.box(trough, K.m.verdigris, 0, 0.151, 0.127, 1.512, 0.04, 0.034)
    for s in sides:
        K.box(trough, K.m.bronzeDark, s * 0.586, 0.059, 0.126, 0.046, 0.214, 0.029)
    for i in range(8):
        x = (i - 3.5) * 0.173
        y = 0.318 + 0.109 * scatter(wall.position.x, i)
        z = 0.051 * math.sin(3.8 * i)
        foliage[0].append(bar([x, 0.171, z], [x, y, z], 0.008, 4))
        for j in range(5):
            a = i * 0.66 + j * 2.4
            dx = math.cos(a)
            dz = math.sin(a)
            def leaf(r, h, w, *_):
                return [[x + r * dx - w * dz, h, z + r * dz + w * dx], [x + r * dx, h + w * 0.48, z + r * dz],
                    [x + r * dx + w * dz, h, z + r * dz - w * dx], [x + r * dx, h - w * 0.27, z + r * dz]]
            base = 0.181 + j * 0.022
            foliage[j % 2].append(loft([leaf(0, base, 0.009), leaf(0.082, base + 0.054, 0.057), leaf(0.143,
                base + 0.028 + 0.069 * scatter(i, j), 0.016)]))
        for j in range(3):
            a = i + 2.094 * j
            blooms.append(plate(starPath(x + 0.032 * math.sin(a), y + 0.028 * math.cos(a), 0.04, 0.027, 5, a), 0.038,
                z + j * 0.011))
    emit(K, trough, K.mat("#365337", 0.81), concat(*foliage[0]), Obj(name="geraniumLeaves"))
    emit(K, trough, K.mat("#65804A", 0.78), concat(*foliage[1]), Obj(name="newLeaves"))
    emit(K, trough, K.mat("#CF493E", 0.72), concat(*blooms), Obj(name="geraniums"))

def endBay(K, wall, paint):
    stays = []
    seams = []
    for s in sides:
        K.box(wall, K.m.flutedGlass, s * 0.83, 1.54, 0.24, 0.016, 1.64, 0.48)
        for y in [1.48, 2.36]:
            K.box(wall, paint.blue, s * 0.83, y, 0.25, 0.092, 0.066, 0.53)
        stays.append(beam([s * 0.62, 0.29, 0.06], [s * 0.62, 0.68, 0.61], 0.086, 0.108))
    emit(K, wall, K.m.oak, concat(*stays), Obj(name="bayStays"))
    K.box(wall, K.m.oak, 0, 0.66, 0.294, 1.95, 0.092, 0.72)
    windowBox(K, wall)
    K.box(wall, K.m.verdigris, 0, 3.08, 0.436, 6.82, 0.071, 0.917).rotation.x = 0.185
    K.box(wall, paint.blue, 0, 2.945, 0.854, 6.84, 0.115, 0.095)
    K.box(wall, paint.white, 0, 2.885, 0.854, 6.87, 0.044, 0.115)
    for i in range(-8, 8 + 1):
        seams.append(beam([i * 0.4, 3.21, 0], [i * 0.4, 3.045, 0.88], 0.023, 0.03))
    emit(K, wall, K.m.verdigris, concat(*seams), Obj(name="bayFlashing"))
    bracket = knee(0.81, 0.62, 0.095)
    for x in [-3.22, -1.1, 1.1, 3.22]:
        emit(K, wall, paint.blue, bracket, Obj(x=x, y=2.932, z=0.046, name="awningKnee")).rotation.y = -halfPi

# Blue surrounds, white joinery and fanlights, with a clear central passage on both long faces.
def facade(K, hall, paint, width, x, z, yaw):
    wall = K.group(hall, x, 0, z)
    wall.rotation.y = yaw
    through = width == 16
    bays = [-6.55, -4.5, -2.45, 2.45, 4.5, 6.55] if through else [-2.2, 0, 2.2]
    openings = [Obj(x=cx, y=0.72, w=1.66, h=2.12, profile="segmental", rise=0.48, segments=12) for cx in bays]
    if through:
        push(openings, Obj(x=0, y=0, w=2.8, h=2.96, profile="segmental", rise=0.54, segments=16))
    else:
        endBay(K, wall, paint)
    for piece in wallPieces(Obj(width=width, height=3.64, thickness=0.15, openings=openings)):
        emit(K, wall, paint.white, piece, Obj(name="clapboardWall"))
    weatherboards(K, wall, paint, width, openings)
    frames = []
    sashes = []
    glass = []
    fans = []
    trim = []
    transoms = []
    stops = []
    for op in openings:
        cx, w, y = op.x, op.w, op.y
        spring = y + op.h - op.rise
        arc = archCurve(op.profile, w, op)
        out = 0.52 if not through and cx == 0 else 0
        frames.append(archRing(arc, 0.107, 0.17 + out, Obj(x=cx, y=spring, z=0.018 + out / 2)))
        for s in sides:
            jamb = cx + s * (w / 2 + 0.052)
            trim.append(blockOn(jamb, y, 0.016, 0.104, spring - y + 0.038, 0.15))
            if out:
                trim.append(blockOn(jamb, y, out, 0.104, spring - y + 0.038, 0.15))
            stops.append(blockOn(jamb, y + 0.04, out + 0.1, 0.036, spring - y - 0.062, 0.024))
            K.box(wall, K.m.oak, jamb, spring, out + 0.03, 0.19, 0.086, 0.23)
        transoms.append(plate([[cx + a, spring + b] for a, b, *_ in arc.points], 0.016, out - 0.064))
        trim.append(blockOn(cx, spring - 0.034, out - 0.023, w, 0.068, 0.092))
        for i in range(2, js_length(arc.points) - 1, 2):
            a, b = take(arc.points[i], 2)
            fans.append(bar([cx + a * 0.12, spring, out - 0.028], [cx + a, spring + b, out - 0.028], 0.018, 5))
        if y == 0:
            continue
        glass.append(blockOn(cx, y, out - 0.064, w, spring - y, 0.016))
        for i in [-1, 0, 1]:
            sashes.append(blockOn(cx + i * w / 4, y, out - 0.032, 0.047, spring - y, 0.075))
        sashes.append(blockOn(cx, 1.446, out - 0.023, w, 0.068, 0.092))
        K.box(wall, paint.blue, cx, y, out - 0.012, w + 0.33, 0.095, 0.38)
        K.box(wall, K.m.oak, cx, y - 0.081, out + 0.053, w + 0.19, 0.072, 0.145)
    for pieces, material, name in [[frames, paint.blue, "archedHeads"], [trim, paint.blue, "surrounds"], [glass,
            K.m.flutedGlass, "glazing"], [sashes, paint.white, "mullions"], [fans, paint.white, "fanlights"], [transoms,
            paint.transom, "transoms"], [stops, paint.white, "jambBeads"]]:
        emit(K, wall, material, concat(*pieces), Obj(name=name))
    frieze(K, wall, width, 0.36, 3.31, 0.036)
    for h in [3.1, 3.54]:
        K.box(wall, paint.blue, 0, h, 0.018, width, 0.075, 0.19)

def stationClock(K, parent, paint):
    clock = K.anchor(parent, "stationClock", 0, 3.38, -1.33)
    K.cyl(clock, paint.blue, 0, 0, 0, 0.55, 0.22, 48).rotation.x = halfPi
    K.cyl(clock, K.m.porcelain, 0, 0, 0.112, 0.479, 0.025, 48).rotation.x = halfPi
    K.ring(clock, K.m.brass, 0, 0, 0.125, 0.49, 0.026, 48).rotation.x = 0
    for i in range(12):
        a = math.pi * i / 6
        K.box(clock, paint.blue, 0.399 * math.sin(a), 0.399 * math.cos(a), 0.133, 0.024 if i % 3 else 0.046, 0.085,
            0.015).rotation.z = -a
    def fn(length, i):
        pivot = K.dynamic(clock, "minuteHand" if i else "hourHand", 0, 0, 0.15 + i * 0.022)
        K.box(pivot, paint.blue, 0, length * 0.45, 0, 0.028 if i else 0.049, length * 1.1, 0.018)
        return pivot
    hands = map_with([0.255, 0.344], fn)
    K.egg(clock, K.m.brass, 0, 0, 0.192, 0.046)

    def setClock(minutes, *_):
        if not is_finite(minutes):
            raise RangeError("Expected finite minutes since midnight")
        hands[0].rotation.z = -rem(minutes, 720) * math.pi / 360
        hands[1].rotation.z = -rem(minutes, 60) * math.pi / 30

    setClock(610)
    return Obj(clock=clock, setClock=setClock)

# A shallow copper vault springs from the two inner posts and dies into the hall eaves.
def entrance(K, awning, paint):
    arc = archCurve("segmental", 3.28, Obj(rise=0.92, segments=24))
    edge = [[x, 3.05 + y] for x, y, *_ in arc.points]
    def at(u=undefined, v=undefined, *_):
        x, y = take(js_at(edge, iround(u * (len(edge) - 1))), 2)
        return [x, y * (1 - v) + 3.64 * v, -1.29 - 3.75 * v]
    def fn(u, v):
        x, y, z = take(at(u, v), 3)
        return [x, y + 0.076, z]
    vault = shell(len(edge) - 1, 1, at, fn)
    cover = emit(K, awning, K.m.verdigris, vault, Obj(name="barrelCanopy"))
    rim = archRing(arc, 0.09, 0.16, Obj(y=3.05, z=-1.355))
    emit(K, awning, paint.white, rim, Obj(name="archedVerge"))
    emit(K, awning, paint.blue, plate([[-1.64, 2.97], *edge, [1.64, 2.97]], 0.09, -1.472), Obj(name="clockPediment"))
    ribs = []
    rays = []
    for i in range(2, len(edge) - 1, 2):
        x, y, z = take(at(div(i, len(edge) - 1), 0), 3)
        ribs.append(beam([x, y + 0.077, z], [x, 3.717, -5.04], 0.03, 0.036))
        rays.append(beam([x * 0.22, 3.11, -1.42], [x, y + 0.015, -1.42], 0.036, 0.036))
    seams = emit(K, awning, K.m.verdigris, concat(*ribs), Obj(name="vaultSeams"))
    emit(K, awning, K.m.oak, concat(*rays), Obj(name="sunburst"))
    return [cover, seams]

def portals(K, hall, paint):
    # Deeper jambs and a second arched casing give the passage a visible reveal.
    head = archCurve("segmental", 2.8, Obj(rise=0.54, segments=16))
    for s in sides:
        portal = K.group(hall, 0, 0, s * 3.5)
        if s < 0:
            portal.rotation.y = math.pi
        emit(K, portal, K.m.oak, archRing(head, 0.139, 0.39, Obj(y=2.42, z=0.203)), Obj(name="portalArch"))
        emit(K, portal, paint.blue, archRing(head, 0.087, 0.088, Obj(y=2.42, z=0.411)), Obj(name="portalCasing"))
        for end in sides:
            x = end * 1.49
            K.boxOn(portal, K.m.oak, x, 0, 0.195, 0.18, 2.44, 0.391)
            K.boxOn(portal, paint.blue, x, 0, 0.406, 0.173, 2.435, 0.09)
            K.boxOn(portal, K.m.travertine, x, 0, 0.235, 0.24, 0.35, 0.492)
            K.box(portal, paint.white, x, 2.417, 0.235, 0.239, 0.106, 0.493)

# Project in the awning frame even where the vault turns steeply near its springing.
def cladCanopy(K, parts):
    bounds = K.T.Box3()
    p = K.V()
    for mesh in parts:
        mesh.updateMatrix()
        src = mesh.geometry.attributes
        position, uv = src.position, src.uv
        for i in irange(position.count):
            p.fromBufferAttribute(position, i).applyMatrix4(mesh.matrix)
            bounds.expandByPoint(p)
            uv.setXY(i, p.x, p.z)
    src_2 = bounds.getSize(K.V())
    width, depth = src_2.x, src_2.z
    metal = createRoofMetal(K, Obj(width=width, depth=depth, seed="pierCanopy", finish="verdigris"))
    for mesh in parts:
        mesh.material = metal
        uv = mesh.geometry.attributes.uv
        for i in irange(uv.count):
            uv.setXY(i, div(uv.getX(i) - bounds.min.x, width), div(uv.getY(i) - bounds.min.z, depth))

def canopy(K, deck, paint=undefined, *_):
    awning = K.anchor(deck, "canopy")
    slope = 0.15
    sheets = entrance(K, awning, paint)
    for s in sides:
        wing = K.box(awning, K.m.verdigris, s * 5.04, 3.29, -3.24, 6.84, 0.12, div(3.7, math.cos(slope)))
        wing.rotation.x = slope
        sheets.append(wing)
        K.box(awning, K.m.oak, s * 8.414, 3.225, -3.24, 0.116, 0.17, div(3.71, math.cos(slope))).rotation.x = slope
    K.box(awning, paint.blue, 0, 2.94, -1.43, 16.92, 0.19, 0.17)
    frieze(K, awning, 16.74, 0.153, 2.94, -1.374)
    K.box(awning, paint.white, 0, 2.82, -1.43, 16.93, 0.064, 0.18)
    seams = []
    teeth = []
    for i in range(-20, 20 + 1):
        if abs(i) >= 4:
            seams.append(beam([i * 0.41, 3.637, -5.08], [i * 0.41, 3.08, -1.4], 0.029, 0.043))
        teeth.append(blockOn(i * 0.41, 2.715, -1.43, 0.13, 0.08, 0.155))
    sheets.append(emit(K, awning, K.m.verdigris, concat(*seams), Obj(name="standingSeams")))
    cladCanopy(K, sheets)
    emit(K, awning, paint.white, concat(*teeth), Obj(name="dentils"))
    K.box(awning, K.m.oak, 0, 2.867, -1.72, 16.32, 0.172, 0.148)
    bracket = knee(0.86, 0.619, 0.111)
    for x in [-7.86, -4.7, -1.56, 1.56, 4.7, 7.86]:
        K.boxOn(awning, paint.blue, x, 0, -1.72, 0.145, 2.99, 0.145)
        K.boxOn(awning, paint.white, x, 0, -1.72, 0.225, 0.42, 0.225)
        for h in [0.43, 2.29, 2.69]:
            K.box(awning, K.m.oak, x, h, -1.72, 0.21, 0.076, 0.21)
        K.box(awning, K.m.walnut, x, 3.132, -3.26, 0.13, 0.195, 3.67).rotation.x = slope
        for s in sides:
            if abs(x + s * 0.74) > 8.45:
                continue
            brace = emit(K, awning, paint.blue, bracket, Obj(x=x, y=2.834, z=-1.72, name="piercedKnee"))
            if s < 0:
                brace.rotation.y = math.pi
        emit(K, awning, K.m.oak, bracket, Obj(x=x, y=2.902, z=-1.72, name="rafterKnee")).rotation.y = halfPi
    for x in [-6.3, -3.14, 3.14, 6.3]:
        K.cyl(awning, K.m.bronzeDark, x, 2.97, -3.18, 0.022, 0.55)
        K.cyl(awning, K.m.verdigris, x, 2.722, -3.18, 0.185, 0.104, 20, 0.071)
        globe = K.anchor(awning, "pendant." + text(x), x, 2.565, -3.18)
        K.egg(globe, K.m.gasGlow, 0, 0, 0, 0.127, 0.166, 0.127)
        tagEmitter(awning, Obj(id=text(deck.parent.name) + ".pendant." + text(x), source="tungsten", anchor=globe,
            size=[0.254, 0.332], lumens=470, shadow=False))
    return stationClock(K, awning, paint)

# Each course has a thick down-slope lip. Keep the staggered tile map running across
# the fall of each face, including the triangular slopes at the ends of the ridge.
def tiledHip(K, roof, paint, w, d, rise):
    count = iround(d / 0.29)
    run = div(d, count)
    ridge = w - d
    caps = []
    for face in range(4):
        half = d if face % 2 else w
        depth = w if face % 2 else d
        courses = []
        for i in range(count):
            def at(u=undefined, v=undefined, top=undefined, *_):
                t = i * run + v * (run + (0.032 if i < count - 1 else 0))
                return [(2 * u - 1) * (half - t), div(rise * t, d) + (0.202 - 0.038 * v if top else 0.126), depth - t]
            courses.append(shell(1, 1, lambda u, v: at(u, v, False), lambda u, v: at(u, v, True)))
        tiles = emit(K, roof, K.m.terracotta, concat(*courses), Obj(name="pantileCourses"))
        tiles.rotation.y = face * halfPi
        src = tiles.geometry.attributes
        position, normal, uv = src.position, src.normal, src.uv
        for i_2 in irange(uv.count):
            if abs(normal.getY(i_2)) > 0.5:
                uv.setXY(i_2, position.getX(i_2), 0.05 + div((depth - position.getZ(i_2)) * 0.1, run))
    for s in sides:
        for end in sides:
            caps.append(bar([s * w, 0.185, end * d], [s * ridge, rise + 0.187, 0], 0.104, 10, 0.081))
    n = math.ceil(2 * ridge / 0.42)
    step = div(2 * ridge, n)
    for i_2 in range(n):
        x = -ridge + i_2 * step
        caps.append(bar([x - 0.029, rise + 0.181, 0], [x + step + 0.012, rise + 0.181, 0], 0.124, 10, 0.094))
    emit(K, roof, K.m.terracotta, concat(*caps), Obj(name="ridgeCaps"))
    K.box(roof, K.m.oak, 0, -0.133, 0, 2 * w - 0.21, 0.105, 2 * d - 0.21)
    K.box(roof, paint.white, 0, -0.064, 0, 2 * w - 0.125, 0.046, 2 * d - 0.125)
    K.box(roof, paint.blue, 0, 0.037, 0, 2 * w - 0.087, 0.164, 2 * d - 0.087)
    K.box(roof, K.m.walnut, 0, 0.122, 0, 2 * w - 0.036, 0.043, 2 * d - 0.036)

def lantern(K, hall, paint, *_):
    heads = []
    lights = []
    mullions = []
    openings = [Obj(x=x, y=0.267, w=1.04, h=0.717, profile="segmental", rise=0.257, segments=10) for x in [-1.21, 0,
        1.21]]
    for op in openings:
        arc = archCurve(op.profile, op.w, op)
        spring = op.y + op.h - op.rise
        heads.append(archRing(arc, 0.065, 0.14, Obj(x=op.x, y=spring)))
        lights.append(plate([[op.x - op.w / 2, op.y], *[[op.x + x, spring + y] for x, y, *_ in arc.points],
            [op.x + op.w / 2, op.y]], 0.02, -0.05))
        mullions.extend([blockOn(op.x, op.y, 0, 0.046, op.h, 0.054), blockOn(op.x, spring - 0.02, 0, op.w, 0.04,
            0.066)])
        for s in sides:
            heads.append(blockOn(op.x + s * 0.551, op.y, 0, 0.063, spring - op.y + 0.014, 0.132))
    kneePlate = knee(0.59, 0.44, 0.096)
    for s in sides:
        face = K.group(hall, 0, 3.9, s * 4.07)
        if s < 0:
            face.rotation.y = math.pi
        for part in wallPieces(Obj(width=3.98, height=1.11, thickness=0.14, openings=openings)):
            emit(K, face, paint.boards, part, Obj(name="clerestoryWall"))
        emit(K, face, paint.blue, concat(*heads), Obj(name="clerestoryArches"))
        emit(K, face, paint.transom, concat(*lights), Obj(name="clerestoryLights"))
        emit(K, face, paint.white, concat(*mullions), Obj(name="clerestorySashes"))
        K.box(face, K.m.oak, 0, 0.246, 0, 4.13, 0.082, 0.28)
        for x in [-1.902, 1.902]:
            K.boxOn(face, paint.blue, x, 0.12, 0.016, 0.15, 1, 0.157)
            emit(K, face, K.m.oak, kneePlate, Obj(x=x, y=1.106, name="eaveKnee")).rotation.y = -halfPi
        K.box(hall, paint.white, s * 1.929, 4.45, 0, 0.12, 1.12, 7.994)
        boards = []
        for i in range(7):
            boards.append(blockOn(s * 2, 3.967 + i * 0.15, 0, 0.06, 0.143, 8.045))
        emit(K, hall, paint.boards, concat(*boards), Obj(name="lanternSiding", uv="grain"))
        K.box(hall, K.m.verdigris, s * 2, 4.031, 0, 0.149, 0.08, 8.128)
    roof = K.group(hall, 0, 5.18, 0)
    roof.rotation.y = halfPi
    # Keep the original finial elevation above deck with the ridge turned across the hall.
    rise = 6.695864 - roof.position.y - 0.18 - 0.436
    tiledHip(K, roof, paint, 4.74, 2.56, rise)
    for s in sides:
        K.lathe(roof, K.m.verdigris, [[0, 0], [0.148, 0], [0.118, 0.076], [0.053, 0.121], [0.096, 0.204], [0.045,
            0.285], [0, 0.436]], s * (4.74 - 2.56), rise + 0.18, 0, 14)

def buildPavilion(K, deck, paint):
    hall = K.anchor(deck, "waitingHall", 0, 0, -8.5)
    for s in sides:
        facade(K, hall, paint, 16, 0, 3.5 * s, 0 if s == 1 else math.pi)
        facade(K, hall, paint, 6.7, 7.99 * s, 0, s * halfPi)
        for end in sides:
            K.boxOn(hall, paint.blue, s * 7.94, 0, end * 3.41, 0.215, 3.67, 0.245)
    K.box(hall, K.m.herringboneOak, 0, 0.007, 0, 15.7, 0.014, 6.7)
    portals(K, hall, paint)
    eave = 0.88
    rise = 1.075
    pitch = math.atan(rise / (3.5 + eave))
    roof = createRoof(K, hall, Obj(type="hipped", width=16, depth=7, eave=eave, pitch=pitch, cover=K.m.terracotta,
        wood=K.m.walnut, y=3.81, name=text(deck.parent.name) + ".roof"))
    tiledHip(K, roof, paint, 8 + eave, 3.5 + eave, rise)
    lantern(K, hall, paint)
    benches = [createParkBench(K, deck, Obj(name=text(deck.parent.name) + ".bench." + text(x), x=x, z=-4.42, width=2.5,
        materials=Obj(wood=K.m.oak, iron=paint.blue))) for x in [-5.3, 5.3]]
    return merge(canopy(K, deck, paint), benches=benches, hall=hall)

