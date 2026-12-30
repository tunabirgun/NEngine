# SPDX-License-Identifier: MIT
# Translated from src/library/indoor/common.js. Do not edit.
"""NEngine Reusable Indoor Era Settings — Shared Builder, Contract & Period Accents

Supplies the common plain-data contract, frame-pure animation/wind/weather hookup,
lighting preset helper, slot filling, staging anchors, and watertight period accents
shared by all ten indoor era settings.

Contract attached to every setting shell:
  userData.info.dressing         { placed: [{ id, family, variant }], slots: [...] }
  userData.info.lightingPresets  { <name>: <createPhysicalLighting-compatible spec> }
  userData.info.views            [{ id, target, halfHeight, azimuth, elevation }]
  userData.info.acoustics        { space: 'indoor', volume, surfaces, openings, typicalSources }
  userData.info.staging          { seats: [...], standing: [...], walkPath }
  userData.api.setLighting(name)
  userData.api.fillSlot(id, object)
  userData.api.setTime(t, opts)
  userData.api.setWind(windField)
  userData.api.setWeather(weather)
  userData.api.createLighting(name, opts)
"""
import math
from ...js import (JsTypeError, Map, Obj, RangeError, Set, assign, at as js_at, call, default, div, entries, fields,
    fixed, freeze_data, from_entries, get, irange, iround, is_finite, join, keys, length, merge, nil, number, omit, put,
    remove_key, take, text, truthy, undefined)
from ...core import three as T
from ...core.lighting import (createPhysicalLighting, createWindowLight, evalDaylight, createDaylightState,
    createExposure, roomSurfaceArea, tagEmitter, collectEmitters, buildLightScheme, applyLightScheme)
from ...core.weather import createWeather
from ...kinematics.wind_field import createWindField, createWindSample, applyDraught
from ...validation.spatial_tags import tagFurniture, tagProp, tagSurface
from ..common import uid, seat, expose, solidSpan
from ..anchors import tagAnchors
from ..placement import placePropSafely
from ..openings import fitOpening
from ..drapery import createDrape
from ..glass_light import createGlassLight, floorOf
from ..hanging_lights.index import hangFixture, createCandleHolder
from ..vessels.index import placeVesselSafely
from ..water_elements import createOpenWater
from ..fire_elements import createFire
from ..weather_elements import createDustDrift
from ..organics import createSunbeamDustMotes

from ..arch.variants import ARCH_KIT_VARIANTS
from ..seating.index import SEATING_VARIANTS
from ..doors import DOOR_VARIANTS
from ..windows import WINDOW_VARIANTS
from ..wall_controls import WALL_CONTROL_VARIANTS
from ..vessels.index import VESSEL_VARIANTS
from ..hanging_lights.index import HANGING_LIGHT_VARIANTS, CANDLE_HOLDER_VARIANTS
from ..screens import SCREEN_VARIANTS
from ..devices import DEVICE_VARIANTS
from ..written_media import WRITTEN_VARIANTS
from ..writing_instruments import WRITING_VARIANTS
from ..furniture import FURNITURE_VARIANTS
from ..props import PROP_VARIANTS
from ..venue import VENUE_VARIANTS
from ..hospitality import HOSPITALITY_VARIANTS

PI = math.pi
DEG = PI / 180

# Combined read-only lookup across every variant table in NEngine.
ALL_VARIANT_ROWS = freeze_data(merge(ARCH_KIT_VARIANTS, SEATING_VARIANTS, DOOR_VARIANTS, WINDOW_VARIANTS,
    WALL_CONTROL_VARIANTS, VESSEL_VARIANTS, HANGING_LIGHT_VARIANTS, CANDLE_HOLDER_VARIANTS, SCREEN_VARIANTS,
    DEVICE_VARIANTS, WRITTEN_VARIANTS, WRITING_VARIANTS, FURNITURE_VARIANTS, PROP_VARIANTS, VENUE_VARIANTS,
    HOSPITALITY_VARIANTS))

def resolveVariantRow(key, family=undefined):
    """Resolves a variant row from a bare key or `family.key` id."""
    if family is undefined:
        family = None
    if not key or not isinstance(key, str):
        return None
    if js_at(ALL_VARIANT_ROWS, key):
        return ALL_VARIANT_ROWS[key]
    if family and js_at(ALL_VARIANT_ROWS, f"{text(family)}.{text(key)}"):
        return ALL_VARIANT_ROWS[f"{text(family)}.{text(key)}"]
    for prefix in ["vessel", "chandelier", "lamp", "door", "window", "device", "screen", "book", "chair", "sofa",
            "table", "storage", "stand", "decor"]:
        if js_at(ALL_VARIANT_ROWS, f"{text(prefix)}.{text(key)}"):
            return ALL_VARIANT_ROWS[f"{text(prefix)}.{text(key)}"]
    return None

def auditSettingEra(setting, opts=undefined):
    """Checks every variant-bearing object inside a composed indoor setting against `year`.
    Items listed in `allow` (by variant id or object name) are permitted explicitly.
    """
    year, allow = fields(opts, year=None, allow=None)
    info = get(get(setting, "userData"), "info")
    targetYear = get(get(info, "setting"), "year") if nil(year) else year
    if not is_finite(targetYear):
        raise RangeError("auditSettingEra: setting has no numeric setting.year")
    permitted = Set([*(get(info, "allow") or []), *(allow or [])])
    violations = []
    checked = []

    def verify(id, rawVariant, familyHint):
        if not rawVariant or permitted.has(id) or permitted.has(rawVariant):
            return
        row = resolveVariantRow(rawVariant, familyHint)
        if not row:
            return
        if permitted.has(row.id):
            return
        checked.append(Obj(id=id, variant=row.id, eraStart=row.eraStart, eraEnd=row.eraEnd))
        ok = targetYear >= row.eraStart and (row.eraEnd is None or targetYear <= row.eraEnd)
        if not ok:
            violations.append(Obj(code="ERA_MISMATCH", id=id, variant=row.id, year=targetYear, years=[row.eraStart,
                row.eraEnd],
                message=f"{text(id)}: {text(row.label or row.id)} ({text(row.eraStart)} to {text(default(row.eraEnd, "now"))}) cannot stand in {text(targetYear)}",
                suggestedFix=Obj(action="replaceVariant", id=id, year=targetYear)))

    seen = Set()
    def fn(o, *_):
        v1 = get(get(o.userData, "info"), "variant")
        v2 = get(get(get(get(o.userData, "nx"), "physics"), "variant"), "id")
        family = default(get(get(get(get(o.userData, "nx"), "physics"), "variant"), "family"), None)
        key = v2 or v1
        if not key:
            return
        sig = f"{text(o.name)}|{text(key)}"
        if seen.has(sig):
            return
        seen.add(sig)
        verify(o.name, key, family)
    setting.traverse(fn)

    for item in get(get(info, "dressing"), "placed") or []:
        if not truthy(item.variant):
            continue
        sig = f"placed|{text(item.id)}|{text(item.variant)}"
        if seen.has(sig):
            continue
        seen.add(sig)
        verify(item.id, item.variant, item.family)

    return Obj(ok=len(violations) == 0, violations=violations, checked=len(checked), year=targetYear)

def computeAcoustics(shellInfo, opts=undefined):
    """Computes plain SI acoustics data for a composed indoor shell."""
    floorMaterial, wallMaterial, ceilingMaterial, extraSurfaces, typicalSources = fields(opts,
        floorMaterial="limestone", wallMaterial="plaster", ceilingMaterial="plaster", extraSurfaces=[],
        typicalSources=[])
    width, depth, height = shellInfo.width, shellInfo.depth, shellInfo.height
    floorArea = number(fixed(width * depth, 2))
    wallArea = number(fixed(2 * (width + depth) * height, 2))
    openings = ((undefined if nil(shellInfo.backOpenings) else length(shellInfo.backOpenings)) or 0) + ((undefined
        if nil(shellInfo.leftOpenings) else length(shellInfo.leftOpenings)) or 0) + ((undefined
        if nil(shellInfo.rightOpenings) else length(shellInfo.rightOpenings)) or 0) + ((undefined
        if nil(shellInfo.frontOpenings) else length(shellInfo.frontOpenings)) or 0)
    surfaces = [Obj(material=floorMaterial, area=floorArea), Obj(material=wallMaterial, area=wallArea),
        Obj(material=ceilingMaterial, area=floorArea), *[Obj(material=s.material, area=number(fixed(s.area,
        2))) for s in extraSurfaces]]
    return freeze_data(Obj(space="indoor", volume=number(fixed(width * depth * height, 2)),
        surfaces=freeze_data([freeze_data(s) for s in surfaces]), openings=openings,
        typicalSources=freeze_data([*typicalSources])))

def roomCatchSurfaces(shell, opts=undefined):
    """Helper to derive room light-catching planes (floor + back + left wall) for `createGlassLight`."""
    floorAlbedo, wallAlbedo = fields(opts, floorAlbedo=0.28, wallAlbedo=0.24)
    src = shell.userData.info
    width, depth, height = src.width, src.depth, src.height
    return [floorOf(shell, Obj(albedo=floorAlbedo)), 
# Inner face of back wall (z = -depth/2, facing +Z)
Obj(origin=[-width / 2, 0, -depth / 2], u=[1, 0, 0], v=[0, 1, 0], width=width, height=height, albedo=wallAlbedo), 
# Inner face of left wall (x = -width/2, facing +X)
Obj(origin=[-width / 2, 0, depth / 2], u=[0, 0, -1], v=[0, 1, 0], width=depth, height=height, albedo=wallAlbedo)]

