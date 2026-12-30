# SPDX-License-Identifier: MIT
# Translated from src/library/ferry_pier.js. Do not edit.
"""Bosphorus landing. Local Y is measured from still water, +Z points out to the berth."""
import math
from ..js import (JsTypeError, Obj, RangeError, at, div, fields, flat, get, irange, is_finite, merge, nil, text,
    undefined)
from .common import expose, markDynamic, seat, uid
from .anchors import tagAnchors
from ..validation.spatial_tags import tagSurface
from .arch.geometry import (bar, beam, blockOn, concat, emit)
from .pier_pavilion import buildPavilion
from .pier_signals import buildSignal

sides = [-1, 1]
halfPi = math.pi / 2
fenderZ = 0.35
gangwayWidth = 1.8

def place(K=undefined, parent=undefined, kind=undefined, opts=undefined, *_):
    for key in ["x", "y", "z", "yaw"]:
        if at(opts, key) is not undefined and not is_finite(opts[key]):
            raise RangeError(text(key) + " must be finite")
    if get(opts, "name") is not undefined and not isinstance(get(opts, "name"), str):
        raise JsTypeError("Expected a name string")
    return seat(K.anchor(parent, uid(kind, get(opts, "name"))), opts)

def quay(K, deck, deckY):
    src = K.m
    oak, walnut, castIron, rubber, steel, travertine, floorboard = src.oak, src.walnut, src.castIron, src.rubber, src.steel, src.travertine, src.floorboard
    piles = []
    braces = []
    joists = []
    fenders = []
    bollards = []
    K.box(deck, floorboard, 0, -0.08, -7.12, 28, 0.16, 13.76).name = "landingDeck"
    K.box(deck, walnut, 0, -0.275, -0.13, 28, 0.25, 0.26)
    K.box(deck, travertine, 0, -0.08, -0.12, 28, 0.16, 0.24).name = "coping"
    for i in range(-4, 4 + 1):
        x = i * 3.375
        joists.append(blockOn(x, -0.43, -7.1, 0.32, 0.27, 13.68))
        for z in [-0.55, -4.85, -9.15, -13.45]:
            piles.append(bar([x, -deckY - 2, z], [x, -0.425, z], 0.218, 14))
            if z == -0.55 or abs(i) == 4:
                K.cyl(deck, castIron, x, -0.54, z, 0.23, 0.113, 14)
                K.cyl(deck, K.m.wetSlate, x, -deckY, z, 0.224, 0.47, 14)
            if i < 4 and (z == -0.55 or z == -13.45):
                braces.append(beam([x, -0.45, z - 0.2], [x + 3.375, -deckY - 0.37, z - 0.2], 0.16, 0.2))
        if not i:
            continue
        fender = K.anchor(deck, "fender." + text(i), x, 0, fenderZ - 0.19)
        K.cylOn(fender, rubber, 0, -deckY - 0.3, 0, 0.173, deckY + 0.24, 20)
        for y in [-deckY, -0.5, -0.16]:
            K.cyl(fender, rubber, 0, y, 0, 0.19, 0.111, 20)
        K.cyl(fender, steel, 0, -0.062, 0, 0.133, 0.043, 16)
        K.box(fender, castIron, 0, -0.3, -0.17, 0.31, 0.21, 0.22)
        fenders.append(fender)
        if abs(i) == 2 or abs(i) == 4:
            continue
        post = K.anchor(deck, "mooring." + text(i), x, 0, -0.51)
        K.roundedBox(post, castIron, 0, 0.032, 0, 0.54, 0.064, 0.43, Obj(radius=0.021, segments=1))
        K.lathe(post, castIron, [[0, 0.06], [0.17, 0.06], [0.137, 0.104], [0.118, 0.315], [0.217, 0.355], [0.22, 0.4],
            [0.183, 0.434], [0, 0.448]])
        for s in sides:
            for end in sides:
                K.cyl(post, steel, s * 0.212, 0.072, end * 0.156, 0.023, 0.026, 6)
        bollards.append(K.anchor(post, "bollard." + text(i), 0, 0.258, 0))
    emit(K, deck, walnut, concat(*piles), Obj(name="piles"))
    emit(K, deck, oak, concat(*braces), Obj(name="braces"))
    emit(K, deck, walnut, concat(*joists), Obj(name="joists"))
    return Obj(bollards=bollards, fenders=fenders)

