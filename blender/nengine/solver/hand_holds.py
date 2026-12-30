# SPDX-License-Identifier: GPL-3.0-or-later
"""Hand grips, wrist alignment, smooth hand-overs and level-holding built on `fit_grasp` and `person_grip`.

A prop's grip frame puts +Y along the prop axis (up in a glass, along a rod or handle),
+Z out of the palm, and its origin at the contact centre.
"""
from math import atan2, cos, hypot, pi, radians, sin

from mathutils import Matrix, Quaternion
import numpy as np

from ..engine.characters.hand_grasp import fitVesselHold
from ..engine.characters.hand_poses import HAND_POSES
from ..engine.characters.sip_plan import sipPlan
from ..engine.js import Obj, undefined
from .gait import SCALE
from .grasp_profiles import fit_grasp
from .person import Person
from .person_grip import Grip, PersonHand, close
from .posture import get_arm, mix_arm, set_arm, smooth, unit
from .rig import rotation, ry

OUT = np.array((0., -1., 0.))
_TURNS = np.linspace(-1.2, 1.2, 241)
EYE = np.array((0., .553, .10))
LIPS = np.array((0., .470, .125))
MOUTH = LIPS - np.array((0., .015, 0.))
# Head-local mouth position matching neutral posture.solve() where head = thoracic + (0, 0.478, 0.008).
MOUTH_IN_HEAD = MOUTH - np.array((0., .478, .008))
# Vessel sip geometry: (rim height above grip centre m, rim radius m, capacity ml, default fluid).
SIP_VESSELS = {
    'glass': (.045, .029, 100., 'tea'),
    'cup': (.057, .041, 220., 'coffee'),
    'rim': (.057, .041, 220., 'coffee'),
}
MAX_SIP_LEAN = radians(41.0)


def grip_frame(center, axis_y, normal_z):
    """Build a right-handed 4x4 grip frame with +Y along `axis_y` and +Z near `normal_z`."""
    y = unit(np.asarray(axis_y, float))
    z = np.asarray(normal_z, float)
    z = unit(z - (z @ y) * y)
    m = np.eye(4)
    m[:3, 0], m[:3, 1], m[:3, 2], m[:3, 3] = np.cross(y, z), y, z, np.asarray(center, float)
    return m


def _tube_mesh(a, b, r, n=14):
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = b - a
    axis = unit(d)
    ref = np.array((1., 0., 0.)) if abs(axis[0]) < .9 else np.array((0., 1., 0.))
    u = unit(np.cross(axis, ref))
    v = np.cross(axis, u)
    ang = np.linspace(0., 2. * np.pi, n, endpoint=False)
    ring = np.outer(np.cos(ang), u) + np.outer(np.sin(ang), v)
    pts = np.vstack((a + r * ring, b + r * ring, a, b))
    faces = []
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j))
        faces.append((i, n + j, n + i))
        faces.append((2 * n, j, i))
        faces.append((2 * n + 1, n + i, n + j))
    return pts, np.array(faces, int)


def _box_mesh(size, center=(0., 0., 0.)):
    hx, hy, hz = np.asarray(size, float) / 2.
    c = np.asarray(center, float)
    pts = c + np.array([
        (-hx, -hy, -hz), (hx, -hy, -hz), (hx, hy, -hz), (-hx, hy, -hz),
        (-hx, -hy, hz), (hx, -hy, hz), (hx, hy, hz), (-hx, hy, hz),
    ])
    faces = np.array([
        (0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7),
        (0, 1, 5), (0, 5, 4), (2, 3, 7), (2, 7, 6),
        (1, 2, 6), (1, 6, 5), (3, 0, 4), (3, 4, 7),
    ], int)
    return pts, faces


def _vessel_grasp(hold, radius):
    f = fitVesselHold(Obj(hold=hold, radius=float(radius), scale=SCALE))
    return np.array(f.shape.joints, float), np.array(list(f.object.center), float) * SCALE, np.array(list(f.object.axis), float)


def _mirror_place(place):
    m = place.copy()
    mir = np.diag((-1., 1., 1.))
    m[:3, :3] = mir @ m[:3, :3] @ mir
    m[0, 3] *= -1.
    return m


