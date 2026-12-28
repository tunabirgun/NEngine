# SPDX-License-Identifier: MIT
# Translated from src/validation/spatial_tags.js. Do not edit.
"""NEngine Spatial Metadata Tagging

Builders attach declarative spatial metadata to Three.js scene objects once;
the 22-gate spatial auditor reads these tags back without modifying scene state.
Every tag lives under `object.userData.nx` so one object can act as furniture,
own support surfaces, and stack child props cleanly.
"""
import math
from ..js import (Error, Float32Array, Obj, RangeError, assign, at, default, div, every, fields, freeze_data, get,
    includes, irange, is_finite, is_integer, length, max_pair, merge, nil, set_item, slice_of, text, truthy, undefined)
from ..core.three import THREE
from .geometry import convexHull2D, polygonCentroid

EDGE_CLASSES = freeze_data(["free", "user_edge", "wall_backed", "open_side", "bounded"])
SURFACE_TYPES = freeze_data(["table", "desk", "counter", "bench", "pedestal", "shelf", "ledge", "floor"])
BASE_BAND = 0.006

autoId = 0
_invMat = THREE.Matrix4()
_relMat = THREE.Matrix4()
_instMat = THREE.Matrix4()
_instWorldMat = THREE.Matrix4()
_tmpVec = THREE.Vector3()

def slot(obj, *_):
    return obj.userData.nx or set_item(obj.userData, "nx", Obj())

def nextId(obj, prefix):
    global autoId
    return obj.name if truthy(obj.name) else f"{text(prefix)}.{((autoId := autoId + 1))}"

def hullsFromTriangles(tris, band=undefined):
    if band is undefined:
        band = BASE_BAND
    minY = math.inf
    maxY = -math.inf
    for i in range(1, len(tris), 3):
        y = tris[i]
        if y < minY:
            minY = y
        if y > maxY:
            maxY = y
    base = []
    full = []
    for i in range(0, len(tris), 3):
        full.append([tris[i], tris[i + 2]])
        if tris[i + 1] <= minY + band:
            base.append([tris[i], tris[i + 2]])
    baseHull = convexHull2D(base)
    fullHull = convexHull2D(full)
    minX = math.inf
    maxX = -math.inf
    minZ = math.inf
    maxZ = -math.inf
    for i in range(len(fullHull)):
        x = fullHull[i][0]
        z = fullHull[i][1]
        if x < minX:
            minX = x
        if x > maxX:
            maxX = x
        if z < minZ:
            minZ = z
        if z > maxZ:
            maxZ = z
    return Obj(minY=minY, maxY=maxY, minX=minX, maxX=maxX, minZ=minZ, maxZ=maxZ, baseHull=baseHull, fullHull=fullHull)

# Accepts the legacy `[x, z]` pair, a full `[x, y, z]`, or `'measured'` to adopt the centre of
# the accompanying `body`; `null` when absent, which keeps margins on the base-hull centroid.
def readCom(spec, label):
    com = get(spec.body, "com") if spec.com == "measured" else spec.com
    if nil(com):
        if spec.com == "measured":
            raise RangeError(f"{text(label)}: com 'measured' needs a body")
        return None
    if not isinstance(com, list) or len(com) != 2 and len(com) != 3 or not every(com, is_finite):
        raise RangeError(f"{text(label)}: com must be [x, z] or [x, y, z] in finite metres")
    return slice_of(com)

def readMass(mass):
    return mass if is_finite(mass) and mass > 0 else None

def localComOf(tag):
    """Local centre of mass `[x, y, z]` of a prop tag. A two-part `com` supplies x and z, a missing
    one falls back to the base-hull centroid, and the missing height is the middle of the prop.
    Every auditor and the placement solver read `com` through this function.
    """
    com = tag.com
    if com and length(com) == 3:
        return com
    c = com or polygonCentroid(tag.localBaseHull)
    return [c[0], (tag.localMinY + tag.localMaxY) * 0.5, c[1]]

# Records the measured body behind a tag, whatever `com` the margins use, so that stacks weigh
# real masses and plausibility audits can check the object against its variant row.
def attachPhysics(obj, spec):
    if not truthy(spec.body):
        return
    slot(obj).physics = Obj(mass=spec.body.mass, com=slice_of(spec.body.com), inertia=slice_of(spec.body.inertia),
        volume=spec.body.volume, bounds=spec.body.bounds or None, support=spec.body.support or None,
        variant=spec.variant if truthy(spec.variant) else None)

