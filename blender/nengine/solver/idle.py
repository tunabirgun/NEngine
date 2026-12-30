# SPDX-License-Identifier: GPL-3.0-or-later
"""Varied idle movements for standing and seated figures: breath, weight shifts, glances, free hands and small steps.

Built on the engine's idle persona (`resolveIdlePersona`), breath cycle (`evalBreathCycle`),
support leg switch (`supportSide`), and head turn timing (`planHeadTurnDuration`).
Posture shift rates follow Duarte & Zatsiorsky (1999), Prado & Duarte (2009), Cassell et al. (2001),
and observational posture/gesture timings (PMC5447416, PMC7054373, PMC7350942).
"""
from dataclasses import dataclass, field
from math import cos, pi, sin, sqrt, tau
from zlib import crc32

from mathutils import Quaternion
import numpy as np

from ..engine.characters.idle_engine import resolveIdlePersona
from ..engine.characters.standing import supportSide
from ..engine.js import Obj
from ..engine.kinematics.biomech import planHeadTurnDuration
from ..engine.kinematics.index import evalBreathCycle
from .gait import ANKLE, BALL, SHIN, THIGH
from . import posture as P
from .rig import matrix, rotation

LEG = (THIGH + SHIN) * .9975
WAY = {
    **dict.fromkeys(('face', 'neck'), (.03, 0., .16)),
    **dict.fromkeys(('head', 'shade'), (.09, 0., .17)),
    **dict.fromkeys(('chest', 'watch', 'pray', 'crossed', 'crossed_under'), (.03, 0., .12)),
    **dict.fromkeys(('pocket', 'hip', 'hang'), (.075, 0., .02)),
    'behind': (.10, 0., -.02),
}
MOOD_TEMPERS = {
    'brisk': (('alert', 'restless', 'poised', 'warm'), (.35, .30, .15, .20)),
    'day': (('calm', 'warm', 'poised', 'restless', 'reflective'), (.25, .25, .15, .20, .15)),
    'late': (('weary', 'calm', 'reflective', 'warm', 'restless'), (.35, .25, .15, .15, .10)),
}
FRAME = {
    **dict.fromkeys(('rail', 'rest', 'table', 'table_cup', 'edge', 'lean', 'back_of_chair', 'lap', 'thigh', 'knees'), 'ground'),
    **dict.fromkeys(('pocket', 'hip'), 'hips'),
    **dict.fromkeys(('ear', 'sip', 'bite', 'rim_sip', 'glass_up', 'face', 'neck', 'head', 'shade', 'brow'), 'head'),
}
TOUCH = {
    'face': ((.120, .365, .150), (-.40, .80, -.36), (.86, .30, .42), (.70, -.70, -.05), 'relaxed'),
    'neck': ((.150, .365, .140), (-.48, .10, -.87), (.80, .10, -.45), (.72, -.68, -.05), 'relaxed'),
    'head': ((.180, .505, .110), (-.60, .68, -.38), (.62, .72, .25), (.85, -.50, -.05), 'relaxed'),
    'chest': ((.120, .060, .235), (-.86, .42, -.05), (.05, .25, .97), (.72, -.68, -.1), 'relaxed'),
    'watch': ((.045, .045, .285), (-.90, .22, .30), (.10, .85, .50), (.60, -.78, -.1), 'relaxed'),
    'pray': ((.050, -.030, .285), (-.52, .22, .82), (.82, .45, .30), (.68, -.72, -.1), 'relaxed'),
    'shade': ((.150, .560, .190), (-.93, .10, .10), (.05, .95, .25), (.82, -.55, .0), 'flat'),
    'hip': ((.232, -.150, .040), (-.30, -.62, .72), (.88, .10, .42), (.92, -.1, -.38), 'flat'),
}
SOFT = ('hang', 'hang_open', 'pocket', 'behind', 'crossed', 'crossed_under',
        'hip', 'lap', 'thigh', 'knees', 'edge', 'strap')


def ease(x):
    if x <= 0.:
        return 0.
    if x >= 1.:
        return 1.
    return x * x * x * (10. + x * (6. * x - 15.))


def window(t, t0, rise, hold, fall):
    return ease((t - t0) / max(rise, 1e-6)) * (1. - ease((t - t0 - rise - hold) / max(fall, 1e-6)))


def soft_clip(x, limit):
    """Identity up to 0.6 * limit, asymptotically bounded by limit."""
    if abs(x) < .6 * limit:
        return x
    return float(np.sign(x) * limit * (.6 + .4 * np.tanh((abs(x) / limit - .6) / .4)))


def frames(p):
    """Return `(chest, hips, head_in_chest)` 4x4 matrices matching `posture.solve`."""
    a, b, c = p['spine']
    H = matrix(p['hip'], rotation(*p['pelvis']))
    C = H @ matrix((0, 0, 0), rotation(.5 * a, .3 * b, .45 * c)) @ matrix((0, .21, 0), rotation(.5 * a, .7 * b, .55 * c))
    h = np.asarray(p['head'], float)
    K = matrix((0, .30, .004), rotation(*(.42 * h))) @ matrix((0, .178, .004), rotation(*(.58 * h)))
    return C, H, K


def carry(a, m, w):
    """Transform an arm vector by frame `m` with blend weight `w`."""
    b = a.copy()
    b[:3] = m[:3, :3] @ a[:3] + m[:3, 3]
    b[3:6] = m[:3, :3] @ a[3:6]
    b[6:9] = m[:3, :3] @ a[6:9]
    return b if w >= 1. else a + (b - a) * w


def swing_to(a, v, k, way, first):
    """Blend arm `a` to `v` via an outward arc `way`, preserving the initial rotation sense."""
    o = P.mix_arm(a, v, k)
    if not 0. < k < 1.:
        return o
    o = o.copy()
    o[:3] += 4. * k * (1. - k) * np.asarray(way, float)
    e, H = P.turned(a, v)
    n = float(np.linalg.norm(e))
    if n > 2.4:
        e = e / n
        if float(e @ first) < 0.:
            n -= tau
        K = np.array(Quaternion(e, n * k).to_matrix()) @ H
        o[3:6], o[6:9] = K[:, 2], K[:, 1]
    return o


