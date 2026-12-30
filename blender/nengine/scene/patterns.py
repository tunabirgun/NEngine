# SPDX-License-Identifier: GPL-3.0-or-later
"""Stripes, checks and colour blocks that stay sharp on a coarse mesh: the garment carries two smooth coordinates and a second colour, the material draws the border.
`pat` = (u, v, strength) per vertex: the second colour shows where the fraction of u or of v is below .4. Without these arrays nothing changes."""
import numpy as np

NONE = np.zeros(3, 'f4')


def _mask(d, soft=.03):
    """A coordinate that lies inside the band (0 .. .4) where d (metres) is positive, with the border exactly at d = 0."""
    return np.clip(.4-np.asarray(d)*.2/soft, .2, .75)


def carry(q, spec=None, table=None):
    """Give a Piece its pattern. spec = (kind, colour, size in metres); kinds: stripes, pinstripe, check, sleeves, chest, yoke, sides, hem, pleats."""
    n = len(q.p); q.a['pat'] = np.zeros((n, 3), 'f4'); q.a['pat2'] = np.zeros((n, 3), 'f4')
    if spec is None: return q
    kind, colour, *size = spec; size = size[0] if size else .05; r = q.a['rest']; t = table; arm, leg = q.a['_arm'] > .5, q.a['_leg'] > .5
    u = np.full(n, .7); v = np.full(n, .7); a = 1.
    around = np.where(arm, r[:, 2], np.arctan2(r[:, 0], abs(r[:, 2]-.005)+1e-6)*.155); along = np.where(arm, q.a['_s'], r[:, 1])
    if kind == 'stripes': v = along/size
    elif kind == 'pinstripe': u = around/size
    elif kind == 'pleats': u = around/size; a = .8
    elif kind == 'check': u, v, a = around/size, along/size, .55
    elif kind == 'sleeves': u = _mask((q.a['_arm']-.40)*.10)
    elif kind == 'chest': v = _mask(size-abs(r[:, 1]-(t.neck[1]-.20))); v[arm] = .7
    elif kind == 'yoke': v = _mask(r[:, 1]-(t.neck[1]-.15)); v = np.where(arm, np.minimum(v, _mask(.10-q.a['_s'])), v)
    elif kind == 'sides':
        J = [t.j['left_'+k] for k in ('foot', 'knee', 'leg')]; ys = [j[1] for j in J]; x, z = (np.interp(r[:, 1], ys, [abs(j[k]) if k == 0 else j[k] for j in J]) for k in (0, 2)); u = np.where(abs(r[:, 0]) > x+.01, _mask(.014-abs(r[:, 2]-z)), .75)      # down the outside of the leg
    elif kind == 'hem': v = _mask(r[:, 1].min()+size-r[:, 1])
    else: raise ValueError(kind)
    if kind in ('stripes', 'pinstripe', 'pleats', 'check') and arm.any():          # whole steps bring the sleeve next to the body's count: a jump inside one triangle would show as fine lines
        e = q.f[:, [0, 1, 1, 2, 2, 0]].reshape(-1, 2); e = e[arm[e[:, 0]] & ~arm[e[:, 1]]]
        for side in (r[:, 0] > 0, r[:, 0] <= 0):
            k = e[side[e[:, 0]]]
            if len(k):
                for c in (u, v): c[arm & side] += np.round(np.median(c[k[:, 1]]-c[k[:, 0]]))
    q.a['pat'][:] = np.column_stack((u, v, np.full(n, a))); q.a['pat2'][:] = colour; return q


def attach(mesh, pat, second):
    """Store the arrays on a Blender mesh; plain people carry none."""
    if not np.any(pat[:, 2] > 0): return
    mesh.attributes.new('Pat', 'FLOAT_VECTOR', 'POINT').data.foreach_set('vector', np.asarray(pat, 'f4').ravel())
    mesh.attributes.new('Pat2', 'FLOAT_COLOR', 'POINT').data.foreach_set('color', np.column_stack((second, np.ones(len(second)))).astype('f4').ravel())


def nodes(tree, colour):
    """Colour socket with the pattern over it."""
    new = tree.nodes.new
    def math(op, *v, clamp=False):
        n = new('ShaderNodeMath'); n.operation = op; n.use_clamp = clamp
        for i, x in enumerate(v):
            if isinstance(x, (int, float)): n.inputs[i].default_value = x
            else: tree.links.new(x, n.inputs[i])
        return n.outputs[0]
    p = new('ShaderNodeAttribute'); p.attribute_name = 'Pat'; s = new('ShaderNodeSeparateXYZ'); tree.links.new(p.outputs['Vector'], s.inputs[0]); c = new('ShaderNodeAttribute'); c.attribute_name = 'Pat2'
    on = [math('SUBTRACT', 1., math('MULTIPLY', math('LESS_THAN', math('FRACT', s.outputs[i]), .4), s.outputs[2])) for i in (0, 1)]
    m = new('ShaderNodeMix'); m.data_type = 'RGBA'; tree.links.new(math('SUBTRACT', 1., math('MULTIPLY', *on), clamp=True), m.inputs[0]); tree.links.new(colour, m.inputs[6]); tree.links.new(c.outputs['Color'], m.inputs[7]); return m.outputs[2]
