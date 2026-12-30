# SPDX-License-Identifier: MIT
# Translated from src/characters/disc_grasp.js. Do not edit.
"""NEngine Disc Grasp

Thumb and forefinger on the rim of a flat disc that lies on a board: draughts, coins, lids. The tips come down on
two opposite places of the rim, stay above the board and miss equal discs that lie close by; the other fingers
stay above all of them.
"""
import math
from ..js import (Float64Array, Obj, RangeError, assign, default, div, fields, filter_with, flat, fold, freeze_data,
    get, map_with, put, slice_of, take, truthy, undefined)
from . import hand_grasp as _hand_grasp
from ..core.math import DEG
from .hand_model import (HAND_FORM, clampHandJoints, copyHandJoints, createHandFrame, createHandJoints,
    handShapeFromJoints, solveHandFrame)

BALLS = 16
FREE = 0.0010  # m of air between a hand and what it must not touch

def discGap(x, y, z, r, cx, cz, radius, height):
    """Distance of a ball to an upright cylinder with its foot at `y` 0."""
    p = math.hypot(x - cx, z - cz) - radius
    q = abs(y - height / 2) - height / 2
    return (max(p, q) if p < 0 and q < 0 else math.hypot(max(p, 0), max(q, 0))) - r

def leastSquares(f, x, rounds=80):
    """Damped least squares with a numerical Jacobian; moves `x` in place and returns the sum of squares."""
    n = len(x)
    r = f(x)
    sum = fold(r, lambda a, v: a + v * v, 0)
    damp = 0.1
    k = 0
    while k < rounds and damp < 1e7:
        def fn(v, i):
            h = 1e-5
            x[i] = v + h
            a = f(x)
            x[i] = v
            return [(q - r[m]) / h for m, q in enumerate(a)]
        J = map_with(x, fn)
        A = [[fold(a, lambda s, v, m: s + v * b[m], 0) for b in J] for a in J]
        g = [fold(a, lambda s, v, m: s + v * r[m], 0) for a in J]
        better = False
        while not better and damp < 1e7:
            M = [[*[v * (1 + damp) + 1e-9 if i == j else v for j, v in enumerate(row)], -g[i]] for i,
                row in enumerate(A)]
            for i in range(n):
                p = i
                for j in range(i + 1, n):
                    if abs(M[j][i]) > abs(M[p][i]):
                        p = j
                M[i], M[p] = M[p], M[i]
                for j in range(i + 1, n):
                    w = div(M[j][i], M[i][i])
                    for c in range(i, n + 1):
                        M[j][c] -= w * M[i][c]
            d = [0] * n
            for i in range(n - 1, -1, -1):
                v = M[i][n]
                for c in range(i + 1, n):
                    v -= M[i][c] * d[c]
                d[i] = div(v, M[i][i])
            y = [v + d[i] for i, v in enumerate(x)]
            a = f(y)
            s = fold(a, lambda q, v: q + v * v, 0)
            if s < sum:
                better = True
                gain = sum - s
                for i in range(n):
                    x[i] = y[i]
                r = a
                sum = s
                damp *= 0.3
                if gain < 1e-7 * sum:
                    return sum
            else:
                damp *= 4
        k += 1
    return sum

