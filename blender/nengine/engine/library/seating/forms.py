# SPDX-License-Identifier: MIT
# Translated from src/library/seating/forms.js. Do not edit.
"""Sculptural forms shared by the seating and table catalog.

Every builder returns one closed, outward-wound mesh in metres:
  `sweep`    a rounded bar, tube or strap carried along a path, with per-station size
  `level`    the same bar cut by horizontal planes, so shaped legs stand flat on the floor
  `turned`   a lathe-turned leg or post sheared between its foot and its head
  `shell`    a parametric surface given an even thickness
  `cushion`  a crowned pad with rounded edges and optional tufting
  `loft`     a tube of any closed section, capped at both ends
  `beads`    a scatter of small ellipsoids in one mesh
"""
import math
from ...js import (Map, Obj, at as js_at, default, div, fields as js_fields, fill, get, i32, irange, iround, is_number,
    length as js_length, map_with, merge, nil, pop, push as js_push, rem, reverse, sign as js_sign, slice_of, take,
    truthy, undefined, whole)
from ...core import three as T

PI = math.pi
TAU = PI * 2

def lerp(a=undefined, b=undefined, u=undefined):
    return a + (b - a) * u

def solidMesh(K, parent, material, geo):
    """Mesh from a finished geometry, flagged as a solid like every other atelier builder."""
    K.ensureOutward(geo)
    return K.solid(K.mesh(parent, geo, material))

def sectionPoints(w, t, corner=undefined, segments=undefined):
    """Unit cross-section with exact normals: a disc for `corner = 1`, otherwise a rectangle whose
    corners are rounded by that share of the shorter half-size.
    """
    out = []
    if corner >= 1 and abs(w - t) < 1e-9:
        for i in irange(segments):
            a = div(i, segments) * TAU
            out.append([w * math.cos(a), t * math.sin(a), math.cos(a), math.sin(a)])
        return out
    r = max(1e-4, min(w, t) * min(corner, 0.999))
    arc = max(2, iround(segments / 4))
    for q in range(4):
        cx = (1 if q == 0 or q == 3 else -1) * (w - r)
        cy = (1 if q < 2 else -1) * (t - r)
        for i in range(arc + 1):
            a = (q + div(i, arc)) * (PI / 2)
            out.append([cx + r * math.cos(a), cy + r * math.sin(a), math.cos(a), math.sin(a)])
    return out

def filleted(points, bend, opts=undefined):
    """Points along a polyline whose corners are rounded with arcs of radius `bend`."""
    closed, steps = js_fields(opts, closed=False, steps=7)
    v = [T.Vector3(*p) for p in points]
    n = len(v)
    out = []
    for i in range(n):
        if not closed and (i == 0 or i == n - 1):
            out.append(v[i].toArray())
            continue
        p = v[i]
        a = js_at(v, rem(i + n - 1, n)).clone().sub(p)
        b = v[rem(i + 1, n)].clone().sub(p)
        la = a.length()
        lb = b.length()
        a.divideScalar(la)
        b.divideScalar(lb)
        half = math.acos(max(-1, min(1, a.dot(b)))) / 2
        if half > PI / 2 - 1e-3:
            out.append(p.toArray())
            continue
        r = bend[i] if isinstance(bend, list) else bend
        cut = min(div(r, math.tan(half)), la * 0.49, lb * 0.49)
        radius = cut * math.tan(half)
        centre = a.clone().add(b).normalize().multiplyScalar(div(radius, math.sin(half))).add(p)
        from_ = p.clone().addScaledVector(a, cut).sub(centre)
        to = p.clone().addScaledVector(b, cut).sub(centre)
        sweep = PI - 2 * half
        for k in irange(0, steps, last=True):
            u = div(k, steps) * sweep
            out.append(from_.clone().multiplyScalar(div(math.sin(sweep - u), math.sin(sweep))).addScaledVector(to,
                div(math.sin(u), math.sin(sweep))).add(centre).toArray())
    return out

def evenly(points, samples, closed=False):
    """The same polyline read at `samples` even steps, so index and length advance together."""
    list_ = [*points, points[0]] if closed else points
    along = [0]
    for i_2 in range(1, len(list_)):
        along.append(js_at(along, i_2 - 1) + math.hypot(*[v - js_at(list_, i_2 - 1)[k] for k,
            v in enumerate(list_[i_2])]))
    total = along[len(along) - 1]
    out = []
    i = 1
    for n in irange(0, samples, last=True):
        s = div(n, samples) * total
        while i < len(list_) - 1 and along[i] < s:
            i += 1
        u = min(1, max(0, (s - js_at(along, i - 1)) / max(1e-12, along[i] - js_at(along, i - 1))))
        out.append([lerp(v, list_[i][k], u) for k, v in enumerate(js_at(list_, i - 1))])
    if closed:
        pop(out)
    return out

def arc(centre, u=undefined, v=undefined, radius=undefined, from_=undefined, to=undefined, samples=16):
    """Circular arc in the plane of two unit axes, `from` and `to` in radians."""
    def fn(_, i):
        a = lerp(from_, to, div(i, samples))
        return [c + radius * (math.cos(a) * u[k] + math.sin(a) * v[k]) for k, c in enumerate(centre)]
    return [fn(undefined, i) for i in irange(samples + 1)]

def sizeAt(spec, u):
    if is_number(spec):
        return spec
    if callable(spec):
        return spec(u)
    x = u * (js_length(spec) - 1)
    i = min(js_length(spec) - 2, math.floor(x))
    return lerp(spec[i], spec[i + 1], x - i)

