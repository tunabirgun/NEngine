# SPDX-License-Identifier: MIT
# Translated from src/core/camera.js. Do not edit.
"""NEngine Orthographic Stage Camera & Caption-Safe Framing

Camera spec:
  { target: [x, y, z], azimuth (deg), elevation (deg), halfHeight (m),
    distance (m), shiftX (m), ccMatte (0..1) }

Azimuth 0 looks from +Z toward the target; positive azimuth orbits toward +X.
"""
import math
from ..js import (Obj, RangeError, default, define_properties, div, fields, get, irange, is_finite, is_object, length,
    merge, nil, number, put, rem, truthy, u32, undefined)
from . import three as T
from .math import DEG, lerp
from .env import CC_SAFE_RATIO

CAMERA_NEAR = 0.1
CAMERA_FAR = 60
CAMERA_DISTANCE = 24

# Reusable scratch vector for zero-GC camera evaluation.
_back = T.Vector3()

def createStageCamera(near=undefined, far=undefined):
    if near is undefined:
        near = CAMERA_NEAR
    if far is undefined:
        far = CAMERA_FAR
    return T.OrthographicCamera(-1, 1, 1, -1, near, far)

def cameraBasis(azimuth, elevation):
    az = azimuth * DEG
    el = elevation * DEG
    cosEl = math.cos(el)
    back = T.Vector3(cosEl * math.sin(az), math.sin(el), cosEl * math.cos(az))
    right = T.Vector3(math.cos(az), 0, -math.sin(az))
    up = T.Vector3().crossVectors(back, right).normalize()
    return Obj(back=back, right=right, up=up)

def pixelsPerMetre(camera, height, distance=None):
    """Pixels per metre in a picture of `height` pixels; a perspective camera also needs the distance to the subject."""
    if get(camera, "isOrthographicCamera"):
        return div(height * camera.zoom, camera.top - camera.bottom)
    if not number(distance) > 0:
        raise RangeError("A perspective camera needs the distance to the subject")
    return div(height * camera.zoom, 2 * distance * math.tan(camera.fov * DEG / 2))

def createProjector(camera, width, height):
    """Returns `(point, out)`, which writes the pixel position `[x, y, depth]` of a stage point `[x, y, z]`, y counted
    downwards and depth from -1 (near) to 1 (far). The camera is read once; call again after moving it.
    The returned function carries read-only `width`, `height`, and `perMetre(point)` (pixels per metre at a stage
    point; constant for a parallel camera).
    """
    camera.updateWorldMatrix(True, False)
    camera.updateMatrixWorld(True)
    m = T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    ortho = bool(get(camera, "isOrthographicCamera"))
    orthoScale = pixelsPerMetre(camera, height) if ortho else 0
    eye = T.Vector3().setFromMatrixPosition(camera.matrixWorld)
    fwd = camera.getWorldDirection(T.Vector3())
    perspK = 0 if ortho else div(height * camera.zoom, 2 * math.tan(camera.fov * DEG / 2))
    v = T.Vector3()
    def project(point, out=undefined, *_):
        if out is undefined:
            out = [0, 0, 0]
        v.set(point[0], point[1], point[2]).applyMatrix4(m)
        put(out, 0, (v.x + 1) * 0.5 * width)
        put(out, 1, (1 - v.y) * 0.5 * height)
        put(out, 2, v.z)
        return out
    def perMetre(point, *_):
        if ortho:
            return orthoScale
        if not truthy(point):
            raise RangeError("A perspective camera needs a stage point")
        x = point.x if get(point, "isVector3") else point[0]
        y = point.y if get(point, "isVector3") else point[1]
        z = point.z if get(point, "isVector3") else point[2]
        d = (x - eye.x) * fwd.x + (y - eye.y) * fwd.y + (z - eye.z) * fwd.z
        return perspK / d if d > 0 else 0
    project = define_properties(project, Obj(width=Obj(value=width, enumerable=True), height=Obj(value=height,
        enumerable=True), perMetre=Obj(value=perMetre, enumerable=True)))
    return project

def isShotSpec(camera):
    return bool(camera and is_object(camera) and not get(camera, "isCamera") and isinstance(camera.target,
        list) and length(camera.target) >= 3 and is_finite(camera.azimuth) and is_finite(camera.elevation)
        and camera.halfHeight > 0)

