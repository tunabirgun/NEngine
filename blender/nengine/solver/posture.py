# SPDX-License-Identifier: GPL-3.0-or-later
"""Pose vectors, smooth arm blends, planted-foot movement repairs, and standing/sitting/walking acts.

Units are metres of the 1.72 m reference figure, Y up, +Z ahead of the figure, +X on the
figure's left. Time is in seconds.
"""
from math import cos, pi, sin, tau

from mathutils import Matrix, Quaternion
import numpy as np
from numpy.linalg import norm

from . import MANNERS, Walk, _walking_arms, blend_curves, style_curves
from .gait import length, ANKLE, BALL, SHIN, STRAIGHT, THIGH
from .hands import HAND_POSES, _pose, hand_joints
from .path import WalkPath
from .rig import DEFAULT_ENVELOPE, _trunk_radii, clear_arm_point, limb, matrix, rotation, rx, ry, two_bone

UP, FORE = .321, .347


def unit(v):
    v = np.asarray(v, float)
    return v / max(float(norm(v)), 1e-9)


def smooth(x):
    u = np.clip(x, 0., 1.)
    return u * u * u * (10. + u * (6. * u - 15.))


GRIP = {
    **HAND_POSES,
    'cup': _pose((30, 30, 14, 20), (34, 46, 26, 2), (36, 48, 28, 0), (40, 50, 28, -2), (44, 50, 28, -4), arch=14),
    'pinch': _pose((34, 26, 18, 22), (46, 44, 20, 0), (50, 50, 26, 0), (46, 52, 30, 0), (40, 46, 28, -2), arch=12),
    'phone': _pose((18, 34, 10, 16), (18, 40, 24, 2), (20, 44, 26, 0), (24, 46, 28, -1), (28, 46, 28, -3), arch=10),
    'flat': _pose((8, 10, 6, 6), (6, 10, 6, 1), (6, 10, 6, 0), (8, 12, 6, 0), (10, 12, 6, 1), arch=4),
    'point': _pose((30, 14, 26, 30), (4, 8, 4, 0), (62, 82, 48, 0), (68, 84, 50, 0), (70, 80, 50, 0), arch=10),
    'pole': _pose((34, 28, 20, 26), (58, 72, 40, 0), (62, 76, 44, 0), (66, 76, 44, 0), (68, 72, 42, 0), arch=14),
}


class Noise:
    """Smooth quiet movement with many incommensurate periods, as a pure function of time."""

    def __init__(self, seed, n=9):
        r = np.random.default_rng(seed)
        self.f = r.uniform(.05, .32, (n, 4))
        self.p = r.uniform(0, tau, (n, 4))
        self.a = np.array((1., .6, .4, .3)) / 1.4

    def __call__(self, t, k):
        k %= len(self.f)
        return float((self.a * np.sin(tau * self.f[k] * t + self.p[k])).sum())


# ---- arms: wrist, finger direction, back of hand, elbow pole (chest frame), finger angles ------------------
def arm(wrist, fingers, back, pole=(.25, -.8, -.55), grip='relaxed'):
    return np.concatenate((
        np.asarray(wrist, float),
        unit(fingers),
        unit(back),
        unit(pole),
        GRIP[grip] if isinstance(grip, str) else np.asarray(grip, float),
    ))


def mirror(a):
    out = np.asarray(a, float).copy()
    out[[0, 3, 6, 9]] *= -1.
    return out


# Left arm in the chest frame (origin at thoracic joint, ~1.13 m above ground). Right arm is mirrored.
ARMS = {
    'hang': arm((.245, -.405, .055), (.04, -.99, .14), (.98, .04, .14), (.35, -.5, -.8)),
    'hang_open': arm((.262, -.40, .035), (.10, -.99, .10), (.95, .10, .25), (.40, -.4, -.8), 'calm'),
    'pocket': arm((.195, -.248, .078), (-.14, -.90, .41), (.96, -.10, .20), (.14, -.12, -.98), 'fist'),
    'behind': arm((.045, -.215, -.205), (-.85, -.48, .02), (.12, -.2, -.97), (.75, -.25, -.6), 'calm'),
    'crossed': arm((-.055, .035, .215), (-.95, .22, .02), (-.1, .30, .95), (.8, -.55, .05), 'flat'),
    'crossed_under': arm((-.045, -.012, .185), (-.95, .10, -.20), (.05, .55, .84), (.8, -.55, .05), 'relaxed'),
    'hip': arm((.215, -.165, .055), (-.45, -.55, .70), (.55, .30, .75), (.95, -.1, -.35), 'flat'),
    'phone': arm((.085, .055, .315), (-.32, .62, .70), (.35, -.60, .72), (.45, -.88, -.1), 'phone'),
    'phone_low': arm((.080, -.055, .295), (-.35, .42, .84), (.30, -.76, .58), (.50, -.85, -.1), 'phone'),
    'thumb': arm((.045, .075, .305), (-.55, .50, .67), (.55, -.45, .70), (.55, -.82, -.1), 'pinch'),
    'ear': arm((.155, .385, .085), (-.20, .93, -.30), (.80, .30, .52), (.42, -.62, .66), 'phone'),
    'photo': arm((.125, .345, .350), (-.45, .72, .53), (.55, -.10, .83), (.65, -.75, .1), 'phone'),
    'strap': arm((.172, .052, .222), (-.22, .77, .60), (.17, -.58, .80), (.14, -.93, -.34), 'carry'),
    'cup': arm((.145, .000, .275), (-.45, .10, .88), (.88, .05, .45), (.55, -.80, -.25), 'cup'),
    'sip': arm((.105, .285, .235), (-.72, .35, .60), (.55, .10, .83), (.65, -.75, .1), 'cup'),
    'bite': arm((.080, .300, .205), (-.62, .60, .50), (.60, -.05, .80), (.65, -.75, .1), 'pinch'),
    'snack': arm((.120, .040, .275), (-.45, .35, .82), (.55, -.45, .70), (.55, -.80, -.25), 'pinch'),
    'carry': arm((.336, -.388, .020), (.02, -1., .04), (1., .02, .05), (.35, -.4, -.85), 'fist'),
    'tote': arm((.150, .010, .150), (-.60, .30, .74), (.60, .70, .35), (.60, -.78, -.15), 'pole'),
    'tray': arm((.205, .285, .170), (.35, .10, .93), (.10, -.99, .05), (.55, -.83, -.05), 'flat'),
    'push': arm((.170, -.165, .400), (-.25, -.12, .96), (.25, .95, .18), (.60, -.60, -.5), 'pole'),
    'crate': arm((.215, -.120, .330), (-.35, .05, .94), (.85, -.45, .28), (.60, -.60, -.5), 'box_grip'),
    'offer': arm((.215, .030, .360), (.10, .22, .97), (.20, -.95, .22), (.50, -.80, -.3), 'open'),
    'open': arm((.300, .035, .300), (.45, .30, .84), (.45, -.80, .40), (.50, -.80, -.3), 'open'),
    'chop': arm((.170, .070, .330), (-.12, .30, .95), (.98, .10, .10), (.50, -.80, -.3), 'flat'),
    'point': arm((.230, .215, .470), (.05, .16, .98), (.55, .80, -.12), (.55, -.80, -.2), 'point'),
    'chest': arm((.055, .115, .185), (-.90, .40, -.10), (-.05, .15, .98), (.70, -.70, -.1), 'open'),
    'wave': arm((.330, .490, .130), (.12, .97, .20), (.10, .20, -.97), (.60, -.75, .2), 'open'),
    'call': arm((.115, .355, .245), (-.35, .80, .48), (.75, .35, -.55), (.70, -.70, .1), 'open'),
    'face': arm((.120, .365, .150), (-.40, .80, -.36), (.86, .30, .42), (.70, -.70, -.05), 'relaxed'),
    'neck': arm((.150, .365, .140), (-.48, .10, -.87), (.80, .10, -.45), (.72, -.68, -.05), 'relaxed'),
    'rail': arm((.230, -.130, .330), (-.20, -.15, .97), (.25, .95, .15), (.55, -.60, -.55), 'pole'),
    'shade': arm((.090, .440, .200), (-.88, .25, .40), (-.20, .88, .42), (.80, -.50, .1), 'flat'),
    'pump_f': arm((.150, .060, .240), (-.25, .72, .65), (.85, .25, .10), (.45, -.80, -.4), 'fist'),
    'pump_b': arm((.270, -.170, -.080), (-.02, -.25, .97), (.95, .15, .05), (.35, .10, -.95), 'fist'),
    'broom_low': arm((.120, -.160, .370), (-.55, -.45, .70), (.35, .75, .55), (.60, -.60, -.5), 'pole'),
    'broom_high': arm((.010, .120, .300), (-.75, .15, .64), (.35, .60, .72), (.75, -.60, .1), 'pole'),
    'chair': arm((.215, -.060, .330), (-.30, .20, .93), (.90, .15, .30), (.55, -.70, -.4), 'pole'),
    'hose': arm((.120, -.120, .330), (-.45, -.20, .87), (.55, .75, .35), (.60, -.65, -.4), 'pole'),
    'pull': arm((.120, .080, .400), (-.20, .15, .97), (.35, .90, -.20), (.55, -.75, -.3), 'pole'),
    'bowl': arm((.130, -.030, .420), (-.40, -.50, .77), (.70, .45, .55), (.60, -.70, -.3), 'open'),
    'shoulder': arm((.330, .110, .110), (.80, .10, .55), (-.10, .95, .25), (.40, -.80, -.4), 'calm'),
    'head': arm((.180, .505, .110), (-.60, .68, -.38), (.62, .72, .25), (.85, -.50, -.05), 'relaxed'),
    'purse': arm((.060, -.010, .260), (-.75, .05, .66), (.35, .60, .72), (.30, -.90, -.25), 'pinch'),
    'cane': arm((.235, -.245, .175), (.02, -.45, .89), (.30, .85, .43), (.45, -.55, -.7), 'pole'),
    'trail': arm((.235, -.365, -.175), (-.05, -.80, -.60), (.80, -.35, .48), (.45, -.2, -.85), 'fist'),
    'rod_low': arm((.135, -.235, .215), (-.35, -.05, .93), (.45, -.60, .66), (.60, -.60, -.5), 'pole'),
    'rod_high': arm((.060, -.075, .460), (-.45, .20, .87), (.55, -.70, .44), (.55, -.80, -.2), 'pole'),
    'stoop': arm((.120, -.300, .420), (-.10, -.60, .79), (.75, .45, .48), (.60, -.60, -.5), 'relaxed'),
    'taken': arm((.215, -.330, .060), (.10, -.95, .30), (.95, .10, .25), (.45, -.45, -.75), 'calm'),
    'linked': arm((.130, -.070, .170), (.35, .10, .93), (.35, .90, -.20), (.45, -.35, -.85), 'calm'),
    # Seated poses in the same chest frame.
    'lap': arm((.105, -.170, .270), (-.50, -.18, .85), (.15, .95, .28), (.75, -.55, -.35), 'calm'),
    'thigh': arm((.165, -.175, .330), (-.12, -.22, .97), (.10, .97, .22), (.70, -.55, -.45), 'calm'),
    'knees': arm((.120, -.120, .430), (-.40, -.55, .74), (.40, .75, .50), (.70, -.60, -.3), 'relaxed'),
    'rest': arm((.270, -.085, .240), (-.10, -.10, .99), (.15, .98, .10), (.65, -.45, -.6), 'calm'),
    'table': arm((.140, .015, .375), (-.55, -.05, .83), (.12, .97, .20), (.75, -.62, -.2), 'calm'),
    'table_cup': arm((.115, .055, .390), (-.55, .02, .83), (.80, .12, .58), (.75, -.62, -.2), 'cup'),
    'chin': arm((.060, .255, .200), (-.30, .90, .10), (.60, .10, .78), (.50, -.80, .3), 'fist'),
    'fork': arm((.120, .060, .340), (-.40, -.25, .88), (.35, .88, .30), (.75, -.62, -.2), 'pinch'),
    'back_of_chair': arm((.420, .140, -.060), (.30, -.75, -.55), (.55, .55, -.62), (.40, -.60, -.7), 'calm'),
    'paper': arm((.200, .090, .330), (-.30, .72, .62), (.75, -.30, .58), (.60, -.78, -.15), 'pinch'),
    'glass_up': arm((.120, .215, .430), (-.40, .30, .86), (.85, .15, .50), (.70, -.70, -.1), 'cup'),
    'edge': arm((.250, -.225, .030), (.10, -.30, .95), (.25, .93, .28), (.45, -.30, -.85), 'flat'),
    'reach': arm((.370, .220, -.080), (.85, .20, -.45), (-.47, .05, -.88), (.55, -.80, -.2), 'cup'),
    'pass': arm((.300, .020, .270), (.20, .10, .97), (.97, .05, -.20), (.75, -.62, -.2), 'cup'),
    'hand_down': arm((.140, -.260, .430), (-.20, -.25, .94), (.94, .10, .22), (.60, -.60, -.5), 'cup'),
    'pray': arm((.045, -.020, .290), (-.45, .25, .86), (.85, .45, .20), (.70, -.70, -.1), 'relaxed'),
}