def createSettingBuilder(K, shell, opts=undefined):
    """Builds the dressing, dynamic elements, lighting presets, staging anchors, and API
    contract on top of a `composeShell` shell.
    """
    windOpts, weatherOpts = fields(opts, wind=None, weather=None)
    info = shell.userData.info
    anchors = shell.userData.anchors
    placed = []
    slots = []
    slotMap = Map()
    seatAnchors = Obj()
    standAnchors = Obj()
    seatMeta = []
    standMeta = []
    fittedOpenings = Obj()
    fixtures = Obj()
    elements = Obj()
    drapes = []
    hangingEntries = []
    candleEntries = []
    glassLights = []
    fireEntries = []
    waterEntries = []
    dustEntries = []
    motesEntries = []
    extraUpdaters = []
    screenEntries = []

    # Shared wind field and weather director (zero-GC sample scratch reused on every call)
    weather = (weatherOpts if weatherOpts.evaluate
        else createWeather(weatherOpts)) if weatherOpts else createWeather(Obj(timeline=[Obj(at=0,
        wind=default(get(windOpts, "speed"), 1.4), toward=default(get(windOpts, "toward"), 52),
        gustiness=default(get(windOpts, "gustiness"), 0.65), roughness=default(get(windOpts, "roughness"), "suburb"))],
        duration=180, seed=default(get(windOpts, "seed"), 7)))
    wind = windOpts if get(windOpts, "isWindField") else createWindField(windOpts) if windOpts else weather.wind

    _windSample = createWindSample()
    _airVec = [0, 0, 0]
    _skyState = createDaylightState()
    _tones = Obj(zenith=[0.35, 0.38, 0.44], horizon=[0.42, 0.43, 0.46], sun=[0.85, 0.78, 0.68], sunDir=[0.4, 0.7, 0.5],
        lamps=[])
    _tmpPos = T.Vector3()

    # Indoor air transfer: attenuates outdoor wind field smoothly into interior draught.
    indoorDraughtScale = default(get(windOpts, "indoorScale"), 0.35)

    def airAt(x, y, z, t, out, *_):
        wind.sample(x, max(0.5, y), z, t, _windSample)
        out[0] = _windSample.x * indoorDraughtScale
        out[1] = 0
        out[2] = _windSample.z * indoorDraughtScale
        return out

    def localWindAt(obj):
        obj.getWorldPosition(_tmpPos)
        px = _tmpPos.x
        py = max(0.5, _tmpPos.y)
        pz = _tmpPos.z
        def fn(t, out, *_):
            wind.sample(px, py, pz, t, _windSample)
            out[0] = _windSample.x * indoorDraughtScale
            out[1] = 0
            out[2] = _windSample.z * indoorDraughtScale
            return out
        return fn

    def variantOf(obj, override=undefined):
        if override is undefined:
            override = None
        if override:
            return override
        return default(get(get(get(obj, "userData"), "info"), "variant") if nil(got := get(get(get(get(get(obj,
            "userData"), "nx"), "physics"), "variant"), "id")) else got, None)

    def recordPlaced(id, family, obj, variantOverride=undefined, *_):
        if variantOverride is undefined:
            variantOverride = None
        placed.append(freeze_data(Obj(id=id, family=family, variant=variantOf(obj, variantOverride))))
        put(anchors.parts, id, obj)
        return obj

    def fit(id, openingId, make=undefined, opts=undefined, family=undefined, *_):
        if opts is undefined:
            opts = Obj()
        if family is undefined:
            family = "opening"
        obj = fitOpening(K, shell, openingId, make, opts)
        fittedOpenings[id] = obj
        recordPlaced(id, family, obj)
        return obj

    def seatOn(id, family, obj, host, placeOpts=undefined, *_):
        if placeOpts is undefined:
            placeOpts = Obj()
        isVessel = bool(get(get(get(obj, "userData"), "info"), "inner"))
        if isVessel and obj.userData.info.rest == "none":
            placeVesselSafely(obj, host, placeOpts)
        else:
            placePropSafely(obj, host, placeOpts)
        return recordPlaced(id, family, obj)

    def addSlot(spec, *_):
        id, family, surface, at, yaw, clearance, note = fields(spec, id=undefined, family=undefined, surface=None,
            at=None, yaw=0, clearance=0.25, note="")
        if not id or not family:
            raise RangeError("addSlot: id and family are required")
        if slotMap.has(id):
            raise RangeError(f"addSlot: duplicate slot \"{text(id)}\"")
        entry = merge(Obj(id=id, family=family), Obj(surface=surface) if surface else Obj(),
            Obj(at=freeze_data([*at])) if truthy(at) else Obj(), yaw=yaw, clearance=clearance, note=note, filled=False,
            occupant=None)
        slotMap.set(id, entry)
        slots.append(entry)
        return entry

    def addSeat(id, placeOrObj, label=undefined, *_):
        if label is undefined:
            label = id
        place = default(get(get(get(get(placeOrObj, "userData"), "anchors"), "places"), 0), placeOrObj)
        seatAnchors[id] = place
        place.updateWorldMatrix(True, False)
        p = T.Vector3()
        place.getWorldPosition(p)
        seatMeta.append(freeze_data(Obj(id=id, label=label, at=freeze_data([number(fixed(p.x, 3)), number(fixed(p.y,
            3)), number(fixed(p.z, 3))]))))
        return place

    def addSeatsFrom(prefix, piece, labelPrefix=undefined, *_):
        if labelPrefix is undefined:
            labelPrefix = prefix
        list_ = get(get(get(piece, "userData"), "anchors"), "places") or []
        if not len(list_):
            return [addSeat(prefix, piece, labelPrefix)]
        return [addSeat(prefix if len(list_) == 1 else f"{text(prefix)}_{text(idx + 1)}", pl,
            labelPrefix if len(list_) == 1 else f"{text(labelPrefix)} {text(idx + 1)}") for idx, pl in enumerate(list_)]

    def addStand(id, at, yaw=undefined, label=undefined, *_):
        if yaw is undefined:
            yaw = 0
        if label is undefined:
            label = id
        node = K.anchor(shell, f"{text(shell.name)}.stand.{text(id)}", at[0], at[1], at[2])
        node.rotation.y = yaw
        standAnchors[id] = node
        standMeta.append(freeze_data(Obj(id=id, label=label, at=freeze_data([number(fixed(v, 3)) for v in at]),
            yaw=number(fixed(yaw, 3)))))
        return node

    def addHangingLight(id, variant, opts=undefined, *_):
        if opts is undefined:
            opts = Obj()
        swingDisturbance = opts.swingDisturbance
        if swingDisturbance is undefined:
            swingDisturbance = None
        windScale = opts.windScale
        if windScale is undefined:
            windScale = 0.85
        hangOpts = omit(opts, "swingDisturbance", "windScale")
        obj = hangFixture(K, shell, merge(Obj(variant=variant, name=f"{text(shell.name)}.{text(id)}"), hangOpts))
        fixtures[id] = obj
        recordPlaced(id, "chandelier", obj)
        sampleAir = localWindAt(obj)
        def buildPlan(*_):
            def wind(t, out, *_):
                sampleAir(t, out)
                out[0] *= windScale
                out[2] *= windScale
                return out
            return obj.userData.api.planSwing(merge(Obj(duration=60, wind=wind),
                Obj(disturbances=swingDisturbance) if swingDisturbance else Obj()))
        entry = Obj(id=id, obj=obj, buildPlan=buildPlan, plan=buildPlan(), windScale=windScale, sampleAir=sampleAir)
        hangingEntries.append(entry)
        obj.userData.api.poseSwing(entry.plan, 0)
        obj.userData.api.setTime(0, 0, 0)
        return obj

    def addCandleHolder(id, variant, opts=undefined, *_):
        if opts is undefined:
            opts = Obj()
        obj = createCandleHolder(K, shell, merge(Obj(variant=variant, name=f"{text(shell.name)}.{text(id)}"), opts))
        fixtures[id] = obj
        recordPlaced(id, "lamp", obj)
        candleEntries.append(Obj(id=id, obj=obj, sampleAir=localWindAt(obj)))
        obj.userData.api.setTime(0, 0, 0)
        return obj

    def addDrapePanel(id, parent, material, opts=undefined, *_):
        if opts is undefined:
            opts = Obj()
        drape = createDrape(K, parent, material, opts)
        elements[id] = drape
        drapes.append(Obj(id=id, drape=drape, gather=opts.w * 0.42 if nil(opts.gather) else opts.gather))
        if opts.gather is not undefined:
            drape.shape(opts.gather)
        return drape

    def addGlassLight(id, win, opts=undefined, *_):
        if opts is undefined:
            opts = Obj()
        gl = createGlassLight(K, shell, win, Obj(surfaces=roomCatchSurfaces(shell) if nil(opts.surfaces)
            else opts.surfaces, throwLength=default(opts.throwLength, 3.4), transmission=default(opts.transmission, 1),
            glow=default(opts.glow, 1.05), name=f"{text(shell.name)}.{text(id)}"))
        elements[id] = gl
        glassLights.append(Obj(id=id, gl=gl, win=win))
        return gl

    def addFire(id, opts=undefined, *_):
        if opts is undefined:
            opts = Obj()
        fire = createFire(K, shell, merge(Obj(name=f"{text(shell.name)}.{text(id)}"), opts))
        elements[id] = fire
        fixtures[id] = fire
        fireEntries.append(Obj(id=id, fire=fire, baseLevel=default(opts.level, 1)))
        recordPlaced(id, "fire", fire, None)
        return fire

    def addWater(id, opts=undefined, *_):
        if opts is undefined:
            opts = Obj()
        water = createOpenWater(K, shell, merge(Obj(name=f"{text(shell.name)}.{text(id)}"), opts))
        elements[id] = water
        waterEntries.append(Obj(id=id, water=water))
        recordPlaced(id, "water", water, None)
        return water

    def addDust(id, opts=undefined, *_):
        if opts is undefined:
            opts = Obj()
        dust = createDustDrift(K, shell, merge(Obj(name=f"{text(shell.name)}.{text(id)}"), opts))
        elements[id] = dust
        dustEntries.append(Obj(id=id, dust=dust, dryness=default(opts.dryness, 1)))
        return dust

    def addSunbeamMotes(id, opts=undefined, *_):
        if opts is undefined:
            opts = Obj()
        motes = createSunbeamDustMotes(K, shell, merge(Obj(name=f"{text(shell.name)}.{text(id)}"), opts))
        # Sunbeam dust motes are atmospheric air volumes, not solid colliding furniture.
        if motes.userData.nx:
            remove_key(motes.userData.nx, "furniture")
        def fn(o, *_):
            o.userData.nxNoCollide = True
        motes.traverse(fn)
        elements[id] = motes
        motesEntries.append(Obj(id=id, motes=motes))
        return motes

    def addScreen(id, obj, opts=undefined, *_):
        mode, on, typed = fields(opts, mode="text", on=True, typed=math.inf)
        screenEntries.append(Obj(id=id, obj=obj, mode=mode, on=on, typed=typed))
        if get(obj.userData.api, "setContent"):
            obj.userData.api.setContent(mode)
        if get(obj.userData.api, "setTyped") and is_finite(typed):
            obj.userData.api.setTyped(typed)
        if get(obj.userData.api, "setPower"):
            obj.userData.api.setPower(on, 40)
        return obj

    def addUpdater(fn, *_):
        extraUpdaters.append(fn)

    def finalize(opts, *_):
        nonlocal indoorDraughtScale
        id, label, notes, lightingPresets, defaultLighting, views, acoustics, windScale, customAllow = fields(opts,
            id=undefined, label=undefined, notes="", lightingPresets=undefined, defaultLighting=undefined,
            views=undefined, acoustics=undefined, windScale=None, customAllow=[])
        if windScale is not None:
            indoorDraughtScale = windScale
        presetNames = keys(lightingPresets)
        if len(presetNames) < 2:
            raise RangeError(f"indoor setting \"{text(id)}\": at least two lightingPresets are required")
        activeName = js_at(presetNames, 0) if nil(defaultLighting) else defaultLighting
        if not js_at(lightingPresets, activeName):
            raise RangeError(f"indoor setting \"{text(id)}\": unknown defaultLighting \"{text(activeName)}\"")

        # Merge any setting-level allow entries into shell info.
        if len(customAllow):
            info.allow = [*Set([*(info.allow if truthy(info.allow) else []), *customAllow])]

        def applyPresetState(name, *_):
            nonlocal activeName
            preset = js_at(lightingPresets, name)
            if not preset:
                raise RangeError(f"{text(shell.name)}.setLighting: unknown preset \"{text(name)}\" (expected {join(presetNames, ", ")})")
            activeName = name
            info.activeLighting = name

            if preset.glow is not undefined:
                call(get(shell.userData.api, "setGlow"), preset.glow)

            # Update fixture levels according to preset.fixtureLevels or preset.artificialLevel
            art = default(preset.artificialLevel, 1)
            for h in hangingEntries:
                lvl = default(get(preset.fixtureLevels, h.id), art)
                call(get(h.obj.userData.api, "setLevel"), lvl)
            for c in candleEntries:
                lvl = default(get(preset.fixtureLevels, c.id), art)
                call(get(c.obj.userData.api, "setLevel"), lvl)
            for f in fireEntries:
                lvl = default(preset.fireLevel, art) if nil(got := get(preset.fixtureLevels, f.id)) else got
                f.level = lvl
                f.fire.userData.api.update(0, Obj(wind=wind, tones=_tones, level=lvl))
            for s in screenEntries:
                on = default(preset.screensOn, True) if nil(got_2 := get(preset.screenLevels, s.id)) else got_2
                undefined if nil(got_3 := get(s.obj.userData.api,
                    "setPower")) else s.obj.userData.api.setPower(bool(on), 40)

            # Sync daylight & stained glass projections immediately
            if preset.daylight:
                evalDaylight(preset.daylight, _skyState)
                exp = createExposure(preset.exposure) if get(preset.exposure,
                    "keyLux") else createExposure(Obj(keyLux=max(50, _skyState.sunLux * 0.4 + _skyState.skyLux),
                    biasStops=default(get(preset.exposure, "biasStops"), 0)))
                _tones.zenith[0] = _skyState.skyColor[0] * 0.45
                _tones.zenith[1] = _skyState.skyColor[1] * 0.45
                _tones.zenith[2] = _skyState.skyColor[2] * 0.45
                _tones.horizon[0] = _skyState.skyColor[0] * 0.55
                _tones.horizon[1] = _skyState.skyColor[1] * 0.55
                _tones.horizon[2] = _skyState.skyColor[2] * 0.55
                _tones.sun[0] = _skyState.sunColor[0]
                _tones.sun[1] = _skyState.sunColor[1]
                _tones.sun[2] = _skyState.sunColor[2]
                _tones.sunDir[0] = _skyState.sunDir[0]
                _tones.sunDir[1] = _skyState.sunDir[1]
                _tones.sunDir[2] = _skyState.sunDir[2]
                for g in glassLights:
                    g.gl.update(_skyState, exp)
            else:
                evalDaylight(Obj(sunElevation=-18, sunAzimuth=0), _skyState)
                exp = createExposure(Obj(keyLux=25))
                for g in glassLights:
                    g.gl.update(_skyState, exp)
            return preset

        _fireOpts = Obj(wind=None, tones=_tones, level=1)
        _waterOpts = Obj(tones=_tones)
        _dustOpts = Obj(wind=None, tones=_tones, dryness=1)
        _extraCtx = Obj(wind=None, tones=_tones, preset=None)
        _draughtOpts = Obj(shelter=0)

        # Collect flame/oil/hearth emitters once so wind draught coherently drives every indoor flame
        shell.updateMatrixWorld(True)
        flameEmitters = [e for e in collectEmitters(shell) if truthy(e.flicker) and (e.flicker["class"] == "candle"
            or e.flicker["class"] == "oil" or e.flicker["class"] == "hearth")]

        def setTime(t, opts=undefined, *_):
            nonlocal wind
            if opts is undefined:
                opts = Obj()
            if not is_finite(t):
                raise RangeError(f"{text(shell.name)}.setTime: t must be finite")
            activeWind = default(opts.wind, wind)
            prevWind = wind
            wind = activeWind

            # Feed room wind draught into every candle/oil-lamp/hearth emitter coherently
            _draughtOpts.shelter = max(0, min(0.95, 1 - indoorDraughtScale))
            for i in range(len(flameEmitters)):
                applyDraught(flameEmitters[i], activeWind, t, _draughtOpts)

            for i in range(len(drapes)):
                drapes[i].drape.air(t, airAt)
            for i in range(len(hangingEntries)):
                h = hangingEntries[i]
                h.obj.userData.api.poseSwing(h.plan, t)
                h.obj.userData.api.setTime(t, h.sampleAir)
            for i in range(len(candleEntries)):
                c = candleEntries[i]
                c.sampleAir(t, _airVec)
                c.obj.userData.api.setTime(t, _airVec[0], _airVec[2])
            _fireOpts.wind = activeWind
            for i in range(len(fireEntries)):
                f = fireEntries[i]
                _fireOpts.level = f.baseLevel if nil(f.level) else f.level
                f.fire.userData.api.update(t, _fireOpts)
            for i in range(len(waterEntries)):
                waterEntries[i].water.userData.api.update(t, _waterOpts)
            _dustOpts.wind = activeWind
            for i in range(len(dustEntries)):
                d = dustEntries[i]
                _dustOpts.dryness = d.dryness
                d.dust.userData.api.update(t, _dustOpts)
            for i in range(len(motesEntries)):
                motesEntries[i].motes.userData.api.setTime(t)
            for i in range(len(screenEntries)):
                call(get(screenEntries[i].obj.userData.api, "setTime"), t)
            _extraCtx.wind = activeWind
            _extraCtx.preset = lightingPresets[activeName]
            for i in range(len(extraUpdaters)):
                extraUpdaters[i](t, _extraCtx)
            wind = prevWind
            return shell

        def setWind(nextWind, *_):
            nonlocal wind
            wind = nextWind if get(nextWind, "isWindField") else createWindField(nextWind)
            for i in range(len(hangingEntries)):
                hangingEntries[i].plan = hangingEntries[i].buildPlan()
            info.wind = freeze_data(Obj(speed=wind.speed, toward=wind.toward, gustiness=wind.gustiness,
                indoorScale=indoorDraughtScale))
            return wind

        def setWeather(nextWeather=undefined, *_):
            nonlocal weather
            weather = nextWeather if get(nextWeather, "evaluate") else createWeather(nextWeather)
            setWind(weather.wind)
            return weather

        def fillSlot(slotId=undefined, object_=undefined, *_):
            slot = slotMap.get(slotId)
            if not slot:
                raise RangeError(f"{text(shell.name)}.fillSlot: unknown slot \"{text(slotId)}\" (expected {join([*slotMap.keys()], ", ") or "none"})")
            if slot.filled:
                raise RangeError(f"{text(shell.name)}.fillSlot: slot \"{text(slotId)}\" is already filled")
            if not object_ or not get(object_, "isObject3D"):
                raise JsTypeError(f"{text(shell.name)}.fillSlot: object must be a Three.js Object3D")
            if slot.surface:
                host = js_at(anchors.parts, slot.surface) or shell
                placeOpts = merge(Obj(yaw=slot.yaw), Obj(surfaceId=slot.surfaceId) if slot.surfaceId else Obj(),
                    Obj(u=slot.uv[0], v=slot.uv[1]) if slot.uv else Obj())
                if get(get(object_.userData, "info"), "inner") and object_.userData.info.rest == "none":
                    placeVesselSafely(object_, host, placeOpts)
                else:
                    placePropSafely(object_, host, placeOpts)
            elif truthy(slot.at):
                shell.add(object_)
                object_.position.set(slot.at[0], slot.at[1], slot.at[2])
                object_.rotation.y = default(slot.yaw, 0)
            else:
                shell.add(object_)
            slot.filled = True
            slot.occupant = object_.name if truthy(object_.name) else slotId
            placed.append(freeze_data(Obj(id=slotId, family=slot.family, variant=variantOf(object_))))
            put(anchors.parts, slotId, object_)
            return object_

        def createLighting(name=undefined, overrides=undefined, *_):
            """Instantiates `createPhysicalLighting` for the named (or active) lighting preset,
            applying hue scheme tinting, soft shadows, window shafts, and `createGlassLight` updates.
            """
            if name is undefined:
                name = activeName
            if overrides is undefined:
                overrides = Obj()
            preset = applyPresetState(name)
            shell.updateMatrixWorld(True)
            physSpec = merge(Obj(emitters=shell, daylight=default(preset.daylight, None),
                daylightFactor=(0.14 if preset.daylight else 0) if nil(preset.daylightFactor)
                else preset.daylightFactor, groundAlbedo=default(preset.groundAlbedo, 0.24),
                room=Obj(surfaceArea=roomSurfaceArea(info), reflectance=0.30) if nil(preset.room) else preset.room,
                exposure=Obj(keyLux=120, biasStops=0) if nil(preset.exposure) else preset.exposure,
                white=default(preset.white, 4600), adaptation=default(preset.adaptation, 0.78),
                constrained=default(preset.constrained, True), strength=default(preset.strength, "restrained"),
                softShadows=default(preset.softShadows, True), focus=default(preset.focus, [0, 1.2, 0]),
                maxAreas=default(preset.maxAreas, 2), maxSpots=(1 if preset.daylight
                and preset.windowShafts is not False else 2) if nil(preset.maxSpots) else preset.maxSpots,
                maxPoints=default(preset.maxPoints, 8), label=default(preset.label, name)), overrides)
            phys = createPhysicalLighting(physSpec)
            scheme = buildLightScheme(preset.hue, Obj(strength=default(preset.strength,
                "restrained"))) if preset.hue else None
            glassTone = glassLights[0].gl.tone(phys.tone) if len(glassLights) else phys.tone

            def evaluate(t, extras=undefined, *_):
                if extras is undefined:
                    extras = Obj()
                winLight = None
                if preset.daylight and preset.windowShafts is not False:
                    evalDaylight(preset.daylight, phys.sky)
                    opening = next((e for e in info.lightEntries if e.kind == "window" or e.kind == "oculus"),
                        undefined) if nil(preset.windowOpening) else preset.windowOpening
                    if opening and opening.kind == "window":
                        normal = opening.direction
                        up = [0, 1, 0]
                        right = [normal[2], 0, -normal[0]]
                        center = [opening.position[0] + normal[0] * (info.wallT + 0.35), opening.position[1],
                            opening.position[2] + normal[2] * (info.wallT + 0.35)]
                        winLight = createWindowLight(Obj(center=center, right=right, up=up, normal=normal,
                            width=opening.width, height=opening.height, reveal=info.wallT or 0.2,
                            cols=default(preset.shaftCols, 2), rows=default(preset.shaftRows, 3)), Obj(sky=phys.sky,
                            exposure=phys.exposure, tone=glassTone, target=default(preset.focus, [0, 1.0, 0]),
                            transmission=default(preset.windowTransmission, 0.75),
                            visibility=default(preset.shaftVisibility, 26), reach=default(preset.shaftReach, 2.8),
                            shaftGain=default(preset.shaftGain, 1.0)))
                    for g in glassLights:
                        g.gl.update(phys.sky, phys.exposure, phys.tone)
                state = phys.evaluate(t, merge(Obj(window=winLight) if winLight else Obj(), extras))
                # Subtle scheme tinting on fill/ambient when a hue scheme is specified on a physical rig
                if scheme and preset.hueBlend > 0:
                    b = preset.hueBlend
                    for c in range(3):
                        state.hemi.sky[c] = state.hemi.sky[c] * (1 - b) + scheme.ambient[c] * b
                return state

            def update(t=undefined, *_):
                setTime(t)
                phys.update(t)

            return Obj(lighting=phys, preset=preset, scheme=scheme, evaluate=evaluate, update=update)

        # Attach required plain-data contract fields on userData.info
        def fn(item):
            k, v = take(item, 2)
            return [k, freeze_data(merge(Obj(softShadows=True), v))]
        frozenPresets = freeze_data(from_entries([fn(v) for v in entries(lightingPresets)]))

        assign(info, Obj(id=id, label=label, notes=notes, dressing=Obj(placed=placed, slots=slots),
            lightingPresets=frozenPresets, activeLighting=activeName, views=freeze_data([freeze_data(merge(v,
            target=freeze_data([*v.target]))) for v in views]), acoustics=acoustics,
            staging=freeze_data(Obj(seats=freeze_data(seatMeta), standing=freeze_data(standMeta),
            walkPath=info.walkPath)), wind=freeze_data(Obj(speed=wind.speed, toward=wind.toward,
            gustiness=wind.gustiness, indoorScale=indoorDraughtScale))))

        assign(anchors, Obj(fittedOpenings=fittedOpenings, fixtures=fixtures, elements=elements,
            staging=Obj(seats=seatAnchors, standing=standAnchors)))

        prevApi = shell.userData.api or Obj()
        shell.userData.api = merge(prevApi, setLighting=applyPresetState, fillSlot=fillSlot, setTime=setTime,
            setWind=setWind, setWeather=setWeather, createLighting=createLighting, getWind=lambda *_: wind,
            getWeather=lambda *_: weather, applyLightScheme=lambda moodOrName, schemeName, opts=undefined,
            *_: applyLightScheme(moodOrName, schemeName, opts))

        # Initialize default lighting state and t = 0 cleanly
        applyPresetState(activeName)
        setTime(0)
        return shell

    return Obj(shell=shell, info=info, anchors=anchors, place=recordPlaced, fit=fit, seatOn=seatOn, addSlot=addSlot,
        addSeat=addSeat, addSeatsFrom=addSeatsFrom, addStand=addStand, addHangingLight=addHangingLight,
        addCandleHolder=addCandleHolder, addDrapePanel=addDrapePanel, addGlassLight=addGlassLight, addFire=addFire,
        addWater=addWater, addDust=addDust, addSunbeamMotes=addSunbeamMotes, addScreen=addScreen, addUpdater=addUpdater,
        getWind=lambda *_: wind, getWeather=lambda *_: weather, airAt=airAt, finalize=finalize)

