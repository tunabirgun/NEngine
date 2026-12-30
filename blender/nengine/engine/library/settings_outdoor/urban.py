# SPDX-License-Identifier: MIT
# Translated from src/library/settings_outdoor/urban.js. Do not edit.
"""Urban, Maritime & Covered Market Outdoor Era Settings:
  6. 19th-c. Gas-Lit Street (`gas_lit_street`, ~1878 CE, Late Victorian European Lane)
  7. Covered Bazaar / Arcade (`covered_bazaar`, ~1685 CE, Ottoman Vaulted Bedesten Gallery)
  8. Historic Harbour (`historic_harbour`, ~1765 CE, 18th-c. Maritime Stone Quay & Warehouse)
"""
import math
from ...js import Obj, default, freeze_data, get, is_finite, merge, text, undefined
from ...core import three as T
from ...core.window_light import createWindowLight, windowOpening
from ...core.emitter_tags import tagEmitter
from ...validation.spatial_tags import tagFurniture, tagSurface
from ..common import seat, solidSpan, uid
from ..arch_compose import composeShell
from ..arch_kit import createRoof, createWallBay
from ..arch.parts import archMaterial
from ..arch.geometry import (bar, block, concat, emit, softBlock, turned)
from ..doors import createDoor
from ..windows import createWindow
from ..openings import fitOpening
from ..seating.index import createMilkingStool, createOttomanDivan
from ..vessels.index import createVessel
from ..hanging_lights.index import createCandleHolder, hangFixture
from ..venue import createWovenRug
from ..outdoor import (createCobblestonePaving, createCurbSection, createIronFenceSection, createParkBench,
    createShopAwning, createStreetBollard, createStreetLamp, createVintageMailbox)
from ..organics import createBotanicalTree, createSunbeamDustMotes
from ..weather_elements import createRainfall
from ..water_elements import createOpenWater
from ..terrain.index import createQuayWall, groundMaterial
from .common import (addStagingAnchor, buildOutdoorHarness, createCargoBarrel, createCargoCrate, createCurtain,
    createWindowInteriorBay)

PI = math.pi

# ── 6. 19th-c. Gas-Lit Street (~1878 CE) ─────────────────────────────────────
GAS_LIT_STREET_SPEC = freeze_data(Obj(key="gas_lit_street", label="19th-Century Gas-Lit Cobblestone Street", era=[1865,
    1895], year=1878, culture=["british", "western_european"], style="victorian", region="europe",
    weatherPreset="drizzle", weatherFields=Obj(wind=3.6, toward=52, rain=0.85, cloud=0.88, visibility=3200,
    fogBanks=0.16, temperature=9), weatherStart=Obj(wetness=0.90, puddles=0.86), site=Obj(sunElevation=-2.8,
    sunAzimuth=-68), hueScheme="firelight_and_deep_blue", hueStrength="moderate", ev=-0.60, keyLux=24, white=5100,
    groundAlbedo=0.16, skyHorizon=-0.24, skyHold=0.62, clouds=0.72, fogDistanceScale=3.2, shadowSpan=11.4,
    defaultCamera=Obj(target=[-0.05, 2.58, 0.10], azimuth=28, elevation=15, halfHeight=4.55, distance=28)))

STREET_PUDDLES = freeze_data([Obj(x=-1.45, z=1.55, rx=1.25, rz=0.48), Obj(x=1.85, z=1.72, rx=1.15, rz=0.44),
    Obj(x=-3.25, z=0.85, rx=0.78, rz=0.36), Obj(x=3.15, z=0.62, rx=0.82, rz=0.38), Obj(x=0.25, z=2.45, rx=1.05,
    rz=0.42)])

