# SPDX-License-Identifier: MIT
# Translated from src/library/water_elements.js. Do not edit.
"""NEngine Water Elements: Open Water, Shore, River, Fountain Water & Drips

All surfaces are one kind of sheet. For every wave the sheet stores, per vertex, the phase
accumulated across the local depth, the local wavenumber, and the local amplitude; the
vertex shader adds up sines for the height and the fragment shader for the slope, so ripples
finer than the mesh keep their true length and direction. Because the wavenumber solves the dispersion relation at
each depth, swell shortens, steepens, and turns toward a beach without any extra rule.
"""
import math
from ..js import (Float32Array, Float64Array, Obj, RangeError, assign, at as js_at, default, div, fields, fold, get,
    irange, iround, is_finite, length as js_length, merge, nil, pairs, power, put, rem, sign, take, text, truthy,
    undefined, whole as js_whole)
from ..core import three as T
from ..core.math import clamp, hash2
from ..kinematics.water_waves import (ballistic, breakingHeight, breakupLength, channelSpeed, flightTime, GRAVITY,
    groupSpeed, jetSpeed, seaComponents, standingWavenumber, strandDiameter, swash, waveOmega, wavenumberFor)
from .element_marks import createMarkBatch, DEFAULT_TONES, lampLight
from .common import expose, seat, uid

TAU = math.pi * 2
SHEET_WAVES = 8

def smooth(a, b=undefined, x=undefined):
    u = clamp(div(x - a, b - a))
    return u * u * (3 - 2 * u)

SHEET_VERTEX = "\nattribute vec4 aPhase0, aPhase1, aWave0, aWave1, aAmp0, aAmp1;\nattribute float aDepth;\nuniform vec4 uOmega0, uOmega1, uGain0, uGain1;\nuniform float uTime, uSwash;\nvarying vec4 vPhase0, vPhase1, vSteep0, vSteep1;\nvarying vec3 vWorld;\nvarying float vDepth, vCrest;\nvarying vec2 vSide;\nvoid main() {\n  vSide = vec2(uv.y, uv.x);\n  vec4 p0 = aPhase0 - uOmega0 * uTime, p1 = aPhase1 - uOmega1 * uTime;\n  vec4 s0 = sin(p0), s1 = sin(p1);\n  vec4 a0 = aAmp0 * uGain0, a1 = aAmp1 * uGain1;\n  float top = uv.x;\n  float lift = dot(a0, s0) + dot(a1, s1);\n  // Steeper crests and flatter troughs, second-order Stokes shape.\n  lift += 0.5 * (dot(a0 * a0 * aWave0, 1.0 - 2.0 * s0 * s0) + dot(a1 * a1 * aWave1, 1.0 - 2.0 * s1 * s1)) * -1.0;\n  float run = uSwash * (1.0 - smoothstep(0.0, 0.10, aDepth));\n  vec3 pos = position;\n  pos.y += top * (lift + run);\n  vPhase0 = p0;\n  vPhase1 = p1;\n  vSteep0 = a0 * aWave0 * top;\n  vSteep1 = a1 * aWave1 * top;\n  vCrest = lift;\n  vDepth = aDepth + lift + run;\n  vec4 world = modelMatrix * vec4(pos, 1.0);\n  vWorld = world.xyz;\n  gl_Position = projectionMatrix * viewMatrix * world;\n}"

SHEET_FRAGMENT = "\nvarying vec4 vPhase0, vPhase1, vSteep0, vSteep1;\nuniform vec4 uHeadX0, uHeadX1, uHeadZ0, uHeadZ1;\nvarying vec3 vWorld;\nvarying float vDepth, vCrest;\nvarying vec2 vSide;\nuniform vec3 uDeep, uShallow, uZenith, uHorizon, uSun, uSunDir, uFoam;\nuniform float uClarity, uCrestScale, uFoamLine, uCaps, uOpacity;\nvoid main() {\n  // No film where the bed stands clear of the water, and no far walls behind the block.\n  if (vDepth <= 0.0006 || (vSide.x > 0.5 && !gl_FrontFacing)) discard;\n  // Slope of the drawn waves; a wave fades out before it gets finer than the pixels can show.\n  vec4 k0 = vSteep0 * cos(vPhase0) * (1.0 - smoothstep(1.0, 2.6, fwidth(vPhase0)));\n  vec4 k1 = vSteep1 * cos(vPhase1) * (1.0 - smoothstep(1.0, 2.6, fwidth(vPhase1)));\n  vec2 slope = vec2(dot(k0, uHeadX0) + dot(k1, uHeadX1), dot(k0, uHeadZ0) + dot(k1, uHeadZ1));\n  vec3 n = normalize(vec3(-slope.x, 1.0, -slope.y));\n  vec3 v = isOrthographic ? normalize(vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2])) : normalize(cameraPosition - vWorld);\n  float facing = clamp(dot(n, v), 0.0, 1.0);\n  float mirror = 0.02 + 0.98 * pow(1.0 - facing, 5.0);\n  vec3 r = reflect(-v, n);\n  vec3 sky = mix(uHorizon, uZenith, 1.0 - exp(-2.6 * max(0.0, r.y)));\n  // Light scattered back: greener where thin, and glowing through raised crests.\n  float thin = exp(-max(0.0, vDepth) * uClarity);\n  float glow = clamp(0.5 + 0.5 * vCrest * uCrestScale, 0.0, 1.0);\n  vec3 body = mix(uDeep, uShallow, clamp(thin * 0.85 + 0.30 * glow * glow, 0.0, 1.0));\n  vec3 c = mix(body, sky, mirror);\n  float glint = pow(max(0.0, dot(r, uSunDir)), 180.0);\n  c += uSun * glint * 0.9;\n  // Foam only where water thins on the beach and on the steepest crests.\n  float edge = uFoamLine * (1.0 - smoothstep(0.004, 0.020, vDepth)) * smoothstep(0.0, 0.003, vDepth);\n  float steep = length(slope);\n  // A thin veil on the very crest, never a solid patch.\n  float cap = 0.38 * uCaps * smoothstep(0.72, 0.96, glow) * smoothstep(0.20, 0.40, steep);\n  c = mix(c, uFoam, clamp(edge + cap, 0.0, 0.92));\n  float alpha = mix(uOpacity * smoothstep(0.0, 0.05, vDepth) , 1.0, clamp(edge + cap, 0.0, 1.0));\n  // Through the cut: light fades with depth below the surface.\n  if (vSide.x > 0.5) {\n    c = mix(uDeep, uShallow, 0.55 * pow(vSide.y, 1.6));\n    alpha = 0.985;\n  }\n  gl_FragColor = vec4(c, alpha);\n}"

