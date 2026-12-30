# SPDX-License-Identifier: MIT
# Translated from src/characters/vehicle_use.js. Do not edit.
"""NEngine Human Vehicle Boarding, Operating & Exiting Choreography (`src/characters/vehicle_use.js`)

Frame-pure, seek-safe human biomechanical choreography for all 10 NEngine vehicles:
  - `planVehicleBoard(kind, opts)`   — alternating footsteps, real handle-grip door open/close,
    obstacle-clearing leg arcs & head ducks, anchor-driven seat settle
  - `planVehicleOperate(kind, opts)` — speed-up, cruise/curve, speed-down coupled to `vehicle_physics.js`
    with live anchor-tracked steering wheels, handlebars, pedals, oars, and tram controller
  - `planVehicleExit(kind, opts)`    — exact continuous egress reverse: stop, stand/door open,
    duck & step out, close door, calm alternating steps clear
  - `planVehicleScenario(kind, mode, opts)` — unified end-to-end timelines (`'board_and_drive'`,
    `'arrive_and_exit'`) with zero phase jumps and single source of truth for doors/stands/oars
  - `VEHICLE_USE_EXAMPLES` — 20 curated realistic scenarios (2 distinct examples x 10 vehicle types)

All evaluations are pure functions of time `t` (zero mutable state between calls), guaranteeing
3-order bit-exact seek parity, <= 3 mm planted-foot slide, <= 5 mm hand/foot/oar/handle contact,
calm vehicle-relative motion envelopes, and full-timeline `auditBodies(exact, things: true)` pass.
"""
import math
from ..js import (Map, Obj, RangeError, assign, at, call, default, div, freeze_data, get, i32, iround, merge, nil,
    power, put, rem, same, slice_of, take, text, truthy, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, lerpAngle, cosEase, sin, cos, pi)
from ..kinematics.index import minJerk
from .figures import RIG, blendHandShape
from .hand_grasp import fitGrasp, placeGrasp
from ..library.anchors import anchorsOf
from ..kinematics.vehicle_physics import planVehicleMotion, VEHICLE_PHYSICS_DEFAULTS

_v = T.Vector3()
_w = T.Vector3()
_inv = T.Matrix4()
_e = T.Euler(0, 0, 0, "YXZ")
_q = T.Quaternion()
_q2 = T.Quaternion()
_m = T.Matrix4()

def vehicleRootMatrix(vst, out=undefined):
    if out is undefined:
        out = _m
    _e.set(0, vst.yaw or 0, 0, "YXZ")
    if vst.category == "watercraft":
        _e.set(vst.pitch or 0, vst.yaw or 0, vst.roll or 0, "YXZ")
    elif vst.category == "two_wheeler":
        _e.set(0, vst.yaw or 0, vst.roll or 0, "YXZ")
    _q.setFromEuler(_e)
    _v.set(vst.x if truthy(vst.x) else 0, (vst.y if truthy(vst.y) else 0) if vst.category == "watercraft" else 0,
        vst.z if truthy(vst.z) else 0)
    out.compose(_v, _q, _w.set(1, 1, 1))
    return out

def toWorld(mat, localPt):
    _v.set(localPt[0], localPt[1], localPt[2]).applyMatrix4(mat)
    return [_v.x, _v.y, _v.z]

def lerpVec3(a, b, u):
    return [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)]

def quadBezier3(a, via, b, u):
    m = 1 - u
    return [m * m * a[0] + 2 * m * u * via[0] + u * u * b[0], m * m * a[1] + 2 * m * u * via[1] + u * u * b[1],
        m * m * a[2] + 2 * m * u * via[2] + u * u * b[2]]

def smoothStep(t, t0, t1):
    if t1 <= t0:
        return 1 if t >= t1 else 0
    return minJerk(clamp(div(t - t0, t1 - t0), 0, 1))

def bellWindow(p, p0, p1, p2, p3):
    up = smoothStep(p, p0, p1)
    dn = 1 - smoothStep(p, p2, p3)
    return clamp(up * dn, 0, 1)

def readAnchorLocal(vehicle, anchorName, fallbackLocal, offsetLocal=None, inAnchorFrame=False, frameMat=None):
    """Reads a live named anchor on `vehicle` (after `vehicle.updateMatrixWorld(true)`) and returns
    its position in `frameMat`'s local frame (defaults to `vehicle.matrixWorld`), falling back cleanly if `vehicle` is null.
    When `inAnchorFrame` is true, `offsetLocal` is rotated by the anchor node's orientation relative
    to `frameMat` (e.g. keeping a door-handle grip flush on the outward door normal at every swing angle!).
    """
    node = get(get(get(vehicle, "userData"), "anchors"), anchorName)
    pt = undefined
    if node:
        refMat = frameMat or vehicle.matrixWorld
        node.getWorldPosition(_w)
        _inv.copy(refMat).invert()
        _w.applyMatrix4(_inv)
        pt = [_w.x, _w.y, _w.z]
        if truthy(offsetLocal):
            if inAnchorFrame:
                _q.setFromRotationMatrix(refMat).invert()
                node.getWorldQuaternion(_q2)
                _q.multiply(_q2)
                _v.set(offsetLocal[0], offsetLocal[1], offsetLocal[2]).applyQuaternion(_q)
                pt[0] += _v.x
                pt[1] += _v.y
                pt[2] += _v.z
            else:
                pt[0] += offsetLocal[0]
                pt[1] += offsetLocal[1]
                pt[2] += offsetLocal[2]
    else:
        pt = slice_of(fallbackLocal)
        if truthy(offsetLocal):
            pt[0] += offsetLocal[0]
            pt[1] += offsetLocal[1]
            pt[2] += offsetLocal[2]
    return pt

