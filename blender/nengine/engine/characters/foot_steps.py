# SPDX-License-Identifier: MIT
# Translated from src/characters/foot_steps.js. Do not edit.
"""NEngine Foot-by-Foot Turning in Place and Small Steps

Lays calm single steps over any standing pose or movement (idle, work, carrying) and keeps what
the hands do. The weight goes over the standing foot before the other one lifts, the near foot
leads a turn, the far foot turns on its ball and then moves to its place, chest and head go ahead.
"""
import math
from ..js import (JsTypeError, Map, Obj, RangeError, assign, at as js_at, default, div, fields, fixed, freeze_data, get,
    irange, iround, is_finite, is_number, length, map_with, merge, nil, put, set_item, sort, take as js_take, text,
    truthy, undefined)
from . import prop_choreography as _prop_choreography
from ..core import three as T
from ..core.math import clamp, wrapAngle, DEG
from ..kinematics.index import minJerk, LUMBAR_FACET_YAW_CAP
from .figures import RIG, clonePose
from .pose_schema import createPoseBuffer
from .cloth_swing import clothSwingForFigure
from ..validation.proof import withChecked

# Lengths are metres at 1.768 m stature. "Accepted" is a turn of 24 degrees that viewers judged calm,
# "prototype" one measured at three statures and five angles; "estimate" was tuned until the audits pass.
BALL_OFFSET = 0.12  # ball ahead of the ankle; rounded from RIG.ball
WEIGHT_SHIFT = 0.030  # hips towards the standing foot; prototype
CHEST_LEAD = 0.10  # s ahead of the pelvis; prototype
HEAD_LEAD = 0.22  # s ahead of the pelvis; prototype
DEFAULT_LEAD = 0.30  # s weight goes off the near foot; prototype
DEFAULT_FIRST = 0.72  # s near foot; accepted
DEFAULT_SHARE = 0.20  # s both feet down inside a pair; accepted
DEFAULT_SECOND = 0.56  # s far foot; accepted
DEFAULT_SETTLE = 0.35  # s weight back to the middle; prototype
MULTI_STEP_FACTOR = 0.78  # steps in a turn of several pairs; estimate, not judged by viewers
MULTI_SHARE_FACTOR = 0.70  # both feet down in such a turn; estimate
PAIR_GAP = 0.12  # s between pairs; estimate, just above `minRest`
DEFAULT_MOST = 60 * DEG  # per pair of steps; prototype
LIFT_NEAR = 0.024  # accepted
LIFT_FAR = 0.012  # accepted
PITCH_STEP = 0.08  # rad; estimate: the prototype's 0.12 bends the knee past 45 deg over a deep idle
PITCH_BALL = 0.10  # rad heel up while the toes stay level; prototype
OFF_GROUND_EPS = 0.002  # sole height at which the audit calls a foot lifted; estimate
WAY_SAMPLES = 32  # points along the way of the ball; estimate, error under 0.1 mm
PLAN_FPS = 60  # frames a second at which a plan looks at its own legs and fixed hands
LEGS_NEAR = 0.165  # feet closer than this are looked at; legs of feet 0.17 apart keep 8 mm (measured)
# depth left alone: 4 mm of cloth, and 6 mm by which the measure is deeper than the drawn legs (measured)
LEG_ROOM = 0.010
LEG_AIM = 0.006  # depth a detour has to reach, so that the drawn legs end up under 4 mm (measured)
ASIDE_STEP = 0.005  # a detour of the swinging foot grows by this; estimate
ASIDE_MOST = 0.04  # and is no longer small beyond this; estimate
# Half width of a trouser leg by its share of the way, 0 hip, 1 knee, 2 ankle: the drawn links of figures.js.
LEG_WIDTH = [[0, 0.074], [0.14, 0.086], [0.36, 0.092], [0.64, 0.085], [1, 0.069], [1.22, 0.075], [1.44, 0.078], [1.72,
    0.070], [2, 0.063]]
SHOE_WIDTH = 0.038  # half width of a shoe on its inner side (measured on five kinds)
LEG_POINTS = 32  # points along a leg; estimate, error under 1 mm
LEG_FROM = 0.4  # thighs touch at the top in any stance: looked at from 17 cm below the hip on

# Limits of `auditFootSteps()`; lengths at 1.768 m stature. Rejected and accepted are turns viewers judged.
# s; rejected hop steps lasted 0.15 to 0.23 s, accepted 0.56 and 0.72 s
FOOT_STEP_LIMITS = freeze_data(Obj(minStep=0.35,
minRest=0.10,  # s both feet down between steps; rejected hop left 0.067 s
maxLift=0.035,  # m at 1.768 m stature; accepted 2.4 cm, rejected 4.5 cm
maxSlip=0.001,  # m max drift of a standing foot across its whole stand
weightHeight=0.6 * 0.012,  # m at 1.768 m stature above which hips must favour the standing foot
minWeightShare=0.50,  # min projection of hips from lifted foot toward standing foot
maxKnee=45,  # deg max knee flexion (rest ~11 deg, calm step ~39 deg)
# m at 1.768 m stature; beyond what feet set wide apart cost anyway; rejected step turn dipped 2.3 cm
maxHipsDrop=0.012,
maxHandOff=0.002,  # m from hand to its target; estimate, hands within reach are 0.00 mm off
))

# Scratch objects reused inside zero-GC evaluation and audit loops.
_qTurn = T.Quaternion()
_qHand = T.Quaternion()
_footState = [Obj(x=0, y=0, z=0, yaw=0, pitch=0, toeBend=0, planted=True, plantW=1), Obj(x=0, y=0, z=0, yaw=0, pitch=0,
    toeBend=0, planted=True, plantW=1)]
_bodyTmp = Obj(x=0, z=0, yaw=0)

_va = T.Vector3()
_vb = T.Vector3()
_v1 = T.Vector3()
_v2 = T.Vector3()
_hp = T.Vector3()

def s5(t, start=undefined, dur=undefined):
    return (1 if t >= start else 0) if dur <= 0 else minJerk(clamp(div(t - start, dur), 0, 1))

def assertValidFigure(figure, caller):
    if not figure or not figure.dims or not is_finite(figure.dims.scale) or not isinstance(figure.legs,
            list) or length(figure.legs) != 2:
        raise JsTypeError(f"{text(caller)}: expected a NEngine figure")

def assertValidStandingPose(pose, caller):
    if not pose or not truthy(pose.root) or not isinstance(pose.feet,
            list) or length(pose.feet) != 2 or not isinstance(pose.hands, list) or length(pose.hands) != 2:
        raise JsTypeError(f"{text(caller)}: expected a valid standing pose")
    for i in range(2):
        f = js_at(pose.feet, i)
        if not f or not isinstance(f.pos, list) or length(f.pos) < 3 or f.planted is False:
            raise RangeError(f"{text(caller)}: base pose must have both feet planted (foot {i} is not planted)")

