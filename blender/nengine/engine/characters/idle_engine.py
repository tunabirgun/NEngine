# SPDX-License-Identifier: MIT
# Translated from src/characters/idle_engine.js. Do not edit.
"""NEngine Living Idle Engine

Frame-pure, seek-safe procedural respiration, dwell gaze, sighs, nods, micro-habits,
and social acknowledgement. Integrates `evalBreathCycle` (asymmetric ~41% inhale /
~59% passive exhale with exertion, speech-phrase readiness, and tabletop wrist-lock)
and `distributeSpine` (White & Panjabi 3-bone spine splitting) from `src/kinematics/`.

`loopPeriod`: `null` (essays, irrational-ratio non-repeating drift) or `> 0`
(seamless loops where every oscillator snaps to an integer cycle count).
"""
import math
from ..js import (JsTypeError, Obj, RangeError, Set, at as js_at, char_code, define_property, div, entries, every,
    fields, freeze_data, iround, is_finite, is_object, length, merge, nil, number, omit, rem, sign, take, undefined)
from ..core.math import (clamp, hashSeed, hash01, tau, pi, sin)
from ..kinematics.index import evalBreathCycle, distributeSpine, planHeadTurnDuration

IRRATIONAL_RATIOS = freeze_data([1.0, 1.6180339887, 2.4142135624, 3.3027756377])
DEFAULT_WEIGHTS = freeze_data([0.58, 0.24, 0.12, 0.06])

def quintic(x, *_):
    t = clamp(x)
    return t * t * t * (10 + t * (-15 + 6 * t))

def wrapLoop(t, loopPeriod):
    if not loopPeriod > 0:
        return t
    r = rem(rem(t, loopPeriod) + loopPeriod, loopPeriod)
    return 0 if abs(r - loopPeriod) < 1e-12 else r

IDLE_PERSONALITIES = freeze_data(Obj(calm=freeze_data(Obj(breathRate=0.9, breathAmp=0.92, sighDepth=1.05, gazeRate=0.82,
    gazeAmp=0.85, gestureFreq=0.72, gestureAmp=0.85, weightShiftAmp=0.85, pitchBias=0.0, dwellScale=1.18)),
    reflective=freeze_data(Obj(breathRate=1.0, breathAmp=1.0, sighDepth=1.15, gazeRate=1.0, gazeAmp=1.0,
    gestureFreq=1.0, gestureAmp=1.0, weightShiftAmp=1.0, pitchBias=0.015, dwellScale=1.0)),
    restless=freeze_data(Obj(breathRate=1.14, breathAmp=1.08, sighDepth=0.95, gazeRate=1.28, gazeAmp=1.15,
    gestureFreq=1.26, gestureAmp=1.12, weightShiftAmp=1.2, pitchBias=-0.005, dwellScale=0.8)),
    poised=freeze_data(Obj(breathRate=0.94, breathAmp=0.86, sighDepth=0.75, gazeRate=0.86, gazeAmp=0.88,
    gestureFreq=0.8, gestureAmp=0.86, weightShiftAmp=0.76, pitchBias=-0.025, dwellScale=1.15)),
    warm=freeze_data(Obj(breathRate=1.04, breathAmp=1.04, sighDepth=1.0, gazeRate=1.06, gazeAmp=1.08, gestureFreq=1.18,
    gestureAmp=1.12, weightShiftAmp=1.05, pitchBias=0.01, dwellScale=0.94)), weary=freeze_data(Obj(breathRate=0.84,
    breathAmp=1.16, sighDepth=1.45, gazeRate=0.74, gazeAmp=0.82, gestureFreq=0.65, gestureAmp=0.78, weightShiftAmp=0.9,
    pitchBias=0.045, dwellScale=1.28)), alert=freeze_data(Obj(breathRate=1.08, breathAmp=0.94, sighDepth=0.7,
    gazeRate=1.22, gazeAmp=1.16, gestureFreq=1.05, gestureAmp=0.96, weightShiftAmp=0.92, pitchBias=-0.02,
    dwellScale=0.86))))

def gaze(rows, *_):
    def fn(side=undefined, partner=undefined, *_):
        def fn_2(item_2):
            y, p, r, toPartner = take(item_2, 4)
            return [(partner if toPartner else 0) + side * y, p, -side * r]
        return [fn_2(v) for v in rows]
    return fn

