# SPDX-License-Identifier: MIT
# Translated from src/library/ferry_emblem.js. Do not edit.
"""Painted emblem used on the Karaköy entrance and on the liners.
https://sehirhatlari.istanbul/tr/gemiler/ms-baris-manco-eski-adi-inciburnu-131
https://sehirhatlari.istanbul/tr/gemiler/pasabahce-2110
"""
import math
from ..js import fill, rem, take, truthy, undefined
from .streetscape.raster import ellipse, rectPath

def crossedAnchors(sheet, cx, cy, size, paper="#F7F4E9"):
    red = "#CE2038"
    def disk(x, y, r, c):
        return fill(sheet, ellipse(cx + x * size, cy + y * size, r * size, r * size, 60), c)
    def loop(x, y, r):
        disk(x, y, r, red)
        disk(x, y, r * 0.52, paper)
    for side in [-1, 1]:
        def point(item, *_, side=side):
            x, y = take(item, 2)
            return [cx + side * x * size, cy + y * size]
        def line(p, w=undefined, *_):
            return sheet.line([point(v) for v in p], w * size, red)
        line([[-0.27, -0.163], [0.232, 0.405]], 0.053)
        line([[-0.278, -0.027], [-0.135, -0.153]], 0.045)
        loop(-0.284, -0.182, 0.058)
        line([[-0.031, 0.205], [-0.03, 0.288], [0.018, 0.381], [0.104, 0.424], [0.219, 0.416], [0.324, 0.357], [0.385,
            0.261], [0.378, 0.164], [0.335, 0.095]], 0.064)
        fill(sheet, [[point(v) for v in [[-0.113, 0.25], [-0.008, 0.121], [0.06, 0.291], [-0.019, 0.236]]]], red)
        fill(sheet, [[point(v) for v in [[0.413, 0.088], [0.259, 0.02], [0.281, 0.193], [0.338, 0.117]]]], red)
        line([[0.225, 0.39], [0.275, 0.462]], 0.05)
    disk(0, -0.306, 0.129, red)
    disk(0, -0.342, 0.109, paper)
    def fn(_, i):
        a = i * math.pi / 5
        r = size * (0.028 if truthy(rem(i, 2)) else 0.071)
        return [cx + math.sin(a) * r, cy - 0.431 * size - math.cos(a) * r]
    fill(sheet, [[fn(undefined, i) for i in range(10)]], red)

def funnelMark(sheet, x, y, size, paper="#F7F4E9"):
    ochre = "#EEA306"
    def band(dy, h=undefined, w=undefined, color=undefined, *_):
        return fill(sheet, rectPath(x - size * w / 2, y + size * dy, size * w, size * h), color)
    band(-0.494, 0.075, 0.764, "#24282B")
    band(-0.417, 0.085, 0.79, ochre)
    band(-0.333, 0.67, 0.84, paper)
    crossedAnchors(sheet, x, y, 0.64, paper)
    band(0.334, 0.106, 0.967, ochre)
    band(0.442, 0.05, 1.025, "#24282B")

