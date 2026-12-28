# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/objects/Mesh.js, shortened to the used part. Do not edit.
import math
from ...js import Obj, assign, at, keys as js_keys, slice_of, text, truthy, undefined
from ..math.Vector3 import Vector3
from ..math.Vector2 import Vector2
from ..math.Sphere import Sphere
from ..math.Ray import Ray
from ..math.Matrix4 import Matrix4
from ..core.Object3D import Object3D
from ..math.Triangle import Triangle
from ..constants import BackSide, FrontSide
from ..materials.MeshBasicMaterial import MeshBasicMaterial
from ..core.BufferGeometry import BufferGeometry

_inverseMatrix = Matrix4()
_ray = Ray()
_sphere = Sphere()
_sphereHitAt = Vector3()

_vA = Vector3()
_vB = Vector3()
_vC = Vector3()

_tempA = Vector3()
_morphA = Vector3()

_intersectionPoint = Vector3()
_intersectionPointWorld = Vector3()

def checkGeometryIntersection(object_, material, raycaster, ray, uv, uv1, normal, a, b, c):
    object_.getVertexPosition(a, _vA)
    object_.getVertexPosition(b, _vB)
    object_.getVertexPosition(c, _vC)

    intersection = checkIntersection(object_, material, raycaster, ray, _vA, _vB, _vC, _intersectionPoint)

    if intersection:
        barycoord = Vector3()
        Triangle.getBarycoord(_intersectionPoint, _vA, _vB, _vC, barycoord)

        if uv:
            intersection.uv = Triangle.getInterpolatedAttribute(uv, a, b, c, barycoord, Vector2())

        if uv1:
            intersection.uv1 = Triangle.getInterpolatedAttribute(uv1, a, b, c, barycoord, Vector2())

        if normal:
            intersection.normal = Triangle.getInterpolatedAttribute(normal, a, b, c, barycoord, Vector3())

            if intersection.normal.dot(ray.direction) > 0:
                intersection.normal.multiplyScalar(-1)

        face = Obj(a=a, b=b, c=c, normal=Vector3(), materialIndex=0)

        Triangle.getNormal(_vA, _vB, _vC, face.normal)

        intersection.face = face
        intersection.barycoord = barycoord

    return intersection

def checkIntersection(object_, material, raycaster, ray, pA, pB, pC, point):
    intersect = undefined

    if material.side == BackSide:
        intersect = ray.intersectTriangle(pC, pB, pA, True, point)
    else:
        intersect = ray.intersectTriangle(pA, pB, pC, material.side == FrontSide, point)

    if intersect is None:
        return None

    _intersectionPointWorld.copy(point)
    _intersectionPointWorld.applyMatrix4(object_.matrixWorld)

    distance = raycaster.ray.origin.distanceTo(_intersectionPointWorld)

    if distance < raycaster.near or distance > raycaster.far:
        return None

    return Obj(distance=distance, point=_intersectionPointWorld.clone(), object=object_)

