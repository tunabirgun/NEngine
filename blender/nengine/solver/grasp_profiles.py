# SPDX-License-Identifier: MIT
"""Feix et al., GRASP, Figs. 4–5, doi:10.1109/THMS.2015.2470657.

The profile numbers and categories follow the paper. Dimensions, selection
thresholds and pose seeds are animation defaults in the native hand frame.
"""
from dataclasses import dataclass, replace
from functools import lru_cache
from math import isfinite
from numbers import Integral, Real
from types import MappingProxyType

import numpy as np

from .gait import SCALE
from .hands import DIGITS, HAND_POSES, hand_joints


@dataclass(frozen=True)
class GraspProfile:
    id: int
    name: str
    kind: str
    opposition: str
    thumb: str
    active: tuple[str, ...]
    geometry: str
    aperture: float
    length: float


# Primary contact digits use native numbering (thumb 0, index 1, little 4).
# Other digits should clear the object, including the thumb on a fixed hook.
_ROWS = (
    ('large_diameter', 'power', 'palm', 'abducted', '01234', 'cylinder', 0.068, 0.12),
    ('small_diameter', 'power', 'palm', 'abducted', '01234', 'cylinder', 0.018, 0.11),
    ('medium_wrap', 'power', 'palm', 'abducted', '01234', 'cylinder', 0.036, 0.11),
    ('adducted_thumb', 'power', 'palm', 'adducted', '1234', 'cylinder', 0.032, 0.16),
    ('light_tool', 'power', 'palm', 'adducted', '01234', 'cylinder', 0.016, 0.14),
    ('prismatic_4_finger', 'precision', 'pad', 'abducted', '01234', 'prism', 0.016, 0.095),
    ('prismatic_3_finger', 'precision', 'pad', 'abducted', '0123', 'prism', 0.014, 0.070),
    ('prismatic_2_finger', 'precision', 'pad', 'abducted', '012', 'prism', 0.012, 0.046),
    ('palmar_pinch', 'precision', 'pad', 'abducted', '01', 'prism', 0.01, 0.023),
    ('power_disk', 'power', 'palm', 'abducted', '01234', 'disk', 0.078, 0.022),
    ('power_sphere', 'power', 'palm', 'abducted', '01234', 'sphere', 0.070, 0.070),
    ('precision_disk', 'precision', 'pad', 'abducted', '01234', 'disk', 0.064, 0.014),
    ('precision_sphere', 'precision', 'pad', 'abducted', '01234', 'sphere', 0.062, 0.062),
    ('tripod', 'precision', 'pad', 'abducted', '012', 'sphere', 0.028, 0.028),
    ('fixed_hook', 'power', 'palm', 'adducted', '1234', 'cylinder', 0.014, 0.10),
    ('lateral', 'intermediate', 'side', 'adducted', '01', 'key', 0.004, 0.025),
    ('index_finger_extension', 'power', 'palm', 'adducted', '0234', 'cylinder', 0.028, 0.15),
    ('extension_type', 'power', 'pad', 'abducted', '01234', 'sheet', 0.018, 0.105),
    ('distal_type', 'power', 'pad', 'abducted', '01234', 'prism', 0.032, 0.094),
    ('writing_tripod', 'precision', 'side', 'abducted', '012', 'pen', 0.009, 0.14),
    ('tripod_variation', 'intermediate', 'side', 'abducted', '0123', 'pen', 0.012, 0.16),
    ('parallel_extension', 'precision', 'pad', 'adducted', '01234', 'sheet', 0.006, 0.11),
    ('adduction_grip', 'intermediate', 'side', 'abducted', '12', 'cylinder', 0.012, 0.10),
    ('tip_pinch', 'precision', 'pad', 'abducted', '01', 'prism', 0.004, 0.012),
    ('lateral_tripod', 'intermediate', 'side', 'adducted', '012', 'pen', 0.009, 0.13),
    ('sphere_4_finger', 'power', 'pad', 'abducted', '0123', 'sphere', 0.058, 0.058),
    ('quadpod', 'precision', 'pad', 'abducted', '0123', 'sphere', 0.044, 0.044),
    ('sphere_3_finger', 'power', 'pad', 'abducted', '012', 'sphere', 0.046, 0.046),
    ('stick', 'intermediate', 'side', 'adducted', '01', 'cylinder', 0.009, 0.11),
    ('palmar', 'power', 'palm', 'adducted', '01234', 'sheet', 0.016, 0.12),
    ('ring', 'power', 'pad', 'abducted', '01', 'cylinder', 0.035, 0.14),
    ('ventral', 'intermediate', 'side', 'adducted', '01', 'pen', 0.01, 0.14),
    ('inferior_pincer', 'precision', 'pad', 'abducted', '01', 'sphere', 0.024, 0.024),
)
GRASP_PROFILES = MappingProxyType({
    i: GraspProfile(i, name, kind, opposition, thumb, tuple(DIGITS[int(d)] for d in digits), geometry, aperture, length)
    for i, (name, kind, opposition, thumb, digits, geometry, aperture, length) in enumerate(_ROWS, 1)
})
_TASKS = {p.name: p.id for p in GRASP_PROFILES.values()}
_TASKS.update(write=20, hook=15, key=16, scissor=23, scissors=19, pinch=24)
_DEFAULTS = {'pen': 20, 'pinch': 24, 'key': 16, 'strap': 16, 'ring': 31}


