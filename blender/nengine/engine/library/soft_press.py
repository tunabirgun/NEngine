# SPDX-License-Identifier: MIT
# Translated from src/library/soft_press.js. Do not edit.
"""NEngine Visible Soft Surface Indentation & Viscoelastic Recovery

Pure frame-safe deformation of soft objects (cushions, sofa/armchair seats and backs,
mattresses, pillows, poufs, floor cushions, bean bags) driven directly by physical material
properties in `softness.js`:

  - `pressSoft(thing, contacts, timeOrOpts)` — Deforms soft surfaces and attached piping/seams
                                               as a pure function of time (zero state, zero GC)
  - `seatSinkOf(thing, opts)`                — Shared seat-sink depth (m) for both `pressSoft()`
                                               and seated-posture hip height (`giveUnder()`)
  - `prepareSoft(thing, opts)`               — Marks soft parts dynamic before `bakeStaticGroup()`
  - `softInfoOf(thing)`                      — Reports soft surfaces, materials, and triangle cost
  - `createPillow`, `createFloorCushion`, `createPouf`, `createBeanBag`, `createFeatherBed`

Mechanics:
  - Depth from `giveUnder()` (working thickness `H` with smooth cubic stop `maxStrain * thickness`)
  - Lateral spread length from Pasternak/Kerr elastic foundation (`sqrt(G_cover * h / E*)`):
    stiff covers (leather, heavy weave) make a wide, gently sloped dent; loose down makes a
    narrow pocket
  - Gentle volume-displaced rim swell outside the dent shoulder + side-wall bulge; bottom face
    and rigid frame parts stay pinned at 0 shift
  - Lazy conformal Red-Green top-surface refinement (Bank, Sherman & Weiser 1983) on first press
    only, preserving watertight closed outward-wound manifolds (`rim === 0`) and 0 cost when
    untouched; an unpressed cushion always shows its own first geometry, pressed before or not
  - Pure viscoelastic recovery & remaining prints (`markStays`) via `depthLeft()`; zero
    cross-frame state, bit-identical in any frame order
"""
import math
from ..js import (Error, Float32Array, Float64Array, Int32Array, JsTypeError, Map, Obj, RangeError, Regex, Set, at,
    default, div, fields, fill as js_fill, freeze_data, get, has_own, i32, includes, irange, iround, is_finite,
    is_number, is_object, length, merge, nil, power, push, sign, slice_of, take, text, truthy, undefined, whole)
from ..core import three as T
from ..core.math import clamp
from ..core.vertex_normals import updateVertexNormals
from ..validation.spatial_tags import tagFurniture
from .anchors import anchorsOf, tagAnchors
from .common import expose, seat as standAt, solidSpan, uid
from .physical import GRAVITY, materialKeyOf
from .seating.forms import (cushion as buildCushion, evenly, filleted, loft as buildLoft, sweep as buildSweep)
from .softness import (RIGID_MODULUS, complianceOf, depthLeft, giveUnder, softnessOf)

PI = math.pi
LN10 = math.log(10)
UP_VEC = [0, 1, 0]
FRONT_VEC = [0, 0, 1]
DEFAULT_SEAT_LOAD = 75 * GRAVITY * 0.8  # ~588.4 N carried by the seat for a 75 kg sitter
DEFAULT_SEAT_AREA = 0.095  # m^2 seated contact area (588 N at 6.2 kPa, PMC13612159)
DEFAULT_RAMP = 0.35  # s smooth onset when load arrives
RECOVERY_CUTOFF = 1e-4  # return bit-identically to rest below 0.01%
SKIRT_PER_DEPTH = 1.3  # cloth cannot fold sharply: a deep dent needs a wide edge

# Contact footprint presets (`rx` across, `rzBack` behind `at`, `rzFront` ahead of `at`, `area` m^2).
SOFT_CONTACT_SHAPES = freeze_data(Obj(buttock=freeze_data(Obj(rx=0.235, rzBack=0.17, rzFront=0.37, area=0.095, power=4,
    core=0.72, body="buttock")), back=freeze_data(Obj(rx=0.17, rzBack=0.18, rzFront=0.18, area=0.095, power=2,
    core=0.45, body="buttock")), hand=freeze_data(Obj(rx=0.055, rzBack=0.060, rzFront=0.072, area=0.012, power=2,
    core=0.45, body="palm")), head=freeze_data(Obj(rx=0.088, rzBack=0.095, rzFront=0.095, area=0.026, power=2,
    core=0.45, body="thigh")), elbow=freeze_data(Obj(rx=0.042, rzBack=0.050, rzFront=0.050, area=0.0066, power=2,
    core=0.45, body="elbow")), knee=freeze_data(Obj(rx=0.052, rzBack=0.055, rzFront=0.055, area=0.0090, power=2,
    core=0.45, body="knee"))))

# Part-name patterns for automatic soft-surface discovery on catalog furniture.
SOFT_PART_RE = Regex("\\.(cushion|mattress|pad|pillow|pouf|beanbag|floorCushion|bolster|quilt|quilting)$", "i")
SOFT_BACK_RE = Regex("\\.(back|quilting)$", "i")
SOFT_SEAT_RE = Regex("\\.(seat|body)$", "i")
FOLLOWER_PART_RE = Regex("\\.(piping|welt|seam|band|button)$", "i")
RIGID_PART_RE = Regex("\\.(leg|foot|rail|frame|deck|base|plinth|carcass|stile|ply|slat|tube|bar|column|spine|yoke|mount|inlay|cap|boss|stretcher|crest|splat|hoop|ring|apron|armRoll|backRoll|arm|facing|paw)$",
    "i")

# Effective cover membrane stiffness G_cover (N/m) for Pasternak spread length `sqrt(G_cover * h / E*)`.
COVER_MEMBRANE = freeze_data(Obj(leather=2400,  # taut hide bridges load into a wide, smooth basin
upholstery=900,  # woven upholstery fabric
wool=750,  # heavy wool cloth / velvet
linen=650, cotton=600, velvet=700, silk=500, none=85,  # loose ticking / bare soft fill (down pockets steeply)
))

# Module-scoped scratch buffers for zero-GC per-frame evaluation.
_invMat = T.Matrix4()
_v0 = T.Vector3()
_v1 = T.Vector3()
_v2 = T.Vector3()
_dirLocal = T.Vector3()
_axisWorld = T.Vector3()

# Per-thing and per-mesh state caches (never leaked onto geometry/userData, zero per-frame allocs).
thingCache = Map()
meshStates = Map()

# Scratch pool of prepared local-space contacts (resized only if a call exceeds capacity).
_cCap = 16
_cX = Float64Array(_cCap)
_cY = Float64Array(_cCap)
_cZ = Float64Array(_cCap)
_cRx = Float64Array(_cCap)
_cRzB = Float64Array(_cCap)
_cRzF = Float64Array(_cCap)
_cCos = Float64Array(_cCap)
_cSin = Float64Array(_cCap)
_cDepth = Float64Array(_cCap)
_cSpread = Float64Array(_cCap)
_cSwell = Float64Array(_cCap)
_cBulge = Float64Array(_cCap)
_cPower = Float64Array(_cCap)
_cCore = Float64Array(_cCap)
# Precomputed per-contact invariants (filled once per contact outside vertex loop).
_cInvRx = Float64Array(_cCap)
_cInvRzB = Float64Array(_cCap)
_cInvRzF = Float64Array(_cCap)
_cQRim = Float64Array(_cCap)
_cInvRimSpan = Float64Array(_cCap)
_cQSwellIn = Float64Array(_cCap)
_cQSwellOut = Float64Array(_cCap)
_cInvSwellSpan = Float64Array(_cCap)
_cInvSwellOut = Float64Array(_cCap)
_cMin0 = Float64Array(_cCap)
_cMax0 = Float64Array(_cCap)
_cMin1 = Float64Array(_cCap)
_cMax1 = Float64Array(_cCap)
_uMin0 = 0
_uMax0 = 0
_uMin1 = 0
_uMax1 = 0

def ensureContactScratch(n):
    global _cCap, _cX, _cY, _cZ, _cRx, _cRzB, _cRzF, _cCos, _cSin, _cDepth, _cSpread, _cSwell, _cBulge, _cPower, _cCore, _cInvRx, _cInvRzB, _cInvRzF, _cQRim, _cInvRimSpan, _cQSwellIn, _cQSwellOut, _cInvSwellSpan, _cInvSwellOut, _cMin0, _cMax0, _cMin1, _cMax1
    if n <= _cCap:
        return
    while _cCap < n:
        _cCap *= 2
    _cX = Float64Array(_cCap)
    _cY = Float64Array(_cCap)
    _cZ = Float64Array(_cCap)
    _cRx = Float64Array(_cCap)
    _cRzB = Float64Array(_cCap)
    _cRzF = Float64Array(_cCap)
    _cCos = Float64Array(_cCap)
    _cSin = Float64Array(_cCap)
    _cDepth = Float64Array(_cCap)
    _cSpread = Float64Array(_cCap)
    _cSwell = Float64Array(_cCap)
    _cBulge = Float64Array(_cCap)
    _cPower = Float64Array(_cCap)
    _cCore = Float64Array(_cCap)
    _cInvRx = Float64Array(_cCap)
    _cInvRzB = Float64Array(_cCap)
    _cInvRzF = Float64Array(_cCap)
    _cQRim = Float64Array(_cCap)
    _cInvRimSpan = Float64Array(_cCap)
    _cQSwellIn = Float64Array(_cCap)
    _cQSwellOut = Float64Array(_cCap)
    _cInvSwellSpan = Float64Array(_cCap)
    _cInvSwellOut = Float64Array(_cCap)
    _cMin0 = Float64Array(_cCap)
    _cMax0 = Float64Array(_cCap)
    _cMin1 = Float64Array(_cCap)
    _cMax1 = Float64Array(_cCap)

def smooth5(u):
    c = 0 if u <= 0 else 1 if u >= 1 else u
    return c * c * c * (10 + c * (6 * c - 15))

def triCountOf(geo):
    if not get(get(geo, "attributes"), "position"):
        return 0
    return math.floor(geo.index.count / 3) if truthy(geo.index) else math.floor(geo.attributes.position.count / 3)

def readField(field):
    return field if is_number(field) else field.value if field and is_object(field) else None

_giveSpec = Obj(force=0, radius=0.04, thickness=undefined)
_depthContact = Obj(depth=0, t0=-math.inf, t1=math.inf, recovery=0.1, markStays=0)

def rampWeight(time, since, ramp):
    if not is_finite(since) or ramp <= 0:
        return 1
    return smooth5(div(time - since, ramp))

def contactDepthAt(fullDepth, t, since, until, ramp, hasExplicitRamp, recoveryS, markStays):
    """Pure time-dependent depth via `depthLeft()` (with optional smooth animation ramp and `markStays`)."""
    if t < since or fullDepth <= 0:
        return 0
    rec = max(0.05, recoveryS)
    useSlowOnset = not hasExplicitRamp and rec > 1 and is_finite(since)
    if useSlowOnset:
        _depthContact.depth = fullDepth
        _depthContact.t0 = since
        _depthContact.t1 = until
        _depthContact.recovery = rec
        _depthContact.markStays = markStays
        d_2 = depthLeft(_depthContact, t)
        return 0 if markStays == 0 and t > until and d_2 < fullDepth * RECOVERY_CUTOFF else d_2
    if t <= until:
        return fullDepth * rampWeight(t, since, ramp)
    peak = fullDepth * rampWeight(until, since, ramp)
    if peak <= 0:
        return 0
    _depthContact.depth = peak
    _depthContact.t0 = -math.inf
    _depthContact.t1 = until
    _depthContact.recovery = rec
    _depthContact.markStays = markStays
    d = depthLeft(_depthContact, t)
    return 0 if markStays == 0 and d < fullDepth * RECOVERY_CUTOFF else d