CORE_IDLE_PRESETS = Obj(standing_contemplative=freeze_data(Obj(posture="standing", personality="reflective",
    torsoPitch=0.045, headPitch=0.065, weightShift=0.014, breathHz=0.19, dwell=7.6, gaze=gaze([[0.02, 0.06, -0.015],
    [0.22, 0.04, 0.02], [-0.14, 0.11, -0.02], [0.08, -0.02, 0.01]]))),
    standing_waiting=freeze_data(Obj(posture="standing", personality="calm", torsoPitch=0.02, headPitch=0.01,
    weightShift=0.017, breathHz=0.21, dwell=6.2, gaze=gaze([[0, 0, 0], [0.24, -0.02, 0.012], [-0.22, 0.01, -0.012],
    [0.05, 0.08, -0.015]]))), standing_lecturer=freeze_data(Obj(posture="standing", personality="poised",
    torsoPitch=0.028, headPitch=0.005, weightShift=0.015, breathHz=0.2, dwell=5.0, gaze=gaze([[0.18, -0.03, 0.01],
    [-0.2, -0.02, -0.01], [0.04, 0.04, 0], [0.3, 0.0, 0.015]]))), standing_observant=freeze_data(Obj(posture="standing",
    personality="alert", torsoPitch=-0.01, headPitch=-0.018, weightShift=0.011, breathHz=0.22, dwell=5.6,
    gaze=gaze([[0.04, 0.08, 0], [0.3, -0.02, 0.02], [-0.28, 0.01, -0.02], [0.1, 0.1, 0.01]]))),
    standing_relaxed_shift=freeze_data(Obj(posture="standing", personality="warm", torsoPitch=0.032, headPitch=0.02,
    weightShift=0.019, breathHz=0.2, dwell=6.6, gaze=gaze([[0.04, 0.08, 0], [0.26, -0.02, 0.02], [-0.2, 0.01, -0.02],
    [0.1, 0.1, 0.01]]))), seated_solitude=freeze_data(Obj(posture="seated", personality="reflective", torsoPitch=-0.065,
    headPitch=0.06, breathHz=0.18, dwell=8.4, gaze=gaze([[0.36, 0.05, 0.02], [0.5, 0.01, 0.03], [0.24, 0.09, 0.01],
    [0.42, 0.03, 0.02]]))), seated_window_gaze=freeze_data(Obj(posture="seated", personality="calm", torsoPitch=-0.075,
    headPitch=0.025, breathHz=0.175, dwell=9.2, torsoShare=0.34, gaze=gaze([[0.52, -0.01, 0.025], [0.6, 0.03, 0.032],
    [0.4, 0.06, 0.015], [0.48, 0.0, 0.02]]))), seated_desk_writer=freeze_data(Obj(posture="seated",
    personality="reflective", torsoPitch=0.16, headPitch=0.3, breathHz=0.185, dwell=8.0, wristLock=True,
    gaze=gaze([[0.1, 0.06, -0.01], [0.02, 0.1, 0], [0.16, 0.02, 0.012], [0.06, 0.08, 0]]))),
    seated_chin_rest=freeze_data(Obj(posture="seated", personality="reflective", torsoPitch=0.145, headPitch=0.065,
    breathHz=0.175, dwell=8.5, wristLock=True, gaze=gaze([[0.32, 0.05, 0.03], [0.44, 0.02, 0.04], [0.24, 0.09, 0.02],
    [0.38, 0.04, 0.03]]))), conversation_speaker=freeze_data(Obj(posture="any", personality="warm", torsoPitch=0.06,
    headPitch=0.015, weightShift=0.012, breathHz=0.23, dwell=4.6, nod=[5.2, 0.34, 0.9, 1, 0.058], gaze=gaze([[0, -0.01,
    0.015, 1], [0.16, -0.04, -0.02, 1], [-0.14, 0.02, 0.025, 1], [0.04, 0.04, -0.01, 1]]))),
    conversation_listener=freeze_data(Obj(posture="any", personality="calm", torsoPitch=0.04, headPitch=0.025,
    weightShift=0.01, breathHz=0.195, dwell=5.4, nod=[6.2, 0.34, 0.9, 2, 0.075], gaze=gaze([[0, 0.01, -0.045, 1], [0.06,
    -0.01, 0.035, 1], [-0.05, 0.03, -0.05, 1], [0, 0, -0.02, 1]]))), seated_reader=freeze_data(Obj(posture="seated",
    personality="calm", torsoPitch=0.1, headPitch=0.24, breathHz=0.18, dwell=9.0, gaze=gaze([[0.05, 0.05, 0], [-0.06,
    0.08, 0], [0.02, 0.0, 0.01], [0.3, -0.12, 0.02]]))))

