# SPDX-License-Identifier: MIT
"""Classic figure, in metres, with Y up and Z forward."""
from dataclasses import dataclass, field
from math import cos, exp, hypot, sin, sqrt

import numpy as np

from .gait import ANKLE, BALL, HEEL, SCALE, SHIN, THIGH, TOE, clamp, offset, positive

X, Y, Z = np.eye(3)


def rx(a):
    c, s = cos(a), sin(a)
    return np.array(((1, 0, 0), (0, c, -s), (0, s, c)))


def ry(a):
    c, s = cos(a), sin(a)
    return np.array(((c, 0, s), (0, 1, 0), (-s, 0, c)))


def rz(a):
    c, s = cos(a), sin(a)
    return np.array(((c, -s, 0), (s, c, 0), (0, 0, 1)))


def rotation(pitch, yaw, roll):
    return ry(yaw) @ rx(pitch) @ rz(roll)


def cross3(a, b):
    # Fixed-size hot path, no axis or broadcast handling.
    x, y, z = a
    i, j, k = b
    return np.array((y*k-z*j, z*i-x*k, x*j-y*i))


def _norm3(v):
    """Fast Euclidean norm for 3-element vectors (avoids numpy dispatch overhead on hot paths)."""
    return sqrt(float(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]))


def align(axis, direction):
    """Shortest rotation, matching the span and wrist frames in the engine."""
    unit = direction / _norm3(direction)
    x, y, z = cross3(axis, unit)
    w = 1 + float(axis[0] * unit[0] + axis[1] * unit[1] + axis[2] * unit[2])
    if w < 1e-12:
        return rx(np.pi)  # Both active source axes are perpendicular to X.
    cross = np.array(((0, -z, y), (z, 0, -x), (-y, x, 0)))
    return np.eye(3) + (w*cross + cross @ cross) * (2/(w*w+x*x+y*y+z*z))


def two_bone(start, target, a, b, pole, swivel=0, soft_k=0.004):
    """Soft reach and swivel from kinematics/ik_spine_foot.js."""
    delta = target - start
    d = _norm3(delta)
    n = delta/d if d > 1e-9 else -Y
    total = a+b
    soft = soft_k*total
    if d > total-soft:
        d = total - soft*exp(-(d-total+soft)/soft)
    d = clamp(d, abs(a-b)+1e-4*total, total*(1-1e-9))
    pn = float(pole[0]*n[0] + pole[1]*n[1] + pole[2]*n[2])
    u = pole - pn*n
    un = _norm3(u)
    if un < 1e-5:
        pole = np.eye(3)[np.argmin(abs(n))]
        pn = float(pole[0]*n[0] + pole[1]*n[1] + pole[2]*n[2])
        u = pole - pn*n
        un = _norm3(u)
    u = u / un
    bend = cos(swivel)*u + sin(swivel)*cross3(n, u)
    along = (a*a+d*d-b*b)/(2*d)
    return start + along*n + sqrt(max(0, a*a - along*along))*bend, start + d*n


def matrix(pos, rot=None):
    m = np.eye(4)
    m[:3, 3] = pos
    if rot is not None:
        m[:3, :3] = rot
    return m


@dataclass
class Pose:
    joints: dict[str, np.ndarray]
    feet: np.ndarray
    flags: list
    targets: np.ndarray
    angles: list
    fingers: dict[str, np.ndarray] = field(default_factory=dict)
    carry: np.ndarray | None = None
    grips: dict[str, tuple[np.ndarray, float]] = field(default_factory=dict)

    def all_joints(self) -> dict[str, np.ndarray]:
        return {**self.joints, **self.fingers} if self.fingers else self.joints


def along(direction, axis):
    """Orthonormal frame of a limb: Y along it, X on the axis of its knee or elbow."""
    y = direction / _norm3(direction)
    x = axis - float(axis[0]*y[0] + axis[1]*y[1] + axis[2]*y[2]) * y
    xn = _norm3(x)
    if xn < 1e-8:
        x = X - float(y[0]) * y
        x = x / _norm3(x)
    else:
        x = x / xn
    return np.column_stack((x, y, cross3(x, y)))


