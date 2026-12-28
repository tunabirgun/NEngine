# SPDX-License-Identifier: MIT
# Translated from src/library/writing_instruments.js. Do not edit.
"""NEngine Writing Instruments & Ink Traces (1:1 Metres)

  createWritingInstrument   quill, dip pen, fountain pen, pencil, ballpoint, felt marker, chalk,
                            bronze stylus and touch stylus
  createInkwell             glass well with a dip target and a rim to shed the drop on
  createBoardEraser         felt block for chalk and marker boards
  poseInstrument            sets the tip on a point and the shaft along a direction
  cursiveStrokes            abstract handwriting as nib contact points along ruled lines
  createInkTrace            ink, graphite, chalk or scratched wax that accumulates along strokes

Instruments rest along local X, tip toward -X, like the existing fountain pen. `anchors.nib` is the
contact point with +Y up the shaft, `anchors.grip` the tripod hold `info.gripAlong` metres from
it, and `info.tip` gives contact width, shape and the usual lean above the page.

Strokes are lists of `[x, z]` or `[x, z, seconds]` points on a page frame: +X along the line, +Z
toward the foot, +Y out of the surface. A wall board is the same frame stood upright.
"""
import math
from ..js import (Float32Array, Float64Array, Obj, RangeError, Uint32Array, Uint8Array, at as js_at, default, div,
    fields, fold, freeze_data, i32, irange, iround, join, keys, length as js_length, merge, nil, omit, pairs, power,
    rem, split, text, truthy, undefined)
from ..core import three as T
from ..validation.spatial_tags import tagProp
from ..core.math import clamp, hash01, lerp
from .common import expose, gripAnchor, seat, uid
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants
from .media_forms import loft, markLive
from .props import createFountainPen

PI = math.pi
HALF = PI / 2

def stock(K):
    m, P = K.m, K.palette
    def named(name, color, rough, metal=0):
        return K.mat(color, rough, metal, Obj(name=name))
    return merge(m, horn=named("quillHorn", "#C9B48A", 0.4), vane=named("quillVane", "#CFC9BC", 0.85),
        lacquer=named("pencilLacquer", K.blend(P.brass, "#8A5A1E", 0.45), 0.42), cedar=named("pencilCedar", "#B28A5E",
        0.8), graphite=named("pencilLead", "#2B2B2D", 0.5, 0.2), holder=named("penHolder", "#4A2219", 0.38),
        clearBarrel=named("ballBarrel", K.blend(P.blueShade, "#CFCBC1", 0.35), 0.35), blue=named("ballCap",
        K.blend(P.blueShade, "#1D2E45", 0.6), 0.4), chalk=named("chalkStick", "#D8D4CA", 0.98),
        marker=named("markerBody", "#C7C2B6", 0.45), markerCap=named("markerCap", "#1D1C1B", 0.4),
        white=named("stylusWhite", "#D9D6CF", 0.35), feltGrey=named("eraserFelt", "#4B4743", 0.98))

def tip(kind, width=undefined, hair=undefined, lean=undefined, ink=undefined, extra=undefined):
    """Contact shape of each instrument: `kind` broad (edge held at `angle`), pointed (swells on pulls
    toward the writer) or round; `width` and `hair` in metres; `lean` above the page in radians as
    `[low, usual, high]`; `ink` colour name; `gap` lift between words (m).
    """
    if extra is undefined:
        extra = Obj()
    return freeze_data(merge(Obj(kind=kind, width=width, hair=hair, lean=freeze_data(lean), ink=ink, angle=0.7,
        wordsPerDip=None), extra))

TOOLS = Obj({"book.quill": Obj(length=0.232, radius=0.0031, grip=0.034, tip=tip("broad", 0.0009, 0.00022, [0.8, 0.95,
    1.15], "ironGall", Obj(wordsPerDip=[1, 3, 6]))), "device.dip_pen": Obj(length=0.168, radius=0.0046, grip=0.036,
    tip=tip("pointed", 0.0007, 0.00018, [0.8, 0.95, 1.1], "ink", Obj(wordsPerDip=[2, 4, 8]))),
    "device.fountain_pen": Obj(length=0.138, radius=0.0058, grip=0.034, tip=tip("pointed", 0.00065, 0.00035, [0.7, 0.85,
    1], "ink")), "book.pencil": Obj(length=0.175, radius=0.0036, grip=0.034, tip=tip("round", 0.0006, 0.0006, [0.8,
    0.98, 1.2], "graphite")), "device.ballpoint": Obj(length=0.146, radius=0.0043, grip=0.032, tip=tip("round", 0.0004,
    0.0004, [0.9, 1.05, 1.3], "blue")), "device.felt_marker": Obj(length=0.137, radius=0.0088, rest=0.0091, grip=0.036,
    tip=tip("round", 0.0032, 0.0028, [0.7, 0.9, 1.2], "ink")), "device.chalk": Obj(length=0.0826, radius=0.00475,
    rest=0.00505, grip=0.024, tip=tip("round", 0.0058, 0.005, [0.5, 0.75, 1], "chalk")),
    "device.bronze_stylus": Obj(length=0.128, radius=0.0032, grip=0.036, tip=tip("round", 0.0009, 0.0007, [0.7, 0.9,
    1.1], "wax")), "device.touch_stylus": Obj(length=0.166, radius=0.00445, grip=0.034, tip=tip("round", 0.0008, 0.0008,
    [0.8, 0.98, 1.2], "screen"))})