def createGasLitStreetSetting(K, parent, opts=undefined):
    """Late-Victorian Gas-Lit Cobblestone Lane: crowned cobblestone roadway with raised granite kerbs
    and wet `surface_weather` puddle reflections mirroring twin flickering gas streetlamps
    (`applyDraught`), two-storey brick & stucco townhouse and corner bookshop facades with
    recessed see-through sash windows showing lit parlor/shop interiors & varied wind-moving
    curtains (`heavy_velvet` parlor drapes, `cafe_half` shopfront curtains, `sheer_linen` upper
    bedroom curtains), recessed panelled townhouse door with fanlight, wrought-iron area railings,
    cast-iron street bench, bollards, vintage postbox, shop awning, London plane street tree, and
    fine evening drizzle & drifting twilight mist.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("GasLitStreetSetting", opts.name)
    g = seat(K.anchor(parent, name), opts)

    W = 10.4
    D = 7.4

    # Clean diorama plinth + crowned cobblestone roadway + raised granite sidewalk apron along back & left.
    K.boxOn(g, K.m.plinthSlab, 0, -0.44, 0, W + 0.12, 0.44, D + 0.12).name = f"{text(name)}.plinth"
    createCobblestonePaving(K, g, Obj(name=f"{text(name)}.cobbles", width=W, depth=D, wetness=0.18, color="#696259",
        pixelWidth=2048, pixelHeight=1400))

    # Raised granite sidewalk terrace along back (z in [-3.7, -0.75]) and left (x in [-5.2, -2.55]).
    walkY = 0.14
    sidewalkMat = groundMaterial(K, "granite")
    emit(K, g, sidewalkMat, concat(softBlock(-W / 2, W / 2, 0, walkY, -D / 2, -0.78, 0.012), softBlock(-W / 2, -2.58, 0,
        walkY, -0.778, D / 2, 0.012)), Obj(name=f"{text(name)}.sidewalk"))
    tagSurface(g, Obj(id=f"{text(name)}.sidewalkBack", type="floor", topY=walkY, rect=Obj(minX=-W / 2, maxX=W / 2,
        minZ=-D / 2, maxZ=-0.78)))
    tagSurface(g, Obj(id=f"{text(name)}.sidewalkLeft", type="floor", topY=walkY, rect=Obj(minX=-W / 2, maxX=-2.58,
        minZ=-0.78, maxZ=D / 2)))

    # Dressed granite sidewalk kerbs & cast-iron drainage gutter grates (separated cleanly at corner).
    createCurbSection(K, g, Obj(name=f"{text(name)}.curbBackA", x=-0.48, y=0, z=-0.74, length=3.55))
    createCurbSection(K, g, Obj(name=f"{text(name)}.curbBackB", x=3.32, y=0, z=-0.74, length=3.65))
    createCurbSection(K, g, Obj(name=f"{text(name)}.curbLeft", x=-2.54, y=0, z=1.62, yaw=PI / 2, length=4.02))
    for gx in [-1.8, 1.5]:
        K.boxOn(g, K.m.castIron, gx, 0.002, -0.52, 0.44, 0.014, 0.24).name = f"{text(name)}.drainGrate.{text(gx)}"

    # ── Two-Storey Victorian Brick & Stucco Terrace Facades (Back & Left, stacked per storey) ──
    zFace = -2.35
    xFace = -4.15
    groundH = 2.72
    upperH = 2.63
    facadeH = groundH + upperH

    # Back brick facade: ground storey + upper storey cleanly separated by the stone belt course.
    createWallBay(K, g, Obj(name=f"{text(name)}.backTownhouseGround", type="brick_pier", width=9.35, height=groundH,
        thickness=0.44, x=0.52, y=walkY, z=zFace, openings=[Obj(id="shopWin", kind="window", u=-2.75, v=0.65, w=1.65,
        h=1.68), Obj(id="frontDoor", kind="doorway", u=-0.55, v=0.14, w=1.04, h=2.28), Obj(id="parlorWinA",
        kind="window", u=1.55, v=0.72, w=1.05, h=1.65), Obj(id="parlorWinB", kind="window", u=3.35, v=0.72, w=1.05,
        h=1.65)], seed=5))
    createWallBay(K, g, Obj(name=f"{text(name)}.backTownhouseUpper", type="brick_pier", width=9.35, height=upperH,
        thickness=0.44, x=0.52, y=walkY + groundH, z=zFace, openings=[Obj(id="upperWinA", kind="window", u=-2.75,
        v=0.40, w=1.02, h=1.48), Obj(id="upperWinB", kind="window", u=-0.55, v=0.40, w=1.02, h=1.48),
        Obj(id="upperWinC", kind="window", u=1.55, v=0.40, w=1.02, h=1.48), Obj(id="upperWinD", kind="window", u=3.35,
        v=0.40, w=1.02, h=1.48)], seed=6))

    # Left cream-stucco corner house facade: ground storey + upper storey.
    createWallBay(K, g, Obj(name=f"{text(name)}.leftStuccoGround", type="plaster_dado", material="limewash", width=5.95,
        height=groundH, thickness=0.42, x=xFace, y=walkY, z=0.62, yaw=PI / 2, openings=[Obj(id="leftParlorA",
        kind="window", u=-1.15, v=0.72, w=1.05, h=1.65), Obj(id="leftParlorB", kind="window", u=1.25, v=0.72, w=1.05,
        h=1.65)], seed=9))
    createWallBay(K, g, Obj(name=f"{text(name)}.leftStuccoUpper", type="plaster_dado", material="limewash", width=5.95,
        height=upperH, thickness=0.42, x=xFace, y=walkY + groundH, z=0.62, yaw=PI / 2, openings=[Obj(id="leftUpperA",
        kind="window", u=-1.15, v=0.40, w=1.02, h=1.48), Obj(id="leftUpperB", kind="window", u=1.25, v=0.40, w=1.02,
        h=1.48)], seed=10))

    # Stone cornice string-courses & roofline parapets capping both Victorian facades cleanly.
    stoneTrim = archMaterial(K, "limestone")
    emit(K, g, stoneTrim, concat(softBlock(-4.58, 5.22, walkY + 2.66, walkY + 2.82, zFace - 0.46, zFace + 0.08, 0.012),
        softBlock(-4.58, 5.22, walkY + facadeH - 0.14, walkY + facadeH + 0.16, zFace - 0.50, zFace + 0.12, 0.016),
        softBlock(xFace - 0.46, xFace + 0.08, walkY + 2.66, walkY + 2.82, -2.35, 3.62, 0.012), softBlock(xFace - 0.50,
        xFace + 0.12, walkY + facadeH - 0.14, walkY + facadeH + 0.16, -2.35, 3.62, 0.016), 
# Corner quoined pilaster sealing back & left facade joint cleanly.
softBlock(xFace - 0.45, xFace + 0.04, walkY, walkY + facadeH + 0.16, zFace - 0.45, zFace + 0.04, 0.012)),
    Obj(name=f"{text(name)}.cornices"))

    # Recessed Victorian four-panelled timber front door with stone stoop & glazed transom fanlight.
    doorX = 0.52 - 0.55
    emit(K, g, stoneTrim, softBlock(doorX - 0.62, doorX + 0.62, walkY, walkY + 0.14, zFace - 0.05, zFace + 0.36, 0.012),
        Obj(name=f"{text(name)}.stoopStep"))
    doorMat = K.mat("#2A3E36", 0.48, 0.05, Obj(name=f"{text(name)}.victorianDoorPaint"))
    emit(K, g, doorMat, concat(softBlock(doorX - 0.50, doorX + 0.50, walkY + 0.14, walkY + 2.02, zFace - 0.24,
        zFace - 0.14, 0.008), softBlock(doorX - 0.40, doorX - 0.06, walkY + 0.26, walkY + 0.96, zFace - 0.14,
        zFace - 0.11, 0.006), softBlock(doorX + 0.06, doorX + 0.40, walkY + 0.26, walkY + 0.96, zFace - 0.14,
        zFace - 0.11, 0.006), softBlock(doorX - 0.40, doorX - 0.06, walkY + 1.12, walkY + 1.88, zFace - 0.14,
        zFace - 0.11, 0.006), softBlock(doorX + 0.06, doorX + 0.40, walkY + 1.12, walkY + 1.88, zFace - 0.14,
        zFace - 0.11, 0.006)), Obj(name=f"{text(name)}.doorLeaf"))
    K.egg(g, K.m.brass, doorX + 0.36, walkY + 1.05, zFace - 0.09, 0.028).name = f"{text(name)}.doorKnob"
    fanlightMat = K.mat("#F0BE73", 0.35, 0, Obj(name=f"{text(name)}.fanlight", unique=True, emissive="#E8A550",
        emissiveIntensity=0.95))
    K.boxOn(g, fanlightMat, doorX, walkY + 2.04, zFace - 0.18, 0.96, 0.32, 0.02).name = f"{text(name)}.fanlightGlow"

    # ── See-Through Recessed Interiors + Varied Wind-Driven Curtains Behind EVERY Facade Window ──
    drapes = []
    windTrees = []
    draughtEmitters = []
    lampReflections = []
    weatherElements = []

    # 1. Corner bookshop/apothecary window: half-height cafe curtains + warm stacked shelves!
    drapes.append(createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.shopInterior", x=0.52 - 2.75, y=walkY + 0.65,
        z=zFace - 0.04, width=1.62, height=1.65, depth=1.25, interior="shop", curtainStyle="cafe_half",
        curtainColor="#D5CBB6", curtainOpen=0.24, windExposure=0.38, lit=1.05, mullions=[3, 2], frameMaterial="walnut",
        sillMaterial="limestone", glassOpacity=0.14, seed=7)))

    # Striped burgundy & cream Victorian shop awning over the corner shopfront!
    awning = createShopAwning(K, g, Obj(name=f"{text(name)}.shopAwning", x=0.52 - 2.75, y=walkY + 2.48, z=zFace + 0.02,
        width=2.15, projection=0.98, drop=0.50, colors=Obj(primary="#6E2E2B", secondary="#CFC4AE")))

    # Clean dark architectural backing slabs sealing the recessed interior boxes neatly inside the diorama cut.
    K.boxOn(g, K.m.plinthSlab, 0.52, walkY, zFace - 0.82, 9.52, facadeH + 0.14,
        0.76).name = f"{text(name)}.backCutBacking"
    K.boxOn(g, K.m.plinthSlab, xFace - 0.78, walkY, 0.62, 0.72, facadeH + 0.14,
        6.04).name = f"{text(name)}.leftCutBacking"

    # 2. Ground-floor townhouse parlor windows: heavy tied-back velvet drapes + warm lit parlor interiors!
    for wx, color, open, sd in [[0.52 + 1.55, "#7D302D", 0.44, 13], [0.52 + 3.35, "#3D5266", 0.48, 19]]:
        drapes.append(createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.parlor.{text(sd)}", x=wx, y=walkY + 0.72,
            z=zFace - 0.04, width=1.02, height=1.62, depth=0.78, interior="parlor", curtainStyle="heavy_velvet",
            curtainColor=color, curtainOpen=open, windExposure=0.34, lit=1.32, mullions=[2, 3], frameMaterial="walnut",
            sillMaterial="limestone", glassOpacity=0.14, seed=sd)))

    # 3. Upper-storey townhouse windows: airy sheer linen/lace curtains & dim warm bedroom silhouettes!
    for wx, lit, sd in [[0.52 - 2.75, 0.85, 29], [0.52 - 0.55, 0.42, 31], [0.52 + 1.55, 1.05, 37], [0.52 + 3.35, 0.34,
            41]]:
        drapes.append(createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.upper.{text(sd)}", x=wx, y=walkY + 3.12,
            z=zFace - 0.04, width=0.98, height=1.44, depth=0.78, interior="parlor", curtainStyle="sheer_linen",
            curtainColor="#DFD7C8", curtainOpen=0.38, windExposure=0.56, lit=lit, mullions=[2, 3],
            frameMaterial="walnut", sillMaterial="limestone", glassOpacity=0.14, seed=sd)))

    # 4. Left cream-stucco townhouse windows: mix of heavy velvet drapes (ground) & sheer linen (upper)!
    for uz, yv, style, color, lit, sd in [[-1.15, 0.72, "heavy_velvet", "#4E6348", 1.25, 51], [1.25, 0.72, "cafe_half",
            "#D3C9B6", 1.15, 57], [-1.15, 3.12, "sheer_linen", "#DDD4C3", 0.82, 61], [1.25, 3.12, "sheer_linen",
            "#DDD4C3", 0.42, 67]]:
        drapes.append(createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.leftWin.{text(sd)}", x=xFace - 0.04,
            y=walkY + yv, z=0.62 - uz, yaw=PI / 2, width=1.00, height=1.62 if yv < 2 else 1.44, depth=0.74,
            interior="shop" if style == "cafe_half" else "parlor", curtainStyle=style, curtainColor=color,
            curtainOpen=0.42, windExposure=0.48, lit=lit, mullions=[2, 3], frameMaterial="walnut",
            sillMaterial="limestone", glassOpacity=0.14, seed=sd)))

    # ── Street Furniture, Gas Lamps (with applyDraught flicker!), Iron Railings & Plane Tree ──
    gas = Obj(y=walkY, z=-1.32, height=3.35, source="gas_flame", lumens=240, kelvin=2150, priority=3)
    lampA = createStreetLamp(K, g, merge(gas, name=f"{text(name)}.gasLampA", x=-3.55))
    lampB = createStreetLamp(K, g, merge(gas, name=f"{text(name)}.gasLampB", x=2.65))
    for lp in [lampA, lampB]:
        em = get(lp.userData.emitters, 0)
        if em:
            draughtEmitters.append(Obj(emitter=em, opts=Obj(heatReleaseKw=0.10, shelter=0.48)))
            lampReflections.append(Obj(anchor=em.anchor, kelvin=gas.kelvin, lumens=gas.lumens))

    createIronFenceSection(K, g, Obj(name=f"{text(name)}.areaRailA", x=2.75, y=walkY, z=-1.88, length=1.75))
    createIronFenceSection(K, g, Obj(name=f"{text(name)}.areaRailB", x=-3.55, y=walkY, z=1.95, yaw=PI / 2, length=2.45))
    createParkBench(K, g, Obj(name=f"{text(name)}.streetBench", x=0.72, y=walkY, z=-1.68, seats=2, width=1.38))
    createVintageMailbox(K, g, Obj(name=f"{text(name)}.postbox", x=-3.32, y=walkY, z=0.25))
    createStreetBollard(K, g, Obj(name=f"{text(name)}.bollardA", x=-3.14, y=walkY, z=2.65))
    createStreetBollard(K, g, Obj(name=f"{text(name)}.bollardB", x=3.35, y=walkY, z=-1.32))

    tree = createBotanicalTree(K, g, Obj(name=f"{text(name)}.streetTree", species="oak", x=4.28, y=walkY, z=-1.86,
        height=3.55, spread=1.32, planter=True, seed=12))
    windTrees.append(tree)

    # Fine twilight drizzle (coupled to weather.rain + shared wind_field + street puddles!).
    a = awning.userData.info.rainSurface
    p = awning.position
    shelters = [Obj(minX=a.minX + p.x, maxX=a.maxX + p.x, minZ=a.minZ + p.z, maxZ=a.maxZ + p.z, y=a.y + p.y,
        yEnd=a.yEnd + p.y), *default(opts.shelters, [])]
    rain = createRainfall(K, g, Obj(name=f"{text(name)}.streetRain", area=Obj(minX=-W / 2 + 0.3, maxX=W / 2 - 0.3,
        minZ=-D / 2 + 0.3, maxZ=D / 2 - 0.3), top=6.4, groundY=0.01, surfaces=[*shelters, Obj(minX=-W / 2, maxX=W / 2,
        minZ=-D / 2, maxZ=-0.78, y=walkY), Obj(minX=-W / 2, maxX=-2.58, minZ=-0.778, maxZ=D / 2, y=walkY)],
        puddles=STREET_PUDDLES, capacity=2200, seed=19))
    def update(t=undefined, opts=undefined, *_):
        wind, state, tones = opts.wind, opts.state, opts.tones
        rain.userData.api.update(t, Obj(rate=default(get(state, "rain"), 0.6), wind=wind, tones=tones))
    weatherElements.append(Obj(update=update))

    def heightAt(x, z=undefined, *_):
        return walkY if z <= -0.78 or x <= -2.58 else 0
    staging = Obj()
    addStagingAnchor(K, g, staging, "sidewalkWalkWest", Obj(x=-1.65, y=walkY, z=-1.25, yaw=PI / 2, role="walkway"))
    addStagingAnchor(K, g, staging, "sidewalkWalkEast", Obj(x=1.95, y=walkY, z=-1.25, yaw=-PI / 2, role="walkway"))
    addStagingAnchor(K, g, staging, "gasLampHero", Obj(x=-2.05, y=0, z=0.85, yaw=0.45, role="hero"))
    addStagingAnchor(K, g, staging, "streetBenchSeat", Obj(x=0.72, y=walkY, z=-1.56, yaw=0, role="seat",
        seatY=walkY + 0.44))
    addStagingAnchor(K, g, staging, "shopfrontLook", Obj(x=-2.25, y=walkY, z=-1.35, yaw=PI, role="viewpoint"))

    return buildOutdoorHarness(K, g, Obj(spec=GAS_LIT_STREET_SPEC, heightAt=heightAt, staging=staging,
        drivers=Obj(windTrees=windTrees, drapes=drapes, draughtEmitters=draughtEmitters,
        weatherElements=weatherElements), lampReflections=lampReflections, surfaceWeatherOpts=Obj(shelters=shelters,
        shelterFrame=g, puddles=STREET_PUDDLES, groundY=0.005, groundBand=0.04), extraVariants=["wall.brick_pier",
        "wall.plaster_dado"]))

# ── 7. Covered Bazaar / Arcade (~1685 CE) ────────────────────────────────────
COVERED_BAZAAR_SPEC = freeze_data(Obj(key="covered_bazaar", label="Ottoman Vaulted Covered Bazaar", era=[1650, 1730],
    year=1685, culture=["ottoman", "persian"], style="ottoman", region="istanbul", weatherPreset="clear",
    weatherFields=Obj(wind=3.6, toward=78, cloud=0.12, temperature=25), site=Obj(sunElevation=48, sunAzimuth=24),
    hueScheme="warm_key_cool_shadow", hueStrength="moderate", ev=-0.32, keyLux=38000, white=5300, groundAlbedo=0.25,
    skyHorizon=-0.24, skyHold=0.70, clouds=0.18, shadowSpan=11.4, defaultCamera=Obj(target=[0.05, 2.65, 0.10],
    azimuth=32, elevation=16, halfHeight=4.65, distance=28)))

def createCoveredBazaarSetting(K, parent, opts=undefined):
    """Ottoman Covered Bazaar (*Bedesten* / Vaulted Arcade Gallery): 3-bay vaulted brick-and-stone
    gallery (`composeShell`, `cutaway: 'stage'`) with striped *ablaq* `ottoman_arcade` arches,
    barrel vaults flanking a central pendentive dome with pierced roof oculus, analytical volumetric
    sunlight shafts (`createWindowLight`) slicing obliquely down through the roof oculi with floating
    sunbeam dust motes, recessed timber-shuttered merchant stalls showing warm stacked interior
    wares (`createWindowInteriorBay({ interior: 'stall' })`), billowing woven `bazaar_canopy` cloth
    awnings & stall drapes in madder/saffron/indigo, hanging brass chandeliers (`chandelier.brass_ball`)
    swaying in the gallery draught, brass candlesticks, Ottoman tea divan & low wooden stools,
    Delft/ceramic & copper vessels, and woven Anatolian rugs.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("CoveredBazaarSetting", opts.name)
    g = seat(K.anchor(parent, name), opts)

    bayW = 3.15
    galleryD = 4.65
    springY = 3.25

    bazaarSpec = Obj(prefix=f"{text(name)}.Shell", setting=Obj(era=[1650, 1730], year=1685, culture=["ottoman"],
        style="ottoman", space="outdoor"), grid=Obj(x=[bayW, bayW, bayW], z=[1.65, galleryD], storeys=[springY]),
        floor=[Obj(type="flagstone", cells=[0, 0, 2, 0], size=0.58, seed=5), Obj(type="herringbone", cells=[0, 1, 2, 1],
        seed=11)], parts=[
# Three-bay Ottoman stone-and-brick stall arcade on solid masonry piers (zero column anachronism in 1685).
Obj(part="arcade", id="stallArcade", style="ottoman", order="pier", bays=3, pitch=bayW, springY=2.35, depth=0.44,
    line=Obj({"axis": "x", "at": 1, "from": 0, "to": 3})), 
# Vaulted roof spine: barrel vaults flanking a central pendentive dome cut open for the stage camera.
Obj(part="vault", id="westVault", type="barrel", cell=[0, 1], y=springY, section="stage",
    material="brickPlain"), Obj(part="dome", id="centerDome", type="pendentive", cell=[1, 1], y=springY,
    section="stage", material="limewash"), Obj(part="vault", id="eastVault", type="barrel", cell=[2, 1], y=springY,
    section="stage", material="brickPlain"), Obj(part="vault", id="stallVaultA", type="barrel", cell=[0, 0], y=2.95,
    section="full", material="brickPlain"), Obj(part="vault", id="stallVaultB", type="barrel", cell=[1, 0], y=2.95,
    section="full", material="brickPlain"), Obj(part="vault", id="stallVaultC", type="barrel", cell=[2, 0], y=2.95,
    section="full", material="brickPlain")], walls=Obj(back=Obj(type="ashlar", height=4.55, thickness=0.44, course=0.46,
    block=1.05, material="limestone", openings=[Obj(id="stallBack0", kind="window", bay=0, v=0.85, w=1.48, h=1.55),
    Obj(id="stallBack1", kind="window", bay=1, v=0.85, w=1.48, h=1.55), Obj(id="stallBack2", kind="window", bay=2,
    v=0.85, w=1.48, h=1.55)]), left=Obj(type="ashlar", height=5.15, thickness=0.22, course=0.46, block=1.05,
    material="limestone", openings=[Obj(id="leftMashrabiya", kind="window", bay=1, v=1.35, w=1.35, h=1.65)])),
    base=Obj(drop=0.42), walk=[[3.8, 0.35], [-0.85, 0.35]])

    shell = composeShell(K, g, bazaarSpec, Obj(name=f"{text(name)}.arcade"))
    gx = shell.userData.info.grid.x
    gz = shell.userData.info.grid.z
    x0 = gx[0]
    z0 = gz[0]
    zArcade = gz[1]

    drapes = []
    hangingLights = []
    customUpdaters = []

    # Fit period carved wooden lattice mashrabiya window (1500..1900) in the left gallery wall.
    fitOpening(K, shell, "leftMashrabiya", createWindow, Obj(name=f"{text(name)}.mashrabiya", variant="mashrabiya"))

    # ── Recessed Merchant Stalls: Timber Counters, Shutter Panels, Deep Interiors & Billowing Cloth Drapes ──
    stallColors = ["#8F3B2E", "#B87E34", "#374C63"]
    stallNames = ["spiceStall", "copperStall", "textileStall"]
    timber = K.m.walnut
    copper = K.m.copper
    brass = K.m.brass

    for i in range(3):
        sx = (gx[i] + gx[i + 1]) / 2

        # Recessed lit back-of-stall interior alcove with stocked shelves & hanging bazaar stall curtains!
        backBay = createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.{text(stallNames[i])}.back", x=sx, y=0.85,
            z=z0 - 0.04, width=1.44, height=1.52, depth=1.15, interior="stall", curtainStyle="bazaar_canopy",
            curtainColor=stallColors[i], curtainOpen=0.45, windExposure=0.72, lit=0.85, mullions=[2, 2],
            frameMaterial="walnut", sillMaterial="limestone", glassOpacity=0.08, seed=10 + i * 7))
        drapes.append(backBay)

        # Timber stall counter & propped folding wooden shutters inside each arched bay.
        counter = K.anchor(g, f"{text(name)}.counter.{i}", sx, 0, zArcade - 0.52)
        emit(K, counter, timber, concat(softBlock(-1.12, 1.12, 0, 0.76, -0.34, 0.34, 0.012), softBlock(-1.18, 1.18,
            0.74, 0.80, -0.38, 0.38, 0.014), 
# Propped folding timber side shutters framing each stall arch.
softBlock(-1.26, -1.16, 0.78, 2.25, -0.24, 0.28, 0.01), softBlock(1.16, 1.26, 0.78, 2.25, -0.24, 0.28, 0.01)),
    Obj(name=f"{text(name)}.counter.{i}.wood"))
        tagSurface(counter, Obj(id=f"{text(name)}.counter.{i}.top", type="table", topY=0.80, rect=Obj(minX=-1.18,
            maxX=1.18, minZ=-0.38, maxZ=0.38)))

        # Hammered copper trays & spice bowls arrayed neatly on the stall counter.
        for k in range(-1, 1 + 1):
            tx = k * 0.56
            emit(K, counter, brass if k == 0 else copper, turned([[0.14, 0.80], [0.18, 0.82], [0.19, 0.85], [0.15,
                0.85], [0.12, 0.81], [0.02, 0.81]], 18, tx, 0.04), Obj(name=f"{text(name)}.tray.{i}.{k + 1}"))

        # Draped woven market cloth awning / curtain tucked cleanly inside each arched stall bay.
        canopy = createCurtain(K, g, Obj(name=f"{text(name)}.canopy.{i}", style="bazaar_canopy", color=stallColors[i],
            width=bayW - 0.96, height=2.28, openShare=0.56, windExposure=0.88, x=sx, y=0.02, z=zArcade - 0.04,
            seed=40 + i * 11))
        drapes.append(canopy)

    # Museum-measured trade ceramics (Delft gourd 1685..1720) & burning brass chamberstick on the central stall!
    createVessel(K, g, Obj(name=f"{text(name)}.gourdA", variant="gourd_delft", x=-0.32, y=0.80, z=zArcade - 0.52))
    createVessel(K, g, Obj(name=f"{text(name)}.gourdB", variant="gourd_delft", x=0.36, y=0.80, z=zArcade - 0.50))
    holder = createCandleHolder(K, g, Obj(name=f"{text(name)}.stallCandle", variant="chamberstick_brass", x=2.85,
        y=0.80, z=zArcade - 0.48))
    holder.userData.api.setLit(1)

    # ── Hanging Brass Chandeliers Swinging Down the Vaulted Central Spine (1640..1780) ──
    hangXs = [-bayW, 0, bayW]
    for i in range(len(hangXs)):
        fixture = hangFixture(K, g, Obj(name=f"{text(name)}.bazaarChandelier.{i}", variant="brass_ball",
            ceilingY=5.15 if i == 1 else 4.55, floorY=0, over="walkway", clearance=2.25, x=hangXs[i], z=0.72,
            priority=3))
        fixture.userData.api.setLit(1)
        hangingLights.append(Obj(fixture=fixture, windScale=0.58, gust=0.024))

    # ── Bazaar Tea Corner: Woven Anatolian Rug, Ottoman Divan, Low Stools & Copper Tea Table ──
    createWovenRug(K, g, Obj(name=f"{text(name)}.bazaarRug", x=-2.25, y=0.004, z=1.55, width=2.35, depth=1.58))
    createOttomanDivan(K, g, Obj(name=f"{text(name)}.teaDivan", x=-3.55, y=0, z=1.55, yaw=PI / 2, cover="ember"))
    createMilkingStool(K, g, Obj(name=f"{text(name)}.teaStoolA", x=-1.45, y=0, z=1.25, wood="walnut"))
    createMilkingStool(K, g, Obj(name=f"{text(name)}.teaStoolB", x=-1.42, y=0, z=1.98, wood="oak"))
    # Low hammered copper tea tray table between the divan and stools.
    teaTable = K.anchor(g, f"{text(name)}.teaTable", -2.35, 0, 1.58)
    emit(K, teaTable, K.m.walnut, turned([[0.22, 0], [0.22, 0.04], [0.16, 0.36], [0.26, 0.40], [0.02, 0.40]], 12),
        Obj(name=f"{text(name)}.teaTable.stand"))
    emit(K, teaTable, copper, turned([[0.02, 0.40], [0.36, 0.40], [0.39, 0.43], [0.37, 0.44], [0.02, 0.42]], 24),
        Obj(name=f"{text(name)}.teaTable.tray"))

    # Floating sunlit dust motes dancing inside the two pierced roof oculus sunbeams (intangible air particles).
    motes = createSunbeamDustMotes(K, g, Obj(name=f"{text(name)}.oculusMotes", count=54, x=0.0, y=2.2, z=0.75,
        width=4.2, height=3.4, depth=2.4, seed=11))
    motes.userData.nx = Obj()
    customUpdaters.append(lambda t=undefined, *_: motes.userData.api.setTime(t))

    # Analytical roof oculus sunlight shafts slicing down into the shaded bazaar gallery!
    oculusA = Obj(center=[-2.4, 4.42, 0.68], right=[1, 0, 0], up=[0, 0, 1], normal=[0, -1, 0], width=0.96, height=0.96,
        cols=1, rows=1, bar=0.02)
    oculusB = Obj(center=[0.15, 5.10, 0.68], right=[1, 0, 0], up=[0, 0, 1], normal=[0, -1, 0], width=1.08, height=1.08,
        cols=1, rows=1, bar=0.02)
    def windowShafts(lighting, _t, state, *_):
        wlA = createWindowLight(oculusA, Obj(sky=lighting.sky, exposure=lighting.exposure, tone=lighting.tone,
            target=[-2.2, 0.2, 1.1], length=5.8, visibility=11, reach=3.6, shaftGain=3.8 * (1 - 0.5 * state.cloud),
            skyShare=0))
        wlB = createWindowLight(oculusB, Obj(sky=lighting.sky, exposure=lighting.exposure, tone=lighting.tone,
            target=[0.3, 0.2, 1.1], length=6.2, visibility=10, reach=3.8, shaftGain=4.2 * (1 - 0.5 * state.cloud),
            skyShare=0))
        return Obj(window=Obj(shafts=[*wlA.shafts, *wlB.shafts], areas=[], spots=[]))

    staging = Obj()
    addStagingAnchor(K, g, staging, "gallerySpineWest", Obj(x=-2.4, y=0, z=0.65, yaw=PI / 2, role="walkway"))
    addStagingAnchor(K, g, staging, "gallerySpineCenter", Obj(x=0.25, y=0, z=0.95, yaw=-0.3, role="hero"))
    addStagingAnchor(K, g, staging, "gallerySpineEast", Obj(x=2.75, y=0, z=0.75, yaw=-PI / 2, role="walkway"))
    addStagingAnchor(K, g, staging, "teaDivanSeat", Obj(x=-3.45, y=0, z=1.55, yaw=PI / 2, role="seat", seatY=0.42))
    addStagingAnchor(K, g, staging, "stallBrowse", Obj(x=0.0, y=0, z=zArcade + 0.58, yaw=PI, role="viewpoint"))

    return buildOutdoorHarness(K, g, Obj(spec=COVERED_BAZAAR_SPEC, heightAt=lambda *_: 0, staging=staging,
        drivers=Obj(drapes=drapes, hangingLights=hangingLights, customUpdaters=customUpdaters),
        windowShafts=windowShafts, extraVariants=[*shell.userData.info.setting.variants, "window.mashrabiya",
        "chandelier.brass_ball", "lamp.chamberstick_brass", "sofa.ottoman_divan", "chair.milking_stool",
        "vessel.gourd_delft"]))

