# SPDX-License-Identifier: GPL-3.0-or-later
"""Clothes for a whole GNM person, cut with `scene.tailor`. Finishes: see MATS. Colours are linear RGB per face."""
from functools import lru_cache

import numpy as np
from numpy.linalg import norm

from .tailor import COLUMNS, ROWS, Piece, Table, extend, hang, join, turn_hem

MATS = ('skin', 'hair', 'eye', 'knit', 'cloth', 'twill', 'denim', 'leather', 'shell', 'rubber', 'metal', 'reflex', 'lace', 'lamp', 'nylon')
M = {k: i for i, k in enumerate(MATS)}


def _mark(q, mat, colour):
    q.g['mat'][:] = M[mat]; q.g['col'][:] = colour; return q


def trousers(t, colour, mat='twill', *, rise=.03, ease=.010, leg=.018, taper=.10, length=1.0, turn_up=None, belt=None, flare=0., wash=0., cargo=False):
    """leg = room around the thigh, taper = how fast a leg may narrow below its widest place (0 hangs straight)."""
    q = t.surface(); top = t.waist-.02+rise
    q = q.clip(top-q.p[:, 1]); q = q.clip(np.where(q.a['_leg'] > .5, t.leg_length*length-.004-q.a['_t'], 1.)); q = q.pick(q.a['_arm'][q.f].max(1) < .3)
    L = t.leg_length
    hang(t, q, gap=((t.crotch, t.hip, top), (.02, ease+.004, .004)), taper=((t.crotch, top), (.3, .4)), start=t.waist,
         leg=dict(gap=((.0, .12, L*.55, L), (ease, ease+.4*leg, leg*.8, leg+flare)), taper=((0., .2, .45, L), (.16, taper, taper, taper)), start=.10))
    q.smooth(3, .5); r = q.a['rest']; q.smooth(35, .5, np.clip(1.5-np.sqrt((r[:, 0]/.06)**2+((r[:, 1]-t.crotch-.02)/.07)**2), 0, 1)); _mark(q, mat, colour)
    if turn_up is not None: q.paint(q.a['_t']-(L*length-.045), turn_up)
    # Pockets and the seam down the side of the leg.
    dark = np.asarray(colour)*.72
    q.paint(.0022-abs(abs(q.a['rest'][:, 2]-(-.012-.02*np.clip((t.hip-q.a['rest'][:, 1])/.7, 0, 1)))) - 10*(abs(q.a['rest'][:, 0]) < .12+.05*np.clip((t.hip-q.a['rest'][:, 1])/.7, 0, 1)), dark)
    q.paint(np.where(q.a['_leg'] > .9, -1, q.p[:, 1]-(top-.034)), belt if belt is not None else dark*1.15, None if belt is None else M['leather'])
    if wash:                                                # worn denim: lighter thighs and seat
        r = q.a['rest'][q.f].mean(1); d = q.a['_t'][q.f].mean(1); k = wash*np.exp(-((d-.24)/.16)**2)*np.clip(abs(r[:, 2])/.05, 0, 1)+.5*wash*np.exp(-((d-.55)/.12)**2); q.g['col'] = q.g['col']*(1+k)[:, None]
    q.name = 'bottom'
    if not cargo: return q
    parts = [q]; c = np.asarray(colour, float); d = .74*norm(t.j['left_knee']-t.j['left_leg'])
    for side, k in (('left', 1), ('right', -1)):            # a flat box on the outside of each thigh
        on = (k*q.p[:, 0] > 0) & (abs(q.a['_t']-d) < .07) & (q.a['_leg'] > .5); x = (k*q.p[on, 0]).max(); at = np.array((k*(x+.002), q.p[on, 1].mean(), q.p[on, 2].mean())); box = bag_body(t, at, (.026, .155, .125), c*.9, mat=mat, bone=side+'_leg', power=.22); box.paint(box.p[:, 1]-at[1]-.036, c*.68); box.name = 'patch'; parts.append(box)
    return parts


def neckline(t, q, kind):
    """Positive outside the neck opening: a ring around the neck that dips in front."""
    x, y, z = q.a['rest'].T; ny = t.neck[1]; rho = np.hypot(x, z-t.neck[2]-.004)
    ring, dip = {'crew': (.074, .012), 'round': (.080, .040), 'high': (.090, -.058), 'open': (.086, .045), 'boat': (.100, .028)}.get(kind, (.076, .010))
    a, b = np.maximum(rho-ring, ny+np.interp(z, (-.05, -.01, .05), (.030, .020, -dip))-y), ny+np.interp(abs(x), (.075, .10), (.05 if kind != 'high' else .062, .3))-y; k = .008; line = np.minimum(a, b)-k*np.log1p(np.exp(-np.minimum(abs(a-b)/k, 30)))      # both cuts run into each other in a curve
    if kind[0] == 'v':                                   # 'v0.12' = V neck of that depth
        d = float(kind[1:]); line = np.minimum(line, np.where(z > -.01, abs(x)*(d+.05)/.075+(ny-.01-d)-y, 1.))
    return line


def top(t, colour, mat='knit', *, neck='crew', sleeve=1.0, length=.06, ease=.012, cuff=.010, taper=.35, sleeve_ease=.012, sleeve_taper=.13, rib=None,
        rib_hem=.045, open_front=None, name='top', shoulder=0.):
    """sleeve = share of the arm covered, length = metres below the hip line. open_front(y) gives half the gap of an open jacket."""
    q = t.surface(); y0 = t.hip-length+.10
    q = q.pick((q.a['_head'][q.f].max(1) < .5) | (q.p[q.f][:, :, 1].min(1) < t.neck[1]+.12))
    q = q.clip(np.where(q.a['_arm'] > .5, 1., q.p[:, 1]-y0)); q = q.clip(t.arm_length*sleeve-.006-q.a['_s']) if sleeve > .15 else q.clip(np.maximum(sleeve*.2-q.a['_sr'], (.14-q.a['_arm'])*.2)); q = q.clip(neckline(t, q, neck))
    q = q.pick(q.a['_leg'][q.f].max(1) < .97) if length < .10 else q
    if open_front is not None:
        x, y, z = q.a['rest'].T; q = q.clip(np.where(z > .0, abs(x)-open_front(y), 1.))
    A = t.arm_length*sleeve; s0 = t.j['left_arm'][1]
    hang(t, q, gap=((y0, t.waist, t.waist+.18, s0, s0+.1), (ease*1.15, ease*1.1, ease, ease*.7+shoulder, ease*.45+shoulder)),
         taper=((y0, t.waist-.02, t.waist+.08, s0), (0., taper*.5, taper, taper)),
         sleeve=dict(gap=((0., .10, .5*A, A), (ease*.8+shoulder, sleeve_ease, sleeve_ease, cuff)), taper=((0., .2, A-.07, A), (.10, sleeve_taper, sleeve_taper, .6)), start=.05))
    q.smooth(4, .5); _mark(q, mat, colour)
    if rib is not None:
        q.paint(np.where(q.a['_arm'] > .6, q.a['_s']-(A-.05), -1), rib); q.paint(np.where(q.a['_arm'] > .4, -1, y0+rib_hem-q.p[:, 1]), rib)
        q.paint(.018-neckline(t, q, neck), rib)
    q.name = name; return q


