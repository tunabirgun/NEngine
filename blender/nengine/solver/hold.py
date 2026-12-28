# SPDX-License-Identifier: MIT
"""Windowed import of the full-scale HOLD optical motion recordings in Blender."""
import numpy as np
from mathutils import Matrix

from .bvh import read_window
from .cmu import _world
from .gait import ANKLE, BALL, HEEL, TOE
from .gnm import _frame
from .rig import Pose, limb, matrix

# HOLD is Z-up with +X to the performer's right and +Y forward in the rest pose.
_AXES = np.array(((-1., 0., 0.), (0., 0., 1.), (0., 1., 0.)))


def _sample(world, flat_floor=True):
    def point(key):
        return _AXES@world[key][:3, 3]

    def turn(key):
        return _AXES@world[key][:3, :3]@_AXES.T

    j = {bone: matrix(point(key), turn(key)) for bone, key in (
        ('hips', 'Hips'), ('lumbar', 'Spine'), ('thoracic', 'Spine2'),
        ('cervical', 'Neck'), ('head', 'Head'))}
    flat = turn('Hips')[:, 2].copy()
    flat[1] = 0.
    j['root'] = matrix(point('Hips')*(1, 0, 1), _frame(flat, turn('Hips')[:, 0]*(1, 0, 1)))
    feet, flags = [], []
    for prefix, s, sign in [('Right', 'R', -1), ('Left', 'L', 1)]:
        heel, toe = (point(prefix+'Sole'+part+'_Estimated') for part in ('Heel', 'Toe'))
        # Match the capture's heel-to-toe line to the NEngine sole, not the tilted ankle axis.
        shoe = _frame(toe-heel, turn(prefix+'Foot')[:, 0])
        level = min(heel[1], toe[1])
        if flat_floor and abs(level) < .015:
            heel[1] -= level
        ankle = heel+shoe@(0., ANKLE, -.02085)
        ball = ankle+shoe@(0., -ANKLE, BALL)
        sole = np.array([ankle+shoe@(0., -ANKLE, -HEEL), ball, ball+shoe@(0., 0., TOE)])
        lift = max(0., -sole[:, 1].min()) if flat_floor else 0.
        ankle[1] += lift
        ball[1] += lift
        sole[:, 1] += lift
        feet.append(sole)
        flags.append([sole[:, 1].min() < .005, 2 if sole[:, 1].max() < .01 else 0] if flat_floor else [False, 0])
        limb(j, s, ('thigh', 'shin', 'hip', 'knee'), point(prefix+'UpLeg'), point(prefix+'Leg'),
             ankle, ref_x=turn('Hips')[:, 0])
        j['ankle'+s], j['toe'+s] = matrix(ankle, shoe), matrix(ball, shoe)
        wrist = point(prefix+'Hand')
        limb(j, s, ('upper', 'forearm', 'shoulder', 'elbow'), point(prefix+'Arm'),
             point(prefix+'ForeArm'), wrist, ref_x=turn('Spine3')[:, 0])
        rot = turn(prefix+'Hand')
        hand = _frame(sign*rot[:, 0], -sign*rot[:, 2])
        j['wrist'+s] = matrix(wrist, hand)
        j['hand'+s] = j['wrist'+s].copy()
    targets = np.array([feet[0][1], feet[1][1], point('RightHand'), point('LeftHand')])
    return Pose(j, np.array(feet), flags, targets, [])


class _Take:
    def __init__(self, nodes, dt, count, fps, offset, seconds, flat_floor):
        self.flat_floor = flat_floor
        self.offset = offset
        self.nodes, self.step, self.count = nodes, dt*fps, count
        self.end, self.fps = min((count-1-offset)*self.step, seconds*fps), fps
        try:
            self.pose(0)
        except KeyError as error:
            raise ValueError(f'Missing HOLD joint {error}') from error

    def pose(self, frame):
        if not np.isfinite(frame):
            raise ValueError('Expected a finite frame number')
        t = min(self.count-1, self.offset+min(self.end, max(0., frame))/self.step)
        i = int(t)
        a = _world(self.nodes, i)
        if t-i > 1e-6:
            b = _world(self.nodes, i+1)
            for name, m in a.items():
                a[name] = np.array(Matrix(m).lerp(Matrix(b[name]), t-i))
        return _sample(a, self.flat_floor)


def load_hold_motion(path, *, start=0., seconds=5., fps=30, flat_floor=True):
    """Read a time range in seconds from a full-scale HOLD BVH with estimated soles."""
    if not 0 < fps <= 120:
        raise ValueError('Choose a frame rate up to 120')
    nodes, dt, count, offset = read_window(path, start, seconds, hold=True)
    return _Take(nodes, dt, count, fps, offset, seconds, flat_floor)
