# SPDX-License-Identifier: MIT
# Translated from src/library/settings_outdoor/antiquity.js. Do not edit.
"""Antiquity Outdoor Era Settings:
  1. Greek Stoa (`greek_stoa`, ~350 BCE, Classical Attica)
  2. Desert Ruins (`desert_ruins`, ~185 CE, Palmyrene / Levantine Desert Sanctuary)
"""
import math
from ...js import Obj, default, freeze_data, get, rem, take, text, undefined
from ...validation.spatial_tags import tagSurface
from ..common import seat, uid
from ..arch_compose import composeShell
from ..arch_kit import createArch, createColumn, createEntablature, createWallBay
from ..arch.rules import INTERCOLUMNIATION
from ..arch.parts import archMaterial
from ..arch.geometry import concat, emit, softBlock, turned
from ..seating.index import createKlismos
from ..vessels.index import createVessel
from ..organics import createBotanicalTree
from ..botanical_extended import createFloweringShrub
from ..fire_elements import createFire
from ..ground_elements import createDuneField
from ..weather_elements import createDustDrift
from ..terrain.index import createRuinedColumn, groundMaterial, rock, tuft
from .common import (addStagingAnchor, buildOutdoorHarness, createCurtain, createStoneBench, createWindowInteriorBay)

PI = math.pi

# ── 1. Greek Stoa (~350 BCE) ─────────────────────────────────────────────────
GREEK_STOA_SPEC = freeze_data(Obj(key="greek_stoa", label="Greek Stoa & Agora Terrace", era=[-420, -320], year=-350,
    culture=["greek"], style="doric", region="attica", weatherPreset="clear", weatherFields=Obj(wind=3.1, toward=62,
    cloud=0.14, temperature=24), site=Obj(sunElevation=27, sunAzimuth=54), hueScheme="warm_key_cool_shadow",
    hueStrength="moderate", ev=-0.15, white=5600, groundAlbedo=0.28, skyHorizon=-0.22, skyHold=0.78, clouds=0.22,
    shadowSpan=11.2, defaultCamera=Obj(target=[0.05, 2.25, 0.15], azimuth=32, elevation=18, halfHeight=4.65,
    distance=28)))

