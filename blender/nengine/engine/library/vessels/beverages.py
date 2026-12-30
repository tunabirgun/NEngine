# SPDX-License-Identifier: MIT
# Translated from src/library/vessels/beverages.js. Do not edit.
import math
from ...js import Obj, assign, at, default, div, freeze_data, get, irange, nil, power, replace, text, undefined
from ...core import three as T
from ...core.math import clamp, tau

# Art-directed dimensions in metres and settling half-lives in seconds.
# The cap occupies the top of the existing liquid, never extra volume.
def cap(depth, color=undefined, halfLife=undefined, mottling=0.08):
    return freeze_data(Obj(depth=depth, color=color, halfLife=halfLife, mottling=mottling))

def fizz(trails, beads, radius, cyclesPerSecond, wander, color):
    return freeze_data(Obj(trails=trails, beads=beads, radius=radius, cyclesPerSecond=cyclesPerSecond, wander=wander,
        color=color))
def finish(color=undefined, roughness=undefined, opacity=undefined, metalness=undefined, foam=undefined, gas=undefined,
        *_):
    if metalness is undefined:
        metalness = 0
    if foam is undefined:
        foam = None
    if gas is undefined:
        gas = None
    return freeze_data(Obj(color=color, roughness=roughness, opacity=opacity, metalness=metalness,
        transparent=opacity < 1, head=default(get(foam, "depth"), None), foam=foam, gas=gas))

FLUID_APPEARANCE = freeze_data(Obj(water=finish("#B7CED8", 0.08, 0.58, 0.04), whiskey=finish("#A55A22", 0.16, 0.84,
    0.06), wine=finish("#5D1524", 0.14, 0.90, 0.05), coffee=finish("#24140B", 0.18, 1, 0.05), syrup=finish("#7D3B12",
    0.12, 0.92, 0.04), tea=finish("#B94B13", 0.10, 0.74), liquor=finish("#C87526", 0.09, 0.72), rum=finish("#8D411C",
    0.12, 0.80), vodka=finish("#DFE7EA", 0.045, 0.29), beer=finish("#CF7617", 0.14, 0.76, 0, cap(0.009, "#FFF1CA", 46),
    fizz(13, 4, 0.00090, 0.84, 0.0032, "#FFE4A2")), lager=finish("#E9A429", 0.095, 0.64, 0, cap(0.0065, "#FFF7DF", 32),
    fizz(14, 5, 0.00078, 1.05, 0.0022, "#FFF1BF")), stout=finish("#351B13", 0.24, 0.96, 0, cap(0.012, "#D6AD7A", 98,
    0.05), fizz(24, 5, 0.00035, 0.39, 0.0012, "#CAA478")), espresso=finish("#321509", 0.15, 1, 0, cap(0.0032, "#BB6E32",
    28, 0.44)), cappuccino=finish("#A56537", 0.29, 1, 0, cap(0.014, "#FFF3D9", 74, 0.18)), latte=finish("#D4A475", 0.24,
    1, 0, cap(0.004, "#F8E4C6", 49, 0.23)), hotChocolate=finish("#613221", 0.27, 1, 0, cap(0.0025, "#B57D54", 20,
    0.34)), matcha=finish("#738B34", 0.30, 0.98, 0, cap(0.0045, "#B8C970", 24, 0.17)), milk=finish("#FFF7E8", 0.21, 1),
    oatMilk=finish("#E5D2AF", 0.26, 0.97), orangeJuice=finish("#F68F11", 0.28, 0.95), appleJuice=finish("#E6A02D", 0.11,
    0.66), lemonade=finish("#F5E382", 0.15, 0.73), smoothie=finish("#B94C64", 0.49, 1), milkshake=finish("#F2C1B2",
    0.39, 1, 0, cap(0.008, "#FFE7DA", 81)), ayran=finish("#EAEDE2", 0.32, 1, 0, cap(0.011, "#FCFFF6", 38)),
    sparklingWater=finish("#BCE1EA", 0.045, 0.38, 0, None, fizz(15, 4, 0.00093, 1.46, 0.0055, "#F1FDFF")),
    cola=finish("#4B1D0C", 0.11, 0.92, 0, cap(0.005, "#E1B385", 2.8, 0.16), fizz(17, 4, 0.00105, 1.28, 0.0045,
    "#E5B679")), gingerAle=finish("#E6B954", 0.083, 0.55, 0, None, fizz(12, 5, 0.00082, 1.19, 0.0037, "#FFF0BC")),
    champagne=finish("#EED687", 0.065, 0.49, 0, None, fizz(6, 11, 0.00056, 0.95, 0.00012, "#FFFADE")),
    whiteWine=finish("#E7D79D", 0.085, 0.51), roseWine=finish("#E88777", 0.098, 0.63), cider=finish("#CD821F", 0.13,
    0.69, 0, cap(0.002, "#F7E7BC", 6), fizz(9, 4, 0.00071, 0.90, 0.0028, "#FFE1A1"))))

