# SPDX-License-Identifier: MIT
# Translated from src/library/indoor/ancient_medieval.js. Do not edit.
"""NEngine Indoor Era Settings — Antiquity & Middle Ages

  1. createRomanAtriumSetting        (60 AD, Vitruvian Pompeian domus)
  2. createMedievalScriptoriumSetting (1420 AD, vaulted abbey carrel bay)
  3. createGothicNaveBaySetting      (1440 AD, High Gothic cathedral nave bay)
"""
import math
from ...js import Obj, default, get, text, undefined
from ..arch_compose import composeShell
from ..doors import createDoor
from ..windows import createWindow
from ..furniture import createLectern
from ..seating.index import createRomanCouch, createIronCurule
from ..vessels.index import createVessel, arrangeStems
from ..written_media import createCodex, createScroll, createWaxTablets
from ..writing_instruments import createWritingInstrument
from ...validation.spatial_tags import tagFurniture, tagSurface
from ..common import solidSpan
from .common import (PI, DEG, createSettingBuilder, computeAcoustics, roomCatchSurfaces, buildBronzeOilLampStand,
    buildGothicPricketTorchere, buildPricketCandle, buildScriptoriumDesk, buildTimberBench, buildStoneMensa)

# ── 1. Roman Atrium (60 AD) ──────────────────────────────────────────────────
def createRomanAtriumSetting(K, parent, opts=undefined):
    """Roman domus atrium (1st c. AD, Vitruvius VI.3 proportions cropped to stage scale).
    Features a sunken impluvium basin with dispersion `water_elements` ripples, four
    Tuscan columns framing the compluvium skylight shaft, Pompeian frescoed dado bands,
    Roman couch & curule chair, terracotta transport amphorae (stand + wall-lean) and
    an antique Attic volute krater heirloom with olive stems, wax tablets & papyrus
    scroll, and twin bronze tripod olive-oil lamps.
    """
    if opts is undefined:
        opts = Obj()
    W = 5.90
    D = 5.50
    H = 3.55
    shell = composeShell(K, parent, Obj(prefix="RomanAtrium", name=opts.name, setting=Obj(era=[-100, 200], year=60,
        culture=["roman"], style="tuscan", space="indoor"), grid=Obj(x=[1.85, 2.20, 1.85], z=[1.55, 2.40, 1.55],
        storeys=[H]), floor=[Obj(type="mosaic", cells=[0, 0, 2, 0], seed=3), Obj(type="mosaic", cells=[0, 2, 2, 2],
        seed=5), Obj(type="mosaic", cells=[0, 1, 0, 1], seed=7), Obj(type="mosaic", cells=[2, 1, 2, 1], seed=9)],
        wells=[Obj(cells=[1, 1, 1, 1], y=-0.22, floor=Obj(type="flagstone", size=0.55, seed=12))], base=Obj(drop=0.50),
        parts=[Obj(part="column", id="tuscan", order="tuscan", nodes=[[1, 1], [2, 1], [1, 2], [2, 2]], diameter=0.44,
        height=3.30), 
# Compluvium roof beams framing the central skylight opening
Obj(part="beam", id="beamBack", kind="timber", line=Obj({"axis": "x", "at": 1, "from": 0, "to": 3}), y=3.30, width=0.24,
    height=0.22), Obj(part="beam", id="beamFront", kind="timber", line=Obj({"axis": "x", "at": 2, "from": 0, "to": 3}),
    y=3.30, width=0.24, height=0.22), Obj(part="beam", id="beamLeft", kind="timber", line=Obj({"axis": "z", "at": 1,
    "from": 0, "to": 3}), y=3.30, width=0.24, height=0.22), Obj(part="beam", id="beamRight", kind="timber",
    line=Obj({"axis": "z", "at": 2, "from": 0, "to": 3}), y=3.30, width=0.24, height=0.22)],
    walls=Obj(back=Obj(type="ashlar", height=H, thickness=0.42, material="limewash", course=0.54, block=1.25,
    openings=[Obj(id="tablinum", kind="doorway", u=0, w=1.48, h=2.55, beyond=True), Obj(id="niche_left", kind="niche",
    u=-2.05, v=1.12, w=0.66, h=1.04, recessDepth=0.30), Obj(id="niche_right", kind="niche", u=2.05, v=1.12, w=0.66,
    h=1.04, recessDepth=0.30)]), left=Obj(type="ashlar", height=H, thickness=0.42, material="limewash", course=0.54,
    block=1.25, openings=[Obj(id="cubiculum", kind="doorway", u=-1.65, w=0.98, h=2.30)]), right=Obj(type="ashlar",
    height=H, thickness=0.42, material="limewash"), front=Obj(type="ashlar", height=H, thickness=0.42,
    material="limewash")), lights=[Obj(id="compluvium", kind="oculus", position=[0, H + 0.05, 0], direction=[0, -1, 0],
    width=2.0, height=1.7)], walk=[[2.12, 2.08], [-1.82, 2.08], [-1.82, 0.58]]), opts)

    b = createSettingBuilder(K, shell, Obj(wind=Obj(speed=1.6, toward=48, gustiness=0.55, roughness="suburb",
        indoorScale=0.38, seed=11)))

    # Marble impluvium basin coping curb (watertight closed boxes flush with floor edge)
    marble = K.mat("#D0C8B8", 0.42, 0.02, Obj(name="atriumMarble"))
    curb = K.anchor(shell, f"{text(shell.name)}.impluviumCurb")
    bw = 2.20
    bd = 2.40
    cw = 0.09
    ch = 0.055
    K.boxOn(curb, marble, 0, 0, -bd / 2 + cw / 2, bw, ch, cw).name = f"{text(shell.name)}.curbBack"
    K.boxOn(curb, marble, 0, 0, bd / 2 - cw / 2, bw, ch, cw).name = f"{text(shell.name)}.curbFront"
    K.boxOn(curb, marble, -bw / 2 + cw / 2, 0, 0, cw, ch, bd - 2 * cw).name = f"{text(shell.name)}.curbLeft"
    K.boxOn(curb, marble, bw / 2 - cw / 2, 0, 0, cw, ch, bd - 2 * cw).name = f"{text(shell.name)}.curbRight"

    # Pompeian First/Second Style frescoed dado & ochre panel moldings on back & left walls
    pompeianRed = K.mat("#7A3628", 0.78, 0.02, Obj(name="pompeianRed"))
    ochreBand = K.mat("#B4864A", 0.80, 0.02, Obj(name="pompeianOchre"))
    darkDado = K.mat("#2A2624", 0.72, 0.04, Obj(name="pompeianDado"))
    fresco = K.anchor(shell, f"{text(shell.name)}.frescoBands")
    def addWallBand(x, y, z, w, h, d, mat, tag):
        K.boxOn(fresco, mat, x, y, z, w, h, d).name = f"{text(shell.name)}.fresco.{text(tag)}"
    # Back wall spans flanking the tablinum doorway (u: -2.95..-0.86 and +0.86..+2.95)
    for sx, tag in [[-1, "bL"], [1, "bR"]]:
        cx = sx * 1.92
        addWallBand(cx, 0, -D / 2 + 0.014, 1.96, 0.92, 0.028, darkDado, f"{text(tag)}.dado")
        addWallBand(cx, 0.92, -D / 2 + 0.018, 1.96, 0.08, 0.036, ochreBand, f"{text(tag)}.rail")
        # Red panels flanking each niche
        for dx in [-0.66, 0.66]:
            addWallBand(cx + dx, 1.04, -D / 2 + 0.012, 0.46, 1.48, 0.024, pompeianRed,
                f"{text(tag)}.pan.{"r" if dx > 0 else "l"}")
        addWallBand(cx, 2.74, -D / 2 + 0.016, 1.96, 0.14, 0.032, ochreBand, f"{text(tag)}.frieze")
    # Left wall fresco bands north of the side doorway (z: -2.56..+0.95)
    addWallBand(-W / 2 + 0.014, 0, -0.82, 0.028, 0.92, 3.42, darkDado, "l.dado")
    addWallBand(-W / 2 + 0.018, 0.92, -0.82, 0.036, 0.08, 3.42, ochreBand, "l.rail")
    for cz, tag in [[-1.85, "lP1"], [-0.82, "lP2"], [0.22, "lP3"]]:
        addWallBand(-W / 2 + 0.012, 1.06, cz, 0.024, 1.54, 0.82, pompeianRed, tag)
    addWallBand(-W / 2 + 0.016, 2.74, -0.82, 0.032, 0.14, 3.42, ochreBand, "l.frieze")

    # Roman unbleached linen velum curtains flanking the axial tablinum threshold (wind-swayed)
    velumRod = K.anchor(shell, f"{text(shell.name)}.tablinumVelum", 0, 2.52, -D / 2 + 0.14)
    K.rod(velumRod, K.m.bronzeDark, [-0.84, 0, 0], [0.84, 0, 0], 0.012, 14).name = f"{text(shell.name)}.velumBar"
    for sx in [-1, 1]:
        K.egg(velumRod, K.m.bronzeDark, sx * 0.87, 0, 0, 0.022, 0.020, 0.020,
            12).name = f"{text(shell.name)}.velumFinial.{"r" if sx > 0 else "l"}"
        K.rod(velumRod, K.m.bronzeDark, [sx * 0.78, 0, -0.14], [sx * 0.78, 0, 0], 0.008,
            10).name = f"{text(shell.name)}.velumBracket.{"r" if sx > 0 else "l"}"
    velumMat = K.mat("#DBD0BC", 0.86, 0, Obj(name="romanLinenVelum"))
    velumL = K.dynamic(velumRod, f"{text(shell.name)}.velumL", -0.80, -0.02, 0)
    velumR = K.dynamic(velumRod, f"{text(shell.name)}.velumR", 0.80, -0.02, 0)
    b.addDrapePanel("tablinum_velum_left", velumL, velumMat, Obj(w=0.78, drop=2.42, s=1, folds=6, fullness=1.85,
        gather=0.30, areal=0.22, back=0.08, seed=4))
    b.addDrapePanel("tablinum_velum_right", velumR, velumMat, Obj(w=0.78, drop=2.42, s=-1, folds=6, fullness=1.85,
        gather=0.30, areal=0.22, back=0.08, seed=8))

    # Impluvium water sheet with real finite-depth dispersion waves
    b.addWater("impluvium_water", Obj(x=0, y=-0.055, z=0, width=1.98, length=2.18, depth=0.165, wind=0.85, toward=48,
        block=0.165, cell=0.048, opacity=0.92, colors=Obj(deep="#173038", shallow="#3A6B6D", foam="#CBD5D2")))

    # Roman seating: triclinium couch overlooking the impluvium + bronze/iron curule seat
    couch = createRomanCouch(K, shell, Obj(name=f"{text(shell.name)}.romanCouch", x=2.22, z=0.0, yaw=-PI / 2,
        wood="walnut", cover="umber.shaded"))
    b.place("roman_couch", "sofa", couch)
    b.addSeatsFrom("couch", couch, "Roman couch")

    curule = createIronCurule(K, shell, Obj(name=f"{text(shell.name)}.curuleChair", x=-1.68, z=-1.82, yaw=0.56,
        metal="bronzeDark", cover="leather"))
    b.place("curule_chair", "chair", curule)
    b.addSeatsFrom("curule", curule, "Curule chair")

    # Carved marble side mensa holding Roman wax tablets, papyrus scroll & bronze stylus
    mensa = buildStoneMensa(K, shell, Obj(name=f"{text(shell.name)}.mensa", width=0.96, depth=0.54, topY=0.62, x=2.10,
        z=-2.02, yaw=0))
    b.place("stone_mensa", "table", mensa, None)

    wax = createWaxTablets(K, None, Obj(name=f"{text(shell.name)}.waxTablets"))
    b.seatOn("wax_tablets", "book", wax, mensa, Obj(u=0.24, v=0.48, yaw=0.10))

    papyrus = createScroll(K, None, Obj(variant="book.papyrus_roll", name=f"{text(shell.name)}.papyrus"))
    papyrus.userData.api.setScroll(0.42)
    b.seatOn("papyrus_scroll", "book", papyrus, mensa, Obj(u=0.78, v=0.42, yaw=-0.14))

    stylus = createWritingInstrument(K, None, Obj(variant="bronze_stylus", name=f"{text(shell.name)}.stylus"))
    b.seatOn("bronze_stylus", "device", stylus, mensa, Obj(u=0.54, v=0.78, yaw=0.45))

    # Vessels: terracotta transport amphora in forged stand + wall-leaning amphora + antique Greek krater heirloom
    ampStand = createVessel(K, shell, Obj(variant="amphora_transport", rest="stand", x=-2.34, z=-0.62, yaw=0.35,
        name=f"{text(shell.name)}.amphoraStand"))
    b.place("amphora_stand", "vessel", ampStand)

    ampLean = createVessel(K, shell, Obj(variant="amphora_transport", rest="lean", x=-2.55, z=-1.65, yaw=PI / 2,
        name=f"{text(shell.name)}.amphoraLean"))
    # Seat toe so the leaning shoulder kisses the frescoed left wall cleanly
    ampLean.position.x = -W / 2 + 0.032 - ampLean.userData.info.lean.wallZ
    b.place("amphora_lean", "vessel", ampLean)

    # Monumental 4th-c. BC Attic volute krater heirloom standing on the mosaic floor below the back-left niche
    krater = createVessel(K, None, Obj(variant="krater_volute", height=0.48, content=Obj(fill=0.48, fluid="water"),
        name=f"{text(shell.name)}.kraterHeirloom"))
    arrangeStems(K, krater, Obj(stems=[Obj(kind="olive", count=4, length=0.88)], seed=5))
    b.seatOn("krater_heirloom", "vessel", krater, shell, Obj(surfaceId=f"{text(shell.name)}.floor", u=0.16, v=0.28,
        yaw=0.25))

    # Twin bronze tripod olive-oil lamps flanking the tablinum doorway
    lampL = buildBronzeOilLampStand(K, shell, Obj(x=-1.04, z=-2.18, height=1.24, name=f"{text(shell.name)}.oilLampL"))
    lampR = buildBronzeOilLampStand(K, shell, Obj(x=1.04, z=-2.18, height=1.24, name=f"{text(shell.name)}.oilLampR"))
    b.place("oil_lamp_left", "lamp", lampL, None)
    b.place("oil_lamp_right", "lamp", lampR, None)
    def fn(_t=undefined, ctx=undefined, *_):
        lvl = default(get(ctx.preset, "artificialLevel"), 1)
        lampL.userData.api.setLevel(lvl)
        lampR.userData.api.setLevel(lvl)
    b.addUpdater(fn)

    # Subtle dust motes in the compluvium light shaft
    b.addSunbeamMotes("compluvium_motes", Obj(x=0, y=1.65, z=0, width=1.8, height=2.9, depth=1.5, count=48, seed=3))

    # Character staging spots + reserved director slots
    b.addStand("impluvium_edge", [-1.62, 0, 0.48], 0.92, "Standing by the impluvium")
    b.addStand("tablinum_threshold", [0.0, 0, -1.78], 0.0, "Tablinum threshold")
    b.addStand("colonnade_entry", [1.85, 0, 1.85], -2.35, "Front colonnade arrival")

    b.addSlot(Obj(id="lararium_left", family="vessel", surface=shell.name, surfaceId=f"{text(shell.name)}.niche_left",
        uv=[0.5, 0.55], yaw=0, clearance=0.42, note="Left atrium display niche"))
    b.addSlot(Obj(id="lararium_right", family="vessel", surface=shell.name, surfaceId=f"{text(shell.name)}.niche_right",
        uv=[0.5, 0.55], yaw=0, clearance=0.42, note="Right atrium lararium niche"))

    return b.finalize(Obj(id="roman_atrium", label="Roman Atrium (Domus)",
        notes="Vitruvian Tuscan atrium (60 AD) with sunken impluvium dispersion water, compluvium shaft, Pompeian dado bands, and antique Attic krater heirloom (allow).",
        customAllow=["vessel.krater_volute"], defaultLighting="compluvium_daylight",
        lightingPresets=Obj(compluvium_daylight=Obj(label="Compluvium Daylight", year=60, hue="warm_key_cool_shadow",
        strength="restrained", hueBlend=0.16, softShadows=True, daylight=Obj(sunElevation=56, sunAzimuth=-38,
        cloud=0.12), daylightFactor=0.28, exposure=Obj(keyLux=14000, biasStops=0.36), white=5300, artificialLevel=0.85,
        settingBand="daylit_room", focus=[0, 1.0, 0]), oil_lamp_evening=Obj(label="Oil-Lamp Evening", year=60,
        hue="moon_and_candle", strength="moderate", hueBlend=0.22, softShadows=True, daylight=Obj(sunElevation=-8,
        sunAzimuth=-110, moonElevation=38, moonPhase=0.7), daylightFactor=0.28, exposure=Obj(meterAt=[0, 1.15, -1.45],
        biasStops=0.15), white=3200, artificialLevel=1.0, settingBand="oil_lamp_room", focus=[0, 1.1, -1.4])),
        views=[Obj(id="hero", target=[0.05, 1.35, -0.15], halfHeight=3.15, azimuth=34, elevation=22),
        Obj(id="impluvium", target=[0.0, 0.85, -0.35], halfHeight=2.35, azimuth=28, elevation=16),
        Obj(id="tablinum_axis", target=[0.0, 1.25, -0.65], halfHeight=2.55, azimuth=12, elevation=12)],
        acoustics=computeAcoustics(shell.userData.info, Obj(floorMaterial="marble_mosaic",
        wallMaterial="lime_fresco_plaster", ceilingMaterial="timber_compluvium",
        extraSurfaces=[Obj(material="water_basin", area=3.33)], typicalSources=["water_lap", "footsteps_stone",
        "courtyard_ambience", "distant_street"]))))

