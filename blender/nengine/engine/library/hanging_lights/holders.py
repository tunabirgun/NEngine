# SPDX-License-Identifier: MIT
# Translated from src/library/hanging_lights/holders.js. Do not edit.
"""Standing and wall-mounted candle holders across eras (chamberstick, single and paired
candlesticks, three- and five-branch candelabra, wall sconce, floor torchere).

All free-standing forms sit on local `y = 0` with `+Z` facing the viewer. The wall sconce has
its backplate flush with `z = 0`, projecting into `+Z`, centred vertically on its mount.
Candles burn and shorten at the real beeswax rate through the shared source bank.
"""
import math
from ...js import Obj, RangeError, default, div, fields, freeze_data, merge, omit, take, text, undefined
from ...core import three as T
from ..vessels.forms import (beadGeometry, finish, placed, sweepGeometry, turnedGeometry)
from .fixtures import PAN_CUP

PI = math.pi
TAU = PI * 2

# Drip pan and candle socket; underside at y = 0, candle seat at `cup`.
def bobeche(K, r, opts=undefined):
    cup, bore = fields(opts, cup=PAN_CUP, bore=0.0115)
    return turnedGeometry(K, [[0, -0.004], [0.008, -0.004], [0.009, 0.001], [r * 0.72, 0.003], [r, 0.01], [r * 0.97,
        0.012], [r * 0.62, 0.007], [0.014, 0.008], [0.0125, 0.015], [bore * 1.32, cup * 0.82], [bore * 1.42,
        cup + 0.009], [bore * 1.04, cup + 0.009], [bore * 1.02, cup], [0, cup]], 24)

# Swept branch arm in the meridian plane `[r, y]`.
def branchArm(K, pts, r0, r1=undefined):
    if r1 is undefined:
        r1 = r0
    return sweepGeometry(K, [[0, y, r] for r, y, *_ in pts], Obj(width=lambda u=undefined, *_: 2 * (r0 + (r1 - r0) * u),
        thick=lambda u, *_: 1.75 * (r0 + (r1 - r0) * u), side=[1, 0, 0], radial=10, tubular=len(pts) * 6))

CANDLE_HOLDER_SOURCES = freeze_data(Obj(VAM_M_108_1924="Victoria and Albert Museum, M.108-1924, brass chamberstick, ca. 1700-1750 (form and saucer proportions)",
    VAM_M_262_1926="Victoria and Albert Museum, M.262-1926, cast brass baluster candlestick, ca. 1710-1730 (height and base proportion)",
    MET_1974_356_663="The Metropolitan Museum of Art, 1974.356.663, pair of neoclassical column candlesticks, late 18th century (proportions)",
    VAM_M_45_1956="Victoria and Albert Museum, M.45-1956, three-light silver candelabrum, ca. 1785 (arm span and height)",
    MET_33_120_328="The Metropolitan Museum of Art, 33.120.328, five-light gilt-bronze candelabrum, ca. 1800 (tier layout and base ratio)",
    VAM_M_74_1914="Victoria and Albert Museum, M.74-1914, brass two-branch wall sconce with reflector backplate, ca. 1700",
    MET_1977_102_1="The Metropolitan Museum of Art, 1977.102.1, tripod bronze and gilt floor candelabrum torchere, late 17th to 18th century"))

