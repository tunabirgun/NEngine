# SPDX-License-Identifier: MIT
# Translated from src/characters/clothing.js. Do not edit.
"""Clothing in one piece.

`dressFigure()` replaces a figure's stacked torso shells, coat panels and apron panels with continuous
cloth: one closed double-walled surface from hem to collar that follows pelvis, waist and ribcage
together and, from the chest down, hangs over body, legs and seat as real cloth does (`hanging_cloth.js`). An
apron is a sheet of its own over it, with a waist tape and neck tapes. Every vertex is computed from the posed figure
alone, so any frame can be evaluated in any order, and nothing is allocated per frame. Sleeves and
trouser legs are tubes from inside shoulder or hip to the cuff that bend without a joint.

`createFigure()` applies it by default with a cut suited to `coat` and `apron` (`garments: 'panels'` keeps the
simple panel figure).
"""
import math
from ..js import (Error, Float32Array, Float64Array, JsTypeError, Map, Obj, RangeError, Regex, Set, Uint8Array, assign,
    at as js_at, call, default, define_property, div, fields, fill as js_fill, fixed, freeze_data, from_end, fround,
    get, i32, includes, irange, iround, is_finite, is_iterable, is_object, join, length, merge, nil, power, push, put,
    same, set_item, take, text, truthy, undefined, values)
from ..core import three as T
from ..core.math import clamp, lerp, pi as PI
from ..core.vertex_normals import updateVertexNormals
from .hanging_cloth import WALL, createBodySurface, smooth
from .seat_rest import createSeatRest
from .soft_contact import (CONTACT_AIR, TROUSER_EASE, createSoftRingField, evalOvalPoint, createTissueRecord,
    legSoftnessAt, legTissueAt, markLegs, ovalPenetration, pressOf, smaxPoly, softContactPlane, solveSoftRings)
from ..library.softness import splitDepth

COLUMNS = 48
ROW = 0.0185
CREASE = 0.0004  # room left on each side where a sleeve presses against itself
COLLAR_Y = 0.550
WAIST_Y = 0.105

# Cuts used by `createFigure()` by default (`garments: 'continuous'`); lengths in rig units from the hip joints.
# `spare` is the share of extra width at the hem that stands in folds, `cloth` a name in the softness table.
GARMENT_CUTS = freeze_data(Obj(shirt=freeze_data(Obj(hem=-0.10, flare=0, buttons=False, spare=0.06, cloth="cotton")),
    waistcoat=freeze_data(Obj(hem=-0.055, flare=0, buttons=True, spare=0, cloth="wool")),
    jacket=freeze_data(Obj(hem=-0.20, flare=0.02, buttons=True, spare=0.06, cloth="wool", lapels="notched")),
    overcoat=freeze_data(Obj(hem=-0.40, flare=0.03, buttons=True, spare=0.12, cloth="woollenTweedHeavyOvercoatCloth",
    lapels="notched")), frockCoat=freeze_data(Obj(hem=-0.34, flare=0.045, buttons=True, spare=0.14,
    cloth="woollenTweedHeavyOvercoatCloth", lapels="notched", waistSeam=True, waistcoat=True)),
    cardigan=freeze_data(Obj(hem=-0.15, flare=0.015, buttons=True, spare=0.06, cloth="wool", openV=True)),
    skirt=freeze_data(Obj(hem=-0.38, flare=0.058, buttons=False, spare=0.16, cloth="cotton", waistSeam=True)),
    dress=freeze_data(Obj(hem=-0.44, flare=0.065, buttons=False, spare=0.18, cloth="cotton", waistSeam=True)),
    longRobe=freeze_data(Obj(hem=-0.56, flare=0.055, buttons=False, spare=0.16, cloth="linen")),
    wrappedRobe=freeze_data(Obj(hem=-0.52, flare=0.052, buttons=False, spare=0.15, cloth="wool", sash=True,
    lapels="shawl"))))

# Half width of sleeve and trouser leg against distance from the first joint: 0..1 upper part, 1..2 lower.
SLEEVE = freeze_data(Obj(at=Float64Array([0, 0.25, 0.70, 1, 1.30, 1.70, 2]), width=Float64Array([0.0535, 0.0550, 0.0530,
    0.0518, 0.0488, 0.0405, 0.0345]), cap=0.120, round=0.062, point=0.014, neck=freeze_data([0.105, 0.022, 0])))
SLEEVE_SHIRT = freeze_data(Obj(at=Float64Array([0, 0.25, 0.70, 1, 1.30, 1.70, 1.92, 2]), width=Float64Array([0.0530,
    0.0545, 0.0525, 0.0510, 0.0480, 0.0395, 0.0335, 0.0310]), cap=0.120, round=0.062, point=0.014,
    neck=freeze_data([0.105, 0.022, 0])))
LEG = freeze_data(Obj(at=Float64Array([0, 0.20, 0.45, 0.80, 1, 1.25, 1.60, 1.88, 2]), width=Float64Array([0.0820,
    0.0890, 0.0900, 0.0800, 0.0735, 0.0745, 0.0665, 0.0600, 0.0610]), cap=0.070, round=0.075, point=0.010))
# Tapered lower-leg cut for `proportions: 'natural'` figures (eliminates pipe-column ankles).
LEG_NATURAL = freeze_data(Obj(at=Float64Array([0, 0.20, 0.45, 0.80, 1, 1.25, 1.60, 1.88, 2]),
    width=Float64Array([0.0840, 0.0880, 0.0860, 0.0740, 0.0670, 0.0660, 0.0600, 0.0520, 0.0520]), cap=0.070,
    round=0.075, point=0.010))

def tubeWidthAt(opts, share):
    """Half width of a sleeve or trouser leg at `share` of its length (see `SLEEVE`)."""
    at, width = opts.at, opts.width
    i = 0
    while i < len(at) - 2 and share > at[i + 1]:
        i += 1
    return width[i] + div((width[i + 1] - width[i]) * (share - at[i]), at[i + 1] - at[i])

def segSegDistSq(p0x, p0y, p0z, p1x, p1y, p1z, q0x, q0y, q0z, q1x, q1y, q1z):
    """Squared minimum distance between two 3D segments `P0->P1` and `Q0->Q1` (Ericson 2004)."""
    ux = p1x - p0x
    uy = p1y - p0y
    uz = p1z - p0z
    vx = q1x - q0x
    vy = q1y - q0y
    vz = q1z - q0z
    wx = p0x - q0x
    wy = p0y - q0y
    wz = p0z - q0z
    a = ux * ux + uy * uy + uz * uz
    b = ux * vx + uy * vy + uz * vz
    c = vx * vx + vy * vy + vz * vz
    d = ux * wx + uy * wy + uz * wz
    e = vx * wx + vy * wy + vz * wz
    D = a * c - b * b
    sc = undefined
    sN = undefined
    sD = D
    tc = undefined
    tN = undefined
    tD = D
    if D < 1e-12:
        sN = 0
        sD = 1
        tN = e
        tD = c
    else:
        sN = b * e - c * d
        tN = a * e - b * d
        if sN < 0:
            sN = 0
            tN = e
            tD = c
        elif sN > sD:
            sN = sD
            tN = e + b
            tD = c
    if tN < 0:
        tN = 0
        if -d < 0:
            sN = 0
        elif -d > a:
            sN = sD
        else:
            sN = -d
            sD = a
    elif tN > tD:
        tN = tD
        if -d + b < 0:
            sN = 0
        elif -d + b > a:
            sN = sD
        else:
            sN = -d + b
            sD = a
    sc = 0 if abs(sN) < 1e-12 else div(sN, sD)
    tc = 0 if abs(tN) < 1e-12 else div(tN, tD)
    rx = wx + sc * ux - tc * vx
    ry = wy + sc * uy - tc * vy
    rz = wz + sc * uz - tc * vz
    return rx * rx + ry * ry + rz * rz

