# SPDX-License-Identifier: MIT
# Translated from src/characters/ball_play.js. Do not edit.
"""NEngine Ball Play

People who pass a football to each other on level ground: the sole stops the ball, holds it, rolls it a little,
the foot comes down behind it and plays it on with the inside, or chips it with the toe. The ball rolls, flies and
bounces by plain mechanics; the feet are placed against it with the real surface of the shoe.

Everything is a function of time in seconds and may be sampled in any order.
"""
import math
from ..js import (Float32Array, Map, Obj, RangeError, Set, assign, at as js_at, call, default, div, fields, filter_with,
    fixed, flat, freeze_data, from_end, get, index_of, irange, iround, join, length, merge, nil, pairs, push, put,
    same as js_same, set_length, sort, splice, text, truthy, undefined)
from ..core import three as T
from ..core.math import (clamp, hash01, hashSeed, lerp, wrapAngle)
from ..kinematics.springs import minJerk
from .figures import clonePose
from .pose_schema import createPoseBuffer
from .prop_choreography import copyPose, createBodyFrames, evalBodyFrames, writeKey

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
PI = math.pi
G = 9.81

def step(t, a=undefined, b=undefined):
    return minJerk(clamp(div(t - a, b - a)))

# Properties of the ball on the ground. E: own estimate.
BALL_PHYSICS = freeze_data(Obj(roll=0.045,  # rolling resistance on paving or short grass, share of the weight; E
bounce=0.60,  # speed kept upwards after a knock on hard ground; E
keep=0.72,  # speed kept along the ground when it knocks; E
arrive=1.05,  # m/s at which a pass between friends reaches the other foot; E
gain=1.25,  # speed of the ball against that of the foot that has hit it; E
))

# ── The way of the ball ──────────────────────────────────────────────────────
def planPass(a, b, opts=undefined):
    """Way of a pass over level ground from `a` to `b` (`[x, z]` in metres). `kind`: 'roll', or 'chip' for a ball that
    flies, bounces twice and rolls on. `arrive` is the speed at the end. Returns `{ duration, speed, rise, dir, parts,
    at(t, out) }`: `at` writes the place of the centre, `parts` lists flights and rolls, `speed` and `rise` are the
    speeds along the ground and upwards at the start.
    """
    kind, radius, arrive, slope, physics = fields(opts, kind="roll", radius=0.11, arrive=undefined, slope=0.62,
        physics=BALL_PHYSICS)
    if arrive is undefined:
        arrive = BALL_PHYSICS.arrive
    far = math.hypot(b[0] - a[0], b[1] - a[1])
    if not far > 0.4:
        raise RangeError("planPass: expected a way of more than 0.4 m")
    if not arrive > 0:
        raise RangeError("planPass: expected a positive speed at the end")
    if kind != "roll" and kind != "chip":
        raise RangeError(f"planPass: unknown kind \"{kind}\"")
    dir = [div(b[0] - a[0], far), div(b[1] - a[1], far)]
    slow = physics.roll * G
    parts = []
    def rollOn(t0, s0):
        v0 = math.sqrt(arrive * arrive + 2 * slow * (far - s0))
        parts.append(freeze_data(Obj(kind="roll", t0=t0, t1=t0 + div(v0 - arrive, slow), s0=s0, v=v0)))
    rise = 0
    speed = undefined
    if kind == "roll":
        rollOn(0, 0)
        speed = parts[0].v
    else:
        # The speed along the ground after the second bounce has to be the one that a roll to the end begins with.
        def make(v=undefined, *_):
            set_length(parts, 0)
            t, s, along, high = 0, 0, v, v * slope
            for k in range(2):
                long = 2 * high / G
                parts.append(freeze_data(Obj(kind="air", t0=t, t1=t + long, s0=s, v=along, high=high)))
                t += long
                s += along * long
                along *= physics.keep
                high *= physics.bounce
            return Obj(t=t, s=s, along=along)
        low, top = 0.3, 12
        for k in range(60):
            v = 0.5 * (low + top)
            end_2 = make(v)
            need = -1 if end_2.s >= far else math.sqrt(arrive * arrive + 2 * slow * (far - end_2.s))
            if need < 0 or end_2.along > need:
                top = v
            else:
                low = v
        end = make(low)
        rollOn(end.t, end.s)
        speed = low
        rise = low * slope
    duration = from_end(parts, -1).t1
    def at_2(t=undefined, out=undefined, *_):
        if out is undefined:
            out = V()
        p = from_end(parts, -1) if nil(got := next((q for q in parts if t < q.t1), undefined)) else got
        u = clamp(t - p.t0, 0, p.t1 - p.t0)
        s = p.s0 + p.v * u - (0.5 * slow * u * u if p.kind == "roll" else 0)
        return out.set(a[0] + dir[0] * s, radius + (max(0, p.high * u - 0.5 * G * u * u) if p.kind == "air" else 0),
            a[1] + dir[1] * s)
    return freeze_data(Obj(kind=kind, duration=duration, speed=speed, rise=rise, dir=freeze_data(dir), far=far,
        radius=radius, parts=freeze_data(parts), at=at_2))

