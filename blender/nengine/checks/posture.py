# SPDX-License-Identifier: GPL-3.0-or-later
"""Joint-level audits for walking, standing/seated idle motion, and skinned hand holds."""
import numpy as np
from numpy.linalg import norm

from .geometry import world_points
from ..solver.footplant import shoe_points
from ..solver.gait import ANKLE, BALL
from ..solver.person import skin
from ..solver.person_grip import Solid
from ..solver.rig import DEFAULT_ENVELOPE as ENV, _trunk_radii

MOVEMENT_BONES = (
    'root', 'hips', 'lumbar', 'thoracic', 'head',
    *(b + s for b in ('thigh', 'shin', 'ankle', 'toe', 'upper', 'forearm', 'hand') for s in 'RL'),
)
IDLE_BONES = (
    'hips', 'lumbar', 'thoracic', 'cervical', 'head',
    *(b + s for b in ('thigh', 'shin', 'ankle', 'toe', 'upper', 'forearm', 'hand') for s in 'RL'),
)
DIGITS = ('thumb', 'index', 'middle', 'ring', 'pinky')
MOVEMENT_LIMITS = {
    'slide': .015,
    'glide': .040,
    'turn': 25.0,
    'elbow_jump': .090,
    'knee_snap': (32.0, 40.0),
    'knee_jerk': 34.0,
}

_ROW = np.linspace(-.35, .60, 191)
_TRUNK = {b: np.array([_trunk_radii(b, y, ENV) for y in _ROW]) for b in ('hips', 'lumbar', 'thoracic')}


def _seg_dist(p, q, r, s):
    """Minimum distance between pairs of 3D segments `(p, q)` and `(r, s)`."""
    d1, d2, r0 = q - p, s - r, p - r
    a = (d1 * d1).sum(-1)
    e = (d2 * d2).sum(-1)
    f = (d2 * r0).sum(-1)
    c = (d1 * r0).sum(-1)
    b = (d1 * d2).sum(-1)
    den = a * e - b * b
    u = np.clip(np.where(den > 1e-9, (b * f - c * e) / np.maximum(den, 1e-9), 0.), 0., 1.)
    v = (b * u + f) / np.maximum(e, 1e-9)
    v2 = np.clip(v, 0., 1.)
    u = np.where(v == v2, u, np.clip((b * v2 - c) / np.maximum(a, 1e-9), 0., 1.))
    return norm(p + d1 * u[..., None] - r - d2 * v2[..., None], axis=-1)


def _turn_deg(R):
    if len(R) < 2:
        return np.zeros((0, R.shape[1]), float)
    return np.degrees(np.arccos(np.clip((np.einsum('nbij,nbij->nb', R[1:], R[:-1]) - 1.) / 2., -1., 1.)))


def _longest_run(mask):
    best, start = (0, 0), None
    for i, val in enumerate([*mask, False]):
        if val and start is None:
            start = i
        elif not val and start is not None:
            best = max(best, (i - start, start))
            start = None
    return best


def sample_joints(mover, times, bones=MOVEMENT_BONES):
    """Evaluate `mover.joints(t)` across `times` into a `(N, len(bones), 3, 4)` array."""
    return np.array([[mover.joints(float(t))[b][:3] for b in bones] for t in times], float)


