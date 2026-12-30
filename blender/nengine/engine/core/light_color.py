# SPDX-License-Identifier: MIT
# Translated from src/core/light_color.js. Do not edit.
"""NEngine Light Colour: Duv, White Balance, Filters & OKLCH Light Schemes

Extends the Kelvin and OKLCH palettes with the controls a lighting crew actually uses:
  - chromaticity from correlated colour temperature plus Duv (green or magenta offset),
    on the Planckian locus or the CIE daylight locus
  - camera white balance with partial adaptation, so a 1,850 K flame photographed at
    3,200 K reads warm instead of monochrome orange
  - filters stored as mired shift plus transmission (shifts add; Rosco 2009, Filter Facts)
  - complementary, split, analogous, mixed-temperature, and monochrome light schemes at
    controlled OKLCH lightness and chroma
  - a constrained mode that keeps any colour inside the house look: warm key family,
    one restrained accent, near-neutral elsewhere
  - named schemes built from real sources and filters, at three strengths with a stated
    chroma and lightness budget for key, fill, rim, and ambient light

Colours are linear Rec.709 triples with the largest channel at 1 unless noted.
"""
import math
from ..js import (Map, Obj, RangeError, assign, at as js_at, concat, default, div, entries as js_entries, every, fields,
    freeze_data, from_entries, get, has_own, is_finite, is_number, is_object, join, keys, merge, nil, omit, rem, take,
    text, truthy, undefined)
from . import lighting_rig as _lighting_rig
from . import lighting_palettes as _lighting_palettes
from .math import clamp
from ..themes.index import (hexToLinear, hexToOklch, linearToOklab, oklabToLinear, oklabToOklch, oklchToOklab)
from .env import resolveTheme
from .light_sources import resolveLightSource

RGB_TO_XYZ = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.072175, 0.0193339, 0.119192, 0.9503041]
XYZ_TO_RGB = [3.2404542, -1.5371385, -0.4985314, -0.969266, 1.8760108, 0.041556, 0.0556434, -0.2040259, 1.0572252]

def mul3(m=undefined, r=undefined, g=undefined, b=undefined):
    return [m[0] * r + m[1] * g + m[2] * b, m[3] * r + m[4] * g + m[5] * b, m[6] * r + m[7] * g + m[8] * b]

def linearLuminance(c):
    """Relative luminance of a linear Rec.709 triple."""
    return 0.2126729 * c[0] + 0.7151522 * c[1] + 0.072175 * c[2]

def toColor(value, fn):
    if isinstance(value, str):
        return hexToLinear(value)
    if isinstance(value, list) and len(value) >= 3 and every(value, is_finite):
        return [value[0], value[1], value[2]]
    raise RangeError(f"{text(fn)}: colour must be a hex string or a finite linear RGB triple")

def peakNormalize(c):
    """Scales a triple so its largest channel is 1; black stays black."""
    peak = max(c[0], c[1], c[2], 0)
    if peak <= 1e-9:
        return [0, 0, 0]
    return [div(max(0, c[0]), peak), div(max(0, c[1]), peak), div(max(0, c[2]), peak)]

def assertKelvin(kelvin, fn):
    if not is_number(kelvin) or not is_finite(kelvin) or kelvin < 1000 or kelvin > 25000:
        raise RangeError(f"{text(fn)}: kelvin must be finite within [1000, 25000] (got {text(kelvin)})")

def rgbToUv(c):
    X, Y, Z = take(mul3(RGB_TO_XYZ, c[0], c[1], c[2]), 3)
    d = max(1e-9, X + 15 * Y + 3 * Z)
    return [4 * X / d, 6 * Y / d]

def uvToRgb(u, v):
    d = 2 * u - 8 * v + 4
    x = div(3 * u, d)
    y = div(2 * v, d)
    return mul3(XYZ_TO_RGB, div(x, y), 1, div(1 - x - y, y))

def daylightLinear(kelvin):
    """CIE daylight-locus chromaticity as linear RGB, valid from 4,000 K to 25,000 K."""
    t = div(1000, kelvin)
    x = 0.244063 + 0.09911 * t + 2.9678 * t * t - 4.607 * t * t * t if kelvin <= 7000 else 0.23704 + 0.24748 * t + 1.9018 * t * t - 2.0064 * t * t * t
    y = -3 * x * x + 2.87 * x - 0.275
    return mul3(XYZ_TO_RGB, div(x, y), 1, div(1 - x - y, y))

