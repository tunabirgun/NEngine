# SPDX-License-Identifier: GPL-3.0-or-later
"""Cut, hang and drape garment meshes on a `solver.person.Person`.

Every garment starts as body surface, is widened the way cloth hangs from the widest place above it, and can be
settled with Blender's cloth solver in the pose the person will hold. The result is stored in the rest pose again,
so one skinned mesh keeps its folds. Coordinates are Y up, Z forward, for the 1.72 m body.
"""
from dataclasses import dataclass, field

import numpy as np
from numpy.linalg import norm

COLUMNS, ROWS = 12, 4            # hem bones of skirts and coat tails


@dataclass
class Piece:
    """Triangles with vertex arrays (p, w, n, uv, ...) and face arrays (mat, col)."""
    a: dict
    f: np.ndarray
    g: dict = field(default_factory=dict)
    name: str = ''

    @property
    def p(self): return self.a['p']

    @p.setter
    def p(self, v): self.a['p'] = v

    def pick(self, faces):
        """Keep some faces and only the vertices they use."""
        f = self.f[faces]
        kept, index = np.unique(f, return_inverse=True)
        return Piece({k: v[kept] for k, v in self.a.items()}, index.reshape(-1, 3), {k: v[faces] for k, v in self.g.items()}, self.name)

    def split(self, value):
        """Insert vertices along value = 0. Returns the mesh and a mask of the faces on the positive side."""
        value = np.where(abs(value) < 1e-6, 1e-6, value)
        s = value[self.f] > 0
        n = s.sum(1)
        mixed = np.flatnonzero((n > 0) & (n < 3))
        if not len(mixed):
            return self, n == 3
        f = self.f[mixed]
        lone = np.where(n[mixed] == 1, s[mixed].argmax(1), (~s[mixed]).argmax(1))
        r = np.arange(len(f))
        a, b, c = f[r, lone], f[r, (lone+1) % 3], f[r, (lone+2) % 3]
        e = np.vstack((np.sort(np.column_stack((a, b)), 1), np.sort(np.column_stack((a, c)), 1)))
        e, index = np.unique(e, axis=0, return_inverse=True)
        index = index.reshape(-1)+len(value)
        t = (value[e[:, 0]]/(value[e[:, 0]]-value[e[:, 1]]))[:, None]
        verts = {k: np.concatenate((v, (v[e[:, 0]].reshape(len(e), -1)*(1-t)+v[e[:, 1]].reshape(len(e), -1)*t).reshape(len(e), *v.shape[1:]).astype(v.dtype))) for k, v in self.a.items()}
        ab, ac = index[:len(f)], index[len(f):]
        new = np.vstack((np.column_stack((a, ab, ac)), np.column_stack((ab, b, c)), np.column_stack((ab, c, ac))))
        plain = np.setdiff1d(np.arange(len(self.f)), mixed)
        out = Piece(verts, np.vstack((self.f[plain], new)), {k: np.concatenate((v[plain], v[mixed], v[mixed], v[mixed])) for k, v in self.g.items()}, self.name)
        up = n[mixed] == 1
        return out, np.concatenate((n[plain] == 3, up, ~up, ~up))

    def clip(self, value):
        """Keep the part where value > 0, with a clean edge."""
        out, inside = self.split(value)
        return out.pick(inside)

    def paint(self, value, colour=None, mat=None):
        """Colour the part where value > 0. The border is cut into the mesh, never stepped along polygons."""
        out, inside = self.split(value)
        self.a, self.f, self.g = out.a, out.f, out.g
        if colour is not None: self.g['col'][inside] = colour
        if mat is not None: self.g['mat'][inside] = mat
        return self

    def normals(self, p=None):
        p = self.p if p is None else p
        n = np.cross(p[self.f[:, 1]]-p[self.f[:, 0]], p[self.f[:, 2]]-p[self.f[:, 0]])
        out = np.column_stack([sum(np.bincount(self.f[:, i], n[:, k], len(p)) for i in range(3)) for k in range(3)])
        return out/np.maximum(norm(out, axis=1), 1e-12)[:, None]

    def edges(self):
        e = np.sort(np.vstack((self.f[:, [0, 1]], self.f[:, [1, 2]], self.f[:, [2, 0]])), 1)
        return np.unique(e, axis=0, return_counts=True)

    def smooth(self, passes, k=.5, mask=None, floor=None):
        """Laplacian smoothing. `floor(p)` may push the points out again after each pass. Open edges move along themselves only."""
        e, count = self.edges()
        rim = np.zeros(len(self.p), bool); rim[e[count == 1].ravel()] = True
        inner = e[~(rim[e[:, 0]] & rim[e[:, 1]] & (count > 1))]
        a, b = np.r_[inner[:, 0], inner[:, 1]], np.r_[inner[:, 1], inner[:, 0]]
        use = ~(rim[a] & ~rim[b]); a, b = a[use], b[use]
        n = len(self.p); deg = np.bincount(a, minlength=n).clip(1); m = k if mask is None else k*mask[:, None]
        p = self.p.copy()
        for _ in range(passes):
            p += m*(np.column_stack([np.bincount(a, p[b, i], n) for i in range(3)])/deg[:, None]-p)
            if floor is not None: p = floor(p)
        self.p = p
        return self

    def loops(self):
        """Ordered open edges, each in the direction of its triangle."""
        e = np.vstack((self.f[:, [0, 1]], self.f[:, [1, 2]], self.f[:, [2, 0]]))
        key = np.sort(e, 1); _, inv, count = np.unique(key, axis=0, return_inverse=True, return_counts=True)
        rim = e[count[inv.reshape(-1)] == 1]; after = dict(zip(rim[:, 0].tolist(), rim[:, 1].tolist())); out = []
        starts = set(after)-set(after.values())
        while after:
            i = next(iter(starts)) if starts else next(iter(after)); starts.discard(i); line = [i]
            while line[-1] in after:
                j = after.pop(line[-1])
                if j == line[0]: line.append(j); break
                line.append(j)
            out.append(np.array(line))
        return sorted(out, key=len, reverse=True)


