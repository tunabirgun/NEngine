# SPDX-License-Identifier: MIT
"""Phase-matched overlaps for single-person CMU and HOLD captures."""
from math import atan2, isfinite

from mathutils import Matrix
import numpy as np

from .footplant import clear_subframes, shoe_points
from .gait import ease
from .gnm import REQUIRED
from .rig import Pose, matrix, ry, two_bone


def _heading(frames):
    direction = sum(p['hips'][:3, 2] for p in frames)
    return atan2(direction[0], direction[2])


def _match(left, right, overlap, fps):
    """Prefer the same foot forward and similar ankle velocities at the crossover."""
    names = ['ankleR', 'ankleL', 'handR', 'handL']

    def relative(frames):
        return np.array([[p[n][:3, 3]-p['hips'][:3, 3] for n in names] for p in frames])

    a = relative(left[-overlap:])
    best = None
    # Search only near the selected in-point and leave room for the next join.
    limit = min(round(.32*fps), (len(right)-overlap)//3)
    for skip in range(limit+1):
        section = right[skip:skip+overlap]
        turn = ry(_heading(left[-overlap:])-_heading(section))
        delta = a-relative(section)@turn.T
        weights = np.array([1., 1., .18, .18])
        cost = np.mean(np.sum(delta**2, axis=-1)*weights)
        cost += np.mean(np.sum(np.diff(delta, axis=0)**2, axis=-1)*weights)*(.045*fps)**2
        cost += .004*(skip/fps)**2
        if best is None or cost < best[0]:
            best = cost, skip, turn
    return best[1:]


def _interpolate(a, b, u, flat_floor):
    if u <= 0:
        return a
    if u >= 1:
        return b
    # Blender's matrix lerp uses shortest-arc quaternion interpolation for rotation.
    result = {key: np.asarray(Matrix(a[key]).lerp(Matrix(b[key]), u), dtype=float) for key in REQUIRED}
    for side in 'RL':
        for chain in (('thigh', 'shin', 'ankle'), ('upper', 'forearm', 'hand')):
            start, middle, end = [n+side for n in chain]
            base, pole, tip = [result[n][:3, 3] for n in (start, middle, end)]
            lengths = []
            for i, j in ((start, middle), (middle, end)):
                lengths.append(sum(w*np.linalg.norm(p[i][:3, 3]-p[j][:3, 3])
                                   for w, p in ((1-u, a), (u, b))))
            mid, _ = two_bone(base, tip, *lengths, pole-base, soft_k=.0001)
            result[middle][:3, 3] = mid
    return _ground(result, flat_floor)


def _ground(joints, flat_floor):
    """Set the toe joint at the ball. On a level floor, lift each shoe whose outline is below it."""
    for side in 'RL':
        ankle, toe = joints['ankle'+side], joints['toe'+side]
        points = shoe_points(ankle, toe, side)
        lift = max(0., -points[:, 1].min()) if flat_floor else 0.
        ankle[1, 3] += lift
        toe[:3, 3] = points[1]+(0., lift, 0.)
    return joints


class MotionSequence:
    """One randomly seekable timeline. Input clips must use the same playback rate.

    Pass flat_floor=False when the clips keep heights from sloping ground or stairs.
    """

    def __init__(self, clips, *, blend=.45, flat_floor=True):
        if len(clips) < 2 or not .1 <= blend <= 2.:
            raise ValueError('Choose at least two recordings and a blend of 0.1–2 seconds')
        self.fps = clips[0].fps
        if any(c.fps != self.fps or c.end < 5 for c in clips):
            raise ValueError('Use a common playback rate and at least six samples per clip')
        self.samples, self.joins = [], []
        self.flat_floor = flat_floor
        available = 0
        for clip in clips:
            frames = []
            for t in range(int(clip.end)+1):
                p = clip.pose(t).joints
                frames.append(_ground({n: p[n].copy() for n in REQUIRED}, flat_floor))
            if not self.samples:
                self.samples = frames
                available = len(frames)
                continue
            count = min(max(4, 1+round(blend*self.fps)), available, len(frames)//2)
            skip, turn = _match(self.samples, frames, count, self.fps)
            left = self.samples[-count:]
            transform = matrix(np.zeros(3), turn)
            right = [{n: transform@m for n, m in p.items()} for p in frames[skip:]]
            start = len(self.samples)-count
            self.joins.append((start, start+count-1))
            # Integrate horizontal velocity. Blending absolute positions at different
            # speeds would make the character briefly accelerate backwards.
            path = left[0]['hips'][[0, 2], 3].copy()
            for i, incoming in enumerate(right):
                if i < count:
                    u = ease(i/(count-1))
                    if i:
                        w = ease((i-.5)/(count-1))
                        for stream, weight in ((left, 1-w), (right, w)):
                            path += weight*(stream[i]['hips']-stream[i-1]['hips'])[[0, 2], 3]
                    pose = _interpolate(left[i], incoming, u, flat_floor)
                    offset = path-pose['hips'][[0, 2], 3]
                    self.samples[start+i] = pose
                else:
                    pose = incoming
                    self.samples.append(pose)
                for m in pose.values():
                    m[[0, 2], 3] += offset
            available = len(right)-count
        if flat_floor:
            clear_subframes(self.samples)
        self.end = len(self.samples)-1

    def pose(self, frame):
        if not isfinite(frame):
            raise ValueError('Expected a finite frame')
        t = min(self.end, max(0., frame))
        i = int(t)
        j = _interpolate(self.samples[i], self.samples[min(i+1, self.end)], t-i, self.flat_floor)
        feet = np.stack([shoe_points(j['ankle'+s], j['toe'+s], s)[:3] for s in 'RL'])
        flags = [[foot[:, 1].min() < .012, 0] for foot in feet]
        targets = np.stack([feet[0, 1], feet[1, 1], j['handR'][:3, 3], j['handL'][:3, 3]])
        return Pose(j.copy(), feet, flags, targets, [])
