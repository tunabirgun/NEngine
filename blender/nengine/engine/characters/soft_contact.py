# SPDX-License-Identifier: MIT
# Translated from src/characters/soft_contact.js. Do not edit.
"""Soft leg contact deformation and unpressed limb-crush measurement.

Leg-specific geometry: longitudinal oval smoothing along rings, compliance-weighted dividing plane
between two ovals with >= 12 mm rounded border and 0.4 mm air, and unpressed `LIMB_CRUSHED` audit.
How far each side gives, its stops and the width of the mark come from `../library/softness.js`.
"""
import math
from ..js import (Float64Array, Map, Obj, at, default, div, fields, freeze_data, from_entries, get, irange, is_finite,
    is_number, map_with, merge, omit, power, sort, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, pi as PI
from ..library.softness import (complianceOf, limitOf, markWidth, softnessOf, splitDepth)

def smooth(a, b=undefined, x=undefined):
    u = clamp(div(x - a, b - a), 0, 1)

    return u * u * (3 - 2 * u)

TROUSER_EASE = 0.005  # fabric ease on top of bare limb (5 mm per leg)
CONTACT_AIR = 0.0004  # minimum air left between two soft surfaces (0.4 mm)
OVAL_FADE_SPAN = 0.08  # default longitudinal fade half-width along the leg (8 cm)
BORDER_FILLET_K = 0.018  # smooth-max width -> 2D fillet curvature radius >= 12.7 mm
FLESH_BETA = 0.49 / 0.51  # lateral widening factor beta = nu / (1 - nu) (~0.96)
OVAL_SHARE = 0.76
MAX_OVAL_Q = 0.24

def fn(part):
    rec = softnessOf(part)
    return [part, freeze_data(merge(Obj(modulus=rec.modulus.value, layerThickness=rec.layerThickness.value),
        limitOf(part)))]
TISSUES = freeze_data(from_entries([fn(v) for v in ["thigh", "calf", "knee", "shin"]]))

# ── Leg Tissue Map, Plane & Smooth Border ────────────────────────────────────
def createTissueRecord():
    """Plain elasticity record of one place on a leg, ready for the functions of `softness.js`."""
    return Obj(modulus=14000, poisson=0.49, beta=FLESH_BETA, layerThickness=0.045, stop=0.020, ordinary=0.016)

def legTissueAt(share, antDot=0, out=undefined):
    """Blended tissue record along a leg (`share` 0=hip, 1=knee, 2=ankle; `antDot` +1=front kneecap/shin, -1=calf)."""
    if out is undefined:
        out = createTissueRecord()
    wTh = 0
    wCa = 0
    wKn = 0
    wSh = 0
    if share <= 1:
        wKn = smooth(0.65, 0.92, share)
        wTh = 1 - wKn
    else:
        kneeTail = 1 - smooth(1.00, 1.14, share)
        wCa = smooth(1.06, 1.26, share) * (1 - smooth(1.52, 1.84, share)) * (1 - smooth(0.15, 0.65,
            antDot)) * (1 - kneeTail)
        wKn = kneeTail * (1 - wCa)
        wSh = max(0, 1 - wCa - wKn)
    th, ca, kn, sh = TISSUES.thigh, TISSUES.calf, TISSUES.knee, TISSUES.shin
    out.modulus = wTh * th.modulus + wCa * ca.modulus + wKn * kn.modulus + wSh * sh.modulus
    out.poisson = 0.49
    out.beta = FLESH_BETA
    out.layerThickness = wTh * th.layerThickness + wCa * ca.layerThickness + wKn * kn.layerThickness + wSh * sh.layerThickness
    out.stop = wTh * th.stop + wCa * ca.stop + wKn * kn.stop + wSh * sh.stop
    out.ordinary = wTh * th.ordinary + wCa * ca.ordinary + wKn * kn.ordinary + wSh * sh.ordinary
    return out

_tmpSpec = createTissueRecord()
_limbPress = freeze_data(Obj(radius=0.05))

def legSoftnessAt(share, antDot=0):
    return complianceOf(legTissueAt(share, antDot, _tmpSpec), _limbPress)

def legRegionAt(share, antDot=0):
    return "thigh" if share < 0.86 else "knee" if share <= 1.14 else "shin" if share >= 1.76 or antDot > 0.35 else "calf"

def markLegs(tissueA, tissueB, depth, rA, rB, out):
    """Mark of two round limbs on each other: half width `a`, first guess `a0`, working thicknesses `hA`, `hB`."""
    markWidth(tissueA, tissueB, Obj(depth=depth, minDepth=0.002, radiusA=rA, radiusB=rB, maxWidth=2 * min(rA, rB),
        out=out))
    return out

def smaxPoly(a, b, k):
    """Polynomial smooth-maximum (`smax_k(a, b) >= max(a, b)`) giving a C^1 rounded border (radius >= 0.707 * k)."""
    if k <= 1e-7:
        return a if a > b else b
    h = k - abs(a - b)
    return (a if a > b else b) + div(h * h, 4 * k) if h > 0 else a if a > b else b

def softContactPlane(penA, penB, softA, softB, air=undefined):
    """Signed distance to the compliance-weighted dividing plane between two soft surfaces (`-Infinity` if both rigid)."""
    if air is undefined:
        air = CONTACT_AIR
    cA = max(0, softA) if is_number(softA) else complianceOf(softA, _limbPress)
    cB = max(0, softB) if is_number(softB) else complianceOf(softB, _limbPress)
    sum = cA + cB
    return -math.inf if sum <= 1e-18 else -(div(cB * penA - cA * penB, sum) - 0.5 * air)

# ── Reusable Ring-Field Oval Operator (Legs, Seat & Arm Contacts) ────────────
def createSoftRingField(maxRings):
    def f(*_):
        return Float64Array(maxRings)
    return Obj(count=0, anyActive=False, t=f(), r=f(), soft=f(), tx=f(), ty=f(), tz=f(), rawQ=f(), rawOv=f(),
        rawSpan=f(), rawBeta=f(), rawNx=f(), rawNy=f(), rawNz=f(), qIn=f(), cIn=f(), cOut=f(), wide=f(), nx=f(), ny=f(),
        nz=f(), mx=f(), my=f(), mz=f(), filletK=f(), tmpQ=f())

def solveSoftRings(field, count, opts=undefined):
    """Spreads whole-limb thinning `q = d/(2R)` smoothly over `a + H` along rings, keeping resting area within 3%."""
    span, ovalShare, filletK, maxQ = fields(opts, span=OVAL_FADE_SPAN, ovalShare=OVAL_SHARE, filletK=BORDER_FILLET_K,
        maxQ=MAX_OVAL_Q)
    field.count = count
    t, r, soft, tx, ty, tz, rawQ, rawOv, rawSpan, rawBeta, rawNx, rawNy, rawNz, qIn, cIn, cOut, wide, nx, ny, nz, mx, my, mz, outK, tmpQ = field.t, field.r, field.soft, field.tx, field.ty, field.tz, field.rawQ, field.rawOv, field.rawSpan, field.rawBeta, field.rawNx, field.rawNy, field.rawNz, field.qIn, field.cIn, field.cOut, field.wide, field.nx, field.ny, field.nz, field.mx, field.my, field.mz, field.filletK, field.tmpQ
    any_ = False
    for i in irange(count):
        if rawQ[i] > 1e-6 or rawOv[i] > 1e-6:
            any_ = True
            break
    field.anyActive = any_
    if not any_:
        for i in irange(count):
            qIn[i] = 0
            cIn[i] = 1
            cOut[i] = 1
            wide[i] = 1
            outK[i] = 0
            nx[i] = 1
            ny[i] = 0
            nz[i] = 0
            mx[i] = 0
            my[i] = 0
            mz[i] = 1
        return False
    for i in irange(count):
        ti = t[i]
        si = soft[i]
        envQ = 0
        vx = 0
        vy = 0
        vz = 0
        for j in irange(count):
            rq = rawQ[j]
            ro = rawOv[j]
            if rq <= 1e-7 and ro <= 1e-7:
                continue
            spJ = clamp(rawSpan[j], 0.04, 0.10) if rawSpan[j] > 1e-3 else span
            dt = abs(ti - t[j])
            if dt >= spJ:
                continue
            kern = 0.5 * (1 + math.cos(div(PI * dt, spJ)))
            candQ = rq * kern * (min(1, div(si, soft[j])) if soft[j] > 1e-15 else 1)
            if candQ > envQ:
                envQ = candQ
            wDir = (rq + 0.01 * ro) * kern
            vx += wDir * rawNx[j]
            vy += wDir * rawNy[j]
            vz += wDir * rawNz[j]
        tmpQ[i] = envQ
        locOv = 0.15 * at(rawOv, i - 1 if i > 0 else 0) + 0.70 * rawOv[i] + 0.15 * at(rawOv,
            i + 1 if i + 1 < count else count - 1)
        outK[i] = min(filletK, 1.45 * max(0, (1 - ovalShare) * locOv)) * smooth(0, 0.004, locOv)

        txi = tx[i]
        tyi = ty[i]
        tzi = tz[i]
        dotT = vx * txi + vy * tyi + vz * tzi
        vx -= dotT * txi
        vy -= dotT * tyi
        vz -= dotT * tzi
        vl = math.sqrt(vx * vx + vy * vy + vz * vz)
        if vl <= 1e-6:
            vx = 1 if abs(txi) < 0.8 else 0
            vy = 0 if abs(txi) < 0.8 else 1
            vz = 0
            fd = vx * txi + vy * tyi + vz * tzi
            vx -= fd * txi
            vy -= fd * tyi
            vz -= fd * tzi
            vl = got if truthy(got := math.sqrt(vx * vx + vy * vy + vz * vz)) else 1
        nx[i] = div(vx, vl)
        ny[i] = div(vy, vl)
        nz[i] = div(vz, vl)
        mxi = tyi * nz[i] - tzi * ny[i]
        myi = tzi * nx[i] - txi * nz[i]
        mzi = txi * ny[i] - tyi * nx[i]
        ml = got_2 if truthy(got_2 := math.sqrt(mxi * mxi + myi * myi + mzi * mzi)) else 1
        mx[i] = mxi / ml
        my[i] = myi / ml
        mz[i] = mzi / ml
    SEG_K = div(4, 3 * PI)
    for i in irange(count):
        qOval = clamp(0.20 * at(tmpQ, i - 1 if i > 0 else 0) + 0.60 * tmpQ[i] + 0.20 * at(tmpQ,
            i + 1 if i + 1 < count else count - 1), 0, maxQ) * ovalShare
        ci = max(0.50, 1 - 2 * qOval)
        qEff = 0.5 * (1 - ci)
        beta = rawBeta[i] if rawBeta[i] > 0 else FLESH_BETA
        qIn[i] = qOval
        cIn[i] = ci
        cOut[i] = 1
        wideOval = 1 + beta * (div(1, 1 - qEff) - 1)
        fC = clamp(max(0, 2 * rawQ[i] - 2 * qOval) / max(0.45, ci), 0, 0.35)
        segArea = clamp(SEG_K * power(2 * fC, 1.5) * (1 - 0.15 * fC) * (ci / max(0.5, 1 - qEff)), 0,
            0.20) if fC > 1e-5 else 0
        filTrim = clamp(0.18 * div(outK[i], r[i]) ** 2, 0, 0.025) if rawQ[i] > 1e-4 and r[i] > 1e-4 else 0
        wide[i] = wideOval / max(0.75, 1 - beta * (segArea + filTrim))
    return True

def evalOvalPoint(field, i, r, cx, cy, cz, dirX, dirY, dirZ, out):
    """Evaluates a point on ring `i`'s area-preserving oval, keeping bent-knee slant exact at `cIn=cOut=wide=1`."""
    nxi = field.nx[i]
    nyi = field.ny[i]
    nzi = field.nz[i]
    mxi = field.mx[i]
    myi = field.my[i]
    mzi = field.mz[i]
    u = dirX * nxi + dirY * nyi + dirZ * nzi
    v = dirX * mxi + dirY * myi + dirZ * mzi
    sn = (field.cIn[i] if u >= 0 else field.cOut[i]) - 1
    sm = field.wide[i] - 1
    return out.set(cx + r * (dirX + sn * u * nxi + sm * v * mxi), cy + r * (dirY + sn * u * nyi + sm * v * myi),
        cz + r * (dirZ + sn * u * nzi + sm * v * mzi))

def ovalPenetration(px, py, pz, cx, cy, cz, r, cIn, cOut, wide, nx, ny, nz, mx, my, mz, tx, ty, tz):
    """First-order (Sampson) signed penetration depth (> 0 inside oval, |grad| = 1) in body space."""
    dx = px - cx
    dy = py - cy
    dz = pz - cz
    dn = dx * nx + dy * ny + dz * nz
    dm = dx * mx + dy * my + dz * mz
    dt = dx * tx + dy * ty + dz * tz
    a = (cIn if dn >= 0 else cOut) * r
    b = wide * r
    ua = div(dn, a)
    ub = div(dm, b)
    ut = div(dt, r)
    e = math.sqrt(ua * ua + ub * ub + ut * ut)
    if e < 1e-5:
        return a if a < b else b
    gLen = math.sqrt(div(ua, a) ** 2 + div(ub, b) ** 2 + div(ut, r) ** 2)
    return div(1 - e, gLen if gLen > 1e-9 else div(1, r))

# ── Unpressed Limb-Crush Measurement (`pressOf`) ─────────────────────────────
_wOut = T.Vector3()
_wDir = T.Vector3()
_ptOut = Obj(cx=0, cy=0, cz=0, tx=0, ty=-1, tz=0, r=0.08, share=0, antX=0, antY=0, antZ=1)
_axOut = Obj(cx=0, cy=0, cz=0, tx=0, ty=-1, tz=0, t=0, r=0.08, share=0, dist=1, gap=1, antX=0, antY=0, antZ=1)
_spA = createTissueRecord()
_spB = createTissueRecord()
_mwOut = Obj(a=0, hA=0, hB=0, a0=0.05)
_splitOut = Obj(a=0, b=0, left=0)
_at = Obj(radius=0.05)

def pressOf(figure):
    """Measures leg-on-leg pressing on the UNPRESSED curved shapes of `figure` against stature-scaled
    depth stops (`limitOf`, plus 5 mm trousers ease per leg). Reuses the trouser tubes' own curved axes
    and fast-exits in one AABB test whenever both legs stay apart.
    """
    tubes = get(get(figure, "garments"), "_legTubes")
    if not truthy(tubes) or len(tubes) < 2:
        return Obj(ok=True, worst=None, crushed=[], contacts=[])
    b0 = tubes[0].bounds
    b1 = tubes[1].bounds
    pad = b0.effMaxR + b1.effMaxR + 0.002
    if not is_finite(b0.minX
            + b1.minX) or b0.maxX + pad < b1.minX or b0.minX - pad > b1.maxX or b0.maxY + pad < b1.minY or b0.minY - pad > b1.maxY or b0.maxZ + pad < b1.minZ or b0.minZ - pad > b1.maxZ:
        return Obj(ok=True, worst=None, crushed=[], contacts=[])
    tubes[0].ensureBezier()
    tubes[1].ensureBezier()
    if truthy(figure.body):
        figure.body.updateWorldMatrix(True, False)
    bodyM = get(figure.body, "matrixWorld")
    s = (got if truthy(got := math.hypot(bodyM.elements[0], bodyM.elements[1], bodyM.elements[2]))
        else default(figure.scale, 1)) if bodyM else default(figure.scale, 1)
    bestByKey = Map()

    for i in range(2):
        own = tubes[i]
        oth = at(tubes, 1 - i)
        side = "R" if i == 0 else "L"
        otherSide = "L" if i == 0 else "R"
        totalLen = own.length() - 0.004
        for k in range(3, 36 + 1):
            own.sampleAxis(div(k, 36) * totalLen, _ptOut)
            px, py, pz, r, sh = _ptOut.cx, _ptOut.cy, _ptOut.cz, _ptOut.r, _ptOut.share
            oth.closestAxis(px, py, pz, _axOut)
            if sh < 0.20 and _axOut.share < 0.20:
                continue
            ov = r + _axOut.r - _axOut.dist
            if ov <= 0:
                continue

            invD = 1 / _axOut.dist if _axOut.dist > 1e-6 else 0
            nx = (_axOut.cx - px) * invD
            ny = (_axOut.cy - py) * invD
            nz = (_axOut.cz - pz) * invD
            antOwn = nx * _ptOut.antX + ny * _ptOut.antY + nz * _ptOut.antZ if sh > 1 else 0
            antOth = -(nx * _axOut.antX + ny * _axOut.antY + nz * _axOut.antZ) if _axOut.share > 1 else 0
            fleshR = max(1e-4, r - TROUSER_EASE)
            fleshOv = max(0, ov - 2 * TROUSER_EASE)
            place = legRegionAt(sh, antOwn)
            limA = TISSUES[place]
            limB = TISSUES[legRegionAt(_axOut.share, antOth)]
            legTissueAt(sh, antOwn, _spA)
            legTissueAt(_axOut.share, antOth, _spB)
            markLegs(_spA, _spB, fleshOv, fleshR, max(1e-4, _axOut.r - TROUSER_EASE), _mwOut)
            splitDepth(_spA, _spB, Obj(depth=fleshOv, radius=_mwOut.a0, stopA=limA.stop, stopB=limB.stop,
                out=_splitOut))

            _at.radius = _mwOut.a0
            excess = _splitOut.left
            cA = complianceOf(_spA, _at)
            cB = complianceOf(_spB, _at)
            effDepth = _splitOut.a + excess * (div(cA, cA + cB) if cA + cB > 1e-18 else 0)
            ratio = effDepth / limA.stop if limA.stop > 1e-6 else 0
            crushedNow = excess > 1e-6
            key = f"{side}:{place}"
            prev = bestByKey.get(key)
            if not prev or crushedNow and not truthy(prev.crushed) or crushedNow == prev.crushed and (excess > prev.excessRig
                    + 1e-7 or abs(excess - prev.excessRig) <= 1e-7 and ratio > prev.ratio):
                rawD = min(r, TROUSER_EASE + effDepth)
                cx = px + nx * max(0, r - rawD)
                cy = py + ny * max(0, r - rawD)
                cz = pz + nz * max(0, r - rawD)
                atPt = _wOut.set(cx, cy, cz).applyMatrix4(bodyM).toArray() if bodyM else [cx * s, cy * s, cz * s]
                wayOut = _wDir.set(-nx, -ny, -nz).transformDirection(bodyM).multiplyScalar(excess
                    * s).toArray() if bodyM else [-nx * excess * s, -ny * excess * s, -nz * excess * s]
                bestByKey.set(key, Obj(side=side, limb=f"{"thigh" if sh <= 1 else "shin"}{side}",
                    otherLimb=f"{"thigh" if _axOut.share <= 1 else "shin"}{otherSide}", place=place, crushed=crushedNow,
                    excessRig=excess, ratio=ratio, depth=effDepth * s, limit=limA.stop * s, ordinary=limA.ordinary * s,
                    excess=excess * s, share=effDepth / fleshR, limitShare=limA.stop / fleshR, radius=fleshR * s,
                    overlap=ov * s, fleshOverlap=fleshOv * s, along=sh, at=atPt, wayOut=wayOut))
    def fn(opts):
        excessRig = opts.excessRig
        ratio = opts.ratio
        rest = omit(opts, "excessRig", "ratio")
        return rest
    contacts = map_with(sort([*bestByKey.values()], lambda a, b: got_2 if truthy(got_2 := got if truthy(got := b.crushed
        - a.crushed) else b.excess - a.excess) else b.ratio - a.ratio), fn)
    crushed = [c for c in contacts if truthy(c.crushed)]
    return Obj(ok=len(crushed) == 0, worst=at(contacts, 0) or None, crushed=crushed, contacts=contacts)