def join(pieces, name=''):
    pieces = [q for q in pieces if q is not None and len(q.f)]
    keys = set.intersection(*(set(q.a) for q in pieces)); at = np.cumsum([0]+[len(q.p) for q in pieces])
    wide = max(q.a['w'].shape[1] for q in pieces)
    for q in pieces: q.a['w'] = np.pad(q.a['w'], ((0, 0), (0, wide-q.a['w'].shape[1])))
    return Piece({k: np.concatenate([q.a[k] for q in pieces]) for k in keys}, np.vstack([q.f+i for q, i in zip(pieces, at)]),
                 {k: np.concatenate([q.g[k] for q in pieces]) for k in pieces[0].g}, name)


# ---- the body as a cutting table ---------------------------------------------------------------------------------
class Table:
    """Coordinates of the rest body that cutters use: how far along an arm or a leg, how much a point belongs to it."""

    def __init__(self, person):
        self.person, self.j = person, person.rest
        v, w, names = person.vertices, person.weights, person.names
        f = person.faces
        self.f = np.vstack((f[:, [0, 1, 2]], f[:, [0, 2, 3]]))
        uv = np.zeros((len(v), 2)); uv[f.ravel()] = person.uvs.reshape(-1, 2)
        share = lambda *keys: sum((w[i] for i, n in enumerate(names) if any(k in n for k in keys)), np.zeros(len(v)))
        self.arm, self.leg, self.hand, self.head = share('_arm', '_elbow', '_hand'), share('_leg', '_knee', '_foot', '_toe'), share('_hand'), share('head', '_eye')
        self.left = v[:, 0] > 0
        j = self.j
        self.s = np.full(len(v), -1.)                      # metres down the arm from the shoulder
        self.t = np.full(len(v), -1.)                      # metres down the leg from the hip
        self.sr = np.zeros(len(v))                         # the same as s, also defined on the trunk
        for side, sign in (('left', 1), ('right', -1)):
            on = sign*v[:, 0] > 0
            for out, a, b, c in ((self.s, 'arm', 'elbow', 'hand'), (self.t, 'leg', 'knee', 'foot')):
                a, b, c = (j[f'{side}_{k}'] for k in (a, b, c))
                u1, u2 = (b-a)/norm(b-a), (c-b)/norm(c-b)
                bend = u1+u2; bend /= norm(bend)
                lower = (v-b)@bend > 0
                along = np.where(lower, norm(b-a)+(v-b)@u2, (v-a)@u1)
                out[on] = along[on]
        for side, sign in (('left', 1), ('right', -1)):
            on = sign*v[:, 0] > 0; u = j[side+'_elbow']-j[side+'_arm']; self.sr[on] = (v[on]-j[side+'_arm'])@(u/norm(u))
        self.arm_length = norm(j['left_elbow']-j['left_arm'])+norm(j['left_hand']-j['left_elbow'])
        self.leg_length = norm(j['left_knee']-j['left_leg'])+norm(j['left_foot']-j['left_knee'])
        self.s = np.where(self.arm > .35, self.s, -.05)
        self.waist = j['spine_1'][1]+.065
        self.hip = .5*(j['left_leg']+j['right_leg'])[1]-.02
        self.crotch = v[(abs(v[:, 0]) < .006) & (v[:, 1] < j['hips'][1]) & (v[:, 1] > j['hips'][1]-.25), 1].min()
        self.ankle = j['left_foot'][1]
        self.neck = j['neck']
        self.base = dict(p=v, w=w.T.astype('f4'), n=person.normals, uv=uv, rest=v.copy())
        self.fields = dict(s=self.s, sr=self.sr, t=self.t, arm=self.arm, leg=self.leg, hand=self.hand, head=self.head)

    def surface(self, faces=None):
        """The whole body, or some faces, as a Piece that carries the cutting fields."""
        q = Piece({**{k: v.copy() for k, v in self.base.items()}, **{'_'+k: v.copy() for k, v in self.fields.items()}}, self.f, dict(
            mat=np.zeros(len(self.f), int), col=np.ones((len(self.f), 3))))
        return q if faces is None else q.pick(faces)