def level(K, parent=undefined, material=undefined, path=undefined, options=undefined):
    """Shaped leg or post: `sweep` with horizontal sections, so its foot sits flat."""
    if options is undefined:
        options = Obj()
    return sweep(K, parent, material, path, merge(Obj(up=[0, 0, 1]), options, level=True))

def turned(K, parent=undefined, material=undefined, foot=undefined, head=undefined, profile=undefined,
        segments=undefined, *_):
    """Turned post from `foot` to `head`. `profile` lists `[radius, share of height]`; the axis is
    sheared rather than tilted, which keeps both ends level.
    """
    if segments is undefined:
        segments = 14
    h = head[1] - foot[1]
    points = [[0, profile[0][1] * h], *[[r, u * h] for r, u, *_ in profile], [0, profile[len(profile) - 1][1] * h]]
    mesh = K.lathe(parent, material, points, foot[0], foot[1], foot[2], segments)
    kx = div(head[0] - foot[0], h)
    kz = div(head[2] - foot[2], h)
    if kx or kz:
        mesh.geometry.applyMatrix4(T.Matrix4().set(1, kx, 0, 0, 0, 1, 0, 0, 0, kz, 1, 0, 0, 0, 0, 1))
    return mesh

def outline(points, samples=undefined):
    """Closed outline sampled from a Catmull-Rom loop through `points` in a plane."""
    if samples is undefined:
        samples = 48
    return [[x, y] for x, y, *_ in curve([[x, y, 0] for x, y, *_ in points], samples, True)]

def mirrored(half, *_):
    """Outline of the left half given bottom to top, mirrored about x = 0."""
    return [*half, *[[-x, y] for x, y, *_ in reverse(slice_of(half))]]

__all__ = ["filleted", "evenly", "curve", "arc", "sweep", "level", "turned", "shell", "cushion", "loft", "curveAt",
    "beads", "board", "outline", "mirrored"]


# Written by hand: numpy vectorization of closedGeometry, sweep, shell, cushion, loft and beads.
import numpy as _np
from ...js import Float32Array as _Float32Array, Uint16Array as _Uint16Array, Uint32Array as _Uint32Array
from ...core.vertex_normals import updateVertexNormals as _updateVertexNormals


def _f32_attr(data, item_size):
    arr = _np.ascontiguousarray(data, dtype=_np.float32).ravel()
    buf = _Float32Array(0)
    buf.frombytes(arr.tobytes())
    return T.BufferAttribute(buf, item_size)


def _idx_attr(index):
    arr = _np.ascontiguousarray(index, dtype=_np.uint32).ravel()
    if arr.size and int(arr.max()) > 65535:
        buf = _Uint32Array(0)
        buf.frombytes(arr.tobytes())
    else:
        buf = _Uint16Array(0)
        buf.frombytes(arr.astype(_np.uint16).tobytes())
    return T.BufferAttribute(buf, 1)


def closedGeometry(positions, normals, uvs, index):
    geo = T.BufferGeometry()
    geo.setAttribute("position", _f32_attr(positions, 3))
    if normals is not None and len(normals):
        geo.setAttribute("normal", _f32_attr(normals, 3))
    geo.setAttribute("uv", _f32_attr(uvs, 2))
    geo.index = _idx_attr(index)
    return geo


def _unit_rows(v):
    ln = _np.linalg.norm(v, axis=-1, keepdims=True)
    return _np.where(ln > 0.0, v / _np.where(ln > 0.0, ln, 1.0), 0.0)


def _eval_centripetal_cr(pts, t_arr, closed):
    """Evaluate Three.js centripetal CatmullRomCurve3.getPoint(t) vectorized over t_arr."""
    l = len(pts)
    p = (l if closed else l - 1) * t_arr
    ip = _np.floor(p).astype(_np.int64)
    w = p - ip
    if closed:
        ip = _np.where(ip > 0, ip, ip + (_np.floor(_np.abs(ip) / l).astype(_np.int64) + 1) * l)
    else:
        at_end = (w == 0.0) & (ip == l - 1)
        ip = _np.where(at_end, l - 2, ip)
        w = _np.where(at_end, 1.0, w)

    p1 = pts[ip % l]
    p2 = pts[(ip + 1) % l]
    if closed:
        p0 = pts[(ip - 1) % l]
        p3 = pts[(ip + 2) % l]
    else:
        p0_ext = 2.0 * pts[0] - pts[1]
        p3_ext = 2.0 * pts[l - 1] - pts[l - 2]
        p0 = _np.where((ip > 0)[:, None], pts[_np.maximum(0, ip - 1)], p0_ext[None, :])
        p3 = _np.where((ip + 2 < l)[:, None], pts[_np.minimum(l - 1, ip + 2)], p3_ext[None, :])

    dt0 = _np.sum((p0 - p1) ** 2, axis=1) ** 0.25
    dt1 = _np.sum((p1 - p2) ** 2, axis=1) ** 0.25
    dt2 = _np.sum((p2 - p3) ** 2, axis=1) ** 0.25
    dt1 = _np.where(dt1 < 1e-4, 1.0, dt1)
    dt0 = _np.where(dt0 < 1e-4, dt1, dt0)
    dt2 = _np.where(dt2 < 1e-4, dt1, dt2)

    t1 = ((p1 - p0) / dt0[:, None] - (p2 - p0) / (dt0 + dt1)[:, None] + (p2 - p1) / dt1[:, None]) * dt1[:, None]
    t2 = ((p2 - p1) / dt1[:, None] - (p3 - p1) / (dt1 + dt2)[:, None] + (p3 - p2) / dt2[:, None]) * dt1[:, None]
    c0 = p1
    c1 = t1
    c2 = -3.0 * p1 + 3.0 * p2 - 2.0 * t1 - t2
    c3 = 2.0 * p1 - 2.0 * p2 + t1 + t2
    w1 = w[:, None]
    w2 = w1 * w1
    return c0 + c1 * w1 + c2 * w2 + c3 * (w2 * w1)


