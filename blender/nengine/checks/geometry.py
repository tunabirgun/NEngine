# SPDX-License-Identifier: GPL-3.0-or-later
"""Evaluated Blender geometry caching, broad-phase filtering, robust containment, and exact surface overlap.

Designed for one chronological pass over Blender `Depsgraph` evaluated meshes:
- Caches static mesh topology, welded/capped solids, and Blender `mathutils.bvhtree.BVHTree`.
- Shares a common scene origin across BVHTrees so C-speed `BVHTree.overlap` works across all pairs,
  while using centered `find_nearest_range` + 64-bit point-to-triangle distance for precision near contacts.
- Handles closed manifolds, open-rim tubes/garments (closed with non-exit centroid cap fans),
  thin open sheets (e.g. single-surface glass panes), multi-island enclosed geometry,
  piercing/X-crossings, required clearances, and curved-motion swept bounds.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache
from hashlib import blake2b
import math
from typing import Iterable, Sequence

import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

WELD_GRID = 2e6        # 0.5 micrometre weld grid for coincident corners / UV seams
GRAZE_COS = 0.015      # ~0.86 deg: reject grazing hits on nearly parallel pressed surfaces
EDGE_EPS = 1e-6        # barycentric margin for ambiguous edge/vertex hits
T_EPS = 1e-7           # metres: hit right on the query point
TRANSFORM_EPS = float(np.finfo(np.float32).eps)  # Blender's evaluated object matrices
AREA2_MIN = 1e-14      # skip zero-area sliver triangles
REQUIRED_CLEAN_RAYS = 3
DEFAULT_SAMPLE_SPACE = 0.012
FINE_SAMPLE_SPACE = 0.006
MAX_STATIC_PRE_SAMPLES = 3072
MAX_DYNAMIC_PRE_SAMPLES = 4096

# Nine deterministic unit rays distributed across all octants (no three coplanar), from solid_depth.js.
_RAW_RAYS = (
    (0.5377, 0.7071, 0.4594),
    (-0.6312, 0.2217, 0.7433),
    (0.1931, -0.8117, 0.5512),
    (-0.4183, -0.5872, -0.6929),
    (0.7891, -0.3418, -0.5103),
    (-0.2741, 0.8623, -0.4258),
    (0.8924, 0.1637, -0.4205),
    (-0.7453, -0.5189, 0.4186),
    (0.1429, 0.4712, -0.8704),
)
RAYS = tuple(
    np.asarray(r, dtype=np.float64) / math.hypot(*r)
    for r in _RAW_RAYS
)
RAY_VECS = tuple(Vector((float(r[0]), float(r[1]), float(r[2]))) for r in RAYS)


def project_points(points, axes):
    """Project rows onto one or more axes. Interrupted BLAS products can lose coordinates.

    Use the direct contraction in numpy.einsum, without its BLAS optimization.
    """
    return np.einsum('ij,j...->i...', points, axes, dtype=np.float64, optimize=False)


def world_points(points, matrix):
    return project_points(points, matrix[:3, :3].T) + matrix[:3, 3]


def boxes_meet(lo_a: np.ndarray, hi_a: np.ndarray, lo_b: np.ndarray, hi_b: np.ndarray, pad: float = 0.0) -> bool:
    """True when two 3D AABBs intersect (with optional isotropic inflation `pad`)."""
    return bool(
        lo_a[0] - pad <= hi_b[0] and lo_b[0] - pad <= hi_a[0]
        and lo_a[1] - pad <= hi_b[1] and lo_b[1] - pad <= hi_a[1]
        and lo_a[2] - pad <= hi_b[2] and lo_b[2] - pad <= hi_a[2]
    )


def box_gap(lo_a: np.ndarray, hi_a: np.ndarray, lo_b: np.ndarray, hi_b: np.ndarray) -> float:
    """Exact Euclidean gap between two 3D AABBs (0.0 if overlapping or touching)."""
    gx = lo_a[0] - hi_b[0] if lo_a[0] > hi_b[0] else (lo_b[0] - hi_a[0] if lo_b[0] > hi_a[0] else 0.0)
    gy = lo_a[1] - hi_b[1] if lo_a[1] > hi_b[1] else (lo_b[1] - hi_a[1] if lo_b[1] > hi_a[1] else 0.0)
    gz = lo_a[2] - hi_b[2] if lo_a[2] > hi_b[2] else (lo_b[2] - hi_a[2] if lo_b[2] > hi_a[2] else 0.0)
    return math.sqrt(gx * gx + gy * gy + gz * gz)


def closest_point_on_tri(
    ax: float, ay: float, az: float,
    bx: float, by: float, bz: float,
    cx: float, cy: float, cz: float,
    x: float, y: float, z: float,
) -> tuple[float, float, float, float]:
    """Exact 64-bit closest point on triangle (a, b, c) to (x, y, z) (Ericson 5.1.5).

    Returns `(d2, px, py, pz)`.
    """
    abx, aby, abz = bx - ax, by - ay, bz - az
    acx, acy, acz = cx - ax, cy - ay, cz - az
    apx, apy, apz = x - ax, y - ay, z - az
    d1 = abx * apx + aby * apy + abz * apz
    d2 = acx * apx + acy * apy + acz * apz
    if d1 <= 0.0 and d2 <= 0.0:
        px, py, pz = ax, ay, az
    else:
        bpx, bpy, bpz = x - bx, y - by, z - bz
        d3 = abx * bpx + aby * bpy + abz * bpz
        d4 = acx * bpx + acy * bpy + acz * bpz
        if d3 >= 0.0 and d4 <= d3:
            px, py, pz = bx, by, bz
        else:
            vc = d1 * d4 - d3 * d2
            if vc <= 0.0 and d1 >= 0.0 and d3 <= 0.0:
                v = d1 / (d1 - d3) if (d1 - d3) != 0.0 else 0.0
                px, py, pz = ax + v * abx, ay + v * aby, az + v * abz
            else:
                cpx, cpy, cpz = x - cx, y - cy, z - cz
                d5 = abx * cpx + aby * cpy + abz * cpz
                d6 = acx * cpx + acy * cpy + acz * cpz
                if d6 >= 0.0 and d5 <= d6:
                    px, py, pz = cx, cy, cz
                else:
                    vb = d5 * d2 - d1 * d6
                    if vb <= 0.0 and d2 >= 0.0 and d6 <= 0.0:
                        w = d2 / (d2 - d6) if (d2 - d6) != 0.0 else 0.0
                        px, py, pz = ax + w * acx, ay + w * acy, az + w * acz
                    else:
                        va = d3 * d6 - d5 * d4
                        if va <= 0.0 and (d4 - d3) >= 0.0 and (d5 - d6) >= 0.0:
                            denom = (d4 - d3) + (d5 - d6)
                            w = (d4 - d3) / denom if denom != 0.0 else 0.0
                            px, py, pz = bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz)
                        else:
                            denom = va + vb + vc
                            inv = 1.0 / denom if denom != 0.0 else 0.0
                            v, w = vb * inv, vc * inv
                            px, py, pz = ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w
    dx, dy, dz = px - x, py - y, pz - z
    return dx * dx + dy * dy + dz * dz, px, py, pz


def _segment_triangle_hit(
    p0: np.ndarray, p1: np.ndarray,
    a: np.ndarray, b: np.ndarray, c: np.ndarray,
) -> np.ndarray | None:
    """Exact 64-bit segment-triangle intersection point (pure scalar float math for speed)."""
    p0x, p0y, p0z = float(p0[0]), float(p0[1]), float(p0[2])
    dx, dy, dz = float(p1[0]) - p0x, float(p1[1]) - p0y, float(p1[2]) - p0z
    ax, ay, az = float(a[0]), float(a[1]), float(a[2])
    e1x, e1y, e1z = float(b[0]) - ax, float(b[1]) - ay, float(b[2]) - az
    e2x, e2y, e2z = float(c[0]) - ax, float(c[1]) - ay, float(c[2]) - az
    hx = dy * e2z - dz * e2y
    hy = dz * e2x - dx * e2z
    hz = dx * e2y - dy * e2x
    det = e1x * hx + e1y * hy + e1z * hz
    if -1e-14 < det < 1e-14:
        return None
    inv = 1.0 / det
    sx, sy, sz = p0x - ax, p0y - ay, p0z - az
    u = (sx * hx + sy * hy + sz * hz) * inv
    if u < -1e-7 or u > 1.0 + 1e-7:
        return None
    qx = sy * e1z - sz * e1y
    qy = sz * e1x - sx * e1z
    qz = sx * e1y - sy * e1x
    v = (dx * qx + dy * qy + dz * qz) * inv
    if v < -1e-7 or u + v > 1.0 + 1e-7:
        return None
    t = (e2x * qx + e2y * qy + e2z * qz) * inv
    if t < -1e-7 or t > 1.0 + 1e-7:
        return None
    tc = 0.0 if t < 0.0 else (1.0 if t > 1.0 else t)
    return np.array((p0x + tc * dx, p0y + tc * dy, p0z + tc * dz), dtype=np.float64)


def triangle_triangle_intersection_points(
    tri_a: np.ndarray, tri_b: np.ndarray,
) -> list[np.ndarray]:
    """Return 64-bit edge-triangle piercing points between two 3D triangles (shape (3, 3) each)."""
    hits: list[np.ndarray] = []
    a0, a1, a2 = tri_a[0], tri_a[1], tri_a[2]
    b0, b1, b2 = tri_b[0], tri_b[1], tri_b[2]
    for p0, p1 in ((a0, a1), (a1, a2), (a2, a0)):
        h = _segment_triangle_hit(p0, p1, b0, b1, b2)
        if h is not None:
            hits.append(h)
    for p0, p1 in ((b0, b1), (b1, b2), (b2, b0)):
        h = _segment_triangle_hit(p0, p1, a0, a1, a2)
        if h is not None:
            hits.append(h)
    return hits


def _weld_vertices(verts: np.ndarray, tri_indices: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Weld coincident referenced vertices at `WELD_GRID` (0.5 um), returning `(weld_of, source_vidx, welded_faces)`."""
    flat = np.asarray(tri_indices, dtype=np.int32).ravel()
    if len(flat) == 0:
        return np.empty(0, dtype=np.int32), np.empty(0, dtype=np.int32), np.empty((0, 3), dtype=np.int32)
    corners, first = np.unique(flat, return_index=True)
    n_verts = len(verts)
    valid = corners < n_verts
    corners = corners[valid][np.argsort(first[valid])]
    if len(corners) == 0:
        return np.empty(0, dtype=np.int32), np.empty(0, dtype=np.int32), np.empty((0, 3), dtype=np.int32)

    xyz = np.asarray(verts[corners], dtype=np.float64) * WELD_GRID
    low = np.floor(xyz)
    q = (low + (xyz - low >= 0.5)).astype(np.int64)
    order = np.lexsort((q[:, 2], q[:, 1], q[:, 0]))
    q_ord = q[order]
    is_new = np.ones(len(order), dtype=bool)
    if len(order) > 1:
        is_new[1:] = np.any(q_ord[1:] != q_ord[:-1], axis=1)
    group = np.empty(len(order), dtype=np.int64)
    group[order] = np.cumsum(is_new) - 1

    _, first_in_group = np.unique(group, return_index=True)
    rank = np.empty(len(first_in_group), dtype=np.int32)
    rank[np.argsort(first_in_group)] = np.arange(len(first_in_group), dtype=np.int32)

    weld_of = np.full(n_verts, -1, dtype=np.int32)
    weld_of[corners] = rank[group]
    source_vidx = corners[np.sort(first_in_group)].astype(np.int32)

    raw_faces = flat.reshape(-1, 3)
    w_faces = weld_of[raw_faces]
    keep = (w_faces[:, 0] >= 0) & (w_faces[:, 1] >= 0) & (w_faces[:, 2] >= 0)
    keep &= (w_faces[:, 0] != w_faces[:, 1]) & (w_faces[:, 1] != w_faces[:, 2]) & (w_faces[:, 2] != w_faces[:, 0])
    return weld_of, source_vidx, w_faces[keep]


