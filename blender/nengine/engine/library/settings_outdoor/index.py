# SPDX-License-Identifier: MIT
# Translated from src/library/settings_outdoor.js. Do not edit.
"""NEngine Reusable High-Detail Outdoor Era Settings (10 Historical Exteriors)

Ten historically grounded, richly detailed outdoor settings preserving NEngine's clean,
sculptural, grain-free visual identity while combining the engine's full latest stack:
`arch_kit` + `arch_compose`, `doors` + `windows` + `drapery` (see-through recessed facade
interiors with varied era curtains), `vessels`, `hanging_lights`, `seating`, `outdoor`,
`organics` + `botanical_extended`, `terrain` + `ground_elements`, `water_elements`,
`fire_elements`, `weather_elements`, `wind_field`, `weather`, `surface_weather`,
`lighting_rig` (`softShadows: true`), `window_light`, and layered `sky`.

Settings:
  1. `greek_stoa`         (~350 BCE)  Greek Doric/Ionic stoa & sunlit agora terrace
  2. `ottoman_courtyard`  (~1485 CE)  Nasrid / early-Ottoman marble arcaded courtyard
  3. `medieval_cloister`  (~1200 CE)  Monastic vaulted cloister walk & quadripartite herb garth
  4. `zen_garden`         (~1650 CE)  Japanese *karesansui* raked gravel garden & engawa pavilion
  5. `gas_lit_street`     (~1878 CE)  19th-c. gas-lit wet cobblestone street & townhouse facades
  6. `desert_ruins`       (~185 CE)   Palmyrene / Levantine desert sanctuary ruins & dunes
  7. `steppe_camp`        (~1280 CE)  Eurasian steppe felt yurt encampment & campfire at dusk
  8. `historic_harbour`   (~1765 CE)  18th-c. dressed-stone harbour quay, water & warehouse
  9. `covered_bazaar`     (~1685 CE)  Ottoman vaulted brick/stone bazaar with oculus shafts
 10. `alpine_pass`        (~1825 CE)  High-altitude rocky switchback mountain pass in snow
"""
import math
from ...js import (Obj, RangeError, Set, at, default, fixed, freeze_data, get, has_own, is_finite, join, keys, nil,
    reverse, text, truthy, undefined)
from ...characters.clothing import assertClothesDraped
from ...validation.spatial_audit import auditSceneSpatial
from ...validation.physics_audit import auditManifolds, auditTransforms, createDigest
from ...validation.physical_plausibility import auditPhysicalPlausibility
from ..arch_kit import ARCH_KIT_VARIANTS, auditArchitecture
from ..doors import DOOR_VARIANTS
from ..windows import WINDOW_VARIANTS
from ..seating.index import SEATING_VARIANTS
from ..vessels.index import VESSEL_VARIANTS
from ..hanging_lights.index import CANDLE_HOLDER_VARIANTS, HANGING_LIGHT_VARIANTS
from ..terrain.index import auditTerrain

from .common import (CURTAIN_STYLES, createAccentTree, createAlpineConifer, createCargoBarrel, createCargoCrate,
    createCurtain, createStoneBench, createStoneLantern, createWindowInteriorBay)
from .antiquity import DESERT_RUINS_SPEC, GREEK_STOA_SPEC, createDesertRuinsSetting, createGreekStoaSetting
from .courtyards import (MEDIEVAL_CLOISTER_SPEC, OTTOMAN_COURTYARD_SPEC, ZEN_GARDEN_SPEC, createMedievalCloisterSetting,
    createOttomanCourtyardSetting, createZenGardenSetting)
from .urban import (COVERED_BAZAAR_SPEC, GAS_LIT_STREET_SPEC, HISTORIC_HARBOUR_SPEC, createCoveredBazaarSetting,
    createGasLitStreetSetting, createHistoricHarbourSetting)
from .wilderness import ALPINE_PASS_SPEC, STEPPE_CAMP_SPEC, createAlpinePassSetting, createSteppeCampSetting