def curve(points, samples=24, closed=False):
    """Evenly sampled centripetal Catmull-Rom curve matching Three.js getSpacedPoints."""
    pts = _np.asarray(points, dtype=_np.float64)
    divs = 200
    t_arc = _np.arange(divs + 1, dtype=_np.float64) / divs
    arc_pts = _eval_centripetal_cr(pts, t_arc, bool(closed))
    seg = _np.linalg.norm(_np.diff(arc_pts, axis=0), axis=1)
    arc_lens = _np.concatenate(([0.0], _np.cumsum(seg)))
    total_len = float(arc_lens[-1])

    s_i = int(samples)
    u_arr = _np.arange(s_i + 1, dtype=_np.float64) / s_i
    targets = u_arr * total_len
    idx = _np.clip(_np.searchsorted(arc_lens, targets, side='right') - 1, 0, divs - 1)
    exact = arc_lens[idx] == targets
    la = arc_lens[idx]
    lb = arc_lens[idx + 1]
    span = lb - la
    frac = _np.where(exact, 0.0, _np.where(span > 0.0, (targets - la) / _np.where(span > 0.0, span, 1.0), 0.0))
    t_mapped = (idx + frac) / divs
    t_mapped = _np.where(u_arr >= 1.0, 1.0, _np.where(u_arr <= 0.0, 0.0, t_mapped))
    out = _eval_centripetal_cr(pts, t_mapped, bool(closed)).tolist()
    if closed:
        out.pop()
    return out


_CIRCLE_CACHE = {}
_ARC_CACHE = {}


def _section_np(w, t, corner, segments):
    """Vectorized sectionPoints matching forms.sectionPoints exactly."""
    seg_i = int(segments)
    if corner >= 1 and abs(w - t) < 1e-9:
        trig = _CIRCLE_CACHE.get(seg_i)
        if trig is None:
            a = (_np.arange(seg_i, dtype=_np.float64) / seg_i) * TAU
            trig = (_np.cos(a), _np.sin(a))
            _CIRCLE_CACHE[seg_i] = trig
        ca, sa = trig
        out = _np.empty((seg_i, 4), dtype=_np.float64)
        out[:, 0] = w * ca
        out[:, 1] = t * sa
        out[:, 2] = ca
        out[:, 3] = sa
        return out
    r = max(1e-4, min(w, t) * min(corner, 0.999))
    arc = max(2, iround(segments / 4))
    cached = _ARC_CACHE.get(arc)
    if cached is None:
        t_i = _np.arange(arc + 1, dtype=_np.float64) / arc
        q = _np.arange(4, dtype=_np.float64)[:, None]
        a = (q + t_i[None, :]) * (PI * 0.5)
        ca, sa = _np.cos(a).ravel(), _np.sin(a).ravel()
        sx = _np.repeat(_np.array([1.0, -1.0, -1.0, 1.0], dtype=_np.float64), arc + 1)
        sy = _np.repeat(_np.array([1.0, 1.0, -1.0, -1.0], dtype=_np.float64), arc + 1)
        cached = (ca, sa, sx, sy)
        _ARC_CACHE[arc] = cached
    ca, sa, sx, sy = cached
    out = _np.empty((len(ca), 4), dtype=_np.float64)
    out[:, 0] = sx * (w - r) + r * ca
    out[:, 1] = sy * (t - r) + r * sa
    out[:, 2] = ca
    out[:, 3] = sa
    return out


