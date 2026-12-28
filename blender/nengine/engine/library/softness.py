# SPDX-License-Identifier: MIT
# Translated from src/library/softness.js. Do not edit.
"""NEngine Material Softness, Levels & Contact Mechanics (Pure Textbook Formulas)

SI units throughout: metres, newtons, pascals, seconds, kg/m2, N m, dimensionless fractions.

  - `softnessOf(material, table)`      — Resolves elasticity record (name, alias, `MATERIALS`, `fallback`)
  - `giveUnder(material, opts)`        — Indentation depth (m) with working thickness `H` and soft cubic stop
  - `yieldUnder(material, spec)`       — Thin wrapper over `giveUnder` (`area` -> `radius`)
  - `softnessLevel(material, opts)`    — Level 0..5 from firm hand press (50 N, r = 40 mm), computed never stored
  - `bendLevel(material, opts)`        — Bending level 0..4 from Peirce bending length `(B / (m g))^(1/3)`
  - `complianceOf(material, opts)`     — Working-thickness compliance `(1 - nu^2) H / E` (`0` for hard solids)
  - `shareOfYield(a, b, opts)`         — Springs-in-series dimensionless share (`{ a, b }`, `{ 0, 0 }` for hard)
  - `splitDepth(a, b, opts)`           — Two-stop overlap split `{ a, b, left }` (`left > 0` = crush fault)
  - `markWidth(a, b, opts)`            — Contact mark width `2 a` (m) from curvature, depth, and layer `H`
  - `ovalOf(share, optsOrOut)`         — Cross-section flattening with Poisson factor `beta = nu / (1 - nu)`
  - `lipHeight(material, opts)`        — Volume-displaced rim lip height beside a dent, capped at `depth / 2`
  - `depthLeft(contact, t, opts)`      — Pure time-dependent depth (slow onset, exponential return, `markStays`)
  - `limitOf(bodyPart, opts)`          — Body tissue press limits `{ ordinary: 0.8 S, stop: S }` in metres
  - `validateSoftnessTable(t, src)`    — Provenance, SI unit bounds, and planted-fault checker

Every function takes a material name or a plain record `{ modulus, poisson, layerThickness, maxStrain }`
(numbers in SI units; an optional `stop` in metres replaces `maxStrain * layerThickness`).
Zero heap allocation in per-frame calls when `out` is supplied; zero iterative loops.
"""
import math
from ..js import (Obj, RangeError, at, default, div, entries, freeze_data, get, has, has_own, includes, is_finite,
    is_number, is_object, length, nil, power, text, undefined)
from .physical import (BASIS, GRAVITY, LOAD_CASES, MATERIALS, materialKeyOf, resolveSource)
from .softness_table import SOFTNESS_ALIASES, SOFTNESS_SOURCES, SOFTNESS_TABLE

# Solids at or above 0.5 GPa (wood, stone, steel, glass) are treated as rigid in soft contacts.
RIGID_MODULUS = 5e8

# Hand-press depth borders (mm) for softness levels 0..5 (`0.1, 1, sqrt(10), 10, 10*sqrt(10)`).
SOFTNESS_BORDERS_MM = freeze_data([0.1, 1, power(10, 0.5), 10, power(10, 1.5)])
SOFTNESS_LEVEL_NAMES = freeze_data(["hard", "firm", "tough", "yielding", "soft", "very soft"])

# Peirce bending-length borders (mm) for cloth/sheet bend levels 0..4.
BEND_BORDERS_MM = freeze_data([15, 30, 60, 200])
BEND_LEVEL_NAMES = freeze_data(["flows", "falls in folds", "stiff folds", "holds as a sheet", "board"])

# Reference presses (`force` N, `radius` m) from SOFTNESS.md table 1.
REFERENCE_PRESSES = freeze_data(Obj(finger=freeze_data(Obj(force=5, radius=0.007)), hand=freeze_data(Obj(force=50,
    radius=0.040)), sit=freeze_data(Obj(force=588, radius=0.174)), fall=freeze_data(Obj(force=5600, radius=0.100)),
    foot=freeze_data(Obj(force=735, radius=0.055))))

