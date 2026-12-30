# SPDX-License-Identifier: GPL-3.0-or-later
"""Plain heads, hair, beards, caps, headscarves and glasses for a GNM head. Everything is measured on the person's own head."""
import numpy as np
from numpy.linalg import norm

from .garments import M
from .tailor import Piece, folds, join, turn_hem

_D = np.pi/180
HAIRLINE = ((0, 25, 40, 55, 68, 80, 95, 115, 135, 180), (.066, .065, .061, .042, .014, -.012, -.022, -.044, -.072, -.088))


HATS = {'cap': (.046, .040, .022, .004, -.004), 'flatcap': (.046, .038, .020, .004, -.002), 'beanie': (.038, .026, .000, -.024, -.030), 'officer': (.048, .042, .026, .010, .004), 'bucket': (.044, .036, .020, .006, .0), 'straw': (.046, .040, .026, .012, .006), 'beret': (.050, .040, .022, .006, .0)}


def below(kind):
    """What a hat or scarf leaves of the hair, for `Head.hair(under=...)`."""
    if kind in HATS: return lambda a, h: np.interp(a, (0, 60, 90, 130, 180), HATS[kind])+.010-h
    if kind == 'nape': return lambda a, h: np.interp(a, (0, 60, 85, 110, 135, 180), (.036, .024, .006, .002, -.055, -.070))+.010-h
    return lambda a, h: (70-a)*.001


