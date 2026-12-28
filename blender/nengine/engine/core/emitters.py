# SPDX-License-Identifier: MIT
# Translated from src/core/emitters.js. Do not edit.
"""NEngine Emitter Pool: Descriptors to Fixed Light Slots

Turns the emitter descriptors found in a scene (see `emitter_tags.js` for the contract)
into point, spot, and area slots of the existing rig. Slot assignment is static: priority
descending, then id, never camera distance or brightness, so lights cannot trade slots
mid-shot. Evaluation reuses its slot objects and allocates nothing per frame.
"""
import math
from ..js import (Map, Obj, RangeError, Set, at as js_at, default, div, fields, get, is_integer, length, merge, nil,
    put as js_put, set_item, slice_of, sort, take, text, truthy, undefined)
from . import three as T
from .math import clamp
from .lighting_rig import LIGHT_SLOTS, SPOT_SLOTS_MAX
from .area_lights import AREA_SLOTS_MAX
from .flicker import createFlickerState, evalFlicker
from .light_sources import resolveLightSource
from .emitter_tags import collectEmitters, compareEmitters, emitterLevel, emitterNits
from .photometry import coneSolidAngle, emitterSolidAngle, interreflectedLux, lumensToNits
from .light_color import (applyGel, chromaticityToLinear, constrainLightColor, linearLuminance, peakNormalize,
    whiteBalance)
from ..themes.index import hexToLinear

# Share of lamp flux a reflector or shade puts into its beam.
LUMINAIRE_EFFICIENCY = 0.7
AREA_SHAPES = Set(["rect", "disc", "tube"])
TUBE_REFLECTOR_WIDTH = 0.12
GLOW_MIN = 0.75
GLOW_MAX = 2.4

def check(ok, fn=undefined, message=undefined):
    if not ok:
        raise RangeError(f"{text(fn)}: {text(message)}")

def emitterColor(e, opts=undefined):
    """Light colour of an emitter as linear RGB with peak 1, plus filter transmission.
    `constrained` keeps it inside the house envelope.
    """
    white, adaptation, constrained, theme, strength = fields(opts, white=None, adaptation=0.75, constrained=False,
        theme=undefined, strength="restrained")
    src = resolveLightSource(get(e, "source"))
    color = peakNormalize(hexToLinear(get(e, "color")) if isinstance(get(e, "color"), str) else get(e,
        "color")) if truthy(get(e, "color")) else [src.chroma[0], src.chroma[1],
        src.chroma[2]] if src.chroma and nil(get(e, "kelvin")) else chromaticityToLinear(Obj(kelvin=src.kelvin.value
        if nil(get(e, "kelvin")) else get(e, "kelvin"), duv=src.duv if nil(get(e, "duv")) else get(e, "duv")))
    transmission = 1
    if get(e, "gel"):
        g = applyGel(color, get(e, "gel"))
        color = g.color
        transmission = g.transmission
    if white:
        color = peakNormalize(whiteBalance(color, white, adaptation))
    if constrained:
        color = constrainLightColor(color, Obj(theme=theme, strength=strength))
    return Obj(color=color, transmission=transmission)

def emitterCandela(e):
    """Physical peak candela of an emitter at level 1, including beam shaping."""
    if e.beam:
        return div(e.lumens * LUMINAIRE_EFFICIENCY, coneSolidAngle(e.beam.angle))
    return div(e.lumens, emitterSolidAngle(e.shape))

_pos = T.Vector3()
_axis = T.Vector3()
_quat = T.Quaternion()

def lookColor(c):
    return hexToLinear(c) if isinstance(c, str) else [c[0], c[1], c[2]]