def assertBaseFeetStill(baseFn, base0, sampleTimes, caller):
    for k in range(len(sampleTimes)):
        t = sampleTimes[k]
        p = baseFn(t)
        if not p or not isinstance(p.feet, list) or length(p.feet) != 2:
            raise RangeError(f"{text(caller)}: base({fixed(t, 2)}) did not return a valid pose")
        for i in range(2):
            f0 = base0.feet[i]
            f = p.feet[i]
            move = math.hypot(f.pos[0] - f0.pos[0], f.pos[1] - f0.pos[1], f.pos[2] - f0.pos[2])
            turn = abs(wrapAngle((f.yaw or 0) - (f0.yaw or 0)))
            if move > 1e-4 or turn > 1e-4 or bool(f.planted) != bool(f0.planted):
                raise RangeError(f"{text(caller)}: base moves its own foot {i} at t={fixed(t, 2)} s (move {fixed(move * 1000, 2)} mm, turn {fixed(div(turn, DEG), 2)} deg)")

def copyStanding(out, p):
    """`copyPose` plus what it leaves out: shoulders, wrist lock and grips. Allocates nothing."""
    _prop_choreography.copyPose(out, p)
    out.wristLocked = bool(p.wristLocked)
    out.gripTargets = default(p.gripTargets, None)
    out.shoulders = out._pool.shoulders if isinstance(p.shoulders, list) and length(p.shoulders) >= 2 else None
    for i in range(2):
        if out.shoulders:
            out.shoulders[i].elev = get(js_at(p.shoulders, i), "elev") or 0
            out.shoulders[i].protract = get(js_at(p.shoulders, i), "protract") or 0
        out.feet[i].anklePos = None  # it would hold the ankle where the base left it
        h = out.hands[i]
        h.shape = default(p.hands[i].shape, None)
        h.grip = default(p.hands[i].grip, None)
        if p.hands[i].gripAnchor or h.gripAnchor:
            h.gripAnchor = default(p.hands[i].gripAnchor, None)
    return out

def rotXZ(lx, lz, yaw, out):
    """Rotate a 2D point `(lx, lz)` by `yaw` around +Y (Three.js convention: +Z forward, +X left)."""
    c = math.cos(yaw)
    s = math.sin(yaw)
    out[0] = lx * c + lz * s
    out[1] = -lx * s + lz * c

_rotTmp = [0, 0]

def isHeldHand(pose, i):
    """True when a hand is occupied by a prop, grip, wrist lock, or surface constraint."""
    h = pose.hands[i]
    if pose.wristLocked or h.grip or h.gripAnchor or h.hold or truthy(h.quat) or not nil(h.floor):
        return True
    if isinstance(pose.gripTargets, list):
        for k in range(length(pose.gripTargets)):
            if get(js_at(pose.gripTargets, k), "hand") == i:
                return True
    return False

def evalStepFoot(step, u, ballLen, out):
    """Evaluate a single planned step's foot position and yaw at normalized progress `u in [0, 1]`.
    Regular steps follow a circular arc around the moving implied root; `ball: true` steps
    pivot about the ball of the foot in the first half and translate to place in the second.
    """
    if step.ball:
        uYaw = minJerk(clamp(u * 2, 0, 1))
        uPos = minJerk(clamp(u * 2 - 1, 0, 1))
        yaw_2 = step.yaw0 + step.dYaw * uYaw
        bx = step.ball0x + (step.ball1x - step.ball0x) * uPos
        bz = step.ball0z + (step.ball1z - step.ball0z) * uPos
        out.x = bx - ballLen * math.sin(yaw_2)
        out.z = bz - ballLen * math.cos(yaw_2)
        out.yaw = yaw_2
        stepAside(step, u, out)
        return
    m = minJerk(u)
    yaw = step.yaw0 + step.dYaw * m
    rx = step.rx0 + (step.rx1 - step.rx0) * m
    rz = step.rz0 + (step.rz1 - step.rz0) * m
    rotXZ(step.localX, step.localZ, yaw, _rotTmp)
    out.x = rx + _rotTmp[0]
    out.z = rz + _rotTmp[1]
    out.yaw = yaw
    stepAside(step, u, out)

def stepAside(step, u, out):
    """The detour round the standing leg, if the step has one: largest in the middle, gone at both ends."""
    if not step.aside:
        return
    m = step.aside * math.sin(math.pi * minJerk(u)) ** 2
    out.x += m * step.asideX
    out.z += m * step.asideZ

def measureBallPath(step, ballLen):
    """Integrate horizontal path length of the ball of the foot over one step."""
    tmp = Obj(x=0, z=0, yaw=0)
    total = 0
    prevX = 0
    prevZ = 0
    for i in range(WAY_SAMPLES + 1):
        evalStepFoot(step, div(i, WAY_SAMPLES), ballLen, tmp)
        bx = tmp.x + ballLen * math.sin(tmp.yaw)
        bz = tmp.z + ballLen * math.cos(tmp.yaw)
        if i > 0:
            total += math.hypot(bx - prevX, bz - prevZ)
        prevX = bx
        prevZ = bz
    return total

def legWidth(share, *_):
    i = 1
    while i < len(LEG_WIDTH) - 1 and share > LEG_WIDTH[i][0]:
        i += 1
    a, wa = js_take(js_at(LEG_WIDTH, i - 1), 2)
    b, wb = js_take(LEG_WIDTH[i], 2)
    return wa + div((wb - wa) * (share - a), b - a)

def legsDepth(figure):
    """How deep (m) the legs and shoes of the posed figure are in each other; below 0 the gap between them."""
    figure.root.updateWorldMatrix(True, True)
    s = figure.dims.scale
    fill = 0.94 + 0.06 * default(figure.build, 1)  # as figures.js widens a leg with the build
    def fn(leg):
        hip = leg.start.getWorldPosition(T.Vector3())
        knee = leg.mid.clone().applyMatrix4(figure.body.matrixWorld)
        ankle = leg.end.getWorldPosition(T.Vector3())
        points = []
        for k in range(LEG_POINTS + 1):
            share = LEG_FROM + (2 - LEG_FROM) * k / LEG_POINTS
            at = hip.clone().lerp(knee, share) if share < 1 else knee.clone().lerp(ankle, share - 1)
            points.append(Obj(at=at, r=legWidth(share) * fill * s))
        z = -0.02
        while z < 0.16:
            # heel at -0.06, tip at 0.195
            points.append(Obj(at=T.Vector3(0, SHOE_WIDTH - RIG.ankleY, z).applyMatrix4(leg.end.matrixWorld),
                r=SHOE_WIDTH * s))
            z += 0.0175
        return points
    legs = [fn(v) for v in figure.legs]
    depth = -math.inf
    for a in legs[0]:
        for b in legs[1]:
            depth = max(depth, a.r + b.r - a.at.distanceTo(b.at))
    return depth

