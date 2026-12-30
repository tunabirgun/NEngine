# SPDX-License-Identifier: GPL-3.0-or-later
"""Grips for a `solver.person.Person`: starts from the engine's own fit (`fit_grasp`, `fitVesselHold`, `HAND_POSES`) and closes
palm, fingers and thumb on the real mesh of the thing. Hand frame: wrist origin, +Z along the fingers, +Y out of the back, thumb at +X (right)."""
from dataclasses import dataclass

import numpy as np
from mathutils.bvhtree import BVHTree

from .hands import DIGITS, hand_joints
from .person import _swing, _unit

BONE = {'thumb': 'thumb', 'index': 'index', 'middle': 'middle', 'ring': 'ring', 'little': 'pinky'}
MIRROR = np.diag((-1., 1., 1.))


def winding(points, tri):
    """How often a surface goes around each point: about 1 inside, 0 outside, also when an end is open."""
    a, b, c = (tri[None, :, i]-points[:, None] for i in range(3)); la, lb, lc = (np.linalg.norm(x, axis=2) for x in (a, b, c)); dot = lambda x, y: np.einsum('ijk,ijk->ij', x, y)
    return abs(2*np.arctan2(dot(a, np.cross(b, c)), la*lb*lc+dot(a, b)*lc+dot(b, c)*la+dot(c, a)*lb).sum(1))/(4*np.pi)


class Solid:
    """Closed parts of a thing; `gap` is the signed distance in metres, negative inside."""
    def __init__(self, parts): self.parts = [(BVHTree.FromPolygons(np.asarray(p).tolist(), np.asarray(f).tolist()), np.asarray(p)[np.asarray(f)]) for p, f in parts]
    def gap(self, points, far=.06):
        out = np.full(len(points), far)
        for tree, tri in self.parts:
            d = np.array([far if (h := tree.find_nearest(p, far))[0] is None else h[3] for p in points.tolist()]); near = np.flatnonzero(d < .05)
            if len(near): near = near[winding(points[near], tri) > .5]; d[near] *= -1
            out = np.minimum(out, d)
        return out


class PersonHand:
    """Skin of one hand in its own frame for any of the 21 joint angles."""
    def __init__(self, person, side='R'):
        self.side, self.sign = side, 1 if side == 'L' else -1; P = person; n = P.names; long = 'left' if side == 'L' else 'right'; self.turn = P.palms[side].T; self.wrist = P.rest[long+'_hand']
        w = np.array([P.weights[i] if k.startswith(long+'_hand') else 0*P.weights[i] for i, k in enumerate(n)]); use = np.flatnonzero(w.sum(0) > .5); self.v = P.vertices[use]; w = w[:, use]/w[:, use].sum(0); self.use = use; self.chain = []; self.w = [w.sum(0)]
        for d in DIGITS:
            for k in (1, 2, 3): a, b = (P.rest[f'{long}_hand_{BONE[d]}_{i}'] for i in (k, k+1)); self.chain.append((d, k, a, _unit(b-a))); self.w.append(w[n.index(f'{long}_hand_{BONE[d]}_{k}')])
        self.w[0] = self.w[0]-sum(self.w[1:]); near = lambda d: sum(self.w[1+i] for i, c in enumerate(self.chain) if c[0] == d) > .6; self.digit = {d: np.flatnonzero(near(d)) for d in DIGITS}; self.palm = np.flatnonzero(self.w[0] > .6); self.ball = np.flatnonzero(self.w[1] > .6); self.tip = {d: np.flatnonzero(self.w[3+3*i] > .6) for i, d in enumerate(DIGITS)}

    def skin(self, angles):
        j = hand_joints(np.eye(4), self.side, self.sign, angles); out = self.w[0][:, None]*((self.v-self.wrist)@self.turn.T); last = {}
        for (d, k, at, along), w in zip(self.chain, self.w[1:]):
            r0, p0, a0 = last.get(d, (self.turn, np.zeros(3), self.wrist)); p = p0+r0@(at-a0); r = _swing(r0@along, j[f'hand{self.side}_{d}{k}'][:3, 2])@r0; last[d] = r, p, at; out += w[:, None]*((self.v-at)@r.T+p)
        return out


