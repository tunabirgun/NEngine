# SPDX-License-Identifier: MIT
# Translated from src/library/venue.js. Do not edit.
"""Static venue furniture, tabletop props, framed reliefs and floor coverings.
All positions are local metres. Front is +Z. Options include x, y, z, yaw,
name and per-part material overrides. Floor coverings sit on existing slabs.
"""
import math
from ..js import (Obj, RangeError, Uint8Array, Uint8ClampedArray, div, fields, freeze_data, irange, iround, is_finite,
    is_integer, merge, nil, rem, text, undefined)
from ..core import three as T
from ..core.math import hash2
from ..validation.spatial_tags import tagProp, tagFurniture, tagSurface
from .common import uid, seat, expose, solidSpan
from .bodies import bodySpec
from .physical import defineVariants, designRow

tau = 2 * math.pi

def frac(value):
    return value - math.floor(value)

def palette(K, overrides=undefined):
    m = K.m
    return merge(Obj(ink=m.night, walnut=m.walnut, wood=m.oak, brass=m.brass, edge=m.bronzeDark, paper=m.paper,
        sepia=m.clay, bakelite=m.castIron, tweed=m.woolTwill, navy=m.slate, felt=m.leather, shade=m.amber,
        grille=m.linen), overrides)

def dimensions(width, depth):
    if not all(is_finite(value) and value > 0 for value in [width, depth]):
        raise RangeError("Expected finite positive dimensions")

def inlay(K, parent, kind, opts, width, depth, pigment):
    pixelWidth, pixelHeight = fields(opts, pixelWidth=512, pixelHeight=512)
    dimensions(width, depth)
    if not all(is_integer(value) and value > 0 and value <= 4096 for value in [pixelWidth, pixelHeight]):
        raise RangeError("Texture dimensions must be integers in [1, 4096]")
    group = seat(K.anchor(parent, uid(kind, opts.name)), opts)
    pixels = Uint8ClampedArray(pixelWidth * pixelHeight * 4)
    for row in irange(pixelHeight):
        for col in irange(pixelWidth):
            x = (div(col + 0.5, pixelWidth) - 0.5) * width
            z = (0.5 - div(row + 0.5, pixelHeight)) * depth
            color = pigment(x, z, col, row)
            index = (row * pixelWidth + col) * 4
            pixels[index] = color[0]
            pixels[index + 1] = color[1]
            pixels[index + 2] = color[2]
            pixels[index + 3] = 255
    map = T.DataTexture(Uint8Array(pixels.buffer), pixelWidth, pixelHeight)
    map.colorSpace = T.SRGBColorSpace
    map.generateMipmaps = True
    map.minFilter = T.LinearMipmapLinearFilter
    map.magFilter = T.LinearFilter
    map.anisotropy = 4
    map.needsUpdate = True
    material = K.mat("#FFFFFF", 0.85, 0, Obj(map=map, polygonOffset=True, polygonOffsetFactor=-1))
    skin = K.mesh(group, T.PlaneGeometry(width, depth), material)
    skin.rotation.x = -math.pi / 2
    skin.userData.nxOpen = "inlay"
    skin.receiveShadow = True
    tagSurface(group, Obj(id=text(group.name) + ".floor", type="floor", topY=0, rect=Obj(minX=-width / 2,
        maxX=width / 2, minZ=-depth / 2, maxZ=depth / 2)))
    return expose(group, Obj(), Obj(), Obj(width=width, depth=depth, pixelWidth=pixelWidth, pixelHeight=pixelHeight))