def fit_bar_grip(hand: PersonHand, radius=0.015, *, length=0.30, parts=None):
    """Close `hand` around a cylindrical rod, handle or rail of `radius` (metres)."""
    g = fit_grasp(None, geometry='cylinder', diameter=max(2. * float(radius), .014), length=float(length))
    place = grip_frame(g.center, g.axis, OUT)
    if hand.side == 'L':
        place = _mirror_place(place)
    geom = parts if parts is not None else [_tube_mesh((0., -.09, 0.), (0., .09, 0.), float(radius))]
    return close(hand, np.array(g.angles, float), place, geom)


def fit_sheet_grip(hand: PersonHand, thickness=0.006, *, profile=22, parts=None):
    """Close `hand` on a thin sheet, book or board edge of `thickness` (metres)."""
    g = fit_grasp(profile, thickness=float(thickness))
    place = grip_frame(g.center, OUT, np.array((0., 0., 1.)))
    if hand.side == 'L':
        place = _mirror_place(place)
    geom = parts if parts is not None else [_box_mesh((.20, .16, float(thickness)), (0., .05, 0.))]
    return close(hand, np.array(g.angles, float), place, geom,
                 active='0123', palm=float(thickness) > .02, wrap=False)


def fit_vessel_grip(hand: PersonHand, hold='wrap_body', radius=0.036, *, height=0.10, parts=None, offset_y=0.):
    """Close `hand` on a cup or glass using `fitVesselHold` (`wrap_body` or `pinch_rim`)."""
    q, c, axis = _vessel_grasp(hold, radius)
    place = grip_frame(c, axis, OUT)
    if offset_y:
        place[:3, 3] += float(offset_y) * place[:3, 1]
    if hand.side == 'L':
        place = _mirror_place(place)
    geom = parts if parts is not None else [_tube_mesh((0., -.5 * float(height), 0.), (0., .5 * float(height), 0.), float(radius), n=18)]
    if hold == 'pinch_rim':
        return close(hand, q, place, geom, active='012', palm=False, wrap=False)
    return close(hand, q, place, geom)


_BAR_RADII = {
    'stick': .0125, 'rod': .015, 'hose': .015, 'cane': .012,
    'rail': .013, 'lead': .008, 'hook': .007, 'handle': .015, 'pipe': .019,
}


def fit_person_grip(hand_or_person, kind, *, side=None, parts=None, radius=None, thickness=None):
    """Fit a named prop grip (`cup`, `rim`, `glass`, `phone`, `tray`, `sheet`, `board`, or bar kinds)."""
    if isinstance(hand_or_person, Person):
        hand = PersonHand(hand_or_person, side or 'R')
    else:
        hand = hand_or_person
    if kind == 'glass':
        return fit_vessel_grip(hand, 'pinch_rim', radius or .026, height=.085, parts=parts, offset_y=-.024)
    if kind == 'rim':
        return fit_vessel_grip(hand, 'pinch_rim', radius or .034, height=.11, parts=parts)
    if kind == 'cup':
        return fit_vessel_grip(hand, 'wrap_body', radius or .036, height=.10, parts=parts)
    if kind == 'phone':
        s, c = sin(radians(22)), cos(radians(22))
        place = np.eye(4)
        place[:3, 0], place[:3, 1], place[:3, 2] = (s, 0, -c), (c, 0, s), (0, -1, 0)
        place[:3, 3] = np.array(HAND_POSES.phone_hold.contact, float) * SCALE
        if hand.side == 'L':
            place = _mirror_place(place)
        geom = parts if parts is not None else [_box_mesh((.072, .148, .009))]
        return close(hand, np.array(HAND_POSES.phone_hold.joints, float), place, geom, wrap=False)
    if kind == 'tray':
        place = grip_frame((0., -.03, .085), OUT, (0., 0., 1.))
        if hand.side == 'L':
            place = _mirror_place(place)
        geom = parts if parts is not None else [_tube_mesh((0., 0., 0.), (0., .15, 0.), .17, n=24)]
        return close(hand, np.array(HAND_POSES.palm_open.joints, float), place, geom, wrap=False)
    if kind == 'sheet':
        return fit_sheet_grip(hand, thickness or .006, profile=22, parts=parts)
    if kind == 'board':
        return fit_sheet_grip(hand, thickness or .028, profile=18, parts=parts)
    if kind in _BAR_RADII:
        return fit_bar_grip(hand, radius or _BAR_RADII[kind], parts=parts)
    raise ValueError(f'Unknown grip kind: {kind!r}')


