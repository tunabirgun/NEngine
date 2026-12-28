# SPDX-License-Identifier: MIT
# Translated from src/library/settings_indoor.js. Do not edit.
"""NEngine Reusable High-Detail Indoor Era Settings Catalog (1:1 Metres, Y-up)

Ten historically grounded, richly detailed indoor settings spanning 60 AD to 1985 AD,
composed through `composeShell()` + `arch_kit` and dressed with NEngine's operable doors
and windows (`fitOpening`), stained glass light projections (`createGlassLight`), wind-swaying
drapery (`createDrape`), historical seating & tables, museum-measured vessels & stem
arrangements, era-accurate hanging lights with compound-pendulum swing & candle holders,
written media, screens & devices, dispersion water, flickering hearth/brazier fires,
overhead power mechanisms, and dust/vapor atmospheres.

Every factory `(K, parent, opts)` returns a composed shell carrying:
  userData.info.dressing         `{ placed: [{ id, family, variant }], slots: [...] }`
  userData.info.lightingPresets  `{ <name>: <createPhysicalLighting-compatible spec> }`
  userData.info.views            `[{ id, target, halfHeight, azimuth, elevation }]`
  userData.info.acoustics        `{ space: 'indoor', volume, surfaces, openings, typicalSources }`
  userData.info.staging          `{ seats, standing, walkPath }`
  userData.api.setLighting(name)
  userData.api.fillSlot(id, object)
  userData.api.setTime(t, opts)
  userData.api.setWind(windField)
  userData.api.setWeather(weather)
  userData.api.createLighting(name, opts)
"""
from ..js import (Obj, RangeError, at, fields, filter_with, freeze_data, includes, join, keys, number, text, undefined,
    values)
from .indoor.ancient_medieval import (createRomanAtriumSetting, createMedievalScriptoriumSetting,
    createGothicNaveBaySetting)
from .indoor.early_modern import (createRenaissanceStudioloSetting, createOttomanMedreseSetting,
    createJapaneseWashitsuSetting)
from .indoor.industrial_modern import (createEnlightenmentSalonSetting, createLineShaftFactorySetting,
    createModernistPavilionSetting, createComputerLab1980sSetting)
from .indoor.common import ALL_VARIANT_ROWS, resolveVariantRow, auditSettingEra

# Frozen factory catalog registered with NEngine catalog routing (`library/indoor_settings/*`).
INDOOR_SETTINGS_CATALOG = freeze_data(Obj(createRomanAtriumSetting=createRomanAtriumSetting,
    createMedievalScriptoriumSetting=createMedievalScriptoriumSetting,
    createGothicNaveBaySetting=createGothicNaveBaySetting,
    createRenaissanceStudioloSetting=createRenaissanceStudioloSetting,
    createOttomanMedreseSetting=createOttomanMedreseSetting,
    createJapaneseWashitsuSetting=createJapaneseWashitsuSetting,
    createEnlightenmentSalonSetting=createEnlightenmentSalonSetting,
    createLineShaftFactorySetting=createLineShaftFactorySetting,
    createModernistPavilionSetting=createModernistPavilionSetting,
    createComputerLab1980sSetting=createComputerLab1980sSetting))

# Ordered setting identifiers paired with era metadata and factory names.
INDOOR_SETTINGS_META = freeze_data(Obj(roman_atrium=freeze_data(Obj(id="roman_atrium", label="Roman Atrium (Domus)",
    factory="createRomanAtriumSetting", era=freeze_data([-100, 200]), year=60, culture=freeze_data(["roman"]),
    style="tuscan", space="indoor")), medieval_scriptorium=freeze_data(Obj(id="medieval_scriptorium",
    label="Medieval Monastic Scriptorium", factory="createMedievalScriptoriumSetting", era=freeze_data([1300, 1480]),
    year=1420, culture=freeze_data(["western_european"]), style="gothic", space="indoor")),
    gothic_nave_bay=freeze_data(Obj(id="gothic_nave_bay", label="Gothic Cathedral Nave Bay",
    factory="createGothicNaveBaySetting", era=freeze_data([1300, 1500]), year=1440,
    culture=freeze_data(["western_european"]), style="gothic", space="indoor")),
    renaissance_studiolo=freeze_data(Obj(id="renaissance_studiolo", label="Renaissance Studiolo",
    factory="createRenaissanceStudioloSetting", era=freeze_data([1480, 1560]), year=1550,
    culture=freeze_data(["italian"]), style="renaissance", space="indoor")),
    ottoman_medrese=freeze_data(Obj(id="ottoman_medrese", label="Ottoman Medrese Cell & Arcade",
    factory="createOttomanMedreseSetting", era=freeze_data([1530, 1700]), year=1600, culture=freeze_data(["ottoman",
    "islamic"]), style="ottoman", space="indoor")), japanese_washitsu=freeze_data(Obj(id="japanese_washitsu",
    label="Japanese Washitsu & Engawa", factory="createJapaneseWashitsuSetting", era=freeze_data([1951, 2020]),
    year=1965, culture=freeze_data(["japanese"]), style="shoin", space="indoor")),
    enlightenment_salon=freeze_data(Obj(id="enlightenment_salon", label="18th-Century Enlightenment Salon",
    factory="createEnlightenmentSalonSetting", era=freeze_data([1760, 1800]), year=1780, culture=freeze_data(["french",
    "western_european"]), style="rococo", space="indoor")), line_shaft_factory=freeze_data(Obj(id="line_shaft_factory",
    label="Line-Shaft Factory Floor", factory="createLineShaftFactorySetting", era=freeze_data([1890, 1915]), year=1910,
    culture=freeze_data(["british", "american"]), style="industrial", space="indoor")),
    modernist_pavilion=freeze_data(Obj(id="modernist_pavilion", label="Mid-Century Modernist Pavilion",
    factory="createModernistPavilionSetting", era=freeze_data([1958, 1972]), year=1962, culture=freeze_data(["american",
    "international"]), style="mid_century", space="indoor")),
    computer_lab_1980s=freeze_data(Obj(id="computer_lab_1980s", label="1980s Computer Lab",
    factory="createComputerLab1980sSetting", era=freeze_data([1983, 1989]), year=1985, culture=freeze_data(["american",
    "international"]), style="high_tech", space="indoor"))))

# Canonical ordered list of all 10 indoor era setting ids.
INDOOR_SETTINGS_KEYS = freeze_data(keys(INDOOR_SETTINGS_META))

def createIndoorSetting(K, parent, id, opts=undefined):
    """Builds any indoor era setting by its canonical id (e.g. `'roman_atrium'`)."""
    if opts is undefined:
        opts = Obj()
    row = at(INDOOR_SETTINGS_META, id)
    if not row:
        raise RangeError(f"createIndoorSetting: unknown setting \"{text(id)}\" (expected {join(INDOOR_SETTINGS_KEYS, ", ")})")
    return INDOOR_SETTINGS_CATALOG[row.factory](K, parent, opts)

def queryIndoorSettings(opts=undefined):
    """Filters `INDOOR_SETTINGS_META` by `year`, `culture`, or `style`."""
    year, culture, style = fields(opts, year=None, culture=None, style=None)
    def fn(row):
        if year is not None and (number(year) < row.era[0] or at(row.era, 1) is not None and number(year) > row.era[1]):
            return False
        if culture is not None and not includes(row.culture, culture):
            return False
        if style is not None and row.style != style:
            return False
        return True
    return filter_with(values(INDOOR_SETTINGS_META), fn)

