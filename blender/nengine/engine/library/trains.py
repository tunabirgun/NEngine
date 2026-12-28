# SPDX-License-Identifier: MIT
# Translated from src/library/trains.js. Do not edit.
"""NEngine Multi-Era Train Models & Consist Composer

Watertight 2-manifold (`auditManifolds`), physically plausible
(`auditPhysicalPlausibility({ requireVariant: true })`), zero-loose-parts (`auditLooseParts`),
deterministically textured railway rolling stock spanning 1845 to modern high-speed electric:
  1. createSteamLocomotive     (4-6-0 classic steam engine with exact fixed-length Walschaerts
                                valve gear, inside-frame leading bogie clearing cylinders,
                                smooth 44-seg domes/tyres & soft world-space track-following smoke)
  2. createCoalTender          (riveted water tank & heaped coal bunker on twin archbar bogies)
  3. createElectricTrain       (modern aerodynamic Electric EMU with 24x10 smooth conformal nose,
                                windscreen, stripe & lamps, roof HVAC clear of pantograph, flush plug doors)
  4. createHeritageElectricLoco (mid-century box-cab/crocodile electric loco with rivets, deep
                                cooling louvres, framed windows, roof resistors & dual diamond pantographs)
  5. createPassengerCoach      (vintage_clerestory with closed ends & recessed glowing panes;
                                modern_intercity coach; closed end-door walls & headers)
  6. createFreightWagon        (timber boxcar & steel ribbed loaded gondola)
  7. createTrainConsist        (consist composer with flexible accordion gangway bellows,
                                compressible spring buffers, fixed-length drawbars & A4 tramway guard)

Units: 1:1 metres, Y-up, right-handed, forward +Z, y = 0 is the exact wheel-tread railhead datum.
"""
import math
from ..js import (Obj, RangeError, Uint8Array, assign, at, call, default, div, fields, fixed, fold, freeze_data, get,
    irange, iround, is_finite, is_object, length, merge, nil, omit, power, rem, set_item, sign, take, text, truthy,
    undefined, whole)
from ..core import three as T
from ..core.math import (clamp, lerp, hash2, smoothNoise2, pi, tau)
from ..validation.spatial_tags import tagFurniture
from ..core.emitter_tags import tagEmitter
from .railways import sampleRailway
from .physical import defineVariants
from .bodies import bodySpec
from .common import uid, seat, solidBox, expose

STANDARD_GAUGE = 1.435
RAIL_HEAD_W = 0.072

TRAIN_SOURCES = freeze_data(Obj(UIC505="UIC 505-1 / EN 15273, Standard gauge rolling stock kinematic loading gauge (width ~3.0 m, height ~4.3 m)",
    STEPHENSON="Classic 4-6-0 Ten-Wheeler steam locomotive & 2-cylinder quartered Walschaerts valve-gear kinematics (4 exhaust chuffs/rev)",
    EN50206="EN 50206-1, Railway applications - Rolling stock - Pantographs characteristics and tests (working height 4.8-6.0 m)"))

TRAIN_BODY_RULES = freeze_data(Obj(steam_loco=Obj(fallback="steel", material=Obj(trainSmokePuff=Obj(mode="skip"),
    trainSteamPuff=Obj(mode="skip"), trainGlow=Obj(mode="skip"), trainGlass=Obj(material="sodaGlass", fill=0.12),
    trainBrass=Obj(material="brass", fill=0.35), trainBoiler=Obj(material="steel", fill=0.24),
    trainChassis=Obj(material="castIron", fill=0.40), trainEnamel=Obj(material="steel", fill=0.16),
    trainWheel=Obj(material="steel", fill=0.50), trainSteel=Obj(material="steel", fill=0.42),
    trainTimber=Obj(material="oak", fill=0.45))), coal_tender=Obj(fallback="steel",
    material=Obj(trainGlow=Obj(mode="skip"), trainEnamel=Obj(material="steel", fill=0.11),
    trainChassis=Obj(material="castIron", fill=0.25), trainCoal=Obj(density=860, fill=0.85),
    trainWheel=Obj(material="steel", fill=0.50), trainSteel=Obj(material="steel", fill=0.38))),
    electric_emu=Obj(fallback="aluminium", material=Obj(trainGlow=Obj(mode="skip"), trainGlass=Obj(material="sodaGlass",
    fill=0.08), trainEmuBody=Obj(material="aluminium", fill=0.095), trainEmuAccent=Obj(material="aluminium",
    fill=0.095), trainInterior=Obj(material="oak", fill=0.18), trainChassis=Obj(material="steel", fill=0.18),
    trainWheel=Obj(material="steel", fill=0.48), trainSteel=Obj(material="steel", fill=0.30),
    trainCopper=Obj(material="copper", fill=0.35))), heritage_electric=Obj(fallback="steel",
    material=Obj(trainGlow=Obj(mode="skip"), trainGlass=Obj(material="sodaGlass", fill=0.10),
    trainHeritageGreen=Obj(material="steel", fill=0.068), trainChassis=Obj(material="castIron", fill=0.20),
    trainWheel=Obj(material="steel", fill=0.45), trainSteel=Obj(material="steel", fill=0.24),
    trainBrass=Obj(material="brass", fill=0.30), trainCopper=Obj(material="copper", fill=0.30))),
    passenger_coach=Obj(fallback="steel", material=Obj(trainGlow=Obj(mode="skip"), trainGlass=Obj(material="sodaGlass",
    fill=0.08), trainCoachWood=Obj(material="oak", fill=0.20), trainCoachCream=Obj(material="steel", fill=0.08),
    trainEmuBody=Obj(material="aluminium", fill=0.09), trainEmuAccent=Obj(material="aluminium", fill=0.09),
    trainRoof=Obj(material="steel", fill=0.08), trainChassis=Obj(material="steel", fill=0.20),
    trainInterior=Obj(material="oak", fill=0.22), trainWheel=Obj(material="steel", fill=0.48),
    trainSteel=Obj(material="steel", fill=0.32), trainBrass=Obj(material="brass", fill=0.30))),
    freight_wagon=Obj(fallback="steel", material=Obj(trainBoxcarWood=Obj(material="oak", fill=0.22),
    trainChassis=Obj(material="steel", fill=0.20), trainCoal=Obj(density=900, fill=0.24),
    trainRoof=Obj(material="steel", fill=0.10), trainWheel=Obj(material="steel", fill=0.50),
    trainSteel=Obj(material="steel", fill=0.30)))))

TRAIN_VARIANTS = defineVariants([Obj(id="roof.steam_locomotive_460", family="roof", form="iron",
    label="Classic 4-6-0 Steam Locomotive", eraStart=1845, eraEnd=1965, culture=["european", "american", "victorian",
    "industrial"], style="classic_steam", status="original", dims=Obj(w=3.06, d=11.8, h=4.34, basis="spec",
    src="STEPHENSON", range=Obj(w=[2.3, 3.4], d=[9.5, 13.5], h=[3.6, 4.9])), materials=["steel", "castIron", "brass"],
    mass=Obj(value=101000, lo=42000, hi=155000, basis="calc", src="STEPHENSON"), src=["UIC505", "STEPHENSON"],
    factory="createSteamLocomotive", body=TRAIN_BODY_RULES.steam_loco), Obj(id="roof.coal_tender_archbar",
    family="roof", form="iron", label="Riveted Coal & Water Tender", eraStart=1845, eraEnd=1965, culture=["european",
    "american", "victorian", "industrial"], style="classic_steam", status="original", dims=Obj(w=2.94, d=7.0, h=3.36,
    basis="spec", src="STEPHENSON", range=Obj(w=[2.2, 3.3], d=[5.5, 8.5], h=[2.6, 3.9])), materials=["steel",
    "castIron"], mass=Obj(value=49000, lo=18000, hi=78000, basis="calc", src="STEPHENSON"), src=["UIC505",
    "STEPHENSON"], factory="createCoalTender", body=TRAIN_BODY_RULES.coal_tender), Obj(id="roof.electric_emu_modern",
    family="roof", form="iron", label="Modern Aerodynamic Electric EMU Car", eraStart=1975, eraEnd=None,
    culture=["european", "east_asian", "modern"], style="modern_emu", status="original", dims=Obj(w=3.04, d=15.2,
    h=5.25, basis="spec", src="EN50206", range=Obj(w=[2.4, 3.4], d=[13.0, 17.5], h=[3.6, 5.9])), materials=["aluminium",
    "steel", "sodaGlass", "copper"], mass=Obj(value=54000, lo=22000, hi=85000, basis="calc", src="UIC505"),
    src=["UIC505", "EN50206"], factory="createElectricTrain", body=TRAIN_BODY_RULES.electric_emu),
    Obj(id="roof.heritage_electric_loco", family="roof", form="iron",
    label="Mid-Century Box-Cab Heritage Electric Locomotive", eraStart=1925, eraEnd=1985, culture=["european", "alpine",
    "industrial"], style="heritage_electric", status="original", dims=Obj(w=3.02, d=12.6, h=5.25, basis="spec",
    src="EN50206", range=Obj(w=[2.4, 3.4], d=[10.5, 14.5], h=[3.7, 5.9])), materials=["steel", "castIron", "copper",
    "brass"], mass=Obj(value=122000, lo=36000, hi=175000, basis="calc", src="UIC505"), src=["UIC505", "EN50206"],
    factory="createHeritageElectricLoco", body=TRAIN_BODY_RULES.heritage_electric),
    Obj(id="roof.passenger_coach_clerestory", family="roof", form="iron", label="Vintage Clerestory Passenger Coach",
    eraStart=1860, eraEnd=1955, culture=["european", "american", "victorian"], style="vintage_clerestory",
    status="original", dims=Obj(w=3.02, d=14.0, h=4.02, basis="spec", src="UIC505", range=Obj(w=[2.4, 3.4], d=[12.0,
    16.5], h=[3.4, 4.6])), materials=["oak", "steel", "sodaGlass", "brass"], mass=Obj(value=39000, lo=16000, hi=65000,
    basis="calc", src="UIC505"), src=["UIC505"], factory="createPassengerCoach",
    options=Obj(style="vintage_clerestory"), body=TRAIN_BODY_RULES.passenger_coach),
    Obj(id="roof.passenger_coach_intercity", family="roof", form="iron", label="Modern Intercity Passenger Coach",
    eraStart=1975, eraEnd=None, culture=["european", "east_asian", "modern"], style="modern_intercity",
    status="original", dims=Obj(w=3.04, d=14.0, h=3.98, basis="spec", src="UIC505", range=Obj(w=[2.4, 3.4], d=[12.0,
    16.5], h=[3.4, 4.5])), materials=["aluminium", "steel", "sodaGlass"], mass=Obj(value=38000, lo=18000, hi=64000,
    basis="calc", src="UIC505"), src=["UIC505"], factory="createPassengerCoach", options=Obj(style="modern_intercity"),
    body=TRAIN_BODY_RULES.passenger_coach), Obj(id="roof.freight_wagon_boxcar", family="roof", form="iron",
    label="Timber-Planked Freight Boxcar", eraStart=1850, eraEnd=None, culture=["european", "american", "industrial"],
    style="boxcar", status="original", dims=Obj(w=2.94, d=10.4, h=3.72, basis="spec", src="UIC505", range=Obj(w=[2.2,
    3.3], d=[8.5, 12.5], h=[2.2, 4.3])), materials=["oak", "steel"], mass=Obj(value=38300, lo=10000, hi=58000,
    basis="calc", src="UIC505"), src=["UIC505"], factory="createFreightWagon", options=Obj(style="boxcar"),
    body=TRAIN_BODY_RULES.freight_wagon), Obj(id="roof.freight_wagon_gondola", family="roof", form="iron",
    label="Open Ribbed Steel Freight Gondola", eraStart=1865, eraEnd=None, culture=["european", "american",
    "industrial"], style="gondola", status="original", dims=Obj(w=2.94, d=10.4, h=2.55, basis="spec", src="UIC505",
    range=Obj(w=[2.2, 3.3], d=[8.5, 12.5], h=[1.8, 3.3])), materials=["steel"], mass=Obj(value=49000, lo=10000,
    hi=74000, basis="calc", src="UIC505"), src=["UIC505"], factory="createFreightWagon", options=Obj(style="gondola"),
    body=TRAIN_BODY_RULES.freight_wagon)], Obj(sources=TRAIN_SOURCES))

TRAIN_CATALOG = freeze_data(Obj(steam_locomotive=freeze_data(Obj(factory="createSteamLocomotive", era=[1845, 1965],
    variantId="roof.steam_locomotive_460")), coal_tender=freeze_data(Obj(factory="createCoalTender", era=[1845, 1965],
    variantId="roof.coal_tender_archbar")), electric_emu=freeze_data(Obj(factory="createElectricTrain", era=[1975,
    None], variantId="roof.electric_emu_modern")),
    heritage_electric=freeze_data(Obj(factory="createHeritageElectricLoco", era=[1925, 1985],
    variantId="roof.heritage_electric_loco")), passenger_coach_vintage=freeze_data(Obj(factory="createPassengerCoach",
    era=[1860, 1955], style="vintage_clerestory", variantId="roof.passenger_coach_clerestory")),
    passenger_coach_modern=freeze_data(Obj(factory="createPassengerCoach", era=[1975, None], style="modern_intercity",
    variantId="roof.passenger_coach_intercity")), freight_boxcar=freeze_data(Obj(factory="createFreightWagon",
    era=[1850, None], style="boxcar", variantId="roof.freight_wagon_boxcar")),
    freight_gondola=freeze_data(Obj(factory="createFreightWagon", era=[1865, None], style="gondola",
    variantId="roof.freight_wagon_gondola"))))

# ── Deterministic Procedural Train DataTextures ──────────────────────────────
def makeTex(w, h, painter, rx=1, ry=1):
    data = Uint8Array(w * h * 4)
    for row in irange(h):
        v = div(row + 0.5, h)
        for col in irange(w):
            u = div(col + 0.5, w)
            r, g, b = take(painter(u, v, col, row), 3)
            i = (row * w + col) * 4
            data[i] = clamp(iround(r), 0, 255)
            data[i + 1] = clamp(iround(g), 0, 255)
            data[i + 2] = clamp(iround(b), 0, 255)
            data[i + 3] = 255
    tex = T.DataTexture(data, w, h)
    tex.colorSpace = T.SRGBColorSpace
    tex.wrapS = T.RepeatWrapping
    tex.wrapT = T.RepeatWrapping
    tex.repeat.set(rx, ry)
    tex.generateMipmaps = True
    tex.minFilter = T.LinearMipmapLinearFilter
    tex.magFilter = T.LinearFilter
    tex.anisotropy = 4
    tex.needsUpdate = True
    return tex

def getTrainMaterials(K):
    c = K._trainMats or set_item(K, "_trainMats", Obj())
    if c.ready:
        return c

    # Riveted cast-iron smokebox/boiler plate (subtle refined satin iron)
    def fn(u, v, *_):
        seamU = abs(rem(u * 4, 1) - 0.5)
        seamV = abs(rem(v * 4, 1) - 0.5)
        onSeam = seamU > 0.482 or seamV > 0.482
        rivetU = abs(rem(u * 32, 1) - 0.5)
        rivetV = abs(rem(v * 32, 1) - 0.5)
        nearSeam = seamU > 0.44 and seamU < 0.472 and rivetV < 0.14 or seamV > 0.44 and seamV < 0.472 and rivetU < 0.14
        soot = smoothNoise2(u, v, 8, 8, 17) * 0.65 + smoothNoise2(u, v, 24, 24, 37) * 0.35
        base = 36 + soot * 10
        if onSeam:
            base -= 7
        if nearSeam:
            base += 10
        return [base, base + 2, base + 4]
    boilerTex = makeTex(256, 256, fn)
    c.boiler = K.mat("#FFFFFF", 0.42, 0.70, Obj(map=boilerTex, name="trainBoiler"))

    # B16: Smooth satin Brunswick-green locomotive enamel (subtle micro-sheen, zero blocky mosaic!)
    def fn_2(u, v, *_):
        n = smoothNoise2(u, v, 6, 6, 29) * 0.65 + smoothNoise2(u, v, 20, 20, 53) * 0.35
        panel = -5 if abs(rem(u * 3, 1) - 0.5) > 0.49 else 0
        g = 64 + (n - 0.5) * 7 + panel
        return [24 + (n - 0.5) * 4 + panel * 0.4, g, 38 + (n - 0.5) * 5 + panel * 0.5]
    greenEnamelTex = makeTex(256, 256, fn_2)
    c.locoGreen = K.mat("#FFFFFF", 0.28, 0.38, Obj(map=greenEnamelTex, name="trainEnamel"))

    # B18: Heritage alpine olive-green riveted steel with crisp fine rivet seams
    def fn_3(u, v, *_):
        n = smoothNoise2(u, v, 8, 8, 43) * 0.6 + smoothNoise2(u, v, 28, 28, 67) * 0.4
        seam = -8 if abs(rem(u * 6, 1) - 0.5) > 0.482 else 0
        rivet = 11 if abs(rem(u * 6, 1) - 0.5) > 0.44 and abs(rem(v * 40, 1) - 0.5) < 0.13 else 0
        return [44 + (n - 0.5) * 8 + seam + rivet, 74 + (n - 0.5) * 10 + seam + rivet,
            52 + (n - 0.5) * 8 + seam + rivet]
    heritageTex = makeTex(256, 256, fn_3)
    c.heritageGreen = K.mat("#FFFFFF", 0.34, 0.42, Obj(map=heritageTex, name="trainHeritageGreen"))

    # Vintage mahogany & crimson-lake coach planking
    def fn_4(u, v, *_):
        plank = -10 if abs(rem(u * 24, 1) - 0.5) > 0.46 else 0
        grain = smoothNoise2(u, v, 48, 8, 61)
        return [100 + (grain - 0.5) * 14 + plank, 26 + (grain - 0.5) * 6 + plank * 0.4,
            24 + (grain - 0.5) * 5 + plank * 0.4]
    coachWoodTex = makeTex(256, 256, fn_4)
    c.coachCrimson = K.mat("#FFFFFF", 0.34, 0.14, Obj(map=coachWoodTex, name="trainCoachWood"))

    def fn_5(u, v, *_):
        n = smoothNoise2(u, v, 10, 10, 73)
        return [226 + (n - 0.5) * 8, 214 + (n - 0.5) * 8, 184 + (n - 0.5) * 7]
    creamTex = makeTex(128, 128, fn_5)
    c.coachCream = K.mat("#FFFFFF", 0.40, 0.08, Obj(map=creamTex, name="trainCoachCream"))

    def fn_6(u, v, *_):
        plankIdx = math.floor(u * 20)
        fx = u * 20 - plankIdx
        groove = -26 if fx < 0.06 or fx > 0.94 else 0
        h = hash2(plankIdx, 3, 89)
        grain = smoothNoise2(u, v, 60, 10, 91)
        return [122 + h * 22 + grain * 12 + groove, 46 + h * 11 + grain * 7 + groove * 0.5,
            36 + h * 9 + grain * 5 + groove * 0.4]
    boxcarTex = makeTex(256, 256, fn_6)
    c.boxcarRed = K.mat("#FFFFFF", 0.84, 0.05, Obj(map=boxcarTex, name="trainBoxcarWood"))

    def fn_7(u, v, *_):
        brush = smoothNoise2(u, v, 10, 48, 107)
        seam = -7 if abs(rem(u * 4, 1) - 0.5) > 0.492 else 0
        c0 = 218 + (brush - 0.5) * 9 + seam
        return [c0, c0 + 2, c0 + 5]
    emuBodyTex = makeTex(256, 128, fn_7)
    c.emuSilver = K.mat("#FFFFFF", 0.24, 0.52, Obj(map=emuBodyTex, name="trainEmuBody"))

    def fn_8(u, v, *_):
        gx = u * 22
        gz = v * 22
        ix = math.floor(gx)
        iz = math.floor(gz)
        h = hash2(rem(rem(ix, 22) + 22, 22), rem(rem(iz, 22) + 22, 22), 131)
        facet = smoothNoise2(u, v, 36, 36, 137)
        base = 18 + h * 24 + facet * 12
        return [base, base + 1, base + 4]
    coalTex = makeTex(128, 128, fn_8)
    c.coal = K.mat("#FFFFFF", 0.62, 0.14, Obj(map=coalTex, name="trainCoal"))

    c.chassis = K.mat("#242629", 0.64, 0.68, Obj(name="trainChassis"))
    c.bufferRed = K.mat("#A82420", 0.36, 0.22, Obj(name="trainEnamel"))
    c.wheelCrimson = K.mat("#8E1E1B", 0.38, 0.32, Obj(name="trainWheel"))
    c.wheelSteel = K.mat("#C2CAD3", 0.20, 0.90, Obj(name="trainWheel"))
    c.machinedSteel = K.mat("#D6DDE4", 0.18, 0.92, Obj(name="trainSteel"))
    c.darkSteel = K.mat("#444A52", 0.46, 0.78, Obj(name="trainSteel"))
    c.brass = K.mat("#D4A64A", 0.18, 0.92, Obj(name="trainBrass"))
    c.copper = K.mat("#C6764A", 0.24, 0.88, Obj(name="trainCopper"))
    c.roofSlate = K.mat("#3D4044", 0.72, 0.22, Obj(name="trainRoof"))
    c.emuCrimson = K.mat("#B82028", 0.26, 0.26, Obj(name="trainEmuAccent"))
    c.emuCobalt = K.mat("#1D4378", 0.26, 0.28, Obj(name="trainEmuAccent"))
    c.emuWindowBand = K.mat("#1A2029", 0.16, 0.38, Obj(name="trainEmuAccent"))
    c.glassDark = K.mat("#222E3E", 0.10, 0.25, Obj(name="trainGlass", transparent=True, opacity=0.56))
    c.glassClear = K.mat("#C4D6E4", 0.10, 0.12, Obj(name="trainGlass", transparent=True, opacity=0.36))
    c.interiorWood = K.mat("#7A5236", 0.66, 0.04, Obj(name="trainInterior"))
    c.velvetSeat = K.mat("#7E222A", 0.86, 0, Obj(name="trainInterior"))
    c.modernSeat = K.mat("#2A4B78", 0.78, 0, Obj(name="trainInterior"))
    c.bellowsRubber = K.mat("#222428", 0.86, 0.06, Obj(name="trainChassis"))
    c.insulator = K.mat("#723624", 0.24, 0.08, Obj(name="trainChassis"))

    c.headlampGlow = K.mat("#FFF3CE", 0.18, 0, Obj(name="trainGlow", emissive=T.Color("#FFE090"),
        emissiveIntensity=3.4))
    c.taillampGlow = K.mat("#FF2E22", 0.22, 0, Obj(name="trainGlow", emissive=T.Color("#E81810"),
        emissiveIntensity=2.6))
    c.fireboxGlow = K.mat("#FF7822", 0.35, 0, Obj(name="trainGlow", emissive=T.Color("#FF5A10"), emissiveIntensity=4.2))
    c.cabinWarm = K.mat("#FCE2AA", 0.55, 0, Obj(name="trainGlow", emissive=T.Color("#F5B856"), emissiveIntensity=1.45))
    c.modernCabinGlow = K.mat("#F2F4F8", 0.5, 0, Obj(name="trainGlow", emissive=T.Color("#DCE6F4"),
        emissiveIntensity=0.95))

    c.ready = True
    return c