def createWaveSheet(K, parent, opts):
    """Builds a wave sheet over the rectangle `width` x `length` (local x, z), centred.

      waves     up to 8 `{ k | omega, amplitude, heading, phase, omega }`
      depthAt   `(x, z) => metres`, default constant `depth`; negative inland of a beach
      shore     heading in radians that depth varies along (needed with `depthAt`)
    """
    width, length, cell, depth, depthAt, shore, waves, name, colors, opacity, clarity, foamLine, caps, skirt = fields(opts,
        width=undefined, length=undefined, cell=undefined, depth=2, depthAt=None, shore=0, waves=undefined,
        name=undefined, colors=undefined, opacity=0.94, clarity=1.6, foamLine=0, caps=0, skirt=None)
    nx = clamp(iround(div(width, cell)), 8, 260)
    nz = clamp(iround(div(length, cell)), 8, 260)
    verts = (nx + 1) * (nz + 1)
    position = Float32Array(verts * 3)
    uv = Float32Array(verts * 2)
    aDepth = Float32Array(verts)
    phase = [Float32Array(verts * 4), Float32Array(verts * 4)]
    wave = [Float32Array(verts * 4), Float32Array(verts * 4)]
    amp = [Float32Array(verts * 4), Float32Array(verts * 4)]
    sx = math.sin(shore)
    sz = math.cos(shore)

    # Cross-shore tables: phase integral and wavenumber against distance along the shore axis.
    N = 512
    reach = abs(sx) * width / 2 + abs(sz) * length / 2
    def fn(w):
        h0 = max(0.05, depthAt(-sx * reach, -sz * reach)) if depthAt else depth
        omega = waveOmega(w.k, h0) if nil(w.omega) else w.omega
        k0 = wavenumberFor(omega, h0) if nil(w.k) else w.k
        still = w.fixed is True
        dir = w.heading - shore
        along = k0 * math.sin(dir)
        K_ = Float64Array(N + 1)
        S = Float64Array(N + 1)
        A = Float64Array(N + 1)
        cg0 = groupSpeed(k0, h0)
        sum = 0
        last = 0
        for i in range(N + 1):
            s = (div(i, N) * 2 - 1) * reach
            h = max(0.012, depthAt(sx * s, sz * s)) if depthAt else depth
            k = wavenumberFor(omega, h) if depthAt and not still else k0
            across = sign(got if truthy(got := math.cos(dir)) else 1) * math.sqrt(max(0, k * k - along * along))
            if i > 0:
                sum += 0.5 * (across + last) * (2 * reach / N)
            last = across
            K_[i] = k
            S[i] = sum
            # Shoaling keeps the energy flux; breaking caps the height at the local limit.
            grown = w.amplitude * math.sqrt(cg0 / max(0.05, groupSpeed(k, h)))
            A[i] = min(grown, 0.39 * h, 0.5 * breakingHeight(k, h))
        return Obj(K=K_, S=S, A=A, along=along, omega=w.drift if w.drift is not undefined else omega,
            phase=default(w.phase, 0), heading=w.heading)
    tables = [fn(v) for v in waves]

    for iz in irange(0, nz, last=True):
        for ix in irange(0, nx, last=True):
            i = iz * (nx + 1) + ix
            x = (div(ix, nx) - 0.5) * width
            z = (div(iz, nz) - 0.5) * length
            position[i * 3] = x
            position[i * 3 + 2] = z
            uv[i * 2] = 1
            aDepth[i] = depthAt(x, z) if depthAt else depth
            s = clamp(div(x * sx + z * sz, reach) * 0.5 + 0.5) * N
            j = min(N - 1, math.floor(s))
            f = s - j
            c = -x * sz + z * sx
            for w in range(SHEET_WAVES):
                at = i * 4 + w % 4
                half = 0 if w < 4 else 1
                tb = js_at(tables, w)
                if not tb:
                    continue
                phase[half][at] = tb.S[j] + (tb.S[j + 1] - tb.S[j]) * f - tb.along * c + tb.phase
                wave[half][at] = tb.K[j] + (tb.K[j + 1] - tb.K[j]) * f
                amp[half][at] = tb.A[j] + (tb.A[j + 1] - tb.A[j]) * f
    # Cut sides: the rim is repeated twice, once riding the waves and once on the bed.
    rim = []
    if skirt:
        for ix in irange(0, nx, last=True):
            rim.append(nz * (nx + 1) + ix)
        iz = nz
        while iz >= 0:
            rim.append(iz * (nx + 1) + nx)
            iz -= 1
        ix = nx
        while ix >= 0:
            rim.append(ix)
            ix -= 1
        for iz in irange(0, nz, last=True):
            rim.append(iz * (nx + 1))
    def grow(array, size=undefined, fill=undefined):
        out = Float32Array(js_length(array) + len(rim) * 2 * size)
        out.set(array)
        for i, v in enumerate(rim):
            for half in range(2):
                for c in irange(size):
                    out[js_length(array) + (i * 2 + half) * size + c] = fill(v, half,
                        c) if fill else array[v * size + c]
        return out
    index = []
    i = 0
    while i + 1 < len(rim):
        a = verts + i * 2
        index.extend([a, a + 1, a + 2, a + 2, a + 1, a + 3])
        i += 1
    for iz in irange(nz):
        for ix in irange(nx):
            a = iz * (nx + 1) + ix
            b = a + nx + 1
            index.extend([a, b, a + 1, a + 1, b, b + 1])
    geometry = T.BufferGeometry()
    geometry.setAttribute("position", T.BufferAttribute(grow(position, 3, lambda v, half, c: skirt(position[v * 3],
        position[v * 3 + 2]) if c == 1 and half else position[v * 3 + c]), 3))
    geometry.setAttribute("uv", T.BufferAttribute(grow(uv, 2, lambda _v, half, c: 1 - half if c == 0 else 1), 2))
    geometry.setAttribute("aDepth", T.BufferAttribute(grow(aDepth, 1), 1))
    for h in range(2):
        geometry.setAttribute(f"aPhase{h}", T.BufferAttribute(grow(phase[h], 4), 4))
        geometry.setAttribute(f"aWave{h}", T.BufferAttribute(grow(wave[h], 4), 4))
        geometry.setAttribute(f"aAmp{h}", T.BufferAttribute(grow(amp[h], 4), 4))
    geometry.setIndex(index)
    geometry.computeBoundingSphere()

    def vec(pick=undefined, *_):
        return [T.Vector4(*[pick(tables[o + q]) if js_at(tables, o + q) else 0 for q in [0, 1, 2, 3]]) for o in [0, 4]]
    o0, o1 = take(vec(lambda b: b.omega), 2)
    x0, x1 = take(vec(lambda b: math.sin(b.heading)), 2)
    z0, z1 = take(vec(lambda b: math.cos(b.heading)), 2)
    total = fold(tables, lambda q, b: q + b.A[0], 0)
    hue = merge(Obj(deep="#1B2E38", shallow="#4F7A78", foam="#D8DDDA"), colors)
    def lin(hex):
        return T.Color(hex)
    material = T.ShaderMaterial(Obj(transparent=True, depthWrite=True, side=T.DoubleSide,
        uniforms=Obj(uTime=Obj(value=0), uSwash=Obj(value=0), uOmega0=Obj(value=o0), uOmega1=Obj(value=o1),
        uHeadX0=Obj(value=x0), uHeadX1=Obj(value=x1), uHeadZ0=Obj(value=z0), uHeadZ1=Obj(value=z1),
        uGain0=Obj(value=T.Vector4(1, 1, 1, 1)), uGain1=Obj(value=T.Vector4(1, 1, 1, 1)),
        uDeep=Obj(value=lin(hue.deep)), uShallow=Obj(value=lin(hue.shallow)), uFoam=Obj(value=lin(hue.foam)),
        uZenith=Obj(value=T.Color(0.2, 0.24, 0.3)), uHorizon=Obj(value=T.Color(0.26, 0.29, 0.33)),
        uSun=Obj(value=T.Color(0, 0, 0)), uSunDir=Obj(value=T.Vector3(0, 1, 0)), uClarity=Obj(value=clarity),
        uCrestScale=Obj(value=1 / total if total > 1e-6 else 0), uFoamLine=Obj(value=foamLine), uCaps=Obj(value=caps),
        uOpacity=Obj(value=opacity)), vertexShader=SHEET_VERTEX, fragmentShader=SHEET_FRAGMENT))
    material.name = "waterSheet"
    mesh = T.Mesh(geometry, material)
    mesh.name = name
    mesh.castShadow = False
    mesh.receiveShadow = False
    mesh.frustumCulled = False
    assign(mesh.userData, Obj(nxNoShadow=True, nxShadowSet=True, nxNoCollide=True, nxNoBake=True, nxOpen="water"))
    parent.add(mesh)
    base = Obj(deep=lin(hue.deep), shallow=lin(hue.shallow), foam=lin(hue.foam))

    def light(tones, *_):
        u = material.uniforms
        e = 0.55 * (tones.zenith[1] + tones.horizon[1]) + 0.5 * tones.sun[1] * max(0, tones.sunDir[1])
        u.uZenith.value.setRGB(*tones.zenith)
        u.uHorizon.value.setRGB(*tones.horizon)
        u.uSun.value.setRGB(*tones.sun)
        u.uSunDir.value.set(*tones.sunDir)
        u.uDeep.value.copy(base.deep).multiplyScalar(2.4 * e)
        u.uShallow.value.copy(base.shallow).multiplyScalar(2.4 * e)
        u.uFoam.value.copy(base.foam).multiplyScalar(1.15 * e)

    def heightAt(x, z=undefined, t=undefined, *_):
        """Same sum as the shader, for floating things and audits (local metres)."""
        s = clamp(div(x * sx + z * sz, reach) * 0.5 + 0.5) * N
        j = min(N - 1, math.floor(s))
        f = s - j
        c = -x * sz + z * sx
        y = 0
        for tb in tables:
            a = tb.A[j] + (tb.A[j + 1] - tb.A[j]) * f
            k = tb.K[j] + (tb.K[j + 1] - tb.K[j]) * f
            q = math.sin(tb.S[j] + (tb.S[j + 1] - tb.S[j]) * f - tb.along * c + tb.phase - tb.omega * t)
            y += a * q - 0.5 * a * a * k * (1 - 2 * q * q)
        return y

    return Obj(mesh=mesh, material=material, tables=tables, light=light, heightAt=heightAt, vertices=verts)

