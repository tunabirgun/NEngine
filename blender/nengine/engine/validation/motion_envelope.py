# SPDX-License-Identifier: MIT
# Translated from src/validation/motion_envelope.js. Do not edit.
"""NEngine Motion Envelope Audit (Pure CPU)

Samples figures on a frame-pure timeline at 60 Hz and checks speed, acceleration and one-frame
jumps against `MOTION_LIMITS`. Figures with articulated hands are also checked joint by joint;
drop the finger channels with `channels` to audit the body alone.

Differencing:
- Rates use the central difference (x[i+1] - x[i-1]) / 2h.
- Accelerations apply it twice, (x[i+2] - 2x[i] + x[i-2]) / 4h^2. The source recordings were
  reduced the same way, so measured values and limits share one estimator. Engine samples carry
  no sensor noise and need no filter.
- The estimator spreads a one-frame step over its neighbours and hides it from the rate limits.
  Jumps therefore use first differences: a step counts when it exceeds twice the larger step two
  frames before and after, and its size is the excess over that neighbour.
"""
import math
from ..js import (Float64Array, Int32Array, JsTypeError, Map, Obj, RangeError, Regex, Set, Uint8Array, at as js_at,
    bump, default, div, entries as js_entries, fields, fixed, flat, fold, freeze_data, get, i32, includes, irange,
    iround, is_finite, is_object, keys, length, max_pair, merge, min_pair, nil, number, omit, power, push, rem,
    remove_key, set_missing, text, truthy, u32, undefined, values as js_values, whole)
from . import audit_input as _audit_input
from ..core.three import THREE
from ..characters.clothing import restClothes
from ..characters.hand_model import HAND_JOINT_COUNT, HAND_RATE_CHANNELS
from .proof import withChecked
from ..kinematics.biomech import (MOTION_LIMITS, MOTION_TIERS, PROVISIONAL_TIERS, planHeadTurnDuration,
    framesForDuration)

SAMPLE_HZ = 60
H = div(1, SAMPLE_HZ)
TO_DEG = 180 / math.pi
MIN_SAMPLES = 7

# Column offsets of one track row. Side `s` is 0 (right) or 1 (left).
# per side: shoulder 3, elbow 3, wrist 3, hand forward 3, hand lateral 3, curl 1
MOTION_TRACK_LAYOUT = freeze_data(Obj(frame=0, pelvis=1, yaw=4, thorax=5, head=9, arm=13,
armStride=16, hand=45,  # per side: joint angles of an articulated hand in `HAND_JOINTS` order, zero for a mitt
handStride=HAND_JOINT_COUNT, stride=45 + 2 * HAND_JOINT_COUNT))
L = MOTION_TRACK_LAYOUT

_q = THREE.Quaternion()
_v = THREE.Vector3()
_m = THREE.Matrix4()

def createTrack(name, fingers=False):
    return Obj(name=name, fingers=fingers, count=0, data=Float64Array(L.stride * 256))

def reserveRow(track):
    need = (track.count + 1) * L.stride
    if need > length(track.data):
        grown = Float64Array(length(track.data) * 2)
        grown.set(track.data)
        track.data = grown
    return bump(track, "count", 1) * L.stride

def putV(d, o, v):
    d[o] = v.x

    d[o + 1] = v.y

    d[o + 2] = v.z

def putQ(d, o, q):
    d[o] = q.x
    d[o + 1] = q.y
    d[o + 2] = q.z
    d[o + 3] = q.w

def recordFigure(track, figure, frame):
    o = reserveRow(track)
    d = track.data
    root, body, hips = figure.root, figure.body, figure.hips
    d[o] = frame
    _m.multiplyMatrices(root.matrix, body.matrix)
    putV(d, o + L.pelvis, _v.copy(hips.position).applyMatrix4(_m))
    _q.copy(root.quaternion).multiply(hips.quaternion)
    d[o + L.yaw] = figure.pose.root.yaw + (figure.pose.hips.yaw or 0)
    _q.multiply(figure.lumbar.quaternion).multiply(figure.thoracic.quaternion)
    putQ(d, o + L.thorax, _q)
    _q.multiply(figure.cervical.quaternion).multiply(figure.head.quaternion)
    putQ(d, o + L.head, _q)
    for s in range(2):
        a = o + L.arm + s * L.armStride
        st = figure.state.hands[s]
        arm = figure.arms[s]
        putV(d, a, st.shoulder)
        putV(d, a + 3, st.elbow)
        putV(d, a + 6, st.wrist)
        _q.copy(root.quaternion).multiply(arm.end.quaternion).multiply(arm.rig.root.quaternion)
        putV(d, a + 9, _v.set(0, 0, 1).applyQuaternion(_q))
        putV(d, a + 12, _v.set(1, 0, 0).applyQuaternion(_q))
        d[a + 15] = default(get(figure.pose.hands[s].shape, "curl"), 0)
        if arm.rig.articulated:
            d.set(arm.rig.joints, o + L.hand + s * L.handStride)

# ── Channel evaluation over one uninterrupted segment ───────────────────────
def clampUnit(x):
    return -1 if x < -1 else 1 if x > 1 else x

def direction(d, stride=undefined, from_=undefined, to=undefined, i0=undefined, n=undefined, out=undefined):
    for i in irange(n):
        r = (i0 + i) * stride
        x = d[r + to] - d[r + from_]
        y = d[r + to + 1] - d[r + from_ + 1]
        z = d[r + to + 2] - d[r + from_ + 2]
        inv = 1 / (got if truthy(got := math.hypot(x, y, z)) else 1)
        out[i * 3] = x * inv
        out[i * 3 + 1] = y * inv
        out[i * 3 + 2] = z * inv
    return out

def toHeading(vec, yaw, n):
    """Express stage vectors in the pelvis heading frame."""
    for i in irange(n):
        c = math.cos(yaw[i])
        s = math.sin(yaw[i])
        x = vec[i * 3]
        z = vec[i * 3 + 2]
        vec[i * 3] = x * c - z * s
        vec[i * 3 + 2] = x * s + z * c
    return vec

def unwrap(a):
    for i in range(1, len(a)):
        d = a[i] - js_at(a, i - 1)
        a[i] = js_at(a, i - 1) + math.atan2(math.sin(d), math.cos(d))
    return a

