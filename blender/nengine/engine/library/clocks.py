# SPDX-License-Identifier: MIT
# Translated from src/library/clocks.js. Do not edit.
"""NEngine Historical Timepieces Catalog (1:1 Metres)

Tall 19th-century longcase pendulum clocks (`ebony_gothic`, `walnut_tallcase`):
  - Carved architectural hood with pointed-arch spires or swan-neck pediment & finials.
  - Recessed aged ivory/brass dial rendered deterministically via pure-CPU DataTexture
    with crisp Roman numerals (I–XII), minute chapter ring, and independent hour/minute hands.
  - Glazed waist door revealing a gleaming turned brass lenticular pendulum bob and twin
    hanging brass counterweights on fine chains.
  - Frame-pure `api.setTime(t, opts)` with zero per-frame allocations, exact integer harmonic
    loop support, and bit-exact 3-order seek parity.
"""
import math
from ..js import (Map, Obj, RangeError, Uint8Array, at, default, div, freeze_data, get, i32, irange, iround, join, keys,
    merge, nil, number, parse_int, power, replace, take, text, truthy, u32, undefined)
from ..core import three as T
from ..core.math import clamp, hash2, lerp, smoothNoise2
from ..validation.spatial_tags import tagFurniture, tagSurface
from .common import (expose, seat, solidBox, solidSpan, uid)
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants, designRow
from .joinery import barProfile, moulding, openingPath
from .vessels.forms import beadGeometry, revolveGeometry, turnedGeometry

PI = math.pi
TAU = PI * 2
sin = math.sin
cos = math.cos

CLOCK_SOURCES = freeze_data(Obj(VAM_LONGCASE="Victoria and Albert Museum, 19th-century Gothic Revival and tallcase pendulum clocks (case dimensions and proportions)",
    MET_LONGCASE="The Metropolitan Museum of Art, tallcase longcase clock records (plinth, waist, and arched hood ratios)"))

CLOCK_CATALOG = freeze_data(Obj(ebony_gothic=freeze_data(Obj(style="ebony_gothic",
    label="Gothic Revival Ebony Longcase Clock", width=0.48, depth=0.34, height=2.18, eraStart=1815, eraEnd=1920,
    woodColor="#1E1B1C", trimColor="#171516", dialTint="#D2C8B2")),
    walnut_tallcase=freeze_data(Obj(style="walnut_tallcase", label="Walnut Tallcase Grandfather Clock", width=0.48,
    depth=0.34, height=2.18, eraStart=1720, eraEnd=1920, woodColor="#4A3122", trimColor="#362217",
    dialTint="#D8CEB8"))))

CLOCK_BODY_RULES = freeze_data(Obj(fallback="walnut", mesh=freeze_data(Obj(plinth=freeze_data(Obj(material="ebony",
    fill=0.92)), plinthMould=freeze_data(Obj(material="ebony", fill=0.92)), waistBack=freeze_data(Obj(material="oak",
    fill=0.5)), waistLeft=freeze_data(Obj(material="oak", fill=0.5)), waistRight=freeze_data(Obj(material="oak",
    fill=0.5)), hoodBody=freeze_data(Obj(material="oak", fill=0.25)), pendulumBob=freeze_data(Obj(material="brass",
    fill=1.0)), weightL=freeze_data(Obj(material="brass", fill=1.0)), weightR=freeze_data(Obj(material="brass",
    fill=1.0)), glass=freeze_data(Obj(mode="skip")))),
    material=freeze_data(Obj(clock_ebony=freeze_data(Obj(material="ebony", fill=0.48)),
    clock_walnut=freeze_data(Obj(material="walnut", fill=0.48)), clock_brass=freeze_data(Obj(material="brass",
    fill=0.95)), clock_iron=freeze_data(Obj(material="castIron", fill=0.85)),
    clock_dial=freeze_data(Obj(material="brass", fill=0.45)), nightGlass=freeze_data(Obj(mode="skip"))))))

CLOCK_VARIANTS = defineVariants([designRow(Obj(id="instrument.pendulum_clock_ebony_gothic", family="instrument",
    label="Gothic Revival Ebony Longcase Clock", eraStart=1815, eraEnd=1920, culture=["european", "american"],
    style="gothic_revival", size=[0.48, 0.34, 2.18], range=Obj(w=[0.38, 0.64], d=[0.26, 0.48], h=[1.85, 2.38]), kg=92.0,
    materials=["ebony", "brass"], factory="createPendulumClock", options=Obj(style="ebony_gothic"),
    body=CLOCK_BODY_RULES, src=["VAM_LONGCASE", "MET_LONGCASE"])),
    designRow(Obj(id="instrument.pendulum_clock_walnut_tallcase", family="instrument",
    label="Walnut Tallcase Grandfather Clock", eraStart=1720, eraEnd=1920, culture=["european", "american"],
    style="georgian", size=[0.48, 0.34, 2.18], range=Obj(w=[0.38, 0.64], d=[0.26, 0.48], h=[1.85, 2.38]), kg=88.0,
    materials=["walnut", "brass"], factory="createPendulumClock", options=Obj(style="walnut_tallcase"),
    body=CLOCK_BODY_RULES, src=["VAM_LONGCASE", "MET_LONGCASE"]))], Obj(sources=CLOCK_SOURCES))

# ── Deterministic Pure-CPU Roman Numeral Dial DataTexture ────────────────────
DIAL_TEX_CACHE = Map()

