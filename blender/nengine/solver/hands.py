# SPDX-License-Identifier: MIT
"""Articulated five-digit hand kinematics matching the proportions of hand_model.js.

Canonical right-hand frame: wrist origin, +Z along fingers, -Y out of palm, +X toward thumb.
Left hand mirrors X (mirror = -sign where sign is -1 for right, +1 for left).
All lengths are metres at 1.72 m stature (scaled by SCALE).
"""
from math import cos, radians, sin

import numpy as np

from .gait import SCALE, clamp

DIGITS = ('thumb', 'index', 'middle', 'ring', 'little')
FINGER_NAMES = tuple(f'{d}{k}' for d in DIGITS for k in (1, 2, 3))

# Skeleton geometry from hand_model.js (metres at RIG.height, scaled by SCALE).
# Fingers: (mcp_x, mcp_y, mcp_z, fan_deg, tilt_deg, total_len, mid_dist_ratio, radius_m)
_FINGERS = (
    (0.0292, 0.0004, 0.0815, 3.2, -1.5, 0.0723, 1.3, 0.0099),   # index
    (0.0078, 0.0018, 0.0830, 0.6, 0.0, 0.0842, 1.3, 0.0102),    # middle
    (-0.0133, 0.0004, 0.0778, -2.4, 1.5, 0.0790, 1.3, 0.0096),  # ring
    (-0.0327, -0.0028, 0.0700, -6.6, 3.5, 0.0634, 1.0, 0.0085), # little
)
_THUMB = {
    'cmc': np.array((0.0190, -0.0062, 0.0125)) * SCALE,
    'azimuth': radians(46.0),
    'elevation': radians(17.0),
    'roll': radians(90.0),
    'roll_flex': 0.4,
    'roll_abd': 0.5,
    'lengths': tuple(x * SCALE for x in (0.0420, 0.0302, 0.0256)),
    'radius': 0.0104 * SCALE,
}
_ABDUCTION_SIGN = (1.0, 1.0, -1.0, -1.0)
_ARCH_Y = -0.002 * SCALE
_ARCH_Z = 0.016 * SCALE
_ARCH_SHARE = (0.0, 0.03, 0.19, 0.36)


def _segments(total, ratio):
    half = 0.5 * total * SCALE
    return (half, half * (ratio / (1.0 + ratio)), half / (1.0 + ratio))


FINGER_META = tuple({
    'name': DIGITS[f + 1],
    'mcp': np.array((x, y, z)) * SCALE,
    'lengths': _segments(total, ratio),
    'radius': rad * SCALE,
    'ray': (lambda cf, sf, ct, st: np.array((
        (cf * ct, -cf * st, sf),
        (st, ct, 0.0),
        (-sf * ct, sf * st, cf),
    )))(cos(radians(fan)), sin(radians(fan)), cos(radians(tilt)), sin(radians(tilt))),
    'abd_sign': _ABDUCTION_SIGN[f],
    'arch_share': _ARCH_SHARE[f],
} for f, (x, y, z, fan, tilt, total, ratio, rad) in enumerate(_FINGERS))

THUMB_META = _THUMB


def _pose(thumb, index, middle, ring, little, arch=0.0):
    """Build a 21-element radian joint vector: thumb[4], 4 x finger[mcp, abd, pip, dip], arch."""
    q = np.zeros(21, dtype=float)
    q[0:4] = np.radians(thumb)
    for f, spec in enumerate((index, middle, ring, little)):
        mcp, pip = spec[0], spec[1]
        dip = spec[2] if len(spec) > 2 else max(0.0, pip) * 0.66
        abd = spec[3] if len(spec) > 3 else 0.0
        o = 4 + 4 * f
        q[o:o + 4] = np.radians((mcp, abd, pip, dip))
    q[20] = radians(arch)
    return q


