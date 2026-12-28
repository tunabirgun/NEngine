# SPDX-License-Identifier: GPL-3.0-or-later
"""Regenerate one object without modifying materials on other copies."""
import bpy
import numpy as np

from .. import own
from ..scene.rig import object_in
from . import BOOKCASE
from .books import (
    BOOK_FACES, BOOK_SLOTS, BOOK_SMOOTH, BOOK_UVS,
    POLYS_PER_BOOK, VERTS_PER_BOOK, book_materials, shelf_books,
)
from .timber import tag_boards, timber_material, update_timber


def surface(mesh, index, colour, roughness=None):
    mat = mesh.materials[index] if index < len(mesh.materials) else None
    shader = mat and own.MARK in mat and 'ne_chosen' not in mat and mat.node_tree.nodes.get('Principled BSDF')
    if not shader:  # the user's own material
        return False
    if mat.users > 1 or not mat.is_editable:
        mat = mesh.materials[index] = mat.copy()
        shader = mat.node_tree.nodes['Principled BSDF']
    mat.diffuse_color = (*colour, 1)
    if 'Timber' in mat.node_tree.nodes:
        mat.node_tree.nodes['Timber'].inputs[0].default_value = colour
    else:
        shader.inputs['Base Color'].default_value = mat.diffuse_color
    if roughness is not None:
        mat.roughness = shader.inputs['Roughness'].default_value = roughness
    return True


def local_mesh(obj):
    if obj.data.users > 1:
        obj.data = obj.data.copy()
    return obj.data


def _board_offset(index):
    return ((index * 0.37) % 2.1 + 0.15, (index * 0.53) % 1.9 + 0.11, (index * 0.71) % 2.3 + 0.13)


def _board_tone(index, base):
    return base * (0.94 + 0.12 * (((index * 37 + 13) % 11) / 10.0))


def boards(v):
    """Positions at the lower face, following createBookcase in furniture.js.

    Yields (kind, x, y, z, w, d, h, axis, tone) for each timber board.
    """
    w, h, d, n = v.width, v.height, v.depth, v.shelves
    s, t, p = v.sides, v.board, v.base
    inside = w - 2*s
    for i, sign in enumerate((-1, 1)):
        yield 'side', sign*(w-s)/2, 0, 0, s, d, h, (0.0, 0.0, 1.0), _board_tone(i, 1.0)
    if v.back:
        yield 'back', 0, d/2-0.006, p, inside, 0.012, h-p-t, (0.0, 0.0, 1.0), 1.62
    yield 'base', 0, 0.01, 0, inside, d-0.04, p, (1.0, 0.0, 0.0), 0.18
    yield 'top', 0, 0, h-t, inside, d, t, (1.0, 0.0, 0.0), _board_tone(3, 1.0)
    if v.crown:
        yield 'crown', 0, -0.015, h, w+0.04, d+0.03, 0.05, (1.0, 0.0, 0.0), _board_tone(4, 1.0)
    pitch = (h-2*t-p)/n
    for i in range(n):
        bottom = p + i*pitch
        yield 'shelf', 0, -0.003, bottom, inside, d-0.006, t, (1.0, 0.0, 0.0), _board_tone(10 + i, 1.0)


_BOX_FACES = np.array(
    ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)),
    dtype=np.int32,
)
_UNIT_BOX = np.array([(a, b, c) for a in (-0.5, 0.5) for b in (-0.5, 0.5) for c in (0.0, 1.0)], dtype=np.float32)
_BOX_UV = np.tile(np.array(((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)), dtype=np.float32), (6, 1))


def _ensure_materials(mesh, colour, fade):
    mat = mesh.materials[0] if mesh.materials else None
    if not mesh.materials:
        mesh.materials.append(timber_material('Timber', colour, fade))
        cover, pages = book_materials()
        mesh.materials.append(cover)
        mesh.materials.append(pages)
    elif mat and mat.node_tree and {'Timber', 'Wear'} <= set(mat.node_tree.nodes.keys()):  # not the user's own
        if mat.users > 1 or not mat.is_editable:
            mat = mesh.materials[0] = mat.copy()
        update_timber(mat, colour, fade)
    else:
        return False
    return True


def finish_case(obj):
    """Colour and wear, without touching the shape. False if the user gave the boards another material."""
    v = obj.ne_bookcase
    return _ensure_materials(local_mesh(obj), v.colour, v.wear / 100.0)


