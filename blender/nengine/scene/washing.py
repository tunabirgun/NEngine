# SPDX-License-Identifier: GPL-3.0-or-later
"""Washing on a line: towels, shirts and trousers that hang in folds from their pegs and swing in a light wind."""
import random

import bpy
from mathutils import Vector
import numpy as np

from .made import made, tied
from .rig import object_in
from .wind import Wind, blow

WAYS = ('Swing', 'Swing later', 'Folds', 'Belly')


def _sheet(q, mesh, line, u0, w, h, *, pegs, phase, drop=0., top=0., side=0., tall=1.):
    """Grid of cloth below the line. `top` is the depth where it begins, `side` how far its foot stands out."""
    at, out, along = line
    points, faces, ways = mesh
    nu, nv, first = max(9, int(w * 34)), max(8, int(h * 26)), len(points)
    lay, deep = q.uniform(-.02, .02), q.uniform(.020, .034)
    for iv in range(nv + 1):
        v = iv / nv
        d = top + v * h
        share = d / tall
        for iu in range(nu + 1):
            s = iu / nu
            peg = .022 * abs(np.sin(np.pi * pegs * s)) * (1. - share) if top == 0. else 0.
            turn = 2. * np.pi * pegs * s + phase + .8 * share
            size = deep * (.35 + .65 * share ** .7) if top == 0. else deep
            p = at(u0 + (.5 + (s - .5) * (1. - .10 * share)) * w + side * v)
            p[2] -= drop + d + peg
            points.append(p + out * (size * np.sin(turn) + lay * share + .008 * np.sin(5.3 * s + 3.1 * v + phase)))
            far = share ** 1.35
            ways[0].append(out * far * np.cos(phase))
            ways[1].append(-out * far * np.sin(phase))
            ways[2].append(out * size * np.cos(turn) * share ** .6 + along * .25 * size * np.sin(turn) * share)
            ways[3].append(out * (.5 * far * np.sin(2.2 * np.pi * share + phase)) - np.array((0., 0., .15 * far)))
    row = nu + 1
    faces += [(i, i + 1, i + row + 1, i + row) for iv in range(nv) for i in range(first + iv * row, first + iv * row + nu)]
    return nu * nv