def build(c=undefined, *_):
    K = c.K
    brass = finish(K, "latten")
    # Wide dished circular saucer with a rolled rim and central turned candle socket.
    c.add("base", brass, turnedGeometry(K, [[0, 0], [0.058, 0, None, 1], [0.064, 0.005], [0.070, 0.014], [0.073, 0.019],
        [0.069, 0.021], [0.064, 0.015], [0.052, 0.008], [0.022, 0.008], [0.018, 0.012], [0.0155, 0.022], [0.0175,
        0.036], [0.021, 0.046], [0.021, 0.050], [0.013, 0.050], [0.0112, 0.044], [0.0112, 0.034], [0, 0.034]], 36))
    # Finger-ring loop handle on +X with a thumb-rest finial on top.
    loop = [[0.066, 0.014, 0], [0.081, 0.010, 0], [0.095, 0.018, 0], [0.098, 0.031, 0], [0.091, 0.043, 0], [0.079,
        0.046, 0], [0.070, 0.036, 0], [0.068, 0.020, 0]]
    c.add("handle", brass, sweepGeometry(K, loop, Obj(width=0.010, thick=0.0055, side=[0, 0, 1], radial=10,
        tubular=32)))
    c.add("handle", brass, beadGeometry(0.007, 0.0032, 0.008, 12), placed(0.084, 0.047, 0, 0, 0, -0.2))
    # Small conical extinguisher resting on a short lug on -X.
    c.add("snuffer", brass, sweepGeometry(K, [[-0.066, 0.018, 0], [-0.076, 0.025, 0], [-0.074, 0.048, 0]],
        Obj(width=0.004, radial=8, tubular=14)))
    c.add("snuffer", brass, turnedGeometry(K, [[0, 0.020], [0.012, 0.020, None, 1], [0.013, 0.023], [0.009, 0.040],
        [0.004, 0.056], [0.003, 0.062], [0, 0.064]], 18), placed(-0.074, 0.002, 0))
    c.grips = [Obj(name="ringHandle", at=[0.096, 0.028, 0], y=[0, 1, 0], z=[1, 0, 0], radius=0.007, length=0.032,
        hands=1, role="support", handPose="writing_pinch")]
    return [Obj(x=0, y=0.034, z=0)]

def build_2(c=undefined, *_):
    K = c.K
    brass = finish(K, "latten")
    # Stepped domed foot -> waisted neck -> central baluster knop -> flared bobeche & socket.
    c.add("stem", brass, turnedGeometry(K, [[0, 0], [0.061, 0, None, 1], [0.062, 0.008], [0.056, 0.014, None, 1],
        [0.049, 0.024], [0.033, 0.036], [0.018, 0.046], [0.013, 0.058], [0.017, 0.072], [0.013, 0.084], [0.014, 0.096],
        [0.022, 0.114], [0.021, 0.130], [0.013, 0.146], [0.0115, 0.162], [0.017, 0.172], [0.013, 0.180], [0.024, 0.186],
        [0.032, 0.194], [0.031, 0.198], [0.018, 0.197], [0.017, 0.214], [0.020, 0.221], [0.012, 0.221], [0.0108, 0.214],
        [0.0108, 0.198], [0, 0.198]], 36))
    c.grips = [Obj(name="stem", at=[0, 0.118, 0], y=[0, 1, 0], z=[0, 0, 1], radius=0.021, length=0.065, hands=1,
        role="support", handPose="handle_grip")]
    return [Obj(x=0, y=0.198, z=0)]

def build_3(c=undefined, opts=undefined, *_):
    K = c.K
    silver = finish(K, "silver_plate")
    spacing = default(opts.spacing, 0.26)
    if not (spacing >= 0.15 and spacing <= 0.48):
        raise RangeError(f"createCandleHolder: spacing must lie in [0.15, 0.48] m (got {text(spacing)})")
    half = spacing / 2
    plinth = c.block(0.104, 0.022, 0.104)
    step = c.block(0.084, 0.012, 0.084)
    column = turnedGeometry(K, [[0, 0.032], [0.035, 0.032, None, 1], [0.034, 0.042], [0.024, 0.052], [0.0175, 0.064],
        [0.016, 0.115], [0.014, 0.165], [0.018, 0.175], [0.0135, 0.184], [0.021, 0.198], [0.028, 0.210], [0.032, 0.217],
        [0.031, 0.221], [0.018, 0.219], [0.016, 0.232], [0.0115, 0.232], [0.0108, 0.214], [0, 0.214]], 28)
    points = []
    c.grips = []
    for sx in [-1, 1]:
        cx = sx * half
        c.add("base", silver, plinth, placed(cx, 0.011, 0))
        c.add("base", silver, step, placed(cx, 0.027, 0))
        c.add("stem", silver, column, placed(cx, 0, 0))
        points.append(Obj(x=cx, y=0.214, z=0))
        c.grips.append(Obj(name="leftStem" if sx < 0 else "rightStem", at=[cx, 0.12, 0], y=[0, 1, 0], z=[0, 0, 1],
            radius=0.016, length=0.08, hands=1, role="support", handPose="handle_grip"))
    return points