def createView(camera, width, height):
    """Wraps a three.js camera or a shot `{ target, azimuth, elevation, halfHeight, distance, shiftX }` for a picture
    of `width` by `height` pixels. Returns `{ camera, width, height, update(), project, toCamera(point, out) }`.
    `toCamera` returns `{ direction, distance }` from a stage point towards the camera, ending at the near plane
    for a parallel camera and at eye minus `near` for a perspective camera. Call `update()` after moving the camera.
    """
    if not width > 0 or not height > 0:
        raise RangeError("createView: width and height must be positive")
    cam = undefined
    if get(camera, "isCamera"):
        cam = camera
    elif isShotSpec(camera):
        cam = createStageCamera(default(camera.near, CAMERA_NEAR), default(camera.far, CAMERA_FAR))
        applyCamSpec(cam, camera, div(width, height))
    else:
        raise RangeError("createView: expected a three.js camera or a shot { target, azimuth, elevation, halfHeight }")

    m = T.Matrix4()
    eye = T.Vector3()
    fwd = T.Vector3()
    back = T.Vector3()
    v = T.Vector3()
    ortho = bool(get(cam, "isOrthographicCamera"))
    orthoScale = 0
    perspK = 0

    def update(*_):
        nonlocal ortho, orthoScale, perspK
        cam.updateWorldMatrix(True, False)
        cam.updateMatrixWorld(True)
        m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
        eye.setFromMatrixPosition(cam.matrixWorld)
        cam.getWorldDirection(fwd)
        back.copy(fwd).negate()
        ortho = bool(get(cam, "isOrthographicCamera"))
        orthoScale = pixelsPerMetre(cam, height) if ortho else 0
        perspK = 0 if ortho else div(height * cam.zoom, 2 * math.tan(cam.fov * DEG / 2))
        return view

    def project(point, out=undefined, *_):
        if out is undefined:
            out = [0, 0, 0]
        v.set(point[0], point[1], point[2]).applyMatrix4(m)
        put(out, 0, (v.x + 1) * 0.5 * width)
        put(out, 1, (1 - v.y) * 0.5 * height)
        put(out, 2, v.z)
        return out
    def perMetre(point, *_):
        if ortho:
            return orthoScale
        if not truthy(point):
            raise RangeError("A perspective camera needs a stage point")
        x = point.x if get(point, "isVector3") else point[0]
        y = point.y if get(point, "isVector3") else point[1]
        z = point.z if get(point, "isVector3") else point[2]
        d = (x - eye.x) * fwd.x + (y - eye.y) * fwd.y + (z - eye.z) * fwd.z
        return perspK / d if d > 0 else 0
    project = define_properties(project, Obj(width=Obj(value=width, enumerable=True), height=Obj(value=height,
        enumerable=True), perMetre=Obj(value=perMetre, enumerable=True)))

    def toCamera(point, out=undefined, *_):
        if out is undefined:
            out = Obj(direction=T.Vector3(), distance=0)
        if not truthy(out.direction):
            out.direction = T.Vector3()
        x = point.x if get(point, "isVector3") else point[0]
        y = point.y if get(point, "isVector3") else point[1]
        z = point.z if get(point, "isVector3") else point[2]
        if ortho:
            out.direction.copy(back)
            along = (x - eye.x) * fwd.x + (y - eye.y) * fwd.y + (z - eye.z) * fwd.z
            out.distance = max(0, along - cam.near)
        else:
            out.direction.set(eye.x - x, eye.y - y, eye.z - z)
            len_ = out.direction.length()
            if len_ > 1e-12:
                out.direction.divideScalar(len_)
            else:
                out.direction.copy(back)
            along = (x - eye.x) * fwd.x + (y - eye.y) * fwd.y + (z - eye.z) * fwd.z
            out.distance = len_ * (1 - div(cam.near, along)) if along > cam.near else 0
        return out

    view = Obj(camera=cam, width=width, height=height, update=update, project=project, toCamera=toCamera)
    return update()