PI = math.pi
LN10 = math.log(10)
DEFAULT_CONTACT_RADIUS = 0.060
FORBIDDEN_STORED_KEYS = freeze_data(["level", "levelLow", "levelHigh", "level_low", "level_high", "bendLevel",
    "bend_level"])
_giveScratch = Obj(force=0, radius=0.04, thickness=undefined, table=undefined)

def own(obj=undefined, key=undefined):
    return has_own(obj, key)

def readNum(field):
    return field if is_number(field) else field.value if field and is_object(field) else None

def assertPositive(value, label, fn=undefined):
    if not is_number(value) or not is_finite(value) or value <= 0:
        raise RangeError(f"{text(fn)}: {text(label)} must be finite and positive (got {text(value)})")
    return value

def assertNonNegative(value, label, fn=undefined):
    if not is_number(value) or not is_finite(value) or value < 0:
        raise RangeError(f"{text(fn)}: {text(label)} must be finite and non-negative (got {text(value)})")
    return value

def assertRecord(rec, label, fn):
    E = readNum(rec.modulus)
    assertPositive(E, f"{text(label)} modulus", fn)
    nu = readNum(rec.poisson)
    if not is_number(nu) or not is_finite(nu) or nu <= -1 or nu >= 0.5:
        raise RangeError(f"{text(fn)}: {text(label)} poisson must lie in (-1, 0.5) (got {text(nu)})")
    h = readNum(rec.layerThickness)
    if h is not None and h is not undefined:
        assertPositive(h, f"{text(label)} layerThickness", fn)
    ms = readNum(rec.maxStrain)
    if ms is not None and ms is not undefined:
        if not is_number(ms) or not is_finite(ms) or ms <= 0 or ms > 1:
            raise RangeError(f"{text(fn)}: {text(label)} maxStrain must lie in (0, 1] (got {text(ms)})")
    return rec

def lookupRaw(material, table=undefined):
    if table is undefined:
        table = SOFTNESS_TABLE
    if isinstance(material, str):
        if length(material) == 0:
            raise RangeError("softnessOf: material name must be non-empty")
        name = material
        for hop in range(4):
            row = table[name] if table and own(table, name) else None
            if not row and own(SOFTNESS_ALIASES, name):
                aliased = SOFTNESS_ALIASES[name]
                row = table[aliased] if table and own(table, aliased) else None
            if not row:
                key = materialKeyOf(SOFTNESS_ALIASES[name] if own(SOFTNESS_ALIASES, name) else name)
                if key:
                    if table and own(table, key):
                        row = table[key]
                    elif at(MATERIALS, key):
                        row = MATERIALS[key]
            if not row:
                break
            if readNum(get(row, "modulus")) is not None:
                return row
            if get(row, "fallback") and isinstance(get(row, "fallback"), str):
                name = get(row, "fallback")
                continue
            return row
        raise RangeError(f"softnessOf: unknown material \"{text(material)}\"")
    if material and is_object(material):
        return material
    raise RangeError(f"softnessOf: material must be a name or elasticity record (got {text(material)})")

def softnessOf(material, table=undefined):
    """Resolves a material name, alias, registry key, `fallback` chain, or inline elasticity object.
    Throws `RangeError` when unknown or lacking a numeric modulus (`null` never silently reads as `0`).
    """
    if table is undefined:
        table = SOFTNESS_TABLE
    row = lookupRaw(material, table)
    if readNum(row.modulus) is None:
        label = f"\"{text(material)}\"" if isinstance(material, str) else "material"
        raise RangeError(f"softnessOf: {label} has null modulus (state=\"{text(default(row.state, "unknown"))}\")")
    return assertRecord(row, material if isinstance(material, str) else "material", "softnessOf")

def workingThickness(layer, radius):
    """Working thickness `H = 1 / (1/h + 2/(pi*a))`; for a bulk solid (`h == null`), `H = pi*a/2`."""
    invLayer = div(1, layer) if not nil(layer) else 0
    return div(1, invLayer + div(2, PI * radius))

