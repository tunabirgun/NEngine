# SPDX-License-Identifier: MIT
# Translated from src/characters/cat_coat.js. Do not edit.
"""Short directional fibres on a continuous skin. Pigment is stored in
rest coordinates so the markings move with the animal's spine.
"""
import math
from ..js import (Float32Array, Obj, Set, Uint8Array, at, div, irange, iround, length as js_length, map_with, put, rem,
    set_item, slice_of, take, text, truthy, undefined, whole)
from ..core import three as T
from ..core.math import glide, hash2, lerp, tau

grain = undefined

def catFur(color, roughness):
    global grain
    if not grain:
        w = 192
        h = 256
        data = Uint8Array(w * h * 4)
        for y in range(h):
            for x in range(w):
                i = 4 * (w * y + x)
                fibre = rem(x + iround(1.7 * math.sin(tau * y / 64 + tau * x / w)), w)
                value = 0.54 * hash2(fibre, math.floor(y / 8), 71) + 0.31 * hash2(fibre, math.floor((y + 3) % h / 4),
                    93) + 0.15 * hash2(x, y, 78)
                data[i] = set_item(data, i + 1, set_item(data, i + 2, iround(223 + 32 * value)))
                data[i + 3] = 255
        grain = T.DataTexture(data, w, h)
        grain.wrapS = grain.wrapT = T.RepeatWrapping
        grain.magFilter = T.LinearFilter
        grain.minFilter = T.LinearMipmapLinearFilter
        grain.generateMipmaps = grain.needsUpdate = True
    return T.MeshPhysicalMaterial(Obj(color=color, map=grain, roughness=roughness, metalness=0, sheen=0.29,
        sheenColor=T.Color(color).lerp(T.Color(0xfff4df), 0.28), sheenRoughness=0.87))

# A single indexed surface. Leg openings share their boundary vertices
# with the trunk. The neck and tail continue the same rings at either end.
N = 32
last = 48

def vec(*_):
    return T.Vector3()
profile = [
# width, depth and centre offset in units of chest size
[0.25, 0.22, 0.09], [0.55, 0.49, 0.015], [0.675, 0.625, -0.013], [0.706, 0.651, -0.03], [0.68, 0.637, -0.043], [0.654,
    0.656, -0.057], [0.648, 0.683, -0.070], [0.627, 0.659, -0.06], [0.541, 0.553, -0.03]]
headForm = [
# height, forward reach, width and depth of each section in head radii
[-1.14, -0.40, 0.89, 0.97], [-0.94, -0.28, 0.823, 0.887], [-0.72, -0.19, 0.797, 0.851], [-0.53, -0.056, 0.83,
    0.937], [-0.36, 0.032, 0.946, 1.036], [-0.21, 0.065, 1, 1.085], [-0.05, 0.054, 1.024, 1.091], [0.08, 0.009, 1.036,
    1.05], [0.22, -0.021, 1.011, 1.012], [0.38, -0.05, 0.961, 0.934], [0.52, -0.066, 0.877, 0.864], [0.65, -0.083,
    0.752, 0.741], [0.758, -0.084, 0.622, 0.622], [0.85, -0.078, 0.419, 0.434], [0.902, -0.076, 0.19, 0.207]]

def ring(j=undefined, m=undefined, *_):
    return N * j + rem(m + N, N)

def bridge(faces, a, b):
    for k in range(len(a)):
        q = rem(k + 1, len(a))
        faces.extend([a[k], a[q], b[k], a[q], b[q], b[k]])

def cap(faces, ids=undefined, *_):
    for i in range(1, len(ids) - 1):
        faces.extend([ids[0], ids[i], ids[i + 1]])