def planFootSteps(figure, base, steps, options=undefined):
    """Plan explicit alternating or single small foot steps laid over `base`.

    @param {object} figure - NEngine figure.
    @param {object|function} base - Standing pose or `(t) => pose` that leaves both feet still.
    @param {Array<{foot: 0|1, at: number, take: number, x?: number, z?: number, yaw?: number, lift?: number, ball?: boolean}>} steps
    @param {object} [options]
    @param {[boolean, boolean]} [options.fixedHands] - Hands kept fixed in stage space (e.g. on a railing);
      refused when the steps take one out of reach.
    @param {number} [options.lead] - Weight-shift lead time before the first step (default 0.30 s).
    @param {number} [options.settle] - Weight-return settle time after the last step (default 0.35 s).
    @param {number} [options.chestLead] - Chest heading lead in seconds (default 0.10 s).
    @param {number} [options.headLead] - Head heading lead in seconds (default 0.22 s).
    @param {number} [options.legRoom] - Depth (m at 1.768 m stature) at which a swinging foot goes round the standing leg (default 0.010).
    @returns {Readonly<{ duration: number, steps: ReadonlyArray, landings: ReadonlyArray, pose: function }>}
    """
    if options is undefined:
        options = Obj()
    assertValidFigure(figure, "planFootSteps")
    if not isinstance(steps, list):
        raise JsTypeError("planFootSteps: expected an array of steps")

    isBaseFn = callable(base)
    first = base(0) if isBaseFn else base
    assertValidStandingPose(first, "planFootSteps")
    base0 = clonePose(first) if isBaseFn else first  # a function may hand back one buffer again and again

    fixedHands = default(options.fixedHands, [False, False])
    leadWin = default(options.lead, DEFAULT_LEAD)
    settleWin = default(options.settle, DEFAULT_SETTLE)
    chestLeadOpt = default(options.chestLead, CHEST_LEAD)
    headLeadOpt = default(options.headLead, HEAD_LEAD)
    legRoom = default(options.legRoom, LEG_ROOM)
    for v in [leadWin, settleWin, chestLeadOpt, headLeadOpt, legRoom]:
        if not (is_finite(v) and v >= 0):
            raise RangeError("planFootSteps: lead, settle, chestLead, headLead and legRoom must be non-negative finite numbers")

    def fn(s, idx):
        def bad(what):
            raise RangeError(f"planFootSteps: step {text(idx)} has invalid {text(what)}={text(get(s, what))}")
        if get(s, "foot") != 0 and get(s, "foot") != 1:
            bad("foot")
        if not (is_finite(s.at) and s.at >= 0):
            bad("at")
        if not (is_finite(s.take) and s.take > 0):
            bad("take")
        for k in ["x", "z", "yaw"]:
            if js_at(s, k) is not undefined and not is_finite(s[k]):
                bad(k)
        ball = bool(s.ball)
        lift = (LIFT_FAR if ball else LIFT_NEAR) if nil(s.lift) else s.lift
        if not (is_finite(lift) and lift >= 0):
            bad("lift")
        return Obj(idx=idx, foot=s.foot, at=s.at, take=s.take, end=s.at + s.take, x=s.x, z=s.z, yaw=s.yaw, lift=lift,
            ball=ball)
    raw = map_with(steps, fn)

    lastByFoot = [None, None]
    for s in raw:
        prev = js_at(lastByFoot, s.foot)
        if prev and not s.at > prev.at:
            raise RangeError(f"planFootSteps: step {text(prev.idx)} (foot {text(prev.foot)}, at {text(prev.at)} s) and step {text(s.idx)} (foot {text(s.foot)}, at {text(s.at)} s) are on the same foot without a later start")
        put(lastByFoot, s.foot, s)

    # Check pairwise time overlap, naming both offending steps.
    for i in range(len(raw)):
        for j in range(i + 1, len(raw)):
            a = raw[i]
            b = raw[j]
            if a.at < b.end - 1e-9 and b.at < a.end - 1e-9:
                raise RangeError(f"planFootSteps: step {text(a.idx)} (foot {text(a.foot)}, {fixed(a.at, 3)}..{fixed(a.end, 3)} s) overlaps step {text(b.idx)} (foot {text(b.foot)}, {fixed(b.at, 3)}..{fixed(b.end, 3)} s)")

    ordered = sort(raw[:], lambda a, b: a.at - b.at)
    scale = figure.dims.scale
    ballLen = BALL_OFFSET * scale
    r0x = base0.root.x if truthy(base0.root.x) else 0
    r0y = base0.root.y if truthy(base0.root.y) else 0
    r0z = base0.root.z if truthy(base0.root.z) else 0
    r0Yaw = base0.root.yaw or 0

    duration = ordered[len(ordered) - 1].end + settleWin if len(ordered) else default(options.duration, 0)

    if isBaseFn:
        probes = [0, duration]
        span = max(duration, 0.5)
        count = max(8, math.ceil(span / 0.15))
        for k in range(1, count):
            probes.append(span * k / count)
        for s in ordered:
            probes.extend([s.at, s.at + 0.5 * s.take, s.end])
        assertBaseFeetStill(base, base0, probes, "planFootSteps")

    # Initial foot-local offsets from root0 so each step implies a root placement cleanly.
    def fn_2(i):
        f = base0.feet[i]
        yaw = f.yaw or 0
        dx = f.pos[0] - r0x
        dz = f.pos[2] - r0z
        c = math.cos(yaw)
        sn = math.sin(yaw)
        # Inverse of rotXZ: local vector from root0 to foot i in foot i's own yaw frame.
        localX = dx * c - dz * sn
        localZ = dx * sn + dz * c
        return Obj(x=f.pos[0], y=f.pos[1], z=f.pos[2], yaw=yaw, localX=localX, localZ=localZ)
    initFeet = [fn_2(v) for v in [0, 1]]

    # Track cumulative foot state (unwrapped yaw and implied root) across steps.
    curFoot = [Obj(x=f.x, z=f.z, yaw=f.yaw, rx=r0x, rz=r0z, dYawTotal=0) for f in initFeet]
    compiled = []

    for s in ordered:
        cur = curFoot[s.foot]
        init = initFeet[s.foot]
        x1 = cur.x if s.x is undefined else s.x
        z1 = cur.z if s.z is undefined else s.z
        yaw1 = cur.yaw if s.yaw is undefined else s.yaw
        dYaw = yaw1 - cur.yaw

        rotXZ(init.localX, init.localZ, yaw1, _rotTmp)
        rx1 = x1 - _rotTmp[0]
        rz1 = z1 - _rotTmp[1]

        ball0x = cur.x + ballLen * math.sin(cur.yaw)
        ball0z = cur.z + ballLen * math.cos(cur.yaw)
        ball1x = x1 + ballLen * math.sin(yaw1)
        ball1z = z1 + ballLen * math.cos(yaw1)

        rec = Obj(foot=s.foot, at=s.at, take=s.take, end=s.end, yaw0=cur.yaw, x=x1, z=z1, yaw=yaw1, dYaw=dYaw,
            dYawStart=cur.dYawTotal, dYawEnd=cur.dYawTotal + dYaw, rx0=cur.rx, rz0=cur.rz, rx1=rx1, rz1=rz1,
            localX=init.localX, localZ=init.localZ, ball0x=ball0x, ball0z=ball0z, ball1x=ball1x, ball1z=ball1z,
            lift=s.lift, ball=s.ball, aside=0, asideX=0, asideZ=0)
        compiled.append(rec)

        cur.x = x1
        cur.z = z1
        cur.yaw = yaw1
        cur.rx = rx1
        cur.rz = rz1
        cur.dYawTotal += dYaw

    # Split compiled steps by foot for O(steps) zero-GC lookup.
    byFoot = [[s for s in compiled if s.foot == 0], [s for s in compiled if s.foot == 1]]

    # Ramps of the weight (`w`, -1 over foot 0 to 1 over foot 1) and of how far the steps rule the hips
    # (`env`, 0 to 1). A ramp runs 0.08 to 0.10 s into the step, as in the prototype; the shares of a step
    # (0.14, 0.20, 0.22, 0.78) and the 0.26 s of a change are estimates that keep the pelvis inside
    # `auditMotionEnvelope()` and both feet low while the weight crosses.
    weightRamps = []
    envRamps = []
    if len(compiled) > 0:
        paceScale = leadWin / DEFAULT_LEAD
        settleScale = settleWin / DEFAULT_SETTLE
        last = 0

        for k in range(len(compiled)):
            s = compiled[k]
            to = -1 if s.foot else 1  # foot 1 lifts -> stand on foot 0 (-X); foot 0 lifts -> stand on foot 1 (+X)
            if k == 0:
                pre = min(leadWin, s.at)
                post = min(0.08 * paceScale, 0.22 * s.take)
                t0 = s.at - pre
                dur = pre + post
                weightRamps.append(Obj(start=t0, dur=dur, delta=to))
                envRamps.append(Obj(start=t0, dur=dur, delta=1))
                last = to
            else:
                prev = js_at(compiled, k - 1)
                gap = s.at - prev.end
                if gap >= settleWin + leadWin and settleWin > 0 and leadWin > 0:
                    # Long rest between bouts: settle back to center, then load before the next bout.
                    tailPre_2 = min(0.10 * settleScale, 0.20 * prev.take)
                    weightRamps.append(Obj(start=prev.end - tailPre_2, dur=settleWin + tailPre_2, delta=-last))
                    envRamps.append(Obj(start=prev.end - tailPre_2, dur=settleWin + tailPre_2, delta=-1))
                    nextPost = min(0.08 * paceScale, 0.22 * s.take)
                    weightRamps.append(Obj(start=s.at - leadWin, dur=leadWin + nextPost, delta=to))
                    envRamps.append(Obj(start=s.at - leadWin, dur=leadWin + nextPost, delta=1))
                    last = to
                elif to != last:
                    # Alternating step: start transferring weight early enough to keep pelvis acceleration calm
                    # while ensuring both feet stay below 60% of 1.2 cm during the crossover.
                    post = min(0.10 * paceScale, 0.22 * s.take)
                    wantDur = 0.26 * paceScale
                    early = min(max(0, wantDur - (gap + post)), 0.14 * prev.take)
                    t0 = max(prev.at + 0.78 * prev.take, prev.end - early)
                    dur = max(1e-6, s.at + post - t0)
                    weightRamps.append(Obj(start=t0, dur=dur, delta=to - last))
                    last = to

        finalStep = compiled[len(compiled) - 1]
        tailPre = min(0.10 * settleScale, 0.20 * finalStep.take)
        tailStart = finalStep.end - tailPre
        tailDur = settleWin + tailPre
        weightRamps.append(Obj(start=tailStart, dur=tailDur, delta=-last))
        envRamps.append(Obj(start=tailStart, dur=tailDur, delta=-1))

    # Clamp chest/head leads when the first step begins early so pose(0) starts smoothly at base(0).
    firstAt = compiled[0].at if len(compiled) else 0
    chestLead = min(chestLeadOpt, firstAt) if len(compiled) else 0
    headLead = min(headLeadOpt, firstAt) if len(compiled) else 0

    def evalBody(t, outBody):
        """Evaluate smooth body heading delta and implied root position at time `t` (zero-GC)."""
        outBody.x = outBody.z = outBody.yaw = 0
        for i in range(2):
            rx = r0x
            rz = r0z
            dy = 0
            for s in byFoot[i]:
                if t <= s.at:
                    break
                m = 1 if t >= s.end else minJerk(div(t - s.at, s.take))
                rx = s.rx1 if m == 1 else s.rx0 + (s.rx1 - s.rx0) * m
                rz = s.rz1 if m == 1 else s.rz0 + (s.rz1 - s.rz0) * m
                dy = s.dYawEnd if m == 1 else s.dYawStart + s.dYaw * m
            outBody.x += 0.5 * rx
            outBody.z += 0.5 * rz
            outBody.yaw += 0.5 * dy

    def evalFoot(i, t, outF):
        """Evaluate foot `i` state at time `t` into `_footState[i]` (zero-GC)."""
        list_ = byFoot[i]
        init = initFeet[i]
        x = init.x
        z = init.z
        yaw = init.yaw
        active = None
        u = 0
        for k in range(len(list_)):
            s = list_[k]
            if t >= s.end:
                x = s.x
                z = s.z
                yaw = s.yaw
            elif t > s.at:
                active = s
                u = div(t - s.at, s.take)
                evalStepFoot(s, u, ballLen, outF)
                x = outF.x
                z = outF.z
                yaw = outF.yaw
                break
            else:
                break
        up = 0
        plantW = 1
        if active:
            sUp = math.sin(math.pi * minJerk(u))
            up = sUp * sUp
            # Lets go of the reach of the standing leg at lift-off and takes it back at landing; 0.45 is an estimate.
            plantW = 1 - minJerk(clamp(u / 0.45, 0, 1)) + minJerk(clamp((u - 0.55) / 0.45, 0, 1))
        outF.x = x
        outF.y = init.y + (active.lift * scale * up if active else 0)
        outF.z = z
        outF.yaw = yaw
        outF.pitch = (PITCH_BALL if active.ball else PITCH_STEP) * up if active else 0
        outF.toeBend = outF.pitch if active and active.ball else 0
        outF.planted = not active
        outF.plantW = plantW

    hipX = RIG.hipX * scale
    legStand = figure.dims.legStand
    ankleH = figure.dims.ankle
    baseHipDy = get(base0.hips, "dy") or 0
    _clothBodyTmp = Obj(x=0, z=0, yaw=0)
    def evalClothPelvis(tau=undefined, scratch=undefined, *_):
        tc = clamp(tau, 0, duration)
        evalBody(tc, _clothBodyTmp)
        yaw = r0Yaw + _clothBodyTmp.yaw
        wLat = 0
        for k in range(len(weightRamps)):
            rm = weightRamps[k]
            wLat += rm.delta * s5(tc, rm.start, rm.dur)
        lat = wLat * WEIGHT_SHIFT * scale
        cs = math.cos(yaw)
        sn = math.sin(yaw)
        o = scratch or Obj(x=0, y=0, z=0, yaw=0)
        o.x = _clothBodyTmp.x + lat * cs
        o.y = r0y + baseHipDy
        o.z = _clothBodyTmp.z - lat * sn
        o.yaw = yaw
        if truthy(o.pos):
            put(o.pos, 0, o.x)
            put(o.pos, 1, o.y)
            put(o.pos, 2, o.z)
        return o

    def pose(t=undefined, out=None, *_):
        """Evaluate the complete figure pose at time `t`, writing into `out` when provided (zero-GC)."""
        dst = out or createPoseBuffer()
        src = base(t) if isBaseFn else base0
        copyStanding(dst, src)

        if len(compiled) == 0:
            return dst

        evalBody(t, _bodyTmp)
        bodyYaw = _bodyTmp.yaw
        rx = _bodyTmp.x
        rz = _bodyTmp.z
        evalBody(t + chestLead, _bodyTmp)
        chest = _bodyTmp.yaw - bodyYaw
        evalBody(t + headLead, _bodyTmp)
        eyes = _bodyTmp.yaw - bodyYaw - chest

        dst.root.x = rx
        dst.root.y = r0y
        dst.root.z = rz
        dst.root.yaw = r0Yaw + bodyYaw

        # Feet targets.
        for i in range(2):
            f = _footState[i]
            evalFoot(i, t, f)
            df = dst.feet[i]
            put(df.pos, 0, f.x)
            put(df.pos, 1, f.y)
            put(df.pos, 2, f.z)
            df.yaw = f.yaw
            df.pitch = (src.feet[i].pitch or 0) + f.pitch
            df.toeBend = (src.feet[i].toeBend or 0) + f.toeBend
            df.planted = f.planted
            df.rocker = 2 if f.planted else 0

        # Weight transfer over the standing foot, blending out any conflicting idle hip sway while stepping.
        w = 0
        for k in range(len(weightRamps)):
            rm = weightRamps[k]
            w += rm.delta * s5(t, rm.start, rm.dur)
        env = 0
        for k in range(len(envRamps)):
            rm = envRamps[k]
            env += rm.delta * s5(t, rm.start, rm.dur)
        env = clamp(env, 0, 1)
        srcHipsDx = get(src.hips, "dx") or 0
        dst.hips.dx = (1 - env) * srcHipsDx + w * WEIGHT_SHIFT * scale

        # Hands carried along in stage space unless pinned by `fixedHands`.
        # They turn about the root as far as the chest has turned: with the pelvis instead, the chest
        # would turn into the forearms. Hanging hands also keep 3 cm clear of the shifted hip (0.030 and
        # 0.005 are estimates; they go back to 0 with the weight).
        cosChest = math.cos(bodyYaw + chest)
        sinChest = math.sin(bodyYaw + chest)
        rootC = math.cos(dst.root.yaw)
        rootS = math.sin(dst.root.yaw)
        _qTurn.set(0, math.sin(0.5 * (bodyYaw + chest)), 0, math.cos(0.5 * (bodyYaw + chest)))
        for i in range(2):
            if js_at(fixedHands, i):
                continue
            h = dst.hands[i]
            hx = h.pos[0] - r0x
            hz = h.pos[2] - r0z
            put(h.pos, 0, rx + hx * cosChest + hz * sinChest)
            put(h.pos, 2, rz - hx * sinChest + hz * cosChest)
            if isHeldHand(src, i):
                if truthy(h.quat):
                    _qHand.set(h.quat[0], h.quat[1], h.quat[2], h.quat[3]).premultiply(_qTurn)
                    h.quat[0] = _qHand.x
                    h.quat[1] = _qHand.y
                    h.quat[2] = _qHand.z
                    h.quat[3] = _qHand.w
            else:
                side = 1 if i else -1
                lat = -env * srcHipsDx + (0.005 * w + 0.030 * side * w * w) * scale
                h.pos[0] += lat * rootC
                h.pos[2] -= lat * rootS

        # Give slightly at the knees only if a wide stance would otherwise over-extend a planted leg.
        maxDrop = 0
        for i in range(2):
            f = _footState[i]
            if f.plantW <= 0:
                continue
            side = 1 if i else -1
            hxLocal = dst.hips.dx + side * hipX
            hzLocal = dst.hips.dz
            hx = rx + hxLocal * rootC + hzLocal * rootS
            hz = rz - hxLocal * rootS + hzLocal * rootC
            dh = math.hypot(f.x - hx, f.z - hz)
            maxDy = f.y - r0y + ankleH + math.sqrt(max(0, legStand * legStand - dh * dh))
            drop = max(0, dst.hips.dy - maxDy) * f.plantW
            if drop > maxDrop:
                maxDrop = drop
        dst.hips.dy -= maxDrop

        # Chest and head lead on top of the base; the split 0.14 lumbar, 0.86 thoracic is the one of figures.js.
        dst.spine.yaw += chest
        dst.head.yaw += eyes
        if dst.spineDistribution and chest != 0:
            sd = dst.spineDistribution
            rawLumb = sd.lumbar.yaw + 0.14 * chest
            clampedLumb = clamp(rawLumb, -LUMBAR_FACET_YAW_CAP, LUMBAR_FACET_YAW_CAP)
            overflow = rawLumb - clampedLumb
            sd.lumbar.yaw = clampedLumb
            sd.thoracic.yaw += 0.86 * chest + overflow

        dst.garmentLag = clothSwingForFigure(figure, evalClothPelvis, t, None, dst._pool.garmentLag if dst._pool
            else None)

        return dst

    def keepLegsClear():
        """Leads a swinging foot a little round the standing leg where the two would meet, and refuses what that
        does not cure. Legs that touch in the base already may stay as close as they are.
        """
        def near(list_, *_):
            return [t for t in list_ if feetApart(t) < LEGS_NEAR * scale]
        def deepest(list_):
            worst = Obj(depth=-math.inf, t=0)
            def fn(t=undefined, *_):
                depth = legsDepth(figure)
                if depth > worst.depth:
                    assign(worst, Obj(depth=depth, t=t))
            lookAt(list_, fn)
            return worst
        if not len(compiled) or not len(near(framesOf(0, duration))):
            return
        touching = deepest([0]).depth + 0.001
        room = max(legRoom * scale, touching)
        aim = max(LEG_AIM * scale, touching)
        refused = None
        k_2 = 0
        while k_2 < len(compiled) and not refused:
            s = compiled[k_2]
            # with the rest after it
            own = near(framesOf(s.at if k_2 else 0, compiled[k_2 + 1].at if k_2 + 1 < len(compiled) else duration))
            left = deepest(own)
            if left.depth <= room:
                k_2 += 1
                continue
            evalFoot(0, left.t, _footState[0])
            evalFoot(1, left.t, _footState[1])
            swing = _footState[s.foot]
            stand = js_at(_footState, 1 - s.foot)
            apart = got if truthy(got := math.hypot(swing.x - stand.x, swing.z - stand.z)) else 1
            s.asideX = (swing.x - stand.x) / apart
            s.asideZ = (swing.z - stand.z) / apart
            while left.depth > aim and s.aside < ASIDE_MOST * scale - 1e-9:
                s.aside += ASIDE_STEP * scale
                left = deepest(own)
            if left.depth > aim:
                refused = merge(left, k=k_2)
            k_2 += 1
        if not refused:
            return
        depth, t, k = refused.depth, refused.t, refused.k
        raise RangeError(f"planFootSteps: step {text(k)} (foot {text(compiled[k].foot)}) takes the legs {fixed(depth * 1000, 0)} mm into each other at {fixed(t, 2)} s, "
            + "even with a small detour; turn less per pair of steps (`most`), lead with the foot on the side of the turn, or stand wider")

    def feetApart(t):
        """Distance between the feet, ankle or ball, whichever is nearest."""
        least = math.inf
        a, b = js_take(_footState, 2)
        evalFoot(0, t, a)
        evalFoot(1, t, b)
        for i in [0, ballLen]:
            for j in [0, ballLen]:
                least = min(least, math.hypot(a.x + i * math.sin(a.yaw) - b.x - j * math.sin(b.yaw),
                    a.z + i * math.cos(a.yaw) - b.z - j * math.cos(b.yaw)))
        return least

    def framesOf(from_, to):
        list_ = []
        for f in irange(math.ceil(from_ * PLAN_FPS), to * PLAN_FPS, last=True):
            list_.append(div(f, PLAN_FPS))
        return list_

    def lookAt(times, see=undefined, *_):
        """Poses the figure at each of `times`, without draping its cloth, and puts it back."""
        before = figure.pose
        buf = createPoseBuffer()
        def fn(*_):
            for t in times:
                figure.applyPose(pose(t, buf))
                see(t)
            if before:
                figure.applyPose(before)
        _prop_choreography.tryPoses(figure, fn)

    keepLegsClear()

    def assertHandsReach():
        """A hand that is to stay at its place must reach it all the time."""
        worst = [Obj({"off": 0, "turn": 0, "from": None}) for _ in [0, 1]]
        def fn(t=undefined, *_):
            for i in [0, 1]:
                residual = figure.state.hands[i].residual
                if not js_at(fixedHands, i) or residual <= FOOT_STEP_LIMITS.maxHandOff:
                    continue
                evalBody(t, _bodyTmp)
                turn = div(_bodyTmp.yaw, DEG)
                if nil(worst[i]["from"]):
                    worst[i]["from"] = turn
                if residual > worst[i].off:
                    assign(worst[i], Obj(off=residual, turn=turn))
        lookAt(framesOf(0, duration), fn)
        for i, item in enumerate(worst):
            off = item.off
            turn = item.turn
            from_ = item["from"]
            if off:
                raise RangeError(f"planFootSteps: the fixed {"left" if i else "right"} hand ({text(i)}) cannot stay at its place: {fixed(off * 1000, 0)} mm are missing when the body has turned {fixed(turn, 0)} deg, out of reach from {fixed(from_, 0)} deg on")

    if js_at(fixedHands, 0) or js_at(fixedHands, 1):
        assertHandsReach()

    return freeze_data(Obj(duration=duration, steps=freeze_data([freeze_data(Obj(foot=it.foot, at=it.at, take=it.take,
        x=it.x, z=it.z, yaw=it.yaw, lift=it.lift, ball=it.ball)) for it in compiled]),
        landings=freeze_data([freeze_data(Obj(t=s.end, foot=s.foot, position=freeze_data([s.x, initFeet[s.foot].y,
        s.z]), way=measureBallPath(s, ballLen))) for s in compiled]), pose=pose))

