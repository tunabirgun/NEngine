# SPDX-License-Identifier: MIT
"""Check hem cages draping over seated knees, open fronts, and transition replay."""
from pathlib import Path
import sys

import numpy as np
from numpy.linalg import norm

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.append(str(ROOT))

from nengine import api
from nengine.scene.tailor import COLUMNS, ROWS


def make_hem(top=.95, bottom=.38, r=.175, rb=.25, cz=.0):
    th = np.linspace(-np.pi, np.pi, 48, endpoint=False)
    return dict(
        theta=np.arange(COLUMNS) * 2 * np.pi / COLUMNS,
        top=float(top),
        bottom=float(bottom),
        cz=float(cz),
        th=th,
        r=np.full(len(th), r),
        rb=np.full(len(th), rb),
    )


def leg_clearance(points, legs, radius=(.130, .100, .080)):
    """Minimum signed distance from hem points (c, k, 3) to both thigh/shin capsules."""
    worst = np.inf
    for a in range(2):
        for b in range(2):
            p, q = legs[a, b], legs[a, b + 1]
            axis = q - p
            ll = float(axis @ axis)
            t = np.clip(((points - p) @ axis) / ll, 0.0, 1.0)
            dist = norm(points - (p + t[..., None] * axis), axis=-1)
            need = radius[b] + (radius[b + 1] - radius[b]) * t
            worst = min(worst, float((dist - need).min()))
    return worst


def seated_pose(n, seat_drop=.38, knee_z=.42):
    hips = np.repeat(np.eye(4)[None], n, axis=0)
    hips[:, 1, 3] = -seat_drop
    legs = np.empty((n, 2, 3, 3))
    for i, s in enumerate((1.0, -1.0)):
        legs[:, i, 0] = (s * .105, .86 - seat_drop, .0)
        legs[:, i, 1] = (s * .115, .83 - seat_drop, knee_z)
        legs[:, i, 2] = (s * .115, .43 - seat_drop, knee_z - .02)
    return hips, legs


def world_chain(rest, maps):
    c, k = rest.shape[0], rest.shape[1] - 1
    m = maps.reshape(len(maps), c, k, 4, 4)
    return np.einsum('nckij,ckj->ncki', m[..., :3, :3], rest[:, 1:]) + m[..., :3, 3]


def check_chain(rest, maps, hips, legs, *, open_at=None, label=''):
    assert maps.shape == (len(hips), COLUMNS * ROWS, 4, 4)
    assert np.isfinite(maps).all(), label
    pts = world_chain(rest, maps)
    # Chain segments must stay near their rest lengths (no tearing or explosion).
    seg_rest = norm(np.diff(rest, axis=1), axis=2)
    top_world = np.einsum('nij,cj->nci', hips[:, :3, :3], rest[:, 0]) + hips[:, None, :3, 3]
    full = np.concatenate((top_world[:, :, None, :], pts), axis=2)
    seg_now = norm(np.diff(full, axis=2), axis=3)
    rel_stretch = np.abs(seg_now - seg_rest[None]) / np.maximum(seg_rest[None], 1e-6)
    peak_stretch = float(rel_stretch.max())
    settled_stretch = float(rel_stretch[-1].max())
    assert peak_stretch < .15 and settled_stretch < .06, (label, 'segment stretch', peak_stretch, settled_stretch)
    # On the settled frames, the hem stays outside both legs and front cloth lies over the knees.
    settled = pts[-1]
    clear = leg_clearance(settled, legs[-1])
    assert clear > -.005, (label, 'leg penetration', clear)
    front_cols = [c for c in range(COLUMNS) if np.cos(c * 2 * np.pi / COLUMNS) > .65]
    if open_at is not None:
        front_cols = [c for c in front_cols if c != open_at]
    knee_y = float(legs[-1, :, 1, 1].mean())
    front_y = float(settled[front_cols, :, 1].max())
    assert front_y > knee_y + .06, (label, 'front hem did not drape over knees', front_y, knee_y)
    return settled, clear