# ── Reusable Watertight Sub-Assemblies (Zero Loose Parts!) ───────────────────
def gaugeHalfRail(gauge=undefined):
    if gauge is undefined:
        gauge = STANDARD_GAUGE
    headW = 0.056 if gauge < 1.2 else RAIL_HEAD_W
    return (gauge + headW) * 0.5

def intersectCircles2D(y1, z1, r1, y2, z2, r2, sideSign=1):
    """Exact 2D circle-circle intersection in `(y, z)` plane for fixed-length Walschaerts linkage (B1).
    `sideSign`: +1 picks the intersection on the `(-dz, +dy)` side of line C1->C2, -1 the opposite.
    """
    dy = y2 - y1
    dz = z2 - z1
    d = math.hypot(dy, dz)
    if d < 1e-9:
        return [y1 + r1, z1]
    a = div(r1 * r1 - r2 * r2 + d * d, 2 * d)
    h = math.sqrt(max(0, r1 * r1 - a * a))
    ym = y1 + div(a * dy, d)
    zm = z1 + div(a * dz, d)
    return [ym - sideSign * div(h * dz, d), zm + sideSign * div(h * dy, d)]

def buildWheelset(K, parent, mats, opts):
    """Builds one rotating watertight steel wheelset (44-segment smooth tyres for B16!)."""
    radius, halfRail, spoked, spokeCount, counterweight, crankRadius, sideQuartering, z, name = fields(opts,
        radius=0.46, halfRail=0.7535, spoked=False, spokeCount=14, counterweight=False, crankRadius=0,
        sideQuartering=False, z=0, name="wheelset")
    axleGroup = K.dynamic(parent, name, 0, radius, z)
    treadW = 0.132
    flangeR = radius + 0.020
    flangeW = 0.024
    axleR = min(0.11, radius * 0.22)

    # Horizontal steel axle spanning cleanly through both hubs (zero loose-parts gap!)
    axle = K.cyl(axleGroup, mats.darkSteel, 0, 0, 0, axleR, halfRail * 2 + 0.04, 18)
    axle.rotation.z = pi / 2

    for side in [-1, 1]:
        wx = side * halfRail
        wheelNode = K.group(axleGroup, wx, 0, 0)
        quarterPhase = pi / 2 if sideQuartering and side < 0 else 0
        if quarterPhase != 0:
            wheelNode.rotation.x = quarterPhase

        if spoked:
            rimThickness = max(0.065, radius * 0.11)
            innerR = radius - rimThickness
            tyreProfile = [[innerR, -treadW * 0.5], [radius, -treadW * 0.5], [radius, treadW * 0.5], [innerR,
                treadW * 0.5], [innerR, -treadW * 0.5]]
            # B16: 44-segment smooth circular wheel tyres!
            tyre = K.lathe(wheelNode, mats.wheelSteel, tyreProfile, 0, 0, 0, 44)
            tyre.rotation.z = pi / 2

            linerProfile = [[innerR - 0.04, -treadW * 0.42], [innerR + 0.008, -treadW * 0.42], [innerR + 0.008,
                treadW * 0.42], [innerR - 0.04, treadW * 0.42], [innerR - 0.04, -treadW * 0.42]]
            liner = K.lathe(wheelNode, mats.wheelCrimson, linerProfile, 0, 0, 0, 44)
            liner.rotation.z = pi / 2

            hubR = max(0.16, radius * 0.26)
            hub = K.cyl(wheelNode, mats.wheelCrimson, 0, 0, 0, hubR, treadW * 1.06, 24)
            hub.rotation.z = pi / 2

            spokeLen = innerR - hubR * 0.65 + 0.02
            spokeR = max(0.018, radius * 0.028)
            for i in irange(spokeCount):
                a = div(i, spokeCount) * tau
                sr = hubR * 0.65 + spokeLen * 0.5
                sp = K.cyl(wheelNode, mats.wheelCrimson, 0, math.sin(a) * sr, math.cos(a) * sr, spokeR, spokeLen, 10)
                sp.rotation.x = pi / 2 - a

            if counterweight:
                cwShape = T.Shape()
                rOut = innerR + 0.005
                rIn = innerR * 0.54
                a0 = pi - 0.62
                a1 = pi + 0.62
                for k in range(16 + 1):
                    a = lerp(a0, a1, div(k, 16))
                    pz = math.cos(a) * rOut
                    py = math.sin(a) * rOut
                    if k == 0:
                        cwShape.moveTo(pz, py)
                    else:
                        cwShape.lineTo(pz, py)
                for k in range(16, -1, -1):
                    a = lerp(a0, a1, div(k, 16))
                    cwShape.lineTo(math.cos(a) * rIn, math.sin(a) * rIn)
                cwShape.closePath()
                cwGeo = T.ExtrudeGeometry(cwShape, Obj(depth=treadW * 0.86, bevelEnabled=False))
                cwGeo.translate(0, 0, -treadW * 0.43)
                cwGeo.rotateY(pi / 2)
                K.ensureOutward(cwGeo)
                K.solid(K.mesh(wheelNode, cwGeo, mats.wheelCrimson))

            if crankRadius > 0:
                # Boss solidly overlapping hub & spokes + machined steel crankpin extending through rod planes
                boss = K.cyl(wheelNode, mats.wheelCrimson, side * 0.02, 0, crankRadius, 0.118, treadW * 1.0, 20)
                boss.rotation.z = pi / 2
                pin = K.cyl(wheelNode, mats.machinedSteel, side * (treadW * 0.5 + 0.12), 0, crankRadius, 0.046, 0.28,
                    16)
                pin.rotation.z = pi / 2
        else:
            tread = K.cyl(wheelNode, mats.wheelSteel, 0, 0, 0, radius, treadW, 32)
            tread.rotation.z = pi / 2
            web = K.cyl(wheelNode, mats.darkSteel, 0, 0, 0, radius * 0.80, treadW * 1.06, 24)
            web.rotation.z = pi / 2
            hub = K.cyl(wheelNode, mats.chassis, 0, 0, 0, radius * 0.30, treadW * 1.24, 16)
            hub.rotation.z = pi / 2

        flange = K.cyl(wheelNode, mats.wheelSteel, -side * (treadW * 0.5 + flangeW * 0.30), 0, 0, flangeR, flangeW, 36)
        flange.rotation.z = pi / 2

    return Obj(node=axleGroup, radius=radius, halfRail=halfRail, z=z)

def buildStandardBogie(K, parent, mats, opts):
    """Builds a complete twin-axle pivoting bogie grounded at y = 0.
    Supports `style: 'modern' | 'archbar' | 'inside_frame'` (B3: inside-frame clears steam cylinders!)
    and `bolsterTopY` so the center kingpin pivot ALWAYS solidly engages the carbody bolster (B10: 0 loose parts!).
    """
    z, wheelRadius, wheelbase, halfRail, style, spoked, bolsterTopY, name = fields(opts, z=0, wheelRadius=0.46,
        wheelbase=2.40, halfRail=0.7535, style="modern", spoked=False, bolsterTopY=1.12, name="bogie")
    bogie = K.dynamic(parent, name, 0, 0, z)
    hw = wheelbase * 0.5
    w1 = buildWheelset(K, bogie, mats, Obj(radius=wheelRadius, halfRail=halfRail, spoked=spoked, z=hw,
        name=f"{name}.frontAxle"))
    w2 = buildWheelset(K, bogie, mats, Obj(radius=wheelRadius, halfRail=halfRail, spoked=spoked, z=-hw,
        name=f"{name}.rearAxle"))

    isInside = style == "inside_frame"
    # B3: inside_frame keeps all frames, axleboxes, springs & bolster strictly at |x| <= 0.55 m!
    frameX = min(0.46, halfRail - 0.24) if isInside else halfRail + 0.18
    frameY = wheelRadius + 0.04
    sideLen = wheelbase + 0.34 if isInside else wheelbase + wheelRadius * 1.5

    for side in [-1, 1]:
        sx = side * frameX
        K.box(bogie, mats.chassis, sx, frameY, 0, 0.10, 0.22, sideLen)
        K.box(bogie, mats.chassis, sx, wheelRadius - 0.08, 0, 0.07, 0.08, wheelbase * 0.94)

        for az in [-hw, hw]:
            # Axlebox solidly gripping the axle & sideframe (zero gap!)
            axBoxX = sx if isInside else sx + side * 0.01
            K.box(bogie, mats.darkSteel, axBoxX, wheelRadius, az, 0.16, 0.24, 0.24)
            if not isInside:
                # Horizontal journal stub connecting outer axlebox cleanly into wheel hub!
                K.cyl(bogie, mats.darkSteel, side * (halfRail + 0.09), wheelRadius, az, 0.07, 0.22,
                    12).rotation.z = pi / 2
            if style == "modern":
                for dz in [-0.18, 0.18]:
                    K.cyl(bogie, mats.darkSteel, sx, frameY + 0.14, az + dz, 0.055, 0.20, 10)

        if style == "modern":
            K.cyl(bogie, mats.bellowsRubber, sx - side * 0.06, frameY + 0.18, 0, 0.17, 0.22, 16)
        elif not isInside:
            for dz in [-0.14, 0.14]:
                K.cyl(bogie, mats.darkSteel, sx, frameY + 0.12, dz, 0.068, 0.24, 10)
        else:
            # Compact inside coil springs seated directly on top of inner frame rail (|x| <= 0.46)
            for dz in [-0.16, 0.16]:
                K.cyl(bogie, mats.darkSteel, sx, frameY + 0.14, dz, 0.055, 0.18, 10)

    # Transverse bolster beam + B10 center kingpin pivot column reaching cleanly into carbody underframe!
    K.box(bogie, mats.chassis, 0, frameY + 0.10, 0, frameX * 2 + 0.04, 0.22, 0.44)
    pivotBot = frameY + 0.16
    pivotH = max(0.18, bolsterTopY - pivotBot + 0.08)
    K.cyl(bogie, mats.darkSteel, 0, pivotBot + pivotH * 0.5, 0, 0.20, pivotH, 16)

    return Obj(node=bogie, wheels=[w1, w2], wheelRadius=wheelRadius, wheelbase=wheelbase, z=z)

def buildBuffersAndCoupler(K, parent, mats, opts):
    """Builds European spring buffers (B5: moving telescoping buffer heads sharing curve overlap!) & coupler.
    Returns array of 2 buffer descriptors `[{ headNode, baseZ, dirZ, faceAnchor, maxCompression }]` (or [] if automatic).
    """
    endZ, dirZ, beamY, width, redBeam, automatic, namePrefix = fields(opts, endZ=undefined, dirZ=1, beamY=1.05,
        width=2.86, redBeam=False, automatic=False, namePrefix="buf")
    beamMat = mats.bufferRed if redBeam else mats.chassis
    K.box(parent, beamMat, 0, beamY, endZ - dirZ * 0.10, width, 0.34, 0.22)

    if automatic:
        K.box(parent, mats.darkSteel, 0, beamY - 0.12, endZ + dirZ * 0.06, 0.22, 0.18, 0.28)
        K.cyl(parent, mats.machinedSteel, 0, beamY - 0.12, endZ + dirZ * 0.21, 0.11, 0.10, 14).rotation.x = pi / 2
        return []

    buffers = []
    for side in [-1, 1]:
        bx = side * 0.875
        # Fixed housing solidly embedded in buffer beam
        housing = K.cyl(parent, mats.chassis, bx, beamY, endZ + dirZ * 0.08, 0.092, 0.26, 14)
        housing.rotation.x = pi / 2

        # B5: Telescoping spring buffer plunger + convex steel buffer face plate
        headBaseZ = endZ + dirZ * 0.29
        headNode = K.dynamic(parent, f"{namePrefix}_{"F" if dirZ > 0 else "R"}_{"L" if side > 0 else "R"}", bx, beamY,
            headBaseZ)
        shaft = K.cyl(headNode, mats.machinedSteel, 0, 0, -dirZ * 0.12, 0.056, 0.26, 14)
        shaft.rotation.x = pi / 2
        head = K.cyl(headNode, mats.darkSteel, 0, 0, 0, 0.185, 0.044, 18)
        head.rotation.x = pi / 2
        faceAnchor = K.anchor(headNode, f"{text(headNode.name)}.face", 0, 0, dirZ * 0.022)

        buffers.append(Obj(side=side, headNode=headNode, baseZ=headBaseZ, dirZ=dirZ, faceAnchor=faceAnchor,
            maxCompression=0.105))
    # Center drawbar hook & coupling clevis solidly embedded in buffer beam
    K.box(parent, mats.darkSteel, 0, beamY, endZ + dirZ * 0.08, 0.12, 0.16, 0.28)
    return buffers

def buildPantograph(K, parent, mats, opts):
    """Articulated roof pantograph (B10: zero loose parts — base frame rests directly on roof,
    insulators sit solidly between roof frame and upper cradle, arm hinges sit directly on
    the cradle pivots with continuous solid pin overlap at every elevation!).
    """
    z, baseY, style, armLength, defaultWireY, name = fields(opts, z=0, baseY=3.92, style="single_arm", armLength=1.26,
        defaultWireY=5.20, name="pantograph")
    root = K.dynamic(parent, name, 0, baseY, z)

    # Lower mounting frame embedded 30 mm into roof crown so zero loose part!
    K.box(root, mats.darkSteel, 0, 0.01, 0, 1.18, 0.09, 1.36)
    # 4 ribbed ceramic insulators bridging lower frame (y=0.05) to upper live cradle (y=0.18)
    for sx in [-0.48, 0.48]:
        for sz in [-0.54, 0.54]:
            K.cyl(root, mats.insulator, sx, 0.12, sz, 0.058, 0.16, 12)
    # Upper live tubular cradle frame seated solidly on top of all 4 ceramic insulators (B10!)
    K.box(root, mats.darkSteel, 0, 0.19, 0, 1.12, 0.05, 1.24)

    headWidth = 1.62
    headOffset = 0.095
    pivotY = 0.23  # right on top of upper live cradle (y = 0.215) -> 0 mm gap!
    L = armLength

    # Pivot bearing pedestals bridging cradle (0.19) directly to arm hinge axis (0.23)
    if style == "single_arm":
        K.box(root, mats.darkSteel, 0, 0.22, -0.42, 0.44, 0.09, 0.12)
    else:
        for sz in [-0.14, 0.14]:
            K.box(root, mats.darkSteel, 0, 0.22, sz, 0.84, 0.09, 0.10)

    headGroup = K.dynamic(root, f"{name}.head", 0, 1.0, 0)
    # Central collector carrier + spring uprights connecting cleanly to twin carbon strips
    K.box(headGroup, mats.darkSteel, 0, 0.025, 0, 0.56, 0.06, 0.36)
    for dz in [-0.14, 0.14]:
        K.box(headGroup, mats.darkSteel, 0, headOffset - 0.035, dz, headWidth * 0.84, 0.036, 0.058)
        K.box(headGroup, mats.copper, 0, headOffset - 0.011, dz, headWidth * 0.82, 0.024, 0.044)
        for sx in [-0.22, 0.22]:
            K.cyl(headGroup, mats.machinedSteel, sx, 0.05, dz, 0.018, 0.065, 8)
        for side in [-1, 1]:
            K.rod(headGroup, mats.machinedSteel, [side * (headWidth * 0.41 - 0.01), headOffset - 0.02, dz],
                [side * headWidth * 0.54, headOffset - 0.12, dz], 0.016, 8)
    tipAnchor = K.anchor(headGroup, f"{name}.tip", 0, headOffset, 0)

    parts = Obj()
    if style == "single_arm":
        lowerPivot = K.dynamic(root, f"{name}.lowerArm", 0, pivotY, -0.42)
        K.cyl(lowerPivot, mats.machinedSteel, 0, 0, 0, 0.032, 0.42, 12).rotation.z = pi / 2
        for sx in [-0.16, 0.16]:
            K.rod(lowerPivot, mats.emuCrimson, [sx, 0, 0], [sx, 0, L], 0.026, 8)
        K.box(lowerPivot, mats.darkSteel, 0, 0, L * 0.5, 0.36, 0.04, 0.08)
        knee = K.cyl(lowerPivot, mats.machinedSteel, 0, 0, L, 0.044, 0.44, 12)
        knee.rotation.z = pi / 2

        upperPivot = K.dynamic(root, f"{name}.upperArm", 0, pivotY, -0.42)
        K.rod(upperPivot, mats.machinedSteel, [0, 0, 0], [0, 0, -L], 0.024, 8)
        K.rod(upperPivot, mats.darkSteel, [-0.18, 0, 0], [-0.22, 0, -L], 0.016, 8)
        K.rod(upperPivot, mats.darkSteel, [0.18, 0, 0], [0.22, 0, -L], 0.016, 8)
        K.cyl(upperPivot, mats.machinedSteel, 0, 0, -L, 0.028, 0.48, 10).rotation.z = pi / 2
        parts.lowerPivot = lowerPivot
        parts.upperPivot = upperPivot
    else:
        def makePair(signZ, tag):
            low = K.dynamic(root, f"{name}.low_{text(tag)}", 0, pivotY, signZ * 0.14)
            K.cyl(low, mats.machinedSteel, 0, 0, 0, 0.026, 0.80, 10).rotation.z = pi / 2
            for sx in [-0.36, 0.36]:
                K.rod(low, mats.emuCrimson, [sx, 0, 0], [sx * 0.85, 0, signZ * L], 0.022, 8)
            K.cyl(low, mats.machinedSteel, 0, 0, signZ * L, 0.028, 0.70, 10).rotation.z = pi / 2

            up = K.dynamic(root, f"{name}.up_{text(tag)}", 0, pivotY, signZ * 0.14)
            for sx in [-0.30, 0.30]:
                K.rod(up, mats.machinedSteel, [sx, 0, 0], [sx * 0.65, 0, -signZ * L], 0.020, 8)
            K.cyl(up, mats.machinedSteel, 0, 0, -signZ * L, 0.026, 0.48, 10).rotation.z = pi / 2
            return Obj(low=low, up=up)
        parts.front = makePair(1, "F")
        parts.rear = makePair(-1, "R")

    currentWireY = defaultWireY

    def setHeight(wireHeightAboveRail, *_):
        nonlocal currentWireY
        if not is_finite(wireHeightAboveRail):
            return
        currentWireY = wireHeightAboveRail
        targetLocalTop = wireHeightAboveRail - baseY
        minRise = 0.24
        maxRise = 2 * L * 0.96
        rise = clamp(targetLocalTop - pivotY - headOffset, minRise, maxRise)
        sinA = clamp(div(rise, 2 * L), 0.08, 0.96)
        alpha = math.asin(sinA)
        cosA = math.cos(alpha)

        if style == "single_arm":
            parts.lowerPivot.rotation.x = -alpha
            kneeY = pivotY + L * sinA
            kneeZ = -0.42 + L * cosA
            parts.upperPivot.position.set(0, kneeY, kneeZ)
            parts.upperPivot.rotation.x = alpha
            headGroup.position.set(0, pivotY + 2 * L * sinA, -0.42)
        else:
            parts.front.low.rotation.x = -alpha
            parts.front.up.position.set(0, pivotY + L * sinA, 0.14 + L * cosA)
            parts.front.up.rotation.x = alpha

            parts.rear.low.rotation.x = alpha
            parts.rear.up.position.set(0, pivotY + L * sinA, -0.14 - L * cosA)
            parts.rear.up.rotation.x = -alpha

            headGroup.position.set(0, pivotY + 2 * L * sinA, 0)

    setHeight(defaultWireY)

    return Obj(root=root, tipAnchor=tipAnchor, setHeight=setHeight, getHeight=lambda *_: currentWireY, z=z)