def standing_collar(t, q, height=.035, spread=.012, colour=None, fold=None, back_only=False):
    """A strip that rises from the neck edge. fold = width of the leaf that turns down again."""
    loop = max(q.loops(), key=lambda l: q.a['rest'][l, 1].max() if len(l) > 8 else -99); high = (q.a['rest'][loop, 1] > t.neck[1]-.055) & (np.hypot(*q.a['rest'][loop][:, [0, 2]].T) < .14)
    if not high.all():                                   # an open front: only the part around the neck
        ring = loop[:-1] if loop[0] == loop[-1] else loop; high = high[:len(ring)]; k = int(np.flatnonzero(~high)[0]); ring, high = np.roll(ring, -k), np.roll(high, -k); at = np.flatnonzero(high)
        if len(at) < 6: return None
        loop = ring[at[0]:at[-1]+1]
    return _strip(t, q, loop, [(height*.5, spread*.3), (height, spread*.6)]+([] if fold is None else [(height*1.02, spread*.6+.006), (height*.6, spread+.012), (height-fold, spread+.018)]), colour)


def _strip(t, q, loop, steps, colour):
    closed = loop[0] == loop[-1]; ring = loop[:-1] if closed else loop; p = q.p[ring]; c = np.array((0, 0, t.neck[2]+.005))
    out = (p-c)*(1, 0, 1); out /= np.maximum(norm(out, axis=1), 1e-9)[:, None]
    rows = [p]+[p+np.array((0, 1, -.12))*up+out*side for up, side in steps]; m, k = len(ring), len(rows)
    a = {n: np.concatenate([v[ring]]*k) for n, v in q.a.items()}; a['p'] = np.vstack(rows)
    idx = np.arange(k*m).reshape(k, m); A, B = idx[:-1], idx[1:]; R = (lambda z: np.roll(z, -1, 1)) if closed else (lambda z: z[:, 1:]); L = (lambda z: z) if closed else (lambda z: z[:, :-1])
    f = np.vstack((np.stack((R(A), L(A), L(B)), -1).reshape(-1, 3), np.stack((R(A), L(B), R(B)), -1).reshape(-1, 3)))
    col = q.g['col'][0] if colour is None else colour
    return Piece(a, f, dict(mat=np.full(len(f), q.g['mat'][0]), col=np.tile(col, (len(f), 1))), 'collar')


def skirt(t, colour, mat='cloth', *, length=.55, flare=.06, waves=.0, ease=.008, rise=.03, seed=0):
    """length = metres below the hip line."""
    q = t.surface(); hi, lo = t.waist-.02+rise, t.hip-.035
    q = q.clip(hi-q.p[:, 1]); q = q.clip(q.p[:, 1]-lo); q = q.pick(q.a['_arm'][q.f].max(1) < .3)
    hang(t, q, gap=((lo, t.waist, hi), (ease+.006, ease, .003)), taper=((lo, hi), (.0, .15)), start=t.waist+.02); q.smooth(4, .5); _mark(q, mat, colour)
    loop = min(q.loops()[:2], key=lambda l: q.p[l, 1].mean()); q = extend(t, q, loop, t.hip-length, flare=flare, waves=waves, seed=seed)
    q.paint(q.p[:, 1]-(hi-.03), np.asarray(colour)*.8); q.name = 'skirt'; return q


def dress(t, colour, *, length=.50, flare=.10, sleeve=1., neck='round', mat='cloth', waves=.004, ease=.010, belt=None, seed=0):
    """One piece from the neck to `length` metres below the hip line, close at the waist, with a belt in another colour if wanted."""
    c = np.asarray(colour, float); y0 = t.hip+.045; q = top(t, c, mat, neck=neck, sleeve=sleeve, ease=ease, length=t.hip+.10-y0, taper=.55, name='coat', cuff=.008 if sleeve > .6 else .016)
    q = extend(t, q, _chain(q, y0), t.hip-length, flare=flare, waves=waves, seed=seed, gap=.012); q.smooth(14, .5, np.clip(1.6-abs(q.p[:, 1]-y0+.02)/.045, 0, 1)); q.name = 'coat'; parts = [q]
    if belt is not None: parts.append(patch(q, np.minimum(.018-abs(q.p[:, 1]-t.waist-.012), .5-q.a['_arm']), belt, lift=.005, mat='leather'))
    return [p for p in parts if p is not None]


# Shoes that differ from an engine last in a few measures: base kind and what changes.
LASTS = dict(running=('sneaker', dict(sole=.031, spring=.016, toe=1.0)), hightop=('sneaker', dict(shaft=[.112, .043, .054], box=.038)), slipon=('sneaker', dict(laces=0, throat=[.60, .064], side=.052)), flat=('pump', dict(heel=.006, slim=1., sole=.005, toe=.88, throat=[.72, .034])),
             lowheel=('pump', dict(heel=.036, slim=.5)), blockheel=('strapShoe', dict(heel=.040, slim=.85)), ankleboot=('chelsea', dict(heel=.040, toe=.88)), sandal=('pump', dict(heel=.008, slim=1., sole=.012, toe=1.02, width=.96, throat=[.70, .036])), soft=('loafer', dict(strap=None, heel=.012, toe=1.06)))