def planTurnInPlace(figure, base, to, options=undefined):
    """Plan a calm foot-by-foot turn in place laid over `base`.

    @param {object} figure - NEngine figure.
    @param {object|function} base - Standing pose or `(t) => pose` that leaves both feet still.
    @param {number|[number, number]} to - Relative turn angle in radians, or stage `[x, z]` point to face.
    @param {object} [options]
    @param {number} [options.pace=1] - Speed multiplier (> 1 turns faster).
    @param {number} [options.most=Math.PI/3] - Max radians turned per pair of steps (default 60 deg).
    @param {0|1} [options.lead] - Leading foot (default: the near foot on the side of the turn).
    @param {number} [options.start=0] - Start time in seconds.
    @param {[boolean, boolean]} [options.fixedHands] - Hands kept fixed in stage space; refused out of reach.
    @returns {Readonly<{ duration: number, steps: ReadonlyArray, landings: ReadonlyArray, pose: function }>}
    """
    if options is undefined:
        options = Obj()
    assertValidFigure(figure, "planTurnInPlace")
    isBaseFn = callable(base)
    base0 = base(0) if isBaseFn else base
    assertValidStandingPose(base0, "planTurnInPlace")

    pace, most, lead, start, fixedHands = fields(options, pace=1, most=DEFAULT_MOST, lead=None, start=0,
        fixedHands=[False, False])

    if not is_finite(pace) or pace <= 0:
        raise RangeError(f"planTurnInPlace: pace must be positive (got {text(pace)})")
    if not is_finite(most) or most <= 0:
        raise RangeError(f"planTurnInPlace: most must be positive (got {text(most)})")
    if not is_finite(start) or start < 0:
        raise RangeError(f"planTurnInPlace: start must be non-negative (got {text(start)})")
    if lead is not None and lead != 0 and lead != 1:
        raise RangeError(f"planTurnInPlace: lead must be 0 or 1 (got {text(lead)})")

    angle = undefined
    if is_number(to):
        if not is_finite(to):
            raise RangeError(f"planTurnInPlace: angle must be finite (got {text(to)})")
        angle = to
    elif isinstance(to, list) and len(to) == 2 and is_finite(to[0]) and is_finite(to[1]):
        dx = to[0] - (base0.root.x if truthy(base0.root.x) else 0)
        dz = to[1] - (base0.root.z if truthy(base0.root.z) else 0)
        if math.hypot(dx, dz) < 1e-6:
            raise RangeError("planTurnInPlace: target point coincides with the figure root")
        angle = wrapAngle(math.atan2(dx, dz) - (base0.root.yaw or 0))
    else:
        raise RangeError("planTurnInPlace: expected a finite angle in radians or stage point [x, z]")

    if abs(angle) < 1e-9:
        return planFootSteps(figure, base, [], Obj(duration=start, fixedHands=fixedHands))

    pairs = max(1, math.ceil(div(abs(angle), most) - 1e-9))
    first = DEFAULT_FIRST
    share = DEFAULT_SHARE
    second = DEFAULT_SECOND
    if pairs > 1:
        first *= MULTI_STEP_FACTOR
        share *= MULTI_SHARE_FACTOR
        second *= MULTI_STEP_FACTOR

    invPace = div(1, pace)
    first *= invPace
    share *= invPace
    second *= invPace
    gap = PAIR_GAP * invPace
    leadWin = DEFAULT_LEAD * invPace
    settleWin = DEFAULT_SETTLE * invPace
    near = lead if lead is not None else 1 if angle >= 0 else 0
    far = 1 - near

    r0x = base0.root.x if truthy(base0.root.x) else 0
    r0z = base0.root.z if truthy(base0.root.z) else 0
    def about(p, a):
        c = math.cos(a)
        s = math.sin(a)
        dx = p[0] - r0x
        dz = p[2] - r0z
        return [r0x + dx * c + dz * s, r0z - dx * s + dz * c]

    steps = []
    one = first + share + second
    t0 = start + leadWin
    for i in range(pairs):
        aStart = t0 + i * (one + gap)
        aEnd = div(i + 1, pairs) * angle
        pNear = about(base0.feet[near].pos, aEnd)
        pFar = about(base0.feet[far].pos, aEnd)
        steps.extend([Obj(foot=near, at=aStart, take=first, x=pNear[0], z=pNear[1],
            yaw=(base0.feet[near].yaw or 0) + aEnd, lift=LIFT_NEAR, ball=False), Obj(foot=far,
            at=aStart + first + share, take=second, x=pFar[0], z=pFar[1], yaw=(base0.feet[far].yaw or 0) + aEnd,
            lift=LIFT_FAR, ball=True)])

    return planFootSteps(figure, base, steps, Obj(fixedHands=fixedHands, lead=leadWin, settle=settleWin,
        chestLead=CHEST_LEAD * min(1, invPace), headLead=HEAD_LEAD * min(1, invPace)))

