# SPDX-License-Identifier: GPL-3.0-or-later
"""Coordinate existing movers in world metres. Times are in seconds unless sampling a pet plan."""
from inspect import getclosurevars

import numpy as np

from ..engine.characters.pets import planPetWalk, posePetIdle
from ..engine.js import Obj
from .gait import ease
from .posture import Linked
from .rig import matrix, ry


class Layer:
    """A frame-pure change to a mover. Preserve its timing, dialogue and scale."""

    def __init__(self, mover):
        self.m = mover

    def __getattr__(self, key):
        return getattr(object.__getattribute__(self, 'm'), key)


def alongside(mover, t, *, left=0., ahead=0.):
    """World transform of a cart, handle or shared grip in the mover's ground frame."""
    x, z, yaw = mover.place(t)
    r = ry(yaw)
    return matrix(r @ (left, 0., ahead) + (x, 0., z), r)


class Follow(Layer):
    """Match paths by distance. Replan native pet steps per leg (Alexander's Froude law).
    Other tracks must have a corresponding leader pause at each interior hold.
    """

    def __init__(self, leader, follower, *, gap, start=None, stop=None, window=None, pet=None):
        super().__init__(follower)
        if getattr(leader, 'traffic', None):  # its departure is final from here on
            leader.traffic._queue.pop(leader.name, None)
        a = leader.legs[0][0] if start is None else start
        self.end = b = leader.end if stop is None else stop
        self.frames = hasattr(follower, 'startFrame')
        source = (follower.startFrame, follower.endFrame) if self.frames else (follower.legs[0][0], follower.end)
        c, d = source if window is None else window
        if not (a < b and c < d and gap > 0 and np.isfinite([a, b, c, d, gap]).all()):
            raise ValueError('Invalid trip times or separation')
        self.times = np.linspace(a, b, int(np.ceil((b-a)*60))+1)
        other = np.linspace(c, d, int(np.ceil((d-c)*(1 if self.frames else 60)))+1)
        p = np.array([leader.place(t)[:2] for t in self.times])
        self.plans = []
        def distance(points):
            s = np.r_[0., np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))]
            if not np.isfinite(s).all() or s[-1] <= 0:
                raise ValueError('Expected moving tracks')
            return s/s[-1]
        u = distance(p)
        if self.frames and getattr(follower, 'curve', None):
            # The generated plan captures the pet but exposes only its pose function.
            self.animal = pet or getclosurevars(follower.pose).nonlocals['pet']
            curve, fps = follower.curve, follower.fps
            if (c, d) != source:
                raise ValueError('Use the full pet path when replanning steps')
            self.clock = self.times * fps
            moving = np.diff(u) > 1e-10
            for i, j in np.flatnonzero(np.diff(np.r_[False, moving, False])).reshape(-1, 2):
                a, b = u[[i, j]] * curve.totalLen
                path = [curve.sample(x) for x in np.linspace(a, b, max(2, int((b-a)*5)+1))]
                gait = leader.legs[leader.leg(self.times[i])][1]
                opts = Obj(waypoints=[[q.x, q.y, q.z] for q in path], startFrame=self.clock[i], endFrame=self.clock[j],
                           startYaw=path[0].yaw, endYaw=path[-1].yaw, cruise=gait.ramp_u, fps=fps, gait=follower.gait)
                self.plans.append(planPetWalk(self.animal, opts))
            matched = np.array([self.place(t)[:2] for t in self.times])
        else:
            q = np.array([self._place(t)[:2] for t in other])
            v = distance(q)
            moves = np.flatnonzero(np.diff(v) > 0.)
            k = slice(moves[0], moves[-1]+2)  # retain both endpoints of every hold
            self.clock = np.interp(u, v[k], other[k])
            for i in np.flatnonzero(np.diff(moves) > 1):
                first, last = moves[i]+1, moves[i+1]
                rest = np.flatnonzero(abs(u-v[first]) < 1e-7)
                if len(rest) < 2:
                    raise ValueError('Follower stop requires a matching pause')
                self.clock[rest] = np.linspace(other[first], other[last], len(rest))
            if not self.frames:
                for mask, index in ((u == 0., -1), (u == 1., 0)):
                    self.clock[mask] += self.times[mask] - self.times[mask][index]
            matched = np.column_stack([np.interp(self.clock, other, col) for col in q.T])
        if np.linalg.norm(matched-p, axis=1).max() > gap:
            raise ValueError('Companions too far apart. Bring the paths closer')

    def when(self, t):
        if self.plans:
            return t*self.m.fps
        at = float(np.interp(t, self.times, self.clock))
        return at if self.frames else at + t - np.clip(t, self.times[0], self.end)

    def _place(self, at):
        if not self.frames:
            return self.m.place(at)
        root = self._pose(at).root
        return root.x, root.z, root.yaw

    def place(self, t):
        return self._place(self.when(t))

    def pose(self, t):
        return self._pose(self.when(t))

    def _pose(self, at):
        if not self.plans:
            return self.m.pose(at)
        def rest(plan):
            return max(0., plan.startFrame-at, at-plan.endFrame)/plan.fps
        plan = min(self.plans, key=rest)
        base, wait = plan.pose(at), rest(plan)
        return posePetIdle(self.animal, base, 'calm', at/plan.fps, Obj(amp=ease(wait/.3))) if wait else base

    def joints(self, t):
        return self.m.joints(self.when(t))


PALM = (0., -.03, .075)


def palm(mover, side, t, offset=PALM):
    """Palm centre in world metres, with a customizable wrist-local grip point."""
    return (mover.joints(t)['hand'+side] @ (*offset, 1.))[:3] * mover.s


def lead(hand, collar, *, length=1., limit=np.inf):
    """World points of a fixed-length lead, with parabolic sag as in hang_washing."""
    size = np.linalg.norm(np.subtract(collar, hand))
    if not (0 < size <= min(length, limit) and np.isfinite(length)):
        raise ValueError('Invalid or unreachable lead endpoints')
    u = np.linspace(0., 1., 33)
    points = np.linspace(hand, collar, len(u))
    y = points[:, 1].copy()
    lo, hi = 0., length
    for _ in range(24):
        sag = (lo+hi)/2
        points[:, 1] = y - 4*sag*u*(1-u)
        short = np.linalg.norm(np.diff(points, axis=0), axis=1).sum() < length
        lo, hi = (sag, hi) if short else (lo, sag)
    return points


class Contact(Linked, Layer):
    """Hold a moving world point, e.g. another palm or a handle. Fail on lost contact."""

    def __init__(self, mover, side, target, grip='taken', *, offset=PALM):
        if side not in ('L', 'R'):
            raise ValueError('Expected L or R')
        super().__init__(mover, side, target, grip, offset=offset)
