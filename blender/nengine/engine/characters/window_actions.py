# SPDX-License-Identifier: MIT
# Translated from src/characters/window_actions.js. Do not edit.
"""NEngine Window & Curtain Actions — sashes, casements, shutters, shoji screens, vents and curtains

Every planner reads the operating record of a window (`userData.info.operation`), uses
`guideOperation` (`objectGuide`) to inspect stand position and reach envelope (handling crouches
for low sashes and refusing vents that are out of reach),
and returns a frozen `planInteraction` timeline played with `applyInteraction(figure, plan, frame)`.

  planSashWindow      two-handed Georgian / Victorian sash lift or lower with knee & trunk effort
  planCasementWindow  mullioned casement latch turn (>= 90% before swing) then inward swing
  planShutters        pair of louvred shutters folded open or drawn shut with both hands
  planShojiWindow     sliding shoji window panel with lateral weight shift
  planHatchVent       mashrabiya hatch, curtain-wall top-hung vent, or clerestory hopper
  planCurtainDraw     two-handed drawing of a curtain pair open or closed along its brass rail
"""
import math
from ..js import (Error, Map, Obj, RangeError, default, div, fixed, fold, get, length, merge, nil, put, sign, take,
    text, truthy, undefined)
from ..core.math import DEG, clamp
from ..library.anchors import anchorsOf
from ..library.openings import operationOf, planOperation
from .door_geometry import (bodyRoom, fitOperation, hingedPart, objectGuide, planPasses, untilClear)
from .interaction_grips import gripFor, pinchOn, slideGrip
from .interaction import (createScript, handleFrame, headingOf, reachSeconds, stageFrameOf, stance)

GRIP_SETTLE = 0.18
EYE = 0.93

def need(ok, message, *_):
    if not ok:
        raise RangeError(message)

def clearance(plan, *_):
    c = bodyRoom(plan)

    return Obj(room=c.least, bent=c.bent, why=f"{text(c.what)} at {fixed(c.when, 2)} s")

def windowStageHelpers(figure, win):
    f = stageFrameOf(figure, win)
    origin = f.point([0, 0, 0])
    def atObj(x, z, y=undefined, *_):
        if y is undefined:
            y = 0
        return f.point([x, y, z])
    def wayObj(x, z, *_):
        p = atObj(x, z)
        return [p.x, p.z]
    def headObj(dx, dz, *_):
        v = f.direction([dx, 0, dz])
        return headingOf(v.x, v.z)
    def stanceObj(x=undefined, z=undefined, dx=undefined, dz=undefined, *_):
        p = atObj(x, z)
        return stance(p.x, p.z, headObj(dx, dz))
    floorYObj = div(-origin.y, f.scale)
    return Obj(f=f, origin=origin, atObj=atObj, wayObj=wayObj, headObj=headObj, stanceObj=stanceObj,
        floorYObj=floorYObj)

