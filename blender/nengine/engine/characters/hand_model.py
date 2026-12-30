# SPDX-License-Identifier: MIT
# Translated from src/characters/hand_model.js. Do not edit.
"""NEngine Articulated Hand Model — Joints, Limits, Form, Forward Kinematics & Blending

Twenty-one joint angles in radians, stored flat in `HAND_JOINTS` order:
  thumb   CMC flexion, CMC palmar abduction, MCP, IP
  fingers MCP flexion, MCP abduction, PIP, DIP (index, middle, ring, little)
  palm    transverse arch (fourth and fifth metacarpals)

All geometry lives in one canonical right-hand frame that matches the figure hand
frame: wrist origin, +Z along the fingers, -Y out of the palm, +X toward the thumb.
Left hands mirror X. Lengths are metres at `RIG.height` and scale with the figure.

Positive flexion closes the hand. Finger abduction is positive away from the middle
finger; for the middle finger itself it is positive toward the thumb.

Functions whose name ends in `To` are per-frame kernels: they read and write typed arrays
and return nothing, because a returned number would be boxed on the heap.
"""
import math
from ..js import (Error, Float64Array, Int32Array, Map, Obj, RangeError, at as js_at, div, fields, fill, fixed, flat,
    freeze_data, from_entries, frozen, irange, iround, is_object, merge, nil, power, slice_of, take, text, truthy,
    undefined)
from ..core.math import clamp, lerp, DEG
from ..kinematics.biomech import MOTION_LIMITS, MOTION_TIERS

HAND_JOINT_COUNT = 21
HAND_DIGITS = freeze_data(["thumb", "index", "middle", "ring", "little"])

HAND_JOINTS = freeze_data(["thumb.cmcFlex", "thumb.cmcAbd", "thumb.mcp", "thumb.ip", *flat([[f"{text(f)}.mcp",
    f"{text(f)}.abd", f"{text(f)}.pip", f"{text(f)}.dip"] for f in ["index", "middle", "ring", "little"]]),
    "palm.arch"])

ARCH = 20

def fingerJoint(f, k=0):
    """Index of the first joint of finger `f` (0 = index ... 3 = little)."""
    return 4 + f * 4 + k

# Active flexion limits sit a little above the mean of healthy adults (B K et al. 2024:
# MCP 84-87, PIP 92-97, DIP 82-85 degrees). Extension, abduction and thumb limits are assumed.
FINGER_ROM = [[-30, 95], [-20, 20], [-5, 113], [-8, 88]]
romDeg = [[-35, 62], [-18, 48], [-22, 60], [-30, 82], *flat([[FINGER_ROM[0], [-18, 28], FINGER_ROM[2],
    FINGER_ROM[3]] if f == 3 else FINGER_ROM for f in [0, 1, 2, 3]]), [0, 55]]

# Active range of motion per joint, radians, `[min, max]` in `HAND_JOINTS` order.
HAND_JOINT_LIMITS = freeze_data([freeze_data([a * DEG, b * DEG]) for a, b, *_ in romDeg])
ROM_MIN = Float64Array([r[0] for r in HAND_JOINT_LIMITS])
ROM_MAX = Float64Array([r[1] for r in HAND_JOINT_LIMITS])

# Motion-envelope channel that limits each joint, in `HAND_JOINTS` order.
HAND_RATE_CHANNELS = freeze_data(["thumbBaseRate", "thumbBaseRate", "thumbMcpRate", "fingerJointRate",
    *fill([undefined] * 16, "fingerJointRate"), "palmArchRate"])

# Joint speed limits in rad/s per motion tier, read from `MOTION_LIMITS`.
HAND_RATE_LIMITS = freeze_data(from_entries([[tier, freeze_data([MOTION_LIMITS[name][tier] * DEG
    for name in HAND_RATE_CHANNELS])] for tier in MOTION_TIERS]))

# Distal flexion as a share of PIP flexion, mean over recorded closed hand postures.
HAND_DIP_COUPLING = 0.66

# Share of an active finger's motion that spreads to its neighbours. Rows are the moving
# finger. Ordered by measured independence: index and little move most freely, the ring
# finger least (Hager-Ross & Schieber 2000).
HAND_ENSLAVING = freeze_data([freeze_data([1, 0.22, 0.09, 0.05]), freeze_data([0.18, 1, 0.42, 0.16]), freeze_data([0.08,
    0.4, 1, 0.44]), freeze_data([0.05, 0.14, 0.42, 1])])

# ── Skeleton ─────────────────────────────────────────────────────────────────
# Distances between joint centres: the proximal segment equals the rest of the finger, and
# middle to distal is 1.3, or 1.0 in the little finger (Hamilton & Dunsmuir 2002).
def segments(total, ratio, *_):
    return freeze_data([total / 2, total / 2 * div(ratio, 1 + ratio), div(total / 2, 1 + ratio)])

# Mean girth at the widest joint, as a radius: circumferences of 147 men from a hand survey
# (Spahr et al. 2009: thumb 72, fingers 69, 71, 67 and 59 mm at a hand length of 190 mm),
# scaled to the length of this hand.
HAND_LENGTH = 0.1712  # wrist crease to middle fingertip; classic rig length
NATURAL_HAND_LENGTH = 0.190  # ANSUR II adult mean hand length at RIG.height
NATURAL_HAND_SCALE = NATURAL_HAND_LENGTH / HAND_LENGTH

def survey(circumference):
    return circumference / (2 * math.pi) * HAND_LENGTH / 190

# Along a finger the section eases from the knuckle to the tip; the shares are assumed.
def finger(x, y, z, fan, tilt, total, ratio, circumference):
    return freeze_data(Obj(mcp=freeze_data([x, y, z]), fan=fan * DEG, tilt=tilt * DEG, lengths=segments(total, ratio),
        girth=survey(circumference), length=total))

# Rest skeleton at girth 1. The index is 0.915 of the ring finger (Robertson et al. 2008);
# ring and little are 0.938 and 0.753 of the middle finger (Spahr et al. 2009). Knuckle
# positions, fan, tilt and the thumb frame are assumed.
HAND_SKELETON = freeze_data(Obj(fingers=freeze_data([finger(0.0292, 0.0004, 0.0815, 3.2, -1.5, 0.0723, 1.3, 69),
    finger(0.0078, 0.0018, 0.0830, 0.6, 0, 0.0842, 1.3, 71), finger(-0.0133, 0.0004, 0.0778, -2.4, 1.5, 0.0790, 1.3,
    67), finger(-0.0327, -0.0028, 0.0700, -6.6, 3.5, 0.0634, 1.0, 59)]), thumb=freeze_data(Obj(cmc=freeze_data([0.0190,
    -0.0062, 0.0125]), azimuth=46 * DEG, elevation=17 * DEG, roll=90 * DEG, rollPerFlex=0.4, rollPerAbd=0.5,
    lengths=freeze_data([0.0420, 0.0302, 0.0256]), girth=survey(72), length=0.0978)), arch=freeze_data(Obj(y=-0.002,
    z=0.016, share=freeze_data([0, 0.03, 0.19, 0.36])))))
S = HAND_SKELETON
T = S.thumb
ARCH_SHARE = Float64Array(S.arch.share)