def _grid_hang(s, th, r, gap, taper, start, bins=(120, 72), ease_in=.04):
    """Largest radius per angle and height, then let the cloth hang from the widest place above. `s` grows downwards."""
    lo, hi = s.min(), s.max(); ns, nt = bins
    i = np.clip(((s-lo)/(hi-lo)*(ns-1)).round().astype(int), 0, ns-1); k = ((th/(2*np.pi)+.5)*nt).astype(int) % nt
    grid = np.full((ns, nt), np.nan)
    order = np.argsort(r); grid[i[order], k[order]] = r[order]
    for _ in range(40):                                    # fill cells without a vertex from their neighbours
        hole = np.isnan(grid)
        if not hole.any(): break
        near = np.stack((np.roll(grid, 1, 1), np.roll(grid, -1, 1), np.vstack((grid[1:], grid[-1:])), np.vstack((grid[:1], grid[:-1]))))
        with np.errstate(all='ignore'):
            import warnings
            with warnings.catch_warnings():
                warnings.simplefilter('ignore'); mean = np.nanmean(near, 0)
        grid[hole] = mean[hole]
    grid = np.nan_to_num(grid, nan=np.nanmean(grid)); ds = (hi-lo)/(ns-1); at = lo+ds*np.arange(ns)
    want = grid+np.interp(at, *gap)[:, None]; out = want.copy(); drop = np.interp(at, *taper)*ds
    for a in range(1, ns):
        out[a] = np.maximum(want[a], out[a-1]-drop[a]) if at[a] > start else want[a]
    for _ in range(3): out = .25*np.roll(out, 1, 1)+.5*out+.25*np.roll(out, -1, 1)
    out = np.maximum(out, want)
    fs, ft = (s-lo)/(hi-lo)*(ns-1), (th/(2*np.pi)+.5)*nt-.5
    a, b = np.clip(np.floor(fs).astype(int), 0, ns-2), np.floor(ft).astype(int); u, v = fs-a, ft-b
    val = (1-u)*((1-v)*out[a, b % nt]+v*out[a, (b+1) % nt])+u*((1-v)*out[a+1, b % nt]+v*out[a+1, (b+1) % nt])
    return np.maximum(val, r+np.interp(s, *gap)*.6), (lo, ds, out)


def _frame_of(u):
    x = np.cross(u, (0., 0., 1.)); x /= norm(x)
    return x, np.cross(x, u)


