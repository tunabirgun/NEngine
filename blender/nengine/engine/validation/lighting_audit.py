# SPDX-License-Identifier: MIT
# Translated from src/validation/lighting_audit.js. Do not edit.
"""NEngine Photometric Lighting Auditor (Pure CPU)

Checks declared light sources against what a lighting state actually renders:
  - FLUX_INTENSITY_MISMATCH    declared flux and rendered intensity disagree
  - SOURCE_FLUX_RANGE          flux per element outside the source's documented range
  - COLOR_TEMPERATURE_RANGE    temperature the source type cannot produce
  - FLICKER_FREQUENCY          puffing rate that does not follow the burner size
  - FLICKER_DEPTH              modulation beyond the class bound, or a drifting mean
  - FLICKER_DECOUPLED          flame mesh and light output do not move together
  - ILLUMINANCE_OUT_OF_BAND    light at the subject outside the declared setting
  - ANACHRONISTIC_SOURCE       source used in a year it was not available
  - SHADOW_CACHE_UNSTABLE      brightness-only changes force shadow-map redraws
  - LIGHT_BUDGET_EXCEEDED      emitters left without a slot
  - SCHEME_TOO_SIMILAR         two hue schemes a viewer could not tell apart
  - SCHEME_OVER_BUDGET         a scheme colour or level beyond its stated strength

Every audit returns `{ ok, violations, metrics }`; violations carry `suggestedFix`.
Illuminance is computed without occlusion, so it is an upper bound inside a furnished set.
"""
import math
from ..js import (Map, Obj, RangeError, at, default, div, fields, fold, freeze_data, get, has_own, includes, irange,
    iround, is_finite, join, keys, length, max_pair, merge, min_pair, nil, power, set_item, take as js_take, text,
    truthy, undefined)
from ..core.render_pipeline import computeShadowStateHash
from ..core.emitter_tags import collectEmitters, emitterLevel
from ..core.emitters import emitterCandela
from ..core.physical_lighting import illuminanceAt
from ..core.flicker import createFlickerState, evalFlicker, puffingFrequency
from ..core.light_color import (applyLightScheme, buildLightScheme, chromaBudget, linearLuminance, peakNormalize,
    LIGHT_SCHEMES, LIGHT_STRENGTHS, SCHEME_ROLES)
from ..themes.index import linearToOklab, oklabToOklch
from ..core.light_sources import isSourceAvailable, listLightSources, resolveLightSource

LIGHTING_VIOLATION_CODES = freeze_data(["FLUX_INTENSITY_MISMATCH", "SOURCE_FLUX_RANGE", "COLOR_TEMPERATURE_RANGE",
    "FLICKER_FREQUENCY", "FLICKER_DEPTH", "FLICKER_DECOUPLED", "ILLUMINANCE_OUT_OF_BAND", "ANACHRONISTIC_SOURCE",
    "SHADOW_CACHE_UNSTABLE", "LIGHT_BUDGET_EXCEEDED", "SCHEME_TOO_SIMILAR", "SCHEME_OVER_BUDGET"])

LIGHTING_LIMITS = freeze_data(Obj(fluxTolerance=0.30, frequencyTolerance=0.25, flickerMeanTolerance=0.03, coupling=0.95,
    
# OKLab distance between schemes on lit, filled, rim, ambient, and lamp-lit grey. A step of
# 0.02 is about one just-noticeable difference, so 0.06 is plain at a glance.
schemeDistance=0.06, schemeChromaTolerance=0.0065, 
# Peak-to-peak modulation bounds by flicker class.
depth=freeze_data(Obj(steady=0.002, candle=0.22, flame=0.42, gas=0.10, arc=0.24, tube=1, raster=0.03))))

# Illuminance bands in lux at a lit subject for common settings.
LIGHTING_SETTINGS = freeze_data(Obj(starlit=freeze_data([0.0002, 0.02]), moonlit=freeze_data([0.02, 0.5]),
    oil_lamp_room=freeze_data([0.1, 20]), candlelit_room=freeze_data([0.5, 60]), firelit_room=freeze_data([0.5, 80]),
    gaslit_room=freeze_data([3, 150]), electric_home=freeze_data([20, 500]), office=freeze_data([250, 1500]),
    gallery_sensitive=freeze_data([10, 50]), screen_lit=freeze_data([2, 150]), street_night=freeze_data([1, 60]),
    blue_hour=freeze_data([0.2, 40]), golden_hour=freeze_data([500, 45000]), overcast_day=freeze_data([500, 30000]),
    daylit_room=freeze_data([50, 5000]), direct_sun=freeze_data([20000, 135000])))