def derivative(x, dim, n, order, scale):
    """Magnitude of the first (order 1) or doubled (order 2) central difference."""
    out = Float64Array(n)
    reach = order
    for i in irange(reach, n - reach):
        sum = 0
        for k in irange(dim):
            a = js_at(x, (i - reach) * dim + k)
            b = x[(i + reach) * dim + k]
            v = (b - a) / (2 * H) if order == 1 else (b - 2 * x[i * dim + k] + a) / (4 * H * H)
            sum += v * v
        out[i] = math.sqrt(sum) * scale
    return out

def quatContinuity(d, i0, n, offset):
    out = Float64Array(n * 4)
    sign = 1
    for i in irange(n):
        r = (i0 + i) * L.stride + offset
        if i:
            dot = 0
            for k in range(4):
                dot += js_at(out, (i - 1) * 4 + k) * d[r + k]
            sign = -1 if dot < 0 else 1
        for k in range(4):
            out[i * 4 + k] = sign * d[r + k]
    return out

def angularVelocity(q, n):
    """Spatial angular velocity 2 q' q*, rad/s, zero at the segment ends."""
    out = Float64Array(n * 3)
    for i in irange(1, n - 1):
        a = (i - 1) * 4
        b = i * 4
        c = (i + 1) * 4
        dx = (q[c] - q[a]) / (2 * H)
        dy = (q[c + 1] - q[a + 1]) / (2 * H)
        dz = (q[c + 2] - q[a + 2]) / (2 * H)
        dw = (q[c + 3] - q[a + 3]) / (2 * H)
        x = -q[b]
        y = -q[b + 1]
        z = -q[b + 2]
        w = js_at(q, b + 3)
        out[i * 3] = 2 * (dw * x + dx * w + dy * z - dz * y)
        out[i * 3 + 1] = 2 * (dw * y - dx * z + dy * w + dz * x)
        out[i * 3 + 2] = 2 * (dw * z + dx * y - dy * x + dz * w)
    return out

def rates(w, n):
    rate = Float64Array(n)
    accel = Float64Array(n)
    for i in irange(1, n - 1):
        rate[i] = math.hypot(w[i * 3], w[i * 3 + 1], w[i * 3 + 2]) * TO_DEG
    for i in irange(2, n - 2):
        accel[i] = math.hypot(w[(i + 1) * 3] - js_at(w, (i - 1) * 3), w[(i + 1) * 3 + 1] - js_at(w, (i - 1) * 3 + 1),
            w[(i + 1) * 3 + 2] - js_at(w, (i - 1) * 3 + 2)) / (2 * H) * TO_DEG
    return Obj(rate=rate, accel=accel)

def jumps(step, n):
    """One-frame steps that have no build-up; `out[i]` belongs to the step from sample i - 1 to i."""
    out = Float64Array(n)
    for i in irange(3, n - 2):
        near = max_pair(js_at(step, i - 2), step[i + 2])
        if step[i] > 2 * near:
            out[i] = step[i] - near
    return out

def angleSteps(dir, n):
    out = Float64Array(n)
    for i in irange(1, n):
        a = (i - 1) * 3
        b = i * 3
        # atan2 keeps resolution for the sub-degree steps of slow motion.
        cx = dir[a + 1] * dir[b + 2] - dir[a + 2] * dir[b + 1]
        cy = dir[a + 2] * dir[b] - dir[a] * dir[b + 2]
        cz = dir[a] * dir[b + 1] - dir[a + 1] * dir[b]
        out[i] = math.atan2(math.hypot(cx, cy, cz), dir[a] * dir[b] + dir[a + 1] * dir[b + 1] + dir[a + 2] * dir[b
            + 2]) * TO_DEG
    return out

def speedForPath(pos, speed, n):
    """Split a wrist path at speed minima and return peak speed / path^0.6 at each unit's peak sample.
    A unit needs a 0.10 m/s peak with 0.05 m/s prominence, 0.03 m of travel and 0.1 s.
    """
    out = Float64Array(n)
    peaks = []
    for i in irange(1, n - 1):
        if speed[i] < 0.10 or speed[i] < js_at(speed, i - 1) or speed[i] <= speed[i + 1]:
            continue
        left = speed[i]
        right = speed[i]
        j = i - 1
        while j >= 0 and speed[j] <= speed[i]:
            left = min_pair(left, speed[j])
            j -= 1
        j = i + 1
        while j < n and speed[j] <= speed[i]:
            right = min_pair(right, speed[j])
            j += 1
        if speed[i] - max_pair(left, right) >= 0.05:
            peaks.append(i)
    lo = 1
    for p in range(len(peaks)):
        at = peaks[p]
        hi = n - 2
        if p + 1 < len(peaks):
            hi = at
            j = at
            while j < peaks[p + 1]:
                if speed[j] < speed[hi]:
                    hi = j
                j += 1
        floor = max_pair(0.05, 0.05 * speed[at])
        a = at
        b = at
        while a > lo and speed[a] >= floor:
            a -= 1
        while b < hi and speed[b] >= floor:
            b += 1
        lo = hi
        # A unit that is still fast at the segment edge was cut short, so its path is unknown.
        if a <= 1 and speed[a] >= floor or b >= n - 2 and speed[b] >= floor:
            continue
        path = 0
        j = a + 1
        while j <= b:
            path += math.hypot(pos[j * 3] - js_at(pos, j * 3 - 3), pos[j * 3 + 1] - js_at(pos, j * 3 - 2),
                pos[j * 3 + 2] - js_at(pos, j * 3 - 1))
            j += 1
        direct = math.hypot(pos[b * 3] - pos[a * 3], pos[b * 3 + 1] - pos[a * 3 + 1], pos[b * 3 + 2] - pos[a * 3 + 2])
        if direct >= 0.03 and (b - a) * H >= 0.1:
            out[at] = div(speed[at], power(path, 0.6))
    return out

