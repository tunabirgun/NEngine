# SPDX-License-Identifier: MIT
# Translated from src/characters/walk_manner.js. Do not edit.
"""NEngine Individual Walk Manner Profiles

Pure deterministic variation of walking cadence, step length, arm swing range, forearm roll,
posture, head carriage, and trunk sway from `{ seed, age, energy }`, bounded strictly within
natural upright human gait and everyday motion limits.
"""
from ..js import (JsTypeError, Obj, RangeError, char_code, default, div, freeze_data, get, i32, irange, is_finite,
    is_number, is_object, length, nil, text as js_text, truthy, u32, undefined)
from ..core.math import clamp, DEG
from ..kinematics.index import WALK_PACES

# Valid input and output bounds for individual walking manner profiles.
WALK_MANNER_LIMITS = freeze_data(Obj(age=freeze_data([16, 90]), energy=freeze_data([0, 1]),
    cadenceScale=freeze_data([0.86, 1.14]), stepLengthScale=freeze_data([0.86, 1.14]), paceScale=freeze_data([0.78,
    1.22]), armSwing=freeze_data([0.11, 0.25]), armAsymmetry=freeze_data([-0.14, 0.14]), elbowCarry=freeze_data([-0.05,
    0.08]), forearmRollRange=freeze_data([0.10, 0.24]), wristLag=freeze_data([0.05, 0.13]),
    trunkPitchBias=freeze_data([-0.015, 0.055]), headPitchBias=freeze_data([-0.07, 0.08]),
    headRollBias=freeze_data([-0.045, 0.045]), swayScale=freeze_data([0.84, 1.22]), thoraxScale=freeze_data([0.82,
    1.22]), pelvisTurnScale=freeze_data([0.84, 1.18]), liftScale=freeze_data([0.86, 1.16]),
    turnPaceScale=freeze_data([0.85, 1.16])))

# Neutral walking manner used when no `manner` option is supplied.
DEFAULT_WALK_MANNER = freeze_data(Obj(active=False, seed=0, age=35, energy=0.5, cadenceScale=1, stepLengthScale=1,
    paceScale=1, armSwing=0.18, armAsymmetry=0, elbowCarry=0, forearmRollRange=0.16, wristLag=0.08, trunkPitchBias=0,
    headPitchBias=0, headRollBias=0, swayScale=1, thoraxScale=1, pelvisTurnScale=1, liftScale=1, turnPaceScale=1))

def hashSeed(seed, salt=undefined, *_):
    """Deterministic 32-bit hash of a numeric or string seed combined with a channel salt."""
    h = 2166136261 ^ u32(salt)
    text = seed if isinstance(seed, str) else f"n:{js_text(seed)}"
    for i in irange(length(text)):
        h = i32(h ^ u32(char_code(text, i)))
        h = (h & 0xFFFFFFFF) * 16777619 & 0xFFFFFFFF
    h = i32(h ^ (h & 0xFFFFFFFF) >> 16)
    h = (h & 0xFFFFFFFF) * 2246822507 & 0xFFFFFFFF
    h = i32(h ^ (h & 0xFFFFFFFF) >> 13)
    h = (h & 0xFFFFFFFF) * 3266489909 & 0xFFFFFFFF
    h = i32(h ^ (h & 0xFFFFFFFF) >> 16)
    return div(h & 0xFFFFFFFF, 4294967295)

def signedDraw(seed, channel):
    """Deterministic bipolar draw in [-1, +1] for `(seed, channel)`."""
    return hashSeed(seed, u32(channel + 1) * 2654435761 & 0xFFFFFFFF) * 2 - 1

def clampRange(value, pair):
    return clamp(value, pair[0], pair[1])

