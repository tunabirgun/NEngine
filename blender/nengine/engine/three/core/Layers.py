# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/core/Layers.js, shortened to the used part. Do not edit.
from ...js import Base, i32, u32, undefined

class Layers(Base):
    def __init__(self):
        self.mask = i32(1)

    def set(self, layer=undefined, *_):
        self.mask = 1 << (layer & 31) & 0xFFFFFFFF

    def test(self, layers, *_):
        return i32(u32(self.mask) & u32(layers.mask)) != 0

    def isEnabled(self, layer=undefined):
        return i32(u32(self.mask) & (1 << (layer & 31) & 0xFFFFFFFF)) != 0

