# SPDX-License-Identifier: MIT
# Translated from src/kinematics/biomech.js. Do not edit.
"""NEngine Kinematics — Human Motion Envelope, Duration Planners & Profile Helpers

Everyday movement limits and self-paced durations as frozen data plus pure functions.
Units: metres, seconds and radians in every function; degrees only where a name says `Deg`
or a channel declares `deg/s`.

Tiers:
- `calm`       quiet conversation, desk work, narration (90th percentile of everyday clip peaks)
- `everyday`   any ordinary daily action                (99th percentile of everyday clip peaks)
- `expressive` quarrels, large waves, vigorous housework (95th percentile of vigorous clip peaks)

The expressive tier rests on seven performers and is marked `provisional`.
"""
import math
from ..js import (Obj, RangeError, at, default, div, fields, freeze_data, includes, is_finite, is_number, nil, power,
    text, undefined)
from .springs import clamp

PI = math.pi
DEG = PI / 180

def freezeDeep(o):
    return freeze_data(o, True)

# Literature and dataset keys used by `MOTION_LIMITS` and the planners.
MOTION_SOURCES = freeze_data(Obj(mocap="Pooled clip peaks at 60 Hz after a 10 Hz zero-lag low-pass: CMU Graphics Lab Motion Capture Database; Liu et al. (2022), BEAT; Gonzalez-Franco et al. (2020), The Rocketbox Library",
    vigorous="CMU Graphics Lab Motion Capture Database: quarrel, wave, housework and laugh clips, seven performers",
    gestureHands="Liu et al. (2022), BEAT; Gonzalez-Franco et al. (2020), The Rocketbox Library",
    glove="Jarque-Bou et al. (2019), A calibrated database of kinematics and EMG of the forearm and hand during activities of daily living",
    walkSpeed="Murtagh et al. (2021), Outdoor Walking Speeds of Apparently Healthy Adults",
    walkRatio="Luecha et al. (2022), Backward Walking Styles and Impact on Spatiotemporal Gait Characteristics",
    gaitTurn="El-Gohary et al. (2013), Continuous Monitoring of Turning in Patients with Movement Disability",
    sitStand="Kerr et al. (1997), Analysis of the sit-stand-sit movement cycle in normal subjects",
    fitts="Langolf, Chaffin & Foulke (1976), An investigation of Fitts' law using a wide range of movement amplitudes",
    minimumJerk="Flash & Hogan (1985), The coordination of arm movements",
    powerLaw="Lacquaniti, Terzuolo & Viviani (1983); Huh & Sejnowski (2015), Spectrum of power laws for curved hand movements"))

MOTION_TIERS = freeze_data(["calm", "everyday", "expressive"])
PROVISIONAL_TIERS = freeze_data(["expressive"])

P = "p90 / p99 of everyday clip peaks; p95 of vigorous clip peaks"
HELD = "p90 / p99 of everyday clip peaks; no vigorous recording, so expressive holds the everyday value"
JUMP = "design value above the largest one-frame excess of natural clips at p95 (0.6 deg arm, 0.6 deg head, 0.8 mm pelvis)"

def channel(code, unit, calm, everyday, expressive=undefined, basis=undefined, source=undefined, what=undefined):
    return Obj(code=code, unit=unit, calm=calm, everyday=everyday, expressive=expressive, basis=basis, source=source,
        what=what)

