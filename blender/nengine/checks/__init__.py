# SPDX-License-Identifier: MIT
"""Gait sole, limb-spin, joint-acceleration, and body-overlap checks at 120 Hz."""
from math import atan2, degrees
import numpy as np

from .geometry import world_points

TOUCH = 0.003
LIMIT_MM = 2.0
SPIN_LIMIT_DEG = 18.0
ACCEL_LIMIT_60 = 160.0
ACCEL_LIMIT_120 = 230.0
OVERLAP_LIMIT_MM = 0.5
STAND_KNEE_LIMIT_DEG = 14.0
RISER_PEN_LIMIT_MM = 2.0
STAIR_HOVER_LIMIT_MM = 8.0

LIMB_BONES = (
    'thighR', 'thighL', 'shinR', 'shinL',
    'upperR', 'upperL', 'forearmR', 'forearmL',
)
ACCEL_JOINTS = (
    'hips', 'thoracic', 'head',
    'kneeR', 'kneeL', 'ankleR', 'ankleL',
    'elbowR', 'elbowL', 'handR', 'handL',
)


def audit(hips, feet, ground=None, allow_in_place=False):
    """Inputs are at 120 Hz in engine axes. Feet are [sample, R/L, heel/ball/toe, xyz].

    Optional `ground(x, z)` returns floor height (metres) at engine `(x, z)` so stairs,
    ramps, and uneven ground are checked relative to the actual surface beneath each landmark.
    """
    hips, feet = np.asarray(hips, float), np.asarray(feet, float)
    n = len(hips)
    if hips.shape != (n, 3) or feet.shape != (n, 2, 3, 3) or n < 7:
        raise ValueError("Expected matching pelvis and shoe samples over at least seven ticks")
    if not np.isfinite(hips).all() or not np.isfinite(feet).all():
        raise ValueError("Non-finite gait sample")
    k = np.arange(n)
    p, q = np.maximum(k - 6, 0), np.minimum(k + 6, n - 1)
    speed = np.linalg.norm((hips[q] - hips[p])[:, ::2], axis=-1) * 120 / (q - p)
    cruise = speed.max()
    if ground is None:
        clearance = feet[..., 1]
    else:
        g_y = np.empty((n, 2, 3), dtype=float)
        for t_i in range(n):
            for s_i in range(2):
                for p_i in range(3):
                    fx, fy, fz = float(feet[t_i, s_i, p_i, 0]), float(feet[t_i, s_i, p_i, 1]), float(feet[t_i, s_i, p_i, 2])
                    try:
                        g_y[t_i, s_i, p_i] = float(ground(fx, fz, fy))
                    except TypeError:
                        g_y[t_i, s_i, p_i] = float(ground(fx, fz))
        clearance = feet[..., 1] - g_y
    down = clearance < TOUCH
    strides = 0
    for on in down.any(axis=2).T:
        strikes = np.flatnonzero(on[1:] & ~on[:-1]) + 1
        for a, b in zip(strikes, strikes[1:]):
            # Mean stride speed accommodates natural human double-peak surge & curved slowing.
            if b - a >= 24 and (allow_in_place or speed[a:b].mean() >= 0.45 * cruise):
                strides += 1
        if allow_in_place and strides == 0 and len(strikes) >= 1:
            # Pure short turn on the spot may take 1 step per foot (2 alternating steps total).
            strides += len(strikes)
    # Seven contacts from k-4 through k+2, then compare k against k-2.
    held = np.lib.stride_tricks.sliding_window_view(down, 7, axis=0).all(axis=-1)
    movement = np.linalg.norm((feet[4:-2] - feet[2:-4])[..., ::2], axis=-1)
    slip = float(movement[held].max(initial=0) * 1000)
    depth = float(max(0.0, -clearance.min()) * 1000)
    codes = []
    if not strides or (not allow_in_place and cruise < 0.05):
        codes.append("ZERO_GAIT_COVERAGE")
    if slip > LIMIT_MM:
        codes.append("GAIT_SLIP")
    if depth > LIMIT_MM:
        codes.append("GAIT_SOLE_DEPTH")
    return dict(slip=slip, soleDepth=depth, strides=strides, codes=codes)


def _twist_y_deg(r_a, r_b):
    """Exact signed twist angle (degrees) around local Y between two 3x3 rotation frames."""
    rel = r_a.T @ r_b
    return abs(degrees(atan2(float(rel[0, 2] - rel[2, 0]), float(rel[0, 0] + rel[2, 2]))))


