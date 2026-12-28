# SPDX-License-Identifier: MIT
# Translated from src/library/common.js. Do not edit.
"""NEngine Library Common Helpers

Shared utilities for the architectural, furniture, prop, and instrument catalogs:
construction-order-stable IDs, floor-datum seating, spatial solid bounds,
pure-setter API exposure, dynamic flags, and hand-grip anchors.
"""
from ..js import Obj, fields, merge, text, truthy, undefined
serial = 0

def resetUidCounter():
    """Resets the construction-order serial counter (useful for isolated unit tests)."""
    global serial
    serial = 0

def uid(prefix, name=undefined):
    """Returns a deterministic, construction-order-stable identifier such as "ExecutiveDesk.3"."""
    global serial
    return name or f"{text(prefix)}.{((serial := serial + 1))}"

def seat(group=undefined, opts=undefined):
    """Positions a finished group in its parent's frame (floor datum y = 0, yaw about +Y)."""
    x, y, z, yaw = fields(opts, x=0, y=0, z=0, yaw=0)
    group.position.set(x, y, z)
    group.rotation.y = yaw
    return group

def solidBox(name, cx, cy, cz, w, h, d):
    """Axis-aligned solid descriptor for `tagFurniture`, defined from centre and extents."""
    return Obj(name=name, min=[cx - w / 2, cy - h / 2, cz - d / 2], max=[cx + w / 2, cy + h / 2, cz + d / 2])

def solidSpan(name, x0, x1, y0, y1, z0, z1):
    """Axis-aligned solid descriptor for `tagFurniture`, defined from explicit min/max spans."""
    return Obj(name=name, min=[min(x0, x1), min(y0, y1), min(z0, z1)], max=[max(x0, x1), max(y0, y1), max(z0, z1)])

def expose(group, api=undefined, anchors=undefined, info=undefined):
    """Attaches pure mechanical setters, named anchors, and dimensional metadata onto a group
    so callers access `group.userData.api`, `group.userData.anchors`, and `group.userData.info`.
    """
    if api is undefined:
        api = Obj()
    if anchors is undefined:
        anchors = Obj()
    if info is undefined:
        info = Obj()
    group.userData.api = merge(group.userData.api or Obj(), api)
    group.userData.anchors = merge(group.userData.anchors if truthy(group.userData.anchors) else Obj(), anchors)
    group.userData.info = merge(group.userData.info or Obj(), info)
    return group

def markDynamic(obj):
    """Marks a prop subtree as dynamic (carried, lifted, or animated) so static batchers skip it."""
    obj.userData.nxDynamic = True
    return obj

def gripAnchor(K=undefined, parent=undefined, name=undefined, x=undefined, y=undefined, z=undefined,
        handPose=undefined):
    """Creates a named hand-grip anchor solved onto by character arm IK with the specified hand preset."""
    if handPose is undefined:
        handPose = "handle_grip"
    o = K.anchor(parent, name, x, y, z)
    o.userData.grip = True
    o.userData.handPose = handPose
    return o

