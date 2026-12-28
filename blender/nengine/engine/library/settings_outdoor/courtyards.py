# SPDX-License-Identifier: MIT
# Translated from src/library/settings_outdoor/courtyards.js. Do not edit.
"""Courtyard & Contemplative Garden Outdoor Era Settings:
  3. Ottoman / Nasrid Courtyard (`ottoman_courtyard`, ~1485 CE, Nasrid-Early Ottoman Court)
  4. Medieval Cloister Garden (`medieval_cloister`, ~1250 CE, 13th-c. Monastic Cloister)
  5. Japanese Zen Garden (`zen_garden`, ~1650 CE, Early Edo Karesansui Temple Garden)
"""
import math
from ...js import Obj, call, freeze_data, get, is_finite, rem, set_length, take, text, truthy, undefined
from ...validation.spatial_tags import tagSurface
from ..common import seat, uid
from ..arch_compose import composeShell
from ..arch_kit import createArcade, createCoveredWalk, createMuqarnas, createWallBay
from ..arch.parts import archMaterial
from ..arch.geometry import (bar, block, concat, emit, softBlock, turned)
from ..doors import createDoor
from ..windows import createWindow
from ..openings import fitOpening
from ..vessels.index import createVessel
from ..hanging_lights.index import hangFixture
from ..outdoor import createStoneFountain
from ..organics import createBotanicalTree
from ..botanical_extended import createClimbingVine, createFloweringShrub, createHedgeRow
from ..water_elements import createDrips, createFountainWater
from ..weather_elements import createFallingLeaves
from ..terrain.index import (createRakedGravelBed, createSteppingStones, createWaterChannel, groundMaterial,
    waterMaterial)
from .common import (addStagingAnchor, buildOutdoorHarness, createAccentTree, createCurtain, createStoneBench,
    createStoneLantern, createWindowInteriorBay)

PI = math.pi

# ── 3. Ottoman / Nasrid Courtyard (~1485 CE) ─────────────────────────────────
OTTOMAN_COURTYARD_SPEC = freeze_data(Obj(key="ottoman_courtyard", label="Nasrid / Early Ottoman Arcaded Courtyard",
    era=[1460, 1500], year=1485, culture=["islamic", "andalusi", "ottoman"], style="nasrid", region="mediterranean",
    weatherPreset="fair", weatherFields=Obj(wind=2.9, toward=48, cloud=0.16, temperature=25), site=Obj(sunElevation=23,
    sunAzimuth=44), hueScheme="warm_key_cool_shadow", hueStrength="moderate", ev=-0.1, white=5500, groundAlbedo=0.30,
    skyHorizon=-0.22, skyHold=0.78, clouds=0.24, shadowSpan=11.5, defaultCamera=Obj(target=[0.15, 1.95, 0.15],
    azimuth=32, elevation=18, halfHeight=4.35, distance=28)))