def effectiveCompliance(rec, radius, thicknessOverride):
    E = readNum(rec.modulus)
    if E >= RIGID_MODULUS:
        return 0
    nu = readNum(rec.poisson)
    h = (None if thicknessOverride is None else assertPositive(thicknessOverride, "thickness",
        "complianceOf")) if thicknessOverride is not undefined else readNum(rec.layerThickness)
    return div((1 - nu * nu) * workingThickness(h, radius), E)

def stopOf(rec, thicknessOverride):
    E = readNum(rec.modulus)
    if E >= RIGID_MODULUS:
        return 0
    h = (None if thicknessOverride is None else assertPositive(thicknessOverride, "thickness",
        "splitDepth")) if thicknessOverride is not undefined else readNum(rec.layerThickness)
    if thicknessOverride is undefined and not nil(rec.stop):
        return assertPositive(rec.stop, "stop", "splitDepth")
    if nil(h):
        return math.inf
    ms = readNum(rec.maxStrain)
    return ms * h if not nil(ms) else h

def giveUnder(material, spec):
    """Indentation depth (m) of a circular press (`force` N, `radius` m) using one working thickness
    `H = 1 / (1/h + 2/(pi*a))` and smooth cubic stop `d = x / (1 + (x/S)^3)^(1/3)`.
    Solids without a finite layer or stop return `x` directly. Zero allocation.
    """
    if not spec or not is_object(spec):
        raise RangeError("giveUnder: options object with force and radius is required")
    table = default(spec.table, SOFTNESS_TABLE)
    rec = softnessOf(material, table)
    force = assertNonNegative(spec.force, "force", "giveUnder")
    radius = assertPositive(spec.radius, "radius", "giveUnder")
    h = (None if spec.thickness is None else assertPositive(spec.thickness, "thickness",
        "giveUnder")) if spec.thickness is not undefined else readNum(rec.layerThickness)
    if force == 0:
        return 0

    E = readNum(rec.modulus)
    nu = readNum(rec.poisson)
    p = div(force, PI * radius * radius)
    H = workingThickness(h, radius)
    x = div(p * (1 - nu * nu) * H, E)
    ms = readNum(rec.maxStrain)
    if nil(h) or nil(ms):
        return x
    S = ms * h
    ratio = div(x, S)
    return div(x, math.cbrt(1 + ratio * ratio * ratio))

def yieldUnder(material, spec):
    """Backward-compatible thin wrapper over `giveUnder` (`area` converts to `radius = sqrt(area / pi)`)."""
    if not spec or not is_object(spec):
        raise RangeError("yieldUnder: options object with load and area or radius is required")
    if spec.model is not undefined and spec.model != "winkler" and spec.model != "hertz":
        raise RangeError(f"yieldUnder: unknown contact model \"{text(spec.model)}\"")
    force = spec.force if spec.force is not undefined else spec.load
    assertNonNegative(force, "load", "yieldUnder")
    radius = undefined
    if spec.radius is not undefined:
        radius = assertPositive(spec.radius, "radius", "yieldUnder")
    else:
        area = assertPositive(spec.area, "area", "yieldUnder")
        radius = math.sqrt(area / PI)
    _giveScratch.force = force
    _giveScratch.radius = radius
    _giveScratch.thickness = spec.thickness
    _giveScratch.table = spec.table
    return giveUnder(material, _giveScratch)

def softnessLevel(material, opts=None):
    """Softness level 0..5 computed from firm hand press (50 N, radius 40 mm); never stored."""
    _giveScratch.force = REFERENCE_PRESSES.hand.force
    _giveScratch.radius = REFERENCE_PRESSES.hand.radius
    _giveScratch.thickness = get(opts, "thickness")
    _giveScratch.table = get(opts, "table")
    depthMm = giveUnder(material, _giveScratch) * 1000
    lvl = 0
    for i in range(len(SOFTNESS_BORDERS_MM)):
        if depthMm >= SOFTNESS_BORDERS_MM[i]:
            lvl += 1
    return lvl