def sweep(K, parent, material, path=undefined, opts=undefined):
    """Carries a section along `path` (numpy vectorized)."""
    w, t, r, corner, up, closed, segments, cap, level = js_fields(
        opts, w=0.03, t=0.03, r=None, corner=0.35, up=[0, 1, 0], closed=False, segments=12, cap=0, level=False
    )
    pts = _np.asarray(path, dtype=_np.float64)
    n = len(pts)
    seg_lens = _np.linalg.norm(_np.diff(pts, axis=0), axis=1) if n > 1 else _np.empty(0, dtype=_np.float64)
    lengths = _np.concatenate(([0.0], _np.cumsum(seg_lens)))
    total = float(lengths[n - 1]) + (float(_np.linalg.norm(pts[0] - pts[n - 1])) if closed else 0.0)

    s_list = []
    shrink_list = []
    if not closed and cap > 0:
        end = min(cap, total * 0.4)
        k = 4
        for i in range(k + 1):
            a = (i / k) * (PI / 2)
            s_list.append(end * (1.0 - math.cos(a)))
            shrink_list.append(math.sin(a))
        for i in range(n):
            li = float(lengths[i])
            if li > end + 1e-5 and li < total - end - 1e-5:
                s_list.append(li)
                shrink_list.append(1.0)
        for i in range(k, -1, -1):
            a = (i / k) * (PI / 2)
            s_list.append(total - end * (1.0 - math.cos(a)))
            shrink_list.append(math.sin(a))
    else:
        s_list = lengths.tolist()
        shrink_list = [1.0] * n

    s_arr = _np.asarray(s_list, dtype=_np.float64)
    shrink_arr = _np.asarray(shrink_list, dtype=_np.float64)
    m = len(s_arr)

    if cap > 0 and not closed:
        centres = _np.empty((m, 3), dtype=_np.float64)
        for idx_s, s_val in enumerate(s_list):
            i = 0
            while i < n - 2 and lengths[i + 1] < s_val:
                i += 1
            span = lengths[i + 1] - lengths[i]
            u_l = (s_val - lengths[i]) / span if span > 0 else 0.0
            centres[idx_s] = pts[i] + (pts[i + 1] - pts[i]) * u_l
    else:
        centres = pts.copy()

    ii = _np.arange(m, dtype=_np.int64)
    ia = (ii + m - 1) % m if closed else _np.maximum(0, ii - 1)
    ib = (ii + 1) % m if closed else _np.minimum(m - 1, ii + 1)
    tangents = _unit_rows(centres[ib] - centres[ia])

    ref = _np.asarray(up, dtype=_np.float64)
    ref_n = float(_np.linalg.norm(ref))
    if ref_n > 0.0:
        ref = ref / ref_n
    sides = _np.empty((m, 3), dtype=_np.float64)
    lifts = _np.empty((m, 3), dtype=_np.float64)
    if level:
        lvl_lift = _np.array([ref[0], 0.0, ref[2]], dtype=_np.float64)
        lvl_n = float(_np.linalg.norm(lvl_lift))
        if lvl_n > 0.0:
            lvl_lift /= lvl_n
        up_axis = _np.array([0.0, 1.0 if pts[n - 1, 1] >= pts[0, 1] else -1.0, 0.0], dtype=_np.float64)
        lvl_side = _np.cross(lvl_lift, up_axis)
        sides[:] = lvl_side
        lifts[:] = lvl_lift
    else:
        has_r = not nil(r)
        rx, ry, rz = float(ref[0]), float(ref[1]), float(ref[2])
        plx = ply = plz = 0.0
        t_list = tangents.tolist()
        s_rows = []
        l_rows = []
        for i in range(m):
            tx, ty, tz = t_list[i]
            dot_rt = rx * tx + ry * ty + rz * tz
            lx = rx - tx * dot_rt
            ly = ry - ty * dot_rt
            lz = rz - tz * dot_rt
            ln_l = math.sqrt(lx * lx + ly * ly + lz * lz)
            if has_r or ln_l < 0.05:
                if i:
                    sx0, sy0, sz0 = plx, ply, plz
                elif ln_l < 0.05:
                    if abs(tx) < 0.7:
                        sx0, sy0, sz0 = 1.0, 0.0, 0.0
                    else:
                        sx0, sy0, sz0 = 0.0, 0.0, 1.0
                else:
                    sx0, sy0, sz0 = lx, ly, lz
                dot_st = sx0 * tx + sy0 * ty + sz0 * tz
                lx = sx0 - tx * dot_st
                ly = sy0 - ty * dot_st
                lz = sz0 - tz * dot_st
                ln_l = math.sqrt(lx * lx + ly * ly + lz * lz)
            if ln_l > 0.0:
                inv_l = 1.0 / ln_l
                lx *= inv_l; ly *= inv_l; lz *= inv_l
            cx = ly * tz - lz * ty
            cy = lz * tx - lx * tz
            cz = lx * ty - ly * tx
            ln_s = math.sqrt(cx * cx + cy * cy + cz * cz)
            if ln_s > 0.0:
                inv_s = 1.0 / ln_s
                cx *= inv_s; cy *= inv_s; cz *= inv_s
            plx, ply, plz = lx, ly, lz
            l_rows.append((lx, ly, lz))
            s_rows.append((cx, cy, cz))
        lifts = _np.asarray(l_rows, dtype=_np.float64)
        sides = _np.asarray(s_rows, dtype=_np.float64)

    twist = 0.0
    if closed and not nil(r):
        back = lifts[m - 1] - tangents[0] * float(_np.dot(lifts[m - 1], tangents[0]))
        bn = float(_np.linalg.norm(back))
        if bn > 0.0:
            back /= bn
        twist = math.atan2(float(_np.dot(_np.cross(back, lifts[0]), tangents[0])), float(_np.dot(back, lifts[0])))

    has_r = not nil(r)
    const_sec = (cap == 0) and (is_number(r) if has_r else (is_number(w) and is_number(t)))
    if const_sec:
        s0 = _section_np(r, r, 1, segments) if has_r else _section_np(w / 2.0, t / 2.0, corner, segments)
        sec_raw = _np.broadcast_to(s0[None, :, :], (m, len(s0), 4))
    else:
        secs = []
        for i in range(m):
            u = s_list[i] / total if total > 0 else 0.0
            lost = cap * (1.0 - shrink_list[i])
            if has_r:
                rv = sizeAt(r, u)
                hr = max(rv * 0.15, rv - lost)
                secs.append(_section_np(hr, hr, 1, segments))
            else:
                hw = sizeAt(w, u) / 2.0
                ht = sizeAt(t, u) / 2.0
                secs.append(_section_np(max(hw * 0.15, hw - lost), max(ht * 0.15, ht - lost), corner, segments))
        sec_raw = _np.stack(secs, axis=0)

    ring = sec_raw.shape[1]
    sec = _np.concatenate((sec_raw, sec_raw[:, 0:1, :]), axis=1)
    ds = _np.hypot(_np.diff(sec[:, :, 0], axis=1), _np.diff(sec[:, :, 1], axis=1))
    around = _np.concatenate((_np.zeros((m, 1), dtype=_np.float64), _np.cumsum(ds, axis=1)), axis=1)

    turn = twist * (s_arr / max(total, 1e-9))[:, None]
    ct = _np.cos(turn)
    st = _np.sin(turn)
    x = sec[:, :, 0] * ct - sec[:, :, 1] * st
    y = sec[:, :, 0] * st + sec[:, :, 1] * ct
    nx = sec[:, :, 2] * ct - sec[:, :, 3] * st
    ny = sec[:, :, 2] * st + sec[:, :, 3] * ct

    pos_tube = centres[:, None, :] + sides[:, None, :] * x[:, :, None] + lifts[:, None, :] * y[:, :, None]
    nrm_tube = _unit_rows(sides[:, None, :] * nx[:, :, None] + lifts[:, None, :] * ny[:, :, None])
    uv_tube = _np.stack((_np.broadcast_to(s_arr[:, None], (m, ring + 1)), around), axis=2)

    stride = ring + 1
    spans = m if closed else m - 1
    si = _np.arange(spans, dtype=_np.int32)[:, None]
    a_i = si * stride
    b_i = ((si + 1) % m) * stride
    jj = _np.arange(ring, dtype=_np.int32)[None, :]
    idx_tube = _np.stack((a_i + jj, a_i + jj + 1, b_i + jj + 1, a_i + jj, b_i + jj + 1, b_i + jj), axis=2).ravel()

    pos_flat = pos_tube.reshape(-1, 3)
    nrm_flat = nrm_tube.reshape(-1, 3)
    uv_flat = uv_tube.reshape(-1, 2)

    if not closed:
        ang = (_np.arange(ring, dtype=_np.float64) / ring) * TAU
        cos_a = 0.01 * _np.cos(ang)
        sin_a = 0.01 * _np.sin(ang)
        cap_pos, cap_nrm, cap_uv, cap_idx = [pos_flat], [nrm_flat], [uv_flat], [idx_tube]
        v_count = len(pos_flat)
        j_arr = _np.arange(ring, dtype=_np.int32)
        jn_arr = (j_arr + 1) % ring
        for i_end, sgn in ((0, -1), (m - 1, 1)):
            flat = _np.array([0.0, js_sign(float(tangents[i_end, 1])) * sgn, 0.0],
                dtype=_np.float64) if level else tangents[i_end] * sgn
            ring_pts = pos_tube[i_end, :ring]
            cp = _np.vstack((centres[i_end:i_end + 1], ring_pts))
            cn = _np.broadcast_to(flat[None, :], (ring + 1, 3))
            cu = _np.empty((ring + 1, 2), dtype=_np.float64)
            cu[0] = (s_list[i_end], 0.0)
            cu[1:, 0] = s_list[i_end] + cos_a
            cu[1:, 1] = sin_a
            p_idx = v_count + 1 + j_arr
            q_idx = v_count + 1 + jn_arr
            b_arr = _np.full(ring, v_count, dtype=_np.int32)
            tri_c = _np.stack((b_arr, q_idx, p_idx) if sgn < 0 else (b_arr, p_idx, q_idx), axis=1).ravel()
            cap_pos.append(cp)
            cap_nrm.append(cn)
            cap_uv.append(cu)
            cap_idx.append(tri_c)
            v_count += ring + 1
        pos_flat = _np.vstack(cap_pos)
        nrm_flat = _np.vstack(cap_nrm)
        uv_flat = _np.vstack(cap_uv)
        idx_tube = _np.concatenate(cap_idx)

    return solidMesh(K, parent, material, closedGeometry(pos_flat, nrm_flat, uv_flat, idx_tube))


