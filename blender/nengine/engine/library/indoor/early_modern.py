# SPDX-License-Identifier: MIT
# Translated from src/library/indoor/early_modern.js. Do not edit.
"""NEngine Indoor Era Settings — Renaissance, Ottoman & Japanese

  4. createRenaissanceStudioloSetting (1550 AD, Gubbio/Urbino scholar's cabinet)
  5. createOttomanMedreseSetting      (1600 AD, Sinan-era domed cell & arcade)
  6. createJapaneseWashitsuSetting    (1965 AD, 8-mat sukiya washitsu & veranda)
"""
from ...js import Obj, call, default, fixed, get, text, undefined
from ..arch_compose import composeShell
from ..arch.rules import TATAMI
from ..doors import createDoor
from ..windows import createWindow
from ..furniture import createLectern
from ..seating.index import (createSavonarola, createCassapanca, createOttomanDivan, createKangTable, createZaisu,
    pairSeating)
from ..vessels.index import createVessel, arrangeStems
from ..written_media import createCodex
from ..writing_instruments import createWritingInstrument
from ..venue import createWovenRug
from .common import (PI, DEG, createSettingBuilder, computeAcoustics, buildPeriodTable, buildRenaissanceCandelabrum,
    buildBrassTray, buildKakemonoScroll, buildBambooSudare)

