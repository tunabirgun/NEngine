# SPDX-License-Identifier: MIT
# Translated from src/kinematics/gait_cycle.js. Do not edit.
"""NEngine Gait Cycle — upright level walking from leg geometry.

The pelvis follows its own path at near standing height. The feet adapt to it: the lead foot lands
where the leg is almost straight, and the trailing heel rises about the ball, then the toe tip, as
far as the leg needs. The four pivots are those of `evalReverseFoot`; here leg reach sets their
timing instead of a fixed schedule, so planted feet never slide and the pelvis never sinks to meet
a flat trailing foot.

Knee targets follow Perry & Burnfield (2010), Gait Analysis: about 5 deg at initial contact, 20 at
loading response, 5 in terminal stance, 40 at toe-off and 60 in initial swing. Pelvis excursion
follows Orendurff et al. (2004), The effect of walking speed on center of mass displacement.
"""
import math
from ..js import (Float64Array, Obj, assign, at as js_at, default, div, every, fields, flat as js_flat, freeze_data,
    get, iround, is_finite, merge, power, put, set_item, slice_of, truthy, undefined)
from .springs import clamp, minJerk

PI = math.pi
TAU = 2 * PI
DEG = PI / 180

def lerp(a=undefined, b=undefined, u=undefined):
    return a + (b - a) * u

def lerpAngle(a, b, u):
    return a + (b - a - TAU * iround((b - a) / TAU)) * u

# Reference sagittal gait values for figures of any height. Angles in degrees, `cycle` in percent.
GAIT_TARGETS = freeze_data(Obj(kneeContact=5, kneeLoading=18, kneeTerminal=5, kneeToeOff=38, kneeSwing=60,
    heelOffCycle=31, toeOffCycle=62,
    source="Perry & Burnfield (2010), Gait Analysis: Normal and Pathological Function"))

# The leg solver softens the last 0.4% of extension, so 7 deg is the straightest exact knee.
KNEE_MIN = 7 * DEG
KNEE_OFF = GAIT_TARGETS.kneeToeOff * DEG
KNEE_SWING = GAIT_TARGETS.kneeSwing * DEG
STRIKE_PITCH = 0.30  # Toes-up shoe angle at contact, about 17 deg.
SLAP = 0.14  # Share of stance until the foot is flat.
HEEL_RISE = 1.28  # Usual limit, about 73 deg. Beyond it the knee stays straighter instead.
MAX_HEEL_RISE = 1.5
LIFT_PITCH = 1.25  # Steepest shoe at lift-off that `settle` accepts.

def stanceMargin(speed):
    """Share of a step slot between contact and the next slot boundary, half the double support. Stance
    takes 64% of the cycle when slow, 61% at 1.3 m/s and 57% when brisk; `speed` is for a 1.77 m figure.
    """
    return 0.14 - 0.03 * clamp((speed - 0.6) / 0.7, 0, 1) - 0.04 * clamp((speed - 1.3) / 0.5, 0, 1)

def pelvisExcursion(step):
    """Vertical pelvis excursion (m) for a step length, both in units of figure scale."""
    return max(0, step) * (0.044 + 0.034 * max(0, step))

def ankleOffset(pitch, toeBend, foot, out):
    """Forward and upward ankle offsets of a shoe pitched about heel, ball and toe tip."""
    pivot = foot.ball if pitch > 0 else -foot.heel if pitch < 0 else 0
    fore = max(0, pitch - toeBend)
    c = math.cos(pitch)
    s = math.sin(pitch)
    out[0] = pivot * (1 - c) + foot.ankle * s + foot.toeTip * (1 - math.cos(fore))
    out[1] = foot.ankle * c + pivot * s + foot.toeTip * math.sin(fore)
    return out

# Toe-box bend for a heel rise: the ball carries the first 35 deg, then the toe tip takes over.
# `roll` in [0, 1] admits the toe-tip share, which belongs to the last moments before lift-off.
# The shoe is rigid for a few millimetres past the ball, so the tip always takes `SOLE_LEAD` of the
# pitch; that keeps this strip on the floor instead of below it.
SOLE_LEAD = 0.09

def toeBendFor(pitch, roll):
    x = pitch - 0.6
    if pitch <= 0:
        return 0
    return (1 - SOLE_LEAD) * pitch - (0 if x <= 0 else div(roll * 0.55 * x * x, x + 0.3))

