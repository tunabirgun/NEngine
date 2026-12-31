# SPDX-License-Identifier: GPL-3.0-or-later
"""Layers for finished walks and standing acts. Units are world metres and seconds."""
from copy import copy
from dataclasses import replace
from math import asin, atan, atan2, cos, sin, sqrt

from mathutils import Matrix
import numpy as np
from numpy.linalg import norm

from .gait import KNEE_MIN, ease, offset, positive
from . import hand_holds as hold, natural_pose as natural
from .idle import attach_idle
from .hands import HAND_POSES, hand_joints
from .partners import Layer, PALM
from .path import _smooth_array
from .posture import GRIP, Track, armset, get_arm, hand_frame, set_arm, unit
from .rig import DEFAULT_ENVELOPE, align, clear_arm_point, limb, matrix, ry, rz, two_bone
from .traffic import _clear, _conflict


class Bend(Layer):
    """Deflect a locally straight pass by a box. Anchor rolled shoes and lower
    hips for reach (Footskate Cleanup for Motion Capture Editing, SCA 2002).
    """

    def __init__(self, mover, box, at=None, *, width=.8, ramp=2.5, side=0):
        super().__init__(mover)
        lo, hi = np.asarray(box, float)
        times = self.times = np.arange(mover.legs[0][0], mover.end+1/30, 1/30)
        scene = getattr(mover, 'traffic', None)
        if scene:
            track, size = scene.tracks[mover.name]
            width = max(size, width)
        if at is None:
            centre = (lo+hi)/2
            at = min(times, key=lambda t: norm(mover.place(t)[:2]-centre))
        if (lo.shape != (2,) or (hi < lo).any() or side not in (-1, 0, 1) or min(width, ramp) <= 0
                or not np.isfinite([*lo, *hi, at, width, ramp]).all()):
            raise ValueError('Invalid bend dimensions')
        x, z, self.yaw = mover.place(at)
        self.front = np.array([sin(self.yaw), 0., cos(self.yaw)])
        self.left = np.array([cos(self.yaw), 0., -sin(self.yaw)])
        self.centre = np.array([(lo[0]+hi[0])/2, 0., (lo[1]+hi[1])/2])
        radius = (hi - lo) / 2
        self.half = abs(self.front[::2]) @ radius + width/2 + .035  # one 60 Hz chord past the corner
        out = abs(self.left[::2]) @ radius + width/2
        off = self.left @ ((x, 0., z) - self.centre)
        self.shift = (side or (1 if off >= 0 else -1)) * out - off if abs(off) < out else 0.
        self.ramp = ramp
        if abs(self.shift) > .16*ramp:
            raise ValueError('Bend too steep. Lengthen the ramp')
        if any(norm(np.subtract(self.place(t)[:2], mover.place(t)[:2])) > 1e-8 for t in times[[0, -1]]):
            raise ValueError('Bend would move the start or finish')
        # Anticipate the tightest reach in the next fraction of a step.
        low = np.pad([self._solve(t, True) for t in times], 5)
        self.drop = _smooth_array(np.lib.stride_tricks.sliding_window_view(low, 11).max(1), 4)
        if scene:
            track = np.column_stack((track[:, 0], [self.place(t)[:2] for t in track[:, 0]]))
            others = {k: v for k, v in scene.tracks.items() if k != mover.name}
            self.boxes = np.concatenate((getattr(mover, 'boxes', scene.boxes), [[lo, hi]]))
            bounds = self.boxes + np.array([[-1.], [1.]])*(width/2-1e-8)
            if _conflict(track, width, others) or not all(_clear(a[1:], b[1:], bounds) for a, b in zip(track, track[1:])):
                raise ValueError('Bend would collide with another path or solid')
            scene.tracks[mover.name] = track, width
            scene._queue.pop(mover.name, None)

    def _move(self, point):
        s = (point - self.centre) @ self.front
        u = max(0., min(1., 1. - (abs(s)-self.half)/self.ramp))
        slope = self.shift * 30 * (u*(1-u))**2 / self.ramp
        return self.left * (self.shift*ease(u)), atan(-slope if s > 0 else slope)

    def place(self, t):
        x, z, yaw = self.m.place(t)
        delta, turn = self._move((x, 0., z))
        return x + delta[0], z + delta[2], yaw + turn

    def _map(self, anchor):
        delta, turn = self._move(anchor * self.s)
        r = ry(turn)
        return matrix(anchor + delta/self.s - r @ anchor, r)

    def joints(self, t):
        return self._solve(t, False)

    def _solve(self, t, measure):
        before = self.m.joints(t)
        body = self._map(before['root'][:3, 3])
        low, legs = 0., {}
        for side in 'LR':
            hip, knee, foot, toe = (before[key+side] for key in ('thigh', 'shin', 'ankle', 'toe'))
            pitch = asin(np.clip(-foot[1, 2], -1., 1.))
            bend = pitch - asin(np.clip(-toe[1, 2], -1., 1.))
            yaw = atan2(foot[0, 2], foot[2, 2])
            anchor = foot[:3, 3] - ry(yaw)[:, 2] * offset(pitch, bend)[0]
            transform = self._map(anchor)
            a, b, c = (v[:3, 3] for v in (hip, knee, foot))
            lengths = np.linalg.norm(b-a), np.linalg.norm(c-b)
            dx, dy, dz = (body @ hip - transform @ foot)[:3, 3]
            spare = (sum(lengths)*cos(KNEE_MIN/2))**2 - dx*dx - dz*dz
            if spare <= 0:
                raise ValueError('Bend exceeds leg reach. Lengthen the ramp')
            low += positive(dy - sqrt(spare) - low, .002)
            legs[side] = transform, lengths, body[:3, :3] @ (b-a)
        if np.array_equal(body, np.eye(4)) and all(np.array_equal(v[0], body) for v in legs.values()):
            return 0. if measure else before
        if measure:
            return low
        low = max(low, np.interp(t, self.times, self.drop))
        j = {k: body @ v if v.shape == (4, 4) else v for k, v in before.items()}
        for k, v in j.items():
            if v.shape == (4, 4) and k != 'root':
                v[1, 3] -= low
        for side, (transform, lengths, pole) in legs.items():
            for key in ('ankle'+side, 'toe'+side):
                j[key] = transform @ before[key]
            hip, ankle = (j[k+side][:3, 3] for k in ('thigh', 'ankle'))
            knee, _ = two_bone(hip, ankle, *lengths, pole, soft_k=.00001)
            limb(j, side, ('thigh', 'shin', 'hip', 'knee'), hip, knee, ankle)
        return j