def bendingLength(material, opts=None):
    """Peirce bending length `c = (B / (m g))^(1/3)` (m), or `null` when bending data is absent."""
    row = lookupRaw(material, default(get(opts, "table"), SOFTNESS_TABLE))
    B = readNum(row.bendStiffness)
    m = readNum(row.areaMass)
    if nil(B) or nil(m):
        return None
    assertPositive(B, "bendStiffness", "bendingLength")
    assertPositive(m, "areaMass", "bendingLength")
    return math.cbrt(div(B, m * GRAVITY))

def bendLevel(material, opts=None):
    """Cloth/sheet bend level 0..4 computed from Peirce bending length, or `null` when absent."""
    c = bendingLength(material, opts)
    if c is None:
        return None
    cMm = c * 1000
    lvl = 0
    for i in range(len(BEND_BORDERS_MM)):
        if cMm >= BEND_BORDERS_MM[i]:
            lvl += 1
    return lvl

def complianceOf(material, thicknessOrOpts=undefined, tableArg=undefined):
    """Working-thickness compliance `(1 - nu^2) H / E` (m/Pa); `0` for rigid solids (`E >= RIGID_MODULUS`).
    Second argument accepts numeric `thickness` (legacy) or `{ thickness, radius, table }`.
    """
    if thicknessOrOpts is undefined:
        thicknessOrOpts = undefined
    if tableArg is undefined:
        tableArg = SOFTNESS_TABLE
    isOpts = thicknessOrOpts is not None and is_object(thicknessOrOpts)
    table = default(thicknessOrOpts.table, SOFTNESS_TABLE) if isOpts else tableArg
    thickness = thicknessOrOpts.thickness if isOpts else thicknessOrOpts
    radius = assertPositive(thicknessOrOpts.radius, "radius",
        "complianceOf") if isOpts and thicknessOrOpts.radius is not undefined else DEFAULT_CONTACT_RADIUS
    rec = softnessOf(material, table)
    return effectiveCompliance(rec, radius, thickness)

def shareOfYield(a, b, opts=None):
    """Plain springs-in-series dimensionless yield share `{ a, b }` using working thickness `H`.
    Two solids at `>= RIGID_MODULUS` return `{ a: 0, b: 0 }`. Zero GC when `opts.out` is passed.
    """
    table = default(get(opts, "table"), SOFTNESS_TABLE)
    radius = assertPositive(opts.radius, "radius", "shareOfYield") if get(opts,
        "radius") is not undefined else DEFAULT_CONTACT_RADIUS
    out = Obj(a=0, b=0) if nil(got := get(opts, "out")) else got
    cA = effectiveCompliance(softnessOf(a, table), radius, get(opts, "thicknessA"))
    cB = effectiveCompliance(softnessOf(b, table), radius, get(opts, "thicknessB"))
    total = cA + cB
    if total == 0:
        out.a = 0
        out.b = 0
        return out
    out.a = div(cA, total)
    out.b = div(cB, total)
    return out

def splitDepth(a, b, opts):
    """Splits total overlap `depth` (m) between two touching materials with physical stops `SA`, `SB`.
    Returns `{ a, b, left }` in metres (`a + b + left === depth`). `left > 0` means both sides hit
    their stop (`LIMB_CRUSHED`). `opts.stopA`, `opts.stopB` (m) replace a stop, such as flesh plus cloth. Two rigid solids (`>= RIGID_MODULUS`) return `{ a: 0, b: 0, left: depth }`.
    Zero GC when `opts.out` is supplied.
    """
    if not opts or not is_object(opts):
        raise RangeError("splitDepth: options object with depth is required")
    depth = assertNonNegative(opts.depth, "depth", "splitDepth")
    radius = assertPositive(opts.radius, "radius",
        "splitDepth") if opts.radius is not undefined else DEFAULT_CONTACT_RADIUS
    table = default(opts.table, SOFTNESS_TABLE)
    out = Obj(a=0, b=0, left=0) if nil(opts.out) else opts.out

    recA = softnessOf(a, table)
    recB = softnessOf(b, table)
    cA = effectiveCompliance(recA, radius, opts.thicknessA)
    cB = effectiveCompliance(recB, radius, opts.thicknessB)
    total = cA + cB
    if total == 0 or depth == 0:
        out.a = 0
        out.b = 0
        out.left = depth
        return out
    sA = stopOf(recA, opts.thicknessA) if nil(opts.stopA) else opts.stopA
    sB = stopOf(recB, opts.thicknessB) if nil(opts.stopB) else opts.stopB
    dA = min(div(depth * cA, total), sA)
    dB = min(depth - dA, sB)
    dA = min(depth - dB, sA)
    left = depth - dA - dB
    out.a = dA
    out.b = dB
    out.left = left if left > 1e-15 else 0
    return out

