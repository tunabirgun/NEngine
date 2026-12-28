# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/renderers/shaders/UniformsUtils.js, shortened to the used part. Do not edit.
from ....js import Obj, at, get, keys, put, slice_of
from ...utils import warn

def cloneUniforms(src):
    dst = Obj()

    for u in keys(src):
        dst[u] = Obj()

        for p in keys(at(src, u)):
            property_ = at(at(src, u), p)

            if isThreeObject(property_):
                if get(property_, "isRenderTargetTexture"):
                    warn("UniformsUtils: Textures of render targets cannot be cloned via cloneUniforms() or mergeUniforms().")
                    at(dst, u)[p] = None
                else:
                    at(dst, u)[p] = property_.clone()
            elif isinstance(property_, list):
                if isThreeObject(property_[0]):
                    clonedProperty = []

                    i = 0
                    l = len(property_)
                    while i < l:
                        put(clonedProperty, i, property_[i].clone())
                        i += 1

                    at(dst, u)[p] = clonedProperty
                else:
                    at(dst, u)[p] = slice_of(property_)
            else:
                at(dst, u)[p] = property_

    return dst

def isThreeObject(property_):
    return property_ and (get(property_, "isColor") or get(property_, "isMatrix3") or get(property_,
        "isMatrix4") or get(property_, "isVector2") or get(property_, "isVector3") or get(property_,
        "isVector4") or get(property_, "isTexture") or get(property_, "isQuaternion"))

def cloneUniformsGroups(src):
    dst = []

    for u in range(len(src)):
        dst.append(src[u].clone())

    return dst