def round(x, d=undefined, *_):
    if d is undefined:
        d = 4
    f = power(10, d)
    return div(iround(x * f), f)

def report(violations=undefined, metrics=undefined, *_):
    return Obj(ok=length(violations) == 0, violations=violations, metrics=metrics)

def emittersOf(input):
    return input if isinstance(input, list) else get(input, "emitters") if get(input,
        "emitters") else collectEmitters(input)

def auditFluxPlausibility(records, opts=undefined):
    """Compares declared flux with rendered intensity.

    `records`: `[{ id, lumens, intensity, color?, solidAngle?, exposureScale? }]` where
    `intensity` is the engine light intensity, `color` its linear RGB, and `exposureScale`
    the exposure it was multiplied by.
    """
    opts = default(opts, Obj())
    tolerance = opts.tolerance
    if tolerance is undefined:
        tolerance = LIGHTING_LIMITS.fluxTolerance
    violations = []
    metrics = []
    for r in records:
        solidAngle = default(r.solidAngle, 4 * math.pi)
        y = linearLuminance(r.color) if truthy(r.color) else 1
        rendered = div(r.intensity * y, default(r.exposureScale, 1)) * solidAngle
        ratio = rendered / r.lumens if r.lumens > 0 else math.inf if rendered > 0 else 1
        metrics.append(Obj(id=r.id, declaredLumens=r.lumens, renderedLumens=round(rendered, 3), ratio=round(ratio)))
        if abs(ratio - 1) > tolerance:
            violations.append(Obj(code="FLUX_INTENSITY_MISMATCH", id=r.id, declaredLumens=r.lumens,
                renderedLumens=round(rendered, 3), ratio=round(ratio),
                message=f"{text(r.id)} declares {text(r.lumens)} lm but renders {text(round(rendered, 1))} lm",
                suggestedFix=Obj(action="setIntensity", id=r.id, intensity=round(div(r.lumens,
                solidAngle) / max_pair(1e-9, y) * default(r.exposureScale, 1), 5))))
    return report(violations, metrics)

def poolFluxRecords(pool, t, exposure):
    """Flux records for every slot a physical pool filled at time `t`, for `auditFluxPlausibility`."""
    if pool.mode != "physical":
        return []
    pool.evaluate(t)
    out = []
    for rec in pool.records:
        if not rec.assigned:
            continue
        slot = rec.spot or rec.point or rec.area
        lumens = 0
        candela = 0
        flick = createFlickerState()
        for e in rec.members:
            gain = emitterLevel(e) * (evalFlicker(t, e.flicker, flick).gain if truthy(pool.flicker) else 1)
            lumens += e.lumens * gain
            candela += emitterCandela(e) * gain
        transmission = div(fold(rec.colors, lambda s, c: s + (c.transmission if c else 0), 0), length(rec.colors))
        area = slot == rec.area
        # An area slot stores nits; one square metre of Lambertian face emits pi lumens per nit.
        out.append(Obj(id=rec.members[0].id, lumens=lumens * transmission, intensity=slot.intensity * slot.width
            * slot.height if area else slot.intensity, color=[*slot.color], solidAngle=math.pi if area else div(lumens,
            candela) if lumens > 0 else 4 * math.pi, exposureScale=exposure.scale))
    return out

def auditSourceRanges(input):
    """Checks declared flux per element and colour temperature against the source library."""
    violations = []
    metrics = []
    for e in emittersOf(input):
        src = resolveLightSource(e.source)
        each = div(e.lumens, e.count)
        kelvin = src.kelvin.value if nil(e.kelvin) else e.kelvin
        metrics.append(Obj(id=e.id, source=e.source, lumensEach=round(each, 3), kelvin=kelvin))
        if truthy(src.lumensRange) and (each < src.lumensRange[0] or each > src.lumensRange[1]):
            violations.append(Obj(code="SOURCE_FLUX_RANGE", id=e.id, source=e.source, lumens=each,
                range=src.lumensRange,
                message=f"{text(e.id)}: {text(round(each, 2))} lm per element is outside {text(src.label)} ({join(src.lumensRange, " to ")} lm)",
                suggestedFix=Obj(action="setLumens", id=e.id, lumens=min_pair(src.lumensRange[1],
                max_pair(src.lumensRange[0], each)) * e.count)))
        lo, hi = js_take(src.kelvinRange, 2)
        if kelvin < lo or kelvin > hi:
            violations.append(Obj(code="COLOR_TEMPERATURE_RANGE", id=e.id, source=e.source, kelvin=kelvin,
                range=src.kelvinRange,
                message=f"{text(e.id)}: {text(kelvin)} K is outside {text(src.label)} ({text(lo)} to {text(hi)} K)",
                suggestedFix=Obj(action="setKelvin", id=e.id, kelvin=min_pair(hi, max_pair(lo, kelvin)))))
    return report(violations, metrics)