def fn(K=undefined, axis=undefined, name=undefined, m=undefined, opts=undefined, *_):
    L, r = opts.length, opts.radius
    # Bare barrel cut to a point; the trimmed vane starts well above the hand.
    K.lathe(axis, m.horn, [[0, 0], [0.0004, 0.0005], [0.0012, 0.009], [r * 0.9, 0.019], [r, 0.03], [r, 0.082],
        [r * 0.72, 0.13], [0.0011, L - 0.012], [0, L - 0.006]], 0, 0, 0, 14).name = f"{text(name)}.barrel"
    def vane(side):
        s = T.Shape()
        wide = 0.019 if side > 0 else 0.0095
        y0 = 0.098 if side > 0 else 0.106
        edge = []
        for i in range(14 + 1):
            u = div(i, 14)
            # Quick swell at the foot, long taper to the tip, one split where the barbs parted.
            w = wide * power(min(1, u * 5), 0.8) * (1 - 0.62 * u ** 3) * (0.72 if abs(u - (0.62 if side > 0
                else 0.38)) < 0.02 else 1)
            edge.append([side * (0.0009 + w), lerp(y0, L - 0.003, u) + 0.012 * u])
        s.moveTo(side * 0.0006, y0 - 0.002)
        for x, y, *_ in edge:
            s.lineTo(x, min(y + 0.004, L))
        s.lineTo(side * 0.0006, L - 0.004)
        s.closePath()
        o = K.carve(axis, m.vane, s, 0.0005, 0)
        o.position.z = -0.00025
        o.name = f"{text(name)}.vane"
        return o
    # Vanes lie flat on the desk when the quill does.
    for side in [-1, 1]:
        o = vane(side)
        o.rotation.y = HALF
        o.position.set(-0.00025, 0, 0)

def fn_2(K=undefined, axis=undefined, name=undefined, m=undefined, opts=undefined, *_):
    L, r = opts.length, opts.radius
    K.lathe(axis, m.steel, [[0, 0], [0.0004, 0.0006], [0.0017, 0.013], [0.0026, 0.021], [0.0027, 0.031], [0, 0.031]], 0,
        0, 0, 12).name = f"{text(name)}.nib"
    K.lathe(axis, m.brass, [[0, 0.0305], [0.0033, 0.0305], [0.0036, 0.043], [0, 0.043]], 0, 0, 0,
        14).name = f"{text(name)}.ferrule"
    K.lathe(axis, m.holder, [[0, 0.0425], [r * 0.84, 0.0425], [r, 0.056], [r * 0.9, 0.09], [r * 0.5, 0.14], [r * 0.34,
        L - 0.002], [0, L]], 0, 0, 0, 16).name = f"{text(name)}.holder"

def fn_3(K=undefined, axis=undefined, name=undefined, m=undefined, opts=undefined, *_):
    L, r = opts.length, opts.radius
    K.lathe(axis, m.graphite, [[0, 0], [0.00025, 0.0003], [0.001, 0.0052], [0, 0.0052]], 0, 0, 0,
        10).name = f"{text(name)}.lead"
    cone = K.cyl(axis, m.cedar, 0, 0.005 + 0.0085, 0, 0.00098, 0.017, 6, r * 0.985)
    cone.name = f"{text(name)}.cone"
    K.cylOn(axis, m.lacquer, 0, 0.022, 0, r, L - 0.022 - 0.02, 6).name = f"{text(name)}.barrel"
    K.cylOn(axis, m.brass, 0, L - 0.0205, 0, r * 1.02, 0.0125, 16).name = f"{text(name)}.ferrule"
    K.lathe(axis, m.bookOxblood, [[0, L - 0.0085], [r * 0.92, L - 0.0085], [r * 0.92, L - 0.002], [r * 0.6, L], [0, L]],
        0, 0, 0, 14).name = f"{text(name)}.rubber"

def fn_4(K=undefined, axis=undefined, name=undefined, m=undefined, opts=undefined, *_):
    L, r = opts.length, opts.radius
    K.lathe(axis, m.brass, [[0, 0], [0.00035, 0.0002], [0.0011, 0.004], [0.0012, 0.0095], [0, 0.0095]], 0, 0, 0,
        12).name = f"{text(name)}.point"
    K.lathe(axis, m.blue, [[0, 0.009], [0.0018, 0.009], [r * 0.95, 0.0215], [0, 0.0215]], 0, 0, 0,
        14).name = f"{text(name)}.cone"
    K.cylOn(axis, m.clearBarrel, 0, 0.021, 0, r, L - 0.021 - 0.0075, 6).name = f"{text(name)}.barrel"
    K.lathe(axis, m.blue, [[0, L - 0.008], [r * 0.98, L - 0.008], [r * 0.9, L - 0.001], [0, L]], 0, 0, 0,
        14).name = f"{text(name)}.plug"