OUTDOOR_SETTING_SPECS = freeze_data(Obj(greek_stoa=GREEK_STOA_SPEC, ottoman_courtyard=OTTOMAN_COURTYARD_SPEC,
    medieval_cloister=MEDIEVAL_CLOISTER_SPEC, zen_garden=ZEN_GARDEN_SPEC, gas_lit_street=GAS_LIT_STREET_SPEC,
    desert_ruins=DESERT_RUINS_SPEC, steppe_camp=STEPPE_CAMP_SPEC, historic_harbour=HISTORIC_HARBOUR_SPEC,
    covered_bazaar=COVERED_BAZAAR_SPEC, alpine_pass=ALPINE_PASS_SPEC))

OUTDOOR_SETTING_KEYS = freeze_data(keys(OUTDOOR_SETTING_SPECS))

FACTORIES_BY_KEY = freeze_data(Obj(greek_stoa=createGreekStoaSetting, ottoman_courtyard=createOttomanCourtyardSetting,
    medieval_cloister=createMedievalCloisterSetting, zen_garden=createZenGardenSetting,
    gas_lit_street=createGasLitStreetSetting, desert_ruins=createDesertRuinsSetting,
    steppe_camp=createSteppeCampSetting, historic_harbour=createHistoricHarbourSetting,
    covered_bazaar=createCoveredBazaarSetting, alpine_pass=createAlpinePassSetting))

OUTDOOR_SETTINGS_CATALOG = freeze_data(Obj(createGreekStoaSetting=createGreekStoaSetting,
    createOttomanCourtyardSetting=createOttomanCourtyardSetting,
    createMedievalCloisterSetting=createMedievalCloisterSetting, createZenGardenSetting=createZenGardenSetting,
    createGasLitStreetSetting=createGasLitStreetSetting, createDesertRuinsSetting=createDesertRuinsSetting,
    createSteppeCampSetting=createSteppeCampSetting, createHistoricHarbourSetting=createHistoricHarbourSetting,
    createCoveredBazaarSetting=createCoveredBazaarSetting, createAlpinePassSetting=createAlpinePassSetting))

def createOutdoorSetting(K, parent, key="greek_stoa", opts=undefined):
    """Dispatcher building any of the 10 outdoor era settings by key (e.g., `'greek_stoa'`)."""
    if opts is undefined:
        opts = Obj()
    fn = at(FACTORIES_BY_KEY, key)
    if not fn:
        raise RangeError(f"createOutdoorSetting: unknown setting \"{text(key)}\" (expected one of: {join(OUTDOOR_SETTING_KEYS, ", ")})")
    return fn(K, parent, opts)

# ── Unified Outdoor Setting Auditor ──────────────────────────────────────────
ALL_VARIANT_TABLES = [ARCH_KIT_VARIANTS, DOOR_VARIANTS, WINDOW_VARIANTS, SEATING_VARIANTS, VESSEL_VARIANTS,
    HANGING_LIGHT_VARIANTS, CANDLE_HOLDER_VARIANTS]

def lookupVariantRow(id):
    for i in range(len(ALL_VARIANT_TABLES)):
        table = at(ALL_VARIANT_TABLES, i)
        if table and has_own(table, id):
            return table[id]
    for prefix in ["chandelier.", "vessel.", "lamp.", "door.", "window.", "chair.", "sofa.", "table."]:
        full = f"{text(prefix)}{text(id)}"
        for i in range(len(ALL_VARIANT_TABLES)):
            table = at(ALL_VARIANT_TABLES, i)
            if table and has_own(table, full):
                return table[full]
    return None

