# SPDX-License-Identifier: MIT
# Translated from src/characters/smoking.js. Do not edit.
"""NEngine Smoking Choreography

Controllers for cigars, cigarettes and pipes, seated or standing, with either hand. Each one is
a pair in the engine's usual form, `pose*(figure, base, opts)` and `apply*(figure, base, opts)`,
with a normalised phase `u`; `plan*` returns the plan behind it, timed in seconds, and
`chainPlans` joins plans into a scene. The article is held at a common rest (armrest, knee, desk,
or in front of the body when standing), where every action starts and ends.

Timing. A whole puff gesture takes 4.86 s (SD 1.47, Kirmizis et al. 2021) around a draw of about
2.5 s for cigars (Rosenberry et al. 2018), 1.5 to 2.6 s for cigarettes (Robinson et al. 2020).
People then rest 17 to 33 s. No measured timing for pipes was found; those values are estimates
and marked so in `SMOKING_TIMING`. A cigar is lit with about five draws 1.3 s apart, a match is
struck in 0.3 s and flares for 0.5 s (timed on film).
"""
import math
from ..js import (Obj, RangeError, at as js_at, default, div, fields, freeze_data, get, irange, is_integer, length,
    merge, nil, put, rem, sort, take as js_take, text, truthy, undefined, whole)
from ..core import three as T
from ..core.math import clamp, hash01, DEG
from ..kinematics.springs import minJerk
from ..library.anchors import anchorsOf
from ..library.burning import (createBurnState, createLighterState, createMatchState, evalBurn, evalLighter, evalMatch,
    planBurn, ASH_LIMITS, MATCH_MODEL)
from .figures import resolveHandShape
from .hand_motion import createFingerPress, createGripDrift, planHandTransition
from .hand_poses import HAND_POSES
from .prop_choreography import (MOUTH, baseKey, chainPlans, comfortSpin, createBodyFrames, createHold, createScore,
    definePropController, easiestKey as easiest, evalBodyFrames, mouthKey, mouthPlacement, pickUp, placeKey, reachFan,
    poseKey, rootSpace)

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)

def Q():
    return T.Quaternion()
UP = V(0, 1, 0)

SMOKING_REFERENCES = freeze_data(Obj(KIRMIZIS2021="Kirmizis, A., Kyritsis, K. & Delopoulos, A. (2021), Monitoring of smoking behavior in the wild using wrist-mounted inertial sensors",
    LOPEZMEYER2013="Lopez-Meyer, P. et al. (2013), Detection of hand-to-mouth gestures using a RF operated proximity sensor",
    ROBINSON2020="Robinson, R. J. et al. (2020), Cigarette topography from a one-week natural environment study",
    ROSENBERRY2018="Rosenberry, Z. R. et al. (2018), Large cigars: smoking topography and toxicant exposure",
    FILM1954="Timed on public-domain film, Tobacco and the Human Body (1954)"))

# Timing per kind of article, in seconds. `basis` names the source; `estimate` marks working values.
SMOKING_TIMING = freeze_data(Obj(cigar=freeze_data(Obj(draw=2.5, hold=0.7, exhale=2, gap=freeze_data([17, 60]), rest=30,
    lightDraws=5, lightDraw=0.75, lightEvery=1.3, breath=1, basis="ROSENBERRY2018, KIRMIZIS2021, FILM1954",
    estimate=False)), cigarette=freeze_data(Obj(draw=1.9, hold=1, exhale=1.8, gap=freeze_data([17, 60]), rest=27,
    lightDraws=2, lightDraw=0.8, lightEvery=1.4, breath=0.85, basis="ROBINSON2020, KIRMIZIS2021", estimate=False)),
    pipe=freeze_data(Obj(draw=1.5, hold=0.5, exhale=1.5, gap=freeze_data([15, 60]), rest=24, lightDraws=5,
    lightDraw=0.8, lightEvery=1.5, breath=0.5, basis="no measured source", estimate=True))))

# Limits checked by `auditSmokingCadence`.
SMOKING_CADENCE = freeze_data(Obj(gestureMin=3, gestureMax=7.5, gapMin=12, gapMax=95, drawMin=1, drawMax=3.5,
    tapsPerMinute=2))

# ── The smoker at rest ───────────────────────────────────────────────────────
def placeOf(figure, obj=undefined):
    """Current stage transform of an object, as the place it is taken from and put back to."""
    stage = figure.root.parent
    position = V()
    quaternion = Q()
    obj.updateWorldMatrix(True, False)
    obj.getWorldPosition(position)
    obj.getWorldQuaternion(quaternion)
    if stage:
        stage.worldToLocal(position)
        quaternion.premultiply(stage.getWorldQuaternion(Q()).invert())
    return freeze_data(Obj(position=position, quaternion=quaternion))

def isSeated(figure, base):
    return base.hips.dy < figure.dims.hipStand * 0.82

# Rest of the smoking hand: grip point, finger and palm directions, with +X outward.
def restSpec(figure, base, hand, rest, opts):
    chair, deskY = opts.chair, opts.deskY
    s = figure.dims.scale
    sp = rootSpace(base, hand)
    hip = base.hips.dy
    if rest == "armrest":
        frames = undefined if nil(got := get(anchorsOf(chair), "rest")) else [f for f in got if f.kind == "elbow"
            or f.kind == "forearm"]
        if not (not nil(frames) and len(frames)):
            raise RangeError("smoking: rest \"armrest\" needs a chair with armrest frames")
        stage = figure.root.parent
        here = V(base.root.x, 0, base.root.z)
        best = None
        side = -math.inf
        outward = V(*sp.dir(1, 0, 0))
        for f in frames:
            p_2 = V(*f.origin).addScaledVector(V(*f.z), f.depth / 2).applyMatrix4(f.node.matrixWorld)
            if stage:
                stage.worldToLocal(p_2)
            k = p_2.clone().sub(here).dot(outward)
            if k > side:
                side = k
                best = p_2
        # The heel of the hand lies on the end of the arm; the fingers reach past it.
        p = best.addScaledVector(V(*sp.dir(-0.012, 0, 0.048)), 1)
        p.y += 0.055 * s
        return Obj(point=p, fingers=sp.dir(-0.34, -0.1, 0.93), palm=sp.dir(-0.55, -0.83, -0.1))
    if rest == "desk":
        return Obj(point=sp.point(0.13 * s, (hip + 0.24 * s if nil(deskY) else deskY) + 0.062 * s, 0.4 * s),
            fingers=sp.dir(-0.6, 0.12, 0.79), palm=sp.dir(-0.72, -0.68, -0.1))
    if rest == "knee":
        return Obj(point=sp.point(0.135 * s, hip + 0.112 * s, 0.445 * s), fingers=sp.dir(-0.3, -0.28, 0.91),
            palm=sp.dir(-0.42, -0.88, -0.2))
    if rest == "waist":
        return Obj(point=sp.point(0.15 * s, hip + 0.18 * s, 0.3 * s), fingers=sp.dir(-0.29, -0.1, 0.95),
            palm=sp.dir(-0.86, -0.46, -0.21))
    if rest == "side":
        return Obj(point=sp.point(0.235 * s, hip - 0.205 * s, 0.075 * s), fingers=sp.dir(-0.03, -0.98, 0.2),
            palm=sp.dir(-0.93, 0.02, -0.36))
    raise RangeError(f"smoking: unknown rest \"{text(rest)}\" (expected armrest, desk, knee, waist or side)")

def score0(figure, base):
    return evalBodyFrames(figure, base, createBodyFrames())

def turned(hold, spin=undefined, *_):
    return Q().setFromAxisAngle(V(*hold.frame.y), spin)

def createSmoker(figure, base, opts=undefined, *_):
    """Smoker's set-up: how the article sits in the hand, at the lips and at rest. Planners build one
    on their own; pass it as `smoker` to share it.

      article   object from `createCigar`, `createCigarette`, `createCigaretteHolder` or `createPipe`
      hand      0 right, 1 left
      rest      'armrest' (needs `chair`), 'knee', 'desk' (`deskY` is the top), 'waist' or 'side'
      pitch     how far the lit end drops at the lips, radians (negative tilts it up)
    """
    article, hand, rest, chair, deskY, pitch = fields(opts, article=undefined, hand=0, rest=None, chair=None,
        deskY=None, pitch=None)
    info = get(get(article, "userData"), "info")
    if not info or not info.kind in ("cigar", "cigarette", "pipe",):
        raise RangeError("createSmoker: expected a cigar, cigarette or pipe")
    if hand != 0 and hand != 1:
        raise RangeError("createSmoker: hand must be 0 or 1")
    s = figure.dims.scale
    pipe = info.kind == "pipe"
    out = 1 if hand else -1
    seated = isSeated(figure, base)
    where = (("armrest" if chair else "knee") if seated else "waist") if nil(rest) else rest
    hold = createHold(figure, hand, article, 0, Obj())
    place = mouthPlacement(figure, article, Obj(
# Tilted up a little, the article leaves room for a relaxed forearm below it.
pitch=(0.42 if length(info) > 0.4 else 0.04 if pipe else -0.1) if nil(pitch) else pitch, yaw=out * (0.12 if pipe
    else 0.16), side=out * (0.012 if pipe else 0.008)))
    lips = undefined
    if pipe and not info.stemOnly:
        lips = easiest(figure, base, hand, [mouthKey(hold, place)])
    else:
        # A rod or slim stem is round, so the hand may turn about it until the wrist and elbow hang easily.
        spins = [a * (-1 if hand else 1) for a in ([-1.05, -0.7, -0.35, 0, 0.35, 0.7] if info.stemOnly else [-0.35,
            -0.17, 0, 0.17])]
        def fn(a=undefined, *_):
            hold.setSpin(a)
            return [mouthKey(hold, place)]
        found = comfortSpin(figure, base, hand, fn, Obj(spins=spins))
        hold.setSpin(found.spin)
        lips = freeze_data(merge(mouthKey(hold, place), swivel=found.swivel))
    spec = restSpec(figure, base, hand, where, Obj(chair=chair, deskY=deskY))
    home = undefined
    if not pipe:
        home = easiest(figure, base, hand, [poseKey(spec.point, spec.fingers, spec.palm, Obj(shape=hold.shape))])
    else:
        # The bowl stays upright; only its heading and a slight lean are free.
        keys = []
        away = []
        tilts = [0.15, 0.35] if info.stemOnly else [0, 0.18]
        lift = V(*hold.at)
        face = score0(figure, base).head
        for i in range(24):
            for tilt in tilts:
                q = Q().setFromEuler(T.Euler(0, base.root.yaw + i * math.pi / 12, -tilt, "YXZ"))
                p = spec.point.clone().sub(lift.clone().applyQuaternion(q))
                p.y += 0.02 * s
                keys.append(placeKey(hold, p, q))
                # At rest the stem points back toward the smoker.
                stem = V(-1, 0, 0).applyQuaternion(q).setY(0).normalize()
                back = V(face.x - spec.point.x, 0, face.z - spec.point.z).normalize()
                away.append(0.55 * (1 - stem.dot(back)))
        home = easiest(figure, base, hand, keys, Obj(prefer=lambda i, *_: away[i]))
    return freeze_data(Obj(figure=figure, base=base, article=article, kind=info.kind, info=info, hand=hand,
        other=1 - hand, hold=hold, place=place, lips=lips, home=home, rest=where, seated=seated, space=rootSpace(base,
        hand), timing=SMOKING_TIMING[info.kind], scale=s))

