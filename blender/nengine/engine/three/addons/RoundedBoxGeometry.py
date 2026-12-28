# SPDX-License-Identifier: MIT
# Written by hand for three.js examples/jsm/geometries/RoundedBoxGeometry.js (numpy vectorized + cached unit cube).
import math
import numpy as _np
from ...js import Float32Array, Obj, div, sign, undefined
from ..core.BufferGeometry import BufferGeometry
from ..index import BoxGeometry, BufferAttribute, Vector3

_tempNormal = Vector3()
_UNIT_CACHE = {}


def getUv(faceDirVector, normal, uvAxis, projectionAxis, radius, sideLength):
    totArcLength = 2 * math.pi * radius / 4
    centerLength = max(sideLength - 2 * radius, 0)
    halfArc = math.pi / 4

    _tempNormal.copy(normal)
    _tempNormal[projectionAxis] = 0
    _tempNormal.normalize()

    arcUvRatio = div(0.5 * totArcLength, totArcLength + centerLength)
    arcAngleRatio = 1.0 - _tempNormal.angleTo(faceDirVector) / halfArc

    if sign(_tempNormal[uvAxis]) == 1:
        return arcAngleRatio * arcUvRatio
    lenUv = div(centerLength, totArcLength + centerLength)
    return lenUv + arcUvRatio + arcUvRatio * (1.0 - arcAngleRatio)


def _build_plane_pos(u_ax, v_ax, w_ax, udir, vdir, depth, segs):
    """Build non-indexed unit-cube face vertices in exact Three.js BoxGeometry order."""
    g1 = segs + 1
    seg_w = 1.0 / segs
    ix = _np.arange(g1, dtype=_np.float64)[None, :]
    iy = _np.arange(g1, dtype=_np.float64)[:, None]
    x = (ix * seg_w - 0.5) * udir
    y = (iy * seg_w - 0.5) * vdir
    verts = _np.empty((g1, g1, 3), dtype=_np.float64)
    verts[:, :, u_ax] = x
    verts[:, :, v_ax] = y
    verts[:, :, w_ax] = depth * 0.5
    v_flat = verts.reshape(-1, 3)

    qx = _np.arange(segs, dtype=_np.int32)[None, :]
    qy = _np.arange(segs, dtype=_np.int32)[:, None] * g1
    a = qx + qy
    b = a + g1
    c = b + 1
    d = a + 1
    idx = _np.stack((a, b, d, b, c, d), axis=2).ravel()
    return v_flat[idx]


def _precompute_uv_terms(nrm, face_axis, face_sign, uv_idx, proj_idx):
    tn = nrm.copy()
    tn[:, proj_idx] = 0.0
    tl = _np.linalg.norm(tn, axis=1, keepdims=True)
    tn = _np.where(tl > 0.0, tn / _np.where(tl > 0.0, tl, 1.0), 0.0)
    dot = _np.clip(tn[:, face_axis] * face_sign, -1.0, 1.0)
    arc_ang = 1.0 - _np.arccos(dot) / (math.pi * 0.25)
    pos_mask = _np.sign(tn[:, uv_idx]) == 1.0
    return arc_ang, pos_mask


def _unit_cube(totalSegments):
    cached = _UNIT_CACHE.get(totalSegments)
    if cached is not None:
        return cached
    planes = (
        _build_plane_pos(2, 1, 0, -1.0, -1.0, 1.0, totalSegments),
        _build_plane_pos(2, 1, 0, 1.0, -1.0, -1.0, totalSegments),
        _build_plane_pos(0, 2, 1, 1.0, 1.0, 1.0, totalSegments),
        _build_plane_pos(0, 2, 1, 1.0, -1.0, -1.0, totalSegments),
        _build_plane_pos(0, 1, 2, 1.0, -1.0, 1.0, totalSegments),
        _build_plane_pos(0, 1, 2, -1.0, -1.0, -1.0, totalSegments),
    )
    # BoxGeometry stores unit-cube vertices in Float32Array before RoundedBoxGeometry reads them back.
    pos = _np.vstack(planes).astype(_np.float32).astype(_np.float64)
    half_seg = 0.5 / totalSegments
    s = _np.sign(pos)
    nrm = pos - s * half_seg
    nlen = _np.linalg.norm(nrm, axis=1, keepdims=True)
    nrm = _np.where(nlen > 0.0, nrm / _np.where(nlen > 0.0, nlen, 1.0), 0.0)
    fv = len(pos) // 6
    nrm_f32_bytes = _np.ascontiguousarray(nrm, dtype=_np.float32).tobytes()

    # Precompute UV angle ratios and sign masks for all 6 faces (width=0, height=1, depth=2).
    specs = (
        (0, 1.0, 2, 1, 2, False, 1, 2, 1, True),   # +X
        (0, -1.0, 2, 1, 2, True, 1, 2, 1, True),   # -X
        (1, 1.0, 0, 2, 0, True, 2, 0, 2, False),   # +Y
        (1, -1.0, 0, 2, 0, True, 2, 0, 2, True),   # -Y
        (2, 1.0, 0, 1, 0, True, 1, 0, 1, True),    # +Z
        (2, -1.0, 0, 1, 0, False, 1, 0, 1, True),  # -Z
    )
    uv_terms = []
    for side, (fa, fs, u_ax, u_pr, u_dim, u_inv, v_ax, v_pr, v_dim, v_inv) in enumerate(specs):
        sl = slice(side * fv, (side + 1) * fv)
        u_ang, u_pos = _precompute_uv_terms(nrm[sl], fa, fs, u_ax, u_pr)
        v_ang, v_pos = _precompute_uv_terms(nrm[sl], fa, fs, v_ax, v_pr)
        uv_terms.append((sl, u_ang, u_pos, u_dim, u_inv, v_ang, v_pos, v_dim, v_inv))

    cached = (s, nrm, nrm_f32_bytes, fv, tuple(uv_terms))
    _UNIT_CACHE[totalSegments] = cached
    return cached