# ── The shoe ─────────────────────────────────────────────────────────────────
def shoeCloud(figure, foot):
    """Points of the surface of a shoe in the frame of the ankle, in stage metres."""
    end = figure.legs[foot].end
    figure.root.updateWorldMatrix(True, True)
    back = end.matrixWorld.clone().invert()
    scale = V().setFromMatrixScale(end.matrixWorld).x
    m = T.Matrix4()
    out = []
    def fn(o, *_):
        if not get(o, "isMesh") or not get(get(o.geometry, "attributes"), "position"):
            return
        m.multiplyMatrices(back, o.matrixWorld)
        p = o.geometry.attributes.position
        for i in irange(p.count):
            out.append(V().fromBufferAttribute(p, i).applyMatrix4(m).multiplyScalar(scale))
    end.traverse(fn)
    return out

def footTurn(yaw, pitch, out=undefined):
    if out is undefined:
        out = Q()
    return out.setFromEuler(_e.set(pitch, yaw, 0, "YXZ"))
_e = T.Euler()

# ── Plan ─────────────────────────────────────────────────────────────────────
# Times of a touch in seconds. E: own estimates, held inside the motion envelope by the suite.
BALL_TIMES = freeze_data(Obj(lift=0.55, stop=0.26, leave=0.92, back=0.30, through=0.23, home=0.85, hold=[1.5, 2.6]))

SOLE = 0.34  # rad the toes are up while the sole lies on the ball
REACH = 40 * (PI / 180)  # rad a pass may come or go beside the way a player looks

def track(keys, t=undefined, out=undefined):
    """Quintic between two places with their speeds, at rest in between where none is given."""
    i = 0
    while i < len(keys) - 2 and t >= keys[i + 1].t:
        i += 1
    a, b = keys[i], keys[i + 1]
    dt = b.t - a.t
    u = clamp(div(t - a.t, dt))
    for k in range(length(a.p)):
        v0, v1 = default(get(a.v, k), 0) * dt, default(get(b.v, k), 0) * dt
        d = b.p[k] - a.p[k]
        out[k] = a.p[k] + v0 * u + u * u * u * (10 * d - 6 * v0 - 4 * v1 + u * (-15 * d + 8 * v0 + 7 * v1 + u * (6 * d
            - 3 * v0 - 3 * v1)))
    return out