def spreadAndSwell(rec, thickness, coverKey):
    """Pasternak / Kerr lateral skirt length (m) and rim swell ratio from material, thickness and cover."""
    E = readField(rec.modulus)
    nu = readField(rec.poisson)
    EStar = div(E, 1 - nu * nu)
    G = COVER_MEMBRANE[coverKey] if coverKey and not nil(at(COVER_MEMBRANE, coverKey)) else COVER_MEMBRANE.none
    # Characteristic length l = sqrt(G_cover * h / E*), bounded to sensible visual/physical limits.
    rawSpread = math.sqrt(G * thickness / max(200, EStar))
    minSpread = 0.022 if coverKey == "none" or not coverKey else 0.045
    maxSpread = max(0.18, 1.50 * thickness) if coverKey == "leather" else max(0.06,
        0.55 * thickness) if not coverKey or coverKey == "none" else max(0.11, 1.05 * thickness)
    spread = clamp(rawSpread, minSpread, maxSpread)
    # Higher Poisson / stiffer cover displaces a stronger rim swell; airy down collapses more locally.
    coverBoost = 0.03 if coverKey == "leather" else 0.02 if coverKey and coverKey != "none" else 0
    swellRatio = clamp(0.08 + 0.16 * max(0, nu) + coverBoost, 0.06, 0.22)
    bulgeRatio = clamp(0.10 + 0.20 * max(0, nu) + coverBoost, 0.08, 0.28)
    return Obj(spread=spread, swellRatio=swellRatio, bulgeRatio=bulgeRatio)

def inferMaterials(thing, mesh, explicit):
    """Infers soft fill material and cover material for a mesh/thing from `nxSoft` or catalog variant."""
    if get(explicit, "material"):
        cover_2 = explicit.cover if explicit.cover is not undefined else None if explicit.material == "down" else "upholstery"
        return Obj(material=explicit.material, cover=cover_2, recovery=default(explicit.recovery, None),
            markStays=default(explicit.markStays, None))
    variant = default(get(get(get(thing.userData, "nx"), "furniture"), "variant")
        if nil(got := get(get(get(thing.userData, "nx"), "physics"), "variant")) else got, None)
    mats = variant.materials if isinstance(get(variant, "materials"), list) else []
    sink = default(get(get(anchorsOf(thing), "seat"), "sink"), 0)
    meshMatName = get(mesh.material, "name") or ""
    meshKey = materialKeyOf(meshMatName)

    fill = None
    if includes(mats, "down"):
        fill = "down"
    elif includes(mats, "upholstery"):
        fill = "upholstery"
    elif includes(mats, "polyurethaneFoam"):
        fill = "upholstery" if get(variant, "form") == "upholstered" or sink >= 0.025 or get(variant,
            "id") == "chair.club_armchair" else "polyurethaneFoam"
    elif includes(mats, "wool") or includes(mats, "velvet") or includes(mats, "cotton") or includes(mats,
            "silk") or includes(mats, "felt"):
        fill = "wool"
    elif meshKey == "polyurethaneFoam" or meshKey == "upholstery" or meshKey == "down" or meshKey == "wool":
        fill = meshKey

    cover = None
    if fill and fill != "down":
        if meshMatName == "velvet":
            cover = "velvet"
        elif meshMatName == "leather":
            cover = "leather"
        elif meshMatName == "woolTwill":
            cover = "wool"
        elif meshMatName == "linen":
            cover = "linen"
        elif includes(mats, "leather"):
            cover = "leather"
        elif includes(mats, "velvet"):
            cover = "velvet"
        elif includes(mats, "wool"):
            cover = "wool"
        elif includes(mats, "linen"):
            cover = "linen"
        else:
            cover = "upholstery"
    return Obj(material=fill, cover=cover, recovery=None, markStays=None)

def isMeshSoftCandidate(thing, mesh):
    if not get(mesh, "isMesh") or not get(get(mesh.geometry, "attributes"), "position"):
        return False
    if get(mesh.userData, "nxNoCollide") or get(mesh.userData, "nxAtmospheric"):
        return False
    if get(mesh.userData, "nxSoft"):
        return True
    if RIGID_PART_RE.test(mesh.name if truthy(mesh.name) else "") or FOLLOWER_PART_RE.test(mesh.name
            if truthy(mesh.name) else ""):
        return False
    variant = default(get(get(get(thing.userData, "nx"), "furniture"), "variant")
        if nil(got := get(get(get(thing.userData, "nx"), "physics"), "variant")) else got, None)
    mats = variant.materials if isinstance(get(variant, "materials"), list) else []
    hasSoftFill = any(m == "polyurethaneFoam" or m == "upholstery" or m == "down" or m == "wool" or m == "cotton"
        or m == "silk" or m == "velvet" or m == "felt" for m in mats)
    if not hasSoftFill:
        return False
    name = mesh.name if truthy(mesh.name) else ""
    if SOFT_PART_RE.test(name):
        return True
    if SOFT_BACK_RE.test(name) and (get(variant, "form") == "upholstered" or get(variant,
            "id") == "chair.club_armchair"):
        return True
    if SOFT_SEAT_RE.test(name):
        # Include upholstered slip seats (`chippendale`) and all-foam `foam_wedge` (`body`), never bare wood seats.
        matName = get(mesh.material, "name") or ""
        if matName and matName in ("oak", "walnut", "mahogany", "ebony", "pine", "beech", "elm", "ashWood", "maple",
                "birch", "steel", "chrome", "castIron",):
            return False
        return True
    return False

def detectAxis(mesh, explicit):
    """Determines local press axis index (`1` for `+Y` seat/pad/pillow, `2` for `+Z` upright back)."""
    if get(explicit, "axis") == "z" or get(explicit, "axis") == 2:
        return 2
    if get(explicit, "axis") == "y" or get(explicit, "axis") == 1:
        return 1
    mesh.geometry.computeBoundingBox()
    bb = mesh.geometry.boundingBox
    sy = bb.max.y - bb.min.y
    sz = bb.max.z - bb.min.z
    name = mesh.name if truthy(mesh.name) else ""
    # Upright back pads (`armchair.back`, `ottoman_divan` back cushions, `camelback_settee.back`) are thin in Z.
    if sz < sy * 0.65 and (Regex("back|cushion", "i").test(name) and not Regex("quilting", "i").test(name)):
        return 2
    return 1

def refineSoftTopGeometry(geo, axis, maxEdge, maxTris=4500, allFaces=False):
    """Watertight conformal Red-Green refinement (Bank, Sherman & Weiser 1983) of ONLY the soft press
    face (`allFaces = false`) or any long edge on a follower trim mesh (`allFaces = true`, e.g.
    catalog piping tubes spanning 2 m without interior stations). Preserves exact outward winding,
    UV seams, and 0 open edges.
    """
    posAttr = geo.attributes.position
    uvAttr = geo.attributes.uv
    origPos = posAttr.array
    if not truthy(geo.attributes.normal):
        updateVertexNormals(geo)
    origUv = uvAttr.array if uvAttr else None
    n0 = posAttr.count

    pos = list(origPos)
    nor = list(geo.attributes.normal.array)
    uv = list(origUv) if origUv else None
    idx = list(geo.index.array) if truthy(geo.index) else [i for i in irange(n0)]

    # Measure bounds along press axis once so the bottom face is strictly skipped.
    aMin = math.inf
    aMax = -math.inf
    for i in irange(axis, len(pos), 3):
        if pos[i] < aMin:
            aMin = pos[i]
        if pos[i] > aMax:
            aMax = pos[i]
    h = max(1e-4, aMax - aMin)
    topCutoff = aMin + 0.18 * h
    maxEdge2 = maxEdge * maxEdge

    WELD = 1e5
    def spatialKey(vi):
        return f"{iround(pos[3 * vi] * WELD)},{iround(pos[3 * vi + 1] * WELD)},{iround(pos[3 * vi + 2] * WELD)}"
    def edgeLen2(u, v):
        dx = pos[3 * u] - pos[3 * v]
        dy = pos[3 * u + 1] - pos[3 * v + 1]
        dz = pos[3 * u + 2] - pos[3 * v + 2]
        return dx * dx + dy * dy + dz * dz

    refinedAny = False
    for pass_ in range(4):
        if whole(len(idx) / 3) >= maxTris:
            break
        vertCount = whole(len(pos) / 3)
        weldMap = Map()
        weld = Int32Array(vertCount)
        nextW = 0
        for i in irange(vertCount):
            k = spatialKey(i)
            id = weldMap.get(k)
            if id is undefined:
                id = (nextW := nextW + 1) - 1
                weldMap.set(k, id)
            weld[i] = id

        def spatialEdgeKey(wa, wb):
            return wa * 4194304.0 + wb if wa < wb else wb * 4194304.0 + wa
        markedSpatial = Set()

        # Mark edges of upward-facing soft-top triangles (or all triangles on coarse follower piping) longer than `maxEdge`.
        for t in range(0, len(idx), 3):
            a = idx[t]
            b = at(idx, t + 1)
            c = at(idx, t + 2)
            if not allFaces:
                ca = (pos[3 * a + axis] + pos[3 * b + axis] + pos[3 * c + axis]) / 3
                if ca < topCutoff:
                    continue
                ux = pos[3 * b] - pos[3 * a]
                uy = pos[3 * b + 1] - pos[3 * a + 1]
                uz = pos[3 * b + 2] - pos[3 * a + 2]
                vx = pos[3 * c] - pos[3 * a]
                vy = pos[3 * c + 1] - pos[3 * a + 1]
                vz = pos[3 * c + 2] - pos[3 * a + 2]
                nx = uy * vz - uz * vy
                ny = uz * vx - ux * vz
                nz = ux * vy - uy * vx
                len_ = math.hypot(nx, ny, nz)
                if len_ < 1e-12:
                    continue
                nComp = div(ny, len_) if axis == 1 else div(nz, len_)
                # Skip the flat rigid bottom face (`nComp < -0.25`), while refining both the top face
                # and the upper side-wall/bevel apron so deep dents and front piping stay fold-free.
                if nComp < -0.25:
                    continue

            if edgeLen2(a, b) > maxEdge2:
                markedSpatial.add(spatialEdgeKey(weld[a], weld[b]))
            if edgeLen2(b, c) > maxEdge2:
                markedSpatial.add(spatialEdgeKey(weld[b], weld[c]))
            if edgeLen2(c, a) > maxEdge2:
                markedSpatial.add(spatialEdgeKey(weld[c], weld[a]))
        if markedSpatial.size == 0:
            break
        refinedAny = True

        midMap = Map()
        def getMid(u, v):
            key = u * 4194304.0 + v if u < v else v * 4194304.0 + u
            m = midMap.get(key)
            if m is not undefined:
                return m
            m = whole(len(pos) / 3)
            push(pos, 0.5 * (pos[3 * u] + pos[3 * v]), 0.5 * (pos[3 * u + 1] + pos[3 * v + 1]),
                0.5 * (pos[3 * u + 2] + pos[3 * v + 2]))
            # Not normalised: the surface then shades exactly as the coarse one did.
            push(nor, 0.5 * (nor[3 * u] + nor[3 * v]), 0.5 * (nor[3 * u + 1] + nor[3 * v + 1]),
                0.5 * (nor[3 * u + 2] + nor[3 * v + 2]))
            if truthy(uv):
                uv.extend([0.5 * (uv[2 * u] + uv[2 * v]), 0.5 * (uv[2 * u + 1] + uv[2 * v + 1])])
            midMap.set(key, m)
            return m

        nextIdx = []
        for t in range(0, len(idx), 3):
            a = idx[t]
            b = at(idx, t + 1)
            c = at(idx, t + 2)
            fAB = markedSpatial.has(spatialEdgeKey(weld[a], weld[b]))
            fBC = markedSpatial.has(spatialEdgeKey(weld[b], weld[c]))
            fCA = markedSpatial.has(spatialEdgeKey(weld[c], weld[a]))
            count = (1 if fAB else 0) + (1 if fBC else 0) + (1 if fCA else 0)

            if count == 0:
                nextIdx.extend([a, b, c])
            elif count == 3:
                mAB = getMid(a, b)
                mBC = getMid(b, c)
                mCA = getMid(c, a)
                nextIdx.extend([a, mAB, mCA, mAB, b, mBC, mCA, mBC, c, mAB, mBC, mCA])
            elif count == 1:
                # Rotate so marked edge is (p0, p1).
                p0 = a
                p1 = b
                p2 = c
                if fBC:
                    p0 = b
                    p1 = c
                    p2 = a
                elif fCA:
                    p0 = c
                    p1 = a
                    p2 = b
                m = getMid(p0, p1)
                nextIdx.extend([p0, m, p2, m, p1, p2])
            else:
                # Rotate so UNMARKED edge is (p1, p2), marked edges are (p0, p1) and (p2, p0).
                p0 = a
                p1 = b
                p2 = c
                if not fCA:
                    p0 = b
                    p1 = c
                    p2 = a
                elif not fAB:
                    p0 = c
                    p1 = a
                    p2 = b
                m01 = getMid(p0, p1)
                m20 = getMid(p2, p0)
                nextIdx.extend([p0, m01, m20])
                if edgeLen2(m01, p2) <= edgeLen2(p1, m20):
                    nextIdx.extend([m01, p1, p2, m01, p2, m20])
                else:
                    nextIdx.extend([m01, p1, m20, m20, p1, p2])
        idx = nextIdx

    if not refinedAny:
        return None

    out = T.BufferGeometry()
    out.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    out.setAttribute("normal", T.Float32BufferAttribute(nor, 3))
    if truthy(uv):
        out.setAttribute("uv", T.Float32BufferAttribute(uv, 2))
    useU32 = whole(len(pos) / 3) > 65535
    out.setIndex(T.Uint32BufferAttribute(idx, 1) if useU32 else T.Uint16BufferAttribute(idx, 1))
    out.computeBoundingBox()
    out.computeBoundingSphere()
    return out

