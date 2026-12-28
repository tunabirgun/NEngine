# SPDX-License-Identifier: MIT
# Translated from src/library/settings_outdoor/common.js. Do not edit.
"""Shared Framework for High-Detail Outdoor Era Settings

Provides:
  - Era-varied, wind-coupled curtain builders (`CURTAIN_STYLES`, `createCurtain`) using `drapery.js`
  - See-through recessed window interiors (`createWindowInteriorBay`) with period room depth,
    furniture/lamp silhouettes, semi-transparent glass panes, and wind-driven curtains
  - Sculptural outdoor botanical & vernacular helpers (alpine conifers, Mediterranean citrus,
    Japanese maple, stone lantern, tsukubai water basin, cloister wellhead, harbour cargo/crane)
  - Unified outdoor environment & wind/weather/lighting coordinator (`createOutdoorSettingHarness`)
    coupling every tree, curtain, hanging lamp, flame, water sheet, and weather mark to one shared
    `wind_field` + `createWeather` + `createPhysicalLighting({ softShadows: true })` + layered sky.
"""
import math
from ...js import (Map, Obj, RangeError, Set, assign, at, default, div, fields, freeze_data, get, includes, irange,
    is_finite, join, keys, merge, nil, power, put, rem, sort, take, text, truthy, undefined, with_getters)
from ...core import three as T
from ...core.math import clamp, hash01
from ...core.weather import createWeather, createWeatherState, weatherTones
from ...core.surface_weather import createSurfaceWeather
from ...core.daylight import createSkyBackdrop, evalDaylight
from ...core.physical_lighting import createPhysicalLighting
from ...core.photometry import createExposure
from ...core.atmosphere import createAtmosphereState, evalFogBanks
from ...core.light_color import buildLightScheme, chromaticityToLinear, constrainLightColor, linearLuminance
from ...core.emitter_tags import tagEmitter
from ...kinematics.wind_field import applyDraught, createWindField, createWindSample
from ...kinematics.tactile_dynamics import evalWindGust
from ...validation.spatial_tags import tagFurniture
from ..common import expose, seat, solidSpan, uid
from ..drapery import createDrape
from ..arch.parts import archMaterial
from ..arch.geometry import (bar, beam, block, blockOn, concat, emit, loft, move, ringAt, softBlock, sweep, turned,
    turnY)
from ..terrain.kit import groundMaterial

TAU = math.pi * 2
cos = math.cos
sin = math.sin
max_ = max
min_ = min
sqrt = math.sqrt

# ── 1. Varied Period Curtain System (drapery.js + shared wind_field) ─────────
CURTAIN_STYLES = freeze_data(Obj(sheer_linen=freeze_data(Obj(label="Sheer linen / lace curtains", color="#DDD5C5",
    roughness=0.92, opacity=0.78, transparent=True, areal=0.13, fullness=1.9, folds=7, layout="pair", openShare=0.34,
    rodMaterial="brass")), heavy_velvet=freeze_data(Obj(label="Heavy tied-back velvet / wool drapes", color="#6C2F2B",
    roughness=0.95, opacity=1.0, transparent=False, areal=0.50, fullness=2.1, folds=6, layout="pair", openShare=0.36,
    pelmet=True, tieback=True, rodMaterial="brass")),
    cafe_half=freeze_data(Obj(label="Half-height pleated cafe / shop curtains", color="#CFC5B2", roughness=0.90,
    opacity=0.86, transparent=True, areal=0.20, fullness=1.85, folds=8, layout="cafe", openShare=0.44, dropFrac=0.46,
    rodMaterial="brass")), bazaar_canopy=freeze_data(Obj(label="Woven bazaar stall drapes & cloth hangings",
    color="#913E2F", roughness=0.92, opacity=1.0, transparent=False, areal=0.30, fullness=1.75, folds=6, layout="pair",
    openShare=0.30, rodMaterial="weathered")),
    arcade_veil=freeze_data(Obj(label="Translucent courtyard arcade silk/linen hangings", color="#D8CDB8",
    roughness=0.88, opacity=0.76, transparent=True, areal=0.15, fullness=1.8, folds=7, layout="pair", openShare=0.32,
    rodMaterial="brass")), tapestry_portiere=freeze_data(Obj(label="Heavy medieval wool doorway portiere",
    color="#4E584A", roughness=0.96, opacity=1.0, transparent=False, areal=0.56, fullness=1.85, folds=6,
    layout="single", openShare=0.46, rodMaterial="castIron")),
    noren_split=freeze_data(Obj(label="Japanese split-panel indigo/hemp noren", color="#34465C", roughness=0.92,
    opacity=1.0, transparent=False, areal=0.22, fullness=1.18, folds=3, layout="noren", panels=3, dropFrac=0.42,
    rodMaterial="weathered")), greek_parapetasma=freeze_data(Obj(label="Classical woven doorway drape (parapetasma)",
    color="#B6894A", roughness=0.93, opacity=1.0, transparent=False, areal=0.26, fullness=1.85, folds=6,
    layout="single", openShare=0.44, rodMaterial="bronzeDark")),
    steppe_felt_flap=freeze_data(Obj(label="Nomadic woven entrance curtain", color="#9C4B33", roughness=0.95,
    opacity=1.0, transparent=False, areal=0.36, fullness=1.45, folds=5, layout="single", openShare=0.38,
    rodMaterial="weathered"))))