# ── Watertight Period-Accurate Architectural Accents & Furniture Helpers ─────
# Used where no exact period counterpart exists in a catalog without creating an
# anachronism (e.g., 1st-c. bronze oil lamp stand, medieval sloped carrel desk,
# 15th-c. iron sanctuary pricket torchère, 16th-c. walnut intarsia & brass
# candelabrum, 18th-c. marble chimneypiece, 1980s EIA-310 magnetic tape rack).
def flameCone(K, parent, x, y, z, r, name):
    mat = K.mat("#FFE2A8", 0.35, 0, Obj(emissive="#FFA94D", emissiveIntensity=2.0, unique=True))
    mesh = K.lathe(parent, mat, [[0, 0], [r * 0.72, r * 0.55], [r, r * 1.45], [r * 0.52, r * 3.0], [0, r * 4.4]], x, y,
        z, 14)
    mesh.name = name
    mesh.userData.nxNoShadow = True
    mesh.userData.nxNoBake = True
    return Obj(mesh=mesh, mat=mat)

def buildBronzeOilLampStand(K, parent, opts=undefined):
    """Roman tripod bronze oil-lamp stand with twin-nozzle terracotta/bronze oil lamp.
    Photometrically tagged with `olive_oil_lamp` (2 nozzles x 14 lm = 28 lm).
    """
    if opts is undefined:
        opts = Obj()
    name = uid("BronzeOilLamp", opts.name)
    g = seat(K.anchor(parent, name), opts)
    h = default(opts.height, 1.24)
    bronze = K.m.bronzeDark
    clay = K.m.clay

    # Tripod base + fluted bronze stem + saucer dish
    K.lathe(g, bronze, [[0, 0], [0.16, 0], [0.15, 0.025], [0.06, 0.065], [0.022, 0.14], [0.018, h - 0.08], [0.032,
        h - 0.04], [0.105, h - 0.015], [0.108, h], [0, h]], 0, 0, 0, 22).name = f"{text(name)}.stand"

    # Twin-nozzle Roman oil lamp reservoir
    K.lathe(g, clay, [[0, h], [0.048, h], [0.072, h + 0.024], [0.062, h + 0.046], [0.022, h + 0.042], [0, h + 0.042]],
        0, 0, 0, 20).name = f"{text(name)}.lamp"
    for sx in [-1, 1]:
        noz = K.cyl(g, clay, sx * 0.072, h + 0.028, 0, 0.014, 0.055, 10, 0.018)
        noz.rotation.z = PI / 2
        noz.name = f"{text(name)}.nozzle.{"r" if sx > 0 else "l"}"
    fL = flameCone(K, g, -0.095, h + 0.038, 0, 0.0095, f"{text(name)}.flameL")
    fR = flameCone(K, g, 0.095, h + 0.038, 0, 0.0095, f"{text(name)}.flameR")
    anchor = K.anchor(g, f"{text(name)}.glow", 0, h + 0.065, 0)
    def drive(f, level=undefined, *_):
        s = max(0.05, f.height * level)
        fL.mesh.scale.set(f.width, s, f.width)
        fR.mesh.scale.set(f.width, s, f.width)
        fL.mesh.rotation.set(f.leanX, 0, f.leanZ)
        fR.mesh.rotation.set(f.leanX, 0, f.leanZ)
        fL.mat.emissiveIntensity = 1.9 * f.gain * level
        fR.mat.emissiveIntensity = 1.9 * f.gain * level
        fL.mesh.visible = level > 0.02
        fR.mesh.visible = level > 0.02
    emitter = tagEmitter(g, Obj(source="olive_oil_lamp", count=2, lumens=28, anchor=anchor, group=default(opts.group,
        None), look=Obj(color="#EAA254", intensity=1.5, distance=4.8, decay=2), drive=drive))
    tagFurniture(g, Obj(id=name, kind="lamp_stand", grounded=True, corridorExempt=True, solids=[solidSpan("stand",
        -0.16, 0.16, 0, h + 0.06, -0.16, 0.16)]))
    def setLevel(u, *_):
        emitter.state.level = max(0, u)
    return expose(g, Obj(setLevel=setLevel), Obj(glow=anchor), Obj(height=h + 0.05))