def evalSegment(track, i0, n, emit):
    d = track.data
    S = L.stride
    def column(offset, dim=undefined):
        out = Float64Array(n * dim)
        for i in irange(n):
            for k in irange(dim):
                out[i * dim + k] = d[(i0 + i) * S + offset + k]
        return out
    yaw = unwrap(column(L.yaw, 1))
    pelvis = column(L.pelvis, 3)
    ground = Float64Array([0 if rem(i, 3) == 1 else v for i, v in enumerate(pelvis)])
    height = Float64Array([pelvis[i * 3 + 1] for i in irange(n)])

    emit("rootSpeed", None, derivative(ground, 3, n, 1, 1))
    emit("rootAccel", None, derivative(ground, 3, n, 2, 1))
    emit("headingRate", None, derivative(yaw, 1, n, 1, TO_DEG))
    emit("pelvisVerticalSpeed", None, derivative(height, 1, n, 1, 1))
    emit("pelvisVerticalAccel", None, derivative(height, 1, n, 2, 1))
    pelvisStep = Float64Array(n)
    for i in irange(1, n):
        pelvisStep[i] = 1000 * math.hypot(pelvis[i * 3] - js_at(pelvis, i * 3 - 3), pelvis[i * 3 + 1] - js_at(pelvis,
            i * 3 - 2), pelvis[i * 3 + 2] - js_at(pelvis, i * 3 - 1))
    emit("pelvisJump", None, jumps(pelvisStep, n))

    thorax = quatContinuity(d, i0, n, L.thorax)
    head = quatContinuity(d, i0, n, L.head)
    wThorax = angularVelocity(thorax, n)
    wHead = angularVelocity(head, n)
    trunk = rates(wThorax, n)
    emit("trunkRate", None, trunk.rate)
    emit("trunkAccel", None, trunk.accel)
    for i in range(len(wHead)):
        wHead[i] -= wThorax[i]
    neck = rates(wHead, n)
    emit("headRate", None, neck.rate)
    emit("headAccel", None, neck.accel)
    headStep = Float64Array(n)
    for i in irange(1, n):
        dot = 0
        for k in range(4):
            dot += js_at(head, (i - 1) * 4 + k) * head[i * 4 + k]
        headStep[i] = 2 * math.acos(clampUnit(abs(dot))) * TO_DEG
    emit("headJump", None, jumps(headStep, n))

    for s in range(2):
        a = L.arm + s * L.armStride
        side = "left" if s else "right"
        upper = toHeading(direction(d, S, a, a + 3, i0, n, Float64Array(n * 3)), yaw, n)
        fore = toHeading(direction(d, S, a + 3, a + 6, i0, n, Float64Array(n * 3)), yaw, n)
        wrist = column(a + 6, 3)
        for i in range(len(wrist)):
            wrist[i] -= pelvis[i]
        toHeading(wrist, yaw, n)

        speed = derivative(wrist, 3, n, 1, 1)
        emit("handSpeed", side, speed)
        emit("handAccel", side, derivative(wrist, 3, n, 2, 1))
        emit("handSpeedForPath", side, speedForPath(wrist, speed, n))
        for dir in [upper, fore]:
            emit("armRate", side, derivative(dir, 3, n, 1, TO_DEG))
            emit("armAccel", side, derivative(dir, 3, n, 2, TO_DEG))
            emit("armJump", side, jumps(angleSteps(dir, n), n))

        elbow = Float64Array(n)
        bend = Float64Array(n)
        twist = Float64Array(n)
        usable = Uint8Array(n)
        palmF = toHeading(column(a + 9, 3), yaw, n)
        palmX = toHeading(column(a + 12, 3), yaw, n)
        for i in irange(n):
            j = i * 3
            fx = fore[j]
            fy = js_at(fore, j + 1)
            fz = js_at(fore, j + 2)
            elbow[i] = math.acos(clampUnit(upper[j] * fx + upper[j + 1] * fy + upper[j + 2] * fz))
            bend[i] = math.acos(clampUnit(palmF[j] * fx + palmF[j + 1] * fy + palmF[j + 2] * fz))
            nx = upper[j + 1] * fz - upper[j + 2] * fy
            ny = upper[j + 2] * fx - upper[j] * fz
            nz = upper[j] * fy - upper[j + 1] * fx
            len_ = math.hypot(nx, ny, nz)
            # The elbow plane is undefined for a nearly straight arm.
            usable[i] = 1 if len_ > 0.259 else 0
            nx /= len_ or 1
            ny /= len_ or 1
            nz /= len_ or 1
            mx = fy * nz - fz * ny
            my = fz * nx - fx * nz
            mz = fx * ny - fy * nx
            twist[i] = math.atan2(palmX[j] * mx + palmX[j + 1] * my + palmX[j + 2] * mz,
                palmX[j] * nx + palmX[j + 1] * ny + palmX[j + 2] * nz)
        emit("elbowRate", side, derivative(elbow, 1, n, 1, TO_DEG))
        emit("elbowAccel", side, derivative(elbow, 1, n, 2, TO_DEG))
        emit("wristRate", side, derivative(bend, 1, n, 1, TO_DEG))
        spin = derivative(unwrap(twist), 1, n, 1, TO_DEG)
        for i in irange(1, n - 1):
            if not (js_at(usable, i - 1) and js_at(usable, i) and js_at(usable, i + 1)):
                spin[i] = 0
        emit("forearmTwistRate", side, spin)
        if truthy(track.fingers):
            fingerRates(column(L.hand + s * L.handStride, L.handStride), n, side, emit)
        else:
            emit("fingerCurlRate", side, derivative(column(a + 15, 1), 1, n, 1, TO_DEG))

# Joint rates of an articulated hand: every joint against its own channel, the fastest of a
# channel in each sample, plus the summed flexion of the fastest finger.
def fingerRates(joints, n, side, emit):
    J = HAND_JOINT_COUNT
    peak = Obj()
    one = Float64Array(n)
    curl = Float64Array(n)
    def keep(into, values, *_):
        for i in irange(n):
            if values[i] > into[i]:
                into[i] = values[i]
    for j in range(J):
        for i in irange(n):
            one[i] = joints[i * J + j]
        keep(set_missing(peak, HAND_RATE_CHANNELS[j], lambda: Float64Array(n), truthy), derivative(one, 1, n, 1,
            TO_DEG))
    for k in range(4, 20, 4):
        for i in irange(n):
            one[i] = joints[i * J + k] + joints[i * J + k + 2] + joints[i * J + k + 3]
        keep(curl, derivative(one, 1, n, 1, TO_DEG))
    for channel, values in js_entries(peak):
        emit(channel, side, values)
    emit("fingerCurlRate", side, curl)