def shell(K, parent, material, at, opts=undefined, *_):
    """Closed shell on parametric surface `at(u, v)` (numpy vectorized)."""
    nu, nv, thickness, offset, uvScale = js_fields(opts, nu=24, nv=12, thickness=0.01, offset=0, uvScale=1)
    nu_i, nv_i = int(nu), int(nv)
    cols = nu_i + 1
    inv_nu = 1.0 / nu_i
    inv_nv = 1.0 / nv_i
    us = [i * inv_nu for i in range(cols)]
    mid = _np.asarray(
        [at(ui, j * inv_nv) for j in range(nv_i + 1) for ui in us],
        dtype=_np.float64,
    ).reshape(nv_i + 1, cols, 3)

    ii = _np.arange(cols)
    jj = _np.arange(nv_i + 1)
    du = mid[:, _np.minimum(nu_i, ii + 1)] - mid[:, _np.maximum(0, ii - 1)]
    dv = mid[_np.minimum(nv_i, jj + 1), :] - mid[_np.maximum(0, jj - 1), :]
    nx_c = du[:, :, 1] * dv[:, :, 2] - du[:, :, 2] * dv[:, :, 1]
    ny_c = du[:, :, 2] * dv[:, :, 0] - du[:, :, 0] * dv[:, :, 2]
    nz_c = du[:, :, 0] * dv[:, :, 1] - du[:, :, 1] * dv[:, :, 0]
    normal = _unit_rows(_np.stack((nx_c, ny_c, nz_c), axis=-1))

    if callable(thickness):
        half = _np.asarray(
            [thickness(ui, j * inv_nv) * 0.5 for j in range(nv_i + 1) for ui in us],
            dtype=_np.float64,
        ).reshape(nv_i + 1, cols, 1)
    else:
        half = float(thickness) * 0.5

    f0 = mid + normal * (offset + half)
    f1 = mid + normal * (offset - half)

    mid_r = mid[nv_i >> 1]
    along = _np.concatenate(([0.0], _np.cumsum(_np.linalg.norm(_np.diff(mid_r, axis=0), axis=1)))) * uvScale
    mid_c = mid[:, nu_i >> 1]
    across = _np.concatenate(([0.0], _np.cumsum(_np.linalg.norm(_np.diff(mid_c, axis=0), axis=1)))) * uvScale

    uv_grid = _np.empty((nv_i + 1, cols, 2), dtype=_np.float64)
    uv_grid[:, :, 0] = along[None, :]
    uv_grid[:, :, 1] = across[:, None]
    uv_flat = uv_grid.reshape(-1, 2)

    n_mid = (nv_i + 1) * cols
    f0_flat = f0.reshape(n_mid, 3)
    f1_flat = f1.reshape(n_mid, 3)
    nrm_flat = normal.reshape(n_mid, 3)
    mid_flat = mid.reshape(n_mid, 3)

    gi = _np.arange(nu_i, dtype=_np.int32)[None, :]
    gj = _np.arange(nv_i, dtype=_np.int32)[:, None] * cols
    qa = gj + gi
    qb = qa + 1
    qc = qb + cols
    qd = qa + cols
    idx_f0 = _np.stack((qa, qb, qc, qa, qc, qd), axis=2).ravel()
    idx_f1 = _np.stack((n_mid + qa, n_mid + qc, n_mid + qb, n_mid + qa, n_mid + qd, n_mid + qc), axis=2).ravel()

    # Rim edges in exact order: top (j=0), right (i=nu), bottom (j=nv), left (i=0).
    i_up = _np.arange(nu_i, dtype=_np.int32)
    j_up = _np.arange(nv_i, dtype=_np.int32)
    i_dn = _np.arange(nu_i, 0, -1, dtype=_np.int32)
    j_dn = _np.arange(nv_i, 0, -1, dtype=_np.int32)
    ra = _np.concatenate((i_up, j_up * cols + nu_i, nv_i * cols + i_dn, j_dn * cols))
    rb = _np.concatenate((i_up + 1, (j_up + 1) * cols + nu_i, nv_i * cols + (i_dn - 1), (j_dn - 1) * cols))
    r_cnt = len(ra)

    r_out = _unit_rows(_np.cross(mid_flat[rb] - mid_flat[ra], nrm_flat[ra]))
    rim_pos = _np.stack((f0_flat[ra], f1_flat[ra], f1_flat[rb], f0_flat[rb]), axis=1).reshape(-1, 3)
    rim_nrm = _np.repeat(r_out, 4, axis=0)
    rim_uv = _np.tile(_np.array([[0.0, 0.0], [0.0, 0.01], [0.01, 0.01], [0.01, 0.0]], dtype=_np.float64) * uvScale,
        (r_cnt, 1))
    r_base = 2 * n_mid + _np.arange(r_cnt, dtype=_np.int32) * 4
    idx_rim = _np.stack((r_base, r_base + 1, r_base + 2, r_base, r_base + 2, r_base + 3), axis=1).ravel()

    pos_all = _np.vstack((f0_flat, f1_flat, rim_pos))
    nrm_all = _np.vstack((nrm_flat, -nrm_flat, rim_nrm))
    uv_all = _np.vstack((uv_flat, uv_flat, rim_uv))
    idx_all = _np.concatenate((idx_f0, idx_f1, idx_rim))
    return solidMesh(K, parent, material, closedGeometry(pos_all, nrm_all, uv_all, idx_all))