def _find_open_rims(faces: np.ndarray) -> tuple[list[list[int]], int]:
    """Find directed boundary edge loops on welded faces, returning `(rim_loops, open_edge_count)`."""
    if len(faces) == 0:
        return [], 0
    directed: dict[tuple[int, int], int] = {}
    for a, b, c in faces.tolist():
        for u, v in ((a, b), (b, c), (c, a)):
            rev = (v, u)
            cnt = directed.get(rev, 0)
            if cnt > 0:
                if cnt == 1:
                    del directed[rev]
                else:
                    directed[rev] = cnt - 1
            else:
                directed[(u, v)] = directed.get((u, v), 0) + 1
    if not directed:
        return [], 0

    outgoing: dict[int, list[int]] = {}
    open_edges = 0
    for (u, v), cnt in directed.items():
        open_edges += cnt
        bucket = outgoing.setdefault(u, [])
        for _ in range(cnt):
            bucket.append(v)

    rims: list[list[int]] = []
    while outgoing:
        start = next(iter(outgoing))
        loop = [start]
        cur = start
        while cur in outgoing:
            bucket = outgoing[cur]
            nxt = bucket.pop()
            if not bucket:
                del outgoing[cur]
            if nxt == start:
                break
            loop.append(nxt)
            cur = nxt
            if len(loop) > open_edges + 2:
                break
        if len(loop) >= 3:
            rims.append(loop)
    return rims, open_edges


def _connected_components(nv: int, faces: np.ndarray) -> tuple[np.ndarray, ...]:
    """Keep the welded indices on each island so excluded seeds can be replaced."""
    if nv == 0 or len(faces) == 0:
        return ()
    parent = list(range(nv))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    used = set()
    for a, b, c in faces.tolist():
        used.add(a)
        used.add(b)
        used.add(c)
        ra, rb, rc = find(a), find(b), find(c)
        if ra != rb:
            parent[rb] = ra
        if ra != rc:
            parent[rc] = ra
    roots = {}
    for v in sorted(used):
        roots.setdefault(find(v), []).append(v)
    return tuple(np.asarray(indices, dtype=np.int32) for indices in roots.values())


@lru_cache(maxsize=4096)
def _bary_pattern(nu: int, nv: int, nh: int) -> np.ndarray:
    """Barycentric interior/edge samples for a triangle split into `(nu, nv, nh)` segments."""
    out = []
    if nu >= 2 or nv >= 2:
        for i in range(nu + 1):
            u = i / nu
            j_max = math.floor((1.0 - u + 1e-9) * nv)
            for j in range(j_max + 1):
                v = j / nv
                w = 1.0 - u - v
                if w >= -1e-9 and (i or j) and (i != nu or j) and (i or j != nv):
                    out.append((max(0.0, w), u, v))
        if nh > max(nu, nv):
            out.extend((0.0, k / nh, 1.0 - k / nh) for k in range(1, nh))
    if not out:
        return np.empty((0, 3), dtype=np.float64)
    return np.asarray(out, dtype=np.float64)