def armset(name, side):
    a = ARMS[name] if isinstance(name, str) else np.asarray(name, float)
    return a.copy() if side == 'L' else mirror(a)


def foot(x, z, yaw=0., pitch=0., y=ANKLE, pole=(0, 0, 1.)):
    return np.array((x, y, z, yaw, pitch, *unit(pole)), float)


FEET = {'stand': (foot(-.095, 0, -.12, pole=(-.1, 0, 1)), foot(.095, 0, .12, pole=(.1, 0, 1)))}


def person(hip=(0, .925, 0), pelvis=(0, 0, 0), spine=(0, 0, 0), head=(0, 0, 0), feet=None, arms=('hang', 'hang')):
    """Build a pose dict. `arms` and `feet` are ordered `(right, left)`."""
    feet = feet or (FEET['stand'][0], FEET['stand'][1])
    return dict(
        hip=np.array(hip, float),
        pelvis=np.array(pelvis, float),
        spine=np.array(spine, float),
        head=np.array(head, float),
        feet=[np.array(f, float) for f in feet],
        arms=[armset(arms[0], 'R'), armset(arms[1], 'L')],
    )


def hand_frame(v):
    z = unit(v[3:6])
    y = unit(v[6:9] - (v[6:9] @ z) * z)
    return np.column_stack((np.cross(y, z), y, z))


def turned(a, b):
    """Axis-angle vector turning the hand frame of arm `a` to that of `b`, plus frame `a`."""
    m0, m1 = hand_frame(a), hand_frame(b)
    q = Matrix((m1 @ m0.T).tolist()).to_quaternion()
    if q.w < 0:
        q = -q
    return np.array(q.to_exponential_map(), float), m0


def off_shoulder(v, side_sign, min_dist):
    """Keep a wrist at least `min_dist` away from the shoulder so the elbow never snaps."""
    c = np.array((side_sign * .184, .25, 0.))
    e = v[:3] - c
    return c + e * max(1., min_dist / max(float(norm(e)), 1e-6))


def mix_arm(a, b, w):
    """Blend two arm vectors around the trunk along the shortest hand rotation without snaps."""
    if w <= 0.:
        return a
    if w >= 1.:
        return b
    o = a + (b - a) * w
    s = 1. if a[9] + b[9] > 0 else -1.
    at = [(q + tau if q < -pi / 2 else q) for q in (np.arctan2(s * v[0], v[2]) for v in (a, b))]
    q = at[0] + (at[1] - at[0]) * w
    r = np.hypot(a[0], a[2]) * (1. - w) + np.hypot(b[0], b[2]) * w
    o[0] = s * r * sin(q)
    o[2] = r * cos(q) + .15 * sin(pi * w) ** .6 * np.clip((abs(b[1] - a[1]) - .3) / .2, 0., 1.)
    o[:3] = off_shoulder(o, s, min(.25, *(float(norm(v[:3] - (s * .184, .25, 0.))) for v in (a, b))))
    e, H = turned(a, b)
    n = float(norm(e))
    K = np.array(Quaternion(e / n, n * w).to_matrix()) @ H if n > 1e-6 else H
    o[3:6], o[6:9] = K[:, 2], K[:, 1]
    return o


def _toward(a, b, w):
    return mix_arm(a, b, w) if a.shape == (33,) else a + (b - a) * w


def blend(a, b, w):
    """Blend two full pose vectors smoothly."""
    if w <= 0.:
        return a
    if w >= 1.:
        return b
    return dict(
        hip=a['hip'] * (1. - w) + b['hip'] * w,
        pelvis=a['pelvis'] * (1. - w) + b['pelvis'] * w,
        spine=a['spine'] * (1. - w) + b['spine'] * w,
        head=a['head'] * (1. - w) + b['head'] * w,
        feet=[p * (1. - w) + q * w for p, q in zip(a['feet'], b['feet'])],
        arms=[mix_arm(p, q, w) for p, q in zip(a['arms'], b['arms'])],
    )


def set_arm(j, side, a):
    """Solve one arm into joint map `j` from chest-frame arm vector `a`."""
    T = j['thoracic']
    R = T[:3, :3]
    sign = 1 if side == 'L' else -1
    base = j['upper' + side][:3, 3] if 'upper' + side in j else T[:3, 3] + R @ np.array((sign * .184, .25, 0.))
    z = unit(R @ unit(a[3:6]))
    y = R @ a[6:9]
    y = unit(y - (y @ z) * z)
    H = np.column_stack((np.cross(y, z), y, z))
    w = T[:3, 3] + R @ a[:3]
    d = w - base
    n = float(norm(d))
    w = base + d * min(1., .985 * (UP + FORE) / max(n, 1e-6))
    elbow, wrist = two_bone(base, w, UP, FORE, R @ unit(a[9:12]))
    limb(j, side, ('upper', 'forearm', 'shoulder', 'elbow'), base, elbow, wrist, ref_x=R[:, 0])
    j['wrist' + side] = matrix(wrist, H)
    j['hand' + side] = matrix(wrist, H)
    j['bend' + side] = a[12:33]
    j.update(hand_joints(j['hand' + side], side, sign, a[12:33]))


def off_trunk(j, side):
    """Chest-frame wrist displacement that keeps hand and forearm outside the trunk envelope."""
    w, e = j['hand' + side][:3, 3], j['forearm' + side][:3, 3]
    deep, out = 0., np.zeros(3)
    for x, thick in ((w + .08 * j['hand' + side][:3, 2], .014), (w, .022), (.5 * (w + e), .030)):
        for bone in ('hips', 'lumbar', 'thoracic'):
            R = j[bone][:3, :3]
            q = R.T @ (x - j[bone][:3, 3])
            a, b, lo, hi = _trunk_radii(bone, q[1], DEFAULT_ENVELOPE)
            if lo < q[1] < hi:
                n = np.hypot(q[0], q[2])
                d = n * (1. / max(np.hypot(q[0] / a, q[2] / b) / .92, 1e-3) - 1.) + thick - .02
                if d > deep:
                    deep = d
                    out = R @ (np.array((q[0], 0., q[2])) * d / max(n, 1e-6))
    return j['thoracic'][:3, :3].T @ out