def createParquet(K=undefined, parent=undefined, opts=undefined, *_):
    """Square basket-weave parquet with a selectable wear centre and sRGB wood tone."""
    if opts is undefined:
        opts = Obj()
    width, depth, blockSize, wearX, wearZ = fields(opts, width=4, depth=4, blockSize=0.546, wearX=0, wearZ=0)
    dimensions(blockSize, depth)
    base = K.hexRGB(K.palette.coal if nil(opts.color) else opts.color)
    def texture(x, z=undefined, i=undefined, j=undefined, *_):
        # Square oak blocks laid in alternating grain directions.
        u = div(x + width / 2, blockSize)
        v = div(z + depth / 2, blockSize)
        bx = math.floor(u)
        bz = math.floor(v)
        rotated = rem(bx + bz, 2) == 0
        across = frac(u if rotated else v) * 4
        along = frac(v if rotated else u)
        plank = hash2(bx * 4 + math.floor(across), bz)
        grain = 2.1 * math.sin(23 * across + 1.7 * math.sin(6 * along + 15 * plank))
        seam = frac(across) < 0.045 or along < 0.016
        traffic = math.exp(-((x - wearX) ** 2 + (z - wearZ) ** 2) * 0.37)
        scuff = abs(frac(14 * across + 0.74 * along) - 0.52) < 0.022 and along < 0.27
        tone = 45 + plank * 16 + grain + traffic * 8 + (hash2(i, j) - 0.5) * 7 - (11 if seam else 0) + (14 if scuff
            else 0)
        return [tone * base[0] / 56, tone * base[1] / 56, tone * base[2] / 56]
    return inlay(K, parent, "Parquet", opts, width, depth, texture)

def createWovenRug(K, parent, opts=undefined, *_):
    """A flat weave with stepped medallions and a contrasting border."""
    if opts is undefined:
        opts = Obj()
    width, depth, colors = fields(opts, width=3.5, depth=2, colors=Obj())
    p = K.palette
    field = K.hexRGB(p.coal if nil(colors.field) else colors.field)
    borderInk = K.hexRGB(p.brass if nil(colors.border) else colors.border)
    motif = K.hexRGB(p.ash if nil(colors.motif) else colors.motif)
    diamond = K.hexRGB(p.ash if nil(got := colors.motif if nil(colors.diamond) else colors.diamond) else got)
    ground = K.hexRGB(p.blueShade if nil(colors.ground) else colors.ground)
    center = K.hexRGB(p.raised if nil(colors.center) else colors.center)
    shadow = K.hexRGB(p.recess if nil(colors.shadow) else colors.shadow)
    def tapestry(x=undefined, z=undefined, i=undefined, j=undefined, *_):
        border = min(width / 2 - abs(x), depth / 2 - abs(z))
        d = abs(x) + 1.5 * abs(z)
        lattice = abs(frac(x / 0.4) - 0.5) + abs(frac(z / 0.32) - 0.5)
        stepped = div(iround(abs(z) * 16), 16) + abs(frac(x / 1.16 + 0.5) - 0.5)
        rgb = field
        if border < 0.033 or border > 0.131 and border < 0.164:
            rgb = borderInk
        elif border < 0.125:
            rgb = motif if lattice > 0.39 and lattice < 0.59 else ground
        elif stepped < 0.30 or d < 0.42:
            rgb = center
        elif stepped < 0.333 or lattice < 0.125 and border > 0.20:
            rgb = diamond
        elif stepped < 0.40:
            rgb = shadow
        pile = (0.95 + 0.05 * math.sin(x * 17 + 0.7 * math.cos(25 * z))) * (0.84 + hash2(i, j) * 0.25)
        return [rgb[0] * pile, rgb[1] * pile, rgb[2] * pile]
    return inlay(K, parent, "WovenRug", opts, width, depth, tapestry)

