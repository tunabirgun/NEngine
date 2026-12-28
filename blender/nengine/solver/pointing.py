# SPDX-License-Identifier: MIT
"""Timed gaze, shoulder and hand cues for a moving target in Blender local space.

The rise, brief hold and slower withdrawal follow the motion profiles in
Deichler et al. (2023), https://doi.org/10.3389/frobt.2023.1110534, figs. 2–3.
No recorded motions are embedded. All times in seconds, angles in radians.
"""
from dataclasses import dataclass
from math import atan2, cos, hypot, isfinite, sin


def _rise(x):
    u = max(0., min(1., x))
    return u**3 * (10. + u * (6.*u - 15.))


@dataclass(frozen=True)
class PointingPose:
    attention: float
    head_yaw: float
    head_pitch: float
    chest_yaw: float
    weight: float
    wrist: tuple[float, float, float]
    index: float


def point_at(seconds, target, *, accent, side, hold=.47, tempo=1., reach=.59):
    """Sample a gesture around the word stressed at accent.

    Target is relative to the shoulder, in metres, +Z up and -Y forward.
    Side is +1 for the left arm, -1 for right. Blend from the ongoing
    gesture by weight, then solve the elbow with the rig's two_bone.
    Use attention to blend yaw and pitch with the underlying head pose.
    """
    x, y, z = target
    if not all(map(isfinite, (seconds, x, y, z, accent, hold, tempo, reach))):
        raise ValueError("Times and target must be finite")
    if side not in (-1, 1) or hold < 0. or tempo <= 0. or reach <= 0.:
        raise ValueError("Invalid arm, hold time, tempo or reach")
    if hypot(x, y, z) < 1e-6:
        raise ValueError("Target must be distinct from the shoulder")
    t = (seconds - accent) * tempo
    yaw = atan2(x, -y)
    pitch = atan2(z, hypot(x, y))
    aim = min(1.96, max(-1.96, yaw))
    elevation = min(.9, max(-.68, pitch))
    look = _rise((t+.99)/.53) * (1.-_rise((t-hold+.08)/.55))
    chest = _rise((t+.81)/.65) * (1.-_rise((t-hold-.1)/.73))
    chest_yaw = chest * max(-.54, min(.54, yaw*.37))
    up = _rise((t+.65)/.64)
    down = _rise((t-hold)/.79)
    weight = up*(1.-down)
    # Fold in on the way back. On the way out the elbow opens before
    # the index settles, with a small overshoot that decays during the hold.
    arc = 4.*up*(1.-up)
    fold = 4.*down*(1.-down)
    settle = _rise((t+.065)/.16)*(1.-_rise((t-.095)/.26))
    span = reach*(1.-.22*arc-.30*fold-.028*settle)
    angle = aim + side*(.20*arc-.13*fold)
    length = span*cos(elevation)
    wrist = (length*sin(angle), -length*cos(angle),
             span*sin(elevation)-reach*(.21*arc+.34*fold+.026*down))
    index = _rise((t+.37)/.39)*(1.-_rise((t-hold)/.43))
    return PointingPose(look, max(-1.44, min(1.44, yaw)), -.75*elevation,
                        chest_yaw, weight, wrist, index)