def tagSurface(obj, spec):
    """Declares a horizontal support plane owned by `obj` (owner-local coordinates).
    spec: { id, type, topY, rect: { minX, maxX, minZ, maxZ } | polygon: [[x, z]], edges, underApronY }
    """
    if not includes(SURFACE_TYPES, get(spec, "type")):
        raise Error(f"tagSurface: unknown type {text(get(spec, "type"))}")
    polygon = undefined
    classes = undefined
    if get(spec, "rect"):
        src = get(spec, "rect")
        minX, maxX, minZ, maxZ = src.minX, src.maxX, src.minZ, src.maxZ
        polygon = [[minX, minZ], [maxX, minZ], [maxX, maxZ], [minX, maxZ]]
        e = get(spec, "edges") if truthy(get(spec, "edges")) else Obj()
        classes = [e.minZ or "free", e.maxX or "free", e.maxZ or "free", e.minX or "free"]
    elif get(spec, "circle"):
        src_2 = get(spec, "circle")
        cx, cz, radius, segments = fields(src_2, cx=0, cz=0, radius=undefined, segments=24)
        if not is_finite(radius) or radius <= 0:
            raise RangeError(f"tagSurface: circle.radius must be finite and positive (got {text(radius)})")
        if not is_integer(segments) or segments < 8:
            raise RangeError(f"tagSurface: circle.segments must be an integer >= 8 (got {text(segments)})")
        edgeClass = get(spec, "edges") if isinstance(get(spec, "edges"), str) else "free"
        def fn(_, i):
            a = div(i, segments) * math.pi * 2
            return [cx + math.cos(a) * radius, cz + math.sin(a) * radius]
        polygon = [fn(undefined, i) for i in irange(segments)]
        classes = slice_of(get(spec, "edges")) if isinstance(get(spec, "edges"), list) else [edgeClass for _ in polygon]
    else:
        polygon = [[p[0], p[1]] for p in get(spec, "polygon")]
        classes = slice_of(get(spec, "edges") if truthy(get(spec, "edges")) else ["free" for _ in polygon])
    for c in classes:
        if not includes(EDGE_CLASSES, c):
            raise Error(f"tagSurface: unknown edge class {text(c)}")
    tag = Obj(id=get(spec, "id") if truthy(get(spec, "id")) else f"{text(nextId(obj, "surface"))}.top", type=get(spec,
        "type"), topY=get(spec, "topY"), polygon=polygon, classes=classes, underApronY=get(spec,
        "underApronY") if is_finite(get(spec, "underApronY")) else None)
    nx = slot(obj)
    (nx.surfaces if truthy(nx.surfaces) else set_item(nx, "surfaces", [])).append(tag)
    return tag

def tagProp(obj, spec=undefined):
    """Declares a movable prop whose local origin sits on its resting plane (bottomY = 0 by default)."""
    if spec is undefined:
        spec = Obj()
    tris = localTriangles(obj)
    if not len(tris):
        raise Error(f"tagProp: {text(spec.id if truthy(spec.id) else obj.name)} has no collidable geometry")
    hulls = hullsFromTriangles(tris)
    stackTop = None
    if spec.stackTop:
        s = spec.stackTop
        hull = s.hull
        if not hull and is_finite(s.radius):
            hull = [[s.radius * math.cos(i * math.pi / 10), s.radius * math.sin(i * math.pi / 10)] for i in range(20)]
        if not hull and s.rect:
            hull = [[s.rect.minX, s.rect.minZ], [s.rect.maxX, s.rect.minZ], [s.rect.maxX, s.rect.maxZ], [s.rect.minX,
                s.rect.maxZ]]
        stackTop = Obj(y=s.y, hull=hull or hulls.fullHull, kind=s.kind if truthy(s.kind) else "flush")
    tag = Obj(id=spec.id if truthy(spec.id) else nextId(obj, "prop"), bottomY=spec.bottomY if is_finite(spec.bottomY)
        else 0, key=bool(spec.key), instrument=bool(spec.instrument), held=bool(spec.held), mounted=bool(spec.mounted),
        dynamic=bool(spec.dynamic), pairedGroup=spec.pairedGroup or None, shelfRow=spec.shelfRow or None,
        stackParentId=spec.stackParentId or None, stackKind=spec.stackKind or None, stackTop=stackTop,
        restOn=spec.restOn or None, com=readCom(spec, f"tagProp {text(spec.id if truthy(spec.id) else obj.name)}"),
        mass=readMass(spec.mass), tris=tris, localMinY=hulls.minY, localMaxY=hulls.maxY, localMinX=hulls.minX,
        localMaxX=hulls.maxX, localMinZ=hulls.minZ, localMaxZ=hulls.maxZ, localBaseHull=convexHull2D(spec.footprint)
        if spec.footprint else hulls.baseHull, localFullHull=hulls.fullHull)
    slot(obj).prop = tag
    attachPhysics(obj, spec)
    return tag