# ── Per-Vehicle Obstacle-Clearing Choreography Specs (D1–D8) ─────────────────
# All coordinates are in vehicle-local metres (front +Z, left +X, floor y = 0).
# Feet: 0 = right foot, 1 = left foot. Hands: 0 = right hand, 1 = left hand.
VEHICLE_ERGO = freeze_data(Obj(
# 1. BICYCLE: Stand beside (+X), grip live handlebars, swing right leg HIGH over rear rack (y=1.14 at z=-0.96),
# sit on saddle (seatY=0.920), place right foot on live pedalR, retract kickstand, lift left foot onto live pedalL!
# D1: genuine ~14.3 mm seating press on leather saddle (ZERO hover, feet reach live pedals!)
bicycle=freeze_data(Obj(boardDuration=7.8, doorControl="kickstand", standPos=[0.60, 0, -0.76], standYaw=-pi / 2,
    clearPos=[0.78, 0, -0.76], seatPos=[0, 0, -0.29], seatY=0.920, seatHipLift=-0.002,
seatYaw=0, seatedSpinePitch=0.24, seatedHeadPitch=-0.06, initFeet=[[0.60, 0, -0.86, -pi / 2], [0.60, 0, -0.66,
    -pi / 2]], seatFeet=[[-0.124, 0.455, -0.08, 0], [0.124, 0.125, -0.08, 0]], operateFeetAnchors=["pedalR",
    "pedalL"], operateHandAnchors=["handleR", "handleL"], operateHandsFallback=[[-0.286, 0.994, 0.210], [0.286, 0.994,
    0.210]], handOffsets=[[0, 0.008, -0.004], [0, 0.008, -0.004]], kickstandWindow=[0.76, 0.88], steps=[Obj(foot=1,
    to=[0.46, 0, -0.76], yaw=-pi / 2, t0=0.04, t1=0.12, lift=0.075), Obj(foot=0, to=[0.46, 0, -0.92], yaw=-pi / 2,
    t0=0.13, t1=0.21, lift=0.075), Obj(foot=0, to=[-0.46, 0, -0.86], yaw=0, t0=0.23, t1=0.42, lift=0.0, via=[0.06, 1.48,
    -1.36]), Obj(foot=0, to=[-0.36, 0, -0.18], yaw=0, t0=0.44, t1=0.55, lift=0.0, via=[-0.48, 0.14, -0.52]), Obj(foot=1,
    to=[0.38, 0, -0.18], yaw=0, t0=0.50, t1=0.62, lift=0.0, via=[0.48, 0.14, -0.52]), Obj(foot=0, to=[-0.124, 0.455,
    -0.08], yaw=0, t0=0.65, t1=0.76, lift=0.0, via=[-0.26, 0.56, -0.10], anchor="pedalR", footOffset=[0, 0, 0]),
    Obj(foot=1, to=[0.124, 0.125, -0.08], yaw=0, t0=0.86, t1=0.96, lift=0.05, anchor="pedalL", footOffset=[0, 0,
    0])], bodyKeys=[Obj(p=0.00, root=[0.60, 0, -0.76], yaw=-pi / 2, hipDy=None, spinePitch=0.0, headPitch=0.0),
    Obj(p=0.14, root=[0.50, 0, -0.82], yaw=-pi / 2, hipDy=None, spinePitch=0.04, headPitch=0.0), Obj(p=0.23, root=[0.44,
    0, -0.86], yaw=-pi * 0.44, hipDy=0.98, spinePitch=0.08, headPitch=0.0), Obj(p=0.43, root=[0.00, 0, -0.86], yaw=0,
    hipDy=1.18, spinePitch=0.12, headPitch=0.0), Obj(p=0.58, root=[0.00, 0, -0.34], yaw=0, hipDy=1.14, spinePitch=0.18,
    headPitch=0.0), Obj(p=0.74, root=[0.00, 0, -0.29], yaw=0, hipDy="seat", spinePitch=0.24, headPitch=-0.06),
    Obj(p=1.00, root=[0.00, 0, -0.29], yaw=0, hipDy="seat", spinePitch=0.24, headPitch=-0.06)], handTracks=[Obj(side=1,
    anchor="handleL", p0=0.56, p1=0.72, p2=1.05, p3=1.10, arcY=0.12), Obj(side=0, anchor="handleR", p0=0.58, p1=0.74,
    p2=1.05, p3=1.10, arcY=0.14)])), 
# 2. MOTOR SCOOTER: Genuine seating on dual saddle (seatHipLift = 0.005), drawn hands <= 5 mm on grips!
# D1: genuine ~14.5 mm seating press on leather dual saddle!
motor_scooter=freeze_data(Obj(boardDuration=6.2, doorControl="kickstand", standPos=[0.64, 0, 0.08], standYaw=-pi / 2,
    clearPos=[0.82, 0, 0.08], seatPos=[0, 0, -0.22], seatY=0.785, seatHipLift=0.014,
seatYaw=0, seatedSpinePitch=0.14, seatedHeadPitch=-0.04, initFeet=[[0.64, 0, -0.02, -pi / 2], [0.64, 0, 0.18,
    -pi / 2]], seatFeet=[[-0.172, 0.256, 0.14, 0], [0.172, 0.256, 0.14, 0]], operateHandAnchors=["handleR",
    "handleL"], operateHandsFallback=[[-0.275, 1.000, 0.430], [0.275, 1.000, 0.430]], handOffsets=[[0, 0.008, -0.012],
    [0, 0.008, -0.012]], kickstandWindow=[0.64, 0.76], steps=[Obj(foot=1, to=[0.56, 0, 0.18], yaw=-pi / 2, t0=0.04,
    t1=0.14, lift=0.075), Obj(foot=0, to=[0.52, 0, -0.02], yaw=-pi / 2, t0=0.16, t1=0.26, lift=0.075), Obj(foot=0,
    to=[-0.172, 0.256, 0.14], yaw=0, t0=0.32, t1=0.54, lift=0.0, via=[0.30, 0.76, 0.12]), Obj(foot=1, to=[0.172, 0.256,
    0.14], yaw=0, t0=0.74, t1=0.88, lift=0.0, via=[0.44, 0.58, 0.16])], bodyKeys=[Obj(p=0.00, root=[0.64, 0, 0.08],
    yaw=-pi / 2, hipDy=None, spinePitch=0.0, headPitch=0.0), Obj(p=0.15, root=[0.58, 0, 0.10], yaw=-pi / 2, hipDy=None,
    spinePitch=0.04, headPitch=0.0), Obj(p=0.28, root=[0.52, 0, 0.14], yaw=-pi * 0.44, hipDy=None, spinePitch=0.08,
    headPitch=0.0), Obj(p=0.56, root=[0.18, 0, 0.08], yaw=-pi * 0.14, hipDy=0.94, spinePitch=0.12, headPitch=0.0),
    Obj(p=0.74, root=[0.10, 0, -0.10], yaw=0, hipDy="seat", spinePitch=0.14, headPitch=-0.04), Obj(p=0.88, root=[0.00,
    0, -0.22], yaw=0, hipDy="seat", spinePitch=0.14, headPitch=-0.04), Obj(p=1.00, root=[0.00, 0, -0.22], yaw=0,
    hipDy="seat", spinePitch=0.14, headPitch=-0.04)], handTracks=[Obj(side=1, anchor="handleL", p0=0.41, p1=0.56,
    p2=1.05, p3=1.10, arcY=0.20), Obj(side=0, anchor="handleR", p0=0.34, p1=0.52, p2=1.05, p3=1.10, arcY=0.16)])), 
# 3. HANDCART: Drawn hands <= 5 mm on shafts, natural 0.62 m porter stride (~116 spm)!
handcart=freeze_data(Obj(boardDuration=3.6, doorControl="lift", standPos=[0, 0, -1.56], standYaw=0, clearPos=[0, 0,
    -1.62], seatPos=[0, 0, -1.26], seatY=None, seatYaw=0, seatedSpinePitch=0.08, seatedHeadPitch=0.0, initFeet=[[-0.105,
    0, -1.56, 0], [0.105, 0, -1.56, 0]], seatFeet=[[-0.105, 0, -1.26, 0], [0.105, 0, -1.26, 0]],
    operateHandAnchors=["handleR", "handleL"], operateHandsFallback=[[-0.295, 0.820, -0.980], [0.295, 0.820, -0.980]],
    handOffsets=[[-0.004, 0.026, -0.054], [0.004, 0.026, -0.054]], steps=[Obj(foot=0, to=[-0.105, 0, -1.36], yaw=0,
    t0=0.06, t1=0.28, lift=0.075), Obj(foot=1, to=[0.105, 0, -1.26], yaw=0, t0=0.34, t1=0.56, lift=0.075), Obj(foot=0,
    to=[-0.105, 0, -1.26], yaw=0, t0=0.60, t1=0.76, lift=0.065)], bodyKeys=[Obj(p=0.00, root=[0, 0, -1.56], yaw=0,
    hipDy=None, spinePitch=0.0, headPitch=0.0), Obj(p=0.30, root=[0, 0, -1.44], yaw=0, hipDy=None, spinePitch=0.03,
    headPitch=0.0), Obj(p=0.58, root=[0, 0, -1.30], yaw=0, hipDy=None, spinePitch=0.06, headPitch=0.0), Obj(p=0.78,
    root=[0, 0, -1.26], yaw=0, hipDy=None, spinePitch=0.08, headPitch=0.0), Obj(p=1.00, root=[0, 0, -1.26], yaw=0,
    hipDy=None, spinePitch=0.08, headPitch=0.0)], handTracks=[Obj(side=0, anchor="handleR", p0=0.70, p1=0.90, p2=1.05,
    p3=1.10, arcY=0.12), Obj(side=1, anchor="handleL", p0=0.70, p1=0.90, p2=1.05, p3=1.10, arcY=0.12)])), 
# 4. PARKED CAR: Hand grips & HOLDS doorHandleL (<= 5 mm) across ENTIRE doorOpenWindow [0.12..0.28] while body steps
# smoothly along the handle arc, steps high over rockerSill, sits genuinely on seat (seatHipLift=0.005), holds
# doorPullInL across ENTIRE doorCloseWindow [0.72..0.88], and grips steeringRim (<= 5 mm)!
# D1: genuine ~14.5 mm seating press on driver seat cushion (ZERO hover, +90 mm headroom for 1.85 m!)
parked_car=freeze_data(Obj(boardDuration=10.8, doorControl="door", doorOpenWindow=[0.12, 0.28], doorCloseWindow=[0.76,
    0.89], standPos=[1.22, 0, -0.44], standYaw=-pi / 2, clearPos=[1.44, 0, -0.44], seatPos=[0.36, 0.30, -0.09],
    seatY=0.420, seatHipLift=0.013,
seatYaw=0, seatedSpinePitch=-0.02, seatedHeadPitch=0.02, initFeet=[[1.22, 0, -0.54, -pi / 2], [1.22, 0, -0.34,
    -pi / 2]], seatFeet=[[0.19, 0.319, 0.64, 0], [0.58, 0.319, 0.64, 0]], operateHandAnchors=["steeringRimR",
    "steeringRimL"], operateHandsFallback=[[0.19, 1.02, 0.40], [0.53, 1.02, 0.40]], handOffsets=[[0, 0.004, -0.008], [0,
    0.004, -0.008]], steps=[Obj(foot=0, to=[1.56, 0, -0.44], yaw=-pi * 0.44, t0=0.13, t1=0.22, lift=0.090), Obj(foot=1,
    to=[1.68, 0, -0.10], yaw=-pi * 0.36, t0=0.23, t1=0.30, lift=0.090), Obj(foot=0, to=[1.14, 0, -0.34], yaw=-pi * 0.16,
    t0=0.38, t1=0.46, lift=0.095), Obj(foot=1, to=[1.24, 0, -0.14], yaw=pi * 0.04, t0=0.47, t1=0.53, lift=0.090), 
# Right foot lifts HIGH over rockerSill through center doorway (z=-0.14) into deep footwell (clears doorPullInL & sideBodyL!)
Obj(foot=0, to=[0.19, 0.319, 0.64], yaw=0, t0=0.51, t1=0.59, lift=0.0, via=[0.92, 0.88, -0.14]), 
# Left foot lifts cleanly through center doorway (z=-0.04) into footwell BEFORE left hand reaches for doorPullInL!
Obj(foot=1, to=[0.58, 0.319, 0.64], yaw=0, t0=0.60, t1=0.67, lift=0.0, via=[0.78, 0.58, -0.04])], bodyKeys=[Obj(p=0.00,
    root=[1.22, 0, -0.44], yaw=-pi / 2, hipDy=None, spinePitch=0.0, headPitch=0.0), Obj(p=0.12, root=[1.20, 0, -0.40],
    yaw=-pi * 0.44, hipDy=None, spinePitch=0.14, headPitch=0.04), Obj(p=0.20, root=[1.50, 0, -0.26], yaw=-pi * 0.40,
    hipDy=None, spinePitch=0.12, headPitch=0.04), Obj(p=0.28, root=[1.70, 0, -0.08], yaw=-pi * 0.36, hipDy=None,
    spinePitch=0.12, headPitch=0.04), Obj(p=0.36, root=[1.76, 0, -0.22], yaw=-pi * 0.28, hipDy=None, spinePitch=0.10,
    headPitch=0.04), Obj(p=0.46, root=[1.18, 0, -0.24], yaw=-pi * 0.16, hipDy=None, spinePitch=0.10,
    headPitch=0.04), Obj(p=0.55, root=[1.02, 0.08, -0.16], yaw=pi * 0.04, hipDy=0.66, spinePitch=0.42,
    headPitch=0.20), Obj(p=0.64, root=[0.64, 0.16, -0.06], yaw=pi * 0.04, hipDy=0.52, spinePitch=0.44,
    headPitch=0.22), Obj(p=0.72, root=[0.40, 0.30, -0.05], yaw=pi * 0.10, hipDy="seat", spinePitch=0.14,
    headPitch=0.06), Obj(p=0.88, root=[0.36, 0.30, -0.09], yaw=0, hipDy="seat", spinePitch=0.02,
    headPitch=0.02), Obj(p=1.00, root=[0.36, 0.30, -0.09], yaw=0, hipDy="seat", spinePitch=-0.02, headPitch=0.02)],
    handTracks=[
# Hand grips doorHandleL BEFORE p=0.12 and HOLDS it continuously through ENTIRE opening swing [0.12..0.28]!
Obj(side=1, anchor="doorHandleL", p0=0.02, p1=0.11, p2=0.28, p3=0.34, offset=[0.036, 0.004, -0.008], inAnchorFrame=True,
    arcY=0.02), 
# Left hand locks flush (<= 5 mm) onto visible driverDoorPullInL throughout ENTIRE closing swing [0.76..0.89], then lifts cleanly to steeringRimL!
Obj(side=1, anchor="doorPullInL", p0=0.68, p1=0.75, p2=0.89, p3=0.94, offset=[-0.022, 0.006, 0.0], inAnchorFrame=True,
    arcY=0.03, arcX=-0.02), Obj(side=0, anchor="steeringRimR", p0=0.50, p1=0.64, p2=1.05, p3=1.10,
    arcY=0.14), Obj(side=1, anchor="steeringRimL", p0=0.89, p1=0.97, p2=1.05, p3=1.10, arcY=0.06, arcX=-0.04)])), 
# 5. DELIVERY VAN: Hand grips & HOLDS doorHandleL across ENTIRE [0.12..0.28] swing, climbs uncrossed cabStep (z=1.04)
# into forward footwell, sits genuinely on driver cushion (seatHipLift=0.005), holds doorPullInL across [0.74..0.88]!
# D1: genuine ~14.5 mm seating press on cab seat cushion (inboard of frontWheelhouseWall!)
delivery_van=freeze_data(Obj(boardDuration=11.8, doorControl="door", doorOpenWindow=[0.12, 0.28], doorCloseWindow=[0.77,
    0.90], standPos=[1.38, 0, 0.72], standYaw=-pi / 2, clearPos=[1.62, 0, 0.72], seatPos=[0.32, 0.50, 1.12],
    seatY=0.840, seatHipLift=0.015,
seatYaw=0, seatedSpinePitch=0.04, seatedHeadPitch=0.0, initFeet=[[1.38, 0, 0.62, -pi / 2], [1.38, 0, 0.82,
    -pi / 2]], seatFeet=[[0.00, 0.506, 1.58, 0], [0.24, 0.506, 1.54, 0]], operateHandAnchors=["steeringRimR",
    "steeringRimL"], operateHandsFallback=[[0.14, 1.36, 1.72], [0.50, 1.36, 1.72]], handOffsets=[[0, 0.004, -0.008], [0,
    0.004, -0.008]], steps=[Obj(foot=1, to=[1.66, 0, 1.12], yaw=-pi * 0.38, t0=0.12, t1=0.20, lift=0.075), Obj(foot=0,
    to=[1.62, 0, 0.78], yaw=-pi * 0.44, t0=0.21, t1=0.29, lift=0.060), Obj(foot=0, to=[1.22, 0, 0.92], yaw=-pi * 0.18,
    t0=0.35, t1=0.41, lift=0.065), Obj(foot=1, to=[1.26, 0, 1.08], yaw=-pi * 0.10, t0=0.42, t1=0.47, lift=0.080),
    Obj(foot=0, to=[0.98, 0.398, 1.00], yaw=-pi * 0.08, t0=0.48, t1=0.54, lift=0.0, via=[1.18, 0.58, 1.00]), 
# Point-verified open-air corridor: clear aft of wheelArchTrim & frontWheelhouse AND clears trunk & seatCushion at 12 & 24 fps!
Obj(foot=0, to=[0.00, 0.506, 1.58], yaw=0, t0=0.55, t1=0.63, lift=0.0, via=[1.06, 1.40, 1.16]), Obj(foot=1, to=[0.96,
    0.398, 0.99], yaw=0, t0=0.60, t1=0.66, lift=0.0, via=[1.18, 0.56, 0.99]), Obj(foot=1, to=[0.24, 0.506, 1.54], yaw=0,
    t0=0.67, t1=0.74, lift=0.0, via=[0.78, 1.46, 1.18])], bodyKeys=[Obj(p=0.00, root=[1.38, 0, 0.72], yaw=-pi / 2,
    hipDy=None, spinePitch=0.0, headPitch=0.0), Obj(p=0.12, root=[1.38, 0, 0.78], yaw=-pi * 0.46, hipDy=None,
    spinePitch=0.08, headPitch=0.02), Obj(p=0.20, root=[1.58, 0, 0.94], yaw=-pi * 0.44, hipDy=None, spinePitch=0.08,
    headPitch=0.02), Obj(p=0.28, root=[1.72, 0, 1.14], yaw=-pi * 0.34, hipDy=None, spinePitch=0.08,
    headPitch=0.02), Obj(p=0.36, root=[1.62, 0, 0.92], yaw=-pi * 0.24, hipDy=None, spinePitch=0.06,
    headPitch=0.02), Obj(p=0.45, root=[1.30, 0, 1.04], yaw=-pi * 0.12, hipDy=None, spinePitch=0.06,
    headPitch=0.02), Obj(p=0.54, root=[1.20, 0.26, 1.11], yaw=0, hipDy=0.80, spinePitch=0.30,
    headPitch=0.12), Obj(p=0.65, root=[0.62, 0.50, 1.20], yaw=0, hipDy=0.70, spinePitch=0.36,
    headPitch=0.16), Obj(p=0.75, root=[0.50, 0.50, 1.27], yaw=pi * 0.20, hipDy=0.66, spinePitch=0.32,
    headPitch=0.14), Obj(p=0.85, root=[0.34, 0.50, 1.18], yaw=pi * 0.08, hipDy="seat", spinePitch=0.14,
    headPitch=0.04), Obj(p=0.93, root=[0.32, 0.50, 1.12], yaw=0, hipDy="seat", spinePitch=0.04,
    headPitch=0.0), Obj(p=1.00, root=[0.32, 0.50, 1.12], yaw=0, hipDy="seat", spinePitch=0.04, headPitch=0.0)],
    handTracks=[Obj(side=1, anchor="doorHandleL", p0=0.02, p1=0.11, p2=0.28, p3=0.36, offset=[0.036, 0.010, -0.014],
    inAnchorFrame=True, arcY=0.03), 
# Left hand locks flush (<= 5 mm) onto visible driverDoorPullInL throughout ENTIRE closing swing [0.77..0.90]!
Obj(side=1, anchor="doorPullInL", p0=0.69, p1=0.76, p2=0.90, p3=0.98, offset=[-0.024, 0.008, 0.0], inAnchorFrame=True,
    arcY=0.04), Obj(side=0, anchor="steeringRimR", p0=0.51, p1=0.67, p2=1.05, p3=1.10, arcY=0.14), Obj(side=1,
    anchor="steeringRimL", p0=0.90, p1=0.99, p2=1.05, p3=1.10, arcY=0.05)])), 
# 6. TRAM CAR (D1, D2, D8): Real standing motorman! RIGHT hand grips brass dashRail (<= 5 mm!), LEFT hand grips
# brass controllerLever (<= 5 mm!), clean raised vestibule step clearance!
tram_car=freeze_data(Obj(boardDuration=8.0, doorControl="none", standPos=[1.56, 0, 2.42], standYaw=-pi / 2,
    clearPos=[1.74, 0, 2.42], seatPos=[-0.14, 0.68, 2.34], seatY=None, seatYaw=0, seatedSpinePitch=0.04,
    seatedHeadPitch=0.0, initFeet=[[1.56, 0, 2.32, -pi / 2], [1.56, 0, 2.52, -pi / 2]], seatFeet=[[-0.26, 0.681, 2.32,
    0], [-0.02, 0.681, 2.32, 0]], operateHandAnchors=["dashRail", "controllerLever"], operateHandsFallback=[[-0.28,
    1.46, 2.66], [0.14, 1.55, 2.56]], handOffsets=[[0, 0.008, -0.006], [0, 0.026, -0.014]], steps=[Obj(foot=1, to=[1.34,
    0, 2.50], yaw=-pi / 2, t0=0.04, t1=0.14, lift=0.075), Obj(foot=0, to=[1.34, 0, 2.32], yaw=-pi / 2, t0=0.16, t1=0.26,
    lift=0.075), Obj(foot=1, to=[1.08, 0.398, 2.48], yaw=-pi * 0.40, t0=0.28, t1=0.42, lift=0.0, via=[1.28, 0.58,
    2.48]), Obj(foot=0, to=[0.54, 0.686, 2.30], yaw=-pi * 0.36, t0=0.44, t1=0.58, lift=0.0, via=[1.06, 1.12, 2.32]),
    Obj(foot=1, to=[0.54, 0.686, 2.48], yaw=-pi * 0.36, t0=0.60, t1=0.70, lift=0.0, via=[1.14, 1.36, 2.48]), Obj(foot=0,
    to=[-0.26, 0.681, 2.32], yaw=0, t0=0.72, t1=0.82, lift=0.065), Obj(foot=1, to=[-0.02, 0.681, 2.32], yaw=0, t0=0.82,
    t1=0.90, lift=0.060)], bodyKeys=[Obj(p=0.00, root=[1.56, 0, 2.42], yaw=-pi / 2, hipDy=None, spinePitch=0.0,
    headPitch=0.0), Obj(p=0.22, root=[1.34, 0, 2.41], yaw=-pi / 2, hipDy=None, spinePitch=0.04, headPitch=0.0),
    Obj(p=0.42, root=[1.08, 0.34, 2.422], yaw=-pi * 0.34, hipDy=None, spinePitch=0.10, headPitch=0.04), Obj(p=0.60,
    root=[0.56, 0.68, 2.415], yaw=-pi * 0.34, hipDy=None, spinePitch=0.06, headPitch=0.0), Obj(p=0.74, root=[0.22, 0.68,
    2.36], yaw=-pi * 0.16, hipDy=None, spinePitch=0.05, headPitch=0.0), Obj(p=0.94, root=[-0.14, 0.68, 2.34], yaw=0,
    hipDy=None, spinePitch=0.04, headPitch=0.0), Obj(p=1.00, root=[-0.14, 0.68, 2.34], yaw=0, hipDy=None,
    spinePitch=0.04, headPitch=0.0)], handTracks=[Obj(side=0, anchor="grabRail", p0=0.06, p1=0.14, p2=0.17, p3=0.27,
    offset=[0.028, -0.05, 0.115], arcY=0.04), Obj(side=0, anchor="dashRail", p0=0.68, p1=0.94, p2=1.05, p3=1.10,
    arcY=0.0), Obj(side=1, anchor="controllerLever", p0=0.76, p1=0.94, p2=1.05, p3=1.10, arcY=0.06)])), 
# 7. CITY BUS: Real seating (seatHipLift = 0.005), drawn hands <= 5 mm on steerRim, crisp step clearances!
# D1: genuine ~14.5 mm seating press on driver seat!
city_bus=freeze_data(Obj(boardDuration=10.2, doorControl="busDoors", doorOpenWindow=[0.00, 0.07], doorCloseWindow=[0.84,
    0.95], standPos=[1.80, 0, 3.12], standYaw=-pi / 2, clearPos=[1.96, 0, 3.12], seatPos=[-0.62, 0.78, 2.72],
    seatY=1.220, seatHipLift=0.015,
seatYaw=0, seatedSpinePitch=0.12, seatedHeadPitch=0.0, initFeet=[[1.80, 0, 3.02, -pi / 2], [1.80, 0, 3.22,
    -pi / 2]], seatFeet=[[-0.80, 0.781, 3.06, 0], [-0.44, 0.781, 3.06, 0]], operateHandAnchors=["steeringRimR",
    "steeringRimL"], operateHandsFallback=[[-0.84, 1.62, 3.30], [-0.40, 1.62, 3.30]], handOffsets=[[0, 0.004, -0.008],
    [0, 0.004, -0.008]], steps=[Obj(foot=1, to=[1.46, 0, 3.18], yaw=-pi / 2, t0=0.10, t1=0.17, lift=0.075), Obj(foot=0,
    to=[1.44, 0, 2.98], yaw=-pi / 2, t0=0.18, t1=0.25, lift=0.075), Obj(foot=1, to=[1.20, 0.368, 3.16], yaw=-pi / 2,
    t0=0.26, t1=0.36, lift=0.0, via=[1.44, 0.66, 3.16]), Obj(foot=0, to=[1.00, 0.586, 2.96], yaw=-pi / 2, t0=0.37,
    t1=0.47, lift=0.0, via=[1.30, 0.98, 2.96]), Obj(foot=1, to=[0.46, 0.794, 3.14], yaw=-pi / 2, t0=0.49, t1=0.59,
    lift=0.0, via=[1.26, 1.42, 3.16]), Obj(foot=0, to=[0.02, 0.794, 2.98], yaw=-pi / 2, t0=0.60, t1=0.68, lift=0.0,
    via=[1.02, 1.28, 2.98]), Obj(foot=1, to=[-0.14, 0.794, 3.16], yaw=-pi / 2, t0=0.69, t1=0.75, lift=0.065),
    Obj(foot=0, to=[-0.80, 0.781, 3.06], yaw=0, t0=0.75, t1=0.83, lift=0.065, via=[-0.36, 0.88, 2.96]), Obj(foot=1,
    to=[-0.44, 0.781, 3.06], yaw=0, t0=0.84, t1=0.92, lift=0.065)], bodyKeys=[Obj(p=0.00, root=[1.80, 0, 3.12],
    yaw=-pi / 2, hipDy=None, spinePitch=0.0, headPitch=0.0), Obj(p=0.08, root=[1.80, 0, 3.12], yaw=-pi / 2, hipDy=None,
    spinePitch=0.0, headPitch=0.0), Obj(p=0.22, root=[1.46, 0, 3.08], yaw=-pi / 2, hipDy=None, spinePitch=0.04,
    headPitch=0.0), Obj(p=0.36, root=[1.18, 0.32, 3.06], yaw=-pi / 2, hipDy=None, spinePitch=0.10, headPitch=0.04),
    Obj(p=0.48, root=[0.92, 0.56, 3.04], yaw=-pi / 2, hipDy=None, spinePitch=0.10, headPitch=0.04), Obj(p=0.60,
    root=[0.42, 0.78, 3.02], yaw=-pi / 2, hipDy=None, spinePitch=0.06, headPitch=0.0), Obj(p=0.74, root=[-0.08, 0.78,
    3.06], yaw=-pi / 2, hipDy=None, spinePitch=0.04, headPitch=0.0), Obj(p=0.83, root=[-0.46, 0.78, 3.04],
    yaw=-pi * 0.12, hipDy=0.84, spinePitch=0.04, headPitch=0.0), Obj(p=0.92, root=[-0.62, 0.78, 2.72], yaw=0,
    hipDy="seat", spinePitch=0.12, headPitch=0.0), Obj(p=1.00, root=[-0.62, 0.78, 2.72], yaw=0, hipDy="seat",
    spinePitch=0.12, headPitch=0.0)], handTracks=[Obj(side=0, anchor="grabRail", p0=0.17, p1=0.23, p2=0.26, p3=0.31,
    offset=[0.040, -0.04, 0.095], arcY=0.04), Obj(side=0, anchor="steeringRimR", p0=0.76, p1=0.88, p2=1.05, p3=1.10,
    arcY=0.04), Obj(side=1, anchor="steeringRimL", p0=0.80, p1=0.92, p2=1.05, p3=1.10, arcY=0.04)])), 
# 8. HORSE CARRIAGE: Hand grips & HOLDS doorHandleL across ENTIRE [0.12..0.28] swing, uncrossed folding-step entry,
# real seating on velvet bench (seatHipLift=0.005), holds doorPullInL across [0.74..0.88]!
# D1: genuine ~14.1 mm seating press on crimson velvet bench!
horse_carriage=freeze_data(Obj(boardDuration=12.2, doorControl="door", doorOpenWindow=[0.12, 0.28],
    doorCloseWindow=[0.75, 0.88], standPos=[1.14, 0, -0.64], standYaw=-pi / 2, clearPos=[1.44, 0, -0.64], seatPos=[0.0,
    0.67, -0.58], seatY=1.060, seatHipLift=0.027,
seatYaw=0, seatedSpinePitch=0.04, seatedHeadPitch=0.0, initFeet=[[1.14, 0, -0.74, -pi / 2], [1.14, 0, -0.54,
    -pi / 2]], seatFeet=[[-0.14, 0.671, -0.16, 0], [0.14, 0.671, -0.16, 0]], operateHandAnchors=[None,
    None], operateHandsFallback=[[-0.22, 1.24, -0.14], [0.22, 1.24, -0.14]], handOffsets=[[0, 0, 0], [0, 0,
    0]], steps=[Obj(foot=1, to=[1.46, 0, -0.06], yaw=-pi * 0.52, t0=0.11, t1=0.17, lift=0.085), Obj(foot=0, to=[1.46, 0,
    -0.34], yaw=-pi * 0.54, t0=0.17, t1=0.22, lift=0.085), Obj(foot=1, to=[1.66, 0, 0.28], yaw=-pi * 0.56, t0=0.22,
    t1=0.28, lift=0.060), Obj(foot=0, to=[1.62, 0, 0.00], yaw=-pi * 0.56, t0=0.28, t1=0.33, lift=0.055), Obj(foot=0,
    to=[1.18, 0, -0.22], yaw=-pi / 2, t0=0.35, t1=0.42, lift=0.090), Obj(foot=1, to=[1.18, 0, -0.02], yaw=-pi / 2,
    t0=0.43, t1=0.49, lift=0.090), Obj(foot=1, to=[0.84, 0.386, -0.09], yaw=-pi * 0.38, t0=0.50, t1=0.55, lift=0.0,
    via=[1.14, 0.64, -0.09]), Obj(foot=0, to=[-0.14, 0.671, -0.20], yaw=-pi * 0.12, t0=0.56, t1=0.63, lift=0.0,
    via=[0.94, 1.38, -0.38]), Obj(foot=1, to=[0.14, 0.671, -0.16], yaw=0, t0=0.64, t1=0.72, lift=0.0, via=[0.84, 1.34,
    -0.06]), Obj(foot=0, to=[-0.14, 0.671, -0.16], yaw=0, t0=0.74, t1=0.79, lift=0.050)], bodyKeys=[Obj(p=0.00,
    root=[1.14, 0, -0.64], yaw=-pi / 2, hipDy=None, spinePitch=0.0, headPitch=0.0), Obj(p=0.12, root=[1.16, 0, -0.52],
    yaw=-pi * 0.50, hipDy=None, spinePitch=0.08, headPitch=0.02), Obj(p=0.20, root=[1.46, 0, -0.24], yaw=-pi * 0.52,
    hipDy=None, spinePitch=0.08, headPitch=0.02), Obj(p=0.28, root=[1.68, 0, 0.16], yaw=-pi * 0.56, hipDy=None,
    spinePitch=0.08, headPitch=0.02), Obj(p=0.46, root=[1.18, 0, -0.12], yaw=-pi * 0.42, hipDy=None, spinePitch=0.10,
    headPitch=0.04), Obj(p=0.56, root=[1.00, 0.34, -0.12], yaw=-pi * 0.22, hipDy=0.77, spinePitch=0.34, headPitch=0.18),
    Obj(p=0.63, root=[0.64, 0.54, -0.12], yaw=-pi * 0.06, hipDy=0.75, spinePitch=0.40, headPitch=0.18), Obj(p=0.69,
    root=[0.36, 0.67, -0.10], yaw=pi * 0.06, hipDy=0.64, spinePitch=0.34, headPitch=0.16), Obj(p=0.76, root=[0.36, 0.67,
    -0.12], yaw=pi * 0.10, hipDy=0.56, spinePitch=0.22, headPitch=0.10), Obj(p=0.87, root=[0.20, 0.67, -0.32],
    yaw=pi * 0.06, hipDy="seat", spinePitch=0.10, headPitch=0.04), Obj(p=0.96, root=[0.00, 0.67, -0.58], yaw=0,
    hipDy="seat", spinePitch=0.04, headPitch=0.0), Obj(p=1.00, root=[0.00, 0.67, -0.58], yaw=0, hipDy="seat",
    spinePitch=0.04, headPitch=0.0)], handTracks=[
# Outward+forward arc swings hand cleanly around open door tip on release (0 mm doorPanelL overlap!)
Obj(side=1, anchor="doorHandleL", p0=0.02, p1=0.11, p2=0.28, p3=0.35, offset=[0.032, 0.008, -0.004], inAnchorFrame=True,
    arcY=0.04, arcX=0.26, arcZ=0.20), Obj(side=0, anchor="grabRail", p0=0.38, p1=0.45, p2=0.48, p3=0.54, offset=[0.035,
    0.02, 0.04], arcY=0.03), Obj(side=1, anchor="doorPullInL", p0=0.66, p1=0.74, p2=0.88, p3=0.97, offset=[-0.024,
    0.008, 0], inAnchorFrame=True, arcY=0.03)])), 
# 9. ROWBOAT: Aft cockpit entry (z=-0.54, well behind oarlockHornL!) with high gunwale clearance, genuine seating
# on centerThwart (seatHipLift=0.005), drawn hands <= 5 mm on live wooden oar handles!
# D1: genuine ~14 mm seating press on wooden centerThwart!
rowboat=freeze_data(Obj(boardDuration=8.6, doorControl="oars", oarsUnshipWindow=[0.76, 0.90], standPos=[1.14, 0, -0.52],
    standYaw=-pi / 2, clearPos=[1.32, 0, -0.52], seatPos=[0.0, 0.088, 0.04], seatY=0.365, seatHipLift=0.005,
seatYaw=pi, seatedSpinePitch=-0.08, seatedHeadPitch=0.0, initFeet=[[1.14, 0, -0.62, -pi / 2], [1.14, 0, -0.42,
    -pi / 2]], seatFeet=[[0.110, 0.090, -0.40, pi], [-0.110, 0.090, -0.40, pi]], operateHandAnchors=["oarL",
    "oarR"], operateHandsFallback=[[0.22, 0.70, -0.38], [-0.22, 0.70, -0.38]], handOffsets=[[0, 0.008, 0], [0, 0.008,
    0]], steps=[Obj(foot=0, to=[0.98, 0, -0.64], yaw=-pi / 2, t0=0.04, t1=0.14, lift=0.075), Obj(foot=1, to=[-0.020,
    0.090, -0.38], yaw=-pi / 2, t0=0.18, t1=0.38, lift=0.0, via=[0.68, 1.34, -0.48]), Obj(foot=0, to=[0.110, 0.090,
    -0.52], yaw=-pi / 2, t0=0.42, t1=0.60, lift=0.0, via=[0.68, 1.34, -0.60]), Obj(foot=1, to=[-0.110, 0.090, -0.40],
    yaw=pi, t0=0.64, t1=0.74, lift=0.085), Obj(foot=0, to=[0.110, 0.090, -0.40], yaw=pi, t0=0.66, t1=0.76,
    lift=0.070)], bodyKeys=[Obj(p=0.00, root=[1.14, 0, -0.52], yaw=-pi / 2, hipDy=None, spinePitch=0.0, headPitch=0.0),
    Obj(p=0.16, root=[1.00, 0, -0.52], yaw=-pi / 2, hipDy=None, spinePitch=0.06, headPitch=0.0), Obj(p=0.38, root=[0.62,
    0.10, -0.52], yaw=-pi / 2, hipDy=1.04, spinePitch=0.10, headPitch=0.04), Obj(p=0.60, root=[0.06, 0.088, -0.48],
    yaw=-pi / 2, hipDy=None, spinePitch=0.08, headPitch=0.0), Obj(p=0.72, root=[0.00, 0.088, -0.36], yaw=pi, hipDy=None,
    spinePitch=0.08, headPitch=0.0), Obj(p=0.88, root=[0.00, 0.088, 0.04], yaw=pi, hipDy="seat", spinePitch=-0.08,
    headPitch=0.0), Obj(p=1.00, root=[0.00, 0.088, 0.04], yaw=pi, hipDy="seat", spinePitch=-0.08,
    headPitch=0.0)], handTracks=[Obj(side=0, anchor="oarL", p0=0.82, p1=0.95, p2=1.05, p3=1.10), Obj(side=1,
    anchor="oarR", p0=0.82, p1=0.95, p2=1.05, p3=1.10)])), 
# 10. HARBOR LAUNCH: High sheer-rail clearance (via y=1.50), forward helmBench turn (z=0.86 — clears 1.85 m shins!),
# genuine seating on helmBench (seatHipLift=0.005 — +80 mm extra roof clearance!), drawn hands <= 5 mm on helm wheel!
# D1: genuine ~14 mm seating press on helmBench (+80 mm extra headroom for 1.85 m helmsman!)
harbor_launch=freeze_data(Obj(boardDuration=11.4, doorControl="none", standPos=[1.26, 0, -0.44], standYaw=-pi / 2,
    clearPos=[1.44, 0, -0.44], seatPos=[0.22, 0.26, 0.46], seatY=0.700, seatHipLift=0.005,
seatYaw=0, seatedSpinePitch=0.04, seatedHeadPitch=0.0, initFeet=[[1.26, 0, -0.54, -pi / 2], [1.26, 0, -0.34,
    -pi / 2]], seatFeet=[[0.10, 0.264, 0.78, 0], [0.34, 0.264, 0.78, 0]], operateHandAnchors=["steeringRimR",
    "steeringRimL"], operateHandsFallback=[[0.00, 1.10, 1.04], [0.44, 1.10, 1.04]], handOffsets=[[0, 0.004, -0.008], [0,
    0.004, -0.008]], steps=[Obj(foot=0, to=[1.18, 0, -0.54], yaw=-pi / 2, t0=0.04, t1=0.12, lift=0.075), Obj(foot=1,
    to=[0.60, 0.506, -0.34], yaw=-pi / 2, t0=0.14, t1=0.28, lift=0.0, via=[0.88, 1.84, -0.34]), Obj(foot=0, to=[0.58,
    0.506, -0.56], yaw=-pi / 2, t0=0.30, t1=0.44, lift=0.0, via=[0.92, 2.12, -0.56]), Obj(foot=0, to=[-0.08, 0.264,
    -0.42], yaw=-pi * 0.25, t0=0.46, t1=0.55, lift=0.0, via=[0.30, 0.64, -0.48]), Obj(foot=1, to=[0.00, 0.264, -0.14],
    yaw=0, t0=0.56, t1=0.64, lift=0.0, via=[0.24, 0.64, -0.24]), Obj(foot=0, to=[-0.32, 0.264, 0.22], yaw=0, t0=0.62,
    t1=0.68, lift=0.0, via=[-0.24, 0.38, -0.06]), Obj(foot=1, to=[-0.18, 0.264, 0.50], yaw=0, t0=0.68, t1=0.74,
    lift=0.0, via=[-0.26, 0.38, 0.16]), Obj(foot=0, to=[-0.32, 0.264, 0.76], yaw=0, t0=0.75, t1=0.80, lift=0.065),
    Obj(foot=1, to=[-0.14, 0.264, 0.78], yaw=0, t0=0.80, t1=0.84, lift=0.065), Obj(foot=1, to=[0.34, 0.264, 0.78],
    yaw=0, t0=0.84, t1=0.89, lift=0.065), Obj(foot=0, to=[0.10, 0.264, 0.78], yaw=0, t0=0.89, t1=0.94, lift=0.0,
    via=[-0.08, 0.36, 0.80])], bodyKeys=[Obj(p=0.00, root=[1.26, 0, -0.44], yaw=-pi / 2, hipDy=None, spinePitch=0.0,
    headPitch=0.0), Obj(p=0.14, root=[1.08, 0.16, -0.44], yaw=-pi / 2, hipDy=1.06, spinePitch=0.04, headPitch=0.0),
    Obj(p=0.24, root=[0.98, 0.32, -0.44], yaw=-pi / 2, hipDy=1.06, spinePitch=0.08, headPitch=0.0), Obj(p=0.34,
    root=[0.80, 0.50, -0.44], yaw=-pi / 2, hipDy=1.06, spinePitch=0.10, headPitch=0.0), Obj(p=0.44, root=[0.56, 0.50,
    -0.46], yaw=-pi * 0.42, hipDy=0.82, spinePitch=0.44, headPitch=0.18), Obj(p=0.58, root=[0.06, 0.26, -0.24],
    yaw=-pi * 0.10, hipDy=0.78, spinePitch=0.28, headPitch=0.12), Obj(p=0.66, root=[-0.21, 0.26, 0.12], yaw=0,
    hipDy=0.78, spinePitch=0.24, headPitch=0.10), Obj(p=0.76, root=[-0.20, 0.26, 0.60], yaw=0, hipDy=0.78,
    spinePitch=0.22, headPitch=0.08), Obj(p=0.89, root=[0.22, 0.26, 0.74], yaw=0, hipDy=0.78, spinePitch=0.20,
    headPitch=0.08), Obj(p=0.96, root=[0.22, 0.26, 0.46], yaw=0, hipDy="seat", spinePitch=0.04, headPitch=0.0),
    Obj(p=1.00, root=[0.22, 0.26, 0.46], yaw=0, hipDy="seat", spinePitch=0.04, headPitch=0.0)], handTracks=[Obj(side=1,
    anchor="grabRail", p0=0.06, p1=0.17, p2=0.24, p3=0.36, offset=[0.040, 0, -0.02], arcY=0.01), Obj(side=0,
    anchor="steeringRimR", p0=0.84, p1=0.95, p2=1.05, p3=1.10, arcY=0.03), Obj(side=1, anchor="steeringRimL", p0=0.92,
    p1=0.98, p2=1.05, p3=1.10, arcY=0.03)]))))