def createTubeSurface(arm, opts, fill=1, seat=undefined):
    """A sleeve or trouser leg as a surface: a tube along the three joints of a limb that turns round the middle
    one in a curve. Its "height" is minus the distance from the first joint, so it is laid out like the garment.
    Inside a sharp bend both halves press against each other at the plane that halves the angle, as cloth does in the
    crook of an arm; without that they would run through each other and show their inner side.
    Paired trouser legs (`meet()`) also flatten softly against each other along their curved middle lines so legs
    can cross or rest together without passing through, skipping all work at once whenever legs stay >= 2 cm apart.
    """
    at, width, cap, round, point, neck = fields(opts, at=undefined, width=undefined, cap=undefined, round=undefined,
        point=undefined, neck=None)
    if seat is undefined:
        seat = None
    d0 = T.Vector3()
    d1Chest = T.Vector3()
    rearDir = T.Vector3()
    upDir = T.Vector3()
    sFrom = T.Vector3()
    sTo = T.Vector3()
    tilt = T.Quaternion()
    qT = T.Quaternion()
    qB = T.Quaternion()
    qChestToBody = T.Quaternion()
    SR_BASE = 0.052
    curSR = SR_BASE
    armLift = 0
    armFwd = 0
    capTaper = 0.72
    deltoidFill = 0
    topTrim = 0
    def V(*_):
        return T.Vector3()
    d1, d2, from_, to, c, x, z, w, crease, crook, lastOuter = take([V(undefined, i) for i in range(11)], 11)
    down = T.Vector3(0, -1, 0)
    turn = T.Quaternion()
    bend = T.Quaternion()
    part = T.Quaternion()
    still = T.Quaternion()
    l1 = 1
    l2 = 1
    invL1 = 1
    invL2 = 1
    seg1 = 0
    vEnd = 0
    folded = 0
    kneeBump = 0
    r0 = 0
    half = 1
    near = 0
    maxThighR = 0
    maxShinR = 0
    maxKneeR = 0
    maxR = 0

    # Flat numeric copies of the curved middle line (populated only for paired trouser legs).
    sx = 0
    sy = 0
    sz = 0
    jx = 0
    jy = 0
    jz = 0
    ex = 0
    ey = 0
    ez = 0
    d1x = 0
    d1y = -1
    d1z = 0
    d2x = 0
    d2y = -1
    d2z = 0
    fx = 0
    fy = 0
    fz = 0
    tx = 0
    ty = 0
    tz = 0
    bx1 = 0
    by1 = 0
    bz1 = 0
    bx2 = 0
    by2 = 0
    bz2 = 0
    kmx = 0
    kmy = 0
    kmz = 0
    c1x = 0
    c1y = 0
    c1z = 0
    invC1 = 1
    c2x = 0
    c2y = 0
    c2z = 0
    invC2 = 1
    antX = 0
    antY = 0
    antZ = 1

    bounds = Obj(sx=0, sy=0, sz=0, fx=0, fy=0, fz=0, tx=0, ty=0, tz=0, ex=0, ey=0, ez=0, minX=0, minY=0, minZ=0, maxX=0,
        maxY=0, maxZ=0, maxThighR=0, maxShinR=0, maxKneeR=0, effMaxR=0, sag=0, kneeBump=0)

    other = None
    touchReady = False
    canTouch = False
    bezierReady = False
    ovalReady = False
    ringTouch = False
    ringOval = False
    curRow = -1
    curShare = 0
    lastPressed = False
    lastSn = 0
    lastCs = 0
    lastOuterLen = 0
    field = None
    fieldCapRow = 0
    fieldT0 = 1
    fieldInvSpan = 1
    axOut = Obj(cx=0, cy=0, cz=0, tx=0, ty=-1, tz=0, t=0, r=0.08, share=0, dist=1, gap=1, antX=0, antY=0, antZ=1)
    ptOut = Obj(cx=0, cy=0, cz=0, tx=0, ty=-1, tz=0, r=0.08, share=0, antX=0, antY=0, antZ=1)
    qOut = Obj(pen=-1, soft=0.1)
    spA = createTissueRecord()
    spB = createTissueRecord()
    mwOut = Obj(a=0, hA=0, hB=0, a0=0.05)
    splitOut = Obj(a=0, b=0, left=0)

    def updateRadii():
        nonlocal maxThighR, maxShinR, maxKneeR, maxR
        mt = 0
        ms = 0
        mk = 0
        for i in range(len(width)):
            rw = width[i] * fill
            if at[i] <= 1.05 and rw > mt:
                mt = rw
            if at[i] >= 0.95 and rw > ms:
                ms = rw
            if at[i] >= 0.75 and at[i] <= 1.30 and rw > mk:
                mk = rw
        maxThighR = mt
        maxShinR = ms
        maxKneeR = mk
        maxR = max(mt, ms, mk + point)
        bounds.maxThighR = mt
        bounds.maxShinR = ms
        bounds.maxKneeR = mk

    updateRadii()

    def widthAt(share):
        return tubeWidthAt(Obj(at=at, width=width), share) * fill

    def ensureBezier(*_):
        nonlocal bezierReady, vEnd, invL1, invL2, seg1, d1x, d1y, d1z, d2x, d2y, d2z, fx, fy, fz, tx, ty, tz, bx1, by1, bz1, bx2, by2, bz2, kmx, kmy, kmz, c1x, c1y, c1z, invC1, c2x, c2y, c2z, invC2, antX, antY, antZ
        if bezierReady:
            return
        bezierReady = True
        vEnd = max(round, l2 - 0.004)
        invL1 = div(1, l1)
        invL2 = div(1, l2)
        seg1 = max(0, l1 - round)
        d1x = d1.x
        d1y = d1.y
        d1z = d1.z
        d2x = d2.x
        d2y = d2.y
        d2z = d2.z
        fx = from_.x
        fy = from_.y
        fz = from_.z
        tx = to.x
        ty = to.y
        tz = to.z
        bx1 = 2 * (jx - fx)
        by1 = 2 * (jy - fy)
        bz1 = 2 * (jz - fz)
        bx2 = fx - 2 * jx + tx
        by2 = fy - 2 * jy + ty
        bz2 = fz - 2 * jz + tz
        kmx = fx + 0.5 * bx1 + 0.25 * bx2
        kmy = fy + 0.5 * by1 + 0.25 * by2
        kmz = fz + 0.5 * bz1 + 0.25 * bz2
        c1x = kmx - fx
        c1y = kmy - fy
        c1z = kmz - fz
        invC1 = 1 / max(1e-12, c1x * c1x + c1y * c1y + c1z * c1z)
        c2x = tx - kmx
        c2y = ty - kmy
        c2z = tz - kmz
        invC2 = 1 / max(1e-12, c2x * c2x + c2y * c2y + c2z * c2z)
        bounds.fx = fx
        bounds.fy = fy
        bounds.fz = fz
        bounds.tx = tx
        bounds.ty = ty
        bounds.tz = tz
        bounds.sag = 0.25 * round * math.sqrt((d2x - d1x) ** 2 + (d2y - d1y) ** 2 + (d2z - d1z) ** 2)
        # Anterior shin direction: `-crook` projected perpendicular to shin axis `d2`.
        ax = d1x - d2x
        ay = d1y - d2y
        az = d1z - d2z
        if ax * ax + ay * ay + az * az < 1e-4:
            ax = 0
            ay = 0
            az = 1
        ad = ax * d2x + ay * d2y + az * d2z
        ax -= ad * d2x
        ay -= ad * d2y
        az -= ad * d2z
        al = math.hypot(ax, ay, az)
        if al > 1e-4:
            antX = ax / al
            antY = ay / al
            antZ = az / al
        else:
            antX = 0
            antY = 0
            antZ = 1

    def kneeClosestQ(px, py, pz):
        """Closest parameter on the quadratic knee Bézier `from -> joint -> to` via 2 sub-chords + 2 Newton steps."""
        u1 = clamp(((px - fx) * c1x + (py - fy) * c1y + (pz - fz) * c1z) * invC1, 0, 1)
        e1x = px - (fx + u1 * c1x)
        e1y = py - (fy + u1 * c1y)
        e1z = pz - (fz + u1 * c1z)
        u2 = clamp(((px - kmx) * c2x + (py - kmy) * c2y + (pz - kmz) * c2z) * invC2, 0, 1)
        e2x = px - (kmx + u2 * c2x)
        e2y = py - (kmy + u2 * c2y)
        e2z = pz - (kmz + u2 * c2z)
        q = 0.5 * u1 if e1x * e1x + e1y * e1y + e1z * e1z <= e2x * e2x + e2y * e2y + e2z * e2z else 0.5 + 0.5 * u2
        for it in range(2):
            qx = fx + q * (bx1 + q * bx2) - px
            qy = fy + q * (by1 + q * by2) - py
            qz = fz + q * (bz1 + q * bz2) - pz
            vx = bx1 + 2 * q * bx2
            vy = by1 + 2 * q * by2
            vz = bz1 + 2 * q * bz2
            df = vx * vx + vy * vy + vz * vz + 2 * (qx * bx2 + qy * by2 + qz * bz2)
            if df > 1e-9:
                q = clamp(q - (qx * vx + qy * vy + qz * vz) / df, 0, 1)
        return q

    def closestAxis(px, py, pz, out, *_):
        """Closest point, unpressed radius, tangent, and signed gap to this leg's curved middle line."""
        u = clamp((px - sx) * d1x + (py - sy) * d1y + (pz - sz) * d1z, 0, seg1)
        bestCx = sx + u * d1x
        bestCy = sy + u * d1y
        bestCz = sz + u * d1z
        bestTx = d1x
        bestTy = d1y
        bestTz = d1z
        dx = px - bestCx
        dy = py - bestCy
        dz = pz - bestCz
        bestD = math.sqrt(dx * dx + dy * dy + dz * dz)
        bestR = widthAt(u * invL1)
        bestGap = bestD - bestR
        bestT = u
        bestSh = u * invL1

        vRaw = (px - jx) * d2x + (py - jy) * d2y + (pz - jz) * d2z
        v = clamp(vRaw, round, vEnd)
        sCx = jx + v * d2x
        sCy = jy + v * d2y
        sCz = jz + v * d2z
        dx = px - sCx
        dy = py - sCy
        dz = pz - sCz
        d2Sq = dx * dx + dy * dy + dz * dz
        r2 = widthAt(1 + v * invL2)
        lim2 = bestGap + r2
        if lim2 <= 0 or d2Sq < lim2 * lim2:
            sD = math.sqrt(d2Sq)
            g2 = undefined
            if vRaw > vEnd:
                past = vRaw - vEnd
                radOut = max(0, math.sqrt(max(0, d2Sq - past * past)) - r2)
                g2 = math.sqrt(radOut * radOut + past * past)
            else:
                g2 = sD - r2
            if g2 < bestGap:
                bestGap = g2
                bestD = sD
                bestR = r2
                bestT = l1 + v
                bestSh = 1 + v * invL2
                bestCx = sCx
                bestCy = sCy
                bestCz = sCz
                bestTx = d2x
                bestTy = d2y
                bestTz = d2z

        kdx = px - jx
        kdy = py - jy
        kdz = pz - jz
        limK = round + maxKneeR + kneeBump + max(0, bestGap)
        if kdx * kdx + kdy * kdy + kdz * kdz < limK * limK:
            q = kneeClosestQ(px, py, pz)
            kCx = fx + q * (bx1 + q * bx2)
            kCy = fy + q * (by1 + q * by2)
            kCz = fz + q * (bz1 + q * bz2)
            t = l1 - round + 2 * round * q
            sh = t * invL1 if t <= l1 else 1 + (t - l1) * invL2
            kR = widthAt(sh)
            if kneeBump > 1e-6:
                sq = math.sin(PI * q)
                kR += kneeBump * sq * sq
            dx = px - kCx
            dy = py - kCy
            dz = pz - kCz
            kD = math.sqrt(dx * dx + dy * dy + dz * dz)
            gk = kD - kR
            if gk < bestGap:
                vx = bx1 + 2 * q * bx2
                vy = by1 + 2 * q * by2
                vz = bz1 + 2 * q * bz2
                vl = got if truthy(got := math.sqrt(vx * vx + vy * vy + vz * vz)) else 1
                bestGap = gk
                bestD = kD
                bestR = kR
                bestT = t
                bestSh = sh
                bestCx = kCx
                bestCy = kCy
                bestCz = kCz
                bestTx = vx / vl
                bestTy = vy / vl
                bestTz = vz / vl

        out.cx = bestCx

        out.cy = bestCy

        out.cz = bestCz
        out.tx = bestTx
        out.ty = bestTy
        out.tz = bestTz
        out.t = bestT
        out.r = bestR
        out.share = bestSh
        out.dist = bestD
        out.gap = bestGap
        out.antX = antX
        out.antY = antY
        out.antZ = antZ
        return out

    def ovalQuery(px, py, pz, out, *_):
        """Exact Sampson signed penetration (> 0 inside oval) and local softness of `(px, py, pz)` on this leg."""
        closestAxis(px, py, pz, axOut)
        cx, cy, cz, btx, bty, btz, t, r, share, dist = axOut.cx, axOut.cy, axOut.cz, axOut.tx, axOut.ty, axOut.tz, axOut.t, axOut.r, axOut.share, axOut.dist
        pen = -axOut.gap
        if field and field.anyActive:
            fIdx = clamp((fieldT0 - t) * fieldInvSpan, 0, fieldCapRow)
            i0 = math.floor(fIdx)
            i1 = i0 + 1 if i0 < fieldCapRow else i0
            u = fIdx - i0
            ci = field.cIn[i0] + (field.cIn[i1] - field.cIn[i0]) * u
            co = field.cOut[i0] + (field.cOut[i1] - field.cOut[i0]) * u
            wd = field.wide[i0] + (field.wide[i1] - field.wide[i0]) * u
            if abs(wd - 1) >= 1e-5 or abs(ci - 1) >= 1e-5:
                nx = field.nx[i0] + (field.nx[i1] - field.nx[i0]) * u
                ny = field.ny[i0] + (field.ny[i1] - field.ny[i0]) * u
                nz = field.nz[i0] + (field.nz[i1] - field.nz[i0]) * u
                dnT = nx * btx + ny * bty + nz * btz
                nx -= dnT * btx
                ny -= dnT * bty
                nz -= dnT * btz
                nl = got if truthy(got := math.sqrt(nx * nx + ny * ny + nz * nz)) else 1
                nx /= nl
                ny /= nl
                nz /= nl
                pen = ovalPenetration(px, py, pz, cx, cy, cz, r, ci, co, wd, nx, ny, nz, bty * nz - btz * ny,
                    btz * nx - btx * nz, btx * ny - bty * nx, btx, bty, btz)
                if t >= l1 + vEnd - 1e-4 and -axOut.gap < pen:
                    pen = -axOut.gap
        antDot = ((px - cx) * antX + (py - cy) * antY + (pz - cz) * antZ) / dist if share > 1 and dist > 1e-6 else 0
        out.pen = pen
        out.soft = legSoftnessAt(share, antDot)
        return out

    def minGap(px, py, pz, *_):
        """Minimum signed clearance `||p - C(t)|| - R(t)` from `(px, py, pz)` to this leg's unpressed surface."""
        return closestAxis(px, py, pz, axOut).gap

    def checkCanTouch():
        """Fast early reject: exits in one AABB test whenever both legs stay >= 2 cm apart (standing / plain seated)."""
        ob = other.bounds
        pad = bounds.effMaxR + ob.effMaxR + 0.002
        if bounds.maxX + pad < ob.minX or bounds.minX - pad > ob.maxX or bounds.maxY + pad < ob.minY or bounds.minY - pad > ob.maxY or bounds.maxZ + pad < ob.minZ or bounds.minZ - pad > ob.maxZ:
            return False
        ensureBezier()
        other.ensureBezier()
        krA = maxKneeR + bounds.sag + kneeBump
        krB = ob.maxKneeR + ob.sag + ob.kneeBump
        segA = [[sx, sy, sz, fx, fy, fz, maxThighR], [fx, fy, fz, tx, ty, tz, krA], [tx, ty, tz, ex, ey, ez, maxShinR]]
        segB = [[ob.sx, ob.sy, ob.sz, ob.fx, ob.fy, ob.fz, ob.maxThighR], [ob.fx, ob.fy, ob.fz, ob.tx, ob.ty, ob.tz,
            krB], [ob.tx, ob.ty, ob.tz, ob.ex, ob.ey, ob.ez, ob.maxShinR]]
        for i in range(3):
            a = segA[i]
            for j in range(3):
                b = segB[j]
                lim = a[6] + b[6] + 0.002
                if segSegDistSq(a[0], a[1], a[2], a[3], a[4], a[5], b[0], b[1], b[2], b[3], b[4], b[5]) < lim * lim:
                    return True
        return False

    def refresh(*_):
        nonlocal l1, l2, folded, kneeBump, sx, sy, sz, jx, jy, jz, ex, ey, ez, bezierReady, touchReady, canTouch, ovalReady, ringTouch, ringOval, curRow, lastPressed, armLift, armFwd, curSR, capTaper
        d1.subVectors(arm.joint.position, arm.shoulder.position)
        d2.subVectors(arm.end.position, arm.joint.position)
        l1 = d1.length()
        l2 = d2.length()
        d1.divideScalar(l1)
        d2.divideScalar(l2)
        folded = 0.5 - 0.5 * d1.dot(d2)
        crease.addVectors(d1, d2).normalize()
        crook.subVectors(d2, d1).normalize()
        turn.setFromUnitVectors(down, d1)
        bend.setFromUnitVectors(d1, d2)
        from_.copy(arm.joint.position).addScaledVector(d1, -round)
        to.copy(arm.joint.position).addScaledVector(d2, round)
        if truthy(neck):
            chest = arm.start.parent
            chest.getWorldQuaternion(qT)
            chest.parent.parent.parent.getWorldQuaternion(qB)
            qChestToBody.copy(qB).invert().multiply(qT)
            # Express upper-arm axis in chest frame to blend forward-reach rear deltoid and sideways/overhead clavicle cleanly.
            d1Chest.copy(d1).applyQuaternion(qB.copy(qChestToBody).invert())
            armLift = max(smooth(-0.45, 0.45, d1Chest.y), smooth(0.25, 0.75, abs(d1Chest.x)))
            armFwd = smooth(0.26, 0.82, d1Chest.z) * (1 - 0.5 * smooth(0.1, 0.7, d1Chest.y)) if d1Chest.z > 0.26 else 0
            curSR = lerp(SR_BASE, 0.062, max(armFwd, armLift * 0.75))
            capTaper = lerp(0.64, 0.46, armLift)
            # Remember cap points move along -d0: negative ny slopes up along the clavicle when hanging,
            # while positive ny pulls the cap downward into the chest when the arm abducts sideways or raises overhead
            # so the top of the sleeve stays flush (<= 3 mm) with the trapezius slope.
            ny = lerp(-neck[1], 0.055, armLift)
            nz = neck[2] - 0.015 * armFwd
            d0.set(arm.side * neck[0], ny, nz).applyQuaternion(qChestToBody).normalize()
            rearDir.set(arm.side * 0.25, 0.10, -0.96).applyQuaternion(qChestToBody).normalize()
            upDir.set(0, 1, 0).applyQuaternion(qChestToBody).normalize()
            sFrom.copy(arm.shoulder.position).addScaledVector(d0, -curSR)
            sTo.copy(arm.shoulder.position).addScaledVector(d1, curSR)
            tilt.setFromUnitVectors(d1, d0)
        if not other:
            return

        kneeBump = point * folded
        sx = arm.shoulder.position.x
        sy = arm.shoulder.position.y
        sz = arm.shoulder.position.z
        jx = arm.joint.position.x
        jy = arm.joint.position.y
        jz = arm.joint.position.z
        ex = arm.end.position.x
        ey = arm.end.position.y
        ez = arm.end.position.z
        bounds.sx = sx
        bounds.sy = sy
        bounds.sz = sz
        bounds.ex = ex
        bounds.ey = ey
        bounds.ez = ez
        bounds.minX = (sx if sx < ex else ex) if sx < jx else jx if jx < ex else ex
        bounds.maxX = (sx if sx > ex else ex) if sx > jx else jx if jx > ex else ex
        bounds.minY = (sy if sy < ey else ey) if sy < jy else jy if jy < ey else ey
        bounds.maxY = (sy if sy > ey else ey) if sy > jy else jy if jy > ey else ey
        bounds.minZ = (sz if sz < ez else ez) if sz < jz else jz if jz < ez else ez
        bounds.maxZ = (sz if sz > ez else ez) if sz > jz else jz if jz > ez else ez
        bounds.kneeBump = kneeBump
        bounds.effMaxR = max(maxThighR, maxShinR, maxKneeR + kneeBump)
        bezierReady = False
        touchReady = False
        canTouch = False
        ovalReady = False
        ringTouch = False
        ringOval = False
        curRow = -1
        lastPressed = False

    out0 = 0

    def section(y, *_):
        nonlocal out0, deltoidFill, topTrim, curShare, r0, half, near, ringOnSeat, xOut, xIn
        out0 = 0
        deltoidFill = 0
        topTrim = 0
        t = -y
        share = max(0, div(t, l1)) if t <= l1 else 1 + min(1, div(t - l1, l2))
        curShare = share
        i = 0
        while i < len(at) - 2 and share > at[i + 1]:
            i += 1
        r0 = lerp(width[i], width[i + 1], div(share - at[i], at[i + 1] - at[i])) * fill
        if t < 0:
            r0 *= lerp(1, capTaper, smooth(0, cap, -t)) * math.sqrt(max(1e-4, 1 - max(0,
                (-t - cap + 0.03) / 0.03) ** 2)) if truthy(neck) else math.sqrt(max(1e-4, 1 - div(t, cap) ** 2))
        q = clamp(div(t - l1 + round, 2 * round), 0, 1)
        half = -1 if q < 0.5 else 1
        near = smooth(0.02, 0.15, folded) * smooth(3.5 * round, 2 * round, abs(t - l1))
        if q <= 0:
            c.copy(arm.shoulder.position).addScaledVector(d1, t)
        elif q >= 1:
            c.copy(arm.joint.position).addScaledVector(d2, t - l1)
        else:
            c.copy(from_).multiplyScalar((1 - q) * (1 - q)).addScaledVector(arm.joint.position,
                2 * q * (1 - q)).addScaledVector(to, q * q)
            # Knees keep isotropic bump for leg-contact parity; sleeves swell ONLY over the outer elbow point (zero inner ring).
            if other or seat:
                r0 += point * folded * math.sin(PI * q) ** 2
            else:
                out0 = point * folded * math.sin(PI * q) ** 2
        part.copy(still).slerp(bend, q * q * (3 - 2 * q)).multiply(turn)
        if truthy(neck) and t < curSR:
            h = clamp(div(t + curSR, 2 * curSR), 0, 1)
            if h <= 0:
                c.copy(arm.shoulder.position).addScaledVector(d0, t)
            else:
                c.copy(sFrom).multiplyScalar((1 - h) * (1 - h)).addScaledVector(arm.shoulder.position,
                    2 * h * (1 - h)).addScaledVector(sTo, h * h)
            part.copy(tilt).slerp(still, h * h * (3 - 2 * h)).multiply(turn)
            if armFwd > 0.01 and t > -0.055 and t < curSR:
                deltoidFill = 0.0042 * armFwd * math.sin(PI * clamp(div(t + 0.055, curSR + 0.055), 0, 1))
            if armLift > 0.05 and t < 0.045:
                topTrim = 0.0075 * armLift * smooth(0.045, -0.008, t)
        x.set(1, 0, 0).applyQuaternion(part)
        z.set(0, 0, 1).applyQuaternion(part)
        if seat and t <= l1 + 0.06 and seat.ring(c, r0):
            ringOnSeat = True
            xOut = seat.scale[0]
            xIn = seat.scale[1]
        else:
            ringOnSeat = False
            xOut = 1
            xIn = 1

    ringOnSeat = False
    xOut = 1
    xIn = 1
    def radius(sn, cs=undefined, *_):
        r = r0
        if out0 != 0:
            r += out0 * smooth(0.1, 0.9, -w.copy(x).multiplyScalar(sn).addScaledVector(z, cs).dot(crook))
        if deltoidFill != 0:
            r += deltoidFill * smooth(0.05, 0.85, w.copy(x).multiplyScalar(sn).addScaledVector(z, cs).dot(rearDir))
        if topTrim != 0:
            r *= 1 - min(0.22, topTrim / 0.053 * smooth(0.15, 0.90, w.copy(x).multiplyScalar(sn).addScaledVector(z,
                cs).dot(upDir)))
        return r

    def place(r=undefined, sn=undefined, cs=undefined, out=undefined, offset=undefined, inner=undefined, *_):
        if offset is undefined:
            offset = 0
        if inner is undefined:
            inner = False
        sx = xOut if sn * arm.side >= 0 else xIn
        w.copy(x).multiplyScalar(r * sn * sx).addScaledVector(z, r * cs)
        out.copy(c).add(w)
        room = half * w.subVectors(out, arm.joint.position).dot(crease) - (CREASE + 0.001 if offset < 0 else CREASE)
        if room < 0:
            out.addScaledVector(crease, -half * room)
        return seat.lay(out, inner or offset < 0) if ringOnSeat and not (z.y > 0.5 and cs > 0.25) else out

    def drawnWidth(share, *_):
        """Half width as drawn, a pressed leg being wider than a resting one."""
        t = share * l1 if share <= 1 else l1 + (share - 1) * l2
        i = clamp(iround((fieldT0 - t) * fieldInvSpan), 0, fieldCapRow)
        return widthAt(share) * (field.wide[i] if canTouch and ovalReady and field.anyActive else 1)

    def sampleAxis(t, out, *_):
        """Samples curved-axis centre, tangent, unpressed radius, share, and anterior direction at distance `t` from hip."""
        sh = max(0, t * invL1) if t <= l1 else 1 + min(1, (t - l1) * invL2)
        r = widthAt(sh)
        q = clamp(div(t - l1 + round, 2 * round), 0, 1)
        if q <= 0:
            out.cx = sx + t * d1x
            out.cy = sy + t * d1y
            out.cz = sz + t * d1z
            out.tx = d1x
            out.ty = d1y
            out.tz = d1z
        elif q >= 1:
            v = t - l1
            out.cx = jx + v * d2x
            out.cy = jy + v * d2y
            out.cz = jz + v * d2z
            out.tx = d2x
            out.ty = d2y
            out.tz = d2z
        else:
            out.cx = fx + q * (bx1 + q * bx2)
            out.cy = fy + q * (by1 + q * by2)
            out.cz = fz + q * (bz1 + q * bz2)
            sq = math.sin(PI * q)
            r += kneeBump * sq * sq
            vx = bx1 + 2 * q * bx2
            vy = by1 + 2 * q * by2
            vz = bz1 + 2 * q * bz2
            vl = got if truthy(got := math.sqrt(vx * vx + vy * vy + vz * vz)) else 1
            out.tx = vx / vl
            out.ty = vy / vl
            out.tz = vz / vl
        out.r = r
        out.share = sh
        out.antX = antX
        out.antY = antY
        out.antZ = antZ
        return out

    def buildOvalField(heights, capRow, *_):
        """Pass 1: scans unpressed contacts along this leg and computes smoothed area-preserving ovals."""
        nonlocal ovalReady, field, fieldCapRow, fieldT0, fieldInvSpan
        if ovalReady:
            return
        ovalReady = True
        ensureBezier()
        other.ensureBezier()
        count = capRow + 1
        if not field or length(field.t) < count:
            field = createSoftRingField(count)
        fieldCapRow = capRow
        fieldT0 = -heights[0]
        spanT = fieldT0 - -heights[capRow]
        fieldInvSpan = capRow / spanT if spanT > 1e-6 else 0

        for i in irange(count):
            t = -heights[i]
            sampleAxis(t, ptOut)
            rcx, rcy, rcz, rtx, rty, rtz, r, sh = ptOut.cx, ptOut.cy, ptOut.cz, ptOut.tx, ptOut.ty, ptOut.tz, ptOut.r, ptOut.share
            field.t[i] = t
            field.r[i] = r
            field.tx[i] = rtx
            field.ty[i] = rty
            field.tz[i] = rtz

            other.closestAxis(rcx, rcy, rcz, axOut)
            ov = r + axOut.r - axOut.dist
            need = ov + CONTACT_AIR
            invD = 1 / axOut.dist if axOut.dist > 1e-6 else 0
            ux = (axOut.cx - rcx) * invD
            uy = (axOut.cy - rcy) * invD
            uz = (axOut.cz - rcz) * invD
            antOwn = ux * antX + uy * antY + uz * antZ if sh > 1 else 0
            antOth = -(ux * axOut.antX + uy * axOut.antY + uz * axOut.antZ) if axOut.share > 1 else 0
            legTissueAt(sh, antOwn, spA)
            sOwn = legSoftnessAt(sh, antOwn)
            field.soft[i] = sOwn
            field.rawBeta[i] = spA.beta

            if need > 0 and not (sh < 0.20 and axOut.share < 0.20):
                legTissueAt(axOut.share, antOth, spB)
                markLegs(spA, spB, need, r, axOut.r, mwOut)
                splitDepth(spA, spB, Obj(depth=need, radius=mwOut.a0, stopA=spA.stop + TROUSER_EASE,
                    stopB=spB.stop + TROUSER_EASE, out=splitOut))
                sOth = legSoftnessAt(axOut.share, antOth)
                depth = splitOut.a + splitOut.left * (div(sOwn, sOwn + sOth) if sOwn + sOth > 1e-18 else 0)
                field.rawQ[i] = depth / (2 * r) if r > 1e-5 else 0
                field.rawOv[i] = max(0, ov)
                field.rawSpan[i] = mwOut.a + mwOut.hA
                field.rawNx[i] = ux
                field.rawNy[i] = uy
                field.rawNz[i] = uz
            else:
                field.rawQ[i] = 0
                field.rawOv[i] = 0
                field.rawSpan[i] = 0
                field.rawNx[i] = 1
                field.rawNy[i] = 0
                field.rawNz[i] = 0
        solveSoftRings(field, count)

    def evalSurfaceAt(i, r, ox, oy, oz, ownSoft, kMax, lam):
        px = c.x + lam * ox
        py = c.y + lam * oy
        pz = c.z + lam * oz
        penA = ovalPenetration(px, py, pz, c.x, c.y, c.z, r, field.cIn[i], field.cOut[i], field.wide[i], field.nx[i],
            field.ny[i], field.nz[i], field.mx[i], field.my[i], field.mz[i], field.tx[i], field.ty[i], field.tz[i])
        other.ovalQuery(px, py, pz, qOut)
        g2 = softContactPlane(penA, qOut.pen, ownSoft, qOut.soft, CONTACT_AIR)
        return smaxPoly(-penA, g2, kMax * (div(ownSoft, ownSoft + qOut.soft) if ownSoft + qOut.soft > 1e-18
            else 0)) if is_finite(g2) else -penA

    def prepareTouch(heights, capRow, *_):
        nonlocal canTouch, touchReady
        if not other:
            return False
        if not touchReady:
            canTouch = checkCanTouch()
            touchReady = True
            other.setTouch(canTouch)
        if canTouch and heights:
            buildOvalField(heights, capRow)
            other.buildOvalField(heights, capRow)
        return canTouch

    def setTouch(val, *_):
        nonlocal canTouch, touchReady
        canTouch = val

        touchReady = True

    def checkRingTouch(rowIdx, *_):
        nonlocal curRow, lastPressed, ringOval, ringTouch
        curRow = rowIdx
        lastPressed = False
        if not field or rowIdx < 0 or rowIdx > fieldCapRow:
            ringOval = False
            ringTouch = False
            return False
        ringOval = field.qIn[rowIdx] > 1e-5 or abs(field.wide[rowIdx] - 1) > 1e-5
        creasePad = 0.025 * folded if near > 0 else 0
        reach = max(field.wide[rowIdx], 1.15) * r0 + field.filletK[rowIdx] + 0.004 + creasePad
        ringTouch = other.minGap(c.x, c.y, c.z) < reach
        return ringOval or ringTouch

    def placeTouch(r, sn, cs, out, offset=undefined, *_):
        nonlocal lastPressed, lastSn, lastCs, lastOuterLen
        if offset is undefined:
            offset = 0
        if offset < 0 and lastPressed and lastSn == sn and lastCs == cs:
            nextLen = max(lastOuterLen - WALL, 0.4 * lastOuterLen)
            out.copy(c).addScaledVector(lastOuter, nextLen / lastOuterLen if lastOuterLen > 1e-6 else 0)
            room_2 = half * w.subVectors(out, arm.joint.position).dot(crease) - (CREASE + 0.001)
            if room_2 < 0:
                out.addScaledVector(crease, -half * room_2)
            return seat.lay(out, True) if ringOnSeat else out
        i = curRow
        if ringOval and i >= 0 and i <= fieldCapRow:
            dirX = x.x * sn + z.x * cs
            dirY = x.y * sn + z.y * cs
            dirZ = x.z * sn + z.z * cs
            evalOvalPoint(field, i, r, c.x, c.y, c.z, dirX, dirY, dirZ, out)
        else:
            w.copy(x).multiplyScalar(r * sn * (xOut if sn * arm.side >= 0 else xIn)).addScaledVector(z, r * cs)
            out.copy(c).add(w)
        room = half * w.subVectors(out, arm.joint.position).dot(crease) - (CREASE + 0.001 if offset < 0 else CREASE)
        if room < 0:
            out.addScaledVector(crease, -half * room)
        if offset < 0:
            return seat.lay(out, True) if ringOnSeat else out
        if not ringTouch or i < 0 or i > fieldCapRow:
            return seat.lay(out, False) if ringOnSeat else out

        ox = out.x - c.x
        oy = out.y - c.y
        oz = out.z - c.z
        ownLen = math.sqrt(ox * ox + oy * oy + oz * oz)
        if ownLen < 1e-6:
            return out
        antOwn = div(ox * antX + oy * antY + oz * antZ, ownLen) if curShare > 1.0 else 0
        ownSoft = legSoftnessAt(curShare, antOwn)
        kMax = field.filletK[i]

        # Fast exit: outside the contact + rounded border band (no bisection for ~75% of vertices).
        gHi = evalSurfaceAt(i, r, ox, oy, oz, ownSoft, kMax, 1)
        if gHi <= 1e-5:
            lastPressed = False
            return seat.lay(out, False) if ringOnSeat else out
        lo = 0
        hi = 1
        fLo = -r
        fHi = gHi
        for it in range(6):
            m = 0.5 * (lo + hi)
            fm = evalSurfaceAt(i, r, ox, oy, oz, ownSoft, kMax, m)
            if fm > 0:
                hi = m
                fHi = fm
            else:
                lo = m
                fLo = fm
        # One conservative linear interpolation step gives sub-0.1 mm precision in 8 total evaluations.
        lam = clamp(lo + (hi - lo) * div(-fLo, fHi - fLo) * 0.98, lo, hi) if fLo < 0 and fHi > 0 else lo
        out.set(c.x + lam * ox, c.y + lam * oy, c.z + lam * oz)
        roomPost = half * w.subVectors(out, arm.joint.position).dot(crease) - CREASE
        if roomPost < 0:
            out.addScaledVector(crease, -half * roomPost)
        lastPressed = True
        lastSn = sn
        lastCs = cs
        lastOuter.set(out.x - c.x, out.y - c.y, out.z - c.z)
        lastOuterLen = lastOuter.length()
        return seat.lay(out, False) if ringOnSeat else out

    def facing(sn, cs=undefined, out=undefined, *_):
        """In the crook of a bent limb the faces pressed together inside would shade the edge of the fold: there the
        normal of a point is the direction away from the limb. Returns its share, 0 away from the crook.
        """
        if near == 0:
            return 0
        out.copy(x).multiplyScalar(sn).addScaledVector(z, cs)
        return near * smooth(-0.1, 0.3, out.dot(crook))

    def recut(cut, *_):
        """Gives the tube another width along the limb: `at` and `width` as in `LEG`."""
        nonlocal at, width
        at, width = cut.at, cut.width
        updateRadii()
    def meet(tube, *_):
        """Pairs this trouser leg with the other leg so they flatten where they press."""
        nonlocal other
        other = tube
    return Obj(refresh=refresh, section=section, radius=radius, place=place, drawnWidth=drawnWidth, facing=facing,
        recut=recut, meet=meet, closestAxis=closestAxis, sampleAxis=sampleAxis, ovalQuery=ovalQuery, minGap=minGap,
        bounds=bounds, ensureBezier=ensureBezier, buildOvalField=buildOvalField, prepareTouch=prepareTouch,
        setTouch=setTouch, checkRingTouch=checkRingTouch, placeTouch=placeTouch, length=lambda *_: l1 + l2)

