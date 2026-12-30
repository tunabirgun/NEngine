# SPDX-License-Identifier: MIT
# Translated from src/library/screens.js. Do not edit.
"""NEngine Screens & Displays Catalog (1:1 Metres)

  createDisplay          tube sets, tube monitors, an oscilloscope, a terminal and flat panels
  createProjectionScreen cinema screen and folding home screen
  createDisplayFace      the lit face itself, reused by laptops, phones and tablets
  createScreenLight      opt-in bridge connecting tagged displays to NEngine's lighting system
  adaptScreenExposure    highlight-preserving dark-room reference-white calibration
  tagScreenEmitter       tags a display with a physical emitter bound to its live screen state
  screenEmitterOf        reads the primary tagged emitter descriptor from a display

A display tags a `screen` anchor (peak luminance in cd/m^2, white point, curve, refresh) and
carries its lit face as the child mesh `<name>.screenFace`; shapes on it are `<name>.screenContent`.
State is physical and pure: every setter fixes one quantity, and the drawing depends only on the
current values, never on the order or number of calls.

  setPower(on, since, warm)      seconds since the switch; `warm` is the level reached before "off"
  setPowerAt(t, onAt, offAt)     the same from absolute times
  setBrightness(cd)              white luminance, up to the display's own peak; starts at 200 or that peak
  setWhitePoint(x, y)            CIE 1931 chromaticity
  setReferenceWhite(cd)          luminance drawn at emissive 1, standing in for the eye's adaptation
  setContent(mode)               'blank' | 'text' | 'wave' | 'list' | 'message' | 'picture'
  setTime(t)                     cursor blink and picture drift
  setTyped(n)                    characters shown in text mode; Infinity shows the page
  setScroll(m)                   metres the content has moved up the screen, as a finger drags it
  setHighlight(i)                selected list row, or soft key `row * 10 + column`; -1 for none
  setWave(cycles, amplitude, phase, harmonic)   trace across the screen, amplitude in half heights
  screenPoint(u, v, out, lift)   world point of a screen coordinate; (0, 0) lower left, (1, 1) upper right
  screenCoords(world, out)       inverse: u, v and height above the glass in metres
  softKey(character, out)        screen coordinates `[u, v, index]` of a key in message mode

`info.display` reports the live state: white and mean luminance, level, raster and colour.
"""
import math
from ..js import (Float32Array, Float64Array, Obj, RangeError, Set, at as js_at, default, div, fields, fill, flat,
    freeze_data, get, i32, includes, index_of, irange, iround, is_finite, join, keys, length, merge, nil, omit, put,
    rem, same, set_item, text, truthy, u32, undefined, with_accessors, with_getters)
from ..core import three as T
from ..validation.spatial_tags import tagFurniture, tagProp
from ..core.math import clamp, hash01, hexToLinear, lerp
from ..core.emitter_tags import tagEmitter
from ..core.emitters import createEmitterPool
from ..core.photometry import createExposure, interreflectedLux, nitsToLumens
from ..core.light_color import linearLuminance
from ..core.lighting_rig import composeLighting, MOODS
from ..core.lighting_palettes import EXTENDED_MOODS
from ..core.physical_lighting import illuminanceAt
from .common import expose, seat, solidSpan, uid
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants
from .media_forms import (createQuadLayer, faceplate, loft, markLive, ringLoft, roundedOutline, screenSurface)

PI = math.pi

def smooth(u, *_):
    t = clamp(u, 0, 1)
    return t * t * (3 - 2 * t)

# ── Photometry ───────────────────────────────────────────────────────────────
# CIE 1931 chromaticities of display whites and phosphors.
WHITE_POINTS = freeze_data(Obj(cinema=freeze_data([0.314, 0.351]), d65=freeze_data([0.3127, 0.329]),
    d93=freeze_data([0.2831, 0.2971]), p1=freeze_data([0.218, 0.712]), p4=freeze_data([0.27, 0.3]),
    p31=freeze_data([0.245, 0.523])))

def whiteToLinear(x, y, out=undefined):
    """Linear sRGB of unit luminance for a chromaticity; colours outside the gamut lose saturation."""
    if out is undefined:
        out = [0, 0, 0]
    if not (x > 0 and y > 0 and x + y <= 1):
        raise RangeError(f"whiteToLinear: ({text(x)}, {text(y)}) is not a chromaticity")
    X = div(x, y)
    Z = div(1 - x - y, y)
    r = max(0, 3.2406 * X - 1.5372 - 0.4986 * Z)
    g = max(0, -0.9689 * X + 1.8758 + 0.0415 * Z)
    b = max(0, 0.0557 * X - 0.204 + 1.057 * Z)
    l = 0.2126 * r + 0.7152 * g + 0.0722 * b
    put(out, 0, div(r, l))
    put(out, 1, div(g, l))
    put(out, 2, div(b, l))
    return out

# Luminance (cd/m^2) drawn as emissive 1 in an ordinary lit room.
REFERENCE_WHITE = 200

def tubeSagitta(diagonal, flatness=undefined):
    """Centre-to-corner depth of a tube face whose radius is `flatness` times 1.767 screen diagonals."""
    if flatness is undefined:
        flatness = 1
    r = 1.767 * diagonal * flatness
    return r - math.sqrt(r * r - diagonal * diagonal / 4)

# ── Power ────────────────────────────────────────────────────────────────────
# Switching behaviour by technology, in seconds. Tubes wait `delay` for the heater, brighten over
# `rise` while the raster widens from `grow`, and on switching off collapse to a line and a dot
# within `collapse`; the dot decays with time constant `fade`. Panels and shutters ramp over
# `rise` from `first` and drop over `fall`.
POWER_MODELS = freeze_data(Obj(valve_tube=freeze_data(Obj(kind="tube", delay=11, rise=7, grow=0.86, collapse=0.55,
    fade=1.6, peak=5, basis="est", src="HEATER")), transistor_tube=freeze_data(Obj(kind="tube", delay=4, rise=2.5,
    grow=0.95, collapse=0.22, fade=0.5, peak=4, basis="assumed", src="ASSUMED")),
    blanked_tube=freeze_data(Obj(kind="tube", delay=3, rise=1.5, grow=0.98, collapse=0.12, fade=0.09, peak=3,
    basis="assumed", src="ASSUMED")), plasma=freeze_data(Obj(kind="panel", delay=1.2, rise=0.4, first=0.6, fall=0.05,
    basis="assumed", src="ASSUMED")), lamp_panel=freeze_data(Obj(kind="panel", delay=0.5, rise=20, first=0.6, fall=0.12,
    basis="assumed", src="ASSUMED")), led_panel=freeze_data(Obj(kind="panel", delay=0, rise=0.12, first=0, fall=0.06,
    basis="assumed", src="ASSUMED")), emissive_panel=freeze_data(Obj(kind="panel", delay=0, rise=0.02, first=0,
    fall=0.02, basis="assumed", src="ASSUMED")), shutter=freeze_data(Obj(kind="panel", delay=0, rise=0.25, first=0,
    fall=0.25, basis="assumed", src="ASSUMED"))))

def evalDisplayPower(model, on, since, warm=undefined, out=undefined):
    """Pure power state `{ level, scaleX, scaleY, dot }` at `since` seconds after switching. `level` is
    the share of set luminance (above 1 while a tube squeezes its raster into a dot), the scales are
    the raster's share of the face and `dot` tells a rectangle (0) from a spot (1).
    """
    if warm is undefined:
        warm = 1
    if out is undefined:
        out = Obj(level=0, scaleX=1, scaleY=1, dot=0)
    m = POWER_MODELS[model] if isinstance(model, str) else model
    if not m:
        raise RangeError(f"evalDisplayPower: unknown model \"{text(model)}\"")
    t = max(0, since)
    out.scaleX = 1
    out.scaleY = 1
    out.dot = 0
    if m.kind == "tube":
        if on:
            a = clamp(div(t - m.delay, m.rise), 0, 1)
            out.level = smooth(a)
            out.scaleX = out.scaleY = lerp(m.grow, 1, smooth(a * 1.5))
        else:
            c = div(t, m.collapse)
            spot = 0.02
            # Vertical scan dies first and leaves a line; the line then runs in from both ends.
            out.scaleY = lerp(1, spot, smooth(c / 0.5))
            out.scaleX = lerp(1, spot, smooth((c - 0.3) / 0.7))
            out.dot = smooth((c - 0.55) / 0.45)
            squeeze = min(m.peak, div(1, math.sqrt(out.scaleX * out.scaleY)))
            out.level = warm * squeeze * (math.exp(div(-(t - m.collapse), m.fade)) if c > 1 else 1)
            shrink = lerp(1, 0.45, smooth(div(t - m.collapse, 3 * m.fade))) if c > 1 else 1
            out.scaleX *= shrink
            out.scaleY *= shrink
    elif on:
        a = clamp(div(t - m.delay, m.rise), 0, 1)
        out.level = 0 if t < m.delay or t == 0 else lerp(m.first, 1, smooth(a))
    else:
        out.level = warm * (1 - clamp(div(t, m.fall), 0, 1))
    if out.level < 1e-3:
        out.level = 0
    return out

# ── Lit face ─────────────────────────────────────────────────────────────────
CONTENT_MODES = freeze_data(["blank", "text", "wave", "list", "message", "picture"])

# Soft keyboard drawn in message mode: letter rows top to bottom, then the space row.
SOFT_KEYS = freeze_data(["qwertyuiop", "asdfghjkl", "zxcvbnm", " "])
SOFT = freeze_data(Obj(rows=4, columns=10, share=0.36))

STEPS = 6
QUADS = 720
LINES = 48

# Words of an endless page as [first, last] character columns, the same for every display.
def fn(_, i):
    if rem(i, 8) == 7:
        return []
    words = []
    end = 0.4 if rem(i, 8) == 6 else 0.8 + 0.2 * hash01("line", i)
    at = 0
    k = 0
    while at < end:
        len_ = 0.03 + 0.09 * hash01("word", i * 17 + k)
        if at + len_ > end:
            break
        words.append([at, at + len_])
        at += len_ + 0.018
        k += 1
    return words
PAGE = freeze_data([fn(undefined, i) for i in range(LINES)])

# Repeatable variety for list rows and messages, looked up instead of hashed while drawing.
VARIETY = Float64Array([hash01("row", i) for i in range(256)])

def vary(i, salt=undefined):
    return VARIETY[u32(i * 5 + salt * 83) & 255]