class Mesh(Object3D):
    def __init__(self, geometry=undefined, material=undefined):
        if geometry is undefined:
            geometry = BufferGeometry()
        if material is undefined:
            material = MeshBasicMaterial()
        super().__init__()

        self.isMesh = True

        self.type = "Mesh"

        self.geometry = geometry

        self.material = material

        self.morphTargetDictionary = undefined

        self.morphTargetInfluences = undefined

        self.count = 1

        self.updateMorphTargets()

    def copy(self, source, recursive=undefined):
        super().copy(source, recursive)

        if source.morphTargetInfluences is not undefined:
            self.morphTargetInfluences = slice_of(source.morphTargetInfluences)
        else:
            self.morphTargetInfluences = undefined

        if source.morphTargetDictionary is not undefined:
            self.morphTargetDictionary = assign(Obj(), source.morphTargetDictionary)
        else:
            self.morphTargetDictionary = undefined

        self.material = slice_of(source.material) if isinstance(source.material, list) else source.material
        self.geometry = source.geometry

        return self

    def updateMorphTargets(self):
        geometry = self.geometry

        morphAttributes = geometry.morphAttributes
        keys = js_keys(morphAttributes)

        if len(keys) > 0:
            morphAttribute = at(morphAttributes, at(keys, 0))

            if morphAttribute is not undefined:
                self.morphTargetInfluences = []
                self.morphTargetDictionary = Obj()

                m = 0
                ml = len(morphAttribute)
                while m < ml:
                    name = morphAttribute[m].name if truthy(morphAttribute[m].name) else text(m)

                    self.morphTargetInfluences.append(0)
                    self.morphTargetDictionary[name] = m
                    m += 1

    def getVertexPosition(self, index, target):
        geometry = self.geometry
        position = geometry.attributes.position
        morphPosition = geometry.morphAttributes.position
        morphTargetsRelative = geometry.morphTargetsRelative

        target.fromBufferAttribute(position, index)

        morphInfluences = self.morphTargetInfluences

        if truthy(morphPosition) and truthy(morphInfluences):
            _morphA.set(0, 0, 0)

            i = 0
            il = len(morphPosition)
            while i < il:
                influence = morphInfluences[i]
                morphAttribute = morphPosition[i]

                if influence == 0:
                    i += 1
                    continue

                _tempA.fromBufferAttribute(morphAttribute, index)

                if morphTargetsRelative:
                    _morphA.addScaledVector(_tempA, influence)
                else:
                    _morphA.addScaledVector(_tempA.sub(target), influence)
                i += 1

            target.add(_morphA)

        return target

    def raycast(self, raycaster, intersects):
        geometry = self.geometry
        material = self.material
        matrixWorld = self.matrixWorld

        if material is undefined:
            return

        if geometry.boundingSphere is None:
            geometry.computeBoundingSphere()

        _sphere.copy(geometry.boundingSphere)
        _sphere.applyMatrix4(matrixWorld)

        _ray.copy(raycaster.ray).recast(raycaster.near)

        if _sphere.containsPoint(_ray.origin) is False:
            if _ray.intersectSphere(_sphere, _sphereHitAt) is None:
                return

            if _ray.origin.distanceToSquared(_sphereHitAt) > (raycaster.far - raycaster.near) ** 2:
                return

        _inverseMatrix.copy(matrixWorld).invert()
        _ray.copy(raycaster.ray).applyMatrix4(_inverseMatrix)

        if geometry.boundingBox is not None:
            if _ray.intersectsBox(geometry.boundingBox) is False:
                return

        self._computeIntersections(raycaster, intersects, _ray)

    def _computeIntersections(self, raycaster, intersects, rayLocalSpace):
        intersection = undefined

        geometry = self.geometry
        material = self.material

        index = geometry.index
        position = geometry.attributes.position
        uv = geometry.attributes.uv
        uv1 = geometry.attributes.uv1
        normal = geometry.attributes.normal
        groups = geometry.groups
        drawRange = geometry.drawRange

        if index is not None:
            if isinstance(material, list):
                i = 0
                il = len(groups)
                while i < il:
                    group = groups[i]
                    groupMaterial = material[group.materialIndex]

                    start = max(group.start, drawRange.start)
                    end = min(index.count, min(group.start + group.count, drawRange.start + drawRange.count))

                    j = start
                    jl = end
                    while j < jl:
                        a = index.getX(j)
                        b = index.getX(j + 1)
                        c = index.getX(j + 2)

                        intersection = checkGeometryIntersection(self, groupMaterial, raycaster, rayLocalSpace, uv, uv1,
                            normal, a, b, c)

                        if intersection:
                            intersection.faceIndex = math.floor(j / 3)
                            intersection.face.materialIndex = group.materialIndex
                            intersects.append(intersection)
                        j += 3
                    i += 1
            else:
                start = max(0, drawRange.start)
                end = min(index.count, drawRange.start + drawRange.count)

                i = start
                il = end
                while i < il:
                    a = index.getX(i)
                    b = index.getX(i + 1)
                    c = index.getX(i + 2)

                    intersection = checkGeometryIntersection(self, material, raycaster, rayLocalSpace, uv, uv1, normal,
                        a, b, c)

                    if intersection:
                        intersection.faceIndex = math.floor(i / 3)
                        intersects.append(intersection)
                    i += 3
        elif position is not undefined:
            if isinstance(material, list):
                i = 0
                il = len(groups)
                while i < il:
                    group = groups[i]
                    groupMaterial = material[group.materialIndex]

                    start = max(group.start, drawRange.start)
                    end = min(position.count, min(group.start + group.count, drawRange.start + drawRange.count))

                    j = start
                    jl = end
                    while j < jl:
                        a = j
                        b = j + 1
                        c = j + 2

                        intersection = checkGeometryIntersection(self, groupMaterial, raycaster, rayLocalSpace, uv, uv1,
                            normal, a, b, c)

                        if intersection:
                            intersection.faceIndex = math.floor(j / 3)
                            intersection.face.materialIndex = group.materialIndex
                            intersects.append(intersection)
                        j += 3
                    i += 1
            else:
                start = max(0, drawRange.start)
                end = min(position.count, drawRange.start + drawRange.count)

                i = start
                il = end
                while i < il:
                    a = i
                    b = i + 1
                    c = i + 2

                    intersection = checkGeometryIntersection(self, material, raycaster, rayLocalSpace, uv, uv1, normal,
                        a, b, c)

                    if intersection:
                        intersection.faceIndex = math.floor(i / 3)
                        intersects.append(intersection)
                    i += 3

