# SPDX-License-Identifier: MIT
# Translated from src/characters/seated.js. Do not edit.
import math
from ..js import Obj, RangeError, at, default, div, fold, get, has_own, merge, nil, put, sort, take, truthy, undefined
from ..core import three as T
from ..core.math import clamp
from ..kinematics.index import solve2BoneSoftIK
from .figures import RIG, HAND_PRESETS, legJoints
from .idle_engine import evalIdleProfile, IDLE_PRESETS
from .motions import withIdle
from .body_outline import applySeatedLapHands

hip = T.Vector3()
ankle = T.Vector3()
axis = T.Vector3()
up = T.Vector3(0, 1, 0)
orientation = T.Quaternion()
angles = T.Euler(0, 0, 0, "YXZ")
leg = Obj(mid=[], end=[], upperDir=[], lowerDir=[], bendDir=[])
legOptions = Obj(limbType="leg", refVector=T.Vector3(), softZone=0)

# Solve from the pose being authored. The figure may still display an unrelated frame.
def restOnThigh(figure, pose, index, along):
    hand = pose.hands[index]
    foot = pose.feet[index]
    side = 1 if index else -1
    root, hips = pose.root, pose.hips
    scale = figure.dims.scale
    forward = foot.yaw - root.yaw
    angles.set(hips.pitch, hips.yaw, hips.roll, "YXZ")
    hip.set(side * RIG.hipX * scale, 0, 0).applyEuler(angles)
    hip.x += hips.dx
    hip.y += hips.dy
    hip.z += hips.dz
    ankle.fromArray(foot.pos if nil(foot.anklePos) else foot.anklePos)
    ankle.x -= root.x
    ankle.y -= root.y
    ankle.z -= root.z
    ankle.applyAxisAngle(up, -root.yaw)
    if not truthy(foot.anklePos):
        ankle.y += figure.dims.ankle
    legOptions.refVector.set(side * 0.08, 0, 1).applyAxisAngle(up, forward)
    legOptions.softZone = 0.004 * (RIG.thigh + RIG.shin) * scale
    solve2BoneSoftIK(hip, ankle, RIG.thigh * scale, RIG.shin * scale, 0, legOptions, leg)
    axis.fromArray(leg.upperDir)
    hip.addScaledVector(axis, along * RIG.thigh * scale)

    # Match the tapered trouser profile between the two central lathe rings.
    thickness = 0.088 * (0.94 + 0.06 * figure.build) * (1.04 - 0.08 * (along - 0.36) / 0.28)
    normal = ankle.copy(up).addScaledVector(axis, -axis.y).normalize()
    hip.addScaledVector(normal, (thickness + 0.008) * scale)
    hip.applyAxisAngle(up, root.yaw)
    put(hand.pos, 0, root.x + hip.x)
    put(hand.pos, 1, root.y + hip.y)
    put(hand.pos, 2, root.z + hip.z)
    angles.set(-math.asin(clamp(axis.y, -1, 1)), root.yaw + math.atan2(axis.x, axis.z), 0, "YXZ")
    hand.quat = orientation.setFromEuler(angles).toArray()
    hand.hold = 1
    hand.shape = HAND_PRESETS.rest_flat

def rideOnLap(figure, base, pose):
    """Hands that lie on a thigh, or on the hand that does, go along when the hips shift; else the leg would move into them."""
    s = figure.scale
    a, b = take([h.pos for h in base.hands], 2)
    def fn(h):
        if not truthy(h.quat) or not h.hold:
            return Obj(d=math.inf)
        def fn(l):
            src = legJoints(figure, base, l)
            hip, knee = src.hip, src.knee
            u = [k - hip[c] for c, k in enumerate(knee)]
            t = clamp(div(fold(u, lambda sum, x, c: sum + x * (h.pos[c] - hip[c]), 0), fold(u, lambda sum,
                x: sum + x * x, 0)), 0, 1)
            return Obj(l=l, t=t, d=math.hypot(*[x - hip[c] - t * u[c] for c, x in enumerate(h.pos)]))
        return sort([fn(v) for v in [0, 1]], lambda p, q: p.d - q.d)[0]
    rests = [fn(v) for v in base.hands]
    lower = 0 if rests[0].d < rests[1].d else 1
    touching = math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.15 * s
    for i in range(2):
        # the upper hand goes with the lower one
        src = rests[lower if touching and rests[i].d > rests[lower].d + 0.025 * s else i]
        l, t, d = src.l, src.t, src.d
        if d > 0.158 * s:
            continue
        was = legJoints(figure, base, l)
        now = legJoints(figure, pose, l)
        go = [x - was.hip[c] for c, x in enumerate(now.hip)]
        u = [div(x - was.hip[c], RIG.thigh * s) for c, x in enumerate(was.knee)]
        raised = u[1] > 0.15
        # along the thigh they keep their distance to the belly
        rawSlide = t * (go[0] * u[0] + go[1] * u[1] + go[2] * u[2])
        slide = max(0, -rawSlide) * 0.55 if raised else rawSlide
        pose.hands[i].pos = [x + (1 - t) * go[c] + t * (now.knee[c] - was.knee[c]) + slide * (0.25 * u[c] if raised
            and c == 1 else u[c]) for c, x in enumerate(pose.hands[i].pos)]

def poseSeatedIdle(figure, base, t, options=undefined):
    """Layer small weight adjustments and two independent hand rests onto a seated
    pose. Pass lapHands in right/left order to reserve a hand for another action.
    Fixed grips, supported wrists and explicit targets take precedence.
    """
    if options is undefined:
        options = Obj()
    preset = default(options.preset, "seated_listener_nod")
    if not has_own(IDLE_PRESETS, preset) or IDLE_PRESETS[preset].posture == "standing":
        raise RangeError("Expected a seated or shared idle preset")
    profile = evalIdleProfile(preset, t, merge(Obj(seed=figure.name), options, scale=figure.scale))
    pose = withIdle(base, profile)
    src = profile.habits
    primary, primaryVariant, secondary = src.primary, src.primaryVariant, src.secondary
    shift = primary * (2 * primaryVariant - 1)
    pose.hips.dx = base.hips.dx + 0.018 * figure.scale * shift
    pose.hips.dz += 0.014 * figure.scale * secondary
    pose.hips.roll += 0.023 * shift
    pose.hips.pitch += 0.038 * secondary
    pose.head.roll -= 0.015 * shift
    pose.head.pitch -= 0.022 * secondary

    def fn(i):
        hand = pose.hands[i]
        foot = pose.feet[i]
        return not (get(options.lapHands, i) is False or pose.wristLocked or profile.wristLocked or hand.grip
            or hand.gripAnchor or hand.hold or truthy(hand.quat) or not nil(hand.floor) or not nil(pose.gripTargets)
            and any(get(g, "hand") == i for g in pose.gripTargets) or not foot.planted or foot.pitch or foot.toeBend)
    free = [fn(v) for v in [0, 1]]

    if figure.garments:
        applySeatedLapHands(figure, base, pose, free, shift, profile.persona.side, secondary)
        rideOnLap(figure, base, pose)
        return pose

    for i in range(2):
        if not at(free, i):
            continue
        offset = (1 if i else -1) * profile.persona.side
        restOnThigh(figure, pose, i, 0.592 + 0.022 * offset + 0.018 * shift)
    rideOnLap(figure, base, pose)
    return pose