def catBody(K, body, spec, materials, pattern, name, rig):
    pelvis, lumbar, head, tail, legs, ears = rig.pelvis, rig.lumbar, rig.head, rig.tail, rig.legs, rig.ears
    geo = T.BufferGeometry()
    rgb = []
    uv = []
    index = []
    trunk = []
    tint = T.Color()
    cream = T.Color(0xf6e7d4)
    primary = materials.primary.color
    accent = materials.secondary.color
    stripe = T.Color(0x9d4a1d) if spec.variant == "ginger" else accent
    tabby = pattern == "tabby"
    van = pattern == "van"
    plush = spec.fur == "plush"
    fur = spec.fur == "silky" or spec.fur == "brush"

    def vertex(m, n, v, *_):
        i = whole(len(rgb) / 3)
        uv.extend([div(m, n), v])
        tint.multiplyScalar(0.962 + 0.066 * hash2(m, i, 53))
        rgb.extend([tint.r, tint.g, tint.b])
        return i

    sockets = [Obj(start=3 if i < 2 else 36, angle=25 if truthy(rem(i, 2)) else 12 if i < 2 else 15,
        along=18 if i < 2 else 11, span=11 if i < 2 else 8) for i, _ in enumerate(legs)]
    for j in range(last + 1):
        k = min(7, math.floor(j / 6))
        f = div(j, 6) - k
        def fn(b, i):
            a = at(profile, max(k - 1, 0))[i]
            c = profile[k + 1][i]
            d = profile[min(k + 2, 8)][i]
            return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)))
        rx, ry, cy = take(map_with(profile[k], fn), 3)
        u = lerp(-0.192, 1.025, div(j, last))
        row = []
        for m in range(N):
            s = math.sin(m * tau / N)
            c = math.cos(m * tau / N)
            x = c * rx * lerp(spec.pelvisW, spec.chestW, glide(0.15, 0.85, u))
            y = (cy + s * ry) * spec.chestDepth + (spec.shoulderH - spec.hipH) * glide(0.38, 1, u)
            row.append(Obj(x=x, y=y, z=u * spec.bodyLen))
            tint.copy(primary)
            if tabby:
                arc = u * 33 + 2.23 * s + 0.65 * c + 0.94 * math.sin(13 * u + 1.8 * c) + 0.59 * math.sin(5 * s - 11 * u)
                band = glide(0.02, 0.962, math.cos(arc))
                tint.lerp(stripe, max(0.54 * glide(0.72, 0.987, s), 0.93 * band * glide(-0.86, -0.21, s)))
                tint.lerp(cream, 0.82 * glide(-0.3, -0.91, s) * (0.52 + 0.48 * glide(0.54, 0.96, u)))
            elif pattern == "tuxedo":
                tint.lerp(accent, glide(-0.56, -0.97, s) * glide(0.52, 0.98, u))
            vertex(m, N, div(j, last))
            if j and not any(j > h.start and j <= h.start + h.along and rem(m + N - h.angle,
                    N) < h.span for h in sockets):
                a_2 = ring(j - 1, m)
                b_2 = ring(j - 1, m + 1)
                p = ring(j, m)
                q = ring(j, m + 1)
                index.extend([a_2, b_2, p, b_2, q, p])
        trunk.append(Obj(row=row, bend=glide(0.02, 0.755, u), breath=glide(0.32, 0.87, u)))

    def extend(rim, rows, pigment):
        sections = []
        for j in irange(1, rows, last=True):
            def fn(_, i):
                tint.copy(primary)
                pigment(j, i, div(j, rows), div(i * tau, len(rim)))
                return vertex(i, len(rim), div(j, rows))
            ids = map_with(rim, fn)
            bridge(index, rim, ids)
            rim = ids
            sections.append(ids)
        cap(index, rim)
        return sections

    def fn_2(j, i, u, a):
        y, _, w = take(at(headForm, j - 1), 3)
        x = w * math.cos(a)
        s = math.sin(a)
        if tabby:
            stripes = glide(0.06, 0.94, math.cos(19 * x + 1.2 * y + 1.6 * s))
            tint.lerp(stripe, 0.81 * stripes * glide(0.26, 0.85, y + 0.37 * s) + 0.55 * glide(0.98, 0.1,
                abs(x)) * glide(0.2, 0.9, s) * glide(0.19, -0.6, y))
            tint.lerp(cream, 0.87 * glide(-0.21, -0.82, s) * glide(0.05, -0.39, y))
        elif van:
            tint.lerp(accent, glide(0.045, 0.236, abs(x + 0.06)) * glide(0.04, 0.42, y + 0.26 * s))
        elif pattern == "tuxedo":
            tint.lerp(accent, glide(-0.4, -0.94, s) * glide(0.08, -0.65, y))
    crown = extend([ring(last, m) for m in range(N)], len(headForm), fn_2)
    # The pinnae rise directly from the crown. Each tip follows its own
    # articulated ear control, with the attachment smoothly fading to zero.
    def fn_3(_, j):
        def fn_2(_, m):
            y, z, w, d = take(headForm[j], 4)
            x = w * math.cos(m * tau / N)
            reach = math.hypot((abs(x) - 0.61) / 0.384, (z - d * math.sin(m * tau / N) + 0.1) / 0.346)
            return Obj(side=-1 if x < 0 else 1, weight=glide(0.12, 0.64, y) * max(0, 1 - reach))
        return [fn_2(undefined, i) for i in range(N)]
    tips = map_with(crown, fn_3)
    def fn_4(j, i, u, a):
        if tabby or van:
            if van:
                tint.copy(accent)
            tint.lerp(darkRed if van else stripe, max(0.96 * glide(0.03, 0.91, math.cos(12 * tau * u * 0.5 + 0.58
                * math.sin(a))), glide(0.89, 0.945, u)))
    brush = extend([ring(0, -m) for m in range(N)], 38, fn_4)
    def fn_5(opts, i):
        start, angle, along, span = opts.start, opts.angle, opts.along, opts.span
        rim = []
        for k in irange(span):
            rim.append(ring(start, angle + k))
        for k in irange(along):
            rim.append(ring(start + k, angle + span))
        k = span
        while k > 0:
            rim.append(ring(start + along, angle + k))
            k -= 1
        k = along
        while k > 0:
            rim.append(ring(start + k, angle))
            k -= 1
        def fn(j, m, u, a):
            if tabby:
                mark = glide(0.1, 0.9, math.cos(22 * u + 1.16 * math.sin(a) + 0.2 * i))
                tint.lerp(stripe, 0.76 * mark * glide(0.94, 0.52, u))
                tint.lerp(cream, 0.35 * glide(0.74, 0.96, u))
            elif pattern == "tuxedo":
                tint.lerp(accent, glide(0.66, 0.9, u))
        sections = extend(rim, 20, fn)
        # Continue the actual edge colour onto the leg before the leg rings
        # take over, including the asymmetry of the stripes on the back.
        for row in range(5):
            for m in range(len(rim)):
                for c in range(3):
                    i_2 = 3 * sections[row][m] + c
                    put(rgb, i_2, lerp(rgb[3 * rim[m] + c], rgb[i_2], glide(-1, 5, row)))
        # A smooth parameter along the perimeter keeps the front of the
        # branch facing the toes, including at the four socket corners.
        def fn_2(_, k):
            t = div(k, span + along)
            return ((div(k, span) if k < span else 1 + div(k - span, along)) if t < 1 else 2 + div(k - span - along,
                span) if k < 2 * span + along else 3 + div(k - 2 * span - along, along)) * tau / 4 - 3 * tau / 8
        angles = map_with(rim, fn_2)
        return Obj(rim=rim, sections=sections, angles=angles)
    limbs = map_with(sockets, fn_5)
    pos = T.BufferAttribute(Float32Array(len(rgb)), 3)
    pos.setUsage(T.DynamicDrawUsage)
    geo.setAttribute("position", pos)
    geo.setAttribute("color", T.Float32BufferAttribute(rgb, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uv, 2))
    geo.setIndex(index)
    # Round the shared edges at the roots of the limbs. A fixed number of
    # relaxation passes from the freshly posed coordinates keeps seeks exact.
    links = [Set() for _ in irange(pos.count)]
    for i in range(0, len(index), 3):
        for k_2 in range(3):
            a_2 = index[i + k_2]
            b_2 = index[i + (k_2 + 1) % 3]
            links[a_2].add(b_2)
            links[b_2].add(a_2)
    smooth = Set()
    for limb in limbs:
        for i in limb.rim:
            smooth.add(i)
        for row in slice_of(limb.sections, 0, 15):
            for i in row:
                smooth.add(i)
    for row in crown[0:5]:
        for i in row:
            smooth.add(i)
    for i in range(N):
        smooth.add(ring(last, i))
    for i in [*smooth]:
        for j_2 in links[i]:
            smooth.add(j_2)
    adjacency = [[3 * i, *[j * 3 for j in links[i]]] for i in smooth]
    buffer = Float32Array(js_length(pos.array))
    coat = materials.primary.clone()
    coat.color.set(0xffffff)
    coat.vertexColors = True
    mesh = K.mesh(body, geo, coat)
    mesh.name = text(name) + ".mantle"
    mesh.userData.nxDynamicVertices = True
    mesh.userData.tailTip = brush[len(brush) - 1]
    v = vec()
    base = vec()
    joint = vec()
    axis = vec()
    side = vec()
    vertical = vec()
    inverse = T.Matrix4()
    local = T.Matrix4()
    tailPath = [vec(undefined, i) for i in range(4)]
    tailCurve = T.CatmullRomCurve3(tailPath, False, "catmullrom", 0.455)
    pad = vec()
    a = vec()
    b = vec()
    wrist = vec()
    forearm = vec()
    across = vec()
    def update(expand=undefined, settled=undefined, chord=undefined, *_):
        inverse.copy(body.matrixWorld).invert()
        hinge = lumbar.position.z
        for j in range(last + 1):
            src = trunk[j]
            row, bend, breath = src.row, src.bend, src.breath
            high = 1 + expand * breath
            wide = high + 0.263 * settled * (1 - 0.94 * breath)
            for m in range(N):
                p = row[m]
                x = p.x * wide
                y = p.y * high * (1 + 0.216 * settled)
                z = p.z * chord
                v.set(x, y, z - hinge).applyQuaternion(lumbar.quaternion)
                v.set(lerp(x, v.x, bend), lerp(y, v.y, bend), lerp(z, v.z + hinge, bend))
                v.applyQuaternion(pelvis.quaternion).add(pelvis.position)
                pos.setXYZ(ring(j, m), v.x, max(0.001, v.y), v.z)
        # Turn the throat into the underside of the head. Ease the lowest
        # rings back into the chest so a sideways look never opens a seam.
        local.multiplyMatrices(inverse, head.matrixWorld)
        for j in range(len(crown)):
            y, z, w, d = take(headForm[j], 4)
            r = spec.headR * (1.14 if plush else 1.12)
            for m in range(N):
                angle = m * tau / N
                s = math.sin(angle)
                c = math.cos(angle)
                snout = 0.145 * glide(-0.71, -1, s) * glide(0.49, 0.09, abs(y + 0.25))
                v.set(r * w * c, r * y, r * (z - s * d + snout))
                tip = tips[j][m]
                if tip.weight > 0:
                    base.set(tip.side * 0.21, 1, 0.037).applyQuaternion(ears[1 if tip.side > 0 else 0].quaternion)
                    v.addScaledVector(base, spec.earH * tip.weight)
                v.applyMatrix4(local)
                base.fromBufferAttribute(pos, ring(last, m))
                v.lerp(base, 1 - glide(-2, 3.8, j))
                pos.setXYZ(crown[j][m], v.x, max(0.001, v.y), v.z)
        # Parallel transport keeps the rings normal to a curling tail.
        for j in range(3):
            tailPath[j].setFromMatrixPosition(tail[j].matrixWorld).applyMatrix4(inverse)
        tailPath[3].set(0, 0, -spec.tailLen / 3).applyMatrix4(tail[2].matrixWorld).applyMatrix4(inverse)
        # A seated tail rests on the pavement until the tip is lifted.
        # Retain the heading of each joint and its length as the tip flicks.
        lift = 0
        length = spec.tailLen / 3
        for k in range(1, 4):
            ht = spec.tailRadius * (1.03 if fur else 1.13 - 0.103 * k) + 0.0016
            rest = 1.11 + (0.063 if spec.fur else -0.048) if k == 1 else 0.02 if k == 2 else 0.015
            up = at(tail, k - 1).rotation.x - rest
            lift += length * math.sin(max(0, up - 0.035))
            a.set(0, 0, -1).transformDirection(at(tail, k - 1).matrixWorld).transformDirection(inverse)
            prev = at(tailPath, k - 1)
            p = tailPath[k]
            p.y = lerp(p.y, ht + lift, settled)
            span = math.sqrt(max(0, length * length - (p.y - prev.y) ** 2))
            scale = span / max(1e-6, math.hypot(a.x, a.z))
            p.x = prev.x + a.x * scale
            p.z = prev.z + a.z * scale
        side.set(1, 0, 0).applyQuaternion(pelvis.quaternion)
        for j in range(len(brush)):
            u = div(j + 1, len(brush))
            tailCurve.getPoint(u, joint)
            tailCurve.getPoint(max(0, u - 0.011), a)
            tailCurve.getPoint(min(1, u + 0.011), b)
            axis.subVectors(a, b).normalize()
            vertical.crossVectors(axis, side).normalize()
            side.crossVectors(vertical, axis).normalize()
            width = spec.tailRadius * (0.72 + 0.36 * math.sin(math.pi * u) if fur else 1.18 - 0.36 * u) * (1 - 0.83
                * glide(0.95, 1, u))
            joint.y = max(width + 0.001, joint.y)
            for m in range(N):
                angle = -m * tau / N
                v.copy(joint).addScaledVector(side, width * math.cos(angle)).addScaledVector(vertical,
                    width * math.sin(angle))
                base.fromBufferAttribute(pos, ring(0, -m))
                v.lerp(base, 1 - glide(-1, 3, j))
                pos.setXYZ(brush[j][m], v.x, max(0.0005, v.y), v.z)
        for i in range(4):
            src_2 = legs[i]
            origin, knee, hock, eff, end = src_2.origin, src_2.knee, src_2.hock, src_2.eff, src_2.end
            src_3 = limbs[i]
            sections, rim, angles = src_3.sections, src_3.rim, src_3.angles
            fore = i >= 2
            low = 0 if fore else glide(0.162, 0.077, origin.y)
            r = spec.legRadius
            fold = glide(0.31, 0.86, div(eff.y, spec.shoulderH)) if fore else 0
            if fold:
                a.subVectors(knee, origin).normalize()
                b.subVectors(eff, knee).normalize()
                wrist.set(0, 0, 1).applyQuaternion(end.quaternion)
                side.set(1, 0, 0)
                across.copy(side).applyQuaternion(end.quaternion)
            for j in range(20):
                toe = j >= 16
                rx = rz = undefined
                if not toe:
                    t = div(j + 1, 16)
                    bend = 0.47 if fore else 0.32
                    if t < bend:
                        joint.lerpVectors(origin, knee, t / bend)
                    elif not fore and t < 0.73:
                        joint.lerpVectors(knee, hock, div(t - bend, 0.73 - bend))
                    else:
                        joint.lerpVectors(knee if fore else hock, eff, div(t - (bend if fore else 0.73),
                            1 - bend if fore else 0.27))
                    top = 1.55 if fore else 2.11
                    rx = r * lerp(top, 0.848, glide(0.04, 0.76 if fore else 0.72, t))
                    rz = rx * (1 + (0.31 if fore else 0.65) * (1 - glide(0.26, 0.76, t)))
                    if not fore:
                        f = glide(0, 1, t)
                        base.lerpVectors(origin, eff, f)
                        base.x -= (-1 if i == 0 else 1) * 0.001
                        base.y = lerp(0.141, 0.005, f) * spec.chestDepth / 0.108
                        base.z = lerp(origin.z + 0.034, eff.z - 0.019, f) + 0.014 * math.sin(math.pi * f)
                        joint.lerp(base, low)
                        mound = math.sqrt(max(0, 1 - (2 * f - 1) ** 2))
                        rx = lerp(rx, 0.02 + 0.026 * mound, low)
                        rz = lerp(rz, 0.05 + 0.046 * mound, low)
                    offset = 0.49 * spec.pawH * glide(0.74, 1, t)
                    if fold:
                        # Sweep the coat around the bent elbow. Horizontal rings would
                        # turn inside out as soon as the paw rises above the joint.
                        turn = glide(bend - 0.17, bend + 0.17, t)
                        axis.lerpVectors(a, b, turn).normalize()
                        axis.lerp(wrist, glide(0.81, 1.043, t)).normalize()
                        curl = 0.024 * math.sin(math.pi * turn)
                        joint.addScaledVector(b, curl).addScaledVector(a, -curl)
                        # Unwind the transported section into the paw's own frame.
                        if t > 0.63:
                            turnToPad = math.atan2(vertical.dot(across), side.dot(across))
                            side.applyAxisAngle(axis, turnToPad * glide(0.625, 1, t))
                        vertical.crossVectors(axis, side).normalize()
                        side.crossVectors(vertical, axis).normalize()
                        joint.addScaledVector(b, -offset * fold)
                    joint.y += offset * (1 - fold)
                for m in range(len(rim)):
                    c = math.cos(angles[m])
                    s = math.sin(angles[m])
                    if toe:
                        step = j - 16
                        w = [1.03, 1.14, 1.05, 0.79][step]
                        pad.set(spec.pawR * w * c, spec.pawH * [0.21, -0.34, -0.79, -1][step],
                            spec.pawLen * (0.20 + 0.694 * w * s)).applyQuaternion(end.quaternion).add(eff)
                        v.copy(pad)
                        if fold:
                            # A curled paw leads with the toes. Turn the last sections
                            # progressively from the standing pad to a rounded toe cap.
                            width = [1.04, 1.08, 0.88, 0.45][step]
                            forearm.set(spec.pawR * width * c, spec.pawH * (1.04 * width * s - 0.39),
                                spec.pawLen * [-0.017, 0.313, 0.63,
                                0.852][step]).applyQuaternion(end.quaternion).add(eff)
                            v.lerp(forearm, fold)
                    else:
                        v.set(joint.x + rx * c, max(0.0004, joint.y - low * 0.024 * (1 - s * s)), joint.z + rz * s)
                        if fold:
                            forearm.copy(joint).addScaledVector(side, rx * c).addScaledVector(vertical, rz * s)
                            v.lerp(forearm, fold)
                        base.fromBufferAttribute(pos, rim[m])
                        v.lerp(base, 1 - glide(-2, 4 + 3 * low, j))
                    pos.setXYZ(sections[j][m], v.x, max(0, v.y), v.z)
        data = pos.array
        for step in range(8):
            buffer.set(data)
            for n in range(len(adjacency)):
                neighbours = adjacency[n]
                i = neighbours[0]
                for c in range(3):
                    sum = 0
                    for q in range(1, len(neighbours)):
                        sum += buffer[neighbours[q] + c]
                    data[i + c] = lerp(buffer[i + c], div(sum, len(neighbours) - 1), 0.59)
        pos.needsUpdate = True
        geo.computeVertexNormals()
        geo.computeBoundingBox()
        geo.computeBoundingSphere()
    return update

darkRed = T.Color(0x854326)
