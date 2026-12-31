# SPDX-License-Identifier: GPL-3.0-or-later
"""Collision, pace and contact regressions for the native movement layers."""
from time import perf_counter

import bpy
import numpy as np
from numpy.linalg import norm

from nengine.engine import index as engine
from nengine.engine.characters import pets
from nengine.engine.js import Obj
from nengine.scene.tailor import COLUMNS, ROWS
from nengine.solver import hem, natural_pose as natural
from nengine.solver.footplant import shoe_points
from nengine.solver.movement import Bend, Gesture
from nengine.solver.partners import Contact, Follow, alongside, lead, palm
from nengine.solver.posture import Route, Stand, Still
from nengine.solver.traffic import Pace, Traffic


def rejects(reason, fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except ValueError as exc:
        assert reason in str(exc), str(exc)
    else:
        raise AssertionError(f'Expected rejection for {reason}')


def path(m, times):
    return np.array([m.place(t)[:2] for t in times])


def distance(points, box):
    return norm(np.maximum(0, np.maximum(box[0]-points, points-box[1])), axis=-1)


def traffic():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    def cube(xyz, size):
        bpy.ops.mesh.primitive_cube_add(size=size, location=xyz)
        return bpy.context.object
    floor = cube((0, 0, -10), 20)
    above = cube((0, -3, 4), 1)
    explicit = cube((0, 0, 1), 1)
    tiny = cube((-.1, -6, .5), .01)
    post = cube((0, -4, .5), .8)
    # A rotated collection instance whose source is not linked to the scene.
    group = bpy.data.collections.new('Fixture')
    copy = bpy.data.objects.new('Upright', post.data)
    group.objects.link(copy)
    pivot = bpy.data.objects.new('Turned', None)
    bpy.context.scene.collection.objects.link(pivot)
    pivot.instance_type = 'COLLECTION'
    pivot.instance_collection = group
    pivot.location = (0, -8, .5)
    pivot.rotation_euler.z = np.pi/4
    lane = Traffic.from_scene(bpy.context.evaluated_depsgraph_get(), exclude=(explicit,))
    assert set(lane.sources) == {post.name, tiny.name, copy.name}
    assert dict(lane.skipped) == {floor.name: 'outside height interval', above.name: 'outside height interval',
                                  explicit.name: 'excluded', pivot.name: 'EMPTY'}, lane.skipped
    box = lane.boxes[lane.sources.index(copy.name)]
    np.testing.assert_allclose(box, np.array((0, 8)) + np.array([[-1], [1]])*.4*np.sqrt(2), atol=1e-6)
    old = Route([([(0, 0), (0, 12)], 1.2, 0.)])
    t = np.linspace(0, old.end, 2000)
    assert all(distance(path(old, t), b).min() < .2 for b in lane.boxes)
    rejects('blocked', lane.walk, 'bad start', (0, 4), (0, 12))
    rejects('Blocked', lane.still, 'post', (0, 4))
    new = lane.walk('walker', (0, 0), (0, 12), width=1.1, at=.4, linger=.7, pace=Pace())
    assert 'bad start' not in lane.tracks
    reserved, _ = lane.tracks['walker']
    np.testing.assert_allclose(path(new, reserved[:, 0]), reserved[:, 1:], atol=1e-9)
    points = path(new, np.linspace(.4, new.end, 2000))
    assert all(distance(points, b).min() >= .55 for b in lane.boxes)
    v = norm(np.diff(points, axis=0), axis=1) * 1999/(new.end-.4)
    assert v[0] == v[-1] == 0 and v.max() <= Pace().speed+.01
    assert np.ptp(v[400:1600]) > .06  # brakes for turns
    # A pram no longer fits where an unladen pedestrian did.
    narrow = Traffic([[(-5., 3.), (-.5, 5.)], [(.5, 3.), (5., 5.)]])
    slim = narrow.walk('slim', (0, 0), (0, 8), width=.7, margin=1.)
    assert slim.place(3.)[0] == 0.
    rejects('No clear walk', narrow.walk, 'wide', (0, 0), (0, 8), width=1.2, margin=1., at=20.)
    # A crossing strictly between frames, including time spent waiting at the start.
    fast = Traffic()
    fast.reserve('crossing', [(0., -1., 0.), (.001, 1., 0.)], .2)
    rejects('blocked', fast.walk, 'arriving', (0, 0), (0, 4))
    fast.walk('later', (0, 0), (0, 4), at=.002, appear=True)
    rejects('Invalid', fast.reserve, 'missing', [(0., 0., 1.), (1., np.nan, 0.)], .5)
    rejects('duplicate', fast.reserve, 'later', [(0., 1., 0.), (2., 1., 0.)], .5)
    for start, goal in [((-5, 5), (5, 5)), ((0, 10), (0, 0))]:
        scene = Traffic()
        one = scene.walk('one', (0, 0), (0, 10), pace=Pace())
        alone = Traffic().walk('one', start, goal, pace=Pace())
        t = np.linspace(0., one.end, 1500)
        assert norm(path(one, t)-path(alone, t), axis=1).min() < .01
        other = scene.walk('other', start, goal, pace=Pace())
        assert norm(path(one, t)-path(other, t), axis=1).min() >= .8
        if start[0]:
            assert other.legs[0][0] > 0
        else:
            assert np.max(abs(path(other, t)[:, 0])) >= .8
    print('PASS scene planning, instances, widths and timed crossings', lane.skipped)


def batch(samples, scale=1.):
    names = ['hips', 'head'] + [k+s for s in 'LR' for k in
                               ('upper', 'forearm', 'hand', 'thigh', 'shin', 'ankle', 'toe')]
    result = {k: np.stack([j[k] for j in samples]) for k in names}
    for joint in result.values():
        joint[:, :3, 3] *= scale
        assert np.isfinite(joint).all()
    return result


def paces():
    normal = Pace()
    assert Pace(height=1.55).speed < normal.speed < Pace(height=1.9).speed
    assert Pace(leg_length=.76).step < normal.step
    assert Pace(company=6).speed < Pace(company=2).speed < normal.speed
    assert Pace(load='heavy').speed < Pace(load='light').speed < normal.speed
    assert Pace(age=7).speed < normal.speed and Pace(age=75).speed < normal.speed
    rejects('height', Pace, height=np.nan)
    rejects('load', Pace, load='missing')
    rejects('below walking range', Pace, leg_length=.001, company=5)
    wrong = Route([([(0, 0), (0, 12)], .5, 0.)])
    assert wrong.place(4.)[1]-wrong.place(3.)[1] < normal.speed*.5
    for pace in (normal, Pace(hurry=-1.), Pace(hurry=1.), Pace(age=7, height=1.25),
                 Pace(age=74, load='heavy', company=2)):
        start = perf_counter()
        route = Traffic().walk('walker', (0., 0.), (0., 12.), pace=pace)
        plan_ms = 1e3*(perf_counter()-start)
        walk = route.legs[0][1]
        frames = np.arange(walk.start/60+1., walk.stop/60-1., 1/24)
        start = perf_counter()
        poses = [route.joints(t) for t in frames]
        ms = 1e3*(perf_counter()-start)/len(frames)
        summary = natural.gait_summary(batch(poses, pace.scale), 24)
        flags = [f for f in natural.gait_checks({'walker': summary})[0] if f['block']]
        assert not flags, flags
        for side in 'LR':
            measures = summary[side]
            assert measures['cycles'] >= 3
            assert abs(measures['speed']-pace.speed) < .04
            assert abs(measures['stride']/2-pace.step) < .035
            assert abs(measures['cadence']-pace.cadence) < 7.
        print('PASS cruise m/s, step m, steps/min, plan ms, ms/pose',
              np.round((measures['speed'], measures['stride']/2, measures['cadence'], plan_ms, ms), 3))


def bend():
    for dest, box, height in [((0, 10), ((-.24, 4.7), (.24, 5.3)), 1.72),
                              ((-10, 0), ((-5.3, -.24), (-4.7, .24)), 1.58)]:
        base = Traffic().walk('straight', (0, 0), dest, pace=Pace(height=height))
        fixed = Bend(base, box, width=.84, ramp=4.2)
        times = np.arange(0., base.end, 1/24)
        assert distance(path(base, times), box).min() == 0.
        assert distance(path(fixed, times), box).min() >= .42-1e-8
        np.testing.assert_array_equal(base.joints(0.)['hips'], fixed.joints(0.)['hips'])
        poses = [fixed.joints(t) for t in times]
        for side in 'LR':
            pts = np.stack([shoe_points(j['ankle'+side], j['toe'+side], side)[:3] for j in poses])
            planted = (pts[:-1, :, 1] < .0001) & (pts[1:, :, 1] < .0001)
            assert planted.sum() > len(times)/2
            assert norm(np.diff(pts, axis=0), axis=2)[planted].max() < .0015
            segments = [np.stack([j[k+side][:3, 3] for j in poses]) for k in ('thigh', 'shin', 'ankle')]
            for a, b in zip(segments, segments[1:]):
                assert np.ptp(norm(a-b, axis=1)) < 1e-7
    print('PASS deflection, planted shoes and bone lengths')


def partners():
    owner = Traffic().walk('lead', (0, 0), (0, 10), pace=Pace())
    times = np.arange(0., owner.end, 1/24)
    kit = engine.core.createAtelier()
    root = kit.group()
    pet = pets.createPet(kit, root, Obj(species='dog', variant='terrier'))
    walk = pets.planPetWalk(pet, Obj(waypoints=[[.7, 0.], [.7, 10.]], startFrame=0, endFrame=720,
                                     gait='walk', fps=60))
    raw = np.array([walk.pose(t*60).root.z for t in times])
    assert abs(raw - path(owner, times)[:, 1]).max() > .4
    rejects('far apart', Follow, owner, walk, gap=.5)
    dog = Follow(owner, walk, gap=.8)
    np.testing.assert_allclose(path(dog, times)-path(owner, times), np.tile([.7, 0.], (len(times), 1)), atol=.002)
    assert np.diff([dog.when(t) for t in times]).min() >= 0.
    for t in reversed(times):
        pet.applyPose(dog.pose(t))
        root.updateMatrixWorld(True)
        neck = np.array(pet.neck.matrixWorld.elements).reshape(4, 4).T
        collar = (neck @ (0., .02, 0., 1.))[:3]
        start = palm(owner, 'L', t)
        link = lead(start, collar, length=1.3, limit=1.7)
        np.testing.assert_allclose(link[0], start, atol=1e-8)
        np.testing.assert_allclose(link[-1], collar, atol=1e-8)
        assert abs(norm(np.diff(link, axis=0), axis=1).sum()-1.3) < 1e-5
    rejects('unreachable', lead, start, collar, limit=.01)
    child = Traffic().walk('child', (.68, 0), (.68, 10), pace=Pace(age=8, height=1.33))
    assert norm(path(child, times)-path(owner, times), axis=1).max() > 1.
    follower = Follow(owner, child, gap=.75)
    def clasp(t):
        return (alongside(owner, t, left=.34, ahead=.08) @ (0., .87, 0., 1.))[:3]
    left = Contact(owner, 'L', clasp)
    right = Contact(follower, 'R', clasp)
    missing = Contact(owner, 'L', lambda t: clasp(t) + (2., 0., 0.))
    rejects('Unreachable', missing.joints, 1.)
    for t in times[::3]:
        np.testing.assert_allclose(palm(left, 'L', t), palm(right, 'R', t), atol=1e-5)
    for side, x in [('L', .18), ('R', -.18)]:
        def handle(t):
            return (alongside(owner, t, ahead=.49) @ (x, 1.02, 0., 1.))[:3]
        cart = Contact(owner, side, handle, grip='push')
        assert norm(palm(owner, side, 1.) - handle(1.)) > .1
        for t in times[::3]:
            np.testing.assert_allclose(palm(cart, side, t), handle(t), atol=1e-5)
    print('PASS pet walk, lead endpoints, hand in hand and cart')


def gestures():
    still = Still(Stand(seed=3))
    moving = Traffic().walk('test', (0, 0), (0, 10))
    for mover in (still, moving):
        for side in 'LR':
            for action in ('pay', 'point', 'drink', 'phone'):
                overlay = Gesture(mover, side, action, .35, 4.)
                distance, speed = overlay.check()
                assert distance > 0 and speed.min() > 0
                for t in (0., .35, 4., 4.1):
                    unaffected = overlay.joints(t)
                    for k, v in mover.joints(t).items():
                        np.testing.assert_array_equal(v, unaffected[k])
                times = np.arange(.35, 4., 1/24)
                poses = [overlay.joints(t) for t in times]
                original, active = mover.joints(2.), overlay.joints(2.)
                assert norm(original['hand'+side][:3, 3] - active['hand'+side][:3, 3]) > .1
                for k in ('hips', 'ankleL', 'ankleR', 'hand'+('L' if side == 'R' else 'R')):
                    np.testing.assert_array_equal(original[k], active[k])
                np.testing.assert_array_equal(active['elbow'+side], overlay.joints(2.)['elbow'+side])
                j = batch(poses)
                q = natural.features(j)
                angles = natural.joint_angles(q, j['hips'][:, 1, :3])
                assert angles['deviation'+side].max() <= natural.ROM['radial_deviation']+.001
                assert angles['deviation'+side].min() >= -natural.ROM['ulnar_deviation']-.001
                assert np.max(abs(angles['wrist'+side])) < natural.ROM['wrist_flexion']
                assert np.max(natural.arm_angles(side, q['arm'+side])[:, 2]) <= natural.ROM['elbow_flexion']
                if action == 'phone':
                    assert active['head'][1, 2] < original['head'][1, 2]
    too_fast = Gesture(still, 'L', 'drink', 0., 2., fade=.08)
    rejects('too fast', too_fast.check)
    clear = Gesture(still, 'L', 'point', 0., 3.)
    centre = palm(clear, 'L', 1.5)
    blocked = Gesture(still, 'L', 'point', 0., 3., bags=[(*centre, .07)])
    rejects('meets bag', blocked.check)
    Gesture(still, 'L', 'point', 0., 3., bags=lambda t: [(*(centre+(1., 0., 0.)), .07)]).check()
    class AcrossLeg(Still):
        def joints(self, t):
            j = super().joints(t)
            wrist = clear.joints(t)['handL'][:3, 3]
            j['hipR'][:3, 3] = wrist+(0., .2, 0.)
            j['kneeR'][:3, 3] = wrist-(0., .2, 0.)
            return j
    rejects('meets body', Gesture(AcrossLeg(Stand(3)), 'L', 'point', 0., 3.).joints, 1.5)
    print('PASS gestures, guards and recorded angular rates')


def idles():
    scene = Traffic()
    a = scene.still('first', (0., 0.), duration=24.)
    rejects('Occupied', scene.still, 'blocked', (0., 0.), duration=24.)
    b = scene.still('second', (1., 0.), duration=24.)
    repeat = Traffic().still('first', (0., 0.), duration=24.)
    c = scene.still('seated', (2., 0.), seated=True, duration=24., busy_hands=('R',))
    assert 'R' not in c.act._idle_plan[1].free
    t = np.arange(0, 24, .2)
    twins = [Still(Stand()), Still(Stand())]
    assert all(np.array_equal(twins[0].joints(x)['head'], twins[1].joints(x)['head']) for x in t[::10])
    first, second = [[m.joints(x) for x in t] for m in (a, b)]
    assert np.ptp([j['hips'][0, 3] for j in first]) > .025
    assert np.ptp([j['head'][0, 2] for j in first]) > .12
    assert np.ptp([j['handR'][2, 3] for j in first]) > .01
    assert np.std([j['hips'][0, 3]-v['hips'][0, 3] for j, v in zip(first, second)]) > .01
    assert norm(c.joints(8.)['head'] - c.joints(2.)['head']) > .02
    for i in range(len(t)-1, -1, -7):
        np.testing.assert_array_equal(repeat.joints(t[i])['handL'], first[i]['handL'])
    print('PASS idle variation and reverse playback')


def hems():
    mover = Traffic().walk('hem', (0., 0.), (0., 8.))
    poses = [mover.joints(t) for t in np.arange(2., 3.5, 1/24)]
    legs = np.array([[[j[k+s][:3, 3] for k in ('thigh', 'shin', 'ankle')] for s in 'LR'] for j in poses])
    original = legs.copy()
    hips = np.stack([j['hips'] for j in poses])
    hips[:, :3, 3] -= hips[:, :3, 1]*.916
    radius = (.094, .073, .065)
    th = np.linspace(-np.pi, np.pi, 48, endpoint=False)
    for size, slit in [(.19, None), (.20, None), (.24, 0)]:
        rest = hem.cage(dict(theta=np.arange(COLUMNS)*2*np.pi/COLUMNS, top=.916, bottom=.26, cz=0.,
                             th=th, r=np.full(len(th), size), rb=np.full(len(th), size+.018)), COLUMNS, ROWS)
        def run(gap):
            return hem.swing(rest, hips, legs, 1/24, radius=radius, warm=8, open_at=slit, clearance=gap)
        def measure(maps):
            m = maps.reshape(len(legs), COLUMNS, ROWS, 4, 4)
            p = np.einsum('nckij,ckj->ncki', m[..., :3, :3], rest[:, 1:]) + m[..., :3, 3]
            pins = np.einsum('nij,cj->nci', hips[:, :3, :3], rest[:, 0]) + hips[:, None, :3, 3]
            p = np.concatenate((pins[:, :, None], p), axis=2)
            stretch = norm(np.diff(p, axis=2), axis=3) / norm(np.diff(rest, axis=1), axis=2)
            assert np.isfinite(p).all() and stretch.max() < 1.15, stretch.max()
            # Sample independently on fifths, omitting only the actual slit.
            strip = [p]
            for u in (.2, .4, .6, .8):
                q = (1-u)*p + u*np.roll(p, -1, axis=1)
                strip.append(q[:, np.arange(COLUMNS) != slit] if slit is not None else q)
            cloth = np.concatenate(strip, axis=1)
            points = np.concatenate([cloth[:, :, :-1]*(1-t)+cloth[:, :, 1:]*t for t in np.arange(6)/5], axis=2)
            worst = np.inf
            for leg in (0, 1):
                for bone in (0, 1):
                    origin = legs[:, leg, bone, None, None]
                    axis = legs[:, leg, bone+1, None, None] - origin
                    t = np.clip(((points-origin)*axis).sum(3) / (axis*axis).sum(3), 0, 1)
                    clear = norm(points-origin-t[..., None]*axis, axis=3)
                    worst = min(worst, (clear-radius[bone]*(1-t)-radius[bone+1]*t).min())
            return worst
        before = measure(run(None))
        if size == .19:
            assert before < -.004
            rejects('waist', run, .006)
            continue
        repaired = run(.006)
        after = measure(repaired)
        assert before < -.004 and after >= 0., (size, before, after)
        np.testing.assert_array_equal(repaired, run(.006))
        np.testing.assert_array_equal(legs, original)
        print('PASS panel gap mm before and after', slit, np.round([before*1000, after*1000], 2))


if __name__ == '__main__':
    traffic()
    paces()
    bend()
    partners()
    gestures()
    idles()
    hems()
