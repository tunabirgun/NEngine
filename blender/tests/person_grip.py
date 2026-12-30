# SPDX-License-Identifier: GPL-3.0-or-later
"""Run with -- gnm_body.npz. Verify PersonHand grips on a cup, bag handle and rod."""
from pathlib import Path
import sys

import numpy as np
from numpy.linalg import norm

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.append(str(ROOT))

from nengine import api
from nengine.engine.characters.hand_grasp import fitVesselHold
from nengine.engine.characters.hand_model import HAND_JOINT_LIMITS
from nengine.engine.js import Obj
from nengine.solver.gait import SCALE
from nengine.solver.hands import DIGITS
from nengine.solver.person_grip import MIRROR, PersonHand, Solid, close


def unit(v):
    v = np.asarray(v, float)
    return v / norm(v)


def seat(center, y, z):
    y = unit(y)
    z = np.asarray(z, float)
    z = unit(z - (z @ y) * y)
    m = np.eye(4)
    m[:3, 0], m[:3, 1], m[:3, 2], m[:3, 3] = np.cross(y, z), y, z, center
    return m


def closed_cylinder(r0, r1, h0, h1, n=24):
    """Closed tapered cylinder along local Y."""
    th = np.linspace(0, 2 * np.pi, n, endpoint=False)
    c, s = np.cos(th), np.sin(th)
    bot = np.column_stack((r0 * c, np.full(n, h0), r0 * s))
    top = np.column_stack((r1 * c, np.full(n, h1), r1 * s))
    pts = np.vstack((bot, top, [[0.0, h0, 0.0], [0.0, h1, 0.0]]))
    cb, ct = 2 * n, 2 * n + 1
    faces = []
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j))
        faces.append((i, n + j, n + i))
        faces.append((cb, j, i))
        faces.append((ct, n + i, n + j))
    return pts, np.array(faces, int)


def bag_handle_mesh(r=.0075, half_len=.065, arch=.040, n_arc=18, n_ring=12):
    """Closed curved tubular bag handle with the gripped top bar along Y at x=0, z=0."""
    u = np.linspace(-1.0, 1.0, n_arc)
    spine = np.column_stack((np.zeros(n_arc), half_len * u, arch * (u ** 4)))
    tang = np.gradient(spine, axis=0)
    tang /= norm(tang, axis=1)[:, None]
    normal = np.cross(tang, np.array((1.0, 0.0, 0.0)))
    normal /= norm(normal, axis=1)[:, None]
    binorm = np.cross(tang, normal)
    ang = np.linspace(0, 2 * np.pi, n_ring, endpoint=False)
    rings = spine[:, None] + r * (np.cos(ang)[None, :, None] * binorm[:, None] + np.sin(ang)[None, :, None] * normal[:, None])
    pts = np.vstack((rings.reshape(-1, 3), spine[0], spine[-1]))
    c0, c1 = n_arc * n_ring, n_arc * n_ring + 1
    faces = []
    for i in range(n_arc - 1):
        for j in range(n_ring):
            k = (j + 1) % n_ring
            a, b = i * n_ring + j, i * n_ring + k
            c, d = (i + 1) * n_ring + j, (i + 1) * n_ring + k
            faces.extend(((a, b, d), (a, d, c)))
    for j in range(n_ring):
        k = (j + 1) % n_ring
        faces.append((c0, k, j))
        faces.append((c1, (n_arc - 1) * n_ring + j, (n_arc - 1) * n_ring + k))
    return pts, np.array(faces, int)


def verify_gaps(gaps, active, label):
    for d in DIGITS:
        assert gaps[d] >= -.0025, (label, 'digit inside object', d, gaps[d])
    assert gaps['palm'] >= -.0025, (label, 'palm inside object', gaps['palm'])
    for idx in active:
        d = DIGITS[int(idx)]
        assert -.0025 <= gaps[d] <= .0045, (label, 'active pad off surface', d, gaps[d])