def build_4(c=undefined, *_):
    K = c.K
    silver = finish(K, "silver_plate")
    # Broad domed circular base, tapered classical shaft, central socket and two S-scroll arms.
    c.add("base", silver, turnedGeometry(K, [[0, 0], [0.078, 0, None, 1], [0.079, 0.010], [0.071, 0.018, None, 1],
        [0.062, 0.030], [0.042, 0.044], [0.022, 0.056], [0, 0.058]], 36))
    c.add("stem", silver, turnedGeometry(K, [[0, 0.054], [0.022, 0.056], [0.017, 0.072], [0.022, 0.088], [0.016, 0.104],
        [0.017, 0.158], [0.015, 0.215], [0.024, 0.232], [0.028, 0.248], [0.022, 0.264], [0.015, 0.284], [0.022, 0.304],
        [0.024, 0.322], [0, 0.326]], 32))
    pan = bobeche(K, 0.036, Obj(cup=0.026, bore=0.0112))
    c.add("pan", silver, pan, placed(0, 0.326, 0))
    reach = 0.148
    arm = branchArm(K, [[0.022, 0.246], [0.048, 0.232], [0.082, 0.222], [0.118, 0.242], [0.142, 0.272], [reach, 0.294]],
        0.0068, 0.0052)
    scroll = branchArm(K, [[0.056, 0.228], [0.066, 0.252], [0.054, 0.268], [0.042, 0.258]], 0.0042, 0.003)
    for ry in [PI / 2, -PI / 2]:
        c.add("branch", silver, arm, placed(0, 0, 0, 0, ry, 0))
        c.add("branch", silver, scroll, placed(0, 0, 0, 0, ry, 0))
        c.add("pan", silver, pan, placed(math.sin(ry) * reach, 0.296, 0))
    c.grips = [Obj(name="stem", at=[0, 0.155, 0], y=[0, 1, 0], z=[0, 0, 1], radius=0.017, length=0.09, hands=1,
        role="support", handPose="handle_grip")]
    return [Obj(x=0, y=0.352, z=0), Obj(x=reach, y=0.322, z=0), Obj(x=-reach, y=0.322, z=0)]

def build_5(c=undefined, *_):
    K = c.K
    gilt = finish(K, "gilt")
    bronze = finish(K, "bronze_paint")
    # Heavy stepped Empire base, bronze shaft with gilt collars, central socket + 4 diagonal arms.
    c.add("base", gilt, turnedGeometry(K, [[0, 0], [0.092, 0, None, 1], [0.093, 0.012], [0.084, 0.022, None, 1], [0.072,
        0.036], [0.048, 0.054], [0.026, 0.068], [0, 0.070]], 40))
    c.add("stem", bronze, turnedGeometry(K, [[0, 0.066], [0.026, 0.068], [0.021, 0.092], [0.028, 0.118], [0.020, 0.145],
        [0.021, 0.205], [0.018, 0.270], [0.030, 0.292], [0.034, 0.312], [0.026, 0.332], [0.018, 0.356], [0.026, 0.380],
        [0, 0.394]], 36))
    c.add("collar", gilt, turnedGeometry(K, [[0, 0.104], [0.030, 0.112], [0.030, 0.124], [0, 0.132]], 32))
    c.add("collar", gilt, turnedGeometry(K, [[0, 0.292], [0.036, 0.304], [0.036, 0.320], [0, 0.332]], 32))
    pan = bobeche(K, 0.038, Obj(cup=0.026, bore=0.0115))
    c.add("pan", gilt, pan, placed(0, 0.394, 0))
    reach = 0.168
    arm = branchArm(K, [[0.028, 0.308], [0.056, 0.292], [0.095, 0.282], [0.135, 0.302], [0.162, 0.330], [reach, 0.350]],
        0.0075, 0.0056)
    c.around("branch", gilt, arm, 4, None, PI / 4)
    c.around("pan", gilt, pan, 4, placed(0, 0.352, reach), PI / 4)
    c.grips = [Obj(name="stem", at=[0, 0.195, 0], y=[0, 1, 0], z=[0, 0, 1], radius=0.021, length=0.11, hands=2,
        role="support", handPose="handle_grip")]
    points = [Obj(x=0, y=0.420, z=0)]
    for i in range(4):
        a = PI / 4 + div(i, 4) * TAU
        points.append(Obj(x=reach * math.sin(a), y=0.378, z=reach * math.cos(a)))
    return points