def smokerOf(figure, base, o):
    return createSmoker(figure, base, o) if nil(o.smoker) else o.smoker

def startAt(m, atRest=True):
    from_ = [None, None]
    if atRest:
        put(from_, m.hand, m.home)
    return from_

# ── Puff ─────────────────────────────────────────────────────────────────────
def planPuff(figure, base, opts=undefined, *_):
    """One puff: the article rises to the lips, the smoker draws, lowers it, pauses, and breathes out
    with the head tipped back a little. The gesture alone takes about 5 s.
    """
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    K = m.timing
    draw = K.draw if nil(opts.draw) else opts.draw
    h = m.hand
    s = m.scale
    score = createScore(figure, base, Obj({"from": startAt(m)}))
    score.prop(m.article, 0, Obj(hold=m.hold))
    raise_ = max(1.05, score.paceTo(h, m.lips))
    score.move(h, m.lips, Obj(duration=raise_, ahead=0.045, lift=-0.01, out=0.02))
    t1 = score.time(h) + 0.12
    score.mark("draw", t1, draw)
    score.wait(h, 0.12 + draw + 0.14)
    t2 = score.time(h)
    score.move(h, m.home, Obj(duration=max(1.15, score.paceTo(h, m.home)), ahead=0.05, lift=0.005, out=0.02))
    out = t2 + K.hold
    end = out + K.exhale
    score.mark("exhale", out, K.exhale, Obj(strength=K.breath * clamp(div(draw, K.draw), 0.5, 1.2)))
    away = (1 if h else -1) * -0.1
    score.body("head.pitch", 0.06, 0.15, raise_)
    score.body("head.pitch", 0.02, t2 - 0.05, t2 + 0.55)
    score.body("head.pitch", -0.13, max(t2 + 0.55, out - 0.35), out + 0.5)
    score.body("head.pitch", 0, end - 0.25, end + 0.75)
    score.body("head.yaw", away, out - 0.4, out + 0.45)
    score.body("head.yaw", 0, end - 0.2, end + 0.75)
    # The chest fills with the draw and sinks with the breath.
    score.body("chestLift", 0.006, t1, t1 + draw)
    score.body("chestLift", -0.001, out, end)
    score.body("chestLift", 0, end, end + 0.8)
    score.body("spine.pitch", -0.02, out - 0.3, out + 0.7)
    score.body("spine.pitch", 0, end - 0.2, end + 0.8)
    s
    return score.finish("posePuff", Obj(duration=max(score.time(h), end + 0.8), info=Obj(smoker=m, gesture=[0,
        t2 + 1.15])))

# ── Rest between puffs ───────────────────────────────────────────────────────
def planSmokeRest(figure, base, opts=undefined, *_):
    """Quiet hold between puffs. The grip breathes, the article rolls a little between the fingers now
    and then, and the head drifts. `duration` defaults to the natural gap for the article.
    """
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    duration = m.timing.rest if nil(opts.duration) else opts.duration
    seed = default(opts.seed, 3)
    h = m.hand
    s = m.scale
    if not duration > 1:
        raise RangeError("planSmokeRest: duration must exceed 1 s")
    score = createScore(figure, base, Obj({"from": startAt(m)}))
    score.prop(m.article, 0, Obj(hold=m.hold))
    drift = createGripDrift(m.hold.shape, Obj(amplitude=1.1, period=4.6, seed=seed))
    def sample(t, out=undefined, *_):
        drift.sample(t, out)
        w = minJerk(clamp(min(t, duration - t) / 0.9))
        for i in range(21):
            out.joints[i] = m.hold.shape.joints[i] + (out.joints[i] - m.hold.shape.joints[i]) * w
        return out
    calm = Obj(sample=sample)
    rolls = [Obj(t=3 + 7 * i + 2.5 * hash01(seed, i), a=(hash01(seed, 40 + i) - 0.5) * 0.34)
        for i in range(math.floor(duration / 7))]
    axis = V(0, 0, 1)
    turn = Q()
    def overlay(u, t=undefined, p=undefined, q=undefined, *_):
        # A slow roll of the wrist, out and back, every seven seconds or so.
        a = 0
        for i in range(len(rolls)):
            v = (t - rolls[i].t) / 2.6
            if v > 0 and v < 1:
                a += rolls[i].a * math.sin(math.pi * minJerk(v))
        q.multiply(turn.setFromAxisAngle(axis, a))
        p.y += 0.006 * s * abs(a)
    score.wait(h, duration, Obj(shape=calm, overlay=overlay))
    t = 1.2
    yaw = 0
    i = 0
    while t + 3.4 < duration:
        to = (hash01(seed, 80 + i) - 0.5) * 0.36
        dur = 0.55 + 0.9 * abs(to - yaw)
        pitch = (hash01(seed, 120 + i) - 0.45) * 0.09
        score.body("head.yaw", to, t, t + dur)
        score.body("head.pitch", pitch, t, t + dur)
        yaw = to
        t += dur + 2.6 + 3.2 * hash01(seed, 160 + i)
        i += 1
    if yaw != 0:
        at = max(t - 2.4, duration - 1.1)
        score.body("head.yaw", 0, at, at + 0.9)
        score.body("head.pitch", 0, at, at + 0.9)
    return score.finish("poseSmokeRest", Obj(duration=duration, info=Obj(smoker=m)))

# ── Taking, resting and stubbing ─────────────────────────────────────────────
def notchPlace(figure, article, tray, opts=undefined):
    """Resting place of a rod across a notch of an ashtray, lit end over the bowl."""
    notch, burned, slope, reach = fields(opts, notch=0, burned=0, slope=0.16, reach=0.036)
    f = get(get(anchorsOf(tray), "rest"), notch)
    info = article.userData.info
    stage = figure.root.parent
    if not f:
        raise RangeError(f"notchPlace: {text(tray.name)} has no notch {text(notch)}")
    tray.updateWorldMatrix(True, True)
    p = V(*f.origin).applyMatrix4(f.node.matrixWorld)
    z = V(*f.z).transformDirection(f.node.matrixWorld)
    if stage:
        stage.worldToLocal(p)
        z.applyQuaternion(stage.getWorldQuaternion(Q()).invert())
    x = z.clone().negate().multiplyScalar(math.cos(slope)).addScaledVector(UP, -math.sin(slope)).normalize()
    zz = V().crossVectors(x, UP).normalize()
    y = V().crossVectors(zz, x)
    quaternion = Q().setFromRotationMatrix(T.Matrix4().makeBasis(x, y, zz))
    at = whole(length(info) / 2) - burned - reach
    return freeze_data(Obj(position=p.addScaledVector(y, info.radius).addScaledVector(x, -at), quaternion=quaternion))

# Hold for picking a rod up from above with thumb and forefinger; the rod may lie either way round.
def pickHold(m, place):
    if m.kind == "pipe":
        p = pickUp(m.figure, m.base, m.hand, m.hold, place, Obj(steep=0.1))
        return Obj(hold=m.hold, key=p.key, turn=p.turn)
    best = None
    for rod in [1, -1]:
        hold = createHold(m.figure, m.hand, m.article, 0, Obj(rod=rod))
        p = pickUp(m.figure, m.base, m.hand, hold, place)
        if not best or p.key.strain < best.key.strain:
            best = Obj(hold=hold, key=p.key, turn=p.turn)
    return best