def _hinge(upper, lower, hand):
    """Describe a two-link arm by its shoulder rotation, flexion and local hand rotation."""
    a, b = unit(upper), unit(lower)
    cross = np.cross(a, b)
    angle = atan2(norm(cross), a @ b)
    if norm(cross) < 1e-7:
        raise ValueError('Straight arm has no elbow plane')
    z = unit(cross)
    frame = np.column_stack((a, np.cross(z, a), z))
    return Matrix(frame).to_quaternion(), angle, Matrix((frame @ rz(angle)).T @ hand).to_quaternion()


class Gesture(Layer):
    """Blend arm hinges with minimum-jerk fades (PMID 4020415). Supply bags as
    world (x, y, z, radius) spheres and an optional palm target as a point or
    Blender object. Both can also be functions of time.
    """

    def __init__(self, mover, side, action, start, stop, *, fade=None, bags=(), target=None, grip=None):
        super().__init__(mover)
        if fade is None:
            fade = min((stop-start)/2, 1.55 if action == 'drink' else 1.1)
        if side not in ('L', 'R') or not np.isfinite([start, stop, fade]).all() or not 0 < fade <= (stop-start)/2:
            raise ValueError('Expected L or R and time for both fades')
        self.side, self.action, self.goal = side, action, target
        cfg = getattr(getattr(mover, 'act', None), '_idle_spec', None)
        if cfg:
            self.m = copy(mover)
            self.m.act = copy(mover.act)
            i = 'RL'.index(side)
            self.m.act.arms = list(mover.act.arms)
            if np.array_equal(self.m.act.arms[i](-8.), armset('hang', side)):
                self.m.act.arms[i] = Track([(-9., armset('hang_open', side), .1)])
            attach_idle(self.m.act, replace(cfg, busy_hands=(*cfg.busy_hands, side)))
        if action == 'drink':
            q, c, axis = hold._vessel_grasp('wrap_body', .036)
            cup = hold.Grip(q, hold.grip_frame(c, axis, hold.OUT), {})
            self.grip = grip or (cup.mirrored() if side == 'L' else cup)
            self.sips = hold.plan_sips([(start, start+fade, stop-fade, stop)], kind='cup')
        self.start, self.stop, self.fade = start, stop, fade
        self.bags = bags if callable(bags) else tuple(bags)
        self.target = armset({'pay': 'offer', 'drink': 'sip'}.get(action, action), side)
        if action == 'pay':
            self.target[12:] = GRIP['pinch']
        self.sign = 1 if side == 'L' else -1

    def check(self, fps=24):
        """Check contacts, limb directions and angular speeds against the recorded P99.5 bands."""
        if not 0 < fps < np.inf:
            raise ValueError('Invalid frame rate')
        frames = np.arange(np.floor(self.start*fps), np.ceil(self.stop*fps)+1)
        group = 'arm'+self.side
        directions = [natural.features(self._pose(t))[group] for t in frames/fps]
        bank = natural.load_library()
        speed = natural.motion_rates(directions, fps)[0].max(0)
        if (speed > bank['rates'][group+'Speed'][-1]).any():
            raise ValueError('Arm moves too fast. Lengthen the fade')
        distance = natural.nearest(group, directions)[0].max()
        if distance > bank['percentiles'][group][-1]:
            raise ValueError('Arm outside recorded pose range')
        return float(distance), speed

    def joints(self, t):
        j = self._pose(t)
        if self.start < t < self.stop:
            group = 'arm'+self.side
            v = np.stack([natural.features(p)[group] for p in (self._pose(t-1/120), j)])
            if (np.degrees(np.arccos(np.clip((v[0]*v[1]).sum(1), -1, 1)))*120 >
                    natural.load_library()['rates'][group+'Speed'][-1]).any():
                raise ValueError('Arm moves too fast. Lengthen the fade')
        return j

    def _pose(self, t):
        j = self.m.joints(t)
        w = ease(min(t-self.start, self.stop-t)/self.fade)
        if not w:
            return j
        j = dict(j)
        side, a = self.side, self.target
        chest, r = j['thoracic'], j['thoracic'][:3, :3]
        if self.goal is not None:
            goal = self.goal(t) if callable(self.goal) else self.goal
            if hasattr(goal, 'matrix_world'):
                x, y, z = goal.matrix_world.translation
                goal = x, z, -y
        if self.action == 'drink':
            aim = dict(j)
            set_arm(aim, side, a)
            sip = hold.apply_sip(aim, side, self.grip, t, self.sips, kind='cup')
            j['head'], j['cervical'] = aim['head'], aim['cervical']
            a = get_arm(aim, side)
            # Lift the elbow as the cup tilts, keeping the wrist within deviation limits.
            a[9:12] -= self.sign*.52*sip*hand_frame(a)[:, 0]
        elif self.goal is not None:
            a = a.copy()
            a[:3] = r.T @ (np.asarray(goal)/self.s - chest[:3, 3]) - hand_frame(a) @ PALM
        shoulder, mid, tip = (j[k+side][:3, 3] for k in ('upper', 'forearm', 'hand'))
        lengths = norm(mid-shoulder), norm(tip-mid)
        q0, f0, h0 = _hinge(mid-shoulder, tip-mid, j['hand'+side][:3, :3])
        e, v = two_bone(shoulder, r @ a[:3]+chest[:3, 3], *lengths, r @ a[9:12])
        q1, f1, h1 = _hinge(e-shoulder, v-e, r @ hand_frame(a))
        # Sweep around the hip on the way up and back, keeping elbow flexion.
        sweep = r @ rz(self.sign * .68*w*(1.-w)) @ r.T
        upper = sweep @ np.array(q0.slerp(q1, w).to_matrix())
        lower = upper @ rz(f0+(f1-f0)*w*(w if self.action == 'drink' else 1.))
        elbow = shoulder + lengths[0]*upper[:, 0]
        wrist = elbow + lengths[1]*lower[:, 0]
        hand = lower @ np.array(h0.slerp(h1, w).to_matrix())
        # Limit radial/ulnar wrist deviation in the hand frame.
        fore = hand.T @ lower[:, 0]
        x = self.sign * np.clip(self.sign*fore[0], -sin(np.radians(natural.ROM['ulnar_deviation'])),
                                sin(np.radians(natural.ROM['radial_deviation'])))
        if abs(x-fore[0]) > 1e-7:
            hand = hand @ align(np.array([x, fore[1], sqrt(max(0., 1.-x*x-fore[1]**2))]), fore)
        trunk = natural.trunk_frame(*(j[k][:3, 3] for k in ('hips', 'upperL', 'upperR')))
        if not natural._allowed(side, np.stack((upper[:, 0], lower[:, 0])) @ trunk, None):
            raise ValueError(f'Arm outside measured limits at {t:g} s')
        bags = tuple(self.bags(t) if callable(self.bags) else self.bags)
        for point, radius in ((wrist, .025), (wrist+hand[:, 2]*.08, DEFAULT_ENVELOPE.hand_r),
                              (wrist+hand[:, 2]*.15, .02)):
            clear = clear_arm_point(point, j, side, self.sign, pad=radius)
            if norm(clear-point) > .003:
                raise ValueError(f'Hand meets body at {t:g} s')
        bend = j.get('bend'+side, HAND_POSES['relaxed'])*(1.-w) + a[12:]*w
        limb(j, side, ('upper', 'forearm', 'shoulder', 'elbow'), shoulder, elbow, wrist, ref_x=r[:, 0])
        j['wrist'+side] = j['hand'+side] = matrix(wrist, hand)
        j['bend'+side] = bend
        fingers = hand_joints(j['hand'+side], side, self.sign, bend)
        j.update(fingers)
        if bags:
            points = np.array([wrist, wrist+hand[:, 2]*.04, *(m[:3, 3] for m in fingers.values())])*self.s
            for bx, by, bz, size in bags:
                if not (size >= 0 and norm(points - (bx, by, bz), axis=1).min() > size + .025*self.s):
                    raise ValueError(f'Hand meets bag at {t:g} s')
        if self.action == 'phone':
            x, y, z = j['root'][:3, :3].T @ (wrist - j['head'][:3, 3])
            hold.head_to(j, atan2(x, max(.1, z)), -.55*atan2(y, np.hypot(x, z)), w)
        if self.goal is not None and w == 1 and not norm((wrist+hand @ PALM)*self.s-goal) <= .002:
            raise ValueError(f'Unreachable gesture at {t:g} s')
        return j
