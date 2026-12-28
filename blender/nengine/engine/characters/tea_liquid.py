# SPDX-License-Identifier: MIT
# Translated from src/characters/tea_liquid.js. Do not edit.
"""NEngine Tea Liquid — clear black tea as light passing through it

Tea has no surface colour of its own: it takes blue and most of the green out of whatever is behind it,
the more of it the light has to cross. So the liquid is drawn in two passes over the finished solid scene:
one multiplies the background by exp(-absorption * path), channel by channel, and one adds the little
light that the tea returns itself, with a bright line where its surface climbs the glass. Multiplying needs
no sorting, so several glasses in one line of sight come out right in any order.

The path is followed per pixel through the profile of a round vessel standing on its local Y axis, so the
waist of a tulip glass is paler than its belly, a tilted surface is right, and nothing is counted twice.
"""
import math
from ..js import Float32Array, Obj, assign, div, fields, fixed, freeze_data, irange, merge, text, undefined
from ..core import three as T

# Absorption per metre for red, green and blue: a belly 4.6 cm across lets about 40, 4 and 0.2 % through.
TEA_ABSORPTION = freeze_data([20, 69, 135])

VERTEX = "\nvarying vec3 vAt;\nvarying vec3 vEye;\nvoid main() {\n  vAt = position;\n  mat3 turn = mat3(modelMatrix);\n  vec4 world = modelMatrix * vec4(position, 1.0);\n  vec3 toEye = isOrthographic ? vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : cameraPosition - world.xyz;\n  vEye = transpose(turn) * toEye;\n  gl_Position = projectionMatrix * viewMatrix * world;\n}"

WALLS = 12
PATH = f"\nuniform vec3 uAbsorb;\nuniform float uFloor;\nuniform float uHigh;\nuniform float uWall[{WALLS}];\nuniform float uLevel;\nuniform vec3 uUp;\nuniform float uGlow;\nvarying vec3 vAt;\nvarying vec3 vEye;\nfloat wallAt(float y) {{\n  float x = clamp((y - uFloor) / (uHigh - uFloor), 0.0, 1.0) * {fixed(WALLS - 1, 1)};\n  float r = uWall[0];\n  for (int i = 1; i < {WALLS}; i++) r = mix(r, uWall[i], clamp(x - float(i - 1), 0.0, 1.0));\n  return r;\n}}\n// Depth under the nearest boundary of the tea, negative outside it.\nfloat underTea(vec3 p) {{\n  return min(min(p.y - uFloor, uLevel * uUp.y - dot(p, uUp)), wallAt(p.y) - length(p.xz));\n}}\n// x: metres of tea along the sight line, negative where another part of the same tea lies in front; y: the\n// bright line where the surface climbs the glass and where the tea stands on the foot.\nvec2 throughTea() {{\n  vec3 d = -normalize(vEye);\n  float span = 2.0 * (uHigh - uFloor);\n  for (int i = 1; i <= 14; i++) if (underTea(vAt - d * (0.0009 + span * float(i) / 28.0)) > 0.0002) return vec2(-1.0, 0.0);\n  float run = 0.0;\n  float pace = span / 28.0;\n  // Each stride counts by how far it lies inside, so the depth changes smoothly and never in bands.\n  for (int i = 0; i < 28; i++) run += pace * smoothstep(-0.5, 0.5, underTea(vAt + d * (pace * (float(i) + 0.5))) / pace);\n  vec3 n = normalize(cross(dFdx(vAt), dFdy(vAt)));\n  bool surface = abs(dot(n, uUp)) > 0.93;\n  // Seen through the curved wall the edge still shows some depth: glass bends the sight line inward.\n  // The foot does the same from below, so the tea ends in a clear line and does not fade into the saucer.\n  if (!surface) run = max(run, 0.0085 + 0.0065 * smoothstep(0.012, 0.002, vAt.y - uFloor));\n  float line = surface ? smoothstep(0.86, 0.985, length(vAt.xz) / wallAt(vAt.y)) : 0.55 * smoothstep(0.0017, 0.0006, vAt.y - uFloor);\n  return vec2(run, line);\n}}"