def planTakeArticle(figure, base, opts=undefined, *_):
    """Takes the article from where it lies (`from`, by default its present place: a box slot, a case,
    the ashtray) and settles it into the smoking grip at rest.
    """
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    h = m.hand
    s = m.scale
    place = placeOf(figure, m.article) if nil(opts["from"]) else opts["from"]
    pick = pickHold(m, place)
    score = createScore(figure, base)
    score.prop(m.article, 0, Obj(rest=place))
    score.move(h, pick.key, Obj(grasp=True, lift=0.07))
    got = score.time(h)
    score.body("head.pitch", 0.2, max(0, got - 1.2), got - 0.3)
    score.wait(h, 0.16)
    score.prop(m.article, got + 0.08, Obj(hold=pick.hold, turn=pick.turn))
    t = score.time(h)
    up = freeze_data(merge(pick.key, pos=freeze_data([pick.key.pos[0], pick.key.pos[1] + 0.075 * s, pick.key.pos[2]])))
    score.move(h, up, Obj(duration=0.6))
    lifted = score.time(h)
    last = score.move(h, m.home, Obj(lift=0.05, duration=max(1.25, score.paceTo(h, m.home))))
    score.prop(m.article, lifted, Obj(hold=m.hold, regrip=Obj({"from": pick.turn, "duration": last - lifted})))
    score.body("head.pitch", 0, t + 0.3, t + 1.2)
    return score.finish("poseTakeArticle", Obj(info=Obj(smoker=m, place=place)))

def planRestArticle(figure=undefined, base=undefined, opts=undefined, *_):
    """Lays the article in an ashtray notch (`direction: 'down'`) or picks it up again (`'up'`).
    `tray` is the ashtray; `burned` the length already consumed.
    """
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    h = m.hand
    s = m.scale
    if m.kind == "pipe":
        raise RangeError("planRestArticle: a pipe is not laid in an ashtray; use planTakeArticle and a stand")
    place = notchPlace(figure, m.article, opts.tray, opts) if nil(opts.place) else opts.place
    if default(opts.direction, "down") == "up":
        return freeze_data(merge(planTakeArticle(figure, base, merge(opts, Obj({"smoker": m, "from": place}))),
            name="poseRestArticle"))
    pick = pickHold(m, place)
    score = createScore(figure, base, Obj({"from": startAt(m)}))
    over = freeze_data(merge(pick.key, pos=freeze_data([pick.key.pos[0], pick.key.pos[1] + 0.07 * s, pick.key.pos[2]])))
    reach = max(1.25, score.paceTo(h, over))
    score.prop(m.article, 0, Obj(hold=pick.hold, regrip=Obj({"from": m.hold.toProp, "to": pick.turn,
        "duration": reach})))
    score.prop(m.article, reach, Obj(hold=pick.hold, turn=pick.turn))
    score.move(h, over, Obj(duration=reach, lift=0.04))
    score.body("head.pitch", 0.2, 0.1, 0.9)
    score.move(h, pick.key, Obj(duration=0.65))
    down = score.time(h)
    score.wait(h, 0.14)
    score.prop(m.article, down + 0.07, Obj(rest=place))
    score.move(h, baseKey(base, h), Obj(lift=0.06, release=True))
    score.body("head.pitch", 0, down + 0.4, down + 1.3)
    return score.finish("poseRestArticle", Obj(info=Obj(smoker=m, place=place)))

# Article over the tray with the lit end at `point` and the rod sloping down toward it.
def overTray(m, point, opts=undefined):
    slope, burned = fields(opts, slope=0.42, burned=0)
    info = m.info
    p0 = V(*m.home.pos)
    dir = V(point.x - p0.x, 0, point.z - p0.z)
    if dir.lengthSq() < 1e-4:
        dir.set(*m.space.dir(0, 0, 1))
    dir.normalize()
    keys = []
    # Any roll about the rod will do; the heading may give a little too.
    for swing in [-0.5, -0.25, 0, 0.25, 0.5]:
        for i in range(18):
            x = dir.clone().applyAxisAngle(UP, swing).multiplyScalar(math.cos(slope)).addScaledVector(UP,
                -math.sin(slope))
            z = V().crossVectors(x, UP).normalize()
            y = V().crossVectors(z, x)
            q = Q().setFromRotationMatrix(T.Matrix4().makeBasis(x, y, z)).multiply(Q().setFromAxisAngle(V(1, 0, 0),
                i * math.pi / 9))
            keys.append(placeKey(m.hold, point.clone().addScaledVector(x, -(whole(length(info) / 2) - burned)), q))
    return easiest(m.figure, m.base, m.hand, keys)

def trayPoint(figure, tray, name):
    return placeOf(figure, tray.userData.anchors[name]).position

def planAshTap(figure, base, opts=undefined, *_):
    """Carries the ash over the tray and lets it fall with `taps` light touches of the forefinger."""
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    h = m.hand
    s = m.scale
    taps = default(opts.taps, 2)
    every = 0.42
    if not opts.tray:
        raise RangeError("planAshTap: tray is required")
    if not (is_integer(taps) and taps >= 1 and taps <= 3):
        raise RangeError("planAshTap: one to three taps")
    centre = trayPoint(figure, opts.tray, "crush")
    point = V(centre.x, trayPoint(figure, opts.tray, "tap").y + 0.02 + default(opts.ash, 0.012), centre.z)
    over = overTray(m, point, opts)
    score = createScore(figure, base, Obj({"from": startAt(m)}))
    score.prop(m.article, 0, Obj(hold=m.hold))
    score.move(h, over, Obj(lift=0.035))
    t0 = score.time(h) + 0.12
    score.body("head.pitch", 0.17, 0.1, 0.9)
    press = createFingerPress(m.hold.shape, 1, Obj(travel=0.0035, down=0.42, hold=0.1))
    dip = V(1, 0, 0)
    turn = Q()
    def sample(t, out=undefined, *_):
        v = (t - 0.12) / every
        return press.sample(rem(v, 1) if v > 0 and v < taps else 0, out)
    def overlay(u, t=undefined, p=undefined, q=undefined, *_):
        v = (t - 0.12) / every
        if v <= 0 or v >= taps:
            return
        b = math.sin(math.pi * minJerk(rem(v, 1))) ** 2
        p.y -= 0.0035 * s * b
        q.multiply(turn.setFromAxisAngle(dip, 0.075 * b))
    score.wait(h, 0.12 + taps * every + 0.2, Obj(shape=Obj(sample=sample), overlay=overlay))
    score.mark("tap", t0 + 0.48 * every, 0)
    score.move(h, m.home, Obj(lift=0.03))
    score.body("head.pitch", 0, t0 + taps * every, t0 + taps * every + 0.9)
    return score.finish("poseAshTap", Obj(info=Obj(smoker=m, over=point)))

def planStubOut(figure=undefined, base=undefined, opts=undefined, *_):
    """Presses the lit end out in the tray with a slow half turn, leaves the stub and withdraws."""
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    h = m.hand
    s = m.scale
    burned = default(opts.burned, 0)
    if not opts.tray:
        raise RangeError("planStubOut: tray is required")
    floor = trayPoint(figure, opts.tray, "crush")
    slope = 0.95
    end = overTray(m, floor.clone().add(V(0, 0.002, 0)), Obj(slope=slope, burned=burned))
    above = freeze_data(merge(end, pos=freeze_data([end.pos[0], end.pos[1] + 0.06 * s, end.pos[2]])))
    score = createScore(figure, base, Obj({"from": startAt(m)}))
    turn = Q()
    axis = V(*m.hold.frame.y).applyQuaternion(m.hold.toProp)
    score.prop(m.article, 0, Obj(hold=m.hold))
    score.move(h, above, Obj(lift=0.03))
    score.body("head.pitch", 0.22, 0.1, 0.9)
    score.move(h, end, Obj(duration=0.6))
    press = 1.5
    t0 = score.time(h)
    score.mark("stub", t0, press)
    def overlay(u, t=undefined, p=undefined, q=undefined, *_):
        w = math.sin(math.pi * u) ** 2
        q.multiply(turn.setFromAxisAngle(axis, 0.3 * math.sin(2 * math.pi * u) * w))
        p.y -= 0.004 * s * w
    score.wait(h, press, Obj(overlay=overlay))
    q = Q().set(*end.quat).multiply(m.hold.toProp)
    stay = freeze_data(Obj(position=V(*end.pos).sub(m.hold.at.clone().applyQuaternion(q)), quaternion=q))
    # The stub topples from the hand into the bowl.
    lie = Q().setFromUnitVectors(V(1, 0, 0).applyQuaternion(q), V(1, 0,
        0).applyQuaternion(q).setY(-0.1).normalize()).multiply(q)
    down = floor.clone().add(V(0, m.info.radius + 0.002, 0)).sub(V(whole(length(m.info) / 2) - burned, 0,
        0).applyQuaternion(lie))
    def fall(t, p=undefined, r=undefined, *_):
        w = clamp(t / 0.24) ** 2
        p.lerpVectors(stay.position, down, w)
        r.slerpQuaternions(stay.quaternion, lie, w)
    score.prop(m.article, t0 + press + 0.1, Obj(fall=fall))
    score.move(h, baseKey(base, h), Obj(lift=0.07, release=True))
    score.body("head.pitch", 0, t0 + press, t0 + press + 0.9)
    return score.finish("poseStubOut", Obj(info=Obj(smoker=m)))

