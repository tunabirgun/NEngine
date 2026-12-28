# SPDX-License-Identifier: MIT
# Translated from src/core/flicker.js. Do not edit.
"""NEngine Deterministic Flame, Gas & Discharge Flicker (Stateless, Zero-GC)

One evaluator drives a flame's height, its lean, its light output, and the warm bounce it
causes, so mesh and light can never drift apart. Every value is a closed form of time and
seed: forward, reverse, and shuffled seeks agree bit for bit.

Buoyant diffusion flames puff at f = 1.5 / sqrt(D) with D the burner diameter in metres
(Xia & Zhang 2018, "Flickering of buoyant diffusion flames"). A lone small candle burns
steadily and only oscillates when disturbed or bundled (Araya, Ito & Kitahata 2022,
"Bifurcation structure of the flame oscillation"), so `draught` gates the puffing term.
Modulation depths are design values; no measured intensity spectrum was available.

Mains and raster flicker (50 to 120 Hz) cannot be sampled at 60 fps without aliasing into
a slow visible beat, so those classes render as steady light with authored faults only.
"""
import math
from ..js import (Obj, RangeError, at, default, div, freeze_data, i32, iround, is_finite, is_number, join, nil, power,
    rem, text, undefined)
from .math import hash2

TAU = math.pi * 2

PUFFING_COEFFICIENT = 1.5
FLICKER_MAX_HZ = 12
FLICKER_CLASSES = freeze_data(["steady", "candle", "flame", "gas", "arc", "tube", "raster"])

def model(cls, modulation, drift, basis):
    return freeze_data(Obj({"class": cls, "modulation": modulation, "drift": drift, "basis": basis}))

# Peak-to-peak modulation `(max - min) / (max + min)` of the puffing term at draught 1 and
# of the slow drift that is always present.
FLICKER_MODELS = freeze_data(Obj(steady=model("steady", 0, 0, "design"), candle=model("candle", 0.10, 0.02, "design"),
    flame=model("flame", 0.24, 0.06, "design"), gas=model("gas", 0.05, 0.01, "design"), arc=model("arc", 0.12, 0.05,
    "design"), tube=model("tube", 0, 0, "design"), raster=model("raster", 0, 0.01, "design")))

def puffingFrequency(diameter):
    """Puffing frequency in Hz of a flame of burner diameter `diameter` metres, capped at 12 Hz."""
    if not is_number(diameter) or not is_finite(diameter) or diameter <= 0:
        raise RangeError(f"puffingFrequency: diameter must be a positive number of metres (got {text(diameter)})")
    return min(FLICKER_MAX_HZ, div(PUFFING_COEFFICIENT, math.sqrt(diameter)))

def flameHeight(heatReleaseKw, diameter):
    """Mean flame height in metres from heat release (kW) and burner diameter (m), Heskestad form."""
    if not heatReleaseKw >= 0 or not diameter > 0:
        raise RangeError("flameHeight: heatReleaseKw must be >= 0 and diameter > 0")
    return max(0, 0.235 * power(heatReleaseKw, 0.4) - 1.02 * diameter)

# C2 value noise in [-1, 1] on the integer lattice hash (no string or array allocation).
def noise(x, seed, *_):
    i = math.floor(x)
    f = x - i
    s = f * f * f * (f * (f * 6 - 15) + 10)
    return (hash2(i, 17, seed) * (1 - s) + hash2(i + 1, 17, seed) * s) * 2 - 1

# C2 periodic value noise in [-1, 1] wrapping smoothly over `cells` integer lattice intervals.
def noisePeriodic(u, cells, seed):
    x = u * cells
    i = math.floor(x)
    f = x - i
    s = f * f * f * (f * (f * 6 - 15) + 10)
    i0 = rem(rem(i, cells) + cells, cells)
    i1 = rem(i0 + 1, cells)
    return (hash2(i0, 17, seed) * (1 - s) + hash2(i1, 17, seed) * s) * 2 - 1

def createFlickerState():
    return Obj(gain=1, height=1, width=1, leanX=0, leanZ=0, puff=0, frequency=0)