def free_turn(target_frame, current_hand, grip_place, *, flip=True, shoulder=None, reach=0.62,
              memory=None, key=None):
    """Find a hand matrix placing `grip_place` onto `target_frame`, spinning about +Y to stay near `current_hand`.

    When `shoulder` is given, prefers spin angles keeping the wrist inside `reach`.
    When `memory` (a dict) is given, preserves the previous end-for-end polarity at `memory[key]`.
    """
    back = np.linalg.inv(grip_place)
    best = None
    last = memory.get(key) if memory is not None else None
    for e in (1., -1.) if flip else (1.,):
        R = target_frame[:3, :3] @ np.diag((1., e, e))
        A = R.T @ current_hand[:3, :3] @ grip_place[:3, :3]
        a = float(np.arctan2(A[0, 2] - A[2, 0], A[0, 0] + A[2, 2]))
        if shoulder is not None:
            v = back[:3, 3]
            ca, sa = np.cos(a + _TURNS), np.sin(a + _TURNS)
            w = np.stack([ca * v[0] + sa * v[2], np.full(len(_TURNS), v[1]),
                          ca * v[2] - sa * v[0]], 1) @ R.T + target_frame[:3, 3]
            cost = _TURNS ** 2 * .5 + 40. * np.maximum(np.linalg.norm(w - shoulder, axis=1) - float(reach), 0.)
            a += float(_TURNS[int(np.argmin(cost))])
        m = np.eye(4)
        m[:3, :3] = R @ ry(a)
        m[:3, 3] = target_frame[:3, 3]
        m = m @ back
        score = float(np.trace(m[:3, :3].T @ current_hand[:3, :3]))
        score += 3. if e == last else .3 if (last is None and e > 0.) else 0.
        if best is None or score > best[0]:
            best = (score, m, e)
    if memory is not None:
        memory[key] = best[2]
    return best[1]


def arm_for_grip(grip: Grip, at, axis_y, normal_z=None, *, fingers=(-.45, .1, .88),
                 pole=(.30, -.92, -.25), side='L'):
    """Build a chest-frame arm vector so `grip` places the prop at `at` with axis `axis_y`."""
    s = 1. if side == 'L' else -1.
    at_v = np.asarray(at, float)
    y_v = np.asarray(axis_y, float)
    f_v = unit(np.asarray(fingers, float))
    z_v = np.asarray(normal_z, float) if normal_z is not None else np.cross(f_v, y_v)
    T = grip_frame(at_v, y_v, z_v)
    want = np.eye(4)
    want[:3, 2] = f_v
    b = np.array((.9 * s, 0., .3))
    b = unit(b - (b @ f_v) * f_v)
    want[:3, 1] = b
    want[:3, 0] = np.cross(b, f_v)
    H = free_turn(T, want, grip.place, flip=False) if normal_z is None else T @ np.linalg.inv(grip.place)
    return np.concatenate((H[:3, 3], H[:3, 2], H[:3, 1], unit(pole), grip.angles))


def phone_arm(grip: Grip, at, look_target, *, up=(0., 1., 0.), pole=(.30, -.94, -.1), side='L'):
    """Build a chest-frame arm vector holding a phone at `at` facing `look_target`."""
    n = unit(np.asarray(look_target, float) - np.asarray(at, float))
    u = np.asarray(up, float)
    return arm_for_grip(grip, at, u - (u @ n) * n, n, pole=pole, side=side)