def chromaticityToLinear(opts=undefined):
    """Chromaticity to linear RGB.
      locus: 'planck' | 'daylight' (4,000 K and above); duv: signed CIE 1960 distance from the
      locus, positive toward green, negative toward magenta, within +/- 0.05.
    """
    kelvin, duv, locus = fields(opts, kelvin=undefined, duv=0, locus="planck")
    fn = "chromaticityToLinear"
    assertKelvin(kelvin, fn)
    if not is_finite(duv) or abs(duv) > 0.05:
        raise RangeError(f"{fn}: duv must be within [-0.05, 0.05] (got {text(duv)})")
    if locus != "planck" and locus != "daylight":
        raise RangeError(f"{fn}: locus must be \"planck\" or \"daylight\" (got \"{text(locus)}\")")
    def at(k=undefined, *_):
        return daylightLinear(k) if locus == "daylight" and k >= 4000 else _lighting_palettes.kelvinToLinear(k)
    base = at(kelvin)
    if duv == 0:
        return peakNormalize(base)
    u, v = take(rgbToUv(base), 2)
    lo = rgbToUv(at(max(1000, kelvin * 0.98)))
    hi = rgbToUv(at(min(25000, kelvin * 1.02)))
    du = hi[0] - lo[0]
    dv = hi[1] - lo[1]
    len_ = got if truthy(got := math.hypot(du, dv)) else 1
    # Normal pointing toward larger v, the green side of the locus.
    nu = -dv / len_
    nv = du / len_
    if nv < 0:
        nu = -nu
        nv = -nv
    return peakNormalize(uvToRgb(u + nu * duv, v + nv * duv))

# Bradford cone response for chromatic adaptation.
BRADFORD = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296]
BRADFORD_INV = [0.9869929, -0.1470543, 0.1599627, 0.4323053, 0.5183603, 0.0492912, -0.0085287, 0.0400428, 0.9684867]

def whiteBalance(color, whiteKelvin, degree=undefined):
    """Re-expresses a light colour as seen by a camera balanced for `whiteKelvin`.
    `degree` 0 leaves the colour alone; 1 makes a `whiteKelvin` source neutral.
    Luminance is preserved so photometric intensity stays valid.
    """
    if degree is undefined:
        degree = 1
    fn = "whiteBalance"
    assertKelvin(whiteKelvin, fn)
    if not (degree >= 0 and degree <= 1):
        raise RangeError(f"{fn}: degree must be in [0, 1]")
    c = toColor(color, fn)
    if degree == 0:
        return c
    white = _lighting_palettes.kelvinToLinear(whiteKelvin)
    wy = linearLuminance(white)
    src = mul3(BRADFORD, *mul3(RGB_TO_XYZ, div(white[0], wy), div(white[1], wy), div(white[2], wy)))
    dst = mul3(BRADFORD, 0.95047, 1, 1.08883)
    cone = mul3(BRADFORD, *mul3(RGB_TO_XYZ, c[0], c[1], c[2]))
    for i in range(3):
        cone[i] *= 1 + degree * (dst[i] / max(1e-6, src[i]) - 1)
    out = [max(0, v) for v in mul3(XYZ_TO_RGB, *mul3(BRADFORD_INV, cone[0], cone[1], cone[2]))]
    y0 = linearLuminance(c)
    y1 = linearLuminance(out)
    s = y0 / y1 if y1 > 1e-9 else 0
    return [out[0] * s, out[1] * s, out[2] * s]

# ── Filters ─────────────────────────────────────────────────────────────────
def conversion(label, mired, transmission, reference):
    return freeze_data(Obj(label=label, kind="conversion", mired=mired, transmission=transmission, reference=reference,
        basis="compiled"))

def effect(label, hex, transmission):
    return freeze_data(Obj(label=label, kind="effect", hex=hex, transmission=transmission, basis="design"))

