# SPDX-License-Identifier: MIT
# Translated from src/themes/index.js. Do not edit.
"""NEngine Theme System

Provides built-in themes, OKLab/OKLCH perceptual color conversion and
blending, WCAG 2.1 luminance/contrast validation, strict swatch resolution,
and immutable custom theme creation via createTheme().
"""
import math
from ..js import (JsTypeError, Obj, RangeError, Regex, at, clone, default, div, entries, fields, fixed, freeze_data,
    get, has_own, i32, iround, is_finite, is_number, is_object, join, keys, nil, number, parse_int, power, put, rem,
    replace, take, text, to_string, truthy, u32, undefined)
from .night_study import nightStudyTheme, NIGHT_STUDY_THEME
from .archival_paper import archivalPaperTheme, ARCHIVAL_PAPER_THEME

THEMES = freeze_data(Obj(night_study=nightStudyTheme, archival_paper=archivalPaperTheme))

DEG_TO_RAD = math.pi / 180
RAD_TO_DEG = 180 / math.pi
ACHROMATIC_CHROMA_EPS = 1e-6
HEX_RE = Regex("^#?(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")

def clamp01(v):
    return 0 if v <= 0 else 1 if v >= 1 else v

def lerp(a=undefined, b=undefined, t=undefined):
    return a + (b - a) * t

def isPlainObject(v):
    return bool(truthy(v)) and is_object(v) and not isinstance(v, list)

def deepMerge(base, override):
    if override is undefined:
        return clone(base)
    if isinstance(override, list):
        return clone(override)
    if not isPlainObject(base) or not isPlainObject(override):
        return override
    out = Obj()
    for key in keys(base):
        out[key] = clone(at(base, key))
    for key in keys(override):
        ov = at(override, key)
        if ov is undefined:
            continue
        out[key] = deepMerge(at(out, key), ov) if isPlainObject(at(out, key)) and isPlainObject(ov) else clone(ov)
    return out

def deepFreeze(obj):
    return freeze_data(obj, True)

# ---------------------------------------------------------------------------
# Hex <-> sRGB <-> Linear RGB <-> OKLab / OKLCH Color Space Math
# ---------------------------------------------------------------------------
def normalizeHex(hex):
    if not isinstance(hex, str) or not HEX_RE.test(hex.strip()):
        raise RangeError(f"Invalid hex color: {text(hex)}")
    clean = replace(hex.strip(), Regex("^#"), "")
    if len(clean) == 3:
        clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
    return f"#{clean.upper()}"

def parseHexColor(hex):
    norm = normalizeHex(hex)
    n = parse_int(norm[1:], 16)
    return [(u32(i32(n) >> 16) & 255) / 255, (u32(i32(n) >> 8) & 255) / 255, (u32(n) & 255) / 255]

def rgb01ToHex(item):
    r, g, b = take(item, 3)
    def toByte(c):
        return to_string(iround(clamp01(c) * 255), 16).rjust(2, "0")
    return f"#{toByte(r)}{toByte(g)}{toByte(b)}".upper()

def srgbToLinearChannel(c):
    cl = clamp01(c)
    return cl / 12.92 if cl <= 0.04045 else power((cl + 0.055) / 1.055, 2.4)

def linearToSrgbChannel(c):
    cl = clamp01(c)
    return 12.92 * cl if cl <= 0.0031308 else 1.055 * power(cl, 1.0 / 2.4) - 0.055

def hexToLinear(hex):
    r, g, b = take(parseHexColor(hex), 3)
    return [srgbToLinearChannel(r), srgbToLinearChannel(g), srgbToLinearChannel(b)]

def linearToHex(item):
    r, g, b = take(item, 3)
    return rgb01ToHex([linearToSrgbChannel(r), linearToSrgbChannel(g), linearToSrgbChannel(b)])

def linearToOklab(item):
    r, g, b = take(item, 3)
    l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
    m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
    s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b
    l_ = math.cbrt(max(0, l))
    m_ = math.cbrt(max(0, m))
    s_ = math.cbrt(max(0, s))
    return [0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_, 1.9779984951 * l_ - 2.4285922050 * m_
        + 0.4505937099 * s_, 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_]

def oklabToLinear(item):
    L, a, b = take(item, 3)
    l_ = L + 0.3963377774 * a + 0.2158037573 * b
    m_ = L - 0.1055613458 * a - 0.0638541728 * b
    s_ = L - 0.0894841775 * a - 1.2914855480 * b
    l = l_ * l_ * l_
    m = m_ * m_ * m_
    s = s_ * s_ * s_
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965
        * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s]

def oklabToOklch(item):
    """Converts OKLab [L, a, b] to cylindrical OKLCH [L, C, hDeg] with hDeg in [0, 360)."""
    L, a, b = take(item, 3)
    C = math.hypot(a, b)
    h = 0 if C < ACHROMATIC_CHROMA_EPS else math.atan2(b, a) * RAD_TO_DEG
    if h < 0:
        h += 360
    return [L, C, h]

