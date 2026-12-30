# SPDX-License-Identifier: MIT
# Translated from src/characters/drinking.js. Do not edit.
"""NEngine Characters — Anatomically-Grounded Drinking, Pouring & Spill Choreography

Provides:
- Closed-manifold, zero-wall-clipping procedural fluid visual helpers:
  `createFluidVesselVisual`, `createPourStreamMesh`, `createSpillPuddleMesh`
  (strictly watertight outward-wound meshes, never scale = 0, pass `auditManifolds`
  and `auditTransforms` even at `fill = 0` or inactive states)
- Side-effect-free `pose*` evaluators returning `{ pose, props, fluidState, contacts }`
  (never mutating `basePose`) paired with scene-writing `apply*` wrappers:
  `poseDrinkSequence` / `applyDrinkSequence`
  `posePourDrink` / `applyPourDrink`
  `poseSpillReaction` / `applySpillReaction`
- `DRINK_CATALOG` unified descriptor catalog
"""
import math
from ..js import (Float32Array, Float64Array, Map, Obj, RangeError, assign, at, default, div, every, fields,
    freeze_data, from_entries, get, has_own, includes, iround, is_finite, is_number, is_object, join, keys, length,
    merge, nil, put, rem, slice_of, text, truthy, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, glide, pi, tau)
from ..kinematics.fluid_dynamics import (FLUID_PRESETS, BEVERAGE_PRESETS, VESSEL_PROFILES, vesselInnerRadiusAt,
    vesselHeightForFill, evalFluidSlosh, evalPourStream, evalSpillPuddle)
from ..kinematics.beverage_flow import pourFraction, pourSlope, pourSlopeBound
from ..kinematics.index import evalCurvedReach, evalSettleMotion
from .figures import HAND_PRESETS, blendHandShape, reachHandShape, clonePose
from .hand_grasp import VESSEL_HOLDS
from .vessel_grips import resolveDrinkHoldFit, resolveSaucerCradleFit, VESSEL_ERGONOMICS
from .body_outline import armDepth, bodyOutlineOf
from .arm_posture import ARM_POSTURE_LIMITS, readArmPosture
from .prop_choreography import armAngles
from .motions import evalCosCruise, rootPoint, setPoseGrip, setStageTransform
from .lip_contact import evalHeadStageFrame, skullEllipsoidClearance, pivotRimAtLip
from ..library.common import uid
from ..library.vessels.beverages import beerHead, FLUID_APPEARANCE
from ..library.vessels.liquid import levelLiquid
from ..library.vessels.service_liquid import createProfileLiquid
from .tea_liquid import clearTea
from .sip_plan import DRINK_DURATION, drinkProfile, sipPlan

# Supported realistic drinking-vessel holds selectable via `opts.hold` on `poseDrinkSequence`.
DRINK_HOLDS = VESSEL_HOLDS

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)
_xAxis = V(1, 0, 0)
_yAxis = V(0, 1, 0)
_zAxis = V(0, 0, 1)

DRINK_FLUIDS = merge(FLUID_PRESETS, BEVERAGE_PRESETS)

# Default reach time for the drinking action.
DRINK_SECONDS = 6.2

def resolveFluidName(fluid):
    if isinstance(fluid, str) and has_own(DRINK_FLUIDS, fluid):
        return fluid
    return "water"

def resolveVesselName(preset):
    if isinstance(preset, str) and at(VESSEL_PROFILES, preset):
        return preset
    return "tumbler"

def resolveProfile(preset):
    if preset and is_object(preset) and is_finite(preset.rBottom):
        return preset
    key = resolveVesselName(preset)
    return VESSEL_PROFILES[key]

# A service piece carries its own interior and starting amount. Never
# read the previous frame's fill when replaying or scrubbing an action.
def vesselOptions(opts):
    api = get(get(opts.vessel, "userData"), "api")
    if not get(api, "fluidVisual"):
        return opts
    return merge(opts, preset=api.preset if nil(got := opts.vesselPreset if nil(opts.preset) else opts.preset) else got,
        fluidVisual=api.fluidVisual if nil(opts.fluidVisual) else opts.fluidVisual)

def pourOptions(opts):
    src = get(get(opts.sourceVessel, "userData"), "api")
    dst = get(get(opts.targetVessel, "userData"), "api")
    if not get(src, "fluidVisual") and not get(dst, "fluidVisual"):
        return opts
    return merge(opts, sourcePreset=get(src, "preset") if nil(opts.sourcePreset) else opts.sourcePreset,
        targetPreset=get(dst, "preset") if nil(opts.targetPreset) else opts.targetPreset, sourceFluidVisual=get(src,
        "fluidVisual") if nil(opts.sourceFluidVisual) else opts.sourceFluidVisual, targetFluidVisual=get(dst,
        "fluidVisual") if nil(opts.targetFluidVisual) else opts.targetFluidVisual)

def resolveHandIndex(hand):
    if hand == 1 or hand == "left" or hand == "L":
        return 1
    return 0

def defaultFluidMaterial(K, fluidKey=undefined):
    if fluidKey is undefined:
        fluidKey = "water"
    look = at(FLUID_APPEARANCE, resolveFluidName(fluidKey)) or FLUID_APPEARANCE.water
    if K and callable(get(K, "mat")):
        return K.mat(look.color, look.roughness, look.metalness, Obj(transparent=look.transparent, opacity=look.opacity,
            depthWrite=not look.transparent))
    return T.MeshStandardMaterial(Obj(color=look.color, roughness=look.roughness, metalness=look.metalness,
        transparent=look.transparent, opacity=look.opacity, depthWrite=not look.transparent))

def markFluidDynamicMesh(mesh):
    mesh.userData.nxSolid = True
    mesh.userData.nxNoBake = True
    mesh.userData.nxDynamic = True
    mesh.userData.nxDynamicGeometry = True
    mesh.userData.nxDynamicVertices = True
    mesh.userData.nxNoCollide = True
    mesh.frustumCulled = False
    return mesh

# ============================================================================
# 1. CLOSED-MANIFOLD ZERO-WALL-CLIPPING PROCEDURAL FLUID VISUAL HELPERS
# ============================================================================
def createFluidVesselVisual(K, parent, opts=undefined, *_):
    """Creates a fixed-topology watertight frustum fluid volume inside a vessel.

    Updating via `setState({ fill, tiltX, tiltZ })` computes the exact analytical
    intersection of the tilted free surface plane with the linear inner vessel wall
    generator, strictly clamped inside `rInnerAt(y) - 0.0005` and `[yMin, yMax]`.

    By linearity of `rInnerAt(y)` and convexity of horizontal cross-sections, every
    vertex and triangle interior stays strictly inside the inner wall (0.000 mm clipping
    up to 66+ deg tilt). Never sets `scale = 0`; when `fill <= 0`, hides mesh while
    keeping non-degenerate outward-wound geometry so `auditManifolds` & `auditTransforms`
    pass 100%.
    """
    if opts is undefined:
        opts = Obj()
    preset, fill, fluid, material, segments, name = fields(opts, preset="tumbler", fill=0.65, fluid="water",
        material=None, segments=24, name=None)

    profile = resolveProfile(default(opts.profile, preset))
    if not is_number(fill) or not is_finite(fill):
        raise RangeError(f"createFluidVesselVisual: fill must be finite (got {text(fill)})")
    if not is_number(segments) or not is_finite(segments) or segments < 3:
        raise RangeError(f"createFluidVesselVisual: segments must be a finite number >= 3 (got {text(segments)})")
    if (undefined if nil(profile.inner) else length(profile.inner)) > 2:
        return createProfileLiquid(K, parent, merge(opts, profile=profile))
    segs = max(12, iround(segments))
    mat = material or defaultFluidMaterial(K, fluid)
    groupName = uid("FluidVisual", name)
    group = K.anchor(parent, groupName) if K and callable(get(K, "anchor")) else T.Group()
    if not group.parent and parent:
        parent.add(group)
    group.name = groupName
    group.userData.nxDynamic = True
    group.userData.nxNoBake = True
    group.userData.nxNoCollide = True

    # Fixed-topology watertight frustum:
    # vertex 0: bottom center
    # vertices 1 .. segs: bottom ring
    # vertices segs+1 .. 2*segs: top ring
    # vertex 2*segs+1: top center
    vertCount = 2 * segs + 2
    positions = Float32Array(vertCount * 3)
    uvs = Float32Array(vertCount * 2)
    indices = []

    botCenter = 0
    botStart = 1
    topStart = 1 + segs
    topCenter = 1 + 2 * segs

    # Outward winding in right-handed Y-up for P(th) = (r cos th, y, r sin th):
    # Bottom cap (-Y outward): (botCenter, bot[j], bot[j+1])
    # Side quad (+radial outward): (bot[j], top[j], bot[j+1]) & (bot[j+1], top[j], top[j+1])
    # Top cap (+Y outward): (topCenter, top[j+1], top[j])
    for j in range(segs):
        jn = (j + 1) % segs
        b0 = botStart + j
        b1 = botStart + jn
        t0 = topStart + j
        t1 = topStart + jn
        indices.extend([botCenter, b0, b1])
        indices.extend([b0, t0, b1])
        indices.extend([b1, t0, t1])
        indices.extend([topCenter, t1, t0])

    # Static radial UVs
    uvs[botCenter * 2] = 0.5
    uvs[botCenter * 2 + 1] = 0.5
    uvs[topCenter * 2] = 0.5
    uvs[topCenter * 2 + 1] = 0.5
    for j in range(segs):
        th = div(j, segs) * tau
        u = 0.5 + 0.5 * math.cos(th)
        v = 0.5 + 0.5 * math.sin(th)
        uvs[(botStart + j) * 2] = u
        uvs[(botStart + j) * 2 + 1] = v
        uvs[(topStart + j) * 2] = u
        uvs[(topStart + j) * 2 + 1] = v

    geo = T.BufferGeometry()
    posAttr = T.Float32BufferAttribute(positions, 3)
    geo.setAttribute("position", posAttr)
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)

    mesh = T.Mesh(geo, mat)
    mesh.name = f"{text(groupName)}.mesh"
    markFluidDynamicMesh(mesh)
    group.add(mesh)

    src = drinkProfile(profile)
    capacityMl, slices, brim, limit = src.capacityMl, src.slices, src.brim, src.limit
    yFloor = profile.yMin + 0.0001
    yCeil = profile.yMax - 0.0001
    slopeK = div(profile.rTop - profile.rBottom, profile.yMax - profile.yMin)
    def safeRadiusAt(y, *_):
        return max(1e-5, vesselInnerRadiusAt(profile, y) - 0.00055)
    radius = safeRadiusAt(yFloor)
    tea = clearTea(mesh, Obj(wall=safeRadiusAt, floor=yFloor, high=yCeil, glow=opts.glow,
        strength=opts.strength)) if not material and fluid == "tea" else None
    foam = beerHead(mesh, fluid, yFloor, safeRadiusAt)
    normal = V()
    level = Obj()
    state = Obj(fill=0, tiltX=0, tiltZ=0, visible=False, capacityMl=capacityMl, fluid=fluid)

    def setState(next_=undefined, *_):
        if next_ is undefined:
            next_ = Obj()
        tiltX, tiltZ, time = fields(next_, tiltX=0, tiltZ=0, time=0)
        amount = (state.fill if nil(next_.fill) else next_.fill) if nil(next_.volumeMl) else div(next_.volumeMl,
            capacityMl)
        if not every([amount, tiltX, tiltZ, time], is_finite):
            raise RangeError("Fluid visual state requires finite fill, tiltX, tiltZ and time")
        shown = clamp(amount)
        mesh.visible = shown > 0
        # Keep an empty vessel's hidden geometry closed and non-degenerate.
        fraction = shown or 0.04
        sx = math.tan(clamp(tiltZ, -limit, limit))
        sz = -math.tan(clamp(tiltX, -limit, limit))
        angle = min(brim(fraction), math.atan(math.hypot(sx, sz))) if shown else 0
        slope = math.tan(angle)
        direction = math.atan2(sz, sx)
        levelLiquid(slices, fraction, angle, level, limit)
        h = clamp(level.height, yFloor - radius * slope + 0.00005, yCeil)
        normal.set(-slope * math.cos(direction), 1, -slope * math.sin(direction)).normalize()

        # When the high side runs dry the floor circle becomes a segment. Both
        # rings end on the same chord, with a thin closing face along that edge.
        arc = math.acos(clamp(div(yFloor - h, radius * slope), -1, 1)) if slope > 1e-9 else pi
        halfArc = min(pi * (1 - 1 / segs), arc)
        x0 = 0
        z0 = 0
        x1 = 0
        y1 = 0
        z1 = 0
        for j in range(segs):
            a = halfArc * (div(2 * j, segs - 1) - 1)
            c = math.cos(a + direction)
            s = math.sin(a + direction)
            m = math.cos(a) * slope
            rise = (h - yFloor + radius * m) / max(1e-9, 1 - slopeK * m)
            y = clamp(yFloor + rise, yFloor + 0.000025, yCeil)
            r = safeRadiusAt(y)
            posAttr.setXYZ(botStart + j, radius * c, yFloor, radius * s)
            posAttr.setXYZ(topStart + j, r * c, y, r * s)
            x0 += radius * c
            z0 += radius * s
            x1 += r * c
            y1 += y
            z1 += r * s
        posAttr.setXYZ(botCenter, x0 / segs, yFloor, z0 / segs)
        posAttr.setXYZ(topCenter, x1 / segs, y1 / segs, z1 / segs)
        posAttr.needsUpdate = True
        geo.computeVertexNormals()
        geo.computeBoundingSphere()
        undefined if nil(tea) else tea.setSurface(h, normal)
        if foam:
            state.headDepth = foam(h, normal, time, shown)
        assign(state, Obj(fill=shown, volumeMl=shown * capacityMl, tiltX=tiltX, tiltZ=tiltZ, visible=mesh.visible,
            level=h, surfaceTilt=angle, time=time))
        return state

    setState(Obj(fill=fill, volumeMl=opts.volumeMl))

    def getState(*_):
        return merge(state)
    group.userData.api = Obj(setState=setState, getState=getState)
    group.userData.mesh = mesh
    group.userData.profile = profile
    group.setState = setState
    group.getState = getState
    group.mesh = mesh
    group.profile = profile
    group.fluid = fluid
    group.initialVolumeMl = state.volumeMl
    return group