def limb(joints, side, names, base, mid, tip, ref_x=None):
    # Both halves share the hinge axis, so neither spins about itself. align(Y, down) did: it is undefined there.
    upper, lower, socket, hinge = names
    a, b = mid-base, tip-mid
    rx_ref = X if ref_x is None else ref_x
    # Knees and elbows bend opposite ways. When an arm is nearly straight, blend smoothly
    # toward the lateral body-X reference so the hinge frame cannot spin axially about the limb.
    axis = cross3(a, b) if upper == 'thigh' else cross3(b, a)
    nrm = _norm3(axis)
    if upper != 'thigh':
        scale = _norm3(a) * _norm3(b)
        sin_ang = nrm / max(scale, 1e-12)
        if sin_ang < 0.85:
            u = clamp(sin_ang / 0.85)
            w_stab = (1.0 - u * u * (3.0 - 2.0 * u)) * 0.85 * scale
            axis = axis + w_stab * rx_ref
            nrm = _norm3(axis)
    if nrm < 1e-8:
        axis = rx_ref.copy()
    else:
        axis = axis / nrm
    joints[upper+side] = matrix(base, along(a, axis))
    joints[lower+side] = matrix(mid, along(b, axis))
    # The engine keeps the joint caps aligned to the body.
    joints[socket+side] = matrix(base)
    joints[hinge+side] = matrix(mid)


def leg(joints, side, sign, foot, soft_k=0.004):
    from math import atan2
    base = (joints['hips'] @ (sign*0.092*SCALE, 0, 0, 1))[:3]
    tilt = getattr(foot, 'tilt', 0.0)
    roll = getattr(foot, 'roll', 0.0)
    r_local = foot.pitch - tilt
    forward_g, up_g = offset(r_local, foot.bend, 1e-6)
    ct, st = cos(tilt), sin(tilt)
    forward = forward_g * ct + up_g * st
    up = up_g * ct - forward_g * st
    yaw = ry(foot.yaw)
    target = foot.pos + yaw @ (0, up, forward)
    # Prevent inward knee crossover during sharp turns: if a planted or swinging foot faces
    # inward relative to the turning pelvis, keep the femur/knee pole aligned with the pelvis
    # with natural outward turnout. Identical to `yaw @ (sign*0.08, 0, 1)` on straight walks.
    hips_m = joints['hips']
    pelv_yaw = atan2(float(hips_m[0, 2]), float(hips_m[2, 2]))
    rel_y = atan2(sin(foot.yaw - pelv_yaw), cos(foot.yaw - pelv_yaw))
    inward = -sign * rel_y
    if inward > -0.04:
        eff_in = positive(inward - 0.08, 0.12)
        u_in = clamp((inward + 0.04) / 0.52)
        w_in = u_in * u_in * u_in * (10.0 + u_in * (-15.0 + 6.0 * u_in))
        pole_yaw = foot.yaw + sign * eff_in * 0.80
        pole_out = sign * (0.08 + 0.14 * w_in)
        pole = ry(pole_yaw) @ (pole_out, 0, 1)
    else:
        pole = yaw @ (sign*0.08, 0, 1)
    knee, ankle = two_bone(base, target, THIGH, SHIN, pole, soft_k=soft_k)
    limb(joints, side, ('thigh', 'shin', 'hip', 'knee'), base, knee, ankle)
    shoe = yaw @ rx(foot.pitch) @ rz(roll)
    ball = ankle + shoe @ (0, -ANKLE, BALL)
    toe = shoe @ rx(-foot.bend)
    joints['ankle'+side] = matrix(ankle, shoe)
    joints['toe'+side] = matrix(ball, toe)
    return [ankle + shoe @ (0, -ANKLE, -HEEL), ball, ball + toe @ (0, 0, TOE)]