EXTENDED_IDLE_PRESETS = freeze_data(Obj(standing_atelier_watch=freeze_data(Obj(posture="standing", personality="alert",
    torsoPitch=0.032, headPitch=0.055, weightShift=0.013, breathHz=0.21, dwell=4.4, torsoShare=0.24,
    gazePulse=freeze_data([3.8, 0.26, 0.85, 0.045]), gaze=gaze([[0.0, 0.04, 0.0], [0.22, 0.02, 0.016], [-0.18, 0.07,
    -0.014], [0.1, -0.03, 0.01], [-0.08, 0.09, -0.01]]))), seated_craftsman=freeze_data(Obj(posture="seated",
    personality="poised", torsoPitch=0.14, headPitch=0.24, breathHz=0.18, dwell=8.8, wristLock=True, torsoShare=0.2,
    gaze=gaze([[0.04, 0.05, -0.008], [-0.05, 0.07, 0.008], [0.14, 0.02, 0.012], [0.0, 0.09, 0.0]]))),
    standing_balcony_lean=freeze_data(Obj(posture="standing", personality="calm", torsoPitch=0.085, headPitch=-0.015,
    weightShift=0.018, breathHz=0.17, dwell=9.6, torsoShare=0.25, gaze=gaze([[0.06, -0.01, 0.012], [0.28, -0.025,
    0.022], [-0.22, 0.015, -0.018], [0.14, 0.035, 0.01]]))), seated_listener_nod=freeze_data(Obj(posture="seated",
    personality="warm", torsoPitch=0.055, headPitch=0.03, breathHz=0.19, dwell=5.8, torsoShare=0.24,
    nod=freeze_data([5.4, 0.3, 0.92, 2, 0.068]), gaze=gaze([[0.0, 0.01, -0.032, 1], [0.07, -0.01, 0.026, 1], [-0.06,
    0.025, -0.036, 1], [0.02, 0.0, -0.015, 1]])))))

ALL_IDLE_PRESETS = freeze_data(merge(CORE_IDLE_PRESETS, EXTENDED_IDLE_PRESETS))

# Keep the 12 core presets enumerable for backwards-compatible key-count contracts
# while exposing all 4 extended organic profiles directly on `IDLE_PRESETS`.
_idlePresets = merge(CORE_IDLE_PRESETS)
for k, v in entries(EXTENDED_IDLE_PRESETS):
    define_property(_idlePresets, k, Obj(value=v, enumerable=False, writable=False, configurable=False))
IDLE_PRESETS = freeze_data(_idlePresets)

def resolveIdlePersona(seed=undefined, personality=undefined, *_):
    """Resolves a seeded, slightly individualised version of a named idle personality."""
    if seed is undefined:
        seed = 0
    if personality is undefined:
        personality = "reflective"
    custom = personality and is_object(personality)
    name = (personality.base if js_at(IDLE_PERSONALITIES, personality.base)
        else "reflective") if custom else personality if js_at(IDLE_PERSONALITIES, personality) else "reflective"
    base = IDLE_PERSONALITIES[name]
    u = [hash01(seed, 101 + i * 37) for i in range(10)]
    def pick(key, jitter=undefined, lo=undefined, hi=undefined):
        raw = personality[key] if custom and is_finite(personality[key]) else base[key]
        return clamp(raw * (1 + jitter * (2 * hash01(seed, 409 + length(key) * 19 + char_code(key, 0) * 7) - 1)), lo,
            hi)
    return freeze_data(Obj(seed=seed, name=name, u=freeze_data(u), phases=freeze_data([v * tau for v in u]),
        dominantHand="right" if u[0] >= 0.35 else "left", side=1 if u[1] >= 0.5 else -1, breathRate=pick("breathRate",
        0.06, 0.65, 1.45), breathAmp=pick("breathAmp", 0.07, 0.55, 1.5), sighDepth=pick("sighDepth", 0.08, 0.4, 1.75),
        gazeRate=pick("gazeRate", 0.08, 0.55, 1.5), gazeAmp=pick("gazeAmp", 0.08, 0.55, 1.45),
        gestureFreq=pick("gestureFreq", 0.08, 0.45, 1.55), gestureAmp=pick("gestureAmp", 0.07, 0.5, 1.45),
        weightShiftAmp=pick("weightShiftAmp", 0.08, 0.45, 1.45), pitchBias=base.pitchBias + (u[3] - 0.5) * 0.016,
        dwellScale=pick("dwellScale", 0.08, 0.65, 1.55)))

