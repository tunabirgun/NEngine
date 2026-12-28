# SPDX-License-Identifier: MIT
# Translated from src/core/mirror.js. Do not edit.
"""True mirrors for a parallel camera.

A parallel camera looks in one direction everywhere, so a flat mirror turns its line of sight in one direction as well:
the glass shows what lies along that line and nothing else. From above, as street scenes are usually seen, a mirror on
a wall therefore looks at the ground close to it. `aimMirror()` turns a glass so that it shows a given point, and
`seenInMirror()` tells where on the glass a point appears; plan with them before building a scene round a mirror.

The render pipeline draws every mesh listed in `world.mirrors`, a flat pane with
`userData.nxMirror = { normal, offset, size, reflectivity, tint, age, beyond }`.
"""
import math
from ..js import Obj, RangeError, default, div, get, i32, nil, power, sign, u32
from . import three as T
from .camera import cameraBasis

def V(*_):
    return T.Vector3()
_n = V()
_d = V()
_u = V()
_p = V()
_x = V()
_y = V()
_q = T.Quaternion()
_box = T.Box3()

def mirrorPane(mesh):
    """The pane of a mirror in its own frame: middle, normal, two axes along the glass and half its size, from
    `userData.nxMirror` and the shape of the mesh.
    """
    spec = default(mesh.userData.nxMirror, Obj())
    normal = V().set(*default(spec.normal, [0, 0, 1])).normalize()
    across = V().set(0, 1, 0)
    if abs(normal.y) > 0.9:
        across.set(0, 0, -sign(normal.y))
    x = V().crossVectors(across, normal).normalize()
    y = V().crossVectors(normal, x)
    mesh.geometry.computeBoundingBox()
    _box.copy(mesh.geometry.boundingBox)
    middle = _box.getCenter(V())
    half = _box.getSize(V()).multiplyScalar(0.5)
    def reach(v, *_):
        return abs(v.x) * half.x + abs(v.y) * half.y + abs(v.z) * half.z
    size = [2 * reach(x), 2 * reach(y)] if nil(spec.size) else spec.size
    middle.addScaledVector(normal, default(spec.offset, 0) - middle.dot(normal))
    return Obj(mesh=mesh, middle=middle, normal=normal, x=x, y=y, size=size)

def sightOf(opts):
    """Direction in which a parallel camera looks."""
    azimuth, elevation = opts.azimuth, opts.elevation
    return cameraBasis(azimuth, elevation).back.negate()

def mirrorSight(normal, camera):
    """Where a parallel camera looks in a mirror with this normal: the direction from the glass on, and `drop`, how many metres
    the line falls for every metre it goes away from the glass (negative when it rises).
    """
    n = V().set(*(normal.toArray() if get(normal, "isVector3") else normal)).normalize()
    direction = sightOf(camera)
    facing = -direction.dot(n)
    direction.addScaledVector(n, 2 * facing)
    return Obj(direction=direction, facing=facing, drop=-direction.y / max(1e-9, math.hypot(direction.x, direction.z)))

def aimMirror(opts):
    """Turns a mirror at `at` so that the camera sees `target` in its middle. Returns the normal and the turns `yaw` and `pitch`
    for an object that faces +Z and has `rotation.order = 'YXZ'`: `rotation.set(pitch, yaw, 0)`.
    """
    at, target, camera = opts.at, opts.target, opts.camera
    normal = V().set(*target).sub(_p.set(*at))
    if normal.lengthSq() < 1e-8:
        raise RangeError("aimMirror: the target lies in the mirror")
    # The glass halves the angle between the way to the camera and the way to the target
    normal.normalize().sub(sightOf(camera))
    if normal.lengthSq() < 1e-6:
        raise RangeError("aimMirror: the target lies straight behind the mirror, on the line of sight")
    normal.normalize()
    return Obj(normal=normal, yaw=math.atan2(normal.x, normal.z), pitch=-math.asin(normal.y))

def seenInMirror(pane, camera, point):
    """Where on the glass a point appears to a parallel camera: `x` and `y` from -1 to 1 inside the pane, and the distance from
    the glass to the point; `null` for a point behind the glass or for a mirror that is turned away. Things in between are
    not looked at; `auditMirrors()` does.
    """
    mesh = pane.mesh
    mesh.updateWorldMatrix(True, False)
    middle = V().copy(pane.middle).applyMatrix4(mesh.matrixWorld)
    n = V().copy(pane.normal).transformDirection(mesh.matrixWorld)
    src = mirrorSight(n, camera)
    direction, facing = src.direction, src.facing
    if facing <= 1e-6:
        return None
    p = V().set(*(point.toArray() if get(point, "isVector3") else point))
    away = div(V().subVectors(p, middle).dot(n), direction.dot(n))
    if away <= 0:
        return None
    p.addScaledVector(direction, -away)
    scale = mesh.getWorldScale(V())
    local = mesh.worldToLocal(p.clone()).sub(pane.middle)
    return Obj(x=div(2 * local.dot(pane.x), pane.size[0]), y=div(2 * local.dot(pane.y), pane.size[1]), distance=away,
        at=p, scale=scale.x)