def applyCamSpec(camera, spec, aspect=undefined):
    """Writes a serializable camera spec onto an OrthographicCamera.
    Pure: identical spec and aspect always produce bit-identical matrices.
    """
    if aspect is undefined:
        aspect = 16 / 9
    az = spec.azimuth * DEG
    el = spec.elevation * DEG
    cosEl = math.cos(el)
    _back.set(cosEl * math.sin(az), math.sin(el), cosEl * math.cos(az))

    distance = default(spec.distance, CAMERA_DISTANCE)
    halfW = spec.halfHeight * aspect
    shift = spec.shiftX or 0

    camera.position.set(spec.target[0], spec.target[1], spec.target[2]).addScaledVector(_back, distance)
    camera.up.set(0, 1, 0)
    camera.lookAt(spec.target[0], spec.target[1], spec.target[2])
    camera.left = -halfW + shift
    camera.right = halfW + shift
    camera.top = spec.halfHeight
    camera.bottom = -spec.halfHeight
    camera.near = default(spec.near, CAMERA_NEAR)
    camera.far = default(spec.far, CAMERA_FAR)
    camera.zoom = 1
    if camera.view:
        camera.clearViewOffset()
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld(True)
    return camera

def lerpCamSpec(a, b, u):
    return merge(Obj(target=[lerp(a.target[0], b.target[0], u), lerp(a.target[1], b.target[1], u), lerp(a.target[2],
        b.target[2], u)], azimuth=lerp(a.azimuth, b.azimuth, u), elevation=lerp(a.elevation, b.elevation, u),
        halfHeight=math.exp(lerp(math.log(a.halfHeight), math.log(b.halfHeight), u)), distance=lerp(default(a.distance,
        CAMERA_DISTANCE), default(b.distance, CAMERA_DISTANCE), u)), Obj() if nil(a.near) and nil(b.near)
        else Obj(near=lerp(default(a.near, CAMERA_NEAR), default(b.near, CAMERA_NEAR), u)),
        Obj() if nil(a.far) and nil(b.far) else Obj(far=lerp(default(a.far, CAMERA_FAR), default(b.far, CAMERA_FAR),
        u)), shiftX=lerp(a.shiftX or 0, b.shiftX or 0, u), 
# Hold the caption matte across any move whose start or end requires it.
ccMatte=a.ccMatte or 0 if u <= 0 else b.ccMatte or 0 if u >= 1 else max(a.ccMatte or 0, b.ccMatte or 0))

def bridgeCamSpec(a, b, u, opts=undefined):
    """C2-continuous quintic camera bridge between two specs (`a -> b`) with optional
    Van Wijk-Nuij pull-back zoom arc (`arcLift` in log-halfHeight) and jib crane
    elevation lift (`elevLift` in degrees). Velocity and acceleration are identically
    zero at u=0 and u=1 so adjacent shots connect without hard cuts or jerks.
    """
    arcLift, elevLift, maxHalfHeight = fields(opts, arcLift=0, elevLift=0, maxHalfHeight=None)
    t = 0 if u <= 0 else 1 if u >= 1 else u
    s = t * t * t * (t * (t * 6 - 15) + 10)  # C2 quintic smootherstep
    spec = lerpCamSpec(a, b, s)

    # Shortest-arc azimuth delta in degrees (guards against 359 -> 1 deg wrap).
    dAz = rem(rem(b.azimuth - a.azimuth, 360) + 540, 360) - 180
    spec.azimuth = a.azimuth + dAz * s

    sinPi = math.sin(math.pi * s)
    bell = sinPi * sinPi  # C2 symmetric bell: 0 at endpoints, 1 at s=0.5

    if arcLift > 0 and bell > 0:
        hh = spec.halfHeight * math.exp(arcLift * bell)
        if is_finite(maxHalfHeight) and number(maxHalfHeight) > 0:
            cap = max(maxHalfHeight, a.halfHeight, b.halfHeight)
            if hh > cap:
                hh = cap
        spec.halfHeight = hh

    if elevLift != 0 and bell > 0:
        spec.elevation += elevLift * bell

    return spec