# Conversion filters carry published mired shifts and transmissions; `reference` is the
# source temperature the shift was specified for. Effect filters are design values.
GELS = freeze_data(Obj(cto_full=conversion("Full CTO", 167, 0.47, 5500),
    cto_three_quarter=conversion("Three-quarter CTO", 131, 0.58, 5500), cto_half=conversion("Half CTO", 81, 0.73, 5500),
    ctb_double=conversion("Double CTB", -260, 0.10, 2800), ctb_full=conversion("Full CTB", -131, 0.36, 3200),
    ctb_three_quarter=conversion("Three-quarter CTB", -100, 0.41, 3200), ctb_half=conversion("Half CTB", -68, 0.52,
    3200), ctb_quarter=conversion("Quarter CTB", -30, 0.74, 3200), ctb_eighth=conversion("Eighth CTB", -12, 0.81, 3200),
    steel_blue=effect("Steel blue", "#9FC0E0", 0.45), moonlight=effect("Moonlight blue", "#8FB2E6", 0.35),
    deep_amber=effect("Deep amber", "#FFA64D", 0.50), rose=effect("Rose", "#FFB3BE", 0.55),
    sea_green=effect("Sea green", "#9FE0C8", 0.50), lavender=effect("Lavender", "#C4B4F0", 0.40)))

def kelvinToMired(kelvin):
    return div(1e6, kelvin)

def miredToKelvin(mired):
    return div(1e6, mired)

def shiftKelvin(kelvin, mired):
    """Temperature of `kelvin` after a mired shift, clamped to the supported range."""
    assertKelvin(kelvin, "shiftKelvin")
    if not is_finite(mired):
        raise RangeError("shiftKelvin: mired must be finite")
    return clamp(1e6 / max(40, div(1e6, kelvin) + mired), 1000, 25000)

GEL_RGB = Map()

def gelTransmittance(id):
    t = GEL_RGB.get(id)
    if truthy(t):
        return t
    if not isinstance(id, str) or not has_own(GELS, id):
        raise RangeError(f"applyGel: unknown filter \"{text(id)}\" (expected one of: {join(keys(GELS), ", ")})")
    gel = GELS[id]
    if gel.kind == "conversion":
        from_ = _lighting_palettes.kelvinToLinear(gel.reference)
        to = _lighting_palettes.kelvinToLinear(shiftKelvin(gel.reference, gel.mired))
        t = [div(to[0], from_[0]), div(to[1], from_[1]), div(to[2], from_[2])]
        scale = div(gel.transmission * linearLuminance(from_), linearLuminance([from_[0] * t[0], from_[1] * t[1],
            from_[2] * t[2]]))
        t = [t[0] * scale, t[1] * scale, t[2] * scale]
    else:
        c = hexToLinear(gel.hex)
        scale = div(gel.transmission, linearLuminance(c))
        t = [c[0] * scale, c[1] * scale, c[2] * scale]
    t = freeze_data(t)
    GEL_RGB.set(id, t)
    return t

def applyGel(color, gels, strength=1):
    """Passes a light colour through one filter or a stack. Returns
    `{ color, transmission }`: a peak-normalised colour and the luminous transmission to
    multiply into the source's flux. `strength` 0..1 models a partial or faded filter.
    """
    c = toColor(color, "applyGel")
    if not (strength >= 0 and strength <= 1):
        raise RangeError("applyGel: strength must be in [0, 1]")
    list_ = gels if isinstance(gels, list) else [gels]
    y0 = linearLuminance(c)
    out = [c[0], c[1], c[2]]
    for id in list_:
        t = gelTransmittance(id)
        for i in range(3):
            out[i] *= 1 + strength * (t[i] - 1)
    return Obj(color=peakNormalize(out), transmission=linearLuminance(out) / y0 if y0 > 1e-9 else 0)

def mixLightColors(entries):
    """Flux-weighted mix of several sources lighting one surface: `[{ color, weight }]`."""
    if not isinstance(entries, list) or not len(entries):
        raise RangeError("mixLightColors: expected a non-empty array")
    out = [0, 0, 0]
    for item in entries:
        color, weight = fields(item, color=undefined, weight=1)
        c = toColor(color, "mixLightColors")
        y = linearLuminance(c)
        if y <= 1e-9 or not weight >= 0:
            continue
        for i in range(3):
            out[i] += div(c[i], y) * weight
    return peakNormalize(out)

# ── Constrained House Look ──────────────────────────────────────────────────
# OKLCH envelope measured over the built-in moods; hues in degrees, chroma caps absolute.
# The caps fade over `feather` degrees on the [lower, upper] hue side. The warm family fades
# slowly toward red, so a filter sweep does not lurch, and faster toward green.
HOUSE_LIGHT_ENVELOPE = freeze_data(Obj(warm=freeze_data(Obj(hue=71, halfWidth=18, feather=freeze_data([52, 30]),
    chroma=0.140)), accent=freeze_data(Obj(halfWidth=14, feather=freeze_data([36, 36]), chroma=0.078)),
    neutralChroma=0.045, accentFluxShare=0.35))