# ── Cutting ──────────────────────────────────────────────────────────────────
def planCutCigar(figure=undefined, base=undefined, opts=undefined, *_):
    """Cuts the cap off a cigar: the free hand fetches the cutter (`cutter`), closes it once and puts it back."""
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    h = m.hand
    o = m.other
    s = m.scale
    cutter = opts.cutter
    if m.kind != "cigar":
        raise RangeError("planCutCigar: only a cigar is cut")
    if not cutter:
        raise RangeError("planCutCigar: cutter is required")
    from_ = placeOf(figure, cutter) if nil(opts.cutterFrom) else opts.cutterFrom
    info = cutter.userData.info
    sp = m.space
    chest = base.hips.dy + 0.27 * s
    # Cigar level in front of the chest, cap toward the other hand.
    meet = sp.point(0.0, chest, 0.33 * s)
    mouth = m.article.userData.anchors.mouth.position
    grip = None
    for rod in [1, -1]:
        hold = createHold(figure, h, m.article, 0, Obj(rod=rod))
        keys = []
        for head in [-0.35, 0, 0.35]:
            for i in range(18):
                x = V(*sp.dir(math.cos(head), 0.12, math.sin(head))).normalize()
                z = V().crossVectors(x, UP).normalize()
                y = V().crossVectors(z, x)
                q = Q().setFromRotationMatrix(T.Matrix4().makeBasis(x, y, z)).multiply(turned(hold, i * math.pi / 9))
                keys.append(merge(placeKey(hold, meet.clone().sub(V(mouth.x, 0, 0).applyQuaternion(q)), q), rot=q))
        found = comfortSpin(figure, base, h, lambda i=undefined, *_, keys=keys: [keys[i]], Obj(spins=[i for i,
            _ in enumerate(keys)]))
        if not grip or found.cost < grip.cost:
            grip = Obj(cost=found.cost, hold=hold, key=freeze_data(merge(keys[found.spin], swivel=found.swivel)),
                quat=keys[found.spin].rot)
    open = createHold(figure, o, cutter, 0, Obj(radius=info.openRadius))
    shut = createHold(figure, o, cutter, 0, Obj(radius=info.closedRadius))
    score = createScore(figure, base, Obj({"from": startAt(m)}))
    tool = score.fetch(o, open, from_)
    pickQ = Q().set(*tool.key.quat)
    cigarAxis = V(1, 0, 0).applyQuaternion(grip.quat)
    faces = []
    for flip in [1, -1]:
        for i in range(24):
            y = cigarAxis.clone().multiplyScalar(flip)
            x = V().crossVectors(UP, y).normalize().applyAxisAngle(y, i * math.pi / 12)
            z = V().crossVectors(x, y)
            q = Q().setFromRotationMatrix(T.Matrix4().makeBasis(x, y, z))
            faces.append(placeKey(open, meet.clone().sub(V(0, 0.0026, 0).applyQuaternion(q)), q))
    # Prefer the face nearest the picked-up hand orientation so the forearm never flips over on the way.
    at = easiest(figure, base, o, faces, Obj(prefer=lambda i, *_: 0.45 * Q().set(*faces[i].quat).angleTo(pickQ) ** 2))
    # Slide on from beyond the cap.
    before = freeze_data(merge(at, pos=freeze_data(V(*at.pos).addScaledVector(cigarAxis, -0.05).toArray())))
    bring = max(1.3, score.paceTo(h, grip.key))
    score.prop(m.article, 0, Obj(hold=grip.hold, regrip=Obj({"from": m.hold.toProp, "duration": bring})))
    score.move(o, before, Obj(lift=0.04, duration=max(1.35, score.paceTo(o, before, Obj(spinRate=130)))))
    score.move(h, grip.key, Obj(at=max(0, score.time(o) - bring - 0.2), duration=bring, lift=0.03))
    meetAt = max(score.time(o), score.time(h))
    score.body("head.pitch", 0.26, 0.2, 1.1)
    score.move(o, at, Obj(at=meetAt, duration=0.7))
    score.wait(o, 0.45)
    cut = score.time(o)
    squeeze = planHandTransition(open.shape, shut.shape, Obj(duration=0.34))
    let_ = planHandTransition(shut.shape, open.shape, Obj(duration=0.4))
    travel = info.travel
    dur = squeeze.duration
    def blade(t):
        v = t - cut
        return 0 if v <= 0 else minJerk(div(v, dur)) if v < dur else 1 if v < dur + 0.2 else 1 - minJerk(clamp(div(v
            - dur - 0.2, let_.duration)))
    slide = V(1, 0, 0).applyQuaternion(Q().set(*at.quat).multiply(open.toProp))
    score.mark("cut", cut + dur * 0.7, 0)
    # The grip point moves with the blade; the hand gives way so the eye stays on the cigar.
    def overlay(u, t=undefined, p=undefined, *_):
        p.addScaledVector(slide, -travel / 2 * blade(cut + t))
    score.wait(o, dur + 0.2 + let_.duration, Obj(shape=Obj(sample=lambda t, out=undefined, *_: squeeze.sample(t,
        out) if t < dur + 0.2 else let_.sample(t - dur - 0.2, out)), overlay=overlay))
    score.move(o, before, Obj(duration=0.6))
    done = score.time(o)
    score.wait(h, max(0, done - score.time(h)))
    back = max(1.25, score.paceTo(h, m.home))
    score.prop(m.article, done, Obj(hold=m.hold, regrip=Obj({"from": grip.hold.toProp, "duration": back})))
    score.move(h, m.home, Obj(duration=back, lift=0.03))
    score.putBack(o, tool)
    score.body("head.pitch", 0, done, done + 1)
    score.drive(cutter, lambda t=undefined, *_: cutter.userData.api.setBlade(blade(t)))
    score.drive(m.article, lambda t=undefined, *_: m.article.userData.api.setCut(t >= cut + dur * 0.7))
    return score.finish("poseCutCigar", Obj(info=Obj(smoker=m)))

# ── Lighting ─────────────────────────────────────────────────────────────────
# Head-frame point the flame has to reach: the foot of a rod, or just over the rim of a bowl.
def firePoint(m):
    at = V() if m.kind == "pipe" else V(whole(length(m.info) / 2), 0, 0)
    if m.kind == "pipe":
        rim = m.article.userData.anchors.rim
        rim.updateMatrix()
        o = rim
        while o != m.article:
            o.updateMatrix()
            at.applyMatrix4(o.matrix)
            o = o.parent
    return at.applyQuaternion(m.place.quaternion).add(m.place.position)

# Keys in the head frame for a fire-lighter whose flame base sits at `spot`.
def fireKeys(m, hold, flameAt, spot, tilts, hand):
    out = 1 if hand else -1
    keys = []
    for item in tilts:
        heading, lift = js_take(item, 2)
        for i in range(18):
            x = V(-out * math.sin(heading), lift, -math.cos(heading)).normalize()
            z = V().crossVectors(x, UP).normalize()
            y = V().crossVectors(z, x)
            q = Q().setFromRotationMatrix(T.Matrix4().makeBasis(x, y, z)).multiply(turned(hold, i * math.pi / 9))
            p = spot.clone().sub(flameAt.clone().applyQuaternion(q))
            k = placeKey(hold, p, q)
            keys.append(freeze_data(merge(k, ref="head")))
    return keys

def drawLights(score, m, t0, count, every, each):
    for i in irange(count):
        score.mark("draw", t0 + 0.35 + i * every, each, Obj(lighting=True))