def oklchToOklab(item):
    """Converts cylindrical OKLCH [L, C, hDeg] to OKLab [L, a, b]."""
    L, C, hDeg = take(item, 3)
    rad = hDeg * DEG_TO_RAD
    return [L, C * math.cos(rad), C * math.sin(rad)]

def hexToOklab(hex):
    return linearToOklab(hexToLinear(hex))

def oklabToHex(lab):
    return linearToHex(oklabToLinear(lab))

def hexToOklch(hex):
    return oklabToOklch(hexToOklab(hex))

def oklchToHex(lch):
    return linearToHex(oklabToLinear(oklchToOklab(lch)))

def blendOklabLinear(hexA, hexB, t):
    u = clamp01(number(t))
    La, aa, ba = take(hexToOklab(hexA), 3)
    Lb, ab, bb = take(hexToOklab(hexB), 3)
    return oklabToLinear([lerp(La, Lb, u), lerp(aa, ab, u), lerp(ba, bb, u)])

def blendOklab(hexA, hexB, t):
    return linearToHex(blendOklabLinear(hexA, hexB, t))

def interpolateHueDeg(h1, h2, u, hueMethod):
    a = rem(rem(h1, 360) + 360, 360)
    b = rem(rem(h2, 360) + 360, 360)
    delta = b - a
    if hueMethod == "shorter":
        if delta > 180:
            delta -= 360
        elif delta < -180:
            delta += 360
    elif hueMethod == "longer":
        if delta > 0 and delta < 180:
            delta -= 360
        elif delta <= 0 and delta > -180:
            delta += 360
    elif hueMethod == "increasing":
        if delta < 0:
            delta += 360
    elif hueMethod == "decreasing":
        if delta > 0:
            delta -= 360
    else:
        raise RangeError(f"Unsupported OKLCH hueMethod \"{text(hueMethod)}\"")
    return rem(rem(a + delta * u, 360) + 360, 360)

def blendOklchLinear(hexA, hexB, t, opts=undefined):
    opts = default(opts, Obj())
    hueMethod = opts.hueMethod
    if hueMethod is undefined:
        hueMethod = "shorter"
    u = clamp01(number(t))
    La, Ca, ha = take(hexToOklch(hexA), 3)
    Lb, Cb, hb = take(hexToOklch(hexB), 3)
    L = lerp(La, Lb, u)
    C = lerp(Ca, Cb, u)
    h = undefined
    if Ca < ACHROMATIC_CHROMA_EPS and Cb < ACHROMATIC_CHROMA_EPS:
        h = 0
    elif Ca < ACHROMATIC_CHROMA_EPS:
        h = hb
    elif Cb < ACHROMATIC_CHROMA_EPS:
        h = ha
    else:
        h = interpolateHueDeg(ha, hb, u, hueMethod)
    return oklabToLinear(oklchToOklab([L, C, h]))

def blendOklch(hexA, hexB, t, options=undefined):
    if options is undefined:
        options = Obj()
    return linearToHex(blendOklchLinear(hexA, hexB, t, options))

# ---------------------------------------------------------------------------
# WCAG 2.1 Relative Luminance & Contrast Ratio Validation
# ---------------------------------------------------------------------------
def relativeLuminance(hex):
    r, g, b = take(hexToLinear(hex), 3)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b

def contrastRatio(hexA, hexB):
    l1 = relativeLuminance(hexA)
    l2 = relativeLuminance(hexB)
    lighter = max(l1, l2)
    darker = min(l1, l2)
    return div(lighter + 0.05, darker + 0.05)

def validateThemeContrast(theme, options=undefined):
    if options is undefined:
        options = Obj()
    minInkContrast, minOutlineContrast, minAccentContrast, minMutedTextContrast, minLitContrast = fields(options,
        minInkContrast=4.5, minOutlineContrast=4.5, minAccentContrast=3.0, minMutedTextContrast=4.5, minLitContrast=3.0)

    p = get(theme, "palette")
    if not isPlainObject(p):
        raise JsTypeError("Theme must provide a palette object")

    ground = normalizeHex(p.ground)
    ink = normalizeHex(p.ink)
    lit = normalizeHex(p.lit)
    accent = normalizeHex(p.accent)
    mutedText = normalizeHex(p.lit if nil(got := get(get(theme, "typography"), "unspokenColor") if nil(p.mutedText)
        else p.mutedText) else got)
    outline = normalizeHex(p.ink if nil(got_2 := get(get(theme, "outline"), "color")) else got_2)

    ratios = Obj(inkOnGround=number(fixed(contrastRatio(ink, ground), 2)),
        outlineOnGround=number(fixed(contrastRatio(outline, ground), 2)),
        accentOnGround=number(fixed(contrastRatio(accent, ground), 2)),
        mutedTextOnGround=number(fixed(contrastRatio(mutedText, ground), 2)),
        litOnGround=number(fixed(contrastRatio(lit, ground), 2)))

    violations = []
    if ratios.inkOnGround < minInkContrast:
        violations.append(f"palette.ink ({ink}) vs palette.ground ({ground}) contrast {text(ratios.inkOnGround)}:1 < {text(minInkContrast)}:1")
    if ratios.outlineOnGround < minOutlineContrast:
        violations.append(f"outline.color ({outline}) vs palette.ground ({ground}) contrast {text(ratios.outlineOnGround)}:1 < {text(minOutlineContrast)}:1")
    if ratios.accentOnGround < minAccentContrast:
        violations.append(f"palette.accent ({accent}) vs palette.ground ({ground}) contrast {text(ratios.accentOnGround)}:1 < {text(minAccentContrast)}:1")
    if ratios.mutedTextOnGround < minMutedTextContrast:
        violations.append(f"palette.mutedText ({mutedText}) vs palette.ground ({ground}) contrast {text(ratios.mutedTextOnGround)}:1 < {text(minMutedTextContrast)}:1")
    if ratios.litOnGround < minLitContrast:
        violations.append(f"palette.lit ({lit}) vs palette.ground ({ground}) contrast {text(ratios.litOnGround)}:1 < {text(minLitContrast)}:1")

    return Obj(valid=len(violations) == 0, ratios=ratios, violations=violations)

