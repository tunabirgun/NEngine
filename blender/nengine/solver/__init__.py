# SPDX-License-Identifier: MIT
"""Frame-addressable natural walking solver driven by measured human gait curves."""
import json
from math import atan2, cos, exp, radians, sin, tau
from pathlib import Path

import numpy as np

from .gait import offset, ANKLE, Gait, REST, SCALE, SHIN, THIGH, clamp, ease, positive
from .grips import crate_grip
from .hands import HAND_POSES, hand_joints, walk_hand_angles
from .rig import (
    DEFAULT_ENVELOPE, Pose, Z, align, clear_arm_point, leg, limb, matrix, rotation, rx, ry, rz,
    two_bone,
)

_HERE = Path(__file__).resolve().parent
MANNERS = json.loads((_HERE / 'manners.json').read_text())
STYLES = json.loads((_HERE / 'styles.json').read_text())
TERRAIN_DATA = json.loads((_HERE / 'terrain_curves.json').read_text())
G = 9.81
_TRUNK_GAIN = 0.897   # net sagittal tilt of (cervical - hips) per radian of spine pitch
_TRUNK_REST = 0.0078  # rest cervical forward offset (0.004 / 0.51 rad)

_DRIFT_CACHE: dict[int, tuple[float, float, float]] = {}


def drift(t, seed, period):
    """Slow wandering between -1 and 1 that never repeats within a shot."""
    phases = _DRIFT_CACHE.get(seed)
    if phases is None:
        phases = tuple(float(x) for x in np.random.default_rng(seed).uniform(0, tau, 3))
        _DRIFT_CACHE[seed] = phases
    a, b, c = phases
    w = tau * t / period
    return 0.5 * sin(w + a) + 0.3 * sin(1.618 * w + b) + 0.2 * sin(2.414 * w + c)


def halfway(r):
    """Rotation by half the angle of r."""
    angle = float(np.arccos(clamp((float(np.trace(r)) - 1.0) / 2.0, -1.0, 1.0)))
    if angle < 1e-9:
        return np.eye(3)
    k = (r - r.T) / (2.0 * sin(angle))
    return np.eye(3) + sin(angle / 2.0) * k + (1.0 - cos(angle / 2.0)) * (k @ k)


def _shift_half(c):
    """Shift a 4-harmonic Fourier vector [c0, a1, b1, a2, b2, ...] by half a cycle (phase + 0.5)."""
    out = np.asarray(c, dtype=float).copy()
    for k in (1, 3):
        out[2 * k - 1] = -out[2 * k - 1]
        out[2 * k] = -out[2 * k]
    return out


def _symmetrize_arms(curves, mix=0.5):
    """Softly blend R/L arm harmonics toward bilateral symmetry (mix=0 raw, mix=1 exact symmetric)."""
    if mix <= 0.0:
        return curves
    out = {k: np.asarray(v, dtype=float).copy() for k, v in curves.items()}
    for base in ('arm_flex', 'elbow', 'arm_out', 'forearm_in'):
        r = out[base + 'R']
        l = out[base + 'L']
        r_sym = 0.5 * (r + _shift_half(l))
        l_sym = _shift_half(r_sym)
        out[base + 'R'] = (1.0 - mix) * r + mix * r_sym
        out[base + 'L'] = (1.0 - mix) * l + mix * l_sym
    return out


def _blend_table(entries, weights):
    total = sum(weights.values())
    keys = next(iter(entries.values()))['curves']
    curves = {
        k: np.array([
            sum(w * entries[n]['curves'][k][j] for n, w in weights.items()) / total
            for j in range(9)
        ])
        for k in keys
    }
    speed = sum(w * entries[n]['speed'] for n, w in weights.items()) / total
    return curves, speed


def blend_curves(weights=None):
    """Mix recorded ACCAD regular walkers (manners.json, CC BY 3.0).

    ACCAD Female1_B03 carries unusually wide frontal elbows (+15.4/+12.4 deg) and outward
    forearm flare (-4.7/-6.1 deg); align Regular's frontal arm baseline to the natural
    5-10 deg relaxed hang measured in 100STYLE Neutral (5.7-6.8 deg) while preserving all
    recorded sagittal stride kinematics and their harmonics. The four
    frontal arm channels, including their harmonics, use Neutral.
    """
    if weights is None:
        curves, speed = _blend_table(MANNERS['people'], {'A': 1})
        curves = _symmetrize_arms(curves, 0.20)
        calm = STYLES['styles']['Calm']['curves']
        for s in 'RL':
            curves['arm_out' + s] = np.asarray(calm['arm_out' + s], dtype=float).copy()
            curves['arm_out' + s][0] += 0.8
            curves['forearm_in' + s] = np.asarray(calm['forearm_in' + s], dtype=float).copy()
            curves['forearm_in' + s][0] += 3.0
        return curves, speed
    return _blend_table(MANNERS['people'], weights)


def blend_carrying(weights=None):
    """Mix recorded ACCAD box-carrying walkers (manners.json, CC BY 3.0)."""
    return _blend_table(MANNERS['carrying'], weights or {'A': 1})