def hueWindow(h, centre, half, feather):
    signed = rem(h - centre + 540, 360) - 180
    d = abs(signed)
    if d <= half:
        return 1
    u = clamp(div(d - half, feather[0 if signed < 0 else 1]))
    return 1 - u * u * (3 - 2 * u)

def houseChromaLimit(h, theme=undefined):
    """Largest chroma the house look allows at OKLCH hue `h` for the given theme."""
    if theme is undefined:
        theme = undefined
    env = HOUSE_LIGHT_ENVELOPE
    accentHue = hexToOklch(resolveTheme(theme).palette.accent)[2]
    warm = hueWindow(h, env.warm.hue, env.warm.halfWidth, env.warm.feather)
    cool = hueWindow(h, accentHue, env.accent.halfWidth, env.accent.feather)
    return env.neutralChroma + max(warm * (env.warm.chroma - env.neutralChroma),
        cool * (env.accent.chroma - env.neutralChroma))

BUDGET_TOLERANCE = 0.006

def budget(chroma, lightness):
    return freeze_data(Obj(chroma=chroma, lightness=lightness))

# Hue strengths. Each role has an OKLCH budget: `chroma` caps the light's colour and
# `lightness` scales its level relative to the authored light (its cube scales luminance;
# a rim is measured against the key). A colour may always use the house envelope, so a
# stronger setting never mutes a warm key. `restrained` is the house default: its zero caps
# leave the envelope alone and its unit lightness keeps every authored level.
LIGHT_STRENGTHS = freeze_data(Obj(restrained=freeze_data(Obj(key=budget(0, 1), fill=budget(0, 1), rim=budget(0, 0.55),
    ambient=budget(0, 1), practical=budget(0, 1))), moderate=freeze_data(Obj(key=budget(0.15, 1), fill=budget(0.15,
    1.14), rim=budget(0.16, 0.78), ambient=budget(0.13, 1.06), practical=budget(0.155, 1))),
    vivid=freeze_data(Obj(key=budget(0.21, 1), fill=budget(0.21, 1.28), rim=budget(0.22, 0.95), ambient=budget(0.18,
    1.14), practical=budget(0.20, 1)))))

def strengthOf(strength, fn):
    if not isinstance(strength, str) or not has_own(LIGHT_STRENGTHS, strength):
        raise RangeError(f"{text(fn)}: unknown strength \"{text(strength)}\" (expected {join(keys(LIGHT_STRENGTHS), ", ")})")
    return LIGHT_STRENGTHS[strength]

def chromaBudget(h, opts=undefined):
    """Largest OKLCH chroma a role may show at hue `h`. `strength` is one level for every role or
    a map such as `{ key: 'moderate' }`, whose missing roles stay restrained.
    """
    strength, role, theme = fields(opts, strength="restrained", role="key", theme=undefined)
    level = default(js_at(strength, role), "restrained") if strength and is_object(strength) else strength
    roles = strengthOf(level, "chromaBudget")
    if not has_own(roles, role):
        raise RangeError(f"chromaBudget: unknown role \"{text(role)}\" (expected {join(keys(roles), ", ")})")
    return max(houseChromaLimit(h, theme), roles[role].chroma)

def constrainLightColor(color, opts=undefined):
    """Compresses a light colour into the house envelope, or into the wider budget of a stronger
    `strength` and `role`. Hue is preserved; chroma rolls off smoothly toward the limit for
    that hue, so sweeps never jump. Returns a peak-normalised triple.
    """
    theme, strength, role = fields(opts, theme=undefined, strength="restrained", role="key")
    c = peakNormalize(toColor(color, "constrainLightColor"))
    L, C, h = take(oklabToOklch(linearToOklab(c)), 3)
    limit = chromaBudget(h, Obj(strength=strength, role=role, theme=theme))
    start = 0.7 * limit
    if C <= start:
        return c
    span = limit - start
    want = start + span * (1 - math.exp(div(-(C - start), span)))
    out = None
    # Brightening a dark, saturated colour back to peak 1 also raises its chroma. Anything that
    # would leave the budget that way is eased back to within the tolerance of `isWithinHouseLook`.
    target = 0
    for i in range(6):
        v = oklabToLinear(oklchToOklab([L, want, h]))
        out = peakNormalize([max(0, v[0]), max(0, v[1]), max(0, v[2])])
        shown = oklabToOklch(linearToOklab(out))[1]
        if i == 0:
            if shown <= limit:
                return out
            target = limit + BUDGET_TOLERANCE * (1 - math.exp(-(shown - limit) / BUDGET_TOLERANCE))
        if abs(shown - target) < 1e-5:
            break
        want *= div(target, shown)
    return out