def planBallPlay(opts=undefined):
    """Plans a round of passes.

    `ball` from `library.createFootball()`. `players`: `[{ figure, x, z, yaw, foot = 0 }]` on level ground; `foot` is
    the one that plays, 0 right. Each player stands with the other foot ahead and does not walk, so passes have to come
    and go within 40 degrees of `yaw`. `passes`: `[{ to, kind, hold }]` with the index of the receiver, 'roll' or
    'chip', and the seconds the ball rests with the one who plays it. `start`: who has the ball at first.

    Returns `{ duration, touches, sounds, pose(i, t), apply(t), ballAt(t), turnAt(t), spots }`.
    """
    ball, players, passes, start, begin, seed, arrive = fields(opts, ball=undefined, players=undefined,
        passes=undefined, start=0, begin=0.4, seed=1, arrive=undefined)
    if arrive is undefined:
        arrive = BALL_PHYSICS.arrive
    radius = ball.userData.info.radius if get(get(get(ball, "userData"), "info"), "kind") == "football" else None
    if not radius:
        raise RangeError("planBallPlay: expected a ball from createFootball")
    if not (undefined if nil(players) else len(players)) >= 2:
        raise RangeError("planBallPlay: expected two players or more")
    if not (not nil(passes) and len(passes)):
        raise RangeError("planBallPlay: expected at least one pass")
    people = [preparePlayer(p, i, radius) for i, p in enumerate(players)]
    def at2(p):
        return [p.x, p.z]

    # Who has the ball when, and how it goes on.
    touches = []
    flights = []
    who = start
    t = 0
    came = None
    for n, pass_ in pairs(passes):
        me = people[who]
        other = js_at(people, pass_.to)
        if not other or js_same(pass_.to, who):
            raise RangeError(f"planBallPlay: pass {text(n + 1)} has no other player to go to")
        def r(k=undefined, *_):
            return hash01(hashSeed(seed, n), k)
        hold = lerp(*BALL_TIMES.hold, r(1)) if nil(pass_.hold) else pass_.hold
        if hold < BALL_TIMES.stop + BALL_TIMES.leave:
            raise RangeError(f"planBallPlay: pass {text(n + 1)} needs {fixed(BALL_TIMES.stop + BALL_TIMES.leave, 2)} s with the ball")
        # The pass ends where the foot meets the ball, a little before the spot at which it has stopped it.
        a, b = at2(me.spot), at2(other.spot)
        stop = div(0.5 * arrive * BALL_TIMES.stop, math.hypot(b[0] - a[0], b[1] - a[1]))
        way = planPass(a, [b[0] - stop * (b[0] - a[0]), b[1] - stop * (b[1] - a[1])], Obj(kind=default(pass_.kind,
            "roll"), radius=radius, arrive=arrive))
        kick = t + hold if n else begin + hold
        for p, d, word in [[me, way.dir, "goes"], [other, [-x for x in way.dir], "comes"]]:
            off = abs(wrapAngle(math.atan2(d[0], d[1]) - p.yaw))
            if off > REACH:
                raise RangeError(f"planBallPlay: pass {text(n + 1)} {text(word)} {fixed(off * 180 / PI, 0)} degrees beside the way player {text(p.index)} looks; 40 are possible")
        touches.append(makeTouch(me, Obj({"came": came, "from": t if n else -10, "kick": kick, "way": way,
            "roll": lerp(0.030, 0.042, r(2)) * (-1 if r(3) < 0.5 else 1) if hold > 2.2 else 0, "radius": radius,
            "arrive": arrive})))
        flights.append(Obj(t0=kick, t1=kick + way.duration, way=way))
        t = kick + way.duration
        came = way
        who = pass_.to
    # The last receiver stops the ball and keeps it.
    touches.append(makeTouch(people[who], Obj({"came": came, "from": t, "kick": math.inf, "way": None, "roll": 0,
        "radius": radius, "arrive": arrive})))
    duration = t + 1.6

    REST = V()

    def ballAt(time, out=undefined, *_):
        if out is undefined:
            out = V()
        f = next((q for q in flights if time >= q.t0 and time < q.t1), undefined)
        if f:
            return f.way.at(time - f.t0, out)
        k = from_end(touches, -1) if nil(got := next((q for q in touches if time < q.kick), undefined)) else got
        return out.copy(REST).add(k.ballAt(time))

    # It rolls without slipping on the ground, and keeps turning in the air as it was hit.
    DT = div(1, 240)
    steps = math.ceil(duration / DT) + 2
    turns = Float32Array(4 * steps)
    p, q = ballAt(0), V()
    turn, more, axis = Q(), Q(), V()
    for i in range(steps):
        turns.set([turn.x, turn.y, turn.z, turn.w], 4 * i)
        time = i * DT
        ballAt(time + DT, q)
        f = next((k for k in flights if time >= k.t0 and time < k.t1), undefined)
        air = f and get(next((k for k in f.way.parts if time - f.t0 < k.t1), undefined), "kind") == "air"
        dx, dz = q.x - p.x, q.z - p.z
        s = math.hypot(dx, dz)
        if s > 1e-9:
            turn.premultiply(more.setFromAxisAngle(axis.set(dz / s, 0, -dx / s), div(s,
                radius) * (-0.55 if air else 1))).normalize()
        p.copy(q)

    def turnAt(time, out=undefined, *_):
        if out is undefined:
            out = Q()
        x = clamp(time / DT, 0, steps - 1.001)
        i = math.floor(x)
        _qa.fromArray(turns, 4 * i)
        return out.copy(_qa).slerp(_qb.fromArray(turns, 4 * i + 4), x - i)

    def poseOf(i, time):
        return people[i].pose(time, Obj(touches=[k for k in touches if k.player == js_at(people, i)], ballAt=ballAt,
            people=people, duration=duration))
    sounds = sort(flat([[*([Obj(kind="trap", t=k["from"], player=k.player.index)] if k.came else []),
        *([Obj(kind="chip" if k.way.kind == "chip" else "kick", t=k.kick, player=k.player.index), *[Obj(kind="bounce",
        t=k.kick + p.t1, player=None) for p in [p for p in k.way.parts if p.kind == "air"]]] if truthy(k.way) else [])]
        for k in touches]), lambda a, b: a.t - b.t)
    _p = V()
    def apply(time, *_):
        for i, p in enumerate(people):
            p.figure.applyPose(poseOf(i, time))
        ball.position.copy(ballAt(time, _p))
        turnAt(time, ball.quaternion)
        ball.updateWorldMatrix(False, True)
    return freeze_data(Obj(kind="ball_play", ball=ball, radius=radius, people=people, touches=touches, flights=flights,
        duration=duration, sounds=freeze_data(sounds), spots=[p.spot for p in people], ballAt=ballAt, turnAt=turnAt,
        pose=lambda i=undefined, time=undefined, *_: clonePose(poseOf(i, time)), apply=apply))

_qa = Q()
_qb = Q()
_c = V()
_m = V()