# Per-channel limits. `code` is the violation code reported by `auditMotionEnvelope`.
# Rates are magnitudes; accelerations use the same wide central difference as the source data.
MOTION_LIMITS = freezeDeep(Obj(handSpeed=channel("HAND_SPEED", "m/s", 1.9, 2.6, 4.5, P, ["mocap", "vigorous"],
    "wrist speed in the pelvis heading frame"), handAccel=channel("HAND_ACCEL", "m/s^2", 18, 35, 55, P, ["mocap",
    "vigorous"], "wrist acceleration in the pelvis heading frame"), handSpeedForPath=channel("HAND_SPEED_FOR_PATH",
    "m^0.4/s", 3.7, 5.0, 6.7, P, ["mocap", "vigorous"], "peak wrist speed over path^0.6 of one movement unit"),
    armRate=channel("ARM_RATE", "deg/s", 380, 550, 830, P, ["mocap", "vigorous"],
    "direction rate of the upper arm or forearm"), armAccel=channel("ARM_ACCEL", "deg/s^2", 4200, 8500, 15000, P,
    ["mocap", "vigorous"], "direction acceleration of the upper arm or forearm"), elbowRate=channel("ELBOW_RATE",
    "deg/s", 350, 550, 900, P, ["mocap", "vigorous"], "elbow flexion rate"), elbowAccel=channel("ELBOW_ACCEL",
    "deg/s^2", 4800, 9500, 19000, P, ["mocap", "vigorous"], "elbow flexion acceleration"),
    forearmTwistRate=channel("FOREARM_TWIST_RATE", "deg/s", 530, 980, 980, HELD, ["gestureHands"],
    "hand rotation about the forearm relative to the elbow plane"), wristRate=channel("WRIST_RATE", "deg/s", 410, 810,
    810, HELD, ["gestureHands"], "rate of the angle between hand and forearm"),
    fingerCurlRate=channel("FINGER_CURL_RATE", "deg/s", 1030, 1540, 1540, HELD, ["gestureHands"],
    "summed flexion of the three joints of one finger"), fingerJointRate=channel("FINGER_JOINT_RATE", "deg/s", 180, 290,
    490, "frame p99 and p99.9 of daily tasks; frame p99.9 of free gesture", ["glove", "gestureHands"],
    "flexion rate of a single finger joint"), thumbBaseRate=channel("THUMB_BASE_RATE", "deg/s", 100, 165, 165,
    "frame p99 and p99.9 of daily tasks; no gesture recording, so expressive holds the everyday value", ["glove"],
    "flexion or abduction rate at the base of the thumb"), thumbMcpRate=channel("THUMB_MCP_RATE", "deg/s", 80, 130, 130,
    "frame p99 and p99.9 of daily tasks; no gesture recording, so expressive holds the everyday value", ["glove"],
    "flexion rate of the middle thumb joint"), palmArchRate=channel("PALM_ARCH_RATE", "deg/s", 77, 123, 123,
    "frame p99 and p99.9 of daily tasks; no gesture recording, so expressive holds the everyday value", ["glove"],
    "arch rate of the little-finger side of the palm"), headRate=channel("HEAD_RATE", "deg/s", 215, 330, 415, P,
    ["mocap", "vigorous"], "head rotation relative to the thorax"), headAccel=channel("HEAD_ACCEL", "deg/s^2", 2800,
    6000, 8600, P, ["mocap", "vigorous"], "head rotation acceleration relative to the thorax"),
    trunkRate=channel("TRUNK_RATE", "deg/s", 170, 220, 260, P, ["mocap", "vigorous"], "thorax rotation in space"),
    trunkAccel=channel("TRUNK_ACCEL", "deg/s^2", 2100, 5000, 7100, P, ["mocap", "vigorous"],
    "thorax rotation acceleration in space"), rootSpeed=channel("ROOT_SPEED", "m/s", 1.5, 1.9, 1.9,
    "p90 / p99 of walking clip peaks; usual and fast walking average 1.31 and 1.72 m/s", ["mocap", "walkSpeed"],
    "horizontal pelvis speed"), rootAccel=channel("ROOT_ACCEL", "m/s^2", 5.6, 7.1, 7.1,
    "p90 / p99 of walking clip peaks", ["mocap"], "horizontal pelvis acceleration"), headingRate=channel("HEADING_RATE",
    "deg/s", 185, 240, 240, "p90 / p99 of walking and turning clip peaks; turns while walking peak near 132 deg/s",
    ["mocap", "gaitTurn"], "pelvis heading rate"), pelvisVerticalSpeed=channel("PELVIS_VERTICAL_SPEED", "m/s", 0.7, 1.2,
    1.2, "median sit-stand peak (0.66); p99 of everyday clip peaks", ["mocap"], "vertical pelvis speed"),
    pelvisVerticalAccel=channel("PELVIS_VERTICAL_ACCEL", "m/s^2", 5, 10, 11, P, ["mocap", "vigorous"],
    "vertical pelvis acceleration"), armJump=channel("ARM_JUMP", "deg", 1.0, 1.0, 1.5, JUMP, ["mocap"],
    "one-frame arm step beyond its neighbours"), headJump=channel("HEAD_JUMP", "deg", 1.0, 1.0, 1.5, JUMP, ["mocap"],
    "one-frame head step beyond its neighbours"), pelvisJump=channel("PELVIS_JUMP", "mm", 3, 3, 5, JUMP, ["mocap"],
    "one-frame pelvis step beyond its neighbours")))