FINGER_PROFILE = [1.02, 1, 0.90, 0.79]  # base, PIP, DIP, fingertip, times the girth
THUMB_PROFILE = [1.33, 1.06, 1, 0.86]  # base, MCP, IP, fingertip
FLATTEN = 0.03  # the section is a little wider than deep

# Round cones whose smooth union is the palm: four rays, distal pad, little-finger and thumb side.
PALM = [[0.0085, -0.0005, -0.03, 0.0150, 0, 0.0113], [0.0030, 0.0005, -0.03, 0.0156, 1, 0.0117], [-0.0040, 0.0002,
    -0.03, 0.0150, 2, 0.0110], [-0.0115, -0.0010, -0.03, 0.0138, 3, 0.0099], [0.0262, -0.0052, 0.0700, 0.0080, -0.0272,
    -0.0070, 0.0585, 0.0074], [-0.0165, -0.0062, 0.0060, 0.0120, -0.0285, -0.0058, 0.0470, 0.0078], [0.0125, -0.0062,
    0.0050, 0.0124, 0.0252, -0.0088, 0.0190, 0.0122]]

def fn(opts):
    fan, tilt = opts.fan, opts.tilt
    # Columns: flexion axis x', dorsal y', distal z'. Fan about Y, then tilt about the ray.
    cf = math.cos(fan)
    sf = math.sin(fan)
    ct = math.cos(tilt)
    st = math.sin(tilt)
    return Float64Array([cf * ct, st, -sf * ct, -cf * st, ct, sf * st, sf, 0, cf])
RAY = [fn(v) for v in S.fingers]

def fingerRay(f):
    """Rest orientation of finger `f` as nine column-major numbers."""
    return RAY[f]

# Abduction sign that moves finger `f` away from the middle finger, about the dorsal axis.
ABDUCTION_SIGN = freeze_data([1, 1, -1, -1])

# ── Form: girth and taper ────────────────────────────────────────────────────
FORMS = Map()
BALLS = 16  # inscribed spheres per digit, four numbers each
BALL_AT = [[0, 0.1], [0, 0.25], [0, 0.4], [0, 0.55], [0, 0.7], [0, 0.85], [1, 0], [1, 0.2], [1, 0.4], [1, 0.6], [1,
    0.8], [2, 0], [2, 0.2], [2, 0.4], [2, 0.6], [2, 1]]

def tipShare(q):
    """Share of the fingertip radius left at `q` (0..1) of the rounded tip."""
    return math.sqrt(max(0, 1 - power(q, 2.3)))

def buildForm(girth, taper, scale=1):
    spread = 1 + 0.92 * (girth - 1)
    deep = 1 + 0.7 * (girth - 1)
    pivot = S.fingers[1].mcp[0]
    def across(x, *_):
        return pivot + (x - pivot) * spread
    roots = Float64Array(15)
    lengths = Float64Array(15)
    width = Float64Array(20)
    depth = Float64Array(20)
    dome = Float64Array(5)
    balls = Float64Array(5 * BALLS * 4)
    from_ = Int32Array(5)
    for d, D in enumerate([T, *S.fingers]):
        root = T.cmc if d == 0 else [across(D.mcp[0]), D.mcp[1], D.mcp[2]]
        shares = THUMB_PROFILE if d == 0 else FINGER_PROFILE
        for i in range(3):
            roots[d * 3 + i] = root[i]
            lengths[d * 3 + i] = D.lengths[i]
        for k in range(4):
            # Taper acts beyond the widest joint; the base follows the girth.
            widest = 2 if d == 0 else 1
            share = 1 - (1 - shares[k]) * taper if k > widest else shares[k]
            r = D.girth * share * girth
            width[d * 4 + k] = r * (1 + FLATTEN)
            depth[d * 4 + k] = r * (1 - FLATTEN)
        dome[d] = min(1.5 * depth[d * 4 + 3], 0.66 * D.lengths[2])
        # The last sphere sits inside the rounded tip; the thumb leaves out its thenar part.
        for n, (seg, u, *_) in enumerate(BALL_AT):
            at = u * (1 - div(0.98 * depth[d * 4 + 3], D.lengths[2])) if seg == 2 else u
            o = (d * BALLS + n) * 4
            balls[o] = seg
            balls[o + 1] = at
            into = max(0, 1 - div((1 - at) * D.lengths[2], dome[d])) if seg == 2 else 0
            round = tipShare(into)
            balls[o + 2] = lerp(depth[d * 4 + seg], depth[d * 4 + seg + 1], at) * round
            balls[o + 3] = lerp(width[d * 4 + seg], width[d * 4 + seg + 1], at) * round
        from_[d] = 3 if d == 0 else 0
    palm = Float64Array(len(PALM) * 8)
    for n, c in enumerate(PALM):
        f = js_at(S.fingers, c[4]).mcp if n < 4 else None
        o = n * 8
        v = [c[0], c[1], c[2], c[3] * deep, across(f[0]), f[1], f[2], c[5] * girth] if truthy(f) else [across(c[0]),
            c[1], c[2], c[3] * deep, across(c[4]), c[5], c[6], c[7] * deep]
        if n == 6:
            v[0] = c[0]
            v[4] = c[4]
        palm.set(v, o)
    key = f"{fixed(girth, 2)}|{fixed(taper, 2)}" if scale == 1 else f"{fixed(girth, 2)}|{fixed(taper, 2)}|{fixed(scale, 3)}"
    return Obj({"girth": girth, "taper": taper, "scale": scale, "handLength": HAND_LENGTH * scale, "key": key,
        "roots": roots, "lengths": lengths, "width": width, "depth": depth, "dome": dome, "balls": balls, "from": from_,
        "palm": palm})

def handForm(opts=undefined):
    """Shape of the digits: `girth` scales every finger radius and spreads the knuckles to match,
    `taper` is 1 for the natural fingertip, 0 for none and above 1 for slimmer tips, and `scale`
    scales the whole hand uniformly (1 for classic `HAND_LENGTH`, `NATURAL_HAND_SCALE` for 0.190 m).
    Forms are shared and rounded to 0.02, so figures of like build use one mesh.
    """
    girth, taper, scale = fields(opts, girth=1, taper=1, scale=1)
    if not (girth >= 0.7 and girth <= 1.35):
        raise RangeError("handForm: girth must lie between 0.7 and 1.35")
    if not (taper >= 0 and taper <= 1.6):
        raise RangeError("handForm: taper must lie between 0 and 1.6")
    if not (scale >= 0.8 and scale <= 1.35):
        raise RangeError("handForm: scale must lie between 0.8 and 1.35")
    g = div(iround(girth * 50), 50)
    t = div(iround(taper * 50), 50)
    s = 1 if abs(scale - 1) < 1e-4 else iround(scale * 1000) / 1000
    key = f"{fixed(g, 2)}|{fixed(t, 2)}" if s == 1 else f"{fixed(g, 2)}|{fixed(t, 2)}|{fixed(s, 3)}"
    form = FORMS.get(key)
    if not form:
        form = freeze_data(buildForm(g, t, s))
        FORMS.set(key, form)
    return form

# Default form, matching a figure of `build` 1.
HAND_FORM = handForm()

def girthOfBuild(build=undefined):
    """Girth that suits a figure's `build`: fingers thicken more slowly than the torso widens."""
    if build is undefined:
        build = 1
    return clamp(1 + 0.6 * (build - 1), 0.85, 1.25)

