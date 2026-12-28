# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/geometries/ExtrudeGeometry.js, shortened to the used part. Do not edit.
import math
from ...js import (Obj, assign, at, concat, div, for_each, get, irange, length, put, rem, reverse as js_reverse, sign,
    splice, undefined, whole)
from ..core.BufferGeometry import BufferGeometry
from ..core.BufferAttribute import Float32BufferAttribute
from ..extras.curves import Curves
from ..math.Vector2 import Vector2
from ..math.Vector3 import Vector3
from ..extras.core.Shape import Shape
from ..extras.ShapeUtils import ShapeUtils
from ..utils import error

def toJSON(shapes=undefined, options=undefined, data=undefined):
    data.shapes = []

    if isinstance(shapes, list):
        i = 0
        l = len(shapes)
        while i < l:
            shape = shapes[i]

            data.shapes.append(shape.uuid)
            i += 1
    else:
        data.shapes.append(get(shapes, "uuid"))

    data.options = assign(Obj(), options)

    if options.extrudePath is not undefined:
        data.options.extrudePath = options.extrudePath.toJSON()

    return data

class ExtrudeGeometry(BufferGeometry):
    def __init__(self, shapes=undefined, options=undefined):
        if shapes is undefined:
            shapes = Shape([Vector2(0.5, 0.5), Vector2(-0.5, 0.5), Vector2(-0.5, -0.5), Vector2(0.5, -0.5)])
        if options is undefined:
            options = Obj()
        super().__init__()

        self.type = "ExtrudeGeometry"

        self.parameters = Obj(shapes=shapes, options=options)

        shapes = shapes if isinstance(shapes, list) else [shapes]

        scope = self

        verticesArray = []
        uvArray = []

        def addShape(shape):
            placeholder = []

            curveSegments = options.curveSegments if options.curveSegments is not undefined else 12
            steps = options.steps if options.steps is not undefined else 1
            depth = options.depth if options.depth is not undefined else 1

            bevelEnabled = options.bevelEnabled if options.bevelEnabled is not undefined else True
            bevelThickness = options.bevelThickness if options.bevelThickness is not undefined else 0.2
            bevelSize = options.bevelSize if options.bevelSize is not undefined else bevelThickness - 0.1
            bevelOffset = options.bevelOffset if options.bevelOffset is not undefined else 0
            bevelSegments = options.bevelSegments if options.bevelSegments is not undefined else 3

            extrudePath = options.extrudePath

            uvgen = options.UVGenerator if options.UVGenerator is not undefined else WorldUVGenerator

            extrudePts = undefined
            extrudeByPath = False
            splineTube = binormal = normal = position2 = undefined

            if extrudePath:
                extrudePts = extrudePath.getSpacedPoints(steps)

                extrudeByPath = True
                bevelEnabled = False

                isClosed = extrudePath.closed if get(extrudePath, "isCatmullRomCurve3") else False

                splineTube = extrudePath.computeFrenetFrames(steps, isClosed)

                binormal = Vector3()
                normal = Vector3()
                position2 = Vector3()

            if not bevelEnabled:
                bevelSegments = 0
                bevelThickness = 0
                bevelSize = 0
                bevelOffset = 0

            shapePoints = shape.extractPoints(curveSegments)

            vertices = shapePoints.shape
            holes = shapePoints.holes

            reverse = not ShapeUtils.isClockWise(vertices)

            if reverse:
                vertices = js_reverse(vertices)

                h = 0
                hl = len(holes)
                while h < hl:
                    ahole = holes[h]

                    if ShapeUtils.isClockWise(ahole):
                        holes[h] = js_reverse(ahole)
                    h += 1

            def mergeOverlappingPoints(points, *_):
                THRESHOLD = 1e-10
                THRESHOLD_SQ = THRESHOLD * THRESHOLD
                prevPos = points[0]
                i = 1
                while i <= len(points):
                    currentIndex = rem(i, len(points))
                    currentPos = points[currentIndex]
                    dx = currentPos.x - prevPos.x
                    dy = currentPos.y - prevPos.y
                    distSq = dx * dx + dy * dy

                    scalingFactorSqrt = max(abs(currentPos.x), abs(currentPos.y), abs(prevPos.x), abs(prevPos.y))
                    thresholdSqScaled = THRESHOLD_SQ * scalingFactorSqrt * scalingFactorSqrt
                    if distSq <= thresholdSqScaled:
                        splice(points, currentIndex, 1)
                        i -= 1
                        i += 1
                        continue

                    prevPos = currentPos
                    i += 1

            mergeOverlappingPoints(vertices)
            for_each(holes, mergeOverlappingPoints)

            numHoles = len(holes)

            contour = vertices

            for h in range(numHoles):
                ahole = holes[h]

                vertices = concat(vertices, ahole)

            def scalePt2(pt, vec, size):
                if not vec:
                    error("ExtrudeGeometry: vec does not exist")

                return pt.clone().addScaledVector(vec, size)

            vlen = len(vertices)

            def getBevelVec(inPt, inPrev, inNext):
                v_trans_x = v_trans_y = shrink_by = undefined

                v_prev_x = inPt.x - inPrev.x
                v_prev_y = inPt.y - inPrev.y
                v_next_x = inNext.x - inPt.x
                v_next_y = inNext.y - inPt.y

                v_prev_lensq = v_prev_x * v_prev_x + v_prev_y * v_prev_y

                collinear0 = v_prev_x * v_next_y - v_prev_y * v_next_x

                if abs(collinear0) > 2.0**-52:
                    v_prev_len = math.sqrt(v_prev_lensq)
                    v_next_len = math.sqrt(v_next_x * v_next_x + v_next_y * v_next_y)

                    ptPrevShift_x = inPrev.x - div(v_prev_y, v_prev_len)
                    ptPrevShift_y = inPrev.y + div(v_prev_x, v_prev_len)

                    ptNextShift_x = inNext.x - div(v_next_y, v_next_len)
                    ptNextShift_y = inNext.y + div(v_next_x, v_next_len)

                    sf = div((ptNextShift_x - ptPrevShift_x) * v_next_y - (ptNextShift_y - ptPrevShift_y) * v_next_x,
                        v_prev_x * v_next_y - v_prev_y * v_next_x)

                    v_trans_x = ptPrevShift_x + v_prev_x * sf - inPt.x
                    v_trans_y = ptPrevShift_y + v_prev_y * sf - inPt.y

                    v_trans_lensq = v_trans_x * v_trans_x + v_trans_y * v_trans_y
                    if v_trans_lensq <= 2:
                        return Vector2(v_trans_x, v_trans_y)
                    else:
                        shrink_by = math.sqrt(v_trans_lensq / 2)
                else:
                    direction_eq = False

                    if v_prev_x > 2.0**-52:
                        if v_next_x > 2.0**-52:
                            direction_eq = True
                    else:
                        if v_prev_x < -2.0**-52:
                            if v_next_x < -2.0**-52:
                                direction_eq = True
                        else:
                            if sign(v_prev_y) == sign(v_next_y):
                                direction_eq = True

                    if direction_eq:
                        v_trans_x = -v_prev_y
                        v_trans_y = v_prev_x
                        shrink_by = math.sqrt(v_prev_lensq)
                    else:
                        v_trans_x = v_prev_x
                        v_trans_y = v_prev_y
                        shrink_by = math.sqrt(v_prev_lensq / 2)

                return Vector2(div(v_trans_x, shrink_by), div(v_trans_y, shrink_by))

            contourMovements = []

            i = 0
            il = len(contour)
            j = il - 1
            k = i + 1
            while i < il:
                if j == il:
                    j = 0
                if k == il:
                    k = 0

                put(contourMovements, i, getBevelVec(contour[i], contour[j], contour[k]))
                i += 1
                j += 1
                k += 1

            holesMovements = []
            oneHoleMovements = undefined
            verticesMovements = concat(contourMovements)

            h = 0
            hl = numHoles
            while h < hl:
                ahole = holes[h]

                oneHoleMovements = []

                i = 0
                il = len(ahole)
                j = il - 1
                k = i + 1
                while i < il:
                    if j == il:
                        j = 0
                    if k == il:
                        k = 0

                    put(oneHoleMovements, i, getBevelVec(ahole[i], ahole[j], ahole[k]))
                    i += 1
                    j += 1
                    k += 1

                holesMovements.append(oneHoleMovements)
                verticesMovements = concat(verticesMovements, oneHoleMovements)
                h += 1

            faces = undefined

            def v(x=undefined, y=undefined, z=undefined):
                placeholder.append(x)
                placeholder.append(y)
                placeholder.append(z)

            if bevelSegments == 0:
                faces = ShapeUtils.triangulateShape(contour, holes)
            else:
                contractedContourVertices = []
                expandedHoleVertices = []

                for b in irange(bevelSegments):
                    t = div(b, bevelSegments)
                    z = bevelThickness * math.cos(t * math.pi / 2)
                    bs_2 = bevelSize * math.sin(t * math.pi / 2) + bevelOffset

                    i = 0
                    il = len(contour)
                    while i < il:
                        vert = scalePt2(contour[i], contourMovements[i], bs_2)

                        v(vert.x, vert.y, -z)
                        if t == 0:
                            contractedContourVertices.append(vert)
                        i += 1

                    h = 0
                    hl = numHoles
                    while h < hl:
                        ahole = holes[h]
                        oneHoleMovements = holesMovements[h]
                        oneHoleVertices = []
                        i = 0
                        il = len(ahole)
                        while i < il:
                            vert = scalePt2(ahole[i], oneHoleMovements[i], bs_2)

                            v(vert.x, vert.y, -z)
                            if t == 0:
                                oneHoleVertices.append(vert)
                            i += 1

                        if t == 0:
                            expandedHoleVertices.append(oneHoleVertices)
                        h += 1

                faces = ShapeUtils.triangulateShape(contractedContourVertices, expandedHoleVertices)

            flen = len(faces)

            bs = bevelSize + bevelOffset

            for i in range(vlen):
                vert = scalePt2(vertices[i], verticesMovements[i], bs) if bevelEnabled else vertices[i]

                if not extrudeByPath:
                    v(vert.x, vert.y, 0)
                else:
                    normal.copy(splineTube.normals[0]).multiplyScalar(vert.x)
                    binormal.copy(splineTube.binormals[0]).multiplyScalar(vert.y)

                    position2.copy(extrudePts[0]).add(normal).add(binormal)

                    v(position2.x, position2.y, position2.z)

            for s in irange(1, steps, last=True):
                for i in range(vlen):
                    vert = scalePt2(vertices[i], verticesMovements[i], bs) if bevelEnabled else vertices[i]

                    if not extrudeByPath:
                        v(vert.x, vert.y, div(depth, steps) * s)
                    else:
                        normal.copy(splineTube.normals[s]).multiplyScalar(vert.x)
                        binormal.copy(splineTube.binormals[s]).multiplyScalar(vert.y)

                        position2.copy(extrudePts[s]).add(normal).add(binormal)

                        v(position2.x, position2.y, position2.z)

            b = bevelSegments - 1
            while b >= 0:
                t = div(b, bevelSegments)
                z = bevelThickness * math.cos(t * math.pi / 2)
                bs_2 = bevelSize * math.sin(t * math.pi / 2) + bevelOffset

                i = 0
                il = len(contour)
                while i < il:
                    vert = scalePt2(contour[i], contourMovements[i], bs_2)
                    v(vert.x, vert.y, depth + z)
                    i += 1

                h = 0
                hl = len(holes)
                while h < hl:
                    ahole = holes[h]
                    oneHoleMovements = holesMovements[h]

                    i = 0
                    il = len(ahole)
                    while i < il:
                        vert = scalePt2(ahole[i], oneHoleMovements[i], bs_2)

                        if not extrudeByPath:
                            v(vert.x, vert.y, depth + z)
                        else:
                            v(vert.x, vert.y + at(extrudePts, steps - 1).y, at(extrudePts, steps - 1).x + z)
                        i += 1
                    h += 1
                b -= 1

            def buildLidFaces():
                start = whole(len(verticesArray) / 3)

                if bevelEnabled:
                    layer = 0
                    offset = vlen * layer

                    for i in range(flen):
                        face = faces[i]
                        f3(face[2] + offset, face[1] + offset, face[0] + offset)

                    layer = steps + bevelSegments * 2
                    offset = vlen * layer

                    for i in range(flen):
                        face = faces[i]
                        f3(face[0] + offset, face[1] + offset, face[2] + offset)
                else:
                    for i in range(flen):
                        face = faces[i]
                        f3(face[2], face[1], face[0])

                    for i in range(flen):
                        face = faces[i]
                        f3(face[0] + vlen * steps, face[1] + vlen * steps, face[2] + vlen * steps)

                scope.addGroup(start, whole(len(verticesArray) / 3) - start, 0)

            def f3(a, b, c):
                addVertex(a)
                addVertex(b)
                addVertex(c)

                nextIndex = whole(len(verticesArray) / 3)
                uvs = uvgen.generateTopUV(scope, verticesArray, nextIndex - 3, nextIndex - 2, nextIndex - 1)

                addUV(uvs[0])
                addUV(uvs[1])
                addUV(uvs[2])

            def addVertex(index):
                verticesArray.append(placeholder[index * 3 + 0])
                verticesArray.append(placeholder[index * 3 + 1])
                verticesArray.append(placeholder[index * 3 + 2])

            def addUV(vector2):
                uvArray.append(vector2.x)
                uvArray.append(vector2.y)

            buildLidFaces()

            def buildSideFaces():
                start = whole(len(verticesArray) / 3)
                layeroffset = 0
                sidewalls(contour, layeroffset)
                layeroffset += len(contour)

                h = 0
                hl = len(holes)
                while h < hl:
                    ahole = holes[h]
                    sidewalls(ahole, layeroffset)

                    layeroffset += length(ahole)
                    h += 1

                scope.addGroup(start, whole(len(verticesArray) / 3) - start, 1)

            def sidewalls(contour, layeroffset):
                i = length(contour)

                while (i := i - 1) >= 0:
                    j = i
                    k = i - 1
                    if k < 0:
                        k = length(contour) - 1

                    s = 0
                    sl = steps + bevelSegments * 2
                    while s < sl:
                        slen1 = vlen * s
                        slen2 = vlen * (s + 1)

                        a = layeroffset + j + slen1
                        b = layeroffset + k + slen1
                        c = layeroffset + k + slen2
                        d = layeroffset + j + slen2

                        f4(a, b, c, d)
                        s += 1

            def f4(a, b, c, d):
                addVertex(a)
                addVertex(b)
                addVertex(d)

                addVertex(b)
                addVertex(c)
                addVertex(d)

                nextIndex = whole(len(verticesArray) / 3)
                uvs = uvgen.generateSideWallUV(scope, verticesArray, nextIndex - 6, nextIndex - 3, nextIndex - 2,
                    nextIndex - 1)

                addUV(uvs[0])
                addUV(uvs[1])
                addUV(uvs[3])

                addUV(uvs[1])
                addUV(uvs[2])
                addUV(uvs[3])

            buildSideFaces()

        i = 0
        l = len(shapes)
        while i < l:
            shape = shapes[i]
            addShape(shape)
            i += 1

        self.setAttribute("position", Float32BufferAttribute(verticesArray, 3))
        self.setAttribute("uv", Float32BufferAttribute(uvArray, 2))

        self.computeVertexNormals()

    def copy(self, source, *_):
        super().copy(source)

        self.parameters = assign(Obj(), source.parameters)

        return self

    def toJSON(self, *_):
        data = super().toJSON()

        shapes = self.parameters.shapes
        options = self.parameters.options

        return toJSON(shapes, options, data)

    @staticmethod
    def fromJSON(data, shapes=undefined, *_):
        geometryShapes = []

        j = 0
        jl = length(data.shapes)
        while j < jl:
            shape = at(shapes, data.shapes[j])

            geometryShapes.append(shape)
            j += 1

        extrudePath = data.options.extrudePath

        if extrudePath is not undefined:
            data.options.extrudePath = getattr(Curves, extrudePath.type)().fromJSON(extrudePath)

        return ExtrudeGeometry(geometryShapes, data.options)