# ── Audit ────────────────────────────────────────────────────────────────────
def pct(v):
    return f"{fixed(v * 100, 0)} %"

def cm(v):
    return f"{fixed(v * 100, 1)} cm"
SAYS = Obj(FEET_TOGETHER=lambda *_: "has both feet off the ground", STEP_HURRIED=lambda v=undefined,
    *_: f"takes a step in no more than {fixed(v.measured, 3)} s (at least {text(v.required)} s)",
    NO_REST_BETWEEN=lambda v=undefined,
    *_: f"has both feet down for less than {fixed(v.measured, 3)} s between steps (at least {text(v.required)} s)",
    FOOT_HIGH=lambda v=undefined, *_: f"lifts {cm(v.measured)} (at most {cm(v.required)})",
    FOOT_SLIPS=lambda v=undefined,
    *_: f"slips {fixed(v.measured * 1000, 2)} mm while it stands (at most {text(v.required * 1000)} mm)",
    WEIGHT_WRONG=lambda v=undefined,
    *_: f"is lifted with the hips only {pct(v.measured)} of the way to the standing foot (at least {pct(v.required)})",
    KNEES_BEND=lambda v=undefined, *_: f"knee bends {fixed(v.measured, 1)} deg (at most {text(v.required)})",
    HIPS_DROP=lambda v=undefined, *_: f"hips drop {cm(v.measured)} (at most {cm(v.required)})",
    HAND_OFF_PLACE=lambda v=undefined,
    *_: f"hand is {fixed(v.measured * 1000, 0)} mm off its place (at most {text(v.required * 1000)} mm)")

