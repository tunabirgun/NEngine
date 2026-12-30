# SPDX-License-Identifier: GPL-3.0-or-later
"""One dressed person from a plain description: body, plain head, hair, garments settled in the pose they will be worn in, bags and shoes."""
import numpy as np
from numpy.linalg import norm

from . import garments as G
from .looks import Head, below
from .patterns import carry
from .tailor import COLUMNS, ROWS, Piece, Table, folds, join, pose_piece, settle, stack, to_mesh, turn_hem
from ..solver.person import Person

WOMAN = dict(shoulders=-.026, chest=-.016, bust=.012, waist=-.030, waist_depth=-.018, belly=-.012, hips=.010, seat=.002, thigh=-.002, neck=-.012, arm=-.010)
MAN = dict(shoulders=.018, chest=.008, hips=-.012, neck=.004, arm=.004, belly=-.010)
CHILD = dict(shoulders=-.030, chest=-.018, bust=-.020, waist=-.022, belly=-.012, hips=-.030, seat=-.015, thigh=-.014, neck=-.014, arm=-.012, calf=-.010)
HEAVY = dict(shoulders=.010, chest=.022, bust=.018, waist=.055, waist_depth=.055, belly=.060, hips=.036, seat=.022, thigh=.022, neck=.010, arm=.014, calf=.006)
BONES = 88+COLUMNS*ROWS
_SKIRTS = ('skirt', 'coat', 'apron')


def measures(sex, build):
    """build: -1 thin, 0 average, 1 heavy."""
    base = dict({'m': MAN, 'f': WOMAN, 'c': CHILD}[sex])
    for k, v in HEAVY.items(): base[k] = base.get(k, 0)+v*(build if build > 0 else .35*build)
    return base


def neutral(j, arm=.24, leg=.05):
    """Reference standing pose with the arms a little away from the body, for settling cloth."""
    j = {k: v.copy() for k, v in j.items()}
    def turn(keys, at, ang):
        c, s = np.cos(ang), np.sin(ang); R = np.array(((c, -s, 0), (s, c, 0), (0, 0, 1)))
        for k in keys: j[k][:3, 3] = R@(j[k][:3, 3]-at)+at; j[k][:3, :3] = R@j[k][:3, :3]
    for s, g in (('L', 1), ('R', -1)):
        turn([k for k in j if k in ('upper'+s, 'forearm'+s, 'wrist'+s) or k.startswith('hand'+s)], j['upper'+s][:3, 3].copy(), g*arm)
        turn(['thigh'+s, 'shin'+s, 'ankle'+s, 'toe'+s], j['thigh'+s][:3, 3].copy(), g*leg)
    return j


def wide(maps, n=BONES):
    """Append hem bones that ride with the hips."""
    return np.concatenate((maps, np.repeat(maps[:1], n-len(maps), 0)))