def cushion(K, parent, material, at, size, opts=undefined):
    """Crowned pad with rounded edges and optional tufting (numpy vectorized, exact vertex order)."""
    radius, crown, belly, tuft, detail, bend = js_fields(
        opts, radius=0.03, crown=0.012, belly=0, tuft=None, detail=1, bend=None
    )
    w, h, d = take(size, 3)
    r = min(radius, w * 0.49, h * 0.49, d * 0.49)

    def lines(length, fields_cnt):
        rnd = (0.0, 0.08, 0.3, 0.62, 1.0)
        flat = length - 2.0 * r
        count = max(2, int(fields_cnt) * 6 if fields_cnt > 1 else iround(4 * detail))
        out = [u * r for u in rnd]
        for i in range(1, count):
            out.append(r + flat * i / count)
        for u in reversed(rnd):
            out.append(length - u * r)
        half_l = length * 0.5
        return _np.asarray([v - half_l for v in out], dtype=_np.float64)

    xs = lines(w, default(get(tuft, "nx"), 1))
    ys = lines(h, 1)
    zs = lines(d, default(get(tuft, "nz"), 1))
    nx, ny, nz = len(xs) - 1, len(ys) - 1, len(zs) - 1

    # Emit flat integer keys in the exact loop order of JS so unique vertex IDs match bit-for-bit.
    sk = nz + 1
    sj = (ny + 1) * sk
    i_base = (_np.arange(nx, dtype=_np.int32) * sj)[:, None]
    k_base = _np.arange(nz, dtype=_np.int32)[None, :]
    top_00 = i_base + ny * sk + k_base
    bot_00 = i_base + k_base
    blk_ik = _np.stack((
        top_00, top_00 + 1, top_00 + sj + 1, top_00, top_00 + sj + 1, top_00 + sj,
        bot_00, bot_00 + sj, bot_00 + sj + 1, bot_00, bot_00 + sj + 1, bot_00 + 1,
    ), axis=2).reshape(nx, nz * 12)

    j_base = (_np.arange(ny, dtype=_np.int32) * sk)[None, :]
    frt_00 = i_base + j_base + nz
    bck_00 = i_base + j_base
    blk_ij = _np.stack((
        frt_00, frt_00 + sj, frt_00 + sj + sk, frt_00, frt_00 + sj + sk, frt_00 + sk,
        bck_00, bck_00 + sk, bck_00 + sj + sk, bck_00, bck_00 + sj + sk, bck_00 + sj,
    ), axis=2).reshape(nx, ny * 12)

    blk_ab = _np.concatenate((blk_ik, blk_ij), axis=1).ravel()

    jc_base = (_np.arange(ny, dtype=_np.int32) * sk)[:, None]
    rgt_00 = nx * sj + jc_base + k_base
    lft_00 = jc_base + k_base
    blk_c = _np.stack((
        rgt_00, rgt_00 + sk, rgt_00 + sk + 1, rgt_00, rgt_00 + sk + 1, rgt_00 + 1,
        lft_00, lft_00 + 1, lft_00 + sk + 1, lft_00, lft_00 + sk + 1, lft_00 + sk,
    ), axis=2).ravel()

    keys = _np.concatenate((blk_ab, blk_c))
    g_total = (nx + 1) * sj
    first = _np.full(g_total, -1, dtype=_np.int32)
    first[keys[::-1]] = _np.arange(len(keys) - 1, -1, -1, dtype=_np.int32)
    used = _np.flatnonzero(first >= 0)
    ukeys = used[_np.argsort(first[used])]
    id_map = _np.empty(g_total, dtype=_np.int32)
    id_map[ukeys] = _np.arange(len(ukeys), dtype=_np.int32)
    index_arr = id_map[keys]
    ui = ukeys // sj
    rem_j = ukeys - ui * sj
    uj = rem_j // sk
    uk = rem_j - uj * sk

    p = _np.column_stack((xs[ui], ys[uj], zs[uk]))
    half = _np.array([w * 0.5, h * 0.5, d * 0.5], dtype=_np.float64)
    lim = half - r
    core = _np.clip(p, -lim, lim)
    out = p - core
    ln = _np.linalg.norm(out, axis=1, keepdims=True)
    q = _np.where(ln > 1e-9, core + (out / _np.where(ln > 1e-9, ln, 1.0)) * r, p)

    fx = 1.0 - (q[:, 0] / half[0]) ** 2
    fz = 1.0 - (q[:, 2] / half[2]) ** 2
    fy = 1.0 - (q[:, 1] / half[1]) ** 2
    top = _np.maximum(0.0, q[:, 1] / half[1])

    if tuft:
        t_nx = default(get(tuft, "nx"), 1)
        t_nz = default(get(tuft, "nz"), 1)
        if tuft.diamond:
            a_t = (q[:, 0] / w + 0.5) * t_nx * 0.5
            b_t = (q[:, 2] / d + 0.5) * t_nz * 0.5
            f_t = _np.sqrt(_np.minimum(_np.abs(_np.sin(PI * (a_t + b_t))), _np.abs(_np.sin(PI * (a_t - b_t)))))
        else:
            fx_t = 1.0 if t_nx <= 1 else _np.sqrt(_np.abs(_np.sin(PI * _np.clip((q[:, 0] + w * 0.5) / w, 0.0,
                1.0) * t_nx)))
            fz_t = 1.0 if t_nz <= 1 else _np.sqrt(_np.abs(_np.sin(PI * _np.clip((q[:, 2] + d * 0.5) / d, 0.0,
                1.0) * t_nz)))
            f_t = _np.minimum(fx_t, fz_t)
        q[:, 1] -= tuft.depth * (1.0 - f_t) * top * _np.minimum(1.0, 6.0 * _np.maximum(0.0, fx)) * _np.minimum(1.0,
            6.0 * _np.maximum(0.0, fz))

    q[:, 1] += crown * _np.sqrt(_np.maximum(0.0, fx) * _np.maximum(0.0, fz)) * top
    if belly:
        fy_pos = _np.maximum(0.0, fy)
        q[:, 0] += _np.sign(q[:, 0]) * belly * fy_pos * _np.abs(q[:, 0] / half[0]) ** 6
        q[:, 2] += _np.sign(q[:, 2]) * belly * fy_pos * _np.abs(q[:, 2] / half[2]) ** 6

    world = q + _np.array([at[0], at[1] + h * 0.5, at[2]], dtype=_np.float64)
    if bend:
        world = _np.asarray([bend(row) for row in world.tolist()], dtype=_np.float64)

    geo = closedGeometry(world, None, _np.zeros(len(world) * 2, dtype=_np.float32), index_arr)
    _updateVertexNormals(geo)
    K.applyBoxProjectedUVs(geo, 1)
    return solidMesh(K, parent, material, geo)