# Ephemeral scratch vectors for zero-GC pour stream tubular framing
_psTan = V()
_psPrevTan = V()
_psN = V()
_psB = V()
_psAxis = V()
_psRotQ = T.Quaternion()

def createPourStreamMesh(K, parent, opts=undefined, *_):
    """Watertight capped tubular mesh updating in-place from `evalPourStream` samples.
    Never sets `scale = 0`; toggles `mesh.visible = false` while keeping valid closed
    outward-wound manifold geometry when inactive.
    """
    if opts is undefined:
        opts = Obj()
    samples, radialSegments, fluid, material, name = fields(opts, samples=16, radialSegments=12, fluid="water",
        material=None, name=None)

    S = max(2, iround(samples))
    M = max(6, iround(radialSegments))
    mat = material or defaultFluidMaterial(K, fluid)
    groupName = uid("PourStream", name)
    group = K.anchor(parent, groupName) if K and callable(get(K, "anchor")) else T.Group()
    if not group.parent and parent:
        parent.add(group)
    group.name = groupName
    group.userData.nxDynamic = True
    group.userData.nxNoBake = True
    group.userData.nxNoCollide = True

    # Vertex layout:
    # 0: start cap center
    # 1 .. S*M: S rings of M vertices
    # 1 + S*M: end cap center
    vertCount = 2 + S * M
    positions = Float32Array(vertCount * 3)
    uvs = Float32Array(vertCount * 2)
    indices = []

    startCenter = 0
    ringBase = 1
    endCenter = 1 + S * M

    # Outward winding for right-handed frame (N, B, T) where N x B = T:
    # Start cap (-T outward): (startCenter, ring[0, j+1], ring[0, j])
    # Side quads (+radial outward): (ring[i, j], ring[i, j+1], ring[i+1, j+1]) & (ring[i, j], ring[i+1, j+1], ring[i+1, j])
    # End cap (+T outward): (endCenter, ring[S-1, j], ring[S-1, j+1])
    for j in range(M):
        jn = (j + 1) % M
        indices.extend([startCenter, ringBase + jn, ringBase + j])
    for i in range(S - 1):
        r0 = ringBase + i * M
        r1 = ringBase + (i + 1) * M
        for j in range(M):
            jn = (j + 1) % M
            indices.extend([r0 + j, r0 + jn, r1 + jn])
            indices.extend([r0 + j, r1 + jn, r1 + j])
    lastRing = ringBase + (S - 1) * M
    for j in range(M):
        jn = (j + 1) % M
        indices.extend([endCenter, lastRing + j, lastRing + jn])

    for i in range(S):
        v = div(i, S - 1)
        for j in range(M):
            idx = ringBase + i * M + j
            uvs[idx * 2] = j / M
            uvs[idx * 2 + 1] = v
    uvs[startCenter * 2] = 0.5
    uvs[startCenter * 2 + 1] = 0
    uvs[endCenter * 2] = 0.5
    uvs[endCenter * 2 + 1] = 1

    cosTable = Float64Array(M)
    sinTable = Float64Array(M)
    for j in range(M):
        th = div(j, M) * tau
        cosTable[j] = math.cos(th)
        sinTable[j] = math.sin(th)

    geo = T.BufferGeometry()
    posAttr = T.Float32BufferAttribute(positions, 3)
    geo.setAttribute("position", posAttr)
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)

    mesh = T.Mesh(geo, mat)
    mesh.name = f"{text(groupName)}.mesh"
    markFluidDynamicMesh(mesh)
    group.add(mesh)

    def writeInactivePlaceholder():
        arr = posAttr.array
        r = 0.0022
        len_ = 0.012
        arr[startCenter * 3] = 0
        arr[startCenter * 3 + 1] = len_
        arr[startCenter * 3 + 2] = 0
        for i in range(S):
            y = len_ * (1 - div(i, S - 1))
            for j in range(M):
                # T = (0, -1, 0), N = (1, 0, 0), B = T x N? Wait: N x B = T => (1,0,0) x (0,0,-1) = (0,1,0); need N x B = (0,-1,0) => N=(1,0,0), B=(0,0,1)!
                k = (ringBase + i * M + j) * 3
                arr[k] = r * cosTable[j]
                arr[k + 1] = y
                arr[k + 2] = r * sinTable[j]
        arr[endCenter * 3] = 0
        arr[endCenter * 3 + 1] = 0
        arr[endCenter * 3 + 2] = 0
        posAttr.needsUpdate = True
        geo.computeVertexNormals()
        geo.computeBoundingSphere()

    def setState(pourState, *_):
        if not pourState or not truthy(pourState.active) or not truthy(pourState.points) or length(pourState.points) < 2:
            mesh.visible = False
            writeInactivePlaceholder()
            return

        pts = pourState.points
        rads = pourState.radii
        pCount = len(pts)
        arr = posAttr.array

        # Check total arc length to prevent degenerate tube if endpoints coincide
        pFirst = pts[0]
        pLast = at(pts, pCount - 1)
        chord = math.hypot(pLast[0] - pFirst[0], pLast[1] - pFirst[1], pLast[2] - pFirst[2])
        if chord < 1e-4:
            mesh.visible = False
            writeInactivePlaceholder()
            return

        mesh.visible = True

        def samplePoint(idx, outArr):
            f = div(idx, S - 1) * (pCount - 1)
            i0 = min(pCount - 2, math.floor(f))
            frac = f - i0
            a = pts[i0]
            b = pts[i0 + 1]
            outArr[0] = a[0] + (b[0] - a[0]) * frac
            outArr[1] = a[1] + (b[1] - a[1]) * frac
            outArr[2] = a[2] + (b[2] - a[2]) * frac
            r0 = at(rads, i0) if truthy(rads) else 0.004
            r1 = at(rads, i0 + 1) if truthy(rads) else 0.004
            return max(0.0014, r0 + (r1 - r0) * frac)

        pCur = [0, 0, 0]
        pNext = [0, 0, 0]
        pPrev = [0, 0, 0]

        for i in range(S):
            r = samplePoint(i, pCur)
            if i == 0:
                samplePoint(1, pNext)
                _psTan.set(pNext[0] - pCur[0], pNext[1] - pCur[1], pNext[2] - pCur[2])
            elif i == S - 1:
                samplePoint(S - 2, pPrev)
                _psTan.set(pCur[0] - pPrev[0], pCur[1] - pPrev[1], pCur[2] - pPrev[2])
            else:
                samplePoint(i - 1, pPrev)
                samplePoint(i + 1, pNext)
                _psTan.set(pNext[0] - pPrev[0], pNext[1] - pPrev[1], pNext[2] - pPrev[2])
            if _psTan.lengthSq() < 1e-12:
                _psTan.set(0, -1, 0)
            else:
                _psTan.normalize()

            if i == 0:
                # Initialize orthonormal frame (N, B, T) with N x B = T
                ref = _xAxis if abs(_psTan.x) < 0.85 else _zAxis
                _psB.crossVectors(_psTan, ref).normalize()
                _psN.crossVectors(_psB, _psTan).normalize()
            else:
                # Parallel transport frame from previous tangent to current tangent (twist-free)
                dot = clamp(_psPrevTan.dot(_psTan), -1, 1)
                if dot < 0.999999:
                    _psAxis.crossVectors(_psPrevTan, _psTan)
                    if _psAxis.lengthSq() > 1e-12:
                        _psAxis.normalize()
                        _psRotQ.setFromAxisAngle(_psAxis, math.acos(dot))
                        _psN.applyQuaternion(_psRotQ)
                # Re-orthonormalize strictly: N perp T, B = T x N => N x B = T
                _psN.addScaledVector(_psTan, -_psN.dot(_psTan)).normalize()
                _psB.crossVectors(_psTan, _psN).normalize()
            _psPrevTan.copy(_psTan)

            if i == 0:
                arr[startCenter * 3] = pCur[0]
                arr[startCenter * 3 + 1] = pCur[1]
                arr[startCenter * 3 + 2] = pCur[2]
            if i == S - 1:
                arr[endCenter * 3] = pCur[0]
                arr[endCenter * 3 + 1] = pCur[1]
                arr[endCenter * 3 + 2] = pCur[2]

            for j in range(M):
                cj = cosTable[j] * r
                sj = sinTable[j] * r
                k = (ringBase + i * M + j) * 3
                arr[k] = pCur[0] + _psN.x * cj + _psB.x * sj
                arr[k + 1] = pCur[1] + _psN.y * cj + _psB.y * sj
                arr[k + 2] = pCur[2] + _psN.z * cj + _psB.z * sj

        posAttr.needsUpdate = True
        geo.computeVertexNormals()
        geo.computeBoundingSphere()

    writeInactivePlaceholder()
    mesh.visible = False

    group.userData.api = Obj(setState=setState)
    group.userData.mesh = mesh
    group.setState = setState
    group.mesh = mesh
    return group

def createSpillPuddleMesh(K=undefined, parent=undefined, opts=undefined, *_):
    """Watertight thin extruded/beveled lobed spill puddle disk + fixed closed droplet pool.
    Updates in-place from `evalSpillPuddle`, strictly keeping `min.y >= surfaceY - 1e-4`
    (in fact `>= surfaceY`) and never setting `scale = 0`.
    """
    if opts is undefined:
        opts = Obj()
    lobeSamples, dropletCount, fluid, material, surfaceY, name = fields(opts, lobeSamples=72, dropletCount=12,
        fluid="water", material=None, surfaceY=0, name=None)

    N = max(12, iround(lobeSamples))
    D = max(0, iround(dropletCount))
    mat = material or defaultFluidMaterial(K, fluid)
    groupName = uid("SpillPuddle", name)
    group = K.anchor(parent, groupName) if K and callable(get(K, "anchor")) else T.Group()
    if not group.parent and parent:
        parent.add(group)
    group.name = groupName
    group.userData.nxDynamic = True
    group.userData.nxNoBake = True
    group.userData.nxNoCollide = True

    # Watertight lobed disk (2N + 2 vertices, same outward-wound topology as fluid frustum)
    vertCount = 2 * N + 2
    positions = Float32Array(vertCount * 3)
    uvs = Float32Array(vertCount * 2)
    indices = []

    botCenter = 0
    botStart = 1
    topStart = 1 + N
    topCenter = 1 + 2 * N

    for j in range(N):
        jn = (j + 1) % N
        b0 = botStart + j
        b1 = botStart + jn
        t0 = topStart + j
        t1 = topStart + jn
        indices.extend([botCenter, b0, b1])
        indices.extend([b0, t0, b1])
        indices.extend([b1, t0, t1])
        indices.extend([topCenter, t1, t0])

    cosTable = Float64Array(N)
    sinTable = Float64Array(N)
    uvs[botCenter * 2] = 0.5
    uvs[botCenter * 2 + 1] = 0.5
    uvs[topCenter * 2] = 0.5
    uvs[topCenter * 2 + 1] = 0.5
    for j in range(N):
        th = div(j, N) * tau
        cosTable[j] = math.cos(th)
        sinTable[j] = math.sin(th)
        u = 0.5 + 0.5 * cosTable[j]
        v = 0.5 + 0.5 * sinTable[j]
        uvs[(botStart + j) * 2] = u
        uvs[(botStart + j) * 2 + 1] = v
        uvs[(topStart + j) * 2] = u
        uvs[(topStart + j) * 2 + 1] = v

    geo = T.BufferGeometry()
    posAttr = T.Float32BufferAttribute(positions, 3)
    geo.setAttribute("position", posAttr)
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)

    puddleMesh = T.Mesh(geo, mat)
    puddleMesh.name = f"{text(groupName)}.disk"
    markFluidDynamicMesh(puddleMesh)
    group.add(puddleMesh)

    # Fixed pool of watertight closed droplet meshes (IcosahedronGeometry = exact closed 2-manifold)
    droplets = []
    dropGeo = T.IcosahedronGeometry(1, 1)
    for i in range(D):
        dm = T.Mesh(dropGeo, mat)
        dm.name = f"{text(groupName)}.drop.{i}"
        markFluidDynamicMesh(dm)
        dm.scale.setScalar(0.0025)
        dm.position.set(0, surfaceY + 0.0025, 0)
        dm.visible = False
        group.add(dm)
        droplets.append(dm)

    def writeDisk(cx, yBase, cz, radiiSrc, thickness):
        arr = posAttr.array
        hCenter = max(0.0018, thickness)
        hRim = max(0.0012, hCenter * 0.72)
        srcLen = length(radiiSrc) if radiiSrc else 0

        arr[botCenter * 3] = cx
        arr[botCenter * 3 + 1] = yBase
        arr[botCenter * 3 + 2] = cz

        arr[topCenter * 3] = cx
        arr[topCenter * 3 + 1] = yBase + hCenter
        arr[topCenter * 3 + 2] = cz

        for j in range(N):
            rj = 0.0035
            if srcLen > 0:
                f = div(j, N) * srcLen
                i0 = rem(math.floor(f), srcLen)
                i1 = rem(i0 + 1, srcLen)
                frac = f - math.floor(f)
                rj = max(0.0025, radiiSrc[i0] + (radiiSrc[i1] - radiiSrc[i0]) * frac)
            cj = cosTable[j]
            sj = sinTable[j]
            bi = (botStart + j) * 3
            arr[bi] = cx + rj * cj
            arr[bi + 1] = yBase
            arr[bi + 2] = cz + rj * sj

            rTop = rj * 0.94
            ti = (topStart + j) * 3
            arr[ti] = cx + rTop * cj
            arr[ti + 1] = yBase + hRim
            arr[ti + 2] = cz + rTop * sj

        posAttr.needsUpdate = True
        geo.computeVertexNormals()
        geo.computeBoundingSphere()

    def setState(puddleState, *_):
        if not puddleState or not truthy(puddleState.active):
            yBase_2 = puddleState.surfaceY if puddleState and is_finite(puddleState.surfaceY) else surfaceY
            puddleMesh.visible = False
            writeDisk(0, yBase_2, 0, None, 0.002)
            for i in range(len(droplets)):
                droplets[i].visible = False
                droplets[i].scale.setScalar(0.0025)
                droplets[i].position.set(0, yBase_2 + 0.0025, 0)
            return

        cx = at(puddleState.center, 0) if truthy(puddleState.center) else 0
        yBase = puddleState.surfaceY if is_finite(puddleState.surfaceY) else surfaceY
        cz = at(puddleState.center, 2) if truthy(puddleState.center) else 0
        thick = clamp(default(puddleState.filmThickness if nil(puddleState.currentThickness)
            else puddleState.currentThickness, 0.003), 0.0018, 0.012)

        puddleMesh.visible = True
        writeDisk(cx, yBase, cz, puddleState.radii, thick)

        srcDrops = puddleState.droplets if truthy(puddleState.droplets) else []
        for i in range(len(droplets)):
            dm = droplets[i]
            sd = srcDrops[i] if i < len(srcDrops) else None
            if sd and truthy(sd.active):
                r = max(0.002, default(sd.radius, 0.003))
                dm.visible = True
                dm.scale.setScalar(r)
                # Guarantee bottom of droplet sphere strictly >= surfaceY
                dm.position.set(sd.pos[0], max(yBase + r, sd.pos[1]), sd.pos[2])
            else:
                dm.visible = False
                dm.scale.setScalar(0.0025)
                dm.position.set(cx, yBase + 0.0025, cz)

    writeDisk(0, surfaceY, 0, None, 0.002)
    puddleMesh.visible = False

    group.userData.api = Obj(setState=setState)
    group.userData.puddleMesh = puddleMesh
    group.userData.droplets = droplets
    group.setState = setState
    group.puddleMesh = puddleMesh
    group.droplets = droplets
    return group

