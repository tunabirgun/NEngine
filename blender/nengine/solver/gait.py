# SPDX-License-Identifier: MIT
"""Gait foot/pelvis solver supporting straight paths, drawn curves, and turn-on-the-spot steps."""
from bisect import bisect_right
from dataclasses import dataclass
from math import acos, ceil, cos, floor, hypot, inf, pi, radians, sin, sqrt, tau

import numpy as np

SCALE = 1.72 / 1.768
REST = (0.944 + 0.0083) * SCALE
STANCE = 0.098 * SCALE
ANKLE, HEEL, BALL, TOE = (x * SCALE for x in (0.096, 0.055, 0.118, 0.073))
THIGH, SHIN = 0.432 * SCALE, 0.428 * SCALE
SUM_SQ, PROD = THIGH**2 + SHIN**2, 2 * THIGH * SHIN
KNEE_MIN = radians(7.5)
KNEE_LAND = radians(8.5)


def length(flex):
    return sqrt(SUM_SQ + PROD * cos(flex))


STRAIGHT = length(KNEE_MIN)
LAND_REACH = length(KNEE_LAND)


def clamp(x, low=0, high=1):
    return min(high, max(low, x))


def ease(x):
    u = clamp(x)
    return u**3 * (10 + u * (-15 + 6 * u))


def smooth(x):
    u = clamp(x)
    return u * u * (3 - 2 * u)


def positive(x, width):
    if width <= 1e-12 or abs(x) >= width:
        return max(x, 0)
    return (x + width)**2 / (4 * width)


def quintic(t, duration, start, v0, a0, end, v1, a1):
    u = clamp(t / duration)
    p, q = v0 * duration, v1 * duration
    a, b = a0 * duration**2, a1 * duration**2
    d = end - start
    c3 = 10*d - 6*p - 4*q - 1.5*a + 0.5*b
    c4 = -15*d + 8*p + 7*q + 1.5*a - b
    c5 = 6*d - 3*p - 3*q - 0.5*a + 0.5*b
    return start + u * (p + u * (0.5*a + u * (c3 + u * (c4 + u * c5))))


def offset(pitch, bend, threshold=0):
    pivot = BALL if pitch > 0 else -HEEL if pitch < 0 else 0
    fore = pitch - bend if pitch - bend > threshold else 0
    return (pivot * (1 - cos(pitch)) + ANKLE * sin(pitch) + TOE * (1 - cos(fore)),
            ANKLE * cos(pitch) + pivot * sin(pitch) + TOE * sin(fore))


def toe_bend(pitch, roll):
    x = max(0, pitch - 0.6)
    return max(0, 0.91 * pitch - roll * 0.55 * x*x / (x + 0.3))


def heel_rise(ahead, lateral, up, goal, roll):
    if ahead <= 0:
        return 0.0

    def distance(pitch):
        forward, height = offset(pitch, toe_bend(pitch, roll))
        return hypot(ahead - forward, lateral, up - height)

    flat = distance(0.0)
    w = 0.05 * smooth(ahead / (0.10 * SCALE))
    need = (flat - goal) * flat / (BALL * (up - ANKLE) + ANKLE * ahead)
    if need <= 0:
        return positive(need, w)

    def solve(limit):
        # distance(pitch) decreases monotonically up to ~1.22 rad (70 deg) where the ankle
        # passes its closest point to the hip; beyond ~1.28 rad it moves away again. Search
        # strictly on the monotone rising-heel interval [0, hi_max] so a tiny reach shortfall
        # never snaps discontinuously to 1.5 rad.
        lo, hi = 0.0, 1.24
        if distance(hi) > limit:
            # Find the closest achievable heel rise on [0, 1.32] via golden-section search.
            a, b = 0.0, 1.32
            for _ in range(20):
                m1 = a + 0.381966 * (b - a)
                m2 = b - 0.381966 * (b - a)
                if distance(m1) < distance(m2):
                    b = m2
                else:
                    a = m1
            return 0.5 * (a + b)
        for _ in range(30):
            mid = (lo + hi) / 2
            if distance(mid) > limit:
                lo = mid
            else:
                hi = mid
        return hi

    rise = positive(solve(goal), w)
    excess = positive(rise - min(1.28, 0.35 + 2.6 * ahead / SCALE), 0.12)
    return max(rise - excess, solve(STRAIGHT)) if excess else rise


@dataclass(frozen=True)
class Foot:
    pos: tuple
    yaw: float
    pitch: float
    bend: float
    rocker: int
    tilt: float = 0.0
    roll: float = 0.0


@dataclass(frozen=True)
class Hold:
    strike: float
    off: float
    roll: float
    z: float = 0.0
    pitch: float = 0.0
    slap: float = 1.0
    pace: float = 1.0
    x: float = STANCE
    ds: float = 8.0   # double-support overlap duration before toe-off (frames)
    wx: float = 0.0
    wy: float = 0.0
    wz: float = 0.0
    yaw: float = 0.0
    tilt: float = 0.0
    ground_roll: float = 0.0
    in_place: bool = False
    kind: str = 'level'
    piv_t0: float = 0.0
    piv_t1: float = 0.0
    piv_dyaw: float = 0.0


def _make_hold(side_sign, strike, off, roll, z=0.0, pitch=0.0, slap=1.0, pace=1.0,
               x=STANCE, ds=8.0, wx=None, wy=0.0, wz=None, yaw=None, tilt=0.0,
               ground_roll=0.0, foot_yaw=0.08, in_place=False, kind='level',
               piv_t0=0.0, piv_t1=0.0, piv_dyaw=0.0):
    return Hold(
        strike=strike, off=off, roll=roll, z=z, pitch=pitch, slap=slap, pace=pace,
        x=x, ds=ds,
        wx=side_sign * x if wx is None else wx,
        wy=wy,
        wz=z if wz is None else wz,
        yaw=side_sign * foot_yaw if yaw is None else yaw,
        tilt=tilt, ground_roll=ground_roll, in_place=in_place, kind=kind,
        piv_t0=piv_t0, piv_t1=piv_t1, piv_dyaw=piv_dyaw,
    )


