# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/scenes/FogExp2.js, shortened to the used part. Do not edit.
from ...js import Base, Obj, undefined
from ..math.Color import Color

class FogExp2(Base):
    def __init__(self, color, density=undefined):
        if density is undefined:
            density = 0.00025
        self.isFogExp2 = True

        self.name = ""

        self.color = Color(color)

        self.density = density

    def clone(self, *_):
        return FogExp2(self.color, self.density)

    def toJSON(self, *_):
        return Obj(type="FogExp2", name=self.name, color=self.color.getHex(), density=self.density)