# ── Two-handed sash window lift / lower ──────────────────────────────────────
def planSashWindow(figure, win, opts=undefined):
    """Raises or lowers a Georgian or Victorian counterweighted sash window with both hands on its
    brass lifts, adding knee bend and trunk drive proportional to the lift height.
    """
    opts = default(opts, Obj())
    part = opts.part
    if part is undefined:
        part = 0
    action = opts.action
    if action is undefined:
        action = "open"
    from_ = opts["from"]
    if from_ is undefined:
        from_ = None
    to = opts.to
    if to is undefined:
        to = None
    approach = opts.approach
    if approach is undefined:
        approach = 1.0
    depart = opts.depart
    if depart is undefined:
        depart = 0
    pace = opts.pace
    if pace is undefined:
        pace = 1
    opInfo = operationOf(win)
    item = get(opInfo, "parts", part)
    need(get(opInfo, "type") == "sash" and get(item, "frame") == "slider",
        f"planSashWindow: {text(win.name)} is not a sash window")
    need(action == "open" or action == "close", f"planSashWindow: action must be 'open' or 'close' (got {action})")
    need(length(item.handles) >= 2, f"planSashWindow: {text(win.name)} lower sash needs two lifts")

    k = figure.scale
    src = windowStageHelpers(figure, win)
    f, origin, atObj, wayObj, headObj, stanceObj, floorYObj = src.f, src.origin, src.atObj, src.wayObj, src.headObj, src.stanceObj, src.floorYObj
    slider = anchorsOf(win).slider[item.index]
    opening = action == "open"
    startV = clamp((0 if opening else slider.max * 0.82) if nil(from_) else from_, 0, slider.max)
    endV = clamp((slider.max * 0.82 if opening else 0) if nil(to) else to, 0, slider.max)
    need(abs(endV - startV) > 0.02,
        f"planSashWindow: travel from {fixed(startV, 2)} to {fixed(endV, 2)} m is too small")

    # Inspect reach at both ends via `guideOperation`.
    g = objectGuide(figure, win, Obj({"part": part, "action": action, "from": startV, "to": endV, "pace": pace,
        "through": False, "floor": floorYObj}))
    rightH = fold(item.handles, lambda a, b: b if b.at[0] > a.at[0] else a)
    leftH = next((h for h in item.handles if h != rightH), undefined)

    # Stand squarely facing the window just back from the interior sill stool.
    frontZ = max(rightH.at[2], 0.14)
    standZ = frontZ + 0.36 * k
    lowY = (rightH.at[1] + min(startV, endV)) * f.scale + origin.y
    highY = (rightH.at[1] + max(startV, endV)) * f.scale + origin.y
    lowBend = not g.reach.ok or lowY < 0.88 * k
    crouchDrop = clamp((0.92 * k - lowY) * 0.65, 0.08 * k, 0.36 * k) if lowBend else 0.05 * k
    bowLean = clamp((1.0 * k - lowY) * 0.6, 0.14, 0.44) if lowBend else 0.1

    s = createScript(figure, win, "sash lift" if opening else "sash lower")
    if approach > 0:
        s.walk([wayObj(0, standZ + approach), wayObj(0, standZ)], Obj(startYaw=headObj(0, -1), endYaw=headObj(0, -1),
            pace=1.0 * pace))
    else:
        s.stand(0.45, stanceObj(0, standZ, 0, -1))

    reach = reachSeconds(0.55 * k + crouchDrop * 0.3, 0.82)
    touch = s.clock + reach - (0.38 if approach > 0 else 0.14)
    op = planOperation(win, Obj({"part": part, "action": action, "from": startV, "to": endV, "pace": pace}))
    t0 = touch + GRIP_SETTLE
    done = s.drive(op, t0)
    span = max(0.6, done - t0)

    # Palm facing upward to push under the lifts when opening, or downward onto the rail when lowering.
    palmDir = [0, 1, 0] if opening else [0, -1, 0]
    gripR = gripFor(figure, win, rightH.index, 0, Obj(palm=palmDir))
    gripL = gripFor(figure, win, leftH.index, 1, Obj(palm=palmDir))
    endY = highY if opening else lowY
    retreat = max(0.92, 1.28 if endY > 0.8 * figure.dims.height else 0.92)
    s.touch(0, merge(gripR, Obj({"from": touch, "to": done + 0.14, "reach": reach, "retreat": retreat, "clear": 0.05})))
    s.touch(1, merge(gripL, Obj({"from": touch + 0.03, "to": done + 0.14, "reach": reach, "retreat": retreat,
        "clear": 0.05})))

    # Whole-body lift: knees bend to load the sash at the bottom, then extend smoothly as the sash rises
    # (or rise slightly to take the high sash and settle as it lowers).
    if opening:
        load = [touch - 0.85, t0 - 0.02, t0 + span * 0.28, done + 0.18]
        s.bend("sink", div(crouchDrop, k), load)
        s.bend("bow", bowLean * 0.52, load)
        s.bend("pitch", bowLean * 0.48, load)
        s.bend("ahead", 0.04, [t0 - 0.25, t0 + span * 0.4, done - 0.1, done + 0.4])
    else:
        settle = [t0 + span * 0.15, done - 0.08, done + 0.15, done + 0.95]
        s.bend("sink", div(crouchDrop, k), settle)
        s.bend("bow", bowLean * 0.5, settle)
        s.bend("pitch", bowLean * 0.46, settle)
    s.standUntil(done + 0.14 + retreat)

    midY = (lowY + highY) * 0.5 - origin.y
    s.look(0, atObj(0, frontZ, div(midY, f.scale)).toArray())
    s.look(touch - reach - 0.25, gripR.frame)
    s.look(done + 0.25, atObj(0, -1.8, div(EYE * figure.dims.height - origin.y, f.scale)).toArray())
    s.look(done + 0.75, None)
    if depart > 0:
        away = stanceObj(0, standZ + 0.15, 0, 1)
        s.steps([away], div(1.95, pace), Obj(count=4, ramp=0.45))
        s.walk([[away.x, away.z], wayObj(0, standZ + 0.15 + depart)], Obj(startYaw=away.yaw, endYaw=away.yaw,
            pace=1.05 * pace))
    s.mark(Obj({"touch": touch, "start": t0, "done": done, "from": startV, "to": endV}))
    return s.plan()