def resolveWalkManner(manner=undefined):
    """Resolves an optional `manner` specification (`{ seed, age, energy }`) into a validated,
    frozen walking profile. Passing `null` or `undefined` returns `DEFAULT_WALK_MANNER`.

    @param {object|null|undefined} manner
    @param {number|string} [manner.seed=0] - Deterministic character seed.
    @param {number} [manner.age=35] - Age in years within [16, 90].
    @param {number} [manner.energy=0.5] - Energy level in [0, 1].
    @returns {Readonly<object>}
    """
    if manner is undefined:
        manner = None
    if nil(manner):
        return DEFAULT_WALK_MANNER
    if not is_object(manner) or isinstance(manner, list):
        raise JsTypeError("resolveWalkManner: expected an object { seed, age, energy } or null")
    seed = default(get(manner, "seed"), 0)
    if not isinstance(seed, str) and not (is_number(seed) and is_finite(seed)):
        raise RangeError(f"resolveWalkManner: seed must be a finite number or string (got {js_text(seed)})")
    age = default(get(manner, "age"), 35)
    if not is_number(age) or not is_finite(age) or age < WALK_MANNER_LIMITS.age[0] or age > WALK_MANNER_LIMITS.age[1]:
        raise RangeError(f"resolveWalkManner: age must be in [{js_text(WALK_MANNER_LIMITS.age[0])}, {js_text(WALK_MANNER_LIMITS.age[1])}] (got {js_text(age)})")
    energy = default(get(manner, "energy"), 0.5)
    if not is_number(energy) or not is_finite(energy) or energy < WALK_MANNER_LIMITS.energy[0] or energy > WALK_MANNER_LIMITS.energy[1]:
        raise RangeError(f"resolveWalkManner: energy must be in [0, 1] (got {js_text(energy)})")

    L = WALK_MANNER_LIMITS
    ageOlder = max(0, (age - 35) / 55)
    ageYoung = max(0, (35 - age) / 19)
    energyBias = (energy - 0.5) * 2  # [-1, +1]

    uCadence = signedDraw(seed, 1)
    uStep = signedDraw(seed, 2)
    uArm = signedDraw(seed, 3)
    uAsym = signedDraw(seed, 4)
    uTrunk = signedDraw(seed, 5)
    uHeadP = signedDraw(seed, 6)
    uHeadR = signedDraw(seed, 7)
    uSway = signedDraw(seed, 8)
    uThorax = signedDraw(seed, 9)
    uElbow = signedDraw(seed, 10)
    uRoll = signedDraw(seed, 11)
    uLift = signedDraw(seed, 12)

    cadenceScale = clampRange(1 + 0.065 * energyBias - 0.055 * ageOlder + 0.025 * ageYoung + 0.065 * uCadence,
        L.cadenceScale)
    stepLengthScale = clampRange(1 + 0.055 * energyBias - 0.075 * ageOlder + 0.025 * ageYoung + 0.065 * uStep,
        L.stepLengthScale)
    paceScale = clampRange(cadenceScale * stepLengthScale, L.paceScale)

    armSwing = clampRange(0.18 + 0.040 * energyBias - 0.032 * ageOlder + 0.012 * ageYoung + 0.042 * uArm, L.armSwing)
    armAsymmetry = clampRange(0.10 * uAsym, L.armAsymmetry)
    elbowCarry = clampRange(0.025 * energyBias + 0.018 * ageOlder + 0.035 * uElbow, L.elbowCarry)
    forearmRollRange = clampRange(0.16 + 0.035 * energyBias - 0.020 * ageOlder + 0.038 * uRoll, L.forearmRollRange)
    wristLag = clampRange(0.08 + 0.020 * energyBias + 0.018 * uRoll, L.wristLag)

    trunkPitchBias = clampRange(1.4 * DEG * ageOlder - 0.5 * DEG * energyBias + 1.3 * DEG * uTrunk, L.trunkPitchBias)
    headPitchBias = clampRange(1.6 * DEG * ageOlder - 1.5 * DEG * energyBias + 2.4 * DEG * uHeadP, L.headPitchBias)
    headRollBias = clampRange(2.1 * DEG * uHeadR, L.headRollBias)

    swayScale = clampRange(1 + 0.08 * ageOlder - 0.03 * energyBias + 0.14 * uSway, L.swayScale)
    thoraxScale = clampRange(1 + 0.07 * energyBias - 0.07 * ageOlder + 0.12 * uThorax, L.thoraxScale)
    pelvisTurnScale = clampRange(1 + 0.05 * energyBias - 0.06 * ageOlder + 0.10 * uThorax, L.pelvisTurnScale)
    liftScale = clampRange(1 + 0.04 * energyBias - 0.06 * ageOlder + 0.09 * uLift, L.liftScale)
    turnPaceScale = clampRange(1 + 0.09 * energyBias - 0.09 * ageOlder + 0.05 * uCadence, L.turnPaceScale)

    return freeze_data(Obj(active=True, seed=seed, age=age, energy=energy, cadenceScale=cadenceScale,
        stepLengthScale=stepLengthScale, paceScale=paceScale, armSwing=armSwing, armAsymmetry=armAsymmetry,
        elbowCarry=elbowCarry, forearmRollRange=forearmRollRange, wristLag=wristLag, trunkPitchBias=trunkPitchBias,
        headPitchBias=headPitchBias, headRollBias=headRollBias, swayScale=swayScale, thoraxScale=thoraxScale,
        pelvisTurnScale=pelvisTurnScale, liftScale=liftScale, turnPaceScale=turnPaceScale))

def walkMannerPace(pace, profile=undefined):
    """Adjusts a requested walking `pace` ('slow', 'usual', 'medium', 'fast' or m/s) by a resolved
    manner profile while keeping the resulting speed inside safe natural walking limits.
    """
    if profile is undefined:
        profile = DEFAULT_WALK_MANNER
    if not profile or not truthy(profile.active):
        return pace
    base = pace if is_number(pace) else WALK_PACES[pace]
    if not is_finite(base) or base <= 0:
        return pace
    return clamp(base * profile.paceScale, 0.58, 1.72)

