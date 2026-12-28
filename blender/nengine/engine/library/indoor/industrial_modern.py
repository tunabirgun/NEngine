# SPDX-License-Identifier: MIT
# Translated from src/library/indoor/industrial_modern.js. Do not edit.
"""NEngine Indoor Era Settings — Enlightenment, Industrial, Modernist & 1980s

   7. createEnlightenmentSalonSetting  (1780 AD, boiserie salon / coffeehouse)
   8. createLineShaftFactorySetting    (1910 AD, brick mill with overhead line shaft)
   9. createModernistPavilionSetting   (1962 AD, glass-and-chrome mid-century pavilion)
  10. createComputerLab1980sSetting    (1985 AD, raised-floor CRT terminal lab)
"""
from ...js import Obj, call, get, rem, text, undefined
from ..arch_compose import composeShell
from ..doors import createDoor, createCabinetUnit, createDrawerUnit
from ..windows import createWindow
from ..wall_controls import createWallControl
from ..furniture import (createWorkbench, createDraftingBench, createLectureStool, createBookcase, createDrawerCabinet,
    createSeminarTable, pairChairToDesk)
from ..seating.index import (createCamelbackSettee, createChippendale, createPavilionChair, createShellLounge,
    createShellOttoman, createRoundTable, createSCantilever, createSeatedCounter, pairSeating)
from ..vessels.index import createVessel, arrangeStems
from ..props import createCoffeeCupAndSaucer, createPocketWatch
from ..instruments import createBrassScales
from ..mechanisms import createOverheadLineShaft
from ..screens import createDisplay
from ..devices import createKeyboard, createMouse, createDeskTelephone
from ..written_media import createCodex, createCoilNotebook, createSheaf, createIndexCardBox
from ..writing_instruments import createWritingInstrument, createInkwell
from ..venue import createWovenRug
from ..botanical_extended import createIndoorPalm
from ..vapor import createVaporPlume
from ...core.emitter_tags import tagEmitter
from .common import (PI, DEG, createSettingBuilder, computeAcoustics, buildPeriodTable, buildFireplaceSurround,
    buildAcousticCeilingGrid, buildTapeRack1980s, buildVenetianBlind)