# ---------------------------------------------------------------------------
# Theme Registry, Strict Swatch Lookup & Custom Theme Factory
# ---------------------------------------------------------------------------
def getTheme(id):
    if not isinstance(id, str) or not has_own(THEMES, id):
        raise RangeError(f"Unknown theme \"{text(id)}\". Available themes: {join(keys(THEMES), ", ")}")
    return THEMES[id]

def resolveSwatch(theme, swatchName):
    swatches = get(theme, "swatches")
    if not isPlainObject(swatches) or not has_own(swatches, swatchName):
        validKeys = join(keys(swatches), ", ") if isPlainObject(swatches) else "(none)"
        raise RangeError(f"Unknown swatch \"{text(swatchName)}\" for theme \"{text(default(get(theme, "id"), "custom"))}\". Valid swatches: {validKeys}")
    return swatches[swatchName]

def validateThemeParameters(theme):
    grain = get(get(theme, "surface"), "grainAmplitude")
    if not is_number(grain) or not is_finite(grain) or grain < 0 or grain > 0.05:
        raise RangeError(f"surface.grainAmplitude must be within [0, 0.05], got {text(grain)}")

    start = get(get(theme, "post"), "highlightShoulderStart")
    asym = get(get(theme, "post"), "highlightAsymptote")
    if not is_number(start) or not is_number(asym) or not is_finite(start) or not is_finite(asym) or not (start > 0
            and start < asym and asym <= 1.0):
        raise RangeError(f"post highlight shoulder requires 0 < start ({text(start)}) < asymptote ({text(asym)}) <= 1.0")

    for key, hex in entries(theme.palette):
        put(theme.palette, key, normalizeHex(hex))
    if get(theme.outline, "color"):
        theme.outline.color = normalizeHex(theme.outline.color)
    if isPlainObject(theme.swatches):
        for name, pair in entries(theme.swatches):
            if not isPlainObject(pair) or not pair.lit or not pair.shaded:
                raise JsTypeError(f"Swatch \"{text(name)}\" must define {{ lit, shaded }} hex colors")
            theme.swatches[name] = Obj(lit=normalizeHex(pair.lit), shaded=normalizeHex(pair.shaded))

def createTheme(baseOrId=undefined, overrides=undefined, options=undefined):
    if baseOrId is undefined:
        baseOrId = nightStudyTheme
    if overrides is undefined:
        overrides = Obj()
    if options is undefined:
        options = Obj()
    base = getTheme(baseOrId) if isinstance(baseOrId, str) else baseOrId
    if not isPlainObject(base) or not isPlainObject(base.palette):
        raise JsTypeError("createTheme requires a valid base theme object or registered theme id")

    merged = deepMerge(base, overrides)
    validateThemeParameters(merged)

    contrast = validateThemeContrast(merged, options)
    if options.strict is not False and not contrast.valid:
        raise RangeError(f"Theme \"{text(default(merged.id, "custom"))}\" failed WCAG 2.1 contrast validation:\n  - {join(contrast.violations, "\n  - ")}")

    merged.contrast = contrast.ratios
    return deepFreeze(merged)


__all__ = ["nightStudyTheme", "NIGHT_STUDY_THEME", "archivalPaperTheme", "ARCHIVAL_PAPER_THEME", "THEMES",
    "normalizeHex", "parseHexColor", "rgb01ToHex", "srgbToLinearChannel", "linearToSrgbChannel", "hexToLinear",
    "linearToHex", "linearToOklab", "oklabToLinear", "oklabToOklch", "oklchToOklab", "hexToOklab", "oklabToHex",
    "hexToOklch", "oklchToHex", "blendOklabLinear", "blendOklab", "blendOklchLinear", "blendOklch", "relativeLuminance",
    "contrastRatio", "validateThemeContrast", "getTheme", "resolveSwatch", "createTheme"]
