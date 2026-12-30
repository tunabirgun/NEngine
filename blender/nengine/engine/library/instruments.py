# SPDX-License-Identifier: MIT
# Translated from src/library/instruments.js. Do not edit.
"""NEngine Mechanical & Precision Instruments Catalog (13 Instruments)

Every instrument rests on local y = 0, tags its footprint with `tagProp`, and exposes
seek-safe pure mechanical setters on `prop.userData.api`.
"""
import math
from ..js import Obj, at, default, div, fields, freeze_data, i32, map_with, merge, power, take, text, u32, undefined
from ..validation.spatial_tags import tagProp
from ..core.math import clamp, glide
from .common import uid, seat, expose, gripAnchor
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants, designRow

pi = math.pi
tau = math.pi * 2
sin = math.sin
cos = math.cos

def begin(K=undefined, parent=undefined, prefix=undefined, opts=undefined, *_):
    name = uid(prefix, opts.name)
    return Obj(name=name, g=seat(K.anchor(parent, name), opts), m=K.m)

def hoop(K, parent=undefined, material=undefined, x=undefined, y=undefined, z=undefined, r=undefined, t=undefined,
        segs=28):
    o = K.ring(parent, material, x, y, z, r, t, segs)
    o.rotation.set(0, 0, 0)
    return o

def createBrassScales(K, parent, opts=undefined, *_):
    """Equal-arm precision brass balance. `setTilt(a)` rocks the beam while pans remain level."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "BrassScales", opts)
    name, g, m = src.name, src.g, src.m
    K.roundedSlab(g, m.walnut, 0, 0, 0, 0.3, 0.03, 0.14, 0.012).name = f"{text(name)}.base"
    K.lathe(g, m.brass, [[0, 0.03], [0.03, 0.03], [0.028, 0.045], [0.012, 0.07], [0.01, 0.38], [0.016, 0.39], [0.01,
        0.4], [0, 0.4]], 0, 0, 0, 18).name = f"{text(name)}.column"

    beam = K.dynamic(g, f"{text(name)}.beam", 0, 0.4, 0)
    K.box(beam, m.brass, 0, 0, 0, 0.44, 0.01, 0.012).name = f"{text(name)}.bar"
    K.egg(beam, m.gold, 0, 0.004, 0, 0.012, 0.012, 0.012, 10).name = f"{text(name)}.fulcrum"
    K.rod(beam, m.gold, [0, 0.008, 0], [0, 0.06, 0], 0.0025, 6).name = f"{text(name)}.pointer"

    def fn(sx):
        pan = K.dynamic(beam, f"{text(name)}{".panL" if sx < 0 else ".panR"}", sx * 0.2, 0, 0)
        K.lathe(pan, m.brass, [[0, -0.2], [0.05, -0.2], [0.06, -0.188], [0.058, -0.186], [0.048, -0.196], [0, -0.196]],
            0, 0, 0, 20).name = f"{text(name)}.dish"
        for i in range(3):
            a = i * tau / 3 + 0.5
            K.rod(pan, m.gold, [0, -0.004, 0], [cos(a) * 0.057, -0.187, sin(a) * 0.057], 0.0012,
                5).name = f"{text(name)}.hanger"
        return pan
    pans = [fn(v) for v in [-1, 1]]

    def setTilt(a, *_):
        t = clamp(a, -0.2, 0.2)
        beam.rotation.z = t
        for pan in pans:
            pan.rotation.z = -t

    tagProp(g, merge(Obj(id=name, key=True, instrument=True), bodySpec(g,
        INSTRUMENT_VARIANTS["instrument.brass_scales"])))
    return expose(g, Obj(setTilt=setTilt), Obj(beam=beam, panL=pans[0], panR=pans[1]), Obj(panDropY=0.204))

def createMarbleFunnelCounter(K=undefined, parent=undefined, opts=undefined, *_):
    """Marble funnel, escapement counting wheel, and deep void-drop chute."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "MarbleFunnelCounter", opts)
    name, g, m = src.name, src.g, src.m
    count = 5
    railEnd = [0.17, 0.6, 0.05]
    chuteTop = 0.44

    K.roundedSlab(g, m.walnut, 0, 0, 0, 0.56, 0.06, 0.4, 0.012).name = f"{text(name)}.base"
    for sx in [-1, 1]:
        K.boxOn(g, m.walnut, sx * 0.21, 0.06, -0.14, 0.04, 1.02, 0.04).name = f"{text(name)}.post"
    K.box(g, m.walnut, 0, 0.94, -0.14, 0.46, 0.04, 0.03).name = f"{text(name)}.crossbar"
    K.rod(g, m.brass, [0, 0.94, -0.125], [0, 0.94, -0.03], 0.006, 8).name = f"{text(name)}.bracket"
    K.ring(g, m.brass, 0, 0.94, 0, 0.034, 0.005, 20).name = f"{text(name)}.collar"
    K.lathe(g, m.brass, [[0.018, 0.86], [0.024, 0.86], [0.165, 1.05], [0.165, 1.06], [0.158, 1.06], [0.018, 0.868],
        [0.018, 0.86]], 0, 0, 0, 32).name = f"{text(name)}.funnel"
    for dz in [-0.014, 0.014]:
        K.rod(g, m.steel, [0.0, 0.845, dz + 0.01], [railEnd[0], railEnd[1], railEnd[2] + dz], 0.003,
            6).name = f"{text(name)}.rail"
    K.rod(g, m.steel, [0.09, 0.06, 0.03], [0.09, 0.725, 0.03], 0.004, 6).name = f"{text(name)}.railStay"

    wheel = K.dynamic(g, f"{text(name)}.wheel", 0.17, 0.53, -0.02)
    disc = K.cyl(wheel, m.brass, 0, 0, 0, 0.07, 0.014, 28)
    disc.rotation.x = pi / 2
    for i in range(10):
        K.box(wheel, m.ink2, sin(i * tau / 10) * 0.058, cos(i * tau / 10) * 0.058, 0.0076, 0.004, 0.012,
            0.001).rotation.z = -(i * tau) / 10
    K.rod(g, m.walnut, [0.17, 0.06, -0.045], [0.17, 0.53, -0.045], 0.012, 8).name = f"{text(name)}.wheelPost"
    K.rod(g, m.steel, [0.17, 0.53, -0.05], [0.17, 0.53, 0.0], 0.004, 6).name = f"{text(name)}.axle"

    cx = railEnd[0] + 0.03
    cz = railEnd[2]
    half = 0.06
    wall = 0.008
    for sx in [-1, 1]:
        K.boxOn(g, m.night, cx + sx * (half - wall / 2), 0.06, cz, wall, chuteTop - 0.06,
            2 * half).name = f"{text(name)}.chuteWall"
        K.boxOn(g, m.night, cx, 0.06, cz + sx * (half - wall / 2), 2 * half - 2 * wall, chuteTop - 0.06,
            wall).name = f"{text(name)}.chuteWall"
        K.rod(g, m.brass, [cx - half, chuteTop, cz + sx * half], [cx + half, chuteTop, cz + sx * half], 0.004,
            6).name = f"{text(name)}.bezel"
        K.rod(g, m.brass, [cx + sx * half, chuteTop, cz - half], [cx + sx * half, chuteTop, cz + half], 0.004,
            6).name = f"{text(name)}.bezel"
    K.boxOn(g, m.night, cx, 0.06, cz, 2 * half - 2 * wall, 0.004, 2 * half - 2 * wall).name = f"{text(name)}.chuteFloor"

    marbles = []
    for i in range(count):
        marble = K.dynamic(g, f"{text(name)}.marble.{i}", 0, 0, 0)
        K.egg(marble, m.ironGall if i % 2 else m.gold, 0, 0, 0, 0.011, 0.011, 0.011, 10).name = f"{text(name)}.ball"
        marbles.append(marble)
    returnPts = [[cx, 0.08, cz], [cx, 0.08, -0.14], [0.21, 0.24, -0.14], [0.21, 0.94, -0.14], [0.14, 1.055, -0.14],
        [0.0, 1.06, -0.14], [0.0, 1.053, -0.136]]
    K.pipe(g, m.brass, returnPts, 0.014, 8).name = f"{text(name)}.returnTube"
    returnCurve = K.T.CatmullRomCurve3([K.T.Vector3(x, y, z) for x, y, z in returnPts], False, "centripetal", 0.5)
    _retPt = K.T.Vector3()

    def setProgress(u, *_):
        for i in range(count):
            phase = u - div(i, count)
            f = phase - math.floor(phase)
            marble = marbles[i]
            marble.visible = True
            if f < 0.4:
                k = f / 0.4
                r = 0.13 * power(1 - k, 1.5) + 0.006
                a = -pi / 2 + 7.5 * pi * k * k
                marble.position.set(cos(a) * r, 0.868 + (r - 0.006) * 1.34 + 0.011, sin(a) * r)
            elif f < 0.46:
                k = glide(0.4, 0.46, f)
                marble.position.set(-0.006 * (1 - k), 0.879 - 0.024 * k, 0.01 * k)
            elif f < 0.72:
                k = (f - 0.46) / 0.26
                e = k * k * (0.4 + 0.6 * k)
                marble.position.set(railEnd[0] * e, 0.855 + (railEnd[1] + 0.012 - 0.855) * e,
                    0.01 + (railEnd[2] - 0.01) * e)
            elif f < 0.82:
                k = (f - 0.72) / 0.1
                dropH = railEnd[1] + 0.012 - 0.08
                marble.position.set(railEnd[0] + (cx - railEnd[0]) * glide(0, 0.6, k),
                    railEnd[1] + 0.012 - dropH * k * k, railEnd[2])
            else:
                returnCurve.getPoint(clamp((f - 0.82) / 0.18), _retPt)
                marble.position.copy(_retPt)
        fed = u * count - 0.6 * count
        whole = math.floor(fed)
        wheel.rotation.z = -(whole + glide(0, 0.22, fed - whole)) * tau / 10

    setProgress(0)
    tagProp(g, merge(Obj(id=name, key=True, instrument=True), bodySpec(g,
        INSTRUMENT_VARIANTS["instrument.marble_funnel"])))
    return expose(g, Obj(setProgress=setProgress), Obj(funnelMouth=K.anchor(g, f"{text(name)}.mouth", 0, 1.08, 0)),
        Obj(marbles=count, chuteTop=chuteTop))