def _build_surface_samples(
    P: np.ndarray, faces: np.ndarray, space: float, max_subdiv: int, max_points: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Compute `(tri_vidx (K, 3), bary (K, 3))` sampling corners and face interiors at `<= space`."""
    if len(faces) == 0:
        return np.empty((0, 3), dtype=np.int32), np.empty((0, 3), dtype=np.float64)
    a, b, c = faces[:, 0], faces[:, 1], faces[:, 2]
    ab = np.linalg.norm(P[a] - P[b], axis=1)
    bc = np.linalg.norm(P[b] - P[c], axis=1)
    ca = np.linalg.norm(P[c] - P[a], axis=1)

    # Orient longest edge opposite first corner.
    one = (ab >= bc) & (ab >= ca)
    two = (~one) & (ca >= bc) & (ca >= ab)
    turned = np.stack(
        [
            np.select([one, two], [c, b], a),
            np.select([one, two], [a, c], b),
            np.select([one, two], [b, a], c),
        ],
        axis=1,
    )
    lu = np.select([one, two], [ca, bc], ab)
    lv = np.select([one, two], [bc, ab], ca)
    lh = np.select([one, two], [ab, ca], bc)

    # Always include every unique real corner.
    corners = np.unique(faces.ravel()).astype(np.int32)
    corner_idx = np.repeat(corners[:, None], 3, axis=1)
    corner_bary = np.zeros((len(corners), 3), dtype=np.float64)
    corner_bary[:, 0] = 1.0

    # Adapt effective spacing if huge architectural faces would exceed `max_points`.
    eff_space = max(float(space), 1e-4)
    budget = max(0, max_points - len(corners))
    if budget <= 0:
        return corner_idx, corner_bary

    # Estimate interior count and gracefully widen `eff_space` only if it would blow budget.
    for _ in range(4):
        nu = np.minimum(max_subdiv, np.maximum(1, np.ceil(lu / eff_space))).astype(np.int32)
        nv = np.minimum(max_subdiv, np.maximum(1, np.ceil(lv / eff_space))).astype(np.int32)
        est = int(np.sum(np.maximum(0, (nu + 1) * (nv + 1) // 2 - 3)))
        if est <= budget:
            break
        eff_space *= max(1.5, math.sqrt(est / max(1, budget)))

    cut = np.stack(
        [
            np.minimum(max_subdiv, np.maximum(1, np.ceil(lu / eff_space))),
            np.minimum(max_subdiv, np.maximum(1, np.ceil(lv / eff_space))),
            np.minimum(max_subdiv, np.maximum(0, np.ceil(lh / eff_space))),
        ],
        axis=1,
    ).astype(np.int32)

    kinds, kind_inv = np.unique(cut, axis=0, return_inverse=True)
    patterns = [_bary_pattern(int(k[0]), int(k[1]), int(k[2])) for k in kinds]
    sizes = np.asarray([len(p) for p in patterns], dtype=np.int32)
    counts = sizes[kind_inv]
    total_face_pts = int(counts.sum())
    if total_face_pts == 0:
        return corner_idx, corner_bary

    face_ids = np.repeat(np.arange(len(faces), dtype=np.int32), counts)
    idx_face = turned[face_ids]
    offsets = np.cumsum(counts) - counts
    nth = np.arange(total_face_pts, dtype=np.int32) - np.repeat(offsets, counts)
    pat_starts = np.cumsum(sizes) - sizes
    cat_pats = np.concatenate([p for p in patterns if len(p)], axis=0)
    # Remap pattern starts into concatenated non-empty array.
    non_empty_starts = np.zeros(len(patterns), dtype=np.int32)
    cursor = 0
    for i, p in enumerate(patterns):
        non_empty_starts[i] = cursor
        cursor += len(p)
    bary_face = cat_pats[non_empty_starts[kind_inv[face_ids]] + nth]

    return (
        np.concatenate([corner_idx, idx_face], axis=0),
        np.concatenate([corner_bary, bary_face], axis=0),
    )


def _signed_volume_and_area(P: np.ndarray, faces: np.ndarray) -> tuple[float, float]:
    """Return `(signed_volume, surface_area)` of a triangle mesh."""
    if len(faces) == 0:
        return 0.0, 0.0
    v0 = P[faces[:, 0]]
    v1 = P[faces[:, 1]]
    v2 = P[faces[:, 2]]
    cross = np.cross(v1 - v0, v2 - v0)
    area = float(0.5 * np.linalg.norm(cross, axis=1).sum())
    vol = float(np.einsum('ij,ij->i', v0, np.cross(v1, v2)).sum() / 6.0)
    return vol, area


@dataclass
class SolidTopology:
    """Pose-invariant welded topology of a solid mesh or body part."""
    source_vidx: np.ndarray        # (base_nv,) indices into object mesh vertex array
    base_nv: int
    rims: list[np.ndarray]         # each array holds welded indices of one open boundary loop
    faces: np.ndarray              # (nt, 3) welded indices (real faces first, then cap faces)
    real_face_count: int
    cap_mask: np.ndarray           # (nt,) bool
    open_edges: int
    is_thin_sheet: bool
    winding_sign: int              # +1 or -1 in rest local space
    island_seeds: np.ndarray       # (n_islands,) welded vertex indices
    coarse_idx: np.ndarray         # (Kc, 3)
    coarse_bary: np.ndarray        # (Kc, 3)
    islands: tuple[np.ndarray, ...] = ()
    fine_idx: np.ndarray | None = None
    fine_bary: np.ndarray | None = None
    rest_span: float = 0.0

    @classmethod
    def build(
        cls,
        rest_verts: np.ndarray,
        tri_indices: np.ndarray,
        *,
        close_rims: bool = True,
        sample_space: float = DEFAULT_SAMPLE_SPACE,
        max_subdiv: int = 48,
        max_samples: int = MAX_DYNAMIC_PRE_SAMPLES,
    ) -> "SolidTopology":
        verts64 = np.asarray(rest_verts, dtype=np.float64)
        _, source_vidx, real_faces = _weld_vertices(verts64, tri_indices)
        base_nv = len(source_vidx)
        if base_nv == 0 or len(real_faces) == 0:
            empty_i3 = np.empty((0, 3), dtype=np.int32)
            empty_f3 = np.empty((0, 3), dtype=np.float64)
            return cls(
                source_vidx=source_vidx,
                base_nv=base_nv,
                rims=[],
                faces=empty_i3,
                real_face_count=0,
                cap_mask=np.empty(0, dtype=bool),
                open_edges=0,
                is_thin_sheet=True,
                winding_sign=1,
                island_seeds=np.empty(0, dtype=np.int32),
                coarse_idx=empty_i3,
                coarse_bary=empty_f3,
            )

        P_base = verts64[source_vidx]
        rims_list, open_edges = _find_open_rims(real_faces) if close_rims else ([], _find_open_rims(real_faces)[1])
        rim_arrays = [np.asarray(r, dtype=np.int32) for r in rims_list]
        islands = _connected_components(base_nv, real_faces)
        island_seeds = np.asarray([group[0] for group in islands], dtype=np.int32)

        span = P_base.max(axis=0) - P_base.min(axis=0)
        min_ext = float(span.min())
        max_ext = float(span.max())

        is_thin_sheet = False
        cap_faces_list: list[tuple[int, int, int]] = []
        if close_rims and rim_arrays:
            centers = np.stack([P_base[r].mean(axis=0) for r in rim_arrays], axis=0)
            P_capped = np.concatenate([P_base, centers], axis=0)
            for r_i, rim in enumerate(rim_arrays):
                mid_idx = base_nv + r_i
                r_list = rim.tolist()
                n_r = len(r_list)
                for j in range(n_r):
                    cap_faces_list.append((r_list[(j + 1) % n_r], r_list[j], mid_idx))
            cap_faces = np.asarray(cap_faces_list, dtype=np.int32).reshape(-1, 3)
            all_faces = np.concatenate([real_faces, cap_faces], axis=0)
            vol, area = _signed_volume_and_area(P_capped, all_faces)
            # Flat/open sheets (e.g. a single glass pane or single-sided wall) have near-zero enclosed volume.
            if abs(vol) < 1e-8 or (min_ext < 1e-5 and area > 1e-6):
                is_thin_sheet = True
                all_faces = real_faces
                cap_mask = np.zeros(len(real_faces), dtype=bool)
                rim_arrays = []
                winding_sign = 1
            else:
                cap_mask = np.zeros(len(all_faces), dtype=bool)
                cap_mask[len(real_faces):] = True
                winding_sign = -1 if vol < 0.0 else 1
        else:
            all_faces = real_faces
            cap_mask = np.zeros(len(real_faces), dtype=bool)
            vol, area = _signed_volume_and_area(P_base, real_faces)
            if open_edges > 0 or abs(vol) < 1e-9 or (min_ext < 1e-5 and area > 1e-6):
                is_thin_sheet = True
                winding_sign = 1
            else:
                winding_sign = -1 if vol < 0.0 else 1

        coarse_idx, coarse_bary = _build_surface_samples(
            P_base, real_faces, sample_space, max_subdiv, max_samples,
        )
        return cls(
            source_vidx=source_vidx,
            base_nv=base_nv,
            rims=rim_arrays,
            faces=all_faces,
            real_face_count=len(real_faces),
            cap_mask=cap_mask,
            open_edges=open_edges,
            is_thin_sheet=is_thin_sheet,
            winding_sign=winding_sign,
            island_seeds=island_seeds,
            islands=islands,
            coarse_idx=coarse_idx,
            coarse_bary=coarse_bary,
            rest_span=max_ext,
        )

    def ensure_fine_samples(self, P_world: np.ndarray, fine_space: float = FINE_SAMPLE_SPACE) -> tuple[np.ndarray, np.ndarray]:
        if self.fine_idx is None or self.fine_bary is None:
            real_faces = self.faces[:self.real_face_count]
            self.fine_idx, self.fine_bary = _build_surface_samples(
                P_world[:self.base_nv], real_faces, fine_space, 64, MAX_DYNAMIC_PRE_SAMPLES * 2,
            )
        return self.fine_idx, self.fine_bary


class SolidInstance:
    """World-space pose of a `SolidTopology` at a single evaluated sample, with lazy BVH & face cache."""

    __slots__ = (
        'name', 'owner', 'part', 'topology', 'P', 'aabb_min', 'aabb_max',
        'det_sign', 'effective_sign', 'is_static', 'half_thickness',
        'scene_origin', '_bvh', '_bvh_epsilon', '_fn', '_fa', '_ray_grid',
        '_coarse_pts', '_fine_pts', '_has_non_finite', 'matrix_world', 'rot3', '_panel', '_thin_wall',
    )

    def __init__(
        self,
        name: str,
        owner: str,
        part: str,
        topology: SolidTopology,
        world_verts: np.ndarray,
        *,
        det_sign: int = 1,
        is_static: bool = False,
        half_thickness: float | None = None,
        scene_origin: np.ndarray | None = None,
        matrix_world: np.ndarray | None = None,
    ):
        self.name = name
        self.owner = owner
        self.part = part
        self.topology = topology
        self.det_sign = -1 if det_sign < 0 else 1
        self.effective_sign = topology.winding_sign * self.det_sign
        self.is_static = is_static
        self.scene_origin = (
            np.zeros(3, dtype=np.float64)
            if scene_origin is None
            else np.asarray(scene_origin, dtype=np.float64)
        )
        self.matrix_world = matrix_world
        self.rot3 = None if matrix_world is None else _orthonormal_rot3(matrix_world[:3, :3])

        base_pts = np.asarray(world_verts[topology.source_vidx], dtype=np.float64)
        if topology.rims:
            centers = np.stack([base_pts[r].mean(axis=0) for r in topology.rims], axis=0)
            self.P = np.concatenate([base_pts, centers], axis=0)
        else:
            self.P = base_pts

        self._has_non_finite = bool(len(self.P) > 0 and not np.isfinite(self.P).all())
        if len(self.P) == 0 or self._has_non_finite:
            self.aabb_min = np.full(3, np.nan, dtype=np.float64)
            self.aabb_max = np.full(3, np.nan, dtype=np.float64)
            self.half_thickness = 0.01 if half_thickness is None else float(half_thickness)
        else:
            real_P = self.P[:topology.base_nv]
            self.aabb_min = real_P.min(axis=0)
            self.aabb_max = real_P.max(axis=0)
            if half_thickness is None:
                ext = self.aabb_max - self.aabb_min
                min_dim = float(ext.min())
                self.half_thickness = max(0.002, 0.5 * min_dim) if not topology.is_thin_sheet else 0.002
            else:
                self.half_thickness = max(0.002, float(half_thickness))

        self._bvh: BVHTree | None = None
        self._bvh_epsilon: float = 1e-5
        self._fn: np.ndarray | None = None
        self._fa: np.ndarray | None = None
        self._ray_grid: dict | None = None
        self._coarse_pts: np.ndarray | None = None
        self._fine_pts: np.ndarray | None = None
        self._panel = False
        self._thin_wall = None

    def panel_basis(self):
        """Fit a thin surface once per pose, including unapplied scale and deformation."""
        if self._panel is False:
            self._panel = None if self.has_non_finite else _panel_basis(self.P[:self.topology.base_nv])
        return self._panel

    @property
    def panel_candidate(self) -> bool:
        return self.topology.is_thin_sheet or self.panel_basis() is not None

    def thin_wall_candidate(self) -> bool:
        """Shortlist bent closed walls for opposing-face tests after a shallow hit."""
        if self._thin_wall is None:
            self._thin_wall = False
            if not self.topology.open_edges and not self.empty and not self.has_non_finite:
                # For a plate, twice the volume divided by the total surface
                # area approximates the wall thickness even after bending.
                volume, area = _signed_volume_and_area(self.P - self.P[0], self.topology.faces)
                self._thin_wall = area > 0.0 and 2.0 * abs(volume) <= .010001 * area
        return self._thin_wall

    @property
    def has_non_finite(self) -> bool:
        return self._has_non_finite

    @property
    def empty(self) -> bool:
        return len(self.topology.faces) == 0 or self.topology.base_nv == 0

    def ensure_bvh(self, counter: dict[str, int] | None = None) -> BVHTree:
        if self._bvh is None:
            shifted = self.P - self.scene_origin
            max_abs = float(np.abs(shifted).max()) if len(shifted) else 1.0
            self._bvh_epsilon = max(1e-5, 2e-6 * max(1.0, max_abs))
            self._bvh = BVHTree.FromPolygons(
                shifted.tolist(),
                self.topology.faces.tolist(),
                all_triangles=True,
                # Positive epsilon selects a swept sphere for ray_cast in Blender.
                # Signed wall counts require exact rays. Retain the positional
                # margin for nearest-face searches and the broad phase only.
                epsilon=0.0,
            )
            if counter is not None:
                key = 'static_bvh_builds' if self.is_static else 'dynamic_bvh_builds'
                counter[key] = counter.get(key, 0) + 1
        return self._bvh

    def ensure_face_normals(self) -> tuple[np.ndarray, np.ndarray]:
        if self._fn is None or self._fa is None:
            faces = self.topology.faces
            a = self.P[faces[:, 0]]
            b = self.P[faces[:, 1]]
            c = self.P[faces[:, 2]]
            n = np.cross(b - a, c - a)
            area2 = np.linalg.norm(n, axis=1)
            fn = np.zeros_like(n)
            ok = area2 > 0.0
            fn[ok] = n[ok] / area2[ok, None]
            self._fn = fn
            self._fa = area2
        return self._fn, self._fa

    def coarse_points(self) -> np.ndarray:
        if self._coarse_pts is None:
            idx, bary = self.topology.coarse_idx, self.topology.coarse_bary
            if len(idx) == 0:
                self._coarse_pts = np.empty((0, 3), dtype=np.float64)
            else:
                self._coarse_pts = (
                    bary[:, 0:1] * self.P[idx[:, 0]]
                    + bary[:, 1:2] * self.P[idx[:, 1]]
                    + bary[:, 2:3] * self.P[idx[:, 2]]
                )
        return self._coarse_pts

    def fine_points(self) -> np.ndarray:
        if self._fine_pts is None:
            idx, bary = self.topology.ensure_fine_samples(self.P)
            if len(idx) == 0:
                self._fine_pts = np.empty((0, 3), dtype=np.float64)
            else:
                self._fine_pts = (
                    bary[:, 0:1] * self.P[idx[:, 0]]
                    + bary[:, 1:2] * self.P[idx[:, 1]]
                    + bary[:, 2:3] * self.P[idx[:, 2]]
                )
        return self._fine_pts

    def min_box_dim(self) -> float:
        if self._has_non_finite or len(self.P) == 0:
            return 0.0
        return float((self.aabb_max - self.aabb_min).min())


def _orthonormal_rot3(m3: np.ndarray) -> np.ndarray:
    """Extract orthonormalized 3x3 rotation matrix from upper-left 3x3 world matrix."""
    m = np.asarray(m3, dtype=np.float64)
    col_n = np.linalg.norm(m, axis=0)
    return m / np.where(col_n > 1e-12, col_n, 1.0)


def rotation_angle_rad(r_a: np.ndarray | None, r_b: np.ndarray | None) -> float:
    """Exact geodesic angle (radians) between two 3x3 rotation matrices."""
    if r_a is None or r_b is None:
        return 0.0
    tr = float(np.trace(r_a.T @ r_b))
    return math.acos(min(1.0, max(-1.0, 0.5 * (tr - 1.0))))


def curved_motion_sagitta(
    prev_P: np.ndarray,
    curr_P: np.ndarray,
    delta_theta: float,
    pivot: np.ndarray | None = None,
) -> tuple[float, float]:
    """Compute `(max_linear_disp, curved_sagitta_bound)` for motion between two samples.

    For a rigid/skinned part rotating by `delta_theta` around its pivot/centroid at max radius `R`,
    a circular arc can bow out from the linear chord by `R * (1 - cos(delta_theta / 2))`.
    When rotation is not provided (e.g. deforming cloth), adds a conservative fallback if step is large.
    """
    if len(prev_P) == 0 or len(prev_P) != len(curr_P):
        return 0.0, 0.0
    disp = np.linalg.norm(curr_P - prev_P, axis=1)
    max_lin = float(disp.max(initial=0.0))
    if max_lin <= 1e-9:
        return 0.0, 0.0
    if delta_theta > 1e-4:
        center = pivot if pivot is not None else 0.5 * (prev_P.mean(axis=0) + curr_P.mean(axis=0))
        r_prev = float(np.linalg.norm(prev_P - center, axis=1).max(initial=0.0))
        r_curr = float(np.linalg.norm(curr_P - center, axis=1).max(initial=0.0))
        radius = max(r_prev, r_curr)
        # Clamp to pi so >180 deg single-step flips bound the full diameter conservatively.
        ang = min(math.pi, abs(delta_theta))
        # A small mesh can orbit a distant parent. In that case the displacement
        # chord, rather than the dimensions of the mesh, supplies the radius.
        sag = max(radius * (1.0 - math.cos(0.5 * ang)), 0.5 * max_lin * math.tan(0.25 * ang))
        return max_lin, sag
    return max_lin, 0.0


def exact_winding_number(solid: SolidInstance, pt: np.ndarray) -> float:
    """Exact generalized solid-angle winding number (Van Oosterom & Strackee) in float64."""
    faces = solid.topology.faces
    if len(faces) == 0:
        return 0.0
    P = solid.P
    a = P[faces[:, 0]] - pt
    b = P[faces[:, 1]] - pt
    c = P[faces[:, 2]] - pt
    la = np.linalg.norm(a, axis=1)
    lb = np.linalg.norm(b, axis=1)
    lc = np.linalg.norm(c, axis=1)
    valid = (la > 1e-12) & (lb > 1e-12) & (lc > 1e-12)
    if not np.any(valid):
        return 0.0
    av, bv, cv = a[valid], b[valid], c[valid]
    lav, lbv, lcv = la[valid], lb[valid], lc[valid]
    det = np.einsum('ij,ij->i', av, np.cross(bv, cv))
    denom = (
        lav * lbv * lcv
        + np.einsum('ij,ij->i', av, bv) * lcv
        + np.einsum('ij,ij->i', bv, cv) * lav
        + np.einsum('ij,ij->i', cv, av) * lbv
    )
    total = float(2.0 * np.arctan2(det, denom).sum())
    return (total * solid.effective_sign) / (4.0 * math.pi)


def _cast_walls_numpy(solid: SolidInstance, pt: np.ndarray, ray_dir: np.ndarray) -> float:
    """Exact 64-bit signed wall count along `ray_dir` across all triangles (returns NaN on graze/edge)."""
    faces = solid.topology.faces
    fn, fa = solid.ensure_face_normals()
    keep = fa >= AREA2_MIN
    if not np.any(keep):
        return 0.0
    f_k = faces[keep]
    P = solid.P
    a = P[f_k[:, 0]]
    e1 = P[f_k[:, 1]] - a
    e2 = P[f_k[:, 2]] - a
    dx, dy, dz = float(ray_dir[0]), float(ray_dir[1]), float(ray_dir[2])
    px = dy * e2[:, 2] - dz * e2[:, 1]
    py = dz * e2[:, 0] - dx * e2[:, 2]
    pz = dx * e2[:, 1] - dy * e2[:, 0]
    det = e1[:, 0] * px + e1[:, 1] * py + e1[:, 2] * pz
    cos_theta = -det / fa[keep]

    parallel = np.abs(det) < 1e-15
    if np.any(parallel):
        plane_d = np.abs(np.einsum('ij,ij->i', pt - a[parallel], fn[keep][parallel]))
        if np.any(plane_d < 1e-5):
            return math.nan

    non_par = ~parallel
    if not np.any(non_par):
        return 0.0
    inv_det = 1.0 / det[non_par]
    tvec = pt - a[non_par]
    u = (tvec[:, 0] * px[non_par] + tvec[:, 1] * py[non_par] + tvec[:, 2] * pz[non_par]) * inv_det
    mask_u = (u >= -EDGE_EPS) & (u <= 1.0 + EDGE_EPS)
    if not np.any(mask_u):
        return 0.0

    idx = np.flatnonzero(non_par)[mask_u]
    u = u[mask_u]
    tvec = tvec[mask_u]
    inv_det = inv_det[mask_u]
    e1_m = e1[idx]
    e2_m = e2[idx]
    qvec = np.cross(tvec, e1_m)
    v = (dx * qvec[:, 0] + dy * qvec[:, 1] + dz * qvec[:, 2]) * inv_det
    mask_v = (v >= -EDGE_EPS) & (u + v <= 1.0 + EDGE_EPS)
    if not np.any(mask_v):
        return 0.0

    idx = idx[mask_v]
    u = u[mask_v]
    v = v[mask_v]
    qvec = qvec[mask_v]
    inv_det = inv_det[mask_v]
    e2_m = e2_m[mask_v]
    dist = np.einsum('ij,ij->i', e2_m, qvec) * inv_det
    mask_t = dist >= -T_EPS
    if not np.any(mask_t):
        return 0.0

    idx = idx[mask_t]
    u = u[mask_t]
    v = v[mask_t]
    dist = dist[mask_t]
    cos_m = cos_theta[idx]
    vague = (
        (np.abs(cos_m) < GRAZE_COS)
        | (dist < T_EPS)
        | (u < EDGE_EPS)
        | (v < EDGE_EPS)
        | (u + v > 1.0 - EDGE_EPS)
    )
    if np.any(vague):
        return math.nan
    net = int(np.where(cos_m > 0.0, 1, -1).sum())
    return float(net * solid.effective_sign)


def _build_ray_grid(solid: SolidInstance) -> dict | None:
    """2D projection grid along RAYS[0] (reused from solid_depth.part.py) for vectorized outside culling."""
    fn, fa = solid.ensure_face_normals()
    keep = np.flatnonzero(fa >= AREA2_MIN)
    if len(keep) == 0:
        return None
    d = RAYS[0]
    s = np.cross(d, np.array((0.0, 0.0, 1.0), dtype=np.float64))
    s /= np.linalg.norm(s)
    flat = np.stack([s, np.cross(d, s)], axis=1)  # (3, 2)
    f_k = solid.topology.faces[keep]
    a, b, c = solid.P[f_k[:, 0]], solid.P[f_k[:, 1]], solid.P[f_k[:, 2]]
    e1 = b - a
    e2 = c - a
    dx, dy, dz = float(d[0]), float(d[1]), float(d[2])
    qx = dy * e2[:, 2] - dz * e2[:, 1]
    qy = dz * e2[:, 0] - dx * e2[:, 2]
    qz = dx * e2[:, 1] - dy * e2[:, 0]
    det = e1[:, 0] * qx + e1[:, 1] * qy + e1[:, 2] * qz
    thin = np.abs(det) < 1e-15

    corners = np.stack([project_points(p, flat) for p in (a, b, c)], axis=0)
    low = corners.min(axis=0) - 1e-5
    high = corners.max(axis=0) + 1e-5
    origin = low.min(axis=0)
    extent = np.maximum(high.max(axis=0) - origin, 1e-9)
    n = min(64, max(4, int(len(keep) ** 0.5)))
    scale = n / extent
    first = np.clip(((low - origin) * scale).astype(np.int32), 0, n - 1)
    last = np.clip(((high - origin) * scale).astype(np.int32), 0, n - 1)
    wide = last - first + 1
    count = np.where(thin, 0, wide[:, 0] * wide[:, 1]).astype(np.int32)
    total = int(count.sum())
    if total == 0:
        return None
    face = np.repeat(np.arange(len(keep), dtype=np.int32), count)
    offsets = np.cumsum(count) - count
    nth = np.arange(total, dtype=np.int32) - np.repeat(offsets, count)
    cell = (first[face, 0] + nth // wide[face, 1]) * n + first[face, 1] + nth % wide[face, 1]
    order = np.argsort(cell, kind="stable")
    row = np.searchsorted(cell[order], np.arange(n * n + 1, dtype=np.int32))
    with np.errstate(divide="ignore", invalid="ignore"):
        inv_det = np.where(thin, 0.0, 1.0 / det)
        cos_t = -det / fa[keep]
    rows = np.stack([
        a[:, 0], a[:, 1], a[:, 2],
        e1[:, 0], e1[:, 1], e1[:, 2],
        e2[:, 0], e2[:, 1], e2[:, 2],
        qx, qy, qz, inv_det, cos_t,
    ], axis=0)  # (14, M)
    return {
        "d": (dx, dy, dz),
        "flat": flat,
        "origin": origin,
        "scale": scale,
        "n": n,
        "row": row,
        "face": face[order],
        "rows": rows,
        "thin_n": fn[keep[thin]],
        "thin_a": a[thin],
    }


def surely_outside_mask(solid: SolidInstance, Q: np.ndarray) -> np.ndarray:
    """Vectorized numpy filter returning True where RAYS[0] proves the point is outside `solid`."""
    if len(Q) == 0 or solid.empty or solid.has_non_finite or solid.topology.is_thin_sheet:
        return np.ones(len(Q), dtype=bool)
    g = solid._ray_grid
    if g is None:
        g = _build_ray_grid(solid)
        solid._ray_grid = g if g is not None else False  # type: ignore[assignment]
    if not g:
        return np.ones(len(Q), dtype=bool)

    proj = (project_points(Q, g["flat"]) - g["origin"]) * g["scale"]
    n = g["n"]
    off = ((proj < 0.0) | (proj >= n)).any(axis=1)
    ci = np.where(off, 0, np.clip(proj[:, 0].astype(np.int32), 0, n - 1) * n + np.clip(proj[:, 1].astype(np.int32), 0, n - 1))
    row = g["row"]
    count = np.where(off, 0, row[ci + 1] - row[ci])
    total = int(count.sum())
    if total == 0:
        sure = np.ones(len(Q), dtype=bool)
    else:
        who = np.repeat(np.arange(len(Q), dtype=np.int32), count)
        starts = row[ci] - (np.cumsum(count) - count)
        face = g["face"][np.repeat(starts, count) + np.arange(total, dtype=np.int32)]
        r = g["rows"][:, face]
        ax, ay, az, e1x, e1y, e1z, e2x, e2y, e2z, px, py, pz, inv, cos_t = r
        dx, dy, dz = g["d"]
        x, y, z = Q[who, 0], Q[who, 1], Q[who, 2]
        tx, ty, tz = x - ax, y - ay, z - az
        u = (tx * px + ty * py + tz * pz) * inv
        qx = ty * e1z - tz * e1y
        qy = tz * e1x - tx * e1z
        qz = tx * e1y - ty * e1x
        v = (dx * qx + dy * qy + dz * qz) * inv
        far = (e2x * qx + e2y * qy + e2z * qz) * inv
        hit = (u >= -EDGE_EPS) & (u <= 1.0 + EDGE_EPS) & (v >= -EDGE_EPS) & (u + v <= 1.0 + EDGE_EPS) & (far >= -T_EPS)
        vague = hit & (
            (np.abs(cos_t) < GRAZE_COS) | (far < T_EPS)
            | (u < EDGE_EPS) | (v < EDGE_EPS) | (u + v > 1.0 - EDGE_EPS)
        )
        net = np.bincount(who, weights=np.where(hit, np.where(cos_t > 0.0, 1.0, -1.0), 0.0), minlength=len(Q)) * solid.effective_sign
        vague_cnt = np.bincount(who, weights=vague.astype(np.float64), minlength=len(Q))
        sure = (net < 1.0) & (vague_cnt == 0.0)

    thin_a = g["thin_a"]
    if len(thin_a):
        thin_n = g["thin_n"]
        near_thin = (np.abs(((Q[:, None, :] - thin_a[None, :, :]) * thin_n[None, :, :]).sum(axis=2)) < 2e-5).any(axis=1)
        sure &= ~near_thin
    return sure


def _cast_walls_bvh(
    solid: SolidInstance, pt: np.ndarray, ray_idx: int, counter: dict[str, int] | None = None,
) -> float:
    """Signed wall crossings using Blender BVHTree ray_cast with fast scalar 64-bit verification."""
    ray_dir = RAYS[ray_idx]
    if len(solid.topology.faces) <= 128:
        return _cast_walls_numpy(solid, pt, ray_dir)

    tree = solid.ensure_bvh(counter)
    _, fa = solid.ensure_face_normals()
    faces = solid.topology.faces
    P = solid.P
    d_vec = RAY_VECS[ray_idx]
    dx, dy, dz = float(ray_dir[0]), float(ray_dir[1]), float(ray_dir[2])
    ptx, pty, ptz = float(pt[0]), float(pt[1]), float(pt[2])
    ox0, oy0, oz0 = float(solid.scene_origin[0]), float(solid.scene_origin[1]), float(solid.scene_origin[2])
    owx, owy, owz = ptx, pty, ptz
    net = 0
    seen_tris: set[int] = set()

    for _ in range(64):
        loc, _, tri_idx, dist = tree.ray_cast(Vector((owx - ox0, owy - oy0, owz - oz0)), d_vec)
        if loc is None or tri_idx is None:
            break
        if tri_idx in seen_tris:
            return math.nan
        seen_tris.add(tri_idx)

        area2 = float(fa[tri_idx])
        if area2 < AREA2_MIN:
            return math.nan
        i0, i1, i2 = int(faces[tri_idx, 0]), int(faces[tri_idx, 1]), int(faces[tri_idx, 2])
        ax, ay, az = float(P[i0, 0]), float(P[i0, 1]), float(P[i0, 2])
        e1x, e1y, e1z = float(P[i1, 0]) - ax, float(P[i1, 1]) - ay, float(P[i1, 2]) - az
        e2x, e2y, e2z = float(P[i2, 0]) - ax, float(P[i2, 1]) - ay, float(P[i2, 2]) - az
        hx = dy * e2z - dz * e2y
        hy = dz * e2x - dx * e2z
        hz = dx * e2y - dy * e2x
        det = e1x * hx + e1y * hy + e1z * hz
        cos_theta = -det / area2
        if (-1e-15 < det < 1e-15) or (-GRAZE_COS < cos_theta < GRAZE_COS):
            return math.nan
        inv_det = 1.0 / det
        sx, sy, sz = ptx - ax, pty - ay, ptz - az
        u = (sx * hx + sy * hy + sz * hz) * inv_det
        if u < EDGE_EPS or u > 1.0 - EDGE_EPS:
            return math.nan
        qx = sy * e1z - sz * e1y
        qy = sz * e1x - sx * e1z
        qz = sx * e1y - sy * e1x
        v = (dx * qx + dy * qy + dz * qz) * inv_det
        if v < EDGE_EPS or u + v > 1.0 - EDGE_EPS:
            return math.nan
        t_true = (e2x * qx + e2y * qy + e2z * qz) * inv_det
        if t_true < T_EPS:
            return math.nan
        net += 1 if cos_theta > 0.0 else -1
        advance = (t_true if t_true > float(dist) else float(dist)) + 2e-5
        owx = ptx + dx * advance
        owy = pty + dy * advance
        owz = ptz + dz * advance
    else:
        return math.nan

    return float(net * solid.effective_sign)


def point_inside(solid: SolidInstance, pt: np.ndarray, counter: dict[str, int] | None = None) -> bool:
    """Robust inside/outside containment: 3-clean-ray agreement with grazing rejection & winding fallback."""
    if solid.empty or solid.has_non_finite or solid.topology.is_thin_sheet:
        return False
    lo, hi = solid.aabb_min, solid.aabb_max
    if (
        pt[0] <= lo[0] or pt[1] <= lo[1] or pt[2] <= lo[2]
        or pt[0] >= hi[0] or pt[1] >= hi[1] or pt[2] >= hi[2]
    ):
        return False

    clean = 0
    for r_i in range(len(RAYS)):
        net = _cast_walls_bvh(solid, pt, r_i, counter)
        if math.isnan(net):
            continue
        clean += 1
        if net < 1.0:
            return False
        if clean >= REQUIRED_CLEAN_RAYS:
            return True

    # Fewer than 3 clean non-grazing rays: exact generalized solid-angle winding decides.
    return exact_winding_number(solid, pt) > 0.5


def point_to_real_surface_d2(
    solid: SolidInstance,
    pt: np.ndarray,
    *,
    max_dist: float | None = None,
    over: float = 0.0,
    counter: dict[str, int] | None = None,
) -> tuple[float, np.ndarray | None, int]:
    """Exact 64-bit squared distance from `pt` to nearest non-cap face of `solid`.

    If `over > 0` and any real face lies within `over`, returns `(0.0, None, -1)` early because
    penetration depth cannot exceed `over`.
    """
    if solid.empty or solid.has_non_finite or solid.topology.real_face_count == 0:
        return math.inf, None, -1

    tree = solid.ensure_bvh(counter)
    q_s = pt - solid.scene_origin
    q_vec = Vector((float(q_s[0]), float(q_s[1]), float(q_s[2])))
    margin = max(1e-5, 2.0 * solid._bvh_epsilon)

    if max_dist is None:
        near = tree.find_nearest(q_vec)
    else:
        near = tree.find_nearest(q_vec, float(max_dist) * 1.00001 + margin)
    if near[0] is None or near[3] is None:
        return math.inf, None, -1

    # If the closest triangle found is a cap face, search slightly wider or over real faces.
    real_count = solid.topology.real_face_count
    faces = solid.topology.faces
    P = solid.P
    px, py, pz = float(pt[0]), float(pt[1]), float(pt[2])
    over2 = over * over if over > 0.0 else 0.0

    search_r = float(near[3]) * 1.00001 + margin
    if max_dist is not None:
        search_r = min(search_r, float(max_dist) * 1.00001 + margin)

    # Expand search radius if every face in initial range is a cap face.
    best_d2 = math.inf
    best_pt: tuple[float, float, float] | None = None
    best_tri = -1

    for expand in (1.0, 4.0, 16.0):
        r = search_r * expand
        if max_dist is not None:
            r = min(r, float(max_dist) * 1.00001 + margin)
        hits = tree.find_nearest_range(q_vec, r)
        found_real = False
        for _, _, ti, _ in hits:
            if ti >= real_count:
                continue
            found_real = True
            i0, i1, i2 = int(faces[ti, 0]), int(faces[ti, 1]), int(faces[ti, 2])
            d2, cx, cy, cz = closest_point_on_tri(
                float(P[i0, 0]), float(P[i0, 1]), float(P[i0, 2]),
                float(P[i1, 0]), float(P[i1, 1]), float(P[i1, 2]),
                float(P[i2, 0]), float(P[i2, 1]), float(P[i2, 2]),
                px, py, pz,
            )
            if over2 > 0.0 and d2 <= over2:
                return 0.0, None, -1
            if d2 < best_d2:
                best_d2 = d2
                best_pt = (cx, cy, cz)
                best_tri = ti
        if found_real:
            break

    if best_pt is None and max_dist is None and real_count <= 2048:
        # Rare fallback when point sits deep inside a wide cap opening.
        for ti in range(real_count):
            i0, i1, i2 = int(faces[ti, 0]), int(faces[ti, 1]), int(faces[ti, 2])
            d2, cx, cy, cz = closest_point_on_tri(
                float(P[i0, 0]), float(P[i0, 1]), float(P[i0, 2]),
                float(P[i1, 0]), float(P[i1, 1]), float(P[i1, 2]),
                float(P[i2, 0]), float(P[i2, 1]), float(P[i2, 2]),
                px, py, pz,
            )
            if over2 > 0.0 and d2 <= over2:
                return 0.0, None, -1
            if d2 < best_d2:
                best_d2 = d2
                best_pt = (cx, cy, cz)
                best_tri = ti

    return best_d2, (np.asarray(best_pt, dtype=np.float64) if best_pt is not None else None), best_tri


def depth_at_point(
    solid: SolidInstance,
    pt: np.ndarray,
    *,
    over: float = 0.0,
    counter: dict[str, int] | None = None,
) -> tuple[float, np.ndarray | None]:
    """Exact penetration depth (metres) of `pt` inside `solid`, and exit point on nearest real face.

    Returns `(0.0, None)` if outside or depth `<= over`.
    """
    if solid.empty or solid.has_non_finite or solid.topology.is_thin_sheet:
        return 0.0, None
    lo, hi = solid.aabb_min, solid.aabb_max
    if (
        pt[0] <= lo[0] or pt[1] <= lo[1] or pt[2] <= lo[2]
        or pt[0] >= hi[0] or pt[1] >= hi[1] or pt[2] >= hi[2]
    ):
        return 0.0, None

    # Fast reject on first clean ray before nearest-face query.
    clean = 0
    ray_idx = 0
    while ray_idx < len(RAYS):
        net = _cast_walls_bvh(solid, pt, ray_idx, counter)
        ray_idx += 1
        if math.isnan(net):
            continue
        clean += 1
        if net < 1.0:
            return 0.0, None
        break

    if clean == 0:
        if exact_winding_number(solid, pt) <= 0.5:
            return 0.0, None
        d2, exit_pt, _ = point_to_real_surface_d2(solid, pt, over=over, counter=counter)
        if exit_pt is None or not math.isfinite(d2):
            return 0.0, None
        d = math.sqrt(d2)
        return (d, exit_pt) if d > over else (0.0, None)

    d2, exit_pt, _ = point_to_real_surface_d2(solid, pt, over=over, counter=counter)
    if exit_pt is None or not math.isfinite(d2):
        return 0.0, None
    d = math.sqrt(d2)
    if d <= over:
        return 0.0, None

    # Confirm with remaining clean rays (up to REQUIRED_CLEAN_RAYS) or exact winding fallback.
    while clean < REQUIRED_CLEAN_RAYS and ray_idx < len(RAYS):
        net = _cast_walls_bvh(solid, pt, ray_idx, counter)
        ray_idx += 1
        if math.isnan(net):
            continue
        clean += 1
        if net < 1.0:
            return 0.0, None

    if clean < REQUIRED_CLEAN_RAYS and exact_winding_number(solid, pt) <= 0.5:
        return 0.0, None
    return d, exit_pt


@dataclass
class OverlapMeasurement:
    depth_m: float = 0.0
    clearance_m: float = math.inf
    point: np.ndarray | None = None
    way_out: np.ndarray | None = None
    enclosed: bool = False
    through_pierce: bool = False
    intersecting_tris: int = 0
    fine_used: bool = False


def _filter_points_aabb_and_exclusions(
    pts: np.ndarray,
    lo: np.ndarray,
    hi: np.ndarray,
    exclusions: Sequence[tuple[np.ndarray, float]],
    pad: float = 0.0,
) -> np.ndarray:
    """Vectorized AABB + joint exclusion-sphere filtering (reusing body_gate.part.py strategy)."""
    if len(pts) == 0:
        return pts
    mask = (
        (pts[:, 0] > lo[0] - pad) & (pts[:, 0] < hi[0] + pad)
        & (pts[:, 1] > lo[1] - pad) & (pts[:, 1] < hi[1] + pad)
        & (pts[:, 2] > lo[2] - pad) & (pts[:, 2] < hi[2] + pad)
    )
    cand = pts[mask]
    if len(cand) == 0 or not exclusions:
        return cand
    keep = np.ones(len(cand), dtype=bool)
    for center, radius in exclusions:
        d = cand - center
        keep &= (d[:, 0] * d[:, 0] + d[:, 1] * d[:, 1] + d[:, 2] * d[:, 2]) >= (radius * radius)
    return cand[keep]


def _excluded_point(pt: np.ndarray, exclusions: Sequence[tuple[np.ndarray, float]]) -> bool:
    for center, radius in exclusions:
        d = pt - center
        if float(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]) < radius * radius:
            return True
    return False


def _measure_thin_or_through_crossing(
    solid_a: SolidInstance,
    solid_b: SolidInstance,
    real_overlaps: list[tuple[int, int]],
    exclusions: Sequence[tuple[np.ndarray, float]],
    limit_m: float,
    counter: dict[str, int] | None,
    *,
    bent_only: bool = False,
) -> tuple[float, np.ndarray | None, np.ndarray | None, bool]:
    """Handle thin sheets and complete through-piercings where vertices sit outside on both sides.

    Returns `(depth_m, point, way_out, through_pierce)`.
    """
    if not real_overlaps:
        return 0.0, None, None, False

    faces_a = solid_a.topology.faces
    faces_b = solid_b.topology.faces
    Pa, Pb = solid_a.P, solid_b.P
    fn_a, _ = solid_a.ensure_face_normals()
    fn_b, _ = solid_b.ensure_face_normals()

    best_d = 0.0
    best_pt: np.ndarray | None = None
    best_out: np.ndarray | None = None
    through = False

    # Collect genuine 64-bit intersecting triangle pairs & piercing points.
    hit_tris_a: set[int] = set()
    hit_tris_b: set[int] = set()
    pierce_pts: list[np.ndarray] = []

    # Cap work on massively dense intersections while still checking representative contacts.
    stride = max(1, len(real_overlaps) // 512)
    for ti_a, ti_b in real_overlaps[::stride]:
        ta = Pa[faces_a[ti_a]]
        tb = Pb[faces_b[ti_b]]
        pts = triangle_triangle_intersection_points(ta, tb)
        if not pts:
            continue
        valid_pts = [p for p in pts if not _excluded_point(p, exclusions)]
        if not valid_pts:
            continue
        hit_tris_a.add(ti_a)
        hit_tris_b.add(ti_b)
        pierce_pts.extend(valid_pts)
        if len(valid_pts) >= 2:
            # Midpoint of intersection chord catches edge-through-solid crossings.
            pierce_pts.append(0.5 * (valid_pts[0] + valid_pts[1]))

    if not hit_tris_a or not hit_tris_b:
        return 0.0, None, None, False

    # 1. Test piercing chord midpoints inside closed solids (catches X-crossings with outside vertices).
    if not solid_b.topology.is_thin_sheet:
        for p in pierce_pts:
            d, exit_pt = depth_at_point(solid_b, p, over=best_d, counter=counter)
            if d > best_d and exit_pt is not None:
                best_d, best_pt, best_out = d, p, exit_pt - p
    if not solid_a.topology.is_thin_sheet:
        for p in pierce_pts:
            d, exit_pt = depth_at_point(solid_a, p, over=best_d, counter=counter)
            if d > best_d and exit_pt is not None:
                best_d, best_pt, best_out = d, p, p - exit_pt

    # 2. Check thin-sheet piercing OR complete pass-through of an edge/triangle across a thin solid.
    def _check_through(crosser: SolidInstance, sheet: SolidInstance, c_tris: set[int], s_tris: set[int],
                       s_normals: np.ndarray, flip: bool) -> None:
        nonlocal best_d, best_pt, best_out, through
        is_thin = sheet.topology.is_thin_sheet
        s_tri_list = list(s_tris)
        n_ref = None
        if is_thin:
            n_cand = s_normals[s_tri_list[0]]
            nn = float(np.linalg.norm(n_cand))
            if nn >= 1e-12:
                n_ref = n_cand / nn
        elif len(s_tri_list) >= 2:
            # For a closed solid, only treat as through-piercing when the hit region is thin
            # (< 2.5 * max(limit_m, 0.004)) AND a single triangle of `crosser` intersects BOTH
            # opposing faces (prevents false alarms when fingers legitimately wrap around a thin cup/candle).
            n_list = s_normals[s_tri_list]
            dots = project_points(n_list, n_list[0])
            if np.any(dots < -0.5):
                # Verify at least one single triangle of `crosser` hits two opposing faces of `sheet`.
                by_c: dict[int, list[int]] = {}
                for ia, ib in real_overlaps[::stride]:
                    c_i, s_i = (ib, ia) if flip else (ia, ib)
                    if c_i in c_tris and s_i in s_tris:
                        by_c.setdefault(c_i, []).append(s_i)
                for s_hits in by_c.values():
                    if len(s_hits) >= 2:
                        hn = s_normals[s_hits]
                        if np.any(project_points(hn, hn[0]) < -0.5):
                            nn = float(np.linalg.norm(hn[0]))
                            if nn >= 1e-12:
                                n_ref = hn[0] / nn
                            break
        if n_ref is None:
            return

        if bent_only:
            # A narrow shaft also has little volume for its area. Its side walls
            # must not turn a shallow touch at its tip into a pierced card.
            if not sheet.thin_wall_candidate():
                return
            _, areas = sheet.ensure_face_normals()
            alignment = project_points(s_normals, n_ref)
            if float(np.einsum('i,i', areas, alignment * alignment)) <= 0.5 * float(areas.sum()):
                return

        s_verts = sheet.P[sheet.topology.faces[s_tri_list].ravel()]
        plane_origin = s_verts.mean(axis=0)
        sheet_half_thick = 0.0 if is_thin else 0.5 * float(np.ptp(project_points(s_verts - plane_origin, n_ref)))
        if not is_thin and 2.0 * sheet_half_thick > max(2.5 * limit_m, 0.015):
            return

        # Restrict `crosser` vertices laterally to the hit sheet's AABB (+ 2 cm margin) so unrelated
        # far geometry on large walls cannot inflate protrusion.
        c_pts = crosser.P[:crosser.topology.base_nv]
        s_lo = sheet.aabb_min - 0.02
        s_hi = sheet.aabb_max + 0.02
        # Check lateral axes (relax along n_ref by crosser span).
        c_span = float(np.linalg.norm(crosser.aabb_max - crosser.aabb_min)) + 0.05
        lat_pad = np.abs(n_ref) * c_span
        lat_mask = (
            (c_pts[:, 0] >= s_lo[0] - lat_pad[0]) & (c_pts[:, 0] <= s_hi[0] + lat_pad[0])
            & (c_pts[:, 1] >= s_lo[1] - lat_pad[1]) & (c_pts[:, 1] <= s_hi[1] + lat_pad[1])
            & (c_pts[:, 2] >= s_lo[2] - lat_pad[2]) & (c_pts[:, 2] <= s_hi[2] + lat_pad[2])
        )
        c_pts = c_pts[lat_mask]
        if exclusions and len(c_pts):
            keep = np.ones(len(c_pts), dtype=bool)
            for center, radius in exclusions:
                d_ex = c_pts - center
                keep &= (d_ex[:, 0] * d_ex[:, 0] + d_ex[:, 1] * d_ex[:, 1] + d_ex[:, 2] * d_ex[:, 2]) >= (radius * radius)
            c_pts = c_pts[keep]
        if len(c_pts) == 0:
            return

        signed = project_points(c_pts - plane_origin, n_ref)
        pos_excess = float(signed.max()) - sheet_half_thick
        neg_excess = float(-signed.min()) - sheet_half_thick
        if pos_excess > 1e-5 and neg_excess > 1e-5:
            pierce_depth = min(pos_excess, neg_excess) + (0.0 if is_thin else 2.0 * sheet_half_thick)
            if pierce_depth > best_d:
                through = True
                best_d = pierce_depth
                if pos_excess <= neg_excess:
                    idx_v = int(np.argmax(signed))
                    out_dir = -n_ref * pierce_depth
                else:
                    idx_v = int(np.argmin(signed))
                    out_dir = n_ref * pierce_depth
                best_pt = c_pts[idx_v]
                best_out = -out_dir if flip else out_dir

    sampled = best_d, best_pt, best_out, False
    _check_through(solid_a, solid_b, hit_tris_a, hit_tris_b, fn_b, False)
    _check_through(solid_b, solid_a, hit_tris_b, hit_tris_a, fn_a, True)

    if through and all(not s.topology.open_edges and not s.topology.is_thin_sheet for s in (solid_a, solid_b)):
        # Opposite sides of a narrow inlay can make the whole length of its
        # support look pierced. A translation that separates the complete
        # solids is an upper bound on that estimate. Keep real samples intact.
        normals = np.concatenate((fn_a[sorted(hit_tris_a)], fn_b[sorted(hit_tris_b)]))
        # Coalesce parallel faces, but project on their original unit normals.
        _, indices = np.unique(normals.round(8), axis=0, return_index=True)
        points_a, points_b = Pa[:solid_a.topology.base_nv], Pb[:solid_b.topology.base_nv]
        for index in indices:
            axis = normals[index]
            if not np.any(axis):
                continue
            left = np.einsum('ij,j->i', points_a, axis)
            right = np.einsum('ij,j->i', points_b, axis)
            minus = float(left.max() - right.min())
            plus = float(right.max() - left.min())
            bound = min(minus, plus)
            if bound >= best_d:
                continue
            if bound <= sampled[0]:
                return sampled
            # Pick the supporting vertex nearest the actual contact rather
            # than a remote corner of the opposite face.
            if minus <= plus:
                support = (points_a[left.argmax()], points_b[right.argmin()])
                best_out = -axis * bound
            else:
                support = (points_a[left.argmin()], points_b[right.argmax()])
                best_out = axis * bound
            best_pt = min(support, key=lambda p: float(np.sum((p - pierce_pts[0]) ** 2)))
            best_d = bound
    return best_d, best_pt, best_out, through


def measure_surface_distance(
    solid_a: SolidInstance,
    solid_b: SolidInstance,
    *,
    max_dist: float | None = None,
    exclusions: Sequence[tuple[np.ndarray, float]] = (),
    both: bool = True,
    counter: dict[str, int] | None = None,
) -> tuple[float, np.ndarray | None, np.ndarray | None]:
    """Minimum exact 64-bit Euclidean distance between surfaces of `solid_a` and `solid_b`.

    Returns `(min_dist_m, pt_on_a, pt_on_b)`. Returns `0.0` if their surfaces intersect.
    """
    if solid_a.empty or solid_b.empty or solid_a.has_non_finite or solid_b.has_non_finite:
        return math.inf, None, None

    gap = box_gap(solid_a.aabb_min, solid_a.aabb_max, solid_b.aabb_min, solid_b.aabb_max)
    if max_dist is not None and gap > max_dist + 1e-6:
        return gap, None, None

    # Quick intersection check when AABBs touch.
    if gap <= 1e-5:
        tree_a = solid_a.ensure_bvh(counter)
        tree_b = solid_b.ensure_bvh(counter)
        overlaps = tree_a.overlap(tree_b)
        ra, rb = solid_a.topology.real_face_count, solid_b.topology.real_face_count
        real_ov = [(ia, ib) for ia, ib in overlaps if ia < ra and ib < rb]
        if real_ov:
            Pa, Pb = solid_a.P, solid_b.P
            fa, fb = solid_a.topology.faces, solid_b.topology.faces
            stride = max(1, len(real_ov) // 256)
            for ia, ib in real_ov[::stride]:
                pts = triangle_triangle_intersection_points(Pa[fa[ia]], Pb[fb[ib]])
                for p in pts:
                    if not _excluded_point(p, exclusions):
                        return 0.0, p, p

    best_d2 = math.inf if max_dist is None else (max_dist * max_dist)
    best_a: np.ndarray | None = None
    best_b: np.ndarray | None = None

    def _scan(src: SolidInstance, dst: SolidInstance, flip: bool) -> None:
        nonlocal best_d2, best_a, best_b
        pts = src.coarse_points()
        if max_dist is not None:
            pad = math.sqrt(best_d2) + 1e-4 if math.isfinite(best_d2) else max_dist + 1e-4
            cand = _filter_points_aabb_and_exclusions(pts, dst.aabb_min, dst.aabb_max, exclusions, pad=pad)
        else:
            cand = _filter_points_aabb_and_exclusions(
                pts,
                np.full(3, -1e9),
                np.full(3, 1e9),
                exclusions,
            )
        if len(cand) == 0:
            return
        # Sort candidates by AABB distance to `dst` so tightest points shrink `best_d2` first.
        d_lo = np.maximum(0.0, dst.aabb_min - cand)
        d_hi = np.maximum(0.0, cand - dst.aabb_max)
        aabb_d2 = ((d_lo + d_hi) ** 2).sum(axis=1)
        order = np.argsort(aabb_d2)
        for idx in order:
            if aabb_d2[idx] >= best_d2:
                break
            p = cand[idx]
            cap_dist = math.sqrt(best_d2) if math.isfinite(best_d2) else None
            d2, near_pt, _ = point_to_real_surface_d2(dst, p, max_dist=cap_dist, counter=counter)
            if d2 < best_d2 and near_pt is not None:
                best_d2 = d2
                if flip:
                    best_a, best_b = near_pt, p
                else:
                    best_a, best_b = p, near_pt
                if best_d2 <= 1e-12:
                    return

    _scan(solid_a, solid_b, False)
    if both and best_d2 > 1e-12:
        _scan(solid_b, solid_a, True)

    if not math.isfinite(best_d2) or best_a is None:
        return math.inf, None, None
    return math.sqrt(best_d2), best_a, best_b


def _separated_by_panel_normal(a: SolidInstance, b: SolidInstance) -> bool:
    """Certify flush contact on a tilted panel using both complete vertex clouds."""
    for panel, other in ((a, b), (b, a)):
        basis = panel.panel_basis()
        if basis is None:
            continue
        points = panel.P[:panel.topology.base_nv]
        normal = basis[1]
        left = np.einsum('ij,j->i', points, normal)
        right = np.einsum('ij,j->i', other.P[:other.topology.base_nv], normal)
        # Each child of a tilted parent gets an independently rounded transform.
        # Bound the projection error by one float32 step at scene scale, capped
        # at the 0.5 micrometre weld grid. Distance queries stay independent.
        extent = max(abs(float(value)) for bounds in
                     (panel.aabb_min, panel.aabb_max, other.aabb_min, other.aabb_max) for value in bounds)
        epsilon = max(T_EPS, min(1.0 / WELD_GRID, extent * TRANSFORM_EPS))
        if left.max() <= right.min() + epsilon or right.max() <= left.min() + epsilon:
            return True
    return False


def measure_pair_overlap(
    solid_a: SolidInstance,
    solid_b: SolidInstance,
    *,
    limit_m: float,
    clearance_m: float = 0.0,
    exclusions: Sequence[tuple[np.ndarray, float]] = (),
    both: bool = True,
    fine: bool = False,
    near_margin: float = 0.0025,
    counter: dict[str, int] | None = None,
) -> OverlapMeasurement:
    """Measure overlap depth, enclosed containment, through-piercing, and optional clearance for `(A, B)`."""
    res = OverlapMeasurement()
    if counter is not None:
        counter['pair_queries'] = counter.get('pair_queries', 0) + 1
    if solid_a.empty or solid_b.empty or solid_a.has_non_finite or solid_b.has_non_finite:
        return res

    pad = max(clearance_m, 1e-5)
    if not boxes_meet(solid_a.aabb_min, solid_a.aabb_max, solid_b.aabb_min, solid_b.aabb_max, pad=pad):
        res.clearance_m = box_gap(solid_a.aabb_min, solid_a.aabb_max, solid_b.aabb_min, solid_b.aabb_max)
        return res

    if counter is not None:
        counter['narrow_phase_pair_tests'] = counter.get('narrow_phase_pair_tests', 0) + 1

    # Closed bodies need interior overlap. An open sheet can have zero width
    # even during a crossing. Keep the separate distance query for both.
    sheet = solid_a.topology.is_thin_sheet or solid_b.topology.is_thin_sheet
    if boxes_meet(solid_a.aabb_min, solid_a.aabb_max, solid_b.aabb_min, solid_b.aabb_max,
                  pad=1e-5 if sheet else -T_EPS):
        tree_a = solid_a.ensure_bvh(counter)
        tree_b = solid_b.ensure_bvh(counter)
        raw_overlaps = tree_a.overlap(tree_b)
        ra = solid_a.topology.real_face_count
        rb = solid_b.topology.real_face_count
        real_overlaps = [(ia, ib) for ia, ib in raw_overlaps if ia < ra and ib < rb]
        if real_overlaps and exclusions:
            # A convex exclusion sphere contains a triangle only when it contains
            # every corner. A centroid can hide an exposed edge of the same face.
            indices = np.asarray(real_overlaps, dtype=np.int32)
            keep = np.ones(len(indices), dtype=bool)
            for j, solid in enumerate((solid_a, solid_b)):
                pts = solid.P[solid.topology.faces[indices[:,j]]]
                for center, radius in exclusions:
                    d = pts - center
                    keep &= ~np.all(np.einsum('ijk,ijk->ij',d,d) < radius*radius, axis=1)
            real_overlaps = [pair for pair, ok in zip(real_overlaps, keep) if ok]
        res.intersecting_tris = len(real_overlaps)

        def _enclosed(source, target):
            if target.topology.is_thin_sheet:
                return False
            for island in source.topology.islands:
                pt = source.P[island[0]]
                if exclusions and _excluded_point(pt, exclusions):
                    candidates = _filter_points_aabb_and_exclusions(
                        source.P[island], target.aabb_min, target.aabb_max, exclusions)
                    if not len(candidates):
                        continue
                    pt = candidates[0]
                if point_inside(target, pt, counter):
                    return True
            return False

        # Exclusion filtering precedes containment. An ignored crossing on one
        # island must not hide an entirely enclosed, separate island.
        enclosed = not real_overlaps and (_enclosed(solid_a, solid_b) or (both and _enclosed(solid_b, solid_a)))
        res.enclosed = enclosed

        flush = real_overlaps and not sheet and _separated_by_panel_normal(solid_a, solid_b)
        if (real_overlaps or enclosed) and not flush:
            # Probe where the smaller body actually meets a large face. A uniform
            # surface grid alone can land entirely outside a small contact patch.
            if real_overlaps:
                span_a = float(np.max(solid_a.aabb_max - solid_a.aabb_min))
                span_b = float(np.max(solid_b.aabb_max - solid_b.aabb_min))
                if span_a > 2.0 * span_b or (both and span_b > 2.0 * span_a):
                    face, small = (solid_a, solid_b) if span_a > span_b else (solid_b, solid_a)
                    center = (small.aabb_min + small.aabb_max) * 0.5
                    _, near, _ = point_to_real_surface_d2(face, center, counter=counter)
                    if near is not None and not _excluded_point(near, exclusions):
                        depth, exit_pt = depth_at_point(small, near, counter=counter)
                        if depth > 0.0 and exit_pt is not None:
                            res.depth_m = depth
                            res.point = near
                            res.way_out = exit_pt-near if face is solid_a else near-exit_pt
            def _measure_samples(use_fine: bool) -> None:
                # A samples inside B (vectorized outside culling via RAYS[0] grid before per-point depth!)
                if not solid_b.topology.is_thin_sheet:
                    pts_a = solid_a.fine_points() if use_fine else solid_a.coarse_points()
                    cand_a = _filter_points_aabb_and_exclusions(pts_a, solid_b.aabb_min, solid_b.aabb_max, exclusions)
                    if len(cand_a) >= 8:
                        cand_a = cand_a[~surely_outside_mask(solid_b, cand_a)]
                    for pt in cand_a:
                        d, exit_pt = depth_at_point(solid_b, pt, over=res.depth_m, counter=counter)
                        if d > res.depth_m and exit_pt is not None:
                            res.depth_m = d
                            res.point = pt
                            res.way_out = exit_pt - pt
                # B samples inside A
                if both and not solid_a.topology.is_thin_sheet:
                    pts_b = solid_b.fine_points() if use_fine else solid_b.coarse_points()
                    cand_b = _filter_points_aabb_and_exclusions(pts_b, solid_a.aabb_min, solid_a.aabb_max, exclusions)
                    if len(cand_b) >= 8:
                        cand_b = cand_b[~surely_outside_mask(solid_a, cand_b)]
                    for pt in cand_b:
                        d, exit_pt = depth_at_point(solid_a, pt, over=res.depth_m, counter=counter)
                        if d > res.depth_m and exit_pt is not None:
                            res.depth_m = d
                            res.point = pt
                            res.way_out = pt - exit_pt

            _measure_samples(fine)
            res.fine_used = fine

            # Precision near contacts: auto-refine with 6 mm sampling when near limit (or thin part with real overlap).
            min_dim = min(solid_a.min_box_dim(), solid_b.min_box_dim())
            if (
                not fine
                and res.depth_m <= limit_m
                and (res.depth_m > max(0.0, limit_m - near_margin) or (real_overlaps and min_dim < 0.035))
            ):
                if counter is not None:
                    counter['fine_refinements'] = counter.get('fine_refinements', 0) + 1
                _measure_samples(True)
                res.fine_used = True

            # Only an unresolved real intersection needs the local piercing test.
            unresolved = real_overlaps and res.depth_m <= limit_m
            ordinary = unresolved and (
                res.depth_m == 0.0 or sheet or min_dim < max(2.5 * limit_m, 0.015)
                or solid_a.panel_candidate or solid_b.panel_candidate
            )
            if unresolved and (ordinary or solid_a.thin_wall_candidate() or solid_b.thin_wall_candidate()):
                td, tpt, tout, is_through = _measure_thin_or_through_crossing(
                    solid_a, solid_b, real_overlaps, exclusions, limit_m, counter, bent_only=not ordinary,
                )
                if td > res.depth_m:
                    res.depth_m = td
                    res.point = tpt
                    res.way_out = tout
                    res.through_pierce = is_through

            if res.depth_m > 0.0:
                res.clearance_m = 0.0
                return res

    # 2. Required clearance check when no penetration was found.
    if clearance_m > 0.0:
        dist, pt_a, pt_b = measure_surface_distance(
            solid_a, solid_b, max_dist=clearance_m + 1e-4, exclusions=exclusions, both=both, counter=counter,
        )
        res.clearance_m = dist
        if pt_a is not None:
            res.point = pt_a
            if pt_b is not None:
                res.way_out = pt_a - pt_b
    else:
        res.clearance_m = box_gap(solid_a.aabb_min, solid_a.aabb_max, solid_b.aabb_min, solid_b.aabb_max)
    return res


def _panel_basis(points):
    """Two in-plane directions, the normal and the projected area of a thin surface."""
    if len(points)<3:
        return None
    centered = points-points.mean(axis=0)
    _, columns = np.linalg.eigh(project_points(centered.T, centered))
    extents = np.ptp(project_points(centered, columns), axis=0)
    if extents[0] > .010001 or min(extents[1:]) <= max(extents[0], 1e-6):
        return None
    return columns[:,1:].T, columns[:,0], float(extents[1]*extents[2])


def plate_distance(a,b,normal):
    """Signed separation between the midplanes, in a common direction."""
    pa = project_points(a.P[:a.topology.base_nv], normal)
    pb = project_points(b.P[:b.topology.base_nv], normal)
    return .5*float(pa.min()+pa.max()-pb.min()-pb.max())


def _footprints_overlap(a,b,pa,pb,axes,margin=1e-7):
    """Test real projected triangles, including holes and crossed narrow strips."""
    def triangles(solid, points):
        q = project_points(points, axes.T)
        topo = solid.topology
        tri = q[topo.faces[:topo.real_face_count]]
        u,v = tri[:,1]-tri[:,0],tri[:,2]-tri[:,0]
        return tri[np.abs(u[:,0]*v[:,1]-u[:,1]*v[:,0])>1e-12]
    left,right=triangles(a,pa),triangles(b,pb)
    if len(left)>len(right):
        left,right=right,left
    if not len(left):
        return False
    lows,highs = right.min(axis=1),right.max(axis=1)
    for tri in left:
        valid = ((highs>tri.min(axis=0)+margin) & (lows<tri.max(axis=0)-margin)).all(axis=1)
        if not np.any(valid):
            continue
        candidates = right[valid]
        edges = np.concatenate([np.broadcast_to(tri-np.roll(tri,1,axis=0),candidates.shape),
                                candidates-np.roll(candidates,1,axis=1)],axis=1)
        normals = np.stack((-edges[:,:,1],edges[:,:,0]),axis=1)
        lengths = np.linalg.norm(normals,axis=1)
        p = np.einsum('ij,njk->nik', tri, normals)
        q = np.einsum('nij,njk->nik', candidates, normals)
        width = np.minimum(p.max(axis=1),q.max(axis=1))-np.maximum(p.min(axis=1),q.min(axis=1))
        if np.any((width > margin*lengths).all(axis=1)):
            return True
    return False


def opening_sheet_contact(a, b, tolerance):
    """A pair of sheets can begin a shot already touching, with no known approach side."""
    if not (a.topology.is_thin_sheet and b.topology.is_thin_sheet):
        return False
    limit = min(tolerance, .0001)
    if not boxes_meet(a.aabb_min, a.aabb_max, b.aabb_min, b.aabb_max, pad=limit):
        return False
    p, q = a.P[:a.topology.base_nv], b.P[:b.topology.base_nv]
    ax, bx = a.panel_basis(), b.panel_basis()
    if ax is None or bx is None or abs(float(ax[1] @ bx[1])) < .999999:
        return False
    axes, normal, _ = ax if ax[2] >= bx[2] else bx
    return (abs(plate_distance(a,b,normal)) <= limit and
            _footprints_overlap(a,b,p,q,axes))


def plate_crossing(a0,a1,b0,b1,start,end,touch,evaluate):
    """Find a finite, near-parallel crossing or retain an unresolved exact touch.

    Return (impact and direction, pending touch, unresolved). A swap of sides
    is confirmed separately, once it exceeds the applicable contact tolerance.
    """
    none = (None,None,False)
    na,nb = a0.topology.base_nv,b0.topology.base_nv
    ax, bx = a0.panel_basis(), b0.panel_basis()
    if ax is None or bx is None or abs(float(ax[1] @ bx[1]))<.96:
        return none
    axes,normal,_ = ax if ax[2]>=bx[2] else bx

    def covers(a,b,margin=1e-7):
        return _footprints_overlap(a,b,a.P[:na],b.P[:nb],axes,margin)

    left,right = plate_distance(a0,b0,normal),plate_distance(a1,b1,normal)
    eps = 1e-7
    if abs(right)<=eps:
        if not covers(a1,b1):
            return none
        return None,(touch if abs(left)<=eps else (left,end,normal)),False
    direction = normal if right>0 else -normal
    if abs(left)<=eps:
        if touch and touch[0]*float(touch[2] @ normal)*right<0 and covers(a0,b0):
            return (touch[1],direction),None,False
        return none
    if left*right>0:
        return none
    if evaluate is None:
        t=left/(left-right)
        pa=(1-t)*a0.P[:na]+t*a1.P[:na]
        pb=(1-t)*b0.P[:nb]+t*b1.P[:nb]
        if _footprints_overlap(a0,b0,pa,pb,axes):
            return (start+t*(end-start),direction),None,False
        return none

    lo,hi = start,end
    bounds=[(a0,b0),(a1,b1)]
    for i in range(28):
        fraction=left/(left-right) if i%2==0 else .5
        t=lo+(hi-lo)*fraction
        a,b=evaluate(t)
        if a is None or b is None:
            return none
        if a.topology.base_nv!=na or b.topology.base_nv!=nb:
            return None,None,True
        distance=plate_distance(a,b,normal)
        if abs(distance)<=eps:
            return ((t,direction) if covers(a,b) else None),None,False
        if left*distance>0:
            lo,left=t,distance
            bounds[0]=(a,b)
        else:
            hi,right=t,distance
            bounds[1]=(a,b)
        if hi-lo<=max(1e-6,abs(t)*2**-23):
            # At late frames the Blender clock cannot represent the precise
            # root. Require overlap at both ends by more than the total lateral
            # travel in this last representable interval, or report uncertainty.
            drift = sum(np.linalg.norm((q.P[:q.topology.base_nv]-p.P[:p.topology.base_nv])@axes.T,
                                       axis=1).max(initial=0.) for p,q in zip(*bounds))
            if all(covers(x,y,drift+1e-7) for x,y in bounds):
                return (.5*(lo+hi),direction),None,False
            if all(not covers(x,y) for x,y in bounds) and drift<1e-7:
                return none
            break
    return None,None,True


def swept_segment_crossing(
    prev_a: SolidInstance,
    curr_a: SolidInstance,
    prev_b: SolidInstance,
    curr_b: SolidInstance,
    *,
    exclusions: Sequence[tuple[np.ndarray, float]] = (),
    counter: dict[str, int] | None = None,
) -> bool:
    """Fast continuous vertex-segment ray test between two consecutive samples.

    Uses relative displacement when both solids move, excludes joint-hinge exclusion spheres,
    and ignores grazing hits within 2% of segment endpoints (such as a foot resting on a floor).
    """
    if (
        prev_a.empty or curr_a.empty or prev_b.empty or curr_b.empty
        or prev_a.topology.base_nv != curr_a.topology.base_nv
        or prev_b.topology.base_nv != curr_b.topology.base_nv
    ):
        return False

    def _test_dir(p0: np.ndarray, p1: np.ndarray, target: SolidInstance) -> bool:
        lo_s = np.minimum(p0.min(axis=0), p1.min(axis=0))
        hi_s = np.maximum(p0.max(axis=0), p1.max(axis=0))
        if not boxes_meet(lo_s, hi_s, target.aabb_min, target.aabb_max, pad=1e-4):
            return False
        diff = p1 - p0
        lens = np.linalg.norm(diff, axis=1)
        moving = np.flatnonzero(lens > 5e-4)
        if len(moving) == 0:
            return False
        stride = max(1, len(moving) // 192)
        tree = target.ensure_bvh(counter)
        real_count = target.topology.real_face_count
        ox0, oy0, oz0 = float(target.scene_origin[0]), float(target.scene_origin[1]), float(target.scene_origin[2])
        for idx in moving[::stride]:
            seg_len = float(lens[idx])
            if exclusions and (_excluded_point(p0[idx], exclusions) or _excluded_point(p1[idx], exclusions)):
                continue
            d_vec = diff[idx] / seg_len
            margin = min(2e-4, 0.02 * seg_len)
            test_len = seg_len - 2.0 * margin
            if test_len <= 1e-5:
                continue
            o = p0[idx] + d_vec * margin
            hit = tree.ray_cast(
                Vector((float(o[0]) - ox0, float(o[1]) - oy0, float(o[2]) - oz0)),
                Vector((float(d_vec[0]), float(d_vec[1]), float(d_vec[2]))),
                test_len,
            )
            if hit[0] is not None and hit[2] is not None and hit[2] < real_count:
                hit_w = np.array((float(hit[0].x) + ox0, float(hit[0].y) + oy0, float(hit[0].z) + oz0), dtype=np.float64)
                if not exclusions or not _excluded_point(hit_w, exclusions):
                    return True
        return False

    p0_a = prev_a.P[:prev_a.topology.base_nv]
    p1_a = curr_a.P[:curr_a.topology.base_nv]
    if prev_b.is_static and curr_b.is_static:
        return _test_dir(p0_a, p1_a, curr_b)

    # Both moving: shift A's trajectory into B's relative translation frame before ray-casting against curr_b.
    p0_b = prev_b.P[:prev_b.topology.base_nv]
    p1_b = curr_b.P[:curr_b.topology.base_nv]
    shift_b = (p1_b - p0_b).mean(axis=0)
    if _test_dir(p0_a + shift_b, p1_a, curr_b):
        return True
    shift_a = (p1_a - p0_a).mean(axis=0)
    return _test_dir(p0_b + shift_a, p1_b, curr_a)


def mesh_digest(verts_local: np.ndarray, tri_indices: np.ndarray) -> bytes:
    """Fast content digest for static geometry cache validation."""
    h = blake2b(digest_size=16)
    h.update(np.asarray(verts_local, dtype=np.float32).tobytes())
    h.update(np.asarray(tri_indices, dtype=np.int32).tobytes())
    return h.digest()


class StaticGeometryCache:
    """Reusable cache for stationary evaluated mesh topologies and world-space `SolidInstance`s."""

    def __init__(self) -> None:
        self._topologies: dict[tuple[bytes, bool], SolidTopology] = {}
        self._solids: dict[tuple[object, bytes, bytes, bytes], SolidInstance] = {}
        self.hits = 0
        self.misses = 0

    def get_topology(
        self,
        digest: bytes,
        verts_local: np.ndarray,
        tri_indices: np.ndarray,
        *,
        close_rims: bool = True,
        max_samples: int = MAX_STATIC_PRE_SAMPLES,
    ) -> SolidTopology:
        key = (digest, close_rims)
        topo = self._topologies.get(key)
        if topo is None:
            topo = SolidTopology.build(
                verts_local, tri_indices, close_rims=close_rims, max_samples=max_samples,
            )
            self._topologies[key] = topo
        return topo

    def get_static_solid(
        self,
        obj_key: object,
        name: str,
        digest: bytes,
        matrix_world: np.ndarray,
        verts_local: np.ndarray,
        tri_indices: np.ndarray,
        scene_origin: np.ndarray,
        *,
        close_rims: bool = True,
    ) -> SolidInstance:
        mat_bytes = np.asarray(matrix_world, dtype=np.float64).tobytes()
        orig_bytes = np.asarray(scene_origin, dtype=np.float64).tobytes()
        key = (obj_key, digest, mat_bytes, orig_bytes)
        solid = self._solids.get(key)
        if solid is not None:
            self.hits += 1
            return solid
        self.misses += 1
        topo = self.get_topology(digest, verts_local, tri_indices, close_rims=close_rims)
        mat64 = np.asarray(matrix_world, dtype=np.float64)
        world_verts = world_points(verts_local, mat64)
        det = float(np.linalg.det(mat64[:3, :3]))
        solid = SolidInstance(
            name=name,
            owner=name,
            part=name,
            topology=topo,
            world_verts=world_verts,
            det_sign=-1 if det < 0.0 else 1,
            is_static=True,
            scene_origin=scene_origin,
            matrix_world=mat64,
        )
        self._solids[key] = solid
        return solid

    def clear(self) -> None:
        self._topologies.clear()
        self._solids.clear()
        self.hits = 0
        self.misses = 0
