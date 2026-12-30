# SPDX-License-Identifier: MIT
# Translated from src/library/vehicles.js. Do not edit.
"""NEngine Street Vehicles & Watercraft Catalog (5 Grounded Auto-Tagged Pieces)

Pure deterministic ESM procedural factories for five true-to-size architectural
and streetscape vehicles with procedural DataTexture surface detail (enamel paint,
weathered slatted wood, vulcanized tire tread, woven upholstery/leather), watertight
outward 2-manifold geometry (`auditManifolds`), physical mass/COM/inertia tagging
(`auditPhysicalPlausibility`), human-compatible `tagAnchors`, and pure mechanical
setters with 3-order bit-exact seek parity.

Units: 1:1 metres, Y-up, front +Z, right-handed (+X is left when facing +Z).
Every vehicle rests flush on local y = 0.000 m (within < 1 mm).
"""
import math
from ..js import (JsTypeError, Obj, RangeError, Regex, Uint8Array, at as js_at, default, div, fields, freeze_data, get,
    has_own, i32, irange, iround, is_finite, is_number, is_object, length as js_length, map_with, merge, parse_int,
    power, rem, replace, sign as js_sign, sort, take, text as js_text, truthy, u32, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, hash2, smoothNoise2, pi, tau, sin, cos)
from ..validation.spatial_tags import tagFurniture, tagSurface
from .common import (uid, seat, solidBox, solidSpan, expose, gripAnchor)
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants, designRow
from .seating.forms import (sweep, shell, cushion, loft, board, curve)

DEG = pi / 180

# ── Up-Front Option Validation (Zero Parent Mutation on Throw) ───────────────
def assertOpts(opts, fn):
    if opts is not undefined and (not is_object(opts) or opts is None or isinstance(opts, list)):
        raise JsTypeError(f"{js_text(fn)}: opts must be a plain object")
    o = opts if truthy(opts) else Obj()
    for key in ["x", "y", "z", "yaw"]:
        if js_at(o, key) is not undefined and (not is_number(o[key]) or not is_finite(o[key])):
            raise RangeError(f"{js_text(fn)}: {js_text(key)} must be a finite number")
    if get(o, "name") is not undefined and not isinstance(get(o, "name"), str):
        raise JsTypeError(f"{js_text(fn)}: name must be a string")
    return o

def assertFinite(v, label, fn=undefined):
    if not is_number(v):
        raise JsTypeError(f"{js_text(fn)}: {js_text(label)} must be a number")
    if not is_finite(v):
        raise RangeError(f"{js_text(fn)}: {js_text(label)} must be finite")

def assertHexOptional(v, label, fn):
    if v is undefined:
        return
    if not isinstance(v, str) or not Regex("^#[0-9a-fA-F]{6}$").test(v):
        raise RangeError(f"{js_text(fn)}: {js_text(label)} must be a #RRGGBB hex string (got {js_text(v)})")

def hexRGB(hex):
    n = parse_int(replace(js_text(hex), "#", ""), 16)
    return [u32(i32(n) >> 16) & 255, u32(i32(n) >> 8) & 255, u32(n) & 255]

def markSubtreeNoBake(obj):
    def fn(child, *_):
        if get(child, "isMesh"):
            child.userData.nxNoBake = True
    obj.traverse(fn)

# ── Deterministic Procedural DataTexture Generators ──────────────────────────
def makeDataTexture(width, height, fillPixel, repeatX=1, repeatY=1):
    data = Uint8Array(width * height * 4)
    for y in irange(height):
        v = div(y + 0.5, height)
        for x in irange(width):
            u = div(x + 0.5, width)
            r, g, b = take(fillPixel(u, v, x, y), 3)
            i = (y * width + x) * 4
            data[i] = clamp(iround(r), 0, 255)
            data[i + 1] = clamp(iround(g), 0, 255)
            data[i + 2] = clamp(iround(b), 0, 255)
            data[i + 3] = 255
    tex = T.DataTexture(data, width, height)
    tex.colorSpace = T.SRGBColorSpace
    tex.wrapS = T.RepeatWrapping
    tex.wrapT = T.RepeatWrapping
    tex.repeat.set(repeatX, repeatY)
    tex.generateMipmaps = True
    tex.minFilter = T.LinearMipmapLinearFilter
    tex.magFilter = T.LinearFilter
    tex.anisotropy = 4
    tex.needsUpdate = True
    return tex

# Deterministic vintage tram destination plaque DataTexture (`512 x 128`): crisp cream
# block-grotesque lettering on deep backlit obsidian destination glass with antique brass
# hairline border. Uses `vTop = 1 - v` so `flipY = false` renders right-side-up cleanly.
SIGN_GLYPHS = freeze_data(Obj({"A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"], "B": ["11110",
    "10001", "10001", "11110", "10001", "10001", "11110"], "C": ["01110", "10001", "10000", "10000", "10000", "10001",
    "01110"], "D": ["11110", "10001", "10001", "10001", "10001", "10001", "11110"], "E": ["11111", "10000", "10000",
    "11110", "10000", "10000", "11111"], "F": ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
    "G": ["01110", "10001", "10000", "10111", "10001", "10001", "01110"], "H": ["10001", "10001", "10001", "11111",
    "10001", "10001", "10001"], "I": ["01110", "00100", "00100", "00100", "00100", "00100", "01110"], "J": ["00111",
    "00010", "00010", "00010", "10010", "10010", "01100"], "K": ["10001", "10010", "10100", "11000", "10100", "10010",
    "10001"], "L": ["10000", "10000", "10000", "10000", "10000", "10000", "11111"], "M": ["10001", "11011", "10101",
    "10101", "10001", "10001", "10001"], "N": ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
    "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"], "P": ["11110", "10001", "10001", "11110",
    "10000", "10000", "10000"], "Q": ["01110", "10001", "10001", "10001", "10101", "10010", "01101"], "R": ["11110",
    "10001", "10001", "11110", "10100", "10010", "10001"], "S": ["01111", "10000", "10000", "01110", "00001", "00001",
    "11110"], "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"], "U": ["10001", "10001", "10001",
    "10001", "10001", "10001", "01110"], "V": ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
    "W": ["10001", "10001", "10001", "10101", "10101", "11011", "10001"], "X": ["10001", "10001", "01010", "00100",
    "01010", "10001", "10001"], "Y": ["10001", "10001", "01010", "00100", "00100", "00100", "00100"], "Z": ["11111",
    "00001", "00010", "00100", "01000", "10000", "11111"], "0": ["01110", "10011", "10101", "10101", "11001", "10001",
    "01110"], "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"], "2": ["01110", "10001", "00001",
    "00110", "01000", "10000", "11111"], "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
    "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"], "5": ["11111", "10000", "11110", "00001",
    "00001", "10001", "01110"], "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"], "7": ["11111",
    "00001", "00010", "00100", "01000", "01000", "01000"], "8": ["01110", "10001", "10001", "01110", "10001", "10001",
    "01110"], "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"], "-": ["00000", "00000", "00000",
    "11111", "00000", "00000", "00000"], "·": ["00000", "00000", "00100", "01110", "00100", "00000", "00000"],
    ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"], " ": ["00000", "00000", "00000", "00000",
    "00000", "00000", "00000"]}))

# ── Shared Watertight Mechanical Sub-Builders ────────────────────────────────
def addXAlignedLathe(K, parent, material, profile, name, segs=28):
    """Watertight turned wheel tire aligned around local X axis (rolls with rotation.x)."""
    m = K.lathe(parent, material, profile, 0, 0, 0, segs)
    m.rotation.z = -pi / 2
    m.name = name
    return m

def addXAlignedTorus(K, parent, material, majorR, tubeR, name, radialSegs=12, tubularSegs=32):
    """Watertight torus aligned in YZ plane (axle along local X, rolls with rotation.x)."""
    geo = T.TorusGeometry(majorR, tubeR, radialSegs, tubularSegs)
    geo.rotateY(pi / 2)
    K.ensureOutward(geo)
    m = K.solid(K.mesh(parent, geo, material))
    m.name = name
    return m

def addWheelFender(K, parent, material, opts):
    """Watertight curved fender strip hugging a wheel in the YZ plane about (0, cy, cz)."""
    cy, cz, radius, halfWidth, thickness, a0, a1, segs, name = fields(opts, cy=undefined, cz=undefined,
        radius=undefined, halfWidth=undefined, thickness=0.005, a0=undefined, a1=undefined, segs=22, name=undefined)
    def fn(u, v):
        a = lerp(a0, a1, u)
        s = lerp(-1, 1, v)
        crown = (1 - s * s) * 0.012
        r = radius + crown
        return [s * halfWidth, cy + r * sin(a), cz + r * cos(a)]
    m = shell(K, parent, material, fn, Obj(nu=segs, nv=6, thickness=thickness))
    m.name = name
    return m

def addArchSideWall(K, parent, mat, opts):
    """Watertight extruded YZ side-wall panel at `xCenter` (thickness `wallT`), spanning
    `z in [zMin, zMax]` and `y in [yBot, yTop]`, with true semicircular/elliptical wheel-arch
    cutouts `arches: [{ cz, cy, rx, ry }]` and optional top-open `doorway: { z0, z1, ySill }`.
    """
    xCenter, wallT, zMin, zMax, yBot, yTop, arches, doorway, segs, name = fields(opts, xCenter=undefined,
        wallT=undefined, zMin=undefined, zMax=undefined, yBot=undefined, yTop=undefined, arches=[], doorway=None,
        segs=18, name=undefined)
    sh = T.Shape()
    sorted_ = sort([*arches], lambda a, b: a.cz - b.cz)
    startedOnLeftArch = False
    exitedRight = False

    # Check if first arch enters from the left (zMin) edge!
    firstArch = sorted_[0]
    if firstArch and firstArch.cz - firstArch.rx < zMin and firstArch.cz + firstArch.rx > zMin:
        cosStart = clamp(div(zMin - firstArch.cz, firstArch.rx), -0.98, 0.98)
        aStart = math.acos(cosStart)
        yStart = firstArch.cy + firstArch.ry * sin(aStart)
        sh.moveTo(zMin, yStart)
        startedOnLeftArch = True
    else:
        sh.moveTo(zMin, yBot)

    for a in sorted_:
        zL = a.cz - a.rx
        zR = a.cz + a.rx
        if zL >= zMin and zR <= zMax:
            # Full arch strictly inside [zMin, zMax]
            sin0 = clamp(div(yBot - a.cy, a.ry), -0.96, 0.96)
            aStart = pi - math.asin(sin0)
            aEnd = math.asin(sin0)
            sh.lineTo(a.cz + a.rx * cos(aStart), yBot)
            for i in irange(1, segs, last=True):
                th = lerp(aStart, aEnd, div(i, segs))
                sh.lineTo(a.cz + a.rx * cos(th), a.cy + a.ry * sin(th))
        elif zL >= zMin and zR > zMax and zL < zMax:
            # Partial arch exiting the front (+Z) edge at zMax (e.g. cab-over van door front wheel arch!)
            sin0 = clamp(div(yBot - a.cy, a.ry), -0.96, 0.96)
            aStart = pi - math.asin(sin0)
            cosEnd = clamp(div(zMax - a.cz, a.rx), -0.98, 0.98)
            aEnd = math.acos(cosEnd)
            sh.lineTo(a.cz + a.rx * cos(aStart), yBot)
            for i in irange(1, segs, last=True):
                th = lerp(aStart, aEnd, div(i, segs))
                sh.lineTo(a.cz + a.rx * cos(th), a.cy + a.ry * sin(th))
            exitedRight = True
        elif zL < zMin and zR > zMin and zR <= zMax:
            # Partial arch entering from the rear (-Z) edge at zMin (e.g. flush van front corner panel!)
            cosStart = clamp(div(zMin - a.cz, a.rx), -0.98, 0.98)
            aStart = math.acos(cosStart)
            sin0 = clamp(div(yBot - a.cy, a.ry), -0.96, 0.96)
            aEnd = math.asin(sin0)
            if not startedOnLeftArch:
                sh.lineTo(zMin, a.cy + a.ry * sin(aStart))
            for i in irange(1, segs, last=True):
                th = lerp(aStart, aEnd, div(i, segs))
                sh.lineTo(a.cz + a.rx * cos(th), a.cy + a.ry * sin(th))
            sh.lineTo(a.cz + a.rx * cos(aEnd), yBot)
    if not exitedRight:
        sh.lineTo(zMax, yBot)
    sh.lineTo(zMax, yTop)
    if doorway:
        sh.lineTo(doorway.z1, yTop)
        sh.lineTo(doorway.z1, doorway.ySill)
        sh.lineTo(doorway.z0, doorway.ySill)
        sh.lineTo(doorway.z0, yTop)
    sh.lineTo(zMin, yTop)
    sh.closePath()

    geo = T.ExtrudeGeometry(sh, Obj(depth=wallT, bevelEnabled=False, curveSegments=1))
    pos = geo.attributes.position
    for i in irange(pos.count):
        zCoord = pos.getX(i)
        yCoord = pos.getY(i)
        dCoord = pos.getZ(i)
        pos.setXYZ(i, xCenter - wallT * 0.5 + dCoord, yCoord, zCoord)
    geo.computeVertexNormals()
    geo.computeBoundingBox()
    geo.computeBoundingSphere()
    K.ensureOutward(geo)
    m = K.solid(K.mesh(parent, geo, mat))
    m.name = name
    return m

def addContouredSideWall(K, parent, mat, opts):
    """Watertight 3D-sculpted contoured side-body panel for classic saloon fenders:
    continuously curved in Z (plan-view taper wrapping smoothly into front bonnet/headlamps &
    rear quarters), in Y (tumblehome barrel-side cross-section & rounded shoulder crown), with
    true semicircular wheel-arch cutouts and optional driver doorway notch.
    """
    side, halfWAtZ, yTopAtZ, wallT, zMin, zMax, yBot, arches, doorway, segs, name = fields(opts, side=undefined,
        halfWAtZ=undefined, yTopAtZ=undefined, wallT=0.068, zMin=undefined, zMax=undefined, yBot=undefined, arches=[],
        doorway=None, segs=20, name=undefined)
    sh = T.Shape()
    sorted_ = sort([*arches], lambda a, b: a.cz - b.cz)
    def pushSpan(z0, z1, yFn, steps=8):
        for i in irange(1, steps, last=True):
            z = lerp(z0, z1, div(i, steps))
            sh.lineTo(z, yFn(z))

    sh.moveTo(zMin, yBot)
    curZ = zMin
    for a in sorted_:
        sin0 = clamp(div(yBot - a.cy, a.ry), -0.96, 0.96)
        aStart = pi - math.asin(sin0)
        aEnd = math.asin(sin0)
        zArchL = a.cz + a.rx * cos(aStart)
        zArchR = a.cz + a.rx * cos(aEnd)
        if zArchL > curZ + 1e-4:
            pushSpan(curZ, zArchL, lambda *_: yBot, 6)
        for i in irange(1, segs, last=True):
            th = lerp(aStart, aEnd, div(i, segs))
            sh.lineTo(a.cz + a.rx * cos(th), a.cy + a.ry * sin(th))
        curZ = zArchR
    if zMax > curZ + 1e-4:
        pushSpan(curZ, zMax, lambda *_: yBot, 6)

    # Curved upper fender shoulder wrapping cleanly down into front nose & rear tail!
    yTopMax = yTopAtZ(zMax)
    sh.lineTo(zMax, yTopMax)
    if doorway:
        pushSpan(zMax, doorway.z1, yTopAtZ, 12)
        sh.lineTo(doorway.z1, doorway.ySill)
        sh.lineTo(doorway.z0, doorway.ySill)
        sh.lineTo(doorway.z0, yTopAtZ(doorway.z0))
        pushSpan(doorway.z0, zMin, yTopAtZ, 12)
    else:
        pushSpan(zMax, zMin, yTopAtZ, 24)
    sh.closePath()

    geo = T.ExtrudeGeometry(sh, Obj(depth=wallT, bevelEnabled=False, curveSegments=1))
    pos = geo.attributes.position
    for i in irange(pos.count):
        z = pos.getX(i)
        y = pos.getY(i)
        d = pos.getZ(i)  # 0 .. wallT
        uOut = div(d, wallT)  # 0 = inner face, 1 = outer face (when side > 0)
        yTopHere = yTopAtZ(z)
        yFrac = clamp((y - yBot) / max(0.05, yTopHere - yBot), 0, 1)
        # Classic mid-century barrel-side curvature: tucked rocker sill, fullest beltline, rolled upper fender crown!
        barrel = -0.022 * power(max(0, 0.35 - yFrac) / 0.35, 1.8) - 0.036 * power(max(0, yFrac - 0.62) / 0.38, 1.9)
        outerX = halfWAtZ(z) + barrel
        thicknessHere = lerp(wallT * 0.62, wallT, power(math.sin(clamp(div(z - zMin, zMax - zMin), 0, 1) * pi), 0.35))
        xAbs = lerp(outerX - thicknessHere, outerX, uOut) if side > 0 else lerp(outerX, outerX - thicknessHere, uOut)
        pos.setXYZ(i, side * xAbs, y, z)
    geo.computeVertexNormals()
    geo.computeBoundingBox()
    geo.computeBoundingSphere()
    K.ensureOutward(geo)
    m = K.solid(K.mesh(parent, geo, mat))
    m.name = name
    return m

def makeGripFrame(node, at, opts=undefined):
    """Right-handed anchor helper for a grip or handle."""
    x, y, z, radius, length, hands, role, handPose, name = fields(opts, x=undefined, y=undefined, z=undefined,
        radius=undefined, length=undefined, hands=1, role="operate", handPose="handle_grip", name=undefined)
    return merge(Obj(node=node, at=at), Obj(x=x) if x else Obj(), Obj(y=y) if y else Obj(), Obj(z=z) if z else Obj(),
        radius=radius, length=length, hands=hands, role=role, handPose=handPose, name=name)

# +Y runs toward the thumb. Project the palm direction onto the shaft's normal plane.
def barGrip(node, name, at, axis, palm, radius, length, role="operate"):
    y = T.Vector3(*axis).normalize()
    z = T.Vector3(*palm)
    z.addScaledVector(y, -y.dot(z)).normalize()
    return makeGripFrame(node, at, Obj(y=y.toArray(), z=z.toArray(), radius=radius, length=length, role=role,
        name=name))

def handlebarGrip(node, tag, inner, outer, palm, radius):
    along = T.Vector3(*inner).sub(T.Vector3(*outer))
    center = [(v + outer[i]) / 2 for i, v in enumerate(inner)]
    return barGrip(node, "handle" + js_text(tag), center, along.toArray(), palm, radius, along.length())

# Each hand follows its own tangent as the steering wheel or helm turns.
def rimGrips(left, right, radius):
    def fn(anchor, i):
        src = anchor.position
        x, y = src.x, src.y
        sign = -1 if i else 1
        return barGrip(anchor, "steeringRimR" if i else "steeringRimL", [0, 0, 0], [-sign * y, sign * x, 0], [x, y,
            -0.035], radius, 0.10)
    return map_with([left, right], fn)

# ═════════════════════════════════════════════════════════════════════════════
# 1. BICYCLE (era: 1885 .. present)
# ═════════════════════════════════════════════════════════════════════════════
def createBicycle(K=undefined, parent=undefined, opts=undefined, *_):
    """Classic diamond-frame European city bicycle with true 16-spoke wheels, treaded pneumatic
    tires, curved fenders, chainring/cranks/level pedals, North-Road handlebars with rubber
    grips & brass bell, sprung leather saddle, twin-leg Dutch center kickstand seated flush
    at y = 0.000 m, articulated steering fork (`setSteer(rad)`), and wheel roll (`setRoll(rad)`).
    """
    if opts is undefined:
        opts = Obj()
    o = assertOpts(opts, "createBicycle")
    assertHexOptional(o.color, "color", "createBicycle")
    frameHex = o.color if truthy(o.color) else "#1E4335"
    name = uid("Bicycle", o.name)
    g = seat(K.anchor(parent, name), o)

    enamel = makeEnamelMaterial(K, frameHex, "vehicle.bicycle.enamel", Obj(roughness=0.30, metalness=0.28, seed=13))
    tireMat = makeTireTreadMaterial(K, "vehicle.bicycle.tire", Obj(hex="#282726", seed=17))
    leather = makeUpholsteryMaterial(K, "#5A3420", "vehicle.bicycle.leather", Obj(roughness=0.58, weave=False, seed=21))
    chrome = K.m.chrome
    steel = K.m.steel
    brass = K.m.brass
    rubber = K.m.rubber
    ruby = K.mat("#9B2226", 0.28, 0.08, Obj(name="vehicle.bicycle.ruby"))
    lampLens = K.m.gasGlow

    # Core geometry constants (1:1 m, front +Z, rear -Z, lowest tire vertex = 0.000 m).
    wheelR = 0.340
    tireTubeR = 0.022
    tireMajorR = wheelR - tireTubeR  # 0.318 -> outer radius = 0.340 m exact!
    rimR = 0.308
    rearZ = -0.540
    frontZ = 0.540
    bbY = 0.290
    bbZ = -0.080
    seatClusterY = 0.770
    seatClusterZ = -0.220
    headBotY = 0.680
    headBotZ = 0.388
    headTopY = 0.835
    headTopZ = 0.338
    headAngle = math.atan2(headBotZ - headTopZ, headTopY - headBotY)  # ~17.9 deg rake

    # Build one true 16-spoke bicycle wheel centered at local (0, 0, 0) in YZ plane.
    def buildSpokedWheel(wheelParent, tag):
        addXAlignedTorus(K, wheelParent, tireMat, tireMajorR, tireTubeR, f"{js_text(name)}.{js_text(tag)}Tire", 14, 36)
        addXAlignedTorus(K, wheelParent, chrome, rimR, 0.0085, f"{js_text(name)}.{js_text(tag)}Rim", 10, 32)
        # Turned hub shell + axle nuts.
        addXAlignedLathe(K, wheelParent, chrome, [[0, -0.052], [0.008, -0.052], [0.008, -0.036], [0.024, -0.032],
            [0.024, -0.026], [0.013, -0.022], [0.013, 0.022], [0.024, 0.026], [0.024, 0.032], [0.008, 0.036], [0.008,
            0.052], [0, 0.052]], f"{js_text(name)}.{js_text(tag)}Hub", 16)
        # 16 true spokes alternating left/right hub flanges to rim center.
        spokeCount = 16
        for i in range(spokeCount):
            a = div(i, spokeCount) * tau
            flangeX = (1 if i % 2 == 0 else -1) * 0.028
            cross = (1 if i % 4 < 2 else -1) * 0.24
            hubY = 0.021 * sin(a)
            hubZ = 0.021 * cos(a)
            rimY = (rimR - 0.005) * sin(a + cross)
            rimZ = (rimR - 0.005) * cos(a + cross)
            K.rod(wheelParent, steel, [flangeX, hubY, hubZ], [0, rimY, rimZ], 0.0018,
                6).name = f"{js_text(name)}.{js_text(tag)}Spoke"

    # ── Diamond Frame (Sprung above axles for D10 fork-dive while wheels stay on y=0)
    sprung = K.dynamic(g, f"{js_text(name)}.sprung", 0, wheelR, rearZ)
    body = K.anchor(sprung, f"{js_text(name)}.body", 0, -wheelR, -rearZ)
    K.rod(body, enamel, [0, bbY, bbZ], [0, seatClusterY, seatClusterZ], 0.0155, 12).name = f"{js_text(name)}.seatTube"
    K.rod(body, enamel, [0, seatClusterY - 0.012, seatClusterZ + 0.004], [0, headTopY - 0.022, headTopZ + 0.007],
        0.0145, 12).name = f"{js_text(name)}.topTube"
    K.rod(body, enamel, [0, bbY, bbZ], [0, headBotY + 0.018, headBotZ - 0.006], 0.0165,
        12).name = f"{js_text(name)}.downTube"
    K.rod(body, enamel, [0, headBotY, headBotZ], [0, headTopY, headTopZ], 0.0185, 14).name = f"{js_text(name)}.headTube"
    # Brass headbadge + chrome headset collars.
    K.cyl(body, brass, 0, (headBotY + headTopY) * 0.5, (headBotZ + headTopZ) * 0.5 + 0.016, 0.011, 0.044,
        10).name = f"{js_text(name)}.headBadge"
    # Bottom bracket shell.
    bbShell = K.cyl(body, enamel, 0, bbY, bbZ, 0.022, 0.074, 14)
    bbShell.rotation.z = pi / 2
    bbShell.name = f"{js_text(name)}.bbShell"

    # Chainstays & seatstays straddling the rear wheel cleanly.
    for sx in [-1, 1]:
        drop = [sx * 0.056, wheelR, rearZ]
        K.rod(body, enamel, [sx * 0.022, bbY, bbZ], drop, 0.0095, 10).name = f"{js_text(name)}.chainStay"
        K.rod(body, enamel, [sx * 0.014, seatClusterY - 0.015, seatClusterZ], drop, 0.0082,
            10).name = f"{js_text(name)}.seatStay"
        # Dropout plate.
        K.box(body, chrome, sx * 0.056, wheelR, rearZ, 0.006, 0.036, 0.042).name = f"{js_text(name)}.dropout"
    # Rear brake bridge firmly spanning BOTH seatStays + fender mount bracket (C1: 0 mm gap!).
    brBridge = K.cyl(body, enamel, 0, 0.640, -0.278, 0.008, 0.068, 8)
    brBridge.rotation.z = pi / 2
    brBridge.name = f"{js_text(name)}.brakeBridge"
    K.rod(body, chrome, [0, 0.640, -0.278], [0, 0.618, -0.320], 0.005, 8).name = f"{js_text(name)}.brakeBridgeTab"

    # Rear curved fender + wire stays + ruby reflector + classic steel luggage rack.
    addWheelFender(K, body, enamel, Obj(cy=wheelR, cz=rearZ, radius=0.356, halfWidth=0.028, thickness=0.004,
        a0=0.16 * pi, a1=1.10 * pi, segs=24, name=f"{js_text(name)}.rearFender"))
    for sx in [-1, 1]:
        K.rod(body, chrome, [sx * 0.056, wheelR, rearZ], [sx * 0.026, wheelR + 0.04, rearZ - 0.354], 0.0025,
            6).name = f"{js_text(name)}.rearFenderStay"
        K.rod(body, chrome, [sx * 0.056, wheelR, rearZ], [sx * 0.026, wheelR + 0.25, rearZ - 0.255], 0.0025,
            6).name = f"{js_text(name)}.rearFenderStayUpper"
        # Rear pannier rack struts & rails.
        K.rod(body, chrome, [sx * 0.056, wheelR, rearZ], [sx * 0.058, 0.728, -0.71], 0.0045,
            8).name = f"{js_text(name)}.rackStrut"
        K.rod(body, chrome, [sx * 0.020, 0.715, -0.25], [sx * 0.058, 0.728, -0.36], 0.0045,
            8).name = f"{js_text(name)}.rackFrontArm"
        K.rod(body, chrome, [sx * 0.058, 0.728, -0.36], [sx * 0.058, 0.728, -0.74], 0.005,
            8).name = f"{js_text(name)}.rackRail"
    for rz in [-0.38, -0.50, -0.62, -0.74]:
        K.rod(body, chrome, [-0.058, 0.728, rz], [0.058, 0.728, rz], 0.0042, 8).name = f"{js_text(name)}.rackBar"
    # Ruby tail reflector bracketed solidly onto rear rackBar (C1: 0 mm gap!).
    K.box(body, chrome, 0, 0.724, -0.742, 0.024, 0.018, 0.012).name = f"{js_text(name)}.tailReflectorBracket"
    K.box(body, ruby, 0, 0.722, -0.748, 0.044, 0.024, 0.014).name = f"{js_text(name)}.tailReflector"

    # ── Seatpost & Contoured Sprung Leather Saddle ───────────────────────────
    seatTopY = 0.920
    saddleZ = -0.250
    K.rod(body, chrome, [0, seatClusterY, seatClusterZ], [0, 0.872, saddleZ], 0.0125,
        12).name = f"{js_text(name)}.seatPost"
    # Sculpted tapered leather saddle shell (wider rear, narrow nose toward +Z).
    def bend(item=undefined, *_):
        x, y, z = take(item, 3)
        u = clamp((z - (saddleZ - 0.113)) / 0.236, 0, 1)  # 0 = rear, 1 = nose
        narrow = lerp(1.0, 0.22, power(u, 1.2))
        dip = -0.008 * sin(u * pi)
        return [x * narrow, y + dip, z]
    saddle = cushion(K, body, leather, [0, 0.878, saddleZ + 0.005], [0.148, 0.034, 0.236], Obj(radius=0.014,
        crown=0.005, detail=1, bend=bend))
    saddle.name = f"{js_text(name)}.saddle"
    # Twin rear chrome coil springs & saddle rails underneath (seated cleanly on lower rail with 0 mm hanging below!).
    for sx in [-1, 1]:
        railRear = [sx * 0.024, 0.854, saddleZ - 0.072]
        railFront = [sx * 0.011, 0.866, saddleZ + 0.034]
        K.rod(body, chrome, railRear, railFront, 0.0038, 8).name = f"{js_text(name)}.saddleRail"
        # Lower spring seat clamp welded onto rear saddle rail + central damper core & 3 turned chrome coils seated flush!
        K.cyl(body, chrome, sx * 0.024, 0.856, saddleZ - 0.068, 0.0115, 0.006,
            10).name = f"{js_text(name)}.saddleSpringSeat"
        K.cyl(body, chrome, sx * 0.024, 0.867, saddleZ - 0.068, 0.0055, 0.024,
            8).name = f"{js_text(name)}.saddleSpringCore"
        for ci in range(3):
            sp = K.ring(body, chrome, sx * 0.024, 0.860 + ci * 0.0062, saddleZ - 0.068, 0.0095, 0.0024, 12, 6)
            sp.rotation.x = pi / 2
            sp.name = f"{js_text(name)}.saddleSpring"

    # ── Twin-Leg Dutch Center Kickstand (Articulated via setKickstand(0..1), Default 1 = Flush at y = 0.000 m!)
    standMountZ = -0.250
    standFootZ = -0.285
    standHalfX = 0.122
    K.box(body, steel, 0, bbY - 0.012, standMountZ, 0.082, 0.020, 0.038).name = f"{js_text(name)}.kickstandPlate"
    standPivot = K.dynamic(body, f"{js_text(name)}.kickstandPivot", 0, bbY - 0.022, standMountZ)
    for sx in [-1, 1]:
        K.rod(standPivot, steel, [sx * 0.022, 0, 0], [sx * standHalfX, -(bbY - 0.022) + 0.012,
            standFootZ - standMountZ], 0.0075, 10).name = f"{js_text(name)}.kickstandLeg"
        K.boxOn(standPivot, rubber, sx * standHalfX, -(bbY - 0.022), standFootZ - standMountZ, 0.028, 0.016,
            0.036).name = f"{js_text(name)}.kickstandFoot"
    K.rod(standPivot, steel, [-0.070, -(bbY - 0.022) + 0.155, -0.018], [0.070, -(bbY - 0.022) + 0.155, -0.018], 0.0045,
        8).name = f"{js_text(name)}.kickstandBrace"
    markSubtreeNoBake(standPivot)

    # ── Rear Wheel (Dynamic, Rolls with setRoll, stays on g at y = wheelR!) ──
    rearWheel = K.dynamic(g, f"{js_text(name)}.rearWheel", 0, wheelR, rearZ)
    buildSpokedWheel(rearWheel, "rear")
    # Rear freewheel cog on right side (-X).
    addXAlignedLathe(K, rearWheel, steel, [[0.016, -0.044], [0.036, -0.044], [0.036, -0.036], [0.016, -0.036], [0.016,
        -0.044]], f"{js_text(name)}.rearCog", 18)
    markSubtreeNoBake(rearWheel)

    # ── Drivetrain: Pierced 5-Arm Spider Toothed Chainring, Chain, Cranks & Level Platform Pedals
    crankGroup = K.dynamic(body, f"{js_text(name)}.crankset", 0, bbY, bbZ)
    crankL = 0.165
    # Hollow toothed outer chainring + central crank boss + 5 radial spider arms (genuine open cutouts!).
    ringX = -0.0445
    addXAlignedLathe(K, crankGroup, chrome, [[0.068, ringX - 0.0035], [0.084, ringX - 0.0035], [0.084, ringX + 0.0035],
        [0.068, ringX + 0.0035], [0.068, ringX - 0.0035]], f"{js_text(name)}.chainringRim", 32)
    addXAlignedLathe(K, crankGroup, chrome, [[0.0, ringX - 0.005], [0.024, ringX - 0.005], [0.024, ringX + 0.005], [0.0,
        ringX + 0.005]], f"{js_text(name)}.chainringBoss", 16)
    # 5 radial spider arms bridging boss to outer sprocket ring with open triangular cutouts between them!
    for i in range(5):
        a = div(i, 5) * tau
        K.rod(crankGroup, chrome, [ringX, 0.018 * sin(a), 0.018 * cos(a)], [ringX, 0.072 * sin(a), 0.072 * cos(a)],
            0.0055, 8).name = f"{js_text(name)}.chainringSpider"
    # 28 crisp gear teeth around the outer chainring perimeter!
    toothCount = 28
    for i in range(toothCount):
        a = div(i, toothCount) * tau
        tooth = K.box(crankGroup, steel, ringX, 0.086 * sin(a), 0.086 * cos(a), 0.004, 0.009, 0.006)
        tooth.rotation.x = -a
        tooth.name = f"{js_text(name)}.chainringTooth"
    # Twin crank arms (+X left crank down-forward, -X right crank up-rearward at roll=0).
    K.rod(crankGroup, chrome, [0.042, 0, 0], [0.068, -crankL, 0], 0.0085, 8).name = f"{js_text(name)}.crankArmL"
    K.rod(crankGroup, chrome, [-0.048, 0, 0], [-0.068, crankL, 0], 0.0085, 8).name = f"{js_text(name)}.crankArmR"

    # Pedals counter-rotate inside crankGroup so platforms stay horizontal at any roll angle!
    pedalPivotL = K.dynamic(crankGroup, f"{js_text(name)}.pedalPivotL", 0.068, -crankL, 0)
    pedalPivotR = K.dynamic(crankGroup, f"{js_text(name)}.pedalPivotR", -0.068, crankL, 0)
    for piv, sx, tag in [[pedalPivotL, 1, "L"], [pedalPivotR, -1, "R"]]:
        sp = K.cyl(piv, steel, sx * 0.042, 0, 0, 0.0055, 0.084, 8)
        sp.rotation.z = pi / 2
        sp.name = f"{js_text(name)}.pedalSpindle{js_text(tag)}"
        K.roundedBox(piv, rubber, sx * 0.056, 0, 0, 0.082, 0.022, 0.068, Obj(radius=0.004,
            segments=2)).name = f"{js_text(name)}.pedalBody{js_text(tag)}"
        K.box(piv, chrome, sx * 0.056, 0, 0, 0.086, 0.008, 0.072).name = f"{js_text(name)}.pedalCage{js_text(tag)}"
    markSubtreeNoBake(crankGroup)

    # Upper & lower roller-chain runs from chainring (-X = -0.044) to rear cog.
    K.rod(body, steel, [-0.044, bbY + 0.082, bbZ], [-0.040, wheelR + 0.032, rearZ], 0.0045,
        6).name = f"{js_text(name)}.chainUpper"
    K.rod(body, steel, [-0.044, bbY - 0.082, bbZ], [-0.040, wheelR - 0.032, rearZ], 0.0045,
        6).name = f"{js_text(name)}.chainLower"

    # ── Articulated Steering Assembly (Pivoted Exactly on Head-Tube Axis!) ───
    steerRoot = K.anchor(body, f"{js_text(name)}.steerAxis", 0, headTopY, headTopZ)
    steerRoot.rotation.x = headAngle  # local +Y aligns straight up along the head-tube axis!
    forkGroup = K.dynamic(steerRoot, f"{js_text(name)}.forkGroup", 0, 0, 0)

    # Convert a world-local (x, y, z) point into forkGroup's tilted coordinates at steer = 0.
    def toFork(x, y, z):
        dy = y - headTopY
        dz = z - headTopZ
        c = cos(-headAngle)
        s = sin(-headAngle)
        return [x, dy * c - dz * s, dy * s + dz * c]

    # Crown, twin curved fork blades, front dropouts.
    fCrown = toFork(0, headBotY - 0.008, headBotZ + 0.004)
    K.roundedBox(forkGroup, enamel, fCrown[0], fCrown[1], fCrown[2], 0.088, 0.024, 0.032, Obj(radius=0.005,
        segments=2)).name = f"{js_text(name)}.forkCrown"
    for sx in [-1, 1]:
        p0 = toFork(sx * 0.036, headBotY - 0.010, headBotZ + 0.004)
        p1 = toFork(sx * 0.044, 0.495, 0.460)
        p2 = toFork(sx * 0.050, wheelR, frontZ)
        sweep(K, forkGroup, enamel, curve([p0, p1, p2], 12), Obj(w=0.015, t=0.022, corner=0.85,
            segments=10)).name = f"{js_text(name)}.forkBlade"

    # Front wheel mounted inside forkGroup so it steers with fork AND rolls via setRoll!
    fAxle = toFork(0, wheelR, frontZ)
    frontWheelFrame = K.anchor(forkGroup, f"{js_text(name)}.frontWheelFrame", fAxle[0], fAxle[1], fAxle[2])
    frontWheelFrame.rotation.x = -headAngle  # un-tilt back to upright YZ plane
    frontWheel = K.dynamic(frontWheelFrame, f"{js_text(name)}.frontWheel", 0, 0, 0)
    buildSpokedWheel(frontWheel, "front")

    # Front curved fender & stays mounted on frontWheelFrame (steers with fork, does NOT roll!).
    addWheelFender(K, frontWheelFrame, enamel, Obj(cy=0, cz=0, radius=0.356, halfWidth=0.028, thickness=0.004,
        a0=0.14 * pi, a1=1.04 * pi, segs=22, name=f"{js_text(name)}.frontFender"))
    for sx in [-1, 1]:
        K.rod(frontWheelFrame, chrome, [sx * 0.050, 0, 0], [sx * 0.026, -0.02, -0.354], 0.0025,
            6).name = f"{js_text(name)}.frontFenderStay"

    # Vintage bullet headlamp on fork crown.
    lampPos = toFork(0, headBotY + 0.045, headBotZ + 0.068)
    lampGroup = K.anchor(forkGroup, f"{js_text(name)}.headlamp", lampPos[0], lampPos[1], lampPos[2])
    lampGroup.rotation.x = -headAngle
    lampBody = K.lathe(lampGroup, chrome, [[0, -0.042], [0.022, -0.032], [0.032, 0.0], [0.034, 0.030], [0, 0.030]], 0,
        0, 0, 16)
    lampBody.rotation.x = pi / 2
    lampBody.name = f"{js_text(name)}.lampBody"
    lampGlass = K.cyl(lampGroup, lampLens, 0, 0, 0.032, 0.029, 0.008, 16)
    lampGlass.rotation.x = pi / 2
    lampGlass.name = f"{js_text(name)}.lampLens"
    K.rod(forkGroup, chrome, toFork(0, headBotY + 0.006, headBotZ + 0.010), lampPos, 0.005,
        8).name = f"{js_text(name)}.lampBracket"

    # Quill stem & sweeping North-Road upright city handlebars + rubber grips + brake levers + brass bell.
    stemTop = toFork(0, 0.995, 0.312)
    stemClamp = toFork(0, 0.995, 0.355)
    K.rod(forkGroup, chrome, toFork(0, headTopY - 0.01, headTopZ), stemTop, 0.011,
        10).name = f"{js_text(name)}.stemQuill"
    K.rod(forkGroup, chrome, stemTop, stemClamp, 0.011, 10).name = f"{js_text(name)}.stemNeck"

    # Swept-back handlebars: ergonomic city width 0.60 m, grips at (±0.285, 0.995, 0.215).
    barPts = [toFork(-0.292, 0.992, 0.165), toFork(-0.278, 0.996, 0.258), toFork(-0.215, 0.998, 0.348), toFork(-0.085,
        0.995, 0.362), stemClamp, toFork(0.085, 0.995, 0.362), toFork(0.215, 0.998, 0.348), toFork(0.278, 0.996, 0.258),
        toFork(0.292, 0.992, 0.165)]
    sweep(K, forkGroup, chrome, curve(barPts, 32), Obj(r=0.0115, segments=12)).name = f"{js_text(name)}.handlebar"

    # Ribbed dark rubber grips + chrome brake levers on both ends.
    gripLPos = toFork(0.286, 0.994, 0.210)
    gripRPos = toFork(-0.286, 0.994, 0.210)
    grips = []
    for sx, tag in [[1, "L"], [-1, "R"]]:
        gStart = toFork(sx * 0.282, 0.996, 0.264)
        gEnd = toFork(sx * 0.293, 0.992, 0.158)
        K.rod(forkGroup, rubber, gStart, gEnd, 0.0155, 12).name = f"{js_text(name)}.grip{js_text(tag)}"
        grips.append(handlebarGrip(forkGroup, tag, gStart, gEnd, [sx, 0, 0], 0.0155))
        # Chrome handlebar brake-lever clamp bracket + pivoted brake lever just forward of grip (0 mm gap!).
        clampPos = toFork(sx * 0.268, 0.996, 0.292)
        pivotPos = toFork(sx * 0.262, 0.980, 0.292)
        K.cyl(forkGroup, chrome, clampPos[0], clampPos[1], clampPos[2], 0.0155, 0.016,
            10).name = f"{js_text(name)}.brakeClamp{js_text(tag)}"
        K.rod(forkGroup, chrome, clampPos, pivotPos, 0.007, 8).name = f"{js_text(name)}.brakeBracket{js_text(tag)}"
        K.rod(forkGroup, chrome, pivotPos, toFork(sx * 0.275, 0.962, 0.212), 0.0045,
            8).name = f"{js_text(name)}.brakeLever{js_text(tag)}"
    # Small polished brass bell on right-inner handlebar curve.
    bellPos = toFork(-0.145, 1.018, 0.354)
    K.egg(forkGroup, brass, bellPos[0], bellPos[1], bellPos[2], 0.022, 0.016, 0.022, 12).name = f"{js_text(name)}.bell"
    markSubtreeNoBake(forkGroup)

    # ── Named Anchors & Contract Interaction Frames ──────────────────────────
    seatAnchor = K.anchor(body, f"{js_text(name)}.seat", 0, seatTopY, saddleZ)
    handleLAnchor = gripAnchor(K, forkGroup, f"{js_text(name)}.handleL", gripLPos[0], gripLPos[1], gripLPos[2],
        "handle_grip")
    handleRAnchor = gripAnchor(K, forkGroup, f"{js_text(name)}.handleR", gripRPos[0], gripRPos[1], gripRPos[2],
        "handle_grip")
    pedalLAnchor = K.anchor(pedalPivotL, f"{js_text(name)}.pedalL", 0.056, 0.011, 0)
    pedalRAnchor = K.anchor(pedalPivotR, f"{js_text(name)}.pedalR", -0.056, 0.011, 0)
    markSubtreeNoBake(sprung)

    # Pure mechanical setters (stateless, bit-exact under any call order).
    lastSteer = 0
    lastPitch = 0
    lastRoll = 0
    def updateFrontWheelFrame():
        wb = frontZ - rearZ
        a = headAngle + lastPitch
        # Exact vertical drop from fork dive (wb*sin(p)) AND steered-fork lateral lean drop (fAxle[2]*sin(steer)*sin(roll))!
        diveLift = wb * math.sin(lastPitch)
        steerLeanLift = -fAxle[2] * math.sin(lastSteer) * math.sin(lastRoll) / max(0.5, math.cos(lastRoll))
        liftY = diveLift + steerLeanLift
        frontWheelFrame.position.set(fAxle[0], fAxle[1] + liftY * math.cos(a), fAxle[2] - liftY * math.sin(a))
        frontWheelFrame.rotation.x = -headAngle - lastPitch
    def setSteer(rad, *_):
        nonlocal lastSteer
        assertFinite(rad, "rad", "bicycle.setSteer")
        lastSteer = clamp(rad, -0.78, 0.78)
        forkGroup.rotation.y = lastSteer
        updateFrontWheelFrame()
    def setRoll(rad, crankRad=undefined, *_):
        assertFinite(rad, "rad", "bicycle.setRoll")
        frontWheel.rotation.x = rad
        rearWheel.rotation.x = rad
        crankAngle = crankRad if crankRad is not undefined else rad * 0.45
        crankGroup.rotation.x = crankAngle
        pedalPivotL.rotation.x = -crankAngle
        pedalPivotR.rotation.x = -crankAngle
    def setKickstand(u, *_):
        assertFinite(u, "u", "bicycle.setKickstand")
        t = clamp(u, 0, 1)
        # 1 = deployed flush at y=0, 0 = folded cleanly rearward under chainstays (+X rotation swings -Y legs to -Z)!
        standPivot.rotation.x = (1 - t) * 1.48
    def setSuspension(pitch=undefined, roll=undefined, _heave=undefined, *_):
        nonlocal lastPitch, lastRoll
        if pitch is undefined:
            pitch = 0
        if roll is undefined:
            roll = 0
        if _heave is undefined:
            _heave = 0
        assertFinite(pitch, "pitch", "bicycle.setSuspension")
        lastPitch = clamp(pitch, -0.10, 0.10)
        lastRoll = clamp(roll, -0.52, 0.52)
        sprung.rotation.x = lastPitch
        updateFrontWheelFrame()
        g.position.y = tireTubeR * (1 - math.cos(lastRoll))
    setKickstand(default(o.kickstand, 1))
    if o.steer is not undefined:
        setSteer(o.steer)
    if o.roll is not undefined:
        setRoll(o.roll)

    # Physical tagging & contract anchors.
    solids = [solidSpan("frame", -0.10, 0.10, 0, 0.94, -0.88, 0.88), solidBox("handlebars", 0, 0.995, 0.28, 0.62, 0.06,
        0.24)]
    tagFurniture(g, merge(Obj(id=name, kind="bicycle", solids=solids, grounded=True), bodySpec(g,
        VEHICLE_VARIANTS["streetlamp.bicycle"])))
    tagAnchors(g, Obj(seat=Obj(node=body, at=[0, seatTopY, saddleZ], y=[0, 1, 0], z=[0, 0, 1], height=seatTopY,
        width=0.168, depth=0.258, sitters=1, legless=False, pitch=0.0, backPitch=0.0, backHeight=None, armHeight=None),
        grips=grips, rest=[Obj(node=pedalPivotL, at=[0.056, 0.011, 0], y=[0, 1, 0], z=[0, 0, 1], kind="foot",
        width=0.082, depth=0.068, name="pedalL"), Obj(node=pedalPivotR, at=[-0.056, 0.011, 0], y=[0, 1, 0], z=[0, 0, 1],
        kind="foot", width=0.082, depth=0.068, name="pedalR")]))

    return expose(g, Obj(setSteer=setSteer, setRoll=setRoll, setKickstand=setKickstand, setSuspension=setSuspension),
        Obj(seat=seatAnchor, handleL=handleLAnchor, handleR=handleRAnchor, pedalL=pedalLAnchor, pedalR=pedalRAnchor,
        wheelFront=frontWheel, wheelRear=rearWheel, sprung=sprung), Obj(era=[1885, None], wheelbase=frontZ - rearZ,
        wheelRadius=wheelR, seatY=seatTopY))

# ═════════════════════════════════════════════════════════════════════════════
# 2. HANDCART (era: 1600 .. present)
# ═════════════════════════════════════════════════════════════════════════════
def createHandcart(K=undefined, parent=undefined, opts=undefined, *_):
    """Classic wooden & wrought-iron street vendor / porter handcart: slatted oak cargo bed
    (`tagSurface` id `<name>.bed`), slatted side & front stake rails with iron corner straps,
    two 12-spoke iron-rimmed wooden wheels, tapered wooden push/pull shafts with turned grips,
    and braced rear drop-legs grounded flush at y = 0.000 m.
    """
    if opts is undefined:
        opts = Obj()
    o = assertOpts(opts, "createHandcart")
    assertHexOptional(o.woodColor, "woodColor", "createHandcart")
    name = uid("Handcart", o.name)
    g = seat(K.anchor(parent, name), o)

    wood = makeWoodPlankMaterial(K, o.woodColor or "#8A633F", "vehicle.handcart.wood", Obj(roughness=0.72, planks=6,
        seed=31))
    darkWood = makeWoodPlankMaterial(K, "#62442A", "vehicle.handcart.darkWood", Obj(roughness=0.74, planks=4, seed=37))
    iron = K.m.castIron
    steel = K.m.steel

    # Dimensions (front +Z cargo nose, rear -Z push/pull shafts, grounded flush at y = 0.000 m).
    wheelR = 0.330
    tireThick = 0.012
    felloeThick = 0.030
    wheelX = 0.435
    axleZ = 0.160
    bedW = 0.740
    bedZ0 = -0.460
    bedZ1 = 0.740
    bedLen = bedZ1 - bedZ0  # 1.20 m
    bedMidZ = (bedZ0 + bedZ1) * 0.5
    bedTopY = 0.520
    railTopY = 0.830

    # ── Undercarriage Axle (Static on g) & Tilting Cart Body Pivoted About Axle (D11: 0 mm wheel sink!)
    axle = K.cyl(g, iron, 0, wheelR, axleZ, 0.019, wheelX * 2 + 0.10, 14)
    axle.rotation.z = pi / 2
    axle.name = f"{js_text(name)}.axle"
    sprung = K.dynamic(g, f"{js_text(name)}.sprung", 0, wheelR, axleZ)
    body = K.anchor(sprung, f"{js_text(name)}.body", 0, -wheelR, -axleZ)
    for sx in [-1, 1]:
        K.box(body, darkWood, sx * 0.315, 0.405, axleZ, 0.068, 0.125, 0.130).name = f"{js_text(name)}.axleBlock"
        # Iron U-strap binding axle to bolster.
        K.box(body, iron, sx * 0.315, wheelR, axleZ, 0.082, 0.044, 0.054).name = f"{js_text(name)}.axleClamp"

    # ── Slatted Oak Cargo Bed & Frame Rails ──────────────────────────────────
    frameYBot = 0.450
    frameH = 0.048
    # Two longitudinal side sills extending smoothly back into push/pull shafts!
    for sx in [-1, 1]:
        K.roundedBox(body, darkWood, sx * (bedW / 2 - 0.026), frameYBot + frameH / 2, bedMidZ, 0.052, frameH, bedLen,
            Obj(radius=0.005, segments=2)).name = f"{js_text(name)}.sill"
    # 4 crossbearers supporting the deck planks.
    for cz in [bedZ0 + 0.04, -0.10, 0.30, bedZ1 - 0.04]:
        K.box(body, darkWood, 0, frameYBot + frameH / 2, cz, bedW - 0.08, frameH - 0.006,
            0.048).name = f"{js_text(name)}.crossBearer"
    # 7 individual slatted oak floorboards (top flush at bedTopY = 0.520 m!).
    slatCount = 7
    slatGap = 0.006
    slatW = (bedW - slatGap * (slatCount + 1)) / slatCount
    slatH = bedTopY - (frameYBot + frameH)  # 0.022 m
    for i in range(slatCount):
        sx = -bedW / 2 + slatGap + slatW / 2 + i * (slatW + slatGap)
        K.roundedBox(body, wood, sx, bedTopY - slatH / 2, bedMidZ, slatW, slatH, bedLen - 0.012, Obj(radius=0.003,
            segments=2)).name = f"{js_text(name)}.bedSlat"

    # ── Slatted Side Rails, Front Headboard & Wrought-Iron Corner Straps ─────
    postZs = [bedZ0 + 0.032, -0.06, 0.34, bedZ1 - 0.032]
    for sx in [-1, 1]:
        px = sx * (bedW / 2 - 0.020)
        for pz in postZs:
            K.roundedBox(body, darkWood, px, (bedTopY + railTopY) * 0.5, pz, 0.036, railTopY - bedTopY, 0.038,
                Obj(radius=0.004, segments=2)).name = f"{js_text(name)}.sidePost"
        # Two horizontal side slats + top cap rail.
        for ry, rh in [[0.605, 0.068], [0.710, 0.068], [railTopY - 0.016, 0.032]]:
            K.roundedBox(body, wood, px, ry, bedMidZ, 0.022, rh, bedLen - 0.01, Obj(radius=0.003,
                segments=2)).name = f"{js_text(name)}.sideRail"
        # Wrought-iron corner strap brackets at front & rear corners.
        for cz in [bedZ0 + 0.018, bedZ1 - 0.018]:
            K.box(body, iron, sx * (bedW / 2 - 0.006), 0.780, cz, 0.010, 0.052,
                0.056).name = f"{js_text(name)}.cornerStrap"
            K.box(body, iron, sx * (bedW / 2 - 0.006), 0.480, cz, 0.010, 0.052,
                0.056).name = f"{js_text(name)}.cornerStrapLow"
    # Front slatted headboard (+Z) & low rear retaining lip (-Z).
    for ry, rh in [[0.605, 0.068], [0.710, 0.068], [railTopY - 0.016, 0.032]]:
        K.roundedBox(body, wood, 0, ry, bedZ1 - 0.018, bedW - 0.02, rh, 0.024, Obj(radius=0.003,
            segments=2)).name = f"{js_text(name)}.frontBoard"
    K.roundedBox(body, wood, 0, bedTopY + 0.035, bedZ0 + 0.018, bedW - 0.04, 0.070, 0.022, Obj(radius=0.003,
        segments=2)).name = f"{js_text(name)}.rearLip"

    # ── Rear Braced Wooden Drop-Legs (Seated Flush at y = 0.000 m!) ──────────
    legX = 0.325
    legZ = bedZ0 + 0.065
    for sx in [-1, 1]:
        K.boxOn(body, darkWood, sx * legX, 0.014, legZ, 0.044, frameYBot - 0.010,
            0.044).name = f"{js_text(name)}.dropLeg"
        K.boxOn(body, iron, sx * legX, 0.0, legZ, 0.048, 0.018, 0.048).name = f"{js_text(name)}.dropLegShoe"
        # Diagonal timber knee-brace forward toward axle.
        K.rod(body, darkWood, [sx * legX, 0.16, legZ + 0.01], [sx * legX, frameYBot + 0.01, legZ + 0.25], 0.016,
            8).name = f"{js_text(name)}.legBrace"
    K.box(body, darkWood, 0, 0.165, legZ, legX * 2 - 0.02, 0.036, 0.034).name = f"{js_text(name)}.legCrossBar"

    # ── Tapered Push/Pull Wooden Shafts with Turned Ergonomic Grips ──────────
    # Shafts sweep smoothly rearward & upward from sills (z=-0.46, y=0.47) to grip height y=0.82 at z=-1.04!
    handleY = 0.820
    handleZ = -0.980
    handleHalfX = 0.295
    for sx in [-1, 1]:
        shaftPts = curve([[sx * (bedW / 2 - 0.026), frameYBot + frameH / 2, bedZ0 + 0.04], [sx * 0.340, 0.560, -0.640],
            [sx * 0.312, 0.745, -0.840], [sx * handleHalfX, handleY, -0.930], [sx * handleHalfX, handleY, -1.070]], 18)
        sweep(K, body, darkWood, shaftPts, Obj(w=[0.044, 0.038, 0.034, 0.032, 0.030], t=[0.046, 0.040, 0.034, 0.032,
            0.030], corner=0.75, segments=12, cap=0.010)).name = f"{js_text(name)}.shaft{"L" if sx > 0 else "R"}"
        # Iron ferrule collar ahead of grip.
        ferrule = K.cyl(body, iron, sx * handleHalfX, handleY, -0.918, 0.019, 0.024, 12)
        ferrule.rotation.x = pi / 2
        ferrule.name = f"{js_text(name)}.shaftFerrule"
    # Cross-brace tying the two shafts firmly together behind the cart.
    K.rod(body, darkWood, [-0.326, 0.655, -0.745], [0.326, 0.655, -0.745], 0.015,
        10).name = f"{js_text(name)}.shaftCrossBar"
    markSubtreeNoBake(sprung)

    # ── Two 12-Spoke Iron-Rimmed Wooden Artillery Wheels (Flush at y = 0.000 m!)
    def buildCartWheel(sx, tag):
        wg = K.dynamic(g, f"{js_text(name)}.wheel{js_text(tag)}", sx * wheelX, wheelR, axleZ)
        rimW = 0.042
        # Outer wrought-iron tire band (exact outer radius = wheelR = 0.330 m -> minY = 0.000 m!).
        addXAlignedLathe(K, wg, iron, [[wheelR - tireThick, -rimW / 2], [wheelR, -rimW / 2], [wheelR, rimW / 2],
            [wheelR - tireThick, rimW / 2], [wheelR - tireThick, -rimW / 2]],
            f"{js_text(name)}.wheelTire{js_text(tag)}", 36)
        # Wooden felloe ring inside iron tire.
        addXAlignedLathe(K, wg, wood, [[wheelR - tireThick - felloeThick, -rimW * 0.46], [wheelR - tireThick + 0.001,
            -rimW * 0.46], [wheelR - tireThick + 0.001, rimW * 0.46], [wheelR - tireThick - felloeThick, rimW * 0.46],
            [wheelR - tireThick - felloeThick, -rimW * 0.46]], f"{js_text(name)}.wheelFelloe{js_text(tag)}", 36)
        # Turned wooden nave/hub with iron bands & linchpin cap.
        addXAlignedLathe(K, wg, darkWood, [[0, -0.068], [0.036, -0.068], [0.056, -0.038], [0.064, 0], [0.056, 0.038],
            [0.036, 0.068], [0, 0.068]], f"{js_text(name)}.wheelHub{js_text(tag)}", 20)
        for hx in [-0.054, 0.054]:
            addXAlignedLathe(K, wg, iron, [[0.034, hx - 0.010], [0.046, hx - 0.010], [0.046, hx + 0.010], [0.034,
                hx + 0.010], [0.034, hx - 0.010]], f"{js_text(name)}.hubBand{js_text(tag)}", 16)
        K.cyl(wg, steel, sx * 0.072, 0, 0, 0.016, 0.020, 10).rotation.z = pi / 2
        # 12 turned wooden spokes radiating from hub to felloe.
        spokeCount = 12
        for i in range(spokeCount):
            a = div(i, spokeCount) * tau
            r0 = 0.055
            r1 = wheelR - tireThick - felloeThick + 0.006
            K.rod(wg, wood, [0, r0 * sin(a), r0 * cos(a)], [0, r1 * sin(a), r1 * cos(a)], 0.0115,
                8).name = f"{js_text(name)}.wheelSpoke{js_text(tag)}"
        markSubtreeNoBake(wg)
        return wg

    wheelL = buildCartWheel(1, "L")
    wheelRNode = buildCartWheel(-1, "R")

    # ── Pure API, Surface Tag & Anchors ──────────────────────────────────────
    def setRoll(rad, *_):
        assertFinite(rad, "rad", "handcart.setRoll")
        wheelL.rotation.x = rad
        wheelRNode.rotation.x = rad
    def setSuspension(pitch=undefined, _roll=undefined, _heave=undefined, *_):
        if pitch is undefined:
            pitch = 0
        if _roll is undefined:
            _roll = 0
        if _heave is undefined:
            _heave = 0
        assertFinite(pitch, "pitch", "handcart.setSuspension")
        # D11: Rotate cart body cleanly about the wheel axle (0, 0.330, 0.160) so wheels have 0.00 mm sink!
        sprung.rotation.x = clamp(pitch, -0.35, 0.35)
    if o.roll is not undefined:
        setRoll(o.roll)

    bedSurface = tagSurface(g, Obj(id=f"{js_text(name)}.bed", type="bench", topY=bedTopY,
        rect=Obj(minX=-bedW / 2 + 0.04, maxX=bedW / 2 - 0.04, minZ=bedZ0 + 0.04, maxZ=bedZ1 - 0.04),
        edges=Obj(minX="bounded", maxX="bounded", minZ="free", maxZ="bounded")))

    handleLAnchor = gripAnchor(K, body, f"{js_text(name)}.handleL", handleHalfX, handleY, handleZ, "handle_grip")
    handleRAnchor = gripAnchor(K, body, f"{js_text(name)}.handleR", -handleHalfX, handleY, handleZ, "handle_grip")
    cargoAnchor = K.anchor(body, f"{js_text(name)}.cargo", 0, bedTopY, bedMidZ)

    solids = [solidSpan("cargoBed", -bedW / 2, bedW / 2, frameYBot, railTopY, bedZ0, bedZ1), solidSpan("wheelL",
        wheelX - 0.06, wheelX + 0.06, 0, wheelR * 2, axleZ - wheelR, axleZ + wheelR), solidSpan("wheelR",
        -wheelX - 0.06, -wheelX + 0.06, 0, wheelR * 2, axleZ - wheelR, axleZ + wheelR), solidBox("dropLegL", legX,
        frameYBot / 2, legZ, 0.06, frameYBot, 0.06), solidBox("dropLegR", -legX, frameYBot / 2, legZ, 0.06, frameYBot,
        0.06)]
    tagFurniture(g, merge(Obj(id=name, kind="handcart", solids=solids, grounded=True), bodySpec(g,
        VEHICLE_VARIANTS["streetlamp.handcart"])))
    tagAnchors(g, Obj(grips=[barGrip(body, "handleL", [handleHalfX, handleY, -1], [0, 0, 1], [1, 0.25, 0], 0.016, 0.14),
        barGrip(body, "handleR", [-handleHalfX, handleY, -1], [0, 0, 1], [-1, 0.25, 0], 0.016, 0.14)],
        rest=[Obj(node=body, at=[0, bedTopY, bedMidZ], y=[0, 1, 0], z=[0, 0, -1], kind="hand", width=bedW - 0.08,
        depth=bedLen - 0.08, name="bed")]))

    return expose(g, Obj(setRoll=setRoll, setSuspension=setSuspension), Obj(handleL=handleLAnchor,
        handleR=handleRAnchor, cargo=cargoAnchor, wheelL=wheelL, wheelR=wheelRNode, sprung=sprung), Obj(era=[1600,
        None], bedTopY=bedTopY, wheelRadius=wheelR, axleY=wheelR, axleZ=axleZ, surfaceId=bedSurface.id))

# ═════════════════════════════════════════════════════════════════════════════
# 3. TRAM CAR (era: 1890 .. present)
# ═════════════════════════════════════════════════════════════════════════════
def createTramCar(K=undefined, parent=undefined, opts=undefined, *_):
    """Vintage European timber-and-steel heritage streetcar / tram
    section: crimson & cream enamel waist panels with gold coachlines, recessed glazed saloon
    windows with visible varnished wooden interior benches & hanging leather hand-straps,
    cambered main roof with glazed clerestory monitor, articulated diamond steel pantograph /
    bow collector (`setPantograph(0..1)`), polished brass headlamp, open vestibule entrance
    step & brass grab rails, and steel bogie with 4 flanged wheels flush at y = 0.000 m (`setRoll(rad)`).
    """
    if opts is undefined:
        opts = Obj()
    o = assertOpts(opts, "createTramCar")
    assertHexOptional(o.color, "color", "createTramCar")
    assertHexOptional(o.accentColor, "accentColor", "createTramCar")
    name = uid("TramCar", o.name)
    g = seat(K.anchor(parent, name), o)

    crimson = makeEnamelMaterial(K, o.color if truthy(o.color) else "#8D2420", "vehicle.tram.crimson",
        Obj(roughness=0.34, metalness=0.22, seed=47))
    cream = makeEnamelMaterial(K, o.accentColor or "#DDD1B8", "vehicle.tram.cream", Obj(roughness=0.38, metalness=0.12,
        seed=53))
    roofMat = makeEnamelMaterial(K, "#383B3E", "vehicle.tram.roof", Obj(roughness=0.62, metalness=0.18, seed=61))
    teak = makeWoodPlankMaterial(K, "#7B4C2B", "vehicle.tram.teak", Obj(roughness=0.52, planks=8, seed=67))
    floorWood = makeWoodPlankMaterial(K, "#5A3B24", "vehicle.tram.floor", Obj(roughness=0.68, planks=10, seed=71))
    leather = makeUpholsteryMaterial(K, "#4B2E1E", "vehicle.tram.leather", Obj(roughness=0.64, weave=False, seed=73))
    destSignMat = makeDestinationSignMaterial(K, o.destination or "T1 · OLD TOWN", "vehicle.tram.destSign")
    iron = K.m.castIron
    steel = K.m.steel
    brass = K.m.brass
    porcelain = K.m.porcelain
    glass = K.m.clearGlass
    lampGlow = K.m.gasGlow

    # Core dimensions (1:1 m, front +Z, standard 1.435 m track gauge, tread flush at y = 0.000 m, D12 & A4!).
    bodyW = 2.120
    halfW = bodyW / 2  # 1.060 m
    saloonHalfL = 2.040  # saloon z in [-2.04, +2.04]
    vestHalfL = 2.980  # vestibule ends at z = +/-2.98 m (total length ~6.22 m with bumpers)
    wheelR = 0.340  # real tread radius resting at y = 0.000 m (axle y = wheelR = 0.340!)
    flangeR = 0.356  # 16 mm streetcar flange in rail groove (|x| in [0.690, 0.714])
    gaugeHalf = 0.7175  # 1.435 m standard rail gauge face
    bogieZ = 1.560
    floorY = 0.680
    sillY = 1.480
    lintelY = 2.420
    eaveY = 2.740
    clerestoryBotY = 2.860
    clerestoryTopY = 3.160
    stepY = 0.360

    # ── Unsprung Steel Bogie Frame & 4 Flanged Steel Wheels (Tread Flush at y = 0.000 m!)
    # Sprung car body pivots around (0, wheelR, 0) so wheels never lift or sink (D10!).
    sprung = K.dynamic(g, f"{js_text(name)}.sprung", 0, wheelR, 0)
    body = K.anchor(sprung, f"{js_text(name)}.body", 0, -wheelR, 0)

    for sx in [-1, 1]:
        K.box(body, iron, sx * 0.82, 0.56, 0, 0.09, 0.14, 4.18).name = f"{js_text(name)}.chassisBeam"
        # Sculpted cast-steel Brill-style bogie truck sideframes: top chord, equalizer bar, pedestal jaws, axlebox lids & spring packs!
        K.box(g, iron, sx * 0.85, 0.455, 0, 0.068, 0.065, 3.68).name = f"{js_text(name)}.bogieTopBar"
        K.box(g, iron, sx * 0.85, 0.275, 0, 0.056, 0.050, 2.74).name = f"{js_text(name)}.bogieLowerBar"
        for tz in [-0.95, 0, 0.95]:
            K.box(g, iron, sx * 0.85, 0.365, tz, 0.056, 0.19, 0.08).name = f"{js_text(name)}.bogieWeb"
        for sz in [-bogieZ, bogieZ]:
            # Pedestal jaws straddling each cast axlebox with bolted brass/iron journal lid!
            for dz in [-0.145, 0.145]:
                K.box(g, iron, sx * 0.85, wheelR + 0.02, sz + dz, 0.072, 0.25,
                    0.055).name = f"{js_text(name)}.pedestalJaw"
            K.roundedBox(g, iron, sx * 0.875, wheelR, sz, 0.115, 0.175, 0.21, Obj(radius=0.012,
                segments=2)).name = f"{js_text(name)}.axleBox"
            K.roundedBox(g, brass, sx * 0.935, wheelR, sz, 0.026, 0.12, 0.14, Obj(radius=0.005,
                segments=2)).name = f"{js_text(name)}.axleBoxLid"
            # Laminated elliptical leaf spring pack + central buckle band bridging unsprung bogie to sprung chassis!
            for li in range(4):
                sLen = 0.68 - li * 0.11
                K.roundedBox(body, steel, sx * 0.85, 0.485 + li * 0.019, sz, 0.072, 0.018, sLen, Obj(radius=0.003,
                    segments=2)).name = f"{js_text(name)}.leafSpringPlate"
            K.box(body, iron, sx * 0.85, 0.515, sz, 0.088, 0.092, 0.09).name = f"{js_text(name)}.leafSpringBuckle"
            # Curved cast-iron track brake shoe pressing inboard of each wheel tread + vertical hanger rod!
            brakeZ = sz - (wheelR + 0.024) if sz > 0 else sz + (wheelR + 0.024)
            K.roundedBox(g, iron, sx * (gaugeHalf + 0.034), wheelR - 0.02, brakeZ, 0.058, 0.20, 0.044, Obj(radius=0.006,
                segments=2)).name = f"{js_text(name)}.brakeShoe"
            K.rod(g, iron, [sx * (gaugeHalf + 0.034), wheelR + 0.06, brakeZ], [sx * 0.82, 0.46, brakeZ], 0.014,
                8).name = f"{js_text(name)}.brakeHanger"
        # Stacked helical coil spring clusters mid-bogie seated solidly onto spring-plank seats welded to bogieLowerBar (0 mm air gap!).
        for cz in [-0.56, 0.56]:
            K.roundedBox(g, iron, sx * 0.85, 0.308, cz, 0.112, 0.036, 0.124, Obj(radius=0.005,
                segments=2)).name = f"{js_text(name)}.coilSpringSeatLow"
            K.roundedBox(body, iron, sx * 0.85, 0.494, cz, 0.112, 0.032, 0.124, Obj(radius=0.005,
                segments=2)).name = f"{js_text(name)}.coilSpringSeatTop"
            K.cyl(body, iron, sx * 0.85, 0.410, cz, 0.036, 0.228, 10).name = f"{js_text(name)}.coilSpringCore"
            for ci in range(6):
                cy = 0.332 + ci * 0.0295
                coil = K.ring(body, steel, sx * 0.85, cy, cz, 0.044, 0.011, 16, 8)
                coil.rotation.x = pi / 2
                coil.name = f"{js_text(name)}.coilSpringTurn"
    # Cross brake beams tying left & right brake shoes across the truck!
    for sz in [-bogieZ, bogieZ]:
        brakeZ = sz - (wheelR + 0.024) if sz > 0 else sz + (wheelR + 0.024)
        K.box(g, iron, 0, wheelR - 0.02, brakeZ, (gaugeHalf + 0.04) * 2, 0.042,
            0.042).name = f"{js_text(name)}.brakeBeam"
    for cz in [-2.40, -bogieZ, 0, bogieZ, 2.40]:
        cw = 1.36 if abs(cz) > 2.0 else 1.66
        K.box(body, iron, 0, 0.56, cz, cw, 0.11, 0.10).name = f"{js_text(name)}.chassisCross"

    # Two spoked flanged cast-steel wheelsets (dynamic, rolled via setRoll; tread at y=0, flange |x| in [0.690, 0.714]!).
    wheelSets = []
    for idx, sz, *_ in [[i, z, t] for i, (z, t) in enumerate([[-bogieZ, "Rear"], [bogieZ, "Front"]])]:
        ws = K.dynamic(g, f"{js_text(name)}.wheelSet{js_text(idx)}", 0, wheelR, sz)
        axle = K.cyl(ws, steel, 0, 0, 0, 0.048, 1.82, 14)
        axle.rotation.z = pi / 2
        axle.name = f"{js_text(name)}.bogieAxle"
        for sx in [-1, 1]:
            # Hollow flanged outer steel tire/rim ring (r in [0.262, 0.340], flange 0.356) — daylight shines between spokes!
            rimProf = [[0.262, -0.0275], [flangeR, -0.0275], [flangeR, -0.0035], [wheelR, 0.000], [wheelR, 0.068],
                [0.262, 0.068], [0.262, -0.0275]] if sx > 0 else [[0.262, -0.068], [wheelR, -0.068], [wheelR, 0.000],
                [flangeR, 0.0035], [flangeR, 0.0275], [0.262, 0.0275], [0.262, -0.068]]
            wMesh = addXAlignedLathe(K, ws, steel, rimProf, f"{js_text(name)}.bogieWheel", 32)
            wMesh.position.x = sx * gaugeHalf
            # Central cast hub boss around the axle!
            hubProf = [[0.046, -0.018], [0.102, -0.018], [0.102, 0.072], [0.046, 0.072], [0.046,
                -0.018]] if sx > 0 else [[0.046, -0.072], [0.102, -0.072], [0.102, 0.018], [0.046, 0.018], [0.046,
                -0.072]]
            hubMesh = addXAlignedLathe(K, ws, iron, hubProf, f"{js_text(name)}.bogieHub", 20)
            hubMesh.position.x = sx * gaugeHalf
            # 8 sculpted radial cast-steel spokes bridging hub to outer flanged rim!
            spokeX = sx * (gaugeHalf + 0.028)
            for si in range(8):
                a = div(si, 8) * tau
                K.rod(ws, iron, [spokeX, 0.092 * sin(a), 0.092 * cos(a)], [spokeX, 0.272 * sin(a), 0.272 * cos(a)],
                    0.019, 8).name = f"{js_text(name)}.bogieSpoke"
        markSubtreeNoBake(ws)
        wheelSets.append(ws)

    # Front & rear steel bumpers, cowcatcher grilles (C1: solidly bracketed up into deckFloor/chassisBeam!), couplers.
    for sz in [-1, 1]:
        K.roundedBox(body, iron, 0, 0.62, sz * (vestHalfL + 0.08), 1.98, 0.14, 0.12, Obj(radius=0.015,
            segments=2)).name = f"{js_text(name)}.bumper"
        K.box(body, iron, 0, 0.56, sz * (vestHalfL + 0.16), 0.16, 0.08, 0.12).name = f"{js_text(name)}.coupler"
        cz = sz * (vestHalfL - 0.12)
        K.box(body, iron, 0, 0.24, cz, 1.54, 0.035, 0.04).name = f"{js_text(name)}.cowcatcherBar"
        for hx in [-0.66, 0.66]:
            K.rod(body, iron, [hx, 0.24, cz], [hx, 0.66, sz * (vestHalfL - 0.28)], 0.016,
                8).name = f"{js_text(name)}.cowcatcherHanger"
        for i in range(-5, 5 + 1):
            K.rod(body, iron, [i * 0.13, 0.24, cz], [i * 0.13, 0.66, sz * (vestHalfL - 0.28)], 0.012,
                6).name = f"{js_text(name)}.cowcatcherTine"

    # ── Saloon Floor Deck & Notched Vestibule Platforms (Real Side Step-Wells!)
    K.box(body, floorWood, 0, floorY - 0.04, 0, bodyW - 0.04, 0.08, saloonHalfL * 2
        + 0.12).name = f"{js_text(name)}.deckFloor"
    for sz in [-1, 1]:
        vestLen = vestHalfL - saloonHalfL - 0.04
        vestMidZ = sz * (saloonHalfL + vestLen * 0.5)
        K.box(body, floorWood, 0, floorY - 0.04, vestMidZ, bodyW - 0.64, 0.08,
            vestLen).name = f"{js_text(name)}.vestFloor"

    # ── Saloon Side Walls with True Recessed Glazed Window Bays ──────────────
    winW = 0.78
    winH = lintelY - sillY  # 0.94 m
    winCenters = [-1.44, -0.48, 0.48, 1.44]
    wallT = 0.085
    for sx in [-1, 1]:
        wx = sx * (halfW - wallT / 2)
        K.roundedBox(body, crimson, wx, (floorY + sillY) * 0.5, 0, wallT, sillY - floorY, saloonHalfL * 2,
            Obj(radius=0.008, segments=2)).name = f"{js_text(name)}.lowerWall"
        K.box(body, brass, sx * (halfW + 0.004), sillY - 0.02, 0, 0.012, 0.032, saloonHalfL * 2
            + 0.02).name = f"{js_text(name)}.beltTrim"
        K.box(body, cream, sx * (halfW + 0.003), floorY + 0.16, 0, 0.010, 0.055,
            saloonHalfL * 2).name = f"{js_text(name)}.lowerStripe"
        K.roundedBox(body, cream, wx, (lintelY + eaveY) * 0.5, 0, wallT, eaveY - lintelY, saloonHalfL * 2,
            Obj(radius=0.006, segments=2)).name = f"{js_text(name)}.upperFascia"
        K.box(body, crimson, sx * (halfW + 0.004), eaveY - 0.04, 0, 0.014, 0.05,
            vestHalfL * 2).name = f"{js_text(name)}.eaveTrim"

        pillarZs = [-saloonHalfL + 0.06, -0.96, 0, 0.96, saloonHalfL - 0.06]
        for pz in pillarZs:
            K.box(body, cream, wx, (sillY + lintelY) * 0.5, pz, wallT, winH,
                0.16).name = f"{js_text(name)}.windowPillar"
            K.box(body, teak, sx * (halfW - wallT - 0.008), (sillY + lintelY) * 0.5, pz, 0.024, winH,
                0.12).name = f"{js_text(name)}.interiorPillar"

        for wz in winCenters:
            K.box(body, teak, sx * (halfW - 0.055), sillY + 0.015, wz, 0.052, 0.032,
                winW + 0.02).name = f"{js_text(name)}.winSill"
            K.box(body, teak, sx * (halfW - 0.048), lintelY - 0.22, wz, 0.036, 0.026,
                winW).name = f"{js_text(name)}.winTransom"
            pane = K.box(body, glass, sx * (halfW - 0.048), (sillY + lintelY) * 0.5, wz, 0.008, winH - 0.02,
                winW + 0.02)
            pane.name = f"{js_text(name)}.winGlass"
            pane.userData.nxNoOcclude = True
            pane.userData.nxNoShadow = True

    # ── Saloon Bulkheads with Open Central Doorways into Front & Rear Vestibules
    for sz in [-1, 1]:
        bz = sz * saloonHalfL
        for sx in [-1, 1]:
            K.box(body, teak, sx * 0.72, (floorY + eaveY) * 0.5, bz, 0.64, eaveY - floorY,
                0.07).name = f"{js_text(name)}.bulkheadSide"
            bp = K.box(body, glass, sx * 0.72, 1.92, bz, 0.36, 0.72, 0.012)
            bp.name = f"{js_text(name)}.bulkheadGlass"
            bp.userData.nxNoOcclude = True
            bp.userData.nxNoShadow = True
        K.box(body, teak, 0, eaveY - 0.18, bz, 0.84, 0.36, 0.07).name = f"{js_text(name)}.bulkheadHeader"

    # ── Front & Rear Vestibules: Curved Dash, 3-Pane Windscreen, Steps & Brass Grab Rails
    for sz_2 in [-1, 1]:
        def fn(u, v):
            a = lerp(-0.48 * pi, 0.48 * pi, u)
            y = lerp(floorY - 0.04, sillY - 0.02, v)
            x = sin(a) * (halfW - 0.06)
            z = sz_2 * (vestHalfL - 0.24 + cos(a) * 0.24)
            return [x, y, z]
        dash = shell(K, body, crimson, fn, Obj(nu=20, nv=6, thickness=0.055))
        dash.name = f"{js_text(name)}.vestDash"

        dashRimPts = []
        for i in range(14 + 1):
            a = lerp(-0.46 * pi, 0.46 * pi, div(i, 14))
            dashRimPts.append([sin(a) * (halfW - 0.04), sillY - 0.01, sz_2 * (vestHalfL - 0.24 + cos(a) * 0.24)])
        sweep(K, body, brass, dashRimPts, Obj(r=0.016, segments=10)).name = f"{js_text(name)}.dashRail"

        for sx in [-1, 1]:
            K.box(body, cream, sx * 0.94, (sillY + eaveY) * 0.5, sz_2 * (vestHalfL - 0.24), 0.09, eaveY - sillY,
                0.09).name = f"{js_text(name)}.vestCornerPost"
            K.box(body, teak, sx * 0.36, (sillY + lintelY) * 0.5, sz_2 * (vestHalfL - 0.03), 0.055, lintelY - sillY,
                0.055).name = f"{js_text(name)}.windscreenMullion"
        K.box(body, cream, 0, (lintelY + eaveY) * 0.5, sz_2 * (vestHalfL - 0.04), 1.90, eaveY - lintelY,
            0.08).name = f"{js_text(name)}.endHeader"
        # C5: Curved cream arch infill sealing the crescent slit between flat endHeader and cambered mainRoof!
        archPts = []
        for i in range(16 + 1):
            ax = lerp(-0.96, 0.96, div(i, 16))
            ay = eaveY + 0.142 * (1 - (ax / (halfW + 0.05)) ** 2)
            archPts.append([ax, ay])
        archPts.extend([[0.96, eaveY - 0.02], [-0.96, eaveY - 0.02]])
        board(K, body, cream, archPts, sz_2 * (vestHalfL - 0.04), 0.08, [],
            0.002).name = f"{js_text(name)}.endHeaderArch"

        wsGlass = K.box(body, glass, 0, (sillY + lintelY) * 0.5, sz_2 * (vestHalfL - 0.04), 1.62,
            lintelY - sillY - 0.02, 0.010)
        wsGlass.name = f"{js_text(name)}.windscreenGlass"
        wsGlass.userData.nxNoOcclude = True
        wsGlass.userData.nxNoShadow = True

        # Vintage brass-bezeled destination signboard mounted squarely on the cream brow fascia
        # strictly BELOW the curved overhanging roof eave & side eave trim (y in [2.465, 2.665] vs eaveTrim >= 2.675, mainRoof >= 2.714!).
        signY = 2.565
        signW = 0.94
        signH = 0.200
        signD = 0.046
        signZ = sz_2 * (vestHalfL + signD * 0.5)
        K.roundedBox(body, iron, 0, signY, signZ, signW, signH, signD, Obj(radius=0.008,
            segments=2)).name = f"{js_text(name)}.routeBox"
        bezelZ = sz_2 * (vestHalfL + signD + 0.004)
        for sy in [-1, 1]:
            K.box(body, brass, 0, signY + sy * (signH * 0.5 - 0.008), bezelZ, signW + 0.006, 0.016,
                0.012).name = f"{js_text(name)}.routeBezelH"
        for sx in [-1, 1]:
            K.box(body, brass, sx * (signW * 0.5 - 0.008), signY, bezelZ, 0.016, signH - 0.028,
                0.012).name = f"{js_text(name)}.routeBezelV"
        plaqueGeo = T.BoxGeometry(signW - 0.040, signH - 0.036, 0.008)
        K.ensureOutward(plaqueGeo)
        plaque = K.solid(K.mesh(body, plaqueGeo, destSignMat, 0, signY, sz_2 * (vestHalfL + signD + 0.004)))
        if sz_2 < 0:
            plaque.rotation.y = pi
        plaque.name = f"{js_text(name)}.routeFace"

        # Classic polished brass headlamp centered on front & rear dash!
        hl = K.lathe(body, brass, [[0, 0], [0.105, 0], [0.118, 0.045], [0.118, 0.110], [0.098, 0.118], [0, 0.118]], 0,
            1.16, sz_2 * (vestHalfL + 0.02), 20)
        hl.rotation.x = pi / 2 if sz_2 > 0 else -pi / 2
        hl.name = f"{js_text(name)}.headlamp"
        hlLens = K.cyl(body, lampGlow, 0, 1.16, sz_2 * (vestHalfL + 0.135), 0.096, 0.014, 20)
        hlLens.rotation.x = pi / 2
        hlLens.name = f"{js_text(name)}.headlampLens"

        # Driver brass controller column & right-hand brass dash grab/brake rail tucked against curved dash (D2: both hands hold real controls!).
        K.cylOn(body, iron, 0.26 * sz_2, floorY, sz_2 * (vestHalfL - 0.28), 0.085, 0.82,
            14).name = f"{js_text(name)}.controller"
        K.cyl(body, brass, 0.26 * sz_2, floorY + 0.84, sz_2 * (vestHalfL - 0.28), 0.092, 0.04,
            14).name = f"{js_text(name)}.controllerCap"
        K.rod(body, brass, [0.26 * sz_2, floorY + 0.87, sz_2 * (vestHalfL - 0.28)], [0.26 * sz_2 - 0.15 * sz_2,
            floorY + 0.87, sz_2 * (vestHalfL - 0.28)], 0.012, 8).name = f"{js_text(name)}.controllerLever"
        # Symmetrical brass dash grab/handbrake rail on right side (-0.28 * sz) mounted solidly to curved dash sill!
        K.rod(body, brass, [-0.42 * sz_2, floorY + 0.78, sz_2 * (vestHalfL - 0.18)], [-0.14 * sz_2, floorY + 0.78,
            sz_2 * (vestHalfL - 0.18)], 0.014, 10).name = f"{js_text(name)}.dashRail"
        for rx in [-0.40, -0.16]:
            K.rod(body, brass, [rx * sz_2, floorY + 0.78, sz_2 * (vestHalfL - 0.18)], [rx * sz_2, sillY - 0.04,
                sz_2 * (vestHalfL - 0.04)], 0.011, 8).name = f"{js_text(name)}.dashRailPost"
        # Boarding steps & vertical brass entrance grab rails on both sides of vestibule!
        for sx in [-1, 1]:
            stepZ = sz_2 * 2.42
            K.roundedBox(body, iron, sx * (halfW - 0.14), stepY - 0.02, stepZ, 0.30, 0.04, 0.70, Obj(radius=0.006,
                segments=2)).name = f"{js_text(name)}.boardStep"
            K.box(body, teak, sx * (halfW - 0.14), stepY + 0.004, stepZ, 0.24, 0.012,
                0.64).name = f"{js_text(name)}.stepTread"
            # Step-well back riser plate solidly joining boardStep to vestFloor (0 mm gap, clear open step-well!)
            K.box(body, iron, sx * (halfW - 0.29), (stepY + floorY) * 0.5 - 0.02, stepZ, 0.036, floorY - stepY + 0.04,
                0.70).name = f"{js_text(name)}.stepRiser"
            for dz in [-0.33, 0.33]:
                K.box(body, iron, sx * (halfW - 0.22), (stepY + floorY) * 0.5 - 0.01, stepZ + dz, 0.16,
                    floorY - stepY + 0.02, 0.028).name = f"{js_text(name)}.stepHanger"
            # Vertical polished brass entrance grab rail stanchions + mounting brackets (C1: 0 mm gap!).
            K.rod(body, brass, [sx * (halfW - 0.02), floorY - 0.02, sz_2 * 2.09], [sx * (halfW - 0.02), eaveY - 0.16,
                sz_2 * 2.09], 0.016, 10).name = f"{js_text(name)}.grabRail"
            K.rod(body, brass, [sx * (halfW - 0.02), stepY - 0.01, sz_2 * 2.74], [sx * (halfW - 0.02), eaveY - 0.16,
                sz_2 * 2.74], 0.016, 10).name = f"{js_text(name)}.grabRailOuter"
            for gy in [floorY + 0.16, sillY - 0.04, eaveY - 0.20]:
                K.rod(body, brass, [sx * (halfW - 0.02), gy, sz_2 * 2.74], [sx * (halfW - 0.14), gy, sz_2 * 2.74],
                    0.011, 8).name = f"{js_text(name)}.grabBracketOuter"

    # ── Visible Interior: Varnished Slatted Longitudinal Benches & Hanging Hand-Straps
    benchSeatY = floorY + 0.450  # 1.130 m above ground (0.45 m above tram floor!)
    benchLen = 3.72
    benchDepth = 0.42
    seatAnchors = []
    for sx in [-1, 1]:
        bx = sx * (halfW - wallT - benchDepth / 2 - 0.02)
        for s in range(4):
            ox = bx + (s - 1.5) * 0.095
            K.roundedBox(body, teak, ox, benchSeatY - 0.016, 0, 0.078, 0.032, benchLen, Obj(radius=0.005,
                segments=2)).name = f"{js_text(name)}.benchSlat"
        K.roundedBox(body, teak, sx * (halfW - wallT - 0.035), benchSeatY + 0.24, 0, 0.032, 0.36, benchLen,
            Obj(radius=0.005, segments=2)).name = f"{js_text(name)}.benchBack"
        for lz in [-1.55, -0.52, 0.52, 1.55]:
            K.boxOn(body, iron, bx, floorY, lz, benchDepth - 0.06, benchSeatY - floorY - 0.028,
                0.048).name = f"{js_text(name)}.benchLeg"
        # Overhead brass passenger grab pole embedded cleanly into BOTH bulkheads + roof hangers (C1: 0 mm gap!)
        poleX = sx * 0.56
        poleY = 2.48
        K.rod(body, brass, [poleX, poleY, -saloonHalfL - 0.01], [poleX, poleY, saloonHalfL + 0.01], 0.014,
            10).name = f"{js_text(name)}.ceilingPole"
        for hz in [-1.0, 0, 1.0]:
            K.rod(body, brass, [poleX, poleY, hz], [poleX, eaveY + 0.11, hz], 0.010,
                8).name = f"{js_text(name)}.ceilingPoleHanger"
        for k in range(5):
            sz = lerp(-1.44, 1.44, div(k, 4))
            K.box(body, leather, poleX, poleY - 0.125, sz, 0.018, 0.27, 0.026).name = f"{js_text(name)}.strapStem"
            loop = K.ring(body, leather, poleX, poleY - 0.295, sz, 0.052, 0.010, 16, 8)
            loop.rotation.set(0, 0, pi / 2)
            loop.name = f"{js_text(name)}.strapLoop"
        for si, sz in [[-1.16, 0], [0, 1], [1.16, 2]]:
            a = K.anchor(body, f"{js_text(name)}.seat.{"L" if sx > 0 else "R"}{js_text(si)}", bx, benchSeatY, sz)
            a.rotation.y = -pi / 2 if sx > 0 else pi / 2
            seatAnchors.append(a)
    # 3 warm brass dome ceiling lamps down the saloon center, hung by brass stems from clerestoryRoof (C1: 0 mm gap!).
    for lz in [-1.20, 0, 1.20]:
        K.cyl(body, brass, 0, clerestoryTopY + 0.01, lz, 0.016, 0.18, 10).name = f"{js_text(name)}.ceilingLampStem"
        K.cyl(body, brass, 0, clerestoryTopY - 0.08, lz, 0.095, 0.04, 16).name = f"{js_text(name)}.ceilingLampBase"
        K.egg(body, lampGlow, 0, clerestoryTopY - 0.13, lz, 0.075, 0.055, 0.075,
            12).name = f"{js_text(name)}.ceilingLampGlobe"

    # ── Cambered Main Roof + Raised Glazed Clerestory Roof Monitor ───────────
    def fn_2(u, v):
        x = lerp(-halfW - 0.05, halfW + 0.05, u)
        z = lerp(-vestHalfL - 0.06, vestHalfL + 0.06, v)
        arch = 0.14 * (1 - (x / (halfW + 0.05)) ** 2)
        return [x, eaveY + arch, z]
    mainRoof = shell(K, body, roofMat, fn_2, Obj(nu=20, nv=12, thickness=0.052))
    mainRoof.name = f"{js_text(name)}.mainRoof"

    clHalfW = 0.56
    clHalfL = 2.08
    for sx in [-1, 1]:
        K.box(body, cream, sx * (clHalfW - 0.025), (clerestoryBotY + clerestoryTopY) * 0.5, 0, 0.048,
            clerestoryTopY - clerestoryBotY + 0.04, clHalfL * 2).name = f"{js_text(name)}.clerestoryWall"
        for wz in [-1.44, -0.48, 0.48, 1.44]:
            K.box(body, teak, sx * (clHalfW + 0.002), (clerestoryBotY + clerestoryTopY) * 0.5, wz, 0.014, 0.19,
                0.68).name = f"{js_text(name)}.clerestoryFrame"
            K.box(body, roofMat, sx * (clHalfW + 0.006), (clerestoryBotY + clerestoryTopY) * 0.5, wz, 0.010, 0.14,
                0.60).name = f"{js_text(name)}.clerestoryTransom"
    for sz in [-1, 1]:
        K.box(body, cream, 0, (clerestoryBotY + clerestoryTopY) * 0.5, sz * (clHalfL - 0.025), clHalfW * 2,
            clerestoryTopY - clerestoryBotY + 0.04, 0.048).name = f"{js_text(name)}.clerestoryEnd"
    def fn_3(u, v):
        x = lerp(-clHalfW - 0.06, clHalfW + 0.06, u)
        z = lerp(-clHalfL - 0.08, clHalfL + 0.08, v)
        arch = 0.085 * (1 - (x / (clHalfW + 0.06)) ** 2)
        return [x, clerestoryTopY + arch, z]
    clRoof = shell(K, body, roofMat, fn_3, Obj(nu=16, nv=10, thickness=0.044))
    clRoof.name = f"{js_text(name)}.clerestoryRoof"

    # ── Diamond Steel Pantograph / Bow Collector on Ceramic Roof Insulators ──
    pantoBaseY = clerestoryTopY + 0.095
    for sx in [-0.34, 0.34]:
        for sz in [-0.46, 0.46]:
            K.cylOn(body, porcelain, sx, pantoBaseY - 0.03, sz, 0.036, 0.088, 12).name = f"{js_text(name)}.insulator"
    K.boxOn(body, iron, 0, pantoBaseY + 0.055, 0, 0.78, 0.032, 1.02).name = f"{js_text(name)}.pantoBase"

    pantoBaseOriginY = pantoBaseY + 0.085
    pantoPivotZ = 0.10
    armLen = 0.42
    pantoLowerF = K.dynamic(body, f"{js_text(name)}.pantoLowerF", 0, pantoBaseOriginY, pantoPivotZ)
    pantoLowerR = K.dynamic(body, f"{js_text(name)}.pantoLowerR", 0, pantoBaseOriginY, -pantoPivotZ)
    pantoUpper = K.dynamic(body, f"{js_text(name)}.pantoUpper", 0, pantoBaseOriginY + armLen, 0)
    pantoUpperF = K.dynamic(pantoUpper, f"{js_text(name)}.pantoUpperF", 0, 0, pantoPivotZ)
    pantoUpperR = K.dynamic(pantoUpper, f"{js_text(name)}.pantoUpperR", 0, 0, -pantoPivotZ)
    for sx in [-0.28, 0.28]:
        K.rod(pantoLowerF, iron, [sx, 0, 0], [sx, armLen, 0], 0.011, 8).name = f"{js_text(name)}.pantoArmLF"
        K.rod(pantoLowerR, iron, [sx, 0, 0], [sx, armLen, 0], 0.011, 8).name = f"{js_text(name)}.pantoArmLR"
        K.rod(pantoUpperF, iron, [sx, 0, 0], [sx, -armLen, 0], 0.010, 8).name = f"{js_text(name)}.pantoArmUF"
        K.rod(pantoUpperR, iron, [sx, 0, 0], [sx, -armLen, 0], 0.010, 8).name = f"{js_text(name)}.pantoArmUR"
    K.rod(pantoLowerF, iron, [-0.28, armLen, 0], [0.28, armLen, 0], 0.011, 8).name = f"{js_text(name)}.pantoKneeF"
    K.rod(pantoLowerR, iron, [-0.28, armLen, 0], [0.28, armLen, 0], 0.011, 8).name = f"{js_text(name)}.pantoKneeR"
    # Top contact bow shoe & side horns firmly cleat-mounted onto pantoHeadBars (C1: 0 mm gap!).
    K.box(pantoUpper, brass, 0, 0.020, 0, 1.04, 0.024, 0.064).name = f"{js_text(name)}.collectorShoe"
    for sx in [-0.28, 0.28]:
        K.box(pantoUpper, iron, sx, 0.008, 0, 0.026, 0.026, 0.052).name = f"{js_text(name)}.shoeCleat"
    K.rod(pantoUpper, iron, [-0.28, 0, -pantoPivotZ], [-0.28, 0, pantoPivotZ], 0.010,
        8).name = f"{js_text(name)}.pantoHeadBarL"
    K.rod(pantoUpper, iron, [0.28, 0, -pantoPivotZ], [0.28, 0, pantoPivotZ], 0.010,
        8).name = f"{js_text(name)}.pantoHeadBarR"
    for sx in [-1, 1]:
        K.rod(pantoUpper, iron, [sx * 0.52, 0.020, 0], [sx * 0.65, -0.045, 0], 0.011,
            8).name = f"{js_text(name)}.collectorHorn"
    markSubtreeNoBake(sprung)

    # ── Pure Mechanical Setters ──────────────────────────────────────────────
    def setRoll(rad, *_):
        assertFinite(rad, "rad", "tramCar.setRoll")
        for ws in wheelSets:
            ws.rotation.x = rad
    def setPantograph(u, *_):
        assertFinite(u, "u", "tramCar.setPantograph")
        t = clamp(u, 0, 1)
        tilt = lerp(1.18, 0.64, t)  # 0 = folded low, 1 = raised
        pantoLowerF.rotation.x = tilt
        pantoLowerR.rotation.x = -tilt
        pantoUpperF.rotation.x = -tilt
        pantoUpperR.rotation.x = tilt
        pantoUpper.position.y = pantoBaseOriginY + 2 * armLen * cos(tilt)
    def setSuspension(pitch=undefined, roll=undefined, heave=undefined, *_):
        if pitch is undefined:
            pitch = 0
        if roll is undefined:
            roll = 0
        if heave is undefined:
            heave = 0
        assertFinite(pitch, "pitch", "tramCar.setSuspension")
        sprung.rotation.order = "YXZ"
        sprung.rotation.set(clamp(pitch, -0.08, 0.08), 0, clamp(roll, -0.08, 0.08))
        sprung.position.y = wheelR + clamp(heave, -0.04, 0.04)
    setPantograph(default(o.pantograph, 0.72))
    if o.roll is not undefined:
        setRoll(o.roll)

    # ── Anchors & Physical Tagging ───────────────────────────────────────────
    doorAnchor = K.anchor(body, f"{js_text(name)}.door", halfW - 0.04, floorY, 2.42)
    stepAnchor = K.anchor(body, f"{js_text(name)}.step", halfW - 0.08, stepY + 0.010, 2.42)
    grabRailAnchor = gripAnchor(K, body, f"{js_text(name)}.grabRail", halfW - 0.02, 1.38, 2.09, "handle_grip")
    controllerAnchor = gripAnchor(K, body, f"{js_text(name)}.controllerLever", 0.14, floorY + 0.87, vestHalfL - 0.28,
        "handle_grip")
    dashRailAnchor = gripAnchor(K, body, f"{js_text(name)}.dashRail", -0.28, floorY + 0.78, vestHalfL - 0.18,
        "handle_grip")

    solids = [solidSpan("lowerBody", -halfW, halfW, 0, eaveY, -vestHalfL, vestHalfL), solidSpan("clerestory", -clHalfW,
        clHalfW, eaveY, clerestoryTopY + 0.12, -clHalfL, clHalfL)]
    tagFurniture(g, merge(Obj(id=name, kind="tram_car", solids=solids, grounded=True), bodySpec(g,
        VEHICLE_VARIANTS["roof.tram_car"])))
    tagAnchors(g, Obj(seat=Obj(node=body, at=[halfW - wallT - benchDepth / 2 - 0.02, benchSeatY, 0], y=[0, 1, 0], z=[-1,
        0, 0], height=benchSeatY + (flangeR - wheelR), width=benchLen, depth=benchDepth, sitters=3, legless=False,
        pitch=0.0, backPitch=0.06, backHeight=0.36, armHeight=None), grips=[barGrip(grabRailAnchor, "grabRail", [0, 0,
        0], [0, 1, 0], [0.4, 0, -1], 0.016, 0.90, "support"), barGrip(dashRailAnchor, "dashRail", [0, 0, 0], [1, 0, 0],
        [0, 1, 0.65], 0.014, 0.28), barGrip(controllerAnchor, "controllerLever", [0.025, 0, 0], [-1, 0, 0], [0, 1,
        0.65], 0.012, 0.11)], rest=[Obj(node=body, at=[halfW - 0.08, stepY + 0.010, 2.42], y=[0, 1, 0], z=[1, 0, 0],
        kind="foot", width=0.66, depth=0.22, name="step")]))

    return expose(g, Obj(setRoll=setRoll, setPantograph=setPantograph, setSuspension=setSuspension),
        Obj(door=doorAnchor, step=stepAnchor, grabRail=grabRailAnchor, controllerLever=controllerAnchor,
        dashRail=dashRailAnchor, seats=seatAnchors, wheels=wheelSets, sprung=sprung), Obj(era=[1890, None],
        length=vestHalfL * 2 + 0.32, width=bodyW, wheelRadius=wheelR, flangeRadius=flangeR, gauge=gaugeHalf * 2,
        floorY=floorY, stepY=stepY, seatY=benchSeatY))

# ═════════════════════════════════════════════════════════════════════════════
# 4. ROWBOAT (era: timeless [null, null])
# ═════════════════════════════════════════════════════════════════════════════
def createRowboat(K=undefined, parent=undefined, opts=undefined, *_):
    """Classic clinker-planked (lapstrake) wooden skiff / rowboat: 5 overlapping stepped
    lapstrake planks per side, curved bent-oak interior hull ribs, gunwales & inwales,
    oak bow stempost, raked stern transom, bow/stern breasthooks, slatted floorboards,
    three wooden thwarts/benches, bronze U-oarlocks, and pair of removable sculpted
    wooden oars (`setOarStroke(rad)`, `setOarsVisible(bool)`). Flush on y = 0.000 m.
    """
    if opts is undefined:
        opts = Obj()
    o = assertOpts(opts, "createRowboat")
    assertHexOptional(o.hullColor, "hullColor", "createRowboat")
    name = uid("Rowboat", o.name)
    g = seat(K.anchor(parent, name), o)

    hullCedar = makeWoodPlankMaterial(K, o.hullColor or "#9A6B42", "vehicle.rowboat.cedar", Obj(roughness=0.56,
        planks=4, seed=83))
    oakTrim = makeWoodPlankMaterial(K, "#6E4728", "vehicle.rowboat.oak", Obj(roughness=0.62, planks=4, seed=89))
    oarAsh = makeWoodPlankMaterial(K, "#B89566", "vehicle.rowboat.ash", Obj(roughness=0.54, planks=2, seed=97))
    leather = makeUpholsteryMaterial(K, "#5A3520", "vehicle.rowboat.leather", Obj(roughness=0.65, weave=False,
        seed=101))
    bronze = K.m.brass

    # Hull parametric surface: u in [0, 1] stern (-1.72) -> bow (+1.72), v in [0, 1] keel -> gunwale.
    halfLen = 1.720
    maxHalfBeam = 0.665
    keelTopY = 0.032

    def hullPoint(u, v, side=undefined, lapStep=0):
        if side is undefined:
            side = 1
        # u = 0 stern transom (half-width ~0.41 m), u = 0.50 amidships (0.665 m), u = 1.00 pointed bow (0.015 m).
        z = lerp(-halfLen, halfLen, u)
        bowTaper = power(max(0, 1 - (u - 0.5) / 0.5), 0.78) if u > 0.5 else 1.0
        sternTaper = lerp(0.62, 1.0, power(u / 0.5, 0.72)) if u < 0.5 else 1.0
        beamScale = min(bowTaper, sternTaper)
        sheerY = 0.485 + 0.145 * power(max(0, (u - 0.48) / 0.52), 2.1) + 0.068 * power(max(0, (0.48 - u) / 0.48), 1.9)
        bilgeRise = 0.018 * power(abs(u - 0.48) / 0.52, 2.4)
        baseY = keelTopY + bilgeRise
        # Cross-section shape from garboard (v=0) to sheer (v=1): smooth wineglass/dory flare.
        halfBeam = max(0.018, maxHalfBeam * beamScale)
        wProfile = power(v, 0.62) * halfBeam + 0.028 * math.sin(v * pi) * beamScale
        yProfile = lerp(baseY, sheerY, power(v, 1.38))
        # Slight lapstrake outward step at plank seam.
        return [side * (wProfile + lapStep), yProfile, z]

    # ── 5 Overlapping Stepped Clinker (Lapstrake) Planks Per Side ────────────
    strakes = 5
    for side in [-1, 1]:
        for s in range(strakes):
            v0 = div(s, strakes)
            v1 = div(s + 1, strakes)
            # Each strake overlaps slightly outside the one below it (real clinker lap!).
            def fn(u, t):
                v = lerp(v0, min(1, v1 + 0.016), t)
                lapOut = (1 - t) * 0.0085 + s * 0.002
                return hullPoint(u, v, side, lapOut)
            strakeMesh = shell(K, g, hullCedar, fn, Obj(nu=26, nv=4, thickness=0.013))
            strakeMesh.name = f"{js_text(name)}.strake{"L" if side > 0 else "R"}{s}"

    # ── Full-Length Sculpted Oak Keel & Curved Hull-Conforming Bilge Keels (NO flat boards sticking out!)
    K.roundedBox(g, oakTrim, 0, 0.022, 0.02, 0.072, 0.044, 3.40, Obj(radius=0.005,
        segments=2)).name = f"{js_text(name)}.keel"
    for sx in [-1, 1]:
        # Smoothly curved clinker-hugging oak bilge keel whose upper seam embeds into the garboard strake
        # and whose lower edge sweeps gracefully to tangent y = 0.000 m amidships (stable on land, zero straight plank!).
        def fn_2(u, v):
            uh = lerp(0.18, 0.82, u)
            hp = hullPoint(uh, 0.14, sx, 0.000)
            env = math.sin(u * pi)  # smoothly tapers to 0 protrusion at bow & stern ends!
            drop = power(env, 1.35) * (hp[1] + 0.004)
            yBot = max(0.0025, hp[1] + 0.004 - drop)
            y = lerp(hp[1] + 0.008, yBot, v)
            x = hp[0] - sx * 0.008 * (1 - v)
            return [x, y, hp[2]]
        bilgeKeel = shell(K, g, oakTrim, fn_2, Obj(nu=20, nv=4, thickness=0.024))
        bilgeKeel.name = f"{js_text(name)}.bilgeKeel"

    # Curved oak bow stempost (+Z) joining solidly into keel forefoot (minY >= 0.005 m) so every strake end terminates flush inside stem rabbet!
    stemPts = curve([[0, 0.044, 1.620], [0, 0.068, 1.725], [0, 0.185, 1.748], [0, 0.400, 1.758], [0, 0.652, 1.770]], 16)
    sweep(K, g, oakTrim, stemPts, Obj(w=0.074, t=0.076, corner=0.35, segments=10)).name = f"{js_text(name)}.stemPost"

    # Raked stern transom board (-Z), closed & sculpted to match exact hull stern profile.
    transomOutline = []
    for i in range(10 + 1):
        p = hullPoint(0, div(i, 10), 1, 0.008)
        transomOutline.append([p[0], p[1]])
    for i in range(10, -1, -1):
        p = hullPoint(0, div(i, 10), -1, 0.008)
        transomOutline.append([p[0], p[1]])
    board(K, g, oakTrim, transomOutline, -halfLen + 0.018, 0.032, [], 0.003).name = f"{js_text(name)}.transom"

    # ── 7 Bent-Oak Interior Curved Hull Ribs (Frames) ────────────────────────
    for r in range(7):
        u = lerp(0.14, 0.84, div(r, 6))
        ribPts = []
        for i in range(8, -1, -1):
            p = hullPoint(u, div(i, 8), -1, -0.012)
            ribPts.append([p[0], max(keelTopY + 0.014, p[1]), p[2]])
        for i in range(1, 8 + 1):
            p = hullPoint(u, div(i, 8), 1, -0.012)
            ribPts.append([p[0], max(keelTopY + 0.014, p[1]), p[2]])
        sweep(K, g, oakTrim, ribPts, Obj(w=0.024, t=0.018, corner=0.3, segments=8)).name = f"{js_text(name)}.hullRib"

    # ── Curved Gunwales & Inwales Following Sheer Line ───────────────────────
    for side_2 in [-1, 1]:
        gunPts = []
        for i in range(22 + 1):
            p = hullPoint(div(i, 22), 1.0, side_2, 0.010)
            gunPts.append([p[0], p[1] + 0.004, p[2]])
        sweep(K, g, oakTrim, gunPts, Obj(w=0.036, t=0.030, corner=0.4, segments=10)).name = f"{js_text(name)}.gunwale"

    # ── Bow & Stern Breasthooks + Quarter Knees (C1: firmly embedded into gunwales & stemPost!)
    bL = hullPoint(0.84, 0.98, 1, 0.010)
    bR = hullPoint(0.84, 0.98, -1, 0.010)
    bTip = hullPoint(0.99, 0.98, 1, 0.010)
    K.extrudePlan(g, oakTrim, [[bL[0], bL[2]], [bR[0], bR[2]], [0, bTip[2]]], 0.558,
        0.602).name = f"{js_text(name)}.bowBreasthook"
    for sx_2 in [-1, 1]:
        K.extrudePlan(g, oakTrim, [[sx_2 * 0.42, -halfLen + 0.02], [sx_2 * 0.48, -halfLen + 0.26], [sx_2 * 0.20,
            -halfLen + 0.02]], 0.515, 0.552).name = f"{js_text(name)}.sternKnee"

    # ── Slatted Bilge Floorboards (Duckboards) + Foot Stretcher ──────────────
    def innerHalfBeamAt(z, yTarget):
        u = clamp((z + halfLen) / (2 * halfLen), 0.02, 0.98)
        bestX = 0.20
        for i in range(1, 48 + 1):
            p = hullPoint(u, div(i, 48), 1, -0.006)
            if p[1] >= yTarget:
                bestX = p[0]
                break
        return max(0.14, bestX)
    floorTopY = 0.088
    for i in range(-2, 2 + 1):
        fx = i * 0.078
        # Trim every 16 mm duckboard slat strictly inside the inner clinker hull beam at slat bottom (0 mm exterior poke-through!).
        outerEdgeX = abs(fx) + 0.034 + 0.014
        zMin = -1.06
        zMax = 0.98
        while zMin < 0 and innerHalfBeamAt(zMin, floorTopY - 0.018) < outerEdgeX:
            zMin += 0.02
        while zMax > 0 and innerHalfBeamAt(zMax, floorTopY - 0.018) < outerEdgeX:
            zMax -= 0.02
        len_ = max(0.40, zMax - zMin)
        zMid = (zMin + zMax) * 0.5
        K.roundedBox(g, oakTrim, fx, floorTopY - 0.008, zMid, 0.068, 0.016, len_, Obj(radius=0.003,
            segments=2)).name = f"{js_text(name)}.floorboard"
    # Trimmed strictly inside inner clinker hull beam at lower edge of rotated foot stretcher (0 mm exterior poke-through!).
    stretcherHalfW = innerHalfBeamAt(-0.66, 0.085) - 0.016
    stretcher = K.roundedBox(g, oakTrim, 0, 0.130, -0.64, stretcherHalfW * 2, 0.085, 0.026, Obj(radius=0.004,
        segments=2))
    stretcher.rotation.x = 0.32
    stretcher.name = f"{js_text(name)}.footStretcher"

    # ── Longitudinal Oak Thwart Riser Stringers & Three Fitted Thwarts (C1: 0 mm gap, 0 mm hull poke-through!)
    thwartY = 0.365
    for side_2 in [-1, 1]:
        riserPts = []
        for i in range(18 + 1):
            u = lerp(0.08, 0.88, div(i, 18))
            z = lerp(-halfLen, halfLen, u)
            x = innerHalfBeamAt(z, thwartY - 0.048) - 0.016
            riserPts.append([side_2 * x, thwartY - 0.034, z])
        sweep(K, g, oakTrim, riserPts, Obj(w=0.026, t=0.028, corner=0.3,
            segments=8)).name = f"{js_text(name)}.thwartRiser"
    thwartSpecs = [Obj(tag="bowThwart", z=0.98, d=0.23, y=0.360), Obj(tag="centerThwart", z=0.00, d=0.27, y=thwartY),
        Obj(tag="sternThwart", z=-1.30, d=0.32, y=0.355)]
    for th in thwartSpecs:
        hw = min(innerHalfBeamAt(th.z - th.d * 0.48, th.y - 0.028), innerHalfBeamAt(th.z + th.d * 0.48,
            th.y - 0.028)) - 0.008
        w = hw * 2
        K.roundedBox(g, oakTrim, 0, th.y - 0.014, th.z, w, 0.028, th.d, Obj(radius=0.005,
            segments=2)).name = f"{js_text(name)}.{js_text(th.tag)}"
        # Seat bracket knees trimmed strictly inside lower flared hull curve (0 mm exterior poke-through!).
        kneeBotHalfW = min(innerHalfBeamAt(th.z - th.d * 0.30, th.y - 0.086), innerHalfBeamAt(th.z + th.d * 0.30,
            th.y - 0.086))
        kneeX = min(hw - 0.024, kneeBotHalfW - 0.024)
        for sx_2 in [-1, 1]:
            K.box(g, oakTrim, sx_2 * kneeX, th.y - 0.048, th.z, 0.032, 0.070, th.d
                * 0.56).name = f"{js_text(name)}.thwartKnee"

    # ── Bronze Oarlocks & Pair of Removable Sculpted Wooden Oars ─────────────
    # Rower sits at z = 0 facing stern (-Z); oarlocks sit naturally above gunwale (y = 0.585 m)
    # so drive blades immerse below y = 0 while rower's hands pull comfortably at chest height!
    oarlockZ = -0.240
    oarlockX = 0.635
    oarlockY = 0.605
    oarPivots = []
    oarHandleAnchors = Obj()

    for side_2, tag in [[1, "L"], [-1, "R"]]:
        # Bronze gunwale socket plate + U-shaped rowlock horns solidly embedded into oak gunwale.
        K.cylOn(g, bronze, side_2 * oarlockX, 0.478, oarlockZ, 0.020, 0.122,
            12).name = f"{js_text(name)}.oarlockSocket{js_text(tag)}"
        hornPts = curve([[side_2 * oarlockX, oarlockY + 0.036, oarlockZ - 0.028], [side_2 * oarlockX, oarlockY - 0.006,
            oarlockZ - 0.020], [side_2 * oarlockX, oarlockY - 0.012, oarlockZ], [side_2 * oarlockX, oarlockY - 0.006,
            oarlockZ + 0.020], [side_2 * oarlockX, oarlockY + 0.036, oarlockZ + 0.028]], 14)
        sweep(K, g, bronze, hornPts, Obj(r=0.0075, segments=8,
            cap=0.004)).name = f"{js_text(name)}.oarlockHorn{js_text(tag)}"

        # Removable & stroke-articulated sculpted wooden oar pivoted cleanly inside the oarlock!
        oarPivot = K.dynamic(g, f"{js_text(name)}.oarPivot{js_text(tag)}", side_2 * oarlockX, oarlockY + 0.012,
            oarlockZ)
        # Inboard loom goes toward center (-side * 0.48 m), outboard shaft + blade goes outward (+side * 1.48 m).
        # Sculpted turned ash loom & grip handle.
        loom = K.lathe(oarPivot, oarAsh, [[0, -0.48], [0.014, -0.47], [0.016, -0.37], [0.022, -0.31], [0.024, 0.08],
            [0.018, 0.92], [0, 0.92]], 0, 0, 0, 14)
        loom.rotation.z = -pi / 2 if side_2 > 0 else pi / 2
        loom.name = f"{js_text(name)}.oarShaft{js_text(tag)}"
        # Leather chafing collar + button right at the oarlock!
        collar = K.cyl(oarPivot, leather, 0, 0, 0, 0.0265, 0.14, 14)
        collar.rotation.z = pi / 2
        collar.name = f"{js_text(name)}.oarCollar{js_text(tag)}"
        button = K.cyl(oarPivot, leather, -side_2 * 0.045, 0, 0, 0.034, 0.018, 14)
        button.rotation.z = pi / 2
        button.name = f"{js_text(name)}.oarButton{js_text(tag)}"
        # Sculpted flat-cambered wooden oar blade at outboard end.
        def bend(item=undefined, *_):
            x, y, z = take(item, 3)
            u = clamp((abs(x) - 0.90) / 0.56, 0, 1)
            widthScale = lerp(0.32, 1.0, power(u, 0.65))
            return [x, y, z * widthScale]
        blade = cushion(K, oarPivot, oarAsh, [side_2 * 1.18, -0.009, 0], [0.56, 0.018, 0.118], Obj(radius=0.008,
            crown=0.003, detail=1, bend=bend))
        blade.name = f"{js_text(name)}.oarBlade{js_text(tag)}"

        # Named grip anchor right on the turned inboard wooden handle!
        oarHandleAnchors[tag] = gripAnchor(K, oarPivot, f"{js_text(name)}.oar{js_text(tag)}", -side_2 * 0.42, 0, 0,
            "handle_grip")
        markSubtreeNoBake(oarPivot)
        oarPivots.append(Obj(side=side_2, pivot=oarPivot))

    # Pure mechanical setters: stroke angle + blade lift (D4!) + shipped-oar boarding stow + removable oars toggle.
    def setOarStroke(rad, lift=undefined, shipped=undefined, *_):
        if lift is undefined:
            lift = 0
        if shipped is undefined:
            shipped = 0
        assertFinite(rad, "rad", "rowboat.setOarStroke")
        a = clamp(rad, -0.50, 0.50)
        lf = clamp(lift, 0, 1)
        sh = clamp(shipped, 0, 1)
        for item in oarPivots:
            side, pivot = item.side, item.pivot
            # D4 & D7: neutral -0.32 + 0.80*a keeps handles cleanly IN FRONT of the rower (never in belly!).
            # Lift = 0 dips blades 75 mm BELOW waterline y = 0 (real drive immersion at 0.46 rad!);
            # Lift = 1 lifts blades cleanly above water (0.16 rad recovery!).
            # Shipped = 1 slides & rotates oar blades FORWARD along bow gunwales (z > 0) so aft cockpit entry is 100% clear!
            rowY = side * (-0.32 + a * 0.80)
            shipY = side * -1.50
            # Natural shallow oar dip: drive (lf=0) at 0.47 rad dips blade tip ~-50 mm below y=0 while keeping hands at chest height;
            # recovery (lf=1) at 0.14 rad lifts blade tip cleanly ~+0.36 m above water!
            rowZ = -side * (0.47 - 0.33 * lf)
            shipZ = 0.0
            pivot.position.set(side * oarlockX, oarlockY + 0.012, lerp(oarlockZ, 0.46, sh))
            pivot.rotation.order = "YXZ"
            pivot.rotation.y = lerp(rowY, shipY, sh)
            pivot.rotation.z = lerp(rowZ, shipZ, sh)
    def setOarsVisible(visible, *_):
        v = bool(visible)
        for item in oarPivots:
            pivot = item.pivot
            pivot.visible = v
    setOarStroke(default(o.oarStroke, 0), default(o.oarLift, 1), default(o.oarsShipped, 0))
    if o.oarsVisible is not undefined:
        setOarsVisible(o.oarsVisible)

    # ── Anchors & Physical Tagging ───────────────────────────────────────────
    seatAnchor = K.anchor(g, f"{js_text(name)}.seat", 0, thwartY, 0)
    seatAnchor.rotation.y = pi  # rower sits facing stern (-Z)!
    bowAnchor = K.anchor(g, f"{js_text(name)}.bow", 0, 0.648, 1.775)
    sternAnchor = K.anchor(g, f"{js_text(name)}.stern", 0, 0.555, -halfLen)

    solids = [solidSpan("hull", -maxHalfBeam, maxHalfBeam, 0, 0.62, -halfLen, halfLen)]
    tagFurniture(g, merge(Obj(id=name, kind="rowboat", solids=solids, grounded=True), bodySpec(g,
        VEHICLE_VARIANTS["streetlamp.rowboat"])))
    tagAnchors(g, Obj(seat=Obj(node=g, at=[0, thwartY, 0], y=[0, 1, 0], z=[0, 0, -1], height=thwartY, width=0.44,
        depth=0.27, sitters=1, legless=False, pitch=0.0, backPitch=0.0, backHeight=None, armHeight=None),
        grips=[barGrip(oarHandleAnchors.L, "oarL", [0, 0, 0], [-1, 0, 0], [0, 1, 0], 0.015, 0.10),
        barGrip(oarHandleAnchors.R, "oarR", [0, 0, 0], [1, 0, 0], [0, 1, 0], 0.015, 0.10)]))

    return expose(g, Obj(setOarStroke=setOarStroke, setOarsVisible=setOarsVisible), Obj(seat=seatAnchor,
        oarL=oarHandleAnchors.L, oarR=oarHandleAnchors.R, bow=bowAnchor, stern=sternAnchor), Obj(era=[None, None],
        length=halfLen * 2 + 0.06, beam=maxHalfBeam * 2, seatY=thwartY))

# ═════════════════════════════════════════════════════════════════════════════
# 5. PARKED CAR (era: 1950 .. present)
# ═════════════════════════════════════════════════════════════════════════════
def createParkedCar(K=undefined, parent=undefined, opts=undefined, *_):
    """Clean sculptural classic mid-century European sedan (late-1950s / early-1960s saloon):
    smoothly sculpted rounded lower body & pontoon fenders, crowned bonnet & boot, chrome
    bumpers with overriders, vertical-slat chrome grille, twin chrome-bezeled headlamps &
    ruby taillamps, glazed wraparound greenhouse with visible upholstered seats & 3-spoke
    steering wheel, hinged driver door (`setDoorOpen(0..1)`) with chrome exterior handle,
    and 4 treaded rubber tires with chrome hubcaps flush at y = 0.000 m (`setRoll(rad)`).
    """
    if opts is undefined:
        opts = Obj()
    o = assertOpts(opts, "createParkedCar")
    assertHexOptional(o.color, "color", "createParkedCar")
    assertHexOptional(o.upholsteryColor, "upholsteryColor", "createParkedCar")
    name = uid("ParkedCar", o.name)
    g = seat(K.anchor(parent, name), o)

    paint = makeEnamelMaterial(K, o.color if truthy(o.color) else "#3B5661", "vehicle.car.paint", Obj(roughness=0.24,
        metalness=0.34, seed=109))
    roofPaint = makeEnamelMaterial(K, o.roofColor or "#D9D2C3", "vehicle.car.roof", Obj(roughness=0.28, metalness=0.22,
        seed=113))
    tireMat = makeTireTreadMaterial(K, "vehicle.car.tire", Obj(hex="#252423", seed=127))
    upholstery = makeUpholsteryMaterial(K, o.upholsteryColor or "#7E4E34", "vehicle.car.upholstery", Obj(roughness=0.72,
        weave=True, seed=131))
    carpet = makeUpholsteryMaterial(K, "#3B3632", "vehicle.car.carpet", Obj(roughness=0.90, weave=True, seed=137))
    chrome = K.mat("#E0E3E6", 0.14, 0.90, Obj(name="vehicle.car.chrome"))
    steel = K.m.steel
    iron = K.m.castIron
    rubber = K.m.rubber
    glass = K.m.clearGlass
    lampLens = K.m.gasGlow
    ruby = K.mat("#A82020", 0.22, 0.10, Obj(name="vehicle.car.ruby"))
    amber = K.mat("#D48422", 0.26, 0.08, Obj(name="vehicle.car.amber"))
    dialFace = K.mat("#E6DFD0", 0.42, 0.04, Obj(name="vehicle.car.dial"))

    # Core dimensions (1:1 m, front +Z, rear -Z, LHD driver on +X, tires flush at y = 0.000 m!).
    # C2: Raised roofBotY 1.365->1.470, roofTopY 1.430->1.535, seatTopY 0.460->0.420 for real 1.72 m driver headroom!
    wheelR = 0.310
    tireW = 0.172
    axleFrontZ = 1.260
    axleRearZ = -1.260
    trackHalfX = 0.635
    bodyHalfW = 0.790  # total width ~1.62 m with mirrors/trim
    waistY = 0.870
    floorY = 0.295
    roofTopY = 1.535
    doorFrontZ = 0.610
    doorRearZ = -0.320
    doorLen = doorFrontZ - doorRearZ  # 0.93 m

    # D10: Sprung chassis body pivots around (0, wheelR, 0) while axles & 4 tires stay planted on y = 0.000 m!
    sprung = K.dynamic(g, f"{js_text(name)}.sprung", 0, wheelR, 0)
    body = K.anchor(sprung, f"{js_text(name)}.body", 0, -wheelR, 0)

    # ── 4 Treaded Rubber Tires + Painted Rims + Domed Chrome Hubcaps ─────────
    wheels = []
    frontSteerPivots = []
    for sx, sz, tag, isFront in [[1, axleFrontZ, "FL", True], [-1, axleFrontZ, "FR", True], [1, axleRearZ, "RL", False],
            [-1, axleRearZ, "RR", False]]:
        steerHub = K.dynamic(g, f"{js_text(name)}.steerHub{js_text(tag)}", sx * trackHalfX, wheelR,
            sz) if isFront else None
        wg = K.dynamic(steerHub, f"{js_text(name)}.wheel{js_text(tag)}", 0, 0, 0) if isFront else K.dynamic(g,
            f"{js_text(name)}.wheel{js_text(tag)}", sx * trackHalfX, wheelR, sz)
        hw = tireW / 2
        addXAlignedLathe(K, wg, tireMat, [[0.195, -hw * 0.88], [0.275, -hw], [wheelR - 0.012, -hw * 0.94], [wheelR,
            -hw * 0.66], [wheelR, hw * 0.66], [wheelR - 0.012, hw * 0.94], [0.275, hw], [0.195, hw * 0.88], [0.195,
            -hw * 0.88]], f"{js_text(name)}.tire{js_text(tag)}", 32)
        # Painted steel wheel disc (symmetric inner/outer span so hubcap embeds cleanly on BOTH sides, C1!).
        addXAlignedLathe(K, wg, roofPaint, [[0, -hw * 0.64], [0.200, -hw * 0.64], [0.200, hw * 0.64], [0.145,
            hw * 0.68], [0, hw * 0.68]], f"{js_text(name)}.rim{js_text(tag)}", 24)
        # Domed gleaming chrome hubcap on outboard face overlapping rim cleanly (C1: 0 mm gap!).
        capProf = [[0, hw * 0.50], [0.132, hw * 0.50], [0.124, hw * 0.86], [0.068, hw * 1.04], [0,
            hw * 1.08]] if sx > 0 else [[0, -hw * 1.08], [0.068, -hw * 1.04], [0.124, -hw * 0.86], [0.132, -hw * 0.50],
            [0, -hw * 0.50]]
        addXAlignedLathe(K, wg, chrome, capProf, f"{js_text(name)}.hubcap{js_text(tag)}", 22)
        markSubtreeNoBake(steerHub or wg)
        wheels.append(wg)
        if steerHub:
            frontSteerPivots.append(Obj(sx=sx, hub=steerHub))
    # Underbody unsprung axles + vertical coil-over suspension struts connecting axles to narrowed sprung chassisPan!
    for az in [axleFrontZ, axleRearZ]:
        ax = K.cyl(g, iron, 0, wheelR, az, 0.034, trackHalfX * 2, 12)
        ax.rotation.z = pi / 2
        ax.name = f"{js_text(name)}.axle"
        for sx in [-1, 1]:
            K.cyl(body, iron, sx * 0.36, wheelR + 0.12, az, 0.026, 0.30, 10).name = f"{js_text(name)}.shockStrut"
    # C1: Chassis pan narrowed to 0.70 m (x in [-0.35, +0.35]) so steered front tires at FULL 0.58 rad lock clear cleanly!
    K.box(body, iron, 0, 0.255, 0, 0.70, 0.06, 3.36).name = f"{js_text(name)}.chassisPan"

    # ── Sculpted Rounded Body Shell (Bonnet with Center Crease, Boot, Cut Wheel Arches, Contoured Wrapped Flanks!)
    # yBot rises cleanly to 0.720 m over the front wheelhouse (z in [0.86, 1.66]) so full-lock steered front tires NEVER hit bonnet!
    bonnetStations = [Obj(z=0.62, hw=0.785, yBot=0.715, yTop=0.885, crown=0.042, ridge=0.014), Obj(z=0.96, hw=0.788,
        yBot=0.720, yTop=0.875, crown=0.046, ridge=0.015), Obj(z=1.26, hw=0.786, yBot=0.725, yTop=0.860, crown=0.044,
        ridge=0.015), Obj(z=1.56, hw=0.772, yBot=0.715, yTop=0.835, crown=0.040, ridge=0.014), Obj(z=1.80, hw=0.735,
        yBot=0.360, yTop=0.790, crown=0.032, ridge=0.011), Obj(z=2.04, hw=0.620, yBot=0.340, yTop=0.695, crown=0.018,
        ridge=0.006)]

    def loftSection(stations, mat, meshName):
        def fn(u, v):
            idx = u * (js_length(stations) - 1)
            i0 = min(js_length(stations) - 2, math.floor(idx))
            f = idx - i0
            a = stations[i0]
            b = js_at(stations, i0 + 1)
            z = lerp(a.z, b.z, f)
            hw = lerp(a.hw, b.hw, f)
            yBot = lerp(a.yBot, b.yBot, f)
            yTop = lerp(a.yTop, b.yTop, f)
            crown = lerp(a.crown, b.crown, f)
            ridge = lerp(a.ridge or 0, b.ridge or 0, f)
            th = v * tau
            sx = cos(th)
            sy = sin(th)
            rx = js_sign(sx) * power(abs(sx), 0.72) * hw
            ryNorm = js_sign(sy) * power(abs(sy), 0.72)
            midY = (yBot + yTop) * 0.5
            halfH = (yTop - yBot) * 0.5
            # C8: Subtle classic mid-century central bonnet crease!
            centerCrease = ridge * math.exp(-(rx / 0.14) ** 2) * ryNorm if ryNorm > 0 and ridge > 0 else 0
            y = midY + ryNorm * halfH + (crown * (1 - sx * sx) * ryNorm if ryNorm > 0 else 0) + centerCrease
            return [rx, y, z]
        m = loft(K, body, mat, fn, Obj(nu=20, nv=32))
        m.name = meshName
        return m

    loftSection(bonnetStations, paint, f"{js_text(name)}.frontBody")
    # Dark recessed bonnet shut-lines flush on bonnet + real ventilated windscreen cowl grille at z = 0.64..0.72!
    for sx in [-1, 1]:
        K.rod(body, iron, [sx * 0.54, 0.880, 0.68], [sx * 0.49, 0.778, 1.80], 0.0040,
            6).name = f"{js_text(name)}.bonnetShutLine"
    K.roundedBox(body, iron, 0, 0.892, 0.68, 1.12, 0.022, 0.09, Obj(radius=0.006,
        segments=2)).name = f"{js_text(name)}.cowlPanel"
    for i in range(-4, 4 + 1):
        K.box(body, chrome, i * 0.10, 0.903, 0.68, 0.055, 0.008, 0.055).name = f"{js_text(name)}.cowlVent"

    # Sculpted rear trunk/boot deck & rounded rear fenders (yBot rises cleanly to 0.715 m over rear wheelhouse!).
    rearStations = [Obj(z=-2.06, hw=0.625, yBot=0.360, yTop=0.735, crown=0.022), Obj(z=-1.80, hw=0.738, yBot=0.380,
        yTop=0.815, crown=0.032), Obj(z=-1.56, hw=0.776, yBot=0.710, yTop=0.855, crown=0.036), Obj(z=-1.26, hw=0.788,
        yBot=0.715, yTop=0.870, crown=0.036), Obj(z=-0.92, hw=0.786, yBot=0.705, yTop=0.880, crown=0.030)]
    loftSection(rearStations, paint, f"{js_text(name)}.rearBody")

    # Cabin floor pan cleanly between front & rear wheelhouses (z in [-0.84, +0.84], ZERO tire contact!) + contoured wrapped side flanks!
    K.box(body, carpet, 0, floorY, 0.0, 1.44, 0.045, 1.68).name = f"{js_text(name)}.cabinFloor"
    K.roundedBox(body, carpet, 0, floorY + 0.08, -0.04, 0.22, 0.14, 1.54, Obj(radius=0.04,
        segments=2)).name = f"{js_text(name)}.tunnel"
    carArches = [Obj(cz=axleRearZ, cy=wheelR, rx=0.382, ry=0.382), Obj(cz=axleFrontZ, cy=wheelR, rx=0.394, ry=0.392)]
    # Smooth plan-view & shoulder contour wrapping the side fender cleanly into the rounded bonnet/headlamps & rear tail!
    def carHalfWAtZ(z, *_):
        if z > 1.38:
            u = clamp(div(z - 1.38, 1.96 - 1.38), 0, 1)
            return lerp(bodyHalfW, 0.625, power(u, 1.65))
        if z < -1.26:
            u = clamp(div(-1.26 - z, 1.96 - 1.26), 0, 1)
            return lerp(bodyHalfW, 0.635, power(u, 1.65))
        return bodyHalfW
    def carYTopAtZ(z=undefined, *_):
        if z > 0.72:
            u = clamp(div(z - 0.72, 1.96 - 0.72), 0, 1)
            return lerp(waistY, 0.705, power(u, 1.55))
        if z < -0.92:
            u = clamp(div(-0.92 - z, 1.96 - 0.92), 0, 1)
            return lerp(waistY, 0.735, power(u, 1.55))
        return waistY
    sideBodyRMesh = None
    for sx_2 in [-1, 1]:
        # Contoured 3D sculpted side fender + tumblehome body-side wrapping smoothly into bonnet & tail (ZERO square flat wall!).
        sideMesh = addContouredSideWall(K, body, paint, Obj(side=sx_2, halfWAtZ=carHalfWAtZ, yTopAtZ=carYTopAtZ,
            wallT=0.068, zMin=-1.94, zMax=1.94, yBot=0.255, arches=carArches, doorway=Obj(z0=doorRearZ, z1=doorFrontZ,
            ySill=0.358) if sx_2 > 0 else None, segs=22, name=f"{js_text(name)}.sideBody{"L" if sx_2 > 0 else "R"}"))
        if sx_2 < 0:
            sideBodyRMesh = sideMesh
        # Full dark recessed wheelhouse inner liners clearing steered tires up to FULL 0.58 rad lock & 0.035 rad roll!
        for az_2, innerX, archR in [[axleFrontZ, 0.345, 0.392], [axleRearZ, 0.49, 0.382]]:
            def fn(u, v):
                a = lerp(0.02 * pi, 0.98 * pi, u)
                zHere = az_2 + archR * cos(a)
                x = sx_2 * lerp(carHalfWAtZ(zHere) - 0.032, innerX, v)
                return [x, wheelR + archR * sin(a), zHere]
            liner = shell(K, body, iron, fn, Obj(nu=18, nv=3, thickness=0.014))
            liner.name = f"{js_text(name)}.wheelArchLiner"
            # Inner vertical wheelhouse bulkhead wall sealing wheel well cleanly clear of full-lock tire!
            K.box(body, iron, sx_2 * innerX, wheelR + 0.16, az_2, 0.016, 0.38, archR
                * 1.92).name = f"{js_text(name)}.wheelWellInner"
            archPts = []
            for i in range(18 + 1):
                a = lerp(0.02 * pi, 0.98 * pi, div(i, 18))
                zHere = az_2 + (archR + 0.004) * cos(a)
                archPts.append([sx_2 * (carHalfWAtZ(zHere) - 0.012), wheelR + (archR + 0.004) * sin(a), zHere])
            sweep(K, body, chrome, archPts, Obj(w=0.030, t=0.018, corner=0.5,
                segments=8)).name = f"{js_text(name)}.wheelArchTrim"
        K.rod(body, chrome, [sx_2 * (bodyHalfW - 0.018), 0.720, 0.64], [sx_2 * (carHalfWAtZ(1.78) - 0.022), 0.680,
            1.78], 0.009, 8).name = f"{js_text(name)}.sideSpearFront"
        K.rod(body, chrome, [sx_2 * (bodyHalfW - 0.018), 0.720, -0.34], [sx_2 * (carHalfWAtZ(-1.78) - 0.022), 0.700,
            -1.78], 0.009, 8).name = f"{js_text(name)}.sideSpearRear"

    # Project passenger (-X) door shut-lines & chrome spear directly onto exact rendered sideBodyR triangles (0 mm buried, 0 loose parts!).
    sideBodyRMesh.updateMatrixWorld(True)
    flankRay = T.Raycaster()
    rayOrig = T.Vector3()
    rayDir = T.Vector3(1, 0, 0)
    def sampleRightFlankX(y, z):
        rayOrig.set(-2.0, y, z)
        flankRay.set(rayOrig, rayDir)
        hits = flankRay.intersectObject(sideBodyRMesh, False)
        return hits[0].point.x if len(hits) > 0 else -(bodyHalfW - 0.022)
    # Passenger (-X) contoured flush door shut-line perimeter (vertical front/rear + sill), chrome spear, tapered window frame & glass!
    spearPtsR = []
    for i in range(14 + 1):
        sz = lerp(doorFrontZ - 0.02, doorRearZ + 0.02, div(i, 14))
        spearPtsR.append([sampleRightFlankX(0.720, sz) - 0.001, 0.720, sz])
    sweep(K, body, chrome, spearPtsR, Obj(r=0.010, segments=8)).name = f"{js_text(name)}.passengerDoorSpear"
    for sz in [doorFrontZ, doorRearZ]:
        seamPts = []
        for i in range(28 + 1):
            sy = lerp(0.362, waistY - 0.006, div(i, 28))
            # Offset -2.0 mm outward (-X) so outer face sits +2..4 mm proud along 100% of curved flank with 0 gaps & 0 loose parts!
            seamPts.append([sampleRightFlankX(sy, sz) - 0.0020, sy, sz])
        sweep(K, body, iron, seamPts, Obj(w=0.008, t=0.008, corner=0.4,
            segments=6)).name = f"{js_text(name)}.passengerDoorShutLine"
    sillSeamPts = []
    for i in range(18 + 1):
        sz = lerp(doorRearZ, doorFrontZ, div(i, 18))
        sillSeamPts.append([sampleRightFlankX(0.362, sz) - 0.0020, 0.362, sz])
    sweep(K, body, iron, sillSeamPts, Obj(w=0.008, t=0.008, corner=0.4,
        segments=6)).name = f"{js_text(name)}.passengerDoorShutSill"
    handleY = 0.835
    handleZ = doorRearZ + 0.155  # -0.165 m
    K.roundedBox(body, chrome, -(bodyHalfW + 0.012), handleY, handleZ, 0.026, 0.022, 0.135, Obj(radius=0.006,
        segments=2)).name = f"{js_text(name)}.doorHandleMeshR"
    for dz in [-0.048, 0.048]:
        K.box(body, chrome, -(bodyHalfW - 0.028), handleY, handleZ + dz, 0.092, 0.020,
            0.022).name = f"{js_text(name)}.doorHandlePostR"
    roofBotY = 1.535  # C2: generous 1.535 m saloon headroom so 1.72 m driver sits cleanly atop seat cushion!
    roofHalfW = 0.620
    # C3: Exact mirrored tapered passenger door frame & trapezoidal glass matching driverDoor!
    K.rod(body, chrome, [-(bodyHalfW - 0.048), waistY, doorFrontZ - 0.03], [-(roofHalfW + 0.014), roofBotY - 0.01,
        doorFrontZ - 0.24], 0.012, 8).name = f"{js_text(name)}.passDoorFrameFront"
    K.rod(body, chrome, [-(roofHalfW + 0.014), roofBotY - 0.01, doorFrontZ - 0.24], [-(roofHalfW + 0.014), roofBotY,
        doorRearZ + 0.02], 0.012, 8).name = f"{js_text(name)}.passDoorFrameTop"
    K.rod(body, chrome, [-(bodyHalfW - 0.048), waistY, doorRearZ + 0.02], [-(roofHalfW + 0.014), roofBotY,
        doorRearZ + 0.02], 0.012, 8).name = f"{js_text(name)}.passDoorFrameRear"
    def fn_2(u, v):
        zBot = lerp(doorFrontZ - 0.045, doorRearZ + 0.03, u)
        zTop = lerp(doorFrontZ - 0.245, doorRearZ + 0.03, u)
        return [-lerp(bodyHalfW - 0.052, roofHalfW + 0.016, v), lerp(waistY + 0.01, roofBotY - 0.012, v), lerp(zBot,
            zTop, v)]
    passDoorGlass = shell(K, body, glass, fn_2, Obj(nu=4, nv=4, thickness=0.008))
    passDoorGlass.name = f"{js_text(name)}.passengerDoorGlass"
    passDoorGlass.userData.nxNoOcclude = True
    passDoorGlass.userData.nxNoShadow = True

    # ── Hinged Driver Door (+X side, Dynamic, Articulated via setDoorOpen(0..1))
    driverDoor = K.dynamic(body, f"{js_text(name)}.driverDoor", bodyHalfW - 0.036, 0.36, doorFrontZ)
    K.roundedBox(driverDoor, paint, -0.006, (waistY - 0.36) * 0.5, -doorLen * 0.5, 0.088, waistY - 0.36, doorLen,
        Obj(radius=0.020, segments=2)).name = f"{js_text(name)}.driverDoorPanel"
    K.roundedBox(driverDoor, upholstery, -0.048, (waistY - 0.36) * 0.5, -doorLen * 0.5, 0.024, waistY - 0.44,
        doorLen - 0.08, Obj(radius=0.006, segments=2)).name = f"{js_text(name)}.driverDoorCard"
    K.roundedBox(driverDoor, upholstery, -0.072, 0.25, -doorLen * 0.52, 0.048, 0.040, 0.30, Obj(radius=0.010,
        segments=2)).name = f"{js_text(name)}.driverArmrest"
    K.rod(driverDoor, chrome, [0.038, 0.745 - 0.36, -0.02], [0.038, 0.745 - 0.36, -doorLen + 0.02], 0.010,
        8).name = f"{js_text(name)}.driverDoorSpear"
    # Upper chrome door window frame & trapezoidal glass matching raised roofBotY = 1.470!
    K.rod(driverDoor, chrome, [-0.012, waistY - 0.36, -0.03], [-0.120, roofBotY - 0.01 - 0.36, -0.24], 0.012,
        8).name = f"{js_text(name)}.doorFrameFront"
    K.rod(driverDoor, chrome, [-0.120, roofBotY - 0.01 - 0.36, -0.24], [-0.120, roofBotY - 0.36, -doorLen + 0.02],
        0.012, 8).name = f"{js_text(name)}.doorFrameTop"
    K.rod(driverDoor, chrome, [-0.012, waistY - 0.36, -doorLen + 0.02], [-0.120, roofBotY - 0.36, -doorLen + 0.02],
        0.012, 8).name = f"{js_text(name)}.doorFrameRear"
    def fn_3(u, v):
        zBot = lerp(-0.045, -doorLen + 0.03, u)
        zTop = lerp(-0.245, -doorLen + 0.03, u)
        return [lerp(-0.015, -0.118, v), lerp(waistY - 0.36 + 0.01, roofBotY - 0.012 - 0.36, v), lerp(zBot, zTop, v)]
    drvGlass = shell(K, driverDoor, glass, fn_3, Obj(nu=4, nv=4, thickness=0.008))
    drvGlass.name = f"{js_text(name)}.driverDoorGlass"
    drvGlass.userData.nxNoOcclude = True
    drvGlass.userData.nxNoShadow = True
    drvHandleLocal = [0.060, handleY - 0.36, -(doorFrontZ - handleZ)]
    K.roundedBox(driverDoor, chrome, drvHandleLocal[0], drvHandleLocal[1], drvHandleLocal[2], 0.026, 0.022, 0.135,
        Obj(radius=0.006, segments=2)).name = f"{js_text(name)}.doorHandleMeshL"
    for dz in [-0.048, 0.048]:
        K.box(driverDoor, chrome, drvHandleLocal[0] - 0.018, drvHandleLocal[1], drvHandleLocal[2] + dz, 0.032, 0.020,
            0.022).name = f"{js_text(name)}.doorHandlePostL"
    # Visible sculpted interior chrome/upholstered door-pull bar cleanly inboard of doorCard & clear of dashboard/shin/forearm!
    drvPullInLocal = [-0.094, 0.40, -doorLen * 0.30]
    K.roundedBox(driverDoor, chrome, drvPullInLocal[0], drvPullInLocal[1], drvPullInLocal[2], 0.020, 0.022, 0.115,
        Obj(radius=0.006, segments=2)).name = f"{js_text(name)}.driverDoorPullInL"
    for dz in [-0.046, 0.046]:
        K.box(driverDoor, chrome, drvPullInLocal[0] + 0.028, drvPullInLocal[1], drvPullInLocal[2] + dz, 0.052, 0.020,
            0.020).name = f"{js_text(name)}.driverDoorPullPostL"
    doorPullInLAnchor = gripAnchor(K, driverDoor, f"{js_text(name)}.doorPullInL", drvPullInLocal[0], drvPullInLocal[1],
        drvPullInLocal[2], "handle_grip")

    # ── Glazed Greenhouse Pillars, Crowned Roof & Windscreen / Backlight ─────
    for sx_3 in [-1, 1]:
        K.rod(body, paint, [sx_3 * 0.725, waistY - 0.01, 0.62], [sx_3 * roofHalfW, roofBotY, 0.36], 0.024,
            10).name = f"{js_text(name)}.pillarA"
        K.rod(body, paint, [sx_3 * 0.730, waistY - 0.01, doorRearZ - 0.02], [sx_3 * roofHalfW, roofBotY,
            doorRearZ - 0.02], 0.024, 10).name = f"{js_text(name)}.pillarB"
        sweep(K, body, paint, curve([[sx_3 * 0.730, waistY - 0.01, -1.04], [sx_3 * 0.690, (waistY + roofBotY) * 0.5,
            -0.96], [sx_3 * roofHalfW, roofBotY, -0.84]], 10), Obj(w=0.055, t=0.135, corner=0.4,
            segments=10)).name = f"{js_text(name)}.pillarC"
        def fn_4(u, v):
            zBot = lerp(doorRearZ - 0.02, -1.02, u)
            zTop = lerp(doorRearZ - 0.02, -0.84, u)
            return [sx_3 * lerp(0.725, roofHalfW + 0.004, v), lerp(waistY, roofBotY - 0.01, v), lerp(zBot, zTop, v)]
        qg = shell(K, body, glass, fn_4, Obj(nu=4, nv=4, thickness=0.008))
        qg.name = f"{js_text(name)}.quarterGlass"
        qg.userData.nxNoOcclude = True
        qg.userData.nxNoShadow = True
        # Vintage round chrome side wing mirrors firmly rooted into frontBody fender crown (C1: 0 mm gap!).
        K.cyl(body, chrome, sx_3 * 0.70, 0.805, 0.72, 0.018, 0.05, 10).name = f"{js_text(name)}.mirrorBase"
        K.rod(body, chrome, [sx_3 * 0.70, 0.805, 0.72], [sx_3 * 0.805, 0.905, 0.70], 0.008,
            8).name = f"{js_text(name)}.mirrorStalk"
        mir = K.cyl(body, chrome, sx_3 * 0.812, 0.918, 0.70, 0.044, 0.022, 16)
        mir.rotation.x = pi / 2
        mir.name = f"{js_text(name)}.wingMirror"

    # Smoothly crowned two-tone mid-century sedan roof (bottom at roofBotY = 1.470 -> +25 mm clear headroom above seated 1.72 m driver!).
    roof = cushion(K, body, roofPaint, [0, roofBotY, -0.24], [roofHalfW * 2 + 0.04, 0.068, 1.28], Obj(radius=0.032,
        crown=0.024, detail=1))
    roof.name = f"{js_text(name)}.roofPanel"

    def fn_5(u, v):
        hw = lerp(0.710, roofHalfW - 0.015, v)
        x = lerp(-hw, hw, u)
        y = lerp(waistY + 0.005, roofBotY - 0.005, v)
        z = lerp(0.615, 0.365, v) + 0.018 * (1 - div(x, hw) ** 2)
        return [x, y, z]
    windscreen = shell(K, body, glass, fn_5, Obj(nu=10, nv=4, thickness=0.008))
    windscreen.name = f"{js_text(name)}.windscreen"
    windscreen.userData.nxNoOcclude = True
    windscreen.userData.nxNoShadow = True
    for wx in [-0.26, 0.22]:
        K.rod(body, chrome, [wx, 0.896, 0.645], [wx + 0.24, 0.960, 0.585], 0.0045, 6).name = f"{js_text(name)}.wiper"

    def fn_6(u, v):
        hw = lerp(0.705, roofHalfW - 0.02, v)
        x = lerp(-hw, hw, u)
        y = lerp(waistY + 0.005, roofBotY - 0.005, v)
        z = lerp(-1.025, -0.845, v) - 0.016 * (1 - div(x, hw) ** 2)
        return [x, y, z]
    backlight = shell(K, body, glass, fn_6, Obj(nu=10, nv=4, thickness=0.008))
    backlight.name = f"{js_text(name)}.rearWindow"
    backlight.userData.nxNoOcclude = True
    backlight.userData.nxNoShadow = True

    # ── Visible Rich Interior: Dashboard (trimmed cleanly inside curved cowl/side walls, 0 mm exterior poke-through!), Dials & Steering Wheel
    K.roundedBox(body, paint, 0, 0.805, 0.525, 1.20, 0.140, 0.21, Obj(radius=0.024,
        segments=2)).name = f"{js_text(name)}.dashboard"
    for dx in [0.28, 0.44]:
        bezel = K.cyl(body, chrome, dx, 0.835, 0.418, 0.046, 0.018, 16)
        bezel.rotation.x = pi / 2
        bezel.name = f"{js_text(name)}.dialBezel"
        face = K.cyl(body, dialFace, dx, 0.835, 0.414, 0.039, 0.012, 16)
        face.rotation.x = pi / 2
        face.name = f"{js_text(name)}.dialFace"
    # C2: Steering wheel raised & moved forward to [0.36, 0.96, 0.34] so seated driver shins & thighs clear completely!
    wheelCenter = [0.36, 1.020, 0.400]
    K.rod(body, iron, [0.36, 0.805, 0.56], wheelCenter, 0.018, 10).name = f"{js_text(name)}.steeringColumn"
    swGroup = K.anchor(body, f"{js_text(name)}.steeringWheelGroup", wheelCenter[0], wheelCenter[1], wheelCenter[2])
    swGroup.rotation.x = 0.28
    swRim = K.ring(swGroup, rubber, 0, 0, 0, 0.178, 0.012, 28, 10)
    swRim.rotation.x = 0
    swRim.name = f"{js_text(name)}.steeringRim"
    swHub = K.cyl(swGroup, chrome, 0, 0, 0, 0.036, 0.034, 14)
    swHub.rotation.x = pi / 2
    swHub.name = f"{js_text(name)}.steeringHub"
    for i in range(3):
        a = div(i, 3) * tau - pi / 2
        K.rod(swGroup, chrome, [0, 0, 0], [0.172 * cos(a), 0.172 * sin(a), 0], 0.006,
            8).name = f"{js_text(name)}.steeringSpoke"
    steeringRimLAnchor = gripAnchor(K, swGroup, f"{js_text(name)}.steeringRimL", 0.178, 0, 0, "handle_grip")
    steeringRimRAnchor = gripAnchor(K, swGroup, f"{js_text(name)}.steeringRimR", -0.178, 0, 0, "handle_grip")
    K.rod(body, chrome, [0, floorY + 0.12, 0.28], [0.02, 0.66, 0.19], 0.007, 8).name = f"{js_text(name)}.gearStick"
    K.egg(body, rubber, 0.02, 0.675, 0.185, 0.020, 0.020, 0.020, 10).name = f"{js_text(name)}.gearKnob"

    # C2 & C1: Lowered seats (seatTopY = 0.420 m) with backrest solidly joined to cushion via steel recliner brackets!
    seatTopY = 0.420
    frontSeatZ = -0.06
    for sx, tag in [[0.36, "Driver"], [-0.36, "Passenger"]]:
        cushion(K, body, upholstery, [sx, seatTopY - 0.10, frontSeatZ], [0.50, 0.10, 0.46], Obj(radius=0.034,
            crown=0.008, tuft=Obj(nx=3, nz=1, depth=0.007),
            detail=1)).name = f"{js_text(name)}.seatCushion{js_text(tag)}"
        back = cushion(K, body, upholstery, [sx, seatTopY - 0.04, frontSeatZ - 0.19], [0.48, 0.54, 0.10],
            Obj(radius=0.032, crown=0.010, tuft=Obj(nx=3, nz=1, depth=0.007), detail=1))
        back.rotation.x = -0.18
        back.name = f"{js_text(name)}.seatBack{js_text(tag)}"
        for bs in [-0.20, 0.20]:
            K.box(body, iron, sx + bs, seatTopY - 0.04, frontSeatZ - 0.21, 0.022, 0.11,
                0.08).name = f"{js_text(name)}.seatRecliner{js_text(tag)}"
        K.boxOn(body, iron, sx, floorY, frontSeatZ, 0.38, 0.06, 0.36).name = f"{js_text(name)}.seatBase{js_text(tag)}"
    # C1: Rear bench inset cleanly to 0.96 m width (x in [-0.48, +0.48]) so rear tires NEVER clip rearBenchBack!
    cushion(K, body, upholstery, [0, 0.35, -0.68], [0.96, 0.12, 0.44], Obj(radius=0.038, crown=0.012, tuft=Obj(nx=4,
        nz=1, depth=0.008), detail=1)).name = f"{js_text(name)}.rearBenchCushion"
    rBack = cushion(K, body, upholstery, [0, 0.43, -0.87], [0.96, 0.52, 0.10], Obj(radius=0.034, crown=0.010,
        tuft=Obj(nx=4, nz=1, depth=0.008), detail=1))
    rBack.rotation.x = -0.20
    rBack.name = f"{js_text(name)}.rearBenchBack"
    K.boxOn(body, iron, 0, floorY, -0.68, 0.88, 0.06, 0.36).name = f"{js_text(name)}.rearBenchBase"

    # ── Chrome Bumpers, Radiator Grille, Headlamps, Taillamps & Bracketed Exhaust (C1!)
    for sz, tag in [[1, "Front"], [-1, "Rear"]]:
        bPts = curve([[-0.77, 0.39, sz * 1.84], [-0.72, 0.39, sz * 2.08], [0, 0.39, sz * 2.13], [0.72, 0.39, sz * 2.08],
            [0.77, 0.39, sz * 1.84]], 22)
        sweep(K, body, chrome, bPts, Obj(w=0.052, t=0.095, corner=0.55, segments=10,
            cap=0.016)).name = f"{js_text(name)}.bumper{js_text(tag)}"
        for ox in [-0.42, 0.42]:
            K.roundedBox(body, chrome, ox, 0.415, sz * 2.135, 0.044, 0.165, 0.068, Obj(radius=0.014,
                segments=2)).name = f"{js_text(name)}.overrider{js_text(tag)}"
            K.box(body, iron, ox, 0.39, sz * 1.98, 0.036, 0.040,
                0.28).name = f"{js_text(name)}.bumperStay{js_text(tag)}"

    K.roundedBox(body, iron, 0, 0.565, 2.015, 0.72, 0.22, 0.06, Obj(radius=0.025,
        segments=2)).name = f"{js_text(name)}.grilleRecess"
    K.roundedBox(body, chrome, 0, 0.565, 2.035, 0.76, 0.024, 0.045, Obj(radius=0.008,
        segments=2)).name = f"{js_text(name)}.grilleCenterBar"
    for i in range(-5, 5 + 1):
        K.box(body, chrome, i * 0.062, 0.565, 2.040, 0.014, 0.21, 0.024).name = f"{js_text(name)}.grilleSlat"

    for sx in [-1, 1]:
        hl = K.lathe(body, chrome, [[0, -0.04], [0.096, -0.04], [0.102, 0.02], [0.090, 0.055], [0, 0.055]], sx * 0.555,
            0.655, 1.985, 20)
        hl.rotation.x = pi / 2
        hl.name = f"{js_text(name)}.headlamp"
        lens = K.cyl(body, lampLens, sx * 0.555, 0.655, 2.042, 0.082, 0.014, 20)
        lens.rotation.x = pi / 2
        lens.name = f"{js_text(name)}.headlampLens"
        ind = K.cyl(body, amber, sx * 0.585, 0.505, 2.025, 0.026, 0.018, 12)
        ind.rotation.x = pi / 2
        ind.name = f"{js_text(name)}.turnIndicator"
        K.roundedBox(body, chrome, sx * 0.615, 0.655, -2.025, 0.072, 0.165, 0.055, Obj(radius=0.018,
            segments=2)).name = f"{js_text(name)}.taillampHousing"
        K.roundedBox(body, ruby, sx * 0.615, 0.655, -2.055, 0.052, 0.135, 0.024, Obj(radius=0.010,
            segments=2)).name = f"{js_text(name)}.taillampLens"
    # C1: Full exhaust pipe + silencer box + chassis hanger solidly attached under narrowed chassisPan (x = -0.32, 0 mm gap!).
    exh = K.cyl(body, chrome, -0.32, 0.235, -1.86, 0.024, 0.66, 12)
    exh.rotation.x = pi / 2
    exh.name = f"{js_text(name)}.exhaustPipe"
    muffler = K.cyl(body, iron, -0.32, 0.235, -1.52, 0.052, 0.34, 12)
    muffler.rotation.x = pi / 2
    muffler.name = f"{js_text(name)}.exhaustMuffler"
    K.box(body, iron, -0.32, 0.250, -1.52, 0.04, 0.06, 0.08).name = f"{js_text(name)}.exhaustHanger"
    markSubtreeNoBake(sprung)

    # ── Pure Mechanical Setters (Door Open 0..1, Wheel Roll, Ackermann Steer, Sprung Suspension D10!)
    maxDoorAngle = 60 * DEG
    def setDoorOpen(u, *_):
        assertFinite(u, "u", "parkedCar.setDoorOpen")
        t = clamp(u, 0, 1)
        driverDoor.rotation.y = -t * maxDoorAngle
    def setRoll(rad, *_):
        assertFinite(rad, "rad", "parkedCar.setRoll")
        for w in wheels:
            w.rotation.x = rad
    def setSteer(rad, *_):
        assertFinite(rad, "rad", "parkedCar.setSteer")
        a = clamp(rad, -0.58, 0.58)
        L = axleFrontZ - axleRearZ
        W = trackHalfX * 2
        tanA = math.tan(a)
        for item in frontSteerPivots:
            sx, hub = item.sx, item.hub
            if abs(tanA) < 1e-6:
                hub.rotation.y = 0
            else:
                denom = L - sx * 0.5 * W * tanA
                hub.rotation.y = math.atan(L * tanA / max(0.35, denom))
        swGroup.rotation.z = -a * 2.2
    def setSuspension(pitch=undefined, roll=undefined, heave=undefined, *_):
        if pitch is undefined:
            pitch = 0
        if roll is undefined:
            roll = 0
        if heave is undefined:
            heave = 0
        assertFinite(pitch, "pitch", "parkedCar.setSuspension")
        sprung.rotation.order = "YXZ"
        sprung.rotation.set(clamp(pitch, -0.10, 0.10), 0, clamp(roll, -0.12, 0.12))
        sprung.position.y = wheelR + clamp(heave, -0.05, 0.05)
    setDoorOpen(default(o.doorOpen, 0))
    if o.roll is not undefined:
        setRoll(o.roll)
    if o.steer is not undefined:
        setSteer(o.steer)

    # ── Named Anchors & Contract Interaction Frames ──────────────────────────
    driverSeatAnchor = K.anchor(body, f"{js_text(name)}.driverSeat", 0.36, seatTopY, frontSeatZ)
    passengerSeatAnchor = K.anchor(body, f"{js_text(name)}.passengerSeat", -0.36, seatTopY, frontSeatZ)
    doorHandleLAnchor = gripAnchor(K, driverDoor, f"{js_text(name)}.doorHandleL", drvHandleLocal[0], drvHandleLocal[1],
        drvHandleLocal[2], "handle_grip")
    doorHandleRAnchor = gripAnchor(K, body, f"{js_text(name)}.doorHandleR", -(bodyHalfW + 0.024), handleY, handleZ,
        "handle_grip")
    steeringWheelAnchor = gripAnchor(K, swGroup, f"{js_text(name)}.steeringWheel", 0, 0.178, 0, "handle_grip")
    roofAnchor = K.anchor(body, f"{js_text(name)}.roof", 0, roofTopY, -0.24)

    solids = [solidSpan("lowerBody", -bodyHalfW, bodyHalfW, 0, waistY, -2.14, 2.14), solidSpan("greenhouse", -roofHalfW,
        roofHalfW, waistY, roofTopY, -1.04, 0.62)]
    tagFurniture(g, merge(Obj(id=name, kind="parked_car", solids=solids, grounded=True), bodySpec(g,
        VEHICLE_VARIANTS["streetlamp.parked_car"])))
    tagAnchors(g, Obj(seat=Obj(node=body, at=[0.36, seatTopY, frontSeatZ], y=[0, 1, 0], z=[0, 0, 1], height=seatTopY,
        width=0.50, depth=0.46, sitters=1, legless=False, pitch=0.06, backPitch=0.18, backHeight=0.52, armHeight=None),
        hinge=[Obj(node=body, at=[bodyHalfW - 0.036, 0.36, doorFrontZ], x=[0, 0, -1], y=[0, 1, 0], z=[1, 0, 0], min=0,
        max=maxDoorAngle, width=doorLen, mass=26, inertia=7.4, name="driverDoor")], handle=[Obj(node=driverDoor,
        at=drvHandleLocal, y=[0, 0, -1], z=[1, 0, 0], kind="pull", motion="pull", arm=0.775, min=0, max=maxDoorAngle,
        radius=0.015, length=0.135, handPose="handle_grip", name="doorHandleL"), Obj(node=body,
        at=[-(bodyHalfW + 0.024), handleY, handleZ], y=[0, 0, -1], z=[-1, 0, 0], kind="pull", motion="pull", arm=0.775,
        min=0, max=maxDoorAngle, radius=0.015, length=0.135, handPose="handle_grip", name="doorHandleR")],
        grips=[makeGripFrame(swGroup, [0, 0.178, 0], Obj(y=[1, 0, 0], z=[0, 0, -1], radius=0.014, length=0.12, hands=2,
        handPose="handle_grip", name="steeringWheel")), *rimGrips(steeringRimLAnchor, steeringRimRAnchor, 0.012),
        barGrip(driverDoor, "doorHandleL", drvHandleLocal, [0, 0, -1], [0, 1, 0], 0.013, 0.135), barGrip(driverDoor,
        "doorPullInL", drvPullInLocal, [0, 0, 1], [0, 1, 0], 0.011, 0.115)]))

    return expose(g, Obj(setDoorOpen=setDoorOpen, setRoll=setRoll, setSteer=setSteer, setSuspension=setSuspension),
        Obj(driverSeat=driverSeatAnchor, passengerSeat=passengerSeatAnchor, doorHandleL=doorHandleLAnchor,
        doorHandleR=doorHandleRAnchor, doorPullInL=doorPullInLAnchor, steeringWheel=steeringWheelAnchor,
        steeringRimL=steeringRimLAnchor, steeringRimR=steeringRimRAnchor, roof=roofAnchor, wheels=wheels,
        sprung=sprung), Obj(era=[1950, None], length=4.28, width=1.66, height=roofTopY,
        wheelbase=axleFrontZ - axleRearZ, wheelRadius=wheelR, seatY=seatTopY))

# ═════════════════════════════════════════════════════════════════════════════
# 6. HORSE CARRIAGE (era: 1830 .. 1915 — Victorian Enclosed Brougham)
# ═════════════════════════════════════════════════════════════════════════════
def createHorseCarriage(K=undefined, parent=undefined, opts=undefined, *_):
    """1840s–Victorian enclosed single-horse brougham carriage with deep lacquered coach
    cabin, gold-leaf coachline moldings, recessed glazed doors & front window, velvet-tufted
    interior seat, elevated front coachman's box with brass lanterns, sculpted wrought-iron
    C-springs, staggered spoked wooden artillery wheels (`R_rear=0.54 m`, `R_front=0.41 m`)
    flush at `y = 0.000 m`, folding side step, front harness shafts, hinged coach doors
    (`setDoorOpen(0..1)`), steerable front forecarriage (`setSteer(rad)`), and wheel roll (`setRoll(rad)`).
    """
    if opts is undefined:
        opts = Obj()
    o = assertOpts(opts, "createHorseCarriage")
    assertHexOptional(o.color, "color", "createHorseCarriage")
    name = uid("HorseCarriage", o.name)
    g = seat(K.anchor(parent, name), o)

    lacquer = makeEnamelMaterial(K, o.color if truthy(o.color) else "#282129", "vehicle.carriage.lacquer",
        Obj(roughness=0.24, metalness=0.26, seed=149))
    trimWood = makeWoodPlankMaterial(K, "#5D3C22", "vehicle.carriage.wood", Obj(roughness=0.58, planks=4, seed=151))
    wheelWood = makeWoodPlankMaterial(K, "#7B502B", "vehicle.carriage.wheelWood", Obj(roughness=0.56, planks=4,
        seed=157))
    velvet = makeUpholsteryMaterial(K, "#6E2528", "vehicle.carriage.velvet", Obj(roughness=0.86, weave=True, seed=163))
    leather = makeUpholsteryMaterial(K, "#3B281E", "vehicle.carriage.leather", Obj(roughness=0.62, weave=False,
        seed=167))
    iron = K.m.castIron
    brass = K.m.brass
    glass = K.m.clearGlass
    lampGlow = K.m.gasGlow

    # Dimensions: rear wheels R=0.54 m at z=-0.94, front steerable wheels R=0.38 m at z=+1.14 (clears cabin at full lock!).
    rearR = 0.540
    frontR = 0.380
    rearZ = -0.940
    frontZ = 1.140
    trackHalfX = 0.745
    cabinHalfW = 0.620
    floorY = 0.640
    waistY = 1.240
    roofY = 2.160
    stepY = 0.340
    doorFrontZ = 0.260
    doorRearZ = -0.440
    doorLen = doorFrontZ - doorRearZ  # 0.70 m

    # Shared spoked artillery carriage wheel builder (exact outer radius R -> minY = 0.000 m!).
    def buildCarriageWheel(parentNode, R, spokes, tag):
        rimW = 0.044
        tireT = 0.014
        felloeT = 0.032
        addXAlignedLathe(K, parentNode, iron, [[R - tireT, -rimW / 2], [R, -rimW / 2], [R, rimW / 2], [R - tireT,
            rimW / 2], [R - tireT, -rimW / 2]], f"{js_text(name)}.tire{js_text(tag)}", 36)
        addXAlignedLathe(K, parentNode, wheelWood, [[R - tireT - felloeT, -rimW * 0.44], [R - tireT + 0.001,
            -rimW * 0.44], [R - tireT + 0.001, rimW * 0.44], [R - tireT - felloeT, rimW * 0.44], [R - tireT - felloeT,
            -rimW * 0.44]], f"{js_text(name)}.felloe{js_text(tag)}", 36)
        addXAlignedLathe(K, parentNode, lacquer, [[0, -0.075], [0.038, -0.075], [0.062, -0.040], [0.072, 0], [0.062,
            0.040], [0.038, 0.075], [0, 0.075]], f"{js_text(name)}.hub{js_text(tag)}", 18)
        addXAlignedLathe(K, parentNode, brass, [[0.036, -0.066], [0.046, -0.066], [0.046, -0.050], [0.036, -0.050],
            [0.036, -0.066]], f"{js_text(name)}.hubRing{js_text(tag)}", 16)
        addXAlignedLathe(K, parentNode, brass, [[0.036, 0.050], [0.046, 0.050], [0.046, 0.066], [0.036, 0.066], [0.036,
            0.050]], f"{js_text(name)}.hubRingOut{js_text(tag)}", 16)
        for i in irange(spokes):
            a = div(i, spokes) * tau
            r0 = 0.060
            r1 = R - tireT - felloeT + 0.005
            K.rod(parentNode, wheelWood, [0, r0 * sin(a), r0 * cos(a)], [0, r1 * sin(a), r1 * cos(a)], 0.011,
                8).name = f"{js_text(name)}.spoke{js_text(tag)}"

    # ── Undercarriage Perch, Rear Axle & C-Springs (D10: sprung coach cabin pivots at y=rearR!)
    sprung = K.dynamic(g, f"{js_text(name)}.sprung", 0, rearR, 0)
    body = K.anchor(sprung, f"{js_text(name)}.body", 0, -rearR, 0)

    rearAxle = K.cyl(g, iron, 0, rearR, rearZ, 0.024, trackHalfX * 2 + 0.08, 12)
    rearAxle.rotation.z = pi / 2
    rearAxle.name = f"{js_text(name)}.rearAxle"
    K.rod(g, iron, [0, rearR + 0.02, rearZ], [0, frontR + 0.14, frontZ], 0.026, 10).name = f"{js_text(name)}.perchBeam"
    # Rear & front iron cross-bolsters tying perchBeam & axles cleanly to the C-springs (C1: 0 mm gap!).
    K.box(g, iron, 0, frontR + 0.14, frontZ, 1.16, 0.045, 0.06).name = f"{js_text(name)}.frontSpringBolster"
    K.box(g, iron, 0, rearR + 0.02, rearZ, 1.16, 0.045, 0.06).name = f"{js_text(name)}.rearSpringBolster"

    # Sculpted wrought-iron C-springs fore & aft solidly tied into bolsters & sprung coach body!
    for sx in [-1, 1]:
        cx = sx * 0.56
        rearC = curve([[cx, rearR + 0.02, rearZ], [cx, 0.72, rearZ - 0.24], [cx, 1.08, rearZ - 0.30], [cx, 1.24,
            rearZ - 0.12], [cx, 1.16, rearZ + 0.06]], 16)
        sweep(K, g, iron, rearC, Obj(w=0.032, t=0.022, corner=0.3, segments=8)).name = f"{js_text(name)}.rearCSpring"
        K.rod(body, leather, [cx, 1.16, rearZ + 0.04], [cx, floorY + 0.12, -0.78], 0.016,
            8).name = f"{js_text(name)}.rearStrap"
        frontC = curve([[cx, frontR + 0.14, frontZ], [cx, 0.74, frontZ + 0.16], [cx, 1.02, frontZ + 0.12], [cx, 1.06,
            frontZ - 0.04]], 14)
        sweep(K, g, iron, frontC, Obj(w=0.028, t=0.020, corner=0.3, segments=8)).name = f"{js_text(name)}.frontCSpring"
        # C1: Leather/iron front suspension hanger connecting frontCSpring tip into driverBox side!
        K.rod(body, leather, [cx, 1.06, frontZ - 0.04], [sx * 0.44, 0.98, 0.84], 0.016,
            8).name = f"{js_text(name)}.frontStrap"

    # Rear wheels (dynamic, unsprung on g).
    rearWheels = []
    for sx, tag in [[1, "RL"], [-1, "RR"]]:
        wg = K.dynamic(g, f"{js_text(name)}.wheel{js_text(tag)}", sx * trackHalfX, rearR, rearZ)
        buildCarriageWheel(wg, rearR, 14, tag)
        markSubtreeNoBake(wg)
        rearWheels.append(wg)

    # Steerable front forecarriage (turns together with front axle, front wheels, fifthWheel & harness shafts!).
    forecarriage = K.dynamic(g, f"{js_text(name)}.forecarriage", 0, 0, frontZ)
    frontAxle = K.cyl(forecarriage, iron, 0, frontR, 0, 0.022, trackHalfX * 2 + 0.06, 12)
    frontAxle.rotation.z = pi / 2
    frontAxle.name = f"{js_text(name)}.frontAxle"
    # C1: Solid kingpin bolster column connecting frontAxle -> fifthWheel -> perchBeam (0 mm gap!).
    K.cyl(forecarriage, iron, 0, frontR + 0.08, 0, 0.042, 0.18, 12).name = f"{js_text(name)}.kingpinBolster"
    K.cyl(forecarriage, iron, 0, frontR + 0.10, 0, 0.24, 0.032, 20).name = f"{js_text(name)}.fifthWheel"
    frontWheels = []
    for sx, tag in [[1, "FL"], [-1, "FR"]]:
        wg = K.dynamic(forecarriage, f"{js_text(name)}.wheel{js_text(tag)}", sx * trackHalfX, frontR, 0)
        buildCarriageWheel(wg, frontR, 12, tag)
        markSubtreeNoBake(wg)
        frontWheels.append(wg)
    # Wooden front horse harness shafts + iron futchell brackets solidly mounted on frontAxle (C1: 0 mm gap!).
    withHorse = bool(o.withHorse) if o.withHorse is not undefined else True
    for sx in [-1, 1]:
        K.rod(forecarriage, iron, [sx * 0.44, frontR, 0], [sx * 0.44, frontR + 0.065, 0.04], 0.016,
            8).name = f"{js_text(name)}.shaftFutchell"
        shaftPts = curve([[sx * 0.44, frontR + 0.06, 0.04], [sx * 0.41, 0.68, 0.46], [sx * 0.37, 0.96, 1.00],
            [sx * 0.35, 1.12, 1.68]], 16)
        sweep(K, forecarriage, trimWood, shaftPts, Obj(w=0.036, t=0.038, corner=0.6, segments=10,
            cap=0.010)).name = f"{js_text(name)}.harnessShaft"
    K.rod(forecarriage, iron, [-0.42, 0.58, 0.28], [0.42, 0.58, 0.28], 0.014, 8).name = f"{js_text(name)}.whiffletree"

    # ── Sculpted Watertight Anatomical Victorian Draught Horse with Articulated 4-Segment Legs
    horseCoat = makeUpholsteryMaterial(K, o.horseColor or "#5B3721", "vehicle.carriage.horseCoat", Obj(roughness=0.66,
        weave=False, seed=179))
    horseMane = makeUpholsteryMaterial(K, "#1C1613", "vehicle.carriage.horseMane", Obj(roughness=0.86, weave=False,
        seed=181))
    horseHoofMat = makeUpholsteryMaterial(K, "#26211E", "vehicle.carriage.horseHoof", Obj(roughness=0.46, weave=False,
        seed=183))
    horseLegs = []
    horseRootGrp = None
    if withHorse:
        hGrp = K.dynamic(forecarriage, f"{js_text(name)}.horse", 0, 0, 1.56)
        horseRootGrp = hGrp

        # 1. Continuous lofted anatomical draught-horse torso (broad brisket/chest, prominent withers, saddle hollow,
        # deep barrel ribcage, tucked flank, rising muscular croup & rounded hindquarters).
        torsoStations = [Obj(z=-0.66, hw=0.145, yBot=1.24, yTop=1.45, ridge=0.008),  # buttocks / dock
Obj(z=-0.54, hw=0.260, yBot=1.07, yTop=1.53, ridge=0.012),  # muscular hindquarters
Obj(z=-0.40, hw=0.278, yBot=1.04, yTop=1.54, ridge=0.012),  # croup peak
Obj(z=-0.24, hw=0.242, yBot=1.06, yTop=1.48, ridge=0.010),  # tucked flank / loin
Obj(z=-0.04, hw=0.285, yBot=0.96, yTop=1.46, ridge=0.008),  # deep ribcage barrel & saddle hollow
Obj(z=0.18, hw=0.292, yBot=0.95, yTop=1.51, ridge=0.016),  # heart-girth rising to withers
Obj(z=0.34, hw=0.275, yBot=0.98, yTop=1.56, ridge=0.022),  # prominent muscular withers & shoulders
Obj(z=0.49, hw=0.245, yBot=1.04, yTop=1.44, ridge=0.014),  # broad chest / breast
Obj(z=0.60, hw=0.140, yBot=1.12, yTop=1.32, ridge=0.006),  # brisket point
]
        def sampleTorsoCross(zTarget):
            zc = clamp(zTarget, torsoStations[0].z, torsoStations[len(torsoStations) - 1].z)
            i0 = 0
            for i in range(len(torsoStations) - 1):
                if zc >= torsoStations[i].z and zc <= torsoStations[i + 1].z:
                    i0 = i
                    break
            a = torsoStations[i0]
            b = js_at(torsoStations, i0 + 1)
            f = clamp((zc - a.z) / max(1e-6, b.z - a.z), 0, 1)
            return Obj(z=zc, hw=lerp(a.hw, b.hw, f), yBot=lerp(a.yBot, b.yBot, f), yTop=lerp(a.yTop, b.yTop, f),
                ridge=lerp(a.ridge, b.ridge, f))
        def torsoSurfacePt(zTarget, th, outOffset=0):
            st = sampleTorsoCross(zTarget)
            cx = cos(th)
            sy = sin(th)
            midY = (st.yBot + st.yTop) * 0.5
            halfH = (st.yTop - st.yBot) * 0.5
            rx = cx * st.hw * (lerp(1.0, 0.88, sy * sy) if sy > 0 else lerp(1.0, 0.92, sy * sy))
            crest = st.ridge * sy ** 3 if sy > 0 else 0
            y = midY + sy * halfH + crest
            if abs(outOffset) < 1e-6:
                return [rx, y, st.z]
            dy = y - midY
            len_ = got if truthy(got := math.hypot(rx, dy)) else 1
            return [rx + rx / len_ * outOffset, y + dy / len_ * outOffset, st.z]
        def fn(u, v):
            idx = u * (len(torsoStations) - 1)
            i0 = min(len(torsoStations) - 2, math.floor(idx))
            f = idx - i0
            a = torsoStations[i0]
            b = js_at(torsoStations, i0 + 1)
            z = lerp(a.z, b.z, f)
            hw = lerp(a.hw, b.hw, f)
            yBot = lerp(a.yBot, b.yBot, f)
            yTop = lerp(a.yTop, b.yTop, f)
            ridge = lerp(a.ridge, b.ridge, f)
            th = v * tau
            cx = cos(th)
            sy = sin(th)
            midY = (yBot + yTop) * 0.5
            halfH = (yTop - yBot) * 0.5
            # Anatomical cross-section: gently flattened dorsal spine, fuller lower barrel, slight muscle contour!
            rx = cx * hw * (lerp(1.0, 0.88, sy * sy) if sy > 0 else lerp(1.0, 0.92, sy * sy))
            crest = ridge * sy ** 3 if sy > 0 else 0
            y = midY + sy * halfH + crest
            return [rx, y, z]
        loft(K, hGrp, horseCoat, fn, Obj(nu=26, nv=28)).name = f"{js_text(name)}.horseTorso"

        # 2. Sculpted muscular arched neck (deep crest on top, windpipe hollow below, tapering smoothly to poll).
        neckStations = [Obj(cx=0, y=1.28, z=0.38, rx=0.175, ry=0.245, tilt=0.35), Obj(cx=0, y=1.44, z=0.50, rx=0.145,
            ry=0.205, tilt=0.55), Obj(cx=0, y=1.62, z=0.61, rx=0.118, ry=0.165, tilt=0.72), Obj(cx=0, y=1.77, z=0.71,
            rx=0.095, ry=0.125, tilt=0.90), Obj(cx=0, y=1.86, z=0.79, rx=0.078, ry=0.095, tilt=1.05)]
        def fn_2(u, v):
            idx = u * (len(neckStations) - 1)
            i0 = min(len(neckStations) - 2, math.floor(idx))
            f = idx - i0
            a = neckStations[i0]
            b = js_at(neckStations, i0 + 1)
            cy = lerp(a.y, b.y, f)
            cz = lerp(a.z, b.z, f)
            rx = lerp(a.rx, b.rx, f)
            ry = lerp(a.ry, b.ry, f)
            tilt = lerp(a.tilt, b.tilt, f)
            th = v * tau
            sx = cos(th)
            sy = sin(th)
            # Taper top crest slightly narrower than windpipe base for true equine neck musculature!
            x = sx * rx * (lerp(1.0, 0.72, sy) if sy > 0 else 1.0)
            localUp = sy * ry
            return [x, cy + localUp * cos(tilt), cz - localUp * sin(tilt)]
        loft(K, hGrp, horseCoat, fn_2, Obj(nu=18, nv=22)).name = f"{js_text(name)}.horseNeck"

        # 3. Sculpted equine head (poll, forehead, rounded cheek/jowl, tapered nasal bridge, soft flared muzzle & nostrils!).
        headGrp = K.anchor(hGrp, f"{js_text(name)}.horseHead", 0, 1.85, 0.80)
        headGrp.rotation.x = 0.84  # graceful carriage-horse head carriage
        headStations = [Obj(z=-0.05, hw=0.068, yBot=-0.065, yTop=0.078),  # poll/occiput
Obj(z=0.06, hw=0.098, yBot=-0.105, yTop=0.095),  # broad forehead & rounded jowl/cheek
Obj(z=0.16, hw=0.086, yBot=-0.092, yTop=0.080),  # eye & tapering cheek
Obj(z=0.28, hw=0.060, yBot=-0.056, yTop=0.058),  # narrow nasal bridge
Obj(z=0.39, hw=0.064, yBot=-0.058, yTop=0.056),  # flared soft muzzle & nostril ridge
Obj(z=0.45, hw=0.044, yBot=-0.040, yTop=0.036),  # lips / chin
]
        def headSurfacePt(zTarget, th, outOffset=0):
            zc = clamp(zTarget, headStations[0].z, headStations[len(headStations) - 1].z)
            i0 = 0
            for i in range(len(headStations) - 1):
                if zc >= headStations[i].z and zc <= headStations[i + 1].z:
                    i0 = i
                    break
            a = headStations[i0]
            b = js_at(headStations, i0 + 1)
            f = clamp((zc - a.z) / max(1e-6, b.z - a.z), 0, 1)
            hw = lerp(a.hw, b.hw, f)
            yBot = lerp(a.yBot, b.yBot, f)
            yTop = lerp(a.yTop, b.yTop, f)
            sx = cos(th)
            sy = sin(th)
            midY = (yBot + yTop) * 0.5
            halfH = (yTop - yBot) * 0.5
            x = sx * hw * (lerp(1.0, 0.85, sy) if sy > 0 else 1.0)
            y = midY + sy * halfH
            if abs(outOffset) < 1e-6:
                return [x, y, zc]
            dy = y - midY
            len_ = got if truthy(got := math.hypot(x, dy)) else 1
            return [x + x / len_ * outOffset, y + dy / len_ * outOffset, zc]
        def fn_3(u, v):
            idx = u * (len(headStations) - 1)
            i0 = min(len(headStations) - 2, math.floor(idx))
            f = idx - i0
            a = headStations[i0]
            b = js_at(headStations, i0 + 1)
            z = lerp(a.z, b.z, f)
            hw = lerp(a.hw, b.hw, f)
            yBot = lerp(a.yBot, b.yBot, f)
            yTop = lerp(a.yTop, b.yTop, f)
            th = v * tau
            sx = cos(th)
            sy = sin(th)
            midY = (yBot + yTop) * 0.5
            halfH = (yTop - yBot) * 0.5
            return [sx * hw * (lerp(1.0, 0.85, sy) if sy > 0 else 1.0), midY + sy * halfH, z]
        loft(K, headGrp, horseCoat, fn_3, Obj(nu=18, nv=20)).name = f"{js_text(name)}.horseHeadMesh"

        # Sculpted wider cupped leaf-shaped equine ears, glossy dark eyes, nostrils & surface-hugging Victorian bridle!
        for sx_2 in [-1, 1]:
            # Closed 2-manifold cupped leaf ear: wide rounded pinna tapering to alert tip with forward-facing concave concha!
            def fn_4(u, v):
                s = lerp(-1, 1, v)  # -1 medial rim .. +1 lateral rim
                env = power(math.sin(clamp(u * 0.90 + 0.06, 0.04, 0.98) * pi), 0.72)
                halfW = 0.036 * env * lerp(1.05, 0.42, u) + 0.005 * (1 - u)
                cupDepth = 0.022 * math.sin(u * pi) * (1 - s * s)
                cx = sx_2 * (0.048 + 0.018 * math.sin(u * pi) - 0.008 * u * u)
                cy = lerp(0.038, 0.205, u)
                cz = 0.012 - 0.016 * math.sin(u * pi) + 0.010 * u
                yawEar = sx_2 * 0.36
                dx = s * halfW * cos(yawEar) - sx_2 * cupDepth * sin(abs(yawEar))
                dz = -sx_2 * s * halfW * sin(abs(yawEar)) - cupDepth * cos(yawEar)
                return [cx + dx, cy, cz + dz]
            earShell = shell(K, headGrp, horseCoat, fn_4, Obj(nu=12, nv=10, thickness=0.008))
            earShell.name = f"{js_text(name)}.horseEar"
            K.egg(headGrp, horseMane, sx_2 * 0.088, 0.030, 0.145, 0.014, 0.017, 0.022,
                10).name = f"{js_text(name)}.horseEye"
            K.egg(headGrp, horseMane, sx_2 * 0.048, 0.012, 0.395, 0.014, 0.016, 0.018,
                8).name = f"{js_text(name)}.horseNostril"
            # Leather carriage blinker & brass rosette + curved surface-hugging cheekpiece strap + brass bit ring!
            K.roundedBox(headGrp, leather, sx_2 * 0.102, 0.026, 0.155, 0.012, 0.095, 0.085, Obj(radius=0.004,
                segments=2)).name = f"{js_text(name)}.bridleBlinker"
            rosPt = headSurfacePt(0.048, 0.16 * pi if sx_2 > 0 else 0.84 * pi, 0.004)
            rosette = K.cyl(headGrp, brass, rosPt[0], rosPt[1], rosPt[2], 0.016, 0.010, 10)
            rosette.rotation.z = pi / 2
            rosette.name = f"{js_text(name)}.bridleRosette"
            cheekPts = []
            for i in range(10 + 1):
                f = div(i, 10)
                cz = lerp(0.030, 0.365, f)
                thSide = lerp(0.22 * pi, -0.06 * pi, f) if sx_2 > 0 else lerp(0.78 * pi, 1.06 * pi, f)
                cheekPts.append(headSurfacePt(cz, thSide, 0.005))
            sweep(K, headGrp, leather, cheekPts, Obj(w=0.014, t=0.010, corner=0.4,
                segments=6)).name = f"{js_text(name)}.bridleCheek"
            bitRing = K.ring(headGrp, brass, sx_2 * 0.072, -0.020, 0.370, 0.024, 0.005, 12, 6)
            bitRing.rotation.y = pi / 2
            bitRing.name = f"{js_text(name)}.bitRing"
        # Curved browband ending cleanly AT the brass rosettes/cheek straps (0 protruding ends!) & full cavesson noseband!
        browPts = []
        for i in range(14 + 1):
            th = lerp(0.16 * pi, 0.84 * pi, div(i, 14))
            browPts.append(headSurfacePt(0.048, th, 0.005))
        sweep(K, headGrp, leather, browPts, Obj(w=0.016, t=0.011, corner=0.4,
            segments=6)).name = f"{js_text(name)}.bridleBrowband"
        noseUpperPts = []
        for i in range(16 + 1):
            th = lerp(-0.14 * pi, 1.14 * pi, div(i, 16))
            noseUpperPts.append(headSurfacePt(0.305, th, 0.005))
        sweep(K, headGrp, leather, noseUpperPts, Obj(w=0.018, t=0.011, corner=0.4,
            segments=6)).name = f"{js_text(name)}.bridleNoseband"
        noseLowerPts = []
        for i in range(12 + 1):
            th = lerp(0.92 * pi, 2.08 * pi, div(i, 12))
            noseLowerPts.append(headSurfacePt(0.305, th, 0.005))
        sweep(K, headGrp, leather, noseLowerPts, Obj(w=0.015, t=0.010, corner=0.4,
            segments=6)).name = f"{js_text(name)}.bridleNosebandChin"
        # Flowing layered mane crest hugging arched neck + forelock tuft!
        manePts = curve([[0, 1.54, 0.30], [0, 1.66, 0.44], [0, 1.79, 0.56], [0, 1.90, 0.69], [0, 1.94, 0.78]], 14)
        sweep(K, hGrp, horseMane, manePts, Obj(w=[0.052, 0.064, 0.068, 0.060, 0.042], t=[0.065, 0.095, 0.105, 0.095,
            0.065], corner=0.65, segments=10, cap=0.016)).name = f"{js_text(name)}.horseMane"
        # Flowing sculpted S-curved horse tail arching from croup dock!
        tailPts = curve([[0, 1.44, -0.60], [0, 1.38, -0.74], [0, 1.16, -0.82], [0, 0.86, -0.84], [0, 0.60, -0.88]], 16)
        sweep(K, hGrp, horseMane, tailPts, Obj(w=[0.068, 0.088, 0.102, 0.092, 0.044], t=[0.072, 0.092, 0.108, 0.096,
            0.048], corner=0.85, segments=10, cap=0.018)).name = f"{js_text(name)}.horseTail"

        # 4. Four Articulated 4-Segment Equine Legs (Forelegs: shoulder->knee->fetlock->hoof; Hindlegs: hip->hock->fetlock->hoof!)
        # Each segment overlaps its parent/child joint sphere cleanly so auditLooseParts = 0 at rest & mid-trot!
        def buildHoof(hoofPiv, tag):
            # Sculpted flared angled wedge draught-horse hoof (coronet at y=0, flat sole at exact y=-0.095 m, angled dorsal wall!)
            hoofStations = [Obj(y=0.004, rx=0.046, rz=0.048, cz=0.000), Obj(y=-0.042, rx=0.052, rz=0.058, cz=0.010),
                Obj(y=-0.085, rx=0.059, rz=0.068, cz=0.020), Obj(y=-0.095, rx=0.058, rz=0.067, cz=0.020)]
            def fn(u, v):
                idx = u * (len(hoofStations) - 1)
                i0 = min(len(hoofStations) - 2, math.floor(idx))
                f = idx - i0
                a = hoofStations[i0]
                b = js_at(hoofStations, i0 + 1)
                th = v * tau
                return [cos(th) * lerp(a.rx, b.rx, f), lerp(a.y, b.y, f), lerp(a.cz, b.cz, f) + sin(th) * lerp(a.rz,
                    b.rz, f)]
            loft(K, hoofPiv, horseHoofMat, fn, Obj(nu=8, nv=16)).name = f"{js_text(name)}.horseHoof{js_text(tag)}"
            # Dark iron horseshoe rim embedded flush along bottom of hoof (minY = -0.095 m exact!).
            shoe = K.ring(hoofPiv, iron, 0, -0.089, 0.020, 0.054, 0.006, 14, 6)
            shoe.rotation.x = pi / 2
            shoe.name = f"{js_text(name)}.horseShoe{js_text(tag)}"

        legSpecs = [Obj(sx=1, z=0.45, rootY=1.252, L1=0.555, L2=0.485, isHind=False, pair=0, tag="FL"), Obj(sx=-1,
            z=0.45, rootY=1.252, L1=0.555, L2=0.485, isHind=False, pair=1, tag="FR"), Obj(sx=1, z=-0.48, rootY=1.285,
            L1=0.615, L2=0.495, isHind=True, pair=1, tag="RL"), Obj(sx=-1, z=-0.48, rootY=1.285, L1=0.615, L2=0.495,
            isHind=True, pair=0, tag="RR")]
        for sp in legSpecs:
            upperPiv = K.dynamic(hGrp, f"{js_text(name)}.horseUpperPiv{js_text(sp.tag)}", sp.sx * (0.162 if get(sp,
                "isHind") else 0.156), sp.rootY, sp.z)
            upperPiv.rotation.order = "ZYX"
            # Muscular shoulder/forearm (foreleg) or thigh/stifle/gaskin (hindleg)!
            if not get(sp, "isHind"):
                K.egg(upperPiv, horseCoat, 0, -0.09, 0.005, 0.096, 0.165, 0.118,
                    14).name = f"{js_text(name)}.horseShoulder{js_text(sp.tag)}"
                K.cyl(upperPiv, horseCoat, 0, -sp.L1 * 0.53, 0, 0.046, sp.L1 + 0.04, 12,
                    0.088).name = f"{js_text(name)}.horseForearm{js_text(sp.tag)}"
            else:
                K.egg(upperPiv, horseCoat, 0, -0.11, 0.015, 0.110, 0.195, 0.140,
                    14).name = f"{js_text(name)}.horseThigh{js_text(sp.tag)}"
                K.cyl(upperPiv, horseCoat, 0, -sp.L1 * 0.53, 0, 0.048, sp.L1 + 0.04, 12,
                    0.102).name = f"{js_text(name)}.horseGaskin{js_text(sp.tag)}"
            # Mid joint pivot: knee/carpus (foreleg) or prominent angular hock/tarsus (hindleg)!
            midPiv = K.dynamic(upperPiv, f"{js_text(name)}.horseMidPiv{js_text(sp.tag)}", 0, -sp.L1, 0)
            if not get(sp, "isHind"):
                K.egg(midPiv, horseCoat, 0, 0, 0.006, 0.044, 0.054, 0.050,
                    10).name = f"{js_text(name)}.horseKnee{js_text(sp.tag)}"
            else:
                # Distinctive prominent rear point-of-hock!
                K.egg(midPiv, horseCoat, 0, 0.01, -0.018, 0.046, 0.064, 0.060,
                    10).name = f"{js_text(name)}.horseHock{js_text(sp.tag)}"
            # Slender tapered cannon bone down to fetlock!
            K.cyl(midPiv, horseCoat, 0, -sp.L2 * 0.5, 0, 0.029, sp.L2 + 0.05, 12,
                0.038).name = f"{js_text(name)}.horseCannon{js_text(sp.tag)}"
            # Fetlock & angled sloping pastern + draught-horse feathering tuft!
            fetlockPiv = K.dynamic(midPiv, f"{js_text(name)}.horseFetlockPiv{js_text(sp.tag)}", 0, -sp.L2, 0)
            K.egg(fetlockPiv, horseCoat, 0, 0, -0.004, 0.037, 0.040, 0.042,
                10).name = f"{js_text(name)}.horseFetlock{js_text(sp.tag)}"
            K.egg(fetlockPiv, horseMane, 0, -0.032, -0.024, 0.030, 0.046, 0.026,
                8).name = f"{js_text(name)}.horseFeather{js_text(sp.tag)}"
            K.rod(fetlockPiv, horseCoat, [0, 0, 0], [0, -0.125, 0.035], 0.031,
                10).name = f"{js_text(name)}.horsePastern{js_text(sp.tag)}"
            # Flared angled wedge hoof pivot (counter-rotated so sole sits flat on y = 0.000 m & rolls over toe at push-off!)
            hoofPiv = K.dynamic(fetlockPiv, f"{js_text(name)}.horseHoofPiv{js_text(sp.tag)}", 0, -0.125, 0.035)
            hoofPiv.rotation.order = "XYZ"
            buildHoof(hoofPiv, sp.tag)
            markSubtreeNoBake(upperPiv)
            horseLegs.append(Obj(upperPiv=upperPiv, midPiv=midPiv, fetlockPiv=fetlockPiv, hoofPiv=hoofPiv, sx=sp.sx,
                rootY=sp.rootY, rootZ=sp.z, L1=sp.L1, L2=sp.L2, isHind=get(sp, "isHind"), pair=sp.pair,
                restDz=-0.10 if get(sp, "isHind") else 0.00))

        # 5. Leather Draught Harness: Padded Collar + Brass Hames, Exact-Contour Saddle Pad & Complete Belly Girth,
        # Dorsal Crupper, Hindquarters Breeching, Curved Hip Straps, Tugs, Traces & Reins (0% buried in coat!).
        collarRing = K.ring(hGrp, leather, 0, 1.34, 0.45, 0.252, 0.050, 20, 10)
        collarRing.rotation.x = 0.48
        collarRing.name = f"{js_text(name)}.horseCollar"
        hamesRing = K.ring(hGrp, brass, 0, 1.35, 0.46, 0.264, 0.011, 20, 8)
        hamesRing.rotation.x = 0.48
        hamesRing.name = f"{js_text(name)}.horseHames"
        # Upper padded harness saddle sitting cleanly proud (+5 mm) atop exact outer lofted ribcage contour at z = 0.04!
        saddlePadPts = []
        for i in range(20 + 1):
            th = lerp(-0.10 * pi, 1.10 * pi, div(i, 20))
            saddlePadPts.append(torsoSurfacePt(0.04, th, 0.006))
        sweep(K, hGrp, leather, saddlePadPts, Obj(w=0.072, t=0.020, corner=0.45,
            segments=8)).name = f"{js_text(name)}.horseSaddlePad"
        # Complete closed belly girth cinching cleanly all the way underneath the horse's barrel (overlapping pad sides!).
        girthPts = []
        for i in range(20 + 1):
            th = lerp(0.94 * pi, 2.06 * pi, div(i, 20))
            girthPts.append(torsoSurfacePt(0.04, th, 0.006))
        sweep(K, hGrp, leather, girthPts, Obj(w=0.044, t=0.016, corner=0.4,
            segments=8)).name = f"{js_text(name)}.horseBellyGirth"
        # Dorsal crupper back strap hugging the exact spine from saddle pad (z=0.04) over loin & croup to tail dock (-0.64)!
        crupperPts = []
        for i in range(16 + 1):
            cz = lerp(0.04, -0.635, div(i, 16))
            crupperPts.append(torsoSurfacePt(cz, pi / 2, 0.006))
        sweep(K, hGrp, leather, crupperPts, Obj(w=0.030, t=0.016, corner=0.4,
            segments=6)).name = f"{js_text(name)}.horseCrupper"
        # Smooth C2 breeching rump strap wrapping cleanly around buttocks & clear of moving thighs, curving onto wooden carriage shafts!
        breechCtrl = [[-0.358, 1.070, -0.16],  # anchored solidly onto right carriage shaft!
# smooth crest wrapping behind buttocks below tail dock, clear of hind thighs!
[-0.295, 1.210, -0.28], [-0.318, 1.265, -0.46], [-0.328, 1.290, -0.60], [0.000, 1.310, -0.720],
# anchored solidly onto left carriage shaft!
[0.328, 1.290, -0.60], [0.318, 1.265, -0.46], [0.295, 1.210, -0.28], [0.358, 1.070, -0.16],
]
        sweep(K, hGrp, leather, curve(breechCtrl, 26), Obj(w=0.022, t=0.038, corner=0.4,
            segments=8)).name = f"{js_text(name)}.horseBreeching"
        for sx in [-1, 1]:
            # Leather breeching-staple loop cinching breeching holdback cleanly onto wooden shaft!
            bLoop = K.ring(hGrp, leather, sx * 0.358, 1.070, -0.16, 0.024, 0.008, 12, 6)
            bLoop.name = f"{js_text(name)}.breechingShaftLoop"
            # Curved hip straps draping smoothly over the croup coat from crupper straight down to the breeching strap (<= 2 mm gap!).
            hipStrapPts = []
            for i in range(10 + 1):
                f = div(i, 10)
                th = lerp(pi * 0.5, 0.02, f) if sx > 0 else lerp(pi * 0.5, pi - 0.02, f)
                hipStrapPts.append(torsoSurfacePt(-0.44, th, 0.008))
            hipStrapPts.append([sx * 0.320, 1.262, -0.44])
            sweep(K, hGrp, leather, hipStrapPts, Obj(w=0.024, t=0.014, corner=0.4,
                segments=6)).name = f"{js_text(name)}.horseHipStrap"
            tugAnchor = torsoSurfacePt(0.04, 0.0 if sx > 0 else pi, 0.006)
            K.rod(hGrp, leather, tugAnchor, [sx * 0.35, 1.11, 0.04], 0.018, 8).name = f"{js_text(name)}.harnessTug"
            K.rod(hGrp, leather, [sx * 0.27, 1.26, 0.42], [sx * 0.36, 0.58, -1.28], 0.012,
                8).name = f"{js_text(name)}.harnessTrace"
            reinPts = curve([[sx * 0.072, 1.59, 1.06], [sx * 0.16, 1.54, 0.46], [sx * 0.18, 1.58, -0.50], [sx * 0.16,
                1.78, -1.50]], 16)
            sweep(K, hGrp, leather, reinPts, Obj(w=0.012, t=0.008, corner=0.4,
                segments=6)).name = f"{js_text(name)}.horseRein{"L" if sx > 0 else "R"}"
    markSubtreeNoBake(forecarriage)

    # ── Enclosed Lacquered Brougham Coach Cabin (Inside Sprung Body!) ────────
    K.roundedBox(body, trimWood, 0, floorY, -0.24, cabinHalfW * 2, 0.06, 1.36, Obj(radius=0.012,
        segments=2)).name = f"{js_text(name)}.cabinFloor"
    K.roundedBox(body, lacquer, 0, (floorY + roofY) * 0.5, -0.90, cabinHalfW * 2, roofY - floorY, 0.08,
        Obj(radius=0.020, segments=2)).name = f"{js_text(name)}.rearWall"
    K.roundedBox(body, lacquer, 0, (floorY + waistY) * 0.5, 0.44, cabinHalfW * 2, waistY - floorY, 0.07,
        Obj(radius=0.015, segments=2)).name = f"{js_text(name)}.frontLowerWall"
    for sx in [-1, 1]:
        K.box(body, lacquer, sx * (cabinHalfW - 0.06), (waistY + roofY) * 0.5, 0.44, 0.12, roofY - waistY,
            0.07).name = f"{js_text(name)}.frontPillar"
        K.roundedBox(body, lacquer, sx * (cabinHalfW - 0.035), (floorY + roofY) * 0.5, -0.67, 0.07, roofY - floorY,
            0.48, Obj(radius=0.012, segments=2)).name = f"{js_text(name)}.rearQuarterPanel"
        K.roundedBox(body, lacquer, sx * (cabinHalfW - 0.035), (floorY + roofY) * 0.5, 0.35, 0.07, roofY - floorY, 0.20,
            Obj(radius=0.012, segments=2)).name = f"{js_text(name)}.frontJamb"
        K.box(body, brass, sx * (cabinHalfW + 0.004), waistY, -0.67, 0.010, 0.022,
            0.48).name = f"{js_text(name)}.coachlineRear"
        K.box(body, brass, sx * (cabinHalfW + 0.004), waistY, 0.35, 0.010, 0.022,
            0.20).name = f"{js_text(name)}.coachlineFront"
        K.rod(body, brass, [sx * (cabinHalfW + 0.028), 1.12, doorRearZ - 0.04], [sx * (cabinHalfW + 0.028), 1.48,
            doorRearZ - 0.04], 0.011, 8).name = f"{js_text(name)}.grabRail"
        for gy in [1.12, 1.48]:
            K.rod(body, brass, [sx * cabinHalfW, gy, doorRearZ - 0.04], [sx * (cabinHalfW + 0.028), gy,
                doorRearZ - 0.04], 0.009, 6).name = f"{js_text(name)}.grabBracket"
        K.roundedBox(body, iron, sx * (cabinHalfW + 0.16), stepY, -0.09, 0.24, 0.028, 0.36, Obj(radius=0.005,
            segments=2)).name = f"{js_text(name)}.boardStep"
        for dz in [-0.15, 0.15]:
            K.rod(body, iron, [sx * (cabinHalfW - 0.04), floorY - 0.02, -0.09 + dz], [sx * (cabinHalfW + 0.14), stepY,
                -0.09 + dz], 0.011, 8).name = f"{js_text(name)}.stepHanger"
    K.box(body, lacquer, 0, roofY - 0.08, 0.44, cabinHalfW * 2, 0.16, 0.07).name = f"{js_text(name)}.frontHeader"
    frontGlass = K.box(body, glass, 0, (waistY + roofY - 0.14) * 0.5, 0.44, cabinHalfW * 2 - 0.22,
        roofY - waistY - 0.12, 0.010)
    frontGlass.name = f"{js_text(name)}.frontGlass"
    frontGlass.userData.nxNoOcclude = True
    frontGlass.userData.nxNoShadow = True

    coachRoof = cushion(K, body, lacquer, [0, roofY - 0.02, -0.23], [cabinHalfW * 2 + 0.08, 0.078, 1.44],
        Obj(radius=0.032, crown=0.042, detail=1))
    coachRoof.name = f"{js_text(name)}.coachRoof"

    passSeatY = floorY + 0.420  # 1.060 m above ground (0.42 m above cabin floor)
    cushion(K, body, velvet, [0, passSeatY - 0.11, -0.60], [cabinHalfW * 2 - 0.16, 0.12, 0.46], Obj(radius=0.034,
        crown=0.012, tuft=Obj(nx=4, nz=1, depth=0.008), detail=1)).name = f"{js_text(name)}.passengerBench"
    cushion(K, body, velvet, [0, passSeatY + 0.00, -0.82], [cabinHalfW * 2 - 0.16, 0.54, 0.11], Obj(radius=0.032,
        crown=0.010, tuft=Obj(nx=4, nz=2, depth=0.008), detail=1)).name = f"{js_text(name)}.passengerBack"
    K.boxOn(body, trimWood, 0, floorY, -0.62, cabinHalfW * 2 - 0.18, passSeatY - floorY - 0.10,
        0.44).name = f"{js_text(name)}.seatPedestal"

    # ── Hinged Coach Doors (+X & -X, Articulated via setDoorOpen(0..1)) ──────
    coachDoors = []
    doorHandleLNode = None
    doorHandleRNode = None
    doorPullInLNode = None
    handleYLocal = waistY - 0.06 - floorY
    for sx, tag in [[1, "L"], [-1, "R"]]:
        hingeNode = K.dynamic(body, f"{js_text(name)}.door{js_text(tag)}", sx * (cabinHalfW - 0.035), floorY,
            doorFrontZ)
        K.roundedBox(hingeNode, lacquer, 0, (waistY - floorY) * 0.5, -doorLen * 0.5, 0.068, waistY - floorY, doorLen,
            Obj(radius=0.010, segments=2)).name = f"{js_text(name)}.doorPanel{js_text(tag)}"
        K.box(hingeNode, brass, sx * 0.038, waistY - floorY, -doorLen * 0.5, 0.010, 0.022,
            doorLen - 0.02).name = f"{js_text(name)}.doorCoachline{js_text(tag)}"
        K.box(hingeNode, velvet, -sx * 0.034, (waistY - floorY) * 0.5, -doorLen * 0.5, 0.016, waistY - floorY - 0.08,
            doorLen - 0.08).name = f"{js_text(name)}.doorCard{js_text(tag)}"
        K.box(hingeNode, lacquer, 0, (waistY + roofY) * 0.5 - floorY, -0.04, 0.056, roofY - waistY - 0.04,
            0.07).name = f"{js_text(name)}.doorStileF{js_text(tag)}"
        K.box(hingeNode, lacquer, 0, (waistY + roofY) * 0.5 - floorY, -doorLen + 0.04, 0.056, roofY - waistY - 0.04,
            0.07).name = f"{js_text(name)}.doorStileR{js_text(tag)}"
        K.box(hingeNode, lacquer, 0, roofY - floorY - 0.05, -doorLen * 0.5, 0.056, 0.08,
            doorLen).name = f"{js_text(name)}.doorTopRail{js_text(tag)}"
        dGlass = K.box(hingeNode, glass, 0, (waistY + roofY - 0.06) * 0.5 - floorY, -doorLen * 0.5, 0.008,
            roofY - waistY - 0.12, doorLen - 0.12)
        dGlass.name = f"{js_text(name)}.doorGlass{js_text(tag)}"
        dGlass.userData.nxNoOcclude = True
        dGlass.userData.nxNoShadow = True
        hLocal = [sx * 0.056, handleYLocal, -doorLen + 0.12]
        K.rod(hingeNode, brass, [sx * 0.030, hLocal[1], hLocal[2]], hLocal, 0.009,
            8).name = f"{js_text(name)}.handleStem{js_text(tag)}"
        K.rod(hingeNode, brass, hLocal, [hLocal[0], hLocal[1] - 0.095, hLocal[2]], 0.011,
            8).name = f"{js_text(name)}.handleGrip{js_text(tag)}"
        anchor = gripAnchor(K, hingeNode, f"{js_text(name)}.doorHandle{js_text(tag)}", hLocal[0], hLocal[1] - 0.045,
            hLocal[2], "handle_grip")
        if sx > 0:
            doorHandleLNode = anchor
            # Visible brass interior coach door pull bar inboard of doorCardL!
            pullInLoc = [-0.068, handleYLocal - 0.04, -doorLen * 0.34]
            K.roundedBox(hingeNode, brass, pullInLoc[0], pullInLoc[1], pullInLoc[2], 0.018, 0.020, 0.135,
                Obj(radius=0.005, segments=2)).name = f"{js_text(name)}.doorPullMeshL"
            for dz in [-0.052, 0.052]:
                K.box(hingeNode, brass, pullInLoc[0] + 0.018, pullInLoc[1], pullInLoc[2] + dz, 0.036, 0.018,
                    0.018).name = f"{js_text(name)}.doorPullPostL"
            doorPullInLNode = gripAnchor(K, hingeNode, f"{js_text(name)}.doorPullInL", pullInLoc[0], pullInLoc[1],
                pullInLoc[2], "handle_grip")
        else:
            doorHandleRNode = anchor
        coachDoors.append(Obj(sx=sx, node=hingeNode, handleLocal=[hLocal[0], hLocal[1] - 0.045, hLocal[2]]))

    # ── Elevated Coachman's Front Box Seat & Twin Brass Coach Lanterns (C1: solidly joined to cabin!)
    driverSeatY = 1.560
    K.roundedBox(body, lacquer, 0, 1.16, 0.69, 0.96, 0.58, 0.54, Obj(radius=0.020,
        segments=2)).name = f"{js_text(name)}.driverBox"
    cushion(K, body, leather, [0, driverSeatY - 0.13, 0.74], [0.92, 0.13, 0.42], Obj(radius=0.028, crown=0.012,
        detail=1)).name = f"{js_text(name)}.driverCushion"
    K.roundedBox(body, leather, 0, 1.36, 1.37, 0.94, 0.46, 0.045, Obj(radius=0.010,
        segments=2)).name = f"{js_text(name)}.splashboard"
    K.roundedBox(body, trimWood, 0, 1.14, 1.15, 0.92, 0.045, 0.48, Obj(radius=0.006,
        segments=2)).name = f"{js_text(name)}.footboard"
    for sx in [-1, 1]:
        lx = sx * 0.62
        ly = 1.58
        lz = 0.74
        K.rod(body, brass, [sx * 0.46, 1.42, lz], [lx, ly - 0.10, lz], 0.011, 8).name = f"{js_text(name)}.lanternArm"
        K.cyl(body, brass, lx, ly - 0.12, lz, 0.032, 0.08, 10, 0.052).name = f"{js_text(name)}.lanternTail"
        K.box(body, brass, lx, ly, lz, 0.11, 0.16, 0.11).name = f"{js_text(name)}.lanternFrame"
        K.box(body, lampGlow, lx, ly, lz + 0.056, 0.082, 0.12, 0.012).name = f"{js_text(name)}.lanternLens"
        K.lathe(body, brass, [[0, 0.08], [0.068, 0.08], [0.052, 0.125], [0.024, 0.165], [0, 0.185]], lx, ly, lz,
            12).name = f"{js_text(name)}.lanternCap"
    markSubtreeNoBake(sprung)

    # ── Pure Mechanical Setters ──────────────────────────────────────────────
    maxDoorAngle = 98 * DEG
    def setDoorOpen(u, *_):
        assertFinite(u, "u", "horseCarriage.setDoorOpen")
        t = clamp(u, 0, 1)
        for item in coachDoors:
            sx, node = item.sx, item.node
            node.rotation.y = -sx * t * maxDoorAngle
    def setSteer(rad, *_):
        assertFinite(rad, "rad", "horseCarriage.setSteer")
        forecarriage.rotation.y = clamp(rad, -0.52, 0.52)
    # Articulated 2-beat collected working diagonal trot IK (FL+RR paired, FR+RL paired):
    # - Realistic collected working trot stride 1.84 m (~1.52 Hz at 2.8 m/s, 42.5% stance -> 0.782 m stance span)
    # with 1.08 m front-to-hind hoof spacing -> 0.0 mm ipsilateral leg overlap across 100% of stride!
    # - Inverted-pendulum body vault: straight anatomical front knees (<= 16 deg standing, <= 20 deg mid-stance!).
    # - Smooth stateless stopSettle (0..1) steps each diagonal pair cleanly into square standing (0 1-frame drops/jumps!).
    # - Exact curved-path lateral arc compensation (curvature + dSteerDs) keeps planted hooves locked on bends!
    def setHorseGait(travelDistM=undefined, speed=undefined, gaitOpts=None, *_):
        if travelDistM is undefined:
            travelDistM = 0
        if speed is undefined:
            speed = 0
        assertFinite(travelDistM, "travelDistM", "horseCarriage.setHorseGait")
        if not horseRootGrp or len(horseLegs) == 0:
            return
        strideLen = 1.84  # collected working trot (~1.52 Hz at 2.8 m/s)
        stanceFrac = 0.425  # 42.5% stance -> 0.782 m stance span, brief authentic suspension, 0% front-vs-hind overlap!
        stanceSpan = strideLen * stanceFrac  # 0.782 m
        stanceHalf = stanceSpan * 0.5  # 0.391 m
        s = max(0, travelDistM)
        stopSettle = clamp(default(get(gaitOpts, "stopSettle"), 0), 0, 1)
        curvature = gaitOpts.curvature if is_finite(get(gaitOpts, "curvature")) else 0
        yawNow = gaitOpts.yaw if is_finite(get(gaitOpts, "yaw")) else 0
        yawAt = gaitOpts.yawAt if callable(get(gaitOpts, "yawAt")) else None
        steer = gaitOpts.steer if is_finite(get(gaitOpts, "steer")) else 0
        steerAt = gaitOpts.steerAt if callable(get(gaitOpts, "steerAt")) else None
        dSteerDs = gaitOpts.dSteerDs if is_finite(get(gaitOpts, "dSteerDs")) else 0
        def minJerkLocal(x):
            c = clamp(x, 0, 1)
            return c * c * c * (10 + c * (-15 + 6 * c))
        def cosEaseLocal(x):
            c = clamp(x, 0, 1)
            return 0.5 - 0.5 * cos(pi * c)
        settleEnv = 1 - cosEaseLocal(stopSettle)

        # Inverted-pendulum trot vault: straight supporting front knees at mid-stance (-4 mm drop),
        # dipping smoothly to -44 mm at touchdown/push-off extremes so limbs reach comfortably without overextension!
        startEnv = minJerkLocal(clamp(s / 0.28, 0, 1))
        bodyY = 0
        if s > 1e-5:
            if s <= stanceHalf:
                bodyY = -0.046 * minJerkLocal(s / stanceHalf)
            else:
                uCycle = rem(rem((s - stanceHalf) / strideLen, 1) + 1, 1)
                loadWave = sin(tau * (uCycle - stanceFrac * 0.5)) ** 2  # 0 at mid-stance, 1 at extremes!
                bodyY = -(0.004 + 0.044 * loadWave) * startEnv
            bodyY *= settleEnv
        # True spring-mass equine trot trunk oscillation: lowest at mid-stance (-38 mm) under peak limb load,
        # highest around push-off / suspension (-14 mm), while limb roots compensate cleanly so knee angles stay straight!
        trunkY = 0
        if s > 1e-5:
            uT = (s - stanceHalf) / strideLen
            wave = -0.026 - 0.012 * cos(2 * tau * (uT - stanceFrac * 0.5))
            trunkY = wave * minJerkLocal(clamp(s / stanceHalf, 0, 1)) * settleEnv
        horseRootGrp.position.y = trunkY

        for leg in horseLegs:
            zOff = 0
            yLift = 0
            thH = 0
            thP = 0

            if s > 1e-5:
                if s <= stanceHalf:
                    # Clean planted starting half-step: Pair 0 stays pinned at world s=0 (dz/ds = -1.0!),
                    # Pair 1 lifts steeply off y=0 FIRST while pinned at world s=0, swings forward, and lands at +stanceHalf!
                    uStart = s / stanceHalf
                    if leg.pair == 0:
                        zOff = -s
                        yLift = 0
                        rollU = clamp((uStart - 0.32) / 0.68, 0, 1)
                        rollS = rollU * rollU * (3 - 2 * rollU)
                        thH = 0.60 * rollS
                        thP = 0.50 * rollS
                    else:
                        uz = clamp((uStart - 0.08) / 0.84, 0, 1)
                        sMJ = minJerkLocal(uz)
                        zOff = lerp(-s, stanceHalf, sMJ)
                        yLift = 0.110 * power(sin(pi * uStart), 0.55)
                        thP = lerp(0.16, -0.16, uStart) * sin(pi * uStart)
                        thH = 0.10 * sin(pi * uStart)
                else:
                    # Full collected working trot: Pair 1 starts stance at s = stanceHalf (p = 0), Pair 0 starts 0.5 cycles later!
                    phaseOffset = 0 if leg.pair == 1 else 0.5
                    p = rem(rem((s - stanceHalf) / strideLen + phaseOffset, 1) + 1, 1)
                    if p <= stanceFrac:
                        zOff = stanceHalf - p * strideLen
                        yLift = 0
                        uSt = p / stanceFrac
                        if uSt < 0.25:
                            wTd = 1 - uSt / 0.25
                            thP = -0.18 * wTd * wTd
                            thH = 0
                        elif uSt > 0.52:
                            uPo = (uSt - 0.52) / 0.48
                            sPo = uPo * uPo * (3 - 2 * uPo)
                            thH = 0.62 * sPo
                            thP = 0.52 * sPo
                    else:
                        uSw = div(p - stanceFrac, 1 - stanceFrac)
                        uz = clamp((uSw - 0.06) / 0.88, 0, 1)
                        sMJ = minJerkLocal(uz)
                        zOff = lerp(-stanceHalf, stanceHalf, sMJ)
                        yLift = 0.118 * power(sin(pi * uSw), 0.55)
                        wOut = power(1 - uSw, 2.2)
                        wIn = power(uSw, 2.2)
                        thH = max(0, 0.62 * wOut + 0.12 * sin(pi * uSw) * (1 - wIn))
                        thP = 0.52 * wOut - 0.18 * wIn + 0.16 * sin(pi * uSw) * (1 - wIn)

            # Smooth stop-settle (0..1 over ~1.30 s, ~0.65 s per pair): lower any raised hoof smoothly & step each diagonal pair to square standing!
            if stopSettle > 1e-5:
                zRaw = zOff
                yRaw = yLift
                if leg.pair == 0:
                    w0 = cosEaseLocal(clamp(stopSettle / 0.50, 0, 1))
                    zOff = lerp(zRaw, 0, w0)
                    stepArc = 0.042 * sin(pi * w0) ** 2 if abs(zRaw) > 0.03 else 0
                    yLift = lerp(yRaw, 0, w0) + stepArc
                    thH = lerp(thH, 0, w0)
                    thP = lerp(thP, 0, w0)
                else:
                    # If pair 1 was airborne at halt, set it down gently during [0..0.35], then step square during [0.50..1.00]!
                    wLand = cosEaseLocal(clamp(stopSettle / 0.35, 0, 1))
                    w1 = cosEaseLocal(clamp((stopSettle - 0.50) / 0.50, 0, 1))
                    zOff = lerp(zRaw, 0, w1)
                    yLanded = lerp(yRaw, 0, wLand)
                    stepArc = 0.042 * sin(pi * w1) ** 2 if abs(zRaw) > 0.03 else 0
                    yLift = lerp(yLanded, 0, w1) + stepArc
                    thH = lerp(thH, 0, max(wLand * (1 if yRaw > 0.005 else 0), w1))
                    thP = lerp(thP, 0, max(wLand * (1 if yRaw > 0.005 else 0), w1))
                if stopSettle >= 0.999:
                    zOff = 0
                    yLift = 0
                    thH = 0
                    thP = 0

            # Subtle physiological scapula/pelvis fore-aft glide + vertical spring decoupling so limbs keep exact straight-knee path!
            rootZShift = clamp(zOff * 0.16, -0.068, 0.068)
            leg.upperPiv.position.z = leg.rootZ + rootZShift
            leg.upperPiv.position.y = leg.rootY + bodyY - trunkY

            # Exact reverse-hoof & reverse-pastern kinematics so planted toe/sole stays pinned at y = 0.000 m & dz/ds = -1.0000!
            # Outer/inner turn radius factor cancels lateral track speed difference on bends!
            zOffTrack = zOff * (1 - leg.sx * 0.16 * curvature * settleEnv)
            zToeTarget = leg.restDz + 0.122 + zOffTrack
            toeYRot = -0.095 * cos(thH) - 0.087 * sin(thH)
            toeZRot = -0.095 * sin(thH) + 0.087 * cos(thH)
            hoofYTarget = yLift - toeYRot
            hoofZTarget = zToeTarget - toeZRot

            pasYRot = -0.125 * cos(thP) - 0.035 * sin(thP)
            pasZRot = -0.125 * sin(thP) + 0.035 * cos(thP)
            fetlockYTarget = hoofYTarget - pasYRot
            fetlockZTarget = hoofZTarget - pasZRot

            # Exact curved-path lateral arc compensation cancelling exact integrated carriage yaw (-zCarr * dYaw),
            # exact integrated forecarriage steer (-zKingpin * dSteer) & forecarriage steer axis projection (-sin(steer) * zOff)!
            zKingpin = 1.56 + leg.rootZ + leg.restDz + 0.122
            zCarr = frontZ + zKingpin
            sRef = max(0, s + zOff)
            yawDeltaTerm = -zCarr * (yawNow - yawAt(sRef)) if yawAt else zCarr * curvature * zOff
            steerDeltaTerm = -zKingpin * (steer - steerAt(sRef)) if steerAt else zKingpin * dSteerDs * zOff
            xOff = (yawDeltaTerm + steerDeltaTerm - sin(steer) * zOff) * settleEnv
            effLen = max(0.55, leg.rootY + bodyY - hoofYTarget)
            rz = math.asin(clamp(xOff / effLen, -0.18, 0.18))
            cosRz = cos(rz)

            # Exact 2-link analytical planar IK from shoulder/hip pivot to fetlock target (compensated for slight lateral tilt cosRz)!
            dz = fetlockZTarget - rootZShift
            dy = (fetlockYTarget - (leg.rootY + bodyY)) / max(0.95, cosRz)
            maxReach = leg.L1 + leg.L2 - 0.003
            d = clamp(math.hypot(dz, dy), 0.22, maxReach)
            phi = math.atan2(-float(dz), -float(dy))
            cosAlpha = clamp(div(leg.L1 * leg.L1 + d * d - leg.L2 * leg.L2, 2 * leg.L1 * d), -1, 1)
            alpha = math.acos(cosAlpha)
            cosBeta = clamp(div(leg.L1 * leg.L1 + leg.L2 * leg.L2 - d * d, 2 * leg.L1 * leg.L2), -1, 1)
            bend = pi - math.acos(cosBeta)

            # Foreleg knee bends FORWARD (+Z); hindleg hock bends BACKWARD (-Z)!
            a1 = phi + alpha if get(leg, "isHind") else phi - alpha
            a2 = -bend if get(leg, "isHind") else bend

            leg.upperPiv.rotation.set(a1, 0, rz)
            leg.midPiv.rotation.x = a2
            leg.fetlockPiv.rotation.x = thP - (a1 + a2)
            leg.hoofPiv.rotation.set(thH - thP, 0, -rz)
    setHorseGait(0, 0)
    def setRoll(rad, *_):
        assertFinite(rad, "rad", "horseCarriage.setRoll")
        for w in rearWheels:
            w.rotation.x = rad
        frontRad = rad * (rearR / frontR)
        for w in frontWheels:
            w.rotation.x = frontRad
    def setSuspension(pitch=undefined, roll=undefined, heave=undefined, *_):
        if pitch is undefined:
            pitch = 0
        if roll is undefined:
            roll = 0
        if heave is undefined:
            heave = 0
        assertFinite(pitch, "pitch", "horseCarriage.setSuspension")
        sprung.rotation.order = "YXZ"
        sprung.rotation.set(clamp(pitch, -0.10, 0.10), 0, clamp(roll, -0.12, 0.12))
        sprung.position.y = rearR + clamp(heave, -0.05, 0.05)
    setDoorOpen(default(o.doorOpen, 0))
    if o.steer is not undefined:
        setSteer(o.steer)
    if o.roll is not undefined:
        setRoll(o.roll)

    # ── Anchors & Physical Tagging ───────────────────────────────────────────
    passengerSeatAnchor = K.anchor(body, f"{js_text(name)}.passengerSeat", 0, passSeatY, -0.58)
    driverSeatAnchor = K.anchor(body, f"{js_text(name)}.driverSeat", 0, driverSeatY, 0.74)
    stepAnchor = K.anchor(body, f"{js_text(name)}.step", cabinHalfW + 0.11, stepY + 0.014, -0.09)
    grabRailAnchor = gripAnchor(K, body, f"{js_text(name)}.grabRail", cabinHalfW + 0.028, 1.30, doorRearZ - 0.04,
        "handle_grip")
    reinLAnchor = gripAnchor(K, body, f"{js_text(name)}.reinL", 0.16, 1.78, 1.20, "handle_grip")
    reinRAnchor = gripAnchor(K, body, f"{js_text(name)}.reinR", -0.16, 1.78, 1.20, "handle_grip")

    solids = [solidSpan("cabin", -cabinHalfW, cabinHalfW, floorY, roofY, -0.94, 0.48), solidSpan("driverBox", -0.48,
        0.48, 0.88, driverSeatY, 0.48, 1.16)]
    tagFurniture(g, merge(Obj(id=name, kind="horse_carriage", solids=solids, grounded=True), bodySpec(g,
        VEHICLE_VARIANTS["streetlamp.horse_carriage"])))
    tagAnchors(g, Obj(seat=Obj(node=body, at=[0, passSeatY, -0.58], y=[0, 1, 0], z=[0, 0, 1], height=passSeatY,
        width=1.02, depth=0.46, sitters=2, legless=False, pitch=0.04, backPitch=0.08, backHeight=0.54, armHeight=None),
        hinge=[Obj(node=body, at=[cabinHalfW - 0.035, floorY, doorFrontZ], x=[0, 0, -1], y=[0, 1, 0], z=[1, 0, 0],
        min=0, max=maxDoorAngle, width=doorLen, mass=22, inertia=4.5, name="doorL")],
        handle=[Obj(node=coachDoors[0].node, at=coachDoors[0].handleLocal, y=[0, -1, 0], z=[1, 0, 0], kind="lever",
        motion="pull", arm=0.58, min=0, max=maxDoorAngle, radius=0.013, length=0.10, handPose="handle_grip",
        name="doorHandleL")], grips=[barGrip(grabRailAnchor, "grabRail", [0, 0, 0], [0, 1, 0], [0.4, 0, -1], 0.011,
        0.34, "support"), barGrip(doorHandleLNode, "doorHandleL", [0, 0, 0], [0, 1, 0], [0.6, 0, 1], 0.011, 0.095),
        barGrip(doorPullInLNode, "doorPullInL", [0, 0, 0], [0, 0, 1], [0, 1, 0], 0.010, 0.135), 
# Follow the ends of the leather straps with the forecarriage as it turns.
*([makeGripFrame(horseRootGrp, [0.16 * s, 1.78, -1.50], Obj(y=[-s, 0, 0], z=[0, -0.20, 1], radius=0.004, length=0.012,
    handPose="key_pinch", name="reinR" if s < 0 else "reinL")) for s in [-1, 1]] if horseRootGrp else [])],
    rest=[Obj(node=body, at=[cabinHalfW + 0.11, stepY + 0.014, -0.09], y=[0, 1, 0], z=[1, 0, 0], kind="foot",
    width=0.34, depth=0.24, name="step")]))

    return expose(g, Obj(setDoorOpen=setDoorOpen, setSteer=setSteer, setRoll=setRoll, setSuspension=setSuspension,
        setHorseGait=setHorseGait), Obj(passengerSeat=passengerSeatAnchor, driverSeat=driverSeatAnchor,
        doorHandleL=doorHandleLNode, doorHandleR=doorHandleRNode, doorPullInL=doorPullInLNode, step=stepAnchor,
        grabRail=grabRailAnchor, reinL=reinLAnchor, reinR=reinRAnchor, wheels=[*rearWheels, *frontWheels],
        sprung=sprung), Obj(era=[1830, 1915], wheelbase=frontZ - rearZ, wheelRadius=rearR, frontWheelRadius=frontR,
        seatY=passSeatY, driverSeatY=driverSeatY, stepY=stepY, withHorse=withHorse))

# ═════════════════════════════════════════════════════════════════════════════
# 7. MOTOR SCOOTER (era: 1946 .. present — Classic European Step-Through)
# ═════════════════════════════════════════════════════════════════════════════
def createMotorScooter(K, parent, opts=undefined, *_):
    """Classic post-war European monocoque step-through motor scooter with curved flared
    leg-shield, ribbed step-through floorboard, sculpted teardrop rear engine cowls,
    padded leather dual saddle, chrome luggage rack, cowled headlamp steering fork
    (`setSteer(rad)`), fat 10-inch tires (`setRoll(rad)`), and retractable twin-leg
    center kickstand (`setKickstand(0..1)`, default `1` seated flush at `y = 0.000 m`).
    """
    if opts is undefined:
        opts = Obj()
    o = assertOpts(opts, "createMotorScooter")
    assertHexOptional(o.color, "color", "createMotorScooter")
    name = uid("MotorScooter", o.name)
    g = seat(K.anchor(parent, name), o)

    paint = makeEnamelMaterial(K, o.color if truthy(o.color) else "#6B8D83", "vehicle.scooter.paint",
        Obj(roughness=0.26, metalness=0.30, seed=173))
    tireMat = makeTireTreadMaterial(K, "vehicle.scooter.tire", Obj(hex="#262524", seed=179))
    leather = makeUpholsteryMaterial(K, "#4C2E1E", "vehicle.scooter.leather", Obj(roughness=0.62, weave=False,
        seed=181))
    chrome = K.mat("#DFE2E6", 0.16, 0.88, Obj(name="vehicle.scooter.chrome"))
    rubber = K.m.rubber
    steel = K.m.steel
    lampLens = K.m.gasGlow
    ruby = K.mat("#A82020", 0.24, 0.10, Obj(name="vehicle.scooter.ruby"))

    # Core geometry constants (1:1 m, front +Z, lowest tire & stand = 0.000 m!).
    wheelR = 0.220
    tireW = 0.095
    rearZ = -0.580
    frontZ = 0.600
    floorTopY = 0.255
    seatTopY = 0.785
    headY = 0.960
    headZ = 0.455
    headAngle = 0.28

    def buildScooterWheel(parentNode, tag):
        # True rounded motorcycle/scooter torus-crown tire profile (minor crown radius rCrown = 0.0475 m) so corner lean rolls cleanly without sinking!
        rCrown = tireW * 0.5
        rMaj = wheelR - rCrown
        prof = []
        for i in range(14 + 1):
            th = lerp(-pi * 0.85, pi * 0.85, div(i, 14))
            prof.append([rMaj + rCrown * cos(th), rCrown * sin(th)])
        prof.append(prof[0])
        addXAlignedLathe(K, parentNode, tireMat, prof, f"{js_text(name)}.tire{js_text(tag)}", 32)
        # Deeply recessed stepped ventilated steel wheel rim + brake-drum hub + 5 spokes + 5 chrome lug bolts!
        addXAlignedLathe(K, parentNode, chrome, [[0.095, -rCrown * 0.56], [0.134, -rCrown * 0.56], [0.134,
            rCrown * 0.56], [0.095, rCrown * 0.56], [0.095, rCrown * 0.28], [0.120, rCrown * 0.28], [0.120,
            -rCrown * 0.28], [0.095, -rCrown * 0.28], [0.095, -rCrown * 0.56]],
            f"{js_text(name)}.rimOuter{js_text(tag)}", 24)
        addXAlignedLathe(K, parentNode, steel, [[0, -rCrown * 0.54], [0.056, -rCrown * 0.54], [0.062, -rCrown * 0.28],
            [0.062, rCrown * 0.28], [0.056, rCrown * 0.54], [0, rCrown * 0.54]],
            f"{js_text(name)}.brakeHub{js_text(tag)}", 20)
        # 5 radial ventilated rim spokes + 5 raised chrome lug bolts on both faces!
        for si in range(5):
            a = div(si, 5) * tau
            K.rod(parentNode, chrome, [0, 0.050 * sin(a), 0.050 * cos(a)], [0, 0.104 * sin(a), 0.104 * cos(a)], 0.013,
                8).name = f"{js_text(name)}.rimSpoke{js_text(tag)}"
            for sx in [-1, 1]:
                lug = K.cyl(parentNode, chrome, sx * rCrown * 0.50, 0.036 * sin(a), 0.036 * cos(a), 0.006, 0.012, 8)
                lug.rotation.z = pi / 2
                lug.name = f"{js_text(name)}.rimLug{js_text(tag)}"

    # ── Monocoque Step-Through Chassis (Sprung above axles for D10 fork dive!)
    sprung = K.dynamic(g, f"{js_text(name)}.sprung", 0, wheelR, rearZ)
    body = K.anchor(sprung, f"{js_text(name)}.body", 0, -wheelR, -rearZ)

    # Flat ribbed step-through floorboard (`y = 0.210..0.252`) + central spine tunnel + rear frame riser (C1: 0 mm gap!).
    K.roundedSlab(body, paint, 0, 0.210, 0.08, 0.42, 0.042, 0.62, 0.06).name = f"{js_text(name)}.floorboard"
    K.roundedBox(body, paint, 0, 0.285, 0.04, 0.14, 0.09, 0.66, Obj(radius=0.025,
        segments=2)).name = f"{js_text(name)}.centerTunnel"
    # Sloped rear monocoque leg-riser tying floorboard + centerTunnel solidly into rearChassis!
    K.roundedBox(body, paint, 0, 0.345, -0.19, 0.26, 0.24, 0.20, Obj(radius=0.035,
        segments=2)).name = f"{js_text(name)}.rearRiser"
    # Engine swingarm connecting rearChassis down to rearWheel hub!
    K.rod(body, steel, [-0.075, 0.36, -0.36], [-0.055, wheelR, rearZ], 0.020, 8).name = f"{js_text(name)}.swingarm"
    # Floor rubber strips embedded cleanly into floorboard top (y top = 0.255, flush footrest surface!).
    for sx in [-0.155, -0.105, 0.105, 0.155]:
        K.box(body, rubber, sx, 0.252, 0.08, 0.018, 0.006, 0.48).name = f"{js_text(name)}.floorStrip"

    # True sculpted curved swept Vespa-style convex flared leg-shield apron + continuous chrome beaded rim!
    def shieldPt(u, v, *_):
        s = lerp(-1, 1, u)
        # Flared lower apron curving smoothly out at knees and tapering gracefully into the headset waist!
        hw = lerp(0.220, 0.285, math.sin(v * pi * 0.78)) * lerp(1.0, 0.84, power(v, 2.2))
        x = s * hw
        y = lerp(0.215, 0.880, v)
        # Strong 3D convex Vespa bow + graceful forward sweep at the bottom mudguard skirt + raised central nose spine!
        convexBow = (1 - s * s) * lerp(0.115, 0.088, v)
        noseRidge = math.exp(-(s / 0.24) ** 2) * 0.032 * math.sin(v * pi * 0.88)
        zSweep = lerp(0.325, 0.435, power(v, 0.85)) + 0.040 * math.sin(v * pi)
        return [x, y, zSweep + convexBow + noseRidge]
    legShield = shell(K, body, paint, shieldPt, Obj(nu=20, nv=16, thickness=0.024))
    legShield.name = f"{js_text(name)}.legShield"
    # Continuous gleaming chrome beaded edge molding tracing left -> top -> right perimeter of the leg shield!
    beadPts = []
    for i in range(10 + 1):
        beadPts.append(shieldPt(0, div(i, 10)))
    for i in range(1, 10 + 1):
        beadPts.append(shieldPt(div(i, 10), 1))
    for i in range(1, 10 + 1):
        beadPts.append(shieldPt(1, 1 - div(i, 10)))
    sweep(K, body, chrome, beadPts, Obj(r=0.0085, segments=8, cap=0.004)).name = f"{js_text(name)}.legShieldBead"
    # Sculpted tapered horncast fairing & chrome horn grille!
    K.roundedBox(body, chrome, 0, 0.56, 0.542, 0.074, 0.125, 0.024, Obj(radius=0.008,
        segments=2)).name = f"{js_text(name)}.hornGrille"
    for hi in range(-2, 2 + 1):
        K.box(body, steel, 0, 0.56 + hi * 0.020, 0.556, 0.052, 0.007, 0.006).name = f"{js_text(name)}.hornSlot"

    # Rear monocoque frame & twin sculpted teardrop side engine cowls!
    K.roundedBox(body, paint, 0, 0.535, -0.44, 0.25, 0.36, 0.66, Obj(radius=0.055,
        segments=2)).name = f"{js_text(name)}.rearChassis"
    for sx in [-1, 1]:
        cowl = K.egg(body, paint, sx * 0.165, 0.435, -0.46, 0.115, 0.165, 0.345, 16)
        cowl.name = f"{js_text(name)}.sideCowl"
        K.rod(body, chrome, [sx * 0.265, 0.465, -0.22], [sx * 0.245, 0.425, -0.72], 0.008,
            8).name = f"{js_text(name)}.cowlTrim"
    # Chrome rear luggage rack & ruby taillight solidly overlapping rearChassis (C1: 0 mm gap!).
    K.roundedBox(body, chrome, 0, 0.68, -0.82, 0.24, 0.018, 0.24, Obj(radius=0.006,
        segments=2)).name = f"{js_text(name)}.rearRack"
    K.roundedBox(body, chrome, 0, 0.52, -0.775, 0.068, 0.115, 0.068, Obj(radius=0.012,
        segments=2)).name = f"{js_text(name)}.tailHousing"
    K.roundedBox(body, ruby, 0, 0.52, -0.808, 0.048, 0.088, 0.018, Obj(radius=0.008,
        segments=2)).name = f"{js_text(name)}.tailLens"

    # Contoured padded leather dual saddle (`seatTopY = 0.785 m`).
    cushion(K, body, leather, [0, seatTopY - 0.11, -0.36], [0.275, 0.105, 0.56], Obj(radius=0.042, crown=0.014,
        detail=1)).name = f"{js_text(name)}.saddle"

    # ── Rear Wheel (unsprung on g) & Retractable Twin-Leg Center Kickstand (Default 1 = Flush at y = 0.000 m!)
    rearWheel = K.dynamic(g, f"{js_text(name)}.rearWheel", 0, wheelR, rearZ)
    buildScooterWheel(rearWheel, "Rear")
    markSubtreeNoBake(rearWheel)

    # C1: Kickstand mounting bracket firmly overlaps floorboard underside & standPivot!
    K.box(body, steel, 0, 0.214, -0.20, 0.165, 0.022, 0.06).name = f"{js_text(name)}.standBracket"
    standPivot = K.dynamic(body, f"{js_text(name)}.kickstandPivot", 0, 0.210, -0.20)
    for sx in [-1, 1]:
        K.rod(standPivot, chrome, [sx * 0.075, 0.004, 0], [sx * 0.215, -0.195, -0.04], 0.009,
            8).name = f"{js_text(name)}.standLeg"
        K.boxOn(standPivot, rubber, sx * 0.215, -0.210, -0.04, 0.032, 0.018, 0.040).name = f"{js_text(name)}.standFoot"
    K.rod(standPivot, chrome, [-0.15, -0.10, -0.02], [0.15, -0.10, -0.02], 0.007,
        8).name = f"{js_text(name)}.standBrace"

    # ── Articulated Steering Column, Cowled Headlamp & Front Wheel ───────────
    steerRoot = K.anchor(body, f"{js_text(name)}.steerAxis", 0, headY, headZ)
    steerRoot.rotation.x = headAngle
    forkGroup = K.dynamic(steerRoot, f"{js_text(name)}.forkGroup", 0, 0, 0)

    def toFork(x, y, z):
        dy = y - headY
        dz = z - headZ
        c = cos(-headAngle)
        s = sin(-headAngle)
        return [x, dy * c - dz * s, dy * s + dz * c]

    K.rod(forkGroup, steel, toFork(0, headY, headZ), toFork(0, wheelR, frontZ), 0.018,
        12).name = f"{js_text(name)}.steerColumn"
    fAxle = toFork(0, wheelR, frontZ)
    frontWheelFrame = K.anchor(forkGroup, f"{js_text(name)}.frontWheelFrame", fAxle[0], fAxle[1], fAxle[2])
    frontWheelFrame.rotation.x = -headAngle
    frontWheel = K.dynamic(frontWheelFrame, f"{js_text(name)}.frontWheel", 0, 0, 0)
    buildScooterWheel(frontWheel, "Front")
    addWheelFender(K, frontWheelFrame, paint, Obj(cy=0, cz=0, radius=0.245, halfWidth=0.088, thickness=0.010,
        a0=0.08 * pi, a1=0.96 * pi, segs=20, name=f"{js_text(name)}.frontFender"))
    # C1: Fender stay arm tying frontFender cleanly into front axle / steerColumn!
    K.rod(frontWheelFrame, steel, [0, 0, 0], [0, 0.242, 0], 0.014, 8).name = f"{js_text(name)}.frontFenderStay"

    cowlPos = toFork(0, 0.99, 0.455)
    cowlGrp = K.anchor(forkGroup, f"{js_text(name)}.headset", cowlPos[0], cowlPos[1], cowlPos[2])
    cowlGrp.rotation.x = -headAngle
    K.roundedBox(cowlGrp, paint, 0, 0, 0, 0.34, 0.125, 0.16, Obj(radius=0.045,
        segments=2)).name = f"{js_text(name)}.headsetCowl"
    hlBezel = K.cyl(cowlGrp, chrome, 0, 0.005, 0.075, 0.068, 0.032, 20)
    hlBezel.rotation.x = pi / 2
    hlBezel.name = f"{js_text(name)}.headlampBezel"
    hlGlass = K.cyl(cowlGrp, lampLens, 0, 0.005, 0.094, 0.056, 0.012, 20)
    hlGlass.rotation.x = pi / 2
    hlGlass.name = f"{js_text(name)}.headlampLens"
    gripLPos = [0.275, 0.010, -0.025]
    gripRPos = [-0.275, 0.010, -0.025]
    grips = []
    for sx, tag in [[1, "L"], [-1, "R"]]:
        K.rod(cowlGrp, chrome, [sx * 0.14, 0.010, 0.0], [sx * 0.22, 0.010, -0.015], 0.013,
            10).name = f"{js_text(name)}.barArm{js_text(tag)}"
        inner = [sx * 0.21, 0.010, -0.014]
        outer = [sx * 0.34, 0.010, -0.038]
        K.rod(cowlGrp, rubber, inner, outer, 0.017, 12).name = f"{js_text(name)}.grip{js_text(tag)}"
        grips.append(handlebarGrip(cowlGrp, tag, inner, outer, [0, 1, 0], 0.017))
        # C1: Chrome brake lever pivot perch connecting brakeLever solidly onto barArm (0 mm gap!).
        K.rod(cowlGrp, chrome, [sx * 0.20, 0.008, -0.012], [sx * 0.20, -0.006, 0.028], 0.008,
            8).name = f"{js_text(name)}.brakePerch{js_text(tag)}"
        K.rod(cowlGrp, chrome, [sx * 0.20, -0.006, 0.028], [sx * 0.31, -0.006, 0.008], 0.005,
            8).name = f"{js_text(name)}.brakeLever{js_text(tag)}"
    markSubtreeNoBake(sprung)

    # ── Pure Mechanical Setters ──────────────────────────────────────────────
    lastSteer = 0
    lastPitch = 0
    lastRoll = 0
    def updateFrontWheelFrame():
        wb = frontZ - rearZ
        a = headAngle + lastPitch
        diveLift = wb * math.sin(lastPitch)
        steerLeanLift = -fAxle[2] * math.sin(lastSteer) * math.sin(lastRoll) / max(0.5, math.cos(lastRoll))
        liftY = diveLift + steerLeanLift
        frontWheelFrame.position.set(fAxle[0], fAxle[1] + liftY * math.cos(a), fAxle[2] - liftY * math.sin(a))
        frontWheelFrame.rotation.x = -headAngle - lastPitch
    def setSteer(rad, *_):
        nonlocal lastSteer
        assertFinite(rad, "rad", "motorScooter.setSteer")
        lastSteer = clamp(rad, -0.72, 0.72)
        forkGroup.rotation.y = lastSteer
        updateFrontWheelFrame()
    def setRoll(rad, *_):
        assertFinite(rad, "rad", "motorScooter.setRoll")
        frontWheel.rotation.x = rad
        rearWheel.rotation.x = rad
    def setKickstand(u, *_):
        assertFinite(u, "u", "motorScooter.setKickstand")
        t = clamp(u, 0, 1)
        standPivot.rotation.x = -(1 - t) * 1.48
    def setSuspension(pitch=undefined, roll=undefined, _heave=undefined, *_):
        nonlocal lastPitch, lastRoll
        if pitch is undefined:
            pitch = 0
        if roll is undefined:
            roll = 0
        if _heave is undefined:
            _heave = 0
        assertFinite(pitch, "pitch", "motorScooter.setSuspension")
        lastPitch = clamp(pitch, -0.10, 0.10)
        lastRoll = clamp(roll, -0.52, 0.52)
        sprung.rotation.x = lastPitch
        updateFrontWheelFrame()
        g.position.y = tireW * 0.5 * (1 - math.cos(lastRoll))
    setKickstand(default(o.kickstand, 1))
    if o.steer is not undefined:
        setSteer(o.steer)
    if o.roll is not undefined:
        setRoll(o.roll)

    # ── Anchors & Physical Tagging ───────────────────────────────────────────
    seatAnchor = K.anchor(body, f"{js_text(name)}.seat", 0, seatTopY, -0.26)
    handleLAnchor = gripAnchor(K, cowlGrp, f"{js_text(name)}.handleL", gripLPos[0], gripLPos[1], gripLPos[2],
        "handle_grip")
    handleRAnchor = gripAnchor(K, cowlGrp, f"{js_text(name)}.handleR", gripRPos[0], gripRPos[1], gripRPos[2],
        "handle_grip")
    footrestL = K.anchor(body, f"{js_text(name)}.footrestL", 0.145, floorTopY, 0.10)
    footrestR = K.anchor(body, f"{js_text(name)}.footrestR", -0.145, floorTopY, 0.10)

    solids = [solidSpan("body", -0.27, 0.27, 0, 0.88, -0.84, 0.82), solidBox("headset", 0, 0.99, 0.44, 0.68, 0.16,
        0.22)]
    tagFurniture(g, merge(Obj(id=name, kind="motor_scooter", solids=solids, grounded=True), bodySpec(g,
        VEHICLE_VARIANTS["streetlamp.motor_scooter"])))
    tagAnchors(g, Obj(seat=Obj(node=body, at=[0, seatTopY, -0.26], y=[0, 1, 0], z=[0, 0, 1], height=seatTopY,
        width=0.26, depth=0.54, sitters=1, legless=False, pitch=0.0, backPitch=0.0, backHeight=None, armHeight=None),
        grips=grips, rest=[Obj(node=body, at=[0.145, floorTopY, 0.10], y=[0, 1, 0], z=[0, 0, 1], kind="foot",
        width=0.13, depth=0.34, name="footrestL"), Obj(node=body, at=[-0.145, floorTopY, 0.10], y=[0, 1, 0], z=[0, 0,
        1], kind="foot", width=0.13, depth=0.34, name="footrestR")]))

    return expose(g, Obj(setSteer=setSteer, setRoll=setRoll, setKickstand=setKickstand, setSuspension=setSuspension),
        Obj(seat=seatAnchor, handleL=handleLAnchor, handleR=handleRAnchor, footrestL=footrestL, footrestR=footrestR,
        wheelFront=frontWheel, wheelRear=rearWheel, sprung=sprung), Obj(era=[1946, None], wheelbase=frontZ - rearZ,
        wheelRadius=wheelR, seatY=seatTopY, floorTopY=floorTopY))

# ═════════════════════════════════════════════════════════════════════════════
# 8. DELIVERY VAN (era: 1950 .. present — Classic Mid-Century Panel Van)
# ═════════════════════════════════════════════════════════════════════════════
def createDeliveryVan(K=undefined, parent=undefined, opts=undefined, *_):
    """Classic mid-century European forward-control delivery van with two-tone enamel livery,
    rounded cab brow, glazed cab with visible seats & steering wheel, hinged driver cab door
    (`setDoorOpen(0..1)`), twin hinged rear cargo doors (`setCargoOpen(0..1)`), slatted oak
    cargo bay surface (`tagSurface` `<name>.cargoBay`), and 4 treaded tires (`setRoll(rad)`,
    `setSteer(rad)`) grounded flush at `y = 0.000 m`.
    """
    if opts is undefined:
        opts = Obj()
    o = assertOpts(opts, "createDeliveryVan")
    assertHexOptional(o.color, "color", "createDeliveryVan")
    name = uid("DeliveryVan", o.name)
    g = seat(K.anchor(parent, name), o)

    lowerPaint = makeEnamelMaterial(K, o.color if truthy(o.color) else "#C48F47", "vehicle.van.lower",
        Obj(roughness=0.30, metalness=0.24, seed=191))
    upperPaint = makeEnamelMaterial(K, o.upperColor or "#E2DAC7", "vehicle.van.upper", Obj(roughness=0.34,
        metalness=0.16, seed=193))
    cargoWood = makeWoodPlankMaterial(K, "#8A6743", "vehicle.van.wood", Obj(roughness=0.72, planks=8, seed=197))
    tireMat = makeTireTreadMaterial(K, "vehicle.van.tire", Obj(hex="#262524", seed=199))
    upholstery = makeUpholsteryMaterial(K, "#5A3A28", "vehicle.van.upholstery", Obj(roughness=0.74, weave=True,
        seed=211))
    chrome = K.mat("#DFE2E6", 0.16, 0.88, Obj(name="vehicle.van.chrome"))
    iron = K.m.castIron
    rubber = K.m.rubber
    glass = K.m.clearGlass
    lampLens = K.m.gasGlow
    ruby = K.mat("#A82020", 0.24, 0.10, Obj(name="vehicle.van.ruby"))

    # Dimensions: W = 1.84 m, L = 4.46 m, H = 2.04 m, wheelR = 0.340 m, wheelbase = 2.88 m, flush at y = 0.000 m!
    wheelR = 0.340
    tireW = 0.195
    axleFrontZ = 1.620
    axleRearZ = -1.260
    trackHalfX = 0.745
    halfW = 0.910
    frontZ = 2.180
    rearZ = -2.200
    cargoFloorY = 0.540
    waistY = 1.200
    roofBotY = 2.040
    roofTopY = 2.150
    stepY = 0.375
    doorFrontZ = 1.900
    doorRearZ = 0.920
    doorLen = doorFrontZ - doorRearZ  # 0.98 m

    # D10: Sprung van body pivots around (0, wheelR, 0) while axles & 4 tires stay planted on y = 0.000 m!
    sprung = K.dynamic(g, f"{js_text(name)}.sprung", 0, wheelR, 0)
    body = K.anchor(sprung, f"{js_text(name)}.body", 0, -wheelR, 0)

    # ── 4 Heavy Treaded Van Tires (Flush at y = 0.000 m!) ────────────────────
    wheels = []
    frontSteerPivots = []
    for sx, sz, tag, isFront in [[1, axleFrontZ, "FL", True], [-1, axleFrontZ, "FR", True], [1, axleRearZ, "RL", False],
            [-1, axleRearZ, "RR", False]]:
        steerHub = K.dynamic(g, f"{js_text(name)}.steerHub{js_text(tag)}", sx * trackHalfX, wheelR,
            sz) if isFront else None
        wg = K.dynamic(steerHub, f"{js_text(name)}.wheel{js_text(tag)}", 0, 0, 0) if isFront else K.dynamic(g,
            f"{js_text(name)}.wheel{js_text(tag)}", sx * trackHalfX, wheelR, sz)
        hw = tireW / 2
        addXAlignedLathe(K, wg, tireMat, [[0.210, -hw * 0.88], [0.300, -hw], [wheelR - 0.014, -hw * 0.92], [wheelR,
            -hw * 0.65], [wheelR, hw * 0.65], [wheelR - 0.014, hw * 0.92], [0.300, hw], [0.210, hw * 0.88], [0.210,
            -hw * 0.88]], f"{js_text(name)}.tire{js_text(tag)}", 32)
        addXAlignedLathe(K, wg, upperPaint, [[0, -hw * 0.62], [0.215, -hw * 0.62], [0.215, hw * 0.62], [0, hw * 0.62]],
            f"{js_text(name)}.rim{js_text(tag)}", 22)
        capProf = [[0, hw * 0.50], [0.135, hw * 0.50], [0.125, hw * 0.86], [0.065, hw * 1.04], [0,
            hw * 1.08]] if sx > 0 else [[0, -hw * 1.08], [0.065, -hw * 1.04], [0.125, -hw * 0.86], [0.135, -hw * 0.50],
            [0, -hw * 0.50]]
        addXAlignedLathe(K, wg, chrome, capProf, f"{js_text(name)}.hubcap{js_text(tag)}", 20)
        markSubtreeNoBake(steerHub or wg)
        wheels.append(wg)
        if steerHub:
            frontSteerPivots.append(Obj(sx=sx, hub=steerHub))
    # Unsprung front & rear axles + coil struts bridging axles to narrowed sprung chassisPan (C1: >= 45 mm steering clearance!).
    for az in [axleFrontZ, axleRearZ]:
        ax = K.cyl(g, iron, 0, wheelR, az, 0.036, trackHalfX * 2, 12)
        ax.rotation.z = pi / 2
        ax.name = f"{js_text(name)}.axle"
        for sx in [-1, 1]:
            K.cyl(body, iron, sx * 0.40, wheelR + 0.12, az, 0.028, 0.28, 10).name = f"{js_text(name)}.shockStrut"
    K.box(body, iron, 0, 0.36, 0, 0.80, 0.08, 3.84).name = f"{js_text(name)}.chassisPan"

    # ── Forward-Control Cab & Slatted Oak Cargo Bay Body (Cut Cleanly Around All 4 Wheel Wells!)
    K.roundedBox(body, cargoWood, 0, cargoFloorY - 0.03, -0.62, 1.04, 0.06, 3.04, Obj(radius=0.008,
        segments=2)).name = f"{js_text(name)}.cargoFloor"
    for sx in [-1, 1]:
        K.box(body, cargoWood, sx * 0.68, cargoFloorY - 0.03, (-0.82 + 0.90) * 0.5, 0.36, 0.06,
            1.72).name = f"{js_text(name)}.cargoFloorFore"
        K.box(body, cargoWood, sx * 0.68, cargoFloorY - 0.03, (-2.14 + -1.70) * 0.5, 0.36, 0.06,
            0.44).name = f"{js_text(name)}.cargoFloorAft"
        K.box(body, iron, sx * 0.69, 0.785, axleRearZ, 0.38, 0.04, 0.88).name = f"{js_text(name)}.rearWheelhouseCap"
        K.box(body, iron, sx * 0.50, 0.58, axleRearZ, 0.025, 0.44, 0.88).name = f"{js_text(name)}.rearWheelhouseWall"
        K.box(body, iron, sx * 0.685, 0.768, axleFrontZ + 0.12, 0.41, 0.036,
            0.44).name = f"{js_text(name)}.frontWheelhouseCap"
        # Curved semicircular inner wheelhouse bulkhead sealing the ENTIRE front wheel arch cleanly (0 mm daylight gap, 0 cab shin overlap!).
        fwSh = T.Shape()
        fwRx = 0.412
        fwRy = 0.416
        fwSh.moveTo(axleFrontZ - fwRx, 0.34)
        for i in range(18 + 1):
            a = lerp(pi, 0, div(i, 18))
            fwSh.lineTo(axleFrontZ + fwRx * cos(a), wheelR + fwRy * sin(a))
        fwSh.lineTo(axleFrontZ + fwRx, 0.34)
        fwSh.closePath()
        fwGeo = T.ExtrudeGeometry(fwSh, Obj(depth=0.020, bevelEnabled=False, curveSegments=1))
        fwPos = fwGeo.attributes.position
        for i in irange(fwPos.count):
            zc = fwPos.getX(i)
            yc = fwPos.getY(i)
            dc = fwPos.getZ(i)
            fwPos.setXYZ(i, sx * 0.452 - 0.010 + dc, yc, zc)
        fwGeo.computeVertexNormals()
        fwGeo.computeBoundingBox()
        fwGeo.computeBoundingSphere()
        K.ensureOutward(fwGeo)
        fwMesh = K.solid(K.mesh(body, fwGeo, iron))
        fwMesh.name = f"{js_text(name)}.frontWheelhouseWall"
    K.box(body, iron, 0, 0.48, 1.46, 0.88, 0.05, 1.16).name = f"{js_text(name)}.cabFloor"
    K.box(body, iron, 0, 0.48, 1.04, halfW * 2 - 0.14, 0.05, 0.34).name = f"{js_text(name)}.cabFloorRear"
    K.box(body, upperPaint, 0, (cargoFloorY + waistY) * 0.5, 0.88, halfW * 2 - 0.16, waistY - cargoFloorY,
        0.05).name = f"{js_text(name)}.cargoDivider"

    cargoLen = doorRearZ - rearZ  # 3.12 m
    cargoMidZ = (doorRearZ + rearZ) * 0.5
    vanArchRx = 0.405
    vanArchRy = 0.414
    for sx_2 in [-1, 1]:
        # ONE continuous lower cargo side wall with TRUE SEMICIRCULAR rear wheel arch cutout matching the round arch trim!
        addArchSideWall(K, body, lowerPaint, Obj(xCenter=sx_2 * (halfW - 0.04), wallT=0.08, zMin=rearZ, zMax=doorRearZ,
            yBot=0.46, yTop=waistY, arches=[Obj(cz=axleRearZ, cy=wheelR, rx=vanArchRx, ry=vanArchRy)], segs=20,
            name=f"{js_text(name)}.cargoSideLower"))
        # Flush front A-pillar / front-corner fender panel extending out to exact ±halfW (0 mm step-in, ZERO 58 mm hole!)
        addArchSideWall(K, body, lowerPaint, Obj(xCenter=sx_2 * (halfW - 0.04), wallT=0.08, zMin=doorFrontZ,
            zMax=frontZ - 0.02, yBot=0.46, yTop=waistY, arches=[Obj(cz=axleFrontZ, cy=wheelR, rx=vanArchRx,
            ry=vanArchRy)], segs=18, name=f"{js_text(name)}.frontCornerPanel{"L" if sx_2 > 0 else "R"}"))
        K.roundedBox(body, upperPaint, sx_2 * (halfW - 0.04), (waistY + roofBotY) * 0.5, cargoMidZ, 0.08,
            roofBotY - waistY, cargoLen, Obj(radius=0.015, segments=2)).name = f"{js_text(name)}.cargoSideUpper"
        K.box(body, chrome, sx_2 * (halfW + 0.004), waistY, cargoMidZ, 0.014, 0.036,
            cargoLen).name = f"{js_text(name)}.beltTrim"
        K.box(body, chrome, sx_2 * (halfW + 0.004), waistY, (doorFrontZ + frontZ) * 0.5, 0.014, 0.036,
            frontZ - doorFrontZ).name = f"{js_text(name)}.frontCornerBelt"
        for az_2, innerX in [[axleFrontZ, 0.455], [axleRearZ, 0.50]]:
            def fn(u, v):
                a = lerp(0.04 * pi, 0.96 * pi, u)
                x = sx_2 * lerp(halfW - 0.025, innerX, v)
                return [x, wheelR + (vanArchRy + 0.002) * sin(a), az_2 + (vanArchRx + 0.002) * cos(a)]
            liner = shell(K, body, iron, fn, Obj(nu=18, nv=3, thickness=0.016))
            liner.name = f"{js_text(name)}.wheelArchLiner"
            archPts = []
            for i in range(18 + 1):
                a = lerp(0.04 * pi, 0.96 * pi, div(i, 18))
                archPts.append([sx_2 * (halfW - 0.010), wheelR + (vanArchRy + 0.006) * sin(a),
                    az_2 + (vanArchRx + 0.006) * cos(a)])
            sweep(K, body, chrome, archPts, Obj(w=0.036, t=0.020, corner=0.5,
                segments=8)).name = f"{js_text(name)}.wheelArchTrim"
        K.rod(body, upperPaint, [sx_2 * (halfW - 0.05), waistY, frontZ - 0.08], [sx_2 * (halfW - 0.12), roofBotY,
            frontZ - 0.24], 0.032, 10).name = f"{js_text(name)}.pillarA"
        K.box(body, upperPaint, sx_2 * (halfW - 0.045), (waistY + roofBotY) * 0.5, doorRearZ, 0.09, roofBotY - waistY,
            0.10).name = f"{js_text(name)}.pillarB"
        K.rod(body, chrome, [sx_2 * (halfW - 0.065), waistY + 0.18, frontZ - 0.12], [sx_2 * (halfW + 0.14),
            waistY + 0.24, frontZ - 0.10], 0.009, 8).name = f"{js_text(name)}.mirrorArm"
        K.roundedBox(body, chrome, sx_2 * (halfW + 0.15), waistY + 0.24, frontZ - 0.10, 0.028, 0.18, 0.11,
            Obj(radius=0.006, segments=2)).name = f"{js_text(name)}.wingMirror"
        K.roundedBox(body, iron, sx_2 * (halfW - 0.02), stepY, 1.04, 0.22, 0.035, 0.26, Obj(radius=0.006,
            segments=2)).name = f"{js_text(name)}.cabStep"
        K.box(body, iron, sx_2 * (halfW - 0.12), (stepY + 0.48) * 0.5, 1.04, 0.04, 0.12,
            0.24).name = f"{js_text(name)}.cabStepHanger"

    # Front rounded cab nose (`+Z`) cleanly forward of steered front tires & flush with front corner panels!
    K.roundedBox(body, lowerPaint, 0, (0.46 + waistY) * 0.5, frontZ - 0.06, halfW * 2 - 0.01, waistY - 0.46, 0.16,
        Obj(radius=0.034, segments=2)).name = f"{js_text(name)}.frontApron"
    K.box(body, lowerPaint, 0, (0.78 + waistY) * 0.5, frontZ - 0.18, halfW * 2 - 0.08, waistY - 0.78,
        0.16).name = f"{js_text(name)}.frontArchHeader"
    K.box(body, chrome, 0, waistY, frontZ + 0.02, halfW * 2 - 0.06, 0.036, 0.02).name = f"{js_text(name)}.frontBeltTrim"
    K.roundedBox(body, upperPaint, 0, roofBotY - 0.05, frontZ - 0.22, halfW * 2 - 0.16, 0.14, 0.18, Obj(radius=0.03,
        segments=2)).name = f"{js_text(name)}.frontBrow"
    def fn_2(u, v):
        hw = lerp(halfW - 0.08, halfW - 0.14, v)
        return [lerp(-hw, hw, u), lerp(waistY + 0.02, roofBotY - 0.09, v), lerp(frontZ - 0.05, frontZ - 0.20,
            v) + 0.025 * (1 - (2 * u - 1) ** 2)]
    vanWS = shell(K, body, glass, fn_2, Obj(nu=10, nv=4, thickness=0.010))
    vanWS.name = f"{js_text(name)}.windscreen"
    vanWS.userData.nxNoOcclude = True
    vanWS.userData.nxNoShadow = True

    K.roundedBox(body, iron, 0, 0.78, frontZ + 0.02, 0.76, 0.24, 0.04, Obj(radius=0.015,
        segments=2)).name = f"{js_text(name)}.grilleRecess"
    for i in range(-3, 3 + 1):
        K.box(body, chrome, 0, 0.78 + i * 0.032, frontZ + 0.042, 0.70, 0.014, 0.018).name = f"{js_text(name)}.grilleBar"
    for sx in [-1, 1]:
        hl = K.cyl(body, chrome, sx * 0.62, 0.84, frontZ + 0.02, 0.105, 0.05, 20)
        hl.rotation.x = pi / 2
        hl.name = f"{js_text(name)}.headlamp"
        lens = K.cyl(body, lampLens, sx * 0.62, 0.84, frontZ + 0.048, 0.088, 0.014, 20)
        lens.rotation.x = pi / 2
        lens.name = f"{js_text(name)}.headlampLens"
        # C1: Taillamps mounted on fixed outer rear corner panels so they NEVER float when cargo doors open!
        K.roundedBox(body, ruby, sx * (halfW - 0.04), 0.76, rearZ - 0.012, 0.08, 0.22, 0.045, Obj(radius=0.012,
            segments=2)).name = f"{js_text(name)}.taillamp"
    for sz, tag in [[1, "Front"], [-1, "Rear"]]:
        bz = frontZ + 0.08 if sz > 0 else rearZ - 0.08
        K.roundedBox(body, chrome, 0, 0.45, bz, halfW * 2 + 0.04, 0.12, 0.09, Obj(radius=0.022,
            segments=2)).name = f"{js_text(name)}.bumper{js_text(tag)}"
        for bx in [-0.52, 0.52]:
            K.box(body, iron, bx, 0.48, frontZ - 0.04 if sz > 0 else rearZ + 0.06, 0.050, 0.13,
                0.32).name = f"{js_text(name)}.bumperBracket{js_text(tag)}"

    cushion(K, body, upperPaint, [0, roofBotY - 0.02, -0.06], [halfW * 2 - 0.08, 0.11, 4.24], Obj(radius=0.048,
        crown=0.042, detail=1)).name = f"{js_text(name)}.vanRoof"

    # Passenger (-X) fixed cab door with TRUE semicircular front wheel-arch cutout (0 mm tire overlap straight or steered!).
    handleY = 1.060
    handleZ = doorRearZ + 0.16
    addArchSideWall(K, body, lowerPaint, Obj(xCenter=-(halfW - 0.04), wallT=0.08, zMin=doorRearZ, zMax=doorFrontZ,
        yBot=0.48, yTop=waistY, arches=[Obj(cz=axleFrontZ, cy=wheelR, rx=vanArchRx, ry=vanArchRy)], segs=18,
        name=f"{js_text(name)}.passDoorPanel"))
    K.roundedBox(body, chrome, -(halfW + 0.024), handleY, handleZ, 0.026, 0.024, 0.135, Obj(radius=0.006,
        segments=2)).name = f"{js_text(name)}.doorHandleMeshR"
    for dz in [-0.048, 0.048]:
        K.box(body, chrome, -(halfW + 0.004), handleY, handleZ + dz, 0.036, 0.020,
            0.022).name = f"{js_text(name)}.doorHandlePostR"
    def fn_3(u, v):
        zBot = lerp(doorFrontZ - 0.04, doorRearZ + 0.03, u)
        zTop = lerp(doorFrontZ - 0.18, doorRearZ + 0.03, u)
        return [-lerp(halfW - 0.048, halfW - 0.105, v), lerp(waistY + 0.005, roofBotY - 0.005, v), lerp(zBot, zTop, v)]
    pGlass = shell(K, body, glass, fn_3, Obj(nu=4, nv=4, thickness=0.008))
    pGlass.name = f"{js_text(name)}.passDoorGlass"
    pGlass.userData.nxNoOcclude = True
    pGlass.userData.nxNoShadow = True

    # ── Hinged Driver Cab Door (+X, Articulated via setDoorOpen(0..1)) with Concealed Recessed Hinges & Interior Pull!
    for hy in [0.84, 1.12]:
        # Concealed inside the flush frontCornerPanel knuckle (never poking out into an exterior gap!)
        K.cyl(body, iron, halfW - 0.060, hy, doorFrontZ, 0.015, 0.048, 10).name = f"{js_text(name)}.doorHingeBarrel"
        K.box(body, iron, halfW - 0.068, hy, doorFrontZ + 0.035, 0.032, 0.038,
            0.07).name = f"{js_text(name)}.doorHingeLeaf"
    driverDoor = K.dynamic(body, f"{js_text(name)}.driverDoor", halfW - 0.036, 0.48, doorFrontZ)
    addArchSideWall(K, driverDoor, lowerPaint, Obj(xCenter=-0.004, wallT=0.08, zMin=-doorLen, zMax=0, yBot=0,
        yTop=waistY - 0.48, arches=[Obj(cz=axleFrontZ - doorFrontZ, cy=wheelR - 0.48, rx=vanArchRx, ry=vanArchRy)],
        segs=18, name=f"{js_text(name)}.driverDoorPanel"))
    K.box(driverDoor, chrome, 0.040, waistY - 0.48, -doorLen * 0.5, 0.012, 0.034,
        doorLen - 0.02).name = f"{js_text(name)}.driverDoorBelt"
    K.rod(driverDoor, upperPaint, [0, waistY - 0.48, -0.04], [-0.07, roofBotY - 0.48, -0.18], 0.018,
        8).name = f"{js_text(name)}.doorFrameF"
    K.rod(driverDoor, upperPaint, [-0.07, roofBotY - 0.48, -0.18], [-0.07, roofBotY - 0.48, -doorLen + 0.02], 0.018,
        8).name = f"{js_text(name)}.doorFrameT"
    K.rod(driverDoor, upperPaint, [0, waistY - 0.48, -doorLen + 0.02], [-0.07, roofBotY - 0.48, -doorLen + 0.02], 0.018,
        8).name = f"{js_text(name)}.doorFrameR"
    def fn_4(u, v):
        zBot = lerp(-0.05, -doorLen + 0.03, u)
        zTop = lerp(-0.19, -doorLen + 0.03, u)
        return [lerp(-0.01, -0.068, v), lerp(waistY - 0.47, roofBotY - 0.49, v), lerp(zBot, zTop, v)]
    drvGlass = shell(K, driverDoor, glass, fn_4, Obj(nu=4, nv=4, thickness=0.008))
    drvGlass.name = f"{js_text(name)}.driverDoorGlass"
    drvGlass.userData.nxNoOcclude = True
    drvGlass.userData.nxNoShadow = True
    drvHandleLocal = [0.060, handleY - 0.48, -(doorFrontZ - handleZ)]
    K.roundedBox(driverDoor, chrome, drvHandleLocal[0], drvHandleLocal[1], drvHandleLocal[2], 0.026, 0.024, 0.135,
        Obj(radius=0.006, segments=2)).name = f"{js_text(name)}.doorHandleMeshL"
    for dz in [-0.048, 0.048]:
        K.box(driverDoor, chrome, drvHandleLocal[0] - 0.020, drvHandleLocal[1], drvHandleLocal[2] + dz, 0.036, 0.020,
            0.022).name = f"{js_text(name)}.doorHandlePostL"
    # Visible sculpted interior door-pull handle + mounting bosses inboard of driverDoorPanel (ergonomic seated reach at full open!)
    drvPullInLocal = [-0.080, handleY - 0.48 + 0.05, -doorLen * 0.35]
    K.roundedBox(driverDoor, chrome, drvPullInLocal[0], drvPullInLocal[1], drvPullInLocal[2], 0.022, 0.024, 0.155,
        Obj(radius=0.006, segments=2)).name = f"{js_text(name)}.driverDoorPullInL"
    for dz in [-0.062, 0.062]:
        K.box(driverDoor, chrome, drvPullInLocal[0] + 0.024, drvPullInLocal[1], drvPullInLocal[2] + dz, 0.044, 0.022,
            0.022).name = f"{js_text(name)}.driverDoorPullPostL"
    doorPullInLAnchor = gripAnchor(K, driverDoor, f"{js_text(name)}.doorPullInL", drvPullInLocal[0], drvPullInLocal[1],
        drvPullInLocal[2], "handle_grip")

    # ── Twin Hinged Rear Cargo Doors (-Z, Articulated via setCargoOpen(0..1)) ─
    cargoDoorW = halfW - 0.08
    rearDoors = []
    for sx, tag in [[1, "L"], [-1, "R"]]:
        rd = K.dynamic(body, f"{js_text(name)}.cargoDoor{js_text(tag)}", sx * (halfW - 0.06), cargoFloorY, rearZ)
        K.roundedBox(rd, lowerPaint, -sx * cargoDoorW * 0.5, (waistY - cargoFloorY) * 0.5, 0, cargoDoorW - 0.01,
            waistY - cargoFloorY, 0.06, Obj(radius=0.010,
            segments=2)).name = f"{js_text(name)}.cargoDoorLow{js_text(tag)}"
        K.roundedBox(rd, upperPaint, -sx * cargoDoorW * 0.5, (waistY + roofBotY - 0.04) * 0.5 - cargoFloorY, 0,
            cargoDoorW - 0.01, roofBotY - 0.04 - waistY, 0.06, Obj(radius=0.010,
            segments=2)).name = f"{js_text(name)}.cargoDoorUp{js_text(tag)}"
        K.box(rd, chrome, -sx * (cargoDoorW - 0.08), waistY - cargoFloorY - 0.06, -0.044, 0.024, 0.12,
            0.028).name = f"{js_text(name)}.cargoHandle{js_text(tag)}"
        rearDoors.append(Obj(sx=sx, node=rd))

    # ── Visible Cab Interior: Dashboard, Angled Steering Wheel & Two Bracketed Seats (C1, inboard of front wheelhouses!)
    seatTopY = 0.840
    K.roundedBox(body, lowerPaint, 0, 1.12, 1.98, 1.62, 0.22, 0.28, Obj(radius=0.03,
        segments=2)).name = f"{js_text(name)}.dashboard"
    swCenter = [0.32, 1.36, 1.72]
    K.rod(body, iron, [0.32, 1.02, 1.96], swCenter, 0.020, 10).name = f"{js_text(name)}.steerColumn"
    swGroup = K.anchor(body, f"{js_text(name)}.steeringWheelGroup", swCenter[0], swCenter[1], swCenter[2])
    swGroup.rotation.x = 0.44
    swRim = K.ring(swGroup, rubber, 0, 0, 0, 0.195, 0.014, 28, 10)
    swRim.rotation.x = 0
    swRim.name = f"{js_text(name)}.steerRim"
    for i in range(3):
        a = div(i, 3) * tau - pi / 2
        K.rod(swGroup, chrome, [0, 0, 0], [0.190 * cos(a), 0.190 * sin(a), 0], 0.007,
            8).name = f"{js_text(name)}.steerSpoke"
    steeringRimLAnchor = gripAnchor(K, swGroup, f"{js_text(name)}.steeringRimL", 0.195, 0, 0, "handle_grip")
    steeringRimRAnchor = gripAnchor(K, swGroup, f"{js_text(name)}.steeringRimR", -0.195, 0, 0, "handle_grip")
    for sx, tag in [[0.32, "Driver"], [-0.32, "Passenger"]]:
        cushion(K, body, upholstery, [sx, seatTopY - 0.11, 1.12], [0.46, 0.11, 0.44], Obj(radius=0.032, crown=0.010,
            detail=1)).name = f"{js_text(name)}.seatCushion{js_text(tag)}"
        cushion(K, body, upholstery, [sx, seatTopY - 0.03, 0.94], [0.44, 0.54, 0.10], Obj(radius=0.030, crown=0.008,
            detail=1)).name = f"{js_text(name)}.seatBack{js_text(tag)}"
        for bs in [-0.16, 0.16]:
            K.box(body, iron, sx + bs, seatTopY - 0.04, 0.96, 0.024, 0.12,
                0.10).name = f"{js_text(name)}.seatBracket{js_text(tag)}"
        K.boxOn(body, iron, sx, 0.49, 1.12, 0.34, seatTopY - 0.58, 0.36).name = f"{js_text(name)}.seatPed{js_text(tag)}"
    markSubtreeNoBake(sprung)

    # ── Pure Mechanical Setters ──────────────────────────────────────────────
    maxDoorAngle = 50 * DEG
    maxCargoAngle = 115 * DEG
    def setDoorOpen(u, *_):
        assertFinite(u, "u", "deliveryVan.setDoorOpen")
        driverDoor.rotation.y = -clamp(u, 0, 1) * maxDoorAngle
    def setCargoOpen(u, *_):
        assertFinite(u, "u", "deliveryVan.setCargoOpen")
        t = clamp(u, 0, 1)
        for item in rearDoors:
            sx, node = item.sx, item.node
            node.rotation.y = sx * t * maxCargoAngle
    def setRoll(rad, *_):
        assertFinite(rad, "rad", "deliveryVan.setRoll")
        for w in wheels:
            w.rotation.x = rad
    def setSteer(rad, *_):
        assertFinite(rad, "rad", "deliveryVan.setSteer")
        a = clamp(rad, -0.55, 0.55)
        L = axleFrontZ - axleRearZ
        W = trackHalfX * 2
        tanA = math.tan(a)
        for item in frontSteerPivots:
            sx, hub = item.sx, item.hub
            hub.rotation.y = 0 if abs(tanA) < 1e-6 else math.atan(L * tanA / max(0.4, L - sx * 0.5 * W * tanA))
        swGroup.rotation.z = -a * 2.4
    def setSuspension(pitch=undefined, roll=undefined, heave=undefined, *_):
        if pitch is undefined:
            pitch = 0
        if roll is undefined:
            roll = 0
        if heave is undefined:
            heave = 0
        assertFinite(pitch, "pitch", "deliveryVan.setSuspension")
        sprung.rotation.order = "YXZ"
        sprung.rotation.set(clamp(pitch, -0.10, 0.10), 0, clamp(roll, -0.12, 0.12))
        sprung.position.y = wheelR + clamp(heave, -0.05, 0.05)
    setDoorOpen(default(o.doorOpen, 0))
    setCargoOpen(default(o.cargoOpen, 0))
    if o.roll is not undefined:
        setRoll(o.roll)
    if o.steer is not undefined:
        setSteer(o.steer)

    # ── Surface Tag, Anchors & Physical Tagging ──────────────────────────────
    cargoSurface = tagSurface(g, Obj(id=f"{js_text(name)}.cargoBay", type="floor", topY=cargoFloorY,
        rect=Obj(minX=-halfW + 0.10, maxX=halfW - 0.10, minZ=rearZ + 0.08, maxZ=0.84), edges=Obj(minX="bounded",
        maxX="bounded", minZ="free", maxZ="bounded")))
    driverSeatAnchor = K.anchor(body, f"{js_text(name)}.driverSeat", 0.46, seatTopY, 1.32)
    passengerSeatAnchor = K.anchor(body, f"{js_text(name)}.passengerSeat", -0.46, seatTopY, 1.32)
    doorHandleLAnchor = gripAnchor(K, driverDoor, f"{js_text(name)}.doorHandleL", drvHandleLocal[0], drvHandleLocal[1],
        drvHandleLocal[2], "handle_grip")
    doorHandleRAnchor = gripAnchor(K, body, f"{js_text(name)}.doorHandleR", -(halfW + 0.024), handleY, handleZ,
        "handle_grip")
    steeringWheelAnchor = gripAnchor(K, swGroup, f"{js_text(name)}.steeringWheel", 0, 0.195, 0, "handle_grip")
    stepAnchor = K.anchor(body, f"{js_text(name)}.step", halfW - 0.02, stepY + 0.018, 1.12)
    cargoAnchor = K.anchor(body, f"{js_text(name)}.cargo", 0, cargoFloorY, -0.66)

    solids = [solidSpan("body", -halfW, halfW, 0.32, roofTopY, rearZ, frontZ)]
    tagFurniture(g, merge(Obj(id=name, kind="delivery_van", solids=solids, grounded=True), bodySpec(g,
        VEHICLE_VARIANTS["roof.delivery_van"])))
    tagAnchors(g, Obj(seat=Obj(node=body, at=[0.46, seatTopY, 1.32], y=[0, 1, 0], z=[0, 0, 1], height=seatTopY,
        width=0.50, depth=0.46, sitters=1, legless=False, pitch=0.04, backPitch=0.10, backHeight=0.52, armHeight=None),
        hinge=[Obj(node=body, at=[halfW - 0.036, 0.48, doorFrontZ], x=[0, 0, -1], y=[0, 1, 0], z=[1, 0, 0], min=0,
        max=maxDoorAngle, width=doorLen, mass=28, inertia=8.8, name="driverDoor")], handle=[Obj(node=driverDoor,
        at=drvHandleLocal, y=[0, 0, -1], z=[1, 0, 0], kind="pull", motion="pull", arm=0.82, min=0, max=maxDoorAngle,
        radius=0.015, length=0.135, handPose="handle_grip", name="doorHandleL")], grips=[makeGripFrame(swGroup, [0,
        0.195, 0], Obj(y=[1, 0, 0], z=[0, 0, -1], radius=0.015, length=0.12, hands=2, handPose="handle_grip",
        name="steeringWheel")), *rimGrips(steeringRimLAnchor, steeringRimRAnchor, 0.014), barGrip(driverDoor,
        "doorHandleL", drvHandleLocal, [0, 0, -1], [0, 1, 0], 0.013, 0.135), barGrip(driverDoor, "doorPullInL",
        drvPullInLocal, [0, 0, 1], [0, 1, 0], 0.012, 0.155)], rest=[Obj(node=body, at=[halfW - 0.02, stepY + 0.018,
        1.12], y=[0, 1, 0], z=[1, 0, 0], kind="foot", width=0.36, depth=0.22, name="step")]))

    return expose(g, Obj(setDoorOpen=setDoorOpen, setCargoOpen=setCargoOpen, setRoll=setRoll, setSteer=setSteer,
        setSuspension=setSuspension), Obj(driverSeat=driverSeatAnchor, passengerSeat=passengerSeatAnchor,
        doorHandleL=doorHandleLAnchor, doorHandleR=doorHandleRAnchor, doorPullInL=doorPullInLAnchor,
        steeringWheel=steeringWheelAnchor, steeringRimL=steeringRimLAnchor, steeringRimR=steeringRimRAnchor,
        step=stepAnchor, cargo=cargoAnchor, wheels=wheels, sprung=sprung), Obj(era=[1950, None],
        wheelbase=axleFrontZ - axleRearZ, wheelRadius=wheelR, cargoFloorY=cargoFloorY, seatY=seatTopY, stepY=stepY,
        surfaceId=cargoSurface.id))

# ═════════════════════════════════════════════════════════════════════════════
# 9. CITY BUS (era: 1955 .. present — Classic Urban Transit Bus)
# ═════════════════════════════════════════════════════════════════════════════
def createCityBus(K=undefined, parent=undefined, opts=undefined, *_):
    """Classic mid-century urban transit bus with Prussian blue & cream livery, 5 large glazed
    passenger window bays per side, visible interior seat rows & chrome grab stanchions,
    illuminated destination headsign (`LINE 4 · CENTRAL`) recessed cleanly inside the front
    brow fascia strictly below the rounded roof crown (zero overlap!), folding passenger
    entry doors (`setDoorsOpen(0..1)`), recessed 2-riser boarding steps, driver cockpit,
    and 4 heavy transit tires (`setRoll(rad)`, `setSteer(rad)`) flush at `y = 0.000 m`.
    """
    if opts is undefined:
        opts = Obj()
    o = assertOpts(opts, "createCityBus")
    assertHexOptional(o.color, "color", "createCityBus")
    name = uid("CityBus", o.name)
    g = seat(K.anchor(parent, name), o)

    lowerPaint = makeEnamelMaterial(K, o.color if truthy(o.color) else "#2A4E6C", "vehicle.bus.lower",
        Obj(roughness=0.30, metalness=0.26, seed=223))
    upperPaint = makeEnamelMaterial(K, o.upperColor or "#E2D9C5", "vehicle.bus.upper", Obj(roughness=0.34,
        metalness=0.14, seed=227))
    roofPaint = makeEnamelMaterial(K, "#C9C2B2", "vehicle.bus.roof", Obj(roughness=0.42, metalness=0.16, seed=229))
    floorMat = makeUpholsteryMaterial(K, "#474644", "vehicle.bus.floor", Obj(roughness=0.86, weave=True, seed=233))
    seatCloth = makeUpholsteryMaterial(K, "#7B342E", "vehicle.bus.seat", Obj(roughness=0.80, weave=True, seed=239))
    tireMat = makeTireTreadMaterial(K, "vehicle.bus.tire", Obj(hex="#252423", seed=241))
    headsignMat = makeDestinationSignMaterial(K, o.destination or "LINE 4 · CENTRAL", "vehicle.bus.headsign")
    chrome = K.mat("#DFE2E6", 0.16, 0.88, Obj(name="vehicle.bus.chrome"))
    iron = K.m.castIron
    rubber = K.m.rubber
    glass = K.m.clearGlass
    lampLens = K.m.gasGlow
    ruby = K.mat("#A82020", 0.24, 0.10, Obj(name="vehicle.bus.ruby"))
    amber = K.mat("#D48422", 0.26, 0.08, Obj(name="vehicle.bus.amber"))

    # Dimensions: W = 2.42 m, L = 7.56 m, H = 2.94 m, wheelR = 0.450 m flush at y = 0.000 m!
    wheelR = 0.450
    tireW = 0.250
    halfW = 1.200
    frontZ = 3.740
    rearZ = -3.740
    axleFrontZ = 2.020
    axleRearZ = -1.960
    trackHalfX = 0.940
    floorY = 0.780
    stepY = 0.340
    waistY = 1.460
    lintelY = 2.400
    roofBotY = 2.760
    roofTopY = 2.940
    doorFrontZ = 3.520
    doorRearZ = 2.660
    doorW = doorFrontZ - doorRearZ  # 0.86 m doorway opening on +X side!

    # D10: Sprung bus body pivots around (0, wheelR, 0) while axles & 4 tires stay planted on y = 0.000 m!
    sprung = K.dynamic(g, f"{js_text(name)}.sprung", 0, wheelR, 0)
    body = K.anchor(sprung, f"{js_text(name)}.body", 0, -wheelR, 0)

    # ── 4 Heavy Transit Tires (Flush at y = 0.000 m!) ────────────────────────
    wheels = []
    frontSteerPivots = []
    for sx, sz, tag, isFront in [[1, axleFrontZ, "FL", True], [-1, axleFrontZ, "FR", True], [1, axleRearZ, "RL", False],
            [-1, axleRearZ, "RR", False]]:
        steerHub = K.dynamic(g, f"{js_text(name)}.steerHub{js_text(tag)}", sx * trackHalfX, wheelR,
            sz) if isFront else None
        wg = K.dynamic(steerHub, f"{js_text(name)}.wheel{js_text(tag)}", 0, 0, 0) if isFront else K.dynamic(g,
            f"{js_text(name)}.wheel{js_text(tag)}", sx * trackHalfX, wheelR, sz)
        hw = tireW / 2
        addXAlignedLathe(K, wg, tireMat, [[0.265, -hw * 0.88], [0.395, -hw], [wheelR - 0.018, -hw * 0.92], [wheelR,
            -hw * 0.66], [wheelR, hw * 0.66], [wheelR - 0.018, hw * 0.92], [0.395, hw], [0.265, hw * 0.88], [0.265,
            -hw * 0.88]], f"{js_text(name)}.tire{js_text(tag)}", 32)
        addXAlignedLathe(K, wg, upperPaint, [[0, -hw * 0.64], [0.270, -hw * 0.64], [0.270, hw * 0.64], [0, hw * 0.64]],
            f"{js_text(name)}.rim{js_text(tag)}", 22)
        addXAlignedLathe(K, wg, chrome, [[0, hw * 0.50 if sx > 0 else -hw * 0.96], [0.13,
            hw * 0.50 if sx > 0 else -hw * 0.96], [0.13, hw * 0.96 if sx > 0 else -hw * 0.50], [0,
            hw * 0.96 if sx > 0 else -hw * 0.50]], f"{js_text(name)}.hub{js_text(tag)}", 16)
        markSubtreeNoBake(steerHub or wg)
        wheels.append(wg)
        if steerHub:
            frontSteerPivots.append(Obj(sx=sx, hub=steerHub))
    for az in [axleFrontZ, axleRearZ]:
        ax = K.cyl(g, iron, 0, wheelR, az, 0.048, trackHalfX * 2, 12)
        ax.rotation.z = pi / 2
        ax.name = f"{js_text(name)}.axle"
        for sx in [-1, 1]:
            K.cyl(body, iron, sx * 0.48, wheelR + 0.14, az, 0.052, 0.34, 12).name = f"{js_text(name)}.airSpring"
    # C1: Bus chassis frame narrowed to 1.06 m (x in [-0.53, +0.53]) so steered front tires (inner X = 0.62 m) have >= 90 mm clearance!
    K.box(body, iron, 0, 0.48, 0, 1.06, 0.12, 6.80).name = f"{js_text(name)}.chassisFrame"
    K.box(body, floorMat, 0, floorY - 0.04, -0.50, 1.12, 0.08, 6.32).name = f"{js_text(name)}.cabinFloor"
    K.box(body, floorMat, -0.26, floorY - 0.04, 3.12, halfW + 0.48, 0.08,
        0.98).name = f"{js_text(name)}.cabinFloorFront"
    for sx in [-1, 1]:
        K.box(body, floorMat, sx * 0.85, floorY - 0.04, (-3.66 + -2.52) * 0.5, 0.58, 0.08,
            1.14).name = f"{js_text(name)}.cabinFloorRearWing"
        K.box(body, floorMat, sx * 0.85, floorY - 0.04, (-1.40 + 1.46) * 0.5, 0.58, 0.08,
            2.86).name = f"{js_text(name)}.cabinFloorMidWing"
        for az, innerX, archR in [[axleFrontZ, 0.55, 0.568], [axleRearZ, 0.72, 0.545]]:
            K.box(body, floorMat, sx * (innerX + (halfW - 0.04 - innerX) * 0.5), 1.045, az, halfW - 0.04 - innerX, 0.05,
                archR * 2.02).name = f"{js_text(name)}.wheelhouseCap"
            # Full-depth inner wheelhouse wall extending down to chassis frame (y = 0.44..1.05 m, 0 mm see-through gap!).
            K.box(body, iron, sx * innerX, 0.745, az, 0.03, 0.61, archR
                * 2.04).name = f"{js_text(name)}.wheelhouseInnerWall"
            # Fore & aft lower wheel-well splash bulkheads sealing arch ends cleanly down to body skirt!
            for dz in [-1, 1]:
                K.box(body, iron, sx * (innerX + (halfW - 0.04 - innerX) * 0.5), 0.54, az + dz * (archR + 0.01),
                    halfW - 0.04 - innerX, 0.22, 0.024).name = f"{js_text(name)}.wheelhouseSplashEnd"

    # ── Bus Side Walls, Cut Semicircular Wheel Arches (C1!), 5 Glazed Passenger Bays & Rear Wall
    winCenters = [-2.82, -1.56, -0.30, 0.96, 2.22]
    wallT = 0.090
    busArches = [Obj(cz=axleRearZ, cy=wheelR, rx=0.545, ry=0.545), Obj(cz=axleFrontZ, cy=wheelR, rx=0.568, ry=0.568)]
    for sx_2 in [-1, 1]:
        wx = sx_2 * (halfW - wallT / 2)
        if sx_2 < 0:
            addArchSideWall(K, body, lowerPaint, Obj(xCenter=wx, wallT=wallT, zMin=rearZ, zMax=frontZ, yBot=0.46,
                yTop=waistY, arches=busArches, segs=20, name=f"{js_text(name)}.sideLowerR"))
        else:
            addArchSideWall(K, body, lowerPaint, Obj(xCenter=wx, wallT=wallT, zMin=rearZ, zMax=doorRearZ, yBot=0.46,
                yTop=waistY, arches=busArches, segs=20, name=f"{js_text(name)}.sideLowerL"))
            K.roundedBox(body, lowerPaint, wx, (0.46 + waistY) * 0.5, (frontZ + doorFrontZ) * 0.5, wallT, waistY - 0.46,
                frontZ - doorFrontZ, Obj(radius=0.012, segments=2)).name = f"{js_text(name)}.sideFrontPostL"
        for az_2, innerX_2, archR_2 in [[axleFrontZ, 0.55, 0.568], [axleRearZ, 0.72, 0.545]]:
            def fn(u, v):
                a = lerp(0.02 * pi, 0.98 * pi, u)
                x = sx_2 * lerp(halfW - 0.02, innerX_2, v)
                return [x, wheelR + archR_2 * sin(a), az_2 + archR_2 * cos(a)]
            liner = shell(K, body, iron, fn, Obj(nu=16, nv=3, thickness=0.020))
            liner.name = f"{js_text(name)}.wheelArchLiner"
            archPts = []
            for i in range(16 + 1):
                a = lerp(0.02 * pi, 0.98 * pi, div(i, 16))
                archPts.append([sx_2 * (halfW - 0.008), wheelR + (archR_2 + 0.006) * sin(a),
                    az_2 + (archR_2 + 0.006) * cos(a)])
            sweep(K, body, chrome, archPts, Obj(w=0.042, t=0.024, corner=0.5,
                segments=8)).name = f"{js_text(name)}.wheelArchTrim"
        K.roundedBox(body, upperPaint, wx, (lintelY + roofBotY) * 0.5, 0, wallT, roofBotY - lintelY, frontZ - rearZ,
            Obj(radius=0.010, segments=2)).name = f"{js_text(name)}.sideUpper"
        trimLen = frontZ - rearZ if sx_2 < 0 else doorRearZ - rearZ
        trimZ = 0 if sx_2 < 0 else (doorRearZ + rearZ) * 0.5
        K.box(body, chrome, sx_2 * (halfW + 0.006), waistY - 0.02, trimZ, 0.016, 0.042,
            trimLen).name = f"{js_text(name)}.beltRail"
        rubSpans = [[rearZ + 0.04, -2.52], [-1.40, 1.46], [2.58, frontZ - 0.04]] if sx_2 < 0 else [[rearZ + 0.04,
            -2.52], [-1.40, 1.46]]
        for z0, z1, *_ in rubSpans:
            K.box(body, chrome, sx_2 * (halfW + 0.006), 0.72, (z0 + z1) * 0.5, 0.016, 0.036,
                z1 - z0).name = f"{js_text(name)}.rubRail"

        K.box(body, upperPaint, wx, (waistY + lintelY) * 0.5, -3.55, wallT, lintelY - waistY,
            0.34).name = f"{js_text(name)}.winPillarRearCorner"
        pillarZs = [-2.19, -0.93, 0.33, 1.59, 2.66, 3.60]
        for pz in pillarZs:
            if sx_2 > 0 and pz > 2.68 and pz < 3.50:
                continue
            K.box(body, upperPaint, wx, (waistY + lintelY) * 0.5, pz, wallT, lintelY - waistY,
                0.16).name = f"{js_text(name)}.winPillar"
        for wi, wz in enumerate(winCenters):
            isDoorAdj = sx_2 > 0 and wi == len(winCenters) - 1
            paneW = 0.94 if isDoorAdj else 1.14
            paneZ = 2.12 if isDoorAdj else wz
            pane = K.box(body, glass, sx_2 * (halfW - 0.05), (waistY + lintelY) * 0.5, paneZ, 0.010,
                lintelY - waistY + 0.02, paneW)
            pane.name = f"{js_text(name)}.sideGlass"
            pane.userData.nxNoOcclude = True
            pane.userData.nxNoShadow = True
        if sx_2 < 0:
            drvSideGlass = K.box(body, glass, -(halfW - 0.05), (waistY + lintelY) * 0.5, 3.12, 0.010,
                lintelY - waistY + 0.02, 0.88)
            drvSideGlass.name = f"{js_text(name)}.driverSideGlass"
            drvSideGlass.userData.nxNoOcclude = True
            drvSideGlass.userData.nxNoShadow = True

    # Rear wall with fully seated rear window (C1: 0 mm gap into rearLower/rearUpper/pillars!)
    K.roundedBox(body, lowerPaint, 0, (0.46 + waistY) * 0.5, rearZ + 0.045, halfW * 2, waistY - 0.46, 0.09,
        Obj(radius=0.018, segments=2)).name = f"{js_text(name)}.rearLower"
    K.roundedBox(body, upperPaint, 0, (lintelY + roofBotY) * 0.5, rearZ + 0.045, halfW * 2, roofBotY - lintelY, 0.09,
        Obj(radius=0.014, segments=2)).name = f"{js_text(name)}.rearUpper"
    rearGlass = K.box(body, glass, 0, (waistY + lintelY) * 0.5, rearZ + 0.045, halfW * 2 - 0.14,
        lintelY - waistY + 0.04, 0.012)
    rearGlass.name = f"{js_text(name)}.rearGlass"
    rearGlass.userData.nxNoOcclude = True
    rearGlass.userData.nxNoShadow = True

    # Front fascia, wide panoramic windscreen & ILLUMINATED HEADSIGN FLUSH INSIDE BROW BELOW ROOF!
    K.roundedBox(body, lowerPaint, 0, (0.46 + waistY) * 0.5, frontZ - 0.05, halfW * 2, waistY - 0.46, 0.12,
        Obj(radius=0.025, segments=2)).name = f"{js_text(name)}.frontLower"
    K.roundedBox(body, upperPaint, 0, (lintelY + roofBotY) * 0.5, frontZ - 0.05, halfW * 2 - 0.04, roofBotY - lintelY,
        0.12, Obj(radius=0.018, segments=2)).name = f"{js_text(name)}.frontBrow"
    busWS = K.box(body, glass, 0, (waistY + lintelY) * 0.5, frontZ - 0.04, halfW * 2 - 0.14, lintelY - waistY + 0.04,
        0.012)
    busWS.name = f"{js_text(name)}.windscreen"
    busWS.userData.nxNoOcclude = True
    busWS.userData.nxNoShadow = True
    K.box(body, chrome, 0, (waistY + lintelY) * 0.5, frontZ - 0.03, 0.032, lintelY - waistY + 0.04,
        0.032).name = f"{js_text(name)}.wsDivider"

    headY = 2.575
    headW = 1.24
    headH = 0.210
    K.roundedBox(body, iron, 0, headY, frontZ + 0.018, headW, headH, 0.044, Obj(radius=0.008,
        segments=2)).name = f"{js_text(name)}.headsignBox"
    hsGeo = T.BoxGeometry(headW - 0.04, headH - 0.036, 0.008)
    K.ensureOutward(hsGeo)
    hsPlaque = K.solid(K.mesh(body, hsGeo, headsignMat, 0, headY, frontZ + 0.042))
    hsPlaque.name = f"{js_text(name)}.headsignFace"

    cushion(K, body, roofPaint, [0, roofBotY - 0.010, 0], [halfW * 2 - 0.04, 0.155, frontZ - rearZ - 0.04],
        Obj(radius=0.065, crown=0.045, detail=1)).name = f"{js_text(name)}.busRoof"

    # Chrome front/rear bumpers firmly bracketed into body (C1: 0 mm gap!)
    K.roundedBox(body, chrome, 0, 0.50, frontZ + 0.07, halfW * 2 + 0.04, 0.14, 0.10, Obj(radius=0.024,
        segments=2)).name = f"{js_text(name)}.bumperFront"
    K.roundedBox(body, chrome, 0, 0.50, rearZ - 0.07, halfW * 2 + 0.04, 0.14, 0.10, Obj(radius=0.024,
        segments=2)).name = f"{js_text(name)}.bumperRear"
    for bx in [-0.66, 0.66]:
        K.box(body, iron, bx, 0.50, frontZ - 0.04, 0.06, 0.07, 0.28).name = f"{js_text(name)}.bumperBracketFront"
        K.box(body, iron, bx, 0.50, rearZ + 0.04, 0.06, 0.07, 0.28).name = f"{js_text(name)}.bumperBracketRear"
    K.roundedBox(body, iron, 0, 0.88, frontZ + 0.015, 0.96, 0.28, 0.04, Obj(radius=0.015,
        segments=2)).name = f"{js_text(name)}.frontGrille"
    for i in range(-3, 3 + 1):
        K.box(body, chrome, 0, 0.88 + i * 0.036, frontZ + 0.038, 0.88, 0.014, 0.016).name = f"{js_text(name)}.grilleBar"
    for sx in [-1, 1]:
        hl = K.cyl(body, chrome, sx * 0.84, 0.92, frontZ + 0.015, 0.115, 0.05, 20)
        hl.rotation.x = pi / 2
        hl.name = f"{js_text(name)}.headlamp"
        lens = K.cyl(body, lampLens, sx * 0.84, 0.92, frontZ + 0.042, 0.096, 0.014, 20)
        lens.rotation.x = pi / 2
        lens.name = f"{js_text(name)}.headlampLens"
        K.roundedBox(body, ruby, sx * 0.94, 0.94, rearZ - 0.01, 0.11, 0.24, 0.04, Obj(radius=0.012,
            segments=2)).name = f"{js_text(name)}.rearTail"
        K.roundedBox(body, amber, sx * 0.94, 0.76, rearZ - 0.01, 0.11, 0.09, 0.04, Obj(radius=0.010,
            segments=2)).name = f"{js_text(name)}.rearTurn"

    # ── Folding Bi-Fold Entry Doors (+X) & 2-Riser Recessed Boarding Steps ───
    K.roundedBox(body, iron, halfW - 0.18, stepY - 0.02, (doorFrontZ + doorRearZ) * 0.5, 0.34, 0.04, doorW - 0.04,
        Obj(radius=0.006, segments=2)).name = f"{js_text(name)}.entryStep1"
    K.roundedBox(body, iron, halfW - 0.38, 0.56 - 0.02, (doorFrontZ + doorRearZ) * 0.5, 0.32, 0.04, doorW - 0.04,
        Obj(radius=0.006, segments=2)).name = f"{js_text(name)}.entryStep2"
    # Step riser kick-plates & fore/aft step-well bulkhead closures sealing the front end under the bumper (0 mm open hole!).
    K.box(body, iron, halfW - 0.32, (stepY + 0.56) * 0.5 - 0.02, (doorFrontZ + doorRearZ) * 0.5, 0.04, 0.24,
        doorW - 0.04).name = f"{js_text(name)}.entryRiser1"
    K.box(body, iron, halfW - 0.50, (0.56 + floorY) * 0.5 - 0.02, (doorFrontZ + doorRearZ) * 0.5, 0.04, 0.24,
        doorW - 0.04).name = f"{js_text(name)}.entryRiser2"
    K.box(body, iron, halfW - 0.27, (stepY - 0.02 + floorY) * 0.5, doorFrontZ - 0.015, 0.52, floorY - stepY + 0.06,
        0.032).name = f"{js_text(name)}.stepWellFrontBulkhead"
    K.box(body, iron, halfW - 0.27, (stepY - 0.02 + floorY) * 0.5, doorRearZ + 0.015, 0.52, floorY - stepY + 0.06,
        0.032).name = f"{js_text(name)}.stepWellRearBulkhead"
    K.rod(body, chrome, [halfW - 0.10, stepY - 0.02, doorRearZ + 0.05], [halfW - 0.10, lintelY + 0.04,
        doorRearZ + 0.05], 0.018, 10).name = f"{js_text(name)}.entryGrabPole"

    leafW = doorW * 0.5 - 0.01
    leafH = lintelY - stepY
    busDoorFront = K.dynamic(body, f"{js_text(name)}.doorLeafFront", halfW - 0.04, stepY, doorFrontZ)
    busDoorRear = K.dynamic(body, f"{js_text(name)}.doorLeafRear", halfW - 0.04, stepY, doorRearZ)
    for leaf, sz, tag in [[busDoorFront, -1, "F"], [busDoorRear, 1, "R"]]:
        zMid = sz * leafW * 0.5
        K.roundedBox(leaf, lowerPaint, 0, (waistY - stepY) * 0.5, zMid, 0.052, waistY - stepY, leafW, Obj(radius=0.008,
            segments=2)).name = f"{js_text(name)}.doorLeafLow{js_text(tag)}"
        K.box(leaf, upperPaint, 0, leafH - 0.06, zMid, 0.048, 0.12,
            leafW).name = f"{js_text(name)}.doorLeafTop{js_text(tag)}"
        K.box(leaf, upperPaint, 0, (waistY + lintelY) * 0.5 - stepY, sz * 0.03, 0.048, lintelY - waistY,
            0.06).name = f"{js_text(name)}.doorLeafStileA{js_text(tag)}"
        K.box(leaf, upperPaint, 0, (waistY + lintelY) * 0.5 - stepY, sz * (leafW - 0.03), 0.048, lintelY - waistY,
            0.06).name = f"{js_text(name)}.doorLeafStileB{js_text(tag)}"
        dg = K.box(leaf, glass, 0, (waistY + lintelY - 0.06) * 0.5 - stepY, zMid, 0.008, lintelY - waistY - 0.08,
            leafW - 0.08)
        dg.name = f"{js_text(name)}.doorLeafGlass{js_text(tag)}"
        dg.userData.nxNoOcclude = True
        dg.userData.nxNoShadow = True

    # ── Visible Full Interior: Driver Cockpit (C1: solidly joined, ergonomic clearance!), 8 Twin Seats & Overhead Grab Poles
    seatTopY = floorY + 0.440  # 1.220 m above ground
    K.roundedBox(body, iron, -0.58, 1.32, 3.54, 0.96, 0.24, 0.40, Obj(radius=0.025,
        segments=2)).name = f"{js_text(name)}.driverDash"
    K.boxOn(body, iron, -0.58, floorY - 0.02, 3.48, 0.72, 1.24 - floorY, 0.26).name = f"{js_text(name)}.driverDashPed"
    swCenter = [-0.62, 1.68, 3.34]
    K.rod(body, iron, [-0.62, 1.12, 3.52], swCenter, 0.024, 10).name = f"{js_text(name)}.steerColumn"
    swGroup = K.anchor(body, f"{js_text(name)}.steeringWheelGroup", swCenter[0], swCenter[1], swCenter[2])
    swGroup.rotation.x = 0.42
    swRim = K.ring(swGroup, rubber, 0, 0, 0, 0.235, 0.016, 28, 10)
    swRim.rotation.x = 0
    swRim.name = f"{js_text(name)}.steerRim"
    for i in range(3):
        a = div(i, 3) * tau - pi / 2
        K.rod(swGroup, chrome, [0, 0, 0], [0.228 * cos(a), 0.228 * sin(a), 0], 0.008,
            8).name = f"{js_text(name)}.steerSpoke"
    steeringRimLAnchor = gripAnchor(K, swGroup, f"{js_text(name)}.steeringRimL", 0.235 * cos(0.25), 0.235 * sin(0.25),
        0, "handle_grip")
    steeringRimRAnchor = gripAnchor(K, swGroup, f"{js_text(name)}.steeringRimR", -0.235 * cos(0.25), 0.235 * sin(0.25),
        0, "handle_grip")
    # C1: Driver seat pedestal + backrest solidly overlapping driverSeatCushion (z=2.72 gives clean chest/thigh clearance from steerRim!).
    K.boxOn(body, iron, -0.62, floorY - 0.02, 2.72, 0.36, seatTopY - floorY - 0.06,
        0.34).name = f"{js_text(name)}.driverSeatPed"
    cushion(K, body, seatCloth, [-0.62, seatTopY - 0.10, 2.72], [0.48, 0.10, 0.44], Obj(radius=0.028, crown=0.010,
        detail=1)).name = f"{js_text(name)}.driverSeatCushion"
    cushion(K, body, seatCloth, [-0.62, seatTopY - 0.02, 2.54], [0.46, 0.52, 0.10], Obj(radius=0.026, crown=0.008,
        detail=1)).name = f"{js_text(name)}.driverSeatBack"

    # 4 rows x 2 sides of twin passenger seats + stanchions + roof-bracketed overhead grab poles (C1: 0 mm gap!)
    seatAnchors = []
    rowZs = [-2.68, -1.42, -0.16, 1.10]
    for sx in [-1, 1]:
        bx = sx * 0.68
        K.rod(body, chrome, [sx * 0.44, 2.44, -3.20], [sx * 0.44, 2.44, 2.40], 0.015,
            10).name = f"{js_text(name)}.overheadPole"
        for hz in [-2.60, 0, 2.20]:
            K.rod(body, chrome, [sx * 0.44, 2.44, hz], [sx * 0.44, roofBotY + 0.04, hz], 0.012,
                8).name = f"{js_text(name)}.overheadPoleBracket"
        for ri, rz in enumerate(rowZs):
            cushion(K, body, seatCloth, [bx, seatTopY - 0.10, rz], [0.80, 0.10, 0.44], Obj(radius=0.028, crown=0.010,
                detail=1)).name = f"{js_text(name)}.passSeatCushion"
            cushion(K, body, seatCloth, [bx, seatTopY - 0.02, rz - 0.18], [0.80, 0.50, 0.10], Obj(radius=0.026,
                crown=0.008, detail=1)).name = f"{js_text(name)}.passSeatBack"
            K.boxOn(body, iron, bx, floorY - 0.02, rz, 0.64, seatTopY - floorY - 0.06,
                0.08).name = f"{js_text(name)}.passSeatLeg"
            K.rod(body, chrome, [sx * 0.30, seatTopY + 0.44, rz - 0.18], [sx * 0.44, 2.44, rz - 0.18], 0.013,
                8).name = f"{js_text(name)}.stanchion"
            seatAnchors.append(K.anchor(body, f"{js_text(name)}.seat.{"L" if sx > 0 else "R"}{js_text(ri)}", bx,
                seatTopY, rz))
    markSubtreeNoBake(sprung)

    # ── Pure Mechanical Setters ──────────────────────────────────────────────
    def setDoorsOpen(u, *_):
        assertFinite(u, "u", "cityBus.setDoorsOpen")
        t = clamp(u, 0, 1)
        a = t * 84 * DEG
        busDoorFront.rotation.y = -a
        busDoorRear.rotation.y = a
    def setRoll(rad, *_):
        assertFinite(rad, "rad", "cityBus.setRoll")
        for w in wheels:
            w.rotation.x = rad
    def setSteer(rad, *_):
        assertFinite(rad, "rad", "cityBus.setSteer")
        a = clamp(rad, -0.52, 0.52)
        L = axleFrontZ - axleRearZ
        W = trackHalfX * 2
        tanA = math.tan(a)
        for item in frontSteerPivots:
            sx, hub = item.sx, item.hub
            hub.rotation.y = 0 if abs(tanA) < 1e-6 else math.atan(L * tanA / max(0.5, L - sx * 0.5 * W * tanA))
        swGroup.rotation.z = -a * 2.8
    def setSuspension(pitch=undefined, roll=undefined, heave=undefined, *_):
        if pitch is undefined:
            pitch = 0
        if roll is undefined:
            roll = 0
        if heave is undefined:
            heave = 0
        assertFinite(pitch, "pitch", "cityBus.setSuspension")
        sprung.rotation.order = "YXZ"
        sprung.rotation.set(clamp(pitch, -0.08, 0.08), 0, clamp(roll, -0.10, 0.10))
        sprung.position.y = wheelR + clamp(heave, -0.05, 0.05)
    setDoorsOpen(default(o.doorsOpen, 0))
    if o.roll is not undefined:
        setRoll(o.roll)
    if o.steer is not undefined:
        setSteer(o.steer)

    # ── Anchors & Physical Tagging ───────────────────────────────────────────
    doorAnchor = K.anchor(body, f"{js_text(name)}.door", halfW - 0.04, floorY, (doorFrontZ + doorRearZ) * 0.5)
    stepAnchor = K.anchor(body, f"{js_text(name)}.step", halfW - 0.18, stepY + 0.002, (doorFrontZ + doorRearZ) * 0.5)
    grabRailAnchor = gripAnchor(K, body, f"{js_text(name)}.grabRail", halfW - 0.10, 1.32, doorRearZ + 0.05,
        "handle_grip")
    driverSeatAnchor = K.anchor(body, f"{js_text(name)}.driverSeat", -0.62, seatTopY, 2.72)
    steeringWheelAnchor = gripAnchor(K, swGroup, f"{js_text(name)}.steeringWheel", 0, 0.235, 0, "handle_grip")

    solids = [solidSpan("body", -halfW, halfW, 0.34, roofTopY, rearZ, frontZ)]
    tagFurniture(g, merge(Obj(id=name, kind="city_bus", solids=solids, grounded=True), bodySpec(g,
        VEHICLE_VARIANTS["roof.city_bus"])))
    tagAnchors(g, Obj(seat=Obj(node=body, at=[-0.62, seatTopY, 2.72], y=[0, 1, 0], z=[0, 0, 1], height=seatTopY,
        width=0.48, depth=0.44, sitters=1, legless=False, pitch=0.02, backPitch=0.08, backHeight=0.50, armHeight=None),
        grips=[barGrip(grabRailAnchor, "grabRail", [0, 0, 0], [0, 1, 0], [0.4, 0, -1], 0.018, 0.85, "support"),
        makeGripFrame(swGroup, [0, 0.235, 0], Obj(y=[1, 0, 0], z=[0, 0, -1], radius=0.017, length=0.14, hands=2,
        handPose="handle_grip", name="steeringWheel")), *rimGrips(steeringRimLAnchor, steeringRimRAnchor, 0.016)],
        rest=[Obj(node=body, at=[halfW - 0.18, stepY + 0.002, (doorFrontZ + doorRearZ) * 0.5], y=[0, 1, 0], z=[1, 0, 0],
        kind="foot", width=0.82, depth=0.34, name="step")]))

    return expose(g, Obj(setDoorsOpen=setDoorsOpen, setRoll=setRoll, setSteer=setSteer, setSuspension=setSuspension),
        Obj(door=doorAnchor, step=stepAnchor, grabRail=grabRailAnchor, driverSeat=driverSeatAnchor,
        steeringWheel=steeringWheelAnchor, steeringRimL=steeringRimLAnchor, steeringRimR=steeringRimRAnchor,
        seats=seatAnchors, wheels=wheels, sprung=sprung), Obj(era=[1955, None], wheelbase=axleFrontZ - axleRearZ,
        wheelRadius=wheelR, floorY=floorY, stepY=stepY, seatY=seatTopY))

# ═════════════════════════════════════════════════════════════════════════════
# 10. HARBOR LAUNCH (era: 1895 .. present — Wooden Commuter Motorboat / Ferry)
# ═════════════════════════════════════════════════════════════════════════════
def createHarborLaunch(K, parent, opts=undefined, *_):
    """Classic varnished-teak & ivory wooden harbor commuter launch / motor ferry boat with
    displacement hull & navy waterline stripe, forward glazed mahogany wheelhouse cabin
    with brass helm wheel & navigation lamps, aft open teak passenger cockpit with side
    bench seating, brass perimeter railing with explicit `+X` side boarding gap & step,
    and stern 3-blade bronze propeller (`setPropellerSpin(rad)`) + rudder (`setRudder(rad)`).
    Grounded flush on oak keel & bilge runners at `y = 0.000 m`.
    """
    if opts is undefined:
        opts = Obj()
    o = assertOpts(opts, "createHarborLaunch")
    assertHexOptional(o.hullColor, "hullColor", "createHarborLaunch")
    name = uid("HarborLaunch", o.name)
    g = seat(K.anchor(parent, name), o)

    hullWhite = makeEnamelMaterial(K, o.hullColor or "#E4DDD0", "vehicle.launch.hull", Obj(roughness=0.34,
        metalness=0.10, seed=251))
    bootNavy = makeEnamelMaterial(K, "#213B52", "vehicle.launch.navy", Obj(roughness=0.38, metalness=0.14, seed=257))
    mahogany = makeWoodPlankMaterial(K, "#6E3F24", "vehicle.launch.mahogany", Obj(roughness=0.46, planks=6, seed=263))
    teakDeck = makeWoodPlankMaterial(K, "#946B43", "vehicle.launch.teak", Obj(roughness=0.62, planks=10, seed=269))
    roofCream = makeEnamelMaterial(K, "#DDD5C4", "vehicle.launch.roof", Obj(roughness=0.44, metalness=0.08, seed=271))
    brass = K.m.brass
    glass = K.m.clearGlass
    lampGlow = K.m.gasGlow
    ruby = K.mat("#A82020", 0.24, 0.10, Obj(name="vehicle.launch.port"))
    emerald = K.mat("#207A48", 0.24, 0.10, Obj(name="vehicle.launch.stbd"))

    # Dimensions: LOA = 4.86 m (z in [-2.40, +2.46]), Beam = 1.68 m, grounded flush at y = 0.000 m!
    halfLen = 2.400
    maxHalfBeam = 0.835
    deckY = 0.260

    def launchHullPoint(u, v, side=undefined, off=0):
        if side is undefined:
            side = 1
        z = lerp(-halfLen, halfLen, u)
        bowTaper = power(max(0, 1 - (u - 0.66) / 0.34), 0.64) if u > 0.66 else 1.0
        sternTaper = lerp(0.84, 1.0, power(u / 0.24, 0.7)) if u < 0.24 else 1.0
        beam = max(0.025, maxHalfBeam * min(bowTaper, sternTaper))
        sheerY = 0.720 + 0.185 * power(max(0, (u - 0.50) / 0.50), 1.9) + 0.03 * max(0, (0.50 - u) / 0.50) ** 2
        baseY = 0.045 + 0.06 * max(0, (u - 0.70) / 0.30) ** 2
        # Broad flat-floored displacement commuter launch bilge so interior deck & seats fit cleanly inside!
        wProfile = power(v, 0.34) * beam + 0.024 * math.sin(v * pi) * min(bowTaper, sternTaper)
        yProfile = lerp(baseY, sheerY, power(v, 1.18))
        return [side * (wProfile + off), yProfile, z]

    def launchHullHalfWidthAtY(u, targetY, off=-0.04):
        sheerY = 0.720 + 0.185 * power(max(0, (u - 0.50) / 0.50), 1.9) + 0.03 * max(0, (0.50 - u) / 0.50) ** 2
        baseY = 0.045 + 0.06 * max(0, (u - 0.70) / 0.30) ** 2
        t = clamp((targetY - baseY) / max(0.05, sheerY - baseY), 0.04, 1.0)
        v = power(t, 1 / 1.18)
        return max(0.04, launchHullPoint(u, v, 1, off)[0])

    # ── Displacement Hull Sides (Navy Boot-Top + Crisp Crimson Waterline C6 + Ivory Topsides)
    for side in [-1, 1]:
        lowerHull = shell(K, g, bootNavy, lambda u, t: launchHullPoint(u, lerp(0, 0.34, t), side, 0), Obj(nu=26, nv=6,
            thickness=0.024))
        lowerHull.name = f"{js_text(name)}.hullLower{"L" if side > 0 else "R"}"
        upperHull = shell(K, g, hullWhite, lambda u, t: launchHullPoint(u, lerp(0.32, 1.0, t), side, 0.002), Obj(nu=26,
            nv=8, thickness=0.024))
        upperHull.name = f"{js_text(name)}.hullUpper{"L" if side > 0 else "R"}"
        # C5 & C6: Conformal crimson boot-top waterline band matching hull nu=26 with uniform proud offset (zero chord graze from stem to stern!).
        wlBand = shell(K, g, ruby, lambda u, t: launchHullPoint(u, lerp(0.305, 0.365, t), side, 0.017), Obj(nu=26, nv=3,
            thickness=0.012))
        wlBand.name = f"{js_text(name)}.waterlineStripe"
        railPts = []
        for i in range(22 + 1):
            railPts.append(launchHullPoint(div(i, 22), 1.0, side, 0.016))
        sweep(K, g, mahogany, railPts, Obj(w=0.045, t=0.042, corner=0.4,
            segments=10)).name = f"{js_text(name)}.sheerRail"

    # Oak keel & hull-hugging curved bilge skids with flush midship beaching webs (C1: 0 mm gap, stable on y = 0.000 m!)
    K.roundedBox(g, mahogany, 0, 0.032, -0.08, 0.095, 0.064, 4.30, Obj(radius=0.008,
        segments=2)).name = f"{js_text(name)}.keel"
    for sx in [-1, 1]:
        skidPts = []
        for i in range(14 + 1):
            u = lerp(0.22, 0.72, div(i, 14))
            hp = launchHullPoint(u, 0.14, sx, 0.002)
            skidPts.append([hp[0], max(0.022, hp[1] - 0.006), hp[2]])
        sweep(K, g, mahogany, skidPts, Obj(w=0.040, t=0.032, corner=0.3,
            segments=8)).name = f"{js_text(name)}.bilgeSkid"
        hpMid = launchHullPoint(0.46, 0.14, sx, 0.002)
        K.boxOn(g, mahogany, hpMid[0], 0.0, -0.18, 0.044, hpMid[1] + 0.016, 1.80).name = f"{js_text(name)}.bilgeSkidWeb"
    stemPts = curve([[0, 0.055, 2.04], [0, 0.24, 2.34], [0, 0.56, 2.43], [0, 0.915, 2.46]], 14)
    sweep(K, g, mahogany, stemPts, Obj(w=0.065, t=0.075, corner=0.35, segments=10)).name = f"{js_text(name)}.stemPost"
    transomPts = []
    for i in range(10 + 1):
        p = launchHullPoint(0, div(i, 10), 1, 0.01)
        transomPts.append([p[0], p[1]])
    for i in range(10, -1, -1):
        p = launchHullPoint(0, div(i, 10), -1, 0.01)
        transomPts.append([p[0], p[1]])
    board(K, g, mahogany, transomPts, -halfLen + 0.025, 0.045, [], 0.004).name = f"{js_text(name)}.transom"

    # C1 & C6: Contoured teak cockpit deck sized to the inner hull beam at the SLAB BOTTOM (deckY - 0.026) so 0 mm pokes out!
    cockpitDeckPts = []
    for i in range(20 + 1):
        u = lerp(0.008, 0.80, div(i, 20))
        cockpitDeckPts.append([launchHullHalfWidthAtY(u, deckY - 0.026, -0.005), lerp(-halfLen, halfLen, u)])
    for i in range(20, -1, -1):
        u = lerp(0.008, 0.80, div(i, 20))
        cockpitDeckPts.append([-launchHullHalfWidthAtY(u, deckY - 0.026, -0.005), lerp(-halfLen, halfLen, u)])
    K.extrudePlan(g, teakDeck, cockpitDeckPts, deckY - 0.026, deckY).name = f"{js_text(name)}.cockpitDeck"
    foreDeckPts = []
    for i in range(10 + 1):
        u = lerp(0.74, 0.985, div(i, 10))
        foreDeckPts.append([launchHullHalfWidthAtY(u, 0.74, -0.008), lerp(-halfLen, halfLen, u)])
    for i in range(10, -1, -1):
        u = lerp(0.74, 0.985, div(i, 10))
        foreDeckPts.append([-launchHullHalfWidthAtY(u, 0.74, -0.008), lerp(-halfLen, halfLen, u)])
    K.extrudePlan(g, teakDeck, foreDeckPts, 0.74, 0.785).name = f"{js_text(name)}.foreDeck"
    K.cylOn(g, brass, 0, 0.785, 2.02, 0.028, 0.095, 12).name = f"{js_text(name)}.bowBollard"
    K.cyl(g, brass, 0, 0.855, 2.02, 0.014, 0.14, 10).rotation.z = pi / 2

    # ── Forward Glazed Mahogany Wheelhouse Cabin (Full 0.64 m width aft of z=0.76 for helmsman, tapered cleanly forward inside bow sheer!)
    cabHalfW = 0.64
    cabFrontHalfW = 0.50
    cabBotY = 0.745
    cabSillY = 1.18
    cabTopY = 1.92  # C2: raised +200 mm so 1.72 m helmsman fits with full headroom!
    def cabHalfWAtZ(z):
        return lerp(cabHalfW, cabFrontHalfW, clamp(div(z - 0.76, 1.36 - 0.76), 0, 1))
    for sx_2 in [-1, 1]:
        # C6: Varnished teak side-deck walkways sealing the opening between tapered cabinSideLow & hull sheer (0 mm poke-through!).
        walkPts = []
        for i in range(10 + 1):
            u = lerp(0.49, 0.77, div(i, 10))
            z = lerp(-halfLen, halfLen, u)
            walkPts.append([sx_2 * launchHullHalfWidthAtY(u, cabBotY - 0.035, -0.008), z])
        for i in range(10, -1, -1):
            u = lerp(0.49, 0.77, div(i, 10))
            z = lerp(-halfLen, halfLen, u)
            walkPts.append([sx_2 * (cabHalfWAtZ(z) - 0.06), z])
        K.extrudePlan(g, teakDeck, walkPts, cabBotY - 0.035, cabBotY + 0.018).name = f"{js_text(name)}.sideWalkway"
        # Tapered cabin lower side coaming, header & glass following bow hull lines cleanly inside the sheer rail!
        def fn(u, v):
            z = lerp(-0.02, 1.37, u)
            x = sx_2 * (cabHalfWAtZ(z) - 0.03)
            return [x, lerp(cabBotY, cabSillY, v), z]
        lowWall = shell(K, g, mahogany, fn, Obj(nu=12, nv=2, thickness=0.058))
        lowWall.name = f"{js_text(name)}.cabinSideLow"
        for cz in [0.00, 0.74, 1.35]:
            K.box(g, mahogany, sx_2 * (cabHalfWAtZ(cz) - 0.03), (cabSillY + cabTopY) * 0.5, cz, 0.06,
                cabTopY - cabSillY, 0.08).name = f"{js_text(name)}.cabinPost"
        def fn_2(u, v):
            z = lerp(-0.02, 1.37, u)
            x = sx_2 * (cabHalfWAtZ(z) - 0.03)
            return [x, lerp(cabTopY - 0.08, cabTopY, v), z]
        topWall = shell(K, g, mahogany, fn_2, Obj(nu=12, nv=2, thickness=0.058))
        topWall.name = f"{js_text(name)}.cabinHeader"
        def fn_3(u, v):
            z = lerp(0.03, 1.32, u)
            x = sx_2 * (cabHalfWAtZ(z) - 0.03)
            return [x, lerp(cabSillY, cabTopY - 0.07, v), z]
        cGlass = shell(K, g, glass, fn_3, Obj(nu=10, nv=2, thickness=0.008))
        cGlass.name = f"{js_text(name)}.cabinSideGlass"
        cGlass.userData.nxNoOcclude = True
        cGlass.userData.nxNoShadow = True
        navX = cabHalfWAtZ(1.24) + 0.030
        K.box(g, brass, sx_2 * navX, cabTopY - 0.02, 1.24, 0.065, 0.09, 0.09).name = f"{js_text(name)}.navHousing"
        K.box(g, ruby if sx_2 > 0 else emerald, sx_2 * (navX + 0.010), cabTopY - 0.02, 1.288, 0.04, 0.06,
            0.015).name = f"{js_text(name)}.navLens"
    K.box(g, mahogany, 0, (cabBotY + cabSillY) * 0.5, 1.36, cabFrontHalfW * 2, cabSillY - cabBotY,
        0.06).name = f"{js_text(name)}.cabinFrontLow"
    K.box(g, mahogany, 0, cabTopY - 0.04, 1.36, cabFrontHalfW * 2, 0.08, 0.06).name = f"{js_text(name)}.cabinFrontHead"
    K.box(g, mahogany, 0, (cabSillY + cabTopY) * 0.5, 1.36, 0.06, cabTopY - cabSillY,
        0.06).name = f"{js_text(name)}.cabinFrontCenterPost"
    frontCabGlass = K.box(g, glass, 0, (cabSillY + cabTopY - 0.04) * 0.5, 1.36, cabFrontHalfW * 2 - 0.12,
        cabTopY - cabSillY - 0.04, 0.008)
    frontCabGlass.name = f"{js_text(name)}.cabinFrontGlass"
    frontCabGlass.userData.nxNoOcclude = True
    frontCabGlass.userData.nxNoShadow = True
    def bend(item=undefined, *_):
        x, y, z = take(item, 3)
        f = clamp(div(z - 0.76, 1.45 - 0.76), 0, 1)
        scaleX = lerp(1.0, (cabFrontHalfW + 0.06) / (cabHalfW + 0.05), f)
        return [x * scaleX, y, z]
    cushion(K, g, roofCream, [0, cabTopY - 0.01, 0.68], [cabHalfW * 2 + 0.10, 0.075, 1.54], Obj(radius=0.026,
        crown=0.040, detail=1, bend=bend)).name = f"{js_text(name)}.cabinRoof"
    K.cylOn(g, brass, 0, cabTopY + 0.07, 1.04, 0.014, 0.16, 10).name = f"{js_text(name)}.mastPost"
    K.egg(g, lampGlow, 0, cabTopY + 0.245, 1.04, 0.032, 0.038, 0.032, 10).name = f"{js_text(name)}.mastLight"

    # C2 & C1: Helm wheel raised & console forward so shins/thighs clear spokes & foredeck cleanly!
    K.roundedBox(g, mahogany, 0.22, 0.62, 1.24, 0.46, 0.76, 0.24, Obj(radius=0.015,
        segments=2)).name = f"{js_text(name)}.helmConsole"
    helmCenter = [0.22, 1.10, 1.06]
    K.rod(g, brass, [0.22, 0.96, 1.24], helmCenter, 0.018, 10).name = f"{js_text(name)}.helmShaft"
    helmGroup = K.anchor(g, f"{js_text(name)}.helmGroup", helmCenter[0], helmCenter[1], helmCenter[2])
    helmGroup.rotation.x = 0.24
    helmRim = K.ring(helmGroup, mahogany, 0, 0, 0, 0.185, 0.015, 24, 10)
    helmRim.rotation.x = 0
    helmRim.name = f"{js_text(name)}.helmRim"
    for i in range(6):
        a = div(i, 6) * tau
        K.rod(helmGroup, brass, [0, 0, 0], [0.220 * cos(a), 0.220 * sin(a), 0], 0.008,
            8).name = f"{js_text(name)}.helmSpoke"
    steeringRimLAnchor = gripAnchor(K, helmGroup, f"{js_text(name)}.steeringRimL", 0.185 * cos(0.25), 0.185 * sin(0.25),
        0, "handle_grip")
    steeringRimRAnchor = gripAnchor(K, helmGroup, f"{js_text(name)}.steeringRimR", -0.185 * cos(0.25),
        0.185 * sin(0.25), 0, "handle_grip")
    helmsSeatY = deckY + 0.44  # 0.700 m
    K.roundedBox(g, teakDeck, 0.22, helmsSeatY - 0.015, 0.46, 0.42, 0.032, 0.34, Obj(radius=0.008,
        segments=2)).name = f"{js_text(name)}.helmBench"
    K.cylOn(g, brass, 0.22, deckY - 0.01, 0.46, 0.028, helmsSeatY - deckY, 12).name = f"{js_text(name)}.helmPedestal"

    # ── Aft Open Passenger Cockpit: Teak Side Benches, Supported Boarding Step & Brass Railing
    benchY = deckY + 0.38  # 0.640 m above ground
    seatAnchors = []
    for sx in [-1, 1]:
        benchZ0 = -2.14
        benchZ1 = -0.78 if sx > 0 else -0.14
        benchL = benchZ1 - benchZ0
        benchMid = (benchZ0 + benchZ1) * 0.5
        K.roundedBox(g, teakDeck, sx * 0.50, benchY - 0.015, benchMid, 0.30, 0.032, benchL, Obj(radius=0.006,
            segments=2)).name = f"{js_text(name)}.cockpitBench"
        K.boxOn(g, mahogany, sx * 0.42, deckY - 0.01, benchZ0 + 0.16, 0.18, benchY - deckY,
            0.04).name = f"{js_text(name)}.benchLegA"
        K.boxOn(g, mahogany, sx * 0.42, deckY - 0.01, benchZ1 - 0.16, 0.18, benchY - deckY,
            0.04).name = f"{js_text(name)}.benchLegB"
        seatAnchors.append(K.anchor(g, f"{js_text(name)}.seat.{"L" if sx > 0 else "R"}0", sx * 0.50, benchY, benchMid))
    K.roundedBox(g, teakDeck, 0, benchY - 0.015, -2.14, 1.12, 0.032, 0.32, Obj(radius=0.006,
        segments=2)).name = f"{js_text(name)}.sternBench"
    seatAnchors.append(K.anchor(g, f"{js_text(name)}.seat.Stern", 0, benchY, -2.14))

    # C1: Boarding step firmly legged onto cockpitDeck (0 mm gap!) & sheer-following brass stanchions embedded into sheerRail!
    stepY = 0.50
    K.roundedBox(g, teakDeck, 0.60, stepY - 0.015, -0.44, 0.22, 0.030, 0.52, Obj(radius=0.005,
        segments=2)).name = f"{js_text(name)}.boardStep"
    for sz in [-0.62, -0.26]:
        K.boxOn(g, mahogany, 0.56, deckY - 0.01, sz, 0.14, stepY - deckY, 0.036).name = f"{js_text(name)}.boardStepLeg"
    for sx in [-1, 1]:
        postZs = [-2.22, -1.48, -0.80] if sx > 0 else [-2.22, -1.48, -0.76, -0.06]
        topPts = []
        for pz in postZs:
            u = clamp((pz + halfLen) / (2 * halfLen), 0, 1)
            gp = launchHullPoint(u, 1.0, sx, -0.015)
            K.cylOn(g, brass, gp[0], gp[1] - 0.030, gp[2], 0.012, 0.275, 8).name = f"{js_text(name)}.railPost"
            topPts.append([gp[0], gp[1] + 0.240, gp[2]])
        sweep(K, g, brass, topPts, Obj(r=0.012, segments=8)).name = f"{js_text(name)}.railTop"
    # C1: Vertical brass boarding grab pole with top & bottom brackets into cabinSideLow/cabinPost (0 mm gap!).
    K.rod(g, brass, [0.66, 0.72, -0.02], [0.66, 1.66, -0.02], 0.014, 10).name = f"{js_text(name)}.boardGrabRail"
    for gy in [0.80, 1.58]:
        K.rod(g, brass, [0.60, gy, 0.00], [0.66, gy, -0.02], 0.010, 8).name = f"{js_text(name)}.boardGrabBracket"

    # ── Stern 3-Blade Bronze Propeller (with Drive Shaft!) & Hinged Rudder (with Rudder Stock!)
    K.rod(g, brass, [0, 0.24, -1.55], [0, 0.145, -2.22], 0.016, 10).name = f"{js_text(name)}.propShaft"
    propPivot = K.dynamic(g, f"{js_text(name)}.propeller", 0, 0.145, -2.22)
    propHub = K.cyl(propPivot, brass, 0, 0, 0, 0.026, 0.09, 12)
    propHub.rotation.x = pi / 2
    propHub.name = f"{js_text(name)}.propHub"
    for i in range(3):
        a = div(i, 3) * tau
        bGrp = K.anchor(propPivot, f"{js_text(name)}.bladeGrp{i}", 0, 0, 0)
        bGrp.rotation.z = a
        blade = K.egg(bGrp, brass, 0, 0.068, 0, 0.032, 0.056, 0.008, 10)
        blade.rotation.y = 0.42
        blade.name = f"{js_text(name)}.propBlade"
    markSubtreeNoBake(propPivot)

    rudderPivot = K.dynamic(g, f"{js_text(name)}.rudder", 0, 0.24, -2.38)
    K.roundedBox(rudderPivot, mahogany, 0, 0, -0.11, 0.032, 0.34, 0.22, Obj(radius=0.006,
        segments=2)).name = f"{js_text(name)}.rudderBlade"
    K.cyl(rudderPivot, brass, 0, 0.14, 0, 0.014, 0.44, 10).name = f"{js_text(name)}.rudderStock"
    markSubtreeNoBake(rudderPivot)

    # ── Pure Mechanical Setters ──────────────────────────────────────────────
    def setPropellerSpin(rad, *_):
        assertFinite(rad, "rad", "harborLaunch.setPropellerSpin")
        propPivot.rotation.z = rad
    def setRudder(rad, *_):
        assertFinite(rad, "rad", "harborLaunch.setRudder")
        a = clamp(rad, -0.60, 0.60)
        rudderPivot.rotation.y = a
        helmGroup.rotation.z = -a * 2.2
    if o.propellerSpin is not undefined:
        setPropellerSpin(o.propellerSpin)
    if o.rudder is not undefined:
        setRudder(o.rudder)

    # ── Anchors & Physical Tagging ───────────────────────────────────────────
    driverSeatAnchor = K.anchor(g, f"{js_text(name)}.driverSeat", 0.22, helmsSeatY, 0.46)
    steeringWheelAnchor = gripAnchor(K, helmGroup, f"{js_text(name)}.steeringWheel", 0, 0.185, 0, "handle_grip")
    stepAnchor = K.anchor(g, f"{js_text(name)}.step", 0.60, stepY, -0.44)
    grabRailAnchor = gripAnchor(K, g, f"{js_text(name)}.grabRail", 0.66, 1.18, -0.02, "handle_grip")
    bowAnchor = K.anchor(g, f"{js_text(name)}.bow", 0, 0.915, 2.46)
    sternAnchor = K.anchor(g, f"{js_text(name)}.stern", 0, 0.75, -halfLen)

    solids = [solidSpan("hull", -maxHalfBeam, maxHalfBeam, 0, 0.88, -halfLen, halfLen), solidSpan("wheelhouse",
        -cabHalfW, cabHalfW, 0.72, cabTopY + 0.08, -0.04, 1.40)]
    tagFurniture(g, merge(Obj(id=name, kind="harbor_launch", solids=solids, grounded=True), bodySpec(g,
        VEHICLE_VARIANTS["streetlamp.harbor_launch"])))
    tagAnchors(g, Obj(seat=Obj(node=g, at=[0.22, helmsSeatY, 0.46], y=[0, 1, 0], z=[0, 0, 1], height=helmsSeatY,
        width=0.42, depth=0.34, sitters=1, legless=False, pitch=0.0, backPitch=0.0, backHeight=None, armHeight=None),
        grips=[makeGripFrame(helmGroup, [0, 0.185, 0], Obj(y=[1, 0, 0], z=[0, 0, -1], radius=0.016, length=0.14,
        hands=2, handPose="handle_grip", name="steeringWheel")), barGrip(grabRailAnchor, "grabRail", [0, 0.185, 0], [0,
        1, 0], [0.4, 0, 1], 0.014, 0.56, "support"), *rimGrips(steeringRimLAnchor, steeringRimRAnchor, 0.015)],
        rest=[Obj(node=g, at=[0.60, stepY, -0.44], y=[0, 1, 0], z=[1, 0, 0], kind="foot", width=0.52, depth=0.22,
        name="step")]))

    return expose(g, Obj(setPropellerSpin=setPropellerSpin, setRudder=setRudder), Obj(driverSeat=driverSeatAnchor,
        steeringWheel=steeringWheelAnchor, steeringRimL=steeringRimLAnchor, steeringRimR=steeringRimRAnchor,
        seats=seatAnchors, step=stepAnchor, grabRail=grabRailAnchor, bow=bowAnchor, stern=sternAnchor), Obj(era=[1895,
        None], length=halfLen * 2 + 0.06, beam=maxHalfBeam * 2, deckY=deckY, stepY=stepY, seatY=helmsSeatY))

# ═════════════════════════════════════════════════════════════════════════════
# CATALOG & PHYSICAL VARIANTS REGISTRY (10 VEHICLES)
# ═════════════════════════════════════════════════════════════════════════════
VEHICLE_CATALOG = freeze_data(Obj(createBicycle=createBicycle, createHandcart=createHandcart,
    createTramCar=createTramCar, createRowboat=createRowboat, createParkedCar=createParkedCar,
    createHorseCarriage=createHorseCarriage, createMotorScooter=createMotorScooter, createDeliveryVan=createDeliveryVan,
    createCityBus=createCityBus, createHarborLaunch=createHarborLaunch))

# Physical variant rows for the 5 street & water vehicles. Uses existing wide-envelope
# `FAMILY_BANDS` (`streetlamp`, `roof`) so `auditPhysicalPlausibility({ requireVariant: true })`
# validates dimensions, SI masses, bulk densities, centers of mass, tipping stability, and
# contract anchors without modifying `physical.js`.
VEHICLE_VARIANTS = defineVariants([designRow(Obj(id="streetlamp.bicycle", family="streetlamp",
    label="Classic diamond-frame city bicycle", factory="createBicycle", eraStart=1885, eraEnd=None,
    culture=["european"], style="city_roadster", size=[0.62, 1.76, 1.04], range=Obj(w=[0.50, 0.78], d=[1.55, 1.98],
    h=[0.90, 1.22]), kg=16.0, anchors=["seat", "grips", "rest"], materials=["steel", "rubber", "leather", "brass"],
    body=Obj(material=Obj({"vehicle.bicycle.enamel": Obj(material="steel", fill=0.22),
    "vehicle.bicycle.tire": Obj(material="rubber", fill=0.30), "vehicle.bicycle.leather": Obj(material="leather",
    fill=0.45), "vehicle.bicycle.ruby": Obj(material="acrylic"), "chrome": Obj(material="steel", fill=0.26),
    "steel": Obj(material="steel", fill=0.35), "brass": Obj(material="brass", fill=0.35),
    "rubber": Obj(material="rubber", fill=0.55), "gasGlow": Obj(material="sodaGlass", fill=0.35)}), fallback="steel"))),
    designRow(Obj(id="streetlamp.handcart", family="streetlamp", label="Slatted oak and iron street handcart",
    factory="createHandcart", eraStart=1600, eraEnd=None, culture=["european"], style="porter_cart", size=[0.97, 1.86,
    0.85], range=Obj(w=[0.75, 1.25], d=[1.50, 2.30], h=[0.68, 1.12]), kg=52.0, anchors=["grips", "rest"],
    materials=["oak", "castIron", "steel"], body=Obj(material=Obj({"vehicle.handcart.wood": Obj(material="oak"),
    "vehicle.handcart.darkWood": Obj(material="oak"), "castIron": Obj(material="castIron", fill=0.45),
    "steel": Obj(material="steel", fill=0.55)}), fallback="oak"))), designRow(Obj(id="roof.tram_car", family="roof",
    label="Vintage timber-and-steel clerestory tram car", factory="createTramCar", eraStart=1890, eraEnd=None,
    culture=["european", "ottoman"], style="heritage_streetcar", size=[2.22, 6.28, 3.74], range=Obj(w=[1.90, 2.60],
    d=[5.20, 7.60], h=[3.20, 4.40]), kg=7200, anchors=["seat", "grips", "rest"], materials=["steel", "castIron", "oak",
    "brass", "sodaGlass", "leather"], body=Obj(material=Obj({"vehicle.tram.crimson": Obj(material="steel", fill=0.24),
    "vehicle.tram.cream": Obj(material="steel", fill=0.18), "vehicle.tram.roof": Obj(material="steel", fill=0.16),
    "vehicle.tram.teak": Obj(material="oak", fill=0.80), "vehicle.tram.floor": Obj(material="oak", fill=0.85),
    "vehicle.tram.leather": Obj(material="leather"), "vehicle.tram.destSign": Obj(material="sodaGlass"),
    "castIron": Obj(material="castIron", fill=0.44), "steel": Obj(material="steel", fill=0.48),
    "brass": Obj(material="brass", fill=0.35), "porcelain": Obj(material="porcelain"),
    "clearGlass": Obj(material="sodaGlass"), "gasGlow": Obj(material="sodaGlass", fill=0.25)}), fallback="steel"))),
    designRow(Obj(id="streetlamp.rowboat", family="streetlamp", label="Clinker-planked wooden skiff rowboat",
    factory="createRowboat", eraStart=-3000, eraEnd=None, culture=["nordic", "mediterranean"], style="clinker_skiff",
    size=[3.90, 3.62, 0.66], range=Obj(w=[1.15, 4.30], d=[2.80, 4.40], h=[0.48, 0.88]), kg=71.0, anchors=["seat",
    "grips"], materials=["oak", "pine", "brass", "leather"],
    body=Obj(material=Obj({"vehicle.rowboat.cedar": Obj(material="pine", fill=0.72),
    "vehicle.rowboat.oak": Obj(material="oak", fill=0.78), "vehicle.rowboat.ash": Obj(material="oak", fill=0.78),
    "vehicle.rowboat.leather": Obj(material="leather"), "brass": Obj(material="brass", fill=0.65)}), fallback="oak"))),
    designRow(Obj(id="streetlamp.parked_car", family="streetlamp", label="Mid-century European touring sedan",
    factory="createParkedCar", eraStart=1950, eraEnd=None, culture=["european"], style="mid_century_sedan", size=[1.66,
    4.30, 1.44], range=Obj(w=[1.45, 1.95], d=[3.80, 4.95], h=[1.28, 1.66]), kg=1120, anchors=["seat", "hinge", "handle",
    "grips"], materials=["steel", "castIron", "rubber", "sodaGlass", "wool"],
    body=Obj(material=Obj({"vehicle.car.paint": Obj(material="steel", fill=0.028),
    "vehicle.car.roof": Obj(material="steel", fill=0.055), "vehicle.car.tire": Obj(material="rubber", fill=0.48),
    "vehicle.car.upholstery": Obj(material="wool", fill=0.65), "vehicle.car.carpet": Obj(material="wool", fill=0.75),
    "vehicle.car.ruby": Obj(material="acrylic"), "vehicle.car.amber": Obj(material="acrylic"),
    "vehicle.car.dial": Obj(material="acrylic"), "vehicle.car.chrome": Obj(material="steel", fill=0.22),
    "chrome": Obj(material="steel", fill=0.22), "steel": Obj(material="steel", fill=0.30),
    "castIron": Obj(material="castIron", fill=0.28), "rubber": Obj(material="rubber", fill=0.55),
    "clearGlass": Obj(material="sodaGlass"), "gasGlow": Obj(material="sodaGlass", fill=0.35)}), fallback="steel"))),
    designRow(Obj(id="streetlamp.horse_carriage", family="streetlamp",
    label="Victorian enclosed single-horse brougham carriage", factory="createHorseCarriage", eraStart=1830,
    eraEnd=1915, culture=["european", "british"], style="brougham", size=[1.65, 4.95, 2.26], range=Obj(w=[1.40, 2.00],
    d=[2.80, 5.60], h=[1.80, 2.50]), kg=1080, anchors=["seat", "hinge", "handle", "grips", "rest"], materials=["oak",
    "castIron", "brass", "velvet", "leather", "sodaGlass"],
    body=Obj(material=Obj({"vehicle.carriage.lacquer": Obj(material="oak", fill=0.58),
    "vehicle.carriage.wood": Obj(material="oak", fill=0.72), "vehicle.carriage.wheelWood": Obj(material="oak",
    fill=0.80), "vehicle.carriage.velvet": Obj(material="velvet"), "vehicle.carriage.leather": Obj(material="leather"),
    "vehicle.carriage.horseCoat": Obj(material="leather", fill=0.82), "vehicle.carriage.horseMane": Obj(material="wool",
    fill=0.80), "castIron": Obj(material="castIron", fill=0.42), "brass": Obj(material="brass", fill=0.35),
    "clearGlass": Obj(material="sodaGlass"), "gasGlow": Obj(material="sodaGlass", fill=0.25)}), fallback="oak"))),
    designRow(Obj(id="streetlamp.motor_scooter", family="streetlamp",
    label="Classic European step-through motor scooter", factory="createMotorScooter", eraStart=1946, eraEnd=None,
    culture=["european", "italian"], style="step_through", size=[0.69, 1.80, 1.06], range=Obj(w=[0.55, 0.90], d=[1.45,
    2.05], h=[0.95, 1.35]), kg=105, anchors=["seat", "grips", "rest"], materials=["steel", "rubber", "leather"],
    body=Obj(material=Obj({"vehicle.scooter.paint": Obj(material="steel", fill=0.062),
    "vehicle.scooter.tire": Obj(material="rubber", fill=0.50), "vehicle.scooter.leather": Obj(material="leather",
    fill=0.50), "vehicle.scooter.chrome": Obj(material="steel", fill=0.25),
    "vehicle.scooter.ruby": Obj(material="acrylic"), "steel": Obj(material="steel", fill=0.35),
    "rubber": Obj(material="rubber", fill=0.60), "gasGlow": Obj(material="sodaGlass", fill=0.30)}), fallback="steel"))),
    designRow(Obj(id="roof.delivery_van", family="roof", label="Mid-century European commercial delivery van",
    factory="createDeliveryVan", eraStart=1950, eraEnd=None, culture=["european"], style="panel_van", size=[2.15, 4.63,
    2.07], range=Obj(w=[1.80, 2.45], d=[3.80, 5.40], h=[1.80, 2.50]), kg=1680, anchors=["seat", "hinge", "handle",
    "grips", "rest"], materials=["steel", "castIron", "oak", "rubber", "sodaGlass", "wool"],
    body=Obj(material=Obj({"vehicle.van.lower": Obj(material="steel", fill=0.042),
    "vehicle.van.upper": Obj(material="steel", fill=0.036), "vehicle.van.wood": Obj(material="oak", fill=0.78),
    "vehicle.van.tire": Obj(material="rubber", fill=0.52), "vehicle.van.upholstery": Obj(material="wool", fill=0.65),
    "vehicle.van.chrome": Obj(material="steel", fill=0.20), "vehicle.van.ruby": Obj(material="acrylic"),
    "castIron": Obj(material="castIron", fill=0.14), "rubber": Obj(material="rubber", fill=0.55),
    "clearGlass": Obj(material="sodaGlass"), "gasGlow": Obj(material="sodaGlass", fill=0.30)}), fallback="steel"))),
    designRow(Obj(id="roof.city_bus", family="roof", label="Classic mid-century urban transit bus",
    factory="createCityBus", eraStart=1955, eraEnd=None, culture=["european"], style="transit_bus", size=[2.44, 7.72,
    2.95], range=Obj(w=[2.15, 2.75], d=[6.40, 9.20], h=[2.60, 3.40]), kg=8600, anchors=["seat", "grips", "rest"],
    materials=["steel", "castIron", "rubber", "sodaGlass", "wool"],
    body=Obj(material=Obj({"vehicle.bus.lower": Obj(material="steel", fill=0.14),
    "vehicle.bus.upper": Obj(material="steel", fill=0.10), "vehicle.bus.roof": Obj(material="steel", fill=0.08),
    "vehicle.bus.floor": Obj(material="oak", fill=0.80), "vehicle.bus.seat": Obj(material="wool", fill=0.65),
    "vehicle.bus.tire": Obj(material="rubber", fill=0.58), "vehicle.bus.headsign": Obj(material="sodaGlass"),
    "vehicle.bus.chrome": Obj(material="steel", fill=0.24), "vehicle.bus.ruby": Obj(material="acrylic"),
    "vehicle.bus.amber": Obj(material="acrylic"), "castIron": Obj(material="castIron", fill=0.20),
    "rubber": Obj(material="rubber", fill=0.60), "clearGlass": Obj(material="sodaGlass"),
    "gasGlow": Obj(material="sodaGlass", fill=0.30)}), fallback="steel"))), designRow(Obj(id="streetlamp.harbor_launch",
    family="streetlamp", label="Wooden harbor commuter motorboat launch", factory="createHarborLaunch", eraStart=1895,
    eraEnd=None, culture=["european", "mediterranean"], style="commuter_launch", size=[1.75, 5.10, 2.01],
    range=Obj(w=[1.40, 2.20], d=[4.10, 6.20], h=[1.65, 2.40]), kg=820, anchors=["seat", "grips", "rest"],
    materials=["oak", "pine", "brass", "sodaGlass"], body=Obj(material=Obj({"vehicle.launch.hull": Obj(material="oak",
    fill=0.92), "vehicle.launch.navy": Obj(material="oak", fill=0.95), "vehicle.launch.mahogany": Obj(material="oak",
    fill=0.95), "vehicle.launch.teak": Obj(material="oak", fill=0.92), "vehicle.launch.roof": Obj(material="pine",
    fill=0.85), "vehicle.launch.port": Obj(material="acrylic"), "vehicle.launch.stbd": Obj(material="acrylic"),
    "brass": Obj(material="brass", fill=0.55), "clearGlass": Obj(material="sodaGlass"),
    "gasGlow": Obj(material="sodaGlass", fill=0.30)}), fallback="oak")))])

SHORT_KEYS = freeze_data(Obj(bicycle="streetlamp.bicycle", handcart="streetlamp.handcart", tram_car="roof.tram_car",
    rowboat="streetlamp.rowboat", parked_car="streetlamp.parked_car", horse_carriage="streetlamp.horse_carriage",
    motor_scooter="streetlamp.motor_scooter", delivery_van="roof.delivery_van", city_bus="roof.city_bus",
    harbor_launch="streetlamp.harbor_launch"))

def createVehicle(K, parent, id, opts=undefined):
    """Convenience factory dispatching by variant id or short vehicle key."""
    if opts is undefined:
        opts = Obj()
    key = js_at(SHORT_KEYS, id) or id
    if not has_own(VEHICLE_VARIANTS, key):
        raise RangeError(f"createVehicle: unknown vehicle \"{js_text(id)}\"")
    row = VEHICLE_VARIANTS[key]
    return VEHICLE_CATALOG[row.factory](K, parent, merge(row.options, opts))



# Memoize deterministic DataTextures in library/vehicles.js (same pixels, avoids repainting 256x256/512x128 per rebuild).

_VEH_TEX_CACHE = {}


def makeEnamelMaterial(K, hex, name, opts=undefined):
    """Subtle coachwork painted enamel metal texture with fine hand-rubbed lacquer depth."""
    roughness, metalness, seed = fields(opts, roughness=0.34, metalness=0.24, seed=11)
    key = ("enamel", hex, seed)
    tex = _VEH_TEX_CACHE.get(key)
    if tex is None:
        base = hexRGB(hex)
        def fn(u, v, x, y):
            broad = (smoothNoise2(u, v, 6, 6, seed) - 0.5) * 12
            brushed = (smoothNoise2(u, v, 32, 6, seed + 3) - 0.5) * 6
            flake = (hash2(x, y, seed + 7) - 0.5) * 5
            d = broad + brushed + flake
            return [base[0] + d, base[1] + d * 0.98, base[2] + d * 0.96]
        tex = makeDataTexture(128, 128, fn, 2, 2)
        _VEH_TEX_CACHE[key] = tex
    mat = K.mat("#FFFFFF", roughness, metalness, Obj(map=tex, name=name))
    mat.name = name
    return mat


def makeWoodPlankMaterial(K, hex, name, opts=undefined):
    """Deterministic weathered slatted wood plank texture with annual rings and plank seams."""
    roughness, planks, seed = fields(opts, roughness=0.68, planks=6, seed=23)
    key = ("wood", hex, planks, seed)
    tex = _VEH_TEX_CACHE.get(key)
    if tex is None:
        base = hexRGB(hex)
        def fn(u, v, x, y):
            plankIdx = math.floor(v * planks)
            localV = v * planks - plankIdx
            seam = min(localV, 1 - localV)
            seamDark = lerp(-38, 0, seam / 0.032) if seam < 0.032 else 0
            boardTint = (hash2(plankIdx, 7, seed) - 0.5) * 20
            warp = smoothNoise2(u, v, 4, 12, seed + plankIdx * 5) * 2.2
            ring = sin((localV * 8 + warp) * pi) * 10
            pore = (smoothNoise2(u, v, 48, 12, seed + 13) - 0.5) * 11
            micro = (hash2(x, y, seed + 19) - 0.5) * 4
            d = seamDark + boardTint + ring + pore + micro
            return [base[0] + d * 1.05, base[1] + d * 0.95, base[2] + d * 0.82]
        tex = makeDataTexture(256, 256, fn, 2, 2)
        _VEH_TEX_CACHE[key] = tex
    mat = K.mat("#FFFFFF", roughness, 0.02, Obj(map=tex, name=name))
    mat.name = name
    return mat


def makeTireTreadMaterial(K, name, opts=undefined):
    """Deterministic vulcanized rubber tire tread texture with circumferential grooves & blocks."""
    hex, seed = fields(opts, hex="#2A2928", seed=41)
    key = ("tire", hex, seed)
    tex = _VEH_TEX_CACHE.get(key)
    if tex is None:
        base = hexRGB(hex)
        def fn(u, v, x, y):
            rib = abs(sin(v * tau * 4))
            chevron = sin((u * 18 + abs(v - 0.5) * 6) * tau)
            groove = -15 if rib < 0.22 else 8 if chevron > 0.35 else -5
            grit = (hash2(x, y, seed) - 0.5) * 7
            d = groove + grit
            return [base[0] + d, base[1] + d, base[2] + d * 0.96]
        tex = makeDataTexture(128, 128, fn, 6, 2)
        _VEH_TEX_CACHE[key] = tex
    mat = K.mat("#FFFFFF", 0.88, 0.02, Obj(map=tex, name=name))
    mat.name = name
    return mat


def makeUpholsteryMaterial(K, hex, name, opts=undefined):
    """Deterministic woven upholstery / grained leather texture."""
    roughness, weave, seed = fields(opts, roughness=0.78, weave=True, seed=59)
    key = ("upholstery", hex, bool(weave), seed)
    tex = _VEH_TEX_CACHE.get(key)
    if tex is None:
        base = hexRGB(hex)
        def fn(u, v, x, y):
            pattern = 0
            if weave:
                wx = sin(u * tau * 32)
                wy = sin(v * tau * 32)
                pattern = (wx if u32(x + y) & 1 else wy) * 7.0
            else:
                pattern = (smoothNoise2(u, v, 36, 36, seed + 5) - 0.5) * 16
            mottling = (smoothNoise2(u, v, 8, 8, seed) - 0.5) * 12
            micro = (hash2(x, y, seed + 11) - 0.5) * 4
            d = pattern + mottling + micro
            return [base[0] + d, base[1] + d * 0.97, base[2] + d * 0.92]
        tex = makeDataTexture(128, 128, fn, 3, 3)
        _VEH_TEX_CACHE[key] = tex
    mat = K.mat("#FFFFFF", roughness, 0.03, Obj(map=tex, name=name))
    mat.name = name
    return mat


def makeDestinationSignMaterial(K, label, name):
    text = js_text(label or "T1 · OLD TOWN").upper()
    key = ("dest", text)
    tex = _VEH_TEX_CACHE.get(key)
    if tex is None:
        glyphs = [js_at(SIGN_GLYPHS, ch) or SIGN_GLYPHS[" "] for ch in [*text]]
        cellW = 6
        totalCols = max(1, len(glyphs) * cellW - 1)
        w = 512
        h = 128

        def sampleGlyph(gx, gy):
            if gx < 0 or gx >= totalCols or gy < 0 or gy >= 7:
                return 0
            ci = math.floor(gx / cellW)
            lx = gx - ci * cellW
            if lx >= 5 or ci >= len(glyphs):
                return 0
            return 1 if js_at(glyphs[ci][math.floor(gy)], math.floor(lx)) == "1" else 0

        def fn(u, v, x, y):
            vt = 1 - v
            dx = (u - 0.5) * 2
            dy = (vt - 0.5) * 2
            glow = max(0, 1 - (dx * dx * 0.45 + dy * dy * 0.65))
            grain = (hash2(x, y, 79) - 0.5) * 4
            r = 24 + glow * 16 + grain
            g = 25 + glow * 14 + grain
            b = 27 + glow * 10 + grain
            bx = min(u, 1 - u)
            by = min(vt, 1 - vt)
            onBorder = bx >= 0.022 and bx <= 0.032 and by >= 0.08 and by <= 0.92 or by >= 0.08 and by <= 0.125 and bx >= 0.022 and bx <= 0.978
            if onBorder:
                r = 198 + grain
                g = 160 + grain
                b = 84 + grain
            padX = 0.085
            padY = 0.23
            ink = 0
            for ox in [-0.25, 0.25]:
                for oy in [-0.25, 0.25]:
                    su = (x + 0.5 + ox) / w
                    sv = 1 - (y + 0.5 + oy) / h
                    gx = div(su - padX, 1 - 2 * padX) * totalCols
                    gy = div(sv - padY, 1 - 2 * padY) * 7
                    ink += sampleGlyph(gx, gy) * 0.25
            if ink > 0:
                cr = 242 + grain * 0.5
                cg = 229 + grain * 0.5
                cb = 198 + grain * 0.5
                r = lerp(r, cr, ink)
                g = lerp(g, cg, ink)
                b = lerp(b, cb, ink)
            return [r, g, b]
        tex = makeDataTexture(w, h, fn, 1, 1)
        tex.wrapS = T.ClampToEdgeWrapping
        tex.wrapT = T.ClampToEdgeWrapping
        _VEH_TEX_CACHE[key] = tex
    mat = K.mat("#FFFFFF", 0.28, 0.04, Obj(map=tex, emissive="#382E1E", emissiveIntensity=0.22, name=name))
    mat.name = name
    return mat
