# SPDX-License-Identifier: MIT
"""Seekable acting layers on solver poses. Seconds, metres, radians, +Y up, +Z forward."""
from dataclasses import replace
from math import isfinite

import numpy as np
from numpy.linalg import norm

from .gait import ease, positive
from .rig import Pose, Y, align, matrix, rotation, rx, rz, two_bone


class ActingWalk:
    """Apply layer(pose, seconds) functions in order to a fresh Walk sample."""

    def __init__(self, walk, *layers):
        self.walk = walk
        self.layers = layers
        self.fps, self.end = walk.fps, walk.end
        self.steps = getattr(walk, 'steps', walk)
        self.breaks = getattr(walk, 'breaks', ())

    def pose(self, frame: float) -> Pose:
        if not isfinite(frame):
            raise ValueError('Expected a finite frame')
        frame = min(self.end, max(0., frame))
        pose = self.walk.pose(frame)
        for layer in self.layers:
            pose = layer(pose, frame / self.fps)
        return pose


def _sign(side):
    if side not in ('L', 'R'):
        raise ValueError('Choose L or R')
    return 1 if side == 'L' else -1


def _weight(t, window):
    a, b, c, d = window
    if not all(map(isfinite, (t, a, b, c, d))) or not a < b <= c < d:
        raise ValueError('Expected start < arrival <= release < end in seconds')
    return ease((t-a)/(b-a)) * ease((d-t)/(d-c))


def _edit(pose):
    # Replace whole joint matrices. Never mutate the input or cached walk samples.
    return replace(pose, joints=pose.joints.copy(), fingers=pose.fingers.copy(),
                   targets=pose.targets.copy(), feet=pose.feet.copy())


def _unit(v):
    length = norm(v)
    if length < 1e-9 or not isfinite(length):
        raise ValueError('Expected distinct, finite joint positions')
    return v / length


def _point(j, name):
    return j[name][:3, 3]


def _move(p, transform, sides, spine=()):
    j = p.joints
    for name in spine:
        j[name] = transform @ j[name]
    for side in sides:
        for bone in ('upper', 'forearm', 'shoulder', 'elbow', 'wrist', 'hand'):
            j[bone+side] = transform @ j[bone+side]
        _move_hand(p, side, transform)
    if p.carry is not None and len(sides) == 2:
        p.carry = transform @ p.carry


def _move_hand(p, side, transform):
    for name, frame in p.fingers.items():
        if name.startswith('hand'+side+'_'):
            p.fingers[name] = transform @ frame
    i = 2 + 'RL'.index(side)
    p.targets[i] = (transform @ (*p.targets[i], 1.))[:3]


def _pivot(j, name, turn):
    origin = _point(j, name)
    axes = j['root'][:3, :3]
    r = axes @ turn @ axes.T
    return matrix(origin - r @ origin, r)


def speech_reaction(pose, seconds, *, accent, yaw, nod=.12, side='R',
                    gesture=.34, tempo=1., chest_delay=.12, hand_delay=.22):
    """Add a glance, nod and trailing arm beat. Accent is the nod peak.

    Use separate accents per speaker/listener. Set gesture=0 for a listening
    pose or occupied hands. The original breathing and stride keep playing.
    """
    sign = _sign(side)
    if tempo <= 0 or not all(map(isfinite, (seconds, accent, yaw, nod, gesture,
                                           tempo, chest_delay, hand_delay))):
        raise ValueError('Expected finite timing and angles and positive tempo')
    t = (seconds-accent)*tempo
    look = _weight(t, (-.68, -.09, .09, .86))
    dip = _weight(t, (-.29, 0., .01, .36)) - .31*_weight(t, (.09, .37, .39, .76))
    body = _weight(t-chest_delay, (-.58, -.02, .06, .96))
    lift = _weight(t-hand_delay, (-.53, -.11, -.08, .62))
    bend = _weight(t-hand_delay, (-.43, .02, .05, .89))
    if not (look or dip or body or gesture*(lift+bend)):
        return pose
    p = _edit(pose)
    j = p.joints
    _move(p, _pivot(j, 'thoracic', rotation(.18*nod*body, .24*yaw*body, 0.)),
          'RL', ('thoracic', 'cervical', 'head'))
    turn = rotation(.5*nod*dip, .38*yaw*look, -.04*yaw*look)
    _move(p, _pivot(j, 'cervical', turn), '', ('cervical', 'head'))
    _move(p, _pivot(j, 'head', turn), '', ('head',))
    if gesture and (lift or bend):
        _move(p, _pivot(j, 'upper'+side, rx(-.48*gesture*lift) @ rz(sign*.24*gesture*lift)), side)
        delta = _pivot(j, 'forearm'+side, rx(-gesture*bend))
        for bone in ('forearm', 'wrist', 'hand'):
            j[bone+side] = delta @ j[bone+side]
        _move_hand(p, side, delta)
    return p


