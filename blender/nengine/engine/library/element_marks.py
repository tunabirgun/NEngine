# SPDX-License-Identifier: MIT
# Translated from src/library/element_marks.js. Do not edit.
"""NEngine Element Marks: Pooled Instanced Strokes for Weather, Water & Fire

Rain, flakes, splashes, smoke, embers, and spray are drawn as a few clean strokes from
one kind of batch. Positions are computed on the CPU as closed forms of time and written
into fixed instance buffers, so what an audit samples is exactly what is drawn, seeks are
exact, and nothing is allocated per frame.

Kinds:
  streak  camera-facing dash along `axis`            bead  water along `axis`, joined or round
  disc    round soft dot                             puff  soft cloud, lit from above
  ring    thin circle lying on the ground            slick soft dash lying on the ground

A stroke thinner than a pixel is drawn one pixel wide and proportionally fainter, so it
never crawls or sparkles. Marks write no depth, cast nothing, and are never outlined.
"""
from ..js import (Float32Array, Obj, RangeError, assign, bump, fields, freeze_data, includes, is_integer, join, length,
    text, undefined)
from ..core import three as T

MARK_KINDS = freeze_data(["streak", "bead", "disc", "puff", "ring", "slick"])

VERTEX = "\nattribute vec3 iPos, iAxis, iColor;\nattribute vec4 iShape;\nuniform float uPixels, uMinPixels;\nvarying vec2 vQ;\nvarying vec4 vTint;\nvarying vec2 vExtra;\nvoid main() {\n  vec2 q = position.xy;\n  vQ = q;\n  vExtra = iShape.zw;\n  float width = iShape.x;\n  float alpha = iShape.y;\n  vec3 centre = (modelMatrix * vec4(iPos, 1.0)).xyz;\n  vec3 axis = mat3(modelMatrix) * iAxis;\n#if defined(KIND_RING)\n  float r = width;\n  vec3 world = centre + vec3(q.x, 0.0, q.y) * r * 1.2;\n  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);\n#elif defined(KIND_SLICK)\n  float span = length(axis.xz);\n  vec2 d = span > 1e-6 ? axis.xz / span : vec2(1.0, 0.0);\n  vec3 world = centre + vec3(d.x * (span + width), axis.y, d.y * (span + width)) * q.y + vec3(-d.y, 0.0, d.x) * q.x * width;\n  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);\n#else\n  vec4 c = viewMatrix * vec4(centre, 1.0);\n  float perPixel = 2.0 / (projectionMatrix[1][1] * uPixels);\n  if (projectionMatrix[2][3] < 0.0) perPixel *= max(0.01, -c.z);\n  vec3 a = mat3(viewMatrix) * axis;\n  float span = length(a.xy);\n  vec2 d = span > 1e-6 ? a.xy / span : vec2(0.0, 1.0);\n  vec2 n = vec2(-d.y, d.x);\n  float drawn = max(width, uMinPixels * perPixel);\n  #if defined(KIND_DISC)\n    alpha *= (width * width) / (drawn * drawn);\n  #elif !defined(KIND_PUFF)\n    alpha *= width / drawn;\n  #endif\n  c.xy += d * q.y * (span + drawn) + n * q.x * drawn;\n  c.z += a.z * q.y;\n  // Height of this corner over the mark's centre, for light from above.\n  vExtra.x = d.y * q.y + n.y * q.x;\n  gl_Position = projectionMatrix * c;\n#endif\n  vTint = vec4(iColor, alpha);\n}"

FRAGMENT = "\nvarying vec2 vQ;\nvarying vec4 vTint;\nvarying vec2 vExtra;\nuniform vec3 uShade;\nvoid main() {\n  float a;\n  vec3 c = vTint.rgb;\n#if defined(KIND_STREAK)\n  a = (1.0 - smoothstep(0.30, 1.0, abs(vQ.x))) * (1.0 - smoothstep(0.35, 1.0, abs(vQ.y)));\n#elif defined(KIND_BEAD)\n  float r = length(vQ);\n  a = 1.0 - smoothstep(0.72, 1.0, r);\n  // A joined stream is evenly lit; single drops are shaded round.\n  c *= mix(1.0, 0.62 + 0.62 * smoothstep(-0.35, 0.8, vExtra.x), vExtra.y);\n#elif defined(KIND_DISC)\n  a = 1.0 - smoothstep(vExtra.y, 1.0, length(vQ));\n#elif defined(KIND_PUFF)\n  float r2 = dot(vQ, vQ);\n  a = max(0.0, 1.0 - r2);\n  a *= a;\n  c = mix(uShade * c, c, smoothstep(-0.55, 0.75, vExtra.x));\n#elif defined(KIND_RING)\n  float r = length(vQ) * 1.2;\n  float t = max(vExtra.x, 0.9 * fwidth(r));\n  a = (1.0 - smoothstep(0.35 * t, t, abs(r - 1.0))) * min(1.0, vExtra.x / t + 0.35);\n#else\n  a = max(0.0, 1.0 - vQ.x * vQ.x) * max(0.0, 1.0 - vQ.y * vQ.y);\n  a *= a;\n#endif\n  a *= vTint.a;\n  if (a < 0.002) discard;\n  gl_FragColor = vec4(c, a);\n}"

_size = T.Vector2()