def style_curves(name):
    """Return (curves, speed, meta) for one of the seven named styles."""
    if name == 'Regular':
        curves, speed = blend_curves()
        return curves, speed, MANNERS['people']['A']
    if name == 'Carrying':
        curves, speed = blend_carrying()
        return curves, speed, MANNERS['carrying']['A']
    entry = STYLES['styles'][name]
    curves = {k: np.asarray(v, dtype=float) for k, v in entry['curves'].items()}
    return curves, float(entry['speed']), entry


def _soft_clamp(x, lo, hi, margin=6.0):
    """C1 smooth clamp so joint angles never hit a hard velocity corner."""
    if x < lo + margin:
        d = (lo + margin) - x
        x = (lo + margin) - margin * (1.0 - exp(-d / margin))
    if x > hi - margin:
        d = x - (hi - margin)
        x = (hi - margin) + margin * (1.0 - exp(-d / margin))
    return x


def _walking_arms(curves, seed):
    """Couple elbow bend and inward hand travel to the sagittal swing."""
    curves = _symmetrize_arms(curves, .75)
    rng = np.random.default_rng([int(seed) % (2**32), 57])
    bend = np.clip(rng.normal(30., 2.5), 25., 35.)
    outward = rng.uniform(1., 3.)
    for side in 'RL':
        flex = curves['arm_flex'+side]
        flex[0] = -5.
        flex[1:] *= .72
        flex[3:] *= .5
        for key, mean, gain in (('elbow', bend, .65), ('arm_out', outward, -.1),
                                ('forearm_in', 2., .55)):
            values = curves[key+side] = flex*gain
            values[0] = mean
    return curves