def hang(table, q, *, body=None, gap=((0., 1.), (.012, .012)), taper=((0., 1.), (.25, .25)), sleeve=None, leg=None, start=None, spine=(0., .006)):
    """Widen a panel cut from the body. gap and taper are (heights, values) curves over height y for the trunk,
    sleeve and leg are dicts with the same over metres down the limb."""
    p, n = q.p, q.a['n']; arm, legw = q.a['_arm'], q.a['_leg']; new = p.copy()
    # Trunk: horizontal radii about a vertical axis.
    y0 = -p[:, 1]; dx, dz = p[:, 0]-spine[0], p[:, 2]-spine[1]; r, th = np.hypot(dx, dz), np.arctan2(dx, dz)
    use = arm < .55
    val = r.copy()
    flip = lambda c: (-np.asarray(c[0])[::-1], np.asarray(c[1])[::-1])
    if use.any():
        val[use], q.trunk = _grid_hang(y0[use], th[use], r[use], flip(gap), flip(taper), -(start if start is not None else table.j['left_arm'][1]-.075))
    k = val/np.maximum(r, 1e-6); trunk = np.column_stack((spine[0]+dx*k, p[:, 1], spine[1]+dz*k))
    top = np.clip((p[:, 1]-table.j['left_arm'][1]+.05)/.05, 0, 1)        # over the shoulders the cloth lies on the body
    lift = np.interp(p[:, 1], *gap)
    trunk = trunk*(1-top)[:, None]+(p+n*lift[:, None])*top[:, None]
    new = trunk
    for spec, w, coord, names in ((sleeve, arm, '_s', ('arm', 'elbow', 'hand')), (leg, legw, '_t', ('leg', 'knee', 'foot'))):
        if spec is None: continue
        for side, sign in (('left', 1), ('right', -1)):
            on = (sign*p[:, 0] > 0) & (w > .02)
            if not on.any(): continue
            a, b, c = (table.j[f'{side}_{k}'] for k in names); s = q.a[coord][on]; L = norm(b-a)
            u = np.where((s < L)[:, None], (b-a)/L, (c-b)/norm(c-b)); blend = np.clip((s-L+.04)/.08, 0, 1)[:, None]
            u = (b-a)/L*(1-blend)+(c-b)/norm(c-b)*blend; u /= norm(u, axis=1)[:, None]
            centre = np.where((s < L)[:, None], a+np.outer(s, (b-a)/L), b+np.outer(s-L, (c-b)/norm(c-b)))
            off = p[on]-centre; off -= (off*u).sum(1)[:, None]*u
            ex = np.cross(u, (0., 0., 1.)); ex /= norm(ex, axis=1)[:, None]; ez = np.cross(ex, u)
            rr, tt = norm(off, axis=1), np.arctan2((off*ex).sum(1), (off*ez).sum(1))
            keep = s > spec.get('from', .0)
            if keep.sum() < 30: continue
            out = rr.copy(); out[keep], _ = _grid_hang(s[keep], tt[keep], rr[keep], spec['gap'], spec['taper'], spec.get('start', .06), bins=(90, 40))
            q2 = p[on]+off*((out-rr)/np.maximum(rr, 1e-6))[:, None]
            m = np.clip((w[on]-.45)/.45, 0, 1); m = (m*m*(3-2*m))[:, None]
            new[on] = new[on]*(1-m)+q2*m
    q.p = new
    return q


def keep_out(tree_points, tree_tris, gap):
    """A function that moves points out of a closed surface to at least `gap` from it."""
    from mathutils.bvhtree import BVHTree
    tree = BVHTree.FromPolygons(tree_points.tolist(), tree_tris.tolist(), all_triangles=True)
    def push(p, reach=.05):
        out = p.copy()
        for i, q in enumerate(p):
            hit = tree.find_nearest(q, reach)
            if hit[0] is None: continue
            d = (q[0]-hit[0][0])*hit[1][0]+(q[1]-hit[0][1])*hit[1][1]+(q[2]-hit[0][2])*hit[1][2]
            if d < gap: out[i] = q+np.array(hit[1])*(gap-d)
        return out
    return push