def teaPath(at, along, opts):
    """The shader's sight line on the CPU, for checks and for light meters: metres of tea from an entry point
    `at` along the unit vector `along`, or -1 where another part of the same tea lies in front.
    """
    wall, floor, high, level, up = fields(opts, wall=undefined, floor=undefined, high=undefined, level=undefined, up=[0,
        1, 0])
    if level is undefined:
        level = high
    span = 2 * (high - floor)
    pace = span / 28
    def under(k, *_):
        x = at[0] + along[0] * k
        y = at[1] + along[1] * k
        z = at[2] + along[2] * k
        return min(y - floor, level * up[1] - (x * up[0] + y * up[1] + z * up[2]), wall(min(high, max(floor,
            y))) - math.hypot(x, z))
    for i in range(1, 14 + 1):
        if under(-(0.0009 + span * i / 28)) > 0.0002:
            return -1
    run = 0
    for i in range(28):
        u = min(1, max(0, div(under(pace * (i + 0.5)), pace) + 0.5))
        run += pace * u * u * (3 - 2 * u)
    return run

def make(name=undefined, body=undefined, extra=undefined):
    return T.ShaderMaterial(merge(Obj(name=name, transparent=True, depthWrite=False, vertexShader=VERTEX,
        fragmentShader=f"{PATH}\n{text(body)}", uniforms=Obj(uAbsorb=Obj(value=T.Vector3(*TEA_ABSORPTION)),
        uFloor=Obj(value=0), uHigh=Obj(value=1), uWall=Obj(value=Float32Array(WALLS)), uLevel=Obj(value=1),
        uUp=Obj(value=T.Vector3(0, 1, 0)), uGlow=Obj(value=1))), extra))

def clearTea(mesh, opts):
    """Turns a closed liquid mesh into clear tea. The mesh must be round about its local Y axis and share one
    scale with the world; it may be reshaped every frame, as long as `setSurface` is told.

    @param {object} mesh
    @param {object} o
    @param {(y: number) => number} o.wall - inner radius of the vessel at a height
    @param {number} o.floor - height of the bottom
    @param {number} o.high - height of the rim
    @param {number} [o.glow] - light standing in the vessel: 1 in sun, about 0.6 in shade
    @param {number} [o.strength] - 1 is a strong red tea, 0.6 a light one
    """
    wall, floor, high, glow, strength = fields(opts, wall=undefined, floor=undefined, high=undefined, glow=1,
        strength=1)
    absorb = make("tea",
        "void main() { vec2 p = throughTea(); if (p.x < 0.0) discard; gl_FragColor = vec4(exp(-uAbsorb * p.x), 1.0); }",
        Obj(blending=T.CustomBlending, blendEquation=T.AddEquation, blendSrc=T.ZeroFactor, blendDst=T.SrcColorFactor,
        blendSrcAlpha=T.ZeroFactor, blendDstAlpha=T.OneFactor))
    glint = make("teaGlow", 
# glsl
"void main() {\n    vec2 p = throughTea();\n    if (p.x < 0.0) discard;\n    vec3 held = vec3(1.0) - exp(-uAbsorb * p.x);\n    vec3 own = vec3(0.085, 0.0095, 0.0006) * held.g * held.g;\n    own += vec3(0.30, 0.075, 0.010) * p.y;\n    gl_FragColor = vec4(own * uGlow, 1.0);\n  }", Obj(blending=T.CustomBlending,
    blendEquation=T.AddEquation, blendSrc=T.OneFactor, blendDst=T.OneFactor, blendSrcAlpha=T.ZeroFactor,
    blendDstAlpha=T.OneFactor))
    for m in [absorb, glint]:
        m.uniforms.uAbsorb.value.multiplyScalar(strength)
        m.uniforms.uFloor.value = floor
        m.uniforms.uHigh.value = high
        for i in range(WALLS):
            m.uniforms.uWall.value[i] = wall(floor + div((high - floor) * i, WALLS - 1))
        m.uniforms.uLevel.value = high
        m.uniforms.uGlow.value = glow
    mesh.material = absorb
    mesh.renderOrder = 4
    mesh.castShadow = False
    mesh.receiveShadow = False
    own = T.Mesh(mesh.geometry, glint)
    own.name = f"{text(mesh.name)}.glow"
    own.renderOrder = 5
    own.frustumCulled = mesh.frustumCulled
    assign(own.userData, Obj(nxNoBake=True, nxNoCollide=True, nxNoShadow=True, nxShadowSet=True, nxNoOcclude=True,
        nxOpen="pass"))
    assign(mesh.userData, Obj(nxNoBake=True, nxNoShadow=True, nxShadowSet=True, nxNoOcclude=True))
    mesh.add(own)
    def setSurface(level, up, *_):
        absorb.uniforms.uLevel.value = level
        glint.uniforms.uLevel.value = level
        absorb.uniforms.uUp.value.copy(up)
        glint.uniforms.uUp.value.copy(up)
    return Obj(absorb=absorb, glint=glint, mesh=own, 
# `level` is where the surface crosses the vessel's axis, `up` the world's up in the vessel's frame.
setSurface=setSurface)