def createRelayBoard(K=undefined, parent=undefined, opts=undefined, *_):
    """Electromagnetic relay breadboard with 12 latched armatures and pilot lamps."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "RelayBoard", opts)
    name, g, m = src.name, src.g, src.m
    lampOn = m.amber.clone()
    lampOff = m.amber.clone()
    lampOn.emissiveIntensity = 0.9
    lampOff.emissiveIntensity = 0.04

    K.roundedSlab(g, m.walnut, 0, 0, 0, 0.46, 0.025, 0.3, 0.01).name = f"{text(name)}.base"
    K.boxOn(g, m.slate, 0, 0.025, 0, 0.42, 0.006, 0.26).name = f"{text(name)}.board"

    relays = []
    for r in range(3):
        for c in range(4):
            x = -0.15 + c * 0.1
            z = -0.085 + r * 0.085
            K.cylOn(g, m.copper, x, 0.031, z, 0.012, 0.03, 14).name = f"{text(name)}.coil"
            K.cylOn(g, m.steel, x, 0.031, z, 0.004, 0.036, 8).name = f"{text(name)}.core"
            K.boxOn(g, m.steel, x + 0.024, 0.031, z, 0.004, 0.044, 0.014).name = f"{text(name)}.yoke"
            arm = K.dynamic(g, f"{text(name)}.armature.{len(relays)}", x + 0.024, 0.076, z)
            arm.userData.nxAnimated = True
            K.box(arm, m.steel, -0.017, 0, 0, 0.038, 0.003, 0.012).name = f"{text(name)}.armaturePlate"
            K.rod(g, m.brass, [x - 0.022, 0.031, z + 0.022], [x - 0.022, 0.07, z + 0.022], 0.002,
                6).name = f"{text(name)}.contact"
            lamp = K.egg(g, lampOff, x, 0.037, z + 0.034, 0.006, 0.006, 0.006, 8)
            lamp.name = f"{text(name)}.lamp"
            lamp.userData.nxNoBake = True
            lamp.userData.nxAnimated = True
            relays.append(Obj(arm=arm, lamp=lamp))
    for c in range(3):
        K.pipe(g, m.copper, [[-0.15 + c * 0.1, 0.034, -0.11], [-0.1 + c * 0.1, 0.05, -0.118], [-0.05 + c * 0.1, 0.034,
            -0.11]], 0.0016, 6).name = f"{text(name)}.wire"

    def setRelay(i, on, *_):
        relay = at(relays, i)
        if not relay:
            return
        relay.arm.rotation.z = 0 if on else 0.2
        relay.lamp.material = lampOn if on else lampOff

    def setPattern(bits, *_):
        for i in range(len(relays)):
            setRelay(i, bool(u32(i32(bits) >> (i & 31)) & 1))

    setPattern(0)
    tagProp(g, merge(Obj(id=name, key=True, instrument=True), bodySpec(g,
        INSTRUMENT_VARIANTS["instrument.relay_board"])))
    return expose(g, Obj(setRelay=setRelay, setPattern=setPattern), Obj(), Obj(relays=len(relays)))

def createTuningFork(K=undefined, parent=undefined, opts=undefined, *_):
    """Steel tuning fork mounted on an open wooden resonance box."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "TuningFork", opts)
    name, g, m = src.name, src.g, src.m
    K.boxOn(g, m.oak, 0, 0, 0, 0.18, 0.006, 0.07).name = f"{text(name)}.boxFloor"
    K.boxOn(g, m.oak, 0, 0.044, 0, 0.18, 0.006, 0.07).name = f"{text(name)}.boxLid"
    for sz in [-1, 1]:
        K.boxOn(g, m.oak, 0, 0.006, sz * 0.032, 0.18, 0.038, 0.006).name = f"{text(name)}.boxSide"
    K.cylOn(g, m.steel, 0, 0.05, 0, 0.004, 0.036, 10).name = f"{text(name)}.stem"
    K.boxOn(g, m.steel, 0, 0.086, 0, 0.031, 0.012, 0.007).name = f"{text(name)}.bridge"
    def fn(sx):
        tine = K.dynamic(g, f"{text(name)}{".tineL" if sx < 0 else ".tineR"}", sx * 0.012, 0.098, 0)
        K.boxOn(tine, m.steel, 0, 0, 0, 0.007, 0.13, 0.007).name = f"{text(name)}.tine"
        return tine
    tines = [fn(v) for v in [-1, 1]]

    def setVibration(phase, amp=undefined, *_):
        if amp is undefined:
            amp = 1
        a = 0.012 * amp * sin(phase)
        tines[0].rotation.z = a
        tines[1].rotation.z = -a

    tagProp(g, merge(Obj(id=name, key=bool(opts.key), instrument=True), bodySpec(g,
        INSTRUMENT_VARIANTS["instrument.tuning_fork"])))
    return expose(g, Obj(setVibration=setVibration), Obj(), Obj(tipY=0.228))

