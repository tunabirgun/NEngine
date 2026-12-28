# SPDX-License-Identifier: GPL-3.0-or-later
"""Directing checks for a cutaway street, using the camera listener's evaluated sightlines."""
from math import isfinite

import bpy
import numpy as np

from ..scene.spatial_audio import _camera_tracks


def check_staging(actors, *, scene=None, bounds=None, doors=(), blockers=(), focus=(),
                  companions=(), walking=(), max_speed=3.5):
    """Check named torso markers, in metres, over the full Blender frame range.

    bounds = xmin, ymin, xmax, ymax. Door circles are (x, y, radius).
    focus = (name, first, last) cues that must stay visible.
    companions = (name, other, first, last, max_gap) in XY.
    walking = (name, first, last, min_metres) for beats that must keep moving.
    Intervals include both endpoints. Use check_motion for the dressed meshes.
    """
    scene = scene or bpy.context.scene
    first, last = scene.frame_start, scene.frame_end
    n = last-first+1
    if not actors or not isfinite(max_speed) or max_speed <= 0 or n < 1:
        raise ValueError('Supply actors, a frame range and a positive speed limit')
    if bounds is not None:
        x0, y0, x1, y1 = bounds
        if not all(map(isfinite, bounds)) or x0 >= x1 or y0 >= y1:
            raise ValueError('Expected a finite street rectangle')
    doors = tuple(doors)
    if any(not all(map(isfinite, (x,y,r))) or r <= 0 for x,y,r in doors):
        raise ValueError('Expected a positive doorway radius')
    tracks = _camera_tracks(actors.values(), scene=scene, blockers=blockers, smoothing=0., visual=True)
    issues, positions, seen = [], {}, {}

    def span(name, a, b):
        if name not in actors or type(a) is not int or type(b) is not int or not first <= a <= b <= last:
            raise ValueError('Use a known actor and a cue inside the shot')
        return slice(a-first, b-first+1)

    def report(code, name, mask, start=first, **details):
        edges = np.flatnonzero(np.diff(np.r_[False, mask, False]))
        for a, b in edges.reshape(-1, 2):
            issues.append(dict(code=code, actor=name, first=start+int(a), last=start+int(b)-1, **details))

    for name, actor in actors.items():
        track = tracks[actor]
        xy = positions[name] = track['position'][:, :2]
        if not np.isfinite(xy).all():
            raise ValueError('Invalid marker position')
        camera = track['in_frame'] & (track['occlusion'] < .8)
        visible = seen[name] = camera & ~track['hidden']
        speed = np.linalg.norm(np.diff(xy, axis=0), axis=1)*scene.render.fps/scene.render.fps_base
        report('MARK_JUMP', name, (speed > max_speed) & (visible[1:] | visible[:-1]), first+1)
        # Check the actual intersection with the edge, even for a narrow door
        # midway between two samples. Hiding a mesh in open view is a separate fault.
        if bounds is not None:
            opened = np.zeros(n-1, bool)
            x, y = xy.T
            inside = (x >= x0) & (x <= x1) & (y >= y0) & (y <= y1)
            crossing = inside[:-1] != inside[1:]
            for i in np.flatnonzero(crossing):
                a, b = (xy[i], xy[i+1]) if inside[i] else (xy[i+1], xy[i])
                delta = b-a
                t = min(((hi if d > 0 else lo)-v)/d for v,d,lo,hi in
                        zip(a, delta, (x0,y0), (x1,y1)) if d)
                edge = a + t*delta
                opened[i] = any(np.linalg.norm(edge-(u,v)) <= r for u,v,r in doors)
            report('OPEN_EDGE', name, crossing & ~opened & (visible[1:] | visible[:-1]), first+1)
        switched = track['hidden'][1:] != track['hidden'][:-1]
        report('VISIBLE_SWITCH', name, switched & (visible[1:] | visible[:-1]), first+1)

    for name, a, b in focus:
        interval = span(name, a, b)
        report('FOCUS_HIDDEN', name, ~seen[name][interval], a)
    for name, other, a, b, gap in companions:
        interval = span(name, a, b)
        if other not in actors or not isfinite(gap) or gap <= 0:
            raise ValueError('Check companion and maximum distance')
        distance = np.linalg.norm(positions[name][interval]-positions[other][interval], axis=1)
        report('COMPANION_GAP', name, distance > gap, a, partner=other)
    for name, a, b, minimum in walking:
        interval = span(name, a, b)
        if not isfinite(minimum) or minimum <= 0:
            raise ValueError('Expected positive travel')
        path = positions[name][interval]
        travel = float(np.max(np.linalg.norm(path-path[0], axis=1)))
        if travel < minimum:
            issues.append(dict(code='WALK_STALLED', actor=name, first=a, last=b, measured=travel, required=minimum))
    return dict(ok=not issues, violations=issues, checked=dict(frames=n, actors=len(actors)))
