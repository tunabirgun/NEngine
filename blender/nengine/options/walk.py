# SPDX-License-Identifier: GPL-3.0-or-later
"""Seven real-recording walking styles wired to the common walk option table."""
from math import exp, radians

from ..solver import Walk, style_curves
from ..solver.gait import SCALE, clamp, ease
from ..solver.hands import HAND_POSES
from ..solver.terrain import TerrainWalk
from . import WALK, preset, presets

_STYLE_NAMES = presets('walk')  # ('Regular', 'Calm', 'Hurried', 'Tired', 'Old', 'Carrying', 'Sneaking')
_CURVE_TABLE = {name: style_curves(name) for name in _STYLE_NAMES}
_PRESET_VALUES = {name: preset('walk', name) for name in _STYLE_NAMES}

# Physical style parameters grounded in the ACCAD (Regular, Carrying) and 100STYLE
# (Calm/Neutral, Hurried/Rushed, Tired/Depressed, Old, Sneaking/Crouched) mean straight strides.
_STYLE_PROFILES = {
    'Regular': dict(
        standing=0.092, walking=0.044, swing_out=0.036, foot_yaw=0.08,
        landing_pitch=1.00, push_pitch=52.0, ds_extra=-0.006, lift=0.011,
        knee_scale=1.00, height_bias=0.0, bias_delta=0.0,
        sway_scale=0.90, surge_scale=0.65,
        chest_scale=1.00, pelvis_yaw=1.00, pelvis_roll=1.00,
        head_pitch=0.0, head_drift=1.00, breath_rate=0.27,
        standing_stoop=0.0, standing_crouch=0.0, turn_step=48.0, elbow_bias=0.0,
        arm_out_bias=0.0, forearm_in_bias=0.0, hand='relaxed',
    ),
    'Calm': dict(
        standing=0.092, walking=0.076, swing_out=0.005, foot_yaw=0.07,
        landing_pitch=0.90, push_pitch=47.0, ds_extra=-0.008, lift=0.010,
        knee_scale=1.00, height_bias=0.0, bias_delta=0.0,
        sway_scale=0.90, surge_scale=0.55,
        chest_scale=0.80, pelvis_yaw=0.85, pelvis_roll=0.85,
        head_pitch=-1.5, head_drift=0.75, breath_rate=0.22,
        standing_stoop=0.35, standing_crouch=0.0, turn_step=38.0, elbow_bias=0.0,
        arm_out_bias=0.5, forearm_in_bias=3.4, hand='calm',
    ),
    'Hurried': dict(
        standing=0.088, walking=0.068, swing_out=0.005, foot_yaw=0.06,
        landing_pitch=0.75, push_pitch=58.0, ds_extra=-0.065, lift=0.011,
        knee_scale=0.98, height_bias=0.012, bias_delta=0.005,
        sway_scale=0.85, surge_scale=0.65,
        chest_scale=1.05, pelvis_yaw=1.05, pelvis_roll=1.00,
        head_pitch=-1.5, head_drift=0.80, breath_rate=0.45,
        standing_stoop=0.15, standing_crouch=0.0, turn_step=62.0, elbow_bias=6.5,
        arm_out_bias=-2.8, forearm_in_bias=2.0, hand='hurried',
    ),
    'Tired': dict(
        standing=0.098, walking=0.082, swing_out=0.004, foot_yaw=0.10,
        landing_pitch=0.65, push_pitch=42.0, ds_extra=-0.090, lift=0.009,
        knee_scale=0.87, height_bias=0.0, bias_delta=0.0,
        sway_scale=0.95, surge_scale=0.55,
        chest_scale=0.72, pelvis_yaw=0.75, pelvis_roll=0.85,
        head_pitch=8.0, head_drift=0.65, breath_rate=0.21,
        standing_stoop=0.55, standing_crouch=0.0, turn_step=38.0, elbow_bias=0.0,
        arm_out_bias=2.0, forearm_in_bias=1.5, hand='tired',
    ),
    'Old': dict(
        standing=0.100, walking=0.065, swing_out=0.002, foot_yaw=0.12,
        landing_pitch=0.45, push_pitch=22.0, ds_extra=0.025, lift=0.008,
        knee_scale=1.00, height_bias=0.0, bias_delta=0.0,
        sway_scale=1.00, surge_scale=0.45,
        chest_scale=0.60, pelvis_yaw=0.65, pelvis_roll=1.05,
        head_pitch=10.0, head_drift=0.65, breath_rate=0.26,
        standing_stoop=0.82, standing_crouch=0.0022, turn_step=24.0, elbow_bias=0.0,
        arm_out_bias=0.5, forearm_in_bias=0.0, hand='old',
    ),
    'Carrying': dict(
        standing=0.096, walking=0.036, swing_out=0.052, foot_yaw=0.09,
        landing_pitch=0.95, push_pitch=56.0, ds_extra=-0.008, lift=0.010,
        knee_scale=1.00, height_bias=0.0, bias_delta=0.0,
        sway_scale=0.90, surge_scale=0.60,
        chest_scale=0.32, pelvis_yaw=0.85, pelvis_roll=0.90,
        head_pitch=4.0, head_drift=0.65, breath_rate=0.32,
        standing_stoop=0.25, standing_crouch=0.0, turn_step=38.0, elbow_bias=0.0,
        arm_out_bias=0.0, forearm_in_bias=0.0, hand='box_grip',
    ),
    'Sneaking': dict(
        standing=0.096, walking=0.075, swing_out=0.004, foot_yaw=0.06,
        # Negative landing_pitch -> ball/forefoot-first silent landing with toes flat on the floor.
        landing_pitch=-0.65, push_pitch=43.0, ds_extra=0.008, lift=0.012,
        knee_scale=1.00, height_bias=0.0, bias_delta=0.0,
        sway_scale=0.95, surge_scale=0.45,
        chest_scale=0.55, pelvis_yaw=0.60, pelvis_roll=0.55,
        head_pitch=2.0, head_drift=1.50, breath_rate=0.24,
        standing_stoop=0.80, standing_crouch=0.025, turn_step=38.0, elbow_bias=0.0,
        arm_out_bias=0.5, forearm_in_bias=1.0, hand='sneaking',
    ),
}