def buildGothicPricketTorchere(K, parent, opts=undefined):
    """Forged-iron Gothic floor sanctuary pricket torchère (14th–15th c., `beeswax_candle`)."""
    if opts is undefined:
        opts = Obj()
    name = uid("GothicTorchere", opts.name)
    g = seat(K.anchor(parent, name), opts)
    h = default(opts.height, 1.38)
    iron = K.m.castIron
    wax = K.mat("#DFD4B8", 0.72, 0, Obj(name="beeswaxTaper"))

    K.lathe(g, iron, [[0, 0], [0.18, 0], [0.165, 0.032], [0.068, 0.09], [0.024, 0.18], [0.020, h * 0.52], [0.045,
        h * 0.56], [0.020, h * 0.60], [0.018, h - 0.08], [0.095, h - 0.02], [0.102, h], [0, h]], 0, 0, 0,
        18).name = f"{text(name)}.stem"
    K.cylOn(g, wax, 0, h, 0, 0.026, 0.28, 16).name = f"{text(name)}.candle"
    flame = flameCone(K, g, 0, h + 0.28, 0, 0.011, f"{text(name)}.flame")
    anchor = K.anchor(g, f"{text(name)}.glow", 0, h + 0.31, 0)
    def drive(f, level=undefined, *_):
        flame.mesh.scale.set(f.width, max(0.05, f.height * level), f.width)
        flame.mesh.rotation.set(f.leanX, 0, f.leanZ)
        flame.mat.emissiveIntensity = 1.9 * f.gain * level
        flame.mesh.visible = level > 0.02
    emitter = tagEmitter(g, Obj(source="beeswax_candle", count=1, lumens=14, anchor=anchor, group=default(opts.group,
        None), look=Obj(color="#EAA65A", intensity=1.2, distance=4.5, decay=2), drive=drive))
    tagFurniture(g, Obj(id=name, kind="lamp_stand", grounded=True, corridorExempt=True, solids=[solidSpan("torchere",
        -0.18, 0.18, 0, h + 0.29, -0.18, 0.18)]))
    def setLevel(u, *_):
        emitter.state.level = max(0, u)
    return expose(g, Obj(setLevel=setLevel), Obj(glow=anchor), Obj(height=h + 0.28))