# ── Joint vectors ────────────────────────────────────────────────────────────
def createHandJoints():
    """Allocates a zeroed joint vector."""
    return Float64Array(HAND_JOINT_COUNT)

def copyHandJoints(out, src):
    if isinstance(src, Float64Array):
        out.set(src)
    else:
        for i in range(HAND_JOINT_COUNT):
            out[i] = src[i]
    return out

def abductionFreedom(mcp):
    """Remaining share of the abduction range at a given MCP flexion (1 open, 0.25 at 90 degrees)."""
    return 1 - 0.75 * clamp(div(mcp, 90 * DEG))

def clampHandJoints(joints):
    """Clamps joints to their range of motion in place. Finger abduction narrows as the MCP
    flexes, because the collateral ligaments tighten.
    """
    for i in range(HAND_JOINT_COUNT):
        v = joints[i]
        lo = ROM_MIN[i]
        hi = ROM_MAX[i]
        if v < lo:
            joints[i] = lo
        elif v > hi:
            joints[i] = hi
    for k in range(5, 20, 4):
        bent = div(js_at(joints, k - 1), 90 * DEG)
        free = 1 - 0.75 * (0 if bent < 0 else 1 if bent > 1 else bent)
        v = joints[k]
        lo = ROM_MIN[k] * free
        hi = ROM_MAX[k] * free
        if v < lo:
            joints[k] = lo
        elif v > hi:
            joints[k] = hi
    return joints

def blendHandJoints(a, b, w, out=undefined):
    """Straight blend of two joint vectors that ignores collisions; `blendArticulatedShape` avoids them."""
    if out is undefined:
        out = createHandJoints()
    for i in range(HAND_JOINT_COUNT):
        out[i] = a[i] + (b[i] - a[i]) * w
    return out

def addFingerMotion(out, f, dMcp, dPip, dDip, enslave=undefined):
    """Moves finger `f` by `delta` (radians on MCP, PIP, DIP) and lets its neighbours follow by
    `HAND_ENSLAVING`. Adds into `out`, which already holds the starting joints.
    """
    if enslave is undefined:
        enslave = 1
    row = HAND_ENSLAVING[f]
    for g in range(4):
        k = 1 if g == f else row[g] * enslave
        out[fingerJoint(g)] += dMcp * k
        out[fingerJoint(g, 2)] += dPip * k
        out[fingerJoint(g, 3)] += dDip * k
    return out

# ── Pose construction ────────────────────────────────────────────────────────
def rad(v):
    return (v or 0) * DEG

def createHandPose(opts):
    """Builds a frozen hand shape from joint angles in degrees.

    `thumb: [cmcFlex, cmcAbd, mcp, ip]`; each finger `[mcp, pip, dip?, abd?]`, where a missing
    `dip` follows the PIP by `HAND_DIP_COUPLING`. `contact` is the point of the articulated
    hand that lands on the pose target. The mitt fields are filled in as well, so the same
    shape also drives a mitt figure.
    """
    thumb, index, middle, ring, little, arch, contact, wristPitch, wristYaw, grasp = fields(opts, thumb=[0, 0, 0, 0],
        index=undefined, middle=undefined, ring=undefined, little=undefined, arch=0, contact=[0, -0.0135, 0.066],
        wristPitch=0, wristYaw=0, grasp=None)
    joints = createHandJoints()
    for i in range(4):
        joints[i] = rad(thumb[i])
    for f, spec in enumerate([index, middle, ring, little]):
        mcp, pip, dip, abd = take(spec or [], 4)
        if mcp is undefined:
            mcp = 0
        if pip is undefined:
            pip = 0
        if dip is undefined:
            dip = None
        if abd is undefined:
            abd = 0
        joints[fingerJoint(f)] = rad(mcp)
        joints[fingerJoint(f, 1)] = rad(abd)
        joints[fingerJoint(f, 2)] = rad(pip)
        joints[fingerJoint(f, 3)] = max(0, rad(pip)) * HAND_DIP_COUPLING if nil(dip) else rad(dip)
    joints[ARCH] = rad(arch)
    return handShapeFromJoints(joints, contact, Obj(wristPitch=wristPitch, wristYaw=wristYaw, grasp=grasp))

def writeMittFields(out):
    """Writes the mitt fields that go with a shape's joints and contact point."""
    q = out.joints
    c = out.contact
    g = out.grasp
    flex = 0
    for k in range(4, 20, 4):
        flex += q[k] + q[k + 2]
    out.curl = max(0.02, min(1.52, flex * 0.1125))
    out.cup = max(0.05, min(0.55, 0.1 + q[ARCH] * 0.6))
    out.thumbAbduct = max(0.05, min(0.6, 0.3 + q[1] * 0.5 - q[0] * 0.25))
    out.thumbOppose = max(0.05, min(1.15, 0.15 + q[0] * 1.1 + q[1] * 0.3))
    g[0] = 0
    g[1] = c[1] * 0.9
    g[2] = max(0.05, min(0.1, c[2] * 0.82))

def handShapeFromJoints(source, contact, opts=undefined):
    """Wraps a joint vector as a frozen hand shape usable in `pose.hands[i].shape`."""
    wristPitch, wristYaw, grasp = fields(opts, wristPitch=0, wristYaw=0, grasp=None)
    s = createHandShapeBuffer()
    clampHandJoints(copyHandJoints(s.joints, source))
    for i in range(3):
        s.contact[i] = contact[i]
    writeMittFields(s)
    s.wristPitch = wristPitch
    s.wristYaw = wristYaw
    return freezeHandShape(s, grasp)

def freezeHandShape(s, grasp=None):
    """Frozen copy of a shape buffer."""
    g = grasp or s.grasp
    return freeze_data(merge(Obj(fingertip=s.fingertip) if s.fingertip else None, curl=s.curl, cup=s.cup,
        thumbAbduct=s.thumbAbduct, thumbOppose=s.thumbOppose, wristPitch=s.wristPitch, wristYaw=s.wristYaw,
        grasp=freeze_data([g[0], g[1], g[2]]), joints=freeze_data(list(s.joints)), contact=freeze_data([s.contact[0],
        s.contact[1], s.contact[2]])))

# ── Forward kinematics ───────────────────────────────────────────────────────
AZ = T.azimuth
EL = T.elevation
ROLL = T.roll
ROLL_FLEX = T.rollPerFlex
ROLL_ABD = T.rollPerAbd

def thumbFrameTo(joints, out):
    """Columns `[x', y', z']` of the thumb metacarpal frame for the CMC angles in `joints[0..1]`."""
    flex = joints[0]
    abd = joints[1]
    az = AZ - flex
    el = EL + abd
    roll = ROLL + ROLL_FLEX * flex + ROLL_ABD * abd
    ce = math.cos(el)
    se = math.sin(el)
    sa = math.sin(az)
    ca = math.cos(az)
    zx = sa * ce
    zy = -se
    zz = ca * ce
    # Dorsal reference: +Y with its component along the bone removed; ce never reaches zero.
    rx = div(se * zx, ce)
    ry = div(1 + se * zy, ce)
    rz = div(se * zz, ce)
    qx = ry * zz - rz * zy
    qy = rz * zx - rx * zz
    qz = rx * zy - ry * zx
    cr = math.cos(roll)
    sr = math.sin(roll)
    out[0] = cr * qx - sr * rx
    out[1] = cr * qy - sr * ry
    out[2] = cr * qz - sr * rz
    out[3] = cr * rx + sr * qx
    out[4] = cr * ry + sr * qy
    out[5] = cr * rz + sr * qz
    out[6] = zx
    out[7] = zy
    out[8] = zz