def fn_5(K=undefined, axis=undefined, name=undefined, m=undefined, opts=undefined, *_):
    L, r = opts.length, opts.radius
    K.lathe(axis, m.markerCap, [[0, 0], [0.0012, 0.0003], [0.0019, 0.0024], [0.0019, 0.009], [0, 0.009]], 0, 0, 0,
        14).name = f"{text(name)}.felt"
    K.lathe(axis, m.markerCap, [[0, 0.0085], [0.0032, 0.0085], [0.0046, 0.0135], [0.0062, 0.0205], [r * 0.94, 0.0265],
        [0, 0.0265]], 0, 0, 0, 18).name = f"{text(name)}.collar"
    K.lathe(axis, m.marker, [[0, 0.026], [r, 0.026], [r, L - 0.03], [0, L - 0.03]], 0, 0, 0,
        20).name = f"{text(name)}.barrel"
    # The cap is posted on the tail while the pen is in use.
    K.lathe(axis, m.markerCap, [[0, L - 0.034], [r * 1.03, L - 0.034], [r * 1.03, L - 0.004], [r * 0.86, L], [0, L]], 0,
        0, 0, 20).name = f"{text(name)}.cap"

def fn_6(K=undefined, axis=undefined, name=undefined, m=undefined, opts=undefined, *_):
    L, r = opts.length, opts.radius
    # Worn to a slant on the writing end.
    K.lathe(axis, m.chalk, [[0, 0], [r * 0.5, 0.0004], [r * 0.84, 0.003], [r, 0.007], [r * 1.06, L - 0.001], [r, L], [0,
        L]], 0, 0, 0, 18).name = f"{text(name)}.stick"

def fn_7(K=undefined, axis=undefined, name=undefined, m=undefined, opts=undefined, *_):
    L, r = opts.length, opts.radius
    K.lathe(axis, m.bronzeDark, [[0, 0], [0.0004, 0.0005], [r * 0.7, 0.02], [r, 0.04], [r * 0.85, L - 0.034], [r * 0.6,
        L - 0.018], [0, L - 0.018]], 0, 0, 0, 14).name = f"{text(name)}.shaft"
    blade = K.group(axis, 0, L - 0.021, 0)
    blade.rotation.x = -HALF
    loft(K, blade, m.bronzeDark, [Obj(z=0, w=0.003, h=0.0034, r=0.001), Obj(z=0.01, w=0.0016, h=0.0088, r=0.0006),
        Obj(z=0.021, w=0.0009, h=0.0102, r=0.0004)]).name = f"{text(name)}.eraser"

def fn_8(K=undefined, axis=undefined, name=undefined, m=undefined, opts=undefined, *_):
    L, r = opts.length, opts.radius
    K.lathe(axis, m.white, [[0, 0], [0.0008, 0.0002], [r * 0.93, 0.016], [0, 0.016]], 0, 0, 0,
        20).name = f"{text(name)}.point"
    K.lathe(axis, m.white, [[0, 0.0162], [r * 0.95, 0.0162], [r, 0.0172], [r, L - 0.0012], [r * 0.86, L], [0, L]], 0, 0,
        0, 24).name = f"{text(name)}.barrel"
BUILD = Obj({"book.quill": fn, "device.dip_pen": fn_2, "book.pencil": fn_3, "device.ballpoint": fn_4,
    "device.felt_marker": fn_5, "device.chalk": fn_6, "device.bronze_stylus": fn_7, "device.touch_stylus": fn_8})

