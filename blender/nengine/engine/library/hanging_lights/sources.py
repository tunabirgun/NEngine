# SPDX-License-Identifier: MIT
# Translated from src/library/hanging_lights/sources.js. Do not edit.
"""Flames, mantles and lamps carried by a fixture, tied to the emitter contract.

A bank owns every luminous point of one fixture. Its points are pooled into one emitter (or a
few, for wide fixtures seen close up), so a branch of 24 candles takes one light slot while each
flame still burns, leans and is lit or snuffed by itself.
"""
import math
from ...js import (Float64Array, Map, Obj, RangeError, assign, at as js_at, default, div, fields, fill, fixed,
    freeze_data, irange, is_finite, merge, nil, number, pairs, put, rem, set_item, sort, text, truthy, undefined)
from ...core import three as T
from ...core.emitter_tags import createEmitterState, paintGlow, tagEmitter
from ...core.flicker import createFlickerState, evalFlicker
from ...core.light_sources import resolveLightSource
from ...core.math import hashSeed
from ...kinematics.wind_field import flameDraught
from ..physical import densityOf
from ..vessels.forms import (createCollector, placed, revolveGeometry, smoothProfile, turnedGeometry)

# Wax burnt by one candle, kg/s: 0.1 g per minute (compiled value for an ordinary candle).
CANDLE_BURN = 0.1e-3 / 60

def candleBurnRate(radius, wax=undefined):
    """Speed in m/s at which a candle of `radius` metres gets shorter."""
    if wax is undefined:
        wax = "beeswax"
    return div(CANDLE_BURN, densityOf(wax) * math.pi * radius * radius)

# Seconds a person needs per source, by the way it is lit or put out.
# lighting pole or taper, then a snuffer
LIGHTING_TIMES = freeze_data(Obj(taper=freeze_data(Obj(light=3, extinguish=2)),
oil=freeze_data(Obj(light=4, extinguish=2)), gas=freeze_data(Obj(light=2.5, extinguish=1)),  # tap and match
switch=freeze_data(Obj(light=0, extinguish=0)), tube=freeze_data(Obj(light=0, extinguish=0))))

FLAME_PROFILE = [[0.001, 0, None, 1], [0.0028, 0.0025], [0.004, 0.0085], [0.0036, 0.0145], [0.0021, 0.021], [0.0008,
    0.0262], [0.0002, 0.028, None, 1]]

# Teardrop for wicks; an open gas burner spreads its flame into a flat fan.
def flameGeometry(K, fan):
    path = [[0, 0], *smoothProfile(FLAME_PROFILE, 0.004), [0, 0.028]]
    geo = revolveGeometry(K, path, Obj(segs=14))
    if fan:
        p = geo.attributes.position
        for i in irange(p.count):
            u = p.getY(i) / 0.028
            p.setXYZ(i, p.getX(i) * (1.2 + 7.5 * u * (1.25 - u)), p.getY(i) * (1.8 - 0.35 * min(1,
                abs(p.getX(i)) / 0.004)), p.getZ(i) * 0.9)
        geo.computeVertexNormals()
    return geo

# Burning soot seen by a camera set for the room it lights: pale gold, however deep the colour of
# its light. Mixing that colour with white instead would turn the flame pink.
FLAME_GOLD = [1, 0.74, 0.36]

def paintFlame(material, glow, amount):
    c = glow.color
    material.emissive.setRGB(c[0] + (FLAME_GOLD[0] - c[0]) * 0.75, c[1] + (FLAME_GOLD[1] - c[1]) * 0.75,
        c[2] + (FLAME_GOLD[2] - c[2]) * 0.75)
    material.emissiveIntensity = glow.radiance * amount

def glowOf(K, name, color, intensity, opts=undefined):
    if opts is undefined:
        opts = Obj()
    m = T.MeshStandardMaterial(merge(Obj(color=color, roughness=0.5, metalness=0, emissive=T.Color(color),
        emissiveIntensity=intensity), opts))
    m.name = name
    return m