def createFramedPortrait(K=undefined, parent=undefined, opts=undefined, *_):
    """Wall relief. The placement anchor is the centre of the rear mounting plane."""
    if opts is undefined:
        opts = Obj()
    width, height, hat, mirror, guitar = fields(opts, width=0.36, height=0.46, hat=True, mirror=False, guitar=True)
    dimensions(width, height)
    if min(width, height) <= 0.1:
        raise RangeError("Frame must exceed 0.1 m on both sides")
    m = palette(K, opts.materials)
    box, egg, rod = K.box, K.egg, K.rod
    mount = seat(K.anchor(parent, uid("FramedPortrait", opts.name)), opts)
    print_ = K.group(mount, 0, 0, 0.023)
    box(print_, m.walnut, 0, 0, 0, width, height, 0.046)
    box(print_, m.paper, 0, 0, 0.027, width - 0.04, height - 0.04, 0.009)
    box(print_, m.sepia, 0, 0, 0.033, width - 0.074, height - 0.074, 0.006)
    subject = K.group(print_, 0, -0.012, 0.04)
    subject.scale.setScalar(min(width, height) - 0.10)
    subject.scale.x *= -1 if mirror else 1
    egg(subject, m.ink, -0.09, 0.245, 0, 0.105, 0.135, 0.014)
    egg(subject, m.ink, -0.095, -0.068, 0, 0.211, 0.34, 0.020)
    if hat:
        egg(subject, m.ink, -0.084, 0.331, 0.009, 0.177, 0.029, 0.011)
        egg(subject, m.ink, -0.091, 0.371, 0.011, 0.112, 0.061, 0.015)
    if guitar:
        egg(subject, m.paper, -0.167, -0.155, 0.03, 0.18, 0.167, 0.014)
        egg(subject, m.ink, -0.067, -0.115, 0.047, 0.055, 0.055, 0.016)
        rod(subject, m.paper, [-0.024, -0.094, 0.042], [0.368, 0.123, 0.042], 0.022)
    else:
        rod(subject, m.ink, [0.34, -0.409, 0], [0.34, 0.23, 0], 0.021)
        rod(subject, m.ink, [0.34, 0.23, 0], [0.12, 0.23, 0], 0.036)
        rod(subject, m.ink, [0, -0.24, 0], [0.203, 0.219, 0], 0.041)
    tagProp(mount, merge(Obj(id=mount.name, mounted=True, bottomY=-height / 2), bodySpec(mount,
        VENUE_VARIANTS["decor.framed_portrait"])))
    return expose(mount, Obj(), Obj(), Obj(width=width, height=height))

