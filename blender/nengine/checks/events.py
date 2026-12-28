# SPDX-License-Identifier: GPL-3.0-or-later
"""Collect authored motion between regular samples without changing the gait sampling rate."""
import math

import numpy as np


def _curves(action, slot):
    if action is None:
        return
    for layer in action.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                if slot is None or bag.slot == slot:
                    yield from bag.fcurves


def _keys(curve):
    if curve.mute:
        return
    points = curve.keyframe_points
    n = len(points)
    if not n:
        return
    coords = np.empty(2*n, 'f4')
    points.foreach_get('co', coords)
    yield from coords[::2]
    if n < 2:
        return
    # Find turns within Bezier segments, including a dip followed by a return
    # between two equal endpoints. Extrema of the cubic solve a quadratic.
    right = np.empty_like(coords)
    left = np.empty_like(coords)
    points.foreach_get('handle_right', right)
    points.foreach_get('handle_left', left)
    y0, y3 = coords[1:-2:2], coords[3::2]
    y1, y2 = right[1:-2:2], left[3::2]
    lo, hi = np.minimum(y0,y3), np.maximum(y0,y3)
    extreme = (np.minimum(y1,y2)<lo-1e-7) | (np.maximum(y1,y2)>hi+1e-7)
    for k in np.flatnonzero(extreme):
        if points[int(k)].interpolation != 'BEZIER':
            continue
        a,b,c,d = [float(v[k]) for v in (y0,y1,y2,y3)]
        for root in np.roots([d-3*c+3*b-a, 2*(a-2*b+c), b-a]):
            if abs(root.imag)>1e-7 or not 0 < root.real < 1:
                continue
            u = float(root.real)
            v = 1-u
            i = int(k)*2
            yield v**3*coords[i]+3*v*v*u*right[i]+3*v*u*u*left[i+2]+u**3*coords[i+2]
    if curve.data_path.endswith(('rotation_euler','rotation_axis_angle')):
        # Retain intermediate orientations of rapid spins even if both rotation matrices agree.
        for i in np.flatnonzero(np.abs(y3-y0)>math.pi/2):
            n = math.ceil(abs(float(y3[i]-y0[i]))/(math.pi/2))
            if n>4096:
                raise ValueError('Split very fast spins into shorter actions before checking')
            start, end = float(coords[2*i]),float(coords[2*i+2])
            yield from (start+(end-start)*j/n for j in range(1,n))


def between_keys(scene, first, last, step):
    """Return irregular knots, including actions mapped into NLA scene time."""
    events = set()
    visited = set()
    for obj in scene.objects:
        for item in (obj, obj.data, getattr(obj.data,'shape_keys',None)):
            if item is None or item in visited:
                continue
            visited.add(item)
            anim = item.animation_data
            if anim is None:
                continue
            if anim.action:
                for curve in _curves(anim.action, anim.action_slot):
                    events.update(map(float, _keys(curve)))
            for track in anim.nla_tracks:
                if track.mute:
                    continue
                for clip in track.strips:
                    if clip.mute or clip.type != 'CLIP' or not clip.action:
                        continue
                    a,b = clip.action_frame_start,clip.action_frame_end
                    if b<=a:
                        continue
                    local = {float(t) for curve in _curves(clip.action,clip.action_slot)
                              for t in _keys(curve) if a<=t<=b}
                    for cycle in range(math.ceil(clip.repeat)):
                        for t in local:
                            dist = (b-t if clip.use_reverse else t-a)+cycle*(b-a)
                            frame = clip.frame_start + dist*clip.scale
                            if frame <= clip.frame_end:
                                events.add(frame)
    return sorted({round(v,6) for v in events if first<v<last and
                   abs((v-first)/step-round((v-first)/step)) > 1e-5})
