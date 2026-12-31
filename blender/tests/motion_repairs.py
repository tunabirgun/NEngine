# SPDX-License-Identifier: GPL-3.0-or-later
"""Regressions for close traffic, starts, holds, gestures and the body adapter."""
from pathlib import Path
import sys
import unittest

import bpy
import numpy as np
from numpy.linalg import norm

from nengine.engine import index as engine
from nengine.engine.characters import pets
from nengine.engine.js import Obj
from nengine.scene.gnm import bake_gnm_body
from nengine.solver.hand_holds import MOUTH_IN_HEAD
from nengine.solver.movement import Bend, Gesture
from nengine.solver.partners import Contact, Follow, lead, palm
from nengine.solver.posture import Route, Stand, Still
from nengine.solver.traffic import Pace, Traffic


def alley(w):
    return Traffic([[(-5, 1), (-w/2, 9)], [(w/2, -1), (9, 6-w/2)], [(-w/2, 6+w/2), (9, 9)]])


def groups(order):
    lanes = [((-14+.9*(i % 6), 3+.9*(i//6)), (24, 0)) for i in range(12)]
    lanes += [((3+.9*(i//6), 13-.9*(i % 6)), (0, -24)) for i in range(12)]
    scene = Traffic()
    paces = [Pace(age=a) for a in np.random.default_rng(9).uniform(20, 70, 24)]
    movers = []
    for i in order:
        start, delta = lanes[i]
        movers.append(scene.walk(f'p{i}', start, np.add(start, delta), at=2., pace=paces[i]))
    t = np.arange(0., max(m.end for m in movers)+1., 1/24)
    p = np.array([[m.place(x)[:2] for x in t] for m in movers])
    i, j = np.triu_indices(len(movers), 1)
    assert norm(p[i]-p[j], axis=2).min() >= .799


class Motion(unittest.TestCase):
    def test_hop(self):
        for step in (.68, .72, .74):
            m = Route([([(0, 0), (0, 7)], step*117/60, 0.)], seed=1, step_length=step)
            hips = np.stack([m.joints(t)['hips'][:3, 3] for t in np.arange(.3, m.end-.3, 1/120)])
            self.assertLess(abs(np.diff(hips[:, 1], 2)).max(), .008)

    def test_waiting(self):
        s = Traffic()
        s.walk('a', (0, 0), (0, 8), at=20.)
        with self.assertRaises(ValueError):
            s.still('too early', (0, 0), duration=2.)
        with self.assertRaises(ValueError):
            s.still('too late', (0, 8), at=40.)
        other = s.walk('b', (-6, 8), (6, 8), at=40.)
        self.assertGreaterEqual(min(norm(np.subtract(other.place(t)[:2], (0, 8)))
                                     for t in np.arange(40, other.end, .03)), .8)

    def test_linger(self):
        s = Traffic()
        a = s.walk('a', (0, 0), (0, 8), at=2., linger=3.)
        with self.assertRaises(ValueError):
            s.still('too soon', (0, 8), at=a.end+2.)
        s.still('gone', (0, 8), at=a.end+3.1)

    def test_passer(self):
        for wait in (3., 0.):
            s = Traffic()
            s.reserve('crossing', [(3., -5, 8.), (11., 5, 8.)], .8)
            m = s.walk('a', (0, 0), (0, 8), wait=wait, pace=Pace())
            self.assertEqual(m.legs[0][0] > 0., wait > 0.)
            t = np.arange(3., 11., .01)
            self.assertGreaterEqual(min(norm(np.subtract(m.place(x)[:2], ((x-7)*1.25, 8.))) for x in t), .8)

    def test_crowd(self):
        front = np.arange(24).reshape(4, 6)[:, ::-1].ravel()
        for order in (front, np.arange(24), *(np.random.default_rng(seed).permutation(24) for seed in (1, 2))):
            groups(order)

    def test_narrow(self):
        for w in (1., 1.2, 1.4):
            lane = alley(w)
            m = lane.walk('corner', (0., 0.), (6., 6.))
            path = np.array([m.place(t)[:2] for t in np.arange(0., m.end, 1/120)])
            for lo, hi in lane.boxes:
                self.assertGreaterEqual(np.maximum(path-hi, lo-path).max(axis=1).min(), .4)
        gate = Traffic([[(-12, 3.8), (2.55, 4.2)], [(3.45, 3.8), (12, 4.2)]])
        gate.walk('gate', (0, 0), (0, 8))

    def test_turn(self):
        m = Route([([(0, 0), (0, 5), (5, 5)], 1.38, 0.)], smooth_m=.06, step_length=.69)
        yaw = np.unwrap([m.place(t)[2] for t in np.arange(0, m.end, 1/120)])
        self.assertLessEqual(np.degrees(abs(np.diff(yaw))).max()*120, 266.)

    def test_bend(self):
        s = Traffic()
        m = s.walk('w', (0, 0), (0, 14))
        with self.assertRaisesRegex(ValueError, 'ramp'):
            Bend(m, ((-1.5, 6.8), (.1, 7.2)), side=1)
        with self.assertRaisesRegex(ValueError, 'start'):
            Bend(m, ((-.1, 1.), (-.08, 1.2)), side=1)
        b = Bend(m, ((-1.5, 6.8), (-.06, 7.2)), side=1)
        t = np.arange(1., b.end-1., 1/120)
        poses = [b.joints(x) for x in t]
        v = np.array([j['hips'][1, 3] for j in poses])
        mid = np.array([b.place(x) for x in t])
        for side in 'LR':
            thigh, shin, ankle = (np.stack([j[k+side][:3, 3] for j in poses])
                                  for k in ('thigh', 'shin', 'ankle'))
            upper, lower = shin-thigh, ankle-shin
            cosine = (upper*lower).sum(1)/(norm(upper, axis=1)*norm(lower, axis=1))
            self.assertGreater(np.degrees(np.arccos(cosine.max())), 7.4)
        self.assertLess(np.max(abs(np.diff(v)))*120, .85)
        self.assertLess(np.max(abs(np.diff(v, 2))), .008)
        track = s.tracks['w'][0]
        self.assertAlmostEqual(track[:, 1].max(), .34)
        direction = np.gradient(mid[:, :2], axis=0)
        self.assertLess(np.max(abs(np.arctan2(*direction.T)-mid[:, 2])), .02)

    def test_bend_collision(self):
        s = Traffic()
        m = s.walk('w', (0, 0), (0, 14))
        s.still('waiting', (1., 7.))
        before = s.tracks['w'][0].copy()
        with self.assertRaises(ValueError):
            Bend(m, ((-1.5, 6.8), (-.06, 7.2)), side=1)
        np.testing.assert_array_equal(s.tracks['w'][0], before)

    def test_idle_gesture(self):
        times = np.random.default_rng(2).uniform(1, 40, 40)
        s = Traffic()
        for i, a in enumerate(times):
            m = s.still(f'p{i}', (float(i), 0.))
            g = Gesture(m, 'R', ('pay', 'point', 'drink', 'phone')[i % 4], a, a+6)
            g.check(12)

    def test_sweep(self):
        # The direct hinge interpolation clips a small pouch in front of the hip.
        m = Still(Stand(3))
        for side, sign in (('L', 1), ('R', -1)):
            chest = m.joints(.55)['thoracic']
            pouch = (chest @ (.17*sign, -.23, .305, 1.))[:3]
            phone = Gesture(m, side, 'phone', 0., 4., bags=[(*pouch, .025)])
            wrist = phone.joints(.55)['hand'+side][:3, 3]
            self.assertGreater(norm(wrist-pouch), .05)

    def test_sip(self):
        for m in (Still(Stand(3)), Traffic().walk('walk', (0, 0), (0, 8))):
            for side in 'LR':
                g = Gesture(m, side, 'drink', 0., 4.)
                g.check()
                j = g.joints(2.)
                mouth = (j['head'] @ (*MOUTH_IN_HEAD, 1.))[:3]
                self.assertLess(norm(palm(g, side, 2.)/m.s-mouth), .11)
                cup = j['hand'+side] @ g.grip.place
                d = mouth - (cup @ (0., .057, 0., 1.))[:3]
                axial = d @ cup[:3, 1]
                gap = np.hypot(axial, norm(d-axial*cup[:3, 1])-.041)
                self.assertLess(gap, .007)
                series = [g.joints(x) for x in np.arange(1.8, 2.2, 1/120)]
                v = np.array([j['hand'+side][:3, 3] - j['elbow'+side][:3, 3] for j in series])
                self.assertLess(norm(np.diff(v, axis=0), axis=1).max(), .02)

    def test_lowering_cup(self):
        for height in (1.55, 1.72, 1.95):
            walker = Traffic().walk('w', (0., 0.), (0., 10.), pace=Pace(40, height))
            drink = Gesture(walker, 'L', 'drink', .5, 4.5)
            drink.check()
            for x in np.arange(3.5, 4.5, 1/120):
                drink.joints(x)

    def test_contact(self):
        m = Still(Stand(3))
        inside = lambda t: m.joints(t)['lumbar'][:3, 3]+(-.05, .05, 0.)
        with self.assertRaises(ValueError):
            Contact(m, 'R', inside).joints(1.)

    def test_reach(self):
        m = Still(Stand(3))
        with self.assertRaisesRegex(ValueError, 'fast'):
            Gesture(m, 'L', 'point', 0., 2., fade=.08).joints(.04)
        target = (-.33, 1.18, .47)
        g = Gesture(m, 'R', 'pay', 0., 4., target=target)
        np.testing.assert_allclose(palm(g, 'R', 2.), target, atol=.002)
        mark = bpy.data.objects.new('Payment', None)
        mark.matrix_world.translation = (target[0], -target[2], target[1])
        by_object = Gesture(m, 'R', 'pay', 0., 4., target=mark)
        np.testing.assert_allclose(palm(by_object, 'R', 2.), target, atol=.002)
        with self.assertRaisesRegex(ValueError, 'reach'):
            Gesture(m, 'R', 'pay', 0., 4., target=(0., 1., 5.)).joints(2.)

    def test_sniff(self):
        owner = Route([([(0, 0), (0, 4)], 1.3, 0.), ([(0, 4), (0, 8)], 1.3, 8.)])
        class Sniff:
            startFrame, endFrame, fps = 0., 720., 60.
            def pose(self, f):
                z = min(f, 300.)/75 + max(f-420., 0.)/75
                return Obj(root=Obj(x=.65, z=z, yaw=0.))
        d = Follow(owner, Sniff(), gap=1.)
        ts = np.arange(0, owner.end, 1/240)
        clock = np.array([d.when(t) for t in ts])
        self.assertLess(np.diff(clock).max(), 1.)
        self.assertGreaterEqual(((clock > 300) & (clock < 420)).sum(), 240)
        walking = Route([([(0, 0), (0, 8)], 1.3, 0.)])
        with self.assertRaisesRegex(ValueError, 'pause'):
            Follow(walking, Sniff(), gap=1.)

    def test_paws(self):
        kit = engine.core.createAtelier()
        pet = pets.createPet(kit, kit.group(), Obj(species='dog', variant='terrier'))
        owner = Route([([(0, 0), (0, 4)], 1.3, 0.), ([(0, 4), (0, 8)], 1.3, 8.)])
        plan = pets.planPetWalk(pet, Obj(waypoints=[[.7, 0.], [.7, 8.]], startFrame=0, endFrame=720, fps=60))
        d = Follow(owner, plan, gap=1.)
        idle = [d.pose(t) for t in np.arange(5.7, 7.9, .05)]
        self.assertTrue(all(f.planted for p in idle for f in p.feet))
        self.assertGreater(np.ptp([p.spine.chestExpand for p in idle]), .001)
        for k in range(4):
            self.assertLess(np.ptp([p.feet[k].pos for p in idle], axis=0).max(), .001)
        times = np.arange(1.5, 3., 1/60)
        ratios = np.diff([d.when(t) for t in times])
        np.testing.assert_allclose(ratios, 1., atol=.01)
        self.assertEqual(len(d.plans), 2)
        fast = pets.planPetWalk(pet, Obj(waypoints=[[.7, 0.], [.7, 8.]], startFrame=0, endFrame=300, fps=60))
        again = Follow(owner, fast, gap=1., pet=pet)
        self.assertEqual([w.numCycles for w in d.plans], [w.numCycles for w in again.plans])
        for t in times[::-1]:
            np.testing.assert_allclose(d.pose(t).feet[0].pos, again.pose(t).feet[0].pos, atol=1e-6)

    def test_departure(self):
        """A follower keeps its leader's departure when others join the same file."""
        class Dog:
            startFrame, endFrame, fps = 0., 480., 60.
            def pose(self, f):
                return Obj(root=Obj(x=.7, z=f/60, yaw=0.))
        s = Traffic()
        owner = s.walk('owner', (0, 0), (0, 8), at=1., appear=True, linger=0.)
        before = owner.legs[0][0]
        dog = Follow(owner, Dog(), gap=1.)
        with self.assertRaisesRegex(ValueError, 'owner'):  # the newcomer has to choose another time or place
            s.walk('ahead', (0, 2.), (0, 10.), at=1., pace=Pace(80, seed=2), appear=True, linger=0.)
        self.assertEqual(owner.legs[0][0], before)
        for t in np.arange(1., owner.end, .1):
            self.assertLess(norm(np.subtract(dog.place(t)[:2], owner.place(t)[:2])), 1.)

    def test_slower(self):
        """A walk slowed for an occupied goal also shortens its steps."""
        s = Traffic()
        s.reserve('crossing', [(0., -3., 8.), (6., 0., 8.), (7., 0., 8.), (12., 5., 8.)], .8)
        pace = Pace(seed=3)
        m = s.walk('late', (0, 0), (0, 8), at=0., pace=pace, wait=0.)
        walk = m.legs[0][1]
        cadence = 60*walk.fps/np.median(np.diff(walk.strikes[1:-1]))
        slowed = walk.speed*pace.scale/pace.speed
        self.assertLess(slowed, .95)
        self.assertGreater(cadence/pace.cadence, 1.1*slowed)

    def test_lead(self):
        a, b = (0., 1., 0.), (.75, 1., 0.)
        with self.assertRaises(ValueError):
            lead(a, b, length=.7)
        cord = lead(a, b, length=1.3)
        np.testing.assert_allclose(cord[[0, -1]], [a, b])
        self.assertAlmostEqual(norm(np.diff(cord, axis=0), axis=1).sum(), 1.3, places=4)
        self.assertLess(abs(cord[:, 1].min()-.6), .1)

    def test_spread(self):
        s = Traffic()
        walks = [s.walk(f'n{i}', (i, 0), (i, 12)) for i in range(12)]
        self.assertGreater(np.std([m.legs[0][1].speed for m in walks]), .08)
        self.assertGreater(np.ptp([m.legs[0][1].strikes[0] for m in walks]), 5.)
        speeds = [Pace(25, seed=i).speed for i in range(300)]
        self.assertTrue(.14 < np.std(speeds) < .2)
        family = Pace.family(Pace(9, company=2), Pace(35, company=2))
        self.assertEqual(family[0].speed, family[1].speed)
        self.assertNotEqual(family[0].step, family[1].step)
        for a in (5, 8, 12, 18, 35, 80, 95):
            for hurry in (-1., 0., 1.):
                for load, count in (('none', 2), ('heavy', 5), ('cart', 4)):
                    p = Pace(a, Pace(a).scale * 1.72 * 1.12, hurry, load, count)
                    self.assertTrue(.5 <= p.speed <= 1.92 and 70 <= p.cadence <= 150)
                    self.assertAlmostEqual(p.cadence*p.step/60, p.speed)

    def test_arrival(self):
        m = Traffic().walk('w', (0, 0), (0, 5))
        j = [m.joints(t) for t in np.arange(m.end+1., m.end+51., .25)]
        self.assertGreater(np.ptp([v['hips'][0, 3] for v in j]), .02)
        for s in 'LR':
            self.assertLess(np.ptp([v['ankle'+s][:3, 3] for v in j], axis=0).max(), .001)

    def test_yard(self):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.mesh.primitive_cube_add(size=20., location=(0, 0, -9.995))
        name = bpy.context.object.name
        s = Traffic.from_scene(bpy.context.evaluated_depsgraph_get())
        for place in (lambda: s.walk('through', (0, 0), (0, 6)), lambda: s.still('here', (0, 0))):
            with self.assertRaises(ValueError) as error:
                place()
            self.assertIn(name, str(error.exception))
        Traffic.from_scene(bpy.context.evaluated_depsgraph_get(), floor=.01).walk('through', (0, 0), (0, 6))

    def test_bake(self):
        if '--' not in sys.argv:
            self.skipTest('Pass the fitted body file')
        body = Path(sys.argv[-1])
        bpy.ops.wm.read_factory_settings(use_empty=True)
        for mover in (Traffic().walk('w', (0, 0), (0, 2), pace=Pace(height=1.55)),
                      Gesture(Traffic().still('g', (0, 0), duration=4.), 'R', 'phone', 0., 4.)):
            rig = bake_gnm_body(body, mover, outfit=None, shoes=None, hair='none')
            scene = bpy.context.scene
            start, end = rig.animation_data.action.frame_range
            self.assertAlmostEqual(start, scene.frame_start)
            self.assertAlmostEqual(end-start, mover.end*scene.render.fps/scene.render.fps_base, places=4)
            np.testing.assert_allclose(rig.scale, mover.s, atol=1e-6)


if __name__ == '__main__':
    result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Motion))
    if not result.wasSuccessful():
        raise AssertionError('Motion regressions')