def createCurtain(K, parent, opts=undefined):
    """Builds one wind-coupled curtain assembly (`style` key of `CURTAIN_STYLES`) with its rod/pelmet
    and returns `{ group, drapes, style, update(t, wind) }`. Local origin sits at the bottom-centre
    of the opening; heading sits at `y = height`.
    """
    if opts is undefined:
        opts = Obj()
    styleKey = default(opts.style, "sheer_linen")
    spec = at(CURTAIN_STYLES, styleKey)
    if not spec:
        raise RangeError(f"createCurtain: unknown style \"{text(styleKey)}\" (expected {join(keys(CURTAIN_STYLES), ", ")})")

    width = default(opts.width, 1.1)
    height = default(opts.height, 1.8)
    seed = default(opts.seed, 1)
    windExposure = default(opts.windExposure, 0.65)
    openShare = default(spec.openShare if nil(opts.openShare) else opts.openShare, 0.35)
    name = uid("Curtain", opts.name)
    g = seat(K.anchor(parent, name), opts)

    clothColor = spec.color if nil(opts.color) else opts.color
    mat = K.mat(clothColor, spec.roughness, 0, Obj(name=f"{text(name)}.cloth", unique=True,
        transparent=spec.transparent, opacity=spec.opacity if nil(opts.opacity) else opts.opacity))
    if spec.transparent:
        mat.depthWrite = True

    rodMat = groundMaterial(K, "weathered") if spec.rodMaterial == "weathered" else K.m.brass if nil(at(K.m,
        spec.rodMaterial)) else at(K.m, spec.rodMaterial)

    dropFrac = default(spec.dropFrac if nil(opts.dropFrac) else opts.dropFrac, 0.96)
    drop = height * dropFrac
    rodY = drop + 0.02 if spec.layout == "cafe" else height - 0.03

    # Curtain rod & end finials (watertight closed solids).
    K.rod(g, rodMat, [-width / 2 - 0.04, rodY, 0], [width / 2 + 0.04, rodY, 0], 0.011, 10).name = f"{text(name)}.rod"
    for sx in [-1, 1]:
        K.egg(g, rodMat, sx * (width / 2 + 0.055), rodY, 0, 0.02, 0.02, 0.02,
            10).name = f"{text(name)}.finial.{"r" if sx > 0 else "l"}"
    if spec.pelmet:
        K.boxOn(g, K.m.walnut, 0, rodY - 0.045, 0.035, width + 0.14, 0.095, 0.09).name = f"{text(name)}.pelmet"

    drapes = []
    def makeHalf(x0, s, w, dLen, idx, gatherW):
        holder = K.anchor(g, f"{text(name)}.panel.{text(idx)}", x0, rodY - 0.012, 0.01)
        drape = createDrape(K, holder, mat, Obj(w=w, drop=dLen, s=s, folds=spec.folds if nil(opts.folds)
            else opts.folds, fullness=spec.fullness if nil(opts.fullness) else opts.fullness,
            areal=spec.areal if nil(opts.areal) else opts.areal, thickness=0.0025 if spec.transparent else 0.004,
            back=default(opts.back, 0.04), seed=seed * 17 + idx * 5))
        drape.mesh.name = f"{text(name)}.drape.{text(idx)}"
        drape.mesh.userData.nxNoCollide = True
        drape.shape(gatherW)
        drapes.append(drape)
        if spec.tieback:
            ty = rodY - dLen * 0.62
            tx = x0 + s * (gatherW * 0.45)
            K.ring(g, rodMat, tx, ty, 0.04, gatherW * 0.32, 0.008, 16, 6).name = f"{text(name)}.tieback.{text(idx)}"

    if spec.layout == "pair" or spec.layout == "cafe":
        halfW = width * 0.50
        gatherW = halfW * clamp(1 - openShare, 0.24, 0.96)
        makeHalf(-width / 2, 1, halfW, drop, 0, gatherW)
        makeHalf(width / 2, -1, halfW, drop, 1, gatherW)
    elif spec.layout == "noren":
        count = default(spec.panels if nil(opts.panels) else opts.panels, 3)
        gap = 0.022
        pw = div(width - gap * (count - 1), count)
        for i in irange(count):
            x0 = -width / 2 + i * (pw + gap)
            makeHalf(x0, 1, pw, drop, i, pw * 0.96)
    else:
        # Single full-height panel drawn neatly to one side.
        side = -1 if opts.side == "right" else 1
        x0 = -width / 2 if side > 0 else width / 2
        gatherW = width * clamp(1 - openShare, 0.28, 0.92)
        makeHalf(x0, side, width, drop, 0, gatherW)

    inwardOnly = bool(opts.inwardOnly)
    wSample = createWindSample()

    def update(t=undefined, wind=undefined, *_):
        if not wind or not get(wind, "isWindField"):
            for i in range(len(drapes)):
                drapes[i].air(t, None)
            return
        nx = 0
        nz = 1
        if inwardOnly:
            g.updateWorldMatrix(True, False)
            e = g.matrixWorld.elements
            len_ = got if truthy(got := math.hypot(e[8], e[10])) else 1
            nx = e[8] / len_
            nz = e[10] / len_
        def airAt(x, y, z, ts, out, *_):
            wind.sample(x, max_(0.3, y), z, ts, wSample)
            # Add subtle convective fluttering component so partially sheltered indoor drapes stay visibly alive.
            puff = 0.28 * sin(ts * 1.9 + seed + x * 1.3) + 0.16 * cos(ts * 3.1 + z * 2.1)
            ax = wSample.x * windExposure + puff * 0.25 * windExposure
            az = wSample.z * windExposure + puff * 0.45 * windExposure
            if inwardOnly:
                # Glazed window drapes billow inward into the recessed interior room and never poke out through glass/mullions.
                outward = ax * nx + az * nz
                if outward > 0:
                    ax -= outward * 1.45 * nx
                    az -= outward * 1.45 * nz
            out[0] = ax
            out[1] = 0
            out[2] = az
            return out
        for i in range(len(drapes)):
            drapes[i].air(t, airAt)

    return expose(g, Obj(update=update, setWind=update), Obj(), Obj(style=styleKey, width=width, height=height,
        drop=drop, drapes=len(drapes), windExposure=windExposure))

# ── 2. See-Through Recessed Window Interior Bay ──────────────────────────────
INTERIOR_THEMES = freeze_data(Obj(parlor=Obj(wall="#C9B694", floor="#5A4331", ceil="#B8A689", lampColor="#F3B462",
    accent="#6B342D"), shop=Obj(wall="#B49A76", floor="#4B3A2C", ceil="#8D7A62", lampColor="#F2B86A", accent="#3F565E"),
    counting_house=Obj(wall="#B9AE9A", floor="#564636", ceil="#73624D", lampColor="#EDA955", accent="#4A5861"),
    alcove=Obj(wall="#D6CCBA", floor="#9E8F78", ceil="#C4B8A4", lampColor="#EBA44E", accent="#2D6B75"),
    scriptorium=Obj(wall="#ADA28E", floor="#6F685E", ceil="#968B79", lampColor="#E59F4E", accent="#6D4C38"),
    stall=Obj(wall="#9A836B", floor="#64503D", ceil="#7E6B58", lampColor="#F0AE58", accent="#8E3D2E"),
    sanctuary=Obj(wall="#B4A791", floor="#8E8371", ceil="#9D917D", lampColor="#E09D4F", accent="#8B6842"),
    tatami=Obj(wall="#C6BBA2", floor="#A69D7C", ceil="#8A7355", lampColor="#F2BA6A", accent="#5A4A39")))