def _eval_uv_cached(arc_ang, pos_mask, arc_uv, len_uv, invert):
    val = _np.where(pos_mask, arc_ang * arc_uv, len_uv + arc_uv + arc_uv * (1.0 - arc_ang))
    return (1.0 - val) if invert else val


def _f32_buf(arr, item_size):
    buf = Float32Array(0)
    buf.frombytes(_np.ascontiguousarray(arr, dtype=_np.float32).tobytes())
    return BufferAttribute(buf, item_size)


class RoundedBoxGeometry(BoxGeometry):
    def __init__(self, width=undefined, height=undefined, depth=undefined, segments=undefined, radius=undefined):
        if width is undefined:
            width = 1
        if height is undefined:
            height = 1
        if depth is undefined:
            depth = 1
        if segments is undefined:
            segments = 2
        if radius is undefined:
            radius = 0.1
        totalSegments = segments * 2 + 1
        radius = min(width / 2, height / 2, depth / 2, radius)

        if totalSegments == 1:
            super().__init__(1, 1, 1, 1, 1, 1)
            self.type = "RoundedBoxGeometry"
            self.parameters = Obj(width=width, height=height, depth=depth, segments=segments, radius=radius)
            return

        BufferGeometry.__init__(self)
        self.type = "RoundedBoxGeometry"
        self.parameters = Obj(width=width, height=height, depth=depth, segments=segments, radius=radius)

        s, nrm, nrm_f32_bytes, fv, uv_terms = _unit_cube(totalSegments)
        for side in range(6):
            self.addGroup(side * fv, fv, side)

        bx = width * 0.5 - radius
        by = height * 0.5 - radius
        bz = depth * 0.5 - radius
        out_pos = _np.empty_like(nrm)
        out_pos[:, 0] = bx * s[:, 0] + nrm[:, 0] * radius
        out_pos[:, 1] = by * s[:, 1] + nrm[:, 1] * radius
        out_pos[:, 2] = bz * s[:, 2] + nrm[:, 2] * radius

        tot_arc = 0.5 * math.pi * radius
        dims = (float(width), float(height), float(depth))
        ratios = []
        for slen in dims:
            clen = max(slen - 2.0 * float(radius), 0.0)
            denom = tot_arc + clen
            ratios.append(((0.5 * tot_arc) / denom if denom else math.nan, clen / denom if denom else math.nan))

        uvs = _np.empty((len(nrm), 2), dtype=_np.float64)
        for sl, u_ang, u_pos, u_dim, u_inv, v_ang, v_pos, v_dim, v_inv in uv_terms:
            u_arc, u_len = ratios[u_dim]
            v_arc, v_len = ratios[v_dim]
            uvs[sl, 0] = _eval_uv_cached(u_ang, u_pos, u_arc, u_len, u_inv)
            uvs[sl, 1] = _eval_uv_cached(v_ang, v_pos, v_arc, v_len, v_inv)

        nrm_buf = Float32Array(0)
        nrm_buf.frombytes(nrm_f32_bytes)
        self.attributes.position = _f32_buf(out_pos, 3)
        self.attributes.normal = BufferAttribute(nrm_buf, 3)
        self.attributes.uv = _f32_buf(uvs, 2)

    @staticmethod
    def fromJSON(data, *_):
        return RoundedBoxGeometry(data.width, data.height, data.depth, data.segments, data.radius)