def createJukebox(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    m = palette(K, opts.materials)
    box, rod, roundedBox, pipe, cyl = K.box, K.rod, K.roundedBox, K.pipe, K.cyl
    cabinet = seat(K.anchor(parent, uid("Jukebox", opts.name)), opts)
    shade, grille = m.shade, m.grille
    roundedBox(cabinet, m.ink, 0, 0.061, 0, 0.648, 0.122, 0.465, Obj(radius=0.02))
    roundedBox(cabinet, m.walnut, 0, 0.593, 0, 0.701, 1.09, 0.47, Obj(radius=0.044))
    box(cabinet, grille, 0, 0.413, 0.236, 0.51, 0.535, 0.017)
    for s in [-1, 1]:
        box(cabinet, m.brass, 0.269 * s, 0.410, 0.238, 0.018, 0.55, 0.024)
        box(cabinet, m.bakelite, s * 0.296, 0.66, 0.237, 0.043, 0.88, 0.034)
        box(cabinet, shade, s * 0.296, 0.511, 0.257, 0.024, 0.637, 0.012)
        for i in range(-3, 3 + 1):
            offset = i * 0.122
            start = max(-0.24, offset - 0.24)
            end = min(0.24, offset + 0.24)
            rod(cabinet, m.wood, [start * s, 0.414 + start - offset, 0.254], [end * s, 0.414 + end - offset, 0.254],
                0.006)
    # Slanted title-card bank above the speaker.
    titles = K.group(cabinet, 0, 0.932, 0.206)
    titles.rotation.x = -0.38
    roundedBox(titles, m.bakelite, 0, 0, 0, 0.548, 0.327, 0.075, Obj(radius=0.018))
    for i in range(4):
        for j in range(6):
            box(titles, shade if (i + j) % 5 else m.paper, (i - 1.5) * 0.124, (j - 2.5) * 0.045, 0.037, 0.112, 0.035,
                0.005)
    box(cabinet, m.wood, 0, 0.726, 0.258, 0.555, 0.058, 0.094)
    for i in range(12):
        box(cabinet, m.paper, (i - 5.5) * 0.039, 0.746, 0.306, 0.029, 0.019, 0.033)
    cyl(cabinet, m.brass, 0, 0.424, 0.258, 0.054, 0.017, 18).rotation.x = math.pi / 2
    pipe(cabinet, m.brass, [[-0.315, 0.18, 0.252], [-0.315, 1.030, 0.252], [-0.282, 1.113, 0.232], [0, 1.118, 0.22],
        [0.282, 1.113, 0.232], [0.315, 1.030, 0.252], [0.315, 0.18, 0.252]], 0.012, 8, False, 30)
    tagFurniture(cabinet, merge(bodySpec(cabinet, VENUE_VARIANTS["device.jukebox"]), id=cabinet.name, kind="jukebox",
        solids=[solidSpan("cabinet", -0.351, 0.351, 0, 1.14, -0.235, 0.323)]))
    return expose(cabinet, Obj(), Obj(titles=titles), Obj(width=0.702, height=1.14, depth=0.558))

def createCoatStand(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    m = palette(K, opts.materials)
    rod, pipe, lathe, egg, cyl, ring = K.rod, K.pipe, K.lathe, K.egg, K.cyl, K.ring
    stand = seat(K.anchor(parent, uid("CoatStand", opts.name)), opts)
    for i in range(4):
        a = tau * (i + 0.5) / 4
        x = math.cos(a)
        z = math.sin(a)
        pipe(stand, m.walnut, [[0, 0.23, 0], [0.085 * x, 0.142, 0.085 * z], [0.26 * x, 0.083, 0.26 * z], [0.296 * x,
            0.021, 0.296 * z]], 0.020)
        pipe(stand, m.wood, [[0, 1.57, 0], [0.154 * x, 1.505, 0.154 * z], [0.255 * x, 1.585, 0.255 * z], [0.23 * x,
            1.72, 0.23 * z], [0.153 * x, 1.793, 0.153 * z]], 0.015)
        cyl(stand, m.walnut, 0.296 * x, 0.0105, 0.296 * z, 0.019, 0.021, 12)
        egg(stand, m.brass, 0.153 * x, 1.793, 0.153 * z, 0.023)
    cyl(stand, m.walnut, 0, 0.998, 0, 0.028, 1.751, 18, 0.022)
    egg(stand, m.wood, 0, 1.9, 0, 0.04, 0.058, 0.04)
    for s in [-1, 1]:
        coat = K.group(stand, 0.148 * s, 1.585, 0.154 * s)
        coat.rotation.y = math.pi / 4
        coat.rotation.z = 0.04 * s
        fabric = m.tweed if s < 0 else m.navy
        drop = 1.042 if s < 0 else 0.815
        lathe(coat, fabric, [[0, -drop], [0.17, -drop], [0.16, -drop + 0.10], [0.121, -0.214], [0.145, -0.133], [0.099,
            -0.069], [0.058, -0.028], [0.041, 0.022], [0, 0.018]], 0, 0, 0, 22).scale.z = 0.58
        for side in [-1, 1]:
            pipe(coat, fabric, [[side * 0.074, -0.076, 0.004], [side * 0.133, -0.112, 0.026], [side * 0.139, -0.35,
                0.039], [side * 0.135, -0.628, 0.079]], 0.038, 10)
            rod(coat, m.edge, [0.049 * side, -0.054, 0.032], [0.016 * side, -0.228, 0.076], 0.012)
        for j in range(4):
            egg(coat, m.wood, 0.023, -0.28 - 0.092 * j, 0.082, 0.009)
    hat = K.group(stand, -0.107, 1.782, 0.11)
    hat.rotation.z = 0.29
    egg(hat, m.felt, 0, 0, 0, 0.164, 0.014, 0.143)
    lathe(hat, m.felt, [[0, 0], [0.112, 0.003], [0.103, 0.091], [0.053, 0.111], [0, 0.097]])
    ring(hat, m.edge, 0, 0.031, 0, 0.109, 0.011)
    tagFurniture(stand, merge(bodySpec(stand, VENUE_VARIANTS["stand.coat_stand"]), id=stand.name, kind="coatStand",
        solids=[solidSpan("feet", -0.23, 0.23, 0, 0.24, -0.23, 0.23), solidSpan("post", -0.028, 0.028, 0.24, 1.96,
        -0.028, 0.028), solidSpan("garments", -0.32, 0.36, 0.53, 1.90, -0.27, 0.33)]))
    return expose(stand, Obj(), Obj(hat=hat), Obj(height=1.96))

def createCashRegister(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    m = palette(K, opts.materials)
    box, roundedBox, cyl = K.box, K.roundedBox, K.cyl
    till = seat(K.anchor(parent, uid("CashRegister", opts.name)), opts)
    roundedBox(till, m.walnut, 0, 0.039, 0, 0.365, 0.078, 0.321, Obj(radius=0.012))
    box(till, m.wood, 0, 0.039, 0.165, 0.328, 0.052, 0.013)
    box(till, m.brass, 0, 0.04, 0.178, 0.079, 0.011, 0.019)
    roundedBox(till, m.bakelite, 0, 0.145, -0.046, 0.344, 0.169, 0.229, Obj(radius=0.023))
    roundedBox(till, m.walnut, 0, 0.257, -0.073, 0.332, 0.147, 0.164, Obj(radius=0.035))
    box(till, m.brass, 0, 0.27, -0.163, 0.272, 0.095, 0.019)
    box(till, m.ink, 0, 0.27, -0.174, 0.25, 0.076, 0.009)
    shoulder = box(till, m.bakelite, 0, 0.107, 0.074, 0.326, 0.063, 0.172)
    shoulder.rotation.x = 0.63
    for i in range(4):
        box(till, m.paper, (i - 1.5) * 0.042, 0.27, -0.180, 0.029, 0.033, 0.005)
        for j in range(5):
            cyl(till, m.wood, (j - 2) * 0.054, 0.111 + i * 0.028, 0.139 - i * 0.036, 0.014, 0.052, 10)
            cyl(till, m.brass if i == 3 else m.paper, (j - 2) * 0.054, 0.14 + i * 0.028, 0.139 - i * 0.036, 0.016,
                0.008, 10)
    tagProp(till, merge(Obj(id=till.name, restOn=opts.restOn), bodySpec(till, VENUE_VARIANTS["device.cash_register"])))
    return expose(till, Obj(), Obj(), Obj(width=0.365, height=0.3305))

def createRotaryPhone(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    m = palette(K, opts.materials)
    roundedBox, cyl, pipe, egg = K.roundedBox, K.cyl, K.pipe, K.egg
    phone = seat(K.anchor(parent, uid("RotaryPhone", opts.name)), opts)
    roundedBox(phone, m.bakelite, 0, 0.041, 0, 0.206, 0.082, 0.186, Obj(radius=0.018))
    dial = K.group(phone, 0, 0.083, 0.031)
    dial.rotation.x = 0.23
    cyl(dial, m.brass, 0, 0.002, 0, 0.061, 0.008, 24)
    cyl(dial, m.paper, 0, 0.009, 0, 0.026, 0.004, 16)
    for j in range(9):
        cyl(dial, m.ink, 0.044 * math.cos(tau * j / 10), 0.008, 0.044 * math.sin(tau * j / 10), 0.008, 0.005, 8)
    pipe(phone, m.ink, [[-0.115, 0.113, -0.042], [-0.094, 0.145, -0.046], [0, 0.15, -0.052], [0.094, 0.145, -0.046],
        [0.115, 0.113, -0.042]], 0.024)
    for side in [-1, 1]:
        egg(phone, m.bakelite, side * 0.111, 0.104, -0.041, 0.039, 0.032, 0.034)
    pipe(phone, m.ink, [[-0.129, 0.101, -0.042], [-0.126, 0.04, 0.061], [-0.09, 0.014, 0.103], [0.036, 0.012, 0.119],
        [0.095, 0.018, 0.068]], 0.005)
    tagProp(phone, merge(Obj(id=phone.name, restOn=opts.restOn), bodySpec(phone,
        VENUE_VARIANTS["device.rotary_phone"])))
    return expose(phone, Obj(), Obj(dial=dial), Obj(width=0.30))

VENUE_CATALOG = freeze_data(Obj(createParquet=createParquet, createWovenRug=createWovenRug,
    createFramedPortrait=createFramedPortrait, createJukebox=createJukebox, createCoatStand=createCoatStand,
    createCashRegister=createCashRegister, createRotaryPhone=createRotaryPhone))

# Variant rows of the venue factories. Floor coverings are drawn as inlays without thickness,
# so their rows state a nominal one and no body is measured.
VENUE_VARIANTS = defineVariants([merge(designRow(Obj(id="decor.parquet", family="decor",
    label="Basket-weave oak parquet", factory="createParquet", eraStart=1680, eraEnd=None, culture=["french",
    "european"], style="basket_weave", size=[4, 4, 0.022], range=Obj(w=[0.5, 12], d=[0.5, 12]), kg=248,
    materials=["oak"])), note="Nominal board thickness; the inlay itself is a plane"),
    merge(designRow(Obj(id="decor.woven_rug", family="decor", label="Flat-woven medallion rug",
    factory="createWovenRug", eraStart=1600, eraEnd=None, culture=["anatolian", "persian"], style="medallion",
    size=[3.5, 2, 0.008], range=Obj(w=[0.5, 7], d=[0.5, 5]), kg=14, materials=["wool"])),
    note="Nominal pile thickness; the inlay itself is a plane"), designRow(Obj(id="decor.framed_portrait",
    family="decor", label="Framed relief portrait", factory="createFramedPortrait", eraStart=1880, eraEnd=None,
    culture=["european", "american"], style="silhouette", size=[0.36, 0.08, 0.46], range=Obj(w=[0.12, 1.2], d=[0.03,
    0.12], h=[0.12, 1.5]), kg=3, materials=["walnut", "paper"], body=Obj(material=Obj(walnut=Obj(fill=0.3),
    clay=Obj(material="paper"), night=Obj(material="paper")), fallback="paper"))), designRow(Obj(id="device.jukebox",
    family="device", form="cabinet", label="Mid-century jukebox", factory="createJukebox", eraStart=1940, eraEnd=1965,
    culture=["american"], style="mid_century", size=[0.701, 0.557, 1.139], kg=99, materials=["walnut", "bakelite",
    "brass", "acrylic", "oak", "linen", "paper"], body=Obj(material=Obj(walnut=Obj(density=210),
    castIron=Obj(material="bakelite", fill=0.25), night=Obj(material="oak", fill=0.3), amber=Obj(material="acrylic"),
    brass=Obj(fill=0.4)), fallback="walnut"))), designRow(Obj(id="stand.coat_stand", family="stand", form="frame",
    label="Coat stand with two coats and a hat", factory="createCoatStand", eraStart=1860, eraEnd=None,
    culture=["austrian", "european"], style="bentwood", size=[0.669, 0.592, 1.958], kg=9.8, materials=["walnut", "oak",
    "brass", "wool", "felt"], body=Obj(material=Obj(woolTwill=Obj(density=45), slate=Obj(density=45),
    leather=Obj(density=60), bronzeDark=Obj(material="wool")), fallback="wool"))),
    designRow(Obj(id="device.cash_register", family="device", form="desktop", label="Counter cash register",
    factory="createCashRegister", eraStart=1890, eraEnd=1960, culture=["american"], style="key_register", size=[0.365,
    0.37, 0.331], kg=25, materials=["walnut", "steel", "brass", "oak", "paper", "bakelite"],
    body=Obj(material=Obj(walnut=Obj(fill=0.45), castIron=Obj(density=900), night=Obj(material="bakelite")),
    fallback="bakelite"))), designRow(Obj(id="device.rotary_phone", family="device", form="desktop",
    label="Rotary desk telephone", factory="createRotaryPhone", eraStart=1930, eraEnd=1985, culture=["european",
    "american"], style="bakelite", size=[0.3, 0.22, 0.175], kg=3, materials=["bakelite", "brass", "paper"],
    body=Obj(material=Obj(castIron=Obj(material="bakelite", fill=0.35), night=Obj(material="bakelite")),
    fallback="bakelite")))])