def createDisplayFace(K, node, name, spec):
    """Adds a lit face to `node`, whose origin becomes the middle of the lit area with +Z toward the
    viewer and +Y up the image. Returns its setters, its `screen` anchor fields and its meshes.
    """
    w, h, corner, curve, sagitta, luminance, white, refreshHz, power, polarity, reference, base, gloss, glass, black, grid, rowPitch, blinkHz, inset, content, use, adapt, masked = fields(spec,
        w=undefined, h=undefined, corner=0, curve="flat", sagitta=0, luminance=undefined, white=undefined, refreshHz=60,
        power="led_panel", polarity="negative", reference=REFERENCE_WHITE, base="#0B0C0D", gloss=0.2, glass=undefined,
        black=0.02, grid=[64, 20], rowPitch=undefined, blinkHz=1.875, inset=0.05, content="text", use=undefined,
        adapt=0.5, masked=False)
    if white is undefined:
        white = WHITE_POINTS.d65
    if glass is undefined:
        glass = Obj(margin=0.003, back=0.006)
    if rowPitch is undefined:
        rowPitch = h / 9
    if use is undefined:
        use = min(luminance, 200)
    surface = screenSurface(curve, sagitta, w, h)
    curved = sagitta > 0
    lift = min(0.0004, 0.002 * h)
    rings = 8 if curved else 1
    sides = 9 if curved else 0

    if glass:
        tint = K.mat(default(glass.tint, "#15181A"), 0.14, 0, Obj(name="screenGlass"))
        faceplate(K, node, tint, surface, Obj(w=w + 2 * glass.margin, h=h + 2 * glass.margin,
            r=corner + glass.margin if nil(glass.r) else glass.r, back=glass.back + sagitta, rings=rings, steps=STEPS,
            sides=sides)).name = f"{text(name)}.faceplate"

    litMaterial = T.MeshStandardMaterial(Obj(color=base, roughness=gloss, metalness=0, emissive="#FFFFFF",
        emissiveIntensity=0, name="screenLit"))
    outline = roundedOutline(w, h, corner, STEPS, 0, 0, sides)
    n = len(outline)
    index = []
    def at(k=undefined, i=undefined, *_):
        return 0 if k == 0 else 1 + (k - 1) * n + rem(i, n)
    for k in range(rings):
        for i in range(n):
            if k == 0:
                index.extend([0, at(1, i), at(1, i + 1)])
            else:
                index.extend([at(k, i), at(k + 1, i), at(k + 1, i + 1), at(k, i), at(k + 1, i + 1), at(k, i + 1)])
    geo = T.BufferGeometry()
    count = 1 + rings * n
    geo.setAttribute("position", T.BufferAttribute(Float32Array(count * 3), 3))
    geo.setAttribute("normal", T.BufferAttribute(Float32Array(count * 3), 3))
    geo.setIndex(index)
    face = markLive(K.mesh(node, geo, litMaterial), Obj(open="screen"))
    face.name = f"{text(name)}.screenFace"
    face.userData.nxNoShadow = True
    # Round target for the collapsing raster, sharing the outline's angular order.
    round = roundedOutline(1, 1, 0.5, STEPS, 0, 0, sides)

    layer = createQuadLayer(K, node, f"{text(name)}.screenContent", T.MeshBasicMaterial(Obj(vertexColors=True,
        name="screenShapes")), QUADS)

    rgb = [1, 1, 1]
    # Ping-ponged un-adapted peak-1 chromaticity buffers for the emitter descriptor: zero allocs,
    # and reference identity only changes when `setWhitePoint` actually shifts the colour.
    emitRgb = [[1, 1, 1], [1, 1, 1]]
    emitRgbIdx = 0
    onEmitSync = None
    # Two quiet hues of unit luminance for displays that can show colour.
    def hue(hex, wash):
        c = hexToLinear(hex)
        l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
        return [lerp(div(c[i], l), 1, wash) for i in [0, 1, 2]]
    cool = hue(K.palette.blue, 0.25)
    warm = hue(K.palette.brass, 0.35)
    colour = polarity != "mono"
    s = Obj(on=True, since=math.inf, warm=1, brightness=use, reference=reference, mode=content, time=0, typed=math.inf,
        scroll=0, highlight=-1, cycles=3, amplitude=0.55, phase=0, harmonic=0.25)
    live = Obj(white=use, referenceWhite=reference, luminance=0, mean=0, level=1, raster=1, rasterWidth=w,
        rasterHeight=h, colour=rgb)
    pw = Obj(level=0, scaleX=1, scaleY=1, dot=0)
    clip = Obj(x0=0, y0=0, x1=0, y1=0)
    # Pieces short enough that their chords stay above the lit face behind them.
    stripX = w / 14 if curved else math.inf
    stripY = h / 11 if curve == "sphere" else math.inf
    gain = 0
    light = 0
    field = 0
    stack = 1
    # The eye discounts part of a display's own white on screen; the room emitter keeps the true white point.
    def setWhite(x, y):
        nonlocal emitRgbIdx
        whiteToLinear(x, y, rgb)
        nextIdx = i32(emitRgbIdx ^ 1)
        dst = emitRgb[nextIdx]
        peak = max(rgb[0], rgb[1], rgb[2], 1e-6)
        dst[0] = rgb[0] / peak
        dst[1] = rgb[1] / peak
        dst[2] = rgb[2] / peak
        emitRgbIdx = nextIdx
        for i in range(3):
            put(rgb, i, lerp(rgb[i], 1, adapt))
    setWhite(white[0], white[1])

    vert, tone = layer.corners, layer.tone
    # The front surface as in `screenSurface`, written out here because it runs once per corner.
    round2 = surface.radius * surface.radius if is_finite(surface.radius) else 0
    both = 1 if curve == "sphere" else 0

    # Fills corner `i` of the scratch quad. Later shapes of one picture lie a little nearer, so
    # overlaps never share a depth.
    def setCorner(i, x, y):
        px = x * pw.scaleX
        py = y * pw.scaleY
        vert[i] = px
        vert[i + 1] = py
        vert[i + 2] = (math.sqrt(max(0, round2 - px * px - both * py * py)) - surface.radius if round2 else 0) + (1
            + stack) * lift

    def setInk(level, tint=undefined):
        ink = tint if tint and colour else rgb
        k = level * gain
        tone[0] = k * ink[0]
        tone[1] = k * ink[1]
        tone[2] = k * ink[2]

    # Axis-aligned shape at `level` of white, clipped to the content window.
    def rect(x0, y0, x1=undefined, y1=undefined, level=undefined, tint=undefined):
        nonlocal light
        if tint is undefined:
            tint = None
        a = max(x0, clip.x0)
        b = min(x1, clip.x1)
        c = max(y0, clip.y0)
        d = min(y1, clip.y1)
        if b - a < 1e-6 or d - c < 1e-6:
            return
        setInk(level, tint)
        nx = max(1, math.ceil(div(b - a, stripX)))
        ny = max(1, math.ceil(div(d - c, stripY)))
        for j in range(ny):
            v0 = c + (d - c) * j / ny
            v1 = c + (d - c) * (j + 1) / ny
            for i in range(nx):
                u0 = a + (b - a) * i / nx
                u1 = a + (b - a) * (i + 1) / nx
                setCorner(0, u0, v0)
                setCorner(3, u1, v0)
                setCorner(6, u1, v1)
                setCorner(9, u0, v1)
                layer.push()
        light += (b - a) * (d - c) * (level - field)

    def drawText(ink, dim, *_):
        cols = grid[0]
        rows = grid[1]
        width = clip.x1 - clip.x0
        pitch = div(clip.y1 - clip.y0, rows)
        left = s.typed * div(1, cols)
        x = 0
        line = 0
        from_ = max(0, math.floor(div(s.scroll, pitch)))
        # Characters are spent line by line, so the caret position follows from the count alone.
        if is_finite(s.typed):
            line = 0
            while line < 4096:
                words = PAGE[rem(line, LINES)]
                end = words[length(words) - 1][1] if length(words) else 0
                if left <= end:
                    x = left
                    break
                left -= max(end, div(1, cols))
                line += 1
        else:
            line = math.inf
        roll = max(0, line - rows + 1) * pitch if is_finite(line) else 0
        top = clip.y1 + s.scroll + roll
        first = from_ + iround(div(roll, pitch))
        for i in irange(first, first + rows, last=True):
            if i > line:
                break
            y = top - i * pitch
            words = PAGE[rem(i, LINES)]
            for k in range(len(words)):
                end = min(words[k][1], x) if i == line else words[k][1]
                if end > words[k][0]:
                    rect(clip.x0 + words[k][0] * width, y - 0.72 * pitch, clip.x0 + end * width, y - 0.3 * pitch,
                        ink if k == 0 and rem(i, 8) == 0 else dim)
        if is_finite(line) and rem(s.time * blinkHz, 1) < 0.5:
            y = top - line * pitch
            cx = clip.x0 + (x + div(0.25, cols)) * width
            rect(cx, y - 0.86 * pitch, cx + div(0.85, cols) * width, y - 0.16 * pitch, ink)

    def drawWave(ink):
        nonlocal stack, light
        width = clip.x1 - clip.x0
        height = clip.y1 - clip.y0
        hair = height * 0.0035
        for i in range(10 + 1):
            x = clip.x0 + width * i / 10
            rect(x - hair, clip.y0, x + hair, clip.y1, 0.16 if i == 5 else 0.07)
        for i in range(8 + 1):
            y = clip.y0 + height * i / 8
            rect(clip.x0, y - hair, clip.x1, y + hair, 0.16 if i == 4 else 0.07)
        segs = 120
        thick = height * 0.009
        stack = 1.6
        mid = (clip.y0 + clip.y1) / 2
        swing = div(s.amplitude * (height / 2 - thick), 1 + 0.6 * s.harmonic)
        top = height / 2 - thick
        setInk(ink, None)
        y0 = 0
        for i in range(segs + 1):
            u = div(i, segs)
            a = 2 * PI * (s.cycles * u + s.phase)
            y1 = clamp((math.sin(a) + s.harmonic * math.sin(3 * a)) * swing, -top, top)
            if i > 0:
                # Constant width across the trace: a steep segment needs more height.
                t = thick * min(6, math.hypot(1, div((y1 - y0) * segs, width)))
                x0 = clip.x0 + (u - div(1, segs)) * width
                x1 = clip.x0 + u * width
                setCorner(0, x0, mid + y0 - t)
                setCorner(3, x1, mid + y1 - t)
                setCorner(6, x1, mid + y1 + t)
                setCorner(9, x0, mid + y0 + t)
                layer.push()
                light += (x1 - x0) * 2 * t * (ink - field)
            y0 = y1

    def drawList(ink, dim):
        nonlocal stack
        x0 = clip.x0
        x1 = clip.x1
        width = x1 - x0
        full = clip.y1
        top = full - rowPitch * 1.15
        # Rows pass under the title bar, so they are clipped to the window below it.
        clip.y1 = top
        first = max(0, math.floor(div(s.scroll, rowPitch)))
        last = math.ceil(div(s.scroll + top - clip.y0, rowPitch))
        for i in range(first, last + 1):
            y = top - i * rowPitch + s.scroll
            stack = 1
            if i == s.highlight:
                rect(x0 - 0.02 * width, y - rowPitch * 0.96, x1 + 0.02 * width, y - rowPitch * 0.04,
                    0.62 if polarity == "positive" else 0.14, cool)
            stack = 1.6
            chip = rowPitch * 0.5
            rect(x0, y - rowPitch * 0.75, x0 + chip, y - rowPitch * 0.25, 0.42 if polarity == "positive" else 0.4,
                cool if rem(i, 3) == 0 else None)
            bx = x0 + chip * 1.5
            rect(bx, y - rowPitch * 0.44, bx + (x1 - bx) * (0.45 + 0.4 * vary(i, 1)), y - rowPitch * 0.27, ink)
            rect(bx, y - rowPitch * 0.72, bx + (x1 - bx) * (0.6 + 0.4 * vary(i, 2)), y - rowPitch * 0.6, dim)
        clip.y1 = full
        rect(x0, full - rowPitch * 0.62, x0 + width * 0.38, full - rowPitch * 0.32, ink)

    def keyWidth(row):
        return 5 if row == 3 else 1
    def keyLeft(row, col):
        return 2.5 if row == 3 else (SOFT.columns - length(SOFT_KEYS[row])) / 2 + col

    # Message bubbles above a soft keyboard; the typed line grows in the field between them.
    def drawMessage(ink, dim):
        nonlocal stack
        x0 = clip.x0
        width = clip.x1 - x0
        base = -h / 2 + 0.02 * h
        keysTop = base + SOFT.share * h
        pitch = div(w, SOFT.columns)
        high = div(SOFT.share * h, SOFT.rows)
        cap = 0.66 if polarity == "positive" else 0.12
        full = clip.y1
        low = clip.y0
        clip.y0 = -h / 2
        for row in irange(SOFT.rows):
            col = 0
            while col < length(SOFT_KEYS[row]):
                kx = -w / 2 + keyLeft(row, col) * pitch
                ky = keysTop - (row + 1) * high
                rect(kx + 0.08 * pitch, ky + 0.1 * high, kx + (keyWidth(row) - 0.08) * pitch, ky + 0.9 * high,
                    0.5 if row * 10 + col == s.highlight else cap, cool if row * 10 + col == s.highlight else None)
                col += 1
        field0 = keysTop + 0.25 * rowPitch
        rect(x0, field0, x0 + width, field0 + 0.62 * rowPitch, 0.92 if polarity == "positive" else 0.07)
        stack = 1.6
        wide = 0.86 * width
        typed = min(wide, rem(s.typed, 26) * (wide / 26)) if is_finite(s.typed) else wide * 0.6
        rect(x0 + 0.04 * width, field0 + 0.24 * rowPitch, x0 + 0.04 * width + typed, field0 + 0.38 * rowPitch, ink)
        if rem(s.time * blinkHz, 1) < 0.5:
            rect(x0 + 0.055 * width + typed, field0 + 0.14 * rowPitch, x0 + 0.07 * width + typed,
                field0 + 0.48 * rowPitch, ink)
        clip.y0 = field0 + 0.9 * rowPitch
        sent = math.floor(s.typed / 26) if is_finite(s.typed) else 0
        for i in range(8):
            y = clip.y0 + i * 1.12 * rowPitch - s.scroll
            n0 = sent + 7 - i
            mine = i < sent or vary(n0, 3) > 0.5
            long = width * (0.42 + 0.34 * vary(n0, 4))
            left = x0 + width - long if mine else x0
            stack = 1
            rect(left, y, left + long, y + 0.94 * rowPitch, (0.5 if mine else 0.68) if polarity == "positive" else 0.2
                if mine else 0.09, cool if mine else None)
            stack = 1.6
            rect(left + 0.05 * width, y + 0.56 * rowPitch, left + long - 0.05 * width, y + 0.7 * rowPitch, dim)
            rect(left + 0.05 * width, y + 0.24 * rowPitch, left + long * 0.66, y + 0.38 * rowPitch, dim)
        clip.y1 = full
        clip.y0 = low

    # A quiet landscape: ground, haze, one disc, two uprights.
    def drawPicture(*_):
        nonlocal stack, light
        x0 = clip.x0
        y0 = clip.y0
        width = clip.x1 - x0
        height = clip.y1 - y0
        horizon = y0 + height * 0.34
        if colour:
            rect(x0, horizon, clip.x1, clip.y1, 0.2, cool)
        stack = 1.6
        rect(x0, y0, clip.x1, horizon, 0.06)
        rect(x0, horizon, clip.x1, horizon + height * 0.08, 0.32, warm)
        stack = 2.2
        drift = 0.05 * math.sin(s.time * 0.09)
        cx = x0 + width * (0.35 + drift)
        cy = y0 + height * 0.65
        r = height * 0.155
        slices = 24
        setInk(0.92, warm)
        for i in range(slices):
            a = -PI / 2 + PI * i / slices
            b = -PI / 2 + PI * (i + 1) / slices
            wa = r * math.cos(a)
            wb = r * math.cos(b)
            ya = cy + r * math.sin(a)
            yb = cy + r * math.sin(b)
            parts = max(1, math.ceil(div(2 * r, stripX)))
            for j in range(parts):
                l = -1 + div(2 * j, parts)
                m = -1 + div(2 * (j + 1), parts)
                setCorner(0, cx + l * wa, ya)
                setCorner(3, cx + m * wa, ya)
                setCorner(6, cx + m * wb, yb)
                setCorner(9, cx + l * wb, yb)
                layer.push()
        light += PI * r * r * (0.92 - field)
        px = x0 + width * (0.72 - drift * 0.6)
        rect(px, horizon - height * 0.14, px + width * 0.045, horizon + height * 0.36, 0.015)
        rect(px + width * 0.07, horizon - height * 0.1, px + width * 0.1, horizon + height * 0.2, 0.015)

    # Lit face for the current raster; most frames leave it alone.
    raster = Obj(x=math.nan, y=math.nan, dot=math.nan)
    rim = Float64Array(flat([[div(x, w), div(y, h), round[i][0], round[i][1]] for i, (x, y, *_) in enumerate(outline)]))

    def drawFace():
        pos = geo.attributes.position.array
        nor = geo.attributes.normal.array
        pos[0] = 0
        pos[1] = 0
        pos[2] = lift
        nor[0] = 0
        nor[1] = 0
        nor[2] = 1
        inv = div(1, surface.radius) if round2 else 0
        for k in range(1, rings + 1):
            for i in range(n):
                o = i * 4
                x = (rim[o] + (rim[o + 2] - rim[o]) * raster.dot) * raster.x * div(k, rings)
                y = (rim[o + 1] + (rim[o + 3] - rim[o + 1]) * raster.dot) * raster.y * div(k, rings)
                j = (1 + (k - 1) * n + i) * 3
                pos[j] = x
                pos[j + 1] = y
                pos[j + 2] = (math.sqrt(max(0, round2 - x * x - both * y * y)) - surface.radius if round2 else 0) + lift
                ny = both * y * inv
                len_ = math.hypot(x * inv, ny, 1)
                nor[j] = x * inv / len_
                nor[j + 1] = ny / len_
                nor[j + 2] = 1 / len_
        geo.attributes.position.needsUpdate = True
        geo.attributes.normal.needsUpdate = True

    def draw(*_):
        nonlocal gain, field, light, stack
        evalDisplayPower(power, s.on, s.since, s.warm, pw)
        set_ = min(s.brightness, luminance)
        gain = div(set_, s.reference) * pw.level
        lit = gain > 0
        plain = s.mode == "blank" or pw.scaleY < 0.6
        field = 1 if plain else 0.2 if s.mode == "picture" else 0.82 if polarity == "positive" else black
        if polarity == "negative" and s.mode == "blank" and truthy(s.on):
            field = black
        litMaterial.emissive.setRGB(rgb[0], rgb[1], rgb[2])
        litMaterial.emissiveIntensity = field * gain if lit else 0

        # A spot is as wide as it is tall, whatever the raster's aspect.
        spotX = lerp(w * pw.scaleX, math.sqrt(w * h * pw.scaleX * pw.scaleY), pw.dot)
        spotY = lerp(h * pw.scaleY, math.sqrt(w * h * pw.scaleX * pw.scaleY), pw.dot)
        if not same(raster.x, spotX) or not same(raster.y, spotY) or raster.dot != pw.dot:
            raster.x = spotX
            raster.y = spotY
            raster.dot = pw.dot
            drawFace()

        light = 0
        stack = 1
        layer.begin()
        if lit and not plain:
            m = inset * min(w, h) + 0.3 * corner
            clip.x0 = -w / 2 + m
            clip.x1 = w / 2 - m
            clip.y0 = -h / 2 + m
            clip.y1 = h / 2 - m
            if s.mode == "picture":
                # Behind a bezel the picture runs under the mask; elsewhere it keeps inside the corners.
                edge = 0 if masked else corner * 0.3
                clip.x0 = -w / 2 + edge
                clip.x1 = -clip.x0
                clip.y0 = -h / 2 + edge
                clip.y1 = -clip.y0
            ink = 0.05 if polarity == "positive" else 1
            dim = 0.24 if polarity == "positive" else 0.62
            if s.mode == "text":
                drawText(ink, dim)
            elif s.mode == "wave":
                drawWave(ink)
            elif s.mode == "list":
                drawList(ink, dim)
            elif s.mode == "message":
                drawMessage(ink, dim)
            else:
                drawPicture()
        layer.end()

        live.white = set_
        live.referenceWhite = s.reference
        live.level = pw.level
        live.luminance = set_ * pw.level
        live.raster = min(pw.scaleX, pw.scaleY)
        live.rasterWidth = spotX
        live.rasterHeight = spotY
        live.mean = set_ * pw.level * clamp(div(field * spotX * spotY + light, w * h), 0, 1)
        if onEmitSync:
            onEmitSync()

    def set_(key=undefined, value=undefined, *_):
        if js_at(s, key) != value:
            s[key] = value

            draw()
    inverse = T.Matrix4()

    def setPower(on=undefined, since=undefined, warm=undefined, *_):
        if on is undefined:
            on = True
        if since is undefined:
            since = math.inf
        if warm is undefined:
            warm = 1
        if s.on == on and s.since == since and s.warm == warm:
            return
        s.on = on
        s.since = since
        s.warm = warm
        draw()
    def setPowerAt(t=undefined, onAt=undefined, offAt=undefined, *_):
        if onAt is undefined:
            onAt = -math.inf
        if offAt is undefined:
            offAt = math.inf
        if t < offAt:
            return api.setPower(t >= onAt, t - onAt if t >= onAt else math.inf, 0)
        return api.setPower(False, t - offAt, evalDisplayPower(power, offAt > onAt, offAt - onAt, 1, pw).level)
    def setBrightness(cd=undefined, *_):
        set_("brightness", max(0, cd))
    def setReferenceWhite(cd, *_):
        if not cd > 0:
            raise RangeError("setReferenceWhite: luminance must be positive")
        set_("reference", cd)
    def setWhitePoint(x=undefined, y=undefined, *_):
        setWhite(x, y)
        draw()
    def setContent(mode, *_):
        if not includes(CONTENT_MODES, mode):
            raise RangeError(f"setContent: unknown mode \"{text(mode)}\" (expected one of: {join(CONTENT_MODES, ", ")})")
        set_("mode", mode)
    def setTime(t, *_):
        set_("time", t)
    def setTyped(characters=undefined, *_):
        if characters is undefined:
            characters = math.inf
        set_("typed", max(0, characters))
    def setScroll(metres=undefined, *_):
        if metres is undefined:
            metres = 0
        set_("scroll", metres)
    def setHighlight(row=undefined, *_):
        if row is undefined:
            row = -1
        set_("highlight", row)
    def setWave(cycles=undefined, amplitude=undefined, phase=undefined, harmonic=undefined, *_):
        if cycles is undefined:
            cycles = 3
        if amplitude is undefined:
            amplitude = 0.55
        if phase is undefined:
            phase = 0
        if harmonic is undefined:
            harmonic = 0.25
        if s.cycles == cycles and s.amplitude == amplitude and s.phase == phase and s.harmonic == harmonic:
            return
        s.cycles = cycles
        s.amplitude = amplitude
        s.phase = phase
        s.harmonic = harmonic
        draw()
    def screenPoint(u=undefined, v=undefined, out=undefined, above=undefined, *_):
        if out is undefined:
            out = T.Vector3()
        if above is undefined:
            above = 0
        x = (u - 0.5) * w
        y = (v - 0.5) * h
        node.updateWorldMatrix(True, False)
        return out.set(x, y, surface.depth(x, y) + above).applyMatrix4(node.matrixWorld)
    def screenCoords(world=undefined, out=undefined, *_):
        if out is undefined:
            out = T.Vector3()
        node.updateWorldMatrix(True, False)
        out.copy(world).applyMatrix4(inverse.copy(node.matrixWorld).invert())
        height = out.z - surface.depth(out.x, out.y)
        return out.set(div(out.x, w) + 0.5, div(out.y, h) + 0.5, height)
    def softKey(character, out=undefined, *_):
        if out is undefined:
            out = [0, 0, 0]
        c = text(character).lower()
        for row in irange(SOFT.rows):
            col = index_of(SOFT_KEYS[row], c)
            if col < 0:
                continue
            put(out, 0, div(keyLeft(row, col) + keyWidth(row) / 2, SOFT.columns))
            put(out, 1, 0.02 + SOFT.share * (1 - div(row + 0.5, SOFT.rows)))
            put(out, 2, row * 10 + col)
            return out
        raise RangeError(f"softKey: no key for \"{text(character)}\"")
    api = Obj(setPower=setPower, setPowerAt=setPowerAt, setBrightness=setBrightness,
        setReferenceWhite=setReferenceWhite, setWhitePoint=setWhitePoint, setContent=setContent, setTime=setTime,
        setTyped=setTyped, setScroll=setScroll, setHighlight=setHighlight, setWave=setWave, screenPoint=screenPoint,
        screenCoords=screenCoords, softKey=softKey)
    draw()

    def setEmitSync(fn, *_):
        nonlocal onEmitSync
        onEmitSync = fn
        if fn:
            fn()
    return Obj(api=api, live=live, node=node, face=face, content=layer.mesh, surface=surface, rowPitch=rowPitch,
        emitColor=lambda *_: emitRgb[emitRgbIdx], setEmitSync=setEmitSync, anchor=merge(Obj(node=node, at=[0, 0, 0],
        x=[1, 0, 0], y=[0, 1, 0], z=[0, 0, 1], width=w, height=h, curve=curve, sagitta=sagitta, luminance=luminance,
        whitePoint=[white[0], white[1]], refreshHz=refreshHz), Obj(cornerRadius=corner) if corner > 0 else Obj()))