def _aim(frame, start, direction):
    # Transport the sampled roll. A nearly straight elbow has no stable hinge normal.
    r = frame[:3, :3]
    return matrix(start, r @ align(Y, r.T @ direction))


def _arm(pose, side, upper, lower, weight, releasing):
    j = pose.joints
    a, b, c = (_point(j, n+side) for n in ('upper', 'forearm', 'wrist'))
    # Lead with the forearm going out. On release the elbow settles first.
    lag = weight*(1.-weight)
    u = weight - (.48 if releasing else .18)*lag
    v = weight + (.22 if releasing else .40)*lag
    elbow = a + norm(b-a)*_unit((1-u)*_unit(b-a) + u*_unit(upper))
    wrist = elbow + norm(c-b)*_unit((1-v)*_unit(c-b) + v*_unit(lower))
    p = _edit(pose)
    out = p.joints
    out['upper'+side] = _aim(j['upper'+side], a, elbow-a)
    out['forearm'+side] = _aim(j['forearm'+side], elbow, wrist-elbow)
    out['elbow'+side] = matrix(elbow, j['elbow'+side][:3, :3])
    r = out['forearm'+side][:3, :3] @ j['forearm'+side][:3, :3].T
    delta = matrix(wrist - r @ c, r)
    for bone in ('wrist', 'hand'):
        out[bone+side] = delta @ j[bone+side]
    _move_hand(p, side, delta)
    return p


def palm_point(pose, side):
    """Glove centre proxy on the forearm axis, 6 cm beyond the wrist."""
    _sign(side)
    j = pose.joints
    wrist = _point(j, 'wrist'+side)
    return wrist + .06*_unit(wrist-_point(j, 'forearm'+side))


def _reach(pose, side, goal, pole, weight, releasing):
    j = pose.joints
    a, b, c = (_point(j, n+side) for n in ('upper', 'forearm', 'wrist'))
    elbow, tip = two_bone(a, goal, norm(b-a), norm(c-b)+.06,
                          j['root'][:3, :3] @ pole, soft_k=.001)
    return _arm(pose, side, elbow-a, tip-elbow, weight, releasing)


def sleeve_reach(pose, seconds, partner, *, side, window, offset=(0., 0., 0.),
                 radius=.105, along=.16):
    """Reach for the opposite sleeve. Window is (start, arrival, release, end).

    Offset translates the partner into the reaching walk's coordinates. Radius
    combines sleeve and glove radii. Along is the forearm fraction from elbow.
    Stage the sleeve beside or in front of the shoulder. A trailing partner
    can force the elbow behind the back. Unreachable targets saturate at extension.
    """
    sign = _sign(side)
    w = _weight(seconds, window)
    shift = np.asarray(offset, dtype=float)
    if (shift.shape != (3,) or not np.isfinite(shift).all() or not 0 <= along <= 1
            or not isfinite(radius) or radius < 0):
        raise ValueError('Invalid sleeve offset, radius or forearm fraction')
    if not w:
        return pose
    other = 'R' if sign == 1 else 'L'
    j = partner.joints
    elbow = _point(j, 'forearm'+other)
    fore = _point(j, 'wrist'+other)-elbow
    axis = _unit(fore)
    outside = j['root'][:3, :3] @ (-sign, -.55, 0.)
    normal = outside - axis*(axis @ outside)
    if norm(normal) < 1e-6:
        normal = j['root'][:3, 2]
    goal = shift + elbow + along*fore + radius*_unit(normal)
    # Keep the pole clear of the aim axis as the sleeve swings back.
    local = pose.joints['root'][:3, :3].T @ (goal-_point(pose.joints, 'upper'+side))
    back = .55 + positive(-local[2] / max(.1, -local[1]) - .25, .12)
    return _reach(pose, side, goal, (.35*sign, -1., -back), w, seconds > window[2])


def arm_in_arm(pose, seconds, partner, *, side, window, offset=(0., 0., 0.), thread=.65):
    """Return (supporter, partner) with the supporter's forearm threaded from below.

    For parallel +Z walks place the partner at offset=(.66, 0., .02) for
    side='L', or (-.66, 0., .02) for 'R'. Apply that translation separately
    when staging the returned partner. Use matching speeds and close strides.
    Thread is the fraction from supporting elbow to palm inside the crook.
    The partner opens first and relaxes last. Check clearance if restaging.
    """
    sign = _sign(side)
    a, b, c, d = window
    weight = _weight(seconds, window)
    shift = np.asarray(offset, dtype=float)
    if shift.shape != (3,) or not np.isfinite(shift).all() or not 0 < thread < 1:
        raise ValueError('Expected a finite partner offset and a thread fraction in (0, 1)')
    if not weight:
        return pose, partner
    offer = _weight(seconds, (a, a+.6*(b-a), c+.4*(d-c), d))
    other = 'R' if sign == 1 else 'L'
    axes = partner.joints['root'][:3, :3]
    upper = axes @ (-.81*sign, -.50, .33)
    lower = axes @ (.55*sign, -.40, .77)
    # Swing the offered glove out of the threading hand's path before closing.
    opening = 4*weight*(1-weight)
    offered = _arm(partner, other, upper + opening*.25*axes[:, 2],
                   lower + opening*(axes @ (-.8*sign, .1, .2)), offer, seconds > c)

    # Aim through the interior of the fully open crook, even during entry.
    # This avoids chasing a collapsing triangle as the partners let go.
    shoulder = _point(partner.joints, 'upper'+other)
    elbow = _point(partner.joints, 'elbow'+other)
    bend = shoulder + norm(elbow-shoulder)*_unit(upper)
    glove = bend + norm(palm_point(partner, other)-elbow)*_unit(lower)
    through = shift + .33*shoulder + .37*bend + .30*glove

    start = _point(pose.joints, 'upper'+side)
    joint = _point(pose.joints, 'elbow'+side)
    length = norm(palm_point(pose, side)-joint)
    pole = pose.joints['root'][:3, :3] @ (0., -1., -.42)
    joint, hit = two_bone(start, through, norm(joint-start), thread*length, pole)
    linked = _arm(pose, side, joint-start, hit-joint, weight, seconds > c)
    return linked, offered