def makeTouch(me, opts):
    """One stay of the ball with a player: where the ball is, and the way of the ankle `[x, y, z, yaw, pitch]`."""
    came = opts.came
    from_ = opts["from"]
    kick = opts.kick
    way = opts.way
    roll = opts.roll
    radius = opts.radius
    arrive = opts.arrive
    spot, foot, s = me.spot, me.foot, me.scale
    H = BALL_TIMES
    side = 1 if foot else -1
    incoming = came.dir if came else [0, 0]
    leave = kick - H.leave
    # Rolled a little under the sole while it is held, back and forth across the way.
    rollFrom = from_ + H.stop + 0.05
    ahead = [math.sin(me.yaw), math.cos(me.yaw)]
    def rollAt(t):
        return roll * math.sin(PI * clamp(div(t - rollFrom, leave - 0.05 - rollFrom))) ** 2 if roll else 0
    def ballAt(t, out=undefined, *_):
        if out is undefined:
            out = V()
        # The foot takes the last speed out of the ball, which comes to rest at the spot.
        u = 1 - clamp(div(t - from_, H.stop))
        go = -0.5 * arrive * H.stop * u * u if came else 0
        r = rollAt(t)
        return out.set(spot.x + incoming[0] * go + ahead[0] * r, radius, spot.z + incoming[1] * go + ahead[1] * r)
    solePitch = -SOLE
    soleYaw = me.yaw + side * 0.06
    under = me.soleAt(soleYaw, solePitch)
    def onBall(t, out):
        """Ankle over the ball: the sole just touches it. The foot goes twice as far as the ball that it rolls."""
        c = ballAt(t, _c)
        mid = ballAt(from_, _m)
        follow = step(t, from_ - 0.10, from_ + H.stop + 0.10) if came else 1
        r = rollAt(t)
        # The ball lies under the ball of the foot, a little further back once it has been stopped.
        reach = lerp(0.108, 0.088, follow) * s
        out[0] = lerp(mid.x, spot.x, follow) + 2 * r * ahead[0] - math.sin(soleYaw) * reach
        out[2] = lerp(mid.z, spot.z, follow) + 2 * r * ahead[1] - math.cos(soleYaw) * reach
        out[3] = soleYaw
        out[4] = solePitch
        # While the ball is still coming the sole waits for it at the height at which it will meet it.
        at = mid if came and t < from_ else c
        high = 0
        for p in under:
            d2 = (p.x + out[0] - at.x) ** 2 + (p.z + out[2] - at.z) ** 2
            if d2 < radius * radius:
                high = max(high, radius + math.sqrt(radius * radius - d2) - p.y)
        out[1] = high + 0.0010 + (0.012 * (1 - step(t, from_ - 0.10, from_)) if came and t < from_ else 0)
        return out

    keys = None
    hit = None
    if way:
        place = ballAt(kick, V())
        hit = me.strike(place, way, radius)
        dir = way.dir
        v = min(3.2, div(way.speed, BALL_PHYSICS.gain))
        off = onBall(leave, [0, 0, 0, 0, 0])
        chip = way.kind == "chip"
        back = 0.26 + 0.035 * way.speed
        over = [off[0] - ahead[0] * 0.16 * s, off[1] + 0.02, off[2] - ahead[1] * 0.16 * s]
        keys = [Obj(t=leave, p=off), Obj(t=kick - H.back, p=[hit.p[0] - dir[0] * back * s, hit.p[1] + 0.055 * s,
            hit.p[2] - dir[1] * back * s, lerp(soleYaw, hit.p[3], 0.75), hit.p[4] + 0.34]), Obj(t=kick, p=hit.p,
            v=[dir[0] * v, 0.35 if chip else 0.10, dir[1] * v, 0, -0.8 if chip else -0.4]), Obj(t=kick + H.through,
            p=[hit.p[0] + dir[0] * v * 0.115, hit.p[1] + (0.13 if chip else 0.07) * s, hit.p[2] + dir[1] * v * 0.115,
            lerp(soleYaw, hit.p[3], 0.9), hit.p[4] - (0.22 if chip else 0.10)]), Obj(t=kick + H.home, p=me.home)]
        # Off the ball the foot first rises and goes back over it, then down behind it.
        splice(keys, 1, 0, Obj(t=leave + 0.26, p=[*over, soleYaw, solePitch * 0.5], v=[-ahead[0] * 0.42, -0.10,
            -ahead[1] * 0.42, 0, 0.6]))
    lift = from_ - H.lift if came else -20
    def footAt(t, out, *_):
        if t < lift or t > kick + H.home:
            return None
        if came and t < from_ - 0.10:
            # Up from the ground and over the place where the ball will come.
            goal = onBall(from_ - 0.10, [0, 0, 0, 0, 0])
            arch = 0.03 * s * math.sin(PI * step(t, lift, from_ - 0.10)) ** 2
            track([Obj(t=lift, p=me.home), Obj(t=from_ - 0.10, p=goal)], t, out)
            out[1] += arch
            return out
        if t <= leave or not truthy(keys):
            return onBall(t, out)
        track(keys, t, out)
        # Neither toe nor heel goes into the ground, whatever the foot is tilted by.
        need = me.clear(out[4]) + 0.004 * min(1, (kick + H.home - t) / 0.2)
        over = out[1] - need
        out[1] = need + 0.5 * (over + math.hypot(over, 0.012)) - 0.006 * step(t, kick + 0.4, kick + H.home)
        return out
    return Obj({"player": me, "came": came, "from": from_, "kick": kick, "way": way, "leave": leave, "lift": lift,
        "hit": hit, "ballAt": ballAt, "footAt": footAt, "over": kick + H.home, "radius": radius})