def createEmitterPool(root, opts=undefined):
    """Builds a pool over the emitters under `root` (or a ready list).

      mode        'look' uses each descriptor's authored light (emitters without a `look` are
                  listed in `dropped`); 'physical' derives intensity from flux and needs
                  `exposure`
      exposure    from `createExposure`
      white, adaptation   camera balance in kelvin and its strength
      constrained, theme, strength   keep colours inside the budget of a `LIGHT_STRENGTHS` level
      flicker     false freezes light output at its mean
      focus       [x, y, z] or Object3D that free-radiating key sources aim their shadow at
      maxPoints, maxSpots, maxAreas   slot budget; areas need a rig created with `areaLights`
      softShadows   true when the rig was created with `softShadows`, for true penumbra widths
      heroSpill   share of a shadowed free source kept in an unshadowed point (default 0.18)

    Overflow emitters are listed in `dropped`, never silently merged; give them a `group`.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createEmitterPool"
    mode, exposure, white, adaptation, constrained, theme, flicker, focus, maxPoints, shadowSpots, maxSpots, maxAreas, heroSpill, softShadows, strength, loopPeriod = fields(opts,
        mode="look", exposure=None, white=None, adaptation=0.75, constrained=False, theme=undefined, flicker=True,
        focus=None, maxPoints=undefined, shadowSpots=undefined, maxSpots=undefined, maxAreas=0, heroSpill=0.18,
        softShadows=False, strength="restrained", loopPeriod=0)
    if maxPoints is undefined:
        maxPoints = LIGHT_SLOTS.point
    if maxSpots is undefined:
        maxSpots = LIGHT_SLOTS.spot if nil(shadowSpots) else shadowSpots
    check(mode == "look" or mode == "physical", fn, f"mode must be \"look\" or \"physical\" (got \"{text(mode)}\")")
    check(mode == "look" or get(exposure, "scale") > 0, fn, "physical mode needs an exposure from createExposure")
    check(is_integer(maxPoints) and maxPoints >= 0 and maxPoints <= LIGHT_SLOTS.point, fn,
        f"maxPoints must be in [0, {text(LIGHT_SLOTS.point)}]")
    check(is_integer(maxSpots) and maxSpots >= 0 and maxSpots <= SPOT_SLOTS_MAX, fn,
        f"maxSpots must be in [0, {SPOT_SLOTS_MAX}]")
    check(is_integer(maxAreas) and maxAreas >= 0 and maxAreas <= AREA_SLOTS_MAX, fn,
        f"maxAreas must be in [0, {AREA_SLOTS_MAX}]")

    emitters = sort(slice_of(root), compareEmitters) if isinstance(root, list) else collectEmitters(root)
    k = exposure.scale if exposure else 1

    # One record per light: a lone emitter, or every member of a group at its flux centroid.
    records = []
    groups = Map()
    for e in emitters:
        if e.group is not None and groups.has(e.group):
            groups.get(e.group).members.append(e)
            continue
        rec = Obj(members=[e], states=[], colors=[], seen=[], pos=[0, 0, 0], axis=[0, 0, 1], point=None, spot=None,
            area=None, output=0, assigned=False)
        if e.group is not None:
            groups.set(e.group, rec)
        records.append(rec)

    points = []
    spots = []
    areas = []
    assigned = []
    dropped = []
    def makePoint():
        return Obj(color=[0, 0, 0], intensity=0, pos=[0, 2, 0], distance=0, decay=2)
    def makeSpot():
        return Obj(color=[0, 0, 0], intensity=0, pos=[0, 2, 0], target=[0, 0, 0], distance=0, angle=0.6, penumbra=0.6,
            decay=2, shadowRadius=3.2)
    def makeArea():
        return Obj(color=[0, 0, 0], intensity=0, pos=[0, 2, 0], target=[0, 0, 0], width=1, height=1)

    for rec in records:
        lead = rec.members[0]
        for e in rec.members:
            rec.states.append(createFlickerState())
            rec.colors.append(None)
            rec.seen.extend([None, None, None, None])
            e.flicker.flames = max(default(e.flicker.flames, 1), e.count)
        if mode == "look":
            look = get(next((e for e in rec.members if truthy(e.look)), undefined), "look")
            if look and len(points) < maxPoints:
                rec.point = makePoint()
                rec.point.distance = look.distance
                rec.point.decay = look.decay
                points.append(rec.point)
                rec.assigned = True
        else:
            flat = AREA_SHAPES.has(lead.shape) and not lead.beam
            if flat and len(areas) < maxAreas:
                rec.area = makeArea()
                w, h = take(lead.size, 2)
                rec.area.width = w
                rec.area.height = max(h, TUBE_REFLECTOR_WIDTH) if lead.shape == "tube" else h
                areas.append(rec.area)
                rec.assigned = True
            wantsSpot = lead.beam is not None or lead.shadow is not False and not flat and focus is not None or lead.shadow is True
            if wantsSpot and len(spots) < maxSpots:
                rec.spot = makeSpot()
                spots.append(rec.spot)
                rec.assigned = True
            needsPoint = not rec.area and not (lead.beam and rec.spot)
            if needsPoint and len(points) < maxPoints:
                rec.point = makePoint()
                points.append(rec.point)
                rec.assigned = True
        for e in rec.members:
            (assigned if rec.assigned else dropped).append(e.id)

    colorOpts = Obj(white=white, adaptation=adaptation, constrained=constrained, theme=theme, strength=strength)

    # Recomputes a member's colour only when one of its colour inputs changed.
    def syncColor(rec, i):
        e = rec.members[i]
        s = rec.seen
        at = i * 4
        a = default(get(e.look, "color"), None) if mode == "look" else e.color
        if js_at(rec.colors, i) and js_at(s, at) == a and js_at(s, at + 1) == e.kelvin and js_at(s,
                at + 2) == e.duv and js_at(s, at + 3) == e.gel:
            return
        s[at] = a
        s[at + 1] = e.kelvin
        s[at + 2] = e.duv
        s[at + 3] = e.gel
        if mode == "look":
            js_put(rec.colors, i, Obj(color=lookColor(e.look.color), transmission=1) if truthy(e.look) else None)
        else:
            js_put(rec.colors, i, emitterColor(e, colorOpts))

    for rec in records:
        for i in range(length(rec.members)):
            syncColor(rec, i)

    def focusPoint(out):
        if get(focus, "isObject3D"):
            focus.getWorldPosition(_pos)
            out[0] = _pos.x
            out[1] = _pos.y
            out[2] = _pos.z
        else:
            out[0] = focus[0]
            out[1] = focus[1]
            out[2] = focus[2]
        return out

    # What a luminous mesh should show: the light's own colour at its exposed luminance.
    glow = Obj(color=[1, 1, 1], radiance=1)

    def update(t=undefined, callOpts=None, *_):
        """Moves every flame mesh to time `t` and, in physical mode, sets luminous meshes to their
        exposed brightness. Call from a world's `update`.
        """
        lp = callOpts.loopPeriod if get(callOpts, "loopPeriod") > 0 else loopPeriod
        for rec in records:
            for i in range(length(rec.members)):
                e = rec.members[i]
                if not e.drive:
                    continue
                syncColor(rec, i)
                evalFlicker(t, e.flicker, rec.states[i], lp)
                if mode == "physical":
                    c = rec.colors[i].color
                    glow.color[0] = c[0]
                    glow.color[1] = c[1]
                    glow.color[2] = c[2]
                    # A visible source always outshines the set, and never exceeds the shoulder's reach.
                    glow.radiance = clamp(emitterNits(e) * k / max(0.05, linearLuminance(c)), GLOW_MIN, GLOW_MAX)
                e.drive(rec.states[i], emitterLevel(e), glow if mode == "physical" else None)

    bounce = Obj(lumens=0, color=[0, 0, 0])
    extras = merge(Obj(points=points, spots=spots), Obj(areas=areas) if maxAreas > 0 else Obj())
    aim = [0, 0, 0]
    mix = [0, 0, 0]
    tint = [0, 0, 0]

    def put(slot=undefined, rec=undefined, intensity=undefined, *_):
        for q in range(3):
            slot.color[q] = tint[q]
            js_put(slot.pos, q, rec.pos[q])
        slot.intensity = intensity

    def evaluate(t, callOpts=None, *_):
        """Writes light slots for time `t` and returns `{ points, spots, areas? }` for `composeLighting`."""
        lp = callOpts.loopPeriod if get(callOpts, "loopPeriod") > 0 else loopPeriod
        bounce.lumens = 0
        bounce.color[0] = set_item(bounce.color, 1, set_item(bounce.color, 2, 0))
        for rec in records:
            lead = rec.members[0]
            weight = 0
            value = 0
            flux = 0
            js_put(mix, 0, set_item(mix, 1, set_item(mix, 2, 0)))
            js_put(rec.pos, 0, set_item(rec.pos, 1, set_item(rec.pos, 2, 0)))
            for i in range(length(rec.members)):
                e = rec.members[i]
                syncColor(rec, i)
                c = js_at(rec.colors, i)
                if not c:
                    continue
                evalFlicker(t, e.flicker, rec.states[i], lp)
                level = emitterLevel(e) * (rec.states[i].gain if flicker else 1)
                # Position weights ignore state so a dimmed member never drags the light around.
                w = max(1e-6, e.look.intensity if mode == "look" else e.lumens)
                e.anchor.getWorldPosition(_pos)
                rec.pos[0] += _pos.x * w
                rec.pos[1] += _pos.y * w
                rec.pos[2] += _pos.z * w
                weight += w
                amount = e.look.intensity * level if mode == "look" else emitterCandela(e) * level * c.transmission
                y = 1 if mode == "look" else max(1e-6, linearLuminance(c.color))
                mix[0] += c.color[0] / y * amount
                mix[1] += c.color[1] / y * amount
                mix[2] += c.color[2] / y * amount
                value += amount
                lm = e.lumens * level * c.transmission
                flux += lm
                bounce.lumens += lm
                cy = max(1e-6, linearLuminance(c.color))
                for q in range(3):
                    bounce.color[q] += c.color[q] / cy * lm
            if weight > 0:
                rec.pos[0] /= weight
                rec.pos[1] /= weight
                rec.pos[2] /= weight
            rec.output = value
            # Peak-1 colour; intensity keeps the photometric (or authored) total.
            peak = max(mix[0], mix[1], mix[2])
            single = mode == "look" and length(rec.members) == 1 and js_at(rec.colors, 0) is not None
            intensity = value if single else peak * (1 if mode == "look" else k)
            inv = 1 / peak if peak > 0 else 0
            for q in range(3):
                js_put(tint, q, rec.colors[0].color[q] if single else mix[q] * inv)
            if rec.area or lead.beam or rec.spot:
                lead.anchor.getWorldQuaternion(_quat)
                _axis.set(lead.axis[0], lead.axis[1], lead.axis[2]).normalize().applyQuaternion(_quat)
                rec.axis[0] = _axis.x
                rec.axis[1] = _axis.y
                rec.axis[2] = _axis.z
            if rec.area:
                a = rec.area
                # Re-express flux as luminance over the slot's face.
                nits = lumensToNits(flux, a.width * a.height)
                put(a, rec, intensity * nits / value if value > 0 else 0)
                for q in range(3):
                    a.target[q] = a.pos[q] + rec.axis[q]
            if rec.spot:
                s = rec.spot
                if lead.beam:
                    put(s, rec, intensity)
                    s.angle = lead.beam.angle
                    s.penumbra = lead.beam.penumbra
                    for q in range(3):
                        s.target[q] = s.pos[q] + rec.axis[q] * 3
                else:
                    put(s, rec, intensity * (0.35 if rec.area else 1))
                    if truthy(focus):
                        focusPoint(aim)
                    else:
                        for q in range(3):
                            js_put(aim, q, s.pos[q] + rec.axis[q])
                    d = max(0.05, math.hypot(aim[0] - s.pos[0], aim[1] - s.pos[1], aim[2] - s.pos[2]))
                    for q in range(3):
                        s.target[q] = aim[q]
                    s.angle = 1.18
                    s.penumbra = 0.55
                    # Filter radius from emitter size: half the penumbra at a gap equal to the throw.
                    width = max(lead.size[0], lead.size[1] * 0.5) * math.sqrt(lead.count)
                    texel = 2 * d * math.tan(s.angle) / 2048
                    s.shadowRadius = clamp(div(0.25 * width, texel), 1.5, 14 if softShadows else 4)
            if truthy(rec.point):
                put(rec.point, rec, intensity * (heroSpill if rec.spot and not lead.beam else 1))
        return extras

    def setExposure(next_, *_):
        nonlocal k
        check(get(next_, "scale") > 0, fn, "setExposure needs an exposure from createExposure")
        k = next_.scale
    def roomBounce(surfaceArea, reflectance=undefined, *_):
        if reflectance is undefined:
            reflectance = 0.35
        return Obj(lux=interreflectedLux(bounce.lumens, surfaceArea, reflectance), color=peakNormalize(bounce.color))
    return Obj(mode=mode, flicker=bool(flicker), emitters=emitters, assigned=assigned, dropped=dropped, records=records,
        bounce=bounce, update=update, evaluate=evaluate, 
# Changes exposure without reassigning slots.
setExposure=setExposure, 
# Mean room bounce in lux for the current output, `{ lux, color }`.
roomBounce=roomBounce, counts=lambda *_: Obj(point=len(points), spot=len(spots), area=len(areas), dropped=len(dropped)))