def get_arm(j, side):
    """Extract a chest-frame arm vector from an existing joint map so it can be blended."""
    T = j['thoracic']
    R = T[:3, :3]
    H = j['hand' + side]
    u = j['upper' + side][:3, 3]
    e = j['forearm' + side][:3, 3]
    w = H[:3, 3]
    l = unit(w - u)
    p = e - u
    p = p - (p @ l) * l
    pole = R.T @ unit(p) if norm(p) > 1e-4 else np.array((.3, -.5, -.8))
    return np.concatenate((R.T @ (w - T[:3, 3]), R.T @ H[:3, 2], R.T @ H[:3, 1], pole,
                           j.get('bend' + side, HAND_POSES['relaxed'])))


def solve(p, root=(0, 0, 0)):
    """Solve all body joints from pose dict `p` at `root` = `(x, z, yaw)` or a 4x4 matrix."""
    j = {'root': root.copy() if isinstance(root, np.ndarray) else matrix(np.array((root[0], 0., root[1])), ry(root[2]))}
    pi_, ya, ro = p['spine']
    j['hips'] = j['root'] @ matrix(p['hip'], rotation(*p['pelvis']))
    j['lumbar'] = j['hips'] @ matrix((0, 0, 0), rotation(.5 * pi_, .3 * ya, .45 * ro))
    j['thoracic'] = j['lumbar'] @ matrix((0, .21, 0), rotation(.5 * pi_, .7 * ya, .55 * ro))
    h = p['head']
    j['cervical'] = j['thoracic'] @ matrix((0, .30, .004), rotation(*(.42 * h)))
    j['head'] = j['cervical'] @ matrix((0, .178, .004), rotation(*(.58 * h)))
    for i, side in enumerate('RL'):
        s = 2 * i - 1
        f = p['feet'][i]
        base = (j['hips'] @ (s * .092, 0, 0, 1))[:3]
        R = j['root'][:3, :3]
        ankle = (j['root'] @ (f[0], f[1], f[2], 1))[:3]
        S = R @ ry(f[3]) @ rx(f[4])
        knee, end = two_bone(base, ankle, THIGH, SHIN, R @ f[5:8])
        limb(j, side, ('thigh', 'shin', 'hip', 'knee'), base, knee, end, ref_x=R[:, 0])
        j['ankle' + side] = matrix(end, S)
        ball = end + S @ (0, -ANKLE, BALL)
        if f[4] > 0:
            toe_rot = S @ rx(-max(0., f[4] - np.arcsin(np.clip((ball[1] - j['root'][1, 3]) / .14, 0, 1))))
        else:
            toe_rot = S
        j['toe' + side] = matrix(ball, toe_rot)
        set_arm(j, side, p['arms'][i])
        for _ in range(3):
            v = off_trunk(j, side)
            if norm(v) < .003:
                break
            a = p['arms'][i] = p['arms'][i].copy()
            a[:3] += v
            set_arm(j, side, a)
    return j


def lean_by(j, turn):
    """Rotate the upper body and both arms together about the lumbar joint."""
    at = j['lumbar'][:3, 3].copy()
    R = j['root'][:3, :3] @ turn @ j['root'][:3, :3].T
    for q in [x for x in j if x in ('thoracic', 'cervical', 'head')
              or x[:-1] in ('upper', 'forearm', 'shoulder', 'elbow', 'wrist') or x.startswith('hand')]:
        j[q] = j[q].copy()
        j[q][:3, 3] = R @ (j[q][:3, 3] - at) + at
        j[q][:3, :3] = R @ j[q][:3, :3]


# ---- tracks and conversation timing ------------------------------------------------------------------------
class Track:
    """Piecewise-smooth key track: `keys = [(time, value, transition_seconds)]`."""

    def __init__(self, keys):
        self.k = sorted(keys, key=lambda k: k[0])
        self.v = [np.asarray(k[1], float) for k in self.k]

    def __call__(self, t):
        x = self.v[0]
        for (at, _, d), v in zip(self.k[1:], self.v[1:]):
            if t <= at:
                break
            x = _toward(x, v, float(smooth((t - at) / max(d, 1e-6))))
        return x


def glances(rng, seconds=62., yaw=.5, pitch=.10, every=(2.2, 6.), favour=None, share=.6):
    """Generate a head-turn track that visits `favour = (yaw, pitch)` with probability `share`."""
    t, keys = -3., []
    while t < seconds:
        if favour is not None and rng.random() < share:
            aim = np.array((favour[1], favour[0], 0.))
        else:
            aim = np.array((rng.normal(.03, pitch), np.clip(rng.normal(0., yaw * .7), -yaw, yaw), 0.))
        aim = aim + rng.normal(0., .03, 3)
        keys.append((t, aim, rng.uniform(.45, .9)))
        t += rng.uniform(*every)
    return Track(keys)


def talk_times(rng, me, others=1, seconds=62., start=0.):
    """Generate turn-taking speech intervals `[(start, end)]` for speaker `me` among `others + 1`."""
    t, who, out = start + rng.uniform(-3, 1), int(rng.integers(others + 1)), []
    while t < seconds:
        d = rng.uniform(1.4, 4.2)
        if who == me:
            out.append((t, t + d))
        t += d + rng.uniform(.15, .9)
        who = (who + 1 + (int(rng.integers(others)) if others > 1 else 0)) % (others + 1)
    return out


GESTURES = ('offer', 'chop', 'open', 'offer', 'chest', 'chop')


def gestures(rng, spans, rest, side, share=.75, kinds=GESTURES):
    """Generate hand gestures synchronised with speaking intervals, returning smoothly to `rest`."""
    keys = [(-9., armset(rest, side), .1)]
    beats = []

    def need(v):
        return max(float(norm(turned(keys[-1][1], v)[0])) / 3.3,
                   float(norm(keys[-1][1][:3] - v[:3])) / .75)

    for a, b in spans:
        if rng.random() > share:
            continue
        v = armset(kinds[int(rng.integers(len(kinds)))], side)
        at, d = a - .25 + rng.uniform(0., .3), rng.uniform(.5, .75)
        dur = max(d, need(v))
        keys.append((at - max(0., dur - d) / 2., v, dur))
        t = a + .55
        while t < b - .4:
            beats.append((t, rng.uniform(.018, .040), rng.uniform(-.5, .5)))
            t += rng.uniform(.38, .75)
        if b - a > 2.6 and rng.random() < .5:
            v = armset(kinds[int(rng.integers(len(kinds)))], side)
            keys.append((a + .55 * (b - a), v, max(.7, need(v))))
        v = armset(rest, side)
        keys.append((b - .1 + rng.uniform(0., .4), v, max(rng.uniform(.7, 1.1), need(v))))
    track = Track(keys)

    def at(t):
        a = track(t).copy()
        for b, amp, lat in beats:
            u = (t - b) / .42
            if -1. < u < 1.:
                w = amp * (.5 + .5 * cos(pi * u))
                a[1] -= w
                a[2] += .5 * w
                a[0] += lat * w
        return a

    return at


class Act:
    """Base act returning a pose dict for time `t` in seconds."""

    def __init__(self, seed=0, lines=()):
        self.rng = np.random.default_rng(seed)
        self.n = Noise(seed + 77)
        self.lines = list(lines)
        self.seed = seed

    def voice(self, t):
        for a, b in self.lines:
            if a < t < b:
                s = Noise(self.seed + 5)
                e = min(1., (t - a) / .12, (b - t) / .15)
                return float(e * np.clip(.45 + .55 * sin(tau * 4.6 * t + 2 * s(t * 6, 1)) + .25 * s(t * 9, 2), 0., 1.))
        return 0.


class Stand(Act):
    """Standing act with continuous weight shift, glances, breathing and gestures."""

    def __init__(self, seed=0, arms=('hang', 'hang'), alt=None, face=None, share=.6, yaw=.5,
                 lines=(), stance=.0, lean=0., kinds=GESTURES, beats=None, hands='LR'):
        super().__init__(seed, lines)
        r = self.rng
        self.lean = lean
        w = r.uniform(.085, .125) + stance
        turn = r.uniform(.06, .24, 2)
        step = r.uniform(-.05, .05)
        self.feet = (
            foot(-w, step, -turn[0], pole=(-.12, 0, 1)),
            foot(w, -step, turn[1], pole=(.12, 0, 1)),
        )
        self.look = glances(r, favour=face, yaw=yaw, share=share)
        t, k, s = -4., [], r.choice((-1, 1))
        while t < 62.:
            k.append((t, (s * r.uniform(.022, .042), r.uniform(-.5, .5)), r.uniform(1.0, 1.8)))
            s = -s
            t += r.uniform(4., 11.)
        self.shift = Track(k)
        self.arms = []
        if alt and not self.lines:
            t = r.uniform(3, 12)
            a = [[(-9., armset(arms[i], s_), .1)] for i, s_ in enumerate('RL')]
            while t < 56:
                b = alt[int(r.integers(len(alt)))]
                d = r.uniform(.8, 1.3)
                for i, s_ in enumerate('RL'):
                    a[i].append((t + .12 * i, armset(b[i], s_), d))
                t += r.uniform(6, 14)
            self.arms = [Track(x) for x in a]
        else:
            lead = int(r.integers(2))
            for i, side in enumerate('RL'):
                if self.lines and side in hands:
                    self.arms.append(gestures(r, beats or self.lines, arms[i], side,
                                              share=.95 if i == lead else .5, kinds=kinds))
                else:
                    self.arms.append(Track([(-9., armset(arms[i], side), .1)]))

    def pose(self, t):
        n = self.n
        sx, tw = self.shift(t)
        breath = .012 * sin(tau * .24 * t + self.seed)
        speak = self.voice(t) > 0
        h = self.look(t)
        p = person(
            (sx + .004 * n(t, 0), .9235 - .4 * sx * sx - .0035 * abs(n(t, 1)), .012 + .008 * n(t, 2)),
            (.02 + .012 * n(t, 3), .06 * tw + .03 * n(t, 4), -sx * 1.1),
            (.03 + self.lean + breath + .018 * n(t, 5), .05 * tw + .04 * n(t, 6), sx * 1.5),
            feet=self.feet,
        )
        p['head'] = np.array((h[0] - .6 * self.lean + .02 * n(t, 7), h[1] - .09 * tw, .03 * n(t, 8)))
        p['arms'] = [a(t).copy() for a in self.arms]
        for i, a in enumerate(p['arms']):
            a[:3] += .006 * np.array((n(t, i), n(t, i + 2), n(t, i + 4)))
        if speak:
            p['head'][0] += .045 * sin(tau * 1.3 * t)
            p['head'][1] += .05 * sin(tau * .55 * t + 1)
        if getattr(self, '_idle_spec', None) is not None:
            from . import idle as idle_mod
            p = idle_mod.stand(self, p, t)
        # Stand on the straighter leg, preserving the other knee's weight shift.
        rotation_ = rotation(*p['pelvis'])
        room = []
        for sign, foot_ in zip((-1, 1), p['feet']):
            dx, dy, dz = p['hip'] + sign*.092*rotation_[:, 0] - foot_[:3]
            room.append(np.sqrt(max(0., length(np.radians(6.))**2-dx*dx-dz*dz))-dy)
        a, b = room
        p['hip'][1] += np.clip(.5*(a+b-np.hypot(a-b, .002)), 0., .03)
        return p