# ============================================================================
# 2. VESSEL PLACEMENT HELPERS
# ============================================================================
def vesselLowestY(pos, quat, profile):
    """Computes lowest stage Y of a vessel's circular base + top rim given its transform."""
    up = V(0, 1, 0).applyQuaternion(quat)
    sinTilt = math.sqrt(max(0, 1 - up.y * up.y))
    rBase = profile.rBottom + 0.004 if nil(profile.baseOuterRadius) else profile.baseOuterRadius
    rRim = profile.rTop + 0.004 if nil(profile.rimOuterRadius) else profile.rimOuterRadius
    baseLow = pos.y - rBase * sinTilt
    rimCenterY = pos.y + up.y * profile.yMax
    rimLow = rimCenterY - rRim * sinTilt
    return min(baseLow, rimLow)

def defaultTableSurfaceY(figure, basePose):
    s = figure.dims.scale
    seated = basePose.hips.dy < figure.dims.hipStand * 0.82
    return basePose.hips.dy + 0.21 * s if seated else basePose.hips.dy + 0.06 * s

def setVesselHeldTag(obj, held):
    if get(get(get(obj, "userData"), "nx"), "prop"):
        obj.userData.nx.prop.held = bool(held)

def resolvePropAnchorGripLocal(vesselObj, profile):
    if get(get(get(vesselObj, "userData"), "anchors"), "grip"):
        g = vesselObj.userData.anchors.grip
        return [g.position.x, g.position.y, g.position.z]
    return [0, profile.yMin + 0.5 * (profile.yMax - profile.yMin) if nil(profile.gripY) else profile.gripY, 0]

# Convert the contact from the action's unscaled upright frame to the
# prop's own frame. This keeps slip checks independent of the IK target.
def bindVessel(pose, hand, obj, point, yaw=undefined):
    if yaw is undefined:
        yaw = 0
    if not get(obj, "isObject3D") or pose.hands[hand].hold != 1:
        return
    localPoint = V(*point).applyAxisAngle(_yAxis, -yaw).divide(obj.scale).toArray()
    setPoseGrip(pose, hand, Obj(obj=obj, hand=hand, anchor=obj, localPoint=localPoint))

def vesselOrientation(quat, fit):
    return quat.clone().multiply(T.Quaternion().setFromAxisAngle(_yAxis, fit.handleYaw)).toArray() if get(fit,
        "handleYaw") else quat.toArray()

# ── Multi-hold & saucer-cradle cache (per figure, zero per-frame allocations) ─
_drinkSwivelCache = Map()
DRINK_SWIVELS = freeze_data([-0.08, 0.04, 0.16, 0.28, 0.42, 0.56, 0.72, 0.88, 1.04])
_drArmPosture = Obj()
_drWrist = Obj(flex=0, dev=0, twist=0, elbow=0)

def probeClearSwivel(figure, basePose, hand, targets, cacheKey):
    map = _drinkSwivelCache.get(figure)
    if not map:
        map = Map()
        _drinkSwivelCache.set(figure, map)
    if map.has(cacheKey):
        return map.get(cacheKey)

    before = figure.pose
    probe = clonePose(basePose)
    outline = bodyOutlineOf(figure) if figure.garments else None
    bestSw = default(basePose.hands[hand].swivel, 0)
    bestScore = math.inf

    def run(*_):
        nonlocal bestScore, bestSw
        if outline:
            figure.applyPose(probe)
            outline.update(None, Obj(unpressed=True))
        for sw in DRINK_SWIVELS:
            score = 0
            for tg in targets:
                hs = probe.hands[hand]
                hs.pos = [tg.pos.x, tg.pos.y, tg.pos.z]
                hs.quat = [tg.quat.x, tg.quat.y, tg.quat.z, tg.quat.w] if truthy(tg.quat) else None
                hs.hold = 1 if truthy(tg.quat) else 0
                hs.swivel = sw
                hs.roll = 0
                hs.elbowCarry = 0
                hs.shape = tg.shape
                figure.applyPose(probe)
                readArmPosture(figure, hand, _drArmPosture)
                armAngles(figure, hand, _drWrist)
                pen = armDepth(figure, hand, Obj(outline=outline, includeHand=True, skipUpdate=True)) if outline else 0
                devDeg = abs(_drWrist.dev) * div(180, pi)
                flexDeg = abs(_drWrist.flex) * div(180, pi)
                score += 8000 * pen
                if pen > 0.001:
                    score += 160
                if devDeg > 55:
                    score += 18 * (devDeg - 55)
                if devDeg > 72:
                    score += 120 * (devDeg - 72)
                if flexDeg > 65:
                    score += 8 * (flexDeg - 65)
                if _drArmPosture.inside > 0:
                    score += 1000 * _drArmPosture.inside
                if _drArmPosture.abduction > 55:
                    score += 180 * (_drArmPosture.abduction - 55)
                if _drArmPosture.flexion > 92:
                    score += 8 * (_drArmPosture.flexion - 92)
                if _drArmPosture.level > -0.04:
                    score += 200 * (_drArmPosture.level + 0.04)
                if _drArmPosture.drawnIn > ARM_POSTURE_LIMITS.drawnIn - 0.06:
                    score += 200 * (_drArmPosture.drawnIn - (ARM_POSTURE_LIMITS.drawnIn - 0.06))
                if _drArmPosture.drawnIn > ARM_POSTURE_LIMITS.drawnIn and _drArmPosture.goesOut > ARM_POSTURE_LIMITS.goesOut:
                    score += 500
                score += (figure.state.hands[hand].residual / 0.004) ** 2
            if score < bestScore:
                bestScore = score
                bestSw = sw
        if before:
            figure.applyPose(before)
    if get(figure.garments, "rest"):
        figure.garments.rest(run)
    else:
        run()

    map.set(cacheKey, bestSw)
    return bestSw

# ============================================================================
# 3. CHOREOGRAPHY 1: DRINK SEQUENCE (Rim-Pivot, 10 Phases, Seated/Standing)
# ============================================================================
DRINK_PHASES = freeze_data([Obj(name="idle", a=0.00, b=0.05), Obj(name="reach", a=0.05, b=0.19), Obj(name="grasp",
    a=0.19, b=0.25), Obj(name="lift", a=0.25, b=0.34), Obj(name="transport", a=0.34, b=0.49), Obj(name="tilt_and_sip",
    a=0.49, b=0.67), Obj(name="swallow_settle", a=0.67, b=0.75), Obj(name="lower", a=0.75, b=0.87),
    Obj(name="rim_settle", a=0.87, b=0.94), Obj(name="release", a=0.94, b=1.00)])

def drinkPhaseAt(u):
    for i in range(len(DRINK_PHASES)):
        if u < DRINK_PHASES[i].b or i == len(DRINK_PHASES) - 1:
            return DRINK_PHASES[i].name
    return "release"

