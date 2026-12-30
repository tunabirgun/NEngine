# SPDX-License-Identifier: GPL-3.0-or-later
"""Ways of holding: neighbours differ, arms reach, grips of a way end up where the way says; the strap hold closes on the worn strap."""
from pathlib import Path
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.append(str(ROOT))

from nengine.scene.dresser import dress
from nengine.solver import Walk, holding_ways as W, strap_hold
from nengine.solver.hand_holds import fit_person_grip
from nengine.solver.person import Person
from nengine.solver.person_grip import PersonHand
from nengine.solver.posture import Stand, Still


def main():
    argv = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else sys.argv[1:]
    if not argv:
        raise SystemExit('Pass gnm_body.npz or the body library directory containing it')
    body = Path(argv[0])
    body = body if body.is_file() else body/'gnm_body.npz'
    ref = Walk(distance=5, pace=1.2, seed=1).pose(0).all_joints()

    # 1. Three or more ways per thing, and a neighbour never has the same one.
    for thing in W.WAYS:
        assert len(W.WAYS[thing]) >= (2 if thing == 'call' else 3), thing
        for seed in range(40):
            for where in ('walk', 'stand', 'sit'):
                if len(W.ways(thing, where)) < 2:
                    continue
                first = W.choose(thing, seed, where)
                assert first == W.choose(thing, seed, where), 'the same seed gives the same way'
                assert W.choose(thing, seed+1, where, near=(first.name,)).name != first.name, thing

    # 2. Every raised way is within reach of the arm, thing at the place it names, elbow below the shoulder.
    P = Person(body, ref)
    P.anchor(ref)
    hand = PersonHand(P, 'L')
    shoulder = np.array((.184, .25, 0.))
    for thing, kind in (('cup', 'cup'), ('phone', 'phone'), ('rod', 'rod'), ('bag', 'hook')):
        grip = fit_person_grip(hand, kind)
        for way in W.WAYS[thing]:
            if way.at is None or way.grip != kind:
                continue
            v = W.arm(way, grip, W.shift(way, 5))
            assert np.isfinite(v).all() and len(v) == 33
            assert np.linalg.norm(v[:3]-shoulder) < .66, (thing, way.name, np.linalg.norm(v[:3]-shoulder))
            z = v[3:6]
            y = v[6:9]-(v[6:9]@z)*z
            y /= np.linalg.norm(y)
            at = np.column_stack((np.cross(y, z), y, z))@grip.place[:3, 3]+v[:3]
            assert np.linalg.norm(at-way.at) < .06, (thing, way.name, at)
            assert v[10] < 0, (thing, way.name, 'elbow above the shoulder')

    # 3. Sips keep their distance and stay out of the busy times.
    way = W.WAYS['cup'][0]
    t = W.goes(way, 3, 0., 59., busy=[(20., 28.)])
    assert len(t) > 1 and min(np.diff(t)) >= way.mouth[0]-1e-6 and not any(19. < x < 28. for x in t)

    # 4. The hand on the strap: its grip lies on the strap, fingers outside the coat, elbow at the ribs.
    spec = dict(sex='f', seed=11, face=11, build=.2, skin=(.45, .27, .18), age=.4, hair=('wavybob', (.03, .02, .02)), shoes=('sneaker', (.7, .7, .7), (.1, .1, .1)),
                wear=[('jeans', (.05, .09, .2), {}), ('sweater', (.4, .1, .1), {}), ('coat', (.3, .25, .2), {'front': 'closed'})],
                bags=[('bag', (.1, .05, .02), dict(cross=False, side=1, size=(.09, .22, .30), turn=100))])
    P, _, q = dress(spec, body, ref)
    part, names = q.g['part'], q.names
    strap = np.unique(q.f[np.isin(part, [i for i, k in enumerate(names) if k == 'strap'])])
    cloth = np.isin(part, [i for i, k in enumerate(names) if k not in ('bag', 'strap', 'hair', 'shoes', 'scarf')]) & (q.a['_arm'][q.f].max(1) < .3)
    j = Still(Stand(11, arms=('hang', 'strap')), 0, 0, 0.).joints(2.)
    grip = fit_person_grip(PersonHand(P, 'L'), 'rod', radius=.012)
    hold, angles = strap_hold.find(P, j, 'L', grip, q.p, q.f, strap, cloth)
    assert hold is not None, ('no hold', angles)
    points = strap_hold.lifted(hold, q.p, strap)
    gap = np.linalg.norm(points[strap]-hold.place[:3, 3], axis=1).min()
    assert gap < .015, gap
    assert hold.behind <= strap_hold.BEHIND and hold.out <= strap_hold.OUT
    assert strap_hold.find(P, j, 'L', grip, q.p, q.f, strap, cloth, behind=-60.)[0] is None, 'a forced elbow lets go'
    print('HOLDING WAYS OK', len(W.WAYS), 'things,', sum(map(len, W.WAYS.values())), f'ways; strap gap {1000*gap:.1f} mm, upper arm {hold.behind:.0f} behind {hold.out:.0f} out')


if __name__ == '__main__':
    main()
