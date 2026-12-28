# SPDX-License-Identifier: MIT
# Translated from src/library/vessels/placing.js. Do not edit.
"""Stability of a filled vessel, and placement on furniture, in niches and on pedestals."""
import math
from ...js import Obj, RangeError, default, fields, fixed, get, includes, is_finite, merge, nil, omit, text, undefined
from ..placement import placePropSafely, resolveSurface
from ..physical import composeBody, liquidPart, tipAngle

DEG = math.pi / 180

# Vessel bodies must resist this lean before an edge is left at its ordinary distance.
STEADY_TIP = 12 * DEG

def vesselStability(vessel, opts=undefined):
    """Overturning of a vessel with liquid at `fill` (default: what it holds now) and any stems:
    `{ angle, mass, com, height, inset, steady }`, angles in radians.
    """
    fill, density = fields(opts, fill=undefined, density=998)
    src = vessel.userData
    info, api = src.info, src.api
    if not get(info, "inner"):
        raise RangeError("vesselStability: vessel must come from createVessel")
    parts = [vessel.userData.nx.physics]
    level = default((undefined if nil(api.liquidState) else api.liquidState().fill) if nil(fill) else fill, 0)
    body = liquidPart(info.inner, level, density).body
    if body:
        parts.append(body)
    if vessel.userData.arrangement:
        parts.append(vessel.userData.arrangement.body)
    all_ = composeBody(parts)
    tip = tipAngle(all_, info.baseHull, 0)
    return Obj(angle=tip.angle, mass=all_.mass, com=all_.com, height=tip.height, inset=tip.inset,
        steady=tip.angle >= STEADY_TIP)

def heightOf(vessel):
    top = vessel.userData.nx.prop.localMaxY
    g = get(vessel.userData.arrangement, "group")
    if g:
        top = max(top, g.userData.nx.prop.localMaxY)
    return top

def placeVesselSafely(vessel, surfaceRef, opts=undefined):
    """Seats a vessel on a tagged surface through `placePropSafely`. A vessel that tips early is set
    further from every edge, by the distance its centre of mass would travel at `STEADY_TIP`. In
    an enclosure (niche, bay, shelf) it must also fit below the head. Throws when it cannot.
    """
    if opts is undefined:
        opts = Obj()
    headroom = opts.headroom
    if headroom is undefined:
        headroom = 0.04
    place = omit(opts, "headroom")
    info = vessel.userData.info
    if get(info, "rest") == "stand" or get(info, "rest") == "lean":
        raise RangeError(f"placeVesselSafely: {text(vessel.name)} stands on the floor in its stand or against a wall, not on furniture")
    steady = vesselStability(vessel)
    if not steady.angle > 3 * DEG:
        raise RangeError(f"placeVesselSafely: {text(vessel.name)} cannot stand by itself (tips at {fixed(steady.angle / DEG, 1)} degrees)")
    src = resolveSurface(surfaceRef, default(opts.surfaceId, None))
    obj, tag = src.obj, src.tag
    bays = [e for e in get(obj.userData.nx, "enclosures") or [] if not nil(e.surfaceIds) and includes(e.surfaceIds,
        tag.id) and is_finite(e.maxY)]
    need = heightOf(vessel) + headroom
    for bay in bays:
        clear = bay.maxY - tag.topY
        if need > clear:
            raise RangeError(f"placeVesselSafely: {text(vessel.name)} needs {fixed(need, 2)} m but {text(bay.id)} is {fixed(clear, 2)} m high")
    extra = 0 if steady.steady else steady.height * math.tan(STEADY_TIP) - steady.inset
    inset = Obj(insetEdge=max(default(opts.insetEdge, 0), 0.085 + extra)) if extra > 0 else Obj()
    return placePropSafely(vessel, surfaceRef, merge(place, inset))