def audit_movement(matrices, frames=None, *, kind='still', scale=1.0, fps=24.0, floor=None, edge=False):
    """Audit foot planting, knee/hip limits, limb self-collisions, jumps and gait cadence.

    `matrices` has shape `(N, len(MOVEMENT_BONES), 3, 4)` in figure units (scaled by `scale` to metres).
    `kind` is `'walk'`, `'run'`, or `'still'`. Optional `floor(x, z)` returns ground height in metres.
    Returns a dict of detected faults `{name: (value, frame)}` plus `'gait'` when walking.
    """
    M = np.asarray(matrices, float)
    n_frames = len(M)
    if frames is None:
        frames = np.arange(1, n_frames + 1, dtype=int)
    else:
        frames = np.asarray(frames, int)
    B = {b: i for i, b in enumerate(MOVEMENT_BONES)}
    P, R = M[..., 3], M[..., :3]
    pos = lambda b: P[:, B[b]]
    dt = 1. / float(fps)
    faults = {}

    def hit(key, at, size):
        faults[key] = (round(float(size), 3), int(frames[min(int(at), n_frames - 1)]))

    low = {}
    rate = []
    hip_speed = norm(np.diff(pos('hips'), axis=0), axis=1) * scale / dt if n_frames >= 2 else np.zeros(0, float)
    fast_gait = int(kind == 'run' or (len(hip_speed) > 0 and float(np.median(hip_speed)) > 2.0))
    snap_limit = MOVEMENT_LIMITS['knee_snap'][fast_gait]
    jerk_limit = MOVEMENT_LIMITS['knee_jerk']
    for side in 'RL':
        S = np.array([shoe_points(a, b, side) for a, b in zip(M[:, B['ankle' + side]], M[:, B['toe' + side]])]) * scale
        if floor is not None and kind in ('walk', 'run'):
            h = S[..., 1] - np.asarray(floor(S[..., 0], S[..., 2]), float)
        else:
            h = S[..., 1]
        low[side] = h.min(1)
        worst = (0., 0)
        for m in (0, 1):
            go = np.r_[norm(np.diff(S[:, m][:, (0, 2)], axis=0), axis=1), 0.]
            on = (h[:, m] < .012) & (go < .02)
            a = 0
            while a < len(on):
                if not on[a]:
                    a += 1
                    continue
                b = a
                while b + 1 < len(on) and on[b + 1]:
                    b += 1
                x = S[a:b + 1, m][:, (0, 2)]
                mid = x[1:-1] if len(x) > 4 else x[:0]
                if len(mid):
                    d = float(norm(mid - np.median(mid, 0), axis=1).max())
                    worst = max(worst, (d, a + 1))
                a = b + 1
        if worst[0] > max(MOVEMENT_LIMITS['slide'], faults.get('slide', (0.,))[0]):
            hit('slide', worst[1], worst[0])
        step_xy = np.concatenate((norm(np.diff(S[..., (0, 2)], axis=0), axis=2), np.zeros((1, S.shape[1]))))
        rate.append(np.where(h < .02, step_xy, 9.).min(1))
        lo = low[side]
        if -lo.min() > max(.01, faults.get('sink', (0.,))[0]):
            hit('sink', int(lo.argmin()), -lo.min())

        a, k, e = pos('thigh' + side), pos('shin' + side), pos('ankle' + side)
        u, w = k - a, e - k
        flex = np.degrees(np.arccos(np.clip((u * w).sum(1) / norm(u, axis=1) / norm(w, axis=1), -1., 1.)))
        l = (e - a) / norm(e - a, axis=1)[:, None]
        bow = (k - a) - l * ((k - a) * l).sum(1)[:, None]
        fwd = R[:, B['hips'], :, 2] + R[:, B['ankle' + side], :, 2]
        wrong = np.where(flex > 12., -(bow * fwd).sum(1), 0.)
        if wrong.max() > .01:
            hit('knee backwards', int(wrong.argmax()), wrong.max())
        if flex.max() > 158.:
            hit('knee too bent', int(flex.argmax()), flex.max())
        df = np.abs(np.diff(flex))
        if df.max(initial=0.) > max(snap_limit, faults.get('knee snap', (0.,))[0]):
            hit('knee snap', int(df.argmax()), df.max())
        dd = np.abs(np.diff(flex, 2))
        if dd.max(initial=0.) > max(jerk_limit, faults.get('knee jerk', (0.,))[0]):
            hit('knee jerk', int(dd.argmax()) + 1, dd.max())

        t_vec = np.einsum('nji,nj->ni', R[:, B['hips']], u / norm(u, axis=1)[:, None])
        bend = np.degrees(np.arctan2(t_vec[:, 2], -t_vec[:, 1]))
        out = np.degrees(np.arcsin(np.clip(t_vec[:, 0] * (1 if side == 'L' else -1), -1., 1.)))
        if bend.max() > 128. or bend.min() < -38.:
            idx = int(np.abs(bend).argmax())
            hit('hip range', idx, bend[idx])
        if out.max() > 58. or out.min() < -38.:
            idx = int(np.abs(out).argmax())
            hit('hip sideways', idx, out[idx])

        w_pos, el = pos('hand' + side), pos('forearm' + side)
        palm = w_pos + np.einsum('nij,j->ni', R[:, B['hand' + side]], (0., 0., .08))
        deep = (0., 0)
        for x_pts, r_part in ((palm, .018), (w_pos, .028), (.5 * (w_pos + el), .038)):
            for bone in ('hips', 'lumbar', 'thoracic'):
                q = np.einsum('nji,nj->ni', R[:, B[bone]], x_pts - pos(bone))
                rad = np.column_stack([np.interp(q[:, 1], _ROW, _TRUNK[bone][:, i]) for i in range(4)])
                ok = (q[:, 1] > rad[:, 2]) & (q[:, 1] < rad[:, 3])
                ray = np.sqrt((q[:, 0] / (rad[:, 0] * .92)) ** 2 + (q[:, 2] / (rad[:, 1] * .92)) ** 2)
                d = np.where(ok, np.hypot(q[:, 0], q[:, 2]) * (1. / np.maximum(ray, 1e-3) - 1.) + r_part * .8, -1.)
                if float(d.max()) > deep[0]:
                    deep = (float(d.max()), int(d.argmax()))
        if deep[0] > max(.02, faults.get('arm in trunk', (0.,))[0]):
            hit('arm in trunk', deep[1], deep[0])

        for o_side in 'RL':
            ta, tk = pos('thigh' + o_side), pos('shin' + o_side)
            tc = ta + .25 * (tk - ta)
            d = np.maximum(.068 + .03 - _seg_dist(w_pos, el, tc, tk),
                           .066 + .016 - _seg_dist(w_pos, palm, tc, tk))
            if float(d.max()) > max(.02, faults.get('arm in thigh', (0.,))[0]):
                hit('arm in thigh', int(d.argmax()), d.max())

    if kind != 'run' and not edge:
        g_rate = np.min(rate, 0)
        g_rate = np.where((g_rate < 9.) & (g_rate > .008), g_rate, 0.)
        c_glide = np.cumsum(g_rate)
        c_glide = c_glide - np.maximum.accumulate(np.where(g_rate == 0., c_glide, 0.))
        if float(c_glide.max(initial=0.)) > MOVEMENT_LIMITS['glide']:
            hit('glide', int(c_glide.argmax()), c_glide.max())
        up = np.minimum(low['R'], low['L'])
        if up.max() > .01:
            hit('float', int(up.argmax()), up.max())

    tR, tL = pos('thighR'), pos('thighL')
    kR, kL, eR, eL = pos('shinR'), pos('shinL'), pos('ankleR'), pos('ankleL')
    d_leg = np.max([
        .060 + .060 - _seg_dist(tR + .5 * (kR - tR), kR, tL + .5 * (kL - tL), kL),
        .058 + .052 - _seg_dist(tR + .55 * (kR - tR), kR, kL, eL),
        .058 + .052 - _seg_dist(tL + .55 * (kL - tL), kL, kR, eR),
        .050 + .040 - _seg_dist(kR, eR, kL, eL),
    ], axis=0)
    if float(d_leg.max()) > .015:
        hit('legs in each other', int(d_leg.argmax()), d_leg.max())

    if n_frames >= 3:
        for side in 'RL':
            q_el = np.einsum('nji,nj->ni', R[:, B['thoracic']], pos('forearm' + side) - pos('thoracic'))
            d_el = norm(np.diff(q_el, 2, axis=0), axis=1)
            if float(d_el.max(initial=0.)) > MOVEMENT_LIMITS['elbow_jump']:
                hit('elbow jump ' + side, int(d_el.argmax()) + 1, d_el.max())

    T = _turn_deg(R[:, 1:])
    if len(T):
        non_root = MOVEMENT_BONES[1:]
        for kind_name in dict.fromkeys(b[:-1] if b[-1] in 'RL' else b for b in non_root):
            cols = [i for i, b in enumerate(non_root) if (b[:-1] if b[-1] in 'RL' else b) == kind_name]
            sub = T[:, cols]
            idx = np.unravel_index(int(sub.argmax()), sub.shape)
            if sub[idx] > MOVEMENT_LIMITS['turn']:
                hit('turn ' + non_root[cols[idx[1]]], idx[0], sub[idx])

    if n_frames >= 3:
        v = norm(np.diff(pos('hips'), axis=0), axis=1) * scale / dt
        dv = norm(np.diff(pos('hips'), 2, axis=0), axis=1) * scale
        if dv.max(initial=0.) > .02:
            hit('hips jump', int(dv.argmax()) + 1, dv.max())
    else:
        v = np.zeros(0, float)

    look = P[:, [B[x] for x in ('hips', 'head', 'handR', 'handL', 'ankleR', 'ankleL')]] * scale
    w_still = int(round(3. * fps))
    if len(look) > w_still:
        still = min((float(np.ptp(look[i:i + w_still], 0).max()), i) for i in range(0, len(look) - w_still, max(1, int(fps // 2))))
        if still[0] < .008:
            hit('frozen', still[1], still[0])

    if kind in ('walk', 'run') and len(v) > 48:
        go = v > .5
        if go.sum() > 48:
            sep = np.einsum('ni,ni->n', eR - eL, R[1:, B['root'], :, 2][np.r_[0, np.arange(len(v))]])
            z = np.flatnonzero(np.diff(np.sign(np.diff(sep * scale))) != 0) + 1
            z = [k for k in z if go[min(k, len(go) - 1)] and abs(sep[k]) > .15]
            gaps = np.diff(z)
            gaps = gaps[(gaps > 6) & (gaps < 30)]
            mean = float(np.median(v[go]))
            if len(gaps) > 3:
                step_s = float(np.median(gaps)) / float(fps)
                faults['gait'] = (round(mean, 2), round(60. / step_s),
                                  round(mean * step_s / scale, 2), round(float(np.std(gaps)), 1))
    return faults


def audit_idle(matrices, *, sits=False, scale=1.0, fps=24.0, edge=False, yaw=0.0, events=(), fixed_hands=()):
    """Audit standing/seated idle liveliness, foot slip, joint limits, body clearance and stillness.

    `matrices` has shape `(N, len(IDLE_BONES), 3, 4)`.
    """
    M = np.asarray(matrices, float)
    n_frames = len(M)
    B = {b: i for i, b in enumerate(IDLE_BONES)}
    P, R = M[..., 3] * scale, M[..., :3]
    pos = lambda b: P[:, B[b]]
    out = dict(sits=bool(sits), events=list(events))

    slip = 0.
    for side in 'RL':
        a, T = pos('ankle' + side), R[:, B['ankle' + side]]
        ball = a + np.einsum('nij,j->ni', T, (0., -ANKLE, BALL)) * scale
        heel = a + np.einsum('nij,j->ni', T, (0., -ANKLE, -.03)) * scale
        ground = float(np.median(ball[:, 1]))
        if edge or ground > .09:
            continue
        for q in (ball, heel):
            on = (q[:, 1] < .045) & (np.abs(np.gradient(q[:, 1])) * fps < .02)
            i = 0
            while i < n_frames:
                if not on[i]:
                    i += 1
                    continue
                k = i
                while k + 1 < n_frames and on[k + 1]:
                    k += 1
                x = q[i + 1:k][:, (0, 2)]
                if len(x) > 3:
                    slip = max(slip, float(norm(x - np.median(x, 0), axis=1).max()))
                i = k + 1
        out['sink'] = max(out.get('sink', 0.), float(ground - min(ball[:, 1].min(), heel[:, 1].min())))

    out['slip'] = float(slip)
    T = _turn_deg(R)
    if len(T):
        idx = np.unravel_index(int(T.argmax()), T.shape)
        out['turn'] = float(T[idx])
        out['turn_at'] = (IDLE_BONES[idx[1]], int(idx[0]))
    else:
        out['turn'], out['turn_at'] = 0., ('', 0)

    v = np.diff(P, axis=0) * fps
    out['speed'] = float(norm(v, axis=2)[:, [B['handR'], B['handL']]].max()) if len(v) else 0.
    acc = np.diff(v, axis=0) * fps if len(v) > 1 else np.zeros((0, len(IDLE_BONES), 3))
    out['jerk'] = float(norm(acc[:, [B['hips'], B['thoracic'], B['head']]], axis=2).max()) if len(acc) else 0.

    rel = lambda a, b: np.einsum('nji,njk->nik', R[:, B[a]], R[:, B[b]])
    N_rel = rel('thoracic', 'head')
    out['neck_yaw'] = float(np.degrees(np.abs(np.arctan2(N_rel[:, 0, 2], N_rel[:, 2, 2]))).max())
    W_rel = rel('hips', 'thoracic')
    out['spine_yaw'] = float(np.degrees(np.abs(np.arctan2(W_rel[:, 0, 2], W_rel[:, 2, 2]))).max())

    knees = []
    for side in 'RL':
        u = pos('shin' + side) - pos('thigh' + side)
        w = pos('ankle' + side) - pos('shin' + side)
        knees.append(np.degrees(np.arccos(np.clip((u * w).sum(1) / norm(u, axis=1) / norm(w, axis=1), -1., 1.))))
    out['knee'] = [float(np.max(knees)), float(np.abs(np.diff(knees, axis=1)).max()) if n_frames > 1 else 0.]

    deep = (0., '', 0)
    in_head = -9.
    for side in 'RL':
        w_pos, e_pos = pos('hand' + side) / scale, pos('forearm' + side) / scale
        palm = w_pos + np.einsum('nij,j->ni', R[:, B['hand' + side]], (0., 0., .08))
        tips = w_pos + np.einsum('nij,j->ni', R[:, B['hand' + side]], (0., 0., .15))
        for name, x_pts, r_part in (('hand', palm, .018), ('wrist', w_pos, .028), ('forearm', .5 * (w_pos + e_pos), .038)):
            for bone in ('hips', 'lumbar', 'thoracic'):
                q = np.einsum('nji,nj->ni', R[:, B[bone]], x_pts - pos(bone) / scale)
                rad = np.column_stack([np.interp(q[:, 1], _ROW, _TRUNK[bone][:, i]) for i in range(4)])
                ok = (q[:, 1] > rad[:, 2]) & (q[:, 1] < rad[:, 3])
                ray = np.sqrt((q[:, 0] / (rad[:, 0] * .92)) ** 2 + (q[:, 2] / (rad[:, 1] * .92)) ** 2)
                d = np.where(ok, np.hypot(q[:, 0], q[:, 2]) * (1. / np.maximum(ray, 1e-3) - 1.) + r_part * .8, -1.)
                deep = max(deep, (float(d.max()), name + side, int(d.argmax())))
        for x_pts in (palm, tips):
            q = np.einsum('nji,nj->ni', R[:, B['head']], x_pts - pos('head') / scale) - (0., .085, .015)
            d = 1. - np.sqrt(((q / (.082, .125, .100)) ** 2).sum(1))
            in_head = max(in_head, float(d.max() * .09))
    out['arm_in_trunk'] = deep
    out['in_head'] = float(in_head)

    hip = pos('hips')
    cy, sy = np.cos(yaw), np.sin(yaw)
    out['sway'] = [float(np.ptp(hip[:, 0] * cy - hip[:, 2] * sy)),
                   float(np.ptp(hip[:, 0] * sy + hip[:, 2] * cy))]
    nose = pos('head') + np.einsum('nij,j->ni', R[:, B['head']], (0., .08, .12)) * scale
    seen = np.stack([
        hip, pos('thoracic'), nose, pos('handR'), pos('handL'),
        pos('forearmR'), pos('forearmL'), pos('shinR'), pos('shinL'), pos('toeR'), pos('toeL'),
    ], 1)
    win = max(2, int(round(fps)))
    if n_frames > win:
        still_mask = np.array([np.ptp(seen[i:i + win], 0).max() < .012 for i in range(n_frames - win)])
        run_len, run_at = _longest_run(still_mask)
        out['still'] = (round((run_len + win - 1) / fps if run_len else 0., 2), round(run_at / fps, 1))
    else:
        out['still'] = (0., 0.)
    half = max(1, win // 2)
    q_mov = np.array([np.ptp(seen[max(0, i - half):min(n_frames, i + half)], 0).max()
                      for i in range(0, n_frames, max(1, int(round(fps / 4.))))])
    out['moving'] = float((q_mov > .02).mean()) if len(q_mov) else 0.
    out['contact'] = max(
        [float(norm(pos('hand' + s) - np.median(pos('hand' + s), 0), axis=1).max()) for s in fixed_hands],
        default=0.,
    )
    out['motion'] = np.stack([hip - hip.mean(0), nose - nose.mean(0), pos('thoracic') - pos('thoracic').mean(0)], 1)[::3]
    return out


def neighbour_similarity(report_a, report_b):
    """Correlation of trunk-and-head movement speed between two idle audit reports (desynchrony check)."""
    x = norm(np.diff(report_a['motion'], axis=0).reshape(len(report_a['motion']) - 1, -1), axis=1)
    y = norm(np.diff(report_b['motion'], axis=0).reshape(len(report_b['motion']) - 1, -1), axis=1)
    n = min(len(x), len(y))
    if n < 2 or np.std(x[:n]) < 1e-9 or np.std(y[:n]) < 1e-9:
        return 0.0
    return float(np.corrcoef(x[:n], y[:n])[0, 1])


class HandSurface:
    """Vertex index partitions of both hands of a `Person` mesh, split by digit and palm."""

    def __init__(self, person):
        self.P = person
        W, names = person.weights, person.names

        def part(prefix):
            return sum((W[i] for i, k in enumerate(names) if k.startswith(prefix)), np.zeros(W.shape[1]))

        self.sets = {}
        for s, side in (('L', 'left'), ('R', 'right')):
            digits = {k: part(f'{side}_hand_{k}') > .6 for k in DIGITS}
            digits['palm'] = (part(f'{side}_hand') > .5) & ~np.any(list(digits.values()), 0)
            use = np.flatnonzero(np.any(list(digits.values()), 0))
            self.sets[s] = (use, {k: np.flatnonzero(v[use]) for k, v in digits.items()})

    def at(self, bone_maps):
        n_body = len(self.P.names)
        return {
            s: (skin(self.P.vertices[u], self.P.weights[:, u], bone_maps[:n_body])[0], d)
            for s, (u, d) in self.sets.items()
        }


def audit_holds(person, bone_maps, bone_names, carried_parts, times, *, dt_index_pairs=None):
    """Measure skinned digit/palm clearances (mm) to carried props across sampled frames.

    `carried_parts` is an iterable of `(points, faces, bone_name)` in rest space of `bone_name`.
    `dt_index_pairs` maps each evaluated index `k` to a nearby index `k2` for motion detection;
    if omitted, uses `min(k + 1, len(times) - 1)`.
    Returns rows `(bone_name, time_s, side, [thumb, index, middle, ring, pinky, palm]_mm, moved_m)`.
    """
    hands = HandSurface(person)
    groups = {}
    for pts, faces, bone in carried_parts:
        groups.setdefault(bone, []).append((np.asarray(pts, float), np.asarray(faces, int)))
    names = list(bone_names)
    rows = []
    for bone, parts in groups.items():
        b_idx = names.index(bone)
        for k, t in enumerate(times):
            k2 = dt_index_pairs[k] if dt_index_pairs is not None else min(k + 1, len(times) - 1)
            m1, m2 = bone_maps[k, b_idx], bone_maps[k2, b_idx]
            placed1 = [(world_points(p, m1), f) for p, f in parts]
            placed2 = [world_points(p, m2) for p, _ in parts]
            solid = Solid(placed1)
            moved = max(float(norm(p2 - p1, axis=1).min()) for (p1, _), p2 in zip(placed1, placed2))
            H = hands.at(bone_maps[k])
            for side, (verts, digits) in H.items():
                gaps = solid.gap(verts)
                rows.append((
                    bone, round(float(t), 2), side,
                    [round(1000. * float(gaps[digits[q]].min()), 1) for q in (*DIGITS, 'palm')],
                    round(moved, 3),
                ))
    return rows


def judge_holds(rows, *, contact_mm=12.0, loose_move_m=0.004):
    """Summarise `audit_holds()` rows per carried object, flagging any loose moving props."""
    out = []
    for bone in dict.fromkeys(r[0] for r in rows):
        mine = [r for r in rows if r[0] == bone]
        near = {}
        for _, t, side, g, _ in mine:
            if min(g) < contact_mm:
                near.setdefault(side, []).append((t, g))
        for side, items in near.items():
            G = np.array([g for _, g in items], float)
            grip = np.sort(np.maximum(G[:, 1:5], 0.), 1)[:, :2].max(1)
            out.append(dict(
                thing=bone,
                side=side,
                moments=len(items),
                thumb=float(np.median(G[:, 0])),
                two_fingers=float(np.median(grip)),
                palm=float(np.median(G[:, 5])),
                deepest=float(G.min()),
                when=float(items[int(G.min(1).argmin())][0]),
            ))
        ts = sorted({r[1] for r in mine})
        loose = [
            t for t in ts
            if min(min(r[3]) for r in mine if r[1] == t) > contact_mm
            and max(r[4] for r in mine if r[1] == t) > loose_move_m
        ]
        if loose:
            out.append(dict(thing=bone, side='-', loose=loose))
    return out
