# SPDX-License-Identifier: MIT
# Translated from src/library/sea_surface.js. Do not edit.
import math
from ..js import (Float32Array, Obj, RangeError, assign, default, div, fields, irange, is_finite, merge, power, rem,
    replace, text, undefined)
from ..core import three as T
from ..core.math import clamp, ease, lerp, tau
from ..core.steady_material import steadyVertexColors
from ..kinematics.sea_field import createSeaField
from ..kinematics.water_waves import waveOmega
from .common import expose, seat, uid
from .element_marks import DEFAULT_TONES

from ..kinematics.sea_field import (createSeaField, SEA_PRESETS)

# Leave direct sunlight, shadows, fog and environment lighting to the physical
# material. Add wind texture below the mesh scale and a sky for scenes without IBL.
def seaMaterial(info, foam, roughness):
    material = T.MeshPhysicalMaterial(Obj(name="seaWater", vertexColors=True, ior=1.333, metalness=0,
        roughness=roughness))
    k = [div(tau, length) for length in [0.72, 0.41, 0.235, 0.135]]
    angle = [info.toward * math.pi / 180 + a for a in [-0.33, 0.58, -0.81, 0.17]]
    omega = [waveOmega(q) for q in k]
    uniforms = Obj(seaKx=Obj(value=T.Vector4(*[q * math.sin(angle[i]) for i, q in enumerate(k)])),
        seaKz=Obj(value=T.Vector4(*[q * math.cos(angle[i]) for i, q in enumerate(k)])), seaPhase=Obj(value=T.Vector4()),
        seaRipple=Obj(value=power(ease(0.3, 9, info.speed), 0.5)), seaFoam=Obj(value=foam),
        seaZenith=Obj(value=T.Color()), seaHorizon=Obj(value=T.Color()))
    varyings = "varying vec3 vSea, vSeaX, vSeaZ;\n"
    def onBeforeCompile(shader=undefined, *_):
        assign(shader.uniforms, uniforms)
        shader.vertexShader = varyings + "attribute float aFoam;\n" + text(replace(shader.vertexShader,
            "#include <begin_vertex>",
            "#include <begin_vertex>\n      vSea = vec3(uv, aFoam);\n      vSeaX = normalMatrix[0];\n      vSeaZ = normalMatrix[2];"))
        shader.fragmentShader = varyings + "\n      uniform vec4 seaKx, seaKz, seaPhase;\n      uniform vec3 seaFoam, seaZenith, seaHorizon;\n      uniform float seaRipple;\n    " + text(replace(replace(shader.fragmentShader,
            "#include <normal_fragment_maps>",
            "#include <normal_fragment_maps>\n      vec4 phi = vSea.x * seaKx + vSea.y * seaKz - seaPhase;\n      vec4 detail = cos(phi) * (1.0 - smoothstep(vec4(0.85), vec4(2.8), fwidth(phi)));\n      vec4 ripple = seaRipple * detail * vec4(0.005, 0.0025, 0.00115, 0.0005);\n      float froth = clamp(vSea.z * (0.82 + dot(detail, vec4(0.12, 0.15, 0.17, 0.12))), 0.0, 1.0);\n      normal = normalize(normal - (1.0 - froth) * (dot(ripple, seaKx) * vSeaX + dot(ripple, seaKz) * vSeaZ));\n      roughnessFactor = mix(roughnessFactor, 0.78, froth);\n      diffuseColor.rgb = mix(diffuseColor.rgb, seaFoam, froth);"),
            "#include <opaque_fragment>",
            "\n        #ifndef USE_ENVMAP\n          vec3 reflected = reflect(-geometryViewDir, normal);\n          float elevation = max(0.0, (vec4(reflected, 0.0) * viewMatrix).y);\n          vec3 sky = mix(seaHorizon, seaZenith, 1.0 - exp(-3.0 * elevation));\n          float fresnel = 0.0204 + 0.9796 * pow(1.0 - saturate(dot(normal, geometryViewDir)), 5.0);\n          outgoingLight += (sky - totalDiffuse) * fresnel * (1.0 - froth);\n        #endif\n        #include <opaque_fragment>"))
    material.onBeforeCompile = onBeforeCompile
    material.customProgramCacheKey = lambda *_: "seaWater"
    steadyVertexColors(material)

    def light(t, tones=undefined, *_):
        uniforms.seaZenith.value.setRGB(*tones.zenith)
        uniforms.seaHorizon.value.setRGB(*tones.horizon)
        for i in range(4):
            uniforms.seaPhase.value.setComponent(i, rem(omega[i] * t + i * 1.7, tau))

    return Obj(material=material, light=light)