def planLightMatch(figure=undefined, base=undefined, opts=undefined, *_):
    """Lights the article with a match. It goes between the lips, both hands take matchbox (`box`) and
    match (`match`), the match is struck, shielded and held under the foot for the lighting draws
    (circling over the bowl of a pipe), then shaken out and dropped in the `tray`, if there is one.
    """
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    h = m.hand
    o = m.other
    s = m.scale
    box, match, tray = opts.box, opts.match, opts.tray
    K = m.timing
    pipe = m.kind == "pipe"
    if not box or not match:
        raise RangeError("planLightMatch: box and match are required")
    boxAt = placeOf(figure, box) if nil(opts.boxFrom) else opts.boxFrom
    sp = m.space
    L = length(match.userData.info)
    score = createScore(figure, base, Obj({"from": startAt(m)}))
    lean = 0.07
    chest = base.hips.dy + 0.285 * s
    score.prop(m.article, 0, Obj(hold=m.hold))
    score.prop(match, 0, Obj(hidden=True))

    # Article to the lips, where it stays.
    score.move(h, m.lips, Obj(duration=max(1.05, score.paceTo(h, m.lips)), ahead=0.045))
    score.wait(h, 0.18)
    score.prop(m.article, score.time(h) - 0.06, Obj(head=m.place))
    score.body("head.pitch", lean, 0.2, 1.2)

    # The free hand brings the box to the chest.
    boxHold = createHold(figure, o, box, 0, Obj(grasp="chuck"))
    strikeAt = sp.point(-0.035 * s, chest, 0.335 * s)
    oOut = 1 if o else -1
    boxKeys = []
    for i in range(12):
        for yaw in [0.2, 0.55, 0.9]:
            x = V(-oOut * math.cos(yaw), 0.05, math.sin(yaw)).applyAxisAngle(UP, base.root.yaw).normalize()
            y0 = V().crossVectors(V().crossVectors(x, UP), x).normalize()
            y = y0.applyAxisAngle(x, i * math.pi / 6)
            z = V().crossVectors(x, y)
            boxKeys.append(placeKey(boxHold, strikeAt.clone().sub(V(0, 0.0075,
                0).applyQuaternion(Q().setFromRotationMatrix(T.Matrix4().makeBasis(x, y, z)))),
                Q().setFromRotationMatrix(T.Matrix4().makeBasis(x, y, z))))
    def boxQ(k):
        return Q().set(*k.quat).multiply(boxHold.toProp)
    forward = V(*sp.dir(0, 0.55, 0.83))
    # One striking strip has to face up and away from the smoker.
    def facing(i, *_):
        n = abs(V(0, 0, 1).applyQuaternion(boxQ(boxKeys[i])).dot(forward))
        return 30 if n < 0.55 else 2 * (1 - n)
    boxKey = easiest(figure, base, o, boxKeys, Obj(prefer=facing))
    boxPick = score.fetch(o, boxHold, boxAt, Obj(at=0.15))
    score.move(o, boxKey, Obj(lift=0.04, duration=max(1.1, score.paceTo(o, boxKey))))

    # Match: out of the tray, onto the strip, across it.
    q0 = boxQ(boxKey)
    bx = V(1, 0, 0).applyQuaternion(q0)
    face = V(0, 0, 1).applyQuaternion(q0)
    n = face.multiplyScalar(1 if face.dot(forward) >= 0 else -1)
    centre = strikeAt
    stick = createHold(figure, h, match, 0, Obj())
    headAt = V(L / 2, 0, 0)
    def stickKeys(dir, tip):
        def fn(_, i):
            x = dir.clone().normalize()
            z = V().crossVectors(x, UP).normalize()
            y = V().crossVectors(z, x)
            q = Q().setFromRotationMatrix(T.Matrix4().makeBasis(x, y, z)).multiply(turned(stick, i * math.pi / 9))
            return placeKey(stick, tip.clone().sub(headAt.clone().applyQuaternion(q)), q)
        return [fn(undefined, i) for i in range(18)]
    strip = n.clone().multiplyScalar(0.0175 + 0.0016).add(centre)
    towardHand = V(*sp.dir(1, 0, 0))
    along = bx.clone().multiplyScalar(1 if bx.dot(towardHand) >= 0 else -1)
    lay = n.clone().multiplyScalar(-0.62).addScaledVector(along, -0.75)
    start = easiest(figure, base, h, stickKeys(lay, strip.clone().addScaledVector(along, -0.02)))
    def shift(k=undefined, v=undefined, *_):
        return freeze_data(merge(k, pos=freeze_data([k.pos[0] + v.x, k.pos[1] + v.y, k.pos[2] + v.z])))
    stop = shift(start, along.clone().multiplyScalar(0.043))
    pick = shift(start, along.clone().multiplyScalar(0.042).addScaledVector(n, 0.004))
    score.move(h, pick, Obj(grasp=True, at=max(score.time(h), score.time(o) - 0.75), out=0.03))
    taken = max(score.time(h), score.time(o))
    score.wait(h, taken - score.time(h) + 0.25)
    slideOpen = taken - 0.35
    score.prop(match, taken + 0.12, Obj(hold=stick))
    score.move(h, shift(pick, along.clone().multiplyScalar(0.035).addScaledVector(n, 0.018)), Obj(duration=0.55))
    score.move(h, shift(start, n.clone().multiplyScalar(0.012)), Obj(duration=0.6))
    score.move(h, start, Obj(duration=0.3))
    score.wait(h, 0.12)
    struck = score.time(h)
    score.mark("strike", struck, MATCH_MODEL.strike)
    score.move(h, stop, Obj(duration=MATCH_MODEL.strike))
    score.move(h, shift(stop, along.clone().multiplyScalar(0.05).addScaledVector(n, 0.03)), Obj(duration=0.6))

    # Flame under the foot. It eats its way back along the stick, and the hand follows.
    spot = firePoint(m)
    base_ = spot.clone().add(V(0, 0.004 if pipe else -0.0195, 0 if pipe else 0.001))
    charred = Obj(burned=0)
    fire = easiest(figure, base, h, fireKeys(m, stick, headAt, base_, [[1.15, -0.62], [0.7, -0.62], [1.4,
        -0.5]] if pipe else [[1.2, 0.18], [0.75, 0.22], [1.5, 0.1]], h))
    gather = max(1.1, score.paceTo(h, fire))
    score.move(h, fire, Obj(duration=gather, ahead=0.05))
    lit = score.time(h)
    count = K.lightDraws if nil(opts.draws) else opts.draws
    span = 0.35 + count * K.lightEvery + 0.35
    state = createMatchState()
    axisM = V(1, 0, 0)
    turn = Q()
    circle = 0.0065 if pipe else 0.0035
    score.mark("light", lit - 0.05, span)
    drawLights(score, m, lit, count, K.lightEvery, K.lightDraw)
    def feed(t, p, q, w):
        evalMatch(Obj(struck=struck), t, state)
        charred.burned = max(0, state.burned - 0.004)
        p.addScaledVector(axisM.set(1, 0, 0).applyQuaternion(turn.copy(q).multiply(stick.toProp)), charred.burned * w)
    def overlay(u, t=undefined, p=undefined, q=undefined, *_):
        w = minJerk(clamp(min(t, span - t) / 0.4))
        a = 2 * math.pi * t / 1.9
        p.x += circle * w * math.cos(a)
        p.z += circle * w * math.sin(a)
        feed(lit + t, p, q, minJerk(clamp(t / 0.5)))
    score.wait(h, span, Obj(overlay=overlay))
    spent = V(*fire.pos)
    spentQ = Q().set(*fire.quat)
    feed(lit + span, spent, spentQ, 1)
    score.rebase(h, freeze_data(merge(fire, pos=freeze_data(spent.toArray()))))

    # The other hand, box and all, curves round the flame.
    cupQ = score.frames.headQ
    spotStage = base_.clone().applyQuaternion(cupQ).add(score.frames.head)
    cupPoint = spotStage.clone().add(V(*rootSpace(base, o).dir(0.062, -0.022, 0.035)).multiplyScalar(s))
    cupShape = resolveHandShape(boxHold.shape)
    cup = easiest(figure, base, o, [poseKey(cupPoint, rootSpace(base, o).dir(*f), rootSpace(base, o).dir(-0.95, 0.05,
        -0.3), Obj(shape=cupShape)) for f in [[-0.2, 0.75, 0.3], [-0.35, 0.8, 0], [0, 0.9, 0.2]]])
    score.move(o, cup, Obj(at=max(score.time(o), struck + 0.75), ahead=0.04))
    score.wait(o, max(0, lit + span - 0.2 - score.time(o)))
    score.body("head.pitch", lean + 0.05, lit - 0.9, lit)

    # Shaken out with the wrist, dropped, and back to the article.
    away = lit + span
    clear = poseKey(sp.point(0.23 * s, chest + 0.03 * s, 0.36 * s), sp.dir(-0.35, 0.1, 0.93), sp.dir(-0.7, -0.7, 0),
        Obj(shape=stick.shape))
    clearKey = easiest(figure, base, h, [clear])
    release = score.move(h, clearKey, Obj(ahead=0.03, duration=max(0.75, score.paceTo(h, clearKey))))
    shake = 0.85
    out = release + 0.42
    wag = V(1, 0, 0)
    def overlay_2(u, t=undefined, p=undefined, q=undefined, *_):
        q.multiply(turn.setFromAxisAngle(wag, 0.24 * math.sin(2 * math.pi * 3.6 * t) * math.sin(math.pi * u) ** 2))
    score.wait(h, shake, Obj(overlay=overlay_2))
    score.mark("out", out, 0)
    if tray:
        rim = trayPoint(figure, tray, "crush")
        high = rim.clone().add(V(0, 0.085, 0))
        drop = easiest(figure, base, h, stickKeys(V(*sp.dir(-0.35, -0.75, 0.55)), high))
        score.move(h, drop, Obj(lift=0.03))
        score.wait(h, 0.12)
        t1 = score.time(h)
        q = Q().set(*drop.quat).multiply(stick.toProp)
        p1 = V(*drop.pos).sub(stick.at.clone().applyQuaternion(q))
        flat = Q().setFromEuler(T.Euler(0, 0.7, 0))
        p2 = rim.clone().add(V(0.004, 0.003, 0.002))
        T1 = math.sqrt(2 * max(0.01, p1.y - p2.y) / 9.81)
        def fall(t, p=undefined, r=undefined, *_):
            v = clamp(t / T1)
            p.lerpVectors(p1, p2, v)
            p.y = p1.y + (p2.y - p1.y) * v * v
            r.slerpQuaternions(q, flat, v)
        score.prop(match, t1, Obj(fall=fall))
        score.mark("discard", t1, T1)
    else:
        score.prop(match, score.time(h) + 0.05, Obj(hidden=True))

    # Box goes back while the hand returns for the article.
    score.putBack(o, boxPick, Obj(at=away))
    score.move(h, m.lips, Obj(grasp=True, ahead=0.07))
    score.wait(h, 0.2)
    back = score.time(h)
    score.prop(m.article, back - 0.08, Obj(hold=m.hold))
    score.move(h, m.home, Obj(duration=max(1.15, score.paceTo(h, m.home)), ahead=0.05))
    score.body("head.pitch", -0.1, back + 0.1, back + 0.9)
    score.mark("exhale", back + 0.45, K.exhale * 0.9, Obj(strength=K.breath))
    score.body("head.pitch", 0, back + 0.45 + K.exhale * 0.9, back + 1.45 + K.exhale * 0.9)

    glow = createMatchState()
    qs = Q()
    def fn(t=undefined, *_):
        match.userData.api.setMatch(evalMatch(Obj(struck=struck, out=out), t, glow))
        match.userData.api.setUpright(figure.stageQuat(match, qs))
    score.drive(match, fn)
    score.drive(box, lambda t=undefined, *_: box.userData.api.setOpen(minJerk(clamp((t - slideOpen) / 0.35)) * 0.75 * (1
        - minJerk(clamp((t - taken - 0.6) / 0.35)))))
    return score.finish("poseLightMatch", Obj(duration=max(score.time(h), score.time(o), back + 1.5 + K.exhale * 0.9),
        info=Obj(smoker=m, struck=struck, out=out, lit=[lit, span])))