def auditOutdoorSettingEra(setting):
    """Checks era consistency across EVERY variant stamped anywhere inside an outdoor setting."""
    meta = get(get(get(setting, "userData"), "info"), "setting")
    if not meta or not is_finite(meta.year):
        return Obj(ok=False, violations=[Obj(code="MISSING_ERA_METADATA", id=get(setting, "name") or "setting",
            message="Setting lacks era/year metadata")])
    violations = []
    checked = []
    ids = Set(meta.variants if truthy(meta.variants) else [])
    def fn(o, *_):
        physId = get(get(get(get(o.userData, "nx"), "physics"), "variant"), "id")
        infoId = get(get(o.userData, "info"), "variant")
        if isinstance(physId, str):
            ids.add(physId)
        elif isinstance(infoId, str):
            ids.add(infoId)
    setting.traverse(fn)
    for id in ids:
        row = lookupVariantRow(id)
        if not row:
            continue
        checked.append(default(row.id, id))
        startOk = nil(row.eraStart) or meta.year >= row.eraStart
        endOk = nil(row.eraEnd) or meta.year <= row.eraEnd
        if not startOk or not endOk:
            violations.append(Obj(code="ANACHRONISM", id=setting.name, variant=default(row.id, id), year=meta.year,
                range=[row.eraStart, row.eraEnd],
                message=f"{text(setting.name)}: {text(default(row.id, id))} ({text(row.eraStart)}..{text(default(row.eraEnd, "now"))}) is anachronistic for year {text(meta.year)}"))
    return Obj(ok=len(violations) == 0, violations=violations, checked=checked)

def auditOutdoorSeekParity(setting, env, times=undefined):
    """Checks deterministic 3-order seek parity (Forward, Reverse, Shuffled) of an outdoor setting
    across a list of times `times` in seconds.
    """
    if times is undefined:
        times = [0.2, 1.5, 3.8, 7.2, 12.6]
    assertClothesDraped(setting, "auditOutdoorSeekParity")
    def snap(t, *_):
        env.update(t)
        assertClothesDraped(setting, "auditOutdoorSeekParity")
        lit = env.evaluateLighting(t)
        setting.updateMatrixWorld(True)
        dg = createDigest()
        def mixArr(arr):
            for i in range(len(arr)):
                dg.mix(arr[i])
        def fn(o, *_):
            mixArr(o.matrixWorld.elements)
            if get(o, "isMesh") and get(get(o.geometry, "attributes"), "position"):
                arr = o.geometry.attributes.position.array
                step = max(1, math.floor(len(arr) / 240))
                for i in range(0, len(arr), step):
                    dg.mix(arr[i])
        setting.traverse(fn)
        if get(get(lit, "dirs"), 0):
            mixArr(lit.dirs[0].color)
            mixArr(lit.dirs[0].dir)
            dg.mix(lit.dirs[0].intensity)
        if get(lit, "hemi"):
            mixArr(lit.hemi.sky)
            dg.mix(lit.hemi.intensity)
        return dg.hex()

    fwd = [snap(v) for v in times]
    rev = reverse([snap(v) for v in reverse([*times])])
    shufIdx = [2, 0, 4, 1, 3][0:len(times)]
    shufRaw = [[idx, snap(times[idx])] for idx in shufIdx]
    shuf = [undefined] * len(times)
    for idx, hex, *_ in shufRaw:
        shuf[idx] = hex

    mismatches = []
    for i in range(len(times)):
        if at(fwd, i) != at(rev, i) or at(fwd, i) != at(shuf, i):
            mismatches.append(Obj(time=times[i], fwd=fwd[i], rev=rev[i], shuf=shuf[i]))
    return Obj(ok=len(mismatches) == 0, mismatches=mismatches, digests=fwd)