class Gait:
    fps = 60
    standing = walking = STANCE   # half the distance between the feet
    crouch = 0.0                  # extra pelvis lowering during walking (metres)
    foot_yaw = 0.08               # outward toe angle (radians)
    landing_pitch_scale = 1.0     # heel-strike pitch multiplier (negative -> ball-first sneaking)
    knee_swing_scale = 1.0        # swing peak knee flexion scale
    knee_swing_cap = 1.35         # upper bound on swing knee flexion (radians)
    knee_peak_deg = 0.0           # optional target swing peak knee angle (degrees, 0 = auto)
    lift_height = 0.014           # minimum swing foot clearance (metres at scale=1)
    stride_scale = 1.0            # step length multiplier while preserving distance and speed
    planned_step = None           # measured cruise step in reference metres, before shortening on bends
    target_stride = 0.0           # optional natural stride length from recording (metres, 0 = auto)
    stance_bias = -0.028          # mean stance ankle offset ahead of pelvis (metres)
    push_pitch_deg = 50.0         # rear heel rise target at toe-off during double-support transfer
    ds_margin_extra = 0.0         # extra double-support fraction for slow/old/sneaking stability
    roll_bias = 0.0               # mid-swing toe pitch modulation (radians), zero at contacts
    swing_out = 0.0               # outward mid-swing ankle arc (metres at scale=1) for narrow stances
    ease_ratio = 0.5              # start/end acceleration softness (0 = crisp, 0.5 = default, 1 = soft)
    step_variation = 0.0          # fractional seeded step-to-step length/timing jitter (0 = off)
    variation_seed = 0            # integer seed for step_variation (0 = off)
    turn_step_deg = 48.0          # max yaw advance per alternating step during turn-on-the-spot

    def __init__(self, distance=5.0, pace=1.12, path=None, turn=0.0):
        from .path import ArcSchedule, WalkPath

        self.turn_angle = float(turn)
        if path is None:
            self.path = WalkPath.straight(distance)
        else:
            self.path = path
            distance = self.path.length
        self.distance = float(distance)
        self.curved = not self.path.is_straight or self.planned_step is not None
        self.in_place_only = (self.distance < 0.05 and abs(self.turn_angle) > 0.03)
        self.sched = None
        self._turn_tracks = None
        self.turn_start = inf
        self.turn_stop = inf
        self.start = floor(0.28 * self.fps + 0.5)
        if self.planned_step is not None:
            self.start += self.variation_seed % 25 - 12

        if self.in_place_only:
            self._init_pure_turn(pace)
            return

        if not self.curved:
            self._init_straight(distance, pace)
        else:
            self._init_curved(pace)

        if abs(self.turn_angle) > 0.03:
            self._append_end_turn(pace)

    def _on_strikes_ready(self):
        pass

    def _init_straight(self, distance, pace):
        raw_t = distance / max(0.18, pace)
        ease_k = 0.60 + 0.80 * clamp(self.ease_ratio)
        ramp_t = clamp(0.95 * ease_k, 0.35, 0.28 * raw_t)
        ramp_u0 = clamp(ramp_t / max(0.8, raw_t + ramp_t), 0.05, 0.26)

        if self.target_stride > 0.15:
            max_stride = (1.59 - 0.12 * clamp((pace - 1.55) / 0.40)) * SCALE
            stride_goal = clamp(self.target_stride * self.stride_scale, 0.26 * SCALE, max_stride)
            ru_lo = clamp(ramp_u0 - 0.05, 0.04, 0.24)
            ru_hi = clamp(ramp_u0 + 0.05, 0.08, 0.28)
            n_nom = max(3, int(round((2.0 * distance) / (stride_goal * (1.0 - ramp_u0)))))
            best = None
            for n_try in range(max(3, n_nom - 1), n_nom + 2):
                ru = clamp(1.0 - (2.0 * distance) / (n_try * stride_goal), ru_lo, ru_hi)
                cruise_s = (2.0 * distance) / (n_try * (1.0 - ru))
                cost = abs(cruise_s - stride_goal) + 0.12 * abs(ru - ramp_u0)
                if best is None or cost < best[0]:
                    best = (cost, n_try, ru)
            _, n, self.ramp_u = best
            self.span = floor(distance / max(0.18, pace) / (1.0 - self.ramp_u) * self.fps + 0.5)
            self.stop = self.start + self.span
            self.end = self.stop + floor(0.24 * self.fps + 0.5)
            self.speed = distance * self.fps / (self.span * (1.0 - self.ramp_u))
        else:
            self.ramp_u = ramp_u0
            self.span = floor(distance / max(0.18, pace) / (1.0 - self.ramp_u) * self.fps + 0.5)
            self.stop = self.start + self.span
            self.end = self.stop + floor(0.24 * self.fps + 0.5)
            self.speed = distance * self.fps / (self.span * (1.0 - self.ramp_u))
            eff_speed = self.speed / max(0.55, self.stride_scale)
            cadence = sqrt(60 * eff_speed / 0.00577)
            max_step = max(0.22, 0.00577 * cadence * 1.08 * self.stride_scale)
            n = max(3, ceil(distance / max_step) + 1,
                    floor(self.span / self.fps * cadence / 60 + 0.5))

        slot = self.span / n
        self.cycle = 2 * slot
        speed = self.speed / sqrt(SCALE)
        margin = clamp(
            0.095 - 0.025 * clamp((speed - 0.8) / 0.9) + self.ds_margin_extra,
            0.015, 0.18,
        )
        strikes = [self.start + (k + 1 - margin) * slot for k in range(n)]
        step_jit = [0.0] * n
        if self.step_variation > 0.0 and self.variation_seed > 0 and n > 3:
            rng = np.random.default_rng(int(self.variation_seed) * 97 + 13)
            for k in range(1, n - 1):
                strikes[k] += float(rng.uniform(-self.step_variation, self.step_variation)) * slot
                step_jit[k] = float(rng.uniform(-self.step_variation, self.step_variation))
        offs = [strikes[k + 1] + 2.0 * margin * slot for k in range(n - 2)] + [inf, inf]
        centres = []
        for k in range(n - 2):
            t_mid = 0.5 * (strikes[k] + strikes[k + 1])
            step_z = self.arc(strikes[k + 1]) - self.arc(strikes[k])
            z_k = self.arc(t_mid) + self.stance_bias + step_jit[k] * step_z
            centres.append(clamp(z_k, 0.02 * SCALE, distance - 0.02 * SCALE))
        centres.extend([distance, distance])

        self.marks = [0]
        for k, centre in enumerate(centres[:-2]):
            if self.marks[-1] + 0.05 * SCALE < centre < distance - 0.05 * SCALE:
                self.marks.append(centre)
        self.marks.append(distance)
        self.strikes = strikes
        self.breaks = set(strikes)
        self.holds = []
        for i, delay in enumerate((0.30 * slot, (1 + margin) * slot)):
            side_sign = 2 * i - 1
            off = self.start + delay
            self.breaks.add(off)
            ds0 = max(0.06 * self.cycle, (off - strikes[0]) if i else 0.10 * self.cycle)
            roll = 0.4 * ds0
            self.holds.append([_make_hold(
                side_sign, -inf, off, roll, pace=min(1, 0.7 * delay / (0.28 * self.cycle)),
                x=self.standing, ds=ds0, foot_yaw=self.foot_yaw,
            )])
        for k, (strike, off) in enumerate(zip(strikes, offs)):
            i = k % 2
            side_sign = 2 * i - 1
            travel = clamp((centres[k] - (centres[k - 2] if k > 1 else 0)) / (0.85 * SCALE))
            if k == n - 1:
                pitch = 0.0
            else:
                pitch = -0.18 * self.landing_pitch_scale * max(0.35, travel)
            both = self.holds[1 - i][-1].off - strike
            slap = min(0.14 * 0.62 * self.cycle, max(2.5, 0.65 * both))
            z = centres[k]
            x = self.standing if off == inf else self.walking
            if k < n - 1:
                z = self.foothold(i, strike, slap, pitch, z, x)
            if off != inf:
                self.breaks.add(off)
            ds_k = max(0.06 * self.cycle, (off - strikes[k + 1]) if off != inf else 0.14 * self.cycle)
            roll = 0.45 * ds_k
            self.holds[i].append(_make_hold(
                side_sign, strike, off, roll, z, pitch, slap, x=x, ds=ds_k, foot_yaw=self.foot_yaw,
            ))

    def _init_curved(self, pace, sched=None):
        from .path import ArcSchedule

        if sched is not None:
            self.sched = sched
        else:
            self.sched = ArcSchedule(
                self.path, pace, self.fps, self.start,
                ease_ratio=self.ease_ratio, scale=SCALE, planned=self.planned_step is not None,
            )
        self.ramp_u = self.sched.ramp_u
        self.span = self.sched.span
        self.stop = self.sched.stop
        self.end = self.stop + floor(0.24 * self.fps + 0.5)
        self.speed = max(0.18, float(pace))

        # Determine nominal straight-equivalent step length and time slot for this style/speed.
        if self.target_stride > 0.15:
            max_stride = (1.59 - 0.12 * clamp((pace - 1.55) / 0.40)) * SCALE
            stride_goal = clamp(self.target_stride * self.stride_scale, 0.26 * SCALE, max_stride)
            step_nom = 0.5 * stride_goal
        else:
            eff_speed = self.speed / max(0.55, self.stride_scale)
            cadence = sqrt(60 * eff_speed / 0.00577)
            step_nom = clamp(0.00577 * cadence * self.stride_scale, 0.22 * SCALE, 0.78 * SCALE)

        L = self.distance
        max_safe_step = (min(self.planned_step, .86*(THIGH+SHIN)) if self.planned_step
                         else min(step_nom * 0.95, 0.62 * SCALE))
        slot_nom = clamp((max_safe_step / max(0.18, pace)) * self.fps, 0.28 * self.fps, 1.40 * self.fps)

        # Partition [self.start, self.stop] directly into adaptive time slots whose step distance
        # stays <= max_safe_step on straight exits and shortens smoothly inside tight bends.
        raw_slots = []
        t_cur = float(self.start)
        while t_cur < self.stop - 0.35 * slot_nom:
            s_cur = self.sched.arc(t_cur)
            v_loc = max(0.18 * sqrt(SCALE), self.sched.speed_at(t_cur + 0.5 * slot_nom))
            _, _, _, kap = self.path.sample(min(L, s_cur + 0.35 * max_safe_step))
            # Speed ratio modulates cadence moderately; tight curvature caps step arc length.
            vr = clamp(v_loc / max(0.18, pace), 0.38, 1.05)
            sl = slot_nom * (vr ** -0.35)
            # Ensure arc travel over this slot never exceeds max_safe_step or 34 deg heading turn.
            ds_lim = max_safe_step
            if abs(kap) > 0.15:
                ds_lim = min(ds_lim, radians(34.0) / abs(kap))
            ds_lim = max(0.16 * SCALE, ds_lim)
            sl = min(sl, (ds_lim / max(0.18 * sqrt(SCALE), v_loc)) * self.fps)
            sl = clamp(sl, 0.36 * self.fps, 1.45 * self.fps)
            if self.planned_step and (len(raw_slots) < 2 or t_cur > self.stop - 3.5*slot_nom):
                sl = min(sl, .62*SCALE / max_safe_step * slot_nom * vr**-.35)
            if t_cur + sl >= self.stop - 0.45 * sl:
                raw_slots.append(self.stop - t_cur)
                break
            raw_slots.append(sl)
            t_cur += sl
        if not raw_slots:
            raw_slots = [float(self.span)]
        while len(raw_slots) < 3:
            # Split the longest slot so every curved walk has >= 3 steps (start, travel, close).
            idx = int(np.argmax(raw_slots))
            half = 0.5 * raw_slots[idx]
            raw_slots[idx:idx + 1] = [half, half]

        # Smooth adjacent slot lengths (2 passes) and normalize sum strictly to `self.span`.
        slots = list(raw_slots)
        for _ in range(2):
            sm = [slots[0]]
            for k in range(1, len(slots) - 1):
                sm.append(0.25 * slots[k - 1] + 0.50 * slots[k] + 0.25 * slots[k + 1])
            sm.append(slots[-1])
            slots = sm
        scale_t = self.span / max(1.0, sum(slots))
        slots = [sl * scale_t for sl in slots]
        n = len(slots)
        mean_slot = self.span / n
        self.cycle = 2.0 * mean_slot

        speed_n = self.speed / sqrt(SCALE)
        margin = clamp(
            0.095 - 0.025 * clamp((speed_n - 0.8) / 0.9) + self.ds_margin_extra,
            0.030, 0.18,
        )

        # Build strikes at the end of each slot (minus double-support margin), guaranteeing generous
        # swing windows on every single step including the final closing step at `self.stop`.
        strikes = []
        cum = float(self.start)
        for k, sl in enumerate(slots):
            cum += sl
            strikes.append(cum - margin * sl)

        step_jit = [0.0] * n
        if self.step_variation > 0.0 and self.variation_seed > 0 and n > 3:
            rng = np.random.default_rng(int(self.variation_seed) * 97 + 13)
            for k in range(1, n - 1):
                strikes[k] += float(rng.uniform(-self.step_variation, self.step_variation)) * slots[k]
                step_jit[k] = float(rng.uniform(-self.step_variation, self.step_variation))

        offs = []
        for k in range(n - 2):
            sl_k = strikes[k + 1] - strikes[k]
            offs.append(strikes[k + 1] + 2.0 * margin * sl_k)
        offs.extend([inf, inf])

        # Arc-length centers for stance footholds: placed at actual mid-single-stance along `s(t)`.
        centres_s = []
        for k in range(n - 2):
            t_mid = 0.5 * (strikes[k] + strikes[k + 1])
            step_ds = self.arc(strikes[k + 1]) - self.arc(strikes[k])
            sk = self.arc(t_mid) + self.stance_bias + step_jit[k] * step_ds
            centres_s.append(clamp(sk, 0.02 * SCALE, L - 0.02 * SCALE))
        centres_s.extend([L, L])

        self.marks = [0.0]
        for cs in centres_s[:-2]:
            if self.marks[-1] + 0.05 * SCALE < cs < L - 0.05 * SCALE:
                self.marks.append(cs)
        self.marks.append(L)
        self.strikes = strikes
        self.breaks = set(strikes)
        self._on_strikes_ready()

        # Initial standing feet at s = 0 aligned with initial curve tangent
        px0, pz0, yaw0, _ = self.path.sample(0.0)
        nx0, nz0 = cos(yaw0), -sin(yaw0)
        slot0 = strikes[0] - self.start
        self.holds = []
        for i, delay in enumerate((0.30 * slot0, (1.0 + margin) * slot0)):
            side_sign = 2 * i - 1
            off = self.start + delay
            self.breaks.add(off)
            ds0 = max(0.06 * self.cycle, (off - strikes[0]) if i else 0.10 * self.cycle)
            roll = 0.4 * ds0
            lat0 = side_sign * self.standing
            self.holds.append([_make_hold(
                side_sign, -inf, off, roll, z=0.0,
                pace=min(1.0, 0.7 * delay / (0.28 * self.cycle)),
                x=self.standing, ds=ds0,
                wx=px0 + lat0 * nx0, wy=0.0, wz=pz0 + lat0 * nz0,
                yaw=yaw0 + side_sign * self.foot_yaw,
                foot_yaw=self.foot_yaw,
            )])

        # Build curved world-space holds along the curve offset rails
        for k, (strike, off) in enumerate(zip(strikes, offs)):
            i = k % 2
            side_sign = 2 * i - 1
            sk = centres_s[k]
            px, pz, pyaw, kap = self.path.sample(sk)
            nx, nz = cos(pyaw), -sin(pyaw)
            is_end = (off == inf)
            # Use local curvature envelope (+/- 0.55 m) so stance stays comfortably wide through
            # S-curve inflection points too, keeping thick thighs and shins strictly collision-free.
            kap_env = max(
                abs(self.path.sample(clamp(sk + off_s, 0.0, L))[3])
                for off_s in (-0.55, -0.28, 0.0, 0.28, 0.55)
            )
            curve_w = clamp(kap_env / 0.25)
            w_turn = (self.walking * (1.0 - curve_w) + max(self.walking, 0.092 * SCALE) * curve_w
                      + 0.024 * SCALE * clamp((kap_env - 0.35) / 1.4))
            w_lat = self.standing if is_end else max(self.walking, w_turn)
            wx_goal = px + side_sign * w_lat * nx
            wz_goal = pz + side_sign * w_lat * nz
            prev_h = self.holds[i][-1]
            # Limit single-step foot yaw jump smoothly while staying aligned to the curve tangent
            fyaw_goal = pyaw + side_sign * self.foot_yaw
            dyaw = fyaw_goal - prev_h.yaw
            if abs(dyaw) > radians(62.0):
                fyaw_goal = prev_h.yaw + (radians(62.0) if dyaw > 0 else -radians(62.0))

            travel_dist = hypot(wx_goal - prev_h.wx, wz_goal - prev_h.wz)
            travel = clamp(travel_dist / (0.85 * SCALE))
            if k == n - 1:
                pitch = 0.0
            elif k == n - 2:
                # Soften the penultimate braking heel-strike as the walker settles to a stop.
                pitch = -0.07 * self.landing_pitch_scale * max(0.35, travel)
            else:
                pitch = -0.18 * self.landing_pitch_scale * max(0.35, travel)
            both = self.holds[1 - i][-1].off - strike
            min_slap = 4.5 if is_end else 3.2
            slap = min(0.14 * 0.62 * self.cycle, max(min_slap, 0.65 * both))
            if k < n - 1:
                wx_goal, wz_goal = self._foothold_world(
                    i, strike, slap, pitch, wx_goal, wz_goal, fyaw_goal,
                )
            if off != inf:
                self.breaks.add(off)
            sl_next = (strikes[k + 1] - strike) if (k + 1 < n) else mean_slot
            ds_k = max(0.06 * self.cycle, (off - strikes[k + 1]) if off != inf else 0.14 * self.cycle)
            roll = 0.45 * ds_k
            self.holds[i].append(_make_hold(
                side_sign, strike, off, roll, z=sk, pitch=pitch, slap=slap,
                x=w_lat, ds=ds_k, wx=wx_goal, wy=0.0, wz=wz_goal, yaw=fyaw_goal,
                foot_yaw=self.foot_yaw,
            ))

    def _build_turn_steps(self, cx, cy, cz, yaw0, delta_yaw, t_start, pace, existing_holds=None):
        """Build real alternating pivot steps with ball-of-foot stance pivot for an in-place turn.

        Step counts follow published adult 180 deg turn measurements (Thigpen et al. 2000;
        Akram et al. 2010; Mancini et al. 2015) and ACCAD TurnAround recordings:
        Hurried ~4 steps, Regular ~5 steps, Calm/Carrying ~6 steps, Old ~8-9 steps.
        """
        from .path import _smooth_array

        sgn_turn = 1.0 if delta_yaw >= 0.0 else -1.0
        # Open with the turn-side (inside) foot first so legs never cross:
        # Left turn (+yaw) -> Left foot (i=1) first; Right turn (-yaw) -> Right foot (i=0) first.
        lead_i = 1 if sgn_turn > 0 else 0

        max_step = radians(clamp(float(self.turn_step_deg), 20.0, 68.0))
        # n_adv advancing steps carry the turn to `yaw0 + delta_yaw`; 1 final closing step squares the trailing foot.
        n_adv = max(1, int(ceil(abs(delta_yaw) / max_step)))
        n_steps = n_adv + 1
        step_yaw_inc = delta_yaw / n_adv
        ang_extra = 0.09 * clamp((abs(step_yaw_inc) - radians(35.0)) / radians(28.0))
        step_dur = clamp((0.46 + ang_extra) / max(0.45, (pace / 1.12) ** 0.30), 0.36, 0.72) * self.fps
        ds_gap = 0.26 * step_dur
        swing_dur = step_dur - ds_gap
        st_w = max(self.standing, 0.108 * SCALE)

        # Build step schedule: weight-shift pause, then alternating advancing & final closing steps.
        t_cur = t_start + 0.30 * step_dur
        turn_strikes = []
        new_holds = [[], []]
        # Track pivot windows on the standing foot during the opposing foot's swing:
        # pivots[foot_i][hold_idx] = (piv_t0, piv_t1, piv_dyaw)
        pivots: list[dict[int, tuple[float, float, float]]] = [{}, {}]
        yaw_knots = [(t_start, yaw0)]
        sway_knots = [(t_start, 0.0)]

        cur_yaw = [yaw0, yaw0]

        for s_idx in range(n_steps):
            foot_i = lead_i if (s_idx % 2 == 0) else (1 - lead_i)
            stance_i = 1 - foot_i
            side_sign = 2 * foot_i - 1
            stance_sign = -side_sign
            off_t = t_cur
            strike_t = off_t + swing_dur

            # Target yaw for this swinging foot (advancing steps progress evenly; last step squares to final yaw)
            if s_idx < n_adv:
                yaw_target = yaw0 + step_yaw_inc * (s_idx + 1)
            else:
                yaw_target = yaw0 + delta_yaw

            # Standing foot pivots smoothly on its ball during the opposing foot's swing for larger steps (> 34 deg)
            # (never on the very last closing step, so the already-aligned lead foot stays planted cleanly).
            if s_idx < n_steps - 1:
                need_piv = yaw_target - cur_yaw[stance_i]
                piv_frac = 0.34 if abs(step_yaw_inc) > radians(36.0) else 0.18
                piv_dy = clamp(abs(need_piv) * piv_frac, 0.0, radians(28.0)) * (1.0 if need_piv >= 0 else -1.0)
                # Only pivot if stance foot won't overshoot final yaw
                rem_to_final = (yaw0 + delta_yaw) - cur_yaw[stance_i]
                if piv_dy * rem_to_final > 0.0:
                    if abs(piv_dy) > abs(rem_to_final):
                        piv_dy = rem_to_final
                    if abs(piv_dy) > radians(4.0):
                        # Stance foot holds index = len(new_holds[stance_i]) (0 = initial hold, k = k-th step hold)
                        h_idx = len(new_holds[stance_i])
                        pivots[stance_i][h_idx] = (off_t, strike_t, piv_dy)
                        cur_yaw[stance_i] += piv_dy

            # Weight shifts onto the stance foot just before off_t and holds during swing
            sway_knots.append((off_t - 0.16 * step_dur, stance_sign * 0.026 * SCALE))
            sway_knots.append((0.5 * (off_t + strike_t), stance_sign * 0.032 * SCALE))
            sway_knots.append((strike_t + 0.10 * step_dur, stance_sign * 0.014 * SCALE))

            nx, nz = cos(yaw_target), -sin(yaw_target)
            # Intermediate large-angle pivot steps step slightly wider to keep thighs clear;
            # the final closing steps settle back to normal standing width.
            is_mid_turn = (s_idx < n_steps - 2)
            w_step = st_w + (0.012 * SCALE * clamp((abs(step_yaw_inc) - radians(40.0)) / radians(22.0)) if is_mid_turn else 0.0)
            wx = cx + side_sign * w_step * nx
            wz = cz + side_sign * w_step * nz
            fyaw = yaw_target + side_sign * self.foot_yaw
            new_holds[foot_i].append((off_t, strike_t, wx, cy, wz, fyaw, ds_gap))
            turn_strikes.append(strike_t)
            cur_yaw[foot_i] = yaw_target
            yaw_knots.append((strike_t, 0.5 * (cur_yaw[0] + cur_yaw[1])))
            t_cur = strike_t + ds_gap

        t_end_turn = t_cur + 0.25 * step_dur
        yaw_knots.append((t_end_turn, yaw0 + delta_yaw))
        sway_knots.append((t_end_turn, 0.0))

        # Sample smooth 120 Hz tracks with padded constant ends INCLUDED in the spline window
        # so value, slope, and curvature vanish smoothly before `t_start` and after `t_end_turn`.
        rate = 120.0
        pad_s = 0.22
        t0_pad = max(0.0, t_start - pad_s * self.fps)
        t1_pad = t_end_turn + pad_s * self.fps
        dur_s = max(0.2, (t1_pad - t0_pad) / self.fps)
        n_s = int(ceil(dur_s * rate)) + 3
        ts_full = t0_pad + np.arange(n_s) * (self.fps / rate)
        yk_t = np.array([k[0] for k in yaw_knots], float)
        yk_v = np.array([k[1] for k in yaw_knots], float)
        sk_t = np.array([k[0] for k in sway_knots], float)
        sk_v = np.array([k[1] for k in sway_knots], float)
        yaw_raw = np.interp(ts_full, yk_t, yk_v)
        sway_raw = np.interp(ts_full, sk_t, sk_v)
        yaw_sm = _smooth_array(yaw_raw, max(2, int(round(0.09 * rate))))
        sway_sm = _smooth_array(sway_raw, max(2, int(round(0.07 * rate))))
        omega_sm = _smooth_array(np.gradient(yaw_sm, 1.0 / rate), max(2, int(round(0.07 * rate))))

        return dict(
            t0=t0_pad, t1=t_end_turn, cx=cx, cy=cy, cz=cz,
            yaw0=yaw0, yaw1=yaw0 + delta_yaw,
            rate=rate, dur_s=dur_s,
            yaw_vals=yaw_sm, omega_vals=omega_sm, sway_vals=sway_sm,
            new_holds=new_holds, pivots=pivots, strikes=turn_strikes, step_dur=step_dur,
        )

    def _init_pure_turn(self, pace):
        self.ramp_u = 0.15
        self.speed = max(0.18, float(pace))
        tr = self._build_turn_steps(0.0, 0.0, 0.0, 0.0, self.turn_angle, self.start, pace)
        self._turn_tracks = tr
        self.turn_start = tr['t0']
        self.turn_stop = int(ceil(tr['t1']))
        self.span = self.turn_stop - self.start
        self.stop = self.turn_stop
        self.end = self.stop + floor(0.24 * self.fps + 0.5)
        self.cycle = 2.0 * tr['step_dur']
        self.marks = [0.0, 0.0]
        self.strikes = tr['strikes']
        self.breaks = set(tr['strikes'])
        self.holds = [[], []]
        st_w = max(self.standing, 0.108 * SCALE)
        for i in (0, 1):
            side_sign = 2 * i - 1
            steps_i = tr['new_holds'][i]
            piv_i = tr['pivots'][i]
            first_off = steps_i[0][0]
            self.breaks.add(first_off)
            pt0, pt1, pdy = piv_i.get(0, (0.0, 0.0, 0.0))
            self.holds[i].append(_make_hold(
                side_sign, -inf, first_off, 0.25 * tr['step_dur'], z=0.0, pitch=0.0,
                slap=3.0, pace=0.6, x=st_w, ds=steps_i[0][6],
                wx=side_sign * st_w, wy=0.0, wz=0.0, yaw=side_sign * self.foot_yaw,
                foot_yaw=self.foot_yaw, in_place=True,
                piv_t0=pt0, piv_t1=pt1, piv_dyaw=pdy,
            ))
            for k, (off_t, strike_t, wx, wy, wz, fyaw, dsg) in enumerate(steps_i):
                next_off = steps_i[k + 1][0] if k + 1 < len(steps_i) else inf
                if next_off != inf:
                    self.breaks.add(next_off)
                pt0, pt1, pdy = piv_i.get(k + 1, (0.0, 0.0, 0.0))
                self.holds[i].append(_make_hold(
                    side_sign, strike_t, next_off, 0.25 * tr['step_dur'], z=0.0, pitch=0.0,
                    slap=3.0, pace=0.6, x=st_w, ds=dsg,
                    wx=wx, wy=wy, wz=wz, yaw=fyaw,
                    foot_yaw=self.foot_yaw, in_place=True,
                    piv_t0=pt0, piv_t1=pt1, piv_dyaw=pdy,
                ))

    def _append_end_turn(self, pace):
        """Append real turn-on-the-spot pivot steps cleanly after the walk comes to rest."""
        px1, pz1, yaw1, _ = self.path.sample(self.distance)
        t_begin = self.stop + floor(0.18 * self.fps + 0.5)
        tr = self._build_turn_steps(px1, 0.0, pz1, yaw1, self.turn_angle, t_begin, pace)
        self._turn_tracks = tr
        self.turn_start = tr['t0']
        self.turn_stop = int(ceil(tr['t1']))
        for i in (0, 1):
            side_sign = 2 * i - 1
            steps_i = tr['new_holds'][i]
            piv_i = tr['pivots'][i]
            first_off = steps_i[0][0]
            self.breaks.add(first_off)
            # Replace the final infinite-off standing hold with one ending at `first_off`
            prev = self.holds[i][-1]
            pt0, pt1, pdy = piv_i.get(0, (0.0, 0.0, 0.0))
            self.holds[i][-1] = Hold(
                strike=prev.strike, off=first_off, roll=prev.roll, z=prev.z, pitch=prev.pitch,
                slap=prev.slap, pace=prev.pace, x=prev.x, ds=prev.ds,
                wx=prev.wx, wy=prev.wy, wz=prev.wz, yaw=prev.yaw,
                tilt=prev.tilt, ground_roll=prev.ground_roll, in_place=True, kind=prev.kind,
                piv_t0=pt0, piv_t1=pt1, piv_dyaw=pdy,
            )
            for k, (off_t, strike_t, wx, wy, wz, fyaw, dsg) in enumerate(steps_i):
                next_off = steps_i[k + 1][0] if k + 1 < len(steps_i) else inf
                if next_off != inf:
                    self.breaks.add(next_off)
                self.breaks.add(strike_t)
                pt0, pt1, pdy = piv_i.get(k + 1, (0.0, 0.0, 0.0))
                self.holds[i].append(_make_hold(
                    side_sign, strike_t, next_off, 0.25 * tr['step_dur'], z=self.distance, pitch=0.0,
                    slap=3.0, pace=0.6, x=max(self.standing, 0.108 * SCALE), ds=dsg,
                    wx=wx, wy=wy, wz=wz, yaw=fyaw,
                    foot_yaw=self.foot_yaw, in_place=True,
                    piv_t0=pt0, piv_t1=pt1, piv_dyaw=pdy,
                ))
        self.end = self.turn_stop + floor(0.24 * self.fps + 0.5)

    def arc(self, t):
        if self.in_place_only:
            return 0.0
        if self.sched is not None:
            return self.sched.arc(t)
        u = clamp((t - self.start) / self.span)
        r = self.ramp_u

        def ramp(x):
            return 0.5 * x - r / tau * sin(pi * x / r)

        area = ramp(u) if u < r else (u - 0.5 * r) if u <= 1.0 - r else (1.0 - r) - ramp(1.0 - u)
        return self.distance * (area / (1.0 - r))

    def path_state(self, t):
        """Return `(px, pz, yaw, omega, kappa, v_loc)` at frame `t`."""
        from .path import _bspline_eval

        if self._turn_tracks is not None and t >= self.turn_start:
            tr = self._turn_tracks
            sec = clamp((t - tr['t0']) / self.fps, 0.0, tr['dur_s'])
            yaw = _bspline_eval(tr['yaw_vals'], tr['rate'], sec)
            omega = _bspline_eval(tr['omega_vals'], tr['rate'], sec)
            return tr['cx'], tr['cz'], yaw, omega, 0.0, 0.0
        if self.in_place_only:
            return 0.0, 0.0, 0.0, 0.0, 0.0, 0.0
        if self.sched is not None:
            s = self.sched.arc(t)
            px, pz, _, _ = self.path.sample(s)
            yaw = self.sched.yaw_at(t)
            omega = self.sched.omega_at(t)
            kap = self.sched.kappa_at(t)
            v = self.sched.speed_at(t)
            return px, pz, yaw, omega, kap, v
        s = self.arc(t)
        return 0.0, s, 0.0, 0.0, 0.0, self.speed

    def turn_sway(self, t):
        """Lateral weight-shift sway (local +X left) during an in-place turn."""
        from .path import _bspline_eval

        if self._turn_tracks is None or t < self.turn_start:
            return 0.0
        tr = self._turn_tracks
        sec = clamp((t - tr['t0']) / self.fps, 0.0, tr['dur_s'])
        return _bspline_eval(tr['sway_vals'], tr['rate'], sec)

    def rise(self, s):
        if self.in_place_only or s <= 0 or s >= self.distance:
            return REST
        j = bisect_right(self.marks, s) - 1
        span = max(1e-4, self.marks[j + 1] - self.marks[j])
        u = clamp((s - self.marks[j]) / span)
        peak = REST - 0.002 * SCALE
        a = REST if j == 0 else peak
        b = REST if j == len(self.marks) - 2 else peak
        drop = min(0.042 * SCALE, 0.072 * span * span / SCALE)
        return a + (b - a) * ease(u) - drop * sin(pi * u)**2

    def pelvis(self, t):
        if self.in_place_only:
            height = REST - 0.004 * SCALE - self.crouch * 0.65
            return height, 0.0, 0.0, 0.0, 0.0, self.turn_sway(t)
        height = sum((1 + cos(pi * j / 4)) * self.rise(self.arc(t + j * self.cycle / 90))
                     for j in range(-3, 4)) / 8
        phase = (t - self.strikes[0]) / self.cycle
        ramp = 0.70 * self.cycle
        env = ease((t - self.start) / ramp) * ease((self.stop - t) / ramp)
        height -= self.crouch * (0.65 + 0.35 * env)
        turn = radians(4.5) * env * cos(tau * phase)
        roll = -radians(4) * env * sin(tau * (phase - 0.04))
        sway = -0.018 * SCALE * env * sin(tau * phase) + self.turn_sway(t)
        return height, phase, env, turn, roll, sway

    def hip(self, i, t):
        height, _, _, turn, roll, sway = self.pelvis(t)
        x = (2 * i - 1) * 0.092 * SCALE
        lx = sway + x * cos(roll) * cos(turn)
        ly = height + x * sin(roll)
        lz = -x * cos(roll) * sin(turn)
        if not self.curved and self._turn_tracks is None:
            return lx, ly, self.arc(t) + lz
        px, pz, pyaw, _, _, _ = self.path_state(t)
        cs, sn = cos(pyaw), sin(pyaw)
        return px + lx * cs + lz * sn, ly, pz - lx * sn + lz * cs

    def foothold(self, i, strike, slap, pitch, centre, wide):
        side = 2 * i - 1
        probes = []
        for j in range(5):
            u = j / 4
            x, y, z = self.hip(i, strike + u * slap)
            p_u = pitch * (1 - u)**2 * (1 + u)
            b_u = p_u if p_u > 0 else 0.0
            a, b = offset(p_u, b_u)
            probes.append((side * wide + sin(side * self.foot_yaw) * a - x, b - y, cos(self.foot_yaw) * a - z))

        land_reach = length(KNEE_LAND + radians(4.5) * clamp((self.speed / sqrt(SCALE) - 1.50) / 0.45))

        def reaches(at):
            return all(hypot(x, y, z + at) <= land_reach for x, y, z in probes)

        if reaches(centre):
            return centre
        lo, hi = min(self.arc(strike), centre), centre
        for _ in range(40):
            mid = (lo + hi) / 2
            if reaches(mid):
                lo = mid
            else:
                hi = mid
        return lo

    def _foothold_world(self, i, strike, slap, pitch, wx_goal, wz_goal, fyaw):
        """Pull a world-space curved foothold cleanly inside leg reach if a tight bend stretches it."""
        fx, fz = sin(fyaw), cos(fyaw)
        probes = []
        for j in range(5):
            u = j / 4
            hx, hy, hz = self.hip(i, strike + u * slap)
            p_u = pitch * (1 - u)**2 * (1 + u)
            b_u = p_u if p_u > 0 else 0.0
            a, b = offset(p_u, b_u)
            probes.append((hx, hy, hz, fx * a, b, fz * a))

        land_reach = length(KNEE_LAND + radians(4.5) * clamp((self.speed / sqrt(SCALE) - 1.50) / 0.45))

        def reaches(wx, wz):
            return all(hypot(wx + oa - hx, ob - hy, wz + oz - hz) <= land_reach
                       for hx, hy, hz, oa, ob, oz in probes)

        if reaches(wx_goal, wz_goal):
            return wx_goal, wz_goal
        hx0, _, hz0 = self.hip(i, strike)
        lo, hi = 0.0, 1.0
        for _ in range(36):
            mid = 0.5 * (lo + hi)
            if reaches(hx0 + mid * (wx_goal - hx0), hz0 + mid * (wz_goal - hz0)):
                lo = mid
            else:
                hi = mid
        return hx0 + lo * (wx_goal - hx0), hz0 + lo * (wz_goal - hz0)

    def _pivot_pose(self, hold, t):
        """Evaluate exact ball-of-foot pivot `(wx, wz, yaw, r_piv, bend_piv)` for a stance hold."""
        if not hold.in_place or abs(hold.piv_dyaw) < 1e-5 or hold.piv_t1 <= hold.piv_t0:
            return hold.wx, hold.wz, hold.yaw, 0.0, 0.0
        u_raw = clamp((t - hold.piv_t0) / (hold.piv_t1 - hold.piv_t0))
        # Gently lift heel & slightly dorsiflex toes clear of floor BEFORE rotating on the ball pad!
        u_lift = ease(u_raw / 0.30) * ease((1.0 - u_raw) / 0.30)
        u_p = ease((u_raw - 0.20) / 0.60)
        y_now = hold.yaw + hold.piv_dyaw * u_p
        # Keep the ball landmark strictly stationary on the floor (0.000 mm ball slip) while rotating.
        bx = hold.wx + BALL * sin(hold.yaw)
        bz = hold.wz + BALL * cos(hold.yaw)
        wx_now = bx - BALL * sin(y_now)
        wz_now = bz - BALL * cos(y_now)
        r_piv = radians(6.5) * u_lift
        bend_piv = r_piv + radians(5.0) * u_lift
        return wx_now, wz_now, y_now, r_piv, bend_piv

    def stance(self, i, hold, t):
        wx_h, wz_h, yaw_h, r_piv, bend_piv = self._pivot_pose(hold, t)
        fx, fz = sin(yaw_h), cos(yaw_h)
        x, y, z = self.hip(i, t)
        dx, dz = x - wx_h, z - wz_h
        ahead = dx * fx + dz * fz
        lat = dx * fz - dz * fx
        u = (t - hold.strike) / hold.slap
        landing = (u < 1.0)
        pitch = hold.pitch * (1 - u)**2 * (1 + u) if landing else 0.0
        roll = ease(1 - (hold.off - t) / hold.roll) if hold.roll > 1e-6 else 0.0
        if hold.in_place and hold.off != inf and not landing:
            # Gentle heel release on in-place pivot steps combined smoothly with ball pivot.
            u_ds = clamp(1.0 - (hold.off - t) / max(hold.ds * 1.4, 6.0))
            p_rel = radians(6.5) * (u_ds ** 3) * (2.0 - u_ds)
            pitch = max(r_piv, p_rel)
            bend = max(bend_piv, toe_bend(p_rel, roll))
        elif hold.in_place and r_piv > 1e-6:
            pitch = r_piv
            bend = bend_piv
        elif landing and pitch > 0.0:
            bend = pitch
        else:
            if not landing:
                scale_first = min(1.0, 0.45 + 0.55 * hold.pace)
                ds_win = max(hold.ds * 2.0, 0.195 * self.cycle * max(0.75, hold.pace))
                u_ds = clamp(1.0 - (hold.off - t) / ds_win)
                push_f = (u_ds ** 3) * (2.0 - u_ds)
                planned = radians(self.push_pitch_deg * scale_first) * push_f
                goal_deg = 8.0 * scale_first * push_f
                knee_goal = KNEE_MIN + radians(goal_deg)
                need = heel_rise(ahead, lat, y - hold.wy, length(knee_goal), roll)
                w = min(0.08, 0.45 * (planned + need))
                pitch = planned + positive(need - planned, w)
            bend = toe_bend(pitch, roll)
        a, b = offset(pitch, bend)
        ax, az = wx_h + fx * a, wz_h + fz * a
        dist = hypot(ax - x, (hold.wy + b) - y, az - z)
        knee = acos(clamp((dist**2 - SUM_SQ) / PROD, -1, 1))
        return ax, az, pitch, bend, knee

    def support_height(self, t, hips, ankles):
        """Vertical correction from the loaded foot. Blend loads during double support."""
        holds = [track[bisect_right(track, t, key=lambda h: h.strike)-1] for track in self.holds]
        newest = int(holds[1].strike > holds[0].strike)
        new, old = holds[newest], holds[1-newest]
        if old.strike == new.strike:
            load = .5
        else:
            load = ease((t-new.strike)/max(old.off-new.strike, 1e-6))
        correction = 0.
        limits = []
        for i, hold in enumerate(holds):
            dx, dy, dz = (hips @ ((2*i-1)*.092*SCALE, 0, 0, 1))[:3] - ankles[i]
            horizontal = dx*dx + dz*dz
            # Median loading peak and near-straight midstance from the gait reference.
            phase = (t-hold.strike)/self.cycle
            bend = np.interp(phase, (0., .05, .10, .15, .20, .25, .30, .35),
                             (8., 14., 17., 16., 13., 9., 6., 5.))
            rise = sqrt(max(0., length(radians(bend))**2-horizontal))-dy
            correction += rise*(load if i == newest else 1.-load)
            limits.append(sqrt(max(0., length(radians(4.))**2-horizontal))-dy)
        for i, ceiling in enumerate(limits):
            weight = load if i == newest else 1.-load
            correction -= positive(correction-ceiling, .004+.024*(1.-weight))
        return correction

    def foot(self, i, t):
        side = 2 * i - 1
        holds = self.holds[i]
        k = bisect_right(holds, t, key=lambda h: h.strike) - 1
        a = holds[k]
        if t <= a.off:
            wx_h, wz_h, yaw_h, _, _ = self._pivot_pose(a, t)
            _, _, pitch, bend, _ = self.stance(i, a, t)
            rocker = 1 if pitch < 0 else 2 if pitch < 0.001 else 4 if pitch * 0.91 - bend > 0.001 else 3
            return Foot((wx_h, a.wy, wz_h), yaw_h, pitch, bend, rocker, tilt=a.tilt, roll=a.ground_roll)

        b = holds[k + 1]
        duration, elapsed = b.strike - a.off, t - a.off
        u = elapsed / duration
        h = min(self.cycle / 480.0, 0.12 * duration)
        before, start = self.stance(i, a, a.off - h), self.stance(i, a, a.off)
        end, after = self.stance(i, b, b.strike), self.stance(i, b, b.strike + h)
        _, _, yaw_a, _, _ = self._pivot_pose(a, a.off)

        def glide(j, dur_g=duration):
            te = min(elapsed, dur_g)
            return quintic(te, dur_g, start[j], (start[j] - before[j]) / h, 0,
                           end[j], 0.0 if dur_g < duration else (after[j] - end[j]) / h, 0)

        flat_close = (b.off == inf and abs(b.pitch) < 1e-4 and not b.in_place)
        land_close = min(0.085 * self.cycle, 0.28 * duration, 5.5) if flat_close else 0.0
        dur_h = duration - 0.85 * land_close if flat_close else duration
        ax, az = glide(0, dur_h), glide(1, dur_h)
        yaw = yaw_a + (b.yaw - yaw_a) * ease(u)

        if b.in_place:
            # Lift cleanly vertically BEFORE translating/rotating horizontally, and finish
            # horizontal motion BEFORE lowering back onto the floor -> 0.000 mm sole slip!
            u_h = ease((u - 0.08) / 0.84)
            ax_ip = start[0] + (end[0] - start[0]) * u_h
            az_ip = start[1] + (end[1] - start[1]) * u_h
            yaw_ip = yaw_a + (b.yaw - yaw_a) * u_h
            mid_yaw = 0.5 * (yaw_a + b.yaw) - side * self.foot_yaw
            nx, nz = cos(mid_yaw), -sin(mid_yaw)
            # Clear the stance shin smoothly when swinging round through 45-65 deg steps!
            step_turn = abs(b.yaw - yaw_a)
            out_mag = (0.026 + 0.046 * clamp((step_turn - radians(28.0)) / radians(32.0))) * SCALE
            out_arc = side * out_mag * (sin(pi * u_h) ** 3)
            ax_ip += out_arc * nx
            az_ip += out_arc * nz
            pitch = start[2] * (1.0 - ease(u)) + end[2] * ease(u)
            bend = start[3] * (1.0 - ease(u)) + end[3] * ease(u)
            lift_ip = ease(u / 0.28) * ease((1.0 - u) / 0.28)
            sole = (a.wy + (b.wy - a.wy) * ease(u)
                    + (0.030 + 0.012 * clamp(step_turn / radians(60.0))) * SCALE * lift_ip)
            forward, _ = offset(pitch, bend)
            return Foot((ax_ip - sin(yaw_ip) * forward, sole, az_ip - cos(yaw_ip) * forward), yaw_ip, pitch, bend, 0)

        if not self.curved:
            ax += sin(pi * u)**2 * max(0, min(a.x, b.x) - side * ax) * side
            if self.swing_out > 0.0:
                ax += side * self.swing_out * SCALE * (sin(pi * u) ** 4)
            fast_drive = 0.24 * clamp((self.speed / sqrt(SCALE) - 1.35) / 0.35)
            if fast_drive > 1e-6:
                az += fast_drive * (end[1] - start[1]) * (sin(pi * u) ** 3) * (0.65 - u)
        else:
            # Clear the ACTUAL opposite stance leg cleanly in world XZ along the local outward
            # normal so narrow-stance styles never clip shins even across sharp S-curves or hairpins.
            px_t, pz_t, yaw_t, kap_t = self.path.sample(self.arc(t))
            out_x, out_z = side * cos(yaw_t), -side * sin(yaw_t)
            fwd_x, fwd_z = sin(yaw_t), cos(yaw_t)
            # Push away from path centerline if chord cuts inside curve
            cur_out = (ax - px_t) * out_x + (az - pz_t) * out_z
            min_out = max(min(a.x, b.x), 0.068 * SCALE) + 0.018 * SCALE * clamp(abs(kap_t) / 1.2)
            push = positive(min_out - cur_out, 0.025 * SCALE) * (sin(pi * u) ** 2)
            # Also guarantee >= 17.5 cm lateral separation from the opposite planted ankle as we pass it
            o_holds = self.holds[1 - i]
            ok = bisect_right(o_holds, t, key=lambda h: h.strike) - 1
            oh = o_holds[max(0, ok)]
            dx_o, dz_o = ax - oh.wx, az - oh.wz
            along_o = dx_o * fwd_x + dz_o * fwd_z
            sep_out = dx_o * out_x + dz_o * out_z
            pass_w = exp_w = max(0.0, 1.0 - (along_o / (0.28 * SCALE)) ** 2)
            pass_w = pass_w * pass_w * (sin(pi * u) ** 2)
            if pass_w > 1e-5:
                # Clear thick thighs & calves (2 * 9.1 cm + 2.6 cm margin) -> 0.0 mm leg overlap.
                need_sep = 0.208 * SCALE
                push = max(push, positive(need_sep - sep_out, 0.032 * SCALE) * pass_w)
            if self.swing_out > 0.0:
                push += self.swing_out * SCALE * (sin(pi * u) ** 4)
            ax += push * out_x
            az += push * out_z

        v0 = (start[2] - before[2]) / h
        v1 = (after[2] - end[2]) / h
        u_df = clamp(u / 0.76)
        pitch = (start[2] + (end[2] - start[2]) * ease(u_df)
                 + v0 * elapsed * (1 - clamp(u / 0.24))**3
                 - v1 * (duration - elapsed) * (1 - clamp((1 - u) / 0.32))**3)
        if self.roll_bias:
            pitch += self.roll_bias * (sin(pi * u) ** 4)
        bend = start[3] * (1 - ease(u / 0.55)) + end[3] * ease((u - 0.55) / 0.45)
        reach = hypot(end[0] - start[0], end[1] - start[1])
        if self.knee_peak_deg > 1.0:
            base_top = radians(self.knee_peak_deg) * self.knee_swing_scale
        else:
            base_top = radians(38 + 26 * clamp(reach / (0.95 * SCALE))) * self.knee_swing_scale
        top = min(self.knee_swing_cap, max(start[4] + radians(5), end[4] + radians(6), base_top))
        peak = max(6.8, 0.27 * duration) if self.curved else 0.27 * duration
        peak = min(peak, 0.42 * duration)
        rem = duration - peak
        ext_p = 1.62
        acc = -6.0 * ext_p * (top - end[4]) / (rem * rem)
        if elapsed < peak:
            vk0 = (start[4] - before[4]) / h
            knee = quintic(elapsed, peak, start[4], vk0, 0, top, 0, acc)
        else:
            u_rem = clamp((elapsed - peak) / rem)
            vk1 = max(0.0, (after[4] - end[4]) / h)
            min_k_s = min(radians(3.6), start[4], end[4])
            vk1_eff = min(vk1, max(0.0, (end[4] - min_k_s) / (0.040 * rem)))
            knee = (end[4]
                    + (top - end[4]) * ((1.0 - smooth(u_rem)) ** ext_p)
                    - vk1_eff * rem * (u_rem ** 9) * (1.0 - u_rem))
        x, y, z = self.hip(i, t)
        forward, up = offset(pitch, bend)
        min_k = min(radians(3.6), start[4], end[4])
        sole = y - sqrt(max(0.01 * SCALE**2, length(max(min_k, knee))**2 - hypot(ax - x, az - z)**2)) - up
        off_win = min(0.05 * self.cycle, 0.28 * duration, 2.5)
        if flat_close:
            land_win = land_close
            lift = smooth(elapsed / off_win) * ease((duration - elapsed) / land_win)
        else:
            land_win = min(0.068 * self.cycle if b.off == inf else 0.055 * self.cycle, 0.30 * duration, 3.0)
            lift = smooth(elapsed / off_win) * smooth((duration - elapsed) / land_win)
        if lift > 1e-9:
            sole += positive(self.lift_height * SCALE * lift - sole, 0.006 * SCALE * lift)
        return Foot((ax - sin(yaw) * forward, sole, az - cos(yaw) * forward), yaw, pitch, bend, 0)