def discoverTargets(thing):
    """Collects soft meshes and attached follower trim meshes (piping, welts, bands, buttons) for `thing`."""
    entry = thingCache.get(thing)
    if entry:
        return entry

    softMeshes = []
    followerMeshes = []
    bakedMeshes = []
    thing.updateWorldMatrix(True, True)

    def fn(o, *_):
        if not get(o, "isMesh") or not get(get(o.geometry, "attributes"), "position"):
            return
        if get(o.userData, "nxBaked"):
            bakedMeshes.append(o)
            return
        if isMeshSoftCandidate(thing, o):
            explicit = default(get(thing.userData, "nxSoft") if nil(got := get(o.userData, "nxSoft")) else got, None)
            matInfo = inferMaterials(thing, o, explicit)
            if not truthy(matInfo.material):
                return
            rec = undefined
            try:
                rec = softnessOf(matInfo.material)
            except Error:
                return
            if readField(rec.modulus) >= RIGID_MODULUS:
                return
            axis = detectAxis(o, explicit)
            o.geometry.computeBoundingBox()
            bb = o.geometry.boundingBox
            rawThick = bb.max.y - bb.min.y if axis == 1 else bb.max.z - bb.min.z
            seatY = get(get(anchorsOf(thing), "seat"), "height")
            isAllFoamBlock = get(get(get(get(thing.userData, "nx"), "physics"), "variant"), "id") == "sofa.foam_wedge"
            thickness = (seatY if isAllFoamBlock and seatY else max(0.01, rawThick)) if nil(got_2 := get(explicit,
                "thickness")) else got_2
            src = spreadAndSwell(rec, thickness, matInfo.cover)
            spread, swellRatio, bulgeRatio = src.spread, src.swellRatio, src.bulgeRatio
            softMeshes.append(Obj(mesh=o, material=matInfo.material, rec=rec, cover=matInfo.cover,
                recovery=default(readField(rec.recovery) if nil(matInfo.recovery) else matInfo.recovery, 0.3),
                markStays=default(rec.markStays if nil(matInfo.markStays) else matInfo.markStays, 0),
                maxStrain=default(readField(rec.maxStrain), 0.65), spread=spread, swellRatio=swellRatio,
                bulgeRatio=bulgeRatio, axis=axis, restBox=bb.clone(), thickness=thickness,
                trianglesBefore=triCountOf(o.geometry), trianglesAfter=triCountOf(o.geometry), refined=False,
                followers=[]))
        elif FOLLOWER_PART_RE.test(o.name if truthy(o.name) else ""):
            followerMeshes.append(o)
    thing.traverse(fn)

    # Bind each follower mesh (piping, welt, band, button) to its nearest soft mesh.
    fBox = T.Box3()
    sBox = T.Box3()
    fCenter = T.Vector3()
    sCenter = T.Vector3()
    for i in range(len(followerMeshes)):
        fm = followerMeshes[i]
        fBox.setFromObject(fm)
        fBox.getCenter(fCenter)
        bestTarget = None
        bestDist = math.inf
        for j in range(len(softMeshes)):
            st = softMeshes[j]
            sBox.setFromObject(st.mesh)
            sBox.expandByScalar(0.06)
            if not sBox.intersectsBox(fBox):
                continue
            sBox.getCenter(sCenter)
            d = fCenter.distanceTo(sCenter)
            if d < bestDist:
                bestDist = d
                bestTarget = st
        if bestTarget:
            bestTarget.followers.append(fm)

    entry = Obj(targets=softMeshes, bakedMeshes=bakedMeshes)
    thingCache.set(thing, entry)
    return entry

def markTargetDynamic(target):
    """Marks a soft mesh and its followers dynamic so static batching skips them."""
    def mark(m=undefined, *_):
        m.userData.nxDynamic = True
        m.userData.nxDynamicGeometry = True
        m.userData.nxNoBake = True
        m.matrixAutoUpdate = True
    mark(target.mesh)
    for i in range(length(target.followers)):
        mark(target.followers[i])

def normalOffsets(geo):
    """What the recomputed normals of a geometry at rest lack to be the drawn ones (seams, soft corners)."""
    attr = geo.attributes.normal
    drawn = Float32Array(attr.array)
    updateVertexNormals(geo)
    offsets = Float32Array(len(drawn))
    for i in range(len(drawn)):
        offsets[i] = drawn[i] - attr.array[i]
    attr.array.set(drawn)
    return offsets

def updatePressedNormals(geo, offsets):
    """Normals of a pressed geometry, running without a jump into the drawn normals at rest."""
    updateVertexNormals(geo)
    n = geo.attributes.normal.array
    for i in range(len(n)):
        n[i] += offsets[i]

def ensureMeshState(target, maxEdgeOverride=None, keep=False):
    """Lazily initializes rest buffers and refines the soft top mesh on first press. The mesh keeps its first
    geometry whenever nothing presses it (`keep = true`: shows the refined one at rest as well), so a frame
    never depends on whether the cushion was pressed in a frame drawn before it.
    """
    mesh = target.mesh
    state = meshStates.get(mesh)
    if state:
        return state

    markTargetDynamic(target)
    axis = target.axis
    mesh.geometry.computeBoundingBox()
    bb = mesh.geometry.boundingBox
    span = max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z)
    maxEdge = (0.028 if span < 0.65 else 0.036) if nil(maxEdgeOverride) else maxEdgeOverride

    firstGeo = mesh.geometry
    pressedGeo = firstGeo.clone() if nil(got := refineSoftTopGeometry(firstGeo, axis, maxEdge, 4500, False)) else got
    restGeo = pressedGeo if keep else firstGeo
    if keep:
        mesh.geometry = pressedGeo
    target.refined = True
    target.trianglesAfter = triCountOf(pressedGeo)

    posAttr = pressedGeo.attributes.position
    restPos = Float32Array(posAttr.array)
    restNorm = Float32Array(pressedGeo.attributes.normal.array)
    pressedGeo.computeBoundingBox()
    pressedGeo.computeBoundingSphere()
    gBox = pressedGeo.boundingBox
    aMin = gBox.min.y if axis == 1 else gBox.min.z
    aMax = gBox.max.y if axis == 1 else gBox.max.z
    h = max(1e-4, aMax - aMin)
    cx = 0.5 * (gBox.min.x + gBox.max.x)
    c2 = 0.5 * (gBox.min.z + gBox.max.z) if axis == 1 else 0.5 * (gBox.min.y + gBox.max.y)
    halfX = max(1e-4, 0.5 * (gBox.max.x - gBox.min.x))
    half2 = max(1e-4, 0.5 * (gBox.max.z - gBox.min.z) if axis == 1 else 0.5 * (gBox.max.y - gBox.min.y))

    # Normalize vertical strain against the nominal layer thickness (excluding top dome crown) so
    # the entire crowned top gets 1.0 depth while side walls compress with strictly linear Winkler
    # strain (slope 1.01 -> dy_new/dy = 1 - strain > 0 even at 88% down compression, zero collapse!).
    hLinear = max(1e-4, min(h, target.thickness))
    nVerts = posAttr.count
    topMask = Float32Array(nVerts)
    sideMask = Float32Array(nVerts)
    for i in irange(nVerts):
        o = 3 * i
        uFull = clamp((restPos[o + axis] - aMin) / h, 0, 1)
        u = clamp((restPos[o + axis] - aMin) / hLinear, 0, 1)
        topMask[i] = 0 if uFull <= 0.055 else clamp((u - 0.055) / 0.945, 0, 1)
        rx = abs(restPos[o] - cx) / halfX
        r2 = abs(restPos[o + (2 if axis == 1 else 1)] - c2) / half2
        perim = smooth5((max(rx, r2) - 0.55) / 0.45)
        sideMask[i] = 0 if uFull <= 0.055 else perim * math.sin(PI * ((uFull - 0.055) / 0.945))

    # Precompute follower matrices and rest buffers once (zero GC per frame).
    mesh.updateWorldMatrix(True, False)
    invHost = T.Matrix4().copy(mesh.matrixWorld).invert()
    followers = []
    for i in range(length(target.followers)):
        fm = target.followers[i]
        fm.updateWorldMatrix(True, False)
        # Lazily subdivide long straight piping/welt segments (> 55 mm) so seams bend smoothly into the dent.
        fFirst = fm.geometry
        long = Regex("\\.(piping|welt|seam|band)$", "i").test(fm.name if truthy(fm.name) else "")
        fGeo = fFirst.clone() if nil(got_2 := refineSoftTopGeometry(fFirst, axis, 0.055, 2500,
            True) if long else None) else got_2
        if not truthy(fGeo.attributes.normal):
            updateVertexNormals(fGeo)
        if keep:
            fm.geometry = fGeo
        fToH = T.Matrix4().multiplyMatrices(invHost, fm.matrixWorld)
        hToF = T.Matrix4().copy(fToH).invert()
        fPos = Float32Array(fGeo.attributes.position.array)
        fNorm = Float32Array(fGeo.attributes.normal.array)
        fn = fGeo.attributes.position.count
        fRestInHost = Float32Array(fn * 3)
        fTopMask = Float32Array(fn)
        fSideMask = Float32Array(fn)
        for k in irange(fn):
            o = 3 * k
            _v0.set(fPos[o], fPos[o + 1], fPos[o + 2]).applyMatrix4(fToH)
            fRestInHost[o] = _v0.x
            fRestInHost[o + 1] = _v0.y
            fRestInHost[o + 2] = _v0.z
            uFull = clamp((_v0.getComponent(axis) - aMin) / h, 0, 1)
            u = clamp((_v0.getComponent(axis) - aMin) / hLinear, 0, 1)
            fTopMask[k] = 0 if uFull <= 0.055 else clamp((u - 0.055) / 0.945, 0, 1)
            rx = abs(_v0.x - cx) / halfX
            r2 = abs(_v0.getComponent(2 if axis == 1 else 1) - c2) / half2
            fSideMask[k] = 0 if uFull <= 0.055 else smooth5((max(rx, r2) - 0.55) / 0.45) * math.sin(PI * ((uFull
                - 0.055) / 0.945))
        followers.append(Obj(mesh=fm, restGeo=fGeo if keep else fFirst, pressedGeo=fGeo, restPos=fPos, restNorm=fNorm,
            normalOffsets=normalOffsets(fGeo), restInHost=fRestInHost, topMask=fTopMask, sideMask=fSideMask,
            hostToFollower=slice_of(hToF.elements), isRest=True))

    state = Obj(mesh=mesh, restGeo=restGeo, pressedGeo=pressedGeo, axis=axis, aMin=aMin, aMax=aMax, h=h,
        restPos=restPos, restNorm=restNorm, normalOffsets=normalOffsets(pressedGeo), topMask=topMask, sideMask=sideMask,
        followers=followers, isRest=True, bMin=T.Vector3(), bMax=T.Vector3(), lastCount=-1,
        lastSig=Float64Array(16 * 14))
    meshStates.set(mesh, state)
    return state