class Head:
    """Angles run from 0 (nose) to 180 (back of the head), h is metres above the eyes."""

    def __init__(self, table, extra=None):
        from mathutils.bvhtree import BVHTree
        self.t = table; P = table.person; v = P.vertices; g = P.groups
        self.k = (v[:, 1].max()-P.rest['left_eye'][1])/.106
        self.eye = np.array((0., P.rest['left_eye'][1], 0.)); self.cz = float(P.rest['left_eye'][2]-.070*self.k)
        near = v[table.f][:, :, 1].min(1) > P.rest['neck'][1]-.45
        near &= (table.hand[table.f].max(1) < .1) & (abs(v[table.f][:, :, 0]).max(1) < .33)
        self.egg, self.skin, self.keep = self._plain(v, table.f, g['ears']); own = table.f[near & self.keep]
        pts = np.vstack((self.skin, self.egg[0])); f = np.vstack((own, self.egg[1]+len(v))); self.bare = BVHTree.FromPolygons(pts.tolist(), f.tolist())
        if extra is not None: f = np.vstack((f, extra[1]+len(pts))); pts = np.vstack((pts, extra[0]))
        self.full = BVHTree.FromPolygons(pts.tolist(), f.tolist())
        self.names = P.names

    def _plain(self, v, f, ears, rows=26, columns=44):
        """A smooth egg of the size of this person's own skull, on a neck that runs up into it. Returns egg, skin points, faces of the skin that stay."""
        k, y0 = self.k, self.eye[1]; h = (v[:, 1]-y0)/k; skull = (h > .02) & (h < .07) & ~ears; rx = abs(v[skull, 0]).max()*1.03; z0, z1 = v[skull, 2].min(), v[skull, 2].max()
        c = np.array((0, y0-.008*k, (z0+z1)/2)); r = np.array((rx, .117*k, (z1-z0)/2*1.02)); u = np.linspace(0, np.pi, rows+1); t = np.linspace(0, 2*np.pi, columns, endpoint=False); U, T = np.meshgrid(u, t, indexing='ij')
        d = np.stack((np.sin(U)*np.sin(T), np.cos(U), np.sin(U)*np.cos(T)), -1).reshape(-1, 3); slim = 1-.10*np.clip(-d[:, 1], 0, 1); lean = lambda y: .010*k*np.clip(-y, 0, 1)**2     # narrower and a little forward at the chin
        p = c+d*r*np.column_stack((slim, 1+0*slim, slim)); p[:, 2] += lean(d[:, 1]); i = np.arange(len(p)).reshape(-1, columns); i[0] = 0; i[-1] = i[-1, 0]; A, B, R = i[:-1], i[1:], lambda q: np.roll(q, -1, 1)
        g = np.vstack((np.stack((A, B, R(B)), -1).reshape(-1, 3), np.stack((A, R(B), R(A)), -1).reshape(-1, 3))); g = g[(g[:, 0] != g[:, 1]) & (g[:, 1] != g[:, 2]) & (g[:, 0] != g[:, 2])]
        kept, g = np.unique(g, return_inverse=True); p = p[kept]; g = g.reshape(-1, 3)
        n = v.copy(); up = (h > -.175) & (abs(v[:, 0]) < .12); at = np.array((0, 0, v[up & (h < -.145), 2].mean())); q = v-at; a = np.arctan2(q[:, 0], q[:, 2]); rad = np.hypot(q[:, 0], q[:, 2]); ring = up & (h < -.145); bins = np.linspace(-np.pi, np.pi, 25)
        most = np.array([np.percentile(rad[ring & (abs(np.angle(np.exp(1j*(a-b)))) < .2)], 60) if (ring & (abs(np.angle(np.exp(1j*(a-b)))) < .2)).any() else .055*k for b in bins]); top = h > -.150
        new = np.minimum(rad, np.interp(a, bins, most)); s = np.where(top, new/np.maximum(rad, 1e-6), 1.); n[:, 0] = at[0]+q[:, 0]*s; n[:, 2] = at[2]+q[:, 2]*s
        return (p, g), n, ~((h[f].min(1) > -.055) | ears[f].any(1))

    def field(self, p):
        """Angle in degrees and height above the eyes for points of the rest body."""
        return abs(np.degrees(np.arctan2(p[:, 0], p[:, 2]-self.cz))), (p[:, 1]-self.eye[1])/self.k

    def _last(self, tree, o, d, far):
        o = np.asarray(o, float); at = 0.
        best = None
        for _ in range(8):
            hit = tree.ray_cast((o+d*at).tolist(), d.tolist(), far-at)
            if hit[0] is None: break
            at += hit[3]; best = at; at += 1e-4
        return best

    def shell(self, gap, bottom, *, ears=False, taper=.5, cape=None, columns=88, step=.011, back=.20, side=.135):
        """A cloth or a head of hair around the head. gap(angle, h) metres off the skin, bottom(angle) = lowest h,
        taper = how fast it may come in below its widest place, cape(angle) = metres it lies on over the shoulders."""
        tree = self.full if ears or cape is not None else self.bare; k = self.k; c = np.array((0, self.eye[1]+.004, self.cz))
        th = np.linspace(-np.pi, np.pi, columns, endpoint=False); a = abs(np.degrees(th)); low = np.asarray(bottom(a), float)*k
        n1 = 15; n2 = max(3, int(np.ceil((-(low.min())+.004)/step))); n3 = 0 if cape is None else 9; rows = []
        dirs = np.column_stack((np.sin(th), 0*th, np.cos(th)))
        for i in range(n1):                                 # crown to the widest level
            phi = max(i, .25)/n1*np.pi/2; h = .004+.105*np.cos(phi)
            row = []
            for j, d in enumerate(dirs):
                u = d*np.sin(phi)+np.array((0, np.cos(phi), 0)); r = self._last(tree, c, u, .16) or .1
                row.append(c+u*(r+gap(a[j], h)*k))
            rows.append(row)
        prev = np.array([norm((q-c)[[0, 2]]) for q in rows[-1]]); y0 = c[1]
        far = np.where(a > 125, back, side); floor = np.full(columns, -9.)
        for i in range(n2+1):
            y = np.maximum(y0+(low.min()-.004)*i/n2, self.eye[1]+low); y = np.maximum(y, floor); r = np.zeros(columns)
            for j, d in enumerate(dirs): r[j] = self._last(tree, (0, y[j], self.cz), d, far[j]) or 0.
            r = np.maximum(r+[gap(a[j], (y[j]-self.eye[1])/k)*k for j in range(columns)], prev-taper*np.maximum(rows[-1][0][1]*0+np.array([q[1] for q in rows[-1]])-y, 0))
            for _ in range(2): r = np.maximum(r, .25*np.roll(r, 1)+.5*r+.25*np.roll(r, -1))
            if cape is not None:                            # stop where the cloth meets the shoulders
                for j, d in enumerate(dirs):
                    if floor[j] > -8: continue
                    hit = tree.ray_cast((np.array((0, y[j]+.03, self.cz))+d*r[j]).tolist(), (0, -1, 0), .05)
                    if hit[0] is not None and hit[1][1] > .3 and hit[0][1] < self.eye[1]-.17*k: floor[j] = hit[0][1]+.006
            y = np.maximum(y, floor); prev = r
            rows.append([np.array((0, y[j], self.cz))+dirs[j]*r[j] for j in range(columns)])
        if cape is not None:
            long = np.asarray(cape(a), float)
            last = np.array(rows[-1]); r = norm(last[:, [0, 2]]-(0, self.cz), axis=1)
            for i in range(1, n3+1):
                row = []
                for j, d in enumerate(dirs):
                    q = last[j]+d*long[j]*i/n3; hit = tree.ray_cast((q+(0, .06, 0)).tolist(), (0, -1, 0), .5); y = hit[0][1]+.007 if hit[0] is not None else last[j][1]
                    row.append(np.array((q[0], np.clip(y, rows[-1][j][1]-1.3*long[j]/n3, rows[-1][j][1]+.002), q[2])))
                rows.append(row)
        p = np.array(rows); m, w = p.shape[:2]; p[0] = p[0].mean(0); idx = np.arange(m*w).reshape(m, w); idx[0] = 0; A, B = idx[:-1], idx[1:]; R = lambda z: np.roll(z, -1, 1)
        f = np.vstack((np.stack((A, B, R(B)), -1).reshape(-1, 3), np.stack((A, R(B), R(A)), -1).reshape(-1, 3)))
        f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
        p = p.reshape(-1, 3); a_ = dict(p=p, rest=p.copy(), n=np.zeros_like(p), uv=np.column_stack((np.tile(th, m), np.repeat(np.arange(m)*step, w))), th=np.tile(th, m))
        q = Piece(a_, f, dict(mat=np.full(len(f), M['hair']), col=np.ones((len(f), 3))), 'hair'); q.rows, q.columns = m, w
        q.a['w'] = self.bind(p); q.a['n'] = q.normals()
        for key in self.t.fields: q.a['_'+key] = np.zeros(len(p))
        return q

    def bind(self, p, limp=0.):
        """Head above the chin, neck and chest below. """
        w = np.zeros((len(p), 88), 'f4'); y = p[:, 1]; J = self.t.person.rest; top, neck = self.eye[1]-.075*self.k, J['neck'][1]
        head = np.clip((y-neck-.015)/(top-neck-.015), 0, 1); chest = np.clip((neck+.03-y)/.06, 0, 1)
        i = self.names.index
        w[:, i('head')] = head; rest = 1-head; w[:, i('spine_3')] = rest*chest; w[:, i('neck')] = rest*(1-chest)
        return w

    # ---- hair -----------------------------------------------------------------------------------------------------
    def hair(self, style, colour, *, seed=0, recede=0., under=None):
        """style: buzz crop side swept curly afro bald bob wavybob long wavylong bun highbun ponytail fringe none. `under` flattens it below a hat."""
        if style == 'none': return None
        rng = np.random.default_rng(seed); ph = rng.uniform(0, 6.28, 12); part = rng.choice((-1, 1))*rng.uniform(22, 38); press = 1. if under is None else .45
        base = dict(buzz=.0035, crop=.010, side=.015, swept=.017, curly=.022, afro=.050, bald=.008, bob=.017, wavybob=.024, long=.015, wavylong=.022, bun=.008, highbun=.008, ponytail=.008, fringe=.014)[style]
        loose = style in ('bob', 'wavybob', 'long', 'wavylong'); line = lambda a: np.interp(a, *HAIRLINE)-recede*np.interp(a, (0, 20, 38, 60, 75), (.6, .8, 1.5, .8, 0))*-.03
        def gap(a, h):
            top = np.clip(h/.09, 0, 1); t = base*(.75+.55*top)
            if style in ('crop', 'side', 'swept'): t = base*(.45+.95*top)+(.006*np.clip(1-a/70, 0, 1) if style == 'swept' else 0)
            return max(t*press, .003)+((.013*np.exp(-((a-82)/34)**2)*np.clip((.075-h)/.05, 0, 1)*np.clip((h+.17)/.05, 0, 1)) if loose else 0)
        if loose:
            ends = {'bob': -.115, 'wavybob': -.125, 'long': -.30, 'wavylong': -.27}[style]*rng.uniform(.92, 1.1)
            bottom = (lambda a: np.full(np.shape(a), ends)) if 'bob' in style else (lambda a: np.interp(a, (60, 100, 135, 158, 180), (-.150, -.165, -.19, ends*.92, ends)))
            q = self.shell(gap, bottom, ears=True, taper=.22 if 'bob' in style else .30, step=.012)
            a, h = self.field(q.p); face = np.interp(h, (-.30, -.16, -.10, -.05, .0, .030, .048, .060, .068, .076), (66, 62, 57, 60, 66, 64, 56, 42, 22, -10))
            if rng.random() < .3 and 'bob' in style: face = np.where(h < .03, face, -10)          # a fringe
            value = (a-face)*.0016
        else:
            q = self.shell(gap, lambda a: np.minimum(line(a)-.012, .004), taper=.8)
            a, h = self.field(q.p); wob = .0014*(np.sin(5*q.a['th']+ph[0])+np.sin(9*q.a['th']+ph[1]))
            value = h-line(a)-wob
            if style == 'bald': value = np.minimum(value, .040+.012*np.sin(q.a['th']+ph[3])*0-h+np.interp(a, (0, 60, 90), (-.2, -.02, 0)))
            if style == 'fringe': value = np.where((a < 48) & (h > .022), .02, value)
        lift = np.clip(value/.014, 0, 1); lift = lift*lift*(3-2*lift); th = q.a['th']; deep = np.clip((.105-h)/.03, .15, 1)
        # Strands run down from the whorl, or away from the parting.
        flow = th*np.where(h > .05, .7, 1.)+(.8*h/.1 if style in ('side', 'swept', 'crop') else .25*np.sin(h*30+ph[4]))
        n = q.normals(); amp = .0022 if style not in ('buzz', 'bald') else .0006; clump = .0035*(np.sin(9*th+ph[8]+2*np.sin(25*h+ph[9]))+.7*np.sin(15*th+ph[10]-14*h))*np.clip((.07-h)/.08, .15, 1) if loose else 0.
        wave = np.sin(23*flow+ph[5])+.8*np.sin(41*flow+ph[6])+.6*np.sin(67*flow+ph[7]+h*20)
        d = (amp*wave*deep+clump)*(1. if under is None else .25)      # flat below a hat, so that no skin comes through
        if 'wavy' in style: d = d+.006*np.sin(h*70+2.2*np.sin(3*th+ph[8])+ph[9])*np.clip((.06-h)/.08, 0, 1)
        if style in ('curly', 'afro'):
            d = .0065*folds(q.p, .030, seed)+.003*folds(q.p, .015, seed+1)
        if loose: d = d-.007*np.exp(-((np.degrees(th)-part)/5)**2)*np.clip((h-.055)/.02, 0, 1)
        if style == 'side': d = d-.006*np.exp(-((np.degrees(th)-part)/6)**2)*np.clip((h-.055)/.02, 0, 1)
        if loose: lift = 1-(1-np.clip(value/.026, 0, 1)**.7)*np.clip((h+.035)/.035, 0, 1)   # lies on the forehead and temples, hangs free below
        _, i, r = self._nearest(q.p); q.p = i+(q.p-i)*np.clip(lift, .10, 1)[:, None]          # thin out towards the hairline
        q.p = q.p+n*(d*np.maximum(lift, .1))[:, None]
        if under is not None: value = np.minimum(value, under(a, h))
        q.a['_v'] = value; q.a['_d'] = wave
        q = q.clip(value); th = q.a['th'][q.f].mean(1); wv = q.a['_d'][q.f].mean(1); shade = np.clip(1+.16*wv+rng.normal(0, .05, len(q.f)), .55, 1.6)
        q.g['col'] = np.asarray(colour)[None, :]*shade[:, None]; q.g['mat'][:] = M['hair']; parts = [turn_hem(q, .010, .004) if loose else q]
        if style in ('bun', 'highbun') and under is None: parts.append(self._bun(colour, style == 'highbun', ph, rng.uniform(.85, 1.15)))
        if style in ('ponytail',): parts.append(self._tail(colour, ph, rng.uniform(.14, .26), low=under is not None))
        return self._same(parts, 'hair')

    def _nearest(self, p):
        i = np.empty((len(p), 3)); r = np.empty(len(p)); n = np.empty((len(p), 3))
        for k, v in enumerate(p):
            hit = self.bare.find_nearest(v); i[k], n[k], r[k] = hit[0], hit[1], hit[3]
        return n, i+n*.0006, r

    def _same(self, parts, name):
        for q in parts:
            for k in ('_v', '_d', 'th'): q.a.pop(k, None)
        return join(parts, name)

    def blob(self, centre, radii, colour, *, mat='hair', rough=.0, rings=10, seed=0, turn=None, swirl=0.):
        u = np.linspace(0, np.pi, rings+1); v = np.linspace(0, 2*np.pi, 2*rings, endpoint=False); U, V = np.meshgrid(u, v, indexing='ij')
        d = np.stack((np.sin(U)*np.cos(V), np.cos(U), np.sin(U)*np.sin(V)), -1).reshape(-1, 3); bump = 1+rough*np.sin(5*V+swirl*U*3).ravel()+rough*.6*np.sin(9*V-swirl*U*2).ravel()
        p = d*np.asarray(radii)*bump[:, None]
        if turn is not None: p = p@np.asarray(turn).T
        return self.grid(p+centre, rings+1, 2*rings, colour, mat, bump=bump)

    def grid(self, p, m, w, colour, mat, bump=None, closed=True, bind=None):
        idx = np.arange(m*w).reshape(m, w); A, B = idx[:-1], idx[1:]; R = (lambda z: np.roll(z, -1, 1)) if closed else (lambda z: z[:, 1:]); L = (lambda z: z) if closed else (lambda z: z[:, :-1])
        f = np.vstack((np.stack((L(A), R(B), L(B)), -1).reshape(-1, 3), np.stack((L(A), R(A), R(B)), -1).reshape(-1, 3)))
        a = dict(p=p, rest=p.copy(), n=np.zeros_like(p), uv=p[:, :2].copy(), w=self.bind(p) if bind is None else bind(p))
        for key in self.t.fields: a['_'+key] = np.zeros(len(p))
        q = Piece(a, f, dict(mat=np.full(len(f), M[mat]), col=np.tile(np.asarray(colour, float), (len(f), 1))))
        area = np.cross(p[f[:, 1]]-p[f[:, 0]], p[f[:, 2]]-p[f[:, 0]]); q = q.pick(norm(area, axis=1) > 1e-12)
        if closed and ((q.p[q.f].mean(1)-q.p.mean(0))*np.cross(q.p[q.f[:, 1]]-q.p[q.f[:, 0]], q.p[q.f[:, 2]]-q.p[q.f[:, 0]])).sum() < 0: q.f = q.f[:, [0, 2, 1]]
        if bump is not None: q.g['col'] = q.g['col']*np.clip(1+3.5*(bump[:p.shape[0]][q.f if len(q.p) == len(p) else np.minimum(q.f, len(bump)-1)].mean(1)-1), .5, 1.5)[:, None]
        return q

    def _bun(self, colour, high, ph, size):
        el = 48*_D if high else -12*_D; u = np.array((0, np.sin(el), -np.cos(el))); c = np.array((0, self.eye[1], self.cz)); r = self._last(self.bare, c, u, .2) or .1
        z = u; x = np.array((1., 0, 0)); y = np.cross(z, x); R = np.column_stack((x, z, y))
        q = self.blob(c+u*(r+.020*size), np.array((.036, .026, .036))*size*self.k, colour, rough=.05, rings=12, turn=R, swirl=1.2); q.a['w'][:] = 0; q.a['w'][:, self.names.index('head')] = 1; return q

    def _tail(self, colour, ph, length, low=False):
        el = (-18 if low else 12)*_D; u = np.array((0, np.sin(el), -np.cos(el))); c = np.array((0, self.eye[1], self.cz)); r = self._last(self.bare, c, u, .2) or .1
        s = np.linspace(0, 1, 15); start = c+u*(r+.004); y = start[1]+.022*np.sin(np.minimum(s*4, 1)*np.pi)*(not low)-length*s**1.15; z = np.empty(15)
        for i in range(15):
            hit = self._last(self.full, (0, y[i], self.cz), np.array((0, 0, -1.)), .24) or 0.; z[i] = self.cz-max(hit+.022, r+.030*min(1, s[i]*5)-.02*s[i])
        z = np.minimum.accumulate(z[::-1])[::-1]*.5+z*.5; mid = np.column_stack((0*s, y, z)); rad = np.interp(s, (0, .08, .3, .75, 1), (.011, .017, .021, .016, .003))
        v = np.linspace(0, 2*np.pi, 18, endpoint=False); t = np.gradient(mid, axis=0); t /= norm(t, axis=1)[:, None]; side = np.array((1., 0, 0)); n = np.cross(t, side); bump = 1+.10*np.sin(7*v+ph[0])+.07*np.sin(4*v+ph[1])
        p = (mid[:, None]+(rad[:, None]*bump)[..., None]*(1.15*np.cos(v)[None, :, None]*side+np.sin(v)[None, :, None]*n[:, None])).reshape(-1, 3)
        return self.grid(p, 15, 18, colour, 'hair', bump=np.tile(bump, 15))

    # ---- the plain head ---------------------------------------------------------------------------------------------
    def paint_skin(self, body, tone):
        """Skin colour, and the plain head in place of the scanned one: no eyes, nose, mouth, ears or brows."""
        tone = np.asarray(tone, float); body.p = self.skin.copy(); body.a['rest'] = self.skin.copy(); body.g['col'][:] = tone; body.g['mat'][:] = M['skin']
        body.g['col'] *= 1+.35*self.t.hand[body.f].mean(1)[:, None]*np.array((.02, -.20, -.22))
        w = np.zeros((len(self.egg[0]), 88), 'f4'); w[:, self.names.index('head')] = 1; p, f = self.egg
        a = dict(p=p.copy(), rest=p.copy(), n=np.zeros_like(p), uv=p[:, :2].copy(), w=w, **{'_'+key: np.zeros(len(p)) for key in self.t.fields})
        self.plain = Piece(a, f, dict(mat=np.full(len(f), M['skin']), col=np.tile(tone, (len(f), 1)))); a['n'] = self.plain.normals()
        return join([body.pick(self.keep), self.plain], 'body')

    def _beard_line(self, q, kind):
        a, h = self.field(q.p); x = abs(q.p[:, 0])/self.k; front = q.p[:, 2] > self.cz
        if kind == 'moustache': return np.where(front, np.minimum(.0062*np.sqrt(np.clip(1-(x/.036)**2, 0, 1))-abs(h+.056+3.5*x*x), .036-x), -1)
        top = np.interp(a, (0, 14, 26, 45, 66, 80, 92), (-.050, -.050, -.056, -.054, -.036, -.008, .012)); return np.minimum(top-h, (95-a)*.002)

    def beard(self, kind, colour, seed=0):
        """moustache, short, full: a layer of hair on the plain head."""
        q = Piece({k: v.copy() for k, v in self.plain.a.items()}, self.plain.f, {k: v.copy() for k, v in self.plain.g.items()}); keep = q.clip(self._beard_line(q, kind))
        if len(keep.f) < 10: return None
        t = np.clip(self._beard_line(keep, kind)/.010, 0, 1); a, h = self.field(keep.p); deep = {'moustache': .0060, 'short': .0055, 'full': .0150}[kind]
        d = deep*t*(1 if kind == 'moustache' else np.interp(h, (-.125, -.10, -.05), (1.5, 1.2, .7)))*(1+.35*folds(keep.p, .012, seed, (1, .25, 1)))
        keep.p = keep.p+keep.normals()*np.maximum(d, .0004 if kind != 'moustache' else .0040)[:, None]; keep.g['mat'][:] = M['hair']; keep.g['col'] = np.asarray(colour)*np.random.default_rng(seed).uniform(.8, 1.2, (len(keep.f), 1)); keep.name = 'beard'
        return keep if kind != 'moustache' else turn_hem(keep, .001, .0036)      # its lower edge would look like a mouth

    # ---- on the head --------------------------------------------------------------------------------------------------
    def scarf(self, kind, colour, *, seed=0, pattern=None, room=.0):
        """hijab: around face and neck, lying on the shoulders. tucked: into the coat. chin: knotted under the chin. nape: tied behind."""
        rng = np.random.default_rng(seed); amount = {'hijab': .0032, 'tucked': .0030, 'chin': .0026, 'nape': .0022}[kind]
        gap = lambda a, h: .013+room+(.010*np.clip((a-90)/60, 0, 1) if h > -.04 else .004)
        if kind == 'nape':
            q = self.shell(lambda a, h: .012+room+.010*np.clip((a-100)/60, 0, 1), lambda a: np.interp(a, (0, 60, 85, 110, 135, 180), (.036, .024, .006, .002, -.055, -.070)), taper=.45); a, h = self.field(q.p); value = np.full(len(q.p), 1.)
        else:
            low = {'hijab': -.19, 'tucked': -.215, 'chin': -.16}[kind]
            q = self.shell(gap, lambda a: np.full(np.shape(a), low) if kind != 'chin' else np.interp(a, (0, 30, 70, 120, 180), (-.140, -.140, -.13, -.16, -.24)), ears=True, taper=.55 if kind != 'chin' else .4, cape=(lambda a: np.interp(a, (0, 40, 90, 140, 180), (.11, .10, .045, .03, .025))*rng.uniform(.8, 1.2)) if kind == 'hijab' else None, step=.013, side=.12)
            a, h = self.field(q.p); up, wide = (.052, 51) if kind != 'chin' else (.050, 60); mid = -.036; tall = np.where(h > mid, up-mid, .086)
            value = (np.sqrt((a/wide)**2+((h-mid)/tall)**2)-1)*.05
        d = amount*folds(q.p, .055, seed, (.7, 1.6, .7))+.0016*folds(q.p, .024, seed+3, (.6, 1.8, .6)); q.p = q.p+q.normals()*(d*np.clip(value/.012, .2, 1))[:, None]
        q = q.clip(value); q.g['mat'][:] = M['cloth']; col = np.asarray(colour, float); q.g['col'][:] = col
        if pattern is not None:
            c = q.p; q.paint(np.sin(c@np.array((95, 60, 20.)))+np.sin(c@np.array((-40, 80, 90.))+1)+np.sin(c@np.array((30, -70, 85.))+2)-.9, pattern)
        parts = [turn_hem(q, .012, .003)]
        if kind == 'chin':
            at = self._last(self.full, (0, self.eye[1]-.128*self.k, self.cz), np.array((0, 0, 1.)), .16) or .06
            for s in (-1, 1): parts.append(self.blob(np.array((s*.013, self.eye[1]-.150*self.k, self.cz+at+.014)), (.011, .026, .008), col*.9, mat='cloth', rough=.1, rings=6, turn=_tilt(s*.45)))
            parts.append(self.blob(np.array((0, self.eye[1]-.130*self.k, self.cz+at+.014)), (.013, .010, .011), col*.85, mat='cloth', rough=.06, rings=6))
        if kind == 'nape':
            at = self._last(self.bare, (0, self.eye[1]-.055*self.k, self.cz), np.array((0, 0, -1.)), .16) or .08
            for s in (-1, 1): parts.append(self.blob(np.array((s*.018, self.eye[1]-.105*self.k, self.cz-at-.018)), (.014, .048, .006), col*.92, mat='cloth', rough=.1, rings=6, turn=_tilt(s*.3)))
            parts.append(self.blob(np.array((0, self.eye[1]-.060*self.k, self.cz-at-.014)), (.016, .012, .012), col*.85, mat='cloth', rough=.06, rings=6))
        return self._same(parts, 'scarf')

    def hat(self, kind, colour, *, detail=None, seed=0):
        """cap, flatcap, beanie, officer, bucket, straw, beret."""
        col = np.asarray(colour, float); detail = col*.8 if detail is None else np.asarray(detail, float); a0 = (0, 60, 90, 130, 180)
        low = HATS[kind]
        rise = {'cap': lambda a, h: .015+.012*np.clip(1-a/80, 0, 1)*np.clip(h/.08, 0, 1), 'flatcap': lambda a, h: .016+.006*np.clip(h/.09, 0, 1), 'beanie': lambda a, h: .012+.012*np.clip((h-.05)/.05, 0, 1), 'officer': lambda a, h: .016, 'bucket': lambda a, h: .016+.004*np.clip(h/.1, 0, 1), 'straw': lambda a, h: .017+.006*np.clip(h/.1, 0, 1), 'beret': lambda a, h: .012}[kind]
        q = self.shell(rise, lambda a: np.interp(a, a0, low), taper=.35); a, h = self.field(q.p); k = self.k
        rel = (h-np.interp(a, a0, low)); q.a['_rel'] = rel
        if kind in ('cap', 'bucket', 'straw', 'officer'): q.smooth(10, .5, np.clip((rel-.045)/.03, 0, 1))      # a round crown without a tip
        if kind == 'flatcap':                               # the crown is pulled forward and flat
            t = np.clip(rel/.05, 0, 1); z = q.p[:, 2]-self.cz; q.p[:, 2] += .013*t*k; q.p[:, 1] -= t*np.clip((z+.03)/.13, 0, 1)*.018*k; q.p[:, 0] *= 1+.12*t*np.clip(1-abs(rel-.03)/.05, 0, 1)
        if kind == 'beret':                                 # wide, flat and pulled to one side
            t = np.clip(rel/.022, 0, 1); r = np.hypot(q.p[:, 0], q.p[:, 2]-self.cz); s_ = 1+.30*t*np.clip(r/.06, 0, 1); q.p[:, 0] = q.p[:, 0]*s_+.012*t*k; q.p[:, 2] = self.cz+(q.p[:, 2]-self.cz)*s_-.006*t*k; q.p[:, 1] = np.minimum(q.p[:, 1], self.eye[1]+(.116-.10*q.p[:, 0])*k)
        if kind == 'officer':
            t = np.clip(rel/.045, 0, 1); r = np.hypot(q.p[:, 0], q.p[:, 2]-self.cz); s = 1+.26*t*np.clip(r/.07, 0, 1); q.p[:, 0] *= s; q.p[:, 2] = self.cz+(q.p[:, 2]-self.cz)*s; q.p[:, 1] = np.minimum(q.p[:, 1], self.eye[1]+(.122+.02*np.clip((q.p[:, 2]-self.cz)/.1, -1, 1))*k)
        q.a['w'] = np.zeros_like(q.a['w']); q.a['w'][:, self.names.index('head')] = 1; q.g['mat'][:] = M['cloth' if kind != 'beanie' else 'knit']; q.g['col'][:] = col
        if kind == 'beanie': q.paint(.032-q.a['_rel'], col*.85); n = q.normals(); q.p = q.p+n*(.0045*np.clip((.032-q.a['_rel'])/.004, 0, 1)*(q.a['_rel'] > -.02)+.0010*np.sin(60*q.a['th']))[:, None]
        if kind == 'officer': q.paint(.022-q.a['_rel'], detail)
        q.a.pop('_rel'); parts = [q]
        if kind == 'straw': q.paint(.020-(self.field(q.p)[1]-np.interp(self.field(q.p)[0], a0, low)), detail)
        if kind in ('cap', 'flatcap', 'officer', 'bucket', 'straw'):
            brim = kind in ('bucket', 'straw'); wide, reach = {'cap': (62, .072), 'flatcap': (66, .046), 'officer': (62, .045), 'bucket': (180, .048), 'straw': (180, .080)}[kind]; n = 29 if not brim else 64
            th = np.linspace(-wide, wide, n, endpoint=not brim)*_D; aa = abs(np.degrees(th)); y = self.eye[1]+np.interp(aa, a0, low)*k; rim = np.array([(self._last(self.bare, (0, y[i], self.cz), np.array((np.sin(t), 0, np.cos(t))), .2) or .09)+.014 for i, t in enumerate(th)])
            out = reach*(np.sqrt(np.clip(1-(aa/wide)**2, 0, 1)) if not brim else 1+0*aa); rows = []
            for lay in (0, 1):
                for s in ((0, .35, .7, 1) if lay == 0 else (1, .7, .35, 0)):
                    fw = np.column_stack((np.sin(th)*(rim+out*s*(.35 if not brim else 1)), y+.004-lay*.0035-(.020 if not brim else .030 if kind == 'bucket' else .010)*s**1.3-(.012*s*(aa/wide)**2 if kind == 'cap' else 0), self.cz+np.cos(th)*(rim+out*s*(.35 if not brim else 1))+(out*s*.65 if not brim else 0))); rows.append(fw)
            g = self.grid(np.vstack(rows), 8, n, detail if kind in ('officer', 'cap') else col*.92, 'cloth' if kind != 'officer' else 'leather', closed=brim, bind=lambda p: np.eye(88, dtype='f4')[np.full(len(p), self.names.index('head'))]); g.g['mat'][:] = M['cloth' if kind != 'officer' else 'leather']; parts.append(g)
        parts[0] = turn_hem(parts[0], .010, .003); return self._same(parts, 'hat')

    def glasses(self, colour=(.02, .02, .02), *, round_=False, shade=False):
        k = self.k; parts = []; z = self.cz+(self._last(self.bare, (0, self.eye[1]-.003, self.cz), np.array((0, 0, 1.)), .2) or .09)+.006*k; one = lambda p: np.eye(88, dtype='f4')[np.full(len(p), self.names.index('head'))]
        def tube(path, r, closed):
            path = np.asarray(path, float); m = len(path); t = np.roll(path, -1, 0)-np.roll(path, 1, 0) if closed else np.gradient(path, axis=0); t /= norm(t, axis=1)[:, None]; n = np.cross(t, (0, .2, 1.)); n /= norm(n, axis=1)[:, None]; b = np.cross(t, n); v = np.arange(5)*2*np.pi/5
            p = (path[:, None]+r*(np.cos(v)[None, :, None]*n[:, None]+np.sin(v)[None, :, None]*b[:, None]))
            if closed: p = np.concatenate((p, p[:1]))
            parts.append(self.grid(p.reshape(-1, 3), len(p), 5, colour, 'rubber', bind=one))
        for s in (-1, 1):
            c = np.array((s*.0325*k, self.eye[1]-.003, z)); v = np.linspace(0, 2*np.pi, 20, endpoint=False); e = .8 if round_ else .55; ring = np.column_stack((np.sign(np.cos(v))*abs(np.cos(v))**e*.025, np.sign(np.sin(v))*abs(np.sin(v))**e*(.021 if round_ else .017), -abs(np.cos(v)+s*1)*.0025))*k
            tube(c+ring, .0017*k, True)
            if shade: parts.append(self.grid(np.vstack((c+ring, c+ring*.5+(0, 0, .0012), np.repeat(c[None]+(0, 0, .0016), 20, 0))), 3, 20, (.012, .012, .014), 'eye', bind=one))
            side = self._last(self.bare, (0, self.eye[1]+.002, self.cz+.03), np.array((s, 0, 0.)), .12) or .07
            tube([c+(s*.025*k, .006, -.004), (s*(side+.004), self.eye[1]+.004, self.cz+.040), (s*(side+.006), self.eye[1]+.002, self.cz-.005), (s*(side+.003), self.eye[1]-.018, self.cz-.018)], .0016*k, False)
        tube([(-.008*k, self.eye[1]+.002, z+.002), (0, self.eye[1]+.005, z+.004), (.008*k, self.eye[1]+.002, z+.002)], .0016*k, False)
        return self._same(parts, 'glasses')