def _garment(t, item, seed):
    """[(piece, cloth name), its parts...]"""
    kind, colour, *more = item; o = dict(more[0]) if more else {}; o.pop('pattern', None); listed = lambda q: q if isinstance(q, list) else [q]
    if kind in ('jeans', 'chinos', 'suit', 'wide', 'track', 'cargo', 'shorts'):
        k = dict(jeans=dict(mat='denim', leg=.011, taper=.12, length=1.0), chinos=dict(mat='twill', leg=.018, taper=.10), suit=dict(mat='twill', leg=.022, taper=.06, length=1.01), wide=dict(mat='cloth', leg=.040, taper=.02, length=1.01), track=dict(mat='shell', leg=.026, taper=.07), cargo=dict(mat='twill', leg=.030, taper=.06, cargo=True), shorts=dict(mat='twill', leg=.028, taper=.03, length=.50))[kind]
        return listed(G.trousers(t, colour, **{**k, **o})), {'jeans': 'denim', 'wide': 'light'}.get(kind, 'twill')
    if kind == 'skirt' and o.pop('cut', None) == 'dress': return G.dress(t, colour, **{**dict(seed=seed), **o}), 'light' if o.get('mat') != 'knit' else 'knit'
    if kind == 'skirt': return [G.skirt(t, colour, **{**dict(length=.62, flare=.14, waves=.010, seed=seed), **o})], 'light'
    if kind in ('sweater', 'turtleneck', 'hoodie', 'tee', 'polo', 'blouse'):
        if kind == 'sweater': return [G.pullover(t, colour, **o)], 'knit'
        if kind == 'turtleneck': return [G.pullover(t, colour, **{**dict(neck='high', ease=.012), **o})], 'knit'
        if kind == 'hoodie': q = G.pullover(t, colour, **{**dict(ease=.024, sleeve_ease=.020), **o}); return [q]+G.hood_down(t, np.asarray(colour)*.95, seed), 'knit'
        if kind == 'tee': return [G.top(t, colour, 'cloth', **{**dict(sleeve=.34, ease=.013, length=.06), **o})], 'light'
        if kind == 'polo': return G.shirt(t, colour, **{**dict(sleeve=.36, mat='knit', placket=False, neck='v0.05'), **o}), 'light'
        return G.shirt(t, colour, **{**dict(tuck=True, neck='v0.09', collar=False, placket=False), **o}), 'light'
    if kind == 'shirt': return G.shirt(t, colour, **o), 'light'
    if kind in ('bomber', 'anorak', 'puffer', 'denim', 'blazer', 'trench', 'coat', 'long', 'tunic', 'cardigan', 'leather', 'overshirt', 'ziphood', 'gilet'):
        if kind == 'cardigan': return G.jacket(t, colour, **{**dict(kind='denim', mat='knit', ease=.022, front='open'), **o})[:1], 'knit'
        return G.jacket(t, colour, **{**dict(kind=kind), **o}), {'overshirt': 'light', 'ziphood': 'knit', 'gilet': 'smooth', 'leather': 'shell', 'bomber': 'shell', 'anorak': 'shell', 'puffer': 'smooth', 'long': 'light', 'tunic': 'light'}.get(kind, 'coat')
    if kind in ('hivis', 'waistcoat'): return G.vest(t, colour, kind={'hivis': 'hivis', 'waistcoat': 'waist'}[kind], **o), 'shell'
    if kind == 'apron': return G.apron(t, colour, **o), 'twill'
    if kind == 'neckscarf': return G.neck_scarf(t, colour, seed=seed, **o), None
    raise ValueError(kind)


def _room(t, q, cloth):
    """How far each vertex may settle, what is pinned and where folds are high."""
    y = q.a['rest'][:, 1]; hi = y.max()
    if q.name == 'bottom':
        s = q.a['_t']; return dict(pin=(y > hi-.03)*1., reach=np.interp(s, [0, .15, .4, .5, .8], [.006, .014, .016, .022, .03]), run=(.55, 1.3, .55), height=np.interp(s, [-.1, 0, .2, .35, .5, .62, .8], [.4, .8, .6, .9, .7, .7, 1.5]))
    if q.name in ('skirt', 'apron'):
        d = hi-y; return dict(pin=(y > hi-.03)*1., reach=np.interp(d, [0, .1, .6], [.003, .012, .04]), run=(1., .12, 1.), height=np.interp(d, [0, .1, .6], [.2, .8, 2.2])*(1 if q.name == 'skirt' else .5))
    A, d, arm = t.arm_length, t.neck[1]+.05-y, q.a['_arm'] > .5; stiff = .7 if cloth == 'coat' else 1.
    low = np.interp(d, [0, .12, .3, .45, .6, .9, 1.3], [.1, .35, .8, 1.3, .9, 1.2, 1.8]); reach = np.interp(d, [0, .12, .3, .6, 1.2], [.003, .008, .018, .03, .045])
    return dict(pin=np.clip((y-t.neck[1]-.02)/.03, 0, 1), reach=np.where(arm, .02, reach), run=(1., .25 if q.name == 'coat' else 1., .8), height=stiff*np.where(arm, np.interp(q.a['_s'], [0, .1, .22, .3, .38, A-.05, A], [.5, .7, .9, 1.4, .9, 1.3, .3]), low))


def _follow(part, before, main):
    """Move a pocket, strap or collar with the garment it was cut from."""
    from mathutils.kdtree import KDTree
    tree = KDTree(len(before))
    for i, v in enumerate(before): tree.insert(v, i)
    tree.balance(); d = main.p[:len(before)]-before; out = np.empty_like(part.p)
    for i, v in enumerate(part.p):
        near = tree.find_n(v, 4); w = np.array([1/(x[2]+.003) for x in near]); out[i] = (w[:, None]*d[[x[1] for x in near]]).sum(0)/w.sum()
    part.p = part.p+out


