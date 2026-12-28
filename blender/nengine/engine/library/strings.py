# SPDX-License-Identifier: MIT
# Translated from src/library/strings.js. Do not edit.
"""Acoustic string instruments in metres. The neck runs along +Y and the
soundboard faces +Z. By default the lowest point rests on the local floor.
For playing, supply held: true to pivot about the centre of the soundbox.
api.stringPoint(index, u, out) samples a zero-based string in group-local
coordinates from the bridge (u=0) to the far end of the wire (u=1).
api.boardDepth(y) gives the nominal fingerboard Z coordinate for local Y.
Override side, top, binding, board, wire or hardware via options.materials.
"""
import math
from ..js import (Obj, RangeError, at, default, div, from_end, is_finite, is_integer, length as js_length, merge, nil,
    power, rem, take, truthy, undefined)
from ..core.three import THREE
from ..validation.spatial_tags import tagProp
from .common import expose, seat, uid

def finishInstrument(stage, group, options, strings, anchors, info, boardDepth):
    held = bool(options.held)
    originY = 0 if held else -THREE.Box3().setFromObject(group, True).min.y
    if originY:
        for child in group.children:
            child.position.y += originY
    if stage:
        stage.add(group)
    seat(group, options)
    tagProp(group, Obj(id=group.name, instrument=True, held=held, dynamic=held))

    # Sample the actual wire segment, including the taper between bridge and nut.
    def stringPoint(index, u, out, *_):
        if not is_integer(index) or index < 0 or index >= js_length(strings):
            raise RangeError("String index is out of range")
        if not is_finite(u) or u < 0 or u > 1:
            raise RangeError("String position must lie in [0, 1]")
        src = strings[index]
        start, stop = src.start, src.stop
        out.lerpVectors(start, stop, u)
        out.y += originY
        return out

    api = Obj(stringPoint=stringPoint, boardDepth=lambda y, *_: boardDepth(y - originY))
    info.bridgeY += originY
    info.nutY += originY
    info.fingerboardEnd += originY
    return expose(group, api, anchors, merge(info, originY=originY, stringCount=js_length(strings)))

def addString(K, parent, material, strings, start, stop, radius):
    strings.append(Obj(start=THREE.Vector3(*start), stop=THREE.Vector3(*stop)))
    K.rod(parent, material, start, stop, radius, 6).name = f"String {len(strings)}"

bassEndpinLength = 0.706
bassBridge = -0.062
bassNut = 0.976
fingerboardEnd = 0.196

# The back and ribs are one carved shell. Keep both waists concave around the bridge.
def bassOutline():
    side = [[0.054, 0.54, 0.098, 0.462, 0.166, 0.43], [0.243, 0.39, 0.247, 0.353, 0.247, 0.286], [0.246, 0.215, 0.199,
        0.183, 0.212, 0.162], [0.164, 0.136, 0.163, -0.036, 0.22, -0.089], [0.217, -0.126, 0.325, -0.156, 0.325,
        -0.295], [0.325, -0.475, 0.195, -0.54, 0, -0.54]]
    shape = THREE.Shape()
    shape.moveTo(0, 0.54)
    for segment in side:
        shape.bezierCurveTo(*segment)
    for i in range(len(side) - 1, -1, -1):
        a, b, c, d = take(side[i], 4)
        previous = at(side, i - 1)
        shape.bezierCurveTo(-c, d, -a, b, -previous[4] if truthy(previous) else 0, at(previous,
            5) if truthy(previous) else 0.54)
    shape.closePath()
    return shape