class Walk(Gait):
    """Natural human walk: exact solver feet with measured human body, arm and hand motion."""

    standing, walking = 0.092 * SCALE, 0.044 * SCALE
    swing_out = 0.030              # outward mid-swing ankle arc for narrow natural stance
    height_bias = 0.0              # subtle pelvis height trim (metres) for banked recordings

    def __init__(self, distance=5.0, pace=1.12, people=None, seed=1, settle=0.85, curves=None,
                 measured_speed=None, body_env=None, trunk_mean=None, path=None, turn=0.0):
        self._ordinary = curves is None and people is None and type(self) is Walk
        if curves is None:
            self.curve, measured = blend_curves(people)
            meta = MANNERS['people']['A']
            if self.target_stride == 0.0:
                self.target_stride = float(meta['stride_length'])
                self.stance_bias = float(meta['stance_bias'])
                self.knee_peak_deg = float(meta['knee_peak'])
        else:
            self.curve = {k: np.asarray(v, dtype=float) for k, v in curves.items()}
            measured = measured_speed or 1.12
        self.measured_speed = max(0.20, float(measured))
        if self.target_stride > 0.15 and measured > 0.15:
            speed_stride_k = clamp((max(0.18, pace) / measured) ** 0.45, 0.48, 1.55)
            self.target_stride = clamp(self.target_stride * speed_stride_k, 0.28 * SCALE, 1.50 * SCALE)
        self.body_env = body_env if body_env is not None else DEFAULT_ENVELOPE
        eff_stride = self.target_stride * self.stride_scale
        if 0.15 < eff_stride < 1.05 * SCALE:
            short_k = clamp((1.05 * SCALE - eff_stride) / (0.38 * SCALE))
            min_walk = (self.body_env.shin_r * 0.82) * SCALE * short_k
            if self.walking < min_walk:
                self.walking = min_walk
        self.seed = int(seed)
        self.vigour = 1.0
        self.arm_amp = 1.0
        self.arm_flex_delta = 0.0
        self.arm_out_delta = 0.0
        self.arm_in_delta = 0.0
        self.elbow_delta = 0.0
        self.trunk_mean = (
            radians(float(self.curve['trunk_pitch'][0])) if trunk_mean is None else float(trunk_mean)
        )
        if self._ordinary:
            self.curve = _walking_arms(self.curve, seed)
            if trunk_mean is None:
                self.trunk_mean = radians(1.5)
        self.trunk_scale = 1.0
        self.sway_scale = getattr(self, 'sway_scale', 0.90)
        self.surge_scale = getattr(self, 'surge_scale', 0.65)
        self.chest_scale = getattr(self, 'chest_scale', 1.0)
        self.pelvis_yaw_scale = getattr(self, 'pelvis_yaw_scale', 1.0)
        self.pelvis_roll_scale = getattr(self, 'pelvis_roll_scale', 1.0)
        self.head_pitch_bias = 0.0
        self.head_yaw_bias = 0.0
        self.head_drift_scale = 1.0
        self.breath_amp = 0.35
        self.breath_rate = 0.27
        self.hand_pose = HAND_POSES['relaxed']
        self.wrist_curl = 0.0
        self.finger_curl = 50.0
        self.ref_finger_curl = 50.0
        self.arm_distance = 0.020
        self.ref_arm_distance = 0.020
        self.lead_bias = (0.0, 0.0)
        self.carry_blend = 0.0
        self.carry_box = False
        self.standing_stoop = getattr(self, 'standing_stoop', 0.45)
        self.standing_crouch = getattr(self, 'standing_crouch', 0.0)
        self._phase_track = None
        super().__init__(distance, pace, path=path, turn=turn)
        self.vigour = clamp((self.speed / max(0.20, measured)) ** 0.45, 0.70, 1.30)
        tail_ref = int(round(self.turn_stop)) if self._turn_tracks is not None else int(round(self.stop))
        self.end = tail_ref + round(settle * self.fps)
        self.release = self.strikes[-2] if len(self.strikes) >= 2 else self.start
        self.breaks |= {self.release}
        self._stride_arm = None
        if self.step_variation > 0.0 and self.variation_seed > 0 and not self.in_place_only:
            rng = np.random.default_rng(int(self.variation_seed) * 131 + 7)
            n_cyc = max(4, len(self.strikes) // 2 + 4)
            self._stride_arm = 1.0 + rng.uniform(-1.5 * self.step_variation, 1.5 * self.step_variation, n_cyc)

    def _on_strikes_ready(self):
        # Build the C2 strike-locked phase track BEFORE curved footholds are reach-checked so
        # `_foothold_world` sees the exact final hip height and surge at every landing.
        if self.curved and not self.in_place_only and len(self.strikes) >= 2:
            from .path import _smooth_array
            rate = 120.0
            dur_s = max(0.5, (self.stop + round(1.5 * self.fps)) / self.fps)
            n_pt = int(np.ceil(dur_s * rate)) + 4
            ts_f = np.arange(n_pt) * (self.fps / rate)
            s0, s1 = self.strikes[0], self.strikes[1]
            sl0 = max(6.0, s1 - s0)
            sn1, sn2 = self.strikes[-2], self.strikes[-1]
            sl1 = max(6.0, sn2 - sn1)
            knots_t = np.array([s0 - 4.0 * sl0] + list(self.strikes) + [sn2 + 4.0 * sl1], dtype=float)
            knots_p = np.array([-2.0] + [0.5 * k for k in range(len(self.strikes))]
                               + [0.5 * (len(self.strikes) - 1) + 2.0], dtype=float)
            raw_p = np.interp(ts_f, knots_t, knots_p)
            self._phase_track = (_smooth_array(raw_p, max(2, int(round(0.08 * rate)))), rate)

    def read(self, name, phase, order=4, mean=False):
        c = self.curve[name]
        v = c[0] if mean else 0.0
        for k in range(1, order + 1):
            a = tau * k * phase
            v += c[2 * k - 1] * cos(a) + c[2 * k] * sin(a)
        return v

    def phase(self, t):
        if self._phase_track is not None:
            from .path import _bspline_eval
            vals, rate = self._phase_track
            return _bspline_eval(vals, rate, clamp(t / self.fps, 0.0, (len(vals) - 1) / rate))
        return (t - self.strikes[0]) / self.cycle

    def ramps(self, t):
        if self.in_place_only:
            return 0.0
        ramp = 0.65 * self.cycle
        return ease((t - self.start) / ramp) * ease((self.stop - t) / ramp)

    def ramps_in(self, u):
        if self.in_place_only:
            return 0.0
        return ease((u - self.start) / (0.98 * self.cycle))

    def _stand_tall_weight(self, t):
        """Smooth C2 weight = 1 during quiet standing (start/stop & in-place turns), 0 during active steps."""
        if self.in_place_only:
            return 1.0
        # Lower gently from tall standing over the opening weight shift, and rise back to tall
        # quiet standing over 0.38 s AFTER the last foot lands (exactly how real humans settle).
        w_start = 1.0 - ease((t - max(0.0, self.start - 0.05 * self.fps)) / (0.32 * self.fps))
        w_end = ease((t - (self.stop - 0.04 * self.fps)) / (0.38 * self.fps))
        if self._turn_tracks is not None and t >= self.turn_start:
            w_end = max(w_end, ease((t - self.turn_start) / (0.28 * self.fps)))
        return clamp(max(w_start, w_end))

    def pelvis(self, t):
        base_h, phase, env, *_ = super().pelvis(t)
        # Real humans stand tall on nearly straight knees (~7-10 deg, ACCAD 4.4-12.7 deg),
        # never stealing standing pelvis height from mid-walk leg splay.
        h_tall = ANKLE + THIGH + SHIN - 0.0020 * SCALE
        h_stand_quiet = clamp(h_tall - self.standing_crouch * SCALE, 0.76 * SCALE, h_tall)
        if self.in_place_only:
            # Unlock knees gently by ~3.5 mm (~11 deg loaded knee, ACCAD loaded ~17 deg) ONLY while
            # stepping through the turn, then straighten cleanly back to ~7.5 deg standing at rest.
            tr = self._turn_tracks
            turn_dip = 0.0
            if tr is not None:
                ramp_t = max(8.0, 0.35 * tr['step_dur'])
                w_act = ease((t - self.turn_start) / ramp_t) * ease((self.turn_stop - t) / ramp_t)
                turn_dip = 0.0038 * SCALE * w_act
            return (h_stand_quiet - turn_dip, 0.0, 0.0, 0.0, 0.0, self.turn_sway(t))
        h_rec = clamp(self.read('height_rel', phase, mean=True) + self.height_bias, 0.74 * SCALE, REST)
        # Catch weight softly at the first/last step (`h_step`), then straighten smoothly into `h_stand_quiet`.
        h_mean = clamp(float(self.curve['height_rel'][0]) + self.height_bias, 0.74 * SCALE, REST)
        h_step = clamp(min(REST - 0.004 * SCALE, h_stand_quiet - 0.004 * SCALE), 0.76 * SCALE, REST)
        if self.standing_crouch > 0.01:
            h_step = min(h_step, h_stand_quiet)
        w_tall = self._stand_tall_weight(t)
        h_stand = h_step * (1.0 - w_tall) + h_stand_quiet * w_tall
        if self.curved:
            # When slowing in a bend, step length shrinks, so inverted-pendulum hip height
            # rises naturally rather than keeping fast straight-stride crouch (e.g. Hurried on a circle).
            _, _, _, _, _, v_loc = self.path_state(t)
            vr = clamp(v_loc / max(0.20, self.speed), 0.35, 1.0)
            s0 = 0.5 * (self.target_stride * self.stride_scale if self.target_stride > 0.15 else 0.60 * SCALE)
            s_cur = s0 * (vr ** 0.65)
            L_leg = THIGH + SHIN
            dh_pend = (np.sqrt(max(0.1, L_leg * L_leg - (0.5 * s_cur) ** 2))
                       - np.sqrt(max(0.1, L_leg * L_leg - (0.5 * s0) ** 2)))
            h_raw = h_rec + 0.75 * max(0.0, float(dh_pend))
            h_ceil = REST - 0.014 * SCALE
            h_cur = h_ceil - positive(h_ceil - h_raw, 0.014 * SCALE)
            h_b = base_h + 0.004 * SCALE
            h_walk = h_cur - positive(h_cur - h_b, 0.014 * SCALE)
        else:
            h_walk = min(h_rec, base_h + 0.012 * SCALE)
        height = h_stand * (1.0 - env) + h_walk * env
        yaw = radians(self.read('pelvis_yaw', phase)) * env * self.pelvis_yaw_scale
        roll = -radians(self.read('pelvis_roll', phase)) * env * self.pelvis_roll_scale
        sway = -self.read('sway', phase) * env * self.sway_scale + self.turn_sway(t)
        return (height, phase, env, yaw, roll, sway)

    def surge(self, t):
        """Body speeds up and slows down twice per stride around even path travel."""
        if self.in_place_only or t >= self.turn_start:
            return 0.0
        sp_k = clamp(self.speed / self.measured_speed, 0.15, 1.25)
        return self.surge_scale * sp_k * self.read('surge', self.phase(t)) * self.ramps(t)

    def hip(self, i, t):
        if not self.curved and self._turn_tracks is None:
            x, y, z = super().hip(i, t)
            return x, y, z + self.surge(t)
        height, _, _, turn, roll, sway = self.pelvis(t)
        px, pz, pyaw, omega, _, v_loc = self.path_state(t)
        bank = self._curve_bank(v_loc, omega)
        roll_eff = roll - 0.30 * bank
        x = (2 * i - 1) * 0.092 * SCALE
        lx = sway + x * cos(roll_eff) * cos(turn)
        ly = height + x * sin(roll_eff)
        lz = self.surge(t) - x * cos(roll_eff) * sin(turn)
        cs, sn = cos(pyaw), sin(pyaw)
        return px + lx * cs + lz * sn, ly, pz - lx * sn + lz * cs

    def _curve_bank(self, v_loc: float, omega: float) -> float:
        """Inward body bank angle (radians, + = lean LEFT into +yaw left turn) from ACCAD/100STYLE."""
        law = TERRAIN_DATA['curve_law']
        ac_g = (v_loc * omega) / G
        raw = law['bank_gain'] * atan2(ac_g, 1.0)
        lim = radians(law['max_bank_deg'])
        return clamp(raw, -lim, lim)

    def _turn_lead(self, t: float) -> tuple[float, float]:
        """Head and chest yaw anticipation (radians) looking ahead along a curve or in-place turn."""
        if not self.curved and self._turn_tracks is None:
            return 0.0, 0.0
        law = TERRAIN_DATA['curve_law']
        _, _, yaw_now, omega_now, _, _ = self.path_state(t)
        _, _, yaw_ahead, _, _, _ = self.path_state(min(self.end, t + 0.45 * self.fps))
        dyaw = yaw_ahead - yaw_now
        # Combine lookahead heading delta with instantaneous angular rate for crisp in-place turns.
        lead_sig = dyaw + 0.14 * omega_now
        chest_lead = clamp(law['chest_lead_gain'] * lead_sig, radians(-16.0), radians(16.0))
        head_lead = clamp(law['head_lead_gain'] * lead_sig, radians(-32.0), radians(32.0))
        return chest_lead, head_lead

    def push(self, t):
        """Forward acceleration in m/s^2, smoothed over 0.3 s and felt 0.1 s early."""
        if self.in_place_only or t >= self.turn_start:
            return 0.0
        h, u = 0.15 * self.fps, t + 0.10 * self.fps
        return (self.arc(u + h) - 2 * self.arc(u) + self.arc(u - h)) / 0.15**2

    def free(self, t, f, hz, damping):
        """Follow f(t); after release swing on as a damped pendulum toward rest."""
        a = self.release
        if t <= a:
            return f(t)
        h = 0.25
        x, v = f(a), (f(a) - f(a - h)) / h * self.fps
        s, w = (t - a) / self.fps, tau * hz
        return exp(-damping * s) * (x * cos(w * s) + (v + damping * x) / w * sin(w * s))

    def _carry_frame(self, j, phase, env, body_yaw=0.0):
        """Keep the recorded wrist path while supporting the crate from below."""
        torso = j['thoracic']
        hips = j['hips']
        t_yaw = atan2(torso[0, 2], torso[2, 2])
        h_yaw = atan2(hips[0, 2], hips[2, 2])
        # Compute small local yaw relative to `body_yaw` so 360 deg turns never wrap across +/-pi.
        dt = atan2(sin(t_yaw - body_yaw), cos(t_yaw - body_yaw))
        dh = atan2(sin(h_yaw - body_yaw), cos(h_yaw - body_yaw))
        yaw = body_yaw + 0.15 * dt + 0.10 * dh
        box_rot = ry(yaw) @ rx(radians(-4.0))
        origin = 0.65 * hips[:3, 3] + 0.35 * torso[:3, 3]
        bob = -0.006 * SCALE * env * cos(2 * tau * phase)
        lat = -0.044 * SCALE * env * cos(tau * phase) - 0.008 * SCALE * env
        local_off = np.array((lat, 0.042 * SCALE + bob, 0.278 * SCALE))
        box_pos = origin + ry(yaw) @ local_off
        recorded_yz = np.array((-.095, .114))*SCALE
        box_pos += box_rot[:, 1:] @ (recorded_yz - crate_grip('R')[0][1:3, 3])
        return matrix(box_pos, box_rot), box_pos, box_rot

    def _carry_arm(self, j, side, sign, phase, env, box_pos, box_rot, breath, body_yaw=0.0):
        """Cradle the front-lower edges of the belly-close crate with protracted shoulders
        and natural upper-arm (+20 deg), elbow (~48 deg), and frontal elbow swivel angles."""
        torso = j['thoracic']
        benv = self.body_env
        base = (torso @ matrix((sign * 0.184 * SCALE, 0.25 * SCALE + 0.002 * breath, 0.020 * SCALE)))[:3, 3]
        grip, angles = crate_grip(side)
        wrist_goal = box_pos + box_rot @ grip[:3, 3]
        hand_rot = box_rot @ grip[:3, :3]
        out_deg = (float(self.curve['arm_out' + side][0])
                   + self.read('arm_out' + side, phase) * env)
        dist_delta = float(self.arm_distance - self.ref_arm_distance)
        lat_p = clamp(0.14 + 0.025 * out_deg + 4.5 * dist_delta, 0.06, 1.05)
        pole = torso[:3, :3] @ np.array((sign * lat_p, -0.78, -0.54))
        pole /= float(np.linalg.norm(pole))
        elbow, wrist = two_bone(base, wrist_goal, 0.321 * SCALE, 0.347 * SCALE, pole, 0.0)
        elbow_c = clear_arm_point(elbow, j, side, sign, pad=benv.elbow_r, env=benv)
        if float(np.linalg.norm(elbow_c - elbow)) > 1e-5:
            p_out = pole + (elbow_c - elbow) * 4.0
            elbow, wrist = two_bone(base, wrist_goal, 0.321 * SCALE, 0.347 * SCALE, p_out, 0.0)
        ref_x = ry(body_yaw)[:, 0]
        limb(j, side, ('upper', 'forearm', 'shoulder', 'elbow'), base, elbow, wrist, ref_x=ref_x)
        j['wrist' + side] = matrix(wrist, hand_rot)
        j['hand' + side] = matrix(wrist, hand_rot)
        target = wrist + hand_rot @ np.array((0.0, -0.018 * SCALE, 0.052 * SCALE))
        return target, angles

    def arm(self, j, side, sign, t, amp, breath, body_yaw=0.0, v_loc=None):
        phase, k = self.phase(t), self.ramps_in(t)
        idx = 0 if side == 'R' else 1
        benv = self.body_env

        amp_var = amp
        amp_elb = amp
        if self.curved and v_loc is not None:
            v_rat = clamp(v_loc / max(0.18, self.speed), 0.45, 1.0)
            amp_var *= v_rat ** 0.55
            # Keep hurried/energetic elbow pump near recorded bend range even in tight bends
            # (100STYLE Rushed p90 elbow: 94.2 deg straight -> 90.9 deg in tight bends).
            amp_elb *= clamp(v_rat, 0.72, 1.0) ** 0.18
        if self._stride_arm is not None:
            p_idx = clamp(phase, 0.0, len(self._stride_arm) - 1.001)
            i0 = int(p_idx)
            j_arm = (1.0 - (p_idx - i0)) * self._stride_arm[i0] + (p_idx - i0) * self._stride_arm[i0 + 1]
            amp_var *= j_arm
            amp_elb *= j_arm

        def swing(name, u, order=4, a_scale=None):
            sc_a = amp_var if a_scale is None else a_scale
            return sc_a * self.read(name + side, self.phase(u), order=order) * self.ramps_in(u)

        tone = k * (1.0 - ease((t - self.release) / (0.85 * self.fps)))
        w_load = self.carry_blend if not self.carry_box else 0.0
        amp_scale = self.arm_amp * (1.0 - 0.45 * w_load)
        fast_cap = 1.0 - 0.48 * clamp((self.speed - 1.35) / 0.45) * clamp(amp_scale - 1.0)
        amp_sag = clamp(amp_scale * fast_cap, 0.0, 1.32)
        amp_lat = clamp(amp_scale, 0.0, 1.05)

        flex_mean = float(self.curve['arm_flex' + side][0])
        flex_dyn = self.free(t, lambda u: swing('arm_flex', u), 0.85, 2.6)
        flex_eff = _soft_clamp(flex_dyn * amp_sag, -38.0, 38.0, 6.0)
        flex_stand = clamp(flex_mean * 0.55, -24.0, 4.0)
        flex = (flex_stand * (1.0 - tone) + flex_mean * tone
                + self.arm_flex_delta + 18.0 * w_load + self.lead_bias[idx] + flex_eff)

        elb_mean = float(self.curve['elbow' + side][0])
        elb_dyn = self.free(t, lambda u: swing('elbow', u, a_scale=amp_elb), 1.0, 3.4)
        elb_eff = _soft_clamp(elb_dyn * amp_sag, -52.0, 82.0, 8.0)
        elb_stand = clamp(max(8.0, elb_mean * 0.65), 8.0, 42.0)
        elb_min = 6.0 + 3.0 * clamp(-self.elbow_delta / 12.0)
        bend = _soft_clamp(
            elb_stand * (1.0 - tone) + elb_mean * tone + self.elbow_delta + 34.0 * w_load + elb_eff,
            elb_min, 116.0, 3.0,
        )

        dist_delta = float(self.arm_distance - self.ref_arm_distance)
        dist_out_deg = float(np.degrees(atan2(dist_delta, 0.62 * SCALE)))
        dist_in_deg = -0.82 * dist_out_deg

        out_mean = float(self.curve['arm_out' + side][0])
        out_dyn = self.free(t, lambda u: swing('arm_out', u, 3), 0.9, 3.0)
        out_stand = clamp(out_mean * 0.80, 1.0, 12.0)
        out = _soft_clamp(
            out_stand * (1.0 - tone) + out_mean * tone + self.arm_out_delta + dist_out_deg
            + 3.0 * w_load + out_dyn * amp_lat,
            -4.0, 42.0, 4.0,
        )
        in_mean = float(self.curve['forearm_in' + side][0])
        in_dyn = self.free(t, lambda u: swing('forearm_in', u, 3), 0.9, 3.0)
        in_stand = clamp(in_mean * 0.65, -8.0, 10.0)
        inward = _soft_clamp(
            in_stand * (1.0 - tone) + in_mean * tone + self.arm_in_delta + dist_in_deg + in_dyn * amp_lat,
            -32.0, 38.0, 5.0,
        )
        late = 0.055 * self.fps
        drag = self.free(t, lambda u: swing('arm_flex', u - late) + swing('elbow', u - late)
                         - swing('arm_flex', u) - swing('elbow', u), 1.3, 3.2)

        shift = (0.0,
                 self.read('shoulder_up' + side, phase) * k * self.ramps(t) + 0.0025 * breath,
                 1.1 * self.read('shoulder_fwd' + side, phase) * k * self.ramps(t))
        torso = j['thoracic']
        base = (torso @ matrix((sign * 0.184 * SCALE, 0.25 * SCALE + shift[1], shift[2])))[:3, 3]
        L1, L2 = 0.321 * SCALE, 0.347 * SCALE
        a, o, f = radians(flex), radians(out), radians(inward)
        R_body = ry(body_yaw)
        upper = R_body @ np.array((sign * np.tan(o), -1.0, np.tan(a)))
        fore = a + radians(bend)
        lower = R_body @ np.array((-sign * sin(f), -cos(f) * cos(fore), cos(f) * sin(fore)))
        elbow_raw = base + (upper / np.linalg.norm(upper)) * L1
        fa_vec = lower * L2

        fast_t = clamp((self.speed - 1.25) / 0.45)
        if self.curved:
            fast_t = max(fast_t, 0.55)
        tz = 0.78 - 0.46 * fast_t
        tb = 0.022 + 0.033 * fast_t
        extra_pad = max(0.0, dist_delta) / SCALE
        mid_r = 0.5 * (benv.elbow_r + benv.forearm_r)
        el_c = clear_arm_point(elbow_raw, j, side, sign, pad=benv.elbow_r + 0.55 * extra_pad, env=benv, thigh_z=tz, thigh_blend=tb)
        d1 = el_c - base
        elbow = base + d1 * (L1 / max(1e-6, float(np.linalg.norm(d1))))

        wr0 = elbow + fa_vec
        wr_c = clear_arm_point(wr0, j, side, sign, pad=benv.forearm_r + 0.85 * extra_pad, env=benv, thigh_z=tz, thigh_blend=tb)
        mf = 0.5 * (elbow + wr_c)
        mp = clear_arm_point(mf, j, side, sign, pad=mid_r + 0.70 * extra_pad, env=benv, thigh_z=tz, thigh_blend=tb) - mf
        if float(np.linalg.norm(mp)) > 1e-6:
            el_d = (elbow + mp * 0.65) - base
            elbow = base + el_d * (L1 / max(1e-6, float(np.linalg.norm(el_d))))
            wr_c = clear_arm_point(wr0 + mp * 0.85, j, side, sign, pad=benv.forearm_r + 0.85 * extra_pad, env=benv, thigh_z=tz, thigh_blend=tb)
        d2 = wr_c - elbow
        wrist = elbow + d2 * (L2 / max(1e-6, float(np.linalg.norm(d2))))

        palm = -1.22 if self._ordinary else -1.45
        hold_rot = R_body @ align(Z, R_body.T @ (wrist - elbow)) @ rz(sign * (palm + 0.35 * w_load + 0.08 * sin(tau * phase) * k * self.ramps(t)))
        hand_rot = hold_rot @ rx(self.wrist_curl) @ ry(-sign * radians(-5.0 + 0.5 * drag * amp_scale))
        palm_in = wrist + hand_rot @ np.array((0.0, -0.026 * SCALE, 0.078 * SCALE))
        tip = wrist + hand_rot @ np.array((0.0, -0.020 * SCALE, 0.140 * SCALE))
        p_push = clear_arm_point(palm_in, j, side, sign, pad=benv.hand_r + 0.85 * extra_pad, env=benv, thigh_z=tz, thigh_blend=tb) - palm_in
        t_push = clear_arm_point(tip, j, side, sign, pad=benv.hand_r * 0.78 + 0.85 * extra_pad, env=benv, thigh_z=tz, thigh_blend=tb) - tip
        pn = float(np.linalg.norm(p_push))
        tn = float(np.linalg.norm(t_push))
        push = (pn * p_push + tn * t_push) / (pn + tn + 1e-9)
        if float(np.linalg.norm(push)) > 1e-6:
            d2 = (wrist + push) - elbow
            wrist = elbow + d2 * (L2 / max(1e-6, float(np.linalg.norm(d2))))
            hold_rot = R_body @ align(Z, R_body.T @ (wrist - elbow)) @ rz(sign * (palm + 0.35 * w_load + 0.08 * sin(tau * phase) * k * self.ramps(t)))
            hand_rot = hold_rot @ rx(self.wrist_curl) @ ry(-sign * radians(-5.0 + 0.5 * drag * amp_scale))

        limb(j, side, ('upper', 'forearm', 'shoulder', 'elbow'), base, elbow, wrist, ref_x=torso[:3, 0])
        j['wrist' + side] = matrix(wrist, hold_rot)
        j['hand' + side] = matrix(wrist, hand_rot)
        return wrist, clamp(flex_dyn / 20.0, -1.5, 1.5)

    def pose(self, frame: float) -> Pose:
        t = clamp(frame, 0, self.end)
        height, phase, env, turn, roll, sway = self.pelvis(t)
        px, pz, pyaw, omega, _, v_loc = self.path_state(t)
        bank = self._curve_bank(v_loc, omega)
        chest_lead, head_lead = self._turn_lead(t)

        if not self.in_place_only:
            if t <= self.strikes[0]:
                peak = self.start + 0.13 * self.cycle
                k = ease((t - peak) / (self.strikes[0] - peak))
                sway = 0.028 * SCALE * ease(t / peak) * (1.0 - k) + sway * k
            elif t >= self.strikes[-2] and t < self.turn_start:
                strike, last = self.strikes[-2:]
                k = ease((t - strike) / max(1e-4, (last - strike) / 2.0))
                side = 1 if len(self.strikes) % 2 else -1
                sway = sway * (1.0 - k) + side * 0.018 * SCALE * k * (1.0 - ease((t - (strike + last) / 2.0) / (0.85 * self.fps)))

        seconds = t / self.fps
        still = 1.0 - env
        breath = sin(tau * self.breath_rate * seconds + self.seed)
        lean = clamp(0.22 * float(np.arctan2(self.push(t), G)), radians(-3.0), radians(4.0))
        trk_ac = radians(self.read('trunk_pitch', phase)) * env * self.trunk_scale
        # In fast rushing walks (Hurried), forward trunk lean eases as speed slows in tight bends
        # (100STYLE Rushed: 11.5 deg straight -> 8.8 deg in bend); structural stoop (Old/Sneaking) stays.
        trk_base = self.trunk_mean
        if self.curved and self.speed > 1.25 * (SCALE ** 0.5) and trk_base > 0.0:
            trk_base *= 0.52 + 0.48 * clamp(v_loc / max(0.20, self.speed), 0.35, 1.0)
        trk_goal = trk_base * (self.standing_stoop + (1.0 - self.standing_stoop) * env) + trk_ac
        pitch = ((trk_goal - _TRUNK_REST) / _TRUNK_GAIN
                 + radians(self.breath_amp * breath * (0.35 + 0.65 * still))
                 + lean)

        amp = self.vigour * (1.0 + 0.05 * drift(seconds, self.seed, 3.1))
        chest = radians(self.free(
            t, lambda u: amp * self.read('chest_yaw', self.phase(u)) * self.ramps_in(u) * self.chest_scale,
            0.9, 3.5,
        )) + chest_lead
        if 'trunk_roll' in self.curve:
            trunk_r = radians(self.read('trunk_roll', phase)) * env
        else:
            trunk_r = -radians(self.read('chest_roll', phase)) * env * self.chest_scale
        # Apply inward turn bank smoothly: 30% in pelvis roll, 70% in spine roll (total trunk tilts by -bank).
        roll_pelv = roll - 0.30 * bank
        trunk_r_eff = trunk_r - bank
        spine_roll = (trunk_r_eff - roll_pelv) / 0.774

        R_path = ry(pyaw)
        j = {'root': matrix(np.array((px, 0.0, pz)), R_path)}
        j['hips'] = j['root'] @ matrix((sway, height, self.surge(t)), rotation(0.30 * pitch, turn, roll_pelv))
        j['lumbar'] = j['hips'] @ matrix((0, 0, 0), rotation(0.35 * pitch, 0.35 * (chest - turn), 0.45 * spine_roll))
        j['thoracic'] = j['lumbar'] @ matrix((0, 0.21 * SCALE, 0),
                                             rotation(0.42 * pitch, 0.65 * (chest - turn), 0.55 * spine_roll))

        hd = self.head_drift_scale
        gaze_local = rotation(
            radians(-self.read('head_pitch', phase) * env + 1.0 * hd * drift(seconds, self.seed + 1, 4.3))
            + 0.20 * lean + self.head_pitch_bias,
            radians(-self.read('head_yaw', phase) * env * 0.7 + 2.2 * hd * drift(seconds, self.seed + 2, 5.7))
            + self.head_yaw_bias + head_lead,
            radians(-self.read('head_roll', phase) * env * 0.6 + 0.6 * hd * drift(seconds, self.seed + 3, 6.1)),
        )
        gaze = R_path @ gaze_local
        local = j['thoracic'][:3, :3].T @ gaze
        half = halfway(local)
        j['cervical'] = j['thoracic'] @ matrix((0, 0.30 * SCALE, 0.004 * SCALE), half)
        j['head'] = j['cervical'] @ matrix((0, 0.178 * SCALE, 0.004 * SCALE), half.T @ local)

        feet = [self.foot(i, t) for i in range(2)]
        supported = self._ordinary and not self.in_place_only and t < self.turn_start and env > 0.
        if supported:
            # Foot trajectories are already fixed. Only move the body and solve the knees.
            ankles = []
            for foot in feet:
                ahead, up = offset(foot.pitch, foot.bend, 1e-6)
                ankles.append(foot.pos + ry(foot.yaw) @ (0., up, ahead))
            transfer = ease((t-self.strikes[0])/(.5*self.cycle))*ease((self.strikes[-2]-t)/(.5*self.cycle))
            rise = env*transfer*self.support_height(t, j['hips'], ankles)
            for name in ('hips', 'lumbar', 'thoracic', 'cervical', 'head'):
                j[name][1, 3] += rise
        points, targets, fingers = [], [f.pos for f in feet], {}
        carry_mat = None
        box_pos = box_rot = None
        if self.carry_box or self.carry_blend > 0.01:
            carry_mat, box_pos, box_rot = self._carry_frame(j, phase, env, body_yaw=pyaw)

        w_tall = self._stand_tall_weight(t)
        if self.in_place_only and self._turn_tracks is not None:
            tr = self._turn_tracks
            ramp_t = max(8.0, 0.35 * tr['step_dur'])
            w_act = ease((t - self.turn_start) / ramp_t) * ease((self.turn_stop - t) / ramp_t)
            w_tall = w_tall * (1.0 - 0.75 * w_act)
        leg_soft = 0.0040 - 0.0024 * w_tall
        for i, side in enumerate('RL'):
            points.append(leg(j, side, 2 * i - 1, feet[i], soft_k=leg_soft))

        self._last_swing_sig = [0.0, 0.0]
        grips = {}
        for i, side in enumerate('RL'):
            sign = 2 * i - 1
            if self.carry_box:
                target, q_hand = self._carry_arm(
                    j, side, sign, phase, env, box_pos, box_rot, breath, body_yaw=pyaw,
                )
                grips[side] = (q_hand, 1.)
                swing_sig = 0.
            else:
                target, swing_sig = self.arm(
                    j, side, sign, t, amp, breath * still, body_yaw=pyaw, v_loc=v_loc,
                )
                q_hand = walk_hand_angles(
                    self.hand_pose, swing_sig, breath, self.wrist_curl,
                    finger_curl=self.finger_curl, ref_curl=self.ref_finger_curl,
                )
            self._last_swing_sig[i] = swing_sig
            targets.append(target)
            fingers.update(hand_joints(j['hand' + side], side, sign, q_hand))

        angles = [a for f in feet for a in (f.yaw, f.pitch, f.bend)]
        return Pose(j, np.array(points), [[f.rocker in (2, 3), f.rocker] for f in feet],
                    np.array(targets), angles, fingers=fingers,
                    carry=carry_mat if self.carry_box else None, grips=grips)