def build_6(c=undefined, *_):
    K = c.K
    brass = finish(K, "latten")
    gilt = finish(K, "gilt")
    # Sculpted oval cartouche reflector backplate flush with z = 0, facing +Z.
    shape = T.Shape()
    segs = 40
    for i in range(segs + 1):
        a = div(i, segs) * TAU
        crest = 1 + 0.12 * max(0, math.sin(a)) ** 3 + 0.04 * math.cos(4 * a)
        x = 0.092 * math.cos(a) * (1 + 0.05 * math.cos(2 * a))
        y = 0.155 * math.sin(a) * crest
        if i == 0:
            shape.moveTo(x, y)
        else:
            shape.lineTo(x, y)
    plate = T.ExtrudeGeometry(shape, Obj(depth=0.008, bevelEnabled=True, bevelThickness=0.004, bevelSize=0.004,
        bevelSegments=2))
    plate.translate(0, 0, 0.004)
    c.add("plate", gilt, plate)
    # Raised inner reflector oval catching warm candlelight.
    inner = T.Shape()
    for i in range(32 + 1):
        a = div(i, 32) * TAU
        x = 0.064 * math.cos(a)
        y = 0.108 * math.sin(a)
        if i == 0:
            inner.moveTo(x, y)
        else:
            inner.lineTo(x, y)
    mirror = T.ExtrudeGeometry(inner, Obj(depth=0.006, bevelEnabled=True, bevelThickness=0.003, bevelSize=0.003,
        bevelSegments=2))
    mirror.translate(0, 0.005, 0.011)
    c.add("plate", brass, mirror)
    # Mounting boss and twin scrolled candle arms projecting forward into +Z.
    c.add("boss", brass, turnedGeometry(K, [[0, 0.010], [0.028, 0.012], [0.032, 0.022], [0.022, 0.036], [0, 0.040]],
        20), placed(0, -0.072, 0, PI / 2, 0, 0))
    pan = bobeche(K, 0.034, Obj(cup=0.024, bore=0.0112))
    points = []
    for sx in [-1, 1]:
        pts = [[sx * 0.014, -0.072, 0.028], [sx * 0.042, -0.090, 0.068], [sx * 0.078, -0.095, 0.118], [sx * 0.098,
            -0.074, 0.156], [sx * 0.096, -0.048, 0.162]]
        c.add("branch", brass, sweepGeometry(K, pts, Obj(width=0.011, thick=0.008, side=[0, 1, 0], radial=10,
            tubular=28)))
        c.add("pan", brass, pan, placed(sx * 0.096, -0.046, 0.162))
        points.append(Obj(x=sx * 0.096, y=-0.022, z=0.162))
    return points

def build_7(c=undefined, *_):
    K = c.K
    bronze = finish(K, "copper_dark")
    gilt = finish(K, "gilt")
    spread = 0.235
    # Sculpted tripod scroll legs resting flush on y = 0.
    for i in range(3):
        a = div(i, 3) * TAU + PI / 6
        sn, cs = math.sin(a), math.cos(a)
        legPts = [[0.036, 0.22], [0.068, 0.195], [0.115, 0.145], [0.168, 0.075], [0.208, 0.026], [spread, 0.016]]
        geo = sweepGeometry(K, [[r * sn, y, r * cs] for r, y in legPts], Obj(width=lambda u=undefined,
            *_: 0.034 - 0.008 * u, thick=lambda u, *_: 0.030 - 0.006 * u, side=[cs, 0, -sn], radial=10, tubular=30))
        geo.computeBoundingBox()
        if geo.boundingBox and abs(geo.boundingBox.min.y) > 1e-5:
            geo.translate(0, -geo.boundingBox.min.y, 0)
        c.add("base", bronze, geo)
        # Paw foot pad anchored at y = 0.
        c.add("base", gilt, turnedGeometry(K, [[0, 0], [0.024, 0, None, 1], [0.025, 0.012], [0.018, 0.024], [0, 0.026]],
            16), placed(spread * sn, 0, spread * cs))
    # Central plinth drum linking the three legs, then tall baluster shaft and wide grease pan.
    c.add("base", bronze, turnedGeometry(K, [[0, 0.095], [0.052, 0.098], [0.074, 0.125], [0.078, 0.165], [0.068, 0.215],
        [0.044, 0.245], [0, 0.250]], 32))
    c.add("stem", bronze, turnedGeometry(K, [[0, 0.244], [0.044, 0.246], [0.034, 0.275], [0.054, 0.325], [0.058, 0.375],
        [0.042, 0.430], [0.028, 0.475], [0.034, 0.505], [0.026, 0.530], [0.025, 0.720], [0.022, 0.940], [0.032, 0.985],
        [0.024, 1.020], [0.026, 1.095], [0.048, 1.135], [0.062, 1.168], [0, 1.172]], 32))
    c.add("collar", gilt, turnedGeometry(K, [[0, 0.486], [0.038, 0.496], [0.038, 0.514], [0, 0.524]], 28))
    c.add("collar", gilt, turnedGeometry(K, [[0, 0.968], [0.036, 0.978], [0.036, 0.996], [0, 1.006]], 28))
    # Wide circular dished grease pan and crown of three sockets.
    c.add("pan", gilt, turnedGeometry(K, [[0, 1.166], [0.056, 1.168], [0.098, 1.182], [0.118, 1.198], [0.114, 1.206],
        [0.092, 1.196], [0.045, 1.190], [0, 1.190]], 36))
    cup = bobeche(K, 0.032, Obj(cup=0.026, bore=0.0145))
    ringR = 0.058
    c.around("pan", gilt, cup, 3, placed(0, 1.190, ringR), 0)
    c.grips = [Obj(name="shaft", at=[0, 0.82, 0], y=[0, 1, 0], z=[0, 0, 1], radius=0.024, length=0.24, hands=2,
        role="support", handPose="handle_grip")]
    def fn(i):
        a = i / 3 * TAU
        return Obj(x=ringR * math.sin(a), y=1.216, z=ringR * math.cos(a))
    return [fn(v) for v in [0, 1, 2]]