def planLightLighter(figure=undefined, base=undefined, opts=undefined, *_):
    """Lights the article with a flint lighter in the other hand while the smoking hand holds it to the lips."""
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    h = m.hand
    o = m.other
    s = m.scale
    lighter = opts.lighter
    K = m.timing
    pipe = m.kind == "pipe"
    if not lighter:
        raise RangeError("planLightLighter: lighter is required")
    from_ = placeOf(figure, lighter) if nil(opts.lighterFrom) else opts.lighterFrom
    info = lighter.userData.info
    score = createScore(figure, base, Obj({"from": startAt(m)}))
    slab = info.depth < 0.03
    up = [2, 30, 6, 10]
    hold = createHold(figure, o, lighter, 0, Obj(slab=[info.split, info.width, info.depth],
        thumb=up) if slab else Obj())
    score.prop(m.article, 0, Obj(hold=m.hold))
    jet = lighter.userData.anchors.flame.parent.position
    flameAt = V(jet.x, jet.y, jet.z)
    spot = firePoint(m).add(V(0, 0.012 if pipe else -0.02, 0 if pipe else 0.001))
    # The case leans as far as the wrist asks for, up to about 50 degrees; the flame still rises.
    keys = []
    leans = []
    for i in range(16):
        for tip in [0.6, 0.9, 1.2] if pipe else [0.3, 0.6, 0.9]:
            for way in [0, 1, 2, 3]:
                q = Q().setFromAxisAngle(UP, i * math.pi / 8).premultiply(Q().setFromAxisAngle(V(math.cos(way * math.pi
                    / 2), 0, math.sin(way * math.pi / 2)), tip))
                keys.append(freeze_data(merge(placeKey(hold, spot.clone().sub(flameAt.clone().applyQuaternion(q)), q),
                    ref="head")))
                leans.append(0.3 * tip)
    fire = easiest(figure, base, o, keys, Obj(prefer=lambda i, *_: leans[i]))
    tool = score.fetch(o, hold, from_)
    go = score.time(o)
    score.move(o, fire, Obj(duration=max(1.2, score.paceTo(o, fire)), ahead=0.05))
    there = score.time(o)
    raise_ = max(1.05, score.paceTo(h, m.lips))
    score.move(h, m.lips, Obj(at=max(0, there - raise_ - 0.1), duration=raise_, ahead=0.045))
    open = max(there, score.time(h)) + 0.12
    flick = open + 0.45
    lit = flick + 0.4
    count = K.lightDraws if nil(opts.draws) else opts.draws
    span = 0.35 + count * K.lightEvery + 0.3
    close = lit + span
    thumb = createFingerPress(hold.shape, 0, Obj(travel=0.006, down=0.4, hold=0.2))
    def press(t=undefined, at=undefined, d=undefined, *_):
        return clamp(div(t - at, d))
    def sample(t, out=undefined, *_):
        x = there + t
        a = press(x, open - 0.05, 0.4)
        b = press(x, flick - 0.1, 0.42)
        c = press(x, close - 0.05, 0.42)
        return thumb.sample(c if c > 0 else b if b > 0 else a, out)
    score.wait(o, close + 0.45 - there, Obj(shape=Obj(sample=sample)))
    score.wait(h, close + 0.1 - score.time(h))
    score.mark("light", lit - 0.1, span)
    drawLights(score, m, lit, count, K.lightEvery, K.lightDraw)
    score.body("head.pitch", 0.1, go, there)
    score.putBack(o, tool)
    t2 = score.time(h)
    score.move(h, m.home, Obj(duration=max(1.15, score.paceTo(h, m.home)), ahead=0.05))
    score.body("head.pitch", -0.1, t2 + 0.1, t2 + 0.9)
    score.mark("exhale", t2 + 0.5, K.exhale * 0.9, Obj(strength=K.breath))
    score.body("head.pitch", 0, t2 + 0.5 + K.exhale * 0.9, t2 + 1.5 + K.exhale * 0.9)
    state = createLighterState()
    qs = Q()
    def fn(t=undefined, *_):
        lighter.userData.api.setLighter(evalLighter(Obj(open=open, flick=flick, close=close), t, state))
        lighter.userData.api.setUpright(figure.stageQuat(lighter, qs))
    score.drive(lighter, fn)
    s
    return score.finish("poseLightLighter", Obj(duration=max(score.time(o), t2 + 1.5 + K.exhale * 0.9),
        info=Obj(smoker=m, lit=[lit, span])))

# ── Pipe work ────────────────────────────────────────────────────────────────
def needPipe(m, name):
    if m.kind != "pipe":
        raise RangeError(f"{text(name)}: a pipe is required")

def rimOf(m, key):
    at = V()
    rim = m.article.userData.anchors.rim
    o = rim
    while o != m.article:
        o.updateMatrix()
        at.applyMatrix4(o.matrix)
        o = o.parent
    q = Q().set(*key.quat).multiply(m.hold.toProp)
    return Obj(rim=at.applyQuaternion(q).add(V(*key.pos)).sub(m.hold.at.clone().applyQuaternion(q)), up=V(0, 1,
        0).applyQuaternion(q))

def planPipeFill(figure=undefined, base=undefined, opts=undefined, *_):
    """Fills the bowl in `pinches` from an open pouch (`pouch`), pressing each in, then firms it with the
    `tamper`. Real filling takes half a minute or more; the default is about that.
    """
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    h = m.hand
    o = m.other
    s = m.scale
    pouch, tamper = opts.pouch, opts.tamper
    pinches = default(opts.pinches, 3)
    needPipe(m, "planPipeFill")
    if not pouch:
        raise RangeError("planPipeFill: pouch is required")
    score = createScore(figure, base, Obj({"from": startAt(m)}))
    sp = m.space
    # The bowl comes to the middle, where both hands meet and the eyes can follow.
    mid = []
    low = base.hips.dy + 0.2 * s
    for i in range(24):
        q = Q().setFromEuler(T.Euler(0, base.root.yaw + i * math.pi / 12, 0, "YXZ"))
        mid.append(placeKey(m.hold, sp.point(0.045 * s, low, 0.34 * s).sub(m.hold.at.clone().applyQuaternion(q)), q))
    work = easiest(figure, base, h, mid)
    rim = rimOf(m, work).rim
    leaf = trayPoint(figure, pouch, "leaf")
    score.prop(m.article, 0, Obj(hold=m.hold))
    score.move(h, work, Obj(lift=0.03))
    score.body("head.pitch", 0.3, 0.2, 1.2)
    score.body("spine.pitch", 0.05, 0.2, 1.3)
    grab = HAND_POSES.pinch
    def tip(p, *_):
        fan = reachFan(base, o, p, grab)
        return easiest(figure, base, o, [f.key for f in fan], Obj(prefer=lambda i,
            *_: 0.5 * (1 - math.sin(fan[i].fall))))
    atLeaf = tip(leaf.clone())
    atRim = tip(rim.clone().add(V(0, 0.004, 0)))
    above = freeze_data(merge(atRim, pos=freeze_data([atRim.pos[0], atRim.pos[1] + 0.045 * s, atRim.pos[2]])))
    fills = []
    for i in irange(pinches):
        score.move(o, atLeaf, Obj(grasp=True, lift=0.05, duration=max(1, score.paceTo(o, atLeaf))))
        score.wait(o, 0.35)
        score.move(o, above, Obj(lift=0.04, duration=max(1.05, score.paceTo(o, above))))
        score.move(o, atRim, Obj(duration=0.4))
        # Two small presses with a twist of the fingertips.
        twist = Q()
        z = V(0, 0, 1)
        def overlay(u, t=undefined, p=undefined, q=undefined, *_, twist=twist, z=z):
            b = math.sin(2 * math.pi * u) ** 2
            p.y -= 0.0055 * s * b
            q.multiply(twist.setFromAxisAngle(z, 0.12 * math.sin(2 * math.pi * u) * b))
        score.wait(o, 1.3, Obj(overlay=overlay))
        fills.append(score.time(o) - 0.65)
        score.mark("fill", score.time(o) - 1.3, 1.3)
        score.move(o, above, Obj(duration=0.45))
    if tamper:
        from_ = placeOf(figure, tamper) if nil(opts.tamperFrom) else opts.tamperFrom
        grip = createHold(figure, o, tamper, 0, Obj())
        top = easiest(figure, base, o, [placeKey(grip, rim.clone().add(V(0, -0.0045, 0)), Q().setFromAxisAngle(UP,
            i * math.pi / 12)) for i in range(24)])
        hover = freeze_data(merge(top, pos=freeze_data([top.pos[0], top.pos[1] + 0.05 * s, top.pos[2]])))
        tool = score.fetch(o, grip, from_)
        score.move(o, hover, Obj(lift=0.03, duration=max(1.1, score.paceTo(o, hover))))
        score.move(o, top, Obj(duration=0.45))
        score.mark("tamp", score.time(o), 2.4)
        def overlay_2(u, t=undefined, p=undefined, *_):
            p.y -= 0.004 * s * math.sin(3 * math.pi * u) ** 2
        score.wait(o, 2.4, Obj(overlay=overlay_2))
        score.move(o, hover, Obj(duration=0.45))
        score.putBack(o, tool, Obj(home=False))
    score.move(o, baseKey(base, o), Obj(lift=0.05, release=True))
    done = score.time(o) - 0.9
    score.move(h, m.home, Obj(at=max(score.time(h), done), lift=0.03))
    score.body("head.pitch", 0, done, done + 1)
    score.body("spine.pitch", 0, done, done + 1.1)
    def fn(t=undefined, *_):
        v = default(opts.fillStart, 0)
        for i in range(len(fills)):
            v += div(1 - default(opts.fillStart, 0), len(fills)) * minJerk(clamp((t - fills[i] + 0.4) / 0.8))
        m.article.userData.api.setFill(v)
    score.drive(m.article, fn)
    return score.finish("posePipeFill", Obj(info=Obj(smoker=m)))