def poseDrinkSequence(figure, basePose, opts=undefined, *_):
    """Pure side-effect-free drinking choreography evaluator.

    Works seated AND standing, left OR right hand, across `tumbler`, `mug`, `wine_glass`,
    `bottle`, and `pitcher`. Implements the near-rim lip pivot with cervical
    extension split (`thetaHead = min(0.35, 0.4 * thetaReq)`, `thetaVesselRel = thetaReq - thetaHead`),
    strict >= 5 mm far-rim skull clearance, natural elbow-down swivel, progressive drain
    strictly during `tilt_and_sip`, coupled `evalFluidSlosh`, swallow `chestLift`, and
    non-penetrating rim-pivot table setdown (`evalSettleMotion`).

    Never mutates `basePose`. Returns `{ pose, props, fluidState, contacts }`.
    Supply `volumeMl` and `sips: [18, 22, 15]` (millilitres), or `sipCount` and
    `sipMl`, for a measured sequence. A named beverage supplies a default
    sip size and cadence. Duration covers the entire action.
    """
    if opts is undefined:
        opts = Obj()
    opts = vesselOptions(opts)
    s = figure.dims.scale
    hand = resolveHandIndex(default(opts.hand, 0))
    side = 1 if hand else -1
    presetKey = resolveVesselName(default(opts.vesselPreset if nil(opts.preset) else opts.preset, "tumbler"))
    profile = resolveProfile(default(get(opts.fluidVisual, "profile") if nil(opts.profile) else opts.profile,
        presetKey))
    fluidKey = resolveFluidName(get(get(opts.fluidVisual, "slices"), "fluid") if nil(got := get(opts.fluidVisual,
        "fluid") if nil(opts.fluid) else opts.fluid) else got)
    ergo = at(VESSEL_ERGONOMICS, presetKey) or VESSEL_ERGONOMICS.tumbler

    holdOpt = default(opts.hold, None)
    if holdOpt is not None and not includes(DRINK_HOLDS, holdOpt):
        raise RangeError(f"poseDrinkSequence: unknown hold \"{text(holdOpt)}\" (expected {join(DRINK_HOLDS, ", ")})")
    saucerHand = bool(opts.saucerHand or holdOpt == "saucer_two_hand")
    resolvedHold = ("saucer_two_hand" if saucerHand else None) if nil(holdOpt) else holdOpt
    holdFit = resolveDrinkHoldFit(figure, presetKey, profile, resolvedHold, hand, opts.vessel)
    useFittedHold = bool(holdFit or resolvedHold)

    plan = sipPlan(profile, opts)
    duration = max(0.5, DRINK_DURATION * default(get(plan, "span"), 1) if nil(opts.duration) else opts.duration)
    tStart = default(opts.tStart, 0)
    u = undefined
    tSec = undefined
    if opts.u is not undefined and opts.u is not None:
        u = clamp(opts.u, 0, 1)
        tSec = tStart + u * duration
    else:
        tSec = default(opts.t, 0)
        u = clamp((tSec - tStart) / duration, 0, 1)

    progress = u
    sip = undefined if nil(plan) else plan.sample(progress)
    if sip:
        u = sip.u
    fillStart = clamp(default(opts.fill if nil(opts.fillStart) else opts.fillStart, 0.72), 0, 1)
    sipAmount = clamp(min(0.24, fillStart * 0.4) if nil(opts.sipAmount) else opts.sipAmount, 0, fillStart)
    surfaceY = opts.surfaceY if opts.surfaceY is not undefined else defaultTableSurfaceY(figure, basePose)
    homePos = [opts.homePos[0], opts.homePos[1], opts.homePos[2]] if opts.homePos else rootPoint(basePose.root,
        side * (0.16 if useFittedHold else 0.14) * s, surfaceY, (0.36 if useFittedHold else 0.34) * s)
    vesselYaw = opts.vesselYaw if opts.vesselYaw is not undefined else basePose.root.yaw
    gripLocal = opts.gripLocal if opts.gripLocal else holdFit.gripLocal if holdFit else resolvePropAnchorGripLocal(opts.vessel,
        profile)

    rimY = profile.yMax
    rRim = profile.rTop + 0.004 if nil(profile.rimOuterRadius) else profile.rimOuterRadius
    baseWidth = 2 * (profile.rBottom + 0.004 if nil(profile.baseOuterRadius) else profile.baseOuterRadius)
    nearRimLocal = V(0, rimY, -rRim)
    farRimLocal = V(0, rimY, rRim)
    gripLocalV = V(gripLocal[0], gripLocal[1], gripLocal[2])

    # The pose and the slosh history must sample the same vessel trajectory.
    def evalVesselAtU(uVal, step=None):
        uc = clamp(uVal, 0, 1)
        drainU = glide(0.515, 0.63, uc)
        curFill = default(get(step, "fill"), fillStart - sipAmount * drainU)

        # Sip tilt bell inside tilt_and_sip [0.49, 0.67]
        sipUp = glide(0.49, 0.565, uc)
        sipDown = 1 - glide(0.585, 0.67, uc)
        sipTiltEnv = default(get(step, "contact"), sipUp * sipDown)

        # Required vessel tilt depends on fill level (emptier glass requires deeper tilt)
        thetaReqBase = clamp(opts.maxTilt, 0.28, 1.05) if opts.maxTilt is not undefined else clamp(0.46 + (1 - curFill)
            * 0.38, 0.42, 0.88)
        thetaReq = default(get(step, "tilt"), thetaReqBase * sipTiltEnv)

        # Critical cervical/vessel tilt split
        thetaHead = min(0.35, 0.4 * thetaReq)
        thetaVesselRel = thetaReq - thetaHead

        # Swallow settle nod & chest lift during swallow_settle [0.67, 0.75]
        swallowEnv = 0 if get(step, "returning") else glide(0.67, 0.705, uc) * (1 - glide(0.715, 0.75, uc))
        headPitchDelta = -thetaHead + 0.045 * swallowEnv
        spinePitchDelta = 0.025 * glide(0.25, 0.49, uc) * (1 - glide(0.75, 0.90, uc))

        # Evaluate head stage frame WITH updated cervical extension so lip anchor tracks the tilted head!
        tmpPose = Obj(root=basePose.root, hips=basePose.hips, spine=Obj(pitch=(basePose.spine.pitch or 0)
            + spinePitchDelta, yaw=basePose.spine.yaw or 0, roll=basePose.spine.roll or 0),
            head=Obj(pitch=(basePose.head.pitch or 0) + headPitchDelta, yaw=basePose.head.yaw or 0,
            roll=basePose.head.roll or 0), chestLift=(basePose.chestLift or 0) + 0.004 * s * swallowEnv,
            spineDistribution=None)
        headFrame = evalHeadStageFrame(figure, tmpPose)

        # Upright vessel orientation aligned with figure heading
        qUpright = T.Quaternion().setFromAxisAngle(_yAxis, vesselYaw)

        # Exact rim-pivoted vessel pose at the lower-lip anchor. The glass follows the head only as far as
        # the sip has begun, so the upright glass meets the lip without a turn.
        lipClearance = 0.004
        # A measured drink needs the brim angle in gravity coordinates, even
        # when the starting neck pose is inclined. Follow the head's yaw only.
        pivot = merge(headFrame, headQuat=T.Quaternion().setFromAxisAngle(_yAxis, math.atan2(headFrame.headForward.x,
            headFrame.headForward.z))) if step else headFrame
        src = pivotRimAtLip(pivot, Obj(qUpright=qUpright, follow=sipTiltEnv, tilt=thetaReq if step else thetaVesselRel,
            rimY=rimY, rimRadius=rRim, gap=lipClearance))
        sipBasePos, qSipVessel = src.basePos, src.quat

        # Upright lip-ready pose (u = 0.49 & u = 0.67 exact match!)
        uprightLipFrame = evalHeadStageFrame(figure, merge(tmpPose, head=merge(basePose.head),
            chestLift=basePose.chestLift or 0))
        nearRimReady = uprightLipFrame.lipStage.clone().addScaledVector(uprightLipFrame.headForward, lipClearance)
        readyBasePos = nearRimReady.clone().sub(nearRimLocal.clone().applyQuaternion(qUpright))

        # Lifted hover pose above table home
        liftHeight = min(0.11 * s, max(0.055 * s, (readyBasePos.y - homePos[1]) * 0.32))
        liftedPos = V(homePos[0], homePos[1] + liftHeight, homePos[2])

        # Slightly lowered post-sip hold during swallow_settle
        swallowHoldPos = readyBasePos.clone().addScaledVector(uprightLipFrame.headForward, 0.045 * s).add(V(0,
            -0.045 * s, 0))

        # Approach hover before rim-pivot settle
        preSettlePos = V(homePos[0], homePos[1] + 0.075 * s, homePos[2])

        vPos = V(homePos[0], homePos[1], homePos[2])
        vQuat = qUpright.clone()
        worldTiltPitch = 0  # positive = tilted toward drinker (-Z rim lower -> liquid rises at -Z)
        worldTiltRoll = 0

        if uc <= 0.25:
            # idle, reach, grasp: vessel rests untouched on table
            vPos.set(homePos[0], homePos[1], homePos[2])
            vQuat.copy(qUpright)
        elif uc <= 0.34:
            # lift: vertical smooth lift off table
            w = glide(0.25, 0.34, uc)
            vPos.lerpVectors(V(homePos[0], homePos[1], homePos[2]), liftedPos, w)
            vQuat.copy(qUpright)
        elif uc <= 0.49:
            # transport: curved arc from lifted table position to upright lip-ready pose
            w = glide(0.34, 0.49, uc)
            vPos.lerpVectors(liftedPos, readyBasePos, w)
            vPos.y += 0.024 * s * math.sin(pi * w)
            vPos.x += side * 0.015 * s * math.sin(pi * w) * math.cos(vesselYaw)
            vQuat.copy(qUpright)
        elif uc <= 0.67:
            # tilt_and_sip: exact near-rim pivot!
            vPos.copy(sipBasePos)
            vQuat.copy(qSipVessel)
            worldTiltPitch = thetaReq
        elif uc <= 0.75:
            # swallow_settle: ease gently forward & slightly down from lip
            w = glide(0.67, 0.75, uc)
            vPos.lerpVectors(readyBasePos, swallowHoldPos, w)
            vQuat.copy(qUpright)
        elif uc <= 0.87:
            # lower: return smoothly to pre-settle hover above table
            w = glide(0.75, 0.87, uc)
            vPos.lerpVectors(swallowHoldPos, preSettlePos, w)
            vPos.y += 0.016 * s * math.sin(pi * w)
            vQuat.copy(qUpright)
        elif uc <= 0.94:
            # rim_settle: non-penetrating rim-pivot table setdown via evalSettleMotion!
            settle = evalSettleMotion(uc, Obj(preset="ceramic" if presetKey == "mug" else "ceramic", tStart=0.87,
                tLand=0.915, startPos=[preSettlePos.x, preSettlePos.y, preSettlePos.z], landPos=[homePos[0], homePos[1],
                homePos[2]], surfaceY=surfaceY, baseWidth=baseWidth))
            vPos.set(settle.position[0], settle.position[1], settle.position[2])
            qRock = T.Quaternion().setFromAxisAngle(_zAxis, settle.rockAngle)
            vQuat.copy(qUpright).multiply(qRock)
            worldTiltRoll = -settle.rockAngle
        else:
            # release: vessel resting stably at home
            vPos.set(homePos[0], homePos[1], homePos[2])
            vQuat.copy(qUpright)

        return Obj(vPos=vPos, vQuat=vQuat, curFill=curFill, thetaReq=thetaReq, thetaHead=thetaHead,
            thetaVesselRel=thetaVesselRel, worldTiltPitch=worldTiltPitch, worldTiltRoll=worldTiltRoll,
            headPitchDelta=headPitchDelta, spinePitchDelta=spinePitchDelta, swallowEnv=swallowEnv, headFrame=headFrame)

    # Evaluate current frame vessel & head kinematics
    cur = evalVesselAtU(u, sip)
    phase = "return_to_lip" if get(sip, "returning") else drinkPhaseAt(u)

    # Coupled Duhamel fluid slosh driven by the analytical vessel trajectory
    def sloshMotionFn(tauSec=undefined, *_):
        uTau = clamp((tauSec - tStart) / duration, 0, 1)
        step = undefined if nil(plan) else plan.sample(uTau)
        return evalVesselAtU(default(get(step, "u"), uTau), step).vPos

    slosh = evalFluidSlosh(sloshMotionFn, tSec, Obj(vessel=profile, fluid=fluidKey, fill=cur.curFill,
        damping=opts.damping, gravity=opts.gravity, taps=opts.sloshTaps))

    # Transform world dynamic slosh into vessel-local yaw frame + combine with static vessel tilt
    cy = math.cos(vesselYaw)
    sy = math.sin(vesselYaw)
    dynLocalTiltX = slosh.tiltX * cy - slosh.tiltZ * sy
    dynLocalTiltZ = slosh.tiltX * sy + slosh.tiltZ * cy
    fluidTiltX = cur.worldTiltPitch + dynLocalTiltX
    fluidTiltZ = cur.worldTiltRoll + dynLocalTiltZ
    if sip:
        # Settle the free surface onto the drinking edge as the lips seal.
        # Elsewhere bound the wave by the available headroom so nothing is lost.
        gain = (1 - sip.contact) / math.hypot(1, slosh.tiltMag / 0.20)
        up = V(-math.tan(slosh.tiltZ * gain), 1, math.tan(slosh.tiltX
            * gain)).applyQuaternion(cur.vQuat.clone().invert()).applyAxisAngle(_yAxis, -default(get(holdFit,
            "handleYaw"), 0))
        flat = math.hypot(up.x, up.z)
        slope = math.tan(min(plan.brim(cur.curFill), math.atan2(flat, up.y))) / max(flat, 1e-12)
        fluidTiltX = math.atan(up.z * slope)
        fluidTiltZ = -math.atan(up.x * slope)

    # Compute vessel landmarks in stage space
    gripStage = gripLocalV.clone().applyQuaternion(cur.vQuat).add(cur.vPos)
    nearRimStage = nearRimLocal.clone().applyQuaternion(cur.vQuat).add(cur.vPos)
    farRimStage = farRimLocal.clone().applyQuaternion(cur.vQuat).add(cur.vPos)
    minY = vesselLowestY(cur.vPos, cur.vQuat, profile)

    # Clone basePose (strictly never mutate basePose!)
    pose = clonePose(basePose)
    pose.spine.pitch = (basePose.spine.pitch or 0) + cur.spinePitchDelta
    pose.head.pitch = (basePose.head.pitch or 0) + cur.headPitchDelta
    pose.chestLift = (basePose.chestLift or 0) + 0.004 * s * cur.swallowEnv
    pose.spineDistribution = None

    # Hand kinematics: curved reach -> grasp -> track vessel grip -> release back to rest
    baseHand = basePose.hands[hand]
    holdShape = holdFit.shape if holdFit else at(HAND_PRESETS, ergo.gripPreset) or HAND_PRESETS.cup_cradle

    # Unit outward approach/retreat normal in stage XZ so reach & release never pass through the vessel.
    qUpright = T.Quaternion().setFromAxisAngle(_yAxis, vesselYaw)
    outStageDir = V(gripLocalV.x, 0, gripLocalV.z)
    if outStageDir.lengthSq() < 1e-6:
        outStageDir.set(side * 0.6, 0, 0.8)
    outStageDir.normalize().applyQuaternion(qUpright)

    handPos = undefined
    handShape = undefined
    isGrasping = False

    if u <= 0.05:
        handPos = slice_of(baseHand.pos)
        handShape = baseHand.shape
    elif u < 0.19:
        reachU = div(u - 0.05, 0.19 - 0.05)
        rc = evalCurvedReach(baseHand.pos, [gripStage.x, gripStage.y, gripStage.z], reachU, Obj(scale=s,
            side="left" if hand else "right", arcLift=0.045, arcBow=0.022, objectWidth=2 * profile.rTop))
        handPos = slice_of(rc.position)
        if holdFit:
            clearBell = math.sin(pi * reachU)
            outPush = 0.072 * s * clearBell
            handPos[0] += outStageDir.x * outPush
            handPos[1] += 0.022 * s * clearBell
            handPos[2] += outStageDir.z * outPush
            handShape = blendHandShape(baseHand.shape, holdShape, glide(0, 1, reachU))
        else:
            openW = clamp((rc.gripApertureRatio - 1.0) / 0.25, 0, 1)
            closeW = glide(0.62, 1.0, reachU)
            handShape = reachHandShape(baseHand.shape, holdShape, Obj(openW=openW * 0.9, closeW=closeW, u=reachU,
                seconds=0.14 * DRINK_SECONDS))
    elif u <= (0.915 if holdFit else 0.935):
        handPos = [gripStage.x, gripStage.y, gripStage.z]
        handShape = holdShape
        isGrasping = True
    else:
        relStart = 0.915 if holdFit else 0.935
        relU = div(u - relStart, 1.0 - relStart)
        rc = evalCurvedReach([gripStage.x, gripStage.y, gripStage.z], baseHand.pos, relU, Obj(scale=s,
            side="left" if hand else "right", arcLift=0.035, arcBow=0.018))
        handPos = slice_of(rc.position)
        if holdFit:
            clearBell = math.sin(pi * relU)
            if holdFit.effective == "handle_loop":
                # Lift smoothly up and outward off the handle loop, clear of both the handle ring and cup body.
                outDirX = rootPoint(basePose.root, side, 0, 0)[0] - basePose.root.x
                outDirZ = rootPoint(basePose.root, side, 0, 0)[2] - basePose.root.z
                handPos[0] += outDirX * (0.068 * s * clearBell) + outStageDir.x * (0.035 * s * clearBell)
                handPos[1] += 0.088 * s * clearBell
                handPos[2] += outDirZ * (0.068 * s * clearBell) + outStageDir.z * (0.035 * s * clearBell)
            else:
                outPush = 0.092 * s * clearBell
                handPos[0] += outStageDir.x * outPush
                handPos[1] += 0.048 * s * clearBell
                handPos[2] += outStageDir.z * outPush
            handShape = blendHandShape(holdShape, baseHand.shape, glide(0, 1, relU))
        else:
            openW = glide(0, 0.35, relU) * (1 - glide(0.55, 1.0, relU))
            handShape = reachHandShape(holdShape, baseHand.shape, Obj(openW=openW, closeW=glide(0.35, 1.0, relU),
                u=relU, seconds=0.065 * DRINK_SECONDS, peak=0.35))

    activeArmW = glide(0.05, 0.19, u) * (1 - glide(0.915 if holdFit else 0.935, 1.0, u))
    if holdFit:
        # Exact vessel-aligned hand quaternion with smooth hold ramp (zero wrist/hand flips) and
        # body-outline-cleared swivel across dressed shirt, jacket & overcoat figures.
        qHand = cur.vQuat.clone().multiply(holdFit.qHandInVessel)
        holdRamp = glide(0.05, 0.19, u) * (1 - glide(0.915, 1, u))
        qHomeHand = qUpright.clone().multiply(holdFit.qHandInVessel)
        homeGrip = gripLocalV.clone().applyQuaternion(qUpright).add(V(homePos[0], homePos[1], homePos[2]))
        midProbe = evalVesselAtU(0.40)
        midGrip = gripLocalV.clone().applyQuaternion(midProbe.vQuat).add(midProbe.vPos)
        qMidHand = midProbe.vQuat.clone().multiply(holdFit.qHandInVessel)
        lastSip = undefined if nil(plan) else plan.sample(1 - div(1 - 0.62, plan.span))
        sipProbe = evalVesselAtU(default(get(lastSip, "u"), 0.575), lastSip)
        sipGrip = gripLocalV.clone().applyQuaternion(sipProbe.vQuat).add(sipProbe.vPos)
        qSipHand = sipProbe.vQuat.clone().multiply(holdFit.qHandInVessel)
        swKey = join(["drink", presetKey, holdFit.effective, hand, *homePos, vesselYaw, *gripLocal, basePose.hips.dy,
            *sipGrip.toArray()], "|")
        clearSw = probeClearSwivel(figure, basePose, hand, [Obj(pos=homeGrip, quat=qHomeHand, shape=holdShape),
            Obj(pos=midGrip, quat=qMidHand, shape=holdShape), Obj(pos=sipGrip, quat=qSipHand, shape=holdShape)], swKey)
        # Align unconstrained forearm roll toward mid-pronation so hold ramp transitions smoothly
        # without forearm twist spikes.
        targetRoll = -0.45 if holdFit.effective == "handle_loop" else -1.05
        naturalRoll = lerp(baseHand.roll or 0, targetRoll, activeArmW)
        pose.hands[hand] = merge(baseHand, pos=handPos, quat=[qHand.x, qHand.y, qHand.z,
            qHand.w] if holdRamp > 1e-4 else slice_of(baseHand.quat) if truthy(baseHand.quat) else None,
            hold=holdRamp if holdRamp > 1e-4 else baseHand.hold or 0, swivel=lerp(default(baseHand.swivel, 0), clearSw,
            activeArmW), roll=naturalRoll, floor=baseHand.floor if nil(opts.floor) else opts.floor, shape=handShape)
    else:
        # Natural elbow-down swivel throughout all phases (swivel ~ -0.18 keeps elbow well below shoulder)
        drinkSwivel = lerp(default(baseHand.swivel, -0.58), -0.18, activeArmW)
        drinkRoll = lerp(baseHand.roll or 0, -0.35 - 0.45 * cur.worldTiltPitch, activeArmW)

        pose.hands[hand] = merge(baseHand, pos=handPos, quat=None, hold=0, swivel=drinkSwivel, roll=drinkRoll,
            floor=baseHand.floor if nil(opts.floor) else opts.floor, shape=handShape)

    # Genuine second-hand saucer support (`saucerHand: true` or `hold: 'saucer_two_hand'`):
    # Off-hand cradles the saucer edge cleanly under the lifted cup/glass during sipping while
    # staying clear of the dressed chest and opposite forearm.
    saucerPropState = None
    saucerContactState = None
    if saucerHand:
        otherHand = 1 - hand
        otherSide = -side
        offBase = basePose.hands[otherHand]
        autoSaucerR = 0.056
        autoSaucerH = 0.0135
        if opts.saucer and nil(opts.saucerRadius):
            sInfo = get(opts.saucer.userData, "info")
            if is_finite(get(sInfo, "saucerRadius")):
                autoSaucerR = sInfo.saucerRadius
            else:
                sBox = T.Box3().setFromObject(opts.saucer)
                if not sBox.isEmpty():
                    sz = T.Vector3()
                    sBox.getSize(sz)
                    autoSaucerR = clamp(max(sz.x, sz.z) * 0.5, 0.045, 0.095)
                    autoSaucerH = clamp(sz.y, 0.008, 0.028)
        saucerR = default(opts.saucerRadius, autoSaucerR)
        saucerRimY = default(opts.saucerHeight, autoSaucerH)
        saucerWellY = default(opts.saucerWell, 0.0045)
        qSaucer = T.Quaternion().setFromAxisAngle(_yAxis, vesselYaw)
        saucerHome = V(homePos[0], surfaceY - saucerWellY, homePos[2])
        # Chest-level cradle height clear of dressed torso/overcoat and clear of the opposite forearm.
        coatExtra = 0.048 * max(0, default(figure.build, 1) - 0.88)
        saucerChest = rootPoint(basePose.root, otherSide * (0.155 + 0.03 * max(0, default(figure.build, 1) - 0.9)) * s,
            max(surfaceY + 0.11 * s, (basePose.root.y if truthy(basePose.root.y) else 0) + basePose.hips.dy + 0.255
            * s), (0.39 + coatExtra) * s)
        saucerChestV = V(saucerChest[0], saucerChest[1], saucerChest[2])
        liftEnv = glide(0.26, 0.44, u) * (1 - glide(0.73, 0.87, u))
        sPos = saucerHome.clone().lerp(saucerChestV, liftEnv)
        offEngage = glide(0.05, 0.21, u) * (1 - glide(0.92, 0.995, u))
        offArt = bool(get(get(get(figure.arms, otherHand), "rig"), "articulated"))
        saucerFit = resolveSaucerCradleFit(figure, otherHand, saucerR, saucerRimY, saucerWellY) if offArt else None
        edgeLocalV = V(saucerFit.edgeLocal[0], saucerFit.edgeLocal[1],
            saucerFit.edgeLocal[2]) if saucerFit else V(otherSide * saucerR * 0.85, saucerRimY, -saucerR * 0.45)
        edgeStage = edgeLocalV.clone().applyQuaternion(qSaucer).add(sPos)
        qOffHand = qSaucer.clone().multiply(saucerFit.qHandInSaucer) if saucerFit else None
        offShape = saucerFit.shape if saucerFit else HAND_PRESETS.cup_cradle

        fwdDir = rootPoint(basePose.root, 0, 0, 1)
        fwdX = fwdDir[0] - basePose.root.x
        fwdZ = fwdDir[2] - basePose.root.z
        latDir = rootPoint(basePose.root, otherSide, 0, 0)
        latX = latDir[0] - basePose.root.x
        latZ = latDir[2] - basePose.root.z

        offPos = undefined
        offCurShape = undefined
        if u <= 0.05:
            offPos = slice_of(offBase.pos)
            offCurShape = offBase.shape
        elif u < 0.21:
            ru = div(u - 0.05, 0.21 - 0.05)
            rc = evalCurvedReach(offBase.pos, [edgeStage.x, edgeStage.y, edgeStage.z], ru, Obj(scale=s,
                side="left" if otherHand else "right", arcLift=0.04, arcBow=0.02))
            bow = math.sin(pi * ru)
            offPos = [rc.position[0] + (fwdX * 0.12 + latX * 0.075) * s * bow, rc.position[1] + 0.015 * s * bow,
                rc.position[2] + (fwdZ * 0.12 + latZ * 0.075) * s * bow]
            offCurShape = blendHandShape(offBase.shape, offShape, glide(0, 1, ru))
        elif u <= 0.90:
            offPos = [edgeStage.x, edgeStage.y, edgeStage.z]
            offCurShape = offShape
        else:
            ru = div(u - 0.90, 1.0 - 0.90)
            rc = evalCurvedReach([edgeStage.x, edgeStage.y, edgeStage.z], offBase.pos, ru, Obj(scale=s,
                side="left" if otherHand else "right", arcLift=0.03, arcBow=0.015))
            bow = math.sin(pi * ru)
            offPos = [rc.position[0] + (fwdX * 0.12 + latX * 0.075) * s * bow, rc.position[1] + 0.015 * s * bow,
                rc.position[2] + (fwdZ * 0.12 + latZ * 0.075) * s * bow]
            offCurShape = blendHandShape(offShape, offBase.shape, glide(0, 1, ru))

        offHomeEdge = edgeLocalV.clone().applyQuaternion(qSaucer).add(saucerHome)
        offLiftEdge = edgeLocalV.clone().applyQuaternion(qSaucer).add(saucerChestV)
        offSwKey = f"saucer|{otherHand}|{iround(surfaceY * 100)}|{iround(basePose.hips.dy * 100)}"
        offSw = probeClearSwivel(figure, basePose, otherHand, [Obj(pos=offHomeEdge, quat=qOffHand, shape=offShape),
            Obj(pos=offLiftEdge, quat=qOffHand, shape=offShape)], offSwKey)
        offHold = glide(0.08, 0.20, u) * (1 - glide(0.925, 0.99, u)) if qOffHand else 0

        pose.hands[otherHand] = merge(offBase, pos=offPos, quat=[qOffHand.x, qOffHand.y, qOffHand.z,
            qOffHand.w] if offHold > 1e-4 and qOffHand else slice_of(offBase.quat) if truthy(offBase.quat) else None,
            hold=offHold if offHold > 1e-4 else offBase.hold or 0, swivel=lerp(default(offBase.swivel, 0), offSw,
            offEngage), roll=lerp(offBase.roll or 0, 0, offEngage), floor=offBase.floor if nil(opts.floor)
            else opts.floor, shape=offCurShape)

        saucerPropState = Obj(pos=[sPos.x, sPos.y, sPos.z], quat=[qSaucer.x, qSaucer.y, qSaucer.z, qSaucer.w],
            minY=sPos.y, held=liftEnv > 1e-3)
        saucerContactState = Obj(hand=otherHand, holding=u >= 0.21 and u <= 0.90, elevated=liftEnv > 0.05,
            gaps=saucerFit.gaps if saucerFit else None)
        if saucerFit and saucerContactState.holding:
            bindVessel(pose, otherHand, opts.saucer, saucerFit.edgeLocal)

    isHeld = u > 0.25 and u < 0.915
    isSipping = u >= 0.49 and u <= 0.67
    rimToLipDist = nearRimStage.distanceTo(cur.headFrame.lipStage)
    farRimSkullClearance = skullEllipsoidClearance([farRimStage.x, farRimStage.y, farRimStage.z], cur.headFrame)
    nearRimSkullClearance = skullEllipsoidClearance([nearRimStage.x, nearRimStage.y, nearRimStage.z], cur.headFrame)

    if holdFit and isGrasping:
        bindVessel(pose, hand, opts.vessel, gripLocal, holdFit.handleYaw)

    return Obj(pose=pose, props=merge(Obj(vessel=Obj(pos=[cur.vPos.x, cur.vPos.y, cur.vPos.z],
        quat=vesselOrientation(cur.vQuat, holdFit), nearRim=[nearRimStage.x, nearRimStage.y, nearRimStage.z],
        farRim=[farRimStage.x, farRimStage.y, farRimStage.z], gripPos=[gripStage.x, gripStage.y, gripStage.z],
        minY=minY, held=isHeld, preset=presetKey)), Obj(saucer=saucerPropState) if saucerPropState else Obj()),
        fluidState=merge(Obj(fill=cur.curFill, volumeMl=cur.curFill * profile.capacityMl if nil(got_2 := get(sip,
        "volume")) else got_2), Obj(fluid=fluidKey, capacityMl=plan.capacityMl, consumedMl=plan.start - sip.volume,
        sipIndex=sip.index, sipCount=plan.count, flowing=sip.flowing, flowRateMl=sip.rate / duration,
        time=tSec - tStart, duration=duration) if sip else Obj(), slosh=slosh, tiltX=fluidTiltX, tiltZ=fluidTiltZ,
        thetaHead=cur.thetaHead, thetaVesselRel=cur.thetaVesselRel, phase=phase, u=progress),
        contacts=merge(Obj(phase=phase, hand=hand, grasping=isGrasping, lipContact=isSipping,
        lipAnchor=[cur.headFrame.lipStage.x, cur.headFrame.lipStage.y, cur.headFrame.lipStage.z],
        rimToLipDist=rimToLipDist, farRimSkullClearance=farRimSkullClearance,
        nearRimSkullClearance=nearRimSkullClearance, tableContact=not isHeld, surfaceY=surfaceY),
        Obj(hold=resolvedHold) if resolvedHold else Obj(), Obj(effectiveHold=holdFit.effective,
        holdGaps=holdFit.gaps) if holdFit else Obj(holdGaps=None) if resolvedHold else Obj(),
        Obj(saucerHand=saucerContactState) if saucerContactState else Obj()))