def hang_washing(collection, a, b, materials, *, seed=0, sag=.16, wind=1., start=None, seconds=10., fps=24.,
                 name='Washing', anchors=None):
    """Fill the line from `a` to `b` (Blender world metres) and return one moving mesh.

    The line itself hangs `sag` metres deep in a parabola; draw it with the same curve. Shirts are pegged
    at the hem, trousers at the waist. A piece about a metre long swings in 1.7 s; `wind` scales how
    far (1 is a light breeze, about 10 cm at the foot). A Wind instead carries the
    shot's gusts to the line and supplies its own frame rate. Give two fixed anchor
    objects to also build the cord, with the ties recorded in their local frames.
    """
    a, b = np.asarray(a, float), np.asarray(b, float)
    length = float(np.linalg.norm(b - a))
    if anchors is not None and (len(anchors) != 2 or not all(isinstance(o, bpy.types.Object) for o in anchors)):
        raise ValueError('Give two fixed anchor objects')
    if length < 1.2 or not materials or seconds <= 0. or (not isinstance(wind, Wind) and wind < 0.):
        raise ValueError('Use a line of at least 1.2 m, one or more materials, a positive time and wind of 0 or more')
    along = (b - a) / length
    out = np.array((-along[1], along[0], 0.))
    if np.linalg.norm(out) < .5:
        raise ValueError('A washing line runs nearly level')
    out /= np.linalg.norm(out)
    at = lambda x: a + (b - a) * (x / length) - np.array((0., 0., 4. * sag * (x / length) * (1. - x / length)))
    if anchors is not None:
        bpy.context.view_layer.update()
        ends = [(o, o.matrix_world.inverted() @ Vector(p)) for o, p in zip(anchors, (a, b))]
        curve = bpy.data.curves.new(name + ' line', 'CURVE')
        curve.dimensions, curve.bevel_depth = '3D', .003
        spline = curve.splines.new('POLY')
        spline.points.add(32)
        for point, u in zip(spline.points, np.linspace(0., length, 33)):
            point.co = (*at(u), 1.)
        cord = tied(object_in(collection, curve.name, curve), *ends)
        made(cord, 'washing line', content=(cord['nengine_tied'], sag))
    q, line = random.Random(seed), (at, out, along)
    mesh, slots = ([], [], ([], [], [], [])), []
    u = .28
    while u < length - .38:
        w, h = min(q.uniform(.38, .72), length - .30 - u), q.uniform(.55, 1.08)
        slot, phase = q.randrange(len(materials)), q.uniform(0., 2. * np.pi)
        kind = q.choice(('towel', 'towel', 'shirt', 'trousers')) if w > .42 and h > .6 else 'towel'
        if kind == 'shirt':
            h = min(h, .74)
            n = _sheet(q, mesh, line, u + .07, w - .14, h, pegs=2, phase=phase, tall=h)
            for e, x in ((-1, u + .05), (1, u + w - .19)):
                n += _sheet(q, mesh, line, x, .14, .20, pegs=1, phase=phase + e, drop=-.02, top=h - .20, side=e * .05, tall=h)
        elif kind == 'trousers':
            wide, h = min(w, .46), max(h, .92)
            n = _sheet(q, mesh, line, u, wide, .24, pegs=2, phase=phase, tall=h)
            for e in (0, 1):
                n += _sheet(q, mesh, line, u + e * wide * .52, wide * .46, h - .235, pegs=1, phase=phase + .7 * e,
                            drop=-.005, top=.235, side=(e - .5) * .03, tall=h)
        else:
            n = _sheet(q, mesh, line, u, w, h, pegs=3 if w > .56 else 2, phase=phase, tall=h)
        slots += [slot] * n
        u += w + q.uniform(.14, .34)
    base = np.array(mesh[0])
    data = bpy.data.meshes.new(name)
    data.from_pydata(base.tolist(), [], mesh[1])
    for m in materials:
        data.materials.append(m)
    data.polygons.foreach_set('material_index', slots)
    data.polygons.foreach_set('use_smooth', np.ones(len(slots), bool))
    o = bpy.data.objects.new(name, data)
    collection.objects.link(o)
    if isinstance(wind, Wind):
        free = np.hypot(*(np.linalg.norm(way, axis=1) for way in mesh[2][:2]))
        return blow(o, wind, free.clip(0., 1.), kind='washing', axis=out, start=start, seconds=seconds)
    start = 1 if start is None else start
    o.shape_key_add(name='Basis')
    frames = np.arange(0, int(np.ceil(seconds * fps)) + 2, 2)
    t = frames / fps
    gust = wind * (.55 + .45 * np.sin(.37 * t + .6) * np.sin(.151 * t + 2.))
    beat, lift = 3.75 * t + .9 * np.sin(.29 * t), .03 * wind * (.5 + .5 * np.sin(.23 * t + 1.1))
    values = ((.012 * wind + .052 * gust * np.cos(beat) + lift), (.012 * wind + .052 * gust * np.sin(beat) + lift),
              np.clip(.55 * gust * np.sin(.61 * beat + .4), -1., 1.), .045 * gust * np.sin(.83 * beat + 1.9))
    for key, way, value in zip(WAYS, mesh[2], values):
        block = o.shape_key_add(name=key)
        block.slider_min, block.slider_max = -1., 1.
        block.data.foreach_set('co', (base + np.array(way)).astype('f4').ravel())
        for f, v in zip(frames, value):
            block.value = float(v)
            block.keyframe_insert('value', frame=start + float(f))
    return made(o, 'washing')