# ── Casement window (latch turn + swing) ─────────────────────────────────────
def planCasementWindow(figure, win, opts=undefined):
    """Unlatches a mullioned casement window (turning its iron latch >= 90% before the leaf moves)
    and swings it open or closed while stepping clear of the inward-swinging casement arc.
    """
    opts = default(opts, Obj())
    part = opts.part
    if part is undefined:
        part = 0
    action = opts.action
    if action is undefined:
        action = "open"
    from_ = opts["from"]
    if from_ is undefined:
        from_ = None
    to = opts.to
    if to is undefined:
        to = None
    approach = opts.approach
    if approach is undefined:
        approach = 1.0
    depart = opts.depart
    if depart is undefined:
        depart = 0
    pace = opts.pace
    if pace is undefined:
        pace = 1
    opInfo = operationOf(win)
    item = get(opInfo, "parts", part)
    need(get(opInfo, "type") == "casement" and get(item, "frame") == "hinge",
        f"planCasementWindow: {text(win.name)} part {text(part)} is not a hinged casement")
    need(action == "open" or action == "close", f"planCasementWindow: action must be 'open' or 'close' (got {action})")

    d = hingedPart(figure, win, part)
    h = d.pull or d.push
    need(h, f"planCasementWindow: {text(win.name)} part {text(part)} has no handle")
    opening = action == "open"
    openLimit = min(d.hinge.max, default(to if opening else from_, 72 * DEG))
    startA = default(from_, 0) if opening else openLimit
    endA = openLimit if opening else default(to, 0)

    def fn(extra, *_):
        k = figure.scale
        # Hinge-side hand (`h.trail`: left hand for left casement, right hand for right casement)
        # keeps the working shoulder on the pull side of the inward-swinging casement.
        lead = h.trail
        s = createScript(figure, win, "casement open" if opening else "casement close")

        def pullSpot(q, offN, offR):
            ha = h.a * math.cos(q) - h.n * math.sin(q)
            hn = h.a * math.sin(q) + h.n * math.cos(q)
            nx = -math.sin(q)
            nz = math.cos(q)
            rx = math.cos(q)
            rz = math.sin(q)
            p = [ha + nx * offN + rx * offR, hn + nz * offN + rz * offR]
            minR = d.w + (0.27 + 0.025 * extra) * k
            r = math.hypot(p[0], p[1])
            if r < minR:
                p[0] *= div(minR, r)
                p[1] *= div(minR, r)
            return p

        # Stand offset toward the hinge-clear side at the start so opening/closing takes one pair (2 steps)
        # of 0.35..0.52 m while arm reach and a gentle trunk turn follow the sash at real hand speed.
        closedSt = [h.a - 0.18 * k, h.n + (0.54 + 0.02 * extra) * k]
        openSt = pullSpot(openLimit, (0.37 + 0.025 * extra) * k, max(0.02 * k, d.w - h.a + 0.02 * k))
        # No further apart than one pair of steps: arm and trunk do the rest.
        apart = math.hypot(openSt[0] - closedSt[0], openSt[1] - closedSt[1])
        if apart > 0.53 * k:
            for j in [0, 1]:
                put(closedSt, j, openSt[j] + div((closedSt[j] - openSt[j]) * 0.53 * k, apart))
        s0 = closedSt if opening else openSt
        s1 = openSt if opening else closedSt

        if approach > 0:
            s.walk([d.way(s0[0], s0[1] + approach), d.way(*s0)], Obj(startYaw=d.heading(0, -1), endYaw=d.heading(0.06,
                -1), pace=1.0 * pace))
        else:
            s.stand(0.45, d.stance(*s0, 0.06, -1))

        reach = reachSeconds(0.54 * k, 0.92)
        touch = s.clock + reach - (0.42 if approach > 0 else 0.16)
        opSpec = Obj({"part": part, "action": action, "from": startA, "to": endA, "pace": pace})
        op = planOperation(win, opSpec)
        t0 = touch + GRIP_SETTLE
        start = t0 + default(op.plan.start, 0)

        # Step aside/back starting at or just before the sash swings; feet follow the leaf in 2 real steps.
        s.standUntil(max(s.clock, start - 0.18))
        moveDist = math.hypot(s1[0] - s0[0], s1[1] - s0[1])
        swingDur = op.plan.duration - default(op.plan.start, 0)
        moveDur = div(max(1.55, swingDur + 0.14, div(moveDist, 0.50 * k)), math.sqrt(pace))
        stepEnd = s.steps([d.stance(*s1, -0.04, -1)], moveDur, Obj(count=2, first=lead, ramp=0.48))
        op = fitOperation(win, opSpec, op, stepEnd - start - 0.14)
        done = s.drive(op, t0)

        release = default(get(d.item.latch, "release"), 0)
        highLatch = h.y > figure.dims.height * 0.72
        grip = gripFor(figure, win, h.index, lead, Obj(turns=-0.35 * h.sign * release if opening and h.sign
            and not highLatch else 0, follow=0.45 if highLatch else undefined))
        away = d.at(-0.2, 0.98, 0).sub(d.at(0, 0, 0)).normalize().toArray()
        s.touch(lead, merge(grip, Obj({"from": touch, "to": done + 0.12, "reach": reach, "retreat": 0.92 + 0.05 * extra,
            "clear": 0.08, "leaveAway": away})))
        s.standUntil(max(s.clock, done + 0.85))

        s.look(0, d.at(h.a, 0, h.y).toArray())
        s.look(touch - reach - 0.25, grip.frame)
        s.look(done + 0.25, d.at(d.w * 0.5, -1.8, EYE * figure.dims.height).toArray() if opening else None)
        if depart > 0:
            awaySt = d.stance(s1[0], s1[1] + 0.14, 0, 1)
            s.steps([awaySt], div(2.0, pace), Obj(count=4, ramp=0.45))
            s.walk([[awaySt.x, awaySt.z], d.way(s1[0], s1[1] + 0.14 + depart)], Obj(startYaw=awaySt.yaw,
                endYaw=awaySt.yaw, pace=1.05 * pace))
        s.mark(Obj(touch=touch, turn=t0, start=start, done=done))
        plan = s.plan()
        return merge(Obj(plan=plan), clearance(plan))
    return untilClear(fn)