@dataclass
class IdleConfig:
    """Per-figure parameters controlling idle posture shifts, gestures and neighbour de-sync."""
    name: str = 'figure'
    duration: float = 60.0
    temper: str | None = None
    mood: str = 'day'
    age_group: str = 'adult'  # 'adult', 'older', 'child'
    cold: float = 0.0         # 0..1 increases pocket/crossed/hand-rub/toe-shift probability
    sun: bool = False         # enables hand-brow shade gesture when facing `focus_yaw`
    focus_yaw: float = 0.0    # optional direction of interest in figure frame (rad)
    pockets: bool = True
    head_covered: bool = False
    busy_hands: tuple[str, ...] = ()
    allow_steps: bool = True
    allow_hands: bool = True
    elevated: bool = False
    enabled: bool = True
    group: str = ''
    mates: tuple = field(default_factory=tuple)


class IdlePlan:
    """Planned timeline of weight shifts, glances, posture changes, free-hand actions and small steps."""

    def __init__(self, act, sits, config: IdleConfig):
        self.act = act
        self.sits = bool(sits)
        self.cfg = config
        self.duration = float(config.duration)
        self.r = r = np.random.default_rng([int(act.seed) % 2**31, crc32(config.name.encode()), 11])
        self.old = config.age_group == 'older'
        self.child = config.age_group == 'child'
        if config.temper is not None:
            temper = str(config.temper)
        else:
            names, share = MOOD_TEMPERS.get(config.mood, MOOD_TEMPERS['day'])
            temper = str(r.choice(names, p=share))
            if self.old:
                temper = str(r.choice(('calm', 'weary')))
            elif self.child:
                temper = 'restless'
        self.temper = temper
        self.seed = int(r.integers(1, 10**6))
        self.p = p = resolveIdlePersona(self.seed, temper)
        self.lively = float(p.gestureFreq)
        self.lines = sorted(act.lines)
        self.focus = float(np.clip(config.focus_yaw, -1.15, 1.15))
        self.mates = list(config.mates)

        busy = set(config.busy_hands)
        self.names, self.free = {}, []
        for i, s in enumerate('RL'):
            v = act.arms[i](-8.)
            n, d = min(((name, float(np.abs(P.armset(name, s)[:12] - v[:12]).max())) for name in P.ARMS),
                       key=lambda q: q[1])
            self.names[s] = getattr(act, 'rests', {}).get(s) or (n if d < .02 else '')
            k = getattr(act.arms[i], 'k', None)
            if s not in busy and self.names[s] in SOFT and (k is None and self.lines or k is not None and len(k) == 1):
                self.free.append(s)
        self.pockets = bool(config.pockets or 'pocket' in self.names.values())
        self.near = {
            f: {
                s: np.array([
                    P.armset(name, s)[:3]
                    for name, g in FRAME.items()
                    if g == f and name in P.ARMS and not (sits and f == 'hips')
                ]).reshape(-1, 3)
                for s in 'RL'
            }
            for f in ('ground', 'hips', 'head')
        }
        for s, at in getattr(act, 'rest_at', {}).items():
            self.near['ground'][s] = np.concatenate([self.near['ground'][s], at])

        half = .10 if sits else .5 * (act.feet[1][0] - act.feet[0][0])
        self.every = float(r.uniform(9, 16) / p.weightShiftAmp * (1.45 if self.old else .8 if self.child else 1.))
        self.size = half * float(r.uniform(.42, .62)) * (.65 if self.old else 1.)
        self.tilt = float(r.uniform(.050, .085)) * (.65 if self.old else 1.)
        self.twist = float(r.uniform(-.03, .10))
        self.share = float(r.uniform(.18, .32))
        self.warp = (float(r.uniform(.05, .09)), float(r.uniform(0, tau)), float(r.uniform(.8, 2.2)))
        self.breath_hz = .20 * float(p.breathRate) * (1.12 if self.child else 1.)
        self.breath_size = float(p.breathAmp)

        self.body, self.arms, self.steps = [], {'R': [], 'L': []}, []
        self.log, self.post, self.toes, self.kicks, self.taps = [], [], [], [], []
        self.swing = (float(r.uniform(.26, .42)), r.uniform(0, tau, 4), float(r.uniform(.05, .10)))
        if hasattr(act.look, 'k'):
            self.look = P.Track([(k[0], np.array((v[0], soft_clip(float(v[1]), 1.5), v[2])), k[2])
                                 for k, v in zip(act.look.k, act.look.v)])
        else:
            self.look = act.look

        self.at = {f: {} for f in self.near}
        grid = np.arange(-1., self.duration + 2.05, .1)
        for i, s in enumerate('RL'):
            q = np.array([act.arms[i](u)[:3] for u in grid])
            calm = np.abs(np.diff(q, axis=0, append=q[-1:])).max(1) < .003
            for f, far in (('ground', .06), ('hips', .06), ('head', .03)):
                if len(self.near[f][s]):
                    on = calm & (((q[:, None] - self.near[f][s]) ** 2).sum(2).min(1) < far ** 2)
                else:
                    on = np.zeros(len(grid), bool)
                edge = np.flatnonzero(np.diff(np.r_[0, on, 0]))
                self.at[f][s] = [
                    (-9. if a == 0 else float(grid[a]),
                     self.duration + 30. if b == len(on) else float(grid[b - 1]))
                    for a, b in edge.reshape(-1, 2) if b - a > 4
                ]
        if config.allow_hands:
            self._plan_hands()
        if not sits:
            self._plan_steps()
        else:
            self._plan_seat()
        self._plan_body()
        self.body.sort(key=lambda e: e[0])

    def load(self, t):
        f, a, d = self.warp
        return float(supportSide(t + d * sin(tau * f * t + a) + 31., self.every, None, self.seed))

    def talking(self, a, b):
        return any(x < b and y > a for x, y in self.lines)

    def _do(self, name, t, rise, hold, fall, hip=(0, 0, 0), pelvis=(0, 0, 0),
            spine=(0, 0, 0), head=(0, 0, 0), swing=None, hz=1., note=True):
        self.body.append((
            float(t), float(rise), float(hold), float(fall),
            np.array((*hip, *pelvis, *spine, *head), float),
            None if swing is None else np.asarray(swing, float),
            float(hz),
        ))
        if note:
            self.log.append((round(float(t), 2), name, round(float(t + rise + hold + fall), 2)))

    def _clash(self, name, t):
        for mate in self.mates:
            mp = get_plan(mate, isinstance(mate, P.Sit))
            if mp is not None and any(n == name and abs(a - t) < 1.6 for a, n, _ in mp.log):
                return True
        return False

    def _reach(self, side, name, t, hold, swing=None, hz=1.):
        v = P.armset(P.arm(*TOUCH[name][:4], grip=TOUCH[name][4]) if name in TOUCH else name, 'L')
        v = v if side == 'L' else P.mirror(v)
        a = self.act.arms['RL'.index(side)](t)
        first = P.turned(a, v)[0]
        back = self.names[side] == 'behind'
        need = ((1.3 if back else 1.)
                * max(float(np.linalg.norm(first)) / 3.0, float(np.linalg.norm(a[:3] - v[:3])) / .62, .55)
                * float(self.r.uniform(1., 1.25)) / float(np.clip(self.p.gazeRate, .85, 1.15)))
        frame = FRAME.get(name, 'chest')
        way = np.array((.17, 0., 0.) if back else WAY.get(name, (.05, 0., .02))) * (1 if side == 'L' else -1, 1, 1)
        self.arms[side].append((
            float(t), need, float(hold), need * 1.1, v, frame, way, first,
            None if swing is None else np.asarray(swing, float), float(hz),
        ))
        return need

    def _room(self, sides, t, whole):
        if not hasattr(self, '_idle_mask'):
            at = np.arange(0., self.duration + .05, .1)
            self._idle_mask = {}
            for i, s in enumerate('RL'):
                q = np.array([self.act.arms[i](u)[:12] for u in at])
                ref = q[np.abs(q - self.act.arms[i](-8.)[:12]).max(1).argmin()]
                self._idle_mask[s] = np.abs(q - ref).max(1) < 1e-6
        on = np.logical_and.reduce([self._idle_mask[s] for s in sides])
        n = int(whole * 10) + 1
        c = np.convolve(on, np.ones(n), 'valid') if n < len(on) else np.zeros(1)
        k = np.flatnonzero((c > n - .5) & (np.arange(len(c)) >= t * 10))
        return float(k[0] / 10. + .02) if len(k) else None

    def _plan_hands(self):
        r, free, S = self.r, self.free, self.sits
        if not free:
            return
        cold = float(np.clip(self.cfg.cold, 0., 1.))
        rest = tuple(self.names[s] for s in 'RL')
        both = len(free) == 2
        edge = getattr(self.act, 'legs', '') == 'edge'
        f = {}
        if both and not S:
            f = {
                'crossed': (.9 + .4 * cold, ('crossed', 'crossed_under'), (8, 20)),
                'behind': (.5 * (1.6 if self.old else 1.), ('behind', 'behind'), (8, 18)),
                'pockets': (1. * self.pockets * (1. + .5 * cold), ('pocket', 'pocket'), (8, 22)),
                'hips': (.35, ('hip', 'hip'), (4, 9)),
                'hang': (.6, ('hang', 'hang'), (6, 14)),
                'rub': (.9 * cold, ('pray', 'pray'), (1.8, 3.2)),
                'stretch': (.30 + .2 * (self.temper == 'weary'), ('hip', 'hip'), (1.4, 2.4)),
            }
            f = {k: v for k, v in f.items() if v[1] != rest}
        if both and S and not edge:
            f = {
                'crossed': (.35 + .3 * cold, ('crossed', 'crossed_under'), (8, 18)),
                'laps': (.4, ('lap', 'lap'), (7, 16)),
                'thighs': (.4, ('thigh', 'thigh'), (7, 16)),
                'rub': (.5 * cold, ('pray', 'pray'), (1.8, 3.)),
            }
            f = {k: v for k, v in f.items()
                 if v[1] != rest and not (k in ('laps', 'thighs') and 'table' in str(rest))}
        touch = .55 if S else 1.
        one = {
            'face': (.45 * touch, 'face', (.5, 1.6)),
            'neck': (.35 * touch, 'neck', (.9, 2.4)),
            'hair': (.30 * touch * (not self.cfg.head_covered), 'head', (.7, 1.6)),
            'jacket': (.40, 'chest', (.7, 1.6)),
            'watch': (.35, 'watch', (1.1, 2.2)),
        }
        if not S:
            one.update({
                'hip': (.45, 'hip', (5, 12)),
                'pocket': (.6 * self.pockets, 'pocket', (7, 18)),
                'shade': (.35 * (self.cfg.sun and abs(self.focus) < .9), 'shade', (1.6, 3.4)),
            })
        t = float(r.uniform(.5, 10) if f else r.uniform(1, 45))
        while t < self.duration - 5.:
            pool = {k: v for k, v in {**f, **one}.items() if v[0] > 0}
            if not pool:
                break
            weights = np.array([v[0] for v in pool.values()], float)
            k = str(r.choice(list(pool), p=weights / weights.sum()))
            _, what, (lo, hi) = pool[k]
            hold = float(r.uniform(lo, hi))
            mirrored = False
            if both and self.mates and self.cfg.group and r.random() < .3:
                done = [
                    (a, n)
                    for m in self.mates
                    if getattr(m, '_idle_spec', None) and m._idle_spec.group == self.cfg.group
                    for a, n, _ in (get_plan(m, isinstance(m, P.Sit)).log if get_plan(m, isinstance(m, P.Sit)) else ())
                    if n in f and t - 3 < a < t + 8
                ]
                if done:
                    a, k = done[int(r.integers(len(done)))]
                    _, what, (lo, hi) = f[k]
                    hold = float(r.uniform(lo, hi))
                    t = a + float(r.uniform(1.8, 4.5))
                    mirrored = True
            if isinstance(what, str):
                sides = [free[0] if not both else ('R' if r.random() < (.72 if k != 'watch' else 0.) else 'L')]
            else:
                sides = ['R', 'L']
            whole = hold + 2.6
            if self.lines:
                spot = next(((a, w) for w in (whole, .5 * (whole + lo + 2.6), .7 * lo + 2.6)
                             for a in [self._room(sides, t, w)] if a is not None and a < t + 14), None)
                if spot is None:
                    t += 3.
                    continue
                t, whole = spot
                hold = whole - 2.6
            if not mirrored and self._clash(k, t):
                t += 1.9
                continue
            if (isinstance(what, str) and any(self.names[s] == what for s in sides)) or t + whole > self.duration:
                t += 2.
                continue
            swing, hz = None, 1.
            if k == 'rub':
                swing, hz = (0., .010, .022), 1.15
            elif k in ('neck', 'hair', 'face') and r.random() < .6:
                swing, hz = (.004, .014, .006), 1.2
            need = max(
                self._reach(
                    s,
                    what if isinstance(what, str) else what['RL'.index(s)],
                    t + (.09 if s == 'L' and len(sides) == 2 else 0.),
                    hold,
                    None if swing is None else np.array(swing) * (1 if s == 'R' or k != 'rub' else -1),
                    hz,
                )
                for s in sides
            )
            self.log.append((round(t, 2), k, round(t + hold + 2.1 * need, 2)))
            s = 1 if sides[0] == 'L' else -1
            if k == 'stretch':
                self._do(k, t + .3 * need, need, hold * .7, need * 1.1,
                         hip=(0, 0, .030), pelvis=(-.05, 0, 0), spine=(-.17, 0, .02 * s), head=(-.12, 0, 0), note=False)
            elif k == 'watch':
                self._do(k, t + .25 * need, need * .8, hold, need * .8,
                         spine=(.03, .05 * s, 0), head=(.36, .10 * s, 0), note=False)
            elif k in ('face', 'hair', 'neck'):
                self._do(k, t + .35 * need, need * .7, hold, need * .8,
                         spine=(.02, 0, .02 * s),
                         head=(.10 if k != 'neck' else .14, -.12 * s if k == 'neck' else .05 * s, .06 * s), note=False)
            elif k == 'jacket':
                self._do(k, t + .3 * need, need * .7, hold, need * .8, head=(.24, 0, 0), note=False)
            elif k == 'rub':
                self._do(k, t, need, hold, need, spine=(.05, 0, 0), head=(.07, 0, 0), note=False)
            elif k in ('crossed', 'behind', 'pockets', 'hips'):
                b = dict(crossed=.03, behind=-.035, pockets=.02, hips=-.02)[k] * float(r.uniform(.6, 1.4))
                self._do(k, t, need * 1.4, max(0., hold - .2 * need), need * 1.4,
                         spine=(b, 0, 0), head=(-.4 * b, 0, 0), note=False)
            t += hold + 2.1 * need + float(r.gamma(2.2, 3.4 / self.lively)) + (1.5 if k in one else 3.5)
            if k in ('face', 'neck', 'hair') and S:
                t += float(r.uniform(6, 26))

    def _plan_steps(self):
        if (not self.cfg.allow_steps or (self.cfg.elevated and self.act.lean)
                or any(n == 'rail' for n in self.names.values())):
            return
        r = self.r
        want = int(r.poisson(1.1 * self.lively * (.5 if self.old else 1.)))
        at = np.arange(1., max(2., self.duration - 3.), .1)
        if len(at) < 10:
            return
        L = np.array([self.load(t) for t in at])
        now = {0: np.zeros(3), 1: np.zeros(3)}
        last = -9.
        for t in np.sort(r.uniform(1.5, max(2., self.duration - 4.), want)):
            ok = [k for k in range(len(at) - 9)
                  if at[k] > max(t, last + 3.) and (abs(L[k:k + 9]) > .45).all() and np.ptp(L[k:k + 9]) < .12]
            if not ok or at[ok[0]] > t + 9.:
                continue
            k = ok[0]
            foot = 0 if L[k] > 0 else 1
            s = 2 * foot - 1
            new = np.array((s * r.uniform(-.012, .035), r.uniform(-.055, .065), r.uniform(-.16, .16)))
            if np.hypot(*(new - now[foot])[:2]) < .03:
                new[1] = now[foot][1] + (.05 if now[foot][1] < 0 else -.05)
            self.steps.append((float(at[k]), foot, now[foot].copy(), new, float(r.uniform(.62, .80))))
            now[foot] = new
            last = float(at[k])
            self.log.append((round(last, 2), 'step', round(last + .6, 2)))

    def feet_offsets(self, t):
        out = [np.zeros(4), np.zeros(4)]
        for a, i, old, new, d in self.steps:
            if t > a:
                u = (t - a) / d
                w = ease(u)
                out[i] = np.array((*(old + (new - old) * w), .038 * sin(pi * w) ** 2 if u < 1. else 0.))
        return out

    def _within(self, change, here):
        def chest(v):
            return frames(dict(hip=np.array((0., self.act.h + .088, v[2])),
                               pelvis=(v[0], 0., 0.), spine=(v[1], 0., 0.), head=(0., 0., 0.)))[0]
        C0 = chest(here)
        for k in (1., .8, .6, .45, .3, .15):
            C = chest(here + k * change + np.sign(change) * (.03, .06, 0.))
            if all(np.linalg.norm((C0 @ (*self.act.arms[i](-8.)[:3], 1.))[:3]
                                  - (C @ ((2 * i - 1) * .184, .25, 0., 1.))[:3]) < .635
                   for i, s in enumerate('RL') if FRAME.get(self.names[s]) == 'ground'):
                return k
        return 0.

    def _plan_seat(self):
        r, act, S = self.r, self.act, P.SEATS
        edge = act.legs == 'edge'
        here = next((k for k, v in S.items() if v is act.s), 'back')
        table = any('table' in n or n == 'fork' for n in self.names.values())
        ways = {'propped': (), 'proppedL': (), 'proppedR': (), 'back': ('upright', 'slouch', 'forward'), 'slouch': ('back', 'upright'),
                'upright': ('back', 'forward'), 'forward': ('upright', 'desk'),
                'desk': ('back', 'upright')}.get(here, ())
        ways = [w for w in ways
                if not (table and w in ('forward', 'slouch'))
                and not (edge and w in ('back', 'slouch'))
                and not (w in ('forward', 'desk')
                         and (act.legs.startswith('cross') or act.legs == 'four'
                              or {'lap', 'thigh'} & set(self.names.values())))]

        def vec(w):
            return np.array((S[w]['tilt'], S[w]['spine'], S[w].get('dz', 0.)))

        if ways and not act.legs.startswith('cross'):
            t = float(r.uniform(4., max(5., min(50. / max(.7, self.lively), self.duration - 7.))))
            while t < self.duration - 6.:
                w = str(r.choice(ways))
                part = float(r.uniform(.55, 1.))
                hold = float(r.uniform(9., 24.))
                up = float(r.uniform(1.2, 1.9))
                part *= self._within(part * (vec(w) - vec(here)), vec(here))
                if part < .2:
                    break
                self.post.append((t, up, hold, float(r.uniform(1.3, 2.)), part * (vec(w) - vec(here))))
                self.log.append((round(t, 2), 'seat', round(t + up, 2)))
                t += up + hold + float(r.uniform(12., 30.))
        if act.legs in ('apart', 'open', 'back', 'ahead') and not table and r.random() < .55 * self.lively:
            moves = [k[0] for k in act.feet.k[1:]]
            t = float(r.uniform(3., max(4., self.duration - 14.)))
            if all(abs(t - m) > 4. for m in moves):
                stop = min([m - 2.2 for m in moves if m > t] + [self.duration - 3.])
                if stop - t > 6.:
                    foot = int(r.integers(2))
                    far = float(r.uniform(.08, .17))
                    hold = min(float(r.uniform(6., 15.)), stop - t - 2.)
                    v = act.steps(t)[8 * foot:8 * foot + 3]
                    back = act.s.get('dz', 0.) + min([0.] + [q[4][2] for q in self.post])
                    far = min(far, sqrt(max(0., (.975 * (THIGH + SHIN)) ** 2
                                            - (v[0] - (2 * foot - 1) * .092) ** 2
                                            - (act.h + .088 - v[1]) ** 2)) + back - v[2])
                    if far > .05:
                        self.kicks.append((t, foot, far, hold))
                        self.log.append((round(t, 2), 'leg', round(t + 1.1, 2)))
        if act.legs in ('apart', 'open', 'back') and self.temper in ('restless', 'alert', 'warm') and r.random() < .6:
            t = float(r.uniform(2., max(3., self.duration - 12.)))
            d = float(r.uniform(2.5, 5.))
            foot = int(r.integers(2))
            if (all(abs(t + d / 2. - m) > d / 2. + 2.4 for m in [k[0] for k in act.feet.k[1:]])
                    and all(f != foot or t > a + h + 3. or t + d < a - .5 for a, f, _, h in self.kicks)):
                self.taps.append((t, d, foot, float(r.uniform(1.0, 1.35))))
                self.log.append((round(t, 2), 'tap', round(t + d, 2)))

    def _plan_body(self):
        r, S = self.r, self.sits
        busy = sorted(
            q for e in self.body
            for q in ([(e[0] - .2, e[0] + e[1] + e[2] + e[3])] if e[2] < 4.
                      else [(e[0] - .2, e[0] + e[1]), (e[0] + e[1] + e[2], e[0] + e[1] + e[2] + e[3])])
        )
        talk_ = len(self.lines) > 2
        cold = float(np.clip(self.cfg.cold, 0., 1.))
        read = self.act.look(5.)[0] > .22
        held = bool({'rail', 'table', 'edge', 'lean', 'back_of_chair', 'rest'} & set(self.names.values()))
        slow = .8 / float(self.p.gazeRate)
        kinds = {'glance': 2.4, 'turn': 1.5, 'down': .7, 'settle': .9, 'sway': .9, 'lean': .5,
                 'far': .8 * (abs(self.focus) < 1.1)}
        if talk_:
            kinds.update(nod=2.2, lean=.8, laugh=.30, far=.25, turn=.6, glance=1.4, down=.4)
        if read:
            kinds.update(down=.0, glance=1.8)
        if not S and not talk_:
            kinds['toes'] = .25 + .5 * cold + .4 * self.child
        if self.temper == 'weary':
            kinds.update(settle=1.5, down=1.2)
        t, side = float(r.uniform(-.5, 2.)), int(r.choice((-1, 1)))
        for a, _ in self.lines:
            if r.random() < .30 and all(a + 1.8 < x or a - .4 > y for x, y in busy):
                self._do('turn of talk', a - .35, .7, float(r.uniform(.8, 2.4)), .9,
                         hip=(0, 0, .010 * (not S)),
                         spine=(r.uniform(.03, .08), r.uniform(-.06, .06), r.uniform(-.03, .03)),
                         head=(-.03, 0, 0))
                busy = sorted(busy + [(a - .4, a + 1.4)])
        while t < self.duration:
            b = next((y for x, y in busy if x < t < y), None)
            if b is not None:
                t = b + float(r.uniform(.2, 1.2))
                continue
            free = min([x for x, _ in busy if x > t] + [self.duration + 9.]) - t
            own = self.talking(t - .2, t + 1.6)
            pool = {k: v for k, v in kinds.items()
                    if v > 0 and not (own and k in ('nod', 'glance', 'turn', 'far', 'down', 'laugh'))}
            weights = np.array(list(pool.values()), float)
            k = str(r.choice(list(pool), p=weights / weights.sum()))
            if self._clash(k, t) and k in ('turn', 'far', 'toes', 'laugh', 'down'):
                t += .8
                continue
            side = -side if r.random() < .68 else side
            amp = float(self.p.gazeAmp)

            def turn_dur(angle):
                return 1.15 * float(planHeadTurnDuration(abs(angle), Obj(vigor=min(1.2, float(self.p.gazeRate)))))

            if k == 'glance':
                a = side * r.uniform(.28, .62) * amp
                hold = min(2.4, r.uniform(.5, 2.) * slow)
                e = (turn_dur(a), hold, turn_dur(a) * 1.15)
                arg = dict(head=(r.uniform(-.10, .12) - (.22 if read else 0.), .80 * a, .06 * a),
                           spine=(0., .20 * a, 0.))
            elif k in ('turn', 'far'):
                a = self.focus + r.uniform(-.35, .35) if k == 'far' else side * r.uniform(.55, 1.05) * amp
                a = float(np.clip(a, -1.15, 1.15))
                if abs(a) <= .3:
                    a = .3 * (1. if a >= 0 else -1.)
                q = .55 if held or S else 1.
                hold = min(2.6, r.uniform(1.3, 3.6) * slow)
                e = (1.45 * turn_dur(a), hold, 1.55 * turn_dur(a))
                arg = dict(head=(r.uniform(-.06, .05) - (.25 if read else 0.), (.58 + .12 * (1. - q)) * a, .04 * a),
                           spine=(-.01, .28 * q * a, -.02 * a), pelvis=(0., .14 * q * a * (not S), 0.))
            elif k == 'down':
                hold = min(2.4, r.uniform(.8, 2.6) * slow)
                e = (.75, hold, .85)
                arg = dict(head=(r.uniform(.24, .42), side * r.uniform(0, .22), 0.),
                           spine=(r.uniform(.03, .07), 0., 0.))
            elif k == 'settle':
                hold = r.uniform(1.2, 2.8)
                e = (.9, hold, 1.3)
                arg = dict(hip=(0., -.010 * (not S), 0.), pelvis=(.03 * (not S), 0., side * .02 * S),
                           spine=(r.uniform(.045, .09), side * r.uniform(0, .05), side * r.uniform(.02, .05)),
                           head=(-.02, side * r.uniform(.05, .22), side * .05))
            elif k == 'sway':
                hold = r.uniform(1., 3.)
                d = int(r.choice((-1, 1)))
                e = (1.2, hold, 1.4)
                arg = dict(hip=(0., 0., d * r.uniform(.014, .026) * (not S)), pelvis=(d * .012, 0., 0.),
                           spine=(d * r.uniform(.02, .035) + (.03 * d if S else 0.), side * .05, side * .03),
                           head=(-.02 * d, side * r.uniform(.12, .26), 0.))
            elif k == 'lean':
                hold = r.uniform(1.2, 3.)
                e = (.85, hold, 1.1)
                q = .6 if held else 1.
                arg = dict(hip=(0., 0., -.012 * (not S)), pelvis=(.04 * (not S), 0., 0.),
                           spine=(q * r.uniform(.07, .14), side * .05, side * .02),
                           head=(-.06, side * r.uniform(.05, .18), side * .03))
            elif k == 'nod':
                n = int(r.integers(1, 4))
                hz = r.uniform(.95, 1.35)
                e = (.30, max(.05, n / hz - .6), .35)
                arg = dict(head=(.05, 0., side * .03), swing=(0.,) * 9 + (r.uniform(.07, .13), 0., 0.), hz=hz)
            elif k == 'laugh':
                hz = r.uniform(1.0, 1.3)
                hold = r.uniform(.8, 1.6)
                e = (.45, hold, .7)
                arg = dict(spine=(r.choice((-.10, .12)), 0., side * .03),
                           head=(-.10, side * .12, side * .05),
                           swing=(0.,) * 6 + (.045, 0., 0., .05, 0., 0.), hz=hz)
            else:  # toes
                n = int(r.integers(1, 4))
                hz = r.uniform(.7, 1.)
                e = (.25, max(.05, n / hz - .5), .25)
                arg = {}
                self.toes.append((t, n / hz, hz, float(r.uniform(.16, .30))))
            if sum(e) > free:
                if free > 1.5:
                    self._do('glance', t, .35, max(.05, free - 1.1), .45, head=(.02, side * .26, 0.))
                    t += free
                    continue
                t += free + .05
                continue
            if k in ('glance', 'turn', 'far', 'down') and not own and self.lines:
                nxt = min([a for a, _ in self.lines if a > t] + [1e9])
                if t + sum(e[:2]) > nxt:
                    e = (e[0], max(.1, nxt - t - e[0]), e[2])
            self._do(k, t, *e, **arg)
            t += sum(e) + float(np.clip(r.gamma(2., .85 * slow), .35, 2.0))

    def offsets(self, t):
        o = np.zeros(12)
        for t0, rise, hold, fall, v, sw, hz in self.body:
            if t0 > t:
                break
            if t < t0 + rise + hold + fall:
                w = window(t, t0, rise, hold, fall)
                o += w * v if sw is None else w * (v + sin(tau * hz * (t - t0)) * sw)
        return o

    def speech(self, t):
        return max([ease((t - a + .15) / .35) * ease((b + .25 - t) / .4)
                    for a, b in self.lines if a - .2 < t < b + .3], default=0.)

    def breath(self, t):
        f, a, _ = self.warp
        return self.breath_size * (evalBreathCycle(t + .35 * sin(tau * f * 1.3 * t + 2 * a),
                                                   Obj(rateHz=self.breath_hz, phaseOffset=self.p.u[0])).breath - .4)

    def _close(self, f, s, t):
        return max([ease((t - a + .7) / .7) * ease((b + .7 - t) / .7) for a, b in self.at[f][s]], default=0.)

    def still(self, t):
        a = .55 * max([window(t, *e[:4]) for s in 'RL' for e in self.arms[s]
                       if e[5] == 'head' and e[0] < t < e[0] + e[1] + e[2] + e[3]], default=0.)
        b = .8 * max([ease((t - x + 1.) / .9) * ease((y + 1. - t) / .9)
                      for s in 'RL' for x, y in self.at['head'][s] if y - x < 8.], default=0.)
        return 1. - max(a, b)

    def hands(self, p, ref, t):
        C1, H1, K1 = frames(p)
        C0, H0, K0 = ref
        turn = np.linalg.inv(C1)
        G = {'ground': turn @ C0, 'hips': turn @ H1 @ np.linalg.inv(H0) @ C0,
             'head': K1 @ np.linalg.inv(K0), 'chest': None}
        out = []
        for i, s in enumerate('RL'):
            a = p['arms'][i]
            for f in self.at:
                k = self._close(f, s, t)
                if k > 0.:
                    a = carry(a, G[f], k)
            for t0, rise, hold, fall, v, f, way, first, sw, hz in self.arms[s]:
                if t0 < t < t0 + rise + hold + fall:
                    k = window(t, t0, rise, hold, fall)
                    v_use = carry(v, G[f], 1.) if G[f] is not None else v
                    if sw is not None:
                        v_use = v_use.copy()
                        v_use[:3] += (ease((t - t0 - .8 * rise) / .3)
                                      * ease((t0 + rise + hold + .2 * fall - t) / .3)
                                      * sin(tau * hz * (t - t0)) * sw
                                      * np.array((1 if s == 'L' else -1, 1, 1)))
                    a = swing_to(a, v_use, k, way, first)
            out.append(a)
        return out