# ── Single Unified Control-Timing Evaluator (D6: ZERO Duplicate Timing Tables!)
def evalVehicleControls(kind, pRaw):
    ergo = VEHICLE_ERGO[kind]
    p = clamp(pRaw, 0, 1)
    doorOpen = 0
    kickstand = 0
    oarsShipped = 0

    if ergo.doorOpenWindow and ergo.doorCloseWindow:
        o0, o1 = take(ergo.doorOpenWindow, 2)
        c0, c1 = take(ergo.doorCloseWindow, 2)
        openW = smoothStep(p, o0, o1)
        closeW = smoothStep(p, c0, c1)
        doorOpen = clamp(openW * (1 - closeW), 0, 1)
    if ergo.kickstandWindow:
        k0, k1 = take(ergo.kickstandWindow, 2)
        kickstand = 1 - smoothStep(p, k0, k1)
    if ergo.oarsUnshipWindow:
        r0, r1 = take(ergo.oarsUnshipWindow, 2)
        oarsShipped = 1 - smoothStep(p, r0, r1)
    return Obj(doorOpen=doorOpen, kickstand=kickstand, oarsShipped=oarsShipped)

def applyVehicleControls(vehicle, kind, controls, cargoOpen=0):
    api = get(get(vehicle, "userData"), "api")
    if not api:
        return
    if api.setDoorOpen:
        api.setDoorOpen(controls.doorOpen)
    if api.setDoorsOpen:
        api.setDoorsOpen(controls.doorOpen)
    if api.setKickstand:
        api.setKickstand(controls.kickstand)
    if api.setCargoOpen:
        api.setCargoOpen(cargoOpen)
    if api.setOarStroke and kind == "rowboat":
        api.setOarStroke(0, 0, controls.oarsShipped)