def on_lap(j, side, r=.082):
    """Chest-frame wrist lift keeping a seated hand and forearm above the thighs."""
    w, H, e = j['hand' + side][:3, 3], j['hand' + side][:3, :3], j['forearm' + side][:3, 3]
    out = np.zeros(3)
    for o in 'RL':
        a, k = j['thigh' + o][:3, 3], j['shin' + o][:3, 3]
        d = k - a
        dd = float(d @ d)
        if dd < 1e-9:
            continue
        for q, thick in ((w, .026), (w + H @ (0, 0, .085), .018),
                         (w + .35 * (e - w), .032), (w + .65 * (e - w), .034)):
            u = np.clip((q - a) @ d / dd, .15, 1.)
            g = q - (a + u * d)
            n = float(norm(g))
            x = r + thick - n
            push = np.array((g[0] * .35, abs(g[1]) + .05, g[2] * .35))
            gain = 0. if x < -.012 else x if x > .012 else (x + .012) ** 2 / .048
            push = unit(push) * gain
            if norm(push) > norm(out):
                out = push
    return j['thoracic'][:3, :3].T @ out


def rest_hands(p):
    """Iteratively lift seated hands clear of the thighs."""
    for _ in range(8):
        j = solve(p)
        m = [on_lap(j, side) for side in 'RL']
        if max(map(norm, m)) < .003:
            break
        for a, v in zip(p['arms'], m):
            a[:3] += v
    return p


SEATS = {
    'upright': dict(tilt=-.06, spine=.05),
    'back': dict(tilt=-.30, spine=.06, dz=.045),
    'slouch': dict(tilt=-.42, spine=.20, dz=.085),
    'forward': dict(tilt=.18, spine=.26),
    'desk': dict(tilt=.08, spine=.14),
    'proppedL': dict(tilt=-.30, spine=.09, roll=-.085),
    'proppedR': dict(tilt=-.30, spine=.09, roll=.085),
}


def seat_chest(seat):
    """Chest frame of a seat relative to the hip joints."""
    s = SEATS[seat]
    a, c = s['spine'], s.get('roll', 0.)
    return (matrix((0, 0, 0), rotation(s['tilt'], 0, 0)) @ matrix((0, 0, 0), rotation(.5 * a, 0, .45 * c))
            @ matrix((0, .21, 0), rotation(.5 * a, 0, .55 * c)))


class PastHip(Track):
    """Hand track between the thigh and the ground behind that passes close to the hip.

    A straight way would push the elbow out sideways; this one keeps it behind the body.
    """

    def __init__(self, keys, side):
        super().__init__(keys)
        self.way = np.array((-.08 if side == 'L' else .08, 0., 0.))

    def __call__(self, t):
        x = super().__call__(t).copy()
        for at, _, d in self.k[1:]:
            w = float(smooth((t - at) / d))
            x[:3] += 4. * w * (1. - w) * self.way
        return x


def lean_on_hand(act, side, spans, *, drop=0.):
    """Let a `Sit` on a ledge lean back on one hand during `spans` and sit upright between them.

    `spans` holds `(start, end)` seconds. The palm lies flat about 25 cm behind the hip and 13 cm
    beside it with the fingers back and 30 degrees outward, `drop` metres (reference figure, up to 0.1) below
    the seat. Between the spans the hand rests on the thigh. Real people hold this for 20 to 40 s
    and change at most twice a minute; of two friends side by side usually one leans.
    """
    spans = sorted((float(a), float(b)) for a, b in spans)
    if side not in ('L', 'R') or not spans or any(b - a < 3.5 for a, b in spans) \
            or any(c - b < 3.5 for (_, b), (c, _) in zip(spans, spans[1:])):
        raise ValueError('Choose side L or R and spans of at least 3.5 s with 3.5 s between them')
    C, U = seat_chest('proppedL'), seat_chest('upright')
    place = lambda w, *d: np.concatenate([C[:3, :3].T @ (np.asarray(w, float) - C[:3, 3])]
                                         + [C[:3, :3].T @ unit(x) for x in d])
    down, thigh = ARMS['thigh'].copy(), ARMS['thigh'].copy()
    # The hand goes as far back as an elbow bent by 27 degrees allows: enough play for breath and glances.
    x, y = .31, -.105 - drop
    shoulder = (C @ (.184, .25, 0., 1.))[:3]
    reach = UP * UP + FORE * FORE + 2. * UP * FORE * cos(.47) - (x - shoulder[0]) ** 2 - (y - shoulder[1]) ** 2
    if not 0. <= drop <= .1 or reach <= 0.:
        raise ValueError('The ground behind the seat may lie 0 to 0.1 m below it')
    down[:12] = place((x, y, shoulder[2] - reach ** .5), (.50, -.02, -.866), (.01, 1., -.02), (.12, 0., -.99))
    down[12:] = arm((0, 0, 0), (0, 0, 1), (0, 1, 0), grip='flat')[12:]
    thigh[:12] = place((U @ np.r_[ARMS['thigh'][:3], 1.])[:3],
                       *(U[:3, :3] @ ARMS['thigh'][k:k + 3] for k in (3, 6)), (.22, -.10, -.97))
    down, thigh = armset(down, side), armset(thigh, side)
    keys = [(-9., down if spans[0][0] <= 0 else thigh, .1)]
    act.upright = [(-20., spans[0][0])] if spans[0][0] > 0 else []
    for k, (a, b) in enumerate(spans):
        if a > 0:
            keys.append((a - 1.5, down, 1.5))
        keys.append((b, thigh, 1.5))
        act.upright.append((b + .1, spans[k + 1][0] if k + 1 < len(spans) else 1e6))
    act.arms['RL'.index(side)] = PastHip(keys, side)
    act.s, act.rests = SEATS['propped' + side], {side: 'lean'}
    act.rest_at = {side: np.array([down[:3], thigh[:3]])}      # both places lie still under the moving trunk
    return act


RAISED = {
    'photo': ((8., 14.), 'phone_low', (5., 10.)),
    'offer': ((1.2, 2.4), 'hang', (5., 11.)),
    'point': ((1.8, 3.), 'hang', (8., 15.)),
    'shade': ((3., 6.), 'hang', (7., 14.)),
}


def lower_between(act, side, name, *, seed=0, seconds=62.):
    """Raise one arm only as long as people do, then let it rest before the next time.

    `RAISED[name]` holds the seconds in the air, the pose in between and the seconds of rest: a phone
    is lowered to look at the picture, a hand reaches the counter and comes back.
    Returns the `(start, end)` spans in which the arm is down.
    """
    up, low, rest = RAISED[name]
    r = np.random.default_rng(seed)
    t, keys, spans = float(r.uniform(-4., 3.)), [(-9., armset(low, side), .1)], []
    while t < seconds:
        a, b = float(r.uniform(*up)), float(r.uniform(*rest))
        keys += [(t, armset(name, side), 1.), (t + 1. + a, armset(low, side), 1.2)]
        spans.append((t + 2.2 + a, t + 2.2 + a + b))
        t += 2.2 + a + b
    act.arms['RL'.index(side)] = Track(keys)
    return spans


def tuck(act, table, seat, scale=1., plate=.265, stem=.05):
    """Adjust seated feet so they clear a pedestal table's base plate and stem."""
    dx, dz = table[0] - seat[0], table[1] - seat[1]
    c = np.array((dx * cos(seat[2]) - dz * sin(seat[2]),
                  dx * sin(seat[2]) + dz * cos(seat[2]))) / scale

    def free(v, a, b, pair):
        way = np.array((sin(v[3]), cos(v[3])))
        lim = ((plate if v[1] < .2 and not pair else stem) + .055) / scale
        return (v[2] + b > .12
                and min(np.hypot(*(np.array((v[0] + a, v[2] + b)) + way * q - c))
                        for q in np.linspace(-.09, .21, 9)) > lim)

    def move(feet, ways):
        spots = [(1.3 * abs(a) + abs(b), a, b)
                 for a in ways
                 for b in np.arange(-.34 if len(feet) < 2 else -.16, .14, .02)
                 if all(free(v, a, b, len(feet) > 1) for v in feet)]
        _, a, b = min(spots, default=(0, 0., 0.))
        return [np.r_[v[0] + a, v[1], v[2] + b, v[3:]] for v in feet]

    out = np.arange(0., .32, .02)
    act.feet = Track([
        (t, np.concatenate(move((v[:8], v[8:]), np.r_[-out, out]) if v[8] - v[0] < .1
                           else move((v[:8],), -out) + move((v[8:],), out)), d)
        for t, v, d in act.feet.k
    ])
    return act