# ── 7. Enlightenment Salon (1780 AD) ─────────────────────────────────────────
def createEnlightenmentSalonSetting(K, parent, opts=undefined):
    """Late 18th-century Enlightenment boiserie salon (1780 AD, Varengeville proportions).
    Features panelled walls, grand double salon doors, twin Georgian sash windows with
    wind-swaying `createDrape` curtains, a sculpted marble fireplace housing a live
    `createFire({ kind: 'hearth' })`, sparkling `cut_crystal` chandelier with real
    compound-pendulum swing, brass wall sconces & candelabrum, camelback settee &
    Chippendale seating cluster, porcelain coffee service, octavo books, inkwell & quill,
    bookcase, Wedgwood basalt urn, and Qing moon flask.
    """
    if opts is undefined:
        opts = Obj()
    W = 6.40
    D = 4.80
    H = 3.90

    shell = composeShell(K, parent, Obj(prefix="EnlightenmentSalon", name=opts.name, setting=Obj(era=[1760, 1800],
        year=1780, culture=["french", "western_european"], style="rococo", space="indoor"), grid=Obj(x=[3.20, 3.20],
        z=[D], storeys=[H]), floor=Obj(type="boards", seed=9), walls=Obj(back=Obj(type="panelled", height=H,
        thickness=0.28, openings=[Obj(id="salon_door", kind="doorway", bay=0, u=-0.22, w=1.56, h=2.86)]),
        left=Obj(type="panelled", height=H, thickness=0.28, openings=[Obj(id="sash_back", kind="window", u=0.92,
        sill=0.68, w=1.08, h=2.15), Obj(id="sash_front", kind="window", u=-1.08, sill=0.68, w=1.08, h=2.15)]),
        right=Obj(type="panelled", height=H, thickness=0.28), front=Obj(type="panelled", height=H, thickness=0.28)),
        walk=[[-1.82, -1.25], [-1.82, 1.85], [-1.05, 1.92]]), opts)

    b = createSettingBuilder(K, shell, Obj(wind=Obj(speed=2.2, toward=72, gustiness=0.68, roughness="suburb",
        indoorScale=0.36, seed=71)))

    # Fitted double salon doors & twin Georgian sash windows
    door = b.fit("salon_door", "salon_door", createDoor, Obj(variant="door.salon_pair", swing="in"), "door")
    door.userData.api.setOpen(0.18, 0.0)

    sashBack = b.fit("sash_back", "sash_back", createWindow, Obj(variant="window.georgian_sash"), "window")
    sashFront = b.fit("sash_front", "sash_front", createWindow, Obj(variant="window.georgian_sash"), "window")
    call(sashBack.userData.api.setOpen, 0.28)
    call(sashFront.userData.api.setOpen, 0.16)

    # Layered 18th-c. Georgian sash drapery: heavy slate-velvet outer drapes + translucent sheer voile inner panels
    drapeMat = K.mat("#3A4B5C", 0.86, 0, Obj(name="salonVelvetDrape"))
    sheerMat = K.mat("#ECE6DA", 0.78, 0, Obj(name="salonSheerVoile", transparent=True, opacity=0.46))
    brass = K.m.brass
    for tag, zPos, seed in [["back", -0.92, 5], ["front", 1.08, 11]]:
        rodNode = K.anchor(shell, f"{text(shell.name)}.drapeRod.{text(tag)}", -W / 2 + 0.15, 2.98, zPos)
        rodNode.rotation.y = PI / 2
        K.rod(rodNode, brass, [-0.74, 0, 0], [0.74, 0, 0], 0.012, 14).name = f"{text(shell.name)}.rod.{text(tag)}"
        K.rod(rodNode, brass, [-0.64, -0.02, -0.055], [0.64, -0.02, -0.055], 0.007,
            10).name = f"{text(shell.name)}.sheerRod.{text(tag)}"
        for sx in [-1, 1]:
            K.egg(rodNode, brass, sx * 0.77, 0, 0, 0.024, 0.022, 0.022,
                12).name = f"{text(shell.name)}.finial.{text(tag)}.{"r" if sx > 0 else "l"}"
            K.rod(rodNode, brass, [sx * 0.68, 0, -0.14], [sx * 0.68, 0, 0], 0.008,
                10).name = f"{text(shell.name)}.bracket.{text(tag)}.{"r" if sx > 0 else "l"}"
        leftP = K.dynamic(rodNode, f"{text(shell.name)}.drape.{text(tag)}.L", -0.70, -0.02, 0)
        rightP = K.dynamic(rodNode, f"{text(shell.name)}.drape.{text(tag)}.R", 0.70, -0.02, 0)
        b.addDrapePanel(f"curtain_{text(tag)}_L", leftP, drapeMat, Obj(w=0.70, drop=2.86, s=1, folds=5, fullness=1.95,
            gather=0.27, areal=0.36, back=0.08, seed=seed))
        b.addDrapePanel(f"curtain_{text(tag)}_R", rightP, drapeMat, Obj(w=0.70, drop=2.86, s=-1, folds=5, fullness=1.95,
            gather=0.27, areal=0.36, back=0.08, seed=seed + 3))

        # Lighter inner sheer panel billowing noticeably more than the heavy outer velvet in the breeze
        sheerL = K.dynamic(rodNode, f"{text(shell.name)}.sheer.{text(tag)}.L", -0.60, -0.04, -0.055)
        sheerR = K.dynamic(rodNode, f"{text(shell.name)}.sheer.{text(tag)}.R", 0.60, -0.04, -0.055)
        b.addDrapePanel(f"sheer_{text(tag)}_L", sheerL, sheerMat, Obj(w=0.60, drop=2.78, s=1, folds=6, fullness=1.65,
            gather=0.38, areal=0.13, back=0.05, seed=seed + 21))
        b.addDrapePanel(f"sheer_{text(tag)}_R", sheerR, sheerMat, Obj(w=0.60, drop=2.78, s=-1, folds=6, fullness=1.65,
            gather=0.38, areal=0.13, back=0.05, seed=seed + 27))

    # Sculpted grey-blue marble fireplace surround + live hearth fire
    fireplace = buildFireplaceSurround(K, shell, Obj(name=f"{text(shell.name)}.fireplace", width=1.62, height=1.24,
        depth=0.56, x=1.02, z=-D / 2 + 0.012, yaw=0))
    b.place("fireplace_surround", "fireplace", fireplace, None)

    b.addFire("salon_hearth", Obj(kind="hearth", x=1.02, y=0, z=-D / 2 + 0.44, smoke=True, embers=True, seed=23))

    # Mantel shelf dressing: Wedgwood black basalt urn + brass candlestick pair
    urn = createVessel(K, None, Obj(variant="urn_basalt", height=0.44, name=f"{text(shell.name)}.basaltUrn"))
    b.seatOn("mantel_urn", "vessel", urn, fireplace, Obj(u=0.50, v=0.56, yaw=0))

    stickL = b.addCandleHolder("mantel_stick_left", "candlestick_baluster", Obj(x=0, y=0, z=0))
    b.seatOn("mantel_candle_left", "lamp", stickL, fireplace, Obj(u=0.16, v=0.56, yaw=0))

    stickR = b.addCandleHolder("mantel_stick_right", "candlestick_baluster", Obj(x=0, y=0, z=0))
    b.seatOn("mantel_candle_right", "lamp", stickR, fireplace, Obj(u=0.84, v=0.56, yaw=0))

    # Brass wall sconces mounted cleanly on the boiserie piers
    b.addCandleHolder("sconce_pier", "wall_sconce", Obj(x=-W / 2 + 0.008, y=1.88, z=0.08, yaw=PI / 2))
    b.addCandleHolder("sconce_back", "wall_sconce", Obj(x=-0.18, y=1.88, z=-D / 2 + 0.008, yaw=0))

    # Period chest of drawers right of the fireplace with Qing moon flask & octavo volume
    chest = createDrawerUnit(K, shell, Obj(name=f"{text(shell.name)}.salonChest", x=2.52, z=-D / 2 + 0.28, yaw=0))
    b.place("salon_chest", "storage", chest)

    moonFlask = createVessel(K, None, Obj(variant="moon_flask_qing", height=0.26, name=f"{text(shell.name)}.moonFlask"))
    b.seatOn("qing_moon_flask", "vessel", moonFlask, chest, Obj(u=0.30, v=0.50, yaw=0.12))

    shelfOctavo = createCodex(K, None, Obj(variant="book.octavo_1720", name=f"{text(shell.name)}.shelfOctavo"))
    b.seatOn("chest_octavo", "book", shelfOctavo, chest, Obj(u=0.72, v=0.50, yaw=-0.06))

    # Woven salon carpet defining the conversation cluster
    rug = createWovenRug(K, shell, Obj(name=f"{text(shell.name)}.salonRug", width=3.50, depth=2.65, x=0.42, z=0.38,
        colors=Obj(field="#2E3A48", border="#C19A5B", motif="#D4C7AE", ground="#5A322C", center="#3A4A5B")))
    b.place("salon_rug", "decor", rug, "decor.woven_rug")

    # Seating cluster: carved walnut salon table + camelback settee + pair of Chippendale chairs
    salonTable = buildPeriodTable(K, shell, Obj(name=f"{text(shell.name)}.salonTable", width=1.54, depth=0.84,
        topY=0.77, apronH=0.054, wood="walnut", x=0.42, z=0.24, yaw=0))
    b.place("salon_table", "table", salonTable, None)

    settee = createCamelbackSettee(K, shell, Obj(name=f"{text(shell.name)}.camelbackSettee", x=0.42, z=1.54, yaw=PI,
        wood="mahogany", cover="velvet"))
    b.place("camelback_settee", "sofa", settee)
    b.addSeatsFrom("settee", settee, "Camelback settee")

    chipLeft = createChippendale(K, shell, Obj(name=f"{text(shell.name)}.chippendaleL", wood="mahogany",
        cover="velvet"))
    pairSeating(chipLeft, salonTable, Obj(yaw=-PI / 2, reach=0.24, move=True))
    b.place("chippendale_left", "chair", chipLeft)
    b.addSeatsFrom("chippendale_left", chipLeft, "Left Chippendale chair")

    chipRight = createChippendale(K, shell, Obj(name=f"{text(shell.name)}.chippendaleR", wood="mahogany",
        cover="velvet"))
    pairSeating(chipRight, salonTable, Obj(yaw=PI / 2, reach=0.24, move=True))
    b.place("chippendale_right", "chair", chipRight)
    b.addSeatsFrom("chippendale_right", chipRight, "Right Chippendale chair")

    # Tabletop Enlightenment salon props: candelabrum, coffee cups, octavo book, pamphlets, inkwell & quill
    candelabrum = b.addCandleHolder("table_candelabrum", "candelabrum_three", Obj(x=0, y=0, z=0))
    b.seatOn("salon_candelabrum", "lamp", candelabrum, salonTable, Obj(u=0.50, v=0.34, yaw=0))

    cupA = createCoffeeCupAndSaucer(K, None, Obj(name=f"{text(shell.name)}.coffeeA"))
    b.seatOn("coffee_cup_left", "vessel", cupA, salonTable, Obj(u=0.16, v=0.52, yaw=0.4))

    cupB = createCoffeeCupAndSaucer(K, None, Obj(name=f"{text(shell.name)}.coffeeB"))
    b.seatOn("coffee_cup_right", "vessel", cupB, salonTable, Obj(u=0.85, v=0.46, yaw=-0.6))

    octavo = createCodex(K, None, Obj(variant="book.octavo_1720", name=f"{text(shell.name)}.salonOctavo"))
    b.seatOn("salon_octavo", "book", octavo, salonTable, Obj(u=0.36, v=0.72, yaw=0.08))

    sheets = createSheaf(K, None, Obj(variant="book.manuscript_sheets", name=f"{text(shell.name)}.pamphlets"))
    b.seatOn("salon_pamphlets", "book", sheets, salonTable, Obj(u=0.62, v=0.74, yaw=-0.10))

    inkwell = createInkwell(K, None, Obj(name=f"{text(shell.name)}.salonInkwell"))
    b.seatOn("salon_inkwell", "vessel", inkwell, salonTable, Obj(u=0.24, v=0.24, yaw=0))

    quill = createWritingInstrument(K, None, Obj(variant="quill", name=f"{text(shell.name)}.salonQuill"))
    b.seatOn("salon_quill", "book", quill, salonTable, Obj(u=0.76, v=0.22, yaw=0.5))

    # Centerpiece cut-crystal chandelier suspended over the salon table with real compound-pendulum swing
    b.addHangingLight("crystal_chandelier", "cut_crystal", Obj(x=0.42, z=0.24, ceilingY=H - 0.02, over="table",
        tableY=0.74, drop=1.82, swingDisturbance=[Obj(at=0.4, kind="gust", speed=1.7, duration=1.8, toward=[0.9,
        0.3])]))

    # Staging anchors & reserved slots
    b.addStand("by_hearth", [1.10, 0, -1.35], 0.35, "Warming by marble hearth")
    b.addStand("salon_arrival", [-1.82, 0, -1.15], 0.75, "Entering double salon doors")
    b.addStand("by_sash_window", [-2.25, 0, 1.05], 1.25, "Beside Georgian sash window")

    b.addSlot(Obj(id="chest_timepiece", family="vessel", surface="salon_chest", uv=[0.5, 0.5], yaw=0, clearance=0.28,
        note="Salon chest vessel or timepiece"))
    b.addSlot(Obj(id="hearth_side_chair", family="chair", at=[-0.28, 0, -1.25], yaw=0.65, clearance=0.85,
        note="Fireside reading chair"))

    return b.finalize(Obj(id="enlightenment_salon", label="18th-Century Enlightenment Salon",
        notes="Parisian boiserie salon (1780 AD, Varengeville proportions) with Georgian sash windows and swaying drapery, marble hearth fire, swinging cut-crystal chandelier, sconces, camelback settee, Chippendale chairs, coffee service, and books.",
        defaultLighting="salon_soiree", lightingPresets=Obj(salon_soiree=Obj(label="Candlelit Soirée", year=1780,
        hue="firelight_and_deep_blue", strength="moderate", hueBlend=0.24, softShadows=True,
        daylight=Obj(sunElevation=-7, sunAzimuth=-90, moonElevation=35, moonPhase=0.7), daylightFactor=0.22,
        exposure=Obj(meterAt=[0.42, 1.15, 0.24], biasStops=0.14), white=3200, artificialLevel=1.0, fireLevel=1.0,
        settingBand="candlelit_room", focus=[0.42, 1.15, 0.24]), morning_salon=Obj(label="Morning Salon Daylight",
        year=1780, hue="warm_key_cool_shadow", strength="restrained", hueBlend=0.16, softShadows=True,
        daylight=Obj(sunElevation=30, sunAzimuth=-86, cloud=0.12), daylightFactor=0.20, exposure=Obj(keyLux=12500,
        biasStops=0.34), white=5100, artificialLevel=0.85, fireLevel=0.80, shaftCols=2, shaftRows=4, shaftVisibility=24,
        shaftGain=1.1, settingBand="daylit_room", focus=[0.42, 1.15, 0.24])), views=[Obj(id="hero", target=[0.15, 1.48,
        -0.08], halfHeight=3.25, azimuth=32, elevation=18), Obj(id="hearth_table", target=[0.65, 1.15, -0.55],
        halfHeight=2.35, azimuth=22, elevation=14), Obj(id="sash_curtains", target=[-0.95, 1.45, 0.15], halfHeight=2.55,
        azimuth=42, elevation=14)], acoustics=computeAcoustics(shell.userData.info,
        Obj(floorMaterial="oak_boards_and_woven_carpet", wallMaterial="painted_oak_boiserie",
        ceilingMaterial="plaster_cornice", typicalSources=["hearth_crackle", "porcelain_clink", "conversation_murmur",
        "crystal_chime"]))))