# ── B7: Soft Camera-Facing Volumetric Smoke & Steam Particle Shader ──────────
SMOKE_BILLBOARD_VERT = "\nuniform float uSize;\nuniform float uSpin;\nvarying vec2 vUv;\nvoid main() {\n  vUv = uv;\n  vec2 centered = (uv - 0.5) * 2.0;\n  float cs = cos(uSpin);\n  float sn = sin(uSpin);\n  vec2 rot = vec2(centered.x * cs - centered.y * sn, centered.x * sn + centered.y * cs) * uSize;\n  vec4 mvCenter = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);\n  mvCenter.xy += rot;\n  gl_Position = projectionMatrix * mvCenter;\n}"

SMOKE_BILLBOARD_FRAG = "\nuniform vec3 uColor;\nuniform float uOpacity;\nuniform float uSeed;\nvarying vec2 vUv;\nfloat hash21(vec2 p) {\n  p = fract(p * vec2(123.34, 456.21));\n  p += dot(p, p + 45.32);\n  return fract(p.x * p.y);\n}\nfloat vnoise(vec2 p) {\n  vec2 i = floor(p);\n  vec2 f = fract(p);\n  vec2 u = f * f * (3.0 - 2.0 * f);\n  return mix(\n    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),\n    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),\n    u.y\n  );\n}\nvoid main() {\n  vec2 p = (vUv - 0.5) * 2.0;\n  float r = length(p);\n  if (r >= 1.0) discard;\n  float n = vnoise(vUv * 4.5 + uSeed) * 0.65 + vnoise(vUv * 9.0 + uSeed * 1.7) * 0.35;\n  float edge = smoothstep(1.0, 0.12, r + (n - 0.5) * 0.36);\n  float core = exp(-r * r * 2.4);\n  float alpha = uOpacity * edge * (0.45 + 0.55 * core) * (0.72 + 0.48 * n);\n  // Soft sunlit upper half vs cool shadowed underside (volumetric cloud shading, zero hard rim!)\n  float shade = clamp(0.84 + 0.20 * (vUv.y - 0.5) + 0.10 * (n - 0.5), 0.65, 1.08);\n  gl_FragColor = vec4(uColor * shade, clamp(alpha, 0.0, 0.82));\n}"

def createSoftSmokeMaterial(name, colorHex, seed):
    return T.ShaderMaterial(Obj(name=name, uniforms=Obj(uColor=Obj(value=T.Color(colorHex)), uOpacity=Obj(value=0.4),
        uSize=Obj(value=0.5), uSpin=Obj(value=seed), uSeed=Obj(value=seed * 13.7)), vertexShader=SMOKE_BILLBOARD_VERT,
        fragmentShader=SMOKE_BILLBOARD_FRAG, transparent=True, depthWrite=False, side=T.DoubleSide))