def createClothPart(K, figure, surface, opts):
    """Closed cloth over a fixed grid of heights and angles; `cut(u, w)` returns `[height, angle, offset]`."""
    name, material, rows, columns, ring, cut = opts.name, opts.material, opts.rows, opts.columns, opts.ring, opts.cut
    stride = columns + 1
    count = (rows + 1) * stride
    heights = Float64Array(rows + 1)
    sines = Float64Array(count)
    cosines = Float64Array(count)
    offsets = Float64Array(count)
    angles = Float64Array(count)
    positions = Float32Array(count * 6)
    uvs = Float32Array(count * 4)
    for i in irange(0, rows, last=True):
        for j in irange(0, columns, last=True):
            k = i * stride + j
            y, angle, offset = take(cut(div(i, rows), div(j, columns)), 3)
            if offset is undefined:
                offset = 0
            heights[i] = y
            sines[k] = math.sin(angle)
            cosines[k] = math.cos(angle)
            offsets[k] = offset
            angles[k] = angle
            uvs[2 * k] = set_item(uvs, 2 * (k + count), angle * 0.17)
            uvs[2 * k + 1] = set_item(uvs, 2 * (k + count) + 1, y)
    index = []
    def quad(m=undefined, n=undefined, o=undefined, r=undefined, *_):
        return push(index, m, n, o, m, o, r)
    for i in irange(rows):
        for j in irange(columns):
            k = i * stride + j
            quad(k, k + 1, k + stride + 1, k + stride)
            quad(count + k, count + k + stride, count + k + stride + 1, count + k + 1)
    last = rows * stride
    for j in irange(columns):
        quad(j, count + j, count + j + 1, j + 1)
        quad(last + j, last + j + 1, count + last + j + 1, count + last + j)
    # An open front is closed along its two edges, as an open sheet is.
    slit = default(surface.open, None)
    def apart(i, *_):
        return not ring or slit is not None and heights[i] <= slit
    for i in irange(rows):
        if apart(i):
            k = i * stride
            e = k + columns
            quad(k, k + stride, count + k + stride, count + k)
            quad(e, count + e, count + e + stride, e + stride)
    geometry = T.BufferGeometry()
    geometry.setAttribute("position", T.BufferAttribute(positions, 3))
    geometry.setAttribute("uv", T.BufferAttribute(uvs, 2))
    geometry.setIndex(index)
    mesh = K.solid(K.mesh(figure.body, geometry, material))
    mesh.name = name
    assign(mesh.userData, Obj(nxDynamicGeometry=True, nxDynamicVertices=True, nxNoBake=True, nxGarment=True))
    mesh.frustumCulled = False
    v = T.Vector3()
    n = T.Vector3()
    capRow = rows
    for i in irange(0, rows, last=True):
        if heights[i] > 0:
            capRow = max(1, i - 1)
            break
    prevPositions = None
    pressed = False
    stale = True

    def copySeam(row):
        kEnd = row + columns
        positions[3 * kEnd] = positions[3 * row]
        positions[3 * kEnd + 1] = positions[3 * row + 1]
        positions[3 * kEnd + 2] = positions[3 * row + 2]
        iS = 3 * (row + count)
        iE = 3 * (kEnd + count)
        positions[iE] = positions[iS]
        positions[iE + 1] = positions[iS + 1]
        positions[iE + 2] = positions[iS + 2]

    def drapeTouch():
        for i in irange(0, rows, last=True):
            row = i * stride
            surface.section(heights[i])
            if not surface.checkRingTouch(i):
                for j in irange(0, columns, last=True):
                    k = row + j
                    r = surface.radius(sines[k], cosines[k]) + offsets[k]
                    surface.place(r, sines[k], cosines[k], v, offsets[k]).toArray(positions, 3 * k)
                    surface.place(max(r - WALL, 0.4 * r), sines[k], cosines[k], v, offsets[k] - WALL).toArray(positions,
                        3 * (k + count))
                continue
            for j in irange(columns):
                k = row + j
                r = surface.radius(sines[k], cosines[k]) + offsets[k]
                surface.placeTouch(r, sines[k], cosines[k], v, offsets[k]).toArray(positions, 3 * k)
                surface.placeTouch(max(r - WALL, 0.4 * r), sines[k], cosines[k], v,
                    offsets[k] - WALL).toArray(positions, 3 * (k + count))
            copySeam(row)

    def drape(press=undefined, skipNormals=undefined, *_):
        """`press` moves finished points (see `createArmPress`) and returns whether it did; `skipNormals` is for measuring only."""
        nonlocal pressed, stale, prevPositions
        if press is undefined:
            press = None
        if skipNormals is undefined:
            skipNormals = False
        changed = stale
        touched = ring and surface.prepareTouch and surface.prepareTouch(heights, capRow)
        compare = touched or pressed
        if compare:
            if not truthy(prevPositions):
                prevPositions = Float32Array(len(positions))
            prevPositions.set(positions)
        if touched:
            drapeTouch()
        else:
            for i in irange(0, rows, last=True):
                surface.section(heights[i])
                for j in irange(0, columns, last=True):
                    k = i * stride + j
                    r = surface.radius(sines[k], cosines[k]) + offsets[k]
                    surface.place(r, sines[k], cosines[k], v, offsets[k], False, angles[k])
                    o = 3 * k
                    fx = fround(v.x)
                    fy = fround(v.y)
                    fz = fround(v.z)
                    if js_at(positions, o) != fx or js_at(positions, o + 1) != fy or js_at(positions, o + 2) != fz:
                        positions[o] = fx
                        positions[o + 1] = fy
                        positions[o + 2] = fz
                        changed = True
                    surface.place(max(r - WALL, 0.4 * r), sines[k], cosines[k], v, offsets[k] - WALL, True, angles[k])
                    o = 3 * (k + count)
                    fx = fround(v.x)
                    fy = fround(v.y)
                    fz = fround(v.z)
                    if js_at(positions, o) != fx or js_at(positions, o + 1) != fy or js_at(positions, o + 2) != fz:
                        positions[o] = fx
                        positions[o + 1] = fy
                        positions[o + 2] = fz
                        changed = True
        pressed = press is not None and press()
        if compare:
            changed = stale
            i = 0
            while i < len(positions) and not changed:
                changed = js_at(positions, i) != js_at(prevPositions, i)
                i += 1
        elif pressed:
            changed = True
        stale = changed
        if not changed or skipNormals:
            return
        stale = False
        geometry.attributes.position.needsUpdate = True
        updateVertexNormals(geometry)
        if not ring:
            return
        N = geometry.attributes.normal
        i = 0
        while i <= rows and surface.facing:
            surface.section(heights[i])
            for j in irange(0, columns, last=True):
                k = i * stride + j
                share = surface.facing(sines[k], cosines[k], v)
                if share == 0:
                    continue
                n.fromBufferAttribute(N, k).lerp(v, share).normalize()
                N.setXYZ(k, n.x, n.y, n.z)
            i += 1
        for wall in range(2):
            for i in irange(0, rows, last=True):
                if apart(i):
                    continue
                s = wall * count + i * stride
                e = s + columns
                v.set(N.getX(s) + N.getX(e), N.getY(s) + N.getY(e), N.getZ(s) + N.getZ(e)).normalize()
                N.setXYZ(s, v.x, v.y, v.z)
                N.setXYZ(e, v.x, v.y, v.z)

    return Obj(mesh=mesh, drape=drape, press=lambda *_: call(surface.prepareTouch, heights, capRow), rows=rows,
        columns=columns, stride=stride, count=count, ring=ring, heights=heights, angles=angles, positions=positions)

