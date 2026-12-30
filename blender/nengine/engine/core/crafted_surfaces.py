# SPDX-License-Identifier: MIT
# Translated from src/core/crafted_surfaces.js. Do not edit.
"""Periodic surface fields. Colour is sRGB, relief is in millimetres."""
import math
from ..js import Obj, freeze_data, rem, undefined
from .math import (ease, hash2, lerp, smoothNoise2, tau)

def fract(x):
    return x - math.floor(x)

def edge(x, *_):
    return min(fract(x), 1 - fract(x))

def wrap(i, n, *_):
    return rem(rem(i, n) + n, n)

def noise(u, v, cols=undefined, rows=undefined, seed=undefined):
    return smoothNoise2(u, v, cols, rows, seed) - 0.5

def travertine(u=undefined, v=undefined, *_):
    # Vein-cut bedding, with pockets concentrated in the softer bands.
    bed = v + 0.045 * noise(u, v, 3, 3, 501) + 0.012 * noise(u, v, 7, 5, 502)
    band = noise(u, bed, 3, 19, 503)
    vein = noise(u, bed, 7, 66, 504)
    pore = ease(0.26, 0.49, noise(u, bed, 101, 91, 505) + 0.34 * band + 0.18 * vein)
    relief = 0.22 * vein - 1.2 * pore
    return Obj(tone=27 * band + 15 * vein - 33 * pore, relief=relief, ao=1 - 0.34 * pore, rough=0.74 + 0.16 * pore)

def terracotta(u=undefined, v=undefined, *_):
    # Four half-staggered courses. Only the exposed lap is visible.
    y = v * 4 + 0.5
    row = wrap(math.floor(y), 4)
    x = u * 4 + 0.25 + rem(row, 2) / 2
    side = ease(0, 0.025, edge(x))
    toe = ease(0, 0.042, edge(y))
    face = toe * side
    arc = 4 * fract(x) * (1 - fract(x))
    kiln = hash2(wrap(math.floor(x), 4), row, 511) - 0.5
    wash = noise(u, v, 15, 11, 512)
    lip = (1 - fract(y)) * toe
    return Obj(tone=20 * kiln + 11 * wash + 8 * arc - 38 * (1 - face) - 12 * fract(y) ** 5,
        relief=face * (1.5 + 2.3 * arc) + 3.5 * lip + 0.3 * wash, ao=0.56 + 0.44 * face,
        rough=0.92 - 0.20 * face + 0.05 * kiln)

def flutedGlass(u=undefined, *_):
    # Sixteen vertical reeds in 192 mm. Narrow valleys separate the rounded crowns.
    t = 2 * fract(u * 16 + 0.5) - 1
    crown = math.sqrt(1 - t * t)
    return Obj(tone=(crown - 0.75) * 26, relief=1.9 * crown, rough=0.04 + 0.075 * (1 - crown))

def herringboneOak(u=undefined, v=undefined, *_):
    # Rotate into 70 mm squares. Ten diagonals alternate five-square blocks.
    # Hash each block's wrapped starting cell so grain follows it across repeats.
    p = (u + v) * 10
    q = (v - u) * 10
    i = math.floor(p)
    j = math.floor(q)
    k = wrap(i - j, 10)
    alongX = k < 5
    x0 = i - k if alongX else i
    y0 = j if alongX else j - (9 - k)
    s = (p - x0 if alongX else q - y0) / 5
    t = q - y0 if alongX else p - x0
    id = wrap(x0, 10) + 10 * wrap(y0, 10)
    plank = hash2(id, 0, 521) - 0.5
    heart = t + 0.065 * noise(s, t, 2, 3, 530 + id)
    fibre = noise(s, heart, 3, 21, 630 + id)
    ring = math.sin(tau * (heart * 8 + 0.34 * noise(s, t, 3, 2, 730 + id)))
    bevel = ease(0, 0.046, min(5 * edge(s), edge(t)))
    return Obj(tone=35 * plank + 14 * fibre + 3 * ring - 43 * (1 - bevel), relief=0.88 * bevel + 0.18 * fibre + 0.04
        * ring, ao=0.7 + 0.3 * bevel, rough=0.72 - 0.23 * bevel + 0.09 * plank)

def verdigris(u=undefined, v=undefined, *_):
    streak = noise(u, v, 39, 5, 841)
    fleck = noise(u, v, 74, 66, 842)
    scale = noise(u, v, 5, 5, 843) + 0.46 * noise(u, v, 16, 16, 844)
    oxide = ease(-0.31, 0.07, scale + 0.36 * streak + 0.31 * fleck)
    return Obj(tone=31 * scale + 14 * streak + 18 * fleck, relief=0.33 * oxide + 0.27 * fleck, accent=1 - oxide,
        metal=1 - oxide, rough=lerp(0.35, 0.77, oxide))

def zellige(u=undefined, v=undefined, *_):
    x = u * 5 + 0.5 + 0.016 * noise(u, v, 6, 32, 851)
    y = v * 5 + 0.5 + 0.016 * noise(u, v, 32, 6, 852)
    col = wrap(math.floor(x), 5)
    row = wrap(math.floor(y), 5)
    kiln = hash2(col, row, 853) - 0.5
    facet = (fract(x) - 0.5) * (hash2(col, row, 854) - 0.5) + (fract(y) - 0.5) * (hash2(col, row, 855) - 0.5)
    d = min(edge(x), edge(y))
    glaze = ease(0.005, 0.018, d)
    bevel = ease(0, 0.049, d)
    ripple = noise(u, v, 16, 16, 856) + 0.15 * noise(u, v, 48, 48, 857)
    return Obj(tone=(35 * kiln + 13 * ripple - 11 * (1 - bevel)) * glaze, relief=bevel * (1.95 + 0.83 * kiln + 2.1
        * facet + 0.51 * ripple), accent=1 - glaze, ao=glaze, rough=lerp(0.91, 0.27 + 0.09 * kiln, glaze))

CRAFTED_SURFACES = freeze_data(Obj(travertine=Obj(tile=[0.96, 0.48], pixels=[384, 192], sample=travertine),
    terracotta=Obj(tile=[0.66, 0.4], pixels=[320, 192], sample=terracotta), flutedGlass=Obj(tile=[0.192, 0.096],
    pixels=[256, 8], sample=flutedGlass), herringboneOak=Obj(tile=[0.7 * math.sqrt(2), 0.7 * math.sqrt(2)], pixels=[512,
    512], sample=herringboneOak), verdigris=Obj(tile=[0.6, 0.6], pixels=[256, 256], sample=verdigris, accent="#A36947"),
    zellige=Obj(tile=[0.5, 0.5], pixels=[320, 320], sample=zellige, accent="#BDAF95")))