def attach_idle(act, config=None, **kwargs):
    """Attach varied idle behaviour to a `Stand` or `Sit` act and return its `IdlePlan`."""
    cfg = config if isinstance(config, IdleConfig) else IdleConfig(**kwargs)
    act._idle_spec = cfg
    act._idle_plan = None
    return get_plan(act, isinstance(act, P.Sit))


def get_plan(act, sits):
    cfg = getattr(act, '_idle_spec', None)
    if cfg is None or not cfg.enabled:
        return None
    key = (len(act.lines), *map(id, act.arms), cfg.enabled, cfg.allow_steps, cfg.allow_hands, cfg.duration)
    old = getattr(act, '_idle_plan', None)
    if old is None or old[0] != key:
        act._idle_plan = (key, None)
        act._idle_plan = (key, IdlePlan(act, sits, cfg))
    return act._idle_plan[1]


def stand(act, p, t):
    """Layer varied idle movement onto a standing pose while keeping planted feet anchored."""
    plan = get_plan(act, False)
    if plan is None:
        return p
    n = act.n
    h = plan.look(t)
    late = soft_clip(float(plan.look(t - .14)[1]), 1.1)
    L = plan.load(t)
    m = plan.still(t)
    o = plan.offsets(t) * m
    br = plan.breath(t)
    sp = plan.speech(t)
    tip = plan.tilt * L
    F = plan.feet_offsets(t)
    mid = .5 * (F[0] + F[1])
    feet = [f.copy() for f in act.feet]
    rise = 0.
    for a, d, hz, big in plan.toes:
        if a < t < a + d:
            rise = big * sin(pi * hz * (t - a)) ** 2
    for i, f in enumerate(feet):
        f[[0, 2]] += F[i][:2]
        f[1] += F[i][3]
        f[3] += F[i][2]
        c = rise + (.35 * F[i][3] / .038 if F[i][3] > 0 else 0.)
        if c > 0.:
            k = ANKLE * sin(c) + BALL * (1. - cos(c))
            f[1] += ANKLE * cos(c) + BALL * sin(c) - ANKLE
            f[0] += k * sin(f[3])
            f[2] += k * cos(f[3])
            f[4] += c
    turn_ = plan.share * late
    if plan.names['R'] == 'rail' or plan.names['L'] == 'rail':
        turn_ *= .5
    hip = np.array((plan.size * L + .7 * mid[0] + .0035 * n(t, 0), 0.,
                    .012 + .7 * mid[1] + .007 * n(t, 2))) + o[:3]
    pelvis = np.array((.02 + .010 * n(t, 3), plan.twist * L + .018 * n(t, 4), tip)) + o[3:6]
    spine = np.array((.03 + act.lean - .020 * br + .014 * n(t, 5) + .03 * sp,
                      turn_ - .6 * plan.twist * L + .022 * n(t, 6), -1.25 * tip)) + o[6:9]
    R = rotation(*pelvis)
    y = []
    for i, f in enumerate(feet):
        q = R @ np.array(((2 * i - 1) * .092, 0., 0.))
        dx, dz = hip[0] + q[0] - f[0], hip[2] + q[2] - f[2]
        y.append(f[1] + sqrt(max(LEG ** 2 - dx * dx - dz * dz, .3)) - q[1])
    s = .004
    top = (-s * np.log(np.exp(-(y[0] - y[1]) / s) + 1.) + y[1]
           if y[0] > y[1] else -s * np.log(np.exp(-(y[1] - y[0]) / s) + 1.) + y[0])
    hip[1] += top - .0025 * abs(n(t, 1))
    yaw = float(soft_clip(soft_clip(m * h[1] + o[10], 1.5) - spine[1] + o[7] - pelvis[1] + o[4], 1.2))
    head = np.array((
        h[0] - .6 * act.lean + .018 * n(t, 7) + o[9] + .055 * sp * n(4. * t, 7),
        yaw + .045 * sp * n(2.7 * t, 8),
        .025 * n(t, 8) + .2 * tip + o[11] + .03 * sp * n(2.2 * t, 3),
    ))
    q = dict(hip=hip, pelvis=pelvis, spine=spine, head=head, feet=feet, arms=p['arms'])
    ref = frames(dict(hip=np.array((0., .9235, .012)), pelvis=(.02, 0., 0.),
                      spine=(.03 + act.lean, 0., 0.), head=(-.6 * act.lean, 0., 0.)))
    q['arms'] = plan.hands(q, ref, t)
    return q