def isWithinHouseLook(color, opts=undefined):
    """True when a colour already sits inside the house envelope (with a small tolerance)."""
    theme, tolerance = fields(opts, theme=undefined, tolerance=BUDGET_TOLERANCE)
    _, C, h = take(oklabToOklch(linearToOklab(peakNormalize(toColor(color, "isWithinHouseLook")))), 3)
    return C <= houseChromaLimit(h, theme) + tolerance

# ── Light Schemes ───────────────────────────────────────────────────────────
def named(label, note=undefined, opts=undefined, *_):
    white = opts.white
    if white is undefined:
        white = 4300
    levels = opts.levels
    if levels is undefined:
        levels = Obj()
    roles = omit(opts, "white", "levels")
    def fn(item):
        k, v = take(item, 2)
        return [k, freeze_data(merge(v, Obj(gel=freeze_data(concat([], v.gel))) if v.gel else Obj()))]
    return freeze_data(Obj(label=label, note=note, offsets=None, white=white, levels=freeze_data(merge(Obj(key=1,
        fill=1, rim=1, ambient=1, practical=1), levels)), roles=freeze_data(from_entries([fn(v)
        for v in js_entries(roles)]))))

# Geometric schemes rotate an OKLCH hue. Named schemes give every role a real light: a
# `source` key from `LIGHT_SOURCES` or a `kelvin` with `duv`, optional filters, and the
# camera balance `white` it is photographed at. `levels` shape the contrast of a scheme
# above `restrained`; pairings, balances, and levels are design values.
LIGHT_SCHEMES = freeze_data(Obj(monochrome=freeze_data(Obj(label="Monochrome", offsets=freeze_data([0, 0, 0]))),
    analogous=freeze_data(Obj(label="Analogous", offsets=freeze_data([0, 20, -18]))),
    complementary=freeze_data(Obj(label="Complementary", offsets=freeze_data([0, 180, 0]))),
    split_complementary=freeze_data(Obj(label="Split complementary", offsets=freeze_data([0, 150, -150]))),
    triadic=freeze_data(Obj(label="Triadic", offsets=freeze_data([0, 120, -120]))),
    mixed_temperature=freeze_data(Obj(label="Mixed temperature", offsets=None)),
    warm_key_cool_shadow=named("Warm key, cool shadow", "Tungsten key against skylight through a steel-blue filter.",
    Obj(white=4200, key=Obj(source="tungsten"), fill=Obj(kelvin=9000, duv=0.016, gel="steel_blue"), rim=Obj(kelvin=7500,
    duv=0.012, gel="steel_blue"), ambient=Obj(kelvin=9000, duv=0.016, gel="steel_blue"),
    practical=Obj(source="tungsten"), levels=Obj(key=0.96, fill=1.16, ambient=1.24))),
    moon_and_candle=named("Moon and candle", "Moonlight filter on the key, one candle in the frame.",
    Obj(key=Obj(source="moon", gel=["moonlight", "moonlight"]), fill=Obj(source="moon", gel=["moonlight", "moonlight"]),
    rim=Obj(source="beeswax_candle"), ambient=Obj(source="moon", gel=["moonlight", "moonlight"]),
    practical=Obj(source="beeswax_candle"), levels=Obj(key=0.86, fill=0.9, ambient=0.86, practical=1.12))),
    sodium_and_ink=named("Sodium street and ink", "Low-pressure sodium key, mercury lamp on the edges, ink-blue night.",
    Obj(white=4000, key=Obj(source="sodium_low", duv=0.010), fill=Obj(source="moon", gel=["lavender", "lavender"]),
    rim=Obj(source="mercury"), ambient=Obj(source="moon", gel=["lavender", "lavender"]),
    practical=Obj(source="sodium_low"), levels=Obj(key=1.14, fill=0.86, ambient=0.58))), rose_dawn=named("Rose dawn",
    "First sun through a rose filter, lavender sky in the shadows.", Obj(white=5000, key=Obj(kelvin=5600, gel=["rose",
    "rose"]), fill=Obj(kelvin=7000, gel="lavender"), rim=Obj(kelvin=3000, gel="rose"), ambient=Obj(kelvin=6500,
    gel=["lavender", "rose"]), practical=Obj(source="tungsten"), levels=Obj(key=1.06, fill=1.05, ambient=1.16))),
    verdigris_and_brass=named("Verdigris and brass",
    "Gas mantles with their green cast, sea-green filter in the shadows.", Obj(key=Obj(source="gas_mantle", kelvin=2600,
    duv=0.022), fill=Obj(kelvin=5600, duv=0.010, gel=["sea_green", "sea_green"]), rim=Obj(kelvin=5600, duv=0.010,
    gel="sea_green"), ambient=Obj(kelvin=5600, duv=0.010, gel=["sea_green", "sea_green"]),
    practical=Obj(source="gas_mantle", kelvin=2600, duv=0.022), levels=Obj(key=0.95, fill=0.96, ambient=0.92))),
    crimson_dusk=named("Crimson dusk", "Last red light, plum shadows.", Obj(key=Obj(kelvin=1500, duv=-0.02, gel=["rose",
    "rose"]), fill=Obj(kelvin=6500, gel=["lavender", "rose", "rose"]), rim=Obj(kelvin=1500, duv=-0.01, gel="rose"),
    ambient=Obj(kelvin=6500, gel=["lavender", "rose", "rose"]), practical=Obj(source="kerosene_lamp"),
    levels=Obj(key=0.82, fill=0.8, ambient=0.72))), cold_fluorescent_and_tungsten=named("Cold fluorescent and tungsten",
    "Cool tubes pushed with a sea-green filter, tungsten in the frame.", Obj(white=4000, key=Obj(source="fluorescent",
    kelvin=6000, duv=0.008, gel="sea_green"), fill=Obj(source="fluorescent", kelvin=6000, duv=0.008, gel="sea_green"),
    rim=Obj(source="tungsten"), ambient=Obj(source="fluorescent", kelvin=6000, duv=0.008, gel="sea_green"),
    practical=Obj(source="tungsten"), levels=Obj(key=1.02, ambient=1.05, practical=1.1))),
    firelight_and_deep_blue=named("Firelight and deep blue", "Low embers for a key, evening sky filtered to deep blue.",
    Obj(white=5600, key=Obj(source="hearth", kelvin=1600), fill=Obj(source="tungsten", gel=["ctb_double",
    "ctb_double"]), rim=Obj(source="hearth", kelvin=1600), ambient=Obj(source="tungsten", gel=["ctb_double",
    "ctb_double"]), practical=Obj(source="hearth", kelvin=1600), levels=Obj(key=0.90, fill=1.02, ambient=0.94,
    practical=1.1)))))