def _dimensions(**values):
    for name, value in values.items():
        if value is not None and (isinstance(value, bool) or not isinstance(value, Real)
                                  or not isfinite(value) or value <= 0):
            raise ValueError(f'{name} must be positive and finite in metres')


def select_grasp(geometry='cylinder', *, diameter=None, width=None, thickness=None, length=None, task=None):
    """Choose a profile by object geometry or a named task at native bind scale."""
    _dimensions(diameter=diameter, width=width, thickness=thickness, length=length)
    if geometry not in (*_DEFAULTS, 'cylinder', 'bar', 'sphere', 'disk', 'disc', 'slab', 'prism', 'sheet'):
        raise ValueError('Unknown grasp geometry')
    if task is not None:
        if not isinstance(task, str):
            raise ValueError('Expected a grasp task name')
        task = task.lower().replace(' ', '_')
        if task in _TASKS:
            return GRASP_PROFILES[_TASKS[task]]
        if task not in ('power', 'precision'):
            raise ValueError('Unknown grasp task')
    d = diameter or thickness or .036
    span = length or width or .11
    if geometry in _DEFAULTS:
        number = _DEFAULTS[geometry]
    elif geometry == 'sphere':
        if task == 'power':
            number = 11
        elif d < .055:
            number = 14 if d < .035 else 27
        else:
            number = 13 if task == 'precision' else 11
    elif geometry in ('disk', 'disc'):
        if task != 'power' and d < .040:
            return replace(GRASP_PROFILES[24], geometry='disk', aperture=.036, length=.003)
        number = 12 if task == 'precision' or (task != 'power' and d < .055) else 10
    elif geometry == 'sheet':
        number = 18 if task == 'power' else 22
    elif geometry in ('slab', 'prism'):
        number = 24 if span < .018 else 9 if span < .032 else 8 if span < .056 else 7 if span < .078 else 6
    elif task == 'precision' or (task != 'power' and span < .048):
        number = 29 if d <= .014 else 31
    else:
        number = 2 if d <= .026 else 1 if d >= .055 else 3
    return GRASP_PROFILES[number]


@lru_cache(maxsize=128)
def _reach(angles):
    from ..engine.characters.hand_model import handShapeFromJoints
    from ..engine.characters.hand_motion import createReachGrasp
    from ..engine.js import Obj

    # The caller supplies the wrist transform. Only digit motion is sampled.
    shape = handShapeFromJoints(angles, (0., 0., 0.))
    return createReachGrasp(Obj(grasp=shape))


@dataclass(frozen=True)
class GraspFit:
    """Wrist-local object frame and signed gaps in metres, thumb to little."""
    profile: GraspProfile
    side: str
    angles: tuple[float, ...]
    center: tuple[float, ...]
    axis: tuple[float, ...] | None
    normal: tuple[float, ...] | None
    contact: tuple[float, ...]
    gaps: tuple[float, ...]

    @property
    def duration(self) -> float:
        """Rate-limited reach or release duration in seconds."""
        return _reach(self.angles).duration

    def sample(self, phase, *, release=False) -> tuple[float, ...]:
        """Return 21 radians from relaxed (0) through opening to contact (1), reversed on release."""
        if (isinstance(phase, bool) or not isinstance(phase, Real) or not 0 <= phase <= 1
                or not isinstance(release, bool)):
            raise ValueError('Expected phase in [0, 1] and a boolean release flag')
        u = 1.-float(phase) if release else float(phase)
        if u == 1.:
            return self.angles
        plan = _reach(self.angles)
        return tuple(plan.sample(u*plan.duration).joints)

    def bones(self, hand_matrix, phase=1., *, release=False):
        """Return the 15 native bones under a rigid wrist transform. The default is full contact."""
        from .dcgrasp import _inputs
        q, matrix = _inputs(self.sample(phase, release=release), hand_matrix, self.side)
        return hand_joints(matrix, self.side, -1 if self.side == 'R' else 1, q)


