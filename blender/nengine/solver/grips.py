# SPDX-License-Identifier: MIT
"""Object-relative grips for the native skeleton, in metres at bind scale."""
from functools import lru_cache
from math import radians

import numpy as np

from .dcgrasp import refine_hand_pose
from .gait import SCALE
from .hands import HAND_POSES
from .rig import matrix, ry


@lru_cache(maxsize=32)
def bar_grip(radius, length):
    """Fit the rod along hand X, with the thumb on the wrist side of its axis."""
    from .grasp_profiles import fit_grasp

    if not np.isfinite(radius) or radius <= 0:
        raise ValueError("Expected a positive bar radius in metres")
    # The native hand and translated fitter share the same 21 joint coordinates.
    fit = fit_grasp(geometry='cylinder', diameter=2*radius, length=length)
    centre = np.asarray(fit.center)
    angles = np.asarray(fit.angles)
    centre.flags.writeable = angles.flags.writeable = False
    return centre, angles


def box_distance(points, half):
    d = np.abs(points)-half
    return np.linalg.norm(np.maximum(d, 0.), axis=-1)+np.minimum(d.max(axis=-1), 0.)


def ledge_grip(half, side, load, refine=True):
    """Support the underside with four pads and brace the side with the thumb."""
    sign = -1 if side == 'R' else 1
    # Approach the lower edge diagonally, keeping the forearm outside the wall.
    rotation = ry(-sign*radians(27)) @ np.diag((-1., -1., 1.))
    wrist = (sign*(half[0]+.008*SCALE), -half[1]-.021, -min(.046, half[2]*.5))
    hand = matrix(wrist, rotation)
    q = HAND_POSES['open'] + .15*load*(HAND_POSES['rest']-HAND_POSES['open'])
    q[:4] = HAND_POSES['rest'][:4]
    stats = {}
    if refine:
        # DCGrasp attenuates distant targets. Keep the proximal segments free
        # of pressure while retaining the collision penalty over every sample.
        profile = np.tile((.05, .05, .05, .05, .002, .0005), 5)
        q, stats = refine_hand_pose(q, hand, side, lambda p: box_distance(p, half), profile,
                                    max_delta=.16, step=.03, iterations=12, collision_weight=25)
    return hand, q, stats


CRATE_SIZE = (.42*SCALE, .23*SCALE, .24*SCALE)
CRATE_RIM = .004*SCALE


@lru_cache(maxsize=2)
def crate_grip(side):
    half = .5*np.array(CRATE_SIZE) + (CRATE_RIM, 0, CRATE_RIM)
    hand, q, _ = ledge_grip(half, side, 1.)
    hand.flags.writeable = q.flags.writeable = False
    return hand, q