def createUprightBass(K, stage, options=undefined):
    """Three-quarter upright bass with a fixed endpin, sloping fingerboard and four strings."""
    if options is undefined:
        options = Obj()
    name = uid("UprightBass", options.name)
    parent = K.dynamic(None, name) if options.held else K.anchor(None, name)
    materials = default(options.materials, Obj())
    strings = []
    maple = K.m.walnut if nil(materials.side) else materials.side
    spruce = K.m.oak if nil(materials.top) else materials.top
    edge = K.m.brass if nil(materials.binding) else materials.binding
    ebony = K.m.recess if nil(materials.board) else materials.board
    wire = K.m.steel if nil(materials.wire) else materials.wire
    brass = K.m.brass if nil(materials.hardware) else materials.hardware
    shell = bassOutline()
    K.carve(parent, maple, shell, 0.19, 0.005, 0, 0, -0.095).name = "Body"
    K.carve(parent, edge, shell, 0.006, 0.003, 0, 0, 0.099)
    K.carve(parent, spruce, shell, 0.004, 0.002, 0, 0, 0.106).scale.set(0.98, 0.987, 1)

    def boardZ(y, *_):
        return 0.181 - 0.043 * (y - fingerboardEnd)
    board = THREE.Shape()
    board.moveTo(-0.046, fingerboardEnd)
    board.lineTo(-0.024, bassNut)
    board.lineTo(0.024, bassNut)
    board.lineTo(0.046, fingerboardEnd)
    board.closePath()
    length = bassNut - 0.48
    neck = K.cyl(parent, maple, 0, 0.48 + length / 2, boardZ(0.48 + length / 2) - 0.037, 0.032, length, 22, 0.023)
    neck.rotation.x = -math.atan(0.043)
    neck.name = "Neck"
    fingerboard = K.carve(parent, ebony, board, 0.018, 0.002, 0, 0, boardZ(0) - 0.021)
    fingerboard.rotation.x = -math.atan(0.043)
    fingerboard.name = "Fingerboard"
    K.egg(parent, maple, 0, 0.49, 0.113, 0.036, 0.078, 0.048)
    K.roundedBox(parent, ebony, 0, bassNut, boardZ(bassNut), 0.049, 0.009, 0.009)

    # Slotted pegbox and two cheeks of the volute.
    scroll = K.group(parent, 0, bassNut, boardZ(bassNut) - 0.026)
    scroll.rotation.x = -0.29
    K.roundedBox(scroll, maple, 0, 0.088, -0.012, 0.054, 0.19, 0.048)
    K.roundedBox(scroll, ebony, 0, 0.093, 0.012, 0.034, 0.138, 0.006)
    K.egg(scroll, maple, 0, 0.198, 0.001, 0.036, 0.045, 0.045)
    for side in [-1, 1]:
        spiral = []
        for i in range(24 + 1):
            phase = math.pi * i / 8
            radius = 0.037 - 0.0013 * i
            spiral.append([side * 0.032, 0.198 + radius * math.cos(phase), 0.001 + radius * math.sin(phase)])
        K.pipe(scroll, edge, spiral, 0.005, 7, False, 32)
        for i in range(2):
            y = 0.041 + 0.066 * i + (0.028 if side > 0 else 0)
            K.rod(scroll, brass, [-0.031, y, 0], [0.031, y, 0], 0.008)
            K.rod(scroll, brass, [side * 0.029, y, 0], [side * 0.057, y, -0.004], 0.004)
            K.egg(scroll, brass, side * 0.059, y, -0.004, 0.008, 0.016, 0.011)
        x = side * 0.128
        path = [[x + side * 0.015, 0.063, 0.115], [x - side * 0.002, 0.059, 0.115], [x - side * 0.003, 0.022, 0.115],
            [x, -0.038, 0.115], [x + side * 0.018, -0.092, 0.115], [x + side * 0.023, -0.122, 0.115], [x + side * 0.004,
            -0.129, 0.115]]
        K.pipe(parent, ebony, path, 0.006, 7)
        for pt in [path[0], from_end(path, -1)]:
            K.egg(parent, ebony, *pt, 0.011, 0.011, 0.005)
        K.rod(parent, ebony, [x - side * 0.014, -0.044, 0.115], [x + side * 0.014, -0.044, 0.115], 0.003)

    bridge = THREE.Shape()
    bridge.moveTo(-0.072, 0)
    bridge.lineTo(-0.057, 0.058)
    bridge.quadraticCurveTo(0, 0.078, 0.057, 0.058)
    bridge.lineTo(0.072, 0)
    bridge.lineTo(0.044, 0)
    bridge.bezierCurveTo(0.043, 0.044, -0.043, 0.044, -0.044, 0)
    bridge.closePath()
    saddle = K.carve(parent, edge, bridge, 0.012, 0.002, 0, bassBridge + 0.006, 0.112)
    saddle.rotation.x = math.pi / 2
    saddle.name = "Bridge"
    K.roundedBox(parent, ebony, 0, bassBridge, 0.188, 0.117, 0.016, 0.027)
    tail = THREE.Shape()
    tail.moveTo(-0.053, -0.269)
    tail.quadraticCurveTo(0, -0.249, 0.053, -0.269)
    tail.lineTo(0.023, -0.477)
    tail.lineTo(-0.023, -0.477)
    tail.closePath()
    K.carve(parent, ebony, tail, 0.017, 0.004, 0, 0, 0.13)
    K.pipe(parent, ebony, [[-0.012, -0.47, 0.139], [0, -0.55, 0.103], [0, -0.55, 0]], 0.006)
    for i in range(4):
        x = (i - 1.5) * 0.026
        start = [x, bassBridge, 0.202 - 0.003 * abs(i - 1.5)]
        stop = [x * 0.465, bassNut, boardZ(bassNut) + 0.005]
        K.rod(parent, wire, [x, -0.277, 0.152], start, 0.0012, 6)
        addString(K, parent, wire, strings, start, stop, 0.0012)
        K.rod(scroll, wire, [stop[0], 0, 0.031], [stop[0] * 0.77, 0.041 + i * 0.032, 0.013], 0.0012, 6)
    K.cyl(parent, ebony, 0, -0.548, 0, 0.023, 0.034)
    K.rod(parent, wire, [0, -0.554, 0], [0, -bassEndpinLength + 0.006, 0], 0.007)
    K.egg(parent, ebony, 0, -bassEndpinLength + 0.009, 0, 0.013, 0.009, 0.013).name = "Endpin"
    endpin = K.anchor(parent, "EndpinContact", 0, -bassEndpinLength, 0)
    return finishInstrument(stage, parent, options, strings, Obj(fingerboard=fingerboard, bridge=saddle, endpin=endpin,
        scroll=scroll), Obj(bridgeY=bassBridge, nutY=bassNut, fingerboardEnd=fingerboardEnd,
        endpinLength=bassEndpinLength), boardZ)