def createWindowInteriorBay(K, parent, opts=undefined):
    """Builds a recessed see-through window bay with real interior room depth behind semi-transparent
    glass panes, period interior silhouettes (bookshelf, desk, table/lamp, alcove arch, shelves),
    warm interior glow appropriate to the setting's time of day, and period-matched wind-coupled
    `createCurtain` drapery. Local origin sits at bottom-centre of the window opening on the wall's
    outer face (`z = 0`), with the interior extending toward `-Z` (`-depth` to `0`).
    """
    if opts is undefined:
        opts = Obj()
    width, height, depth, interior, curtainStyle, curtainColor, curtainOpen, windExposure, lit, mullions, frameMaterial, sillMaterial, glassTint, glassOpacity, arched, seed = fields(opts,
        width=1.05, height=1.65, depth=1.15, interior="parlor", curtainStyle="sheer_linen", curtainColor=undefined,
        curtainOpen=undefined, windExposure=0.42, lit=0.75, mullions=[2, 3], frameMaterial="walnut",
        sillMaterial="limestone", glassTint="#A4BAC7", glassOpacity=0.17, arched=False, seed=1)

    theme = INTERIOR_THEMES.parlor if nil(at(INTERIOR_THEMES, interior)) else at(INTERIOR_THEMES, interior)
    name = uid("WinInterior", opts.name)
    g = seat(K.anchor(parent, name), opts)
    hw = width / 2
    frameMat = (archMaterial(K, frameMaterial) if nil(at(K.m, frameMaterial)) else at(K.m,
        frameMaterial)) if isinstance(frameMaterial, str) else frameMaterial
    sillMat = archMaterial(K, sillMaterial) if isinstance(sillMaterial, str) else sillMaterial

    # ── Interior recessed room box (-Z behind the glass) ──
    roomW = width + 0.46
    roomH = height + 0.34
    wallT = 0.05
    warmEmit = T.Color(theme.lampColor) if lit > 0.05 else T.Color("#000000")
    wallMat = K.mat(theme.wall, 0.92, 0, Obj(name=f"{text(name)}.intWall", unique=True, emissive=warmEmit,
        emissiveIntensity=0.24 * lit))
    backMat = K.mat(theme.wall, 0.90, 0, Obj(name=f"{text(name)}.intBack", unique=True, emissive=warmEmit,
        emissiveIntensity=0.34 * lit))
    floorMat = K.mat(theme.floor, 0.88, 0, Obj(name=f"{text(name)}.intFloor", unique=True, emissive=warmEmit,
        emissiveIntensity=0.14 * lit))
    ceilMat = K.mat(theme.ceil, 0.92, 0, Obj(name=f"{text(name)}.intCeil", unique=True, emissive=warmEmit,
        emissiveIntensity=0.18 * lit))
    propMat = K.mat(K.blend(theme.floor, "#1C1816", 0.45), 0.82, 0.04, Obj(name=f"{text(name)}.intProp", unique=True))
    accentMat = K.mat(theme.accent, 0.85, 0.02, Obj(name=f"{text(name)}.intAccent", unique=True, emissive=warmEmit,
        emissiveIntensity=0.10 * lit))

    zFront = -0.10
    zBack = -depth
    boxD = depth - 0.10
    zMid = (zFront + zBack) / 2

    # Back wall, side walls, floor, ceiling (closed manifold slabs; zero collisions outside wall).
    def addBox(mat, x, y, z, w, h, d, label=undefined):
        m = K.boxOn(g, mat, x, y, z, w, h, d)
        m.name = f"{text(name)}.{text(label)}"
        m.userData.nxNoCollide = True
        m.castShadow = False
        return m
    addBox(backMat, 0, -0.14, zBack - wallT / 2, roomW, roomH + 0.08, wallT, "backWall")
    addBox(wallMat, -roomW / 2 - wallT / 2, -0.14, zMid, wallT, roomH + 0.08, boxD, "leftWall")
    addBox(wallMat, roomW / 2 + wallT / 2, -0.14, zMid, wallT, roomH + 0.08, boxD, "rightWall")
    addBox(floorMat, 0, -0.14 - wallT, zMid, roomW, wallT, boxD, "floor")
    addBox(ceilMat, 0, roomH - 0.12, zMid, roomW, wallT, boxD, "ceil")

    # ── Period-authentic interior furniture & warm lamp silhouette ──
    lampGlowMat = K.mat(theme.lampColor, 0.35, 0, Obj(name=f"{text(name)}.lampShade", unique=True,
        emissive=theme.lampColor, emissiveIntensity=1.55 * lit))

    if interior == "parlor" or interior == "counting_house":
        # Interior dado rail + wooden table + warm shaded interior lamp + framed picture / bookcase silhouette.
        addBox(propMat, 0, -0.12, zBack + 0.24, width * 0.72, 0.44, 0.34, "table")
        addBox(propMat, -hw * 0.45, -0.12, zBack + 0.09, width * 0.42, height * 0.78, 0.16, "bookcase")
        addBox(accentMat, hw * 0.32, height * 0.44, zBack + 0.03, width * 0.34, height * 0.34, 0.03, "frame")
        # Warm glowing table lamp silhouette right in the middle-depth view.
        lampX = hw * 0.14 * (1 if truthy(rem(seed, 2)) else -1)
        lampZ = zBack + 0.28
        stem = K.cylOn(g, K.m.brass, lampX, 0.32, lampZ, 0.032, 0.26, 10)
        stem.name = f"{text(name)}.lampStem"
        stem.userData.nxNoCollide = True
        shade = K.cylOn(g, lampGlowMat, lampX, 0.54, lampZ, 0.135, 0.18, 16, 0.082)
        shade.name = f"{text(name)}.lampShade"
        shade.userData.nxNoCollide = True
    elif interior == "shop" or interior == "stall":
        # Tiered shop display shelves stocked with jar/book/vessel silhouettes + hanging warm pendant.
        for s in range(3):
            sy = 0.16 + s * (height * 0.26)
            addBox(propMat, 0, sy, zBack + 0.14, width * 0.86, 0.032, 0.24, f"shelf.{s}")
            for k in range(4):
                kx = -width * 0.32 + k * (width * 0.21)
                kh = 0.11 + 0.08 * hash01(seed + s, k)
                item = K.cylOn(g, accentMat if k % 2 else K.m.copper, kx, sy + 0.032, zBack + 0.15, 0.044, kh, 10)
                item.name = f"{text(name)}.ware.{s}.{k}"
                item.userData.nxNoCollide = True
        orb = K.egg(g, lampGlowMat, 0, height * 0.72, zMid, 0.09, 0.11, 0.09, 12)
        orb.name = f"{text(name)}.pendantGlow"
        orb.userData.nxNoCollide = True
    elif interior == "alcove" or interior == "scriptorium" or interior == "sanctuary":
        # Low divan / lectern / pedestal silhouette + suspended brass/oil glow.
        addBox(accentMat, 0, -0.12, zBack + 0.28, width * 0.78, 0.34, 0.42, "lowBench")
        glow = K.egg(g, lampGlowMat, 0, height * 0.64, zMid, 0.075, 0.10, 0.075, 12)
        glow.name = f"{text(name)}.interiorLantern"
        glow.userData.nxNoCollide = True
    elif interior == "tatami":
        # Hanging tokonoma scroll + warm paper andon lantern silhouette.
        addBox(accentMat, 0, height * 0.26, zBack + 0.03, width * 0.44, height * 0.56, 0.02, "scroll")
        andon = K.boxOn(g, lampGlowMat, hw * 0.34, -0.06, zBack + 0.34, 0.18, 0.36, 0.18)
        andon.name = f"{text(name)}.andon"
        andon.userData.nxNoCollide = True

    # ── Period-appropriate wind-coupled curtain recessed behind the glass (-0.18 m) ──
    curtain = None
    if curtainStyle:
        curtain = createCurtain(K, g, Obj(name=f"{text(name)}.curtain", style=curtainStyle, color=curtainColor,
            width=width - 0.11, height=height - 0.08, openShare=curtainOpen, windExposure=windExposure,
            inwardOnly=glassOpacity >= 0.05, z=-0.18, y=0.03, seed=seed + 13))

    # ── Recessed exterior stone sill, timber/iron sash frame & mullions ──
    frameT = 0.048
    frameD = 0.09
    frameParts = [softBlock(-hw, -hw + frameT, 0, height, -frameD, 0.01, 0.006), softBlock(hw - frameT, hw, 0, height,
        -frameD, 0.01, 0.006), softBlock(-hw + frameT + 0.002, hw - frameT - 0.002, height - frameT, height, -frameD,
        0.01, 0.006), softBlock(-hw + frameT + 0.002, hw - frameT - 0.002, 0, frameT, -frameD, 0.01, 0.006)]
    cols, rows = take(mullions, 2)
    for c in irange(1, cols):
        mx = -hw + div(width * c, cols)
        frameParts.append(block(mx - 0.012, mx + 0.012, frameT + 0.002, height - frameT - 0.002, -0.055, -0.025))
    for r in irange(1, rows):
        my = div(height * r, rows)
        barH = 0.026 if r == math.floor(rows / 2) else 0.014
        frameParts.append(block(-hw + frameT + 0.002, hw - frameT - 0.002, my - barH, my + barH, -0.058, -0.022))
    frameMesh = emit(K, g, frameMat, concat(*frameParts), Obj(name=f"{text(name)}.frame", crease=0.5))
    frameMesh.userData.nxNoCollide = True

    # Stone sill ledge & lintel/arch trim on the facade face.
    trimParts = [softBlock(-hw - 0.08, hw + 0.08, -0.075, 0.002, -0.05, 0.075, 0.01), softBlock(-hw - 0.09, hw + 0.09,
        height - 0.002, height + 0.11, -0.05, 0.055, 0.012)]
    if arched:
        trimParts.append(softBlock(-hw - 0.05, hw + 0.05, height + 0.105, height + 0.17, -0.04, 0.065, 0.012))
    trimMesh = emit(K, g, sillMat, concat(*trimParts), Obj(name=f"{text(name)}.stoneTrim", crease=0.45))
    trimMesh.userData.nxNoCollide = True

    # Semi-transparent glazing pane allowing clear view into the curtain & recessed interior.
    glassMat = K.mat(glassTint, 0.14, 0.08, Obj(name=f"{text(name)}.glass", unique=True, transparent=True,
        opacity=glassOpacity, depthWrite=False))
    glassMesh = K.boxOn(g, glassMat, 0, frameT, -0.042, width - frameT * 2, height - frameT * 2, 0.006)
    glassMesh.name = f"{text(name)}.glass"
    glassMesh.renderOrder = 3
    assign(glassMesh.userData, Obj(nxNoShadow=True, nxShadowSet=True, nxNoCollide=True, nxNoOcclude=True,
        nxNoBake=True))

    def setLit(level, *_):
        u = clamp(level, 0, 2)
        wallMat.emissiveIntensity = 0.24 * u
        backMat.emissiveIntensity = 0.34 * u
        floorMat.emissiveIntensity = 0.14 * u
        ceilMat.emissiveIntensity = 0.18 * u
        accentMat.emissiveIntensity = 0.10 * u
        lampGlowMat.emissiveIntensity = 1.55 * u
    def update(t=undefined, wind=undefined, *_):
        if curtain:
            curtain.userData.api.update(t, wind)

    return expose(g, Obj(update=update, setLit=setLit), Obj(curtain=curtain), Obj(width=width, height=height,
        depth=depth, interior=interior, curtainStyle=curtainStyle))