def preparePlayer(opts, index=undefined, radius=undefined):
    """Stance, strike and body of one player."""
    figure, x, z, yaw, foot, base = fields(opts, figure=undefined, x=undefined, z=undefined, yaw=0, foot=0, base=None)
    if foot != 0 and foot != 1:
        raise RangeError("planBallPlay: \"foot\" must be 0 or 1")
    s = figure.dims.scale
    side = 1 if foot else -1
    sn, cs = math.sin(yaw), math.cos(yaw)
    def world(fwd, out, y=undefined):
        if y is undefined:
            y = 0
        return V(x + sn * fwd + cs * side * out, y, z + cs * fwd - sn * side * out)
    ankle = figure.dims.ankle
    # The standing foot is ahead beside the ball, the playing foot behind.
    ready = clonePose(base) if base else figure.restPose(Obj(x=x, y=0, z=z, yaw=yaw))
    other = 1 - foot
    stand = world(0.17 * s, -0.095 * s)
    behind = world(-0.12 * s, 0.115 * s)
    ready.feet[other] = merge(ready.feet[other], pos=[stand.x, 0, stand.z], yaw=yaw - side * 0.10, pitch=0, toeBend=0,
        planted=True)
    ready.feet[foot] = merge(ready.feet[foot], pos=[behind.x, 0, behind.z], yaw=yaw + side * 0.22, pitch=0, toeBend=0,
        planted=True)
    spot = world(0.36 * s, 0.115 * s, radius)
    home = [behind.x, ankle, behind.z, yaw + side * 0.22, 0]
    figure.applyPose(ready)
    cloud = shoeCloud(figure, foot)
    # The underside alone, thinned to the points that can touch a ball.
    seen = Set()
    def fn(p):
        k = join([iround(v / 0.004) for v in [p.x, p.y, p.z]])
        return p.y < -0.055 * s and not seen.has(k) and seen.add(k)
    bottom = filter_with(cloud, fn)
    def soleAt(turn, pitch, *_):
        q = footTurn(turn, pitch)
        return [p.clone().applyQuaternion(q) for p in bottom]
    ends = sort([*bottom], lambda a, b: a.z - b.z)
    tips = [*ends[0:12], *ends[-40:]]
    def clear(pitch=undefined, *_):
        """Height of the ankle at which a tilted shoe just stands on the ground."""
        h = ankle
        for p in tips:
            h = max(h, -(p.y * math.cos(pitch) - p.z * math.sin(pitch)))
        return h

    def strike(ball, way, *_):
        """Ankle at the moment of the kick: the shoe moved along the way of the pass until it just touches the ball."""
        dir = way.dir
        # Counted on from the way the player faces, or the foot spins once around on its way home.
        bearing = math.atan2(dir[0], dir[1])
        head = bearing + 2 * PI * iround((yaw - bearing) / (2 * PI))
        chip = way.kind == "chip"
        # Inside of the foot for a pass along the ground, the toe under the ball for a chip.
        turn = head + side * (0.10 if chip else 1.05)
        pitch = 0.10 if chip else -0.05
        q = footTurn(turn, pitch)
        points = [p.clone().applyQuaternion(q) for p in cloud]
        # The trouser leg over the ankle keeps out of the ball as well.
        for h in [0, 0.03, 0.06]:
            for k in range(16):
                push(points, V(0.0455 * s * math.cos(k * PI / 8), h * s, 0.0455 * s * math.sin(k * PI / 8)))
        high = clear(pitch) + (0.016 if chip else 0.045 * s)
        across = 0 if chip else -side * 0.045 * s  # the hollow of the foot meets the ball, not the heel
        at = V()
        d = 0.05
        for k in range(40):
            at.set(ball.x - dir[0] * d + dir[1] * across * -1, high, ball.z - dir[1] * d + dir[0] * across)
            gap = math.inf
            for p in points:
                gap = min(gap, math.hypot(p.x + at.x - ball.x, p.y + at.y - ball.y, p.z + at.z - ball.z) - radius)
            if abs(gap - 0.001) < 1e-5:
                break
            d += 0.9 * (0.001 - gap)
        return Obj(p=[at.x, at.y, at.z, turn, pitch], d=d)

    # Arms hang from the trunk and follow it; in a kick they balance.
    frames = createBodyFrames()
    evalBodyFrames(figure, ready, frames)
    inverse = frames.thoraxQ.clone().invert()
    hang = [V(*ready.hands[h].pos).sub(frames.thorax).applyQuaternion(inverse) for h in [0, 1]]
    buffer = createPoseBuffer()
    GAZE = [0.06 + 0.04 * (i - 7) for i in range(15)]
    LOOK = [-0.14, -0.07, 0, 0.07, 0.14]
    reach = figure.dims.legReach * 0.988
    hipX = 0.092 * s
    a5 = [0, 0, 0, 0, 0]

    def effort(touches, t):
        """How much of the weight is over the standing foot, and the swing of a kick: back, then through."""
        weight, wind, thru, on, arms = 0, 0, 0, 0, 0
        for k in touches:
            a = step(t, k.lift - 0.30, k.lift + 0.22) if k.came else 1
            b = 1 - step(t, k.kick + 0.40, k.over + 0.15) if truthy(k.way) else 1
            weight = max(weight, min(a, b))
            if k.came or truthy(k.way):
                on = max(on, min(step(t, k.lift, k["from"]) if k.came else 1, 1 - step(t, k.leave,
                    k.leave + 0.4) if truthy(k.way) else 1))
            if truthy(k.way):
                wind = max(wind, step(t, k.kick - 0.72, k.kick - 0.28) * (1 - step(t, k.kick - 0.26, k.kick + 0.10)))
                # The arms swing out with the leg and sink back slowly.
                arms = max(arms, step(t, k.kick - 0.34, k.kick + 0.26) * (1 - step(t, k.kick + 0.30, k.kick + 1.35)))
                thru = max(thru, step(t, k.kick - 0.24, k.kick + 0.14) * (1 - step(t, k.kick + 0.20, k.kick + 0.85)))
        return Obj(weight=weight, wind=wind, thru=thru, on=on, arms=arms)

    def swingOf(touches, t, out):
        for k in touches:
            f = k.footAt(t, out)
            if f:
                return f
        return None
    phase = hash01(hashSeed(default(figure.name, index), "ball"), 1)

    def pelvis(touches, t):
        """Pelvis over the feet: place, and the height that both legs allow."""
        e = effort(touches, t)
        sway = 0.018 * s * math.sin(2 * PI * (t / 3.1 + phase)) * (1 - e.weight)
        # From between the feet to above the standing one.
        fwd = lerp(0.025, 0.115, e.weight) * s + 0.03 * s * (e.thru - e.wind)
        out = lerp(0.01, -0.070, e.weight) * s + sway
        c = world(fwd, out)
        high = math.inf
        foot0 = [ready.feet[other].pos[0], ankle, ready.feet[other].pos[2]]
        foot1 = default(swingOf(touches, t, a5), home)
        for h, p in [[other, foot0], [foot, foot1]]:
            k = (1 if h else -1) * hipX
            hx, hz = c.x + cs * k, c.z - sn * k
            d = math.hypot(p[0] - hx, p[2] - hz)
            high = min(high, p[1] + math.sqrt(max(0.05, reach * reach - d * d)))
        return Obj(fwd=fwd, out=out, high=high)

    def pose(t=undefined, opts=undefined, *_):
        touches, ballAt, people = opts.touches, opts.ballAt, opts.people
        p = copyPose(buffer, ready)
        e = effort(touches, t)
        swing = swingOf(touches, t, [0, 0, 0, 0, 0])
        if truthy(swing):
            f = p.feet[foot]
            put(f.pos, 0, swing[0])
            put(f.pos, 1, swing[1] - ankle)
            put(f.pos, 2, swing[2])
            f.yaw = swing[3]
            f.pitch = swing[4]
            f.toeBend = 0
            f.planted = False
            f.rocker = 0
            f.anklePos = [swing[0], swing[1], swing[2]]
        # The height is the lowest that is needed around this moment, so that the pelvis goes smoothly.
        fwd, out, high = 0, 0, 0
        for d in LOOK:
            low = math.inf
            for g in [-0.08, 0, 0.08]:
                low = min(low, pelvis(touches, t + d + g).high)
            q = pelvis(touches, t + d)
            fwd += div(q.fwd, len(LOOK))
            out += div(q.out, len(LOOK))
            high += div(low, len(LOOK))
        p.hips.dx = side * out
        p.hips.dz = fwd
        p.hips.dy = min(high - 0.004, figure.dims.hipRest - 0.012 * s * e.weight)
        p.hips.yaw += side * (0.20 * e.wind - 0.20 * e.thru)
        p.hips.roll += -side * 0.035 * e.on
        p.spine.pitch += 0.05 + 0.05 * e.weight + 0.07 * e.wind - 0.08 * e.thru
        p.spine.yaw += -side * (0.24 * e.wind - 0.27 * e.thru)
        p.spine.roll += side * (0.045 * e.weight + 0.03 * e.thru)
        breath = math.sin(2 * PI * t / 3.4 + 6 * phase)
        p.chestLift += 0.004 * s * breath
        if p.spineDistribution:
            for k, v in [["pitch", p.spine.pitch - ready.spine.pitch], ["yaw", p.spine.yaw - ready.spine.yaw], ["roll",
                    p.spine.roll - ready.spine.roll]]:
                p.spineDistribution.lumbar[k] += 0.4 * v
                p.spineDistribution.thoracic[k] += 0.6 * v
        # Eyes on the ball; before a pass they go to the one who gets it, and back.
        at = V()
        eye = V()
        for d in GAZE:
            at.addScaledVector(ballAt(t + d, eye), div(1, len(GAZE)))
        for k_2 in touches:
            if truthy(k_2.way):
                w = 0.7 * step(t, k_2.kick - 1.45, k_2.kick - 0.85) * (1 - step(t, k_2.kick - 0.80, k_2.kick - 0.20))
                if w > 0:
                    goal = next((q for q in people if math.hypot(q.spot.x - k_2.way.at(k_2.way.duration, eye).x,
                        q.spot.z - eye.z) < 0.05), undefined)
                    if goal:
                        at.lerp(eye.set(goal.x, 1.2 * goal.scale, goal.z), w)
        dx, dz = at.x - x, at.z - z
        level = max(0.35, math.hypot(dx, dz))
        turn = wrapAngle(math.atan2(dx, dz) - yaw)
        look = clamp(turn, -1.2, 1.2) * clamp(math.hypot(dx, dz) / 0.5, 0, 1)
        p.spine.yaw += 0.18 * look
        p.head.yaw += clamp(0.62 * look, -0.75, 0.75)
        p.head.pitch += clamp(0.6 * math.atan2(1.55 * s - at.y, level) - 0.35 * p.spine.pitch, -0.1, 0.55)

        evalBodyFrames(figure, p, frames)
        wind, thru = 0, 0
        for d in LOOK:
            k = effort(touches, t + 1.3 * d)
            wind += div(k.wind, len(LOOK))
            thru += div(k.arms, len(LOOK))
        for h in [0, 1]:
            same = h == foot
            o = 1 if h else -1
            v = V().copy(hang[h])
            # Out a little with the weight on one leg; the arm across from the playing foot comes ahead with it.
            v.x += o * s * (0.05 * e.weight + (0.05 if same else 0.08) * max(wind, thru))
            v.y += s * (0.03 * e.weight + 0.05 * max(wind, thru))
            v.z += s * (0.05 * e.weight + (0.12 * wind - 0.13 * thru if same else -0.07 * wind + 0.19 * thru))
            writeKey(p.hands[h], Obj(ref="thorax", pos=v.toArray(), quat=None, hold=0,
                swivel=default(ready.hands[h].swivel, 0), carry=0, roll=0, floor=None, shape=ready.hands[h].shape),
                frames)
        return p

    return Obj(index=index, figure=figure, x=x, z=z, yaw=yaw, foot=foot, scale=s, spot=spot, home=home, ready=ready,
        strike=strike, soleAt=soleAt, clear=clear, pose=pose)