def markWidth(a, b, opts):
    """Contact mark width `2 * a` (m) where half-width `a = sqrt(k * R * depth)`, `1/R = 1/R_A + 1/R_B`
    (flat = Infinity), and `k = 1 + H/h` of the softer side evaluated once at `a0 = sqrt(2 * R * depth)`.
    Never wider than `maxWidth` (width of the narrower thing). No loop, zero allocation.
    `opts.minDepth` (m) keeps `a0` finite for a first touch; `opts.out` receives the half width `a`, the
    first guess `a0`, and the working thicknesses `hA`, `hB` (the edge beside the mark fades over them).
    """
    if not opts or not is_object(opts):
        raise RangeError("markWidth: options object with depth and curvature radius is required")
    depth = assertNonNegative(opts.depth, "depth", "markWidth")
    minDepth = assertNonNegative(default(opts.minDepth, 0), "minDepth", "markWidth")
    out = default(opts.out, None)
    guess = depth if depth > minDepth else minDepth
    if guess == 0:
        if out:
            out.a = 0
            out.a0 = 0
            out.hA = 0
            out.hB = 0
        return 0
    rA = default(opts.radiusA, math.inf)
    rB = default(opts.radiusB, math.inf)
    invR = (div(1, assertPositive(rA, "radiusA", "markWidth")) if is_finite(rA) else 0) + (div(1, assertPositive(rB,
        "radiusB", "markWidth")) if is_finite(rB) else 0)
    if not invR > 0:
        raise RangeError("markWidth: at least one finite positive curvature radius (radiusA or radiusB) is required")
    R = div(1, invR)
    a0 = math.sqrt(2 * R * guess)
    table = default(opts.table, SOFTNESS_TABLE)
    recA = softnessOf(a, table)
    recB = softnessOf(b, table)
    layerA = opts.thicknessA if opts.thicknessA is not undefined else readNum(recA.layerThickness)
    layerB = opts.thicknessB if opts.thicknessB is not undefined else readNum(recB.layerThickness)
    useA = effectiveCompliance(recA, a0, opts.thicknessA) >= effectiveCompliance(recB, a0, opts.thicknessB)
    softH = layerA if useA else layerB
    hA = workingThickness(layerA, a0)
    hB = workingThickness(layerB, a0)
    k = 1 + div(hA if useA else hB, softH) if not nil(softH) else 1
    width = 2 * math.sqrt(k * R * depth)
    if opts.maxWidth is not undefined and is_finite(opts.maxWidth):
        cap = assertPositive(opts.maxWidth, "maxWidth", "markWidth")
        if cap < width:
            width = cap
    if out:
        out.a = 0.5 * width
        out.a0 = a0
        out.hA = hA
        out.hB = hB
    return width

def ovalOf(share, optsOrOut=None):
    """Cross-section flattening under fractional thinning `share = depth / fullThickness` in `[0, 1)`:
      inward = 1 - share
      across = 1 + beta * (1 / (1 - share) - 1),   beta = nu / (1 - nu)
    Poisson `0.5` keeps exact area (`inward * across === 1`); Poisson `0` does not widen (`across === 1`).
    Accepts `(share, out)` or `(share, { poisson, out })`. Zero allocation when `out` is supplied.
    """
    if not is_number(share) or not is_finite(share) or share < 0 or share >= 1:
        raise RangeError(f"ovalOf: share must lie in [0, 1) (got {text(share)})")
    poisson = 0.5
    out = None
    if optsOrOut and is_object(optsOrOut):
        if has(optsOrOut, "poisson") or has(optsOrOut, "out"):
            if optsOrOut.poisson is not undefined:
                poisson = optsOrOut.poisson
            out = default(optsOrOut.out, None)
        else:
            out = optsOrOut
    if not is_number(poisson) or not is_finite(poisson) or poisson < 0 or poisson > 0.5:
        raise RangeError(f"ovalOf: poisson must lie in [0, 0.5] (got {text(poisson)})")
    beta = div(poisson, 1 - poisson)
    inward = 1 - share
    across = 1 + beta * (div(1, inward) - 1)
    if out:
        out.inward = inward
        out.across = across
        return out
    return Obj(inward=inward, across=across)