def bookcase(obj, replace=False):
    """Bring the bookcase up to its settings. An edited shape stays, unless `replace` puts a new mesh in its place."""
    v, old = obj.ne_bookcase, obj.data
    if 'book_seed' not in obj:
        obj['book_seed'] = 1
    seed = int(obj['book_seed'])
    made_from = [getattr(v, f.name) for f in BOOKCASE if f.name not in ('colour', 'wear')] + [seed]
    edited = len(old.vertices) and own.changed(obj)
    if own.inputs(old) == made_from and not (replace and edited):
        return finish_case(obj)
    if edited:
        if not replace:
            raise ValueError("The shape was edited by hand. Rebuild Shape makes a new one")
        obj.data = bpy.data.meshes.new('Bookcase')
        for mat in old.materials:
            obj.data.materials.append(mat)
        own.let_go(old)
    finish_case(obj)
    mesh = obj.data

    board_list = list(boards(v))
    n_boards = len(board_list)
    n_timber_v = n_boards * 8
    n_timber_p = n_boards * 6
    timber_verts = np.empty((n_boards, 8, 3), dtype=np.float32)
    t_axes = np.empty((n_boards, 3), dtype=np.float32)
    t_offsets = np.empty((n_boards, 3), dtype=np.float32)
    t_tones = np.empty(n_boards, dtype=np.float32)
    tops, shelf_specs = [], []
    pitch = (v.height - 2*v.board - v.base) / v.shelves

    for idx, (kind, x, y, z, w, d, h, axis, tone) in enumerate(board_list):
        timber_verts[idx] = _UNIT_BOX * (w, d, h) + (x, y, z)
        t_axes[idx] = axis
        t_offsets[idx] = _board_offset(idx)
        t_tones[idx] = tone
        if kind == 'shelf':
            top_z = z + h
            tops.append(top_z)
            si = len(tops) - 1
            ceil_z = v.height - v.board if si == v.shelves - 1 else v.base + (si + 1) * pitch
            shelf_specs.append((top_z, ceil_z - top_z))

    timber_verts = timber_verts.reshape(-1, 3)
    timber_loops = (_BOX_FACES[None, :, :] + (np.arange(n_boards, dtype=np.int32) * 8)[:, None, None]).ravel()

    inside = v.width - 2*v.sides
    y_front = -v.depth * 0.5 + 0.008
    y_back = v.depth * 0.5 - (0.014 if v.back else 0.008)
    bv, n_books, bcol, blbl, bsty, _ = shelf_books(
        shelf_specs, inside, y_front, y_back, v.books / 100.0, seed,
    )

    axes = np.repeat(t_axes, 8, axis=0)
    offsets = np.repeat(t_offsets, 8, axis=0)
    tones = np.repeat(t_tones, 8, axis=0)

    if n_books:
        verts = np.vstack((timber_verts, bv))
        n_book_v = n_books * VERTS_PER_BOOK
        n_book_p = n_books * POLYS_PER_BOOK
        book_base = n_timber_v + np.arange(n_books, dtype=np.int32) * VERTS_PER_BOOK
        book_loops = (BOOK_FACES[None, :, :] + book_base[:, None, None]).ravel()
        loops = np.concatenate((timber_loops, book_loops))
        smooth = np.concatenate((np.zeros(n_timber_p, dtype=bool), np.tile(BOOK_SMOOTH, n_books)))
        slots = np.concatenate((np.zeros(n_timber_p, dtype=np.int32), np.tile(BOOK_SLOTS + 1, n_books)))
        uv_arr = np.vstack((np.tile(_BOX_UV, (n_boards, 1)), np.tile(BOOK_UVS, (n_books, 1))))
        axes = np.vstack((axes, np.broadcast_to((0.0, 0.0, 1.0), (n_book_v, 3))))
        offsets = np.vstack((offsets, np.zeros((n_book_v, 3), dtype=np.float32)))
        tones = np.concatenate((tones, np.ones(n_book_v, dtype=np.float32)))
    else:
        verts = timber_verts
        loops = timber_loops
        smooth = np.zeros(n_timber_p, dtype=bool)
        slots = np.zeros(n_timber_p, dtype=np.int32)
        uv_arr = np.tile(_BOX_UV, (n_boards, 1))

    n_verts = len(verts)
    n_polys = len(loops) // 4

    obj['shelf_tops'] = tops
    mesh.clear_geometry()
    mesh.vertices.add(n_verts)
    mesh.vertices.foreach_set('co', verts.ravel())
    mesh.loops.add(len(loops))
    mesh.loops.foreach_set('vertex_index', loops)
    mesh.polygons.add(n_polys)
    mesh.polygons.foreach_set('loop_start', np.arange(0, len(loops), 4, dtype=np.int32))
    mesh.polygons.foreach_set('loop_total', np.full(n_polys, 4, dtype=np.int32))
    mesh.polygons.foreach_set('material_index', slots)
    mesh.polygons.foreach_set('use_smooth', smooth)
    mesh.update(calc_edges=True)

    # Bevel timber edges softly while keeping thin book boards and pages crisp.
    bw = mesh.attributes.get('bevel_weight_edge') or mesh.attributes.new('bevel_weight_edge', 'FLOAT', 'EDGE')
    edge_verts = np.empty(len(mesh.edges) * 2, dtype=np.int32)
    mesh.edges.foreach_get('vertices', edge_verts)
    bw.data.foreach_set('value', (edge_verts[::2] < n_timber_v).astype(np.float32))

    tag_boards(mesh, axes, offsets, tones)
    mesh.uv_layers.new(name='UVMap').data.foreach_set('uv', uv_arr.ravel())

    if n_books:
        pad = np.zeros((n_timber_v, 4), dtype=np.float32)
        for name, data in (('book_color', bcol), ('book_label', blbl), ('book_style', bsty)):
            attr = mesh.attributes.new(name, 'FLOAT_COLOR', 'POINT')
            attr.data.foreach_set('color', np.vstack((pad, data)).ravel())

    mesh.update()
    own.stamp(obj, made_from)


def new_case(collection, location):
    obj = object_in(collection, 'Bookcase', bpy.data.meshes.new('Bookcase'))
    obj.location = location
    obj['ne_kind'] = 'bookcase'
    obj['book_seed'] = 1
    bookcase(obj)
    edge = obj.modifiers.new('Soft edges', 'BEVEL')
    edge.width, edge.segments, edge.limit_method = 0.0015, 2, 'WEIGHT'
    return obj


def body_of(rig):
    return next(child for child in rig.children if child.get('ne_body'))


def _carry_of(rig):
    return next((child for child in rig.children if child.get('ne_carry')), None)


_ENV_CACHE: dict[tuple, object] = {}