# Recomputes cached collision data after a prop's static geometry changes.
def refreshPropGeometry(obj):
    tag = get(obj.userData.nx, "prop")
    if not tag:
        return None
    tag.tris = localTriangles(obj)
    hulls = hullsFromTriangles(tag.tris)
    assign(tag, Obj(localMinY=hulls.minY, localMaxY=hulls.maxY, localMinX=hulls.minX, localMaxX=hulls.maxX,
        localMinZ=hulls.minZ, localMaxZ=hulls.maxZ, localBaseHull=hulls.baseHull, localFullHull=hulls.fullHull))
    return tag

def tagFurniture(obj, spec):
    """Declares static furniture. `solids` are owner-local boxes [{ name, min: [x,y,z], max: [x,y,z] }].
    Desks list top and legs separately so chairs can occupy knee space cleanly.
    """
    if not isinstance(spec.solids, list) or not length(spec.solids):
        raise Error("tagFurniture: solids required")
    tag = Obj(id=spec.id if truthy(spec.id) else nextId(obj, "furniture"), kind=spec.kind if truthy(spec.kind)
        else "furniture", solids=[Obj(name=s.name if truthy(s.name) else "solid", min=slice_of(s.min),
        max=slice_of(s.max)) for s in spec.solids], cabinetry=bool(spec.cabinetry),
        seatY=spec.seatY if is_finite(spec.seatY) else None, pairedSurfaceId=spec.pairedSurfaceId or None,
        wallBacked=spec.wallBacked or None, corridorExempt=bool(spec.corridorExempt),
        grounded=spec.grounded is not False, allowContactWith=slice_of(spec.allowContactWith)
        if truthy(spec.allowContactWith) else [], com=readCom(spec,
        f"tagFurniture {text(spec.id if truthy(spec.id) else obj.name)}"), mass=readMass(spec.mass))
    slot(obj).furniture = tag
    attachPhysics(obj, spec)
    return tag

BORDER_EDGE_CLASSES = freeze_data(["solid", "open", "portal"])

# Declares a wall plane (owner-local point and inward normal) for wall-backed & hard wall checks.
def tagWall(obj, spec):
    tag = Obj(id=spec.id if truthy(spec.id) else nextId(obj, "wall"), point=slice_of(spec.point),
        normal=slice_of(spec.normal), hard=spec.hard is not False, mode=spec.mode or "halfspace", thickness=max_pair(0,
        spec.thickness) if is_finite(spec.thickness) else 0, uMin=spec.uMin if is_finite(spec.uMin) else -math.inf,
        uMax=spec.uMax if is_finite(spec.uMax) else math.inf, yMin=spec.yMin if is_finite(spec.yMin) else -math.inf,
        yMax=spec.yMax if is_finite(spec.yMax) else math.inf, tangent=slice_of(spec.tangent) if truthy(spec.tangent)
        else None, openings=[merge(op) for op in spec.openings] if isinstance(spec.openings, list) else [],
        ignore=slice_of(spec.ignore) if truthy(spec.ignore) else [])
    nx = slot(obj)
    (nx.walls if truthy(nx.walls) else set_item(nx, "walls", [])).append(tag)
    return tag

