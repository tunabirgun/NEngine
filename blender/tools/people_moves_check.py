# SPDX-License-Identifier: GPL-3.0-or-later
"""Full-rate skeletal movement check on rigged figures in a Blender scene.

Usage:
  blender --background MASTER.blend --python tools/people_moves_check.py -- \\
      [--start 1] [--end 240] [--floor-z 0.0] [--out moves.json] [--look-out look.json]

Reads animated GNM/humanoid armatures across the frame range and enforces calibrated joint and
contact limits: per-bone turn <= 25 deg/frame (each bone kind checked separately so a hand never
hides a forearm), chest-local elbow jump <= 9 cm, knee snap <= 32 deg/frame (walking) / 40 deg/frame
(running), knee jerk <= 34 deg/frame^2, foot slide <= 15 mm, glide <= 40 mm, sink/float <= 10 mm,
hips jump <= 20 mm, limb self-clearance and freeze detection.
"""
import argparse
import json
import sys
import time
from pathlib import Path

import bpy
import numpy as np
from numpy.linalg import norm

BLENDER_ROOT = Path(__file__).resolve().parents[1]
if str(BLENDER_ROOT) not in sys.path:
    sys.path.insert(0, str(BLENDER_ROOT))

from nengine.solver.footplant import shoe_points
from nengine.solver.rig import DEFAULT_ENVELOPE as ENV, _trunk_radii

SIDES = (('R', 'right_', -1), ('L', 'left_', 1))
JOINT_MAP = {
    'hips': ('hips', (0.0, 0.9085, 0.0232)),
    'lumbar': ('spine_1', (0.0, 0.9086, 0.0263)),
    'thoracic': ('spine_3', (0.0, 1.1191, 0.0278)),
    'head': ('head', None),
}
for _S, _s, _x in SIDES:
    JOINT_MAP.update({
        'thigh' + _S: (_s + 'leg', (_x * 0.092, 0.9082, 0.0233)),
        'shin' + _S: (_s + 'knee', (_x * 0.1324, 0.4910, -0.0092)),
        'ankle' + _S: (_s + 'foot', None),
        'toe' + _S: (_s + 'toe_base', None),
        'upper' + _S: (_s + 'arm', None),
        'forearm' + _S: (_s + 'elbow', None),
        'hand' + _S: (_s + 'hand', None),
    })

BONES = list(JOINT_MAP)
BONE_IDX = {b: i for i, b in enumerate(BONES)}
Y_UP = np.array(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1.0)))
TURN_FIX = {b: np.eye(3) for b in BONES}
for _S, _, _x in SIDES:
    TURN_FIX['ankle' + _S] = TURN_FIX['toe' + _S] = np.array((
        (0.9917, 0.0, _x * 0.1284),
        (0.0, 1.0, 0.0),
        (-_x * 0.1284, 0.0, 0.9917),
    ))
    TURN_FIX['hand' + _S] = np.array((
        (-0.038, _x * 0.727, _x * 0.686),
        (-_x * 0.507, 0.577, -0.640),
        (-_x * 0.861, -0.372, 0.347),
    ))

# Calibrated movement limits.
KNEE_SNAP = (32.0, 40.0)   # deg/frame (walk, run)
KNEE_JERK = 34.0           # deg/frame^2
FOREARM_TURN = 25.0        # deg/frame per bone kind
ELBOW_JUMP = 0.09          # metres (chest-local 2nd difference)
SLIDE_LIMIT = 0.015        # metres
GLIDE_LIMIT = 0.040        # metres
HIPS_JUMP = 0.020          # metres


def _seg_dist(p, q, r, s):
    d1, d2, r0 = q - p, s - r, p - r
    a = (d1 * d1).sum(-1)
    e = (d2 * d2).sum(-1)
    f = (d2 * r0).sum(-1)
    c = (d1 * r0).sum(-1)
    b = (d1 * d2).sum(-1)
    den = a * e - b * b
    u = np.clip(np.where(den > 1e-9, (b * f - c * e) / np.maximum(den, 1e-9), 0.0), 0.0, 1.0)
    v = (b * u + f) / np.maximum(e, 1e-9)
    v2 = np.clip(v, 0.0, 1.0)
    u = np.where(v == v2, u, np.clip((b * v2 - c) / np.maximum(a, 1e-9), 0.0, 1.0))
    return norm(p + d1 * u[..., None] - r - d2 * v2[..., None], axis=-1)