def body_envelope(rig, body=None):
    """Measure the actual body cross-sections and sleeve/limb radii from `body` for arm clearance.

    Returns a `BodyEnvelope` in unscaled metres (/ SCALE) so slimmer figures or the translated
    engine figure automatically receive proportionally closer arms without a hardcoded angle floor.
    """
    from ..scene.rig import C
    from ..solver.gait import SCALE
    from ..solver.rig import BodyEnvelope, DEFAULT_ENVELOPE

    obj = body if body is not None else body_of(rig)
    if obj is None or obj.type != 'MESH' or not obj.data.vertices:
        return DEFAULT_ENVELOPE

    me = obj.data
    n_all = len(me.vertices)
    # Exclude the 6 loose sole landmarks when present (not referenced by any polygon).
    n = n_all - 6 if n_all > 100 else n_all
    co_bl = np.empty(n_all * 3, dtype=np.float64)
    me.vertices.foreach_get('co', co_bl)
    ckey = (co_bl.tobytes(), len(obj.vertex_groups))
    cached = _ENV_CACHE.get(ckey)
    if cached is not None:
        return cached
    co_eng = co_bl.reshape(n_all, 3)[:n] @ C  # Blender (X, -Z, Y) -> Engine (X, Y, Z)

    gnames = [g.name for g in obj.vertex_groups]
    if not gnames:
        return DEFAULT_ENVELOPE
    by_g = {}
    for i, v in enumerate(me.vertices):
        if i >= n:
            break
        for wg in v.groups:
            if wg.weight >= 0.35:
                by_g.setdefault(gnames[wg.group], []).append(i)

    bind = bind_pose_for(rig).joints

    def trunk_slice(bone, y0, y1, default_rx, default_rz):
        idx = by_g.get(bone)
        if not idx or bone not in bind:
            return default_rx, default_rz
        m = bind[bone]
        pts = (co_eng[idx] - m[:3, 3]) @ m[:3, :3]
        mask = (pts[:, 1] >= y0 * SCALE) & (pts[:, 1] <= y1 * SCALE)
        sub = pts[mask]
        if len(sub) < 4:
            return default_rx, default_rz
        return float(np.abs(sub[:, 0]).max()) / SCALE, float(np.abs(sub[:, 2]).max()) / SCALE

    h_rx, h_rz = trunk_slice('hips', -0.18, 0.10, DEFAULT_ENVELOPE.hips[2], DEFAULT_ENVELOPE.hips[3])
    ll_rx, ll_rz = trunk_slice('lumbar', -0.05, 0.09, DEFAULT_ENVELOPE.lumbar_lo[1], DEFAULT_ENVELOPE.lumbar_lo[2])
    lh_rx, lh_rz = trunk_slice('lumbar', 0.09, 0.25, DEFAULT_ENVELOPE.lumbar_hi[1], DEFAULT_ENVELOPE.lumbar_hi[2])
    tl_rx, tl_rz = trunk_slice('thoracic', -0.05, 0.13, DEFAULT_ENVELOPE.thoracic_lo[1], DEFAULT_ENVELOPE.thoracic_lo[2])
    th_rx, th_rz = trunk_slice('thoracic', 0.13, 0.36, DEFAULT_ENVELOPE.thoracic_hi[1], DEFAULT_ENVELOPE.thoracic_hi[2])

    def seg_radius(group_keys, a_bone, b_bone, u_lo, u_hi, default_r):
        vals = []
        for s in 'RL':
            ab_a, ab_b = a_bone + s, b_bone + s
            if ab_a not in bind or ab_b not in bind:
                continue
            a, b = bind[ab_a][:3, 3], bind[ab_b][:3, 3]
            ab = b - a
            L2 = float(ab @ ab)
            if L2 < 1e-8:
                continue
            idx = sorted({i for gk in group_keys for i in by_g.get(gk + s, ())})
            if not idx:
                continue
            pts = co_eng[idx]
            u = ((pts - a) @ ab) / L2
            mask = (u >= u_lo) & (u <= u_hi)
            if not np.any(mask):
                continue
            u_c = np.clip(u[mask], 0.0, 1.0)
            closest = a + u_c[:, None] * ab
            d = np.linalg.norm(pts[mask] - closest, axis=1)
            vals.append(float(d.max()) / SCALE)
        return max(vals) if vals else default_r

    thigh_r = seg_radius(('thigh',), 'hip', 'knee', 0.08, 0.95, DEFAULT_ENVELOPE.thigh_r)
    shin_r = seg_radius(('shin', 'knee'), 'knee', 'ankle', 0.05, 0.95, DEFAULT_ENVELOPE.shin_r)
    elbow_r = max(
        seg_radius(('upper', 'elbow', 'forearm'), 'shoulder', 'elbow', 0.72, 1.05, DEFAULT_ENVELOPE.elbow_r),
        seg_radius(('upper', 'elbow', 'forearm'), 'elbow', 'hand', -0.05, 0.22, 0.0),
    )
    forearm_r = seg_radius(('elbow', 'forearm', 'wrist'), 'elbow', 'hand', 0.25, 0.95, DEFAULT_ENVELOPE.forearm_r)

    hand_vals = []
    for s in 'RL':
        hb = 'hand' + s
        if hb not in bind:
            continue
        idx = sorted({i for gn, ids in by_g.items() if gn.startswith(hb) for i in ids})
        if not idx:
            continue
        m = bind[hb]
        pts = (co_eng[idx] - m[:3, 3]) @ m[:3, :3]
        # Medial thickness of the hanging palm/fingers lies along local Y.
        hand_vals.append(float(np.abs(pts[:, 1]).max()) / SCALE)
    hand_r = max(hand_vals) if hand_vals else DEFAULT_ENVELOPE.hand_r

    env = BodyEnvelope(
        hips=(-0.11, 0.06, h_rx, h_rz),
        lumbar_lo=(0.00, ll_rx, ll_rz),
        lumbar_hi=(0.16, lh_rx, lh_rz),
        thoracic_lo=(0.00, tl_rx, tl_rz),
        thoracic_hi=(0.26, th_rx, th_rz),
        thigh_r=thigh_r,
        shin_r=shin_r,
        elbow_r=elbow_r,
        forearm_r=forearm_r,
        hand_r=hand_r,
        margin=DEFAULT_ENVELOPE.margin,
    )
    if len(_ENV_CACHE) > 64:
        _ENV_CACHE.clear()
    _ENV_CACHE[ckey] = env
    return env


def bind_pose_for(rig):
    """Return the exact engine-space bind pose matching `rig`'s rest bones.

    Reads `rig.data['ne_rest']` (written by `scene.rig.skeleton`) first so figures with
    custom rest poses stay exact; falls back to `elbowR` heuristics only for older files.
    """
    from ..scene.rig import C, CONVERT
    from ..solver import Walk
    from ..solver.hands import HAND_POSES, hand_joints
    from ..solver.rig import Pose, classic_rest

    kept = rig.data.get('ne_rest')
    if kept:
        joints = {name: np.reshape(m, (4, 4)) for name, m in kept.items()}
        fingers = {}
        for side, sign in (('R', -1), ('L', 1)):
            if 'hand' + side in joints:
                fingers.update(hand_joints(joints['hand' + side], side, sign, HAND_POSES['rest']))
        for b in rig.data.bones:
            if b.name not in joints and b.name not in fingers:
                fingers[b.name] = np.array(CONVERT.inverted() @ b.matrix_local)
        return Pose(joints, np.zeros((2, 3, 3)), [], np.zeros((0, 3)), [], fingers=fingers)

    classic = classic_rest()
    if 'elbowR' in rig.data.bones:
        b_head = np.array(rig.data.bones['elbowR'].head_local)
        c_head = C @ classic.joints['elbowR'][:3, 3]
        if float(np.linalg.norm(b_head - c_head)) < 0.005:
            return classic
    rest = Walk().pose(0)
    fingers = {}
    for side, sign in (('R', -1), ('L', 1)):
        fingers.update(hand_joints(rest.joints['hand' + side], side, sign, HAND_POSES['rest']))
    rest.fingers = fingers
    return rest