# Named postures matching natural human hand anatomy (progressive cascade index -> little,
# thumb opposed and lying close to index finger, zero outward splay).
HAND_POSES = {
    'rest': _pose((14, 10, 10, 12), (16, 18, 10, 0), (20, 22, 12, 0), (24, 24, 14, 0), (28, 26, 16, -1), arch=8),
    'open': _pose((6, 14, 4, 6), (6, 6, 4, 1), (7, 8, 4, 0), (8, 8, 4, 1), (10, 8, 4, 2), arch=4),
    'relaxed': _pose((24, 8, 16, 22), (34, 48, 28, -1.5), (42, 58, 36, 0.0), (50, 66, 42, -1.5), (58, 72, 46, -2.5), arch=15),
    'calm': _pose((22, 8, 14, 20), (30, 42, 24, -1.5), (38, 52, 32, 0.0), (46, 60, 38, -1.5), (54, 66, 42, -2.5), arch=14),
    'hurried': _pose((30, 10, 20, 26), (52, 72, 46, -1.5), (60, 78, 52, 0.0), (66, 82, 56, -1.5), (72, 86, 58, -2.5), arch=17),
    'tired': _pose((20, 7, 12, 18), (28, 38, 22, -1.5), (35, 48, 28, 0.0), (42, 56, 34, -1.5), (50, 62, 38, -2.5), arch=13),
    'old': _pose((26, 8, 18, 24), (40, 56, 34, -1.5), (48, 64, 40, 0.0), (56, 70, 44, -1.5), (62, 74, 48, -2.5), arch=16),
    'sneaking': _pose((20, 9, 14, 18), (28, 40, 24, -1.0), (34, 48, 30, 0.0), (40, 54, 34, -1.0), (46, 60, 38, -1.5), arch=13),
    # Closed wrap around a box handle rail / side grip: curled fingers + opposed thumb.
    'carry': _pose((26, 20, 14, 22), (48, 58, 34, -1), (54, 64, 38, 0), (56, 64, 38, -1), (54, 58, 34, -1.5), arch=13),
    # Flat-side box cradle when palms press box walls and fingers cup around the front/bottom lip.
    'box_grip': _pose((18, 20, 12, 18), (26, 48, 36, 0), (30, 54, 40, 0), (34, 56, 42, 0), (38, 60, 44, -1), arch=12),
    'fist': _pose((35, 16, 22, 30), (74, 104, 70, -1.5), (82, 104, 70, 0.0), (88, 96, 66, -1.5), (90, 92, 62, -2.5), arch=18),
}


def thumb_frame(flex, abd):
    """Columns [x', y', z'] of the thumb metacarpal frame in canonical right-hand space."""
    az = _THUMB['azimuth'] - flex
    el = _THUMB['elevation'] + abd
    roll = _THUMB['roll'] + _THUMB['roll_flex'] * flex + _THUMB['roll_abd'] * abd
    ce, se, sa, ca = cos(el), sin(el), sin(az), cos(az)
    z = np.array((sa * ce, -se, ca * ce))
    r = np.array((se * z[0] / ce, (1.0 + se * z[1]) / ce, se * z[2] / ce))
    q = np.array((r[1] * z[2] - r[2] * z[1], r[2] * z[0] - r[0] * z[2], r[0] * z[1] - r[1] * z[0]))
    cr, sr = cos(roll), sin(roll)
    return np.column_stack((cr * q - sr * r, cr * r + sr * q, z))


def _rx_local(a):
    c, s = cos(a), sin(a)
    return np.array(((1.0, 0.0, 0.0), (0.0, c, -s), (0.0, s, c)))


def digit_transforms(q, mirror=1.0):
    """Compute local 4x4 bone matrices (in hand space) for all 15 phalanges.

    Each bone frame has +Z along the phalanx, +Y dorsal, +X flexion axis (right-handed
    after mirroring for the left hand).
    """
    out = {}
    arch = float(q[20])
    # Thumb: 3 bones (metacarpal, proximal, distal)
    R0 = thumb_frame(float(q[0]), float(q[1]))
    pos = _THUMB['cmc'].copy()
    ang = 0.0
    for k, L in enumerate(_THUMB['lengths']):
        if k > 0:
            ang += float(q[1 + k])
        R = R0 @ _rx_local(ang)
        out[f'thumb{k + 1}'] = _mirror_mat(pos, R, mirror)
        pos = pos + R[:, 2] * L

    # Four fingers: proximal, middle, distal phalanges
    for f, meta in enumerate(FINGER_META):
        o = 4 + 4 * f
        mcp, abd, pip, dip = float(q[o]), float(q[o + 1]), float(q[o + 2]), float(q[o + 3])
        phi = meta['abd_sign'] * abd
        cp, sp = cos(phi), sin(phi)
        Q = meta['ray']
        R0 = np.column_stack((Q[:, 0] * cp - Q[:, 2] * sp, Q[:, 1], Q[:, 0] * sp + Q[:, 2] * cp))
        pos = meta['mcp'].copy()
        bend = arch * meta['arch_share']
        if bend:
            ca, sa = cos(bend), sin(bend)
            dy, dz = pos[1] - _ARCH_Y, pos[2] - _ARCH_Z
            pos[1] = _ARCH_Y + dy * ca - dz * sa
            pos[2] = _ARCH_Z + dy * sa + dz * ca
            Ra = _rx_local(bend)
            R0 = Ra @ R0
        ang = mcp
        for k, (L, delta) in enumerate(zip(meta['lengths'], (0.0, pip, dip))):
            ang += delta
            R = R0 @ _rx_local(ang)
            out[f"{meta['name']}{k + 1}"] = _mirror_mat(pos, R, mirror)
            pos = pos + R[:, 2] * L
    return out