def createHandFrame(form=undefined):
    """Joint positions, directions and inscribed spheres of one hand, reusable across calls."""
    if form is undefined:
        form = HAND_FORM
    return Obj(form=form, 
# Five digits x four points (base joint, second, third, fingertip) x xyz.
points=Float64Array(60), 
# Five digits x three segment directions x xyz.
dirs=Float64Array(45), 
# Five digits x three palmar pad normals x xyz.
pads=Float64Array(45), 
# Five digits x sixteen inscribed spheres x centre and palmar radius.
balls=Float64Array(5 * BALLS * 4), 
# Result of the last gap kernel.
gap=Float64Array(1))

_R = Float64Array(9)
ARCH_Y = S.arch.y
ARCH_Z = S.arch.z

def solveDigitFrame(joints, digit, frame):
    """Forward kinematics of one digit (0 thumb ... 4 little) in the canonical right hand."""
    form = frame.form
    P = frame.points
    D = frame.dirs
    N = frame.pads
    L = form.lengths
    M = form.roots
    R = _R
    ox = M[digit * 3]
    oy = M[digit * 3 + 1]
    oz = M[digit * 3 + 2]
    a = 0
    j = digit * 4
    if digit == 0:
        thumbFrameTo(joints, R)
    else:
        Q = js_at(RAY, digit - 1)
        phi = (1 if digit < 3 else -1) * joints[j + 1]
        cp = math.cos(phi)
        sp = math.sin(phi)
        for i in range(3):
            R[i] = Q[i] * cp - Q[6 + i] * sp
            R[3 + i] = Q[3 + i]
            R[6 + i] = Q[i] * sp + Q[6 + i] * cp
        bend = joints[ARCH] * js_at(ARCH_SHARE, digit - 1)
        if bend != 0:
            c = math.cos(bend)
            s = math.sin(bend)
            dy = oy - ARCH_Y
            dz = oz - ARCH_Z
            oy = ARCH_Y + dy * c - dz * s
            oz = ARCH_Z + dy * s + dz * c
            for k in range(0, 9, 3):
                y_2 = R[k + 1]
                z_2 = R[k + 2]
                R[k + 1] = y_2 * c - z_2 * s
                R[k + 2] = y_2 * s + z_2 * c
        a = joints[j]
    y = 0
    z = 0
    p = digit * 12
    q = digit * 9
    P[p] = ox
    P[p + 1] = oy
    P[p + 2] = oz
    for k in range(3):
        if k > 0:
            a += joints[j + 1 + k]
        s = math.sin(a)
        c = math.cos(a)
        l = L[digit * 3 + k]
        y -= s * l
        z += c * l
        p += 3
        P[p] = ox + R[3] * y + R[6] * z
        P[p + 1] = oy + R[4] * y + R[7] * z
        P[p + 2] = oz + R[5] * y + R[8] * z
        D[q] = R[6] * c - R[3] * s
        D[q + 1] = R[7] * c - R[4] * s
        D[q + 2] = R[8] * c - R[5] * s
        N[q] = -R[3] * c - R[6] * s
        N[q + 1] = -R[4] * c - R[7] * s
        N[q + 2] = -R[5] * c - R[8] * s
        q += 3
    B = form.balls
    out = frame.balls
    end = (digit + 1) * BALLS * 4
    b = digit * BALLS * 4
    while b < end:
        o = int(digit * 12 + B[b] * 3)
        u = B[b + 1]
        out[b] = P[o] + (P[int(o + 3)] - P[o]) * u
        out[b + 1] = P[int(o + 1)] + (P[int(o + 4)] - P[int(o + 1)]) * u
        out[b + 2] = P[int(o + 2)] + (P[int(o + 5)] - P[int(o + 2)]) * u
        out[b + 3] = B[b + 2]
        b += 4

def solveHandFrame(joints, frame=undefined):
    """Canonical right-hand forward kinematics."""
    if frame is undefined:
        frame = createHandFrame()
    for d in range(5):
        solveDigitFrame(joints, d, frame)
    return frame

PAD_BACK = 0.38

def digitRadius(form, digit, k, u, axis="depth"):
    """Radius of a digit on segment `k` at `u`, palmar (`depth`) or lateral (`width`)."""
    table = form[axis]
    return lerp(table[digit * 4 + k], table[digit * 4 + k + 1], clamp(u))

def fingertipPadTo(frame, digit, out):
    """Pad centre of a digit: on the palmar surface, a little behind the fingertip."""
    form = frame.form
    tip = digit * 12 + 9
    dir = digit * 9 + 6
    back = form.lengths[digit * 3 + 2] * PAD_BACK
    d = digit * 4 + 2
    r = form.depth[d] + (form.depth[d + 1] - form.depth[d]) * (1 - PAD_BACK)
    out[0] = frame.points[tip] - frame.dirs[dir] * back + frame.pads[dir] * r
    out[1] = frame.points[tip + 1] - frame.dirs[dir + 1] * back + frame.pads[dir + 1] * r
    out[2] = frame.points[tip + 2] - frame.dirs[dir + 2] * back + frame.pads[dir + 2] * r

# ── Collision kernels ────────────────────────────────────────────────────────
def digitGapTo(frame, a, b):
    """Smallest gap between two digits, written to `frame.gap[0]`; negative values are overlap
    depth in metres. The web region of neighbouring fingers is shared skin and is left out.
    """
    B = frame.balls
    step = BALLS * 4
    shared = a > 0 and b > 0 and (a - b == 1 or b - a == 1)
    a0 = a * step + (12 if shared else frame.form["from"][a] * 4)
    b0 = b * step + (12 if shared else frame.form["from"][b] * 4)
    gap = math.inf
    for i in irange(a0, (a + 1) * step, 4):
        x = B[i]
        y = B[i + 1]
        z = B[i + 2]
        r = B[i + 3]
        for j in irange(b0, (b + 1) * step, 4):
            dx = x - B[j]
            dy = y - B[j + 1]
            dz = z - B[j + 2]
            d = math.sqrt(dx * dx + dy * dy + dz * dz) - r - B[j + 3]
            if d < gap:
                gap = d
    frame.gap[0] = gap

