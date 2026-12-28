# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, examples/jsm/utils/BufferGeometryUtils.js, shortened to the used part. Do not edit.
import math
from ...js import (Float32Array, Float64Array, Int32Array, Map, Obj, Set, at, bump, div, get, has, i32, irange, keys,
    length, power, slice_of, text, truthy, u32, undefined)
from ..index import BufferAttribute, BufferGeometry

def mergeGeometries(geometries, useGroups=False, *_):
    isIndexed = geometries[0].index is not None

    attributesUsed = Set(keys(geometries[0].attributes))
    morphAttributesUsed = Set(keys(geometries[0].morphAttributes))

    attributes = Obj()
    morphAttributes = Obj()

    morphTargetsRelative = geometries[0].morphTargetsRelative

    mergedGeometry = BufferGeometry()
    mergedGeometry.morphTargetsRelative = morphTargetsRelative

    offset = 0

    for i in range(len(geometries)):
        geometry = geometries[i]
        attributesCount = 0
        morphAttributesCount = 0

        if isIndexed != (geometry.index is not None):
            print("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + text(i)
                + ". All geometries must have compatible attributes; make sure index attribute exists among all geometries, or in none of them.")
            return None

        for name in keys(geometry.attributes):
            if not attributesUsed.has(name):
                print("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + text(i)
                    + ". All geometries must have compatible attributes; make sure \"" + name
                    + "\" attribute exists among all geometries, or in none of them.")
                return None

            if at(attributes, name) is undefined:
                attributes[name] = []

            at(attributes, name).append(at(geometry.attributes, name))

            attributesCount += 1

        if attributesCount != attributesUsed.size:
            print("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + text(i)
                + ". Make sure all geometries have the same number of attributes.")
            return None

        if morphTargetsRelative != geometry.morphTargetsRelative:
            print("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + text(i)
                + ". .morphTargetsRelative must be consistent throughout all geometries.")
            return None

        for name in keys(geometry.morphAttributes):
            if not morphAttributesUsed.has(name):
                print("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + text(i)
                    + ".  .morphAttributes must be consistent throughout all geometries.")
                return None

            if length(at(geometry.morphAttributes, name)) != length(at(geometries[0].morphAttributes, name)):
                print("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + text(i)
                    + ". All geometries must have the same number of morph targets for the \"" + name
                    + "\" morph attribute.")
                return None

            if at(morphAttributes, name) is undefined:
                morphAttributes[name] = []

            at(morphAttributes, name).append(at(geometry.morphAttributes, name))

            morphAttributesCount += 1

        if morphAttributesCount != morphAttributesUsed.size:
            print("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + text(i)
                + ". Make sure all geometries have the same number of morph attributes.")
            return None

        if useGroups:
            count = undefined

            if isIndexed:
                count = geometry.index.count
            elif geometry.attributes.position is not undefined:
                count = geometry.attributes.position.count
            else:
                print("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + text(i)
                    + ". The geometry must have either an index or a position attribute")
                return None

            mergedGeometry.addGroup(offset, count, i)

            offset += count

    if isIndexed:
        indexOffset = 0
        mergedIndex = []

        for i in range(len(geometries)):
            index = geometries[i].index

            for j in irange(index.count):
                mergedIndex.append(index.getX(j) + indexOffset)

            indexOffset += geometries[i].attributes.position.count

        mergedGeometry.setIndex(mergedIndex)

    for name in keys(attributes):
        mergedAttribute = mergeAttributes(at(attributes, name))

        if not mergedAttribute:
            print("THREE.BufferGeometryUtils: .mergeGeometries() failed while trying to merge the " + name
                + " attribute.")
            return None

        mergedGeometry.setAttribute(name, mergedAttribute)

    for name in keys(morphAttributes):
        numMorphTargets = length(at(morphAttributes, name)[0])
        if numMorphTargets == 0:
            continue

        mergedGeometry.morphAttributes = mergedGeometry.morphAttributes or Obj()
        mergedGeometry.morphAttributes[name] = []

        for i in irange(numMorphTargets):
            morphAttributesToMerge = []

            j = 0
            while j < length(at(morphAttributes, name)):
                morphAttributesToMerge.append(at(morphAttributes, name)[j][i])
                j += 1

            mergedMorphAttribute = mergeAttributes(morphAttributesToMerge)

            if not mergedMorphAttribute:
                print("THREE.BufferGeometryUtils: .mergeGeometries() failed while trying to merge the " + name
                    + " morphAttribute.")
                return None

            at(mergedGeometry.morphAttributes, name).append(mergedMorphAttribute)

    return mergedGeometry