def acousticOutline(width, length):
    shape = THREE.Shape()
    shoulder = 0.43
    waist = 0.31
    shape.moveTo(0, 0.5 * length)
    for side in [1, -1]:
        def x(fraction):
            return fraction * side * width
        def y(fraction):
            return fraction * side * length
        if side == 1:
            shape.bezierCurveTo(x(0.28), y(0.53), x(shoulder), y(0.39), x(shoulder), y(0.22))
            shape.bezierCurveTo(x(shoulder), y(0.12), x(waist), y(0.08), x(waist), y(-0.03))
            shape.bezierCurveTo(x(waist), y(-0.12), x(0.51), y(-0.14), x(0.5), y(-0.3))
            shape.bezierCurveTo(x(0.5), y(-0.45), x(0.3), y(-0.5), 0, y(-0.5))
        else:
            shape.bezierCurveTo(x(0.3), y(0.5), x(0.5), y(0.45), x(0.5), y(0.3))
            shape.bezierCurveTo(x(0.51), y(0.14), x(waist), y(0.12), x(waist), y(0.03))
            shape.bezierCurveTo(x(waist), y(-0.08), x(shoulder), y(-0.12), x(shoulder), y(-0.22))
            shape.bezierCurveTo(x(shoulder), y(-0.39), x(0.28), y(-0.53), 0, y(-0.5))
    shape.closePath()
    return shape