def lipHeight(material, opts):
    """Mean displaced lip height (m) beside a dent of `depth` and `radius` in a large surface:
      lip = min(beta * depth * a^2 / ((a + H)^2 - a^2), depth / 2)
    """
    if not opts or not is_object(opts):
        raise RangeError("lipHeight: options object with depth and radius is required")
    depth = assertNonNegative(opts.depth, "depth", "lipHeight")
    radius = assertPositive(opts.radius, "radius", "lipHeight")
    if depth == 0:
        return 0
    rec = softnessOf(material, default(opts.table, SOFTNESS_TABLE))
    nu = readNum(rec.poisson)
    beta = div(nu, 1 - nu)
    if beta <= 0:
        return 0
    h = (None if opts.thickness is None else assertPositive(opts.thickness, "thickness",
        "lipHeight")) if opts.thickness is not undefined else readNum(rec.layerThickness)
    H = workingThickness(h, radius)
    ringArea = (radius + H) * (radius + H) - radius * radius
    raw = div(beta * depth * radius * radius, ringArea)
    return raw if raw < depth * 0.5 else depth * 0.5

def evalSingleDepthLeft(c, t, table):
    if not c or not is_object(c):
        raise RangeError("depthLeft: contact must be an object")
    depth = assertNonNegative(c.depth, "depth", "depthLeft")
    t0 = default(c.since if nil(c.t0) else c.t0, -math.inf)
    t1 = default(c.until if nil(c.t1) else c.t1, math.inf)
    if t1 < t0:
        raise RangeError(f"depthLeft: t1 ({text(t1)}) must be >= t0 ({text(t0)})")
    if depth == 0 or t < t0:
        return 0

    rec = lookupRaw(c.material, table) if c.material is not undefined and c.material is not None else None
    rawRec = c.recovery if c.recovery is not undefined else readNum(get(rec, "recovery"))
    recovery = assertPositive(rawRec, "recovery", "depthLeft") if not nil(rawRec) else 0.1
    rawStays = c.markStays if c.markStays is not undefined else default(get(rec, "markStays"), 0)
    stays = 0 if nil(rawStays) else rawStays
    if not is_number(stays) or not is_finite(stays) or stays < 0 or stays > 1:
        raise RangeError(f"depthLeft: markStays must lie in [0, 1] (got {text(stays)})")

    slowOnset = recovery > 1 and is_finite(t0)
    if t <= t1:
        return depth * (1 - math.exp(div(-LN10 * (t - t0), recovery))) if slowOnset else depth
    peak = depth * (1 - math.exp(div(-LN10 * (t1 - t0), recovery))) if slowOnset else depth
    if stays >= 1:
        return peak
    return peak * (stays + (1 - stays) * math.exp(div(-LN10 * (t - t1), recovery)))

def depthLeft(contact, t, opts=None):
    """Pure time-dependent remaining depth (m) for one contact `{ depth, t0, t1, material?, recovery?,
    markStays? }` or an array of marks on the same spot (deepest wins, never sum).
    Slow materials (`recovery > 1 s`) ramp in exponentially; after `recovery` seconds past `t1`,
    10 % remains when `markStays === 0`, and 100 % remains when `markStays === 1`. Zero state, zero GC.
    """
    if not is_number(t) or not is_finite(t):
        raise RangeError(f"depthLeft: time t must be finite (got {text(t)})")
    table = default(get(opts, "table"), SOFTNESS_TABLE)
    if isinstance(contact, list):
        best = 0
        for i in range(len(contact)):
            d = evalSingleDepthLeft(contact[i], t, table)
            if d > best:
                best = d
        return best
    return evalSingleDepthLeft(contact, t, table)