def seated_feet(kind, h, rng):
    """Foot poses for a seat of height `h` (reference-figure metres)."""
    k = min(THIGH, .40)
    a, b = rng.uniform(-.03, .05, 2)
    w = rng.uniform(.09, .13)
    wide = dict(apart=.21, open=.17).get(kind, w)
    d = {'ahead': .16, 'back': -.13}.get(kind, 0.)
    R = foot(-wide, k + a + d, -.15 - (wide - w), pole=(-(wide - w) * 2.2, 1., .55))
    L = foot(wide, k + b + d, .15 + (wide - w), pole=((wide - w) * 2.2, 1., .55))
    if kind == 'ankles':
        R = foot(.019, k + .218, .25, -.15, y=ANKLE + .019, pole=(-.28, 1., .5))
        L = foot(.005, k + .103, -.10, pole=(.28, 1., .5))
    elif kind in ('crossR', 'crossL'):
        s = -1 if kind == 'crossR' else 1
        low = foot(-s * .023, k + .01, -s * .08, pole=(0., 1., .5))
        up = foot(-s * .175, k + .13, -s * .18, .50, y=h - .105, pole=(-s * .30, 1., .10))
        R, L = (up, low) if s < 0 else (low, up)
    elif kind == 'four':
        R = foot(.075, k + .045, .9, .15, y=h + .155, pole=(-1., .60, .35))
        L = foot(.10, k + .02, .12, pole=(.15, 1., .5))
    elif kind == 'edge':
        R = foot(-w, .435 + a * .6, -.08, .30, y=h - .40 + a, pole=(-.1, .5, 1.))
        L = foot(w, .425 + b * .6, .10, .34, y=h - .41 + b, pole=(.1, .5, 1.))
    return R, L


class Sit(Act):
    """Seated act for chairs, benches and ledges (`h` is seat top height in metres)."""

    def __init__(self, seed=0, h=.45, back='back', legs='apart', arms=('lap', 'lap'), alt=None,
                 face=None, share=.6, yaw=.6, lines=(), scale=1., events=(), kinds=GESTURES, change=True):
        super().__init__(seed, lines)
        r = self.rng
        self.h = h / scale
        self.s = SEATS[back]
        self.look = glances(r, favour=face, yaw=yaw, share=share, every=(2.5, 7))
        self.feet = Track([(-9., np.concatenate(seated_feet(legs, self.h, r)), .1)])
        self.legs = legs
        if change and legs != 'edge':
            t = r.uniform(12, 40)
            other = {'crossR': 'apart', 'crossL': 'ahead', 'four': 'open', 'ankles': 'ahead',
                     'apart': 'back', 'ahead': 'ankles', 'back': 'ahead', 'open': 'apart'}[legs]
            self.feet = Track([
                self.feet.k[0],
                (t, np.concatenate(seated_feet(other, self.h, r)), 1.3),
                (t + r.uniform(9, 18), self.feet.v[0], 1.4),
            ])
        self.sway = Track([(t, r.uniform(-1, 1, 3), 1.8) for t in np.arange(-4, 62, r.uniform(5, 9))])
        self.arms = []
        a = [[(-9., armset(arms[i], s), .1)] for i, s in enumerate('RL')]
        if alt:
            t = r.uniform(1, 8)
            while t < 56:
                b = alt[int(r.integers(len(alt)))]
                d = r.uniform(.8, 1.3)
                hold = r.uniform(3, 9)
                for i, s in enumerate('RL'):
                    if b[i]:
                        a[i].append((t + .1 * i, armset(b[i], s), d))
                t += hold
        self.did = list(events)
        for at, side, name, d, hold in events:
            i = 'RL'.index(side)
            before = a[i][0][1] if not alt else armset(arms[i], side)
            a[i] += [(at, armset(name, side), d), (at + d + hold, before, d)]
        for i, s in enumerate('RL'):
            if self.lines and not events:
                self.arms.append(gestures(r, self.lines, arms[i], s, share=.9 if s == 'R' else .55, kinds=kinds))
            else:
                self.arms.append(Track(a[i]))

    def seat(self, t):
        """Tilt, bend, depth and side lean of the trunk, upright between the spans of `lean_on_hand`."""
        now, up = (np.array((s['tilt'], s['spine'], s.get('dz', 0.), s.get('roll', 0.)))
                   for s in (self.s, SEATS['upright']))
        for a, b in getattr(self, 'upright', ()):
            now = now + float(smooth((t - a) / 1.7) * (1. - smooth((t - b + 1.8) / 1.8))) * (up - now)
        return now

    def steps(self, t):
        x = self.feet.v[0]
        for (at, _, d), v in zip(self.feet.k[1:], self.feet.v[1:]):
            if t <= at:
                break
            up = [max(x[i + 1], v[i + 1]) > self.h * .45 for i in (0, 8)] if self.legs != 'edge' else [False, False]
            first = 0 if x[1] > v[1] + .05 or v[9] > x[9] + .05 else 1
            x = x.copy()
            D = max(d, 1.5) * (1.5 if any(up) else 1.)
            for n, i in enumerate((first, 1 - first)):
                u = np.clip(((t - at) / D - .38 * n) / .62, 0., 1.)
                a, b = x[8 * i:8 * i + 8].copy(), v[8 * i:8 * i + 8]
                w = float(smooth(u))
                o = a + (b - a) * w
                far = float(norm((b - a)[[0, 2]]))
                s = 2 * i - 1
                e = sin(pi * w)
                if up[i]:
                    down = a[1] > b[1]
                    v_ = float(smooth((u - .3) / .7 if down else u / .7))
                    o[0] = a[0] + (b[0] - a[0]) * v_ + s * .10 * e
                    o[1] += .20 * e
                    o[2] += .24 * e
                    o[5] = a[5] + (b[5] - a[5]) * v_
                elif self.legs != 'edge':
                    if far > .005:
                        o[1] += min(.05, .02 + .12 * far) * e
                    o[3] = a[3] + (b[3] - a[3]) * w
                x[8 * i:8 * i + 8] = o
        return x

    def pose(self, t):
        n = self.n
        tilt, bend, dz, roll = self.seat(t)
        q = self.sway(t)
        f = self.steps(t)
        y = self.h + .088
        lean = .05 * q[0]
        p = person(
            (.012 * q[1], y + .002 * n(t, 0), dz),
            (tilt + .4 * lean, .05 * q[1], .02 * q[2]),
            (bend + lean + .012 * sin(tau * .24 * t + self.seed) + .02 * n(t, 1),
             .08 * q[1] + .05 * n(t, 2), .035 * q[2] + roll),
            feet=(f[:8], f[8:]),
        )
        h = self.look(t)
        p['head'] = np.array((h[0] - (tilt + bend + lean) * .75 + .02 * n(t, 3),
                              h[1] - .1 * q[1], .035 * n(t, 4)))
        p['arms'] = [a(t).copy() for a in self.arms]
        for i, a in enumerate(p['arms']):
            a[:3] += .005 * np.array((n(t, i), n(t, i + 2), n(t, i + 4)))
        if self.legs == 'edge':
            for i in (0, 1):
                p['feet'][i] = p['feet'][i].copy()
                p['feet'][i][2] += .035 * sin(tau * .33 * t + i * 2.2 + self.seed) * (.6 + .4 * n(t, 5))
                p['feet'][i][4] += .12 * sin(tau * .33 * t + i * 2.2 + self.seed + .8)
        elif self.legs.startswith('cross'):
            i = 0 if self.legs == 'crossR' else 1
            p['feet'][i] = p['feet'][i].copy()
            p['feet'][i][4] += .06 * n(t * 3, 6)
            p['feet'][i][1] += .004 * n(t * 3, 7)
        if self.voice(t) > 0:
            p['head'][0] += .04 * sin(tau * 1.3 * t)
            p['spine'][0] += .02 * sin(tau * .6 * t)
        if getattr(self, '_idle_spec', None) is not None:
            from . import idle as idle_mod
            p = idle_mod.sit(self, p, t)
        return rest_hands(p)


class Crouch(Act):
    """Squatting/crouching act on the heels with hands working near the ground."""

    def __init__(self, seed=0, arms=('bowl', 'lap'), alt=None, lines=(), face=None):
        super().__init__(seed, lines)
        r = self.rng
        self.look = glances(r, favour=face or (0., .15), yaw=.4, share=.75)
        self.arms = []
        for i, s in enumerate('RL'):
            k = [(-9., armset(arms[i], s), .1)]
            t = r.uniform(3, 8)
            while alt and t < 56:
                k.append((t, armset(alt[int(r.integers(len(alt)))][i], s), .9))
                t += r.uniform(3, 8)
            self.arms.append(Track(k))

    def pose(self, t):
        n = self.n
        p = person(
            (.01 * n(t, 0), .335 + .006 * n(t, 1), -.10),
            (.10 + .03 * n(t, 2), .03 * n(t, 3), 0.),
            (.42 + .04 * n(t, 4), .05 * n(t, 5), .02 * n(t, 6)),
            feet=(
                foot(-.13, .10, -.25, pole=(-.35, .6, 1)),
                foot(.12, -.02, .2, .55, y=ANKLE + .055, pole=(.3, .2, 1)),
            ),
        )
        h = self.look(t)
        p['head'] = np.array((h[0] - .30, h[1], .03 * n(t, 7)))
        p['arms'] = [a(t).copy() for a in self.arms]
        for i, a in enumerate(p['arms']):
            a[:3] += .010 * np.array((n(2 * t, i), n(2 * t, i + 2), n(2 * t, i + 4)))
        if self.voice(t) > 0:
            p['head'][0] += .04 * sin(tau * 1.3 * t)
        return rest_hands(p)