def fitDiscGrasp(opts):
    """`radius` and `thickness` of the disc in stage metres. `fall`: how steeply the fingers come down, in degrees.
    `turn`: the way from the thumb to the forefinger, in degrees from the fingers towards the thumb side, seen from
    above. `pitch`: `[across, along]` distance of equal discs around it in metres, laid at 45 degrees to that way, or
    null. `open`: how far the forefinger stands off the rim before it closes,
    in metres; the thumb is laid on first.

    Returns a fit for `createHold()` through its `fitter`: `{ shape, object, kind: 'disc', axis, way, toPalm, open, gaps }`: `way` runs from the thumb to the forefinger, `open` is the
    shape before the forefinger closes with the hand in the same place, and `gaps` are the
    gaps of thumb and forefinger to the disc, of all digits to the board and to the other discs in stage metres.
    """
    radius, thickness, figure, fall, roll, turn, pitch, open, firm = fields(opts, radius=undefined, thickness=undefined,
        figure=None, fall=55, roll=0, turn=-40, pitch=None, open=0.0018, firm=2.4)
    scale = default(get(figure, "scale"), 1)
    R = div(radius, scale)
    H = div(thickness, scale)
    if not (R > 0.006 and R < 0.045) or not (H > 0.001 and H < 0.04):
        raise RangeError("fitDiscGrasp: expected a disc of 12 to 90 mm across and 1 to 40 mm thick")
    form = default(get(get(get(get(figure, "arms"), 0), "rig"), "form"), HAND_FORM)
    frame = createHandFrame(form)
    q = createHandJoints()
    copyHandJoints(q, _hand_grasp.fitPinchGrasp(Obj(thickness=min(0.05, 2 * R), style="precision",
        scale=1)).shape.joints)
    seed = Float64Array(q)
    # Thumb, forefinger, bend of the other three at the knuckle and beyond, then where the disc lies: its centre, the
    # fall, the roll and the turn of the hand.
    ids = [0, 1, 2, 3, 4, 5, 6, 7]
    solveHandFrame(q, frame)
    mid = [0.5 * (frame.points[9 + i] + frame.points[21 + i]) for i in [0, 1, 2]]
    vars = [*[q[i] for i in ids], 0, 0, *mid, fall * DEG, roll * DEG, turn * DEG]
    want = [*vars]
    def fn(item):
        a, b = take(item, 2)
        return a or b
    others = filter_with(flat([[[div(a * pitch[0], scale), div(b * pitch[1], scale)] for b in [-1, 0, 1]] for a in [-1,
        0, 1]]), fn) if truthy(pitch) else []
    read = Obj(up=None, way=None, side=None, centre=None, thumb=0, finger=0, board=0, near=0, high=0)
    # Residuals of a hand and a place of the disc; a millimetre and seven degrees weigh about alike.
    off = _hand_grasp.GRASP_CLEARANCE
    stay = 0

    def residuals(v, *_):
        out = []
        for k, id in enumerate(ids):
            q[id] = v[k]
        for d in range(2, 5):
            q[4 * d] = seed[4 * d] + v[8]
            q[4 * d + 2] = seed[4 * d + 2] + v[9]
            q[4 * d + 3] = seed[4 * d + 3] + 0.66 * v[9]
        asked = Float64Array(q)
        clampHandJoints(q)
        for i in range(20):
            out.append(20 * (asked[i] - q[i]))
        for k, id in enumerate(ids):
            out.append(0.8 * (v[k] - want[k]))
        out.extend([0.5 * v[8], 0.35 * v[9], 1.6 * (q[7] - 0.66 * max(0, q[6]))])
        solveHandFrame(q, frame)
        cx, cy, cz, f, ro, tu = take(slice_of(v, 10), 6)
        out.extend([firm * (f - want[13]), 1.6 * (ro - want[14]), 4 * firm * (tu - want[15])])
        # Up in the hand for a fall `f` about X, then a roll about the fingers.
        cf, sf, cr, sr = math.cos(f), math.sin(f), math.cos(ro), math.sin(ro)
        up = [cf * sr, cf * cr, -sf]
        ahead = [sf * sr, sf * cr, cf]  # the fingers, level with the board
        right = [up[1] * ahead[2] - up[2] * ahead[1], up[2] * ahead[0] - up[0] * ahead[2],
            up[0] * ahead[1] - up[1] * ahead[0]]
        ct, st = math.cos(tu), math.sin(tu)
        way = [ahead[i] * ct + right[i] * st for i in [0, 1, 2]]
        side = [right[i] * ct - ahead[i] * st for i in [0, 1, 2]]
        B = frame.balls
        thumb, finger, board, near, high = math.inf, math.inf, math.inf, math.inf, math.inf
        atThumb, atFinger = None, None
        MM = 1000
        for d in range(5):
            low = math.inf
            b = 0 if d else form["from"][0]
            while b < BALLS:
                o = (d * BALLS + b) * 4
                p = [B[o] - cx, B[o + 1] - cy, B[o + 2] - cz]
                x = p[0] * way[0] + p[1] * way[1] + p[2] * way[2]
                y = p[0] * up[0] + p[1] * up[1] + p[2] * up[2] + H / 2
                z = p[0] * side[0] + p[1] * side[1] + p[2] * side[2]
                r = B[o + 3]
                low = min(low, y - r)
                if d > 1:
                    b += 1
                    continue
                gap = discGap(x, y, z, r, 0, 0, R, H)
                if d == 0 and gap < thumb:
                    thumb = gap
                    atThumb = [x, y, z]
                if d == 1 and gap < finger:
                    finger = gap
                    atFinger = [x, y, z]
                hit = math.inf
                for a, c, *_ in others:
                    hit = min(hit, discGap(x, y, z, r, (a + c) * math.sqrt(0.5), (c - a) * math.sqrt(0.5), R, H))
                near = min(near, hit)
                out.append(3 * MM * max(0, 0.3 * FREE - hit) if len(others) else 0)
                b += 1
            if d > 1:
                high = min(high, low - H)
            else:
                board = min(board, low)
            out.append(MM * max(0, 2 * FREE - (low - H)) if d > 1 else 3 * MM * max(0, FREE - low))
        out.extend([5 * MM * (thumb - (1.5 * _hand_grasp.GRASP_CLEARANCE if stay else _hand_grasp.GRASP_CLEARANCE)),
            5 * MM * (finger - off)])
        if stay:
            for i in range(16):
                out.append(10 * (v[i] - vars[i]) if i < 8 else stay * (v[i] - vars[i]) * (MM if i > 9 and i < 13
                    else 100))
        # The two tips lie across from each other, below the upper edge of the rim.
        out.extend([0.15 * MM * atThumb[2], 0.15 * MM * atFinger[2], 0.3 * MM * max(0, atThumb[0] + 0.6 * R),
            0.3 * MM * max(0, 0.6 * R - atFinger[0])])
        out.extend([MM * max(0, atThumb[1] - 0.95 * H), MM * max(0, atFinger[1] - 0.95 * H)])
        assign(read, Obj(up=up, way=way, side=side, centre=[cx, cy, cz], thumb=thumb, finger=finger, board=board,
            near=near, high=high))
        return out

    best = leastSquares(residuals, vars)
    residuals(vars)
    shape = handShapeFromJoints(q, read.centre)
    gaps = freeze_data(Obj(thumb=read.thumb * scale, finger=read.finger * scale, board=read.board * scale,
        others=(read.near if len(others) else math.inf) * scale, above=read.high * scale))
    up, way, centre = read.up, read.way, read.centre
    # The same hand with the forefinger a little off.
    off = div(open, scale)
    stay = 40
    wider = [*vars]
    leastSquares(residuals, wider, 30)
    for i in [8, 9, 10, 11, 12, 13, 14, 15]:
        put(wider, i, vars[i])
    residuals(wider)
    apart = handShapeFromJoints(q, centre)
    return Obj(shape=shape, open=apart, object=_hand_grasp.graspCylinder(Obj(center=centre, axis=up, radius=R,
        half=H / 2)), kind="disc", axis=up, way=way, toPalm=[-v for v in way], fall=div(vars[13], DEG),
        roll=div(vars[14], DEG), turn=div(vars[15], DEG), cost=best, gaps=gaps)

