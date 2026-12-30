# SPDX-License-Identifier: GPL-3.0-or-later
"""Washing hangs from its line, keeps to its place along it and swings slowly without leaving it."""
from pathlib import Path
import sys

import bpy
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.append(str(ROOT))

from nengine.scene.washing import hang_washing


def points(o, frame):
    bpy.context.scene.frame_set(frame)
    e = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    v = np.empty(3 * len(e.data.vertices))
    e.data.vertices.foreach_get('co', v)
    return v.reshape(-1, 3)


def main():
    a, b, sag = np.array((0., 0., 3.)), np.array((3.2, 1.1, 3.1)), .16
    cloth = [bpy.data.materials.new(n) for n in ('white', 'blue')]
    o = hang_washing(bpy.context.scene.collection, a, b, cloth, seed=4, sag=sag, seconds=6.)
    same = hang_washing(bpy.context.scene.collection, a, b, cloth, seed=4, sag=sag, seconds=6.)
    assert np.array_equal(points(o, 30), points(same, 30))
    length = np.linalg.norm(b - a)
    along = (b - a) / length
    shots = np.array([points(o, f) for f in range(1, 140, 2)])
    u = (shots - a) @ along
    assert .15 < u.min() and u.max() < length - .15, (u.min(), u.max())
    line = lambda x: a[2] + (b - a)[2] * x / length - 4. * sag * (x / length) * (1. - x / length)
    below = line(u) - shots[..., 2]
    assert -.02 < below.min() < .03 and .5 < below.max() < 1.25, (below.min(), below.max())
    held = below[0] < .02
    moved = np.linalg.norm(shots - shots[0], axis=2).max(axis=0)
    assert held.sum() > 20 and moved[held].max() < .03, 'the pegged edge stays on the line'
    assert .03 < moved.max() < .25, moved.max()
    step = np.linalg.norm(np.diff(shots, axis=0), axis=2).max()
    assert step < .035, ('slow swing, metres in two pictures', step)
    still = hang_washing(bpy.context.scene.collection, a, b, cloth, seed=4, wind=0., seconds=6.)
    assert np.allclose(points(still, 1), points(still, 101), atol=1e-5)
    for bad in ((a, a + .1, cloth), (a, b, []), (a, a + (0., 0., 3.), cloth)):
        try:
            hang_washing(bpy.context.scene.collection, *bad)
        except ValueError:
            continue
        raise AssertionError('bad input accepted')
    print(f'PASS washing: {len(o.data.vertices)} points, furthest {moved.max() * 100:.1f} cm')


if __name__ == '__main__':
    main()