HOLDERS = Obj(chamberstick_brass=Obj(form="table", mounted=False, bank=Obj(kind="candle", source="beeswax_candle",
    candle=Obj(radius=0.0105, height=0.145, wax="beeswax")), build=build), candlestick_baluster=Obj(form="table",
    mounted=False, bank=Obj(kind="candle", source="beeswax_candle", candle=Obj(radius=0.010, height=0.22,
    wax="beeswax")), build=build_2), candlestick_pair=Obj(form="table", mounted=False, bank=Obj(kind="candle",
    source="beeswax_candle", candle=Obj(radius=0.010, height=0.22, wax="beeswax")), build=build_3),
    candelabrum_three=Obj(form="table", mounted=False, bank=Obj(kind="candle", source="beeswax_candle",
    candle=Obj(radius=0.010, height=0.22, wax="beeswax")), build=build_4), candelabrum_five=Obj(form="table",
    mounted=False, bank=Obj(kind="candle", source="beeswax_candle", candle=Obj(radius=0.0105, height=0.22,
    wax="beeswax")), build=build_5), wall_sconce=Obj(form="wall", mounted=True, bank=Obj(kind="candle",
    source="beeswax_candle", candle=Obj(radius=0.010, height=0.18, wax="beeswax")), build=build_6),
    torchere=Obj(form="floor", mounted=False, bank=Obj(kind="candle", source="beeswax_candle", candle=Obj(radius=0.0135,
    height=0.25, wax="beeswax")), build=build_7))

def holderRow(key, opts):
    size = opts.size
    kg = opts.kg
    src = opts.src
    form = opts.form
    body = opts.body
    basis = opts.basis
    if basis is undefined:
        basis = "assumed"
    anchors = opts.anchors
    if anchors is undefined:
        anchors = None
    rest = omit(opts, "size", "kg", "src", "form", "body", "basis", "anchors")
    value, massBasis, massSrc = take(kg, 3)
    if massSrc is undefined:
        massSrc = "DESIGN"
    return merge(Obj(id=f"lamp.{text(key)}", family="lamp", form=form, factory="createCandleHolder",
        options=Obj(variant=key), status="reconstruction", src=[src]), Obj(anchors=anchors) if anchors else Obj(),
        Obj(dims=Obj(w=size[0], d=size[1], h=size[2], basis=basis, src=src), mass=Obj(value=value, lo=value * 0.65,
        hi=value * 1.35, basis=massBasis, src=massSrc), body=merge(body, mesh=merge(Obj(wax=Obj(mode="skip"),
        wick=Obj(mode="skip"), flame=Obj(mode="skip")), body.mesh or Obj()))), rest)