def dressFigure(K, figure, opts):
    """Dresses a figure in continuous cloth and keeps it draped after every `figure.applyPose()`.

    @param {object} K - Atelier instance
    @param {object} figure - Result of `createFigure()`
    @param {object} spec
    @param {object} spec.top - `{ material, hem = -0.10, flare = 0, spare = 0.10, cloth = 'cotton', buttons = null, lapels = null }`. `hem` is
      the length in rig units from the hip joints (negative is lower), `flare` the extra width per unit of length, `spare` the
      share of extra width at the hem that stands in folds, `cloth` a name in the softness table (`material.userData.cloth`
      comes first), `buttons` a material for a buttoned front edge, `lapels` a material for turned-back lapels.
    @param {object} [spec.apron] - `{ material, hem = -0.36, bib = 0.37 }`; `bib: null` gives a waist apron.
    @returns {{ parts: object[], drape: Function, rest: Function, recutLegs: Function }} Also stored as `figure.garments`. `rest(work)` lets a
      planner try many poses without draping the cloth for each of them.
    """
    top, apron = fields(opts, top=undefined, apron=None)
    if not get(top, "material"):
        raise JsTypeError("dressFigure: top.material is required (pass { top: { material } })")
    if apron and not truthy(apron.material):
        raise JsTypeError("dressFigure: apron.material is required when apron is given (pass { apron: { material } })")
    if figure.garments:
        raise Error(f"dressFigure: {text(figure.name)} is already dressed (createFigure() uses one-piece cloth by default; pass garments: 'panels' to createFigure() before calling dressFigure())")
    hem, flare, buttons, lapels, lapelStyle, waistSeam, waistcoat, waistcoatButtons, sash, shirtSleeve, spare = fields(top,
        hem=undefined, flare=0, buttons=None, lapels=None, lapelStyle="notched", waistSeam=False, waistcoat=None,
        waistcoatButtons=None, sash=None, shirtSleeve=False, spare=0.10)
    if hem is undefined:
        hem = GARMENT_CUTS.shirt.hem
    if not (hem <= 0.05 and hem >= -0.60):
        raise RangeError(f"dressFigure: hem {text(hem)} is outside -0.60..0.05")
    legTubes = []
    studHeights = []
    # Buttons end at the hips; a longer coat is open from there, or its hem could not hold a stride. An apron tied over it holds it shut.
    if buttons:
        y = 0.29 if lapels else 0.43
        while y > max(hem + 0.10, -0.05):
            studHeights.append(y)
            y -= 0.105
    open = from_end(studHeights, -1) - 0.02 if len(studHeights) and hem < -0.15 and not apron else None
    seat = createSeatRest(figure)
    defaultLegCut = LEG_NATURAL if figure.proportions == "natural" else LEG
    surface = createBodySurface(figure, seat, Obj(hem=hem, collar=COLLAR_Y, rows=math.ceil((COLLAR_Y - hem) / ROW),
        columns=COLUMNS, flare=flare, spare=spare, open=open, cloth=GARMENT_CUTS.shirt.cloth if nil(got := top.cloth
        if nil(got_2 := get(top.material.userData, "cloth")) else got_2) else got), lambda share=undefined,
        bent=undefined, *_: (max(legTubes[0].drawnWidth(share), from_end(legTubes,
        -1).drawnWidth(share)) if len(legTubes) else defaultLegCut.width[4]) + defaultLegCut.point * bent * smooth(0.25,
        0, abs(share - 1)))
    shell = Regex("\\.(torsoLower|torsoUpper|lapel)$")
    def fn(o, *_):
        if get(o, "isMesh") and shell.test(o.name):
            o.visible = False
    figure.root.traverse(fn)

    parts = []
    def add(suffix=undefined, material=undefined, rows=undefined, columns=undefined, ring=undefined, cut=undefined, *_):
        return push(parts, createClothPart(K, figure, surface, Obj(name=f"{text(figure.name)}.{text(suffix)}",
            material=material, rows=rows, columns=columns, ring=ring, cut=cut)))
    # A buttoned front laps a few millimetres over itself along a narrow placket; a tailored waist seam indents subtly at WAIST_Y.
    def lap(y, angle):
        placket = 0.0045 * (1 - smooth(0.085, 0.115, abs((angle - 2 * PI if angle > PI else angle)
            - 0.02))) if buttons and y < 0.50 else 0
        seam = -0.0024 * math.exp(-((y - WAIST_Y) / 0.012) ** 2) if waistSeam else 0
        return placket + seam
    def fn_2(u=undefined, w=undefined, *_):
        y = lerp(hem, COLLAR_Y, u)
        angle = surface.around(w)
        return [y, angle, lap(y, angle)]
    add("garment", top.material, math.ceil((COLLAR_Y - hem) / ROW), COLUMNS, True, fn_2)
    # Sleeves and trouser legs in one piece, in place of the rig's separate joints and links.
    tubes = []
    sleeveCut = SLEEVE_SHIRT if shirtSleeve else SLEEVE
    for limb in figure.limbs:
        if not same(limb.a.material, limb.b.material):
            continue
        cut = sleeveCut if limb.arm else defaultLegCut
        tube = createTubeSurface(limb, cut, 1 if limb.arm else 0.94 + 0.06 * figure.build, None if limb.arm else seat)
        if not limb.arm:
            legTubes.append(tube)
            if get(figure.footwear, "legCut"):
                tube.recut(figure.footwear.legCut)
        tube.refresh()
        # Keep canonical sleeve length (`tube.length() - 0.012`) aligned with wrist crease (`hand_mesh` starts at -0.016);
        # shirt sleeves close cleanly onto the wrist without a cuff lathe, while coats reveal 11 mm of snug shirt cuff.
        long = tube.length() - (0.012 if limb.arm else 0.004)
        parts.append(createClothPart(K, figure, tube,
            Obj(name=f"{text(figure.name)}.{"sleeve" if limb.arm else "trouser"}", material=limb.a.material, rows=46,
            columns=22 if limb.arm else 26, ring=True, cut=lambda u, w=undefined, *_, long=long, limb=limb,
            cut=cut: [lerp(-long, 0, u / 0.8) if u < 0.8 else cut.cap * ((u - 0.8) / 0.2) if limb.arm else cut.cap
            * math.sin((u - 0.8) / 0.2 * (PI / 2)), lerp(-PI, PI, w)])))
        for piece in [limb.a, limb.b, limb.shoulder, limb.joint]:
            piece.visible = False
        tubes.append(tube)
    if len(legTubes) == 2:
        legTubes[0].meet(legTubes[1])
        legTubes[1].meet(legTubes[0])
    studs = []
    if waistcoat:
        # Tailored dark silk waistcoat V-front nestled inside the coat lapels.
        def fn_3(u=undefined, w=undefined, *_):
            y = lerp(0.285, 0.520, u)
            halfSpan = lerp(0.08, 0.56, u)
            a = lerp(-halfSpan, halfSpan, w)
            return [y, a, 0.0026 + 0.0012 * math.cos((w - 0.5) * PI)]
        add("lapelCloth", waistcoat, 12, 8, False, fn_3)
        wBtnMat = waistcoatButtons or buttons or waistcoat
        for y in [0.34, 0.395, 0.45]:
            stud = K.egg(figure.body, wBtnMat, 0, 0, 0, 0.0062, 0.0062, 0.0032, 10)
            stud.name = f"{text(figure.name)}.button"
            stud.userData.nxNoBake = True
            studs.append(Obj(stud=stud, y=y, offset=0.0052))
    if lapels:
        broad = bool(waistcoat)
        isShawl = lapelStyle == "shawl"
        # Sculpted 3D folded lapels with a crisp inner roll line (`w = 0`), curved cloth belly, and notched step (or smooth shawl).
        for side in [-1, 1]:
            def fn_4(u=undefined, w=undefined, *_, side=side):
                y = lerp(0.25 if isShawl else 0.31, 0.538, u)
                inner = lerp(0.04, 0.54, power(u, 1.1)) if isShawl else lerp(0.055, 0.58, u)
                width = undefined
                if isShawl:
                    width = 0.28 * math.sin(PI * lerp(0.08, 0.88, u))
                else:
                    # Classic notched lapel: rises smoothly to the lapel peak (`u = 0.70`), notches inward at `u = 0.77`, then wraps into the collar fall.
                    peak = 0.37 if broad else 0.29
                    bodyW = peak * power(math.sin(PI * clamp(u / 0.84, 0.04, 0.96)), 0.75)
                    notch = 0.10 * math.exp(-((u - 0.775) / 0.042) ** 2)
                    collarW = 0.21 * smooth(0.79, 0.88, u) * (1 - 0.35 * smooth(0.92, 1.0, u))
                    width = max(0.045, bodyW - notch if u < 0.82 else lerp(bodyW - notch, collarW, smooth(0.80, 0.88,
                        u)))
                # True 3D fold profile: tucked at roll line (`w = 0`), arched belly over the fold (`w ~ 0.35`), settling to tailored outer edge (`w = 1`).
                foldArch = math.sin(PI * power(w, 0.72))
                lift = 0.0030 + 0.0046 * foldArch + 0.0022 * w
                return [y, side * inner + (w if side > 0 else w - 1) * width, lift]
            add("lapelCloth", lapels, 18, 6, False, fn_4)
    if sash:
        # Soft wrapped waist sash belt for `wrappedRobe` (named `.apronTie` so `body_map.js` classifies it cleanly as trunk trim).
        def fn_5(u=undefined, w=undefined, *_):
            y = WAIST_Y - 0.020 + 0.040 * u
            angle = lerp(-PI, PI, w)
            return [y, angle, 0.011 + 0.0025 * math.sin(PI * u)]
        add("apronTie", sash, 2, COLUMNS, True, fn_5)
    for y in studHeights:
        stud = K.egg(figure.body, buttons, 0, 0, 0, 0.0095, 0.0095, 0.0045, 10)
        stud.name = f"{text(figure.name)}.button"
        stud.userData.nxNoBake = True
        studs.append(Obj(stud=stud, y=y, offset=0.0075))
    apronInfo = None
    if apron:
        low = default(apron.hem, -0.36)
        waistOnly = apron.bib is None
        high = WAIST_Y + 0.012 if waistOnly else default(apron.bib, 0.37)
        def half(y, *_):
            return lerp(1.42, 1.62, smooth(low, WAIST_Y, y)) if y <= WAIST_Y or waistOnly else lerp(1.62, 0.60,
                smooth(WAIST_Y, WAIST_Y + 0.115, y))
        apronInfo = Obj(low=low, high=high, half=half)
        # Lift apron and tie over underlying placket, lapels, and covered buttons — tapered with height
        # like `lapLift` so waist aprons have no forward shelf and skirts hang flush where there are no buttons.
        coveredStuds = [s for s in studs if s.y >= low - 0.015 and s.y <= high + 0.015]
        btnMin = coveredStuds[len(coveredStuds) - 1].y if len(coveredStuds) else 0
        btnMax = coveredStuds[0].y if len(coveredStuds) else 0
        btnLoPad = 0.11 if btnMin > -0.10 and btnMin < 0.02 else 0.025
        tieStuds = [s for s in studs if abs(s.y - WAIST_Y) < 0.022]
        def frontLift(y, angle):
            placket = 0.0022 * smooth(hem - 0.02, hem + 0.01, y) * (1 - smooth(0.48, 0.52, y)) * (1 - smooth(0.09, 0.20,
                abs(angle - 0.02))) if buttons else 0
            btn = 0.0135 * smooth(btnMin - btnLoPad - 0.04, btnMin - btnLoPad, y) * (1 - smooth(btnMax + 0.015,
                btnMax + 0.036, y)) * (1 - smooth(0.16, 0.42, abs(angle - 0.02))) if len(coveredStuds) else 0
            lapLift = 0.0075 * smooth(0.27, 0.31, y) * (1 - smooth(0.72, 0.96,
                abs(angle))) if lapels and y > 0.27 else 0
            return max(placket, btn, lapLift)
        def tieLift(y, angle):
            if not len(tieStuds):
                return 0
            aFade = 1 - smooth(0.14, 0.32, abs(angle - 0.02))
            if aFade <= 0:
                return 0
            lift = 0
            for i in range(len(tieStuds)):
                dy = abs(y - tieStuds[i].y)
                if dy < 0.032:
                    lift = max(lift, 0.0110 * (1 - smooth(0.012, 0.032, dy)))
            return lift * aFade
        strapLift = 0.0072 if lapels else 0
        # The bib lies on the garment; from the tape down the apron hangs as a sheet of its own.
        below = math.ceil((WAIST_Y - low) / ROW)
        above = math.ceil((high - WAIST_Y) / ROW)
        def heightAt(i, *_):
            return lerp(low, WAIST_Y, div(i, below)) if i <= below else lerp(WAIST_Y, high, div(i - below, above))
        # The slanting edge of the bib spans the bend of the waist with long faces: it keeps 3 mm more air there.
        def lift(y, angle=undefined):
            return 0.0095 + frontLift(y, angle) + 0.003 * smooth(0.6, 1.2, abs(angle)) * smooth(0.30, 0.22,
                y) * smooth(0.02, 0.10, y)
        def lift_2(i, j=undefined, *_):
            y = heightAt(below - i)
            return lift(y, (j / 14 - 1) * half(y))
        skirt = surface.hangOver(Obj(first=WAIST_Y, count=below, step=div(WAIST_Y - low, below), columns=28, extra=0.03,
            material=default(get(apron.material.userData, "cloth"), "cottonTwill"), angle=lambda i=undefined,
            j=undefined, *_: (j / 14 - 1) * half(heightAt(below - i)), lift=lift_2))
        def cut_2(u, w=undefined, *_):
            y = heightAt(iround(u * (below + above)))
            angle = lerp(-1, 1, w) * half(y)
            return [y, angle, lift(y, angle)]
        parts.append(createClothPart(K, figure, skirt, Obj(name=f"{text(figure.name)}.apron", material=apron.material,
            rows=below + above, columns=28, ring=False, cut=cut_2)))
        def fn_6(u=undefined, w=undefined, *_):
            y = WAIST_Y - 0.012 + 0.024 * u
            angle = lerp(-PI, PI, w)
            return [y, angle, 0.0125 + tieLift(y, angle)]
        add("apronTie", apron.material, 1, COLUMNS, True, fn_6)
        if not waistOnly:
            for side_2 in [-1, 1]:
                add("apronStrap", apron.material, 24, 1, False, lambda u=undefined, w=undefined, *_,
                    side_2=side_2: [lerp(high - 0.012, 0.548, u), side_2 * lerp(0.56, 1.05,
                    u) + (0.09 * w - 0.045) * lerp(1, 1.5, u), 0.013 + strapLift])

    v = T.Vector3()
    sn = math.sin(0.02)
    cs = math.cos(0.02)
    armPress = createArmPress(figure, parts, Obj(hem=hem, apronInfo=apronInfo))
    drapeOrder = []
    for i in range(len(parts)):
        if parts[i].mesh.name.endswith(".trouser"):
            drapeOrder.append(i)
    for i in range(len(parts)):
        if not parts[i].mesh.name.endswith(".trouser"):
            drapeOrder.append(i)

    def drape(*_):
        # Legs first: how wide they press each other is what the cloth over them lies on; both ask the seat.
        seat.find()
        for i in range(len(tubes)):
            tubes[i].refresh()
        for i in range(len(parts)):
            parts[i].press()
        surface.refresh()
        armPress.prepare()
        for i in range(len(drapeOrder)):
            pi = drapeOrder[i]
            parts[pi].drape(armPress.pressFor(pi))
        for i in range(len(studs)):
            surface.section(studs[i].y)
            off = default(studs[i].offset, 0.0075)
            studs[i].stud.position.copy(surface.place(surface.radius(sn, cs) + off, sn, cs, v, off))

    def drapeBody(*_):
        """Trunk, apron and legs as they hang without arms, for measuring; the next `drape()` completes them."""
        seat.find()
        for i in range(len(legTubes)):
            legTubes[i].refresh()
        for i in range(len(parts)):
            parts[i].press()
        surface.refresh()
        for part in parts:
            if not part.mesh.name.endswith(".sleeve"):
                part.drape(None, True)

    resting = False
    applyPose = figure.applyPose
    def applyPoseAndDrape_2(pose, *_):
        result = applyPose(pose)
        if not resting:
            drape()
        return result
    figure.applyPose = applyPoseAndDrape_2

    def rest(work, *_):
        """Runs synchronous `work`, which tries many poses, without draping the cloth for each; it is draped once at the end."""
        nonlocal resting
        if not callable(work):
            raise JsTypeError("garments.rest: work must be a function")
        if get(type(work), "name") == "AsyncFunction":
            raise JsTypeError("garments.rest: work must be synchronous (async callbacks resume after cloth is un-rested)")
        if resting:
            out = work()
            if out and callable(get(out, "then")):
                raise JsTypeError("garments.rest: work must be synchronous and cannot return a Promise")
            return out
        resting = True
        try:
            out = work()
            if out and callable(get(out, "then")):
                raise JsTypeError("garments.rest: work must be synchronous and cannot return a Promise")
            return out
        finally:
            resting = False
            drape()

    def recutLegs(cut, *_):
        """Cuts both trouser legs anew, for boots that are worn over them."""
        for tube in legTubes:
            tube.recut(cut)
        drape()

    garments = Obj(parts=[part.mesh for part in parts], drape=drape, rest=rest, recutLegs=recutLegs,
        drapeBody=drapeBody, armYield=armPress["yield"], pressOf=lambda *_: pressOf(figure))
    define_property(garments, "_legTubes", Obj(value=legTubes, enumerable=False, configurable=False))
    define_property(garments, "resting", Obj(get=lambda *_: resting, enumerable=True, configurable=False))
    for part in parts:
        part.mesh.userData.nxGarments = garments
        part.mesh.userData.nxFigureName = figure.name
    for item in studs:
        stud = item.stud
        stud.userData.nxGarments = garments
        stud.userData.nxFigureName = figure.name
    figure.garments = garments
    drape()
    return figure.garments