def mergeAttributes(attributes, *_):
    TypedArray = undefined
    itemSize = undefined
    normalized = undefined
    gpuType = -1
    arrayLength = 0

    for i in range(len(attributes)):
        attribute = attributes[i]

        if TypedArray is undefined:
            TypedArray = type(attribute.array)
        if TypedArray != type(attribute.array):
            print("THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.array must be of consistent array types across matching attributes.")
            return None

        if itemSize is undefined:
            itemSize = attribute.itemSize
        if itemSize != attribute.itemSize:
            print("THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.itemSize must be consistent across matching attributes.")
            return None

        if normalized is undefined:
            normalized = attribute.normalized
        if normalized != attribute.normalized:
            print("THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.normalized must be consistent across matching attributes.")
            return None

        if gpuType == -1:
            gpuType = attribute.gpuType
        if gpuType != attribute.gpuType:
            print("THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.gpuType must be consistent across matching attributes.")
            return None

        arrayLength += attribute.count * itemSize

    array = TypedArray(arrayLength)
    result = BufferAttribute(array, itemSize, normalized)
    offset = 0

    for i in range(len(attributes)):
        attribute = attributes[i]
        if get(attribute, "isInterleavedBufferAttribute"):
            tupleOffset = div(offset, itemSize)
            j = 0
            l = attribute.count
            while j < l:
                for c in irange(itemSize):
                    value = attribute.getComponent(j, c)
                    result.setComponent(j + tupleOffset, c, value)
                j += 1
        else:
            array.set(attribute.array, offset)

        offset += attribute.count * itemSize

    if gpuType is not undefined:
        result.gpuType = gpuType

    return result

def mergeVertices(geometry=undefined, tolerance=1e-4, *_):
    tolerance = max(tolerance, 2.0**-52)

    hashToIndex = Obj()
    indices = geometry.getIndex()
    positions = geometry.getAttribute("position")
    vertexCount = indices.count if indices else positions.count

    nextIndex = 0

    attributeNames = keys(geometry.attributes)
    sourceIndices = []
    buffers = Map()
    newIndices = []
    getters = ["getX", "getY", "getZ", "getW"]

    halfTolerance = tolerance * 0.5
    exponent = math.log10(div(1, tolerance))
    hashMultiplier = power(10, exponent)
    hashAdditive = halfTolerance * hashMultiplier
    for i in irange(vertexCount):
        index = indices.getX(i) if indices else i

        hash = ""
        j = 0
        l = len(attributeNames)
        while j < l:
            name = attributeNames[j]
            attribute = geometry.getAttribute(name)
            itemSize = attribute.itemSize

            for k in irange(itemSize):
                hash += f"{math.trunc(at(attribute, getters[k])(index) * hashMultiplier + hashAdditive)},"
            j += 1

        if has(hashToIndex, hash):
            newIndices.append(hashToIndex[hash])
        else:
            sourceIndices.append(index)

            hashToIndex[hash] = nextIndex
            newIndices.append(nextIndex)
            nextIndex += 1

    result = geometry.clone()
    for name in keys(geometry.attributes):
        result.setAttribute(name, remapAttribute(at(geometry.attributes, name), sourceIndices, buffers))

    for name in keys(geometry.morphAttributes):
        result.morphAttributes[name] = [remapAttribute(attribute, sourceIndices,
            buffers) for attribute in at(geometry.morphAttributes, name)]

    result.setIndex(newIndices)

    return result

