# SPDX-License-Identifier: MIT
# Translated from src/characters/backgammon.js. Do not edit.
"""NEngine Backgammon

Two people play a legal game. The rules, the dice and the choice of moves are plain functions of a seed. One path
of the playing hand drives everything: dice and checkers lie on the board, are held between thumb and forefinger or
roll in the hand; body and eyes follow. The plan is a function of time in seconds and may be sampled in any order.
"""
import math
from ..js import (Float64Array, Map, Obj, RangeError, Set, assign, at as js_at, default, div, fields, filter_with,
    fixed, flat as js_flat, fold, freeze_data, from_end, get, includes, index_of, iround, is_integer, join, length,
    map_with, merge, nil, pairs, pop, power, push, put as js_put, rem, reverse, same, sign, sort, splice, take,
    text as js_text, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, hash01, hashSeed, lerp
from ..kinematics.springs import minJerk
from ..library.board_games import BACKGAMMON_BAR as BAR, DIE_FACES, readDie
from .figures import blendHandShape, clonePose, resolveHandShape
from .clothing import restClothes
from .pose_schema import createPoseBuffer
from .hand_grasp import fitCylinderGrasp
from .hand_model import createHandFrame, createHandJoints, readHandShape, solveHandFrame
from .hand_poses import HAND_POSES
from .disc_grasp import fitDiscGrasp
from .prop_choreography import armAngles, copyPose, tryPoses, wristStrain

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
UP = V(0, 1, 0)
_m4 = T.Matrix4()
_h = V()

def lying(n, yaw):
    return Q().setFromAxisAngle(UP, yaw).multiply(DIE_FACES[n])

def standing(q, *_):
    """Height of the middle of a die of any turn that touches the ground with its lowest corner, for an edge of 1."""
    e = _m4.makeRotationFromQuaternion(q).elements
    return (abs(e[1]) + abs(e[5]) + abs(e[9])) / 2

def step(t, a=undefined, b=undefined):
    return minJerk(clamp(div(t - a, b - a)))

# ── Rules ────────────────────────────────────────────────────────────────────
# Pips to go of the fifteen checkers of each player at the start.
BACKGAMMON_START = freeze_data([24, 24, 13, 13, 13, 13, 13, 8, 8, 8, 6, 6, 6, 6, 6])

def count(list_, v, *_):
    return fold(list_, lambda n, p: n + (p == v), 0)

def stepOf(men, player, from_, die):
    """One step by the rules, or null: `[from, to, hits]` in pips to go of the player."""
    own = men[player]
    to = from_ - die
    if to < 1 or not includes(own, from_) or from_ != BAR and includes(own, BAR):
        return None
    there = count(js_at(men, 1 - player), 25 - to)
    return None if there > 1 else [from_, to, there == 1]

def play(men, player, item):
    from_, to, hits = take(item, 3)
    next_ = [[*m] for m in men]
    next_[player][index_of(next_[player], from_)] = to
    if hits:
        js_at(next_, 1 - player)[index_of(js_at(next_, 1 - player), 25 - to)] = BAR
    return next_

def legalPlays(men, player, item):
    """All ways to play a throw: lists of steps `[from, to, hits]`. As many dice as possible have to be played, and the
    higher one if only one of them can be. Bearing off is not part of it.
    """
    a, b = take(item, 2)
    found = []
    def walk(board, left=undefined, done=undefined):
        stuck = True
        for die in Set(left):
            for from_ in Set(board[player]):
                s = stepOf(board, player, from_, die)
                if not s:
                    continue
                stuck = False
                rest = [*left]
                splice(rest, index_of(rest, die), 1)
                walk(play(board, player, s), rest, [*done, s])
        if stuck or not len(left):
            found.append(done)
    walk(men, [a, a, a, a] if a == b else [a, b], [])
    most = max([length(f) for f in found], default=-math.inf)
    plays = [f for f in found if length(f) == most]
    if most == 1 and a != b:
        def fn(item):
            s = js_at(item, 0)
            return s[0] - s[1] == max(a, b)
        high = filter_with(plays, fn)
        if len(high):
            plays = high
    seen = Set()
    def fn_2(p):
        key = ";".join([join(s) for s in p])
        return not seen.has(key) and seen.add(key)
    return filter_with(plays, fn_2)

def playBackgammon(opts=undefined):
    """Seeded game: `{ start, turns: [{ player, dice, steps }] }`. It ends early when a player could bear off."""
    seed, turns, first, start = fields(opts, seed=1, turns=6, first=0, start=[BACKGAMMON_START, BACKGAMMON_START])
    men = [[*m] for m in start]
    out = []
    i = 0
    player = first
    while i < turns:
        def r(k=undefined, *_):
            return hash01(hashSeed(seed, i), k)
        if all(p <= 6 for p in men[player]):
            break
        dice = [1 + math.floor(6 * r(1)), 1 + math.floor(6 * r(2))]
        if i == 0 and js_at(dice, 0) == js_at(dice, 1):
            js_put(dice, 1, 1 + rem(dice[1], 6))  # the first throw is never a double
        plays = legalPlays(men, player, dice)
        best = None
        for k, steps in enumerate(plays):
            after = fold(steps, lambda m, s: play(m, player, s), men)
            own = after[player]
            points = Set([p for p in own if p < BAR and count(own, p) > 1]).size
            blots = len([p for p in own if p < BAR and count(own, p) == 1])
            score = 1.4 * len([s for s in steps if s[2]]) + points - 0.8 * blots + 0.5 * hash01(hashSeed(seed, i, k), 3)
            if not best or score > best.score:
                best = Obj(score=score, steps=steps)
        out.append(freeze_data(Obj(player=player, dice=freeze_data(dice), steps=freeze_data([freeze_data([*s])
            for s in best.steps]))))
        men = fold(best.steps, lambda m, s: play(m, player, s), men)
        i += 1
        player = 1 - player
    return freeze_data(Obj(start=freeze_data([freeze_data([*m]) for m in start]), turns=freeze_data(out)))

def replayBackgammon(opts):
    """Replays a game by the rules. Returns `{ ok, reason, boards }`, a board per turn and the first one."""
    start, turns = fields(opts, start=[BACKGAMMON_START, BACKGAMMON_START], turns=undefined)
    men = [[*m] for m in start]
    boards = [men]
    def no(i, text):
        return Obj(ok=False, reason=f"turn {js_text(i + 1)}: {js_text(text)}", boards=boards)
    for m in men:
        if len(m) != 15 or any(not (p >= 1 and p <= BAR) for p in m):
            return Obj(ok=False, reason="fifteen checkers on 1 to 25 are needed for each player", boards=boards)
    for p in men[0]:
        if p < BAR and includes(men[1], 25 - p):
            return Obj(ok=False, reason=f"both players stand on {js_text(p)}", boards=boards)
    for i, turn in pairs(turns):
        player, dice, steps = turn.player, turn.dice, turn.steps
        if i and js_at(turns, i - 1).player == player:
            return no(i, "the same player twice")
        if any(not (is_integer(d) and d >= 1 and d <= 6) for d in dice):
            return no(i, f"there is no throw {join(dice, "-")}")
        left = [dice[0], dice[0], dice[0], dice[0]] if js_at(dice, 0) == js_at(dice, 1) else [*dice]
        before = men
        for from_, to, hits, *_ in steps:
            at = index_of(left, from_ - to)
            if at < 0:
                return no(i, f"{js_text(from_)} to {js_text(to)} is not on the dice")
            if not includes(men[player], from_):
                return no(i, f"no checker on {js_text(from_)}")
            if from_ != BAR and includes(men[player], BAR):
                return no(i, "a checker waits on the bar")
            s = stepOf(men, player, from_, from_ - to)
            if not truthy(s):
                return no(i, f"{js_text(to)} is closed")
            if js_at(s, 2) != bool(hits):
                return no(i, f"a hit on {js_text(to)} is told wrongly")
            splice(left, at, 1)
            men = play(men, player, s)
        most = legalPlays(before, player, dice)
        if len(steps) < length(most[0]):
            return no(i, "part of the throw is not played")
        if len(steps) == 1 and length(most[0]) == 1 and js_at(dice, 0) != js_at(dice,
                1) and not any(s[0] - s[1] == steps[0][0] - steps[0][1] for s, *_ in most):
            return no(i, "the higher number has to be played")
        boards.append(men)
    return Obj(ok=True, reason=None, boards=boards)

# ── Plan ─────────────────────────────────────────────────────────────────────
# Times of handling in seconds. E: own estimates, held inside the motion envelope by the suite.
BACKGAMMON_TIMES = freeze_data(Obj(reach=1.05, close=0.16, tuck=0.36, next=0.42, gather=0.55, shake=[0.75, 1.35],
    swing=0.30, roll=0.95, watch=0.7, think=[0.5, 2.0], go=0.62, carry=0.50, let=0.16, between=0.10, back=1.05,
    pause=[0.25, 0.9]))

# Ways to hold a checker that are tried for each player: fall, roll and turn of the hand in degrees.
GRIPS = js_flat([js_flat([[[fall, roll, turn] for turn in [15, 30, 45]] for roll in [-20, 0, 20]]) for fall in [35,
    50]])
# Share of the length of the arm that a reach may take before the trunk helps, and how far the trunk turns and tilts with it.
NEAR = 0.92
TURN = 0.3
TILT = 0.22
SWIVELS = [-0.1, 0.05, 0.2]
FIST = 0.0118  # m radius of the room for two dice in the closed hand

def restingPlaces(info, player, key, turnTo):
    """Rest places of the dice for a throw: on the free strip of the half to the right of the thrower, well apart."""
    s = -1 if player else 1
    def r(k=undefined, *_):
        return hash01(key, k)
    mid = info.bar / 2 + 0.5 * info.half
    gap = lerp(0.038, 0.056, r(1))
    lean = lerp(-0.5, 0.5, r(2))
    at = [mid + lerp(-0.030, 0.035, r(3)), lerp(-0.010, 0.010, r(4))]
    def fn(k, n):
        x = at[0] + 0.5 * k * gap * math.cos(lean)
        z = clamp(at[1] + 0.5 * k * gap * math.sin(lean), -0.018, 0.018)
        return freeze_data(Obj(x=s * x, z=s * z, yaw=turnTo + lerp(-0.35, 0.35, r(5 + n)) + PI / 2 * math.floor(4 * r(7
            + n))))
    return map_with([-1, 1], fn)

def planBackgammon(opts=undefined):
    """Plans a game on `set` (from `library.createBackgammonSet()`).

    `players`: two of `{ figure, base, hand = 0 }` that sit at a table, player 0 at +Z of the board and player 1 at -Z;
    `base` is the seated pose. The set lies on the table: its own ground is the table top. `game` from
    `playBackgammon()` or an own one. `pace` above 1 is slower. `begin`: when the first hand sets out.

    Returns `{ duration, turns, sounds, pose(player, t, base), apply(t, bases), hand(player, t), focus(t) }`. `apply(t)`
    poses both figures and places dice and checkers. Give `bases` to lay the game over an idle or a talk.
    """
    set_, players, game, seed, pace, begin = fields(opts, set=undefined, players=undefined, game=undefined, seed=1,
        pace=1, begin=1.0)
    if game is undefined:
        game = playBackgammon()
    info = get(get(set_, "userData"), "info")
    if get(info, "kind") != "backgammon":
        raise RangeError("planBackgammon: expected a set from createBackgammonSet")
    if (undefined if nil(players) else len(players)) != 2 or not pace > 0:
        raise RangeError("planBackgammon: expected two players and a positive pace")
    warnings = []
    for item in players:
        figure = item.figure
        if not get(get(get(get(figure, "arms"), 0), "rig"), "articulated"):
            raise RangeError(f"planBackgammon: \"{js_text(get(figure, "name") or "figure")}\" needs createFigure(..., {{ hands: 'articulated', upperBody: 'articulated' }})")
        if not get(figure.dims, "articulated"):
            warnings.append(f"{js_text(figure.name if truthy(figure.name) else "figure")}: wrists bend further without createFigure(..., {{ upperBody: 'articulated' }})")
    check = replayBackgammon(game)
    if not check.ok:
        raise RangeError(f"planBackgammon: {js_text(check.reason)}")
    api = set_.userData.api
    deck, thick, cube = info.deck, info.thickness, info.cube
    H = BACKGAMMON_TIMES
    stage = players[0].figure.root.parent
    undefined if nil(stage) else stage.updateWorldMatrix(True, False)
    set_.updateWorldMatrix(True, False)
    toStage = (stage.matrixWorld.clone().invert() if stage else T.Matrix4()).multiply(set_.matrixWorld)
    turnStage = Q().setFromRotationMatrix(toStage)
    fromStage = toStage.clone().invert()

    memo = [Obj(path=None, player=-1, time=math.nan, shape=None) for _ in range(6)]
    turnOfMemo = 0

    def fn(opts, player):
        figure, base, hand = fields(opts, figure=undefined, base=undefined, hand=0)
        return tryPoses(figure, lambda *_: preparePlayer(Obj(figure=figure, base=base, hand=hand, player=player,
            info=info, toStage=toStage, turnStage=turnStage, fromStage=fromStage, spot=api.spot)))
    people = map_with(players, fn)

    # Checkers: piles know their order, the last one on is the first one off.
    pieces = []
    piles = Map()
    def pileOf(player, pip):
        k = f"bar.{js_text(player)}" if pip == BAR else f"{js_text(25 - pip if player else pip)}"
        if not piles.has(k):
            piles.set(k, [])
        return piles.get(k)
    for player in [0, 1]:
        for pip in game.start[player]:
            pile = pileOf(player, pip)
            pieces.append(Obj(player=player, home=freeze_data(api.spot(player, pip, len(pile))), moves=[]))
            pile.append(len(pieces) - 1)
    def placeNow(id):
        return pieces[id].home if nil(got := get(from_end(pieces[id].moves, -1), "b")) else got
    def lifted(p, y):
        return [p[0], p[1] + y, p[2]]

    sounds = []
    paths = [[], []]
    rolls = []
    t = begin

    def die(n, time=undefined, pos=undefined, quat=undefined, *_):
        r = from_end(rolls, -1) if nil(got := next((q for q in rolls if time < q.end), undefined)) else got
        if not r:
            pos.copy(set_.userData.api.die(n).position)
            quat.copy(set_.userData.api.die(n).quaternion)
            return
        me = people[r.player]
        a, b = r["from"][n], r.to[n]
        q0 = lying(r.faces0[n], a.yaw)
        q1 = lying(r.faces[n], b.yaw)
        if time <= r.takes[n]:
            pos.set(a.x, deck + cube / 2, a.z)
            quat.copy(q0)
            return
        s = -1 if r.player else 1
        axis = V(0.35 + 0.25 * n, 0.15, -s * (0.9 - 0.3 * n)).normalize()
        turns = 2 * PI * (1.6 + 0.35 * n)
        def spun(v):
            return q1.clone().premultiply(Q().setFromAxisAngle(axis, -turns * (1 - v) ** 2))
        def held(at, *_):
            """Place of the die in a hand: between the tips at first, then in the hollow of the palm."""
            h = hand(r.player, at)
            w = step(at, r.takes[n] + 0.04, r.takes[n] + 0.40)
            return me.inHand(h, -1 if n == js_at(r.order, 0) else 1, w)
        if time <= r.at:
            pos.copy(held(time))
            # It turns with the hand, and in the shaken hand over and over.
            h = wayOf(r.player, time).quat
            base = h.clone().multiply(wayOf(r.player, r.takes[n]).quat.invert()).multiply(q0)
            quat.copy(base).slerp(spun(0), step(time, r.shake[0] - 0.1, r.at - 0.05))
            return
        # Out of the hand, one hard knock, two small ones, a last roll; the second die stops a moment later.
        long = (r.end - r.at) * (1 if n else 0.88)
        v = clamp(div(time - r.at, long))
        p = held(r.at) if nil(got_2 := get(r.leaves, n)) else got_2
        go = 1 - power(1 - v, 2.1)
        quat.copy(spun(v))
        low = deck + cube * standing(quat)
        fall = [0.17, 0.46, 0.66]
        up = max(0, p.y - deck - cube * standing(spun(0)))
        def bump(x, top, *_):
            return 4 * top * x * (1 - x)
        high = up * (1 - div(v, fall[0]) ** 2) if v < fall[0] else bump(div(v - fall[0], fall[1] - fall[0]),
            0.018) if v < fall[1] else bump(div(v - fall[1], fall[2] - fall[1]), 0.005) if v < fall[2] else 0
        pos.set(lerp(p.x, b.x, go), low + high, lerp(p.z, b.z, go))

    def hand(player, time, *_):
        """The same with the `shape` of the fingers."""
        nonlocal turnOfMemo
        src = wayOf(player, time)
        path, pos, quat, busy = src.path, src.pos, src.quat, src.busy
        # The frame that is asked for several times is blended once.
        known = next((m for m in memo if same(m.path, path) and m.player == player and m.time == time), undefined)
        if known and get(path, "to") < math.inf:
            return Obj(pos=pos, quat=quat, shape=known.shape, busy=busy)
        shape = people[player].flat
        if path:
            for i, g in pairs(path.grips):
                if time <= g.a:
                    break
                next_ = js_at(path.grips, i + 1)
                if next_ and time >= next_.b:
                    continue
                shape = g.shape if time >= g.b else blendHandShape(shape, g.shape, step(time, g.a, g.b))
        memo[(turnOfMemo := rem(turnOfMemo + 1, len(memo)))] = Obj(path=path, player=player, time=time, shape=shape)
        return Obj(pos=pos, quat=quat, shape=shape, busy=busy)

    # ── The playing hand ──
    def wayOf(player, time):
        """Where a hand is in the frame of the board: `pos` of the grip point, `quat`, and `busy` from 0 to 1."""
        me = people[player]
        path = next((p for p in paths[player] if time > p["from"] and time < p.to), undefined)
        if not path:
            return Obj(path=None, pos=V(*me.rest), quat=me.restQ.clone(), busy=0)
        keys = path.keys
        i = 0
        while i < len(keys) - 2 and time >= keys[i + 1].t:
            i += 1
        a, b = keys[i], keys[i + 1]
        x = clamp((time - a.t) / max(1e-6, b.t - a.t))
        u = minJerk(x)
        # Down onto the board last, and up from it first: the tips never sweep through the checkers beside.
        along = minJerk(clamp((x - (0.18 if b.rise else 0)) / (0.62 if b.rise else 0.74))) if b.land else u
        pos = V(lerp(a.pos[0], b.pos[0], along), lerp(a.pos[1], b.pos[1], minJerk(clamp((x - 0.42) / 0.58)) if b.land
            and not b.rise else u), lerp(a.pos[2], b.pos[2], along))
        if b.hop:
            pos.y += b.hop * (minJerk(clamp(x / 0.36)) * minJerk(clamp((1 - x) / 0.42)) if b.rise else math.sin(PI
                * u) ** 2)
        roll = next((r for r in rolls if r.player == player and time > r.shake[0] and time < r.shake[1]), undefined)
        if roll:
            v = time - roll.shake[0]
            w = math.sin(PI * clamp(div(v, roll.shake[1] - roll.shake[0]))) ** 2
            pos.x += 0.012 * w * math.sin(2 * PI * 2.3 * v)
            pos.y += 0.014 * w * math.sin(2 * PI * 2.3 * v + 1.2)
        quat = a.q.clone().slerp(b.q, minJerk(clamp((x - 0.10) / 0.62)) if b.land else u)
        return Obj(path=path, pos=pos, quat=quat, busy=min(step(time, path["from"], path.on), 1 - step(time, path.off,
            path.to)))

    def roomOf(roll):
        """Least air between the dice of a throw, and between them and the checkers, from the hand to their rest."""
        p, q = V(), V()
        a, b = Q(), Q()
        room = math.inf
        for k in range(60 + 1):
            at = lerp(roll.at, roll.end, div(k, 60))
            die(0, at, p, a)
            die(1, at, q, b)
            room = min(room, p.distanceTo(q) - 1.25 * cube)
            for n, *_ in enumerate(pieces):
                o = placeNow(n)
                for d in [p, q]:
                    if d.y - cube < o[1] + thick:
                        room = min(room, math.hypot(d.x - o[0], d.z - o[2]) - info.radius - 0.75 * cube)
        return room

    for i, turn in pairs(game.turns):
        player_2 = turn.player
        me = people[player_2]
        key = hashSeed(seed, "turn", i)
        def r(k=undefined, *_):
            return hash01(key, k)
        k = pace * lerp(0.93, 1.08, r(1))
        def span(item, q=undefined, *_):
            a, b = take(item, 2)
            return pace * lerp(a, b, r(q))
        s = -1 if player_2 else 1
        before = Obj(to=restingPlaces(info, 1 - player_2, hashSeed(seed, "dice"), me.square),
            faces=[1 + math.floor(6 * r(11)), 1 + math.floor(6 * r(12))]) if nil(got := from_end(rolls, -1)) else got
        next_ = people[game.turns[i + 1].player] if js_at(game.turns, i + 1) else js_at(people, 1 - player_2)
        def lie(d=undefined, *_):
            return [d.x, deck + cube / 2, d.z]
        order = [0, 1] if s * before.to[0].z > s * before.to[1].z else [1, 0]  # the nearer one first
        from_ = [lie(v) for v in before.to]
        # How the hand is turned so that its tips meet two faces of a die.
        def fn_2(d):
            a = d.yaw - me.square
            return a - PI / 2 * iround(a / (PI / 2))
        twist = [fn_2(v) for v in before.to]
        keys = []
        grips = []
        path = Obj({"from": t, "to": math.inf, "on": t + 0.7 * H.reach, "off": math.inf, "keys": keys, "grips": grips})
        paths[player_2].append(path)
        def put(time=undefined, pos=undefined, q=undefined, extra=undefined):
            if extra is undefined:
                extra = Obj()
            return push(keys, merge(Obj(t=time, pos=pos, q=q), extra))
        def grab(a, b, shape):
            return push(grips, Obj(a=a, b=b, shape=shape))
        start = t
        put(start, me.rest, me.restQ)
        c = start + H.reach * k
        put(c, js_at(from_, order[0]), me.dieQ(js_at(twist, order[0])), Obj(hop=0.068, land=True, rise=True))
        grab(start + 0.15, c - 0.05, me.die.open)
        takes = []
        js_put(takes, order[0], c + H.close)
        grab(c, c + H.close, me.die.shape)
        put(c + H.close + 0.02, js_at(from_, order[0]), me.dieQ(js_at(twist, order[0])))
        c += H.close + 0.02
        grab(c + 0.02, c + H.next * k - 0.02, me.pocket.open)
        c += H.next * k
        put(c, js_at(from_, order[1]), me.dieQ(js_at(twist, order[1])), Obj(hop=0.026, land=True, rise=True))
        js_put(takes, order[1], c + H.close)
        grab(c, c + H.close, me.pocket.shape)
        put(c + H.close + 0.02, js_at(from_, order[1]), me.dieQ(js_at(twist, order[1])))
        c += H.close + 0.02
        over = [s * (info.bar / 2 + 0.035), deck + 0.115, s * 0.060]
        put(c + H.gather * k, over, me.fistQ, Obj(hop=0.018, land=True, rise=True))
        grab(c + 0.22, c + H.gather * k + 0.38, me.fist.shape)
        shakeFrom = c + H.gather * k
        shakeTo = shakeFrom + span(H.shake, 2)
        put(shakeTo, over, me.fistQ)
        throwAt = shakeTo + H.swing
        fling = [s * (info.bar / 2 + 0.062), deck + 0.066, s * 0.028]
        put(throwAt + 0.04, fling, me.throwQ, Obj(early=True))
        grab(throwAt - 0.24, throwAt + 0.28, me.spread)
        aside = [s * (info.bar / 2 + 0.075), deck + 0.120, s * 0.105]
        put(throwAt + 0.04 + 0.7 * k, aside, me.overQ)
        grab(throwAt + 0.30, throwAt + 0.85, me.disc.open)
        roll = Obj({"i": i, "player": player_2, "order": order, "takes": takes, "from": before.to,
            "faces0": before.faces, "to": None, "faces": turn.dice, "at": throwAt, "end": throwAt + H.roll,
            "shake": [shakeFrom, shakeTo]})
        rolls.append(roll)
        # The dice come to rest where they meet neither each other nor a checker on the way.
        def fn_3(n):
            p = V()
            roll.to = restingPlaces(info, player_2, 1, 0)
            die(n, throwAt, p, Q())
            return p
        roll.leaves = [fn_3(v) for v in [0, 1]]
        widest = Obj(room=-math.inf)
        n = 0
        while n < 40 and widest.room < 0.004:
            to = restingPlaces(info, player_2, hashSeed(seed, "dice", i, n), next_.square)
            for places in [to, [to[1], to[0]]]:
                roll.to = places
                room = roomOf(roll)
                if room > widest.room:
                    widest = Obj(room=room, to=places)
            n += 1
        roll.to = widest.to
        sounds.append(Obj(kind="throw", t=throwAt + 0.14, player=player_2))
        t = max(throwAt + H.roll + H.watch * pace, throwAt + 0.74 * k) + span(H.think, 3)
        here = aside
        def carry(id, target=undefined, pip=undefined, kind=undefined, *_):
            nonlocal here, t
            a = [*placeNow(id)]
            far = math.hypot(target[0] - a[0], target[2] - a[2])
            ga, gb = lifted(a, thick / 2), lifted(target, thick / 2)
            put(t, here, from_end(keys, -1).q)
            down = t + (H.go + 0.5 * math.hypot(ga[0] - here[0], ga[2] - here[2])) * k
            put(down, ga, me.discQ, Obj(hop=0.022, land=True))
            off = down + H.close
            grab(down, off, me.disc.shape)
            put(off, ga, me.discQ)
            on = off + (H.carry + 1.10 * far) * k
            high = 0.026 + 0.05 * far + max(0, a[1], target[1]) - deck
            put(on, gb, me.discQ, Obj(hop=high, land=True, rise=True))
            done = on + H.let
            grab(on, done, me.disc.open)
            put(done, gb, me.discQ)
            pieces[id].moves.append(Obj(t0=off, t1=on, a=a, b=[*target], player=player_2, id=id))
            sounds.append(Obj(kind=kind, t=on, player=player_2, at=[*target], pip=pip))
            here = lifted(gb, 0.045)
            put(done + 0.30 * k, here, me.discQ)
            t = done + (0.30 + H.between) * k
        # A checker that goes on without a hit is carried on to its last place at once.
        plays = []
        for a, b, hits, *_ in turn.steps:
            last = from_end(plays, -1)
            if truthy(last) and js_at(last, 1) == a and not js_at(last, 2):
                last[1] = b
                last[2] = hits
            else:
                plays.append([a, b, hits])
        for item_2 in plays:
            a, b, hits = take(item_2, 3)
            goal = pileOf(player_2, b)
            if hits:
                lone = pop(goal)
                bar = pileOf(1 - player_2, BAR)
                carry(lone, api.spot(1 - player_2, BAR, len(bar)), BAR, "hit")
                bar.append(lone)
            id = pop(pileOf(player_2, a))
            carry(id, api.spot(player_2, b, len(goal)), b, "checker")
            goal.append(id)
        off = max(t - H.between * k, throwAt + 0.74 * k + 0.1)
        put(off, here, from_end(keys, -1).q)
        put(off + H.back * k, me.rest, me.restQ, Obj(hop=0.05, land=True, rise=True))
        grab(off + 0.15, off + H.back * k, me.flat)
        path.to = off + H.back * k
        path.off = off + 0.45 * H.back * k
        t = off + 0.45 * H.back * k + span(H.pause, 4)
    duration = max([*[p.to for p in js_flat(paths)], begin]) + 0.8

    # ── Checkers and dice ──
    def checker(id, time=undefined, out=undefined, *_):
        if out is undefined:
            out = [0, 0, 0]
        p = pieces[id]
        now = p.home
        for m in p.moves:
            if time >= m.t1:
                now = m.b
            else:
                if time > m.t0:
                    g = wayOf(m.player, time).pos
                    js_put(out, 0, g.x)
                    js_put(out, 1, g.y - thick / 2)
                    js_put(out, 2, g.z)
                    return out
                break
        part, part_2, part_3 = take(now, 3)
        js_put(out, 0, part)
        js_put(out, 1, part_2)
        js_put(out, 2, part_3)
        return out

    # Where the game happens: the dice after a throw, the playing hand otherwise.
    REST = V(0, deck, 0)

    def focus(time, out=undefined, *_):
        if out is undefined:
            out = V()
        out.copy(REST)
        for player in [0, 1]:
            h = wayOf(player, time)
            if h.busy:
                out.addScaledVector(_h.copy(h.pos).sub(REST), h.busy)
        for r in rolls:
            w = step(time, r.at - 0.1, r.at + 0.4) * (1 - step(time, r.end + 0.5, r.end + 1.2))
            if w:
                out.lerp(_h.set((r.to[0].x + r.to[1].x) / 2, deck, (r.to[0].z + r.to[1].z) / 2), w)
        return out

    # ── Bodies ──
    buffers = [createPoseBuffer(), createPoseBuffer()]
    LOOK = [-0.30, -0.15, 0, 0.15, 0.30]

    def pose(player=undefined, time=undefined, base=undefined, *_):
        if base is undefined:
            base = people[player].base
        me = people[player]
        out = copyPose(buffers[player], base)
        now = hand(player, time)
        # The trunk moves with the mean of the way of the hand, a little ahead of it.
        fore, turn, tilt = 0, 0, 0
        for d in LOOK:
            h = wayOf(player, time + 0.12 + d)
            w = me.bodyFor(h.pos, h.busy)
            fore += div(w.lean, len(LOOK))
            turn += div(w.turn, len(LOOK))
            tilt += div(w.tilt, len(LOOK))
        me.bend(out, fore, turn, tilt)
        at = V()
        for d in LOOK:
            at.addScaledVector(focus(time + 0.05 + 0.8 * d), div(1, len(LOOK)))
        me.look(out, at, fore, turn)
        me.write(out, now)
        return out

    _p = V()
    _q = Q()
    spotNow = [0, 0, 0]
    def apply(time, bases=undefined, *_):
        if bases is undefined:
            bases = []
        for player, p in enumerate(people):
            p.figure.applyPose(pose(player, time, js_at(bases, player)))
        for id, _ in enumerate(pieces):
            api.checker(id).position.set(*checker(id, time, spotNow))
        for n in [0, 1]:
            die(n, time, _p, _q)
            api.die(n).position.copy(_p)
            api.die(n).quaternion.copy(_q)
        set_.updateWorldMatrix(False, True)
    plan = Obj(kind="backgammon", set=set_, game=game, people=people, duration=duration, rolls=rolls, pieces=pieces,
        warnings=freeze_data(warnings), sounds=freeze_data(sort(sounds, lambda a, b: a.t - b.t)),
        turns=freeze_data([freeze_data(Obj({"player": game.turns[i].player, "from": it["from"], "to": it.to})) for i,
        it in enumerate(sort(js_flat(paths), lambda a, b: a["from"] - b["from"]))]), hand=hand, focus=focus,
        checker=checker, die=die, pose=lambda player=undefined, time=undefined, base=undefined,
        *_: clonePose(pose(player, time, base)), apply=apply)
    return freeze_data(plan)

def preparePlayer(opts, *_):
    """Grips, turns of the hand, places of rest and the movement of the body for one player."""
    figure, base, hand, player, info, toStage, turnStage, fromStage, spot = opts.figure, opts.base, opts.hand, opts.player, opts.info, opts.toStage, opts.turnStage, opts.fromStage, opts.spot
    s = -1 if player else 1
    mirror = -1 if hand else 1
    # The elbow stays above the table: half a sleeve of air for the forearm that slopes up from it.
    elbowFloor = V().applyMatrix4(toStage).y + 0.066 * figure.scale
    scale = figure.scale
    deck, thick, cube = info.deck, info.thickness, info.cube
    def own(v=undefined, *_):
        return V(v[0] * mirror, v[1], v[2])
    def basis(up, way):
        y = up.clone().normalize()
        x = way.clone().addScaledVector(y, -way.dot(y)).normalize()
        return T.Matrix4().makeBasis(x, y, V().crossVectors(x, y))
    def lay(fit=undefined, angle=undefined, *_):
        """Turn of the hand in the frame of the board that puts the disc flat, its grip line at `angle` about Y."""
        return Q().setFromRotationMatrix(basis(V(0, 1, 0), V(math.cos(angle), 0,
            -math.sin(angle))).multiply(basis(own(fit.axis), own(fit.way)).invert()))

    # Shoulder of the playing arm in the frame of the board, for the reach.
    figure.applyPose(base)
    def local(v, *_):
        return v.clone().applyMatrix4(fromStage)
    shoulder = local(figure.state.hands[hand].shoulder)
    eyes = local(figure.head.getWorldPosition(V()).applyMatrix4(figure.root.parent.matrixWorld.clone().invert()
        if figure.root.parent else T.Matrix4()))
    side = 1 if hand else -1
    armReach = figure.dims.armReach

    def bodyFor(p, busy, *_):
        far = math.hypot(p.x - shoulder.x, p.z - shoulder.z)
        # The arm does what it can; the trunk brings the shoulder the rest of the way.
        over = far - NEAR * armReach
        soft = 0.5 * (over + math.hypot(over, 0.05)) - 0.5 * (math.hypot(NEAR * armReach, 0.05) - NEAR * armReach)
        across = (p.x - shoulder.x) * s  # to the right of the player
        return Obj(lean=div(busy * soft, 0.36 * scale), turn=busy * clamp(-TURN * across, -0.45, 0.45),
            tilt=busy * TILT * math.tanh(across / 0.25))

    def bend(out=undefined, lean=undefined, turn=undefined, tilt=undefined, *_):
        out.spine.roll += tilt
        out.spine.pitch += lean
        out.spine.yaw += turn
        if out.spineDistribution:
            for k, v in [["pitch", lean], ["yaw", turn], ["roll", tilt]]:
                out.spineDistribution.lumbar[k] += 0.45 * v
                out.spineDistribution.thoracic[k] += 0.55 * v
        out.hips.dz -= 0.03 * lean * scale

    yaw0 = base.root.yaw or 0

    def look(out=undefined, target=undefined, lean=undefined, turn=undefined, *_):
        p = target.clone().applyMatrix4(toStage)
        e = eyes.clone().applyMatrix4(toStage)
        # The head goes ahead with the trunk.
        e.x += 0.55 * scale * math.sin(lean) * math.sin(yaw0)
        e.z += 0.55 * scale * math.sin(lean) * math.cos(yaw0)
        dx, dz = p.x - e.x, p.z - e.z
        level = math.hypot(dx, dz)
        a = math.atan2(dx, dz) - yaw0
        out.head.yaw += clamp(0.75 * (math.atan2(math.sin(a), math.cos(a)) - turn), -0.6, 0.6)
        out.head.pitch += clamp(0.62 * math.atan2(e.y - p.y, level) - 0.55 * lean - (base.spine.pitch or 0) * 0.5, -0.1,
            0.5)

    pitch = info.pitch
    tips = fitDiscGrasp(Obj(radius=cube / 2, thickness=cube, figure=figure, fall=45, turn=-20))
    # The middle finger is held out of the way, so that a die can pass into the palm.
    def lift(shape, *_):
        j = Float64Array(resolveHandShape(shape).joints)
        for i, k in enumerate([8, 10, 11]):
            j[k] = [2, 24, 14][i] * (PI / 180)
        return freeze_data(merge(resolveHandShape(shape), joints=j))
    die = merge(tips, shape=lift(tips.shape), open=lift(tips.open))
    fist = fitCylinderGrasp(Obj(radius=FIST, figure=figure, tilt=6))
    # The second die is taken while ring and little finger keep the first one in the palm.
    def curl(shape):
        j = Float64Array(resolveHandShape(shape).joints)
        f = resolveHandShape(fist.shape).joints
        for k in range(12, 20):
            j[k] = lerp(j[k], f[k], 0.95 if k < 16 else 0.7)
        return freeze_data(merge(resolveHandShape(shape), joints=j))
    pocket = Obj(shape=curl(die.shape), open=curl(die.open))

    # The grip on the checkers and its turn that suit the wrist best over the whole board.
    samples = [spot(player, 2, 0), spot(player, 6, 2), spot(player, 10, 1), spot(player, 15, 1), spot(player, 19, 2),
        spot(player, 24, 0)]
    pose = createPoseBuffer()
    def place(out=undefined, pos=undefined, q=undefined, shape=undefined, swivel=undefined, *_):
        h = out.hands[hand]
        p = pos.clone().applyMatrix4(toStage)
        g = turnStage.clone().multiply(q)
        js_put(h.pos, 0, p.x)
        js_put(h.pos, 1, p.y)
        js_put(h.pos, 2, p.z)
        if not truthy(h.quat):
            h.quat = [0, 0, 0, 1]
        h.quat[0] = g.x
        h.quat[1] = g.y
        h.quat[2] = g.z
        h.quat[3] = g.w
        h.hold = 1
        h.swivel = swivel
        h.elbowCarry = 0
        h.roll = 0
        h.floor = elbowFloor
        h.shape = shape
    def strainAt(p, q, shape, swivel):
        v = V(*p)
        copyPose(pose, base)
        w = bodyFor(v, 1)
        bend(pose, w.lean, w.turn, w.tilt)
        place(pose, v, q, shape, swivel)
        figure.applyPose(pose)
        st = figure.state.hands[hand]
        return wristStrain(armAngles(figure, hand)) + (st.residual / 0.003) ** 2 + 5 * max(0,
            div(st.elbow.y - st.shoulder.y, scale) + 0.10)
    best = Obj(cost=math.inf)
    for fall, roll, turn, *_ in GRIPS:
        for odd in [0, 1]:
            # On the one diagonal the rows lie to the right of the grip line, on the other one the columns.
            disc_2 = fitDiscGrasp(Obj(radius=info.radius, thickness=thick, figure=figure, fall=fall, roll=roll,
                turn=turn, pitch=[pitch[1], pitch[0]] if odd == (0 if hand else 1) else pitch, firm=6))
            gaps = disc_2.gaps
            shut, apart = disc_2.shape.joints, disc_2.open.joints
            way = 0
            for i in range(20):
                way = max(way, abs(shut[i] - apart[i]))
            slack = 4000 * (max(0, -0.0006 - gaps.others) + max(0, abs(gaps.thumb) - 0.0008) + max(0,
                abs(gaps.finger) - 0.0008) + max(0, 0.0003 - gaps.board) + max(0, -gaps.above)) + 60 * max(0,
                way - 0.2) + 3 * fold([
# Three fingers shut into a fist would stand in the way of the thumb.
8, 12, 16], lambda a, i: a + max(0, shut[i] - 0.8) ** 2 + 0.4 * max(0, shut[i + 2] - 1.2) ** 2, 0)
            k = odd
            while k < 4:
                for swivel_2 in SWIVELS:
                    angle_2 = PI / 4 + k * PI / 2
                    q = lay(disc_2, angle_2)
                    def fn(a, p):
                        c = strainAt([p[0], p[1] + thick / 2, p[2]], q, disc_2.shape, swivel_2)
                        return a + c + 0.5 * c * c
                    cost = slack + fold(samples, fn, 0)
                    if cost < best.cost:
                        best = Obj(cost=cost, disc=disc_2, angle=angle_2, swivel=swivel_2, q=q)
                k += 2
    disc, angle, swivel = best.disc, best.angle, best.swivel
    discQ = best.q
    # The other player has thrown the dice to the left of this one: they lie so that this hand finds two faces there.
    square = Obj(cost=math.inf)
    strip = [-s * (info.bar / 2 + 0.5 * info.half), deck + cube / 2, 0]
    for k in range(36):
        a = k * PI / 18
        cost = strainAt(strip, lay(die, a), die.shape, swivel)
        if cost < square.cost:
            square = Obj(cost=cost, a=a)
    def dieQ(twist, *_):
        return lay(die, square.a + twist)

    def fingers(heading, down, roll, *_):
        # Palm down, fingers towards `heading` from straight ahead (positive to the thumb), `down` below level.
        h = heading * (1 if hand else -1)
        f = V(s * math.sin(-h) * -1, 0, -s * math.cos(h)).multiplyScalar(math.cos(down))
        f.y = -math.sin(down)
        up = V(0, 1, 0).addScaledVector(f, -f.y).normalize().applyAxisAngle(f.clone().normalize(),
            roll * (-1 if hand else 1))
        z = f.clone().normalize()
        return Q().setFromRotationMatrix(T.Matrix4().makeBasis(V().crossVectors(up, z), up, z))
    flat = HAND_POSES.flat_rest
    spread = blendHandShape(HAND_POSES.relaxed, HAND_POSES.palm_open, 0.45)
    right = -1 if hand else 1  # the playing hand is on this side of the player
    restQ = fingers(1.2, 0.02, 0)
    def fn_2():
        f = V(right * s * 0.12, 0, -s).normalize()
        return Q().setFromRotationMatrix(T.Matrix4().makeBasis(V().crossVectors(V(0, 1, 0), f), V(0, 1, 0), f))
    idleQ = fn_2()
    margin = s * (info.depth / 2 + 0.010 + 0.080 * scale)

    # Both hands wait on the table: palms down, lifted by exactly what the skin needs.
    skin = createHandFrame(figure.arms[0].rig.form)
    def lowest(shape, q):
        joints = createHandJoints()
        contact = [0, 0, 0]
        readHandShape(resolveHandShape(shape), joints, contact)
        solveHandFrame(joints, skin)
        low = math.inf
        for d in range(5):
            b = 0 if d else skin.form["from"][0]
            while b < 16:
                o = (d * 16 + b) * 4
                p = V((skin.balls[o] - contact[0]) * mirror, skin.balls[o + 1] - contact[1],
                    skin.balls[o + 2] - contact[2]).applyQuaternion(q)
                low = min(low, (p.y - skin.balls[o + 3]) * scale)
                b += 1
        return -low + 0.0008
    rest = [right * s * 0.20, 0, margin]
    js_put(rest, 1, lowest(flat, restQ))
    # The other forearm lies on the table beside the board, where there is room for it even when the trunk leans over.
    idle = Obj(at=V(-right * s * (info.width / 2 + 0.095), lowest(flat, idleQ), s * 0.19), quat=idleQ)

    def contactOf(shape, *_):
        return resolveHandShape(shape).contact
    def inHand(h, k, w, *_):
        # From between the tips into the hollow of the hand.
        c = contactOf(h.shape)
        g = fist.object
        tip = disc and resolveHandShape(die.shape).contact
        # in a small arch over the ring finger
        p = [lerp(tip[i], g.center[i] + div(g.axis[i] * k * 0.0100, scale), w) + (0.008 * math.sin(PI * w) if i == 1
            else 0) - c[i] for i in [0, 1, 2]]
        return V(p[0] * mirror, p[1], p[2]).multiplyScalar(scale).applyQuaternion(h.quat).add(h.pos)
    figure.applyPose(base)
    def write(out=undefined, h=undefined, *_):
        place(out, h.pos, h.quat, h.shape, lerp(0, swivel, h.busy))
        o = js_at(out.hands, 1 - hand)
        p = idle.at.clone().applyMatrix4(toStage)
        g = turnStage.clone().multiply(idle.quat)
        js_put(o.pos, 0, p.x)
        js_put(o.pos, 1, p.y)
        js_put(o.pos, 2, p.z)
        if not truthy(o.quat):
            o.quat = [0, 0, 0, 1]
        o.quat[0] = g.x
        o.quat[1] = g.y
        o.quat[2] = g.z
        o.quat[3] = g.w
        o.hold = 1
        o.swivel = 0
        o.elbowCarry = 0
        o.roll = 0
        o.floor = elbowFloor
        o.shape = flat
    return Obj(figure=figure, base=base, hand=hand, disc=Obj(shape=disc.shape, open=disc.open, gaps=disc.gaps,
        fit=disc), die=Obj(shape=die.shape, open=die.open, gaps=die.gaps), pocket=pocket, fist=fist, flat=flat,
        spread=spread, discQ=discQ, overQ=fingers(0.80, 0.16, 0.25), dieQ=dieQ, square=square.a, fistQ=fingers(0.35,
        0.30, 0.35), throwQ=fingers(0.30, 0.10, 0.55), restQ=restQ, rest=rest, idle=idle, bodyFor=bodyFor, bend=bend,
        look=look, inHand=inHand, swivel=swivel, strain=best.cost, write=write)

# ── Audit ────────────────────────────────────────────────────────────────────
# Limits of `auditBackgammon()`. E: own estimate.
BACKGAMMON_LIMITS = freeze_data(Obj(grip=0.0015,  # m between fingertip and what it holds
into=0.0015,  # m a finger may go into board, table or a checker
overlap=0.0004,  # m two checkers may share
rest=0.0006,  # m a lying piece may hang above or sink into what carries it
apart=0.02,  # m between the hands of the two players
tilt=0.02,  # rad a lying die may lean
dieSpeed=2.4,  # m/s, E: a throw from the wrist over a hand's breadth
pieceSpeed=1.6,  # m/s, E: a checker in the hand
loose=0.0035,  # m a finger may press into a die that rolls in the closed hand
wrist=3.6,  # E: cost of `wristStrain()`; a bent and turned wrist over a low board, for a moment
))

_v = V()
_w = V()

def auditBackgammon(plan, opts=undefined):
    """Measures a played game frame by frame from what is posed: fingertips on what they hold and in nothing else, checkers
    and dice that lie on the board, do not run into each other or jump, dice that show their throw, and at the end of
    every turn the board that the rules ask for. `observe(t)` may replace `plan.apply`. Returns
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
    set_, people, pieces, rolls, game = plan.set, plan.people, plan.pieces, plan.rolls, plan.game
    src = set_.userData
    api, info = src.api, src.info
    L = BACKGAMMON_LIMITS
    deck, rim, R, H, cube = info.deck, info.rim, info.radius, info.thickness, info.cube
    violations = Map()
    worst = Obj(apart=math.inf, grip=0, into=0, overlap=0, rest=0, dieSpeed=0, pieceSpeed=0, wrist=0)
    checked = Obj(frames=0, held=0, fingers=0, lying=0, throws=0, boards=0)
    def add(code=undefined, t=undefined, value=undefined, limit=undefined, message=undefined, *_):
        twin = violations.get(code)
        if not twin:
            violations.set(code, Obj(code=code, at=t, value=value, limit=limit, count=1, message=message))
        else:
            twin.count += 1
            if abs(value - limit) > abs(twin.value - limit):
                assign(twin, Obj(at=t, value=value, message=message))
    apply = (lambda t=undefined, *_: plan.apply(t)) if nil(observe) else observe
    rules = replayBackgammon(game)
    if not rules.ok:
        add("ILLEGAL", None, 1, 0, rules.reason)
    frames = [createHandFrame(p.figure.arms[p.hand].rig.form) for p in people]
    joints = createHandJoints()
    contact = [0, 0, 0]
    inverse = T.Matrix4()
    m = T.Matrix4()
    def row(*_):
        return [[0, 0, 0, 0] for _ in range(80)]
    balls = [row(), row()]
    waiting = [row(), row()]

    def readHand(player, hand, out):
        """Balls of the fingers of a hand in the frame of the board."""
        figure = people[player].figure
        rig = figure.arms[hand].rig
        readHandShape(rig.shape, joints, contact)
        solveHandFrame(joints, frames[player])
        m.multiplyMatrices(inverse, rig.root.matrixWorld)
        size = _w.setFromMatrixColumn(m, 0).length()
        B = frames[player].balls
        for i in range(80):
            _v.set(B[4 * i] * (-1 if hand else 1), B[4 * i + 1], B[4 * i + 2]).applyMatrix4(m)
            b = out[i]
            b[0] = _v.x
            b[1] = _v.y
            b[2] = _v.z
            b[3] = B[4 * i + 3] * size

    def box(x=undefined, y=undefined, z=undefined, hx=undefined, hy=undefined, hz=undefined, *_):
        a, b, c = abs(x) - hx, abs(y) - hy, abs(z) - hz
        top = max(a, b, c)
        return top if top < 0 else math.hypot(max(a, 0), max(b, 0), max(c, 0))
    def toDisc(b, p):
        a = math.hypot(b[0] - p.x, b[2] - p.z) - R
        c = abs(b[1] - p.y - H / 2) - H / 2
        return (max(a, c) if a < 0 and c < 0 else math.hypot(max(a, 0), max(c, 0))) - b[3]
    q = Q()
    def toDie(b, d):
        _v.set(b[0], b[1], b[2]).sub(d.position).applyQuaternion(q.copy(d.quaternion).invert())
        return box(_v.x, _v.y, _v.z, cube / 2, cube / 2, cube / 2) - b[3]
    def toBoard(b=undefined, *_):
        half, bar, inner, width, depth = info.half, info.bar, info.inner, info.width, info.depth
        floor = box(b[0], b[1] - deck / 2, b[2], width / 2, deck / 2, depth / 2)
        mid = box(b[0], b[1] - (deck + rim) / 2, b[2], bar / 2, (rim - deck) / 2, inner / 2)
        sideways = box(abs(b[0]) - (bar / 2 + half + (width - bar - 2 * half) / 4), b[1] - rim / 2, b[2],
            (width - bar - 2 * half) / 4, rim / 2, depth / 2)
        across = box(b[0], b[1] - rim / 2, abs(b[2]) - (inner / 2 + (depth - inner) / 4), width / 2, rim / 2,
            (depth - inner) / 4)
        return min(floor, mid, sideways, across, b[1]) - b[3]
    def tips(player, digit, gap):
        g = math.inf
        i = 16 * digit
        while i < 16 * (digit + 1):
            g = min(g, gap(balls[player][i]))
            i += 1
        return g
    def name(player, *_):
        return people[player].figure.root.name if truthy(people[player].figure.root.name) else f"player {js_text(player)}"
    last = Obj(t=None, men=[V() for _ in pieces], dice=[V(), V()])
    men = [api.checker(i).position for i, _ in enumerate(pieces)]
    dice = [api.die(0), api.die(1)]
    angles = Obj(flex=0, dev=0, twist=0, elbow=0)
    def fn(*_):
        for f in range(math.ceil(from_ * fps), math.floor(to * fps) + 1):
            t = div(f, fps)
            apply(t)
            set_.updateWorldMatrix(True, True)
            inverse.copy(set_.matrixWorld).invert()
            checked.frames += 1
            moving = [default(next((k for k in p.moves if t > k.t0 and t < k.t1), undefined), None) for p in pieces]
            roll = default(next((r for r in rolls if t > min(r.takes, default=math.inf) and t < r.end), undefined),
                None)
            for player in [0, 1]:
                src = people[player]
                figure, hand = src.figure, src.hand
                for h in [0, 1]:
                    strain = wristStrain(armAngles(figure, h, angles))
                    worst.wrist = max(worst.wrist, strain)
                    if strain > L.wrist:
                        add("WRIST_STRAIN", t, strain, L.wrist,
                            f"{js_text(name(player))}: the {"left" if h else "right"} wrist is bent beyond its range at {fixed(t, 2)} s")
                figure.root.updateWorldMatrix(True, True)
                readHand(player, hand, balls[player])
                readHand(player, 1 - hand, waiting[player])
                if not any(k.player == player and t > k["from"] and t < k.to for k in plan.turns):
                    continue
                checked.fingers += 5
                for d in range(5):
                    g = tips(player, d, toBoard)
                    into = "the board"
                    for i, p in enumerate(men):
                        if math.hypot(balls[player][16 * d + 15][0] - p.x, balls[player][16 * d + 15][2] - p.z) > 0.12:
                            continue
                        c = tips(player, d, lambda b: toDisc(b, p))
                        if c < g:
                            g = c
                            into = "the checker it holds" if js_at(moving, i) else "a checker"
                    worst.into = max(worst.into, -g)
                    if g < -L.into:
                        add("HAND_IN_PIECES", t, g, L.into,
                            f"{js_text(name(player))}: a finger is {fixed(-1000 * g, 1)} mm inside {into} at {fixed(t, 2)} s (digit {d})")
                    for n in [0, 1]:
                        c = tips(player, d, lambda b: toDie(b, dice[n]))
                        most = L.loose if get(roll, "player") == player and t > roll.takes[n] else L.into
                        if c < -most:
                            add("HAND_IN_DICE", t, c, most,
                                f"{js_text(name(player))}: a finger is {fixed(-1000 * c, 1)} mm inside a die at {fixed(t, 2)} s (digit {d})")
                def hold(what, gap=undefined, *_):
                    checked.held += 1
                    for d in [0, 1]:
                        g = abs(tips(player, d, gap))
                        worst.grip = max(worst.grip, g)
                        if g > L.grip:
                            add("NOT_HELD", t, g, L.grip,
                                f"{js_text(name(player))}: {"forefinger" if d else "thumb"} is {fixed(1000 * g, 1)} mm off the {js_text(what)} at {fixed(t, 2)} s")
                for i_2, k in enumerate(moving):
                    if get(k, "player") == player:
                        hold("checker", lambda b: toDisc(b, men[i_2]))
                if get(roll, "player") == player:
                    for n_2 in [0, 1]:
                        if abs(t - roll.takes[n_2]) < 0.02:
                            hold("die", lambda b: toDie(b, dice[n_2]))
            # The hands of the two players keep apart.
            apart = math.inf
            for a in [balls[0], waiting[0]]:
                for b in [balls[1], waiting[1]]:
                    if math.hypot(a[15][0] - b[15][0], a[15][1] - b[15][1], a[15][2] - b[15][2]) > 0.4:
                        continue
                    for x in a:
                        for y in b:
                            apart = min(apart, math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) - x[3] - y[3])
            worst.apart = min(worst.apart, apart)
            if apart < L.apart:
                add("HANDS_MEET", t, apart, L.apart,
                    f"the hands of the players come within {fixed(1000 * apart, 0)} mm at {fixed(t, 2)} s")
            # Checkers: on the board or on another one, and never inside each other.
            for i, p_2 in enumerate(men):
                j = i + 1
                while j < 30:
                    o = men[j]
                    flat = 2 * R - math.hypot(p_2.x - o.x, p_2.z - o.z)
                    deep = min(flat, H - abs(p_2.y - o.y))
                    if deep > worst.overlap:
                        worst.overlap = deep
                    if deep > L.overlap:
                        add("CHECKERS_OVERLAP", t, deep, L.overlap,
                            f"two checkers share {fixed(1000 * deep, 1)} mm at {fixed(t, 2)} s")
                    j += 1
                if not js_at(moving, i):
                    checked.lying += 1
                    under = p_2.y - rim if abs(p_2.x) < info.bar / 2 else p_2.y - deck
                    for j, o in enumerate(men):
                        if j != i and not js_at(moving, j) and o.y < p_2.y - H / 2 and math.hypot(p_2.x - o.x,
                                p_2.z - o.z) < R:
                            under = min(under, p_2.y - o.y - H)
                    worst.rest = max(worst.rest, abs(under))
                    if abs(under) > L.rest:
                        add("CHECKER_FLOATS", t, under, L.rest,
                            f"a checker lies {fixed(1000 * under, 1)} mm above what carries it at {fixed(t, 2)} s")
                if last.t is not None:
                    v = div(p_2.distanceTo(last.men[i]), t - last.t)
                    worst.pieceSpeed = max(worst.pieceSpeed, v)
                    if v > L.pieceSpeed:
                        add("PIECE_JUMPS", t, v, L.pieceSpeed,
                            f"a checker moves at {fixed(v, 1)} m/s at {fixed(t, 2)} s")
                    if v > 0.002 and not js_at(moving, i) and not any(abs(t - k.t1) < div(2,
                            fps) or abs(t - k.t0) < div(2, fps) for k in pieces[i].moves):
                        add("PIECE_JUMPS", t, v, 0.002, f"a checker that nobody holds moves at {fixed(t, 2)} s")
                last.men[i].copy(p_2)
            # Dice: never under the board, in a checker or in each other, and flat with the number of the throw when they lie.
            held = roll if roll and t < roll.at else None
            for n_3, d in enumerate(dice):
                e = m.makeRotationFromQuaternion(d.quaternion).elements
                low = d.position.y - cube / 2 * (abs(e[1]) + abs(e[5]) + abs(e[9])) - deck
                if low < -L.rest:
                    add("DIE_IN_BOARD", t, low, L.rest,
                        f"a die is {fixed(-1000 * low, 1)} mm in the board at {fixed(t, 2)} s")
                for p_2 in men:
                    if d.position.y - 0.7 * cube < p_2.y + H and p_2.y < d.position.y + 0.55 * cube and math.hypot(d.position.x
                            - p_2.x, d.position.z - p_2.z) < R + 0.6 * cube:
                        add("DIE_IN_BOARD", t, 1, 0, f"a die runs into a checker at {fixed(t, 2)} s")
                resting = len(rolls) and not (held and t >= held.takes[n_3]) and not (roll and t >= roll.at
                    and t < roll.end)
                if resting:
                    done = next((r for r in reverse([*rolls]) if t >= r.end), undefined)
                    want = done.faces[n_3] if done else rolls[0].faces0[n_3]
                    seen = readDie(d.quaternion)
                    worst.rest = max(worst.rest, abs(low))
                    if seen.number != want or seen.tilt > L.tilt or abs(low) > L.rest:
                        add("DIE_SHOWS_WRONG", t, seen.number, want,
                            f"a die shows {js_text(seen.number)} instead of {js_text(want)}, or does not lie flat, at {fixed(t, 2)} s")
                if last.t is not None:
                    v = div(d.position.distanceTo(last.dice[n_3]), t - last.t)
                    worst.dieSpeed = max(worst.dieSpeed, v)
                    if v > L.dieSpeed:
                        add("PIECE_JUMPS", t, v, L.dieSpeed, f"a die moves at {fixed(v, 1)} m/s at {fixed(t, 2)} s")
                last.dice[n_3].copy(d.position)
            if dice[0].position.distanceTo(dice[1].position) < cube * 0.98:
                add("DICE_OVERLAP", t, dice[0].position.distanceTo(dice[1].position), cube,
                    f"the dice run into each other at {fixed(t, 2)} s")
            last.t = t
            # The board after each turn is the one the rules give.
            for i, k in pairs(plan.turns):
                if not (t >= k.to and t - div(1, fps) < k.to):
                    continue
                checked.throws += 1
                if not rules.ok:
                    continue
                checked.boards += 1
                board = js_at(rules.boards, i + 1)
                spots = [[Obj(pip=pip, at=api.spot(player, pip, 0), n=len([x for x in board[player] if x == pip]))
                    for pip in [*Set(board[player])]] for player in [0, 1]]
                for player_2 in [0, 1]:
                    for item in spots[player_2]:
                        pip, at, n_3 = item.pip, item.at, item.n
                        near = len([p for j, p in enumerate(men) if pieces[j].player == player_2
                            and (abs(p.x) < info.bar / 2 if pip == BAR else abs(p.x - at[0]) < 0.004
                            and sign(p.z) == sign(at[2]))])
                        if near != n_3:
                            add("WRONG_BOARD", t, near, n_3,
                                f"after turn {js_text(i + 1)} there are {near} checkers of {js_text(name(player_2))} on {js_text(pip)} instead of {js_text(n_3)}")
    restClothes([p.figure for p in people], fn)
    if not checked.held:
        add("NOTHING_CHECKED", None, 0, 1, "no piece is moved in the checked time")
    return Obj(ok=violations.size == 0, violations=[*violations.values()], checked=checked, worst=worst)