def evalIdleOscillator(t, opts=undefined, *_):
    """Sum of sines at irrational frequency ratios in [-1, 1]; when `loopPeriod > 0`,
    every partial snaps to a distinct integer harmonic so `f(0) === f(loopPeriod)`.
    """
    seed, salt, loopPeriod, freqHz, ratios, weights, phase = fields(opts, seed=0, salt=0, loopPeriod=None, freqHz=0.2,
        ratios=IRRATIONAL_RATIOS, weights=DEFAULT_WEIGHTS, phase=0)
    loop = number(loopPeriod) > 0
    tv = wrapLoop(t, loopPeriod) if loop else t
    used = Set() if loop else None
    acc = 0
    sum = 0
    for i in range(min(len(ratios), len(weights))):
        ph = phase + hash01(seed, salt + 73 * (i + 1)) * tau
        angle = undefined
        if loop:
            k = max(1, iround(freqHz * ratios[i] * loopPeriod))
            while used.has(k):
                k += 1
            used.add(k)
            angle = tau * k * div(tv, loopPeriod) + ph
        else:
            angle = tau * freqHz * ratios[i] * tv + ph
        acc += weights[i] * sin(angle)
        sum += abs(weights[i])
    return acc / sum if sum > 1e-9 else 0

def evalIdleWindow(t, start, duration, opts=undefined, *_):
    """Smooth quintic plateau window in [0, 1] over one event of `duration` seconds from `start`."""
    loopPeriod, rise, fall = fields(opts, loopPeriod=None, rise=0.28, fall=0.3)
    if not duration > 1e-6:
        return 0
    age = t - start
    if number(loopPeriod) > 0:
        age = wrapLoop(t, loopPeriod) - wrapLoop(start, loopPeriod)
        if age < 0:
            age += loopPeriod
    if age <= 0 or age >= duration:
        return 0
    u = div(age, duration)
    if u < rise:
        return quintic(div(u, rise))
    if u <= 1 - fall:
        return 1
    return 1 - quintic(div(u - (1 - fall), fall))

def createReactionTrack(events, opts=undefined):
    """Compile authored cues (seconds) into an actor's response envelope.
    Per-cue overrides let partners follow the same event at different latencies.
    Combine overlapping reactions as a bounded union, preserving smooth releases.
    """
    delay, rise, hold, fall, weight, loopPeriod = fields(opts, delay=0, rise=0.5, hold=1, fall=0.8, weight=1,
        loopPeriod=None)
    if not nil(loopPeriod) and not (is_finite(loopPeriod) and number(loopPeriod) > 0):
        raise RangeError("Expected a positive loop period")
    def fn(event):
        at, lag, attack, dwell, release, strength = fields(event, at=undefined, delay=delay, rise=rise, hold=hold,
            fall=fall, weight=weight)
        duration = attack + dwell + release
        if not every([at, lag, attack, dwell, release, strength, at + lag, duration],
                is_finite) or attack <= 0 or release <= 0 or dwell < 0 or strength < 0 or strength > 1 or duration <= 1e-6 or not nil(loopPeriod) and duration > number(loopPeriod):
            raise RangeError("Invalid reaction timing or weight")
        return Obj(start=at + lag, duration=duration, strength=strength, shape=Obj(rise=div(attack, duration),
            fall=div(release, duration), loopPeriod=loopPeriod))
    cues = [fn(v) for v in events]

    def evaluate_2(time=undefined, *_):
        if not is_finite(time):
            raise JsTypeError("Expected a finite reaction time")
        rest = 1
        for i in range(len(cues)):
            cue = cues[i]
            rest *= 1 - cue.strength * evalIdleWindow(time, cue.start, cue.duration, cue.shape)
        return 1 - rest
    return evaluate_2

