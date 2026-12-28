# SPDX-License-Identifier: GPL-3.0-or-later
"""Generic Blender mesh builder, deferred swapper and asset exporter for translated objects."""
import json
import math
from time import perf_counter
from types import SimpleNamespace

import bpy
import numpy as np

from .. import own
from . import LABELS, OBJECTS, preset
from .catalogs import catalogue, describe, render_preview
from .models import local_mesh
from .objects import resolve_js_call
from .timber import tag_boards
from ..scene.rig import C, object_in

try:
    from ..library.shading import compute_smooth_loop_normals
except ImportError:
    def compute_smooth_loop_normals(verts, tris, crease_deg=42.0):
        """Fallback area-weighted per-loop normals welded across UV seams and poles."""
        n_tris = len(tris)
        if not n_tris:
            return np.zeros((0, 3), dtype=np.float32)
        v = np.asarray(verts, dtype=np.float64)
        t = np.asarray(tris, dtype=np.int32)
        e1 = v[t[:, 1]] - v[t[:, 0]]
        e2 = v[t[:, 2]] - v[t[:, 0]]
        fw = np.cross(e1, e2)
        flen = np.linalg.norm(fw, axis=1, keepdims=True)
        fn = np.divide(fw, np.maximum(flen, 1e-20))
        q = np.ascontiguousarray(np.round(v * 1e5), dtype=np.int32)
        q1d = q.view(np.dtype((np.void, 12))).ravel()
        _, v_cid = np.unique(q1d, return_inverse=True)
        n_clusters = int(v_cid.max()) + 1
        l_verts = t.ravel()
        l_cid = v_cid[l_verts]
        l_tri = np.repeat(np.arange(n_tris, dtype=np.int32), 3)
        csum = np.zeros((n_clusters, 3), dtype=np.float64)
        np.add.at(csum, l_cid, fw[l_tri])
        clen = np.linalg.norm(csum, axis=1, keepdims=True)
        cmean = np.divide(csum, np.maximum(clen, 1e-20))
        cos_cut = math.cos(math.radians(float(crease_deg)))
        dots = np.einsum('ij,ij->i', fn[l_tri], cmean[l_cid])
        bad_loop = (dots < cos_cut) | (clen[l_cid, 0] < 1e-18)
        out = cmean[l_cid].copy()
        if bad_loop.any():
            bad_cids = np.unique(l_cid[bad_loop])
            order = np.argsort(l_cid, kind='mergesort')
            sorted_cids = l_cid[order]
            starts = np.searchsorted(sorted_cids, bad_cids, side='left')
            ends = np.searchsorted(sorted_cids, bad_cids, side='right')
            for s, e in zip(starts, ends):
                g_loops = order[s:e]
                m = len(g_loops)
                if m < 2:
                    out[g_loops] = fn[l_tri[g_loops]]
                    continue
                g_tris = l_tri[g_loops]
                g_fn = fn[g_tris]
                g_fw = fw[g_tris]
                adj = (g_fn @ g_fn.T) >= cos_cut
                adj_f = adj.astype(np.float64)
                if ((adj_f @ adj_f) > 0.5).all() or np.array_equal((adj_f @ adj_f) > 0.5, adj):
                    vecs = adj_f @ g_fw
                    lens = np.linalg.norm(vecs, axis=1, keepdims=True)
                    ok = lens[:, 0] > 1e-20
                    res = g_fn.copy()
                    res[ok] = vecs[ok] / lens[ok]
                    out[g_loops] = res
                    continue
                visited = np.zeros(m, dtype=bool)
                for start_i in range(m):
                    if visited[start_i]:
                        continue
                    comp = [start_i]
                    visited[start_i] = True
                    head = 0
                    while head < len(comp):
                        cur = comp[head]
                        head += 1
                        nbrs = np.flatnonzero(adj[cur] & ~visited)
                        if len(nbrs):
                            visited[nbrs] = True
                            comp.extend(nbrs.tolist())
                    idx_c = np.asarray(comp, dtype=np.int32)
                    vec = g_fw[idx_c].sum(axis=0)
                    nrm_len = float(np.linalg.norm(vec))
                    vec = vec / nrm_len if nrm_len > 1e-20 else g_fn[idx_c[0]]
                    out[g_loops[idx_c]] = vec
        return np.ascontiguousarray(out, dtype=np.float32)

_atelier = None
_last_seconds = {}
_pending = {}
SLOW_THRESHOLD = 0.18


def atelier():
    """Return the session-cached translated atelier (created once per Blender run)."""
    global _atelier
    if _atelier is None:
        from ..engine.core.atelier import createAtelier
        _atelier = createAtelier()
    return _atelier


def _to_js_obj(val, Obj):
    """Recursively wrap Python dicts in JS-style Obj so translated JS attribute access works."""
    if isinstance(val, dict):
        return Obj(**{k: _to_js_obj(v, Obj) for k, v in val.items()})
    if isinstance(val, list):
        return [_to_js_obj(v, Obj) for v in val]
    return val