def loft(K, parent=undefined, material=undefined, at=undefined, opts=undefined):
    """Soft body lofted through closed rings `at(u, v)` (numpy vectorized)."""
    nu, nv = js_fields(opts, nu=24, nv=48)
    nu_i, nv_i = int(nu), int(nv)
    inv_nu = 1.0 / nu_i
    inv_nv = 1.0 / nv_i
    vs = [j * inv_nv for j in range(nv_i)]
    rings = _np.asarray(
        [at(i * inv_nu, vj) for i in range(nu_i + 1) for vj in vs],
        dtype=_np.float64,
    ).reshape(nu_i + 1, nv_i, 3)

    mid0 = rings[0].mean(axis=0, keepdims=True)
    mid1 = rings[nu_i].mean(axis=0, keepdims=True)
    pos_all = _np.vstack((rings.reshape(-1, 3), mid0, mid1))

    ii = _np.arange(nu_i, dtype=_np.int32)[:, None] * nv_i
    jj = _np.arange(nv_i, dtype=_np.int32)[None, :]
    jn = (jj + 1) % nv_i
    a = ii + jj
    b = ii + jn
    c = ii + nv_i + jn
    d = ii + nv_i + jj
    idx_side = _np.stack((a, b, c, a, c, d), axis=2).ravel()

    n_rings = (nu_i + 1) * nv_i
    j_v = _np.arange(nv_i, dtype=_np.int32)
    jn_v = (j_v + 1) % nv_i
    c0 = _np.full(nv_i, n_rings, dtype=_np.int32)
    c1 = _np.full(nv_i, n_rings + 1, dtype=_np.int32)
    idx_cap0 = _np.stack((c0, jn_v, j_v), axis=1).ravel()
    off_top = nu_i * nv_i
    idx_cap1 = _np.stack((c1, off_top + j_v, off_top + jn_v), axis=1).ravel()
    idx_all = _np.concatenate((idx_side, idx_cap0, idx_cap1))

    geo = closedGeometry(pos_all, None, _np.zeros(len(pos_all) * 2, dtype=_np.float32), idx_all)
    if K.signedVolume(geo) < 0:
        K.flipWinding(geo)
    _updateVertexNormals(geo)
    K.applyBoxProjectedUVs(geo, 1)
    return solidMesh(K, parent, material, geo)


