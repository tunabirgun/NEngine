# SPDX-License-Identifier: MIT
# Translated from src/characters/hanging_cloth.js. Do not edit.
"""Cloth that hangs.

Down to the chest a garment is a stack of body sections skinned to pelvis, waist and ribcage. From there it
is laid down column by column, row after row, once per pose: every link keeps the length it was cut to, falls
with gravity, and where it meets trunk, legs or seat it slides on along them (Follow-The-Leader, the
quasi-static form; Müller, Kim, Chentanez 2012, "Fast Simulation of Inextensible Hair and Fur"). One pass, no
state between poses. An apron is a second, open sheet that hangs from its tape over the garment.
"""
import math
from ..js import (Float64Array, Obj, RangeError, at as js_at, div, fields, fill, get, irange, iround, length, merge,
    nil, power, put, rem, set_item, sign, take, text, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, lerp, pi as PI
from ..library.softness import bendingLength
from ..runtime.solve_cache import recordGarmentCut
from .cloth_swing import registerGarmentSwingSpec

def smooth(a, b=undefined, x=undefined):
    u = clamp(div(x - a, b - a), 0, 1)
    return u * u * (3 - 2 * u)

WALL = 0.005
CHEST_Y = 0.30  # cloth hangs from here; above it lies on the shoulders
SEAT_DROP = 0.090  # seat top below the hip joints when no seat is known
BLEND = 0.015  # m over which two nearest places on the legs share a point
NEAR = 0.05  # m over which a surface takes the cloth over
EASE = 0.20  # clothes are cut wider than the body; that much a row may widen before it pulls
GATHER = 0.4  # share of its length one row may gather by, where cloth is too narrow for the way it lies
PASSES = 8
ARCH = 0.02  # m of air at most between a limb and cloth that is stretched over it

# Half width of the clothed body against height above the hip joints, in rig units.
WIDTH_Y = Float64Array([-0.46, -0.20, -0.06, 0.02, 0.12, 0.21, 0.30, 0.40, 0.455, 0.490, 0.518, 0.538, 0.550])
WIDTH_X = Float64Array([0.190, 0.181, 0.176, 0.173, 0.167, 0.166, 0.173, 0.189, 0.201, 0.197, 0.168, 0.112, 0.0675])

def halfWidth(y, *_):
    n = len(WIDTH_Y)
    if y <= WIDTH_Y[0]:
        return WIDTH_X[0]
    i = 0
    while i + 1 < n:
        if y > WIDTH_Y[i + 1]:
            i += 1
            continue
        u = div(y - WIDTH_Y[i], WIDTH_Y[i + 1] - WIDTH_Y[i])
        return lerp(WIDTH_X[i], WIDTH_X[i + 1], 0.6 * u + 0.4 * u * u * (3 - 2 * u))
        i += 1
    return js_at(WIDTH_X, n - 1)

def createBodySurface(figure, seatRest, opts, legWidth):
    """The living surface under one figure's clothes: `section(y)`, then `radius()` and `place()` for points at an angle
    (0 is straight ahead, + is the left side), all in the space of `figure.body`.

    @param {object} figure
    @param {object} seatRest - `createSeatRest(figure)`, whose `find()` has run for the pose
    @param {object} cut - `{ hem, collar, rows, columns, flare, spare, open, cloth }`; `spare` is the share of extra width
      at the hem, `open` the height below which the front is not buttoned (null: closed), `cloth` a name in the softness table.
    @param {Function} legWidth - `(share, bent) => radius` of the drawn trousers, 0..1 thigh, 1..2 shin; `bent` 0..1 is how far the knee is folded
    """
    hem, collar, rows, columns, flare, spare, open, cloth = opts.hem, opts.collar, opts.rows, opts.columns, opts.flare, opts.spare, opts.open, opts.cloth
    body, hips, lumbar, thoracic, legs, build = figure.body, figure.hips, figure.lumbar, figure.thoracic, figure.legs, figure.build
    rise = thoracic.position.y
    def V(*_):
        return T.Vector3()
    p, q, w, g, a, c, n, t, e, fwd, lat, m = take([V(undefined, i) for i in range(12)], 12)
    toHips, fromHips, toLumbar, toThoracic, inv, toSeat, fromSeat = take([T.Matrix4() for _ in range(7)], 7)
    rowStep = div(collar - hem, rows)
    ringRows = math.floor(div(CHEST_Y - hem, rowStep))
    top = hem + ringRows * rowStep
    leg = [[V(), V(), V()], [V(), V(), V()]]
    sheets = []

    # ── The body at one height is one affine map of (x, z): origin, x axis, z axis ──
    here = Float64Array(9)

    def skinAt(y, out, o):
        l = smooth(0, 0.10, y)
        h = smooth(rise - 0.09, rise + 0.09, y)
        for k in range(3):
            p.set(1 if k == 1 else 0, y, 1 if k == 2 else 0)
            q.copy(p).applyMatrix4(toLumbar)
            w.set(p.x, p.y - rise, p.z).applyMatrix4(toThoracic)
            p.applyMatrix4(toHips).lerp(q, l).lerp(w, h)
            out[o + 3 * k] = p.x - (out[o] if k else 0)
            out[o + 3 * k + 1] = p.y - (out[o + 1] if k else 0)
            out[o + 3 * k + 2] = p.z - (out[o + 2] if k else 0)

    def onSkin(S, o, x, z, out):
        return out.set(S[o] + x * S[o + 3] + z * S[o + 6], S[o + 1] + x * S[o + 4] + z * S[o + 7],
            S[o + 2] + x * S[o + 5] + z * S[o + 8])

    # Toward the neck the section turns round and stops following the build: the collar meets the neck.
    def across(y, *_):
        return (halfWidth(y) + flare * max(0, -y)) * lerp(build, 1, smooth(0.500, 0.548, y))
    def depth(y, *_):
        return across(y) * lerp(lerp(0.735, 0.665, smooth(0, 0.25, y)), 0.985, smooth(0.500, 0.548, y))
    def cutRadius(y, sn, cs):
        return div(1, math.hypot(div(sn, across(y)), div(cs, depth(y))))

    def sheet(opts, *_):
        """A sheet to be hung: `angle(i, j)` in the cut, `lift(i, j)` its height over what it covers, `under` the sheet below it.
        All that depends on the cut alone is laid out here once.
        """
        first, count, step, C, angle, lift, shut, extra, material, under = fields(opts, first=undefined,
            count=undefined, step=rowStep, columns=undefined, angle=undefined, lift=undefined, shut=undefined,
            extra=undefined, material=undefined, under=None)
        M = C + 1
        N = (count + 1) * M
        def F(k=1):
            return Float64Array(N * k)
        s = Obj(first=first, count=count, step=step, M=M, shut=shut, under=under, at=F(3), normal=F(3), x=F(), z=F(),
            angle=F(), sn=F(), cs=F(), lift=F(), long=F(), wide=F(), cut=Float64Array(count + 1), dx=F(), dz=F(),
            skin=Float64Array((count + 2) * 9), dir=Float64Array(3 * M), along=Float64Array(3 * M),
            held=Float64Array(M), chord=Float64Array(M), away=Float64Array(M), arch=Float64Array(M),
            move=Float64Array(3 * M), was=Float64Array(3 * M), free=F(), loose=fill(F(), 1), extra=extra)
        for i in irange(0, count, last=True):
            for j in irange(M):
                k = i * M + j
                s.angle[k] = angle(i, j)
                s.lift[k] = lift(i, j)
                sn = math.sin(s.angle[k])
                cs = math.cos(s.angle[k])
                s.sn[k] = sn
                s.cs[k] = cs
                r = cutRadius(first - i * step, sn, cs) + s.lift[k]
                put(s.x, k, r * sn)
                put(s.z, k, r * cs)
                if i > 0:
                    s.dx[k - M] = div(s.x[k] - js_at(s.x, k - M), step)
                    s.dz[k - M] = div(s.z[k] - js_at(s.z, k - M), step)
                    s.long[k - M] = math.hypot(step, s.x[k] - js_at(s.x, k - M), s.z[k] - js_at(s.z, k - M))
                if j > 0:
                    s.cut[i] += set_item(s.wide, k - 1, math.hypot(s.x[k] - js_at(s.x, k - 1), s.z[k] - js_at(s.z,
                        k - 1)))
        c3 = bendingLength(material)
        if c3 is None:
            raise RangeError(f"dressFigure: '{text(material)}' is not a cloth in the softness table (it has no bending stiffness)")
        s.turn = 1 - math.exp(div(-(step * figure.scale), c3))
        # Natural spacing of folds in cloth that hangs `L` long: Cerda, Mahadevan, Pasini 2004.
        wave = div(2 * math.sqrt(PI) * power(c3, 0.75) * power(count * step * figure.scale, 0.25), figure.scale)
        s.folds = max(2, iround(div(s.cut[count], wave)))
        sheets.append(s)
        return s

    A0 = -PI if open is None else 0.02
    def flap(y, w):
        return 0 if open is None or y > open else smooth(open + 0.03, open - 0.03, y) * smooth(1 - div(3, columns), 1,
            w)
    def around(w, *_):
        """Angle of the garment's column at `w` (0..1 round the body)."""
        return A0 + w * 2 * PI
    # below the last button one front laps over the other
    ring = sheet(Obj(first=top, count=ringRows, columns=columns, material=cloth, extra=spare, shut=lambda y,
        *_: open is None or y > open, angle=lambda i, j=undefined, *_: around(div(j,
        columns)) + 0.09 * flap(top - i * rowStep, div(j, columns)),
lift=lambda i, j=undefined, *_: 0.0065 * flap(top - i * rowStep, div(j, columns))))
    recordGarmentCut(figure, Obj(hem=hem, collar=collar, rows=rows, columns=columns, flare=flare, spare=spare,
        open=open, cloth=cloth, sheets=sheets))
    registerGarmentSwingSpec(figure, Obj(fabric=cloth, length=max(0.18, (CHEST_Y - hem) * figure.scale)))

    # ── What cloth lies on ──
    near = Float64Array(28)  # four nearest places: distance, normal, direction down the leg
    legs1 = Obj(d=0, x=0, y=0, z=0, tx=0, ty=0, tz=0)

    def mix(k0, k1=undefined, *_):
        f = smooth(-BLEND, BLEND, near[k0] - near[k1])
        for k in range(7):
            near[k0 + k] = lerp(near[k0 + k], near[k1 + k], f)
        near[k0] -= 0.5 * BLEND * f * (1 - f)

    LEG_STEPS = 24
    legR = Float64Array(2 * LEG_STEPS + 2)
    shinBridgeFade = 0
    raisedKnee = 0

    def toLegs(x, y, z, allowShinFade=True):
        """Distance to the sheet spanned between both legs, `legWidth` thick and sagging in the gap. Thigh and shin are
        searched from either leg and the answers blended, or cloth would jump when another place becomes the nearest.
        """
        # A box round thighs or shins tells at once when they are too far to matter; most of the cloth ends here.
        d0 = toBox(0, x, y, z)
        d1 = toBox(1, x, y, z)
        if d0 > NEAR and d1 > NEAR:
            legs1.d = 1
            return
        first = 0 if d0 <= d1 else 1
        toLimbs(first, x, y, z, allowShinFade)
        o = 14 * first
        if max(d0, d1) < near[o] + BLEND:
            toLimbs(1 - first, x, y, z, allowShinFade)
            mix(o, 14 - o)
        k = 1 / (math.sqrt(near[o + 1] ** 2 + near[o + 2] ** 2 + near[o + 3] ** 2) + 1e-9)
        legs1.d = near[o]
        legs1.x = near[o + 1] * k
        legs1.y = near[o + 2] * k
        legs1.z = near[o + 3] * k
        legs1.tx = near[o + 4]
        legs1.ty = near[o + 5]
        legs1.tz = near[o + 6]

    boxes = Float64Array(12)

    def toBox(s, x, y, z):
        o = 6 * s
        dx = max(boxes[o] - x, x - boxes[o + 3], 0)
        dy = max(boxes[o + 1] - y, y - boxes[o + 4], 0)
        dz = max(boxes[o + 2] - z, z - boxes[o + 5], 0)
        return math.sqrt(dx * dx + dy * dy + dz * dz)

    def boxLegs():
        for s in range(2):
            r = 0
            for k in range(s * LEG_STEPS, (s + 1) * LEG_STEPS + 1):
                r = max(r, legR[k])
            r += WALL + 0.003 + BLEND
            for k in range(3):
                v0 = leg[0][s].getComponent(k)
                v1 = leg[0][s + 1].getComponent(k)
                v2 = leg[1][s].getComponent(k)
                v3 = leg[1][s + 1].getComponent(k)
                boxes[6 * s + k] = min(v0, v1, v2, v3) - r
                boxes[6 * s + 3 + k] = max(v0, v1, v2, v3) + r

    def toLimbs(s, x, y, z, allowShinFade=True):
        """Thighs (0) or shins (1), searched from either leg."""
        A = leg[0][s]
        A1 = js_at(leg[0], s + 1)
        B = leg[1][s]
        B1 = js_at(leg[1], s + 1)
        fade = shinBridgeFade if s == 1 and allowShinFade else 0
        for side in range(2):
            P = B if side else A
            Q = B1 if side else A1
            ex = Q.x - P.x
            ey = Q.y - P.y
            ez = Q.z - P.z
            v = side
            X = P.x
            Y = P.y
            Z = P.z
            gap = 0
            u = clamp(((x - P.x) * ex + (y - P.y) * ey + (z - P.z) * ez) / (ex * ex + ey * ey + ez * ez + 1e-12), 0, 1)
            if fade >= 0.999:
                X = P.x + u * ex
                Y = P.y + u * ey
                Z = P.z + u * ez
            else:
                for k in range(2):
                    qx = lerp(A.x, A1.x, u)
                    qy = lerp(A.y, A1.y, u)
                    qz = lerp(A.z, A1.z, u)
                    hx = lerp(B.x, B1.x, u) - qx
                    hy = lerp(B.y, B1.y, u) - qy
                    hz = lerp(B.z, B1.z, u) - qz
                    h2 = hx * hx + hy * hy + hz * hz + 1e-9
                    vBridge = clamp(((x - qx) * hx + (y - qy) * hy + (z - qz) * hz) / h2, 0, 1)
                    v = lerp(vBridge, side, fade) if fade > 0 else vBridge
                    gap = math.sqrt(h2) * (1 - fade)
                    X = lerp(A.x, B.x, v)
                    Y = lerp(A.y, B.y, v)
                    Z = lerp(A.z, B.z, v)
                    ex = lerp(A1.x, B1.x, v) - X
                    ey = lerp(A1.y, B1.y, v) - Y
                    ez = lerp(A1.z, B1.z, v) - Z
                    u = clamp(((x - X) * ex + (y - Y) * ey + (z - Z) * ez) / (ex * ex + ey * ey + ez * ez + 1e-12), 0,
                        1)
                    X += u * ex
                    Y += u * ey
                    Z += u * ez
            dx = x - X
            dy = y - Y
            dz = z - Z
            l = math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-9
            f = 1 / (math.sqrt(ex * ex + ey * ey + ez * ez) + 1e-12)
            r = legR[iround((s + u) * LEG_STEPS)] + WALL + 0.003
            nx = dx / l
            ny = dy / l
            nz = dz / l
            tx = ex * f
            ty = ey * f
            tz = ez * f
            # Between the legs the cloth sags; over each leg it does not, or the leg would show through.
            over = clamp((v * gap - r) / max(0.02, gap - 2 * r), 0, 1) if gap > 1e-4 else 0
            o = 7 * side + 14 * s
            near[o] = l - r + (min(0.6 * r, 0.5 * max(0, gap - 2 * r)) * (4 * over * (1 - over)) ** 2 if gap > 1e-4
                else 0)
            near[o + 1] = nx
            near[o + 2] = ny
            near[o + 3] = nz
            near[o + 4] = tx
            near[o + 5] = ty
            near[o + 6] = tz
        mix(14 * s, 14 * s + 7)

    lap = 0  # 0 standing .. 1 thighs level
    floorMaxDot = math.inf  # max `c · g` before cloth hits the standing floor (`root.y`)
    seat = Obj(on=False, known=None, air=0, y=0, halfW=1, rear=-1, front=0)

    # Long faces of cloth span the edges and corners of a drawn seat: they need more air.
    def sitOn(known, y, halfW, rear, front):
        seat.on = True
        seat.known = known
        seat.air = 0.004 if get(known, "topGrid") else 0.0015
        seat.y = y
        seat.halfW = halfW
        seat.rear = rear
        seat.front = front

    # Cloth stands out level a little past the side of a narrow seat before it falls.
    def topAt(x, z=undefined):
        return seatRest.topWideAt(x, z) if seat.known else seat.y
    tsE = toSeat.elements
    fsE = fromSeat.elements
    def toSeatPt(src, dst):
        sx = src.x
        sy = src.y
        sz = src.z
        dst.x = tsE[0] * sx + tsE[4] * sy + tsE[8] * sz + tsE[12]
        dst.y = tsE[1] * sx + tsE[5] * sy + tsE[9] * sz + tsE[13]
        dst.z = tsE[2] * sx + tsE[6] * sy + tsE[10] * sz + tsE[14]
        return dst
    def fromSeatPt(src, dst):
        sx = src.x
        sy = src.y
        sz = src.z
        dst.x = fsE[0] * sx + fsE[4] * sy + fsE[8] * sz + fsE[12]
        dst.y = fsE[1] * sx + fsE[5] * sy + fsE[9] * sz + fsE[13]
        dst.z = fsE[2] * sx + fsE[6] * sy + fsE[10] * sz + fsE[14]
        return dst

    def findSeat():
        """The seat under the hips: one that is known (`figure.seats`), or a bench at the height the figure sits at, up to behind the knees."""
        nonlocal lap, size
        seat.on = False
        known = seatRest.seat()
        if known:
            toSeat.copy(seatRest.toSeat)  # cloth bends round the edge, clear of the frame below it
            sitOn(known, known.y, known.halfW, known.rear, known.front + (0.016 if known.topGrid else 0))
        a.addVectors(leg[0][1], leg[1][1]).sub(leg[0][0]).sub(leg[1][0]).multiplyScalar(0.5)
        lap = smooth(0.20, 0.70, 1 - div(a.dot(g), a.length()))
        if not truthy(seat.on) and lap > 0:
            size_2 = figure.scale
            p.copy(fwd).transformDirection(body.matrixWorld)
            toSeat.makeRotationY(math.atan2(p.x, p.z)).setPosition(q.setFromMatrixPosition(hips.matrixWorld)).invert()
            toSeat.multiply(body.matrixWorld)
            sitOn(None, -(SEAT_DROP + 1 - lap) * size_2, size_2, -size_2, 0.8 * a.length() * size_2)
        size = toSeat.getMaxScaleOnAxis()
        fromSeat.copy(toSeat).invert()

    def rest(s, i=undefined, j=undefined, firstTime=undefined):
        """Pushes `c` out of trunk, legs and seat. The first time it also says how firmly it lies (0..1) and leaves in `t` where to slide on."""
        y = s.first - i * s.step
        k = i * s.M + j
        on = 0
        if s.under and covered(s, y, s.angle[k], True):
            d_2 = e.subVectors(c, m).dot(n) - s.lift[k]
            if d_2 < 0:
                c.addScaledVector(n, -d_2)
            if firstTime:
                on = smooth(NEAR, 0, d_2) * smooth(0.5, 0, n.dot(g))
            if on > 0:
                # and back onto what it covers
                t.copy(q0).addScaledVector(n, div(-0.5 * max(0, d_2), s.step)).normalize()
        elif y > -0.08:
            o = 9 * i
            S = s.skin
            f = 1 + 1.2 * y if y < 0 else 1
            onSkin(S, o, s.x[k] * f, s.z[k] * f, m)
            n.set(s.x[k] * S[o + 3] + s.z[k] * S[o + 6], s.x[k] * S[o + 4] + s.z[k] * S[o + 7],
                s.x[k] * S[o + 5] + s.z[k] * S[o + 8]).normalize()
            d_2 = e.subVectors(c, m).dot(n)
            if d_2 < 0:
                c.addScaledVector(n, -d_2)
            if firstTime:
                on = smooth(NEAR, 0, d_2) * smooth(0.5, 0, n.dot(g))  # cloth under a leaning trunk is not held by it
                if on > 0:
                    onSkin(S, o + 9, s.x[k], s.z[k], t).sub(m).normalize()
        if y > 0.16:
            offBack()
            return on
        if lap < 1 and y > -0.16:
            # Cloth slides along the back of someone who bends, so the pelvis is asked where the point is, not where its row was cut.
            e.copy(c).applyMatrix4(fromHips)
            inside = math.sqrt(div(e.x, 0.164 * build + 0.010) ** 2 + ((e.y + 0.006) / 0.106) ** 2 + (e.z / 0.128) ** 2)
            if inside < 1:
                c.lerp(e.multiplyScalar(1 / (inside + 1e-6)).applyMatrix4(toHips), 1 - lap)
        if firstTime or s.away[j] < 0.03:
            toLegs(c.x, c.y, c.z, not s.under)
        else:
            legs1.d = 1
        if firstTime:
            s.away[j] = legs1.d
            f = smooth(NEAR, 0, legs1.d) * smooth(0.5, 0, legs1.x * g.x + legs1.y * g.y + legs1.z * g.z)
            if on > 0:
                t.multiplyScalar(on)
            else:
                t.set(0, 0, 0)
            if on > 0 or f > 0:
                t.addScaledVector(e.set(legs1.tx, legs1.ty, legs1.tz), f).normalize()
            on = max(on, f)
        d = legs1.d - s.arch[j] - (s.lift[k] if s.under else 0)
        # Between a seated thigh and the seat the seat decides where the cloth lies.
        below = legs1.x * g.x + legs1.y * g.y + legs1.z * g.z
        if d < 0 and truthy(seat.on) and below > 0.2:
            d *= max(smooth(0.8, 0.2, below), smooth(0.03, 0.08, e.copy(c).applyMatrix4(toSeat).y - seat.y))
        if d < 0:
            c.x -= d * legs1.x
            c.y -= d * legs1.y
            c.z -= d * legs1.z
        res = onSeat(on, js_at(s.long, k - s.M) if firstTime else 0) if truthy(seat.on) else on
        # Ground-plane rest: hanging hems cannot sink below the figure's standing floor (`y = root.y`).
        floorOver = c.x * g.x + c.y * g.y + c.z * g.z - floorMaxDot
        if floorOver > 0:
            c.x -= floorOver * g.x
            c.y -= floorOver * g.y
            c.z -= floorOver * g.z
        return res

    def offBack():
        """Brings `c` in front of the back rest of the seat; leaves it in `e` in the space of the seat."""
        back = seat.known if truthy(seat.on) else seat.on
        toSeatPt(c, e)
        if not back or not back.hasBack or e.y < back.low - 0.09 or e.z > back.backMax:
            return
        # Below `low` the map ends; a back rest that comes forward toward the seat gets a little more room there.
        ahead = seatRest.backAt(e.x, max(e.y, back.low + 0.005)) + seat.air + 0.006 * smooth(back.low, back.low - 0.05,
            e.y) - e.z
        if not ahead > 0:
            return
        e.z += ahead * smooth(0.20, 0.10, ahead) * smooth(back.low - 0.09, back.low - 0.05, e.y)
        fromSeatPt(e, c)

    def onSeat(on, long):
        """On the seat. A link that lands goes down to the top, on along it and over the front edge, each part taking its
        share of the length; so rows land one by one without a step. Sides and front hold the cloth out.
        """
        nonlocal landed
        offBack()
        if e.y > (seat.y if nil(got := get(seat.known, "topMax")) else got) + seat.air + 0.001:
            return on
        if abs(e.x) > seat.halfW or e.z < seat.rear - (0.06 if get(seat.known, "hasBack") else 0):
            return on
        top = topAt(e.x, min(e.z, seat.front)) + seat.air
        edgeW = smooth(seat.front - 0.04, seat.front, e.z) if seat.known else 0
        if e.y >= top + (1 - edgeW) * 0.001:
            return on
        toSeatPt(a, q0)
        from_ = topAt(q0.x, q0.z) + seat.air if long > 0 and q0.z < seat.front - 1e-6 else math.inf
        if q0.y > from_ - 1e-5:
            over = undefined
            if edgeW > 0:
                ux = e.x - q0.x
                uy = e.y - q0.y
                uz = e.z - q0.z
                uLen = math.hypot(ux, uy, uz) + 1e-9
                h0 = max(0, q0.y - from_)
                tHit = 0
                if e.z > seat.front and uz > 1e-6:
                    tEdge = (seat.front - q0.z) / uz
                    yEdge = q0.y + tEdge * uy
                    topEdge = topAt(q0.x + tEdge * ux, seat.front) + seat.air
                    if yEdge >= topEdge:
                        return on
                    tHit = tEdge * div(h0, h0 + (topEdge - yEdge)) if h0 > 0 else 0
                elif h0 > 0:
                    # A point inside the contact tolerance may still be just above the
                    # surface. In that case the closest point is the end of the link.
                    tHit = div(h0, h0 + max(0, top - e.y))
                tUse = tHit * edgeW
                hx = q0.x + tUse * ux
                hz = min(seat.front, q0.z + tUse * uz)
                dropEdge = tHit * max(uLen, long * size) if tHit > 0 else 0
                reach = max(0, long * size - lerp(q0.y - from_, dropEdge, edgeW))
                dxFull = clamp(e.x - hx, -0.3 * reach, 0.3 * reach)
                alongFull = math.sqrt(max(0, reach * reach - dxFull * dxFull))
                availZ = max(0, seat.front - hz)
                seatFrac = min(1, availZ / alongFull) if alongFull > 1e-9 else 0
                along = alongFull * seatFrac
                over = reach * (1 - seatFrac)
                e.x = hx + dxFull * seatFrac
                hFrom = topAt(hx, hz) + seat.air
                # Where the seat falls away, as at a rounded corner, less of the length goes along it.
                e.z = hz + along * (along / math.hypot(along, max(0, hFrom - seat.air - topAt(e.x, hz + along)) + 1e-9))
                e.y = topAt(e.x, e.z) + seat.air
                if over > 0:
                    ox = ux * edgeW
                    oy = lerp(-1, min(uy, -1e-6), edgeW)
                    oz = max(0, uz) * edgeW
                    oLen = math.hypot(ox, oy, oz) + 1e-9
                    e.x += over * ox / oLen
                    e.y += over * oy / oLen
                    e.z += over * oz / oLen
            else:
                reach = max(0, long * size - (q0.y - from_))
                over = max(0, q0.z + reach - seat.front)
                dx = clamp(e.x - q0.x, -0.3 * reach, 0.3 * reach)
                e.x = q0.x + dx
                along = max(0, math.sqrt(max(0, reach * reach - dx * dx)) - over)
                # Where the seat falls away, as at a rounded corner, less of the length goes along it.
                e.z = q0.z + along * (along / math.hypot(along, max(0, from_ - seat.air - topAt(e.x,
                    q0.z + along)) + 1e-9))
                e.y = topAt(e.x, e.z) + seat.air - over
            fromSeatPt(e, c)
            t.copy(fwd)
            landed = True
            return 1 - clamp(div(over, long * size), 0, 1)
        if e.z >= seat.front:
            return on
        deep = min(top - e.y, seat.front - e.z)
        if deep <= 0:
            return on
        if top - e.y < seat.front - e.z:
            e.y += deep * smooth(0.16, 0.09, seat.y - e.y)
        else:
            e.z = seat.front
        fromSeatPt(e, c)
        return on

    def offSeat():
        """Air between `c` and the seat, m; negative inside."""
        toSeatPt(c, e)
        return max(e.y - topAt(e.x, e.z), e.z - seat.front, seat.rear - e.z, abs(e.x) - seat.halfW)

    landed = False
    size = 1

    q0 = V()

    def covered(s, y, angle, near):
        """Point `m`, normal `n` and downward direction `q0` of the sheet below, nearest to `c`: found from the place in the cut
        by one step along rows and columns, since the two sheets swing apart. False below its hem.
        """
        u = s.under
        f = div(u.first - y, u.step)
        if f > u.count - 0.5:
            return False
        h = rem(rem(div(angle - u.angle[0], 2 * PI), 1) + 1, 1) * (u.M - 1)
        for pass_ in range(0 if near else 1, 2):
            i = min(u.count - 1, math.floor(f))
            j = min(u.M - 2, math.floor(h))
            k = 3 * (i * u.M + j)
            d = k + 3 * u.M
            m.fromArray(u.at, k).lerp(e.fromArray(u.at, k + 3), h - j)
            q0.fromArray(u.at, d).lerp(e.fromArray(u.at, d + 3), h - j).sub(m)
            m.addScaledVector(q0, f - i)
            if pass_ == 0:
                w.subVectors(c, m)
                e.fromArray(u.at, k + 3).sub(p1.fromArray(u.at, k))
                f = clamp(f + clamp(div(w.dot(q0), q0.lengthSq()), -2, 2), 0, u.count - 1e-6)
                h = clamp(h + clamp(div(w.dot(e), e.lengthSq() + 1e-9), -2, 2), 0, u.M - 1.000001)
                continue
            n.fromArray(u.normal, k).lerp(e.fromArray(u.normal, k + 3), h - j).lerp(e.fromArray(u.normal, d),
                f - i).normalize()
        q0.normalize()
        return True

    p1 = V()

    def link(s, j, long, *_):
        """Gives the link from `a` to `c` its length: on a surface the point slides on along it, in the air the link is stretched."""
        e.subVectors(c, a)
        l2 = e.lengthSq()
        l = math.sqrt(l2) + 1e-9
        on = s.held[j]
        if on > 0 and l < long:
            t.fromArray(s.along, 3 * j)
            f = e.dot(t)
            e.multiplyScalar(lerp(long / l, 1, on)).addScaledVector(t, on * (math.sqrt(f * f + long * long - l2)
                - f)).setLength(long)
        else:
            e.multiplyScalar(long / l)
        c.addVectors(a, e)

    def left(s, j=undefined, shut=undefined):
        """Neighbours of column `j` in a row; a closed row goes round."""
        return j - 1 if j > 0 else s.M - 2 if shut else 0
    def right(s, j, shut):
        return j + 1 if j < s.M - 1 else 1 if shut else s.M - 1

    def hang(s=undefined, *_):
        nonlocal landed
        M, at, dir, along, held, move, was = s.M, s.at, s.dir, s.along, s.held, s.move, s.was
        lag = get(figure.pose, "garmentLag")
        isSwing = bool(lag and lag.kind == "clothSwing")
        trail = 0 if isSwing else 0.3 * math.tan(clamp(get(lag, "trailPitch") or 0, -0.6, 0.6))
        twist = clamp(lag.twist or 0, -0.55, 0.55) if isSwing else 0.8 * (get(lag, "lateralWhip") or 0)
        midX = clamp(lag.midX or 0, -0.55, 0.55) if isSwing else 0
        midZ = clamp(lag.midZ or 0, -0.55, 0.55) if isSwing else 0
        hemX = clamp(lag.hemX or 0, -0.65, 0.65) if isSwing else 0
        hemZ = clamp(lag.hemZ or 0, -0.65, 0.65) if isSwing else 0
        swingFlare = clamp(lag.flare or 0, 0, 0.20) * (0.15 if s.extra > 0.16 else 1) if isSwing else 0
        if isSwing:
            lat.crossVectors(fwd, g).normalize()
        for j in irange(M):
            k0 = 3 * j
            if s.under:
                covered(s, s.first, s.angle[j], False)
                a.copy(m).addScaledVector(n, s.lift[j])
                c.copy(q0)
            else:
                onSkin(s.skin, 0, s.x[j], s.z[j], a)
                onSkin(s.skin, 9, s.x[M + j], s.z[M + j], c).sub(a).normalize()
            at[k0] = a.x
            at[k0 + 1] = a.y
            at[k0 + 2] = a.z
            dir[k0] = c.x
            dir[k0 + 1] = c.y
            dir[k0 + 2] = c.z
            along[k0] = c.x
            along[k0 + 1] = c.y
            along[k0 + 2] = c.z
            held[j] = 1
            s.arch[j] = 0
        invCount = 1 / s.count if s.count > 0 else 0
        for i in irange(s.count):
            y = s.first - i * s.step
            o0 = 3 * i * M
            o1 = o0 + 3 * M
            S = s.skin
            o = 9 * min(i, max(0, iround(div(s.first, s.step))))
            p.set(S[o + 3], S[o + 4], S[o + 5])
            p.addScaledVector(g, -p.dot(g))
            q.set(S[o + 6], S[o + 7], S[o + 8])
            q.addScaledVector(g, -q.dot(g))
            u = i * invCount
            leanX = 0
            leanZ = 0
            radial = 0
            swirl = undefined
            if isSwing:
                if u <= 0.5:
                    blend = smooth(0, 0.5, u)
                    leanX = midX * blend
                    leanZ = midZ * blend
                else:
                    blend = smooth(0.5, 1, u)
                    leanX = lerp(midX, hemX, blend)
                    leanZ = lerp(midZ, hemZ, blend)
                swirl = twist * smooth(0.15, 0.95, u)
                radial = swingFlare * smooth(0.30, 1, u)
            else:
                swirl = twist * smooth(0.1, -0.3, y)
            shut = s.shut(y - s.step)
            for j in irange(M):
                k = i * M + j
                j3 = 3 * j
                if isSwing:
                    w.copy(g).addScaledVector(p, s.dx[k]).addScaledVector(q, s.dz[k]).addScaledVector(fwd,
                        leanZ).addScaledVector(lat, leanX)
                    if swirl:
                        w.addScaledVector(p, swirl * s.z[k] * 6).addScaledVector(q, -swirl * s.x[k] * 6)
                    if radial:
                        w.addScaledVector(p, radial * s.sn[k]).addScaledVector(q, radial * s.cs[k])
                else:
                    w.copy(g).addScaledVector(p, s.dx[k]).addScaledVector(q, s.dz[k]).addScaledVector(fwd, -trail)
                    if swirl:
                        w.addScaledVector(p, swirl * s.z[k] * 6).addScaledVector(q, -swirl * s.x[k] * 6)
                w.normalize()
                if held[j] > 0:
                    w.lerp(e.fromArray(along, j3), 0.75 * held[j]).normalize()
                e.fromArray(dir, j3).lerp(w, s.turn).normalize()
                dir[j3] = e.x
                dir[j3 + 1] = e.y
                dir[j3 + 2] = e.z
            # Cloth does not fall one way here and another way a thumb beside it.
            for pass_ in range(2):
                move.set(dir)
                for j in irange(M):
                    l = 3 * left(s, j, shut)
                    r = 3 * right(s, j, shut)
                    for x in range(3):
                        dir[3 * j + x] = 0.5 * move[3 * j + x] + 0.25 * (move[l + x] + move[r + x])
            for j in irange(M):
                k = i * M + j
                j3 = 3 * j
                a.fromArray(at, o0 + j3)
                c.fromArray(dir, j3).setLength(s.long[k]).add(a)
                on = rest(s, i + 1, j, True)
                held[j] = lerp(on, held[j], 0.5)
                if on > 0:
                    along[j3] = t.x
                    along[j3 + 1] = t.y
                    along[j3 + 2] = t.z
                if not landed:
                    link(s, j, s.long[k])
                landed = False
                chordL = c.distanceTo(a)
                if chordL > s.long[k]:
                    c.sub(a).multiplyScalar(div(s.long[k], chordL)).add(a)
                    s.chord[j] = s.long[k]
                else:
                    s.chord[j] = chordL
                p1i = o1 + j3
                at[p1i] = c.x
                at[p1i + 1] = c.y
                at[p1i + 2] = c.z
            # Sideways the cloth cannot stretch either.
            most = 1 + max(EASE, s.extra * smooth(0.10, hem, y))
            for x in irange(3 * M):
                was[x] = at[o1 + x]
            if s.under:
                fromMiddle(s, i + 1, most)
            else:
                drawIn(s, i + 1, s.cut[i + 1] * most)
            for pass_ in range(PASSES if s.under else 0, PASSES):
                any_ = False
                for j in irange(M - 1):
                    x = o1 + 3 * j
                    dx = at[x + 3] - at[x]
                    dy = at[x + 4] - at[x + 1]
                    dz = at[x + 5] - at[x + 2]
                    l = math.sqrt(dx * dx + dy * dy + dz * dz)
                    max_ = s.wide[(i + 1) * M + j] * most
                    if l <= max_:
                        continue
                    if not any_:
                        any_ = True
                        fill(move, 0)
                    f = 0.45 * (1 - div(max_, l))
                    u_2 = 3 * j
                    move[u_2] += dx * f
                    move[u_2 + 1] += dy * f
                    move[u_2 + 2] += dz * f
                    move[u_2 + 3] -= dx * f
                    move[u_2 + 4] -= dy * f
                    move[u_2 + 5] -= dz * f
                if not any_:
                    break
                end = 3 * (M - 1)
                if shut and not s.under:
                    for x in range(3):
                        move[x] = set_item(move, end + x, move[x] + move[end + x])
                for x in irange(3 * M):
                    at[o1 + x] += move[x]
            rkRamp = smooth(0.0, 0.85, raisedKnee) if not s.under else 0
            rkLen = rkRamp
            skirtSwingLen = 1 if isSwing and not truthy(seat.on) and not s.under and s.extra > 0.16 else 0
            if rkRamp > 1e-4 and s.extra <= 0.16 or skirtSwingLen > 0:
                haveW = 0
                for k in irange(o1, o1 + 3 * (M - 1), 3):
                    haveW += math.hypot(at[k + 3] - at[k], at[k + 4] - at[k + 1], at[k + 5] - at[k + 2])
                wr = haveW / max(1e-6, s.cut[i + 1])
                if rkRamp > 1e-4 and s.extra <= 0.16:
                    rkLen = rkRamp * smooth(1.63, 1.48, wr)
                if skirtSwingLen > 0:
                    skirtSwingLen = smooth(1.27, 1.20, wr)
            for j in irange(M):
                a.fromArray(at, o0 + 3 * j)
                # Width wins over length, as cloth gathers but does not stretch; yet one row gathers only by a share.
                p0.fromArray(was, 3 * j)
                c.fromArray(at, o1 + 3 * j).sub(p0)
                share = (1 if s.under else GATHER) * s.long[i * M + j]
                c.multiplyScalar(div(1, math.sqrt(1 + div(c.lengthSq(), share * share)))).add(p0)
                rest(s, i + 1, j, False)
                freeW = (1 - held[j]) * (smooth(0, 0.05, offSeat()) if truthy(seat.on) else 1)
                cutL = s.long[i * M + j]
                wantL = min(s.chord[j], cutL)
                l = e.subVectors(c, a).length()
                if l > wantL:
                    c.copy(a).addScaledVector(e, div(wantL, l))
                elif not s.under and l > 1e-6 and isSwing and not truthy(seat.on) and s.extra <= 0.16 and l < wantL * 0.985:
                    link(s, j, wantL * 0.985)
                    if s.away[j] < 0.04:
                        rest(s, i + 1, j, False)
                    l = e.subVectors(c, a).length()
                    if l > wantL:
                        c.copy(a).addScaledVector(e, div(wantL, l))
                elif skirtSwingLen > 1e-4 and l > 1e-6 and l < wantL * 0.974:
                    c.copy(a).addScaledVector(e, div(lerp(l, wantL * 0.974, skirtSwingLen), l))
                    if s.away[j] < 0.04:
                        rest(s, i + 1, j, False)
                    l = e.subVectors(c, a).length()
                    if l > wantL:
                        c.copy(a).addScaledVector(e, div(wantL, l))
                elif rkLen > 1e-4 and s.extra <= 0.16 and l > 1e-6 and l < wantL:
                    targetL = lerp(l, wantL, rkLen)
                    c.copy(a).addScaledVector(e, div(targetL, l))
                    if s.away[j] < 0.04 or truthy(seat.on):
                        rest(s, i + 1, j, False)
                        l = e.subVectors(c, a).length()
                        if l > wantL:
                            c.copy(a).addScaledVector(e, div(wantL, l))
                elif rkRamp > 1e-4 and l > 1e-6 and l < cutL * 0.45:
                    c.copy(a).addScaledVector(e, lerp(l, cutL * 0.45, rkRamp) / l)
                p2i = o1 + 3 * j
                at[p2i] = c.x
                at[p2i + 1] = c.y
                at[p2i + 2] = c.z
                s.free[(i + 1) * M + j] = freeW
            # In-plane horizontal bending resistance on raised/crossed-knee seated drapes:
            # rounds sharp V-cusps between raised knee and seat edge while shortening excess row perimeter
            # and keeping vertical links intact cleanly outside trousers and seat.
            if rkRamp > 1e-4 and y < 0.02:
                # Enough to round the cut off before a turning leg can flick it over in one frame,
                # and not so much that the hem folds back into the shin of a raised knee.
                bendW = (0.28 if s.extra > 0.16 else 0.56) * rkRamp
                for pass_ in range(6):
                    for x in irange(3 * M):
                        move[x] = at[o1 + x]
                    for j in irange(M):
                        if not shut and (j == 0 or j == M - 1):
                            continue
                        freeW = s.free[(i + 1) * M + j]
                        if freeW < 1e-4:
                            continue
                        edgeFade = 1 if shut else smooth(0, 3, min(j, M - 1 - j))
                        if edgeFade < 1e-4:
                            continue
                        jl = 3 * left(s, j, shut)
                        jr = 3 * right(s, j, shut)
                        j3 = 3 * j
                        k = o1 + j3
                        mx = 0.5 * (move[jl] + move[jr])
                        my = 0.5 * (move[jl + 1] + move[jr + 1])
                        mz = 0.5 * (move[jl + 2] + move[jr + 2])
                        wB = bendW * freeW * edgeFade
                        c.set(lerp(move[j3], mx, wB), lerp(move[j3 + 1], my, wB), lerp(move[j3 + 2], mz, wB))
                        rest(s, i + 1, j, False)
                        a.fromArray(at, o0 + j3)
                        wantL = min(s.chord[j], s.long[i * M + j])
                        l = e.subVectors(c, a).length()
                        if l > wantL:
                            c.copy(a).addScaledVector(e, div(wantL, l))
                        elif rkLen > 1e-4 and s.extra <= 0.16 and l > 1e-6 and l < wantL:
                            targetL = lerp(l, wantL, rkLen)
                            c.copy(a).addScaledVector(e, targetL / l)
                            if s.away[j] < 0.04 or truthy(seat.on):
                                rest(s, i + 1, j, False)
                                l2 = e.subVectors(c, a).length()
                                if l2 > wantL:
                                    c.copy(a).addScaledVector(e, div(wantL, l2))
                        at[k] = c.x
                        at[k + 1] = c.y
                        at[k + 2] = c.z
                    if shut:
                        for x in range(3):
                            at[o1 + 3 * M - 3 + x] = at[o1 + x]
            if shut and not s.under:
                for x in range(3):
                    at[o1 + 3 * M - 3 + x] = at[o1 + x]
            for j in irange(M):
                # Straight faces between two columns cut the corner of a round knee: the wider they stand, the more air the next row keeps.
                k = o1 + 3 * j
                l = o1 + 3 * left(s, j, shut)
                r = o1 + 3 * right(s, j, shut)
                before = (at[k] - at[l]) ** 2 + (at[k + 1] - at[l + 1]) ** 2 + (at[k + 2] - at[l + 2]) ** 2
                after = (at[r] - at[k]) ** 2 + (at[r + 1] - at[k + 1]) ** 2 + (at[r + 2] - at[k + 2]) ** 2
                s.arch[j] = min(ARCH, max(before, after) / (8 * 0.085))
        fold(s)
        normals(s)

    def drawIn(s, i, most):
        """A row that is wider than its cloth draws in as a whole; pulls between neighbours alone cancel out round a ring."""
        M, at = s.M, s.at
        o = 3 * i * M
        have = 0
        p0.set(0, 0, 0)
        for k in irange(o, o + 3 * (M - 1), 3):
            l = math.sqrt((at[k + 3] - at[k]) ** 2 + (at[k + 4] - at[k + 1]) ** 2 + (at[k + 5] - at[k + 2]) ** 2)
            have += l
            p0.x += 0.5 * l * (at[k] + at[k + 3])
            p0.y += 0.5 * l * (at[k + 1] + at[k + 4])
            p0.z += 0.5 * l * (at[k + 2] + at[k + 5])
        if have <= most:
            return
        p0.multiplyScalar(div(1, have))
        f = (1 - div(most, have)) * 0.5 * (1 - lap)
        for j in irange(M):
            # what lies on something stays there
            k = o + 3 * j
            h = f * (1 - s.held[j])
            at[k] += h * (p0.x - at[k])
            at[k + 1] += h * (p0.y - at[k + 1])
            at[k + 2] += h * (p0.z - at[k + 2])

    p0 = V()

    def fromMiddle(s, i, most):
        """An open sheet has free edges: from its middle outward no column goes further from the last than the cloth is wide."""
        M, at = s.M, s.at
        mid = (M - 1) / 2
        for q in irange(1, mid, last=True):
            for side in range(-1, 2, 2):
                j = mid + side * q
                k = int(3 * (i * M + j))
                l = int(k - 3 * side)
                dx = at[k] - at[l]
                dy = at[int(k + 1)] - at[int(l + 1)]
                dz = at[int(k + 2)] - at[int(l + 2)]
                f = min(1, js_at(s.wide, i * M + min(j, j - side)) * most / (math.sqrt(dx * dx + dy * dy + dz * dz)
                    + 1e-9))
                at[k] = at[l] + f * dx
                at[k + 1] = at[int(l + 1)] + f * dy
                at[k + 2] = at[int(l + 2)] + f * dz

    def fold(s):
        """Width that is left over stands in folds: a wave of height `wave / pi * sqrt(excess)` has the length of the cut."""
        M, at, move = s.M, s.at, s.move
        # Folds grow out of what the cloth lies on, and into it, over several rows.
        free = s.free
        fill(free, 0, 0, M)
        for k in irange(M, length(free)):
            free[k] = min(free[k], js_at(free, k - M) + 0.12)
        k = length(free) - M - 1
        while k >= 0:
            free[k] = min(free[k], free[k + M] + 0.12)
            k -= 1
        # From the hem up, so that the row above still lies flat and gives the direction of the cloth.
        i = s.count
        while i > 0:
            y = s.first - i * s.step
            # an apron stands in folds only below the garment
            more = s.extra * (smooth(hem, hem - 0.10, y) if s.under else smooth(0.10, hem, y))
            if more == 0:
                i -= 1
                continue
            o = 3 * i * M
            have = 0
            for k in irange(o, o + 3 * (M - 1), 3):
                have += math.sqrt((at[k + 3] - at[k]) ** 2 + (at[k + 4] - at[k + 1]) ** 2 + (at[k + 5] - at[k
                    + 2]) ** 2)
            high = min(0.03, div(div(have, s.folds), PI) * math.sqrt(max(0, div(s.cut[i] * (1 + more), have) - 1)))
            if raisedKnee > 0:
                high *= 1 - 0.70 * raisedKnee
            if high == 0:
                i -= 1
                continue
            shut = s.shut(s.first - i * s.step)
            for j in irange(M):
                k = o + 3 * j
                u = div(j, M - 1) * 2 * PI
                l = o + 3 * left(s, j, shut)
                r = o + 3 * right(s, j, shut)
                a.set(at[r] - at[l], at[r + 1] - at[l + 1], at[r + 2] - at[l + 2])
                c.set(at[k] - js_at(at, k - 3 * M), at[k + 1] - js_at(at, k - 3 * M + 1), at[k + 2] - js_at(at,
                    k - 3 * M + 2))
                # Uneven on purpose: no two folds of a real hem are alike.
                amp = high * s.free[i * M + j] * s.loose[i * M + j] * math.cos(s.folds * u + 0.9 * math.sin(u + 1.3)
                    + 0.6 * math.sin(2 * u + 0.4))
                e.crossVectors(c, a)
                eLen = e.length()
                if eLen > 1e-9:
                    e.multiplyScalar(amp / eLen)
                else:
                    e.set(0, 0, 0)
                # Prevent fold wave from stretching vertical link (upward or downward) past rest tolerance.
                if amp != 0 and not s.under:
                    cutUp = js_at(s.long, (i - 1) * M + j)
                    maxUp = cutUp * 1.02
                    curUp = c.length()
                    nextUp = math.hypot(c.x + e.x, c.y + e.y, c.z + e.z)
                    if nextUp > maxUp and nextUp > curUp + 1e-9:
                        e.multiplyScalar(clamp(div(maxUp - curUp, nextUp - curUp), 0, 1))
                    if i < s.count:
                        dn = k + 3 * M
                        ddx = at[k] - at[dn]
                        ddy = at[k + 1] - at[dn + 1]
                        ddz = at[k + 2] - at[dn + 2]
                        curDn = math.hypot(ddx, ddy, ddz)
                        cutDn = s.long[i * M + j]
                        maxDn = cutDn * 1.02
                        nextDn = math.hypot(ddx + e.x, ddy + e.y, ddz + e.z)
                        if nextDn > maxDn and nextDn > curDn + 1e-9:
                            e.multiplyScalar(clamp(div(maxDn - curDn, nextDn - curDn), 0, 1))
                m0 = 3 * j
                move[m0] = e.x
                move[m0 + 1] = e.y
                move[m0 + 2] = e.z
            for x in irange(3 * M):
                at[o + x] += move[x]
            i -= 1

    def normals(s):
        M, at, normal = s.M, s.at, s.normal
        for i in irange(0, s.count, last=True):
            up = -3 * M if i > 0 else 0
            dn = 3 * M if i < s.count else 0
            shut = s.shut(s.first - i * s.step)
            for j in irange(M):
                o = 3 * (i * M + j)
                l = 3 * (i * M + left(s, j, shut))
                r = 3 * (i * M + right(s, j, shut))
                ax = at[r] - at[l]
                ay = at[r + 1] - at[l + 1]
                az = at[r + 2] - at[l + 2]
                bx = at[o + up] - at[o + dn]
                by = at[o + up + 1] - at[o + dn + 1]
                bz = at[o + up + 2] - at[o + dn + 2]
                nx = ay * bz - az * by
                ny = az * bx - ax * bz
                nz = ax * by - ay * bx
                # Where cloth is doubled back on itself the row above says which side is out.
                f = 1 / (math.sqrt((ax * ax + ay * ay + az * az) * (bx * bx + by * by + bz * bz)) + 1e-12)
                u = lerp(0.05, 0.22, raisedKnee) if up else 0
                n.set(nx * f + u * normal[o + up], ny * f + u * normal[o + up + 1],
                    nz * f + u * normal[o + up + 2]).normalize()
                normal[o] = n.x
                normal[o + 1] = n.y
                normal[o + 2] = n.z
            if shut:
                normal.copyWithin(3 * (i * M + M - 1), 3 * i * M, 3 * i * M + 3)

    def refresh(*_):
        nonlocal floorMaxDot, raisedKnee, shinBridgeFade
        figure.root.updateMatrixWorld(True)
        inv.copy(body.matrixWorld).invert()
        toHips.multiplyMatrices(inv, hips.matrixWorld)
        fromHips.copy(toHips).invert()
        toLumbar.multiplyMatrices(inv, lumbar.matrixWorld)
        toThoracic.multiplyMatrices(inv, thoracic.matrixWorld)
        for i in range(2):
            leg[i][0].setFromMatrixPosition(legs[i].start.matrixWorld).applyMatrix4(inv)
            leg[i][1].setFromMatrixPosition(legs[i].joint.matrixWorld).applyMatrix4(inv)
            leg[i][2].setFromMatrixPosition(legs[i].end.matrixWorld).applyMatrix4(inv)
        bent = 0
        for i in range(2):
            bent = max(bent, 0.5 - 0.5 * p.subVectors(leg[i][1], leg[i][0]).normalize().dot(q.subVectors(leg[i][2],
                leg[i][1]).normalize()))
        for k in range(len(legR)):
            legR[k] = legWidth(div(k, LEG_STEPS), bent)
        boxLegs()
        g.set(0, -1, 0).transformDirection(inv)
        p.setFromMatrixPosition(figure.root.matrixWorld).applyMatrix4(inv)
        floorMaxDot = p.dot(g) - 0.014 / max(0.1, figure.scale)
        fwd.setFromMatrixColumn(toHips, 2)
        fwd.addScaledVector(g, -fwd.dot(g)).normalize()
        findSeat()
        # Detect raised or crossed knees so the front hem drapes smoothly over the raised knee
        # and the outer side hangs naturally beside it without stiff triangular tenting.
        kneeDy = abs(leg[0][1].y - leg[1][1].y)
        hipSpan = abs(leg[1][0].x - leg[0][0].x)
        kneeSpan = (leg[1][1].x - leg[0][1].x) * sign(got if truthy(got := leg[1][0].x - leg[0][0].x) else 1)
        crossFade = smooth(0.55 * hipSpan, 0.15 * hipSpan, kneeSpan)
        p.subVectors(leg[0][2], leg[0][1]).normalize()
        q.subVectors(leg[1][2], leg[1][1]).normalize()
        shinDiverge = smooth(0.85, 0.45, p.dot(q))
        horizShin = smooth(0.22, 0.06, min(abs(p.dot(g)), abs(q.dot(g))))
        raisedKnee = lap * max(smooth(0.055, 0.14, kneeDy), crossFade, shinDiverge)
        shinBridgeFade = lap * shinDiverge * horizShin
        for k in range(len(sheets)):
            s = sheets[k]
            for i in irange(0, s.count + 1, last=True):
                skinAt(s.first - i * s.step, s.skin, 9 * i)
            hang(s)

    # ── Points on it ──
    height = 0
    rx = 0
    rz = 0

    def section(y, *_):
        nonlocal height, rx, rz
        height = y
        if y <= top + 1e-9:
            return
        skinAt(y, here, 0)
        rx = across(y)
        rz = depth(y)

    def radius(sn, cs=undefined, *_):
        return div(1, math.sqrt(div(sn, rx) ** 2 + div(cs, rz) ** 2)) if height > top + 1e-9 else 1
    at = Obj(s=None, k=0, w0=0, w1=0, w2=0, w3=0)

    def place(r=undefined, sn=undefined, cs=undefined, out=undefined, layer=undefined, inner=undefined, angle=undefined,
            s=undefined, *_):
        """Point `layer` over the cloth at the prepared height; the inner wall asks right after the outer one for the same place."""
        if layer is undefined:
            layer = 0
        if inner is undefined:
            inner = False
        if angle is undefined:
            angle = math.atan2(sn, cs)
        if s is undefined:
            s = ring
        if height > top + 1e-9:
            return onSkin(here, 0, r * sn, r * cs, out)
        M, P, N = s.M, s.at, s.normal
        if not inner:
            f = clamp(div(s.first - height, s.step), 0, s.count - 1e-9)
            i = min(s.count - 1, math.floor(f + 1e-6))
            a0 = s.angle[i * M]
            a1 = around(1) if s is ring else js_at(s.angle, i * M + M - 1)
            h = clamp(div((angle + 2 * PI if angle < a0 - 1e-9 else angle) - a0, a1 - a0), 0, 1) * (M - 1)
            j = min(M - 2, math.floor(h + 1e-6))
            fi = clamp(f - i, 0, 1)
            fj = clamp(h - j, 0, 1)
            at.k = 3 * (i * M + j)
            at.w0 = (1 - fi) * (1 - fj)
            at.w1 = (1 - fi) * fj
            at.w2 = fi * (1 - fj)
            at.w3 = fi * fj
        k = at.k
        d = k + 3 * M
        w0, w1, w2, w3 = at.w0, at.w1, at.w2, at.w3
        out.x = w0 * (P[k] + layer * N[k]) + w1 * (P[k + 3] + layer * N[k + 3]) + w2 * (P[d] + layer * N[d]) + w3 * (P[d
            + 3] + layer * N[d + 3])
        out.y = w0 * (P[k + 1] + layer * N[k + 1]) + w1 * (P[k + 4] + layer * N[k + 4]) + w2 * (P[d + 1] + layer * N[d
            + 1]) + w3 * (P[d + 4] + layer * N[d + 4])
        out.z = w0 * (P[k + 2] + layer * N[k + 2]) + w1 * (P[k + 5] + layer * N[k + 5]) + w2 * (P[d + 2] + layer * N[d
            + 2]) + w3 * (P[d + 5] + layer * N[d + 5])
        return out

    def hangOver(spec, *_):
        """An open sheet that hangs from height `first` over the garment, as a surface of its own."""
        s = sheet(merge(spec, shut=lambda *_: False, under=ring))
        # What lies under it is held flat.
        for k in irange(length(ring.angle)):
            ring.loose[k] = smooth(1.4, 2, abs(ring.angle[k] - 2 * PI if ring.angle[k] > PI else ring.angle[k]))
        def place_2(r=undefined, sn=undefined, cs=undefined, out=undefined, layer=undefined, inner=undefined,
                angle=undefined, *_):
            if height > s.first + 1e-9:
                return place(r, sn, cs, out, layer, inner, angle)
            return place(r, sn, cs, out, -WALL if inner else 0, inner, angle, s)
        return Obj(section=section, radius=radius, place=place_2)

    return Obj(refresh=refresh, section=section, radius=radius, place=place, around=around, hangOver=hangOver,
        open=open)