CANDLE_HOLDER_ROWS = [holderRow("chamberstick_brass", Obj(label="Brass chamberstick with thumb ring and extinguisher",
    eraStart=1680, eraEnd=1900, culture=["english", "european"], style="georgian", region="england", form="table",
    size=[0.188, 0.146, 0.179], kg=[0.58, "calc"], src="VAM_M_108_1924", anchors=["grips", "ember"], materials=["brass",
    "beeswax"], body=Obj(mesh=Obj(base=Obj(material="brass", fill=0.35), handle=Obj(material="brass", fill=0.85),
    snuffer=Obj(material="brass", fill=0.25)), fallback="brass"))), holderRow("candlestick_baluster",
    Obj(label="Turned brass baluster candlestick", eraStart=1690, eraEnd=1830, culture=["english", "dutch"],
    style="queen_anne", region="england", form="table", size=[0.124, 0.124, 0.418], kg=[0.92, "calc"],
    src="VAM_M_262_1926", anchors=["grips", "ember"], materials=["brass", "beeswax"],
    body=Obj(mesh=Obj(stem=Obj(material="brass", fill=0.22)), fallback="brass"))), holderRow("candlestick_pair",
    Obj(label="Paired neoclassical silver-plate column candlesticks", eraStart=1760, eraEnd=1850, culture=["english",
    "french"], style="neoclassical", region="england", form="table", size=[0.364, 0.104, 0.434], kg=[1.98, "calc"],
    src="MET_1974_356_663", anchors=["grips", "ember"], materials=["brass", "silver", "beeswax"],
    body=Obj(mesh=Obj(base=Obj(material="brass", fill=0.24), stem=Obj(material="brass", fill=0.16)),
    fallback="brass"))), holderRow("candelabrum_three", Obj(label="Three-branch silver-plate candelabrum",
    eraStart=1750, eraEnd=1900, culture=["english", "french"], style="regency", region="england", form="table",
    size=[0.368, 0.158, 0.572], kg=[2.35, "calc"], src="VAM_M_45_1956", anchors=["grips", "ember"], materials=["brass",
    "silver", "beeswax"], body=Obj(mesh=Obj(base=Obj(material="brass", fill=0.22), stem=Obj(material="brass",
    fill=0.20), branch=Obj(material="brass", fill=0.65), pan=Obj(material="brass", fill=0.35)), fallback="brass"))),
    holderRow("candelabrum_five", Obj(label="Five-branch bronze and gilt candelabrum", eraStart=1770, eraEnd=1910,
    culture=["french", "english"], style="empire", region="france", form="table", size=[0.314, 0.314, 0.640], kg=[4.65,
    "calc"], src="MET_33_120_328", anchors=["grips", "ember"], materials=["bronze", "brass", "beeswax"],
    body=Obj(mesh=Obj(base=Obj(material="brass", fill=0.25), stem=Obj(material="bronze", fill=0.22),
    collar=Obj(material="brass", fill=0.30), branch=Obj(material="brass", fill=0.65), pan=Obj(material="brass",
    fill=0.35)), fallback="bronze"))), holderRow("wall_sconce", Obj(label="Twin-branch brass reflector wall sconce",
    eraStart=1680, eraEnd=1860, culture=["english", "european"], style="baroque", region="england", form="wall",
    size=[0.260, 0.196, 0.349], kg=[1.95, "calc"], src="VAM_M_74_1914", anchors=["ember"], materials=["brass",
    "beeswax"], body=Obj(mesh=Obj(plate=Obj(material="brass", fill=0.16), boss=Obj(material="brass", fill=0.25),
    branch=Obj(material="brass", fill=0.65), pan=Obj(material="brass", fill=0.35)), fallback="brass"))),
    holderRow("torchere", Obj(label="Tripod bronze and gilt floor candle torchere", eraStart=1680, eraEnd=1850,
    culture=["italian", "french"], style="baroque", region="italy", form="floor", size=[0.402, 0.457, 1.466], kg=[17.5,
    "calc"], src="MET_1977_102_1", anchors=["grips", "ember"], materials=["bronze", "brass", "beeswax"],
    body=Obj(mesh=Obj(base=Obj(material="bronze", fill=0.42), stem=Obj(material="bronze", fill=0.16),
    collar=Obj(material="brass", fill=0.25), pan=Obj(material="brass", fill=0.32)), fallback="bronze")))]