def limitOf(bodyPart, opts=None):
    """Body-part pressing limits `{ ordinary, stop }` in metres (`0.8 * S` and `S = maxStrain * layer`).
    Zero GC when `opts.out` is passed.
    """
    table = default(get(opts, "table"), SOFTNESS_TABLE)
    rec = softnessOf(bodyPart, table)
    h = assertPositive(opts.thickness, "thickness", "limitOf") if get(opts,
        "thickness") is not undefined else readNum(rec.layerThickness)
    ms = readNum(rec.maxStrain)
    if nil(h) or nil(ms):
        raise RangeError(f"limitOf: \"{text(bodyPart)}\" lacks layerThickness or maxStrain")
    stop = ms * h
    ordinary = 0.8 * stop
    if get(opts, "out"):
        opts.out.ordinary = ordinary
        opts.out.stop = stop
        return opts.out
    return Obj(ordinary=ordinary, stop=stop)

STRENGTH_KINDS = freeze_data(["tensile", "compressive", "bending"])
FAILURE_MODES = freeze_data(["bends", "dents", "tears", "splinters", "shatters", "crumbles", "crushes", "cuts_clean",
    "bursts", "stretches", "does_not_break"])
SOUND_FAMILIES_OBS = freeze_data(["click", "clack", "ring", "thud", "crack", "crunch", "crackle", "rustle", "squeak",
    "slap", "squelch", "splash", "silent"])