def curveAt(points, u, closed=False):
    """Point at `u` in [0, 1] of a smooth curve through `points` of any dimension (fast path)."""
    m = len(points)
    if closed:
        n = m
        x = ((u % 1.0) + 1.0) % 1.0 * n
        i = math.floor(x)
        f = x - i
        a = points[(i - 1) % m]
        b = points[i % m]
        d = points[(i + 1) % m]
        e = points[(i + 2) % m]
    else:
        n = m - 1
        x = u * n
        if x < 0.0:
            x = 0.0
        elif x > n - 1e-9:
            x = n - 1e-9
        i = math.floor(x)
        f = x - i
        a = points[0 if i - 1 < 0 else (n if i - 1 > n else i - 1)]
        b = points[0 if i < 0 else (n if i > n else i)]
        d = points[0 if i + 1 < 0 else (n if i + 1 > n else i + 1)]
        e = points[0 if i + 2 < 0 else (n if i + 2 > n else i + 2)]
    f2 = f * f
    f3 = f2 * f
    return [
        0.5 * (
            2.0 * bc
            + (dc - ac) * f
            + (2.0 * ac - 5.0 * bc + 4.0 * dc - ec) * f2
            + (3.0 * bc - ac - 3.0 * dc + ec) * f3
        )
        for ac, bc, dc, ec in zip(a, b, d, e)
    ]


def beads(K, parent, material, list_, detail=8):
    """Many small ellipsoids `[x, y, z, a, b, c]` in one mesh (numpy vectorized)."""
    if not list_:
        return solidMesh(K, parent, material, closedGeometry([], [], [], []))
    ball = T.SphereGeometry(1, detail, max(5, iround(detail * 0.7)))
    p = _np.asarray(ball.attributes.position.array, dtype=_np.float64).reshape(-1, 3)
    q = _np.asarray(ball.attributes.normal.array, dtype=_np.float64).reshape(-1, 3)
    w = _np.asarray(ball.attributes.uv.array, dtype=_np.float64).reshape(-1, 2)
    idx = _np.asarray(ball.index.array, dtype=_np.int32)[:ball.index.count]
    v_cnt = len(p)

    rows = []
    for item in list_:
        x, y, z, a, b, c = take(item, 6)
        if b is undefined:
            b = a
        if c is undefined:
            c = a
        rows.append((x, y, z, a, b, c))
    arr = _np.asarray(rows, dtype=_np.float64)
    centres = arr[:, :3]
    radii = arr[:, 3:6]

    pos_all = (centres[:, None, :] + p[None, :, :] * radii[:, None, :]).reshape(-1, 3)
    nrm_all = _unit_rows(q[None, :, :] / radii[:, None, :]).reshape(-1, 3)
    uv_all = (w[None, :, :] * radii[:, None, :2]).reshape(-1, 2)
    idx_all = (_np.arange(len(rows), dtype=_np.int32)[:, None] * v_cnt + idx[None, :]).ravel()
    return solidMesh(K, parent, material, closedGeometry(pos_all, nrm_all, uv_all, idx_all))


def board(K, parent, material, outline, z, depth=undefined, holes=undefined, bevel=0.002):
    """Flat board cut to `outline` in the vertical plane facing +Z (fast numpy translate)."""
    if holes is undefined:
        holes = []

    def path(pts, Ctor):
        s = Ctor()
        s.moveTo(pts[0][0], pts[0][1])
        for i in range(1, len(pts)):
            s.lineTo(pts[i][0], pts[i][1])
        s.closePath()
        return s

    shape = path(outline, T.Shape)
    for hole in holes:
        shape.holes.append(path(hole, T.Path))
    b = min(bevel, depth * 0.3)
    geo = T.ExtrudeGeometry(
        shape,
        Obj(depth=depth - 2 * b, bevelThickness=b, bevelSize=b, bevelOffset=-b, bevelSegments=2, curveSegments=12),
    )
    dz = float(z - depth / 2 + b)
    pos = geo.attributes.position
    p_arr = _np.frombuffer(pos.array, dtype=_np.float32)
    p_arr[2:pos.count * 3:3] = (p_arr[2:pos.count * 3:3].astype(_np.float64) + dz).astype(_np.float32)
    pos.needsUpdate = True
    nrm = geo.attributes.normal
    if nrm is not undefined:
        n_arr = _np.frombuffer(nrm.array, dtype=_np.float32)[:nrm.count * 3].reshape(-1, 3)
        n64 = n_arr.astype(_np.float64)
        nl = _np.linalg.norm(n64, axis=1, keepdims=True)
        n_arr[:] = _np.where(nl > 0.0, n64 / _np.where(nl > 0.0, nl, 1.0), 0.0).astype(_np.float32)
        nrm.needsUpdate = True
    geo._transformed = True
    K.applyBoxProjectedUVs(geo, 1)
    return solidMesh(K, parent, material, geo)