def blend_hand(a, b, w, *, memory=None, key=None):
    """Interpolate two 4x4 hand transforms by `w` in [0, 1], preserving turn side across half-turns."""
    if w <= 0.:
        return a.copy()
    if w >= 1.:
        return b.copy()
    axis, angle = Matrix((b[:3, :3] @ a[:3, :3].T).tolist()).to_quaternion().to_axis_angle()
    axis = np.array(axis, float)
    if angle > pi:
        axis, angle = -axis, 2. * pi - angle
    if memory is not None:
        last = memory.get(key)
        local_axis = a[:3, :3].T @ axis
        if last is not None and angle > 1.9 and float(local_axis @ last) < 0.:
            axis, angle = -axis, 2. * pi - angle
            local_axis = -local_axis
        memory[key] = local_axis
    m = np.eye(4)
    m[:3, :3] = np.array(Quaternion(axis.tolist(), angle * float(w)).to_matrix()) @ a[:3, :3]
    m[:3, 3] = a[:3, 3] * (1. - w) + b[:3, 3] * w
    return m


def approach_hand(a, b, u, *, clearance=0.055, memory=None, key=None):
    """Smooth hand-over trajectory from `a` to grasp `b`: approach open beside the prop, then seat palm-first."""
    if u >= 1.:
        return b.copy()
    if u <= 0.:
        return a.copy()
    off = np.eye(4)
    off[:3, 3] = float(clearance) * b[:3, 1]
    m = blend_hand(a, off @ b, float(smooth(u / .7)), memory=memory, key=key).copy()
    m[:3, 3] -= off[:3, 3] * float(smooth((u - .5) / .5))
    return m


def level_held_frame(chest_frame, prop_frame, *, low_y=0.20, high_y=0.36, low_tilt=0.07, high_tilt=MAX_SIP_LEAN):
    """Clamp the tilt of a held glass or cup near upright unless raised toward the mouth (at most 41 deg)."""
    T = prop_frame.copy()
    high = float((chest_frame[:3, :3].T @ (T[:3, 3] - chest_frame[:3, 3]))[1])
    most = float(np.interp(high, (low_y, high_y), (low_tilt, high_tilt)))
    y = T[:3, 1]
    angle = float(np.arccos(np.clip(y[1], -1., 1.)))
    if angle > most:
        horiz = unit(y * np.array((1., 0., 1.)))
        new_y = cos(most) * np.array((0., 1., 0.)) + sin(most) * horiz
        T[:3, :3] = grip_frame((0., 0., 0.), new_y, T[:3, 2])[:3, :3]
    return T


def head_to(joints, yaw, pitch, weight):
    """Turn cervical (35%) and head (65%) smoothly toward root-local `(yaw, pitch)` by `weight`."""
    if weight <= 0.:
        return
    A = joints['root'][:3, :3]
    h = A.T @ joints['head'][:3, 2]
    c = A.T @ joints['thoracic'][:3, 2]
    chest = atan2(float(c[0]), float(c[2]))
    yaw = float(np.clip(yaw, chest - 1.15, chest + 1.15))
    dy = float(weight) * (yaw - atan2(float(h[0]), float(h[2])))
    dp = float(weight) * (float(np.clip(pitch, -.6, .5)) + float(np.arcsin(np.clip(h[1], -1., 1.))))
    now = atan2(float(h[0]), float(h[2]))
    for bones, share in ((('cervical', 'head'), .35), (('head',), .65)):
        R = A @ rotation(0., now + share * dy, 0.) @ rotation(share * dp, 0., 0.) @ rotation(0., -now, 0.) @ A.T
        o = joints[bones[0]][:3, 3].copy()
        for b in bones:
            joints[b] = joints[b].copy()
            joints[b][:3, 3] = R @ (joints[b][:3, 3] - o) + o
            joints[b][:3, :3] = R @ joints[b][:3, :3]
        now += share * dy