def extend(table, q, loop, bottom, *, flare=.10, gap=.012, step=.018, legs=True, waves=0, seed=0, side_slit=0.):
    """Grow a skirt or coat tail from an open edge down to `bottom` height. Rows hang from the widest place above."""
    closed = loop[0] == loop[-1]; ring = loop[:-1] if closed else loop
    body = table.base['p']; trunk = (table.arm < .3) & (body[:, 1] < q.p[ring, 1].max()+.05)
    top = q.p[ring]; cz = .5*(top[:, 2].max()+top[:, 2].min())
    th = np.arctan2(top[:, 0], top[:, 2]-cz); r = np.hypot(top[:, 0], top[:, 2]-cz)
    b = body[trunk]; bt, br = np.arctan2(b[:, 0], b[:, 2]-cz), np.hypot(b[:, 0], b[:, 2]-cz)
    height = top[:, 1].mean()-bottom; rows = max(2, int(round(height/step))); rng = np.random.default_rng(seed); ph = rng.uniform(0, 6.28, 5)
    P, W, base = [], [], q.a['w'][ring]; nb = 88
    names = table.person.names; hips = names.index('hips')
    wide = nb+COLUMNS*ROWS; drape = np.zeros((len(ring), wide), 'f4')
    col = (th/(2*np.pi) % 1)*COLUMNS; c0 = np.floor(col).astype(int) % COLUMNS; cu = col-np.floor(col)
    out_r, prev = [], r.copy(); side = 1-.45*np.sin(th)**2     # less wide at the sides, where the hands hang
    for i in range(1, rows+1):
        t = i/rows; y = top[:, 1]+(bottom-top[:, 1])*t; band = abs(b[:, 1]-y.mean()) < .02
        need = np.zeros(len(ring))
        if band.any() and legs:
            d = abs((th[:, None]-bt[band]+np.pi) % (2*np.pi)-np.pi); need = np.where(d < .16, br[band], 0).max(1)+gap
        prev = np.maximum(prev+flare*height/rows*side, need)
        for _ in range(2 if closed else 0): prev = np.maximum(.25*np.roll(prev, 1)+.5*prev+.25*np.roll(prev, -1), need)
        wave = waves*t*(np.sin(7*th+ph[0])+.6*np.sin(11*th+ph[1])+.4*np.sin(17*th+ph[2])) if waves else 0.
        rr = prev+wave
        P.append(np.column_stack((rr*np.sin(th), y, cz+rr*np.cos(th))))
        w = np.zeros((len(ring), wide), 'f4'); own = np.clip(t*height/.10, 0, 1)
        w[:, :base.shape[1]] = base*(1-own)
        h = t*ROWS; lo = min(int(np.floor(h)), ROWS-1); u = h-lo
        for c, cw in ((c0, 1-cu), ((c0+1) % COLUMNS, cu)):
            if lo > 0: w[np.arange(len(ring)), nb+c*ROWS+lo-1] += own*cw*(1-u)
            else: w[:, hips] += own*cw*(1-u)
            w[np.arange(len(ring)), nb+c*ROWS+lo] += own*cw*u
        W.append(w)
    m = len(ring); n0 = len(q.p); idx = np.vstack([ring]+[n0+m*i+np.arange(m) for i in range(rows)])
    a, b_ = idx[:-1], idx[1:]; right = lambda z: np.roll(z, -1, 1) if closed else z[:, 1:]; left = lambda z: z if closed else z[:, :-1]
    # The edge runs with its triangle, so the new faces turn the other way.
    f = np.vstack((np.stack((right(a), left(a), left(b_)), -1).reshape(-1, 3), np.stack((right(a), left(b_), right(b_)), -1).reshape(-1, 3)))
    P = np.vstack(P); extra = {k: np.tile(v[ring], (rows,)+(1,)*(v.ndim-1)) for k, v in q.a.items()}
    extra['p'] = P; extra['w'] = np.vstack(W); extra['rest'] = P.copy(); q.a['w'] = np.pad(q.a['w'], ((0, 0), (0, wide-q.a['w'].shape[1])))
    # Cylinder coordinates in metres, continued from the trunk.
    out = Piece({k: np.concatenate((q.a[k], extra[k])) for k in q.a}, np.vstack((q.f, f)),
                {'mat': np.r_[q.g['mat'], np.full(len(f), q.g['mat'][0] if len(q.g['mat']) else 0)], 'col': np.vstack((q.g['col'], np.tile(q.g['col'][0], (len(f), 1))))}, q.name)
    out.hem = dict(theta=(np.arange(COLUMNS))*2*np.pi/COLUMNS, top=float(top[:, 1].mean()), bottom=float(bottom), cz=float(cz), th=th, r=r, rb=prev.copy())
    return out