def updateLiquid(visual, fill, tiltX, tiltZ, time):
    if truthy(get(visual, "slices")) and callable(get(visual, "setUp")):
        up = V(-math.tan(tiltZ), 1, math.tan(tiltX)).normalize()
        visual.setUp(fill, up.x, up.y, up.z, time)
    else:
        visual.setState(Obj(fill=fill, tiltX=tiltX, tiltZ=tiltZ, time=time))

def applyDrinkSequence(figure, basePose, opts=undefined, *_):
    """Applies `poseDrinkSequence` to `figure`, optional `opts.vessel` Three.js prop,
    and optional `opts.fluidVisual` (or legacy `setLevel`).
    """
    if opts is undefined:
        opts = Obj()
    opts = vesselOptions(opts)
    res = poseDrinkSequence(figure, basePose, opts)
    figure.applyPose(res.pose)
    stage = figure.root.parent

    if get(opts.vessel, "isObject3D"):
        v = res.props.vessel
        setStageTransform(opts.vessel, stage, V(v.pos[0], v.pos[1], v.pos[2]), T.Quaternion(v.quat[0], v.quat[1],
            v.quat[2], v.quat[3]))
        setVesselHeldTag(opts.vessel, v.held)
    if get(opts.saucer, "isObject3D") and res.props.saucer:
        sc = res.props.saucer
        setStageTransform(opts.saucer, stage, V(sc.pos[0], sc.pos[1], sc.pos[2]), T.Quaternion(sc.quat[0], sc.quat[1],
            sc.quat[2], sc.quat[3]))
        setVesselHeldTag(opts.saucer, sc.held)

    fVis = opts.fluidVisual if get(opts.fluidVisual, "setState") else get(get(opts.vessel, "userData"), "api")
    if callable(get(fVis, "setState")):
        src = res.fluidState
        fill, tiltX, tiltZ, time = src.fill, src.tiltX, src.tiltZ, src.time
        elapsed = (res.fluidState.u * default(opts.duration, DRINK_DURATION) if not nil(opts.u) else default(opts.t,
            0) - default(opts.tStart, 0)) if nil(time) else time
        if opts.fluidVisual and get(get(get(opts.vessel, "userData"), "liquid"),
                "isMesh") and opts.vessel.userData.liquid != fVis.mesh:
            opts.vessel.userData.liquid.visible = False
        updateLiquid(fVis, fill, tiltX, tiltZ, elapsed)
    elif callable(get(get(get(opts.vessel, "userData"), "api"), "setLevel")):
        opts.vessel.userData.api.setLevel(res.fluidState.fill)

    return res