def _fit_bar(i, d, length):
    from ..engine.characters.hand_grasp import fitCylinderGrasp, fitScissorGrasp
    from ..engine.js import Obj

    opts = Obj(scale=SCALE, radius=d/2, half=length/2, tilt=0, seat=.054)
    if i == 23:
        return fitScissorGrasp(opts)
    if i == 1:
        opts.seat = .076
    elif i == 2 or (i == 3 and d < .032):
        opts.seat, opts.thumbSeed = .073, [0, 10, 0, 22]
        # Keep the thumb-side end of a short shaft near the index knuckle.
        opts.across = max(0., .030-length/(2*SCALE))
    elif i in (4, 5, 15, 17):
        opts.thumb = 'rest'
        opts.thumbSeed = {4: [17, -13, 14, 12], 5: [9, -14, 8, 6],
                          15: [16, -16, 6, 6], 17: [12, -13, 12, 10]}[i]
        opts.seat = .082 if i == 15 else .070
        if i == 17:
            opts.digits, opts.rest = [2, 3, 4], HAND_POSES['open'].tolist()
    elif i == 31:
        opts.digits, opts.rest = [1], HAND_POSES['open'].tolist()
        opts.across, opts.seat = .028, .085
    return fitCylinderGrasp(opts)


def _fit_round(i, d):
    from ..engine.characters.hand_grasp import fitSphereGrasp
    from ..engine.js import Obj

    opts = Obj(scale=SCALE, radius=d/2)
    if i != 11:
        opts.seat = .099 if i in (13, 27) else .084
        opts.arch = 12 if i in (13, 27) else 20
    if i in (26, 27, 28):
        opts.digits = [1, 2] if i == 28 else [1, 2, 3]
        opts.rest = HAND_POSES['open'].tolist()
    return fitSphereGrasp(opts)


def _fit_flat(i, width, thickness, length):
    from ..engine.characters.hand_grasp import fitKeyPinch, fitPinchGrasp
    from ..engine.js import Obj

    if i == 16:
        return fitKeyPinch(Obj(scale=SCALE, thickness=thickness, bowWidth=width, bowLength=length))
    style = {8: 'chuck', 9: 'precision', 24: 'precision'}.get(i, 'book')
    offset = {10: -.28*length, 18: -.012, 19: .20*length, 22: .25*length,
              24: .25*length, 30: -.32*length}.get(i, 0.)
    return fitPinchGrasp(Obj(scale=SCALE, thickness=thickness, size=[length, width],
                             style=style, offset=offset, edge=i == 22))


def _settle(angles, obj, active):
    """Close unsupported digits and relieve collisions against the actual solid."""
    from ..engine.characters.disc_grasp import leastSquares
    from ..engine.characters.hand_grasp import GRASP_CLEARANCE, graspGap
    from ..engine.characters.hand_model import (HAND_JOINT_LIMITS, digitGap, palmGap,
                                                solveDigitFrame, solveHandFrame)

    frame = solveHandFrame(angles)
    limits = np.asarray(HAND_JOINT_LIMITS)

    def self_gap(d):
        adjacent = min(digitGap(frame, d, other) for other in range(5) if other != d)
        return min(adjacent, palmGap(frame, d, angles.tolist()))

    for d, name in enumerate(DIGITS):
        gap = graspGap(frame, d, obj)
        contact = name in active
        on_target = -.0001 <= gap <= .0007 if contact else gap >= .001
        if on_target and self_gap(d) >= 0.:
            continue
        segment = slice(4*d, 4*d+4)
        seed = angles[segment].copy()
        lo, hi = limits[segment].T

        def residual(values):
            angles[segment] = np.clip(values, lo, hi)
            solveDigitFrame(angles, d, frame)
            error = graspGap(frame, d, obj) - (GRASP_CLEARANCE if contact else .002)
            buried = min(self_gap(d)-.0001, 0.)
            return [1000*(error if contact else min(error, 0.)), 3000*buried,
                    *(angles[segment]-seed), *(values-angles[segment])]

        values = seed.tolist()
        leastSquares(residual, values, 18)
        residual(values)
    return tuple(graspGap(frame, digit, obj)*SCALE for digit in range(5))