def restClothes(figures, work):
    """Runs synchronous `work()` while the continuous cloth of all given figures rests (`garments.rest`, nested),
    returns its result, and drapes each figure once at the end (also if `work()` throws). Accepts a single figure,
    an array/iterable/`Set`, a `Map`, or a `{ name: figure }` map; figures without continuous cloth are left alone.

    `work` must be synchronous (async callbacks and Promises are refused). Do NOT run checks that read drawn
    clothes inside `restClothes()` — including `auditBodies`, `auditOverlaps`, `auditMovingParts`, `auditHair`,
    `auditWornFootwear`, `auditAppearances`, `findHidden`, `auditFrameSpatial`, `auditWorld`, `auditManifolds`,
    `auditTransforms`, `auditMirrors`, `auditSignsSeen`, `auditLooseParts`, `auditConnections`, `auditHandleAccess`,
    `auditClearance`, `auditVertexColors`, `computeSceneSignature`, `auditSeekParity`, and `fingerprintScene`.
    """
    if not callable(work):
        raise JsTypeError("restClothes: work must be a function")
    if get(type(work), "name") == "AsyncFunction":
        raise JsTypeError("restClothes: work must be synchronous (async callbacks resume after cloth is un-rested)")
    raw = [] if not truthy(figures) else [figures] if callable(get(figures,
        "applyPose")) else [*figures.values()] if isinstance(figures, Map) else figures if isinstance(figures,
        list) else [*figures] if is_iterable(figures) else values(figures) if is_object(figures) else []
    list_ = [f for f in raw if callable(get(get(f, "garments"), "rest"))]
    def run(i=undefined):
        if i < len(list_):
            return list_[i].garments.rest(lambda *_: run(i + 1))
        out = work()
        if out and callable(get(out, "then")):
            raise JsTypeError("restClothes: work must be synchronous and cannot return a Promise")
        return out
    return run(0)

def assertClothesDraped(target, checkName="cloth check"):
    """Refuses any figure or garment mesh whose continuous cloth is currently resting (`figure.garments.resting === true`).
    Accepts a figure, an `Object3D` (root, figure root, or individual garment mesh), a director (`{ evaluate, scene }`),
    an array/iterable/`Set`, a `Map`, or a plain `{ name: figure | Object3D | Object3D[] }` map.
    Call from every check that reads drawn clothes so frozen garments are never audited silently.
    """
    if not target:
        return
    restingNames = []
    seenFigures = Set()
    seenObjects = Set()
    def noteResting(label):
        who = label or "unnamed figure"
        if not includes(restingNames, who):
            restingNames.append(who)
    def checkFigure(fig):
        if not fig or not is_object(fig) or seenFigures.has(fig):
            return
        seenFigures.add(fig)
        if get(fig.garments, "resting") is True:
            noteResting(fig.name)
    def visit(item, *_):
        if not truthy(item) or not is_object(item):
            return
        if seenObjects.has(item):
            return
        seenObjects.add(item)
        if callable(get(item, "applyPose")) or get(item, "garments"):
            checkFigure(item)
            return
        if callable(get(item, "traverse")):
            def fn(o, *_):
                if get(o.userData, "figure"):
                    checkFigure(o.userData.figure)
                elif get(get(o.userData, "nxGarments"), "resting") is True:
                    noteResting(o.userData.nxFigureName or o.name)
            item.traverse(fn)
            return
        if isinstance(item, Map):
            for v in item.values():
                visit(v)
            return
        if isinstance(item, list) or is_iterable(item):
            for v in item:
                visit(v)
            return
        if callable(get(item, "evaluate")) and get(item, "scene"):
            visit(get(item, "scene"))
            if isinstance(get(item, "worlds"), list):
                for w in get(item, "worlds"):
                    if get(w, "root"):
                        visit(w.root)
            return
        for v in values(item):
            visit(v)
    visit(target)
    if len(restingNames) > 0:
        raise Error(f"{checkName}: clothes of {join(restingNames, ", ")} are resting (frozen inside restClothes() / garments.rest()). "
            + "Run checks that read drawn clothes outside restClothes() so garments drape for each pose.")

ARM_AIR = 0.0009  # 0.9 mm air left between pressed cloth and hanging arm or hand
ARM_MAX_PRESS = 0.030  # at most 30 mm in real metres at 1.768 m (never > 30 mm at any scale)
ARM_FEATHER = 0.026  # C1 lateral fade width so cloth returns smoothly with zero pop
ARM_DEEP_FADE = 0.065  # C1 deep fade width past cap+rAir (peak release slope < 0.70)
HAND_PALM_SPOTS = freeze_data([[0, -0.004, 0.032, 0.017], [0, -0.004, 0.060, 0.017], [0.024, -0.004, 0.062, 0.014],
    [-0.024, -0.004, 0.056, 0.014], [0.022, -0.007, 0.026, 0.015], [-0.025, -0.003, 0.026, 0.015], [0, 0.005, 0.068,
    0.014]])
HAND_DIGIT_BALLS = freeze_data([2, 5, 8, 11, 15])
_hsMat = T.Matrix4()
_hsVec = T.Vector3()

def handSpheresOf(figure, hand, invSpace, out, offset=0, rScale=undefined, mittR=0.009):
    """Samples spheres `[x, y, z, r]` covering `figure.hands[hand]` into `out` from slot `offset`. Zero GC."""
    if rScale is undefined:
        rScale = 1
    rig = get(figure.hands, hand)
    if not rig:
        return offset
    effRScale = rScale * (get(get(rig.root, "scale"), "x") or 1)
    k = offset
    maxSlots = i32(length(out)) >> 2
    if get(rig.frame, "balls"):
        m = (_hsMat.multiplyMatrices(invSpace, rig.root.matrixWorld) if invSpace else rig.root.matrixWorld).elements
        m0 = m[0]
        m1 = m[1]
        m2 = m[2]
        m4 = m[4]
        m5 = m[5]
        m6 = m[6]
        m8 = m[8]
        m9 = m[9]
        m10 = m[10]
        m12 = m[12]
        m13 = m[13]
        m14 = m[14]
        mirror = -rig.side
        B = rig.frame.balls
        for d in range(5):
            ki = 0
            while ki < len(HAND_DIGIT_BALLS) and k < maxSlots:
                bo = 4 * (16 * d + HAND_DIGIT_BALLS[ki])
                bx = mirror * B[bo]
                by = B[bo + 1]
                bz = B[bo + 2]
                o = ((k := k + 1) - 1) * 4
                out[o] = m0 * bx + m4 * by + m8 * bz + m12
                out[o + 1] = m1 * bx + m5 * by + m9 * bz + m13
                out[o + 2] = m2 * bx + m6 * by + m10 * bz + m14
                out[o + 3] = B[bo + 3] * effRScale
                ki += 1
        i = 0
        while i < len(HAND_PALM_SPOTS) and k < maxSlots:
            sp = HAND_PALM_SPOTS[i]
            bx = mirror * sp[0]
            by = sp[1]
            bz = sp[2]
            o = ((k := k + 1) - 1) * 4
            out[o] = m0 * bx + m4 * by + m8 * bz + m12
            out[o + 1] = m1 * bx + m5 * by + m9 * bz + m13
            out[o + 2] = m2 * bx + m6 * by + m10 * bz + m14
            out[o + 3] = sp[3] * effRScale
            i += 1
    elif rig.mitt:
        matM = _hsMat.multiplyMatrices(invSpace, rig.mitt.matrixWorld) if invSpace else rig.mitt.matrixWorld
        pos = rig.mitt.geometry.attributes.position
        step = max(1, math.floor(pos.count / 12))
        lim = min(maxSlots, offset + 26)
        i = 0
        while i < pos.count and k < lim:
            _hsVec.fromBufferAttribute(pos, i).applyMatrix4(matM)
            o = ((k := k + 1) - 1) * 4
            out[o] = _hsVec.x
            out[o + 1] = _hsVec.y
            out[o + 2] = _hsVec.z
            out[o + 3] = mittR * effRScale
            i += step
        if k < maxSlots:
            _hsVec.fromBufferAttribute(pos, pos.count - 1).applyMatrix4(matM)
            o = ((k := k + 1) - 1) * 4
            out[o] = _hsVec.x
            out[o + 1] = _hsVec.y
            out[o + 2] = _hsVec.z
            out[o + 3] = (mittR + 0.002) * effRScale
        matT = _hsMat.multiplyMatrices(invSpace, rig.thumb.matrixWorld) if invSpace else rig.thumb.matrixWorld
        ti = 0
        while ti < 2 and k < maxSlots:
            _hsVec.set(0, 0, 0.048 if ti else 0.025).applyMatrix4(matT)
            o = ((k := k + 1) - 1) * 4
            out[o] = _hsVec.x
            out[o + 1] = _hsVec.y
            out[o + 2] = _hsVec.z
            out[o + 3] = 0.010 * effRScale
            ti += 1
    return k

def sleeveWidthAt(share):
    return tubeWidthAt(SLEEVE, share)

def len3(x, y, z):
    return math.sqrt(x * x + y * y + z * z)
_ray = Float64Array(12)  # [0..2] V, [3..5] u, [6] cap, [7] air, [8..10] S, [11] rAir (zero-GC scratch)

def rayExitSphere():
    """C1-smooth inward setback `t ∈ [0, cap]` along `V - t*u` to clear sphere `_ray[8..11]` with bounded slope. Zero GC."""
    vx = _ray[0]
    vy = _ray[1]
    vz = _ray[2]
    ux = _ray[3]
    uy = _ray[4]
    uz = _ray[5]
    cap = _ray[6]
    dx = vx - _ray[8]
    dy = vy - _ray[9]
    dz = vz - _ray[10]
    rAir = _ray[11]
    tProj = dx * ux + dy * uy + dz * uz
    deepStart = cap + rAir
    deepEnd = deepStart + ARM_DEEP_FADE
    if tProj <= -rAir or tProj >= deepEnd:
        return 0
    perpSq = max(0, dx * dx + dy * dy + dz * dz - tProj * tProj)
    p0 = 0.80 * rAir
    p1 = max(1.70 * rAir, rAir + ARM_FEATHER)
    if perpSq >= p1 * p1:
        return 0
    perp = math.sqrt(perpSq)
    h = undefined
    if perp <= p0:
        h = math.sqrt(rAir * rAir - perpSq)
    else:
        q = div(p1 - perp, p1 - p0)
        h = 0.60 * rAir * q * q
    tExit = tProj + h if tProj <= 0 else tProj * smooth(p1, rAir, perp) + h
    if tExit <= 0:
        return 0
    if tExit > cap:
        tExit = cap
    return tExit * smooth(deepEnd, deepStart, tProj) if tProj > deepStart else tExit

def rayExitCapsule(caps, o):
    """C1-smooth inward setback `t ∈ [0, cap]` along `V - t*u` to clear tapered capsule `caps[o..o+7]`. Zero GC."""
    vx = _ray[0]
    vy = _ray[1]
    vz = _ray[2]
    ux = _ray[3]
    uy = _ray[4]
    uz = _ray[5]
    cap = _ray[6]
    air = _ray[7]
    ax = caps[o]
    ay = js_at(caps, o + 1)
    az = js_at(caps, o + 2)
    bx = js_at(caps, o + 3)
    by = js_at(caps, o + 4)
    bz = js_at(caps, o + 5)
    rA = js_at(caps, o + 6)
    rB = js_at(caps, o + 7)
    ex = bx - ax
    ey = by - ay
    ez = bz - az
    a = ex * ex + ey * ey + ez * ez
    if a <= 1e-12:
        _ray[8] = ax
        _ray[9] = ay
        _ray[10] = az
        _ray[11] = (rA if rA > rB else rB) + air
        return rayExitSphere()
    rx = ax - vx
    ry = ay - vy
    rz = az - vz
    b = -(ex * ux + ey * uy + ez * uz)
    c = ex * rx + ey * ry + ez * rz
    f = -(ux * rx + uy * ry + uz * rz)
    denom = a - b * b
    dr = rB - rA
    q0 = clamp(div(-c, a), 0, 1)
    q1 = clamp(div(b * cap - c, a), 0, 1)
    _ray[8] = ax + ex * q0
    _ray[9] = ay + ey * q0
    _ray[10] = az + ez * q0
    _ray[11] = rA + dr * q0 + air
    best = rayExitSphere()
    if q1 != q0:
        _ray[8] = ax + ex * q1
        _ray[9] = ay + ey * q1
        _ray[10] = az + ez * q1
        _ray[11] = rA + dr * q1 + air
        d1 = rayExitSphere()
        if d1 > best:
            best = d1
    tMax = cap + (rA if rA > rB else rB) + air + ARM_DEEP_FADE
    q = clamp((b * f - c) / denom, 0, 1) if denom > 1e-8 * a else q0
    t = b * q + f
    if t < 0:
        q = q0
    elif t > tMax:
        q = clamp(div(b * tMax - c, a), 0, 1)
    if q != q0 and q != q1:
        _ray[8] = ax + ex * q
        _ray[9] = ay + ey * q
        _ray[10] = az + ez * q
        _ray[11] = rA + dr * q + air
        dq = rayExitSphere()
        if dq > best:
            best = dq
    return best