# ============================================================================
# 4. CHOREOGRAPHY 2: POUR DRINK (Bottle/Pitcher -> Glass + Stabilize Modes)
# ============================================================================
def pourPhaseAt(u):
    if u < 0.05:
        return "idle"
    if u < 0.18:
        return "reach"
    if u < 0.30:
        return "lift_to_pour"
    if u < 0.72:
        return "pour"
    if u < 0.84:
        return "right_vessel"
    if u < 0.93:
        return "lower_settle"
    return "release"

def posePourDrink(figure, basePose, opts=undefined, *_):
    """Pure side-effect-free pouring choreography evaluator.

    Dominant hand lifts & tilts a bottle or pitcher above the target glass rim while the
    non-dominant hand stabilizes via `stabilizeMode: 'hold_glass' | 'steady_base' | 'rest_table'`.
    Couples `evalPourStream` directly from the tilted spout into the target glass inner rim
    with exact `< 1e-9` volume conservation (`sourceVolume + inFlightVolume + targetVolume === totalVolume`).

    Never mutates `basePose`. Returns `{ pose, props, fluidState, contacts }`.
    """
    if opts is undefined:
        opts = Obj()
    opts = pourOptions(opts)
    s = figure.dims.scale
    hand = resolveHandIndex(default(opts.hand, 0))
    otherHand = 1 - hand
    side = 1 if hand else -1
    otherSide = -side

    sourcePreset = resolveVesselName(default(opts.sourcePreset, "bottle"))
    targetPreset = resolveVesselName(default(opts.targetPreset, "tumbler"))
    srcProfile = resolveProfile(default(get(opts.sourceFluidVisual, "profile") if nil(opts.sourceProfile)
        else opts.sourceProfile, sourcePreset))
    dstProfile = resolveProfile(default(get(opts.targetFluidVisual, "profile") if nil(opts.targetProfile)
        else opts.targetProfile, targetPreset))
    fluidKey = resolveFluidName(default(get(get(opts.sourceFluidVisual, "slices"),
        "fluid") if nil(got := get(opts.sourceFluidVisual, "fluid") if nil(opts.fluid) else opts.fluid) else got,
        "wine"))
    fluid = DRINK_FLUIDS[fluidKey]
    skew, pulse, splash, density = fields(fluid, pourSkew=0, pourPulse=0, splash=1, density=undefined)
    stabilizeMode = default(opts.stabilizeMode, "hold_glass")
    if not stabilizeMode in ("hold_glass", "steady_base", "rest_table",):
        raise RangeError(f"Unknown stabilizeMode \"{text(stabilizeMode)}\"")

    uPourStart = 0.34
    uPourEnd = 0.66
    duration = max(0.8, max(5, div(default(fluid.pourSeconds, 1.5), uPourEnd - uPourStart)) if nil(opts.duration)
        else opts.duration)
    tStart = default(opts.tStart, 0)
    u = undefined
    tSec = undefined
    if opts.u is not undefined and opts.u is not None:
        u = clamp(opts.u, 0, 1)
        tSec = tStart + u * duration
    else:
        tSec = default(opts.t, 0)
        u = clamp((tSec - tStart) / duration, 0, 1)

    surfaceY = opts.surfaceY if opts.surfaceY is not undefined else defaultTableSurfaceY(figure, basePose)
    yaw = basePose.root.yaw or 0
    sn = math.sin(yaw)
    cs = math.cos(yaw)

    srcHome = [opts.sourceHomePos[0], opts.sourceHomePos[1],
        opts.sourceHomePos[2]] if opts.sourceHomePos else rootPoint(basePose.root, side * 0.21 * s, surfaceY, 0.34 * s)
    dstHome = [opts.targetHomePos[0], opts.targetHomePos[1],
        opts.targetHomePos[2]] if opts.targetHomePos else rootPoint(basePose.root, otherSide * 0.05 * s, surfaceY,
        0.36 * s)

    srcCap = (drinkProfile(srcProfile).capacityMl if nil(srcProfile.capacityMl) else srcProfile.capacityMl) * 1e-6
    dstCap = (drinkProfile(dstProfile).capacityMl if nil(dstProfile.capacityMl) else dstProfile.capacityMl) * 1e-6
    srcFillStart = clamp((div(opts.sourceFluidVisual.initialVolumeMl * 1e-6, srcCap)
        if not nil(get(opts.sourceFluidVisual, "initialVolumeMl")) else 0.80) if nil(opts.sourceFillStart)
        else opts.sourceFillStart)
    dstFillStart = clamp((div(opts.targetFluidVisual.initialVolumeMl * 1e-6, dstCap)
        if not nil(get(opts.targetFluidVisual, "initialVolumeMl")) else 0.10) if nil(opts.targetFillStart)
        else opts.targetFillStart)
    vSrc0 = srcFillStart * srcCap
    vDst0 = dstFillStart * dstCap
    requestedPour = opts.pourVolume if opts.pourVolume is not undefined else opts.pourVolumeMl * 1e-6 if opts.pourVolumeMl is not undefined else min(1.4e-4,
        vSrc0 * 0.5, (dstCap - vDst0) * 0.85)
    lip = srcProfile.spoutLocal
    source = lip and drinkProfile(srcProfile)
    reserve = source.heldAt(source.limit) * srcCap if source else 0
    vPour = clamp(requestedPour, 0, max(0, min(vSrc0 - reserve, dstCap - vDst0)))

    # Pour stream timing window inside `pour` phase [0.30, 0.72]
    tPourStart = tStart + uPourStart * duration
    tPourEnd = tStart + uPourEnd * duration
    pourDuration = tPourEnd - tPourStart

    # Target glass inner rim & pour geometry
    dstRimY = dstHome[1] + dstProfile.yMax
    spoutHoverClearance = default(opts.pourHeight, 0.095)  # ~9.5 cm above target glass rim
    spoutOffsetLat = side * 0.032  # slight horizontal offset toward dominant hand side
    spoutTargetPos = [dstHome[0] + spoutOffsetLat * cs, dstRimY + spoutHoverClearance, dstHome[2] - spoutOffsetLat * sn]

    # Aim at the middle fill level. Choose enough downward velocity for the
    # peak discharge to fit inside the spout throughout the pour.
    g = default(opts.gravity, 9.81)
    approxTargetLiquidY = dstHome[1] + vesselHeightForFill(dstProfile, clamp(dstFillStart + 0.5 * div(vPour, dstCap), 0,
        1))
    dropH = max(0.01, spoutTargetPos[1] - approxTargetLiquidY)
    spoutRadius = default(srcProfile.spoutRadius if nil(opts.spoutRadius) else opts.spoutRadius, 0.006)
    slopeBound = pourSlopeBound(skew, pulse)
    peak = div(vPour * slopeBound, pourDuration)
    down = div(peak, pi * spoutRadius * spoutRadius)
    tFlightAim = div(2 * dropH, down + math.sqrt(down * down + 2 * g * dropH))
    spoutVel = [div(dstHome[0] - spoutTargetPos[0], tFlightAim), -down, div(dstHome[2] - spoutTargetPos[2], tFlightAim)]

    # Intersect the fixed trajectory with the rising free surface. Each
    # iteration recomputes the level from only the liquid that has landed.
    def flightAt(time):
        flight = tFlightAim
        for i in range(12):
            launch = div(time - flight - tPourStart, pourDuration)
            fill = dstFillStart + div(vPour, dstCap) * pourFraction(launch, skew, pulse)
            drop = spoutTargetPos[1] - dstHome[1] - vesselHeightForFill(dstProfile, fill)
            next_ = div(2 * drop, down + math.sqrt(down * down + 2 * g * drop))
            if abs(next_ - flight) < 1e-12:
                return next_
            flight = next_
        return flight
    flight = flightAt(tSec)
    targetY = spoutTargetPos[1] - flight * (down + 0.5 * g * flight)
    pourStream = evalPourStream(spoutTargetPos, spoutVel, targetY, tSec, Obj(tStart=tPourStart, tEnd=tPourEnd,
        volume=vPour, fluid=fluid, spoutRadius=spoutRadius, gravity=g, samples=default(opts.streamSamples, 16)))

    # Exact conservation: sourceVolume + inFlightVolume + targetVolume === vSrc0 + vDst0 (< 1e-16 error!)
    sourceVolume = vSrc0 - pourStream.volumeReleased
    inFlightVolume = pourStream.volumeInFlight
    targetVolume = vDst0 + pourStream.volumeArrived
    totalVolume = vSrc0 + vDst0
    sourceFill = clamp(div(sourceVolume, srcCap), 0, 1)
    targetFill = clamp(div(targetVolume, dstCap), 0, 1)
    # The rising surface sweeps through the falling column. Its receipt rate
    # includes this displacement in addition to the flux at a fixed plane.
    radius = vesselInnerRadiusAt(dstProfile, targetY - dstHome[1])
    crossing = pi * radius * radius * (down + g * flight)
    if crossing > pourStream.arrivingRate:
        pourStream.arrivingRate = div(pourStream.arrivingRate, 1 - div(pourStream.arrivingRate, crossing))

    # Source vessel tilt angle (tilts sideways toward target glass in figure's X-Y plane!)
    pourTiltEnv = glide(0.28, 0.34, u) * (1 - glide(0.66, 0.74, u))
    # Increase the tilt as a carafe empties. Pivot around the pouring lip,
    # so the jet stays attached while the base and gripping hand rise.
    maxPourTilt = (source.brim(sourceFill) if source else 1.08) if nil(opts.pourTilt) else opts.pourTilt
    curTilt = maxPourTilt * pourTiltEnv

    # Source vessel local spout & grip anchors
    srcFit = resolveDrinkHoldFit(figure, sourcePreset, srcProfile, None, hand, opts.sourceVessel, "pour")
    srcYaw = (0 if hand else pi) if lip else default(get(srcFit, "handleYaw"), 0)
    srcSpoutLocal = V(*lip).applyAxisAngle(_yAxis, srcYaw) if lip else V(0, srcProfile.yMax, 0)
    dstFit = None if stabilizeMode == "rest_table" else resolveDrinkHoldFit(figure, targetPreset, dstProfile,
        "base_cupped" if stabilizeMode == "steady_base" and targetPreset == "tumbler" else None, otherHand,
        opts.targetVessel, "pour")
    srcGripLocal = V(*(resolvePropAnchorGripLocal(opts.sourceVessel, srcProfile) if nil(got_2 := get(srcFit,
        "gripLocal")) else got_2))
    if lip and not srcFit:
        srcGripLocal.applyAxisAngle(_yAxis, srcYaw)
    qUpright = T.Quaternion().setFromAxisAngle(_yAxis, yaw)

    # Tilt sideways toward the target glass:
    # If right hand (side = -1, vessel on -X side), tilting toward +X (glass) is negative Z rotation (-curTilt).
    # If left hand (side = +1, vessel on +X side), tilting toward -X (glass) is positive Z rotation (+curTilt).
    tiltAxisZ = side * curTilt
    qPourQuat = qUpright.clone().multiply(T.Quaternion().setFromAxisAngle(_zAxis, tiltAxisZ))
    qFullPourQuat = qUpright.clone().multiply(T.Quaternion().setFromAxisAngle(_zAxis, side * maxPourTilt))

    # Full-tilt pouring base position (spout lands strictly at spoutTargetPos while base stays well above table)
    fullPourBasePos = V(spoutTargetPos[0], spoutTargetPos[1],
        spoutTargetPos[2]).sub(srcSpoutLocal.clone().applyQuaternion(qFullPourQuat))
    # Upright hover position beside the glass before tilting into pour
    uprightHoverPos = V(dstHome[0] + side * 0.14 * cs, max(surfaceY + 0.08 * s, fullPourBasePos.y + 0.03),
        dstHome[2] - side * 0.14 * sn)
    preSettleHover = V(srcHome[0], surfaceY + 0.09 * s, srcHome[2])

    srcPos = V(srcHome[0], srcHome[1], srcHome[2])
    srcQuat = qUpright.clone()
    if u <= 0.18:
        srcPos.set(srcHome[0], srcHome[1], srcHome[2])
        srcQuat.copy(qUpright)
    elif u <= 0.28:
        w = glide(0.18, 0.28, u)
        srcPos.lerpVectors(V(srcHome[0], srcHome[1], srcHome[2]), uprightHoverPos, w)
        srcPos.y += 0.035 * s * math.sin(pi * w)
        srcQuat.copy(qUpright)
    elif u <= 0.74:
        # Smoothly tilt from uprightHoverPos into fullPourBasePos (spout locked to spoutTargetPos over [0.34, 0.66])
        srcPos.lerpVectors(uprightHoverPos, fullPourBasePos, pourTiltEnv)
        srcQuat.copy(qPourQuat)
    elif u <= 0.84:
        w = glide(0.74, 0.84, u)
        srcPos.lerpVectors(uprightHoverPos, preSettleHover, w)
        srcPos.y += 0.02 * s * math.sin(pi * w)
        srcQuat.copy(qUpright)
    elif u <= 0.93:
        settle = evalSettleMotion(u, Obj(preset="ceramic", tStart=0.84, tLand=0.90, startPos=[preSettleHover.x,
            preSettleHover.y, preSettleHover.z], landPos=[srcHome[0], srcHome[1], srcHome[2]], surfaceY=surfaceY,
            baseWidth=2 * (srcProfile.rBottom + 0.004 if nil(srcProfile.baseOuterRadius)
            else srcProfile.baseOuterRadius)))
        srcPos.set(settle.position[0], settle.position[1], settle.position[2])
        srcQuat.copy(qUpright).multiply(T.Quaternion().setFromAxisAngle(_zAxis, settle.rockAngle))
    else:
        srcPos.set(srcHome[0], srcHome[1], srcHome[2])
        srcQuat.copy(qUpright)

    # Enforce non-penetrating table clearance across all carried phases
    curLowY = vesselLowestY(srcPos, srcQuat, srcProfile)
    if curLowY < surfaceY:
        srcPos.y += surfaceY - curLowY

    liveSpoutPos = srcSpoutLocal.clone().applyQuaternion(srcQuat).add(srcPos)
    srcGripStage = srcGripLocal.clone().applyQuaternion(srcQuat).add(srcPos)

    # Drive the receiving mode with a small equivalent displacement along
    # the pour axis, saturating at 0.24 mm for a 100 mL/s mean discharge.
    ripplePosition = [*dstHome]
    amplitude = div(0.00024 * min(1, div(vPour, pourDuration) / 1e-4) * splash, slopeBound)
    def fn(tauSec, *_):
        launch = div(tauSec - flightAt(tauSec) - tPourStart, pourDuration)
        ripple = amplitude * pourSlope(launch, skew, pulse) * math.sin(24 * (tauSec - tPourStart))
        put(ripplePosition, 0, dstHome[0] - side * cs * ripple)
        put(ripplePosition, 2, dstHome[2] + side * sn * ripple)
        return ripplePosition
    targetSlosh = evalFluidSlosh(fn, tSec, Obj(vessel=dstProfile, fluid=fluidKey, fill=targetFill, gravity=g,
        taps=default(opts.sloshTaps, 140)))

    # Build pure pose without mutating basePose
    pose = clonePose(basePose)
    activeW = glide(0.05, 0.18, u) * (1 - glide(0.92, 1.0, u))
    pose.head.pitch = (basePose.head.pitch or 0) + 0.16 * activeW
    pose.spine.pitch = (basePose.spine.pitch or 0) + 0.045 * activeW
    pose.spineDistribution = None

    # Dominant hand drives the bottle/pitcher grip
    domBase = basePose.hands[hand]
    sourceShape = HAND_PRESETS.handle_grip if nil(got_3 := get(srcFit, "shape")) else got_3
    domPos = undefined
    domShape = undefined
    if u <= 0.05:
        domPos = slice_of(domBase.pos)
        domShape = domBase.shape
    elif u < 0.18:
        ru = div(u - 0.05, 0.18 - 0.05)
        rc = evalCurvedReach(domBase.pos, [srcGripStage.x, srcGripStage.y, srcGripStage.z], ru, Obj(scale=s,
            side="left" if hand else "right", arcLift=0.045, arcBow=0.02))
        domPos = slice_of(rc.position)
        domShape = reachHandShape(domBase.shape, sourceShape, Obj(openW=0, closeW=glide(0.55, 1.0, ru), u=ru,
            seconds=0.13 * duration))
    elif u <= 0.92:
        domPos = [srcGripStage.x, srcGripStage.y, srcGripStage.z]
        domShape = sourceShape
    else:
        ru = div(u - 0.92, 1.0 - 0.92)
        rc = evalCurvedReach([srcGripStage.x, srcGripStage.y, srcGripStage.z], domBase.pos, ru, Obj(scale=s,
            side="left" if hand else "right", arcLift=0.035, arcBow=0.015))
        domPos = slice_of(rc.position)
        domShape = reachHandShape(sourceShape, domBase.shape, Obj(openW=0, closeW=glide(0.25, 1.0, ru), u=ru,
            seconds=0.08 * duration, peak=0.4))

    pose.hands[hand] = merge(domBase, pos=domPos, quat=srcQuat.clone().multiply(srcFit.qHandInVessel).toArray()
        if srcFit and activeW else None, hold=activeW if srcFit else 0, swivel=lerp(default(domBase.swivel, -0.58),
        -0.18, activeW), roll=lerp(domBase.roll or 0, -0.25 - 0.65 * curTilt, activeW),
        floor=domBase.floor if nil(opts.floor) else opts.floor, shape=domShape)

    # Non-dominant hand stabilization mode: 'hold_glass' | 'steady_base' | 'rest_table'
    offBase = basePose.hands[otherHand]
    offEngage = glide(0.10, 0.24, u) * (1 - glide(0.82, 0.96, u))
    offTarget = undefined
    offShape = undefined
    if dstFit:
        offTarget = V(*dstFit.gripLocal).applyQuaternion(qUpright).add(V(*dstHome)).toArray()
        offShape = blendHandShape(offBase.shape, dstFit.shape, offEngage)
    elif stabilizeMode == "hold_glass":
        dstGripY = dstHome[1] + default(dstProfile.gripY, 0.042)
        sideOff = otherSide * (dstProfile.rTop + 0.004)
        offTarget = [dstHome[0] + sideOff * cs, dstGripY, dstHome[2] - sideOff * sn]
        offShape = blendHandShape(offBase.shape, HAND_PRESETS.cup_cradle, offEngage)
    elif stabilizeMode == "steady_base":
        sideOff = otherSide * (dstProfile.baseOuterRadius + 0.025)
        offTarget = [dstHome[0] + sideOff * cs, surfaceY + 0.022 * s, dstHome[2] - sideOff * sn]
        offShape = blendHandShape(offBase.shape, HAND_PRESETS.rest_flat, offEngage)
    else:
        # 'rest_table'
        offTarget = rootPoint(basePose.root, otherSide * 0.21 * s, surfaceY + 0.02 * s, 0.28 * s)
        offShape = blendHandShape(offBase.shape, HAND_PRESETS.rest_flat, offEngage)

    offPos = [lerp(offBase.pos[0], offTarget[0], offEngage), lerp(offBase.pos[1], offTarget[1],
        offEngage) + 0.02 * s * math.sin(pi * offEngage), lerp(offBase.pos[2], offTarget[2], offEngage)]

    # The glass stays on the table. Choose the supporting elbow once for
    # its fitted grasp, then ease into that swivel along with the fingers.
    targetQuat = dstFit and qUpright.clone().multiply(dstFit.qHandInVessel)
    supportSwivel = probeClearSwivel(figure, basePose, otherHand, [Obj(pos=V(*offTarget), quat=targetQuat,
        shape=dstFit.shape)],
        f"pour|{otherHand}|{text(targetPreset)}|{text(stabilizeMode)}|{text(offTarget)}|{text(targetQuat.toArray())}|{text(basePose.hips.dy)}") if dstFit else -0.22
    pose.hands[otherHand] = merge(offBase, pos=offPos, quat=targetQuat.toArray() if targetQuat and offEngage else None,
        hold=offEngage if dstFit else 0, swivel=lerp(default(offBase.swivel, -0.58), supportSwivel, offEngage),
        roll=lerp(offBase.roll or 0, -0.35 if stabilizeMode == "hold_glass" else 0, offEngage),
        floor=offBase.floor if nil(opts.floor) else opts.floor, shape=offShape)

    if srcFit:
        bindVessel(pose, hand, opts.sourceVessel, srcFit.gripLocal, srcFit.handleYaw)
    if dstFit:
        bindVessel(pose, otherHand, opts.targetVessel, dstFit.gripLocal, dstFit.handleYaw)
    impactDistFromRimCenter = math.hypot(pourStream.impactPoint[0] - dstHome[0], pourStream.impactPoint[2] - dstHome[2])
    srcMinY = vesselLowestY(srcPos, srcQuat, srcProfile)

    return Obj(pose=pose, props=Obj(source=Obj(pos=[srcPos.x, srcPos.y, srcPos.z], quat=vesselOrientation(srcQuat,
        Obj(handleYaw=srcYaw)), spoutPos=[liveSpoutPos.x, liveSpoutPos.y, liveSpoutPos.z], gripPos=[srcGripStage.x,
        srcGripStage.y, srcGripStage.z], minY=srcMinY, held=u > 0.18 and u < 0.90, preset=sourcePreset),
        target=merge(Obj(pos=[dstHome[0], dstHome[1], dstHome[2]], quat=vesselOrientation(qUpright, dstFit)),
        Obj(gripPos=offTarget) if dstFit else Obj(), rimCenter=[dstHome[0], dstRimY, dstHome[2]], minY=dstHome[1],
        held=False, preset=targetPreset)), fluidState=Obj(fluid=fluidKey, time=tSec - tStart, duration=duration,
        sourceFill=sourceFill, targetFill=targetFill, sourceVolume=sourceVolume, inFlightVolume=inFlightVolume,
        targetVolume=targetVolume, totalVolume=totalVolume, sourceMass=sourceVolume * density,
        inFlightMass=inFlightVolume * density, targetMass=targetVolume * density, totalMass=totalVolume * density,
        pourStream=pourStream, sourceTiltZ=-tiltAxisZ * math.cos(srcYaw) if lip else -tiltAxisZ,
        targetSlosh=targetSlosh, phase=pourPhaseAt(u), u=u), contacts=Obj(phase=pourPhaseAt(u), dominantHand=hand,
        stabilizeHand=otherHand, stabilizeMode=stabilizeMode, sourceHold=default(get(srcFit, "effective"), None),
        targetHold=default(get(dstFit, "effective"), None), streamActive=pourStream.active,
        impactInsideRim=impactDistFromRimCenter < dstProfile.rTop - 0.002,
        impactDistFromRimCenter=impactDistFromRimCenter, surfaceY=surfaceY))