def toCreasedNormals(geometry, creaseAngle=undefined, *_):
    if creaseAngle is undefined:
        creaseAngle = math.pi / 3
    resultGeometry = geometry.toNonIndexed() if truthy(geometry.index) else geometry
    posAttr = resultGeometry.attributes.position
    vertexCount = posAttr.count

    positions = undefined

    if get(posAttr, "isBufferAttribute") is True and posAttr.itemSize == 3 and posAttr.normalized is False:
        positions = posAttr.array
    else:
        positions = Float64Array(vertexCount * 3)

        for i in irange(vertexCount):
            positions[3 * i + 0] = posAttr.getX(i)
            positions[3 * i + 1] = posAttr.getY(i)
            positions[3 * i + 2] = posAttr.getZ(i)

    creaseDot = math.cos(creaseAngle)
    hashMultiplier = (1 + 1e-10) * 1e2
    faceCount = vertexCount / 3

    faceNormals = Float64Array(faceCount * 3)
    for f in irange(faceCount):
        f9 = 9 * f
        ax = at(positions, f9 + 0)
        ay = at(positions, f9 + 1)
        az = at(positions, f9 + 2)
        bx = at(positions, f9 + 3)
        by = at(positions, f9 + 4)
        bz = at(positions, f9 + 5)
        cx = at(positions, f9 + 6)
        cy = at(positions, f9 + 7)
        cz = at(positions, f9 + 8)

        v1x = cx - bx
        v1y = cy - by
        v1z = cz - bz
        v2x = ax - bx
        v2y = ay - by
        v2z = az - bz

        nx = v1y * v2z - v1z * v2y
        ny = v1z * v2x - v1x * v2z
        nz = v1x * v2y - v1y * v2x

        invLength = 1 / (got if truthy(got := math.sqrt(nx * nx + ny * ny + nz * nz)) else 1)
        faceNormals[3 * f + 0] = nx * invLength
        faceNormals[3 * f + 1] = ny * invLength
        faceNormals[3 * f + 2] = nz * invLength

    vertexIds = Int32Array(vertexCount)
    quantized = Float64Array(vertexCount * 3)

    tableSize = 1
    while tableSize < vertexCount * 2:
        tableSize = i32((tableSize & 0xFFFFFFFF) << 1 & 0xFFFFFFFF)
    tableMask = tableSize - 1
    table = Int32Array(tableSize)

    uniqueCount = 0
    for i in irange(vertexCount):
        i3 = 3 * i
        qx = math.trunc(positions[i3 + 0] * hashMultiplier)
        qy = math.trunc(positions[i3 + 1] * hashMultiplier)
        qz = math.trunc(positions[i3 + 2] * hashMultiplier)

        slot = i32((u32(qx) * 73856093 & 0xFFFFFFFF ^ u32(qy) * 19349663 & 0xFFFFFFFF ^ u32(qz)
            * 83492791 & 0xFFFFFFFF) & u32(tableMask))

        while True:
            id = table[slot]

            if id == 0:
                q3_2 = 3 * uniqueCount
                quantized[q3_2 + 0] = qx
                quantized[q3_2 + 1] = qy
                quantized[q3_2 + 2] = qz

                table[slot] = uniqueCount + 1
                vertexIds[i] = (uniqueCount := uniqueCount + 1) - 1
                break

            q3 = 3 * (id - 1)

            if at(quantized, q3 + 0) == qx and at(quantized, q3 + 1) == qy and at(quantized, q3 + 2) == qz:
                vertexIds[i] = id - 1
                break

            slot = i32(u32(slot + 1) & u32(tableMask))

    bucketOffsets = Int32Array(uniqueCount + 1)
    for i in irange(vertexCount):
        bucketOffsets[vertexIds[i] + 1] += 1
    for i in range(uniqueCount):
        bucketOffsets[i + 1] += bucketOffsets[i]

    bucketFaces = Int32Array(vertexCount)
    bucketCursors = slice_of(bucketOffsets, 0, uniqueCount)
    for f in irange(faceCount):
        f3 = 3 * f
        bucketFaces[bump(bucketCursors, vertexIds[f3 + 0], 1)] = f
        bucketFaces[bump(bucketCursors, vertexIds[f3 + 1], 1)] = f
        bucketFaces[bump(bucketCursors, vertexIds[f3 + 2], 1)] = f

    normalArray = Float32Array(vertexCount * 3)
    for f in irange(faceCount):
        f3 = 3 * f
        nx = faceNormals[f3 + 0]
        ny = faceNormals[f3 + 1]
        nz = faceNormals[f3 + 2]

        for n in range(3):
            i = f3 + n
            id = vertexIds[i]

            sumX = 0
            sumY = 0
            sumZ = 0

            k = bucketOffsets[id]
            end = bucketOffsets[id + 1]
            while k < end:
                o3 = 3 * bucketFaces[k]
                ox = faceNormals[o3 + 0]
                oy = faceNormals[o3 + 1]
                oz = faceNormals[o3 + 2]

                if nx * ox + ny * oy + nz * oz > creaseDot:
                    sumX += ox
                    sumY += oy
                    sumZ += oz
                k += 1

            invLength = 1 / (got_2 if truthy(got_2 := math.sqrt(sumX * sumX + sumY * sumY + sumZ * sumZ)) else 1)
            normalArray[3 * i + 0] = sumX * invLength
            normalArray[3 * i + 1] = sumY * invLength
            normalArray[3 * i + 2] = sumZ * invLength

    resultGeometry.setAttribute("normal", BufferAttribute(normalArray, 3, False))
    return resultGeometry

def remapAttribute(attribute, sourceIndices, buffers=undefined, *_):
    if buffers is undefined:
        buffers = Map()
    interleaved = get(attribute, "isInterleavedBufferAttribute")
    source = attribute.data if interleaved else attribute
    stride = source.stride if interleaved else attribute.itemSize
    data = buffers.get(source) if interleaved else undefined

    if data is undefined:
        array = type(source.array)(len(sourceIndices) * stride)
        for i in range(len(sourceIndices)):
            for j in irange(stride):
                array[i * stride + j] = source.array[sourceIndices[i] * stride + j]

        data = type(source)(array, stride, source.meshPerAttribute) if interleaved else type(attribute)(array,
            attribute.itemSize, attribute.normalized, attribute.meshPerAttribute)
        data.setUsage(source.usage)
        if interleaved:
            buffers.set(source, data)

    result = type(attribute)(data, attribute.itemSize, attribute.offset, attribute.normalized) if interleaved else data
    result.name = attribute.name
    if not interleaved:
        result.gpuType = attribute.gpuType
    return result