def _headphones(self, colour, *, over=0.):
    """A band over the crown and a cushion on each side."""
    k = self.k; one = lambda p: np.eye(88, dtype='f4')[np.full(len(p), self.names.index('head'))]; g = np.linspace(-np.pi/2, np.pi/2, 25); c = np.array((0, self.eye[1]-.012, self.cz-.004)); tree = self.bare; r = np.array([(self._last(tree, c, np.array((np.sin(a), np.cos(a), 0)), .2) or .09)+.024+over for a in g]); r = np.maximum(r, r[12]*np.interp(abs(g), (0, 1.57), (1, .92)))
    mid = c+np.column_stack((np.sin(g)*r, np.cos(g)*r, 0*g)); out = np.column_stack((np.sin(g), np.cos(g), 0*g)); v = np.linspace(0, 2*np.pi, 8, endpoint=False); p = (mid[:, None]+(np.cos(v)[None, :, None]*out[:, None]*.005+np.sin(v)[None, :, None]*np.array((0, 0, 1.))*.013)*k).reshape(-1, 3); parts = [self.grid(p, 25, 8, colour, 'shell', bind=one)]
    for s in (-1, 1): q = self.blob(np.array((s*(r[0]-.006), c[1], c[2])), np.array((.017, .038, .032))*k, colour, mat='shell', rings=8); q.a['w'] = one(q.p); parts.append(q)
    return self._same(parts, 'glasses')


Head.headphones = _headphones


def _tilt(a):
    c, s = np.cos(a), np.sin(a); return np.array(((c, -s, 0), (s, c, 0), (0, 0, 1)))
