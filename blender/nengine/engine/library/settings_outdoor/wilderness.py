# SPDX-License-Identifier: MIT
# Translated from src/library/settings_outdoor/wilderness.js. Do not edit.
"""Open Wilderness & Highland Outdoor Era Settings:
  9. Steppe Camp (`steppe_camp`, ~1280 CE, Eurasian Steppe Felt Yurt Encampment)
 10. Alpine Pass (`alpine_pass`, ~1825 CE, 19th-c. High-Altitude Mountain Switchback Pass)
"""
import math
from ...js import Obj, default, div, freeze_data, get, take, text, undefined
from ...validation.spatial_tags import tagSurface
from ..common import seat, uid
from ..arch.geometry import (bar, concat, emit, softBlock, turned, turnY, move)
from ..vessels.index import createVessel
from ..venue import createWovenRug
from ..fire_elements import createFire
from ..ground_elements import createRockStrata, createScree, createSnowBlanket
from ..weather_elements import createSnowfall
from ..terrain.index import (createSwitchbackTrail, createTerrainField, createYurt, groundMaterial, relief, smooth)
from .common import addStagingAnchor, buildOutdoorHarness, createAlpineConifer, createCurtain

PI = math.pi
TAU = PI * 2
hypot = math.hypot

# ── 9. Steppe Camp (~1280 CE) ────────────────────────────────────────────────
STEPPE_CAMP_SPEC = freeze_data(Obj(key="steppe_camp", label="Eurasian Steppe Yurt Camp at Dusk", era=[1200, 1350],
    year=1280, culture=["central_asian", "mongol", "turkic"], style="nomadic", region="steppe", weatherPreset="breezy",
    weatherFields=Obj(wind=5.6, toward=64, gustiness=1.05, cloud=0.24, temperature=8), site=Obj(sunElevation=-1.4,
    sunAzimuth=-76, moonElevation=26, moonAzimuth=114, moonPhase=0.68), hueScheme="firelight_and_deep_blue",
    hueStrength="moderate", ev=-0.55, white=5100, groundAlbedo=0.20, skyHorizon=-0.18, skyHold=0.68, clouds=0.30,
    starGain=1.4, shadowSpan=11.4, defaultCamera=Obj(target=[0.05, 1.45, 0.20], azimuth=28, elevation=15,
    halfHeight=3.65, distance=26)))