def turn_hem(q, width=.012, thick=.0025, sides=None):
    """Fold every open edge inwards so that cloth has an edge and nobody sees through a sleeve."""
    n = q.normals(); parts = [q]
    for loop in q.loops():
        if len(loop) < 6: continue
        closed = loop[0] == loop[-1]; ring = loop[:-1] if closed else loop
        p = q.p[ring]; nn = n[ring]
        t = np.roll(p, -1, 0)-np.roll(p, 1, 0) if closed else np.gradient(p, axis=0)
        t /= np.maximum(norm(t, axis=1), 1e-9)[:, None]
        back = np.cross(nn, t)                              # into the cloth, away from the edge
        rows = [p-nn*thick, p-nn*thick*1.6+back*width]
        m, base = len(ring), 0
        a = {k: np.concatenate([v[ring]]*3) for k, v in q.a.items()}; a['p'] = np.vstack([p]+rows)
        idx = np.arange(3*m).reshape(3, m); A, B = idx[:-1], idx[1:]
        right = (lambda z: np.roll(z, -1, 1)) if closed else (lambda z: z[:, 1:]); left = (lambda z: z) if closed else (lambda z: z[:, :-1])
        f = np.vstack((np.stack((right(A), left(A), left(B)), -1).reshape(-1, 3), np.stack((right(A), left(B), right(B)), -1).reshape(-1, 3)))
        # Take colour and finish from the faces along the edge.
        face = np.zeros(len(q.p), int); face[q.f.ravel()] = np.repeat(np.arange(len(q.f)), 3); src = face[ring]
        cols = np.concatenate([np.repeat(src[None, :], 2, 0)[:, :m if closed else m-1].ravel()]*2)
        parts.append(Piece(a, f, {k: v[cols] for k, v in q.g.items()}))
    out = join(parts, q.name)
    if hasattr(q, 'hem'): out.hem = q.hem
    return out


def pose_piece(q, maps, inverse=False, p=None):
    """Skin a piece with bone maps, or take posed points back to the rest shape."""
    w = q.a['w']; m = np.tensordot(w, maps[:w.shape[1]], 1); p = q.p if p is None else p
    if not inverse:
        return np.einsum('nij,nj->ni', m[:, :3, :3], p)+m[:, :3, 3]
    return np.linalg.solve(m[:, :3, :3], (p-m[:, :3, 3])[..., None])[..., 0]


CLOTH = {   # extra cloth, bend (0 limp to 1 board), size of folds in metres, height of folds in metres
    'light': (.050, .06, .060, .0070), 'knit': (.045, .16, .095, .0065), 'twill': (.045, .12, .085, .0075), 'denim': (.045, .16, .095, .0080),
    'coat': (.030, .30, .14, .0085), 'shell': (.060, .16, .080, .0085), 'smooth': (.0, .5, .1, .001)}


def folds(rest, size, seed=0, stretch=(1., 1., 1.)):
    """Smooth random height field over rest points, made of a few dozen waves of about the given size."""
    rng = np.random.default_rng(seed); k = rng.standard_normal((36, 3)); k /= norm(k, axis=1)[:, None]
    k = k*np.asarray(stretch)*(2*np.pi/size)*rng.uniform(.6, 1.3, (36, 1))
    return np.sin(rest@k.T+rng.uniform(0, 6.28, 36)).sum(1)/6.