# ── Audit ────────────────────────────────────────────────────────────────────
# Limits of `auditBallPlay()`. E: own estimate.
# m a shoe or a leg may press into the ball; a football gives more than that
BALL_PLAY_LIMITS = freeze_data(Obj(into=0.003,
onBall=0.004,  # m between sole and ball while it is held, and between shoe and ball at the kick
ground=0.003,  # m a shoe may go under the ground
slip=0.0008,  # m a standing foot may move in a frame
balance=0.13,  # m of a person of 1.77 m from the pelvis to the standing foot while the other one is in the air, E
turn=0.03,  # share by which rolling and way may differ
gain=0.05,  # m/s a ball may gain that nobody touches
))

def auditBallPlay(plan, opts=undefined):
    """Measures ball play frame by frame from what is posed: shoes and legs against the ball and the ground, the sole on
    the ball while it is held, the kick that reaches it, standing feet that stay, balance, and a ball that rolls as far
    as it turns, slows down by itself and never jumps. `observe(t)` may replace `plan.apply`. Returns
    `{ ok, violations, checked, worst }`.
    """
    opts = default(opts, Obj())
    fps = opts.fps
    if fps is undefined:
        fps = 60
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 0
    to = opts.to
    if to is undefined:
        to = plan.duration
    observe = opts.observe
    if observe is undefined:
        observe = None
    ball, radius, people, touches, flights = plan.ball, plan.radius, plan.people, plan.touches, plan.flights
    L = BALL_PLAY_LIMITS
    violations = Map()
    worst = Obj(into=0, onBall=0, kick=0, ground=0, slip=0, balance=0, turn=0)
    checked = Obj(frames=0, held=0, kicks=0, stops=0, near=0, rolled=0)
    def add(code=undefined, t=undefined, value=undefined, limit=undefined, message=undefined, *_):
        twin = violations.get(code)
        if not twin:
            violations.set(code, Obj(code=code, at=t, value=value, limit=limit, count=1, message=message))
        else:
            twin.count += 1
            if abs(value - limit) > abs(twin.value - limit):
                assign(twin, Obj(at=t, value=value, message=message))
    apply = (lambda t=undefined, *_: plan.apply(t)) if nil(observe) else observe
    clouds = [[shoeCloud(p.figure, f) for f in [0, 1]] for p in people]
    c = V()
    q = V()
    turn = Q()
    def read(i=undefined, f=undefined, *_):
        # Least distance of a shoe to the ball, and its lowest point.
        end = people[i].figure.legs[f].end
        end.getWorldPosition(c)
        end.getWorldQuaternion(turn)
        near = c.distanceTo(ball.position) < 0.45
        gap = math.inf
        low = math.inf
        for p in clouds[i][f]:
            q.copy(p).applyQuaternion(turn).add(c)
            low = min(low, q.y)
            if near:
                gap = min(gap, q.distanceTo(ball.position) - radius)
        return Obj(gap=gap, low=low)
    def name(i, *_):
        return f"player {text(i)}" if nil(people[i].figure.name) else people[i].figure.name
    def settle(t=undefined, *_):
        apply(t)
        for p in people:
            p.figure.root.updateWorldMatrix(True, True)
    last = Obj(t=None, ball=V(), turn=Q(), speed=None, feet=[[V(), V()] for _ in people])
    planted = [[True, True] for _ in people]
    fastest = 0.2 + 1.05 * max([k.way.speed for k in flights], default=-math.inf)
    for f in range(math.ceil(from_ * fps), math.floor(to * fps) + 1):
        t = div(f, fps)
        settle(t)
        checked.frames += 1
        flight = default(next((k for k in flights if t >= k.t0 and t < k.t1), undefined), None)
        hold = default(next((k for k in touches if t >= k["from"] and t < k.leave), undefined), None)
        for i, p in pairs(people):
            figure = p.figure
            s = figure.dims.scale
            for side in [0, 1]:
                src = read(i, side)
                gap, low = src.gap, src.low
                say = f"{text(name(i))}: the {"left" if side else "right"} shoe"
                if gap < 0.3:
                    checked.near += 1
                worst.into = max(worst.into, -gap)
                worst.ground = max(worst.ground, -low)
                if gap < -L.into:
                    add("SHOE_IN_BALL", t, gap, -L.into,
                        f"{say} is {fixed(-1000 * gap, 1)} mm inside the ball at {fixed(t, 2)} s")
                if low < -L.ground:
                    add("SHOE_UNDER_GROUND", t, low, -L.ground,
                        f"{say} is {fixed(-1000 * low, 1)} mm under the ground at {fixed(t, 2)} s")
                if get(hold, "player") == p and side == p.foot:
                    checked.held += 1
                    worst.onBall = max(worst.onBall, gap)
                    if gap > L.onBall:
                        add("SOLE_OFF_BALL", t, gap, L.onBall,
                            f"{say} is {fixed(1000 * gap, 1)} mm off the ball that it holds at {fixed(t, 2)} s")
                # The shin, with its trousers.
                leg = figure.legs[side]
                knee = _v1.copy(leg.mid).applyMatrix4(figure.body.matrixWorld)
                leg.end.getWorldPosition(c)
                way = _v2.copy(knee).sub(c)
                u = clamp(div(_v3.copy(ball.position).sub(c).dot(way), way.lengthSq()), 0.2, 1)
                room = _v3.copy(c).addScaledVector(way, u).distanceTo(ball.position) - radius - lerp(0.040, 0.060,
                    u) * s
                if room < -L.into:
                    add("LEG_IN_BALL", t, room, -L.into,
                        f"{text(name(i))}: a shin is {fixed(-1000 * room, 1)} mm inside the ball at {fixed(t, 2)} s")
                pose = figure.pose.feet[side]
                stands = pose.planted and js_at(planted[i], side)
                if last.t is not None and stands:
                    move = c.distanceTo(last.feet[i][side])
                    worst.slip = max(worst.slip, move)
                    if move > L.slip:
                        add("FOOT_SLIPS", t, move, L.slip,
                            f"{text(name(i))}: a standing foot moves {fixed(1000 * move, 1)} mm in a frame at {fixed(t, 2)} s")
                planted[i][side] = bool(pose.planted)
                last.feet[i][side].copy(c)
            up = figure.pose.feet[p.foot]
            if not up.planted and truthy(up.anklePos) and up.anklePos[1] > 0.16 * s:
                at = js_at(last.feet[i], 1 - p.foot)
                if nil(call(get(figure.pelvis, "getWorldPosition"), c)):
                    figure.body.localToWorld(c.set(figure.pose.hips.dx, figure.pose.hips.dy, figure.pose.hips.dz))
                off = div(math.hypot(c.x - at.x, c.z - at.z), s)
                worst.balance = max(worst.balance, off)
                if off > L.balance:
                    add("OFF_BALANCE", t, off, L.balance,
                        f"{text(name(i))} stands on one leg with the pelvis {fixed(100 * off, 0)} cm beside the foot at {fixed(t, 2)} s")
        # The ball: on the ground unless it flies, turning as far as it goes, and faster only when it is played.
        over = ball.position.y - radius
        part = default(undefined if nil(flight) else next((k for k in flight.way.parts if t - flight.t0 < k.t1),
            undefined), None)
        if over < -0.001 or over > 0.001 and get(part, "kind") != "air":
            add("BALL_OFF_GROUND", t, over, 0.001,
                f"the ball is {fixed(1000 * over, 1)} mm {"under" if over < 0 else "over"} the ground at {fixed(t, 2)} s")
        if last.t is not None:
            dx, dz = ball.position.x - last.ball.x, ball.position.z - last.ball.z
            way = math.hypot(dx, dz)
            speed = way * fps
            played = any(t > k["from"] - div(2, fps) and t < k.kick + div(2.5, fps) for k in touches)
            if speed > fastest:
                add("BALL_JUMPS", t, speed, fastest, f"the ball goes {fixed(way, 2)} m in a frame at {fixed(t, 2)} s")
            if not played and last.speed is not None and speed > last.speed + L.gain:
                add("BALL_SPEEDS_UP", t, speed - last.speed, L.gain,
                    f"the ball gains {fixed(speed - last.speed, 2)} m/s at {fixed(t, 2)} s and nobody plays it")
            last.speed = speed
            if get(part, "kind") != "air" and t - div(1, fps) > default(get(flight, "t0"), -1) and way > 0.002:
                angle = 2 * math.acos(min(1, abs(turn.copy(last.turn).invert().premultiply(ball.quaternion).w)))
                off = abs(angle * radius - way) / way
                before = get(next((k for k in flight.way.parts if t - div(1, fps) - flight.t0 < k.t1), undefined),
                    "kind") if flight else "roll"
                if before != "air":
                    checked.rolled += 1
                    worst.turn = max(worst.turn, off)
                    if off > L.turn:
                        add("BALL_SLIDES", t, off, L.turn,
                            f"the ball turns {fixed(100 * off, 0)} percent more or less than it rolls at {fixed(t, 2)} s")
        last.t = t
        last.ball.copy(ball.position)
        last.turn.copy(ball.quaternion)
    # The very moments of stop and kick, between the frames.
    for k in touches:
        for t_2, code, word in [[k["from"] if k.came else math.nan, "STOP_MISSES", "stops"], [k.kick, "KICK_MISSES",
                "kicks"]]:
            if not (t_2 >= from_ and t_2 <= to):
                continue
            settle(t_2)
            i = index_of(people, k.player)
            gap = read(i, k.player.foot).gap
            if word == "kicks":
                checked.kicks += 1
            else:
                checked.stops += 1
            worst.kick = max(worst.kick, abs(gap))
            if not abs(gap) <= L.onBall:
                add(code, t_2, gap, L.onBall,
                    f"{text(name(i))} {text(word)} the ball at {fixed(t_2, 2)} s with the shoe {f"{fixed(1000 * gap, 1)} mm" if gap < 1 else "far"} off it")
    if not checked.kicks and not checked.held:
        add("NOTHING_CHECKED", None, 0, 1, "nobody plays the ball in the checked time")
    return Obj(ok=violations.size == 0, violations=[*violations.values()], checked=checked, worst=worst)

_v1 = V()
_v2 = V()
_v3 = V()