def quintic(t, T=undefined, x0=undefined, v0=undefined, a0=undefined, x1=undefined, v1=undefined, a1=undefined):
    """Quintic through (x0, v0, a0) at 0 and (x1, v1, a1) at `T`."""
    u = clamp(div(t, T), 0, 1)
    p = v0 * T
    q = v1 * T
    a = a0 * T * T
    b = a1 * T * T
    d = x1 - x0
    c3 = 10 * d - 6 * p - 4 * q - 1.5 * a + 0.5 * b
    c4 = -15 * d + 8 * p + 7 * q + 1.5 * a - b
    c5 = 6 * d - 3 * p - 3 * q - 0.5 * a + 0.5 * b
    return x0 + u * (p + u * (0.5 * a + u * (c3 + u * (c4 + u * c5))))

def smoothstep(x, *_):
    u = clamp(x, 0, 1)
    return u * u * (3 - 2 * u)

def softPlus(x, e):
    """C1 positive part: 0 below -e, x above e."""
    return 0 if x <= -e else x if x >= e else div((x + e) * (x + e), 4 * e)

def evalPelvisRise(s, marks, count, opts):
    """Pelvis height above the ground at arc length `s`. `marks` holds the arc positions where the hip
    tops out over each support foot, starting and ending with the standing poses.
    """
    rest, peak, scale = opts.rest, opts.peak, opts.scale
    if s <= marks[0] or count < 2:
        return rest
    if s >= js_at(marks, count - 1):
        return rest
    j = 0
    while j < count - 2 and s >= marks[j + 1]:
        j += 1
    span = marks[j + 1] - marks[j]
    if not span > 1e-9:
        return rest
    q = div(s - marks[j], span)
    a = rest if j == 0 else peak
    b = rest if j == count - 2 else peak
    return lerp(a, b, minJerk(q)) - pelvisExcursion(div(span, scale)) * scale * math.sin(PI * q) ** 2