def main():
    assert {'hem', 'hem_cage', 'swing_hem'} <= set(api.__all__)

    # 1. Closed skirt lying over seated knees.
    skirt = make_hem(top=.95, bottom=.38, r=.175, rb=.25)
    rest = api.hem_cage(skirt, COLUMNS, ROWS)
    assert rest.shape == (COLUMNS, ROWS + 1, 3) and np.isfinite(rest).all()
    hips, legs = seated_pose(24)
    maps = api.swing_hem(rest, hips, legs, 1 / 30)
    settled, clear = check_chain(rest, maps, hips, legs, label='seated_skirt')
    # Deterministic replay.
    np.testing.assert_array_equal(maps, api.swing_hem(rest, hips, legs, 1 / 30))

    # 2. Open-front coat lying over seated knees.
    coat = make_hem(top=.96, bottom=.34, r=.195, rb=.26)
    coat_rest = api.hem_cage(coat, COLUMNS, ROWS)
    coat_maps = api.swing_hem(coat_rest, hips, legs, 1 / 30, open_at=0)
    _, coat_clear = check_chain(coat_rest, coat_maps, hips, legs, open_at=0, label='seated_coat')

    # 3. Standing-to-seated transition across 60 frames (constant thigh/shin lengths).
    n = 60
    u = np.clip(np.linspace(-0.1, 1.1, n), 0.0, 1.0)
    u = u * u * (3 - 2 * u)
    h_trans = np.repeat(np.eye(4)[None], n, axis=0)
    h_trans[:, 1, 3] = -.38 * u
    ang = np.radians(86.0) * u
    l_trans = np.empty((n, 2, 3, 3))
    for i, s in enumerate((1.0, -1.0)):
        hip_y = .86 - .38 * u
        knee_y = hip_y - .42 * np.cos(ang)
        knee_z = .42 * np.sin(ang)
        l_trans[:, i, 0] = np.column_stack((np.full(n, s * .105), hip_y, np.zeros(n)))
        l_trans[:, i, 1] = np.column_stack((np.full(n, s * .115), knee_y, knee_z))
        l_trans[:, i, 2] = np.column_stack((np.full(n, s * .115), knee_y - .40, knee_z - .02 * u))
    trans_maps = api.swing_hem(rest, h_trans, l_trans, 1 / 30)
    _, trans_clear = check_chain(rest, trans_maps, h_trans, l_trans, label='sit_transition')
    pts_trans = world_chain(rest, trans_maps)
    max_step = float(norm(np.diff(pts_trans, axis=0), axis=-1).max())
    assert max_step < .20, ('jump during transition', max_step)

    # 4. Wind acceleration callback (`air=`) deflects a hanging skirt in the wind direction without tearing.
    stand_hips = np.repeat(np.eye(4)[None], 18, axis=0)
    stand_legs = np.empty((18, 2, 3, 3))
    for i, s in enumerate((1.0, -1.0)):
        stand_legs[:, i, 0] = (s * .105, .86, .0)
        stand_legs[:, i, 1] = (s * .105, .44, .0)
        stand_legs[:, i, 2] = (s * .105, .04, .0)
    calm_pts = world_chain(rest, api.swing_hem(rest, stand_hips, stand_legs, 1 / 30))[-1]
    breeze_maps = api.swing_hem(
        rest, stand_hips, stand_legs, 1 / 30,
        air=lambda t, x, v: np.broadcast_to(np.array((6.0, 0., 0.)), x.shape),
    )
    breeze_pts = world_chain(rest, breeze_maps)[-1]
    wind_shift = float(breeze_pts[:, -1, 0].mean() - calm_pts[:, -1, 0].mean())
    assert wind_shift > .012 and np.isfinite(breeze_pts).all(), ('wind shift too small', wind_shift)
    opp_pts = world_chain(rest, api.swing_hem(
        rest, stand_hips, stand_legs, 1 / 30,
        air=lambda t, x, v: np.broadcast_to(np.array((-6.0, 0., 0.)), x.shape),
    ))[-1]
    assert float(opp_pts[:, -1, 0].mean() - calm_pts[:, -1, 0].mean()) < -.012

    # Planted negative control: push a front chain vertex inside the right thigh.
    bad = settled.copy()
    bad[0, 1] = .5 * (legs[-1, 0, 0] + legs[-1, 0, 1])
    assert leg_clearance(bad, legs[-1]) < -.08

    print(f'PASS hem seated knees (clearances: skirt={clear*1000:.1f} mm, '
          f'coat={coat_clear*1000:.1f} mm, transition={trans_clear*1000:.1f} mm)')


if __name__ == '__main__':
    main()