@lru_cache(maxsize=80)
def _last_of(kind, side):
    from . import gnm_shoes as S
    if kind not in LASTS: return S._last(kind, side)
    base, own = LASTS[kind]; spec = S.footwearKind(base); shaft = own.get('shaft') or spec.shaft; heel = own.get('heel', spec.heel)
    foot = None if shaft else S.Obj(ankle=[0, S.ANKLE/S._RATIO, -S.WORN_LAST.heel*S.SCALE/S._RATIO], half=[.035/S._RATIO, .041/S._RATIO], rise=.032/S._RATIO)
    return S.footwearGeometry(S.Obj(kind=base, side=side, length=S._LENGTH, segments=S._SEGMENTS, measures=S.Obj(**{**own, 'heel': min(heel, S.HEEL_ROOM*S.SCALE/S._RATIO), 'spring': min(own.get('spring', spec.spring), S.TOE_SPRING)}), foot=foot))


def shoe_parts(t, kind='sneaker', leather=(.7, .69, .66), sole=(.75, .74, .70), detail=(.55, .55, .53), *, sock=(.05, .05, .06), back=None, stripe=None, straps=None, skin=(.5, .31, .21)):
    """The engine's footwear, fitted to this person, as Pieces. back = colour of the heel, stripe = of the sides, straps = a sandal: bands of this colour over the bare foot."""
    from .gnm_shoes import _fit
    person, out = t.person, []
    for side, short in (('right', 'R'), ('left', 'L')):
        src = _last_of(kind, side); foot = person.rest[side+'_foot']; flat = person.soles[short]
        for role, pts, groups in _fit(person, side, short, src):
            f = np.asarray(src.parts[role].index.array, int).reshape(-1, 3); w = np.zeros((len(pts), 88), 'f4')
            for bone, g in zip(('foot', 'toe_base', 'knee'), groups): w[:, person.names.index(f'{side}_{bone}')] = g
            col = {'leather': leather, 'sole': sole, 'edge': np.asarray(sole)*.8, 'rubber': sole, 'lace': detail, 'metal': (.5, .45, .35), 'sock': skin if straps is not None else sock}.get(role, np.asarray(leather)*.8)
            mat = {'leather': 'leather', 'sole': 'rubber', 'edge': 'rubber', 'rubber': 'rubber', 'metal': 'metal', 'sock': 'knit'}.get(role, 'cloth')
            a = dict(p=pts, w=w, uv=pts[:, [0, 2]], rest=pts.copy(), n=np.zeros_like(pts))
            for k in t.fields: a['_'+k] = np.zeros(len(pts))
            q = Piece(a, f, dict(mat=np.full(len(f), M[mat]), col=np.tile(np.asarray(col, float), (len(f), 1))), 'shoes'); own = lambda: (q.p-foot)@flat.T      # along the shoe from the ankle, height above it
            if role == 'leather':
                if straps is not None: q.g['col'][:] = skin; z = own()[:, 2]; q.paint(np.maximum(.016-abs(z-.105), np.maximum(.013-abs(z-.055), .012-abs(z+.030))), straps)
                if back is not None: q.paint(-.022-own()[:, 2], back)
                if stripe is not None: x = own(); q.paint(np.where(abs(x[:, 0]) > .024, .0075-abs(abs(x[:, 2]-.028+.5*(x[:, 1]+.05))-.013), -1), stripe)
            out.append(q)
    return join(out, 'shoes')


# ---- layers on a garment ------------------------------------------------------------------------------------------
def patch(q, value, colour, *, lift=.004, mat=None, rim=True):
    """A second layer cut from a garment where value > 0: pockets, lapels, reflective bands, straps, aprons."""
    out = Piece({k: v.copy() for k, v in q.a.items()}, q.f.copy(), {k: v.copy() for k, v in q.g.items()}, 'patch').clip(value)
    if not len(out.f): return None
    out.p = out.p+out.normals()*lift; out.g['col'][:] = colour
    if mat is not None: out.g['mat'][:] = M[mat]
    return turn_hem(out, lift*.4, lift*.55) if rim else out


def _chain(q, y0):
    """The lower edge of a garment as one ordered line, open or closed."""
    loop = max((l for l in q.loops()), key=lambda l: (q.p[l, 1] < y0+.003).sum()); low = q.a['rest'][loop, 1] < y0+.004
    if low.all(): return loop
    ring = loop[:-1] if loop[0] == loop[-1] else loop; low = low[:len(ring)]; k = int(np.flatnonzero(~low)[0]); ring, low = np.roll(ring, -k), np.roll(low, -k); at = np.flatnonzero(low); return ring[at[0]:at[-1]+1]


def lapels(t, q, width, y_low, colour, lift=.006, edge=None):
    """Both lapels of an open front, from the neck to `y_low`."""
    x, y, z = q.a['rest'].T; top = t.neck[1]+.03; u = np.clip((y-y_low)/(top-y_low), 0, 1); line = np.minimum(width*np.sin(np.pi*np.clip(u*.85+.0, 0, 1))**.7, width)
    gap = edge(y); return patch(q, np.where((z > 0) & (q.a['_arm'] < .5), np.minimum(gap+line-abs(x), np.minimum(y-y_low, top+.02-y)), -1), colour, lift=lift)


def buttons(q, ys, x=.0, colour=(.05, .05, .05), size=.0045):
    """Small round buttons painted on the front at the given heights."""
    for y in ys: r = q.a['rest']; q.paint(np.where((r[:, 2] > 0) & (q.a['_arm'] < .5), size-np.hypot(r[:, 0]-x, r[:, 1]-y), -1), colour)
    return q


def pullover(t, colour, **k): return top(t, colour, 'knit', **{**dict(rib=np.asarray(colour)*.75, ease=.016, sleeve_ease=.014, length=.07), **k})