_FIELD_SCALE = {
    'speed': (1.75, 1.4),
    'energy': (100.0, 1.1),
    'weight': (100.0, 1.8),
    'mood': (1.0, 0.9),
    'lead': (1.0, 0.6),
    'variation': (99.0, 0.12),
    'stride': (32.0, 0.0),
    'roll': (100.0, 0.8),
    'swing': (140.0, 1.1),
    'lean': (radians(42), 1.4),
    'look': (radians(120), 0.4),
    'breath': (100.0, 0.7),
    'curl': (radians(64), 0.3),
    'finger_curl': (100.0, 0.0),
    'arm_distance': (0.14, 0.0),
    'before': (2.0, 0.3),
    'after': (2.0, 0.3),
    'ease': (100.0, 0.3),
    'turn': (radians(360), 0.0),
    'slope_effort': (150.0, 0.0),
    'rail_hand': (1.0, 0.0),
}


def style_weights(options) -> dict[str, float]:
    """Map the 16 walk options smoothly to weights across the seven recorded styles."""
    dists = {}
    for name, ref in _PRESET_VALUES.items():
        sq = 0.0
        for f in WALK:
            span, weight = _FIELD_SCALE[f.name]
            v, r = getattr(options, f.name), ref[f.name]
            d = (0.0 if v == r else 1.0) if f.unit == 'choice' else (float(v) - float(r)) / span
            sq += (d * weight) ** 2
        dists[name] = sq ** 0.5

    best = min(dists, key=dists.get)
    min_d = dists[best]
    if min_d < 1e-4:
        return {name: (1.0 if name == best else 0.0) for name in _STYLE_NAMES}

    sigma = 0.42
    raw = {name: exp(-(d * d) / (2.0 * sigma * sigma)) for name, d in dists.items()}
    total = sum(raw.values())
    blended = {name: w / total for name, w in raw.items()}
    if min_d < 0.08:
        k = ease(1.0 - min_d / 0.08)
        return {name: (1.0 - k) * blended[name] + (k if name == best else 0.0) for name in _STYLE_NAMES}
    return blended


