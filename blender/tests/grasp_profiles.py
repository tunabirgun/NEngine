# SPDX-License-Identifier: MIT
"""Check the Blender API, source vocabulary parity and all numbered hand fits."""
from ast import literal_eval
from dataclasses import replace
from pathlib import Path
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from nengine import api
from nengine.solver.hands import DIGITS
from nengine.engine.characters.hand_model import (
    HAND_JOINT_LIMITS, HAND_RATE_LIMITS, clampHandJoints, digitGap, palmGap, solveHandFrame,
)
from nengine.engine.characters.hand_motion import gripAperture
from nengine.engine.characters.hand_poses import HAND_POSES


def contacts(fit):
    assert len(fit.gaps) == 5 and min(fit.gaps) >= -.001
    for digit, gap in zip(DIGITS, fit.gaps):
        if digit in fit.profile.active:
            assert abs(gap) < .001, (fit.profile.name, digit, gap)
        else:
            assert gap > 0., (fit.profile.name, digit, gap)


def rates(samples, seconds):
    speed = np.abs(np.diff(samples, axis=0))*(len(samples)-1)/seconds
    assert np.all(speed <= HAND_RATE_LIMITS.everyday)


def transition(fit):
    phases = np.linspace(0., 1., 65)
    samples = [fit.sample(u) for u in phases]
    assert samples[0] == tuple(HAND_POSES.relaxed.joints)
    assert samples[-1] == fit.angles
    assert np.isfinite(fit.duration) and fit.duration > 0.
    rates(samples, fit.duration)
    with np.testing.assert_raises(AssertionError):
        rates(samples, .5*fit.duration)
    apertures = []
    for u, angles in zip(phases, samples):
        assert list(angles) == clampHandJoints(list(angles)), (fit.profile.name, u)
        frame = solveHandFrame(angles)
        for d in range(5):
            assert palmGap(frame, d, angles) >= -.0001, (fit.profile.name, u, d)
            for other in range(d):
                assert digitGap(frame, d, other) >= -.0001, (fit.profile.name, u, d, other)
        apertures.append(gripAperture(api.Obj(joints=angles)))
    assert .72 <= phases[np.argmax(apertures)] <= .81
    assert max(apertures) > max(apertures[0], apertures[-1])+.005
    assert [fit.sample(u, release=True) for u in phases] == samples[::-1]
    for index in (57, 0, 48, 64, 23, 57):
        assert fit.sample(phases[index]) == samples[index]


def check_profiles():
    assert {'GRASP_PROFILES', 'fit_grasp', 'select_grasp'} <= set(api.__all__)
    assert list(api.GRASP_PROFILES) == list(range(1, 34))
    js = (ROOT.parent / 'src/characters/grasp_types.js').read_text()
    entries = [literal_eval(line.strip().rstrip(',')) for line in js.splitlines()
               if line.startswith('  [') and line[3].isdigit()]
    assert len(entries) == 33
    lower, upper = np.array(HAND_JOINT_LIMITS).T
    mirror = np.diag((-1., 1., 1., 1.))
    poses = set()
    for i, name, kind, opposition, thumb, digits, geometry, aperture, length in entries:
        profile = api.GRASP_PROFILES[i]
        assert (profile.name, profile.kind, profile.opposition, profile.thumb) == (name, kind, opposition, thumb)
        assert (profile.geometry, profile.aperture, profile.length) == (geometry, aperture, length)
        assert profile.active == tuple(DIGITS[int(d)] for d in digits)
        assert api.select_grasp(task=name) == profile
        fit = api.fit_grasp(i)
        assert fit.profile == profile and len(fit.angles) == 21
        assert np.all(lower <= fit.angles) and np.all(fit.angles <= upper)
        contacts(fit)
        transition(fit)
        poses.add(fit.angles)
        left = api.fit_grasp(i, side='L')
        np.testing.assert_allclose(left.center, mirror[:3, :3] @ fit.center)
        for phase in (0., .75, 1.):
            right_bones = fit.bones(np.eye(4), phase)
            left_bones = left.bones(np.eye(4), 1.-phase, release=True)
            assert len(right_bones) == len(left_bones) == 15
            for key, bone in right_bones.items():
                np.testing.assert_allclose(left_bones[key.replace('handR', 'handL')], mirror @ bone @ mirror)
        shifted = list(fit.gaps)
        shifted[DIGITS.index(profile.active[0])] += .020
        with np.testing.assert_raises(AssertionError):
            contacts(replace(fit, gaps=tuple(shifted)))
    assert len(poses) == 33


def check_sizes():
    for geometry, task, values, expected in (
            ('bar', None, (.026, .035, .055), (2, 3, 1)),
            ('cylinder', 'precision', (.010, .014, .016), (29, 29, 31)),
            ('sphere', None, (.028, .035, .055), (14, 27, 11)),
            ('sphere', 'power', (.028, .035, .055), (11, 11, 11)),
            ('sphere', 'precision', (.028, .035, .055), (14, 27, 13)),
            ('disk', None, (.025, .040, .055), (24, 12, 10)),
            ('prism', None, (.012, .023, .046, .070, .095), (24, 9, 8, 7, 6))):
        for size, number in zip(values, expected):
            dims = dict(length=size) if geometry == 'prism' else dict(diameter=size)
            assert api.select_grasp(geometry, task=task, **dims).id == number
    assert api.select_grasp('prism', length=.07, width=.02).id == 7
    for geometry, number in [('disk', 24), ('sheet', 22), ('key', 16), ('pen', 20), ('pinch', 24)]:
        assert api.select_grasp(geometry).id == number
    for diameter, thickness in ((.018, .0018), (.025, .002), (.038, .004)):
        coin = api.fit_grasp(geometry='disc', diameter=diameter, thickness=thickness)
        assert coin.profile.id == 24 and coin.profile.geometry == 'disk' and coin.normal is None
        assert np.isclose(np.linalg.norm(coin.axis), 1.)
        contacts(coin)
    for diameter, length, number in ((.010, .026, 29), (.022, .047, 31), (.022, .048, 2)):
        short = api.fit_grasp(geometry='bar', diameter=diameter, length=length)
        assert short.profile.id == number
        contacts(short)
    fits = [api.fit_grasp(geometry='bar', diameter=d) for d in (.020, .032, .038, .048)]
    assert len({fit.angles for fit in fits}) == len(fits)
    for fit in fits:
        contacts(fit)
    for phase in (-.1, 1.01, np.nan, np.inf, None, True):
        with np.testing.assert_raises(ValueError):
            fits[0].sample(phase)
    for args in (dict(profile_id=0), dict(profile_id=34), dict(profile_id=True), dict(side='right'),
                 dict(geometry='unknown'), dict(diameter=np.inf), dict(width=0.), dict(length=-1.)):
        with np.testing.assert_raises(ValueError):
            api.fit_grasp(**args)


check_profiles()
check_sizes()
print('PASS 33 profiles, reach and release, joint rates, clearance, mirroring, size selection and planted faults')