def createExchange(turns, options=undefined):
    """Complementary gesture weights for authored two-person exchanges, with independent replies."""
    if options is undefined:
        options = Obj()
    lanes = [[], []]
    for turn in turns:
        if turn.speaker != 0 and turn.speaker != 1:
            raise RangeError("Expected partner 0 or 1")
        lanes[turn.speaker].append(turn)
        if turn.reply:
            src = turn.reply
            after = src.after
            response = omit(src, "after")
            if not is_finite(after) or after < 0:
                raise RangeError("Invalid reply delay")
            js_at(lanes, 1 - turn.speaker).append(merge(response, at=turn.at + after))
    return [createReactionTrack(lane, options) for lane in lanes]

def evalIdleEvents(t, opts=undefined, *_):
    """Non-periodic hashed event stream: one jittered window per cell of `period` seconds."""
    seed, salt, loopPeriod, period, duty, rise, fall, chance = fields(opts, seed=0, salt=17, loopPeriod=None, period=14,
        duty=0.36, rise=0.28, fall=0.3, chance=1)
    loop = number(loopPeriod) > 0
    count = max(1, iround(div(loopPeriod, period))) if loop else 0
    slot = div(loopPeriod, count) if loop else max(1.2, period)
    tv = wrapLoop(t, loopPeriod) if loop else t
    cell = math.floor(div(tv, slot))
    best = Obj(weight=0, u=0, variant=0.5)
    for dc in range(-1, 1 + 1):
        k = cell + dc
        if loop:
            k = rem(rem(k, count) + count, count)
        if hash01(seed, salt + k * 131 + 3) > chance:
            continue
        dur = min(slot * 0.86, max(0.8, slot * duty * (0.84 + 0.32 * hash01(seed, salt + k * 131 + 29))))
        start = k * slot + max(0.05, slot - dur) * (0.12 + 0.76 * hash01(seed, salt + k * 131 + 17))
        weight = evalIdleWindow(tv, start, dur, Obj(loopPeriod=loopPeriod, rise=rise, fall=fall))
        if weight > best.weight:
            age = tv - start
            if loop and age < 0:
                age += loopPeriod
            best = Obj(weight=weight, u=clamp(div(age, dur)), variant=hash01(seed, salt + k * 131 + 43))
    return best

def evalDwellGaze(t, waypoints, opts=undefined, *_):
    """Dwell gaze: rests on one hashed waypoint, then quintic-glides to the next. Returns `[yaw, pitch, roll]`.
    The glide lasts as long as a self-paced head turn of that size at `vigor`; an explicit `move`
    fraction of the dwell overrides it.
    """
    seed, salt, loopPeriod, dwell, move, vigor = fields(opts, seed=0, salt=511, loopPeriod=None, dwell=7.5, move=None,
        vigor=1)
    n = len(waypoints)
    if not n:
        return [0, 0, 0]
    if n == 1:
        return waypoints[0]
    loop = number(loopPeriod) > 0
    count = max(n, iround(loopPeriod / max(2.5, dwell))) if loop else 0
    step = div(loopPeriod, count) if loop else max(2.5, dwell)
    tv = wrapLoop(t, loopPeriod) if loop else t
    def pick(i, *_):
        m = rem(rem(i, count) + count, count) if loop else i
        prev = rem(rem(m - 1, count) + count, count) if loop else m - 1
        h = rem(hashSeed(seed, salt + m * 67), n)
        hp = rem(hashSeed(seed, salt + prev * 67), n)
        return rem(h + 1, n) if h == hp else h
    f = div(tv, step)
    seg = math.floor(f)
    frac = f - seg
    a = waypoints[pick(seg)]
    b = waypoints[pick(seg + 1)]
    share = min(0.5, div(planHeadTurnDuration(math.hypot(b[0] - a[0], b[1] - a[1]), Obj(vigor=vigor)),
        step)) if nil(move) else move
    w = 0 if not share > 0 or frac <= 1 - share else quintic(div(frac - (1 - share), share))
    return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w]