def slowHeadTurns(track, i0, n, slack, emit):
    """Head turns of 10 deg or more that take over `slack` times a self-paced turn. Heading is measured
    against the pelvis, and a turn spans the samples that rotate faster than 4 deg/s.
    """
    d = track.data
    facing = Float64Array(n)
    for i in irange(n):
        r = (i0 + i) * L.stride
        _q.set(d[r + L.head], d[r + L.head + 1], d[r + L.head + 2], d[r + L.head + 3])
        _v.set(0, 0, 1).applyQuaternion(_q)
        facing[i] = math.atan2(_v.x, _v.z) - d[r + L.yaw]
    unwrap(facing)
    from_ = -1
    for i in irange(1, n):
        moving = i < n - 1 and abs(facing[i + 1] - js_at(facing, i - 1)) / (2 * H) * TO_DEG > 4
        if moving and from_ < 0:
            from_ = i
        if moving or from_ < 0:
            continue
        turn = abs(facing[i] - facing[from_])
        seconds = (i - from_) * H
        limit = slack * planHeadTurnDuration(turn)
        if from_ > 1 and i < n - 1 and turn * TO_DEG >= 10 and seconds > limit:
            emit(i0 + from_, i0 + i, turn * TO_DEG, seconds, limit)
        from_ = -1

# ── Reporting ───────────────────────────────────────────────────────────────
SQUARE_LAW = Regex("Accel$")

def suggestFix(channel, v, tierRow):
    at = f"frames {text(v.startFrame)}-{text(v.endFrame)}"
    if channel.endswith("Jump"):
        return f"Blend the state that switches at frame {text(v.frame)}, or list it in `cuts` if the shot changes there"
    ratio = div(v.measured, tierRow.limit)
    stretch = math.sqrt(ratio) if SQUARE_LAW.test(channel) else ratio
    if channel == "handSpeedForPath":
        return f"Give the stroke at frame {text(v.frame)} about {fixed(stretch, 2)}x its time, or lengthen its path"
    return f"Slow {at} by {fixed(stretch, 2)}x, or ease the phase that drives them once, not twice"

def normaliseSpans(spans, tier):
    if not includes(MOTION_TIERS, tier):
        raise RangeError(f"Unknown motion tier \"{text(tier)}\"")
    def fn(s):
        if not is_finite(s.start) or not is_finite(s.end) or s.end < s.start or not includes(MOTION_TIERS, s.tier):
            raise RangeError("A tier span needs finite start <= end and a known tier")
        return s
    list_ = [fn(v) for v in spans or []]
    def fn_2(frame, *_):
        for i in range(len(list_) - 1, -1, -1):
            if frame >= list_[i].start and frame <= list_[i].end:
                return list_[i].tier
        return tier
    return fn_2

def resolveLimits(overrides):
    if not overrides:
        return MOTION_LIMITS
    out = merge(MOTION_LIMITS)
    for name, row in js_entries(overrides):
        if not js_at(out, name):
            raise RangeError(f"Unknown motion channel \"{text(name)}\"")
        out[name] = merge(js_at(out, name), row)
    return out

def auditMotionTrack(track, opts=undefined):
    """Audit a recorded track. `cuts` lists the first frame after each deliberate discontinuity;
    no difference is taken across it. `spans` is `[{ start, end, tier }]`; the last match wins.
    `headPace: 2.5` also reports head turns slower than 2.5 self-paced turns (`HEAD_TURN_SLOW`).
    """
    tier, spans, cuts, channels, limits, headPace = fields(opts, tier="everyday", spans=None, cuts=None, channels=None,
        limits=None, headPace=None)
    tierAt = normaliseSpans(spans, tier)
    table = resolveLimits(limits)
    wanted = Set(channels) if channels else None
    if truthy(wanted):
        for name in wanted:
            if not js_at(table, name):
                raise RangeError(f"Unknown motion channel \"{text(name)}\"")
    figure = track.name if truthy(track.name) else "figure"
    violations = []
    peaks = Obj()
    d = track.data
    def frameOf(i):
        return d[i * L.stride]

    for i in irange(track.count * L.stride):
        if not is_finite(d[i]):
            frame = frameOf(math.floor(div(i, L.stride)))
            violations.append(Obj(code="NON_FINITE_MOTION", channel=None, figure=figure, side=None, tier=tier,
                frame=frame, startFrame=frame, endFrame=frame, measured=math.nan, limit=0, unit="", provisional=False,
                suggestedFix=f"Remove the non-finite pose value at frame {text(frame)}"))
            return Obj(ok=False, figure=figure, violations=violations, peaks=peaks, counts=Obj(NON_FINITE_MOTION=1),
                samples=track.count)

    breaks = Set(cuts or [])
    start = 0
    audited = 0
    for i_2 in irange(1, track.count, last=True):
        cut = i_2 == track.count or any(c > frameOf(i_2 - 1) and c <= frameOf(i_2) for c in [*breaks])
        if not cut:
            continue
        base = start
        n = i_2 - start
        start = i_2
        if n < MIN_SAMPLES:
            continue
        audited += n
        if headPace:
            slowHeadTurns(track, base, n, headPace, lambda a, b, turn, seconds, limit: push(violations,
                Obj(code="HEAD_TURN_SLOW", channel=None, figure=figure, side=None, tier=tierAt(frameOf(a)),
                frame=frameOf(a), startFrame=frameOf(a), endFrame=frameOf(b), measured=seconds, limit=limit, unit="s",
                provisional=False,
                suggestedFix=f"Turn {fixed(turn, 0)} deg in about {fixed(div(limit, headPace), 2)} s, or declare a deliberate slow turn by leaving headPace unset")))
        def fn(channel, side, values):
            if truthy(wanted) and not wanted.has(channel):
                return
            row = table[channel]
            stat = set_missing(peaks, channel, lambda: Obj(value=0, frame=frameOf(base), side=side, unit=row.unit),
                truthy)
            open = None
            for k in range(n):
                value = values[k]
                frame = frameOf(base + k)
                if value > stat.value:
                    stat.value = value
                    stat.frame = frame
                    stat.side = side
                activeTier = tierAt(frame)
                limit = row[activeTier]
                if value > limit:
                    if open and open.tier == activeTier and k - open.last <= 2:
                        open.last = k
                        open.endFrame = frame
                        if value > open.measured:
                            open.measured = value
                            open.frame = frame
                    else:
                        open = Obj(code=row.code, channel=channel, figure=figure, side=side, tier=activeTier,
                            frame=frame, startFrame=frame, endFrame=frame, measured=value, limit=limit, unit=row.unit,
                            provisional=includes(PROVISIONAL_TIERS, activeTier), last=k)
                        violations.append(open)
        evalSegment(track, base, n, fn)

    if audited < MIN_SAMPLES:
        violations.append(Obj(code="ZERO_MOTION_COVERAGE", channel=None, figure=figure, side=None, tier=tier,
            frame=None, startFrame=None, endFrame=None, measured=audited, limit=MIN_SAMPLES, unit="samples",
            provisional=False, suggestedFix=f"Audit at least {MIN_SAMPLES} consecutive samples"))
    # The upper arm and forearm share a channel; keep one report per overlapping span and side.
    merged = []
    for v in violations:
        remove_key(v, "last")
        twin = next((w for w in merged if w.channel == v.channel and w.side == v.side and w.tier == v.tier
            and v.startFrame <= w.endFrame and w.startFrame <= v.endFrame), undefined)
        if not twin or nil(v.channel):
            merged.append(v)
            continue
        if v.measured > twin.measured:
            twin.measured = v.measured
            twin.frame = v.frame
        twin.startFrame = min_pair(twin.startFrame, v.startFrame)
        twin.endFrame = max_pair(twin.endFrame, v.endFrame)
    counts = Obj()
    for v_2 in merged:
        if v_2.channel:
            v_2.suggestedFix = suggestFix(v_2.channel, v_2, v_2)
        counts[v_2.code] = (js_at(counts, v_2.code) or 0) + 1
    return Obj(ok=len(merged) == 0, figure=figure, violations=merged, peaks=peaks, counts=counts, samples=track.count)