# Normalized stroke glyphs in [-0.5..+0.5] x [-0.5..+0.5] for I, V, X.
ROMAN_STROKES = freeze_data(Obj(I=[[0, -0.48, 0, 0.48], [-0.22, -0.48, 0.22, -0.48], [-0.22, 0.48, 0.22, 0.48]],
    V=[[-0.36, -0.48, 0, 0.48], [0.36, -0.48, 0, 0.48], [-0.44, -0.48, -0.22, -0.48], [0.22, -0.48, 0.44, -0.48]],
    X=[[-0.34, -0.48, 0.34, 0.48], [0.34, -0.48, -0.34, 0.48], [-0.42, -0.48, -0.2, -0.48], [0.2, -0.48, 0.42, -0.48],
    [-0.42, 0.48, -0.2, 0.48], [0.2, 0.48, 0.42, 0.48]]))

HOUR_NUMERALS = freeze_data(["XII", "I", "II", "III", "IIII", "V", "VI", "VII", "VIII", "IX", "X", "XI"])

def parseHexRGB(hex):
    n = parse_int(replace(text(hex), "#", ""), 16)
    return [u32(i32(n) >> 16) & 255, u32(i32(n) >> 8) & 255, u32(n) & 255]

def createClockDialTexture(tintHex=undefined):
    if tintHex is undefined:
        tintHex = "#D2C8B2"
    key = f"dial:{tintHex}"
    if DIAL_TEX_CACHE.has(key):
        return DIAL_TEX_CACHE.get(key)

    N = 512
    data = Uint8Array(N * N * 4)
    ivory = parseHexRGB(tintHex)
    ink = [26, 22, 20]
    brass = [166, 132, 74]
    darkRim = [98, 76, 44]
    cx = N * 0.5
    cy = N * 0.5
    R = N * 0.48

    def setPx(x, y, rgb, alpha=1):
        ix = iround(x)
        iy = iround(y)
        if ix < 0 or ix >= N or iy < 0 or iy >= N:
            return
        off = (iy * N + ix) * 4
        inv = 1 - alpha
        data[off] = iround(data[off] * inv + rgb[0] * alpha)
        data[off + 1] = iround(data[off + 1] * inv + rgb[1] * alpha)
        data[off + 2] = iround(data[off + 2] * inv + rgb[2] * alpha)
        data[off + 3] = 255

    def drawSegment(x0, y0, x1, y1, thickness, rgb):
        minX = max(0, math.floor(min(x0, x1) - thickness - 2))
        maxX = min(N - 1, math.ceil(max(x0, x1) + thickness + 2))
        minY = max(0, math.floor(min(y0, y1) - thickness - 2))
        maxY = min(N - 1, math.ceil(max(y0, y1) + thickness + 2))
        dx = x1 - x0
        dy = y1 - y0
        lenSq = got if truthy(got := dx * dx + dy * dy) else 1e-6
        for py in range(minY, maxY + 1):
            for px in range(minX, maxX + 1):
                t = clamp(((px - x0) * dx + (py - y0) * dy) / lenSq, 0, 1)
                dist = math.hypot(px - (x0 + t * dx), py - (y0 + t * dy))
                if dist <= thickness + 1:
                    a = clamp(thickness + 0.8 - dist, 0, 1)
                    setPx(px, py, rgb, a)

    # Base aged ivory gradient + subtle brass spandrel rings & guilloché rosette.
    for py in range(N):
        for px in range(N):
            dx = px - cx
            dy = py - cy
            r = math.hypot(dx, dy) / R
            a = math.atan2(dy, dx)
            c0 = ivory[0]
            c1 = ivory[1]
            c2 = ivory[2]

            # Warm parchment aging vignette toward outer rim.
            edgeDark = 1 - 0.14 * clamp(r * r, 0, 1)
            c0 *= edgeDark
            c1 *= edgeDark
            c2 *= edgeDark

            # Subtle inner brass guilloché engraving.
            if r < 0.54:
                wave = 0.5 + 0.5 * sin(r * 75 + sin(a * 12) * 1.4)
                mix = 0.06 * wave
                c0 = c0 * (1 - mix) + brass[0] * mix
                c1 = c1 * (1 - mix) + brass[1] * mix
                c2 = c2 * (1 - mix) + brass[2] * mix

            # Concentric chapter rings (outer minute ring, inner numeral border, center ring).
            if abs(r - 0.96) < 0.018 or abs(r - 0.88) < 0.009 or abs(r - 0.57) < 0.01 or abs(r - 0.535) < 0.005:
                ringColor = darkRim if r > 0.93 else ink
                c0 = ringColor[0]
                c1 = ringColor[1]
                c2 = ringColor[2]

            off = (py * N + px) * 4
            data[off] = iround(clamp(c0, 0, 240))
            data[off + 1] = iround(clamp(c1, 0, 240))
            data[off + 2] = iround(clamp(c2, 0, 240))
            data[off + 3] = 255

    # 60 minute ticks around the outer chapter ring.
    for i in range(60):
        ang = div(i, 60) * TAU - PI * 0.5
        isHour = i % 5 == 0
        r0 = R * (0.878 if isHour else 0.902)
        r1 = R * 0.952
        drawSegment(cx + cos(ang) * r0, cy + sin(ang) * r0, cx + cos(ang) * r1, cy + sin(ang) * r1,
            2.4 if isHour else 1.15, ink)

    # 12 radially oriented Roman numerals.
    numeralRadius = R * 0.725
    charH = R * 0.21
    charStep = charH * 0.52
    for h in range(12):
        label = HOUR_NUMERALS[h]
        # Clockwise from top (12 o'clock = -PI/2 in image Y-down coords).
        ang = div(h, 12) * TAU - PI * 0.5
        tanX = -sin(ang)
        tanY = cos(ang)
        radX = cos(ang)
        radY = sin(ang)
        baseCx = cx + radX * numeralRadius
        baseCy = cy + radY * numeralRadius
        totalW = (len(label) - 1) * charStep

        for ci in range(len(label)):
            ch = label[ci]
            strokes = at(ROMAN_STROKES, ch)
            if not truthy(strokes):
                continue
            offsetTangential = ci * charStep - totalW * 0.5
            gx = baseCx + tanX * offsetTangential
            gy = baseCy + tanY * offsetTangential
            for si in range(len(strokes)):
                sx0, sy0, sx1, sy1 = take(strokes[si], 4)
                # Map glyph local (+x right, +y down toward center) to dial tangent & inward radial axes.
                ax = gx + tanX * (sx0 * charStep * 0.92) - radX * (sy0 * charH)
                ay = gy + tanY * (sx0 * charStep * 0.92) - radY * (sy0 * charH)
                bx = gx + tanX * (sx1 * charStep * 0.92) - radX * (sy1 * charH)
                by = gy + tanY * (sx1 * charStep * 0.92) - radY * (sy1 * charH)
                drawSegment(ax, ay, bx, by, 2.35, ink)

    # Small brass winding arbor dots at 4 and 8 o'clock.
    for aDeg in [135, 225]:
        a = aDeg * PI / 180
        wx = cx + cos(a) * R * 0.28
        wy = cy + sin(a) * R * 0.28
        for dy in range(-6, 6 + 1):
            for dx in range(-6, 6 + 1):
                d = math.hypot(dx, dy)
                if d <= 5.5:
                    setPx(wx + dx, wy + dy, ink if d < 3 else darkRim, 1)

    tex = T.DataTexture(data, N, N, T.RGBAFormat)
    tex.colorSpace = T.SRGBColorSpace
    tex.flipY = True
    tex.needsUpdate = True
    DIAL_TEX_CACHE.set(key, tex)
    return tex