def evalIdleAcknowledge(t, opts=undefined, *_):
    """Social acknowledgement: brief glance toward a partner, subtle nod, and optional hand lift."""
    start, duration, loopPeriod, yaw, pitch, nod, roll, torsoShare, hand, handLift, intensity, style = fields(opts,
        start=0, duration=2.6, loopPeriod=None, yaw=0.46, pitch=-0.13, nod=0.11, roll=0.035, torsoShare=0.24,
        hand="right", handLift=0.026, intensity=1, style="thank_you")
    age = t - start
    if number(loopPeriod) > 0:
        age = wrapLoop(t, loopPeriod) - wrapLoop(start, loopPeriod)
        if age < 0:
            age += loopPeriod
    none = Obj(active=False, weight=0, headYaw=0, headPitch=0, headRoll=0, torsoYaw=0, torsoPitch=0, handLift=0,
        hand=hand)
    if intensity <= 1e-6 or age <= 0 or age >= duration:
        return none
    u = div(age, duration)
    glance = quintic(u / 0.28) if u < 0.28 else 1 if u <= 0.62 else 1 - quintic((u - 0.62) / 0.38)
    nodW = 0 if u <= 0.22 or u >= 0.72 else quintic((u - 0.22) / 0.225) if u < 0.445 else 1 - quintic((u - 0.445)
        / 0.275)
    handW = 0 if hand == "none" or style == "quiet_nod" or u <= 0.18 or u >= 0.76 else quintic((u - 0.18)
        / 0.2) if u < 0.38 else 1 if u <= 0.52 else 1 - quintic((u - 0.52) / 0.24)
    yawK = 0.55 if style == "quiet_nod" else 1.15 if style == "warm_greeting" else 1
    torsoYaw = intensity * yaw * yawK * torsoShare * glance
    return Obj(active=True, u=u, weight=max(glance, nodW, handW) * intensity, headYaw=intensity * yaw * yawK * glance
        - torsoYaw, headPitch=intensity * (pitch * glance + nod * nodW), headRoll=intensity * sign(yaw or 1) * roll
        * glance, torsoYaw=torsoYaw, torsoPitch=intensity * (-0.025 * glance + 0.018 * nodW),
        handLift=intensity * handLift * handW * (1.45 if style == "warm_greeting" else 1), hand=hand)

