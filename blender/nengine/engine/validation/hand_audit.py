# SPDX-License-Identifier: MIT
# Translated from src/validation/hand_audit.js. Do not edit.
"""NEngine Articulated Hand Audits — Joint Range, Joint Rate, Self-Overlap & Object Penetration

All audits read plain joint vectors or hand shapes with `joints`, so they run without a
scene. Gaps come from spheres inscribed in the phalanges; a small negative gap is soft
tissue under contact, a large one is a finger passing through something.
"""
import math
from ..js import (JsTypeError, Obj, RangeError, at, div, fields, get, includes, length, max_pair, min_pair, rem, take,
    truthy, undefined)
from ..characters.hand_model import (HAND_DIGITS, HAND_FORM, HAND_JOINTS, HAND_JOINT_COUNT, HAND_JOINT_LIMITS,
    HAND_RATE_LIMITS, abductionFreedom, createHandFrame, createHandJoints, digitGap, palmGap, readHandShape,
    solveHandFrame)
from ..characters.hand_grasp import graspGap
from .proof import withChecked

# Overlap tolerated as compressed skin, metres at `RIG.height`.
HAND_CONTACT_TOLERANCE = 0.0012

RANGE_SLACK = 1e-9

def jointsOf(value, out=undefined):
    if out is undefined:
        out = createHandJoints()
    if value and not get(value, "joints") and length(value) == HAND_JOINT_COUNT:
        return value
    if not value or not get(value, "joints") and not get(value, "grasp"):
        raise JsTypeError("hand audit: expected joints or a hand shape")
    return readHandShape(value, out, [0, 0, 0])

def auditHandRange(value=undefined):
    """Checks every joint against its range of motion, with abduction narrowing as the MCP flexes."""
    q = jointsOf(value)
    violations = []
    for i in range(HAND_JOINT_COUNT):
        min_, max_ = take(HAND_JOINT_LIMITS[i], 2)
        if i >= 4 and i < 20 and rem(i - 4, 4) == 1:
            free = abductionFreedom(at(q, i - 1))
            min_ *= free
            max_ *= free
        if not (q[i] >= min_ - RANGE_SLACK and q[i] <= max_ + RANGE_SLACK):
            violations.append(Obj(joint=HAND_JOINTS[i], value=q[i], min=min_, max=max_))
    return Obj(ok=len(violations) == 0, violations=violations)

def auditHandRates(sample=undefined, opts=undefined):
    """Samples `sample(t, index)` at `fps` over `duration` seconds and compares each joint speed with a
    tier of `HAND_RATE_LIMITS`. `slack` allows for finite differencing.
    """
    duration, fps, tier, limits, slack = fields(opts, duration=undefined, fps=120, tier="everyday", limits=undefined,
        slack=1.02)
    if limits is undefined:
        limits = HAND_RATE_LIMITS[tier]
    if not truthy(limits):
        raise RangeError(f"auditHandRates: unknown rate tier '{tier}'")
    if not duration > 0:
        raise RangeError("auditHandRates: duration must be positive")
    prev = createHandJoints()
    next_ = createHandJoints()
    peak = createHandJoints()
    n = max_pair(2, math.ceil(duration * fps))
    dt = duration / n
    prev.set(jointsOf(sample(0, 0)))
    for i in range(1, n + 1):
        next_.set(jointsOf(sample(i * dt, i)))
        for j in range(HAND_JOINT_COUNT):
            peak[j] = max_pair(peak[j], div(abs(next_[j] - prev[j]), dt))
        prev.set(next_)
    violations = []
    ratio = 0
    for j in range(HAND_JOINT_COUNT):
        ratio = max_pair(ratio, div(peak[j], limits[j]))
        if peak[j] > limits[j] * slack:
            violations.append(Obj(joint=HAND_JOINTS[j], peak=peak[j], limit=limits[j]))
    return withChecked(Obj(ok=len(violations) == 0, ratio=ratio, peak=peak, violations=violations),
        Obj(joints=HAND_JOINT_COUNT, steps=n), Obj(name="auditHandRates"))

def auditHandSelfOverlap(value=undefined, opts=undefined):
    """Checks fingers and thumb against each other and against the palm, for one hand `form`."""
    tolerance, form = fields(opts, tolerance=HAND_CONTACT_TOLERANCE, form=HAND_FORM)
    q = jointsOf(value)
    frame = solveHandFrame(q, createHandFrame(form))
    violations = []
    deepest = math.inf
    def note(a, b=undefined, gap=undefined, *_):
        nonlocal deepest
        deepest = min_pair(deepest, gap)
        if gap < -tolerance:
            violations.append(Obj(between=[a, b], depth=-gap))
    for a in range(5):
        for b in range(a + 1, 5):
            note(HAND_DIGITS[a], HAND_DIGITS[b], digitGap(frame, a, b))
        note(HAND_DIGITS[a], "palm", palmGap(frame, a, q))
    return Obj(ok=len(violations) == 0, gap=deepest, violations=violations)

def auditHandObjectContact(value=undefined, object_=undefined, opts=undefined):
    """Checks every phalanx against a grasp object. `touching` lists digits that must also reach
    it, within `reach` metres.
    """
    tolerance, touching, reach, form = fields(opts, tolerance=HAND_CONTACT_TOLERANCE, touching=[], reach=0.002,
        form=HAND_FORM)
    q = jointsOf(value)
    frame = solveHandFrame(q, createHandFrame(form))
    gaps = [graspGap(frame, d, object_) for d, _ in enumerate(HAND_DIGITS)]
    violations = []
    for d, gap in enumerate(gaps):
        if gap < -tolerance:
            violations.append(Obj(digit=HAND_DIGITS[d], kind="penetration", depth=-gap))
        if includes(touching, d) and gap > reach:
            violations.append(Obj(digit=HAND_DIGITS[d], kind="missing contact", gap=gap))
    return Obj(ok=len(violations) == 0, gaps=gaps, violations=violations)

