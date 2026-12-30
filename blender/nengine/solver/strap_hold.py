# SPDX-License-Identifier: GPL-3.0-or-later
"""A hand on the strap of a bag: the fist closes around the strap this person really wears.

The strap is read from the dressed mesh in its rest pose. The hand goes out from the cloth until palm and
fingers only touch it, the taut strap follows the hand, and of several heights and slants the first one is
taken that leaves the elbow at the ribs. `None` means: let this arm hang.
"""
from dataclasses import dataclass

import numpy as np
from mathutils.bvhtree import BVHTree

from .hand_holds import free_turn, grip_frame
from .posture import get_arm, set_arm, unit

# Balls that stand for the palm and the fingers: bone, radius in metres.
BALLS = (('hand', .021), ('hand_index_1', .013), ('hand_pinky_1', .013), ('hand_middle_1', .014), ('hand_middle_2', .010), ('hand_middle_3', .009),
         ('hand_index_3', .008), ('hand_pinky_3', .008), ('hand_thumb_2', .010), ('hand_thumb_3', .009))
FINGERS = unit(np.array((-.50, .62, .60)))                  # left hand, chest frame: inward and up around the strap
BACK = unit(np.array((.30, -.45, .84)))                     # back of the hand forward
SLANTS = tuple(np.radians((35, 50, 20)))                    # the strap runs through the fist at a slant: the forearm comes from below
HEIGHTS = (.065, .095, .125, .035)                          # above the wrist of the arm pose, metres
BEHIND, OUT = 34., 35.                                      # most degrees of the upper arm behind the chest and away from it
PRESS = .006                                                # cloth gives way so much under a touch
TENT = .15                                                  # so far above and below the fist the strap leaves the cloth


@dataclass
class StrapHold:
    place: np.ndarray                                       # grip frame on the strap, rest pose of the body
    chest: np.ndarray                                       # rest pose -> chest joint, constant
    point: np.ndarray                                       # the strap before it was lifted
    along: np.ndarray
    normal: np.ndarray
    lift: float
    behind: float
    out: float

    def at(self, joints):
        """Grip frame in the pose `joints`."""
        return joints['thoracic'] @ self.chest @ self.place


def find(person, joints, side, grip, points, faces, strap, cloth, *, heights=HEIGHTS, slants=SLANTS, behind=BEHIND, out=OUT):
    """Best hold for `side`, or (None, best angles) if the elbow would stand out.

    points, faces: dressed mesh in the rest pose. strap: indices of the strap's points. cloth: mask of the faces
    of trunk clothes, without sleeves, scarf, hair and the bag itself."""
    n = person.names
    sign = 1 if side == 'L' else -1
    C = joints['thoracic']
    R = C[:3, :3]
    B = person.bones(person.pose(joints))[n.index('spine_3')]
    chest = np.linalg.inv(C) @ B
    back = np.linalg.inv(chest)
    p = points[strap]
    middle = points[np.unique(faces[cloth])][:, 2].mean()
    front = (p[:, 2] > middle+.02) & (sign*p[:, 0] > .02)
    tree = BVHTree.FromPolygons(points.tolist(), faces[cloth].tolist())
    idx = [n.index(('left_' if side == 'L' else 'right_')+k) for k, _ in BALLS]
    ball = np.array([r for _, r in BALLS])
    z, y = FINGERS*(sign, 1, 1), BACK*(sign, 1, 1)
    y = unit(y-(y@z)*z)
    want = np.eye(4)
    want[:3, :3] = back[:3, :3] @ np.column_stack((np.cross(y, z), y, z))

    def at(h):
        k = front & (abs(p[:, 1]-h) < .022)
        return p[k].mean(0) if k.sum() > 2 else None

    def fit(up, slant):
        h = (back @ np.r_[get_arm(joints, side)[:3]+(0, up, 0), 1.])[1]
        here, a, b = at(h), at(h+.05), at(h-.05)
        if here is None or a is None or b is None:
            return None
        along = unit(a-b)
        normal = np.array(tree.find_nearest(here.tolist())[1])
        normal *= np.sign(normal@(here-(0, here[1], middle))) or 1.
        normal = unit(normal-(normal@along)*along)
        T = grip_frame(here, along*np.cos(slant)+back[:3, :3]@np.array((sign, 0, 0))*np.sin(slant), want[:3, :3]@grip.place[:3, 2])
        T = free_turn(T, want, grip.place) @ grip.place
        lift = .010
        for _ in range(4):                                  # out until palm and fingers only touch the cloth
            T[:3, 3] = here+normal*lift
            W = C @ chest @ T @ np.linalg.inv(grip.place)
            arm, j, slip = get_arm(joints, side).copy(), dict(joints), np.zeros(3)
            for _ in range(4):
                arm[:3], arm[3:6], arm[6:9] = R.T@(W[:3, 3]+slip-C[:3, 3]), R.T@W[:3, 2], R.T@W[:3, 1]
                arm[12:33] = grip.angles
                set_arm(j, side, arm)
                F = person.pose(j)
                slip = slip+W[:3, 3]-F[idx[0]][:3, 3]
            deep = -1.
            for x, r in zip((np.c_[F[idx][:, :3, 3], np.ones(len(idx))]@np.linalg.inv(B).T)[:, :3], ball):
                c = tree.find_nearest(x.tolist(), .12)
                if c[0] is not None:
                    d = (x-np.array(c[0]))@np.array(c[1])
                    deep = max(deep, r-PRESS-np.sign(d or 1.)*c[3])
            if abs(deep) < .001:
                break
            lift = float(np.clip(lift+deep, .004, .055))
        u = R.T@(j['forearm'+side][:3, 3]-j['upper'+side][:3, 3])
        return StrapHold(T, chest, here, along, normal, lift, float(np.degrees(np.arctan2(-u[2], -u[1]))),
                         float(np.degrees(np.arcsin(np.clip(sign*u[0]/np.linalg.norm(u), -1, 1)))))

    tries = [f for up in heights for f in (fit(up, s) for s in slants) if f is not None]
    if not tries:
        return None, None
    best = next((f for f in tries if f.behind <= behind-3 and f.out < out-5), min(tries, key=lambda f: f.behind))
    return (best, None) if best.behind <= behind and best.out <= out else (None, (best.behind, best.out))


def lifted(hold, points, strap):
    """The points of the mesh with the strap drawn out to the hand."""
    p = points[strap]
    s = np.clip(1-np.abs((p-hold.point)@hold.along)/TENT, 0, 1)*(p@hold.normal > hold.point@hold.normal-.12)
    points = points.copy()
    points[strap] += hold.normal*(hold.lift*(s*s*(3-2*s))**.8)[:, None]
    return points
