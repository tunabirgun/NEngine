# SPDX-License-Identifier: MIT
# Translated from src/library/hanging_lights/near_light.js. Do not edit.
"""Light of a many-flamed fixture on the fixture itself.

A ring of candles is pooled into one light in its middle, which is right for the room and wrong
for the stem, the arms and the drops a hand's breadth from it: one point there would burn them
out. Inside the ring the flames surround whatever they light, so the pooled light may rise no
further than it stands at the distance of the flames themselves. Everything beyond the ring,
and every other lamp, falls off as before.
"""
import math
from ...js import Map, Obj, Set, div, fold, get, includes, iround, nil, replace, text, undefined
from ...core import three as T

FALLOFF = "max( pow( lightDistance, decayExponent ), 0.01 )"
caches = Map()

def lightSpread(points):
    """Root mean square distance in metres of light points `[{ x, y, z }]` from their middle."""
    n = len(points) or 1
    mid = [0, 0, 0]
    for p in points:
        mid[0] += p.x / n
        mid[1] += p.y / n
        mid[2] += p.z / n
    return math.sqrt(fold(points, lambda s, p: s + ((p.x - mid[0]) ** 2 + (p.y - mid[1]) ** 2 + (p.z - mid[2]) ** 2)
        / n, 0))

def nearLightGlsl(source):
    """Fragment shader whose lamps stop brightening nearer than `uLightSpread` metres."""
    return replace(source, "#include <lights_pars_begin>",
        f"uniform float uLightSpread;\n{text(replace(T.ShaderChunk.lights_pars_begin, FALLOFF, "max( pow( lightDistance, decayExponent ), max( 0.01, pow( uLightSpread, decayExponent ) ) )"))}")

def limit(material, spread=undefined):
    inherited = material.onBeforeCompile
    key = material.customProgramCacheKey()
    def compile_2(shader=undefined, renderer=undefined, *_):
        undefined if nil(inherited) else inherited(shader, renderer)
        shader.uniforms.uLightSpread = Obj(value=spread)
        shader.fragmentShader = nearLightGlsl(shader.fragmentShader)
    material.onBeforeCompile = compile_2
    material.customProgramCacheKey = lambda *_: f"{text(key)}|nearLight"
    material.userData.nxLightSpread = spread
    return material

def limitNearLight(K, root, points, own=undefined):
    """Limits the near light on every lit mesh under `root`. Materials shared with other objects are
    copied, one copy per atelier and spread; those in `own` belong to the fixture and are changed in
    place, since its flames and shades drive them. Returns the spread, 0 when nothing was needed.
    """
    if own is undefined:
        own = []
    spread = lightSpread(points)
    if spread < 0.04:
        return 0
    rounded = div(iround(spread * 200), 200)
    copies = caches.get(K)
    if not copies:
        caches.set(K, (copies := Map()))
    done = Set()
    def fn(o, *_):
        if not get(o, "isMesh") or not get(o.material, "isMeshStandardMaterial") or o.material.userData.nxLightSpread:
            return
        m = o.material
        if includes(own, m):
            if not done.has(m):
                limit(m, rounded)
            done.add(m)
            return
        id = f"{text(m.uuid)}:{text(rounded)}"
        copy = copies.get(id)
        if not copy:
            copy = m.clone()
            copy.name = m.name
            # Clones do not inherit shader hooks.
            copy.onBeforeCompile = m.onBeforeCompile
            key = m.customProgramCacheKey()
            copy.customProgramCacheKey = lambda *_: key
            copies.set(id, limit(copy, rounded))
        o.material = copy
    root.traverse(fn)
    return rounded