def buildPricketCandle(K, parent, opts=undefined):
    """Small medieval forged-iron desk pricket candlestick (`beeswax_candle`)."""
    if opts is undefined:
        opts = Obj()
    name = uid("PricketCandle", opts.name)
    g = seat(K.anchor(parent, name), opts)
    iron = K.m.castIron
    wax = K.mat("#DFD4B8", 0.72, 0, Obj(name="beeswaxDesk"))
    K.lathe(g, iron, [[0, 0], [0.055, 0], [0.052, 0.014], [0.018, 0.036], [0.012, 0.11], [0.044, 0.132], [0.046, 0.14],
        [0, 0.14]], 0, 0, 0, 18).name = f"{text(name)}.base"
    K.cylOn(g, wax, 0, 0.14, 0, 0.014, 0.15, 14).name = f"{text(name)}.wax"
    flame = flameCone(K, g, 0, 0.29, 0, 0.008, f"{text(name)}.flame")
    anchor = K.anchor(g, f"{text(name)}.glow", 0, 0.31, 0)
    def drive(f, level=undefined, *_):
        flame.mesh.scale.set(f.width, max(0.05, f.height * level), f.width)
        flame.mesh.rotation.set(f.leanX, 0, f.leanZ)
        flame.mat.emissiveIntensity = 1.9 * f.gain * level
        flame.mesh.visible = level > 0.02
    emitter = tagEmitter(g, Obj(source="beeswax_candle", count=1, lumens=13, anchor=anchor, group=default(opts.group,
        None), look=Obj(color="#EAA65A", intensity=0.9, distance=3.4, decay=2), drive=drive))
    tagProp(g, Obj(id=name, key=bool(opts.key)))
    def setLevel(u, *_):
        emitter.state.level = max(0, u)
    return expose(g, Obj(setLevel=setLevel), Obj(glow=anchor), Obj(height=0.30))

def buildRenaissanceCandelabrum(K, parent, opts=undefined):
    """16th-century Renaissance three-branch bronze candelabrum (`beeswax_candle` x 3 = 39 lm)."""
    if opts is undefined:
        opts = Obj()
    name = uid("RenaissanceCandelabrum", opts.name)
    g = seat(K.anchor(parent, name), opts)
    brass = K.m.brass
    wax = K.mat("#DFD4B8", 0.72, 0, Obj(name="beeswaxRen"))
    K.lathe(g, brass, [[0, 0], [0.072, 0], [0.068, 0.022], [0.024, 0.06], [0.016, 0.18], [0.032, 0.22], [0.016, 0.26],
        [0.022, 0.32], [0.038, 0.34], [0, 0.34]], 0, 0, 0, 20).name = f"{text(name)}.stem"
    flames = []
    for sx in [-1, 1]:
        K.rod(g, brass, [0, 0.23, 0], [sx * 0.11, 0.29, 0], 0.008,
            10).name = f"{text(name)}.arm.{"r" if sx > 0 else "l"}"
        K.lathe(g, brass, [[0, 0.28], [0.028, 0.295], [0.030, 0.31], [0, 0.31]], sx * 0.11, 0, 0,
            14).name = f"{text(name)}.bobeche.{"r" if sx > 0 else "l"}"
        K.cylOn(g, wax, sx * 0.11, 0.31, 0, 0.011, 0.14, 12).name = f"{text(name)}.candle.{"r" if sx > 0 else "l"}"
        flames.append(flameCone(K, g, sx * 0.11, 0.45, 0, 0.0075, f"{text(name)}.flame.{"r" if sx > 0 else "l"}"))
    K.cylOn(g, wax, 0, 0.34, 0, 0.012, 0.15, 12).name = f"{text(name)}.candleC"
    flames.append(flameCone(K, g, 0, 0.49, 0, 0.008, f"{text(name)}.flameC"))
    anchor = K.anchor(g, f"{text(name)}.glow", 0, 0.48, 0)
    def drive(f, level=undefined, *_):
        for fl in flames:
            fl.mesh.scale.set(f.width, max(0.05, f.height * level), f.width)
            fl.mesh.rotation.set(f.leanX, 0, f.leanZ)
            fl.mat.emissiveIntensity = 1.9 * f.gain * level
            fl.mesh.visible = level > 0.02
    emitter = tagEmitter(g, Obj(source="beeswax_candle", count=3, lumens=39, anchor=anchor, group=default(opts.group,
        None), look=Obj(color="#EAA65A", intensity=1.4, distance=4.2, decay=2), drive=drive))
    tagProp(g, Obj(id=name, key=bool(opts.key)))
    def setLevel(u, *_):
        emitter.state.level = max(0, u)
    return expose(g, Obj(setLevel=setLevel), Obj(glow=anchor), Obj(height=0.49))