def _build_hand_geometry(hand_matrix, side, sign):
    """Build a sculpted smooth 5-finger articulated hand in Blender rest coordinates.

    Returns (verts_bl, faces, weights_list, even_flags) where every face has an even-ring
    vertex at index 0 so vertex slot placement preserves full polygon coverage.
    """
    from math import cos, exp, pi, sin, tau
    from ..scene.rig import C
    from ..solver.gait import SCALE
    from ..solver.hands import DIGITS, FINGER_META, HAND_POSES, THUMB_META, digit_transforms

    mirror = -sign  # +1 for right hand, -1 for left hand
    prefix = f'hand{side}_'
    q_rest = HAND_POSES['rest']
    dmats = digit_transforms(q_rest, mirror=mirror)

    verts_local = []   # engine hand-local coordinates
    weights = []       # list of list[(bone_name, weight)]
    even_flags = []    # True for vertices prioritized into original 264 hand slots
    faces = []

    def add_v(pt_local, w_list, is_even):
        idx = len(verts_local)
        verts_local.append(np.asarray(pt_local, dtype=float))
        weights.append(w_list)
        even_flags.append(is_even)
        return idx

    def add_face(v_ids, flip=False):
        ids = list(reversed(v_ids)) if flip else list(v_ids)
        # Rotate so index 0 is an even-ring vertex (kept inside original hand vertex slots).
        for k, vid in enumerate(ids):
            if even_flags[vid]:
                ids = ids[k:] + ids[:k]
                break
        faces.append(tuple(ids))

    # --- 1. Sculpted Palm (7 longitudinal stations x 14 radial verts + closed caps) ---
    n_rad = 14
    # (z_m, rx_m, ry_m, x_shift_m, y_shift_m, thenar_bulge, hollow, knuckle_ridge)
    palm_stations = (
        (-0.010, 0.0285, 0.0185,  0.000,  0.000, 0.00, 0.00, 0.00),
        ( 0.007, 0.0345, 0.0195,  0.003, -0.001, 0.35, 0.00, 0.00),
        ( 0.027, 0.0408, 0.0195,  0.005, -0.002, 0.90, 0.15, 0.00),
        ( 0.047, 0.0422, 0.0178,  0.002, -0.001, 0.55, 0.32, 0.00),
        ( 0.064, 0.0418, 0.0162, -0.001,  0.000, 0.10, 0.18, 0.35),
        ( 0.076, 0.0402, 0.0144, -0.002,  0.000, 0.00, 0.04, 0.75),
        ( 0.083, 0.0355, 0.0102, -0.002,  0.000, 0.00, 0.00, 0.20),
    )
    palm_rings = []
    for si, (zm, rxm, rym, xsm, ysm, thenar, hollow, knuck) in enumerate(palm_stations):
        is_even = (si % 2 == 0)
        ring = []
        for j in range(n_rad):
            th = tau * j / n_rad
            ct, st = cos(th), sin(th)
            # Squared-oval profile for flat dorsal/palmar planes and rounded edges.
            rx = rxm * (1.0 + 0.04 * (ct * ct))
            ry = rym * (1.0 + 0.05 * abs(st))
            x = (xsm + rx * ct) * SCALE
            y = (ysm + ry * st) * SCALE
            z = zm * SCALE
            # Anatomical palmar hollow (-Y center) and thenar / hypothenar pads.
            if st < 0.0:
                palmar = -st
                # Hollow in central palm
                y += (0.0038 * SCALE) * hollow * palmar * exp(-((ct / 0.55) ** 2))
                # Fleshy thenar eminence pad on thumb side (+X, -Y)
                if ct > 0.0:
                    pad = thenar * (ct ** 1.3) * (palmar ** 0.9)
                    y -= (0.0085 * SCALE) * pad
                    x += (0.0055 * SCALE) * pad
                else:
                    # Hypothenar heel pad on little-finger side (-X, -Y)
                    hpad = (0.35 + 0.45 * thenar) * ((-ct) ** 1.4) * palmar
                    y -= (0.0040 * SCALE) * hpad
            else:
                # Subtle 4-knuckle dorsal domes along the distal metacarpal heads
                if knuck > 0.0:
                    dorsal = st
                    x_can = x / SCALE
                    bump = sum(exp(-(((x_can - fx) / 0.0085) ** 2))
                               for fx in (0.029, 0.008, -0.013, -0.032))
                    y += (0.0026 * SCALE) * knuck * dorsal * bump
            # Slight palmar arch droop on ulnar side (little finger)
            if x < -0.015 * SCALE and si >= 4:
                y -= 0.0028 * SCALE * ((-x / SCALE - 0.015) / 0.03)
            # Gentle distal web contour so the palm edge follows the finger MCP heights
            if si >= 5:
                x_can = x / SCALE
                z += (-0.0055 * SCALE) * max(0.0, (-x_can - 0.008) / 0.032) * (si - 4) * 0.5
            # Weight: mostly hand, with soft thumb1 blend on the thenar eminence
            if si in (1, 2, 3) and ct > 0.35 and st < 0.30:
                w_th = min(0.38, 0.38 * max(0.0, (ct - 0.35) / 0.65) * (1.0 - max(0.0, st) / 0.35))
                if w_th > 0.02:
                    wl = [(f'hand{side}', 1.0 - w_th), (f'{prefix}thumb1', w_th)]
                else:
                    wl = [(f'hand{side}', 1.0)]
            else:
                wl = [(f'hand{side}', 1.0)]
            ring.append(add_v((x * mirror, y, z), wl, is_even))
        palm_rings.append(ring)

    # Close wrist base and distal finger-web cap so the palm is watertight.
    # Both connect strictly to even rings (0 and 6), so they do not consume even-ring slots.
    p_base = add_v((0.0, 0.0, -0.012 * SCALE), [(f'hand{side}', 1.0)], False)
    p_tip = add_v((-0.002 * SCALE * mirror, 0.0, 0.085 * SCALE), [(f'hand{side}', 1.0)], False)
    flip_palm = (mirror < 0)
    for j in range(n_rad):
        jn = (j + 1) % n_rad
        add_face((p_base, palm_rings[0][jn], palm_rings[0][j]), flip=flip_palm)
        add_face((palm_rings[-1][j], palm_rings[-1][jn], p_tip), flip=flip_palm)
    for si in range(len(palm_rings) - 1):
        r0, r1 = palm_rings[si], palm_rings[si + 1]
        for j in range(n_rad):
            jn = (j + 1) % n_rad
            add_face((r0[j], r0[jn], r1[jn], r1[j]), flip=flip_palm)

    # --- 2. Articulated Thumb + 4 Fingers (8 rings x 10 sides + rounded tip pole each) ---
    n_f = 10
    for d_idx, digit in enumerate(DIGITS):
        if digit == 'thumb':
            lengths = THUMB_META['lengths']
            r_base = THUMB_META['radius']
        else:
            meta = FINGER_META[d_idx - 1]
            lengths = meta['lengths']
            r_base = meta['radius']
        L0, L1, L2 = lengths
        b1, b2, b3 = f'{prefix}{digit}1', f'{prefix}{digit}2', f'{prefix}{digit}3'
        M1, M2, M3 = dmats[f'{digit}1'], dmats[f'{digit}2'], dmats[f'{digit}3']

        # (bone_mat, z_along_bone, rx_scale, ry_scale, y_pad_shift, weight_list)
        if digit == 'thumb':
            ring_specs = (
                (M1, -0.18 * L0, 1.38, 1.28, -0.15, [(f'hand{side}', 0.40), (b1, 0.60)]),
                (M1,  0.42 * L0, 1.18, 1.10, -0.08, [(b1, 1.0)]),
                (M1,  0.94 * L0, 1.04, 1.00,  0.00, [(b1, 0.52), (b2, 0.48)]),
                (M2,  0.22 * L1, 0.96, 0.92,  0.00, [(b1, 0.20), (b2, 0.80)]),
                (M2,  0.66 * L1, 0.90, 0.86, -0.03, [(b2, 1.0)]),
                (M2,  0.98 * L1, 0.88, 0.82,  0.00, [(b2, 0.50), (b3, 0.50)]),
                (M3,  0.50 * L2, 0.86, 0.72, -0.08, [(b3, 1.0)]),
                (M3,  0.88 * L2, 0.54, 0.44, -0.04, [(b3, 1.0)]),
            )
        else:
            ring_specs = (
                (M1, -0.18 * L0, 1.06, 1.04,  0.00, [(f'hand{side}', 0.30), (b1, 0.70)]),
                (M1,  0.44 * L0, 0.95, 0.94,  0.00, [(b1, 1.0)]),
                (M1,  0.95 * L0, 0.93, 0.91,  0.02, [(b1, 0.52), (b2, 0.48)]),
                (M2,  0.18 * L1, 0.88, 0.86,  0.00, [(b1, 0.20), (b2, 0.80)]),
                (M2,  0.58 * L1, 0.84, 0.82, -0.02, [(b2, 1.0)]),
                (M2,  0.96 * L1, 0.81, 0.77,  0.02, [(b2, 0.50), (b3, 0.50)]),
                (M3,  0.50 * L2, 0.78, 0.65, -0.06, [(b3, 1.0)]),
                (M3,  0.88 * L2, 0.48, 0.38, -0.03, [(b3, 1.0)]),
            )

        d_rings = []
        for ri, (M, z_s, srx, sry, y_sh, wl) in enumerate(ring_specs):
            is_even = (ri % 2 == 0)
            ring = []
            for j in range(n_f):
                th = tau * j / n_f
                ct, st = cos(th), sin(th)
                lx = r_base * srx * ct
                ly = r_base * (sry * st + y_sh)
                # Subtle flattened dorsal nail plane on the distal phalanx.
                if ri in (6, 7) and st > 0.3:
                    ly -= 0.08 * r_base * (st - 0.3)
                pt = M[:3, 3] + M[:3, :3] @ np.array((lx, ly, z_s))
                ring.append(add_v(pt, wl, is_even))
            d_rings.append(ring)

        # Base pole connects to ring 0 (even); mark fingertip apex even so cap tris also stay in-slot.
        p_root = add_v(M1[:3, 3] + M1[:3, :3] @ np.array((0.0, 0.0, -0.24 * L0)),
                       ring_specs[0][5], False)
        p_apex = add_v(M3[:3, 3] + M3[:3, :3] @ np.array((0.0, -0.02 * r_base, 1.03 * L2)),
                       [(b3, 1.0)], True)
        # Note: digit_transforms keeps det(M) == +1 on BOTH hands, so winding is always outward.
        for j in range(n_f):
            jn = (j + 1) % n_f
            add_face((p_root, d_rings[0][jn], d_rings[0][j]), flip=False)
            add_face((d_rings[-1][j], d_rings[-1][jn], p_apex), flip=False)
        for ri in range(len(d_rings) - 1):
            r0, r1 = d_rings[ri], d_rings[ri + 1]
            for j in range(n_f):
                jn = (j + 1) % n_f
                add_face((r0[j], r0[jn], r1[jn], r1[j]), flip=False)

    # Transform hand-local coordinates into world Blender rest coordinates.
    R_h = hand_matrix[:3, :3]
    t_h = hand_matrix[:3, 3]
    arr = np.asarray(verts_local, dtype=float)
    verts_bl = (arr @ R_h.T + t_h) @ C.T
    return verts_bl, faces, weights, even_flags