@dataclass(frozen=True)
class BodyEnvelope:
    """Measured cross-sections (unscaled metres / SCALE) of a figure for body-adaptive clearance."""
    # (y_min, y_max, rx, rz) for hips; (y, rx, rz) lower & upper taper stations for lumbar & thoracic.
    hips: tuple[float, float, float, float] = (-0.11, 0.06, 0.155, 0.104)
    lumbar_lo: tuple[float, float, float] = (0.00, 0.173, 0.119)
    lumbar_hi: tuple[float, float, float] = (0.16, 0.157, 0.105)
    thoracic_lo: tuple[float, float, float] = (0.00, 0.161, 0.107)
    thoracic_hi: tuple[float, float, float] = (0.26, 0.205, 0.136)
    thigh_r: float = 0.091
    shin_r: float = 0.077
    elbow_r: float = 0.052
    forearm_r: float = 0.044
    hand_r: float = 0.025
    margin: float = 0.005


DEFAULT_ENVELOPE = BodyEnvelope()


def _smooth_push(dist, radius, blend=0.018):
    """C1 smooth outward clearance delta when a point enters an obstacle envelope."""
    gap = radius - dist
    if gap <= -blend:
        return 0.0
    if gap >= blend:
        return gap
    return (gap + blend) ** 2 / (4.0 * blend)


def _trunk_radii(bone, y_unscaled, env):
    """Piecewise-linear tapered (rx, rz, y0, y1) of `bone` at height `y_unscaled`."""
    if bone == 'hips':
        y0, y1, rx_b, rz_b = env.hips
        return rx_b, rz_b, y0, y1
    if bone == 'lumbar':
        y0, rx0, rz0 = env.lumbar_lo
        y1, rx1, rz1 = env.lumbar_hi
        u = clamp((y_unscaled - y0) / max(1e-4, y1 - y0))
        return rx0 + (rx1 - rx0) * u, rz0 + (rz1 - rz0) * u, y0, y1 + 0.04
    # thoracic
    y0, rx0, rz0 = env.thoracic_lo
    y1, rx1, rz1 = env.thoracic_hi
    u = clamp((y_unscaled - y0) / max(1e-4, y1 - y0))
    return rx0 + (rx1 - rx0) * u, rz0 + (rz1 - rz0) * u, y0, y1 + 0.06