def sip_vessel_frame(joints, side, grip: Grip, *, kind='glass', lean=0.42, clearance=0.005,
                     max_world_lean=MAX_SIP_LEAN, rim_up=None, rim_radius=None,
                     spot=None, mouth_in_head=None):
    """Compute world hand and vessel frames at the mouth: rim stops `clearance` (4-6 mm) ahead of lips, leaning <= 41 deg.

    Returns `(hand_world_4x4, vessel_world_4x4, rim_lip_world, mouth_world)`.
    The vessel's +Y axis always tilts back toward the face (-Z in head space), never away from it.
    """
    up_d, rad_d, _, _ = SIP_VESSELS.get(kind, SIP_VESSELS['glass'])
    up = float(up_d if rim_up is None else rim_up)
    r = float(rad_d if rim_radius is None else rim_radius)
    mouth_h = MOUTH_IN_HEAD if mouth_in_head is None else np.asarray(mouth_in_head, float)
    head = joints['head']
    H_rot = head[:3, :3]

    # Clamp head-local lean so total world tilt never exceeds max_world_lean (default 41 deg).
    use_lean = float(max(0.05, lean))
    y_test = H_rot @ np.array((0., cos(use_lean), -sin(use_lean)))
    if float(np.arccos(np.clip(y_test[1], -1., 1.))) > max_world_lean:
        lo, hi = 0.05, use_lean
        for _ in range(18):
            mid = .5 * (lo + hi)
            yt = H_rot @ np.array((0., cos(mid), -sin(mid)))
            if float(np.arccos(np.clip(yt[1], -1., 1.))) <= max_world_lean:
                lo = mid
            else:
                hi = mid
        use_lean = lo

    # +Y tilts toward -Z (the lips); N points from vessel axis toward the lips along the rim plane.
    Y_h = np.array((0., cos(use_lean), -sin(use_lean)))
    N_h = np.array((0., -sin(use_lean), -cos(use_lean)))
    o_h = mouth_h - up * Y_h - r * N_h + np.array((0., 0., float(clearance)))

    s = 1. if side == 'L' else -1.
    f_h = unit(np.array((-.75 * s, .25, .55)))
    b_h = np.array((.85 * s, .15, .45))
    b_h = unit(b_h - (b_h @ f_h) * f_h)
    want_h = np.eye(4)
    want_h[:3, 0], want_h[:3, 1], want_h[:3, 2] = np.cross(b_h, f_h), b_h, f_h

    place = grip.place if spot is None else grip.place @ np.linalg.inv(spot)
    G_h = grip_frame(o_h, Y_h, np.cross(f_h, Y_h))
    H_h = free_turn(G_h, want_h, place, flip=False)
    hand_w = head @ H_h
    vessel_w = hand_w @ place
    mouth_w = (head @ np.array((*mouth_h, 1.)))[:3]
    rim_lip_w = vessel_w[:3, 3] + up * vessel_w[:3, 1] + r * (H_rot @ N_h)
    return hand_w, vessel_w, rim_lip_w, mouth_w


def plan_sips(sips, *, kind='glass', fill=0.82, sip_ml=None, fluid=None,
              rim_up=None, rim_radius=None, capacity_ml=None):
    """Build per-sip peak tilt schedule using `sipPlan`, bounded to keep world tilt <= 41 deg.

    `sips` is an iterable of `(hand_leaves, rim_at_lips, rim_leaves, hand_down)` times in seconds.
    """
    up_d, rad_d, ml_d, fluid_d = SIP_VESSELS.get(kind, SIP_VESSELS['glass'])
    up = float(up_d if rim_up is None else rim_up)
    r = float(rad_d if rim_radius is None else rim_radius)
    ml = float(ml_d if capacity_ml is None else capacity_ml)
    drink = fluid or fluid_d
    take_ml = float((12. if kind == 'glass' else 16.) if sip_ml is None else sip_ml)
    prof = Obj(yMin=0., yMax=2. * up, rBottom=.8 * r, rTop=r, inner=undefined, capacityMl=undefined)
    level = float(fill)
    plans = []
    for a, b, c, d in sips:
        p = sipPlan(prof, Obj(sips=1, sipMl=take_ml, fillStart=level, maxTilt=1.05, fluid=drink))
        u = np.linspace(.40, .75, 60)
        peak = max((float(p.sample(float(x)).tilt) for x in u), default=.50)
        peak = float(np.clip(peak, .30, .50))
        rest = float(np.clip(level - take_ml / ml, .06, 1.))
        plans.append(dict(
            start=float(a), at_lips=float(b), leave_lips=float(c), end=float(d),
            fill_start=level, fill_end=rest, peak_lean=peak,
        ))
        level = rest
    return plans