def _add_finger_bones(context, rig, bind):
    """Add the 30 articulated finger bones to `rig` at exact bind rest pose."""
    from ..scene.rig import C
    from ..solver.hands import DIGITS, finger_lengths

    if 'handR_thumb1' in rig.data.bones:
        return
    prev_active = context.view_layer.objects.active
    prev_sel = [o for o in context.selected_objects]
    prev_mode = prev_active.mode if prev_active else 'OBJECT'
    if prev_active and prev_mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    for o in prev_sel:
        o.select_set(False)
    context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    try:
        ebones = rig.data.edit_bones
        for side in 'RL':
            for digit in DIGITS:
                parent_name = f'hand{side}'
                for k in (1, 2, 3):
                    name = f'hand{side}_{digit}{k}'
                    m = bind.fingers[name]
                    head = C @ m[:3, 3]
                    tail = C @ (m[:3, 3] + m[:3, 2] * finger_lengths(f'{digit}{k}'))
                    bone = ebones.new(name)
                    bone.head = head
                    bone.tail = tail
                    bone.parent = ebones[parent_name]
                    parent_name = name
    finally:
        bpy.ops.object.mode_set(mode='OBJECT')
        rig.select_set(False)
        for o in prev_sel:
            if o.name in bpy.data.objects:
                o.select_set(True)
        context.view_layer.objects.active = prev_active


def _build_seamless_limb(rig, upper_name, lower_name, stations, half_span, mat_idx, n_rad=16):
    """Build one continuous watertight smooth-shaded tube across a hinge joint (elbow or knee).

    `stations` is a sequence of (s_frac_on_segment, seg_idx, radius, zone_tag) where seg_idx is
    0 for upper segment (head->joint) and 1 for lower segment (joint->tail), and zone_tag is
    0 (upper slots), 1 (joint slots), or 2 (lower slots).
    Returns (verts_by_zone, weights_by_zone, faces_local, mat_idx).
    """
    from math import cos, sin, tau
    from ..solver.gait import clamp, smooth

    bu = rig.data.bones[upper_name]
    bl = rig.data.bones[lower_name]
    A = np.array(bu.head_local, dtype=float)
    B = np.array(bl.head_local, dtype=float)
    C_end = np.array(bl.tail_local, dtype=float)
    d1, d2 = B - A, C_end - B
    L1, L2 = float(np.linalg.norm(d1)), float(np.linalg.norm(d2))
    t1, t2 = d1 / L1, d2 / L2
    hinge = np.cross(t1, t2)
    hn = float(np.linalg.norm(hinge))
    U = hinge / hn if hn > 1e-6 else np.array((1.0, 0.0, 0.0))

    # Build continuous C1 centerline along A -> B -> C_end with a small fillet right at B.
    fillet = min(0.026, 0.12 * L1, 0.12 * L2)

    def eval_center(seg_idx, frac):
        s_joint = (frac - 1.0) * L1 if seg_idx == 0 else frac * L2
        if abs(s_joint) < fillet:
            u = (s_joint + fillet) / (2.0 * fillet)
            p0 = B - t1 * fillet
            p2 = B + t2 * fillet
            # Quadratic Bezier fillet across the joint corner
            pos = (1.0 - u) ** 2 * p0 + 2.0 * (1.0 - u) * u * B + (u ** 2) * p2
            tan = 2.0 * (1.0 - u) * (B - p0) + 2.0 * u * (p2 - B)
            tan /= float(np.linalg.norm(tan))
        elif seg_idx == 0:
            pos = A + d1 * frac
            tan = t1
        else:
            pos = B + d2 * frac
            tan = t2
        V = np.cross(tan, U)
        V /= float(np.linalg.norm(V))
        return pos, tan, V, s_joint

    verts = []
    weights = []
    zones = []
    rings = []

    for seg_idx, frac, rad, zone in stations:
        pos, tan, V, s_joint = eval_center(seg_idx, frac)
        # Smooth cubic dual-bone blend across the elbow/knee bend zone.
        w_low = smooth(clamp((s_joint + half_span) / (2.0 * half_span)))
        if w_low < 0.005:
            wl = [(upper_name, 1.0)]
        elif w_low > 0.995:
            wl = [(lower_name, 1.0)]
        else:
            wl = [(upper_name, 1.0 - w_low), (lower_name, w_low)]
        ring = []
        for j in range(n_rad):
            th = tau * j / n_rad
            pt = pos + rad * (cos(th) * U + sin(th) * V)
            ring.append(len(verts))
            verts.append(pt)
            weights.append(wl)
            zones.append(zone)
        rings.append(ring)

    # Closed end-caps at proximal (zone 0) and distal (zone 2) ends.
    p_top = len(verts)
    verts.append(A - t1 * 0.004)
    weights.append([(upper_name, 1.0)])
    zones.append(0)
    p_bot = len(verts)
    verts.append(C_end + t2 * 0.004)
    weights.append([(lower_name, 1.0)])
    zones.append(2)

    faces = []
    for j in range(n_rad):
        jn = (j + 1) % n_rad
        faces.append((p_top, rings[0][jn], rings[0][j]))
        faces.append((rings[-1][j], rings[-1][jn], p_bot))
    for ri in range(len(rings) - 1):
        r0, r1 = rings[ri], rings[ri + 1]
        for j in range(n_rad):
            jn = (j + 1) % n_rad
            faces.append((r0[j], r0[jn], r1[jn], r1[j]))
    return verts, weights, zones, faces, mat_idx