# ── Louvred shutters (two leaves folded back / drawn shut) ───────────────────
def planShutters(figure, win, opts=undefined):
    """Opens or closes a pair of interior louvred shutters (`shutters`). When folding wide (> 64 deg),
    folds each shutter back cleanly in turn (left then right) with a natural side step so both
    shoulders stay strictly on the clear side of each leaf and even a 1.55 m figure reaches the
    full 135 deg fold effortlessly.
    """
    opts = default(opts, Obj())
    action = opts.action
    if action is undefined:
        action = "open"
    from_ = opts["from"]
    if from_ is undefined:
        from_ = None
    to = opts.to
    if to is undefined:
        to = None
    approach = opts.approach
    if approach is undefined:
        approach = 1.0
    depart = opts.depart
    if depart is undefined:
        depart = 0
    pace = opts.pace
    if pace is undefined:
        pace = 1
    opInfo = operationOf(win)
    need(get(opInfo, "type") == "shutters" and length(opInfo.parts) >= 2,
        f"planShutters: {text(win.name)} is not a pair of shutters")
    need(action == "open" or action == "close", f"planShutters: action must be 'open' or 'close' (got {action})")

    d0 = hingedPart(figure, win, 0)
    d1 = hingedPart(figure, win, 1)
    h0 = d0.pull
    h1 = d1.pull
    need(h0 and h1 and d0.push and d1.push, f"planShutters: {text(win.name)} shutters need handles on both faces")

    opening = action == "open"
    maxAngle = min(d0.hinge.max, d1.hinge.max)
    openLimit = clamp(default(to if opening else from_, 120 * DEG), 35 * DEG, min(maxAngle, 148 * DEG))
    startA = default(from_, 0) if opening else openLimit
    endA = openLimit if opening else default(to, 0)

    src = windowStageHelpers(figure, win)
    f, origin, atObj, wayObj, headObj, stanceObj = src.f, src.origin, src.atObj, src.wayObj, src.headObj, src.stanceObj
    hingeZ = div(abs(d0.hinge.origin[2]), f.scale)
    leafW = div(max(d0.w, d1.w), f.scale)
    k = figure.scale
    armLen = div(figure.arms[0].l1 + figure.arms[0].l2, f.scale)

    # Fold one shutter leaf completely from `a0` to `a1` using its pull ring up to 72 deg and its
    # inner push-face ring beyond 72 deg, computing stances directly off each face normal so all
    # heights (1.55..1.89 m) and sill heights (floor-mounted or y = 0.9 m) reach comfortably clear.
    def doLeaf(s, d, partIdx, extra, ops, isFirst, pushClear=undefined):
        if pushClear is undefined:
            pushClear = 0.05
        sx = -1 if d.hinge.origin[0] < 0 else 1  # -1 left shutter, +1 right shutter
        pullHand = 1 if sx < 0 else 0  # outer/hinge-side hand pulls front ring (shoulder on pull side)
        pushHand = 1 - pullHand  # inner/centre-side hand folds inner push-face ring (shoulder on push side)
        hx = div(d.hinge.origin[0], f.scale)
        hPull = d.pull
        hPush = d.push
        gPull = gripFor(figure, win, hPull.index, pullHand, Obj())
        gPush = gripFor(figure, win, hPush.index, pushHand, Obj())
        awayPull = f.direction([sx * 0.25, 0.08, 0.96]).toArray()
        awayPullOpen = f.direction([sx * 0.88, -0.1, 0.46]).toArray()
        awayPush = f.direction([-sx * 0.55, -0.32, 0.77]).toArray()

        # Vertical reach budget: gentle knee flex when a shutter sits near the floor (`y = 0`), zero at sill height (`y = 0.9`).
        shYBase = 0.818 * figure.dims.height
        effArm = armLen + div(0.065 * k, f.scale)
        lowGap = 0.86 * k - hPull.y
        sinkAmt = clamp(div(lowGap * 0.36, k), 0.04, 0.12) if lowGap > 0.04 else 0
        dy = div(hPull.y - (shYBase - sinkAmt * k * 0.92), f.scale)
        highShutter = hPull.y > shYBase + 0.05
        hReach = math.sqrt(max(0.08, (0.9 * effArm) ** 2 - dy * dy))
        # Stay inside horizontal arm reach so short figures never lunge their torso into the leaf.
        standOff = clamp(hReach * 0.88, 0.30 * k, 0.43 * k) + 0.015 * extra
        maxOff = min(0.45 * k, hReach * 0.96)

        # Exact handle position and outward face normal in object XZ at leaf angle `q`.
        rHandle = abs(div(hPull.a, f.scale))
        def tVec(q):
            return [-sx * math.cos(q), math.sin(q)]
        def nPull(q):
            return [sx * math.sin(q), math.cos(q)]
        def nPush(q):
            return [-sx * math.sin(q), -math.cos(q)]
        def hPos(q):
            tx, tz = take(tVec(q), 2)
            return [hx + tx * rHandle, hingeZ + tz * rHandle]

        midA = 72 * DEG
        twoStage = openLimit > 78 * DEG

        lowPad = 0.06 * k if lowGap > 0.04 else 0
        closedOff = min(maxOff + 0.08 * k + lowPad, max(0.45 * k + lowPad, standOff + 0.06 * k))
        closedX = hx - sx * (leafW * (0.48 if opening else 0.44))
        closedZ = hingeZ + abs(div(hPull.n, f.scale)) + closedOff + 0.015 * extra

        pHx, pHz = take(hPos(midA), 2)
        pNx, pNz = take(nPull(midA), 2)
        pTx, pTz = take(tVec(midA), 2)
        peakOff = min(maxOff, max(0.35 * k, standOff))
        peakX = pHx + pNx * peakOff + pTx * (0.04 * k)
        peakZ = pHz + pNz * peakOff + pTz * (0.08 * k) + 0.015 * extra
        peakFaceX = -sx * 0.36
        peakFaceZ = -0.93

        mNx, mNz = take(nPush(midA), 2)
        midOff = min(maxOff, max(0.36 * k, standOff + 0.02 * k))
        pushMidX = pHx + mNx * midOff + pTx * (0.14 * k)
        pushMidZ = max(hingeZ + leafW + 0.22 * k, pHz + mNz * midOff + pTz * (0.20 * k)) + 0.015 * extra

        # Place the working (`pushHand`) shoulder square along the push-face normal so the arm never
        # reaches diagonally across the torso or grazes the folded leaf edge.
        fHx, fHz = take(hPos(openLimit), 2)
        fNx, fNz = take(nPush(openLimit), 2)
        foldFaceX = sx * 0.28
        foldFaceZ = -0.96
        # Right vector for facing `(foldFaceX, foldFaceZ)` is `(-foldFaceZ, foldFaceX)`.
        shSide = 1 if pushHand == 0 else -1
        shOffX = shSide * -foldFaceZ * (0.165 * k)
        shOffZ = shSide * foldFaceX * (0.165 * k)
        foldOff = min(maxOff + lowPad, max(0.34 * k + lowPad, standOff * 0.92))
        foldX = fHx + fNx * foldOff - shOffX
        foldZ = max(hingeZ + 0.44 * k + lowPad, fHz + fNz * foldOff - shOffZ)

        def moveTo(x, z, dx=undefined, dz=undefined):
            nonlocal isFirst
            if isFirst and s.clock < 1e-6:
                if approach > 0:
                    s.walk([wayObj(x, z + approach), wayObj(x, z)], Obj(startYaw=headObj(0, -1), endYaw=headObj(dx, dz),
                        pace=1.0 * pace))
                else:
                    s.stand(0.45, stanceObj(x, z, dx, dz))
            else:
                cur = s.at
                p = atObj(x, z)
                dist = math.hypot(p.x - cur.x, p.z - cur.z)
                dur = div(max(1.25, div(dist, 0.48 * k)) * (1 + 0.05 * extra), math.sqrt(pace))
                s.steps([stanceObj(x, z, dx, dz)], dur, Obj(count=2, first=pullHand, ramp=0.48))
            isFirst = False

        def addBend(fromT, toT, retT):
            if sinkAmt > 0.01:
                w = [fromT - 0.85, fromT - 0.05, toT + retT * 0.52, toT + retT + 0.25]
                s.bend("sink", sinkAmt, w)

        reach = reachSeconds(0.55 * k, 1.48 if highShutter else 1.02) + 0.05 * extra
        ret1 = 1.48 if highShutter else 0.90
        ret2 = 1.65 if highShutter else 0.96
        reach2 = (1.52 if highShutter else 1.06) + 0.05 * extra
        if not isFirst and not opening:
            # Step around the front of the second open shutter in calm two-step moves.
            clearZ = max(peakZ, pushMidZ) + 0.14
            dstX = foldX if twoStage else peakX
            moveTo(0, clearZ, 0, -1)
            moveTo(dstX, clearZ, 0, -1)
        def driveStep(opSpec, tStart, prePad, target, minDur, first):
            op = planOperation(win, opSpec)
            s.standUntil(max(s.clock, tStart - max(prePad, 0.16)))
            baseDur = div(max(minDur, op.plan.duration + 0.08), math.sqrt(pace))
            stepEnd = s.steps([target], baseDur, Obj(count=2, first=first, ramp=0.46))
            op = fitOperation(win, opSpec, op, stepEnd - tStart - default(op.plan.start, 0) - 0.08)
            done = s.drive(op, tStart)
            ops.append([op, tStart])
            return done

        if opening:
            moveTo(closedX, closedZ, 0, -1)
            touch1 = s.clock + (reach - 0.14 if s.clock < 1.2 else 0.16)
            t1 = touch1 + GRIP_SETTLE
            to1 = midA if twoStage else endA
            done1 = driveStep(Obj({"part": partIdx, "action": "open", "from": startA, "to": to1, "pace": 0.92 * pace}),
                t1, 0.14, stanceObj(peakX, peakZ, peakFaceX, peakFaceZ), 1.48, pullHand)
            s.touch(pullHand, merge(gPull, Obj({"from": touch1, "to": done1 + 0.06, "reach": reach, "retreat": ret1,
                "clear": 0.08, "leaveAway": awayPullOpen})))
            addBend(touch1, done1 + 0.06, ret1)

            if twoStage:
                s.standUntil(max(s.clock, done1 + 0.06 + 0.28 * ret1))
                moveTo(pushMidX, pushMidZ, sx * 0.35, -0.94)
                touch2 = s.clock + 0.16
                t2 = touch2 + 0.14
                done2 = driveStep(Obj({"part": partIdx, "action": "open", "from": midA, "to": endA,
                    "pace": 0.90 * pace}), t2, 0.12, stanceObj(foldX, foldZ, foldFaceX, foldFaceZ), 1.50, pushHand)
                s.touch(pushHand, merge(gPush, Obj({"from": touch2, "to": done2 + 0.08, "reach": reach2,
                    "retreat": ret2, "clear": pushClear, "reachAway": awayPush, "leaveAway": awayPush})))
                addBend(touch2, done2 + 0.08, ret2)
                s.standUntil(max(s.clock, done2 + 0.08 + 0.34 * ret2))
            else:
                s.standUntil(max(s.clock, done1 + 0.06 + ret1))
        elif twoStage:
            moveTo(foldX, foldZ, foldFaceX, foldFaceZ)
            touch1 = s.clock + (reach2 - 0.14 if s.clock < 1.2 else 0.16)
            t1 = touch1 + GRIP_SETTLE
            done1 = driveStep(Obj({"part": partIdx, "action": "close", "from": startA, "to": midA,
                "pace": 0.90 * pace}), t1, 0.14, stanceObj(pushMidX, pushMidZ, sx * 0.35, -0.94), 1.50, pushHand)
            s.touch(pushHand, merge(gPush, Obj({"from": touch1, "to": done1 + 0.06, "reach": reach2, "retreat": ret2,
                "clear": pushClear, "reachAway": awayPush, "leaveAway": awayPush})))
            addBend(touch1, done1 + 0.06, ret2)

            s.standUntil(max(s.clock, done1 + 0.06 + 0.28 * ret2))
            moveTo(peakX, peakZ, peakFaceX, peakFaceZ)
            touch2 = s.clock + 0.16
            t2 = touch2 + 0.14
            done2 = driveStep(Obj({"part": partIdx, "action": "close", "from": midA, "to": endA, "pace": 0.92 * pace}),
                t2, 0.12, stanceObj(closedX, closedZ, 0, -1), 1.48, pullHand)
            s.touch(pullHand, merge(gPull, Obj({"from": touch2, "to": done2 + 0.08, "reach": reach, "retreat": ret1,
                "clear": 0.11, "reachAway": awayPullOpen, "leaveAway": awayPull})))
            addBend(touch2, done2 + 0.08, ret1)
            s.standUntil(max(s.clock, done2 + 0.08 + 0.34 * ret1))
        else:
            moveTo(peakX, peakZ, peakFaceX, peakFaceZ)
            touch1 = s.clock + (reach - 0.14 if s.clock < 1.2 else 0.16)
            t1 = touch1 + GRIP_SETTLE
            done1 = driveStep(Obj({"part": partIdx, "action": "close", "from": startA, "to": endA,
                "pace": 0.92 * pace}), t1, 0.14, stanceObj(closedX, closedZ, 0, -1), 1.48, pullHand)
            s.touch(pullHand, merge(gPull, Obj({"from": touch1, "to": done1 + 0.08, "reach": reach, "retreat": ret1,
                "clear": 0.11, "reachAway": awayPullOpen, "leaveAway": awayPull})))
            addBend(touch1, done1 + 0.08, ret1)
            s.standUntil(max(s.clock, done1 + 0.08 + ret1))

    # Take the smallest push-hand retreat clearance at which the leaf is free so build 1.0 stays at 0.05.
    best = None
    lastErr = None
    for pushClear in [0.05, 0.065, 0.08]:
        try:
            rooms = Map()
            def fn(extra, *_):
                s = createScript(figure, win, "shutters open" if opening else "shutters close")
                ops0 = []
                ops1 = []
                # When closing, leave leaf 1 held at `startA` until its turn; when opening, leave leaf 1 at `startA` until its turn.
                doLeaf(s, d0, 0, extra, ops0, True, pushClear)
                doLeaf(s, d1, 1, extra, ops1, False, pushClear)
                done = s.clock
                s.stand(0.75)
                s.look(0, atObj(0, hingeZ, div(h0.y - origin.y, f.scale)).toArray())
                s.look(done - 0.3, atObj(0, -1.8, div(EYE * figure.dims.height - origin.y,
                    f.scale)).toArray() if opening else None)
                if depart > 0:
                    cur = s.at
                    backP = f.direction([0, 0, 1])
                    awaySt = stance(cur.x + backP.x * 0.14, cur.z + backP.z * 0.14, headObj(0, 1))
                    s.steps([awaySt], div(2.0, pace), Obj(count=4, ramp=0.45))
                    s.walk([[awaySt.x, awaySt.z], [awaySt.x + backP.x * depart, awaySt.z + backP.z * depart]],
                        Obj(startYaw=awaySt.yaw, endYaw=awaySt.yaw, pace=1.05 * pace))
                s.mark(Obj(done=done, openLimit=openLimit))
                made = s.plan()
                c = clearance(made)
                rooms.set(made, c.room)
                return merge(Obj(plan=made), c)
            plan = untilClear(fn)
            room = rooms.get(plan)
            free = room > 0.014 or room > 0 and planPasses(plan, ["BODY_IN_SWEEP"])
            if free:
                return plan
            if not best or room > best.room:
                best = Obj(plan=plan, room=room)
        except Error as err:
            lastErr = err
    if best:
        return best.plan
    raise lastErr