def apply_sip(joints, side, grip: Grip, t, plans, *, kind='glass', clearance=0.005,
              max_world_lean=MAX_SIP_LEAN, rim_up=None, rim_radius=None, spot=None,
              mouth_in_head=None):
    """Apply a scheduled sip at time `t` onto `joints` in place, returning the sip blend weight in [0, 1]."""
    rise = lambda x, x0, x1: float(smooth((x - x0) / max(x1 - x0, 1e-3)))
    span = lambda x, x0, x1, x2, x3: rise(x, x0, x1) * (1. - rise(x, x2, x3))
    for p in plans:
        a, b, c, d = p['start'], p['at_lips'], p['leave_lips'], p['end']
        if not a < t < d:
            continue
        w = span(t, a + .25 * (b - a), b, c, c + .75 * (d - c))
        lean = .12 + (p['peak_lean'] - .12) * span(t, b - .15, b + .35 * (c - b), b + .70 * (c - b), c + .12)
        A = joints['root'][:3, :3]
        e = A.T @ joints['thoracic'][:3, 2]
        head_to(joints, atan2(float(e[0]), float(e[2])), -.05 - .22 * lean * w, .85 * w)
        hand_w, _, _, _ = sip_vessel_frame(
            joints, side, grip, kind=kind, lean=lean, clearance=clearance,
            max_world_lean=max_world_lean, rim_up=rim_up, rim_radius=rim_radius,
            spot=spot, mouth_in_head=mouth_in_head,
        )
        T = joints['thoracic']
        R = T[:3, :3].T
        cur = get_arm(joints, side)
        tgt = cur.copy()
        tgt[:3] = R @ (hand_w[:3, 3] - T[:3, 3])
        tgt[3:6], tgt[6:9] = R @ hand_w[:3, 2], R @ hand_w[:3, 1]
        tgt[12:33] = cur[12:33] * (1. - w) + grip.angles * w
        set_arm(joints, side, mix_arm(cur, tgt, w))
        return w
    return 0.


def solve_hands(person, joints, targets, *, previous=None, sides=None, iterations=4, tol=0.0006):
    """Iteratively adjust arms so skinned `Person` wrists reach `targets = {side: (hand_4x4, finger_angles, weight)}`.

    Pass a persistent `sides` dict across frames to keep half-turn hand blends on one side.
    Returns the posed `Person` joint frame array and updates `joints` in place.
    """
    rough = {s: joints['hand' + s].copy() for s in targets}
    aim = {s: approach_hand(rough[s], H, w, memory=sides, key=s) for s, (H, _, w) in targets.items()}
    arms = {s: get_arm(joints, s) for s in targets}
    slip = {s: np.zeros(3) for s in targets}
    weighted = {
        s: (H, np.asarray(q, float), float(smooth((w - .6) / .4)), float(smooth(w / .3)))
        for s, (H, q, w) in targets.items()
    }
    names = person.names
    for _ in range(iterations if weighted else 1):
        for s, (_, q, w_finger, _) in weighted.items():
            R, o = joints['thoracic'][:3, :3], joints['thoracic'][:3, 3]
            a = arms[s].copy()
            a[:3] = R.T @ (aim[s][:3, 3] + slip[s] - o)
            a[3:6], a[6:9] = R.T @ aim[s][:3, 2], R.T @ aim[s][:3, 1]
            a[12:33] = a[12:33] * (1. - w_finger) + q * w_finger
            set_arm(joints, s, a)
        f = person.pose(joints, previous=dict(previous) if previous is not None else None)
        if not weighted:
            break
        off = {s: aim[s][:3, 3] - f[names.index(('left' if s == 'L' else 'right') + '_hand')][:3, 3] for s in weighted}
        if max(float(np.linalg.norm(v)) * weighted[s][3] for s, v in off.items()) < tol:
            break
        for s in weighted:
            slip[s] = slip[s] + off[s] * weighted[s][3]
    f = person.pose(joints, previous=previous)
    for s, side in (('L', 'left'), ('R', 'right')):
        joints['hand' + s] = joints['hand' + s].copy()
        joints['hand' + s][:3, 3] = f[names.index(side + '_hand')][:3, 3]
    return f