SCHEME_ROLES = freeze_data(["key", "fill", "rim", "ambient", "practical"])
GEOMETRIC_CHROMA = freeze_data(Obj(restrained=0.10, moderate=0.15, vivid=0.21))
GEOMETRIC_LIGHTNESS = freeze_data(Obj(restrained=0.86, moderate=0.78, vivid=0.70))

# Fits an OKLCH colour into the display gamut by reducing chroma only.
def oklchLinear(L, C, h):
    lo = 0
    hi = C
    out = oklabToLinear(oklchToOklab([L, C, h]))
    def ok(v):
        return v[0] >= -1e-4 and v[1] >= -1e-4 and v[2] >= -1e-4 and v[0] <= 1.0001 and v[1] <= 1.0001 and v[2] <= 1.0001
    if not ok(out):
        for i in range(20):
            mid = 0.5 * (lo + hi)
            out = oklabToLinear(oklchToOklab([L, mid, h]))
            if ok(out):
                lo = mid
            else:
                hi = mid
        out = oklabToLinear(oklchToOklab([L, lo, h]))
    return [clamp(out[0]), clamp(out[1]), clamp(out[2])]

SCHEME_ADAPTATION = 0.8

# The light a named scheme's role stands for, as the camera sees it, before any budget.
def groundedColor(spec, white):
    src = resolveLightSource(spec.source) if spec.source else None
    c = [src.chroma[0], src.chroma[1], src.chroma[2]] if get(src,
        "chroma") and spec.kelvin is undefined else chromaticityToLinear(Obj(kelvin=src.kelvin.value if nil(spec.kelvin)
        else spec.kelvin, duv=default(get(src, "duv") if nil(spec.duv) else spec.duv, 0)))
    if spec.gel:
        c = applyGel(c, spec.gel).color
    return peakNormalize(whiteBalance(c, white, SCHEME_ADAPTATION))