def createSourceBank(K, owner, parent, opts):
    """Adds the luminous points of a fixture and declares its emitters.

      points     `[{ x, y, z }]` in `parent` metres: socket top for candles, burner or lamp centre
      kind       `candle`, `oil`, `gas`, `bulb` or `panel` (its meshes come in `panels`)
      source     key of `LIGHT_SOURCES`; `lumens` per point, default the source's own
      candle     `{ radius, height, wax }` for candles
      emit       how the flux leaves: `[{ share, beam?, axis?, at?, shape?, size? }]`, default all
                 of it freely from the mean position
      clusters   number of sectors pooled apart, each taking a light slot of its own
    """
    name, points, kind, source, lumens, kelvin, candle, emit, clusters, priority, look, bulb, panels, count, years, flameScale = fields(opts,
        name=undefined, points=undefined, kind=undefined, source=undefined, lumens=None, kelvin=None, candle=None,
        emit=undefined, clusters=1, priority=0, look=None, bulb=None, panels=[], count=None, years=None, flameScale=1)
    if emit is undefined:
        emit = [Obj(share=1)]
    src = resolveLightSource(source)
    each = src.lumens.value if nil(lumens) else lumens
    n = len(points)
    levels = fill(Float64Array(n), 1)
    flames = []
    seeds = []
    flaming = kind == "candle" or kind == "oil" or kind == "gas"
    tiers = []
    wax = merge(Obj(radius=0.011, height=0.16, wax="beeswax"), candle) if candle else None
    rate = candleBurnRate(wax.radius, wax.wax) if wax else 0
    nominal = resolveLightSource(source).kelvin.value
    tone = "#FFC070" if nominal < 2300 else "#FFDFAE" if nominal < 3300 else "#F2F6EA"
    base = 1.5 if flaming else 1.15
    # A flame gives light and takes none, so the lamps around it must not tint it.
    material = glowOf(K, f"{text(name)}.glow", tone, base, Obj(color="#000000", emissive=T.Color(tone)) if flaming
        else Obj())
    lit = [material, *[p.material for p in panels]]
    strength = [base, *[p.material.emissiveIntensity if nil(p.rest) else p.rest for p in panels]]

    if flaming:
        flame = flameGeometry(K, kind == "gas")
        byHeight = Map()
        for i, p in pairs(points):
            key = fixed(p.y, 4)
            if not byHeight.has(key):
                byHeight.set(key, [])
            byHeight.get(key).append(i)
        for key, list_ in byHeight:
            y = number(key)
            tier = Obj(y=y, body=None, tops=K.dynamic(parent, f"{text(name)}.tops", 0, y + (wax.height if wax else 0),
                0))
            if wax:
                tier.body = K.dynamic(parent, f"{text(name)}.candles", 0, y, 0)
                r = wax.radius
                stick = turnedGeometry(K, [[*p, None, 1] if i == 1 else p for i, p in enumerate([[0, 0], [r, 0], [r,
                    wax.height * 0.94], [r * 0.92, wax.height * 0.985], [r * 0.55, wax.height], [0, wax.height]])], 16,
                    0.05)
                c = createCollector(K, tier.body, name)
                for i in list_:
                    c.add("wax", K.m.wax, stick, placed(points[i].x, 0, points[i].z))
                c.flush(Obj(nxNoBake=True))
                w = createCollector(K, tier.tops, name)
                wick = turnedGeometry(K, [[0, -0.002], [0.0009, -0.002], [0.0008, 0.006], [0, 0.0065]], 6)
                for i in list_:
                    w.add("wick", K.m.ink2, wick, placed(points[i].x, 0, points[i].z))
                w.flush(Obj(nxNoCollide=True, nxNoShadow=True))
            for i in list_:
                node = K.dynamic(tier.tops, f"{text(name)}.flame.{text(i)}", points[i].x, 0.0035 if wax else 0,
                    points[i].z)
                mesh = K.solid(K.mesh(node, flame, material))
                mesh.name = f"{text(name)}.flame"
                if points[i].turn:
                    mesh.rotation.y = points[i].turn
                assign(mesh.userData, Obj(nxNoCollide=True, nxNoShadow=True, nxNoBake=True))
                put(flames, i, node)
                put(seeds, i, merge(src.flicker, flames=1, seed=rem(hashSeed(f"{text(name)}.{text(i)}"), 65521)))
            tiers.append(tier)
    elif kind == "bulb":
        c = createCollector(K, parent, name)
        for p in points:
            c.add("lamp", material, bulb, placed(p.x, p.y, p.z, p.rx or 0, p.ry or 0, p.rz or 0))
        c.flush(Obj(nxNoShadow=True, nxNoBake=True))

    # Sources split into sectors by azimuth; every sector and every part of the flux is one emitter.
    parts = max(1, min(clusters, n))
    order = sort([i for i, _ in enumerate(points)], lambda a, b: got if truthy(got := math.atan2(points[a].x,
        points[a].z) - math.atan2(points[b].x, points[b].z)) else a - b)
    sectors = [[_ for i, _ in enumerate(order) if math.floor(div(i * parts, n)) == k] for k in irange(parts)]
    own = createFlickerState()
    now = 0
    burnt = 0
    burnedOut = False
    emitters = []

    def moveFlames(list_, flick):
        mean = 0
        for q in range(len(list_)):
            mean += set_item(deviation, list_[q], evalFlicker(now, js_at(seeds, list_[q]), own).height - 1)
        mean = div(mean, len(list_))
        for q in range(len(list_)):
            i = list_[q]
            node = flames[i]
            u = 0 if burnedOut else levels[i]
            node.visible = u > 0.001
            if not node.visible:
                continue
            # The sector's flames average to the pooled height, so mesh and light stay in step.
            size = flameScale * max(0.25, min(1.3, 0.35 + 0.65 * u))
            tall = max(0.3, flick.height + deviation[i] - mean)
            node.scale.set(size * flick.width, size * tall, size * flick.width)
            node.rotation.set(flick.leanX * (0.7 + 0.6 * rem(i, 3) * 0.5) + bend[1], 0, flick.leanZ - bend[0])

    deviation = Float64Array(n)
    _draught = Obj(draught=0, leanX=0, leanZ=0, gutter=0, speed=0)
    bend = [0, 0]

    # Mean level of every sector goes to its emitters; meshes follow at once.
    def show(*_):
        for eIdx in range(len(emitters)):
            src = emitters[eIdx]
            state, list_ = src.state, src.list
            sum = 0
            if not burnedOut:
                for q in range(len(list_)):
                    sum += js_at(levels, list_[q])
            state.set(div(sum, len(list_)))
        if flaming:
            for i in range(n):
                flames[i].visible = not burnedOut and levels[i] > 0.001
        else:
            for q in range(len(lit)):
                lit[q].emissiveIntensity = strength[q] * levels[0]

    for k, list__2 in enumerate(sectors):
        mid = [0, 0, 0]
        for i in list__2:
            mid[0] += div(points[i].x, len(list__2))
            mid[1] += div(points[i].y + (0.012 if flaming else 0), len(list__2))
            mid[2] += div(points[i].z, len(list__2))
        # Candle light sinks with the wax, so its anchor rides on a flame tier.
        host = tiers[0].tops if wax else parent
        for j, e in pairs(emit):
            at = e.at if truthy(e.at) else [mid[0], mid[1] - (tiers[0].y if wax else 0), mid[2]]
            anchor = K.anchor(host, f"{text(name)}.light{f".{text(k)}.{text(j)}" if k or j else ""}", at[0], at[1],
                at[2])
            def fn(u=undefined, *_, list__2=list__2):
                for i in list__2:
                    levels[i] = u
                show()
            state = createEmitterState(fn)
            def fn_2(flick=undefined, level=undefined, glow=undefined, *_, list__2=list__2):
                if flaming:
                    moveFlames(list__2, flick)
                for q in range(len(lit)):
                    if glow and flaming and q == 0:
                        paintFlame(material, glow, 0.6 + 0.4 * flick.gain)
                    elif glow:
                        paintGlow(lit[q], glow, (strength[q] if q else 1) * (0.6 + 0.4 * flick.gain if flaming
                            else flick.gain * level), 0.45 if flaming else 0.3)
                    else:
                        lit[q].emissiveIntensity = strength[q] * (1 if flaming else level * flick.gain)
            emitter = tagEmitter(owner, merge(Obj(id=f"{text(owner.name)}{f".{text(k)}.{text(j)}" if k or j else ""}",
                source=source, anchor=anchor, lumens=each * len(list__2) * e.share, count=len(list__2) if nil(count)
                else count, state=state, priority=priority, years=years, kelvin=kelvin),
                Obj(axis=e.axis) if truthy(e.axis) else Obj(), Obj(beam=e.beam) if e.beam else Obj(),
                Obj(shape=e.shape) if e.shape else Obj(), Obj(size=e.size) if truthy(e.size) else Obj(),
                look=merge(look, intensity=look.intensity / parts) if look and j == 0 else None,
                drive=fn_2 if j == 0 else None))
            emitters.append(Obj(emitter=emitter, state=state, list=list__2))

    def setLit(u, *_):
        """Lights sources one after another as `u` runs from 0 (dark) to 1 (all lit)."""
        v = min(1, max(0, u)) * n
        for i in range(n):
            levels[order[i]] = min(1, max(0, v - i))
        show()

    def setLevel(u, *_):
        v = min(2, max(0, u))
        for i in range(n):
            levels[i] = v
        show()

    def setSource(i=undefined, u=undefined, *_):
        if not (i >= 0 and i < n):
            raise RangeError(f"setSource: index {text(i)} is outside 0..{n - 1}")
        levels[i] = min(2, max(0, u))
        show()

    def setBurn(seconds, *_):
        """Candle length after `seconds` of burning; a candle down to its last centimetre goes out."""
        nonlocal burnt, burnedOut
        if not wax:
            raise RangeError("setBurn: this fixture burns no candles")
        if not is_finite(seconds) or seconds < 0:
            raise RangeError("setBurn: seconds must be finite and >= 0")
        burnt = seconds
        left = max(0.01, wax.height - rate * burnt)
        for k in range(len(tiers)):
            t = tiers[k]
            t.body.scale.y = div(left, wax.height)
            t.tops.position.y = t.y + left
        burnedOut = left <= 0.01 + 1e-12
        show()
        return left

    def setTime(t, vx=undefined, vz=undefined, *_):
        """Time for the individual flames, and the air `[x, z]` in m/s, in the fixture's own axes, that
        bends them, stirs them, and near 3 m/s all but blows them out.
        """
        nonlocal now
        if vx is undefined:
            vx = 0
        if vz is undefined:
            vz = 0
        now = t
        if not flaming:
            return
        speed = math.hypot(vx, vz)
        # Same law as every other small flame in moving air; a glass around it keeps most of it off.
        d = flameDraught(None, vx, 0, vz, t, Obj(heatReleaseKw=1.5 if kind == "gas" else 0.08,
            shelter=0.85 if len(panels) else 0), _draught)
        put(bend, 0, -d.leanZ)
        put(bend, 1, d.leanX)
        for k in range(len(emitters)):
            emitters[k].emitter.flicker.gutter = d.gutter
        draught = min(1.6, default(src.flicker.draught, 0) + 2.2 * speed)
        for k in range(len(emitters)):
            emitters[k].emitter.flicker.draught = draught
        for i in range(n):
            seeds[i].draught = draught

    return Obj(materials=lit, count=n, levels=levels, flames=flames, tiers=tiers,
        emitters=[e.emitter for e in emitters], wax=wax, rate=rate, burnable=wax.height - 0.01 if wax else 0,
        setLit=setLit, setLevel=setLevel, setSource=setSource, setBurn=setBurn, setTime=setTime, burnt=lambda *_: burnt)

def tubeStart(t):
    """Start of a fluorescent tube on a glow starter, `t` seconds after the switch: cathodes glow, the
    tube strikes two or three times, then holds. Slower than 3 Hz, so it never strobes on screen.
    """
    if t <= 0:
        return 0
    if t < 0.45:
        return 0.04
    if t < 0.62:
        return 0.55 * math.sin(math.pi * (t - 0.45) / 0.17)
    if t < 1.05:
        return 0.06
    if t < 1.25:
        return 0.75 * math.sin(math.pi * (t - 1.05) / 0.2)
    if t < 1.5:
        return 0.08
    return min(1, 0.82 + 0.18 * (1 - math.exp(-(t - 1.5) / 25)))

def filamentStart(t, tau=0.09):
    """Warm-up of a filament after the switch: a tenth of a second for small lamps."""
    return 0 if t <= 0 else 1 - math.exp(div(-t, tau))