def genevaAngle(theta, n=4, centre=0.06):
    """Exact pin-in-slot driven angle of an external `n`-slot Geneva wheel for continuous driver angle `theta`."""
    r = centre * sin(div(pi, n))
    step = div(tau, n)
    half = pi / 2 - div(pi, n)
    turns = math.floor((theta + pi) / tau)
    phi = theta - turns * tau
    progress = undefined
    if phi <= -half:
        progress = 0
    elif phi >= half:
        progress = step
    else:
        progress = math.atan2(r * sin(phi), centre - r * cos(phi)) + step / 2
    return turns * step + progress

def createGenevaTapeMechanism(K=undefined, parent=undefined, opts=undefined, *_):
    """Geneva drive indexing a paper tape between supply and take-up reels."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "GenevaTape", opts)
    name, g, m = src.name, src.g, src.m
    n = 4
    a = 0.06
    crank = a * sin(pi / n)
    R = a * cos(pi / n)
    pinR = 0.004
    deck = 0.024

    K.roundedSlab(g, m.walnut, 0, 0, 0, 0.36, 0.02, 0.24, 0.01).name = f"{text(name)}.base"
    K.boxOn(g, m.brass, 0, 0.02, 0, 0.32, 0.004, 0.2).name = f"{text(name)}.plate"

    driver = K.dynamic(g, f"{text(name)}.driver", -0.03, deck, 0.045)
    K.cylOn(driver, m.brass, 0, 0, 0, 0.026, 0.006, 24).name = f"{text(name)}.driverDisc"
    K.boxOn(driver, m.brass, crank / 2, 0.006, 0, crank, 0.004, 0.012).name = f"{text(name)}.crank"
    K.cylOn(driver, m.steel, crank, 0.006, 0, pinR, 0.016, 10).name = f"{text(name)}.pin"
    K.cylOn(driver, m.steel, 0, 0.006, 0, 0.005, 0.02, 10).name = f"{text(name)}.driverArbor"

    wheel = K.dynamic(g, f"{text(name)}.geneva", -0.03 + a, deck, 0.045)
    outline = []
    step = tau / n
    w = pinR + 0.0008
    rIn = a - crank - pinR - 0.0012
    delta = math.asin(div(w, R))
    for j in range(n):
        lam = pi + step / 2 + j * step
        dx = cos(lam)
        dz = sin(lam)
        outline.append([cos(lam - step / 2) * R * 0.7, sin(lam - step / 2) * R * 0.7])
        outline.append([cos(lam - delta) * R, sin(lam - delta) * R])
        outline.append([dx * rIn + dz * w, dz * rIn - dx * w])
        outline.append([dx * rIn - dz * w, dz * rIn + dx * w])
        outline.append([cos(lam + delta) * R, sin(lam + delta) * R])
    K.extrudePlan(wheel, m.gold, outline, 0.008, 0.014).name = f"{text(name)}.genevaWheel"
    K.cylOn(wheel, m.steel, 0, 0, 0, 0.005, 0.03, 10).name = f"{text(name)}.genevaArbor"

    def fn(sx):
        reel = K.dynamic(g, f"{text(name)}{".reelSupply" if sx < 0 else ".reelTake"}", sx * 0.1, deck, -0.055)
        K.cylOn(reel, m.brass, 0, 0, 0, 0.04, 0.003, 24).name = f"{text(name)}.flange"
        K.cylOn(reel, m.paper, 0, 0.003, 0, 0.034 if sx < 0 else 0.022, 0.016, 24).name = f"{text(name)}.spool"
        K.cylOn(reel, m.brass, 0, 0.019, 0, 0.04, 0.003, 24).name = f"{text(name)}.flange"
        for i in range(3):
            K.cylOn(reel, m.ink2, cos(i * tau / 3) * 0.024, 0.022, sin(i * tau / 3) * 0.024, 0.005, 0.0008, 8)
        return reel
    reels = [fn(v) for v in [-1, 1]]
    K.boxOn(g, m.paper, 0, deck + 0.004, -0.019, 0.2, 0.014, 0.0012).name = f"{text(name)}.tape"
    K.boxOn(g, m.steel, 0, deck, -0.012, 0.03, 0.022, 0.012).name = f"{text(name)}.readHead"

    def setAngle(theta, *_):
        omega = genevaAngle(theta, n, a)
        driver.rotation.y = -theta
        wheel.rotation.y = omega
        reels[0].rotation.y = -omega * 1.5
        reels[1].rotation.y = -omega * 1.5

    setAngle(0)
    tagProp(g, merge(Obj(id=name, key=True, instrument=True), bodySpec(g,
        INSTRUMENT_VARIANTS["instrument.geneva_tape"])))
    return expose(g, Obj(setAngle=setAngle), Obj(driver=driver, wheel=wheel), Obj(slots=n))

def createPolygraphDrum(K=undefined, parent=undefined, opts=undefined, *_):
    """Three-stylus kymograph drum recorder."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "PolygraphDrum", opts)
    name, g, m = src.name, src.g, src.m
    K.roundedSlab(g, m.walnut, 0, 0, 0, 0.36, 0.03, 0.2, 0.01).name = f"{text(name)}.base"
    K.boxOn(g, m.brass, -0.11, 0.03, 0.02, 0.1, 0.07, 0.1).name = f"{text(name)}.clockwork"
    K.cylOn(g, m.steel, -0.11, 0.1, 0.02, 0.012, 0.012, 12).name = f"{text(name)}.windingKey"

    drum = K.dynamic(g, f"{text(name)}.drum", 0.07, 0.03, 0)
    K.cylOn(drum, m.brass, 0, 0, 0, 0.064, 0.008, 28).name = f"{text(name)}.flangeLower"
    K.cylOn(drum, m.ruledPaper, 0, 0.008, 0, 0.06, 0.16, 32).name = f"{text(name)}.chart"
    K.cylOn(drum, m.brass, 0, 0.168, 0, 0.064, 0.008, 28).name = f"{text(name)}.flangeUpper"
    K.cylOn(drum, m.steel, 0, 0.176, 0, 0.006, 0.03, 8).name = f"{text(name)}.spindle"
    K.cylOn(g, m.steel, -0.03, 0.03, -0.07, 0.006, 0.19, 8).name = f"{text(name)}.stylusPost"

    def fn(y, i):
        arm = K.dynamic(g, f"{text(name)}.stylus.{text(i)}", -0.03, y, -0.07)
        reach = math.hypot(0.1, 0.07) - 0.061
        arm.rotation.y = -math.atan2(0.07, 0.1)
        K.rod(arm, m.ironGall if i == 1 else m.steel, [0, 0, 0], [reach, 0, 0], 0.0022,
            6).name = f"{text(name)}.stylusArm"
        K.egg(arm, m.ink2, reach, 0, 0, 0.003, 0.003, 0.003, 6).name = f"{text(name)}.stylusTip"
        return Obj(arm=arm, rest=-math.atan2(0.07, 0.1))
    styli = map_with([0.07, 0.115, 0.16], fn)

    def setTime(t, *_):
        drum.rotation.y = -0.35 * t
        for i, st in enumerate(styli):
            signal = 0.6 * sin(tau * (0.31 + 0.07 * i) * t + i * 1.9) + 0.4 * sin(tau * (0.83 + 0.11 * i) * t + i * 0.7)
            st.arm.rotation.z = 0.05 * signal
            st.arm.rotation.y = st.rest

    setTime(0)
    tagProp(g, merge(Obj(id=name, key=True, instrument=True), bodySpec(g,
        INSTRUMENT_VARIANTS["instrument.polygraph_drum"])))
    return expose(g, Obj(setTime=setTime), Obj(drum=drum), Obj())

