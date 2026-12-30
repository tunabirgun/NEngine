# SPDX-License-Identifier: MIT
# Translated from src/core/picture.js. Do not edit.
"""Scene-linear controls. Everything here is JSON-safe for capture workers."""
import math
from ..js import (JsTypeError, Obj, RangeError, default, div, entries as js_entries, freeze_data, from_entries, get,
    has_own, is_finite, is_object, merge, nil, power, text, truthy, undefined)
from . import three as T
from .atmosphere import extinctionFromVisibility

def presets(entries):
    return freeze_data(from_entries([[key, freeze_data(from_entries([[k, freeze_data(v) if isinstance(v,
        list) else v] for k, v in js_entries(spec)]))] for key, spec in js_entries(entries)]))

COLOR_GRADES = presets(Obj(neutral=Obj(), amber=Obj(temperature=0.32, contrast=1.06, saturation=0.94, highlights=[0.12,
    0.04, -0.08]), dusk=Obj(exposure=-0.25, temperature=-0.12, shadows=[-0.25, 0, 0.24], highlights=[0.22, 0.02,
    -0.12]), silver=Obj(saturation=0, contrast=1.12, exposure=0.08)))

SCATTERING_PRESETS = presets(Obj(daylight=Obj(visibility=6000, distanceScale=18, rayleigh=0.52),
    dust=Obj(visibility=850, distanceScale=6, rayleigh=0.12, anisotropy=0.68, sky=[0.67, 0.51, 0.36]),
    valley=Obj(visibility=140, distanceScale=2, rayleigh=0.18, scaleHeight=2.2, sky=[0.52, 0.63, 0.76])))

OCCLUSION_PRESETS = presets(Obj(balanced=Obj(radius=0.35, strength=0.85, contact=0.45, bias=0.001, quality="balanced"),
    fine=Obj(radius=0.22, strength=1, contact=0.35, bias=0.0006, quality="fine"), broad=Obj(radius=0.85, strength=0.75,
    contact=0.55, bias=0.002, quality="fine")))

def settings(name, table, fallback, input, defaults=undefined):
    options = Obj() if input is True else Obj(preset=input) if isinstance(input, str) else input
    if not truthy(options) or not is_object(options) or isinstance(options, list):
        raise JsTypeError(text(name) + ": expected preset or options")
    selected = default(get(options, "preset"), fallback)
    if not isinstance(selected, str) or not has_own(table, selected):
        raise RangeError(text(name) + ": unknown preset")
    out = merge(defaults, table[selected])
    for key, value in js_entries(options):
        if key == "preset":
            continue
        if not has_own(out, key):
            raise JsTypeError(text(name) + ": unknown option " + text(key))
        if value is not undefined:
            out[key] = value
    return out

def range_(value=undefined, low=undefined, high=undefined, key=undefined):
    if not is_finite(value) or value < low or value > high:
        raise RangeError(text(key) + " must be between " + text(low) + " and " + text(high))
    return value

def rgb(v, min_=undefined, max_=undefined, key=undefined):
    if not isinstance(v, list) or len(v) != 3:
        raise JsTypeError(text(key) + " must be an RGB triple")
    return freeze_data([range_(x, min_, max_, key) for x in v])

def normalizeAmbientOcclusion(input):
    if nil(input):
        return None
    if input is False:
        return freeze_data(merge(OCCLUSION_PRESETS.balanced, strength=0, contact=0))
    o = settings("ambientOcclusion", OCCLUSION_PRESETS, "balanced", input)
    range_(o.radius, 0.001, 100, "ambientOcclusion.radius")
    range_(o.strength, 0, 4, "ambientOcclusion.strength")
    range_(o.contact, 0, 1.5, "ambientOcclusion.contact")
    range_(o.bias, 0, o.radius, "ambientOcclusion.bias")
    if not o.quality in ("balanced", "fine",):
        raise RangeError("ambientOcclusion.quality must be balanced or fine")
    return freeze_data(o)

def normalizeColorGrade(input):
    if nil(input) or input is False:
        return None
    g = settings("colorGrade", COLOR_GRADES, "neutral", input, Obj(exposure=0, contrast=1, saturation=1, temperature=0,
        tint=0, shadows=[0, 0, 0], highlights=[0, 0, 0]))
    range_(g.exposure, -12, 12, "colorGrade.exposure")
    range_(g.contrast, 0.1, 3, "colorGrade.contrast")
    range_(g.saturation, 0, 3, "colorGrade.saturation")
    for k in ["temperature", "tint"]:
        range_(g[k], -1, 1, "colorGrade." + text(k))
    for k in ["shadows", "highlights"]:
        g[k] = rgb(g[k], -3, 3, "colorGrade." + text(k))
    return freeze_data(g)

def normalizeScattering(input):
    if nil(input) or input is False:
        return None
    a = settings("scattering", SCATTERING_PRESETS, "daylight", input, Obj(start=-2, baseY=0, scaleHeight=0,
        backgroundDistance=0, anisotropy=0.55, sky=[0.42, 0.57, 0.8], sunStrength=0.20, sunDirection=None))
    range_(a.visibility, 0.1, 1e7, "scattering.visibility")
    range_(a.distanceScale, 0, 1e4, "scattering.distanceScale")
    for k in ["baseY", "start"]:
        range_(a[k], -1e6, 1e6, "scattering." + text(k))
    for k in ["scaleHeight", "backgroundDistance"]:
        range_(a[k], 0, 1e6, "scattering." + text(k))
    range_(a.anisotropy, -0.95, 0.95, "scattering.anisotropy")
    range_(a.rayleigh, 0, 1, "scattering.rayleigh")
    range_(a.sunStrength, 0, 100, "scattering.sunStrength")
    a.sky = rgb(a.sky, 0, 100, "scattering.sky")
    if not nil(a.sunDirection):
        a.sunDirection = rgb(a.sunDirection, -1e6, 1e6, "scattering.sunDirection")
        if math.hypot(*a.sunDirection) < 1e-8:
            raise RangeError("scattering.sunDirection must be nonzero")
    return freeze_data(a)