def createWritingInstrument(K, parent, opts=undefined, *_):
    """Writing tool lying on the desk; the hand holds it by the `grips` frame, tripod style."""
    if opts is undefined:
        opts = Obj()
    wanted = opts.variant if truthy(opts.variant) else "pencil"
    id = next((k for k in keys(TOOLS) if k == wanted or js_at(split(k, "."), 1) == wanted), undefined)
    if not id:
        raise RangeError(f"createWritingInstrument: unknown variant \"{text(wanted)}\" (expected one of: {join([split(k, ".")[1] for k in keys(TOOLS)], ", ")})")
    spec = TOOLS[id]
    use = Obj(viewingDistance=[0.3, 0.38, 0.45], hands=1, traceSpeed=0.0297, grip=[4, 7],
        posture="thumb and index pinch the barrel, middle finger under it, the shaft in the web of the thumb")
    if id == "device.fountain_pen":
        # The existing pen keeps its geometry and row; it only gains the shared tip data.
        pen = createFountainPen(K, parent, opts)
        return expose(pen, Obj(), Obj(), Obj(radius=spec.radius, tip=spec.tip, axisHeight=0.0061, use=use))
    name = uid("WritingInstrument", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    axisHeight = spec.radius + 0.0002 if nil(spec.rest) else spec.rest
    axis = K.anchor(g, f"{text(name)}.axis", -js_length(spec) / 2, axisHeight, 0)
    axis.rotation.z = -HALF
    BUILD[id](K, axis, name, m, spec)
    nib = K.anchor(axis, f"{text(name)}.nibTip", 0, 0, 0)
    grip = gripAnchor(K, axis, f"{text(name)}.grip", 0, spec.grip, 0, "writing_pinch")
    tagProp(g, merge(Obj(id=name, held=bool(opts.held), com="measured"), bodySpec(g, WRITING_VARIANTS[id])))
    tagAnchors(g, Obj(grips=Obj(node=grip, y=[0, 1, 0], z=[0, 0, 1], radius=max(0.0035, spec.radius), length=0.036,
        hands=1, role="operate", handPose="writing_pinch", name="tripod")))
    return expose(g, Obj(), Obj(nib=nib, grip=grip, axis=axis), Obj(length=js_length(spec), radius=spec.radius,
        gripAlong=spec.grip, axisHeight=axisHeight, tip=spec.tip, use=use))

_x = T.Vector3()
_y = T.Vector3()
_z = T.Vector3()
_offset = T.Vector3()
_basis = T.Matrix4()

def poseInstrument(instrument, point, shaft, roll=undefined):
    """Moves an instrument so its tip stands on `point` with the shaft along `shaft`, both in the space of
    its parent; `roll` turns it about the shaft. Allocates nothing.
    """
    if roll is undefined:
        roll = 0
    src = instrument.userData.info
    length, axisHeight = src.length, src.axisHeight
    _x.copy(shaft).normalize()
    _z.set(-_x.z, 0, _x.x)
    if _z.lengthSq() < 1e-9:
        _z.set(0, 0, 1)
    _z.normalize()
    _y.crossVectors(_z, _x)
    if roll:
        _offset.copy(_y)
        _y.multiplyScalar(math.cos(roll)).addScaledVector(_z, math.sin(roll))
        _z.multiplyScalar(math.cos(roll)).addScaledVector(_offset, -math.sin(roll))
    _basis.makeBasis(_x, _y, _z)
    instrument.quaternion.setFromRotationMatrix(_basis)
    _offset.set(-length / 2, axisHeight, 0).applyQuaternion(instrument.quaternion)
    instrument.position.copy(point).sub(_offset)
    return instrument

def shaftDirection(lean, toward=0.6, out=undefined):
    """Shaft direction for a writer at `toward` (page-plane angle from +Z to +X) and a lean above the page."""
    if out is undefined:
        out = T.Vector3()
    return out.set(math.sin(toward) * math.cos(lean), math.sin(lean), math.cos(toward) * math.cos(lean))

# ── Desk companions ──────────────────────────────────────────────────────────
def createInkwell(K, parent, opts=undefined, *_):
    """Pressed-glass inkwell. `anchors.dip` is the ink surface the nib enters (3 to 6 mm deep), `rimTouch`
    the lip that takes the drop. `setInk(fill)` sets the level.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("Inkwell", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    side = 0.062
    h = 0.038
    neck = 0.0145
    depth = 0.034
    mouthY = 0.049
    turn = K.group(g)
    turn.rotation.x = -HALF
    glass = K.mat("#33403F", 0.12, 0.05, Obj(name="inkwellGlass"))
    loft(K, turn, glass, [Obj(z=0, w=side - 0.004, h=side - 0.004, r=0.007), Obj(z=0.003, w=side, h=side, r=0.009),
        Obj(z=h - 0.009, w=side, h=side, r=0.009), Obj(z=h - 0.002, w=side * 0.72, h=side * 0.72, r=0.02), Obj(z=h,
        w=side * 0.62, h=side * 0.62, r=0.019)]).name = f"{text(name)}.block"
    K.turnHollow(g, m.brass, [[neck, h - 0.001], [neck + 0.0036, h - 0.001], [neck + 0.0036, mouthY - 0.002],
        [neck + 0.0024, mouthY]], [[neck, mouthY], [neck, h - 0.001]], 0, 0, 0, 28).name = f"{text(name)}.collar"
    pool = K.dynamic(g, f"{text(name)}.pool", 0, h + 0.002, 0)
    K.cylOn(pool, m.ink2, 0, -0.0006, 0, neck - 0.0002, 0.0006, 24).name = f"{text(name)}.ink"
    dip = K.anchor(pool, f"{text(name)}.dip", 0, 0, 0)
    rimTouch = K.anchor(g, f"{text(name)}.rimTouch", 0, mouthY, neck + 0.0018)
    level = math.nan

    def setInk(fill=undefined, *_):
        nonlocal level
        if fill is undefined:
            fill = 0.7
        f = clamp(fill, 0, 1)
        if f == level:
            return
        level = f
        # The solid block hides the lower ink, so only the part inside the collar moves.
        pool.position.y = lerp(h + 0.0009, mouthY - 0.003, f)

    setInk(default(opts.fill, 0.7))
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), com="measured"), bodySpec(g, WRITING_VARIANTS["vessel.inkwell"])))
    tagAnchors(g, Obj(vessel=Obj(at=[0, mouthY, 0], y=[0, 1, 0], z=[0, 0, 1], radius=neck, depth=depth,
        profile=[[neck * 1.5, -depth], [neck * 1.5, -0.014], [neck, -0.011], [neck, 0]]), grips=Obj(at=[side / 2,
        h * 0.5, 0], y=[0, 1, 0], z=[1, 0, 0], radius=0.03, length=0.03, hands=1, role="steady", handPose="cup_cradle",
        name="steady")))
    return expose(g, Obj(setInk=setInk), Obj(dip=dip, rimTouch=rimTouch), Obj(mouthY=mouthY, mouthRadius=neck,
        dipDepth=[0.003, 0.006], transfer=Obj(transport=1.2, firstInk=2.5)))

def createBoardEraser(K=undefined, parent=undefined, opts=undefined, *_):
    """Felt eraser held by its wooden back, felt down."""
    if opts is undefined:
        opts = Obj()
    name = uid("BoardEraser", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    w, d, h = 0.127, 0.05, 0.034
    for i in range(6):
        K.boxOn(g, m.feltGrey, -w / 2 + (i + 0.5) * (w / 6), 0, 0, w / 6 - 0.0014, 0.021,
            d - 0.002).name = f"{text(name)}.felt"
    K.roundedBox(g, m.pine, 0, 0.021 + (h - 0.021) / 2, 0, w, h - 0.021, d,
        Obj(radius=0.004)).name = f"{text(name)}.back"
    face = K.anchor(g, f"{text(name)}.face", 0, 0, 0)
    face.rotation.x = PI
    tagProp(g, merge(Obj(id=name, held=bool(opts.held), com="measured"), bodySpec(g,
        WRITING_VARIANTS["device.board_eraser"])))
    tagAnchors(g, Obj(grips=Obj(at=[0, h, 0], y=[1, 0, 0], z=[0, 1, 0], radius=d / 2, length=0.09, hands=1,
        role="operate", handPose="handle_grip", name="back")))
    return expose(g, Obj(), Obj(face=face), Obj(width=w, depth=d, height=h))

# ── Strokes and traces ───────────────────────────────────────────────────────
# Timing of ordinary handwriting (seconds, metres per second).
WRITING_PACE = freeze_data(Obj(trace=0.0297, liftInWord=0.176, liftBetweenWords=0.494, lineReturn=0.7, wordGap=0.0035,
    wordLetters=4.7))

def cursiveStrokes(lines, opts=undefined):
    """Abstract cursive along ruled `lines` `{ x0, z, length }`: loops, ascenders and descenders in words, no
    letterforms. Every word is one or two strokes of contact points, timed so that the whole runs at
    `rate` letters a minute with its pauses; copying adults manage 60 to 115. Deterministic in `seed`.
    """
    xHeight, advance, slant, seed, points, indent, rate = fields(opts, xHeight=0.0023, advance=0.0031, slant=0.28,
        seed="hand", points=undefined, indent=0.012, rate=100)
    if points is undefined:
        points = iround(clamp(advance / 0.0009, 7, 20))
    strokes = []
    # Seconds of pen movement per letter once the gap after an average word is taken off.
    letter = max(0.12, div(60, rate) - div(WRITING_PACE.liftBetweenWords, WRITING_PACE.wordLetters))
    clock = 0
    for row, line in pairs(lines):
        if row:
            clock += WRITING_PACE.lineReturn - WRITING_PACE.liftBetweenWords
        x = line.x0 + (indent if rem(row, 9) == 0 else 0)
        end = line.x0 + js_length(line) * (0.55 if rem(row, 9) == 8 else 0.96 + 0.04 * hash01(f"{seed}.end", row))
        word = 0
        while True:
            key = row * 101 + word
            letters = 2 + math.floor(7 * power(hash01(f"{seed}.len", key), 1.4))
            if x + letters * advance > end:
                break
            stroke = []
            for i in range(letters):
                r = hash01(f"{seed}.kind", key * 13 + i)
                tall = 2.3 if r > 0.86 else 1.6 if r > 0.76 else 1
                deep = 1.25 if r < 0.1 else 0
                swing = 0.32 + 0.3 * hash01(f"{seed}.loop", key * 29 + i)
                for k in irange(1 if i else 0, points, last=True):
                    u = div(k, points)
                    rise = (0.5 - 0.5 * math.cos(2 * PI * u)) * tall - deep * max(0,
                        math.sin(2 * PI * (u - 0.5))) * (1 if u > 0.5 else 0)
                    back = -math.sin(2 * PI * u) * swing * advance
                    up = rise * xHeight * (0.92 + 0.16 * hash01(f"{seed}.size", key * 7 + i))
                    stroke.append([x + (i + u) * advance + back + slant * up, line.z - 0.0006 - up, clock + u * letter])
                clock += letter
                # Long words are written with one lift, as the hand moves up.
                if i == 4 and letters > 6:
                    strokes.append(stroke)
                    stroke = []
                    clock += WRITING_PACE.liftInWord
            if len(stroke) > 1:
                strokes.append(stroke)
            clock += WRITING_PACE.liftBetweenWords
            x += letters * advance + WRITING_PACE.wordGap * (0.8 + 0.5 * hash01(f"{seed}.gap", key))
            word += 1
    return strokes

INKS = Obj(ironGall=lambda K=undefined, *_: T.Color("#2A1F18"), ink=lambda K, *_: T.Color(K.m.ink2.color),
    graphite=lambda *_: T.Color("#4A4947"), blue=lambda K=undefined, *_: T.Color(K.blend(K.palette.blueShade, "#1A2740",
    0.65)), chalk=lambda *_: T.Color("#CFCBC0"), wax=lambda *_: T.Color("#8D7A55"), screen=lambda K=undefined,
    *_: T.Color(K.m.ink2.color))

TRACE_LIMIT = 24000

def createInkTrace(K, node, strokes, opts=undefined):
    """Draws `strokes` on the XZ plane of `node`. The ribbon is built once; showing part of it moves four
    vertices and a draw range, so its cost per frame does not depend on how much is written.

      setProgress(u)     share of the ink laid down, by length
      setTime(t)         seconds since the first contact, with the pauses and lifts of the strokes
      nibPoint(t, out)   world position of the tip at that time, raised between strokes
      duration, length   seconds and metres of the whole trace

    Points may carry their own times; otherwise they get an ordinary writing pace.
    """
    if opts is undefined:
        opts = Obj()
    contact = opts.tip or TOOLS["device.fountain_pen"].tip
    src = merge(contact, opts)
    kind, width, hair, angle = src.kind, src.width, src.hair, src.angle
    above = default(opts.above, 0.00024)
    raise_ = (0.02 if kind == "round" and width > 0.003 else 0.0025) if nil(opts["raise"]) else opts["raise"]
    name = opts.name if truthy(opts.name) else f"{text(node.name if truthy(node.name) else "page")}.ink"
    list_ = [s for s in strokes if js_length(s) > 1]
    total = fold(list_, lambda a, s: a + js_length(s), 0)
    if not len(list_):
        raise RangeError("createInkTrace: at least one stroke of two points is needed")
    if total > TRACE_LIMIT:
        raise RangeError(f"createInkTrace: {text(total)} contact points exceed the limit of {TRACE_LIMIT}")

    # Flat arrays per contact point: place, length of ink so far, time, half width along the page.
    px = Float64Array(total)
    pz = Float64Array(total)
    run = Float64Array(total)
    at = Float64Array(total)
    first = Uint8Array(total)
    i = 0
    ink = 0
    clock = 0
    for stroke in list_:
        for k, p in pairs(stroke):
            px[i] = p[0]
            pz[i] = p[1]
            first[i] = 1 if k == 0 else 0
            step = math.hypot(px[i] - js_at(px, i - 1), pz[i] - js_at(pz, i - 1)) if i else 0
            if k:
                ink += step
                clock += div(step, WRITING_PACE.trace)
            elif i:
                down = pz[i] - js_at(pz, i - 1)
                clock += WRITING_PACE.lineReturn if px[i] < js_at(px, i
                    - 1) - 0.02 and down > 0 else WRITING_PACE.liftBetweenWords if step > WRITING_PACE.wordGap * 0.7 else WRITING_PACE.liftInWord
            if len(p) > 2:
                if i and p[2] < js_at(at, i - 1):
                    raise RangeError("createInkTrace: contact times must not decrease")
                clock = p[2]
            run[i] = ink
            at[i] = clock
            i += 1
    segments = total - len(list_)

    def halfWidth(dx, dz=undefined):
        if kind == "broad":
            return (hair + (width - hair) * abs(math.sin(math.atan2(-float(dz), dx) - angle))) / 2
        if kind == "pointed":
            return (hair + (width - hair) * power(clamp(dz, 0, 1), 1.5)) / 2
        return (width + hair) / 4
    pos = Float32Array((total * 2 + 4) * 3)
    index = Uint32Array((segments + 1) * 6)
    ends = Uint32Array(segments)
    sideX = Float64Array(total)
    sideZ = Float64Array(total)
    for k in irange(total):
        a = k if js_at(first, k) else k - 1
        b = k + 1 if k + 1 < total and not js_at(first, k + 1) else k
        dx = px[b] - px[a]
        dz = pz[b] - pz[a]
        n = got if truthy(got := math.hypot(dx, dz)) else 1
        dx /= n
        dz /= n
        w = halfWidth(dx, dz)
        sideX[k] = -dz * w
        sideZ[k] = dx * w
        for v, q in [[k * 2, 1], [k * 2 + 1, -1]]:
            pos[v * 3] = px[k] + q * sideX[k]
            pos[v * 3 + 1] = above
            pos[v * 3 + 2] = pz[k] + q * sideZ[k]
    def quad(o=undefined, a=undefined, b=undefined, c=undefined, d=undefined):
        index[o] = a
        index[o + 1] = b
        index[o + 2] = c
        index[o + 3] = a
        index[o + 4] = c
        index[o + 5] = d
    tipAt = total * 2
    # The growing end comes first in the index, finished segments follow in writing order.
    quad(0, tipAt, tipAt + 1, tipAt + 2, tipAt + 3)
    k = 1
    s = 0
    while k < total:
        if js_at(first, k):
            k += 1
            continue
        quad((s + 1) * 6, (k - 1) * 2, k * 2, k * 2 + 1, (k - 1) * 2 + 1)
        ends[(s := s + 1) - 1] = k
        k += 1
    geo = T.BufferGeometry()
    attr = T.BufferAttribute(pos, 3)
    geo.setAttribute("position", attr)
    normals = Float32Array(len(pos))
    for k in range(1, len(normals), 3):
        normals[k] = 1
    geo.setAttribute("normal", T.BufferAttribute(normals, 3))
    geo.setIndex(T.BufferAttribute(index, 1))
    colour = T.Color(opts.color) if truthy(opts.color) else INKS[contact.ink](K)
    mesh = markLive(K.mesh(node, geo, T.MeshStandardMaterial(Obj(color=colour, roughness=0.45 if contact.ink == "ink"
        else 0.9, metalness=0, side=T.DoubleSide, name="inkTrace"))), Obj(open="ink"))
    mesh.name = name
    mesh.userData.nxNoShadow = True

    # Last contact point at or before `value` in a non-decreasing array.
    def locate(array, value=undefined, *_):
        lo = 0
        hi = total - 1
        while lo < hi:
            mid = i32(lo + hi + 1) >> 1
            if array[mid] <= value:
                lo = mid
            else:
                hi = mid - 1
        return lo
    shown = -1

    def show(k=undefined, u=undefined):
        nonlocal shown
        # `k` contact points are down and the nib is a share `u` of the way to the next.
        key = k + u
        if key == shown:
            return
        shown = key
        live = u > 0 and k + 1 < total and not js_at(first, k + 1)
        for v in range(4):
            far = v == 1 or v == 2
            q = 1 if v < 2 else -1
            x = (lerp(px[k], px[k + 1], u) if far else px[k]) if live else 0
            z = (lerp(pz[k], pz[k + 1], u) if far else pz[k]) if live else 0
            o = (tipAt + v) * 3
            j = k + 1 if far else k
            pos[o] = x + q * sideX[j] if live else 0
            pos[o + 1] = above
            pos[o + 2] = z + q * sideZ[j] if live else 0
        attr.needsUpdate = True
        # Finished segments are those that end at or before point `k`.
        lo = 0
        hi = segments
        while lo < hi:
            mid = i32(lo + hi) >> 1
            if ends[mid] <= k:
                lo = mid + 1
            else:
                hi = mid
        geo.setDrawRange(0, 6 + lo * 6)
        mesh.visible = lo > 0 or live

    duration = js_at(at, total - 1)
    def setProgress(u=undefined, *_):
        if u is undefined:
            u = 1
        want = clamp(u, 0, 1) * ink
        if u >= 1:
            show(total - 1, 0)
            return
        k = locate(run, want)
        next_ = run[k + 1] - run[k] if k + 1 < total else 0
        show(k, (want - run[k]) / next_ if next_ > 0 else 0)
    def setTime(t=undefined, *_):
        if t is undefined:
            t = 0
        if t < at[0]:
            show(0, 0)
            mesh.visible = False
            return
        if t >= duration:
            show(total - 1, 0)
            return
        k = locate(at, t)
        show(k, 0 if js_at(first, k + 1) else (t - at[k]) / max(1e-9, at[k + 1] - at[k]))
    def nibPoint(t, out=undefined, *_):
        if out is undefined:
            out = T.Vector3()
        c = clamp(t, at[0], duration)
        k = min(total - 2, locate(at, c))
        u = clamp((c - at[k]) / max(1e-9, at[k + 1] - at[k]), 0, 1)
        hop = math.sin(PI * u) * raise_ * (3 if math.hypot(px[k + 1] - px[k], pz[k + 1] - pz[k]) > 0.03
            else 1) if js_at(first, k + 1) else 0
        e = u * u * (3 - 2 * u) if js_at(first, k + 1) else u
        node.updateWorldMatrix(True, False)
        return out.set(lerp(px[k], px[k + 1], e), above + hop, lerp(pz[k], pz[k + 1], e)).applyMatrix4(node.matrixWorld)
    def isDown(t, *_):
        k = min(total - 2, locate(at, clamp(t, at[0], duration)))
        return t >= at[0] and t <= duration and not js_at(first, k + 1)
    api = Obj(mesh=mesh, duration=duration, length=ink, points=total, setProgress=setProgress, setTime=setTime,
        nibPoint=nibPoint, isDown=isDown)
    api.setProgress(default(opts.progress, 0))
    return api

WRITING_CATALOG = freeze_data(Obj(createWritingInstrument=createWritingInstrument, createInkwell=createInkwell,
    createBoardEraser=createBoardEraser))

# Citations used by the instrument rows on top of the shared registry.
WRITING_SOURCES = freeze_data(Obj(PENCILS="Pencil collectors' measurements: hexagonal cedar pencils, 175 mm long, 7.45 mm across, 3.6-6 g",
    BALLSTICK="Retail listing for a stick ballpoint pen (9.07 g)",
    CHALKSTICK="Retail listing for calcium carbonate blackboard chalk (3 1/4 in long, 3/8 in wide)"))

def toolRow(opts):
    id = opts.id
    kg = opts.kg
    lo = opts.lo
    if lo is undefined:
        lo = kg * 0.7
    hi = opts.hi
    if hi is undefined:
        hi = kg * 1.5
    size = opts.size
    basis = opts.basis
    if basis is undefined:
        basis = "assumed"
    massBasis = opts.massBasis
    if massBasis is undefined:
        massBasis = basis
    src = opts.src
    family = opts.family
    if family is undefined:
        family = "device"
    form = opts.form
    if form is undefined:
        form = "pen"
    range_ = opts.range
    row = omit(opts, "id", "kg", "lo", "hi", "size", "basis", "massBasis", "src", "family", "form", "range")
    return merge(Obj(status="reconstruction", culture=["european", "international"]), row, Obj(id=id, family=family),
        Obj(form=form) if form else Obj(), factory=default(row.factory, "createWritingInstrument"),
        options=undefined if row.factory else Obj(variant=split(id, ".")[1]), anchors=default(row.anchors, ["grips"]),
        dims=merge(Obj(w=size[0], d=size[1], h=size[2], basis=basis, src=src[0]), Obj(range=range_) if range_
        else Obj()), mass=Obj(value=kg, lo=lo, hi=hi, basis=massBasis, src=src[0]), src=src)

# Variant rows. Quills and pencils weigh less than the lightest object the `device` family admits, so
# they are filed under written media, whose loose form reaches down to three grams.
WRITING_VARIANTS = defineVariants([toolRow(Obj(id="book.quill", family="book", form="loose",
    label="Goose quill with a trimmed vane", eraStart=600, eraEnd=1850, culture=["european"], style="goose_quill",
    size=[0.232, 0.0295, 0.0065], kg=0.0034, lo=0.003, hi=0.012, src=["ASSUMED"], materials=["ivory", "silk"],
    body=Obj(mesh=Obj(barrel=Obj(density=780), vane=Obj(density=350))))), toolRow(Obj(id="device.dip_pen",
    label="Steel-nibbed dip pen", eraStart=1822, eraEnd=1960, style="steel_nib", size=[0.168, 0.0092, 0.0092],
    kg=0.0085, lo=0.008, src=["ASSUMED"], materials=["steel", "brass", "ebony"],
    body=Obj(mesh=Obj(nib=Obj(material="steel", fill=0.35), ferrule=Obj(material="brass", fill=0.7),
    holder=Obj(material="ebony"))))), toolRow(Obj(id="book.pencil", family="book", form="loose",
    label="Hexagonal cedar pencil", eraStart=1860, eraEnd=None, style="hexagonal", size=[0.175, 0.0073, 0.0073],
    kg=0.004, lo=0.0036, hi=0.0065, basis="rec", src=["PENCILS"], materials=["cedar", "brass", "rubber"],
    body=Obj(mesh=Obj(lead=Obj(density=2000), cone=Obj(material="cedar"), barrel=Obj(density=600),
    ferrule=Obj(material="brass", fill=0.22), rubber=Obj(material="rubber"))))), toolRow(Obj(id="device.ballpoint",
    label="Stick ballpoint", eraStart=1945, eraEnd=None, style="hexagonal_stick", size=[0.146, 0.0086, 0.0086],
    kg=0.009, lo=0.008, basis="assumed", massBasis="spec", src=["BALLSTICK"], materials=["polystyrene", "brass",
    "polypropylene"], body=Obj(mesh=Obj(point=Obj(material="brass"), cone=Obj(material="polypropylene"),
    barrel=Obj(density=1430), plug=Obj(material="polypropylene"))))), toolRow(Obj(id="device.felt_marker",
    label="Felt-tipped board marker", eraStart=1960, eraEnd=None, style="broad_felt", size=[0.137, 0.0181, 0.0181],
    kg=0.018, src=["ASSUMED"], materials=["polypropylene", "felt"], body=Obj(mesh=Obj(felt=Obj(material="felt"),
    collar=Obj(material="polypropylene"), barrel=Obj(density=555), cap=Obj(density=655))))),
    toolRow(Obj(id="device.chalk", form=None, label="Stick of blackboard chalk", eraStart=1800, eraEnd=None,
    style="round_stick", size=[0.0826, 0.01, 0.01], kg=0.0094, lo=0.008, basis="spec", massBasis="est",
    src=["CHALKSTICK"], materials=["limestone"], body=Obj(mesh=Obj(stick=Obj(density=1550))))),
    toolRow(Obj(id="device.bronze_stylus", label="Bronze stylus with a flat eraser", eraStart=-500, eraEnd=1200,
    culture=["greek", "roman", "european"], style="spatula_stylus", size=[0.128, 0.0102, 0.0064], kg=0.022,
    src=["ASSUMED"], materials=["bronze"], body=Obj(mesh=Obj(shaft=Obj(material="bronze"),
    eraser=Obj(material="bronze"))))), toolRow(Obj(id="device.touch_stylus", label="Tablet stylus", eraStart=2015,
    eraEnd=None, culture=["international"], style="plain_cylinder", size=[0.166, 0.0089, 0.0089], kg=0.02,
    src=["ASSUMED"], materials=["abs", "aluminium"], body=Obj(mesh=Obj(point=Obj(material="abs"),
    barrel=Obj(density=2080))))), toolRow(Obj(id="vessel.inkwell", family="vessel", form="glass",
    label="Pressed-glass inkwell with a brass collar", factory="createInkwell", anchors=["vessel", "grips"],
    eraStart=1780, eraEnd=1950, style="square_block", size=[0.062, 0.062, 0.049], kg=0.2, src=["ASSUMED"],
    materials=["sodaGlass", "brass"], body=Obj(mesh=Obj(block=Obj(density=1300), collar=Obj(material="brass"),
    ink=Obj(mode="skip"))))), toolRow(Obj(id="device.board_eraser", form=None, label="Felt board eraser",
    factory="createBoardEraser", eraStart=1863, eraEnd=None, style="felt_block", size=[0.127, 0.05, 0.034], kg=0.063,
    src=["ASSUMED"], materials=["felt", "pine"], body=Obj(mesh=Obj(felt=Obj(material="felt"),
    back=Obj(material="pine")))))], Obj(sources=WRITING_SOURCES))
