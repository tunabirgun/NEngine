# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Color.js, shortened to the used part. Do not edit.
import math
from ...js import (Base, Obj, Regex, at, div, fixed, get, i32, iround, is_number, length, parse_float, parse_int, put,
    same, text, to_string, u32, undefined)
from .MathUtils import clamp, euclideanModulo, lerp
from .ColorManagement import ColorManagement, SRGBToLinear, LinearToSRGB
from ..constants import SRGBColorSpace
from ..utils import warn

_colorKeywords = Obj(aliceblue=0xF0F8FF, antiquewhite=0xFAEBD7, aqua=0x00FFFF, aquamarine=0x7FFFD4, azure=0xF0FFFF,
    beige=0xF5F5DC, bisque=0xFFE4C4, black=0x000000, blanchedalmond=0xFFEBCD, blue=0x0000FF, blueviolet=0x8A2BE2,
    brown=0xA52A2A, burlywood=0xDEB887, cadetblue=0x5F9EA0, chartreuse=0x7FFF00, chocolate=0xD2691E, coral=0xFF7F50,
    cornflowerblue=0x6495ED, cornsilk=0xFFF8DC, crimson=0xDC143C, cyan=0x00FFFF, darkblue=0x00008B, darkcyan=0x008B8B,
    darkgoldenrod=0xB8860B, darkgray=0xA9A9A9, darkgreen=0x006400, darkgrey=0xA9A9A9, darkkhaki=0xBDB76B,
    darkmagenta=0x8B008B, darkolivegreen=0x556B2F, darkorange=0xFF8C00, darkorchid=0x9932CC, darkred=0x8B0000,
    darksalmon=0xE9967A, darkseagreen=0x8FBC8F, darkslateblue=0x483D8B, darkslategray=0x2F4F4F, darkslategrey=0x2F4F4F,
    darkturquoise=0x00CED1, darkviolet=0x9400D3, deeppink=0xFF1493, deepskyblue=0x00BFFF, dimgray=0x696969,
    dimgrey=0x696969, dodgerblue=0x1E90FF, firebrick=0xB22222, floralwhite=0xFFFAF0, forestgreen=0x228B22,
    fuchsia=0xFF00FF, gainsboro=0xDCDCDC, ghostwhite=0xF8F8FF, gold=0xFFD700, goldenrod=0xDAA520, gray=0x808080,
    green=0x008000, greenyellow=0xADFF2F, grey=0x808080, honeydew=0xF0FFF0, hotpink=0xFF69B4, indianred=0xCD5C5C,
    indigo=0x4B0082, ivory=0xFFFFF0, khaki=0xF0E68C, lavender=0xE6E6FA, lavenderblush=0xFFF0F5, lawngreen=0x7CFC00,
    lemonchiffon=0xFFFACD, lightblue=0xADD8E6, lightcoral=0xF08080, lightcyan=0xE0FFFF, lightgoldenrodyellow=0xFAFAD2,
    lightgray=0xD3D3D3, lightgreen=0x90EE90, lightgrey=0xD3D3D3, lightpink=0xFFB6C1, lightsalmon=0xFFA07A,
    lightseagreen=0x20B2AA, lightskyblue=0x87CEFA, lightslategray=0x778899, lightslategrey=0x778899,
    lightsteelblue=0xB0C4DE, lightyellow=0xFFFFE0, lime=0x00FF00, limegreen=0x32CD32, linen=0xFAF0E6, magenta=0xFF00FF,
    maroon=0x800000, mediumaquamarine=0x66CDAA, mediumblue=0x0000CD, mediumorchid=0xBA55D3, mediumpurple=0x9370DB,
    mediumseagreen=0x3CB371, mediumslateblue=0x7B68EE, mediumspringgreen=0x00FA9A, mediumturquoise=0x48D1CC,
    mediumvioletred=0xC71585, midnightblue=0x191970, mintcream=0xF5FFFA, mistyrose=0xFFE4E1, moccasin=0xFFE4B5,
    navajowhite=0xFFDEAD, navy=0x000080, oldlace=0xFDF5E6, olive=0x808000, olivedrab=0x6B8E23, orange=0xFFA500,
    orangered=0xFF4500, orchid=0xDA70D6, palegoldenrod=0xEEE8AA, palegreen=0x98FB98, paleturquoise=0xAFEEEE,
    palevioletred=0xDB7093, papayawhip=0xFFEFD5, peachpuff=0xFFDAB9, peru=0xCD853F, pink=0xFFC0CB, plum=0xDDA0DD,
    powderblue=0xB0E0E6, purple=0x800080, rebeccapurple=0x663399, red=0xFF0000, rosybrown=0xBC8F8F, royalblue=0x4169E1,
    saddlebrown=0x8B4513, salmon=0xFA8072, sandybrown=0xF4A460, seagreen=0x2E8B57, seashell=0xFFF5EE, sienna=0xA0522D,
    silver=0xC0C0C0, skyblue=0x87CEEB, slateblue=0x6A5ACD, slategray=0x708090, slategrey=0x708090, snow=0xFFFAFA,
    springgreen=0x00FF7F, steelblue=0x4682B4, tan=0xD2B48C, teal=0x008080, thistle=0xD8BFD8, tomato=0xFF6347,
    turquoise=0x40E0D0, violet=0xEE82EE, wheat=0xF5DEB3, white=0xFFFFFF, whitesmoke=0xF5F5F5, yellow=0xFFFF00,
    yellowgreen=0x9ACD32)