def createRecursiveBinHopper(K=undefined, parent=undefined, opts=undefined, *_):
    """Three stacked hoppers feeding one another with a glass return lift tube."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "RecursiveBinHopper", opts)
    name, g, m = src.name, src.g, src.m
    count = 8
    tiers = [[1.28, 0.17], [0.94, 0.14], [0.6, 0.11]]

    K.roundedSlab(g, m.walnut, 0, 0, 0, 0.6, 0.06, 0.44, 0.012).name = f"{text(name)}.base"
    for sx in [-1, 1]:
        K.boxOn(g, m.walnut, sx * 0.24, 0.06, -0.16, 0.04, 1.42, 0.04).name = f"{text(name)}.post"
    K.box(g, m.walnut, 0, 1.46, -0.16, 0.52, 0.04, 0.04).name = f"{text(name)}.lintel"
    for y, r in tiers:
        K.lathe(g, m.brass, [[0.02, y - 0.2], [0.026, y - 0.2], [r, y], [r, y + 0.012], [r - 0.007, y + 0.012], [0.02,
            y - 0.19], [0.02, y - 0.2]], 0, 0, 0, 28).name = f"{text(name)}.hopper"
        K.rod(g, m.brass, [0, y - 0.06, -0.145], [0, y - 0.06, -(r * 0.55)], 0.006, 8).name = f"{text(name)}.stay"
    K.lathe(g, m.bronzeDark, [[0, 0.06], [0.13, 0.06], [0.15, 0.2], [0.142, 0.2], [0.124, 0.07], [0, 0.07]], 0, 0, 0,
        24).name = f"{text(name)}.bin"
    K.pipe(g, m.clearGlass, [[0.14, 0.1, 0.06], [0.22, 0.16, 0.08], [0.25, 0.7, 0.08], [0.25, 1.3, 0.08], [0.2, 1.42,
        0.05], [0.06, 1.4, 0.02]], 0.016, 10).name = f"{text(name)}.liftTube"

    marbles = []
    for i in range(count):
        marble = K.dynamic(g, f"{text(name)}.marble.{i}", 0, 0, 0)
        K.egg(marble, m.ironGall if i % 3 == 0 else m.gold, 0, 0, 0, 0.011, 0.011, 0.011,
            10).name = f"{text(name)}.ball"
        marbles.append(marble)
    lift = [[0.14, 0.1, 0.06], [0.22, 0.16, 0.08], [0.25, 0.7, 0.08], [0.25, 1.3, 0.08], [0.2, 1.42, 0.05], [0.06, 1.4,
        0.02], [0.03, 1.3, 0.0]]
    liftCurve = K.T.CatmullRomCurve3([K.T.Vector3(x, y, z) for x, y, z in lift], False, "centripetal", 0.5)
    _hopPt = K.T.Vector3()

    def setProgress(u, *_):
        for i in range(count):
            phase = u - div(i, count)
            f = phase - math.floor(phase)
            marble = marbles[i]
            if f < 0.6:
                k = f / 0.6 * 3
                tier = min(2, math.floor(k))
                t = k - tier
                y, r = take(tiers[tier], 2)
                entryEnd = 0.16
                ang0 = i * 0.9 + tier
                rad0 = r - 0.02
                entryY = y - 0.19 + (rad0 - 0.004) * div(0.2, r - 0.02) + 0.014
                if t < entryEnd:
                    e = glide(0, entryEnd, t)
                    fromX = lift[len(lift) - 1][0] if tier == 0 else 0
                    fromY = lift[len(lift) - 1][1] if tier == 0 else at(tiers, tier - 1)[0] - 0.19
                    fromZ = lift[len(lift) - 1][2] if tier == 0 else 0
                    marble.position.set(fromX + (cos(ang0) * rad0 - fromX) * e, fromY + (entryY - fromY) * e,
                        fromZ + (sin(ang0) * rad0 - fromZ) * e)
                else:
                    s = div(t - entryEnd, 1 - entryEnd)
                    rad = rad0 * power(1 - s, 1.4)
                    ang = 5 * pi * s * s + ang0
                    spiralY = y - 0.19 + max(0, rad - 0.004) * div(0.2, r - 0.02) + 0.014 * (1 - s * s)
                    marble.position.set(cos(ang) * rad, spiralY, sin(ang) * rad)
            elif f < 0.68:
                t = (f - 0.6) / 0.08
                e = glide(0, 1, t)
                startY = tiers[2][0] - 0.19
                marble.position.set(lift[0][0] * e, startY + (lift[0][1] - startY) * (t * t), lift[0][2] * e)
            else:
                liftCurve.getPoint(clamp((f - 0.68) / 0.32), _hopPt)
                marble.position.copy(_hopPt)

    setProgress(0)
    tagProp(g, merge(Obj(id=name, key=True, instrument=True), bodySpec(g,
        INSTRUMENT_VARIANTS["instrument.bin_hopper"])))
    return expose(g, Obj(setProgress=setProgress), Obj(), Obj(marbles=count, tiers=len(tiers)))

def createChevalOpticalMirror(K, parent, opts=undefined, *_):
    """Standing cheval glass mirror with planar reflection metadata (`userData.nxMirror`). `age` from 0 to 1 greys the silver;
    `beyond` is the colour, or low and high colour, of what lies past the end of the scene.
    """
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "ChevalMirror", opts)
    name, g, m = src.name, src.g, src.m
    width, height, pivotY, age, beyond = fields(opts, width=0.56, height=1.36, pivotY=0.98, age=0, beyond=None)

    for sx in [-1, 1]:
        K.boxOn(g, m.walnut, sx * (width / 2 + 0.05), 0, 0, 0.06, 0.05, 0.5).name = f"{text(name)}.foot"
        K.lathe(g, m.walnut, [[0, 0.05], [0.03, 0.05], [0.034, 0.08], [0.022, 0.14], [0.026, 0.6], [0.02, 1.0], [0.026,
            1.5], [0.03, 1.54], [0.016, 1.58], [0, 1.6]], sx * (width / 2 + 0.05), 0, 0, 14).name = f"{text(name)}.post"
        knob = K.cyl(g, m.brass, sx * (width / 2 + 0.05), pivotY, 0, 0.016, 0.07, 12)
        knob.rotation.z = pi / 2
        knob.name = f"{text(name)}.pivotKnob"
    K.box(g, m.walnut, 0, 0.2, 0, width + 0.1, 0.03, 0.03).name = f"{text(name)}.stretcher"

    tilt = K.dynamic(g, f"{text(name)}.tilt", 0, pivotY, 0)
    fy = height / 2
    fx = width / 2
    bar = 0.04
    for sy in [-1, 1]:
        K.box(tilt, m.walnut, 0, sy * (fy - bar / 2), 0, width, bar, 0.036).name = f"{text(name)}.frameRail"
    for sx in [-1, 1]:
        K.box(tilt, m.walnut, sx * (fx - bar / 2), 0, 0, bar, height - 2 * bar, 0.036).name = f"{text(name)}.frameStile"
    K.box(tilt, m.oak, 0, 0, -0.012, width - 2 * bar, height - 2 * bar, 0.008).name = f"{text(name)}.backboard"
    face = K.box(tilt, m.mirror, 0, 0, 0.004, width - 2 * bar, height - 2 * bar, 0.004)
    face.name = f"{text(name)}.glass"
    face.userData.nxMirror = Obj(normal=[0, 0, 1], offset=0.002, age=age, beyond=beyond)
    face.userData.nxNoBake = True

    def setTilt(a, *_):
        tilt.rotation.x = clamp(a, -0.35, 0.35)

    setTilt(default(opts.tilt, -0.06))
    tagProp(g, merge(Obj(id=name, key=True), bodySpec(g, INSTRUMENT_VARIANTS["instrument.cheval_mirror"])))
    return expose(g, Obj(setTilt=setTilt), Obj(face=face, tilt=tilt), Obj(width=width, height=height))

def createChessTableSet(K=undefined, parent=undefined, opts=undefined, *_):
    """Pedestal chess table with a brass two-link articulated arm (`setArmTarget`, `reachSquare`)."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "ChessTable", opts)
    name, g, m = src.name, src.g, src.m
    topY = 0.74
    sq = 0.05
    boardY = topY + 0.012
    L1 = 0.22
    L2 = 0.22

    K.lathe(g, m.walnut, [[0, 0], [0.2, 0], [0.2, 0.03], [0.08, 0.07], [0.045, 0.14], [0.04, 0.6], [0.09, 0.68], [0.09,
        0.7], [0, 0.7]], 0, 0, 0, 24).name = f"{text(name)}.pedestal"
    K.roundedSlab(g, m.walnut, 0, 0.7, 0, 0.62, 0.04, 0.62, 0.02).name = f"{text(name)}.top"
    K.boxOn(g, m.oak, 0, topY, 0, 0.42, 0.012, 0.42).name = f"{text(name)}.board"

    for f in range(8):
        for r in range(8):
            if (f + r) % 2:
                continue
            K.boxOn(g, m.recess, (f - 3.5) * sq, boardY, (r - 3.5) * sq, sq, 0.0012, sq).name = f"{text(name)}.square"
    def piece(mat, f=undefined, r=undefined, h=undefined, *_):
        return K.lathe(g, mat, [[0, 0], [0.014, 0], [0.015, 0.006], [0.007, 0.014], [0.006, h - 0.016], [0.011,
            h - 0.008], [0.006, h], [0, h]], (f - 3.5) * sq, boardY + 0.0012, (r - 3.5) * sq, 12)
    for f, r, h, dark in [[4, 0, 0.07, 0], [3, 1, 0.045, 0], [5, 2, 0.05, 0], [2, 3, 0.045, 0], [4, 7, 0.07, 1], [4, 5,
            0.045, 1], [6, 5, 0.05, 1], [1, 6, 0.045, 1]]:
        piece(m.ink2 if dark else m.ash, f, r, h).name = f"{text(name)}.piece"

    shoulder = [-0.265, topY + 0.2, -0.265]
    K.cylOn(g, m.brass, shoulder[0], topY, shoulder[2], 0.014, 0.2, 12).name = f"{text(name)}.armPost"
    yaw = K.dynamic(g, f"{text(name)}.armYaw", *shoulder)
    K.egg(yaw, m.gold, 0, 0, 0, 0.02, 0.02, 0.02, 10).name = f"{text(name)}.shoulderJoint"
    upper = K.dynamic(yaw, f"{text(name)}.upper", 0, 0, 0)
    K.box(upper, m.brass, 0, 0, L1 / 2, 0.016, 0.016, L1).name = f"{text(name)}.upperLink"
    elbow = K.dynamic(upper, f"{text(name)}.elbow", 0, 0, L1)
    K.egg(elbow, m.gold, 0, 0, 0, 0.015, 0.015, 0.015, 10).name = f"{text(name)}.elbowJoint"
    K.box(elbow, m.brass, 0, 0, L2 / 2, 0.013, 0.013, L2).name = f"{text(name)}.foreLink"
    wrist = K.anchor(elbow, f"{text(name)}.wrist", 0, 0, L2)
    for sx in [-1, 1]:
        K.box(wrist, m.steel, sx * 0.008, 0, 0.012, 0.003, 0.012, 0.028).name = f"{text(name)}.jaw"

    def setArmTarget(x, y, z, *_):
        dx = x - shoulder[0]
        dy = y - shoulder[1]
        dz = z - shoulder[2]
        flat = math.hypot(dx, dz)
        reach = clamp(math.hypot(flat, dy), 0.06, L1 + L2 - 0.004)
        lift = math.atan2(dy, flat) + math.acos(clamp(div(L1 * L1 + reach * reach - L2 * L2, 2 * L1 * reach), -1, 1))
        bend = math.acos(clamp((L1 * L1 + L2 * L2 - reach * reach) / (2 * L1 * L2), -1, 1))
        yaw.rotation.y = math.atan2(dx, dz)
        upper.rotation.x = -lift
        elbow.rotation.x = pi - bend

    def reachSquare(file, rank, lift=undefined, *_):
        if lift is undefined:
            lift = 0.1
        setArmTarget((file - 3.5) * sq, boardY + 0.03 + lift, (rank - 3.5) * sq)

    reachSquare(3, 3, 0.14)
    tagProp(g, merge(Obj(id=name, key=True, instrument=True), bodySpec(g, INSTRUMENT_VARIANTS["table.chess_table"])))
    return expose(g, Obj(setArmTarget=setArmTarget, reachSquare=reachSquare), Obj(wrist=wrist), Obj(topY=topY,
        square=sq, boardY=boardY))