def buildLightScheme(name, opts=undefined):
    """Builds key, fill, rim, ambient, and practical colours for a scheme.

      strength     'restrained' (default, the house look), 'moderate', or 'vivid'; see
                   `LIGHT_STRENGTHS`. Geometric schemes also raise their default chroma
      keyHue       OKLCH hue of the key in degrees (default: the house warm hue, 71)
      lightness, chroma   shared OKLCH lightness and chroma of all three lights
      keyKelvin, fillKelvin, practicalKelvin   used by `mixed_temperature`
      constrained  true keeps the result inside the budget of `strength` (default); false
                   allows any hue at the requested chroma
    """
    if opts is undefined:
        opts = Obj()
    fn = "buildLightScheme"
    if not isinstance(name, str) or not has_own(LIGHT_SCHEMES, name):
        raise RangeError(f"{fn}: unknown scheme \"{text(name)}\" (expected {join(keys(LIGHT_SCHEMES), ", ")})")
    keyHue, strength, lightness, chroma, keyKelvin, fillKelvin, practicalKelvin, constrained, theme = fields(opts,
        keyHue=undefined, strength="restrained", lightness=undefined, chroma=undefined, keyKelvin=3000, fillKelvin=9000,
        practicalKelvin=2200, constrained=True, theme=undefined)
    if keyHue is undefined:
        keyHue = HOUSE_LIGHT_ENVELOPE.warm.hue
    if lightness is undefined:
        lightness = GEOMETRIC_LIGHTNESS[strength]
    if chroma is undefined:
        chroma = GEOMETRIC_CHROMA[strength]
    strengthOf(strength, fn)
    if not is_finite(keyHue):
        raise RangeError(f"{fn}: keyHue must be finite")
    if not (lightness >= 0.3 and lightness <= 0.98):
        raise RangeError(f"{fn}: lightness must be in [0.3, 0.98]")
    if not (chroma >= 0 and chroma <= 0.3):
        raise RangeError(f"{fn}: chroma must be in [0, 0.3]")
    def_ = LIGHT_SCHEMES[name]
    colors = Obj()
    if def_.roles:
        for role in SCHEME_ROLES:
            colors[role] = groundedColor(def_.roles[role], def_.white)
    else:
        key, fill, practical = take([peakNormalize(oklchLinear(lightness, chroma, rem(rem(keyHue + d, 360) + 360,
            360))) for d in def_.offsets] if truthy(def_.offsets) else [chromaticityToLinear(Obj(kelvin=k))
            for k in [keyKelvin, fillKelvin, practicalKelvin]], 3)
        assign(colors, Obj(key=key, fill=fill, rim=fill, ambient=fill, practical=practical))
    out = Obj(name=name, strength=strength, constrained=bool(constrained))
    for role in SCHEME_ROLES:
        out[role] = freeze_data(constrainLightColor(colors[role], Obj(theme=theme, strength=strength,
            role=role)) if constrained else [*colors[role]])
    return freeze_data(out)

SHOULDER_MAX_LINEAR = 0.892