def evalFlicker(t, opts=None, out=None, loopPeriodOverride=undefined):
    """Evaluates one source at time `t` seconds into `out` and returns it.

      class      one of `FLICKER_CLASSES`
      diameter   burner diameter in metres; sets the puffing frequency
      draught    0 still air .. 1 disturbed .. 2 strong; scales puffing and lean
      flames     independent flames pooled into one light; modulation falls as 1 / sqrt(n)
      modulation overrides the class depth
      fault      tube only: 0 healthy .. 1 failing, authored dropouts below 3 Hz
      windLeanX, windLeanZ   steady lean in radians from a wind (see `applyDraught`)
      gutter     0 burning .. 1 almost blown out; shrinks the flame and its light together
      loopPeriod optional period in seconds; when > 0, snaps puffing and noise rates to exact
                 integer harmonics and wraps lattice phases so t = 0 and t = loopPeriod match
                 bit-for-bit with smooth continuity across the seam

    `gain` multiplies flux; `height`, `width`, `leanX`, and `leanZ` (radians) shape the mesh.
    Height leads the light with the same phase, so gain and height always correlate.
    """
    if loopPeriodOverride is undefined:
        loopPeriodOverride = 0
    o = opts or FLICKER_MODELS.steady
    res = out or createFlickerState()
    spec = at(FLICKER_MODELS, o["class"] or "steady")
    if not spec:
        raise RangeError(f"evalFlicker: unknown class \"{text(o["class"])}\" (expected {join(FLICKER_CLASSES, ", ")})")
    seed = i32(default(o.seed, 1))
    draught = (1 if spec["class"] == "flame" or spec["class"] == "arc" else 0) if nil(o.draught) else o.draught
    flames = max(1, default(o.flames, 1))
    pooled = 1 / math.sqrt(flames)
    depth = (spec.modulation if nil(o.modulation) else o.modulation) * draught
    lp = loopPeriodOverride if loopPeriodOverride > 0 else o.loopPeriod if o.loopPeriod > 0 else 0

    res.gain = 1
    res.height = 1
    res.width = 1
    res.leanX = 0
    res.leanZ = 0
    res.puff = 0
    res.frequency = 0

    if spec["class"] == "steady":
        return res

    time = t
    u = 0
    if lp > 0:
        time = rem(rem(t, lp) + lp, lp)
        if time >= lp:
            time = 0
        u = time / lp

    if spec["class"] == "tube":
        fault = min(1, max(0, default(o.fault, 0)))
        if fault > 0:
            cell = undefined
            f = undefined
            if lp > 0:
                cells = max(2, iround(2.6 * lp))
                x = u * cells
                idx = math.floor(x)
                cell = rem(rem(idx, cells) + cells, cells)
                f = x - idx
            else:
                cell = math.floor(t * 2.6)
                f = t * 2.6 - cell
            drop = 1 if hash2(cell, 29, seed) < 0.55 * fault else 0
            env = f / 0.12 if f < 0.12 else max(0, (1 - f) / 0.30) if f > 0.70 else 1
            res.gain = 1 - 0.75 * drop * env * fault
        return res

    slow = noisePeriodic(u, max(2, iround(0.83 * lp)), seed * 31 + 7) if lp > 0 else noise(t * 0.83, seed * 31 + 7)
    if spec["class"] == "raster":
        res.gain = 1 + spec.drift * slow
        return res

    rawF0 = 4.2 if spec["class"] == "arc" else puffingFrequency(default(o.diameter, 0.02))
    f0 = max(1, iround(rawF0 * lp)) / lp if lp > 0 else rawF0
    phaseJitter = noisePeriodic(u, max(2, iround(0.7 * lp)), seed * 17 + 3) if lp > 0 else noise(t * 0.7, seed * 17 + 3)
    phase = TAU * f0 * time + 1.6 * phaseJitter + seed * 0.7
    puff = 0.78 * math.sin(phase) + 0.22 * math.sin(2 * phase + 0.6)
    res.frequency = f0
    res.puff = puff
    res.gain = max(0, 1 + pooled * (depth * puff + spec.drift * slow))
    if spec["class"] == "arc":
        return res

    # Taller flames radiate more; the mesh swings further than the light it emits.
    stretch = depth * puff + spec.drift * slow
    res.height = max(0.2, 1 + 1.35 * stretch)
    res.width = max(0.4, 1 - 0.45 * stretch)
    lean = 0.05 * draught
    leanNoiseX = noisePeriodic(u, max(2, iround(1.3 * lp)), seed * 13 + 11) if lp > 0 else noise(t * 1.3,
        seed * 13 + 11)
    leanNoiseZ = noisePeriodic(u, max(2, iround(1.1 * lp)), seed * 19 + 23) if lp > 0 else noise(t * 1.1,
        seed * 19 + 23)
    res.leanX = lean * (0.7 * leanNoiseX + 0.3 * puff)
    res.leanZ = lean * leanNoiseZ
    if o.windLeanX:
        res.leanX += o.windLeanX
    if o.windLeanZ:
        res.leanZ += o.windLeanZ
    if o.gutter > 0:
        keep = 1 - 0.82 * min(1, o.gutter)
        res.gain *= keep
        res.height *= 0.35 + 0.65 * keep
        res.width *= 0.6 + 0.4 * keep
    return res

# Light output alone, for callers that do not move a mesh.
_gainScratch = createFlickerState()

def flickerGain(t, opts):
    return evalFlicker(t, opts, _gainScratch).gain