def _turn_deg(R):
    if len(R) < 2:
        return np.zeros((0, R.shape[1]), float)
    return np.degrees(np.arccos(np.clip((np.einsum('nbij,nbij->nb', R[1:], R[:-1]) - 1.0) / 2.0, -1.0, 1.0)))


def judge_skeleton(matrices, frames, *, scale=1.0, floor_offset=0.0, fps=24.0, floor=None):
    """Evaluate movement faults on `(N, len(BONES), 3, 4)` Y-up joint matrices."""
    M = np.asarray(matrices, float)
    n_frames = len(M)
    P, R = M[..., 3], M[..., :3]
    pos = lambda b: P[:, BONE_IDX[b]]
    faults = {}

    def hit(key, at, size, least=0.0):
        if size > max(least, faults.get(key, (0.0,))[0]):
            faults[key] = (round(float(size), 3), int(frames[min(int(at), n_frames - 1)]))

    up = R[:, 0, :, 1]
    thigh_up = np.median([
        [((pos('thigh' + s) - pos('shin' + s)) * up).sum(1)
          / np.maximum(norm(pos('thigh' + s) - pos('shin' + s), axis=1), 1e-9)]
        for s in 'RL'
    ])
    sits = bool(thigh_up < 0.6)
    low = {}
    rate = []
    known = np.ones(n_frames, bool)
    v_hip = norm(np.diff(pos('hips'), axis=0), axis=1) * scale * fps if n_frames >= 2 else np.zeros(0, float)
    running = bool(len(v_hip) and float(np.median(v_hip)) > 2.0)

    for side in 'RL':
        S = np.array([
            shoe_points(np.vstack((a, (0, 0, 0, 1))), np.vstack((b, (0, 0, 0, 1))), side)
            for a, b in zip(M[:, BONE_IDX['ankle' + side]], M[:, BONE_IDX['toe' + side]])
        ]) * scale
        ground = np.asarray(floor(S[..., 0], S[..., 2]), float) if floor is not None else 0.0
        h = S[..., 1] + float(floor_offset) - ground
        known &= ~np.isnan(h).any(1)
        low[side] = np.nanmin(np.c_[h, np.full(len(h), 9.0)], 1)
        if not sits:
            for m_idx in (0, 1):
                go = np.r_[norm(np.diff(S[:, m_idx][:, (0, 2)], axis=0), axis=1), 0.0]
                on = (h[:, m_idx] < 0.012) & (go < 0.02)
                edges = np.flatnonzero(np.diff(np.r_[0, on, 0]))
                for a, b in edges.reshape(-1, 2):
                    if b - a > 4:
                        x = S[a:b, m_idx][:, (0, 2)]
                        mid = x[1:-1]
                        hit('slide', a + 1, float(norm(mid - np.median(mid, 0), axis=1).max()), SLIDE_LIMIT)
            step = np.concatenate((norm(np.diff(S[..., (0, 2)], axis=0), axis=2), np.zeros((1, S.shape[1]))))
            rate.append(np.where(h < 0.02, step, 9.0).min(1))
            hit('sink', int(low[side].argmin()), float(-low[side].min()), 0.01)

        a_pt, k_pt, e_pt = pos('thigh' + side), pos('shin' + side), pos('ankle' + side)
        u, w = k_pt - a_pt, e_pt - k_pt
        flex = np.degrees(np.arccos(np.clip(
            (u * w).sum(1) / np.maximum(norm(u, axis=1) * norm(w, axis=1), 1e-9), -1.0, 1.0
        )))
        l_vec = (e_pt - a_pt) / np.maximum(norm(e_pt - a_pt, axis=1), 1e-9)[:, None]
        bow = (k_pt - a_pt) - l_vec * ((k_pt - a_pt) * l_vec).sum(1)[:, None]
        fwd = R[:, BONE_IDX['hips'], :, 2] + R[:, BONE_IDX['ankle' + side], :, 2]
        wrong = np.where(flex > 12.0, -(bow * fwd).sum(1), 0.0)
        hit('knee backwards', int(wrong.argmax()), float(wrong.max()), 0.01)
        hit('knee too bent', int(flex.argmax()), float(flex.max()), 158.0)
        if n_frames >= 2:
            df = np.abs(np.diff(flex))
            hit('knee snap', int(df.argmax()), float(df.max()), KNEE_SNAP[int(running)])
        if n_frames >= 3:
            dd = np.abs(np.diff(flex, 2))
            hit('knee jerk', int(dd.argmax()) + 1, float(dd.max()), KNEE_JERK)

        t_vec = np.einsum('nji,nj->ni', R[:, BONE_IDX['hips']], u / np.maximum(norm(u, axis=1), 1e-9)[:, None])
        bend = np.degrees(np.arctan2(t_vec[:, 2], -t_vec[:, 1]))
        out = np.degrees(np.arcsin(np.clip(t_vec[:, 0] * (1 if side == 'L' else -1), -1.0, 1.0)))
        if bend.max() > 128.0 or bend.min() < -38.0:
            hit('hip range', int(np.abs(bend).argmax()), float(np.abs(bend).max()))
        if out.max() > 58.0 or out.min() < -38.0:
            hit('hip sideways', int(np.abs(out).argmax()), float(np.abs(out).max()))

        w_pos, el = pos('hand' + side), pos('forearm' + side)
        palm = w_pos + np.einsum('nij,j->ni', R[:, BONE_IDX['hand' + side]], (0.0, 0.0, 0.08))
        for x_pts, r_part in ((palm, 0.018), (w_pos, 0.028), (0.5 * (w_pos + el), 0.038)):
            for bone in ('hips', 'lumbar', 'thoracic'):
                q = np.einsum('nji,nj->ni', R[:, BONE_IDX[bone]], x_pts - pos(bone))
                rad = np.array([_trunk_radii(bone, float(v), ENV) for v in q[:, 1]])
                ok = (q[:, 1] > rad[:, 2]) & (q[:, 1] < rad[:, 3])
                ray = np.sqrt((q[:, 0] / (rad[:, 0] * 0.92)) ** 2 + (q[:, 2] / (rad[:, 1] * 0.92)) ** 2)
                d = np.where(ok, np.hypot(q[:, 0], q[:, 2]) * (1.0 / np.maximum(ray, 1e-3) - 1.0) + r_part * 0.8, -1.0)
                hit('arm in trunk', int(d.argmax()), float(d.max()), 0.02)
        for o_side in 'RL':
            ta, tk = pos('thigh' + o_side), pos('shin' + o_side)
            tc = ta + 0.25 * (tk - ta)
            d = np.maximum(0.068 + 0.03 - _seg_dist(w_pos, el, tc, tk),
                           0.066 + 0.016 - _seg_dist(w_pos, palm, tc, tk))
            hit('arm in thigh', int(d.argmax()), float(d.max()), 0.02)

    known_pad = np.convolve(~known, np.ones(min(9, n_frames)), 'same') < 0.5
    if not sits and not running and rate:
        g_rate = np.min(rate, 0)
        g_rate = np.where((g_rate < 9.0) & (g_rate > 0.008) & known_pad, g_rate, 0.0)
        c_glide = np.cumsum(g_rate)
        c_glide = c_glide - np.maximum.accumulate(np.where(g_rate == 0.0, c_glide, 0.0))
        hit('glide', int(c_glide.argmax()), float(c_glide.max()), GLIDE_LIMIT)
        d_flt = np.minimum(low['R'], low['L'])
        d_flt = np.where(known_pad & (d_flt < 8.0), d_flt, 0.0)
        hit('float', int(d_flt.argmax()), float(d_flt.max()), 0.01)

    tR, tL = pos('thighR'), pos('thighL')
    kR, kL, eR, eL = pos('shinR'), pos('shinL'), pos('ankleR'), pos('ankleL')
    d_leg = np.max([
        0.120 - _seg_dist(tR + 0.5 * (kR - tR), kR, tL + 0.5 * (kL - tL), kL),
        0.110 - _seg_dist(tR + 0.55 * (kR - tR), kR, kL, eL),
        0.110 - _seg_dist(tL + 0.55 * (kL - tL), kL, kR, eR),
        0.090 - _seg_dist(kR, eR, kL, eL),
    ], axis=0)
    hit('legs in each other', int(d_leg.argmax()), float(d_leg.max()), 0.015)

    if n_frames >= 3:
        for side in 'RL':
            q_el = np.einsum('nji,nj->ni', R[:, BONE_IDX['thoracic']], pos('forearm' + side) - pos('thoracic'))
            d_el = norm(np.diff(q_el, 2, axis=0), axis=1)
            hit('elbow jump ' + side, int(d_el.argmax()) + 1, float(d_el.max()), ELBOW_JUMP)

    T = _turn_deg(R)
    if len(T):
        for kind_name in dict.fromkeys(b[:-1] if b[-1] in 'RL' else b for b in BONES):
            cols = [i for i, b in enumerate(BONES) if (b[:-1] if b[-1] in 'RL' else b) == kind_name]
            sub = T[:, cols]
            idx = np.unravel_index(int(sub.argmax()), sub.shape)
            hit('turn ' + BONES[cols[idx[1]]], idx[0], float(sub[idx]), FOREARM_TURN)

    if n_frames >= 3:
        dv = norm(np.diff(pos('hips'), 2, axis=0), axis=1) * scale
        hit('hips jump', int(dv.argmax()) + 1, float(dv.max()), HIPS_JUMP)

    look = P[:, [BONE_IDX[x] for x in ('hips', 'head', 'handR', 'handL', 'ankleR', 'ankleL')]] * scale
    win = int(round(3.0 * fps))
    if len(look) > win:
        still = min(
            (float(np.ptp(look[i:i + win], 0).max()), i)
            for i in range(0, len(look) - win, max(1, int(fps // 2)))
        )
        if still[0] < 0.008:
            faults['frozen'] = (round(still[0], 3), int(frames[still[1]]))
    return faults, sits


def _body_child(rig):
    return next((c for c in rig.children if c.type == 'MESH'), None)


def run_people_moves_check(scene, *, start=None, end=None, floor_z=0.0, floor=None):
    """Sample all GNM-rigged actors in `scene` and run `judge_skeleton` on each."""
    t0 = time.time()
    f0 = int(scene.frame_start if start is None else start)
    f1 = int(scene.frame_end if end is None else end)
    fps = float(scene.render.fps / max(scene.render.fps_base, 1e-6))
    rigs = sorted(
        (o for o in scene.objects
         if o.type == 'ARMATURE' and 'left_knee' in o.data.bones and 'hips' in o.data.bones
         and _body_child(o) is not None),
        key=lambda o: o.name,
    )
    rest = {}
    for rig in rigs:
        rows = []
        for g_name, at in JOINT_MAP.values():
            bone_name = g_name if g_name in rig.data.bones else 'spine_2'
            b = rig.data.bones[bone_name]
            pt = at if at is not None else tuple((Y_UP.T @ np.array(b.matrix_local, float))[:3, 3])
            rows.append((b.matrix_local.inverted(), bone_name, pt))
        rest[rig.name] = rows

    n_total = f1 - f0 + 1
    W = {rig.name: np.empty((n_total, len(BONES), 4, 4), 'f4') for rig in rigs}
    vis = {rig.name: np.zeros(n_total, bool) for rig in rigs}
    bodies = {rig.name: _body_child(rig) for rig in rigs}
    saved_frame = scene.frame_current
    try:
        for i, frame in enumerate(range(f0, f1 + 1)):
            scene.frame_set(frame)
            dg = bpy.context.evaluated_depsgraph_get()
            for rig in rigs:
                body = bodies[rig.name]
                if body.hide_render or rig.hide_render:
                    continue
                vis[rig.name][i] = True
                pb = rig.evaluated_get(dg).pose.bones
                W[rig.name][i] = [np.array(pb[g].matrix @ inv, 'f4') for inv, g, _ in rest[rig.name]]
    finally:
        scene.frame_set(saved_frame)

    turn_arr = np.array([TURN_FIX[b] for b in BONES])
    results = {}
    look_frames = {}
    fault_rows = []
    for rig in rigs:
        body = bodies[rig.name]
        win = [int(v) for v in body.get('window', (f0, f1))]
        a, b = max(win[0], f0), min(win[1], f1)
        if b <= a:
            continue
        vis_win = vis[rig.name][a - f0:b - f0 + 1]
        if not vis_win.any():
            continue
        edges = np.flatnonzero(np.diff(np.r_[0, vis_win.astype(int), 0])).reshape(-1, 2)
        at_pts = np.array([x[2] for x in rest[rig.name]], float)
        scale = float(rig.matrix_world.to_scale()[0])
        base_z = float(rig.matrix_world.translation.z) - float(floor_z)
        faults = {}
        look_set = set()
        for s_idx, e_idx in edges:
            if e_idx - s_idx < 1:
                continue
            seg_a, seg_b = a + int(s_idx), a + int(e_idx) - 1
            M = (Y_UP.T @ W[rig.name][seg_a - f0:seg_b - f0 + 1].astype(float) @ Y_UP)
            J = np.concatenate(
                (M[..., :3, :3] @ turn_arr, M[..., :3, :3] @ at_pts[None, :, :, None] + M[..., :3, 3:]),
                axis=3,
            )
            seg_faults, _ = judge_skeleton(
                J, np.arange(seg_a, seg_b + 1), scale=scale, floor_offset=base_z, fps=fps, floor=floor,
            )
            for x in ('arm in trunk', 'arm in thigh'):
                if x in seg_faults:
                    look_set.add(seg_faults.pop(x)[1])
            for k_name, (val, at_f) in seg_faults.items():
                if k_name not in faults or val > faults[k_name][0]:
                    faults[k_name] = (val, at_f)
        look_frames[body.name] = sorted(look_set)
        results[body.name] = faults
        for k_name, (val, at_f) in faults.items():
            fault_rows.append(dict(
                key=f'{body.name} | {k_name}',
                actor=body.name,
                fault=k_name,
                value=val,
                frame=at_f,
            ))

    print(f'PEOPLE_MOVES actors={len(rigs)} faults={len(fault_rows)} ({time.time() - t0:.1f}s)')
    return dict(
        time=t0,
        actors=len(rigs),
        limits=dict(
            forearm_turn_deg=FOREARM_TURN,
            elbow_jump_m=ELBOW_JUMP,
            knee_snap_deg=list(KNEE_SNAP),
            knee_jerk_deg=KNEE_JERK,
        ),
        by_actor=results,
        look=look_frames,
        faults=fault_rows,
        allowed=[],
    )


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description='Full-rate skeletal movement check for rigged figures')
    ap.add_argument('--start', type=int, help='First frame (default: scene.frame_start)')
    ap.add_argument('--end', type=int, help='Last frame (default: scene.frame_end)')
    ap.add_argument('--floor-z', type=float, default=0.0, help='Ground Z level in Blender metres (default: 0.0)')
    ap.add_argument('--out', help='Optional JSON output path')
    ap.add_argument('--look-out', help='Optional JSON output path for arm-near-body frames (for people_cloth_check)')
    args = ap.parse_args(argv)

    report = run_people_moves_check(
        bpy.context.scene,
        start=args.start,
        end=args.end,
        floor_z=args.floor_z,
    )
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=1, ensure_ascii=False))
    else:
        for row in report['faults']:
            print(f"  MOVE {row['key']}: {row['value']} @{row['frame']}")
    if args.look_out:
        lp = Path(args.look_out)
        lp.parent.mkdir(parents=True, exist_ok=True)
        lp.write_text(json.dumps(report['look'], indent=1, ensure_ascii=False))


if __name__ == '__main__':
    main()