# ---- walking, turning on the spot, running, and uneven-ground foot repair ----------------------------------
class Stroll(Walk):
    """Curved-path walk mixing recorded style curves and stride variation."""

    def __init__(self, path, pace, seed=0, manner=None, *, step_length=None):
        r = np.random.default_rng(seed + 31)
        a = blend_curves()[0]
        mix = {'old': dict(Old=.34, Tired=.2), 'hurry': dict(Hurried=.4)}.get(manner)
        if mix is None:
            mix = {str(r.choice(('Calm', 'Tired', 'Hurried'))): float(r.uniform(0., .3))}
        rest = 1. - sum(mix.values())
        a = {k: rest * np.asarray(v) + sum(w * style_curves(n)[0][k] for n, w in mix.items())
             for k, v in a.items()}
        m = MANNERS['people']['A']
        self.target_stride = float(m['stride_length'])
        self.stance_bias = float(m['stance_bias'])
        self.knee_peak_deg = float(m['knee_peak'])
        self.variation_seed = seed % 9973 + 1
        self.stride_scale = float(r.uniform(.93, 1.) * (.84 if manner == 'old' else 1.))
        if step_length is not None:
            if not np.isfinite(step_length) or not 0 < step_length < THIGH + SHIN:
                raise ValueError('Expected a step shorter than the leg')
            self.planned_step = step_length
            self.target_stride, self.stride_scale = 2 * step_length, 1.
        super().__init__(path=path, pace=pace, seed=seed, curves=_walking_arms(a, seed),
                         measured_speed=pace if step_length is not None else 1.12)
        self._ordinary = True
        self.trunk_mean += np.radians(4.5)


def _turn_time(d):
    return .42 * 2 * max(1, int(np.ceil(abs((d + pi) % tau - pi) / 1.7)))


def _swung(j, a):
    if a == 0.:
        return j
    c = j['root'][:3, 3]
    m = matrix(c, ry(a)) @ matrix(-c, np.eye(3))
    return {k: m @ v if v.ndim > 1 else v for k, v in j.items()}


def _beside(E):
    """Bring the trailing foot flat beside the leading foot at the end of a walk, or None if already level."""
    M = np.linalg.inv(E['root'])
    a = {q: M @ E['ankle' + q] for q in 'RL'}
    up = {q: a[q][1, 3] - ANKLE for q in a}
    q = max(up, key=up.get) if max(up.values()) > .008 else min(a, key=lambda q: a[q][2, 3])
    o = a['L' if q == 'R' else 'R']
    if up[q] < .008 and o[2, 3] - a[q][2, 3] < .14:
        return None
    s = -1 if q == 'R' else 1
    j = {k: v.copy() for k, v in E.items()}
    at = np.array((o[0, 3] + s * .19, ANKLE, o[2, 3] - .03))
    go = E['root'][:3, :3] @ np.array((o[0, 3] + s * .095 - (M @ E['hips'])[0, 3], 0.,
                                       o[2, 3] - .01 - (M @ E['hips'])[2, 3]))
    for k in j:
        if j[k].ndim > 1 and k != 'root' and k[:-1] not in ('ankle', 'toe'):
            j[k][:3, 3] += go
    j['ankle' + q] = E['root'] @ matrix(at, ry(s * .12))
    j['toe' + q] = E['root'] @ matrix(at + ry(s * .12) @ (0, -ANKLE, BALL), ry(s * .12))
    for x in 'RL':
        base = j['thigh' + x][:3, 3]
        knee, end = two_bone(base, j['ankle' + x][:3, 3], THIGH, SHIN,
                             unit(E['root'][:3, 2] + .6 * j['ankle' + x][:3, 2]))
        limb(j, x, ('thigh', 'shin', 'hip', 'knee'), base, knee, end, ref_x=E['root'][:3, 0])
        j['toe' + x][:3, 3] += end - j['ankle' + x][:3, 3]
        j['ankle' + x][:3, 3] = end
    return j