# ── Sliding shoji window screen ──────────────────────────────────────────────
def planShojiWindow(figure, win, opts=undefined):
    """Slides one panel of a shoji window (`shoji_screen`) open or closed with a lateral step and
    gentle knee/trunk bend when mounted at a traditional low sill.
    """
    opts = default(opts, Obj())
    part = opts.part
    if part is undefined:
        part = 0
    action = opts.action
    if action is undefined:
        action = "open"
    from_ = opts["from"]
    if from_ is undefined:
        from_ = None
    to = opts.to
    if to is undefined:
        to = None
    approach = opts.approach
    if approach is undefined:
        approach = 1.0
    depart = opts.depart
    if depart is undefined:
        depart = 0
    pace = opts.pace
    if pace is undefined:
        pace = 1
    opInfo = operationOf(win)
    item = get(opInfo, "parts", part)
    need(get(opInfo, "type") == "sliding" and get(item, "frame") == "slider",
        f"planShojiWindow: {text(win.name)} part {text(part)} is not a sliding window panel")
    need(action == "open" or action == "close", f"planShojiWindow: action must be 'open' or 'close' (got {action})")

    slider = anchorsOf(win).slider[item.index]
    h = item.handles[0]
    need(h, f"planShojiWindow: {text(win.name)} panel {text(part)} has no pull")
    opening = action == "open"
    startV = clamp((0 if opening else slider.max) if nil(from_) else from_, 0, slider.max)
    endV = clamp((slider.max if opening else 0) if nil(to) else to, 0, slider.max)
    alongX = got if truthy(got := sign(item.joint.along[0])) else 1
    moveDir = alongX if opening else -alongX
    lead = 1 if moveDir > 0 else 0  # left hand pushes right across front, or right hand pulls right

    k = figure.scale
    src = windowStageHelpers(figure, win)
    f, origin, atObj, wayObj, headObj, stanceObj = src.f, src.origin, src.atObj, src.wayObj, src.headObj, src.stanceObj
    hxStart = h.at[0] + alongX * startV
    hxEnd = h.at[0] + alongX * endV
    standZ = h.at[2] + 0.44 * k
    pullY = h.at[1] * f.scale + origin.y
    lowBend = pullY < 0.92 * k
    drop = clamp((0.94 * k - pullY) * 0.52, 0.06 * k, 0.24 * k) if lowBend else 0
    bow = clamp((1.0 * k - pullY) * 0.45, 0.08, 0.3) if lowBend else 0

    s = createScript(figure, win, "shoji window open" if opening else "shoji window close")
    s0X = hxStart + moveDir * 0.2 * k
    s1X = hxEnd - moveDir * 0.21 * k
    if approach > 0:
        s.walk([wayObj(s0X, standZ + approach), wayObj(s0X, standZ)], Obj(startYaw=headObj(0, -1), endYaw=headObj(0,
            -1), pace=1.0 * pace))
    else:
        s.stand(0.45, stanceObj(s0X, standZ, 0, -1))

    reach = reachSeconds(0.54 * k, 0.76)
    touch = s.clock + reach - (0.4 if approach > 0 else 0.15)
    opSpec = Obj({"part": part, "action": action, "from": startV, "to": endV, "pace": pace})
    op = planOperation(win, opSpec)
    t0 = touch + GRIP_SETTLE

    slideDist = abs(s1X - s0X)
    s.standUntil(max(s.clock, t0 - 0.04))
    if slideDist > 0.05:
        dur = div(max(1.5, op.plan.duration + 0.16, div(slideDist, 0.58 * k)), math.sqrt(pace))
        stepEnd = s.steps([stanceObj(s1X, standZ, moveDir * 0.18, -1)], dur, Obj(count=max(3, math.ceil(div(slideDist,
            0.28 * k))), first=lead, ramp=0.48))
        op = fitOperation(win, opSpec, op, stepEnd - t0 - 0.16)
    done = s.drive(op, t0)
    grip = slideGrip(figure, win, h.index, lead)
    s.touch(lead, merge(grip, Obj({"from": touch, "to": done + 0.12, "reach": reach, "retreat": 0.78, "clear": 0.05})))
    s.standUntil(max(s.clock, done + 0.9))

    if drop > 0.01:
        bendWin = [touch - 0.75, touch - 0.04, done + 0.14, done + 0.95]
        s.bend("sink", div(drop, k), bendWin)
        s.bend("bow", bow * 0.95, bendWin)
        s.bend("pitch", bow * 0.95, bendWin)
    s.look(0, atObj(hxStart, h.at[2], h.at[1]).toArray())
    s.look(touch - reach - 0.25, grip.frame)
    s.look(done + 0.25, None)
    if depart > 0:
        awaySt = stanceObj(s1X, standZ + 0.14, 0, 1)
        s.steps([awaySt], div(2.0, pace), Obj(count=4, ramp=0.45))
        s.walk([[awaySt.x, awaySt.z], wayObj(s1X, standZ + 0.14 + depart)], Obj(startYaw=awaySt.yaw, endYaw=awaySt.yaw,
            pace=1.05 * pace))
    s.mark(Obj(touch=touch, start=t0, done=done))
    return s.plan()

