# SPDX-License-Identifier: MIT
# Translated from src/library/fire_elements.js. Do not edit.
"""NEngine Fire Elements: Hearth, Torch, Brazier, Bonfire, Embers & Smoke

A fire is described by its heat release and burning diameter. Flame height, pulse rate,
lean, ember throw, plume rise, and the light it gives all follow from those two numbers
and the wind field. Flames are a handful of overlapping tongues shaped in the vertex
shader; `flicker` drives tongues and light from one state, so they cannot drift apart.
"""
import math
from ..js import (Float32Array, Map, Obj, RangeError, assign, at, default, div, fields, get, has_own, irange, iround,
    is_finite, is_integer, join, keys, merge, nil, power, put, set_item, text, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, hash2
from ..core.emitter_tags import tagEmitter
from ..kinematics.wind_field import createDriftTable, createWindField, createWindSample
from ..kinematics.fire_plume import (emberGlow, emberPath, emberTemperature, fireState, FIRE_TYPES, flameTilt,
    forEachFirePop, plumeHeight, plumeRadius)
from ..core.lighting_palettes import kelvinToLinear
from .element_marks import createMarkBatch, DEFAULT_TONES
from ..validation.spatial_tags import tagFurniture, tagProp
from .common import expose, seat, solidSpan, uid

TAU = math.pi * 2

def smooth(a, b=undefined, x=undefined):
    u = clamp(div(x - a, b - a))
    return u * u * (3 - 2 * u)
STILL = createWindField(Obj(speed=0))

FLAME_VERTEX = "\nattribute vec3 iBase;\nattribute vec4 iForm;\nuniform float uTime, uPulse, uStretch, uWidth, uRise;\nuniform vec2 uLean;\nuniform float uUpright;\nvarying float vUp, vFace, vHeat;\nvoid main() {\n  float y = position.y;\n  float height = iForm.y * uStretch;\n  // Necks and bulges form at the base and ride up at the speed of the gas.\n  float ride = uTime * uPulse - y * height * uPulse / uRise + iForm.z;\n  float swell = 1.0 + 0.20 * y * sin(6.2831853 * ride);\n  float r = iForm.x * uWidth * swell;\n  float side = 0.55 * iForm.x * y * y;\n  vec3 p = vec3(position.x * r, y * height, position.z * r);\n  p.x += side * sin(6.2831853 * (0.61 * ride) + 1.7 * iForm.z) + uLean.x * height * pow(y, 1.35);\n  p.z += side * cos(6.2831853 * (0.53 * ride) + 2.9 * iForm.z) + uLean.y * height * pow(y, 1.35);\n  // Wind tips the flame over; it does not make it longer.\n  p.y *= uUpright;\n  vec4 mv = modelViewMatrix * vec4(iBase + p, 1.0);\n  vec3 n = normalize(normalMatrix * vec3(normal.x, normal.y * 0.35, normal.z));\n  vFace = abs(n.z);\n  vUp = y;\n  vHeat = iForm.w;\n  gl_Position = projectionMatrix * mv;\n}"

FLAME_FRAGMENT = "\nvarying float vUp, vFace, vHeat;\nuniform vec3 uCore, uBody, uTip;\nuniform float uGain;\nvoid main() {\n  float inner = smoothstep(0.30, 0.95, vFace);\n  float up = clamp(vUp, 0.0, 1.0);\n  vec3 c = mix(uBody, uTip, smoothstep(0.45, 1.0, up));\n  c = mix(c, uCore, inner * (1.0 - smoothstep(0.18, 0.72, up)) * vHeat);\n  float alpha = smoothstep(0.02, 0.62, vFace) * smoothstep(0.0, 0.07, up) * (1.0 - smoothstep(0.62, 1.0, up));\n  gl_FragColor = vec4(c * uGain, alpha * (0.52 + 0.40 * vHeat * inner));\n}"

def tongueGeometry():
    rows = 18
    around = 14
    pos = []
    idx = []
    for i in range(rows + 1):
        u = div(i, rows)
        r = power(math.sin(math.pi * power(u, 0.62)), 0.85) * (1 - 0.35 * u)
        for j in range(around + 1):
            a = div(j, around) * TAU
            pos.extend([r * math.cos(a), u, r * math.sin(a)])
    w = around + 1
    for i in range(rows):
        for j in range(around):
            a = i * w + j
            idx.extend([a, a + w, a + 1, a + 1, a + w, a + w + 1])
    g = T.BufferGeometry()
    g.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    g.setIndex(idx)
    g.computeVertexNormals()
    return g

def createFlameBody(K, parent, opts=undefined):
    """Flame body over a burning area. `drive(flicker, level, glow)` is an emitter drive hook.

      diameter, heatReleaseKw   size of the fire
      tongues   overlapping flames, default 3 to 7 by size
    """
    if opts is undefined:
        opts = Obj()
    diameter, heatReleaseKw, seed, spread = fields(opts, diameter=0.44, heatReleaseKw=32, seed=1, spread=0.55)
    state = fireState(Obj(heatReleaseKw=heatReleaseKw, diameter=diameter))
    tongues = clamp(iround(3 + 4 * math.sqrt(diameter)), 1, 9) if nil(opts.tongues) else opts.tongues
    if not is_integer(tongues) or tongues < 1 or tongues > 12:
        raise RangeError("createFlameBody: tongues must be an integer in [1, 12]")
    unit = tongueGeometry()
    geometry = T.InstancedBufferGeometry()
    geometry.index = unit.index
    geometry.setAttribute("position", unit.attributes.position)
    geometry.setAttribute("normal", unit.attributes.normal)
    base = Float32Array(tongues * 3)
    form = Float32Array(tongues * 4)
    for i in irange(tongues):
        inner = 0 if i == 0 else 0.35 + 0.65 * math.sqrt(div(i, tongues))
        a = i * 2.39996 + seed
        base[i * 3] = inner * spread * 0.5 * diameter * math.cos(a)
        base[i * 3 + 2] = inner * spread * 0.5 * diameter * math.sin(a)
        tall = 1.08 if i == 0 else 0.55 + 0.42 * hash2(i, 3, seed)
        form[i * 4] = min(0.30 * diameter, 0.17 * state.height) * (1.12 if i == 0 else 0.72 + 0.4 * hash2(i, 5, seed))
        form[i * 4 + 1] = state.height * tall
        form[i * 4 + 2] = hash2(i, 7, seed)
        form[i * 4 + 3] = 1 if i == 0 else 0.55 + 0.4 * hash2(i, 11, seed)
    geometry.setAttribute("iBase", T.InstancedBufferAttribute(base, 3))
    geometry.setAttribute("iForm", T.InstancedBufferAttribute(form, 4))
    geometry.instanceCount = tongues
    material = T.ShaderMaterial(Obj(transparent=True, depthWrite=False, side=T.FrontSide,
        uniforms=Obj(uTime=Obj(value=0), uPulse=Obj(value=state.frequency), uRise=Obj(value=state.riseSpeed),
        uStretch=Obj(value=1), uWidth=Obj(value=1), uLean=Obj(value=T.Vector2()), uUpright=Obj(value=1),
        uGain=Obj(value=1), uCore=Obj(value=T.Color(1.35, 0.98, 0.52)), uBody=Obj(value=T.Color(1.15, 0.46, 0.10)),
        uTip=Obj(value=T.Color(0.62, 0.14, 0.03))), vertexShader=FLAME_VERTEX, fragmentShader=FLAME_FRAGMENT))
    material.name = "flameBody"
    mesh = T.Mesh(geometry, material)
    mesh.name = uid("FlameBody", opts.name)
    if opts.x is not undefined or opts.y is not undefined or opts.z is not undefined:
        mesh.position.set(default(opts.x, 0), default(opts.y, 0), default(opts.z, 0))
    mesh.frustumCulled = False
    mesh.renderOrder = 7
    assign(mesh.userData, Obj(nxNoShadow=True, nxShadowSet=True, nxNoCollide=True, nxNoBake=True, nxOpen="flame"))
    parent.add(mesh)
    u = material.uniforms
    def setTime(t, *_):
        u.uTime.value = t
    def drive(f, level=undefined, glow=None, *_):
        if level is undefined:
            level = 1
        mesh.visible = level > 0.02
        u.uStretch.value = max(0.05, f.height * min(1.4, level))
        u.uWidth.value = f.width * math.sqrt(min(1.4, level))
        # Mesh rotations from the flicker state, turned into the share of the height that lies over.
        tilt = math.hypot(f.leanX, f.leanZ)
        angle = min(1.3, tilt)
        over = math.sin(angle) / tilt if tilt > 1e-9 else 1
        u.uLean.value.set(-f.leanZ * over, f.leanX * over)
        u.uUpright.value = math.cos(angle)
        # Under a camera exposure, flames keep their own colour and only shift in level.
        u.uGain.value = f.gain * (clamp(0.55 * glow.radiance, 0.8, 1.35) if glow else 1)
    return Obj(mesh=mesh, state=state, tongues=tongues, setTime=setTime, drive=drive)

def createSmokePlume(K, parent, opts=undefined):
    """Smoke that rises with the heat, bends over in wind, and widens as it mixes. Puffs leave
    the source evenly and each follows the drift of the air since its own birth.

    `flame` (metres) starts the smoke at the tip of a flame that tall, leaning as it leaned
    when that smoke was born.

    `api.update(t, { wind, tones, density })`; `api.sampleRise(age, windSpeed)` gives height.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createSmokePlume"
    heatReleaseKw, source, life, capacity, opacity, color, startRadius, seed, taper, flame = fields(opts,
        heatReleaseKw=32, source=[0, 0.6, 0], life=6.5, capacity=44, opacity=0.46, color=[0.17, 0.165, 0.165],
        startRadius=0.07, seed=1, taper=1, flame=0)
    if not heatReleaseKw > 0 or not life > 0.2:
        raise RangeError(f"{fn}: heatReleaseKw and life must be positive")
    g = seat(K.dynamic(parent, uid("SmokePlume", opts.name)), Obj())
    puffs = createMarkBatch(g, Obj(kind="puff", capacity=capacity, name=f"{text(g.name)}.puffs", shade=[0.52, 0.52,
        0.56], renderOrder=11))
    tables = Map()
    moved = [0, 0]
    w = createWindSample()
    world = T.Vector3()
    def height(age, speed, *_):
        return plumeHeight(age, heatReleaseKw, speed)
    lit = 0.235 * power(heatReleaseKw, 0.4)
    lo = [0, 0, 0]
    hi = [0, 0, 0]

    # Centre line of the plume for air that left the source `age` seconds before `t`.
    def point(t, age=undefined, speed=undefined, p3=undefined, table=undefined, wind=undefined, out=undefined):
        z = height(age, speed)
        table.leaving(t - age, t, moved)
        # Air near the ground moves less; use the share at the height the smoke has reached.
        carry = min(1.25, div(wind.mean(source[1] + 0.6 * z + 0.2, t), p3))
        out[0] = carry * moved[0]
        out[1] = z
        out[2] = carry * moved[1]
        if flame > 0:
            wind.sample(world.x, world.y + source[1], world.z, t - age, w)
            tilt = flameTilt(w.speed, heatReleaseKw)
            reach = flame * math.sin(tilt) / w.speed if w.speed > 1e-6 else 0
            out[0] += w.x * reach
            out[1] += flame * math.cos(tilt)
            out[2] += w.z * reach

    def update(t=undefined, opts=undefined, *_):
        wind, tones, density, glow = fields(opts, wind=STILL, tones=DEFAULT_TONES, density=1, glow=None)
        if not is_finite(t):
            raise RangeError(f"{fn}.update: t must be finite")
        puffs.begin()
        if density > 0.01:
            table = tables.get(wind)
            if not table:
                tables.set(wind, (table := createDriftTable(wind, Obj(height=3, back=life + 1, ahead=0.5))))
            g.getWorldPosition(world)
            table.load(t, world.x, world.z)
            speed = wind.mean(max(1, source[1] + 1), t)
            p3 = max(1e-3, wind.mean(3, t))
            step = div(0.5 * life, capacity)
            for i in irange(capacity):
                q = div(t, life) + div(i, capacity)
                n = math.floor(q)
                age = (q - n) * life
                u = div(age, life)
                # Centre line just before and after this puff; the puff covers the stretch between.
                point(t, max(0.001, age - step), speed, p3, table, wind, lo)
                point(t, age + step, speed, p3, table, wind, hi)
                z = height(age, speed)
                mid = 0.5 * (lo[1] + hi[1])
                radius = plumeRadius(z, heatReleaseKw, speed, startRadius) * (0.86 + 0.28 * hash2(i, n, seed))
                a = TAU * hash2(i, n, seed + 5)
                stray = 0.26 * radius * smooth(0, 0.4, u)
                # The whole column meanders slowly as it climbs, more the higher it is.
                bend = 0.55 * radius * smooth(0.1, 0.8, u)
                mx = bend * math.sin(1.9 * z - 1.3 * t + seed)
                mz = bend * math.cos(1.5 * z - 1.1 * t + 2.3 * seed)
                # Firelight reaches the underside of the smoke for about two flame lengths.
                heat = 0.34 * math.exp(div(-z, 1.6 * lit)) if truthy(glow) else 0
                # Overlap grows as puffs crowd each other, so thin them to keep the column even.
                gap = math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2])
                even = clamp(div(0.55 * (gap + 0.12 * radius), radius), 0.18, 1)
                puffs.push(source[0] + 0.5 * (lo[0] + hi[0]) + mx + stray * math.cos(a),
                    source[1] + mid + 0.35 * stray * math.sin(2 * a), source[2] + 0.5 * (lo[2] + hi[2]) + mz + stray
                    * math.sin(a), 0.62 * (hi[0] - lo[0]), 0.62 * (hi[1] - lo[1]), 0.62 * (hi[2] - lo[2]), radius,
                    opacity * density * even * smooth(0, 0.012, u) * power(1 - smooth(0.35, 1, u),
                    taper) * math.sqrt(div(startRadius, startRadius + 0.35 * radius)), 0,
                    color[0] * (1.8 * (tones.zenith[0] + tones.horizon[0]) + 0.9 * tones.sun[0]) + heat
                    * default(get(glow, 0), 0), color[1] * (1.8 * (tones.zenith[1] + tones.horizon[1]) + 0.9
                    * tones.sun[1]) + heat * default(get(glow, 1), 0), color[2] * (1.8 * (tones.zenith[2]
                    + tones.horizon[2]) + 0.9 * tones.sun[2]) + heat * default(get(glow, 2), 0))
        puffs.commit()
        return g

    update(0, Obj())
    return expose(g, Obj(update=update, sampleRise=height), Obj(), Obj(kind="smoke", heatReleaseKw=heatReleaseKw,
        life=life, capacity=capacity, batches=Obj(puffs=puffs), budget=capacity))

EMBER_LUT = [kelvinToLinear(1000 + i / 64 * 1000) for i in range(65)]

def createEmbers(K, parent, opts=undefined):
    """Glowing fragments thrown out by the pops of a wood fire."""
    heatReleaseKw, source, spread, capacity, life, moisture, seed, drizzle, name = fields(opts, heatReleaseKw=32,
        source=[0, 0.3, 0], spread=0.12, capacity=72, life=2.6, moisture=0.4, seed=1, drizzle=5, name=undefined)
    g = seat(K.dynamic(parent, uid("Embers", name)), Obj())
    sparks = createMarkBatch(g, Obj(kind="streak", capacity=capacity, name=f"{text(g.name)}.sparks", minPixels=0.75,
        renderOrder=12))
    p = [0, 0, 0]
    before = [0, 0, 0]
    O = [0, 0, 0]
    V = [0, 0, 0]
    A = [0, 0, 0]
    shape = Obj(lag=0.28, fall=0.9)
    world = T.Vector3()
    tables = Map()
    moved = [0, 0]
    table = None
    rise = 0.42 * 1.03 * power(0.7 * heatReleaseKw, 1 / 3)
    popOpts = Obj(heatReleaseKw=heatReleaseKw, moisture=moisture, seed=seed)
    popLevel = 1
    popTime = 0

    def onPop(time=undefined, strength=undefined, sparkCount=undefined, *_):
        id = iround(time * 1000)
        for j in irange(sparkCount * 2):
            throwOne(popTime - time, id, j, strength, popLevel)

    def throwOne(age, i, j, strength, gain):
        az = TAU * hash2(i, j, seed + 3)
        out = (0.35 + 0.9 * hash2(i, j, seed + 5)) * strength
        r = spread * math.sqrt(hash2(i, j, seed + 11))
        put(O, 0, source[0] + r * math.cos(az))
        put(O, 1, source[1])
        put(O, 2, source[2] + r * math.sin(az))
        put(V, 0, out * math.cos(az))
        put(V, 1, (1.6 + 2.2 * hash2(i, j, seed + 7)) * (0.5 + 0.5 * strength) * min(1.8, 0.6 + rise * 0.5))
        put(V, 2, out * math.sin(az))
        shape.lag = 0.22 + 0.16 * hash2(i, j, seed + 13)
        shape.fall = 0.5 + 0.8 * hash2(i, j, seed + 17)
        # Mean air the fragment has met since it was thrown.
        if age > 1e-6:
            table.leaving(popTime - age, popTime, moved)
            put(A, 0, moved[0] / age)
            put(A, 2, moved[1] / age)
        else:
            put(A, 0, set_item(A, 2, 0))
        emberPath(age, O, V, A, shape, p)
        emberPath(max(0, age - 1 / 90), O, V, A, shape, before)
        kelvin = emberTemperature(age, 1300, 0.75 + 0.7 * hash2(i, j, seed + 19))
        glow = emberGlow(kelvin)
        if glow <= 0 or p[1] < 0.004:
            return
        c = at(EMBER_LUT, iround(clamp((kelvin - 1000) / 1000, 0, 1) * 64))
        e = 1.6 * glow * gain
        sparks.push(p[0], p[1], p[2], 0.5 * (p[0] - before[0]), 0.5 * (p[1] - before[1]), 0.5 * (p[2] - before[2]),
            0.0034, min(1, glow * 1.6) * smooth(0, 0.05, age), 0, c[0] * e, c[1] * e, c[2] * e)

    def update(t=undefined, opts=undefined, *_):
        nonlocal table, popTime, popLevel
        wind, level = fields(opts, wind=STILL, level=1)
        sparks.begin()
        if level > 0.02:
            g.getWorldPosition(world)
            table = tables.get(wind)
            if not table:
                tables.set(wind, (table := createDriftTable(wind, Obj(height=max(1, source[1] + 0.8), back=life + 0.5,
                    ahead=0.5))))
            table.load(t, world.x, world.z)
            put(A, 1, rise)
            popTime = t
            popLevel = level
            forEachFirePop(t - life, t, popOpts, onPop)
            # A few fragments leave quietly between the pops.
            for i in irange(drizzle):
                q = div(t, life) + hash2(i, 23, seed)
                n = math.floor(q)
                throwOne((q - n) * life, i + 500, n, 0.35, level)
        sparks.commit()
        return g

    update(0, Obj())
    return expose(g, Obj(update=update), Obj(), Obj(kind="embers", capacity=capacity, batches=Obj(sparks=sparks),
        budget=capacity))

def buildFuel(K, g, kind, name, s, seed):
    m = K.m
    if kind == "torch":
        # Bound resin head on a turned shaft, held or set in a bracket.
        K.cyl(g, m.oak if nil(m.walnut) else m.walnut, 0, 0.46, 0, 0.017, 0.92, 12, 0.021).name = f"{text(name)}.shaft"
        K.lathe(g, m.walnut if nil(m.bark) else m.bark, [[0, 0.90], [0.034, 0.90], [0.052, 0.95], [0.056, 1.02], [0.046,
            1.08], [0, 1.09]], 0, 0, 0, 16).name = f"{text(name)}.head"
        for i in range(3):
            K.ring(g, m.castIron, 0, 0.93 + 0.05 * i, 0, 0.049 + 0.004 * i, 0.004, 20,
                6).name = f"{text(name)}.binding.{i}"
        return Obj(top=1.06, footprint=0.06, height=1.1)
    if kind == "brazier":
        K.lathe(g, m.bronzeDark, [[0, 0], [0.15, 0], [0.155, 0.018], [0.06, 0.05], [0.032, 0.20], [0.036, 0.46], [0,
            0.47]], 0, 0, 0, 20).name = f"{text(name)}.stem"
        K.turnHollow(g, m.bronzeDark, [[0, 0.44], [0.08, 0.44], [0.19, 0.50], [0.235, 0.60], [0.245, 0.62]], [[0.215,
            0.62], [0.20, 0.585], [0.13, 0.52], [0, 0.51]], 0, 0, 0, 24).name = f"{text(name)}.bowl"
        return Obj(top=0.585, footprint=0.25, height=0.62)
    logs = 9 if kind == "bonfire" else 4
    R = 0.5 * s.diameter
    if kind == "hearth":
        K.boxOn(g, m.castIron, 0, 0, 0, 0.74, 0.03, 0.42).name = f"{text(name)}.hearthPlate"
        for sx in [-1, 1]:
            K.boxOn(g, m.castIron, sx * 0.21, 0.03, 0, 0.026, 0.055, 0.36).name = f"{text(name)}.firedog"
            K.lathe(g, m.castIron, [[0, 0.03], [0.018, 0.03], [0.014, 0.13], [0.022, 0.15], [0.016, 0.175], [0, 0.18]],
                sx * 0.21, 0, 0.19, 12).name = f"{text(name)}.finial"
        for i in range(logs):
            y = 0.115 if i < 3 else 0.185
            z = (i - 1) * 0.105 if i < 3 else 0.02
            log = K.cyl(g, m.walnut if nil(m.bark) else m.bark, 0.02 * (i - 1), y, z, 0.040 - 0.004 * (i % 2),
                0.56 - 0.05 * i, 10, 0.036)
            log.rotation.set(0, 0.42 if i == 3 else 0.07 * (i - 1), math.pi / 2, "YXZ")
            log.name = f"{text(name)}.log.{i}"
        return Obj(top=0.17, footprint=0.37, height=0.22)
    # Bonfire: logs leaning into a cone inside a ring of field stones.
    for i in range(logs):
        a = div(i, logs) * TAU + 0.2 * hash2(i, 3, seed)
        foot = R * 0.92
        len_ = 0.92 * s.diameter
        K.rod(g, m.walnut if nil(m.bark) else m.bark, [math.cos(a) * foot, 0.035, math.sin(a) * foot],
            [math.cos(a + 0.35) * 0.07, len_ * 0.72, math.sin(a + 0.35) * 0.07], 0.042 + 0.012 * hash2(i, 5, seed),
            9).name = f"{text(name)}.log.{i}"
    stones = 15
    for i in range(stones):
        a = div(i, stones) * TAU
        r = 0.085 + 0.035 * hash2(i, 7, seed)
        stone = K.egg(g, m.ashlar, math.cos(a) * R * 1.42, r * 0.52, math.sin(a) * R * 1.42, r * 1.15, r * 0.72, r, 12)
        stone.rotation.y = a
        stone.name = f"{text(name)}.stone.{i}"
    return Obj(top=0.12, footprint=R * 1.42 + 0.13, height=0.72 * 0.92 * s.diameter)

LIGHT_SOURCE_FOR = Obj(torch="torch", brazier="brazier", hearth="hearth", bonfire="bonfire")

def createFire(K, parent, opts=undefined):
    """A complete fire: fuel, flames, embers, smoke, and a tagged light source.

      kind   'hearth' | 'torch' | 'brazier' | 'bonfire'
      heatReleaseKw, diameter   override the type's size
      smoke, embers   false leaves them out

    Per frame: `api.update(t, { wind, tones, level })` in a world's `update`, then the emitter
    pool's `update(t)`, which shapes the flames and the light from one flicker state.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createFire"
    kind, seed, smoke, embers, moisture = fields(opts, kind="hearth", seed=1, smoke=True, embers=True, moisture=0.4)
    if not has_own(LIGHT_SOURCE_FOR, kind):
        raise RangeError(f"{fn}: kind must be one of {join(keys(LIGHT_SOURCE_FOR), ", ")} (got \"{text(kind)}\")")
    type_ = FIRE_TYPES[kind]
    s = fireState(Obj(heatReleaseKw=type_.heatReleaseKw if nil(opts.heatReleaseKw) else opts.heatReleaseKw,
        diameter=type_.diameter if nil(opts.diameter) else opts.diameter))
    name = uid("Fire", opts.name)
    g = seat(K.anchor(parent, name), opts)
    fuel = buildFuel(K, g, kind, name, s, seed)

    coals = K.mat("#2A1C16", 0.95, 0, Obj(emissive="#D4541C", emissiveIntensity=0.6, unique=True))
    coals.name = "emberBed"
    if kind != "torch":
        n = 22 if kind == "bonfire" else 11
        for i in range(n):
            a = i * 2.39996
            r = 0.42 * s.diameter * math.sqrt((i + 0.5) / n)
            lump = K.egg(g, coals, math.cos(a) * r, fuel.top - 0.04 - (0.09 if kind == "hearth" else 0),
                math.sin(a) * r * (0.55 if kind == "hearth" else 1), 0.038, 0.022, 0.032, 8)
            lump.name = f"{text(name)}.coal.{i}"
    seatY = 0.10 if kind == "bonfire" else fuel.top - (0.06 if kind == "hearth" else 0.02)
    body = K.dynamic(g, f"{text(name)}.flames", 0, seatY, 0)
    flame = createFlameBody(K, body, merge(s, seed=seed, name=f"{text(name)}.body",
        spread=0.3 if kind == "torch" else 0.62, tongues=opts.tongues))
    if kind == "hearth":
        body.scale.set(1.25, 1, 0.72)
    # Air moves in world axes, so sparks and smoke hang in a frame that undoes the fire's turn.
    air = K.dynamic(g, f"{text(name)}.air", 0, 0, 0)
    ember = createEmbers(K, air, Obj(heatReleaseKw=s.heatReleaseKw, source=[0, seatY + 0.12, 0],
        spread=0.32 * s.diameter, moisture=moisture, seed=seed, capacity=110 if kind == "bonfire" else 56,
        drizzle=9 if kind == "bonfire" else 4, name=f"{text(name)}.embers")) if embers else None
    plume = createSmokePlume(K, air, Obj(heatReleaseKw=s.heatReleaseKw, source=[0, seatY, 0], flame=max(0.12,
        0.60 * s.height - 0.5 * plumeHeight(0.08, s.heatReleaseKw, 0)), startRadius=0.22 * s.diameter + 0.02,
        capacity=56 if kind == "bonfire" else 38, life=5.5 if kind == "bonfire" else 5,
        opacity=0.30 if kind == "torch" else 0.46, seed=seed, name=f"{text(name)}.smoke")) if smoke else None

    light = K.anchor(g, f"{text(name)}.light", 0, seatY + 0.42 * s.height, 0)
    def drive(f, level=undefined, glow=undefined, *_):
        flame.drive(f, level, glow)
        coals.emissiveIntensity = 0.25 + 0.55 * f.gain * min(1.2, level)
    emitter = tagEmitter(g, Obj(source=LIGHT_SOURCE_FOR[kind], anchor=light, size=[0.8 * s.diameter, s.height],
        flicker=Obj(diameter=s.diameter), look=Obj(color="#E8904A", intensity=Obj(torch=1.9, brazier=2.3, hearth=2.8,
        bonfire=9)[kind], distance=9 if kind == "bonfire" else 5, decay=2), drive=drive))

    w = createWindSample()
    world = T.Vector3()
    glow = [0.9, 0.34, 0.08]

    def update(t=undefined, opts=undefined, *_):
        wind, tones, level, density = fields(opts, wind=STILL, tones=DEFAULT_TONES, level=1, density=1)
        if not is_finite(t):
            raise RangeError(f"{fn}.update: t must be finite")
        light.getWorldPosition(world)
        wind.sample(world.x, world.y, world.z, t, w)
        tilt = flameTilt(w.speed, s.heatReleaseKw)
        yaw = g.rotation.y
        dx = w.x / w.speed if w.speed > 1e-6 else 0
        dz = w.z / w.speed if w.speed > 1e-6 else 0
        # The flame body lives in the fire's own frame.
        lx = dx * math.cos(yaw) - dz * math.sin(yaw)
        lz = dx * math.sin(yaw) + dz * math.cos(yaw)
        emitter.flicker.draught = clamp(0.75 + 0.5 * div(w.speed, s.riseSpeed), 0, 1.6)
        emitter.flicker.windLeanX = tilt * lz
        emitter.flicker.windLeanZ = -tilt * lx
        flame.setTime(t)
        air.rotation.y = -yaw
        emitter.state.level = clamp(level, 0, 2)
        if ember:
            ember.userData.api.update(t, Obj(wind=wind, level=level))
        if plume:
            plume.userData.api.update(t, Obj(wind=wind, tones=tones, density=density * min(1, level), glow=glow))
        return g

    extent = fuel.footprint
    if kind == "torch":
        tagProp(g, Obj(id=name, key=bool(opts.key)))
    else:
        tagFurniture(g, Obj(id=name, kind="fire", solids=[solidSpan("fire", -extent, extent, 0, fuel.height, -extent,
            extent)], grounded=True, corridorExempt=True))
    update(0, Obj())
    flame.drive(Obj(height=1, width=1, leanX=0, leanZ=0, gain=1), 1, None)
    return expose(g, Obj(update=update, setTime=lambda t, *_: update(t)), Obj(light=light, flame=body),
        merge(Obj(kind=kind), s, tongues=flame.tongues, moisture=moisture, light=Obj(color="#E8904A",
        intensity=emitter.look.intensity, distance=emitter.look.distance, decay=2), parts=Obj(flame=flame, ember=ember,
        plume=plume), budget=default(get(ember, "userData", "info", "budget"), 0) + default(get(plume, "userData",
        "info", "budget"), 0)))


__all__ = ["createFlameBody", "createSmokePlume", "createEmbers", "createFire"]