def lifeRing(K, deck, x, paint, *_):
    ring = K.anchor(deck, "lifeRing." + text(x), x, 0.82, -0.931)
    for s in sides:
        K.pipe(ring, K.m.steel, [[s * 0.193, 0.196, -0.14], [s * 0.193, 0.142, -0.075], [s * 0.193, 0.141, 0.041],
            [s * 0.193, 0.18, 0.088]], 0.014)
    K.ring(ring, paint.orange, 0, 0, 0, 0.313, 0.078, 40, 10).rotation.x = 0
    K.ring(ring, K.m.linen, 0, 0, 0, 0.427, 0.012, 40).rotation.x = 0
    for s in sides:
        for end in sides:
            a = math.atan2(s, end)
            band = K.group(ring)
            band.rotation.z = a
            K.cyl(band, paint.white, 0.311, 0, 0, 0.082, 0.11, 16).rotation.z = halfPi
            K.rod(band, K.m.linen, [0.38, 0, 0], [0.43, 0, 0], 0.014)
    return ring

def rail(K, root, paint=undefined, length=undefined, spans=undefined):
    posts = []
    uprights = []
    count = spans * 8
    for i in irange(0, count, last=True):
        x = div(length * i, count)
        if i % 8:
            uprights.append(bar([x, 0.146, 0], [x, 0.99, 0], 0.014, 6))
        else:
            posts.append(blockOn(x, 0, 0, 0.075, 1.085, 0.075))
            K.egg(root, paint.blue, x, 1.107, 0, 0.061, 0.072, 0.061, 10)
    emit(K, root, paint.blue, concat(*posts), Obj(name="railPosts"))
    emit(K, root, paint.white, concat(*uprights), Obj(name="pickets"))
    for y in [0.15, 0.87, 1.015]:
        K.box(root, paint.blue if y == 1.015 else paint.white, length / 2, y, 0, length, 0.055, 0.056)

def boarding(K, deck, paint):
    gates = []
    lifeRings = []
    start = 0.047
    travel = 1.129
    trackZ = -1.216
    tagAnchors(deck, Obj(slider=[Obj(name="gate." + text(s), at=[s * start, 0, trackZ], x=[s, 0, 0], y=[0, 1, 0], min=0,
        max=travel, mass=19) for s in sides]))
    for s in sides:
        front = K.group(deck, s * 1.14, 0, -1.071)
        front.rotation.y = 0 if s == 1 else math.pi
        rail(K, front, paint, 12.71, 7)
        flank = K.group(deck, s * 13.85, 0, -1.071)
        flank.rotation.y = halfPi
        rail(K, flank, paint, 12.8, 7)
        lifeRings.append(lifeRing(K, deck, s * 6.59, paint))
        gate = K.dynamic(deck, "gate." + text(s), 0, 0, trackZ)
        gate.rotation.y = 0 if s == 1 else math.pi
        rail(K, gate, paint, 1.085, 1)
        K.rod(gate, paint.blue, [0.014, 0.16, 0.032], [1.074, 0.975, 0.032], 0.023)
        K.pipe(gate, K.m.brass, [[0, 0.729, 0], [0, 0.753, -s * 0.087], [0, 0.939, -s * 0.087], [0, 0.966, 0]], 0.014)
        gates.append(gate)

    def setGate(open, *_):
        checkGate(open)
        for i, gate in enumerate(gates):
            gate.position.x = sides[i] * (start + travel * open)

    return Obj(setGate=setGate, gates=gates, lifeRings=lifeRings)

def checkGate(open):
    if not is_finite(open) or open < 0 or open > 1:
        raise RangeError("Gate opening must be in [0, 1]")

def checkRamp(reach, height, deckY):
    if not is_finite(reach) or reach < 0.45 or reach > 4:
        raise RangeError("Gangway reach must be 0.45 to 4 m")
    if not is_finite(height) or abs(height - deckY) > 1:
        raise RangeError("Gangway rise must be within 1 m of the deck")

def gangway(K, deck, paint, deckY):
    hinge = K.dynamic(deck, "gangwayHinge")
    bed = K.group(hinge)
    tip = K.anchor(hinge, "gangwayTip")
    rails = K.dynamic(deck, "gangwayRails")
    posts = []
    tubes = []
    K.box(bed, K.m.steel, 0, -0.051, 0.5, gangwayWidth, 0.102, 1).name = "rampBed"
    K.rod(deck, K.m.bronzeDark, [-0.985, -0.063, 0], [0.985, -0.063, 0], 0.062, 16)
    for z in [0.03, 0.97]:
        K.box(bed, paint.orange, 0, 0.003, z, 1.64, 0.006, 0.05)
    ribs = [blockOn(0, 0, (i + 1) / 16, 1.63, 0.007, 0.009) for i in range(15)]
    emit(K, bed, K.m.rubber, concat(*ribs), Obj(name="antiSlip"))
    for s in sides:
        x = s * 0.863
        K.box(bed, paint.blue, x, -0.013, 0.5, 0.074, 0.18, 1)
        for t in [0.06, 0.5, 0.94]:
            post = K.group(rails, x, 0, 0)
            K.cylOn(post, K.m.stainless, 0, 0, 0, 0.028, 1.025, 10)
            K.cylOn(post, paint.blue, 0, 0, 0, 0.048, 0.148, 10)
            posts.append(Obj(post=post, t=t))
        for y in [0.53, 1.025]:
            tube = K.cyl(rails, K.m.stainless if y == 0.53 else paint.blue, 0, 0, 0, 0.028, 1, 12)
            tubes.append(Obj(tube=tube, x=x, y=y))

    # Only the bed telescopes. Uprights stay plumb and the rails meet them at constant heights.
    def setGangway(reach, height=undefined, *_):
        if height is undefined:
            height = deckY
        checkRamp(reach, height, deckY)
        rise = height - deckY
        length = math.hypot(reach, rise)
        hinge.rotation.x = -math.atan2(rise, reach)
        bed.scale.z = length
        tip.position.z = length
        for item in posts:
            post, t = item.post, item.t
            post.position.set(post.position.x, t * rise, t * reach)
        for item_2 in tubes:
            tube, x, y = item_2.tube, item_2.x, item_2.y
            K.span(tube, K.V(x, y + 0.06 * rise, 0.06 * reach), K.V(x, y + 0.94 * rise, 0.94 * reach))

    return Obj(setGangway=setGangway, gangwayHinge=hinge, gangwayTip=tip)