def motionLimit(name, tier=undefined):
    if tier is undefined:
        tier = "everyday"
    row = at(MOTION_LIMITS, name)
    if not row:
        raise RangeError(f"Unknown motion channel \"{text(name)}\"")
    if not includes(MOTION_TIERS, tier):
        raise RangeError(f"Unknown motion tier \"{tier}\"")
    return row[tier]

# ── Minimum-jerk profile constants (Flash & Hogan, 1985) ────────────────────
# Peak over mean speed of a minimum-jerk stroke, reached at u = 0.5.
MIN_JERK_PEAK_SPEED = 1.875
# Peak acceleration times T^2 / distance, reached at u = 0.5 -/+ sqrt(3) / 6.
MIN_JERK_PEAK_ACCEL = 10 / math.sqrt(3)

def minJerkAccel(u):
    """Second derivative of the minimum-jerk step: 60u - 180u^2 + 120u^3."""
    x = clamp(u, 0, 1)
    return 60 * x * (1 - x) * (1 - 2 * x)

def minJerkPeaks(distance, duration, out=None):
    """Peak speed and acceleration of a minimum-jerk stroke of `distance` over `duration`."""
    if not duration > 0:
        raise RangeError("Expected a positive duration")
    res = out or Obj(speed=0, accel=0)
    d = abs(distance)
    res.speed = div(MIN_JERK_PEAK_SPEED * d, duration)
    res.accel = div(MIN_JERK_PEAK_ACCEL * d, duration * duration)
    return res

def planMinJerkDuration(distance, maxSpeed, maxAccel=undefined):
    """Shortest minimum-jerk duration that respects a speed limit and an optional acceleration limit."""
    if maxAccel is undefined:
        maxAccel = math.inf
    if not maxSpeed > 0 or not maxAccel > 0:
        raise RangeError("Expected positive limits")
    d = abs(distance)
    return max(div(MIN_JERK_PEAK_SPEED * d, maxSpeed), math.sqrt(div(MIN_JERK_PEAK_ACCEL * d, maxAccel)))

def planJointDuration(angle, opts=undefined):
    """Shortest minimum-jerk duration for a joint rotation of `angle` radians at a tier.
    `joint` is `arm`, `elbow`, `head`, `trunk`, `forearmTwist`, `wrist` or `fingerJoint`.
    """
    joint, tier = fields(opts, joint="arm", tier="calm")
    accel = at(MOTION_LIMITS, f"{joint}Accel")
    return planMinJerkDuration(abs(angle) / DEG, motionLimit(f"{joint}Rate", tier), at(accel,
        tier) if accel else math.inf)

def positive(value, label, *_):
    if not is_finite(value) or value <= 0:
        raise RangeError(f"Expected a positive {text(label)}")
    return value

# Information rates in bit/s for speeded aiming (Langolf et al., 1976).
FITTS_RATE = freeze_data(Obj(arm=10, wrist=23, finger=38))

def fittsMovementTime(amplitude, width, limb="arm"):
    """Speeded aiming time from Fitts' index of difficulty log2(2A / W): a floor, not a comfortable pace."""
    rate = at(FITTS_RATE, limb)
    if not rate:
        raise RangeError("Expected arm, wrist or finger")
    positive(width, "target width")
    if not amplitude > 0:
        return 0
    return div(max(0, math.log2(div(2 * amplitude, width))), rate)

def planReachDuration(path, opts=undefined):
    """Self-paced duration of a hand movement along `path` metres: T = 1.11 path^0.4 / vigor.
    The exponent and gain invert the measured law peak speed = 1.69 path^0.6 through the
    minimum-jerk peak factor. `targetWidth` (m) never lets the result fall below Fitts' time.
    """
    vigor, targetWidth, limb = fields(opts, vigor=1, targetWidth=None, limb="arm")
    positive(vigor, "vigor")
    d = max(0, path)
    pace = div(1.11 * power(d, 0.4), vigor)
    return pace if nil(targetWidth) else max(pace, fittsMovementTime(d, targetWidth, limb))

def planHeadTurnDuration(angle, opts=undefined):
    """Self-paced duration of a head turn of `angle` radians: T = 0.175 degrees^0.38 / vigor."""
    opts = default(opts, Obj())
    vigor = opts.vigor
    if vigor is undefined:
        vigor = 1
    positive(vigor, "vigor")
    return div(0.175 * power(abs(angle) / DEG, 0.38), vigor)