def clear_arm_point(pt, joints, side, sign, pad=0.044, env=None, thigh_z=0.78, thigh_blend=0.022):
    """Push an arm/hand point smoothly outside the figure's actual trunk and thighs only when needed."""
    e = env if env is not None else DEFAULT_ENVELOPE
    out = pt.copy()
    eff_pad = pad + e.margin

    # 1. Tapered hips / lumbar / thoracic cross-sections in each bone's local frame.
    # Evaluate all three against the input point and apply the single worst push so adjacent
    # spine segments never double-push at the waist/rib junction.
    best_trunk = np.zeros(3)
    best_mag = 0.0
    fade = 0.032
    for name in ('hips', 'lumbar', 'thoracic'):
        m = joints[name]
        rel = m[:3, :3].T @ (out - m[:3, 3])
        yu = float(rel[1]) / SCALE
        rx_b, rz_b, y0, y1 = _trunk_radii(name, yu, e)
        if y0 - fade <= yu <= y1 + fade:
            wy = clamp((yu - (y0 - fade)) / fade) * clamp(((y1 + fade) - yu) / fade)
            wy = wy * wy * (3.0 - 2.0 * wy)
            a = (rx_b + eff_pad) * SCALE
            b = (rz_b + eff_pad) * SCALE
            r_norm = hypot(rel[0] / a, rel[2] / b)
            push = _smooth_push(r_norm * a, a, 0.018 * SCALE) * wy
            if push > best_mag:
                best_mag = push
                best_trunk = m[:3, :3] @ np.array((sign * push, 0.0, 0.0))
    if best_mag > 0.0:
        out = out + best_trunk

    # 2. Both thighs (exact segment radius from `env.thigh_r` with C1 smooth ends and 1.6 cm fillet).
    # Project lateral clearance onto the figure's actual horizontal lateral axis so curved walks
    # and turns in any 360 deg heading clear arms cleanly outward from the thighs.
    root_m = joints.get('root')
    if root_m is not None:
        lat_axis = np.array((float(root_m[0, 0]), 0.0, float(root_m[2, 0])), dtype=float)
        ln = float(np.linalg.norm(lat_axis))
        lat_axis = lat_axis / ln if ln > 1e-6 else np.array((1.0, 0.0, 0.0))
        fwd_axis = np.array((-lat_axis[2], 0.0, lat_axis[0]), dtype=float)
    else:
        lat_axis = np.array((1.0, 0.0, 0.0))
        fwd_axis = np.array((0.0, 0.0, 1.0))

    for leg_side in ('R', 'L'):
        hip = joints['hip' + leg_side][:3, 3]
        knee = joints['knee' + leg_side][:3, 3]
        seg = knee - hip
        L2 = float(seg @ seg)
        if L2 > 1e-9:
            u = float((out - hip) @ seg) / L2
            if -0.44 <= u <= 1.22:
                w_lo = clamp((u + 0.44) / 0.44)
                w_hi = clamp((1.22 - u) / 0.22)
                wu = (w_lo * w_lo * (3.0 - 2.0 * w_lo)) * (w_hi * w_hi * (3.0 - 2.0 * w_hi))
                closest = hip + clamp(u, 0.0, 1.0) * seg
                delta = out - closest
                # Pure body-lateral C1 push avoids any fore-aft kick or direction jump in any heading.
                d_lat = float(delta @ lat_axis)
                d_fwd = float(delta @ fwd_axis)
                dist = hypot(d_lat, float(delta[1]), thigh_z * d_fwd)
                rad = (e.thigh_r + eff_pad) * SCALE
                push = _smooth_push(dist, rad, thigh_blend * SCALE) * wu
                if push > 0.0:
                    out = out + (sign * push) * lat_axis
    return out


def arm(joints, side, sign, target, swivel, roll, pitch, yaw, base=None, clear=True):
    torso = joints['thoracic']
    if base is None:
        base = (torso @ (sign*0.184*SCALE, 0.25*SCALE, 0, 1))[:3]
    pole = torso[:3, :3] @ (sign*0.26, -0.78, -0.57)
    hand = rx(pitch) @ ry(-sign*yaw)
    grasp = hand @ (0, -0.020*SCALE, 0.062*SCALE)
    max_reach = 0.988 * (0.321 + 0.347) * SCALE

    def _safe_goal(p):
        g = clear_arm_point(p, joints, side, sign, pad=0.052) if clear else p.copy()
        d = g - base
        n = float(np.linalg.norm(d))
        if n > max_reach:
            g = base + d * (max_reach / n)
        return g

    goal = _safe_goal(target)
    for step in range(4):
        elbow, wrist = two_bone(base, goal, 0.321*SCALE, 0.347*SCALE, pole, -sign*(0.28+swivel))
        if clear:
            elbow_c = clear_arm_point(elbow, joints, side, sign, pad=0.048)
            if float(np.linalg.norm(elbow_c - elbow)) > 1e-5:
                # Steer pole outward cleanly instead of breaking the hinge bend.
                push = elbow_c - elbow
                p_out = pole + push * 6.0
                elbow, wrist = two_bone(base, goal, 0.321*SCALE, 0.347*SCALE, p_out, -sign*(0.28+swivel))
        if step < 3:
            orientation = align(Z, wrist-elbow) @ rz(sign*roll)
            goal = _safe_goal(target - orientation @ grasp)
    limb(joints, side, ('upper', 'forearm', 'shoulder', 'elbow'), base, elbow, wrist)
    joints['wrist'+side] = matrix(wrist, orientation)
    joints['hand'+side] = matrix(wrist, orientation @ hand)