def lookFromMirror(camera, pane, out, toPicture, plane):
    """Sets `out`, an orthographic camera, to look out of the mirror as the camera looks into it, framed to the pane alone so
    that the whole picture falls on the glass. Writes the matrix from the world to that picture into `toPicture` and
    the plane of the glass into `plane`. Allocates nothing.
    """
    mesh, size = pane.mesh, pane.size
    m = mesh.matrixWorld
    _p.copy(pane.middle).applyMatrix4(m)
    _n.copy(pane.normal).transformDirection(m)
    plane.setFromNormalAndCoplanarPoint(_n, _p)
    _d.set(0, 0, -1).applyQuaternion(camera.getWorldQuaternion(_q))
    _u.set(0, 1, 0).applyQuaternion(_q)
    facing = -_d.dot(_n)
    _d.addScaledVector(_n, 2 * facing)
    _u.addScaledVector(_n, -2 * _u.dot(_n))
    back = 2
    out.position.copy(_p).addScaledVector(_d, -back)
    out.up.copy(_u)
    out.lookAt(_p)
    out.updateMatrixWorld(True)
    left, right, bottom, top, near = math.inf, -math.inf, math.inf, -math.inf, math.inf
    for i in range(4):
        _x.copy(pane.middle).addScaledVector(pane.x, (0.5 if u32(i) & 1 else -0.5) * size[0]).addScaledVector(pane.y,
            (0.5 if u32(i) & 2 else -0.5) * size[1])
        _x.applyMatrix4(m).applyMatrix4(out.matrixWorldInverse)
        left = min(left, _x.x)
        right = max(right, _x.x)
        bottom = min(bottom, _x.y)
        top = max(top, _x.y)
        near = min(near, -_x.z)
    out.left = left
    out.right = right
    out.bottom = bottom
    out.top = top
    # The renderer clips at the glass; for shaders of their own that ignore it, the near plane at its nearest corner helps
    out.near = max(0.01, near - 0.005)
    out.far = back + (camera.far - camera.near)
    out.updateProjectionMatrix()
    toPicture.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0,
        1).multiply(out.projectionMatrix).multiply(out.matrixWorldInverse)
    return facing

def mirrorPixels(pixels, most):
    """Side of a mirror's picture in pixels for a side of `pixels` in the frame: twice as fine, in steps, so that equal frames get equal pictures."""
    return min(most, i32(power(2, math.ceil(2 * math.log2(max(32, 2 * pixels))) / 2)))

MIRROR_VERTEX = "\nuniform mat4 uTextureMatrix;\nuniform vec3 uMiddle;\nuniform vec3 uAcross;\nuniform vec3 uUp;\nvarying vec4 vProj;\nvarying vec2 vPane;\nvoid main() {\n  vec4 world = modelMatrix * vec4(position, 1.0);\n  vProj = uTextureMatrix * world;\n  vPane = vec2(dot(position - uMiddle, uAcross), dot(position - uMiddle, uUp));\n  gl_Position = projectionMatrix * viewMatrix * world;\n}"

# With age the silver greys and dark spots creep in from the edge.
MIRROR_FRAGMENT = "\nuniform sampler2D tMirror;\nuniform vec3 uTint;\nuniform float uReflectivity;\nuniform float uAge;\nuniform float uBlank;\nuniform vec2 uHalf;\nuniform vec3 uBeyondLow;\nuniform vec3 uBeyondHigh;\nvarying vec4 vProj;\nvarying vec2 vPane;\nfloat h(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }\nfloat n(vec2 p) {\n  vec2 i = floor(p), f = fract(p);\n  f = f * f * (3.0 - 2.0 * f);\n  return mix(mix(h(i), h(i + vec2(1.0, 0.0)), f.x), mix(h(i + vec2(0.0, 1.0)), h(i + vec2(1.0, 1.0)), f.x), f.y);\n}\nvoid main() {\n  vec4 got = texture2D(tMirror, vProj.xy / vProj.w);\n  vec3 beyond = mix(uBeyondLow, uBeyondHigh, smoothstep(-1.0, 1.0, vPane.y / uHalf.y));\n  vec3 seen = got.rgb + beyond * (1.0 - clamp(got.a, 0.0, 1.0));\n  seen = mix(seen, vec3(dot(seen, vec3(0.2126, 0.7152, 0.0722))), 0.25 * uAge);\n  vec3 c = mix(uTint, seen, uReflectivity * (1.0 - 0.12 * uAge) * (1.0 - uBlank));\n  vec2 inside = uHalf - abs(vPane);\n  float edge = min(inside.x, inside.y);\n  float spots = smoothstep(0.66, 0.86, n(vPane * 190.0) * 0.55 + n(vPane * 430.0) * 0.45 + 0.34 * smoothstep(0.014, 0.0, edge));\n  c = mix(c, vec3(0.085, 0.072, 0.058), uAge * spots * smoothstep(0.028, 0.0, edge) * 0.8);\n  gl_FragColor = vec4(c, 1.0);\n}"