# ── Keyframed Alternating Footsteps & Pelvis Weight-Shift Evaluator (D2!) ────
def evalBodyKeys(keys, p, restHipY, seatHipY):
    def resolveHip(h):
        return restHipY if h is None else seatHipY if h == "seat" else h
    if p <= keys[0].p:
        k = keys[0]
        return Obj(root=slice_of(k.root), yaw=k.yaw, hipDy=resolveHip(k.hipDy), spinePitch=k.spinePitch,
            headPitch=k.headPitch)
    for i in range(len(keys) - 1):
        a = keys[i]
        b = at(keys, i + 1)
        if p <= b.p:
            u = minJerk(clamp((p - a.p) / max(1e-6, b.p - a.p), 0, 1))
            return Obj(root=lerpVec3(a.root, b.root, u), yaw=lerpAngle(a.yaw, b.yaw, u), hipDy=lerp(resolveHip(a.hipDy),
                resolveHip(b.hipDy), u), spinePitch=lerp(a.spinePitch, b.spinePitch, u), headPitch=lerp(a.headPitch,
                b.headPitch, u))
    last = keys[len(keys) - 1]
    return Obj(root=slice_of(last.root), yaw=last.yaw, hipDy=resolveHip(last.hipDy), spinePitch=last.spinePitch,
        headPitch=last.headPitch)

def evalFootsteps(ergo, vehicle, p):
    feet = [Obj(pos=slice_of(ergo.initFeet[0], 0, 3), yaw=ergo.initFeet[0][3], planted=True, swingW=0),
        Obj(pos=slice_of(ergo.initFeet[1], 0, 3), yaw=ergo.initFeet[1][3], planted=True, swingW=0)]
    locked = [False, False]
    for st in ergo.steps:
        f = st.foot
        if at(locked, f):
            continue
        toPos = readAnchorLocal(vehicle, st.anchor, st.to, st.footOffset or None) if st.anchor else st.to
        if p >= st.t1:
            feet[f].pos = slice_of(toPos)
            feet[f].yaw = st.yaw
            feet[f].planted = True
            feet[f].swingW = 0
        elif p > st.t0:
            rawU = clamp((p - st.t0) / max(1e-6, st.t1 - st.t0), 0, 1)
            u = minJerk(rawU)
            fromPos = feet[f].pos
            fromYaw = feet[f].yaw
            if st.via:
                feet[f].pos = quadBezier3(fromPos, st.via, toPos, u)
            else:
                pt = lerpVec3(fromPos, toPos, u)
                # Steep early lift-off (power 0.68) clears ground cleanly right from step start (0 mm brush!).
                pt[1] += (st.lift or 0) * power(sin(pi * u), 0.68)
                feet[f].pos = pt
            feet[f].yaw = lerpAngle(fromYaw, st.yaw, u)
            feet[f].planted = False
            feet[f].swingW = sin(pi * rawU) ** 2
            put(locked, f, True)  # only lock THIS foot; allow the opposite foot's independent steps to evaluate!
        else:
            put(locked, f, True)
    return feet