def foamLayer(geometry, foam, up):
    material = T.MeshStandardMaterial(Obj(color=foam.color, roughness=0.78, transparent=True, depthWrite=False,
        flatShading=True))
    uniforms = Obj(foamUp=Obj(value=up), foamPlane=Obj(value=0), foamDepth=Obj(value=foam.depth),
        foamMottling=Obj(value=foam.mottling))
    # Keep scene lighting and shadows. Filter the fine grain at distance.
    def onBeforeCompile(shader=undefined, *_):
        assign(shader.uniforms, uniforms)
        varying = "varying vec3 vFoamAt;\n"
        shader.vertexShader = varying + text(replace(shader.vertexShader, "#include <begin_vertex>",
            "#include <begin_vertex>\nvFoamAt = position;"))
        shader.fragmentShader = varying + "\n      uniform vec3 foamUp;\n      uniform float foamPlane, foamDepth, foamMottling;\n    " + text(replace(shader.fragmentShader,
            "#include <normal_fragment_maps>",
            "\n      #include <normal_fragment_maps>\n      float layer = (foamPlane - dot(vFoamAt, foamUp)) / max(foamDepth, 0.00001);\n      vec3 p = vFoamAt * 1000.0;\n      vec3 grainPhase = p * vec3(3.4, 4.7, 5.1) + sin(p.zxy * 2.7);\n      vec3 detail = 1.0 - smoothstep(vec3(0.8), vec3(3.0), fwidth(grainPhase));\n      float grain = dot(sin(grainPhase) * detail, vec3(0.33));\n      float edge = 1.0 - smoothstep(0.77, 1.0, layer + 0.09 * abs(grain));\n      if (edge <= 0.0) discard;\n      float flecks = sin(0.39*p.x + sin(0.48*p.z)) * sin(0.54*p.z + 0.42*p.y + sin(0.67*p.x));\n      diffuseColor.rgb *= 0.95 + 0.13 * grain + foamMottling * flecks - 0.18 * clamp(layer, 0.0, 1.0);\n      diffuseColor.a *= edge;"))
    material.onBeforeCompile = onBeforeCompile
    material.customProgramCacheKey = lambda *_: "beverageFoam"
    mesh = T.Mesh(geometry, material)
    assign(mesh.userData, Obj(nxOpen="pass", nxDynamicVertices=True))
    return Obj(mesh=mesh, uniforms=uniforms)