def evalIdleProfile(presetName=undefined, t=undefined, opts=undefined, *_):
    """Full living idle profile for a posture preset at time `t` (seconds).

    Uses `evalBreathCycle` for physiological asymmetric respiration (~41% inhale / ~59% passive
    exhale) with exertion, speech-phrase readiness, and `wristLock` tabletop grounding, plus
    `distributeSpine` for White & Panjabi 3-bone spine allocation.

    @param {string} [presetName='standing_contemplative']
    @param {number} [t=0]
    @param {object} [opts] - `{ seed, personality, loopPeriod, amp, side, partnerYaw, acknowledge,
      exertionFn, phraseStarts, phraseDurations, wristLock, scale }`
    """
    if presetName is undefined:
        presetName = "standing_contemplative"
    if t is undefined:
        t = 0
    if opts is undefined:
        opts = Obj()
    key = presetName if js_at(IDLE_PRESETS, presetName) else "standing_contemplative"
    spec = IDLE_PRESETS[key]
    seed, personality, loopPeriod, amp, side, partnerYaw, acknowledge, exertionFn, phraseStarts, phraseDurations, wristLock, scale = fields(opts,
        seed=0, personality=undefined, loopPeriod=None, amp=1, side=None, partnerYaw=0, acknowledge=None,
        exertionFn=None, phraseStarts=None, phraseDurations=None, wristLock=undefined, scale=1.0)
    if personality is undefined:
        personality = spec.personality
    if wristLock is undefined:
        wristLock = bool(spec.wristLock)
    a = clamp(amp, 0, 1.5)
    persona = resolveIdlePersona(seed, personality)
    tv = wrapLoop(t, loopPeriod) if number(loopPeriod) > 0 else t
    sd = side if side == 1 or side == -1 else persona.side
    def osc(salt, freqHz, phase, time=undefined, weights=undefined):
        if time is undefined:
            time = tv
        return evalIdleOscillator(time, merge(Obj(seed=seed, salt=salt, loopPeriod=loopPeriod, freqHz=freqHz,
            phase=phase), Obj(ratios=[1, 1.98, 2.97], weights=weights) if weights else Obj()))

    # Snap fundamental breath frequency to exact integer cycles when looping seamlessly.
    rawBreathHz = spec.breathHz * persona.breathRate
    breathHz = max(1, iround(rawBreathHz * loopPeriod)) / loopPeriod if number(loopPeriod) > 0 else rawBreathHz
    phaseOffset = persona.u[0]
    breathCycle = evalBreathCycle(tv, Obj(rateHz=breathHz, phaseOffset=phaseOffset,
        exertionFn=None if number(loopPeriod) > 0 else exertionFn, phraseStarts=None if number(loopPeriod) > 0
        else phraseStarts, phraseDurations=None if number(loopPeriod) > 0 else phraseDurations, wristLock=wristLock,
        scale=scale))
    breathCycleLag = evalBreathCycle(tv - 0.16, Obj(rateHz=breathHz, phaseOffset=phaseOffset,
        exertionFn=None if number(loopPeriod) > 0 else exertionFn, phraseStarts=None if number(loopPeriod) > 0
        else phraseStarts, phraseDurations=None if number(loopPeriod) > 0 else phraseDurations, wristLock=wristLock,
        scale=scale))

    # Centered [-1, 1] respiratory signal derived from asymmetric evalBreathCycle.
    breath = 2 * breathCycle.breath - 1
    breathLag = 2 * breathCycleLag.breath - 1

    sighEvent = evalIdleEvents(tv, Obj(seed=seed, salt=211, loopPeriod=loopPeriod, period=22 / max(0.7,
        persona.breathRate), duty=0.22, rise=0.34, fall=0.48, chance=0.85))
    sigh = sighEvent.weight * sin(pi * sighEvent.u) * persona.sighDepth
    slow = osc(37, 0.062 * persona.gazeRate, persona.phases[1])
    shift = div(math.tanh(1.55 * osc(53, 0.052 * persona.gestureFreq, persona.phases[2])),
        math.tanh(1.55)) * persona.weightShiftAmp

    points = spec.gaze(sd, partnerYaw)
    dwell = spec.dwell * persona.dwellScale
    now = evalDwellGaze(tv, points, Obj(seed=seed, loopPeriod=loopPeriod, dwell=dwell, vigor=persona.gazeRate))
    lag = evalDwellGaze(tv - 0.14, points, Obj(seed=seed, loopPeriod=loopPeriod, dwell=dwell, vigor=persona.gazeRate))
    microYaw = 0.022 * persona.gazeAmp * osc(613, 0.13 * persona.gazeRate, persona.phases[3])
    microPitch = 0.014 * persona.gazeAmp * osc(641, 0.15 * persona.gazeRate, persona.phases[4])

    # Attentive periodic micro-gaze pulses (e.g., watching a running atelier mechanism).
    pulseYaw = 0
    pulsePitch = 0
    if spec.gazePulse:
        pPeriod, pDuty, pChance, pAmp = take(spec.gazePulse, 4)
        pulseEv = evalIdleEvents(tv, Obj(seed=seed, salt=677, loopPeriod=loopPeriod, period=pPeriod / max(0.7,
            persona.gazeRate), duty=pDuty, rise=0.25, fall=0.35, chance=pChance))
        pulseSign = 1 if pulseEv.variant >= 0.5 else -1
        pulseYaw = pulseEv.weight * sin(pi * pulseEv.u) * pAmp * pulseSign * persona.gazeAmp
        pulsePitch = pulseEv.weight * sin(pi * pulseEv.u) * pAmp * 0.45 * persona.gazeAmp

    nodPeriod, nodDuty, nodChance, nodCycles, nodAmp = take(spec.nod or [14.5, 0.18, 0.65, 1, 0.022], 5)
    nodEvent = evalIdleEvents(tv, Obj(seed=seed, salt=709, loopPeriod=loopPeriod, period=nodPeriod, duty=nodDuty,
        rise=0.26, fall=0.3, chance=nodChance))
    nod = nodEvent.weight * sin(pi * nodCycles * nodEvent.u) * nodAmp * persona.gestureAmp
    habitA = evalIdleEvents(tv, Obj(seed=seed, salt=821, loopPeriod=loopPeriod, period=15 / max(0.65,
        persona.gestureFreq), duty=0.44, chance=0.92))
    habitB = evalIdleEvents(tv, Obj(seed=seed, salt=919, loopPeriod=loopPeriod, period=18.5 / max(0.65,
        persona.gestureFreq), duty=0.38, chance=0.86))
    ack = evalIdleAcknowledge(tv, merge(Obj(loopPeriod=loopPeriod),
        acknowledge)) if acknowledge else evalIdleAcknowledge(-1)
    quiet = clamp(1 - ack.weight * 0.85)
    seated = spec.posture == "seated"
    share = (0.26 if seated else 0.22) if nil(spec.torsoShare) else spec.torsoShare
    yawNow = (now[0] * persona.gazeAmp + microYaw + pulseYaw) * quiet
    yawLag = (lag[0] * persona.gazeAmp + microYaw + pulseYaw * 0.6) * quiet
    lean = 0.028 * slow if seated else 0.012 * slow

    torsoPitch = spec.torsoPitch + persona.pitchBias + a * (lean + breathCycle.thoracicPitch * persona.breathAmp - 0.028
        * sigh) + ack.torsoPitch
    torsoYaw = a * (yawLag * share + 0.012 * shift * (0.35 if seated else 1)) + ack.torsoYaw
    torsoRoll = a * ((0.014 * slow if seated else -0.022 * shift) + 0.006 * sin(persona.phases[5] + breath))
    shoulderBreath = a * (breathCycle.clavicleLift * persona.breathAmp + 0.0024 * scale * sigh)
    chestLift = a * (breathCycle.chestExpansion * persona.breathAmp + breathCycle.clavicleLift * 0.5 + 0.0065 * sigh)

    headPitch = spec.headPitch + a * ((now[1] * persona.gazeAmp + microPitch + pulsePitch) * quiet + 0.012
        * persona.breathAmp * breathLag + breathCycle.headReadinessPitch + 0.02 * sigh + nod * quiet) + ack.headPitch
    headYaw = a * (yawNow - yawLag * share) + ack.headYaw
    headRoll = a * (now[2] * persona.gazeAmp * quiet + 0.012 * osc(769, 0.09, persona.phases[6])) + ack.headRoll

    spineDistribution = distributeSpine(torsoPitch, torsoYaw, torsoRoll, Obj(gazeStabilize=0, pitchWeights=[0.42, 0.58,
        0.0], yawWeights=[0.14, 0.86, 0.0], rollWeights=[0.35, 0.65, 0.0]))

    return Obj(preset=key, posture=spec.posture, t=tv, persona=persona, side=sd, breath=breath * a * persona.breathAmp,
        breathCycle=breathCycle, shoulderBreath=shoulderBreath, wristLocked=breathCycle.wristLocked, sigh=sigh * a,
        weightShift=shift * a * (spec.weightShift or 0), slow=slow * a, torso=Obj(pitch=torsoPitch, yaw=torsoYaw,
        roll=torsoRoll, chestLift=chestLift, shoulderBreath=shoulderBreath), head=Obj(pitch=headPitch, yaw=headYaw,
        roll=headRoll), spineDistribution=spineDistribution, habits=Obj(primary=habitA.weight * a * quiet,
        primaryU=habitA.u, primaryVariant=habitA.variant, secondary=habitB.weight * a * quiet, secondaryU=habitB.u,
        secondaryVariant=habitB.variant), ankle=Obj(left=a * 0.028 * max(0, osc(1151, 0.068, persona.phases[7])),
        right=a * 0.028 * max(0, -osc(1187, 0.059, persona.phases[8]))) if seated else Obj(left=0, right=0), ack=ack)

idleEngine = freeze_data(Obj(IDLE_PRESETS=IDLE_PRESETS, EXTENDED_IDLE_PRESETS=EXTENDED_IDLE_PRESETS,
    ALL_IDLE_PRESETS=ALL_IDLE_PRESETS, IDLE_PERSONALITIES=IDLE_PERSONALITIES, resolveIdlePersona=resolveIdlePersona,
    evalIdleOscillator=evalIdleOscillator, evalIdleWindow=evalIdleWindow, evalIdleEvents=evalIdleEvents,
    evalDwellGaze=evalDwellGaze, evalIdleAcknowledge=evalIdleAcknowledge, evalIdleProfile=evalIdleProfile,
    evalBreathCycle=evalBreathCycle))