def build_engine_node(spec, values):
    """Run the translated library factory in Python and apply any pose setter."""
    from ..engine.core import three as T
    from ..engine.js import Obj
    from ..engine.library import common as lib_common
    from ..engine.library import index as lib_index

    K = atelier()
    opts, materials, api = resolve_js_call(spec, values)
    if materials:
        opts = {**opts, 'materials': Obj(**{k: K.m[v] for k, v in materials.items()})}
    lib_common.resetUidCounter()
    root = T.Group()
    factory = getattr(lib_index, spec.factory, None)
    if factory is None:
        from ..engine.library.streetscape import index as street_index
        factory = getattr(street_index, spec.factory, None)
    if factory is None:
        from ..engine.library.settings_outdoor import common as outdoor_common
        factory = getattr(outdoor_common, spec.factory)
    built = factory(K, root, _to_js_obj(opts, Obj))
    if api and getattr(built, 'userData', None) and getattr(built.userData, 'api', None):
        pairs = api if isinstance(api, list) else list(api.items())
        for method, arg in pairs:
            fn = getattr(built.userData.api, method, None)
            if callable(fn):
                if isinstance(arg, (list, tuple)):
                    fn(*arg)
                else:
                    fn(arg)
    if spec.post_build is not None:
        spec.post_build(K, root, values)
    if 'overall_size' in values and abs(float(values['overall_size']) - 100.0) > 1e-4:
        s = float(values['overall_size']) / 100.0
        root.scale.set(float(root.scale.x) * s, float(root.scale.y) * s, float(root.scale.z) * s)
    root.updateWorldMatrix(True, True)
    return root, built


_C_T = np.asarray(C.T, dtype=np.float32)


def _grain_axis(world_bl):
    """Infer the natural timber grain direction of one part in Blender object space (Z-up)."""
    if len(world_bl) < 3:
        return np.array((1.0, 0.0, 0.0), dtype=np.float32)
    centered = world_bl - world_bl.mean(axis=0, keepdims=True)
    cov = (centered.T @ centered) / float(len(world_bl))
    eigvals, eigvecs = np.linalg.eigh(cov.astype(np.float64))
    axis = eigvecs[:, 2].copy()
    # Flat round/square seats and tabletops (thin in Z, nearly isotropic in X/Y) run grain lengthwise along X.
    if abs(eigvecs[2, 0]) > 0.90 and eigvals[2] < 1.25 * max(eigvals[1], 1e-12):
        return np.array((1.0, 0.0, 0.0), dtype=np.float32)
    dom = int(np.argmax(np.abs(axis)))
    if axis[dom] < 0.0:
        axis = -axis
    if abs(axis[dom]) > 0.995:
        snapped = np.zeros(3, dtype=np.float32)
        snapped[dom] = 1.0
        return snapped
    return axis.astype(np.float32)


def _is_candle_flame_part(name):
    return (
        name.endswith('.flame') or '.flame.' in name
        or name.endswith('.flameBody') or '.flameBody.' in name
    )


def _is_candle_wick_part(name):
    return name.endswith('.wick') or '.wick.' in name


def _is_wax_pillar_part(name, look):
    if _is_candle_flame_part(name or '') or _is_candle_wick_part(name or ''):
        return False
    leaf = (name or '').rsplit('.', 1)[-1].lower()
    if any(skip in leaf for skip in ('drip', 'bead', 'pool', 'saucer', 'snuffer', 'handle', 'flame', 'wick')):
        return False
    lname = str(getattr(look, 'name', '') or '').lower()
    return (
        leaf in ('candle', 'wax', 'taper')
        or leaf.startswith(('candle', 'wax', 'taper'))
        or 'wax' in lname or 'tallow' in lname
    )


def _is_wax_drip_part(name, look):
    leaf = (name or '').rsplit('.', 1)[-1].lower()
    if 'drip' not in leaf and 'bead' not in leaf:
        return False
    lname = str(getattr(look, 'name', '') or '').lower()
    return 'wax' in lname or 'tallow' in lname or 'drip' in leaf


def _unlit_wick_material():
    """Charred dark braided wick without a glowing ember tip for snuffed/unlit candles."""
    from ..library.nodes import Graph
    label = 'NE_CandleWick_Unlit'
    mat = own.find(bpy.data.materials, label)
    if mat is not None:
        return mat
    mat = bpy.data.materials.new(label)
    mat.node_tree.nodes.clear()
    g = Graph(mat.node_tree)
    bsdf = g.node('ShaderNodeBsdfPrincipled', {
        'Base Color': (0.005, 0.004, 0.004, 1.0),
        'Roughness': 0.96,
        'Specular IOR Level': 0.0,
        'Emission Strength': 0.0,
    })
    g.node('ShaderNodeOutputMaterial', {0: bsdf.outputs['BSDF']})
    return own.stamp(mat)


def _world_bl_points(part):
    pos_attr = getattr(part.geometry.attributes, 'position', None)
    if not pos_attr or not pos_attr.count:
        return None
    nv = int(pos_attr.count)
    pts = np.asarray(pos_attr.array, dtype=np.float32)[:nv * 3].reshape(nv, 3)
    w_mat = np.asarray(part.matrixWorld.elements, dtype=np.float32).reshape(4, 4).T
    return (pts @ w_mat[:3, :3].T + w_mat[:3, 3]) @ _C_T