def shirt(t, colour, *, tuck=False, stripe=None, neck='v0.05', sleeve=1., mat='cloth', collar=True, ease=.012, length=None, placket=True):
    q = top(t, colour, mat, neck=neck, sleeve=sleeve, ease=ease, length=(-.02 if tuck else .09) if length is None else length, name='shirt', sleeve_ease=.013); c = np.asarray(colour, float); r = q.a['rest']
    if sleeve > .9: q.paint(np.where(q.a['_arm'] > .6, q.a['_s']-(t.arm_length*sleeve-.055), -1), c*.93)
    r = q.a['rest']
    if placket: q.paint(np.where(r[:, 2] > 0, .0011-abs(abs(r[:, 0])-.014), -1), c*.72); buttons(q, np.arange(t.hip, t.neck[1]-.02, .085), colour=c*.5+.02)
    return [q]+[x for x in ([standing_collar(t, q, .030, .008, c*1.03, fold=.012)] if collar else []) if x is not None]


OPEN = {'closed': None, 'open': lambda t: (lambda y: np.interp(y, (t.hip-.2, t.waist, t.neck[1]-.12, t.neck[1]+.05), (.085, .060, .055, .045))),
        'blazer': lambda t: (lambda y: np.interp(y, (t.hip-.12, t.hip+.02, t.waist+.03, t.waist+.05, t.neck[1]-.06, t.neck[1]+.05), (.045, .012, .0015, .0015, .062, .060))),
        'zip': lambda t: (lambda y: np.interp(y, (t.hip-.1, t.neck[1]-.16, t.neck[1]-.13, t.neck[1]+.05), (.0012, .0012, .020, .045)))}


def jacket(t, colour, *, kind='bomber', front='open', length=None, mat=None, trim=None, ease=.020, sleeve=1.02, collar=True):
    """bomber, anorak, puffer, denim, blazer, trench, coat, long, tunic, parka, leather, overshirt, ziphood, gilet."""
    c = np.asarray(colour, float); trim = c*.8 if trim is None else np.asarray(trim, float); long = kind in ('trench', 'coat', 'long', 'tunic', 'parka')
    mat = mat or dict(bomber='shell', anorak='shell', puffer='shell', denim='denim', blazer='twill', trench='twill', coat='twill', long='cloth', tunic='cloth', parka='shell', leather='leather', overshirt='cloth', ziphood='knit', gilet='shell')[kind]
    drop = length if length is not None else dict(bomber=.05, anorak=.13, puffer=.08, denim=.04, blazer=.13, trench=.42, coat=.36, long=.72, tunic=.25, parka=.24, leather=.05, overshirt=.10, ziphood=.06, gilet=.07)[kind]
    gap = OPEN[front] and OPEN[front](t); y0 = t.hip+.045 if long else t.hip-drop+.10
    if kind == 'gilet': sleeve = .12
    q = top(t, c, mat, neck='round' if kind != 'tunic' else 'crew', sleeve=sleeve, ease=ease, length=t.hip+.10-y0, open_front=gap, sleeve_ease=ease*.78, cuff=ease*.62, taper=.42 if kind != 'trench' else .5, shoulder=.004, name='jacket')
    r = q.a['rest']; parts = []; body = q.a['_arm'] < .5
    if kind in ('bomber', 'ziphood'): q.paint(np.where(q.a['_arm'] > .5, q.a['_s']-(t.arm_length*sleeve-.055), y0+.055-q.p[:, 1]), trim, M['knit'])
    if kind in ('puffer', 'gilet'):
        s = np.where(q.a['_arm'] > .55, q.a['_s'], q.a['rest'][:, 1]); q.p = q.p+q.normals()*(.011*abs(np.sin(np.pi*s/.075))**.6)[:, None]
    if front in ('zip', 'closed') and kind != 'tunic': r = q.a['rest']; q.paint(np.where((r[:, 2] > 0) & (q.a['_arm'] < .5), .003-abs(r[:, 0]), -1), trim*.7)
    r = q.a['rest']
    if kind in ('denim', 'overshirt'):
        q.paint(np.where(q.a['_arm'] < .5, .0016-abs(q.p[:, 1]-(t.neck[1]-.13)), -1), c*.6); r = q.a['rest']; q.paint(np.where((r[:, 2] > 0) & (q.a['_arm'] < .5), .0014-abs(abs(r[:, 0])-.075-.04*(t.neck[1]-.13-r[:, 1])), -1), c*.6)
    r = q.a['rest']
    if kind not in ('long', 'puffer', 'gilet'):                      # pocket openings
        yp = t.waist-.03 if kind != 'blazer' else t.hip+.05; q.paint(np.where((r[:, 2] > 0) & (q.a['_arm'] < .5), np.minimum(.055-abs(abs(r[:, 0])-.095), .0035-abs(q.p[:, 1]-yp-.35*(abs(r[:, 0])-.095)*(kind != 'blazer'))), -1), trim*.75)
    if gap is not None and (kind in ('blazer', 'leather') or kind in ('trench', 'coat')): parts.append(lapels(t, q, .050 if kind != 'coat' else .06, t.waist+(.05 if kind == 'blazer' else .12 if kind != 'leather' else .20), c*.96, edge=gap))
    if kind in ('trench', 'coat', 'long') and front == 'closed': q = buttons(q, np.arange(t.waist-.05, t.neck[1]-.03, .11), .035 if kind != 'long' else 0., c*.35, .007)
    if kind == 'trench' and front == 'closed': q = buttons(q, np.arange(t.waist+.06, t.neck[1]-.03, .11), -.035, c*.35, .007)
    if long:
        cz = None; loop = _chain(q, y0); q = extend(t, q, loop, t.hip-drop, flare=dict(trench=.13, coat=.08, long=.10, tunic=.10, parka=.06)[kind], waves=.005, gap=.026); q.name = 'coat'
        if gap is not None: q.hem['open'] = True
        if kind == 'trench': parts.append(patch(q, np.minimum(.021-abs(q.p[:, 1]-t.waist-.01), .5-q.a['_arm']), c*.86, lift=.006))
    if kind in ('parka', 'ziphood') and collar: parts += hood_down(t, c*.92, 0)
    elif collar and kind not in ('tunic',):
        fold = dict(denim=.018, overshirt=.016, leather=.018, trench=.022, coat=.020, blazer=.012, long=.010).get(kind); parts.append(standing_collar(t, q, dict(anorak=.055, puffer=.050, gilet=.045, bomber=.030).get(kind, .036), .016, trim if kind == 'bomber' else c*.97, fold=fold))
    return [q]+[p for p in parts if p is not None]