def analyzeFlickerSignal(samples, fps=60):
    """Dominant frequency (Hz) and peak-to-peak modulation of a sampled gain signal."""
    n = len(samples)
    if n < 30:
        raise RangeError("analyzeFlickerSignal: need at least 30 samples")
    mean = 0
    lo = math.inf
    hi = -math.inf
    for v in samples:
        mean += v
        lo = min_pair(lo, v)
        hi = max_pair(hi, v)
    mean = div(mean, n)
    step = 0.05
    best = 0
    frequency = 0
    f = 0.9
    while f < fps / 2 - 0.5:
        w = div(2 * math.pi * f, fps)
        cw = math.cos(w)
        sw = math.sin(w)
        c = 1
        s = 0
        re = 0
        im = 0
        for i in range(n):
            v = samples[i] - mean
            re += v * c
            im += v * s
            next_ = c * cw - s * sw
            s = c * sw + s * cw
            c = next_
        p = re * re + im * im
        if p > best:
            best = p
            frequency = f
        f += step
    return Obj(frequency=frequency, mean=mean, depth=div(hi - lo, hi + lo) if hi + lo > 0 else 0, min=lo, max=hi)

def auditFlicker(spec, opts=undefined):
    """Checks a flicker model (or a sampled signal) against its class.
    `spec` is an `evalFlicker` option object; pass `signal` to audit external samples.
    """
    id, seconds, fps, signal = fields(opts, id="flicker", seconds=20, fps=60, signal=None)
    cls = default(spec["class"], "steady")
    samples = [evalFlicker(div(i, fps), spec).gain for i in range(iround(seconds * fps))] if nil(signal) else signal
    m = analyzeFlickerSignal(samples, fps)
    violations = []
    bound = default(at(LIGHTING_LIMITS.depth, cls), 0.4)
    if m.depth > bound or abs(m.mean - 1) > LIGHTING_LIMITS.flickerMeanTolerance + (1 if cls == "tube" else 0):
        violations.append(Obj({"code": "FLICKER_DEPTH", "id": id, "class": cls, "depth": round(m.depth), "bound": bound,
            "mean": round(m.mean),
            "message": f"{id}: modulation {text(round(m.depth, 3))} (bound {text(bound)}), mean {text(round(m.mean, 3))}",
            "suggestedFix": Obj(action="setModulation", id=id, modulation=round(bound * 0.6, 3))}))
    drives = cls == "flame" or cls == "candle" or cls == "gas"
    # Below 2 percent the slow drift dominates and no puffing rate is visible.
    if drives and m.depth > 0.02 and default(spec.draught, 1) > 0.05:
        expected = puffingFrequency(default(spec.diameter, 0.02))
        if abs(div(m.frequency, expected) - 1) > LIGHTING_LIMITS.frequencyTolerance:
            violations.append(Obj({"code": "FLICKER_FREQUENCY", "id": id, "class": cls, "frequency": round(m.frequency,
                2), "expected": round(expected, 2),
                "message": f"{id}: flickers at {text(round(m.frequency, 2))} Hz; a {text(round(default(spec.diameter, 0.02), 3))} m burner puffs at {text(round(expected, 2))} Hz",
                "suggestedFix": Obj(action="setBurnerDiameter", id=id, frequency=round(expected, 2))}))
    return report(violations, merge(Obj({"class": cls}), m))