def updateBoundsInPlace(geo, bMin, bMax):
    """Updates geometry boundingBox and boundingSphere in place with zero allocations."""
    arr = geo.attributes.position.array
    x0 = math.inf
    y0 = math.inf
    z0 = math.inf
    x1 = -math.inf
    y1 = -math.inf
    z1 = -math.inf
    for i in range(0, len(arr), 3):
        x = arr[i]
        y = at(arr, i + 1)
        z = at(arr, i + 2)
        if x < x0:
            x0 = x
        if y < y0:
            y0 = y
        if z < z0:
            z0 = z
        if x > x1:
            x1 = x
        if y > y1:
            y1 = y
        if z > z1:
            z1 = z
    bMin.set(x0, y0, z0)
    bMax.set(x1, y1, z1)
    if not geo.boundingBox:
        geo.boundingBox = T.Box3()
    geo.boundingBox.set(bMin, bMax)
    if not geo.boundingSphere:
        geo.boundingSphere = T.Sphere()
    cx = 0.5 * (x0 + x1)
    cy = 0.5 * (y0 + y1)
    cz = 0.5 * (z0 + z1)
    geo.boundingSphere.center.set(cx, cy, cz)
    dx = x1 - cx
    dy = y1 - cy
    dz = z1 - cz
    geo.boundingSphere.radius = math.sqrt(dx * dx + dy * dy + dz * dz)

def restoreOne(part, bMin, bMax):
    """Shows the rest geometry again; one that is shared with the pressed state gets its rest values back."""
    if get(part, "isRest"):
        return
    part.isRest = True
    part.mesh.geometry = part.restGeo
    if part.restGeo != part.pressedGeo:
        return
    src = part.restGeo.attributes
    position, normal = src.position, src.normal
    position.array.set(part.restPos)
    normal.array.set(part.restNorm)
    position.needsUpdate = True
    normal.needsUpdate = True
    updateBoundsInPlace(part.restGeo, bMin, bMax)

def restoreStateToRest(state):
    """Restores the exact rest picture of a cushion and its trim when no contacts are active."""
    state.lastCount = -1
    if get(state, "isRest"):
        return
    restoreOne(state, state.bMin, state.bMax)
    for i in range(length(state.followers)):
        restoreOne(state.followers[i], state.bMin, state.bMax)

def sameContactSignature(state, nContacts):
    """Checks whether prepared contacts match the last applied state bit-for-bit (pure, order-independent)."""
    if get(state, "isRest") or state.lastCount != nContacts:
        return False
    sig = state.lastSig
    for c in irange(nContacts):
        k = c * 14
        if at(sig, k) != at(_cX, c) or at(sig, k + 1) != at(_cY, c) or at(sig, k + 2) != at(_cZ, c) or at(sig,
                k + 3) != at(_cRx, c) or at(sig, k + 4) != at(_cRzB, c) or at(sig, k + 5) != at(_cRzF, c) or at(sig,
                k + 6) != at(_cCos, c) or at(sig, k + 7) != at(_cSin, c) or at(sig, k + 8) != at(_cDepth, c) or at(sig,
                k + 9) != at(_cSpread, c) or at(sig, k + 10) != at(_cSwell, c) or at(sig, k + 11) != at(_cBulge,
                c) or at(sig, k + 12) != at(_cPower, c) or at(sig, k + 13) != at(_cCore, c):
            return False
    return True

def storeContactSignature(state, nContacts):
    need = nContacts * 14
    if length(state.lastSig) < need:
        state.lastSig = Float64Array(need)
    sig = state.lastSig
    for c in irange(nContacts):
        k = c * 14
        sig[k] = _cX[c]
        sig[k + 1] = _cY[c]
        sig[k + 2] = _cZ[c]
        sig[k + 3] = _cRx[c]
        sig[k + 4] = _cRzB[c]
        sig[k + 5] = _cRzF[c]
        sig[k + 6] = _cCos[c]
        sig[k + 7] = _cSin[c]
        sig[k + 8] = _cDepth[c]
        sig[k + 9] = _cSpread[c]
        sig[k + 10] = _cSwell[c]
        sig[k + 11] = _cBulge[c]
        sig[k + 12] = _cPower[c]
        sig[k + 13] = _cCore[c]
    state.lastCount = nContacts

def prepareContactInvariants(axis, nContacts):
    """Precomputes per-contact invariants and bounding boxes once outside the vertex loop."""
    global _uMin0, _uMax0, _uMin1, _uMax1
    uMin0 = math.inf
    uMax0 = -math.inf
    uMin1 = math.inf
    uMax1 = -math.inf
    for c in irange(nContacts):
        rxC = _cRx[c]
        rzF = _cRzF[c]
        rzB = _cRzB[c]
        rAvg = 0.5 * (rzF + rzB)
        aRef = math.sqrt(rxC * (rAvg if rAvg > 1e-4 else 1e-4))
        lNorm = _cSpread[c] / (aRef if aRef > 1e-4 else 1e-4)
        qRim = 1.0 + lNorm
        qCore = _cCore[c]
        qSwellIn = 0.82 * qRim
        qSwellOut = qRim + (1.15 * lNorm if 1.15 * lNorm > 0.55 else 0.55)
        _cInvRx[c] = div(1, rxC)
        _cInvRzB[c] = div(1, rzB)
        _cInvRzF[c] = div(1, rzF)
        _cQRim[c] = qRim
        _cInvRimSpan[c] = div(1, qRim - qCore)
        _cQSwellIn[c] = qSwellIn
        _cQSwellOut[c] = qSwellOut
        _cInvSwellSpan[c] = div(1, qSwellOut - qSwellIn)
        _cInvSwellOut[c] = div(1, qSwellOut)

        qBound = qSwellOut + 0.65
        maxR = ((rxC if rxC > rzB else rzB) if rxC > rzF else rzF if rzF > rzB else rzB) * qBound
        c0 = _cX[c]
        c1 = _cZ[c] if axis == 1 else _cY[c]
        mn0 = c0 - maxR
        mx0 = c0 + maxR
        mn1 = c1 - maxR
        mx1 = c1 + maxR
        _cMin0[c] = mn0
        _cMax0[c] = mx0
        _cMin1[c] = mn1
        _cMax1[c] = mx1
        if mn0 < uMin0:
            uMin0 = mn0
        if mx0 > uMax0:
            uMax0 = mx0
        if mn1 < uMin1:
            uMin1 = mn1
        if mx1 > uMax1:
            uMax1 = mx1
    _uMin0 = uMin0
    _uMax0 = uMax0
    _uMin1 = uMin1
    _uMax1 = uMax1