# ── 2. Medieval Scriptorium (1420 AD) ────────────────────────────────────────
def createMedievalScriptoriumSetting(K, parent, opts=undefined):
    """Vaulted monastic scriptorium (1420 AD inside a 13th-c. abbey bay).
    Twin stone lancet windows fitted with stained glass throw coloured light across
    flagstones and oak carrel desks via `createGlassLight`; includes oak monastic
    benches, carved lectern, illuminated codices, parchment scrolls, quills, forged
    iron candle ring chandelier with wind-driven pendulum swing, and desk pricket tapers.
    """
    if opts is undefined:
        opts = Obj()
    W = 6.20
    D = 4.00
    springY = 3.15
    vaultRise = math.hypot(3.10 - 0.32, D - 0.32) / 2
    wallH = springY + vaultRise + 0.16

    shell = composeShell(K, parent, Obj(prefix="MedievalScriptorium", name=opts.name, setting=Obj(era=[1300, 1480],
        year=1420, culture=["western_european"], style="gothic", space="indoor"), grid=Obj(x=[3.10, 3.10], z=[D],
        storeys=[springY]), floor=Obj(type="flagstone", size=0.68, seed=17), parts=[Obj(part="column", id="pier",
        order="gothic", nodes=[[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]], inset=0.24, diameter=0.44,
        height=springY), Obj(part="vault", id="vault", type="rib", cells="each", inset=0.16, y=springY, rib=0.14)],
        walls=Obj(back=Obj(type="ashlar", height=wallH, thickness=0.36, course=0.44, block=1.05,
        openings=[Obj(id="lancet_left", kind="window", bay=0, sill=1.38, w=0.62, h=2.28, profile="lancet"),
        Obj(id="lancet_right", kind="window", bay=1, sill=1.38, w=0.62, h=2.28, profile="lancet")]),
        left=Obj(type="ashlar", height=wallH, thickness=0.36, course=0.44, block=1.05, openings=[Obj(id="door",
        kind="doorway", u=-0.78, w=1.18, h=2.48, profile="round"), Obj(id="armarium", kind="niche", u=0.92, v=0.88,
        w=0.86, h=1.28, recessDepth=0.34)]), right=Obj(type="ashlar", height=wallH, thickness=0.36),
        front=Obj(type="ashlar", height=wallH, thickness=0.36)), walk=[[1.25, 0.92], [-1.72, 0.92]]), opts)

    b = createSettingBuilder(K, shell, Obj(wind=Obj(speed=1.8, toward=35, gustiness=0.55, roughness="suburb",
        indoorScale=0.30, seed=23)))

    # Fitted abbey doorway & twin stained lancet windows with real floor/wall colour projections
    door = b.fit("abbey_door", "door", createDoor, Obj(variant="door.plank_great", swing="in"), "door")
    door.userData.api.setOpen(0.22)

    catchPlanes = roomCatchSurfaces(shell, Obj(floorAlbedo=0.30, wallAlbedo=0.24))
    lancetL = b.fit("lancet_left", "lancet_left", createWindow, Obj(variant="window.lancet"), "window")
    lancetR = b.fit("lancet_right", "lancet_right", createWindow, Obj(variant="window.lancet"), "window")
    b.addGlassLight("glass_left", lancetL, Obj(surfaces=catchPlanes, throwLength=3.4, glow=1.15))
    b.addGlassLight("glass_right", lancetR, Obj(surfaces=catchPlanes, throwLength=3.4, glow=1.15))

    # Twin oak scriptorium writing carrel desks aligned under the north lancets
    deskL = buildScriptoriumDesk(K, shell, Obj(name=f"{text(shell.name)}.deskLeft", width=1.38, depth=0.70, topY=0.76,
        x=-1.55, z=-1.24, yaw=0))
    deskR = buildScriptoriumDesk(K, shell, Obj(name=f"{text(shell.name)}.deskRight", width=1.38, depth=0.70, topY=0.76,
        x=1.55, z=-1.24, yaw=0))
    b.place("desk_left", "desk", deskL, None)
    b.place("desk_right", "desk", deskR, None)

    # Paired monastic oak benches facing the desks
    benchL = buildTimberBench(K, shell, Obj(name=f"{text(shell.name)}.benchLeft", width=1.16, depth=0.40, seatY=0.44,
        x=-1.55, z=-0.46, yaw=PI))
    benchR = buildTimberBench(K, shell, Obj(name=f"{text(shell.name)}.benchRight", width=1.16, depth=0.40, seatY=0.44,
        x=1.55, z=-0.46, yaw=PI))
    b.place("bench_left", "bench", benchL, None)
    b.place("bench_right", "bench", benchR, None)
    b.addSeatsFrom("scribe_left", benchL, "Left scribe bench")
    b.addSeatsFrom("scribe_right", benchR, "Right scribe bench")

    # Monastic reading lectern near the front-right bay
    lectern = createLectern(K, shell, Obj(name=f"{text(shell.name)}.lectern", x=2.38, z=0.85, yaw=-0.78))
    b.place("lectern", "stand", lectern)

    # Written media & quills from NEngine media catalogs
    codexL = createCodex(K, None, Obj(variant="book.book_of_hours_1410", name=f"{text(shell.name)}.codexL"))
    b.seatOn("codex_left", "book", codexL, deskL, Obj(u=0.46, v=0.54, yaw=0.04))

    quillL = createWritingInstrument(K, None, Obj(variant="quill", name=f"{text(shell.name)}.quillL"))
    b.seatOn("quill_left", "book", quillL, deskL, Obj(u=0.76, v=0.62, yaw=-0.42))

    pricketL = buildPricketCandle(K, None, Obj(name=f"{text(shell.name)}.pricketL", group="scriptorium_desks"))
    b.seatOn("candle_left", "lamp", pricketL, deskL, Obj(u=0.18, v=0.34, yaw=0))

    scrollR = createScroll(K, None, Obj(variant="book.parchment_scroll", name=f"{text(shell.name)}.scrollR"))
    scrollR.userData.api.setScroll(0.56)
    b.seatOn("scroll_right", "book", scrollR, deskR, Obj(u=0.44, v=0.52, yaw=-0.06))

    codexR = createCodex(K, None, Obj(variant="book.book_of_hours_1410", name=f"{text(shell.name)}.codexR"))
    codexR.userData.api.setOpen(0)
    b.seatOn("codex_right", "book", codexR, deskR, Obj(u=0.80, v=0.34, yaw=0.12))

    quillR = createWritingInstrument(K, None, Obj(variant="quill", name=f"{text(shell.name)}.quillR"))
    b.seatOn("quill_right", "book", quillR, deskR, Obj(u=0.76, v=0.70, yaw=0.35))

    pricketR = buildPricketCandle(K, None, Obj(name=f"{text(shell.name)}.pricketR", group="scriptorium_desks"))
    b.seatOn("candle_right", "lamp", pricketR, deskR, Obj(u=0.18, v=0.34, yaw=0))

    def fn(_t=undefined, ctx=undefined, *_):
        lvl = default(get(ctx.preset, "artificialLevel"), 1)
        pricketL.userData.api.setLevel(lvl)
        pricketR.userData.api.setLevel(lvl)
    b.addUpdater(fn)

    # Armarium niche illuminated codex (centred cleanly inside the wall recess)
    nicheCodex = createCodex(K, None, Obj(variant="book.book_of_hours_1410", name=f"{text(shell.name)}.nicheCodex"))
    b.seatOn("armarium_codex", "book", nicheCodex, shell, Obj(surfaceId=f"{text(shell.name)}.armarium", u=0.50, v=0.52,
        yaw=PI / 2))

    # Forged iron candle ring hanging cleanly in the vaulted bay with real wind-driven pendulum swing
    b.addHangingLight("iron_ring", "iron_ring", Obj(x=0.0, z=0.25, ceilingY=springY + vaultRise - 0.12, over="walkway",
        drop=2.15, swingDisturbance=[Obj(at=0.5, kind="gust", speed=1.6, duration=1.8, toward=[0.8, 0.6])]))

    # Subtle sunbeam dust motes drifting across the lancet shafts
    b.addSunbeamMotes("lancet_motes", Obj(x=0, y=1.65, z=-0.75, width=3.6, height=2.6, depth=2.2, count=52, seed=19))

    # Character staging & reserved slots
    b.addStand("lectern_reader", [1.45, 0, 1.32], 0.82, "Reading at lectern")
    b.addStand("abbey_entry", [-1.85, 0, 1.05], 1.25, "Entering abbey doorway")
    b.addStand("scriptorium_center", [0.0, 0, 0.85], PI, "Inspecting scriptorium desks")

    b.addSlot(Obj(id="desk_left_inkpot", family="vessel", surface="desk_left", uv=[0.82, 0.34], yaw=0, clearance=0.14,
        note="Left desk ink horn or water cup"))
    b.addSlot(Obj(id="armarium_relic", family="vessel", surface=shell.name, surfaceId=f"{text(shell.name)}.armarium",
        uv=[0.52, 0.55], yaw=0, clearance=0.28, note="Wall armarium central slot"))

    return b.finalize(Obj(id="medieval_scriptorium", label="Medieval Monastic Scriptorium",
        notes="Vaulted abbey scriptorium (1420 AD, 13th-c. stone lancets allowed as abbey fabric) with stained glass light projection, forged iron candle ring, carrel desks, codices, scrolls, and quills.",
        customAllow=["window.lancet"], defaultLighting="north_lancet_daylight",
        lightingPresets=Obj(north_lancet_daylight=Obj(label="North Lancet Daylight", year=1420,
        hue="warm_key_cool_shadow", strength="restrained", hueBlend=0.18, softShadows=True,
        daylight=Obj(sunElevation=42, sunAzimuth=-162, cloud=0.15), daylightFactor=0.14, exposure=Obj(keyLux=7200,
        biasStops=0.42), white=5700, artificialLevel=0.85, shaftCols=1, shaftRows=3, shaftVisibility=20, shaftGain=1.25,
        settingBand="daylit_room", focus=[0, 1.05, -0.8]), vespers_candlelight=Obj(label="Vespers Candlelight",
        year=1420, hue="moon_and_candle", strength="moderate", hueBlend=0.25, softShadows=True,
        daylight=Obj(sunElevation=-9, sunAzimuth=-155, moonElevation=34, moonPhase=0.75), daylightFactor=0.24,
        exposure=Obj(meterAt=[0, 1.15, -0.75], biasStops=0.18), white=3100, artificialLevel=1.0,
        settingBand="candlelit_room", focus=[0, 1.05, -0.75])), views=[Obj(id="hero", target=[0.05, 1.55, -0.25],
        halfHeight=3.10, azimuth=32, elevation=18), Obj(id="carrels", target=[-0.20, 1.05, -0.85], halfHeight=2.15,
        azimuth=24, elevation=14), Obj(id="vaults", target=[0.0, 2.25, -0.20], halfHeight=3.35, azimuth=28,
        elevation=10)], acoustics=computeAcoustics(shell.userData.info, Obj(floorMaterial="limestone_flagstone",
        wallMaterial="dressed_ashlar", ceilingMaterial="stone_rib_vault", typicalSources=["quill_scratch",
        "parchment_turn", "distant_cloister_bell", "footsteps_stone"]))))