def createMotionEnvelopeProbe(figures, opts=undefined):
    """Records figures for a later audit. Call `sample(frame)` once per 1/60 s after posing;
    recording reuses typed buffers that grow by doubling.
    """
    if opts is undefined:
        opts = Obj()
    list_ = js_values(_audit_input.readAuditInput(Obj(figures=figures), Obj(name="createMotionEnvelopeProbe")).figures)
    tracks = [createTrack(f.name if truthy(f.name) else "figure", bool(get(get(get(f.arms, 0), "rig"),
        "articulated"))) for f in list_]
    def sample(frame, *_):
        for i in range(len(list_)):
            recordFigure(tracks[i], list_[i], frame)
    def report(extra=undefined, *_):
        if extra is undefined:
            extra = None
        rows = [auditMotionTrack(t, merge(opts, extra)) for t in tracks]
        violations = flat([r.violations for r in rows])
        if not len(rows):
            push(violations, Obj(code="ZERO_MOTION_COVERAGE", channel=None, figure=None, side=None,
                tier=default(opts.tier, "everyday"), frame=None, startFrame=None, endFrame=None, measured=0, limit=1,
                unit="figures", provisional=False, suggestedFix="Pass at least one figure"))
        counts = Obj()
        for v in violations:
            counts[v.code] = (js_at(counts, v.code) or 0) + 1
        checked = Obj(figures=len(rows), samples=fold(rows, lambda s, r: s + r.samples, 0))
        return withChecked(Obj(ok=len(violations) == 0, violations=violations, counts=counts, rows=rows), checked,
            Obj(name="auditMotionEnvelope"))
    return Obj(tracks=tracks, sample=sample, report=report)

def poseFigures(figures, result):
    """Applies what an `evalFrame` returned: a pose, a list of poses, or nothing when it posed the figures itself."""
    poses = result if isinstance(result, list) else [result]
    for k in range(len(figures)):
        pose = js_at(poses, k) if nil(got := get(js_at(poses, k), "pose")) else got
        if get(pose, "root") and get(pose, "hands"):
            figures[k].applyPose(pose)

def auditMotionEnvelope(figures=undefined, evalFrame=undefined, start=undefined, end=undefined, opts_2=undefined):
    """Audits a frame-pure timeline over `[start, end]`. `evalFrame(frame)` either returns a pose
    (one figure), returns an array of poses (several figures) or applies the poses itself.
    Timelines at other frame rates are sampled at 60 Hz with fractional frames.
    Pass `cloth: true` (or a cloth options object) to also audit draped cloth link stretch and
    frame-to-frame vertex jumps (`CLOTH_STRETCH`, `CLOTH_JERK`) on the same samples.
    """
    opts_2 = default(opts_2, Obj())
    fps = opts_2.fps
    if fps is undefined:
        fps = 60
    cloth = opts_2.cloth
    if cloth is undefined:
        cloth = False
    opts = omit(opts_2, "fps", "cloth")
    if not end > start or not fps > 0:
        raise RangeError("Expected end > start and a positive frame rate")
    map = _audit_input.readAuditInput(Obj(figures=figures), Obj(name="auditMotionEnvelope")).figures
    list_ = js_values(map)
    probe = createMotionEnvelopeProbe(map, opts)
    step = fps / SAMPLE_HZ
    count = math.floor(div(end - start, step) + 1e-9)
    if cloth:
        clothOpts = merge(cloth) if is_object(cloth) else Obj()
        clothCollected = collectClothMeshes(list_, clothOpts)
        times = []
        clothState = createClothTracker(clothCollected, clothOpts) if length(clothCollected.entries) else None
        for i in range(count + 1):
            frame = start + i * step
            poseFigures(list_, evalFrame(frame))
            probe.sample(frame)
            if clothState:
                for k in range(len(list_)):
                    list_[k].root.updateMatrixWorld(True)
                t = div(frame - start, fps)
                times.append(t)
                clothState.sample(t, i, frame)
        base = probe.report()
        if not clothState:
            return base
        clothRep = clothState.report(len(times))
        violations = [*base.violations, *clothRep.violations]
        counts = merge(base.counts)
        for v in clothRep.violations:
            counts[v.code] = (js_at(counts, v.code) or 0) + 1
        return merge(base, ok=base.ok and clothRep.ok, violations=violations, counts=counts, cloth=clothRep)
    def fn(*_):
        for i in range(count + 1):
            frame = start + i * step
            poseFigures(list_, evalFrame(frame))
            probe.sample(frame)
    restClothes(list_, fn)
    return probe.report()

# ── Cloth integrity (edge stretch / compression & per-frame vertex jerk) ─────
CLOTH_INTEGRITY_CODES = freeze_data(["CLOTH_STRETCH", "CLOTH_JERK"])

CLOTH_INTEGRITY_LIMITS = freeze_data(Obj(linkStrain=0.03, badShare=0.05, maxLinkError=0.12, maxVertexJerk=0.035,
    refDt=1 / 60, minEdgeLength=1e-5))

def isFigureLike(x):
    return bool(x and is_object(x) and (callable(get(x, "applyPose")) or isinstance(get(get(x, "garments"), "parts"),
        list)))

def meshWorldScale(mesh):
    mesh.updateMatrixWorld(True)
    e = mesh.matrixWorld.elements
    sx = math.hypot(e[0], e[1], e[2])
    sy = math.hypot(e[4], e[5], e[6])
    sz = math.hypot(e[8], e[9], e[10])
    ws = (sx + sy + sz) / 3
    return ws if is_finite(ws) and ws > 1e-6 else 1