def _armhole(t, q):
    """Without sleeves the cloth under the arm stays with the trunk; only what lies on the shoulder goes with the arm."""
    limb = np.array([any(k in b for k in ('_arm', '_elbow', '_hand')) for b in t.person.names]); w = q.a['w'].copy(); m = len(limb); arm = w[:, :m][:, limb].sum(1); s0 = t.j['left_arm'][1]
    k = np.clip((q.a['rest'][:, 1]-(s0-.055))/.06, 0, 1); k = k*k*(3-2*k)*.75; rest = w.sum(1)-arm; near = q.a['rest'][np.flatnonzero(arm < .05)]; own = w[np.flatnonzero(arm < .05)]
    for i in np.flatnonzero((arm > .02) & (k < 1)):
        o = own[np.argsort(((near-q.a['rest'][i])**2).sum(1))[:6]].mean(0) if rest[i] < .3 else np.where(np.pad(limb, (0, w.shape[1]-m)), 0, w[i]); free = arm[i]*(1-k[i]); w[i] = np.where(np.pad(limb, (0, w.shape[1]-m)), w[i]*k[i], w[i])+free*o/max(o.sum(), 1e-6)
    q.a['w'] = w


def vest(t, colour=(.85, .32, .02), band=(.62, .64, .62), *, ease=.030, kind='hivis'):
    """hivis: safety vest with two reflective bands. waist: waistcoat."""
    gap = OPEN['zip'](t) if kind == 'hivis' else (lambda y: np.interp(y, (t.hip-.05, t.hip+.05, t.waist+.05, t.neck[1]-.08, t.neck[1]+.05), (.030, .0015, .0015, .055, .055)))
    q = top(t, colour, 'cloth', neck='round', sleeve=.12, ease=ease, length=.10 if kind == 'hivis' else .03, open_front=gap, name='vest', sleeve_ease=.03, cuff=.024, taper=.4); _armhole(t, q); y = q.p[:, 1]; parts = []
    if kind == 'hivis':
        for h in (t.waist-.02, t.waist+.13): parts.append(patch(q, np.minimum(.026-abs(q.p[:, 1]-h), .55-q.a['_arm']), band, lift=.0025, mat='reflex'))
        parts.append(patch(q, np.minimum(.024-abs(abs(q.a['rest'][:, 0])-.105), np.minimum(q.p[:, 1]-(t.waist+.155), .55-q.a['_arm'])), band, lift=.0025, mat='reflex'))
    else: q = buttons(q, np.arange(t.hip+.04, t.waist+.06, .06), 0., (.03, .03, .03))
    return [q]+[p for p in parts if p is not None]


def apron(t, colour, *, length=.42, bib=False, ease=.030):
    q = skirt(t, colour, 'twill', length=length, flare=.03, ease=ease, rise=.045); hem = q.hem; th = np.arctan2(q.p[:, 0], q.p[:, 2]-hem['cz']); q = q.clip(1.62-abs(th)); q.hem = hem; q.name = 'apron'
    r = q.p; q.paint(np.where(q.p[:, 2] > 0, np.minimum(.075-abs(r[:, 0]), .0015-abs(r[:, 1]-t.hip+.02)), -1), np.asarray(colour)*.6); parts = [q]
    if bib:
        b = top(t, colour, 'twill', neck='round', sleeve=.05, ease=ease, length=-.02, name='bib'); x, y, z = b.a['rest'].T; b = b.clip(np.where((z > 0) & (b.a['_arm'] < .4), np.minimum(.105-abs(x), t.neck[1]-.10-y), -1)); parts.append(b)
        s = top(t, colour, 'twill', neck='round', sleeve=.05, ease=ease-.004, length=-.02); x, y, z = s.a['rest'].T; parts.append(patch(s, np.where((z > -.02), np.minimum(.010-abs(abs(x)-.075), y-(t.neck[1]-.105)), -1), colour, lift=.004))
    return [p for p in parts if p is not None]


def neck_scarf(t, colour, *, seed=0, tails=True, stripe=None):
    """A scarf wound around the neck with one or two ends hanging in front."""
    rng = np.random.default_rng(seed); th = np.linspace(-np.pi, np.pi, 56, endpoint=False); v = np.linspace(0, 2*np.pi, 14, endpoint=False); c = np.array((0, t.neck[1]+.030, t.neck[2]+.016)); ph = rng.uniform(0, 6.28, 4)
    rows = []
    for i, a in enumerate(v):
        fold = 1+.10*np.sin(5*a+3*th+ph[0])+.07*np.sin(9*a-2*th+ph[1]); r = .096+.012*np.cos(th)+.026*np.cos(a)*fold; y = .038*np.sin(a)*fold-.016*np.cos(th)
        rows.append(np.column_stack((r*np.sin(th)*1.04, y, r*np.cos(th)))+c)
    rows.append(rows[0]); parts = [_sheet(t, np.array(rows), colour, closed=True)]
    if tails:
        for s, n in ((1, rng.uniform(.22, .36)), (-1, rng.uniform(.12, .30))):
            u = np.linspace(-1, 1, 9); k = np.linspace(0, 1, 16); z0 = t.surface(); front = (abs(z0.p[:, 0]-s*.05) < .03) & (z0.p[:, 2] > 0) & (z0.a['_arm'] < .3); py, pz = z0.p[front, 1], z0.p[front, 2]; o = np.argsort(py); y = c[1]-.02-n*k
            depth = np.array([pz[abs(py-h) < .02].max(initial=0) for h in y]); depth = np.maximum(np.maximum.accumulate(depth), c[2]+.10)+.046; X = s*.045+u[None, :]*(.030+.022*k[:, None]); Z = depth[:, None]+.006*np.sin(u*6+ph[2])[None, :]; lay = np.stack((X, np.broadcast_to(y[:, None], X.shape), Z), -1); back = lay[:, ::-1]-(0, 0, .007)
            q = _sheet(t, np.concatenate((lay, back), 1), colour, closed=True)
            if stripe is not None: q.paint(np.sin(2*np.pi*q.p[:, 1]/.05)-.3, stripe)
            parts.append(q)
    return parts