def solve(root, hips, spine, head, feet, hands):
    pitch, yaw, roll = spine
    j = {'root': matrix(root)}
    j['hips'] = j['root'] @ matrix(hips[:3], rotation(*hips[3:]))
    j['lumbar'] = j['hips'] @ matrix((0, 0, 0), rotation(0.42*pitch, 0.12*yaw, 0.30*roll))
    j['thoracic'] = j['lumbar'] @ matrix((0, 0.21*SCALE, 0), rotation(0.35*pitch, 0.38*yaw, 0.35*roll))
    neck = np.array(((0.23 - 0.72*0.77)*pitch, 0.50*yaw + 0.12*0.35*roll, 0.35*roll))
    j['cervical'] = j['thoracic'] @ matrix((0, 0.30*SCALE, 0.004*SCALE), rotation(*(neck+0.35*head)))
    j['head'] = j['cervical'] @ matrix((0, 0.178*SCALE, 0.004*SCALE), rotation(*(0.65*head)))
    points = [leg(j, side, 2*i-1, feet[i], soft_k=0.004) for i, side in enumerate('RL')]
    for i, side in enumerate('RL'):
        arm(j, side, 2*i-1, *hands[i])
    return Pose(j, np.array(points), [[f.rocker in (2, 3), f.rocker] for f in feet],
                np.array([f.pos for f in feet] + [h[0] for h in hands]),
                [a for f in feet for a in (f.yaw, f.pitch, f.bend)] + [a for h in hands for a in h[1:]])


def classic_rest() -> Pose:
    """Exact rest pose matching the classic starter rig and skinned mesh in walk.blend."""
    from .gait import Gait
    from .hands import HAND_POSES, hand_joints

    g = Gait()
    height = g.pelvis(0)[0]
    j = {'root': matrix(np.zeros(3))}
    j['hips'] = j['root'] @ matrix((0.0, height, 0.0))
    j['lumbar'] = j['hips'].copy()
    j['thoracic'] = j['lumbar'] @ matrix((0.0, 0.21*SCALE, 0.0))
    j['cervical'] = j['thoracic'] @ matrix((0.0, 0.30*SCALE, 0.004*SCALE))
    j['head'] = j['cervical'] @ matrix((0.0, 0.178*SCALE, 0.004*SCALE))
    feet = [g.foot(0, 0), g.foot(1, 0)]
    points = [leg(j, side, 2*i-1, feet[i], soft_k=0.004) for i, side in enumerate('RL')]
    fingers = {}
    targets = [f.pos for f in feet]
    for i, side in enumerate('RL'):
        sign = 2*i - 1
        torso = j['thoracic']
        base = (torso @ (sign*0.184*SCALE, 0.25*SCALE, 0.0, 1.0))[:3]
        pole = torso[:3, :3] @ (0.0, -0.88, -0.47)
        target = np.array((sign*0.206*SCALE, height - 0.246*SCALE, 0.052*SCALE))
        grasp = np.array((0.0, -0.020*SCALE, 0.062*SCALE))
        goal = target
        for step in range(4):
            elbow, wrist = two_bone(base, goal, 0.321*SCALE, 0.347*SCALE, pole, -sign*(0.28 - 0.72))
            if step < 3:
                orientation = align(Z, wrist - elbow) @ rz(sign*(-1.32))
                goal = target - orientation @ grasp
        limb(j, side, ('upper', 'forearm', 'shoulder', 'elbow'), base, elbow, wrist)
        j['wrist'+side] = matrix(wrist, orientation)
        j['hand'+side] = matrix(wrist, orientation)
        targets.append(target)
        fingers.update(hand_joints(j['hand'+side], side, sign, HAND_POSES['rest']))
    return Pose(j, np.array(points), [[f.rocker in (2, 3), f.rocker] for f in feet],
                np.array(targets), [a for f in feet for a in (f.yaw, f.pitch, f.bend)],
                fingers=fingers)