def thinGlass(K):
    """Thin clear glass for small vessels: a faint cool film that never hides what stands in it."""
    return K.mat("#C4D6D2", 0.05, 0.02, Obj(name="thinGlass", transparent=True, opacity=0.10, depthWrite=False))

def teaLight(K, parent, opts):
    """Warm patch that sun coming through the tea leaves on the saucer: the light there has lost its blue. `sun` points toward the sun, `top(r)`
    gives the height of the saucer at a distance from its axis, `reach` how far out the patch may go.
    """
    sun, top, foot, reach, strength, name = fields(opts, sun=undefined, top=undefined, foot=0.021, reach=0.050,
        strength=0.6, name="teaLight")
    ROWS, COLS = 10, 14
    angle = math.atan2(-float(sun[0]), -float(sun[2]))
    long = min(reach - foot, 0.030 * math.hypot(sun[0], sun[2]) / max(0.2, sun[1]) + 0.012)
    position = []
    uv = []
    index = []
    for i in irange(0, ROWS, last=True):
        for j in irange(0, COLS, last=True):
            v = div(i, ROWS)
            u = div(j, COLS) * 2 - 1
            r = foot + v * long
            a = angle + u * 0.72
            position.extend([r * math.sin(a), top(r) + 0.0005, r * math.cos(a)])
            uv.extend([u * 0.5 + 0.5, v])
            if i < ROWS and j < COLS:
                k = i * (COLS + 1) + j
                index.extend([k, k + COLS + 1, k + COLS + 2, k, k + COLS + 2, k + 1])
    geometry = T.BufferGeometry()
    geometry.setAttribute("position", T.Float32BufferAttribute(position, 3))
    geometry.setAttribute("uv", T.Float32BufferAttribute(uv, 2))
    geometry.setIndex(index)
    geometry.computeVertexNormals()
    material = T.ShaderMaterial(Obj(name="teaLight", transparent=True, depthWrite=False, side=T.DoubleSide,
        uniforms=Obj(uStrength=Obj(value=strength)), blending=T.CustomBlending, blendEquation=T.AddEquation,
        blendSrc=T.ZeroFactor, blendDst=T.SrcColorFactor, blendSrcAlpha=T.ZeroFactor, blendDstAlpha=T.OneFactor,
        vertexShader="varying vec2 vUv; void main() { vUv = vec2(uv.x * 2.0 - 1.0, uv.y); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader="uniform float uStrength; varying vec2 vUv; void main() {\n      float across = smoothstep(1.0, 0.35, abs(vUv.x));\n      float along = smoothstep(1.0, 0.45, vUv.y);\n      vec2 c = vec2(vUv.x * 1.5, (vUv.y - 0.38) * 2.6);\n      vec3 tint = mix(vec3(1.0), vec3(1.02, 0.50, 0.20), across * along);\n      tint = mix(tint, vec3(1.12, 0.70, 0.34), exp(-3.5 * dot(c, c)));\n      gl_FragColor = vec4(mix(vec3(1.0), tint, uStrength), 1.0);\n    }"))
    mesh = K.mesh(parent, geometry, material)
    mesh.name = name
    mesh.renderOrder = 1
    assign(mesh.userData, Obj(nxOpen="sheet", nxNoBake=True, nxNoCollide=True, nxNoShadow=True, nxShadowSet=True,
        nxNoOcclude=True))
    mesh.castShadow = False
    mesh.receiveShadow = False
    return mesh