def createArmPress(figure, parts, opts):
    """Soft cloth yield for hanging arms and hands against one-piece trunk, coat, skirt, apron and trouser legs.
    It only reads finished points and moves them inward, from one call in `createClothPart`'s `drape()` before the
    normals, by at most 30 mm in real metres at every height and scale.
    """
    hem, apronInfo = opts.hem, opts.apronInfo
    invBody = T.Matrix4()
    v, d1, d2, hipsPos, kneeMean = take([T.Vector3() for _ in range(5)], 5)
    fill = 0.94 + 0.06 * figure.build
    # Each arm packs 5 AABBs into `box[30]`: [0..5] arm, [6..11] hand, [12..17] combined, [18..23] rough upper, [24..29] rough lower+hand.
    arms = [Obj(active=False, ready=False, handReady=False, lapSettled=False, maxPress=0, lower=1,
        caps=Float64Array(40), handSpheres=Float64Array(128), handCount=0, box=Float64Array(30), idx=0) for _ in [0, 1]]
    arms[1].idx = 1
    thighSeg = Float64Array(12)
    legBendW = Float64Array(2)
    legsReady = False
    yieldRecord = Obj(max=0, parts=Obj())
    effScale = figure.scale
    maxPressRig = min(ARM_MAX_PRESS, ARM_MAX_PRESS / max(1e-6, effScale))

    pressCbs = [None] * len(parts)
    garmentEntry = None
    legIdx = 0
    trouserEntries = []

    def pressTarget(st):
        st.hasCenters = False
        a0 = arms[0]
        a1 = arms[1]
        if not truthy(a0.active) and not truthy(a1.active):
            return 0
        qPad = 0.022
        quadCheckArms = not st.ring
        vPad = qPad if quadCheckArms else 0
        r0 = False
        r1 = False
        a0Ok = not (st.legIndex >= 0 and a0.lapSettled) if truthy(a0.active) else a0.active
        a1Ok = not (st.legIndex >= 0 and a1.lapSettled) if truthy(a1.active) else a1.active
        if not a0Ok and not a1Ok:
            return 0
        measure(st)
        r0 = a0Ok and (boxHit(st.box, 0, a0.box, 18, vPad) or boxHit(st.box, 0, a0.box, 24, qPad))
        r1 = a1Ok and (boxHit(st.box, 0, a1.box, 18, vPad) or boxHit(st.box, 0, a1.box, 24, qPad))
        if not r0 and not r1:
            return 0

        rows, columns, stride, count, ring, isGarment, isLongSkirt, hasLongHem, need, indent, tmp, centers, heights, angles, positions, rowBox = st.rows, st.columns, st.stride, st.count, st.ring, st.isGarment, st.isLongSkirt, st.hasLongHem, st.need, st.indent, st.tmp, st.centers, st.heights, st.angles, st.positions, st.rowBox
        topLock = rows - 2 if isGarment else rows
        hasApronMask = isGarment and apronInfo is not None
        # Per-row rough reject BEFORE building arm capsules/hand spheres so clear diagonal arms exit in microseconds.
        h0 = False
        h1 = False
        hh0 = False
        hh1 = False
        i = 0
        while i <= topLock and (r0 and not hh0 or r1 and not hh1):
            ro = 6 * i
            if r0:
                if not h0 and boxHit(rowBox, ro, a0.box, 18, vPad):
                    h0 = True
                if not hh0 and boxHit(rowBox, ro, a0.box, 24, qPad):
                    h0 = True
                    hh0 = True
            if r1:
                if not h1 and boxHit(rowBox, ro, a1.box, 18, vPad):
                    h1 = True
                if not hh1 and boxHit(rowBox, ro, a1.box, 24, qPad):
                    h1 = True
                    hh1 = True
            i += 1
        if not h0 and not h1:
            return 0
        if h0:
            ensureArm(a0, hh0)
        if h1:
            ensureArm(a1, hh1)
        minY = min(a0.box[13] if h0 else math.inf, a1.box[13] if h1 else math.inf)
        maxY = max(a0.box[16] if h0 else -math.inf, a1.box[16] if h1 else -math.inf)
        anyHit = False
        needCleared = False
        quadFirst = rows + 1
        quadLast = -1

        for i in irange(0, topLock, last=True):
            ro = 6 * i
            if rowBox[ro + 4] < minY - qPad or rowBox[ro + 1] > maxY + qPad:
                continue
            rH0 = h0 and a0.handCount > 0 and boxHit(rowBox, ro, a0.box, 6, qPad)
            rH1 = h1 and a1.handCount > 0 and boxHit(rowBox, ro, a1.box, 6, qPad)
            rN0 = rH0 or h0 and boxHit(rowBox, ro, a0.box, 0, vPad)
            rN1 = rH1 or h1 and boxHit(rowBox, ro, a1.box, 0, vPad)
            if not rN0 and not rN1:
                continue
            if not needCleared:
                js_fill(need, 0)
                needCleared = True
            if quadCheckArms or rH0 or rH1:
                if i < quadFirst:
                    quadFirst = i
                if i > quadLast:
                    quadLast = i

            rowOff = i * stride

            rowCenter(st, i, v)
            cx = v.x
            cy = v.y
            cz = v.z
            centers[3 * i] = cx
            centers[3 * i + 1] = cy
            centers[3 * i + 2] = cz
            jEnd = columns - 1 if ring else columns
            for j in irange(0, jEnd, last=True):
                k = rowOff + j
                o = 3 * k
                vx = positions[o]
                vy = positions[o + 1]
                vz = positions[o + 2]
                in0 = rN0 and vx >= a0.box[12] and vx <= a0.box[15] and vy >= a0.box[13] and vy <= a0.box[16] and vz >= a0.box[14] and vz <= a0.box[17]
                in1 = rN1 and vx >= a1.box[12] and vx <= a1.box[15] and vy >= a1.box[13] and vy <= a1.box[16] and vz >= a1.box[14] and vz <= a1.box[17]
                if not in0 and not in1:
                    continue
                ux = vx - cx
                uy = vy - cy
                uz = vz - cz
                radLen = len3(ux, uy, uz)
                if radLen < 1e-4:
                    continue
                ux = div(ux, radLen)
                uy = div(uy, radLen)
                uz = div(uz, radLen)
                _ray[0] = vx
                _ray[1] = vy
                _ray[2] = vz
                _ray[3] = ux
                _ray[4] = uy
                _ray[5] = uz
                _ray[7] = 0.0085 if hasApronMask and heights[i] >= apronInfo.low - 0.02 and heights[i] <= apronInfo.high + 0.03 and abs(angles[k]) <= apronInfo.half(heights[i]) + 0.35 else ARM_AIR + TROUSER_GAP + 0.002 if st.legIndex >= 0 and heights[i] >= coverHem - 0.04 else ARM_AIR
                best = 0
                for ai in range(2):
                    if not (in0 if ai == 0 else in1):
                        continue
                    a = arms[ai]
                    _ray[6] = a.maxPress if a.maxPress < 0.45 * radLen else 0.45 * radLen
                    if (isLongSkirt or hasApronMask and hem < -0.08) and heights[i] < -0.04:
                        thighRoom(0.084 if hasApronMask else 0.078, -0.02)
                    d = solveSetback(a)
                    if d > best:
                        best = d
                if best > 0:
                    need[k] = best
                    anyHit = True
            if ring:
                need[rowOff + columns] = need[rowOff]

        # Closest-point-on-quad check for hand spheres (and arms on open sheets) so narrow fingers never slip between corners.
        if quadFirst <= quadLast:
            rLo = max(0, quadFirst - 1)
            rHi = min(topLock - 1, quadLast)
            rowCenter(st, rLo, v)
            centers[3 * rLo] = v.x
            centers[3 * rLo + 1] = v.y
            centers[3 * rLo + 2] = v.z
            rTop = rHi + 1
            rowCenter(st, rTop, v)
            centers[3 * rTop] = v.x
            centers[3 * rTop + 1] = v.y
            centers[3 * rTop + 2] = v.z
            for i in irange(rLo, rHi, last=True):
                row0 = i * stride
                row1 = (i + 1) * stride
                cx = 0.5 * (centers[3 * i] + centers[3 * (i + 1)])
                cy = 0.5 * (centers[3 * i + 1] + centers[3 * (i + 1) + 1])
                cz = 0.5 * (centers[3 * i + 2] + centers[3 * (i + 1) + 2])
                for j in irange(columns):
                    k00 = row0 + j
                    k01 = k00 + 1
                    k10 = row1 + j
                    k11 = k10 + 1
                    x00 = positions[3 * k00]
                    y00 = positions[3 * k00 + 1]
                    z00 = positions[3 * k00 + 2]
                    x01 = positions[3 * k01]
                    y01 = positions[3 * k01 + 1]
                    z01 = positions[3 * k01 + 2]
                    x10 = positions[3 * k10]
                    y10 = positions[3 * k10 + 1]
                    z10 = positions[3 * k10 + 2]
                    x11 = positions[3 * k11]
                    y11 = positions[3 * k11 + 1]
                    z11 = positions[3 * k11 + 2]
                    mx = 0.25 * (x00 + x01 + x10 + x11)
                    my = 0.25 * (y00 + y01 + y10 + y11)
                    mz = 0.25 * (z00 + z01 + z10 + z11)
                    best = 0
                    e1x = 0.5 * (x01 - x00 + x11 - x10)
                    e1y = 0.5 * (y01 - y00 + y11 - y10)
                    e1z = 0.5 * (z01 - z00 + z11 - z10)
                    e2x = 0.5 * (x10 - x00 + x11 - x01)
                    e2y = 0.5 * (y10 - y00 + y11 - y01)
                    e2z = 0.5 * (z10 - z00 + z11 - z01)
                    invE1 = 0
                    invE2 = 0
                    ux = 0
                    uy = 0
                    uz = 0
                    radLen = 0
                    for ai in range(2):
                        if not (h0 if ai == 0 else h1):
                            continue
                        a = arms[ai]
                        b = a.box
                        doH = a.handCount > 0 and mx + qPad >= b[6] and mx - qPad <= b[9] and my + qPad >= b[7] and my - qPad <= b[10] and mz + qPad >= b[8] and mz - qPad <= b[11]
                        doA = quadCheckArms and mx + qPad >= b[0] and mx - qPad <= b[3] and my + qPad >= b[1] and my - qPad <= b[4] and mz + qPad >= b[2] and mz - qPad <= b[5]
                        if not doH and not doA:
                            continue
                        if radLen == 0:
                            ux = mx - cx
                            uy = my - cy
                            uz = mz - cz
                            radLen = len3(ux, uy, uz)
                            if radLen < 1e-4:
                                break
                            ux = div(ux, radLen)
                            uy = div(uy, radLen)
                            uz = div(uz, radLen)
                            invE1 = 1 / max(1e-8, e1x * e1x + e1y * e1y + e1z * e1z)
                            invE2 = 1 / max(1e-8, e2x * e2x + e2y * e2y + e2z * e2z)
                        _ray[0] = mx
                        _ray[1] = my
                        _ray[2] = mz
                        _ray[3] = ux
                        _ray[4] = uy
                        _ray[5] = uz
                        _ray[6] = a.maxPress if a.maxPress < 0.45 * radLen else 0.45 * radLen
                        _ray[7] = ARM_AIR
                        if (isLongSkirt or hasApronMask and hem < -0.08) and heights[i] < -0.04:
                            thighRoom(0.084 if hasApronMask else 0.078, -0.02)
                        cap = _ray[6]
                        if cap <= best:
                            continue
                        if doH:
                            hs = a.handSpheres
                            for sIdx in irange(a.handCount):
                                so = sIdx * 4
                                sx = hs[so]
                                sy = hs[so + 1]
                                sz = hs[so + 2]
                                dmx = sx - mx
                                dmy = sy - my
                                dmz = sz - mz
                                f1 = clamp((dmx * e1x + dmy * e1y + dmz * e1z) * invE1, -0.5, 0.5)
                                f2 = clamp((dmx * e2x + dmy * e2y + dmz * e2z) * invE2, -0.5, 0.5)
                                _ray[0] = mx + f1 * e1x + f2 * e2x
                                _ray[1] = my + f1 * e1y + f2 * e2y
                                _ray[2] = mz + f1 * e1z + f2 * e2z
                                _ray[8] = sx
                                _ray[9] = sy
                                _ray[10] = sz
                                _ray[11] = hs[so + 3] + ARM_AIR
                                d = rayExitSphere() * a.lower
                                if d > best:
                                    best = d
                                    if best >= cap:
                                        break
                        if doA and best < cap:
                            _ray[0] = mx
                            _ray[1] = my
                            _ray[2] = mz
                            d = solveSetback(a)
                            if d > best:
                                best = d
                    if best > 0:
                        if best > need[k00]:
                            need[k00] = best
                        if best > need[k01]:
                            need[k01] = best
                        if best > need[k10]:
                            need[k10] = best
                        if best > need[k11]:
                            need[k11] = best
                        anyHit = True
                if ring:
                    need[row0] = set_item(need, row0 + columns, max(need[row0], need[row0 + columns]))
                    need[row1] = set_item(need, row1 + columns, max(need[row1], need[row1 + columns]))
        if not anyHit:
            return 0

        for i in irange(0, topLock, last=True):
            rowCenter(st, i, v)

            centers[3 * i] = v.x

            centers[3 * i + 1] = v.y

            centers[3 * i + 2] = v.z
        st.hasCenters = True

        isTrouser = st.legIndex >= 0
        indent.set(need)
        for pass_ in range(2):
            tmp.set(indent)
            for i in irange(0, topLock, last=True):
                rowOff = i * stride
                for j in irange(0, columns, last=True):
                    k = rowOff + j
                    m = indent[k]
                    if i > 0:
                        m = max(m, js_at(indent, k - stride) * 0.76)
                    if i < topLock:
                        m = max(m, indent[k + stride] * 0.76)
                    jl = j - 1 if j > 0 else columns - 1 if ring else -1
                    jr = j + 1 if j < columns else 1 if ring else -1
                    if jl >= 0:
                        m = max(m, indent[rowOff + jl] * 0.62)
                    if jr >= 0:
                        m = max(m, indent[rowOff + jr] * 0.62)
                    tmp[k] = m
                if ring:
                    tmp[rowOff + columns] = tmp[rowOff]
            indent.set(tmp)

        if hasLongHem:
            carry = 0.97 * 0.5 * (legBendW[0] + legBendW[1])
            if carry > 1e-4:
                i = topLock - 1
                while i >= 0:
                    rowOff = i * stride
                    aboveOff = (i + 1) * stride
                    for j in irange(0, columns, last=True):
                        indent[rowOff + j] = max(indent[rowOff + j], indent[aboveOff + j] * carry)
                    if ring:
                        indent[rowOff + columns] = indent[rowOff]
                    i -= 1
        if isTrouser:
            kneeCut = math.floor(rows * 0.54)
            kneeFade = 6
            for i in irange(max(1, kneeCut), topLock, last=True):
                rowOff = i * stride
                belowOff = (i - 1) * stride
                for j in irange(0, columns, last=True):
                    indent[rowOff + j] = max(indent[rowOff + j], indent[belowOff + j] * 0.86)
                indent[rowOff + columns] = indent[rowOff]
            i = topLock - 1
            while i >= kneeCut:
                rowOff = i * stride
                aboveOff = (i + 1) * stride
                fade = (i - kneeCut) / kneeFade if i < kneeCut + kneeFade else 1
                for j in irange(0, columns, last=True):
                    indent[rowOff + j] = max(indent[rowOff + j], indent[aboveOff + j] * 0.86 * fade)
                indent[rowOff + columns] = indent[rowOff]
                i -= 1

        # Apply smooth thigh clearance BEFORE smoothing so walking coat flanks never develop a hard ridge.
        if isLongSkirt or hasApronMask:
            for i in irange(0, topLock, last=True):
                if heights[i] >= -0.04:
                    continue
                rowOff = i * stride
                cx = centers[3 * i]
                cy = centers[3 * i + 1]
                cz = centers[3 * i + 2]
                for j in irange(0, columns, last=True):
                    k = rowOff + j
                    d = indent[k]
                    if d <= need[k] + 1e-6:
                        continue
                    o = 3 * k
                    vx = positions[o] - cx
                    vy = positions[o + 1] - cy
                    vz = positions[o + 2] - cz
                    r = len3(vx, vy, vz)
                    if r < 1e-4:
                        continue
                    _ray[0] = positions[o]
                    _ray[1] = positions[o + 1]
                    _ray[2] = positions[o + 2]
                    _ray[3] = div(vx, r)
                    _ray[4] = div(vy, r)
                    _ray[5] = div(vz, r)
                    _ray[6] = d
                    safe = thighRoom(0.098, -0.10)
                    indent[k] = safe if safe > need[k] else need[k]
                if ring:
                    indent[rowOff + columns] = indent[rowOff]

        # Keep outer garment and apron outside the drawn trousers (including hip cap and crossed-thigh spread)
        # before AND during smoothing so arm press never pushes cloth behind a trouser leg.
        clampTrousers = (isGarment or get(st, "isApron")) and len(trouserEntries) > 0
        safeCap = st.safe
        if clampTrousers:
            for ti in range(len(trouserEntries)):
                if not truthy(trouserEntries[ti].measured):
                    measure(trouserEntries[ti])
            js_fill(safeCap, -1)
            trMinX = math.inf
            trMinY = math.inf
            trMinZ = math.inf
            trMaxX = -math.inf
            trMaxY = -math.inf
            trMaxZ = -math.inf
            for ti in range(len(trouserEntries)):
                tb = trouserEntries[ti].box
                if tb[0] < trMinX:
                    trMinX = tb[0]
                if tb[1] < trMinY:
                    trMinY = tb[1]
                if tb[2] < trMinZ:
                    trMinZ = tb[2]
                if tb[3] > trMaxX:
                    trMaxX = tb[3]
                if tb[4] > trMaxY:
                    trMaxY = tb[4]
                if tb[5] > trMaxZ:
                    trMaxZ = tb[5]
            trPad = maxPressRig + TROUSER_SEARCH
            for i in irange(0, topLock, last=True):
                ro = 6 * i
                if rowBox[ro + 3] < trMinX - trPad or rowBox[ro] > trMaxX + trPad or rowBox[ro
                        + 4] < trMinY - trPad or rowBox[ro + 1] > trMaxY + trPad or rowBox[ro
                        + 5] < trMinZ - trPad or rowBox[ro + 2] > trMaxZ + trPad:
                    continue
                rowOff = i * stride
                cx = centers[3 * i]
                cy = centers[3 * i + 1]
                cz = centers[3 * i + 2]
                jEnd = columns - 1 if ring else columns
                for j in irange(0, jEnd, last=True):
                    k = rowOff + j
                    if indent[k] <= 1e-6:
                        continue
                    o = 3 * k
                    vx = positions[o] - cx
                    vy = positions[o + 1] - cy
                    vz = positions[o + 2] - cz
                    r = len3(vx, vy, vz)
                    if r < 1e-4:
                        continue
                    lim = maxIndentClearOfTrousers(positions[o], positions[o + 1], positions[o + 2], div(vx, r), div(vy,
                        r), div(vz, r), maxPressRig)
                    safeCap[k] = lim
                    if need[k] > lim:
                        need[k] = lim
                    if indent[k] > lim:
                        indent[k] = lim
                if ring:
                    safeCap[rowOff + columns] = safeCap[rowOff]
                    need[rowOff + columns] = need[rowOff]
                    indent[rowOff + columns] = indent[rowOff]

        smoothPasses = 6 if isTrouser or isLongSkirt else 4
        for pass_ in range(smoothPasses):
            tmp.set(indent)
            for i in irange(0, topLock, last=True):
                rowOff = i * stride
                for j in irange(0, columns, last=True):
                    k = rowOff + j
                    sum = 2 * indent[k]
                    wt = 2
                    vW = 2 if isTrouser or isLongSkirt else 1
                    if i > 0:
                        sum += vW * js_at(indent, k - stride)
                        wt += vW
                    if i < topLock:
                        sum += vW * indent[k + stride]
                        wt += vW
                    jl = j - 1 if j > 0 else columns - 1 if ring else -1
                    jr = j + 1 if j < columns else 1 if ring else -1
                    if jl >= 0:
                        sum += indent[rowOff + jl]
                        wt += 1
                    if jr >= 0:
                        sum += indent[rowOff + jr]
                        wt += 1
                    sm = div(sum, wt)
                    cap = safeCap[k] if clampTrousers and safeCap[k] >= 0 else maxPressRig
                    tmp[k] = min(cap, sm if sm > need[k] else need[k])
                if ring:
                    tmp[rowOff + columns] = tmp[rowOff]
            indent.set(tmp)

        # Check any neighbour vertex that first received smoothed indent near a trouser.
        if clampTrousers:
            for i in irange(0, topLock, last=True):
                rowOff = i * stride
                cx = centers[3 * i]
                cy = centers[3 * i + 1]
                cz = centers[3 * i + 2]
                jEnd = columns - 1 if ring else columns
                for j in irange(0, jEnd, last=True):
                    k = rowOff + j
                    d = indent[k]
                    if d <= 1e-6 or safeCap[k] >= 0:
                        continue
                    o = 3 * k
                    vx = positions[o] - cx
                    vy = positions[o + 1] - cy
                    vz = positions[o + 2] - cz
                    r = len3(vx, vy, vz)
                    if r < 1e-4:
                        continue
                    lim = maxIndentClearOfTrousers(positions[o], positions[o + 1], positions[o + 2], div(vx, r), div(vy,
                        r), div(vz, r), d)
                    if lim < indent[k]:
                        indent[k] = lim
                if ring:
                    indent[rowOff + columns] = indent[rowOff]

        # An apron gives way only as far as there is room to the garment under it, which has been pressed already.
        if get(st, "isApron") and garmentEntry:
            gh, gp, gRows, gCols, gStride = garmentEntry.heights, garmentEntry.positions, garmentEntry.rows, garmentEntry.columns, garmentEntry.stride
            gSpan = max(1e-6, gh[gRows] - gh[0])
            for i in irange(0, topLock, last=True):
                if heights[i] < gh[0] - 0.026:
                    continue
                rowOff = i * stride
                cx = centers[3 * i]
                cy = centers[3 * i + 1]
                cz = centers[3 * i + 2]
                u = clamp((heights[i] - gh[0]) / gSpan, 0, 1) * gRows
                r0_2 = min(gRows - 1, math.floor(u))
                fu = u - r0_2
                for j in irange(0, columns, last=True):
                    k = rowOff + j
                    if indent[k] <= 0:
                        continue
                    w = clamp(div(angles[k] + PI, 2 * PI), 0, 1) * gCols
                    c0 = min(gCols - 1, math.floor(w))
                    fw = w - c0
                    o0 = 3 * (r0_2 * gStride + c0)
                    o1 = o0 + 3 * gStride
                    oi = 3 * (k + count)
                    gx = lerp(lerp(gp[o0], gp[o0 + 3], fw), lerp(gp[o1], gp[o1 + 3], fw), fu) - cx
                    gy = lerp(lerp(gp[o0 + 1], gp[o0 + 4], fw), lerp(gp[o1 + 1], gp[o1 + 4], fw), fu) - cy
                    gz = lerp(lerp(gp[o0 + 2], gp[o0 + 5], fw), lerp(gp[o1 + 2], gp[o1 + 5], fw), fu) - cz
                    room = len3(positions[oi] - cx, positions[oi + 1] - cy, positions[oi + 2] - cz) - len3(gx, gy,
                        gz) - 0.0035
                    if indent[k] > room:
                        indent[k] = max(0, room)

        maxUsed = 0
        for i in irange(0, topLock, last=True):
            rowOff = i * stride
            cx = centers[3 * i]
            cy = centers[3 * i + 1]
            cz = centers[3 * i + 2]
            crookMask = lerp(clamp(div(i - math.floor(rows * 0.42), 4), 0, 1), 1,
                legBendW[st.legIndex]) if isTrouser else 1
            for j in irange(0, columns, last=True):
                k = rowOff + j
                d = indent[k] * crookMask
                if d <= 1e-6:
                    continue
                o = 3 * k
                vx = positions[o] - cx
                vy = positions[o + 1] - cy
                vz = positions[o + 2] - cz
                r = len3(vx, vy, vz)
                if r < 1e-4:
                    continue
                if d > maxUsed:
                    maxUsed = d
                rOut = max(0.45 * r, r - d)
                step = r - rOut
                invR = div(1, r)
                oi = 3 * (k + count)
                ix = positions[oi] - cx
                iy = positions[oi + 1] - cy
                iz = positions[oi + 2] - cz
                rIn = len3(ix, iy, iz)
                stepIn = min(step, max(0, rIn - 0.4 * rOut))
                positions[o] -= vx * invR * step
                positions[o + 1] -= vy * invR * step
                positions[o + 2] -= vz * invR * step
                positions[oi] -= vx * invR * stepIn
                positions[oi + 1] -= vy * invR * stepIn
                positions[oi + 2] -= vz * invR * stepIn
        return maxUsed

    def measure(st, *_):
        """Bounds of the outer points, per row and in all."""
        p, box, rowBox, rows, stride = st.positions, st.box, st.rowBox, st.rows, st.stride
        js_fill(box, math.inf, 0, 3)
        js_fill(box, -math.inf, 3)
        i = 0
        o = 0
        while i <= rows:
            x0 = math.inf
            y0 = math.inf
            z0 = math.inf
            x1 = -math.inf
            y1 = -math.inf
            z1 = -math.inf
            j = 0
            while j < stride:
                x = p[o]
                y = p[o + 1]
                z = p[o + 2]
                if x < x0:
                    x0 = x
                if x > x1:
                    x1 = x
                if y < y0:
                    y0 = y
                if y > y1:
                    y1 = y
                if z < z0:
                    z0 = z
                if z > z1:
                    z1 = z
                j += 1
                o += 3
            r = 6 * i
            rowBox[r] = x0
            rowBox[r + 1] = y0
            rowBox[r + 2] = z0
            rowBox[r + 3] = x1
            rowBox[r + 4] = y1
            rowBox[r + 5] = z1
            for c in range(3):
                if rowBox[r + c] < box[c]:
                    box[c] = rowBox[r + c]
                if rowBox[r + c + 3] > box[c + 3]:
                    box[c + 3] = rowBox[r + c + 3]
            i += 1
        st.measured = True

    def ensureArm(a, needHand):
        """Lazily builds arm capsules and tight AABBs only when a garment actually overlaps the rough box."""
        b = a.box
        boxMargin = a.maxPress + ARM_DEEP_FADE + 0.006
        if not a.ready:
            ensureLegs()
            a.ready = True
            i = a.idx
            arm = figure.arms[i]
            S = arm.shoulder.position
            E = arm.joint.position
            W = arm.end.position
            d1.subVectors(E, S).normalize()
            d2.subVectors(W, E).normalize()
            l1 = S.distanceTo(E)
            l2 = E.distanceTo(W)
            round, point = SLEEVE.round, SLEEVE.point
            lapSettled = a.lapSettled
            elbowBump = point * (0.5 - 0.5 * d1.dot(d2))
            tStart = min(0.142, l1 - round - 0.01)
            tEndUp = max(tStart + 0.01, l1 - round)
            fx = E.x - d1.x * round
            fy = E.y - d1.y * round
            fz = E.z - d1.z * round
            tx = E.x + d2.x * round
            ty = E.y + d2.y * round
            tz = E.z + d2.z * round
            mx = 0.25 * fx + 0.5 * E.x + 0.25 * tx
            my = 0.25 * fy + 0.5 * E.y + 0.25 * ty
            mz = 0.25 * fz + 0.5 * E.z + 0.25 * tz
            rS = sleeveWidthAt(div(tStart, l1))
            rF = sleeveWidthAt(div(tEndUp, l1))
            rM = sleeveWidthAt(1) + elbowBump
            rT = sleeveWidthAt(1 + div(round, l2))
            rW = sleeveWidthAt(2)
            wEnd = -0.038 if lapSettled else 0.0
            setCap(a.caps, 0, S.x + d1.x * tStart, S.y + d1.y * tStart, S.z + d1.z * tStart, fx, fy, fz, rS, rF)
            setCap(a.caps, 1, fx, fy, fz, mx, my, mz, rF, rM)
            setCap(a.caps, 2, mx, my, mz, tx, ty, tz, rM, rT)
            setCap(a.caps, 3, tx, ty, tz, W.x + d2.x * wEnd, W.y + d2.y * wEnd, W.z + d2.z * wEnd, rT, rW)
            if lapSettled:
                setCap(a.caps, 4, tx, ty, tz, tx, ty, tz, 0, 0)
            else:
                setCap(a.caps, 4, W.x - d2.x * 0.014, W.y - d2.y * 0.014, W.z - d2.z * 0.014, W.x + d2.x * 0.008,
                    W.y + d2.y * 0.008, W.z + d2.z * 0.008, 0.0385, 0.0380)
            b[0] = set_item(b, 1, set_item(b, 2, set_item(b, 6, set_item(b, 7, set_item(b, 8, math.inf)))))
            b[3] = set_item(b, 4, set_item(b, 5, set_item(b, 9, set_item(b, 10, set_item(b, 11, -math.inf)))))
            for c in range(5):
                o = c * 8
                pad = max(a.caps[o + 6], a.caps[o + 7]) + boxMargin
                b[0] = min(b[0], a.caps[o] - pad, a.caps[o + 3] - pad)
                b[1] = min(b[1], a.caps[o + 1] - pad, a.caps[o + 4] - pad)
                b[2] = min(b[2], a.caps[o + 2] - pad, a.caps[o + 5] - pad)
                b[3] = max(b[3], a.caps[o] + pad, a.caps[o + 3] + pad)
                b[4] = max(b[4], a.caps[o + 1] + pad, a.caps[o + 4] + pad)
                b[5] = max(b[5], a.caps[o + 2] + pad, a.caps[o + 5] + pad)
            a.handCount = 0
            for c in range(3):
                b[12 + c] = b[c]
                b[15 + c] = b[3 + c]
        if needHand and not a.handReady:
            a.handReady = True
            hc = set_item(a, "handCount", 0 if a.lapSettled else handSpheresOf(figure, a.idx, invBody, a.handSpheres, 0,
                1, 0.009))
            hs = a.handSpheres
            for k in irange(hc):
                o = k * 4
                x = hs[o]
                y = hs[o + 1]
                z = hs[o + 2]
                p = hs[o + 3] + boxMargin
                if x - p < b[6]:
                    b[6] = x - p
                if y - p < b[7]:
                    b[7] = y - p
                if z - p < b[8]:
                    b[8] = z - p
                if x + p > b[9]:
                    b[9] = x + p
                if y + p > b[10]:
                    b[10] = y + p
                if z + p > b[11]:
                    b[11] = z + p
            for c in range(3):
                b[12 + c] = min(b[c], b[6 + c])
                b[15 + c] = max(b[3 + c], b[9 + c])

    def ensureLegs():
        nonlocal legsReady
        if legsReady:
            return
        legsReady = True
        invBody.copy(figure.body.matrixWorld).invert()
        hipsPos.setFromMatrixPosition(figure.hips.matrixWorld).applyMatrix4(invBody)
        kneeMean.set(0, 0, 0)
        for i in range(2):
            leg = figure.legs[i]
            o = i * 6
            thighSeg[o] = leg.shoulder.position.x
            thighSeg[o + 1] = leg.shoulder.position.y
            thighSeg[o + 2] = leg.shoulder.position.z
            thighSeg[o + 3] = leg.joint.position.x
            thighSeg[o + 4] = leg.joint.position.y
            thighSeg[o + 5] = leg.joint.position.z
            d1.subVectors(leg.joint.position, leg.shoulder.position)
            d2.subVectors(leg.end.position, leg.joint.position)
            ll1 = d1.length()
            ll2 = d2.length()
            legBendW[i] = smooth(0.33, 0.40, d1.dot(d2) / (ll1 * ll2) if ll1 > 1e-4 and ll2 > 1e-4 else 1)
            kneeMean.add(leg.joint.position)
        kneeMean.multiplyScalar(0.5)

    def setCap(caps, idx, ax, ay, az, bx, by, bz, rA, rB, *_):
        o = idx * 8
        caps[o] = ax
        caps[o + 1] = ay
        caps[o + 2] = az
        caps[o + 3] = bx
        caps[o + 4] = by
        caps[o + 5] = bz
        caps[o + 6] = rA
        caps[o + 7] = rB

    def rowCenter(st, i, out):
        if st.ring:
            rowOff = i * st.stride
            p = st.positions
            cols = st.columns
            bx = 0
            by = 0
            bz = 0
            for j in irange(cols):
                o = 3 * (rowOff + j)
                bx += p[o]
                by += p[o + 1]
                bz += p[o + 2]
            invC = div(1, cols)
            return out.set(bx * invC, by * invC, bz * invC)
        hy = st.heights[i]
        if garmentEntry and hy >= garmentEntry.heights[0]:
            g = garmentEntry
            u = clamp((hy - g.heights[0]) / max(1e-6, g.heights[g.rows] - g.heights[0]), 0, 1) * g.rows
            r0 = min(g.rows - 1, math.floor(u))
            f = u - r0
            if g.hasCenters:
                o0 = 3 * r0
                return out.set(lerp(g.centers[o0], g.centers[o0 + 3], f), lerp(g.centers[o0 + 1], g.centers[o0 + 4], f),
                    lerp(g.centers[o0 + 2], g.centers[o0 + 5], f))
            ax = 0
            ay = 0
            az = 0
            bx = 0
            by = 0
            bz = 0
            p = g.positions
            cols = g.columns
            row0 = r0 * g.stride
            row1 = row0 + g.stride
            invC = div(1, cols)
            for j in irange(cols):
                o0 = 3 * (row0 + j)
                o1 = 3 * (row1 + j)
                ax += p[o0]
                ay += p[o0 + 1]
                az += p[o0 + 2]
                bx += p[o1]
                by += p[o1 + 1]
                bz += p[o1 + 2]
            return out.set(lerp(ax, bx, f) * invC, lerp(ay, by, f) * invC, lerp(az, bz, f) * invC)
        return out.copy(hipsPos).lerp(kneeMean, clamp(-hy / max(0.1, hipsPos.distanceTo(kneeMean)), 0, 1.1))

    def thighRoom(baseR, tLo0):
        """C1-smooth thigh clearance limit along `_ray[0..2] - t*_ray[3..5]` (reads/updates `_ray[6]`). Zero GC."""
        lim = _ray[6]
        vx = _ray[0]
        vy = _ray[1]
        vz = _ray[2]
        ux = _ray[3]
        uy = _ray[4]
        uz = _ray[5]
        minR = baseR * (fill if fill > 1 else 1)
        tLo1 = tLo0 + 0.11
        for i in range(2):
            o = i * 6
            ax = thighSeg[o]
            ay = thighSeg[o + 1]
            az = thighSeg[o + 2]
            sx = thighSeg[o + 3] - ax
            sy = thighSeg[o + 4] - ay
            sz = thighSeg[o + 5] - az
            l2 = sx * sx + sy * sy + sz * sz
            if l2 < 1e-8:
                continue
            ex = vx - lim * ux
            ey = vy - lim * uy
            ez = vz - lim * uz
            t = div((ex - ax) * sx + (ey - ay) * sy + (ez - az) * sz, l2)
            wT = smooth(tLo0, tLo1, t) * smooth(1.14, 0.90, t)
            if wT <= 1e-4:
                continue
            tc = clamp(t, 0, 1)
            qx = ax + sx * tc
            qy = ay + sy * tc
            qz = az + sz * tc
            dEnd = len3(ex - qx, ey - qy, ez - qz)
            if dEnd >= minR:
                continue
            dStart = len3(vx - qx, vy - qy, vz - qz)
            safe = 0 if dStart <= minR else max(0, lim * div(dStart - minR, dStart - dEnd))
            blended = lerp(lim, safe, wT)
            if blended < lim:
                lim = blended
        _ray[6] = lim
        return lim

    def solveSetback(a):
        cap = _ray[6]
        if cap <= 1e-6:
            return 0
        vx = _ray[0]
        vy = _ray[1]
        vz = _ray[2]
        air = _ray[7]
        best = 0
        b = a.box
        if vx >= b[0] and vx <= b[3] and vy >= b[1] and vy <= b[4] and vz >= b[2] and vz <= b[5]:
            caps = a.caps
            cMargin = a.maxPress + ARM_DEEP_FADE + air
            for c in range(5):
                o = c * 8
                ax = caps[o]
                ay = caps[o + 1]
                az = caps[o + 2]
                bx = caps[o + 3]
                by = caps[o + 4]
                bz = caps[o + 5]
                rA = caps[o + 6]
                rB = caps[o + 7]
                pad = (rA if rA > rB else rB) + cMargin
                if vx < (ax if ax < bx else bx) - pad or vx > (ax if ax > bx else bx) + pad or vy < (ay if ay < by
                        else by) - pad or vy > (ay if ay > by else by) + pad or vz < (az if az < bz
                        else bz) - pad or vz > (az if az > bz else bz) + pad:
                    continue
                d = rayExitCapsule(caps, o) * (1 if c < 2 else a.lower)
                if d > best:
                    best = d
                    if best >= cap:
                        return cap
        if a.handCount > 0 and a.lower > 0 and vx >= b[6] and vx <= b[9] and vy >= b[7] and vy <= b[10] and vz >= b[8] and vz <= b[11]:
            hs = a.handSpheres
            for k in irange(a.handCount):
                o = k * 4
                _ray[8] = hs[o]
                _ray[9] = hs[o + 1]
                _ray[10] = hs[o + 2]
                _ray[11] = hs[o + 3] + air
                d = rayExitSphere() * a.lower
                if d > best:
                    best = d
                    if best >= cap:
                        return cap
        return best

    def maxIndentClearOfTrousers(px, py, pz, ux, uy, uz, cap):
        """Largest inward indent in `[0, cap]` along `P0 - t*u` that keeps at least `TROUSER_GAP` outside drawn trousers."""
        if cap <= 1e-6:
            return 0
        cEnd = trouserClearance(px - cap * ux, py - cap * uy, pz - cap * uz)
        if cEnd >= TROUSER_GAP:
            return cap
        c0 = trouserClearance(px, py, pz)
        if c0 <= TROUSER_GAP:
            return 0
        lo = 0
        hi = cap
        for it in range(6):
            mid = 0.5 * (lo + hi)
            if trouserClearance(px - mid * ux, py - mid * uy, pz - mid * uz) >= TROUSER_GAP:
                lo = mid
            else:
                hi = mid
        return lo

    def trouserClearance(px, py, pz):
        """Signed clearance from `(px, py, pz)` to the nearest outer-wall vertex of any drawn trouser mesh. Zero GC."""
        worst = math.inf
        for ti in range(len(trouserEntries)):
            tr = trouserEntries[ti]
            tb = tr.box
            if px < tb[0] - TROUSER_SEARCH or px > tb[3] + TROUSER_SEARCH or py < tb[1] - TROUSER_SEARCH or py > tb[4] + TROUSER_SEARCH or pz < tb[2] - TROUSER_SEARCH or pz > tb[5] + TROUSER_SEARCH:
                continue
            nAttr = tr.mesh.geometry.attributes.normal
            if not nAttr:
                continue
            V = tr.positions
            N = nAttr.array
            rb = tr.rowBox
            tRows = tr.rows
            tCols = tr.columns
            tStride = tr.stride
            bestSq = TROUSER_SEARCH_SQ
            bestOff = -1
            for r in irange(0, tRows, last=True):
                ro = 6 * r
                if px < rb[ro] - TROUSER_SEARCH or px > rb[ro + 3] + TROUSER_SEARCH or py < rb[ro
                        + 1] - TROUSER_SEARCH or py > rb[ro + 4] + TROUSER_SEARCH or pz < rb[ro
                        + 2] - TROUSER_SEARCH or pz > rb[ro + 5] + TROUSER_SEARCH:
                    continue
                rowOff = r * tStride
                for j in irange(tCols):
                    o = 3 * (rowOff + j)
                    dx = px - V[o]
                    dy = py - V[o + 1]
                    dz = pz - V[o + 2]
                    sq = dx * dx + dy * dy + dz * dz
                    if sq < bestSq:
                        bestSq = sq
                        bestOff = o
            if bestOff >= 0:
                sd = (px - V[bestOff]) * N[bestOff] + (py - V[bestOff + 1]) * N[bestOff + 1] + (pz - V[bestOff
                    + 2]) * N[bestOff + 2]
                if sd < worst:
                    worst = sd
        return worst

    for pi in range(len(parts)):
        part = parts[pi]
        mesh, rows, columns, stride, count, ring, heights, angles, positions = part.mesh, part.rows, part.columns, part.stride, part.count, part.ring, part.heights, part.angles, part.positions
        if Regex("\\.(sleeve|apronStrap|lapelCloth)$").test(mesh.name):
            continue
        isGarment = Regex("\\.garment$").test(mesh.name)
        isTrouser = Regex("\\.trouser$").test(mesh.name)
        entry = Obj(mesh=mesh, positions=positions, box=Float64Array(6), rowBox=Float64Array((rows + 1) * 6), rows=rows,
            columns=columns, stride=stride, count=count, ring=ring, isGarment=isGarment,
            isLongSkirt=isGarment and hem < -0.15, hasLongHem=isGarment and hem < -0.28,
            isApron=Regex("\\.apron$").test(mesh.name), legIndex=(legIdx := legIdx + 1) - 1 if isTrouser else -1,
            heights=heights, angles=angles, need=Float64Array(count), indent=Float64Array(count),
            tmp=Float64Array(count), safe=Float64Array(count) if isGarment or Regex("\\.apron$").test(mesh.name)
            else None, centers=Float64Array((rows + 1) * 3), hasCenters=False, measured=False)
        put(yieldRecord.parts, mesh.name, 0)
        mesh.userData.armPressDepth = 0
        if isGarment:
            garmentEntry = entry
        if isTrouser:
            trouserEntries.append(entry)
        def pi_2(*_, entry=entry, isTrouser=isTrouser, mesh=mesh):
            used = pressTarget(entry) * effScale
            if isTrouser and used > 0:
                entry.measured = False
            put(yieldRecord.parts, mesh.name, used)
            mesh.userData.armPressDepth = used
            if used > yieldRecord.max:
                yieldRecord.max = used
            return used > 0
        pressCbs[pi] = pi_2

    def prepare(*_):
        nonlocal effScale, maxPressRig, legsReady
        e = figure.body.matrixWorld.elements
        ws = (len3(e[0], e[1], e[2]) + len3(e[4], e[5], e[6]) + len3(e[8], e[9], e[10])) / 3
        effScale = ws if is_finite(ws) and ws > 1e-6 else figure.scale
        maxPressRig = min(ARM_MAX_PRESS, ARM_MAX_PRESS / max(1e-6, effScale))
        yieldRecord.max = 0
        legsReady = False
        for i in range(len(trouserEntries)):
            trouserEntries[i].measured = False

        round = SLEEVE.round
        def level(opts, *_):
            k = opts.joint.position
            h = opts.shoulder.position
            return k.z - h.z > 0.22 and k.y - h.y > -0.28
        seated = level(figure.legs[0]) or level(figure.legs[1])
        for i in range(2):
            a = arms[i]
            arm = figure.arms[i]
            S = arm.shoulder.position
            E = arm.joint.position
            W = arm.end.position
            d1.subVectors(E, S)
            d2.subVectors(W, E)
            l1 = d1.length()
            l2 = d2.length()
            if l1 < 1e-4 or l2 < 1e-4:
                a.active = False
                continue
            d1.multiplyScalar(div(1, l1))
            d2.multiplyScalar(div(1, l2))

            # Yield for hanging, swinging, and seated-lap arms (upper arm hanging downward); fade out for raised/abducted or cross-chest arms.
            side = 1 if i else -1
            lapSettled = seated and W.z - S.z > 0.14 and d2.y < 0.40 and W.y < S.y - 0.20 and abs(W.x) < 0.30
            # A forearm across the chest leaves the front alone; its upper arm still presses until the forearm lies far across.
            ahead = 0 if lapSettled else smooth(0.52, 0.78, d2.z)
            across = side * d2.x
            hangW = smooth(0.42, 0.10, d2.y) * smooth(-0.52, -0.72, d1.y) * (1 - ahead * smooth(-0.32, -0.52, across))
            if hangW <= 1e-4:
                a.active = False
                continue
            a.active = True
            a.ready = False
            a.handReady = False
            a.lapSettled = lapSettled
            a.maxPress = maxPressRig * hangW
            a.lower = 1 - ahead * smooth(-0.18, -0.38, across)
            # Split rough AABBs for upper arm (mx..E) and forearm+hand (E..W) so clear diagonal arms exit in O(rows).
            mx = S.x + d1.x * min(0.142, l1 - round - 0.01)
            my = S.y + d1.y * min(0.142, l1 - round - 0.01)
            mz = S.z + d1.z * min(0.142, l1 - round - 0.01)
            padMX = 0.053
            padMY = 0.078
            padE = 0.068
            padW = 0.165
            b = a.box
            b[18] = min(mx - padMX, E.x - padE)
            b[19] = min(my - padMY, E.y - padE)
            b[20] = min(mz - padMY, E.z - padE)
            b[21] = max(mx + padMX, E.x + padE)
            b[22] = max(my + padMY, E.y + padE)
            b[23] = max(mz + padMY, E.z + padE)
            b[24] = min(E.x - padE, W.x - padW)
            b[25] = min(E.y - padE, W.y - padW)
            b[26] = min(E.z - padE, W.z - padW)
            b[27] = max(E.x + padE, W.x + padW)
            b[28] = max(E.y + padE, W.y + padW)
            b[29] = max(E.z + padE, W.z + padW)

    def boxHit(b1, o1, b2, o2, pad):
        return not (b1[o1 + 3] + pad < b2[o2] or b1[o1] - pad > b2[o2 + 3] or b1[o1 + 4] + pad < b2[o2 + 1] or b1[o1
            + 1] - pad > b2[o2 + 4] or b1[o1 + 5] + pad < b2[o2 + 2] or b1[o1 + 2] - pad > b2[o2 + 5])

    TROUSER_GAP = 0.002  # keep outer coat/apron wall >= 2 mm outside drawn trouser surface
    TROUSER_SEARCH = 0.042
    TROUSER_SEARCH_SQ = TROUSER_SEARCH * TROUSER_SEARCH
    coverHem = min(hem, apronInfo.low) if apronInfo else hem

    return Obj({"prepare": prepare, "pressFor": lambda i, *_: pressCbs[i], "yield": yieldRecord})