# ── 3. Sculptural Outdoor Botanical & Vernacular Helpers ─────────────────────
def createAlpineConifer(K, parent, opts=undefined):
    """Wind-bent alpine conifer (spruce/larch) with tiered sculptural evergreen boughs, optional snow
    dusting on upper branches, and shared `wind_field` sway.
    """
    if opts is undefined:
        opts = Obj()
    height, radius, snow, lean, seed = fields(opts, height=4.2, radius=1.05, snow=0.7, lean=[0.22, 0.08], seed=1)
    name = uid("AlpineConifer", opts.name)
    g = seat(K.anchor(parent, name), opts)
    barkMat = K.mat(K.blend("#5B4A3A", K.palette.ash, 0.18), 0.94, 0, Obj(name=f"{text(name)}.bark"))
    needleDark = K.mat(K.blend("#2F4437", K.palette.ash, 0.14), 0.88, 0, Obj(name=f"{text(name)}.needleDark"))
    needleMid = K.mat(K.blend("#3E5846", K.palette.ash, 0.14), 0.86, 0, Obj(name=f"{text(name)}.needleMid"))
    snowMat = groundMaterial(K, "snow")

    # Gently wind-bent trunk rising from flared root collar.
    trunkSteps = 7
    def fn(_, i):
        u = i / trunkSteps
        r = lerp(0.14, 0.025, power(u, 0.82)) * (1.35 if i == 0 else 1)
        bend = u * u
        return ringAt(u * height * 0.88, 10, r, lean[0] * bend, lean[1] * bend)
    trunkRings = [fn(undefined, i) for i in range(trunkSteps + 1)]
    emit(K, g, barkMat, loft(trunkRings), Obj(name=f"{text(name)}.trunk", crease=0.72))

    tiers = 6
    pivots = []
    gustOut = evalWindGust([0, 0, 0], 0)
    dirScratch = [0, 0, 0]
    anchorPos = [0, 0, 0]

    for i in range(tiers):
        u = div(i, tiers - 1)
        ty = height * (0.24 + 0.68 * u)
        bend = div(ty, height * 0.88) ** 2
        tx = lean[0] * bend
        tz = lean[1] * bend
        tierR = radius * (1 - 0.74 * power(u, 0.95))
        tierH = height * (0.18 - 0.06 * u)
        pivot = K.dynamic(g, f"{text(name)}.tier.{i}", tx, ty, tz)

        lobes = 5 + (2 if i < 3 else 0)
        for k in range(lobes):
            a = div(k, lobes) * TAU + i * 0.72 + hash01(seed + i, k) * 0.28
            # Wind-flagged conifers grow fuller downwind (+X).
            flag = 1 + 0.24 * cos(a - math.atan2(lean[1], at(lean, 0) or 0.01))
            reach = tierR * (0.48 + 0.22 * hash01(seed + 13, i * 10 + k)) * flag
            mat = needleDark if k % 2 else needleMid
            bough = K.egg(pivot, mat, cos(a) * reach * 0.65, -tierH * 0.14, sin(a) * reach * 0.65, reach * 0.62,
                tierH * 0.42, reach * 0.50, 9)
            bough.rotation.set(0.18 * sin(a), -a, -0.18 * cos(a))
            bough.name = f"{text(name)}.bough.{i}.{k}"
            bough.userData.nxNoCollide = True
            if snow > 0.15 and (k + i) % 2 == 0:
                cap = K.egg(pivot, snowMat, cos(a) * reach * 0.64, tierH * 0.14, sin(a) * reach * 0.64, reach * 0.46,
                    0.055 * snow, reach * 0.36, 8)
                cap.name = f"{text(name)}.snow.{i}.{k}"
                cap.userData.nxNoCollide = True
        core = K.egg(pivot, needleDark, 0, tierH * 0.08, 0, tierR * 0.56, tierH * 0.56, tierR * 0.56, 10)
        core.name = f"{text(name)}.core.{i}"
        core.userData.nxNoCollide = True
        pivots.append(Obj(node=pivot, home=[tx, ty, tz], seed=seed * 19 + i))

    # Soft sculptural conifer spire crown aligned cleanly to the upper tier pivot.
    topPivot = default(get(at(pivots, len(pivots) - 1), "node"), g)
    spire = K.egg(topPivot, needleMid, 0, height * 0.075, 0, radius * 0.17, height * 0.085, radius * 0.17, 10)
    spire.name = f"{text(name)}.spire"
    spire.userData.nxNoCollide = True
    if snow > 0.2:
        tipCap = K.egg(topPivot, snowMat, 0, height * 0.135, 0, radius * 0.11, 0.048, radius * 0.11, 8)
        tipCap.name = f"{text(name)}.spireSnow"
        tipCap.userData.nxNoCollide = True

    def setWind(t, wind=undefined, *_):
        put(anchorPos, 0, g.position.x)
        put(anchorPos, 1, g.position.y)
        put(anchorPos, 2, g.position.z)
        field = wind if get(wind, "isWindField") else None
        dir = field.heading(t, dirScratch) if field else [0.85, 0, 0.52]
        ampScale = clamp(field.speed / 5, 0.15, 2.2) if field else wind if is_finite(wind) else 1
        for i in range(len(pivots)):
            pv = pivots[i]
            evalWindGust(anchorPos, t, Obj(localPos=pv.home, maxHeight=height, windDir=dir, trunkAmp=0.075 * ampScale,
                branchAmp=0.032 * ampScale, leafAmp=0.014 * ampScale, seed=pv.seed, field=field), gustOut)
            pv.node.position.set(gustOut.localPosition[0], gustOut.localPosition[1], gustOut.localPosition[2])
            tilt = (gustOut.branchDeflection + gustOut.leafFlutter) * 0.65
            pv.node.rotation.set(tilt * dir[2], 0, -tilt * dir[0])

    setWind(0, 0.6)

    tagFurniture(g, Obj(id=name, kind="botanical_tree", solids=[solidSpan("trunk", -0.22, 0.22, 0, height * 0.7, -0.22,
        0.22)], grounded=True, corridorExempt=True))
    return expose(g, Obj(setWind=setWind, setTime=setWind), Obj(), Obj(kind="alpine_conifer", height=height,
        radius=radius))