# ── 4. Renaissance Studiolo (1550 AD) ────────────────────────────────────────
def createRenaissanceStudioloSetting(K, parent, opts=undefined):
    """Italian Renaissance scholar's studiolo (1550 AD, scaled to the Met Gubbio room
    5.18 × 3.84 m). Features herringbone brick flooring, coffered walnut ceiling joists,
    intarsia walnut cabinet panelling, a recessed mullioned casement window with wind-swaying
    `createDrape` curtains, carved leaf door, Savonarola chair paired to a panelled scholar's
    desk, cassapanca bench, lectern, printed quartos, quills, majolica albarello jars, a
    latten branch chandelier with compound-pendulum swing, and a brass candelabrum.
    """
    if opts is undefined:
        opts = Obj()
    W = 5.10
    D = 3.90
    H = 3.85

    shell = composeShell(K, parent, Obj(prefix="RenaissanceStudiolo", name=opts.name, setting=Obj(era=[1480, 1560],
        year=1550, culture=["italian"], style="renaissance", space="indoor"), grid=Obj(x=[W], z=[D], storeys=[H]),
        floor=Obj(type="herringbone", seed=13), parts=[Obj(part="joistCeiling", id="ceiling", cell=[0, 0], y=H,
        joist=0.09, spacing=0.62, beams=2, material="walnut")], walls=Obj(back=Obj(type="ashlar", height=H,
        thickness=0.38, material="limewash", course=0.52, block=1.2, openings=[Obj(id="door", kind="doorway", u=-1.68,
        w=0.94, h=2.18), Obj(id="niche_a", kind="niche", u=0.42, v=1.32, w=0.62, h=0.96, recessDepth=0.28),
        Obj(id="niche_b", kind="niche", u=1.62, v=1.32, w=0.62, h=0.96, recessDepth=0.28)]), left=Obj(type="ashlar",
        height=H, thickness=0.38, material="limewash", course=0.52, block=1.2, openings=[Obj(id="casement",
        kind="window", u=-0.32, sill=0.96, w=1.38, h=1.54)]), right=Obj(type="ashlar", height=H, thickness=0.38,
        material="limewash"), front=Obj(type="ashlar", height=H, thickness=0.38, material="limewash")), walk=[[-1.68,
        -0.78], [0.28, -0.32], [0.68, 1.28]]), opts)

    b = createSettingBuilder(K, shell, Obj(wind=Obj(speed=2.4, toward=78, gustiness=0.72, roughness="suburb",
        indoorScale=0.42, seed=41)))

    # Fitted Renaissance carved door & recessed mullioned casement window
    door = b.fit("studiolo_door", "door", createDoor, Obj(variant="door.carved_leaf", swing="in"), "door")
    door.userData.api.setOpen(0.14)

    casement = b.fit("mullioned_casement", "casement", createWindow, Obj(variant="window.mullioned_casement"), "window")
    call(casement.userData.api.setOpen, 0.32)

    # Intarsia walnut panelled cabinet wainscoting on inner back & left walls (watertight reliefs)
    intarsia = K.anchor(shell, f"{text(shell.name)}.intarsiaPanelling")
    walnut = K.m.walnut
    oakInlay = K.m.oak
    brass = K.m.brass
    # Back wall intarsia band right of doorway (x: -0.96 .. +2.48 -> width 3.44, center +0.76)
    K.boxOn(intarsia, walnut, 0.76, 0, -D / 2 + 0.018, 3.42, 1.22, 0.036).name = f"{text(shell.name)}.intarsia.backDado"
    K.boxOn(intarsia, walnut, 0.76, 1.22, -D / 2 + 0.026, 3.44, 0.055,
        0.052).name = f"{text(shell.name)}.intarsia.backCornice"
    K.boxOn(intarsia, walnut, 0.76, 2.46, -D / 2 + 0.024, 3.44, 0.07,
        0.048).name = f"{text(shell.name)}.intarsia.backFrieze"
    for i in range(6):
        px = -0.78 + i * 0.62
        K.boxOn(intarsia, oakInlay, px, 0.14, -D / 2 + 0.039, 0.44, 0.94,
            0.010).name = f"{text(shell.name)}.intarsia.bPanel.{i}"
        K.boxOn(intarsia, walnut, px, 0.24, -D / 2 + 0.045, 0.32, 0.74,
            0.008).name = f"{text(shell.name)}.intarsia.bInset.{i}"
    for px in [-0.94, -0.02, 1.02, 2.26]:
        K.boxOn(intarsia, walnut, px, 1.27, -D / 2 + 0.022, 0.10, 1.19,
            0.044).name = f"{text(shell.name)}.intarsia.pilaster.{fixed(px, 1)}"
    # Left wall intarsia dado below and flanking the casement window (window is z = -0.37 .. +1.01)
    K.boxOn(intarsia, walnut, -W / 2 + 0.018, 0, -1.24, 0.036, 2.46,
        1.26).name = f"{text(shell.name)}.intarsia.leftBack"
    K.boxOn(intarsia, oakInlay, -W / 2 + 0.039, 0.22, -1.24, 0.010, 0.88,
        0.86).name = f"{text(shell.name)}.intarsia.leftBackInlay"
    K.boxOn(intarsia, walnut, -W / 2 + 0.018, 0, 0.32, 0.036, 0.92,
        1.80).name = f"{text(shell.name)}.intarsia.leftSillDado"
    K.boxOn(intarsia, walnut, -W / 2 + 0.018, 0, 1.54, 0.036, 2.46,
        0.76).name = f"{text(shell.name)}.intarsia.leftFront"
    K.boxOn(intarsia, walnut, -W / 2 + 0.024, 2.46, 0, 0.048, 0.07, D
        - 0.04).name = f"{text(shell.name)}.intarsia.leftFrieze"

    # Heavy woven Florentine tapestry/wool hangings + carved walnut pelmet valance on the casement
    drapeHolder = K.anchor(shell, f"{text(shell.name)}.casementDrapes", -W / 2 + 0.16, 2.66, 0.32)
    drapeHolder.rotation.y = PI / 2
    K.boxOn(drapeHolder, walnut, 0, -0.02, -0.055, 1.88, 0.125, 0.15).name = f"{text(shell.name)}.drapePelmet"
    K.boxOn(drapeHolder, oakInlay, 0, 0.015, 0.024, 1.80, 0.045, 0.012).name = f"{text(shell.name)}.drapePelmetTrim"
    K.rod(drapeHolder, brass, [-0.88, -0.015, 0], [0.88, -0.015, 0], 0.012, 14).name = f"{text(shell.name)}.drapeRod"
    for sx in [-1, 1]:
        K.egg(drapeHolder, brass, sx * 0.91, -0.015, 0, 0.024, 0.022, 0.022,
            12).name = f"{text(shell.name)}.drapeFinial.{"r" if sx > 0 else "l"}"
    drapeMat = K.mat("#6C322A", 0.90, 0, Obj(name="studioloTapestryWool"))
    leftDrapeNode = K.dynamic(drapeHolder, f"{text(shell.name)}.drapeL", -0.84, -0.035, 0)
    rightDrapeNode = K.dynamic(drapeHolder, f"{text(shell.name)}.drapeR", 0.84, -0.035, 0)
    b.addDrapePanel("curtain_left", leftDrapeNode, drapeMat, Obj(w=0.84, drop=2.52, s=1, folds=6, fullness=2.05,
        gather=0.34, areal=0.42, back=0.09, seed=3))
    b.addDrapePanel("curtain_right", rightDrapeNode, drapeMat, Obj(w=0.84, drop=2.52, s=-1, folds=6, fullness=2.05,
        gather=0.34, areal=0.42, back=0.09, seed=7))

    # Florentine cassapanca bench along the back intarsia wall below the display niches
    cassapanca = createCassapanca(K, shell, Obj(name=f"{text(shell.name)}.cassapanca", x=0.88, z=-1.40, yaw=0,
        wood="walnut", cover="umber.shaded"))
    b.place("cassapanca", "sofa", cassapanca)
    b.addSeatsFrom("cassapanca", cassapanca, "Cassapanca bench")

    # Carved walnut Renaissance scholar's panelled desk & paired Savonarola chair
    desk = buildPeriodTable(K, shell, Obj(name=f"{text(shell.name)}.scholarDesk", width=1.44, depth=0.76, topY=0.76,
        wood="walnut", surfaceType="desk", x=-1.16, z=0.62, yaw=PI / 2))
    b.place("scholar_desk", "desk", desk, None)

    savonarola = createSavonarola(K, shell, Obj(name=f"{text(shell.name)}.savonarola", wood="walnut", cover="leather"))
    pairSeating(savonarola, desk, Obj(yaw=0, reach=0.24, move=True))
    b.place("savonarola", "chair", savonarola)
    b.addSeatsFrom("savonarola", savonarola, "Savonarola desk chair")

    # Humanist reading lectern on the right side
    lectern = createLectern(K, shell, Obj(name=f"{text(shell.name)}.lectern", x=1.78, z=0.72, yaw=-0.92))
    b.place("lectern", "stand", lectern)

    # Renaissance codices, quill, bronze candelabrum & majolica albarello jars
    quartoDesk = createCodex(K, None, Obj(variant="book.quarto_1600", name=f"{text(shell.name)}.quartoDesk"))
    b.seatOn("desk_quarto", "book", quartoDesk, desk, Obj(u=0.46, v=0.54, yaw=0.06))

    quartoClosed = createCodex(K, None, Obj(variant="book.quarto_1600", name=f"{text(shell.name)}.quartoStack"))
    b.seatOn("desk_quarto_closed", "book", quartoClosed, desk, Obj(u=0.80, v=0.30, yaw=-0.18))

    quill = createWritingInstrument(K, None, Obj(variant="quill", name=f"{text(shell.name)}.quill"))
    b.seatOn("desk_quill", "book", quill, desk, Obj(u=0.72, v=0.66, yaw=0.45))

    candelabrum = buildRenaissanceCandelabrum(K, None, Obj(name=f"{text(shell.name)}.candelabrum"))
    b.seatOn("brass_candelabrum", "lamp", candelabrum, desk, Obj(u=0.19, v=0.30, yaw=0.2))
    def fn(_t=undefined, ctx=undefined, *_):
        candelabrum.userData.api.setLevel(default(get(ctx.preset, "artificialLevel"), 1))
    b.addUpdater(fn)

    albarelloA = createVessel(K, None, Obj(variant="albarello_maiolica", name=f"{text(shell.name)}.albarelloA"))
    b.seatOn("albarello_left", "vessel", albarelloA, shell, Obj(surfaceId=f"{text(shell.name)}.niche_a", u=0.50, v=0.55,
        yaw=0.15))

    albarelloB = createVessel(K, None, Obj(variant="albarello_maiolica", content=Obj(fill=0.45, fluid="water"),
        name=f"{text(shell.name)}.albarelloB"))
    arrangeStems(K, albarelloB, Obj(stems=[Obj(kind="olive", count=3, length=0.52), Obj(kind="lavender", count=3,
        length=0.56)], seed=9))
    b.seatOn("albarello_right", "vessel", albarelloB, shell, Obj(surfaceId=f"{text(shell.name)}.niche_b", u=0.50,
        v=0.55, yaw=-0.2))

    # Latten branch chandelier hanging from the coffered ceiling with wind-driven pendulum swing
    b.addHangingLight("latten_chandelier", "latten_branch", Obj(x=0.35, z=0.15, ceilingY=H - 0.05, over="walkway",
        drop=1.56, swingDisturbance=[Obj(at=0.4, kind="gust", speed=1.8, duration=1.6, toward=[0.9, 0.2])]))

    # Sunbeam dust motes drifting across the casement light
    b.addSunbeamMotes("casement_motes", Obj(x=-1.1, y=1.55, z=0.35, width=2.1, height=2.1, depth=1.9, count=44,
        seed=37))

    # Staging anchors & reserved slots
    b.addStand("at_lectern", [1.22, 0, 1.15], 0.65, "Reading at studiolo lectern")
    b.addStand("by_casement", [-1.85, 0, -0.35], 1.45, "Looking out mullioned casement")
    b.addStand("studiolo_center", [0.35, 0, 1.18], 2.95, "Standing in the studiolo")

    b.addSlot(Obj(id="desk_astrolabe", family="instrument", surface="scholar_desk", uv=[0.80, 0.72], yaw=0.2,
        clearance=0.16, note="Scholar desk instrument or inkpot slot"))
    b.addSlot(Obj(id="casement_sill", family="vessel", surface=shell.name, surfaceId=f"{text(shell.name)}.casement",
        uv=[0.5, 0.5], yaw=0, clearance=0.24, note="Recessed casement window ledge"))

    return b.finalize(Obj(id="renaissance_studiolo", label="Renaissance Studiolo",
        notes="High Italian Renaissance scholar cabinet (1550 AD, Gubbio proportions) with intarsia panelling, swaying drapery on a mullioned casement, Savonarola + cassapanca seating, majolica albarello jars, and latten chandelier.",
        defaultLighting="studiolo_afternoon", lightingPresets=Obj(studiolo_afternoon=Obj(label="Tuscan Afternoon",
        year=1550, hue="warm_key_cool_shadow", strength="restrained", hueBlend=0.18, softShadows=True,
        daylight=Obj(sunElevation=28, sunAzimuth=-86, cloud=0.1), daylightFactor=0.18, exposure=Obj(keyLux=10500,
        biasStops=0.38), white=5000, artificialLevel=0.85, shaftCols=2, shaftRows=3, shaftVisibility=22, shaftGain=1.15,
        settingBand="daylit_room", focus=[-0.4, 1.05, 0.3]), candle_study=Obj(label="Evening Candle Study", year=1550,
        hue="firelight_and_deep_blue", strength="moderate", hueBlend=0.24, softShadows=True,
        daylight=Obj(sunElevation=-8, sunAzimuth=-92, moonElevation=32, moonPhase=0.65), daylightFactor=0.22,
        exposure=Obj(meterAt=[-0.35, 1.1, 0.25], biasStops=0.16), white=3100, artificialLevel=1.0,
        settingBand="candlelit_room", focus=[-0.35, 1.1, 0.25])), views=[Obj(id="hero", target=[0.05, 1.40, -0.10],
        halfHeight=2.85, azimuth=34, elevation=19), Obj(id="desk_window", target=[-0.75, 1.15, 0.35], halfHeight=2.05,
        azimuth=42, elevation=15), Obj(id="intarsia_wall", target=[0.45, 1.35, -0.65], halfHeight=2.35, azimuth=18,
        elevation=12)], acoustics=computeAcoustics(shell.userData.info, Obj(floorMaterial="terracotta_brick",
        wallMaterial="walnut_intarsia_and_plaster", ceilingMaterial="coffered_walnut",
        typicalSources=["quill_and_paper", "book_pages", "curtain_rustle", "distant_piazza_bell"]))))