def createSeaSurface(K, parent, opts=undefined):
    """A centred, open sea patch. update(t, { tones }) and setTime(t) accept absolute
    seconds. Queries use local XZ metres and default to the last displayed time.
    Set cell in metres for tessellation, or supply colors.deep, shallow and foam.
    """
    if opts is undefined:
        opts = Obj()
    field = createSeaField(opts)
    src = field.info
    width, length, amplitude, speed = src.width, src.length, src.amplitude, src.speed
    cell, roughness, colors = fields(opts, cell=0.12, roughness=undefined, colors=Obj())
    if roughness is undefined:
        roughness = 0.17 + 0.065 * ease(2, 12, speed)
    if not is_finite(cell) or cell <= 0:
        raise RangeError("createSeaSurface: expected a positive cell size")
    if not is_finite(roughness) or roughness < 0 or roughness > 1:
        raise RangeError("createSeaSurface: invalid roughness")
    nx = clamp(math.ceil(div(width, cell)), 4, 320)
    nz = clamp(math.ceil(div(length, cell)), 4, 320)
    geometry = T.PlaneGeometry(width, length, nx, nz)
    src_2 = geometry.attributes
    position, normal, uv = src_2.position, src_2.normal, src_2.uv
    color = T.BufferAttribute(Float32Array(position.count * 3), 3)
    foam = T.BufferAttribute(Float32Array(position.count), 1)
    geometry.setAttribute("color", color)
    geometry.setAttribute("aFoam", foam)
    for attr in [position, normal, color, foam]:
        attr.setUsage(T.DynamicDrawUsage)
    for i in irange(position.count):
        uv.setXY(i, position.getX(i), -position.getY(i))

    deep = T.Color(default(colors.deep, "#193746"))
    shallow = T.Color(default(colors.shallow, "#598984"))
    src_3 = seaMaterial(field.info, T.Color(default(colors.foam, "#D8DDDA")), roughness)
    material, light = src_3.material, src_3.light
    g = seat(K.dynamic(parent, uid("SeaSurface", opts.name)), opts)
    mesh = K.mesh(g, geometry, material)
    mesh.name = f"{text(g.name)}.surface"
    mesh.receiveShadow = True
    assign(mesh.userData, Obj(nxOpen="water", nxDynamicVertices=True, nxNoBake=True, nxNoCollide=True, nxShadowSet=True,
        nxNoShadow=True))

    time = 0
    sample = field.particleAt(0, 0, 0)
    crestScale = 1 / max(0.08, amplitude)

    def update(t=undefined, opts=undefined, *_):
        nonlocal time
        opts = default(opts, Obj())
        tones = opts.tones
        if tones is undefined:
            tones = DEFAULT_TONES
        if not is_finite(t):
            raise RangeError("createSeaSurface: expected finite time")
        light(t, tones)
        for i in irange(position.count):
            field.particleAt(uv.getX(i), uv.getY(i), t, sample)
            p = sample.position
            n = sample.normal
            position.setXYZ(i, p[0], p[1], p[2])
            normal.setXYZ(i, n[0], n[1], n[2])
            foam.setX(i, sample.foam)
            thin = math.exp(-0.86 * (sample.depth + sample.height))
            glow = ease(-0.35, 0.7, sample.height * crestScale)
            f = clamp(0.84 * thin + 0.34 * glow)
            color.setXYZ(i, lerp(deep.r, shallow.r, f), lerp(deep.g, shallow.g, f), lerp(deep.b, shallow.b, f))
        position.needsUpdate = normal.needsUpdate = color.needsUpdate = foam.needsUpdate = True
        geometry.computeBoundingBox()
        geometry.computeBoundingSphere()
        time = t
        mesh.userData.seaTime = t
        return g

    update(0)
    def sampleAt(x, z, t=undefined, out=undefined, *_):
        if t is undefined:
            t = time
        return field.sampleAt(x, z, t, out)
    def particleAt(x, z, t=undefined, out=undefined, *_):
        if t is undefined:
            t = time
        return field.particleAt(x, z, t, out)
    def heightAt(x, z=undefined, t=undefined, *_):
        if t is undefined:
            t = time
        return field.heightAt(x, z, t)
    return expose(g, Obj(update=update, setTime=update, sampleAt=sampleAt, particleAt=particleAt, heightAt=heightAt,
        depthAt=field.depthAt), Obj(), merge(field.info, nx=nx, nz=nz, vertices=position.count))