# ── Proportions & Sleeve Continuity Audits ──────────────────────────────────
PROPORTION_LIMITS = freeze_data(Obj(forearmUpperMin=0.80, forearmUpperMax=0.90, handHeightMin=0.105,
    handHeightMax=0.113, wristHeightMin=0.46, wristHeightMax=0.50, sleeveStepPer10mm=0.003, shoulderProudMax=0.003))

PROPORTION_VIOLATION_CODES = freeze_data(["PROPORTIONS", "SLEEVE_STEP"])

def auditSleeveContinuity(figure, options=undefined):
    """Audits sleeve radial continuity along the elbow and shoulder junction (`SLEEVE_STEP`).

    Verifies that:
      1. Outside the outer elbow point, the sleeve half-width changes by at most `3 mm` per `10 mm`
         of axial distance (catching harsh elbow flange rings).
      2. At the shoulder junction where the sleeve meets the trunk, the sleeve surface stands at most
         `3 mm` proud of the trunk's shoulder slope (catching ball-joint shoulder domes).
    """
    if options is undefined:
        options = Obj()
    assertClothesDraped(figure, "auditSleeveContinuity")
    L = merge(PROPORTION_LIMITS, options.limits or Obj())
    violations = []
    sleeves = [m for m in get(figure.garments, "parts") or [] if Regex("\\.sleeve$").test(m.name)]
    garment = next((m for m in get(figure.garments, "parts") or [] if Regex("\\.garment$").test(m.name)),
        undefined) or None
    s = figure.scale or 1
    maxElbowStepMm = 0
    maxShoulderProudMm = 0
    rowsChecked = 0

    if not len(sleeves):
        return Obj(ok=True, violations=violations, checked=Obj(sleeves=0, rows=0), measured=Obj(maxElbowStepMm=0,
            maxShoulderProudMm=0))

    p = T.Vector3()
    d1 = T.Vector3()
    d2 = T.Vector3()
    crook = T.Vector3()
    v = T.Vector3()
    radDir = T.Vector3()

    # Sample trunk upper-shoulder slope (body-local max Y vs |x| near the shoulder) when garment is present.
    def trunkTopAtX(absX, zNear):
        if not garment:
            return None
        gp = garment.geometry.attributes.position
        half = i32(gp.count) >> 1
        bestY = -math.inf
        for k in range(half):
            gx = abs(gp.getX(k))
            gz = gp.getZ(k)
            if abs(gx - absX) > 0.028 or abs(gz - zNear) > 0.085:
                continue
            gy = gp.getY(k)
            if gy > bestY:
                bestY = gy
        return bestY if bestY > -math.inf else None

    for ai in range(len(sleeves)):
        mesh = sleeves[ai]
        arm = js_at(figure.arms, ai)
        if not arm:
            continue
        pos = mesh.geometry.attributes.position
        uv = mesh.geometry.attributes.uv
        half = i32(pos.count) >> 1
        rows = 46
        cols = iround(half / (rows + 1)) - 1
        stride = cols + 1
        if cols < 6 or (rows + 1) * stride != half:
            continue

        d1.subVectors(arm.joint.position, arm.shoulder.position)
        d2.subVectors(arm.end.position, arm.joint.position)
        l1 = d1.length()
        l2 = d2.length()
        if l1 < 1e-4 or l2 < 1e-4:
            continue
        d1.divideScalar(l1)
        d2.divideScalar(l2)
        crook.subVectors(d2, d1)
        crookLen = crook.length()
        if crookLen > 1e-4:
            crook.divideScalar(crookLen)
        else:
            crook.set(0, 0, 1)

        rowY = Float64Array(rows + 1)
        rowR = Float64Array(rows + 1)
        rowValid = Uint8Array(rows + 1)
        sx = arm.shoulder.position.x
        sy = arm.shoulder.position.y
        sz = arm.shoulder.position.z

        for i in range(rows + 1):
            base = i * stride
            yParam = uv.getY(base)  # -t in rig units; <= 0 on shaft, > 0 on cap
            rowY[i] = yParam
            if yParam > 0:
                continue  # cap handled below
            # Compute row centroid in body space
            cx = 0
            cy = 0
            cz = 0
            for j in range(cols):
                k = base + j
                cx += pos.getX(k)
                cy += pos.getY(k)
                cz += pos.getZ(k)
            cx = div(cx, cols)
            cy = div(cy, cols)
            cz = div(cz, cols)
            # Measure radial half-width excluding the outer elbow point (-(dir · crook) > 0.35 near elbow)
            nearElbow = abs(-yParam - l1) < SLEEVE.round * 1.35
            sumR = 0
            cnt = 0
            for j in range(cols):
                k = base + j
                v.set(pos.getX(k) - cx, pos.getY(k) - cy, pos.getZ(k) - cz)
                r = v.length()
                if r < 1e-5:
                    continue
                if nearElbow and crookLen > 0.15:
                    radDir.copy(v).divideScalar(r)
                    if -radDir.dot(crook) > 0.35:
                        continue
                sumR += r
                cnt += 1
            if cnt > 0:
                rowR[i] = sumR / cnt
                rowValid[i] = 1
                rowsChecked += 1

        # Check radial half-width step per 10 mm along the shaft (from 20 mm above cuff to 25 mm below shoulder).
        longRig = l1 + l2
        for i in range(1, rows):
            if not js_at(rowValid, i) or not js_at(rowValid, i - 1):
                continue
            t0 = -js_at(rowY, i - 1)
            t1 = -rowY[i]
            if t0 > longRig - 0.025 or t1 < 0.025:
                continue
            ds = abs(t0 - t1) * s
            if ds < 1e-4:
                continue
            stepPer10mm = div(abs(rowR[i] - js_at(rowR, i - 1)) * s, ds / 0.010)
            stepMm = stepPer10mm * 1000
            if stepMm > maxElbowStepMm:
                maxElbowStepMm = stepMm
            if stepPer10mm > L.sleeveStepPer10mm:
                violations.append(Obj(code="SLEEVE_STEP", id=f"{text(figure.name)}.arm{ai}",
                    message=f"sleeve half-width steps {fixed(stepMm, 2)} mm per 10 mm at t={fixed(t1 * s * 1000, 0)} mm (limit {fixed(L.sleeveStepPer10mm * 1000, 1)} mm)",
                    measured=stepPer10mm, required=L.sleeveStepPer10mm))

        # Check shoulder cap proudness over the trunk slope when the arm hangs/reaches below horizontal (d1.y < 0.25).
        if garment and d1.y < 0.25:
            maxProud = 0
            for i in range(rows + 1):
                if rowY[i] <= 0.002:
                    continue  # cap rows inside shoulder/clavicle transition
                base = i * stride
                for j in range(cols):
                    k = base + j
                    p.set(pos.getX(k), pos.getY(k), pos.getZ(k))
                    absX = abs(p.x)
                    # Only inspect the clavicle/deltoid shoulder junction band where the sleeve enters the trunk slope
                    if absX < 0.11 or absX > abs(sx) - 0.002:
                        continue
                    if p.y < sy:
                        continue
                    trunkY = trunkTopAtX(absX, sz)
                    if trunkY is None:
                        continue
                    proud = (p.y - trunkY) * s
                    if proud > maxProud:
                        maxProud = proud
            proudMm = maxProud * 1000
            if proudMm > maxShoulderProudMm:
                maxShoulderProudMm = proudMm
            if maxProud > L.shoulderProudMax:
                violations.append(Obj(code="SLEEVE_STEP", id=f"{text(figure.name)}.shoulder{ai}",
                    message=f"sleeve shoulder cap rises {fixed(proudMm, 2)} mm proud of the trunk slope (limit {fixed(L.shoulderProudMax * 1000, 1)} mm)",
                    measured=maxProud, required=L.shoulderProudMax))

    return Obj(ok=len(violations) == 0, violations=violations, checked=Obj(sleeves=len(sleeves), rows=rowsChecked),
        measured=Obj(maxElbowStepMm=maxElbowStepMm, maxShoulderProudMm=maxShoulderProudMm))

