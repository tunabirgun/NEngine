# SPDX-License-Identifier: MIT
"""Shoe clearance and small corrections for floor contact in captured motion."""
import numpy as np

from .gait import ANKLE, BALL, HEEL, TOE, ease
from .rig import along, matrix, two_bone


# Outward and forward positions around the native footwear soles, in metres.
_OUTLINE = np.array(((-.028, -.030), (.028, -.030), (-.0165, -.047), (.0165, -.047),
                     (-.042, BALL), (.059, .104), (.059, .124), (-.045, .140), (.045, .156),
                     (-.035, .1675), (-.020, .178), (.020, .178)))


def shoe_points(ankle, toe, side):
    """Return the heel, ball and toe centres, then the sole outline, with the bend at the ball."""
    x = np.r_[0., 0., 0., _OUTLINE[:, 0]*(1 if side == 'L' else -1)]
    z = np.r_[-HEEL, BALL, BALL+TOE, _OUTLINE[:, 1]]
    points = ankle[:3, 3]+np.column_stack((x, np.full(len(x), -ANKLE), z))@ankle[:3, :3].T
    front = z > BALL
    points[front] = points[1]+np.column_stack((x, 0*x, z-BALL))[front]@toe[:3, :3].T
    return points


def settle(gap, low=.010, high=.030):
    """Close small capture gaps above the floor and return smoothly to the recorded height."""
    if gap <= low:
        return 0.
    if gap >= high:
        return gap
    u = (gap-low)/(high-low)
    return u*u*((3-2*u)*high+(u-1)*(high-low))


def clear_subframes(samples, allow=.0015):
    """Raise rolling feet slightly, since a sole dips when Blender interpolates two turned keys.

    Bones are interpolated relative to their parents, as in the baked rig.
    """
    from mathutils import Matrix
    for side in 'RL':
        chain = 'hips', 'thigh'+side, 'shin'+side, 'ankle'+side, 'toe'+side
        keys = []
        for s in samples:
            world = [Matrix(s[bone]) for bone in chain]
            keys.append(world[:1]+[p.inverted()@q for p, q in zip(world, world[1:])])
        gaps = [shoe_points(s['ankle'+side], s['toe'+side], side)[:, 1].min() for s in samples]
        lift = np.zeros(len(samples))
        for i, (a, b) in enumerate(zip(keys, keys[1:])):
            # Ignore feet in the air and motion that is already below the level floor.
            if min(gaps[i:i+2]) < -.001 or min(gaps[i:i+2]) > .02:
                continue
            hips, thigh, shin, ankle, toe = [p.lerp(q, .5) for p, q in zip(a, b)]
            ankle = hips@thigh@shin@ankle
            dip = -allow-shoe_points(np.array(ankle), np.array(ankle@toe), side)[:, 1].min()
            lift[i:i+2] = np.maximum(lift[i:i+2], dip)
        for i in np.flatnonzero(lift):
            for bone in ('ankle', 'toe'):
                m = samples[i][bone+side].copy()
                m[1, 3] += lift[i]
                samples[i][bone+side] = m


def stabilize_contacts(samples, fps, *, flat_floor=True):
    """Adjust the sampled legs in place. Keep the torso, partner and prop paths intact."""
    if len(samples) < 3:
        return
    for side in 'RL':
        ankles = np.stack([s['ankle'+side] for s in samples])
        local = np.array([[0., -ANKLE, z, 1.] for z in (-HEEL, BALL, BALL+TOE)])
        points = local @ ankles[:, :3].transpose(0, 2, 1)
        floor = points[:, :, 1] < .012
        # Track the slowest supporting marker through a heel-to-toe roll.
        speeds = np.linalg.norm(np.diff(points, axis=0), axis=-1)*fps
        support = floor[:-1] & floor[1:] & (speeds < .15)
        intervals = np.flatnonzero(np.diff(np.r_[False, support.any(axis=1), False]))
        for a, b in intervals.reshape(-1, 2):
            if b-a < .15*fps:
                continue
            marker = support[a:b].sum(axis=0).argmax()
            horizontal = points[a:b+1, marker][:, (0, 2)]
            shifts = np.median(horizontal, axis=0)-horizontal
            # Leave deliberate slides and pivots alone.
            if np.linalg.norm(shifts, axis=1).max() > .022:
                continue
            for t, (x, z) in enumerate(shifts, a):
                weight = ease(min(t-a if a else fps, b-t if b < len(samples)-1 else fps)/(.075*fps))
                if weight == 0:
                    continue
                joints = samples[t]
                hip, knee, ankle = (joints[k+side][:3, 3] for k in ('thigh', 'shin', 'ankle'))
                shift = weight*np.array((x, 0., z))
                size = shift@shift
                if size < 1e-16:
                    continue
                upper, lower = np.linalg.norm(knee-hip), np.linalg.norm(ankle-knee)
                # Stop at the leg's reach. Skipping single frames would make the foot jump.
                reach = ankle-hip
                slope = reach@shift
                spare = max(0., ((upper+lower)*(1-2e-4))**2-reach@reach)
                goal = ankle+min(1., (np.sqrt(slope*slope+size*spare)-slope)/size)*shift
                mid, _ = two_bone(hip, goal, upper, lower, knee-hip, soft_k=.0001)
                # Preserve captured roll even when the knee straightens.
                for bone, start, end in [('thigh', hip, mid), ('shin', mid, goal)]:
                    lateral = joints[bone+side][:3, 0]
                    joints[bone+side] = matrix(start, along(end-start, lateral))
                joints['knee'+side] = matrix(mid)
                for bone in ('ankle', 'toe'):
                    m = joints[bone+side].copy()
                    m[:3, 3] += goal-ankle
                    joints[bone+side] = m
    if flat_floor:
        clear_subframes(samples)