def createOttomanCourtyardSetting(K, parent, opts=undefined):
    """Nasrid / Early Ottoman Courtyard: L-shaped two-wing slender marble arcade (`nasrid_arcade`) with
    carved stucco spandrels and turquoise-cobalt glazed *zellij* ceramic tilework dado panels,
    sculpted `muqarnas` hood over a star-carved wooden portal (`door.star_pair`), recessed arched
    upper gallery windows revealing dim vaulted interiors with translucent billowing `arcade_veil`
    curtains, central octagonal marble `createStoneFountain({ physical: true })` driven by real
    ballistic `createFountainWater` fed by four marble water channels (`createWaterChannel`),
    hanging enamelled `mosque_lamp` fixtures swinging gently in the breeze, fruiting bitter-orange
    citrus & cypress trees, climbing garden roses, and cobalt blue-and-white trade vessels.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("OttomanCourtyardSetting", opts.name)
    g = seat(K.anchor(parent, name), opts)

    bayPitch = 1.65
    walkDepth = 2.05
    arcadeTop = 3.75
    wallH = 4.65

    courtSpec = Obj(prefix=f"{text(name)}.Shell", setting=Obj(era=[1460, 1500], year=1485, culture=["islamic",
        "andalusi", "ottoman"], style="nasrid", space="outdoor"), grid=Obj(x=[walkDepth, bayPitch, bayPitch, bayPitch,
        bayPitch], z=[walkDepth, bayPitch, bayPitch, bayPitch], storeys=[wallH]), floor=[Obj(type="flagstone", cells=[0,
        0, 4, 3], size=0.68, seed=11)], parts=[
# Back wing Nasrid marble arcade fronting the courtyard.
Obj(part="arcade", id="backArcade", style="nasrid", bays=4, pitch=bayPitch, springY=2.05, depth=0.34,
    line=Obj({"axis": "x", "at": 1, "from": 1, "to": 5})), 
# Left wing Nasrid marble arcade fronting the courtyard.
Obj(part="arcade", id="leftArcade", style="nasrid", bays=3, pitch=bayPitch, springY=2.05, depth=0.34,
    line=Obj({"axis": "z", "at": 1, "from": 1, "to": 4})), 
# Timber roof over the back arcade gallery.
Obj(part="roof", id="backRoof", type="lean_to", cells=[0, 0, 4, 0], y=arcadeTop, pitch=0.22, eave=0.14), 
# Carved muqarnas hood crowning the central back portal bay.
Obj(part="muqarnas", id="portalMuqarnas", width=1.55, at=Obj(x=1.02, z=-3.28), y=2.58)],
    walls=Obj(back=Obj(type="ashlar", material="limewash", height=wallH, course=0.56, block=1.25,
    openings=[Obj(id="mainPortal", kind="doorway", bay=2, w=1.32, h=2.52), Obj(id="backWinLeft", kind="window", bay=1,
    v=1.15, w=0.96, h=1.48), Obj(id="backWinRight", kind="window", bay=3, v=1.15, w=0.96,
    h=1.48)]), left=Obj(type="ashlar", material="limewash", height=wallH, course=0.56, block=1.25,
    openings=[Obj(id="leftWinA", kind="window", bay=1, v=1.15, w=0.96, h=1.48), Obj(id="leftWinB", kind="window", bay=2,
    v=1.15, w=0.96, h=1.48)])), base=Obj(drop=0.42), walk=[[3.4, -2.45], [-2.95, -2.45], [-2.95, 2.55]])

    shell = composeShell(K, g, courtSpec, Obj(name=f"{text(name)}.court"))
    gx = shell.userData.info.grid.x
    gz = shell.userData.info.grid.z
    x0 = gx[0]
    z0 = gz[0]

    # Fit period Mamluk/Andalusi star-carved wooden double door into the back portal opening.
    portalDoor = fitOpening(K, shell, "mainPortal", createDoor, Obj(name=f"{text(name)}.starPortal",
        variant="star_pair", swing="in"))
    portalDoor.userData.api.setOpen(0.32, 0.14)

    # Turquoise & cobalt glazed geometric ceramic *zellij* / early-Iznik tilework dado along both arcade walls.
    tileTurq = K.mat("#2A6B74", 0.24, 0.06, Obj(name=f"{text(name)}.tileTurquoise"))
    tileCobalt = K.mat("#28436A", 0.22, 0.06, Obj(name=f"{text(name)}.tileCobalt"))
    tileGold = K.mat("#C8B48A", 0.36, 0.04, Obj(name=f"{text(name)}.tileBorder"))
    backW = gx[len(gx) - 1] - x0
    leftD = gz[len(gz) - 1] - z0
    # Back wall dado bands (below window sills, stopping cleanly around portal).
    K.boxOn(g, tileTurq, -2.65, 0.02, z0 + 0.015, 2.75, 0.96, 0.024).name = f"{text(name)}.dadoBackL"
    K.boxOn(g, tileCobalt, -2.65, 0.98, z0 + 0.018, 2.75, 0.11, 0.028).name = f"{text(name)}.dadoBackLBorder"
    K.boxOn(g, tileTurq, 2.38, 0.02, z0 + 0.015, 3.35, 0.96, 0.024).name = f"{text(name)}.dadoBackR"
    K.boxOn(g, tileCobalt, 2.38, 0.98, z0 + 0.018, 3.35, 0.11, 0.028).name = f"{text(name)}.dadoBackRBorder"
    K.boxOn(g, tileGold, 0, 1.09, z0 + 0.018, backW - 0.1, 0.04, 0.024).name = f"{text(name)}.dadoBackTrim"
    # Left wall dado bands.
    K.boxOn(g, tileTurq, x0 + 0.015, 0.02, 0.0, 0.024, 0.96, leftD - 0.12).name = f"{text(name)}.dadoLeft"
    K.boxOn(g, tileCobalt, x0 + 0.018, 0.98, 0.0, 0.028, 0.11, leftD - 0.12).name = f"{text(name)}.dadoLeftBorder"

    windTrees = []
    drapes = []
    hangingLights = []
    waterElements = []

    # ── Recessed see-through interior rooms + wind-driven curtains behind every arcade window ──
    winOpenings = [Obj(op=next((o for o in shell.userData.info.backOpenings if o.id.endswith(".backWinLeft")),
        undefined), side="back", seed=11), Obj(op=next((o for o in shell.userData.info.backOpenings
        if o.id.endswith(".backWinRight")), undefined), side="back", seed=17), Obj(op=next((o
        for o in shell.userData.info.leftOpenings if o.id.endswith(".leftWinA")), undefined), side="left", seed=23),
        Obj(op=next((o for o in shell.userData.info.leftOpenings if o.id.endswith(".leftWinB")), undefined),
        side="left", seed=31)]
    for w in winOpenings:
        if not w.op:
            continue
        isBack = w.side == "back"
        bay = createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.win.{text(w.seed)}",
            x=w.op.u if isBack else x0 - 0.02, y=w.op.v, z=z0 - 0.02 if isBack else -w.op.u,
            yaw=0 if isBack else PI / 2, width=w.op.w - 0.04, height=w.op.h - 0.04, depth=1.15, interior="alcove",
            curtainStyle="arcade_veil", curtainColor="#DFD5C0" if truthy(rem(w.seed, 2)) else "#D4C7AD",
            curtainOpen=0.42, windExposure=0.72, lit=0.58, mullions=[2, 3], frameMaterial="walnut",
            sillMaterial="statuary", glassOpacity=0.14, arched=True, seed=w.seed))
        drapes.append(bay)

    # Translucent breeze-blown silk hangings tucked cleanly under the back arcade arches.
    veilA = createCurtain(K, g, Obj(name=f"{text(name)}.arcadeVeilBackA", style="arcade_veil", color="#E0D6C3",
        width=1.38, height=2.28, openShare=0.56, windExposure=0.92, x=-1.46, y=0.02, z=gz[1] - 0.18, seed=41))
    veilB = createCurtain(K, g, Obj(name=f"{text(name)}.arcadeVeilLeft", style="arcade_veil", color="#DFD2BA",
        width=1.36, height=2.28, openShare=0.54, windExposure=0.92, x=gx[1] - 0.20, y=0.02, z=1.65, yaw=PI / 2,
        seed=53))
    drapes.extend([veilA, veilB])

    # ── Hanging Enamelled Mosque Lamps under the Roofed Back Arcade Wing (1250..1500) ──
    lampCoords = [[-1.46, gz[0] + 1.05], [0.20, gz[0] + 1.05], [1.84, gz[0] + 1.05]]
    for i in range(len(lampCoords)):
        lx, lz = take(lampCoords[i], 2)
        fixture = hangFixture(K, g, Obj(name=f"{text(name)}.mosqueLamp.{i}", variant="mosque_lamp",
            ceilingY=arcadeTop - 0.05, floorY=0, over="walkway", x=lx, z=lz, priority=2))
        fixture.userData.api.setLit(1)
        hangingLights.append(Obj(fixture=fixture, windScale=0.72, gust=0.03))

    # ── Central Marble Octagonal Fountain with Real Dispersion Ripples & Ballistic Water + Four Rills ──
    cx = 1.15
    cz = 0.88
    fountain = createStoneFountain(K, g, Obj(name=f"{text(name)}.centralFountain", shape="octagonal", radius=0.98,
        basinHeight=0.54, tierHeight=1.42, x=cx, z=cz, physical=True, waterColor="#25525E",
        materials=Obj(stone=archMaterial(K, "statuary"), sandstone=archMaterial(K, "limestone")), seed=14))
    fountainWater = createFountainWater(K, fountain, Obj(jetHeight=0.42, nozzles=4, sheet=True, seed=14))
    waterElements.append(Obj(fountain=fountain, element=fountainWater, opts=Obj(flow=1)))

    # Four marble courtyard water channels radiating symmetrically from the central basin (Lions Court grammar).
    createWaterChannel(K, g, Obj(name=f"{text(name)}.rillWest", length=1.55, x=cx - 1.82, z=cz, material="statuary"))
    createWaterChannel(K, g, Obj(name=f"{text(name)}.rillEast", length=1.55, x=cx + 1.82, z=cz, material="statuary"))
    createWaterChannel(K, g, Obj(name=f"{text(name)}.rillNorth", length=1.42, x=cx, z=cz - 1.75, yaw=PI / 2,
        material="statuary"))
    createWaterChannel(K, g, Obj(name=f"{text(name)}.rillSouth", length=1.38, x=cx, z=cz + 1.72, yaw=PI / 2,
        material="statuary"))

    # ── Courtyard Orange (Citrus) & Cypress Trees, Roses, Marble Benches & Blue-and-White Vessels ──
    orangeA = createAccentTree(K, g, Obj(name=f"{text(name)}.orangeNW", variant="citrus", x=-0.78, z=-0.58, height=2.75,
        spread=0.96, planter=True, seed=5))
    orangeB = createAccentTree(K, g, Obj(name=f"{text(name)}.orangeSE", variant="citrus", x=3.15, z=2.38, height=2.65,
        spread=0.92, planter=True, seed=11))
    cypressA = createBotanicalTree(K, g, Obj(name=f"{text(name)}.cypressNE", species="cypress", x=3.25, z=-0.58,
        height=3.95, spread=0.72, planter=True, seed=7))
    cypressB = createBotanicalTree(K, g, Obj(name=f"{text(name)}.cypressSW", species="cypress", x=-0.72, z=2.42,
        height=3.65, spread=0.68, planter=True, seed=13))
    windTrees.extend([orangeA, orangeB, cypressA, cypressB])

    roseA = createFloweringShrub(K, g, Obj(name=f"{text(name)}.roseA", variant="rose", potted=True, vessel="ceramic",
        x=2.65, z=-0.25, height=0.65, spread=0.48, seed=3))
    roseB = createFloweringShrub(K, g, Obj(name=f"{text(name)}.roseB", variant="rose", potted=True, vessel="ceramic",
        x=0.18, z=2.48, height=0.62, spread=0.45, seed=9))
    windTrees.extend([roseA, roseB])

    # Carved marble courtyard benches & museum-measured cobalt blue-and-white trade vessels (1320..1650).
    createStoneBench(K, g, Obj(name=f"{text(name)}.benchBack", x=2.85, z=z0 + 0.56, width=1.52, depth=0.46, height=0.44,
        material="statuary"))
    createStoneBench(K, g, Obj(name=f"{text(name)}.benchLeft", x=x0 + 0.56, z=-0.45, yaw=PI / 2, width=1.52, depth=0.46,
        height=0.44, material="statuary"))

    createVessel(K, g, Obj(name=f"{text(name)}.meipingA", variant="meiping_yuan", x=-0.92, y=0, z=z0 + 0.34))
    createVessel(K, g, Obj(name=f"{text(name)}.albarelloA", variant="albarello_maiolica", x=1.92, y=0, z=z0 + 0.34))
    createVessel(K, g, Obj(name=f"{text(name)}.meipingB", variant="meiping_yuan", x=x0 + 0.34, y=0, z=2.15))

    staging = Obj()
    addStagingAnchor(K, g, staging, "arcadeWalkNorth", Obj(x=0.25, y=0, z=z0 + 1.05, yaw=0, role="walkway"))
    addStagingAnchor(K, g, staging, "arcadeWalkWest", Obj(x=x0 + 1.05, y=0, z=0.95, yaw=PI / 2, role="walkway"))
    addStagingAnchor(K, g, staging, "fountainHero", Obj(x=cx - 0.15, y=0, z=cz + 1.55, yaw=-PI, role="hero"))
    addStagingAnchor(K, g, staging, "benchBackSeat", Obj(x=2.85, y=0, z=z0 + 0.60, yaw=0, role="seat", seatY=0.44))
    addStagingAnchor(K, g, staging, "benchLeftSeat", Obj(x=x0 + 0.60, y=0, z=-0.45, yaw=PI / 2, role="seat",
        seatY=0.44))

    return buildOutdoorHarness(K, g, Obj(spec=OTTOMAN_COURTYARD_SPEC, heightAt=lambda *_: 0, staging=staging,
        drivers=Obj(windTrees=windTrees, drapes=drapes, hangingLights=hangingLights, waterElements=waterElements),
        extraVariants=[*shell.userData.info.setting.variants, "door.star_pair", "chandelier.mosque_lamp",
        "vessel.meiping_yuan", "vessel.albarello_maiolica"]))

# ── 4. Medieval Cloister Garden (~1250 CE) ───────────────────────────────────
MEDIEVAL_CLOISTER_SPEC = freeze_data(Obj(key="medieval_cloister", label="Medieval Monastic Cloister Garden", era=[1180,
    1200], year=1200, culture=["western_european", "english", "french"], style="romanesque", region="europe",
    weatherPreset="fair", weatherFields=Obj(wind=2.6, toward=-42, cloud=0.34, temperature=16), site=Obj(sunElevation=24,
    sunAzimuth=-50), hueScheme="analogous", hueStrength="restrained", ev=-0.05, white=5600, groundAlbedo=0.22,
    skyHorizon=-0.20, skyHold=0.74, clouds=0.38, shadowSpan=11.5, defaultCamera=Obj(target=[0.20, 1.95, 0.25],
    azimuth=32, elevation=18, halfHeight=4.35, distance=28)))

def createMedievalCloisterSetting(K, parent, opts=undefined):
    """13th-century Monastic Cloister Garden: L-shaped Romanesque-Early Gothic covered cloister walk
    (`createCoveredWalk({ style: 'cloister' })`) with paired colonnettes on stone dwarf walls and
    exposed oak lean-to rafters, ashlar chapter-house rear wall with stained-glass `window.lancet`
    openings & recessed arched chapter doorway showing a dim candlelit scriptorium interior framed
    by a heavy wool `tapestry_portiere` curtain, enclosing a quadripartite herb garth with stone
    curbs, boxwood hedges, lavender & cloister roses, climbing wall ivy, carved stone benches, and
    a central octagonal carved stone wellhead beneath a timber well-roof.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("MedievalCloisterSetting", opts.name)
    g = seat(K.anchor(parent, name), opts)

    walkW = 2.15
    garthX = 5.4
    garthZ = 5.1
    wallH = 4.55

    cloisterSpec = Obj(prefix=f"{text(name)}.Shell", setting=Obj(era=[1180, 1200], year=1200,
        culture=["western_european"], style="romanesque", space="outdoor"), grid=Obj(x=[walkW, garthX / 3, garthX / 3,
        garthX / 3], z=[walkW, garthZ / 3, garthZ / 3, garthZ / 3], storeys=[wallH]), floor=[Obj(type="flagstone",
        cells=[0, 0, 3, 0], size=0.65, seed=5), Obj(type="flagstone", cells=[0, 1, 0, 3], size=0.65, seed=9),
        Obj(type="earth", cells=[1, 1, 3, 3], seed=13)], parts=[Obj(part="coveredWalk", id="backWalk", style="cloister",
        bays=3, pitch=garthX / 3, depth=walkW, line=Obj({"axis": "x", "at": 0, "from": 1, "to": 4,
        "offset": walkW / 2}), section="stage"), Obj(part="coveredWalk", id="leftWalk", style="cloister", bays=3,
        pitch=garthZ / 3, depth=walkW, line=Obj({"axis": "z", "at": 0, "from": 1, "to": 4, "offset": walkW / 2}),
        section="stage")], walls=Obj(back=Obj(type="ashlar", height=wallH, thickness=0.42, course=0.44, block=1.05,
        material="limestone", openings=[Obj(id="chapterDoor", kind="doorway", bay=1, w=1.18, h=2.42,
        profile="equilateral"), Obj(id="lancetA", kind="window", bay=2, u=-0.35, v=1.35, w=0.56, h=2.15,
        profile="lancet"), Obj(id="lancetB", kind="window", bay=3, u=0.0, v=1.35, w=0.56, h=2.15, profile="lancet")]),
        left=Obj(type="ashlar", height=wallH, thickness=0.42, course=0.44, block=1.05, material="limestone",
        openings=[Obj(id="leftLancetA", kind="window", bay=1, v=1.35, w=0.56, h=2.15, profile="lancet"),
        Obj(id="leftLancetB", kind="window", bay=2, v=1.35, w=0.56, h=2.15, profile="lancet")])), base=Obj(drop=0.42),
        walk=[[3.2, -2.55], [-2.75, -2.55], [-2.75, 2.55]])

    shell = composeShell(K, g, cloisterSpec, Obj(name=f"{text(name)}.cloister"))
    gx = shell.userData.info.grid.x
    gz = shell.userData.info.grid.z
    x0 = gx[0]
    z0 = gz[0]

    # Fit period stained-glass lancets (1180..1300) into the chapter-house walls.
    for id in ["lancetA", "lancetB", "leftLancetA", "leftLancetB"]:
        win = fitOpening(K, shell, id, createWindow, Obj(name=f"{text(name)}.{text(id)}", variant="lancet"))
        call(win.userData.api.setDaylight, 0.62)

    # Recessed candlelit chapter-house / scriptorium interior + heavy medieval wool portiere drape.
    doorOp = next((o for o in shell.userData.info.backOpenings if o.id.endswith(".chapterDoor")), undefined)
    windTrees = []
    drapes = []
    hangingLights = []

    chapterInterior = createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.chapterScriptorium",
        x=doorOp.u if doorOp else -0.78, y=0, z=z0 - 0.04, width=1.14, height=2.34, depth=1.35, interior="scriptorium",
        curtainStyle="tapestry_portiere", curtainColor="#4B5749", curtainOpen=0.54, windExposure=0.65, lit=0.62,
        mullions=[1, 1], frameMaterial="oak", sillMaterial="limestone", glassOpacity=0.02, seed=17))
    drapes.append(chapterInterior)

    # Medieval timber cross-beam candle chandelier hanging in the covered cloister corner bay (1000..1650).
    cloisterLamp = hangFixture(K, g, Obj(name=f"{text(name)}.cloisterCrossBeam", variant="cross_beam", ceilingY=3.15,
        floorY=0, over="walkway", x=x0 + walkW * 0.52, z=z0 + walkW * 0.52, priority=1))
    cloisterLamp.userData.api.setLit(0.85)
    hangingLights.append(Obj(fixture=cloisterLamp, windScale=0.45, gust=0.018))

    # ── Quadripartite Monastic Herb Garden (Garth) ──
    gcx = (gx[1] + gx[4]) / 2
    gcz = (gz[1] + gz[4]) / 2
    gw = gx[4] - gx[1]
    gd = gz[4] - gz[1]

    # Cross-axial flagstone garden paths meeting at the central stone wellhead plaza.
    stoneMat = archMaterial(K, "limestone")
    emit(K, g, stoneMat, concat(softBlock(gx[1], gx[4], 0, 0.05, gcz - 0.46, gcz + 0.46, 0.01), softBlock(gcx - 0.46,
        gcx + 0.46, 0, 0.052, gz[1], gz[4], 0.01), turned([[1.12, 0], [1.12, 0.06]], 8, gcx, gcz)),
        Obj(name=f"{text(name)}.garthPaths"))

    # Four raised stone-curbed herb & medicinal rose quadrants.
    quadW = gw / 2 - 0.66
    quadD = gd / 2 - 0.66
    quads = [[gcx - 0.56 - quadW / 2, gcz - 0.56 - quadD / 2, "lavender"], [gcx + 0.56 + quadW / 2,
        gcz - 0.56 - quadD / 2, "rose"], [gcx - 0.56 - quadW / 2, gcz + 0.56 + quadD / 2, "rose"],
        [gcx + 0.56 + quadW / 2, gcz + 0.56 + quadD / 2, "lavender"]]
    for i in range(len(quads)):
        qx, qz, flower = take(quads[i], 3)
        emit(K, g, stoneMat, concat(softBlock(qx - quadW / 2, qx + quadW / 2, 0, 0.22, qz - quadD / 2,
            qz - quadD / 2 + 0.11, 0.01), softBlock(qx - quadW / 2, qx + quadW / 2, 0, 0.22, qz + quadD / 2 - 0.11,
            qz + quadD / 2, 0.01), softBlock(qx - quadW / 2, qx - quadW / 2 + 0.11, 0, 0.22, qz - quadD / 2 + 0.112,
            qz + quadD / 2 - 0.112, 0.01), softBlock(qx + quadW / 2 - 0.11, qx + quadW / 2, 0, 0.22,
            qz - quadD / 2 + 0.112, qz + quadD / 2 - 0.112, 0.01)), Obj(name=f"{text(name)}.bedCurb.{i}"))
        K.boxOn(g, groundMaterial(K, "loam"), qx, 0.02, qz, quadW - 0.24, 0.17, quadD
            - 0.24).name = f"{text(name)}.bedSoil.{i}"
        tagSurface(g, Obj(id=f"{text(name)}.bedTop.{i}", type="floor", topY=0.19, rect=Obj(minX=qx - quadW / 2 + 0.12,
            maxX=qx + quadW / 2 - 0.12, minZ=qz - quadD / 2 + 0.12, maxZ=qz + quadD / 2 - 0.12)))

        # Lush monastic herb bed: 4 varied medicinal shrubs & roses per quadrant.
        bedSpots = [[-0.24, -0.18, flower, 0.62, 0.46], [0.24, 0.18, "hydrangea" if flower == "rose" else "lavender",
            0.56, 0.44], [-0.22, 0.20, "lavender", 0.48, 0.38], [0.22, -0.18, "rose", 0.52, 0.40]]
        for j in range(len(bedSpots)):
            ox, oz, v, hh, sp = take(bedSpots[j], 5)
            sh = createFloweringShrub(K, g, Obj(name=f"{text(name)}.herb.{i}.{j}", variant=v, potted=False,
                x=qx + quadW * ox, y=0.19, z=qz + quadD * oz, height=hh, spread=sp, seed=10 + i * 11 + j * 3))
            windTrees.append(sh)

    # Neat clipped boxwood garden hedges framing the far open corner of the garth.
    hedgeA = createHedgeRow(K, g, Obj(name=f"{text(name)}.boxHedgeA", x=gcx + 1.55, z=gz[4] - 0.28, length=2.15,
        height=0.62, depth=0.36, plinth=False, seed=3))
    windTrees.append(hedgeA)

    # Climbing ivy vines softening the sunlit cloister wall well clear of the bench.
    vine = createClimbingVine(K, g, Obj(name=f"{text(name)}.cloisterIvy", x=x0 + 0.14, y=0, z=gz[3] + 0.72, yaw=PI / 2,
        width=1.15, height=2.45, seed=7))
    windTrees.append(vine)

    # ── Central Carved Octagonal Stone Wellhead & Timber Well-Roof ──
    well = K.anchor(g, f"{text(name)}.wellhead", gcx, 0.05, gcz)
    emit(K, well, stoneMat, concat(turned([[0.76, 0], [0.78, 0.09], [0.68, 0.12], [0.66, 0.72], [0.74, 0.78], [0.74,
        0.86], [0.54, 0.86], [0.54, 0.14], [0.02, 0.14]], 8)), Obj(name=f"{text(name)}.wellhead.stone", crease=0.45))
    # Dark still well water surface inside the basin.
    emit(K, well, waterMaterial(K), turned([[0.02, 0.54], [0.53, 0.54], [0.53, 0.62], [0.02, 0.62]], 16),
        Obj(name=f"{text(name)}.wellhead.water"))
    # Twin oak well-posts, crossbeam, iron crank axle & pitched shingle well-roof.
    oak = K.m.oak
    emit(K, well, oak, concat(softBlock(-0.62, -0.50, 0.84, 2.02, -0.06, 0.06, 0.008), softBlock(0.50, 0.62, 0.84, 2.02,
        -0.06, 0.06, 0.008), softBlock(-0.74, 0.74, 1.98, 2.12, -0.09, 0.09, 0.01), 
# Two sloped timber roof planes
softBlock(-0.82, 0.82, 2.12, 2.24, -0.58, 0.58, 0.015), softBlock(-0.76, 0.76, 2.242, 2.46, -0.36, 0.36,
    0.015), softBlock(-0.78, 0.78, 2.462, 2.58, -0.14, 0.14, 0.012)), Obj(name=f"{text(name)}.wellhead.timber"))
    emit(K, well, K.m.castIron, bar([-0.52, 1.56, 0], [0.52, 1.56, 0], 0.024, 10),
        Obj(name=f"{text(name)}.wellhead.axle"))
    emit(K, well, groundMaterial(K, "hemp"), concat(turned([[0.075, 1.48], [0.075, 1.64]], 14, 0, 0), bar([0, 1.54, 0],
        [0, 0.88, 0], 0.012, 8)), Obj(name=f"{text(name)}.wellhead.rope"))

    # Carved stone cloister benches tucked inside the quiet shaded arcades + period Longquan vessel (1200..1300).
    createStoneBench(K, g, Obj(name=f"{text(name)}.cloisterBenchBack", x=1.55, z=z0 + 0.52, width=1.55, depth=0.44,
        height=0.44, material="limestone"))
    createStoneBench(K, g, Obj(name=f"{text(name)}.cloisterBenchLeft", x=x0 + 0.52, z=0.95, yaw=PI / 2, width=1.55,
        depth=0.44, height=0.44, material="limestone"))
    createVessel(K, g, Obj(name=f"{text(name)}.apothecaryVase", variant="mallet_longquan", x=2.58, y=0, z=z0 + 0.55))

    staging = Obj()
    addStagingAnchor(K, g, staging, "cloisterWalkNorth", Obj(x=0.65, y=0, z=z0 + 1.15, yaw=-PI / 2, role="walkway"))
    addStagingAnchor(K, g, staging, "cloisterWalkWest", Obj(x=x0 + 1.15, y=0, z=0.95, yaw=0, role="walkway"))
    addStagingAnchor(K, g, staging, "wellheadHero", Obj(x=gcx + 0.92, y=0.05, z=gcz + 0.15, yaw=-PI / 2, role="hero"))
    addStagingAnchor(K, g, staging, "benchBackSeat", Obj(x=1.55, y=0, z=z0 + 0.56, yaw=0, role="seat", seatY=0.44))
    addStagingAnchor(K, g, staging, "benchLeftSeat", Obj(x=x0 + 0.56, y=0, z=0.95, yaw=PI / 2, role="seat", seatY=0.44))

    return buildOutdoorHarness(K, g, Obj(spec=MEDIEVAL_CLOISTER_SPEC, heightAt=lambda *_: 0, staging=staging,
        drivers=Obj(windTrees=windTrees, drapes=drapes, hangingLights=hangingLights),
        extraVariants=[*shell.userData.info.setting.variants, "window.lancet", "chandelier.cross_beam",
        "vessel.mallet_longquan"]))

