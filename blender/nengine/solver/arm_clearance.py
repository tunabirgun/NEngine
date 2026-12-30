# SPDX-License-Identifier: GPL-3.0-or-later
"""Keep hands, forearms and elbows outside dressed garments without frame-to-frame elbow jumps.

Distances are measured against the outermost dressed surface (inner occluded layers and loose parts
like hair or straps are excluded), each surface part moved by its dominant bone. Continuous elbow
poles are smoothed across frames and applied uniformly so straight-arm transitions never snap.
"""
from mathutils.bvhtree import BVHTree
import numpy as np

from . import natural_pose
from .posture import armset, get_arm, set_arm, unit

HAND_RADII = (
    ('hand', .021),
    ('hand_index_1', .013),
    ('hand_pinky_1', .013),
    ('hand_middle_1', .014),
    ('hand_middle_2', .010),
    ('hand_middle_3', .009),
    ('hand_index_3', .008),
    ('hand_pinky_3', .008),
    ('hand_thumb_2', .010),
    ('hand_thumb_3', .009),
)
FOREARM_SAMPLES = np.array((0., .15, .3, .45, .6, .75, .9))
FAR = .12
LOOSE_PARTS = ('hair', 'strap', 'glasses', 'beard', 'patch')
PRESS = .006    # soft cloth and skin give under light contact (m)
TOUCH = .015    # sleeve and coat may press into each other when standing or walking (m)
FREE = (.05, .12, .25)  # standing/walking limits: free wrist (m), free elbow (rad), led elbow (rad)
SWING = .25     # 1 rad of elbow roll weighted as 0.25 m of wrist shift


def _turn(v, axis, angle):
    return (v * np.cos(angle)
            + np.cross(axis, v) * np.sin(angle)
            + axis * (axis @ v) * (1. - np.cos(angle)))


class ClearanceMask(np.ndarray):
    """Boolean changed samples, with remaining garment penetration in metres (left, right)."""

    def __new__(cls, count):
        mask = np.zeros(count, bool).view(cls)
        mask.remainder = np.zeros((count, 2))
        return mask


def _swing_clear(j, side, angle, walks):
    """Rotate the whole arm about its shoulder, leaving both segment lengths unchanged."""
    trunk = natural_pose.trunk_frame(*(j[k][:3, 3] for k in ('hips', 'upperL', 'upperR')))
    origin, elbow, hand = (j[k+side][:3, 3] for k in ('upper', 'forearm', 'hand'))
    pair = natural_pose.unit([elbow-origin, hand-elbow]) @ trunk
    outward = natural_pose.arm_angles(side, pair)[1]
    # Keep room for differences between the solver and dressed shoulder landmarks.
    angle = min(angle, np.radians(max(0., 8.-outward)))
    axis = trunk[:, 2]
    for _ in range(8):
        if angle < 1e-5:
            return np.eye(3)
        turn = np.column_stack([_turn(v, axis, angle if side == 'L' else -angle) for v in np.eye(3)])
        if natural_pose._allowed(side, pair @ trunk.T @ turn.T @ trunk, 'walk' if walks else 'stand'):
            break
        angle *= .5
    else:
        return np.eye(3)
    for name in j:
        if name.startswith('hand'+side) or name[:-1] in ('upper', 'forearm', 'shoulder', 'elbow', 'wrist') and name[-1] == side:
            m = j[name].copy()
            m[:3, :3] = turn @ m[:3, :3]
            m[:3, 3] = origin + turn @ (m[:3, 3]-origin)
            j[name] = m
    return turn