# ── 5. Ottoman Medrese (1600 AD) ─────────────────────────────────────────────
def createOttomanMedreseSetting(K, parent, opts=undefined):
    """Classical Sinan-era Ottoman medrese cell and arcaded courtyard threshold (1600 AD).
    Features a square domed bay on pendentives with a drum window ring, a two-bay pointed
    Ottoman portico arcade, dense turned `window.mashrabiya` & carved stone `window.jali`
    screens casting geometric shadow nets across an Ottoman divan and woven kilim rug,
    Iznik ceramic flasks, enamelled hanging `mosque_lamp` heirloom with pendulum swing,
    bronze mangal brazier fire, and low timber reading table with brass tray and manuscripts.
    """
    if opts is undefined:
        opts = Obj()
    cellW = 4.40
    cellD = 4.40
    porchD = 1.35
    springY = 3.15

    shell = composeShell(K, parent, Obj(prefix="OttomanMedrese", name=opts.name, setting=Obj(era=[1530, 1700],
        year=1600, culture=["ottoman", "islamic"], style="ottoman", space="indoor"), allow=["column.nasrid"],
        grid=Obj(x=[cellW], z=[cellD, porchD], storeys=[springY]), floor=Obj(type="flagstone", size=0.72, seed=21),
        parts=[Obj(part="dome", id="dome", type="pendentive", cell=[0, 0], y=springY, side=cellW, drum=0.48,
        windows=12), Obj(part="arcade", id="porticoArcade", style="ottoman", line=Obj({"axis": "x", "at": 1, "from": 0,
        "to": 1}), bays=2, pitch=cellW / 2, springY=2.15, depth=0.40)], walls=Obj(back=Obj(type="ashlar",
        height=springY + 0.16, thickness=0.26, course=0.46, block=1.10, openings=[Obj(id="door", kind="doorway",
        u=-1.32, w=0.96, h=2.48, profile="round"), Obj(id="niche_left", kind="niche", u=0.18, v=0.94, w=0.68, h=1.08,
        recessDepth=0.30), Obj(id="niche_right", kind="niche", u=1.32, v=0.94, w=0.68, h=1.08, recessDepth=0.30)]),
        left=Obj(type="ashlar", height=springY + 0.16, thickness=0.22, course=0.46, block=1.10,
        openings=[Obj(id="mashrabiya_win", kind="window", u=1.25, sill=0.86, w=1.04, h=1.56), Obj(id="jali_win",
        kind="window", u=-0.35, sill=0.96, w=0.74, h=1.28)]), right=Obj(type="ashlar", height=springY + 0.16,
        thickness=0.22), front=Obj(type="ashlar", height=springY + 0.16, thickness=0.22)), walk=[[1.05, 2.25], [1.05,
        0.85], [0.75, -0.55], [0.45, -1.80], [-0.95, -1.80]]), opts)

    b = createSettingBuilder(K, shell, Obj(wind=Obj(speed=2.0, toward=66, gustiness=0.6, roughness="suburb",
        indoorScale=0.34, seed=47)))

    # Fitted carved wooden cell door + dense mashrabiya & carved jali geometric lattice windows
    door = b.fit("medrese_door", "door", createDoor, Obj(variant="door.carved_leaf", swing="in"), "door")
    door.userData.api.setOpen(0.16)

    mash = b.fit("mashrabiya", "mashrabiya_win", createWindow, Obj(variant="window.mashrabiya", projection=0.26),
        "window")
    call(mash.userData.api.setOpen, 0.36)

    b.fit("jali_screen", "jali_win", createWindow, Obj(variant="window.jali"), "window")

    # Translucent ivory-gold Ottoman silk curtains framing the courtyard arcade threshold
    silkRod = K.anchor(shell, f"{text(shell.name)}.arcadeSilk", 0, 2.38, 1.24)
    K.rod(silkRod, K.m.bronzeDark, [-2.06, 0, 0], [2.06, 0, 0], 0.011, 14).name = f"{text(shell.name)}.silkRod"
    silkMat = K.mat("#E6D9BE", 0.72, 0.04, Obj(name="ottomanSilkSheer", transparent=True, opacity=0.64))
    silkL = K.dynamic(silkRod, f"{text(shell.name)}.silkL", -2.02, -0.02, 0)
    silkR = K.dynamic(silkRod, f"{text(shell.name)}.silkR", 2.02, -0.02, 0)
    b.addDrapePanel("arcade_silk_left", silkL, silkMat, Obj(w=0.92, drop=2.26, s=1, folds=7, fullness=1.78, gather=0.34,
        areal=0.14, back=0.10, seed=13))
    b.addDrapePanel("arcade_silk_right", silkR, silkMat, Obj(w=0.92, drop=2.26, s=-1, folds=7, fullness=1.78,
        gather=0.34, areal=0.14, back=0.10, seed=19))

    # Restrained Iznik cobalt-turquoise ceramic tile dado accents along the back ashlar wall
    iznik = K.anchor(shell, f"{text(shell.name)}.iznikTiles")
    iznikCobalt = K.mat("#234A6E", 0.32, 0.04, Obj(name="iznikCobalt"))
    iznikTurquoise = K.mat("#2E7678", 0.30, 0.04, Obj(name="iznikTurquoise"))
    zBack = -shell.userData.info.depth / 2 + 0.012
    K.boxOn(iznik, iznikCobalt, 0.76, 0.18, zBack, 2.66, 0.68, 0.018).name = f"{text(shell.name)}.iznik.dado"
    K.boxOn(iznik, iznikTurquoise, 0.76, 0.86, zBack + 0.002, 2.66, 0.065,
        0.022).name = f"{text(shell.name)}.iznik.borderTop"
    K.boxOn(iznik, iznikTurquoise, 0.76, 0.12, zBack + 0.002, 2.66, 0.06,
        0.022).name = f"{text(shell.name)}.iznik.borderBot"

    # Woven Ottoman kilim rug laid centrally inside the domed cell
    rug = createWovenRug(K, shell, Obj(name=f"{text(shell.name)}.kilimRug", width=2.86, depth=2.38, x=0.18, z=-0.62,
        colors=Obj(field="#5C2C26", border="#B98C4B", motif="#CBB994", ground="#243C54", center="#7B3C2E")))
    b.place("kilim_rug", "decor", rug, "decor.woven_rug")

    # Low Ottoman divan positioned directly beneath the mashrabiya lattice window
    divan = createOttomanDivan(K, shell, Obj(name=f"{text(shell.name)}.divan", x=-1.66, z=-0.35, yaw=PI / 2,
        wood="walnut", cover="umber.shaded"))
    b.place("ottoman_divan", "sofa", divan)
    b.addSeatsFrom("divan", divan, "Ottoman divan")

    # Low carved study table in front of the divan with brass tray, open manuscripts & quill
    lowTable = createKangTable(K, shell, Obj(name=f"{text(shell.name)}.lowTable", x=-0.25, z=-0.45, yaw=PI / 2,
        wood="walnut"))
    b.place("low_table", "table", lowTable)

    tray = buildBrassTray(K, None, Obj(name=f"{text(shell.name)}.brassTray", radius=0.15))
    b.seatOn("brass_tray", "vessel", tray, lowTable, Obj(u=0.76, v=0.34, yaw=0))

    folio = createCodex(K, None, Obj(variant="book.printed_folio_1623", name=f"{text(shell.name)}.manuscript"))
    b.seatOn("open_manuscript", "book", folio, lowTable, Obj(u=0.28, v=0.48, yaw=0.04))

    quill = createWritingInstrument(K, None, Obj(variant="quill", name=f"{text(shell.name)}.reedPen"))
    b.seatOn("calligraphy_pen", "book", quill, lowTable, Obj(u=0.74, v=0.78, yaw=-0.12))

    # Iznik ceramic bottles in the recessed arched wall niches
    iznikA = createVessel(K, None, Obj(variant="bottle_iznik", height=0.38, name=f"{text(shell.name)}.iznikFlaskA"))
    b.seatOn("iznik_niche_right", "vessel", iznikA, shell, Obj(surfaceId=f"{text(shell.name)}.niche_right", u=0.50,
        v=0.55, yaw=0.2))

    iznikB = createVessel(K, None, Obj(variant="bottle_iznik", height=0.34, content=Obj(fill=0.5, fluid="water"),
        name=f"{text(shell.name)}.iznikFlaskB"))
    arrangeStems(K, iznikB, Obj(stems=[Obj(kind="olive", count=3, length=0.54)], seed=14))
    b.seatOn("iznik_niche_left", "vessel", iznikB, shell, Obj(surfaceId=f"{text(shell.name)}.niche_left", u=0.50,
        v=0.55, yaw=-0.15))

    # Bronze Ottoman mangal brazier fire warming the stone cell
    b.addFire("mangal_brazier", Obj(kind="brazier", x=1.38, z=-1.72, smoke=True, embers=True, seed=19))

    # Enamelled hanging mosque lamp suspended from the pendentive dome crown (earlier heirloom allowed)
    b.addHangingLight("mosque_lamp", "mosque_lamp", Obj(x=0.0, z=-0.68, ceilingY=springY + cellW / 2 + 0.38,
        over="walkway", drop=3.42, swingDisturbance=[Obj(at=0.5, kind="gust", speed=1.6, duration=2.0, toward=[0.85,
        0.45])]))

    # Subtle sunbeam motes drifting through the mashrabiya lattice
    b.addSunbeamMotes("mashrabiya_motes", Obj(x=-0.75, y=1.45, z=-0.75, width=2.4, height=2.0, depth=2.4, count=42,
        seed=53))

    # Staging & reserved slots
    b.addStand("arcade_threshold", [1.10, 0, 2.15], 2.95, "Under Ottoman courtyard arcade")
    b.addStand("by_brazier", [0.58, 0, -1.25], 0.85, "Warming by mangal brazier")
    b.addStand("courtyard_entry", [-1.25, 0, -1.65], 0.35, "Entering medrese cell")

    b.addSlot(Obj(id="tray_cup", family="vessel", surface="low_table", uv=[0.76, 0.50], yaw=0, clearance=0.15,
        note="Coffee or sherbet cup on the brass tray"))
    b.addSlot(Obj(id="courtyard_bench", family="sofa", at=[-1.10, 0, 2.22], yaw=0, clearance=0.9,
        note="Portico gallery seating"))

    return b.finalize(Obj(id="ottoman_medrese", label="Ottoman Medrese Cell & Arcade",
        notes="Sinan-era Ottoman medrese cell (1600 AD; 15th-c. enamelled mosque_lamp allowed as prized endowment heirloom) with pendentive dome, pointed arcade, mashrabiya lattice shadows, Ottoman divan, Iznik flasks, and mangal brazier.",
        customAllow=["chandelier.mosque_lamp"], defaultLighting="medrese_afternoon",
        lightingPresets=Obj(medrese_afternoon=Obj(label="Anatolian Lattice Afternoon", year=1600,
        hue="warm_key_cool_shadow", strength="restrained", hueBlend=0.18, softShadows=True,
        daylight=Obj(sunElevation=32, sunAzimuth=-84, cloud=0.08), daylightFactor=0.20, exposure=Obj(keyLux=13500,
        biasStops=0.34), white=5100, artificialLevel=0.95, fireLevel=0.85, shaftCols=3, shaftRows=3, shaftVisibility=24,
        shaftGain=0.95, settingBand="daylit_room", focus=[-0.25, 0.95, -0.55]),
        lantern_evening=Obj(label="Mosque-Lamp & Brazier Night", year=1600, hue="firelight_and_deep_blue",
        strength="moderate", hueBlend=0.26, softShadows=True, daylight=Obj(sunElevation=-9, sunAzimuth=-88,
        moonElevation=38, moonPhase=0.75), daylightFactor=0.22, exposure=Obj(meterAt=[-0.25, 1.0, -0.55],
        biasStops=0.14), white=3100, artificialLevel=1.0, fireLevel=1.0, settingBand="firelit_room", focus=[-0.25, 1.0,
        -0.55])), views=[Obj(id="hero", target=[0.0, 1.95, -0.25], halfHeight=3.65, azimuth=32, elevation=18),
        Obj(id="divan_lattice", target=[-0.45, 1.15, -0.65], halfHeight=2.35, azimuth=38, elevation=16),
        Obj(id="dome_crown", target=[0.0, 2.85, -0.65], halfHeight=3.15, azimuth=24, elevation=10)],
        acoustics=computeAcoustics(shell.userData.info, Obj(floorMaterial="limestone_flagstone_and_wool_kilim",
        wallMaterial="ashlar_and_iznik_tile", ceilingMaterial="plastered_pendentive_dome",
        typicalSources=["brazier_crackle", "courtyard_fountain", "manuscript_turn", "wooden_lattice_creak"]))))