def createToleranceGimbal(K=undefined, parent=undefined, opts=undefined, *_):
    """Three nested gimbal rings on a brass fork enclosing a gold core."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "ToleranceGimbal", opts)
    name, g, m = src.name, src.g, src.m
    cy = 0.19

    K.lathe(g, m.walnut, [[0, 0], [0.09, 0], [0.09, 0.012], [0.06, 0.03], [0, 0.03]], 0, 0, 0,
        24).name = f"{text(name)}.base"
    K.pipe(g, m.brass, [[-0.116, cy, 0], [-0.116, 0.09, 0], [-0.07, 0.04, 0], [0, 0.03, 0], [0.07, 0.04, 0], [0.116,
        0.09, 0], [0.116, cy, 0]], 0.006, 8, False, 36).name = f"{text(name)}.fork"

    outer = K.dynamic(g, f"{text(name)}.outer", 0, cy, 0)
    hoop(K, outer, m.brass, 0, 0, 0, 0.1, 0.005).name = f"{text(name)}.ringOuter"
    for sx in [-1, 1]:
        K.rod(outer, m.steel, [sx * 0.1, 0, 0], [sx * 0.118, 0, 0], 0.003, 6).name = f"{text(name)}.trunnion"
    middle = K.dynamic(outer, f"{text(name)}.middle", 0, 0, 0)
    hoop(K, middle, m.ironGall, 0, 0, 0, 0.082, 0.0045).name = f"{text(name)}.ringMiddle"
    for sy in [-1, 1]:
        K.rod(middle, m.steel, [0, sy * 0.082, 0], [0, sy * 0.097, 0], 0.0025, 6).name = f"{text(name)}.pivot"
    inner = K.dynamic(middle, f"{text(name)}.inner", 0, 0, 0)
    hoop(K, inner, m.brass, 0, 0, 0, 0.064, 0.004).name = f"{text(name)}.ringInner"
    for sx in [-1, 1]:
        K.rod(inner, m.steel, [sx * 0.064, 0, 0], [sx * 0.079, 0, 0], 0.0022, 6).name = f"{text(name)}.pivot"
    K.egg(inner, m.gold, 0, 0, 0, 0.03, 0.03, 0.03, 16).name = f"{text(name)}.core"
    K.rod(inner, m.steel, [-0.064, 0, 0], [0.064, 0, 0], 0.0018, 6).name = f"{text(name)}.axle"

    def setAngles(a, b, c, *_):
        outer.rotation.x = a
        middle.rotation.y = b
        inner.rotation.x = c

    def setTime(t, *_):
        setAngles(0.5 * sin(0.31 * t) + 0.35, 0.7 * sin(0.23 * t + 1.1) + 0.6, 0.9 * sin(0.41 * t + 2.3))

    setTime(0)
    tagProp(g, merge(Obj(id=name, key=True, instrument=True), bodySpec(g,
        INSTRUMENT_VARIANTS["instrument.tolerance_gimbal"])))
    return expose(g, Obj(setAngles=setAngles, setTime=setTime), Obj(core=inner), Obj(centreY=cy))

def createCeilingOculus(K=undefined, parent=undefined, opts=undefined, *_):
    """Pendant bronze ceiling oculus hung on three brass rods from a ceiling rose."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "CeilingOculus", opts)
    name, g, m = src.name, src.g, src.m
    radius, drop = fields(opts, radius=0.46, drop=0.42)

    K.lathe(g, m.bronzeDark, [[0, 0], [0.12, 0], [0.11, -0.03], [0.04, -0.045], [0, -0.045]], 0, 0, 0,
        24).name = f"{text(name)}.rose"
    K.lathe(g, m.bronzeDark, [[radius - 0.04, -drop + 0.08], [radius + 0.04, -drop + 0.08], [radius + 0.04,
        -drop + 0.02], [radius, -drop], [radius - 0.04, -drop + 0.02], [radius - 0.04, -drop + 0.08]], 0, 0, 0,
        40).name = f"{text(name)}.ring"
    K.cyl(g, m.nightGlass, 0, -drop + 0.06, 0, radius - 0.04, 0.006, 40).name = f"{text(name)}.glass"

    for i in range(3):
        a = i * tau / 3 + 0.4
        K.rod(g, m.brass, [cos(a) * 0.09, -0.03, sin(a) * 0.09], [cos(a) * radius, -drop + 0.08, sin(a) * radius],
            0.005, 6).name = f"{text(name)}.rod"
    for i in range(3):
        a = i * pi / 3
        K.rod(g, m.brass, [cos(a) * (radius - 0.04), -drop + 0.05, sin(a) * (radius - 0.04)],
            [-cos(a) * (radius - 0.04), -drop + 0.05, -sin(a) * (radius - 0.04)], 0.005,
            6).name = f"{text(name)}.mullion"

    light = K.anchor(g, f"{text(name)}.light", 0, -drop + 0.02, 0)
    tagProp(g, merge(Obj(id=name, mounted=True), bodySpec(g, INSTRUMENT_VARIANTS["decor.ceiling_oculus"])))
    return expose(g, Obj(), Obj(light=light), Obj(light=Obj(color="#B9CADB", intensity=9, distance=7, angle=0.5,
        penumbra=0.7, kind="spot"), radius=radius, drop=drop))