def planPipeInMouth(figure=undefined, base=undefined, opts=undefined, *_):
    """Hands-free pipe: it goes between the teeth, the hand lets go and rests for `duration` seconds
    while the smoker sips, then takes it again.
    """
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    h = m.hand
    K = m.timing
    duration = default(opts.duration, 16)
    seed = default(opts.seed, 9)
    if not duration >= 3:
        raise RangeError("planPipeInMouth: duration must be at least 3 s")
    score = createScore(figure, base, Obj({"from": startAt(m)}))
    idle = baseKey(base, h)
    score.prop(m.article, 0, Obj(hold=m.hold))
    score.move(h, m.lips, Obj(duration=max(1.05, score.paceTo(h, m.lips)), ahead=0.045))
    score.wait(h, 0.35)
    free = score.time(h)
    score.prop(m.article, free - 0.12, Obj(head=m.place))
    score.move(h, idle, Obj(ahead=0.06, release=True, duration=max(1.2, score.paceTo(h, idle))))
    settle = score.time(h)
    end = settle + duration
    i = 0
    t = settle + 1.5
    while t + K.draw + 2.5 < end:
        score.mark("draw", t, K.draw)
        score.mark("exhale", t + K.draw + 0.5, K.exhale, Obj(strength=K.breath * 0.6))
        t += max(12, K.gap[0]) + 9 * hash01(seed, i)
        i += 1
    yaw = 0
    i = 0
    t = settle + 0.6
    while t + 3.2 < end:
        to = (hash01(seed, 20 + i) - 0.5) * 0.4
        d = 0.6 + abs(to - yaw)
        score.body("head.yaw", to, t, t + d)
        yaw = to
        t += d + 2.8 + 3 * hash01(seed, 50 + i)
        i += 1
    score.body("head.yaw", 0, end - 0.6, end + 0.4)
    score.wait(h, duration)
    score.move(h, m.lips, Obj(grasp=True, ahead=0.07, duration=max(1.2, score.paceTo(h, m.lips))))
    score.wait(h, 0.3)
    score.prop(m.article, score.time(h) - 0.1, Obj(hold=m.hold))
    score.move(h, m.home, Obj(duration=max(1.15, score.paceTo(h, m.home)), ahead=0.05))
    return score.finish("posePipeInMouth", Obj(info=Obj(smoker=m, free=[free, end])))

def planPipeGesture(figure=undefined, base=undefined, opts=undefined, *_):
    """Makes a point with the pipe: the bowl turns in the hand until the stem leads, moves out toward
    `target` (a stage point, default ahead and to the side) with `beats` small strokes, and returns.
    """
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    h = m.hand
    s = m.scale
    beats = default(opts.beats, 2)
    sp = m.space
    needPipe(m, "planPipeGesture")
    point = createHold(figure, h, m.article, 0, Obj(bowl="present"))
    at = sp.point(0.13 * s, base.hips.dy + 0.33 * s, 0.4 * s)
    aim = V(*opts.target).sub(at).normalize() if truthy(opts.target) else V(*sp.dir(-0.62, 0.14, 0.77)).normalize()
    keys = []
    # The stem runs along local -X; roll about it is free within reason.
    for i in range(24):
        x = aim.clone().negate()
        y = UP.clone().addScaledVector(x, -x.y).normalize().applyAxisAngle(x, i * math.pi / 12)
        z = V().crossVectors(x, y)
        q = Q().setFromRotationMatrix(T.Matrix4().makeBasis(x, y, z))
        keys.append(placeKey(point, at.clone().sub(point.at.clone().applyQuaternion(q)), q))
    # A lit bowl may lean, not tip out: at most about 35 degrees.
    def upright(i=undefined, *_):
        a = min(i, 24 - i) * 15
        return 25 if a > 36 else a / 60
    out = easiest(figure, base, h, keys, Obj(prefer=upright))
    score = createScore(figure, base, Obj({"from": startAt(m)}))
    go = max(1.3, score.paceTo(h, out))
    score.prop(m.article, 0, Obj(hold=point, regrip=Obj({"from": m.hold.toProp, "duration": go})))
    score.move(h, out, Obj(duration=go, lift=0.03))
    every = 0.85
    reach = 0.032 * s
    turn = Q()
    side = V(1, 0, 0)
    def overlay(u, t=undefined, p=undefined, q=undefined, *_):
        v = (t - 0.25) / every
        if v <= 0 or v >= beats:
            return
        b = math.sin(math.pi * minJerk(rem(v, 1))) ** 2
        p.addScaledVector(aim, reach * b)
        p.y -= 0.012 * s * b
        q.multiply(turn.setFromAxisAngle(side, 0.09 * b))
    score.wait(h, 0.25 + beats * every + 0.5, Obj(overlay=overlay))
    back = max(1.3, score.paceTo(h, m.home))
    t1 = score.time(h)
    score.prop(m.article, t1, Obj(hold=m.hold, regrip=Obj({"from": point.toProp, "duration": back})))
    score.move(h, m.home, Obj(duration=back, lift=0.02))
    def fn():
        c = math.cos(base.root.yaw)
        n = math.sin(base.root.yaw)
        return [aim.x * c - aim.z * n, aim.x * n + aim.z * c]
    score.body("head.yaw", clamp(math.atan2(*fn()), -0.5, 0.5) * 0.6, 0.1, 0.9)
    score.body("head.pitch", -0.03, 0.1, 0.9)
    for i in irange(beats):
        t = go + 0.25 + i * every
        score.body("head.pitch", 0.035, t + 0.05, t + 0.42)
        score.body("head.pitch", -0.02, t + 0.42, t + 0.84)
    score.body("head.pitch", 0, t1, t1 + 0.9)
    score.body("head.yaw", 0, t1, t1 + 0.9)
    score.body("spine.pitch", 0.045, 0.2, go)
    score.body("spine.pitch", 0, t1, t1 + 1.1)
    return score.finish("posePipeGesture", Obj(info=Obj(smoker=m, aim=aim)))

def planPipeKnock(figure=undefined, base=undefined, opts=undefined, *_):
    """Turns the bowl over the tray and knocks it out against the rim with `knocks` taps."""
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    h = m.hand
    s = m.scale
    knocks = default(opts.knocks, 3)
    every = 0.5
    needPipe(m, "planPipeKnock")
    if not opts.tray:
        raise RangeError("planPipeKnock: tray is required")
    centre = trayPoint(figure, opts.tray, "crush")
    rimY = trayPoint(figure, opts.tray, "tap").y
    keys = []
    top = V()
    o = m.article.userData.anchors.rim
    while o != m.article:
        o.updateMatrix()
        top.applyMatrix4(o.matrix)
        o = o.parent
    for i in range(24):
        for over_2 in [1.9, 2.3, -1.9, -2.3]:
            q = Q().setFromEuler(T.Euler(0, i * math.pi / 12, over_2, "YXZ"))
            p = V(centre.x, rimY + 0.022, centre.z).sub(top.clone().applyQuaternion(q))
            keys.append(placeKey(m.hold, p, q))
    over = easiest(figure, base, h, keys)
    above = freeze_data(merge(over, pos=freeze_data([over.pos[0], over.pos[1] + 0.05 * s, over.pos[2]])))
    score = createScore(figure, base, Obj({"from": startAt(m)}))
    score.prop(m.article, 0, Obj(hold=m.hold))
    score.move(h, above, Obj(lift=0.03, duration=max(1.4, score.paceTo(h, above))))
    score.move(h, over, Obj(duration=0.45))
    score.body("head.pitch", 0.22, 0.2, 1.1)
    t0 = score.time(h)
    for i in irange(knocks):
        score.mark("knock", t0 + 0.1 + (i + 0.5) * every, 0)
    def overlay(u, t=undefined, p=undefined, *_):
        v = (t - 0.1) / every
        if v > 0 and v < knocks:
            p.y += 0.016 * s * math.sin(math.pi * rem(v, 1)) ** 2 * (1 if rem(v,
                1) < 0.5 else 1) - 0.004 * s * math.sin(math.pi * rem(v, 1)) ** 8
    score.wait(h, 0.1 + knocks * every + 0.2, Obj(overlay=overlay))
    score.move(h, above, Obj(duration=0.5))
    score.move(h, m.home, Obj(lift=0.02, duration=max(1.4, score.paceTo(h, m.home))))
    score.body("head.pitch", 0, t0 + knocks * every, t0 + knocks * every + 1)
    def fn(t=undefined, *_):
        if opts.empty is not False:
            m.article.userData.api.setFill(1 - 0.98 * minJerk(clamp(div(t - t0 - 0.1, knocks * every))))
    score.drive(m.article, fn)
    return score.finish("posePipeKnock", Obj(info=Obj(smoker=m)))

