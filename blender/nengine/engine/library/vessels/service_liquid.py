# SPDX-License-Identifier: MIT
# Translated from src/library/vessels/service_liquid.js. Do not edit.
import math
from ...js import Obj, RangeError, assign, at, div, every, fields, is_finite, merge, nil, text, undefined
from ...characters.tea_liquid import clearTea
from ...characters.sip_plan import drinkProfile
from ...core.math import clamp
from ...kinematics.fluid_dynamics import vesselInnerRadiusAt
from ..common import uid
from .beverages import FLUID_APPEARANCE
from .liquid import createLiquidBody

def createProfileLiquid(K, parent, opts):
    """Give a profiled liquid body the same seek and volume contract as the frustum visual."""
    profile, fluid, material, fill = fields(opts, profile=undefined, fluid="water", material=undefined, fill=0.65)
    src = drinkProfile(profile)
    capacityMl, brim, limit = src.capacityMl, src.brim, src.limit
    name = uid("FluidVisual", opts.name)
    group = K.dynamic(parent, name)
    assign(group.userData, Obj(nxNoBake=True, nxNoCollide=True))
    look = FLUID_APPEARANCE.water if nil(at(FLUID_APPEARANCE, fluid)) else at(FLUID_APPEARANCE, fluid)
    body = createLiquidBody(K, group, profile.inner, Obj(name=text(name) + ".mesh", fluid=fluid, fill=fill,
        material=K.mat(look.color, look.roughness, look.metalness, Obj(transparent=look.transparent,
        opacity=look.opacity, depthWrite=not look.transparent)) if nil(material) else material))
    mesh = body.mesh
    tea = clearTea(mesh, Obj(wall=lambda y, *_: vesselInnerRadiusAt(profile, y), floor=profile.yMin, high=profile.yMax,
        glow=opts.glow, strength=opts.strength)) if not material and fluid == "tea" else None
    normal = K.V()
    state = Obj(capacityMl=capacityMl, fluid=fluid, fill=0)

    def setState(next_=undefined, *_):
        if next_ is undefined:
            next_ = Obj()
        tiltX, tiltZ, time = fields(next_, tiltX=0, tiltZ=0, time=0)
        amount = (state.fill if nil(next_.fill) else next_.fill) if nil(next_.volumeMl) else div(next_.volumeMl,
            capacityMl)
        if not every([amount, tiltX, tiltZ, time], is_finite):
            raise RangeError("Fluid visual state requires finite fill, tiltX, tiltZ and time")
        shown = clamp(amount)
        sx = math.tan(clamp(tiltZ, -limit, limit))
        sz = -math.tan(clamp(tiltX, -limit, limit))
        slope = math.hypot(sx, sz)
        # The action owns the volume ledger. Cap the slope at the first spill,
        # keeping the small render clearance out of the physical capacity.
        angle = min(brim(shown), math.atan(slope)) if shown and slope else 0
        scale = div(math.tan(angle), slope) if slope else 0
        normal.set(-sx * scale, 1, -sz * scale).normalize()
        surface = body.setUp(shown or 0.04, normal.x, normal.y, normal.z, time)
        mesh.visible = shown > 0
        undefined if nil(tea) else tea.setSurface(surface.height, normal)
        return assign(state, Obj(fill=shown, volumeMl=shown * capacityMl, visible=mesh.visible, level=surface.height,
            surfaceTilt=surface.tilt, headDepth=surface.headDepth, tiltX=tiltX, tiltZ=tiltZ, time=time))

    setState(Obj(fill=fill, volumeMl=opts.volumeMl))
    def getState(*_):
        return merge(state)
    assign(group.userData, Obj(mesh=mesh, profile=profile, api=Obj(setState=setState, getState=getState)))
    return assign(group, Obj(mesh=mesh, profile=profile, fluid=fluid, initialVolumeMl=state.volumeMl, setState=setState,
        getState=getState))