@dataclass(frozen=True)
class Grip:
    """angles: 21 joints. place: thing -> hand frame, 4x4. gaps: metres, thumb to little, palm."""
    angles: np.ndarray
    place: np.ndarray
    gaps: dict

    def mirrored(self): m = self.place.copy(); m[:3, :3] = MIRROR@m[:3, :3]@MIRROR; m[0, 3] *= -1; return Grip(self.angles, m, self.gaps)


def close(hand, angles, place, parts, *, active='01234', palm=True, wrap=True, thumb=True, press=.0008, rounds=2):
    """Bring the hand onto the thing. `active` = digits that hold it; the others keep clear. `wrap` bends joint after joint, else the finger bends as one."""
    from ..engine.characters.hand_model import HAND_JOINT_LIMITS
    q = np.asarray(angles, float).copy(); place = np.asarray(place, float).copy(); lim = np.asarray(HAND_JOINT_LIMITS, float); D = np.radians
    move = lambda: Solid([(np.asarray(p)@place[:3, :3].T+place[:3, 3], f) for p, f in parts]); body = move()
    room = lambda a, i: body.gap(hand.skin(a)[hand.digit[DIGITS[i]]]).min()
    def bend(a, i, joints, lo, hi):
        """Largest bend between lo and hi (added to the joints) that does not go into the thing."""
        def at(u): b = a.copy(); b[joints] = np.clip(a[joints]+u, lim[joints, 0], lim[joints, 1]); return b
        us = np.linspace(lo, hi, 14); last = lo
        for u in us:
            if room(at(u), i) < -press: break
            last = u
        else: return at(hi)
        a_, b_ = last, u
        for _ in range(7): m = (a_+b_)/2; a_, b_ = (m, b_) if room(at(m), i) >= -press else (a_, m)
        return at(a_)
    for turn in range(rounds):
        if palm:                                            # seat the thing against the palm
            for _ in range(4):
                g = body.gap(hand.skin(q)[np.r_[hand.palm, hand.ball]]).min(); place[1, 3] += np.clip(g+press, -.02, .02); body = move()
                if abs(g+press) < .0004: break
        for i in range(1, 5):
            o = 4*i; J = [o, o+2, o+3]
            if str(i) not in active:                        # keep clear by 3 mm
                for _ in range(20):
                    if room(q, i) > .003: break
                    q[J] = np.clip(q[J]-D(4), lim[J, 0], lim[J, 1])
                continue
            if wrap: q[J] = np.minimum(q[J], D((8, 8, 5))); q = bend(q, i, [o], 0, D(80)); q = bend(q, i, [o+2], 0, D(100)); q = bend(q, i, [o+3], 0, D(60))
            else: q = bend(q, i, J, D(-45), D(45))
        if thumb: q = _thumb(hand, q, body, lim, '0' in active, press)
    v = hand.skin(q); gaps = {d: float(body.gap(v[hand.digit[d]]).min()) for d in DIGITS}; gaps['palm'] = float(body.gap(v[hand.palm]).min()); return Grip(q, place, gaps)


def _thumb(hand, q, body, lim, holds, press):
    """Nearest thumb posture whose pad lies on the thing, clear of the other digits."""
    seed = q[:4].copy(); others = np.concatenate([hand.digit[d] for d in DIGITS[1:]]); mine = hand.digit['thumb']; tip = np.isin(mine, hand.tip['thumb'])
    def cost(x):
        a = q.copy(); a[:4] = np.clip(x, lim[:4, 0], lim[:4, 1]); v = hand.skin(a); g = body.gap(v[mine]); free = np.sqrt(((v[mine][::3, None]-v[others][None, ::3])**2).sum(2)).min(); deep = max(0, -g.min()-press)
        return (60*(abs(g[tip].min()+press/2) if holds else max(0, .003-g.min()))+120*deep+80*max(0, .004-free)+.02*np.abs(x-seed).sum()+10*np.abs(x-a[:4]).sum()), a
    best, a = cost(seed); x = seed; step = np.radians((22, 22, 18, 18))
    while step[0] > np.radians(.6):
        found = False
        for k in range(4):
            for s in (-1, 1):
                y = x.copy(); y[k] += s*step[k]; c, b = cost(y)
                if c < best-1e-6: best, a, x, found = c, b, y, True
        if not found: step = step/2
    return a