def _mirror_mat(pos, rot, mirror):
    m = np.eye(4)
    if mirror < 0:
        # Mirror X while keeping a proper right-handed rotation (flip X column sign too).
        p = pos.copy()
        p[0] = -p[0]
        r = rot.copy()
        r[0, :] = -r[0, :]
        r[:, 0] = -r[:, 0]
        m[:3, :3] = r
        m[:3, 3] = p
    else:
        m[:3, :3] = rot
        m[:3, 3] = pos
    return m


def hand_joints(hand_matrix, side, sign, q):
    """World-space 4x4 matrices for all 15 finger bones of one hand (`handR_*` / `handL_*`)."""
    local = digit_transforms(q, mirror=-sign)
    prefix = f'hand{side}_'
    return {prefix + name: hand_matrix @ mat for name, mat in local.items()}


def finger_lengths(name):
    """Bone length (metres) for a finger bone suffix like 'index2' or 'thumb1'."""
    digit, seg = name[:-1], int(name[-1]) - 1
    if digit == 'thumb':
        return _THUMB['lengths'][seg]
    for meta in FINGER_META:
        if meta['name'] == digit:
            return meta['lengths'][seg]
    raise KeyError(name)


def curl_hand_pose(base_pose, finger_curl=50.0, ref_curl=50.0):
    """Interpolate `base_pose` cleanly across `finger_curl` in [0, 100]% (0=open, ref=base, 100=fist)."""
    c = clamp(float(finger_curl), 0.0, 100.0)
    rc = clamp(float(ref_curl), 5.0, 95.0)
    if abs(c - rc) < 1e-6:
        return base_pose.copy()
    if c < rc:
        u = c / rc
        return (1.0 - u) * HAND_POSES['open'] + u * base_pose
    u = (c - rc) / (100.0 - rc)
    return (1.0 - u) * base_pose + u * HAND_POSES['fist']


def walk_hand_angles(base_pose, swing_signal, breath=0.0, curl_delta=0.0,
                     finger_curl=None, ref_curl=50.0):
    """Subtle alive finger modulation during walking: fingers soften slightly on forward swing."""
    q = (curl_hand_pose(base_pose, finger_curl, ref_curl)
         if finger_curl is not None else base_pose.copy())
    # Slight sympathetic curl/uncurl (+/- 3.5 deg) over the arm swing + breathing micro-motion.
    mod = radians(-3.5 * clamp(swing_signal, -1.5, 1.5) + 1.2 * breath) + 0.35 * curl_delta
    q[0] = clamp(q[0] + 0.4 * mod, radians(-30), radians(55))
    q[2] = clamp(q[2] + 0.5 * mod, radians(-15), radians(50))
    q[3] = clamp(q[3] + 0.6 * mod, radians(-20), radians(70))
    for f in range(4):
        o = 4 + 4 * f
        gain = 0.85 + 0.12 * f  # little finger curls slightly more than index
        q[o] = clamp(q[o] + mod * gain, radians(-15), radians(92))
        q[o + 2] = clamp(q[o + 2] + mod * 1.15 * gain, radians(0), radians(108))
        q[o + 3] = clamp(q[o + 3] + mod * 0.75 * gain, radians(0), radians(80))
    return q