def createMarkBatch(parent, opts):
    """Creates a batch of `capacity` marks. Per frame: `begin()`, `push(...)` for each mark, then
    `commit()`. Marks beyond the capacity are counted in `overflow`, never drawn elsewhere.
    """
    kind, capacity, name, additive, minPixels, shade, renderOrder = fields(opts, kind=undefined, capacity=undefined,
        name="Marks", additive=False, minPixels=0.6, shade=[0.6, 0.6, 0.66], renderOrder=10)
    fn = "createMarkBatch"
    if not includes(MARK_KINDS, kind):
        raise RangeError(f"{fn}: kind must be one of {join(MARK_KINDS, ", ")} (got \"{text(kind)}\")")
    if not is_integer(capacity) or capacity < 1 or capacity > 8192:
        raise RangeError(f"{fn}: capacity must be an integer in [1, 8192]")
    geometry = T.InstancedBufferGeometry()
    geometry.setAttribute("position", T.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3))
    geometry.setAttribute("uv", T.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2))
    geometry.setIndex([0, 1, 2, 0, 2, 3])
    buffers = Obj()
    for key, size in [["iPos", 3], ["iAxis", 3], ["iShape", 4], ["iColor", 3]]:
        attribute = T.InstancedBufferAttribute(Float32Array(capacity * size), size)
        attribute.setUsage(T.DynamicDrawUsage)
        geometry.setAttribute(key, attribute)
        buffers[key] = attribute
    geometry.instanceCount = 0
    material = T.ShaderMaterial(Obj(transparent=True, depthWrite=False, depthTest=True, side=T.DoubleSide,
        blending=T.AdditiveBlending if additive else T.NormalBlending, uniforms=Obj(uPixels=Obj(value=1080),
        uMinPixels=Obj(value=minPixels), uShade=Obj(value=T.Color(shade[0], shade[1], shade[2]))), vertexShader=VERTEX,
        fragmentShader=FRAGMENT, defines=Obj({text(f"KIND_{kind.upper()}"): ""})))
    material.name = f"marks.{text(kind)}"
    mesh = T.Mesh(geometry, material)
    mesh.name = name
    mesh.frustumCulled = False
    mesh.castShadow = False
    mesh.receiveShadow = False
    mesh.renderOrder = renderOrder
    assign(mesh.userData, Obj(nxNoShadow=True, nxShadowSet=True, nxNoCollide=True, nxNoBake=True, nxAtmospheric=True,
        nxOpen="marks"))
    def onBeforeRender(renderer=undefined, *_):
        target = renderer.getRenderTarget()
        material.uniforms.uPixels.value = target.height if target else renderer.getDrawingBufferSize(_size).y
    mesh.onBeforeRender = onBeforeRender
    if parent:
        parent.add(mesh)

    pos = buffers.iPos.array
    axis = buffers.iAxis.array
    shape = buffers.iShape.array
    color = buffers.iColor.array
    def begin(*_):
        batch.count = 0
        batch.overflow = 0
    def push_2(x=undefined, y=undefined, z=undefined, ax=undefined, ay=undefined, az=undefined, width=undefined,
            alpha=undefined, extra=undefined, r=undefined, g=undefined, b=undefined, *_):
        if not alpha > 0.002:
            return
        if batch.count >= capacity:
            batch.overflow += 1
            return
        i = bump(batch, "count", 1)
        i3 = i * 3
        i4 = i * 4
        pos[i3] = x
        pos[i3 + 1] = y
        pos[i3 + 2] = z
        axis[i3] = ax
        axis[i3 + 1] = ay
        axis[i3 + 2] = az
        shape[i4] = width
        shape[i4 + 1] = alpha
        shape[i4 + 2] = extra
        shape[i4 + 3] = extra
        color[i3] = r
        color[i3 + 1] = g
        color[i3 + 2] = b
    def commit(*_):
        geometry.instanceCount = batch.count
        mesh.visible = batch.count > 0
        for key in ATTRIBUTES:
            attribute = buffers[key]
            attribute.clearUpdateRanges()
            attribute.addUpdateRange(0, batch.count * attribute.itemSize)
            attribute.needsUpdate = True
    batch = Obj(kind=kind, capacity=capacity, mesh=mesh, buffers=buffers, count=0, overflow=0, begin=begin, 
# Position, half-axis, width or radius, alpha, kind-specific `extra`, and linear colour.
push=push_2, commit=commit)
    return batch

ATTRIBUTES = ["iPos", "iAxis", "iShape", "iColor"]

# Default light for marks: a dim, cool overcast.
DEFAULT_TONES = freeze_data(Obj(zenith=freeze_data([0.20, 0.24, 0.30]), horizon=freeze_data([0.26, 0.29, 0.33]),
    sun=freeze_data([0, 0, 0]), sunDir=freeze_data([0, 1, 0]), lamps=freeze_data([])))

def lampLight(tones, x, y, z, catch_, out):
    """Adds the light of nearby lamps to a mark at (x, y, z): `lamps` are
    `[{ pos, color, power }]` with power in engine candela, `catch_` how much a mark scatters.
    """
    for i in range(length(tones.lamps)):
        l = tones.lamps[i]
        dx = l.pos[0] - x
        dy = l.pos[1] - y
        dz = l.pos[2] - z
        e = catch_ * l.power / (0.12 + dx * dx + dy * dy + dz * dz)
        out[0] += l.color[0] * e
        out[1] += l.color[1] * e
        out[2] += l.color[2] * e
    return out


__all__ = ["MARK_KINDS", "createMarkBatch", "DEFAULT_TONES", "lampLight"]