def buildScriptoriumDesk(K, parent, opts=undefined):
    """Carved oak medieval scriptorium trestle writing desk with rear book-shelf lip and
    compliant >= 220 mm under-apron clearance.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("ScriptoriumDesk", opts.name)
    g = seat(K.anchor(parent, name), opts)
    w = default(opts.width, 1.38)
    d = default(opts.depth, 0.72)
    topY = default(opts.topY, 0.76)
    underApronY = topY - 0.06
    wood = K.m[default(opts.wood, "oak")]

    # Slab tabletop + rear raised manuscript shelf + heavy trestle standards & stretcher
    K.roundedBox(g, wood, 0, topY - 0.025, 0, w, 0.05, d, Obj(radius=0.008)).name = f"{text(name)}.top"
    K.boxOn(g, wood, 0, topY, -d / 2 + 0.035, w - 0.04, 0.055, 0.05).name = f"{text(name)}.rearLip"
    for sx in [-1, 1]:
        lx = sx * (w / 2 - 0.14)
        K.boxOn(g, wood, lx, 0, 0, 0.08, 0.065, d - 0.10).name = f"{text(name)}.foot.{"r" if sx > 0 else "l"}"
        K.boxOn(g, wood, lx, 0.065, 0, 0.065, underApronY - 0.065, d
            - 0.22).name = f"{text(name)}.standard.{"r" if sx > 0 else "l"}"
    K.boxOn(g, wood, 0, 0.18, -0.06, w - 0.34, 0.065, 0.055).name = f"{text(name)}.stretcher"

    surfaceId = f"{text(name)}.top"
    tagSurface(g, Obj(id=surfaceId, type="desk", topY=topY, underApronY=underApronY, rect=Obj(minX=-w / 2, maxX=w / 2,
        minZ=-d / 2 + 0.065, maxZ=d / 2), edges=Obj(minX="free", maxX="free", minZ="bounded", maxZ="user_edge")))
    tagFurniture(g, Obj(id=name, kind="desk", grounded=True, solids=[solidSpan("top", -w / 2, w / 2, underApronY, topY,
        -d / 2, d / 2), solidSpan("leftLeg", -w / 2 + 0.10, -w / 2 + 0.18, 0, underApronY, -d / 2 + 0.05, d / 2 - 0.05),
        solidSpan("rightLeg", w / 2 - 0.18, w / 2 - 0.10, 0, underApronY, -d / 2 + 0.05, d / 2 - 0.05)]))
    return expose(g, Obj(), Obj(), Obj(width=w, depth=d, topY=topY, underApronY=underApronY, surfaceId=surfaceId))

def buildTimberBench(K, parent, opts=undefined):
    """Carved oak monastic or Gothic choir bench with poppyhead-style ends and tagged sitter places."""
    if opts is undefined:
        opts = Obj()
    name = uid("TimberBench", opts.name)
    g = seat(K.anchor(parent, name), opts)
    w = default(opts.width, 1.48)
    d = default(opts.depth, 0.44)
    seatY = default(opts.seatY, 0.45)
    backH = default(opts.backH, 0.96) if opts.backed else 0
    wood = K.m[default(opts.wood, "oak")]

    K.roundedBox(g, wood, 0, seatY - 0.022, 0, w, 0.044, d, Obj(radius=0.007)).name = f"{text(name)}.seat"
    for sx in [-1, 1]:
        ex = sx * (w / 2 - 0.065)
        K.boxOn(g, wood, ex, 0, 0, 0.055, seatY - 0.044, d - 0.04).name = f"{text(name)}.end.{"r" if sx > 0 else "l"}"
        if opts.backed:
            K.boxOn(g, wood, ex, seatY, -d / 2 + 0.035, 0.058, backH - seatY,
                0.062).name = f"{text(name)}.post.{"r" if sx > 0 else "l"}"
            K.lathe(g, wood, [[0, 0], [0.026, 0.02], [0.034, 0.06], [0.018, 0.11], [0, 0.135]], ex, backH,
                -d / 2 + 0.035, 14).name = f"{text(name)}.finial.{"r" if sx > 0 else "l"}"
    K.boxOn(g, wood, 0, 0.14, 0, w - 0.18, 0.05, 0.045).name = f"{text(name)}.stretcher"
    if opts.backed:
        K.boxOn(g, wood, 0, seatY + 0.06, -d / 2 + 0.032, w - 0.16, backH - seatY - 0.11,
            0.032).name = f"{text(name)}.backPanel"
        K.boxOn(g, wood, 0, backH - 0.05, -d / 2 + 0.036, w - 0.10, 0.052, 0.056).name = f"{text(name)}.crestRail"

    placeCount = max(1, math.floor(w / 0.62))
    places = []
    for i in range(placeCount):
        px = 0 if placeCount == 1 else (div(i, placeCount - 1) - 0.5) * (w - 0.60)
        node = K.anchor(g, f"{text(name)}.place.{i}", px, 0, 0)
        tagAnchors(node, Obj(seat=Obj(node=node, at=[0, seatY, 0.02], y=[0, 1, 0], z=[0, 0, 1], height=seatY,
            width=w / placeCount, depth=d, backHeight=backH or seatY, sitters=1, legless=False, pitch=0, backPitch=0,
            armHeight=None)))
        node.userData.info = Obj(seatY=seatY, seatFrontZ=d / 2, ahead=d / 2 - 0.02)
        places.append(node)
    tagAnchors(g, Obj(seat=Obj(node=g, at=[0, seatY, 0.02], y=[0, 1, 0], z=[0, 0, 1], height=seatY, width=w, depth=d,
        backHeight=backH or seatY, sitters=placeCount, legless=False, pitch=0, backPitch=0, armHeight=None)))
    tagFurniture(g, Obj(id=name, kind="bench", grounded=True, solids=[solidSpan("seat", -w / 2, w / 2, 0, seatY, -d / 2,
        d / 2), *([solidSpan("back", -w / 2, w / 2, seatY, backH + 0.12, -d / 2, -d / 2 + 0.07)] if opts.backed
        else [])]))
    return expose(g, Obj(), Obj(places=places), Obj(width=w, depth=d, seatY=seatY, seatFrontZ=d / 2, seatWidth=w,
        sitZ=0.02))

def buildPeriodTable(K, parent, opts=undefined):
    """Carved walnut Renaissance panelled scholar's table-desk or 18th-c. salon table
    with compliant >= 220 mm knee clearance and tagged tabletop surface.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("PeriodTable", opts.name)
    g = seat(K.anchor(parent, name), opts)
    w = default(opts.width, 1.48)
    d = default(opts.depth, 0.78)
    topY = default(opts.topY, 0.76)
    apronH = default(opts.apronH, 0.075)
    underApronY = topY - 0.036 - apronH
    wood = K.m[default(opts.wood, "walnut")]
    trim = K.m[default(opts.trim, "brass")]

    K.roundedBox(g, wood, 0, topY - 0.018, 0, w, 0.036, d, Obj(radius=0.008)).name = f"{text(name)}.top"
    # Recessed apron frame
    K.boxOn(g, wood, 0, underApronY, -d / 2 + 0.055, w - 0.14, apronH, 0.032).name = f"{text(name)}.apronBack"
    K.boxOn(g, wood, 0, underApronY, d / 2 - 0.055, w - 0.14, apronH, 0.032).name = f"{text(name)}.apronFront"
    for sx in [-1, 1]:
        K.boxOn(g, wood, sx * (w / 2 - 0.065), underApronY, 0, 0.032, apronH, d
            - 0.12).name = f"{text(name)}.apronSide.{"r" if sx > 0 else "l"}"
        for sz in [-1, 1]:
            lx = sx * (w / 2 - 0.085)
            lz = sz * (d / 2 - 0.085)
            K.lathe(g, wood, [[0, 0], [0.024, 0], [0.028, 0.04], [0.020, 0.12], [0.032, 0.24], [0.022, 0.36], [0.030,
                underApronY - 0.04], [0.034, underApronY + apronH], [0, underApronY + apronH]], lx, 0, lz,
                14).name = f"{text(name)}.leg.{"r" if sx > 0 else "l"}.{"f" if sz > 0 else "b"}"
    if opts.drawerPulls is not False:
        for sx in [-0.28, 0.28]:
            K.egg(g, trim, sx * w, underApronY + apronH * 0.5, d / 2 - 0.034, 0.012, 0.012, 0.014,
                10).name = f"{text(name)}.pull"
    surfaceId = f"{text(name)}.top"
    tagSurface(g, Obj(id=surfaceId, type=default(opts.surfaceType, "table"), topY=topY, underApronY=underApronY,
        rect=Obj(minX=-w / 2, maxX=w / 2, minZ=-d / 2, maxZ=d / 2), edges=Obj(minX="free", maxX="free", minZ="free",
        maxZ="user_edge")))
    tagFurniture(g, Obj(id=name, kind="table", grounded=True, solids=[solidSpan("top", -w / 2, w / 2, underApronY, topY,
        -d / 2, d / 2), solidSpan("legFL", -w / 2 + 0.05, -w / 2 + 0.12, 0, underApronY, d / 2 - 0.12, d / 2 - 0.05),
        solidSpan("legFR", w / 2 - 0.12, w / 2 - 0.05, 0, underApronY, d / 2 - 0.12, d / 2 - 0.05), solidSpan("legBL",
        -w / 2 + 0.05, -w / 2 + 0.12, 0, underApronY, -d / 2 + 0.05, -d / 2 + 0.12), solidSpan("legBR", w / 2 - 0.12,
        w / 2 - 0.05, 0, underApronY, -d / 2 + 0.05, -d / 2 + 0.12)]))
    return expose(g, Obj(), Obj(), Obj(width=w, depth=d, topY=topY, underApronY=underApronY, surfaceId=surfaceId))

