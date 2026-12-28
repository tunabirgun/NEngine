# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/ColorManagement.js, shortened to the used part. Do not edit.
from ...js import Obj, assign, power, same, text, undefined
from ..constants import (SRGBColorSpace, LinearSRGBColorSpace, SRGBTransfer, LinearTransfer, NoColorSpace)
from .Matrix3 import Matrix3

LINEAR_REC709_TO_XYZ = Matrix3().set(0.4123908, 0.3575843, 0.1804808, 0.2126390, 0.7151687, 0.0721923, 0.0193308,
    0.1191948, 0.9505322)

XYZ_TO_LINEAR_REC709 = Matrix3().set(3.2409699, -1.5373832, -0.4986108, -0.9692436, 1.8759675, 0.0415551, 0.0556301,
    -0.2039770, 1.0569715)

def createColorManagement():
    def convert(color, sourceColorSpace, targetColorSpace=undefined, *_):
        if own.enabled is False or sourceColorSpace == targetColorSpace or not sourceColorSpace or not targetColorSpace:
            return color

        if own.spaces[sourceColorSpace].transfer == SRGBTransfer:
            color.r = SRGBToLinear(color.r)
            color.g = SRGBToLinear(color.g)
            color.b = SRGBToLinear(color.b)

        if not same(own.spaces[sourceColorSpace].primaries, own.spaces[targetColorSpace].primaries):
            color.applyMatrix3(own.spaces[sourceColorSpace].toXYZ)
            color.applyMatrix3(own.spaces[targetColorSpace].fromXYZ)

        if own.spaces[targetColorSpace].transfer == SRGBTransfer:
            color.r = LinearToSRGB(color.r)
            color.g = LinearToSRGB(color.g)
            color.b = LinearToSRGB(color.b)

        return color
    def getTransfer(colorSpace=undefined, *_):
        if colorSpace == NoColorSpace:
            return LinearTransfer

        return own.spaces[colorSpace].transfer
    def getLuminanceCoefficients(target=undefined, colorSpace=undefined, *_):
        if colorSpace is undefined:
            colorSpace = own.workingColorSpace
        return target.fromArray(own.spaces[colorSpace].luminanceCoefficients)
    def define(colorSpaces, *_):
        assign(own.spaces, colorSpaces)
    def _getUnpackColorSpace(colorSpace=undefined, *_):
        if colorSpace is undefined:
            colorSpace = own.workingColorSpace
        return own.spaces[colorSpace].workingColorSpaceConfig.unpackColorSpace
    ColorManagement = (own := Obj(enabled=True, workingColorSpace=LinearSRGBColorSpace, spaces=Obj(), convert=convert,
        workingToColorSpace=lambda color, targetColorSpace, *_: own.convert(color, own.workingColorSpace,
        targetColorSpace), colorSpaceToWorking=lambda color, sourceColorSpace, *_: own.convert(color, sourceColorSpace,
        own.workingColorSpace), getPrimaries=lambda colorSpace=undefined, *_: own.spaces[colorSpace].primaries,
        getTransfer=getTransfer, getToneMappingMode=lambda colorSpace=undefined,
        *_: own.spaces[colorSpace].outputColorSpaceConfig.toneMappingMode or "standard",
        getLuminanceCoefficients=getLuminanceCoefficients, define=define, _getMatrix=lambda targetMatrix=undefined,
        sourceColorSpace=undefined, targetColorSpace=undefined,
        *_: targetMatrix.copy(own.spaces[targetColorSpace].fromXYZ).multiply(own.spaces[sourceColorSpace].toXYZ),
        _getDrawingBufferColorSpace=lambda colorSpace=undefined,
        *_: own.spaces[colorSpace].outputColorSpaceConfig.drawingBufferColorSpace,
        _getUnpackColorSpace=_getUnpackColorSpace))

    REC709_PRIMARIES = [0.640, 0.330, 0.300, 0.600, 0.150, 0.060]
    REC709_LUMINANCE_COEFFICIENTS = [0.2126, 0.7152, 0.0722]
    D65 = [0.3127, 0.3290]

    ColorManagement.define(Obj({text(LinearSRGBColorSpace): Obj(primaries=REC709_PRIMARIES, whitePoint=D65,
        transfer=LinearTransfer, toXYZ=LINEAR_REC709_TO_XYZ, fromXYZ=XYZ_TO_LINEAR_REC709,
        luminanceCoefficients=REC709_LUMINANCE_COEFFICIENTS,
        workingColorSpaceConfig=Obj(unpackColorSpace=SRGBColorSpace),
        outputColorSpaceConfig=Obj(drawingBufferColorSpace=SRGBColorSpace)),
        text(SRGBColorSpace): Obj(primaries=REC709_PRIMARIES, whitePoint=D65, transfer=SRGBTransfer,
        toXYZ=LINEAR_REC709_TO_XYZ, fromXYZ=XYZ_TO_LINEAR_REC709, luminanceCoefficients=REC709_LUMINANCE_COEFFICIENTS,
        outputColorSpaceConfig=Obj(drawingBufferColorSpace=SRGBColorSpace))}))

    return ColorManagement

def SRGBToLinear(c):
    return c * 0.0773993808 if c < 0.04045 else power(c * 0.9478672986 + 0.0521327014, 2.4)

def LinearToSRGB(c):
    return c * 12.92 if c < 0.0031308 else 1.055 * power(c, 0.41666) - 0.055

ColorManagement = createColorManagement()