def auditFlameCoupling(opts, opts_2=undefined):
    """Pearson correlation between a flame's height and its light over time."""
    id, heights, gains = fields(opts, id="flame", heights=undefined, gains=undefined)
    opts_2 = default(opts_2, Obj())
    limit = opts_2.limit
    if limit is undefined:
        limit = LIGHTING_LIMITS.coupling
    n = min_pair(len(heights), len(gains))
    mh = 0
    mg = 0
    for i in range(n):
        mh += heights[i]
        mg += gains[i]
    mh = div(mh, n)
    mg = div(mg, n)
    hh = 0
    gg = 0
    hg = 0
    for i in range(n):
        a = heights[i] - mh
        b = gains[i] - mg
        hh += a * a
        gg += b * b
        hg += a * b
    # A still flame with steady light is coupled; a moving flame with steady light is not.
    still = div(hh, n) < 1e-10
    correlation = (1 if div(gg, n) < 1e-10 else 0) if still else 0 if div(gg, n) < 1e-12 else div(hg,
        math.sqrt(hh * gg))
    violations = [] if correlation >= limit else [Obj(code="FLICKER_DECOUPLED", id=id, correlation=round(correlation),
        message=f"{id}: flame height and light output correlate at {text(round(correlation, 3))}",
        suggestedFix=Obj(action="driveFromPool", id=id, use="createEmitterPool().update(t) and evaluate(t)"))]
    return report(violations, Obj(correlation=correlation))

def auditIlluminance(state, opts):
    """Checks light at the subject against a named setting or an explicit `[min, max]` lux band."""
    subject, setting, exposure, normal, id = fields(opts, subject=undefined, setting=undefined, exposure=undefined,
        normal=None, id="subject")
    band = setting if isinstance(setting, list) else LIGHTING_SETTINGS[setting]
    if not truthy(band):
        raise RangeError(f"auditIlluminance: unknown setting \"{text(setting)}\" (expected {join(keys(LIGHTING_SETTINGS), ", ")})")
    lux = illuminanceAt(state, subject, Obj(exposureScale=exposure.scale, normal=normal))
    ok = lux >= band[0] and lux <= band[1]
    target = min_pair(band[1], max_pair(band[0], lux))
    return report([] if ok else [Obj(code="ILLUMINANCE_OUT_OF_BAND", id=id, lux=round(lux, 4), band=[*band],
        setting=setting,
        message=f"{id}: {text(round(lux, 3))} lx is outside {text("the requested band" if isinstance(setting, list) else setting)} ({text(band[0])} to {text(band[1])} lx)",
        suggestedFix=Obj(action="scaleFlux", id=id, factor=round(target / max_pair(1e-9, lux), 4)))], Obj(lux=lux,
        band=band))

def auditEraConsistency(input, opts):
    """Flags sources that were not in use in signed `year`. An emitter's `years` field, or an
    id or source key listed in `allow`, marks a deliberate anachronism.
    """
    year, allow = fields(opts, year=undefined, allow=[])
    if not is_finite(year):
        raise RangeError("auditEraConsistency: year must be finite")
    violations = []
    metrics = []
    for e in emittersOf(input):
        src = resolveLightSource(e.source)
        span = src.years if nil(e.years) else e.years
        inside = year >= span[0] and (at(span, 1) is None
            or year <= span[1]) if e.years else isSourceAvailable(e.source, year)
        metrics.append(Obj(id=e.id, source=e.source, years=span, ok=inside))
        if inside or includes(allow, e.id) or includes(allow, e.source):
            continue
        violations.append(Obj(code="ANACHRONISTIC_SOURCE", id=e.id, source=e.source, year=year, years=span,
            message=f"{text(e.id)}: {text(src.label)} ({text(span[0])} to {text(default(at(span, 1), "now"))}) cannot light the year {text(year)}",
            suggestedFix=Obj(action="replaceSource", id=e.id, candidates=[k for k in listLightSources(Obj(year=year))
            if resolveLightSource(k).lumens is not None])))
    return report(violations, metrics)

def auditShadowCacheStability(opts):
    """Applies lighting states that differ only in brightness or colour and verifies the shadow
    maps would be reused. `states` is an array, or a function of the sample index.
    """
    scene, rig, states, count, name, hash = fields(opts, scene=undefined, rig=undefined, states=undefined,
        count=undefined, name="world", hash=computeShadowStateHash)
    if count is undefined:
        count = len(states)
    seen = Map()
    for i in irange(count):
        rig.apply(states(i) if callable(states) else states[i])
        scene.updateMatrixWorld(True)
        h = hash(scene, rig, name)
        if not seen.has(h):
            seen.set(h, i)
    redraws = seen.size - 1
    return report([] if redraws == 0 else [Obj(code="SHADOW_CACHE_UNSTABLE", id=name, redraws=redraws, samples=count,
        firstChange=[*seen.values()][1],
        message=f"{name}: {text(redraws)} shadow redraws over {text(count)} brightness-only samples",
        suggestedFix=Obj(action="removeFromShadowHash", fields=["intensity", "color"]))], Obj(samples=count,
        distinct=seen.size))