def createFerryPier(K, parent, opts=undefined):
    """A 28 × 14 m landing with a 1.8 m gangway. Reach and tip height use pier-local metres."""
    if opts is undefined:
        opts = Obj()
    deckY, reach, height, open = fields(opts, deckY=1.45, reach=2, height=undefined, open=1)
    if height is undefined:
        height = deckY
    if not is_finite(deckY) or deckY < 0.8 or deckY > 3:
        raise RangeError("Deck height must be 0.8 to 3 m")
    checkGate(open)
    checkRamp(reach, height, deckY)
    g = place(K, parent, "FerryPier", opts)
    deck = K.anchor(g, "deck", 0, deckY, 0)
    pine = K.m.pine
    paint = Obj(white=K.mat("#EAE9DC", 0.56, 0.025, Obj(name="whiteEnamel")), blue=K.mat("#214770", 0.43, 0.09,
        Obj(name="pierBlue")), orange=K.mat("#ED5021", 0.54, 0.02, Obj(name="rescueOrange")), boards=K.mat("#E0DFCF",
        0.74, 0, merge(Obj(name="paintedPine"), Obj(normalMap=pine.normalMap, roughnessMap=pine.roughnessMap)
        if pine.normalMap else Obj(bumpMap=pine.map, bumpScale=0.002))), transom=K.mat("#509E9F", 0.24, 0,
        Obj(name="seaGlass", transparent=True, opacity=0.68, depthWrite=False, normalMap=K.m.flutedGlass.normalMap)))
    src = quay(K, deck, deckY)
    bollards, fenders = src.bollards, src.fenders
    src_2 = buildPavilion(K, deck, paint)
    hall, benches, clock, setClock = src_2.hall, src_2.benches, src_2.clock, src_2.setClock
    src_3 = boarding(K, deck, paint)
    setGate, gates, lifeRings = src_3.setGate, src_3.gates, src_3.lifeRings
    src_4 = gangway(K, deck, paint, deckY)
    setGangway, gangwayHinge, gangwayTip = src_4.setGangway, src_4.gangwayHinge, src_4.gangwayTip
    setGate(open)
    setGangway(reach, height)
    tagSurface(g, Obj(id=text(g.name) + ".deck", type="floor", topY=deckY, rect=Obj(minX=-14, maxX=14, minZ=-14,
        maxZ=0)))
    return expose(g, Obj(setGangway=setGangway, setGate=setGate, setClock=setClock), Obj(deck=deck, hall=hall,
        clock=clock, benches=benches, gates=gates, bollards=bollards, fenders=fenders, lifeRings=lifeRings,
        gangwayHinge=gangwayHinge, gangwayTip=gangwayTip, boarding=K.anchor(deck, "boarding", 0, 0, -1.22),
        entrance=K.anchor(deck, "entrance", 0, 0, -12), seats=flat([b.userData.anchors.seatAnchors for b in benches])),
        Obj(width=28, depth=14, deckY=deckY, gangwayWidth=gangwayWidth, fenderZ=fenderZ))

def createHarbourBeacon(K, parent, opts=undefined):
    """Round breakwater light, green by default. seek(t) takes absolute seconds."""
    if opts is undefined:
        opts = Obj()
    g = buildSignal(K, place(K, None, "HarbourBeacon", opts), opts, False)
    undefined if nil(parent) else parent.add(g)
    return g

def createChannelBuoy(K, parent, opts=undefined):
    """Floating channel mark. Water motion belongs to its parent, independent of the flash clock."""
    if opts is undefined:
        opts = Obj()
    g = markDynamic(buildSignal(K, place(K, None, "ChannelBuoy", opts), opts, True))
    undefined if nil(parent) else parent.add(g)
    return g