def _repair_body_mesh(rig, body, bind):
    """Repair waist seam, replace segmented limbs with seamless tubes, and add 5-finger hands.

    Preserves non-rebuilt vertex indices, the 6 material slots, and the last 6 loose sole
    vertices so existing measurement and external inspection tools remain fully compatible.
    """
    from math import hypot
    from ..solver.gait import clamp, smooth

    mesh = local_mesh(body)
    n_orig = len(mesh.vertices)
    if n_orig < 2000:
        return

    vg_names = [g.name for g in body.vertex_groups]
    coords = np.empty(n_orig * 3, dtype=np.float64)
    mesh.vertices.foreach_get('co', coords)
    coords = coords.reshape(n_orig, 3)

    v_weights = []
    dom_group = []
    for v in mesh.vertices:
        if v.groups:
            wl = [(vg_names[g.group], float(g.weight)) for g in v.groups]
            dom = max(wl, key=lambda item: item[1])[0]
        else:
            wl, dom = [], ''
        v_weights.append(wl)
        dom_group.append(dom)

    # Keep the 6 loose sole landmarks (last 6 vertices) aside so they always remain last.
    n_base = n_orig - 6
    sole_coords = coords[n_base:].copy()
    sole_weights = v_weights[n_base:]

    # Collect vertex slots by dominant group for hands and seamless arm/leg sleeves.
    slots_by_group = {}
    for i in range(n_base):
        slots_by_group.setdefault(dom_group[i], []).append(i)

    replaced_groups = {
        'handR', 'handL',
        'upperR', 'elbowR', 'forearmR', 'upperL', 'elbowL', 'forearmL',
        'thighR', 'kneeR', 'shinR', 'thighL', 'kneeL', 'shinL',
    }
    replaced_slot_set = {i for g in replaced_groups for i in slots_by_group.get(g, ())}

    # Read existing polygons and UVs, dropping polygons belonging to replaced parts.
    uv_layer = mesh.uv_layers.active
    uv_data = np.empty(len(mesh.loops) * 2, dtype=np.float32)
    if uv_layer:
        uv_layer.data.foreach_get('uv', uv_data)
    uv_data = uv_data.reshape(-1, 2)

    kept_faces = []
    kept_mats = []
    kept_smooth = []
    kept_uvs = []
    for p in mesh.polygons:
        v_ids = tuple(p.vertices)
        if any(vid in replaced_slot_set for vid in v_ids):
            continue
        kept_faces.append(v_ids)
        kept_mats.append(p.material_index)
        kept_smooth.append(True)
        ls = p.loop_start
        kept_uvs.append(uv_data[ls:ls + p.loop_total])

    # --- Repair 1: Clean level shirt hem over tucked trousers at the waist ---
    for i in range(n_base):
        g = dom_group[i]
        x, y, z = coords[i]
        if g == 'hips':
            if z > 0.855:
                u = smooth((z - 0.855) / 0.095)
                x *= 1.0 - 0.085 * u
                y *= 1.0 - 0.185 * u
                if z > 0.930:
                    z = 0.930 + (z - 0.930) * 0.58
                coords[i] = (x, y, z)
            if z > 0.920:
                w_l = 0.28 * smooth((z - 0.920) / 0.055)
                v_weights[i] = [('hips', 1.0 - w_l), ('lumbar', w_l)]
        elif g == 'lumbar':
            if z < 0.900:
                r = hypot(x / 0.1507, y / 0.1002)
                if r > 0.82:
                    # Crisp level hem sitting cleanly 14-18 mm outside trousers/hips all 360 deg.
                    coords[i] = (x * 1.115, y * 1.155, 0.922)
                else:
                    # Inner hem tuck cleanly inside trousers so no gap shows from below.
                    coords[i] = (x * 0.80, y * 0.80, 0.936)
            elif z < 0.985:
                coords[i] = (x * 1.032, y * 1.055, 0.962)
            zn = coords[i, 2]
            if zn < 0.985:
                w_h = 0.36 * smooth((0.985 - zn) / 0.065)
                v_weights[i] = [('lumbar', 1.0 - w_h), ('hips', w_h)]
            elif zn > 1.120:
                w_t = 0.30 * smooth((zn - 1.120) / 0.060)
                v_weights[i] = [('lumbar', 1.0 - w_t), ('thoracic', w_t)]
        elif g == 'thoracic':
            if z < 1.135:
                w_l = 0.28 * smooth((1.135 - z) / 0.050)
                v_weights[i] = [('thoracic', 1.0 - w_l), ('lumbar', w_l)]

    # Smooth shoulder, hip, and wrist transition weights.
    for s in 'RL':
        fb = rig.data.bones['forearm' + s]
        fh, ft = np.array(fb.head_local, dtype=float), np.array(fb.tail_local, dtype=float)
        fd = (ft - fh) / float(np.linalg.norm(ft - fh))
        wc = np.array(rig.data.bones['wrist' + s].head_local, dtype=float)
        for i in slots_by_group.get('shoulder' + s, ()):
            v_weights[i] = [('upper' + s, 0.54), ('thoracic', 0.46)]
        hc = np.array(rig.data.bones['hip' + s].head_local, dtype=float)
        for i in slots_by_group.get('hip' + s, ()):
            # Gently inset upper hip socket cap inside the shirt hem so it never pokes through the back hem.
            coords[i] = hc + (coords[i] - hc) * 0.91
            v_weights[i] = [('thigh' + s, 0.54), ('hips', 0.46)]
        for i in slots_by_group.get('wrist' + s, ()):
            along = float((coords[i] - wc) @ fd)
            if along < 0.0:
                w_f = 0.32 * smooth(clamp(-along / 0.025))
                v_weights[i] = [('wrist' + s, 1.0 - w_f), ('forearm' + s, w_f)]
            else:
                w_h = 0.35 * smooth(clamp(along / 0.025))
                v_weights[i] = [('wrist' + s, 1.0 - w_h), ('hand' + s, w_h)]

    new_coords = list(coords[:n_base])
    new_weights = list(v_weights[:n_base])
    added_faces = []
    added_mats = []
    added_smooth = []
    added_uvs = []

    # --- Repair 2: Seamless Continuous Sleeves (material 2) and Trouser Legs (material 3) ---
    # Arm stations: 6 rings in upper (97/105), 10 rings in elbow (160/165), 6 rings in forearm (97/105).
    arm_stations = (
        (0, 0.00, 0.0608, 0), (0, 0.16, 0.0602, 0), (0, 0.34, 0.0588, 0),
        (0, 0.52, 0.0570, 0), (0, 0.68, 0.0548, 0), (0, 0.78, 0.0532, 0),
        (0, 0.85, 0.0520, 1), (0, 0.91, 0.0510, 1), (0, 0.96, 0.0504, 1),
        (0, 1.00, 0.0500, 1), (1, 0.04, 0.0496, 1), (1, 0.09, 0.0492, 1),
        (1, 0.15, 0.0486, 1), (1, 0.22, 0.0478, 1), (1, 0.30, 0.0468, 1),
        (1, 0.38, 0.0456, 1),
        (1, 0.48, 0.0440, 2), (1, 0.60, 0.0420, 2), (1, 0.72, 0.0402, 2),
        (1, 0.84, 0.0392, 2), (1, 0.93, 0.0388, 2), (1, 0.95, 0.0320, 2),
    )
    # Leg stations: 8 rings in thigh (129/136), 9 rings in knee (144/165), 7 rings in shin (113/153).
    leg_stations = (
        (0, 0.00, 0.0835, 0), (0, 0.12, 0.0865, 0), (0, 0.25, 0.0885, 0),
        (0, 0.38, 0.0875, 0), (0, 0.52, 0.0842, 0), (0, 0.64, 0.0802, 0),
        (0, 0.74, 0.0762, 0), (0, 0.82, 0.0728, 0),
        (0, 0.88, 0.0702, 1), (0, 0.93, 0.0684, 1), (0, 0.97, 0.0672, 1),
        (0, 1.00, 0.0668, 1), (1, 0.04, 0.0670, 1), (1, 0.08, 0.0682, 1),
        (1, 0.13, 0.0702, 1), (1, 0.19, 0.0724, 1), (1, 0.25, 0.0740, 1),
        (1, 0.34, 0.0752, 2), (1, 0.46, 0.0746, 2), (1, 0.58, 0.0715, 2),
        (1, 0.70, 0.0678, 2), (1, 0.82, 0.0644, 2), (1, 0.92, 0.0622, 2),
        (1, 1.00, 0.0608, 2),
    )

    for s in 'RL':
        for upper_n, joint_n, lower_n, stations, hspan, m_idx in (
            ('upper' + s, 'elbow' + s, 'forearm' + s, arm_stations, 0.056, 2),
            # Spread the twist over the trouser fabric. A narrow joint band
            # turns the inner rings back through one another on a high step.
            ('thigh' + s, 'knee' + s, 'shin' + s, leg_stations, 0.220, 3),
        ):
            lv, lw, lz, lf, lm = _build_seamless_limb(rig, upper_n, lower_n, stations, hspan, m_idx)
            z_slots = [slots_by_group[upper_n], slots_by_group[joint_n], slots_by_group[lower_n]]
            z_cursors = [0, 0, 0]
            l2g = {}
            for k, (pt, wl, z) in enumerate(zip(lv, lw, lz)):
                c = z_cursors[z]
                g_idx = z_slots[z][c]
                z_cursors[z] = c + 1
                new_coords[g_idx] = pt
                new_weights[g_idx] = wl
                l2g[k] = g_idx
            # Tuck any unused interior slots safely at the joint center (unreferenced by any polygon).
            jc = np.array(rig.data.bones[joint_n].head_local, dtype=float)
            for z, bname in enumerate((upper_n, lower_n, lower_n)):
                for g_idx in z_slots[z][z_cursors[z]:]:
                    new_coords[g_idx] = jc
                    new_weights[g_idx] = [(bname, 1.0)]
            for face in lf:
                g_face = tuple(l2g[k] for k in face)
                added_faces.append(g_face)
                added_mats.append(lm)
                added_smooth.append(True)
                added_uvs.append(np.full((len(g_face), 2), 0.5, dtype=np.float32))

    # --- Repair 3: Sculpted Articulated 5-Finger Hands ---
    for side, sign, old_slots in (('R', -1, slots_by_group['handR']), ('L', 1, slots_by_group['handL'])):
        hv, hf, hw, heven = _build_hand_geometry(bind.joints['hand' + side], side, sign)
        order = [k for k, fl in enumerate(heven) if fl] + [k for k, fl in enumerate(heven) if not fl]
        local_to_global = {}
        for pos, k in enumerate(order):
            if pos < len(old_slots):
                g_idx = old_slots[pos]
                new_coords[g_idx] = hv[k]
                new_weights[g_idx] = hw[k]
            else:
                g_idx = len(new_coords)
                new_coords.append(hv[k])
                new_weights.append(hw[k])
            local_to_global[k] = g_idx
        for face in hf:
            g_face = tuple(local_to_global[k] for k in face)
            added_faces.append(g_face)
            added_mats.append(0)  # material slot 0 = skin
            added_smooth.append(True)
            added_uvs.append(np.full((len(g_face), 2), 0.5, dtype=np.float32))

    # Append the 6 loose sole landmarks as the very last 6 vertices.
    new_coords.extend(sole_coords)
    new_weights.extend(sole_weights)

    all_faces = kept_faces + added_faces
    all_mats = np.asarray(kept_mats + added_mats, dtype=np.int32)
    all_smooth = np.asarray(kept_smooth + added_smooth, dtype=bool)
    loop_totals = np.asarray([len(f) for f in all_faces], dtype=np.int32)
    loop_starts = np.empty(len(all_faces), dtype=np.int32)
    loop_starts[0] = 0
    if len(all_faces) > 1:
        np.cumsum(loop_totals[:-1], out=loop_starts[1:])
    loop_verts = np.asarray([vid for f in all_faces for vid in f], dtype=np.int32)
    all_uvs = np.vstack(kept_uvs + added_uvs).astype(np.float32)

    mesh.clear_geometry()
    mesh.vertices.add(len(new_coords))
    mesh.vertices.foreach_set('co', np.asarray(new_coords, dtype=np.float32).ravel())
    mesh.loops.add(len(loop_verts))
    mesh.loops.foreach_set('vertex_index', loop_verts)
    mesh.polygons.add(len(all_faces))
    mesh.polygons.foreach_set('loop_start', loop_starts)
    mesh.polygons.foreach_set('loop_total', loop_totals)
    mesh.polygons.foreach_set('material_index', all_mats)
    mesh.polygons.foreach_set('use_smooth', all_smooth)
    mesh.update(calc_edges=True)

    uv_new = mesh.uv_layers.new(name='UVMap')
    uv_new.data.foreach_set('uv', all_uvs.ravel())
    mesh.update()

    # Rebuild vertex groups: preserve exact original 29 group order, then append 30 finger groups.
    from ..solver.hands import DIGITS
    all_gnames = list(vg_names)
    for side in 'RL':
        for digit in DIGITS:
            for k in (1, 2, 3):
                gn = f'hand{side}_{digit}{k}'
                if gn not in all_gnames:
                    all_gnames.append(gn)

    body.vertex_groups.clear()
    gmap = {gn: body.vertex_groups.new(name=gn) for gn in all_gnames}
    # Batch by (group_name, weight) buckets or direct per-vertex assign (only ~20.8k verts, ~12 ms).
    by_group_full = {gn: [] for gn in all_gnames}
    partial = []
    for vid, wl in enumerate(new_weights):
        if len(wl) == 1 and wl[0][1] >= 0.999:
            by_group_full[wl[0][0]].append(vid)
        else:
            for gn, w in wl:
                partial.append((gn, vid, w))
    for gn, vids in by_group_full.items():
        if vids:
            gmap[gn].add(vids, 1.0, 'REPLACE')
    for gn, vid, w in partial:
        gmap[gn].add((vid,), w, 'REPLACE')