def deformVertexBuffer(restHost, restOut, topMask, sideMask, outArr, nVerts, axis, floorVal, maxDipLimit, nContacts, m,
        uMin0, uMax0, uMin1, uMax1):
    """Deforms a vertex buffer in place from rest coordinates in host space.
    When `m` is null, writes directly in host space (`outArr`); when `m` is a 16-float
    host-to-follower matrix, maps the displaced host point into follower-local space.
    Zero per-vertex calls, zero HeapNumber boxing, zero allocations.
    """
    denomRaw = maxDipLimit * 0.35
    invDenom = 1 / (denomRaw if denomRaw > 1e-5 else 1e-5)
    m0 = at(m, 0) if truthy(m) else 0
    m1 = at(m, 1) if truthy(m) else 0
    m2 = at(m, 2) if truthy(m) else 0
    m4 = at(m, 4) if truthy(m) else 0
    m5 = at(m, 5) if truthy(m) else 0
    m6 = at(m, 6) if truthy(m) else 0
    m8 = at(m, 8) if truthy(m) else 0
    m9 = at(m, 9) if truthy(m) else 0
    m10 = at(m, 10) if truthy(m) else 0
    m12 = at(m, 12) if truthy(m) else 0
    m13 = at(m, 13) if truthy(m) else 0
    m14 = at(m, 14) if truthy(m) else 0

    movedAny = False
    for i in irange(nVerts):
        o = 3 * i
        tw = topMask[i]
        sw = sideMask[i]
        if tw == 0 and sw == 0:
            outArr[o] = restOut[o]
            outArr[o + 1] = restOut[o + 1]
            outArr[o + 2] = restOut[o + 2]
            continue
        rx = restHost[o]
        ry = at(restHost, o + 1)
        rz = at(restHost, o + 2)
        r1 = rz if axis == 1 else ry
        if rx < uMin0 or rx > uMax0 or r1 < uMin1 or r1 > uMax1:
            outArr[o] = restOut[o]
            outArr[o + 1] = restOut[o + 1]
            outArr[o + 2] = restOut[o + 2]
            continue

        dipMax = 0
        swellMax = 0
        latMax = 0
        latA = 0
        latB = 0

        for c in irange(nContacts):
            if rx < _cMin0[c] or rx > _cMax0[c] or r1 < _cMin1[c] or r1 > _cMax1[c]:
                continue
            d0 = rx - _cX[c]
            d1 = r1 - (_cZ[c] if axis == 1 else _cY[c])
            cs = _cCos[c]
            sn = _cSin[c]
            lx = d0 * cs - d1 * sn
            lz = d0 * sn + d1 * cs
            ux = (-lx if lx < 0 else lx) * _cInvRx[c]
            uz = (-lz if lz < 0 else lz) * (_cInvRzF[c] if lz >= 0 else _cInvRzB[c])
            ux2 = ux * ux
            uz2 = uz * uz
            q = math.sqrt(math.sqrt(ux2 * ux2 + uz2 * uz2)) if _cPower[c] > 2.5 else math.sqrt(ux2 + uz2)

            qRim = _cQRim[c]
            if q < qRim:
                qCore = _cCore[c]
                fDip = undefined
                if q <= qCore:
                    fDip = 1.0
                else:
                    u = 1.0 - (q - qCore) * _cInvRimSpan[c]
                    fDip = 0 if u <= 0 else 1 if u >= 1 else u * u * u * (u * (u * 6 - 15) + 10)
                dHere = _cDepth[c] * fDip
                if dHere > dipMax:
                    dipMax = dHere

            qSwellIn = _cQSwellIn[c]
            qSwellOut = _cQSwellOut[c]
            if q > qSwellIn and q < qSwellOut:
                w = (q - qSwellIn) * _cInvSwellSpan[c]
                omw = 1 - w
                sHere = _cSwell[c] * 16 * w * w * omw * omw
                if sHere > swellMax:
                    swellMax = sHere

            if sw > 0 and q < qSwellOut + 0.6:
                dist = math.sqrt(d0 * d0 + d1 * d1)
                if dist > 1e-5:
                    u = 1.0 - (q - 0.6 if q > 0.6 else 0) * _cInvSwellOut[c]
                    fall = 0 if u <= 0 else 1 if u >= 1 else u * u * u * (u * (u * 6 - 15) + 10)
                    bHere = _cBulge[c] * sw * fall
                    if bHere > latMax:
                        latMax = bHere
                        mag = bHere / dist
                        latA = d0 * mag
                        latB = d1 * mag

        if dipMax == 0 and swellMax == 0 and latMax == 0:
            outArr[o] = restOut[o]
            outArr[o + 1] = restOut[o + 1]
            outArr[o + 2] = restOut[o + 2]
            continue

        movedAny = True
        clampedDip = maxDipLimit if dipMax > maxDipLimit else dipMax
        rawScale = 1 - clampedDip * invDenom if clampedDip > 0 else 1
        swellScale = rawScale if rawScale > 0 else 0
        dn = (swellMax * swellScale - clampedDip) * tw

        nx = ny = nz = undefined
        if axis == 1:
            nx = rx + latA
            ny = ry + dn
            if ny < floorVal and ry > floorVal:
                ny = floorVal
            nz = rz + latB
        else:
            nx = rx + latA
            ny = ry + latB
            nz = rz + dn
            if nz < floorVal and rz > floorVal:
                nz = floorVal

        if truthy(m):
            outArr[o] = m0 * nx + m4 * ny + m8 * nz + m12
            outArr[o + 1] = m1 * nx + m5 * ny + m9 * nz + m13
            outArr[o + 2] = m2 * nx + m6 * ny + m10 * nz + m14
        else:
            outArr[o] = nx
            outArr[o + 1] = ny
            outArr[o + 2] = nz
    return movedAny

def applyStateDeformation(state, maxStrain, nContacts):
    """Applies prepared local contacts to one cushion state and its follower trim meshes (zero GC)."""
    if sameContactSignature(state, nContacts):
        return
    axis = state.axis
    maxDipLimit = maxStrain * state.h
    floorVal = state.aMin + 0.002
    prepareContactInvariants(axis, nContacts)
    uMin0 = _uMin0
    uMax0 = _uMax0
    uMin1 = _uMin1
    uMax1 = _uMax1

    state.mesh.geometry = state.pressedGeo
    posAttr = state.pressedGeo.attributes.position
    movedHost = deformVertexBuffer(state.restPos, state.restPos, state.topMask, state.sideMask, posAttr.array,
        posAttr.count, axis, floorVal, maxDipLimit, nContacts, None, uMin0, uMax0, uMin1, uMax1)
    if not movedHost:
        restoreStateToRest(state)
        return
    posAttr.needsUpdate = True
    updatePressedNormals(state.pressedGeo, state.normalOffsets)
    updateBoundsInPlace(state.pressedGeo, state.bMin, state.bMax)
    state.isRest = False
    storeContactSignature(state, nContacts)

    # Move attached piping, welts, bands, and buttons with the exact same displacement field.
    for fIdx in range(length(state.followers)):
        f = state.followers[fIdx]
        f.mesh.geometry = f.pressedGeo
        fPosAttr = f.pressedGeo.attributes.position
        movedF = deformVertexBuffer(f.restInHost, f.restPos, f.topMask, f.sideMask, fPosAttr.array, fPosAttr.count,
            axis, floorVal, maxDipLimit, nContacts, f.hostToFollower, uMin0, uMax0, uMin1, uMax1)
        if not movedF:
            restoreOne(f, state.bMin, state.bMax)
            continue
        fPosAttr.needsUpdate = True
        updatePressedNormals(f.pressedGeo, f.normalOffsets)
        updateBoundsInPlace(f.pressedGeo, state.bMin, state.bMax)
        f.isRest = False

def validateContacts(contacts, t):
    """Validates contact array upfront so bad inputs fail cleanly with clear errors."""
    if not isinstance(contacts, list):
        raise JsTypeError("pressSoft: contacts must be an array")
    if not is_number(t) or not is_finite(t):
        raise RangeError(f"pressSoft: time t must be finite (got {text(t)})")
    for i in range(len(contacts)):
        c = at(contacts, i)
        if not c or not is_object(c):
            raise JsTypeError(f"pressSoft: contact[{i}] must be an object")
        if not truthy(get(c, "at")):
            raise JsTypeError(f"pressSoft: contact[{i}].at is required")
        if not is_number(get(c, "load")) or not is_finite(get(c, "load")) or get(c, "load") < 0:
            raise RangeError(f"pressSoft: contact[{i}].load must be finite and non-negative (got {text(get(c, "load"))})")
        if get(c, "shape") is not undefined and not has_own(SOFT_CONTACT_SHAPES, get(c, "shape")):
            raise RangeError(f"pressSoft: contact[{i}].shape \"{text(get(c, "shape"))}\" is unknown")
        if get(c, "radius") is not undefined and (not is_number(get(c, "radius")) or not is_finite(get(c,
                "radius")) or get(c, "radius") <= 0):
            raise RangeError(f"pressSoft: contact[{i}].radius must be finite and positive (got {text(get(c, "radius"))})")
        if get(c, "shape") is undefined and get(c, "radius") is undefined:
            raise RangeError(f"pressSoft: contact[{i}] needs radius or shape")
        since = default(get(c, "since"), -math.inf)
        until = default(get(c, "until"), math.inf)
        if until < since:
            raise RangeError(f"pressSoft: contact[{i}] until ({text(until)}) must be >= since ({text(since)})")
        if get(c, "markStays") is not undefined and (not is_number(get(c, "markStays")) or not is_finite(get(c,
                "markStays")) or get(c, "markStays") < 0 or get(c, "markStays") > 1):
            raise RangeError(f"pressSoft: contact[{i}].markStays must lie in [0, 1] (got {text(get(c, "markStays"))})")

# ── Public API ───────────────────────────────────────────────────────────────
def prepareSoft(thing, opts=undefined):
    """Marks soft cushions on `thing` as dynamic before `bakeStaticGroup()` so rigid frames and
    untouched furniture stay statically baked while pressed cushions remain live.
    Set `opts.refine = true` to pre-refine top surfaces immediately instead of lazily on first press.
    """
    refine, maxEdge = fields(opts, refine=False, maxEdge=None)
    if not thing or not is_object(thing):
        raise JsTypeError("prepareSoft: expected a Three.js Object3D")
    entry = discoverTargets(thing)
    for i in range(length(entry.targets)):
        markTargetDynamic(entry.targets[i])
        if refine:
            ensureMeshState(entry.targets[i], maxEdge, True)
    return softInfoOf(thing)

def softInfoOf(thing):
    """Reports discovered soft surfaces, materials, refinement state, and triangle count cost."""
    if not thing or not is_object(thing):
        raise JsTypeError("softInfoOf: expected a Three.js Object3D")
    entry = discoverTargets(thing)
    trianglesBefore = 0
    trianglesAfter = 0
    refined = False
    def fn(tg):
        nonlocal trianglesBefore, trianglesAfter, refined
        trianglesBefore += get(tg, "trianglesBefore")
        trianglesAfter += get(tg, "trianglesAfter")
        if get(tg, "refined"):
            refined = True
        return Obj(name=get(tg, "mesh").name, material=get(tg, "material") if isinstance(get(tg, "material"),
            str) else get(get(tg, "material"), "group") or "custom", cover=get(tg, "cover"), thickness=get(tg,
            "thickness"), recovery=get(tg, "recovery"), markStays=get(tg, "markStays"), axis="y" if get(tg,
            "axis") == 1 else "z", refined=get(tg, "refined"), trianglesBefore=get(tg, "trianglesBefore"),
            trianglesAfter=get(tg, "trianglesAfter"), trianglesAdded=get(tg, "trianglesAfter") - get(tg,
            "trianglesBefore"), followers=[f.name for f in get(tg, "followers")])
    surfaces = [fn(v) for v in entry.targets]
    return Obj(soft=len(surfaces) > 0, refined=refined, trianglesBefore=trianglesBefore, trianglesAfter=trianglesAfter,
        trianglesAdded=trianglesAfter - trianglesBefore, surfaces=surfaces)

def seatSinkOf(thing, opts=undefined):
    """Shared seat-sink depth (m) for a sitter on `thing` (or a plain `{ material, thickness }` spec).
    Uses `giveUnder()` directly at `0.095 m^2` (588 N at 6.2 kPa, PMC13612159) so both `pressSoft()`
    (drawn dent) and seat-posture solvers (`hipHeight`) agree on the exact same number. Rigid seats
    return `0`.
    """
    load, area, radius, mass, scale, material, thickness = fields(opts, load=DEFAULT_SEAT_LOAD, area=DEFAULT_SEAT_AREA,
        radius=None, mass=None, scale=1, material=None, thickness=None)
    if not thing or not is_object(thing):
        raise JsTypeError("seatSinkOf: expected a seat Object3D or soft spec")
    effLoad = mass * GRAVITY * 0.8 if not nil(mass) else load
    effArea = area * scale * scale
    if effLoad <= 0:
        return 0

    mat = material
    h = thickness
    if not mat:
        if get(thing, "isObject3D"):
            entry = discoverTargets(thing)
            # Primary seat target: first horizontal (`axis === 1`) soft surface on the piece.
            seatTarget = default(next((tg for tg in entry.targets if tg.axis == 1), undefined), None)
            if not seatTarget:
                return 0
            mat = seatTarget.material
            h = seatTarget.thickness if nil(h) else h
        elif truthy(thing.material):
            mat = thing.material
            h = default(thing.thickness if nil(h) else h, None)
        else:
            return 0
    if complianceOf(mat) == 0:
        return 0
    effRadius = radius * scale if not nil(radius) else math.sqrt(effArea / PI)
    _giveSpec.force = effLoad
    _giveSpec.radius = effRadius
    _giveSpec.thickness = default(h, undefined)
    return giveUnder(mat, _giveSpec)