def createOpenWater(K, parent, opts=undefined):
    """A cut block of open water under wind: sea or pond chop, with optional swell.

      wind     mean 10 m wind in m/s, or a wind field
      toward   heading in degrees when `wind` is a number
      fetch    metres of open water upwind; Infinity for a developed sea
      swell    `{ height, wavelength, toward }` from a distant wind
      patch    longest wind wave drawn, default 1.1 x the smaller side

    `api.update(t, { tones, gain })`; `api.heightAt(x, z, t)` floats things.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createOpenWater"
    width, length, depth, wind, toward, fetch, swell, seed, block, cell = fields(opts, width=9, length=6.4, depth=4,
        wind=5, toward=58, fetch=math.inf, swell=None, seed=1, block=0.9, cell=0.055)
    if not width > 0.5 or not length > 0.5 or not depth > 0.01:
        raise RangeError(f"{fn}: width, length, and depth must be positive metres")
    speed = wind.speed if get(wind, "isWindField") else wind
    heading = (math.atan2(wind.heading(0)[0], wind.heading(0)[2]) * 180 / math.pi if nil(wind.toward)
        else wind.toward) if get(wind, "isWindField") else toward
    patch = 1.1 * min(width, length) if nil(opts.patch) else opts.patch
    waves = seaComponents(Obj(speed=speed, fetch=fetch, toward=heading, depth=depth, patch=patch, swell=swell,
        seed=seed, count=SHEET_WAVES))
    g = seat(K.dynamic(parent, uid("OpenWater", opts.name)), opts)
    # Whitecaps start near Beaufort 3 to 4 and are common from 5.
    caps = smooth(4.5, 11, speed)
    sheet = createWaveSheet(K, g, Obj(width=width, length=length, cell=cell, depth=depth, waves=waves,
        name=f"{text(g.name)}.surface", colors=opts.colors, caps=caps, opacity=default(opts.opacity, 1),
        skirt=(lambda *_: -block) if block > 0 else None))

    def update(t=undefined, opts=undefined, *_):
        tones, gain = fields(opts, tones=DEFAULT_TONES, gain=1)
        if not is_finite(t):
            raise RangeError(f"{fn}.update: t must be finite")
        sheet.material.uniforms.uTime.value = t
        sheet.material.uniforms.uGain0.value.setScalar(gain)
        sheet.material.uniforms.uGain1.value.setScalar(gain)
        sheet.light(tones)
        return g

    update(0)
    return expose(g, Obj(update=update, heightAt=sheet.heightAt), Obj(), Obj(kind="open_water", width=width,
        length=length, depth=depth, speed=speed, waves=waves, vertices=sheet.vertices))

def createShore(K, parent, opts=undefined):
    """Sloping beach with waves that shorten, grow, and break toward the shore, and a thin wash
    that runs up fast and drains back slowly. Local -z is seaward.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createShore"
    width, length, slope, waterline, wind, swell, seed, sand, period = fields(opts, width=9, length=7, slope=0.09,
        waterline=0.6, wind=4, swell=undefined, seed=1, sand="#B79F78", period=None)
    if swell is undefined:
        swell = Obj(height=0.16, wavelength=3.4)
    if not (slope > 0.01 and slope < 0.6):
        raise RangeError(f"{fn}: slope must be within (0.01, 0.6)")
    g = seat(K.dynamic(parent, uid("Shore", opts.name)), opts)
    shoreZ = length * (waterline - 0.5) + 0
    def depthAt(_x=undefined, z=undefined, *_):
        return slope * (shoreZ - z)
    deepest = depthAt(0, -length / 2)
    # Swell comes straight in; wind chop rides on it.
    waves = seaComponents(Obj(speed=wind, fetch=400, toward=0, depth=deepest, patch=1.2, count=5, seed=seed))
    for w in waves:
        w.heading = 0.35 * math.sin(w.heading * 3.1)
    omega = waveOmega(div(TAU, swell.wavelength), deepest)
    waves.append(Obj(k=div(TAU, swell.wavelength), omega=omega, amplitude=0.5 * swell.height, heading=0, phase=0))
    sheet = createWaveSheet(K, g, Obj(width=width, length=length, cell=0.05, depthAt=depthAt, shore=0, waves=waves,
        name=f"{text(g.name)}.surface", colors=opts.colors, foamLine=0.85, caps=0.5, clarity=5, opacity=0.9,
        skirt=lambda _x, z, *_: min(0, -depthAt(0, z)) - 0.002))

    # The bed is a closed wedge of sand.
    bed = T.BufferGeometry()
    y0 = -deepest
    y1 = -depthAt(0, length / 2)
    base = y0 - 0.25
    hx = width / 2
    hz = length / 2
    p = [-hx, y0, -hz, hx, y0, -hz, hx, y1, hz, -hx, y1, hz, -hx, base, -hz, hx, base, -hz, hx, base, hz, -hx, base, hz]
    idx = [0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]
    bed.setAttribute("position", T.Float32BufferAttribute(p, 3))
    bed.setIndex(idx)
    flat = bed.toNonIndexed()
    flat.computeVertexNormals()
    flat.setAttribute("uv", T.Float32BufferAttribute(Float32Array(flat.attributes.position.count * 2), 2))
    sandMat = K.mat(sand, 0.94, 0, Obj(unique=True))
    sandMat.name = "beachSand"
    bedMesh = K.mesh(g, flat, sandMat)
    bedMesh.name = f"{text(g.name)}.bed"
    bedMesh.receiveShadow = True
    bedMesh.castShadow = True
    assign(bedMesh.userData, Obj(nxSurfaceWeather="sand"))

    cycle = default(period, div(TAU, omega))
    runup = min(0.12, 0.9 * math.sqrt(swell.height * swell.wavelength) * slope + 0.02)

    def level(t, *_):
        return runup * (0.72 * swash(div(t, cycle)) + 0.28 * swash(div(t, 1.618 * cycle) + 0.37)) - 0.25 * runup

    def update(t=undefined, opts=undefined, *_):
        opts = default(opts, Obj())
        tones = opts.tones
        if tones is undefined:
            tones = DEFAULT_TONES
        sheet.material.uniforms.uTime.value = t
        sheet.material.uniforms.uSwash.value = level(t)
        sheet.light(tones)
        return g

    update(0)
    return expose(g, Obj(update=update, heightAt=sheet.heightAt, washLevel=level), Obj(), Obj(kind="shore", width=width,
        length=length, slope=slope, shoreZ=shoreZ, runup=runup, period=cycle, waves=waves, deepest=deepest, bed=bedMesh,
        vertices=sheet.vertices))