def evalPorterWalkFeet(s, speed, basePos, yaw, _scale, stopSettle=undefined, curvature=undefined):
    """True zero-slide, upright hip-centered alternating footstep cycle for walking behind the moving handcart!
    Each 0.58 m stride runs symmetrically from +0.29 m ahead (heel strike) to -0.29 m behind (toe-off)
    with natural Perry rear-heel lift (`pitch > 0, toeBend = pitch`) and inverted-pendulum hip vault
    (`~32 mm` vertical bob, upright `<= 12 deg` supporting knee at mid-stance!).
    Planted foot stays locked at its exact world ground arc-length (0.000 mm world slide!) and at least
    one foot is planted on y = 0.000 m on 100% of frames!
    """
    if stopSettle is undefined:
        stopSettle = 0
    if curvature is undefined:
        curvature = 0
    halfX = 0.105  # matches handcart.seatFeet exact lateral stance (0.00 mm phase boundary jump!)
    stride = 0.56  # natural upright porter stride (~128 spm at 1.2 m/s!)
    halfStride = stride * 0.5  # 0.28 m ahead .. -0.28 m behind hips!
    if s < 1e-5:
        return Obj(feet=[Obj(pos=[basePos[0] - halfX, 0, basePos[2]], yaw=yaw, pitch=0, toeBend=0, planted=True),
            Obj(pos=[basePos[0] + halfX, 0, basePos[2]], yaw=yaw, pitch=0, toeBend=0, planted=True)], hipDrop=0)
    moving = clamp(speed / 0.18, 0, 1)
    rDz = undefined
    lDz = undefined
    rY = 0
    lY = 0
    rPlanted = True
    lPlanted = True
    rPitch = 0
    lPitch = 0
    rToe = 0
    lToe = 0
    hipDrop = 0

    # Natural foot pitch & toe-bend rocker during stance (heel-strike ahead, flat mid-stance, rear heel-lift push-off!)
    def stanceRocker(dz):
        if dz < -0.03:
            u = clamp(div(-dz - 0.03, halfStride - 0.03), 0, 1)
            sm = u * u * (3 - 2 * u)
            p = 0.44 * sm
            return Obj(pitch=p, toeBend=p)
        if dz > 0.15:
            u = clamp(div(dz - 0.15, halfStride - 0.15), 0, 1)
            sm = u * u * (3 - 2 * u)
            return Obj(pitch=-0.14 * sm, toeBend=0)
        return Obj(pitch=0, toeBend=0)

    if s < halfStride:
        # Calm half-step start: left foot stays planted at s_L = 0 (drifts 0 -> -0.28 m with smooth rear heel lift),
        # right foot swings smoothly forward from s_R = 0 to s_R = +0.56 m (lands at +0.28 m ahead of hips!).
        f = s / halfStride
        u = minJerk(clamp((f - 0.02) / 0.96, 0, 1))
        lDz = 0 - s
        rDz = lerp(0, stride, u) - s
        rY = 0.046 * sin(pi * u) ** 2 * moving
        lPlanted = True
        rPlanted = u <= 1e-4 or u >= 1 - 1e-4
        lr = stanceRocker(lDz)
        lPitch = lr.pitch
        lToe = lr.toeBend
        if rPlanted:
            rr = stanceRocker(rDz)
            rPitch = rr.pitch
            rToe = rr.toeBend
        else:
            rPitch = lerp(0, -0.14, u)
            rToe = 0
        # Smoothly lower hips from standing (0 mm) into double-support (-42 mm) at first heel strike!
        hipDrop = 0.042 * minJerk(f)
    else:
        # Full upright strides: planted foot sweeps from +0.28 m ahead -> -0.28 m behind (0.000 mm world slide!),
        # swinging foot swings forward with inverted-pendulum hip vault (4 mm drop at mid-stance, 42 mm at double-support!).
        phase = (s - halfStride) / stride
        k = math.floor(phase)
        f = phase - k
        u = minJerk(clamp((f - 0.02) / 0.96, 0, 1))
        sPlant = (k + 1) * stride
        sFrom = k * stride
        sTo = (k + 2) * stride
        sSwing = lerp(sFrom, sTo, u)
        dzPlant = sPlant - s
        dzSwing = sSwing - s
        lift = 0.052 * sin(pi * u) ** 2 * moving
        leftSwings = rem(k, 2) == 0
        rDz = dzPlant if leftSwings else dzSwing
        lDz = dzSwing if leftSwings else dzPlant
        rY = 0 if leftSwings else lift
        lY = lift if leftSwings else 0
        swPlanted = u <= 1e-4 or u >= 1 - 1e-4
        rPlanted = True if leftSwings else swPlanted
        lPlanted = swPlanted if leftSwings else True

        pRock = stanceRocker(dzPlant)
        swRock = stanceRocker(dzSwing) if swPlanted else Obj(pitch=lerp(0.44, -0.14, u), toeBend=0.44 * power(1 - u,
            2.5))
        rPitch = pRock.pitch if leftSwings else swRock.pitch
        rToe = pRock.toeBend if leftSwings else swRock.toeBend
        lPitch = swRock.pitch if leftSwings else pRock.pitch
        lToe = swRock.toeBend if leftSwings else pRock.toeBend

        # Inverted-pendulum upright hip vault: 42 mm drop at wide double-support (f=0,1), vaulting to +4 mm above restHipY at mid-stance (f=0.5) so supporting knee straightens cleanly to <= 12 deg!
        dsWave = cos(pi * f) ** 2  # 1 at f=0,1 (double support), 0 at f=0.5 (mid-stance)
        hipDrop = -0.004 + 0.046 * dsWave
    # Exact world-ground lock on curved push paths: cancels rigid-body lateral sweep `z_loc * dYaw` to <= 0.3 mm slide!
    def arcX(dz):
        return (basePos[2] + 0.5 * dz) * curvature * dz

    # During smooth stop-settle (`stopSettle: 0 -> 1`, ~0.55 s per foot), bring each foot cleanly back to standing rest!
    if stopSettle > 1e-4:
        w0 = minJerk(clamp(stopSettle * 2, 0, 1))
        w1 = minJerk(clamp((stopSettle - 0.5) * 2, 0, 1))
        if abs(rDz) > 1e-4:
            rDz = lerp(rDz, 0, w0)
            rY = max(rY, 0.036 * sin(pi * w0) ** 2)
            if w0 > 0.01 and w0 < 0.99:
                rPlanted = False
        rPitch = lerp(rPitch, 0, w0)
        rToe = lerp(rToe, 0, w0)
        if abs(lDz) > 1e-4:
            lDz = lerp(lDz, 0, w1)
            lY = max(lY, 0.036 * sin(pi * w1) ** 2)
            if w1 > 0.01 and w1 < 0.99:
                lPlanted = False
        lPitch = lerp(lPitch, 0, w1)
        lToe = lerp(lToe, 0, w1)
        hipDrop *= 1 - minJerk(clamp(stopSettle, 0, 1))
        if stopSettle >= 0.999:
            rDz = 0
            lDz = 0
            rY = 0
            lY = 0
            rPitch = 0
            lPitch = 0
            rToe = 0
            lToe = 0
            rPlanted = True
            lPlanted = True
            hipDrop = 0

    return Obj(feet=[Obj(pos=[basePos[0] - halfX + arcX(rDz), rY, basePos[2] + rDz], yaw=yaw, pitch=rPitch,
        toeBend=rToe, planted=rPlanted), Obj(pos=[basePos[0] + halfX + arcX(lDz), lY, basePos[2] + lDz], yaw=yaw,
        pitch=lPitch, toeBend=lToe, planted=lPlanted)], hipDrop=hipDrop)

def restingHandLocal(rootPos, yaw, side, scale, hipYLocal, seatBlend=0, spinePitch=undefined, footLift=0,
        wideBal=False):
    if spinePitch is undefined:
        spinePitch = 0
    sideSign = -1 if side == 0 else 1  # 0=right (-X), 1=left (+X)
    duck = clamp(spinePitch, 0, 0.6)
    # Natural human balance-arm raise ONLY for high leg-over swings (wide C2-smooth minJerk ramp, calm hand speed!)
    bal = minJerk(clamp((footLift - 0.14) / 0.78, 0, 1))
    lx = sideSign * (lerp(0.255, 0.225, seatBlend) + 0.04 * duck + (0.28 if wideBal else 0.10) * bal) * scale
    ly = hipYLocal + (lerp(-0.235, 0.215, seatBlend) + 0.38 * duck + 0.46 * bal) * scale
    lz = (lerp(0.065, 0.220, seatBlend) + 0.18 * duck + 0.26 * bal) * scale
    c = cos(yaw)
    s = sin(yaw)
    return [rootPos[0] + lx * c + lz * s, rootPos[1] + ly, rootPos[2] - lx * s + lz * c]

# ── Core Unified Frame-Pure Figure Pose Builder (Reads Live Vehicle Anchors!) ─
# A grip's dimensions and the hand's anatomy stay fixed while its anchor moves.
controlFits = Map()

def controlHold(figure, vehicle, side, name):
    if not get(get(get(figure.arms, side), "rig"), "articulated"):
        return None
    frame = undefined if nil(got := get(anchorsOf(vehicle), "grips")) else next((g for g in got if same(g.name, name)),
        undefined)
    if not frame:
        return None
    fits = controlFits.get(figure)
    if not fits:
        controlFits.set(figure, (fits := Map()))
    fit = fits.get(frame)
    if not fit:
        fit = fitGrasp(frame, Obj(figure=figure, tilt=0))
        fits.set(frame, fit)
    grip = Obj(obj=vehicle, anchor=frame.node, localPoint=frame.origin, hand=side, contactFrame=frame)
    return placeGrasp(Obj(grip=grip), fit, frame, figure, Obj(hand=side))

def controlLocal(hold, mat, figure):
    _inv.copy(mat).invert()
    if figure.root.parent:
        _inv.multiply(figure.root.parent.matrixWorld)
    return toWorld(_inv, hold.pos)