def createAccentTree(K, parent, opts=undefined):
    """Sculpted Mediterranean courtyard bitter-orange tree or Japanese autumn maple (`variant: 'citrus' | 'maple'`)
    with gnarled organic trunk, layered sculptural foliage, optional bright citrus fruit orbs, and
    `wind_field` sway.
    """
    if opts is undefined:
        opts = Obj()
    variant, height, spread, planter, seed = fields(opts, variant="citrus", height=2.85, spread=1.05, planter=True,
        seed=1)
    name = uid("MapleTree" if variant == "maple" else "CitrusTree", opts.name)
    g = seat(K.anchor(parent, name), opts)
    isMaple = variant == "maple"

    barkMat = K.mat("#5E5348" if isMaple else "#6F614E", 0.94, 0, Obj(name=f"{text(name)}.bark"))
    folDeep = K.mat("#7D3526" if isMaple else "#3C593A", 0.85, 0, Obj(name=f"{text(name)}.folDeep"))
    folMid = K.mat("#A5492D" if isMaple else "#4E6F45", 0.84, 0, Obj(name=f"{text(name)}.folMid"))
    folLit = K.mat("#C46838" if isMaple else "#648554", 0.82, 0, Obj(name=f"{text(name)}.folLit"))
    fruitMat = groundMaterial(K, "orange")

    baseY = 0
    if planter:
        emit(K, g, archMaterial(K, "limestone" if isMaple else "statuary"), concat(softBlock(-0.48, 0.48, 0, 0.24,
            -0.48, 0.48, 0.015)), Obj(name=f"{text(name)}.curb"))
        K.boxOn(g, groundMaterial(K, "loam"), 0, 0.20, 0, 0.82, 0.05, 0.82).name = f"{text(name)}.soil"
        baseY = 0.22

    # Sculpted crooked trunk splitting into 3 primary branches.
    trunkH = height * (0.56 if isMaple else 0.48)
    leanX = 0.28 if isMaple else 0.06
    leanZ = 0.14 if isMaple else -0.04
    def fn(_, i):
        u = i / 5
        r = lerp(0.095, 0.048, u) * (1.35 if i == 0 else 1)
        return ringAt(baseY + u * trunkH, 10, r, leanX * u * u, leanZ * u * u)
    trunkRings = [fn(undefined, i) for i in range(6)]
    emit(K, g, barkMat, loft(trunkRings), Obj(name=f"{text(name)}.trunk"))

    branches = [[leanX + 0.68, baseY + trunkH + 0.38, leanZ + 0.34], [leanX - 0.56, baseY + trunkH + 0.52,
        leanZ - 0.16], [leanX + 0.18, baseY + trunkH + 0.72, leanZ - 0.36], [leanX + 0.52, baseY + trunkH + 0.88,
        leanZ + 0.08], [leanX - 0.22, baseY + trunkH + 1.02, leanZ + 0.24]] if isMaple else [[0.42,
        baseY + trunkH + 0.48, 0.22], [-0.38, baseY + trunkH + 0.52, 0.18], [0.02, baseY + trunkH + 0.62, -0.36], [0.0,
        baseY + trunkH + 0.86, 0.04]]

    clusters = []
    gustOut = evalWindGust([0, 0, 0], 0)
    dirScratch = [0, 0, 0]
    anchorPos = [0, 0, 0]

    for i in range(len(branches)):
        bx, by, bz = take(branches[i], 3)
        emit(K, g, barkMat, bar([leanX, baseY + trunkH * 0.88, leanZ], [bx, by - 0.08, bz], 0.042, 8, 0.022),
            Obj(name=f"{text(name)}.limb.{i}"))
        node = K.dynamic(g, f"{text(name)}.crown.{i}", bx, by, bz)
        rx = spread * (0.46 if isMaple else 0.46) * (0.84 + 0.26 * hash01(seed, i + 1))
        ry = spread * (0.16 if isMaple else 0.38)
        rz = spread * (0.40 if isMaple else 0.44)
        c1 = K.egg(node, folDeep if i % 3 == 0 else folMid if i % 3 == 1 else folLit, 0, 0, 0, rx, ry, rz, 12)
        c1.name = f"{text(name)}.lobe.{i}.a"
        c1.userData.nxNoCollide = True
        c2 = K.egg(node, folLit, rx * 0.38, ry * 0.42, -rz * 0.20, rx * 0.66, ry * 0.64, rz * 0.64, 10)
        c2.name = f"{text(name)}.lobe.{i}.b"
        c2.userData.nxNoCollide = True

        # Bright burnt-orange citrus fruits gleaming cleanly on the outer rim of the canopy.
        if not isMaple:
            for f in range(6):
                a = div(f, 6) * TAU + i * 0.95
                fruit = K.egg(node, fruitMat, cos(a) * rx * 0.95, -ry * 0.05 + 0.18 * (f % 3 - 1), sin(a) * rz * 0.95,
                    0.052, 0.048, 0.052, 8)
                fruit.name = f"{text(name)}.orange.{i}.{f}"
                fruit.userData.nxNoCollide = True
        clusters.append(Obj(node=node, home=[bx, by, bz], seed=seed * 23 + i))

    def setWind(t, wind=undefined, *_):
        put(anchorPos, 0, g.position.x)
        put(anchorPos, 1, g.position.y)
        put(anchorPos, 2, g.position.z)
        field = wind if get(wind, "isWindField") else None
        dir = field.heading(t, dirScratch) if field else [0.85, 0, 0.52]
        amp = clamp(field.speed / 4.2, 0.15, 2.2) if field else wind if is_finite(wind) else 1
        for i in range(len(clusters)):
            cl = clusters[i]
            evalWindGust(anchorPos, t, Obj(localPos=cl.home, maxHeight=height, windDir=dir, trunkAmp=0.068 * amp,
                branchAmp=0.036 * amp, leafAmp=0.018 * amp, seed=cl.seed, field=field), gustOut)
            cl.node.position.set(gustOut.localPosition[0], gustOut.localPosition[1], gustOut.localPosition[2])
            tilt = (gustOut.branchDeflection + gustOut.leafFlutter) * 0.72
            cl.node.rotation.set(tilt * dir[2], 0, -tilt * dir[0])

    setWind(0, 0.7)

    tagFurniture(g, Obj(id=name, kind="botanical_tree", solids=[solidSpan("base", -0.48 if planter else -0.18,
        0.48 if planter else 0.18, 0, baseY + trunkH, -0.48 if planter else -0.18, 0.48 if planter else 0.18)],
        grounded=True, corridorExempt=True))
    return expose(g, Obj(setWind=setWind, setTime=setWind), Obj(), Obj(kind=variant, height=height, spread=spread))

def createStoneBench(K, parent, opts=undefined):
    """Carved stone garden bench (for Greek Stoa, Ottoman Court, Medieval Cloister) with moulded seat
    slab and scrolled stone leg supports, grounded at y = 0.
    """
    if opts is undefined:
        opts = Obj()
    width, depth, height, material = fields(opts, width=1.65, depth=0.48, height=0.45, material="statuary")
    name = uid("StoneBench", opts.name)
    g = seat(K.anchor(parent, name), opts)
    mat = archMaterial(K, material)
    hw = width / 2
    hd = depth / 2
    soup = concat(
# Moulded top slab
softBlock(-hw, hw, height - 0.08, height, -hd, hd, 0.014), 
# Recessed under-lip
softBlock(-hw + 0.06, hw - 0.06, height - 0.12, height - 0.082, -hd + 0.05, hd - 0.05, 0.008), 
# Two sculpted stone leg piers
softBlock(-hw + 0.14, -hw + 0.30, 0, height - 0.122, -hd + 0.05, hd - 0.05, 0.014), softBlock(hw - 0.30, hw - 0.14, 0,
    height - 0.122, -hd + 0.05, hd - 0.05, 0.014), 
# Plinth shoes
softBlock(-hw + 0.11, -hw + 0.33, 0, 0.06, -hd + 0.02, hd - 0.02, 0.01), softBlock(hw - 0.33, hw - 0.11, 0, 0.06,
    -hd + 0.02, hd - 0.02, 0.01))
    emit(K, g, mat, soup, Obj(name=f"{text(name)}.stone", crease=0.45))
    tagFurniture(g, Obj(id=name, kind="bench", solids=[solidSpan("bench", -hw, hw, 0, height, -hd, hd)], grounded=True,
        corridorExempt=True))
    seatLeft = K.anchor(g, f"{text(name)}.seatLeft", -width * 0.25, height, 0.04)
    seatRight = K.anchor(g, f"{text(name)}.seatRight", width * 0.25, height, 0.04)
    return expose(g, Obj(), Obj(seatLeft=seatLeft, seatRight=seatRight), Obj(width=width, depth=depth, height=height,
        seatY=height))