def _hidden(q, posed, trees, reach, rings=4, skin=False):
    """Vertices with cloth in front of them on all sides, `rings` edges away from the nearest that can be seen."""
    from mathutils import Vector
    n = q.normals(posed); cov = np.zeros(len(posed), bool)
    for i, (v, d) in enumerate(zip(posed, n)):
        o = v+d*.0012
        for tree in trees:
            if tree.ray_cast(o.tolist(), d.tolist(), reach[i])[0] is not None: cov[i] = True; break
            if skin and (h := tree.ray_cast(o.tolist(), (-d).tolist(), .012))[0] is not None and h[1]@Vector(d) > .4: cov[i] = True; break      # skin that already stands out through thin cloth
    e, _ = q.edges(); open_ = cov.copy()
    # Seams of the body mesh share places, not vertices, so nearby open edges stay visible. Lone gaps of a few points do not count.
    for k in range(4+rings):
        bad = ~cov if k >= 2 else cov; hit = bad[e[:, 0]] | bad[e[:, 1]]; cov[e[hit].ravel()] = k < 2
    dist = np.where(open_, 9., 0.)                           # how far under: in edges from the nearest place that can be seen
    for k in range(6):
        for i, j in ((0, 1), (1, 0)): np.minimum.at(dist, e[:, i], dist[e[:, j]]+1)
    sunk = np.clip(dist/(1.5 if skin else 2.5), 0, 1); near = lambda v: (np.bincount(e[:, 0], v[e[:, 1]], len(v))+np.bincount(e[:, 1], v[e[:, 0]], len(v)))/np.maximum(np.bincount(e.ravel(), minlength=len(v)), 1)
    for _ in range(0 if skin else 2): sunk = np.minimum(sunk, .5*sunk+.5*near(sunk))
    return cov, sunk


def _lie(q, outer, neck, gap):
    """What falls from the head on to the shoulders lies on the finished clothes and moves with them."""
    from mathutils.bvhtree import BVHTree
    from mathutils.kdtree import KDTree
    if not outer: return
    at = np.cumsum([0]+[len(o.p) for o in outer]); P = np.vstack([o.p for o in outer]); tree = BVHTree.FromPolygons(P.tolist(), np.vstack([o.f+k for o, k in zip(outer, at)]).tolist()); wide_ = max(o.a['w'].shape[1] for o in outer); W = np.vstack([np.pad(o.a['w'], ((0, 0), (0, wide_-o.a['w'].shape[1]))) for o in outer]); kd = KDTree(len(P)); [kd.insert(v, i) for i, v in enumerate(P)]; kd.balance()
    p = q.p.copy(); w = q.a['w'].copy(); low = np.flatnonzero(p[:, 1] < neck+.07)
    for _ in range(2):
        for i in low:
            h = tree.find_nearest(p[i].tolist(), .06)
            if h[0] is None: continue
            d = float((p[i]-np.array(h[0]))@np.array(h[1]))
            if d < gap: p[i] += np.array(h[1])*(gap-d)
    q.p = p; q.smooth(2, .4, (p[:, 1] < neck+.05)*1.)
    for i in low:
        near = kd.find_n(q.p[i].tolist(), 5); f = np.array([1/(x[2]+.004) for x in near]); u = float(np.clip((neck+.06-q.p[i, 1])/.05, 0, 1))*float(np.clip(1.6-near[0][2]/.03, 0, 1)); own = (f[:, None]*W[[x[1] for x in near]]).sum(0)/f.sum(); w[i] = (1-u)*w[i]+u*own[:w.shape[1]]/max(own[:w.shape[1]].sum(), 1e-6)
    q.a['w'] = w


def _hems(pieces, hem):
    """A shorter tail over a longer one hangs from the same chains at the same height, so the two move as one."""
    for q in pieces:
        w = q.a['w']
        if hem is None or w.shape[1] <= 88: continue
        tail = w[:, 88:].sum(1); on = np.flatnonzero(tail > .02); y = q.p[on, 1]
        if not len(on) or y.min() < hem['bottom']+.03: continue
        h = np.clip((hem['top']-y)/(hem['top']-hem['bottom']), 0, 1)*ROWS; lo = np.minimum(h.astype(int), ROWS-1); u = h-lo; col = np.stack([w[on, 88+c*ROWS:88+(c+1)*ROWS].sum(1) for c in range(COLUMNS)], 1); new = np.zeros((len(on), COLUMNS, ROWS), 'f4'); r = np.arange(len(on)); hips = np.where(lo == 0, 1-u, 0)*tail[on]
        for c in range(COLUMNS): new[r, c, lo] += col[:, c]*u; new[r, c, np.maximum(lo-1, 0)] += np.where(lo > 0, col[:, c]*(1-u), 0)
        w = w.copy(); w[on, 88:] = new.reshape(len(on), -1); w[on, 0] += hips; q.a['w'] = w


