# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/core/Curve.js, shortened to the used part. Do not edit.
import math
from ....js import Base, Obj, at, div, get, irange, length, put, undefined
from ...math.MathUtils import clamp
from ...math.Vector2 import Vector2
from ...math.Vector3 import Vector3
from ...math.Matrix4 import Matrix4
from ...utils import warn

class Curve(Base):
    def __init__(self):
        self.type = "Curve"

        self.arcLengthDivisions = 200

        self.needsUpdate = False

        self.cacheArcLengths = None

    def getPoint(self, *_):
        warn("Curve: .getPoint() not implemented.")

    def getPointAt(self, u, optionalTarget=undefined):
        t = self.getUtoTmapping(u)
        return self.getPoint(t, optionalTarget)

    def getPoints(self, divisions=undefined):
        if divisions is undefined:
            divisions = 5
        points = []

        for d in irange(0, divisions, last=True):
            points.append(self.getPoint(div(d, divisions)))

        return points

    def getSpacedPoints(self, divisions=undefined):
        if divisions is undefined:
            divisions = 5
        points = []

        for d in irange(0, divisions, last=True):
            points.append(self.getPointAt(div(d, divisions)))

        return points

    def getLength(self):
        lengths = self.getLengths()
        return lengths[length(lengths) - 1]

    def getLengths(self, divisions=undefined):
        if divisions is undefined:
            divisions = self.arcLengthDivisions
        if self.cacheArcLengths and length(self.cacheArcLengths) == divisions + 1 and not self.needsUpdate:
            return self.cacheArcLengths

        self.needsUpdate = False

        cache = []
        current = undefined
        last = self.getPoint(0)
        sum = 0

        cache.append(0)

        for p in irange(1, divisions, last=True):
            current = self.getPoint(div(p, divisions))
            sum += current.distanceTo(last)
            cache.append(sum)
            last = current

        self.cacheArcLengths = cache

        return cache

    def getUtoTmapping(self, u, distance=undefined):
        if distance is undefined:
            distance = None
        arcLengths = self.getLengths()

        i = 0
        il = length(arcLengths)

        targetArcLength = undefined

        if distance:
            targetArcLength = distance
        else:
            targetArcLength = u * at(arcLengths, il - 1)

        low = 0
        high = il - 1
        comparison = undefined

        while low <= high:
            i = math.floor(low + (high - low) / 2)

            comparison = arcLengths[i] - targetArcLength

            if comparison < 0:
                low = i + 1
            elif comparison > 0:
                high = i - 1
            else:
                high = i
                break

        i = high

        if at(arcLengths, i) == targetArcLength:
            return div(i, il - 1)

        lengthBefore = arcLengths[i]
        lengthAfter = at(arcLengths, i + 1)

        segmentLength = lengthAfter - lengthBefore

        segmentFraction = div(targetArcLength - lengthBefore, segmentLength)

        t = div(i + segmentFraction, il - 1)

        return t

    def getTangent(self, t, optionalTarget=undefined):
        delta = 0.0001
        t1 = t - delta
        t2 = t + delta

        if t1 < 0:
            t1 = 0
        if t2 > 1:
            t2 = 1

        pt1 = self.getPoint(t1)
        pt2 = self.getPoint(t2)

        tangent = optionalTarget or (Vector2() if get(pt1, "isVector2") else Vector3())

        tangent.copy(pt2).sub(pt1).normalize()

        return tangent

    def getTangentAt(self, u, optionalTarget=undefined):
        t = self.getUtoTmapping(u)
        return self.getTangent(t, optionalTarget)

    def computeFrenetFrames(self, segments, closed=undefined):
        if closed is undefined:
            closed = False
        normal = Vector3()

        tangents = []
        normals = []
        binormals = []

        vec = Vector3()
        mat = Matrix4()

        for i in irange(0, segments, last=True):
            u = div(i, segments)

            put(tangents, i, self.getTangentAt(u, Vector3()))

        put(normals, 0, Vector3())
        put(binormals, 0, Vector3())
        min_ = 1.7976931348623157e308
        tx = abs(tangents[0].x)
        ty = abs(tangents[0].y)
        tz = abs(tangents[0].z)

        if tx <= min_:
            min_ = tx
            normal.set(1, 0, 0)

        if ty <= min_:
            min_ = ty
            normal.set(0, 1, 0)

        if tz <= min_:
            normal.set(0, 0, 1)

        vec.crossVectors(tangents[0], normal).normalize()

        normals[0].crossVectors(tangents[0], vec)
        binormals[0].crossVectors(tangents[0], normals[0])

        for i in irange(1, segments, last=True):
            put(normals, i, at(normals, i - 1).clone())

            put(binormals, i, at(binormals, i - 1).clone())

            vec.crossVectors(at(tangents, i - 1), tangents[i])

            if vec.length() > 2.0**-52:
                vec.normalize()

                theta = math.acos(clamp(at(tangents, i - 1).dot(tangents[i]), -1, 1))

                normals[i].applyMatrix4(mat.makeRotationAxis(vec, theta))

            binormals[i].crossVectors(tangents[i], normals[i])

        if closed is True:
            theta = math.acos(clamp(normals[0].dot(normals[segments]), -1, 1))
            theta = div(theta, segments)

            if tangents[0].dot(vec.crossVectors(normals[0], normals[segments])) > 0:
                theta = -theta

            for i in irange(1, segments, last=True):
                normals[i].applyMatrix4(mat.makeRotationAxis(tangents[i], theta * i))
                binormals[i].crossVectors(tangents[i], normals[i])

        return Obj(tangents=tangents, normals=normals, binormals=binormals)

    def clone(self, *_):
        return type(self)().copy(self)

    def copy(self, source, *_):
        self.arcLengthDivisions = source.arcLengthDivisions

        self.cacheArcLengths = None

        return self

    def toJSON(self, *_):
        data = Obj(metadata=Obj(version=4.7, type="Curve", generator="Curve.toJSON"))

        data.arcLengthDivisions = self.arcLengthDivisions
        data.type = self.type

        return data

    def fromJSON(self, json, *_):
        self.arcLengthDivisions = json.arcLengthDivisions

        self.cacheArcLengths = None

        return self