def auditLightBudget(pool):
    """Reports emitters the fixed pool could not place."""
    c = pool.counts()
    return report([] if length(pool.dropped) == 0 else [Obj(code="LIGHT_BUDGET_EXCEEDED", id=pool.dropped[0],
        dropped=[*pool.dropped],
        message=f"{text(length(pool.dropped))} of {length(pool.emitters)} emitters have no light slot",
        suggestedFix=Obj(action="groupEmitters", ids=[*pool.dropped],
        hint="share a group, raise count, or lower priority elsewhere"))], c)

def schemeSignature(graded, opts=undefined):
    """What a scheme does to a mid-grey object: OKLab colour of the key-lit side, the shadow
    side, a rim edge, the ambient-only underside, and a surface near a practical lamp.
    `exposure` scales every light alike; `signatureExposure` gives the one that brings an
    authored mood's key-lit grey to a fixed level, as a camera would.
    """
    albedo, lampLevel, exposure = fields(opts, albedo=0.5, lampLevel=0.8, exposure=1)
    def hemi(up):
        return [graded.hemi.intensity * (graded.hemi.sky[c] * (0.5 + 0.5 * up) + graded.hemi.ground[c] * (0.5 - 0.5
            * up)) for c in [0, 1, 2]]
    def lit(up, *lights):
        lights = list(lights)
        e = hemi(up)
        for l in lights:
            for c in range(3):
                e[c] += l.color[c] * l.intensity
        return linearToOklab([albedo * exposure * v / math.pi for v in e])
    # Lamps are compared at one fixed illuminance: their distance varies from scene to scene.
    lamp = Obj(color=peakNormalize(graded.practical.color), intensity=div(lampLevel, exposure) / max_pair(1e-6,
        linearLuminance(peakNormalize(graded.practical.color))))
    return Obj(key=lit(0.5, graded.key), fill=lit(0.3, graded.fill), rim=lit(0.5, graded.rim), ambient=lit(0),
        practical=lit(0, lamp))

def signatureExposure(authored, opts=undefined):
    """Common exposure for comparing schemes on one mood: its key-lit side lands at 0.27."""
    opts = default(opts, Obj())
    albedo = opts.albedo
    if albedo is undefined:
        albedo = 0.5
    def y(c):
        return linearLuminance(c)
    lit = authored.key.intensity * y(authored.key.color) + authored.hemi.intensity * (0.75 * y(authored.hemi.sky) + 0.25
        * y(authored.hemi.ground))
    return 0.27 * math.pi / max_pair(1e-6, albedo * lit)

def schemeDistance(a, b):
    """Root-mean-square OKLab distance between two scheme signatures."""
    sum = 0
    for role in SCHEME_ROLES:
        for i in range(3):
            sum += (a[role][i] - b[role][i]) ** 2
    return math.sqrt(div(sum, len(SCHEME_ROLES)))