def detectOuterWallVertexLimit(geometry):
    pos = get(geometry.attributes, "position")
    if not pos or pos.count < 8 or u32(pos.count) & 1 != 0:
        return pos.count if pos else 0
    half = i32(pos.count) >> 1
    uv = get(geometry.attributes, "uv")
    if uv and uv.count == pos.count:
        twin = True
        stride = max_pair(1, math.floor(half / 32))
        for i in range(0, half, stride):
            if uv.getX(i) != uv.getX(i + half) or uv.getY(i) != uv.getY(i + half):
                twin = False
                break
        if twin:
            return half
    return pos.count

def collectClothMeshes(input, opts=undefined):
    if opts is undefined:
        opts = Obj()
    entries = []
    figures = []
    seenMesh = Set()
    seenFig = Set()
    includeAllParts = bool(opts.includeAllParts)

    def addMesh(mesh, id, figure=undefined):
        if figure is undefined:
            figure = None
        if not get(mesh, "isMesh") or not get(get(get(mesh.geometry, "attributes"), "position"),
                "count") or seenMesh.has(mesh):
            return
        seenMesh.add(mesh)
        entries.append(Obj(id=id or mesh.name or f"cloth.{len(entries)}", mesh=mesh, figure=figure))

    def visit(item, hint=undefined, *_):
        if hint is undefined:
            hint = ""
        if not truthy(item):
            return
        if isinstance(item, list):
            for i in range(len(item)):
                visit(item[i], f"{hint}.{i}" if hint else "")
            return
        if get(item, "isMesh"):
            addMesh(item, get(item, "name") if truthy(get(item, "name")) else hint)
            return
        if isFigureLike(item):
            if not seenFig.has(item):
                seenFig.add(item)
                figures.append(item)
            parts = default(get(get(item, "garments"), "parts"), [])
            hanging = parts if includeAllParts else [m for m in parts if get(m, "isMesh") and (not nil(m.name)
                and m.name.endswith(".garment") or not nil(m.name) and m.name.endswith(".apron") or get(m.userData,
                "nxCloth"))]
            chosen = hanging if length(hanging) else [m for m in parts if get(m, "isMesh")]
            for m in chosen:
                addMesh(m, m.name if truthy(m.name)
                    else f"{text(get(item, "name") if truthy(get(item, "name")) else "figure")}.cloth", item)
            return
        if get(item, "isObject3D"):
            def fn(o, *_):
                if get(o, "isMesh") and get(get(get(o.geometry, "attributes"), "position"), "count"):
                    addMesh(o, o.name if truthy(o.name) else hint)
            item.traverse(fn)
            return
        if is_object(item):
            for k, v in js_entries(item):
                visit(v, k)

    visit(input)
    return Obj(entries=entries, figures=figures)

def extractClothEdges(mesh, outerLimit, minEdgeLength):
    geo = mesh.geometry
    pos = geo.attributes.position
    idx = geo.index.array if truthy(geo.index) else None
    n = len(idx) if truthy(idx) else pos.count
    edgeSet = Set()
    edges = []
    stride = pos.count + 1
    def addEdge(a, b):
        if a >= outerLimit or b >= outerLimit or a == b:
            return
        lo = a if a < b else b
        hi = b if a < b else a
        key = lo * stride + hi
        if edgeSet.has(key):
            return
        edgeSet.add(key)
        dx = pos.getX(hi) - pos.getX(lo)
        dy = pos.getY(hi) - pos.getY(lo)
        dz = pos.getZ(hi) - pos.getZ(lo)
        len_ = math.hypot(dx, dy, dz)
        if is_finite(len_) and len_ >= minEdgeLength:
            edges.extend([lo, hi, len_])
    t = 0
    while t + 2 < n:
        a = js_at(idx, t) if truthy(idx) else t
        b = js_at(idx, t + 1) if truthy(idx) else t + 1
        c = js_at(idx, t + 2) if truthy(idx) else t + 2
        if a >= outerLimit or b >= outerLimit or c >= outerLimit:
            t += 3
            continue
        addEdge(a, b)
        addEdge(b, c)
        addEdge(c, a)
        t += 3
    return Obj(a=Int32Array([edges[i * 3] for i in irange(whole(len(edges) / 3))]),
        b=Int32Array([edges[i * 3 + 1] for i in irange(whole(len(edges) / 3))]), rest=Float64Array([edges[i * 3 + 2]
        for i in irange(whole(len(edges) / 3))]))

def readPositions(pos, count, scale, space, matrixWorld, out):
    e = matrixWorld.elements if space == "world" else None
    for i in irange(count):
        lx = pos.getX(i)
        ly = pos.getY(i)
        lz = pos.getZ(i)
        o = i * 3
        if truthy(e):
            out[o] = e[0] * lx + e[4] * ly + e[8] * lz + e[12]
            out[o + 1] = e[1] * lx + e[5] * ly + e[9] * lz + e[13]
            out[o + 2] = e[2] * lx + e[6] * ly + e[10] * lz + e[14]
        else:
            out[o] = lx * scale
            out[o + 1] = ly * scale
            out[o + 2] = lz * scale
    return out