def auditFootSteps(figure, plan, opts=undefined):
    """Looks at every frame of the posed figure, not at the plan. It is for turns and small steps on the
    spot on level ground, which begin with both feet down: each foot's height on the first frame is its ground, whatever
    `root.y` does. The rolling heel of a walk counts as slipping here.

    @param {object} figure - NEngine figure.
    @param {object} plan - A plan, or only `{ duration }` when `observe` is given.
    @param {object} [options]
    @param {number} [options.fps=60]
    @param {function|null} [options.observe=null] - `(t, frame) => pose | void` in place of `plan.pose`;
      without a returned pose it has posed the figure itself.
    @returns {object} `{ ok, violations, warnings, checked: { frames, steps } }`; a finding is
      `{ code, id, frame, until?, measured, required, message }`.
    """
    fps, observe = fields(opts, fps=60, observe=None)
    assertValidFigure(figure, "auditFootSteps")
    if not (is_finite(fps) and fps > 0):
        raise RangeError(f"auditFootSteps: fps must be positive (got {text(fps)})")
    if not get(plan, "duration") >= 0:
        raise RangeError(f"auditFootSteps: expected a plan with a duration (got {text(get(plan, "duration"))})")
    if not observe and not callable(get(plan, "pose")):
        raise JsTypeError("auditFootSteps: expected a plan with pose(t, out) or an observe callback")

    L = FOOT_STEP_LIMITS
    s = figure.dims.scale
    endFrame = iround(get(plan, "duration") * fps)
    poseBuf = None if observe else createPoseBuffer()
    who = figure.name if truthy(figure.name) else "figure"
    def footId(i):
        return f"{text(who)}.{"left" if i else "right"}"

    violations = []
    def report(code=undefined, id=undefined, frame=undefined, until=undefined, measured=undefined, required=undefined):
        v = merge(Obj(code=code, id=id, frame=frame), Obj(until=until) if until > frame else Obj(), measured=measured,
            required=required)
        v.message = f"{text(id)} {text(SAYS[code](v))} at frame {text(frame)}{f" to {text(until)}" if until > frame else ""}"
        violations.append(v)

    # One finding per unbroken stretch of frames, with its worst value.
    open = Map()
    def watch(bad, code=undefined, id=undefined, frame=undefined, measured=undefined, required=undefined):
        key = code + id
        cur = open.get(key)
        if bad and cur:
            cur.until = frame
            cur.measured = min(cur.measured, measured) if code == "WEIGHT_WRONG" else max(cur.measured, measured)
        elif bad:
            open.set(key, Obj(code=code, id=id, frame=frame, until=frame, measured=measured, required=required))
        elif cur:
            report(cur.code, cur.id, cur.frame, cur.until, cur.measured, cur.required)
            open.delete(key)

    steps = []
    ground = [0, 0]  # height of each sole on the first frame
    stepOf = [None, None]  # the step a foot is in
    standOf = [None, None]  # ankle, ball and heel at the start of its stand
    marks = [[T.Vector3(), T.Vector3(), T.Vector3()] for _ in [0, 1]]
    hipSockets = [T.Vector3(), T.Vector3()]
    hipHeights = []
    geomDrops = []
    legStand = figure.dims.legStand
    standHeight = -math.inf  # highest hips with both feet down

    for f in range(endFrame + 1):
        t = div(f, fps)
        posed = observe(t, f) if observe else plan.pose(t, poseBuf)
        if get(posed, "root") and truthy(posed.feet):
            figure.applyPose(posed)
        figure.root.updateWorldMatrix(True, True)

        hipPos = figure.hips.getWorldPosition(_hp)
        off = [False, False]
        soleH = [0, 0]
        if f == 0:
            soles = [foot.soleWorldY for foot in figure.state.feet]
            for i in range(2):
                put(ground, i, soles[i] if figure.pose.feet[i].planted else min(soles, default=math.inf))

        for i_2 in range(2):
            leg = figure.legs[i_2]
            id = footId(i_2)
            put(soleH, i_2, figure.state.feet[i_2].soleWorldY - ground[i_2])
            put(off, i_2, not figure.pose.feet[i_2].planted or soleH[i_2] > OFF_GROUND_EPS * s)

            m = marks[i_2]
            leg.end.getWorldPosition(m[0])
            m[1].set(0, -RIG.ankleY, RIG.ball).applyMatrix4(leg.end.matrixWorld)
            m[2].set(0, -RIG.ankleY, -RIG.heel).applyMatrix4(leg.end.matrixWorld)
            drift = 0
            if js_at(off, i_2):
                if not js_at(stepOf, i_2):
                    steps.append(set_item(stepOf, i_2, Obj(foot=i_2, f0=f, f1=f)))
                stepOf[i_2].f1 = f
                put(standOf, i_2, None)
            else:
                put(stepOf, i_2, None)
                if nil(standOf[i_2]):
                    standOf[i_2] = [p.clone() for p in m]
                drift = max([p.distanceTo(standOf[i_2][k]) for k, p in enumerate(m)], default=-math.inf)

            leg.start.getWorldPosition(_va)
            hipSockets[i_2].copy(_va)
            _vb.copy(leg.mid).applyMatrix4(figure.body.matrixWorld)
            bend = div(_v1.subVectors(_vb, _va).angleTo(_v2.subVectors(m[0], _vb)), DEG)
            watch(soleH[i_2] > L.maxLift * s, "FOOT_HIGH", id, f, soleH[i_2], L.maxLift * s)
            watch(drift > L.maxSlip, "FOOT_SLIPS", id, f, drift, L.maxSlip)
            watch(bend > L.maxKnee, "KNEES_BEND", id, f, bend, L.maxKnee)
            residual = figure.state.hands[i_2].residual
            watch(residual > L.maxHandOff, "HAND_OFF_PLACE", id, f, residual, L.maxHandOff)

        hipH = hipPos.y
        hipHeights.append(hipH)
        rMin = 0.5 * math.hypot(marks[1][0].x - marks[0][0].x - (hipSockets[1].x - hipSockets[0].x),
            marks[1][0].z - marks[0][0].z - (hipSockets[1].z - hipSockets[0].z))
        geomDrops.append(legStand - math.sqrt(max(0, legStand * legStand - rMin * rMin)))
        if not js_at(off, 0) and not js_at(off, 1):
            standHeight = max(standHeight, hipH)
        watch(js_at(off, 0) and js_at(off, 1), "FEET_TOGETHER", who, f, 2, 0)

        # Where the hips lie on the way from the lifted foot (0) to the standing one (1).
        for i in range(2):
            from_ = marks[i][0]
            to = js_at(marks, 1 - i)[0]
            dx = to.x - from_.x
            dz = to.z - from_.z
            share = div((hipPos.x - from_.x) * dx + (hipPos.z - from_.z) * dz, dx * dx + dz * dz)
            lifted = js_at(off, i) and not js_at(off, 1 - i) and soleH[i] > L.weightHeight * s
            watch(lifted and share < L.minWeightShare, "WEIGHT_WRONG", footId(i), f, share, L.minWeightShare)

    if standHeight == -math.inf:
        standHeight = hipHeights[0]
    for f, h in enumerate(hipHeights):
        drop = max(0, standHeight - geomDrops[f] - h)
        watch(drop > L.maxHipsDrop * s, "HIPS_DROP", who, f, drop, L.maxHipsDrop * s)
    for item in [*open.values()]:
        code, id = item.code, item.id
        watch(False, code, id)

    # `n` frames in a row last less than `n + 1` frames; only what is too short even so is reported, so
    # that a low frame rate or another start time raises no false alarm.
    for k, st in enumerate(steps):
        take = div(st.f1 - st.f0 + 2, fps)
        if take < L.minStep - 1e-9:
            report("STEP_HURRIED", footId(st.foot), st.f0, st.f1, take, L.minStep)
        prev = js_at(steps, k - 1)
        rest = div(st.f0 - prev.f1, fps) if prev else math.inf
        if rest > 0 and rest <= L.minRest + 1e-9:
            report("NO_REST_BETWEEN", who, prev.f1 + 1, st.f0 - 1, rest, L.minRest)

    return withChecked(Obj(ok=len(violations) == 0, violations=violations, warnings=[]), Obj(frames=endFrame + 1,
        steps=len(steps)), Obj(name="auditFootSteps"))

