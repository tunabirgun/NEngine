# SPDX-License-Identifier: MIT
# Translated from src/core/light_sources.js. Do not edit.
"""NEngine Light Source Library Keyed by Era & Type

Each entry declares correlated colour temperature, flux or luminance, emitter size,
typical mounting height, flicker model, and the signed years it was in use. Every number
carries a basis:
  measured    laboratory or field value reported by the cited source
  compiled    secondary compilation, standard, or period handbook
  derived     calculated here from cited inputs
  design      chosen for the engine; no source claims it
  unverified  looked for and not confirmed; treat as a placeholder

Years are signed (negative = BC). `null` as the end year means still in use. Start years
mark general availability; `yearsBasis` says whether the cited sources state them. End
years are engine choices about when a type stops being an ordinary sight.
"""
from ..js import (Obj, RangeError, at, default, div, fields, filter_with, freeze_data, has_own, is_finite, join, keys,
    merge, nil, same, take, text, undefined)
from .flicker import FLICKER_MODELS
from .photometry import emitterArea, emitterSolidAngle, lumensToCandela, lumensToNits

VALUE_BASES = freeze_data(["measured", "compiled", "derived", "design", "unverified"])

LIGHT_ERAS = freeze_data([freeze_data(Obj({"id": "prehistory", "from": -1000000, "to": -3000})),
    freeze_data(Obj({"id": "antiquity", "from": -3000, "to": 500})), freeze_data(Obj({"id": "medieval", "from": 500,
    "to": 1450})), freeze_data(Obj({"id": "early_modern", "from": 1450, "to": 1780})),
    freeze_data(Obj({"id": "industrial", "from": 1780, "to": 1914})), freeze_data(Obj({"id": "modern", "from": 1914,
    "to": 1980})), freeze_data(Obj({"id": "contemporary", "from": 1980, "to": 2030})),
    freeze_data(Obj({"id": "near_future", "from": 2030, "to": 2150}))])

LIGHT_SOURCE_REFERENCES = freeze_data(Obj(moullou="Moullou, Zerefos, Balafoutis, Topalis & Doulos (2025), archaeological and photometric study of ancient Greek lamps",
    nordhaus="Nordhaus (1994), Do Real Output and Real Wage Measures Capture Reality? The History of Lighting Suggests Not, table 3",
    luckiesh="Luckiesh (1920), Artificial Light: Its Influence upon Civilization",
    shapland="Shapland, Survey of Cast Iron Lamp Posts in Clifton and Hotwells, Bristol, BIAS Journal 41",
    schlyter="Schlyter, Radiometry and photometry in astronomy",
    kyba="Kyba, Mohar & Posch (2017), How bright is moonlight?",
    jensen="Jensen, Durand, Stark, Premoze, Dorsey & Shirley (2001), A Physically-Based Night Sky Model",
    colorTemperature="Encyclopedic compilation, Color temperature (Wikipedia)",
    argand="Encyclopedic compilation, Argand lamp (Wikipedia)",
    kerosene="Encyclopedic compilation, Kerosene lamp (Wikipedia)",
    fluorescent="Encyclopedic compilation, Fluorescent lamp (Wikipedia)",
    sodium="Encyclopedic compilation, Sodium-vapor lamp (Wikipedia)", hid="BuildingGreen, An Overview of HID Lighting",
    neon="Encyclopedic compilation, Neon lighting (Wikipedia)",
    nits="Encyclopedic compilation, Candela per square metre (Wikipedia)",
    led="Encyclopedic compilation, Light-emitting diode (Wikipedia)", engine="Engine design value"))

def val(value, basis, ref="engine"):
    return freeze_data(Obj(value=value, basis=basis, ref=ref))

def deepFreeze(o):
    return freeze_data(o, True)