def wasStaticallyBaked(thing, entry):
    if length(entry.bakedMeshes) > 0:
        return True
    # `bakeStaticGroup(room)` removes source meshes from `thing` and attaches merged `nxBaked`
    # meshes onto a common ancestor with `nxSourceOwners` naming `thing`.
    for i in range(length(entry.targets)):
        if not entry.targets[i].mesh.parent:
            return True
    root = thing
    while root.parent:
        root = root.parent
    found = False
    def fn(o, *_):
        nonlocal found
        if found or not get(o, "isMesh") or not get(o.userData, "nxBaked"):
            return
        owners = o.userData.nxSourceOwners
        if isinstance(owners, list) and includes(owners, thing):
            found = True
    root.traverse(fn)
    return found

def hasSoftVariant(thing):
    if get(thing.userData, "nxSoft"):
        return True
    variant = default(get(get(get(thing.userData, "nx"), "furniture"), "variant")
        if nil(got := get(get(get(thing.userData, "nx"), "physics"), "variant")) else got, None)
    mats = variant.materials if isinstance(get(variant, "materials"), list) else []
    return any(m == "polyurethaneFoam" or m == "upholstery" or m == "down" or m == "wool" for m in mats)

def pressSoft(thing, contacts, timeOrOpts=0):
    """Presses soft surfaces of `thing` with `contacts` at time `t` (s). Pure function of `(contacts, t)`:
    zero cross-frame memory, bit-identical in any frame order, zero work when nothing touches, and
    zero heap allocation in steady-state per-frame calls when `opts.out` is supplied.

    `contacts`: `[{ at, radius?, shape?, load, since?, until?, ramp?, dir?, area?, yaw? }]`
    `timeOrOpts`: number `t` (s) or `{ t, space, maxEdge, recovery, out }`
    """
    if not thing or not is_object(thing):
        raise JsTypeError("pressSoft: expected a Three.js Object3D")
    isOpts = timeOrOpts is not None and is_object(timeOrOpts)
    t = default(timeOrOpts.t, 0) if isOpts else timeOrOpts
    space = "local" if isOpts and timeOrOpts.space == "local" else "world"
    maxEdge = default(timeOrOpts.maxEdge, None) if isOpts else None
    recOverride = default(timeOrOpts.recovery, None) if isOpts else None
    staysOverride = timeOrOpts.markStays if isOpts and timeOrOpts.markStays is not undefined else None
    out = timeOrOpts.out if isOpts and timeOrOpts.out else Obj(active=False, depth=0, meshesTouched=0, trianglesAdded=0)

    validateContacts(contacts, t)

    entry = discoverTargets(thing)
    detached = length(entry.targets) == 0
    i = 0
    while not detached and i < length(entry.targets):
        if not entry.targets[i].mesh.parent:
            detached = True
        i += 1
    if detached and hasSoftVariant(thing) and wasStaticallyBaked(thing, entry):
        raise Error(f"pressSoft: \"{text(thing.name if truthy(thing.name) else "thing")}\" was statically baked; call prepareSoft(thing) before bakeStaticGroup()")
    if length(entry.targets) == 0:
        out.active = False
        out.depth = 0
        out.meshesTouched = 0
        out.trianglesAdded = 0
        return out

    # Fast exit when no contacts are supplied: restore previously deformed targets to rest, or do nothing.
    if len(contacts) == 0:
        added = 0
        for i in range(length(entry.targets)):
            tg = entry.targets[i]
            added += tg.trianglesAfter - tg.trianglesBefore
            st = meshStates.get(tg.mesh)
            if st and not get(st, "isRest"):
                restoreStateToRest(st)
        out.active = False
        out.depth = 0
        out.meshesTouched = 0
        out.trianglesAdded = added
        return out

    if space == "world":
        thing.updateWorldMatrix(True, True)
    ensureContactScratch(len(contacts))

    maxDepth = 0
    meshesTouched = 0
    trianglesAdded = 0

    for i in range(length(entry.targets)):
        tg = entry.targets[i]
        recoveryS = tg.recovery if nil(recOverride) else recOverride
        spread = tg.spread
        swellRatio = tg.swellRatio
        bulgeRatio = tg.bulgeRatio
        maxStrain = tg.maxStrain

        # Transform world contacts into this mesh's local space.
        _invMat.copy(tg.mesh.matrixWorld).invert()
        # Outward press axis in world space (for filtering seat vs backrest contacts).
        me = tg.mesh.matrixWorld.elements
        if tg.axis == 1:
            _axisWorld.set(me[4], me[5], me[6]).normalize()
        else:
            _axisWorld.set(me[8], me[9], me[10]).normalize()

        bb = tg.restBox
        activeCount = 0

        for cIdx in range(len(contacts)):
            c = contacts[cIdx]
            since = default(c.since, -math.inf)
            until = default(c.until, math.inf)
            hasExplicitRamp = c.ramp is not undefined
            ramp = c.ramp if hasExplicitRamp else DEFAULT_RAMP
            stays = c.markStays if c.markStays is not undefined else staysOverride if staysOverride is not None else tg.markStays
            if t < since or c.load <= 0:
                continue
            if t > until and stays == 0 and math.exp(-LN10 * (t - until) / max(0.05, recoveryS)) < RECOVERY_CUTOFF:
                continue

            # Filter by press direction: default inward press is downward `[0, -1, 0]` except `'back'` (`[0, 0, -1]`).
            if truthy(c.dir):
                _dirLocal.set(c.dir[0], c.dir[1], c.dir[2]).normalize()
                # Press direction pushes AGAINST outward surface normal (`dot < -0.35`).
                if _dirLocal.dot(_axisWorld) > -0.35:
                    continue
            elif c.shape == "back":
                # Back contact targets surfaces whose outward normal has a strong horizontal component.
                if abs(_axisWorld.y) > 0.72:
                    continue
            else:
                # Seat/hand/head/elbow/knee contact defaults to upward-facing surfaces (`_axisWorld.y > 0.35`).
                if _axisWorld.y < 0.35:
                    continue

            if isinstance(c.at, list):
                _v0.set(c.at[0], c.at[1], c.at[2])
            else:
                _v0.set(c.at.x, c.at.y, c.at.z)
            if space == "world":
                _v0.applyMatrix4(_invMat)

            # Somebody beside a cushion and lower than its middle sits on what it lies on, as next to a pillow on a bed.
            across = "z" if tg.axis == 1 else "y"
            up = "y" if tg.axis == 1 else "z"
            beside = _v0.x < bb.min.x or _v0.x > bb.max.x or _v0[across] < bb.min[across] or _v0[across] > bb.max[across]
            if beside and _v0[up] < 0.5 * (bb.min[up] + bb.max[up]):
                continue

            preset = SOFT_CONTACT_SHAPES[c.shape] if c.shape else None
            rx = preset.rx if nil(c.radius) else c.radius
            rzBack = preset.rzBack if nil(c.radius) else c.radius
            rzFront = preset.rzFront if nil(c.radius) else c.radius
            area = (PI * c.radius * c.radius if not nil(c.radius) else preset.area) if nil(c.area) else c.area
            pressRadius = c.radius if not nil(c.radius) and nil(c.area) else math.sqrt(area / PI)

            yaw = default(c.yaw, 0)
            if space == "world" and tg.axis == 1 and yaw != 0:
                ie = _invMat.elements
                sx = math.sin(yaw)
                cz = math.cos(yaw)
                lx = ie[0] * sx + ie[8] * cz
                lz = ie[2] * sx + ie[10] * cz
                if lx * lx + lz * lz > 1e-8:
                    yaw = math.atan2(lx, lz)

            # Skip cushions outside the contact's directional reach + spread margin (important for multi-cushion sofas!).
            _giveSpec.force = c.load
            _giveSpec.radius = pressRadius
            _giveSpec.thickness = tg.thickness
            fullDepth = giveUnder(tg.material, _giveSpec)
            skirt = max(spread, SKIRT_PER_DEPTH * fullDepth)
            absCos = abs(math.cos(yaw))
            absSin = abs(math.sin(yaw))
            maxRz = rzFront if rzFront > rzBack else rzBack
            reachX = absCos * rx + absSin * maxRz + skirt * 1.4
            reach2 = absSin * rx + absCos * maxRz + skirt * 1.4
            reachAxis = tg.thickness + 0.14
            if _v0.x < bb.min.x - reachX or _v0.x > bb.max.x + reachX:
                continue
            if tg.axis == 1:
                if _v0.z < bb.min.z - reach2 or _v0.z > bb.max.z + reach2:
                    continue
                if _v0.y < bb.min.y - reachAxis or _v0.y > bb.max.y + reachAxis:
                    continue
            else:
                if _v0.y < bb.min.y - reach2 or _v0.y > bb.max.y + reach2:
                    continue
                if _v0.z < bb.min.z - reachAxis or _v0.z > bb.max.z + reachAxis:
                    continue

            depth = contactDepthAt(fullDepth, t, since, until, ramp, hasExplicitRamp, recoveryS, stays)
            if depth < 1e-6:
                continue

            _cX[activeCount] = _v0.x
            _cY[activeCount] = _v0.y
            _cZ[activeCount] = _v0.z
            _cRx[activeCount] = rx
            _cRzB[activeCount] = rzBack
            _cRzF[activeCount] = rzFront
            _cCos[activeCount] = math.cos(yaw)
            _cSin[activeCount] = math.sin(yaw)
            _cDepth[activeCount] = depth
            _cSpread[activeCount] = skirt
            _cSwell[activeCount] = depth * swellRatio
            _cBulge[activeCount] = depth * bulgeRatio
            _cPower[activeCount] = 2 if not nil(c.radius) else default(get(preset, "power"), 2)
            _cCore[activeCount] = 0.45 if not nil(c.radius) else default(get(preset, "core"), 0.45)
            activeCount += 1
            if depth > maxDepth:
                maxDepth = depth

        if activeCount == 0:
            existing = meshStates.get(tg.mesh)
            if existing and not get(existing, "isRest"):
                restoreStateToRest(existing)
            trianglesAdded += tg.trianglesAfter - tg.trianglesBefore
            continue

        st = ensureMeshState(tg, maxEdge)
        applyStateDeformation(st, maxStrain, activeCount)
        if not get(st, "isRest"):
            meshesTouched += 1
        trianglesAdded += tg.trianglesAfter - tg.trianglesBefore

    out.active = meshesTouched > 0
    out.depth = maxDepth
    out.meshesTouched = meshesTouched
    out.trianglesAdded = trianglesAdded
    return out

# ── Read-Only Soft Surface Queries (Zero-GC Hot Path) ────────────────────────
REST_GRID_N = 17
restHeightGrids = Map()

def isSoftThing(thing):
    """True if `thing` carries at least one compliant soft surface (O(1) cached, zero allocations)."""
    if not thing or not is_object(thing) or not get(thing, "isObject3D"):
        return False
    return length(discoverTargets(thing).targets) > 0