def within_reach(act, plan, q, still, side, t):
    """Let the trunk of someone leaning on a hand move only as far as that arm allows, so the palm never leaves its place.

    `still` is the seat without any movement; `q` is changed in place.
    """
    w = plan._close('ground', side, t)
    if w <= 0.:
        return
    i = 'RL'.index(side)
    a = act.arms[i](t)
    palm = (frames(still)[0] @ np.r_[a[:3], 1.])[:3]
    shoulder = np.array((-.184 if side == 'R' else .184, .25, 0., 1.))
    keys = ('hip', 'pelvis', 'spine')

    def at(k):
        return {n: still[n] + k * (q[n] - still[n]) for n in keys}

    def far(k):
        return float(np.linalg.norm((frames(dict(at(k), head=(0., 0., 0.)))[0] @ shoulder)[:3] - palm))

    q['arms'][i][:3] += w * (a[:3] - q['arms'][i][:3])
    d = far(1.)
    d -= .003 * np.log1p(np.exp(min(50., (d - .6545) / .003)))      # the arm of the reference figure ends at .658 m
    lo, hi = 0., 1.
    for _ in range(14):
        k = .5 * (lo + hi)
        lo, hi = (k, hi) if far(k) < d else (lo, k)
    new = at(1. - (1. - lo) * w)
    q['head'] = q['head'] + (0., float(q['spine'][1] - new['spine'][1]), 0.)
    q.update(new)