def source(key, spec=undefined):
    """`spec` layout:
      family, label, years [from, to], kelvin value, kelvinRange [min, max], lumens value,
      lumensRange [min, max], shape, size [width, height] m, mount [min, max] m,
      flicker { class, diameter, draught }, and optional chroma (linear RGB) for sources
      far from the Planckian locus.
    """
    return deepFreeze(Obj(key=key, label=spec.label, family=spec.family, years=spec.years,
        yearsBasis=default(spec.yearsBasis, "compiled"), kelvin=spec.kelvin, kelvinRange=spec.kelvinRange,
        duv=default(spec.duv, 0), chroma=default(spec.chroma, None), lumens=spec.lumens, lumensRange=spec.lumensRange,
        shape=spec.shape, size=spec.size, sizeBasis=default(spec.sizeBasis, "design"), mount=spec.mount,
        mountBasis=default(spec.mountBasis, "design"), flicker=merge(FLICKER_MODELS[spec.flicker["class"]],
        spec.flicker), note=default(spec.note, "")))

LIGHT_SOURCES = freeze_data(Obj(
# Sky sources: flux is meaningless, so illuminance comes from `evalDaylight`.
sun=source("sun", Obj(label="Direct sunlight", family="sky", years=[-1000000, None], kelvin=val(5300, "derived",
    "schlyter"), kelvinRange=[1600, 6000], lumens=None, lumensRange=None, shape="disc", size=[0.0093, 0.0093],
    sizeBasis="derived", mount=[0, 0], flicker=Obj({"class": "steady"}),
    note="Size is the angular diameter in radians (0.53 degrees); colour follows elevation.")), sky=source("sky",
    Obj(label="Skylight", family="sky", years=[-1000000, None], kelvin=val(12000, "compiled", "colorTemperature"),
    kelvinRange=[5500, 27000], lumens=None, lumensRange=None, shape="rect", size=[1, 1], mount=[0, 0],
    flicker=Obj({"class": "steady"}))), moon=source("moon", Obj(label="Moonlight", family="sky", years=[-1000000, None],
    kelvin=val(4900, "design", "jensen"), kelvinRange=[3000, 5800], lumens=None, lumensRange=None, shape="disc",
    size=[0.009, 0.009], sizeBasis="design", mount=[0, 0], flicker=Obj({"class": "steady"}),
    note="Slightly redder than sunlight. Blue moonlight is a perceptual convention applied in grading.")), hearth=source("hearth",
    Obj(label="Hearth fire", family="flame", years=[-400000, None], yearsBasis="unverified", kelvin=val(1850, "design"),
    kelvinRange=[1600, 2100], lumens=val(190, "design"), lumensRange=[20, 600], shape="flame", size=[0.36, 0.42],
    mount=[0.05, 0.6], flicker=Obj({"class": "flame", "diameter": 0.44, "draught": 1}),
    note="Published open-fire efficacy implies about 20 lm for 30 kW; 15 cd is a design value until measured.")), bonfire=source("bonfire",
    Obj(label="Bonfire", family="flame", years=[-400000, None], yearsBasis="unverified", kelvin=val(1850, "design"),
    kelvinRange=[1600, 2100], lumens=val(2400, "design"), lumensRange=[600, 9000], shape="flame", size=[0.8, 1.6],
    mount=[0.3, 1.2], flicker=Obj({"class": "flame", "diameter": 1.0, "draught": 1}),
    note="Flux scales the hearth design value with heat release.")), brazier=source("brazier", Obj(label="Brazier",
    family="flame", years=[-3000, None], yearsBasis="unverified", kelvin=val(1850, "design"), kelvinRange=[1600, 2100],
    lumens=val(125, "design"), lumensRange=[15, 400], shape="flame", size=[0.22, 0.30], mount=[0.3, 1.2],
    flicker=Obj({"class": "flame", "diameter": 0.30, "draught": 1}))), torch=source("torch", Obj(label="Torch",
    family="flame", years=[-10000, None], yearsBasis="unverified", kelvin=val(1900, "design"), kelvinRange=[1600, 2100],
    lumens=val(150, "design"), lumensRange=[40, 500], shape="flame", size=[0.10, 0.26], mount=[1.6, 2.4],
    flicker=Obj({"class": "flame", "diameter": 0.10, "draught": 1}))), ember=source("ember",
    Obj(label="Glowing ember or cigar tip", family="flame", years=[-400000, None], yearsBasis="unverified",
    kelvin=val(1300, "design"), kelvinRange=[1000, 1600], lumens=val(0.05, "design"), lumensRange=[0.001, 3],
    shape="sphere", size=[0.010, 0.010], mount=[0, 1.8], flicker=Obj({"class": "candle", "diameter": 0.010,
    "draught": 0}))), olive_oil_lamp=source("olive_oil_lamp", Obj(label="Olive-oil nozzle lamp, one flax wick",
    family="flame", years=[-1500, None], yearsBasis="unverified", kelvin=val(1850, "measured", "moullou"),
    kelvinRange=[1800, 1900], lumens=val(16.5, "measured", "moullou"), lumensRange=[2, 62], shape="flame", size=[0.012,
    0.030], mount=[0.1, 1.4], flicker=Obj({"class": "candle", "diameter": 0.020,
    "draught": 0.35}))), whale_oil_lamp=source("whale_oil_lamp", Obj(label="Whale-oil lamp", family="flame",
    years=[1700, 1880], yearsBasis="unverified", kelvin=val(1900, "design"), kelvinRange=[1750, 2050], lumens=val(20,
    "design"), lumensRange=[8, 60], shape="flame", size=[0.014, 0.034], mount=[0.4, 1.6],
    flicker=Obj({"class": "candle", "diameter": 0.018, "draught": 0.2}),
    note="Efficacy 0.135 lm/W is compiled; the flux per lamp is a design value.")), argand_lamp=source("argand_lamp",
    Obj(label="Argand lamp", family="flame", years=[1784, 1890], kelvin=val(2000, "design"), kelvinRange=[1850, 2150],
    lumens=val(100, "derived", "argand"), lumensRange=[50, 130], shape="flame", size=[0.022, 0.045], mount=[0.5, 2.0],
    flicker=Obj({"class": "candle", "diameter": 0.022, "draught": 0.08}),
    note="6 to 10 cd compiled; flux assumes an isotropic flame.")), kerosene_lamp=source("kerosene_lamp",
    Obj(label="Flat-wick kerosene lamp", family="flame", years=[1853, None], kelvin=val(1950, "design"),
    kelvinRange=[1800, 2100], lumens=val(88, "compiled", "kerosene"), lumensRange=[8, 260], shape="flame", size=[0.016,
    0.040], mount=[0.4, 2.2], flicker=Obj({"class": "candle", "diameter": 0.016,
    "draught": 0.08}))), rushlight=source("rushlight", Obj(label="Rushlight", family="flame", years=[-500, 1900],
    yearsBasis="unverified", kelvin=val(1850, "unverified"), kelvinRange=[1700, 1950], lumens=val(6, "unverified"),
    lumensRange=[2, 12], shape="flame", size=[0.006, 0.020], mount=[0.3, 1.4], flicker=Obj({"class": "candle",
    "diameter": 0.010, "draught": 0.3}))), tallow_candle=source("tallow_candle", Obj(label="Tallow candle",
    family="flame", years=[-500, 1900], yearsBasis="unverified", kelvin=val(1850, "compiled", "colorTemperature"),
    kelvinRange=[1750, 1950], lumens=val(10, "derived", "nordhaus"), lumensRange=[6, 14], shape="flame", size=[0.008,
    0.024], mount=[0.1, 1.8], flicker=Obj({"class": "candle", "diameter": 0.012,
    "draught": 0.15}))), beeswax_candle=source("beeswax_candle", Obj(label="Beeswax or spermaceti candle",
    family="flame", years=[-500, None], yearsBasis="unverified", kelvin=val(1850, "compiled", "colorTemperature"),
    kelvinRange=[1800, 1950], lumens=val(13, "compiled", "nordhaus"), lumensRange=[10, 16], shape="flame", size=[0.008,
    0.024], mount=[0.1, 6.0], flicker=Obj({"class": "candle", "diameter": 0.012,
    "draught": 0.05}))), gas_flame=source("gas_flame", Obj(label="Open gas burner", family="gas", years=[1806, 1920],
    kelvin=val(2150, "design"), kelvinRange=[1900, 2400], lumens=val(201, "derived", "shapland"), lumensRange=[25, 260],
    shape="flame", size=[0.045, 0.055], mount=[1.6, 3.2], mountBasis="compiled", flicker=Obj({"class": "gas",
    "diameter": 0.040, "draught": 0.3}),
    note="A 16 candle-power burner was the typical street light; posts stood 8 to 10 feet.")), gas_mantle=source("gas_mantle",
    Obj(label="Incandescent gas mantle", family="gas", years=[1890, None], kelvin=val(2850, "unverified"),
    kelvinRange=[2400, 4000], lumens=val(1608, "derived", "shapland"), lumensRange=[300, 2000], shape="sphere",
    size=[0.025, 0.060], mount=[1.6, 3.2], flicker=Obj({"class": "gas", "diameter": 0.040, "draught": 0.05}),
    note="Compiled as eight times the open burner. No agreed colour temperature exists.")), limelight=source("limelight",
    Obj(label="Limelight", family="gas", years=[1837, 1910], kelvin=val(3000, "unverified"), kelvinRange=[2600, 3500],
    lumens=val(942, "derived", "luckiesh"), lumensRange=[628, 1257], shape="disc", size=[0.015, 0.015], mount=[2.0,
    8.0], flicker=Obj({"class": "gas", "diameter": 0.015, "draught": 0.1}),
    note="200 to 400 candle-power compiled; a flat lime face gives flux = pi * I.")), carbon_arc=source("carbon_arc",
    Obj(label="Open carbon arc", family="arc", years=[1876, 1950], kelvin=val(5000, "unverified"), kelvinRange=[3800,
    6500], lumens=val(3000, "derived", "luckiesh"), lumensRange=[2000, 15000], shape="point", size=[0.010, 0.010],
    mount=[5.0, 45.0], flicker=Obj({"class": "arc", "draught": 1}),
    note="500 W at 4 to 8 lm/W; street lamps peaked near 1,200 candle-power at 45 degrees.")), carbon_filament=source("carbon_filament",
    Obj(label="Carbon-filament lamp", family="incandescent", years=[1880, 1920], kelvin=val(2100, "design"),
    kelvinRange=[1800, 2300], lumens=val(176, "compiled", "luckiesh"), lumensRange=[60, 400], shape="sphere",
    size=[0.050, 0.060], mount=[0.5, 3.5], flicker=Obj({"class": "steady"}),
    note="Average lamp sold in 1907: 53 W at 3.33 lm/W.")), tungsten=source("tungsten",
    Obj(label="Tungsten incandescent lamp", family="incandescent", years=[1907, None], yearsBasis="unverified",
    kelvin=val(2700, "compiled", "colorTemperature"), kelvinRange=[2300, 3000], lumens=val(800, "derived",
    "colorTemperature"), lumensRange=[40, 2600], shape="sphere", size=[0.060, 0.060], mount=[0.4, 3.5],
    flicker=Obj({"class": "steady"}))), halogen=source("halogen", Obj(label="Tungsten-halogen lamp",
    family="incandescent", years=[1959, None], yearsBasis="unverified", kelvin=val(3000, "compiled", "fluorescent"),
    kelvinRange=[2800, 3400], lumens=val(1000, "design"), lumensRange=[200, 25000], shape="cone", size=[0.050, 0.050],
    mount=[1.8, 6.0], flicker=Obj({"class": "steady"}))), fluorescent=source("fluorescent",
    Obj(label="Fluorescent tube, cool white", family="discharge", years=[1938, None], kelvin=val(4100, "compiled",
    "fluorescent"), kelvinRange=[2700, 6500], duv=0.004, lumens=val(2800, "derived", "fluorescent"), lumensRange=[200,
    6000], shape="tube", size=[1.200, 0.026], mount=[2.2, 5.0], flicker=Obj({"class": "tube"}),
    note="100 or 120 Hz on magnetic ballasts cannot be sampled at 60 fps and renders as steady.")), sodium_low=source("sodium_low",
    Obj(label="Low-pressure sodium lamp", family="discharge", years=[1932, None], kelvin=val(1700, "compiled",
    "colorTemperature"), kelvinRange=[1650, 1850], chroma=[1, 0.42, 0.0], lumens=val(13500, "derived", "sodium"),
    lumensRange=[1800, 33000], shape="tube", size=[0.500, 0.065], mount=[5.0, 12.0], flicker=Obj({"class": "tube"}),
    note="A single 589 nm line: no colour rendering at all.")), sodium_high=source("sodium_high",
    Obj(label="High-pressure sodium lamp", family="discharge", years=[1965, None], kelvin=val(2000, "compiled",
    "moullou"), kelvinRange=[1950, 2250], lumens=val(10000, "derived", "sodium"), lumensRange=[3000, 50000],
    shape="sphere", size=[0.080, 0.080], mount=[4.0, 12.0], flicker=Obj({"class": "tube"}))), mercury=source("mercury",
    Obj(label="Mercury-vapour street lamp", family="discharge", years=[1932, None], yearsBasis="unverified",
    kelvin=val(5700, "unverified"), kelvinRange=[3900, 7000], duv=0.018, lumens=val(6000, "derived", "hid"),
    lumensRange=[1500, 25000], shape="sphere", size=[0.090, 0.140], mount=[4.0, 12.0], flicker=Obj({"class": "tube"}),
    note="20 to 60 lm/W compiled. The green-blue cast is a design offset from the locus.")), neon=source("neon",
    Obj(label="Neon sign tube", family="discharge", years=[1910, None], kelvin=val(1600, "unverified"),
    kelvinRange=[1000, 2000], chroma=[1, 0.115, 0.03], lumens=val(300, "unverified"), lumensRange=[40, 2000],
    shape="tube", size=[1.000, 0.012], mount=[1.5, 8.0], flicker=Obj({"class": "tube"}),
    note="Red-orange line source; the colour temperature is only a slot filler.")), crt_screen=source("crt_screen",
    Obj(label="Cathode-ray tube screen", family="screen", years=[1936, 2010], yearsBasis="unverified", kelvin=val(9300,
    "compiled", "colorTemperature"), kelvinRange=[6000, 9500], lumens=val(19, "derived", "nits"), lumensRange=[4, 240],
    shape="rect", size=[0.320, 0.240], mount=[0.7, 1.4], flicker=Obj({"class": "raster"}),
    note="80 cd/m2 over a 16-inch phosphor face; range spans 8-inch portables to 27-inch colour tubes.")), crt_green=source("crt_green",
    Obj(label="Green phosphor terminal", family="screen", years=[1965, 1995], yearsBasis="unverified", kelvin=val(6500,
    "design"), kelvinRange=[6000, 9500], chroma=[0.16, 1, 0.24], lumens=val(6, "design"), lumensRange=[1, 30],
    shape="rect", size=[0.240, 0.180], mount=[0.7, 1.4],
    flicker=Obj({"class": "raster"}))), flat_panel=source("flat_panel", Obj(label="LCD or OLED flat panel",
    family="screen", years=[1990, None], yearsBasis="unverified", kelvin=val(6500, "compiled", "colorTemperature"),
    kelvinRange=[5000, 9500], lumens=val(96, "derived", "nits"), lumensRange=[3, 3000], shape="rect", size=[0.600,
    0.340], mount=[0.7, 1.6], flicker=Obj({"class": "raster"}),
    note="150 cd/m2 over a 0.60 by 0.34 m panel; range spans early notebook panels to 65-inch OLED sets.")), handheld_screen=source("handheld_screen",
    Obj(label="Handheld phone or tablet screen", family="screen", years=[1995, None], yearsBasis="unverified",
    kelvin=val(6500, "compiled", "colorTemperature"), kelvinRange=[5000, 9500], lumens=val(6, "derived", "nits"),
    lumensRange=[0.02, 80], shape="rect", size=[0.068, 0.146], mount=[0.6, 1.6], flicker=Obj({"class": "raster"}),
    note="Backlit or emissive pocket phone and tablet display; range covers monochrome bar phones to modern tablets.")), projection_screen=source("projection_screen",
    Obj(label="Reflected projection screen", family="screen", years=[1895, None], yearsBasis="unverified",
    kelvin=val(5500, "compiled", "colorTemperature"), kelvinRange=[3200, 6500], lumens=val(120, "derived", "nits"),
    lumensRange=[15, 12000], shape="rect", size=[1.27, 0.95], mount=[0.5, 6.0], flicker=Obj({"class": "raster"}),
    note="Reflected flux from a projected picture (30 to 48 cd/m2 across home and theatre screens).")), led_warm=source("led_warm",
    Obj(label="Warm white LED lamp", family="led", years=[2008, None], yearsBasis="unverified", kelvin=val(2700,
    "compiled", "led"), kelvinRange=[2200, 3500], lumens=val(806, "design"), lumensRange=[50, 4000], shape="sphere",
    size=[0.060, 0.060], mount=[0.4, 6.0], flicker=Obj({"class": "steady"}))), led_cool=source("led_cool",
    Obj(label="Cool white LED luminaire", family="led", years=[2005, None], yearsBasis="unverified", kelvin=val(4000,
    "compiled", "led"), kelvinRange=[3500, 6500], lumens=val(4000, "design"), lumensRange=[100, 30000], shape="rect",
    size=[0.600, 0.600], mount=[2.2, 12.0], flicker=Obj({"class": "steady"})))))

