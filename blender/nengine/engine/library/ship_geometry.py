# SPDX-License-Identifier: MIT
# Translated from src/library/ship_geometry.js. Do not edit.
"""Shipyard primitives. Rings run from the starboard quarter towards the bow."""
import math
from ..js import (Map, Obj, Set, div, from_end, get, irange, length as js_length, number, pairs, rem, take, text,
    undefined, whole)
from ..core import three as T

sides = [-1, 1]
paint = Obj(white=0xf4f3eb, shade=0xb7c6c9, trim=0x82999f, navy=0x142c40, black=0x182127, steel=0x59666b,
    brass=0xbf904c, teak=0xc39463, glass=0x21495d, sky=0x5890a1, red=0xb64130, orange=0xfa6922, gold=0xf7b642,
    sea=0x248d94)

# Rounded rectangular plan with independently swept front and back corners.
def plan(w=undefined, aft=undefined, fore=undefined, r=undefined, reach=undefined, x=0):
    if reach is undefined:
        reach = r
    points = []
    for s in [1, -1]:
        for end in [-s, s]:
            z = fore if end > 0 else aft
            run = reach if end > 0 else r
            for i in range(6 + 1):
                a = (i if s == end else 6 - i) * math.pi / 12
                points.append([x + s * (w - r + r * math.cos(a)), z + end * run * (math.sin(a) - 1)])
    return points

up = T.Vector3(0, 1, 0)
glazing = Set([paint.glass, paint.sky, 0x34677a, 0x42bcc4])