def auditLightSchemes(opts=undefined):
    """Checks hue schemes at one strength: every pair must differ by `minDistance`, and every
    colour and level must stay inside the budget that strength states. `schemes` lists names
    or ready results of `buildLightScheme`; `budget` audits them against another strength.
    """
    schemes, strength, mood, budget, minDistance, chromaTolerance, theme = fields(opts, schemes=undefined,
        strength="moderate", mood="lectureHall", budget=undefined, minDistance=undefined, chromaTolerance=undefined,
        theme=undefined)
    if schemes is undefined:
        schemes = [k for k in keys(LIGHT_SCHEMES) if LIGHT_SCHEMES[k].roles]
    if budget is undefined:
        budget = strength
    if minDistance is undefined:
        minDistance = LIGHTING_LIMITS.schemeDistance
    if chromaTolerance is undefined:
        chromaTolerance = LIGHTING_LIMITS.schemeChromaTolerance
    if not has_own(LIGHT_STRENGTHS, budget):
        raise RangeError(f"auditLightSchemes: unknown budget \"{text(budget)}\"")
    violations = []
    neutral = applyLightScheme(mood, "monochrome", Obj(theme=theme))
    exposure = signatureExposure(neutral)
    def fn(s):
        scheme = buildLightScheme(s, Obj(strength=strength, theme=theme)) if isinstance(s, str) else s
        graded = applyLightScheme(mood, scheme)
        return Obj(name=scheme.name, scheme=scheme, graded=graded, signature=schemeSignature(graded,
            Obj(exposure=exposure)))
    rows = [fn(v) for v in schemes]
    def flux(l):
        return l.intensity * linearLuminance(l.color)
    metrics = Obj(strength=strength, pairs=len(rows) * (len(rows) - 1) / 2, closest=None, chroma=Obj())
    for item in rows:
        name, scheme, graded = item.name, item.scheme, item.graded
        worst = set_item(metrics.chroma, name, Obj())
        for role in SCHEME_ROLES:
            _, chroma, hue = js_take(oklabToOklch(linearToOklab(peakNormalize(scheme[role]))), 3)
            limit = chromaBudget(hue, Obj(strength=budget, role=role, theme=theme))
            worst[role] = round(chroma)
            if chroma > limit + chromaTolerance:
                violations.append(Obj(code="SCHEME_OVER_BUDGET", id=name, role=role, chroma=round(chroma),
                    limit=round(limit), strength=budget,
                    message=f"{text(name)} {text(role)} light has chroma {text(round(chroma, 3))}; {budget} allows {text(round(limit, 3))} at that hue",
                    suggestedFix=Obj(action="constrainLightColor", id=name, role=role, strength=budget)))
        for role in ["key", "fill"]:
            lift = math.cbrt(div(flux(graded[role]), flux(neutral[role])))
            limit = LIGHT_STRENGTHS[budget][role].lightness * (1 if budget == "restrained"
                else default(get(get(at(LIGHT_SCHEMES, name), "levels"), role), 1))
            if lift > limit + 1e-6:
                violations.append(Obj(code="SCHEME_OVER_BUDGET", id=name, role=role, lightness=round(lift),
                    limit=round(limit), strength=budget,
                    message=f"{text(name)} {text(role)} light is lifted to {text(round(lift, 3))}; {budget} allows {text(round(limit, 3))}",
                    suggestedFix=Obj(action="setStrength", id=name, strength=budget)))
    for i in range(len(rows)):
        for j in range(i + 1, len(rows)):
            distance = schemeDistance(rows[i].signature, rows[j].signature)
            if not metrics.closest or distance < metrics.closest.distance:
                metrics.closest = Obj(a=rows[i].name, b=rows[j].name, distance=round(distance))
            if distance < minDistance:
                violations.append(Obj(code="SCHEME_TOO_SIMILAR", id=rows[i].name, other=rows[j].name,
                    distance=round(distance), minDistance=minDistance,
                    message=f"{text(rows[i].name)} and {text(rows[j].name)} differ by {text(round(distance, 3))}; at least {text(minDistance)} is needed",
                    suggestedFix=Obj(action="changeSource", ids=[rows[i].name, rows[j].name], roles=["fill",
                    "ambient"])))
    return report(violations, metrics)

def auditLighting(opts=undefined):
    """Runs every applicable gate over one lit scene.

      root or pool   emitters to check; a physical `pool` also enables the flux gate
      year, allow    era gate, skipped without `year`
      state, subject, setting, exposure   illuminance gate, skipped without `setting`
    """
    root, pool, year, allow, state, subject, setting, exposure, t = fields(opts, root=None, pool=None, year=undefined,
        allow=[], state=None, subject=None, setting=None, exposure=None, t=0)
    emitters = pool.emitters if pool else collectEmitters(root)
    violations = []
    metrics = Obj(emitters=len(emitters))
    def take(name, r=undefined):
        metrics[name] = r.metrics
        violations.extend(r.violations)
    take("ranges", auditSourceRanges(emitters))
    metrics.flicker = []
    for e in emitters:
        r = auditFlicker(e.flicker, Obj(id=e.id))
        metrics.flicker.append(Obj(id=e.id, frequency=r.metrics.frequency, depth=r.metrics.depth))
        violations.extend(r.violations)
    if is_finite(year):
        take("era", auditEraConsistency(emitters, Obj(year=year, allow=allow)))
    if pool:
        take("budget", auditLightBudget(pool))
    if get(pool, "mode") == "physical" and exposure:
        take("flux", auditFluxPlausibility(poolFluxRecords(pool, t, exposure)))
    if state and setting and exposure:
        take("illuminance", auditIlluminance(state, Obj(subject=default(subject, [0, 1.2, 0]), setting=setting,
            exposure=exposure)))
    return Obj(ok=len(violations) == 0, violations=violations, metrics=metrics)