# ── 8. Line-Shaft Factory Floor (1910 AD) ────────────────────────────────────
def createLineShaftFactorySetting(K, parent, opts=undefined):
    """Turn-of-the-century brick line-shaft workshop (1910 AD).
    Features brick pier walls, cast-iron columns supporting a steel I-beam and north-lit
    saw-tooth roof, multi-pane industrial clerestory windows with shafts, sliding barn door,
    brass toggle wall switch, rotating overhead line shaft with brass pulleys and leather
    drive belts (`createOverheadLineShaft`), paired workbenches & drafting bench with stools,
    industrial enamel pendant lamps with pendulum sway, drifting dust (`createDustDrift`),
    sunbeam dust motes, and rising steam vapor (`createVaporPlume`).
    """
    if opts is undefined:
        opts = Obj()
    W = 6.60
    D = 4.60
    H = 4.10

    shell = composeShell(K, parent, Obj(prefix="LineShaftFactory", name=opts.name, setting=Obj(era=[1890, 1915],
        year=1910, culture=["british", "american"], style="industrial", space="indoor"), grid=Obj(x=[3.30, 3.30], z=[D],
        storeys=[H]), floor=Obj(type="herringbone", seed=31), parts=[Obj(part="column", id="ironCol", order="cast_iron",
        nodes=[[0, 0], [1, 0], [2, 0], [1, 1]], inset=0.24, diameter=0.22, height=H), Obj(part="beam", id="steelGirder",
        kind="steel", line=Obj({"axis": "x", "at": 0, "from": 0, "to": 2, "offset": 1.12}), y=H - 0.30, width=0.18,
        height=0.30), Obj(part="roof", id="sawtooth", type="sawtooth", cells=[0, 0, 1, 0], y=H, bays=2)],
        walls=Obj(back=Obj(type="brick_pier", height=H, thickness=0.38, openings=[Obj(id="clerestory_left",
        kind="window", bay=0, sill=1.56, w=1.64, h=1.74), Obj(id="clerestory_right", kind="window", bay=1, sill=1.56,
        w=1.64, h=1.74)]), left=Obj(type="brick_pier", height=H, thickness=0.38, openings=[Obj(id="barn_door",
        kind="doorway", u=-1.05, w=1.22, h=2.36), Obj(id="clerestory_side", kind="window", u=1.18, sill=2.52, w=1.24,
        h=1.12)]), right=Obj(type="brick_pier", height=H, thickness=0.38), front=Obj(type="brick_pier", height=H,
        thickness=0.38)), walk=[[-2.25, 1.05], [-0.48, 0.85], [-0.48, 0.15]]), opts)

    b = createSettingBuilder(K, shell, Obj(wind=Obj(speed=6.2, toward=64, gustiness=0.85, roughness="suburb",
        indoorScale=0.32, seed=83)))

    # Fitted industrial sliding barn door, multi-pane clerestory windows, and brass toggle switch
    barnDoor = b.fit("barn_door", "barn_door", createDoor, Obj(variant="door.barn_slider", swing="in"), "door")
    call(barnDoor.userData.api.setOpen, 0.35)

    cLeft = b.fit("clerestory_left", "clerestory_left", createWindow, Obj(variant="window.clerestory"), "window")
    cRight = b.fit("clerestory_right", "clerestory_right", createWindow, Obj(variant="window.clerestory"), "window")
    b.fit("clerestory_side", "clerestory_side", createWindow, Obj(variant="window.clerestory"), "window")
    call(cLeft.userData.api.setOpen, 0.24)
    call(cRight.userData.api.setOpen, 0.18)

    toggleSwitch = createWallControl(K, shell, Obj(variant="device.toggle_switch", x=-W / 2 + 0.008, y=1.26, z=-1.18,
        yaw=PI / 2, name=f"{text(shell.name)}.toggleSwitch"))
    b.place("wall_toggle_switch", "device", toggleSwitch)

    # Rotating overhead power-transmission line shaft with flanged brass pulleys & drive belts
    lineShaft = createOverheadLineShaft(K, shell, Obj(name=f"{text(shell.name)}.lineShaft", x=0.0, y=H - 0.30, z=-1.18,
        length=5.20, dropHeight=1.82, speed=0.55, pulleyOffsets=[-1.72, 0.0, 1.72]))
    b.place("overhead_line_shaft", "mechanism", lineShaft, None)
    def fn(t=undefined, *_):
        lineShaft.userData.api.setTime(t)
    b.addUpdater(fn)

    # Heavy industrial workbenches aligned under the belt stations + foreman's drafting bench
    benchL = createWorkbench(K, shell, Obj(name=f"{text(shell.name)}.workbenchL", x=-1.62, z=-1.18, yaw=0))
    benchR = createWorkbench(K, shell, Obj(name=f"{text(shell.name)}.workbenchR", x=1.62, z=-1.18, yaw=0))
    drafting = createDraftingBench(K, shell, Obj(name=f"{text(shell.name)}.draftingBench", x=1.88, z=1.05, yaw=-0.25))
    b.place("workbench_left", "table", benchL)
    b.place("workbench_right", "table", benchR)
    b.place("drafting_bench", "table", drafting)

    stoolL = createLectureStool(K, shell, Obj(name=f"{text(shell.name)}.stoolL", x=-1.62, z=-0.42, yaw=PI))
    pairChairToDesk(stoolL, benchL)
    b.place("stool_left", "chair", stoolL)
    b.addSeatsFrom("machinist_left", stoolL, "Left workbench stool")

    stoolR = createLectureStool(K, shell, Obj(name=f"{text(shell.name)}.stoolR", x=1.62, z=-0.42, yaw=PI))
    pairChairToDesk(stoolR, benchR)
    b.place("stool_right", "chair", stoolR)
    b.addSeatsFrom("machinist_right", stoolR, "Right workbench stool")

    stoolDraft = createLectureStool(K, shell, Obj(name=f"{text(shell.name)}.stoolDraft", x=2.04, z=1.72, yaw=PI - 0.25))
    pairChairToDesk(stoolDraft, drafting)
    b.place("stool_drafting", "chair", stoolDraft)
    b.addSeatsFrom("foreman_stool", stoolDraft, "Drafting bench stool")

    # Workshop props & precision instruments placed safely on the benches
    scales = createBrassScales(K, None, Obj(name=f"{text(shell.name)}.scales"))
    b.seatOn("bench_scales", "instrument", scales, benchL, Obj(u=0.30, v=0.52, yaw=0.1))

    logbook = createCodex(K, None, Obj(variant="book.bound_notebook_1900", name=f"{text(shell.name)}.shopLog"))
    b.seatOn("shop_logbook", "book", logbook, benchL, Obj(u=0.68, v=0.50, yaw=-0.06))

    pencil = createWritingInstrument(K, None, Obj(variant="pencil", name=f"{text(shell.name)}.shopPencil"))
    b.seatOn("shop_pencil", "book", pencil, benchL, Obj(u=0.86, v=0.68, yaw=0.35))

    watch = createPocketWatch(K, None, Obj(name=f"{text(shell.name)}.pocketWatch"))
    b.seatOn("foreman_watch", "device", watch, benchR, Obj(u=0.34, v=0.54, yaw=0.22))

    ledger = createCodex(K, None, Obj(variant="book.bound_notebook_1900", name=f"{text(shell.name)}.draftLedger"))
    b.seatOn("drafting_ledger", "book", ledger, benchR, Obj(u=0.68, v=0.52, yaw=-0.1))

    # Industrial enamel pendant lights suspended cleanly over the shop floor
    for id, xPos, delay in [["pendant_left", -1.82, 0.2], ["pendant_center", 0.0, 0.5], ["pendant_right", 1.82, 0.8]]:
        b.addHangingLight(id, "enamel_pendant", Obj(x=xPos, z=-0.08, ceilingY=H - 0.04, over="walkway", drop=1.48,
            swingDisturbance=[Obj(at=delay, kind="gust", speed=1.8, duration=1.5, toward=[0.85, 0.45])]))

    # Subtle cast-iron steam exhaust pipe + deterministic vapor plume at back-right corner
    pipeG = K.anchor(shell, f"{text(shell.name)}.steamVent", 2.98, 0, -2.02)
    K.cylOn(pipeG, K.m.castIron, 0, 0, 0, 0.055, 1.48, 16).name = f"{text(shell.name)}.steamPipe"
    K.ring(pipeG, K.m.brass, 0, 1.48, 0, 0.062, 0.012, 18, 8).name = f"{text(shell.name)}.steamFlange"
    steam = createVaporPlume(K, shell, Obj(name=f"{text(shell.name)}.steamPlume", x=2.98, y=1.52, z=-2.02, height=1.65,
        radius=0.16, puffs=26, seed=17))
    b.place("steam_plume", "vapor", steam, None)
    def fn_2(t=undefined, *_):
        steam.userData.api.setAge(rem(t * 0.45, 1))
    b.addUpdater(fn_2)

    # Drifting shop-floor dust (`createDustDrift`) & sunlit clerestory motes (clear of shaft & pendants)
    b.addDust("shop_dust", Obj(area=Obj(minX=-2.8, maxX=2.8, minZ=-1.8, maxZ=1.8), capacity=28, opacity=0.22,
        height=0.14, color=[0.68, 0.58, 0.44], seed=19))
    b.addSunbeamMotes("clerestory_motes", Obj(x=-0.65, y=1.62, z=0.92, width=2.4, height=1.45, depth=1.15, count=48,
        seed=27))

    # Staging anchors & reserved slots
    b.addStand("barn_threshold", [-2.25, 0, 1.05], 1.15, "Entering factory barn slider")
    b.addStand("shop_aisle", [0.05, 0, 0.45], 3.05, "Inspecting overhead line shaft")
    b.addStand("bench_operator", [-0.68, 0, -0.35], 2.85, "Working beside left bench")

    b.addSlot(Obj(id="bench_right_gauge", family="instrument", surface="workbench_right", uv=[0.22, 0.42], yaw=0,
        clearance=0.25, note="Machinist gauge or lamp slot"))
    b.addSlot(Obj(id="floor_crate", family="storage", at=[-2.45, 0, -1.55], yaw=0.15, clearance=0.65,
        note="Corner tool chest or crate"))

    return b.finalize(Obj(id="line_shaft_factory", label="Line-Shaft Factory Floor",
        notes="Brick-pier industrial workshop (1910 AD) with cast-iron columns, north-lit saw-tooth roof, rotating overhead line shaft & belts, clerestory shafts, workbenches, enamel pendants, dust drift, and steam vent.",
        defaultLighting="sawtooth_daylight", lightingPresets=Obj(sawtooth_daylight=Obj(label="Saw-Tooth North Daylight",
        year=1910, hue="verdigris_and_brass", strength="restrained", hueBlend=0.18, softShadows=True,
        daylight=Obj(sunElevation=38, sunAzimuth=-158, cloud=0.18), daylightFactor=0.22, exposure=Obj(keyLux=9500,
        biasStops=0.38), white=5300, artificialLevel=0.90, shaftCols=3, shaftRows=3, shaftVisibility=18, shaftReach=3.4,
        shaftGain=1.25, settingBand="daylit_room", focus=[0, 1.35, -0.65]),
        night_shift=Obj(label="Enamel-Pendant Night Shift", year=1910, hue="warm_key_cool_shadow", strength="moderate",
        hueBlend=0.22, softShadows=True, daylight=Obj(sunElevation=-10, sunAzimuth=-150, moonElevation=30,
        moonPhase=0.6), daylightFactor=0.18, exposure=Obj(meterAt=[0, 1.15, -0.75], biasStops=0.08), white=3400,
        artificialLevel=1.0, settingBand="electric_home", focus=[0, 1.15, -0.75])), views=[Obj(id="hero", target=[0.05,
        1.85, -0.15], halfHeight=3.45, azimuth=32, elevation=16), Obj(id="line_shaft", target=[0.0, 2.35, -0.85],
        halfHeight=2.55, azimuth=22, elevation=10), Obj(id="workbenches", target=[-0.25, 1.15, -0.65], halfHeight=2.45,
        azimuth=36, elevation=18)], acoustics=computeAcoustics(shell.userData.info,
        Obj(floorMaterial="oiled_herringbone_brick", wallMaterial="industrial_brick_pier",
        ceilingMaterial="glazed_iron_sawtooth", typicalSources=["belt_slap_rhythm", "shaft_bearing_hum", "steam_hiss",
        "metal_bench_tools"]))))

