# SPDX-License-Identifier: GPL-3.0-or-later
"""Finds sudden jumps in the movement of any armature, mesh or other object of a scene, at every half frame.

In a script:      from jumps import jumps; assert not jumps(obj)
From the shell:   blender -b scene.blend --python-exit-code 1 --python tests/jumps.py -- [names of objects]

Without names it looks at every armature and every mesh that an armature moves. The add-on is not needed.
A step counts as a jump if it differs from the mean of the steps before and after it by more than `LEAST` and
by more than `RATIO` times the typical step of the same point nearby. Steady and evenly changing speed give 0.
Sitting, turning and handing over stay below 1.2 times. A knee that snaps to another solution had 169 times.
"""
import sys

import bpy
import numpy as np

LEAST, RATIO = 0.002, 1.5  # m, about one pixel when a person fills a 1080p picture, and share of the typical step
NEAR = 8  # half frames on each side that say what is typical
BLOCK = 200  # half frames in memory at once


def odd_steps(places, names, first=0):
    """Jumps in `places` (half frames, points, 3) as {name: (difference in m, typical step in m, half frame)}."""
    step = np.diff(places, axis=0)
    size = np.linalg.norm(step, axis=2)
    odd = np.linalg.norm(step[1:-1]-(step[:-2]+step[2:])/2, axis=2)
    found = {}
    for k in np.flatnonzero(odd.max(axis=1) > LEAST):
        points = np.flatnonzero(odd[k] > LEAST)
        around = [i for i in range(max(0, k+1-NEAR), min(len(size), k+2+NEAR)) if i != k+1]
        usual = np.median(size[np.ix_(around, points)], axis=0)
        for p, typical in zip(points, usual):
            if odd[k, p] > max(RATIO*typical, found.get(names[p], (0,))[0]):
                found[names[p]] = float(odd[k, p]), float(typical), int(first+k+1)
    return found


def points_of(obj):
    """Names of the points that are followed, and a function that gives their places in the current frame."""
    def world(o, points):
        m = np.array(o.matrix_world)
        return points @ m[:3, :3].T + m[:3, 3]

    if obj.type == 'ARMATURE':
        # A plan may set the first bone of a chain down elsewhere while the body stays where it is.
        bones = [b.name for b in obj.pose.bones if b.parent or not b.children]

        def places(o):
            return world(o, np.array([p for n in bones for p in (o.pose.bones[n].head, o.pose.bones[n].tail)]))
        return [n for b in bones for n in (b, b+' (tip)')], places
    if obj.type == 'MESH':
        groups = [g.name for g in obj.vertex_groups]
        names = [groups[max(v.groups, key=lambda g: g.weight).group] if v.groups else obj.name for v in obj.data.vertices]

        def places(o):
            flat = np.empty(len(o.data.vertices)*3, 'f')
            o.data.vertices.foreach_get('co', flat)
            return world(o, flat.reshape(-1, 3))
        return names, places
    return [obj.name], lambda o: world(o, np.zeros((1, 3)))


def jumps(obj, start=None, end=None):
    """Jumps of an object between two frames, {part: (difference in m, typical step in m, frame)}. Finds a planted one or fails."""
    scene = bpy.context.scene
    start, end = scene.frame_start if start is None else start, scene.frame_end if end is None else end
    names, places = points_of(obj)
    last, now, found = 2*(end-start), scene.frame_current, {}

    def at(k):
        scene.frame_set(start+k//2, subframe=(k % 2)/2)
        return places(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))

    try:
        for block in range(0, last, BLOCK):
            first = max(0, block-NEAR-2)
            seen = np.array([at(k) for k in range(first, min(last, block+BLOCK+NEAR+2)+1)])
            for name, jump in odd_steps(seen, names, first).items():
                found[name] = max(found.get(name, (0,)), jump)
            if block == 0 and len(seen) > 4:  # planted: everything moves aside in the middle and stays there
                fault = seen.copy()
                far = np.linalg.norm(np.diff(seen, axis=0), axis=2).max()
                fault[len(seen)//2:] += (max(0.006, 3*far), 0, 0)
                assert set(odd_steps(fault, names)) == set(names), f'{obj.name}: a planted jump was not found'
    finally:
        scene.frame_set(now)
    return {name: (odd, typical, start+k/2) for name, (odd, typical, k) in found.items()}


def report(obj, found):
    print(f'{obj.name}: {len(found)} parts jump' if found else f'{obj.name}: no jumps')
    for name, (odd, typical, frame) in sorted(found.items(), key=lambda x: -x[1][0])[:8]:
        print(f'    {name}: {odd*1000:.1f} mm aside before frame {frame}, its typical step there is {typical*1000:.2f} mm')


if __name__ == '__main__':
    wanted = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
    objects = [bpy.data.objects[n] for n in wanted] or [
        o for o in bpy.context.scene.objects if o.type == 'ARMATURE' or o.type == 'MESH' and o.find_armature()]
    results = [(o, jumps(o)) for o in objects]
    for result in results:
        report(*result)
    assert objects and not any(found for _, found in results), 'Something jumps'