def createPianoKeyFacade(K=undefined, parent=undefined, opts=undefined, *_):
    """Upright piano key facade with three octaves of pivoting keys (`pressKey`, `reset`)."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "PianoKeyFacade", opts)
    name, g, m = src.name, src.g, src.m
    white = 21
    pitch = 0.0235
    keyY = 0.7
    span = white * pitch

    for sx in [-1, 1]:
        K.boxOn(g, m.walnut, sx * (span / 2 + 0.04), 0, 0.02, 0.04, 0.82, 0.38).name = f"{text(name)}.cheek"
    K.boxOn(g, m.walnut, 0, 0.66, 0.02, span + 0.04, 0.04, 0.36).name = f"{text(name)}.keybed"
    K.boxOn(g, m.walnut, 0, 0, -0.15, span + 0.04, 0.98, 0.03).name = f"{text(name)}.back"
    K.boxOn(g, m.oak, 0, 0.74, -0.105, span + 0.04, 0.16, 0.05).name = f"{text(name)}.fallboard"
    K.boxOn(g, m.gold, 0, 0.83, -0.079, 0.12, 0.012, 0.002).name = f"{text(name)}.maker"
    for sx in [-1, 1]:
        K.boxOn(g, m.walnut, sx * (span / 2 - 0.02), 0, 0.14, 0.05, 0.66, 0.05).name = f"{text(name)}.leg"

    keys = []
    for i in range(white):
        key = K.dynamic(g, f"{text(name)}.white.{i}", -span / 2 + (i + 0.5) * pitch, keyY, -0.08)
        K.boxOn(key, m.ink, 0, 0, 0.07, pitch - 0.0012, 0.018, 0.14).name = f"{text(name)}.whiteKey"
        keys.append(Obj(key=key, travel=0.062))
    for i in range(white - 1):
        if i % 7 in (2, 6,):
            continue
        key = K.dynamic(g, f"{text(name)}.black.{i}", -span / 2 + (i + 1) * pitch, keyY + 0.018, -0.08)
        K.boxOn(key, m.ink2, 0, 0, 0.045, 0.012, 0.012, 0.09).name = f"{text(name)}.blackKey"
        keys.append(Obj(key=key, travel=0.05))

    def pressKey(i, u, *_):
        if at(keys, i):
            keys[i].key.rotation.x = keys[i].travel * clamp(u)

    def reset(*_):
        for k in keys:
            k.key.rotation.x = 0

    tagProp(g, merge(Obj(id=name, key=True, instrument=True), bodySpec(g,
        INSTRUMENT_VARIANTS["instrument.piano_keys"])))
    return expose(g, Obj(pressKey=pressKey, reset=reset), Obj(middleKey=keys[10].key), Obj(keys=len(keys),
        whiteKeys=white, keyTopY=keyY + 0.018, playerSpot=[0, 0, 0.62]))

def createHandCrankAutomaton(K=undefined, parent=undefined, opts=undefined, *_):
    """Hand-cranked balance automaton in brass, walnut, and slate accent: turning the crank
    spins a spoked flywheel and drives a linkage rocking the twin-pin balance beam.
    """
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "HandCrankAutomaton", opts)
    name, g, m = src.name, src.g, src.m
    beamY = 0.42
    crankC = [0.17, 0.16, 0.09]
    crankR = 0.045

    K.roundedSlab(g, m.walnut, 0, 0, 0, 0.56, 0.04, 0.28, 0.014).name = f"{text(name)}.base"
    K.roundedSlab(g, m.brass, 0, 0.04, 0, 0.5, 0.004, 0.22, 0.01).name = f"{text(name)}.deck"
    K.lathe(g, m.brass, [[0, 0.044], [0.04, 0.044], [0.036, 0.06], [0.016, 0.09], [0.013, beamY - 0.03], [0.022,
        beamY - 0.012], [0.012, beamY], [0, beamY]], 0, 0, 0, 20).name = f"{text(name)}.column"

    beam = K.dynamic(g, f"{text(name)}.beam", 0, beamY, 0)
    K.box(beam, m.brass, 0, 0, 0, 0.46, 0.012, 0.016).name = f"{text(name)}.bar"
    K.egg(beam, m.gold, 0, 0.006, 0, 0.014, 0.014, 0.014, 12).name = f"{text(name)}.knife"

    def pin(mat, collar, x):
        p = K.dynamic(beam, f"{text(name)}.pinSeat", x, 0.006, 0)
        K.lathe(p, mat, [[0, 0], [0.026, 0], [0.028, 0.008], [0.016, 0.03], [0.02, 0.085], [0.013, 0.11], [0.017, 0.13],
            [0, 0.142]], 0, 0, 0, 18).name = f"{text(name)}.pin"
        if collar:
            K.ring(p, m.ironGall, 0, 0.098, 0, 0.0165, 0.0045, 20).name = f"{text(name)}.collar"
        return p
    pins = [pin(m.ash, True, -0.19), pin(m.ash, False, 0.19)]

    flywheel = K.dynamic(g, f"{text(name)}.flywheel", -0.15, 0.17, 0.085)
    hoop(K, flywheel, m.brass, 0, 0, 0, 0.085, 0.01, 36).name = f"{text(name)}.rim"
    for i in range(6):
        K.rod(flywheel, m.brass, [0, 0, 0], [cos(i * pi / 3) * 0.08, sin(i * pi / 3) * 0.08, 0], 0.004,
            6).name = f"{text(name)}.spoke"
    hub = K.cyl(flywheel, m.gold, 0, 0, 0, 0.016, 0.03, 12)
    hub.rotation.x = pi / 2

    for x in [-0.15, crankC[0]]:
        K.boxOn(g, m.walnut, x, 0.044, 0.05, 0.03, 0.14, 0.02).name = f"{text(name)}.bearing"
    K.rod(g, m.steel, [-0.15, 0.17, 0.04], [-0.15, 0.17, 0.1], 0.005, 8).name = f"{text(name)}.flyAxle"
    K.rod(g, m.steel, [crankC[0], crankC[1], 0.04], [crankC[0], crankC[1], 0.1], 0.005,
        8).name = f"{text(name)}.crankAxle"

    crank = K.dynamic(g, f"{text(name)}.crank", *crankC)
    K.box(crank, m.brass, crankR / 2, 0, 0, crankR + 0.016, 0.014, 0.008).name = f"{text(name)}.crankArm"
    knob = K.cyl(crank, m.walnut, crankR, 0, 0.03, 0.01, 0.05, 12)
    knob.rotation.x = pi / 2
    knob.name = f"{text(name)}.crankKnob"
    grip = gripAnchor(K, crank, f"{text(name)}.crankGrip", crankR, 0, 0.034, "handle_grip")

    link = K.dynamic(g, f"{text(name)}.link", 0, 0, 0)
    linkBar = K.cyl(link, m.steel, 0, 0, 0, 0.003, 1, 6)
    linkBar.name = f"{text(name)}.linkBar"
    from_ = K.T.Vector3()
    to = K.T.Vector3()

    def setCrank(theta, *_):
        rock = 0.1 * sin(theta)
        crank.rotation.z = theta
        flywheel.rotation.z = -3 * theta
        beam.rotation.z = rock
        for p in pins:
            p.rotation.z = -rock
        from_.set(crankC[0] + crankR * 0.5 * cos(theta), crankC[1] + crankR * 0.5 * sin(theta), crankC[2] - 0.012)
        to.set(0.12 * cos(rock), beamY + 0.12 * sin(rock), 0.012)
        K.span(linkBar, from_, to)

    setCrank(default(opts.crank, 0.6))
    tagProp(g, merge(Obj(id=name, key=True, instrument=True), bodySpec(g,
        INSTRUMENT_VARIANTS["instrument.hand_crank_automaton"])))
    tagAnchors(g, Obj(handle=Obj(node=grip, y=[1, 0, 0], z=[0, 0, 1], kind="crank", motion="crank", arm=crankR,
        min=None, max=None, radius=0.01, length=0.05, handPose="handle_grip")))
    return expose(g, Obj(setCrank=setCrank), Obj(grip=grip, beam=beam, crank=crank), Obj(crankRadius=crankR))

INSTRUMENT_CATALOG = freeze_data(Obj(createBrassScales=createBrassScales,
    createMarbleFunnelCounter=createMarbleFunnelCounter, createRelayBoard=createRelayBoard,
    createTuningFork=createTuningFork, createGenevaTapeMechanism=createGenevaTapeMechanism,
    createPolygraphDrum=createPolygraphDrum, createRecursiveBinHopper=createRecursiveBinHopper,
    createChevalOpticalMirror=createChevalOpticalMirror, createChessTableSet=createChessTableSet,
    createToleranceGimbal=createToleranceGimbal, createCeilingOculus=createCeilingOculus,
    createPianoKeyFacade=createPianoKeyFacade, createHandCrankAutomaton=createHandCrankAutomaton))

# Variant rows of the instrument factories. Mechanisms keep their drawn solid parts.
INSTRUMENT_VARIANTS = defineVariants([designRow(Obj(id="instrument.brass_scales", family="instrument",
    label="Equal-arm brass balance", factory="createBrassScales", eraStart=1750, eraEnd=1950, culture=["european"],
    style="laboratory", size=[0.52, 0.14, 0.46], kg=3.9, materials=["walnut", "brass"])),
    designRow(Obj(id="instrument.marble_funnel", family="instrument", label="Marble funnel counter",
    factory="createMarbleFunnelCounter", eraStart=1900, eraEnd=None, culture=["european"], style="demonstration",
    size=[0.56, 0.4, 1.08], kg=19, materials=["walnut", "brass", "steel", "pine"],
    body=Obj(mesh=Obj(funnel=Obj(fill=0.4), returnTube=Obj(fill=0.18), chuteWall=Obj(material="pine"),
    chuteFloor=Obj(material="pine"), ball=Obj(material="sodaGlass")), material=Obj(ink2=Obj(mode="skip"))))),
    designRow(Obj(id="instrument.relay_board", family="instrument", label="Relay breadboard",
    factory="createRelayBoard", eraStart=1930, eraEnd=1970, culture=["american", "european"], style="laboratory",
    size=[0.46, 0.3, 0.078], kg=5, materials=["walnut", "bakelite", "copper", "steel", "brass", "sodaGlass"],
    body=Obj(mesh=Obj(board=Obj(material="bakelite"), lamp=Obj(material="sodaGlass"))))),
    designRow(Obj(id="instrument.tuning_fork", family="instrument", label="Tuning fork on a resonance box",
    factory="createTuningFork", eraStart=1830, eraEnd=None, culture=["european"], style="acoustic", size=[0.18, 0.07,
    0.228], kg=0.3, materials=["steel", "oak"])), designRow(Obj(id="instrument.geneva_tape", family="instrument",
    label="Geneva-drive tape mechanism", factory="createGenevaTapeMechanism", eraStart=1880, eraEnd=1970,
    culture=["european"], style="telegraph", size=[0.36, 0.24, 0.054], kg=4.4, materials=["walnut", "brass", "steel",
    "paper"], body=Obj(material=Obj(ink2=Obj(mode="skip"))))), designRow(Obj(id="instrument.polygraph_drum",
    family="instrument", label="Kymograph drum recorder", factory="createPolygraphDrum", eraStart=1847, eraEnd=1960,
    culture=["german", "european"], style="physiology", size=[0.36, 0.2, 0.236], kg=5.6, materials=["walnut", "brass",
    "steel", "paper"], body=Obj(mesh=Obj(clockwork=Obj(fill=0.35), chart=Obj(fill=0.15), stylusTip=Obj(mode="skip"),
    stylusArm=Obj(material="steel"))))), designRow(Obj(id="instrument.bin_hopper", family="instrument",
    label="Recursive bin hopper", factory="createRecursiveBinHopper", eraStart=1900, eraEnd=None, culture=["european"],
    style="demonstration", size=[0.6, 0.44, 1.48], kg=37, materials=["walnut", "brass", "bronze", "sodaGlass"],
    body=Obj(mesh=Obj(hopper=Obj(fill=0.4), bin=Obj(fill=0.6), ball=Obj(material="sodaGlass"))))),
    designRow(Obj(id="instrument.cheval_mirror", family="instrument", label="Standing cheval mirror",
    factory="createChevalOpticalMirror", eraStart=1790, eraEnd=None, culture=["french", "british"], style="cheval",
    size=[0.73, 0.5, 1.66], range=Obj(w=[0.5, 1.2], d=[0.35, 0.8], h=[1.2, 2.2]), kg=19, materials=["walnut", "oak",
    "sodaGlass", "brass"])), designRow(Obj(id="table.chess_table", family="table",
    label="Pedestal chess table with an articulated arm", factory="createChessTableSet", anchors=[], eraStart=1770,
    eraEnd=None, culture=["european"], style="pedestal", size=[0.62, 0.62, 1.085], kg=20.7, materials=["walnut", "oak",
    "brass", "steel", "beech"], body=Obj(mesh=Obj(square=Obj(material="beech"), piece=Obj(material="beech"))))),
    designRow(Obj(id="instrument.tolerance_gimbal", family="instrument", label="Three-ring gimbal",
    factory="createToleranceGimbal", eraStart=1550, eraEnd=None, culture=["european"], style="navigation", size=[0.253,
    0.18, 0.289], kg=3.7, materials=["walnut", "brass", "steel"],
    body=Obj(mesh=Obj(ringMiddle=Obj(material="steel"))))), designRow(Obj(id="decor.ceiling_oculus", family="decor",
    label="Hanging bronze oculus", factory="createCeilingOculus", eraStart=1920, eraEnd=None, culture=["european"],
    style="modernist", size=[1, 1, 0.42], kg=30, materials=["bronze", "sodaGlass", "brass"],
    body=Obj(mesh=Obj(ring=Obj(fill=0.12), rose=Obj(fill=0.25))))), designRow(Obj(id="instrument.piano_keys",
    family="instrument", label="Three-octave piano key facade", factory="createPianoKeyFacade", eraStart=1830,
    eraEnd=None, culture=["european"], style="upright", size=[0.613, 0.38, 0.98], kg=35.5, materials=["walnut", "oak",
    "spruce", "ebony", "brass"], body=Obj(mesh=Obj(whiteKey=Obj(material="spruce"), blackKey=Obj(material="ebony"))))),
    designRow(Obj(id="instrument.hand_crank_automaton", family="instrument", label="Hand-cranked balance automaton",
    factory="createHandCrankAutomaton", anchors=["handle"], eraStart=1770, eraEnd=None, culture=["european"],
    style="automaton", size=[0.56, 0.285, 0.579], kg=16, materials=["walnut", "brass", "steel"],
    body=Obj(mesh=Obj(collar=Obj(material="steel"), pin=Obj(material="steel")))))])

__all__ = ["createBrassScales", "createMarbleFunnelCounter", "createRelayBoard", "createTuningFork", "genevaAngle",
    "createGenevaTapeMechanism", "createPolygraphDrum", "createRecursiveBinHopper", "createChevalOpticalMirror",
    "createChessTableSet", "createToleranceGimbal", "createCeilingOculus", "createPianoKeyFacade",
    "createHandCrankAutomaton", "INSTRUMENT_CATALOG", "INSTRUMENT_VARIANTS"]
