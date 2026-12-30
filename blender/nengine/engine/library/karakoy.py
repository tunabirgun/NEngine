# SPDX-License-Identifier: MIT
# Translated from src/library/karakoy.js. Do not edit.
"""The two shores of the transfer joint are independent. Buildings and
street furniture stay on land while the pontoon can heave and pitch.
"""
import math
from ..js import Obj, RangeError, every, fields, freeze_data, is_finite, is_integer, merge, nil, rem, text, undefined
from .common import seat, uid, expose
from .karakoy_terminal import createKarakoyTerminal
from .karakoy_cafes import buildKarakoyCafes
from .karakoy_east import buildKarakoyEast
from .karakoy_stalls import createQuayNewsstand, createSimitCart
from .flags import createFlag
from .outdoor import createParkBench
from ..validation.spatial_tags import tagSurface
from .ship_geometry import shipyard

pi = math.pi
QUAY_SECTION = freeze_data(Obj(west=-64.2, east=113.6, front=90, rear=-44.6))
# An additional half-length toward Galataport, with the original pier origin.
LONG_QUAY = freeze_data(merge(QUAY_SECTION, east=QUAY_SECTION.east + 0.5 * (QUAY_SECTION.east - QUAY_SECTION.west),
    gardenWest=96.6, gardenFront=9.4))
OPEN_QUAY = freeze_data(merge(LONG_QUAY, west=-101))

def globeLamp(K, root, x, z):
    post = K.m.castIron
    K.lathe(root, post, [[0, 0], [0.163, 0], [0.162, 0.131], [0.122, 0.155], [0.09, 0.69], [0.103, 0.734], [0.061,
        0.82], [0.051, 2.86], [0.073, 2.91], [0.072, 3.02], [0, 3.02]], x, 0, z, 14)
    for s in [-1, 0, 1]:
        K.pipe(root, post, [[x, 2.61, z], [x + s * 0.186, 2.713, z], [x + s * 0.371, 2.772, z], [x + s * 0.386, 2.945,
            z]], 0.028)
        K.cyl(root, post, x + s * 0.386, 2.99, z, 0.092, 0.104, 12)
        K.egg(root, K.m.gasGlow, x + s * 0.386, 3.181, z, 0.185, 0.185, 0.185, 16)

def promenade(K, bank, slice=undefined, bounds=undefined):
    g = K.group(bank)
    b = shipyard(K, g)
    # The grey rectangular setts are staggered in alternate rows. Expansion
    # strips carry through the full walking lane toward the granite coping.
    src = bounds if slice else Obj(west=-67, east=91)
    west, east = src.west, src.east
    K.box(g, K.m.ashlar, (west + east) / 2, -1.598, -9.54, east - west, 3.125, 19.08)
    mix = [0xa99e8f, 0xafa395, 0xaba193, 0xb1a89b, 0xb3a99a, 0xa89e93, 0xafa999, 0xa79e91, 0xafa392]
    for i in range(72):
        for j in range(math.floor(west / 0.45), math.ceil(east / 0.45) + 1):
            x = (j + i % 2 * 0.5) * 0.45
            z = -0.13 - i * 0.256
            if x - 0.223 < west or x + 0.223 > east:
                continue
            mark = i == 11 or i == 50 or rem(j, 14) == 0 and (i > 11 and i < 51)
            tone = 0x655f56 if mark else mix[rem(abs(math.floor(math.sin(i * 671 + j * 183.07) * 16310)), len(mix))]
            b.box(tone, x, -0.028, z, 0.444, 0.055, 0.251)
    for i in range(math.ceil(west / 1.2), math.floor(east / 1.2) + 1):
        x = 1.2 * i
        if abs(x) < 13.6 or x - 0.6 < west or x + 0.6 > east:
            continue
        if slice and not nil(bounds.gardenWest) and x > bounds.gardenWest:
            continue
        b.box(0xd0bd9f, x, 0.041, -0.421, 1.194, 0.093, 0.841)
        if rem(i, 4) == 0:
            b.post(0x534740, x, 0.181, -0.371, 0.085, 0.214)
            b.post(0x4b3b34, x, 0.293, -0.371, 0.137, 0.055)
    for s in [-1, 1]:
        x = s * 14.36
        K.pipe(g, K.mat("#E5A329", 0.5, 0.32), [[x, 0, -0.4], [x, 1.66, -0.4], [x, 1.82, -0.102], [x, 1.63, 0.076]],
            0.089)
        K.pipe(g, K.m.castIron, [[x, 1.652, 0.057], [x, 0.824, 0.483], [x, 0.203, 1.164], [s * 13.591, 0.134, 2.907]],
            0.037)
        # The hose ends in a coupling on the junction box at the edge of the pontoon.
        K.rod(g, K.m.stainless, [s * 13.6, 0.139, 2.8], [s * 13.584, 0.133, 3.0], 0.052)
        b.box(0x6a7173, s * 13.5, 0.14, 3.12, 0.3, 0.26, 0.26)
        b.box(0xe5a329, s * 13.5, 0.284, 3.12, 0.33, 0.028, 0.29)
        for j in range(3):
            z = -0.36 - j * 0.164
            for k in range(32):
                link = K.ring(g, K.m.castIron, s * (12.9 + 0.149 * k), 0.122 + 0.024 * (k % 2), z, 0.084, 0.022, 10, 6)
                link.rotation.set(0.23 if k % 2 else pi / 2, 0, 0)
                link.scale.x = 1.24
        for j in range(6):
            x_2 = s * (13.21 + 1.92 * j)
            b.post(0x6a7173, x_2, 0.919, -1.31, 0.027, 1.84)
            b.box(0x90887a, x_2, 0.082, -1.31, 0.47, 0.164, 0.4)
            if j == 5:
                continue
            for n in range(14):
                b.box(0x898d8e, x_2 + s * (0.054 + n * 0.139), 0.94, -1.31, 0.007, 1.75, 0.008)
            for n in range(10):
                b.box(0x85898a, x_2 + s * 0.96, 0.097 + n * 0.19, -1.31, 1.92, 0.009, 0.008)
    approach = [-95.6, -88.7, -81.8, -74.9, -68] if bounds is OPEN_QUAY else []
    # The front of a park bench is local +Z, toward the Bosphorus.
    for x in [*approach, -61.1, -54.2, -47.3, -28.2, 26, 32.9, 39.8, 46.7, 53.6]:
        if x < west + 1 or x > east - 4:
            continue
        globeLamp(K, g, x, -1.34)
        createParkBench(K, bank, Obj(x=x + 2.28, z=-1.82, width=2.45, yaw=0, materials=Obj(wood=K.m.walnut,
            iron=K.m.castIron)))
    flags = []
    for i, variant in enumerate(["turkish", "ferry", "municipal"]):
        x = -19.31 - 2.19 * i
        h = 10.94 - i * 0.66
        K.cylOn(g, K.m.stainless, x, 0, -0.995, 0.062, h, 14, 0.039)
        K.egg(g, K.m.brass, x, h, -0.995, 0.086)
        flags.append(createFlag(K, bank, Obj(variant=variant, x=x, y=h - 1.525, z=-0.995, yaw=2.48, width=2.1,
            height=1.4, seed=23 + i)))
    for x in [-32, 23, 50]:
        if x > east - 1:
            continue
        b.post(0x696F75, x, 4.24, -3.4, 0.072, 8.48)
        for s in [-1, 1]:
            b.box(0x4b5661, x + s * 0.335, 8.476, -3.4, 0.583, 0.098, 0.427, [0, 0, s * 0.207])
    b.finish()
    K.applyShadowDefaults(g)
    K.bakeStaticGroup(g)
    return flags