# ── Hatch, curtain-wall vent, and clerestory hopper ──────────────────────────
def planHatchVent(figure, win, opts=undefined):
    """Operates a mashrabiya hatch, curtain-wall top-hung vent (turning its latch lever before pushing
    outward), or clerestory sill-hung hopper. Throws when `guideOperation` finds the handle out of
    reach, as on a high clerestory: working one takes a pole or a step, which is not modelled.
    """
    opts = default(opts, Obj())
    part = opts.part
    if part is undefined:
        part = 0
    action = opts.action
    if action is undefined:
        action = "open"
    from_ = opts["from"]
    if from_ is undefined:
        from_ = None
    to = opts.to
    if to is undefined:
        to = None
    approach = opts.approach
    if approach is undefined:
        approach = 1.0
    depart = opts.depart
    if depart is undefined:
        depart = 0
    pace = opts.pace
    if pace is undefined:
        pace = 1
    opInfo = operationOf(win)
    item = get(opInfo, "parts", part)
    need(item and item.frame == "hinge",
        f"planHatchVent: {text(win.name)} part {text(part)} is not a hinged hatch or vent")
    need(action == "open" or action == "close", f"planHatchVent: action must be 'open' or 'close' (got {action})")

    opening = action == "open"
    hinge = anchorsOf(win).hinge[item.index]
    h = item.handles[0]
    need(h, f"planHatchVent: {text(win.name)} part {text(part)} has no handle")

    k = figure.scale
    src = windowStageHelpers(figure, win)
    f, origin, atObj, wayObj, headObj, stanceObj, floorYObj = src.f, src.origin, src.atObj, src.wayObj, src.headObj, src.stanceObj, src.floorYObj
    openLimit = min(hinge.max, hinge.max * 0.85 if nil(got := to if opening else from_) else got)
    startA = default(from_, 0) if opening else openLimit
    endA = openLimit if opening else default(to, 0)

    g = objectGuide(figure, win, Obj({"part": part, "action": action, "from": startA, "to": endA, "pace": pace,
        "through": False, "floor": floorYObj}))
    # Account for any projecting interior ledge (e.g. curtain-wall convector ledge at z = 0.285).
    ledgeZ = fold(get(win.userData.info, "solids") or [], lambda m, b: max(m, default(b.z1, 0)), 0)
    handleWorldY = h.at[1] * f.scale + origin.y
    maxDirectY = figure.dims.height * 1.12
    needsPole = not g.reach.ok or handleWorldY > maxDirectY

    s = createScript(figure, win, "hatch vent open" if opening else "hatch vent close")
    op = planOperation(win, Obj({"part": part, "action": action, "from": startA, "to": endA, "pace": pace}))

    need(not needsPole,
        f"planHatchVent: {text(win.name)} part {text(part)} is {"above" if handleWorldY - maxDirectY > 0 else "outside"} the reach of {text(figure.name)}; it needs a pole or a step")

    # Direct reach (mashrabiya hatch, low clerestory, or reachable vent).
    lead = 0  # right hand
    highDirect = handleWorldY > 1.48 * k
    standZ = max(ledgeZ + 0.24 * k, h.at[2] + (0.44 if highDirect else 0.38) * k) + (0 if opening else max(0,
        sign(hinge.z[2])) * item.joint.width * abs(math.sin(endA) - math.sin(startA)))
    standX = h.at[0] - 0.08 * k
    if approach > 0:
        s.walk([wayObj(standX, standZ + approach), wayObj(standX, standZ)], Obj(startYaw=headObj(0, -1),
            endYaw=headObj(0, -1), pace=1.0 * pace))
    else:
        s.stand(0.45, stanceObj(standX, standZ, 0, -1))

    reach = reachSeconds(0.56 * k, 1.56 if highDirect else 0.8)
    retreat = 1.78 if highDirect else 0.82
    touch = s.clock + reach - (0.38 if approach > 0 else 0.14)
    t0 = touch + GRIP_SETTLE
    start = t0 + default(op.plan.start, 0)
    done = s.drive(op, t0)

    grip = gripFor(figure, win, h.index, lead, Obj())
    s.touch(lead, merge(grip, Obj({"from": touch, "to": done + 0.12, "reach": reach, "retreat": retreat,
        "clear": 0.06})))
    if opening:
        s.bend("pitch", 0.08, [start - 0.2, start + 0.25, done, done + 0.5])
    # A flap that tilts into the room comes at the face, so the feet give way before it.
    inward = item.joint.width * abs(math.sin(endA) - math.sin(startA)) if sign(hinge.z[2]) > 0 else 0
    endZ = standZ + (1 if opening else -1) * inward
    if inward > 0.05:
        s.standUntil(max(s.clock, start - 0.15))
        s.steps([stanceObj(standX, endZ, 0, -1)], max(1, done - start + 0.1), Obj(count=2,
            first=lead if opening else 1 - lead, ramp=0.45))
    s.standUntil(done + 0.12 + retreat)

    s.look(0, atObj(h.at[0], h.at[2], h.at[1]).toArray())
    s.look(touch - reach - 0.25, grip.frame)
    s.look(done + 0.3, None)
    if depart > 0:
        awaySt = stanceObj(standX, endZ + 0.14, 0, 1)
        s.steps([awaySt], div(2.0, pace), Obj(count=4, ramp=0.45))
        s.walk([[awaySt.x, awaySt.z], wayObj(standX, endZ + 0.14 + depart)], Obj(startYaw=awaySt.yaw, endYaw=awaySt.yaw,
            pace=1.05 * pace))
    s.mark(Obj(touch=touch, turn=t0, start=start, done=done))
    return s.plan()