def softTargetsOf(thing):
    """Read-only list of discovered soft targets on `thing` (cached, zero allocations)."""
    if not thing or not is_object(thing) or not get(thing, "isObject3D"):
        return []
    return discoverTargets(thing).targets

def triTopYAtXZ(ax, ay, az, bx, by, bz, cx, cy, cz, x, z):
    """Exact 2D vertical-ray triangle intersection returning Y at `(x, z)` or `-Infinity`."""
    minX = (ax if ax < cx else cx) if ax < bx else bx if bx < cx else cx
    if x < minX - 1e-6:
        return -math.inf
    maxX = (ax if ax > cx else cx) if ax > bx else bx if bx > cx else cx
    if x > maxX + 1e-6:
        return -math.inf
    minZ = (az if az < cz else cz) if az < bz else bz if bz < cz else cz
    if z < minZ - 1e-6:
        return -math.inf
    maxZ = (az if az > cz else cz) if az > bz else bz if bz > cz else cz
    if z > maxZ + 1e-6:
        return -math.inf
    det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
    if abs(det) < 1e-11:
        return -math.inf
    inv = div(1, det)
    u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) * inv
    if u < -1e-5 or u > 1 + 1e-5:
        return -math.inf
    v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) * inv
    if v < -1e-5 or u + v > 1 + 1e-5:
        return -math.inf
    return u * ay + v * by + (1 - u - v) * cy

def restGridOf(tg):
    """Builds a lazy 17x17 rest top-surface height grid for a horizontal (`axis === 1`) target once."""
    grid = restHeightGrids.get(tg.mesh)
    if grid:
        return grid
    bb = tg.restBox
    x0 = bb.min.x
    x1 = bb.max.x
    z0 = bb.min.z
    z1 = bb.max.z
    dx = max(1e-5, x1 - x0)
    dz = max(1e-5, z1 - z0)
    st = meshStates.get(tg.mesh)
    geo = st.restGeo if st else tg.mesh.geometry
    pos = st.restPos if st and st.restGeo == st.pressedGeo else geo.attributes.position.array
    idx = geo.index.array if truthy(geo.index) else None
    nTri = math.floor(len(idx) / 3) if truthy(idx) else math.floor(length(pos) / 9)
    data = js_fill(Float32Array(REST_GRID_N * REST_GRID_N), -math.inf)

    for j in range(REST_GRID_N):
        gz = z0 + div(j, REST_GRID_N - 1) * dz
        for i in range(REST_GRID_N):
            gx = x0 + div(i, REST_GRID_N - 1) * dx
            best = -math.inf
            for t in range(nTri):
                ia = (at(idx, 3 * t) if truthy(idx) else 3 * t) * 3
                ib = (at(idx, 3 * t + 1) if truthy(idx) else 3 * t + 1) * 3
                ic = (at(idx, 3 * t + 2) if truthy(idx) else 3 * t + 2) * 3
                y = triTopYAtXZ(pos[ia], pos[ia + 1], pos[ia + 2], pos[ib], pos[ib + 1], pos[ib + 2], pos[ic],
                    pos[ic + 1], pos[ic + 2], gx, gz)
                if y > best:
                    best = y
            data[j * REST_GRID_N + i] = best if best > -math.inf else bb.max.y
    grid = Obj(x0=x0, z0=z0, invDx=(REST_GRID_N - 1) / dx, invDz=(REST_GRID_N - 1) / dz, data=data)
    restHeightGrids.set(tg.mesh, grid)
    return grid

def sampleSoftRestHeight(tg, localX, localZ):
    """O(1) bilinear sample of unpressed top surface local Y on a horizontal soft target (zero GC)."""
    if not tg or tg.axis != 1:
        return -math.inf
    g = restGridOf(tg)
    u = clamp((localX - g.x0) * g.invDx, 0, REST_GRID_N - 1.0001)
    v = clamp((localZ - g.z0) * g.invDz, 0, REST_GRID_N - 1.0001)
    i = i32(u)
    j = i32(v)
    fu = u - i
    fv = v - j
    o = j * REST_GRID_N + i
    d = g.data
    return (d[o] + (d[o + 1] - d[o]) * fu) * (1 - fv) + (d[o + REST_GRID_N] + (d[o + REST_GRID_N + 1] - d[o
        + REST_GRID_N]) * fu) * fv

def sampleSoftSurfaceWorldY(thing, worldX, worldZ, opts=undefined):
    """Exact vertical ray-triangle sample of a soft piece's top surface world Y at `(worldX, worldZ)`.
    Set `pressed = true` (default) to measure the live deformed mesh, or `false` for the rest mesh.
    """
    pressed, target = fields(opts, pressed=True, target=None)
    if not thing or not get(thing, "isObject3D"):
        return -math.inf
    entry = discoverTargets(thing)
    if length(entry.targets) == 0:
        return -math.inf
    thing.updateWorldMatrix(True, True)

    bestY = -math.inf
    for ti in range(length(entry.targets)):
        tg = entry.targets[ti]
        if target and tg != target:
            continue
        if tg.axis != 1:
            continue
        me = tg.mesh.matrixWorld.elements
        _axisWorld.set(me[4], me[5], me[6]).normalize()
        if _axisWorld.y < 0.35:
            continue

        _invMat.copy(tg.mesh.matrixWorld).invert()
        _v0.set(worldX, 0, worldZ).applyMatrix4(_invMat)
        bb = tg.restBox
        if _v0.x < bb.min.x - 0.04 or _v0.x > bb.max.x + 0.04 or _v0.z < bb.min.z - 0.04 or _v0.z > bb.max.z + 0.04:
            continue

        st = meshStates.get(tg.mesh)
        geo = tg.mesh.geometry if pressed else st.restGeo if st else tg.mesh.geometry
        pos = st.restPos if not pressed and st and st.restGeo == st.pressedGeo else geo.attributes.position.array
        idx = geo.index.array if truthy(geo.index) else None
        nTri = math.floor(len(idx) / 3) if truthy(idx) else math.floor(length(pos) / 9)
        lx = _v0.x
        lz = _v0.z
        localTop = -math.inf
        for t in range(nTri):
            ia = (at(idx, 3 * t) if truthy(idx) else 3 * t) * 3
            ib = (at(idx, 3 * t + 1) if truthy(idx) else 3 * t + 1) * 3
            ic = (at(idx, 3 * t + 2) if truthy(idx) else 3 * t + 2) * 3
            y = triTopYAtXZ(pos[ia], pos[ia + 1], pos[ia + 2], pos[ib], pos[ib + 1], pos[ib + 2], pos[ic], pos[ic + 1],
                pos[ic + 2], lx, lz)
            if y > localTop:
                localTop = y
        if localTop > -math.inf:
            _v1.set(lx, localTop, lz).applyMatrix4(tg.mesh.matrixWorld)
            if _v1.y > bestY:
                bestY = _v1.y
    return bestY

# ── Reusable Soft Thing Factories (Closed Outward-Wound Manifolds) ───────────
def addEdgePiping(K, parent, mat, item, yAt, radius, name, rTube=0.005, zOffset=0, inset=0.004, crown=0, belly=0):
    w, h, d = take(item, 3)
    hw = w / 2 - inset
    hd = d / 2 - inset
    raw = filleted([[hw, yAt, hd + zOffset], [hw, yAt, -hd + zOffset], [-hw, yAt, -hd + zOffset], [-hw, yAt,
        hd + zOffset]], max(0.01, radius * 0.75), Obj(closed=True, steps=6))
    ring = evenly(raw, max(48, iround(2 * (w + d) / 0.035)), True)
    halfX = w / 2
    halfZ = d / 2
    for i in range(len(ring)):
        if crown > 0:
            fx = max(0, 1 - div(ring[i][0], halfX) ** 2)
            fz = max(0, 1 - div(ring[i][2] - zOffset, halfZ) ** 2)
            ring[i][1] += crown * math.sqrt(fx * fz)
        if belly > 0:
            ux = min(1, div(abs(ring[i][0]), halfX))
            uz = min(1, div(abs(ring[i][2] - zOffset), halfZ))
            ring[i][0] += sign(ring[i][0]) * belly * ux ** 6
            ring[i][2] += sign(ring[i][2] - zOffset) * belly * uz ** 6
    mesh = buildSweep(K, parent, mat, ring, Obj(r=rTube, segments=8, closed=True))
    mesh.name = name
    return mesh

def tagSoftSeat(K, g, name, opts):
    width, depth, height, sink, frontZ, material, legless = fields(opts, width=undefined, depth=undefined,
        height=undefined, sink=undefined, frontZ=undefined, material="upholstery", legless=False)
    if frontZ is undefined:
        frontZ = depth / 2
    sit = K.anchor(g, f"{text(name)}.seatAnchor", 0, height, 0)
    place = K.anchor(g, f"{text(name)}.place.0", 0, 0, 0)
    place.userData.info = Obj(ahead=frontZ, rail=None)
    placeSit = K.anchor(place, f"{text(place.name)}.seatAnchor", 0, height, 0)
    seatSpec = merge(Obj(node=sit, y=UP_VEC, z=FRONT_VEC, height=height, width=width, depth=depth, sitters=1,
        legless=legless, pitch=0, backPitch=0, backHeight=None, armHeight=None), Obj(sink=sink) if sink > 0 else Obj())
    tagFurniture(g, Obj(id=name, kind="chair", seatY=height, solids=[solidSpan("cushion", -width / 2, width / 2, 0,
        height, -depth / 2, depth / 2)]))
    tagAnchors(g, Obj(seat=seatSpec))
    tagAnchors(place, Obj(seat=merge(seatSpec, node=placeSit)))
    return expose(g, Obj(), Obj(seat=sit, places=[place]), Obj(seatY=height, seatWidth=width, seatDepth=depth,
        seatFrontZ=frontZ, sitZ=0, width=width, depth=depth, height=height, material=material, scale=1))

def createPillow(K, parent, opts=undefined):
    """Soft piped pillow (down by default) that yields naturally under a hand or head."""
    if opts is undefined:
        opts = Obj()
    width, depth, height, material, cover, recovery, markStays, swatch, pipingSwatch = fields(opts, width=0.52,
        depth=0.38, height=0.14, material="down", cover=None, recovery=None, markStays=None, swatch="parchment",
        pipingSwatch="ochre")
    name = uid("Pillow", opts.name)
    g = standAt(K.anchor(parent, name), opts)
    coverMat = at(K.m, swatch) or K.swatch(swatch, Obj(roughness=0.92))
    pipeMat = at(K.m, pipingSwatch) or K.swatch(pipingSwatch, Obj(roughness=0.88))

    padRadius = min(height * 0.45, 0.055)
    pad = buildCushion(K, g, coverMat, [0, 0, 0], [width, height, depth], Obj(radius=padRadius, crown=height * 0.18,
        belly=0.012, detail=2))
    pad.name = f"{text(name)}.pillow"
    pad.userData.nxSoft = merge(Obj(material=material, cover=cover, thickness=height),
        Obj(recovery=recovery) if not nil(recovery) else Obj(), Obj(markStays=markStays) if not nil(markStays)
        else Obj())
    g.userData.softness = material
    addEdgePiping(K, g, pipeMat, [width, height, depth], height * 0.5, padRadius * 0.95, f"{text(name)}.piping", 0.0055,
        0, -0.001, 0, 0.012)

    return expose(g, Obj(), Obj(), Obj(width=width, depth=depth, height=height, material=material))