def createGreekStoaSetting(K, parent, opts=undefined):
    """Classical Attic Greek Stoa: 4-bay fluted Doric colonnade with triglyph entablature on a
    3-step crepidoma stylobate, secondary inner Ionic column bay, coursed ashlar rear wall with
    recessed doorway into a dim sanctuary interior draped with a wind-stirred Greek parapetasma
    curtain, geometric mosaic stoa floor & sunlit flagstone agora forecourt, carved marble exedra
    bench, Klismos chair, Attic black-figure amphora/krater/hydria/kylix vessels, bronze tripod
    brazier, gnarled olive tree, Mediterranean lavender clumps, and carved marble votive stele.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("GreekStoaSetting", opts.name)
    g = seat(K.anchor(parent, name), opts)

    D = 0.50
    pitch = D * (1 + INTERCOLUMNIATION.diastyle.gap.value)  # ~2.0 m
    bays = 4
    colH = 7 * D  # 3.5 m
    stepTop = 3 * 0.2325  # 0.6975 m
    entH = 1.59 * D
    eaveY = stepTop + colH + entH
    end = 0.68 * D

    # Main stoa shell composed via arch_compose on a 2-depth bay grid (shaded portico + sunlit agora apron).
    stoaSpec = Obj(prefix=f"{text(name)}.Shell", setting=Obj(era=[-420, -320], year=-350, culture=["greek"],
        style="doric", space="outdoor"), grid=Obj(x=[end, pitch, pitch, pitch, pitch, end], z=[3.65, 3.25],
        storeys=[eaveY]), floor=[Obj(type="mosaic", cells=[0, 0, 5, 0], seed=3), Obj(type="flagstone", cells=[0, 1, 5,
        1], size=0.88, seed=9)], parts=[Obj(part="stylobate", id="steps", cells=[0, 0, 5, 0], steps=3, faces="front",
        going=0.44, material="limestone"), Obj(part="colonnade", id="doricRow", order="doric", diameter=D, height=colH,
        line=Obj({"axis": "x", "at": 1, "from": 1, "to": 5, "offset": -0.60 * D}), on="steps", carries="stone",
        material="statuary"), 
# Inner taller Ionic columns dividing the deep stoa aisle (Stoa of Attalos grammar).
Obj(part="column", id="innerIonicA", order="ionic", diameter=0.42, height=colH + 0.34, at=Obj(x=-pitch, z=-1.85),
    on="steps", material="statuary"), Obj(part="column", id="innerIonicB", order="ionic", diameter=0.42,
    height=colH + 0.34, at=Obj(x=pitch, z=-1.85), on="steps", material="statuary"), Obj(part="entablature",
    id="entablature", style="doric", diameter=D, pitch=pitch, line=Obj(axis="x", at=1, offset=-0.60 * D), on="doricRow",
    ends="flush", material="statuary"), Obj(part="roof", id="roof", type="lean_to", cells=[0, 0, 5, 0], pitch=0.23,
    eave=0.14, on="entablature")], walls=Obj(back=Obj(type="ashlar", on="steps", height=colH + entH + 3.65
    * math.tan(0.23), course=0.48, block=1.28, material="limestone", openings=[Obj(id="sanctuaryDoor", kind="doorway",
    bay=2, w=1.24, h=2.55, beyond=False), Obj(id="votiveNiche", kind="niche", bay=4, v=1.02, w=0.88, h=1.26,
    recessDepth=0.40)]), left=Obj(type="ashlar", height=eaveY + 0.55, course=0.48, block=1.28, material="limestone",
    openings=[Obj(id="sideWindow", kind="window", bay=0, v=1.78, w=0.92, h=1.18)])), base=Obj(drop=0.42), walkY=stepTop,
    walk=[[3.2, -1.15], [-3.2, -1.15]])

    shell = composeShell(K, g, stoaSpec, Obj(name=f"{text(name)}.stoa"))
    zBack = shell.userData.info.grid.z[0]
    xLeft = shell.userData.info.grid.x[0]
    wallT = shell.userData.info.wallT

    windTrees = []
    drapes = []
    fireElements = []
    draughtEmitters = []

    # ── Recessed see-through interior behind the back sanctuary doorway & side window ──
    doorOp = next((o for o in shell.userData.info.backOpenings if o.id.endswith(".sanctuaryDoor")), undefined)
    sanctuaryChamber = createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.sanctuaryChamber",
        x=doorOp.u if doorOp else -1.0, y=stepTop, z=zBack - 0.04, width=1.20, height=2.50, depth=1.35,
        interior="sanctuary", curtainStyle="greek_parapetasma", curtainColor="#B8894B", curtainOpen=0.52,
        windExposure=0.85, lit=0.55, mullions=[1, 1], frameMaterial="limestone", sillMaterial="statuary",
        glassOpacity=0.02, seed=11))
    drapes.append(sanctuaryChamber)

    sideWin = createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.sideWindowInterior", x=xLeft - 0.04, y=1.78,
        z=-1.62, yaw=PI / 2, width=0.88, height=1.14, depth=1.05, interior="sanctuary", curtainStyle="sheer_linen",
        curtainColor="#DCD2BE", curtainOpen=0.36, windExposure=0.72, lit=0.38, mullions=[2, 2], frameMaterial="oak",
        sillMaterial="limestone", glassOpacity=0.14, seed=23))
    drapes.append(sideWin)

    # ── Stoa Furnishing: Carved marble bench, Klismos chair, marble pedestal & Attic vessels ──
    bench = createStoneBench(K, g, Obj(name=f"{text(name)}.exedraBench", x=1.95, y=stepTop, z=zBack + 0.52, width=1.85,
        depth=0.50, height=0.45, material="statuary"))

    # Classical Greek Klismos chair placed thoughtfully in the shaded colonnade gallery, clear of inner Ionic shaft.
    klismos = createKlismos(K, g, Obj(name=f"{text(name)}.klismos", x=-2.85, y=stepTop, z=-2.42, yaw=0.42,
        wood="walnut", cover="parchment"))

    # Carved marble votive offering table/pedestal holding an Attic kylix & volute krater.
    pedH = 0.78
    pedX = 3.05
    pedZ = -2.28
    pedGroup = K.anchor(g, f"{text(name)}.votivePedestal", pedX, stepTop, pedZ)
    emit(K, pedGroup, archMaterial(K, "statuary"), concat(softBlock(-0.42, 0.42, 0, 0.10, -0.36, 0.36, 0.014),
        softBlock(-0.30, 0.30, 0.102, pedH - 0.102, -0.26, 0.26, 0.016), softBlock(-0.44, 0.44, pedH - 0.10, pedH,
        -0.38, 0.38, 0.016)), Obj(name=f"{text(name)}.votivePedestal.stone"))
    tagSurface(pedGroup, Obj(id=f"{text(name)}.votivePedestal.top", type="table", topY=pedH, rect=Obj(minX=-0.44,
        maxX=0.44, minZ=-0.38, maxZ=0.38)))

    # Attic black-figure vessels (all strictly verified in -350 BCE, staged cleanly in full view).
    createVessel(K, g, Obj(name=f"{text(name)}.panathenaic", variant="amphora_panathenaic", x=-1.15, y=0, z=1.52,
        yaw=0.35))
    createVessel(K, g, Obj(name=f"{text(name)}.krater", variant="krater_volute", x=1.22, y=stepTop, z=-1.92, yaw=-0.25))
    createVessel(K, g, Obj(name=f"{text(name)}.hydria", variant="hydria_attic", x=-3.48, y=stepTop, z=-1.88, yaw=0.65))
    createVessel(K, g, Obj(name=f"{text(name)}.kylix", variant="kylix_attic", x=pedX, y=stepTop + pedH, z=pedZ,
        yaw=0.15))
    # Place a sunlit Attic amphora inside the carved back votive niche so the niche gleams with sculptural craft.
    nicheOp = next((o for o in shell.userData.info.backOpenings if o.id.endswith(".votiveNiche")), undefined)
    if nicheOp:
        createVessel(K, g, Obj(name=f"{text(name)}.nicheAmphora", variant="amphora_panathenaic", height=0.56,
            x=nicheOp.u, y=nicheOp.v, z=zBack - 0.22, yaw=0.2))

    # Inscribed Attic marble stele on the right forecourt terrace.
    stele = K.anchor(g, f"{text(name)}.stele", 3.65, 0, 1.38)
    emit(K, stele, archMaterial(K, "statuary"), concat(softBlock(-0.36, 0.36, 0, 0.18, -0.26, 0.26, 0.014),
        softBlock(-0.26, 0.26, 0.182, 1.48, -0.12, 0.12, 0.014), softBlock(-0.30, 0.30, 1.482, 1.62, -0.15, 0.15,
        0.016)), Obj(name=f"{text(name)}.stele.marble"))

    # Bronze sanctuary brazier on the sunlit agora terrace near the steps.
    brazier = createFire(K, g, Obj(name=f"{text(name)}.brazier", kind="brazier", x=2.35, y=0, z=1.75, heatReleaseKw=8.5,
        diameter=0.26, smoke=True, embers=True, seed=9))
    fireElements.append(Obj(element=brazier, level=0.72, density=0.45))
    if get(brazier.userData.emitters, 0):
        draughtEmitters.append(Obj(emitter=brazier.userData.emitters[0], opts=Obj(heatReleaseKw=0.22, shelter=0.2)))

    # ── Agora Botanicals: Gnarled Olive Tree & Mediterranean Lavender Herbs ──
    oliveRing = K.anchor(g, f"{text(name)}.oliveTreeBorder", -2.65, 0, 2.15)
    emit(K, oliveRing, archMaterial(K, "limestone"), turned([[0.64, 0], [0.76, 0], [0.76, 0.16], [0.64, 0.16]], 18),
        Obj(name=f"{text(name)}.oliveRing"))
    emit(K, oliveRing, groundMaterial(K, "loam"), turned([[0.01, 0], [0.63, 0], [0.63, 0.12], [0.01, 0.12]], 16),
        Obj(name=f"{text(name)}.oliveSoil"))

    olive = createBotanicalTree(K, g, Obj(name=f"{text(name)}.oliveTree", species="olive", x=-2.65, y=0, z=2.15,
        height=3.75, spread=1.65, planter=False, seed=14))
    windTrees.append(olive)

    lavA = createFloweringShrub(K, g, Obj(name=f"{text(name)}.lavenderA", variant="lavender", potted=True,
        vessel="terracotta", x=-1.48, y=0, z=2.45, height=0.66, spread=0.48, seed=4))
    lavB = createFloweringShrub(K, g, Obj(name=f"{text(name)}.lavenderB", variant="lavender", potted=True,
        vessel="terracotta", x=3.12, y=0, z=2.42, height=0.62, spread=0.45, seed=8))
    windTrees.extend([lavA, lavB])

    # ── Exact Height Lookup & Character Staging Anchors ──
    stepFrontZ = 0.25 + 2 * 0.44  # crepidoma steps descend to ~+1.13
    def heightAt(x, z=undefined, *_):
        if z <= 0.25:
            return stepTop
        if z <= 0.25 + 0.44:
            return stepTop - 0.2325
        if z <= 0.25 + 0.88:
            return stepTop - 2 * 0.2325
        return 0

    staging = Obj()
    addStagingAnchor(K, g, staging, "colonnadeWalkEast", Obj(x=2.4, y=stepTop, z=-1.15, yaw=-PI / 2, role="walkway"))
    addStagingAnchor(K, g, staging, "colonnadeWalkCenter", Obj(x=0.0, y=stepTop, z=-1.15, yaw=0.2, role="hero"))
    addStagingAnchor(K, g, staging, "colonnadeWalkWest", Obj(x=-2.2, y=stepTop, z=-1.15, yaw=PI / 2, role="walkway"))
    addStagingAnchor(K, g, staging, "exedraBenchSeat", Obj(x=1.95, y=stepTop, z=zBack + 0.56, yaw=0, role="seat",
        seatY=stepTop + 0.45))
    addStagingAnchor(K, g, staging, "klismosSeat", Obj(x=-2.85, y=stepTop, z=-2.42, yaw=0.42, role="seat",
        seatY=stepTop + 0.44))
    addStagingAnchor(K, g, staging, "agoraForecourt", Obj(x=0.45, y=0, z=2.25, yaw=-0.35, role="viewpoint"))

    return buildOutdoorHarness(K, g, Obj(spec=GREEK_STOA_SPEC, heightAt=heightAt, staging=staging,
        drivers=Obj(windTrees=windTrees, drapes=drapes, fireElements=fireElements, draughtEmitters=draughtEmitters),
        extraVariants=[*shell.userData.info.setting.variants, "chair.klismos", "vessel.amphora_panathenaic",
        "vessel.krater_volute", "vessel.hydria_attic", "vessel.kylix_attic"]))

# ── 2. Desert Ruins (~185 CE) ────────────────────────────────────────────────
DESERT_RUINS_SPEC = freeze_data(Obj(key="desert_ruins", label="Desert Sanctuary Ruins & Dunes", era=[100, 200],
    year=185, culture=["roman", "greek"], style="corinthian", region="mediterranean", weatherPreset="dust_wind",
    weatherFields=Obj(wind=8.8, toward=72, gustiness=1.15, cloud=0.12, visibility=7200, temperature=31),
    site=Obj(sunElevation=16, sunAzimuth=64), hueScheme="warm_key_cool_shadow", hueStrength="moderate", ev=-0.25,
    white=5400, groundAlbedo=0.34, skyHorizon=-0.22, skyHold=0.78, clouds=0.16, surfaceDust=0.28, shadowSpan=11.4,
    defaultCamera=Obj(target=[-0.15, 1.72, 0.0], azimuth=28, elevation=16, halfHeight=3.95, distance=26)))

def createDesertRuinsSetting(K, parent, opts=undefined):
    """Palmyrene / Levantine Desert Sanctuary Ruins: wind-sculpted `createDuneField` with slip faces
    at the 34° dry-sand angle of repose and fine wind-ripple normals (`surface_weather`), half-buried
    limestone temple flagging, twin standing fluted Corinthian columns supporting a fractured Ionic
    entablature beam, a weathered ashlar sanctuary wall pierced by a monumental round stone arch,
    broken standing fluted shaft + tumbled column drums (`createRuinedColumn`), leaning Roman
    transport amphorae, sun-parched desert scrub & boulders, and saltation `createDustDrift` wisps
    hugging the dune crests in a warm raking desert wind.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("DesertRuinsSetting", opts.name)
    g = seat(K.anchor(parent, name), opts)

    W = 10.6
    D = 7.6

    # Sculpted aeolian sand dunes with 34° slip faces & fine surface-weather wind ripples.
    dunes = createDuneField(K, g, Obj(name=f"{text(name)}.dunes", width=W, length=D, height=0.88, windward=11, slip=34,
        crescent=0.055, dunes=2, base=-0.44, color="#C8A572", seed=5, detail=1))
    # Dunes form the walkable sand ground itself, not a solid furniture box blocking objects embedded in them.
    if get(dunes.userData.nx, "furniture"):
        dunes.userData.nx.furniture.solids = []
        dunes.userData.nx.furniture.grounded = False
    def sandH(x, z):
        return dunes.userData.api.heightAt(max(-W / 2 + 0.05, min(W / 2 - 0.05, x)), max(-D / 2 + 0.05,
            min(D / 2 - 0.05, z)))

    # Partially buried ancient limestone temple paving emerging through the dune trough.
    paveY = 0.24
    paveMat = archMaterial(K, "sandstone")
    flags = []
    for ix in range(-3, 2 + 1):
        for iz in range(-2, 1 + 1):
            if ix == 2 and iz == 1 or ix == -3 and iz == 1:
                continue
            fx = ix * 0.92 + 0.2
            fz = iz * 0.88 - 0.35
            flags.append(softBlock(fx - 0.44, fx + 0.44, -0.26, paveY, fz - 0.42, fz + 0.42, 0.016))
    emit(K, g, paveMat, concat(*flags), Obj(name=f"{text(name)}.templeFlags", crease=0.45))
    tagSurface(g, Obj(id=f"{text(name)}.templePaving", type="floor", topY=paveY, rect=Obj(minX=-3.0, maxX=2.5,
        minZ=-2.55, maxZ=0.95)))

    # Monumental ruined sandstone wall with pierced round archway along the back-left terrace.
    wallY = paveY
    ruinWall = createWallBay(K, g, Obj(name=f"{text(name)}.ruinWall", type="ashlar", width=4.3, height=3.45,
        thickness=0.48, course=0.50, block=1.15, material="sandstone", x=-2.25, y=wallY, z=-2.15,
        openings=[Obj(id="sanctuaryArch", kind="doorway", u=0.25, v=0, w=1.65, h=2.55, profile="round")], seed=12))

    # Flanking freestanding arched portal pier on the far left for architectural silhouette complexity.
    createArch(K, g, Obj(name=f"{text(name)}.sideArch", profile="round", span=1.55, springY=1.85, depth=0.48,
        material="sandstone", x=-3.85, y=wallY, z=-0.45, yaw=PI / 2))

    # Twin tall standing fluted Corinthian columns (Vitruvian slenderness 9.6) carrying a weathered Ionic entablature.
    colH = 3.55
    colD = 0.37
    createColumn(K, g, Obj(name=f"{text(name)}.colA", order="corinthian", diameter=colD, height=colH, x=0.55, y=wallY,
        z=-1.75, material="sandstone"))
    createColumn(K, g, Obj(name=f"{text(name)}.colB", order="corinthian", diameter=colD, height=colH, x=2.55, y=wallY,
        z=-1.75, material="sandstone"))
    createEntablature(K, g, Obj(name=f"{text(name)}.entablature", style="ionic", length=2.85, diameter=colD, pitch=2.0,
        x=1.55, y=wallY + colH, z=-1.75, material="sandstone"))

    # Third weathered broken column standing half-height on the right terrace.
    brokenX = 3.55
    brokenZ = -0.35
    createRuinedColumn(K, g, Obj(name=f"{text(name)}.brokenCol", state="broken", diameter=0.52, height=1.92,
        material="sandstone", x=brokenX, y=max_(paveY, sandH(brokenX, brokenZ) - 0.10), z=brokenZ, yaw=0.4, seed=7))

    # Tumbled fluted column drums & fallen carved architrave block half-buried in the foreground dune.
    fallX = -0.85
    fallZ = 1.65
    createRuinedColumn(K, g, Obj(name=f"{text(name)}.fallenDrums", state="fallen", diameter=0.50, drums=3,
        material="sandstone", x=fallX, y=sandH(fallX, fallZ) - 0.08, z=fallZ, yaw=-0.32, seed=14))

    lintelX = 2.45
    lintelZ = 1.55
    createRuinedColumn(K, g, Obj(name=f"{text(name)}.fallenArchitrave", state="architrave", length=1.95,
        blockHeight=0.46, blockDepth=0.52, material="sandstone", x=lintelX, y=sandH(lintelX, lintelZ) - 0.06, z=lintelZ,
        yaw=0.54, seed=19))

    # Weathered Roman transport amphora resting in its iron stand on the shaded temple flagging.
    createVessel(K, g, Obj(name=f"{text(name)}.amphoraA", variant="amphora_transport", rest="stand", x=-0.88, y=paveY,
        z=-1.45, yaw=0.35))

    # Weathered angular sandstone debris blocks & dry desert scrub tufts rooted cleanly in sand.
    rockSpots = [[-3.65, 1.85, 0.72, 0.42, 0.58, 0.6], [0.95, 2.35, 0.56, 0.32, 0.48, 1.8], [4.15, -2.15, 0.88, 0.56,
        0.72, 0.9], [-4.25, -2.55, 0.96, 0.64, 0.76, 2.1]]
    for i in range(len(rockSpots)):
        rx, rz, rw, rh, rd, yaw = take(rockSpots[i], 6)
        emit(K, g, archMaterial(K, "sandstone"), rock(30 + i * 7, rw, rh, rd, Obj(flat=0.52, sink=0.12, x=rx,
            y=sandH(rx, rz), z=rz, yaw=yaw)), Obj(name=f"{text(name)}.debris.{i}", crease=0.42))

    # Dry desert grass / scrub tufts catching raking sun along dune troughs and masonry edges.
    scrubCoords = [[-3.1, 1.45], [-2.5, 2.25], [-0.2, 2.48], [1.65, 2.22], [3.65, 0.95], [3.85, -1.35], [-1.65, -1.62],
        [0.15, -2.15]]
    scrubSoups = [tuft(90 + i * 5, tx, max_(sandH(tx, tz), paveY * 0.2), tz, 0.24 + 0.08 * rem(i, 3), Obj(blades=7,
        spread=0.16, width=0.022)) for i, (tx, tz) in enumerate(scrubCoords)]
    emit(K, g, groundMaterial(K, "drygrass"), concat(*scrubSoups), Obj(name=f"{text(name)}.desertScrub", crease=0.88))

    # Saltation dust wisps skimming the windward dunes and dying behind slip faces & ruin walls.
    def heightAt(x, z=undefined, *_):
        sh = sandH(x, z)
        if x >= -3.0 and x <= 2.5 and z >= -2.55 and z <= 0.95:
            return max(sh, paveY)
        return sh
    dust = createDustDrift(K, g, Obj(name=f"{text(name)}.saltationDust", area=Obj(minX=-W / 2 + 0.2, maxX=W / 2 - 0.2,
        minZ=-D / 2 + 0.2, maxZ=D / 2 - 0.2), capacity=44, color=[0.76, 0.61, 0.42], opacity=0.34, height=0.16,
        heightAt=heightAt, seed=17))

    def update(t=undefined, opts=undefined, *_):
        wind, tones, state = opts.wind, opts.tones, opts.state
        dust.userData.api.update(t, Obj(wind=wind, tones=tones, dryness=1 - default(get(state, "wetness"), 0)))
    weatherElements = [Obj(update=update)]

    staging = Obj()
    addStagingAnchor(K, g, staging, "archwayThreshold", Obj(x=-2.0, y=heightAt(-2.0, -1.35), z=-1.35, yaw=0.25,
        role="entry"))
    addStagingAnchor(K, g, staging, "colonnadeShade", Obj(x=1.45, y=paveY, z=-0.95, yaw=-0.45, role="hero"))
    addStagingAnchor(K, g, staging, "duneCrestView", Obj(x=-2.55, y=heightAt(-2.55, 0.85), z=0.85, yaw=0.7,
        role="viewpoint"))
    addStagingAnchor(K, g, staging, "fallenColumnRest", Obj(x=0.45, y=heightAt(0.45, 0.65), z=0.65, yaw=-0.2,
        role="walkway"))

    return buildOutdoorHarness(K, g, Obj(spec=DESERT_RUINS_SPEC, heightAt=heightAt, staging=staging,
        drivers=Obj(weatherElements=weatherElements), surfaceWeatherOpts=Obj(dustColor="#C5A06E", ripples=Obj(toward=72,
        wavelength=0.11, strength=1.0)), extraVariants=["wall.ashlar", "span.round_arch", "column.corinthian",
        "span.ionic_entablature", "vessel.amphora_transport", "stand.amphora_ring"]))

def max_(a=undefined, b=undefined, *_):
    return a if a > b else b