def palmDistanceTo(form, joints, p, o, out):
    """Signed distance from `(p[o], p[o+1], p[o+2])` to the palm posed by `joints` (`null` rests it), in `out[0]`."""
    x = p[o]
    M = form.roots
    y = js_at(p, o + 1)
    z = js_at(p, o + 2)
    bend = js_at(joints, ARCH) if truthy(joints) else 0
    if bend != 0:
        # Undo the arch: its share is interpolated between the knuckles.
        share = ARCH_SHARE[3]
        for f in range(3):
            a_2 = M[(f + 1) * 3]
            b = M[(f + 2) * 3]
            if x < b:
                continue
            u = div(x - b, a_2 - b)
            share = ARCH_SHARE[f + 1] + (ARCH_SHARE[f] - ARCH_SHARE[f + 1]) * (1 if u > 1 else u)
            break
        a = -bend * share
        c = math.cos(a)
        s = math.sin(a)
        dy = y - ARCH_Y
        dz = z - ARCH_Z
        y = ARCH_Y + dy * c - dz * s
        z = ARCH_Z + dy * s + dz * c
    C = form.palm
    d = 0
    for n in range(0, len(C), 8):
        bx = C[n + 4] - C[n]
        by = C[n + 5] - C[n + 1]
        bz = C[n + 6] - C[n + 2]
        px = x - C[n]
        py = y - C[n + 1]
        pz = z - C[n + 2]
        u = div(px * bx + py * by + pz * bz, bx * bx + by * by + bz * bz)
        if u < 0:
            u = 0
        elif u > 1:
            u = 1
        ex = px - bx * u
        ey = py - by * u
        ez = pz - bz * u
        e = math.sqrt(ex * ex + ey * ey + ez * ez) - C[n + 3] - (C[n + 7] - C[n + 3]) * u
        if n == 0:
            d = e
        else:
            gap = d - e if d > e else e - d
            h = (PALM_BLEND - gap) / PALM_BLEND if gap < PALM_BLEND else 0
            d = (d if d < e else e) - h * h * PALM_BLEND * 0.25
    out[0] = d

PALM_BLEND = 0.014

_one = Float64Array(1)

def palmGapTo(frame, digit, joints):
    """Smallest gap between the outer two segments of a digit and the palm, in `frame.gap[0]`."""
    B = frame.balls
    start = (digit * BALLS + (9 if digit == 0 else 6)) * 4
    end = (digit + 1) * BALLS * 4
    gap = math.inf
    for i in irange(start, end, 4):
        palmDistanceTo(frame.form, joints, B, i, _one)
        d = _one[0] - B[i + 3]
        if d < gap:
            gap = d
    frame.gap[0] = gap

def digitGap(frame, a, b):
    """Gap between two digits as a number. Needs a solved frame."""
    digitGapTo(frame, a, b)
    return frame.gap[0]

def palmGap(frame, digit, joints):
    """Gap between a digit and the palm as a number. Needs a solved frame."""
    palmGapTo(frame, digit, joints)
    return frame.gap[0]

# ── Clear paths ──────────────────────────────────────────────────────────────
# Swinging the thumb out of a closing hand: extension, a little abduction, straightening.
THUMB_OUT = Float64Array([-26 * DEG, 14 * DEG, -16 * DEG, -20 * DEG])
ROUTE_STEPS = 14
LIFT_MAX = 2.4
_clear = Map()
_base = Float64Array(4)
_room = Float64Array(1)
_lift = Float64Array(1)

def clearFrameOf(form):
    frame = _clear.get(form)
    if not frame:
        frame = createHandFrame(form)
        _clear.set(form, frame)
    return frame
clearFrameOf(HAND_FORM)

# Room around a thumb at `_base` moved out by `_lift[0]`, with the fingers already in `frame`.
def thumbRoomTo(q, frame):
    k = _lift[0]
    for j in range(4):
        v = _base[j] + THUMB_OUT[j] * k
        q[j] = ROM_MIN[j] if v < ROM_MIN[j] else ROM_MAX[j] if v > ROM_MAX[j] else v
    solveDigitFrame(q, 0, frame)
    palmGapTo(frame, 0, q)
    gap = frame.gap[0]
    for d in range(1, 5):
        digitGapTo(frame, 0, d)
        if frame.gap[0] < gap:
            gap = frame.gap[0]
    _room[0] = gap

def clearThumb(q, form=undefined):
    """Removes what overlap is left in a joint vector, in place: neighbouring fingers part and the
    thumb moves outward, each just far enough. A clear hand is left exactly as it is, so grips
    and library poses keep their contact.
    """
    if form is undefined:
        form = HAND_FORM
    frame = clearFrameOf(form)
    for d in range(1, 5):
        solveDigitFrame(q, d, frame)
    for pass_ in range(4):
        parted = True
        for d in range(1, 4):
            digitGapTo(frame, d, d + 1)
            g = frame.gap[0]
            if g >= 0:
                continue
            parted = False
            turn = -g / 0.04
            a = d * 4 + 1
            b = a + 4
            if d == 1:
                q[a] += turn * 0.6
                q[b] -= turn * 0.4
                solveDigitFrame(q, 1, frame)
            else:
                q[b] += turn
            solveDigitFrame(q, d + 1, frame)
        if parted:
            break
    for j in range(4):
        _base[j] = q[j]
    _lift[0] = 0
    thumbRoomTo(q, frame)
    if _room[0] >= 0:
        for j in range(4):
            q[j] = _base[j]
        return q
    lo = 0
    hi = 0
    room = _room[0]
    best = 0
    while hi < LIFT_MAX:
        hi += 0.1
        _lift[0] = hi
        thumbRoomTo(q, frame)
        if _room[0] >= 0:
            break
        if _room[0] > room:
            room = _room[0]
            best = hi
        lo = hi
    if _room[0] >= 0:
        for n in range(18):
            _lift[0] = (lo + hi) / 2
            thumbRoomTo(q, frame)
            if _room[0] >= 0:
                hi = _lift[0]
            else:
                lo = _lift[0]
        best = hi
    _lift[0] = best
    thumbRoomTo(q, frame)
    return q

# One family of paths joins two hands, ordered by the detour `z` they take. At 0 every joint
# runs straight. Positive `z` swings the thumb out while folding fingers through the middle;
# negative `z` (used on non-default hand forms) encodes a wide uncompressed arc (-1..0),
# thumb-leading (-2..-1) and fingers-leading (-3..-2) paths so tucked grips never clip.
_step = Float64Array(3)  # share of the fingers, share of the thumb, swing
_rw = Float64Array(1)

def smooth01(x):
    u = 0 if x < 0 else 1 if x > 1 else x
    return u * u * (3 - 2 * u)

def routeStepAlt():
    w = _rw[0]
    z = _z[0]
    if z >= -1:
        _step[0] = w
        _step[1] = w
        _step[2] = SWING * -z * math.sqrt(4 * w * (1 - w))
        return
    if z >= -2:
        d_2 = 0.55 * (-z - 1)
        _step[1] = smooth01(div(w, 1 - d_2))
        _step[0] = smooth01(div(w - d_2, 1 - d_2))
        _step[2] = 0
        return
    d = 0.55 * (-z - 2)
    _step[0] = smooth01(div(w, 1 - d))
    _step[1] = smooth01(div(w - d, 1 - d))
    _step[2] = 0

def routeStep():
    w = _rw[0]
    z = _z[0]
    if z < 0:
        routeStepAlt()
        return
    m = 2 * z if z < 0.5 else 1
    y = (w - 0.2) / 0.6
    u = 0 if y < 0 else 1 if y > 1 else y
    middle = u * u * (3 - 2 * u)
    e = (w if w < 0.5 else 1 - w) / 0.3
    r = 1 if e > 1 else e
    hold = r * r * (3 - 2 * r)
    _step[0] = w + (middle - w) * m
    _step[1] = _step[0]
    _step[2] = SWING * z * (4 * w * (1 - w) * (1 - m) + hold * m)

SWING = 2
FORM_ROUTE_STEPS = 48
_z = Float64Array(1)
_rq = createHandJoints()