def createFloorCushion(K, parent, opts=undefined):
    """Piped floor cushion with seat anchor and configurable fill & cover material."""
    if opts is undefined:
        opts = Obj()
    width, depth, height, material, cover, recovery, markStays, swatch, pipingSwatch = fields(opts, width=0.68,
        depth=0.68, height=0.12, material="upholstery", cover="wool", recovery=None, markStays=None,
        swatch="bookOxblood", pipingSwatch="ochre")
    name = uid("FloorCushion", opts.name)
    g = standAt(K.anchor(parent, name), opts)
    coverMat = at(K.m, swatch) or K.swatch(swatch, Obj(roughness=0.9))
    pipeMat = at(K.m, pipingSwatch) or K.swatch(pipingSwatch, Obj(roughness=0.86))

    pad = buildCushion(K, g, coverMat, [0, 0, 0], [width, height, depth], Obj(radius=min(height * 0.34, 0.036),
        crown=height * 0.12, belly=0.008, detail=2))
    pad.name = f"{text(name)}.cushion"
    pad.userData.nxSoft = merge(Obj(material=material, cover=cover, thickness=height),
        Obj(recovery=recovery) if not nil(recovery) else Obj(), Obj(markStays=markStays) if not nil(markStays)
        else Obj())
    g.userData.softness = material
    addEdgePiping(K, g, pipeMat, [width, height, depth], height - 0.008, 0.032, f"{text(name)}.piping", 0.005)

    sink = seatSinkOf(Obj(material=material, thickness=height))
    return tagSoftSeat(K, g, name, Obj(width=width, depth=depth, height=height, sink=sink, material=material,
        legless=True))

def createPouf(K, parent, opts=undefined):
    """Round upholstered pouf with piped top rim and seat anchor."""
    if opts is undefined:
        opts = Obj()
    radius, height, material, cover, recovery, markStays, swatch, pipingSwatch = fields(opts, radius=0.28, height=0.38,
        material="upholstery", cover="wool", recovery=None, markStays=None, swatch="bookOlive", pipingSwatch="ochre")
    name = uid("Pouf", opts.name)
    g = standAt(K.anchor(parent, name), opts)
    coverMat = at(K.m, swatch) or K.swatch(swatch, Obj(roughness=0.9))
    pipeMat = at(K.m, pipingSwatch) or K.swatch(pipingSwatch, Obj(roughness=0.86))

    def fn(u, v):
        a = v * 2 * PI
        # Smooth drum profile: flat base, gentle barrel swell, crowned top.
        y = r = undefined
        if u < 0.08:
            k = u / 0.08
            y = 0
            r = radius * (0.04 + 0.88 * k)
        elif u <= 0.84:
            k = (u - 0.08) / 0.76
            y = height * (0.02 + 0.92 * k)
            r = radius * (0.92 + 0.10 * math.sin(PI * k))
        else:
            k = (u - 0.84) / 0.16
            y = height * (0.94 + 0.06 * math.sin(PI * k / 2))
            r = radius * 0.92 * math.cos(PI * k / 2)
        return [r * math.cos(a), y, r * math.sin(a)]
    body = buildLoft(K, g, coverMat, fn, Obj(nu=26, nv=36))
    body.name = f"{text(name)}.pouf"
    body.userData.nxSoft = merge(Obj(material=material, cover=cover, thickness=height * 0.55),
        Obj(recovery=recovery) if not nil(recovery) else Obj(), Obj(markStays=markStays) if not nil(markStays)
        else Obj())
    g.userData.softness = material

    def fn_2(_, i):
        a = i / 36 * 2 * PI
        return [radius * 0.92 * math.cos(a), height * 0.94, radius * 0.92 * math.sin(a)]
    rim = [fn_2(undefined, i) for i in range(36)]
    pipe = buildSweep(K, g, pipeMat, rim, Obj(r=0.005, segments=8, closed=True))
    pipe.name = f"{text(name)}.piping"

    sink = seatSinkOf(Obj(material=material, thickness=height * 0.55))
    return tagSoftSeat(K, g, name, Obj(width=radius * 2, depth=radius * 2, height=height, sink=sink, frontZ=radius,
        material=material))

def createBeanBag(K, parent, opts=undefined):
    """Soft pear-shaped bean bag filled with compressible beads (`upholstery` softness, generous travel)."""
    if opts is undefined:
        opts = Obj()
    radius, height, material, cover, recovery, markStays, swatch = fields(opts, radius=0.42, height=0.48,
        material="down", cover="wool", recovery=2.0, markStays=None, swatch="umber")
    name = uid("BeanBag", opts.name)
    g = standAt(K.anchor(parent, name), opts)
    coverMat = at(K.m, swatch) or K.swatch(swatch, Obj(roughness=0.92))

    def fn(u, v):
        a = v * 2 * PI
        y = r = undefined
        if u < 0.08:
            y = 0
            r = radius * (0.04 + 0.86 * (u / 0.08))
        elif u <= 0.82:
            k = (u - 0.08) / 0.74
            y = height * (0.02 + 0.86 * k)
            r = radius * (0.90 + 0.14 * math.sin(PI * power(k, 0.75)) - 0.18 * k * k)
        else:
            k = (u - 0.82) / 0.18
            y = height * (0.88 + 0.12 * math.sin(PI * k / 2))
            r = radius * 0.72 * math.cos(PI * k / 2)
        slump = 1 + 0.04 * math.cos(3 * a) * math.sin(PI * u)
        return [r * slump * math.cos(a), y, r * slump * math.sin(a)]
    sack = buildLoft(K, g, coverMat, fn, Obj(nu=28, nv=40))
    sack.name = f"{text(name)}.beanbag"
    sack.userData.nxSoft = merge(Obj(material=material, cover=cover, thickness=height * 0.60, recovery=recovery),
        Obj(markStays=markStays) if not nil(markStays) else Obj())
    g.userData.softness = material

    sink = seatSinkOf(Obj(material=material, thickness=height * 0.60))
    return tagSoftSeat(K, g, name, Obj(width=radius * 1.8, depth=radius * 1.8, height=height * 0.96, sink=sink,
        frontZ=radius * 0.9, material=material))

def createFeatherBed(K, parent, opts=undefined):
    """Timber-framed feather bed with a plush goose-down mattress (`material: 'down'`), piped seam,
    and optional down pillow; tagged with a seat anchor so a figure sits directly on the bed edge.
    """
    if opts is undefined:
        opts = Obj()
    width, depth, height, mattressHeight, material, cover, recovery, markStays, wood, swatch, pipingSwatch, withPillow = fields(opts,
        width=1.48, depth=0.88, height=0.54, mattressHeight=0.16, material="down", cover=None, recovery=1.5,
        markStays=None, wood="walnut", swatch="parchment", pipingSwatch="ochre", withPillow=True)
    name = uid("FeatherBed", opts.name)
    g = standAt(K.anchor(parent, name), opts)
    woodMat = at(K.m, wood) or K.m.walnut
    coverMat = at(K.m, swatch) or K.swatch(swatch, Obj(roughness=0.94))
    pipeMat = at(K.m, pipingSwatch) or K.swatch(pipingSwatch, Obj(roughness=0.88))

    deckTop = height - mattressHeight
    legH = max(0.14, deckTop - 0.06)
    hw = width / 2
    hd = depth / 2

    # Rigid timber bedstead: four turned/rounded legs, perimeter rails, slatted deck, low headboard.
    for sx in [-1, 1]:
        for sz in [-1, 1]:
            K.cylOn(g, woodMat, sx * (hw - 0.04), 0, sz * (hd - 0.04), 0.026, deckTop, 14,
                0.032).name = f"{text(name)}.leg"
    for sz in [-1, 1]:
        K.roundedBox(g, woodMat, 0, legH + 0.03, sz * (hd - 0.025), width, 0.065, 0.04,
            Obj(radius=0.008)).name = f"{text(name)}.rail"
    for sx in [-1, 1]:
        K.roundedBox(g, woodMat, sx * (hw - 0.025), legH + 0.03, 0, 0.04, 0.065, depth - 0.06,
            Obj(radius=0.008)).name = f"{text(name)}.rail"
    K.roundedBox(g, woodMat, 0, deckTop - 0.012, 0, width - 0.05, 0.024, depth - 0.05,
        Obj(radius=0.004)).name = f"{text(name)}.deck"
    # Low panelled timber headboard behind the bed (-Z).
    K.roundedBox(g, woodMat, 0, deckTop + 0.24, -hd + 0.02, width, 0.48, 0.036,
        Obj(radius=0.01)).name = f"{text(name)}.frame"

    # Plush goose-down feather mattress resting on `deckTop`.
    mw = width - 0.06
    md = depth - 0.08
    crown = 0.018
    mattress = buildCushion(K, g, coverMat, [0, deckTop, 0.015], [mw, mattressHeight, md], Obj(radius=0.045,
        crown=crown, belly=0.014, detail=2))
    mattress.name = f"{text(name)}.mattress"
    mattress.userData.nxSoft = merge(Obj(material=material, cover=cover, thickness=mattressHeight, recovery=recovery),
        Obj(markStays=markStays) if not nil(markStays) else Obj())
    g.userData.softness = material

    addEdgePiping(K, g, pipeMat, [mw, mattressHeight, md], deckTop + mattressHeight + 0.001, 0.04,
        f"{text(name)}.piping", 0.006, 0.015, 0.022, crown)

    if withPillow:
        createPillow(K, g, Obj(name=f"{text(name)}.headPillow", x=-width * 0.26, y=height - 0.005, z=-hd + 0.22,
            width=0.50, depth=0.34, height=0.13, material="down", swatch=swatch, pipingSwatch=pipingSwatch))

    seatZ = 0.12
    fzAtSeat = max(0, 1 - div(seatZ - 0.015, md / 2) ** 2)
    topY = height + crown * math.sqrt(fzAtSeat)
    sink = seatSinkOf(Obj(material=material, thickness=mattressHeight))
    sit = K.anchor(g, f"{text(name)}.seatAnchor", 0, topY, seatZ)
    place = K.anchor(g, f"{text(name)}.place.0", 0, 0, seatZ)
    place.userData.info = Obj(ahead=hd - seatZ, rail=None)
    placeSit = K.anchor(place, f"{text(place.name)}.seatAnchor", 0, topY, 0)
    seatSpec = Obj(node=sit, y=UP_VEC, z=FRONT_VEC, height=topY, width=mw, depth=md, sitters=1, legless=False, pitch=0,
        backPitch=0, backHeight=None, armHeight=None, sink=sink)
    tagFurniture(g, Obj(id=name, kind="chair", seatY=topY, solids=[solidSpan("base", -hw, hw, 0, deckTop, -hd, hd),
        solidSpan("mattress", -mw / 2, mw / 2, deckTop, topY, -md / 2 + 0.015, md / 2 + 0.015)]))
    tagAnchors(g, Obj(seat=seatSpec))
    tagAnchors(place, Obj(seat=merge(seatSpec, node=placeSit)))
    return expose(g, Obj(), Obj(seat=sit, places=[place]), Obj(seatY=topY, seatWidth=mw, seatDepth=md, seatFrontZ=hd,
        sitZ=0.12, width=width, depth=depth, height=topY, material=material, scale=1))