def main():
    path = sys.argv[sys.argv.index('--') + 1]
    assert {'person_grip', 'PersonHand', 'Grip', 'Solid', 'close_grip'} <= set(api.__all__)

    ref = api.Walk(distance=2., pace=1.1, seed=1).pose(0).all_joints()
    person = api.Person(path, ref)
    person.anchor(ref)
    hand_r = PersonHand(person, 'R')
    hand_l = PersonHand(person, 'L')
    lim = np.asarray(HAND_JOINT_LIMITS, float)
    out_palm = np.array((0.0, -1.0, 0.0))

    # 1. Cup: wrap grip seeded from fitVesselHold.
    cup_fit = fitVesselHold(Obj(hold='wrap_body', radius=.036, scale=SCALE))
    cup_q = np.array(cup_fit.shape.joints, float)
    cup_m = seat(np.array(list(cup_fit.object.center)) * SCALE, np.array(list(cup_fit.object.axis)), out_palm)
    cup_parts = [closed_cylinder(.030, .038, -.055, .055)]

    # 2. Bag handle: curved tubular handle loop seeded from fit_grasp.
    bag_fit = api.fit_grasp(geometry='cylinder', diameter=.015, length=.13)
    bag_q = np.array(bag_fit.angles, float)
    bag_m = seat(np.array(bag_fit.center), np.array(bag_fit.axis), out_palm)
    bag_parts = [bag_handle_mesh(r=.0075)]

    # 3. Rod: cylindrical bar seeded from fit_grasp.
    rod_fit = api.fit_grasp(geometry='cylinder', diameter=.030, length=.28)
    rod_q = np.array(rod_fit.angles, float)
    rod_m = seat(np.array(rod_fit.center), np.array(rod_fit.axis), out_palm)
    rod_parts = [closed_cylinder(.015, .015, -.12, .12)]

    for label, q, place, parts, active in (
        ('cup', cup_q, cup_m, cup_parts, '01234'),
        ('bag_handle', bag_q, bag_m, bag_parts, '01234'),
        ('rod', rod_q, rod_m, rod_parts, '01234'),
    ):
        g = close(hand_r, q, place, parts, active=active)
        assert g.angles.shape == (21,) and np.isfinite(g.angles).all()
        assert np.all(g.angles >= lim[:, 0] - 1e-6) and np.all(g.angles <= lim[:, 1] + 1e-6)
        verify_gaps(g.gaps, active, label)

        # Verify mirrored grip works cleanly on the left hand too.
        gl = g.mirrored()
        solid_l = Solid([(p @ gl.place[:3, :3].T + gl.place[:3, 3], f) for p, f in parts])
        vl = hand_l.skin(gl.angles)
        gaps_l = {d: float(solid_l.gap(vl[hand_l.digit[d]]).min()) for d in DIGITS}
        gaps_l['palm'] = float(solid_l.gap(vl[hand_l.palm]).min())
        verify_gaps(gaps_l, active, label + '_L')

        print(f'PASS grip {label}: ' + ', '.join(f'{k}={v*1000:+.1f}mm' for k, v in g.gaps.items()), flush=True)

        if label == 'rod':
            # Planted negative control 1: object shifted into fingers fails penetration check.
            buried_place = g.place.copy()
            buried_place[1, 3] += .022
            buried_solid = Solid([(p @ buried_place[:3, :3].T + buried_place[:3, 3], f) for p, f in parts])
            v = hand_r.skin(g.angles)
            bad_in = {d: float(buried_solid.gap(v[hand_r.digit[d]]).min()) for d in DIGITS}
            bad_in['palm'] = float(buried_solid.gap(v[hand_r.palm]).min())
            with np.testing.assert_raises(AssertionError):
                verify_gaps(bad_in, active, 'planted_inside')

            # Planted negative control 2: object pulled 2 cm away fails contact check.
            far_place = g.place.copy()
            far_place[1, 3] -= .025
            far_solid = Solid([(p @ far_place[:3, :3].T + far_place[:3, 3], f) for p, f in parts])
            bad_out = {d: float(far_solid.gap(v[hand_r.digit[d]]).min()) for d in DIGITS}
            bad_out['palm'] = float(far_solid.gap(v[hand_r.palm]).min())
            with np.testing.assert_raises(AssertionError):
                verify_gaps(bad_out, active, 'planted_gap')

    print('PASS person_grip suite')


if __name__ == '__main__':
    main()