# One instance buffer per primitive and finish. Lofted parts have unique outlines
# and share a vertex-coloured draw instead. Each moving pivot owns its own batch.
def shipyard(K, root):
    batches = Map()
    parts = [[], []]
    primitives = Obj(panel=lambda *_: T.BoxGeometry(), post=lambda *_: T.CylinderGeometry(1, 1, 1, 12),
        pipe=lambda *_: T.CylinderGeometry(1, 1, 1, 7), dome=lambda *_: T.SphereGeometry(1, 20, 14),
        ring=lambda *_: T.TorusGeometry(1, 0.24, 8, 24))

    def instance(type_=undefined, color=undefined, x=undefined, y=undefined, z=undefined, w=undefined, h=undefined,
            d=undefined, rotation=undefined):
        glass = glazing.has(color)
        key = text(type_) + "Glass" if glass else type_
        if not batches.has(key):
            batches.set(key, Obj(type=type_, glass=glass, entries=[]))
        q = rotation if get(rotation, "isQuaternion") else T.Quaternion().setFromEuler(T.Euler(*(rotation or [])))
        matrix = T.Matrix4().compose(T.Vector3(x, y, z), q, T.Vector3(w, h, d))
        batches.get(key).entries.append([matrix, color])

    def box(*args):
        args = list(args)
        return instance("panel", *args)
    def post(c, x=undefined, y=undefined, z=undefined, r=undefined, h=undefined, rotation=undefined, *_):
        return instance("post", c, x, y, z, r, h, r, rotation)
    def ball(*args):
        args = list(args)
        return instance("dome", *args)
    def ring(c=undefined, x=undefined, y=undefined, z=undefined, r=undefined, rotation=undefined, *_):
        return instance("ring", c, x, y, z, r, r, r, rotation)

    def pipe(c, a, b, radius, *_):
        v = T.Vector3().fromArray(b).sub(T.Vector3().fromArray(a))
        length = v.length()
        instance("pipe", c, *[(t + b[i]) / 2 for i, t in enumerate(a)], radius, length, radius,
            T.Quaternion().setFromUnitVectors(up, v.normalize()))

    # Independent cap vertices give a sharp deck edge without faceting the sides.
    def loft(c, layers=undefined, deck=undefined, *_):
        if deck is undefined:
            deck = c
        n = js_length(layers[0][1])
        pos = []
        rgb = []
        uv = []
        idx = []
        tint = T.Color(c)
        top = T.Color(deck)

        def vertex(x, y, z, color=undefined):
            pos.extend([x, y, z])
            rgb.extend([color.r, color.g, color.b])
            uv.extend([x, z])

        for y, outline, *_ in layers:
            start = whole(len(pos) / 3)
            for x, z, *_ in outline:
                vertex(x, y, z, tint)
            if start:
                for i in irange(n):
                    a = start + i
                    b = start + rem(i + 1, n)
                    idx.extend([a - n, a, b, a - n, b, b - n])
        for end in [0, 1]:
            y, outline = take(from_end(layers, -1) if end else layers[0], 2)
            start = whole(len(pos) / 3)
            color = top if end else tint
            cx = 0
            cz = 0
            for x, z, *_ in outline:
                cx += x
                cz += z
                vertex(x, y, z, color)
            vertex(div(cx, n), y, div(cz, n), color)
            for i in irange(n):
                a = start + i
                b = start + rem(i + 1, n)
                if end:
                    idx.extend([start + n, b, a])
                else:
                    idx.extend([start + n, a, b])
        g = T.BufferGeometry()
        g.setAttribute("position", T.Float32BufferAttribute(pos, 3))
        g.setAttribute("color", T.Float32BufferAttribute(rgb, 3))
        g.setAttribute("uv", T.Float32BufferAttribute(uv, 2))
        g.setIndex(idx)
        g.computeVertexNormals()
        parts[number(glazing.has(c))].append(g)

    def slab(c, y, h=undefined, outline=undefined, deck=undefined, *_):
        loft(c, [[y, outline], [y + h, outline]], deck)

    # Spaced uprights and continuous handrails, including the rounded returns.
    def rails(outline, y, height=undefined, closed=undefined, cap=undefined, *_):
        if height is undefined:
            height = 1.05
        if closed is undefined:
            closed = True
        if cap is undefined:
            cap = paint.white
        i = 0
        while i < len(outline) - (0 if closed else 1):
            x, z = take(outline[i], 2)
            u, v = take(outline[rem(i + 1, len(outline))], 2)
            count = math.ceil(math.hypot(u - x, v - z) / 2.25)
            for j in range(count):
                box(paint.white, x + div((u - x) * j, count), y + height / 2, z + div((v - z) * j, count), 0.052,
                    height, 0.052)
            for h in [height * 0.51, height]:
                pipe(cap if h == height else paint.shade, [x, y + h, z], [u, y + h, v], 0.047 if h == height else 0.027)
            i += 1
        if not closed:
            x, z = take(from_end(outline, -1), 2)
            box(paint.white, x, y + height / 2, z, 0.052, height, 0.052)

    def finish(*_):
        def material(glass=undefined, vertexColors=undefined):
            return K.mat("#ffffff", 0.19 if glass else 0.5, 0.36 if glass else 0.1,
                Obj(name="shipGlazing" if glass else "shipEnamel", vertexColors=vertexColors))

        def attach(o=undefined, name=undefined, *_):
            o.name = text(root.name) + "." + text(name)
            o.castShadow = o.receiveShadow = True
            o.userData.nxNoBake = True
            root.add(o)

        for i, geometries in enumerate(parts):
            if not len(geometries):
                continue
            g = geometries[0] if len(geometries) == 1 else T.mergeGeometries(geometries, False)
            # Retain the plating seams as separate closed shells for auditManifolds.
            start = 0
            def fn(opts):
                nonlocal start
                count = opts.index.count
                shell = Obj(start=start, count=count, solid=True, open=None)
                start += count
                return shell
            g.userData.nxShells = [fn(v) for v in geometries]
            attach(T.Mesh(g, material(i, True)), "windows" if i else "plating")
        for item in batches:
            key, part = take(item, 2)
            type_, glass, entries = part.type, part.glass, part.entries
            mesh = T.InstancedMesh(primitives[type_](), material(glass, False), len(entries))
            tint = T.Color()
            for i, (matrix, color, *_) in pairs(entries):
                mesh.setMatrixAt(i, matrix)
                mesh.setColorAt(i, tint.set(color))
            attach(mesh, key)

    return Obj(box=box, post=post, pipe=pipe, ball=ball, ring=ring, loft=loft, slab=slab, rails=rails, finish=finish)