class Surface:
    """Outermost dressed surface grouped by dominant bone, plus per-side dressed forearm radii."""

    def __init__(self, piece, person, *, loose_parts=LOOSE_PARTS):
        names = person.names
        n_body = len(names)
        w = piece.a['w']
        f = piece.f
        p = piece.p
        c = np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]])
        c /= np.maximum(np.linalg.norm(c, axis=1), 1e-12)[:, None]
        mid = p[f].mean(1)
        full = np.concatenate((w[:, :n_body], w[:, n_body:].sum(1, keepdims=True)), 1)
        bone = full[f].sum(1).argmax(1)
        label = np.array(list(names) + ['hem'])[bone]
        part = piece.g.get('part', np.zeros(len(f), int))
        part_names = getattr(piece, 'names', None) or []
        loose = np.isin(part, [i for i, k in enumerate(part_names) if any(x in k for x in loose_parts)])

        has = lambda *keys: np.array([any(x in b for x in keys) for b in label])
        own = {s: has(s + '_arm', s + '_elbow', s + '_hand') for s in ('left', 'right')}
        trunk = has('hips', 'spine', 'hem', '_leg', '_knee')
        use = np.flatnonzero((trunk | own['left'] | own['right']) & ~loose)

        tree = BVHTree.FromPolygons(p.tolist(), f[use].tolist())
        top = np.ones(len(use), bool)
        for i, k in enumerate(use):
            at = .001
            for _ in range(4):
                h = tree.ray_cast((mid[k] + c[k] * at).tolist(), c[k].tolist(), .20 - at)
                if h[0] is None:
                    break
                if c[use[h[2]]] @ c[k] > .3:
                    top[i] = False
                    break
                at += h[3] + .001
        use = use[top]

        self.trees = []
        for b in np.unique(bone[use]):
            k = use[bone[use] == b]
            v = p[f[k]].reshape(-1, 3)
            mid_ = v.mean(0)
            b_name = 'hem' if b == n_body else names[b]
            side = next((s for s in own if b_name.startswith(s)
                         and not any(x in b_name for x in ('_leg', '_knee'))), None)
            self.trees.append((
                int(b), side, mid_, float(np.linalg.norm(v - mid_, axis=1).max()),
                BVHTree.FromPolygons(p.tolist(), f[k].tolist()),
            ))

        self.sleeve = {}
        for s in ('left', 'right'):
            a, b_pt = person.rest[s + '_elbow'], person.rest[s + '_hand']
            d = b_pt - a
            length = float(np.linalg.norm(d))
            d = d / max(length, 1e-9)
            k = np.unique(f[own[s]])
            v = p[k] - a
            t = (v @ d) / max(length, 1e-9)
            r = np.linalg.norm(v - np.outer(v @ d, d), axis=1)
            self.sleeve[s] = np.array([
                np.clip(np.percentile(r[near], 75) if (near := abs(t - x) < .08).sum() > 5 else .04, .026, .075)
                for x in FOREARM_SAMPLES
            ])

    def near(self, maps, x, reach, side, shift, hem):
        """Return `(tree, rest_to_world_4x4, offset)` entries within `reach` of point `x`."""
        out = []
        for b, of, mid, size, tree in self.trees:
            if of == side:
                continue
            if b == len(maps) and hem is not None:
                g, at = hem
                k = np.linalg.norm(at - x, axis=1).argsort()[:3]
                out += [(tree, g[i], 0.) for i in k]
                continue
            M = maps[b if b < len(maps) else 0]
            o = shift if of is not None else 0
            if float(np.linalg.norm(M[:3, :3] @ mid + M[:3, 3] + o - x)) < size + reach:
                out.append((tree, M, o))
        return out

    @staticmethod
    def depth(trees, x, thick):
        """Return `(penetration_m, outward_unit_dir)` for a sphere `(x, thick)` against `trees`."""
        got = [None, None]  # body and hanging hem tracked separately
        for tree, M, o in trees:
            p = (x - o - M[:3, 3]) @ M[:3, :3]
            h = tree.find_nearest(p.tolist(), FAR)
            i = int(isinstance(o, float))
            best = got[i]
            if h[0] is None or (best is not None and h[3] >= best[0]):
                continue
            n = np.array(h[1])
            d = p - np.array(h[0])
            a = float(d @ n)
            if abs(a) < .35 * h[3] and h[3] > .004:
                a = abs(a)
            got[i] = h[3], a, M[:3, :3] @ (n if h[3] < 1e-5 else d / h[3] * np.sign(a or 1.))
        return max(
            ((thick - b[0] * np.sign(b[1] or 1.), b[2]) for b in got if b is not None),
            key=lambda v: v[0],
            default=(-1., np.zeros(3)),
        )