def displayInfo(display, extra=undefined):
    """Fields every display adds to `info`, for a controller that reads or drives the screen."""
    if extra is undefined:
        extra = Obj()
    src = display.anchor
    width, height, luminance, refreshHz = src.width, src.height, src.luminance, src.refreshHz
    return merge(Obj(display=display.live, screen=Obj(width=width, height=height, luminance=luminance,
        refreshHz=refreshHz, rowPitch=display.rowPitch)), extra)

# ── Screen-to-lighting bridge ────────────────────────────────────────────────
DEFAULT_SCREEN_BEAM = freeze_data(Obj(angle=1.32, penumbra=0.85))

def tagScreenEmitter(owner, face, opts=undefined):
    """Tags a display Object3D with a physical lighting emitter derived strictly from its `screen`
    anchor (area, peak luminance, chromaticity, live power state and content brightness).
    Updates synchronously with every display setter with zero per-frame allocations.
    """
    source, years, beam, priority, offset, gate, id, group, shadow = fields(opts, source="flat_panel", years=None,
        beam=DEFAULT_SCREEN_BEAM, priority=1, offset=None, gate=None, id=None, group=None, shadow=None)
    src = face.anchor
    width, height, luminance, sagitta = src.width, src.height, src.luminance, src.sagitta
    zOff = min(0.022, max(0.006, (sagitta or 0) * 0.35 + 0.008)) if nil(offset) else offset
    lightAnchor = T.Object3D()
    lightAnchor.name = f"{text(owner.name)}.screenLight"
    lightAnchor.position.set(0, 0, zOff)
    face.node.add(lightAnchor)

    peakLumens = nitsToLumens(luminance, width * height)
    manualOn = True
    manualScale = 1
    rawLevel = 0
    def on(*_):
        return manualOn and rawLevel > 1e-6
    def set_on(v=undefined, *_):
        nonlocal manualOn
        manualOn = bool(v)
    def level(*_):
        return clamp(rawLevel * manualScale, 0, 2)
    def set_level(v=undefined, *_):
        nonlocal manualScale
        n = clamp(v, 0, 2)
        manualScale = n / rawLevel if rawLevel > 1e-6 else n
    state = with_accessors(Obj(on=undefined, level=undefined), on=on, set_on=set_on, level=level, set_level=set_level)
    def sync(*_):
        nonlocal rawLevel
        gFactor = clamp(gate(), 0, 1) if gate else 1
        rawLevel = clamp(div(face.live.mean * gFactor, luminance), 0, 2)
    face.setEmitSync(sync)

    def color(*_):
        return face.emitColor()
    spec = with_getters(merge(Obj(id=id) if id else Obj(), source=source, anchor=lightAnchor, axis=[0, 0, 1],
        lumens=peakLumens, count=1, shape="rect", size=[width, height], beam=Obj(angle=beam.angle,
        penumbra=default(beam.penumbra, 0.85)) if beam else None, state=state, priority=priority, group=group,
        shadow=shadow, years=years, color=undefined), color=color)
    emitter = tagEmitter(owner, spec)
    return Obj(emitter=emitter, anchor=lightAnchor, sync=sync)

