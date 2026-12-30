# SPDX-License-Identifier: MIT
# Translated from src/characters/vessel_grips.js. Do not edit.
import math
from ..js import (Float64Array, Map, Obj, at as js_at, default, div, freeze_data, from_end, get, join, length, merge,
    nil, text, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, lerp
from ..kinematics.fluid_dynamics import VESSEL_PROFILES
from .hand_grasp import fitVesselHold, fitSaucerCradle, fitPinchGrasp, fitWrapGrasp
from .hand_model import createHandFrame, HAND_JOINT_LIMITS, handShapeFromJoints, solveDigitFrame
from ..library.anchors import anchorsOf

def V(x=undefined, y=undefined, z=undefined):
    return T.Vector3(x, y, z)
_drinkFitCache = Map()

# Ergonomic grip defaults per vessel preset.
VESSEL_ERGONOMICS = freeze_data(Obj(tumbler=freeze_data(Obj(gripPreset="cup_cradle", handleSideOffset=0,
    hold="wrap_body")), mug=freeze_data(Obj(gripPreset="handle_grip", handleSideOffset=0.014, hold="handle_loop")),
    wine_glass=freeze_data(Obj(gripPreset="cup_cradle", handleSideOffset=0, hold="stem_pinch")),
    bottle=freeze_data(Obj(gripPreset="handle_grip", handleSideOffset=0, hold="wrap_body")),
    pitcher=freeze_data(Obj(gripPreset="handle_grip", handleSideOffset=0.018, hold="handle_loop"))))

def unitArr(v):
    l = got if truthy(got := math.hypot(v[0], v[1], v[2])) else 1
    return [v[0] / l, v[1] / l, v[2] / l]

def crossArr(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

def rejectArr(v, n):
    k = v[0] * n[0] + v[1] * n[1] + v[2] * n[2]
    return unitArr([v[0] - k * n[0], v[1] - k * n[1], v[2] - k * n[2]])

def basisQ(y, z):
    x = crossArr(y, z)
    return T.Quaternion().setFromRotationMatrix(T.Matrix4().makeBasis(V(x[0], x[1], x[2]), V(y[0], y[1], y[2]), V(z[0],
        z[1], z[2])))

# The cup's lathe runs up the outside and down the inside. Stop at the
# rim so a finger cannot settle on an inner wall through the porcelain.
def outerWall(points, scaleR, scaleY):
    segments = []
    for i in range(1, len(points)):
        a = js_at(points, i - 1)
        b = points[i]
        if b.y <= a.y:
            if len(segments):
                break
            continue
        dr = (b.x - a.x) * scaleR
        dh = (b.y - a.y) * scaleY
        segments.append(Obj(r=a.x * scaleR, h=a.y * scaleY, dr=dr, dh=dh, lengthSq=dr * dr + dh * dh))
    top = from_end(segments, -1)
    height = top.h + top.dh
    def fn(radius=undefined, y=undefined, *_):
        gap = math.inf
        for s in segments:
            r = radius - s.r
            h = y - s.h
            u = clamp(div(r * s.dr + h * s.dh, s.lengthSq), 0, 1)
            d = math.hypot(r - u * s.dr, h - u * s.dh)
            if d < abs(gap):
                gap = -d if y >= 0 and y <= height and r * s.dh < h * s.dr else d
        return gap
    return fn

# A rim-sized cylinder leaves the lower fingers off the wall. Close each
# digit independently on the taper, starting with the shared cylinder fit.
def fitTaper(figure, fit, gripY, rBot, rTop, height, outer=None):
    frame = createHandFrame(figure.arms[0].rig.form)
    q = Float64Array(fit.shape.joints)
    if outer:
        # Bring the outside fingers toward each other on the short cup.
        q[5] -= 0.10
        q[17] -= 0.10
    src = fit.object
    center, axis = src.center, src.axis
    slope = div(rTop - rBot, height)
    norm = math.hypot(1, slope)
    scale = figure.scale * figure.dims.handScale
    balls = frame.balls

    def gap(d, *_):
        solveDigitFrame(q, d, frame)
        g = math.inf
        i = 64 * d + frame.form["from"][d] * 4
        while i < 64 * (d + 1):
            x = balls[i] - center[0]
            y = balls[i + 1] - center[1]
            z = balls[i + 2] - center[2]
            along = x * axis[0] + y * axis[1] + z * axis[2]
            r = math.sqrt(max(0, x * x + y * y + z * z - along * along)) * scale
            h = gripY + along * scale
            wall = (r - rBot - slope * h) / norm
            cap = max(-h, h - height)
            g = min(g, (outer(r, h) if outer else max(wall, cap)) - balls[i + 3] * scale)
            i += 4
        return g

    gaps = []
    for d in range(5):
        # Oppose the thumb at its base so a wide rim need not force the MCP
        # to its extension limit.
        j = d * 4
        lo = max(HAND_JOINT_LIMITS[j][0], q[j] - 0.35)
        hi = min(HAND_JOINT_LIMITS[j][1], q[j] + 0.55)
        for i in range(16):
            q[j] = (lo + hi) / 2
            if gap(d) > 0.0005:
                lo = q[j]
            else:
                hi = q[j]
        q[j] = lo
        gaps.append(gap(d))
    return merge(fit, shape=handShapeFromJoints(q, fit.shape.contact), gaps=freeze_data(gaps))

# Pose evaluators use the prop's local geometry. Its current stage transform
# belongs to the last frame evaluated and must never enter the fit.
def resolveDrinkHoldFit(figure, presetKey, profile, hold, hand, vessel=undefined, action="drink"):
    if vessel is undefined:
        vessel = None
    if not get(get(get(figure.arms, hand), "rig"), "articulated"):
        return None
    if nil(profile):
        profile = VESSEL_PROFILES[presetKey]
    if nil(hold):
        hold = VESSEL_ERGONOMICS[presetKey].hold
    anchor = get(get(anchorsOf(vessel), "grips"), 0)
    at = (V(*anchor.origin) if get(anchor, "node") == vessel and anchor else get(get(anchor, "node"),
        "position")) if nil(got := get(get(get(get(vessel, "userData"), "anchors"), "grip"), "position")) else got
    ear = presetKey == "mug" and (undefined if nil(got_2 := get(vessel, "children")) else next((c for c in got_2
        if c.name.endswith(".handle") and get(get(c.geometry, "parameters"), "tube")), undefined))
    body = presetKey == "mug" and hold == "wrap_body" and (undefined if nil(got_3 := get(vessel,
        "children")) else next((c for c in got_3 if c.name.endswith(".body")), undefined))
    profilePoints = get(get(get(vessel, "userData"), "info"), "rimY") > 0 and get(get(get(body, "geometry"),
        "parameters"), "points")
    scaleR = max(vessel.scale.x, vessel.scale.z) if get(vessel, "scale") else 1
    scaleY = default(get(get(vessel, "scale"), "y"), 1)
    scale = figure.scale * figure.dims.handScale
    cup = presetKey == "mug" and get(get(vessel, "userData"), "info")
    map = _drinkFitCache.get(figure)
    if not map:
        map = Map()
        _drinkFitCache.set(figure, map)
    key = join([presetKey, hold, hand, action, profile.spoutLocal, profile.rBottom, profile.rTop,
        profile.baseOuterRadius, profile.rimOuterRadius, profile.yMin, profile.yMax, profile.gripY, profile.stemRadius,
        get(anchor, "radius"), undefined if nil(anchor) else length(anchor), get(at, "x"), get(at, "y"), get(at, "z"),
        scaleR, scaleY, get(get(ear, "position"), "x"), get(get(ear, "position"), "y"), get(get(get(ear, "geometry"),
        "parameters"), "radius"), get(get(get(ear, "geometry"), "parameters"), "tube"), get(cup, "rimY"), get(cup,
        "rimRadius"), get(cup, "bodyRadius"), profilePoints and body.geometry.id], "|")
    entry = map.get(key)
    if entry:
        return entry

    side = 1 if hand else -1
    mirror = -1 if hand else 1
    wallT = 0.0055
    rBot = (profile.rBottom + wallT if nil(profile.baseOuterRadius) else profile.baseOuterRadius) * scaleR
    rTop = (profile.rTop + wallT if nil(profile.rimOuterRadius) else profile.rimOuterRadius) * scaleR
    H = max(0.03, profile.yMax - profile.yMin)
    def rOuterAt(y):
        return lerp(rBot, rTop, clamp((y - profile.yMin) / H, 0, 1))
    hasHandle = presetKey == "mug" or presetKey == "pitcher"
    effective = ("handle_loop" if hasHandle else "pinch_rim") if hold == "saucer_two_hand" else hold

    gripY = profile.yMin + 0.52 * H
    rFit = undefined
    longHandle = effective == "handle_loop" and presetKey == "pitcher"
    tapered = presetKey == "tumbler" and (effective == "wrap_body" or effective == "base_cupped")
    handleRadius = (default(get(anchor, "radius"), 0.012) if longHandle else 0.0155) * scaleR
    handleLength = (default(undefined if nil(anchor) else length(anchor), H * 0.62) if longHandle else min(0.062,
        H * 0.62)) * scaleY
    radial = [side * 0.60, 0, 0.80] if action == "drink" else [side, 0,
        0] if action == "pour" and profile.spoutLocal else unitArr([side, 0, -0.28])
    handleOffset = 0

    if effective == "pinch_rim":
        gripY = max(profile.yMin + 0.55 * H, profile.yMax - 0.017)
        rFit = rTop + 0.0015
    elif effective == "base_cupped":
        gripY = profile.yMin + 0.36 * H
        rFit = max(rOuterAt(gripY), rTop) + 0.0096
    elif effective == "handle_loop":
        gripY = default(profile.gripY if nil(got_4 := get(at, "y")) else got_4,
            gripY) * scaleY if longHandle else min(profile.yMin + 0.72 * H, 0.057)
        bodyR = max(rOuterAt(gripY), rTop)
        handleOffset = math.hypot(at.x, at.z) * scaleR if longHandle and (get(at, "x") or get(at,
            "z")) else bodyR + 0.038
        rFit = bodyR
    elif effective == "stem_pinch":
        gripY = (max(0.030, profile.yMin * 0.52) if nil(got_5 := profile.gripY if nil(got_6 := get(at,
            "y")) else got_6) else got_5) * scaleY
        rFit = default(profile.stemRadius if nil(got_7 := get(anchor, "radius")) else got_7, 0.0055) * scaleR
    else:
        # 'wrap_body'
        gripY = min(0.036 * scale, cup.rimY * 0.60 * scaleY) if profilePoints else default(profile.gripY
            if nil(got_8 := get(at, "y")) else got_8, gripY) * scaleY
        rFit = (cup.rimRadius * scaleR if get(cup, "rimRadius")
            else rTop) if hasHandle else anchor.radius * scaleR if get(anchor,
            "radius") else rBot if presetKey == "bottle" else rOuterAt(div(gripY, scaleY))

    # A tall pitcher's vertical bar takes the whole hand. Only a small ear
    # needs the shorter hook with the lower fingers tucked beneath it.
    fit = undefined
    if longHandle:
        wrap = fitWrapGrasp(handleRadius, Obj(figure=figure, scale=scale, half=handleLength / 2))
        fit = merge(wrap, vesselAxis=wrap.grip.along, toPalm=wrap.grip.palm)
    elif ear and effective == "handle_loop":
        # This small porcelain loop admits only a fingertip. Pinch its upper
        # arc between the index and thumb, lifting the other fingers clear.
        src = ear.geometry.parameters
        radius, tube = src.radius, src.tube
        width = tube * scaleR * 2
        pinch = fitPinchGrasp(Obj(figure=figure, scale=scale, thickness=width, size=[width, 2 * width]))
        x = V(*pinch.object.normal).negate()
        y = V(*pinch.object.across).negate().applyAxisAngle(x, 0.88)
        fit = merge(pinch, vesselAxis=y.toArray(), toPalm=x.cross(y).toArray())
        handleOffset = (ear.position.x + radius * math.cos(0.70)) * scaleR
        gripY = (ear.position.y + radius * math.sin(0.70)) * scaleY
    else:
        fit = fitVesselHold(Obj(hold=hold, figure=figure, scale=scale, radius=rTop if tapered else rFit,
            rimRadius=rTop + 0.0022, half=0.05 if profilePoints else profile.yMax * scaleY / 2 if tapered
            else min(0.065, H * 0.46) * scaleY, tilt=-6 if profilePoints else 14 if tapered
            or effective == "base_cupped" else undefined, hasHandle=hasHandle, handleRadius=handleRadius,
            handleLength=handleLength, bodyRadius=max(rOuterAt(gripY), rTop), handleOffset=handleOffset,
            stemRadius=rFit))
        if profilePoints:
            # Raise the heel of the palm above the saucer. Fit the fingers to
            # the wall in this same frame so the thumb stays below the rim.
            bank = 0.44
            axis = V(*fit.vesselAxis).multiplyScalar(math.cos(bank)).addScaledVector(V(*fit.toPalm),
                math.sin(bank)).toArray()
            fit = merge(fit, vesselAxis=axis, object=merge(fit.object, axis=axis))
            fit = fitTaper(figure, fit, gripY, rBot, rTop, cup.rimY * scaleY, outerWall(profilePoints, scaleR, scaleY))
        elif tapered:
            fit = fitTaper(figure, fit, gripY, rBot, rTop, profile.yMax * scaleY)

    # Hand basis inside canonical grip frame: vesselAxis -> vessel +Y, toPalm -> radial toward palm.
    ay = unitArr([fit.vesselAxis[0] * mirror, fit.vesselAxis[1], fit.vesselAxis[2]])
    az = rejectArr([fit.toPalm[0] * mirror, fit.toPalm[1], fit.toPalm[2]], ay)
    qHandInGrip = basisQ(ay, az).invert()
    inVessel = basisQ([0, 1, 0], radial)
    qHandInVessel = inVessel.multiply(qHandInGrip)

    entry = freeze_data(Obj(hold=hold, effective=effective, fit=fit, shape=fit.shape,
        gripLocal=freeze_data([radial[0] * handleOffset, gripY, radial[2] * handleOffset]), handleOffset=handleOffset,
        qHandInGrip=qHandInGrip, handleYaw=math.atan2(-float(radial[2]), radial[0]) + (math.atan2(at.z,
        at.x) if longHandle and at else 0) if effective == "handle_loop" else 0, qHandInVessel=qHandInVessel,
        gaps=fit.gaps))
    map.set(key, entry)
    return entry

def resolveSaucerCradleFit(figure, hand, saucerR=undefined, saucerRimY=undefined, saucerWellY=undefined):
    if saucerR is undefined:
        saucerR = 0.056
    if saucerRimY is undefined:
        saucerRimY = 0.0135
    if saucerWellY is undefined:
        saucerWellY = 0.0045
    map = _drinkFitCache.get(figure)
    if not map:
        map = Map()
        _drinkFitCache.set(figure, map)
    key = f"saucer|{text(hand)}|{text(saucerR)}|{text(saucerRimY)}|{text(saucerWellY)}"
    entry = map.get(key)
    if entry:
        return entry

    side = 1 if hand else -1
    mirror = -1 if hand else 1
    fit = fitSaucerCradle(Obj(figure=figure, scale=figure.scale * figure.dims.handScale, radius=saucerR,
        rimHeight=saucerRimY, wellHeight=saucerWellY))
    ay = unitArr([fit.axis[0] * mirror, fit.axis[1], fit.axis[2]])
    az = rejectArr([fit.toPalm[0] * mirror, fit.toPalm[1], fit.toPalm[2]], ay)
    inHand = basisQ(ay, az)
    # Saucer held on its near-front rim edge toward the supporting hand (`otherSide`), clear of any cup handle.
    radial = unitArr([side * 0.42, 0, -0.91])
    inSaucer = basisQ([0, 1, 0], radial)
    qHandInSaucer = inSaucer.clone().multiply(inHand.clone().invert())
    holdR = saucerR * 0.99
    edgeLocal = freeze_data([radial[0] * holdR, saucerRimY - 0.0035, radial[2] * holdR])

    entry = freeze_data(Obj(fit=fit, shape=fit.shape, edgeLocal=edgeLocal, qHandInSaucer=qHandInSaucer, gaps=fit.gaps))
    map.set(key, entry)
    return entry