def applyPourDrink(figure=undefined, basePose=undefined, opts=undefined, *_):
    """Applies `posePourDrink` to `figure`, optional `sourceVessel`, `targetVessel`,
    `sourceFluidVisual`, `targetFluidVisual`, and `pourStreamMesh`.
    """
    if opts is undefined:
        opts = Obj()
    opts = pourOptions(opts)
    res = posePourDrink(figure, basePose, opts)
    figure.applyPose(res.pose)
    stage = figure.root.parent

    if get(opts.sourceVessel, "isObject3D"):
        sv = res.props.source
        setStageTransform(opts.sourceVessel, stage, V(sv.pos[0], sv.pos[1], sv.pos[2]), T.Quaternion(sv.quat[0],
            sv.quat[1], sv.quat[2], sv.quat[3]))
        setVesselHeldTag(opts.sourceVessel, sv.held)
    if get(opts.targetVessel, "isObject3D"):
        tv = res.props.target
        setStageTransform(opts.targetVessel, stage, V(tv.pos[0], tv.pos[1], tv.pos[2]), T.Quaternion(tv.quat[0],
            tv.quat[1], tv.quat[2], tv.quat[3]))
        setVesselHeldTag(opts.targetVessel, tv.held)
    if opts.sourceFluidVisual and callable(get(opts.sourceFluidVisual, "setState")):
        src = res.fluidState
        sourceFill, sourceTiltZ, time = src.sourceFill, src.sourceTiltZ, src.time
        updateLiquid(opts.sourceFluidVisual, sourceFill, 0, sourceTiltZ, time)
    if opts.targetFluidVisual and callable(get(opts.targetFluidVisual, "setState")):
        src_2 = res.fluidState
        targetFill, targetSlosh, time = src_2.targetFill, src_2.targetSlosh, src_2.time
        updateLiquid(opts.targetFluidVisual, targetFill, targetSlosh.tiltX, targetSlosh.tiltZ, time)
    elif callable(get(get(get(opts.targetVessel, "userData"), "api"), "setLevel")):
        opts.targetVessel.userData.api.setLevel(res.fluidState.targetFill)
    if opts.pourStreamMesh and callable(get(opts.pourStreamMesh, "setState")):
        opts.pourStreamMesh.setState(res.fluidState.pourStream)
    return res

# ============================================================================
# 5. CHOREOGRAPHY 3: SPILL REACTION ('bump_tip' | 'over_tilt')
# ============================================================================
def spillPhaseAt(u):
    if u < 0.14:
        return "approach"
    if u < 0.30:
        return "tip_spill"
    if u < 0.44:
        return "startle_recoil"
    return "gaze_recover"

