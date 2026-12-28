# SPDX-License-Identifier: GPL-3.0-or-later
"""How deep one solid is inside another, measured with Blender's own search tree. For the tests of movements.

`solid` takes the points and triangles of a closed surface. `Tube` closes an open one, such as a sleeve, at its ends.
"""
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import numpy as np


def solid(points, faces):
    used, index = np.unique(faces, return_inverse=True)
    p = points[used]
    return p, p.min(axis=0), p.max(axis=0), BVHTree.FromPolygons(p.tolist(), index.reshape(-1, 3).tolist())


def inside(tree, p):
    """True inside a closed surface: a ray leaves it once more than it enters. Two of three rays decide."""
    votes = 0
    for way in (Vector((0.31, 0.77, 0.55)), Vector((-0.62, 0.21, 0.75)), Vector((0.14, -0.83, 0.54))):
        o, crossings = Vector(p), 0
        while (hit := tree.ray_cast(o, way)[0]) is not None:
            crossings, o = crossings+1, hit + way*1e-6
        votes += crossings % 2
    return votes >= 2


def depth(a, b, keep=None, both=True):
    """Deepest point of one solid inside the other, in m. Without `both` only points of `a` inside `b` count."""
    (p, low, high, tree), (q, low2, high2, other) = a, b
    if (low > high2).any() or (low2 > high).any() or not tree.overlap(other) and not inside(other, p[0]) and not inside(tree, q[0]):
        return 0.0
    worst = 0.0
    for points, box, target in ((p, (low2, high2), other), (q, (low, high), tree))[:1+both]:
        for x in points[((points > box[0]) & (points < box[1])).all(axis=1)]:
            if keep and not keep(x):
                continue
            hit = target.find_nearest(Vector(x))
            if hit[3] > worst and inside(target, x):
                worst = hit[3]
    return worst


class Tube:
    """An open surface with its holes closed by a fan, so that it has an inside. Works for all poses of the same mesh."""

    def __init__(self, points, faces):
        _, self.first, same = np.unique(np.round(points, 6), axis=0, return_index=True, return_inverse=True)  # seams
        faces = same.reshape(-1)[faces]
        self.faces = faces[(faces != np.roll(faces, 1, axis=1)).all(axis=1)]
        edges = np.concatenate([self.faces[:, [a, b]] for a, b in ((0, 1), (1, 2), (2, 0))])
        _, index, count = np.unique(np.sort(edges, axis=1), axis=0, return_index=True, return_counts=True)
        after = {int(a): int(b) for a, b in edges[index[count == 1]]}
        self.rims = []
        while after:
            start, at = after.popitem()
            rim = [start]
            while at != start and at in after:
                rim.append(at)
                at = after.pop(at)
            self.rims.append(rim)
        n = len(self.first)
        caps = [(b, a, n+i) for i, rim in enumerate(self.rims) for a, b in zip(rim, rim[1:]+rim[:1])]
        self.faces = np.concatenate([self.faces, np.array(caps, int).reshape(-1, 3)])

    def solid(self, points):
        own = points[self.first]
        p, low, high, tree = solid(np.concatenate([own, [own[rim].mean(axis=0) for rim in self.rims]]) if self.rims else own, self.faces)
        return p[:len(p)-len(self.rims)], low, high, tree  # the middles of the closed holes come last and are no real points