def brush_lapel(pose, seconds, *, side, window, depth=.18):
    """Brush down and outward across the same-side lapel. Depth is from thoracic."""
    sign = _sign(side)
    w = _weight(seconds, window)
    if window[1] == window[2] or not isfinite(depth) or depth <= 0:
        raise ValueError('Give the brush stroke time and positive coat depth')
    if not w:
        return pose
    stroke = ease((seconds-window[1])/(window[2]-window[1]))
    goal = pose.joints['thoracic'] @ (sign*(.08+.06*stroke), .22-.11*stroke,
                                     depth+.4*w*(1-w), 1.)
    return _reach(pose, side, goal[:3], (.42*sign, -1., .08), w, seconds > window[2])


def slip_recovery(pose, seconds, *, side, onset, slide=.11, drop=.055, duration=1.35):
    """Skid one foot forward, sink onto bent knees and counterbalance with both arms.

    Schedule onset on the leading foot's stance. The other foot keeps the
    original path. Apply any sleeve constraint after this layer.
    """
    sign = _sign(side)
    if (not all(map(isfinite, (seconds, onset, slide, drop, duration))) or
            duration <= 0 or slide < 0 or drop < 0):
        raise ValueError('Invalid slip timing or displacement')
    t = (seconds-onset)/duration
    if not 0 < t < 1:
        return pose
    skid = _weight(t, (0., .20, .40, .79))
    sink = _weight(t, (0., .26, .33, .83))
    sway = sink - .28*_weight(t, (.34, .69, .71, 1.))
    arms = _weight(t, (.035, .29, .37, .96))
    p = _edit(pose)
    j = p.joints
    shift = slide*skid*j['root'][:3, 2]
    dy = drop*sink
    legs = []
    for i, leg in enumerate('RL'):
        hip, knee, ankle = (_point(j, bone+leg) for bone in ('thigh', 'shin', 'ankle'))
        a, b = norm(knee-hip), norm(ankle-knee)
        delta = shift if side == leg else np.zeros(3)
        # Lower the pelvis further if the moving ankle would pull the other foot loose.
        x, y, z = hip-ankle-delta
        reach = (a+b)**2-x*x-z*z
        if reach <= 0:
            raise ValueError('Slide exceeds leg reach')
        dy = max(dy, y-np.sqrt(reach))
        axis = _unit(ankle-hip)
        pole = knee-hip - axis*(axis @ (knee-hip))
        legs.append((leg, hip, ankle+delta, a, b, pole))
        p.feet[i] += delta
        p.targets[i] += delta
        for bone in ('ankle', 'toe'):
            j[bone+leg] = matrix(delta) @ j[bone+leg]
    for leg, hip, ankle, a, b, pole in legs:
        base = hip-dy*Y
        if base[1] <= ankle[1] or norm(ankle-base) <= abs(a-b):
            raise ValueError('Drop exceeds leg reach')
        knee, _ = two_bone(base, ankle, a, b, pole, soft_k=1e-10)
        j['thigh'+leg] = _aim(j['thigh'+leg], base, knee-base)
        j['shin'+leg] = _aim(j['shin'+leg], knee, ankle-knee)
        j['hip'+leg] = matrix(base)
        j['knee'+leg] = matrix(knee)
    _move(p, matrix(-dy*Y), 'RL', ('hips', 'lumbar', 'thoracic', 'cervical', 'head'))
    _move(p, _pivot(j, 'lumbar', rotation(-.15*sway, 0., .13*sign*sway)),
          'RL', ('lumbar', 'thoracic', 'cervical', 'head'))
    for arm in 'RL':
        turn = rx((-.61 if arm != side else .29)*arms) @ rz(.48*_sign(arm)*arms)
        _move(p, _pivot(j, 'upper'+arm, turn), arm)
    return p