def _pivot(A, B, turn, u):
    """Turn smoothly on the spot from standing pose `A` to `B` by stepping feet alternately."""
    if u <= 0.:
        return A
    if u >= 1.:
        return B
    w = float(smooth(u))
    n = max(1, int(np.ceil(abs(turn) / 1.7)))
    root = A['root'].copy()
    root[:3, :3] = A['root'][:3, :3] @ ry(turn * w)
    root[:3, 3] = A['root'][:3, 3] * (1. - w) + B['root'][:3, 3] * w
    ia, ib = np.linalg.inv(A['root']), np.linalg.inv(B['root'])
    j = {'root': root}
    for k in A:
        if k == 'root' or (k != 'hips' and k[:-1] in ('thigh', 'shin', 'hip', 'knee', 'ankle', 'toe')):
            continue
        m = (ia @ A[k]) * (1. - w) + (ib @ B[k]) * w
        z = unit(m[:3, 2])
        y = unit(m[:3, 1] - z * (m[:3, 1] @ z))
        m[:3, :3] = np.column_stack((np.cross(y, z), y, z))
        j[k] = root @ m
    first = 'L' if turn > 0 else 'R'
    R = root[:3, :3]
    for side in 'RL':
        s = -1 if side == 'R' else 1
        a, b = ia @ A['ankle' + side], ib @ B['ankle' + side]
        ya, yb = np.arctan2(a[0, 2], a[2, 2]), np.arctan2(b[0, 2], b[2, 2])
        q = u * 2 * n - (0 if side == first else 1)
        m_step = min(int(max(q, 0.) // 2), n - 1)
        e = float(np.clip(q - 2 * m_step, 0., 1.))
        g = (m_step + float(smooth(e))) / n
        lift = .055 * sin(pi * e) * min(1., (float(norm(a[:3, 3] - b[:3, 3])) + abs(turn) * .2) / .12)
        down = float(np.arcsin(np.clip(-a[1, 2], -1., 1.))) * (1. - g)
        at_local = ry(turn * g) @ (a[:3, 3] * (1. - g) + b[:3, 3] * g)
        yaw = turn * g + ya + (yb - ya) * g
        at = A['root'][:3, :3] @ at_local + A['root'][:3, 3] * (1. - g) + B['root'][:3, 3] * g + (0., lift, 0.)
        S = A['root'][:3, :3] @ ry(yaw) @ rx(down)
        base = j['hips'][:3, 3] + j['hips'][:3, :3] @ np.array((s * .092, 0., 0.))
        knee, end = two_bone(base, at, THIGH, SHIN, unit(R[:, 2] + .6 * S[:, 2] + .1 * s * R[:, 0]))
        limb(j, side, ('thigh', 'shin', 'hip', 'knee'), base, knee, end, ref_x=R[:, 0])
        j['ankle' + side] = matrix(end, S)
        j['toe' + side] = matrix(end + S @ (0, -ANKLE, BALL), S @ rx(-max(0., down)))
    return j


def _turn_head(j, h, k):
    T = j['thoracic']
    local = T[:3, :3].T @ j['cervical'][:3, :3]
    c = j['cervical'].copy()
    c[:3, :3] = T[:3, :3] @ local @ rotation(*(.42 * k * h))
    head = j['head'].copy()
    rel = j['cervical'][:3, :3].T @ j['head'][:3, :3]
    off = j['cervical'][:3, :3].T @ (j['head'][:3, 3] - j['cervical'][:3, 3])
    head[:3, 3] = c[:3, 3] + c[:3, :3] @ off
    head[:3, :3] = c[:3, :3] @ rel @ rotation(*(.58 * k * h))
    return c, head


class Route:
    """Multi-leg walk along `(x, z)` waypoints with planted feet, smooth spot turns and arm overrides."""

    def __init__(self, legs, scale=1., seed=0, arms=(None, None), manner=None, look=None,
                 lines=(), stay=None, faces=(), *, step_length=None, smooth_m=None):
        self.s = scale
        self.rng = r = np.random.default_rng(seed)
        self.legs = []
        self.arms = arms
        self.n = Noise(seed)
        self.lines = list(lines)
        self.seed = seed
        self.act = stay
        for pts, pace, start in legs:
            P = np.asarray(pts, float) / scale
            rounding = (.55 if len(P) > 2 else .06) if smooth_m is None else smooth_m / scale
            path = WalkPath.from_points(P, smooth_m=rounding)
            w = Stroll(path, pace / scale, seed, manner, step_length=None if step_length is None else step_length / scale)
            w.arm_amp = float(r.uniform(.75, 1.2))
            w.chest_scale = float(r.uniform(.8, 1.2))
            w.hand_pose = HAND_POSES['relaxed' if r.random() < .7 else 'calm']
            if manner == 'old':
                w.standing_stoop = .8
                w.head_pitch_bias = -.06
                w.arm_amp *= .7
            self.legs.append((start, w))
        self.look = look or glances(r, yaw=.45, pitch=.06, every=(3, 8))
        self.end = self.legs[-1][0] + self.legs[-1][1].end / 60.
        self.arm_tracks = [
            None if a is None else (a if callable(a) else (lambda v: (lambda t: v))(armset(a, 'RL'[i])))
            for i, a in enumerate(arms)
        ]
        self.pivots, self.stands = [], []
        n = len(self.legs)
        for k, (at, w) in enumerate(self.legs):
            stop = at + w.end / 60.
            y = w.path_state(w.end)[2]
            aim = faces[k] if k < len(faces) else None
            go = self.legs[k + 1][0] if k + 1 < n else 1e9
            g = self.legs[k + 1][1].path_state(0.)[2] if k + 1 < n else 0.
            self.stands.append(_beside(dict(w.pose(w.end).all_joints())))
            if aim is None and self.stands[-1] is not None:
                aim = y
            if aim is not None and (go - stop < 1.2 or (self.stands[-1] is None and abs((aim - y + pi) % tau - pi) < .02)):
                aim = None
            if aim is not None:
                d = _turn_time(aim - y)
                d *= min(1., (go - stop) / (d + _turn_time(g - aim)))
                self.pivots.append((k, stop - .05, stop - .05 + d, y, y + (aim - y + pi) % tau - pi))
                y = self.pivots[-1][4]
            if k + 1 < n:
                start_turn = (max(go - _turn_time(g - y), self.pivots[-1][2])
                              if aim is not None else min(max(go - _turn_time(g - y), stop), max(go - 1., stop - .5)))
                self.pivots.append((k, start_turn, go, y, y + (g - y + pi) % tau - pi))

    voice = Act.voice

    def leg(self, t):
        return max(0, sum(t >= s for s, _ in self.legs) - 1)

    def bearing(self, k, t):
        y = None
        for q, a, b, y0, y1 in self.pivots:
            if q == k and t >= a:
                y = y0 + (y1 - y0) * float(smooth((t - a) / max(b - a, 1e-6)))
        return y

    def place(self, t):
        k = self.leg(t)
        s, w = self.legs[k]
        x, z, yaw, *_ = w.path_state(np.clip((t - s) * 60., 0., w.end))
        y = self.bearing(k, t)
        return x * self.s, z * self.s, yaw if y is None else y

    def joints(self, t):
        k = self.leg(t)
        s, w = self.legs[k]
        f = (t - s) * 60.
        j = A = dict(w.pose(np.clip(f, 0., w.end)).all_joints())
        h = self.look(t)
        base = 0.
        for q, a, b, y0, y1 in self.pivots:
            if q != k or t < a:
                continue
            last = (b == self.legs[k + 1][0]) if k + 1 < len(self.legs) else False
            if last:
                B = dict(self.legs[k + 1][1].pose(0.).all_joints())
            else:
                B = _swung(self.stands[k] or dict(w.pose(w.end).all_joints()), base + y1 - y0)
            j = _pivot(A, B, y1 - y0, (t - a) / max(b - a, 1e-6))
            base += y1 - y0
            A = B
        j['cervical'], j['head'] = _turn_head(j, h, .8)
        if k == len(self.legs) - 1:
            idle_w = float(smooth((f - w.end + 20.) / 45.))
        else:
            idle_w = float(smooth((f - w.end + 20.) / 45.) * smooth((self.legs[k + 1][0] - t) / .7))
        if k == 0 and f < 0:
            idle_w = float(smooth(-f / 40.))
        rest = self.act.pose(t) if self.act is not None and idle_w > 0. else None
        if rest and w.planned_step:
            shift = j['root'][:3, 0] * (.8*idle_w*rest['hip'][0])
            shift[1] = -.003*idle_w
            j = {k: matrix(shift) @ v if v.ndim == 2 and k != 'root' and k[:-1] not in ('ankle', 'toe')
                 else v for k, v in j.items()}
            for side in 'LR':
                base, end = (j[k+side][:3, 3] for k in ('thigh', 'ankle'))
                knee, _ = two_bone(base, end, THIGH, SHIN, j['root'][:3, 2], soft_k=.0001)
                limb(j, side, ('thigh', 'shin', 'hip', 'knee'), base, knee, end, ref_x=j['root'][:3, 0])
        for i, side in enumerate('RL'):
            g = self.arm_tracks[i]
            stay = rest['arms'][i] if rest else None
            if g is None and stay is None:
                continue
            a = get_arm(j, side)
            v = a if g is None else g(t)
            if g is not None:
                v = v.copy()
                v[:3] += .10 * (a[:3] - ARMS['hang'][:3] * np.array((1 if side == 'L' else -1, 1, 1))) * np.array((.3, .3, .6))
            if stay is not None:
                v = mix_arm(v, stay, idle_w)
            set_arm(j, side, v)
        if idle_w > 0.:
            n = self.n
            lean_by(j, rotation(.02 * idle_w * n(t, 1), .05 * idle_w * n(t, 2), .02 * idle_w * n(t, 3)))
        return j


class Run:
    """Running gait along `(x, z)` waypoints with planted stance phases."""

    def __init__(self, points, speed, start=0., scale=1., seed=0, arms=(None, None), look=None, lines=()):
        P = np.asarray(points, float) / scale
        self.p = P
        self.S = np.r_[0., np.cumsum(norm(np.diff(P, axis=0), axis=1))]
        self.v, self.t0, self.s = speed / scale, start, scale
        r = np.random.default_rng(seed)
        self.cycle = .70 + .02 * float(r.normal())
        self.duty = .34
        self.look = look or glances(r, yaw=.2, pitch=.04)
        self.n = Noise(seed)
        self.lines = list(lines)
        self.seed = seed
        self.arms = arms
        self.end = start + self.S[-1] / self.v

    voice = Act.voice

    def at(self, s):
        def sample(q):
            return np.array([np.interp(q, self.S, self.p[:, k]) for k in (0, 1)])
        a, b = sample(s - .5), sample(s + .5)
        d = b - a
        pos = (a + b) / 2. if .5 < s < self.S[-1] - .5 else sample(s)
        yaw = float(np.arctan2(*d)) if norm(d) > 1e-6 else 0.
        return pos, yaw

    def way(self, t):
        return float(np.clip((t - self.t0) * self.v, 0., self.S[-1]))

    def place(self, t):
        p, a = self.at(self.way(t))
        return p[0] * self.s, p[1] * self.s, a

    def joints(self, t):
        w = self.way(t)
        (x, z), yaw = self.at(w)
        u = (t - self.t0) / self.cycle
        step = self.v * self.cycle
        n = self.n
        feet = []

        def side_vec(a):
            return np.array((cos(a), -sin(a)))

        def ahead(a):
            return np.array((sin(a), cos(a)))

        def roll(c):
            return np.array((ANKLE * sin(c) + BALL * (1. - cos(c)), ANKLE * cos(c) + BALL * sin(c)))

        for i, s in enumerate((-1, 1)):
            ph = (u + .5 * i) % 1.
            k = u + .5 * i - ph

            def stand(m):
                land = (m - .5 * i) * step + .24 * self.duty * step
                q, a = self.at(np.clip(land + .028 * step, 0., self.S[-1]))
                return q + s * .055 * side_vec(a), a

            a0, y0 = stand(k)
            b0, y1 = stand(k + 1)
            if ph < self.duty:
                a = y0
                pitch = .95 * float(smooth((ph / self.duty - .35) / .75))
                on, h = roll(pitch)
                q = a0 + on * ahead(a)
            else:
                m = (ph - self.duty) / (1. - self.duty)
                c0 = .95 * float(smooth(.65 / .75))
                on, up = roll(c0)
                r1 = (.24 * self.duty + .028) * step
                r0 = r1 - self.duty * step + on
                A = (1. - self.duty) * step
                e = (r0 * (1 - 3 * m * m + 2 * m ** 3) + r1 * (3 * m * m - 2 * m ** 3)
                     - A * (.5 * (m - 2 * m * m + m ** 3) + .7 * (m ** 3 - m * m)) + A * m - r0) / (r1 + A - r0)
                q = a0 + on * ahead(y0) + (b0 - a0 - on * ahead(y0)) * e
                a = y0 + ((y1 - y0 + pi) % tau - pi) * e
                h = ANKLE + (up - ANKLE) * (1. - float(smooth(m))) + .34 * sin(pi * m) ** 1.5 * (1.25 - .75 * m)
                pitch = c0 + .45 * sin(pi * m) ** 2 - c0 * float(smooth(m * 1.1))
            d = q - (x, z)
            c, s_ = cos(yaw), sin(yaw)
            feet.append(foot(d[0] * c - d[1] * s_, d[0] * s_ + d[1] * c, a - yaw, pitch, y=h, pole=(s * .10, .15, 1)))
        b = tau * 2 * u
        bob = -.018 * cos(b - 2 * pi * self.duty)
        tw = sin(tau * (u - .10))
        p = person((.012 * tw, .862 + bob, 0), (.10, .13 * tw, .03 * tw),
                   (.10 + .02 * n(t, 1), -.26 * tw, -.03 * tw), feet=feet)
        h_ = self.look(t)
        p['head'] = np.array((h_[0] - .16, h_[1] + .12 * tw, 0.))
        for i, s_ in enumerate('RL'):
            m = .5 + .5 * tw * (1 if i == 0 else -1)
            a, b_ = armset('pump_b', s_), armset('pump_f', s_)
            g = a + (b_ - a) * m
            if self.arms[i] is not None:
                g = armset(self.arms[i], s_).copy()
                g[2] += .05 * (2 * m - 1)
            p['arms'][i] = g
        return solve(p, (x, z, yaw))


def sole_height_range(floor, x, z, yaw, scale=1.):
    """Minimum and maximum ground height under a shoe footprint whose ankle sits at `(x, z)`."""
    pts = np.array([(l, q) for l in (-.045, .045) for q in np.arange(-.09, .23, .035)]) * scale
    h = np.asarray(floor(x + pts[:, 0] * cos(yaw) + pts[:, 1] * sin(yaw),
                         z - pts[:, 0] * sin(yaw) + pts[:, 1] * cos(yaw)), float)
    return float(h.min()), float(h.max())


class OnGround:
    """Adapt any walker to uneven ground `floor(x, z)`, avoiding footholds straddling steps."""

    def __init__(self, mover, first, last, floor=None):
        self.m = mover
        self.s = mover.s
        self.lines = mover.lines
        self.voice = mover.voice
        self.place = mover.place
        self.floor = floor or (lambda x, z: np.zeros_like(np.asarray(x, float)))
        ts = np.arange(first, last + .02, 1. / 30.)
        s = self.s
        J = [mover.joints(t) for t in ts]
        self.keys = {}
        for side in 'RL':
            p = np.array([j['ankle' + side][:3, 3] for j in J]) * s
            yaw = np.array([np.arctan2(j['ankle' + side][0, 2], j['ankle' + side][2, 2]) for j in J])
            still = np.r_[norm(np.diff(p[:, (0, 2)], axis=0), axis=1) * 30. < .22, True] & (p[:, 1] < p[:, 1].min() + .035)
            K = []
            i = 0
            while i < len(ts):
                if not still[i]:
                    i += 1
                    continue
                k = i
                while k + 1 < len(ts) and still[k + 1]:
                    k += 1
                x, z = float(p[i:k + 1, 0].mean()), float(p[i:k + 1, 2].mean())
                y = float(yaw[(i + k) // 2])
                best = 0.
                for d in sorted(np.arange(-.32, .33, .02), key=abs):
                    lo, hi = sole_height_range(self.floor, x + d * sin(y), z + d * cos(y), y, s)
                    if hi - lo < .012:
                        best = float(d)
                        break
                h = sole_height_range(self.floor, x + best * sin(y), z + best * cos(y), y, s)[1]
                K.append((float(ts[i]), float(ts[k]), np.array((best * sin(y), h, best * cos(y)))))
                i = k + 1
            self.keys[side] = K
        self.flat = all(abs(v).max() < 1e-6 for K in self.keys.values() for _, _, v in K)
        if self.flat:
            return
        g = np.exp(-.5 * (np.arange(-15, 16) / 6.) ** 2)
        g /= g.sum()

        def soft(v):
            return np.convolve(np.pad(v, 15, mode='edge'), g, 'valid')

        d = {q: np.array([self.shift(q, t) for t in ts]) / s for q in 'RL'}
        self.ts = ts
        B = np.column_stack([soft(.5 * (d['R'][:, k] + d['L'][:, k])) for k in range(3)])
        low = np.zeros(len(ts))
        for q in 'RL':
            h_pos = np.array([j['thigh' + q][:3, 3] for j in J])
            a_pos = np.array([j['ankle' + q][:3, 3] for j in J])
            v = h_pos + B - a_pos - d[q]
            reach = np.maximum(STRAIGHT, norm(h_pos - a_pos, axis=1))
            low = np.maximum(low, v[:, 1] - np.sqrt(np.maximum(reach ** 2 - v[:, 0] ** 2 - v[:, 2] ** 2, .25)))
        B[:, 1] -= soft(np.array([low[max(0, i - 5):i + 6].max() for i in range(len(low))]))
        self.body = B

    def shift(self, side, t):
        K = self.keys[side]
        if not K:
            return np.zeros(3)
        n = next((i for i, k in enumerate(K) if t <= k[1]), len(K) - 1)
        a, b, v = K[n]
        if n == 0 or t >= a:
            return v
        return K[n - 1][2] + (v - K[n - 1][2]) * float(smooth((t - K[n - 1][1]) / max(a - K[n - 1][1], .05)))

    def joints(self, t):
        j = self.m.joints(t)
        if self.flat:
            return j
        d = {q: self.shift(q, t) / self.s for q in 'RL'}
        up = np.array([np.interp(t, self.ts, self.body[:, k]) for k in range(3)])
        if max(abs(v).max() for v in d.values()) < 1e-6:
            return j
        j = {k: v.copy() for k, v in j.items()}
        for k in j:
            if j[k].ndim > 1:
                j[k][:3, 3] += up
        for side in 'RL':
            a = j['ankle' + side]
            at = a[:3, 3] - up + d[side]
            base = j['thigh' + side][:3, 3]
            knee = j['knee' + side][:3, 3]
            l = unit(a[:3, 3] - base)
            pole = knee - base
            pole = pole - l * (pole @ l)
            pole = unit(pole + .03 * j['root'][:3, 2])
            knee, end = two_bone(base, at, THIGH, SHIN, pole)
            limb(j, side, ('thigh', 'shin', 'hip', 'knee'), base, knee, end, ref_x=j['root'][:3, 0])
            toe = j['toe' + side][:3, 3] - a[:3, 3]
            a[:3, 3] = end
            j['toe' + side][:3, 3] = end + toe
        return j


class Linked:
    """Walker whose hand tracks an external `(x, y, z)` target callable (e.g. holding hands)."""

    def __init__(self, mover, side, target, name='linked', *, offset=None):
        self.m = mover
        self.side = side
        self.target = target
        self.arm = armset(name, side)
        self.front = name == 'linked'
        self.held = name == 'taken'
        self.offset = offset
        self.lines = mover.lines
        self.voice = mover.voice
        self.place = mover.place
        self.s = mover.s

    def joints(self, t):
        j = self.m.joints(t)
        T = j['thoracic']
        a = self.arm.copy()
        if self.offset is not None:
            point = np.asarray(self.target(t), float) / self.s
            a[:3] = T[:3, :3].T @ (point - T[:3, 3]) - hand_frame(a) @ self.offset
            set_arm(j, self.side, a)
            if not norm((j['hand'+self.side] @ (*self.offset, 1.))[:3]-point) < 1e-5:
                raise ValueError(f'Unreachable {self.side} hand contact at {t:g} s')
            if norm(clear_arm_point(point, j, self.side, 1 if self.side == 'L' else -1, pad=.025)-point) > .003:
                raise ValueError(f'Hand contact inside body at {t:g} s')
            return j
        H = np.column_stack((np.cross(unit(a[6:9]), unit(a[3:6])), unit(a[6:9]), unit(a[3:6])))
        a[:3] = T[:3, :3].T @ (np.asarray(self.target(t), float) / self.s - T[:3, 3]) - H @ (0., -.03, .075)
        if self.front:
            d = a[2] - .02
            a[2] = .02 + .5 * (d + (d * d + .004) ** .5)
        a[:3] = off_shoulder(a, 1 if self.side == 'L' else -1, .27)
        if self.held:
            s_x = .184 if self.side == 'L' else -.184
            w = float(smooth((a[2] + .40) / .22) * smooth((.74 - norm(a[:3] - (s_x, .25, 0.))) / .12))
            a = mix_arm(get_arm(j, self.side), a, w)
        set_arm(j, self.side, a)
        return j


class Still:
    """Place a standing, seated or crouching `Act` at fixed world `(x, z, yaw)`."""

    def __init__(self, act, x=0., z=0., yaw=0., scale=1., y=0.):
        self.act = act
        self.at = (x / scale, z / scale, yaw)
        self.s = scale
        self.y = y
        self.lines = act.lines
        self.voice = act.voice

    def place(self, t):
        return self.at[0] * self.s, self.at[1] * self.s, self.at[2]

    def joints(self, t):
        return solve(self.act.pose(t), self.at)


def elbow_room(positions, lo, hi, *, gap=0.70):
    """Space neighbours along a bench `[lo, hi]` by at least `gap` metres without passing either end.

    `positions` is a sequence of 1D coordinates along the bench. Returns `(kept_indices, coords)`
    ordered along the bench; excess occupants beyond `int((hi - lo) / gap + 1.001)` are omitted.
    """
    lo, hi, gap = float(lo), float(hi), float(gap)
    order = sorted(range(len(positions)), key=lambda i: float(positions[i]))
    fit = max(0, int((hi - lo) / max(gap, 1e-6) + 1.001))
    kept = order[:fit]
    if not kept:
        return [], []
    x = [float(np.clip(positions[i], lo, hi)) for i in kept]
    for i in range(1, len(x)):
        x[i] = max(x[i], x[i - 1] + gap)
    x[-1] = min(x[-1], hi)
    for i in range(len(x) - 1, 0, -1):
        x[i - 1] = min(x[i - 1], x[i] - gap)
    return kept, x


def space_bench_seats(occupants, seats, *, gap=0.70, row_tol=0.06, seat_step=0.70, update=True):
    """Move seated neighbours along shared bench spans to at least `gap` metres apart without passing bench ends.

    `occupants` is an iterable of `Still` movers or `(x, z, item)` tuples.
    `seats` is an iterable of `(x, z)` or `(row_key, x, z)` bench seat positions.
    Returns `(kept, dropped)` where `kept` lists `(x, z, item)` (or updated `Still` movers) and
    `dropped` lists any occupants that did not fit on their bench span.
    """
    seat_rows = {}
    for s in seats:
        if len(s) == 3:
            rk, sx, sz = s
        else:
            rk, (sx, sz) = '', s
        seat_rows.setdefault(rk, []).append((float(sx), float(sz)))

    rows = {}
    passthrough = []
    for occ in occupants:
        if isinstance(occ, Still):
            ox, oz, _ = occ.place(0.)
            rk, item = '', occ
        elif len(occ) == 4:
            rk, ox, oz, item = occ
        else:
            ox, oz, item = occ
            rk = ''
        cand = sorted(sx for sx, sz in seat_rows.get(rk, ()) if abs(sz - oz) < row_tol)
        if not cand:
            passthrough.append((ox, oz, item))
            continue
        lo = hi = min(cand, key=lambda v: abs(v - ox))
        for v in cand:
            if 0. < v - hi < seat_step:
                hi = v
        for v in reversed(cand):
            if 0. < lo - v < seat_step:
                lo = v
        rows.setdefault((rk, round(oz, 1), round(lo, 2), round(hi, 2)), []).append((float(ox), float(oz), item))

    kept = list(passthrough)
    dropped = []
    for (_, _, lo, hi), group in rows.items():
        idx, coords = elbow_room([g[0] for g in group], lo, hi, gap=gap)
        idx_set = set(idx)
        for new_x, k in zip(coords, idx):
            _, oz, item = group[k]
            if update and isinstance(item, Still):
                item.at = (new_x / item.s, oz / item.s, item.at[2])
            kept.append((new_x, oz, item))
        for k, (_, _, item) in enumerate(group):
            if k not in idx_set:
                dropped.append(item)
    return kept, dropped