def dialFaceGeometry(K, radius, thickness=0.008, segs=36):
    """Creates a closed circular disc oriented in the XY plane facing +Z (flat dial face with planar UVs)."""
    geo = T.CylinderGeometry(radius, radius, thickness, segs)
    geo.rotateX(PI / 2)
    # Map planar circular UVs onto the +Z front face (and mirror on -Z back) so Roman numerals read right-side up.
    pos = geo.attributes.position
    uv = geo.attributes.uv
    for i in irange(pos.count):
        x = pos.getX(i)
        y = pos.getY(i)
        uv.setXY(i, 0.5 + div(x, 2 * radius), 0.5 + div(y, 2 * radius))
    uv.needsUpdate = True
    K.ensureOutward(geo)
    return geo

def buildClockHand(K, length, tailLen, width, thickness):
    """Watertight sculpted clock hand (spade-and-pointer profile) pivoting at (0, 0, 0) pointing up (+Y)."""
    s = T.Shape()
    s.moveTo(-width * 0.55, -tailLen)
    s.lineTo(width * 0.55, -tailLen)
    s.lineTo(width * 0.65, 0)
    s.lineTo(width * 0.38, length * 0.68)
    s.lineTo(width * 0.92, length * 0.76)
    s.lineTo(0, length)
    s.lineTo(-width * 0.92, length * 0.76)
    s.lineTo(-width * 0.38, length * 0.68)
    s.lineTo(-width * 0.65, 0)
    s.closePath()

    geo = T.ExtrudeGeometry(s, Obj(depth=thickness, bevelEnabled=False, curveSegments=8))
    geo.translate(0, 0, -thickness * 0.5)
    K.ensureOutward(geo)
    return geo

CLOCK_TEX_CACHE = Map()

def createClockWoodTexture(baseHex, grainDarkHex, seed=503, contrast=1.0):
    key = f"wood:{text(baseHex)}|{text(grainDarkHex)}|{text(seed)}|{text(contrast)}"
    if CLOCK_TEX_CACHE.has(key):
        return CLOCK_TEX_CACHE.get(key)
    base = parseHexRGB(baseHex)
    dark = parseHexRGB(grainDarkHex)
    N = 128
    data = Uint8Array(N * N * 4)
    for y in range(N):
        for x in range(N):
            u = div(x, N)
            v = div(y, N)
            # Wavy cathedral hardwood grain + fine fibrous pore striations + subtle aged varnish warmth.
            warp = (smoothNoise2(u, v, 3, 2, seed) - 0.5) * 2.2 + (smoothNoise2(u, v, 8, 4, seed + 7) - 0.5) * 0.65
            ring = 0.5 + 0.5 * sin((v * 14 + warp * 4.2) * TAU)
            sharpRing = power(ring, 1.8)
            fiber = (smoothNoise2(u, v, 6, 36, seed + 13) - 0.5) * 14 * contrast
            pore = (hash2(x, y >> 1, seed + 19) - 0.5) * 6 * contrast
            mix = clamp(sharpRing * 0.58 * contrast, 0, 0.78)
            off = (y * N + x) * 4
            data[off] = iround(clamp(lerp(base[0], dark[0], mix) + fiber + pore, 6, 232))
            data[off + 1] = iround(clamp(lerp(base[1], dark[1], mix) + fiber * 0.9 + pore, 5, 232))
            data[off + 2] = iround(clamp(lerp(base[2], dark[2], mix) + fiber * 0.8 + pore, 5, 232))
            data[off + 3] = 255
    tex = T.DataTexture(data, N, N, T.RGBAFormat)
    tex.colorSpace = T.SRGBColorSpace
    tex.wrapS = T.RepeatWrapping
    tex.wrapT = T.RepeatWrapping
    tex.repeat.set(1.6, 2.2)
    tex.needsUpdate = True
    CLOCK_TEX_CACHE.set(key, tex)
    return tex