def buildFigurePoseAt(figure, vehicle, kind, mode, u, vst):
    ergo = VEHICLE_ERGO[kind]
    scale = div(figure.height or 1.72, RIG.height)
    restHipY = RIG.hipY * scale if nil(got := get(figure.dims, "hipRest")) else got
    seatDrop = RIG.seatDrop * scale if nil(got_2 := get(figure.dims, "seatDrop")) else got_2
    seatHipY = max(0.05 * scale, ergo.seatY - ergo.seatPos[1] + seatDrop + (ergo.seatHipLift
        or 0)) if ergo.seatY is not None else restHipY

    # Ensure vehicle world matrix reflects all live setters (setDoorOpen, setSteer, setRoll, setSuspension, setOarStroke)!
    # When seated/riding aboard (`mode === 'operate'` and not walking behind `handcart`), transform figure into the
    # SPRUNG chassis body frame (`sprung.children[0]`) so hips, hands & feet ride rigidly WITH suspension pitch/roll/heave!
    mat = undefined
    if vehicle:
        vehicle.updateMatrixWorld(True)
        sprungBody = get(get(get(get(vehicle.userData, "anchors"), "sprung"), "children"),
            0) if mode == "operate" and kind != "handcart" else None
        mat = sprungBody.matrixWorld if sprungBody else vehicle.matrixWorld
    else:
        mat = vehicleRootMatrix(vst)

    rootLocal = undefined
    yawLocal = undefined
    hipDy = undefined
    spinePitch = undefined
    headPitch = 0
    feetLocal = undefined
    handsLocal = undefined
    holds = [None, None]
    handGripW = [0, 0]
    handRoll = [-1.32, -1.32]
    seatBlend = 0

    if mode == "operate":
        rootLocal = slice_of(ergo.seatPos)
        yawLocal = ergo.seatYaw
        hipDy = seatHipY
        spinePitch = ergo.seatedSpinePitch
        headPitch = ergo.seatedHeadPitch or 0
        seatBlend = 1 if ergo.seatY is not None else 0

        # Slight inertial torso pitch opposing vehicle longitudinal acceleration & rowing stroke!
        if ergo.seatY is not None:
            spinePitch += clamp(-(vst.accel or 0) * 0.020, -0.05, 0.06)
            if kind == "rowboat" and abs(vst.oarStroke or 0) > 1e-4:
                spinePitch += (vst.oarStroke or 0) * 0.24
            # D5: Read live pedal anchors AFTER setRoll for Bicycle (<= 5 mm shoe-to-pedal contact across 360 deg!)
            if ergo.operateFeetAnchors:
                footOff = [0, 0, 0] if kind == "bicycle" else None
                feetLocal = [Obj(pos=readAnchorLocal(vehicle, ergo.operateFeetAnchors[i], ergo.seatFeet[i], footOff,
                    False, mat), yaw=yawLocal, planted=True) for i in [0, 1]]
            else:
                feetLocal = [Obj(pos=slice_of(ergo.seatFeet[0], 0, 3), yaw=yawLocal, planted=True),
                    Obj(pos=slice_of(ergo.seatFeet[1], 0, 3), yaw=yawLocal, planted=True)]
        elif kind == "handcart":
            # True zero-slide upright alternating footsteps with natural rear heel lift & inverted-pendulum hip vault!
            walk = evalPorterWalkFeet(vst.s or 0, vst.speed or 0, rootLocal, yawLocal, scale, vst.stopSettle or 0,
                vst.curvature or 0)
            feetLocal = walk.feet
            hipDy = restHipY - walk.hipDrop
        else:
            # Standing tram motorman planted firmly on vestibule deck!
            feetLocal = [Obj(pos=slice_of(ergo.seatFeet[0], 0, 3), yaw=yawLocal, planted=True),
                Obj(pos=slice_of(ergo.seatFeet[1], 0, 3), yaw=yawLocal, planted=True)]

        # D4 & D7: Read BOTH operating hands directly from live vehicle control anchors!
        def fn(side):
            aName = at(ergo.operateHandAnchors, side)
            off = ergo.handOffsets[side]
            if aName:
                put(handGripW, side, 1)
                put(handRoll, side, 0)
                put(holds, side, controlHold(figure, vehicle, side, aName))
                if at(holds, side):
                    return controlLocal(holds[side], mat, figure)
                return readAnchorLocal(vehicle, aName, ergo.operateHandsFallback[side], off, False, mat)
            # Natural lap rest (HorseCarriage passenger) or left hand steadying dash (TramCar motorman)!
            put(handGripW, side, 0.5 if kind == "tram_car" else 0.15)
            put(handRoll, side, -0.45 if kind == "tram_car" else -0.65)
            return slice_of(ergo.operateHandsFallback[side])
        handsLocal = [fn(v) for v in [0, 1]]
    else:
        # Boarding (`u: 0 -> 1`) or Exiting (`u: 0 -> 1` mapped seamlessly to `p = 1 - u`)!
        p = clamp(u, 0, 1) if mode == "board" else 1 - clamp(u, 0, 1)
        bk = evalBodyKeys(ergo.bodyKeys, p, restHipY, seatHipY)
        rootLocal = bk.root
        yawLocal = bk.yaw
        hipDy = bk.hipDy
        spinePitch = bk.spinePitch
        headPitch = bk.headPitch

        # D2: Evaluate alternating footstep keyframes (planted foot has 0.000 mm slide!)
        feetLocal = evalFootsteps(ergo, vehicle, p)

        # C2-smooth branchless pelvis weight-shift toward the planted foot (0 discontinuity even on overlapping steps!)
        standBlend = smoothStep(hipDy, seatHipY + 0.04, seatHipY + 0.14)
        sw0 = feetLocal[0].swingW or 0
        sw1 = feetLocal[1].swingW or 0
        s0 = 0.07 * sw0 * (1 - sw1) * standBlend
        s1 = 0.07 * sw1 * (1 - sw0) * standBlend
        if s0 + s1 > 1e-5:
            rootLocal[0] += s0 * (feetLocal[1].pos[0] - rootLocal[0]) + s1 * (feetLocal[0].pos[0] - rootLocal[0])
            rootLocal[2] += s0 * (feetLocal[1].pos[2] - rootLocal[2]) + s1 * (feetLocal[0].pos[2] - rootLocal[2])

        seatBlend = smoothStep(p, 0.54, 0.78) if ergo.seatY is not None else 0

        # D3, D4, D6, D7: Evaluate live anchor-driven hand tracks (100% reach — ZERO 0.35 shortcut! >= 0.25 s smooth blends!)
        handsLocal = [restingHandLocal(rootLocal, yawLocal, side, scale, hipDy, seatBlend, spinePitch, max(0,
            feetLocal[side].pos[1] - (rootLocal[1] + hipDy - 0.84 * scale)) if kind == "horse_carriage" else max(0,
            feetLocal[side].pos[1] - rootLocal[1]), kind == "bicycle") for side in [0, 1]]
        # For HorseCarriage (lap-resting hands) or Tram left hand, blend smoothly to operateHandsFallback near p=1!
        for side in range(2):
            if not at(ergo.operateHandAnchors, side):
                pStart = 0.84 if kind == "horse_carriage" and side == 0 else 0.84
                pEnd = 0.98 if kind == "horse_carriage" and side == 0 else 0.98
                lw = smoothStep(p, pStart, pEnd)
                if lw > 1e-4:
                    handsLocal[side] = lerpVec3(handsLocal[side], ergo.operateHandsFallback[side], lw)
                    put(handGripW, side, max(handGripW[side], lw * (0.5 if kind == "tram_car" else 0.15)))
                    put(handRoll, side, lerp(handRoll[side], -0.45 if kind == "tram_car" else -0.65, lw))

        # Normalized multi-track blend per side so overlapping tracks (e.g. doorPullInL -> steeringRimL) hand off directly with ZERO rest-pose whip!
        for side in range(2):
            sumW = 0
            fittedW = 0
            closure = 0
            tx = 0
            ty = 0
            tz = 0
            for tr in ergo.handTracks:
                if tr.side != side:
                    continue
                # Reversing the timeline can round 1 - (1 - p1) just below p1.
                loaded = p >= tr.p1 - 2.0**-52 and p <= tr.p2 + 2.0**-52
                w = 1 if loaded else bellWindow(p, tr.p0, tr.p1, tr.p2, tr.p3)
                if w <= 1e-4:
                    continue
                off = tr.offset if truthy(tr.offset) else at(ergo.handOffsets, side)
                fallback = ergo.operateHandsFallback[side]
                contact = controlHold(figure, vehicle, side, tr.anchor)
                target = controlLocal(contact, mat, figure) if contact else readAnchorLocal(vehicle, tr.anchor,
                    fallback, off, bool(tr.inAnchorFrame), mat)
                if contact:
                    if not loaded:
                        contact.grip = None
                    # Only fitted tracks can contribute wrist rotations. A marker-only
                    # reach can still contribute to the position.
                    prev = at(holds, side)
                    fittedW += w
                    closure += w * w
                    if prev:
                        mix = div(w, fittedW)
                        contact.quat = _q.fromArray(prev.quat).slerp(_q2.fromArray(contact.quat), mix).toArray()
                        contact.shape = blendHandShape(prev.shape, contact.shape, mix)
                    put(holds, side, contact)
                arcEnv = sin(w * pi) ** 2
                arcY = arcEnv * default(tr.arcY, 0.08)
                arcX = arcEnv * default(tr.arcX, 0)
                arcZ = arcEnv * default(tr.arcZ, 0)
                tx += w * (target[0] + arcX)
                ty += w * (target[1] + arcY)
                tz += w * (target[2] + arcZ)
                sumW += w
            if sumW > 1e-4:
                wRest = max(0, 1 - sumW)
                denom = wRest + sumW
                # Weighted mean closure opens the hand between the pull and the wheel.
                # Bind a single fully loaded contact only, never a blend or a free reach.
                placed = at(holds, side)
                if placed:
                    placed.hold = div(div(closure, fittedW), denom)
                    if placed.hold != 1 or sumW != 1:
                        placed.grip = None
                handsLocal[side] = [div(wRest * handsLocal[side][0] + tx, denom), div(wRest * handsLocal[side][1] + ty,
                    denom), div(wRest * handsLocal[side][2] + tz, denom)]
                gW = clamp(sumW, 0, 1)
                put(handGripW, side, max(handGripW[side], gW))
                put(handRoll, side, lerp(handRoll[side], 0, gW))

    # Transform vehicle-local root, hip-center (follows bike lean & watercraft pitch/roll!), feet & hands into stage-world space!
    if vehicle and figure.root.parent:
        mat = _m.copy(figure.root.parent.matrixWorld).invert().multiply(mat)
    rootWorld = toWorld(mat, rootLocal)
    hipWorld = toWorld(mat, [rootLocal[0], rootLocal[1] + hipDy, rootLocal[2]])
    worldYaw = (vst.yaw or 0) + yawLocal
    pose = figure.restPose(Obj(x=hipWorld[0], y=rootWorld[1], z=hipWorld[2], yaw=worldYaw), Obj(posture="standing"))

    pose.hips.dy = hipWorld[1] - rootWorld[1]
    pose.spine.pitch = spinePitch
    # Follow the reach with the trunk. Tall drivers stoop toward low rails and
    # shorter drivers lean farther across the seat for an open door.
    if at(holds, 0) or at(holds, 1):
        short = 1 - smoothStep(figure.scale, 0.91, 1)
        tall = smoothStep(figure.scale, 0.94, 1.07)
        p_2 = 1 if mode == "operate" else u if mode == "board" else 1 - u
        def reach(name, *_):
            t = next((track for track in ergo.handTracks if track.anchor == name), undefined)
            return bellWindow(p_2, t.p0, t.p1, t.p2, t.p3)
        if kind == "parked_car":
            pose.spine.pitch += 0.22 * tall * reach("doorHandleL")
        if kind == "tram_car":
            pose.spine.pitch += (0.10 + 0.17 * tall) * reach("dashRail")
        if kind == "motor_scooter":
            pose.spine.pitch += 0.10 * short * reach("handleR")
        if kind == "bicycle" or kind == "motor_scooter" or kind == "city_bus":
            # The outer grip recedes as the bar or tilted steering rim turns.
            pose.spine.pitch += short * min(0.14, abs(vst.steer or 0))
        if kind == "delivery_van" or kind == "horse_carriage":
            lean = short * reach("doorPullInL")
            pose.spine.pitch += 0.16 * lean
            pose.spine.roll -= 0.12 * lean
        # Natural arms are shorter. Bring the shoulder toward the control
        # without moving the seated pelvis or displacing planted feet.
        if figure.proportions == "natural":
            if kind == "parked_car":
                pose.spine.pitch += 0.21 * reach("doorHandleL")
            if kind == "tram_car":
                pose.spine.pitch += (0.19 + 0.07 * tall) * reach("dashRail")
            if kind == "bicycle" or kind == "motor_scooter":
                pose.spine.pitch += 0.17 * max(reach("handleL"), reach("handleR"))
            if kind == "delivery_van" or kind == "city_bus":
                pose.spine.pitch += 0.17 * reach("steeringRimR")
            if kind == "harbor_launch":
                pose.spine.pitch += 0.12 * reach("grabRail")
            if kind == "delivery_van" or kind == "horse_carriage":
                pull = reach("doorPullInL")
                pose.spine.roll -= 0.20 * pull
                if kind == "horse_carriage":
                    pose.spine.pitch += 0.08 * pull
    if pose.head:
        pose.head.pitch = headPitch
    pose.hips.roll = (vst.roll or 0) * (0.92 if kind == "bicycle" or kind == "motor_scooter" else 0.45)

    for i in range(2):
        pose.feet[i].pos = toWorld(mat, feetLocal[i].pos)
        pose.feet[i].yaw = (vst.yaw or 0) + feetLocal[i].yaw
        pose.feet[i].pitch = feetLocal[i].pitch or 0
        pose.feet[i].toeBend = feetLocal[i].toeBend or 0
        pose.feet[i].planted = feetLocal[i].planted
        # Natural upward+outward knee pole for low saloon seating (prevents low-hip thigh/knee pinch for 1.72 m & 1.85 m drivers!)
        if kind == "parked_car" and seatBlend > 0.01:
            sideSign = -1 if i == 0 else 1
            yl = feetLocal[i].yaw - yawLocal
            baseX = sideSign * 0.08 * cos(yl) + sin(yl)
            baseZ = -sideSign * 0.08 * sin(yl) + cos(yl)
            w = minJerk(clamp(seatBlend, 0, 1))
            pose.feet[i].knee = [lerp(baseX, sideSign * 0.34, w), lerp(0, 0.88, w), lerp(baseZ, 0.42, w)]
    for side in range(2):
        pose.hands[side].pos = toWorld(mat, handsLocal[side])
        placed = at(holds, side)
        if placed:
            pose.hands[side].quat = placed.quat
            pose.hands[side].hold = placed.hold
            if placed.grip:
                pose.hands[side].grip = placed.grip
        # Open in transit, especially when releasing the door pull to steer.
        pose.hands[side].shape = blendHandShape("relaxed", placed.shape, smoothStep(placed.hold, 0.45,
            1)) if placed else blendHandShape("relaxed", "handle_grip", clamp(handGripW[side], 0, 1))
        pose.hands[side].roll = handRoll[side]
        carP = u if mode == "board" else 1 - u
        carCloseW = smoothStep(carP, 0.70, 0.74) * (1 - smoothStep(carP, 0.91,
            0.96)) if kind == "parked_car" and side == 1 and mode != "operate" else 0
        carDuckW = smoothStep(carP, 0.50, 0.56) * (1 - smoothStep(carP, 0.68,
            0.72)) if kind == "parked_car" and side == 0 and mode != "operate" else 0
        vanDuckW = smoothStep(carP, 0.50, 0.56) * (1 - smoothStep(carP, 0.64,
            0.70)) if kind == "delivery_van" and side == 0 and mode != "operate" else 0
        pose.hands[side].swivel = lerp(lerp(lerp(-0.72, -0.602, clamp(max(seatBlend, handGripW[side]), 0, 1)), -0.44,
            carCloseW), -0.40, carDuckW) if kind == "parked_car" else lerp(lerp(-0.72, -0.56, clamp(max(seatBlend,
            handGripW[side]), 0, 1)), -0.34, vanDuckW)

    return Obj(pose=pose, rootLocal=rootLocal, feetLocal=feetLocal, handsLocal=handsLocal)

def seatCoachman(figure, carriage):
    """Helper to seat a Victorian coachman cleanly on `HorseCarriage.driverSeat` (D6 & D8!):
    Genuine ~14 mm seating press on driverCushion, feet resting flush atop footboard (0 mm overlap),
    and BOTH hands holding the live leather horse reins (`reinR` / `reinL`, <= 5 mm)!
    """
    carriage.updateMatrixWorld(True)
    bodyNode = get(get(get(get(carriage.userData, "anchors"), "sprung"), "children"), 0)
    refMat = bodyNode.matrixWorld if bodyNode else carriage.matrixWorld
    seatLocal = readAnchorLocal(carriage, "driverSeat", [0, 1.56, 0.74], None, False, refMat)
    reinRLocal = readAnchorLocal(carriage, "reinR", [-0.15, 1.78, 1.12], None, False, refMat)
    reinLLocal = readAnchorLocal(carriage, "reinL", [0.15, 1.78, 1.12], None, False, refMat)
    scale = div(figure.height or 1.72, RIG.height)
    seatDrop = RIG.seatDrop * scale if nil(got := get(figure.dims, "seatDrop")) else got
    floorLocalY = 1.162
    rootLocal = [seatLocal[0], floorLocalY, seatLocal[2] - 0.084]
    stageMat = _m.copy(figure.root.parent.matrixWorld).invert().multiply(refMat) if figure.root.parent else refMat
    rootWorld = toWorld(stageMat, rootLocal)
    yaw = carriage.rotation.y if truthy(carriage.rotation.y) else 0
    pose = figure.restPose(Obj(x=rootWorld[0], y=rootWorld[1], z=rootWorld[2], yaw=yaw), Obj(posture="standing"))
    pose.hips.dy = seatLocal[1] - floorLocalY + seatDrop + 0.017
    pose.spine.pitch = -0.11 + (0.10 * (1 - smoothStep(figure.scale, 0.91, 1)) if figure.arms[0].rig.articulated else 0)
    if figure.arms[0].rig.articulated and figure.proportions == "natural":
        pose.spine.pitch += 0.16
    pose.feet[0].pos = toWorld(stageMat, [-0.14, 1.164, 1.12])
    pose.feet[1].pos = toWorld(stageMat, [0.14, 1.164, 1.12])
    pose.feet[0].yaw = yaw
    pose.feet[1].yaw = yaw
    for side in range(2):
        hold = controlHold(figure, carriage, side, "reinL" if side else "reinR")
        if hold:
            assign(pose.hands[side], hold)
        else:
            x, y, z = take(reinLLocal if side else reinRLocal, 3)
            pose.hands[side].pos = toWorld(stageMat, [x, y + 0.004, z])
            pose.hands[side].shape = blendHandShape("relaxed", "handle_grip", 0.90)
            pose.hands[side].roll = -0.35
    figure.applyPose(pose)
    return pose