TRANSFER_SECONDS = freeze_data(Obj(stand=1.91, sit=1.97))

def planSitStandDuration(opts=undefined):
    """Self-paced chair transfer time: 1.91 s to rise, 1.97 s to descend (Kerr et al., 1997)."""
    direction, vigor = fields(opts, direction="stand", vigor=1)
    base = at(TRANSFER_SECONDS, direction)
    if not base:
        raise RangeError("Expected stand or sit")
    return div(base, positive(vigor, "vigor"))

# Mean outdoor walking speeds in m/s by described pace (Murtagh et al., 2021).
WALK_PACES = freeze_data(Obj(slow=0.82, usual=1.31, medium=1.47, fast=1.72))
REFERENCE_HEIGHT = 1.72
# Step length over cadence, m per step/min, constant across speeds (Luecha et al., 2022).
WALK_RATIO = 0.00577

def planGait(opts=undefined, out=None):
    """Speed (m/s), cadence (steps/min) and step length (m) for a pace name or a speed.
    Height scales speed by sqrt(h) and step length by h, which keeps the Froude number constant.
    """
    height, pace = fields(opts, height=REFERENCE_HEIGHT, pace="usual")
    h = positive(height, "height") / REFERENCE_HEIGHT
    reference = div(positive(pace, "speed"), math.sqrt(h)) if is_number(pace) else WALK_PACES[pace]
    if not reference:
        raise RangeError("Expected slow, usual, medium, fast or a speed in m/s")
    cadence = math.sqrt(60 * reference / WALK_RATIO)
    res = out or Obj(speed=0, cadence=0, stepLength=0)
    res.speed = reference * math.sqrt(h)
    res.cadence = div(cadence, math.sqrt(h))
    res.stepLength = WALK_RATIO * cadence * h
    return res

def cruisePeak(cruise):
    return div(1, 1 - clamp(cruise, 0.08, 0.5))

def planWalkDuration(length, opts=undefined):
    """Walk time for `length` metres when the body follows `evalCosCruise(u, cruise)`, so the
    plateau, not the average, matches the requested pace.
    """
    height, pace, cruise = fields(opts, height=REFERENCE_HEIGHT, pace="usual", cruise=0.3)
    return div(max(0, length) * cruisePeak(cruise), planGait(Obj(height=height, pace=pace)).speed)

def planTurnDuration(angle, opts=undefined):
    """Turn-in-place time when heading follows `evalCosCruise(u, cruise)` and peaks at `peakRateDeg`."""
    peakRateDeg, cruise = fields(opts, peakRateDeg=132, cruise=0.22)
    return div(abs(angle) / DEG * cruisePeak(cruise), positive(peakRateDeg, "turn rate"))

def evalPowerLawSpeed(curvature, opts=undefined):
    """Two-thirds power law: tangential speed = gain * curvature^exponent, capped at `maxSpeed`.
    The exponent is -1/3 for ellipses and ranges from 0 to -2/3 with shape (Huh & Sejnowski, 2015).
    """
    gain, exponent, maxSpeed = fields(opts, gain=1, exponent=undefined, maxSpeed=math.inf)
    if exponent is undefined:
        exponent = -1 / 3
    if not maxSpeed > 0 or not gain > 0 or exponent > 0:
        raise RangeError("Expected positive gain, positive cap and nonpositive exponent")
    k = abs(curvature)
    return min(maxSpeed, gain * power(k, exponent)) if k > 1e-9 else maxSpeed

def framesForDuration(seconds, fps=60):
    """Whole frames that cover `seconds`, never shorter than requested."""
    return max(1, math.ceil(seconds * positive(fps, "frame rate") - 1e-9))


__all__ = ["MOTION_SOURCES", "MOTION_TIERS", "PROVISIONAL_TIERS", "MOTION_LIMITS", "motionLimit", "MIN_JERK_PEAK_SPEED",
    "MIN_JERK_PEAK_ACCEL", "minJerkAccel", "minJerkPeaks", "planMinJerkDuration", "planJointDuration",
    "fittsMovementTime", "planReachDuration", "planHeadTurnDuration", "planSitStandDuration", "WALK_PACES", "planGait",
    "planWalkDuration", "planTurnDuration", "evalPowerLawSpeed", "framesForDuration"]