@lru_cache(maxsize=128)
def _fit(profile, diameter, width, thickness, length):
    from ..engine.characters.hand_grasp import fitPinchGrasp, fitTripodGrasp, graspCylinder, graspSphere
    from ..engine.js import Obj

    i, geometry = profile.id, profile.geometry
    d = diameter or profile.aperture
    span = length or profile.length
    if geometry == 'disk' and i == 24:
        from ..engine.characters.disc_grasp import fitDiscGrasp
        t = thickness or span
        if d/SCALE > .012 and .001 < t/SCALE < .040:
            fit = fitDiscGrasp(Obj(radius=d/(2*SCALE), thickness=t/SCALE))
        else:
            # Outside the board-disc fitter's size range, pinch across the diameter.
            fit = fitPinchGrasp(Obj(scale=SCALE, thickness=d, size=[d, t]))
    elif i in (14, 21, 33):
        fit = fitPinchGrasp(Obj(scale=SCALE, thickness=d, style='precision' if i == 33 else 'chuck',
                                size=[d, max(.05, d)]))
    elif geometry == 'sphere':
        fit = _fit_round(i, d)
    elif i in (29, 32):
        fit = fitPinchGrasp(Obj(scale=SCALE, thickness=d, style='lateral', size=[d, d]))
    elif geometry == 'pen':
        fit = fitTripodGrasp(Obj(scale=SCALE, radius=d/2, half=span/2))
    elif geometry == 'cylinder':
        fit = _fit_bar(i, diameter or thickness or profile.aperture, span)
    elif geometry == 'disk':
        t = thickness or span
        fit = _fit_flat(i, d, t, d)
    else:
        w = width or span
        a = length or min(w, .05)
        fit = _fit_flat(i, w, thickness or d, a)

    obj = fit.object
    angles = np.asarray(fit.shape.joints).copy()
    if geometry == 'disk' and i != 24:
        # Move the round face toward the little finger from the two-pad pinch centre.
        center = np.asarray(obj.center) - np.sign(obj.across[0])*.008*np.asarray(obj.across)
        obj = graspCylinder(Obj(center=center, axis=obj.normal, radius=d/(2*SCALE), half=t/(2*SCALE)))
    elif geometry == 'disk' and obj.kind == 'slab':
        obj = graspCylinder(Obj(center=obj.center, axis=fit.grip.along, radius=d/(2*SCALE), half=t/(2*SCALE)))
    elif i in (14, 33):
        obj = graspSphere(Obj(center=obj.center, radius=d/(2*SCALE)))
    elif i in (21, 29, 32):
        axis = obj.axis if i == 29 else obj.across
        obj = graspCylinder(Obj(center=obj.center, axis=axis, radius=d/(2*SCALE), half=span/(2*SCALE)))
        if i != 21:
            angles[8:20] = HAND_POSES['relaxed' if i == 29 else 'open'][8:20]
    elif i == 7:
        angles[16:20] = HAND_POSES['relaxed'][16:20]
    elif i == 25:
        angles[12:20] = HAND_POSES['fist'][12:20]
        angles[1] = np.radians(7.)
    gaps = _settle(angles, obj, profile.active)
    return tuple(map(float, angles)), obj, obj.center if geometry == 'disk' else fit.shape.contact, gaps


def fit_grasp(profile_id=None, *, geometry=None, side='R', diameter=None, width=None,
              thickness=None, length=None, task=None):
    """Fit a numbered GRASP type or infer it from geometry and task. Sizes are full lengths in metres."""
    if side not in ('R', 'L'):
        raise ValueError("Expected side 'R' or 'L'")
    if profile_id is None:
        profile = select_grasp(geometry or 'cylinder', diameter=diameter, width=width,
                               thickness=thickness, length=length, task=task)
    else:
        if isinstance(profile_id, bool) or not isinstance(profile_id, Integral) or profile_id not in GRASP_PROFILES:
            raise ValueError('Expected a GRASP profile number from 1 to 33')
        if task is not None or geometry is not None:
            raise ValueError('Choose a profile number or automatic selection by geometry and task')
        profile = GRASP_PROFILES[profile_id]
        _dimensions(diameter=diameter, width=width, thickness=thickness, length=length)
    angles, obj, contact, gaps = _fit(profile, diameter, width, thickness, length)

    def mirrored(v, scale=1.):
        return tuple(float(x) for x in np.asarray(v)*scale*((-1 if side == 'L' else 1), 1, 1))

    return GraspFit(profile, side, angles, mirrored(obj.center, SCALE),
                    mirrored(obj.axis) if obj.kind != 'sphere' else None,
                    mirrored(obj.normal) if obj.kind == 'slab' else None, mirrored(contact, SCALE), gaps)