def buildStoneMensa(K, parent, opts=undefined):
    """Roman carved limestone/marble side table (mensa) with tagged top surface."""
    if opts is undefined:
        opts = Obj()
    name = uid("StoneMensa", opts.name)
    g = seat(K.anchor(parent, name), opts)
    w = default(opts.width, 0.92)
    d = default(opts.depth, 0.56)
    topY = default(opts.topY, 0.62)
    stone = K.m.ashlar
    K.roundedBox(g, stone, 0, topY - 0.028, 0, w, 0.056, d, Obj(radius=0.008)).name = f"{text(name)}.slab"
    for sx in [-1, 1]:
        K.boxOn(g, stone, sx * (w / 2 - 0.12), 0, 0, 0.085, topY - 0.056, d
            - 0.10).name = f"{text(name)}.trapezophoron.{"r" if sx > 0 else "l"}"
    surfaceId = f"{text(name)}.top"
    tagSurface(g, Obj(id=surfaceId, type="table", topY=topY, underApronY=topY - 0.056, rect=Obj(minX=-w / 2, maxX=w / 2,
        minZ=-d / 2, maxZ=d / 2), edges=Obj(minX="free", maxX="free", minZ="free", maxZ="free")))
    tagFurniture(g, Obj(id=name, kind="table", grounded=True, solids=[solidSpan("mensa", -w / 2, w / 2, 0, topY, -d / 2,
        d / 2)]))
    return expose(g, Obj(), Obj(), Obj(width=w, depth=d, topY=topY, surfaceId=surfaceId))

def buildFireplaceSurround(K, parent, opts=undefined):
    """Sculpted 18th-century marble fireplace surround with hearth slab, mantel shelf surface,
    and arched gilded overmantel mirror frame.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("FireplaceSurround", opts.name)
    g = seat(K.anchor(parent, name), opts)
    w = default(opts.width, 1.62)
    h = default(opts.height, 1.24)
    d = default(opts.depth, 0.56)
    openW = 0.96
    openH = 0.88
    marble = K.mat("#686E74", 0.42, 0.04, Obj(name="salonMarble"))
    firebox = K.m.castIron
    brass = K.m.brass

    # Low marble hearth curb framing the front of the firebox (fire rests directly on floor y = 0)
    K.boxOn(g, marble, 0, 0, d + 0.14, w + 0.24, 0.022, 0.26).name = f"{text(name)}.hearthSlab"
    K.boxOn(g, firebox, 0, 0, 0.022, openW + 0.04, openH + 0.02, 0.036).name = f"{text(name)}.fireback"
    pierW = (w - openW) / 2
    for sx in [-1, 1]:
        K.boxOn(g, marble, sx * (openW / 2 + pierW / 2), 0, d / 2, pierW, h - 0.07,
            d).name = f"{text(name)}.jamb.{"r" if sx > 0 else "l"}"
    K.boxOn(g, marble, 0, openH, d / 2, openW + 0.02, h - 0.07 - openH, d).name = f"{text(name)}.frieze"
    K.roundedBox(g, marble, 0, h - 0.035, d / 2 + 0.025, w + 0.14, 0.07, d + 0.05,
        Obj(radius=0.008)).name = f"{text(name)}.mantel"

    # Overmantel framed mirror above the shelf
    mirW = w * 0.72
    mirH = 1.18
    K.boxOn(g, brass, 0, h + 0.08, 0.032, mirW + 0.09, mirH + 0.09, 0.045).name = f"{text(name)}.mirrorFrame"
    K.boxOn(g, K.m.mirror, 0, h + 0.125, 0.056, mirW, mirH, 0.012).name = f"{text(name)}.mirrorGlass"

    surfaceId = f"{text(name)}.mantel"
    tagSurface(g, Obj(id=surfaceId, type="ledge", topY=h, rect=Obj(minX=-(w + 0.10) / 2, maxX=(w + 0.10) / 2, minZ=0.02,
        maxZ=d + 0.04), edges=Obj(minX="free", maxX="free", minZ="wall_backed", maxZ="free")))
    tagFurniture(g, Obj(id=name, kind="fireplace", grounded=True, wallBacked=True, corridorExempt=True,
        solids=[solidSpan("jambL", -w / 2, -openW / 2, 0, h, 0, d), solidSpan("jambR", openW / 2, w / 2, 0, h, 0, d),
        solidSpan("mantel", -(w + 0.14) / 2, (w + 0.14) / 2, openH, h, 0, d + 0.05)]))
    return expose(g, Obj(), Obj(), Obj(width=w, height=h, depth=d, topY=h, surfaceId=surfaceId))

def buildBrassTray(K, parent, opts=undefined):
    """Hammered Ottoman brass circular serving tray (sini) resting on a low table."""
    if opts is undefined:
        opts = Obj()
    name = uid("BrassTray", opts.name)
    g = seat(K.anchor(parent, name), opts)
    r = default(opts.radius, 0.22)
    K.lathe(g, K.m.brass, [[0, 0], [r * 0.88, 0], [r, 0.022], [r * 0.96, 0.026], [r * 0.85, 0.008], [0, 0.008]], 0, 0,
        0, 28).name = f"{text(name)}.dish"
    tagProp(g, Obj(id=name, key=bool(opts.key)))
    return expose(g, Obj(), Obj(), Obj(radius=r, height=0.026))

def buildAcousticCeilingGrid(K, parent, opts=undefined):
    """Suspended acoustic ceiling T-bar grid for 1980s institutional interiors (stage cutaway)."""
    width, depth, y, module, name = fields(opts, width=undefined, depth=undefined, y=2.85, module=0.61,
        name="AcousticGrid")
    g = seat(K.anchor(parent, uid(name)), Obj(y=y))
    barMat = K.m.stainless
    tileMat = K.mat("#9B9890", 0.90, 0, Obj(name="acousticTile"))
    # Stage cut keeps back and left strips of acoustic tiles + exposed steel T-bars.
    nx = max(2, iround(div(width, module)))
    nz = max(2, iround(div(depth, module)))
    dx = width / nx
    dz = depth / nz
    for i in range(nx + 1):
        x = -width / 2 + i * dx
        keepZ = depth * 0.92 if i <= math.ceil(nx * 0.45) else depth * 0.42
        K.boxOn(g, barMat, x, 0, -depth / 2 + keepZ / 2, 0.032, 0.046, keepZ).name = f"{text(g.name)}.barZ.{i}"
    for j in range(nz + 1):
        z = -depth / 2 + j * dz
        keepX = width * 0.94 if j <= math.ceil(nz * 0.42) else width * 0.45
        K.boxOn(g, barMat, -width / 2 + keepX / 2, 0, z, keepX, 0.046, 0.032).name = f"{text(g.name)}.barX.{j}"
    for i in range(nx):
        for j in range(nz):
            if i > math.floor(nx * 0.42) and j > math.floor(nz * 0.38):
                continue
            x = -width / 2 + (i + 0.5) * dx
            z = -depth / 2 + (j + 0.5) * dz
            K.boxOn(g, tileMat, x, 0.014, z, dx - 0.044, 0.022, dz - 0.044).name = f"{text(g.name)}.tile.{i}.{j}"
    return expose(g, Obj(), Obj(), Obj(width=width, depth=depth, y=y, module=module))

def buildTapeRack1980s(K, parent, opts=undefined):
    """1980s EIA-310 19-inch minicomputer & magnetic tape-drive equipment rack (42U = 1.87 m)."""
    if opts is undefined:
        opts = Obj()
    name = uid("TapeRack1980s", opts.name)
    g = seat(K.anchor(parent, name), opts)
    w = 0.60
    d = 0.64
    h = 1.87
    bodyMat = K.mat("#4C535C", 0.58, 0.18, Obj(name="rackEnamel"))
    faceMat = K.mat("#272B30", 0.52, 0.22, Obj(name="rackFace"))
    beigeMat = K.mat("#CFC7B4", 0.62, 0.04, Obj(name="rackBeige"))
    reelMat = K.mat("#9AA2AA", 0.35, 0.5, Obj(name="tapeReel"))
    ledGreen = K.mat("#46E07B", 0.25, 0, Obj(emissive="#3BE876", emissiveIntensity=1.5, unique=True))
    ledAmber = K.mat("#F2A63C", 0.25, 0, Obj(emissive="#F29A2E", emissiveIntensity=1.2, unique=True))

    K.roundedBox(g, bodyMat, 0, h / 2, 0, w, h, d, Obj(radius=0.014)).name = f"{text(name)}.chassis"
    K.boxOn(g, faceMat, 0, 0.08, d / 2 + 0.004, w - 0.08, h - 0.16, 0.016).name = f"{text(name)}.bezel"
    # Upper magnetic tape drive window with twin 10.5-inch reels
    K.boxOn(g, beigeMat, 0, 1.18, d / 2 + 0.012, w - 0.12, 0.52, 0.022).name = f"{text(name)}.tapeBay"
    reels = []
    for sx in [-0.115, 0.115]:
        pivot = K.dynamic(g, f"{text(name)}.reel.{"r" if sx > 0 else "l"}", sx, 1.44, d / 2 + 0.032)
        disc = K.cyl(pivot, reelMat, 0, 0, 0, 0.095, 0.016, 24)
        disc.rotation.x = PI / 2
        disc.name = f"{text(name)}.reelDisc"
        K.box(pivot, faceMat, 0, 0, 0.009, 0.14, 0.018, 0.004).name = f"{text(name)}.reelSpoke"
        reels.append(pivot)
    # Control strip with status indicators
    K.boxOn(g, beigeMat, 0, 0.96, d / 2 + 0.014, w - 0.12, 0.16, 0.02).name = f"{text(name)}.controlStrip"
    for i in range(6):
        K.boxOn(g, ledAmber if i % 3 == 0 else ledGreen, -0.15 + i * 0.06, 1.03, d / 2 + 0.028, 0.016, 0.010,
            0.006).name = f"{text(name)}.led.{i}"
    # Lower ventilated server module bands
    for k in range(4):
        K.boxOn(g, beigeMat, 0, 0.18 + k * 0.18, d / 2 + 0.014, w - 0.12, 0.13, 0.018).name = f"{text(name)}.module.{k}"
    tagFurniture(g, Obj(id=name, kind="cabinet", grounded=True, wallBacked=True, solids=[solidSpan("rack", -w / 2,
        w / 2, 0, h, -d / 2, d / 2 + 0.04)]))
    def setTime(t, *_):
        reels[0].rotation.z = t * 0.7
        reels[1].rotation.z = t * 0.7 + 0.4
    return expose(g, Obj(setTime=setTime), Obj(), Obj(width=w, depth=d, height=h))

def buildKakemonoScroll(K, parent, opts=undefined):
    """Minimal Japanese tokonoma hanging scroll (kakemono) mounted flush on a back wall."""
    if opts is undefined:
        opts = Obj()
    name = uid("Kakemono", opts.name)
    g = seat(K.anchor(parent, name), opts)
    w = default(opts.width, 0.44)
    h = default(opts.height, 1.06)
    silk = K.mat("#CFC7B3", 0.88, 0, Obj(name="kakemonoSilk"))
    border = K.mat("#6E6454", 0.86, 0, Obj(name="kakemonoMount"))
    ink = K.m.night
    rod = K.m.walnut
    K.boxOn(g, border, 0, 0, 0.008, w, h, 0.008).name = f"{text(name)}.mount"
    K.boxOn(g, silk, 0, h * 0.16, 0.013, w * 0.78, h * 0.62, 0.006).name = f"{text(name)}.paper"
    # Calm enso brush circle motif in dark sumi ink, flat vertically on the paper surface
    enso = K.ring(g, ink, 0, h * 0.47, 0.017, w * 0.22, 0.011, 28, 6)
    enso.rotation.x = 0
    enso.name = f"{text(name)}.enso"
    for ry, r in [[0, 0.013], [h, 0.009]]:
        roller = K.cyl(g, rod, 0, ry, 0.014, r, w + 0.07, 14)
        roller.rotation.z = PI / 2
        roller.name = f"{text(name)}.roller.{"top" if ry > 0 else "bot"}"
    return expose(g, Obj(), Obj(), Obj(width=w, height=h))

def buildVenetianBlind(K, parent, opts=undefined):
    """Watertight 1980s horizontal aluminum Venetian slatted blind with tiltable slats,
    headrail valance, ladder cords, bottom rail, tilt wand, and deterministic draught sway.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("VenetianBlind", opts.name)
    g = seat(K.anchor(parent, name), opts)
    w = default(opts.width, 2.30)
    drop = default(opts.drop, 1.04)
    slatCount = default(opts.slatCount, 18)
    baseTilt = default(opts.tilt, 36 * DEG)
    railMat = K.mat(default(opts.color, "#DCD8CE"), 0.42, 0.22, Obj(name="venetianRail"))
    slatMat = K.mat(default(opts.slatColor, "#E4E1D8"), 0.36, 0.18, Obj(name="venetianSlat"))
    cordMat = K.mat("#B9B5AA", 0.85, 0, Obj(name="venetianCord"))

    # Headrail box at y = 0
    K.box(g, railMat, 0, 0, 0, w, 0.036, 0.040).name = f"{text(name)}.headrail"

    # Sway pivot hung just below the headrail so HVAC / window draught gently swings the blind
    hang = K.dynamic(g, f"{text(name)}.hang", 0, -0.022, 0)
    slats = []
    pitch = div(drop - 0.05, slatCount)
    for i in irange(slatCount):
        sy = -0.028 - i * pitch
        pivot = K.dynamic(hang, f"{text(name)}.slat.{i}", 0, sy, 0)
        blade = K.box(pivot, slatMat, 0, 0, 0, w - 0.024, 0.0028, 0.025)
        blade.name = f"{text(name)}.blade.{i}"
        pivot.rotation.x = baseTilt
        slats.append(pivot)
    # Bottom weighted rail + ladder tapes + acrylic tilt wand
    K.box(hang, railMat, 0, -(drop - 0.024), 0, w - 0.016, 0.014, 0.026).name = f"{text(name)}.bottomRail"
    for fx in [-0.38, 0, 0.38]:
        K.box(hang, cordMat, fx * w, -(drop - 0.024) / 2, 0.013, 0.005, drop - 0.028,
            0.002).name = f"{text(name)}.tapeF"
        K.box(hang, cordMat, fx * w, -(drop - 0.024) / 2, -0.013, 0.005, drop - 0.028,
            0.002).name = f"{text(name)}.tapeB"
    K.cyl(hang, slatMat, -w / 2 + 0.055, -drop * 0.34, 0.022, 0.0045, drop * 0.64, 8).name = f"{text(name)}.wand"

    def fn(o, *_):
        o.userData.nxNoCollide = True
    g.traverse(fn)
    tiltAngle = baseTilt
    _air = [0, 0, 0]
    def setTilt(rad, *_):
        nonlocal tiltAngle
        tiltAngle = max(-65 * DEG, min(65 * DEG, rad))
        for i in range(len(slats)):
            slats[i].rotation.x = tiltAngle
    def setWind(t, airAt=undefined, *_):
        sway = 0
        flutter = 0
        if airAt:
            g.updateWorldMatrix(True, False)
            e = g.matrixWorld.elements
            airAt(e[12], e[13] - drop * 0.5, e[14], t, _air)
            mag = math.hypot(_air[0], _air[2])
            push = min(0.08, 0.032 * mag)
            sway = push * (0.65 + 0.35 * math.sin(t * 2.1 + 0.4))
            flutter = min(0.045, 0.018 * mag) * math.sin(t * 3.7 + 1.1)
        hang.rotation.x = sway
        for i in range(len(slats)):
            slats[i].rotation.x = tiltAngle + flutter * (0.4 + 0.6 * div(i, len(slats)))
    return expose(g, Obj(setTilt=setTilt, setWind=setWind), Obj(), Obj(width=w, drop=drop, slatCount=slatCount))