def createKarakoyWaterfront(K, parent, opts=undefined):
    if opts is undefined:
        opts = Obj()
    deckY, seed, slice = fields(opts, deckY=1.45, seed=155, slice=False)
    if not is_finite(deckY) or not is_integer(seed):
        raise RangeError("Invalid deck or seed")
    root = seat(K.anchor(parent, uid("KarakoyWaterfront", opts.name)), opts)
    bank = K.anchor(root, "Rıhtım Caddesi", 0, deckY, 0)
    terrace = K.anchor(bank, "Frontage", 0, 0, -17.63)
    cafes = buildKarakoyCafes(K, terrace)
    offices = buildKarakoyEast(K, terrace, Obj(slice=slice))
    terminal = createKarakoyTerminal(K, root, Obj(deckY=deckY, seed=seed))
    bounds = OPEN_QUAY if slice and opts.openView else LONG_QUAY if slice and opts.extended else QUAY_SECTION
    flags = [*promenade(K, bank, slice, bounds), *offices.userData.flags]
    kiosk = createQuayNewsstand(K, bank, Obj(x=-38.98, z=-2.14, yaw=pi))
    carts = [createSimitCart(K, bank, Obj(x=x, z=-2.869, yaw=pi)) for x in [-25.31, -17.219]]
    bridge = K.dynamic(bank, "apron", 0, 0.025, -3.72)
    K.box(bridge, K.mat("#565052", 0.8, 0.224), 0, -0.046, 0, 23.746, 0.078, 1)
    for x in [-11.79, -7.873, -3.94, 0, 3.94, 7.873, 11.79]:
        K.box(bridge, K.m.stainless, x, -0.005, 0, 0.039, 0.012, 1)
    K.applyShadowDefaults(bridge)

    def update(t=undefined, opts=undefined, *_):
        wind, heave, pitch = fields(opts, wind=6, heave=0, pitch=0)
        if not every([t, wind, heave, pitch], is_finite) or wind < 0 or abs(heave) > 0.25 or abs(pitch) > 0.01:
            raise RangeError("Invalid time, wind or pontoon travel")
        for f in flags:
            f.userData.api.update(t, Obj(wind=wind, yaw=2.48 + 0.138 * math.sin(t * 0.66)))
        terminal.rotation.x = pitch
        terminal.position.y = deckY + heave - deckY * math.cos(pitch)
        terminal.position.z = -deckY * math.sin(pitch)
        bridge.rotation.x = -math.atan2(heave, 3.72)
        bridge.scale.z = math.hypot(3.72, heave)

    # Put the pivot at the shore end of the hinged plate.
    for mesh in bridge.children:
        mesh.position.z = 0.5
    update(0)
    tagSurface(root, Obj(id=text(root.name) + ".quay", type="floor", topY=deckY,
        rect=Obj(minX=bounds.west if slice else -64, maxX=bounds.east if slice else 88, minZ=-17.63, maxZ=0)))
    return expose(root, Obj(update=update), Obj(bank=bank, terminal=terminal, cafes=cafes, offices=offices, flags=flags,
        kiosk=kiosk, carts=carts, bridge=bridge), Obj(deckY=deckY, seed=seed, slice=slice))