# ── 6. Japanese Washitsu (1965 AD) ───────────────────────────────────────────
def createJapaneseWashitsuSetting(K, parent, opts=undefined):
    """Eight-mat Japanese washitsu and cypress engawa veranda (1965 AD sukiya room).
    Built strictly on the tatami module (`TATAMI.general.short = 0.92 m`), featuring
    sliding shoji screens casting crisp kumiko lattice shadows, raked karesansui gravel
    wells, a tokonoma alcove with a kakemono scroll and studio ceramic ikebana vase,
    low timber table paired with zaisu floor chairs, and a suspended ribbed paper lantern.
    """
    if opts is undefined:
        opts = Obj()
    half = TATAMI.general.short
    ground = -0.42
    H = 2.46

    shell = composeShell(K, parent, Obj(prefix="JapaneseWashitsu", name=opts.name, setting=Obj(era=[1951, 2020],
        year=1965, culture=["japanese"], style="shoin", space="indoor"), module=half, grid=Obj(x=[1.15, 4], z=[4, 1.15],
        storeys=[H]), floor=Obj(type="tatami", module="general", mats=8, cells=[1, 0, 1, 0]), wells=[Obj(cells=[0, 0, 0,
        1], y=ground, floor=Obj(type="raked_gravel")), Obj(cells=[1, 1, 1, 1], y=ground,
        floor=Obj(type="raked_gravel"))], base=Obj(drop=0.60), parts=[Obj(part="screenBay", id="shoji", type="shoji",
        line=Obj({"axis": "z", "at": 1, "from": 0, "to": 1}), open=0.56, transom="lattice"), Obj(part="engawa",
        id="sideWalk", line=Obj({"axis": "z", "at": 1, "from": 0, "to": 1, "offset": -0.12 - half / 2}), yaw=PI,
        depth=half, deckY=-ground - 0.02, height=2.12, y=ground, eaves=False), Obj(part="engawa", id="frontWalk",
        line=Obj({"axis": "x", "at": 1, "from": 1, "to": 2, "offset": half / 2 + 0.004}), depth=half,
        deckY=-ground - 0.02, y=ground, posts=False), Obj(part="dais", id="stepStone", material="limestone", width=0.74,
        depth=0.34, height=0.20, at=Obj(x=1.32, z=half * 2.575 - 0.18), y=ground), Obj(part="joistCeiling",
        id="ceiling", cells=[1, 0, 1, 0], y=H, joist=0.045, spacing=0.455, beams=0, material="cypress")],
        walls=Obj(back=Obj(type="post_plaster", height=H, openings=[Obj(id="tokonoma", kind="niche", bay=1, u=0.55,
        v=0.12, w=1.72, h=1.96, recessDepth=0.46)])), walk=[[1.92, 0.88], [0.54, 0.88], [-0.62, 0.88]]), opts)

    b = createSettingBuilder(K, shell, Obj(wind=Obj(speed=1.7, toward=74, gustiness=0.52, roughness="parkland",
        indoorScale=0.35, seed=61)))

    # Woven bamboo sudare sun-blind hung across the upper open shoji veranda bay, swaying in the breeze
    sudare = buildBambooSudare(K, shell, Obj(name=f"{text(shell.name)}.verandaSudare", x=-1.24, y=2.02, z=-0.45,
        yaw=PI / 2, width=1.52, drop=0.44))
    b.place("veranda_sudare", "decor", sudare, None)
    def fn(t=undefined, *_):
        sudare.userData.api.setWind(t, b.airAt)
    b.addUpdater(fn)

    # Tokonoma hanging kakemono scroll & minimalist ikebana branch arrangement in stoneware studio vase
    scroll = buildKakemonoScroll(K, shell, Obj(name=f"{text(shell.name)}.tokonomaScroll", x=1.08, y=0.78,
        z=-shell.userData.info.depth / 2 - 0.43, width=0.46, height=1.08))
    b.place("tokonoma_scroll", "decor", scroll, None)

    ikebanaVase = createVessel(K, None, Obj(variant="bottle_studio", height=0.21, content=Obj(fill=0.55, fluid="water"),
        name=f"{text(shell.name)}.tokonomaVase"))
    arrangeStems(K, ikebanaVase, Obj(stems=[Obj(kind="camellia", count=2, length=0.62), Obj(kind="olive", count=2,
        length=0.76)], seed=11))
    b.seatOn("tokonoma_vase", "vessel", ikebanaVase, shell, Obj(surfaceId=f"{text(shell.name)}.tokonoma", u=0.24,
        v=0.55, yaw=0.35))

    # Staggered cypress chigaidana side shelf accent on the left of the tokonoma
    shelf = K.anchor(shell, f"{text(shell.name)}.chigaidana")
    cypress = K.m.oak
    zBack = -shell.userData.info.depth / 2
    K.boxOn(shelf, cypress, -0.62, 0.62, zBack + 0.16, 0.92, 0.028, 0.30).name = f"{text(shell.name)}.chigaidana.low"
    K.boxOn(shelf, cypress, -0.44, 1.04, zBack + 0.16, 0.62, 0.028, 0.28).name = f"{text(shell.name)}.chigaidana.high"
    K.boxOn(shelf, cypress, -0.74, 0.648, zBack + 0.16, 0.028, 0.392,
        0.028).name = f"{text(shell.name)}.chigaidana.post"

    # Low timber chabudai/kang table centred on the 8-mat tatami grid + paired zaisu floor chairs
    lowTable = createKangTable(K, shell, Obj(name=f"{text(shell.name)}.teaTable", x=0.54, z=-0.48, yaw=0,
        wood="walnut"))
    b.place("tea_table", "table", lowTable)

    zaisuFront = createZaisu(K, shell, Obj(name=f"{text(shell.name)}.zaisuFront", wood="walnut", cover="linen"))
    pairSeating(zaisuFront, lowTable, Obj(yaw=0, reach=0.24, move=True))
    b.place("zaisu_front", "chair", zaisuFront)
    b.addSeatsFrom("zaisu_front", zaisuFront, "Front zaisu seat")

    zaisuBack = createZaisu(K, shell, Obj(name=f"{text(shell.name)}.zaisuBack", wood="walnut", cover="linen"))
    pairSeating(zaisuBack, lowTable, Obj(yaw=PI, reach=0.24, move=True))
    b.place("zaisu_back", "chair", zaisuBack)
    b.addSeatsFrom("zaisu_back", zaisuBack, "Back zaisu seat")

    # Tabletop tea & study pieces (glass tea vessel, studio bud vessel, bound journal, pencil)
    teaGlass = createVessel(K, None, Obj(variant="cylinder_glass", height=0.14, content=Obj(fill=0.55, fluid="water"),
        name=f"{text(shell.name)}.teaGlass"))
    b.seatOn("table_tea_vessel", "vessel", teaGlass, lowTable, Obj(u=0.24, v=0.44, yaw=0))

    budVase = createVessel(K, None, Obj(variant="bud_vase_smaland", height=0.16, content=Obj(fill=0.48, fluid="water"),
        name=f"{text(shell.name)}.budVase"))
    b.seatOn("table_bud_vase", "vessel", budVase, lowTable, Obj(u=0.78, v=0.34, yaw=0))

    journal = createCodex(K, None, Obj(variant="book.bound_notebook_1900", name=f"{text(shell.name)}.journal"))
    b.seatOn("table_journal", "book", journal, lowTable, Obj(u=0.48, v=0.52, yaw=-0.08))

    pencil = createWritingInstrument(K, None, Obj(variant="pencil", name=f"{text(shell.name)}.pencil"))
    b.seatOn("table_pencil", "book", pencil, lowTable, Obj(u=0.78, v=0.74, yaw=0.38))

    # Ribbed Akari paper lantern hanging cleanly over the low timber table with veranda breeze swing
    b.addHangingLight("paper_lantern", "paper_lantern", Obj(x=0.54, z=-0.48, ceilingY=H - 0.02, over="table",
        tableY=0.29, drop=0.98, swingDisturbance=[Obj(at=0.3, kind="gust", speed=1.7, duration=1.9, toward=[0.95,
        0.25])]))

    # Staging anchors & reserved slots
    b.addStand("veranda_gaze", [-1.52, -0.02, -0.45], 1.25, "Standing on cypress engawa in open shoji frame")
    b.addStand("tokonoma_view", [1.42, 0, -1.18], 2.75, "Admiring tokonoma alcove")
    b.addStand("tatami_entry", [1.65, 0, 0.68], -1.35, "Stepping onto tatami")

    b.addSlot(Obj(id="tokonoma_incense", family="vessel", surface=shell.name, surfaceId=f"{text(shell.name)}.tokonoma",
        uv=[0.78, 0.55], yaw=0, clearance=0.24, note="Right tokonoma incense burner or vessel"))
    b.addSlot(Obj(id="table_teapot", family="vessel", surface="tea_table", uv=[0.24, 0.72], yaw=0, clearance=0.16,
        note="Low table teapot spot"))

    return b.finalize(Obj(id="japanese_washitsu", label="Japanese Washitsu & Engawa",
        notes="Eight-mat sukiya washitsu (1965 AD) on the 0.92 m tatami module with open sliding shoji lattice, raked gravel garden, tokonoma scroll & ikebana stoneware vase, paired zaisu & kang table, and Akari paper lantern.",
        defaultLighting="shoji_afternoon", lightingPresets=Obj(shoji_afternoon=Obj(label="Afternoon Lattice Shadows",
        year=1965, hue="warm_key_cool_shadow", strength="restrained", hueBlend=0.14, softShadows=True,
        daylight=Obj(sunElevation=23, sunAzimuth=-78, cloud=0.08), daylightFactor=0.16, exposure=Obj(keyLux=14500,
        biasStops=0.34), white=5300, glow=0.52, artificialLevel=0.35, windowShafts=False, settingBand="daylit_room",
        focus=[0.54, 0.75, -0.48]), lantern_twilight=Obj(label="Paper Lantern Twilight", year=1965,
        hue="moon_and_candle", strength="moderate", hueBlend=0.22, softShadows=True, daylight=Obj(sunElevation=-7,
        sunAzimuth=-86, moonElevation=36, moonPhase=0.65), daylightFactor=0.28, exposure=Obj(meterAt=[0.54, 0.85,
        -0.48], biasStops=0.12), white=3300, glow=0.08, artificialLevel=1.0, windowShafts=False,
        settingBand="electric_home", focus=[0.54, 0.85, -0.48])), views=[Obj(id="hero", target=[0.15, 0.88, -0.15],
        halfHeight=2.68, azimuth=36, elevation=20), Obj(id="tokonoma", target=[0.65, 0.95, -0.85], halfHeight=1.95,
        azimuth=24, elevation=14), Obj(id="engawa_shoji", target=[-0.45, 0.95, -0.25], halfHeight=2.25, azimuth=44,
        elevation=16)], acoustics=computeAcoustics(shell.userData.info, Obj(floorMaterial="woven_rush_tatami",
        wallMaterial="earth_plaster_and_washi_paper", ceilingMaterial="cypress_planks",
        extraSurfaces=[Obj(material="raked_granite_gravel", area=9.8)], typicalSources=["shoji_slide", "garden_wind",
        "tea_pour", "distant_cicada"]))))