def screenEmitterOf(display):
    """Returns the primary screen emitter descriptor tagged on a display, or `null`."""
    list_ = get(get(display, "userData"), "emitters")
    if not isinstance(list_, list) or not len(list_):
        return None
    return list_[0]

def adaptScreenExposure(display, exposure, opts=undefined):
    """Calibrates a display's `referenceWhite` from an NEngine `exposure` (`createExposure`) using a
    highlight-preserving knee so a glowing CRT, monitor, laptop, or phone stays legible with full
    tonal contrast in a dark room instead of washing out its picture against the display shoulder.
    In bright daylight (`setWhite * exposure.scale <= kneeGain`), exact linear photometry applies.
    """
    kneeGain, maxWhiteGain, rolloff = fields(opts, kneeGain=0.72, maxWhiteGain=1.24, rolloff=3.5)
    info = get(get(display, "userData"), "info")
    api = get(get(display, "userData"), "api")
    if not get(info, "display") or not get(api, "setReferenceWhite"):
        raise RangeError("adaptScreenExposure: target must be a display created by NEngine")
    if not get(exposure, "scale") > 0:
        raise RangeError("adaptScreenExposure: exposure must come from createExposure")
    setWhite = max(1e-3, info.display.white or get(info.screen, "luminance") or REFERENCE_WHITE)
    linearGain = setWhite * exposure.scale
    targetGain = linearGain if linearGain <= kneeGain else kneeGain + (maxWhiteGain - kneeGain) * (1
        - math.exp(div(-(linearGain - kneeGain), rolloff)))
    ref = setWhite / max(1e-4, targetGain)
    api.setReferenceWhite(ref)
    return ref

DARK_SCREEN_MOOD = freeze_data(Obj(label="Dark Screen Room", hemi=freeze_data(Obj(sky=freeze_data([0, 0, 0]),
    ground=freeze_data([0, 0, 0]), intensity=0)), key=freeze_data(Obj(color=freeze_data([1, 1, 1]), intensity=0,
    dir=freeze_data([0, 1, 0]))), fill=freeze_data(Obj(color=freeze_data([1, 1, 1]), intensity=0, dir=freeze_data([0, 1,
    0]))), practical=freeze_data(Obj(color=freeze_data([1, 1, 1]), intensity=0, distance=0, decay=2)),
    air=freeze_data(Obj(beam=0.085, ribbon=0.22))))

_meterPos = T.Vector3()

def _meterPoint(p, out):
    if get(p, "isObject3D"):
        p.getWorldPosition(_meterPos)
        out[0] = _meterPos.x
        out[1] = _meterPos.y
        out[2] = _meterPos.z
        return out
    out[0] = p[0]
    out[1] = p[1]
    out[2] = p[2]
    return out

