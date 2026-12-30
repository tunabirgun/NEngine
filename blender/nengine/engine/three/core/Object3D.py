# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/core/Object3D.js, shortened to the used part. Do not edit.
from ...js import (Obj, assign, at, define_properties, define_property, get, index_of, json_parse, json_text, keys,
    length, merge, remove_key, slice_of, splice, undefined)
from ..math.Quaternion import Quaternion
from ..math.Vector3 import Vector3
from ..math.Matrix4 import Matrix4
from .EventDispatcher import EventDispatcher
from ..math.Euler import Euler
from .Layers import Layers
from ..math.Matrix3 import Matrix3
from ..math.MathUtils import generateUUID
from ..utils import error

_object3DId = 0

_q1 = Quaternion()
_m1 = Matrix4()
_target = Vector3()

_position = Vector3()
_scale = Vector3()
_quaternion = Quaternion()

_xAxis = Vector3(1, 0, 0)
_yAxis = Vector3(0, 1, 0)
_zAxis = Vector3(0, 0, 1)

_addedEvent = Obj(type="added")

_removedEvent = Obj(type="removed")

_childaddedEvent = Obj(type="childadded", child=None)

_childremovedEvent = Obj(type="childremoved", child=None)

class Object3D(EventDispatcher):
    def __init__(self):
        global _object3DId
        super().__init__()

        self.isObject3D = True

        define_property(self, "id", Obj(value=(_object3DId := _object3DId + 1) - 1))

        self.uuid = generateUUID()

        self.name = ""

        self.type = "Object3D"

        self.parent = None

        self.children = []

        self.up = Object3D.DEFAULT_UP.clone()

        position = Vector3()
        rotation = Euler()
        quaternion = Quaternion()
        scale = Vector3(1, 1, 1)

        def onRotationChange(*_):
            quaternion.setFromEuler(rotation, False)

        def onQuaternionChange(*_):
            rotation.setFromQuaternion(quaternion, undefined, False)

        rotation._onChange(onRotationChange)
        quaternion._onChange(onQuaternionChange)

        define_properties(self, Obj(position=Obj(configurable=True, enumerable=True, value=position),
            rotation=Obj(configurable=True, enumerable=True, value=rotation), quaternion=Obj(configurable=True,
            enumerable=True, value=quaternion), scale=Obj(configurable=True, enumerable=True, value=scale),
            modelViewMatrix=Obj(value=Matrix4()), normalMatrix=Obj(value=Matrix3())))

        self.matrix = Matrix4()

        self.matrixWorld = Matrix4()

        self.matrixAutoUpdate = Object3D.DEFAULT_MATRIX_AUTO_UPDATE

        self.matrixWorldAutoUpdate = Object3D.DEFAULT_MATRIX_WORLD_AUTO_UPDATE

        self.matrixWorldNeedsUpdate = False

        self.layers = Layers()

        self.visible = True

        self.castShadow = False

        self.receiveShadow = False

        self.frustumCulled = True

        self.renderOrder = 0

        self.animations = []

        self.customDepthMaterial = undefined

        self.customDistanceMaterial = undefined

        self.static = False

        self.userData = Obj()

        self.pivot = None

    def onBeforeRender(self):
        pass

    def applyMatrix4(self, matrix):
        if self.matrixAutoUpdate:
            self.updateMatrix()

        self.matrix.premultiply(matrix)

        self.matrix.decompose(self.position, self.quaternion, self.scale)

        if self.pivot is not None:
            self.position.copy(self.pivot).applyMatrix4(self.matrix).sub(self.pivot)

    def applyQuaternion(self, q):
        self.quaternion.premultiply(q)

        return self

    def rotateOnAxis(self, axis, angle):
        _q1.setFromAxisAngle(axis, angle)

        self.quaternion.multiply(_q1)

        return self

    def rotateX(self, angle):
        return self.rotateOnAxis(_xAxis, angle)

    def rotateY(self, angle):
        return self.rotateOnAxis(_yAxis, angle)

    def rotateZ(self, angle):
        return self.rotateOnAxis(_zAxis, angle)

    def localToWorld(self, vector):
        self.updateWorldMatrix(True, False)

        return vector.applyMatrix4(self.matrixWorld)

    def worldToLocal(self, vector):
        self.updateWorldMatrix(True, False)

        return vector.applyMatrix4(_m1.copy(self.matrixWorld).invert())

    def lookAt(self, x, y=undefined, z=undefined):
        if get(x, "isVector3"):
            _target.copy(x)
        else:
            _target.set(x, y, z)

        parent = self.parent

        self.updateWorldMatrix(True, False)

        _position.setFromMatrixPosition(self.matrixWorld)

        if get(self, "isCamera") or get(self, "isLight"):
            _m1.lookAt(_position, _target, self.up)
        else:
            _m1.lookAt(_target, _position, self.up)

        self.quaternion.setFromRotationMatrix(_m1)

        if parent:
            _m1.extractRotation(parent.matrixWorld)
            _q1.setFromRotationMatrix(_m1)
            self.quaternion.premultiply(_q1.invert())

    def add(self, object_=undefined, *more):
        arguments = [object_, *more]
        if len(arguments) > 1:
            for i in range(len(arguments)):
                self.add(arguments[i])

            return self

        if object_ == self:
            error("Object3D.add: object can't be added as a child of itself.", object_)
            return self

        if object_ and get(object_, "isObject3D"):
            object_.removeFromParent()
            object_.parent = self
            self.children.append(object_)

            object_.dispatchEvent(_addedEvent)

            _childaddedEvent.child = object_
            self.dispatchEvent(_childaddedEvent)
            _childaddedEvent.child = None
        else:
            error("Object3D.add: object not an instance of THREE.Object3D.", object_)

        return self

    def remove(self, object_=undefined, *more):
        arguments = [object_, *more]
        if len(arguments) > 1:
            for i in range(len(arguments)):
                self.remove(arguments[i])

            return self

        index = index_of(self.children, object_)

        if index != -1:
            object_.parent = None
            splice(self.children, index, 1)

            object_.dispatchEvent(_removedEvent)

            _childremovedEvent.child = object_
            self.dispatchEvent(_childremovedEvent)
            _childremovedEvent.child = None

        return self

    def removeFromParent(self):
        parent = self.parent

        if parent is not None:
            parent.remove(self)

        return self

    def clear(self, *_):
        return self.remove(*self.children)

    def attach(self, object_=undefined, *_):
        self.updateWorldMatrix(True, False)

        _m1.copy(self.matrixWorld).invert()

        if object_.parent is not None:
            object_.parent.updateWorldMatrix(True, False)

            _m1.multiply(object_.parent.matrixWorld)

        object_.applyMatrix4(_m1)

        object_.removeFromParent()
        object_.parent = self
        self.children.append(object_)

        object_.updateWorldMatrix(False, True)

        object_.dispatchEvent(_addedEvent)

        _childaddedEvent.child = object_
        self.dispatchEvent(_childaddedEvent)
        _childaddedEvent.child = None

        return self

    def getObjectByName(self, name):
        return self.getObjectByProperty("name", name)

    def getObjectByProperty(self, name, value):
        if at(self, name) == value:
            return self

        i = 0
        l = length(self.children)
        while i < l:
            child = self.children[i]
            object_ = child.getObjectByProperty(name, value)

            if object_ is not undefined:
                return object_
            i += 1

        return undefined

    def getObjectsByProperty(self, name, value, result=undefined):
        if result is undefined:
            result = []
        if at(self, name) == value:
            result.append(self)

        children = self.children

        i = 0
        l = len(children)
        while i < l:
            children[i].getObjectsByProperty(name, value, result)
            i += 1

        return result

    def getWorldPosition(self, target):
        self.updateWorldMatrix(True, False)

        return target.setFromMatrixPosition(self.matrixWorld)

    def getWorldQuaternion(self, target):
        self.updateWorldMatrix(True, False)

        self.matrixWorld.decompose(_position, target, _scale)

        return target

    def getWorldScale(self, target):
        self.updateWorldMatrix(True, False)

        self.matrixWorld.decompose(_position, _quaternion, target)

        return target

    def getWorldDirection(self, target):
        self.updateWorldMatrix(True, False)

        e = self.matrixWorld.elements

        return target.set(e[8], e[9], e[10]).normalize()

    def raycast(self, *_):
        pass

    def traverse(self, callback):
        callback(self)

        children = self.children

        i = 0
        l = len(children)
        while i < l:
            children[i].traverse(callback)
            i += 1

    def traverseVisible(self, callback):
        if self.visible is False:
            return

        callback(self)

        children = self.children

        i = 0
        l = len(children)
        while i < l:
            children[i].traverseVisible(callback)
            i += 1

    def updateMatrix(self):
        self.matrix.compose(self.position, self.quaternion, self.scale)

        pivot = self.pivot

        if pivot is not None:
            px = pivot.x
            py = pivot.y
            pz = pivot.z
            te = self.matrix.elements

            te[12] += px - te[0] * px - te[4] * py - te[8] * pz
            te[13] += py - te[1] * px - te[5] * py - te[9] * pz
            te[14] += pz - te[2] * px - te[6] * py - te[10] * pz

        self.matrixWorldNeedsUpdate = True

    def updateMatrixWorld(self, force=undefined):
        if self.matrixAutoUpdate:
            self.updateMatrix()

        if self.matrixWorldNeedsUpdate or force:
            if self.matrixWorldAutoUpdate is True:
                if self.parent is None:
                    self.matrixWorld.copy(self.matrix)
                else:
                    self.matrixWorld.multiplyMatrices(self.parent.matrixWorld, self.matrix)

            self.matrixWorldNeedsUpdate = False

            force = True

        children = self.children

        i = 0
        l = len(children)
        while i < l:
            child = children[i]

            child.updateMatrixWorld(force)
            i += 1

    def updateWorldMatrix(self, updateParents, updateChildren, force=undefined):
        if force is undefined:
            force = False
        parent = self.parent

        if updateParents is True and parent is not None:
            parent.updateWorldMatrix(True, False)

        if self.matrixAutoUpdate:
            self.updateMatrix()

        if self.matrixWorldNeedsUpdate or force:
            if self.matrixWorldAutoUpdate is True:
                if self.parent is None:
                    self.matrixWorld.copy(self.matrix)
                else:
                    self.matrixWorld.multiplyMatrices(self.parent.matrixWorld, self.matrix)

            self.matrixWorldNeedsUpdate = False

            force = True

        if updateChildren is True:
            children = self.children

            i = 0
            l = len(children)
            while i < l:
                child = children[i]

                child.updateWorldMatrix(False, True, force)
                i += 1

    def toJSON(self, meta=undefined, *_):
        isRootObject = meta is undefined or isinstance(meta, str)

        output = Obj()

        if isRootObject:
            meta = Obj(geometries=Obj(), materials=Obj(), textures=Obj(), images=Obj(), shapes=Obj(), skeletons=Obj(),
                animations=Obj(), nodes=Obj())

            output.metadata = Obj(version=4.7, type="Object", generator="Object3D.toJSON")

        object_ = Obj()

        object_.uuid = self.uuid
        object_.type = self.type

        object_.name = self.name
        object_.castShadow = self.castShadow
        object_.receiveShadow = self.receiveShadow
        object_.visible = self.visible
        object_.frustumCulled = self.frustumCulled
        object_.renderOrder = self.renderOrder
        object_.static = self.static
        object_.matrixAutoUpdate = self.matrixAutoUpdate

        if len(keys(self.userData)) > 0:
            object_.userData = self.userData

        object_.layers = self.layers.mask
        object_.matrix = self.matrix.toArray()
        object_.up = self.up.toArray()

        if self.pivot is not None:
            object_.pivot = self.pivot.toArray()

        if self.morphTargetDictionary is not undefined:
            object_.morphTargetDictionary = assign(Obj(), self.morphTargetDictionary)
        if self.morphTargetInfluences is not undefined:
            object_.morphTargetInfluences = slice_of(self.morphTargetInfluences)

        if get(self, "isInstancedMesh"):
            object_.type = "InstancedMesh"
            object_.count = self.count
            object_.instanceMatrix = self.instanceMatrix.toJSON()
            if self.instanceColor is not None:
                object_.instanceColor = self.instanceColor.toJSON()

        if get(self, "isBatchedMesh"):
            object_.type = "BatchedMesh"
            object_.perObjectFrustumCulled = self.perObjectFrustumCulled
            object_.sortObjects = self.sortObjects

            object_.drawRanges = self._drawRanges
            object_.reservedRanges = self._reservedRanges

            object_.geometryInfo = [merge(info, boundingBox=info.boundingBox.toJSON() if info.boundingBox
                else undefined, boundingSphere=info.boundingSphere.toJSON() if info.boundingSphere else undefined)
                for info in self._geometryInfo]
            object_.instanceInfo = [merge(info) for info in self._instanceInfo]

            object_.availableInstanceIds = slice_of(self._availableInstanceIds)
            object_.availableGeometryIds = slice_of(self._availableGeometryIds)

            object_.nextIndexStart = self._nextIndexStart
            object_.nextVertexStart = self._nextVertexStart
            object_.geometryCount = self._geometryCount

            object_.maxInstanceCount = self._maxInstanceCount
            object_.maxVertexCount = self._maxVertexCount
            object_.maxIndexCount = self._maxIndexCount

            object_.geometryInitialized = self._geometryInitialized

            object_.matricesTexture = self._matricesTexture.toJSON(meta)

            object_.indirectTexture = self._indirectTexture.toJSON(meta)

            if self._colorsTexture is not None:
                object_.colorsTexture = self._colorsTexture.toJSON(meta)

            if self.boundingSphere is not None:
                object_.boundingSphere = self.boundingSphere.toJSON()

            if self.boundingBox is not None:
                object_.boundingBox = self.boundingBox.toJSON()

        def serialize(library, element):
            if at(library, element.uuid) is undefined:
                library[element.uuid] = element.toJSON(meta)

            return element.uuid

        if get(self, "isScene"):
            if self.background:
                if get(self.background, "isColor"):
                    object_.background = self.background.toJSON()
                elif get(self.background, "isTexture"):
                    object_.background = self.background.toJSON(meta).uuid

            if self.environment and get(self.environment, "isTexture") and get(self.environment,
                    "isRenderTargetTexture") is not True:
                object_.environment = self.environment.toJSON(meta).uuid
        elif get(self, "isMesh") or get(self, "isLine") or get(self, "isPoints"):
            object_.geometry = serialize(meta.geometries, self.geometry)

            parameters = self.geometry.parameters

            if parameters is not undefined and parameters.shapes is not undefined:
                shapes = parameters.shapes

                if isinstance(shapes, list):
                    i = 0
                    l = len(shapes)
                    while i < l:
                        shape = shapes[i]

                        serialize(meta.shapes, shape)
                        i += 1
                else:
                    serialize(meta.shapes, shapes)

        if get(self, "isSkinnedMesh"):
            object_.bindMode = self.bindMode
            object_.bindMatrix = self.bindMatrix.toArray()

            if self.skeleton is not undefined:
                serialize(meta.skeletons, self.skeleton)

                object_.skeleton = self.skeleton.uuid

        if self.material is not undefined:
            if isinstance(self.material, list):
                uuids = []

                i = 0
                l = length(self.material)
                while i < l:
                    uuids.append(serialize(meta.materials, self.material[i]))
                    i += 1

                object_.material = uuids
            else:
                object_.material = serialize(meta.materials, self.material)

        if length(self.children) > 0:
            object_.children = []

            i = 0
            while i < length(self.children):
                object_.children.append(self.children[i].toJSON(meta).object)
                i += 1

        if length(self.animations) > 0:
            object_.animations = []

            i = 0
            while i < length(self.animations):
                animation = self.animations[i]

                object_.animations.append(serialize(meta.animations, animation))
                i += 1

        def extractFromCache(cache):
            values = []
            for key in keys(cache):
                data = at(cache, key)
                remove_key(data, "metadata")
                values.append(data)

            return values

        if isRootObject:
            geometries = extractFromCache(meta.geometries)
            materials = extractFromCache(meta.materials)
            textures = extractFromCache(meta.textures)
            images = extractFromCache(meta.images)
            shapes = extractFromCache(meta.shapes)
            skeletons = extractFromCache(meta.skeletons)
            animations = extractFromCache(meta.animations)
            nodes = extractFromCache(meta.nodes)

            if len(geometries) > 0:
                output.geometries = geometries
            if len(materials) > 0:
                output.materials = materials
            if len(textures) > 0:
                output.textures = textures
            if len(images) > 0:
                output.images = images
            if len(shapes) > 0:
                output.shapes = shapes
            if len(skeletons) > 0:
                output.skeletons = skeletons
            if len(animations) > 0:
                output.animations = animations
            if len(nodes) > 0:
                output.nodes = nodes

        output.object = object_

        return output

    def clone(self, recursive=undefined):
        return type(self)().copy(self, recursive)

    def copy(self, source, recursive=undefined):
        if recursive is undefined:
            recursive = True
        self.name = source.name

        self.up.copy(source.up)

        self.position.copy(source.position)
        self.rotation.order = source.rotation.order
        self.quaternion.copy(source.quaternion)
        self.scale.copy(source.scale)

        self.pivot = source.pivot.clone() if source.pivot is not None else None

        self.matrix.copy(source.matrix)
        self.matrixWorld.copy(source.matrixWorld)

        self.matrixAutoUpdate = source.matrixAutoUpdate

        self.matrixWorldAutoUpdate = source.matrixWorldAutoUpdate
        self.matrixWorldNeedsUpdate = source.matrixWorldNeedsUpdate

        self.layers.mask = source.layers.mask
        self.visible = source.visible

        self.castShadow = source.castShadow
        self.receiveShadow = source.receiveShadow

        self.frustumCulled = source.frustumCulled
        self.renderOrder = source.renderOrder

        self.static = source.static

        self.animations = slice_of(source.animations)

        self.userData = json_parse(json_text(source.userData))

        if recursive is True:
            for i in range(length(source.children)):
                child = source.children[i]
                self.add(child.clone())

        return self

    def dispose(self):
        self.dispatchEvent(Obj(type="dispose"))

