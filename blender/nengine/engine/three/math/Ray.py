# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Ray.js, shortened to the used part. Do not edit.
import math
from ...js import Base, div, is_nan, number, undefined
from .Vector3 import Vector3

_vector = Vector3()

class Ray(Base):
    def __init__(self, origin=undefined, direction=undefined):
        if origin is undefined:
            origin = Vector3()
        if direction is undefined:
            direction = Vector3(0, 0, -1)
        self.origin = origin

        self.direction = direction

    def set(self, origin=undefined, direction=undefined, *_):
        self.origin.copy(origin)
        self.direction.copy(direction)

        return self

    def copy(self, ray, *_):
        self.origin.copy(ray.origin)
        self.direction.copy(ray.direction)

        return self

    def at(self, t=undefined, target=undefined, *_):
        return target.copy(self.origin).addScaledVector(self.direction, t)

    def lookAt(self, v, *_):
        self.direction.copy(v).sub(self.origin).normalize()

        return self

    def recast(self, t):
        self.origin.copy(self.at(t, _vector))

        return self

    def closestPointToPoint(self, point, target):
        target.subVectors(point, self.origin)

        directionDistance = target.dot(self.direction)

        if directionDistance < 0:
            return target.copy(self.origin)

        return target.copy(self.origin).addScaledVector(self.direction, directionDistance)

    def distanceToPoint(self, point, *_):
        return math.sqrt(self.distanceSqToPoint(point))

    def distanceSqToPoint(self, point):
        directionDistance = _vector.subVectors(point, self.origin).dot(self.direction)

        if directionDistance < 0:
            return self.origin.distanceToSquared(point)

        _vector.copy(self.origin).addScaledVector(self.direction, directionDistance)

        return _vector.distanceToSquared(point)

    def intersectSphere(self, sphere, target):
        if sphere.radius < 0:
            return None

        _vector.subVectors(sphere.center, self.origin)
        tca = _vector.dot(self.direction)
        d2 = _vector.dot(_vector) - tca * tca
        radius2 = sphere.radius * sphere.radius

        if d2 > radius2:
            return None

        thc = math.sqrt(radius2 - d2)

        t0 = tca - thc

        t1 = tca + thc

        if t1 < 0:
            return None

        if t0 < 0:
            return self.at(t1, target)

        return self.at(t0, target)

    def intersectsSphere(self, sphere):
        if sphere.radius < 0:
            return False

        return self.distanceSqToPoint(sphere.center) <= sphere.radius * sphere.radius

    def intersectsPlane(self, plane):
        distToPoint = plane.distanceToPoint(self.origin)

        if distToPoint == 0:
            return True

        denominator = plane.normal.dot(self.direction)

        if denominator * distToPoint < 0:
            return True

        return False

    def intersectBox(self, box, target):
        tmin = tmax = tymin = tymax = tzmin = tzmax = undefined

        invdirx = div(1, self.direction.x)
        invdiry = div(1, self.direction.y)
        invdirz = div(1, self.direction.z)

        origin = self.origin

        if invdirx >= 0:
            tmin = (box.min.x - origin.x) * invdirx
            tmax = (box.max.x - origin.x) * invdirx
        else:
            tmin = (box.max.x - origin.x) * invdirx
            tmax = (box.min.x - origin.x) * invdirx

        if invdiry >= 0:
            tymin = (box.min.y - origin.y) * invdiry
            tymax = (box.max.y - origin.y) * invdiry
        else:
            tymin = (box.max.y - origin.y) * invdiry
            tymax = (box.min.y - origin.y) * invdiry

        if tmin > tymax or tymin > tmax:
            return None

        if tymin > tmin or is_nan(number(tmin)):
            tmin = tymin

        if tymax < tmax or is_nan(number(tmax)):
            tmax = tymax

        if invdirz >= 0:
            tzmin = (box.min.z - origin.z) * invdirz
            tzmax = (box.max.z - origin.z) * invdirz
        else:
            tzmin = (box.max.z - origin.z) * invdirz
            tzmax = (box.min.z - origin.z) * invdirz

        if tmin > tzmax or tzmin > tmax:
            return None

        if tzmin > tmin or tmin != tmin:
            tmin = tzmin

        if tzmax < tmax or tmax != tmax:
            tmax = tzmax

        if tmax < 0:
            return None

        return self.at(tmin if tmin >= 0 else tmax, target)

    def intersectsBox(self, box):
        return self.intersectBox(box, _vector) is not None

    def intersectTriangle(self, a, b, c, backfaceCulling, target):
        origin = self.origin
        direction = self.direction

        dx = direction.x
        dy = direction.y
        dz = direction.z

        aox = a.x - origin.x
        aoy = a.y - origin.y
        aoz = a.z - origin.z
        box = b.x - origin.x
        boy = b.y - origin.y
        boz = b.z - origin.z
        cox = c.x - origin.x
        coy = c.y - origin.y
        coz = c.z - origin.z

        adx = abs(dx)
        ady = abs(dy)
        adz = abs(dz)

        dkx = dky = dkz = undefined
        akx = aky = akz = bkx = bky = bkz = ckx = cky = ckz = undefined

        if adx >= ady and adx >= adz:
            dkz = dx

            akz = aox

            bkz = box

            ckz = cox

            if dx >= 0:
                dkx = dy

                dky = dz
                akx = aoy
                aky = aoz
                bkx = boy
                bky = boz
                ckx = coy
                cky = coz
            else:
                dkx = dz

                dky = dy
                akx = aoz
                aky = aoy
                bkx = boz
                bky = boy
                ckx = coz
                cky = coy
        elif ady >= adz:
            dkz = dy

            akz = aoy

            bkz = boy

            ckz = coy

            if dy >= 0:
                dkx = dz

                dky = dx
                akx = aoz
                aky = aox
                bkx = boz
                bky = box
                ckx = coz
                cky = cox
            else:
                dkx = dx

                dky = dz
                akx = aox
                aky = aoz
                bkx = box
                bky = boz
                ckx = cox
                cky = coz
        else:
            dkz = dz

            akz = aoz

            bkz = boz

            ckz = coz

            if dz >= 0:
                dkx = dx

                dky = dy
                akx = aox
                aky = aoy
                bkx = box
                bky = boy
                ckx = cox
                cky = coy
            else:
                dkx = dy

                dky = dx
                akx = aoy
                aky = aox
                bkx = boy
                bky = box
                ckx = coy
                cky = cox

        if dkz == 0:
            return None

        sx = div(dkx, dkz)
        sy = div(dky, dkz)
        sz = div(1, dkz)

        ax = akx - sx * akz
        ay = aky - sy * akz
        bx = bkx - sx * bkz
        by = bky - sy * bkz
        cx = ckx - sx * ckz
        cy = cky - sy * ckz

        u = cx * by - cy * bx
        v = ax * cy - ay * cx
        w = bx * ay - by * ax

        if backfaceCulling:
            if u < 0 or v < 0 or w < 0:
                return None
        else:
            if (u < 0 or v < 0 or w < 0) and (u > 0 or v > 0 or w > 0):
                return None

        det = u + v + w

        if det == 0:
            return None

        tScaled = sz * (u * akz + v * bkz + w * ckz)

        if tScaled < 0 if det > 0 else tScaled > 0:
            return None

        return self.at(div(tScaled, det), target)

    def applyMatrix4(self, matrix4):
        self.origin.applyMatrix4(matrix4)
        self.direction.transformDirection(matrix4)

        return self

    def equals(self, ray, *_):
        return ray.origin.equals(self.origin) and ray.direction.equals(self.direction)

    def clone(self, *_):
        return type(self)().copy(self)

