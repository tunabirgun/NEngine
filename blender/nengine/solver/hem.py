# SPDX-License-Identifier: MIT
"""Skirts and coat tails: a ring of short chains that hangs from the hips, lags behind and is pushed by the legs."""
import numpy as np
from numpy.linalg import norm

GRAVITY = np.array((0., -9.81, 0.)); DEEP = 1.


def cage(hem, columns, rows):
    """Rest points (columns, rows+1, 3) of the hem bones, from `tailor.extend`."""
    th = hem['theta']; order = np.argsort(hem['th'] % (2*np.pi)); a = (hem['th'] % (2*np.pi))[order]
    ring = lambda r: np.interp(th, a, r[order], period=2*np.pi)
    top, low = ring(hem['r']), ring(hem['rb']); t = np.linspace(0, 1, rows+1)[None, :]
    r = top[:, None]*(1-t)+low[:, None]*t; y = hem['top']+(hem['bottom']-hem['top'])*t
    return np.stack((r*np.sin(th)[:, None], np.broadcast_to(y, r.shape), hem['cz']+r*np.cos(th)[:, None]), -1)


def _panels(c, k, use):
    # Bilinear cloth samples, including chain edges but never across a slit.
    col, row, u, v = np.indices((c, k, 4, 5)).reshape(4, -1)
    keep = (use[col] | (u == 0)) & ((row == 0) | (v > 0))
    u, v = u/4, v/4
    weights = np.stack(((1-u)*(1-v), (1-u)*v, u*(1-v), u*v), 1)
    a, b = col*(k+1)+row, (col+1)%c*(k+1)+row
    return np.stack((a, a+1, b, b+1), 1)[keep], weights[keep], (v == 0)[keep]


def _contain(x, goal, legs, radii, panels, gap):
    """Position Based Dynamics (J. Vis. Commun. Image R. 18, 2007).
    Project cage panels out of tapered legs, including a knee already past the cloth.
    """
    indices, weight, pinned = panels
    outward = goal - goal.mean(0)
    outward /= np.maximum(norm(outward, axis=2, keepdims=True), 1e-8)
    outward = outward.reshape(-1, 3)
    n = np.einsum('ij,ijk->ik', weight, outward[indices])
    n /= norm(n, axis=1, keepdims=True)
    p = legs[:, :-1].reshape(4, 3)
    axis = legs[:, 1:].reshape(4, 3) - p
    lengths = (axis*axis).sum(1)
    if (lengths <= 0.).any() or not np.isfinite(lengths).all():
        raise ValueError('Invalid leg for cloth clearance')
    r = np.tile(radii.max(1), 2).reshape(2, 3)
    start, slope = r[:, :2].ravel(), np.diff(r, axis=1).ravel()
    out = x.copy().reshape(-1, 3)
    for iteration in range(7):
        d = np.einsum('ij,ijk->ik', weight, out[indices])[:, None] - p
        t = np.clip((d*axis).sum(2)/lengths, 0., 1.)
        d -= t[..., None]*axis
        along = (d*n[:, None]).sum(2)
        room = (start + slope*t + gap)**2 - (d*d).sum(2) + along**2
        need = np.where(room > 0, np.sqrt(np.maximum(room, 0))-along, 0.).max(1)
        hit = need > .0001
        if (hit & pinned).any():
            raise ValueError('Not enough room at the pinned waist. Widen the cut')
        if not hit.any():
            break
        if iteration == 6:
            raise ValueError('Insufficient panel clearance. Widen the cut')
        push = np.zeros(len(out))
        np.maximum.at(push, indices[hit], np.where(weight[hit] > 0, need[hit, None], 0.))
        push[::x.shape[1]] = 0.  # waist stays pinned
        out += outward*push[:, None]
    return out.reshape(x.shape)