def limb_spin(rotations, limit_deg=SPIN_LIMIT_DEG):
    """Check axial limb spin on every 60 Hz frame and every 120 Hz midpoint.

    `rotations` maps bone name -> array of shape (N, 3, 3) sampled at 120 Hz, with column 1
    aligned to the bone's long axis.
    """
    worst60 = (0.0, None)
    worst120 = (0.0, None)
    for name, mats in rotations.items():
        arr = np.asarray(mats, float)
        if arr.ndim != 3 or arr.shape[1:] != (3, 3) or len(arr) < 3:
            continue
        if not np.isfinite(arr).all():
            raise ValueError(f"Non-finite rotation on {name}")
        for k in range(len(arr) - 1):
            ang = _twist_y_deg(arr[k], arr[k + 1])
            if ang > worst120[0]:
                worst120 = (ang, (round(1 + k / 2.0, 2), name))
        for k in range(0, len(arr) - 2, 2):
            ang = _twist_y_deg(arr[k], arr[k + 2])
            if ang > worst60[0]:
                worst60 = (ang, (1 + k // 2, name))
    bad = worst60[0] > limit_deg or worst120[0] > limit_deg * 0.65
    peak = max(worst60[0], worst120[0])
    detail = worst60[1] if worst60[0] >= worst120[0] else worst120[1]
    return dict(
        limbSpin=round(peak, 2),
        limbSpin60=round(worst60[0], 2),
        limbSpin120=round(worst120[0], 2),
        limbSpinDetail=list(detail) if detail else None,
        codes=["LIMB_SPIN"] if bad else [],
    )


def joint_acceleration(positions, limit_60=ACCEL_LIMIT_60, limit_120=ACCEL_LIMIT_120):
    """Check peak joint linear acceleration on every 60 Hz frame and every 120 Hz midpoint.

    `positions` maps joint name -> array of shape (N, 3) sampled at 120 Hz in metres.
    """
    worst60 = (0.0, None)
    worst120 = (0.0, None)
    for name, pts in positions.items():
        arr = np.asarray(pts, float)
        if arr.ndim != 2 or arr.shape[1] != 3 or len(arr) < 5:
            continue
        if not np.isfinite(arr).all():
            raise ValueError(f"Non-finite position on {name}")
        acc120 = np.linalg.norm((arr[2:] - 2.0 * arr[1:-1] + arr[:-2]) * (120.0 ** 2), axis=-1)
        idx120 = int(acc120.argmax())
        val120 = float(acc120[idx120])
        if val120 > worst120[0]:
            worst120 = (val120, (round(1 + (idx120 + 1) / 2.0, 2), name))
        p60 = arr[::2]
        if len(p60) >= 3:
            acc60 = np.linalg.norm((p60[2:] - 2.0 * p60[1:-1] + p60[:-2]) * (60.0 ** 2), axis=-1)
            idx60 = int(acc60.argmax())
            val60 = float(acc60[idx60])
            if val60 > worst60[0]:
                worst60 = (val60, (1 + idx60 + 1, name))
    bad = worst60[0] > limit_60 or worst120[0] > limit_120
    detail = worst120[1] if worst120[0] > limit_120 else worst60[1]
    return dict(
        jointAccel60=round(worst60[0], 1),
        jointAccel120=round(worst120[0], 1),
        jointAccelDetail=list(detail) if detail else None,
        codes=["JOINT_JERK"] if bad else [],
    )


def _part_topology(body):
    """Pre-compute mesh polygon groups and local vertex-reindexed topology per anatomical part."""
    me = body.data
    names = [g.name for g in body.vertex_groups]
    own = [max(v.groups, key=lambda g: g.weight).group if v.groups else -1 for v in me.vertices]
    polys_by_name = {}
    verts_by_name = {}
    for p in me.polygons:
        gidx = own[p.vertices[0]]
        if gidx < 0:
            continue
        gname = names[gidx]
        v_ids = tuple(p.vertices)
        polys_by_name.setdefault(gname, []).append(v_ids)
        verts_by_name.setdefault(gname, set()).update(v_ids)

    # Group finger sub-bones cleanly into handR / handL buckets for fast pair testing.
    bucket_polys = {}
    bucket_verts = {}
    for gname, plist in polys_by_name.items():
        if gname.startswith('handR'):
            b = 'handR'
        elif gname.startswith('handL'):
            b = 'handL'
        else:
            b = gname
        bucket_polys.setdefault(b, []).extend(plist)
        bucket_verts.setdefault(b, set()).update(verts_by_name[gname])
    bucket_vidx = {}
    bucket_local_polys = {}
    for b, vs in bucket_verts.items():
        vidx = np.array(sorted(vs), dtype=np.int32)
        remap = {int(g): i for i, g in enumerate(vidx)}
        bucket_vidx[b] = vidx
        bucket_local_polys[b] = [tuple(remap[vid] for vid in poly) for poly in bucket_polys[b]]
    return bucket_local_polys, bucket_vidx


def _collision_pairs(buckets):
    """Non-adjacent body part pairs tested for interpenetration on every frame & midpoint."""
    arm_r = [b for b in ('handR', 'wristR', 'forearmR', 'elbowR') if b in buckets]
    arm_l = [b for b in ('handL', 'wristL', 'forearmL', 'elbowL') if b in buckets]
    trunk = [b for b in ('hips', 'lumbar', 'thoracic', 'hipR', 'hipL') if b in buckets]
    leg_r = [b for b in ('thighR', 'kneeR', 'shinR') if b in buckets]
    leg_l = [b for b in ('thighL', 'kneeL', 'shinL') if b in buckets]
    pairs = []
    # 1. Right and left arms/hands vs trunk and both legs
    for a in arm_r + arm_l:
        for r in trunk + leg_r + leg_l:
            pairs.append((a, r))
    # 2. Right arm/hand vs left arm/hand
    for a in arm_r:
        for b in arm_l:
            pairs.append((a, b))
    # 3. Right leg vs left leg (excluding hip sockets adjacent at pelvis)
    for a in leg_r:
        for b in leg_l:
            pairs.append((a, b))
    # 4. Within-leg deep knee crease self-fold, excluding the shared joint.
    for s in ('R', 'L'):
        if 'thigh' + s in buckets and 'shin' + s in buckets:
            pairs.append(('thigh' + s, 'shin' + s))
            pairs.append(('shin' + s, 'thigh' + s))
    return pairs


def _check_frame_overlap(co_np, bucket_local_polys, bucket_vidx, pairs, mins, maxs, frame_label, worst,
                         knee_pos=None):
    """Test active AABB-overlapping part pairs via local-vertex BVH + ray parity."""
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree

    ray_dirs = (
        Vector((0.31, 0.77, 0.55)).normalized(),
        Vector((-0.73, 0.29, 0.62)).normalized(),
        Vector((0.41, -0.63, -0.66)).normalized(),
    )
    trees = {}
    eps = 0.001
    for a, b in pairs:
        # Filter candidate vertices of `a` lying inside `b`'s tight AABB.
        idx_a = bucket_vidx[a]
        pts_a = co_np[idx_a]
        lo, hi = mins[b] - eps, maxs[b] + eps
        mask = ((pts_a[:, 0] >= lo[0]) & (pts_a[:, 0] <= hi[0]) &
                (pts_a[:, 1] >= lo[1]) & (pts_a[:, 1] <= hi[1]) &
                (pts_a[:, 2] >= lo[2]) & (pts_a[:, 2] <= hi[2]))
        cand_pts = pts_a[mask]
        if len(cand_pts) == 0:
            continue
        # Cull the shared knee sleeve in one pass, before building either tree.
        same_leg = (a[:-1], b[:-1]) in (('thigh', 'shin'), ('shin', 'thigh')) and a[-1] == b[-1]
        kpt = knee_pos.get(a[-1]) if (same_leg and knee_pos is not None) else None
        if kpt is not None:
            rel = cand_pts - kpt
            cand_pts = cand_pts[np.einsum('ij,ij->i', rel, rel) >= 0.105 ** 2]
            if not len(cand_pts):
                continue
        tree = trees.get(b)
        if tree is None:
            local_verts = [Vector(p) for p in co_np[bucket_vidx[b]].tolist()]
            tree = BVHTree.FromPolygons(local_verts, bucket_local_polys[b])
            trees[b] = tree
        for p_arr in cand_pts.tolist():
            pt = Vector(p_arr)
            hit = tree.find_nearest(pt, 0.08)
            if hit[0] is None:
                continue
            depth = -(pt - hit[0]).dot(hit[1]) * 1000.0
            if depth > worst[0]:
                # Confirm interiority by 3-ray majority odd parity to reject open-rim grazing.
                inside_votes = 0
                for ray_dir in ray_dirs:
                    origin, hits = pt.copy(), 0
                    while hits < 16:
                        h = tree.ray_cast(origin, ray_dir)
                        if h[0] is None:
                            break
                        hits += 1
                        origin = h[0] + ray_dir * 1e-5
                    if hits % 2 == 1:
                        inside_votes += 1
                if inside_votes >= 2:
                    worst = (depth, (frame_label, a, b))
    return worst


def standing_knees(hip_pos, knee_pos, ankle_pos, hips, limit_deg=STAND_KNEE_LIMIT_DEG):
    """Check knee flexion (degrees) during quiet standing at start and end of a walk or turn."""
    hips = np.asarray(hips, float)
    n = len(hips)
    p = np.maximum(np.arange(n) - 6, 0)
    q = np.minimum(np.arange(n) + 6, n - 1)
    speed = np.linalg.norm((hips[q] - hips[p])[:, :2], axis=-1) * 120.0 / np.maximum(q - p, 1)
    # Inspect quiet standing ticks near start and end (always checking tick 0 and tick -1)
    start_ticks = [0] + [k for k in range(1, min(16, n)) if speed[k] < 0.05]
    end_ticks = [n - 1] + [k for k in range(max(0, n - 16), n - 1) if speed[k] < 0.05]

    def _flex_deg(side, idx):
        u = knee_pos[side][idx] - hip_pos[side][idx]
        v = ankle_pos[side][idx] - knee_pos[side][idx]
        nu = float(np.linalg.norm(u))
        nv = float(np.linalg.norm(v))
        c = float(np.clip(np.dot(u, v) / max(nu * nv, 1e-9), -1.0, 1.0))
        return float(np.degrees(np.arccos(c)))

    start_max = max(_flex_deg(s, k) for s in ('R', 'L') for k in start_ticks)
    end_max = max(_flex_deg(s, k) for s in ('R', 'L') for k in end_ticks)
    worst = max(start_max, end_max)
    codes = ['STAND_KNEE'] if (limit_deg is not None and worst > limit_deg) else []
    return dict(
        standingKnee=round(worst, 1),
        standingKneeStart=round(start_max, 1),
        standingKneeEnd=round(end_max, 1),
        codes=codes,
    )


def terrain_foot_checks(feet_world, ground_bvh, riser_limit_mm=RISER_PEN_LIMIT_MM,
                        hover_limit_mm=STAIR_HOVER_LIMIT_MM):
    """Check toe-through-riser penetration and unsupported tread hover on every 120 Hz tick.

    `feet_world` has shape `(N, 2, 3, 3)` in Blender world space: `[tick, R/L, heel/ball/toe, xyz]`.
    """
    from mathutils import Vector

    if ground_bvh is None:
        return dict(riserPenetration=0.0, treadHover=0.0, codes=[])
    n = len(feet_world)
    down = Vector((0.0, 0.0, -1.0))
    worst_riser = 0.0
    worst_hover = 0.0

    for k in range(n):
        for s in range(2):
            heel = Vector(feet_world[k, s, 0].tolist())
            ball = Vector(feet_world[k, s, 1].tolist())
            toe = Vector(feet_world[k, s, 2].tolist())

            # 1. Toe-through-riser: cast horizontal ray from heel/midsole -> toe at +18 mm above sole
            # If the ray hits a steep vertical riser face (|nz| < 0.35) before the toe tip, toe pokes inside riser!
            seg = toe - heel
            seg_len = seg.length
            if seg_len > 0.05:
                d_dir = seg / seg_len
                orig = heel + Vector((0.0, 0.0, 0.018))
                hit = ground_bvh.ray_cast(orig, d_dir, seg_len)
                if hit[0] is not None and abs(float(hit[1].z)) < 0.35:
                    pen_mm = max(0.0, (seg_len - float(hit[3])) * 1000.0)
                    if pen_mm > worst_riser:
                        worst_riser = pen_mm

            # 2. Tread hover during flat planted mid-stance: when the shoe is level on a horizontal tread
            # (`nz > 0.996`, slope < 5 deg) OR parallel to a sloped ramp (`|c_h - c_b| < 5 mm`) and
            # touches the ground, ensure continuous surface support beneath BOTH ball and midsole.
            h_hit = ground_bvh.ray_cast(heel + Vector((0.0, 0.0, 0.12)), down, 0.60)
            b_hit = ground_bvh.ray_cast(ball + Vector((0.0, 0.0, 0.12)), down, 0.60)
            if h_hit[0] is not None and b_hit[0] is not None:
                c_h = (heel.z - float(h_hit[0].z)) * 1000.0
                c_b = (ball.z - float(b_hit[0].z)) * 1000.0
                on_flat_tread = (abs(heel.z - ball.z) < 0.005
                                 and abs(float(h_hit[1].z)) > 0.996 and abs(float(b_hit[1].z)) > 0.996)
                flat_on_slope = (abs(c_h - c_b) < 4.0 and max(c_h, c_b) < 4.5)
                if (on_flat_tread or flat_on_slope) and min(c_h, c_b) < 3.0:
                    mid = heel.lerp(ball, 0.35)
                    m_hit = ground_bvh.ray_cast(mid + Vector((0.0, 0.0, 0.12)), down, 0.60)
                    c_m = (mid.z - float(m_hit[0].z)) * 1000.0 if m_hit[0] is not None else 999.0
                    # If both heel and ball are firmly grounded (< 4.5 mm), a small arch gap under
                    # the midsole is natural bridging across a concave uneven dip, not stair hover.
                    both_grounded = (c_h < 4.5 and c_b < 4.5)
                    hov = max(c_b, 0.0 if (both_grounded and c_m < 18.0) else c_m)
                    if hov > worst_hover:
                        worst_hover = hov

    codes = []
    if worst_riser > riser_limit_mm:
        codes.append('RISER_PENETRATION')
    if worst_hover > hover_limit_mm:
        codes.append('STAIR_HOVER')
    return dict(
        riserPenetration=round(worst_riser, 2),
        treadHover=round(worst_hover, 2),
        codes=codes,
    )


def check_walk(context, rig, body, overlap_limit_mm=OVERLAP_LIMIT_MM, frames=None, ground=None,
               ground_bvh=None, allow_in_place=False, stand_knee_limit_deg=STAND_KNEE_LIMIT_DEG):
    """Run all four 120 Hz checks (soles, limb spin, joint acceleration, self-intersection) in one pass."""
    from mathutils import Vector
    from ..scene.rig import C

    scene = context.scene
    f_start, f_end = frames or (scene.frame_start, scene.frame_end)
    step = scene.render.fps / scene.render.fps_base / 120
    n_ticks = round((f_end - f_start) / step) + 1
    now = scene.frame_current, scene.frame_subframe
    start = getattr(rig, 'ne_start', None)
    floor = start.matrix_world.translation.z if start else 0.0
    hips = np.empty((n_ticks, 3), dtype=float)
    feet = np.empty((n_ticks, 6, 3), dtype=float)
    limb_rots = {name: np.empty((n_ticks, 3, 3), dtype=float)
                 for name in LIMB_BONES if name in rig.pose.bones}
    joint_pos = {name: np.empty((n_ticks, 3), dtype=float)
                 for name in ACCEL_JOINTS if name in rig.pose.bones}
    hip_pos = {s: np.empty((n_ticks, 3), dtype=float)
               for s in ('R', 'L') if ('hip' + s) in rig.pose.bones}

    bucket_local_polys, bucket_vidx = _part_topology(body)
    pairs = _collision_pairs(bucket_local_polys)
    n_verts = len(body.data.vertices)
    buf = np.empty(n_verts * 3, dtype=np.float32)
    worst_overlap = (0.0, None)

    try:
        for k in range(n_ticks):
            frame, sub = divmod(f_start + k * step, 1)
            scene.frame_set(int(frame), subframe=sub)
            graph = context.evaluated_depsgraph_get()
            ev_rig = rig.evaluated_get(graph)
            ev_body = body.evaluated_get(graph)
            me = ev_body.data

            # Vectorized world vertex coordinates
            me.vertices.foreach_get('co', buf)
            M_b = np.array(ev_body.matrix_world, dtype=float)
            co_np = world_points(buf.reshape(n_verts, 3), M_b)
            feet[k] = co_np[n_verts - 6:]

            # Rig world joint heads and bone rotation frames
            M_r = ev_rig.matrix_world
            M_r3 = np.array(M_r.to_3x3(), dtype=float)
            pbones = ev_rig.pose.bones
            hips[k] = np.array(M_r @ pbones['hips'].head, dtype=float)
            for name, arr in joint_pos.items():
                arr[k] = np.array(M_r @ pbones[name].head, dtype=float)
            for s, arr in hip_pos.items():
                arr[k] = np.array(M_r @ pbones['hip' + s].head, dtype=float)
            for name, arr in limb_rots.items():
                rm = M_r3 @ np.array(pbones[name].matrix.to_3x3(), dtype=float)
                # Orthonormalize columns in case rig has non-uniform build X scale.
                col_n = np.linalg.norm(rm, axis=0)
                rm = rm / np.where(col_n > 1e-9, col_n, 1.0)
                arr[k] = rm

            # 120 Hz body-part self-intersection check (fast AABB-filtered local-vertex BVH)
            mins = {b: co_np[idx].min(axis=0) for b, idx in bucket_vidx.items()}
            maxs = {b: co_np[idx].max(axis=0) for b, idx in bucket_vidx.items()}
            eps = 0.001
            active = [
                (a, b) for a, b in pairs
                if not (maxs[a][0] + eps < mins[b][0] or mins[a][0] - eps > maxs[b][0] or
                        maxs[a][1] + eps < mins[b][1] or mins[a][1] - eps > maxs[b][1] or
                        maxs[a][2] + eps < mins[b][2] or mins[a][2] - eps > maxs[b][2])
            ]
            if active:
                kn_k = {
                    s: joint_pos['knee' + s][k]
                    for s in ('R', 'L') if ('knee' + s) in joint_pos
                }
                worst_overlap = _check_frame_overlap(
                    co_np, bucket_local_polys, bucket_vidx, active, mins, maxs,
                    round(frame + sub, 2), worst_overlap, knee_pos=kn_k,
                )
    finally:
        scene.frame_set(now[0], subframe=now[1])
    if ground is None:
        feet[..., 2] -= floor

    gait_rep = audit(hips @ C, feet.reshape(-1, 2, 3, 3) @ C, ground=ground, allow_in_place=allow_in_place)
    terr_rep = terrain_foot_checks(feet.reshape(-1, 2, 3, 3), ground_bvh)
    spin_rep = limb_spin(limb_rots)
    accel_rep = joint_acceleration(joint_pos)
    overlap_codes = ["SELF_INTERSECTION"] if worst_overlap[0] > overlap_limit_mm else []
    if len(hip_pos) == 2 and 'kneeR' in joint_pos and 'kneeL' in joint_pos and 'ankleR' in joint_pos and 'ankleL' in joint_pos:
        sk_rep = standing_knees(
            hip_pos,
            {'R': joint_pos['kneeR'], 'L': joint_pos['kneeL']},
            {'R': joint_pos['ankleR'], 'L': joint_pos['ankleL']},
            hips,
            limit_deg=stand_knee_limit_deg,
        )
    else:
        sk_rep = dict(standingKnee=0.0, standingKneeStart=0.0, standingKneeEnd=0.0, codes=[])

    def played(detail):  # the reports count at 60 fps from frame 1
        return detail and [round(f_start + (detail[0] - 1) * 2 * step, 2), detail[1]]

    codes = list(gait_rep['codes']) + terr_rep['codes'] + spin_rep['codes'] + accel_rep['codes'] + overlap_codes + sk_rep['codes']
    return dict(
        slip=round(gait_rep['slip'], 3),
        soleDepth=round(gait_rep['soleDepth'], 3),
        strides=gait_rep['strides'],
        riserPenetration=terr_rep['riserPenetration'],
        treadHover=terr_rep['treadHover'],
        limbSpin=spin_rep['limbSpin'],
        limbSpinDetail=played(spin_rep['limbSpinDetail']),
        jointAccel60=accel_rep['jointAccel60'],
        jointAccel120=accel_rep['jointAccel120'],
        jointAccelDetail=played(accel_rep['jointAccelDetail']),
        selfIntersect=round(worst_overlap[0], 4),
        selfIntersectDetail=list(worst_overlap[1]) if worst_overlap[1] else None,
        standingKnee=sk_rep['standingKnee'],
        standingKneeStart=sk_rep['standingKneeStart'],
        standingKneeEnd=sk_rep['standingKneeEnd'],
        codes=codes,
    )