def applyLightScheme(moodOrName, schemeOrName, opts=undefined):
    """Re-colours any mood with a scheme. At `restrained` every light keeps its luminance, so
    contrast and exposure stay as authored; stronger settings add the level budget of
    `LIGHT_STRENGTHS` and the scheme's own contrast. Returns a frozen `MOODS`-compatible preset
    with an extra `rim` light, which only `schemeRim` turns into a slot.
    """
    if opts is undefined:
        opts = Obj()
    fn = "applyLightScheme"
    base = (js_at(_lighting_palettes.EXTENDED_MOODS, moodOrName) if nil(js_at(_lighting_rig.MOODS,
        moodOrName)) else js_at(_lighting_rig.MOODS, moodOrName)) if isinstance(moodOrName, str) else moodOrName
    if not get(base, "key") or not get(base, "fill") or not get(base, "practical") or not get(base, "hemi"):
        raise RangeError(f"{fn}: unknown mood \"{text(moodOrName)}\"")
    scheme = buildLightScheme(schemeOrName, opts) if isinstance(schemeOrName, str) else schemeOrName
    if not get(scheme, "key") or not get(scheme, "fill") or not get(scheme, "practical"):
        raise RangeError(f"{fn}: invalid scheme")

    # Preserve luminous output: the colour changes, intensity absorbs the difference.
    strength = default(scheme.strength, "restrained")
    budgets = strengthOf(strength, fn)
    shaped = None if strength == "restrained" else get(js_at(LIGHT_SCHEMES, scheme.name), "levels")
    # Budgets are lightness ratios; OKLab lightness is the cube root of luminance.
    def level(role, *_):
        return (budgets[role].lightness * default(get(shaped, role), 1)) ** 3
    def recolor(light, target, gain):
        color = [target[0] * SHOULDER_MAX_LINEAR, target[1] * SHOULDER_MAX_LINEAR, target[2] * SHOULDER_MAX_LINEAR]
        return Obj(color=color, intensity=light.intensity * linearLuminance(light.color) * gain / max(1e-6,
            linearLuminance(color)))
    def tintAmbient(color, target, amount):
        A = oklabToOklch(linearToOklab(color))
        B = oklabToOklch(linearToOklab(target))
        return [min(v, SHOULDER_MAX_LINEAR) for v in oklchLinear(A[0], B[1] * amount, B[2])]

    hemi = undefined
    if strength == "restrained":
        hemi = Obj(sky=tintAmbient(base.hemi.sky, scheme.fill, 0.45), ground=tintAmbient(base.hemi.ground, scheme.key,
            0.25), intensity=base.hemi.intensity)
    else:
        # Coloured shadows: the ambient takes its full budget, the ground half of the key's hue.
        sky = recolor(Obj(color=base.hemi.sky, intensity=base.hemi.intensity), scheme.ambient, level("ambient"))
        mixed = mixLightColors([Obj(color=scheme.ambient, weight=1), Obj(color=scheme.key, weight=1)])
        share = linearLuminance(base.hemi.ground) / max(1e-6, linearLuminance(base.hemi.sky))
        y = linearLuminance(sky.color) * share / max(1e-6, linearLuminance(mixed))
        hemi = Obj(sky=sky.color, ground=[v * y for v in mixed], intensity=sky.intensity)
    rimColor = scheme.fill if nil(scheme.rim) else scheme.rim
    def freeze(o, *_):
        return freeze_data(o, True)
    return freeze(Obj(label=f"{text(base.label)} ({text(default(get(js_at(LIGHT_SCHEMES, scheme.name), "label"), "Scheme"))})",
        hemi=hemi, key=merge(recolor(base.key, scheme.key, level("key")), dir=[*base.key.dir]),
        fill=merge(recolor(base.fill, scheme.fill, level("fill")), dir=[*base.fill.dir]),
        practical=merge(recolor(base.practical, scheme.practical, level("practical")), distance=base.practical.distance,
        decay=base.practical.decay), air=Obj(beam=default(get(base.air, "beam"), 0.085), ribbon=default(get(base.air,
        "ribbon"), 0.22)), rim=recolor(base.key, rimColor, level("rim")), scheme=Obj(name=default(scheme.name, None),
        strength=strength)))

def schemeRim(graded, opts=undefined):
    """Spot slot for a graded mood's rim light, aimed at `subject` from behind.
    `azimuth` is where the light stands (0 = stage front); illuminance at the subject follows
    the rim budget whatever the distance.
    """
    subject, azimuth, elevation, distance, angle, penumbra = fields(opts, subject=[0, 1.2, 0], azimuth=160,
        elevation=38, distance=3, angle=0.42, penumbra=0.8)
    fn = "schemeRim"
    if not get(graded, "rim"):
        raise RangeError(f"{fn}: expected a preset from applyLightScheme")
    if not isinstance(subject, list) or len(subject) != 3 or not every(subject, is_finite):
        raise RangeError(f"{fn}: subject must be a position")
    if not distance > 0 or not is_finite(azimuth) or not is_finite(elevation):
        raise RangeError(f"{fn}: azimuth, elevation, and a positive distance are required")
    az = azimuth * math.pi / 180
    el = elevation * math.pi / 180
    return Obj(color=[*graded.rim.color], intensity=graded.rim.intensity * distance * distance,
        pos=[subject[0] + distance * math.cos(el) * math.sin(az), subject[1] + distance * math.sin(el),
        subject[2] + distance * math.cos(el) * math.cos(az)], target=[*subject], distance=0, angle=angle,
        penumbra=penumbra, decay=2)