def poseSpillReaction(figure, basePose, opts=undefined, *_):
    """Pure side-effect-free accidental spill & startle choreography evaluator.

    Supports `mode: 'bump_tip' | 'over_tilt'`:
    - Tips or over-tilts the vessel past `spillAngle`
    - Triggers `evalSpillPuddle` conserving total fluid volume (`< 1e-9`)
    - After human reaction latency (~0.14 s), snaps the hand upward & backward in a startle
      pullback, directs head gaze downward (`head.pitch > +0.15`), and applies subtle backward
      torso recoil (`spine.pitch < 0`).

    Never mutates `basePose`. Returns `{ pose, props, fluidState, contacts }`.
    """
    if opts is undefined:
        opts = Obj()
    opts = vesselOptions(opts)
    s = figure.dims.scale
    hand = resolveHandIndex(default(opts.hand, 0))
    side = 1 if hand else -1
    mode = default(opts.mode, "bump_tip")
    if mode != "bump_tip" and mode != "over_tilt":
        raise RangeError(f"Unknown spill reaction mode \"{text(mode)}\" (expected 'bump_tip' or 'over_tilt')")

    presetKey = resolveVesselName(default(opts.preset, "tumbler"))
    profile = resolveProfile(default(get(opts.fluidVisual, "profile") if nil(opts.profile) else opts.profile,
        presetKey))
    fluidKey = resolveFluidName(default(get(get(opts.fluidVisual, "slices"), "fluid")
        if nil(got := get(opts.fluidVisual, "fluid") if nil(opts.fluid) else opts.fluid) else got, "wine"))

    duration = max(0.8, default(opts.duration, 3.6))
    tStart = default(opts.tStart, 0)
    u = undefined
    tSec = undefined
    if opts.u is not undefined and opts.u is not None:
        u = clamp(opts.u, 0, 1)
        tSec = tStart + u * duration
    else:
        tSec = default(opts.t, 0)
        u = clamp((tSec - tStart) / duration, 0, 1)

    surfaceY = opts.surfaceY if opts.surfaceY is not undefined else defaultTableSurfaceY(figure, basePose)
    yaw = basePose.root.yaw or 0
    sn = math.sin(yaw)
    cs = math.cos(yaw)

    homePos = [opts.homePos[0], opts.homePos[1], opts.homePos[2]] if opts.homePos else rootPoint(basePose.root,
        side * 0.13 * s, surfaceY, 0.35 * s)

    capacity = profile.capacityMl * 1e-6
    initial = get(opts.fluidVisual, "initialVolumeMl")
    fillStart = clamp((0.72 if nil(initial) else div(initial, profile.capacityMl)) if nil(opts.fillStart)
        else opts.fillStart, 0, 1)
    initialVolume = fillStart * capacity
    spillFraction = clamp((0.78 if mode == "bump_tip" else 0.45) if nil(opts.spillFraction) else opts.spillFraction,
        0.1, 0.95)
    section = drinkProfile(profile)
    spillAngle = section.brim(fillStart)
    bumped = mode == "bump_tip"
    maxTip = max(1.42, spillAngle) if bumped else min(section.limit, max(1.15, section.brim(fillStart * (1
        - spillFraction))))
    available = max(0, fillStart - section.heldAt(maxTip)) * capacity
    maxSpillVolume = min(initialVolume * spillFraction, available)

    # The first drop leaves when this fill reaches this rim. Use the same
    # clock as the tip animation. End the flow before the hand turns back.
    uBump = 0.16
    uTipFull = 0.32 if bumped else 0.28
    lo = uBump
    hi = uTipFull
    for i in range(24):
        mid = (lo + hi) / 2
        if maxTip * glide(uBump, uTipFull, mid) < spillAngle:
            lo = mid
        else:
            hi = mid
    tSpillOnset = tStart + hi * duration
    tSpillEnd = tStart + (0.62 if bumped else 0.40) * duration
    reactionLatency = default(opts.reactionLatency, 0.14)
    tReactionStart = tSpillOnset + reactionLatency
    spillFit = resolveDrinkHoldFit(figure, presetKey, profile, None, hand, opts.vessel,
        "spill") if mode == "over_tilt" else None
    gripWeight = glide(0.02, uBump, u) * (1 - glide(0.72, 0.86, u))
    pullW = glide(tReactionStart, tReactionStart + 0.20, tSec)

    qUpright = T.Quaternion().setFromAxisAngle(_yAxis, yaw)
    rRim = profile.rTop + 0.004 if nil(profile.rimOuterRadius) else profile.rimOuterRadius

    tipAngle = 0
    vPos = V(homePos[0], homePos[1], homePos[2])
    vQuat = qUpright.clone()
    # The patch belongs to the tabletop, even after the wrist recoils.
    offset = rRim * math.cos(spillAngle) + profile.yMax * math.sin(spillAngle)
    firstTip = div(spillAngle, maxTip)
    distance = offset + ((0.04 + 0.045 * firstTip) * firstTip if bumped else 0)
    puddleCenter = [homePos[0] + distance * (sn if bumped else side * cs), surfaceY,
        homePos[2] + distance * (cs if bumped else -side * sn)]

    if mode == "bump_tip":
        # Tips forward (+Z local = away from figure) past spillAngle onto its side on the table
        tipProg = glide(uBump, uTipFull, u)
        tipAngle = maxTip * tipProg
        # Tip forward (+X rotation pitches +Y toward +Z)
        vQuat.copy(qUpright).multiply(T.Quaternion().setFromAxisAngle(_xAxis, tipAngle))

        # Pivot cleanly about the front base rim so lowest point NEVER penetrates surfaceY
        fwdShift = (0.04 + 0.045 * tipProg) * tipProg
        vPos.set(homePos[0] + fwdShift * sn, homePos[1], homePos[2] + fwdShift * cs)
        lowY = vesselLowestY(vPos, vQuat, profile)
        if lowY < surfaceY:
            vPos.y += surfaceY - lowY
    else:
        # 'over_tilt': hand lifts glass slightly and over-tilts sideways past spillAngle before recoiling upright
        liftW = glide(uBump if spillFit else 0.06, 0.24 if spillFit else 0.18, u) * (1 - glide(0.52, 0.72, u))
        overTiltEnv = glide(0.16, 0.28, u) * (1 - glide(0.40, 0.56, u))
        tipAngle = maxTip * overTiltEnv
        vQuat.copy(qUpright).multiply(T.Quaternion().setFromAxisAngle(_zAxis, -side * tipAngle))
        vPos.set(homePos[0], homePos[1] + 0.095 * s * liftW, homePos[2])
        if spillFit:
            # Recoil with the glass, then put it down before opening the fingers.
            recoil = pullW * (1 - glide(0.5, 0.68, u)) * s
            vPos.x -= 0.12 * sn * recoil
            vPos.y += 0.06 * recoil
            vPos.z -= 0.12 * cs * recoil
        lowY = vesselLowestY(vPos, vQuat, profile)
        if lowY < surfaceY:
            vPos.y += surfaceY - lowY

    # Evaluate puddle with exact conserved volume: vesselVolume + spilledVolume === initialVolume!
    puddle = evalSpillPuddle(Obj(totalVolume=maxSpillVolume, tStart=tSpillOnset, tEnd=tSpillEnd), tSec,
        Obj(fluid=fluidKey, surfaceY=surfaceY, center=puddleCenter, seed=default(opts.seed, 1729),
        lobeSamples=default(opts.lobeSamples, 72), dropletCount=default(opts.dropletCount, 12)))

    spilledVolume = puddle.volume
    vesselVolume = initialVolume - spilledVolume
    fill = clamp(div(vesselVolume, capacity), 0, 1)

    slosh = evalFluidSlosh(lambda *_: Obj(x=vPos.x, y=vPos.y, z=vPos.z, tiltX=-tipAngle if mode == "bump_tip" else 0,
        tiltZ=side * tipAngle if mode == "over_tilt" else 0), tSec, Obj(vessel=profile, fluid=fluidKey, fill=fill,
        taps=140))

    # Startle reaction envelope AFTER human visual/tactile latency
    startleRise = glide(tReactionStart, tReactionStart + 0.22, tSec)
    recover = glide(0.58, 1, u)
    startleEnv = startleRise * (1 - recover)

    # Build pure pose without mutating basePose
    pose = clonePose(basePose)
    # Downward head gaze onto spill (head.pitch > +0.15 during reaction!)
    pose.head.pitch = (basePose.head.pitch or 0) + 0.34 * startleEnv
    # Slight backward torso recoil (spine.pitch < 0 away from spill!)
    pose.spine.pitch = (basePose.spine.pitch or 0) - 0.11 * startleEnv
    pose.chestLift = (basePose.chestLift or 0) + 0.005 * s * glide(tReactionStart, tReactionStart + 0.16,
        tSec) * (1 - glide(tReactionStart + 0.45, tReactionStart + 0.9, tSec)) * (1 - recover)
    pose.spineDistribution = None

    # Dominant hand: clips/holds vessel -> rapid startle pullback UPWARD (+Y) and BACKWARD (-Z local)!
    domBase = basePose.hands[hand]
    bumpPoint = [homePos[0] + side * 0.03 * cs, homePos[1] + default(profile.gripY, 0.045),
        homePos[2] - side * 0.03 * sn]
    recoilTarget = rootPoint(basePose.root, side * 0.23 * s, surfaceY + 0.22 * s, 0.16 * s)

    handPos = undefined
    handShape = undefined
    if spillFit:
        grip = V(*spillFit.gripLocal).applyQuaternion(vQuat).add(vPos)
        # Ease outward before lowering the open hand back to its idle position.
        travel = 1 - evalCosCruise((u - 0.72) / 0.28, 0.2) if u > 0.72 else gripWeight
        bend = s * math.sin(pi * travel)
        handPos = V(*domBase.pos).lerp(grip, travel).toArray()
        handPos[0] += side * 0.06 * cs * bend
        handPos[1] += 0.05 * bend
        handPos[2] -= side * 0.06 * sn * bend
        open = blendHandShape(HAND_PRESETS.open_gesture, domBase.shape, recover) if u > 0.72 else domBase.shape
        handShape = blendHandShape(open, spillFit.shape, gripWeight)
    elif tSec < tReactionStart:
        appW = glide(0.02, uBump, u)
        gripWorld = V(0, default(profile.gripY, 0.045), 0).applyQuaternion(vQuat).add(vPos)
        targetPt = [gripWorld.x, gripWorld.y, gripWorld.z] if mode == "over_tilt" else bumpPoint
        handPos = [lerp(domBase.pos[0], targetPt[0], appW), lerp(domBase.pos[1], targetPt[1],
            appW) + 0.02 * s * math.sin(pi * appW), lerp(domBase.pos[2], targetPt[2], appW)]
        handShape = blendHandShape(domBase.shape, HAND_PRESETS.cup_cradle if mode == "over_tilt"
            else HAND_PRESETS.open_gesture, appW)
    else:
        startPt = V(0, default(profile.gripY, 0.045),
            0).applyQuaternion(vQuat).add(vPos).toArray() if mode == "over_tilt" else bumpPoint
        handPos = [lerp(startPt[0], recoilTarget[0], pullW), lerp(startPt[1], recoilTarget[1], pullW), lerp(startPt[2],
            recoilTarget[2], pullW)]
        handShape = HAND_PRESETS.open_gesture if mode == "bump_tip" else blendHandShape(HAND_PRESETS.cup_cradle,
            HAND_PRESETS.open_gesture, pullW)
        for i in range(3):
            put(handPos, i, lerp(handPos[i], domBase.pos[i], recover))
        handShape = blendHandShape(handShape, domBase.shape, recover)

    pose.hands[hand] = merge(domBase, pos=handPos, quat=vQuat.clone().multiply(spillFit.qHandInVessel).toArray()
        if spillFit and gripWeight else None, hold=gripWeight if spillFit else 0, swivel=lerp(default(domBase.swivel,
        -0.58), -0.20, glide(0.02, uBump, u) * (1 - recover)), roll=lerp(domBase.roll or 0, 0.35, startleEnv),
        floor=domBase.floor if nil(opts.floor) else opts.floor, shape=handShape)

    # Non-dominant hand also lifts slightly in sympathetic startle
    offHand = 1 - hand
    offBase = basePose.hands[offHand]
    if startleEnv > 1e-4:
        pose.hands[offHand] = merge(offBase, pos=[offBase.pos[0] - 0.03 * s * startleEnv * sn,
            offBase.pos[1] + 0.06 * s * startleEnv, offBase.pos[2] - 0.03 * s * startleEnv * cs],
            shape=blendHandShape(offBase.shape, HAND_PRESETS.open_gesture, startleEnv * 0.75))

    if spillFit:
        bindVessel(pose, hand, opts.vessel, spillFit.gripLocal, spillFit.handleYaw)
    minY = vesselLowestY(vPos, vQuat, profile)

    return Obj(pose=pose, props=Obj(vessel=Obj(pos=[vPos.x, vPos.y, vPos.z], quat=vesselOrientation(vQuat, spillFit),
        minY=minY, tipAngle=tipAngle, spillAngle=spillAngle, held=u >= uBump and u < 0.72 if spillFit
        else mode == "over_tilt" and tSec < tReactionStart, preset=presetKey)), fluidState=Obj(fill=fill,
        fluid=fluidKey, time=tSec - tStart, vesselVolume=vesselVolume, spilledVolume=spilledVolume,
        totalVolume=initialVolume, slosh=slosh, puddle=puddle, spilling=maxSpillVolume > 0 and tSec > tSpillOnset
        and tSec < tSpillEnd, phase=spillPhaseAt(u), u=u), contacts=Obj(phase=spillPhaseAt(u), mode=mode, hand=hand,
        startleActive=tSec >= tReactionStart and u < 1, reactionLatency=reactionLatency, tSpillOnset=tSpillOnset,
        tSpillEnd=tSpillEnd, tReactionStart=tReactionStart, puddleCenter=puddleCenter, surfaceY=surfaceY))

def applySpillReaction(figure=undefined, basePose=undefined, opts=undefined, *_):
    """Applies `poseSpillReaction` to `figure`, optional `vessel`, `fluidVisual`, and `puddleMesh`."""
    if opts is undefined:
        opts = Obj()
    opts = vesselOptions(opts)
    res = poseSpillReaction(figure, basePose, opts)
    figure.applyPose(res.pose)
    stage = figure.root.parent

    if get(opts.vessel, "isObject3D"):
        v = res.props.vessel
        setStageTransform(opts.vessel, stage, V(v.pos[0], v.pos[1], v.pos[2]), T.Quaternion(v.quat[0], v.quat[1],
            v.quat[2], v.quat[3]))
        setVesselHeldTag(opts.vessel, v.held)
    if get(opts.saucer, "isObject3D") and res.props.saucer:
        sc = res.props.saucer
        setStageTransform(opts.saucer, stage, V(sc.pos[0], sc.pos[1], sc.pos[2]), T.Quaternion(sc.quat[0], sc.quat[1],
            sc.quat[2], sc.quat[3]))
        setVesselHeldTag(opts.saucer, sc.held)
    if opts.fluidVisual and callable(get(opts.fluidVisual, "setState")):
        src = res.fluidState
        fill, slosh, time = src.fill, src.slosh, src.time
        up = V(-math.tan(slosh.tiltZ), 1,
            math.tan(slosh.tiltX)).applyQuaternion(T.Quaternion(*res.props.vessel.quat).invert())
        updateLiquid(opts.fluidVisual, fill, math.atan2(up.z, up.y), -math.atan2(up.x, up.y), time)
    elif callable(get(get(get(opts.vessel, "userData"), "api"), "setLevel")):
        opts.vessel.userData.api.setLevel(res.fluidState.fill)
    if opts.puddleMesh and callable(get(opts.puddleMesh, "setState")):
        opts.puddleMesh.setState(res.fluidState.puddle)
    return res

# ============================================================================
# 6. UNIFIED DRINK CATALOG
# ============================================================================
posePourSequence = posePourDrink
applyPourSequence = applyPourDrink

DRINK_CATALOG = freeze_data(Obj(holds=DRINK_HOLDS, fluids=freeze_data(from_entries([[k,
    freeze_data(merge(DRINK_FLUIDS[k], appearance=FLUID_APPEARANCE[k]))] for k in keys(DRINK_FLUIDS)])),
    vessels=freeze_data(from_entries([[k, freeze_data(merge(VESSEL_PROFILES[k], ergonomics=VESSEL_ERGONOMICS[k]))]
    for k in keys(VESSEL_PROFILES)])), visuals=freeze_data(Obj(createFluidVesselVisual=createFluidVesselVisual,
    createPourStreamMesh=createPourStreamMesh, createSpillPuddleMesh=createSpillPuddleMesh)),
    actions=freeze_data(Obj(poseDrinkSequence=poseDrinkSequence, applyDrinkSequence=applyDrinkSequence,
    posePourDrink=posePourDrink, applyPourDrink=applyPourDrink, posePourSequence=posePourSequence,
    applyPourSequence=applyPourSequence, poseSpillReaction=poseSpillReaction, applySpillReaction=applySpillReaction))))