# Smallest room along the path with detour `_z[0]`.
def pathRoomTo(qa, qb, form=undefined):
    if form is undefined:
        form = HAND_FORM
    frame = clearFrameOf(form)
    steps = ROUTE_STEPS if form == HAND_FORM else FORM_ROUTE_STEPS
    least = math.inf
    for n in range(1, steps + 1):
        u = div(n, steps + 1)
        _rw[0] = u if form == HAND_FORM else u * u * u * (10 + u * (6 * u - 15))
        routeStep()
        f = _step[0]
        t = _step[1]
        for j in range(4, HAND_JOINT_COUNT):
            _rq[j] = qa[j] + (qb[j] - qa[j]) * f
        for d in range(1, 5):
            solveDigitFrame(_rq, d, frame)
        for j in range(4):
            _base[j] = qa[j] + (qb[j] - qa[j]) * t
        _lift[0] = _step[2]
        thumbRoomTo(_rq, frame)
        if _room[0] < least:
            least = _room[0]
    _room[0] = least

DETOURS = Map()

def detoursOf(form):
    table = DETOURS.get(form)
    if not table:
        table = Map()
        DETOURS.set(form, table)
    return table
# Marks a private shape buffer that never changes again, so its paths may be remembered.
SHAPE_STILL = "@@hand.shape.still"

def isStill(s):
    return js_at(s, SHAPE_STILL) is True or frozen(s)

# Searches `s` in `(0, 1]` mapped via `sign`/`offset` (`offset + sign * s`) for a clear path; returns `true` if found in `_z[0]`.
def searchDetour(qa, qb, form, offset, sign, pad):
    lo = 0
    hi = 0
    while hi < 1:
        hi += 0.0625
        _z[0] = offset + sign * hi
        pathRoomTo(qa, qb, form)
        if _room[0] >= 0:
            break
        lo = hi
    if _room[0] < 0:
        return False
    for n in range(6):
        mid = (lo + hi) / 2
        _z[0] = offset + sign * mid
        pathRoomTo(qa, qb, form)
        if _room[0] >= 0:
            hi = mid
        else:
            lo = mid
    if pad > 0:
        safe = hi + pad if hi + pad < 1 else 1
        _z[0] = offset + sign * safe
        pathRoomTo(qa, qb, form)
        if _room[0] >= 0:
            return True
    _z[0] = offset + sign * hi
    return True

def searchNonDefaultDetour(qa, qb, form):
    # Prefer the same `z >= 0` path family as `HAND_FORM` when a moderate detour clears cleanly so non-unit builds match build 1 timing.
    posOk = searchDetour(qa, qb, form, 0, 1, 0.08)
    posZ = _z[0]
    if posOk and posZ <= 0.48:
        return posZ
    if searchDetour(qa, qb, form, 0, -1, 0.14):
        return _z[0]
    if posOk:
        _z[0] = posZ
        return posZ
    if searchDetour(qa, qb, form, -1, -1, 0.14) or searchDetour(qa, qb, form, -2, -1, 0.14):
        return _z[0]
    best = 0
    room = -math.inf
    hi = 0.0625
    while hi <= 1:
        _z[0] = hi
        pathRoomTo(qa, qb, form)
        if _room[0] > room:
            room = _room[0]
            best = hi
        hi += 0.0625
    return best

# Smallest detour that keeps every digit clear between two hands, left in `_z[0]`.
def detourTo(a, b, qa, qb, form=undefined):
    if form is undefined:
        form = HAND_FORM
    keep = isStill(a) and isStill(b)
    table = detoursOf(form) if keep else None
    if keep:
        known = table.get(a)
        z = known and known.get(b)
        if z is not undefined:
            _z[0] = z
            return
    _z[0] = 0
    pathRoomTo(qa, qb, form)
    best = 0
    if _room[0] < 0:
        if form != HAND_FORM:
            best = searchNonDefaultDetour(qa, qb, form)
        else:
            lo = 0
            hi = 0
            room = _room[0]
            while hi < 1:
                hi += 0.0625
                _z[0] = hi
                pathRoomTo(qa, qb, form)
                if _room[0] >= 0:
                    break
                if _room[0] > room:
                    room = _room[0]
                    best = hi
                lo = hi
            if _room[0] >= 0:
                for n in range(6):
                    _z[0] = (lo + hi) / 2
                    pathRoomTo(qa, qb, form)
                    if _room[0] >= 0:
                        hi = _z[0]
                    else:
                        lo = _z[0]
                best = hi
    _z[0] = best
    if keep:
        known = table.get(a)
        if not known:
            known = Map()
            table.set(a, known)
        known.set(b, best)

def sameJoints(qa, qb):
    for i in range(HAND_JOINT_COUNT):
        if js_at(qa, i) != js_at(qb, i):
            return False
    return True

# Point `BLEND_W[0]` of the routed path between two joint vectors.
def routeTo(a, b, qa, qb, out, form=undefined):
    if form is undefined:
        form = HAND_FORM
    w = BLEND_W[0]
    if not (w > 0 and w < 1) or form != HAND_FORM and sameJoints(qa, qb):
        for i in range(HAND_JOINT_COUNT):
            out[i] = qb[i] if w > 0 else qa[i]
        return
    detourTo(a, b, qa, qb, form)
    _rw[0] = w
    routeStep()
    f = _step[0]
    t = _step[1]
    k = _step[2]
    for i in range(4, HAND_JOINT_COUNT):
        out[i] = qa[i] + (qb[i] - qa[i]) * f
    for j in range(4):
        v = qa[j] + (qb[j] - qa[j]) * t + THUMB_OUT[j] * k
        out[j] = ROM_MIN[j] if v < ROM_MIN[j] else ROM_MAX[j] if v > ROM_MAX[j] else v
    clearThumb(out, form)

# ── Reaches ──────────────────────────────────────────────────────────────────
# Inputs of `reachTo`: phase 0..1, seconds, share of the time at peak aperture, overshoot.
REACH = Float64Array(4)
# Joints of the hand every reach opens toward; set by the pose library.
OPEN_HAND = createHandJoints()
EVERYDAY = Float64Array([v * 0.94 for v in HAND_RATE_LIMITS.everyday])
# Digits close in sequence: index first, thumb last. Shares of the closing phase.
CLOSE_DELAY = Float64Array([0.14, 0, 0.035, 0.07, 0.105])
CLOSE_SPAN = 0.86
JERK_PEAK = 1.875
_open = createHandJoints()
_phase = Float64Array(6)
_aperture = Float64Array(1)
_tipA = Float64Array(3)
_tipB = Float64Array(3)

def apertureTo(q, frame):
    solveDigitFrame(q, 0, frame)
    solveDigitFrame(q, 1, frame)
    fingertipPadTo(frame, 0, _tipA)
    fingertipPadTo(frame, 1, _tipB)
    x = _tipA[0] - _tipB[0]
    y = _tipA[1] - _tipB[1]
    z = _tipA[2] - _tipB[2]
    _aperture[0] = math.sqrt(x * x + y * y + z * z)