def createRiver(K, parent, opts=undefined):
    """A straight reach of river flowing along +x. Speed follows Manning's formula; the surface
    carries waves that stand still against the stream, ripples that ride down with it, and
    slender flow lines that move faster in mid-stream than near the banks.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createRiver"
    length, width, depth, slope, roughness, lines, seed = fields(opts, length=9, width=3, depth=0.45, slope=0.004,
        roughness=0.035, lines=26, seed=1)
    if not width > 0.3 or not depth > 0.02 or not slope > 0:
        raise RangeError(f"{fn}: width, depth, and slope must be positive")
    radius = div(width * depth, width + 2 * depth)
    speed = channelSpeed(radius, slope, roughness)
    g = seat(K.dynamic(parent, uid("River", opts.name)), opts)
    waves = []
    ks = standingWavenumber(speed, depth)
    if ks > 0 and ks < 60:
        waves.append(Obj(k=ks, omega=0.001, drift=0, fixed=True, amplitude=min(0.022, 0.10 / ks),
            heading=math.pi / 2 + 0.22, phase=0.4))
        waves.append(Obj(k=ks, omega=0.001, drift=0, fixed=True, amplitude=min(0.016, 0.07 / ks),
            heading=math.pi / 2 - 0.31, phase=2.1))
    for i in range(4):
        k = TAU / (0.22 + 0.20 * i)
        heading = math.pi / 2 + (hash2(i, 5, seed) - 0.5) * 1.5
        # Seen from the bank a ripple moves with the stream plus its own speed.
        waves.append(Obj(k=k, fixed=True, drift=waveOmega(k, depth) + k * math.sin(heading) * speed,
            amplitude=0.0022 + 0.0012 * i, heading=heading, phase=TAU * hash2(i, 9, seed)))
    sheet = createWaveSheet(K, g, Obj(width=length, length=width, cell=0.05, depth=depth, waves=waves,
        name=f"{text(g.name)}.surface", colors=merge(Obj(deep="#22352F", shallow="#5E7A62"), opts.colors), clarity=2.2,
        opacity=0.93))
    flow = createMarkBatch(g, Obj(kind="slick", capacity=lines, name=f"{text(g.name)}.flow", renderOrder=6))
    # Open-channel profile across the stream: fastest in the middle, slow at the banks.
    def speedAt(z, *_):
        return speed * 1.22 * (1 - power(abs(div(2 * z, width)), 2.6) * 0.86)
    c = [0, 0, 0]

    def update(t=undefined, opts=undefined, *_):
        opts = default(opts, Obj())
        tones = opts.tones
        if tones is undefined:
            tones = DEFAULT_TONES
        sheet.material.uniforms.uTime.value = t
        sheet.light(tones)
        flow.begin()
        for i in irange(lines):
            z = (hash2(i, 13, seed) - 0.5) * width * 0.92
            v = speedAt(z)
            span = length + 1.2
            u = rem(rem(div(v * t, span) + hash2(i, 17, seed), 1) + 1, 1)
            x = (u - 0.5) * span
            half = 0.10 + 0.22 * hash2(i, 19, seed) * div(v, speed)
            fade = smooth(0, 0.6, length / 2 - abs(x)) * (0.5 + 0.5 * hash2(i, 23, seed))
            put(c, 0, tones.horizon[0] * 1.5)
            put(c, 1, tones.horizon[1] * 1.5)
            put(c, 2, tones.horizon[2] * 1.5)
            flow.push(x, sheet.heightAt(x, z, t) + 0.004, z, half, 0, 0, 0.010 + 0.012 * hash2(i, 29, seed),
                0.42 * fade, 0, c[0], c[1], c[2])
        flow.commit()
        return g

    update(0)
    return expose(g, Obj(update=update, heightAt=sheet.heightAt, speedAt=speedAt), Obj(), Obj(kind="river",
        length=length, width=width, depth=depth, speed=speed, standingWavelength=TAU / ks if ks > 0 else 0, waves=waves,
        batches=Obj(flow=flow), budget=lines, vertices=sheet.vertices))

def createFountainWater(K, fountain, opts=undefined):
    """Running water for `createStoneFountain`: a rising centre jet, four nozzle arcs, a sheet
    falling from the bowl that narrows and tears into strands, and rings where it all lands.
    Every path is ballistic; speeds come from the height or reach asked for.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createFountainWater"
    info = get(get(fountain, "userData"), "info")
    if not get(info, "waterRadius") > 0 or not get(info, "spoutY") > 0:
        raise RangeError(f"{fn}: expected a fountain from createStoneFountain")
    jetHeight, seed, nozzles, sheet = fields(opts, jetHeight=0.42, seed=1, nozzles=4, sheet=True)
    if not (jetHeight >= 0 and jetHeight <= 4):
        raise RangeError(f"{fn}: jetHeight must be within [0, 4]")
    g = K.dynamic(fountain, uid("FountainWater", opts.name))
    perJet = 46
    perArc = 30
    perStrand = 13
    strands = 16
    capacity = perJet * 2 + nozzles * perArc + strands * perStrand
    beads = createMarkBatch(g, Obj(kind="bead", capacity=capacity, name=f"{text(g.name)}.water", minPixels=0.7))
    rings = createMarkBatch(g, Obj(kind="ring", capacity=48, name=f"{text(g.name)}.rings", renderOrder=9))

    top = info.tierHeight
    bowl = info.bowlY - 0.05
    v0 = jetSpeed(jetHeight)
    jetFlight = flightTime(v0, top, bowl)
    jetD = 0.017
    # Nozzle arcs rise at 52 degrees and must land inside the bowl.
    reach = 0.72 * info.bowlRadius - info.nozzleRadius * 0.4
    climb = 52 * (math.pi / 180)
    dropY = info.spoutY - 0.025 - bowl
    va = math.sqrt(div(GRAVITY * reach * reach, 2 * math.cos(climb) ** 2 * (reach * math.tan(climb) + dropY)))
    arcFlight = div(reach, va * math.cos(climb))
    arcD = 0.008
    # The sheet leaves the rim almost flat and slow.
    lip = 0.32
    rimR = info.bowlRadius * 1.02
    fallTime = math.sqrt(div(2 * (info.bowlY - info.waterY), GRAVITY))
    p = [0, 0, 0]
    c = [0, 0, 0]
    spot = T.Vector3()

    film = None
    if sheet:
        sides = 8 if info.shape == "octagonal" else 24
        rows = 22
        cols = 5
        pos = []
        uvs = []
        idx = []
        for s in range(sides):
            a0 = div(s, sides) * TAU
            a1 = div(s + 1, sides) * TAU
            at = js_whole(len(pos) / 3)
            for r in range(rows + 1):
                tau_ = div(r, rows) * fallTime
                y = info.bowlY - 0.5 * GRAVITY * tau_ * tau_
                R = rimR + lip * tau_
                for q in range(cols + 1):
                    # Surface tension draws each falling pane together toward its middle.
                    w = 0.5 + (div(q, cols) - 0.5) * (0.92 - 0.34 * div(tau_, fallTime))
                    x = R * (math.sin(a0) * (1 - w) + math.sin(a1) * w)
                    z = R * (math.cos(a0) * (1 - w) + math.cos(a1) * w)
                    pos.extend([x, y, z])
                    uvs.extend([div(q, cols) + s * 1.37, tau_])
            for r in range(rows):
                for q in range(cols):
                    i = at + r * (cols + 1) + q
                    idx.extend([i, i + cols + 1, i + 1, i + 1, i + cols + 1, i + cols + 2])
        geometry = T.BufferGeometry()
        geometry.setAttribute("position", T.Float32BufferAttribute(pos, 3))
        geometry.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
        geometry.setIndex(idx)
        geometry.computeVertexNormals()
        material = T.ShaderMaterial(Obj(transparent=True, depthWrite=False, side=T.DoubleSide,
            uniforms=Obj(uTime=Obj(value=0), uFall=Obj(value=fallTime), uTone=Obj(value=T.Color(0.4, 0.45, 0.5))),
            vertexShader="\nvarying vec2 vUv;\nvarying vec3 vN;\nvoid main() {\n  vUv = uv;\n  vN = normalize(normalMatrix * normal);\n  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);\n}",
            
# Marks ride down at the water's own speed because uv.y is time since the rim.
fragmentShader="\nvarying vec2 vUv;\nvarying vec3 vN;\nuniform float uTime, uFall;\nuniform vec3 uTone;\nvoid main() {\n  float age = vUv.y / uFall;\n  float across = fract(vUv.x);\n  float side = floor(vUv.x);\n  float lane = 0.5 + 0.30 * cos(6.2831853 * (1.9 * across + 0.37 * side)) + 0.20 * cos(6.2831853 * (4.3 * across + 0.61 * side));\n  float run = 0.5 + 0.5 * sin(6.2831853 * (3.1 * (uTime - vUv.y) + 0.9 * side + 0.8 * across));\n  float torn = smoothstep(0.35, 1.0, age);\n  float body = mix(1.0, smoothstep(0.34, 0.72, lane), torn);\n  float rim = pow(1.0 - abs(vN.z), 2.0);\n  float alpha = (0.10 + 0.16 * lane + 0.10 * run * (0.4 + 0.6 * torn) + 0.20 * rim) * body * (1.0 - 0.55 * torn) * smoothstep(0.0, 0.03, age);\n  gl_FragColor = vec4(uTone * (0.85 + 0.5 * lane), alpha);\n}"))
        material.name = "fallingSheet"
        film = T.Mesh(geometry, material)
        film.name = f"{text(g.name)}.sheet"
        film.renderOrder = 8
        assign(film.userData, Obj(nxNoShadow=True, nxShadowSet=True, nxNoCollide=True, nxNoBake=True, nxOpen="water"))
        g.add(film)

    # One drop of a jet: long and joined near the nozzle, round once the stream has broken up.
    def drop(origin, velocity=undefined, age=undefined, spacing=undefined, d=undefined, whole=undefined,
            alpha=undefined, tones=undefined):
        ballistic(origin, velocity, age, p)
        vy = velocity[1] - GRAVITY * age
        speed = math.hypot(velocity[0], vy, velocity[2])
        travelled = math.hypot(velocity[0], velocity[1], velocity[2]) * age
        loose = smooth(0.35 * whole, whole, travelled)
        # A joined stream spans the gap to its neighbour; a loose drop smears over a short exposure.
        half = 0.85 * spacing + (0.0045 - 0.85 * spacing) * loose + 0.3 * d / max(0.3, speed)
        # Water lets most light through: it shows the sky it mirrors and only a little of the sun.
        put(c, 0, 1.2 * tones.horizon[0] + 0.2 * tones.sun[0])
        put(c, 1, 1.2 * tones.horizon[1] + 0.2 * tones.sun[1])
        put(c, 2, 1.2 * tones.horizon[2] + 0.2 * tones.sun[2])
        spot.set(p[0], p[1], p[2]).applyMatrix4(g.matrixWorld)
        lampLight(tones, spot.x, spot.y, spot.z, 0.10, c)
        beads.push(p[0], p[1], p[2], velocity[0] * half, vy * half, velocity[2] * half, d * (0.42 - 0.20 * loose),
            alpha * (1 - 0.3 * loose), loose, c[0], c[1], c[2])

    O = [0, 0, 0]
    V = [0, 0, 0]
    def cycle(t, T_, i, n):
        return rem(rem(div(t, T_) + div(i, n), 1) + 1, 1)

    def update(t=undefined, opts=undefined, *_):
        tones, flow = fields(opts, tones=DEFAULT_TONES, flow=1)
        if not is_finite(t):
            raise RangeError(f"{fn}.update: t must be finite")
        beads.begin()
        rings.begin()
        if flow > 0.01:
            if jetHeight > 0.02:
                n = perJet * 2
                whole = breakupLength(jetD, v0)
                for i in range(n):
                    u = cycle(t, jetFlight, i, n)
                    age = u * jetFlight
                    b = math.floor(div(t, jetFlight) + i / n)
                    az = TAU * hash2(i, b, seed)
                    # Turbulence spreads the stream a little; it widens with age and falls clear.
                    out = 0.008 + 0.055 * hash2(i, b, seed + 3) ** 2
                    put(O, 0, 0)
                    put(O, 1, top)
                    put(O, 2, 0)
                    put(V, 0, math.cos(az) * out)
                    put(V, 1, v0 * (0.95 + 0.07 * hash2(i, b, seed + 7)))
                    put(V, 2, math.sin(az) * out)
                    drop(O, V, age, jetFlight / n, jetD, 0.7 * whole, 0.8 * flow * (1 - smooth(0.93, 1, u)), tones)
            for j in irange(nozzles):
                a = j * math.pi / 2
                put(O, 0, math.cos(a) * info.nozzleRadius)
                put(O, 1, info.spoutY - 0.025)
                put(O, 2, math.sin(a) * info.nozzleRadius)
                put(V, 0, math.cos(a) * va * math.cos(climb))
                put(V, 1, va * math.sin(climb))
                put(V, 2, math.sin(a) * va * math.cos(climb))
                for i in range(perArc):
                    u = cycle(t, arcFlight, i, perArc)
                    drop(O, V, u * arcFlight, arcFlight / perArc, arcD, breakupLength(arcD, va),
                        0.75 * flow * (1 - smooth(0.94, 1, u)), tones)
            for s in range(strands):
                a = (s + 0.5) / strands * TAU
                face = math.cos(math.pi / (8 if info.shape == "octagonal" else 24))
                put(O, 0, math.sin(a) * rimR * face)
                put(O, 1, info.bowlY)
                put(O, 2, math.cos(a) * rimR * face)
                put(V, 0, math.sin(a) * lip)
                put(V, 1, 0)
                put(V, 2, math.cos(a) * lip)
                for i in range(perStrand):
                    u = cycle(t * (0.985 + 0.03 * hash2(s, 3, seed)), fallTime, i + 0.85 * hash2(i, s, seed + 5),
                        perStrand)
                    d = strandDiameter(0.016, 0.45, info.bowlY - (info.bowlY - 0.5 * GRAVITY * (u * fallTime) ** 2))
                    drop(O, V, u * fallTime, fallTime / perStrand, d, 0.35, 0.55 * flow * smooth(0.45, 0.8,
                        u) * (1 - smooth(0.96, 1, u)), tones)
            # Rings run out from where the strands strike, at the group speed for short waves.
            cg = groupSpeed(TAU / 0.05, info.waterDepth)
            land = rimR + lip * fallTime
            i = 0
            while i < rings.capacity:
                life = 0.75
                q = t / life + hash2(i, 3, seed)
                b = math.floor(q)
                u = q - b
                s = math.floor(hash2(i, b, seed + 5) * strands)
                a = (s + 0.5) / strands * TAU
                r = land * 0.98 + (hash2(i, b, seed + 9) - 0.5) * 0.05
                e = 1.15 * tones.horizon[1] + 0.12 * tones.sun[1]
                rings.push(math.sin(a) * r, info.waterY + 0.010, math.cos(a) * r, 0, 0, 0, 0.012 + cg * u * life,
                    flow * 0.34 * power(1 - u, 1.5) * smooth(0, 0.1, u), 0.12, e, e * 1.03, e * 1.05)
                i += 1
        beads.commit()
        rings.commit()
        if film:
            film.visible = flow > 0.01
            film.material.uniforms.uTime.value = t
            film.material.uniforms.uTone.value.setRGB(1.15 * tones.horizon[0] + 0.16 * tones.sun[0],
                1.15 * tones.horizon[1] + 0.16 * tones.sun[1], 1.15 * tones.horizon[2] + 0.16 * tones.sun[2])
        return g

    update(0)
    return expose(g, Obj(update=update), Obj(), Obj(kind="fountain_water", jetHeight=jetHeight, jetSpeed=v0,
        jetFlight=jetFlight, arcSpeed=va, arcFlight=arcFlight, fallTime=fallTime, landingRadius=rimR + lip * fallTime,
        batches=Obj(beads=beads, rings=rings), budget=beads.capacity + rings.capacity))