def generateTopUV(geometry, vertices, indexA, indexB, indexC, *_):
    a_x = vertices[indexA * 3]
    a_y = vertices[indexA * 3 + 1]
    b_x = vertices[indexB * 3]
    b_y = vertices[indexB * 3 + 1]
    c_x = vertices[indexC * 3]
    c_y = vertices[indexC * 3 + 1]

    return [Vector2(a_x, a_y), Vector2(b_x, b_y), Vector2(c_x, c_y)]

def generateSideWallUV(geometry, vertices, indexA, indexB, indexC, indexD, *_):
    a_x = vertices[indexA * 3]
    a_y = vertices[indexA * 3 + 1]
    a_z = vertices[indexA * 3 + 2]
    b_x = vertices[indexB * 3]
    b_y = vertices[indexB * 3 + 1]
    b_z = vertices[indexB * 3 + 2]
    c_x = vertices[indexC * 3]
    c_y = vertices[indexC * 3 + 1]
    c_z = vertices[indexC * 3 + 2]
    d_x = vertices[indexD * 3]
    d_y = vertices[indexD * 3 + 1]
    d_z = vertices[indexD * 3 + 2]

    if abs(a_y - b_y) < abs(a_x - b_x):
        return [Vector2(a_x, 1 - a_z), Vector2(b_x, 1 - b_z), Vector2(c_x, 1 - c_z), Vector2(d_x, 1 - d_z)]
    else:
        return [Vector2(a_y, 1 - a_z), Vector2(b_y, 1 - b_z), Vector2(c_y, 1 - c_z), Vector2(d_y, 1 - d_z)]
WorldUVGenerator = Obj(generateTopUV=generateTopUV, generateSideWallUV=generateSideWallUV)