def createAgedBrassTexture(seed=541):
    key = f"brass:{text(seed)}"
    if CLOCK_TEX_CACHE.has(key):
        return CLOCK_TEX_CACHE.get(key)
    N = 128
    col = Uint8Array(N * N * 4)
    rgh = Uint8Array(N * N * 4)
    bright = [194, 154, 82]
    tarnish = [118, 90, 44]
    for y in range(N):
        for x in range(N):
            u = div(x, N)
            v = div(y, N)
            mottle = smoothNoise2(u, v, 5, 5, seed) * 0.65 + smoothNoise2(u, v, 14, 14, seed + 9) * 0.35
            brush = (smoothNoise2(u, v, 2, 28, seed + 17) - 0.5) * 14
            t = clamp((mottle - 0.28) * 1.1, 0, 0.82)
            off = (y * N + x) * 4
            col[off] = iround(clamp(lerp(bright[0], tarnish[0], t) + brush, 40, 232))
            col[off + 1] = iround(clamp(lerp(bright[1], tarnish[1], t) + brush * 0.85, 32, 224))
            col[off + 2] = iround(clamp(lerp(bright[2], tarnish[2], t) + brush * 0.55, 20, 180))
            col[off + 3] = 255
            rv = iround(clamp(lerp(0.24, 0.48, t) + (hash2(x, y, seed + 23) - 0.5) * 0.04, 0.2, 0.56) * 255)
            rgh[off] = rv
            rgh[off + 1] = rv
            rgh[off + 2] = rv
            rgh[off + 3] = 255
    map = T.DataTexture(col, N, N, T.RGBAFormat)
    map.colorSpace = T.SRGBColorSpace
    map.wrapS = T.RepeatWrapping
    map.wrapT = T.RepeatWrapping
    map.needsUpdate = True
    roughnessMap = T.DataTexture(rgh, N, N, T.RGBAFormat)
    roughnessMap.wrapS = T.RepeatWrapping
    roughnessMap.wrapT = T.RepeatWrapping
    roughnessMap.needsUpdate = True
    out = Obj(map=map, roughnessMap=roughnessMap)
    CLOCK_TEX_CACHE.set(key, out)
    return out