# ── A whole smoke ────────────────────────────────────────────────────────────
def planSmokingSession(figure=undefined, base=undefined, opts=undefined, *_):
    """Plans `duration` seconds of unhurried smoking: rests of natural, uneven length, one puff after
    each, and a visit to the ashtray when the ash has grown. Returns a chain of plans.
    """
    if opts is undefined:
        opts = Obj()
    m = smokerOf(figure, base, opts)
    duration = default(opts.duration, 180)
    seed = default(opts.seed, 1)
    tray = default(opts.tray, None)
    lo, hi = js_take([m.timing.rest * 0.75, m.timing.rest * 1.3] if nil(opts.gap) else opts.gap, 2)
    puff = planPuff(figure, base, Obj(smoker=m))
    plans = []
    if not (lo >= SMOKING_CADENCE.gapMin and hi >= lo):
        raise RangeError(f"planSmokingSession: gaps below {text(SMOKING_CADENCE.gapMin)} s are not a natural cadence")
    tap = planAshTap(figure, base, Obj(smoker=m, tray=tray, taps=default(opts.taps,
        1))) if tray and m.kind != "pipe" else None
    perPuff = m.info.rate * 60 * 0.9
    t = 0
    ash = default(opts.ash, 0)
    i = 0
    while t < duration:
        gap = lo + (hi - lo) * hash01(seed, 500 + i) - (puff.duration - puff.info.gesture[1] if i else 0)
        due = tap and ash > 0.62 * (m.info.ashMax or ASH_LIMITS.cigar)
        quiet = max(2, gap - (tap.duration if due else 0) if i else min(gap, 6))
        plans.append(planSmokeRest(figure, base, Obj(smoker=m, duration=quiet, seed=seed + i)))
        t += quiet
        if due:
            plans.append(tap)
            t += tap.duration
            ash = 0.002
        plans.append(puff)
        t += puff.duration
        ash += perPuff * ((quiet + puff.duration) / 60)
        i += 1
    return chainPlans(plans)

def auditSmokingCadence(events=undefined, limits=undefined, *_):
    """Checks the rhythm of a timeline from its events: length of the draws, time from one puff to the
    next, and how often the ash is tapped. Lighting draws are left out.
    """
    if limits is undefined:
        limits = SMOKING_CADENCE
    draws = sort([e for e in events if e.type == "draw" and not e.lighting], lambda a, b: a.t - b.t)
    taps = [e for e in events if e.type == "tap"]
    violations = []
    gaps = []
    for d in draws:
        if d.duration < limits.drawMin or d.duration > limits.drawMax:
            violations.append(Obj(code="DRAW_DURATION", t=d.t, measured=d.duration, required=[limits.drawMin,
                limits.drawMax]))
    for i in range(1, len(draws)):
        gap = draws[i].t - js_at(draws, i - 1).t - js_at(draws, i - 1).duration
        gaps.append(gap)
        if gap < limits.gapMin:
            violations.append(Obj(code="PUFFS_TOO_CLOSE", t=draws[i].t, measured=gap, required=[limits.gapMin,
                limits.gapMax]))
        elif gap > limits.gapMax:
            violations.append(Obj(code="PUFFS_TOO_FAR", t=draws[i].t, measured=gap, required=[limits.gapMin,
                limits.gapMax]))
    span = draws[len(draws) - 1].t - draws[0].t if len(draws) > 1 else 0
    if span > 60 and div(len(taps), span / 60) > limits.tapsPerMinute:
        violations.append(Obj(code="ASH_TAPPED_TOO_OFTEN", t=taps[0].t, measured=div(len(taps), span / 60), required=[0,
            limits.tapsPerMinute]))
    return Obj(ok=len(violations) == 0, violations=violations, draws=len(draws), gaps=gaps)

# ── Fire and smoke along a timeline ──────────────────────────────────────────
def createSmokingEffects(timeline=undefined, article=undefined, opts=undefined, *_):
    """Drives the coal, the ash and the smoke of an article from a plan or a chain. `lit: true` starts
    with a burning article; otherwise the timeline's own `light` event starts it. Pass a tip plume,
    an exhaled cloud and an ashtray to have them follow. `update(t)` is frame-pure.
    """
    plume, cloud, tray, lit, burned, ash = fields(opts, plume=None, cloud=None, tray=None, lit=False, burned=0, ash=0)
    info = article.userData.info
    api = article.userData.api
    pipe = info.kind == "pipe"
    kept = [e for e in timeline.events if e.type in ("light", "draw", "tap", "stub",)]
    burn = planBurn(Obj(burnable=info.burnable, rate=info.rate, ashMax=0 if pipe else info.ashMax, burnedAtStart=burned,
        ashAtStart=ash, events=[Obj(type=it.type, t=it.t, duration=it.duration) for it in ([e for e in kept
        if e.type != "light"] if lit else kept)]))
    if not lit and not length(burn.lights):
        raise RangeError("createSmokingEffects: the timeline never lights the article; pass lit: true")
    breaths = [e for e in timeline.events if e.type == "exhale"]
    state = createBurnState()
    past = createBurnState()
    p = V()
    q = Q()
    d = V()
    tip = V()
    rim = V()
    if pipe:
        o = article.userData.anchors.rim
        while o != article:
            o.updateMatrix()
            rim.applyMatrix4(o.matrix)
            o = o.parent
    # Where the smoke leaves the article, in its own frame.
    def local(s, out=undefined):
        return out.copy(rim) if pipe else out.set(whole(length(info) / 2) - s.burned + s.ash + 0.001, 0, 0)
    def source(t, out=undefined, *_):
        if t < 0 and not lit:
            out.strength = 0
        x = max(0, t)
        evalBurn(burn, x, past)
        timeline.propAt(article, x, p, q)
        local(past, tip).applyQuaternion(q).add(p)
        out.x = tip.x
        out.y = tip.y
        out.z = tip.z
        out.strength = 0 if t < 0 and not lit else past.smoke * (0.7 if pipe else 1)
        return out
    def lips(t=undefined, out=undefined, *_):
        timeline.mouthAt(t, p, d)
        out.x = p.x + d.x * 0.006
        out.y = p.y + d.y * 0.006
        out.z = p.z + d.z * 0.006
        out.dx = d.x
        out.dy = d.y
        out.dz = d.z
        out.strength = 1
        return out
    cone = math.pi * info.radius ** 2
    def update(t=undefined, *_):
        evalBurn(burn, t, state)
        api.setBurn(state)
        if plume:
            plume.userData.api.setPlume(t, source)
        if cloud:
            cloud.userData.api.setCloud(t, breaths, lips)
        if tray and not pipe:
            tray.userData.api.setAsh(state.fallen * cone / 1.2e-5)
        return state
    return freeze_data(Obj(burn=burn, state=state, source=source, lips=lips, breaths=breaths, update=update))

# ── Controllers ──────────────────────────────────────────────────────────────
take = definePropController("poseTakeArticle", planTakeArticle)
cut = definePropController("poseCutCigar", planCutCigar)
byMatch = definePropController("poseLightMatch", planLightMatch)
byLighter = definePropController("poseLightLighter", planLightLighter)
puffs = definePropController("posePuff", planPuff)
rests = definePropController("poseSmokeRest", planSmokeRest)
tapping = definePropController("poseAshTap", planAshTap)
resting = definePropController("poseRestArticle", planRestArticle)
stub = definePropController("poseStubOut", planStubOut)
fill = definePropController("posePipeFill", planPipeFill)
clenched = definePropController("posePipeInMouth", planPipeInMouth)
pointing = definePropController("posePipeGesture", planPipeGesture)
knock = definePropController("posePipeKnock", planPipeKnock)

poseTakeArticle = take.pose
applyTakeArticle = take.apply
poseCutCigar = cut.pose
applyCutCigar = cut.apply
poseLightMatch = byMatch.pose
applyLightMatch = byMatch.apply
poseLightLighter = byLighter.pose
applyLightLighter = byLighter.apply
posePuff = puffs.pose
applyPuff = puffs.apply
poseSmokeRest = rests.pose
applySmokeRest = rests.apply
poseAshTap = tapping.pose
applyAshTap = tapping.apply
poseRestArticle = resting.pose
applyRestArticle = resting.apply
poseStubOut = stub.pose
applyStubOut = stub.apply
posePipeFill = fill.pose
applyPipeFill = fill.apply
posePipeInMouth = clenched.pose
applyPipeInMouth = clenched.apply
posePipeGesture = pointing.pose
applyPipeGesture = pointing.apply
posePipeKnock = knock.pose
applyPipeKnock = knock.apply

SMOKING_MOTION_CATALOG = freeze_data(Obj(createSmoker=createSmoker, planSmokingSession=planSmokingSession,
    createSmokingEffects=createSmokingEffects, auditSmokingCadence=auditSmokingCadence, planTakeArticle=planTakeArticle,
    poseTakeArticle=poseTakeArticle, applyTakeArticle=applyTakeArticle, planCutCigar=planCutCigar,
    poseCutCigar=poseCutCigar, applyCutCigar=applyCutCigar, planLightMatch=planLightMatch,
    poseLightMatch=poseLightMatch, applyLightMatch=applyLightMatch, planLightLighter=planLightLighter,
    poseLightLighter=poseLightLighter, applyLightLighter=applyLightLighter, planPuff=planPuff, posePuff=posePuff,
    applyPuff=applyPuff, planSmokeRest=planSmokeRest, poseSmokeRest=poseSmokeRest, applySmokeRest=applySmokeRest,
    planAshTap=planAshTap, poseAshTap=poseAshTap, applyAshTap=applyAshTap, planRestArticle=planRestArticle,
    poseRestArticle=poseRestArticle, applyRestArticle=applyRestArticle, planStubOut=planStubOut,
    poseStubOut=poseStubOut, applyStubOut=applyStubOut, planPipeFill=planPipeFill, posePipeFill=posePipeFill,
    applyPipeFill=applyPipeFill, planPipeInMouth=planPipeInMouth, posePipeInMouth=posePipeInMouth,
    applyPipeInMouth=applyPipeInMouth, planPipeGesture=planPipeGesture, posePipeGesture=posePipeGesture,
    applyPipeGesture=applyPipeGesture, planPipeKnock=planPipeKnock, posePipeKnock=posePipeKnock,
    applyPipeKnock=applyPipeKnock))