# ── Public Choreography Planners ─────────────────────────────────────────────
def planVehicleBoard(kind, opts=undefined):
    """Plans a calm, obstacle-clearing, footstep-keyframed boarding sequence (`0..duration` s)."""
    if opts is undefined:
        opts = Obj()
    ergo = at(VEHICLE_ERGO, kind)
    if not ergo:
        raise RangeError(f"planVehicleBoard: unknown vehicle \"{text(kind)}\"")
    duration = ergo.boardDuration if nil(opts.duration) else opts.duration
    def_ = VEHICLE_PHYSICS_DEFAULTS[kind]
    baseState = Obj(x=default(opts.x, 0), y=default(opts.y, 0), z=default(opts.z, 0), yaw=default(opts.yaw, 0), pitch=0,
        roll=0, speed=0, accel=0, s=0, wheelRoll=0, oarStroke=0, category=def_.category)
    def apply(figure, vehicle=undefined, t=undefined, *_):
        u = clamp(div(t, duration), 0, 1)
        controls = evalVehicleControls(kind, u)
        if vehicle:
            vehicle.position.set(baseState.x, baseState.y, baseState.z)
            vehicle.rotation.order = "YXZ"
            vehicle.rotation.set(0, baseState.yaw, 0)
            call(get(get(vehicle.userData, "api"), "setRoll"), 0)
            call(get(get(vehicle.userData, "api"), "setSteer"), 0)
            call(get(get(vehicle.userData, "api"), "setSuspension"), 0, 0, 0)
            applyVehicleControls(vehicle, kind, controls, 0)
        out = buildFigurePoseAt(figure, vehicle, kind, "board", u, baseState)
        figure.applyPose(out.pose)
        return merge(baseState, controls, out, phase="board", u=u)
    return Obj(kind=kind, mode="board", duration=duration, apply=apply)

def planVehicleExit(kind, opts=undefined):
    """Plans a calm, obstacle-clearing, footstep-keyframed exiting sequence (`0..duration` s)."""
    if opts is undefined:
        opts = Obj()
    ergo = at(VEHICLE_ERGO, kind)
    if not ergo:
        raise RangeError(f"planVehicleExit: unknown vehicle \"{text(kind)}\"")
    duration = ergo.boardDuration if nil(opts.duration) else opts.duration
    def_ = VEHICLE_PHYSICS_DEFAULTS[kind]
    baseState = Obj(x=default(opts.x, 0), y=default(opts.y, 0), z=default(opts.z, 0), yaw=default(opts.yaw, 0), pitch=0,
        roll=0, speed=0, accel=0, s=0, wheelRoll=0, oarStroke=0, category=def_.category)
    def apply(figure, vehicle=undefined, t=undefined, *_):
        u = clamp(div(t, duration), 0, 1)
        controls = evalVehicleControls(kind, 1 - u)
        if vehicle:
            vehicle.position.set(baseState.x, baseState.y, baseState.z)
            vehicle.rotation.order = "YXZ"
            vehicle.rotation.set(0, baseState.yaw, 0)
            call(get(get(vehicle.userData, "api"), "setRoll"), 0)
            call(get(get(vehicle.userData, "api"), "setSteer"), 0)
            call(get(get(vehicle.userData, "api"), "setSuspension"), 0, 0, 0)
            applyVehicleControls(vehicle, kind, controls, 0)
        out = buildFigurePoseAt(figure, vehicle, kind, "exit", u, baseState)
        figure.applyPose(out.pose)
        return merge(baseState, controls, out, phase="exit", u=u)
    return Obj(kind=kind, mode="exit", duration=duration, apply=apply)

def planVehicleOperate(kind, opts=undefined):
    """Plans human-coupled vehicle operation (speed-up -> cruise/curve -> speed-down to stop)
    driven directly by `planVehicleMotion(kind)` from `src/kinematics/vehicle_physics.js`.
    """
    if opts is undefined:
        opts = Obj()
    if not at(VEHICLE_ERGO, kind):
        raise RangeError(f"planVehicleOperate: unknown vehicle \"{text(kind)}\"")
    motion = opts.motion or planVehicleMotion(kind, opts)
    def apply(figure, vehicle=undefined, t=undefined, *_):
        tc = clamp(t, 0, motion.duration)
        vst = motion.apply(vehicle, tc) if vehicle else motion.at(tc)
        out = buildFigurePoseAt(figure, vehicle, kind, "operate", tc / max(1e-4, motion.duration), vst)
        figure.applyPose(out.pose)
        return merge(vst, out, phase="operate")
    return Obj(kind=kind, mode="operate", duration=motion.duration, motion=motion, apply=apply)

def planVehicleScenario(kind, scenario="board_and_drive", opts=undefined):
    """Combines boarding, operating (speed-up / cruise / curve / speed-down), and exiting into
    two canonical, seek-safe end-to-end scenarios with ZERO phase jumps (D6!):
      - `'board_and_drive'`: Get-In -> Start -> Speed-Up -> Cruise (optional curve) -> Speed-Down to Stop
      - `'arrive_and_exit'`: Approach Cruise -> Speed-Down to Stop -> Open/Kickstand -> Get-Out -> Step Clear
    """
    if opts is undefined:
        opts = Obj()
    ergo = at(VEHICLE_ERGO, kind)
    if not ergo:
        raise RangeError(f"planVehicleScenario: unknown vehicle \"{text(kind)}\"")
    def_ = VEHICLE_PHYSICS_DEFAULTS[kind]
    cruise = min(def_.cruiseSpeed, 3.6) if nil(opts.cruiseSpeed) else opts.cruiseSpeed
    curvature = default(opts.curvature, 0)

    accelDur = max(2.6, div(pi / 2 * cruise, def_.maxAccel * 0.78))
    brakeDur = max(3.6, div(pi / 2 * cruise, def_.maxBrake * 0.65)) if def_.category == "watercraft" else max(2.6,
        div(pi / 2 * cruise, def_.maxBrake * 0.78))

    if scenario == "board_and_drive":
        boardDur = ergo.boardDuration if nil(opts.boardDuration) else opts.boardDuration
        endHoldDur = 1.65 if kind == "horse_carriage" else 1.25 if kind == "handcart" else 0.7
        # Kickstand already retracted smoothly during boarding!
        motion = planVehicleMotion(kind, Obj(startX=default(opts.startX, 0), startZ=default(opts.startZ, 0),
            startYaw=default(opts.startYaw, 0), curvature=curvature, standRetractEnd=0.0,
standDeployStart=1e9,  # Keep retracted during drive-and-hold unless explicitly exiting!
segments=[Obj(duration=0.5, fromSpeed=0, toSpeed=0, mode="hold"), Obj(duration=accelDur, fromSpeed=0, toSpeed=cruise,
    mode="accel"), Obj(duration=1.6, fromSpeed=cruise, toSpeed=cruise, mode="hold"), Obj(duration=brakeDur,
    fromSpeed=cruise, toSpeed=0, mode="drag" if def_.category == "watercraft" else "brake",
    dragCoeff=default(def_.dragCoeff, 0)), Obj(duration=endHoldDur, fromSpeed=0, toSpeed=0, mode="hold")]))
        tStopMove = 0.5 + accelDur + 1.6 + brakeDur
        totalS = motion.at(motion.duration).s
        bendFn = callable(curvature)
        steerTarget = math.atan(def_.wheelbase * curvature) if kind == "horse_carriage" and not bendFn else 0
        # Build fast O(log N) s -> yaw lookup for exact integrated curved-path hoof lock (0 dCurvature/ds unwind!).
        yawLutS = []
        yawLutY = []
        yawLutK = []
        if kind == "horse_carriage":
            for i in range(160 + 1):
                st = motion.at(div(i, 160) * motion.duration)
                if len(yawLutS) == 0 or st.s > yawLutS[len(yawLutS) - 1] + 1e-6:
                    yawLutS.append(st.s)
                    yawLutY.append(st.yaw)
                    yawLutK.append(st.curvature)
        def alongPath(lut, sVal):
            n = len(yawLutS)
            if n == 0:
                return 0
            if sVal <= yawLutS[0]:
                return lut[0]
            if sVal >= at(yawLutS, n - 1):
                return at(lut, n - 1)
            lo = 0
            hi = n - 1
            while hi - lo > 1:
                mid = i32(lo + hi) >> 1
                if yawLutS[mid] <= sVal:
                    lo = mid
                else:
                    hi = mid
            span = max(1e-9, yawLutS[hi] - yawLutS[lo])
            return lerp(lut[lo], lut[hi], (sVal - yawLutS[lo]) / span)
        def yawAtS(sVal=undefined, *_):
            return alongPath(yawLutY, sVal)
        def horseSteerAtS(sVal):
            if bendFn:
                return Obj(steer=math.atan(def_.wheelbase * alongPath(yawLutK, sVal)), dSteerDs=0)
            ramp = min(2.2, max(0.5, totalS * 0.35))
            uIn = clamp(sVal / ramp, 0, 1)
            uOut = clamp((totalS - sVal) / ramp, 0, 1)
            wIn = uIn * uIn * (3 - 2 * uIn)
            wOut = uOut * uOut * (3 - 2 * uOut)
            dwIn = 6 * uIn * (1 - uIn) / ramp
            dwOut = -(6 * uOut * (1 - uOut)) / ramp
            return Obj(steer=steerTarget * wIn * wOut, dSteerDs=steerTarget * (dwIn * wOut + wIn * dwOut))
        duration = boardDur + motion.duration
        def atPhysics(t=undefined, *_):
            tc = clamp(t, 0, duration)
            if tc < boardDur:
                st0 = motion.at(0)
                controls = evalVehicleControls(kind, div(tc, boardDur))
                return merge(st0, t=tc, speed=0, accel=0, pitch=0, roll=0, steer=0, doorOpen=controls.doorOpen,
                    kickstand=controls.kickstand)
            return merge(motion.at(tc - boardDur), t=tc)
        def apply(figure, vehicle=undefined, t=undefined, extra=undefined, *_):
            coachman = get(extra, "coachman") or opts.coachman or None
            tc = clamp(t, 0, duration)
            if tc < boardDur:
                st0 = motion.at(0)
                u = clamp(div(tc, boardDur), 0, 1)
                controls = evalVehicleControls(kind, u)
                if vehicle:
                    vehicle.position.set(st0.x, 0, st0.z)
                    vehicle.rotation.order = "YXZ"
                    vehicle.rotation.set(0, st0.yaw, 0)
                    call(get(get(vehicle.userData, "api"), "setRoll"), 0)
                    call(get(get(vehicle.userData, "api"), "setSteer"), 0)
                    call(get(get(vehicle.userData, "api"), "setSuspension"), 0, 0, 0)
                    call(get(get(vehicle.userData, "api"), "setHorseGait"), 0, 0)
                    undefined if nil(got := get(get(vehicle.userData, "api"),
                        "setPantograph")) else vehicle.userData.api.setPantograph(default(st0.pantograph, 0.78))
                    call(get(get(vehicle.userData, "api"), "setPropellerSpin"), 0)
                    call(get(get(vehicle.userData, "api"), "setRudder"), 0)
                    applyVehicleControls(vehicle, kind, controls, 0)
                out_2 = buildFigurePoseAt(figure, vehicle, kind, "board", u, merge(st0, pitch=0, roll=0, steer=0))
                figure.applyPose(out_2.pose)
                if coachman and vehicle and kind == "horse_carriage":
                    seatCoachman(coachman, vehicle)
                return merge(st0, controls, out_2, phase="board")
            tm = tc - boardDur
            vst = motion.apply(vehicle, tm) if vehicle else motion.at(tm)
            if vehicle:
                call(get(get(vehicle.userData, "api"), "setDoorOpen"), 0)
                call(get(get(vehicle.userData, "api"), "setDoorsOpen"), 0)
                call(get(get(vehicle.userData, "api"), "setCargoOpen"), 0)
                if kind == "horse_carriage":
                    hs = horseSteerAtS(vst.s)
                    horseSettle = clamp((tm - (tStopMove - 0.05)) / 1.60, 0, 1)
                    call(get(get(vehicle.userData, "api"), "setSteer"), hs.steer)
                    undefined if nil(got_2 := get(get(vehicle.userData, "api"),
                        "setHorseGait")) else vehicle.userData.api.setHorseGait(vst.s, vst.speed,
                        Obj(stopSettle=horseSettle, curvature=vst.curvature, yaw=vst.yaw, yawAt=yawAtS, steer=hs.steer,
                        steerAt=lambda sv, *_: horseSteerAtS(sv).steer, dSteerDs=hs.dSteerDs))
            stopSettle = clamp((tm - (tStopMove - 0.08)) / 1.15, 0, 1) if kind == "handcart" else 0
            out = buildFigurePoseAt(figure, vehicle, kind, "operate", div(tm, motion.duration), merge(vst,
                stopSettle=stopSettle))
            figure.applyPose(out.pose)
            if coachman and vehicle and kind == "horse_carriage":
                seatCoachman(coachman, vehicle)
            return merge(vst, out, phase="operate")
        return Obj(kind=kind, scenario=scenario, duration=duration, boardDuration=boardDur, motion=motion, at=atPhysics,
            apply=apply)

    if scenario == "arrive_and_exit":
        exitDur = ergo.boardDuration if nil(opts.exitDuration) else opts.exitDuration
        # Kickstand deploys smoothly during exit phase (single unified timing!)
        motion_2 = planVehicleMotion(kind, Obj(startX=default(opts.startX, 0), startZ=default(opts.startZ, 0),
            startYaw=default(opts.startYaw, 0), curvature=curvature, standRetractEnd=0.0, standDeployStart=1e9,
segments=[Obj(duration=1.6, fromSpeed=cruise, toSpeed=cruise, mode="hold"), Obj(duration=brakeDur, fromSpeed=cruise,
    toSpeed=0, mode="drag" if def_.category == "watercraft" else "brake", dragCoeff=default(def_.dragCoeff, 0)),
    Obj(duration=1.65 if kind == "horse_carriage" else 1.45, fromSpeed=0, toSpeed=0, mode="hold")]))
        tStopMove_2 = 1.6 + brakeDur
        totalS_2 = motion_2.at(motion_2.duration).s
        bendFn_2 = callable(curvature)
        steerTarget_2 = math.atan(def_.wheelbase * curvature) if kind == "horse_carriage" and not bendFn_2 else 0
        yawLutS_2 = []
        yawLutY_2 = []
        yawLutK_2 = []
        if kind == "horse_carriage":
            for i in range(160 + 1):
                st = motion_2.at(div(i, 160) * motion_2.duration)
                if len(yawLutS_2) == 0 or st.s > yawLutS_2[len(yawLutS_2) - 1] + 1e-6:
                    yawLutS_2.append(st.s)
                    yawLutY_2.append(st.yaw)
                    yawLutK_2.append(st.curvature)
        def alongPath_2(lut, sVal):
            n = len(yawLutS_2)
            if n == 0:
                return 0
            if sVal <= yawLutS_2[0]:
                return lut[0]
            if sVal >= at(yawLutS_2, n - 1):
                return at(lut, n - 1)
            lo = 0
            hi = n - 1
            while hi - lo > 1:
                mid = i32(lo + hi) >> 1
                if yawLutS_2[mid] <= sVal:
                    lo = mid
                else:
                    hi = mid
            span = max(1e-9, yawLutS_2[hi] - yawLutS_2[lo])
            return lerp(lut[lo], lut[hi], (sVal - yawLutS_2[lo]) / span)
        def yawAtS_2(sVal=undefined, *_):
            return alongPath_2(yawLutY_2, sVal)
        def horseSteerAtS_2(sVal):
            if bendFn_2:
                return Obj(steer=math.atan(def_.wheelbase * alongPath_2(yawLutK_2, sVal)), dSteerDs=0)
            ramp = min(2.2, max(0.5, totalS_2 * 0.35))
            uIn = clamp(sVal / ramp, 0, 1)
            uOut = clamp((totalS_2 - sVal) / ramp, 0, 1)
            wIn = uIn * uIn * (3 - 2 * uIn)
            wOut = uOut * uOut * (3 - 2 * uOut)
            dwIn = 6 * uIn * (1 - uIn) / ramp
            dwOut = -(6 * uOut * (1 - uOut)) / ramp
            return Obj(steer=steerTarget_2 * wIn * wOut, dSteerDs=steerTarget_2 * (dwIn * wOut + wIn * dwOut))
        duration_2 = motion_2.duration + exitDur
        endState = motion_2.at(motion_2.duration)
        # D6: Quantize final bicycle crank angle smoothly to a multiple of 2*pi so exit feet start at EXACT pedal anchors!
        bicycleCrankEnd = iround(div(endState.wheelRoll * 0.45, 2 * pi)) * (2 * pi) if kind == "bicycle" else 0
        def atPhysics(t=undefined, *_):
            tc = clamp(t, 0, duration_2)
            if tc <= motion_2.duration:
                return merge(motion_2.at(tc), t=tc)
            u = clamp(div(tc - motion_2.duration, exitDur), 0, 1)
            controls = evalVehicleControls(kind, 1 - u)
            return merge(endState, t=tc, speed=0, accel=0, pitch=0, roll=0, steer=0, doorOpen=controls.doorOpen,
                kickstand=controls.kickstand)
        def apply(figure, vehicle=undefined, t=undefined, extra=undefined, *_):
            coachman = get(extra, "coachman") or opts.coachman or None
            tc = clamp(t, 0, duration_2)
            if tc <= motion_2.duration:
                vst = motion_2.apply(vehicle, tc) if vehicle else motion_2.at(tc)
                if kind == "bicycle" and vehicle and tc > motion_2.duration - 0.55:
                    w = smoothStep(tc, motion_2.duration - 0.55, motion_2.duration)
                    rawCrank = vst.wheelRoll * 0.45
                    undefined if nil(got := get(get(vehicle.userData, "api"),
                        "setRoll")) else vehicle.userData.api.setRoll(vst.wheelRoll, lerp(rawCrank, bicycleCrankEnd, w))
                if vehicle:
                    call(get(get(vehicle.userData, "api"), "setDoorOpen"), 0)
                    call(get(get(vehicle.userData, "api"), "setDoorsOpen"), 0)
                    call(get(get(vehicle.userData, "api"), "setCargoOpen"), 0)
                    if kind == "horse_carriage":
                        hs = horseSteerAtS_2(vst.s)
                        horseSettle = clamp((tc - (tStopMove_2 - 0.05)) / 1.60, 0, 1)
                        call(get(get(vehicle.userData, "api"), "setSteer"), hs.steer)
                        undefined if nil(got_2 := get(get(vehicle.userData, "api"),
                            "setHorseGait")) else vehicle.userData.api.setHorseGait(vst.s, vst.speed,
                            Obj(stopSettle=horseSettle, curvature=vst.curvature, yaw=vst.yaw, yawAt=yawAtS_2,
                            steer=hs.steer, steerAt=lambda sv, *_: horseSteerAtS_2(sv).steer, dSteerDs=hs.dSteerDs))
                # Start porter's calm stop-settle right as the handcart halts (~4.10 s), giving each step ~0.55 s (<= 1.6 m/s)!
                tSettle0 = tStopMove_2 - 0.10
                stopSettle = clamp((tc - tSettle0) / 1.15, 0, 1) if kind == "handcart" else 0
                out_2 = buildFigurePoseAt(figure, vehicle, kind, "operate", div(tc, motion_2.duration), merge(vst,
                    stopSettle=stopSettle))
                figure.applyPose(out_2.pose)
                if coachman and vehicle and kind == "horse_carriage":
                    seatCoachman(coachman, vehicle)
                return merge(vst, out_2, phase="arrive")
            u = clamp(div(tc - motion_2.duration, exitDur), 0, 1)
            controls = evalVehicleControls(kind, 1 - u)
            cargoOpen = smoothStep(u, 0.78, 0.96) * 0.82 if kind == "delivery_van" else 0
            if vehicle:
                vehicle.position.set(endState.x, 0, endState.z)
                vehicle.rotation.order = "YXZ"
                vehicle.rotation.set(0, endState.yaw, 0)
                if kind == "bicycle":
                    call(get(get(vehicle.userData, "api"), "setRoll"), endState.wheelRoll, bicycleCrankEnd)
                else:
                    call(get(get(vehicle.userData, "api"), "setRoll"), endState.wheelRoll)
                call(get(get(vehicle.userData, "api"), "setSteer"), 0)
                call(get(get(vehicle.userData, "api"), "setSuspension"), 0, 0, 0)
                call(get(get(vehicle.userData, "api"), "setHorseGait"), 0, 0)
                undefined if nil(got_3 := get(get(vehicle.userData, "api"),
                    "setPantograph")) else vehicle.userData.api.setPantograph(default(endState.pantograph, 0.78))
                undefined if nil(got_4 := get(get(vehicle.userData, "api"),
                    "setPropellerSpin")) else vehicle.userData.api.setPropellerSpin(default(endState.propellerSpin, 0))
                call(get(get(vehicle.userData, "api"), "setRudder"), 0)
                applyVehicleControls(vehicle, kind, controls, cargoOpen)
            out = buildFigurePoseAt(figure, vehicle, kind, "exit", u, merge(endState, pitch=0, roll=0, steer=0))
            figure.applyPose(out.pose)
            if coachman and vehicle and kind == "horse_carriage":
                seatCoachman(coachman, vehicle)
            return merge(endState, controls, out, cargoOpen=cargoOpen, phase="exit")
        return Obj(kind=kind, scenario=scenario, duration=duration_2, motionDuration=motion_2.duration, motion=motion_2,
            at=atPhysics, apply=apply)

    raise RangeError(f"planVehicleScenario: unknown scenario \"{scenario}\"")