def createStoneLantern(K, parent, opts=undefined):
    """Carved granite Japanese stone lantern (*tōrō*) with warm flickering oil flame inside its pierced
    firebox (`tagEmitter` coupled to `applyDraught`).
    """
    if opts is undefined:
        opts = Obj()
    height, lit = fields(opts, height=1.52, lit=1.0)
    name = uid("StoneLantern", opts.name)
    g = seat(K.anchor(parent, name), opts)
    stone = groundMaterial(K, "granite")
    s = height / 1.52

    # Base pedestal, octagonal shaft, middle platform (chudai), pierced firebox posts, sweeping roof (kasa), jewel finial (hoju).
    emit(K, g, stone, turned([[0.26 * s, 0], [0.27 * s, 0.06 * s], [0.20 * s, 0.14 * s], [0.105 * s, 0.20 * s],
        [0.095 * s, 0.72 * s], [0.18 * s, 0.80 * s], [0.24 * s, 0.88 * s], [0.22 * s, 0.93 * s]], 8),
        Obj(name=f"{text(name)}.pedestal", crease=0.45))

    # Four slim corner piers of the firebox (hibukuro) leaving open glowing windows.
    posts = []
    for i in range(4):
        a = div(i, 4) * TAU + math.pi / 4
        px = cos(a) * 0.14 * s
        pz = sin(a) * 0.14 * s
        posts.append(softBlock(px - 0.028 * s, px + 0.028 * s, 0.92 * s, 1.16 * s, pz - 0.028 * s, pz + 0.028 * s,
            0.005))
    emit(K, g, stone, concat(*posts), Obj(name=f"{text(name)}.firebox", crease=0.45))

    # Broad sweeping hexagonal/octagonal roof (kasa) & lotus finial (hoju).
    emit(K, g, stone, turned([[0.34 * s, 1.16 * s], [0.35 * s, 1.20 * s], [0.26 * s, 1.29 * s], [0.14 * s, 1.36 * s],
        [0.06 * s, 1.40 * s], [0.08 * s, 1.44 * s], [0.05 * s, 1.49 * s], [0.008 * s, 1.52 * s]], 8),
        Obj(name=f"{text(name)}.roof", crease=0.45))

    flameMat = K.mat("#F2B158", 0.35, 0, Obj(name=f"{text(name)}.flameMat", unique=True, emissive="#EE9E42",
        emissiveIntensity=2.1 * lit))
    flameMesh = K.egg(g, flameMat, 0, 1.03 * s, 0, 0.032 * s, 0.052 * s, 0.032 * s, 10)
    flameMesh.name = f"{text(name)}.flame"
    flameMesh.userData.nxNoShadow = True
    flameMesh.userData.nxNoCollide = True

    lightAnchor = K.anchor(g, f"{text(name)}.light", 0, 1.04 * s, 0)
    def drive(f, level=undefined, *_):
        flameMesh.visible = level > 0.02
        flameMat.emissiveIntensity = 2.0 * f.gain * level
        flameMesh.rotation.set(f.leanX * 0.7, 0, f.leanZ * 0.7)
        flameMesh.scale.set(f.width, f.height, f.width)
    emitter = tagEmitter(g, Obj(id=name, source="olive_oil_lamp", anchor=lightAnchor, lumens=110, kelvin=1950,
        look=Obj(color="#E8A556", intensity=1.8, distance=4.5, decay=2), drive=drive))
    emitter.state.level = lit

    tagFurniture(g, Obj(id=name, kind="lantern", solids=[solidSpan("lantern", -0.30 * s, 0.30 * s, 0, height, -0.30 * s,
        0.30 * s)], grounded=True, corridorExempt=True))
    def setLit(u, *_):
        emitter.state.level = clamp(u, 0, 2)
    return expose(g, Obj(setLit=setLit), Obj(light=lightAnchor), Obj(height=height, emitter=emitter))

def createCargoBarrel(K, parent, opts=undefined):
    """Coopered oak cargo barrel with forged iron hoops, grounded cleanly at y = 0."""
    if opts is undefined:
        opts = Obj()
    height, radius, laid = fields(opts, height=0.84, radius=0.28, laid=False)
    name = uid("Barrel", opts.name)
    g = seat(K.anchor(parent, name), opts)
    wood = K.m.oak
    iron = K.m.castIron
    belly = radius * 1.14
    profile = [[radius * 0.88, 0], [radius * 0.90, 0.05], [belly * 0.98, height * 0.28], [belly, height * 0.50],
        [belly * 0.98, height * 0.72], [radius * 0.90, height - 0.05], [radius * 0.88, height]]
    body = turned(profile, 20)
    def fn(u):
        r = lerp(radius * 0.90, belly, sin(math.pi * u)) + 0.008
        y0 = u * height - 0.018
        return turned([[r - 0.01, y0], [r, y0], [r, y0 + 0.036], [r - 0.01, y0 + 0.036]], 20)
    hoops = [fn(v) for v in [0.09, 0.26, 0.74, 0.91]]
    def place(soup=undefined, *_):
        return move(soup, 0, belly, 0) if laid else soup
    def orient(soup):
        if not laid:
            return soup
        out = []
        for i in range(0, len(soup), 3):
            out.extend([soup[i + 1] - height / 2, soup[i + 2] + belly, -soup[i]])
        return out
    emit(K, g, wood, orient(body), Obj(name=f"{text(name)}.staves", crease=0.75))
    emit(K, g, iron, orient(concat(*hoops)), Obj(name=f"{text(name)}.hoops", crease=0.45))
    if laid:
        tagFurniture(g, Obj(id=name, kind="barrel", solids=[solidSpan("barrel", -height / 2, height / 2, 0, belly * 2,
            -belly, belly)], grounded=True, corridorExempt=True))
    else:
        tagFurniture(g, Obj(id=name, kind="barrel", solids=[solidSpan("barrel", -belly, belly, 0, height, -belly,
            belly)], grounded=True, corridorExempt=True))
    return expose(g, Obj(), Obj(), Obj(height=height, radius=belly, laid=laid))

def createCargoCrate(K, parent, opts=undefined):
    """Strapped timber shipping crate with battened frame & recessed planks, grounded at y = 0."""
    if opts is undefined:
        opts = Obj()
    width, height, depth, material = fields(opts, width=0.82, height=0.68, depth=0.64, material="pine")
    name = uid("Crate", opts.name)
    g = seat(K.anchor(parent, name), opts)
    mat = groundMaterial(K, "weathered") if nil(at(K.m, material)) else at(K.m, material)
    hw = width / 2
    hd = depth / 2
    b = 0.055
    parts = [softBlock(-hw + 0.025, hw - 0.025, 0.02, height - 0.02, -hd + 0.025, hd - 0.025, 0.006), 
# Corner vertical battens
softBlock(-hw, -hw + b, 0, height, -hd, -hd + b, 0.005), softBlock(hw - b, hw, 0, height, -hd, -hd + b,
    0.005), softBlock(-hw, -hw + b, 0, height, hd - b, hd, 0.005), softBlock(hw - b, hw, 0, height, hd - b, hd, 0.005), 
# Horizontal rail battens front & back
softBlock(-hw + b + 0.002, hw - b - 0.002, 0, b, hd - 0.032, hd, 0.004), softBlock(-hw + b + 0.002, hw - b - 0.002,
    height - b, height, hd - 0.032, hd, 0.004), softBlock(-hw + b + 0.002, hw - b - 0.002, 0, b, -hd, -hd + 0.032,
    0.004), softBlock(-hw + b + 0.002, hw - b - 0.002, height - b, height, -hd, -hd + 0.032, 0.004)]
    emit(K, g, mat, concat(*parts), Obj(name=f"{text(name)}.wood", crease=0.45))
    tagFurniture(g, Obj(id=name, kind="crate", solids=[solidSpan("crate", -hw, hw, 0, height, -hd, hd)], grounded=True,
        corridorExempt=True))
    return expose(g, Obj(), Obj(), Obj(width=width, height=height, depth=depth))