def _mix_curves(weights):
    keys = next(iter(_CURVE_TABLE.values()))[0].keys()
    curves = {
        k: sum(w * _CURVE_TABLE[name][0][k] for name, w in weights.items() if w > 1e-9)
        for k in keys
    }
    speed = sum(w * _CURVE_TABLE[name][1] for name, w in weights.items() if w > 1e-9)
    meta_keys = ('stride_length', 'stance_bias', 'knee_peak', 'height')
    meta = {
        k: sum(w * float(_CURVE_TABLE[name][2][k]) for name, w in weights.items() if w > 1e-9)
        for k in meta_keys
    }
    return curves, speed, meta


def _mix_profile(weights):
    num_keys = [k for k in _STYLE_PROFILES['Regular'] if k != 'hand']
    prof = {
        k: sum(w * _STYLE_PROFILES[name][k] for name, w in weights.items() if w > 1e-9)
        for k in num_keys
    }
    prof['hand'] = sum(
        w * HAND_POSES[_STYLE_PROFILES[name]['hand']]
        for name, w in weights.items() if w > 1e-9
    )
    return prof


class _StyledSteps(TerrainWalk):
    """Natural Walk configured from blended recorded gait curves, terrain, and style options."""

    def __init__(self, distance, speed, options, weights, body_env=None, path=None, turn=None,
                 surface=None, rail=None):
        self.options = o = options
        self.style_weights = weights
        curves, measured, meta = _mix_curves(weights)
        prof = _mix_profile(weights)

        # Reference option defaults for the blended style anchor so presets stay faithful
        # while moving any slider cleanly shifts the walk.
        ref = lambda field: sum(w * _PRESET_VALUES[n][field] for n, w in weights.items() if w > 1e-9)
        ref_energy = ref('energy')
        ref_swing = ref('swing')
        ref_roll = ref('roll')
        ref_breath = ref('breath')
        ref_slope = ref('slope_effort')

        self.roll_bias = (o.roll - ref_roll) * 0.0026
        self.standing = prof['standing'] * SCALE
        self.walking = prof['walking'] * SCALE
        self.swing_out = prof['swing_out']
        self.foot_yaw = prof['foot_yaw']
        self.target_stride = meta['stride_length']
        self.stance_bias = meta['stance_bias'] + prof['bias_delta']
        self.knee_peak_deg = meta['knee_peak']
        self.push_pitch_deg = prof['push_pitch']
        self.ds_margin_extra = prof['ds_extra']
        self.lift_height = prof['lift']
        self.standing_stoop = prof['standing_stoop']
        self.standing_crouch = prof['standing_crouch']
        self.turn_step_deg = prof['turn_step']
        self.sway_scale = prof['sway_scale']
        self.surge_scale = prof['surge_scale']
        self.pelvis_yaw_scale = prof['pelvis_yaw']
        self.pelvis_roll_scale = prof['pelvis_roll']

        roll_delta = (o.roll - ref_roll) / 50.0
        self.landing_pitch_scale = prof['landing_pitch'] + 0.14 * roll_delta
        self.knee_swing_scale = clamp(prof['knee_scale'] + 0.0022 * (o.energy - ref_energy), 0.70, 1.25)
        # Stride (%) literally scales cruise stride length relative to 100%.
        self.stride_scale = clamp(o.stride / 100.0, 0.50, 1.40)
        # Ease (%) adjusts start/end acceleration ramp duration without distorting steady cruise speed.
        self.ease_ratio = clamp(o.ease / 100.0)

        # Seeded step-to-step length, timing, and arm-swing variation when variation > 0 (0 = off).
        self.variation_seed = int(o.variation)
        self.step_variation = 0.018 if self.variation_seed > 0 else 0.0

        # True speed: no hidden pace_scale; steady cruise speed equals `speed` directly.
        self.height_bias = prof['height_bias'] * SCALE
        turn_val = float(getattr(o, 'turn', 0.0)) if turn is None else float(turn)
        super().__init__(
            distance, speed, seed=1 + int(o.variation),
            curves=curves, measured_speed=measured,
            body_env=body_env, trunk_mean=o.lean,
            path=path, turn=turn_val,
            surface=surface, rail=rail,
            slope_effort=float(getattr(o, 'slope_effort', 100.0)),
            rail_hand=str(getattr(o, 'rail_hand', 'Auto')),
            style_weights=weights,
            ref_slope_effort=ref_slope,
        )

        swing_ratio = clamp(o.swing / max(10.0, ref_swing), 0.0, 2.2)
        if o.swing < 10.0:
            swing_ratio *= o.swing / 10.0
        energy_delta = (o.energy - ref_energy) / 100.0

        self.arm_amp = clamp(swing_ratio + 0.25 * energy_delta, 0.0, 1.8)
        self.arm_flex_delta = 6.0 * energy_delta
        self.elbow_delta = 18.0 * energy_delta + prof['elbow_bias']
        self.arm_out_delta = prof['arm_out_bias']
        self.arm_in_delta = prof['forearm_in_bias']
        self.finger_curl = float(getattr(o, 'finger_curl', ref('finger_curl')))
        self.ref_finger_curl = float(ref('finger_curl'))
        self.arm_distance = float(getattr(o, 'arm_distance', ref('arm_distance')))
        self.ref_arm_distance = float(ref('arm_distance'))

        mood_head = {'Bright': -0.13, 'Neutral': 0.0, 'Subdued': 0.22}[o.mood]
        self.sway_scale = prof['sway_scale']
        self.surge_scale = prof['surge_scale']
        self.chest_scale = clamp(prof['chest_scale'] * (0.65 + 0.35 * clamp(swing_ratio, 0.0, 1.4)), 0.25, 1.4)
        self.pelvis_yaw_scale = prof['pelvis_yaw']
        self.pelvis_roll_scale = prof['pelvis_roll']
        self.standing_stoop = prof['standing_stoop']
        self.standing_crouch = prof['standing_crouch']
        self.turn_step_deg = prof['turn_step']

        self.head_pitch_bias = radians(prof['head_pitch']) + mood_head
        self.head_yaw_bias = o.look
        self.head_drift_scale = prof['head_drift']

        breath_level = clamp((o.breath + 0.35 * max(0.0, ref_breath - o.breath)) / 100.0)
        self.breath_amp = 0.35 + 1.25 * (o.breath / 100.0)
        self.breath_rate = prof['breath_rate'] * (0.85 + 0.30 * breath_level)

        self.hand_pose = prof['hand']
        self.wrist_curl = o.curl
        lead_deg = 6.5
        # Keep Old's preset Lead='Right' subtle (the recorded Old arms stay near -29 deg on both sides),
        # while explicitly switching Lead on other walks still brings that hand visibly forward.
        old_w = weights.get('Old', 0.0)
        eff_lead = lead_deg * (1.0 - 0.70 * old_w)
        self.lead_bias = (
            eff_lead if o.lead == 'Right' else 0.0,
            eff_lead if o.lead == 'Left' else 0.0,
        )

        self.carry_box = o.weight >= 50.0
        if self.carry_box:
            self.carry_blend = 1.0
            self.hand_pose = HAND_POSES['box_grip']
        else:
            non_tired = 1.0 - weights.get('Tired', 0.0)
            self.carry_blend = clamp(o.weight / 50.0) * 0.45 * non_tired
            if o.weight > 0.0 and non_tired < 0.5:
                self.arm_flex_delta += 0.08 * (o.weight - 20.0)


class StyledWalk:
    """Wrapper adding exact start/end pauses in seconds around _StyledSteps."""

    fps = Walk.fps

    def __init__(self, distance, speed, options, body_env=None, path=None, turn=None,
                 surface=None, rail=None):
        self.options = o = options
        self.weights = style_weights(o)
        self.steps = _StyledSteps(
            distance, speed, o, self.weights, body_env=body_env, path=path, turn=turn,
            surface=surface, rail=rail,
        )
        self.carry_box = self.steps.carry_box
        self.span = self.steps.end
        self.start = round(o.before * self.fps)
        self.end = self.start + self.span + round(o.after * self.fps)
        self.breaks = {self.start, self.start + self.span}
        for event in self.steps.breaks:
            self.breaks.add(self.start + event)

    def time(self, frame):
        return clamp(frame - self.start, 0.0, self.span)

    def pose(self, frame):
        return self.steps.pose(self.time(frame))