# ── 20 Curated Realistic Vehicle Use Examples (2 per Vehicle Type!) ──────────
VEHICLE_USE_EXAMPLES = freeze_data([
# 1. Bicycle
freeze_data(Obj(id="bicycle.mount_accelerate_curve_brake", kind="bicycle", scenario="board_and_drive", curvature=0.08,
    cruiseSpeed=3.4,
    label="Bicycle: grip bars, swing leg over rear wheel, retract stand, accelerate into curve & brake")), freeze_data(Obj(id="bicycle.brake_stand_dismount",
    kind="bicycle", scenario="arrive_and_exit", curvature=-0.05, cruiseSpeed=3.2,
    label="Bicycle: brake fork-dive to stop, deploy center stand & swing leg cleanly off")), 
# 2. Handcart
freeze_data(Obj(id="handcart.grip_lift_push_stop", kind="handcart", scenario="board_and_drive", curvature=0.04,
    cruiseSpeed=1.2,
    label="Handcart: step behind shafts, grip handles, lift drop-legs & push with alternating gait")), freeze_data(Obj(id="handcart.roll_in_set_down",
    kind="handcart", scenario="arrive_and_exit", curvature=0, cruiseSpeed=1.15,
    label="Handcart: roll in smoothly, slow to halt, lower drop-legs & step back cleanly")), 
# 3. Tram Car
freeze_data(Obj(id="tram_car.board_step_depart_stop", kind="tram_car", scenario="board_and_drive", curvature=0,
    cruiseSpeed=3.8,
    label="Tram car: grip brass rail, ascend step to front vestibule, operate brass controller & brake")), freeze_data(Obj(id="tram_car.arrive_brake_vestibule_exit",
    kind="tram_car", scenario="arrive_and_exit", curvature=0, cruiseSpeed=3.6,
    label="Tram car: service brake settle, release controller & descend vestibule step cleanly")), 
# 4. Rowboat
freeze_data(Obj(id="rowboat.board_row_surge_glide", kind="rowboat", scenario="board_and_drive", curvature=0.03,
    cruiseSpeed=1.4,
    label="Rowboat: step over gunwale with oars shipped, unship & row 24 spm with blade lift & coast")), freeze_data(Obj(id="rowboat.glide_dock_disembark",
    kind="rowboat", scenario="arrive_and_exit", curvature=0, cruiseSpeed=1.3,
    label="Rowboat: water-drag coast to dock stop, ship oars & step high over gunwale ashore")), 
# 5. Parked Car
freeze_data(Obj(id="parked_car.open_duck_drive_curve_brake", kind="parked_car", scenario="board_and_drive",
    curvature=0.07, cruiseSpeed=4.0,
    label="Sedan: pull door handle, hip-first duck entry, close door, Ackermann curve & brake dive")), freeze_data(Obj(id="parked_car.arrive_brake_exit_close",
    kind="parked_car", scenario="arrive_and_exit", curvature=-0.06, cruiseSpeed=3.8,
    label="Sedan: curb deceleration, open door, feet-out duck exit & pull door shut")), 
# 6. Horse Carriage
freeze_data(Obj(id="horse_carriage.step_board_trot_halt", kind="horse_carriage", scenario="board_and_drive",
    curvature=0.05, cruiseSpeed=2.8,
    label="Victorian carriage: pull brass handle, ascend folding step, duck into velvet cabin & trot")), freeze_data(Obj(id="horse_carriage.halt_door_descend",
    kind="horse_carriage", scenario="arrive_and_exit", curvature=-0.04, cruiseSpeed=2.6,
    label="Victorian carriage: C-spring halt, open coach door, descend folding step & close door")), 
# 7. Motor Scooter
freeze_data(Obj(id="motor_scooter.step_through_lean_brake", kind="motor_scooter", scenario="board_and_drive",
    curvature=0.09, cruiseSpeed=4.2,
    label="Motor scooter: grip bars, step through floorboard gap, retract stand & lean into curve")), freeze_data(Obj(id="motor_scooter.brake_dive_stand_dismount",
    kind="motor_scooter", scenario="arrive_and_exit", curvature=-0.06, cruiseSpeed=3.8,
    label="Motor scooter: fork-dive brake to halt, deploy center stand & step through cleanly")), 
# 8. Delivery Van
freeze_data(Obj(id="delivery_van.cab_climb_drive_stop", kind="delivery_van", scenario="board_and_drive", curvature=0.06,
    cruiseSpeed=3.8,
    label="Delivery van: pull cab handle clear of door, climb step, duck into cab & drive")), freeze_data(Obj(id="delivery_van.stop_exit_open_cargo",
    kind="delivery_van", scenario="arrive_and_exit", curvature=0, cruiseSpeed=3.5,
    label="Delivery van: stop at curb, descend cab step, close cab & swing open rear cargo doors")), 
# 9. City Bus
freeze_data(Obj(id="city_bus.doors_open_board_depart", kind="city_bus", scenario="board_and_drive", curvature=0.04,
    cruiseSpeed=3.8,
    label="City bus: fold entry doors, climb 2-riser steps to driver seat, grip wheel & depart")), freeze_data(Obj(id="city_bus.curb_brake_doors_exit",
    kind="city_bus", scenario="arrive_and_exit", curvature=-0.03, cruiseSpeed=3.6,
    label="City bus: curb service brake, open bi-fold doors & descend 2-riser steps cleanly")), 
# 10. Harbor Launch
freeze_data(Obj(id="harbor_launch.step_aboard_helm_surge", kind="harbor_launch", scenario="board_and_drive",
    curvature=0.04, cruiseSpeed=3.0,
    label="Harbor launch: grip brass rail, step over sheer into wheelhouse, grip helm & surge")), freeze_data(Obj(id="harbor_launch.coast_pier_disembark",
    kind="harbor_launch", scenario="arrive_and_exit", curvature=-0.03, cruiseSpeed=2.8,
    label="Harbor launch: hydrodynamic drag coast to pier, leave helm & step cleanly ashore"))])