def reachTo(qa, qc, out, form=undefined):
    """Hand along a reach from joints `qa` to the grip `qc`, by the inputs in `REACH`. The hand
    opens wider than the grip, then closes with the index leading and the thumb last. Each
    joint opens only as far as it can close again in the time left, so a hurried reach opens less.
    """
    if form is undefined:
        form = HAND_FORM
    u = REACH[0]
    seconds = REACH[1]
    peak = REACH[2]
    frame = clearFrameOf(form)
    if not (u > 0 and u < 1):
        for i in range(HAND_JOINT_COUNT):
            out[i] = qc[i] if u > 0 else qa[i]
        return
    apertureTo(qa, frame)
    start = _aperture[0]
    apertureTo(qc, frame)
    target = max(_aperture[0] + REACH[3], start + 0.3 * REACH[3])
    lo = 0
    hi = 1
    for n in range(16):
        k = 1 if n == 0 else (lo + hi) / 2
        for i in range(HAND_JOINT_COUNT):
            _open[i] = qc[i] + (OPEN_HAND[i] - qc[i]) * k
        if qc[1] > OPEN_HAND[1]:
            _open[1] = qc[1]  # the thumb stays as far out as the grip needs
        apertureTo(_open, frame)
        if _aperture[0] < target:
            if n == 0:
                break
            lo = k
        else:
            hi = k
    for i in range(HAND_JOINT_COUNT):
        first = EVERYDAY[i] * peak * seconds / JERK_PEAK
        last = EVERYDAY[i] * (1 - peak) * CLOSE_SPAN * seconds / JERK_PEAK
        low = max(qa[i] - first, qc[i] - last)
        high = min(qa[i] + first, qc[i] + last)
        v = _open[i]
        _open[i] = qa[i] + div((qc[i] - qa[i]) * first, first
            + last) if low > high else low if v < low else high if v > high else v
    if u <= peak:
        x = div(u, peak)
        w = x * x * x * (10 + x * (6 * x - 15))
        for i in range(HAND_JOINT_COUNT):
            out[i] = qa[i] + (_open[i] - qa[i]) * w
    else:
        v = div(u - peak, 1 - peak)
        for d in range(5):
            y = (v - CLOSE_DELAY[d]) / CLOSE_SPAN
            x = 0 if y < 0 else 1 if y > 1 else y
            _phase[d] = x * x * x * (10 + x * (6 * x - 15))
        _phase[5] = _phase[4]
        for i in range(HAND_JOINT_COUNT):
            out[i] = _open[i] + (qc[i] - _open[i]) * _phase[i >> 2]
    clearThumb(out, form)

# ── Legacy mitt parameters ───────────────────────────────────────────────────
LEGACY = []

def legacyKeyTo(s, out):
    g = s.grasp
    out[0] = s.curl / 1.45
    out[1] = 0.5 * s.cup / 0.55
    out[2] = 0.7 * s.thumbAbduct / 0.6
    out[3] = s.thumbOppose / 1.1
    out[4] = 0.8 * g[2] / 0.045
    out[5] = 0.4 * g[1] / 0.02

def defineLegacyAnchors(entries):
    """Registers articulated equivalents for mitt shapes; called once by the pose library."""
    if len(LEGACY):
        raise Error("defineLegacyAnchors: anchors are already defined")
    for shape, pose, *_ in entries:
        key = Float64Array(6)
        legacyKeyTo(shape, key)
        LEGACY.append(freeze_data(Obj(key=key, joints=Float64Array(pose.joints), contact=Float64Array(pose.contact))))

_key = Float64Array(6)

def legacyHandJoints(shape, joints, contact):
    """Converts any mitt shape (`curl`, `cup`, `thumbAbduct`, `thumbOppose`, `grasp`) into joints
    and a contact point. Known presets convert exactly; other parameter sets interpolate
    smoothly between them, so controllers written for the mitt keep their timing.
    """
    legacyKeyTo(shape, _key)
    total = 0
    cx = 0
    cy = 0
    cz = 0
    fill(joints, 0)
    for n in range(len(LEGACY)):
        e = LEGACY[n]
        K = e.key
        J = e.joints
        c = e.contact
        d2 = 0
        for i in range(6):
            d = _key[i] - K[i]
            d2 += d * d
        if d2 < 1e-18:
            joints.set(J)
            contact[0] = c[0]
            contact[1] = c[1]
            contact[2] = c[2]
            return joints
        w = div(1, d2)
        total += w
        for i in range(HAND_JOINT_COUNT):
            joints[i] += w * J[i]
        cx += w * c[0]
        cy += w * c[1]
        cz += w * c[2]
    for i in range(HAND_JOINT_COUNT):
        joints[i] = div(joints[i], total)
    contact[0] = div(cx, total)
    contact[1] = div(cy, total)
    contact[2] = div(cz, total)
    return clearThumb(joints)

# A blend of two mitt shapes remembers what it came from. The mitt ignores these keys; an
# articulated hand uses them to blend joints directly instead of mitt parameters.
BLEND_FROM = "@@hand.blend.from"
BLEND_TO = "@@hand.blend.to"
# Typed values of a blend: share of the second hand, or phase, seconds and peak of a reach, then the mitt fields.
BLEND_NUM = "@@hand.blend.num"
# Marks a pooled blend whose sources change with the next frame.
BLEND_LIVE = "@@hand.blend.live"

NEST = [Obj(qa=createHandJoints(), qb=createHandJoints(), ca=[0.1, 0.1, 0.1], cb=[0.1, 0.1, 0.1]) for _ in range(6)]

# Shapes that never change are read through a typed copy, so the per-frame code sees one
# layout whatever the shape was built by, and mitt presets are converted only once.
PACKS = Map()
PACK_META = 12  # six mitt scalars, grasp, contact

def packOf(shape):
    p = PACKS.get(shape)
    if not p:
        m = Float64Array(PACK_META)
        c = [0.1, 0.1, 0.1]
        g = shape.grasp
        p = Obj(meta=m, joints=createHandJoints())
        readRawShape(shape, p.joints, c, 0)
        m[0] = shape.curl
        m[1] = shape.cup
        m[2] = shape.thumbAbduct
        m[3] = shape.thumbOppose
        m[4] = shape.wristPitch
        m[5] = shape.wristYaw
        for i in range(3):
            m[6 + i] = g[i]
            m[9 + i] = c[i]
        PACKS.set(shape, p)
    return p

def handMetaTo(shape, out):
    """Writes curl, cup, thumb abduction and opposition, wrist pitch and yaw, and grasp into `out`."""
    if isStill(shape):
        m = packOf(shape).meta
        for i in range(9):
            out[i] = m[i]
        return
    num = js_at(shape, BLEND_NUM)
    if truthy(num):
        for i in range(9):
            out[i] = num[3 + i]
        return
    g = shape.grasp
    out[0] = shape.curl
    out[1] = shape.cup
    out[2] = shape.thumbAbduct
    out[3] = shape.thumbOppose
    out[4] = shape.wristPitch
    out[5] = shape.wristYaw
    out[6] = g[0]
    out[7] = g[1]
    out[8] = g[2]

def readShapeAt(shape, joints, contact, level):
    if not isStill(shape):
        return readRawShape(shape, joints, contact, level)
    p = packOf(shape)
    m = p.meta
    joints.set(p.joints)
    contact[0] = m[9]
    contact[1] = m[10]
    contact[2] = m[11]
    return joints