def buildBambooSudare(K, parent, opts=undefined):
    """Watertight Japanese woven bamboo sun-blind (`sudare`) hung across an upper veranda opening,
    gently swaying in the garden breeze.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("BambooSudare", opts.name)
    g = seat(K.anchor(parent, name), opts)
    w = default(opts.width, 1.56)
    drop = default(opts.drop, 0.48)
    reedCount = default(opts.reedCount, 22)
    bamboo = K.mat("#A88B56", 0.72, 0, Obj(name="sudareBamboo"))
    trim = K.mat("#3A332A", 0.88, 0, Obj(name="sudareTape"))

    # Upper mounting batten at y = 0
    K.box(g, trim, 0, 0, 0, w + 0.04, 0.022, 0.018).name = f"{text(name)}.headBatten"
    hang = K.dynamic(g, f"{text(name)}.hang", 0, -0.014, 0)
    pitch = div(drop - 0.03, reedCount)
    for i in irange(reedCount):
        sy = -0.012 - i * pitch
        reed = K.cyl(hang, bamboo, 0, sy, 0, 0.0042, w, 6)
        reed.rotation.z = PI / 2
        reed.name = f"{text(name)}.reed.{i}"
    # Rolled bottom bamboo cylinder + vertical woven cotton binding bands
    roll = K.cyl(hang, bamboo, 0, -(drop - 0.014), 0, 0.016, w + 0.01, 12)
    roll.rotation.z = PI / 2
    roll.name = f"{text(name)}.bottomRoll"
    for fx in [-0.36, 0, 0.36]:
        K.box(hang, trim, fx * w, -(drop - 0.014) / 2, 0, 0.018, drop - 0.02, 0.011).name = f"{text(name)}.bind"
    def fn(o, *_):
        o.userData.nxNoCollide = True
    g.traverse(fn)
    _air = [0, 0, 0]
    def setWind(t, airAt=undefined, *_):
        if not airAt:
            hang.rotation.x = 0
            return
        g.updateWorldMatrix(True, False)
        e = g.matrixWorld.elements
        airAt(e[12], e[13] - drop * 0.5, e[14], t, _air)
        mag = math.hypot(_air[0], _air[2])
        hang.rotation.x = min(0.14, 0.055 * mag) * (0.65 + 0.35 * math.sin(t * 1.9 + 0.7))
    return expose(g, Obj(setWind=setWind), Obj(), Obj(width=w, drop=drop, reedCount=reedCount))