def createClothTracker(collected, opts=undefined):
    if opts is undefined:
        opts = Obj()
    entries = collected if isinstance(collected, list) else get(collected, "entries")
    lim = merge(CLOTH_INTEGRITY_LIMITS, opts.limits)
    if not nil(opts.linkStrain):
        lim.linkStrain = opts.linkStrain
    if not nil(opts.badShare):
        lim.badShare = opts.badShare
    if not nil(opts.maxLinkError):
        lim.maxLinkError = opts.maxLinkError
    if not nil(opts.maxVertexJerk):
        lim.maxVertexJerk = opts.maxVertexJerk
    if not nil(opts.refDt):
        lim.refDt = opts.refDt
    space = "world" if opts.space == "world" else "local"
    restFromFirst = bool(opts.restFromFirst)
    cuts = Set(opts.cuts) if opts.cuts else None

    def fn(opts_2):
        id, mesh, figure = opts_2.id, opts_2.mesh, opts_2.figure
        pos = mesh.geometry.attributes.position
        outerLimit = pos.count if opts.outerWallOnly is False else detectOuterWallVertexLimit(mesh.geometry)
        restOverride = opts.restPositions.get(mesh) if isinstance(opts.restPositions,
            Map) else opts.restPositions if len(entries) == 1 and opts.restPositions else get(mesh.userData,
            "restPositions")
        edges = None
        if not restFromFirst:
            edges = extractClothEdges(mesh, outerLimit, lim.minEdgeLength)
            if restOverride and length(restOverride) >= outerLimit * 3:
                for k in range(length(edges.rest)):
                    ia = edges.a[k] * 3
                    ib = edges.b[k] * 3
                    len_ = math.hypot(restOverride[ib] - restOverride[ia], restOverride[ib + 1] - restOverride[ia + 1],
                        restOverride[ib + 2] - restOverride[ia + 2])
                    if is_finite(len_) and len_ >= lim.minEdgeLength:
                        edges.rest[k] = len_
            if not length(edges.rest):
                edges = None
        return Obj(id=id, mesh=mesh, figure=figure, outerLimit=outerLimit, edges=edges,
            prev=Float64Array(outerLimit * 3), curr=Float64Array(outerLimit * 3), hasPrev=False, prevTime=math.nan,
            prevFrame=math.nan, linksChecked=0, verticesChecked=0, worstStretch=None, worstJerk=None, peakStrain=0,
            peakBadShare=0, peakJerk=0)
    items = [fn(v) for v in entries]

    def isCut(prevF, currF, prevT, currT):
        if not truthy(cuts):
            return False
        for c in cuts:
            if c > prevF and c <= currF or c > prevT and c <= currT:
                return True
        return False

    def sample(t, index=undefined, frame=undefined, *_):
        if frame is undefined:
            frame = index
        for m in range(len(items)):
            it = items[m]
            pos = it.mesh.geometry.attributes.position
            scale = 1 if space == "world" else meshWorldScale(it.mesh)
            if not truthy(it.edges):
                it.edges = extractClothEdges(it.mesh, it.outerLimit, lim.minEdgeLength)
            if space == "world":
                it.mesh.updateMatrixWorld(True)
            readPositions(pos, it.outerLimit, scale, space, it.mesh.matrixWorld, it.curr)
            it.verticesChecked += it.outerLimit

            # Check non-finite coordinates
            nonFinite = False
            for k in irange(length(it.curr)):
                if not is_finite(it.curr[k]):
                    nonFinite = True
                    break
            if nonFinite:
                it.worstStretch = Obj(code="CLOTH_STRETCH", id=it.id, frame=frame, time=t, measured=math.nan,
                    badShare=1, maxError=math.nan, limit=lim.maxLinkError, unit="ratio",
                    message=f"{text(it.id)}: non-finite cloth vertex coordinate at t={fixed(t, 3)} s",
                    suggestedFix=Obj(action="repairClothDrape", id=it.id, frame=frame))
                it.hasPrev = False
                continue

            # 1. Edge strain check (measured in local coordinates where rest lengths live)
            src = it.edges
            a, b, rest = src.a, src.b, src.rest
            nEdges = len(rest)
            if nEdges > 0:
                bad = 0
                maxErr = 0
                worstEdge = -1
                for e in range(nEdges):
                    ia = a[e]
                    ib = b[e]
                    dx = pos.getX(ib) - pos.getX(ia)
                    dy = pos.getY(ib) - pos.getY(ia)
                    dz = pos.getZ(ib) - pos.getZ(ia)
                    curLen = math.hypot(dx, dy, dz)
                    err = div(abs(curLen - rest[e]), rest[e])
                    if err > lim.linkStrain:
                        bad += 1
                    if err > maxErr:
                        maxErr = err
                        worstEdge = e
                it.linksChecked += nEdges
                badShare = div(bad, nEdges)
                if maxErr > it.peakStrain:
                    it.peakStrain = maxErr
                if badShare > it.peakBadShare:
                    it.peakBadShare = badShare
                if badShare > lim.badShare or maxErr > lim.maxLinkError:
                    score = max_pair(badShare / (lim.badShare or 1e-6), maxErr / (lim.maxLinkError or 1e-6))
                    if not it.worstStretch or score > it.worstStretch._score:
                        reason = f"max link error {fixed(maxErr * 100, 1)}% > {fixed(lim.maxLinkError * 100, 1)}%" if maxErr > lim.maxLinkError else f"{fixed(badShare * 100, 1)}% of links exceed {fixed(lim.linkStrain * 100, 1)}% strain (limit {fixed(lim.badShare * 100, 1)}%)"
                        it.worstStretch = Obj(_score=score, code="CLOTH_STRETCH", id=it.id, frame=frame,
                            time=number(fixed(t, 4)), badShare=number(fixed(badShare, 4)), maxError=number(fixed(maxErr,
                            4)), edge=worstEdge, measured=number(fixed(maxErr, 4)), limit=lim.badShare
                            if badShare > lim.badShare and maxErr <= lim.maxLinkError else lim.maxLinkError,
                            unit="ratio", message=f"{text(it.id)}: cloth stretch at t={fixed(t, 3)} s ({reason})",
                            suggestedFix=Obj(action="constrainClothLinks", id=it.id, frame=frame))

            # 2. Frame-to-frame vertex displacement check (CLOTH_JERK)
            if it.hasPrev and not isCut(it.prevFrame, frame, it.prevTime, t):
                dt = t - it.prevTime
                # Normalize sub-1/60 s steps to per-1/60 s equivalent; keep direct displacement for >= 1/60 s steps.
                dtScale = lim.refDt / dt if dt > 0 and dt < lim.refDt * 0.99 else 1
                maxDisp = 0
                worstVert = -1
                for v in irange(it.outerLimit):
                    o = v * 3
                    disp = math.hypot(it.curr[o] - it.prev[o], it.curr[o + 1] - it.prev[o + 1],
                        it.curr[o + 2] - it.prev[o + 2]) * dtScale
                    if disp > maxDisp:
                        maxDisp = disp
                        worstVert = v
                if maxDisp > it.peakJerk:
                    it.peakJerk = maxDisp
                if maxDisp > lim.maxVertexJerk and (not it.worstJerk or maxDisp > it.worstJerk.measured):
                    it.worstJerk = Obj(code="CLOTH_JERK", id=it.id, frame=frame, time=number(fixed(t, 4)),
                        vertex=worstVert, measured=number(fixed(maxDisp, 5)), limit=lim.maxVertexJerk, unit="m",
                        message=f"{text(it.id)}: cloth vertex {worstVert} jumps {fixed(maxDisp * 1000, 1)} mm at t={fixed(t, 3)} s (limit {fixed(lim.maxVertexJerk * 1000, 1)} mm)",
                        suggestedFix=Obj(action="smoothClothStep", id=it.id, frame=frame, vertex=worstVert))

            it.prev.set(it.curr)
            it.hasPrev = True
            it.prevTime = t
            it.prevFrame = frame
    def report(frameCount=undefined, *_):
        violations = []
        peaks = Obj()
        totalLinks = 0
        totalVerts = 0
        for it in items:
            totalLinks += it.linksChecked
            totalVerts += it.verticesChecked
            peaks[it.id] = Obj(maxLinkError=number(fixed(it.peakStrain, 4)), maxBadShare=number(fixed(it.peakBadShare,
                4)), maxVertexJerk=number(fixed(it.peakJerk, 5)))
            if it.worstStretch:
                src = it.worstStretch
                _score = src._score
                clean = omit(src, "_score")
                violations.append(clean)
            if it.worstJerk:
                violations.append(it.worstJerk)
        counts = Obj()
        for v in violations:
            counts[v.code] = (js_at(counts, v.code) or 0) + 1
        return withChecked(Obj(ok=len(violations) == 0, violations=violations, peaks=peaks, counts=counts),
            Obj(meshes=len(items), links=totalLinks, vertices=totalVerts, frames=frameCount),
            Obj(name="auditClothIntegrity"))
    return Obj(sample=sample, report=report)