def createScreenLight(targets, opts=undefined):
    """Opt-in screen-to-lighting bridge connecting active displays (`createDisplay`, `createLaptop`,
    `createHandheld`, `createProjectionScreen`) or a scene root to NEngine's lighting system
    (`createEmitterPool`, `composeLighting`, `lighting_rig.js`).

    Frame-pure, seek-safe, and allocation-free in `update(t)` and `evaluate(t)`.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createScreenLight"
    expOpt, room, adaptExposure, exposureKnee, maxSpots, maxPoints, maxAreas, white, adaptation, constrained, theme, strength, flicker, softShadows = fields(opts,
        exposure=undefined, room=None, adaptExposure=True, exposureKnee=undefined, maxSpots=2, maxPoints=4, maxAreas=0,
        white=None, adaptation=0.75, constrained=False, theme=undefined, strength="restrained", flicker=True,
        softShadows=False)
    if expOpt is undefined:
        expOpt = Obj(keyLux=8, biasStops=-0.25)

    displays = []
    emitters = []
    seen = Set()
    def collectOne(node):
        if not get(node, "isObject3D"):
            raise RangeError(f"{fn}: each target must be an Object3D")
        def fn_2(o, *_):
            if not get(get(get(o.userData, "nx"), "anchors"), "screen") or not isinstance(get(o.userData, "emitters"),
                    list) or not length(o.userData.emitters):
                return
            if seen.has(o):
                return
            seen.add(o)
            displays.append(o)
            for e in o.userData.emitters:
                emitters.append(e)
        node.traverse(fn_2)
    if isinstance(targets, list):
        for t in targets:
            collectOne(t)
    else:
        collectOne(targets)
    if not len(displays):
        raise RangeError(f"{fn}: no tagged screen displays found in targets")

    meterAt = expOpt.meterAt if expOpt and not expOpt.scale and (isinstance(expOpt.meterAt, list) or get(expOpt.meterAt,
        "isObject3D")) else None
    exposure = expOpt if get(expOpt, "scale") > 0 else createExposure(Obj(keyLux=1) if meterAt else expOpt)

    pool = createEmitterPool(emitters, Obj(mode="physical", exposure=exposure, maxSpots=maxSpots, maxPoints=maxPoints,
        maxAreas=maxAreas, white=white, adaptation=adaptation, constrained=constrained, theme=theme, strength=strength,
        flicker=flicker, softShadows=softShadows))

    # Pre-allocated state for zero-GC evaluation and exposure-cache tracking.
    bounce = Obj(lux=0, color=[0, 0, 0])
    evaluated = Obj(points=None, spots=None, areas=None, bounce=bounce)
    lastWhite = Float64Array(len(displays))
    fill(lastWhite, -1)
    lastScale = -1
    meterScratch = [0, 0, 0]
    hemiSky = [0, 0, 0]
    hemiGround = [0, 0, 0]
    bounceHemi = Obj(sky=hemiSky, ground=hemiGround, intensity=0)

    def syncDisplays():
        nonlocal lastScale
        if not adaptExposure:
            return
        scaleChanged = exposure.scale != lastScale
        lastScale = exposure.scale
        for i in range(len(displays)):
            wNow = displays[i].userData.info.display.white
            if not scaleChanged and js_at(lastWhite, i) == wNow:
                continue
            lastWhite[i] = wNow
            adaptScreenExposure(displays[i], exposure, exposureKnee)

    def evaluate(t=undefined, *_):
        if t is undefined:
            t = 0
        slots = pool.evaluate(t)
        evaluated.points = slots.points
        evaluated.spots = slots.spots
        evaluated.areas = default(slots.areas, None)
        if room and room.surfaceArea > 0 and pool.bounce.lumens > 0:
            bounce.lux = interreflectedLux(pool.bounce.lumens, room.surfaceArea, default(room.reflectance, 0.35))
            bc = pool.bounce.color
            peak = max(bc[0], bc[1], bc[2], 1e-9)
            bounce.color[0] = bc[0] / peak
            bounce.color[1] = bc[1] / peak
            bounce.color[2] = bc[2] / peak
        else:
            bounce.lux = 0
            bounce.color[0] = set_item(bounce.color, 1, set_item(bounce.color, 2, 0))
        return evaluated

    def compose(t=undefined, baseMood=undefined, extras=undefined, *_):
        if t is undefined:
            t = 0
        if baseMood is undefined:
            baseMood = None
        if extras is undefined:
            extras = Obj()
        base = DARK_SCREEN_MOOD if baseMood is None else (js_at(EXTENDED_MOODS, baseMood) if nil(js_at(MOODS,
            baseMood)) else js_at(MOODS, baseMood)) if isinstance(baseMood, str) else baseMood
        if not base:
            raise RangeError(f"{fn}: unknown mood \"{text(baseMood)}\"")
        slots = evaluate(t)
        ambient = default(extras.hemi, None)
        if room and bounce.lux > 0:
            e = bounce.lux * exposure.scale / max(1e-6, linearLuminance(bounce.color))
            baseHemi = merge(base.hemi, extras.hemi) if extras.hemi else base.hemi
            for c in range(3):
                put(hemiSky, c, baseHemi.sky[c] * baseHemi.intensity + bounce.color[c] * e)
                put(hemiGround, c, baseHemi.ground[c] * baseHemi.intensity + bounce.color[c] * e * 0.72)
            peak = max(hemiSky[0], hemiSky[1], hemiSky[2], 1e-9)
            for c in range(3):
                hemiSky[c] /= peak
                hemiGround[c] /= peak
            bounceHemi.intensity = peak
            ambient = bounceHemi
        extraPoints = extras.points
        extraSpots = extras.spots
        extraAreas = extras.areas
        return composeLighting(base, merge(extras, Obj(hemi=ambient) if ambient else Obj(), Obj(points=[*slots.points,
            *extraPoints] if truthy(extraPoints) else slots.points, spots=[*slots.spots,
            *extraSpots] if truthy(extraSpots) else slots.spots), Obj(areas=[*(slots.areas if truthy(slots.areas)
            else []), *extraAreas] if truthy(extraAreas) else slots.areas) if truthy(slots.areas) or truthy(extraAreas)
            else Obj()))

    def measureLux(t, position, normal=undefined, *_):
        if normal is undefined:
            normal = None
        pos = _meterPoint(position, meterScratch)
        return illuminanceAt(compose(t), pos, Obj(exposureScale=exposure.scale, normal=normal))

    if meterAt:
        metered = max(0.25, measureLux(0, meterAt, default(expOpt.normal, None)))
        _m = expOpt.meterAt
        _n = expOpt.normal
        rest = omit(expOpt, "meterAt", "normal")
        exposure = createExposure(merge(rest, keyLux=metered))
        pool.setExposure(exposure)
    syncDisplays()

    def exposure_2(*_):
        return exposure
    def syncExposure(next_=undefined, *_):
        nonlocal exposure
        if not get(next_, "scale") > 0:
            raise RangeError(f"{fn}: syncExposure needs an exposure from createExposure")
        exposure = next_
        pool.setExposure(exposure)
        syncDisplays()
    def update(t=undefined, *_):
        if t is undefined:
            t = 0
        syncDisplays()
        pool.update(t)
    return with_getters(Obj(displays=displays, emitters=emitters, pool=pool, exposure=undefined,
        syncExposure=syncExposure, update=update, evaluate=evaluate, compose=compose, illuminanceAt=measureLux),
        exposure=exposure_2)

# ── Sets, monitors and panels ────────────────────────────────────────────────
def stock(K, *_):
    m, P = K.m, K.palette
    def named(name, color=undefined, rough=undefined, metal=0):
        return K.mat(color, rough, metal, Obj(name=name))
    return merge(m, walnut=m.walnut, bakeliteBrown=named("setBakelite", "#3A2318", 0.26, 0.02), beige=named("setBeige",
        "#A79C86", 0.52), grey=named("setGrey", "#67635C", 0.5), charcoal=named("setCharcoal", "#2A2927", 0.46),
        black=named("setBlack", "#141413", 0.34), mask=named("setMask", "#1C1A17", 0.6), cream=named("setCream",
        "#B9AC90", 0.5), alloy=named("setAlloy", "#A6A49F", 0.34, 0.72), grille=K.mat(K.blend(P.brass, "#4A433A", 0.8),
        0.95, 0, Obj(name="setCloth")), hammered=K.mat(K.blend(P.coal, P.blueShade, 0.4), 0.55, 0.1,
        Obj(name="setEnamel")), velvet=named("setVelvet", "#0C0B0B", 0.98))

# Bezel ring whose inner wall slopes in to the lit area, with the face seated behind it.
def mountTube(K, g, name, spec, opts):
    cx, cy, z, w, h, r, depth, slope, material, lean = fields(opts, cx=0, cy=undefined, z=undefined, w=undefined,
        h=undefined, r=0.02, depth=0.02, slope=0.012, material=undefined, lean=0)
    holder = K.anchor(g, f"{text(name)}.front", cx, cy, z)
    holder.rotation.x = -lean
    lit = spec.lit
    gap = 0.002
    open = Obj(w=lit.w + 2 * gap, h=lit.h + 2 * gap, r=default(lit.corner, 0) + gap)
    edge = min(0.004, depth * 0.3)
    ringLoft(K, holder, material, [Obj(z=0, w=w, h=h, r=r), Obj(z=depth - edge, w=w, h=h, r=r), Obj(z=depth,
        w=w - 2 * edge, h=h - 2 * edge, r=max(0.001, r - edge)), Obj(z=depth, w=open.w + 2 * slope,
        h=open.h + 2 * slope, r=open.r + slope), merge(Obj(z=0), open)]).name = f"{text(name)}.bezel"
    node = K.anchor(holder, f"{text(name)}.screen", 0, 0, default(lit.sagitta, 0) + 0.0015)
    return createDisplayFace(K, node, name, merge(lit, masked=True, glass=Obj(margin=0.0015, back=0.0025,
        tint=lit.tint)))

def knob(K, g, material, name, x, y, z, r, d):
    k = K.cyl(g, material, x, y, z + d / 2, r, d, 20, r * 0.86)
    k.rotation.x = PI / 2
    k.name = f"{text(name)}.knob"
    return k

# Tapered housing of a tube set: full section behind the bezel, narrowing round the neck.
def tubeHousing(K, g, material, name, opts):
    w, h, r, zFront, zShoulder, zBack, cy, tail, drop = fields(opts, w=undefined, h=undefined, r=undefined,
        zFront=undefined, zShoulder=undefined, zBack=undefined, cy=undefined, tail=0.55, drop=0)
    group = K.group(g, 0, cy, 0)
    loft(K, group, material, [Obj(z=zBack, w=w * tail * 0.94, h=h * tail * 0.94, r=r * 0.7, cy=drop),
        Obj(z=zBack + 0.012, w=w * tail, h=h * tail, r=r, cy=drop), Obj(z=zShoulder, w=w * 0.985, h=h * 0.985, r=r),
        Obj(z=zShoulder + 0.012, w=w, h=h, r=r), Obj(z=zFront, w=w, h=h, r=r)]).name = f"{text(name)}.housing"

def column(K, g=undefined, name=undefined, spec=undefined, m=undefined, *_):
    src = spec.size
    w, d, h = src.w, src.d, src.h
    K.boxOn(g, m.recess, 0, 0, 0, w - 0.05, 0.05, d - 0.05).name = f"{text(name)}.plinth"
    K.roundedBox(g, m.walnut, 0, 0.05 + (h - 0.05) / 2, -0.012, w, h - 0.05, d - 0.024,
        Obj(radius=0.012)).name = f"{text(name)}.case"
    zf = d / 2 - 0.024
    K.box(g, m.grille, 0, 0.36, zf + 0.002, w - 0.14, 0.46, 0.006).name = f"{text(name)}.cloth"
    for x in [-0.13, 0, 0.13]:
        K.box(g, m.walnut, x, 0.36, zf + 0.007, 0.012, 0.47, 0.012).name = f"{text(name)}.slat"
    for x in [-0.06, 0.06]:
        knob(K, g, m.bakeliteBrown, name, x, 0.67, zf, 0.016, 0.016)
    return mountTube(K, g, name, spec, Obj(cy=0.87, z=zf, w=spec.lit.w + 0.09, h=spec.lit.h + 0.08, r=0.03, depth=0.018,
        slope=0.018, material=m.cream))

def console(K=undefined, g=undefined, name=undefined, spec=undefined, m=undefined, *_):
    src = spec.size
    w, d, h = src.w, src.d, src.h
    leg = 0.21
    zf = d / 2 - 0.045
    zb = -d / 2
    for x in [-1, 1]:
        for z in [zf - 0.05, -0.12]:
            K.rod(g, m.walnut, [x * (w / 2 - 0.028), 0.0045, z + (0.028 if z > 0 else -0.028)], [x * (w / 2 - 0.06),
                leg + 0.01, z], 0.013, 12).name = f"{text(name)}.leg"
            K.cylOn(g, m.brass, x * (w / 2 - 0.028), 0, z + (0.028 if z > 0 else -0.028), 0.014, 0.02,
                12).name = f"{text(name)}.ferrule"
    body = zf + 0.17
    K.roundedBox(g, m.walnut, 0, leg + (h - leg) / 2, zf - body / 2, w, h - leg, body,
        Obj(radius=0.014)).name = f"{text(name)}.case"
    back = K.group(g, 0, h - 0.31, 0)
    loft(K, back, m.bakeliteBrown, [Obj(z=zb, w=0.12, h=0.12, r=0.03), Obj(z=zb + 0.1, w=0.15, h=0.15, r=0.04),
        Obj(z=zf - body + 0.004, w=w * 0.78, h=0.38, r=0.05)]).name = f"{text(name)}.neck"
    cy = h - 0.05 - spec.lit.h / 2 - 0.035
    K.box(g, m.grille, 0, leg + 0.14, zf + 0.002, w - 0.07, 0.2, 0.006).name = f"{text(name)}.cloth"
    K.box(g, m.brass, 0, leg + 0.247, zf + 0.004, w - 0.07, 0.005, 0.01).name = f"{text(name)}.trim"
    for x in [-0.16, 0.16]:
        knob(K, g, m.cream, name, x, leg + 0.274, zf, 0.013, 0.016)
    return mountTube(K, g, name, spec, Obj(cy=cy, z=zf, w=w - 0.06, h=spec.lit.h + 0.066, r=0.045, depth=0.026,
        slope=0.012, material=m.mask))

def bakelite(K=undefined, g=undefined, name=undefined, spec=undefined, m=undefined, *_):
    src = spec.size
    w, d, h = src.w, src.d, src.h
    zf = d / 2 - 0.026
    def arch(sx, y0=undefined, y1=undefined, r=undefined):
        out = []
        half = sx / 2
        for i in range(6 + 1):
            a = div(i, 6) * (PI / 2)
            out.append([half - r + r * math.cos(a), y1 - r + r * math.sin(a)])
        for i in range(6 + 1):
            a = PI / 2 + div(i, 6) * (PI / 2)
            out.append([-half + r + r * math.cos(a), y1 - r + r * math.sin(a)])
        out.extend([[-half, y0], [half, y0]])
        return out
    loft(K, g, m.bakeliteBrown, [Obj(z=-d / 2, outline=arch(w * 0.5, h * 0.22, h * 0.68, 0.07)), Obj(z=-d / 2 + 0.03,
        outline=arch(w * 0.56, h * 0.16, h * 0.73, 0.08)), Obj(z=-d / 2 + 0.16, outline=arch(w * 0.93, 0.012, h * 0.965,
        0.12)), Obj(z=zf - 0.03, outline=arch(w, 0.012, h, 0.13)), Obj(z=zf - 0.008, outline=arch(w * 0.985, 0.014,
        h * 0.992, 0.126)), Obj(z=zf, outline=arch(w * 0.95, 0.02, h * 0.975, 0.115))]).name = f"{text(name)}.case"
    for x in [-1, 1]:
        K.boxOn(g, m.rubber, x * (w / 2 - 0.05), 0, 0.02, 0.036, 0.014, d * 0.6).name = f"{text(name)}.foot"
    for i in range(4):
        K.box(g, m.recess, 0, 0.052 + i * 0.0145, zf, 0.17, 0.006, 0.005).name = f"{text(name)}.louvre"
    for x in [-0.145, 0.145]:
        knob(K, g, m.bakeliteBrown, name, x, 0.075, zf, 0.018, 0.018)
    return mountTube(K, g, name, spec, Obj(cy=0.225, z=zf - 0.002, w=spec.lit.w + 0.07, h=spec.lit.h + 0.06, r=0.05,
        depth=0.012, slope=0.016, material=m.cream))

def visor(K=undefined, g=undefined, name=undefined, spec=undefined, m=undefined, *_):
    src = spec.size
    w, d, h = src.w, src.d, src.h
    zf = d / 2 - 0.042
    body = h - 0.034
    tubeHousing(K, g, m.alloy, name, Obj(w=w, h=body, r=0.022, zFront=zf, zShoulder=-0.02, zBack=-d / 2,
        cy=0.012 + body / 2, tail=0.62))
    for x in [-1, 1]:
        K.boxOn(g, m.rubber, x * (w / 2 - 0.03), 0, 0.01, 0.018, 0.016, d * 0.42).name = f"{text(name)}.foot"
    visor = K.group(g, 0, 0.012 + body / 2, zf)
    ringLoft(K, visor, m.black, [Obj(z=0, w=w - 0.004, h=body - 0.004, r=0.02), Obj(z=0.034, w=w - 0.004,
        h=body - 0.004, r=0.02), Obj(z=0.034, w=w - 0.012, h=body - 0.012, r=0.016), Obj(z=0, w=w - 0.012,
        h=body - 0.012, r=0.016)]).name = f"{text(name)}.visor"
    K.pipe(g, m.alloy, [[-w / 2 + 0.03, h - 0.026, -0.03], [-w / 2 + 0.036, h - 0.006, -0.03], [0, h - 0.004, -0.03],
        [w / 2 - 0.036, h - 0.006, -0.03], [w / 2 - 0.03, h - 0.026, -0.03]], 0.004, 8).name = f"{text(name)}.handle"
    for i in range(3):
        knob(K, g, m.alloy, name, w / 2 - 0.045 - i * 0.026, 0.03, zf, 0.007, 0.012)
    return mountTube(K, g, name, spec, Obj(cy=0.012 + body / 2 + 0.014, z=zf - 0.001, w=spec.lit.w + 0.018,
        h=spec.lit.h + 0.018, r=0.024, depth=0.012, slope=0.005, material=m.mask))

def portable(K=undefined, g=undefined, name=undefined, spec=undefined, m=undefined, *_):
    src = spec.size
    w, d, h = src.w, src.d, src.h
    zf = d / 2 - 0.02
    body = h - 0.078
    tubeHousing(K, g, m.charcoal, name, Obj(w=w, h=body, r=0.016, zFront=zf, zShoulder=0.02, zBack=-d / 2,
        cy=0.01 + body / 2, tail=0.66, drop=-0.02))
    for x in [-1, 1]:
        K.boxOn(g, m.rubber, x * (w / 2 - 0.05), 0, 0.03, 0.03, 0.014, d * 0.4).name = f"{text(name)}.foot"
    top = body + 0.01
    for x in [-1, 1]:
        K.rod(g, m.charcoal, [x * 0.12, top - 0.02, 0.02], [x * 0.105, top + 0.056, 0.02], 0.009,
            10).name = f"{text(name)}.post"
    K.roundedBox(g, m.charcoal, 0, top + 0.056, 0.02, 0.24, 0.024, 0.034,
        Obj(radius=0.01)).name = f"{text(name)}.handle"
    K.rod(g, m.alloy, [-0.12, top + 0.004, -0.02], [0.13, top + 0.004, -0.02], 0.0032, 8).name = f"{text(name)}.aerial"
    strip = w / 2 - 0.034
    K.box(g, m.alloy, strip, 0.01 + body / 2, zf + 0.003, 0.05, body - 0.04, 0.008).name = f"{text(name)}.strip"
    knob(K, g, m.black, name, strip, body - 0.05, zf + 0.007, 0.017, 0.012)
    knob(K, g, m.black, name, strip, body - 0.098, zf + 0.007, 0.012, 0.012)
    for i in range(5):
        K.box(g, m.recess, strip, 0.06 + i * 0.013, zf + 0.0075, 0.034, 0.005, 0.003).name = f"{text(name)}.louvre"
    return mountTube(K, g, name, spec, Obj(cx=-0.026, cy=0.01 + body / 2, z=zf - 0.001, w=spec.lit.w + 0.028,
        h=spec.lit.h + 0.04, r=0.018, depth=0.017, slope=0.008, material=m.black))

def wedge(K=undefined, g=undefined, name=undefined, spec=undefined, m=undefined, *_):
    src = spec.size
    w, d, h = src.w, src.d, src.h
    lean = 0.09
    zf = d / 2
    side = [[zf - 0.03, 0.012], [zf - 0.004, 0.03], [zf - 0.004 - h * lean, h - 0.02], [zf - 0.03 - h * lean, h],
        [-d / 2 + 0.1, h - 0.012], [-d / 2, h * 0.62], [-d / 2, 0.05], [-d / 2 + 0.03, 0.012]]
    shape = T.Shape()
    for i, (z_2, y, *_) in enumerate(side):
        if i:
            shape.lineTo(z_2, y)
        else:
            shape.moveTo(z_2, y)
    shape.closePath()
    shell = K.group(g, w / 2 - 0.003, 0, 0)
    shell.rotation.y = -PI / 2
    K.carve(shell, m.beige, shape, w - 0.006, 0.003).name = f"{text(name)}.case"
    for x in [-1, 1]:
        K.boxOn(g, m.rubber, x * (w / 2 - 0.06), 0, 0, 0.03, 0.014, d * 0.6).name = f"{text(name)}.foot"
    cy = h * 0.52
    z = zf - 0.004 - (cy - 0.03) * lean * div(h, h - 0.05) + 0.001
    K.box(g, m.charcoal, w / 2 - 0.05, 0.045, zf - 0.004, 0.03, 0.008, 0.01).name = f"{text(name)}.badge"
    return mountTube(K, g, name, spec, Obj(cx=-0.045, cy=cy, z=z, w=spec.lit.w + 0.075, h=spec.lit.h + 0.06, r=0.03,
        depth=0.008, slope=0.022, material=m.charcoal, lean=math.atan(lean)))

def monitor(K=undefined, g=undefined, name=undefined, spec=undefined, m=undefined, *_):
    src = spec.size
    w, d, h = src.w, src.d, src.h
    zf = d / 2 - 0.02
    tubeHousing(K, g, m.beige, name, Obj(w=w, h=h - 0.008, r=0.012, zFront=zf, zShoulder=0.05, zBack=-d / 2,
        cy=0.008 + (h - 0.008) / 2, tail=0.72, drop=0.01))
    for x in [-1, 1]:
        K.boxOn(g, m.rubber, x * (w / 2 - 0.05), 0, zf - 0.06, 0.03, 0.012, 0.05).name = f"{text(name)}.foot"
    K.boxOn(g, m.rubber, 0, 0, -0.03, 0.12, 0.06, 0.05).name = f"{text(name)}.foot"
    K.box(g, m.charcoal, 0.03, 0.033, zf + 0.001, w - 0.13, 0.022, 0.006).name = f"{text(name)}.door"
    knob(K, g, m.charcoal, name, -w / 2 + 0.03, 0.033, zf, 0.009, 0.01)
    return mountTube(K, g, name, spec, Obj(cy=h / 2 + 0.018, z=zf - 0.001, w=w - 0.02, h=spec.lit.h + 0.044, r=0.016,
        depth=0.021, slope=0.012, material=m.charcoal))

def swivel(K=undefined, g=undefined, name=undefined, spec=undefined, m=undefined, *_):
    src = spec.size
    w, d, h = src.w, src.d, src.h
    foot = 0.052
    zf = d / 2 - 0.018
    body = h - foot
    K.lathe(g, m.beige, [[0, 0], [0.13, 0], [0.132, 0.008], [0.1, 0.02], [0.085, 0.034], [0, 0.034]], 0, 0, -0.01,
        32).name = f"{text(name)}.base"
    K.lathe(g, m.beige, [[0, 0.036], [0.08, 0.036], [0.095, foot + 0.02], [0, foot + 0.02]], 0, 0, -0.01,
        32).name = f"{text(name)}.neckring"
    tubeHousing(K, g, m.beige, name, Obj(w=w, h=body, r=0.016, zFront=zf, zShoulder=0.06, zBack=-d / 2,
        cy=foot + body / 2, tail=0.56, drop=0.02))
    for i in range(4):
        K.box(g, m.grey, 0.06 + i * 0.028, foot + 0.022, zf + 0.002, 0.018, 0.007, 0.006).name = f"{text(name)}.button"
    return mountTube(K, g, name, spec, Obj(cy=foot + body / 2 + 0.016, z=zf - 0.001, w=spec.lit.w + 0.05,
        h=spec.lit.h + 0.045, r=0.016, depth=0.019, slope=0.016, material=m.beige))

def cube(K=undefined, g=undefined, name=undefined, spec=undefined, m=undefined, *_):
    src = spec.size
    w, d, h = src.w, src.d, src.h
    zf = d / 2 - 0.024
    tubeHousing(K, g, m.charcoal, name, Obj(w=w, h=h - 0.012, r=0.018, zFront=zf, zShoulder=0.09, zBack=-d / 2,
        cy=0.012 + (h - 0.012) / 2, tail=0.56, drop=-0.05))
    K.boxOn(g, m.black, 0, 0, 0.02, w * 0.8, 0.03, d * 0.7).name = f"{text(name)}.foot"
    for x in [-1, 1]:
        K.box(g, m.black, x * (w / 2 - 0.022), h / 2 + 0.03, zf + 0.001, 0.022, h - 0.17,
            0.008).name = f"{text(name)}.speaker"
    for i in range(5):
        K.box(g, m.grey, 0.07 + i * 0.034, 0.055, zf + 0.001, 0.022, 0.008, 0.006).name = f"{text(name)}.button"
    return mountTube(K, g, name, spec, Obj(cy=h / 2 + 0.034, z=zf - 0.001, w=spec.lit.w + 0.048, h=spec.lit.h + 0.052,
        r=0.022, depth=0.025, slope=0.018, material=m.black))

def scope(K=undefined, g=undefined, name=undefined, spec=undefined, m=undefined, *_):
    src = spec.size
    w, d, h = src.w, src.d, src.h
    zf = d / 2 - 0.03
    K.roundedBox(g, m.hammered, 0, 0.018 + (h - 0.036) / 2, zf - (d - 0.035) / 2, w, h - 0.036, d - 0.035,
        Obj(radius=0.008)).name = f"{text(name)}.case"
    for x in [-1, 1]:
        for z in [-0.2, 0.2]:
            K.cylOn(g, m.rubber, x * (w / 2 - 0.04), 0, z, 0.013, 0.02, 14).name = f"{text(name)}.foot"
    K.pipe(g, m.black, [[0, h - 0.024, -0.1], [0, h - 0.004, -0.08], [0, h - 0.004, 0.08], [0, h - 0.024, 0.1]], 0.0045,
        8).name = f"{text(name)}.handle"
    K.box(g, m.alloy, 0, h / 2, zf + 0.001, w - 0.014, h - 0.05, 0.004).name = f"{text(name)}.panel"
    K.box(g, m.charcoal, 0, 0.1, zf + 0.004, w - 0.05, 0.004, 0.004).name = f"{text(name)}.rule"
    for y in [0.33, 0.27, 0.21]:
        for x in [0.085, 0.125]:
            knob(K, g, m.black, name, x, y, zf + 0.003, 0.009 if x > 0.1 else 0.013, 0.018)
    for x in [-0.11, -0.055, 0, 0.055, 0.11]:
        knob(K, g, m.black, name, x, 0.062, zf + 0.003, 0.0125, 0.02)
    return mountTube(K, g, name, spec, Obj(cx=-0.05, cy=h - 0.13, z=zf + 0.002, w=0.156, h=0.156, r=0.078, depth=0.022,
        slope=0.008, material=m.black))

def panel(K, g, name, spec, m=undefined, *_):
    src = spec.size
    w, h, d = src.w, src.h, src.d
    head = spec.head
    y0 = h - head.h
    material = m[default(spec.skin, "black")]
    zf = default(spec.stand.z, 0.02) if spec.stand else d / 2
    shell = K.group(g, 0, y0 + head.h / 2, 0)
    loft(K, shell, material, [Obj(z=zf - head.d, w=head.w * default(head.tail, 0.8), h=head.h * default(head.tail, 0.8),
        r=0.01), Obj(z=zf - head.d * 0.5, w=head.w * 0.985, h=head.h * 0.985, r=0.008), Obj(z=zf - head.lip, w=head.w,
        h=head.h, r=default(head.r, 0.006)), Obj(z=zf, w=head.w, h=head.h, r=default(head.r,
        0.006))]).name = f"{text(name)}.shell"
    if spec.stand:
        s = spec.stand
        K.roundedSlab(g, m[default(spec.skin if nil(s.skin) else s.skin, "black")], 0, 0, 0, s.w, s.t, d, default(s.r,
            0.02)).name = f"{text(name)}.base"
        K.boxOn(g, m[default(spec.skin if nil(s.skin) else s.skin, "black")], 0, s.t, zf - head.d * 0.5 - s.post / 2,
            s.pillar, y0 - s.t + min(0.12, head.h * 0.3), s.post).name = f"{text(name)}.pillar"
    cy = y0 + default(head.chin, 0) + (head.h - default(head.chin, 0)) / 2
    node = K.anchor(g, f"{text(name)}.screen", 0, cy, zf + 0.0012)
    return createDisplayFace(K, node, name, merge(spec.lit, glass=Obj(margin=max(0.0008, min(head.w - spec.lit.w,
        head.h - spec.lit.h - default(head.chin, 0)) / 2 - 0.0015), back=0.001)))
STYLES = Obj(
# Tall wood column with a small screen near the top.
column=column, 
# Broad cabinet on splayed legs, cloth grille under the tube.
console=console, 
# One moulded shell with an arched crown.
bakelite=bakelite, 
# Small carry-anywhere set: visor over the tube, wire handle, stub feet.
visor=visor, 
# Plastic portable with a control strip beside the tube and a folded rod aerial.
portable=portable, 
# Wedge-sided terminal: the face leans back above a broad base.
wedge=wedge, 
# Box monitor on its own chin of controls.
monitor=monitor, 
# Desktop tube monitor on a tilt-and-swivel foot.
swivel=swivel, 
# Large living-room set with a speaker strip each side.
cube=cube, 
# Steel instrument case, round tube upper left, knob field right and below.
scope=scope, 
# Wall-hung or free-standing panel.
panel=panel)

def tube(w, h=undefined, diagonal=undefined, over=undefined, *_):
    if over is undefined:
        over = Obj()
    return merge(Obj(w=w, h=h, corner=0.022, curve="sphere", sagitta=tubeSagitta(diagonal, default(over.flatness, 1)),
        luminance=120, white=WHITE_POINTS.p4, refreshHz=50, power="valve_tube", polarity="mono", content="picture",
        tint="#2C312C", base="#2C312C", gloss=0.12), over)

# Build data per variant: overall size, housing style and lit face.
SETS = Obj({"screen.column_1949": Obj(style="column", floor=True, size=Obj(w=0.525, d=0.267, h=1.105), lit=tube(0.254,
    0.191, 0.318, Obj(corner=0.034, luminance=100))), "screen.bakelite_1950": Obj(style="bakelite", size=Obj(w=0.41,
    d=0.42, h=0.39), lit=tube(0.225, 0.17, 0.282, Obj(corner=0.036, luminance=100))),
    "screen.console_1955": Obj(style="console", floor=True, size=Obj(w=0.51, d=0.57, h=0.885), lit=tube(0.345, 0.27,
    0.432, Obj(corner=0.045))), "screen.oscilloscope_1960": Obj(style="scope", size=Obj(w=0.325, d=0.61, h=0.42),
    lit=tube(0.114, 0.114, 0.114, Obj(corner=0.057, luminance=60, white=WHITE_POINTS.p31, adapt=0.12, refreshHz=60,
    content="wave", curve="flat", sagitta=0, tint="#1B231F", base="#1B231F", inset=0.08, reference=90))),
    "screen.transistor_portable_1960": Obj(style="visor", size=Obj(w=0.21, d=0.25, h=0.22), lit=tube(0.162, 0.122,
    0.203, Obj(corner=0.018, refreshHz=60, power="transistor_tube"))), "screen.portable_1980": Obj(style="portable",
    size=Obj(w=0.336, d=0.4, h=0.397), lit=tube(0.243, 0.182, 0.304, Obj(corner=0.012, curve="cylinder", sagitta=0.0143,
    luminance=200, white=WHITE_POINTS.d93, refreshHz=60, power="transistor_tube", polarity="colour"))),
    "screen.video_terminal_1978": Obj(style="wedge", size=Obj(w=0.457, d=0.362, h=0.368), lit=tube(0.24, 0.18, 0.3,
    Obj(corner=0.018, luminance=110, refreshHz=60, power="transistor_tube", content="text", grid=[80, 16],
    inset=0.09))), "screen.composite_monitor_1984": Obj(style="monitor", size=Obj(w=0.363, d=0.399, h=0.317),
    lit=tube(0.265, 0.199, 0.33, Obj(corner=0.016, luminance=160, white=WHITE_POINTS.d93, refreshHz=60,
    power="transistor_tube", polarity="colour", content="text", grid=[40, 12], inset=0.13))),
    "screen.tube_television_1996": Obj(style="cube", size=Obj(w=0.66, d=0.521, h=0.603), lit=tube(0.549, 0.411, 0.686,
    Obj(corner=0.02, flatness=1.5, luminance=300, white=WHITE_POINTS.d65, refreshHz=60, power="blanked_tube",
    polarity="colour"))), "screen.tube_monitor_1999": Obj(style="swivel", size=Obj(w=0.41, d=0.42, h=0.402),
    lit=tube(0.325, 0.244, 0.406, Obj(corner=0.01, flatness=1.6, luminance=110, white=WHITE_POINTS.d93, refreshHz=85,
    power="blanked_tube", polarity="positive", content="text", grid=[90, 20]))),
    "screen.plasma_2008": Obj(style="panel", wall=True, size=Obj(w=1.233, d=0.093, h=0.723), head=Obj(w=1.233, h=0.723,
    d=0.093, lip=0.02, tail=0.86, r=0.008), lit=Obj(w=1.106, h=0.622, luminance=200, power="plasma", polarity="colour",
    content="picture")), "screen.lcd_monitor_2010": Obj(style="panel", size=Obj(w=0.569, d=0.21, h=0.433),
    head=Obj(w=0.569, h=0.342, d=0.05, lip=0.016, tail=0.6, chin=0.012), stand=Obj(w=0.26, t=0.014, pillar=0.07,
    post=0.03, r=0.09, z=0.03), lit=Obj(w=0.531, h=0.299, luminance=250, power="lamp_panel", polarity="positive",
    content="text", grid=[96, 20])), "screen.thin_panel_2024": Obj(style="panel", skin="charcoal", size=Obj(w=1.441,
    d=0.235, h=0.878), head=Obj(w=1.441, h=0.826, d=0.045, lip=0.006, tail=0.6, r=0.003), stand=Obj(w=0.47, t=0.01,
    pillar=0.34, post=0.026, r=0.012, z=0.022, skin="charcoal"), lit=Obj(w=1.4288, h=0.8037, luminance=800,
    refreshHz=120, power="emissive_panel", polarity="colour", content="picture", black=0))})

def createDisplay(K, parent, opts=undefined, *_):
    """Television set, monitor, terminal head or oscilloscope. Floor-standing sets are furniture, the
    rest are props; wall panels are mounted at their own bottom edge.
    """
    if opts is undefined:
        opts = Obj()
    variant = opts.variant
    if variant is undefined:
        variant = "tube_television_1996"
    id = variant if includes(variant, ".") else f"screen.{text(variant)}"
    spec = js_at(SETS, id)
    if not spec:
        raise RangeError(f"createDisplay: unknown variant \"{text(variant)}\" (expected one of: {join(keys(SETS), ", ")})")
    name = uid("Display", opts.name)
    g = seat(K.anchor(parent, name), opts)
    face = STYLES[spec.style](K, g, name, spec, stock(K))
    row = SCREEN_VARIANTS[id]
    if spec.floor:
        src = spec.size
        w, d, h = src.w, src.d, src.h
        tagFurniture(g, merge(Obj(id=name, kind="television", com="measured"), bodySpec(g, row),
            solids=[solidSpan("cabinet", -w / 2, w / 2, 0.21, h, -d / 2, d / 2), solidSpan("legs", -w / 2 + 0.014,
            w / 2 - 0.014, 0, 0.21, -0.165, d / 2 - 0.05)] if spec.style == "console" else [solidSpan("cabinet", -w / 2,
            w / 2, 0, h, -d / 2, d / 2)]))
    else:
        tagProp(g, merge(Obj(id=name, key=bool(opts.key), mounted=bool(spec.wall), instrument=spec.style == "scope",
            com="measured"), bodySpec(g, row)))
    tagAnchors(g, Obj(screen=face.anchor))
    emitSource = "crt_green" if spec.lit.white == WHITE_POINTS.p31 or spec.lit.white == WHITE_POINTS.p1 else "flat_panel" if spec.style == "panel" else "crt_screen"
    emit = tagScreenEmitter(g, face, Obj(source=emitSource, years=[row.eraStart, row.eraEnd]))
    if opts.content:
        face.api.setContent(opts.content)
    return expose(g, face.api, Obj(screen=face.node, screenFace=face.face, screenLight=emit.anchor), displayInfo(face,
        merge(spec.size)))

# ── Projection ───────────────────────────────────────────────────────────────
PROJECTION = Obj({"screen.cinema_scope": Obj(size=Obj(w=12.7, d=0.14, h=5.72), lit=Obj(w=12, h=5.02, luminance=48,
    white=WHITE_POINTS.cinema, refreshHz=48, power="shutter", polarity="colour", content="picture", adapt=0.8,
    reference=60, base="#C9C5BC", gloss=0.95, black=0.004, glass=None)),
    "screen.home_projection_1955": Obj(size=Obj(w=1.37, d=0.7, h=1.9), lit=Obj(w=1.27, h=0.95, luminance=30,
    white=WHITE_POINTS.cinema, refreshHz=48, power="shutter", polarity="colour", content="picture", adapt=0.8,
    reference=50, base="#C9C5BC", gloss=0.9, black=0.01, glass=None))})

def createProjectionScreen(K=undefined, parent=undefined, opts=undefined, *_):
    """Reflective screen; its face glows with the projected picture and is matt white when dark."""
    if opts is undefined:
        opts = Obj()
    variant = opts.variant
    if variant is undefined:
        variant = "cinema_scope"
    id = variant if includes(variant, ".") else f"screen.{text(variant)}"
    spec = js_at(PROJECTION, id)
    if not spec:
        raise RangeError(f"createProjectionScreen: unknown variant \"{text(variant)}\" (expected one of: {join(keys(PROJECTION), ", ")})")
    name = uid("ProjectionScreen", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    src = spec.size
    w, d, h = src.w, src.d, src.h
    lit = spec.lit
    row = SCREEN_VARIANTS[id]
    node = undefined
    if id == "screen.cinema_scope":
        cy = h / 2
        frame = K.group(g, 0, cy, 0)
        ringLoft(K, frame, m.velvet, [Obj(z=-d / 2, w=w, h=h, r=0.02), Obj(z=d / 2 - 0.02, w=w, h=h, r=0.02),
            Obj(z=d / 2, w=w - 0.04, h=h - 0.04, r=0.01), Obj(z=d / 2, w=lit.w + 0.02, h=lit.h + 0.02, r=0),
            Obj(z=-d / 2, w=lit.w - 0.02, h=lit.h - 0.02, r=0)]).name = f"{text(name)}.masking"
        K.box(frame, K.mat("#C9C5BC", 0.95, 0, Obj(name="screenSheet")), 0, 0, -d / 2 + 0.03, lit.w + 0.004,
            lit.h + 0.004, 0.004).name = f"{text(name)}.sheet"
        node = K.anchor(frame, f"{text(name)}.screen", 0, 0, -d / 2 + 0.0328)
    else:
        top = h - 0.02
        bottom = top - lit.h - 0.05
        K.cylOn(g, m.alloy, 0, 0.12, -0.05, 0.012, h - 0.12, 14).name = f"{text(name)}.post"
        for i in range(3):
            a = PI / 2 + i * 2 * PI / 3
            K.rod(g, m.alloy, [0, 0.36, -0.05], [math.cos(a) * 0.46, 0.0085, -0.05 + math.sin(a) * 0.46], 0.008,
                10).name = f"{text(name)}.leg"
        K.roundedBox(g, m.hammered, 0, bottom - 0.03, -0.02, w, 0.062, 0.062,
            Obj(radius=0.02)).name = f"{text(name)}.case"
        K.rod(g, m.alloy, [-lit.w / 2 - 0.03, top, -0.02], [lit.w / 2 + 0.03, top, -0.02], 0.008,
            10).name = f"{text(name)}.rail"
        K.box(g, m.velvet, 0, bottom + (top - bottom) / 2, -0.021, lit.w + 0.05, top - bottom,
            0.0012).name = f"{text(name)}.border"
        K.box(g, K.mat("#C9C5BC", 0.95, 0, Obj(name="screenSheet")), 0, bottom + 0.025 + lit.h / 2, -0.0198, lit.w,
            lit.h, 0.0012).name = f"{text(name)}.sheet"
        node = K.anchor(g, f"{text(name)}.screen", 0, bottom + 0.025 + lit.h / 2, -0.0188)
    face = createDisplayFace(K, node, name, lit)
    if id == "screen.cinema_scope":
        tagProp(g, merge(Obj(id=name, mounted=True, com="measured"), bodySpec(g, row)))
    else:
        tagFurniture(g, merge(Obj(id=name, kind="projectionScreen", com="measured"), bodySpec(g, row),
            solids=[solidSpan("stand", -0.41, 0.41, 0, 0.36, -0.29, 0.42), solidSpan("sheet", -w / 2, w / 2,
            h - lit.h - 0.15, h, -0.064, 0.012)]))
    tagAnchors(g, Obj(screen=face.anchor))
    emit = tagScreenEmitter(g, face, Obj(source="projection_screen", years=[row.eraStart, row.eraEnd]))
    if opts.content:
        face.api.setContent(opts.content)
    return expose(g, face.api, Obj(screen=face.node, screenFace=face.face, screenLight=emit.anchor), displayInfo(face,
        merge(spec.size)))

SCREENS_CATALOG = freeze_data(Obj(createDisplay=createDisplay, createProjectionScreen=createProjectionScreen))

# Citations used by the screen rows on top of the shared registry.
SCREEN_SOURCES = freeze_data(Obj(VAM371996="Victoria and Albert Museum, item O371996: tall console television receiver, 1949 (dimensions)",
    SMG241620="Science Museum Group, object co241620: moulded table television receiver, 1950-54 (dimensions, 15.1 kg)",
    SMG34497="Science Museum Group, object co34497: 17-inch console television receiver, 1955 (dimensions, 60 kg)",
    SMG34691="Science Museum Group, object co34691: laboratory oscilloscope, 1950s (18.25 kg)",
    SMG8413355="Science Museum Group, object co8413355: laboratory oscilloscope (dimensions)",
    SMG8067402="Science Museum Group, object co8067402: 8-inch transistor portable television, 1960-61 (dimensions, 3 kg)",
    CRTDB="Enthusiast cathode-ray tube database, single model entries (dimensions and weights, not checked against makers' sheets)",
    TERMINAL1978="Maker's technical manual for a 24 by 80 character video terminal (1978), chapter 1",
    TUBEMAKER1961="Tube maker's technical publication TPM-1508A (October 1961), Phosphors for Cathode-Ray Tubes: chromaticity tables",
    PANEL2008="Maker's specification sheet for a 50-inch plasma panel (2008)",
    PANEL2010="Maker's specification page for a 24-inch desktop liquid-crystal monitor (569 x 210 x 433 mm, 4 kg, 250 cd/m^2)",
    PANEL2024="Maker's specification page for a 65-inch emissive television panel (2024)",
    CINEMAGUIDE="Cinema trade guide to theatre screen sizes (10-15 m by 4-6 m)",
    HEATER="Electronics-repair newsgroup notes: a tube heater nears full emission in about 11 s and the high voltage bleeds off over a few seconds"))

def setRow(opts):
    id = opts.id
    kg = opts.kg
    lo = opts.lo
    if lo is undefined:
        lo = kg * 0.85
    hi = opts.hi
    if hi is undefined:
        hi = kg * 1.15
    massBasis = opts.massBasis
    massSrc = opts.massSrc
    sizeBasis = opts.sizeBasis
    src = opts.src
    density = opts.density
    body = opts.body
    note = opts.note
    row = omit(opts, "id", "kg", "lo", "hi", "massBasis", "massSrc", "sizeBasis", "src", "density", "body", "note")
    size = (js_at(SETS, id) or js_at(PROJECTION, id)).size
    return merge(Obj(status="reconstruction", family="screen"), row, Obj(id=id, factory="createDisplay" if js_at(SETS,
        id) else "createProjectionScreen", options=Obj(variant=id), dims=Obj(w=size.w, d=size.d, h=size.h,
        basis=sizeBasis, src=src[0]), mass=Obj(value=kg, lo=lo, hi=hi, basis=massBasis, src=js_at(src,
        0) if nil(massSrc) else massSrc), src=src, body=merge(Obj(fallback="abs"), body,
        mesh=merge(Obj(faceplate=Obj(material="leadGlass"), screenFace=Obj(mode="skip"),
        screenContent=Obj(mode="skip")), get(body, "mesh") or Obj()))), Obj(note=note) if note else Obj())

# Variant rows. The tube, chassis and transformer inside a set are not modelled; the density given
# to its housing is the average that reproduces the recorded mass.
SCREEN_VARIANTS = defineVariants([setRow(Obj(id="screen.cinema_scope", form="projection",
    label="Cinema screen with black masking, 2.39:1", eraStart=1953, eraEnd=None, culture=["international"],
    style="scope_masked", kg=150, lo=80, hi=260, massBasis="est", massSrc="ASSUMED", sizeBasis="est",
    src=["CINEMAGUIDE", "SMPTE431"], materials=["pvc", "velvet", "aluminium"],
    body=Obj(mesh=Obj(masking=Obj(density=69), sheet=Obj(density=125))))), setRow(Obj(id="screen.home_projection_1955",
    form="projection", label="Folding home-movie screen on a tripod", eraStart=1935, eraEnd=1985, culture=["american",
    "european"], style="tripod_roller", kg=5.9, lo=4, hi=9, massBasis="assumed", massSrc="ASSUMED", sizeBasis="assumed",
    src=["ASSUMED"], materials=["steel", "aluminium", "cotton"], body=Obj(mesh=Obj(post=Obj(material="steel",
    fill=0.25), leg=Obj(material="steel", fill=0.3), rail=Obj(material="steel", fill=0.3),
    case=Obj(material="aluminium", fill=0.16), border=Obj(density=300), sheet=Obj(density=300))))),
    setRow(Obj(id="screen.column_1949", form="crt_console",
    label="Tall console set, small screen high in a wood column", eraStart=1946, eraEnd=1952, culture=["british"],
    style="walnut_column", kg=28, lo=20, hi=40, massBasis="est", massSrc="SMG", sizeBasis="rec", src=["VAM371996",
    "TUBEMAKER1961"], materials=["walnut", "sodaGlass", "linen", "bakelite"], tipMin=0.15,
    body=Obj(mesh=Obj(case=Obj(density=164), plinth=Obj(material="pine"), cloth=Obj(material="linen"),
    slat=Obj(material="walnut"), bezel=Obj(material="bakelite"), knob=Obj(material="bakelite"))))),
    setRow(Obj(id="screen.bakelite_1950", form="crt_table", label="Moulded table set with a bulging tube",
    eraStart=1950, eraEnd=1954, culture=["british"], style="moulded_shell", kg=15.1, massBasis="rec", sizeBasis="rec",
    src=["SMG241620", "TUBEMAKER1961"], materials=["bakelite", "leadGlass", "rubber"],
    body=Obj(mesh=Obj(case=Obj(density=278), bezel=Obj(material="bakelite"), knob=Obj(material="bakelite"),
    louvre=Obj(material="bakelite"), foot=Obj(material="rubber"))))), setRow(Obj(id="screen.console_1955",
    form="crt_console", label="Seventeen-inch console set on splayed legs", eraStart=1953, eraEnd=1962,
    culture=["british"], style="splayed_leg", kg=60, massBasis="rec", sizeBasis="rec", src=["SMG34497",
    "TUBEMAKER1961"], materials=["walnut", "leadGlass", "bakelite", "linen", "brass"],
    body=Obj(mesh=Obj(case=Obj(density=355), neck=Obj(density=380), cloth=Obj(material="linen"),
    trim=Obj(material="brass"), bezel=Obj(material="bakelite"), knob=Obj(material="bakelite"),
    leg=Obj(material="beech"), ferrule=Obj(material="brass", fill=0.3))))), setRow(Obj(id="screen.oscilloscope_1960",
    form="crt_table", label="Laboratory oscilloscope with a round tube", eraStart=1958, eraEnd=1972, culture=["british",
    "american"], style="knob_field", kg=18.25, hi=30, massBasis="rec", massSrc="SMG34691", sizeBasis="rec",
    src=["SMG8413355", "SMG34691", "TUBEMAKER1961"], materials=["steel", "aluminium", "leadGlass", "bakelite"],
    body=Obj(mesh=Obj(case=Obj(density=227), panel=Obj(material="aluminium"), rule=Obj(material="aluminium"),
    knob=Obj(material="bakelite"), bezel=Obj(material="bakelite"), foot=Obj(material="rubber"),
    handle=Obj(material="leather"))), note="Size and mass come from two different recorded instruments")),
    setRow(Obj(id="screen.transistor_portable_1960", form="crt_table",
    label="First-generation transistor portable with a visor", eraStart=1960, eraEnd=1965, culture=["japanese"],
    style="visor_portable", kg=3, massBasis="rec", sizeBasis="rec", src=["SMG8067402"], materials=["aluminium",
    "leadGlass", "abs"], body=Obj(mesh=Obj(housing=Obj(density=318), visor=Obj(material="abs"),
    handle=Obj(material="aluminium"), foot=Obj(material="rubber"), knob=Obj(material="aluminium"))))),
    setRow(Obj(id="screen.portable_1980", form="crt_table", label="Twelve-inch colour portable with a side strip",
    eraStart=1974, eraEnd=1986, culture=["japanese"], style="side_strip", kg=12.5, massBasis="spec", sizeBasis="spec",
    src=["CRTDB"], materials=["abs", "leadGlass", "aluminium"], body=Obj(mesh=Obj(housing=Obj(density=316),
    strip=Obj(material="aluminium", fill=0.3), aerial=Obj(material="brass", fill=0.4), foot=Obj(material="rubber"))))),
    setRow(Obj(id="screen.video_terminal_1978", form="crt_table", label="Character terminal with a leaning face",
    eraStart=1975, eraEnd=1986, culture=["american"], style="wedge_terminal", kg=13.6, massBasis="spec",
    sizeBasis="spec", src=["TERMINAL1978", "TUBEMAKER1961"], materials=["abs", "leadGlass"],
    body=Obj(mesh=Obj(case=Obj(density=212), foot=Obj(material="rubber"))))),
    setRow(Obj(id="screen.composite_monitor_1984", form="crt_table",
    label="Thirteen-inch colour monitor for a home computer", eraStart=1982, eraEnd=1990, culture=["japanese",
    "american"], style="box_monitor", kg=11.6, massBasis="spec", sizeBasis="spec", src=["CRTDB"], materials=["abs",
    "leadGlass"], body=Obj(mesh=Obj(housing=Obj(density=231), foot=Obj(material="rubber"))))),
    setRow(Obj(id="screen.tube_television_1996", form="crt_table", label="Twenty-seven-inch living-room tube set",
    eraStart=1988, eraEnd=2005, culture=["international"], style="black_cube", kg=40.7, massBasis="spec",
    sizeBasis="spec", src=["CRTDB"], materials=["abs", "leadGlass"], body=Obj(mesh=Obj(housing=Obj(density=141))))),
    setRow(Obj(id="screen.tube_monitor_1999", form="crt_table", label="Seventeen-inch tube monitor on a swivel foot",
    eraStart=1995, eraEnd=2006, culture=["international"], style="swivel_foot", kg=15.4, massBasis="spec",
    sizeBasis="spec", src=["CRTDB"], materials=["abs", "leadGlass"], body=Obj(mesh=Obj(housing=Obj(density=232))))),
    setRow(Obj(id="screen.plasma_2008", form="flat", label="Fifty-inch plasma panel, wall hung", eraStart=2000,
    eraEnd=2014, culture=["international"], style="deep_panel", kg=33.6, massBasis="spec", sizeBasis="spec",
    src=["PANEL2008"], materials=["sodaGlass", "aluminium", "steel"], body=Obj(mesh=Obj(shell=Obj(density=411),
    faceplate=Obj(material="sodaGlass"))))), setRow(Obj(id="screen.lcd_monitor_2010",
    label="Twenty-four-inch desktop liquid-crystal monitor", eraStart=2006, eraEnd=2018, culture=["international"],
    style="desk_panel", kg=4, massBasis="spec", sizeBasis="spec", src=["PANEL2010"], materials=["abs", "sodaGlass",
    "steel"], body=Obj(mesh=Obj(shell=Obj(density=335), base=Obj(density=900), pillar=Obj(density=700),
    faceplate=Obj(material="sodaGlass"))))), setRow(Obj(id="screen.thin_panel_2024",
    label="Sixty-five-inch emissive panel on a low stand", eraStart=2018, eraEnd=None, culture=["international"],
    style="thin_panel", kg=18.5, massBasis="spec", sizeBasis="est", src=["PANEL2024"], materials=["sodaGlass",
    "aluminium", "steel"], body=Obj(mesh=Obj(shell=Obj(density=322), base=Obj(density=1000), pillar=Obj(density=300),
    faceplate=Obj(material="sodaGlass"))),
    note="Panel size and both masses are published; the depth of the stand is estimated"))],
    Obj(sources=SCREEN_SOURCES))