# ── 9. Mid-Century Modernist Pavilion (1962 AD) ──────────────────────────────
def createModernistPavilionSetting(K, parent, opts=undefined):
    """International Style / mid-century glass pavilion (1962 AD).
    Features terrazzo flooring with brass strips, chromed cruciform Miesian columns,
    cantilevered concrete roof plane, full-height steel curtain wall with picture window
    and glass terrace door, board-marked concrete wall with floating walnut architectural
    plane and round thermostat, Barcelona pavilion chairs, Eames shell lounge & ottoman,
    Danish round table, Sputnik tungsten chandelier with wind sway, Murano fazzoletto &
    studio glass vessels with arranged stems, mid-century console screen, hardback monograph,
    and indoor parlor palm.
    """
    if opts is undefined:
        opts = Obj()
    W = 6.40
    D = 4.80
    H = 3.18

    shell = composeShell(K, parent, Obj(prefix="ModernistPavilion", name=opts.name, setting=Obj(era=[1958, 1972],
        year=1962, culture=["american", "international"], style="mid_century", space="indoor"), grid=Obj(x=[1.55, 3.30,
        1.55], z=[2.15, 2.65], storeys=[H]), floor=Obj(type="terrazzo", seed=7), parts=[Obj(part="column",
        id="cruciform", order="cruciform", nodes=[[1, 0], [2, 0], [1, 2], [2, 2]], inset=0.24, height=H - 0.18),
        Obj(part="beam", id="steelFrameL", kind="steel", line=Obj({"axis": "z", "at": 1, "from": 0, "to": 2,
        "offset": 0.24}), y=H - 0.18, width=0.14, height=0.18), Obj(part="beam", id="steelFrameR", kind="steel",
        line=Obj({"axis": "z", "at": 2, "from": 0, "to": 2, "offset": -0.24}), y=H - 0.18, width=0.14, height=0.18),
        Obj(part="beam", id="steelFasciaF", kind="steel", line=Obj({"axis": "x", "at": 2, "from": 0, "to": 3,
        "offset": -0.24}), y=H - 0.18, width=0.14, height=0.18), Obj(part="flatSlab", id="roofCanopy", cells=[0, 0, 2,
        0], y=H, thickness=0.20)], walls=Obj(back=Obj(type="curtain_wall", height=H, thickness=0.16,
        openings=[Obj(id="terrace_door", kind="doorway", bay=0, w=0.98, h=2.22), Obj(id="picture_win", kind="window",
        bay=1, sill=0.36, w=2.52, h=2.22)]), left=Obj(type="board_concrete", height=H, thickness=0.26),
        right=Obj(type="curtain_wall", height=H, thickness=0.16), front=Obj(type="curtain_wall", height=H,
        thickness=0.16)), walk=[[-1.92, -1.25], [-1.84, 1.65], [0.25, 1.65], [2.42, 1.65]]), opts)

    b = createSettingBuilder(K, shell, Obj(wind=Obj(speed=2.6, toward=58, gustiness=0.65, roughness="parkland",
        indoorScale=0.30, seed=97)))

    # Fitted frameless glass terrace door, wide picture window & Honeywell round thermostat
    glassDoor = b.fit("terrace_door", "terrace_door", createDoor, Obj(variant="door.glass_leaf", swing="in"), "door")
    glassDoor.userData.api.setOpen(0.24)

    b.fit("picture_window", "picture_win", createWindow, Obj(variant="window.picture"), "window")

    # Minimalist floor-to-ceiling sheer architectural curtain on recessed brushed-steel track
    sheerTrack = K.anchor(shell, f"{text(shell.name)}.sheerTrack", 0, H - 0.035, -D / 2 + 0.28)
    K.box(sheerTrack, K.m.stainless, 0, 0, 0, 2.54, 0.024, 0.028).name = f"{text(shell.name)}.ceilingTrack"
    modSheerMat = K.mat("#EAE6DE", 0.76, 0, Obj(name="modernistSheerVoile", transparent=True, opacity=0.52))
    modSheerL = K.dynamic(sheerTrack, f"{text(shell.name)}.sheerL", -1.24, -0.018, 0)
    modSheerR = K.dynamic(sheerTrack, f"{text(shell.name)}.sheerR", 1.24, -0.018, 0)
    b.addDrapePanel("pavilion_sheer_left", modSheerL, modSheerMat, Obj(w=1.20, drop=H - 0.10, s=1, folds=8,
        fullness=1.65, gather=0.44, areal=0.14, back=0.09, seed=31))
    b.addDrapePanel("pavilion_sheer_right", modSheerR, modSheerMat, Obj(w=1.20, drop=H - 0.10, s=-1, folds=8,
        fullness=1.65, gather=0.44, areal=0.14, back=0.09, seed=37))

    thermostat = createWallControl(K, shell, Obj(variant="device.thermostat", x=-W / 2 + 0.006, y=1.46, z=1.68,
        yaw=PI / 2, name=f"{text(shell.name)}.thermostat"))
    thermostat.userData.api.setHandle(0.45)
    b.place("pavilion_thermostat", "device", thermostat)

    # Floating mid-century walnut architectural feature plane standing proud of the concrete wall
    walnutPlane = K.anchor(shell, f"{text(shell.name)}.walnutPlane", -W / 2 + 0.045, 0, -0.35)
    K.boxOn(walnutPlane, K.m.walnut, 0, 0.08, 0, 0.042, H - 0.18, 2.72).name = f"{text(shell.name)}.walnutPlane.panel"
    for i in range(11):
        K.boxOn(walnutPlane, K.m.oak, 0.028, 0.14, -1.25 + i * 0.25, 0.016, H - 0.30,
            0.032).name = f"{text(shell.name)}.walnutPlane.batten.{i}"

    # Mid-century architectural seating & Danish round table
    roundTable = createRoundTable(K, shell, Obj(name=f"{text(shell.name)}.danishTable", x=0.25, z=0.22, wood="walnut"))
    b.place("danish_round_table", "table", roundTable)

    pavL = createPavilionChair(K, shell, Obj(name=f"{text(shell.name)}.pavilionChairL", x=-0.88, z=0.36, yaw=1.22,
        metal="chrome", cover="leather"))
    b.place("pavilion_chair_left", "chair", pavL)
    b.addSeatsFrom("pavilion_left", pavL, "Left Pavilion chair")

    pavB = createPavilionChair(K, shell, Obj(name=f"{text(shell.name)}.pavilionChairB", x=0.25, z=-1.16, yaw=0.04,
        metal="chrome", cover="leather"))
    b.place("pavilion_chair_back", "chair", pavB)
    b.addSeatsFrom("pavilion_back", pavB, "Back Pavilion chair")

    shellLounge = createShellLounge(K, shell, Obj(name=f"{text(shell.name)}.shellLounge", x=2.08, z=0.56, yaw=-1.32,
        wood="walnut", cover="leather"))
    b.place("shell_lounge", "chair", shellLounge)
    b.addSeatsFrom("shell_lounge", shellLounge, "Shell lounge chair")

    ottoman = createShellOttoman(K, shell, Obj(name=f"{text(shell.name)}.shellOttoman", x=1.24, z=0.34, yaw=-1.32,
        wood="walnut", cover="leather"))
    b.place("shell_ottoman", "chair", ottoman)

    # Low credenza cabinet & mid-century 1955 console screen along the walnut feature wall
    credenza = createCabinetUnit(K, shell, Obj(name=f"{text(shell.name)}.credenza", x=-2.68, z=-0.58, yaw=PI / 2))
    b.place("walnut_credenza", "storage", credenza)

    consoleScreen = createDisplay(K, shell, Obj(variant="screen.console_1955", x=-2.78, z=0.85, yaw=PI / 2,
        name=f"{text(shell.name)}.consoleScreen"))
    b.addScreen("console_tv", consoleScreen, Obj(mode="picture", on=True))
    b.place("console_screen", "screen", consoleScreen)

    # Murano handkerchief glass vase, Smaland bud vase, studio ceramic bottle, architectural hardback
    murano = createVessel(K, None, Obj(variant="fazzoletto_murano", height=0.19, content=Obj(fill=0.52, fluid="water"),
        name=f"{text(shell.name)}.muranoVase"))
    arrangeStems(K, murano, Obj(stems=[Obj(kind="olive", count=3, length=0.54), Obj(kind="rose", count=2, length=0.48)],
        seed=15))
    b.seatOn("murano_vase", "vessel", murano, roundTable, Obj(u=0.42, v=0.44, yaw=0.3))

    budVase = createVessel(K, None, Obj(variant="bud_vase_smaland", height=0.20, content=Obj(fill=0.46, fluid="water"),
        name=f"{text(shell.name)}.smalandVase"))
    b.seatOn("smaland_vase", "vessel", budVase, roundTable, Obj(u=0.66, v=0.36, yaw=0))

    hardback = createCodex(K, None, Obj(variant="book.royal_hardback", name=f"{text(shell.name)}.monograph"))
    b.seatOn("architecture_monograph", "book", hardback, roundTable, Obj(u=0.52, v=0.74, yaw=-0.15))

    studioBottle = createVessel(K, None, Obj(variant="bottle_studio", height=0.22,
        name=f"{text(shell.name)}.studioBottle"))
    b.seatOn("credenza_bottle", "vessel", studioBottle, credenza, Obj(u=0.35, v=0.52, yaw=0.2))

    glassCyl = createVessel(K, None, Obj(variant="cylinder_glass", height=0.20, content=Obj(fill=0.5, fluid="water"),
        name=f"{text(shell.name)}.glassCyl"))
    b.seatOn("credenza_glass", "vessel", glassCyl, credenza, Obj(u=0.68, v=0.52, yaw=0))

    # Architectural potted parlor palm beside the glass curtain wall
    palm = createIndoorPalm(K, shell, Obj(name=f"{text(shell.name)}.parlorPalm", x=2.52, z=-1.62, scale=1.0,
        vessel="stone", seed=13))
    b.place("indoor_palm", "botanical", palm, None)

    # Mid-century Sputnik chandelier hanging over the Danish round table with subtle air swing
    b.addHangingLight("sputnik_pendant", "sputnik", Obj(x=0.25, z=0.22, ceilingY=H - 0.02, over="table", tableY=0.70,
        drop=1.08, swingDisturbance=[Obj(at=0.5, kind="gust", speed=1.5, duration=1.7, toward=[0.8, 0.5])]))

    # Staging anchors & reserved slots
    b.addStand("terrace_entry", [-2.12, 0, -1.25], 0.62, "Entering from terrace glass door")
    b.addStand("curtain_wall_view", [1.15, 0, -1.45], 2.95, "Looking through curtain wall")
    b.addStand("lounge_host", [-0.65, 0, 1.55], 2.55, "Standing beside lounge seating")

    b.addSlot(Obj(id="table_cocktail", family="vessel", surface="danish_round_table", uv=[0.28, 0.64], yaw=0,
        clearance=0.14, note="Danish table drink glass or ashtray"))
    b.addSlot(Obj(id="terrace_sculpture", family="vessel", at=[2.42, 0, 1.62], yaw=-0.4, clearance=0.55,
        note="Foreground floor sculpture or planter"))

    return b.finalize(Obj(id="modernist_pavilion", label="Mid-Century Modernist Pavilion",
        notes="International Style glass pavilion (1962 AD) with terrazzo floor, chromed cruciform columns, cantilevered roof canopy, walnut architectural plane, Barcelona & shell seating, Sputnik pendant, Murano glass, and 1955 console screen.",
        defaultLighting="pavilion_golden_hour",
        lightingPresets=Obj(pavilion_golden_hour=Obj(label="Golden Hour Curtain Wall", year=1962,
        hue="warm_key_cool_shadow", strength="restrained", hueBlend=0.18, softShadows=True,
        daylight=Obj(sunElevation=24, sunAzimuth=-126, cloud=0.14), daylightFactor=0.20, exposure=Obj(keyLux=21500,
        biasStops=0.08), white=5100, artificialLevel=0.85, screensOn=True, shaftCols=3, shaftRows=2, shaftVisibility=30,
        shaftGain=0.9, settingBand="daylit_room", focus=[0.25, 0.95, 0.22]),
        modernist_evening=Obj(label="Blue-Hour Sputnik Lounge", year=1962, hue="cold_fluorescent_and_tungsten",
        strength="moderate", hueBlend=0.22, softShadows=True, daylight=Obj(sunElevation=-6, sunAzimuth=-140,
        moonElevation=28, moonPhase=0.55), daylightFactor=0.26, exposure=Obj(meterAt=[0.25, 1.05, 0.22],
        biasStops=0.08), white=3600, artificialLevel=1.0, screensOn=True, settingBand="electric_home", focus=[0.25,
        1.05, 0.22])), views=[Obj(id="hero", target=[0.10, 1.25, -0.05], halfHeight=3.15, azimuth=34, elevation=18),
        Obj(id="lounge_sputnik", target=[0.25, 1.15, 0.10], halfHeight=2.25, azimuth=28, elevation=14),
        Obj(id="walnut_plane", target=[-1.15, 1.25, 0.15], halfHeight=2.35, azimuth=46, elevation=14)],
        acoustics=computeAcoustics(shell.userData.info, Obj(floorMaterial="polished_terrazzo",
        wallMaterial="float_glass_and_walnut_concrete", ceilingMaterial="concrete_slab",
        typicalSources=["vinyl_jazz_soft", "glass_clink", "garden_breeze", "terrazzo_footsteps"]))))