def hue2rgb(p, q, t):
    if t < 0:
        t += 1
    if t > 1:
        t -= 1
    if t < 1 / 6:
        return p + (q - p) * 6 * t
    if t < 1 / 2:
        return q
    if t < 2 / 3:
        return p + (q - p) * 6 * (div(2, 3) - t)
    return p

class Color(Base):
    def __init__(self, r=undefined, g=undefined, b=undefined):
        self.isColor = True

        self.r = 1

        self.g = 1

        self.b = 1

        self.set(r, g, b)
        return

    def set(self, r=undefined, g=undefined, b=undefined, *_):
        if g is undefined and b is undefined:
            value = r

            if value and get(value, "isColor"):
                self.copy(value)
            elif is_number(value):
                self.setHex(value)
            elif isinstance(value, str):
                self.setStyle(value)
        else:
            self.setRGB(r, g, b)

        return self

    def setScalar(self, scalar):
        self.r = scalar
        self.g = scalar
        self.b = scalar

        return self

    def setHex(self, hex, colorSpace=undefined):
        if colorSpace is undefined:
            colorSpace = SRGBColorSpace
        hex = math.floor(hex)

        self.r = (u32(i32(hex) >> 16) & 255) / 255
        self.g = (u32(i32(hex) >> 8) & 255) / 255
        self.b = (u32(hex) & 255) / 255

        ColorManagement.colorSpaceToWorking(self, colorSpace)

        return self

    def setRGB(self, r=undefined, g=undefined, b=undefined, colorSpace=undefined):
        if colorSpace is undefined:
            colorSpace = ColorManagement.workingColorSpace
        self.r = r
        self.g = g
        self.b = b

        ColorManagement.colorSpaceToWorking(self, colorSpace)

        return self

    def setHSL(self, h, s, l, colorSpace=undefined):
        if colorSpace is undefined:
            colorSpace = ColorManagement.workingColorSpace
        h = euclideanModulo(h, 1)
        s = clamp(s, 0, 1)
        l = clamp(l, 0, 1)

        if s == 0:
            self.r = self.g = self.b = l
        else:
            p = l * (1 + s) if l <= 0.5 else l + s - l * s
            q = 2 * l - p

            self.r = hue2rgb(q, p, h + div(1, 3))
            self.g = hue2rgb(q, p, h)
            self.b = hue2rgb(q, p, h - div(1, 3))

        ColorManagement.colorSpaceToWorking(self, colorSpace)

        return self

    def setStyle(self, style, colorSpace=undefined):
        if colorSpace is undefined:
            colorSpace = SRGBColorSpace
        def handleAlpha(string):
            if string is undefined:
                return

            if parse_float(string) < 1:
                warn("Color: Alpha component of " + text(style) + " will be ignored.")

        m = undefined

        if (m := Regex("^(\\w+)\\(([^\\)]*)\\)").exec(style)):
            color = undefined
            name = m[1]
            components = m[2]

            if name == "rgb" or name == "rgba":
                if (color := Regex("^\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)\\s*(?:,\\s*(\\d+(?:\\.\\d+)?|\\.\\d+)\\s*)?$").exec(components)):
                    handleAlpha(color[4])

                    return self.setRGB(min(255, parse_int(color[1], 10)) / 255, min(255, parse_int(color[2], 10)) / 255,
                        min(255, parse_int(color[3], 10)) / 255, colorSpace)

                if (color := Regex("^\\s*(\\d+(?:\\.\\d+)?|\\.\\d+)\\%\\s*,\\s*(\\d+(?:\\.\\d+)?|\\.\\d+)\\%\\s*,\\s*(\\d+(?:\\.\\d+)?|\\.\\d+)\\%\\s*(?:,\\s*(\\d+(?:\\.\\d+)?|\\.\\d+)\\s*)?$").exec(components)):
                    handleAlpha(color[4])

                    return self.setRGB(min(100, parse_float(color[1])) / 100, min(100, parse_float(color[2])) / 100,
                        min(100, parse_float(color[3])) / 100, colorSpace)
            elif name == "hsl" or name == "hsla":
                if (color := Regex("^\\s*([+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+))\\s*,\\s*(\\d+(?:\\.\\d+)?|\\.\\d+)\\%\\s*,\\s*(\\d+(?:\\.\\d+)?|\\.\\d+)\\%\\s*(?:,\\s*(\\d+(?:\\.\\d+)?|\\.\\d+)\\s*)?$").exec(components)):
                    handleAlpha(color[4])

                    return self.setHSL(parse_float(color[1]) / 360, parse_float(color[2]) / 100,
                        parse_float(color[3]) / 100, colorSpace)
            else:
                warn("Color: Unknown color model " + text(style))
        elif (m := Regex("^\\#([A-Fa-f\\d]+)$").exec(style)):
            hex = m[1]
            size = length(hex)

            if size == 3:
                return self.setRGB(parse_int(at(hex, 0), 16) / 15, parse_int(at(hex, 1), 16) / 15, parse_int(at(hex, 2),
                    16) / 15, colorSpace)
            elif size == 6:
                return self.setHex(parse_int(hex, 16), colorSpace)
            else:
                warn("Color: Invalid hex color " + text(style))
        elif style and length(style) > 0:
            return self.setColorName(style, colorSpace)

        return self

    def setColorName(self, style, colorSpace=undefined):
        if colorSpace is undefined:
            colorSpace = SRGBColorSpace
        hex = at(_colorKeywords, style.lower())

        if hex is not undefined:
            self.setHex(hex, colorSpace)
        else:
            warn("Color: Unknown color " + text(style))

        return self

    def clone(self, *_):
        return type(self)(self.r, self.g, self.b)

    def copy(self, color, *_):
        self.r = color.r
        self.g = color.g
        self.b = color.b

        return self

    def copySRGBToLinear(self, color):
        self.r = SRGBToLinear(color.r)
        self.g = SRGBToLinear(color.g)
        self.b = SRGBToLinear(color.b)

        return self

    def copyLinearToSRGB(self, color):
        self.r = LinearToSRGB(color.r)
        self.g = LinearToSRGB(color.g)
        self.b = LinearToSRGB(color.b)

        return self

    def convertSRGBToLinear(self):
        self.copySRGBToLinear(self)

        return self

    def convertLinearToSRGB(self):
        self.copyLinearToSRGB(self)

        return self

    def getHex(self, colorSpace=undefined):
        if colorSpace is undefined:
            colorSpace = SRGBColorSpace
        ColorManagement.workingToColorSpace(_color.copy(self), colorSpace)

        return iround(clamp(_color.r * 255, 0, 255)) * 65536 + iround(clamp(_color.g * 255, 0,
            255)) * 256 + iround(clamp(_color.b * 255, 0, 255))

    def getHexString(self, colorSpace=undefined):
        if colorSpace is undefined:
            colorSpace = SRGBColorSpace
        return ("000000" + text(to_string(self.getHex(colorSpace), 16)))[-6:]

    def getHSL(self, target, colorSpace=undefined):
        if colorSpace is undefined:
            colorSpace = ColorManagement.workingColorSpace
        ColorManagement.workingToColorSpace(_color.copy(self), colorSpace)

        r = _color.r
        g = _color.g
        b = _color.b

        max_ = max(r, g, b)
        min_ = min(r, g, b)

        hue = saturation = undefined
        lightness = (min_ + max_) / 2.0

        if min_ == max_:
            hue = 0
            saturation = 0
        else:
            delta = max_ - min_

            saturation = div(delta, max_ + min_) if lightness <= 0.5 else div(delta, 2 - max_ - min_)

            if max_ == r:
                hue = div(g - b, delta) + (6 if g < b else 0)
            elif max_ == g:
                hue = div(b - r, delta) + 2
            elif max_ == b:
                hue = div(r - g, delta) + 4

            hue /= 6

        target.h = hue
        target.s = saturation
        target.l = lightness

        return target

    def getStyle(self, colorSpace=undefined):
        if colorSpace is undefined:
            colorSpace = SRGBColorSpace
        ColorManagement.workingToColorSpace(_color.copy(self), colorSpace)

        r = _color.r
        g = _color.g
        b = _color.b

        if colorSpace != SRGBColorSpace:
            return f"color({colorSpace} {fixed(r, 3)} {fixed(g, 3)} {fixed(b, 3)})"

        return f"rgb({iround(r * 255)},{iround(g * 255)},{iround(b * 255)})"

    def add(self, color=undefined, *_):
        self.r += color.r
        self.g += color.g
        self.b += color.b

        return self

    def addScalar(self, s):
        self.r += s
        self.g += s
        self.b += s

        return self

    def sub(self, color, *_):
        self.r = max(0, self.r - color.r)
        self.g = max(0, self.g - color.g)
        self.b = max(0, self.b - color.b)

        return self

    def multiply(self, color):
        self.r *= color.r
        self.g *= color.g
        self.b *= color.b

        return self

    def multiplyScalar(self, s):
        self.r *= s
        self.g *= s
        self.b *= s

        return self

    def lerp(self, color=undefined, alpha=undefined, *_):
        self.r += (color.r - self.r) * alpha
        self.g += (color.g - self.g) * alpha
        self.b += (color.b - self.b) * alpha

        return self

    def applyMatrix3(self, m):
        r = self.r
        g = self.g
        b = self.b
        e = m.elements

        self.r = e[0] * r + e[3] * g + e[6] * b
        self.g = e[1] * r + e[4] * g + e[7] * b
        self.b = e[2] * r + e[5] * g + e[8] * b

        return self

    def equals(self, c, *_):
        return c.r == self.r and c.g == self.g and same(c.b, self.b)

    def fromArray(self, array, offset=undefined):
        if offset is undefined:
            offset = 0
        self.r = array[offset]
        self.g = array[offset + 1]
        self.b = array[offset + 2]

        return self

    def toArray(self, array=undefined, offset=undefined):
        if array is undefined:
            array = []
        if offset is undefined:
            offset = 0
        put(array, offset, self.r)
        put(array, offset + 1, self.g)
        put(array, offset + 2, self.b)

        return array

    def fromBufferAttribute(self, attribute, index):
        self.r = attribute.getX(index)
        self.g = attribute.getY(index)
        self.b = attribute.getZ(index)

        return self

    def toJSON(self, *_):
        return self.getHex()

    def __iter__(self):
        (yield self.r)
        (yield self.g)
        (yield self.b)

_color = Color()

Color.NAMES = _colorKeywords