def createPendulumClock(K, parent, opts=undefined):
    """Creates a tall 1840s Grandfather Pendulum Clock (`ebony_gothic` or `walnut_tallcase`).

    Stands flush on local `y = 0`, faces `+Z`.
    Exposes frame-pure `api.setTime(t, opts)` with zero allocations and exact seamless-loop harmonics.
    """
    if opts is undefined:
        opts = Obj()
    styleKey = opts.style or "ebony_gothic"
    spec = at(CLOCK_CATALOG, styleKey)
    if not spec:
        raise RangeError(f"createPendulumClock: unknown style \"{text(styleKey)}\" (expected {join(keys(CLOCK_CATALOG), ", ")})")

    width = spec.width if nil(opts.width) else opts.width
    depth = spec.depth if nil(opts.depth) else opts.depth
    height = spec.height if nil(opts.height) else opts.height
    name = uid(f"PendulumClock_{text(styleKey)}", opts.name)
    g = seat(K.anchor(parent, name), opts)

    woodName = "clock_ebony" if styleKey == "ebony_gothic" else "clock_walnut"
    woodMap = createClockWoodTexture(opts.color if truthy(opts.color) else "#2C2422", "#120E0E", 503,
        0.95) if styleKey == "ebony_gothic" else createClockWoodTexture(opts.color if truthy(opts.color) else "#5B3B27",
        "#2B190F", 521, 1.12)
    trimMap = createClockWoodTexture("#211B1B", "#0E0C0D", 509,
        0.85) if styleKey == "ebony_gothic" else createClockWoodTexture("#432A1B", "#1F120B", 529, 1.05)
    brassTex = createAgedBrassTexture(541)

    woodMat = K.mat("#FFFFFF", 0.42 if styleKey == "ebony_gothic" else 0.44, 0.04, Obj(name=woodName, map=woodMap))
    trimMat = K.mat("#FFFFFF", 0.46, 0.04, Obj(name=woodName, map=trimMap))
    interiorMat = K.mat("#121011", 0.86, 0.0, Obj(name=woodName))
    brassMat = K.mat("#FFFFFF", 1.0, 0.78, Obj(name="clock_brass", map=brassTex.map,
        roughnessMap=brassTex.roughnessMap))
    ironMat = K.mat("#1C1B1D", 0.44, 0.58, Obj(name="clock_iron"))
    dialTex = createClockDialTexture(spec.dialTint)
    dialMat = T.MeshStandardMaterial(Obj(name="clock_dial", map=dialTex, roughness=0.52, metalness=0.06))

    # Vertical proportion breakdown scaled cleanly to `height`.
    plinthH = height * 0.215  # ~0.47 m
    waistTop = height * 0.70  # ~1.525 m
    waistH = waistTop - plinthH
    hoodBase = waistTop
    hoodBodyH = height * 0.195  # ~0.425 m
    hoodTop = hoodBase + hoodBodyH  # ~1.95 m
    crownH = height - hoodTop  # ~0.23 m for Gothic pediment + spires

    waistW = width * 0.86
    waistD = depth * 0.84
    wallT = 0.026

    # ── 1. Stepped Heavy Plinth Base (y = 0 .. plinthH) ─────────────────────────
    K.roundedBox(g, trimMat, 0, 0.032, 0, width, 0.064, depth, Obj(radius=0.004,
        segments=2)).name = f"{text(name)}.plinthFoot"
    K.roundedBox(g, woodMat, 0, 0.064 + (plinthH - 0.104) / 2, 0, width * 0.92, plinthH - 0.104, depth * 0.92,
        Obj(radius=0.004, segments=2)).name = f"{text(name)}.plinth"
    K.roundedBox(g, trimMat, 0, plinthH - 0.02, 0, width * 0.96, 0.04, depth * 0.96, Obj(radius=0.004,
        segments=2)).name = f"{text(name)}.plinthMould"

    # Decorative recessed front panel on plinth.
    panelW = width * 0.66
    panelH = plinthH * 0.54
    K.roundedBox(g, trimMat, 0, plinthH * 0.48, depth * 0.46 + 0.006, panelW, panelH, 0.014, Obj(radius=0.003,
        segments=2)).name = f"{text(name)}.plinthPanel"
    if styleKey == "ebony_gothic":
        # Gothic pointed-arch relief moulding on plinth front (rise bounded safely inside panel height).
        archPts = openingPath(panelW * 0.72, panelH * 0.76, "pointed", Obj(y0=plinthH * 0.25, rise=panelH * 0.34,
            segs=16))
        moulding(K, g, woodMat, archPts, barProfile(-0.008, 0.008, depth * 0.46 + 0.008, depth * 0.46 + 0.02),
            Obj(closed=False)).name = f"{text(name)}.plinthArch"

    # ── 2. Hollow Glazed Waist Case (plinthH .. waistTop) ───────────────────────
    K.boxOn(g, interiorMat, 0, plinthH, -waistD / 2 + wallT / 2, waistW, waistH, wallT).name = f"{text(name)}.waistBack"
    for sx in [-1, 1]:
        K.boxOn(g, woodMat, sx * (waistW / 2 - wallT / 2), plinthH, 0, wallT, waistH,
            waistD).name = f"{text(name)}.waist{"Left" if sx < 0 else "Right"}"
        # Fluted/turned corner pilasters framing the waist front.
        K.cylOn(g, trimMat, sx * (waistW / 2 - 0.006), plinthH, waistD / 2 - 0.006, 0.016, waistH,
            12).name = f"{text(name)}.pilaster{"L" if sx < 0 else "R"}"

    # Moulded waist door frame with pointed-arch or arched glazed opening wide enough to clear full pendulum arc.
    doorZ = waistD / 2 - 0.01
    openW = waistW - 0.084
    openH = waistH - 0.12
    openY0 = plinthH + 0.06
    doorKind = "pointed" if styleKey == "ebony_gothic" else "round"
    doorOutline = openingPath(openW, openH, doorKind, Obj(y0=openY0, segs=20))
    moulding(K, g, trimMat, doorOutline, barProfile(-0.002, 0.036, doorZ - 0.012, doorZ + 0.014),
        Obj(closed=True)).name = f"{text(name)}.doorFrame"
    # Top & bottom door rails filling flush to waist edges.
    K.boxOn(g, woodMat, 0, plinthH, doorZ, waistW - 0.04, 0.062, 0.022).name = f"{text(name)}.doorBottomRail"
    K.boxOn(g, woodMat, 0, waistTop - 0.062, doorZ, waistW - 0.04, 0.062, 0.022).name = f"{text(name)}.doorTopRail"

    # Transparent glass waist pane so pendulum and brass weights shine cleanly through.
    glassMesh = K.boxOn(g, K.m.nightGlass, 0, openY0 + 0.006, doorZ - 0.002, openW - 0.008, openH - 0.024, 0.004)
    glassMesh.name = f"{text(name)}.glass"
    glassMesh.userData.nxNoOcclude = True

    # Turned brass waist door knob + keyhole escutcheon on right stile.
    knobX = openW * 0.5 + 0.024
    knobY = plinthH + waistH * 0.52
    knobZ = doorZ + 0.022
    K.solid(K.mesh(g, beadGeometry(0.009, 0.009, 0.009, 10), brassMat, knobX, knobY,
        knobZ)).name = f"{text(name)}.doorKnob"
    K.cyl(g, brassMat, knobX, knobY, doorZ + 0.014, 0.004, 0.012, 8).rotation.x = PI / 2

    # ── 3. Swinging Brass Pendulum & Twin Brass Counterweights ─────────────────
    # Sized so the full brass lenticular bob cleanly clears the glazed waist opening & side walls at ±9.5°!
    pivotY = waistTop - 0.04
    pendulumPivot = K.dynamic(g, f"{text(name)}.pendulumPivot", 0, pivotY, -0.024)
    rodLen = waistH * 0.60  # ~0.634 m rod -> peak ±9.5° outer bob edge 0.156 m < openW/2 (0.164 m)
    bobRadius = 0.052

    # Slender steel/brass pendulum rod descending from pivot.
    rodMesh = K.cyl(pendulumPivot, ironMat, 0, -rodLen * 0.5, 0, 0.0032, rodLen, 8)
    rodMesh.name = f"{text(name)}.pendulumRod"
    rodMesh.userData.nxNoBake = True

    # Gleaming turned lenticular brass pendulum bob (lens profile rotated to face +Z).
    bobGeo = revolveGeometry(K, [[0, -0.018, 0, 1], [bobRadius * 0.55, -0.015, bobRadius * 0.55, 0], [bobRadius * 0.94,
        -0.006, bobRadius * 0.94, 0], [bobRadius, 0, bobRadius, 1], [bobRadius * 0.94, 0.006, bobRadius * 0.94, 0],
        [bobRadius * 0.55, 0.015, bobRadius * 0.55, 0], [0, 0.018, 0, 1]], Obj(segs=28))
    bobGeo.rotateX(PI / 2)
    K.ensureOutward(bobGeo)
    bobMesh = K.solid(K.mesh(pendulumPivot, bobGeo, brassMat, 0, -rodLen, 0))
    bobMesh.name = f"{text(name)}.pendulumBob"
    bobMesh.userData.nxNoBake = True

    # Rating nut finial below the brass bob.
    nutMesh = K.cyl(pendulumPivot, brassMat, 0, -rodLen - bobRadius - 0.014, 0, 0.006, 0.028, 10, 0.003)
    nutMesh.name = f"{text(name)}.pendulumNut"
    nutMesh.userData.nxNoBake = True

    # Twin brass counterweights suspended on fine blackened chains flanking the pendulum.
    weightAnchors = []
    weightSpecs = [Obj(side=-1, x=-0.104, baseY=plinthH + waistH * 0.58, label="weightL"), Obj(side=1, x=0.104,
        baseY=plinthH + waistH * 0.46, label="weightR")]
    for ws in weightSpecs:
        chainTop = waistTop - 0.02
        chainLen = max(0.1, chainTop - (ws.baseY + 0.095))
        K.cyl(g, ironMat, ws.x, chainTop - chainLen / 2, 0.026, 0.0018, chainLen,
            6).name = f"{text(name)}.chain_{text(ws.label)}"
        wGroup = K.dynamic(g, f"{text(name)}.{text(ws.label)}", ws.x, ws.baseY, 0.026)
        wGeo = turnedGeometry(K, [[0, -0.085], [0.021, -0.085, None, 1], [0.022, -0.075], [0.022, 0.075], [0.021, 0.085,
            None, 1], [0.008, 0.092], [0, 0.095]], 18)
        wMesh = K.solid(K.mesh(wGroup, wGeo, brassMat))
        wMesh.name = f"{text(name)}.{text(ws.label)}"
        wMesh.userData.nxNoBake = True
        weightAnchors.append(Obj(group=wGroup, baseY=ws.baseY, side=ws.side))

    # ── 4. Hood, Recessed Roman-Numeral Dial & Independent Hands ────────────────
    hoodW = width * 0.94
    hoodD = depth * 0.94
    # Transition moulding cornice between waist and hood.
    K.roundedBox(g, trimMat, 0, hoodBase + 0.018, 0, hoodW * 1.03, 0.036, hoodD * 1.03, Obj(radius=0.004,
        segments=2)).name = f"{text(name)}.hoodLedge"

    # Hood carcass box (solid back + sides + top, recessed front bezel for dial).
    K.boxOn(g, woodMat, 0, hoodBase + 0.036, -0.018, hoodW * 0.92, hoodBodyH - 0.036,
        hoodD * 0.84).name = f"{text(name)}.hoodBody"
    for sx in [-1, 1]:
        # Turned flanking hood colonnettes with brass capitals and bases.
        cx = sx * (hoodW * 0.45)
        cz = hoodD * 0.42
        K.cylOn(g, trimMat, cx, hoodBase + 0.036, cz, 0.018, hoodBodyH - 0.056,
            14).name = f"{text(name)}.hoodCol{"L" if sx < 0 else "R"}"
        K.cylOn(g, brassMat, cx, hoodBase + 0.036, cz, 0.022, 0.018,
            14).name = f"{text(name)}.hoodColBase{"L" if sx < 0 else "R"}"
        K.cylOn(g, brassMat, cx, hoodTop - 0.038, cz, 0.023, 0.020,
            14).name = f"{text(name)}.hoodColCap{"L" if sx < 0 else "R"}"

    # Upper hood cornice slab.
    K.roundedBox(g, trimMat, 0, hoodTop, 0, hoodW * 1.06, 0.034, hoodD * 1.06, Obj(radius=0.004,
        segments=2)).name = f"{text(name)}.hoodCornice"

    # Recessed Roman-numeral dial + raised brass bezel ring + spandrel bosses.
    dialR = min(hoodW * 0.31, hoodBodyH * 0.34)
    dialY = hoodBase + 0.036 + (hoodBodyH - 0.036) * 0.50
    dialZ = hoodD * 0.42 - 0.012
    dialCenter = K.anchor(g, f"{text(name)}.dialCenter", 0, dialY, dialZ)

    # Dark recessed square dial surround frame + four corner brass spandrel ornaments.
    K.box(g, trimMat, 0, dialY, dialZ - 0.008, dialR * 2.28, dialR * 2.28, 0.014).name = f"{text(name)}.dialPlate"
    for sx in [-1, 1]:
        for sy in [-1, 1]:
            K.solid(K.mesh(g, beadGeometry(0.016, 0.016, 0.008, 10), brassMat, sx * dialR * 0.92,
                dialY + sy * dialR * 0.92, dialZ + 0.001)).name = f"{text(name)}.spandrel"

    dialFace = K.solid(K.mesh(g, dialFaceGeometry(K, dialR, 0.008, 36), dialMat, 0, dialY, dialZ + 0.002))
    dialFace.name = f"{text(name)}.dialFace"

    # Turned brass bezel ring encircling the dial.
    bezelRing = K.ring(g, brassMat, 0, dialY, dialZ + 0.007, dialR + 0.004, 0.008, 32, 10)
    bezelRing.rotation.x = 0  # face +Z
    bezelRing.name = f"{text(name)}.dialBezel"

    # Independent Hour & Minute Hands (proud of dial face, zero z-fighting).
    hourHandPivot = K.dynamic(g, f"{text(name)}.hourHand", 0, dialY, dialZ + 0.013)
    hourMesh = K.solid(K.mesh(hourHandPivot, buildClockHand(K, dialR * 0.54, dialR * 0.14, 0.012, 0.003), ironMat))
    hourMesh.name = f"{text(name)}.hourHandMesh"
    hourMesh.userData.nxNoBake = True

    minuteHandPivot = K.dynamic(g, f"{text(name)}.minuteHand", 0, dialY, dialZ + 0.018)
    minuteMesh = K.solid(K.mesh(minuteHandPivot, buildClockHand(K, dialR * 0.80, dialR * 0.18, 0.009, 0.003), ironMat))
    minuteMesh.name = f"{text(name)}.minuteHandMesh"
    minuteMesh.userData.nxNoBake = True

    # Central brass hand collet nut.
    K.cyl(g, brassMat, 0, dialY, dialZ + 0.020, 0.008, 0.007, 12).rotation.x = PI / 2

    # ── 5. Carved Spire / Arch Crown Pediment (hoodTop .. height) ───────────────
    finialGeo = turnedGeometry(K, [[0, 0], [0.022, 0, None, 1], [0.020, 0.016], [0.012, 0.032], [0.018, 0.052], [0.009,
        0.088], [0.004, 0.135], [0, 0.155]], 14)

    if styleKey == "ebony_gothic":
        # Pointed Gothic gable pediment + 3 carved pinnacle spires!
        gableW = hoodW * 0.94
        gableH = crownH * 0.68
        gableShape = T.Shape()
        gableShape.moveTo(-gableW / 2, 0)
        gableShape.quadraticCurveTo(-gableW * 0.28, gableH * 0.62, 0, gableH)
        gableShape.quadraticCurveTo(gableW * 0.28, gableH * 0.62, gableW / 2, 0)
        gableShape.closePath()
        gableGeo = T.ExtrudeGeometry(gableShape, Obj(depth=hoodD * 0.78, bevelEnabled=True, bevelThickness=0.004,
            bevelSize=0.004, bevelSegments=1, curveSegments=14))
        gableGeo.translate(0, 0, -hoodD * 0.39)
        K.applyBoxProjectedUVs(gableGeo, 0.5)
        K.ensureOutward(gableGeo)
        K.solid(K.mesh(g, gableGeo, woodMat, 0, hoodTop + 0.016, 0)).name = f"{text(name)}.gothicGable"

        # Recessed trefoil-style brass boss in the Gothic gable tympanum.
        K.solid(K.mesh(g, beadGeometry(0.024, 0.024, 0.01, 14), brassMat, 0, hoodTop + gableH * 0.44,
            hoodD * 0.40)).name = f"{text(name)}.gableBoss"

        # Central tall spire finial + flanking corner Gothic pinnacles.
        centerSpire = K.solid(K.mesh(g, finialGeo, trimMat, 0, hoodTop + gableH - 0.015, 0))
        centerSpire.scale.set(0.95, (crownH - gableH + 0.02) / 0.155, 0.95)
        centerSpire.name = f"{text(name)}.centerSpire"
        for sx in [-1, 1]:
            spire = K.solid(K.mesh(g, finialGeo, trimMat, sx * (hoodW * 0.46), hoodTop + 0.015, hoodD * 0.36))
            spire.scale.set(0.85, 0.88, 0.85)
            spire.name = f"{text(name)}.cornerSpire{"L" if sx < 0 else "R"}"
    else:
        # Walnut Tallcase: Swan-neck scrolled pediment arches + 3 turned brass urn finials.
        archH = crownH * 0.52
        for sx in [-1, 1]:
            scrollShape = T.Shape()
            scrollShape.moveTo(sx * hoodW * 0.48, 0)
            scrollShape.quadraticCurveTo(sx * hoodW * 0.38, archH * 1.15, sx * hoodW * 0.10, archH * 0.92)
            scrollShape.lineTo(sx * hoodW * 0.12, archH * 0.56)
            scrollShape.quadraticCurveTo(sx * hoodW * 0.32, archH * 0.72, sx * hoodW * 0.40, 0)
            scrollShape.closePath()
            sGeo = T.ExtrudeGeometry(scrollShape, Obj(depth=hoodD * 0.76, bevelEnabled=False, curveSegments=12))
            sGeo.translate(0, 0, -hoodD * 0.38)
            K.ensureOutward(sGeo)
            K.solid(K.mesh(g, sGeo, woodMat, 0, hoodTop + 0.016,
                0)).name = f"{text(name)}.swanNeck{"L" if sx < 0 else "R"}"
        K.boxOn(g, woodMat, 0, hoodTop + 0.016, 0, 0.075, archH * 0.82, hoodD
            * 0.64).name = f"{text(name)}.finialPlinth"
        urn = K.solid(K.mesh(g, finialGeo, brassMat, 0, hoodTop + 0.016 + archH * 0.80, 0))
        urn.scale.set(1.05, (crownH - archH * 0.80) / 0.155, 1.05)
        urn.name = f"{text(name)}.centerFinial"
        for sx in [-1, 1]:
            sideUrn = K.solid(K.mesh(g, finialGeo, brassMat, sx * hoodW * 0.45, hoodTop + 0.016, hoodD * 0.32))
            sideUrn.scale.set(0.75, 0.72, 0.75)
            sideUrn.name = f"{text(name)}.sideFinial{"L" if sx < 0 else "R"}"

    # ── 6. Frame-Pure Zero-Allocation Time & Pendulum Controller ───────────────
    def setTime(t, timeOpts=None, *_):
        startHour = default(get(timeOpts, "startHour"), 11)
        startMinute = default(get(timeOpts, "startMinute"), 58)
        amplitude = clamp(default(get(timeOpts, "amplitude"), 0.165), 0, 0.24)
        loopPeriod = default(get(timeOpts, "loopPeriod"), None)
        oscillations = default(get(timeOpts, "oscillations"), None)

        effPeriod = default(get(timeOpts, "period"), 2.0)
        if loopPeriod and loopPeriod > 0 and oscillations and number(oscillations) > 0:
            effPeriod = loopPeriod / oscillations
        elif loopPeriod and loopPeriod > 0:
            cycles = max(1, iround(div(loopPeriod, effPeriod)))
            effPeriod = loopPeriod / cycles

        # Harmonic pendulum swing around Z axis (exact 0 at integer multiples of effPeriod).
        pendulumPivot.rotation.z = amplitude * sin(div(TAU * t, effPeriod))

        # Hands advance cleanly clockwise (-Z rotation when facing +Z).
        totalMinutes = startMinute + t / 60
        totalHours = startHour + totalMinutes / 60
        minuteHandPivot.rotation.z = -(totalMinutes / 60) * TAU
        hourHandPivot.rotation.z = -(totalHours / 12) * TAU

        # Subtle slow counterweight descent when not in strict loop mode.
        drift = 0 if loopPeriod and loopPeriod > 0 else clamp(t * 0.000018, -0.08, 0.14)
        for i in range(len(weightAnchors)):
            w = weightAnchors[i]
            w.group.position.y = w.baseY - drift * (1.0 if w.side < 0 else 0.82)

    # Initialize cleanly at t = 0.
    setTime(0)

    # ── 7. Spatial Solids, Physical Body & Anchor Contracts ────────────────────
    solids = [solidSpan("plinth", -width / 2, width / 2, 0, plinthH, -depth / 2, depth / 2), solidSpan("waist",
        -waistW / 2, waistW / 2, plinthH, waistTop, -waistD / 2, waistD / 2), solidSpan("hood", -hoodW / 2, hoodW / 2,
        hoodBase, height, -hoodD / 2, hoodD / 2)]

    variantId = f"instrument.pendulum_clock_{text(styleKey)}"
    variant = CLOCK_VARIANTS[variantId]
    tagFurniture(g, merge(Obj(id=name, kind="clock", solids=solids, wallBacked=opts.wallBacked), bodySpec(g, variant)))

    tagSurface(g, Obj(id=f"{text(name)}.hoodLedge", type="ledge", topY=hoodTop + 0.017, rect=Obj(minX=-hoodW * 0.45,
        maxX=hoodW * 0.45, minZ=-hoodD * 0.42, maxZ=hoodD * 0.42), edges=Obj(minZ="wall_backed", maxZ="free",
        minX="free", maxX="free")))

    tagAnchors(g, Obj(handle=Obj(name="waistDoorKnob", at=[knobX, knobY, knobZ], y=[0, 1, 0], z=[0, 0, 1], kind="knob",
        motion="pull", arm=0, min=0, max=0.02, radius=0.009, length=0.016, handPose="writing_pinch")))

    hoodTopAnchor = K.anchor(g, f"{text(name)}.hoodTop", 0, height, 0)

    return expose(g, Obj(setTime=setTime), Obj(pendulumPivot=pendulumPivot, dialCenter=dialCenter,
        hoodTop=hoodTopAnchor, hourHand=hourHandPivot, minuteHand=minuteHandPivot), Obj(style=styleKey,
        label=spec.label, width=width, depth=depth, height=height, waistOpenWidth=openW, pendulumRodLen=rodLen,
        pendulumBobRadius=bobRadius, variantId=variantId))