def auditProportions(figure, options=undefined):
    """Audits anatomical proportions (`PROPORTIONS`) and sleeve continuity (`SLEEVE_STEP`) on a figure.

    Limits (ANSUR II adult ratios for `proportions: 'natural'`):
      - forearm / upper arm: `0.80–0.90`
      - hand length / standing height: `0.105–0.113`
      - hanging wrist height / standing height: `0.46–0.50`
      - sleeve half-width step `<= 3 mm / 10 mm` outside elbow point & shoulder proudness `<= 3 mm`
    """
    if options is undefined:
        options = Obj()
    assertClothesDraped(figure, "auditProportions")
    L = merge(PROPORTION_LIMITS, options.limits or Obj())
    violations = []
    arm = get(figure.arms, 0)
    s = figure.scale or 1
    height = get(figure.dims, "height") or 1.768 * s

    forearmUpperRatio = arm.l2 / arm.l1 if arm and arm.l1 > 1e-6 else 0
    if forearmUpperRatio < L.forearmUpperMin or forearmUpperRatio > L.forearmUpperMax:
        violations.append(Obj(code="PROPORTIONS", id=f"{text(figure.name)}.forearmUpperRatio",
            message=f"forearm/upper-arm ratio {fixed(forearmUpperRatio, 3)} is outside {text(L.forearmUpperMin)}..{text(L.forearmUpperMax)}",
            measured=forearmUpperRatio, required=[L.forearmUpperMin, L.forearmUpperMax]))

    # Measure actual hand length from wrist origin to middle fingertip (in world metres).
    rig = get(arm, "rig")
    handScale = get(get(get(rig, "root"), "scale"), "x") or 1
    baseHandLen = rig.form.handLength if get(get(rig, "form"), "handLength") else 0.1712 * handScale if get(rig,
        "articulated") else 0.134 * handScale
    handLengthWorld = baseHandLen * s
    handHeightRatio = handLengthWorld / height
    if handHeightRatio < L.handHeightMin or handHeightRatio > L.handHeightMax:
        violations.append(Obj(code="PROPORTIONS", id=f"{text(figure.name)}.handHeightRatio",
            message=f"hand/height ratio {fixed(handHeightRatio, 4)} ({fixed(handLengthWorld * 1000, 1)} mm / {fixed(height * 1000, 0)} mm) is outside {text(L.handHeightMin)}..{text(L.handHeightMax)}",
            measured=handHeightRatio, required=[L.handHeightMin, L.handHeightMax]))

    # Measure standing hanging wrist height relative to root ground Y.
    rootY = default(figure.root.position.y if nil(got := get(get(figure.pose, "root"), "y")) else got, 0)
    wristY = default(get(get(get(get(figure.state, "hands"), 0), "wrist"), "y"), 0)
    wristHeightRatio = (wristY - rootY) / height
    if options.checkWrist is not False and (wristHeightRatio < L.wristHeightMin or wristHeightRatio > L.wristHeightMax):
        violations.append(Obj(code="PROPORTIONS", id=f"{text(figure.name)}.wristHeightRatio",
            message=f"wrist/height ratio {fixed(wristHeightRatio, 3)} is outside {text(L.wristHeightMin)}..{text(L.wristHeightMax)}",
            measured=wristHeightRatio, required=[L.wristHeightMin, L.wristHeightMax]))

    sleeve = auditSleeveContinuity(figure, options)
    violations.extend(sleeve.violations)

    return Obj(ok=len(violations) == 0, violations=violations, checked=merge(Obj(proportions=3), sleeve.checked),
        measured=merge(Obj(forearmUpperRatio=forearmUpperRatio, handHeightRatio=handHeightRatio,
        handLengthWorld=handLengthWorld, wristHeightRatio=wristHeightRatio), sleeve.measured))