def sit(act, p, t):
    """Layer varied idle movement onto a seated pose while keeping the pelvis seated."""
    plan = get_plan(act, True)
    if plan is None:
        return p
    n = act.n
    s = act.s
    h = plan.look(t)
    late = soft_clip(float(plan.look(t - .14)[1]), 1.1)
    m = plan.still(t)
    o = plan.offsets(t) * m
    br = plan.breath(t)
    sp = plan.speech(t)
    L = plan.load(t) * .55
    tilt, bend, dz, roll = act.seat(t)
    slide = 0.
    f = [x.copy() for x in p['feet']]
    held = any(plan.names[k] in ('edge', 'lean', 'back_of_chair', 'rest') for k in 'RL')
    for t0, rise, hold, fall, v in plan.post:
        if t0 < t < t0 + rise + hold + fall:
            w = window(t, t0, rise, hold, fall)
            tilt, bend, dz = tilt + w * v[0], bend + w * v[1], dz + w * v[2]
            slide = 4. * w * (1. - w)
    turn_ = plan.share * late * (.5 if held else 1.)
    base = act.h + .088
    lean = .012 * n(.6 * t, 6)
    hip = np.array((.010 * L, base + .006 * slide * (abs(dz) > .01), dz))
    pelvis = np.array((tilt + .4 * lean + .35 * o[6], .02 * L, .030 * L)) + o[3:6]
    spine = np.array((bend + lean - .020 * br + .014 * n(t, 1) + .65 * o[6] + .025 * sp,
                      turn_ + .03 * n(t, 2) + o[7], -.032 * L + o[8] + roll))
    yaw = float(soft_clip(soft_clip(m * h[1] + o[10], 1.5) - turn_, 1.2))
    head = np.array((
        h[0] - (tilt + bend + lean) * .75 + .018 * n(t, 3) + o[9] - .2 * o[6] + .05 * sp * n(4. * t, 7),
        yaw + .045 * sp * n(2.7 * t, 8),
        .030 * n(t, 4) + o[11] + .03 * sp * n(2.2 * t, 3),
    ))
    if act.legs == 'edge':
        hz, a, big = plan.swing
        g = act.steps(t)
        f = [g[:8].copy(), g[8:].copy()]
        for i in (0, 1):
            e = ease(-.15 + 1.1 * n(.30 * t, 2 + i))    # legs over an edge hang still most of the time
            y = tau * hz * (1. + .12 * i) * t + a[i] + .6 * n(.5 * t, 5 + i)
            f[i][2] += big * e * sin(y)
            f[i][4] += .20 * e * sin(y + .8) + .05 * n(t, 4 + i)
    else:
        for t0, i, far, hold in plan.kicks:
            if t0 < t < t0 + 1.05 + hold + 1.1:
                w = window(t, t0, 1.05, hold, 1.1)
                f[i][2] += far * w
                f[i][1] += .034 * sin(pi * w)
        for t0, d, i, hz in plan.taps:
            if t0 < t < t0 + d:
                c = .21 * ease((t - t0) / .4) * ease((t0 + d - t) / .4) * sin(pi * hz * (t - t0)) ** 2
                f[i][4] -= c
                f[i][1] += .050 * sin(c) + ANKLE * (cos(c) - 1.)
                b = ANKLE * sin(c) - .050 * (1. - cos(c))
                f[i][0] -= b * sin(f[i][3])
                f[i][2] -= b * cos(f[i][3])
    q = dict(hip=hip, pelvis=pelvis, spine=spine, head=head, feet=f, arms=p['arms'])
    still = dict(hip=np.array((0., base, s.get('dz', 0.))),
                 pelvis=np.array((s['tilt'], 0., 0.)), spine=np.array((s['spine'], 0., s.get('roll', 0.))),
                 head=(-(s['tilt'] + s['spine']) * .75, 0., 0.))
    for side in getattr(act, 'rest_at', {}):
        within_reach(act, plan, q, still, side, t)
    q['arms'] = plan.hands(q, frames(still), t)
    return q