def createDrips(K, parent, opts=undefined):
    """Drips from fixed points, for eaves, taps, and branches after rain. A drop swells while it
    hangs, lets go, falls freely, and leaves a ring.

      points   `[[x, y, z], ...]`; floorY   height they land on; interval   seconds between drops
    """
    if opts is undefined:
        opts = Obj()
    fn = "createDrips"
    points, floorY, interval, seed, diameter = fields(opts, points=[[0, 1, 0]], floorY=0, interval=1.7, seed=1,
        diameter=0.0046)
    if not isinstance(points, list) or not len(points) or len(points) > 64:
        raise RangeError(f"{fn}: points must list 1 to 64 positions")
    g = seat(K.dynamic(parent, uid("Drips", opts.name)), Obj())
    drops = createMarkBatch(g, Obj(kind="bead", capacity=len(points) * 2, name=f"{text(g.name)}.drops", minPixels=0.8))
    rings = createMarkBatch(g, Obj(kind="ring", capacity=len(points) * 2, name=f"{text(g.name)}.rings", renderOrder=9))
    cg = groupSpeed(TAU / 0.04)

    def update(t=undefined, opts=undefined, *_):
        tones, rate = fields(opts, tones=DEFAULT_TONES, rate=1)
        drops.begin()
        rings.begin()
        if rate > 0.01:
            for i, q in pairs(points):
                period = interval * (0.8 + 0.5 * hash2(i, 3, seed)) / max(0.1, rate)
                n = math.floor(div(t, period) + hash2(i, 5, seed))
                since = t - (n - hash2(i, 5, seed)) * period
                flight = math.sqrt(div(2 * (q[1] - floorY), GRAVITY))
                e = 1.6 * tones.horizon[1] + 0.4 * tones.sun[1]
                hang = min(1, div(since, period))
                drops.push(q[0], q[1] - diameter * hang, q[2], 0, 0.25 * diameter * hang, 0,
                    0.5 * diameter * power(hang, 0.5), 0.85, 1, e, e, 1.04 * e)
                if since < flight:
                    v = GRAVITY * since
                    drops.push(q[0], q[1] - 0.5 * GRAVITY * since * since, q[2], 0, v / 240 + diameter * 0.3, 0,
                        0.5 * diameter, 0.85, 1, e, e, 1.04 * e)
                else:
                    age = since - flight
                    if age < 0.7:
                        rings.push(q[0], floorY + 0.004, q[2], 0, 0, 0, 0.008 + cg * age * 0.7,
                            0.4 * power(1 - age / 0.7, 1.5) * smooth(0, 0.06, age), 0.12, e, e, 1.04 * e)
        drops.commit()
        rings.commit()
        return g

    update(0)
    return expose(g, Obj(update=update), Obj(), Obj(kind="drips", batches=Obj(drops=drops, rings=rings),
        budget=len(points) * 4))


__all__ = ["SHEET_WAVES", "createOpenWater", "createShore", "createRiver", "createFountainWater", "createDrips"]