def createParlorGuitar(K, stage, options=undefined):
    """Six-string parlor guitar, with a neck, soundhole, rosette and fourteen frets."""
    if options is undefined:
        options = Obj()
    name = uid("ParlorGuitar", options.name)
    parent = K.dynamic(None, name) if options.held else K.anchor(None, name)
    materials = default(options.materials, Obj())
    strings = []
    mat = Obj(side=K.m.walnut if nil(materials.side) else materials.side, top=K.m.oak if nil(materials.top)
        else materials.top, binding=K.m.brass if nil(materials.binding) else materials.binding,
        board=K.m.recess if nil(materials.board) else materials.board, metal=K.m.steel if nil(materials.hardware)
        else materials.hardware)
    width = 0.335
    length = 0.435
    depth = 0.077
    bodyZ = -depth / 2
    faceZ = depth / 2
    K.carve(parent, mat.side, acousticOutline(width, length), depth, 0.005, 0, 0, bodyZ).name = "Body"
    K.carve(parent, mat.binding, acousticOutline(width * 0.993, length * 0.996), 0.003, 0.0015, 0, 0, faceZ + 0.006)
    K.carve(parent, mat.top, acousticOutline(width * 0.971, length * 0.983), 0.003, 0.0015, 0, 0, faceZ + 0.011)

    boardY = 0.315
    boardLength = 0.47
    headY = boardY + boardLength / 2 + 0.051
    bridgeY = -0.15
    bridgeZ = faceZ + 0.029
    boardZ = faceZ + 0.026
    K.roundedBox(parent, mat.side, 0, boardY + 0.073, boardZ - 0.018, 0.038, boardLength, 0.027)
    fingerboard = K.roundedBox(parent, mat.board, 0, boardY, boardZ, 0.047, boardLength, 0.014)
    fingerboard.name = "Fingerboard"
    K.roundedBox(parent, mat.side, 0, headY, boardZ - 0.012, 0.071, 0.107, 0.033)
    bridge = K.roundedBox(parent, mat.board, 0, bridgeY, bridgeZ - 0.011, 0.116, 0.024, 0.016)

    hole = K.cyl(parent, mat.board, 0, 0.036, faceZ + 0.017, 0.049, 0.003, 32)
    hole.rotation.x = math.pi / 2
    inlay = K.ring(parent, mat.binding, 0, 0.036, faceZ + 0.018, 0.055, 0.002, 32)
    inlay.rotation.x = 0
    nut = boardY + boardLength / 2
    for fret in range(1, 14 + 1):
        y = nut - (nut - bridgeY) * (1 - power(2, -fret / 12))
        K.box(parent, mat.metal, 0, y, boardZ + 0.008, 0.046, 0.002, 0.002)
    count = 6
    for index in range(count):
        x = (index - div(count - 1, 2)) * 0.0069
        tunerSide = -1 if index < count / 2 else 1
        tunerY = headY + (rem(index, count / 2) - 1) * 0.028
        addString(K, parent, mat.metal if nil(materials.wire) else materials.wire, strings, [x, bridgeY,
            bridgeZ + 0.001], [x * 0.82, tunerY, boardZ + 0.011], 0.00085)
        K.box(parent, mat.metal, tunerSide * 0.046, tunerY, boardZ - 0.012, 0.023, 0.013, 0.013)

    return finishInstrument(stage, parent, options, strings, Obj(fingerboard=fingerboard, bridge=bridge,
        soundhole=hole), Obj(nutY=nut, bridgeY=bridgeY, bridgeZ=bridgeZ, boardZ=boardZ,
        fingerboardEnd=boardY - boardLength / 2), lambda *_: boardZ)