def auditClothIntegrity(meshOrFigure=undefined, sampleFn=undefined, times=undefined, opts=undefined):
    """Audits cloth mesh edge strain (`CLOTH_STRETCH`) and frame-to-frame vertex jumps (`CLOTH_JERK`).

    - `CLOTH_STRETCH`: > 5% of mesh links stretch or compress beyond 3% of rest length, or any single
      link exceeds 12% error.
    - `CLOTH_JERK`: any cloth vertex jumps > 35 mm in one frame step (1/60 s).

    @param {object|object[]} meshOrFigure - Cloth `THREE.Mesh`, array/group of meshes, or dressed figure(s)
    @param {Function} sampleFn - `(t, index) => void | pose | pose[]` updating the mesh or figure for time `t`
    @param {number[]|object} times - Array of timestamps in seconds, or `{ start, end, fps }`
    @param {object} [opts] - Optional limit overrides (`linkStrain`, `badShare`, `maxLinkError`, `maxVertexJerk`, `restPositions`, `restFromFirst`, `cuts`, `space`)
    """
    if opts is undefined:
        opts = Obj()
    fn = "auditClothIntegrity"
    if not callable(sampleFn):
        raise JsTypeError(f"{fn}: sampleFn must be a function")
    timeList = undefined
    if isinstance(times, list):
        timeList = times
    elif truthy(times) and is_object(times) and is_finite(get(times, "start")) and is_finite(get(times, "end")):
        fps = default(get(times, "fps"), 60)
        if not fps > 0 or not get(times, "end") >= get(times, "start"):
            raise RangeError(f"{fn}: invalid time range")
        n = max_pair(1, iround((get(times, "end") - get(times, "start")) * fps))
        timeList = [get(times, "start") + div(i, fps) for i in range(n + 1)]
    else:
        raise JsTypeError(f"{fn}: times must be an array of timestamps or {{ start, end, fps }}")

    collected = collectClothMeshes(meshOrFigure, opts)
    if not length(collected.entries) or not len(timeList):
        return withChecked(Obj(ok=True, violations=[], peaks=Obj(), counts=Obj()), Obj(meshes=length(collected.entries),
            links=0, vertices=0, frames=len(timeList)), Obj(name=fn))

    tracker = createClothTracker(collected, opts)
    figures = collected.figures
    for i in range(len(timeList)):
        t = timeList[i]
        res = sampleFn(t, i)
        if res is not undefined and len(figures):
            poseFigures(figures, res)
        for k in range(len(figures)):
            figures[k].root.updateMatrixWorld(True)
        tracker.sample(t, i, i)
    return tracker.report(len(timeList))

def fitMotionDuration(figures, evalPhase, opts=undefined):
    """Shortest duration at which a phase-driven motion satisfies a tier. `evalPhase(u, seconds)` poses
    the figures for u in [0, 1] (return values as in `auditMotionEnvelope`). Speeds fall with 1/T and
    accelerations with 1/T^2, so the first pass is close and the rest correct for sampling.
    Jumps do not depend on duration; they are returned in `jumps` and need a repair instead.
    """
    tier, fps, guess, minimum, limits = fields(opts, tier="calm", fps=60, guess=2, minimum=0.2, limits=None)
    if not guess > 0 or not minimum > 0:
        raise RangeError("Expected positive durations")
    table = resolveLimits(limits)
    names = [name for name in keys(table) if not name.endswith("Jump")]
    seconds = max_pair(guess, minimum)
    peaks = None
    limitedBy = None
    for pass_ in range(4):
        frames = max_pair(8, iround(seconds * SAMPLE_HZ))
        def eased(f=undefined, *_, frames=frames):
            return evalPhase(min_pair(1, max_pair(0, f / frames)), div(frames, SAMPLE_HZ))
        rows = auditMotionEnvelope(figures, eased, -4, frames + 4, Obj(tier=tier, limits=limits)).rows
        peaks = Obj()
        worst = 0
        for row in rows:
            for name in names:
                value = default(get(js_at(row.peaks, name), "value"), 0)
                peaks[name] = max_pair(default(js_at(peaks, name), 0), value)
                ratio = div(value, table[name][tier])
                stretch = math.sqrt(ratio) if SQUARE_LAW.test(name) else ratio
                if stretch > worst:
                    worst = stretch
                    limitedBy = name
        next_ = max_pair(minimum, frames / SAMPLE_HZ * worst)
        settled = abs(next_ - seconds) <= 0.01 * seconds
        seconds = next_
        if settled:
            break
    check = auditMotionEnvelope(figures, lambda f=undefined, *_: evalPhase(min_pair(1, max_pair(0, f / max_pair(8,
        math.ceil(seconds * SAMPLE_HZ)))), seconds), -4, math.ceil(seconds * SAMPLE_HZ) + 4, Obj(tier=tier,
        limits=limits))
    return Obj(seconds=seconds, frames=framesForDuration(seconds, fps), limitedBy=limitedBy if seconds > minimum
        else "minimum", peaks=peaks, jumps=[v for v in check.violations if not nil(v.channel)
        and v.channel.endswith("Jump")])