def validateSoftnessTable(table, sources=undefined):
    """Validates a softness values table, its SI bounds, citations, and absence of stored levels."""
    if sources is undefined:
        sources = SOFTNESS_SOURCES
    errors = []
    if not table or not is_object(table):
        return Obj(ok=False, errors=["table must be an object"])
    def checkSrc(src, where):
        keys = src if isinstance(src, list) else [src]
        if len(keys) == 0:
            errors.append(f"{text(where)}.src must be non-empty")
            return
        for i in range(len(keys)):
            if not isinstance(keys[i], str) or resolveSource(keys[i], sources) is None:
                errors.append(f"{text(where)}.src \"{text(keys[i])}\" does not resolve")
    def checkQ(q, where, loMin, hiMax, strictHi=False):
        if not q or not is_object(q):
            errors.append(f"{text(where)} must be a sourced quantity")
            return
        if not includes(BASIS, q.basis):
            errors.append(f"{text(where)}.basis \"{text(q.basis)}\" is unknown")
        checkSrc(q.src, where)
        okNums = all(is_number(v) and is_finite(v) for v in [q.lo, q.value, q.hi])
        if not okNums or not (q.lo <= q.value and q.value <= q.hi):
            errors.append(f"{text(where)} needs ordered finite lo <= value <= hi")
        if okNums and (q.lo < loMin or (q.hi >= hiMax if strictHi else q.hi > hiMax)):
            errors.append(f"{text(where)} lies outside [{text(loMin)}, {text(hiMax)}{")" if strictHi else "]"}")
    def checkObs(obs, where, allowed):
        if not obs or not is_object(obs):
            errors.append(f"{text(where)} must be a judged observation object")
            return
        if get(obs, "basis") != "judged":
            errors.append(f"{text(where)}.basis must be \"judged\" (got \"{text(get(obs, "basis"))}\")")
        checkSrc(get(obs, "src"), where)
        if not isinstance(get(obs, "value"), str) or not includes(allowed, get(obs, "value")):
            errors.append(f"{text(where)}.value \"{text(get(obs, "value"))}\" is unknown")
    for key, row in entries(table):
        if not row or not is_object(row):
            errors.append(f"{text(key)} must be an object")
            continue
        for k in range(len(FORBIDDEN_STORED_KEYS)):
            if has(row, FORBIDDEN_STORED_KEYS[k]):
                errors.append(f"{text(key)} must not store hand-typed \"{text(FORBIDDEN_STORED_KEYS[k])}\"")
        isFlowOrLoose = get(row, "state") == "flows" or get(row, "state") == "loose"
        if not nil(get(row, "fallback")):
            if not isinstance(get(row, "fallback"), str) or not own(table, get(row, "fallback")):
                errors.append(f"{text(key)}.fallback \"{text(get(row, "fallback"))}\" does not exist")
        elif nil(get(row, "modulus")):
            if not isFlowOrLoose:
                errors.append(f"{text(key)}.modulus is null on solid row without fallback")
        else:
            checkQ(get(row, "modulus"), f"{text(key)}.modulus", 50, 1e13)
            if get(row, "modulus").loadCase is not None and not includes(LOAD_CASES, get(row, "modulus").loadCase):
                errors.append(f"{text(key)}.modulus.loadCase \"{text(get(row, "modulus").loadCase)}\" is unknown")
        if not nil(get(row, "poisson")):
            checkQ(get(row, "poisson"), f"{text(key)}.poisson", -0.999, 0.5, True)
        elif not nil(get(row, "modulus")):
            errors.append(f"{text(key)}.poisson is required when modulus is present")
        if not nil(get(row, "layerThickness")):
            checkQ(get(row, "layerThickness"), f"{text(key)}.layerThickness", 1e-6, 2.0)
        if not nil(get(row, "maxStrain")):
            checkQ(get(row, "maxStrain"), f"{text(key)}.maxStrain", 1e-4, 1.0)
        if not nil(get(row, "recovery")):
            checkQ(get(row, "recovery"), f"{text(key)}.recovery", 1e-4, 1e6)
        if not nil(get(row, "markStays")) and (not is_number(get(row, "markStays")) or not is_finite(get(row,
                "markStays")) or get(row, "markStays") < 0 or get(row, "markStays") > 1):
            errors.append(f"{text(key)}.markStays must lie in [0, 1]")
        if not nil(get(row, "bendStiffness")):
            checkQ(get(row, "bendStiffness"), f"{text(key)}.bendStiffness", 1e-9, 100)
        if not nil(get(row, "areaMass")):
            checkQ(get(row, "areaMass"), f"{text(key)}.areaMass", 1e-4, 50)
        if not nil(get(row, "strength")):
            checkQ(get(row, "strength"), f"{text(key)}.strength", 1e4, 5e9)
        if not nil(get(row, "strengthKind")) and not includes(STRENGTH_KINDS, get(row, "strengthKind")):
            errors.append(f"{text(key)}.strengthKind \"{text(get(row, "strengthKind"))}\" is unknown")
        if not nil(get(row, "tensile")):
            checkQ(get(row, "tensile"), f"{text(key)}.tensile", 1e4, 5e9)
        if not nil(get(row, "toughness")):
            checkQ(get(row, "toughness"), f"{text(key)}.toughness", 1e4, 2e8)
        if not nil(get(row, "strainAtBreak")):
            checkQ(get(row, "strainAtBreak"), f"{text(key)}.strainAtBreak", 1e-4, 25)
        if not nil(get(row, "failureMode")):
            checkObs(get(row, "failureMode"), f"{text(key)}.failureMode", FAILURE_MODES)
        if not nil(get(row, "lossFactor")):
            checkQ(get(row, "lossFactor"), f"{text(key)}.lossFactor", 1e-5, 1.0)
        if not nil(get(row, "soundFamily")):
            checkObs(get(row, "soundFamily"), f"{text(key)}.soundFamily", SOUND_FAMILIES_OBS)
        if not nil(get(row, "waterUptake")):
            checkQ(get(row, "waterUptake"), f"{text(key)}.waterUptake", 1e-5, 5.0)
        if not nil(get(row, "wetFriction")):
            checkQ(get(row, "wetFriction"), f"{text(key)}.wetFriction", 0.05, 3.0)
        if not nil(get(row, "wetStrength")):
            checkQ(get(row, "wetStrength"), f"{text(key)}.wetStrength", 0.05, 2.0)
        if not nil(get(row, "soakTime")):
            checkQ(get(row, "soakTime"), f"{text(key)}.soakTime", 0.1, 1e6)
        if not nil(get(row, "dryTime")):
            checkQ(get(row, "dryTime"), f"{text(key)}.dryTime", 0.1, 1e7)
    return Obj(ok=len(errors) == 0, errors=errors)

