# SPDX-License-Identifier: MIT
# Translated from src/characters/support_transfer.js. Do not edit.
import math
from ..js import Obj, RangeError, Regex, default, every, fields, freeze_data, get, is_finite, is_integer, nil, undefined
from ..core import three as T
from ..library.anchors import anchorPose, anchorsOf
from .motions import setStageTransform

up = T.Vector3(0, 1, 0)

# Metres and radians. Continuity limits are in m/s and rad/s.
SUPPORT_TRANSFER_LIMITS = freeze_data(Obj(gap=0.002, penetration=0.0002, drift=0.0005, angle=0.005, parked=0.0005,
    parkedAngle=0.001, speed=3, spin=6))

# Metres in the rest frame must remain metres in world space. Reject shear and reflections too.
def rigidTransform(matrix):
    e = matrix.elements
    if not every(e, is_finite) or abs(matrix.determinant() - 1) > 1e-6:
        return False
    for i in range(0, 12, 4):
        for j in range(i, 12, 4):
            dot = e[i] * e[j] + e[i + 1] * e[j + 1] + e[i + 2] * e[j + 2]
            if abs(dot - (1 if i == j else 0)) > 1e-6:
                return False
    return True

def planSupportTransfer(opts):
    """A rigid, loose load on a rectangular rest anchor. Times are seconds. The support must
    stay parked from settle to depart and again from arrive to lift. The audit checks this
    against the evaluated motion. The footprint is centred on the prop's local Y axis.
    bottom is the base's local Y, comHeight the centre of mass height above that base.
    """
    prop, support, rest, footprint, x, z, yaw, mu, settle, depart, arrive, lift = fields(opts, prop=undefined,
        support=undefined, rest=0, footprint=undefined, x=0, z=0, yaw=0, mu=0.5, settle=undefined, depart=undefined,
        arrive=undefined, lift=undefined)
    anchor = get(get(anchorsOf(support), "rest"), rest)
    if not get(prop, "isObject3D") or not get(support, "isObject3D") or not is_integer(rest) or not anchor:
        raise RangeError("planSupportTransfer requires a prop and a support with a rest anchor")
    p = anchor.node
    while p:
        if p == prop:
            raise RangeError("The prop cannot carry its own support")
        p = p.parent
    if not every([settle, depart, arrive, lift], is_finite) or not (settle < depart and depart < arrive
            and arrive < lift):
        raise RangeError("Expected settle < depart < arrive < lift with two parked intervals")
    src = default(footprint, Obj())
    width, depth, bottom, comHeight = fields(src, width=undefined, depth=undefined, bottom=0, comHeight=undefined)
    if not every([width, depth, bottom, comHeight, x, z, yaw, mu],
            is_finite) or width <= 0 or depth <= 0 or comHeight <= 0 or mu < 0:
        raise RangeError("Expected positive footprint width, depth and comHeight, finite offsets and non-negative mu")
    c = abs(math.cos(yaw))
    s = abs(math.sin(yaw))
    if 2 * abs(x) + width * c + depth * s > anchor.width + 1e-9 or 2 * abs(z) + width * s + depth * c > anchor.depth + 1e-9:
        raise RangeError("The rotated footprint extends beyond the support")

    turn = T.Quaternion().setFromAxisAngle(up, yaw)
    offset = T.Vector3()
    position = T.Vector3()
    quaternion = T.Quaternion()

    # Read the current support, including moving ancestors, for a hand controller's contact key.
    def target(outPosition, outQuaternion=undefined, *_):
        anchor.node.updateWorldMatrix(True, False)
        if not rigidTransform(anchor.node.matrixWorld):
            raise RangeError("The rest anchor needs a rigid transform")
        anchorPose(anchor, outPosition, outQuaternion)
        outPosition.add(offset.set(x, -bottom, z).applyQuaternion(outQuaternion))
        outQuaternion.multiply(turn)
        return outPosition

    # Outside the closed contact interval the caller's hand controller owns the prop.
    def place(t=undefined, *_):
        if not is_finite(t):
            raise RangeError("Expected a finite time in seconds")
        if t < settle or t > lift:
            return False
        target(position, quaternion)
        undefined if nil(prop.parent) else prop.parent.updateWorldMatrix(True, False)
        if not prop.matrixAutoUpdate or not prop.matrixWorldAutoUpdate or prop.parent and not rigidTransform(prop.parent.matrixWorld) or prop.scale.x != 1 or prop.scale.y != 1 or prop.scale.z != 1:
            raise RangeError("The prop needs automatic matrix updates and a rigid transform")
        setStageTransform(prop, None, position, quaternion)
        return True

    # Blender frame firstFrame corresponds to t = 0. Keep only complete contact samples.
    def contactSpec(fps=undefined, firstFrame=undefined, *_):
        if firstFrame is undefined:
            firstFrame = 1
        def named(name, *_):
            return isinstance(name, str) and name.strip() and not Regex("[*?]").test(name)
        if not is_finite(fps) or fps <= 0 or not is_integer(firstFrame) or not named(prop.name) or not named(support.name) or prop.name.strip() == support.name.strip():
            raise RangeError("Contact export requires positive fps, an integer firstFrame and distinct object names")
        start = firstFrame + math.ceil(settle * fps - 1e-9)
        end = firstFrame + math.floor(lift * fps + 1e-9)
        if end < start or not is_integer(start) or not is_integer(end):
            raise RangeError("No valid contact samples at the supplied fps")
        return Obj(kind="support", subject=prop.name, target=support.name, start_frame=start, end_frame=end,
            max_gap_m=SUPPORT_TRANSFER_LIMITS.gap, max_slip_m=SUPPORT_TRANSFER_LIMITS.drift,
            max_penetration_m=SUPPORT_TRANSFER_LIMITS.penetration)

    return freeze_data(Obj(prop=prop, support=support, anchor=anchor, x=x, z=z, yaw=yaw, mu=mu, settle=settle,
        depart=depart, arrive=arrive, lift=lift, target=target, place=place, contactSpec=contactSpec,
        footprint=freeze_data(Obj(width=width, depth=depth, bottom=bottom, comHeight=comHeight))))