def even(move, radius, hold):
    """Take local running-maximum envelope of `move`, then Gaussian-smooth to prevent jumps."""
    pad = np.pad(move, ((hold + radius, hold + radius), (0, 0)), 'edge')
    if hold > 0:
        big = np.pad(np.linalg.norm(move, axis=1), hold + radius, 'edge')
        held = np.array([
            pad[i - hold + int(big[i - hold:i + hold + 1].argmax())]
            for i in range(hold, len(pad) - hold)
        ])
    else:
        held = pad
    g = np.exp(-.5 * (np.arange(-radius, radius + 1) / (.5 * radius + .3)) ** 2)
    g /= g.sum()
    return np.column_stack([np.convolve(held[:, k], g, 'valid') for k in range(move.shape[1])])


def _elbow_path(swing, depths, step, most, calm):
    """Choose one smooth elbow-roll path over the whole stretch when both sides are narrow."""
    if not len(swing):
        return swing
    most = max(float(most), 1e-6)
    dt = max(step, 1e-4)
    grid = np.linspace(-most, most, 9)
    need = (100. * np.clip([[depths[t](x) for x in grid] for t in range(len(swing))], 0., None)) ** 2
    need = need + .3 * (grid / most) ** 2
    go = calm * ((grid[:, None] - grid) / dt) ** 2
    back = []
    cost = need[0]
    for row in need[1:]:
        step_cost = cost[:, None] + go
        back.append(step_cost.argmin(0))
        cost = step_cost.min(0) + row
    idx = [int(cost.argmin())]
    for prev in back[::-1]:
        idx.append(int(prev[idx[-1]]))
    return grid[idx[::-1]]


def poles(joints_seq, frames, arm_idx, elbow_idx, hand_idx, side, step):
    """Smooth chest-frame elbow pole direction per sample so nearly straight arms never flip."""
    p = []
    for j, f in zip(joints_seq, frames):
        u, e, w = f[arm_idx][:3, 3], f[elbow_idx][:3, 3], f[hand_idx][:3, 3]
        l = unit(w - u)
        b = e - u
        p.append(j['thoracic'][:3, :3].T @ (b - (b @ l) * l))

    def over(arr, sigma):
        r = max(1, int(round(3. * sigma / max(step, 1e-4))))
        g = np.exp(-.5 * (np.arange(-r, r + 1) * step / max(sigma, 1e-4)) ** 2)
        g /= g.sum()
        pad = np.pad(arr, ((r, r), (0, 0)), 'edge')
        return np.column_stack([np.convolve(pad[:, k], g, 'valid') for k in range(3)])

    p = over(np.array(p, float), .07)
    soft = over(p, .13) + .02 * unit(np.array((.3 * (1. if side == 'L' else -1.), -.35, -.85)))
    own = np.clip((np.linalg.norm(p, axis=1) - .05) / .06, 0., 1.)[:, None]
    own = own * own * (3. - 2. * own)
    return own * p + (1. - own) * soft