# Declares an explicit physical border (plane, slab, or 2D segment).
def tagBorder(obj, spec):
    kind = spec.kind if truthy(spec.kind) else "plane"
    tag = Obj(id=spec.id if truthy(spec.id) else nextId(obj, "border"), kind=kind,
        point=slice_of(spec.point) if truthy(spec.point) else None, normal=slice_of(spec.normal) if truthy(spec.normal)
        else None, tangent=slice_of(spec.tangent) if truthy(spec.tangent) else None,
        a=slice_of(spec.a) if truthy(spec.a) else None, b=slice_of(spec.b) if truthy(spec.b) else None,
        side=spec.side or None, thickness=max_pair(0, spec.thickness) if is_finite(spec.thickness) else 0,
        uMin=spec.uMin if is_finite(spec.uMin) else -math.inf, uMax=spec.uMax if is_finite(spec.uMax) else math.inf,
        yMin=spec.yMin if is_finite(spec.yMin) else -math.inf, yMax=spec.yMax if is_finite(spec.yMax) else math.inf,
        openings=[merge(op) for op in spec.openings] if isinstance(spec.openings, list) else [],
        appliesTo=slice_of(spec.appliesTo) if isinstance(spec.appliesTo, list) else None,
        ignore=slice_of(spec.ignore) if truthy(spec.ignore) else [])
    nx = slot(obj)
    (nx.borders if truthy(nx.borders) else set_item(nx, "borders", [])).append(tag)
    return tag

# Declares a room or compartment enclosure polygon (possibly concave) with optional pockets & ceiling.
def tagEnclosure(obj, spec):
    polygon = undefined
    edges = undefined
    if spec.rect:
        src = spec.rect
        minX, maxX, minZ, maxZ = src.minX, src.maxX, src.minZ, src.maxZ
        polygon = [[minX, minZ], [maxX, minZ], [maxX, maxZ], [minX, maxZ]]
        e = spec.edges if truthy(spec.edges) else Obj()
        edges = [e.minZ or "solid", e.maxX or "solid", e.maxZ or "solid", e.minX or "solid"]
    else:
        polygon = [[p[0], p[1]] for p in spec.polygon]
        edges = slice_of(spec.edges if truthy(spec.edges) else ["solid" for _ in polygon])
    tag = Obj(id=spec.id if truthy(spec.id) else nextId(obj, "enclosure"), scope=spec.scope or "room", polygon=polygon,
        edges=edges, minY=spec.minY if is_finite(spec.minY) else None, maxY=spec.maxY if is_finite(spec.maxY) else None,
        arch=merge(spec.arch) if truthy(spec.arch) else None, pockets=[merge(p) for p in spec.pockets]
        if isinstance(spec.pockets, list) else [], surfaceIds=slice_of(spec.surfaceIds) if isinstance(spec.surfaceIds,
        list) else None, ignore=slice_of(spec.ignore) if truthy(spec.ignore) else [])
    nx = slot(obj)
    (nx.enclosures if truthy(nx.enclosures) else set_item(nx, "enclosures", [])).append(tag)
    return tag

# Declares a keep-out exclusion zone (box, extruded polygon, or vertical cylinder).
def tagExclusionZone(obj, spec):
    shape = spec.shape or ("box" if truthy(spec.min) and truthy(spec.max) else "cylinder" if is_finite(spec.radius)
        else "polygon")
    tag = Obj(id=spec.id if truthy(spec.id) else nextId(obj, "exclusion"), shape=shape,
        min=slice_of(spec.min) if truthy(spec.min) else None, max=slice_of(spec.max) if truthy(spec.max) else None,
        rect=merge(spec.rect) if spec.rect else None, polygon=[[p[0], p[1]] for p in spec.polygon]
        if truthy(spec.polygon) else None, center=slice_of(spec.center) if truthy(spec.center) else None,
        radius=spec.radius if is_finite(spec.radius) else 0, yMin=spec.yMin if is_finite(spec.yMin) else -math.inf,
        yMax=spec.yMax if is_finite(spec.yMax) else math.inf, appliesTo=slice_of(spec.appliesTo)
        if isinstance(spec.appliesTo, list) else None, ignore=slice_of(spec.ignore) if truthy(spec.ignore) else [])
    nx = slot(obj)
    (nx.exclusionZones if truthy(nx.exclusionZones) else set_item(nx, "exclusionZones", [])).append(tag)
    return tag