def _detect_candle_sites(root):
    """Detect wax candle columns and their flame/wick proxies so all candles use scene/flames.py."""
    wax_pillars = []
    wax_drips = []
    flame_proxies = []
    wick_proxies = []
    has_wax = False

    def scan(part):
        nonlocal has_wax
        if not getattr(part, 'isMesh', False) or not getattr(part.geometry, 'attributes', None):
            return
        look = part.material[0] if isinstance(part.material, (list, tuple)) else part.material
        if getattr(look, 'colorWrite', True) is False:
            return
        pname = part.name or ''
        if _is_candle_flame_part(pname):
            pts = _world_bl_points(part)
            if pts is not None and len(pts):
                # Check full ancestor chain visibility (setLevel(0) hides flame parent nodes).
                vis = True
                cur = part
                while cur is not None:
                    if getattr(cur, 'visible', True) is False:
                        vis = False
                        break
                    cur = getattr(cur, 'parent', None)
                em_i = float(getattr(look, 'emissiveIntensity', 1.0) or 0.0)
                if getattr(look, 'isShaderMaterial', False) or type(look).__name__ == 'ShaderMaterial':
                    level = 1.0 if vis else 0.0
                else:
                    level = min(1.0, max(0.0, em_i / 1.5)) if vis else 0.0
                flame_proxies.append({
                    'cx': float(0.5 * (pts[:, 0].min() + pts[:, 0].max())),
                    'cy': float(0.5 * (pts[:, 1].min() + pts[:, 1].max())),
                    'z0': float(pts[:, 2].min()),
                    'lit': bool(vis and level > 0.01),
                    'level': level,
                })
        elif _is_candle_wick_part(pname):
            pts = _world_bl_points(part)
            if pts is not None and len(pts):
                wick_proxies.append({
                    'cx': float(0.5 * (pts[:, 0].min() + pts[:, 0].max())),
                    'cy': float(0.5 * (pts[:, 1].min() + pts[:, 1].max())),
                })
        elif _is_wax_pillar_part(pname, look):
            pts = _world_bl_points(part)
            if pts is not None and len(pts):
                # Multi-candle fixtures fuse all candles of a tier into one `.wax` mesh;
                # split spatially into individual pillars by connected XY bins.
                z_span = float(pts[:, 2].max() - pts[:, 2].min())
                if z_span >= 0.018:
                    has_wax = True
                    top_z = float(pts[:, 2].max())
                    top_pts = pts[pts[:, 2] >= top_z - 0.015]
                    clusters = []
                    for p in top_pts:
                        placed = False
                        for cl in clusters:
                            if ((p[0] - cl[0]) ** 2 + (p[1] - cl[1]) ** 2) < (0.032 ** 2):
                                cl[2].append(p)
                                cl[0] = float(np.mean([q[0] for q in cl[2]]))
                                cl[1] = float(np.mean([q[1] for q in cl[2]]))
                                placed = True
                                break
                        if not placed:
                            clusters.append([float(p[0]), float(p[1]), [p]])
                    for cx, cy, cpts in clusters:
                        arr = np.asarray(cpts, dtype=np.float32)
                        r_wax = max(0.006, 0.5 * max(float(arr[:, 0].max() - arr[:, 0].min()),
                                                     float(arr[:, 1].max() - arr[:, 1].min())))
                        wax_pillars.append({
                            'part_id': id(part),
                            'cx': cx, 'cy': cy,
                            'top_z': float(arr[:, 2].max()),
                            'r_wax': r_wax,
                        })
        elif _is_wax_drip_part(pname, look):
            pts = _world_bl_points(part)
            if pts is not None and len(pts):
                wax_drips.append({
                    'part_id': id(part),
                    'cx': float(0.5 * (pts[:, 0].min() + pts[:, 0].max())),
                    'cy': float(0.5 * (pts[:, 1].min() + pts[:, 1].max())),
                })

    root.traverse(scan)
    if not (has_wax and wax_pillars and (flame_proxies or wick_proxies)):
        return [], {}

    sites = []
    lit_wax_tops = {}
    for wp in wax_pillars:
        best = None
        best_d = 0.040
        for fp in flame_proxies:
            d = float(np.hypot(fp['cx'] - wp['cx'], fp['cy'] - wp['cy']))
            if d < best_d:
                best_d = d
                best = fp
        if best is None:
            has_wick = any(float(np.hypot(wk['cx'] - wp['cx'], wk['cy'] - wp['cy'])) < 0.032 for wk in wick_proxies)
            if not has_wick:
                continue
            best = {'lit': False, 'level': 0.0}
        # Standard candle flame height 2.2 - 3.0 cm.
        h_flame = max(0.022, min(0.030, wp['r_wax'] * 2.65))
        sites.append({
            'cx': wp['cx'],
            'cy': wp['cy'],
            'top_z': wp['top_z'],
            'r_wax': wp['r_wax'],
            'height': h_flame,
            'lit': best['lit'],
            'level': best['level'],
        })
        if best['lit']:
            lit_wax_tops[wp['part_id']] = max(lit_wax_tops.get(wp['part_id'], (wp['top_z'], 0.0)),
                                              (wp['top_z'], best['level']))
            for dr in wax_drips:
                if float(np.hypot(dr['cx'] - wp['cx'], dr['cy'] - wp['cy'])) < 0.028:
                    lit_wax_tops[dr['part_id']] = max(lit_wax_tops.get(dr['part_id'], (wp['top_z'], 0.0)),
                                                      (wp['top_z'], best['level']))
    return sites, lit_wax_tops


def _slot_recipe(mat, base_recipe=''):
    """Stable recipe digest for a finished slot material (including appearance overrides and wax glow)."""
    parts = [
        base_recipe,
        own.digest(mat),
        str(mat.get('ne_material', '')),
        str(mat.get('ne_family', '')),
        str(tuple(round(float(c), 5) for c in mat.get('ne_base_color', ()))),
        str(tuple(round(float(c), 5) for c in mat.get('ne_emit_tint', ()))),
        mat.surface_render_method,
        str(bool(mat.use_raytrace_refraction)),
    ]
    return '|'.join(parts)


def _discard_material(mat):
    """Remove an unused candidate material and any unreferenced packed textures created only for it."""
    if mat is None or mat.users > 0:
        return
    imgs = []
    if mat.node_tree:
        imgs = [n.image for n in mat.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image is not None]
    bpy.data.materials.remove(mat)
    for img in imgs:
        if img.users == 0:
            bpy.data.images.remove(img)


