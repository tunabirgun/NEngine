# SPDX-License-Identifier: MIT
"""Mass-conditioned two-hand transport on an existing NEngine motion plan."""
from dataclasses import replace
from math import isfinite

import numpy as np
from numpy.linalg import norm

from .gait import SCALE, clamp
from .hands import HAND_POSES, hand_joints
from .rig import limb, matrix, rx, two_bone


class MassCarry:
    """Keep both wrists fixed to a moving box. A trajectory returns a Y-up rigid transform in metres."""

    def __init__(self, plan, mass_kg, *, size=(.40, .21, .24), trajectory=None, refine=True):
        if not isfinite(mass_kg) or mass_kg <= 0:
            raise ValueError('Expected a positive mass in kilograms')
        self.half = np.asarray(size, float)*.5
        if self.half.shape != (3,) or not np.isfinite(self.half).all() or np.any(self.half <= 0):
            raise ValueError('Expected positive box width, height and depth in metres')
        if trajectory is not None and not callable(trajectory):
            raise ValueError('Expected a trajectory in seconds')
        self.plan, self.mass_kg, self.trajectory = plan, mass_kg, trajectory
        self.fps, self.end = plan.fps, plan.end
        self.breaks = getattr(plan, 'breaks', ())
        # Bounded animation controls, not measured force or fatigue estimates.
        self.load = mass_kg/(mass_kg+3.)
        self.grips, self.angles, self.contacts = {}, {}, {}
        for s, sign in [('R', -1), ('L', 1)]:
            # Palm faces the side wall, fingertips wrap the front edge.
            y = np.array((sign, 0., 0.))
            z = np.array((0., .16, 1.))
            z /= norm(z)
            r = np.column_stack((np.cross(y, z), y, z))
            wrist = (sign*(self.half[0]+.018), -.4*self.half[1], self.half[2]-.086)
            self.grips[s] = matrix(wrist, r)
            q = HAND_POSES['box_grip']*(1-self.load)+HAND_POSES['carry']*self.load
            if refine:
                from .dcgrasp import refine_hand_pose
                q, self.contacts[s] = refine_hand_pose(q, self.grips[s], s, self.distance)
            self.angles[s] = q

    def distance(self, points):
        d = np.abs(points)-self.half
        return norm(np.maximum(d, 0.), axis=-1)+np.minimum(d.max(axis=-1), 0.)

    def pose(self, frame):
        if not isfinite(frame):
            raise ValueError('Expected a finite frame')
        frame = clamp(frame, 0, self.end)
        src = self.plan.pose(frame)
        j = src.joints.copy()
        root, chest = j['root'], j['thoracic']
        axes = root[:3, :3]
        pivot = j['hips'][:3, 3]
        turn = axes@rx(-.105*self.load)@axes.T
        lean = matrix(pivot-turn@pivot, turn)
        for bone in ('lumbar', 'thoracic', 'cervical', 'head'):
            j[bone] = lean@j[bone]
        j['head'][:3, :3] = src.joints['head'][:3, :3]
        if self.trajectory is None:
            # Tuck heavier loads closer and damp the trunk's lateral sway.
            local = axes.T@(pivot-root[:3, 3])
            local[0] *= 1-.72*self.load
            local[1] += .155-.042*self.load
            local[2] += self.half[2]+.218-.06*self.load
            box = matrix(root[:3, 3]+axes@local, axes@rx(-.055*(1-self.load)))
        else:
            box = np.asarray(self.trajectory(frame/self.fps), float)
            if (box.shape != (4, 4) or not np.isfinite(box).all() or not np.allclose(box[3], (0, 0, 0, 1))
                    or not np.allclose(box[:3, :3].T@box[:3, :3], np.eye(3), atol=1e-6)
                    or np.linalg.det(box[:3, :3]) < 0):
                raise ValueError('Expected a rigid object trajectory')
        targets, fingers = src.targets.copy(), src.fingers.copy()
        for i, (s, sign) in enumerate((('R', -1), ('L', 1))):
            hand = box@self.grips[s]
            start, mid, end = (src.joints[n+s][:3, 3] for n in ('upper', 'forearm', 'hand'))
            base = (lean@(*start, 1.))[:3]
            pole = chest[:3, :3]@(sign*(.56-.22*self.load), -.78, -.54)
            elbow, wrist = two_bone(base, hand[:3, 3], norm(mid-start), norm(end-mid), pole, soft_k=.001)
            if norm(wrist-hand[:3, 3]) > 1e-5:
                raise ValueError(f'Unreachable {s} grip at frame {frame:g}')
            limb(j, s, ('upper', 'forearm', 'shoulder', 'elbow'), base, elbow, wrist, ref_x=axes[:, 0])
            j['hand'+s] = hand
            j['wrist'+s] = hand.copy()
            targets[2+i] = (hand@(0, -.018, .052*SCALE, 1))[:3]
            fingers.update(hand_joints(hand, s, sign, self.angles[s]))
        return replace(src, joints=j, fingers=fingers, targets=targets, carry=box)