def dress(spec, body_file, reference, *, pose=None, trim=True):
    """Returns (person, table, piece). `pose` = joint frames in which the clothes settle, standing neutral if absent."""
    from mathutils.bvhtree import BVHTree
    o = spec; sex = o.get('sex', 'm'); seed = o.get('seed', 0)
    P = Person(body_file, reference, measures={**measures(sex, o.get('build', 0.)), **o.get('measures', {})}, seed=seed, spread=o.get('spread', .35), face=o.get('face', seed), face_gain=o.get('face_gain', 0.), head=o.get('head', 1.)); P.anchor(reference)
    t = Table(P); maps = wide(P.bones(P.pose(neutral(reference) if pose is None else pose))); body = t.surface(); tone = o.get('skin', (.50, .31, .21)); hair, hcol = o.get('hair', ('crop', (.02, .014, .01)))
    legs = o.get('tights'); tight = any(i[0] == 'leggings' for i in o['wear'])
    layers, hem = [], None; bare = any(i[0] == 'neckscarf' for i in o['wear']) or (o.get('scarf') or ' ')[0] == 'hijab'
    foot = o.get('shoes', ('sneaker',)); shoes = None
    if foot:
        foot, own = [v for v in foot if not isinstance(v, dict)], next((v for v in foot if isinstance(v, dict)), {}); low = foot[0] in ('pump', 'flat', 'lowheel', 'blockheel', 'strapShoe', 'slipper'); shin = legs if legs is not None else next((i[1] for i in o['wear'] if i[0] == 'leggings'), tone)
        shoes = G.shoe_parts(t, *foot, **{**(dict(sock=shin) if low else {}), 'skin': tone, **own}); shaft = foot[0] in ('workBoot', 'chelsea', 'ankleboot', 'hightop')
    skin = pose_piece(body, maps), body.f; under = stack(skin, *([] if shoes is None else [(pose_piece(shoes, maps), shoes.f)]))
    for i, item in enumerate(o['wear']):
        if bare and item[0] in ('trench', 'coat', 'long', 'puffer', 'anorak'): item = (*item[:2], {**(item[2] if len(item) > 2 else {}), 'collar': False})
        if foot and shaft and item[0] in ('jeans', 'chinos', 'suit', 'track', 'cargo'): item = (*item[:2], {**(item[2] if len(item) > 2 else {}), 'flare': max(.016, (item[2] if len(item) > 2 else {}).get('flare', 0))})      # room for the shaft of a boot
        if item[0] == 'leggings': legs = item[1]; continue   # as close as skin: a colour of the legs, nothing that could come through
        parts, cloth = _garment(t, item, seed+17*i); main = parts[0]
        how = item[2] if len(item) > 2 else {}; drawn = how.get('pattern') or (('pinstripe', how['stripe'], .045) if item[0] == 'shirt' and how.get('stripe') is not None else None)
        for q in parts: carry(q, drawn if q.name not in ('patch', 'strap') else None, t)
        if cloth:
            ring = getattr(main, 'hem', None); name = main.name; before = main.p.copy()
            settle(main, maps, under, cloth=cloth, seed=seed*31+i, base=skin, gap=.004 if i == 0 else .006, **_room(t, main, cloth)); main.hem = ring
            for q in parts[1:]: _follow(q, before, main)
            if ring is not None and (hem is None or ring['bottom'] < hem['bottom']): hem = ring
            solid = turn_hem(main); solid.name = name; layers.append([solid]+parts[1:]); under = stack(under, (main.posed, main.f))
        else: layers.append(parts)
    for bag in o.get('bags', ()):
        kind, colour, *more = bag; k = dict(more[0]) if more else {}; worn = [q for l in layers for q in l[:1] if q.name not in ('scarf', 'bag', 'strap')]
        layers.append({'backpack': G.backpack, 'bag': G.shoulder_bag, 'shoulder': G.shoulder_bag, 'beltbag': G.belt_bag}[kind](t, worn, colour, **k))
    if o.get('watch'): layers.append([q for q in [G.bracelet(t, o['watch'], 1)] if q is not None])
    layers = [l for l in layers if l]
    over = [i for i, l in enumerate(layers) if l[0].name in ('jacket', 'coat', 'vest', 'top', 'shirt')]
    for i in over[:-1]: layers[i] = [q for q in layers[i] if q.name != 'collar']      # a collar under another garment only comes through it
    # ---- head
    outer = [l[0] for l in layers if l[0].name not in ('bottom', 'skirt', 'apron', 'scarf', 'bag', 'strap')]
    H = Head(t, (np.vstack([q.p for q in outer]), np.vstack([q.f+k for q, k in zip(outer, np.cumsum([0]+[len(q.p) for q in outer]))])) if outer else None); hat, scarf = o.get('hat'), o.get('scarf')
    body = H.paint_skin(body, tone); top = []
    if scarf is None or scarf[0] in ('chin', 'nape'): top.append(H.hair(hair, hcol, seed=seed, recede=o.get('recede', 0.), under=below(hat[0] if hat else scarf[0]) if hat or scarf else None))
    if o.get('beard'): top.append(H.beard(o['beard'], hcol, seed))
    if hat: top.append(H.hat(hat[0], hat[1], detail=hat[2] if len(hat) > 2 else None))
    if scarf: top.append(H.scarf(scarf[0], scarf[1], seed=seed, pattern=scarf[2] if len(scarf) > 2 else None))
    if o.get('glasses'): top.append(H.glasses(round_=o['glasses'] == 'round', **(dict(shade=True) if o['glasses'] == 'sun' else {})))
    if o.get('phones'): top.append(H.headphones(o['phones'], over=.012 if hat or scarf else .0))
    top = [q for q in top if q is not None]; long_hair = scarf is None and hair in ('long', 'wavylong')
    for q in top:
        if q.name == 'scarf' and scarf[0] != 'nape' or q.name == 'hair' and long_hair: _lie(q, outer, P.rest['neck'][1], .009 if q.name == 'scarf' else .005)
    if long_hair or scarf: layers = [[q for q in l if q.name != 'collar'] for l in layers]
    if legs is not None:                                    # tights are a colour of the legs
        body.g['col'][body.a['_leg'][body.f].min(1) > .3] = legs; body.g['mat'][body.a['_leg'][body.f].min(1) > .3] = G.M['knit']
        if tight: low = body.a['rest'][body.f][:, :, 1].max(1) < t.waist; low &= body.a['_hand'][body.f].max(1) < .1; low &= body.a['_arm'][body.f].max(1) < .1; body.g['col'][low] = legs; body.g['mat'][low] = G.M['knit']
    if shoes is not None: body = body.pick(body.a['_t'][body.f].min(1) < t.leg_length-.035)
    # ---- drop what nobody can ever see
    pieces = [body]+[q for l in layers for q in l]+top+([shoes] if shoes is not None else [])
    if trim:
        posed = {}; tree = []; clothes = sum(l[0].name not in ('bag', 'strap') for l in layers)
        for l in layers+[[q] for q in top if q.name in ('scarf', 'hat')]:
            q = l[0]; x = pose_piece(q, maps); posed[id(q)] = x; tree.append(BVHTree.FromPolygons(x.tolist(), q.f.tolist(), all_triangles=True))
        def cut(q, trees, rings, whole=False):
            if not trees: return q
            x = pose_piece(q, maps); reach = np.where(q.a['_leg'] > .4, .24 if hem is not None else .05, .06); hid, sunk = _hidden(q, x, trees, reach, 0 if whole else rings, q is body)
            if whole:                                       # collars, pockets and straps stay whole or go whole, never in shreds
                return q if hid.mean() < .55 else q.pick(np.zeros(len(q.f), bool))
            q.p = q.p-(.010 if q is body else .007)*q.normals()*sunk[:, None]        # covered cloth lies a little deeper, so it stays under when the body bends
            out = q.pick(~hid[q.f].all(1)); out.name = q.name
            return out
        new = [cut(body, tree, 3)]
        for q in (l[0] for l in layers if l[0].name == 'bottom'):      # no leg is left over inside trousers
            b = new[0]; new[0] = b.pick(~((b.a['_leg'] > .5) & (b.a['rest'][:, 1] > q.a['rest'][:, 1].min()+.04))[b.f].all(1)); new[0].name = b.name
        for i, l in enumerate(layers):
            for j, q in enumerate(l): new.append(cut(q, tree[i+1:clothes], 4, j > 0) if i+1 < clothes else q)
        for q in top: new.append(cut(q, [tree[-1]], 2) if q.name == 'hair' and scarf else q)
        pieces = new+([shoes] if shoes is not None else [])
    pieces = [q for q in pieces if len(q.f)]
    for i, q in enumerate(pieces): q.g['part'] = np.full(len(q.f), i)
    for q in pieces:
        if 'pat' not in q.a: carry(q)
    _hems(pieces, hem); out = join(pieces, 'person'); out.names = [q.name for q in pieces]; out.hem, out.neck = hem, P.rest['neck'][1]+.035
    return P, t, out