# Declares a walking path: owner-local XZ polyline swept by a body radius.
def tagWalkCorridor(obj, spec):
    tag = Obj(id=spec.id if truthy(spec.id) else nextId(obj, "corridor"), path=[[p[0], p[1]] for p in spec.path],
        floorY=spec.floorY or 0, ignore=slice_of(spec.ignore) if truthy(spec.ignore) else [])
    nx = slot(obj)
    (nx.corridors if truthy(nx.corridors) else set_item(nx, "corridors", [])).append(tag)
    return tag

# Declares a door leaf sweep: owner-local hinge [x, z], leaf radius, and XZ angle span.
def tagDoorSwing(obj, spec):
    tag = Obj(id=spec.id if truthy(spec.id) else nextId(obj, "door"), hinge=slice_of(spec.hinge), radius=spec.radius,
        fromAngle=spec.fromAngle, toAngle=spec.toAngle, ignore=slice_of(spec.ignore) if truthy(spec.ignore) else [])
    nx = slot(obj)
    (nx.doors if truthy(nx.doors) else set_item(nx, "doors", [])).append(tag)
    return tag

# Declares a focal point the camera must see unobstructed and keep inside frame margins.
def tagFocalTarget(obj, spec=undefined):
    if spec is undefined:
        spec = Obj()
    tag = Obj(id=spec.id if truthy(spec.id) else nextId(obj, "focal"), offset=slice_of(spec.offset)
        if truthy(spec.offset) else [0, 0, 0], radius=spec.radius if is_finite(spec.radius) else 0.05,
        mustFrame=spec.mustFrame is not False, ignore=spec.ignore if truthy(spec.ignore) else [])
    slot(obj).focal = tag
    return tag

# Declares a figure head sphere for head-to-head and head-to-instrument silhouette gaps.
def tagHead(obj, spec=undefined):
    if spec is undefined:
        spec = Obj()
    tag = Obj(id=spec.id if truthy(spec.id) else nextId(obj, "head"), radius=spec.radius if is_finite(spec.radius)
        else 0.12)
    slot(obj).head = tag
    return tag

# Gathers every tag under `root`, skipping invisible subtrees.
def collectTags(root):
    out = Obj(surfaces=[], props=[], furniture=[], walls=[], borders=[], enclosures=[], exclusionZones=[], corridors=[],
        doors=[], focals=[], heads=[], figures=[])
    def visit(o, *_):
        if not o.visible:
            return
        nx = o.userData.nx
        if nx:
            if truthy(nx.surfaces):
                for i in range(length(nx.surfaces)):
                    out.surfaces.append(Obj(obj=o, tag=nx.surfaces[i]))
            if nx.prop:
                out.props.append(Obj(obj=o, tag=nx.prop))
            if truthy(nx.furniture):
                out.furniture.append(Obj(obj=o, tag=nx.furniture))
            if truthy(nx.walls):
                for i in range(length(nx.walls)):
                    out.walls.append(Obj(obj=o, tag=nx.walls[i]))
            if truthy(nx.borders):
                for i in range(length(nx.borders)):
                    out.borders.append(Obj(obj=o, tag=nx.borders[i]))
            if truthy(nx.enclosures):
                for i in range(length(nx.enclosures)):
                    out.enclosures.append(Obj(obj=o, tag=nx.enclosures[i]))
            if truthy(nx.exclusionZones):
                for i in range(length(nx.exclusionZones)):
                    out.exclusionZones.append(Obj(obj=o, tag=nx.exclusionZones[i]))
            if truthy(nx.corridors):
                for i in range(length(nx.corridors)):
                    out.corridors.append(Obj(obj=o, tag=nx.corridors[i]))
            if truthy(nx.doors):
                for i in range(length(nx.doors)):
                    out.doors.append(Obj(obj=o, tag=nx.doors[i]))
            if nx.focal:
                out.focals.append(Obj(obj=o, tag=nx.focal))
            if nx.head:
                out.heads.append(Obj(obj=o, tag=nx.head))
        if o.userData.figure or o.userData.nxFigure or get(o.userData, "isHumanFigure"):
            out.figures.append(o)
        for i in range(length(o.children)):
            visit(o.children[i])
    visit(root)
    return out



# Written by hand: numpy vectorization of localTriangles.
import numpy as _np