Object3D.DEFAULT_UP = Vector3(0, 1, 0)

Object3D.DEFAULT_MATRIX_AUTO_UPDATE = True

Object3D.DEFAULT_MATRIX_WORLD_AUTO_UPDATE = True


# Written by hand: a matrix is worked out again only if something it is made of has changed. Lists of the same numbers
# compare in a tenth of the time that the product takes.
def _updateMatrix(self):
    if self.pivot is not None:
        return _anyMatrix(self)
    p, q, s, e = self.position, self.quaternion, self.scale, self.matrix.elements
    place = p.x, p.y, p.z, q._x, q._y, q._z, q._w, s.x, s.y, s.z
    if self._place != place or self._matrix != e:
        self.matrix.compose(p, q, s)
        self._place, self._matrix = place, e[:]
    self.matrixWorldNeedsUpdate = True


def _toWorld(self):
    parent = self.parent
    if parent is None:
        self.matrixWorld.copy(self.matrix)
        return
    up, own, world = parent.matrixWorld.elements, self.matrix.elements, self.matrixWorld.elements
    if self._parts != (up, own, world):
        self.matrixWorld.multiplyMatrices(parent.matrixWorld, self.matrix)
        self._parts = up[:], own[:], world[:]


def _updateMatrixWorld(self, force=undefined):
    if self.matrixAutoUpdate:
        self.updateMatrix()
    if self.matrixWorldNeedsUpdate or force:
        if self.matrixWorldAutoUpdate is True:
            _toWorld(self)
        self.matrixWorldNeedsUpdate = False
        force = True
    for child in self.children[:]:
        child.updateMatrixWorld(force)


def _updateWorldMatrix(self, updateParents, updateChildren, force=False):
    parent = self.parent
    if updateParents is True and parent is not None:
        parent.updateWorldMatrix(True, False)
    if self.matrixAutoUpdate:
        self.updateMatrix()
    if self.matrixWorldNeedsUpdate or force:
        if self.matrixWorldAutoUpdate is True:
            _toWorld(self)
        self.matrixWorldNeedsUpdate = False
        force = True
    if updateChildren is True:
        for child in self.children[:]:
            child.updateWorldMatrix(False, True, force)


_anyMatrix, Object3D.updateMatrix = Object3D.updateMatrix, _updateMatrix
Object3D.updateMatrixWorld, Object3D.updateWorldMatrix = _updateMatrixWorld, _updateWorldMatrix
