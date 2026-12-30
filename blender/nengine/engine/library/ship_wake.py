# SPDX-License-Identifier: MIT
# Translated from src/library/ship_wake.js. Do not edit.
import math
from ..js import Float32Array, Obj, RangeError, assign, div, fields, is_finite, nil, power, text, undefined
from ..core import three as T
from ..core.math import clamp, ease
from ..kinematics.vehicle_physics import G_ACCEL
from .common import expose, uid

# The turbulent core and the two diverging wave trains are independent.
# The strips live in the water's frame, so yesterday's wake cannot turn
# with today's rudder. Each point uses a past, absolute track sample.
def createShipWake(K, parent, voyage, opts=undefined):
    name, lifetime, color, strength = fields(opts, name=undefined, lifetime=undefined, color="#DBF1E9", strength=1)
    length, beam, cruiseSpeed, track, height = voyage.length, voyage.beam, voyage.cruiseSpeed, voyage.track, voyage.height
    life = clamp(div(3.6 * length, cruiseSpeed), 10, 48) if nil(lifetime) else lifetime
    if not (life > 0 and is_finite(life) and strength >= 0 and is_finite(strength)):
        raise RangeError("Invalid wake lifetime or strength")
    group = K.dynamic(parent, uid("Wake", name))
    along = 60
    across = 6
    row = across + 1
    strip = (along + 1) * row
    geometry = T.BufferGeometry()
    def attribute(key, size, *_):
        a = T.BufferAttribute(Float32Array(3 * strip * size), size)
        a.setUsage(T.DynamicDrawUsage)
        geometry.setAttribute(key, a)
        return a
    position = attribute("position", 3)
    detail = attribute("detail", 4)
    indices = []
    for k in range(3):
        for i in range(along):
            for j in range(across):
                p = k * strip + i * row + j
                indices.extend([p, p + 1, p + row, p + row, p + 1, p + row + 1])
    geometry.setIndex(indices)
    material = T.ShaderMaterial(Obj(side=T.DoubleSide, transparent=True, depthWrite=False, forceSinglePass=True,
        uniforms=Obj(tint=Obj(value=T.Color(color)), time=Obj(value=0), scale=Obj(value=div(7, beam))),
        vertexShader="\n      attribute vec4 detail;\n      varying vec4 foam;\n      varying vec2 water;\n      void main(){\n        water = position.xz;\n        foam = detail;\n        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);\n      }",
        fragmentShader="\n      varying vec4 foam;\n      varying vec2 water;\n      uniform vec3 tint;\n      uniform float time, scale;\n      float hash(vec2 p) {\n        vec3 q = fract(vec3(p.xyx) * vec3(.1031, .11369, .13787));\n        q += dot(q, q.yzx + 19.19);\n        return fract((q.x + q.y) * q.z);\n      }\n      float noise(vec2 p) {\n        vec2 a = floor(p), b = fract(p);\n        b = b * b * (3. - 2. * b);\n        return mix(mix(hash(a), hash(a+vec2(1.,0.)), b.x),\n                   mix(hash(a+vec2(0.,1.)), hash(a+vec2(1.,1.)), b.x), b.y);\n      }\n      void main() {\n        vec2 p = water * scale;\n        float n = noise(p + .28 * time);\n        float wave = noise(p*3.7 - .54*time + n);\n        float froth = noise(p*10.5 + wave*2.1 + time*.8);\n        float edge = 1. - smoothstep(.17, 1., abs(foam.x + .38*(n-.5)));\n        float wash = smoothstep(.18,.91, .44*n + .30*wave + .26*froth);\n        float crest = .5 + .5*cos(foam.z + 8.*foam.x + 3.*n);\n        float a = foam.y * edge * mix(.12 + .82 * wash, (.19 + .75*crest)*wash, foam.w);\n        gl_FragColor = vec4(tint * (.73 + .31*froth), clamp(a, 0., .91));\n        #include <tonemapping_fragment>\n        #include <colorspace_fragment>\n      }"))
    mesh = K.mesh(group, geometry, material)
    mesh.name = text(group.name) + ".foam"
    mesh.frustumCulled = False
    mesh.renderOrder = 1
    assign(mesh.userData, Obj(nxOpen="water", nxNoCollide=True, nxDynamicVertices=True, nxNoBake=True, nxNoShadow=True,
        nxShadowSet=True, nxNoOcclude=True))
    def update(t=undefined, *_):
        now = track(t)
        material.uniforms.time.value = t
        opacity = 0
        for i in range(along + 1):
            age = life * power(i / along, 1.45)
            then = track(t - age)
            sn = math.sin(then.yaw)
            cs = math.cos(then.yaw)
            distance = now.s - then.s
            froude = div(then.speed, math.sqrt(G_ACCEL * length))
            # Deep-water Kelvin half-angle, tending to a narrower apparent
            # crest envelope for fast, short boats (Rabaud and Moisy, 2013).
            spread = min(math.sqrt(0.5) / 2, 0.23 / max(0.01, froude))
            intensity = strength * ease(0, 0.65 * cruiseSpeed, then.speed) * (1 - ease(0.08, 1, div(age,
                life))) * ease(0, 0.45, t - age)
            opacity = max(opacity, intensity)
            for k in range(3):
                side = k - 1
                lateral = abs(side)
                halfWidth = beam * 0.13 + distance * 0.042 if lateral else beam * 0.32 + distance * 0.085
                offset = side * (0.19 * beam + distance * spread)
                fore = length * (0.41 if lateral else -0.45)
                a = intensity * (0.83 if lateral else 1.16)
                for j in range(across + 1):
                    u = div(2 * j, across) - 1
                    x = then.x + sn * fore + cs * (offset + u * halfWidth)
                    z = then.z + cs * fore - sn * (offset + u * halfWidth)
                    p = k * strip + i * row + j
                    position.setXYZ(p, x, height(x, z, t) + 0.012, z)
                    detail.setXYZW(p, u, a, div(distance * 4, beam) - age * 1.85, lateral)
        mesh.visible = opacity > 1e-5
        position.needsUpdate = detail.needsUpdate = True
        geometry.computeBoundingSphere()
        return group
    update(0)
    return expose(group, Obj(update=update), Obj(), Obj(lifetime=life))