def settle(q, maps, collider, *, cloth='twill', reach=.022, pin=None, gap=.004, passes=70, sag=.000015, seed=0, extra=None, height=None, run=(1., 1., 1.), base=None):
    """Let a garment find its shape in the pose given by `maps`: lengths from the cut, a little slack, gravity, contact and bending.
    `reach` limits how far (metres, or per vertex) cloth may leave its skinned place, `pin` (0..1) holds it back altogether.
    `height` scales the folds per vertex, `run` stretches them: a small number along an axis makes folds run along it.
    The settled points go back to the rest shape, so the folds move with the body."""
    from mathutils.bvhtree import BVHTree
    slack, bend, size, amount = CLOTH[cloth]; slack = slack if extra is None else extra
    x0 = pose_piece(q, maps); tree = BVHTree.FromPolygons(collider[0].tolist(), collider[1].tolist(), all_triangles=True); n = len(x0)
    e, count = q.edges(); a, b = e[:, 0], e[:, 1]; ends = np.r_[a, b]; other = np.r_[b, a]; deg = np.bincount(ends, minlength=n).clip(1)[:, None]
    rim = np.zeros(n, bool); rim[e[count == 1].ravel()] = True
    L = norm(q.p[a]-q.p[b], axis=1)*(1+slack); reach = np.broadcast_to(np.asarray(reach, float), n)
    if pin is not None: reach = reach*(1-pin)
    mean = lambda y: np.column_stack([np.bincount(ends, y[other, i], n) for i in range(3)])/deg
    def contact(y):
        at, nn = np.empty((n, 3)), np.empty((n, 3))
        for i, v in enumerate(y):
            h = tree.find_nearest(v)
            at[i], nn[i] = h[0], h[1]
        return at, nn
    def out(y, at, nn):
        d = ((y-at)*nn).sum(1); return y+np.maximum(gap-d, 0)[:, None]*nn
    at, nn = contact(x0); x0 = out(x0, at, nn); x = x0+(q.normals(x0)*(folds(q.a['rest'], size, seed, run)*amount*(1. if height is None else height)*np.minimum(1, reach/.012))[:, None]); last = x.copy()
    for k in range(passes):
        if k and k % 24 == 0: at, nn = contact(x)
        step = np.clip(x-last, -.002, .002)*.86; last = x.copy(); x = x+step; x[:, 1] -= sag
        for _ in range(2):
            d = x[a]-x[b]; l = norm(d, axis=1); f = (l-L)/np.maximum(l, 1e-6); f = np.where(f > 0, f, f*.35)*.5
            x -= 1.3*np.column_stack([np.bincount(a, d[:, i]*f, n)-np.bincount(b, d[:, i]*f, n) for i in range(3)])/deg
        soft = mean(x)-x; soft[rim] *= .15; x += bend*.16*soft
        x = out(x, at, nn); off = x-x0; r = norm(off, axis=1); x = x0+off*np.minimum(1, reach/np.maximum(r, 1e-9))[:, None]
    at, nn = contact(x); x = out(x, at, nn)
    if base is not None:
        bt = BVHTree.FromPolygons(base[0].tolist(), base[1].tolist(), all_triangles=True)
        for _ in range(2):
            for i, v in enumerate(x):
                h = bt.find_nearest(v.tolist())
                if h[0] is None: continue
                d = (v[0]-h[0][0])*h[1][0]+(v[1]-h[0][1])*h[1][1]+(v[2]-h[0][2])*h[1][2]
                if d < gap: x[i] = v+(gap-d)*np.array(h[1])
    q.drape = [round(1000*float(v), 1) for v in np.percentile(((x-x0)*q.normals(x0)).sum(1), (2, 25, 50, 75, 98))]; q.posed = x; q.p = pose_piece(q, maps, True, x)
    return q


def stack(*layers):
    """Join posed (points, triangles) layers into one collider."""
    at = np.cumsum([0]+[len(p) for p, _ in layers]); return np.vstack([p for p, _ in layers]), np.vstack([f+i for (_, f), i in zip(layers, at)])


def comb_borders(p, f, rounds=10):
    """Smooth open boundary loops (hems, fronts, necklines) along themselves without shrinking their length."""
    e = np.sort(f[:, [0, 1, 1, 2, 2, 0]].reshape(-1, 2), axis=1)
    e, n = np.unique(e, axis=0, return_counts=True)
    e = e[n == 1]
    many = np.bincount(e.ravel(), minlength=len(p))
    use = many == 2
    p = np.asarray(p, float).copy()
    if not use.any():
        return p
    for k in range(2 * rounds):
        m = np.column_stack([
            np.bincount(e[:, 0], p[e[:, 1], i], len(p)) + np.bincount(e[:, 1], p[e[:, 0], i], len(p))
            for i in range(3)
        ])
        p[use] += (.50 if k % 2 == 0 else -.52) * (m[use] / 2. - p[use])
    return p