def bubbleTrails(gas, floor, radiusAt):
    material = T.MeshStandardMaterial(Obj(color=gas.color, roughness=0.09, transparent=True, opacity=0.72,
        depthWrite=False))
    # A clear centre with a brighter perimeter keeps large bubbles hollow.
    def onBeforeCompile(shader=undefined, *_):
        shader.fragmentShader = replace(shader.fragmentShader, "#include <normal_fragment_maps>",
            "\n      #include <normal_fragment_maps>\n      float facing = abs(isOrthographic ? normal.z : dot(normal, normalize(vViewPosition)));\n      diffuseColor.a *= 1.0 - 0.76 * smoothstep(0.25, 1.0, facing);")
    material.onBeforeCompile = onBeforeCompile
    material.customProgramCacheKey = lambda *_: "beverageBubbles"
    mesh = T.InstancedMesh(T.SphereGeometry(1, 8, 6), material, gas.trails * gas.beads)
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
    matrix = T.Matrix4()
    point = T.Vector3()
    def fract(x):
        return x - math.floor(x)
    def fn(_, i):
        angle = i * 2.399963
        r = radiusAt(floor) * 0.84 * math.sqrt(fract(i * 0.73))
        return Obj(x=math.cos(angle) * r, z=math.sin(angle) * r, rate=gas.cyclesPerSecond * (0.8 + 0.4 * fract(i
            * 0.67)), phase=fract(i * 0.618034))
    sites = [fn(undefined, i) for i in irange(gas.trails)]

    def update(up=undefined, ceiling=undefined, time=undefined, fill=undefined, *_):
        count = 0
        i = 0
        while i < len(sites) and fill > 0:
            site = sites[i]
            rise = ceiling - point.set(site.x, floor, site.z).dot(up)
            if rise <= 0.0005:
                i += 1
                continue
            phase = fract(time * site.rate + site.phase)
            for j in irange(gas.beads):
                u = fract(phase + div(j, gas.beads))
                drift = gas.wander * u
                angle = tau * (u + j * 0.38 + site.phase)
                point.set(site.x + drift * math.cos(angle), floor, site.z + drift * math.sin(angle))
                point.addScaledVector(up, rise * u)
                # Bound the whole sphere against the floor, foam and narrowing walls.
                r = gas.radius * (0.34 + 0.66 * u) * clamp(min(u, 1 - u) * 12)
                wall = min(radiusAt(point.y - r), radiusAt(point.y), radiusAt(point.y + r))
                gap = min(ceiling - point.dot(up), point.y - floor, wall * 0.95 - math.hypot(point.x, point.z))
                size = min(r, gap * 0.8)
                if size < 0.00005:
                    continue
                matrix.makeScale(size, size, size).setPosition(point)
                mesh.setMatrixAt((count := count + 1) - 1, matrix)
            i += 1
        # Seeking must reproduce the inactive part of the buffer as well.
        matrix.identity()
        for i in irange(count, mesh.instanceMatrix.count):
            mesh.setMatrixAt(i, matrix)
        mesh.count = count
        mesh.visible = count > 0
        mesh.instanceMatrix.needsUpdate = True

    return Obj(mesh=mesh, update=update)

def beerHead(mesh, fluid, floor, radiusAt):
    """Surface cap and/or rising gas. Preserve the original beerHead entry point."""
    look = at(FLUID_APPEARANCE, fluid)
    if not get(look, "foam") and not get(look, "gas"):
        return None
    up = T.Vector3(0, 1, 0)

    def attach(part=undefined, suffix=undefined, order=undefined):
        part.name = mesh.name + suffix
        part.renderOrder = mesh.renderOrder + order
        part.frustumCulled = False
        assign(part.userData, Obj(nxNoBake=True, nxNoCollide=True, nxNoShadow=True, nxNoOcclude=True, nxDynamic=True,
            nxShadowSet=True))
        mesh.add(part)

    foam = look.foam and foamLayer(mesh.geometry, look.foam, up)
    if foam:
        attach(foam.mesh, ".head", 2)
    gas = look.gas and bubbleTrails(look.gas, floor, radiusAt)
    if gas:
        attach(gas.mesh, ".bubbles", 1)

    def update_2(level, normal, time, fill, *_):
        up.copy(normal).normalize()
        plane = level * up.y
        depth = 0
        if foam:
            depth = look.head * power(2, div(-max(0, time), look.foam.halfLife)) * clamp(fill * 6)
            foam.uniforms.foamPlane.value = plane
            foam.uniforms.foamDepth.value = depth
            foam.mesh.material.opacity = clamp(depth / 0.0004)
            foam.mesh.visible = depth > 0.00001
        undefined if nil(gas) else gas.update(up, plane - depth, time, fill)
        return depth
    return update_2