def fitCameraToBounds(bounds, opts=undefined):
    """Frames world points (or a THREE.Box3) cleanly between the top margin and
    the lower safe-zone boundary (defaulting just above the 16:9 caption band).
    """
    if opts is undefined:
        opts = Obj()
    azimuth, elevation, aspect, top, bottom, side, distance, minHalfHeight = fields(opts, azimuth=45, elevation=22,
        aspect=undefined, top=0.07, bottom=undefined, side=0.06, distance=CAMERA_DISTANCE, minHalfHeight=0.2)
    if aspect is undefined:
        aspect = 16 / 9
    if bottom is undefined:
        bottom = CC_SAFE_RATIO - 0.022

    points = bounds
    if bounds and get(bounds, "isBox3"):
        points = []
        for i in range(8):
            points.append([bounds.max.x if u32(i) & 1 else bounds.min.x, bounds.max.y if u32(i) & 2 else bounds.min.y,
                bounds.max.z if u32(i) & 4 else bounds.min.z])

    src = cameraBasis(azimuth, elevation)
    back, right, up = src.back, src.right, src.up
    x0 = math.inf
    x1 = -math.inf
    y0 = math.inf
    y1 = -math.inf
    d0 = math.inf
    d1 = -math.inf

    for p in points:
        x = p[0] * right.x + p[1] * right.y + p[2] * right.z
        y = p[0] * up.x + p[1] * up.y + p[2] * up.z
        d = p[0] * back.x + p[1] * back.y + p[2] * back.z
        if x < x0:
            x0 = x
        if x > x1:
            x1 = x
        if y < y0:
            y0 = y
        if y > y1:
            y1 = y
        if d < d0:
            d0 = d
        if d > d1:
            d1 = d

    halfHeight = max(minHalfHeight, div(y1 - y0, 2 * (bottom - top)), div(div(x1 - x0, 2 * (1 - 2 * side)), aspect))
    band = (top + bottom) / 2
    cx = (x0 + x1) / 2
    cy = (y0 + y1) / 2 + halfHeight * (2 * band - 1)
    cd = (d0 + d1) / 2
    target = [cx * right.x + cy * up.x + cd * back.x, cx * right.y + cy * up.y + cd * back.y,
        cx * right.z + cy * up.z + cd * back.z]

    return Obj(target=target, azimuth=azimuth, elevation=elevation, halfHeight=halfHeight, distance=distance, shiftX=0,
        ccMatte=0)

def pointsOf(root, limit=60000):
    """Collects world-space vertices of every visible mesh under `root`, thinned
    to at most `limit` vertices while always retaining all mesh AABB corners.
    Reads drawn mesh vertices directly; call outside `restClothes()` for dressed figures.
    """
    root.updateMatrixWorld(True)
    meshes = []
    total = 0
    def visit(o, *_):
        nonlocal total
        if not o.visible:
            return
        if get(o, "isMesh") and get(get(o.geometry, "attributes"), "position"):
            meshes.append(o)
            total += o.geometry.attributes.position.count
        for child in o.children:
            visit(child)
    visit(root)

    stride = max(1, math.ceil(div(total, limit)))
    out = []
    v = T.Vector3()

    for mesh in meshes:
        pos = mesh.geometry.attributes.position
        for i in irange(0, pos.count, stride):
            v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld)
            out.append([v.x, v.y, v.z])
        if not mesh.geometry.boundingBox:
            mesh.geometry.computeBoundingBox()
        b = mesh.geometry.boundingBox
        if b:
            for i in range(8):
                v.set(b.max.x if u32(i) & 1 else b.min.x, b.max.y if u32(i) & 2 else b.min.y,
                    b.max.z if u32(i) & 4 else b.min.z).applyMatrix4(mesh.matrixWorld)
                out.append([v.x, v.y, v.z])
    return out

def boundsOf(root):
    """World-space Box3 enclosing every visible mesh under `root`.
    Reads drawn mesh bounds directly; call outside `restClothes()` for dressed figures.
    """
    root.updateMatrixWorld(True)
    box = T.Box3()
    tmp = T.Box3()
    def visit(o, *_):
        if not o.visible:
            return
        if get(o, "isMesh") and o.geometry:
            if not o.geometry.boundingBox:
                o.geometry.computeBoundingBox()
            if o.geometry.boundingBox:
                box.union(tmp.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld))
        for child in o.children:
            visit(child)
    visit(root)
    return box