# ── 5. Japanese Zen Garden (Karesansui, ~1650 CE) ────────────────────────────
ZEN_GARDEN_SPEC = freeze_data(Obj(key="zen_garden", label="Japanese Zen Garden (Karesansui)", era=[1600, 1750],
    year=1650, culture=["japanese"], style="karesansui", region="kyoto", weatherPreset="clear",
    weatherFields=Obj(wind=2.8, toward=56, cloud=0.18, temperature=17), site=Obj(sunElevation=19, sunAzimuth=58),
    hueScheme="analogous", hueStrength="restrained", ev=-0.05, white=5500, groundAlbedo=0.26, skyHorizon=-0.22,
    skyHold=0.78, clouds=0.24, shadowSpan=11.4, defaultCamera=Obj(target=[0.15, 1.98, 0.20], azimuth=32, elevation=18,
    halfHeight=4.55, distance=27)))

def createZenGardenSetting(K, parent, opts=undefined):
    """Edo-period Kyoto Zen Temple Garden (*Karesansui*): sculpted 3D raked gravel wave field
    (`createRakedGravelBed`) swirling around three moss-collared granite boulder islands, L-corner
    raised temple veranda (`engawa`) with warm `tatami` interior visible through open `shoji`
    screens and swaying split indigo *noren* curtain (`noren_split`), earthen plastered temple garden
    wall (*tsukijibei*) with curved clay tile coping, carved granite *tōrō* stone lantern with live
    wind-flickered oil flame, quiet bamboo *tsukubai* water basin with dripping water (`createDrips`),
    stepping stones, Japanese autumn maple & gnarled pine swaying in `wind_field`, and fluttering
    falling autumn maple leaves (`createFallingLeaves`).
    """
    if opts is undefined:
        opts = Obj()
    name = uid("ZenGardenSetting", opts.name)
    g = seat(K.anchor(parent, name), opts)

    deckY = 0.46
    matShort = 0.91
    templeSpec = Obj(prefix=f"{text(name)}.Pavilion", setting=Obj(era=[1600, 1750], year=1650, culture=["japanese"],
        style="shoin", space="outdoor"), module=matShort, grid=Obj(x=[3, 1.05], z=[3, 1.05], storeys=[2.42]),
        floor=Obj(type="tatami", mats=4.5, cells=[0, 0, 0, 0]), wells=[Obj(cells=[1, 0, 1, 1], y=-deckY,
        floor=Obj(type="earth")), Obj(cells=[0, 1, 0, 1], y=-deckY, floor=Obj(type="earth"))], base=Obj(drop=0.56),
        parts=[Obj(part="screenBay", id="shojiRight", type="shoji", line=Obj({"axis": "z", "at": 1, "from": 0,
        "to": 1}), open=0.74, transom="lattice"), Obj(part="screenBay", id="shojiFront", type="shoji",
        line=Obj({"axis": "x", "at": 1, "from": 0, "to": 1}), open=0.68, transom="lattice"), Obj(part="engawa",
        id="engawaFront", line=Obj({"axis": "x", "at": 1, "from": 0, "to": 1, "offset": 0.48}), depth=0.94, deckY=deckY,
        height=2.15, y=-deckY, section="stage"), Obj(part="engawa", id="engawaRight", line=Obj({"axis": "z", "at": 1,
        "from": 0, "to": 1, "offset": 0.48}), depth=0.94, deckY=deckY, height=2.15, y=-deckY, eaves=False),
        Obj(part="balustrade", id="railBack", style="japanese", length=2.55, at=Obj(x=-0.45, z=0.92), y=0),
        Obj(part="roof", id="templeRoof", type="curved_eave", cells=[0, 0, 0, 0], y=2.42, section="full")],
        walls=Obj(back=Obj(type="post_plaster", height=2.42, openings=[Obj(id="tokonoma", kind="niche", bay=0, v=0.14,
        w=1.48, h=1.88, recessDepth=0.42)]), left=Obj(type="post_plaster", height=2.42)), walk=[[-0.65, -0.45], [-0.15,
        -0.45]])

    # Position the temple pavilion in the back-left corner, lifted by `deckY` so its garden well sits at y = 0.
    pavilion = composeShell(K, g, templeSpec, Obj(name=f"{text(name)}.pavilion", x=-2.85, y=deckY, z=-1.85))
    # The Zen garden spans outside the corner tea pavilion, so clear the pavilion's local room enclosure bound.
    if get(pavilion.userData.nx, "enclosures"):
        set_length(pavilion.userData.nx.enclosures, 0)

    # Warm interior tokonoma backdrop scroll & glowing paper andon inside the open shoji pavilion.
    windTrees = []
    drapes = []
    draughtEmitters = []
    waterElements = []
    weatherElements = []

    interiorToko = createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.tokonomaInterior", x=-3.32, y=deckY + 0.16,
        z=-3.65, width=1.38, height=1.80, depth=0.65, interior="tatami", curtainStyle=None, lit=0.48, mullions=[1, 1],
        frameMaterial="oak", sillMaterial="cypress", glassOpacity=0.01, seed=5))

    # Traditional split-panel indigo hemp *noren* hanging along the open shoji-to-engawa passage.
    noren = createCurtain(K, g, Obj(name=f"{text(name)}.noren", style="noren_split", color="#31445A", width=1.42,
        height=1.98, dropFrac=0.38, panels=3, windExposure=0.92, x=-1.48, y=deckY, z=-1.85, yaw=PI / 2, seed=19))
    drapes.append(noren)

    # ── Main Karesansui Raked Gravel Sea & Mossy Sculptural Boulders ──
    gravel = createRakedGravelBed(K, g, Obj(name=f"{text(name)}.karesansui", x=1.25, y=0, z=0.72, width=6.4, depth=5.2,
        step=0.075, ridgePitch=0.165, ridgeAmp=0.016, bottom=-0.40, seed=11))

    # Ground apron under the front-left stepping stone & tsukubai entry margin so plinth silhouette is crisp.
    K.boxOn(g, K.m.plinthSlab, -3.28, -0.40, 1.65, 2.75, 0.34, 3.65).name = f"{text(name)}.apronPlinth"
    K.boxOn(g, groundMaterial(K, "moss"), -3.28, -0.06, 1.65, 2.75, 0.08, 3.65).name = f"{text(name)}.mossMargin"
    tagSurface(g, Obj(id=f"{text(name)}.mossWalk", type="floor", topY=0.02, rect=Obj(minX=-4.6, maxX=-1.95, minZ=-0.1,
        maxZ=3.4)))

    # Low Kyoto earthen plaster garden wall (tsukijibei) with dark grey tile coping along the back-right edge.
    gardenWall = createWallBay(K, g, Obj(name=f"{text(name)}.tsukijibei", type="rammed_earth", material="earthPlaster",
        width=5.55, height=1.72, thickness=0.34, x=1.65, y=0, z=-2.05, seed=7))
    # Sloped dark ceramic tile coping crowning the tsukijibei wall.
    emit(K, g, archMaterial(K, "greyTile"), concat(softBlock(-1.18, 4.48, 1.70, 1.84, -2.56, -1.88, 0.014),
        softBlock(-1.16, 4.46, 1.842, 1.98, -2.40, -2.04, 0.014)), Obj(name=f"{text(name)}.wallCoping"))

    # ── Traditional Granite Stone Lantern (Tōrō) & Bamboo Water Basin (Tsukubai) ──
    lantern = createStoneLantern(K, g, Obj(name=f"{text(name)}.toroLantern", x=-2.55, y=0.02, z=1.85, height=1.48,
        lit=0.92))
    if get(lantern.userData.info, "emitter"):
        draughtEmitters.append(Obj(emitter=lantern.userData.info.emitter, opts=Obj(heatReleaseKw=0.06, shelter=0.35)))

    # Quiet granite *tsukubai* water basin with bamboo spout (*kakei*) & live dripping water drops!
    tsX = -3.72
    tsZ = 0.85
    tsukubai = K.anchor(g, f"{text(name)}.tsukubai", tsX, 0.02, tsZ)
    emit(K, tsukubai, groundMaterial(K, "granite"), turned([[0.34, 0], [0.36, 0.14], [0.33, 0.44], [0.35, 0.48], [0.24,
        0.48], [0.22, 0.24], [0.02, 0.24]], 14), Obj(name=f"{text(name)}.tsukubai.basin"))
    emit(K, tsukubai, waterMaterial(K), turned([[0.02, 0.36], [0.225, 0.36], [0.225, 0.42], [0.02, 0.42]], 14),
        Obj(name=f"{text(name)}.tsukubai.water"))
    # Bamboo post & tilted water spout (kakei).
    bambooMat = groundMaterial(K, "turf")
    emit(K, tsukubai, bambooMat, concat(turned([[0.036, 0], [0.034, 0.72]], 10, -0.34, 0), bar([-0.34, 0.66, 0], [0.02,
        0.57, 0], 0.022, 10)), Obj(name=f"{text(name)}.tsukubai.bamboo"))

    drips = createDrips(K, g, Obj(name=f"{text(name)}.tsukubaiDrips", points=[[tsX + 0.02, 0.56, tsZ]], floorY=0.43,
        interval=1.35, seed=12))
    waterElements.append(Obj(element=drips, opts=Obj(rate=1)))

    # Dressed granite stepping stones leading from the front garden margin to the engawa veranda.
    createSteppingStones(K, g, Obj(name=f"{text(name)}.steppingStones", stones=[[-3.45, 2.88], [-3.22, 2.12], [-3.35,
        1.38], [-3.05, 0.65], [-2.75, 0.05]], heightAt=lambda *_: 0.02, radius=0.27, thickness=0.055,
        material="granite", seed=9))

    # ── Sculpted Autumn Japanese Maple Overhanging the Tsukijibei Wall & Mountain Pine + Falling Leaves ──
    maple = createAccentTree(K, g, Obj(name=f"{text(name)}.japaneseMaple", variant="maple", x=2.85, y=0.02, z=-2.65,
        height=3.65, spread=1.55, planter=False, seed=7))
    pine = createBotanicalTree(K, g, Obj(name=f"{text(name)}.gardenPine", species="olive", x=-4.15, y=0.02, z=2.35,
        height=3.25, spread=1.25, planter=False, seed=21))
    windTrees.extend([maple, pine])

    leaves = createFallingLeaves(K, g, Obj(name=f"{text(name)}.mapleLeaves", area=Obj(minX=-1.8, maxX=4.2, minZ=-1.8,
        maxZ=3.1), source=Obj(x=2.95, y=3.05, z=-2.35, radius=1.25), count=24, groundY=0.02, colors=["#B84B2A",
        "#CF6C34", "#8F3522"], seed=15))
    def update(t=undefined, opts=undefined, *_):
        wind = opts.wind
        leaves.userData.api.update(t, Obj(amount=0.85, wind=wind))
    weatherElements.append(Obj(update=update))

    def heightAt(x, z=undefined, *_):
        if x <= -1.05 and z <= 0.05:
            return deckY
        if x >= -1.95 and x <= 4.45 and z >= -1.88 and z <= 3.32:
            gh = gravel.userData.api.heightAt(x - 1.25, z - 0.72)
            if is_finite(gh):
                return gh
        return 0.02

    staging = Obj()
    addStagingAnchor(K, g, staging, "engawaContemplation", Obj(x=-2.65, y=deckY, z=-0.42, yaw=0.45, role="hero"))
    addStagingAnchor(K, g, staging, "engawaSideSeat", Obj(x=-1.42, y=deckY, z=-1.15, yaw=1.15, role="seat",
        seatY=deckY))
    addStagingAnchor(K, g, staging, "tatamiRoom", Obj(x=-3.25, y=deckY, z=-2.25, yaw=0.55, role="viewpoint"))
    addStagingAnchor(K, g, staging, "tsukubaiWalk", Obj(x=-3.22, y=0.07, z=1.38, yaw=-0.65, role="walkway"))

    return buildOutdoorHarness(K, g, Obj(spec=ZEN_GARDEN_SPEC, heightAt=heightAt, staging=staging,
        drivers=Obj(windTrees=windTrees, drapes=drapes, draughtEmitters=draughtEmitters, waterElements=waterElements,
        weatherElements=weatherElements), extraVariants=[*pavilion.userData.info.setting.variants,
        "wall.rammed_earth"]))

