# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Frustum.js, shortened to the used part. Do not edit.
from ...js import Base, Error, text, undefined
from ..constants import WebGLCoordinateSystem, WebGPUCoordinateSystem

from .Vector3 import Vector3

from .Plane import Plane

_vector = Vector3()

class Frustum(Base):
    def __init__(self, p0=undefined, p1=undefined, p2=undefined, p3=undefined, p4=undefined, p5=undefined):
        if p0 is undefined:
            p0 = Plane()
        if p1 is undefined:
            p1 = Plane()
        if p2 is undefined:
            p2 = Plane()
        if p3 is undefined:
            p3 = Plane()
        if p4 is undefined:
            p4 = Plane()
        if p5 is undefined:
            p5 = Plane()
        self.planes = [p0, p1, p2, p3, p4, p5]

    def set(self, p0=undefined, p1=undefined, p2=undefined, p3=undefined, p4=undefined, p5=undefined, *_):
        planes = self.planes

        planes[0].copy(p0)
        planes[1].copy(p1)
        planes[2].copy(p2)
        planes[3].copy(p3)
        planes[4].copy(p4)
        planes[5].copy(p5)

        return self

    def copy(self, frustum, *_):
        planes = self.planes

        for i in range(6):
            planes[i].copy(frustum.planes[i])

        return self

    def setFromProjectionMatrix(self, m, coordinateSystem=undefined, reversedDepth=undefined):
        if coordinateSystem is undefined:
            coordinateSystem = WebGLCoordinateSystem
        if reversedDepth is undefined:
            reversedDepth = False
        planes = self.planes
        me = m.elements
        me0 = me[0]
        me1 = me[1]
        me2 = me[2]
        me3 = me[3]
        me4 = me[4]
        me5 = me[5]
        me6 = me[6]
        me7 = me[7]
        me8 = me[8]
        me9 = me[9]
        me10 = me[10]
        me11 = me[11]
        me12 = me[12]
        me13 = me[13]
        me14 = me[14]
        me15 = me[15]

        planes[0].setComponents(me3 - me0, me7 - me4, me11 - me8, me15 - me12).normalize()
        planes[1].setComponents(me3 + me0, me7 + me4, me11 + me8, me15 + me12).normalize()
        planes[2].setComponents(me3 + me1, me7 + me5, me11 + me9, me15 + me13).normalize()
        planes[3].setComponents(me3 - me1, me7 - me5, me11 - me9, me15 - me13).normalize()

        if reversedDepth:
            planes[4].setComponents(me2, me6, me10, me14).normalize()
            planes[5].setComponents(me3 - me2, me7 - me6, me11 - me10, me15 - me14).normalize()
        else:
            planes[4].setComponents(me3 - me2, me7 - me6, me11 - me10, me15 - me14).normalize()

            if coordinateSystem == WebGLCoordinateSystem:
                planes[5].setComponents(me3 + me2, me7 + me6, me11 + me10, me15 + me14).normalize()
            elif coordinateSystem == WebGPUCoordinateSystem:
                planes[5].setComponents(me2, me6, me10, me14).normalize()
            else:
                raise Error("THREE.Frustum.setFromProjectionMatrix(): Invalid coordinate system: "
                    + text(coordinateSystem))

        return self

    def intersectsSphere(self, sphere):
        planes = self.planes
        center = sphere.center
        negRadius = -sphere.radius

        for i in range(6):
            distance = planes[i].distanceToPoint(center)

            if distance < negRadius:
                return False

        return True

    def intersectsBox(self, box):
        planes = self.planes

        for i in range(6):
            plane = planes[i]

            _vector.x = box.max.x if plane.normal.x > 0 else box.min.x
            _vector.y = box.max.y if plane.normal.y > 0 else box.min.y
            _vector.z = box.max.z if plane.normal.z > 0 else box.min.z

            if plane.distanceToPoint(_vector) < 0:
                return False

        return True

    def containsPoint(self, point, *_):
        planes = self.planes

        for i in range(6):
            if planes[i].distanceToPoint(point) < 0:
                return False

        return True

    def clone(self, *_):
        return type(self)().copy(self)