# Apply the grade after linear sample averaging, before the highlight
# shoulder, captions and overlays. Contrast is pivoted at 18% grey.
def gradeUniforms(g):
    t = g.temperature * 0.55
    m = g.tint * 0.35
    return Obj(uWhite=Obj(value=T.Vector3(power(2, t + m), power(2, -m), power(2, m - t)).multiplyScalar(power(2,
        g.exposure))), uGrade=Obj(value=T.Vector2(g.contrast, g.saturation)), uShadows=Obj(value=T.Vector3(*g.shadows)),
        uHighlights=Obj(value=T.Vector3(*g.highlights)))

GRADE_GLSL = "\nuniform vec3 uWhite, uShadows, uHighlights;\nuniform vec2 uGrade;\nvec3 gradePicture(vec3 c) {\n  const vec3 luma = vec3(0.2126, 0.7152, 0.0722);\n  c *= uWhite;\n  float y = dot(c, luma);\n  c *= exp2(mix(uShadows, uHighlights, smoothstep(0.04, 0.64, y)));\n  y = dot(c, luma);\n  c = max(vec3(0.0), mix(vec3(y), c, uGrade.y));\n  return c * pow(max(1e-6, y / 0.18), uGrade.x - 1.0);\n}\n"

# Extinction is specified at green. The molecular term follows wavelength^-4,
# the aerosol term is spectrally neutral. Sky radiance is diffuse fill.
def scatteringUniforms(a):
    beta = extinctionFromVisibility(a.visibility)
    return Obj(uViewToWorld=Obj(value=T.Matrix4()), uAirParams=Obj(value=T.Vector4(a.baseY, a.scaleHeight,
        a.distanceScale, a.backgroundDistance)), uAirStart=Obj(value=0), uAirSky=Obj(value=T.Vector3(*a.sky)),
        uSunAxis=Obj(value=T.Vector3()), uSunRadiance=Obj(value=T.Vector3()), uRayleigh=Obj(value=T.Vector3(*[beta
        * a.rayleigh * div(545, w) ** 4 for w in [635, 545, 455]])), uMie=Obj(value=T.Vector2(beta * (1 - a.rayleigh),
        a.anisotropy)))

def updateScattering(u, a, camera, distance, key):
    u.uViewToWorld.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse)
    u.uAirStart.value = max(0, distance + a.start - camera.near)
    dir = u.uSunAxis.value
    if a.sunDirection:
        dir.fromArray(a.sunDirection)
    elif key:
        dir.setFromMatrixPosition(key.matrixWorld).sub(key.target.getWorldPosition(sunTarget))
    else:
        dir.set(0, 1, 0)
    dir.normalize()
    radiance = u.uSunRadiance.value
    if key:
        radiance.set(key.color.r, key.color.g, key.color.b).multiplyScalar(key.intensity if key.visible else 0)
    else:
        radiance.setScalar(1)
    radiance.multiplyScalar(a.sunStrength)

sunTarget = T.Vector3()

# Reconstruct the actual sample ray after camera jitter. The integral of
# exp(-max(h,0)/H) is split at the base plane to avoid overflow below it.
SCATTERING_GLSL = "\nuniform mat4 uViewToWorld;\nuniform vec4 uAirParams;\nuniform float uAirStart;\nuniform vec3 uAirSky, uSunAxis, uSunRadiance, uRayleigh;\nuniform vec2 uMie;\nvec3 airPoint(float d) {\n  vec4 p = uViewToWorld * vec4(2.0 * v - 1.0, d, 1.0);\n  return p.xyz / p.w;\n}\nfloat airDensity(float a, float b, float H) {\n  if (H <= 0.0) return 1.0;\n  float lo = min(a,b), hi = max(a,b);\n  if (hi <= 0.0) return 1.0;\n  float above = max(lo, 0.0);\n  float q = (hi - above) / H;\n  float average = exp(-above/H) * (q < 0.001 ? 1.0 - q * 0.5 : (1.0 - exp(-q)) / q);\n  return lo >= 0.0 ? average : (average * hi - lo) / (hi - lo);\n}\nvec3 scatterLight(vec3 c, float depth) {\n  vec3 start = airPoint(-1.0);\n  vec3 ray = airPoint(2.0 * depth - 1.0) - start;\n  float len = length(ray);\n  if (len < 1e-6) return c;\n  vec3 dir = ray / len;\n  float span = depth >= 1.0 ? uAirParams.w : max(0.0, len - uAirStart);\n  float y = start.y + dir.y * uAirStart - uAirParams.x;\n  float path = span * uAirParams.z * airDensity(y, y + dir.y * span, uAirParams.y);\n  if (path <= 0.0) return c;\n  float mu = clamp(dot(dir, uSunAxis), -1.0, 1.0);\n  float g = uMie.y;\n  // Phase functions normalized to unit spherical mean.\n  float molecular = 0.75 * (1.0 + mu * mu);\n  float aerosol = (1.0 - g*g) / pow(max(1e-5, 1.0 + g*g - 2.0*g*mu), 1.5);\n  vec3 extinction = uRayleigh + vec3(uMie.x);\n  vec3 source = uAirSky + uSunRadiance * (uRayleigh*molecular + vec3(uMie.x*aerosol)) / extinction;\n  return mix(source, c, exp(-extinction * path));\n}\n"