# ── Drawing a curtain open or closed ─────────────────────────────────────────
def planCurtainDraw(figure, curtain, opts=undefined):
    """Draws a pair of curtains (`curtain`) smoothly open or closed with both hands gripping the
    inner cloth edges along the brass rail.
    """
    opts = default(opts, Obj())
    action = opts.action
    if action is undefined:
        action = "open"
    from_ = opts["from"]
    if from_ is undefined:
        from_ = None
    to = opts.to
    if to is undefined:
        to = None
    approach = opts.approach
    if approach is undefined:
        approach = 1.0
    depart = opts.depart
    if depart is undefined:
        depart = 0
    pace = opts.pace
    if pace is undefined:
        pace = 1
    opInfo = operationOf(curtain)
    need(get(opInfo, "type") == "curtain" and length(opInfo.parts) >= 2,
        f"planCurtainDraw: {text(curtain.name)} is not a curtain pair")
    need(action == "open" or action == "close", f"planCurtainDraw: action must be 'open' or 'close' (got {action})")

    opening = action == "open"
    leftPart = opInfo.parts[0]
    rightPart = opInfo.parts[1]
    sliderL = anchorsOf(curtain).slider[leftPart.index]
    sliderR = anchorsOf(curtain).slider[rightPart.index]
    k = figure.scale
    src = windowStageHelpers(figure, curtain)
    f, origin, atObj, wayObj, headObj, stanceObj = src.f, src.origin, src.atObj, src.wayObj, src.headObj, src.stanceObj

    # Limit simultaneous two-handed sweep to comfortable bilateral arm span (or user-specified travel).
    maxBilateral = min(sliderL.max, sliderR.max, div(0.64 * k, f.scale))
    startV = clamp((0 if opening else maxBilateral) if nil(from_) else from_, 0, min(sliderL.max, sliderR.max))
    endV = clamp((maxBilateral if opening else 0) if nil(to) else to, 0, min(sliderL.max, sliderR.max))

    hL = leftPart.handles[0]
    hR = rightPart.handles[0]
    edgeZ = max(hL.at[2], hR.at[2], 0.145)
    standZ = edgeZ + 0.42 * k

    s = createScript(figure, curtain, "curtain open" if opening else "curtain close")
    if approach > 0:
        s.walk([wayObj(0, standZ + approach), wayObj(0, standZ)], Obj(startYaw=headObj(0, -1), endYaw=headObj(0, -1),
            pace=1.0 * pace))
    else:
        s.stand(0.45, stanceObj(0, standZ, 0, -1))

    reach = reachSeconds(0.54 * k, 0.9)
    touch = s.clock + reach - (0.38 if approach > 0 else 0.14)
    opL = planOperation(curtain, Obj({"part": 0, "action": action, "from": startV, "to": endV, "pace": pace}))
    opR = planOperation(curtain, Obj({"part": 1, "action": action, "from": startV, "to": endV, "pace": pace}))
    t0 = touch + GRIP_SETTLE
    done = max(s.drive(opL, t0), s.drive(opR, t0))

    # Facing -Z toward the curtain, right hand (0) takes the +X (`rightPart`) fold and left hand (1) takes -X (`leftPart`).
    frameR = handleFrame(curtain, hR.index)
    frameL = handleFrame(curtain, hL.index)
    pinchR = pinchOn(figure, frameR, 0.024, Obj(kind="knob", follow=0.45))
    pinchL = pinchOn(figure, frameL, 0.024, Obj(kind="knob", follow=0.45))
    s.touch(0, merge(pinchR, Obj({"from": touch, "to": done + 0.12, "reach": reach, "retreat": 0.85, "clear": 0.06})))
    s.touch(1, merge(pinchL, Obj({"from": touch + 0.03, "to": done + 0.12, "reach": reach, "retreat": 0.85,
        "clear": 0.06})))

    # Subtle step-back as the curtains part wide to open the light cleanly.
    if opening:
        s.standUntil(max(s.clock, t0 + 0.1))
        s.steps([stanceObj(0, standZ + 0.12 * k, 0, -1)], max(1.3, done - t0), Obj(count=2, ramp=0.46))
    s.standUntil(done + 0.95)

    gazeY = hL.at[1]
    s.look(0, atObj(0, edgeZ, gazeY).toArray())
    s.look(done + 0.2, atObj(0, -1.8, div(EYE * figure.dims.height - origin.y, f.scale)).toArray() if opening else None)
    if depart > 0:
        curZ = standZ + 0.12 * k if opening else standZ
        awaySt = stanceObj(0, curZ + 0.14, 0, 1)
        s.steps([awaySt], div(2.0, pace), Obj(count=4, ramp=0.45))
        s.walk([[awaySt.x, awaySt.z], wayObj(0, curZ + 0.14 + depart)], Obj(startYaw=awaySt.yaw, endYaw=awaySt.yaw,
            pace=1.05 * pace))
    s.mark(Obj({"touch": touch, "start": t0, "done": done, "from": startV, "to": endV}))
    return s.plan()