def createWalkGait(opts):
    """Builds a level walk.

    @param {object} spec
    - `leg`: { thigh, shin, hipX, stance, rest, peak, scale } in metres; `foot`: { ankle, heel, ball, toeTip }
    - `steps`: [{ foot: 0 right | 1 left, strike, off, final }] in time order; times share one unit
    - `start`: [off0, off1] lift-off times of the two standing feet; `stand`: their places, if not at s = 0
    - `bodyAt(t, out)`: writes { x, y, z, yaw, s } (root on the ground and arc length)
    - `placeAt(s, foot, out)`: writes { x, y, z, yaw } of a flat foot whose path position is `s`
    - `length`, `t0`, `t1`: path length and time range; `cycle`: gait cycle duration at time t
    - `clearance`: mid-swing shoe clearance in metres
    - `stairs`: { up, places, heightAt } for treads: fixed foot places per step and a pelvis height
      above the body path; the leg then adapts exactly as on level ground
    """
    leg, foot, steps, start, stand, bodyAt, placeAt, length, t0, t1, cycle, clearance, stairs = fields(opts,
        leg=undefined, foot=undefined, steps=undefined, start=undefined, stand=None, bodyAt=undefined,
        placeAt=undefined, length=undefined, t0=undefined, t1=undefined, cycle=undefined, clearance=undefined,
        stairs=None)
    thigh, shin, hipX, rest, peak, scale = leg.thigh, leg.shin, leg.hipX, leg.rest, leg.peak, leg.scale
    sumSq = thigh * thigh + shin * shin
    prod = 2 * thigh * shin
    def legFor(flex):
        return math.sqrt(sumSq + prod * math.cos(flex))
    def flexOf(len_):
        return math.acos(clamp(div(len_ * len_ - sumSq, prod), -1, 1))
    straight = legFor(KNEE_MIN)
    h = cycle / 480  # Finite-difference step for joining stance and swing.
    smooth = cycle / 90

    body = Obj(x=0, y=0, z=0, yaw=0, s=0)
    probe = Obj(x=0, y=0, z=0, yaw=0, s=0)
    off = [0, 0]
    n = len(steps)

    # Hip apexes. The apex leads mid-stance slightly, which puts the lowest point just after contact.
    marks = Float64Array(n + 2)
    count = 1
    def arc(t, *_):
        return bodyAt(t, probe).s
    centres = [length if st.final else 0.5 * (arc(st.strike) + arc(st.off)) for st in steps]
    for k in range(n):
        if steps[k].final:
            break
        gap = 0.5 * ((centres[k + 1] if k + 1 < n else length) - (js_at(centres, k - 1) if k else 0))
        lead = 0.45 * max(0, div(gap, scale) - 0.52) * gap
        m = centres[k] - lead
        if m > js_at(marks, count - 1) + 0.05 * scale and m < length - 0.05 * scale:
            marks[(count := count + 1) - 1] = m
    marks[(count := count + 1) - 1] = length

    # Cycle phase: whole numbers at right contact, halves at left contact.
    phases = []
    for st in steps:
        phases.append(Obj(t=st.strike, side=st.foot))
    firstPhase = 0 if phases[0].side == 0 else 0.5

    def phaseAt(t, *_):
        step = cycle / 2
        if n < 2 or t <= phases[0].t:
            return firstPhase + div(t - phases[0].t, 2 * step)
        k = 0
        while k < n - 2 and t >= phases[k + 1].t:
            k += 1
        return firstPhase + 0.5 * (k + (t - phases[k].t) / max(1e-9, phases[k + 1].t - phases[k].t))

    def envelope(t):
        """0 while standing, 1 in steady walking."""
        ramp = 0.75 * cycle
        return minJerk(div(t - t0, ramp)) * minJerk(div(t1 - t, ramp))

    rise = Obj(rest=rest, peak=peak, scale=scale)
    drop = None  # Extra lowering per time unit, filled by `settle` where a leg cannot reach.

    def dropAt(t):
        x = clamp(t - t0, 0, len(drop) - 1)
        i = min(len(drop) - 2, math.floor(x))
        return lerp(drop[i], drop[i + 1], x - i)

    def pelvisHeight(t):
        sum = 0
        weights = 0
        for i in range(-3, 3 + 1):
            w = 1 + math.cos(PI * i / 4)
            sum += w * (stairs.heightAt(t + i * smooth) if stairs else evalPelvisRise(arc(t + i * smooth), marks, count,
                rise))
            weights += w
        return div(sum, weights) - (dropAt(t) if truthy(drop) else 0)

    # Pelvis list, transverse rotation and sway (Perry & Burnfield, 2010), phased to foot contact.
    pelvis = Obj(x=0, y=0, z=0, yaw=0, height=0, sway=0, turn=0, list=0, phase=0, env=0)

    def pelvisAt(t, out=undefined, *_):
        if out is undefined:
            out = pelvis
        bodyAt(t, body)
        env = envelope(t)
        phase = phaseAt(t)
        out.x = body.x
        out.y = body.y
        out.z = body.z
        out.yaw = body.yaw
        out.height = pelvisHeight(t)
        out.phase = phase
        out.env = env
        out.turn = 4.5 * DEG * env * math.cos(TAU * phase)
        out.list = -4 * DEG * env * math.sin(TAU * (phase - 0.04))
        out.sway = -0.018 * scale * env * math.sin(TAU * phase)
        return out

    hipState = merge(pelvis)

    def hipAt(i, t, out, *_):
        """Stage position of a hip socket."""
        p = pelvisAt(t, hipState)
        x = (1 if i else -1) * hipX
        lx = p.sway + x * math.cos(p.list) * math.cos(p.turn)
        lz = -x * math.cos(p.list) * math.sin(p.turn)
        cs = math.cos(p.yaw)
        sn = math.sin(p.yaw)
        out[0] = p.x + lx * cs + lz * sn
        out[1] = p.y + p.height + x * math.sin(p.list)
        out[2] = p.z - lx * sn + lz * cs
        return out

    # Footholds: land where the leg reaches at `KNEE_MIN`, or at mid-stance centre if that is nearer.
    hip = [0, 0, 0]
    holds = [[merge(js_at(stand, i) if stand else placeAt(0, i, Obj()), strike=-math.inf, off=start[i], pitch=0,
        pace=min(1, div(0.7 * (start[i] - t0), 0.28 * cycle)), roll=0.4 * (0.1 * cycle if i == steps[0].foot
        else start[i] - steps[0].strike))] for i in [0, 1]]
    def heelPitch(pitch, x):
        """Shoe angle over the heel at share x of the heel contact; already rotating down at x = 0."""
        return pitch * (1 - x) ** 2 * (1 + x)
    lands = [[0, 0, 0] for _ in [0, 1, 2, 3, 4]]
    def reaches(place, pitch=undefined):
        """True while the leg reaches a foothold from contact until the sole is down."""
        def fn(from_, j):
            ankleOffset(heelPitch(pitch, j / 4), 0, foot, off)
            return math.hypot(place.x + math.sin(place.yaw) * off[0] - from_[0], place.y + off[1] - from_[1],
                place.z + math.cos(place.yaw) * off[0] - from_[2]) <= straight
        return every(lands, fn)
    for k in range(n):
        st = steps[k]
        at = arc(st.strike)
        place = Obj()
        travel = clamp(div(centres[k] - (js_at(centres, k - 2) if k > 1 else 0), 0.9 * scale), 0, 1)
        # Stairs are met flat going up and with the forefoot going down.
        pitch = (0 if stairs.up or st.final
            else 0.35) if stairs else 0 if st.final and k == n - 1 else -STRIKE_PITCH * travel
        # The sole is down before the trailing foot starts to roll over its toe tip.
        both = (js_at(steps, k - 1).off if k else js_at(start, 1 - st.foot)) - st.strike
        slap = min(SLAP * 0.62 * cycle, 0.6 * both if is_finite(both) and both > 0 else math.inf)
        s = centres[k]
        if stairs:
            assign(place, stairs.places[k])
        elif not st.final:
            for j, from_ in enumerate(lands):
                hipAt(st.foot, st.strike + j / 4 * slap, from_)
            if not reaches(placeAt(s, st.foot, place), pitch):
                lo = min(at, s)
                hi = s
                for j in range(40):
                    mid = 0.5 * (lo + hi)
                    if reaches(placeAt(mid, st.foot, place), pitch):
                        lo = mid
                    else:
                        hi = mid
                s = lo
        if not stairs:
            placeAt(s, st.foot, place)
            # On sharp S-bends a mid-stance foothold can lie inside the midline at strike; nudge it outward into its lane.
            if not st.final:
                side = 1 if st.foot else -1
                bodyAt(st.strike, probe)
                lx = math.cos(probe.yaw)
                lz = -math.sin(probe.yaw)
                lat = ((place.x - probe.x) * lx + (place.z - probe.z) * lz) * side
                if lat < 0.45 * leg.stance and math.hypot(place.x - probe.x, place.z - probe.z) < 0.42 * scale:
                    push = min(0.06 * scale, 0.7 * leg.stance - lat)
                    place.x += side * lx * push
                    place.z += side * lz * push
        holds[st.foot].append(merge(place, s=s, strike=st.strike, off=st.off, pitch=pitch, slap=slap, pace=1,
            roll=0.4 * (st.off - steps[k + 1].strike if k + 1 < n and is_finite(st.off) else cycle)))

    def lateKnee(toOff, *_):
        """Knee flexion the trailing leg aims for; rises steeply to toe-off."""
        return KNEE_MIN + (KNEE_OFF - KNEE_MIN) * power(clamp(1 - toOff / 0.22, 0, 1), 2.7)

    def heelRise(hold, len_, roll, *_):
        """Smallest heel rise that brings the ankle within `len` of the hip."""
        fx = math.sin(hold.yaw)
        fz = math.cos(hold.yaw)
        ahead = (hip[0] - hold.x) * fx + (hip[2] - hold.z) * fz
        if ahead <= 0:
            return 0
        lateral = (hip[0] - hold.x) * fz - (hip[2] - hold.z) * fx
        up = hip[1] - hold.y
        def dist(pitch, *_):
            ankleOffset(pitch, toeBendFor(pitch, roll), foot, off)
            return math.hypot(ahead - off[0], lateral, up - off[1])
        flat = dist(0)
        gain = div(foot.ball * (up - foot.ankle) + foot.ankle * ahead, flat)
        need = div(flat - len_, gain)
        if need <= -0.06:
            return 0
        if need <= 0:
            return softPlus(need, 0.06)
        def solve(goal, top=undefined, *_):
            lo = 0
            hi = top
            for j in range(30):
                mid = 0.5 * (lo + hi)
                if dist(mid) > goal:
                    lo = mid
                else:
                    hi = mid
            return hi
        rise = softPlus(solve(len_, MAX_HEEL_RISE), 0.06)
        # With the hip barely past the foot a heel rise no longer shortens the leg, so little is allowed.
        over = softPlus(rise - min(HEEL_RISE, 0.35 + div(2.6 * ahead, scale)), 0.12)
        return max(rise - over, solve(straight, MAX_HEEL_RISE)) if over > 0 else rise

    stance = Obj(pitch=0, toeBend=0, ax=0, ay=0, az=0, knee=0)

    def stanceAt(i, hold, t, out=undefined):
        if out is undefined:
            out = stance
        hipAt(i, t, hip)
        x = div(t - hold.strike, hold.slap) if is_finite(hold.strike) and hold.pitch else 1
        slap = heelPitch(hold.pitch, x) if x < 1 else 0
        # Push-off starts 28% of a cycle before lift-off; a standing foot fits it into
        # the time it has, after a moment of quiet standing.
        toOff = div(hold.off - t, cycle * hold.pace)
        roll = minJerk(1 - div(hold.off - t, hold.roll))
        pitch = slap
        if not slap:
            # Terminal stance lifts the heel on schedule; reach may ask for more, never for less.
            plan = 30 * DEG * power(clamp((0.28 - toOff) / 0.28, 0, 1), 2.5)
            need = heelRise(hold, legFor(lateKnee(toOff)), roll)
            pitch = plan + softPlus(need - plan, min(0.05, plan)) if plan > 0 else need
        out.pitch = pitch
        out.toeBend = toeBendFor(pitch, roll)
        ankleOffset(pitch, out.toeBend, foot, off)
        out.ax = hold.x + math.sin(hold.yaw) * off[0]
        out.ay = hold.y + off[1]
        out.az = hold.z + math.cos(hold.yaw) * off[0]
        out.knee = flexOf(math.hypot(out.ax - hip[0], out.ay - hip[1], out.az - hip[2]))
        return out

    a0 = merge(stance)
    a1 = merge(stance)
    b0 = merge(stance)
    b1 = merge(stance)
    def wrapYaw(a):
        return a - TAU * iround(a / TAU)

    # Aim knees forward-outward in root frame when a tight curve turns a foot yaw inward or crosses its lane.
    # Always writes `res.knee = null` when inactive so reused `out` buffers carry zero stale state and zero allocations.
    def aimCurveKnee(res, i, yaw, bodyYaw, env, laneIn=0):
        side = 1 if i else -1
        localYaw = wrapYaw(yaw - bodyYaw)
        kneeIn = -side * localYaw
        laneW = clamp(div(laneIn - 0.052 * scale, 0.04 * scale), 0, 1)
        inLane = max(clamp(div(laneIn + 0.075 * scale, 0.04 * scale), 0, 1), clamp((kneeIn - 0.35) / 0.15, 0, 1))
        angW = clamp((kneeIn - 0.10) / 0.08, 0, 1) * inLane
        w = max(angW, laneW)
        if w > 0:
            kb = res._knee or set_item(res, "_knee", [0, 0, 0])
            outBias = 0.24 + 0.38 * clamp(max(0, kneeIn - 0.10), 0, 0.7) * inLane + 0.42 * laneW
            outAng = lerp(localYaw, side * outBias, w)
            kb[0] = math.sin(outAng)
            kb[1] = 0
            kb[2] = math.cos(outAng)
            res.knee = kb
        else:
            res.knee = None
        return kneeIn

    def footAt(i, t, out=None, *_):
        """Shoe pose at time t in the figure convention: `pos` is the pivot-corrected sole reference.
        `planted` means the sole or forefoot is down. `rocker` 1 marks the heel contact before it and 4
        the last roll over the toe tip.
        """
        res = out or Obj(pos=[0, 0, 0], yaw=0, pitch=0, toeBend=0, rocker=2, planted=True, knee=None)
        list_ = holds[i]
        k = 0
        while k < len(list_) - 1 and t >= list_[k + 1].strike:
            k += 1
        from_ = list_[k]
        if t <= from_.off or k == len(list_) - 1:
            st = stanceAt(i, from_, t)
            put(res.pos, 0, from_.x)
            put(res.pos, 1, from_.y)
            put(res.pos, 2, from_.z)
            res.yaw = from_.yaw
            res.pitch = st.pitch
            res.toeBend = st.toeBend
            res.rocker = 1 if st.pitch < 0 else 2 if st.pitch < 1e-3 else 4 if st.pitch * (1
                - SOLE_LEAD) - st.toeBend > 1e-3 else 3
            res.planted = res.rocker == 2 or res.rocker == 3
            side_2 = 1 if i else -1
            lx_2 = math.cos(hipState.yaw)
            lz_2 = -math.sin(hipState.yaw)
            laneIn = leg.stance - ((from_.x - hipState.x) * lx_2 + (from_.z - hipState.z) * lz_2) * side_2
            aimCurveKnee(res, i, from_.yaw, hipState.yaw, hipState.env, laneIn)
            return res

        to = js_at(list_, k + 1)
        T = to.strike - from_.off
        tau = t - from_.off
        v = div(tau, T)
        stanceAt(i, from_, from_.off - h, a0)
        stanceAt(i, from_, from_.off, a1)
        stanceAt(i, to, to.strike, b0)
        stanceAt(i, to, to.strike + h, b1)
        reach = math.hypot(b0.ax - a1.ax, b0.az - a1.az)

        ax = quintic(tau, T, a1.ax, div(a1.ax - a0.ax, h), 0, b0.ax, div(b1.ax - b0.ax, h), 0)
        az = quintic(tau, T, a1.az, div(a1.az - a0.az, h), 0, b0.az, div(b1.az - b0.az, h), 0)

        # Shoe angle: toes clear the ground by 60% of swing and stay raised until contact.
        pitchOff = div(a1.pitch - a0.pitch, h)
        pitchOn = div(b1.pitch - b0.pitch, h)
        turn = 0.8 * T
        spin = 0.07 * cycle  # The push-off spin of the shoe dies out within 7% of a cycle.
        pitch = lerp(a1.pitch, b0.pitch, minJerk(div(tau, turn))) + pitchOff * tau * max(0, 1 - div(tau,
            spin)) ** 3 if tau < turn else quintic(tau - turn, T - turn, b0.pitch, 0, 0, b0.pitch, pitchOn, 0)
        toeBend = a1.toeBend * (1 - minJerk(v / 0.4))

        hipAt(i, t, hip)
        bodyAt(t, body)
        yaw = lerpAngle(from_.yaw, to.yaw, minJerk(v))
        # Follow the lane on curves so the swing chord never cuts across the planted foot.
        side = 1 if i else -1
        lx = math.cos(body.yaw)
        lz = -math.sin(body.yaw)
        lane = leg.stance - ((ax - body.x) * lx + (az - body.z) * lz) * side
        kneeIn = aimCurveKnee(res, i, yaw, body.yaw, envelope(t), lane)
        if lane > -0.02 * scale and (kneeIn > 0.10 or lane > 0.052 * scale):
            extra = min(0.045 * scale, max(0, kneeIn - 0.10) * 0.14 * scale + max(0, lane - 0.052 * scale) * 0.25)
            bow = minJerk(v / 0.18) * minJerk((1 - v) / 0.18) * (max(0, lane) + extra) * side
            ax += lx * bow
            az += lz * bow
        elif lane > 0:
            bow = math.sin(PI * v) ** 2 * lane * side
            ax += lx * bow
            az += lz * bow

        # Knee: toe-off value, swing peak, then extension for contact. Ankle height follows from it.
        top = max(a1.knee + 4 * DEG, lerp(35 * DEG, KNEE_SWING, clamp(div(reach, 0.95 * scale), 0, 1)))
        tp = 0.27 * T
        bend = div(-550 * DEG, T * T) * ((top - 5 * DEG) / (55 * DEG))
        knee = quintic(tau, tp, a1.knee, div(a1.knee - a0.knee, h), 0, top, 0, bend) if tau < tp else quintic(tau - tp,
            T - tp, top, 0, bend, b0.knee, div(b1.knee - b0.knee, h), 0)
        len_ = legFor(max(KNEE_MIN, knee))
        flatDist = math.hypot(ax - hip[0], az - hip[2])
        ay = hip[1] - math.sqrt(max(0.01 * scale * scale, len_ * len_ - flatDist * flatDist))

        ankleOffset(pitch, toeBend, foot, off)
        ground = lerp(from_.y, to.y, minJerk(v))
        arch = math.sin(PI * v) ** 2
        height = undefined
        if stairs:
            # Clear the nosing first when climbing, last when descending.
            share = minJerk(v / 0.6) if to.y > from_.y else minJerk((v - 0.35) / 0.65)
            height = lerp(from_.y, to.y, share) + clearance * arch
        else:
            # The shoe clears the ground at once after lift-off and stays clear until just before contact.
            open = smoothstep(div(tau, min(0.045 * cycle, 0.3 * T))) * smoothstep(div(T - tau, min(0.04 * cycle,
                0.3 * T)))
            sole = ay - off[1] - ground
            height = ground + sole + (softPlus(clearance * open - sole, 0.008 * scale * open) if open > 1e-9 else 0)
        put(res.pos, 0, ax - math.sin(yaw) * off[0])
        put(res.pos, 1, height)
        put(res.pos, 2, az - math.cos(yaw) * off[0])
        res.yaw = yaw
        res.pitch = pitch
        res.toeBend = toeBend
        res.rocker = 0
        res.planted = False
        return res

    def settle(radius=undefined, *_):
        """Lowers the pelvis, smoothly and only where needed, until every shoe is within reach. Unusual
        paths, strides and stairs need it; an ordinary walk does not. Samples whole time units and every
        lift-off. Support feet come first, with the heel rise kept short of its limit, where the shoe
        angle turns too fast to swing on from; the swinging foot counts once they all reach.
        """
        nonlocal drop
        count = math.ceil(t1 - t0) + 1
        pose = Obj(pos=[0, 0, 0], yaw=0, pitch=0, toeBend=0, rocker=2, planted=True)
        total = 0
        def lackAt(i, t, limit):
            footAt(i, t, pose)
            hipAt(i, t, hip)
            ankleOffset(min(pose.pitch, limit), min(pose.toeBend, limit), foot, off)
            dx = pose.pos[0] + math.sin(pose.yaw) * off[0] - hip[0]
            dz = pose.pos[2] + math.cos(pose.yaw) * off[0] - hip[2]
            return hip[1] - pose.pos[1] - off[1] - math.sqrt(max(0, straight * straight - dx * dx - dz * dz))
        def swings(i, t):
            return any(t > hold.off and t < default(get(js_at(holds[i], k + 1), "strike"), math.inf) for k,
                hold in enumerate(holds[i]))
        lifts = js_flat([[[i, hold.off] for hold in [hold for hold in list_ if hold.off > t0 and hold.off < t1]] for i,
            list_ in enumerate(holds)])
        for pass_ in range(12):
            need = Float64Array(count)
            worst = 0
            def ask(j, lack):
                nonlocal worst
                need[j] = max(need[j], lack)
                worst = max(worst, lack)
            for swinging in [False, True]:
                for j in range(count):
                    for i in range(2):
                        if swings(i, t0 + j) == swinging:
                            ask(j, lackAt(i, t0 + j, math.inf if swinging else LIFT_PITCH))
                if not swinging:
                    for i, t, *_ in lifts:
                        ask(iround(t - t0), lackAt(i, t, LIFT_PITCH))
                if worst >= 1e-5:
                    break
            if worst < 1e-5:
                break
            total = max(total, worst)
            # Window maxima, then a cosine average: every window holds its own sample, so the need is met.
            next_ = Float64Array(count)
            def peakOf(j):
                m = 0
                q = -radius
                while q <= radius:
                    m = max(m, js_at(need, clamp(j + q, 0, count - 1)))
                    q += 1
                return m
            peaks = Float64Array([peakOf(j) for j, _ in enumerate(need)])
            for j in range(count):
                sum = 0
                weights = 0
                q = -radius
                while q <= radius:
                    w = 1 + math.cos(div(PI * q, radius + 1))
                    sum += w * js_at(peaks, clamp(j + q, 0, count - 1))
                    weights += w
                    q += 1
                # On level ground nothing is lowered at the very ends, where the figure stands.
                still = 1 if stairs else minJerk(div(min(j, count - 1 - j), 3))
                next_[j] = (js_at(drop, j) if truthy(drop) else 0) + 1.02 * still * div(sum, weights)
            drop = next_
        return total

    return Obj(settle=settle, bodyAt=lambda t, *_: bodyAt(t, Obj(x=0, y=0, z=0, yaw=0, s=0)), pelvisAt=pelvisAt,
        footAt=footAt, hipAt=hipAt, phaseAt=phaseAt, marks=slice_of(marks, 0, count), holds=holds)


__all__ = ["GAIT_TARGETS", "stanceMargin", "pelvisExcursion", "ankleOffset", "evalPelvisRise", "createWalkGait"]
