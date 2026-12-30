# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/core/Raycaster.js, shortened to the used part. Do not edit.
import math
from ...js import Base, Obj, sort, undefined
from ..math.Ray import Ray
from .Layers import Layers

def intersect(object_, raycaster=undefined, intersects=undefined, recursive=undefined):
    propagate = True

    if object_.layers.test(raycaster.layers):
        result = object_.raycast(raycaster, intersects)

        if result is False:
            propagate = False

    if propagate is True and recursive is True:
        children = object_.children

        i = 0
        l = len(children)
        while i < l:
            intersect(children[i], raycaster, intersects, True)
            i += 1

def ascSort(a=undefined, b=undefined, *_):
    return a.distance - b.distance

class Raycaster(Base):
    def __init__(self, origin=undefined, direction=undefined, near=undefined, far=undefined):
        if near is undefined:
            near = 0
        if far is undefined:
            far = math.inf
        self.ray = Ray(origin, direction)

        self.near = near

        self.far = far

        self.camera = None

        self.layers = Layers()

        self.params = Obj(Mesh=Obj(), Line=Obj(threshold=1), LOD=Obj(), Points=Obj(threshold=1), Sprite=Obj())

    def set(self, origin=undefined, direction=undefined, *_):
        self.ray.set(origin, direction)

    def intersectObject(self, object_, recursive=undefined, intersects=undefined):
        if recursive is undefined:
            recursive = True
        if intersects is undefined:
            intersects = []
        intersect(object_, self, intersects, recursive)

        sort(intersects, ascSort)

        return intersects

    def intersectObjects(self, objects, recursive=undefined, intersects=undefined):
        if recursive is undefined:
            recursive = True
        if intersects is undefined:
            intersects = []
        i = 0
        l = len(objects)
        while i < l:
            intersect(objects[i], self, intersects, recursive)
            i += 1

        sort(intersects, ascSort)

        return intersects