# ── 4. Shared Outdoor Setting Environment & Coordinator ──────────────────────
def lerp(a=undefined, b=undefined, t=undefined):
    return a + (b - a) * t

def addStagingAnchor(K, parent, table, key, opts):
    """Stamps a named character staging anchor onto `parent` at exact walkable ground `(x, y, z)`
    facing `yaw`, recording its role (`walkway`, `seat`, `viewpoint`, `hero`, `entry`).
    """
    x, y, z, yaw, role, seatY = fields(opts, x=undefined, y=undefined, z=undefined, yaw=0, role="walkway", seatY=None)
    node = K.anchor(parent, f"{text(parent.name)}.stage.{text(key)}", x, y, z)
    node.rotation.y = yaw
    node.userData.staging = freeze_data(Obj(key=key, role=role, x=x, y=y, z=z, yaw=yaw, seatY=seatY))
    table[key] = node
    return node

def buildOutdoorHarness(K, setting, opts=undefined):
    """Builds the shared live environment wrapper for any outdoor era setting:
      - Shared `createWeather` + `wind` field
      - `createPhysicalLighting({ softShadows: true, constrained: true, ... })` + named hue scheme
      - Layered `createSkyBackdrop({ layers: true })`
      - Optional `createSurfaceWeather` (wetness, puddles, snow, dust, sand ripples)
      - Coherent `update(t)` & `evaluateLighting(t)` methods ready for `createDirector`
    """
    spec, heightAt, staging, drivers, emitters, lampReflections, surfaceWeatherOpts, windowShafts, extraVariants, bounds = fields(opts,
        spec=undefined, heightAt=undefined, staging=undefined, drivers=Obj(), emitters=[], lampReflections=[],
        surfaceWeatherOpts=None, windowShafts=None, extraVariants=[], bounds=None)
    root = setting
    windTrees, drapes, hangingLights, draughtEmitters, waterElements, fireElements, weatherElements, customUpdaters = fields(drivers,
        windTrees=[], drapes=[], hangingLights=[], draughtEmitters=[], waterElements=[], fireElements=[],
        weatherElements=[], customUpdaters=[])

    # Gather all variants present under this setting for era & integrity verification.
    variantSet = Set(extraVariants)
    def fn(o, *_):
        v = get(get(o.userData, "info"), "variant") or get(get(get(get(o.userData, "nx"), "physics"), "variant"), "id")
        if isinstance(v, str):
            variantSet.add(v)
        if isinstance(get(get(get(o.userData, "info"), "setting"), "variants"), list):
            for sv in o.userData.info.setting.variants:
                variantSet.add(sv)
    root.traverse(fn)

    # Collect any tagged emitters automatically if not explicitly listed.
    allEmitters = [*emitters]
    def fn_2(o, *_):
        if isinstance(get(o.userData, "emitters"), list):
            for e in o.userData.emitters:
                if not includes(allEmitters, e):
                    allEmitters.append(e)
    root.traverse(fn_2)

    # Pre-build hanging light pendulum plans once per wind field (WeakMap cache).
    hangPlans = Map()
    def getHangPlans(wind):
        plans = hangPlans.get(wind)
        if not plans:
            sampleScratch = createWindSample()
            def fn(opts):
                fixture, windScale, gust = fields(opts, fixture=undefined, windScale=0.65, gust=0.025)
                anchor = default(get(fixture.userData.anchors, "swing"), fixture)
                pos = T.Vector3()
                anchor.getWorldPosition(pos)
                def windFn(t=undefined, out=undefined, *_):
                    wind.sample(pos.x, max_(1.0, pos.y), pos.z, t, sampleScratch)
                    out[0] = sampleScratch.x * windScale
                    out[1] = 0
                    out[2] = sampleScratch.z * windScale
                    return out
                plan = fixture.userData.api.planSwing(Obj(wind=windFn))
                return Obj(fixture=fixture, plan=plan, windFn=windFn)
            plans = [fn(v) for v in hangingLights]
            hangPlans.set(wind, plans)
        return plans

    # Optional shared surface weather (puddles, wetness, sand ripples, snow, dust).
    surfaceWeather = None
    if surfaceWeatherOpts:
        surfaceWeather = createSurfaceWeather(surfaceWeatherOpts)
        surfaceWeather.apply(root)

    # Default steady wind field so `setting.userData.api.update(t)` works even standalone.
    defaultWeather = createWeather(Obj(timeline=merge(Obj(preset=spec.weatherPreset), default(spec.weatherFields,
        Obj())) if nil(spec.weatherTimeline) else spec.weatherTimeline, site=spec.site, start=default(spec.weatherStart,
        None), seed=default(spec.seed, 7), duration=120))
    defaultState = createWeatherState()
    defaultWind = defaultWeather.wind

    def update(t=undefined, overrides=undefined, *_):
        if overrides is undefined:
            overrides = Obj()
        weather = default(overrides.weather, defaultWeather)
        state = default(overrides.state, defaultState)
        if not overrides.state:
            weather.at(t, state)
        wind = default(weather.wind if nil(overrides.wind) else overrides.wind, defaultWind)
        tones = default(overrides.tones, undefined)

        for i in range(len(windTrees)):
            tr = at(windTrees, i)
            if get(get(get(tr, "userData"), "api"), "setWind"):
                tr.userData.api.setWind(t, wind)
        for i in range(len(drapes)):
            dr = at(drapes, i)
            if get(get(get(dr, "userData"), "api"), "update"):
                dr.userData.api.update(t, wind)
            elif callable(get(dr, "update")):
                dr.update(t, wind)
        if len(hangingLights):
            plans = getHangPlans(wind)
            for i in range(len(plans)):
                src = plans[i]
                fixture, plan, windFn = src.fixture, src.plan, src.windFn
                fixture.userData.api.poseSwing(plan, t)
                fixture.userData.api.setTime(t, windFn)
        for i in range(len(draughtEmitters)):
            de = draughtEmitters[i]
            if get(de.emitter, "anchor"):
                applyDraught(de.emitter, wind, t, de.opts)
        for i in range(len(waterElements)):
            w = waterElements[i]
            if get(get(get(w.fountain, "userData"), "api"), "setTime"):
                w.fountain.userData.api.setTime(t)
            if get(get(get(w.element, "userData"), "api"), "update"):
                w.element.userData.api.update(t, merge(Obj(tones=tones), default(w.opts, Obj())))
        for i in range(len(fireElements)):
            f = fireElements[i]
            if get(get(get(f.element, "userData"), "api"), "update"):
                f.element.userData.api.update(t, Obj(wind=wind, tones=tones, level=default(f.level, 1),
                    density=default(f.density, 1)))
        for i in range(len(weatherElements)):
            we = weatherElements[i]
            we.update(t, Obj(weather=weather, wind=wind, state=state, tones=tones))
        for i in range(len(customUpdaters)):
            customUpdaters[i](t, Obj(weather=weather, wind=wind, state=state, tones=tones))
        if surfaceWeather:
            sw = default(overrides.surface, Obj())
            surfaceWeather.set(Obj(wetness=state.wetness if nil(sw.wetness) else sw.wetness,
                puddles=state.puddles if nil(sw.puddles) else sw.puddles, snow=clamp(state.snowDepth / 0.025, 0,
                1) if nil(sw.snow) else sw.snow, dust=default(spec.surfaceDust, 0) if nil(sw.dust) else sw.dust,
                tones=tones))
        return root

    def createEnvironment(opts=undefined, *_):
        """Builds a complete, director-ready outdoor lighting, sky, weather & update environment for this setting."""
        weatherTimeline, site, weatherStart, ev, hueScheme, hueStrength, view, skyParent = fields(opts,
            weatherTimeline=None, site=None, weatherStart=None, ev=None, hueScheme=None, hueStrength=None, view=None,
            skyParent=None)
        activeSite = merge(spec.site, default(site, Obj()))
        activeWeather = createWeather(Obj(timeline=merge(Obj(preset=spec.weatherPreset), default(spec.weatherFields,
            Obj())) if nil(got := spec.weatherTimeline if nil(weatherTimeline) else weatherTimeline) else got,
            site=activeSite, start=default(spec.weatherStart if nil(weatherStart) else weatherStart, None),
            seed=default(spec.seed, 7), duration=120))
        activeView = spec.defaultCamera if nil(view) else view
        sky = createSkyBackdrop(K, default(skyParent, root), Obj(name=f"{text(root.name)}.sky",
            horizon=default(spec.skyHorizon, -0.24), fov=default(spec.skyFov, 52), layers=True))

        day0 = evalDaylight(activeWeather.daylight(0))
        keyLux = max_(1.5, day0.totalLux) if nil(spec.keyLux) else spec.keyLux
        lighting = createPhysicalLighting(Obj(emitters=allEmitters if len(allEmitters) else None,
            daylight=activeWeather.daylight(0), exposure=createExposure(Obj(keyLux=keyLux,
            biasStops=default(spec.ev if nil(ev) else ev, 0))), groundAlbedo=default(spec.groundAlbedo, 0.22),
            white=default(spec.white, 5400), adaptation=default(spec.adaptation, 0.78), constrained=True,
            strength=default(spec.hueStrength if nil(hueStrength) else hueStrength, "moderate"),
            focus=default(spec.focus, [0, 1.0, 0]), softShadows=True, maxPoints=4, maxSpots=2))

        state = createWeatherState()
        banks = []
        tones = None
        activeScheme = default(spec.hueScheme if nil(hueScheme) else hueScheme, None)
        activeStrength = default(spec.hueStrength if nil(hueStrength) else hueStrength, "moderate")

        def resolvedLampPositions():
            root.updateMatrixWorld(True)
            out = []
            for i in range(len(lampReflections)):
                lr = lampReflections[i]
                e = lr.anchor.matrixWorld.elements
                c = constrainLightColor(chromaticityToLinear(Obj(kelvin=default(lr.kelvin, 2150))),
                    Obj(strength=activeStrength))
                out.append(Obj(pos=[e[12], e[13], e[14]], color=c, power=div(default(lr.lumens,
                    420) / 12.57 * lighting.exposure.scale, max_(1e-6, linearLuminance(c)))))
            return out

        cachedLamps = None

        def step(t, surfaceOverrides=undefined, *_):
            nonlocal cachedLamps, tones
            if surfaceOverrides is undefined:
                surfaceOverrides = Obj()
            activeWeather.at(t, state)
            evalDaylight(activeWeather.daylight(t), lighting.sky)
            if not cachedLamps:
                cachedLamps = resolvedLampPositions()
            tones = weatherTones(lighting.sky, Obj(exposure=lighting.exposure, tone=lighting.tone, lamps=cachedLamps,
                flash=0.8 * state.flash), tones)
            update(t, Obj(weather=activeWeather, wind=activeWeather.wind, state=state, tones=tones,
                surface=surfaceOverrides))
            lighting.update(t)
            return state

        def evaluateLighting(t, *_):
            activeWeather.at(t, state)
            evalDaylight(activeWeather.daylight(t), lighting.sky)
            sky.userData.api.setDaylight(lighting.sky, Obj(exposure=lighting.exposure, tone=lighting.tone,
                hold=default(spec.skyHold, 0.72), clouds=clamp(0.18 + 0.55 * state.cloud, 0,
                1) if nil(spec.clouds) else spec.clouds, drift=activeWeather.cloudDrift(t),
                starGain=default(spec.starGain, 1.0)))
            hasFog = state.fogBanks > 0.02
            atmosphere = createAtmosphereState(Obj(visibility=min_(state.visibility, 22000),
                scaleHeight=1.8 if hasFog else 0, distanceScale=default(spec.fogDistanceScale,
                2.8) if hasFog else default(spec.hazeDistanceScale, 14), start=-1, daylight=lighting.sky,
                exposure=lighting.exposure, tone=lighting.tone, viewAzimuth=activeView.azimuth,
                viewElevation=activeView.elevation, backgroundDistance=26 if hasFog else 0, banks=evalFogBanks(t,
                Obj(wind=activeWeather.wind, area=Obj(minX=-5, maxX=5, minZ=-4, maxZ=4) if nil(spec.fogArea)
                else spec.fogArea, count=4, density=0.56 * state.fogBanks, height=0.68, length=2.6,
                seed=default(spec.seed, 7)), banks) if hasFog else None))
            shaftExtras = windowShafts(lighting, t, state) if windowShafts else Obj()
            litState = lighting.evaluate(t, merge(Obj(shadowSpan=default(spec.shadowSpan, 9.2), atmosphere=atmosphere),
                shaftExtras))
            if activeScheme:
                scheme = buildLightScheme(activeScheme, Obj(strength=activeStrength))
                mixWeight = 0.30 if activeStrength == "vivid" else 0.18 if activeStrength == "moderate" else 0.10
                def harmonize(col, target):
                    lum0 = max_(1e-6, linearLuminance(col))
                    mixed = [col[0] * (1 - mixWeight) + target[0] * mixWeight, col[1] * (1 - mixWeight) + target[1]
                        * mixWeight, col[2] * (1 - mixWeight) + target[2] * mixWeight]
                    lum1 = max_(1e-6, linearLuminance(mixed))
                    return [v * div(lum0, lum1) for v in mixed]
                if get(litState.dirs, 0):
                    litState.dirs[0] = merge(litState.dirs[0], color=harmonize(litState.dirs[0].color, scheme.key))
                if get(litState.dirs, 1):
                    litState.dirs[1] = merge(litState.dirs[1], color=harmonize(litState.dirs[1].color, scheme.fill))
            return litState

        step(0)
        def tones_2(*_):
            return tones
        return with_getters(Obj(weather=activeWeather, lighting=lighting, sky=sky, state=state, view=activeView,
            update=step, evaluateLighting=evaluateLighting, tones=undefined), tones=tones_2)

    # Compute bounding box cleanly once.
    root.updateMatrixWorld(True)
    box = T.Box3()
    partBox = T.Box3()
    inv = T.Matrix4().copy(root.matrixWorld).invert()
    loc = T.Matrix4()
    def fn_3(o, *_):
        if not get(o, "isMesh") or o.userData.nxAtmospheric or o.userData.nxOpen == "screen":
            return
        if not o.geometry.boundingBox:
            o.geometry.computeBoundingBox()
        if o.geometry.boundingBox:
            partBox.copy(o.geometry.boundingBox).applyMatrix4(loc.multiplyMatrices(inv, o.matrixWorld))
            box.union(partBox)
    root.traverse(fn_3)
    computedBounds = [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z] if nil(bounds) else bounds

    # Ensure initial resting pose is evaluated cleanly at t = 0.
    update(0)

    return expose(root, Obj(update=update, heightAt=heightAt, createEnvironment=createEnvironment), Obj(staging=staging,
        emitters=allEmitters), Obj(settingKey=spec.key, label=spec.label, setting=freeze_data(Obj(eraStart=spec.era[0],
        eraEnd=spec.era[1], year=spec.year, culture=freeze_data([*spec.culture]), style=spec.style, region=spec.region,
        space="outdoor", variants=freeze_data(sort([*variantSet])))), weatherPreset=spec.weatherPreset,
        site=freeze_data(merge(spec.site)), hueScheme=spec.hueScheme, hueStrength=spec.hueStrength,
        defaultCamera=freeze_data(merge(spec.defaultCamera)), stagingNames=freeze_data(keys(staging)),
        surfaceWeather=surfaceWeather, bounds=computedBounds))