def outside(piece, person, joints_seq, frames, bodies, step, *, led=(), hem=None,
            walks=False, sits=False, most=0.12, base=None,
            touch=TOUCH, free_limits=FREE, pocket_hold=0.5, calm=None):
    """Shift wrists and roll elbows of `joints_seq` outside dressed clothes without elbow snaps.

    `led` lists sides (`'L'`, `'R'`) whose wrist is fixed on a prop (only the elbow rolls).
    `hem` is optional `(hem_maps (N, K, 4, 4), hem_rest_joints (K, 3))`.
    `touch` sets standing/walking sleeve allowance (m); `free_limits` caps standing/walking
    `(free_wrist_m, free_elbow_rad, led_elbow_rad)` (pass `None` to use `most` and 0.8 rad);
    `pocket_hold` sets the seconds before and after that a stationary hand must stay near the
    pocket to count as inside it; `calm` overrides the elbow-path smoothness weight.
    Updates `joints_seq` in place. The returned boolean mask has a .remainder array
    of residual hanging-arm contact depth in metres, columns left and right.
    """
    S = base or Surface(piece, person)
    names = person.names
    changed = ClearanceMask(len(joints_seq))
    done = {}
    dt = max(step, 1e-4)
    sleeve_touch = PRESS if sits else touch
    for s in sorted('LR', key=lambda k: k not in led):
        side, other = ('left', 'right') if s == 'L' else ('right', 'left')
        idx = [names.index(f'{side}_{k}') for k, _ in HAND_RADII if f'{side}_{k}' in names]
        ball = np.array([v for k, v in HAND_RADII if f'{side}_{k}' in names], float)
        A, E, W = names.index(side + '_arm'), names.index(side + '_elbow'), names.index(side + '_hand')
        sleeve = S.sleeve[side]
        move = np.zeros((len(joints_seq), 4))
        turns = np.zeros((len(joints_seq), 1))
        hanging = {}
        depths = []
        pole = poles(joints_seq, frames, A, E, W, s, step)
        pocket = armset('pocket', s)[:3]
        free = s not in led
        near = np.array([float(np.linalg.norm(get_arm(j, s)[:3] - pocket)) < .075
                         for j in joints_seq], bool)
        if walks:
            near[:] = False
        m = max(1, round(pocket_hold / dt)) if pocket_hold > 0 else 0
        put = [bool(near[max(0, t - m):t + m + 1].all()) for t in range(len(joints_seq))]
        for t, (j, f, B) in enumerate(zip(joints_seq, frames, bodies)):
            hand = f[idx][:, :3, 3]
            u, e, w = f[A][:3, 3], f[E][:3, 3], hand[0]
            a, b_len = float(np.linalg.norm(e - u)), float(np.linalg.norm(w - e))
            inside = free and put[t]
            v = .9 * move[t - 1] if sits and t else np.zeros(4)
            shift = done[other][t] if other in done else 0.
            hem_ = (None if hem is None else
                    (hem[0][t], np.einsum('kij,kj->ki', hem[0][t][:, :3, :3], hem[1]) + hem[0][t][:, :3, 3]))
            perp0 = unit(j['thoracic'][:3, :3] @ pole[t])
            trees = S.near(B, w, .30, side, shift, hem_)
            arm_trees = S.near(B, .5 * (e + w), .36, side, shift, hem_)
            if (free and not sits and not inside and np.linalg.norm(w-u) > .86*(a+b_len)
                    and (u-w) @ j['thoracic'][:3, 1] > .64*(a+b_len)):
                probes = [(trees, h, r-PRESS) for h, r in zip(hand, ball)]
                probes.extend((arm_trees, e+(w-e)*z, r-sleeve_touch) for z, r in zip(FOREARM_SAMPLES, sleeve))
                hanging[t] = u, probes
                depth = max(S.depth(tree, x, r)[0] for tree, x, r in probes)
                turns[t, 0] = min(.045, most/(a+b_len), max(0., depth)/a)
                depths.append(lambda _x: 0.)
                continue
            for _ in range(9):
                w1 = w + v[:3]
                d = w1 - u
                dist = min(float(np.linalg.norm(d)), .985 * (a + b_len))
                l = unit(d)
                w1 = u + l * dist
                x = (dist * dist + a * a - b_len * b_len) / max(2. * dist, 1e-9)
                k = _turn(unit(perp0 - (perp0 @ l) * l), l, v[3])
                e1 = u + l * x + k * np.sqrt(max(a * a - x * x, 0.))
                side_way = np.cross(l, e1 - u)
                best = (0., None)
                H = ([S.depth(trees, h + w1 - w, r - PRESS + (0. if hem is None or inside else .018))
                      for h, r in zip(hand, ball)] if free else [])
                if inside and len(H) > 1:
                    d_in, o_in = min(((dd - r + PRESS, oo) for (dd, oo), r in zip(H[1:], ball[1:])),
                                     key=lambda z: z[0])
                    d_in -= .014  # nearest fingertip stays 14 mm inside pocket cloth
                    if abs(d_in) > .002:
                        v[:3] += .8 * np.clip(d_in, -.03, .03) * o_in
                        best = (0., 1)
                elif H:
                    d_h, o_h = max(H, key=lambda z: z[0])
                    if d_h > .0015:
                        best = (d_h, np.r_[o_h, 0.])
                for z_pos, r_slv in zip(FOREARM_SAMPLES[:4 if inside else None], sleeve):
                    d_a, o_a = S.depth(arm_trees, e1 + (w1 - e1) * z_pos, r_slv - sleeve_touch)
                    if d_a > max(best[0], .0015):
                        g = np.r_[(z_pos if free and not inside else 0.) * o_a,
                                  (1. - z_pos) * float(side_way @ o_a) / SWING]
                        if float(g @ g) > .02:
                            best = (d_a, g)
                if best[1] is None:
                    break
                if best[0] > 0.:
                    g = best[1]
                    g = g * min(best[0], .03) / float(g @ g)
                    g[3] /= SWING
                    v += g
            if sits:
                v[1] = max(v[1], 0.)
            size = float(np.linalg.norm(v[:3]))
            wrist_lim = most if sits or not free or free_limits is None else min(most, free_limits[0])
            v[:3] *= min(1., wrist_lim / max(size, 1e-6))
            turn_lim = .8 if sits or free_limits is None else free_limits[1 + (not free)]
            v[3] = float(np.clip(v[3], -turn_lim, turn_lim))
            move[t] = v
            samples_f = FOREARM_SAMPLES[:4 if inside else None]

            def deep(x, u=u, a=a, b=b_len, w_at=w + v[:3], perp0=perp0,
                     arm_trees=arm_trees, samples_f=samples_f, sleeve=sleeve, r_off=sleeve_touch):
                d = w_at - u
                dist = min(float(np.linalg.norm(d)), .985 * (a + b))
                l = unit(d)
                k = _turn(unit(perp0 - (perp0 @ l) * l), l, x)
                c = (dist * dist + a * a - b * b) / max(2. * dist, 1e-9)
                e1 = u + l * c + k * np.sqrt(max(a * a - c * c, 0.))
                return max(S.depth(arm_trees, e1 + (u + l * dist - e1) * z, r - r_off)[0]
                           for z, r in zip(samples_f, sleeve))

            depths.append(deep)
        max_turn = float(np.abs(move[:, 3]).max()) if len(move) else 0.
        max_jump = float(np.abs(np.diff(move[:, 3])).max(initial=0.)) if len(move) else 0.
        if max_jump > .5 or (sits and max_turn > .3):
            calm_w = (10. if sits else .02) if calm is None else float(calm)
            move[:, 3] = _elbow_path(move[:, 3], depths, step, max_turn, calm_w)
        if not hanging and float(np.abs(move).max()) < .003:
            done[side] = np.zeros((len(joints_seq), 3))
            continue
        r_win = max(1, int(round(.18 / dt)))
        hold_win = max(r_win, int(round((.6 if walks else .18) / dt)))
        move = np.column_stack((
            even(move[:, :3], r_win, hold_win),
            even(move[:, 3:], r_win, 0 if sits else hold_win),
        ))
        done[side] = move[:, :3]
        turns = even(turns, r_win, hold_win)[:, 0]
        # Fade the wrist-target solve in from either edge of a free swing.
        blend = np.ones(len(move))
        for i in hanging:
            blend[i] = 0.
        for indices, direction in ((range(1, len(move)), 1), (range(len(move)-2, -1, -1), -1)):
            for i in indices:
                blend[i] = min(blend[i], blend[i-direction]+step/.24)
        move *= (blend*blend*(3.-2.*blend))[:, None]
        for t, j in enumerate(joints_seq):
            if t in hanging:
                u, probes = hanging[t]
                wrist = j['hand'+s][:3, 3]
                turn = _swing_clear(j, s, turns[t], walks)
                done[side][t] = j['hand'+s][:3, 3]-wrist
                changed[t] |= np.linalg.norm(done[side][t]) > 1e-7
                depth = max(S.depth(tree, u+turn @ (x-u), r)[0] for tree, x, r in probes)
                changed.remainder[t, 'LR'.index(s)] = max(0., depth)
                continue
            if not move[t].any():
                continue
            R = j['thoracic'][:3, :3]
            c = get_arm(j, s)
            o_pt = j['upper' + s][:3, 3]
            w_pt = j['hand' + s][:3, 3]
            k_vec = R @ ((1.-blend[t])*c[9:12] + blend[t]*pole[t])
            c[:3] += R.T @ move[t, :3]
            l_vec = unit(w_pt + move[t, :3] - o_pt)
            k_vec = unit(k_vec - (k_vec @ l_vec) * l_vec)
            c[9:12] = R.T @ _turn(k_vec, l_vec, move[t, 3])
            set_arm(j, s, c)
            changed[t] = True
    return changed