# ── 1. Classic 4-6-0 Steam Locomotive (B1, B2, B3, B5, B7, B10, B16) ─────────
def createSteamLocomotive(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    gauge, livery, x, y, z, yaw, name = fields(opts, gauge=STANDARD_GAUGE, livery="brunswick_green", x=0, y=0, z=0,
        yaw=0, name=undefined)

    mats = getTrainMaterials(K)
    halfRail = gaugeHalfRail(gauge)
    group = seat(K.anchor(parent, uid("SteamLocomotive", name)), Obj(x=x, y=y, z=z, yaw=yaw))
    body = K.dynamic(group, f"{text(group.name)}.body")
    liveryMat = mats.bufferRed if livery == "crimson" else mats.boiler if livery == "black" else mats.locoGreen

    coupledLen = 12.20
    halfLen = coupledLen * 0.5
    driverR = 0.85
    ponyR = 0.44
    driverZs = [1.05, -0.95, -2.95]
    crankR = 0.32
    connRodLen = 3.22
    cylZ = 3.65
    bogieFrontZ = 3.65
    bogieRearZ = -0.95

    # ── Underframe & Main Plate Frames (B10: spans full -5.58..+5.58 cleanly engaging BOTH buffer beams!) ──
    steamBodyObstacles = []
    def trackObstacle(mesh, label, category="body"):
        steamBodyObstacles.append(Obj(mesh=mesh, label=label, category=category))
        return mesh
    frameY = 1.24
    trackObstacle(K.box(body, mats.chassis, 0, frameY, 0.0, 1.32, 0.46, 11.20), "mainFrame", "frame")
    # Saddle block connecting boiler barrel solidly down into main chassis & cylinder block
    trackObstacle(K.box(body, mats.boiler, 0, 1.86, 3.65, 1.66, 0.92, 1.34), "boilerSaddle", "cylinder")
    # Driving axlebox pedestal horns connecting main chassis cleanly down to all 3 driving axles!
    for dz in driverZs:
        for side in [-1, 1]:
            K.box(body, mats.chassis, side * (halfRail - 0.16), driverR + 0.16, dz, 0.18, 0.48, 0.30)

    # High-mounted running boards cleanly above the 1.70 m spoked drivers + B16 upper wheel splasher lips
    splashShape = T.Shape()
    spOut = driverR + 0.10
    spIn = driverR + 0.04
    for k in range(14 + 1):
        a = lerp(-0.56, 0.56, div(k, 14))
        px = math.sin(a) * spOut
        py = math.cos(a) * spOut
        if k == 0:
            splashShape.moveTo(px, py)
        else:
            splashShape.lineTo(px, py)
    for k in range(14, -1, -1):
        a = lerp(-0.56, 0.56, div(k, 14))
        splashShape.lineTo(math.sin(a) * spIn, math.cos(a) * spIn)
    splashShape.closePath()
    splashGeo = T.ExtrudeGeometry(splashShape, Obj(depth=0.22, bevelEnabled=False))
    splashGeo.translate(0, 0, -0.11)
    splashGeo.rotateY(pi / 2)
    K.ensureOutward(splashGeo)

    for side in [-1, 1]:
        trackObstacle(K.box(body, mats.chassis, side * 1.18, 1.80, 0.45, 0.64, 0.09, 10.1),
            f"runningBoard_{"L" if side > 0 else "R"}", "runningBoard")
        K.box(body, liveryMat, side * 1.46, 1.76, 0.45, 0.055, 0.095, 10.1)
        K.box(body, mats.brass, side * 1.495, 1.78, 0.45, 0.025, 0.036, 10.1)
        # Support gussets bridging main chassis to running board undersides (B10!)
        # Gusset at z = 1.2 raised (y = 1.61, h = 0.34) so radius rod clears cleanly across all 72 crank angles!
        for gz in [-3.2, -1.0, 1.2, 3.4, 5.0]:
            gy = 1.61 if gz == 1.2 else 1.56
            gh = 0.34 if gz == 1.2 else 0.44
            trackObstacle(K.box(body, mats.chassis, side * 0.92, gy, gz, 0.52, gh, 0.12),
                f"gusset_{"L" if side > 0 else "R"}_{text(gz)}", "gusset")
        # B16: Subtle brass-rimmed curved splasher eyebrow ribs tucked just under/over running board above each driver
        for dz in driverZs:
            K.solid(K.mesh(body, splashGeo, liveryMat, side * (halfRail + 0.02), driverR + 0.04, dz))

    # Front & rear buffer beams with B5 telescoping spring buffers
    frontBuffers = buildBuffersAndCoupler(K, body, mats, Obj(endZ=5.56, dirZ=1, beamY=1.05, width=2.86, redBeam=True,
        namePrefix=f"{text(group.name)}.buf"))
    rearBuffers = buildBuffersAndCoupler(K, body, mats, Obj(endZ=-5.56, dirZ=-1, beamY=1.05, width=2.86, redBeam=True,
        namePrefix=f"{text(group.name)}.buf"))

    # Slanted iron cowcatcher plow mounted solidly to front buffer beam
    K.box(body, mats.chassis, 0, 0.88, 5.45, 2.34, 0.18, 0.34)
    pilotTipZ = 6.02
    for i in range(-5, 5 + 1):
        u = div(i, 5)
        xTop = u * 1.06
        zTop = 5.48 + (1 - abs(u)) * 0.12
        xBot = u * 1.18
        zBot = pilotTipZ - abs(u) * 0.58
        K.rod(body, mats.darkSteel, [xTop, 0.86, zTop], [xBot, 0.18, zBot], 0.026, 8)
    K.rod(body, mats.darkSteel, [-1.18, 0.18, pilotTipZ - 0.58], [0, 0.18, pilotTipZ], 0.036, 8)
    K.rod(body, mats.darkSteel, [1.18, 0.18, pilotTipZ - 0.58], [0, 0.18, pilotTipZ], 0.036, 8)

    # ── Riveted Cylindrical Boiler, Smokebox, Smooth 44-seg Domes & Smokestack (B16) ──
    boilerY = 2.68
    boilerR = 0.86
    barrel = K.cyl(body, liveryMat, 0, boilerY, 0.10, boilerR, 5.92, 44)
    barrel.rotation.x = pi / 2
    # Boiler cradles seated cleanly between boiler underside and chassis frame (B10!)
    for cz in [-2.2, 0.0, 2.2]:
        K.box(body, mats.chassis, 0, 1.72, cz, 1.24, 0.56, 0.24)
    K.roundedBox(body, liveryMat, 0, boilerY - 0.04, -3.22, 1.84, 1.78, 1.48, Obj(radius=0.14, segments=4))

    for bz in [-2.45, -1.20, 0.15, 1.50, 2.78]:
        band = K.cyl(body, mats.brass, 0, boilerY, bz, boilerR + 0.018, 0.075, 44)
        band.rotation.x = pi / 2

    smokebox = K.cyl(body, mats.boiler, 0, boilerY, 4.00, boilerR + 0.02, 1.94, 44)
    smokebox.rotation.x = pi / 2
    K.egg(body, mats.boiler, 0, boilerY, 4.96, boilerR * 0.84, boilerR * 0.84, 0.22,
        24).name = f"{text(group.name)}.smokeboxDoor"
    K.cyl(body, mats.brass, 0, boilerY, 5.18, 0.06, 0.12, 16).rotation.x = pi / 2
    K.rod(body, mats.brass, [-0.28, boilerY, 5.20], [0.28, boilerY, 5.20], 0.018, 8)

    # B16: Smooth 44-segment brass steam dome & sand dome solidly seated into boiler crown
    K.lathe(body, mats.brass, [[0, 0], [0.44, 0], [0.36, 0.12], [0.34, 0.56], [0.24, 0.72], [0.10, 0.79], [0, 0.81]], 0,
        boilerY + boilerR - 0.12, 0.45, 44).name = f"{text(group.name)}.steamDome"

    K.lathe(body, liveryMat, [[0, 0], [0.38, 0], [0.32, 0.10], [0.30, 0.46], [0.20, 0.58], [0, 0.62]], 0,
        boilerY + boilerR - 0.12, 2.15, 44).name = f"{text(group.name)}.sandDome"

    # Safety valves & B10 steam whistle seated cleanly into boiler top (0 mm gap!)
    for sx in [-0.14, 0.14]:
        K.cyl(body, mats.brass, sx, boilerY + boilerR + 0.18, -2.55, 0.055, 0.52, 16)
    K.cyl(body, mats.brass, 0, boilerY + boilerR + 0.16, -3.05, 0.042, 0.54, 16)

    # Smooth 44-segment flared smokestack with copper crown rim
    stackBaseY = boilerY + boilerR - 0.10
    stackTopY = 4.32
    stackH = stackTopY - stackBaseY
    K.lathe(body, mats.boiler, [[0, 0], [0.34, 0], [0.24, 0.14], [0.21, stackH * 0.75], [0.31, stackH * 0.94], [0.28,
        stackH], [0.18, stackH], [0.16, stackH * 0.2], [0, stackH * 0.2]], 0, stackBaseY, 4.18,
        44).name = f"{text(group.name)}.smokestack"
    K.ring(body, mats.copper, 0, stackTopY - 0.03, 4.18, 0.295, 0.038, 40, 12)

    # B10: Brass boiler handrails with stanchion posts every <= 1.2 m anchored into boiler barrel!
    hrX = 0.98
    hrY = boilerY + 0.16
    for side in [-1, 1]:
        K.rod(body, mats.brass, [side * hrX, hrY, -2.85], [side * hrX, hrY, 4.75], 0.018, 8)
        for sz in [-2.80, -1.70, -0.60, 0.50, 1.60, 2.70, 3.70, 4.70]:
            K.rod(body, mats.brass, [side * hrX, hrY, sz], [side * (boilerR - 0.06), hrY, sz], 0.015, 8)

    # Forward oil/electric brass headlamp with solid mounting bracket into smokebox
    lampY = boilerY + 0.72
    lampZ = 5.04
    K.box(body, mats.chassis, 0, lampY - 0.24, lampZ - 0.22, 0.34, 0.14, 0.52)
    K.cyl(body, mats.brass, 0, lampY, lampZ, 0.20, 0.34, 24).rotation.x = pi / 2
    headLens = K.cyl(body, mats.headlampGlow, 0, lampY, lampZ + 0.175, 0.165, 0.04, 24)
    headLens.rotation.x = pi / 2
    tagEmitter(headLens, Obj(source="tungsten", anchor=headLens, lumens=2400, kelvin=2900))

    # ── Engineer's Cab (B10: zero loose handrails, steps, seats, or cab lamp!) ──
    cabZ0 = -5.45
    cabZ1 = -3.45
    cabZc = (cabZ0 + cabZ1) * 0.5
    cabLen = cabZ1 - cabZ0
    cabW = 2.94
    cabFloorY = 1.62
    cabRoofY = 4.02

    K.box(body, mats.interiorWood, 0, cabFloorY, cabZc, cabW - 0.08, 0.14, cabLen)
    # Cab floor support sills connecting cab floor down into main frame
    K.box(body, mats.chassis, 0, 1.48, cabZc, cabW - 0.20, 0.22, cabLen - 0.10)
    K.box(body, liveryMat, 0, (cabFloorY + cabRoofY) * 0.5, cabZ1 - 0.06, cabW, cabRoofY - cabFloorY, 0.14)

    for side in [-1, 1]:
        sx = side * (cabW * 0.5 - 0.06)
        K.box(body, liveryMat, sx, cabFloorY + 0.62, cabZc, 0.12, 1.26, cabLen)
        K.box(body, liveryMat, sx, cabRoofY - 0.16, cabZc, 0.12, 0.26, cabLen)
        K.box(body, liveryMat, sx, cabFloorY + 1.68, cabZ1 - 0.16, 0.12, 1.06, 0.28)
        K.box(body, liveryMat, sx, cabFloorY + 1.68, cabZ0 + 0.16, 0.12, 1.06, 0.28)
        K.box(body, mats.glassClear, sx, cabFloorY + 1.70, cabZc, 0.04, 0.92, cabLen - 0.54)

        # B10: Cab vertical boarding handrail anchored solidly with top, mid & bottom brackets into cab pillar
        chX = side * (cabW * 0.5 + 0.05)
        chZ = cabZ0 + 0.08
        K.rod(body, mats.brass, [chX, cabFloorY - 0.28, chZ], [chX, cabFloorY + 1.44, chZ], 0.018, 8)
        for by in [cabFloorY + 0.05, cabFloorY + 0.72, cabFloorY + 1.40]:
            K.rod(body, mats.brass, [chX, by, chZ], [sx, by, chZ], 0.015, 8)

        # B10: Boarding steps hung by twin vertical steel hanger straps directly from cab floor sill!
        K.box(body, mats.darkSteel, side * 1.38, 0.72, cabZ0 + 0.14, 0.28, 0.05, 0.50)
        K.box(body, mats.darkSteel, side * 1.38, 1.14, cabZ0 + 0.14, 0.28, 0.05, 0.50)
        for dz in [-0.20, 0.20]:
            K.box(body, mats.chassis, side * 1.38, 1.15, cabZ0 + 0.14 + dz, 0.05, 0.96, 0.05)

    roofShape = T.Shape()
    rw = cabW * 0.5 + 0.12
    roofShape.moveTo(-rw, 0)
    roofShape.quadraticCurveTo(0, 0.36, rw, 0)
    roofShape.lineTo(rw, 0.08)
    roofShape.quadraticCurveTo(0, 0.44, -rw, 0.08)
    roofShape.closePath()
    cabRoofGeo = T.ExtrudeGeometry(roofShape, Obj(depth=cabLen + 0.56, bevelEnabled=False, curveSegments=16))
    cabRoofGeo.translate(0, 0, -(cabLen + 0.56) * 0.5)
    K.ensureOutward(cabRoofGeo)
    K.solid(K.mesh(body, cabRoofGeo, mats.roofSlate, 0, cabRoofY - 0.08, cabZc - 0.10))

    # Glowing firebox backhead, brass regulator, B10 mounted cab roof lamp & pedestalled seats!
    K.box(body, mats.boiler, 0, cabFloorY + 0.88, cabZ1 - 0.28, 1.38, 1.66, 0.44)
    fireboxDoor = K.box(body, mats.fireboxGlow, 0, cabFloorY + 0.62, cabZ1 - 0.51, 0.64, 0.48, 0.10)
    fireboxDoor.name = f"{text(group.name)}.firebox"
    tagEmitter(fireboxDoor, Obj(source="ember", anchor=fireboxDoor, lumens=1400, kelvin=1750))
    K.cyl(body, mats.brass, 0, cabFloorY + 1.48, cabZ1 - 0.52, 0.14, 0.08, 16).rotation.x = pi / 2
    K.box(body, mats.fireboxGlow, 0, cabFloorY + 1.05, cabZ1 - 0.50, 0.86, 0.36,
        0.04).name = f"{text(group.name)}.cabGlow"
    # B10: Cab roof lamp hung from roof crown (cabRoofY + 0.28) via solid brass pendant stem!
    K.cyl(body, mats.brass, 0, cabRoofY + 0.16, cabZc, 0.03, 0.28, 10)
    K.box(body, mats.cabinWarm, 0, cabRoofY + 0.02, cabZc, 0.38, 0.06, 0.38)

    for sx in [-0.96, 0.96]:
        K.box(body, mats.interiorWood, sx, cabFloorY + 0.44, cabZc - 0.18, 0.46, 0.08, 0.46)
        # B10: Steel pedestal leg solidly joining seat underside to cab floor
        K.cyl(body, mats.darkSteel, sx, cabFloorY + 0.22, cabZc - 0.18, 0.055, 0.44, 10)

    # ── B3: Leading 4-Wheel Inside-Frame Pony Bogie (wheelbase 2.34 m, |x| <= 0.46 clears cylinders at R >= 60 m!) ──
    frontBogie = buildStandardBogie(K, group, mats, Obj(z=bogieFrontZ, wheelRadius=ponyR, wheelbase=2.34,
        halfRail=halfRail, style="inside_frame", spoked=True, bolsterTopY=1.08, name=f"{text(group.name)}.ponyBogie"))

    # ── 6 Spoked Driving Wheels (Mounted in Rear Rigid Chassis Frame) ──
    driverGroup = K.dynamic(group, f"{text(group.name)}.drivingFrame", 0, 0, bogieRearZ)
    drivers = []
    for i in range(len(driverZs)):
        localZ = driverZs[i] - bogieRearZ
        w = buildWheelset(K, driverGroup, mats, Obj(radius=driverR, halfRail=halfRail, spoked=True, spokeCount=16,
            counterweight=True, crankRadius=crankR, sideQuartering=True, z=localZ,
            name=f"{text(group.name)}.driver_{i}"))
        drivers.append(w)

    # ── B1 & B2: Twin Steam Cylinders, Clearing Slidebars & Exact Fixed-Length Walschaerts Valve Gear ──
    motionGroup = K.dynamic(group, f"{text(group.name)}.valveGear", 0, 0, 0)
    xCoupling = halfRail + 0.145
    xConn = halfRail + 0.225
    xValve = halfRail + 0.305
    cylX = halfRail + 0.225

    # Exact fixed Walschaerts dimensions (ZERO scaling at any wheel angle!)
    rEcc = 0.14
    L_ret = math.hypot(crankR, rEcc)  # 0.349285 m constant return crank!
    yLinkPivot = driverR + 0.42  # 1.27 m
    zLinkPivot = 0.65
    rLinkTail = 0.36  # 0.36 m below pivot
    rLinkDie = 0.12  # 0.12 m above pivot
    L_eccRod = 1.601  # fixed eccentric rod length (closes across 360 deg with +/-23 deg swing!)
    yValveTop = yLinkPivot + rLinkDie  # 1.39 m
    zCombMid = 2.66  # clears rear cylinder cover by >= 25 mm across all 72 crank angles!
    L_radRod = zCombMid - zLinkPivot  # 2.01 m fixed radius rod!
    dropArmLen = 0.24  # crosshead drop arm downward to y = 0.61 m
    yDrop = driverR - dropArmLen  # 0.61 m
    L_comb = yValveTop - yDrop  # 0.78 m fixed combination lever (exact vertical at mid-stroke!)
    zChMid = bogieRearZ + connRodLen  # 2.27 m mid-stroke crosshead Z
    L_union = zCombMid - zChMid  # 0.39 m fixed union link!

    sideLinkages = []
    cylinderAnchors = []

    for side in [1, -1]:
        tag = "L" if side > 0 else "R"
        quarterOffset = pi / 2 if side < 0 else 0

        # 1. Cast-iron horizontal steam cylinder + saddle mounting block + upper piston-valve steam chest
        # Saddle bridges main frame (|x|=0.66, y=1.01..1.47) outward to cylinder/chest (y=0.90..1.48), cleanly clear of pony bogie!
        trackObstacle(K.box(body, mats.boiler, side * 0.74, 1.19, cylZ, 0.44, 0.58, 1.04), f"cylSaddle_{tag}",
            "cylinder")
        cCyl = K.cyl(body, mats.boiler, side * cylX, driverR, cylZ, 0.30, 1.10, 28)
        cCyl.rotation.x = pi / 2
        trackObstacle(cCyl, f"cylinder_{tag}", "cylinder")
        capF = K.cyl(body, mats.brass, side * cylX, driverR, cylZ + 0.56, 0.28, 0.05, 24)
        capF.rotation.x = pi / 2
        trackObstacle(capF, f"cylCapF_{tag}", "cylinder")
        capR = K.cyl(body, mats.brass, side * cylX, driverR, cylZ - 0.56, 0.28, 0.05, 24)
        capR.rotation.x = pi / 2
        trackObstacle(capR, f"cylCapR_{tag}", "cylinder")
        chest = K.cyl(body, mats.boiler, side * cylX, driverR + 0.42, cylZ, 0.16, 1.02, 20)
        chest.rotation.x = pi / 2
        trackObstacle(chest, f"steamChest_{tag}", "cylinder")
        chestCapF = K.cyl(body, mats.brass, side * cylX, driverR + 0.42, cylZ + 0.52, 0.15, 0.045, 16)
        chestCapF.rotation.x = pi / 2
        trackObstacle(chestCapF, f"steamChestCapF_{tag}", "cylinder")
        chestCapR = K.cyl(body, mats.brass, side * cylX, driverR + 0.42, cylZ - 0.52, 0.15, 0.045, 16)
        chestCapR.rotation.x = pi / 2
        trackObstacle(chestCapR, f"steamChestCapR_{tag}", "cylinder")
        cylVent = K.anchor(body, f"{text(group.name)}.cylinder_{tag}", side * (cylX + 0.26), driverR - 0.28, cylZ)
        cylinderAnchors.append(cylVent)

        # 2. B2: Twin slidebars & overhead bracket cleanly clearing the connecting rod (0 mm overlap!)
        sbZ0 = 1.72  # crosshead rear never goes behind 1.78!
        sbZ1 = cylZ - 0.52  # embedded solidly into rear cylinder cover!
        sbLen = sbZ1 - sbZ0
        sbZc = (sbZ0 + sbZ1) * 0.5
        sbOffsetY = 0.165  # upper = 1.015, lower = 0.685 -> connecting rod (y <= 0.92) clears both!
        K.box(body, mats.machinedSteel, side * xConn, driverR + sbOffsetY, sbZc, 0.055, 0.044, sbLen)
        K.box(body, mats.machinedSteel, side * xConn, driverR - sbOffsetY, sbZc, 0.055, 0.044, sbLen)

        # Upper slidebar bracket: height 0.61 centered at driverR + 0.473 (y = 1.018..1.628, cleanly ABOVE rod!)
        # Plus upper flange connecting solidly up to running board (y = 1.80) and inward to frame!
        trackObstacle(K.box(body, mats.chassis, side * (xConn - 0.04), driverR + 0.473, sbZ0, 0.14, 0.61, 0.14),
            f"slidebarBracket_{tag}", "slidebarBracket")
        trackObstacle(K.box(body, mats.chassis, side * (xConn - 0.04), 1.71, sbZ0, 0.14, 0.20, 0.14),
            f"slidebarFlange_{tag}", "slidebarBracket")
        # Outside drop-strap hanging the lower slidebar from the upper bracket OUTSIDE the connecting rod plane!
        trackObstacle(K.box(body, mats.chassis, side * (xConn + 0.068), driverR, sbZ0, 0.045, sbOffsetY * 2 + 0.10,
            0.10), f"slidebarStrap_{tag}", "slidebarStrap")
        K.box(body, mats.chassis, side * (xConn + 0.02), driverR + sbOffsetY + 0.04, sbZ0, 0.14, 0.06, 0.12)
        K.box(body, mats.chassis, side * (xConn + 0.02), driverR - sbOffsetY - 0.02, sbZ0, 0.14, 0.06, 0.12)

        # Expansion link motion trunnion bracket inset at xValve - 0.115 (clears link & pin caps by >= 11 mm!)
        trackObstacle(K.box(body, mats.chassis, side * (xValve - 0.115), 1.54, zLinkPivot, 0.14, 0.54, 0.18),
            f"expLinkBracket_{tag}", "expLinkBracket")
        K.cyl(body, mats.machinedSteel, side * (xValve - 0.042), yLinkPivot, zLinkPivot, 0.036, 0.15,
            12).rotation.z = pi / 2

        # 3. Exact reference pin anchor on middle driving wheel crankpin
        wheelCrankPin = K.anchor(drivers[1].node, f"{text(group.name)}.wheelCrankPin_{tag}", side * xCoupling,
            -crankR * math.sin(quarterOffset), crankR * math.cos(quarterOffset))

        # 4. Full-length Coupling Rod (fixed 4.00 m span)
        couplingRod = K.dynamic(motionGroup, f"{text(group.name)}.couplingRod_{tag}")
        K.box(couplingRod, mats.machinedSteel, 0, 0, 0, 0.048, 0.095, 4.00)
        for bz in [2.00, 0, -2.00]:
            K.cyl(couplingRod, mats.machinedSteel, 0, 0, bz, 0.088, 0.072, 18).rotation.z = pi / 2
            K.cyl(couplingRod, mats.brass, 0, 0.09, bz, 0.026, 0.055, 10)
        couplingMainPin = K.anchor(couplingRod, f"{text(group.name)}.couplingMainPin_{tag}", 0, 0, 0)

        # 5. Main Connecting Rod (fixed connRodLen = 3.22 m)
        connRod = K.dynamic(motionGroup, f"{text(group.name)}.connectingRod_{tag}")
        K.box(connRod, mats.machinedSteel, 0, 0, 0, 0.052, 0.096, connRodLen)
        K.box(connRod, mats.brass, 0, 0, -connRodLen * 0.5, 0.072, 0.155, 0.22)
        K.cyl(connRod, mats.machinedSteel, 0, 0, connRodLen * 0.5, 0.068, 0.074, 16).rotation.z = pi / 2
        connRearPin = K.anchor(connRod, f"{text(group.name)}.connRearPin_{tag}", 0, 0, -connRodLen * 0.5)
        connFrontPin = K.anchor(connRod, f"{text(group.name)}.connFrontPin_{tag}", 0, 0, connRodLen * 0.5)

        # 6. Sliding Crosshead Block + Piston Rod + Rigid Drop Arm (to union link!)
        crosshead = K.dynamic(motionGroup, f"{text(group.name)}.crosshead_{tag}")
        K.box(crosshead, mats.darkSteel, 0, 0, 0, 0.11, sbOffsetY * 2 + 0.02, 0.30)
        K.cyl(crosshead, mats.brass, side * 0.04, 0, 0, 0.055, 0.07, 14).rotation.z = pi / 2
        # Rigid drop-arm extending downward from crosshead to union-link wrist pin at y = -dropArmLen
        K.box(crosshead, mats.darkSteel, side * (xValve - xConn) * 0.5, -dropArmLen * 0.5, 0,
            abs(xValve - xConn) + 0.06, dropArmLen + 0.06, 0.065)
        K.cyl(crosshead, mats.machinedSteel, side * (xValve - xConn), -dropArmLen, 0, 0.030, 0.06,
            12).rotation.z = pi / 2
        pistonRod = K.cyl(crosshead, mats.machinedSteel, 0, 0, 0.72, 0.038, 1.44, 14)
        pistonRod.rotation.x = pi / 2
        crossheadPin = K.anchor(crosshead, f"{text(group.name)}.crossheadPin_{tag}", 0, 0, 0)
        crossheadDropPin = K.anchor(crosshead, f"{text(group.name)}.dropPin_{tag}", side * (xValve - xConn),
            -dropArmLen, 0)

        # 7. B1: Fixed-Length Walschaerts Valve Gear (ZERO rod scaling!)
        # 7a. Fixed Return Crank (L_ret = 0.349285 m) from crankpin to eccentric pin
        returnCrank = K.dynamic(motionGroup, f"{text(group.name)}.returnCrank_{tag}")
        K.box(returnCrank, mats.darkSteel, 0, 0, 0, 0.042, 0.062, L_ret)
        K.cyl(returnCrank, mats.machinedSteel, 0, 0, -L_ret * 0.5, 0.044, 0.06, 12).rotation.z = pi / 2
        K.cyl(returnCrank, mats.machinedSteel, 0, 0, L_ret * 0.5, 0.034, 0.07, 12).rotation.z = pi / 2
        returnCrankEccPin = K.anchor(returnCrank, f"{text(group.name)}.retEccPin_{tag}", 0, 0, L_ret * 0.5)

        # 7b. Fixed Eccentric Rod (L_eccRod = 1.601 m) from eccentric pin to expansion link tail
        eccRod = K.dynamic(motionGroup, f"{text(group.name)}.eccRod_{tag}")
        K.box(eccRod, mats.machinedSteel, 0, 0, 0, 0.032, 0.046, L_eccRod)
        K.cyl(eccRod, mats.machinedSteel, 0, 0, -L_eccRod * 0.5, 0.032, 0.056, 10).rotation.z = pi / 2
        K.cyl(eccRod, mats.machinedSteel, 0, 0, L_eccRod * 0.5, 0.032, 0.056, 10).rotation.z = pi / 2
        eccRodRearPin = K.anchor(eccRod, f"{text(group.name)}.eccRearPin_{tag}", 0, 0, -L_eccRod * 0.5)
        eccRodFrontPin = K.anchor(eccRod, f"{text(group.name)}.eccFrontPin_{tag}", 0, 0, L_eccRod * 0.5)

        # 7c. Rigid Swinging Expansion Link (tail at local y = -rLinkTail = -0.36, die at local y = +rLinkDie = +0.12)
        expLink = K.dynamic(motionGroup, f"{text(group.name)}.expLink_{tag}", side * xValve, yLinkPivot, zLinkPivot)
        linkTotalH = rLinkTail + rLinkDie + 0.10
        K.box(expLink, mats.darkSteel, 0, 0.5 * (rLinkDie - rLinkTail), 0, 0.046, linkTotalH, 0.088)
        K.cyl(expLink, mats.machinedSteel, 0, -rLinkTail, 0, 0.032, 0.068, 10).rotation.z = pi / 2
        K.cyl(expLink, mats.brass, 0, rLinkDie, 0, 0.034, 0.068, 10).rotation.z = pi / 2
        expLinkTailPin = K.anchor(expLink, f"{text(group.name)}.linkTailPin_{tag}", 0, -rLinkTail, 0)
        expLinkDiePin = K.anchor(expLink, f"{text(group.name)}.linkDiePin_{tag}", 0, rLinkDie, 0)

        # 7d. Fixed Radius Rod (L_radRod = 2.21 m) from link die block to combination lever top pin
        radiusRod = K.dynamic(motionGroup, f"{text(group.name)}.radiusRod_{tag}")
        K.box(radiusRod, mats.machinedSteel, 0, 0, 0, 0.030, 0.044, L_radRod)
        K.cyl(radiusRod, mats.machinedSteel, 0, 0, -L_radRod * 0.5, 0.030, 0.056, 10).rotation.z = pi / 2
        K.cyl(radiusRod, mats.machinedSteel, 0, 0, L_radRod * 0.5, 0.030, 0.056, 10).rotation.z = pi / 2
        radRodRearPin = K.anchor(radiusRod, f"{text(group.name)}.radRearPin_{tag}", 0, 0, -L_radRod * 0.5)
        radRodFrontPin = K.anchor(radiusRod, f"{text(group.name)}.radFrontPin_{tag}", 0, 0, L_radRod * 0.5)

        # 7e. Fixed Combination Lever (L_comb = 0.78 m) from top pin to bottom union-link pin + valve stem pin
        combLever = K.dynamic(motionGroup, f"{text(group.name)}.combLever_{tag}")
        K.box(combLever, mats.machinedSteel, 0, 0, 0, 0.032, L_comb, 0.052)
        K.cyl(combLever, mats.machinedSteel, 0, L_comb * 0.5, 0, 0.032, 0.058, 10).rotation.z = pi / 2
        K.cyl(combLever, mats.machinedSteel, 0, -L_comb * 0.5, 0, 0.030, 0.058, 10).rotation.z = pi / 2
        combTopPin = K.anchor(combLever, f"{text(group.name)}.combTopPin_{tag}", 0, L_comb * 0.5, 0)
        combBotPin = K.anchor(combLever, f"{text(group.name)}.combBotPin_{tag}", 0, -L_comb * 0.5, 0)

        # 7f. Fixed Union Link (L_union = 0.59 m) joining crosshead drop arm to combination lever bottom pin
        unionLink = K.dynamic(motionGroup, f"{text(group.name)}.unionLink_{tag}")
        K.box(unionLink, mats.machinedSteel, 0, 0, 0, 0.028, 0.042, L_union)
        K.cyl(unionLink, mats.machinedSteel, 0, 0, -L_union * 0.5, 0.028, 0.054, 10).rotation.z = pi / 2
        K.cyl(unionLink, mats.machinedSteel, 0, 0, L_union * 0.5, 0.028, 0.054, 10).rotation.z = pi / 2
        unionRearPin = K.anchor(unionLink, f"{text(group.name)}.unionRearPin_{tag}", 0, 0, -L_union * 0.5)
        unionFrontPin = K.anchor(unionLink, f"{text(group.name)}.unionFrontPin_{tag}", 0, 0, L_union * 0.5)

        # 7g. Horizontal Valve Spindle sliding into upper steam chest (anchored to combination lever at y = 1.28 m)
        valveSpindle = K.dynamic(motionGroup, f"{text(group.name)}.valveSpindle_{tag}")
        vsRod = K.cyl(valveSpindle, mats.machinedSteel, 0, 0, 0.48, 0.022, 0.96, 10)
        vsRod.rotation.x = pi / 2
        K.box(valveSpindle, mats.darkSteel, -side * (xValve - cylX) * 0.5, 0, 0, abs(xValve - cylX) + 0.04, 0.05, 0.06)

        sideLinkages.append(Obj(side=side, tag=tag, quarterOffset=quarterOffset, wheelCrankPin=wheelCrankPin,
            couplingRod=couplingRod, couplingMainPin=couplingMainPin, connRod=connRod, connRearPin=connRearPin,
            connFrontPin=connFrontPin, crosshead=crosshead, crossheadPin=crossheadPin, returnCrank=returnCrank,
            eccRod=eccRod, expLink=expLink, radiusRod=radiusRod, combLever=combLever, unionLink=unionLink,
            valveSpindle=valveSpindle, pinPairs=[[returnCrankEccPin, eccRodRearPin], [eccRodFrontPin, expLinkTailPin],
            [expLinkDiePin, radRodRearPin], [radRodFrontPin, combTopPin], [combBotPin, unionFrontPin],
            [crossheadDropPin, unionRearPin]]))

    currentWheelPhase = 0

    def setWheelPhase(rad, *_):
        """Drives all 6 spoked drivers, leading pony wheels, coupling rods, main connecting rods,
        crossheads, and exact fixed-length Walschaerts valve gear (0.000 mm stretch & pin error across 360 deg!).
        """
        nonlocal currentWheelPhase
        currentWheelPhase = rad
        for i in range(len(drivers)):
            drivers[i].node.rotation.x = rad
        ponyRad = rad * (driverR / ponyR)
        for i in range(length(frontBogie.wheels)):
            frontBogie.wheels[i].node.rotation.x = ponyRad

        for i in range(len(sideLinkages)):
            L = sideLinkages[i]
            phase = rad + L.quarterOffset
            sinP = math.sin(phase)
            cosP = math.cos(phase)

            # 1. Main crankpin & coupling rod
            yPin = driverR - crankR * sinP
            zPin = bogieRearZ + crankR * cosP
            L.couplingRod.position.set(L.side * xCoupling, yPin, zPin)
            L.couplingRod.rotation.set(0, 0, 0)

            # 2. Crosshead & fixed main connecting rod
            dy = driverR - yPin
            dz = math.sqrt(max(1e-6, connRodLen * connRodLen - dy * dy))
            zCh = zPin + dz
            L.crosshead.position.set(L.side * xConn, driverR, zCh)
            L.connRod.position.set(L.side * xConn, 0.5 * (yPin + driverR), 0.5 * (zPin + zCh))
            L.connRod.rotation.set(-math.atan2(driverR - yPin, zCh - zPin), 0, 0)

            # 3. B1: Eccentric pin 90 deg behind crankpin about axle at radius 0.14 m + fixed return crank (0.349 m)
            eccAngle = phase - pi / 2
            yEcc = driverR - rEcc * math.sin(eccAngle)
            zEcc = bogieRearZ + rEcc * math.cos(eccAngle)
            L.returnCrank.position.set(L.side * xValve, 0.5 * (yPin + yEcc), 0.5 * (zPin + zEcc))
            L.returnCrank.rotation.set(-math.atan2(yEcc - yPin, zEcc - zPin), 0, 0)

            # 4. B1: Exact circle intersection for fixed eccentric rod (1.601 m) & expansion link tail (0.36 m)
            yTail, zTail = take(intersectCircles2D(yEcc, zEcc, L_eccRod, yLinkPivot, zLinkPivot, rLinkTail, 1), 2)
            # Link local -Y (0, -rLinkTail, 0) rotated by Rx(linkAngle) -> y' = -rLinkTail*cos(a), z' = -rLinkTail*sin(a)
            # So sin(a) = -(zTail - zLinkPivot) / rLinkTail, cos(a) = (yLinkPivot - yTail) / rLinkTail!
            linkAngle = math.atan2(-float(zTail - zLinkPivot), yLinkPivot - yTail)
            L.expLink.rotation.set(linkAngle, 0, 0)

            L.eccRod.position.set(L.side * xValve, 0.5 * (yEcc + yTail), 0.5 * (zEcc + zTail))
            L.eccRod.rotation.set(-math.atan2(yTail - yEcc, zTail - zEcc), 0, 0)

            # 5. B1: Fixed radius rod (2.21 m) from expansion link die (local y = +rLinkDie) to combination lever top pin
            # Local (0, +rLinkDie, 0) under Rx(linkAngle) -> y' = +rLinkDie*cos(a), z' = +rLinkDie*sin(a)
            yDie = yLinkPivot + rLinkDie * math.cos(linkAngle)
            zDie = zLinkPivot + rLinkDie * math.sin(linkAngle)
            dyR = yValveTop - yDie
            zTop = zDie + math.sqrt(max(1e-6, L_radRod * L_radRod - dyR * dyR))
            L.radiusRod.position.set(L.side * xValve, 0.5 * (yDie + yValveTop), 0.5 * (zDie + zTop))
            L.radiusRod.rotation.set(-math.atan2(yValveTop - yDie, zTop - zDie), 0, 0)

            # 6. B1: Exact circle intersection for fixed combination lever (0.78 m) & fixed union link (0.59 m)
            yBot, zBot = take(intersectCircles2D(yValveTop, zTop, L_comb, yDrop, zCh, L_union, -1), 2)
            # Combination lever local +Y -> (yTop - yBot, zTop - zBot); Rx(a) maps (0, +1, 0) -> (0, cos a, sin a)
            combAngle = math.atan2(zTop - zBot, yValveTop - yBot)
            L.combLever.position.set(L.side * xValve, 0.5 * (yValveTop + yBot), 0.5 * (zTop + zBot))
            L.combLever.rotation.set(combAngle, 0, 0)

            L.unionLink.position.set(L.side * xValve, 0.5 * (yDrop + yBot), 0.5 * (zCh + zBot))
            L.unionLink.rotation.set(-math.atan2(yBot - yDrop, zBot - zCh), 0, 0)

            # 7. Valve spindle anchored along upper combination lever (y = driverR + 0.42 = 1.27 m)
            spindleFrac = div(yValveTop - (driverR + 0.42), L_comb)
            zSpindle = lerp(zTop, zBot, spindleFrac)
            L.valveSpindle.position.set(L.side * cylX, driverR + 0.42, zSpindle)

    # ── B7: Soft Camera-Facing Volumetric Smoke & Cylinder Steam Particles (World-Space Track History) ──
    chimneyTop = K.anchor(body, f"{text(group.name)}.chimneyTop", 0, stackTopY + 0.02, 4.18)
    plumeGroup = K.dynamic(body, f"{text(group.name)}.steamPlume")
    plumeGroup.userData.nxNoCollide = True
    plumeGroup.userData.nxAtmospheric = True

    CHIMNEY_PUFFS = 60
    CYL_PUFFS = 18
    quadGeo = T.PlaneGeometry(1, 1)

    chimneyPuffs = []
    for i in range(CHIMNEY_PUFFS):
        mat = createSoftSmokeMaterial("trainSmokePuff", "#E4E7EC", i + 1)
        m = K.mesh(plumeGroup, quadGeo, mat, 0, stackTopY + 0.1, 4.18)
        m.name = f"{text(group.name)}.smoke_{i}"
        m.frustumCulled = False
        assign(m.userData, Obj(nxAtmospheric=True, nxOpen="smoke", nxNoCollide=True, nxNoShadow=True, nxShadowSet=True,
            nxNoBake=True, nxNoOcclude=True))
        m.renderOrder = 42
        chimneyPuffs.append(Obj(mesh=m, mat=mat, seed=i + 1))

    cylPuffs = []
    for i in range(CYL_PUFFS):
        mat = createSoftSmokeMaterial("trainSteamPuff", "#F5F8FC", 100 + i)
        side = 1 if i % 2 == 0 else -1
        m = K.mesh(plumeGroup, quadGeo, mat, side * (cylX + 0.25), driverR - 0.25, cylZ)
        m.name = f"{text(group.name)}.cylSteam_{i}"
        m.frustumCulled = False
        assign(m.userData, Obj(nxAtmospheric=True, nxOpen="smoke", nxNoCollide=True, nxNoShadow=True, nxShadowSet=True,
            nxNoBake=True, nxNoOcclude=True))
        m.renderOrder = 43
        cylPuffs.append(Obj(mesh=m, mat=mat, side=side, slot=i >> 1, seed=100 + i))

    _emitSample = Obj(s=0, pos=T.Vector3(), groundPos=T.Vector3(), tangent=T.Vector3(), normal=T.Vector3(),
        binormal=T.Vector3(), wirePos=T.Vector3())
    _wPuff = T.Vector3()

    def setSteam(t, opts=undefined, *_):
        """B7: 100% pure function of `t` with world-space birth points from `sampleRailway(track, s(t - age))`
        and world-space wind drift, zero per-frame GC, bit-exact across any seek order!
        """
        speed, throttle, wind, wheelPhase, track, carMatrixWorldInv, sampleCenterS = fields(opts, speed=8,
            throttle=0.75, wind=[1.4, 0, -0.6], wheelPhase=None, track=None, carMatrixWorldInv=None, sampleCenterS=None)
        v = max(0, speed if is_finite(speed) else 0)
        th = clamp(throttle if is_finite(throttle) else 0.75, 0, 1)
        wx = at(wind, 0) or 0 if isinstance(wind, list) else get(wind, "x") or 0
        wy = at(wind, 1) or 0 if isinstance(wind, list) else get(wind, "y") or 0
        wz = at(wind, 2) or 0 if isinstance(wind, list) else get(wind, "z") or 0
        useWorldTrack = bool(track and carMatrixWorldInv and callable(sampleCenterS))

        phase = wheelPhase if is_finite(wheelPhase) else currentWheelPhase
        chuffPhase = div(4 * phase, tau) + t * 1.4
        lifetime = 3.6
        baseY = stackTopY + 0.06
        baseZ = 4.18

        for i in range(CHIMNEY_PUFFS):
            puff = chimneyPuffs[i]
            rawPhase = rem(t / lifetime + i / CHIMNEY_PUFFS, 1)
            u = rawPhase + 1 if rawPhase < 0 else rawPhase
            age = u * lifetime
            emitId = math.floor(t / lifetime + i / CHIMNEY_PUFFS)
            h1 = hash2(emitId, puff.seed, 17)
            h2 = hash2(emitId, puff.seed, 53)
            h3 = hash2(emitId, puff.seed, 97)

            birthChuff = chuffPhase - age * max(1.4, div(4 * v, tau * driverR))
            chuffPulse = 0.55 + 0.45 * (0.5 + 0.5 * math.cos(tau * birthChuff)) ** 2
            intensity = clamp(0.28 + 0.72 * th, 0.25, 1.0) * chuffPulse

            jetRise = (1.65 + 1.35 * intensity) * power(age, 0.70)
            curlAngle = age * 2.1 + h1 * tau
            curlAmp = 0.16 + 0.68 * power(u, 0.85)

            if useWorldTrack:
                sEmit = sampleCenterS(t - age) + baseZ
                sampleRailway(track, sEmit, _emitSample)
                # Birth point at exact world chimney rim at t - age, then world-space rise + world-space wind!
                _wPuff.set(_emitSample.pos.x + _emitSample.normal.x * baseY + wx * age * 0.78 + math.cos(curlAngle)
                    * curlAmp * (0.45 + 0.75 * h2), _emitSample.pos.y + _emitSample.normal.y * baseY + jetRise + wy
                    * age + math.sin(curlAngle * 0.9) * 0.30 * u, _emitSample.pos.z + _emitSample.normal.z * baseY + wz
                    * age * 0.78 + math.sin(curlAngle) * curlAmp * (0.45 + 0.75 * h3))
                _wPuff.applyMatrix4(carMatrixWorldInv)
                puff.mesh.position.copy(_wPuff)
            else:
                dragTau = 0.42
                trailBack = v * (age - dragTau * (1 - math.exp(-age / dragTau)))
                puff.mesh.position.set(wx * age * 0.72 + math.cos(curlAngle) * curlAmp * (0.45 + 0.75 * h2),
                    baseY + jetRise + wy * age + math.sin(curlAngle * 0.9) * 0.30 * u, baseZ - trailBack + wz * age
                    * 0.65 + (h3 - 0.5) * 0.55 * u)

            r = (0.42 + 2.35 * power(u, 0.68)) * (0.80 + 0.42 * h1) * (0.78 + 0.32 * intensity)
            sootMix = math.exp(-age * 1.1) * (0.42 + 0.36 * th)
            luma = lerp(0.95, 0.32, sootMix)
            puff.mat.uniforms.uColor.value.setRGB(luma * 1.01, luma, luma * 0.99)
            puff.mat.uniforms.uSize.value = r
            puff.mat.uniforms.uSpin.value = h1 * tau + age * (0.35 - 0.7 * h2)
            fadeIn = clamp(u / 0.05, 0, 1)
            fadeOut = power(1 - u, 1.55)
            op = clamp(fadeIn * fadeOut * (0.34 + 0.24 * intensity), 0, 0.58)
            puff.mat.uniforms.uOpacity.value = op
            puff.mesh.visible = op > 0.012

        cylLife = 1.25
        cylStrength = clamp((0.25 + 0.65 * th) * math.exp(-v / 14), 0.10, 1.0)
        for i in range(CYL_PUFFS):
            cp = cylPuffs[i]
            sideOffset = 0.25 if cp.side < 0 else 0
            raw = rem(t / cylLife + cp.slot / (CYL_PUFFS / 2) + sideOffset, 1)
            u = raw + 1 if raw < 0 else raw
            age = u * cylLife
            h1 = hash2(cp.slot, cp.seed, 19)
            h2 = hash2(cp.slot, cp.seed, 71)

            jetOut = cp.side * (0.36 + 1.45 * power(u, 0.72))
            jetUp = -0.32 + 0.52 * power(u, 0.9) + (h1 - 0.5) * 0.14 * u

            if useWorldTrack:
                sEmit = sampleCenterS(t - age) + cylZ
                sampleRailway(track, sEmit, _emitSample)
                lat = cp.side * cylX + jetOut
                hgt = driverR + jetUp
                _wPuff.set(_emitSample.pos.x + _emitSample.binormal.x * lat + _emitSample.normal.x * hgt + wx * age
                    * 0.45, _emitSample.pos.y + _emitSample.binormal.y * lat + _emitSample.normal.y * hgt + wy * age
                    * 0.45, _emitSample.pos.z + _emitSample.binormal.z * lat + _emitSample.normal.z * hgt + wz * age
                    * 0.45)
                _wPuff.applyMatrix4(carMatrixWorldInv)
                cp.mesh.position.copy(_wPuff)
            else:
                cp.mesh.position.set(cp.side * cylX + jetOut + wx * age * 0.35, driverR + jetUp,
                    cylZ - v * age * 0.60 + wz * age * 0.35 + (h2 - 0.5) * 0.18 * u)

            cp.mat.uniforms.uSize.value = (0.26 + 0.96 * power(u, 0.68)) * (0.85 + 0.28 * h1)
            cp.mat.uniforms.uSpin.value = h2 * tau + age * 0.6 * cp.side
            op = clamp(clamp(u / 0.08, 0, 1) * power(1 - u, 1.7) * 0.44 * cylStrength, 0, 0.48)
            cp.mat.uniforms.uOpacity.value = op
            cp.mesh.visible = op > 0.012

    setWheelPhase(0)
    setSteam(1.2, Obj(speed=6, throttle=0.7))

    anchors = Obj(bogieFront=K.anchor(group, f"{text(group.name)}.bogieFront", 0, 0, bogieFrontZ),
        bogieRear=K.anchor(group, f"{text(group.name)}.bogieRear", 0, 0, bogieRearZ), couplerFront=K.anchor(body,
        f"{text(group.name)}.couplerFront", 0, 1.05, halfLen), couplerRear=K.anchor(body,
        f"{text(group.name)}.couplerRear", 0, 1.05, -halfLen), doorL=K.anchor(body, f"{text(group.name)}.doorL",
        cabW * 0.5, cabFloorY, cabZ0 + 0.16), doorR=K.anchor(body, f"{text(group.name)}.doorR", -cabW * 0.5, cabFloorY,
        cabZ0 + 0.16), stepL=K.anchor(body, f"{text(group.name)}.stepL", 1.38, 0.72, cabZ0 + 0.14), stepR=K.anchor(body,
        f"{text(group.name)}.stepR", -1.38, 0.72, cabZ0 + 0.14), cabSeat=K.anchor(body, f"{text(group.name)}.cabSeat",
        -0.96, cabFloorY + 0.48, cabZc - 0.18), seats=[K.anchor(body, f"{text(group.name)}.seat_engineer", -0.96,
        cabFloorY + 0.48, cabZc - 0.18), K.anchor(body, f"{text(group.name)}.seat_fireman", 0.96, cabFloorY + 0.48,
        cabZc - 0.18)], pantographTip=None, chimneyTop=chimneyTop, cylinders=cylinderAnchors)

    group.userData.bodyNode = body
    group.userData.buffers = Obj(front=frontBuffers, rear=rearBuffers)
    group.userData.bogies = Obj(front=frontBogie, rear=Obj(node=driverGroup, wheels=drivers, wheelRadius=driverR,
        wheelbase=4.0, z=bogieRearZ, rigid=True), frontZ=bogieFrontZ, rearZ=bogieRearZ,
        spacing=bogieFrontZ - bogieRearZ)
    group.userData.steamLinkages = sideLinkages
    group.userData.steamBodyObstacles = steamBodyObstacles

    variant = TRAIN_VARIANTS["roof.steam_locomotive_460"]
    tagFurniture(group, merge(Obj(id=group.name, kind="train", grounded=True, solids=[solidBox("loco", 0, 2.15, 0, 3.04,
        4.30, 11.8)]), bodySpec(group, variant), com="measured"))

    K.applyShadowDefaults(group)
    def setDoorsOpen(*_):
        pass
    def setPantographHeight(*_):
        pass
    return expose(group, Obj(setWheelPhase=setWheelPhase, setSteam=setSteam, setDoorsOpen=setDoorsOpen,
        setPantographHeight=setPantographHeight), anchors, Obj(kind="steam_locomotive", variantId=variant.id,
        gauge=gauge, minCurveRadius=60, coupledLength=coupledLen, bodyLength=11.4, driverRadius=driverR,
        ponyRadius=ponyR, bogieFrontZ=bogieFrontZ, bogieRearZ=bogieRearZ, hasPantograph=False, hasSteam=True))

# ── 2. Coal & Water Tender (B5, B10) ─────────────────────────────────────────
def createCoalTender(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    gauge, livery, x, y, z, yaw, name = fields(opts, gauge=STANDARD_GAUGE, livery="brunswick_green", x=0, y=0, z=0,
        yaw=0, name=undefined)

    mats = getTrainMaterials(K)
    halfRail = gaugeHalfRail(gauge)
    group = seat(K.anchor(parent, uid("CoalTender", name)), Obj(x=x, y=y, z=z, yaw=yaw))
    body = K.dynamic(group, f"{text(group.name)}.body")
    liveryMat = mats.bufferRed if livery == "crimson" else mats.boiler if livery == "black" else mats.locoGreen

    coupledLen = 7.40
    halfLen = coupledLen * 0.5
    bodyLen = 6.60
    bodyW = 2.84
    bogieFrontZ = 1.85
    bogieRearZ = -1.85
    wheelR = 0.48

    K.box(body, mats.chassis, 0, 1.12, 0, bodyW, 0.34, bodyLen)
    frontBuffers = buildBuffersAndCoupler(K, body, mats, Obj(endZ=bodyLen * 0.5, dirZ=1, beamY=1.05, width=bodyW,
        redBeam=True, namePrefix=f"{text(group.name)}.buf"))
    rearBuffers = buildBuffersAndCoupler(K, body, mats, Obj(endZ=-bodyLen * 0.5, dirZ=-1, beamY=1.05, width=bodyW,
        redBeam=True, namePrefix=f"{text(group.name)}.buf"))

    K.box(body, liveryMat, 0, 2.02, -0.10, bodyW - 0.08, 1.58, bodyLen - 0.36)
    K.box(body, liveryMat, 0, 2.86, -0.10, bodyW + 0.06, 0.16, bodyLen - 0.24)

    for side in [-1, 1]:
        K.box(body, mats.brass, side * (bodyW * 0.5 - 0.03), 2.02, -0.10, 0.025, 0.05, bodyLen - 0.46)
        # B10: Tender grab rails mounted on top/mid/bottom stanchions anchored solidly into tank side!
        rhX = side * (bodyW * 0.5 + 0.03)
        rhZ = bodyLen * 0.5 - 0.34
        K.rod(body, mats.brass, [rhX, 1.35, rhZ], [rhX, 2.75, rhZ], 0.018, 8)
        for ry in [1.40, 2.05, 2.70]:
            K.rod(body, mats.brass, [rhX, ry, rhZ], [side * (bodyW * 0.5 - 0.08), ry, rhZ], 0.015, 8)
        # B10: Boarding step hung by twin vertical steel hanger straps from underframe!
        K.box(body, mats.darkSteel, side * 1.32, 0.72, bodyLen * 0.5 - 0.26, 0.26, 0.05, 0.44)
        for dz in [-0.16, 0.16]:
            K.box(body, mats.chassis, side * 1.32, 0.88, bodyLen * 0.5 - 0.26 + dz, 0.05, 0.36, 0.05)

    # Rear water filler hatch, ladder anchored solidly into rear tank wall, & B10 bracketed tail lamp!
    K.cyl(body, mats.darkSteel, 0, 2.98, -2.55, 0.34, 0.22, 20)
    rearTankZ = -0.10 - (bodyLen - 0.36) * 0.5  # -3.22
    for lx in [-0.22, 0.22]:
        K.rod(body, mats.darkSteel, [lx, 1.22, rearTankZ - 0.06], [lx, 2.92, rearTankZ - 0.06], 0.016, 8)
        # Ladder stand-off brackets into tank wall (B10!)
        for ly in [1.48, 2.12, 2.76]:
            K.rod(body, mats.darkSteel, [lx, ly, rearTankZ - 0.06], [lx, ly, rearTankZ + 0.04], 0.014, 6)
    for r in range(5):
        K.rod(body, mats.darkSteel, [-0.22, 1.48 + r * 0.32, rearTankZ - 0.06], [0.22, 1.48 + r * 0.32,
            rearTankZ - 0.06], 0.014, 6)
    # B10: Tail lamp on solid steel mounting bracket attached directly to rear tank wall
    K.box(body, mats.chassis, 0.85, 1.56, rearTankZ - 0.05, 0.14, 0.14, 0.18)
    K.cyl(body, mats.taillampGlow, 0.85, 1.56, rearTankZ - 0.15, 0.09, 0.06, 14).rotation.x = pi / 2

    coalGeo = T.SphereGeometry(1, 22, 16)
    cPos = coalGeo.attributes.position
    for i in irange(cPos.count):
        vx = cPos.getX(i)
        vy = cPos.getY(i)
        vz = cPos.getZ(i)
        lump = 0.88 + 0.24 * smoothNoise2(vx * 0.5 + 0.5, vz * 0.5 + 0.5, 9, 9, 19)
        py = vy * 0.18 if vy < 0 else vy * 0.56 * lump
        cPos.setXYZ(i, vx * 1.18 * lump, py, vz * 2.15 * lump)
    coalGeo.computeVertexNormals()
    K.ensureOutward(coalGeo)
    K.solid(K.mesh(body, coalGeo, mats.coal, 0, 2.84, 0.65)).name = f"{text(group.name)}.coalMound"

    # B10: Twin archbar bogies with kingpin bolster reaching y = 1.02 cleanly into chassis underframe!
    frontBogie = buildStandardBogie(K, group, mats, Obj(z=bogieFrontZ, wheelRadius=wheelR, wheelbase=1.80,
        halfRail=halfRail, style="archbar", bolsterTopY=1.04, name=f"{text(group.name)}.bogieFront"))
    rearBogie = buildStandardBogie(K, group, mats, Obj(z=bogieRearZ, wheelRadius=wheelR, wheelbase=1.80,
        halfRail=halfRail, style="archbar", bolsterTopY=1.04, name=f"{text(group.name)}.bogieRear"))

    def setWheelPhase(rad, *_):
        for b in [frontBogie, rearBogie]:
            for w in b.wheels:
                w.node.rotation.x = rad

    anchors = Obj(bogieFront=K.anchor(group, f"{text(group.name)}.bogieFrontAnchor", 0, 0, bogieFrontZ),
        bogieRear=K.anchor(group, f"{text(group.name)}.bogieRearAnchor", 0, 0, bogieRearZ), couplerFront=K.anchor(body,
        f"{text(group.name)}.couplerFront", 0, 1.05, halfLen), couplerRear=K.anchor(body,
        f"{text(group.name)}.couplerRear", 0, 1.05, -halfLen), doorL=K.anchor(body, f"{text(group.name)}.doorL",
        bodyW * 0.5, 1.60, bodyLen * 0.5 - 0.26), doorR=K.anchor(body, f"{text(group.name)}.doorR", -bodyW * 0.5, 1.60,
        bodyLen * 0.5 - 0.26), stepL=K.anchor(body, f"{text(group.name)}.stepL", 1.32, 0.72, bodyLen * 0.5 - 0.26),
        stepR=K.anchor(body, f"{text(group.name)}.stepR", -1.32, 0.72, bodyLen * 0.5 - 0.26), cabSeat=K.anchor(body,
        f"{text(group.name)}.cabSeat", 0, 1.65, bodyLen * 0.5 - 0.35), seats=[], pantographTip=None, chimneyTop=None,
        cylinders=[])

    group.userData.bodyNode = body
    group.userData.buffers = Obj(front=frontBuffers, rear=rearBuffers)
    group.userData.bogies = Obj(front=frontBogie, rear=rearBogie, frontZ=bogieFrontZ, rearZ=bogieRearZ,
        spacing=bogieFrontZ - bogieRearZ)

    variant = TRAIN_VARIANTS["roof.coal_tender_archbar"]
    tagFurniture(group, merge(Obj(id=group.name, kind="train", grounded=True, solids=[solidBox("tender", 0, 1.65, 0,
        2.92, 3.32, 6.8)]), bodySpec(group, variant), com="measured"))

    K.applyShadowDefaults(group)
    def setDoorsOpen(*_):
        pass
    def setPantographHeight(*_):
        pass
    return expose(group, Obj(setWheelPhase=setWheelPhase, setDoorsOpen=setDoorsOpen,
        setPantographHeight=setPantographHeight), anchors, Obj(kind="coal_tender", variantId=variant.id, gauge=gauge,
        coupledLength=coupledLen, bodyLength=bodyLen, wheelRadius=wheelR, bogieFrontZ=bogieFrontZ,
        bogieRearZ=bogieRearZ, hasPantograph=False, hasSteam=False))

# ── 3. Modern Aerodynamic Electric EMU Car (B8, B9, B10, B11, B17) ───────────
def sampleEmuNoseRing(u, hw, floorY, roofY, ringSegs=24):
    """Evaluates a smooth 24-point superellipse ring at normalized station `u` in [0, 1] along the EMU nose.
    Used for BOTH the nose hull AND conformal windscreen / cab windows / livery stripe / headlamp pods (B9)!
    """
    # Smooth C2 aerodynamic taper profile along u in [0, 1]
    sW = 1 - 0.68 * power(u, 1.75)
    w = hw * sW
    yBot = lerp(floorY - 0.24, 0.72, power(u, 0.85))
    yTop = lerp(roofY + 0.04, 1.24, power(u, 1.38))
    yMid = 0.5 * (yBot + yTop)
    yHalf = max(0.18, 0.5 * (yTop - yBot))
    # Superellipse exponent blends seamlessly from chamfered body profile (p=8.0) to sleek bullet nose (p=2.2)
    exp = lerp(8.0, 2.2, power(u, 0.55))
    invExp = div(2, exp)

    pts = []
    for j in irange(ringSegs):
        # theta = 0 at top center (+Y), clockwise around +X -> bottom -> -X
        th = div(j, ringSegs) * tau
        sn = math.sin(th)
        cs = math.cos(th)
        lx = sign(sn) * power(abs(sn), invExp) * w
        ly = yMid + sign(cs) * power(abs(cs), invExp) * yHalf
        pts.append([lx, ly])
    return pts

def buildConformalNosePatch(K, opts):
    """B9: Builds a 100% closed watertight 2-manifold conformal patch directly from the EMU nose's
    own parametric `(u, theta)` surface, offset outward by `outOffset` (8-12 mm) and embedded
    inward by `-embedIn` (6 mm) so it hugs the sculpted nose with ZERO floating edges or clipping!
    """
    zStart, dirZ, noseLen, hw, floorY, roofY, u0, u1, th0, th1, nu, nth, outOffset, embedIn = fields(opts,
        zStart=undefined, dirZ=undefined, noseLen=undefined, hw=undefined, floorY=undefined, roofY=undefined,
        u0=undefined, u1=undefined, th0=undefined, th1=undefined, nu=6, nth=10, outOffset=0.011, embedIn=0.008)
    def samplePt(u, th, radShift):
        sW = 1 - 0.68 * power(u, 1.75)
        w = hw * sW
        yBot = lerp(floorY - 0.24, 0.72, power(u, 0.85))
        yTop = lerp(roofY + 0.04, 1.24, power(u, 1.38))
        yMid = 0.5 * (yBot + yTop)
        yHalf = max(0.18, 0.5 * (yTop - yBot))
        exp = lerp(8.0, 2.2, power(u, 0.55))
        invExp = div(2, exp)
        sn = math.sin(th)
        cs = math.cos(th)
        lx = sign(sn) * power(abs(sn), invExp) * w
        ly = yMid + sign(cs) * power(abs(cs), invExp) * yHalf
        lz = zStart + dirZ * u * noseLen
        # Approximate outward surface normal (radial in XY + forward along nose slope)
        nx = sn
        ny = cs
        nz = dirZ * 0.42 * (0.3 + 0.7 * u)
        nLen = got if truthy(got := math.hypot(nx, ny, nz)) else 1
        return [lx + nx / nLen * radShift, ly + ny / nLen * radShift, lz + nz / nLen * radShift]

    cols = nth + 1
    rows = nu + 1
    verts = []
    uvs = []
    idx = []

    def pushLayer(radShift):
        base = whole(len(verts) / 3)
        for i in irange(rows):
            u = lerp(u0, u1, div(i, nu))
            for j in irange(cols):
                th = lerp(th0, th1, div(j, nth))
                p = samplePt(u, th, radShift)
                verts.extend([p[0], p[1], p[2]])
                uvs.extend([div(j, nth), div(i, nu)])
        return base

    outer = pushLayer(outOffset)
    inner = pushLayer(-embedIn)

    for i in irange(nu):
        for j in irange(nth):
            a = i * cols + j
            b = (i + 1) * cols + j
            c = b + 1
            d = a + 1
            idx.extend([outer + a, outer + b, outer + c, outer + a, outer + c, outer + d])
            idx.extend([inner + a, inner + c, inner + b, inner + a, inner + d, inner + c])
    # Stitch all 4 perimeter rims closed for 100% watertight 2-manifold
    for j in irange(nth):
        t0 = j
        t1 = j + 1
        b0 = nu * cols + j
        b1 = b0 + 1
        idx.extend([outer + t0, outer + t1, inner + t1, outer + t0, inner + t1, inner + t0])
        idx.extend([outer + b0, inner + b1, outer + b1, outer + b0, inner + b0, inner + b1])
    for i in irange(nu):
        l0 = i * cols
        l1 = (i + 1) * cols
        r0 = l0 + nth
        r1 = l1 + nth
        idx.extend([outer + l0, inner + l1, outer + l1, outer + l0, inner + l0, inner + l1])
        idx.extend([outer + r0, outer + r1, inner + r1, outer + r0, inner + r1, inner + r0])

    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(verts, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(idx)
    K.ensureOutward(geo)
    return geo

def createElectricTrain(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    carRole, accent, pantograph, gauge, wireHeight, x, y, z, yaw, name = fields(opts, carRole="lead", accent="crimson",
        pantograph=undefined, gauge=STANDARD_GAUGE, wireHeight=5.20, x=0, y=0, z=0, yaw=0, name=undefined)
    if pantograph is undefined:
        pantograph = carRole != "tail"

    mats = getTrainMaterials(K)
    accentMat = mats.emuCobalt if accent == "cobalt" else mats.emuCrimson
    halfRail = gaugeHalfRail(gauge)
    group = seat(K.anchor(parent, uid(f"ElectricEMU_{text(carRole)}", name)), Obj(x=x, y=y, z=z, yaw=yaw))
    body = K.dynamic(group, f"{text(group.name)}.body")

    coupledLen = 15.60
    halfLen = coupledLen * 0.5
    bodyW = 3.00
    hw = bodyW * 0.5
    floorY = 1.18
    roofY = 3.84
    bogieFrontZ = 5.10
    bogieRearZ = -5.10
    wheelR = 0.45

    isLead = carRole == "lead"
    isTail = carRole == "tail"
    zBack = -5.05 if isTail else -7.45
    zFront = 5.05 if isLead else 7.45
    mainLen = zFront - zBack
    mainZc = (zFront + zBack) * 0.5

    # Underframe & equipment bay
    K.box(body, mats.chassis, 0, floorY - 0.14, mainZc, bodyW - 0.16, 0.30, mainLen)
    K.box(body, mats.darkSteel, 0, 0.74, 0, bodyW - 0.36, 0.56, 5.4)

    # Floor deck + arched aluminum roof crown
    K.box(body, mats.interiorWood, 0, floorY + 0.04, mainZc, bodyW - 0.14, 0.10, mainLen)
    roofArch = T.Shape()
    roofArch.moveTo(-hw, 0)
    roofArch.lineTo(-hw + 0.24, 0.28)
    roofArch.lineTo(hw - 0.24, 0.28)
    roofArch.lineTo(hw, 0)
    roofArch.closePath()
    roofGeo = T.ExtrudeGeometry(roofArch, Obj(depth=mainLen, bevelEnabled=False))
    roofGeo.translate(0, 0, -mainLen * 0.5)
    K.ensureOutward(roofGeo)
    K.solid(K.mesh(body, roofGeo, mats.emuSilver, 0, roofY - 0.24, mainZc))

    # B11: Move HVAC roof unit cleanly clear of the pantograph (`z = -1.0` on lead, `z = +3.2` on intermediate/tail!)
    hvacZ = -1.0 if isLead else 3.2
    K.roundedBox(body, mats.darkSteel, 0, roofY + 0.12, hvacZ, 1.72, 0.24, 3.0, Obj(radius=0.06, segments=2))

    if not isLead:
        K.box(body, mats.emuSilver, 0, (floorY + roofY) * 0.5, zFront - 0.08, bodyW - 0.06, roofY - floorY - 0.12, 0.16)
        buildBuffersAndCoupler(K, body, mats, Obj(endZ=zFront, dirZ=1, beamY=1.05, width=bodyW - 0.2, automatic=True))
    if not isTail:
        K.box(body, mats.emuSilver, 0, (floorY + roofY) * 0.5, zBack + 0.08, bodyW - 0.06, roofY - floorY - 0.12, 0.16)
        buildBuffersAndCoupler(K, body, mats, Obj(endZ=zBack, dirZ=-1, beamY=1.05, width=bodyW - 0.2, automatic=True))

    # B9: Smooth 24-point x 10-station sculpted aerodynamic EMU nose + conformal windscreen, side glass, stripe & lamps!
    def buildAeroNose(dirZ):
        zStart = zFront if dirZ > 0 else zBack
        noseLen = 2.55
        RING_PTS = 24
        STATIONS = 10
        verts = []
        uvs = []
        idx = []

        for i in range(STATIONS):
            u = div(i, STATIONS - 1)
            sz = zStart + dirZ * u * noseLen
            ring = sampleEmuNoseRing(u, hw, floorY, roofY, RING_PTS)
            for j in range(RING_PTS):
                verts.extend([ring[j][0], ring[j][1], sz])
                uvs.extend([div(j, RING_PTS), u])
        for i in range(STATIONS - 1):
            r0 = i * RING_PTS
            r1 = (i + 1) * RING_PTS
            for j in range(RING_PTS):
                jn = (j + 1) % RING_PTS
                if dirZ > 0:
                    idx.extend([r0 + j, r1 + j, r1 + jn, r0 + j, r1 + jn, r0 + jn])
                else:
                    idx.extend([r0 + j, r1 + jn, r1 + j, r0 + j, r0 + jn, r1 + jn])
        def capRing(ringStart, flip):
            cx = 0
            cy = 0
            cz = 0
            for j in range(RING_PTS):
                cx += verts[(ringStart + j) * 3]
                cy += verts[(ringStart + j) * 3 + 1]
                cz += verts[(ringStart + j) * 3 + 2]
            cIdx = whole(len(verts) / 3)
            verts.extend([cx / RING_PTS, cy / RING_PTS, cz / RING_PTS])
            uvs.extend([0.5, 0.5])
            for j in range(RING_PTS):
                jn = (j + 1) % RING_PTS
                if flip:
                    idx.extend([cIdx, ringStart + jn, ringStart + j])
                else:
                    idx.extend([cIdx, ringStart + j, ringStart + jn])
        capRing(0, dirZ < 0)
        capRing((STATIONS - 1) * RING_PTS, dirZ > 0)

        nGeo = T.BufferGeometry()
        nGeo.setAttribute("position", T.Float32BufferAttribute(verts, 3))
        nGeo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
        nGeo.setIndex(idx)
        K.ensureOutward(nGeo)
        K.solid(K.mesh(body, nGeo, mats.emuSilver)).name = f"{text(group.name)}.nose_{"F" if dirZ > 0 else "R"}"

        baseCfg = Obj(zStart=zStart, dirZ=dirZ, noseLen=noseLen, hw=hw, floorY=floorY, roofY=roofY)

        # 1. Conformal wrap-around panoramic cab windscreen (hugs nose slope 10 mm proud, 0 floating corners!)
        wsGeo = buildConformalNosePatch(K, merge(baseCfg, u0=0.16, u1=0.60, th0=-0.92, th1=0.92, nu=6, nth=12,
            outOffset=0.012, embedIn=0.012))
        K.solid(K.mesh(body, wsGeo,
            mats.emuWindowBand)).name = f"{text(group.name)}.windscreen_{"F" if dirZ > 0 else "R"}"

        # 2. Conformal wrap-around side cab windows seamlessly continuing the window band
        for side in [-1, 1]:
            thA = 1.02 if side > 0 else -1.52
            thB = 1.52 if side > 0 else -1.02
            sideCabGeo = buildConformalNosePatch(K, merge(baseCfg, u0=0.02, u1=0.34, th0=thA, th1=thB, nu=4, nth=6,
                outOffset=0.010, embedIn=0.012))
            K.solid(K.mesh(body, sideCabGeo, mats.emuWindowBand))

        # 3. Conformal sleek tapered crimson/cobalt aero livery band ending cleanly below side cab window sill (th = +/-1.56 vs window +/-1.52)!
        for side in [-1, 1]:
            thA = 1.56 if side > 0 else -1.94
            thB = 1.94 if side > 0 else -1.56
            stripeGeo = buildConformalNosePatch(K, merge(baseCfg, u0=0.00, u1=0.92, th0=thA, th1=thB, nu=12, nth=5,
                outOffset=0.010, embedIn=0.010))
            K.solid(K.mesh(body, stripeGeo, accentMat))
        # Conformal nose front belt accent connecting both cheek stripes across the tip
        tipBandGeo = buildConformalNosePatch(K, merge(baseCfg, u0=0.84, u1=0.97, th0=-1.60, th1=1.60, nu=3, nth=12,
            outOffset=0.011, embedIn=0.010))
        K.solid(K.mesh(body, tipBandGeo, accentMat))

        # 4. Conformal sleek LED headlamp housings & glowing lenses seated smoothly into nose cheeks!
        lampMat = mats.headlampGlow if dirZ > 0 else mats.taillampGlow
        for side in [-1, 1]:
            thA = 0.82 if side > 0 else -1.42
            thB = 1.42 if side > 0 else -0.82
            bezGeo = buildConformalNosePatch(K, merge(baseCfg, u0=0.66, u1=0.84, th0=thA, th1=thB, nu=3, nth=5,
                outOffset=0.014, embedIn=0.010))
            K.solid(K.mesh(body, bezGeo, mats.emuWindowBand))

            lThA = 0.90 if side > 0 else -1.34
            lThB = 1.34 if side > 0 else -0.90
            lampGeo = buildConformalNosePatch(K, merge(baseCfg, u0=0.70, u1=0.81, th0=lThA, th1=lThB, nu=2, nth=4,
                outOffset=0.020, embedIn=0.006))
            lampMesh = K.solid(K.mesh(body, lampGeo, lampMat))
            tagEmitter(lampMesh, Obj(source="halogen", anchor=lampMesh, lumens=3200 if dirZ > 0 else 280,
                kelvin=5200 if dirZ > 0 else 1900))

        buildBuffersAndCoupler(K, body, mats, Obj(endZ=zStart + dirZ * 2.48, dirZ=dirZ, beamY=0.96, width=1.38,
            automatic=True))

    if isLead:
        buildAeroNose(1)
    if isTail:
        buildAeroNose(-1)

    # Side walls with B8 closed window top slots (y=3.28..3.36) & B17 flush doors with rubber center seals!
    doorZs = [-3.60, 3.60]
    doorOpeningW = 1.32
    headerBotY = 3.38  # upper header spans 3.38..3.72
    doorH = headerBotY - floorY + 0.02  # 2.22 m -> door top tucks cleanly 20 mm into header (B17)!
    doorLeaves = []
    retractSteps = []

    for side in [-1, 1]:
        sx = side * (hw - 0.055)
        segments = [[zBack, doorZs[0] - doorOpeningW * 0.5], [doorZs[0] + doorOpeningW * 0.5,
            doorZs[1] - doorOpeningW * 0.5], [doorZs[1] + doorOpeningW * 0.5, zFront]]
        for za, zb in segments:
            len_ = zb - za
            if len_ <= 0.05:
                continue
            zc = (za + zb) * 0.5
            # Lower skirt + accent livery stripe
            K.box(body, mats.emuSilver, sx, floorY + 0.46, zc, 0.11, 0.92, len_)
            K.box(body, accentMat, sx + side * 0.02, floorY + 0.44, zc, 0.08, 0.28, len_)
            # Upper header extending solidly from roof edge down to headerBotY = 3.38
            K.box(body, mats.emuSilver, sx, 3.55, zc, 0.11, 0.34, len_)
            # B8: Flush panoramic glass & mullions span FULL height from lower sill (2.06) to upper header (3.40) -> 0 mm slot!
            winBot = floorY + 0.88
            winTop = headerBotY + 0.02
            winH = winTop - winBot
            winYc = 0.5 * (winBot + winTop)
            K.box(body, mats.glassDark, sx - side * 0.015, winYc, zc, 0.035, winH, len_ - 0.04)
            mullions = max(1, iround(len_ / 1.75))
            for m in range(mullions + 1):
                mz = lerp(za + 0.07, zb - 0.07, div(m, mullions))
                K.box(body, mats.emuWindowBand, sx + side * 0.005, winYc, mz, 0.10, winH + 0.02, 0.14)

        for dz in doorZs:
            # Header above door portal meeting roof cleanly
            K.box(body, mats.emuSilver, sx, 3.55, dz, 0.11, 0.34, doorOpeningW + 0.04)
            for leafSign in [-1, 1]:
                leaf = K.dynamic(body,
                    f"{text(group.name)}.doorLeaf_{"L" if side > 0 else "R"}_{text(dz)}_{"F" if leafSign > 0 else "B"}")
                baseZ = dz + leafSign * (doorOpeningW * 0.25)
                leafW = doorOpeningW * 0.50  # exact full-width leaves meeting cleanly at center!
                K.box(leaf, mats.emuSilver, 0, floorY + doorH * 0.5, 0, 0.075, doorH, leafW)
                K.box(leaf, accentMat, side * 0.015, floorY + 0.44, 0, 0.055, 0.28, leafW - 0.02)
                K.box(leaf, mats.glassDark, 0, floorY + 1.54, 0, 0.085, 1.06, leafW - 0.16)
                # B17: Dark rubber meeting seal along inner meeting edge (zero center gap!)
                K.box(leaf, mats.bellowsRubber, 0, floorY + doorH * 0.5, -leafSign * (leafW * 0.5 - 0.012), 0.082,
                    doorH, 0.028)
                leaf.position.set(sx + side * 0.005, 0, baseZ)
                doorLeaves.append(Obj(node=leaf, baseX=sx + side * 0.005, baseZ=baseZ, side=side, leafSign=leafSign))
            # Retractable boarding step mounted solidly inside underframe pocket
            step = K.dynamic(body, f"{text(group.name)}.step_{"L" if side > 0 else "R"}_{text(dz)}")
            K.box(step, mats.darkSteel, 0, floorY - 0.12, 0, 0.32, 0.06, doorOpeningW - 0.08)
            step.position.set(side * (hw - 0.16), 0, dz)
            retractSteps.append(Obj(node=step, baseX=side * (hw - 0.16), side=side))

    # B10: Ceiling light mounted flush against roof underside (y = 3.74) & seats on steel pedestals down to floor!
    K.box(body, mats.modernCabinGlow, 0, roofY - 0.04, mainZc, 0.55, 0.14, mainLen
        - 0.8).name = f"{text(group.name)}.interiorLight"
    seatAnchors = []
    for row in range(6):
        rz = lerp(-2.6, 2.6, div(row, 5))
        for side in [-1, 1]:
            K.box(body, mats.modernSeat, side * 0.95, floorY + 0.46, rz, 0.82, 0.14, 0.48)
            K.box(body, mats.modernSeat, side * 0.95, floorY + 0.86, rz - 0.18, 0.82, 0.68, 0.12)
            # B10: Seat pedestal leg anchored solidly into cabin floor!
            K.box(body, mats.darkSteel, side * 0.95, floorY + 0.22, rz, 0.54, 0.42, 0.24)
            if row == 1 or row == 4:
                seatAnchors.append(K.anchor(body, f"{text(group.name)}.seat_{row}_{"L" if side > 0 else "R"}",
                    side * 0.95, floorY + 0.54, rz))

    # Articulated single-arm roof pantograph seated cleanly on roof crown (completely clear of HVAC!)
    pantoZ = -4.40 if isLead else 0.0
    panto = buildPantograph(K, body, mats, Obj(z=pantoZ, baseY=roofY + 0.02, style="single_arm", armLength=1.24,
        defaultWireY=wireHeight, name=f"{text(group.name)}.pantograph")) if pantograph else None

    frontBogie = buildStandardBogie(K, group, mats, Obj(z=bogieFrontZ, wheelRadius=wheelR, wheelbase=2.50,
        halfRail=halfRail, style="modern", bolsterTopY=1.04, name=f"{text(group.name)}.bogieFront"))
    rearBogie = buildStandardBogie(K, group, mats, Obj(z=bogieRearZ, wheelRadius=wheelR, wheelbase=2.50,
        halfRail=halfRail, style="modern", bolsterTopY=1.04, name=f"{text(group.name)}.bogieRear"))

    def setWheelPhase(rad, *_):
        for b in [frontBogie, rearBogie]:
            for w in b.wheels:
                w.node.rotation.x = rad

    currentDoorOpen = 0

    def setDoorsOpen(open, *_):
        nonlocal currentDoorOpen
        u = clamp(open if is_finite(open) else 0, 0, 1)
        currentDoorOpen = u
        popOut = 0.055 * min(1, u * 4.5)
        slide = 0.58 * max(0, (u - 0.12) / 0.88)
        for i in range(len(doorLeaves)):
            d = doorLeaves[i]
            d.node.position.x = d.baseX + d.side * popOut
            d.node.position.z = d.baseZ + d.leafSign * slide
        for i in range(len(retractSteps)):
            st = retractSteps[i]
            st.node.position.x = st.baseX + st.side * (0.20 * u)

    def setPantographHeight(wireHeightAboveRail, *_):
        if panto:
            panto.setHeight(wireHeightAboveRail)

    anchors = Obj(bogieFront=K.anchor(group, f"{text(group.name)}.bogieFrontAnchor", 0, 0, bogieFrontZ),
        bogieRear=K.anchor(group, f"{text(group.name)}.bogieRearAnchor", 0, 0, bogieRearZ), couplerFront=K.anchor(body,
        f"{text(group.name)}.couplerFront", 0, 1.05, halfLen), couplerRear=K.anchor(body,
        f"{text(group.name)}.couplerRear", 0, 1.05, -halfLen), doorL=K.anchor(body, f"{text(group.name)}.doorL", hw,
        floorY, doorZs[1]), doorR=K.anchor(body, f"{text(group.name)}.doorR", -hw, floorY, doorZs[1]),
        stepL=K.anchor(body, f"{text(group.name)}.stepL", hw + 0.12, floorY - 0.12, doorZs[1]), stepR=K.anchor(body,
        f"{text(group.name)}.stepR", -hw - 0.12, floorY - 0.12, doorZs[1]), cabSeat=K.anchor(body,
        f"{text(group.name)}.cabSeat", 0, floorY + 0.55, 5.35 if isLead else 4.2), seats=seatAnchors,
        pantographTip=panto.tipAnchor if panto else None, chimneyTop=None, cylinders=[])

    group.userData.bodyNode = body
    group.userData.bogies = Obj(front=frontBogie, rear=rearBogie, frontZ=bogieFrontZ, rearZ=bogieRearZ,
        spacing=bogieFrontZ - bogieRearZ)
    group.userData.pantographs = [panto] if panto else []

    variant = TRAIN_VARIANTS["roof.electric_emu_modern"]
    tagFurniture(group, merge(Obj(id=group.name, kind="train", grounded=True, solids=[solidBox("emu", 0, 2.0, 0, 3.02,
        4.0, 15.2)]), bodySpec(group, variant), com="measured"))

    K.applyShadowDefaults(group)
    return expose(group, Obj(setWheelPhase=setWheelPhase, setDoorsOpen=setDoorsOpen,
        setPantographHeight=setPantographHeight, getDoorsOpen=lambda *_: currentDoorOpen), anchors,
        Obj(kind="electric_emu", carRole=carRole, variantId=variant.id, gauge=gauge, coupledLength=coupledLen,
        bodyLength=15.0, wheelRadius=wheelR, bogieFrontZ=bogieFrontZ, bogieRearZ=bogieRearZ, hasPantograph=bool(panto),
        pantographZ=pantoZ, hasSteam=False))

# ── 4. Heritage Mid-Century Electric Locomotive (B5, B10, B18) ───────────────
def createHeritageElectricLoco(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    gauge, wireHeight, x, y, z, yaw, name = fields(opts, gauge=STANDARD_GAUGE, wireHeight=5.20, x=0, y=0, z=0, yaw=0,
        name=undefined)

    mats = getTrainMaterials(K)
    halfRail = gaugeHalfRail(gauge)
    group = seat(K.anchor(parent, uid("HeritageElectricLoco", name)), Obj(x=x, y=y, z=z, yaw=yaw))
    body = K.dynamic(group, f"{text(group.name)}.body")

    coupledLen = 13.00
    halfLen = coupledLen * 0.5
    bodyW = 2.96
    bogieFrontZ = 3.70
    bogieRearZ = -3.70
    wheelR = 0.60

    K.box(body, mats.chassis, 0, 1.24, 0, bodyW - 0.06, 0.42, 12.2)
    frontBuffers = buildBuffersAndCoupler(K, body, mats, Obj(endZ=6.08, dirZ=1, beamY=1.05, width=bodyW, redBeam=True,
        namePrefix=f"{text(group.name)}.buf"))
    rearBuffers = buildBuffersAndCoupler(K, body, mats, Obj(endZ=-6.08, dirZ=-1, beamY=1.05, width=bodyW, redBeam=True,
        namePrefix=f"{text(group.name)}.buf"))

    K.roundedBox(body, mats.heritageGreen, 0, 2.58, 0, bodyW, 2.34, 8.40, Obj(radius=0.08, segments=2))

    # Stepped crocodile-inspired nose hoods, B18 framed cab windshields, wipers & stanchioned nose rails (B10!)
    for dir in [-1, 1]:
        K.roundedBox(body, mats.heritageGreen, 0, 2.08, dir * 5.02, bodyW * 0.78, 1.34, 1.78, Obj(radius=0.06,
            segments=2))
        # Nose hood inspection louver ribs (B18)
        for side in [-1, 1]:
            for k in range(4):
                K.box(body, mats.darkSteel, side * (bodyW * 0.39 + 0.015), 2.10, dir * (4.48 + k * 0.34), 0.04, 0.68,
                    0.07)
        # B10: Brass front handrail supported by 3 vertical stanchions down into chassis deck!
        hrZ = dir * 5.86
        K.rod(body, mats.brass, [-bodyW * 0.44, 1.98, hrZ], [bodyW * 0.44, 1.98, hrZ], 0.018, 8)
        for sx in [-bodyW * 0.44, 0, bodyW * 0.44]:
            K.rod(body, mats.brass, [sx, 1.98, hrZ], [sx, 1.42, hrZ], 0.016, 8)
        # B18: Raised steel window frames, recessed glass & windscreen wipers
        for wx in [-0.62, 0.62]:
            K.box(body, mats.darkSteel, wx, 3.12, dir * 4.21, 0.80, 0.76, 0.06)
            K.box(body, mats.glassDark, wx, 3.12, dir * 4.23, 0.68, 0.64, 0.04)
            K.box(body, mats.brass, wx, 3.12, dir * 4.245, 0.74, 0.035, 0.03)
            K.rod(body, mats.chassis, [wx - 0.10, 3.44, dir * 4.26], [wx + 0.14, 2.94, dir * 4.26], 0.010, 6)
        lampMat = mats.headlampGlow if dir > 0 else mats.taillampGlow
        for lx in [-0.88, 0.88]:
            K.box(body, mats.chassis, lx, 1.50, dir * 5.86, 0.16, 0.22, 0.22)
            K.cyl(body, mats.brass, lx, 1.62, dir * 5.90, 0.15, 0.22, 18).rotation.x = pi / 2
            K.cyl(body, lampMat, lx, 1.62, dir * 6.02, 0.12, 0.03, 18).rotation.x = pi / 2

    # B18: Rivet seam strips, recessed deep 3D louver grilles, framed side cab windows, B10 hung steps!
    for side in [-1, 1]:
        sx = side * (bodyW * 0.5)
        # Vertical panel butt-straps with raised rivet lines along machine-room sides
        for rz in [-4.0, -2.7, -0.9, 0.9, 2.7, 4.0]:
            K.box(body, mats.heritageGreen, sx + side * 0.014, 2.58, rz, 0.032, 2.26, 0.08)
        # Horizontal waist belt molding
        K.box(body, mats.brass, sx + side * 0.018, 1.92, 0, 0.032, 0.045, 8.32)

        # 3 deep framed traction-motor cooling louver bays with angled 3D slats
        for lz in [-1.8, 0, 1.8]:
            K.box(body, mats.chassis, sx + side * 0.015, 2.56, lz, 0.055, 1.24, 1.40)
            K.box(body, mats.darkSteel, sx + side * 0.025, 2.56, lz, 0.035, 1.12, 1.28)
            for k in range(-5, 5 + 1):
                slat = K.box(body, mats.machinedSteel, sx + side * 0.042, 2.56 + k * 0.10, lz, 0.04, 0.024, 1.22)
                slat.rotation.z = side * 0.42

        # Framed cab side windows + B10 boarding steps hung solidly from chassis via twin vertical straps!
        for cz in [-3.45, 3.45]:
            K.box(body, mats.darkSteel, sx + side * 0.015, 3.05, cz, 0.06, 0.82, 0.92)
            K.box(body, mats.glassDark, sx + side * 0.032, 3.05, cz, 0.04, 0.70, 0.80)
            # Two-tread cab boarding ladder anchored directly to chassis underside (y = 1.05 -> 0.72)
            K.box(body, mats.darkSteel, side * 1.40, 0.72, cz, 0.26, 0.05, 0.56)
            K.box(body, mats.darkSteel, side * 1.40, 0.98, cz, 0.26, 0.05, 0.56)
            for dz in [-0.24, 0.24]:
                K.box(body, mats.chassis, side * 1.40, 0.92, cz + dz, 0.05, 0.48, 0.05)
        K.box(body, mats.brass, sx + side * 0.008, 1.66, 0, 0.036, 0.28, 0.92)

    # B18: Arched roof + dynamic-brake resistor grid boxes, high-voltage roof busbar, circuit breaker & insulators
    K.roundedBox(body, mats.roofSlate, 0, 3.84, 0, bodyW - 0.10, 0.28, 8.20, Obj(radius=0.08, segments=2))
    # Center dynamic-brake resistor grid housing between the two diamond pantographs
    K.box(body, mats.darkSteel, 0, 4.08, 0, 1.38, 0.26, 1.85)
    for k in range(-4, 4 + 1):
        K.box(body, mats.chassis, 0, 4.22, k * 0.19, 1.24, 0.05, 0.08)
    # High-voltage copper roof busbars anchored on porcelain stand-off insulators (0 mm gap!)
    K.rod(body, mats.copper, [0.58, 4.12, -2.6], [0.58, 4.12, 2.6], 0.024, 8)
    for iz in [-2.4, -1.2, 0, 1.2, 2.4]:
        K.cyl(body, mats.insulator, 0.58, 4.02, iz, 0.052, 0.22, 10)
    # Roof air-blast circuit breaker cylinder
    K.cyl(body, mats.insulator, -0.58, 4.04, 0, 0.08, 0.26, 12)
    K.cyl(body, mats.darkSteel, -0.58, 4.18, 0, 0.11, 0.52, 14).rotation.x = pi / 2

    pantoFront = buildPantograph(K, body, mats, Obj(z=2.55, baseY=3.94, style="diamond", armLength=1.24,
        defaultWireY=wireHeight, name=f"{text(group.name)}.pantoFront"))
    pantoRear = buildPantograph(K, body, mats, Obj(z=-2.55, baseY=3.94, style="diamond", armLength=1.24,
        defaultWireY=wireHeight, name=f"{text(group.name)}.pantoRear"))

    frontBogie = buildStandardBogie(K, group, mats, Obj(z=bogieFrontZ, wheelRadius=wheelR, wheelbase=2.85,
        halfRail=halfRail, style="archbar", spoked=True, bolsterTopY=1.08, name=f"{text(group.name)}.bogieFront"))
    rearBogie = buildStandardBogie(K, group, mats, Obj(z=bogieRearZ, wheelRadius=wheelR, wheelbase=2.85,
        halfRail=halfRail, style="archbar", spoked=True, bolsterTopY=1.08, name=f"{text(group.name)}.bogieRear"))

    def setWheelPhase(rad, *_):
        for b in [frontBogie, rearBogie]:
            for w in b.wheels:
                w.node.rotation.x = rad

    def setPantographHeight(wireHeightAboveRail, rearWireHeight=undefined, *_):
        if rearWireHeight is undefined:
            rearWireHeight = wireHeightAboveRail
        pantoFront.setHeight(wireHeightAboveRail)
        pantoRear.setHeight(rearWireHeight)

    anchors = Obj(bogieFront=K.anchor(group, f"{text(group.name)}.bogieFrontAnchor", 0, 0, bogieFrontZ),
        bogieRear=K.anchor(group, f"{text(group.name)}.bogieRearAnchor", 0, 0, bogieRearZ), couplerFront=K.anchor(body,
        f"{text(group.name)}.couplerFront", 0, 1.05, halfLen), couplerRear=K.anchor(body,
        f"{text(group.name)}.couplerRear", 0, 1.05, -halfLen), doorL=K.anchor(body, f"{text(group.name)}.doorL",
        bodyW * 0.5, 1.50, 3.45), doorR=K.anchor(body, f"{text(group.name)}.doorR", -bodyW * 0.5, 1.50, 3.45),
        stepL=K.anchor(body, f"{text(group.name)}.stepL", 1.40, 0.72, 3.45), stepR=K.anchor(body,
        f"{text(group.name)}.stepR", -1.40, 0.72, 3.45), cabSeat=K.anchor(body, f"{text(group.name)}.cabSeat", -0.55,
        2.15, 3.45), seats=[K.anchor(body, f"{text(group.name)}.seat_driver", -0.55, 2.15, 3.45)],
        pantographTip=pantoFront.tipAnchor, pantographTipRear=pantoRear.tipAnchor, chimneyTop=None, cylinders=[])

    group.userData.bodyNode = body
    group.userData.buffers = Obj(front=frontBuffers, rear=rearBuffers)
    group.userData.bogies = Obj(front=frontBogie, rear=rearBogie, frontZ=bogieFrontZ, rearZ=bogieRearZ,
        spacing=bogieFrontZ - bogieRearZ)
    group.userData.pantographs = [pantoFront, pantoRear]

    variant = TRAIN_VARIANTS["roof.heritage_electric_loco"]
    tagFurniture(group, merge(Obj(id=group.name, kind="train", grounded=True, solids=[solidBox("heritage_elec", 0, 2.05,
        0, 3.00, 4.10, 12.6)]), bodySpec(group, variant), com="measured"))

    K.applyShadowDefaults(group)
    def setDoorsOpen(*_):
        pass
    return expose(group, Obj(setWheelPhase=setWheelPhase, setPantographHeight=setPantographHeight,
        setDoorsOpen=setDoorsOpen), anchors, Obj(kind="heritage_electric", variantId=variant.id, gauge=gauge,
        coupledLength=coupledLen, bodyLength=12.1, wheelRadius=wheelR, bogieFrontZ=bogieFrontZ, bogieRearZ=bogieRearZ,
        hasPantograph=True, pantographZ=2.55, hasSteam=False))

# ── 5. Passenger Coach (B5, B8, B10, B15) ────────────────────────────────────
def createPassengerCoach(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    style, gauge, x, y, z, yaw, name = fields(opts, style="vintage_clerestory", gauge=STANDARD_GAUGE, x=0, y=0, z=0,
        yaw=0, name=undefined)

    if style != "vintage_clerestory" and style != "modern_intercity":
        raise RangeError(f"createPassengerCoach: unknown style \"{text(style)}\"")

    mats = getTrainMaterials(K)
    halfRail = gaugeHalfRail(gauge)
    isVintage = style == "vintage_clerestory"
    group = seat(K.anchor(parent, uid(f"PassengerCoach_{text(style)}", name)), Obj(x=x, y=y, z=z, yaw=yaw))
    body = K.dynamic(group, f"{text(group.name)}.body")

    coupledLen = 14.40
    halfLen = coupledLen * 0.5
    bodyLen = 13.70  # z in [-6.85, +6.85]
    bodyW = 2.98
    hw = bodyW * 0.5
    floorY = 1.18
    roofY = 3.68
    bogieFrontZ = 4.70
    bogieRearZ = -4.70
    wheelR = 0.46

    K.box(body, mats.chassis, 0, floorY - 0.14, 0, bodyW - 0.14, 0.30, bodyLen)
    K.cyl(body, mats.darkSteel, -0.55, 0.88, 0, 0.22, 2.6, 14).rotation.x = pi / 2
    K.box(body, mats.darkSteel, 0.58, 0.88, 0, 0.52, 0.42, 2.2)

    frontBuffers = buildBuffersAndCoupler(K, body, mats, Obj(endZ=bodyLen * 0.5, dirZ=1, beamY=1.05, width=bodyW - 0.12,
        automatic=not isVintage, namePrefix=f"{text(group.name)}.buf"))
    rearBuffers = buildBuffersAndCoupler(K, body, mats, Obj(endZ=-bodyLen * 0.5, dirZ=-1, beamY=1.05,
        width=bodyW - 0.12, automatic=not isVintage, namePrefix=f"{text(group.name)}.buf"))

    # Interior floor & solid end bulkheads
    K.box(body, mats.interiorWood, 0, floorY + 0.04, 0, bodyW - 0.10, 0.10, bodyLen)
    for dir in [-1, 1]:
        K.box(body, mats.coachCrimson if isVintage else mats.emuSilver, 0, (floorY + roofY) * 0.5,
            dir * (bodyLen * 0.5 - 0.08), bodyW - 0.04, roofY - floorY + 0.04, 0.16)
        K.box(body, mats.bellowsRubber, 0, floorY + 1.06, dir * (bodyLen * 0.5 + 0.04), 1.14, 2.04, 0.14)

    lowerMat = mats.coachCrimson if isVintage else mats.emuSilver
    upperMat = mats.coachCream if isVintage else mats.emuSilver
    accentMat = mats.brass if isVintage else mats.emuCobalt
    doorPanels = []
    doorZ = 5.95  # door spans [5.47, 6.43] (width 0.96 m)
    doorTopY = floorY + 1.95  # 3.13 m!

    for side in [-1, 1]:
        sx = side * (hw - 0.055)
        # Main central wall spans [-5.35, +5.35]
        K.box(body, lowerMat, sx, floorY + 0.52, 0, 0.11, 1.06, 10.74)
        K.box(body, accentMat, sx + side * 0.02, floorY + 0.98, 0, 0.07, 0.06 if isVintage else 0.24, 10.74)
        K.box(body, upperMat, sx, roofY - 0.19, 0, 0.11, 0.42, 10.74)

        # Compartment windows flush to header & lower sill
        bays = 7 if isVintage else 6
        bayLen = 10.50 / bays
        for b in range(bays + 1):
            pz = -5.25 + b * bayLen
            K.box(body, mats.coachCream if isVintage else mats.emuWindowBand, sx, floorY + 1.66, pz, 0.11, 1.28,
                0.26 if isVintage else 0.18)
        K.box(body, mats.glassClear if isVintage else mats.glassDark, sx - side * 0.015, floorY + 1.66, 0, 0.035, 1.24,
            10.42)

        # B8: Close ALL end-door side wall gaps (`|z| 5.34..5.48` and `6.42..6.85`) AND extend header down to y = 3.12!
        for dir in [-1, 1]:
            dz = dir * doorZ
            # Inner door-jamb pillar closing |z| = 5.34..5.48 full height (floorY to roofY)!
            K.box(body, lowerMat, sx, floorY + 0.52, dir * 5.41, 0.11, 1.06, 0.16)
            K.box(body, upperMat, sx, (floorY + 1.04 + roofY) * 0.5, dir * 5.41, 0.11, roofY - (floorY + 1.04) + 0.04,
                0.16)
            # Outer corner pillar closing |z| = 6.42..6.85 full height (floorY to roofY)!
            K.box(body, lowerMat, sx, floorY + 0.52, dir * 6.635, 0.11, 1.06, 0.44)
            K.box(body, upperMat, sx, (floorY + 1.04 + roofY) * 0.5, dir * 6.635, 0.11, roofY - (floorY + 1.04) + 0.04,
                0.44)
            # Continuous door header spanning down cleanly to y = 3.12 (touching door top at 3.13 with 10 mm overlap!)
            headerH = roofY - (doorTopY - 0.01) + 0.04
            K.box(body, upperMat, sx, (doorTopY - 0.01 + roofY) * 0.5, dz, 0.11, headerH, 1.02)

            # End vestibule door leaf (height 1.96 m -> y = 1.18..3.14, flush in closed frame!)
            dNode = K.dynamic(body, f"{text(group.name)}.door_{"L" if side > 0 else "R"}_{"F" if dir > 0 else "R"}")
            dNode.position.set(sx + side * 0.01, 0, dz)
            K.box(dNode, lowerMat, 0, floorY + 0.98, 0, 0.075, 1.96, 0.96)
            K.box(dNode, mats.glassClear, 0, floorY + 1.48, 0, 0.085, 0.74, 0.62)
            doorPanels.append(Obj(node=dNode, baseX=sx + side * 0.01, baseZ=dz, side=side, endSign=dir))

            # B10: Boarding step hung solidly from underframe via twin steel hanger straps!
            K.box(body, mats.darkSteel, side * (hw - 0.06), 0.74, dz, 0.28, 0.05, 0.94)
            for sd in [-0.38, 0.38]:
                K.box(body, mats.chassis, side * (hw - 0.06), 0.92, dz + sd, 0.05, 0.38, 0.05)
            # B10: Brass vertical grab rail anchored solidly with 3 horizontal stanchions into door jamb!
            if isVintage:
                grX = side * (hw + 0.04)
                grZ = dz - dir * 0.52
                K.rod(body, mats.brass, [grX, 1.18, grZ], [grX, 2.56, grZ], 0.016, 8)
                for gy in [1.22, 1.88, 2.52]:
                    K.rod(body, mats.brass, [grX, gy, grZ], [sx, gy, grZ], 0.014, 8)

    # Roof: B15 closed-end clerestory monitor roof with real recessed glowing panes OR modern arched roof + HVAC
    K.roundedBox(body, mats.roofSlate, 0, roofY + 0.06, 0, bodyW + 0.08, 0.18, bodyLen + 0.16, Obj(radius=0.06,
        segments=2))
    if isVintage:
        clLen = bodyLen - 1.40
        clHalf = clLen * 0.5
        clW = 1.46
        clTopY = roofY + 0.42
        clBotY = roofY + 0.12
        # Monitor top cap slab
        K.box(body, mats.roofSlate, 0, clTopY, 0, clW + 0.08, 0.09, clLen + 0.12)
        # B15: Solid closed front & rear clerestory end gables (no open holes!)
        for dir in [-1, 1]:
            K.box(body, mats.coachCream, 0, 0.5 * (clBotY + clTopY), dir * (clHalf - 0.05), clW, clTopY - clBotY + 0.04,
                0.10)
        # B15: Real recessed glowing clerestory ventilation windows framed by mullions on both sides!
        clBays = 10
        clBayLen = (clLen - 0.36) / clBays
        for side in [-1, 1]:
            cx = side * (clW * 0.5 - 0.04)
            # Bottom sill & top lintel rails of clerestory
            K.box(body, mats.coachCream, cx, clBotY + 0.03, 0, 0.08, 0.08, clLen)
            K.box(body, mats.coachCream, cx, clTopY - 0.05, 0, 0.08, 0.06, clLen)
            # Recessed warm glowing amber clerestory glass strip visible cleanly between mullions!
            K.box(body, mats.cabinWarm, cx - side * 0.025, 0.5 * (clBotY + clTopY), 0, 0.035, 0.20, clLen - 0.30)
            for b in range(clBays + 1):
                mz = -(clHalf - 0.18) + b * clBayLen
                K.box(body, mats.coachCream, cx, 0.5 * (clBotY + clTopY), mz, 0.085, clTopY - clBotY + 0.02, 0.12)
        for v in range(-4, 4 + 1, 2):
            K.cyl(body, mats.darkSteel, 0, clTopY + 0.09, v * 1.15, 0.11, 0.14, 12)
    else:
        K.roundedBox(body, mats.darkSteel, 0, roofY + 0.24, 0, 1.72, 0.22, 3.6, Obj(radius=0.05, segments=2))

    # B10: Ceiling light mounted flush against roof underside + seats on solid pedestals down to floor!
    K.box(body, mats.cabinWarm if isVintage else mats.modernCabinGlow, 0, roofY - 0.02, 0, 0.72, 0.12,
        10.2).name = f"{text(group.name)}.cabinGlow"
    seatMat = mats.velvetSeat if isVintage else mats.modernSeat
    seatAnchors = []
    for c in range(6):
        cz = lerp(-4.4, 4.4, div(c, 5))
        for side in [-1, 1]:
            K.box(body, seatMat, side * 0.92, floorY + 0.46, cz, 0.84, 0.15, 0.52)
            K.box(body, seatMat, side * 0.92, floorY + 0.88, cz - 0.20, 0.84, 0.72, 0.14)
            # B10: Solid pedestal box anchoring seat directly to cabin floor
            K.box(body, mats.interiorWood, side * 0.92, floorY + 0.22, cz, 0.60, 0.42, 0.34)
            if c == 1 or c == 4:
                seatAnchors.append(K.anchor(body, f"{text(group.name)}.seat_{c}_{"L" if side > 0 else "R"}",
                    side * 0.92, floorY + 0.55, cz))

    frontBogie = buildStandardBogie(K, group, mats, Obj(z=bogieFrontZ, wheelRadius=wheelR, wheelbase=2.40,
        halfRail=halfRail, style="archbar" if isVintage else "modern", bolsterTopY=1.04,
        name=f"{text(group.name)}.bogieFront"))
    rearBogie = buildStandardBogie(K, group, mats, Obj(z=bogieRearZ, wheelRadius=wheelR, wheelbase=2.40,
        halfRail=halfRail, style="archbar" if isVintage else "modern", bolsterTopY=1.04,
        name=f"{text(group.name)}.bogieRear"))

    def setWheelPhase(rad, *_):
        for b in [frontBogie, rearBogie]:
            for w in b.wheels:
                w.node.rotation.x = rad

    def setDoorsOpen(open, *_):
        u = clamp(open if is_finite(open) else 0, 0, 1)
        for i in range(len(doorPanels)):
            d = doorPanels[i]
            d.node.position.x = d.baseX + d.side * (0.045 * min(1, u * 4))
            d.node.position.z = d.baseZ - d.endSign * (0.72 * u)

    anchors = Obj(bogieFront=K.anchor(group, f"{text(group.name)}.bogieFrontAnchor", 0, 0, bogieFrontZ),
        bogieRear=K.anchor(group, f"{text(group.name)}.bogieRearAnchor", 0, 0, bogieRearZ), couplerFront=K.anchor(body,
        f"{text(group.name)}.couplerFront", 0, 1.05, halfLen), couplerRear=K.anchor(body,
        f"{text(group.name)}.couplerRear", 0, 1.05, -halfLen), doorL=K.anchor(body, f"{text(group.name)}.doorL", hw,
        floorY, doorZ), doorR=K.anchor(body, f"{text(group.name)}.doorR", -hw, floorY, doorZ), stepL=K.anchor(body,
        f"{text(group.name)}.stepL", hw, 0.74, doorZ), stepR=K.anchor(body, f"{text(group.name)}.stepR", -hw, 0.74,
        doorZ), cabSeat=seatAnchors[0], seats=seatAnchors, pantographTip=None, chimneyTop=None, cylinders=[])

    group.userData.bodyNode = body
    group.userData.buffers = Obj(front=frontBuffers, rear=rearBuffers)
    group.userData.bogies = Obj(front=frontBogie, rear=rearBogie, frontZ=bogieFrontZ, rearZ=bogieRearZ,
        spacing=bogieFrontZ - bogieRearZ)

    variantId = "roof.passenger_coach_clerestory" if isVintage else "roof.passenger_coach_intercity"
    variant = TRAIN_VARIANTS[variantId]
    tagFurniture(group, merge(Obj(id=group.name, kind="train", grounded=True, solids=[solidBox("coach", 0, 2.0, 0, 3.00,
        4.00, 14.0)]), bodySpec(group, variant), com="measured"))

    K.applyShadowDefaults(group)
    def setPantographHeight(*_):
        pass
    return expose(group, Obj(setWheelPhase=setWheelPhase, setDoorsOpen=setDoorsOpen,
        setPantographHeight=setPantographHeight), anchors, Obj(kind="passenger_coach", style=style, variantId=variantId,
        gauge=gauge, minCurveRadius=75, coupledLength=coupledLen, bodyLength=bodyLen, wheelRadius=wheelR,
        bogieFrontZ=bogieFrontZ, bogieRearZ=bogieRearZ, hasPantograph=False, hasSteam=False))

# ── 6. Freight Wagon (B5, B10) ───────────────────────────────────────────────
def createFreightWagon(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    style, gauge, x, y, z, yaw, name = fields(opts, style="boxcar", gauge=STANDARD_GAUGE, x=0, y=0, z=0, yaw=0,
        name=undefined)

    if style != "boxcar" and style != "gondola":
        raise RangeError(f"createFreightWagon: unknown style \"{text(style)}\"")

    mats = getTrainMaterials(K)
    halfRail = gaugeHalfRail(gauge)
    isBoxcar = style == "boxcar"
    group = seat(K.anchor(parent, uid(f"FreightWagon_{text(style)}", name)), Obj(x=x, y=y, z=z, yaw=yaw))
    body = K.dynamic(group, f"{text(group.name)}.body")

    coupledLen = 10.80
    halfLen = coupledLen * 0.5
    bodyLen = 10.00
    bodyW = 2.86
    hw = bodyW * 0.5
    floorY = 1.16
    bogieFrontZ = 3.30
    bogieRearZ = -3.30
    wheelR = 0.46

    K.box(body, mats.chassis, 0, floorY - 0.14, 0, bodyW - 0.08, 0.30, bodyLen)
    frontBuffers = buildBuffersAndCoupler(K, body, mats, Obj(endZ=bodyLen * 0.5, dirZ=1, beamY=1.05, width=bodyW,
        namePrefix=f"{text(group.name)}.buf"))
    rearBuffers = buildBuffersAndCoupler(K, body, mats, Obj(endZ=-bodyLen * 0.5, dirZ=-1, beamY=1.05, width=bodyW,
        namePrefix=f"{text(group.name)}.buf"))

    cargoDoors = []
    if isBoxcar:
        boxH = 2.38
        K.box(body, mats.boxcarRed, 0, floorY + boxH * 0.5, 0, bodyW - 0.04, boxH, bodyLen - 0.16)
        for side in [-1, 1]:
            for rz in [-4.4, -3.1, -1.8, 1.8, 3.1, 4.4]:
                K.box(body, mats.chassis, side * (hw - 0.01), floorY + boxH * 0.5, rz, 0.06, boxH, 0.09)
            door = K.dynamic(body, f"{text(group.name)}.cargoDoor_{"L" if side > 0 else "R"}")
            door.position.set(side * (hw + 0.01), 0, 0)
            K.box(door, mats.boxcarRed, 0, floorY + boxH * 0.48, 0, 0.08, boxH - 0.10, 1.96)
            K.box(door, mats.chassis, side * 0.03, floorY + boxH * 0.48, 0, 0.03, 0.08, 1.98)
            cargoDoors.append(Obj(node=door, side=side))
            K.box(body, mats.darkSteel, side * (hw + 0.02), floorY + boxH - 0.06, 0.85, 0.09, 0.07, 4.0)
        K.box(body, mats.roofSlate, 0, floorY + boxH + 0.08, 0, bodyW + 0.08, 0.18, bodyLen)
        K.box(body, mats.interiorWood, 0, floorY + boxH + 0.19, 0, 0.56, 0.07, bodyLen - 0.24)
    else:
        wallH = 1.24
        K.box(body, mats.darkSteel, 0, floorY + 0.08, 0, bodyW - 0.06, 0.18, bodyLen - 0.12)
        for side in [-1, 1]:
            K.box(body, mats.darkSteel, side * (hw - 0.06), floorY + wallH * 0.5, 0, 0.10, wallH, bodyLen - 0.12)
            for i in range(-4, 4 + 1):
                K.box(body, mats.chassis, side * (hw + 0.01), floorY + wallH * 0.5, i * 1.12, 0.08, wallH, 0.11)
        for dir in [-1, 1]:
            K.box(body, mats.darkSteel, 0, floorY + wallH * 0.5, dir * (bodyLen * 0.5 - 0.08), bodyW - 0.06, wallH,
                0.14)
        # Bulk coal cargo bed resting solidly on gondola floor & walls (0 loose parts!)
        K.box(body, mats.coal, 0, floorY + wallH * 0.52, 0, bodyW - 0.22, wallH * 0.84, bodyLen - 0.28)
        for cz in [-2.4, 0, 2.4]:
            K.egg(body, mats.coal, 0, floorY + wallH - 0.14, cz, 1.18, 0.44, 2.05, 16)

    # B10: End brake wheel mounted on solid shaft & bracket into rear end wall (0 mm gap!)
    endWallZ = -(bodyLen * 0.5 - 0.08)
    K.cyl(body, mats.darkSteel, 0.62, floorY + 0.90, endWallZ - 0.09, 0.032, 0.22, 10).rotation.x = pi / 2
    K.cyl(body, mats.darkSteel, 0.62, floorY + 0.90, endWallZ - 0.18, 0.22, 0.04, 16).rotation.x = pi / 2

    frontBogie = buildStandardBogie(K, group, mats, Obj(z=bogieFrontZ, wheelRadius=wheelR, wheelbase=1.85,
        halfRail=halfRail, style="archbar", bolsterTopY=1.02, name=f"{text(group.name)}.bogieFront"))
    rearBogie = buildStandardBogie(K, group, mats, Obj(z=bogieRearZ, wheelRadius=wheelR, wheelbase=1.85,
        halfRail=halfRail, style="archbar", bolsterTopY=1.02, name=f"{text(group.name)}.bogieRear"))

    def setWheelPhase(rad, *_):
        for b in [frontBogie, rearBogie]:
            for w in b.wheels:
                w.node.rotation.x = rad

    def setDoorsOpen(open, *_):
        u = clamp(open if is_finite(open) else 0, 0, 1)
        for i in range(len(cargoDoors)):
            cargoDoors[i].node.position.z = 1.65 * u

    anchors = Obj(bogieFront=K.anchor(group, f"{text(group.name)}.bogieFrontAnchor", 0, 0, bogieFrontZ),
        bogieRear=K.anchor(group, f"{text(group.name)}.bogieRearAnchor", 0, 0, bogieRearZ), couplerFront=K.anchor(body,
        f"{text(group.name)}.couplerFront", 0, 1.05, halfLen), couplerRear=K.anchor(body,
        f"{text(group.name)}.couplerRear", 0, 1.05, -halfLen), doorL=K.anchor(body, f"{text(group.name)}.doorL", hw,
        floorY, 0), doorR=K.anchor(body, f"{text(group.name)}.doorR", -hw, floorY, 0), stepL=K.anchor(body,
        f"{text(group.name)}.stepL", hw, 0.72, -bodyLen * 0.5 + 0.4), stepR=K.anchor(body, f"{text(group.name)}.stepR",
        -hw, 0.72, -bodyLen * 0.5 + 0.4), cabSeat=K.anchor(body, f"{text(group.name)}.cabSeat", 0, floorY + 0.45, 0),
        seats=[], pantographTip=None, chimneyTop=None, cylinders=[])

    group.userData.bodyNode = body
    group.userData.buffers = Obj(front=frontBuffers, rear=rearBuffers)
    group.userData.bogies = Obj(front=frontBogie, rear=rearBogie, frontZ=bogieFrontZ, rearZ=bogieRearZ,
        spacing=bogieFrontZ - bogieRearZ)

    variantId = "roof.freight_wagon_boxcar" if isBoxcar else "roof.freight_wagon_gondola"
    variant = TRAIN_VARIANTS[variantId]
    tagFurniture(group, merge(Obj(id=group.name, kind="train", grounded=True, solids=[solidBox("freight", 0,
        1.85 if isBoxcar else 1.25, 0, 2.92, 3.70 if isBoxcar else 2.52, 10.2)]), bodySpec(group, variant),
        com="measured"))

    K.applyShadowDefaults(group)
    def setPantographHeight(*_):
        pass
    return expose(group, Obj(setWheelPhase=setWheelPhase, setDoorsOpen=setDoorsOpen,
        setPantographHeight=setPantographHeight), anchors, Obj(kind="freight_wagon", style=style, variantId=variantId,
        gauge=gauge, coupledLength=coupledLen, bodyLength=bodyLen, wheelRadius=wheelR, bogieFrontZ=bogieFrontZ,
        bogieRearZ=bogieRearZ, hasPantograph=False, hasSteam=False))

# ── 7. Train Consist Composer (A4 Tramway Guard + B5 Fixed-Length Drawbars) ──
CAR_FACTORY_MAP = freeze_data(Obj(steam_locomotive=createSteamLocomotive, coal_tender=createCoalTender,
    electric_emu=createElectricTrain, electric_train=createElectricTrain, heritage_electric=createHeritageElectricLoco,
    passenger_coach=createPassengerCoach, freight_wagon=createFreightWagon))

def createTrainConsist(K, parent, opts=undefined):
    if opts is undefined:
        opts = Obj()
    track, cars, gauge, wireHeight, couplerGap, wheelProfile, allowTightCurve, name = fields(opts, track=None, cars=[],
        gauge=undefined, wireHeight=undefined, couplerGap=0.08, wheelProfile="mainline", allowTightCurve=False,
        name=undefined)
    if gauge is undefined:
        gauge = default(get(get(get(track, "userData"), "track"), "gauge"), STANDARD_GAUGE)
    if wireHeight is undefined:
        wireHeight = default(get(get(get(track, "userData"), "track"), "contactWireAboveRail"), 5.20)

    if not isinstance(cars, list) or len(cars) == 0:
        raise RangeError("createTrainConsist: cars must be a non-empty array of vehicle specs or groups")

    # A4: Refuse mainline flanged rolling stock on grooved street tramway with a clear structured error
    if get(get(get(track, "userData"), "track"), "type") == "street_grooved_tramway" and wheelProfile != "tram":
        err = RangeError("TRAMWAY_WHEEL_PROFILE_MISMATCH: mainline flanged trains cannot operate on street_grooved_tramway (use wheelProfile: \"tram\" for grooved tramway stock)")
        err.code = "TRAMWAY_WHEEL_PROFILE_MISMATCH"
        raise err

    mats = getTrainMaterials(K)
    consist = K.dynamic(parent, uid("TrainConsist", name))
    builtCars = []

    for i in range(len(cars)):
        spec = at(cars, i)
        car = undefined
        if get(spec, "isObject3D"):
            consist.add(spec)
            car = spec
        elif spec and is_object(spec) and at(CAR_FACTORY_MAP, spec.type):
            type_ = spec.type
            carOpts = omit(spec, "type")
            car = CAR_FACTORY_MAP[type_](K, consist, merge(Obj(gauge=gauge, wireHeight=wireHeight), carOpts,
                name=carOpts.name if truthy(carOpts.name) else f"{text(consist.name)}.car_{i}_{text(type_)}"))
        else:
            raise RangeError(f"createTrainConsist: unknown car spec at index {i} (type={text(get(spec, "type"))})")
        builtCars.append(car)

    # Enforce minimum rated curve radius across all rolling stock unless explicitly overridden
    def fn(acc, car):
        info = car.userData.info or Obj()
        fallbackR = 25 if gauge < 1.2 else 75 if info.bodyLength > 12 else 60
        return max(acc, default(info.minCurveRadius, fallbackR))
    requiredMinCurveRadius = fold(builtCars, fn, 0)

    if get(get(get(track, "userData"), "track"), "samples") and not allowTightCurve:
        maxAbsCurv = 0
        for smp in track.userData.track.samples:
            ak = abs(smp.curvature or 0)
            if ak > maxAbsCurv:
                maxAbsCurv = ak
        minTrackR = 1 / maxAbsCurv if maxAbsCurv > 1e-6 else math.inf
        if minTrackR < requiredMinCurveRadius - 0.5:
            undefined if nil(consist.parent) else consist.parent.remove(consist)
            err = RangeError(f"CURVE_RADIUS_TOO_TIGHT: track minimum curve radius {fixed(minTrackR, 1)} m is tighter than consist rated minimum {fixed(requiredMinCurveRadius, 1)} m")
            err.code = "CURVE_RADIUS_TOO_TIGHT"
            err.minTrackRadius = minTrackR
            err.requiredMinRadius = requiredMinCurveRadius
            raise err

    couplings = []
    for i in range(len(builtCars) - 1):
        a = builtCars[i]
        b = at(builtCars, i + 1)
        kA = get(a.userData.info, "kind")
        kB = get(b.userData.info, "kind")
        isGangway = (kA == "passenger_coach" or kA == "electric_emu") and (kB == "passenger_coach"
            or kB == "electric_emu")

        cNode = K.dynamic(consist, f"{text(consist.name)}.coupling_{i}")
        if isGangway:
            for p in range(5):
                pz = lerp(-0.42, 0.42, div(p, 4))
                pleat = K.box(cNode, mats.bellowsRubber, 0, 1.24, pz, 1.32, 2.24, 0.14)
                pleat.userData.nxNoCollide = True
            core = K.box(cNode, mats.chassis, 0, 1.24, 0, 1.18, 2.08, 0.92)
            core.userData.nxNoCollide = True
        else:
            # B5: Fixed-length forged steel drawbar + twin coupling clevis pins (NEVER scaled!)
            barLen = 0.62
            bar = K.box(cNode, mats.darkSteel, 0, 0, 0, 0.13, 0.11, barLen)
            bar.userData.nxNoCollide = True
            for pz in [-barLen * 0.44, barLen * 0.44]:
                pin = K.cyl(cNode, mats.machinedSteel, 0, 0, pz, 0.042, 0.18, 12)
                pin.userData.nxNoCollide = True
        couplings.append(Obj(node=cNode, frontCar=a, rearCar=b, isGangway=isGangway))

    cursorZ = 0
    totalMassKg = 0
    totalLength = 0
    offsets = []
    for i in range(len(builtCars)):
        info = builtCars[i].userData.info
        len_ = get(info, "coupledLength") or 12
        centerZ = 0 if i == 0 else cursorZ - len_ * 0.5
        offsets.append(centerZ)
        cursorZ = centerZ - len_ * 0.5 - couplerGap
        totalLength += len_ + (couplerGap if i > 0 else 0)
        totalMassKg += get(get(builtCars[i].userData.nx, "physics"), "mass") or 40000
        builtCars[i].position.set(0, 0, centerZ)

    for i in range(len(couplings)):
        cp = couplings[i]
        zA = offsets[i] - cp.frontCar.userData.info.coupledLength * 0.5
        zB = offsets[i + 1] + cp.rearCar.userData.info.coupledLength * 0.5
        cp.node.position.set(0, 1.05, 0.5 * (zA + zB))
        if get(cp, "isGangway"):
            cp.node.scale.set(1, 1, max(0.55, abs(zA - zB) + 0.52))
        else:
            cp.node.scale.set(1, 1, 1)

    def setDoorsOpen(open, *_):
        for i in range(len(builtCars)):
            call(get(builtCars[i].userData.api, "setDoorsOpen"), open)
    def setPantographHeight(y, *_):
        for i in range(len(builtCars)):
            call(get(builtCars[i].userData.api, "setPantographHeight"), y)
    def setSteam(t, params, *_):
        for i in range(len(builtCars)):
            call(get(builtCars[i].userData.api, "setSteam"), t, params)

    consist.userData.consist = Obj(cars=builtCars, couplings=couplings, track=track, couplerGap=couplerGap,
        totalMassKg=totalMassKg, totalLength=totalLength, gauge=gauge, wheelProfile=wheelProfile,
        minCurveRadius=requiredMinCurveRadius, allowTightCurve=allowTightCurve)

    K.applyShadowDefaults(consist)
    return expose(consist, Obj(setDoorsOpen=setDoorsOpen, setPantographHeight=setPantographHeight, setSteam=setSteam),
        Obj(leadFront=builtCars[0].userData.anchors.couplerFront, tailRear=builtCars[len(builtCars)
        - 1].userData.anchors.couplerRear), Obj(carCount=len(builtCars), totalMassKg=totalMassKg,
        totalLength=totalLength, gauge=gauge, couplerGap=couplerGap, wheelProfile=wheelProfile))