def createSteppeCampSetting(K, parent, opts=undefined):
    """13th-century Eurasian Steppe Nomadic Camp: gently rolling sculpted steppe grassland
    (`createTerrainField`) with trodden camp clearing, dry-grass tufts, and scattered granite
    rocks; hero circular felt yurt (*ger*, `createYurt`) with woven madder & saffron trim bands,
    pegged guy-ropes, spoked smoke-ring crown (*toono*), and wind-stirred `steppe_felt_flap`
    doorway curtain; stone-ringed open campfire (`createFire({ kind: 'bonfire' })`) with wind-tilted
    flames, downwind smoke plume, popping embers, and forged iron tripod cauldron; tethered timber
    hitching posts (*serge*) with draped rope & fluttering wind-driven cloth pennants; woven camp
    rug, carved low nomadic stools, stacked firewood, travel chest, copper ewer, and Silk Road
    Goryeo celadon vessel (`maebyeong_goryeo`) set beneath a vast golden-indigo twilight sky.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("SteppeCampSetting", opts.name)
    g = seat(K.anchor(parent, name), opts)

    W = 10.8
    D = 7.8

    # Gently rolling steppe terrain flattened smoothly around the yurt pad (-1.85, -1.05) & campfire (+1.72, +0.72).
    yurtX = -1.85
    yurtZ = -1.05
    fireX = 1.72
    fireZ = 0.72

    def steppeHeight(x=undefined, z=undefined, *_):
        swell = 0.28 * relief(x, z, 5.2, 7) + 0.08 * relief(x + 2.5, z - 1.8, 2.3, 19) - 0.05 * z
        dYurt = hypot(x - yurtX, z - yurtZ)
        dFire = hypot(x - fireX, z - fireZ)
        dRug = hypot(x - 0.05, z - 1.68)
        flatYurt = 1 - smooth(2.15, 3.65, dYurt)
        flatFire = 1 - smooth(1.35, 2.85, dFire)
        flatRug = 1 - smooth(1.15, 2.15, dRug)
        flat = max(flatYurt, flatFire, flatRug)
        return swell * (1 - flat) + 0.06 * flat

    def cover(x, z=undefined, *_):
        d = min(hypot(x - yurtX, z - yurtZ) * 0.72, hypot(x - fireX, z - fireZ))
        return 0.032 * (1 - smooth(1.35, 2.45, d)) - 0.035 * smooth(2.2, 3.0, d)
    def cover_2(x, z=undefined, *_):
        d = min(hypot(x - yurtX, z - yurtZ), hypot(x - fireX, z - fireZ))
        patch = relief(x + 1.4, z - 2.1, 3.2, 31)
        return 0.025 * smooth(2.2, 3.3, d) * smooth(-0.1, 0.5, patch) - 0.03 * (1 - smooth(2.0, 2.8, d))
    terrain = createTerrainField(K, g, Obj(name=f"{text(name)}.steppeGround", width=W, depth=D, step=0.30,
        material="drygrass", bottom=-0.46, repose="soil", height=steppeHeight, covers=[Obj(label="campClearing",
        material="trodden", cover=cover, step=0.28), Obj(label="meadowPatch", material="meadow", cover=cover_2,
        step=0.32)], boulders=[Obj(x=4.15, z=-2.35, w=0.88, h=0.52, d=0.68, yaw=0.4, material="granite"), Obj(x=-4.45,
        z=2.25, w=0.74, h=0.42, d=0.62, yaw=1.5, material="granite"), Obj(x=3.85, z=2.65, w=0.64, h=0.36, d=0.52,
        yaw=2.3, material="fieldstone")], tufts=Obj(count=42, material="drygrass", height=0.22, gap=0.45, seed=29,
        fit=lambda x, z, *_: hypot(x - yurtX, z - yurtZ) > 2.45 and hypot(x - fireX, z - fireZ) > 1.35), walkPath=[[3.6,
        2.1], [1.6, 1.85], [-0.15, 0.95], [-1.05, 1.45]], pad=False, seed=7))

    def heightAt(x, z=undefined, *_):
        return terrain.userData.api.heightAt(max(-W / 2 + 0.05, min(W / 2 - 0.05, x)), max(-D / 2 + 0.05,
            min(D / 2 - 0.05, z)))

    # ── Hero Circular Felt Yurt (Ger) Facing the Campfire ──
    yurtYaw = 0.58
    yurtY = heightAt(yurtX, yurtZ)
    createYurt(K, g, Obj(name=f"{text(name)}.heroYurt", x=yurtX, y=yurtY, z=yurtZ, yaw=yurtYaw, radius=2.15,
        wallHeight=1.82, crownHeight=2.95, doorOpen=True))

    drapes = []
    fireElements = []
    draughtEmitters = []

    # Wind-stirred woven felt doorway curtain hanging across the open yurt entrance!
    doorDist = 2.18
    flap = createCurtain(K, g, Obj(name=f"{text(name)}.yurtDoorFlap", style="steppe_felt_flap", color="#96422F",
        width=0.94, height=1.48, openShare=0.48, windExposure=0.95, x=yurtX + math.sin(yurtYaw) * doorDist,
        y=yurtY + 0.08, z=yurtZ + math.cos(yurtYaw) * doorDist, yaw=yurtYaw, seed=13))
    drapes.append(flap)

    # ── Living Open Campfire (createFire: bonfire) + Iron Tripod Cauldron ──
    fireY = heightAt(fireX, fireZ)
    campfire = createFire(K, g, Obj(name=f"{text(name)}.campfire", kind="bonfire", x=fireX, y=fireY, z=fireZ,
        heatReleaseKw=24, diameter=0.58, smoke=True, embers=True, seed=11))
    fireElements.append(Obj(element=campfire, level=1.0, density=0.92))
    if get(campfire.userData.emitters, 0):
        draughtEmitters.append(Obj(emitter=campfire.userData.emitters[0], opts=Obj(heatReleaseKw=24, shelter=0)))

    # Wrought-iron nomad cooking tripod straddling the fire pit with suspended hammered copper cauldron.
    tripod = K.anchor(g, f"{text(name)}.cookingTripod", fireX, fireY, fireZ)
    ironLegs = []
    for i in range(3):
        a = div(i, 3) * TAU + 0.42
        ironLegs.append(bar([math.cos(a) * 0.78, -0.02, math.sin(a) * 0.78], [math.cos(a) * 0.04, 1.38,
            math.sin(a) * 0.04], 0.015, 8))
    ironLegs.append(bar([0, 1.36, 0], [0, 0.78, 0], 0.008, 6))
    emit(K, tripod, K.m.castIron, concat(*ironLegs), Obj(name=f"{text(name)}.tripod.iron"))
    emit(K, tripod, K.m.copper, turned([[0.02, 0.56], [0.14, 0.58], [0.22, 0.66], [0.23, 0.78], [0.19, 0.84], [0.21,
        0.86], [0.17, 0.86], [0.16, 0.80], [0.02, 0.79]], 20), Obj(name=f"{text(name)}.tripod.cauldron"))

    # ── Tethered Timber Hitching Posts (Serge) with Draped Rope & Fluttering Wind Pennants ──
    postA = [2.65, -1.85]
    postB = [4.15, -1.35]
    pyA = heightAt(postA[0], postA[1])
    pyB = heightAt(postB[0], postB[1])
    emit(K, g, K.m.walnut, concat(turned([[0.095, pyA - 0.06], [0.088, pyA + 1.38], [0.105, pyA + 1.46], [0.072,
        pyA + 1.62], [0.02, pyA + 1.68]], 10, postA[0], postA[1]), turned([[0.095, pyB - 0.06], [0.088, pyB + 1.35],
        [0.105, pyB + 1.42], [0.072, pyB + 1.58], [0.02, pyB + 1.64]], 10, postB[0], postB[1])),
        Obj(name=f"{text(name)}.hitchingPosts"))
    # Draped hemp tether line slung between the two posts (two separate watertight spans meeting cleanly at sag knot).
    midX = (postA[0] + postB[0]) / 2
    midY = (pyA + pyB) / 2 + 0.96
    midZ = (postA[1] + postB[1]) / 2
    emit(K, g, groundMaterial(K, "hemp"), bar([postA[0], pyA + 1.18, postA[1]], [midX - 0.01, midY, midZ], 0.014, 8),
        Obj(name=f"{text(name)}.tetherRopeA"))
    emit(K, g, groundMaterial(K, "hemp"), bar([midX + 0.01, midY, midZ], [postB[0], pyB + 1.16, postB[1]], 0.014, 8),
        Obj(name=f"{text(name)}.tetherRopeB"))

    # Fluttering nomadic wool streamers/pennants tied to the hitching rail, bending strongly in steppe wind!
    pennant = createCurtain(K, g, Obj(name=f"{text(name)}.campPennants", style="noren_split", color="#B87C33",
        width=1.18, height=1.05, dropFrac=0.48, panels=3, windExposure=1.15, x=(postA[0] + postB[0]) / 2,
        y=(pyA + pyB) / 2 + 0.08, z=(postA[1] + postB[1]) / 2, yaw=math.atan2(postB[0] - postA[0],
        postB[1] - postA[1]) - PI / 2, seed=31))
    drapes.append(pennant)

    # ── Camp Life: Woven Wool Carpet, Carved Low Stools, Stacked Firewood, Chest & Trade Vessel ──
    rugX = 0.05
    rugZ = 1.68
    rugY = heightAt(rugX, rugZ)
    createWovenRug(K, g, Obj(name=f"{text(name)}.campRug", x=rugX, y=rugY + 0.022, z=rugZ, width=1.85, depth=1.32,
        yaw=0.22))

    # Two carved low timber nomadic stools beside the fire.
    stoolCoords = [[0.25, 1.55, 0.4], [2.65, 1.48, -0.8]]
    for i in range(len(stoolCoords)):
        sx, sz, yaw = take(stoolCoords[i], 3)
        sy = heightAt(sx, sz)
        st = K.anchor(g, f"{text(name)}.campStool.{i}", sx, sy, sz)
        st.rotation.y = yaw
        emit(K, st, K.m.oak, concat(softBlock(-0.22, 0.22, 0.32, 0.37, -0.17, 0.17, 0.01), softBlock(-0.18, -0.12, 0,
            0.322, -0.13, 0.13, 0.008), softBlock(0.12, 0.18, 0, 0.322, -0.13, 0.13, 0.008), softBlock(-0.14, 0.14,
            0.10, 0.15, -0.04, 0.04, 0.006)), Obj(name=f"{text(name)}.campStool.{i}.wood"))

    # Painted nomadic timber travel chest & Silk Road Goryeo celadon vessel (1050..1350) seated cleanly on chest top.
    chestX = 1.18
    chestZ = -1.78
    chestY = heightAt(chestX, chestZ)
    chest = K.anchor(g, f"{text(name)}.travelChest", chestX, chestY, chestZ)
    chest.rotation.y = -0.28
    emit(K, chest, groundMaterial(K, "madder"), softBlock(-0.46, 0.46, 0.02, 0.44, -0.26, 0.26, 0.012),
        Obj(name=f"{text(name)}.chest.body"))
    emit(K, chest, K.m.brass, concat(softBlock(-0.47, -0.41, 0.0, 0.45, -0.27, 0.27, 0.006), softBlock(0.41, 0.47, 0.0,
        0.45, -0.27, 0.27, 0.006)), Obj(name=f"{text(name)}.chest.straps"))
    tagSurface(chest, Obj(id=f"{text(name)}.chest.top", type="table", topY=0.44, rect=Obj(minX=-0.46, maxX=0.46,
        minZ=-0.26, maxZ=0.26)))
    createVessel(K, g, Obj(name=f"{text(name)}.tradeMaebyeong", variant="maebyeong_goryeo", x=chestX, y=chestY + 0.44,
        z=chestZ))

    # Stacked split birch/pine firewood pile near the fire.
    woodX = 3.15
    woodZ = 0.38
    woodY = heightAt(woodX, woodZ)
    logs = []
    for row in range(3):
        for k in range(4 - row):
            lx = (k - div(3 - row, 2)) * 0.11
            ly = 0.045 + row * 0.088
            logs.append(bar([lx, ly, -0.34], [lx, ly, 0.34], 0.046, 8))
    emit(K, g, groundMaterial(K, "weathered"), move(turnY(concat(*logs), 0.38), woodX, woodY, woodZ),
        Obj(name=f"{text(name)}.firewoodStack"))

    staging = Obj()
    addStagingAnchor(K, g, staging, "yurtEntrance", Obj(x=-0.35, y=heightAt(-0.35, 0.45), z=0.45, yaw=0.58,
        role="entry"))
    addStagingAnchor(K, g, staging, "campfireHero", Obj(x=0.42, y=heightAt(0.42, 0.88), z=0.88, yaw=1.35, role="hero"))
    addStagingAnchor(K, g, staging, "stoolWestSeat", Obj(x=0.25, y=heightAt(0.25, 1.55), z=1.55, yaw=0.4, role="seat",
        seatY=heightAt(0.25, 1.55) + 0.37))
    addStagingAnchor(K, g, staging, "stoolEastSeat", Obj(x=2.65, y=heightAt(2.65, 1.48), z=1.48, yaw=-0.8, role="seat",
        seatY=heightAt(2.65, 1.48) + 0.37))
    addStagingAnchor(K, g, staging, "steppeHorizonView", Obj(x=2.35, y=heightAt(2.35, -0.75), z=-0.75, yaw=-0.65,
        role="viewpoint"))

    return buildOutdoorHarness(K, g, Obj(spec=STEPPE_CAMP_SPEC, heightAt=heightAt, staging=staging,
        drivers=Obj(drapes=drapes, fireElements=fireElements, draughtEmitters=draughtEmitters),
        extraVariants=["vessel.maebyeong_goryeo"]))

# ── 10. Alpine Pass (~1825 CE) ───────────────────────────────────────────────
ALPINE_PASS_SPEC = freeze_data(Obj(key="alpine_pass", label="High-Altitude Alpine Switchback Pass", era=[1790, 1860],
    year=1825, culture=["western_european", "swiss"], style="alpine", region="alps", weatherPreset="clear",
    weatherFields=Obj(wind=6.4, toward=74, gustiness=1.15, snow=0.14, snowType="dendrite", cloud=0.28, visibility=9000,
    temperature=-4), weatherStart=Obj(snowDepth=0.055), site=Obj(sunElevation=26, sunAzimuth=-48),
    hueScheme="warm_key_cool_shadow", hueStrength="restrained", ev=-0.15, white=5800, groundAlbedo=0.48,
    skyHorizon=-0.22, skyHold=0.78, clouds=0.30, shadowSpan=11.8, defaultCamera=Obj(target=[-0.15, 2.05, 0.0],
    azimuth=32, elevation=18, halfHeight=4.45, distance=28)))

def createAlpinePassSetting(K, parent, opts=undefined):
    """19th-Century High-Altitude Alpine Pass: dipping stratified granite & schist rock cliffs
    (`createRockStrata`), cascading angular frost-shattered scree fan (`createScree`) obeying the
    gravel angle of repose, stepped stone switchback trail (`createSwitchbackTrail`) with walkable
    slope, dry-stone parapet retaining wall, stacked stone cairn, weathered timber mountain pass
    waymarker, layered wind-drifted snow blanket + `createSnowBlanket` caps & `surface_weather`
    frost, wind-bent snow-dusted mountain conifers (`createAlpineConifer`) swaying in `wind_field`,
    and crisp diagonal `createSnowfall({ type: 'dendrite' })` beneath a high-altitude sky.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("AlpinePassSetting", opts.name)
    g = seat(K.anchor(parent, name), opts)

    W = 10.4
    D = 7.6

    # 1. Sculpted Stepped Switchback Mountain Trail, Snow Drifts, Dry-Stone Parapet, Cairn & Waymarker.
    pass_ = createSwitchbackTrail(K, g, Obj(name=f"{text(name)}.switchback", width=W, depth=D, step=0.28, bottom=-0.58,
        snowCover=0.78, seed=11))
    def heightAt(x, z=undefined, *_):
        return pass_.userData.api.heightAt(max(-W / 2 + 0.05, min(W / 2 - 0.05, x)), max(-D / 2 + 0.05,
            min(D / 2 - 0.05, z)))

    # 2. Dipping Stratified Alpine Cliff Wall Towering Behind the Back-Left Pass Rim (`ground_elements`).
    cliffColors = ["#787C80", "#5B6066", "#92969A"]
    cliffBack = createRockStrata(K, g, Obj(name=f"{text(name)}.cliffBack", width=5.8, height=3.55, depth=1.35, beds=18,
        dip=7, colors=cliffColors, x=-1.95, y=heightAt(-1.95, -3.15) - 0.28, z=-3.22, seed=7))
    cliffLeft = createRockStrata(K, g, Obj(name=f"{text(name)}.cliffLeft", width=3.6, height=2.85, depth=0.92, beds=15,
        dip=-6, colors=cliffColors, x=-4.75, y=heightAt(-4.65, -1.65) - 0.24, z=-1.65, yaw=PI / 2, seed=15))

    # 3. Cascading Angular Frost-Shattered Scree Fan Spilling From the Cliff Foot (`ground_elements`).
    cliffScree = createScree(K, g, Obj(name=f"{text(name)}.cliffScree", width=3.15, height=1.05, angle=28, count=220,
        colors=["#797A7B", "#64676A", "#909294"], x=-2.25, y=heightAt(-2.25, -2.95) - 0.14, z=-3.05, seed=9))
    # Interlocking geological strata and scree fans blend organically into the mountain terrain.
    for geo in [cliffBack, cliffLeft, cliffScree]:
        if get(geo.userData.nx, "furniture"):
            geo.userData.nx.furniture.solids = []
            geo.userData.nx.furniture.grounded = False

    # 4. Sculpted Snow Blanket Caps Resting on Upper Ledges & Trail Margins (`ground_elements`).
    snowCaps = [createSnowBlanket(K, g, Obj(name=f"{text(name)}.snowCapNorth", width=2.45, length=1.25, x=2.35,
        y=heightAt(2.35, -3.05) + 0.02, z=-3.05, maxDepth=0.12, depth=0.065, seed=5)), createSnowBlanket(K, g,
        Obj(name=f"{text(name)}.snowCapSouth", width=2.15, length=1.05, x=-2.45, y=heightAt(-2.45, 2.85) + 0.02, z=2.85,
        maxDepth=0.12, depth=0.06, seed=13))]

    # 5. Wind-Bent Snow-Dusted Mountain Conifers Gripping the Rocky Pass Outcrops!
    windTrees = []
    coniferSpecs = [Obj(x=2.85, z=-2.95, height=4.15, radius=1.02, lean=[0.28, 0.08], seed=3), Obj(x=4.15, z=-1.45,
        height=3.45, radius=0.88, lean=[0.24, 0.06], seed=9), Obj(x=-3.15, z=2.55, height=3.65, radius=0.94, lean=[0.26,
        0.10], seed=17)]
    for i in range(len(coniferSpecs)):
        c = coniferSpecs[i]
        tree = createAlpineConifer(K, g, Obj(name=f"{text(name)}.conifer.{i}", x=c.x, y=heightAt(c.x, c.z) - 0.08,
            z=c.z, height=c.height, radius=c.radius, snow=0.82, lean=c.lean, seed=c.seed))
        windTrees.append(tree)

    # 6. Swirling High-Altitude Dendrite Snowfall Carried Across the Pass by Mountain Wind!
    snowfall = createSnowfall(K, g, Obj(name=f"{text(name)}.alpineSnow", area=Obj(minX=-W / 2 + 0.2, maxX=W / 2 - 0.2,
        minZ=-D / 2 + 0.2, maxZ=D / 2 - 0.2), top=6.8, groundY=0.15, capacity=850, type="dendrite", seed=21))

    def update(t=undefined, opts=undefined, *_):
        wind, state, tones = opts.wind, opts.state, opts.tones
        snowfall.userData.api.update(t, Obj(intensity=default(get(state, "snow"), 0.42), wind=wind, tones=tones))
        depth = default(get(state, "snowDepth"), 0.055)
        for i in range(len(snowCaps)):
            snowCaps[i].userData.api.setDepth(depth)
    weatherElements = [Obj(update=update)]

    staging = Obj()
    addStagingAnchor(K, g, staging, "trailEntrySouth", Obj(x=3.25, y=heightAt(3.25, 2.35), z=2.35, yaw=-1.35,
        role="walkway"))
    addStagingAnchor(K, g, staging, "switchbackMidHero", Obj(x=-1.15, y=heightAt(-1.15, 0.95), z=0.95, yaw=-0.75,
        role="hero"))
    addStagingAnchor(K, g, staging, "cairnHairpin", Obj(x=-2.85, y=heightAt(-2.85, -0.35), z=-0.35, yaw=0.65,
        role="viewpoint"))
    addStagingAnchor(K, g, staging, "upperPassExit", Obj(x=1.95, y=heightAt(1.95, -2.25), z=-2.25, yaw=1.45,
        role="walkway"))

    return buildOutdoorHarness(K, g, Obj(spec=ALPINE_PASS_SPEC, heightAt=heightAt, staging=staging,
        drivers=Obj(windTrees=windTrees, weatherElements=weatherElements), surfaceWeatherOpts=Obj(snowColor="#E3E9EE"),
        extraVariants=[]))