def swing(rest, hips, legs, dt, *, radius=(.130, .100, .080), stiff=.05, drag=.035, steps=3, open_at=None, warm=30, air=None, bind=None, clearance=None):
    """hips: (n,4,4) maps from rest to world. legs: (n,2,3,3) hip, knee and ankle of both legs. Returns maps (n, columns*rows, 4, 4).
    radius: the dressed leg at hip, knee and ankle, or for each of them its size in even directions around the leg (3, m): from ahead over the outer side to the back.
    bind: the same leg joints (2, 3, 3) in the rest pose; then no point is pushed further from a leg than the cut of the cloth has it.
    clearance: optional extra panel gap in metres. Uses the widest radius at each joint,
    allowing free panels to stretch beyond the cut. A tight pinned waist raises ValueError.
    air(i, x, v), if given: acceleration by the wind on the points x (columns, rows+1, 3) that move with v, at moment i."""
    c, k = rest.shape[0], rest.shape[1]-1; n = len(hips); h = dt/steps; out = np.empty((n, c*k, 4, 4))
    seg = norm(np.diff(rest, axis=1), axis=2); ring = norm(np.roll(rest, -1, 0)-rest, axis=2)[:, 1:]
    use = np.ones(c, bool)
    if open_at is not None: use[open_at] = False
    if clearance is not None:
        if not 0 <= clearance < np.inf:
            raise ValueError('Expected nonnegative garment clearance')
        panels = _panels(c, k, use)
    at = lambda i: np.einsum('ij,ckj->cki', hips[i][:3, :3], rest)+hips[i][:3, 3]
    x = at(0); v = np.zeros_like(x); R = np.asarray(radius, float); R = R[:, None] if R.ndim == 1 else R; ways = R.shape[1]; cut = {}
    for a in range(2 if bind is not None else 0):
        for b in range(2):
            p, axis = bind[a][b], bind[a][b+1]-bind[a][b]
            for shift, y in enumerate((rest[:, 1:], .5*(rest[:, 1:]+rest[:, :-1]), .5*(rest[:, 1:]+np.roll(rest[:, 1:], -1, 0)))): t = np.clip((y-p)@axis/(axis@axis), 0, 1); cut[a, b, shift] = norm(y-(p+t[..., None]*axis), axis=2)-.002
    last = hips[0], legs[0]
    for i in range(-warm, n):
        j = max(i, 0); goal = at(j)
        for s in range(steps):
            u = (s+1)/steps; L = last[1]+(legs[j]-last[1])*u
            pin = goal if i <= 0 else before+(goal-before)*u
            old = x.copy(); v += h*(GRAVITY if air is None else GRAVITY+air(max(i-1+u, 0), x, v)); v *= (1-drag); x = x+h*v; x[:, 0] = pin[:, 0]
            x[:, 1:] += stiff*np.linspace(1.6, .7, k)[None, :, None]*(pin[:, 1:]-x[:, 1:])       # the cut of the cloth keeps its bell
            for _ in range(4):
                for r in range(1, k+1):                                      # length of each chain
                    d = x[:, r]-x[:, r-1]; l = norm(d, axis=1)[:, None]; x[:, r] = x[:, r-1]+d/l*seg[:, r-1:r]
                d = np.roll(x[:, 1:], -1, 0)-x[:, 1:]; l = norm(d, axis=2); e = np.where(l > ring*1.04, (l-ring*1.04)/l, np.where(l < ring*.45, (l-ring*.45)/np.maximum(l, 1e-6), 0.))*.5
                e[~use] = 0; d *= e[..., None]; x[:, 1:] += d; x[:, 1:] -= np.roll(d, 1, 0)
                for a in range(2):
                    for b in range(2):
                        p, q = L[a, b], L[a, b+1]; axis = q-p; ll = axis@axis
                        for shift in (0, 1, 2):                              # joints, the middle of each segment and between the chains
                            y = x[:, 1:] if shift == 0 else .5*(x[:, 1:]+x[:, :-1]) if shift == 1 else .5*(x[:, 1:]+np.roll(x[:, 1:], -1, 0)); t = np.clip((y-p)@axis/ll, 0, 1); away = y-(p+t[..., None]*axis); dist = norm(away, axis=2)
                            turn_ = np.arctan2(((away@hips[j][:3, 0])*(1 if a == 0 else -1)), away@hips[j][:3, 2])/(2*np.pi)*ways % ways; i0 = np.floor(turn_).astype(int) % ways; f = turn_-np.floor(turn_); ra, rb = (R[c_][i0]*(1-f)+R[c_][(i0+1) % ways]*f for c_ in (b, b+1)); need = np.minimum(ra+(rb-ra)*t, cut.get((a, b, shift), 9.)); push = np.maximum(0, need-dist)*(1.25 if shift else 1.)
                            if push.any():
                                # Cloth in front of a leg stays in front of it.
                                side = (goal[:, 1:]-goal[:, 1:].mean(0)); side /= np.maximum(norm(side, axis=2), 1e-6)[..., None]
                                n_ = away/np.maximum(dist, 1e-6)[..., None]; wrong = (n_*side).sum(2) < 0; n_ = np.where(wrong[..., None], n_-2*(n_*side).sum(2)[..., None]*side, n_)
                                push = np.where(wrong & (push > 0), push+DEEP*dist, push)      # a leg that has passed the cloth brings it all the way back
                                x[:, 1:] += push[..., None]*n_
                                if shift == 2: x[:, 1:] += np.roll(push[..., None]*n_, 1, 0)
            for r in range(1, k+1):                                          # restore segment lengths after leg push
                d = x[:, r]-x[:, r-1]; l = norm(d, axis=1)[:, None]; x[:, r] = x[:, r-1]+d/np.maximum(l, 1e-6)*seg[:, r-1:r]
            v = np.clip((x-old)/h, -6, 6)
        before = goal; last = hips[j], legs[j]
        if i < 0: continue
        dynamic = x
        if clearance is not None:
            x = _contain(x, goal, legs[j], R, panels, clearance)
        H = hips[j][:3, :3]; d0 = np.einsum('ij,ckj->cki', H, rest[:, 1:]-rest[:, :-1]); d1 = x[:, 1:]-x[:, :-1]
        d0 /= norm(d0, axis=2)[..., None]; d1 = d1/norm(d1, axis=2)[..., None]; cr = np.cross(d0, d1); w = 1+(d0*d1).sum(2)
        K = np.zeros((c, k, 3, 3)); K[..., 0, 1], K[..., 0, 2], K[..., 1, 0], K[..., 1, 2], K[..., 2, 0], K[..., 2, 1] = -cr[..., 2], cr[..., 1], cr[..., 2], -cr[..., 0], -cr[..., 1], cr[..., 0]
        S = np.eye(3)+K+K@K/np.maximum(w, .05)[..., None, None]; M = S@H
        m = np.zeros((c, k, 4, 4)); m[..., :3, :3] = M; m[..., 3, 3] = 1; m[..., :3, 3] = x[:, 1:]-np.einsum('ckij,ckj->cki', M, rest[:, 1:]); out[j] = m.reshape(-1, 4, 4)
        x = dynamic
    return out