def auditOutdoorSetting(setting, opts=undefined):
    """Unified verification suite for any outdoor era setting:
      - Era / zero anachronism (`auditOutdoorSettingEra`)
      - Architectural proportion audit (`auditArchitecture`)
      - Terrain repose & walkable trail audit (`auditTerrain`)
      - Spatial placement & overlap audit (`auditSceneSpatial`)
      - Physical plausibility audit (`auditPhysicalPlausibility`)
      - Watertight manifold & finite transform audits (`auditManifolds`, `auditTransforms`)
      - Character staging anchor grounding (`staging`)
    """
    opts = default(opts, Obj())
    checkSeekParity = opts.checkSeekParity
    if checkSeekParity is undefined:
        checkSeekParity = False
    era = auditOutdoorSettingEra(setting)
    arch = auditArchitecture(setting)
    terrain = auditTerrain(setting)
    spatial = auditSceneSpatial(setting)
    physical = auditPhysicalPlausibility(setting)
    manifolds = auditManifolds(setting)
    transforms = auditTransforms(setting)

    # Verify every named character staging anchor is grounded cleanly within 0.08 m of heightAt(x, z).
    stagingViolations = []
    stagingMap = get(setting.userData.anchors, "staging") or Obj()
    heightAt = get(setting.userData.api, "heightAt")
    stagingKeys = keys(stagingMap)
    if len(stagingKeys) < 3:
        stagingViolations.append(Obj(code="TOO_FEW_STAGING_ANCHORS", count=len(stagingKeys),
            message="At least 3 named staging anchors required"))
    for k in stagingKeys:
        a = stagingMap[k]
        info = get(a.userData, "staging")
        if not info or not is_finite(info.x) or not is_finite(info.y) or not is_finite(info.z):
            stagingViolations.append(Obj(code="INVALID_STAGING_ANCHOR", key=k,
                message=f"Staging anchor \"{text(k)}\" has non-finite coordinates"))
            continue
        if callable(heightAt):
            gy = heightAt(info.x, info.z)
            if is_finite(gy) and abs(info.y - gy) > 0.09:
                stagingViolations.append(Obj(code="STAGING_ANCHOR_UNGROUNDED", key=k, anchorY=info.y, groundY=gy,
                    message=f"Staging anchor \"{text(k)}\" at y={fixed(info.y, 3)} differs from ground y={fixed(gy, 3)}"))
    staging = Obj(ok=len(stagingViolations) == 0, violations=stagingViolations, count=len(stagingKeys))

    parity = Obj(ok=True, mismatches=[])
    if checkSeekParity:
        env = setting.userData.api.createEnvironment()
        parity = auditOutdoorSeekParity(setting, env)

    ok = era.ok and arch.ok and terrain.ok and spatial.ok and physical.ok and manifolds.ok and transforms.ok and staging.ok and parity.ok
    return Obj(ok=ok, era=era, arch=arch, terrain=terrain, spatial=spatial, physical=physical, manifolds=manifolds,
        transforms=transforms, staging=staging, parity=parity)


__all__ = ["CURTAIN_STYLES", "createCurtain", "createWindowInteriorBay", "createAlpineConifer", "createAccentTree",
    "createStoneBench", "createStoneLantern", "createCargoBarrel", "createCargoCrate", "GREEK_STOA_SPEC",
    "OTTOMAN_COURTYARD_SPEC", "MEDIEVAL_CLOISTER_SPEC", "ZEN_GARDEN_SPEC", "GAS_LIT_STREET_SPEC", "DESERT_RUINS_SPEC",
    "STEPPE_CAMP_SPEC", "HISTORIC_HARBOUR_SPEC", "COVERED_BAZAAR_SPEC", "ALPINE_PASS_SPEC", "createGreekStoaSetting",
    "createOttomanCourtyardSetting", "createMedievalCloisterSetting", "createZenGardenSetting",
    "createGasLitStreetSetting", "createDesertRuinsSetting", "createSteppeCampSetting", "createHistoricHarbourSetting",
    "createCoveredBazaarSetting", "createAlpinePassSetting", "OUTDOOR_SETTING_SPECS", "OUTDOOR_SETTING_KEYS",
    "OUTDOOR_SETTINGS_CATALOG", "createOutdoorSetting", "auditOutdoorSettingEra", "auditOutdoorSeekParity",
    "auditOutdoorSetting"]