LIGHT_SOURCE_KEYS = freeze_data(keys(LIGHT_SOURCES))

def resolveLightSource(key):
    """Returns the library entry for `key`; throws `RangeError` with the valid keys otherwise."""
    if not isinstance(key, str) or not has_own(LIGHT_SOURCES, key):
        raise RangeError(f"resolveLightSource: unknown source \"{text(key)}\" (expected one of: {join(LIGHT_SOURCE_KEYS, ", ")})")
    return LIGHT_SOURCES[key]

def isSourceAvailable(key, year):
    """True when the source type was in use in signed `year`."""
    if not is_finite(year):
        raise RangeError("isSourceAvailable: year must be finite")
    from_, to = take(resolveLightSource(key).years, 2)
    return year >= from_ and (to is None or year <= to)

def lightEraOf(year):
    """Era record containing signed `year`."""
    if not is_finite(year):
        raise RangeError("lightEraOf: year must be finite")
    for era in LIGHT_ERAS:
        if year >= era["from"] and year < era.to:
            return era
    return LIGHT_ERAS[0] if year < LIGHT_ERAS[0]["from"] else LIGHT_ERAS[len(LIGHT_ERAS) - 1]

def listLightSources(opts=undefined):
    """Source keys filtered by signed `year`, `era` id, and/or `family`, in library order."""
    year, era, family = fields(opts, year=None, era=None, family=None)
    span = None
    if era is not None:
        span = next((e for e in LIGHT_ERAS if same(e.id, era)), undefined)
        if not span:
            raise RangeError(f"listLightSources: unknown era \"{text(era)}\" (expected {join([e.id for e in LIGHT_ERAS], ", ")})")
    def fn(key):
        s = LIGHT_SOURCES[key]
        if family is not None and s.family != family:
            return False
        if year is not None and not isSourceAvailable(key, year):
            return False
        if span and not (s.years[0] < span.to and (at(s.years, 1) is None or s.years[1] >= span["from"])):
            return False
        return True
    return filter_with(LIGHT_SOURCE_KEYS, fn)

def sourcePhotometry(key, opts=undefined):
    """Full photometric description of a source at a given flux:
    `{ lumens, candela, nits, area, solidAngle, shape, size }`.
    """
    lumens, size, halfAngle, count = fields(opts, lumens=undefined, size=undefined, halfAngle=undefined, count=1)
    src = resolveLightSource(key)
    if not src.lumens:
        raise RangeError(f"sourcePhotometry: \"{text(key)}\" is a sky source; use evalDaylight for its illuminance")
    flux = src.lumens.value if nil(lumens) else lumens
    w, h = take(src.size if nil(size) else size, 2)
    area = emitterArea(src.shape, w, h)
    solidAngle = emitterSolidAngle(src.shape, halfAngle)
    return Obj(lumens=flux * count, candela=lumensToCandela(flux * count, solidAngle), 
# A flat face radiates pi * L * A; a volume shows its projected area to every side.
nits=lumensToNits(flux, area) if src.shape == "rect" or src.shape == "disc" else div(lumensToCandela(flux, solidAngle),
    area), area=area, solidAngle=solidAngle, shape=src.shape, size=[w, h])