def reduce_mesh(p, f, col, mat, target, *, weld=False):
    """Decimate a triangulated garment mesh to about `target` faces while preserving open borders and corner colours."""
    import bpy
    p = np.asarray(p, float)
    f = np.asarray(f, int)
    col = np.asarray(col, float)
    mat = np.asarray(mat, int)
    if weld and len(f) > 60:
        _, first, same = np.unique(np.round(p, 5), axis=0, return_index=True, return_inverse=True)
        if len(first) < len(p):
            f, p = same.ravel()[f], p[first]
        ok = (f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])
        f, col, mat = f[ok], col[ok], mat[ok]
    if weld:
        p = comb_borders(p, f)
    if len(f) <= target or not len(f):
        return p, f, np.repeat(col, 3, 0), mat
    me = bpy.data.meshes.new('_ne_reduce')
    me.from_pydata(p.tolist(), [], f.tolist())
    a = me.color_attributes.new(name='Col', type='FLOAT_COLOR', domain='CORNER')
    a.data.foreach_set('color', np.repeat(np.column_stack((col, np.ones(len(col)))), 3, 0).astype('f4').ravel())
    for _ in range(int(mat.max()) + 1):
        me.materials.append(None)
    me.polygons.foreach_set('material_index', mat.astype('i4'))
    o = bpy.data.objects.new('_ne_reduce', me)
    bpy.context.scene.collection.objects.link(o)
    try:
        m = o.modifiers.new('Decimate', 'DECIMATE')
        m.ratio = min(1., float(target) / len(f))
        m.use_collapse_triangulate = True
        dg = bpy.context.evaluated_depsgraph_get()
        dg.update()
        ev = o.evaluated_get(dg)
        e = ev.to_mesh()
        try:
            q = np.empty(len(e.vertices) * 3, 'f4')
            e.vertices.foreach_get('co', q)
            q = q.reshape(-1, 3).astype(float)
            g = np.empty(len(e.loops), 'i4')
            e.loops.foreach_get('vertex_index', g)
            g = g.reshape(-1, 3)
            c = np.empty(len(e.loops) * 4, 'f4')
            e.color_attributes['Col'].data.foreach_get('color', c)
            k = np.empty(len(g), 'i4')
            e.polygons.foreach_get('material_index', k)
        finally:
            ev.to_mesh_clear()
    finally:
        bpy.data.objects.remove(o)
        bpy.data.meshes.remove(me)
    return q, g, c.reshape(-1, 4)[:, :3], k


def to_mesh(piece, name='Dressed', *, target_faces=None, weld=True, sharp_angle=70., convert=True):
    """Turn a dressed `Piece` into a smooth-shaded Blender mesh with sharp folded rims.

    When `target_faces` is given, decimate first with `reduce_mesh` and mark sharp fold edges afterwards.
    """
    from math import radians
    import bpy
    from . import patterns

    p = np.asarray(piece.p, float)
    f = np.asarray(piece.f, int)
    col = piece.g.get('col', np.ones((len(f), 3), float))
    mat = piece.g.get('mat', np.zeros(len(f), int))
    if target_faces is not None and len(f) > target_faces:
        p, f, corner_col, mat = reduce_mesh(p, f, col, mat, int(target_faces), weld=weld)
        pat = pat2 = None
    else:
        corner_col = np.repeat(np.asarray(col, float), 3, 0)
        pat = piece.a.get('pat')
        pat2 = piece.a.get('pat2')
    if convert:
        C = np.array(((1., 0., 0.), (0., 0., -1.), (0., 1., 0.)))
        p = p @ C.T
    me = bpy.data.meshes.new(name)
    me.from_pydata(p.tolist(), [], f.tolist())
    if len(mat):
        used_m = np.unique(mat)
        for _ in used_m:
            me.materials.append(None)
        me.polygons.foreach_set('material_index', np.searchsorted(used_m, mat).astype('i4'))
    me.polygons.foreach_set('use_smooth', np.ones(len(f), bool))
    if len(corner_col):
        c_attr = me.color_attributes.new(name='Col', type='FLOAT_COLOR' if corner_col.max() > 1. else 'BYTE_COLOR', domain='CORNER')
        c_attr.data.foreach_set('color', np.column_stack((corner_col, np.ones(len(corner_col)))).astype('f4').ravel())
    if pat is not None and pat2 is not None and len(pat) == len(p):
        patterns.attach(me, pat, pat2)
    me.update()
    # Keep smooth shading from wrapping around turn_hem() folds and painting dark teeth on hems and cuffs.
    if sharp_angle is not None:
        me.set_sharp_from_angle(angle=radians(float(sharp_angle)))
    return me