def _sheet(t, grid, colour, closed=False, mat='knit', bone=None, name='scarf'):
    """Rows x columns x 3 points as a Piece that rides on the chest (or on `bone`)."""
    m, w = grid.shape[:2]; p = grid.reshape(-1, 3).astype(float); idx = np.arange(m*w).reshape(m, w); A, B = idx[:-1], idx[1:]; R = (lambda z: np.roll(z, -1, 1)) if closed else (lambda z: z[:, 1:]); L = (lambda z: z) if closed else (lambda z: z[:, :-1])
    f = np.vstack((np.stack((L(A), L(B), R(B)), -1).reshape(-1, 3), np.stack((L(A), R(B), R(A)), -1).reshape(-1, 3))); W = np.zeros((len(p), 88), 'f4'); names = t.person.names
    if bone is None: up = np.clip((p[:, 1]-t.neck[1]-.02)/.06, 0, 1)*.6; W[:, names.index('neck')] = up; W[:, names.index('spine_3')] = 1-up
    else: W[:, names.index(bone)] = 1
    a = dict(p=p, rest=p.copy(), n=np.zeros_like(p), uv=p[:, :2].copy(), w=W)
    for k in t.fields: a['_'+k] = np.zeros(len(p))
    q = Piece(a, f, dict(mat=np.full(len(f), M[mat]), col=np.tile(np.asarray(colour, float), (len(f), 1))), name)
    vol = (q.p[f[:, 0]]*np.cross(q.p[f[:, 1]], q.p[f[:, 2]])).sum()
    if closed and vol < 0: q.f = q.f[:, [0, 2, 1]]
    return q


def bag_body(t, centre, size, colour, *, mat='shell', bone='spine_2', power=.45, pocket=None, turn=None):
    """A soft box: superellipsoid with a pocket line."""
    u = np.linspace(-np.pi/2, np.pi/2, 15); v = np.linspace(-np.pi, np.pi, 28, endpoint=False); U, V = np.meshgrid(u, v, indexing='ij'); s = lambda x, e: np.sign(x)*abs(x)**e
    p = np.stack((s(np.cos(U), power)*s(np.cos(V), power), s(np.sin(U), power), s(np.cos(U), power)*s(np.sin(V), power)), -1)*np.asarray(size)/2; p[..., 2] *= 1-.18*(p[..., 1:2][..., 0]/size[1]+.5)
    if turn is not None: p = p@np.asarray(turn).T
    q = _sheet(t, p+np.asarray(centre), colour, closed=True, mat=mat, bone=bone, name='bag')
    if pocket is not None: q.paint(np.where(q.p[:, 2]*np.sign(pocket) > centre[2]*np.sign(pocket), np.minimum(.0025-abs(q.p[:, 1]-centre[1]+size[1]*.05), size[0]*.4-abs(q.p[:, 0]-centre[0])), -1), np.asarray(colour)*.45)
    return q