# ── 8. Historic Harbour (~1765 CE) ───────────────────────────────────────────
HISTORIC_HARBOUR_SPEC = freeze_data(Obj(key="historic_harbour", label="18th-Century Stone Quay & Harbour Warehouse",
    era=[1730, 1800], year=1765, culture=["british", "western_european"], style="georgian", region="atlantic",
    weatherPreset="breezy", weatherFields=Obj(wind=5.8, toward=44, cloud=0.36, temperature=15),
    weatherStart=Obj(wetness=0.24, puddles=0.0), site=Obj(sunElevation=17, sunAzimuth=-54),
    hueScheme="warm_key_cool_shadow", hueStrength="moderate", ev=-0.1, white=5500, groundAlbedo=0.24, skyHorizon=-0.22,
    skyHold=0.76, clouds=0.38, shadowSpan=12.2, defaultCamera=Obj(target=[-0.25, 2.85, 0.05], azimuth=30, elevation=16,
    halfHeight=5.20, distance=30)))

def createHistoricHarbourSetting(K, parent, opts=undefined):
    """18th-Century Historic Harbour Quay: dressed-granite `createQuayWall` with recessed sea-washed
    stone landing steps, timber fender pilings, and iron mooring bollards wrapped in coiled hemp
    hawsers, meeting animated wind-driven `createOpenWater` swells, backed by a two-storey ashlar &
    limewash waterfront warehouse with pitched gable roof, propped wooden `window.shutters`,
    recessed see-through counting-house sash windows with wind-stirred `sheer_linen` and `cafe_half`
    curtains, fitted `door.six_panel` wharfmaster door, projecting oak gantry crane with wind-swaying
    iron pulley hook, stacked coopered oak barrels, wooden shipping crates, Qing trade moon flask,
    wooden stool, and glowing wrought-iron harbour post lantern (`whale_oil_lamp` + `applyDraught`).
    """
    if opts is undefined:
        opts = Obj()
    name = uid("HistoricHarbourSetting", opts.name)
    g = seat(K.anchor(parent, name), opts)

    W = 10.6
    deckY = 1.15
    quayZ = 0.55  # Quay front face sits at z = +0.55; water spans z in [+0.55, +4.15].
    waterDepth = 3.65

    # 1. Stone Quay Wall, Recessed Landing Steps, Fender Pilings & Mooring Bollards.
    quay = createQuayWall(K, g, Obj(name=f"{text(name)}.quay", width=W, deckDepth=4.65, deckY=deckY, waterlineY=0.0,
        bedY=-0.82, stepsWidth=1.42, stepsX=2.55, bollards=[-3.75, -1.15, 0.95, 4.35], z=quayZ, seed=7))

    # 2. Animated Coastal Harbour Water (real dispersion waves & swells lapping the stone quay wall!).
    sea = createOpenWater(K, g, Obj(name=f"{text(name)}.harbourSea", width=W, length=waterDepth, depth=2.4, wind=5.8,
        toward=44, fetch=420, swell=Obj(height=0.14, wavelength=3.8, toward=28), block=0.82, cell=0.065,
        colors=Obj(deep="#172E3B", shallow="#39636C", foam="#D8DFDC"), x=0, y=0.02, z=quayZ + waterDepth / 2 - 0.02,
        seed=9))

    # 3. Two-Storey Dressed-Stone & Limewash Waterfront Merchant Warehouse along Back-Left Quay (stacked per storey).
    whZ = -2.35
    whW = 6.95
    whGroundH = 2.68
    whUpperH = 2.27
    whH = whGroundH + whUpperH
    whX = -1.65

    createWallBay(K, g, Obj(name=f"{text(name)}.warehouseGround", type="ashlar", material="limestone", width=whW,
        height=whGroundH, thickness=0.44, course=0.46, block=1.15, x=whX, y=deckY, z=whZ, openings=[Obj(id="officeDoor",
        kind="doorway", u=-2.25, v=0, w=1.04, h=2.24), Obj(id="officeWin", kind="window", u=-0.65, v=0.78, w=1.06,
        h=1.56), Obj(id="cargoArch", kind="doorway", u=1.65, v=0, w=1.68, h=2.42, profile="round")], seed=13))
    createWallBay(K, g, Obj(name=f"{text(name)}.warehouseUpper", type="ashlar", material="limestone", width=whW,
        height=whUpperH, thickness=0.44, course=0.46, block=1.15, x=whX, y=deckY + whGroundH, z=whZ,
        openings=[Obj(id="loftWinA", kind="window", u=-2.25, v=0.27, w=0.96, h=1.38), Obj(id="loftWinB", kind="window",
        u=-0.65, v=0.27, w=0.96, h=1.38), Obj(id="loftHatch", kind="window", u=1.65, v=0.20, w=1.36, h=1.58)], seed=14))
    # Clean dark architectural backing enclosing the warehouse rear interior rooms cleanly on the quay.
    K.boxOn(g, K.m.plinthSlab, whX, deckY, whZ - 1.15, whW + 0.04, whH, 1.38).name = f"{text(name)}.warehouseBacking"
    # Left return end wall & terracotta-slate pitched gable roof over the warehouse block.
    createWallBay(K, g, Obj(name=f"{text(name)}.warehouseEnd", type="ashlar", material="limestone", width=1.75,
        height=whH, thickness=0.44, x=whX - whW / 2, y=deckY, z=whZ - 0.88, yaw=PI / 2, seed=17))
    createRoof(K, g, Obj(name=f"{text(name)}.warehouseRoof", type="gable", width=whW + 0.16, depth=1.95, pitch=0.56,
        eave=0.28, cover="greyTile", x=whX, y=deckY + whH, z=whZ - 0.96, section="full"))

    # Period 18th-c. Georgian 6-panel timber wharfmaster door (1720..1840) seated in the office doorway.
    whDoor = createDoor(K, g, Obj(name=f"{text(name)}.officeDoor", variant="six_panel", x=whX - 2.25, y=deckY,
        z=whZ - 0.16, opening=Obj(w=1.04, h=2.24, arch="square", depth=0.32)))
    whDoor.userData.api.setOpen(0.24)

    # Wooden exterior cargo shutters propped open flanking the upper loading loft hatch (1750..now).
    loftShutters = createWindow(K, g, Obj(name=f"{text(name)}.loftShutters", variant="shutters", x=whX + 1.65,
        y=deckY + 2.88, z=whZ - 0.04, opening=Obj(w=1.36, h=1.58, arch="square", depth=0.44)))
    loftShutters.userData.api.setOpen(2.25, 2.35)

    drapes = []
    draughtEmitters = []
    waterElements = [Obj(element=sea)]
    customUpdaters = []
    lampReflections = []

    # ── See-Through Recessed Warehouse Windows & Cargo Bay Interiors + Wind-Stirred Curtains ──
    # 1. Wharfmaster counting-house window (cafe half-curtains + glowing desk/ledger room inside).
    drapes.append(createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.countingHouseWin", x=whX - 0.65, y=deckY + 0.78,
        z=whZ - 0.04, width=1.04, height=1.52, depth=1.20, interior="counting_house", curtainStyle="cafe_half",
        curtainColor="#D6CCB6", curtainOpen=0.28, windExposure=0.42, lit=0.95, mullions=[2, 3], frameMaterial="oak",
        sillMaterial="limestone", glassOpacity=0.16, seed=11)))

    # 2. Upper loft sash windows (sheer linen curtains catching sea air!).
    for ux, lit, sd in [[-2.25, 0.72, 23], [-0.65, 0.48, 29]]:
        drapes.append(createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.loftWin.{text(sd)}", x=whX + ux,
            y=deckY + 2.95, z=whZ - 0.04, width=0.94, height=1.34, depth=1.15, interior="counting_house",
            curtainStyle="sheer_linen", curtainColor="#DBD3C2", curtainOpen=0.44, windExposure=0.62, lit=lit,
            mullions=[2, 3], frameMaterial="oak", sillMaterial="limestone", glassOpacity=0.16, seed=sd)))

    # 3. Open arched ground cargo bay & upper loft hatch recessed shadows showing crates & barrels inside.
    drapes.append(createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.cargoBayInterior", x=whX + 1.65, y=deckY,
        z=whZ - 0.04, width=1.64, height=2.36, depth=1.35, interior="stall", curtainStyle="bazaar_canopy",
        curtainColor="#A99A7E", curtainOpen=0.68, windExposure=0.95, lit=0.45, mullions=[1, 1], frameMaterial="oak",
        sillMaterial="limestone", glassOpacity=0.01, arched=True, seed=37)))
    createWindowInteriorBay(K, g, Obj(name=f"{text(name)}.loftHatchInterior", x=whX + 1.65, y=deckY + 2.88,
        z=whZ - 0.06, width=1.32, height=1.54, depth=1.15, interior="stall", curtainStyle=None, lit=0.35, mullions=[1,
        1], frameMaterial="oak", sillMaterial="limestone", glassOpacity=0.01, seed=43))

    # ── Projecting Timber Warehouse Hoist Beam & Wind-Swaying Iron Cargo Pulley Hook ──
    hoistX = whX + 1.65
    hoistY = deckY + whH - 0.25
    emit(K, g, K.m.oak, concat(softBlock(hoistX - 0.10, hoistX + 0.10, hoistY - 0.12, hoistY + 0.10, whZ - 0.35,
        whZ + 1.55, 0.012), bar([hoistX, hoistY - 0.72, whZ + 0.02], [hoistX, hoistY - 0.08, whZ + 1.05], 0.065, 8)),
        Obj(name=f"{text(name)}.hoistGantry"))

    pulleyPivot = K.dynamic(g, f"{text(name)}.pulleySwing", hoistX, hoistY - 0.12, whZ + 1.38)
    emit(K, pulleyPivot, K.m.castIron, concat(softBlock(-0.06, 0.06, -0.26, 0.02, -0.09, 0.09, 0.008), turned([[0.09,
        -0.18], [0.09, -0.10]], 16)), Obj(name=f"{text(name)}.pulleyBlock"))
    emit(K, pulleyPivot, groundMaterial(K, "hemp"), bar([0, -0.22, 0], [0, -2.05, 0], 0.015, 8),
        Obj(name=f"{text(name)}.hoistRope"))
    emit(K, pulleyPivot, K.m.castIron, concat(turned([[0.036, -2.14], [0.036, -2.02]], 10), bar([0, -2.14, 0], [0.07,
        -2.26, 0], 0.014, 8), bar([0.07, -2.26, 0], [-0.04, -2.35, 0], 0.014, 8)), Obj(name=f"{text(name)}.hoistHook"))

    def fn(t=undefined, opts=undefined, *_):
        wind = opts.wind
        swayX = wind.respond(hoistX, hoistY, whZ + 1.38, t, 0.38, 0.08) * 0.028 if wind else 0.03 * math.sin(t * 2.1)
        pulleyPivot.rotation.z = -swayX
        pulleyPivot.rotation.x = 0.45 * swayX + 0.018 * math.sin(t * 1.45)
    customUpdaters.append(fn)

    # ── Quay Cargo Stacks: Barrels, Shipping Crates, Qing Trade Flask, Wooden Stool & Harbour Lantern ──
    createCargoBarrel(K, g, Obj(name=f"{text(name)}.barrelA", x=2.12, y=deckY, z=-1.92))
    createCargoBarrel(K, g, Obj(name=f"{text(name)}.barrelB", x=3.05, y=deckY, z=-1.92))
    createCargoBarrel(K, g, Obj(name=f"{text(name)}.barrelC", x=2.15, y=deckY, z=-1.18, laid=True, yaw=0.28))

    crateA = createCargoCrate(K, g, Obj(name=f"{text(name)}.crateA", x=3.92, y=deckY, z=-1.68, width=0.92, height=0.72,
        depth=0.72, yaw=-0.18))
    tagSurface(crateA, Obj(id=f"{text(name)}.crateA.top", type="table", topY=0.72, rect=Obj(minX=-0.46, maxX=0.46,
        minZ=-0.36, maxZ=0.36)))
    crateB = createCargoCrate(K, g, Obj(name=f"{text(name)}.crateB", x=3.88, y=deckY + 0.72, z=-1.65, width=0.62,
        height=0.52, depth=0.54, yaw=0.35))
    if get(crateB.userData.nx, "furniture"):
        crateB.userData.nx.furniture.grounded = False
    crateC = createCargoCrate(K, g, Obj(name=f"{text(name)}.crateC", x=-1.65, y=deckY, z=-1.42, width=0.78, height=0.64,
        depth=0.60, yaw=0.06))
    tagSurface(crateC, Obj(id=f"{text(name)}.crateC.top", type="table", topY=0.64, rect=Obj(minX=-0.39, maxX=0.39,
        minZ=-0.30, maxZ=0.30)))
    createVessel(K, g, Obj(name=f"{text(name)}.qingFlask", variant="moon_flask_qing", x=-1.65, y=deckY + 0.64, z=-1.42,
        yaw=0.25))
    createMilkingStool(K, g, Obj(name=f"{text(name)}.quayStool", x=-2.95, y=deckY, z=-1.45, wood="oak"))

    # Wrought-iron 18th-c. Harbour Wharf Post Lantern (whale-oil flame coupled to applyDraught!).
    hLamp = createStreetLamp(K, g, Obj(name=f"{text(name)}.harbourLantern", variant="single", style="lantern",
        height=3.15, x=1.55, y=deckY, z=-0.35, source="whale_oil_lamp", lumens=380, kelvin=1950, priority=3))
    if get(hLamp.userData.emitters, 0):
        draughtEmitters.append(Obj(emitter=hLamp.userData.emitters[0], opts=Obj(heatReleaseKw=0.09, shelter=0.42)))
        lampReflections.append(Obj(anchor=hLamp.userData.emitters[0].anchor, kelvin=1950, lumens=380))

    # Timber seawall boundary railing on the right quay end.
    emit(K, g, groundMaterial(K, "weathered"), concat(softBlock(4.85, 5.05, deckY, deckY + 0.96, -3.55, -3.35, 0.01),
        softBlock(4.85, 5.05, deckY, deckY + 0.96, -1.75, -1.55, 0.01), softBlock(4.85, 5.05, deckY, deckY + 0.96,
        -0.15, 0.05, 0.01), softBlock(4.88, 5.02, deckY + 0.80, deckY + 0.92, -3.58, 0.08, 0.008), softBlock(4.88, 5.02,
        deckY + 0.42, deckY + 0.52, -3.58, 0.08, 0.008)), Obj(name=f"{text(name)}.quayRail"))

    def heightAt(x, z=undefined, *_):
        qh = quay.userData.api.heightAt(x, z - quayZ)
        return qh if is_finite(qh) else 0.02

    staging = Obj()
    addStagingAnchor(K, g, staging, "quayWalkWest", Obj(x=-2.45, y=deckY, z=-0.65, yaw=PI / 2, role="walkway"))
    addStagingAnchor(K, g, staging, "quayEdgeHero", Obj(x=0.15, y=deckY, z=-0.58, yaw=0.25, role="hero"))
    addStagingAnchor(K, g, staging, "landingTop", Obj(x=2.55, y=deckY, z=-0.95, yaw=0, role="viewpoint"))
    addStagingAnchor(K, g, staging, "stoolSeat", Obj(x=-2.95, y=deckY, z=-1.45, yaw=0.35, role="seat",
        seatY=deckY + 0.44))

    return buildOutdoorHarness(K, g, Obj(spec=HISTORIC_HARBOUR_SPEC, heightAt=heightAt, staging=staging,
        drivers=Obj(drapes=drapes, draughtEmitters=draughtEmitters, waterElements=waterElements,
        customUpdaters=customUpdaters), lampReflections=lampReflections, surfaceWeatherOpts=Obj(groundY=deckY,
        groundBand=0.12), extraVariants=["wall.ashlar", "roof.gable", "door.six_panel", "window.shutters",
        "chair.milking_stool", "vessel.moon_flask_qing"]))