def ensure_person_rig(rig, context=None):
    """Idempotently upgrade a person rig & body with finger bones, sculpted hands, and clean seams."""
    ctx = context or bpy.context
    body = body_of(rig)
    arm_mod = next((m for m in body.modifiers if m.type == 'ARMATURE'), None)
    if arm_mod is not None and not arm_mod.use_deform_preserve_volume:
        arm_mod.use_deform_preserve_volume = True
    if rig.get('ne_rig_ver') == 2 and body.get('ne_body_ver') == 2 and 'handR_thumb1' in rig.data.bones:
        return
    bind = bind_pose_for(rig)
    _add_finger_bones(ctx, rig, bind)
    if body.get('ne_body_ver') != 2 and not own.changed(body):
        _repair_body_mesh(rig, body, bind)
        own.stamp(body)
        body['ne_body_ver'] = 2
    rig['ne_rig_ver'] = 2


def _crate_material(name, colour, roughness):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*colour, 1.0)
    mat.roughness = roughness
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = mat.diffuse_color
    bsdf.inputs['Roughness'].default_value = roughness
    return mat


def sync_carry_box(rig, show, scene=None):
    """The wooden crate parented to `rig`. Put down, it only leaves this scene: other scenes and edits keep it."""
    box = _carry_of(rig)
    scene = scene or bpy.context.scene
    homes = [scene.collection, *scene.collection.children_recursive]
    col = next((c for c in homes if c.objects.get(rig.name) == rig), scene.collection)
    if box is not None:
        here = [c for c in homes if c.objects.get(box.name) == box]
        if not show:
            for c in here:
                c.objects.unlink(box)
            box.use_fake_user = True
        elif not here:
            col.objects.link(box)
            box.use_fake_user = False
        return box if show else None
    if not show:
        return None

    from ..solver.gait import SCALE
    # Wooden archive crate matching Walk._carry_arm dimensions: W=0.42, D=0.24, H=0.23 (*SCALE).
    W, D, H = 0.42 * SCALE, 0.24 * SCALE, 0.23 * SCALE
    parts = [
        # (cx, cy, cz, sx, sy, sz, mat_slot)
        (0.0, 0.0, -H * 0.5, W, D, H, 0),                             # main crate body
        (0.0, 0.0,  H * 0.5 - 0.022 * SCALE, W + 0.008 * SCALE, D + 0.008 * SCALE, 0.024 * SCALE, 1),  # top rim
        (0.0, 0.0, -H * 0.5, W + 0.008 * SCALE, D + 0.008 * SCALE, 0.022 * SCALE, 1),                 # bottom rim
        (-W * 0.5 - 0.005 * SCALE, 0.0, 0.036 * SCALE, 0.010 * SCALE, D * 0.78, 0.022 * SCALE, 1),   # R side handle cleat
        ( W * 0.5 + 0.005 * SCALE, 0.0, 0.036 * SCALE, 0.010 * SCALE, D * 0.78, 0.022 * SCALE, 1),   # L side handle cleat
    ]
    verts_list, faces_list, mat_slots = [], [], []
    for idx, (cx, cy, cz, sx, sy, sz, mslot) in enumerate(parts):
        v = _UNIT_BOX * (sx, sy, sz) + (cx, cy, cz)
        verts_list.append(v)
        faces_list.append(_BOX_FACES + idx * 8)
        mat_slots.extend([mslot] * 6)

    verts = np.vstack(verts_list).astype(np.float32)
    loops = np.vstack(faces_list).ravel().astype(np.int32)
    n_polys = len(loops) // 4
    mesh = bpy.data.meshes.new('CarryCrate')
    mesh.vertices.add(len(verts))
    mesh.vertices.foreach_set('co', verts.ravel())
    mesh.loops.add(len(loops))
    mesh.loops.foreach_set('vertex_index', loops)
    mesh.polygons.add(n_polys)
    mesh.polygons.foreach_set('loop_start', np.arange(0, len(loops), 4, dtype=np.int32))
    mesh.polygons.foreach_set('loop_total', np.full(n_polys, 4, dtype=np.int32))
    mesh.polygons.foreach_set('material_index', np.asarray(mat_slots, dtype=np.int32))
    mesh.polygons.foreach_set('use_smooth', np.zeros(n_polys, dtype=bool))
    mesh.materials.append(_crate_material('CrateWood', (0.36, 0.22, 0.11), 0.78))
    mesh.materials.append(_crate_material('CrateTrim', (0.21, 0.125, 0.062), 0.72))
    mesh.update(calc_edges=True)

    box = object_in(col, 'CarryCrate', mesh)
    box['ne_carry'] = True
    box.parent = rig
    box.rotation_mode = 'QUATERNION'
    return box


def person(rig, changed=None):
    """Size and colours, or only the colours of the `changed` settings. False if a colour met the user's own material."""
    v = rig.ne_person
    scale = v.height/1.72
    rig.scale = (scale,)*3
    rig.pose.bones['root'].scale.x = v.build/100  # on the bone, so that it turns with the body
    mesh = local_mesh(body_of(rig))
    # Original material order from the classic figure, including a separate sole.
    hair = [c+(0.65-c)*v.grey/100 for c in v.hair]
    done = True
    for index, (colour, names) in enumerate((
            (v.skin, {'skin'}), (hair, {'hair', 'grey'}), (v.shirt, {'shirt'}), (v.trousers, {'trousers'}),
            (None, None), (v.shoes, {'shoes'}))):
        if colour is not None and (changed is None or names & changed):
            done = surface(mesh, index, colour) and done
    return done