def localTriangles(obj):
    """Triangle soup of every collidable mesh under `obj`, expressed in obj-local coordinates."""
    obj.updateWorldMatrix(True, True)
    _invMat.copy(obj.matrixWorld).invert()
    chunks = []

    def visit(o, *_):
        if o != obj and get(get(o, "userData").nx, "prop"):
            return
        if get(o, "isMesh") and not get(o, "userData").nxNoCollide:
            pos = get(o, "geometry").attributes.position
            idx = get(o, "geometry").index
            if get(o, "isBatchedMesh") and callable(get(o, "getMatrixAt")) and callable(get(o, "getGeometryIdAt")):
                instInfo = get(o, "_instanceInfo") if isinstance(get(o, "_instanceInfo"), list) else None
                geoInfo = get(o, "_geometryInfo") if isinstance(get(o, "_geometryInfo"), list) else None
                slotCount = len(instInfo) if truthy(instInfo) else max(default(get(o, "instanceCount"), 0),
                    default(undefined if nil(get(o, "userData").nxBatchInstances) else length(get(o,
                    "userData").nxBatchInstances), 0))
                p_arr = _np.asarray(pos.array, dtype=_np.float64)[:pos.count * 3].reshape(-1, 3)
                idx_arr = _np.asarray(idx.array, dtype=_np.int64)[:idx.count] if idx else None
                for iid in irange(slotCount):
                    if truthy(instInfo):
                        info = at(instInfo, iid)
                        if not info or not truthy(info.active) or not info.visible:
                            continue
                    elif callable(get(o, "getVisibleAt")):
                        vis = False
                        try:
                            vis = bool(o.getVisibleAt(iid))
                        except Error:
                            continue
                        if not vis:
                            continue
                    gid = -1
                    if truthy(instInfo):
                        gid = instInfo[iid].geometryIndex
                    else:
                        try:
                            gid = o.getGeometryIdAt(iid)
                        except Error:
                            continue
                    if not is_integer(gid) or gid < 0:
                        continue
                    if geoInfo and (not at(geoInfo, gid) or not truthy(geoInfo[gid].active)):
                        continue
                    range_ = None
                    if callable(get(o, "getGeometryRangeAt")):
                        try:
                            range_ = o.getGeometryRangeAt(gid)
                        except Error:
                            continue
                    try:
                        o.getMatrixAt(iid, _instMat)
                    except Error:
                        continue
                    _instWorldMat.multiplyMatrices(get(o, "matrixWorld"), _instMat)
                    _relMat.multiplyMatrices(_invMat, _instWorldMat)
                    m = _np.asarray(_relMat.elements, dtype=_np.float64).reshape(4, 4).T
                    if idx_arr is not None and range_:
                        start = int(default(range_.start if nil(range_.indexStart) else range_.indexStart, 0))
                        count = int(default(range_.count if nil(range_.indexCount) else range_.indexCount, 0))
                        pts = p_arr[idx_arr[start:start + count]]
                    elif range_:
                        start = int(default(range_.vertexStart, 0))
                        count = int(default(range_.vertexCount, 0))
                        pts = p_arr[start:start + count]
                    else:
                        continue
                    if len(pts):
                        chunks.append((pts @ m[:3, :3].T + m[:3, 3]).astype(_np.float32).ravel())
            else:
                _relMat.multiplyMatrices(_invMat, get(o, "matrixWorld"))
                p_arr = _np.asarray(pos.array, dtype=_np.float64)[:pos.count * 3].reshape(-1, 3)
                if idx:
                    pts = p_arr[_np.asarray(idx.array, dtype=_np.int64)[:idx.count]]
                else:
                    pts = p_arr
                if len(pts):
                    m = _np.asarray(_relMat.elements, dtype=_np.float64).reshape(4, 4).T
                    tr = pts @ m[:3, :3].T + m[:3, 3]
                    if m[3, 0] or m[3, 1] or m[3, 2] or m[3, 3] != 1.0:
                        w = pts @ m[3, :3] + m[3, 3]
                        tr = tr / w[:, None]
                    chunks.append(tr.astype(_np.float32).ravel())
        for child in get(o, "children"):
            visit(child)

    visit(obj)
    out = Float32Array(0)
    if chunks:
        merged = _np.ascontiguousarray(_np.concatenate(chunks) if len(chunks) > 1 else chunks[0], dtype=_np.float32)
        out.frombytes(merged.tobytes())
    return out