def readRawShape(shape, joints, contact, level):
    if truthy(shape.joints):
        copyHandJoints(joints, shape.joints)
        c = shape.contact if truthy(shape.contact) else shape.grasp
        contact[0] = c[0]
        contact[1] = c[1]
        contact[2] = c[2]
        return joints
    from_ = js_at(shape, BLEND_FROM)
    if not from_ or level >= len(NEST):
        return legacyHandJoints(shape, joints, contact)
    src = NEST[level]
    qa, qb, ca, cb = src.qa, src.qb, src.ca, src.cb
    to = shape[BLEND_TO]
    num = shape[BLEND_NUM]
    w = num[0]
    readShapeAt(from_, qa, ca, level + 1)
    readShapeAt(to, qb, cb, level + 1)
    if num[1] > 0:
        REACH[0] = w
        REACH[1] = num[1]
        REACH[2] = num[2]
        REACH[3] = 0.03
        reachTo(qa, qb, joints)
        s = w * w * w * (10 + w * (6 * w - 15))
        for i in range(3):
            contact[i] = ca[i] + (cb[i] - ca[i]) * s
        return joints
    BLEND_W[0] = w
    routeTo(from_, to, qa, qb, joints)
    for i in range(3):
        contact[i] = ca[i] + (cb[i] - ca[i]) * w
    return joints

def readHandShape(shape, joints, contact):
    """Writes the joints and contact point of any hand shape, articulated or legacy."""
    return readShapeAt(shape, joints, contact, 0)

def createHandShapeBuffer():
    """Mutable shape buffer for allocation-free sampling into `pose.hands[i].shape`."""
    # Fractional seeds make every field a double from the start.
    s = Obj(fingertip=0.1, curl=0.1, cup=0.1, thumbAbduct=0.1, thumbOppose=0.1, wristPitch=0.1, wristYaw=0.1,
        grasp=[0.1, 0.1, 0.1], joints=createHandJoints(), contact=[0.1, 0.1, 0.1])
    s.fingertip = s.curl = s.cup = s.thumbAbduct = s.thumbOppose = s.wristPitch = s.wristYaw = 0
    fill(s.grasp, 0)
    fill(s.contact, 0)
    return s

_ja = createHandJoints()
_jb = createHandJoints()
_ca = [0.1, 0.1, 0.1]
_cb = [0.1, 0.1, 0.1]
_ma = Float64Array(9)
_mb = Float64Array(9)

# Writes the mitt fields from nine typed values.
def putMeta(m, out):
    g = out.grasp
    out.curl = m[0]
    out.cup = m[1]
    out.thumbAbduct = m[2]
    out.thumbOppose = m[3]
    out.wristPitch = m[4]
    out.wristYaw = m[5]
    g[0] = m[6]
    g[1] = m[7]
    g[2] = m[8]

def blendArticulatedShape(a, b, w, out=undefined):
    """Blends two shapes of which at least one is articulated, writing into `out`. The fingers
    follow the straight line between both hands; where the thumb would pass through them it
    swings out by the smallest amount that clears the whole path.
    """
    if out is undefined:
        out = createHandShapeBuffer()
    BLEND_W[0] = w
    blendShapeTo(a, b, out)
    return out

# Share of the second shape read by `blendShapeTo`.
BLEND_W = Float64Array(1)

def blendShapeTo(a, b, out, form=undefined):
    """Kernel of `blendArticulatedShape` with its weight in `BLEND_W[0]`."""
    if form is undefined:
        form = HAND_FORM
    w = BLEND_W[0]
    out.fingertip = (a.fingertip or 0) * (1 - w) + (b.fingertip or 0) * w
    readShapeAt(a, _ja, _ca, 0)
    readShapeAt(b, _jb, _cb, 0)
    handMetaTo(a, _ma)
    handMetaTo(b, _mb)
    for i in range(9):
        _ma[i] += (_mb[i] - _ma[i]) * w
    putMeta(_ma, out)
    co = out.contact
    for i in range(3):
        co[i] = _ca[i] + (_cb[i] - _ca[i]) * w
    BLEND_W[0] = w
    routeTo(a, b, _ja, _jb, out.joints, form)

def copyHandShape(out, src):
    """Copies `src` into the shape buffer `out`."""
    out.fingertip = src.fingertip or 0
    handMetaTo(src, _ma)
    readShapeAt(src, out.joints, out.contact, 0)
    putMeta(_ma, out)
    return out

def ownHandShape(s):
    """Independent copy of any shape that may live in a reused buffer; frozen shapes are shared."""
    if not s or not is_object(s):
        return s
    if truthy(s.joints):
        return s if frozen(s) else copyHandShape(createHandShapeBuffer(), s)
    if not js_at(s, BLEND_LIVE):
        return s
    return Obj({"fingertip": s.fingertip or 0, "curl": s.curl, "cup": s.cup, "thumbAbduct": s.thumbAbduct,
        "thumbOppose": s.thumbOppose, "wristPitch": s.wristPitch, "wristYaw": s.wristYaw, "grasp": [s.grasp[0],
        s.grasp[1], s.grasp[2]], text(BLEND_FROM): copyHandShape(createHandShapeBuffer(), s[BLEND_FROM]),
        text(BLEND_TO): copyHandShape(createHandShapeBuffer(), s[BLEND_TO]), text(BLEND_NUM): slice_of(s[BLEND_NUM])})

def createMittBlendBuffer():
    """Reusable blend of two mitt shapes; see `blendMittShapeTo`."""
    s = Obj({"curl": 0.1, "cup": 0.1, "thumbAbduct": 0.1, "thumbOppose": 0.1, "wristPitch": 0.1, "wristYaw": 0.1,
        "grasp": [0.1, 0.1, 0.1], text(BLEND_FROM): createHandShapeBuffer(), text(BLEND_TO): createHandShapeBuffer(),
        text(BLEND_NUM): Float64Array(12), text(BLEND_LIVE): True})
    return s

def blendMittShapeTo(a, b, out):
    """Blends two mitt shapes into `out` by the share in `BLEND_W[0]`, keeping copies of both ends."""
    w = BLEND_W[0]
    out.fingertip = (a.fingertip or 0) * (1 - w) + (b.fingertip or 0) * w
    handMetaTo(a, _ma)
    handMetaTo(b, _mb)
    # `out` may itself be one of the two ends; read that one before its parts are overwritten.
    if b == out:
        copyHandShapeKeep(out[BLEND_TO], b)
    copyHandShapeKeep(out[BLEND_FROM], a)
    if b != out:
        copyHandShapeKeep(out[BLEND_TO], b)
    num = out[BLEND_NUM]
    num[0] = w
    for i in range(9):
        _ma[i] += (_mb[i] - _ma[i]) * w
        num[3 + i] = _ma[i]
    putMeta(_ma, out)

_keep = Float64Array(9)

# `copyHandShape` that leaves the blend scratch alone.
def copyHandShapeKeep(out, src):
    out.fingertip = src.fingertip or 0
    handMetaTo(src, _keep)
    readShapeAt(src, out.joints, out.contact, 0)
    putMeta(_keep, out)

def rememberBlend(shape, from_, to, share, seconds=undefined, peak=0):
    """Adds the two ends and the typed values to a freshly blended mitt shape."""
    if seconds is undefined:
        seconds = 0
    g = shape.grasp
    shape[BLEND_FROM] = ownHandShape(from_)
    shape[BLEND_TO] = ownHandShape(to)
    shape[BLEND_NUM] = Float64Array([share, seconds, peak, shape.curl, shape.cup, shape.thumbAbduct, shape.thumbOppose,
        shape.wristPitch, shape.wristYaw, g[0], g[1], g[2]])
    return shape

