# SPDX-License-Identifier: MIT
"""Measure thumb opposition and finger support from the output bone matrices."""
from pathlib import Path
import sys

import bpy
from mathutils import Vector
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.options.animation import obj_to_rail
from nengine.options.engine_figure import create_dressed_figure, walk_to_engine_act
from nengine.solver import Walk
from nengine.solver.gait import SCALE
from nengine.solver.hands import DIGITS, THUMB_META, FINGER_META, finger_lengths
from nengine.solver.load_motion import MassCarry
from nengine.solver.terrain import RailGuide, TerrainWalk


def pads(pose, side):
    points = []
    for digit, meta in zip(DIGITS, (THUMB_META, *FINGER_META)):
        for segment in '123':
            name = digit+segment
            bone = pose.fingers['hand'+side+'_'+name]
            for fraction in (.5, 1.):
                points.append(bone @ (0., -meta['radius'], finger_lengths(name)*fraction, 1.))
    return np.array(points).reshape(5, 6, 4)


def check_ledge(local, sign, half):
    thumb, *fingers = local[:, -1, :3]
    fingers = np.asarray(fingers)
    assert abs(thumb[0]-sign*half[0]) < .001 and thumb[1] > -half[1]+.005
    assert np.all(np.abs(fingers[:, 1]+half[1]) < .001)
    assert np.all(np.abs(fingers[:, (0, 2)]) < half[[0, 2]])
    assert np.min(np.max(np.abs(local[:, :, :3])-half, axis=2)) > -.001


def boxes():
    walk = Walk(2.)
    for mass, size in ((.2, (.32, .16, .22)), (2., (.4, .21, .24)), (8., (.46, .23, .30))):
        motion = MassCarry(walk, mass, size=size)
        for frame in (54, motion.end, 0, 54):
            pose = motion.pose(frame)
            for sign, side in ((-1, 'R'), (1, 'L')):
                local = pads(pose, side) @ np.linalg.inv(pose.carry).T
                check_ledge(local, sign, motion.half)
                stats = motion.contacts[side]
                assert stats['final_penetration'] < stats['initial_penetration']
                assert stats['final_loss'] < stats['initial_loss']
    walk.carry_box = True
    half = np.array((.214, .115, .124))*SCALE
    for frame in (0, 75, walk.end):
        pose = walk.pose(frame)
        for sign, side in ((-1, 'R'), (1, 'L')):
            local = pads(pose, side) @ np.linalg.inv(pose.carry).T
            check_ledge(local, sign, half)
            for digit in range(5):
                slipped = local.copy()
                slipped[digit, :, 1 if digit else 0] -= .02
                with np.testing.assert_raises(AssertionError):
                    check_ledge(slipped, sign, half)


def check_bar(points, centre, axis, across, radius):
    rel = points[:, :, :3] - centre
    gap = np.linalg.norm(np.cross(rel, axis), axis=2)-radius
    # The native proxy uses full radii even at tapered fingertips.
    assert np.all(np.abs(gap.min(axis=1)) < .0035)
    span = rel.mean(axis=1) @ across
    assert span[0] < 0 and np.all(span[1:] > 0)


def rails():
    for side, sign, rise, radius in [('L', 1, 0., .010), ('R', -1, 0., .016),
                                     ('L', 1, .10, .019), ('R', -1, -.12, .024)]:
        start = np.array((sign*.43, 1.-rise, .4))
        end = np.array((sign*.43, 1.+rise, 2.))
        axis = (end-start)/np.linalg.norm(end-start)
        rail = RailGuide([start, end], radius=radius)
        plan = TerrainWalk(3., rail=rail)
        plan.finger_curl = 0.
        assert not plan.pose(plan.end).grips
        before = plan.pose(75)
        for t in (97, plan.end, 75):
            pose = plan.pose(t)
            if t == plan.end:
                continue
            assert set(pose.grips) == {side} and pose.grips[side][1] == 1.
            hand = pose.joints['hand'+side]
            np.testing.assert_allclose(-sign*hand[:3, 0], axis, atol=1e-7)
            samples = pads(pose, side)
            check_bar(samples, start, axis, hand[:3, 2], radius)
            with np.testing.assert_raises(AssertionError):
                check_bar(samples, start, axis, -hand[:3, 2], radius)
        np.testing.assert_array_equal(pads(pose, side), pads(before, side))
        release = next(t for t in range(135, 180) if 0.1 < plan.pose(t).grips.get(side, (None, 0))[1] < .9)
        easing = pads(plan.pose(release), side)
        plan.pose(0)
        np.testing.assert_array_equal(pads(plan.pose(release), side), easing)
    figure, _, _ = create_dressed_figure()
    act = walk_to_engine_act(figure, plan, clear_arms=False)
    translated = act.read(75)
    np.testing.assert_allclose(translated['handR'], before.joints['handR'], atol=1e-6)
    for digit in DIGITS:
        key = 'handR_'+digit+'3'
        np.testing.assert_allclose(translated[key], before.fingers[key], atol=1e-6)


def bevelled_rail():
    curve = bpy.data.curves.new('Rail', 'CURVE')
    curve.dimensions = '3D'
    curve.bevel_depth = .024
    spine = curve.splines.new('POLY')
    spine.points.add(1)
    for point, y in zip(spine.points, (0, -2)):
        point.co = (.5, y, 1., 1.)
    obj = bpy.data.objects.new('Rail', curve)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.update()
    guide = obj_to_rail(obj, Vector((0, 0, 0)), 0., 1.2, bpy.context.evaluated_depsgraph_get())
    np.testing.assert_allclose(guide.radius, .02, atol=.001)
    np.testing.assert_allclose(guide.pts[:, 1], 1/1.2, atol=1e-5)


boxes()
rails()
bevelled_rail()
print('PASS ledge support, bar opposition, rail dimensions, release, replay and planted grip faults')