# ── 10. 1980s Computer Lab (1985 AD) ─────────────────────────────────────────
def createComputerLab1980sSetting(K, parent, opts=undefined):
    """Mid-1980s university / research computer lab (1985 AD, 0.61 m raised-floor module).
    Features raised access floor tiles, suspended steel T-bar acoustic ceiling grid,
    institutional flush lever door, ribbon picture window, rocker wall switch & thermostat,
    overhead fluorescent battens (`chandelier.batten`), EIA-310 19-inch magnetic tape drive
    rack with animated reels, institutional benches paired with tubular cantilever chairs,
    glowing green-phosphor CRT video terminals (`video_terminal_1978`) and 1984 composite
    monitor (`composite_monitor_1984`) with period keyboards, block mouse, push-button phone,
    coil notebooks, index-card box, and ballpoint pen.
    """
    if opts is undefined:
        opts = Obj()
    W = 6.10
    D = 4.88
    H = 2.86

    shell = composeShell(K, parent, Obj(prefix="ComputerLab1980s", name=opts.name, setting=Obj(era=[1983, 1989],
        year=1985, culture=["american", "international"], style="high_tech", space="indoor"), grid=Obj(x=[3.05, 3.05],
        z=[D], storeys=[H]), floor=Obj(type="raised_access", seed=5), walls=Obj(back=Obj(type="plaster_dado", height=H,
        thickness=0.14, openings=[Obj(id="ribbon_win", kind="window", u=-0.62, sill=1.24, w=2.44, h=1.12)]),
        left=Obj(type="plaster_dado", height=H, thickness=0.14, openings=[Obj(id="lab_door", kind="doorway", u=-1.32,
        w=0.98, h=2.12)]), right=Obj(type="plaster_dado", height=H, thickness=0.14), front=Obj(type="plaster_dado",
        height=H, thickness=0.14)), walk=[[-2.15, 1.32], [-1.35, 0.25], [-0.85, -0.04], [1.65, -0.04]]), opts)

    b = createSettingBuilder(K, shell, Obj(wind=Obj(speed=1.0, toward=45, gustiness=0.25, roughness="suburb",
        indoorScale=0.15, seed=109)))

    # Suspended acoustic ceiling grid (stage cutaway), institutional flush door, window & wall controls
    grid = buildAcousticCeilingGrid(K, shell, Obj(width=W, depth=D, y=H, module=0.61,
        name=f"{text(shell.name)}.acousticGrid"))
    b.place("acoustic_ceiling", "ceiling", grid, None)

    labDoor = b.fit("lab_door", "lab_door", createDoor, Obj(variant="door.flush_lever", swing="in"), "door")
    labDoor.userData.api.setOpen(0.20)

    b.fit("ribbon_window", "ribbon_win", createWindow, Obj(variant="window.picture"), "window")

    # 1980s horizontal aluminum Venetian slatted blinds tilted open to admit daylight & view
    blinds = buildVenetianBlind(K, shell, Obj(name=f"{text(shell.name)}.venetianBlinds", x=-0.62, y=2.31,
        z=-D / 2 + 0.055, width=2.32, drop=1.03, slatCount=18, tilt=38 * DEG))
    b.place("venetian_blinds", "decor", blinds, None)
    def fn(t=undefined, *_):
        blinds.userData.api.setWind(t, b.airAt)
    b.addUpdater(fn)

    rocker = createWallControl(K, shell, Obj(variant="device.rocker_switch", x=-W / 2 + 0.006, y=1.22, z=0.48,
        yaw=PI / 2, name=f"{text(shell.name)}.rockerSwitch"))
    rocker.userData.api.setPressed(0.003)
    b.place("rocker_switch", "device", rocker)

    thermostat = createWallControl(K, shell, Obj(variant="device.thermostat", x=-W / 2 + 0.006, y=1.48, z=0.48,
        yaw=PI / 2, name=f"{text(shell.name)}.labThermostat"))
    thermostat.userData.api.setHandle(0.35)
    b.place("lab_thermostat", "device", thermostat)

    # 19-inch minicomputer magnetic tape drive rack + punch-card drawer cabinet along back-right wall
    tapeRack = buildTapeRack1980s(K, shell, Obj(name=f"{text(shell.name)}.tapeRack", x=2.48, z=-D / 2 + 0.36, yaw=0))
    b.place("minicomputer_tape_rack", "cabinet", tapeRack, None)
    def fn_2(t=undefined, *_):
        tapeRack.userData.api.setTime(t)
    b.addUpdater(fn_2)

    archiveCab = createDrawerCabinet(K, shell, Obj(name=f"{text(shell.name)}.archiveCabinet", x=1.50, z=-D / 2 + 0.28,
        yaw=0))
    b.place("archive_cabinet", "storage", archiveCab)

    cardBoxCab = createIndexCardBox(K, None, Obj(name=f"{text(shell.name)}.cardArchive"))
    b.seatOn("archive_card_box", "book", cardBoxCab, archiveCab, Obj(u=0.45, v=0.52, yaw=0.06))

    # Institutional lab bench tables (2.40 x 1.00 m seminar depth) paired with tubular steel cantilever chairs
    benchA = createSeminarTable(K, shell, Obj(name=f"{text(shell.name)}.labBenchA", x=-1.12, z=-1.64, yaw=0))
    b.place("lab_bench_back", "table", benchA)

    chairA1 = createSCantilever(K, shell, Obj(name=f"{text(shell.name)}.chairA1", metal="chrome", cover="woolTwill"))
    pairSeating(chairA1, benchA, Obj(along=-0.62, yaw=0, reach=0.24, move=True))
    b.place("chair_terminal_1", "chair", chairA1)
    b.addSeatsFrom("operator_1", chairA1, "Terminal 1 operator")

    chairA2 = createSCantilever(K, shell, Obj(name=f"{text(shell.name)}.chairA2", metal="chrome", cover="woolTwill"))
    pairSeating(chairA2, benchA, Obj(along=0.62, yaw=0, reach=0.24, move=True))
    b.place("chair_terminal_2", "chair", chairA2)
    b.addSeatsFrom("operator_2", chairA2, "Terminal 2 operator")

    benchB = createSeminarTable(K, shell, Obj(name=f"{text(shell.name)}.labBenchB", x=1.24, z=0.86, yaw=0))
    b.place("lab_bench_front", "table", benchB)

    chairB1 = createSCantilever(K, shell, Obj(name=f"{text(shell.name)}.chairB1", metal="chrome", cover="woolTwill"))
    pairSeating(chairB1, benchB, Obj(along=-0.18, yaw=0, reach=0.24, move=True))
    b.place("chair_workstation_3", "chair", chairB1)
    b.addSeatsFrom("operator_3", chairB1, "Workstation 3 operator")

    # Helper to add a period-authentic CRT green-phosphor local glow emitter onto a CRT display
    def attachCrtGlow(disp, id):
        glowAnchor = K.anchor(disp, f"{text(disp.name)}.crtGlow", 0, 0.22, 0.24)
        em = tagEmitter(disp, Obj(source="crt_green", count=1, lumens=12, anchor=glowAnchor, group="lab_crts",
            look=Obj(color="#7AE89A", intensity=0.65, distance=2.2, decay=2)))
        def fn(_t=undefined, ctx=undefined, *_):
            em.state.level = 0 if get(ctx.preset, "screensOn") is False else 1
        b.addUpdater(fn)
        return id

    # Workstation 1 (Bench A left): 1978 DEC-style CRT video terminal + keyboard + coil notebook + ballpoint
    term1 = createDisplay(K, None, Obj(variant="screen.video_terminal_1978", name=f"{text(shell.name)}.vtTerm1"))
    b.addScreen("terminal_1", term1, Obj(mode="text", on=True))
    attachCrtGlow(term1, "terminal_1")
    b.seatOn("terminal_1", "screen", term1, benchA, Obj(u=0.22, v=0.28, yaw=0.04))

    kb1 = createKeyboard(K, None, Obj(variant="terminal_keyboard_1978", name=f"{text(shell.name)}.kb1"))
    b.seatOn("keyboard_1", "device", kb1, benchA, Obj(u=0.22, v=0.78, yaw=0.02))

    notebook = createCoilNotebook(K, None, Obj(name=f"{text(shell.name)}.coilNotebook"))
    notebook.userData.api.setOpen(2.6)
    b.seatOn("lab_notebook", "book", notebook, benchA, Obj(u=0.50, v=0.34, yaw=-0.06))

    pen = createWritingInstrument(K, None, Obj(variant="ballpoint", name=f"{text(shell.name)}.ballpoint"))
    b.seatOn("lab_ballpoint", "device", pen, benchA, Obj(u=0.50, v=0.78, yaw=0.35))

    # Workstation 2 (Bench A right): second CRT terminal + 1982 home computer
    term2 = createDisplay(K, None, Obj(variant="screen.video_terminal_1978", name=f"{text(shell.name)}.vtTerm2"))
    b.addScreen("terminal_2", term2, Obj(mode="list", on=True))
    attachCrtGlow(term2, "terminal_2")
    b.seatOn("terminal_2", "screen", term2, benchA, Obj(u=0.78, v=0.28, yaw=-0.04))

    homeComp = createKeyboard(K, None, Obj(variant="home_computer_1982", name=f"{text(shell.name)}.homeComp"))
    b.seatOn("home_computer", "device", homeComp, benchA, Obj(u=0.78, v=0.78, yaw=-0.03))

    # Workstation 3 (Bench B): 1984 composite monitor + office keyboard + block mouse + telephone + manual
    mon3 = createDisplay(K, None, Obj(variant="screen.composite_monitor_1984", name=f"{text(shell.name)}.compMon3"))
    b.addScreen("monitor_3", mon3, Obj(mode="wave", on=True))
    attachCrtGlow(mon3, "monitor_3")
    b.seatOn("composite_monitor", "screen", mon3, benchB, Obj(u=0.42, v=0.28, yaw=0))

    kb3 = createKeyboard(K, None, Obj(variant="office_keyboard_1987", name=f"{text(shell.name)}.kb3"))
    b.seatOn("office_keyboard", "device", kb3, benchB, Obj(u=0.42, v=0.78, yaw=0))

    mouse3 = createMouse(K, None, Obj(variant="block_mouse_1985", name=f"{text(shell.name)}.mouse3"))
    b.seatOn("block_mouse", "device", mouse3, benchB, Obj(u=0.64, v=0.78, yaw=0.08))

    phone = createDeskTelephone(K, None, Obj(variant="push_button_telephone_1975", name=f"{text(shell.name)}.labPhone"))
    b.seatOn("lab_telephone", "device", phone, benchB, Obj(u=0.14, v=0.36, yaw=0.22))

    manual = createCodex(K, None, Obj(variant="book.b_format_paperback", name=f"{text(shell.name)}.labManual"))
    b.seatOn("lab_manual", "book", manual, benchB, Obj(u=0.84, v=0.30, yaw=-0.10))

    cardBoxDesk = createIndexCardBox(K, None, Obj(name=f"{text(shell.name)}.deskCardBox"))
    b.seatOn("desk_card_box", "book", cardBoxDesk, benchB, Obj(u=0.84, v=0.74, yaw=0.05))

    # Overhead twin fluorescent battens suspended cleanly under the acoustic ceiling grid
    b.addHangingLight("batten_left", "batten", Obj(x=-1.16, z=-0.95, ceilingY=H - 0.01, over="walkway", drop=0.44))
    b.addHangingLight("batten_right", "batten", Obj(x=1.24, z=0.42, ceilingY=H - 0.01, over="walkway", drop=0.44))

    # Staging anchors & reserved slots
    b.addStand("by_tape_rack", [2.05, 0, -1.15], 0.35, "Loading tape reel on minicomputer rack")
    b.addStand("lab_entry", [-2.08, 0, 1.25], 1.15, "Entering computer lab door")
    b.addStand("aisle_supervisor", [-0.15, 0, 0.25], 2.75, "Standing in lab aisle")

    b.addSlot(Obj(id="bench_b_coffee", family="vessel", surface="lab_bench_front", uv=[0.16, 0.76], yaw=0,
        clearance=0.14, note="Late-night coffee mug spot"))
    b.addSlot(Obj(id="archive_binder", family="book", surface="archive_cabinet", uv=[0.76, 0.52], yaw=0, clearance=0.22,
        note="System reference manual stack"))

    return b.finalize(Obj(id="computer_lab_1980s", label="1980s Computer Lab",
        notes="Mid-1980s university computer lab (1985 AD) on a 0.61 m raised-access floor with suspended acoustic ceiling grid, fluorescent battens, 19-inch magnetic tape rack, glowing CRT terminals, keyboards, block mouse, and punch-card archives.",
        defaultLighting="fluorescent_lab", lightingPresets=Obj(fluorescent_lab=Obj(label="Fluorescent Lab Overcast",
        year=1985, hue="cold_fluorescent_and_tungsten", strength="restrained", hueBlend=0.18, softShadows=True,
        daylight=Obj(sunElevation=16, sunAzimuth=-156, cloud=0.72), daylightFactor=0.16, exposure=Obj(keyLux=2400,
        biasStops=0.12), white=4400, artificialLevel=1.0, screensOn=True, shaftCols=2, shaftRows=1, shaftVisibility=36,
        shaftGain=0.55, settingBand="office", focus=[0, 1.05, -0.45]),
        late_night_crt=Obj(label="Late-Night CRT Phosphor", year=1985, hue="cold_fluorescent_and_tungsten",
        strength="moderate", hueBlend=0.30, softShadows=True, daylight=Obj(sunElevation=-12, sunAzimuth=-155,
        moonElevation=36, moonPhase=0.65), daylightFactor=0.20, exposure=Obj(meterAt=[-0.85, 1.05, -1.25],
        biasStops=0.12), white=4600, artificialLevel=0.14, screensOn=True, settingBand="screen_lit", focus=[-0.85, 1.05,
        -1.25])), views=[Obj(id="hero", target=[0.05, 1.15, -0.15], halfHeight=2.95, azimuth=32, elevation=18),
        Obj(id="terminals", target=[-0.65, 1.05, -0.95], halfHeight=1.95, azimuth=26, elevation=15),
        Obj(id="rack_workstation", target=[1.25, 1.05, -0.35], halfHeight=2.15, azimuth=24, elevation=14)],
        acoustics=computeAcoustics(shell.userData.info, Obj(floorMaterial="raised_access_tile",
        wallMaterial="institutional_plaster", ceilingMaterial="mineral_acoustic_tile",
        typicalSources=["cooling_fan_hum", "crt_flyback_whine", "mechanical_keystrokes", "tape_drive_chatter",
        "fluorescent_ballast"]))))