def _build_mesh_data(root, spec=None, values=None):
    """Extract a Three.js hierarchy directly in numpy into merged mesh arrays + per-part wood grain."""
    from ..engine.js import undefined
    from ..scene.translated import _part_surface_hint, _translated_material, surface_of

    candle_sites, lit_wax_tops = _detect_candle_sites(root)
    upgrade_candles = bool(candle_sites)

    verts, loops, loop_nrms, slot_idx, uv_chunks, vcol_chunks, mats = [], [], [], [], [], [], []
    slot_poly_counts, slot_part_names, slot_base_recipes = [], [], []
    part_records = []
    wax_glow_slots = {}
    look_to_slot = {}
    offset = 0
    part_index = 0
    has_wood = False
    has_vcol = False

    def visit(part):
        nonlocal offset, part_index, has_wood, has_vcol
        if not getattr(part, 'isMesh', False) or not getattr(part.geometry, 'attributes', None):
            return
        pos_attr = getattr(part.geometry.attributes, 'position', None)
        if not pos_attr or not pos_attr.count:
            return
        look = part.material[0] if isinstance(part.material, (list, tuple)) else part.material
        if getattr(look, 'colorWrite', True) is False:
            return
        pname = part.name or ''
        if upgrade_candles and (_is_candle_flame_part(pname) or _is_candle_wick_part(pname)):
            return

        g = part.geometry
        nv = int(pos_attr.count)
        pts = np.asarray(pos_attr.array, dtype=np.float32)[:nv * 3].reshape(nv, 3)
        u_core = getattr(getattr(look, 'uniforms', None), 'uCore', None)
        if (
            (getattr(look, 'isShaderMaterial', False) or type(look).__name__ == 'ShaderMaterial')
            and u_core is not None and u_core is not undefined
        ):
            pts = pts.copy()
            pts[:, 0] *= 0.032
            pts[:, 2] *= 0.032
            pts[:, 1] *= 0.135

        if g.index is not None:
            raw_count = int(g.index.count)
            dr = getattr(g, 'drawRange', None)
            dr_start = int(getattr(dr, 'start', 0) or 0) if dr is not None else 0
            dr_count = getattr(dr, 'count', None) if dr is not None else None
            trimmed = dr_count is not None and dr_count < raw_count
            end = min(raw_count, dr_start + int(dr_count)) if trimmed else raw_count
            start = max(0, (dr_start // 3) * 3)
            span = ((max(0, end - start)) // 3) * 3
            tri = np.asarray(g.index.array, dtype=np.int32)[start:start + span].reshape(-1, 3)
        else:
            raw_count = nv
            dr = getattr(g, 'drawRange', None)
            dr_start = int(getattr(dr, 'start', 0) or 0) if dr is not None else 0
            dr_count = getattr(dr, 'count', None) if dr is not None else None
            trimmed = dr_count is not None and dr_count < raw_count
            end = min(raw_count, dr_start + int(dr_count)) if trimmed else raw_count
            start = max(0, (dr_start // 3) * 3)
            span = ((max(0, end - start)) // 3) * 3
            tri = np.arange(start, start + span, dtype=np.int32).reshape(-1, 3)
        npoly = len(tri)
        if not npoly:
            return

        # Skip exact zero-area degenerate triangles so fallback normals never pollute smooth shading.
        e1 = pts[tri[:, 1]] - pts[tri[:, 0]]
        e2 = pts[tri[:, 2]] - pts[tri[:, 0]]
        cr = np.cross(e1, e2)
        area2 = np.einsum('ij,ij->i', cr, cr)
        if (area2 <= 1e-20).any():
            keep = area2 > 1e-20
            if not keep.any():
                return
            tri = tri[keep]
            npoly = len(tri)
            trimmed = True

        if trimmed:
            used, inv = np.unique(tri.ravel(), return_inverse=True)
            pts = pts[used]
            nv = len(used)
            tri_orig = tri
            tri = inv.astype(np.int32).reshape(-1, 3)
        else:
            tri_orig = tri

        w_mat = np.asarray(part.matrixWorld.elements, dtype=np.float32).reshape(4, 4).T
        is_inst = (
            getattr(part, 'isInstancedMesh', False)
            and getattr(part, 'instanceMatrix', None) is not None
            and int(getattr(part, 'count', 0) or 0) > 0
        )
        n_inst = int(part.count) if is_inst else 1

        col_attr = getattr(g.attributes, 'color', None) if getattr(look, 'vertexColors', False) else None
        if col_attr and col_attr is not undefined and getattr(col_attr, 'array', None) is not None:
            item_sz = int(getattr(col_attr, 'itemSize', 3) or 3)
            raw_c = np.asarray(col_attr.array, dtype=np.float32)[:int(pos_attr.count) * item_sz].reshape(int(pos_attr.count), item_sz)
            if trimmed:
                raw_c = raw_c[used]
            if item_sz == 3:
                vcol_base = np.empty((nv, 4), dtype=np.float32)
                vcol_base[:, :3] = raw_c
                vcol_base[:, 3] = 1.0
            else:
                vcol_base = raw_c[:, :4].copy()
            has_vcol = True
        else:
            vcol_base = np.ones((nv, 4), dtype=np.float32)

        uv_attr = getattr(g.attributes, 'uv', None)
        has_uv = bool(uv_attr and uv_attr is not undefined and getattr(uv_attr, 'array', None) is not None)
        uv_raw = (
            np.asarray(uv_attr.array, dtype=np.float32)[:int(pos_attr.count) * 2].reshape(int(pos_attr.count), 2)
            if has_uv else None
        )

        if is_inst:
            inst_mats = np.asarray(part.instanceMatrix.array, dtype=np.float32)[:n_inst * 16].reshape(n_inst, 4, 4).transpose(0, 2, 1)
            w_mats = w_mat[None, :, :] @ inst_mats
            pts_js = np.einsum('ij,nkj->nik', pts, w_mats[:, :3, :3]) + w_mats[:, None, :3, 3]
            world_bl = pts_js.reshape(n_inst * nv, 3) @ _C_T
            dets = np.linalg.det(w_mats[:, :3, :3].astype(np.float64))
            tri_all = np.broadcast_to(tri[None, :, :], (n_inst, npoly, 3)).copy()
            if (dets < 0.0).any():
                tri_all[dets < 0.0] = tri_all[dets < 0.0][:, :, [0, 2, 1]]
            inst_offs = (np.arange(n_inst, dtype=np.int32) * nv)[:, None, None]
            tri_local = (tri_all + inst_offs).reshape(-1, 3)
            loops_chunk = tri_local.ravel() + offset
            if getattr(look, 'flatShading', False):
                fv0 = world_bl[tri_local[:, 0]].astype(np.float64)
                fn = np.cross(world_bl[tri_local[:, 1]].astype(np.float64) - fv0,
                              world_bl[tri_local[:, 2]].astype(np.float64) - fv0)
                fl = np.linalg.norm(fn, axis=1, keepdims=True)
                fn = np.divide(fn, np.maximum(fl, 1e-20)).astype(np.float32)
                nrm_chunk = np.repeat(fn, 3, axis=0)
            else:
                nrm_chunk = compute_smooth_loop_normals(world_bl, tri_local)
            nv_tot = nv * n_inst
            npoly_tot = npoly * n_inst
            if has_uv:
                if (dets < 0.0).any():
                    tri_o = np.broadcast_to(tri_orig[None, :, :], (n_inst, npoly, 3)).copy()
                    tri_o[dets < 0.0] = tri_o[dets < 0.0][:, :, [0, 2, 1]]
                    uv_chunk = uv_raw[tri_o.ravel()]
                else:
                    uv_chunk = np.tile(uv_raw[tri_orig.ravel()], (n_inst, 1))
            else:
                uv_chunk = np.zeros((npoly_tot * 3, 2), dtype=np.float32)
            inst_col_attr = getattr(part, 'instanceColor', None)
            has_inst_col = bool(inst_col_attr and inst_col_attr is not undefined and getattr(inst_col_attr, 'array', None) is not None)
            if has_inst_col:
                ic = np.asarray(inst_col_attr.array, dtype=np.float32)[:n_inst * 3].reshape(n_inst, 3)
                vcol_inst = np.broadcast_to(vcol_base[None, :, :], (n_inst, nv, 4)).copy()
                vcol_inst[:, :, :3] *= ic[:, None, :]
                vcol_chunk = vcol_inst.reshape(nv_tot, 4)
                has_vcol = True
            else:
                vcol_chunk = np.tile(vcol_base, (n_inst, 1))
        else:
            rot = w_mat[:3, :3]
            world_js = pts @ rot.T + w_mat[:3, 3]
            world_bl = world_js @ _C_T
            r = rot.astype(np.float64)
            det = (
                r[0, 0] * (r[1, 1] * r[2, 2] - r[1, 2] * r[2, 1])
                - r[0, 1] * (r[1, 0] * r[2, 2] - r[1, 2] * r[2, 0])
                + r[0, 2] * (r[1, 0] * r[2, 1] - r[1, 1] * r[2, 0])
            )
            if det < 0.0:
                tri = tri[:, [0, 2, 1]]
                tri_orig = tri_orig[:, [0, 2, 1]]
            loops_chunk = tri.ravel() + offset
            if getattr(look, 'flatShading', False):
                fv0 = world_bl[tri[:, 0]].astype(np.float64)
                fn = np.cross(world_bl[tri[:, 1]].astype(np.float64) - fv0,
                              world_bl[tri[:, 2]].astype(np.float64) - fv0)
                fl = np.linalg.norm(fn, axis=1, keepdims=True)
                fn = np.divide(fn, np.maximum(fl, 1e-20)).astype(np.float32)
                nrm_chunk = np.repeat(fn, 3, axis=0)
            else:
                nrm_chunk = compute_smooth_loop_normals(world_bl, tri)
            nv_tot = nv
            npoly_tot = npoly
            uv_chunk = uv_raw[tri_orig.ravel()] if has_uv else np.zeros((npoly * 3, 2), dtype=np.float32)
            vcol_chunk = vcol_base
            has_inst_col = False

        hint = _part_surface_hint(pname)
        wax_info = lit_wax_tops.get(id(part))
        wax_key = round(wax_info[0], 3) if wax_info is not None else None
        look_key = (id(look), hint, has_inst_col, wax_key)
        mi = look_to_slot.get(look_key)
        if mi is None:
            surf = surface_of(look, pname, force_vcol=has_inst_col)
            mat = _translated_material(None, None, surf)
            if getattr(look, 'transparent', False) and getattr(look, 'depthWrite', True):
                mat['transparent'] = True
                mat['depthWrite'] = True
            mi = len(mats)
            look_to_slot[look_key] = mi
            mats.append(mat)
            slot_poly_counts.append(0)
            slot_part_names.append([])
            slot_base_recipes.append(surf.recipe)
            if wax_info is not None:
                wax_glow_slots[mi] = wax_info
        else:
            mat = mats[mi]

        slot_poly_counts[mi] += npoly_tot
        slot_part_names[mi].append(pname)
        verts.append(world_bl)
        loops.append(loops_chunk)
        loop_nrms.append(nrm_chunk)
        slot_idx.append(np.full(npoly_tot, mi, dtype=np.int32))
        uv_chunks.append(uv_chunk)
        vcol_chunks.append(vcol_chunk)

        if mat.get('ne_family') == 'wood':
            has_wood = True
        part_records.append((nv_tot, part_index, mi, len(verts) - 1))

        offset += nv_tot
        part_index += 1

    root.traverseVisible(visit)
    if not verts:
        raise ValueError('Translated builder produced no visible geometry')
    all_v = np.concatenate(verts)
    all_l = np.concatenate(loops)
    all_n = np.concatenate(loop_nrms)
    all_s = np.concatenate(slot_idx)
    all_uv = np.concatenate(uv_chunks)

    if spec is not None and values is not None:
        from .finishes import apply_appearance_overrides
        pre_mats = list(mats)
        mats, swapped_to_wood = apply_appearance_overrides(mats, slot_poly_counts, slot_part_names, spec, values)
        if swapped_to_wood:
            has_wood = True
        for old_m, new_m in zip(pre_mats, mats):
            if old_m is not new_m:
                _discard_material(old_m)

    if wax_glow_slots:
        from ..scene.flames import lit_wax
        for mi, (top_z, level) in wax_glow_slots.items():
            mat = mats[mi]
            if mat is not None:
                proxy = SimpleNamespace(type='MESH', data=SimpleNamespace(materials=[mat]))
                lit_wax(proxy, top_z=top_z, depth=0.024, strength=1.95 * max(0.15, float(level)), photometric=True)
                emit_tint = mat.get('ne_emit_tint')
                if emit_tint is not None and mat.node_tree:
                    bsdf = mat.node_tree.nodes.get('Principled BSDF')
                    if bsdf is not None and bsdf.inputs['Emission Color'].is_linked:
                        mix_node = bsdf.inputs['Emission Color'].links[0].from_node
                        if mix_node.type == 'MIX' and len(mix_node.inputs) > 5:
                            et = tuple(float(c) for c in emit_tint[:3])
                            peak = max(et[0], et[1], et[2], 1e-4)
                            gain = (et[0] / peak, et[1] / peak, et[2] / peak)
                            for si in (4, 5):
                                cur = tuple(mix_node.inputs[si].default_value[:3])
                                mix_node.inputs[si].default_value = (
                                    min(1.0, cur[0] * gain[0]),
                                    min(1.0, cur[1] * gain[1]),
                                    min(1.0, cur[2] * gain[2]),
                                )

    # Scale ashlar masonry courses from the object's size on small pedestals/plinths so a 0.4 m
    # pedestal reads as monumental dressed stone blocks rather than stacked wall bricks.
    obj_ext = all_v.max(axis=0) - all_v.min(axis=0)
    if max(float(obj_ext[0]), float(obj_ext[1])) < 1.25:
        stone_scale = max(2.2, min(4.0, float(obj_ext.max()) * 2.1))
        for mat in mats:
            if mat is not None and mat.get('ne_material') == 'ashlar' and mat.node_tree:
                coord = mat.node_tree.nodes.get('NE_Coord')
                if coord is not None and 'Scale' in coord.inputs:
                    coord.inputs['Scale'].default_value = stone_scale

    # Stamp finished candidate materials and attach slot metadata for ownership-safe placement.
    for mi, mat in enumerate(mats):
        if mat is None:
            continue
        own.stamp(mat)
        mat['ne_slot_part'] = slot_part_names[mi][0] if slot_part_names[mi] else f'slot_{mi}'
        mat['ne_slot_recipe'] = _slot_recipe(mat, slot_base_recipes[mi])

    if has_wood:
        n_total = len(all_v)
        all_axes = np.empty((n_total, 3), dtype=np.float32)
        all_offs = np.empty((n_total, 3), dtype=np.float32)
        all_tones = np.empty(n_total, dtype=np.float32)
        default_axis = np.array((1.0, 0.0, 0.0), dtype=np.float32)
        pos = 0
        for nv, i, mi, v_idx in part_records:
            end = pos + nv
            axis = _grain_axis(verts[v_idx]) if (mats[mi] is not None and mats[mi].get('ne_family') == 'wood') else default_axis
            all_axes[pos:end] = axis
            all_offs[pos:end] = (((i * 0.37) % 2.1) + 0.15, ((i * 0.53) % 1.9) + 0.11, ((i * 0.71) % 2.3) + 0.13)
            all_tones[pos:end] = 0.95 + 0.10 * (((i * 37 + 13) % 11) / 10.0)
            pos = end
        wood_tags = (all_axes, all_offs, all_tones)
    else:
        wood_tags = None
    all_vcol = np.concatenate(vcol_chunks) if has_vcol else None
    return all_v, all_l, all_s, mats, all_uv, wood_tags, all_vcol, all_n, candle_sites


def _clear_auto_flames(obj):
    """Remove previously attached standard candle flame child rigs on rebuild."""
    stale = [c for c in list(obj.children) if c.get('ne_auto_flame')]
    for rig in stale:
        desc = list(rig.children_recursive)
        for child in desc:
            data = child.data
            bpy.data.objects.remove(child)
            own.let_go(data, remove=True)
        rdata = rig.data
        bpy.data.objects.remove(rig)
        own.let_go(rdata, remove=True)


def _attach_candle_flames(obj, candle_sites):
    """Attach standard NEngine candle flames/wicks from scene/flames.py to all detected candle tops."""
    _clear_auto_flames(obj)
    if not candle_sites or not obj.users_collection:
        return
    from ..scene.flames import candle_flame, wick_mesh
    from ..scene.lighting import in_lumens
    col = obj.users_collection[0]
    scene = bpy.context.scene
    cam = scene.camera if scene else None
    photometric = True if (scene is None or 'ne_light_preset' not in scene) else in_lumens(scene)
    for idx, site in enumerate(candle_sites):
        loc = (site['cx'], site['cy'], site['top_z'] + 0.003)
        if site['lit']:
            rig = candle_flame(
                col,
                loc,
                height=site['height'],
                draught=6.0,
                draught_angle=0.35,
                flicker=22.0,
                camera=cam,
                light=False,
                photometric=photometric,
                candle_obj=None,
                seed=0.7 + idx * 1.13,
                name=f'{obj.name}_Flame_{idx}',
                scene=scene,
            )
            rig.parent = obj
            rig['ne_auto_flame'] = True
            gain = float(site['level'])
            for ch in rig.children:
                if ch.get('ne_flame_part') in ('body', 'glow'):
                    ch['gain'] = gain
        else:
            wm = wick_mesh(f'{obj.name}_Wick_{idx}', height=site['height'])
            wm.materials.append(_unlit_wick_material())
            wick = bpy.data.objects.new(f'{obj.name}_Wick_{idx}', wm)
            wick.location = loc
            wick.parent = obj
            wick.visible_shadow = False
            wick['ne_auto_flame'] = True
            wick['ne_flame_part'] = 'wick'
            col.objects.link(wick)


def _place_materials(obj, mesh, candidates, live, links, active):
    """Place materials while preserving user-chosen (`ne_chosen`) and hand-edited materials.

    Returns False if a changed setting met a material that belongs to the user.
    """
    from ..scene.materials import transfer_controls

    old = list(mesh.materials)
    before = json.loads(mesh.get('ne_slots', '{}'))
    # Resolve surviving slots by their part before using positions for
    # replacements. A deleted slot must not shift every later control.
    indices = {}
    for i, mat in enumerate(old):
        key = mat.get('ne_slot_part') if mat else None
        if key:
            while key in indices:
                key += '+'
            if key in before:
                indices[key] = i
    occupied = set(indices.values())
    for i, key in enumerate(before):
        if i < len(old) and i not in occupied and key not in indices:
            indices[key] = i
    place = {key: old[i] for key, i in indices.items()}
    slot_map = {}
    now, mats, shown = {}, [], True
    to_discard = []

    for idx, cand in enumerate(candidates):
        if cand is None:
            continue
        key = str(cand.get('ne_slot_part', '') or f'slot_{idx}')
        while key in now:
            key += '+'
        recipe = str(cand.get('ne_slot_recipe', '') or _slot_recipe(cand))
        now[key] = recipe

        existing = place.get(key)
        if key in place:
            slot_map[indices[key]] = len(mats)
        if key in place and before.get(key) == recipe:
            mats.append(existing)
            to_discard.append(cand)
            continue

        if key in place and before.get(key) != recipe:
            # Replacing a slot does not mutate a shared finish on the original.
            if (indices[key] in links or existing is None or 'ne_chosen' in existing
                    or not own.free(existing, users=existing.users)):
                shown = False
                mats.append(existing)
                to_discard.append(cand)
                continue
            transfer_controls(existing, cand)
            mats.append(cand)
            continue

        mats.append(cand)

    # Keep custom slots, including empty slots and overrides linked directly
    # to the object. A variant can remove a part or change the slot order.
    for i, mat in enumerate(old):
        if i in slot_map:
            continue
        if (i >= len(before) or i in links or mat is None or
                'ne_chosen' in mat or not own.free(mat, users=mat.users)):
            slot_map[i] = len(mats)
            mats.append(mat)
    if len(mats)==len(old) and all(i==target for i,target in slot_map.items()):
        for i, mat in enumerate(mats):
            if mat!=old[i]:
                mesh.materials[i]=mat
    else:
        mesh.materials.clear()
        for mat in mats:
            mesh.materials.append(mat)
    for i, mat in links.items():
        slot = obj.material_slots[slot_map[i]]
        if slot.link!='OBJECT':
            slot.link='OBJECT'
        if slot.material!=mat:
            slot.material=mat
    if mats:
        obj.active_material_index = slot_map.get(active,min(active,len(mats)-1))
    mesh['ne_slots'] = json.dumps(now)

    for mat in to_discard:
        _discard_material(mat)
    for mat in dict.fromkeys(old):
        own.let_go(mat, remove=not live)
    return shown


def _swap_mesh(
    obj, all_v, all_l, all_s, mats, all_uv,
    wood_tags=None, all_vcol=None, all_n=None, candle_sites=(), *, live=False, links=None, active=0,
):
    """Replace obj.data geometry and materials atomically. False if a colour met a material of the user."""
    mesh = local_mesh(obj)
    n_verts = len(all_v)
    n_loops = len(all_l)
    n_polys = len(all_s)

    mesh.clear_geometry()
    shown = _place_materials(obj, mesh, mats, live, links or {}, active)
    mesh.vertices.add(n_verts)
    mesh.vertices.foreach_set('co', np.ascontiguousarray(all_v, dtype=np.float32).ravel())
    mesh.loops.add(n_loops)
    mesh.loops.foreach_set('vertex_index', np.ascontiguousarray(all_l, dtype=np.int32))
    mesh.polygons.add(n_polys)
    mesh.polygons.foreach_set('loop_start', np.arange(0, n_loops, 3, dtype=np.int32))
    mesh.polygons.foreach_set('loop_total', np.full(n_polys, 3, dtype=np.int32))
    mesh.polygons.foreach_set('material_index', np.ascontiguousarray(all_s, dtype=np.int32))
    if all_uv is not None and len(all_uv) == n_loops:
        mesh.uv_layers.new(name='UVMap').data.foreach_set('uv', np.ascontiguousarray(all_uv, dtype=np.float32).ravel())
    if all_vcol is not None and len(all_vcol) == n_verts:
        ca = mesh.color_attributes.new(name='Col', type='FLOAT_COLOR', domain='POINT')
        ca.data.foreach_set('color', np.ascontiguousarray(all_vcol, dtype=np.float32).ravel())
    if wood_tags is not None:
        tag_boards(mesh, *wood_tags)
    mesh.update(calc_edges=True)
    mesh.shade_smooth()
    # Custom normals belong to the generated mesh. Keep the artist's modifier stack.
    if all_n is not None and len(all_n) == n_loops:
        mesh.normals_split_custom_set(all_n)
    _attach_candle_flames(obj, candle_sites)
    return shown


def read_values(obj, kind):
    """Read current settings from obj's PropertyGroup for kind."""
    from . import TABLES
    group = getattr(obj, 'ne_' + kind)
    values = {}
    for f in TABLES[kind]:
        val = getattr(group, f.name)
        if f.unit == 'rgb':
            val = tuple(val)
        elif isinstance(val, float):
            lo, hi = getattr(f, 'hard', None) or f.limits
            val = max(lo, min(hi, val))
        values[f.name] = val
    return values


def _refuse_edited(obj):
    if len(obj.data.vertices) and own.changed(obj):
        raise ValueError("The shape was edited by hand. Rebuild Shape makes a new one")


def rebuild_now(obj, kind=None, *, replace=False, live=False):
    """Rebuild obj immediately from its stored properties, keeping placement intact.

    An edited shape stays, unless `replace` puts a new mesh in its place. Returns False if a setting has no effect
    because the user gave the object another material.
    """
    kind = kind or obj['ne_kind']
    spec = OBJECTS[kind]
    values = read_values(obj, kind)
    made_from = json.loads(json.dumps(values))
    if not replace:
        _refuse_edited(obj)
        if len(obj.data.vertices) and own.inputs(obj.data) == made_from:
            return True
    t0 = perf_counter()
    root, _ = build_engine_node(spec, values)
    all_v, all_l, all_s, mats, all_uv, wood_tags, all_vcol, all_n, candle_sites = _build_mesh_data(
        root, spec=spec, values=values,
    )
    links = {i:s.material for i,s in enumerate(obj.material_slots) if s.link=='OBJECT'}
    active = obj.active_material_index
    if replace and own.changed(obj):
        old, obj.data = obj.data, bpy.data.meshes.new(spec.label)
        obj.data['ne_slots'] = old.get('ne_slots', '{}')
        for mat in old.materials:
            # Rebuilding keeps the edited shape in the file. Give the new
            # shape separate generated finishes, leaving linked choices alone.
            linked = not mat or 'ne_chosen' in mat or not own.free(mat)
            obj.data.materials.append(mat if linked else mat.copy())
        own.let_go(old)
    shown = _swap_mesh(
        obj, all_v, all_l, all_s, mats, all_uv, wood_tags, all_vcol, all_n, candle_sites,
        live=live, links=links, active=active,
    )
    own.stamp(obj, made_from)
    dt = perf_counter() - t0
    _last_seconds[kind] = dt
    obj['ne_build_ms'] = round(dt * 1000.0, 2)
    return shown


def rebuild_object(obj, kind=None, *, interactive=False, _force_defer=False, done=None):
    """Rebuild obj, deferring slow interactive edits so the last result stays visible. Then call `done(shown)`."""
    kind = kind or obj['ne_kind']
    if not interactive or (bpy.app.background and not _force_defer) or _last_seconds.get(kind, 0.0) < SLOW_THRESHOLD:
        shown = rebuild_now(obj, kind, live=interactive)
        if done:
            done(shown)
        return shown
    _refuse_edited(obj)

    key = obj.as_pointer()
    _pending[key] = (obj, kind)

    def run_deferred():
        entry = _pending.pop(key, None)
        if not entry:
            return None
        target, target_kind = entry
        try:
            _ = target.name
        except ReferenceError:
            return None
        shown = rebuild_now(target, target_kind)
        if done:
            done(shown)
        return None

    bpy.app.timers.register(run_deferred, first_interval=0.04)
    return True


def last_build_seconds(kind):
    return _last_seconds.get(kind, 0.0)


def target_collection(context, home):
    """Use the user's chosen collection, or a clean home sub-collection on default scenes."""
    col = context.collection
    if col != context.scene.collection and col.name != 'Collection':
        return col
    root = context.scene.collection
    leaf = home.split('/')[-1]
    existing = root.children.get(leaf)
    if existing is None:
        existing = bpy.data.collections.new(leaf)
        root.children.link(existing)
    return existing


def new_object(kind, collection, location=(0.0, 0.0, 0.0)):
    """Create a new adjustable object of the given registered kind at location."""
    spec = OBJECTS[kind]
    mesh = bpy.data.meshes.new(spec.label)
    obj = object_in(collection, spec.label, mesh)
    obj.location = location
    obj['ne_kind'] = kind
    rebuild_now(obj, kind)
    return obj


def make_asset(kind, library_dir, preset_name=None, *, preview_size=256):
    """Build a marked Collection asset with catalogue entry and coloured EEVEE preview."""
    spec = OBJECTS[kind]
    col = bpy.data.collections.new(spec.label)
    obj = new_object(kind, col, (0.0, 0.0, 0.0))
    if preset_name:
        vals = preset(kind, preset_name)
        group = getattr(obj, 'ne_' + kind)
        for k, v in vals.items():
            setattr(group, k, v)
        rebuild_now(obj, kind)
    col.asset_mark()
    col.asset_data.catalog_id = catalogue(library_dir, spec.home)
    describe(col.asset_data, spec.home, spec.label, spec.route)
    col.instance_offset = (0.0, 0.0, 0.0)
    if preview_size:
        render_preview(col, spec.home, size=preview_size)
    return col, obj