def _ribbon(t, pts, out, width, colour, ride, *, mat='shell', closed=False, thick=.004):
    """A flat band along points, `out` = away from the body there. It moves with the nearest places of `ride` = [(points, weights)]."""
    from mathutils.kdtree import KDTree
    pts = np.asarray(pts, float); out = np.asarray(out, float); d = np.roll(pts, -1, 0)-np.roll(pts, 1, 0) if closed else np.gradient(pts, axis=0); d /= norm(d, axis=1)[:, None]; out = out-(out*d).sum(1)[:, None]*d; out /= norm(out, axis=1)[:, None]; side = np.cross(d, out)
    w = np.broadcast_to(np.asarray(width, float), len(pts))[:, None]/2; ring = np.stack((pts-side*w, pts-side*w+out*thick, pts+out*thick*1.3, pts+side*w+out*thick, pts+side*w, pts), 1)
    if closed: ring = np.concatenate((ring, ring[:1]))
    q = _sheet(t, ring, colour, closed=True, mat=mat, bone='spine_2', name='strap'); P = np.vstack([a for a, _ in ride]); wide = max(b.shape[1] for _, b in ride); W = np.vstack([np.pad(b, ((0, 0), (0, wide-b.shape[1]))) for _, b in ride]); tree = KDTree(len(P)); [tree.insert(v, i) for i, v in enumerate(P)]; tree.balance(); m = len(ring[0]); q.a['w'] = np.zeros((len(q.p), wide), 'f4')
    for k in range(len(q.p)//m):                            # one place per step, so the band never twists or tears
        near = tree.find_n(ring[k].mean(0), 6); f = np.array([1/(x[2]+.004) for x in near]); q.a['w'][k*m:(k+1)*m] = (f[:, None]*W[[x[1] for x in near]]).sum(0)/f.sum()
    return q


def give_way(layers, face, high, out, *, touch=.006, soft=.30, floor=-9.):
    """Cloth behind a bag lies flat under it: where `high` (metres in front of the face that rests on the body) is more than `touch`, it goes back along `out`. face(p) = place on that face, its edges at -1 and 1; beyond them the push fades over `soft`, and below the height `floor`, where a skirt or coat swings with the legs."""
    for i, q in enumerate(layers):
        f = np.abs(face(q.p)).max(1); w = np.clip((1+soft-f)/soft, 0, 1); w = w*w*(3-2*w)*(q.a['_arm'] < .2)*np.clip((q.p[:, 1]-floor)/.08, 0, 1); h = high(q.p); lift = np.maximum(h-touch-.005*(i-len(layers)+1), 0)*(h < .22); q.p = q.p-np.asarray(out)*(lift*w)[:, None]


def _taut(tree, a, b, centre, lift, step=.022, n=120):
    """The line of a tight strap around the trunk, in the plane through a, b and the z axis: the convex outline of what it meets. Returns points and outward directions, closed."""
    u = (np.asarray(b, float)-a)*(1, 1, 0); u /= norm(u); z = np.array((0, 0, 1.)); c = np.asarray(a, float)+u*(((np.asarray(centre)-a)*u).sum()); c[2] = centre[2]; P = []
    for g in np.linspace(0, 2*np.pi, n, endpoint=False):
        d = u*np.cos(g)+z*np.sin(g); at, best = 0., None
        for _ in range(12):
            h = tree.ray_cast((c+d*at).tolist(), d.tolist(), .75-at)
            if h[0] is None: break
            at += h[3]+1e-4; best = at
        if best: P.append((best*np.cos(g), best*np.sin(g)))
    P = np.array(sorted(P)); hull = []
    for pts in (P, P[::-1]):
        part = []
        for q in pts:
            while len(part) > 1 and np.cross(part[-1]-part[-2], q-part[-2]) <= 0: part.pop()
            part.append(q)
        hull += part[:-1]
    H = np.array(hull); L = np.r_[0, np.cumsum(norm(np.roll(H, -1, 0)-H, axis=1))]; H = np.vstack((H, H[:1])); s = np.linspace(0, L[-1], max(12, int(L[-1]/step)), endpoint=False); q = np.column_stack([np.interp(s, L, H[:, k]) for k in (0, 1)])
    for _ in range(2): q = .25*np.roll(q, 1, 0)+.5*q+.25*np.roll(q, -1, 0)
    d = np.roll(q, -1, 0)-np.roll(q, 1, 0); o = np.column_stack((d[:, 1], -d[:, 0])); o /= norm(o, axis=1)[:, None]; q = q+o*lift; return c+q[:, :1]*u+q[:, 1:]*z, o[:, :1]*u+o[:, 1:]*z


def _around(layers, neck):
    """Everything on the trunk as a tree, and its points with weights."""
    from mathutils.bvhtree import BVHTree
    P, F, ride, at = [], [], [], 0
    for q in layers: P.append(q.p); F.append(q.f[(q.a['_arm'][q.f].max(1) < .62) & (q.a['rest'][q.f][:, :, 1].max(1) < neck+.035)]+at); at += len(q.p); use = q.a['_arm'] < .45; ride.append((q.p[use], q.a['w'][use]))
    return BVHTree.FromPolygons(np.vstack(P).tolist(), np.vstack(F).tolist()), ride


def backpack(t, layers, colour, *, size=(.29, .43, .15), seed=0):
    """Bag on the back and two straps over the shoulders and under the arms to its foot."""
    s = t.surface(); outer = layers[-1]; z = min(np.percentile(q.p[k, 2], 12) for q in [s]+layers if (k := (abs(q.a['rest'][:, 0]) < .10) & (q.a['_arm'] < .3) & (q.p[:, 2] < 0) & (q.a['rest'][:, 1] > t.neck[1]-.30) & (q.a['rest'][:, 1] < t.neck[1]-.06)).any())
    top_ = t.neck[1]-.03; give_way(layers, lambda p: np.column_stack((p[:, 0]/(size[0]/2), (p[:, 1]-top_+size[1]/2)/(size[1]/2))), lambda p: np.where(p[:, 2] < 0, z-p[:, 2], -1.), np.array((0, 0, -1.)), floor=top_-size[1])
    c = np.asarray(colour, float); q = bag_body(t, (0, top_-size[1]/2, z-size[2]/2+.004), size, c, pocket=-1); low = bag_body(t, (0, top_-size[1]*.69, z-size[2]*.98), (size[0]*.78, size[1]*.42, .055), c*.85, bone='spine_2'); parts = [q, low]; tree, ride = _around([s]+layers, t.neck[1])
    mid = np.array((0, .5*(t.waist+t.neck[1]), 0.)); yl = t.waist+.10
    for k in (-1, 1):
        p, o = _taut(tree, (k*.105, t.waist, 0), (k*.098, t.neck[1], 0), mid, .005); ahead = (p[:, 2] > -.02) & (p[:, 1] > yl) | (p[:, 1] > top_-.07); i = np.flatnonzero(ahead); i = np.roll(i, -int(np.argmax(np.diff(np.r_[i, i[0]+len(p)])))-1); p, o = p[i], o[i]
        if p[0, 2] > p[-1, 2]: p, o = p[::-1], o[::-1]
        e = p[-1]; g = np.linspace(np.arctan2(k*e[0], e[2]), np.pi*.80, 14)[1:]; y = np.linspace(e[1], yl-.03, 13); r = []
        for a, h in zip(g, y):
            d = np.array((k*np.sin(a), 0, np.cos(a))); at = 0.
            for _ in range(10):
                x = tree.ray_cast((np.array((0, h, 0))+d*at).tolist(), d.tolist(), .45-at)
                if x[0] is None: break
                at += x[3]+1e-4
            r.append(at)
        r = np.array(r); r = np.maximum(r, .25*np.r_[r[:1], r[:-1]]+.5*r+.25*np.r_[r[1:], r[-1:]])+.005; d = np.column_stack((k*np.sin(g), 0*g, np.cos(g))); p = np.vstack((p, d*r[:, None]+np.column_stack((0*g, y, 0*g)))); o = np.vstack((o, d)); w = np.interp(np.arange(len(p)), (0, len(i)-2, len(i)+1), (.045, .045, .024))
        for _ in range(2): p[1:-1] = .25*p[:-2]+.5*p[1:-1]+.25*p[2:]
        parts.append(_ribbon(t, p, o, w, c*.8, ride))
    return parts


def shoulder_bag(t, layers, colour, *, side=1, size=(.09, .22, .30), cross=True, mat='leather', drop=.0, turn=None, strap=.022, ride=.0):
    """Bag behind the hip, clear of the swinging arm, with a strap over the chest (cross) or over the same shoulder. `layers` = the garments from inside out, `turn` = degrees from the front. `ride` = metres the lower edge stands off, for somebody whose thigh swings under it."""
    s = t.surface(); g = np.radians(turn if turn is not None else 142 if cross and size[2] < .28 else 156); d = np.array((side*np.sin(g), 0, np.cos(g))); e = np.cross(d, (0, 1., 0)); y = t.hip-.02-drop; own = np.array((0, 0, float(np.mean(s.p[(abs(s.p[:, 1]-t.hip) < .02) & (s.a['_arm'] < .2), 2])))); c = np.asarray(colour, float)
    near = lambda q, lo, hi: (q.p[:, 1] > y+size[1]*lo) & (q.p[:, 1] < y+size[1]*hi) & (q.a['_arm'] < .2) & (abs((q.p-own)@e) < size[2]*.40) & ((q.p-own)@d > 0); reach_ = lambda lo, hi: max((np.percentile((q.p[k]-own)@d, 80) for q in [s]+layers if (k := near(q, lo, hi)).any()), default=0.)
    far = reach_(.10, .55); low = reach_(-.55, -.25); far = low-.010 if low-far > .020 else far; at = own+d*(far+size[0]/2-.004); at[1] = y; tip = np.arcsin(ride/size[1]); up = np.array((0, np.cos(tip), 0))-d*np.sin(tip); at = at+d*ride/2      # it lies on the hip; a skirt or coat that stands further out gives way there, but holds the lower edge of a long bag off
    give_way(layers, lambda p: np.column_stack(((p-at)@e/(size[2]/2), (p[:, 1]-y)/(size[1]/2))), lambda p: (p-own)@d-far, d, floor=t.hip-.12)
    parts = [bag_body(t, at, size, c, mat=mat, bone='hips', power=.35, turn=np.column_stack((np.cross(up, e)*np.sign(np.cross(up, e)@d), up, e)))]; tree, ride = _around([s]+[q for q in layers if q.name != 'bottom'], t.neck[1]); xs = side*at[0]
    a, b = np.array((side*(xs+.01), t.hip+.03, 0)), np.array((-side*.072, t.neck[1]+.02, 0)) if cross else np.array((side*.108, t.neck[1], 0)); p, o = _taut(tree, a, b, (0, .5*(t.hip+t.neck[1]), 0.), .004)
    low = p[:, 1] < y+size[1]*.5+.02; use = ~low       # the band ends in the two upper corners of the bag
    i = np.flatnonzero(use); i = np.roll(i, -int(np.argmax(np.diff(np.r_[i, i[0]+len(p)])))-1); p, o = p[i], o[i]; ends = [at+e*(j*size[2]*.40)+up*size[1]*.44 for j in (-1, 1)]
    if norm(p[0]-ends[0])+norm(p[-1]-ends[1]) > norm(p[0]-ends[1])+norm(p[-1]-ends[0]): ends = ends[::-1]
    skin = _around([s]+layers, t.neck[1])[0]
    def reach(a, b):                                        # around the hip to the bag, on the outside of the clothes
        g0, g1 = (np.arctan2(v[0], v[2]-own[2]) for v in (a, b)); turn_ = (g1-g0+np.pi) % (2*np.pi)-np.pi; q = []
        for u in (.2, .4, .6, .8):
            v = np.array((np.sin(g0+turn_*u), 0, np.cos(g0+turn_*u))); y_ = a[1]+(b[1]-a[1])*u; far_ = 0.
            for _ in range(10):
                h = skin.ray_cast((own+(0, y_, 0)+v*far_).tolist(), v.tolist(), .45-far_)
                if h[0] is None: break
                far_ += h[3]+1e-4
            q.append(own+(0, y_, 0)+v*max(far_+.006, min(norm((x-own)[[0, 2]]) for x in (a, b))*.9))
        return np.array(q+[b])
    head, tail = reach(p[0], ends[0])[::-1], reach(p[-1], ends[1]); away = lambda q: (q-own)*(1, 0, 1)/norm((q-own)*(1, 0, 1), axis=1)[:, None]; p = np.vstack((head, p, tail)); o = np.vstack((away(head), o, away(tail)))
    for _ in range(2): p[1:-1] = .25*p[:-2]+.5*p[1:-1]+.25*p[2:]
    parts.append(_ribbon(t, p, o, strap, c*.8, ride, mat=mat, thick=.003)); return parts


def belt_bag(t, layers, colour, *, side=1):
    """A small bag on a belt around the hips."""
    s = t.surface(); tree, ride = _around([s]+layers, t.neck[1]); y = t.waist-.015; g = np.linspace(-np.pi, np.pi, 40, endpoint=False); d = np.column_stack((np.sin(g), 0*g, np.cos(g))); r = []
    for v in d:
        at = 0.
        for _ in range(10):
            x = tree.ray_cast((np.array((0, y, 0))+v*at).tolist(), v.tolist(), .45-at)
            if x[0] is None: break
            at += x[3]+1e-4
        r.append(at)
    r = np.array(r)
    for _ in range(3): r = np.maximum(r, .25*np.roll(r, 1)+.5*r+.25*np.roll(r, -1))
    p = d*(r+.004)[:, None]+(0, y, 0); a = side*.35; at = np.interp(a, g, r); c = np.asarray(colour, float); C, S = np.cos(a), np.sin(a); R = np.array(((C, 0, S), (0, 1, 0), (-S, 0, C)))
    return [bag_body(t, (np.sin(a)*(at+.036), y-.02, np.cos(a)*(at+.036)), (.23, .125, .070), c, bone='spine_1', power=.4, turn=R), _ribbon(t, p, d, .028, c*.8, ride, closed=True, thick=.003)]


def bracelet(t, colour, side=1):
    """A watch on a bare wrist."""
    q = t.surface(); L = t.arm_length; q = patch(q, np.where((side*q.p[:, 0] > 0) & (q.a['_arm'] > .5), .010-abs(q.a['_s']-(L-.030)), -1), colour, lift=.005, mat='leather')
    if q is not None: q.name = 'strap'
    return q


def hood_down(t, colour, seed=0):
    """The hood of a sweater lying on the back."""
    th = np.linspace(-2.3, 2.3, 40); v = np.linspace(0, 2*np.pi, 12, endpoint=False); rows = []; c = np.array((0, t.neck[1]+.010, t.neck[2]+.004))
    for a in v:
        big = .020+.030*np.clip(np.cos(th*.62), 0, 1)**1.5; r = .076+.020*np.cos(th*.6)+big*np.cos(a); y = big*1.25*np.sin(a)-.030*np.cos(th*.62)+.014; rows.append(np.column_stack((r*np.sin(th), y, -r*np.cos(th)))+c)
    rows.append(rows[0]); return [_sheet(t, np.array(rows), colour)]