# ── 3. Gothic Nave Bay (1440 AD) ─────────────────────────────────────────────
def createGothicNaveBaySetting(K, parent, opts=undefined):
    """Monumental High Gothic cathedral nave bay (1440 AD furnishing inside 13th-c. stone fabric).
    Four clustered piers carry a quadripartite rib vault over triple stained lancet windows
    and an upper stained rose window — all projecting coloured tracery onto the flagstones and
    stone walls via `createGlassLight` alongside volumetric shafts — plus bronze cathedral doors,
    a pierced Gothic balustrade, carved timber choir bench, lectern, forged iron candle ring,
    and tall Gothic sanctuary pricket torchères.
    """
    if opts is undefined:
        opts = Obj()
    W = 5.40
    D = 4.60
    pierH = 3.40
    crown = math.hypot(W - 0.40, D - 0.40) / 2
    wallH = pierH + crown + 0.18

    shell = composeShell(K, parent, Obj(prefix="GothicNaveBay", name=opts.name, setting=Obj(era=[1300, 1500], year=1440,
        culture=["western_european"], style="gothic", space="indoor"), grid=Obj(x=[W], z=[D], storeys=[pierH]),
        floor=Obj(type="flagstone", size=0.74, seed=11), parts=[Obj(part="column", id="pier", order="gothic",
        nodes="all", inset=0.34, diameter=0.56, height=pierH), Obj(part="vault", id="vault", type="rib", cell=[0, 0],
        inset=0.20, y=pierH, rib=0.18), Obj(part="dais", id="chancelStep", material="limestone", width=3.36, depth=1.24,
        height=0.18, at=Obj(x=0, z=-1.64)), Obj(part="balustrade", id="sanctuaryRail", style="gothic", length=1.18,
        at=Obj(x=-1.25, z=-1.04), y=0.18)], walls=Obj(back=Obj(type="ashlar", height=wallH, thickness=0.38, course=0.46,
        block=1.15, openings=[Obj(id="lancet_0", kind="window", bay=0, u=-1.58, sill=1.48, w=0.56, h=2.32,
        profile="lancet"), Obj(id="rose", kind="window", bay=0, u=0.0, sill=3.45, w=1.94, h=1.94, profile="round"),
        Obj(id="lancet_2", kind="window", bay=0, u=1.58, sill=1.48, w=0.56, h=2.32, profile="lancet")]),
        left=Obj(type="ashlar", height=wallH, thickness=0.34, course=0.46, block=1.15, openings=[Obj(id="portal",
        kind="doorway", u=-0.92, w=1.38, h=3.18, profile="round"), Obj(id="lancet_left", kind="window", u=0.92,
        sill=1.75, w=0.58, h=2.55, profile="lancet")]), right=Obj(type="ashlar", height=wallH, thickness=0.34),
        front=Obj(type="ashlar", height=wallH, thickness=0.34)), walk=[[0.85, 1.35], [-1.35, 1.25], [-0.45, 0.25],
        [0.45, -0.35]]), opts)

    b = createSettingBuilder(K, shell, Obj(wind=Obj(speed=1.5, toward=42, gustiness=0.45, roughness="suburb",
        indoorScale=0.25, seed=31)))

    # Fitted monumental bronze portal & all five stained-glass windows
    portal = b.fit("bronze_portal", "portal", createDoor, Obj(variant="door.bronze_pair", swing="in"), "door")
    portal.userData.api.setOpen(0.18, 0.0)

    catchPlanes = roomCatchSurfaces(shell, Obj(floorAlbedo=0.32, wallAlbedo=0.26))
    for wid in ["lancet_0", "lancet_2", "lancet_left"]:
        win = b.fit(wid, wid, createWindow, Obj(variant="window.lancet"), "window")
        b.addGlassLight(f"glass_{text(wid)}", win, Obj(surfaces=catchPlanes, throwLength=4.0, glow=1.2))
    rose = b.fit("rose", "rose", createWindow, Obj(variant="window.rose"), "window")
    b.addGlassLight("glass_rose", rose, Obj(surfaces=catchPlanes, throwLength=4.8, glow=1.25))

    # Carved timber choir bench along the right nave arcade
    choirBench = buildTimberBench(K, shell, Obj(name=f"{text(shell.name)}.choirBench", backed=True, width=2.20,
        depth=0.46, seatY=0.45, backH=1.04, wood="oak", x=1.78, z=0.25, yaw=-PI / 2))
    b.place("choir_bench", "bench", choirBench, None)
    b.addSeatsFrom("choir", choirBench, "Choir bench")

    # Chancel oak lectern + stone credence table holding illuminated choir codex & parchment scroll
    lectern = createLectern(K, shell, Obj(name=f"{text(shell.name)}.choirLectern", x=0.35, y=0.18, z=-1.48, yaw=-0.25))
    b.place("choir_lectern", "stand", lectern)

    credence = buildStoneMensa(K, shell, Obj(name=f"{text(shell.name)}.credenceTable", width=0.92, depth=0.52,
        topY=0.78, x=-0.55, y=0.18, z=-1.62, yaw=0))
    b.place("credence_table", "table", credence, None)

    choirBook = createCodex(K, None, Obj(variant="book.book_of_hours_1410", name=f"{text(shell.name)}.choirCodex"))
    b.seatOn("choir_codex", "book", choirBook, credence, Obj(u=0.32, v=0.50, yaw=0.08))

    choirScroll = createScroll(K, None, Obj(variant="book.parchment_scroll", name=f"{text(shell.name)}.choirScroll"))
    choirScroll.userData.api.setScroll(0.45)
    b.seatOn("choir_scroll", "book", choirScroll, credence, Obj(u=0.74, v=0.52, yaw=-0.10))

    # Twin forged-iron Gothic sanctuary pricket torchères flanking the dais
    torchL = buildGothicPricketTorchere(K, shell, Obj(x=-1.32, y=0.18, z=-1.62, height=1.40, group="nave_torcheres",
        name=f"{text(shell.name)}.torchereL"))
    torchR = buildGothicPricketTorchere(K, shell, Obj(x=1.32, y=0.18, z=-1.62, height=1.40, group="nave_torcheres",
        name=f"{text(shell.name)}.torchereR"))
    b.place("torchere_left", "lamp", torchL, None)
    b.place("torchere_right", "lamp", torchR, None)
    def fn(_t=undefined, ctx=undefined, *_):
        lvl = default(get(ctx.preset, "artificialLevel"), 1)
        torchL.userData.api.setLevel(lvl)
        torchR.userData.api.setLevel(lvl)
    b.addUpdater(fn)

    # Hanging forged-iron cathedral candle ring suspended beneath the vault boss
    b.addHangingLight("iron_ring", "iron_ring", Obj(x=0.0, z=0.12, ceilingY=pierH + crown - 0.18, over="walkway",
        drop=3.10, swingDisturbance=[Obj(at=0.6, kind="gust", speed=1.5, duration=2.2, toward=[0.7, 0.7])]))

    # High nave dust motes catching stained-glass shafts
    b.addSunbeamMotes("nave_motes", Obj(x=0, y=2.4, z=-0.4, width=3.8, height=3.8, depth=3.0, count=64, seed=29))

    # Staging & reserved slots
    b.addStand("nave_center", [-0.32, 0, 0.42], 2.85, "Standing in the nave")
    b.addStand("portal_entry", [-1.62, 0, 1.05], 1.15, "Inside bronze portal")
    b.addStand("chancel_lectern", [-0.08, 0.18, -1.35], 0.35, "At chancel lectern")

    b.addSlot(Obj(id="chancel_center", family="table", at=[0, 0.18, -1.85], yaw=0, clearance=0.8,
        note="Sanctuary altar or reliquary position"))
    b.addSlot(Obj(id="lancet_sill_left", family="vessel", surface=shell.name, surfaceId=f"{text(shell.name)}.lancet_0",
        uv=[0.5, 0.5], yaw=0, clearance=0.25, note="Left lancet window ledge"))

    return b.finalize(Obj(id="gothic_nave_bay", label="Gothic Cathedral Nave Bay",
        notes="High Gothic rib-vaulted bay (1440 AD liturgical dressing in 13th-c. abbey/cathedral stonework; 13th-c. lancets allowed as original fabric) with rose & lancet stained-glass projections.",
        customAllow=["window.lancet"], defaultLighting="cathedral_sunbeams",
        lightingPresets=Obj(cathedral_sunbeams=Obj(label="Cathedral Sunbeams", year=1440, hue="warm_key_cool_shadow",
        strength="moderate", hueBlend=0.20, softShadows=True, daylight=Obj(sunElevation=44, sunAzimuth=-166,
        cloud=0.08), daylightFactor=0.09, exposure=Obj(keyLux=11000, biasStops=0.40), white=6200, artificialLevel=0.70,
        shaftCols=1, shaftRows=3, shaftVisibility=16, shaftReach=3.6, shaftGain=1.35, settingBand="daylit_room",
        focus=[0, 1.35, -0.4]), vigil_candlelight=Obj(label="Vigil Candlelight", year=1440, hue="moon_and_candle",
        strength="moderate", hueBlend=0.28, softShadows=True, daylight=Obj(sunElevation=-11, sunAzimuth=-160,
        moonElevation=42, moonPhase=0.85), daylightFactor=0.20, exposure=Obj(meterAt=[0, 1.3, -0.5], biasStops=0.22),
        white=3000, artificialLevel=1.0, settingBand="candlelit_room", focus=[0, 1.3, -0.5])), views=[Obj(id="hero",
        target=[0.0, 2.55, -0.25], halfHeight=4.15, azimuth=28, elevation=14), Obj(id="stained_floor", target=[-0.15,
        1.45, -0.35], halfHeight=3.05, azimuth=32, elevation=22), Obj(id="rose_vault", target=[0.0, 3.85, -0.55],
        halfHeight=3.25, azimuth=22, elevation=8)], acoustics=computeAcoustics(shell.userData.info,
        Obj(floorMaterial="limestone_flagstone", wallMaterial="limestone_ashlar",
        ceilingMaterial="high_stone_rib_vault", typicalSources=["choral_reverberation", "footsteps_echo",
        "bronze_door_latch", "candle_air"]))))

