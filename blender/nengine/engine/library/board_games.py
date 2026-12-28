# SPDX-License-Identifier: MIT
# Translated from src/library/board_games.js. Do not edit.
"""NEngine Board Games

A backgammon set: an open board with 24 points, thirty checkers and two dice. `characters.planBackgammon()` plays
on it.
"""
import math
from ..js import (Obj, RangeError, at, entries, fields, freeze_data, nil, number as js_number, put, rem, text,
    undefined, whole)
from ..core import three as T
from .common import expose, markDynamic, seat, uid

# Pips to go of a checker on the bar.
BACKGAMMON_BAR = 25

# Turns of a die that bring a number to the top. Opposite faces add up to seven.
def fn():
    def Q():
        return T.Quaternion()
    X, Z = T.Vector3(1, 0, 0), T.Vector3(0, 0, 1)
    h = math.pi / 2
    return freeze_data(Obj({"1": Q(), "2": Q().setFromAxisAngle(X, -h), "3": Q().setFromAxisAngle(Z, h),
        "4": Q().setFromAxisAngle(Z, -h), "5": Q().setFromAxisAngle(X, h), "6": Q().setFromAxisAngle(X, math.pi)}))
DIE_FACES = fn()

def readDie(quaternion):
    """The number on top of a die with this turn against the board, and by how many radians it is from lying flat."""
    up = T.Vector3(0, 1, 0).applyQuaternion(quaternion.clone().invert())
    best = Obj(number=0, tilt=math.inf)
    for n, q in entries(DIE_FACES):
        tilt = up.angleTo(T.Vector3(0, 1, 0).applyQuaternion(q.clone().invert()))
        if tilt < best.tilt:
            best = Obj(number=js_number(n), tilt=tilt)
    return best

def createBackgammonSet(K, parent, opts=undefined, *_):
    """Backgammon set. Origin in the middle of the board on the table, the points run along Z, player 0 sits at +Z and
    player 1 at -Z.

    `checker` is the diameter of the checkers in metres (default 0.032); the board follows from it. The set has
    `api.checker(i)` (0 to 14 of player 0, 15 to 29 of player 1), `api.die(n)` and `api.spot(player, pip, n, out)`:
    the place of the `n`-th checker of a player on the point with `pip` pips to go (25: on the bar), the middle of its
    underside in the frame of the board. `info` tells all sizes.
    """
    if opts is undefined:
        opts = Obj()
    checker, colors = fields(opts, checker=0.032, colors=["#E8DCC2", "#4A2C20"])
    if not (checker >= 0.022 and checker <= 0.05):
        raise RangeError("createBackgammonSet: expected checkers of 22 to 50 mm")
    g = markDynamic(seat(K.anchor(parent, uid("Backgammon", opts.name)), opts))
    name = g.name
    R = checker / 2
    thick = 0.0085
    cube = 0.014
    # Fingertips have to fit between a checker and the frame.
    pitch = [checker + 0.004, checker + 0.001]
    aside = 0.0115
    frame = 0.014
    bar = 0.040
    deck = 0.012
    rim = 0.022
    middle = 0.084
    half = 6 * pitch[0] + 2 * aside
    inner = 2 * (5 * pitch[1] + aside) + middle
    width = 2 * half + bar + 2 * frame
    depth = inner + 2 * frame
    wood = K.mat("#7A4E30", 0.62, 0.03) if nil(opts.woodMat) else opts.woodMat
    field = K.mat("#C9A878", 0.78, 0.02) if nil(opts.fieldMat) else opts.fieldMat
    inlay = [K.mat("#5A3524", 0.7, 0.02), K.mat("#A65B38", 0.7, 0.02)] if nil(opts.inlayMats) else opts.inlayMats
    K.boxOn(g, wood, 0, 0, 0, width, deck - 0.001, depth).name = f"{text(name)}.floor"
    for s in [-1, 1]:
        K.boxOn(g, field, s * (bar + half) / 2, deck - 0.001, 0, half, 0.001,
            inner).name = f"{text(name)}.field.{0 if s < 0 else 1}"
        K.boxOn(g, wood, s * (width - frame) / 2, deck - 0.001, 0, frame, rim - deck + 0.001,
            depth).name = f"{text(name)}.frame.x{text(s)}"
        K.boxOn(g, wood, 0, deck - 0.001, s * (depth - frame) / 2, width - 2 * frame, rim - deck + 0.001,
            frame).name = f"{text(name)}.frame.z{text(s)}"
    K.boxOn(g, wood, 0, deck - 0.001, 0, bar, rim - deck + 0.001, inner).name = f"{text(name)}.bar"

    def column(c, *_):
        return -(bar / 2 + half) + aside + (c + 0.5) * pitch[0] if c < 6 else bar / 2 + aside + (c - 5.5) * pitch[0]
    # The points: flat three-sided prisms, a hair above the field.
    long = 5 * pitch[1] + 0.4 * R
    for tone in [0, 1]:
        pos = []
        index = []
        for c in range(12):
            for s in [-1, 1]:
                if rem(c + (1 if s > 0 else 0), 2) != tone:
                    continue
                x = column(c)
                w, z0, z1 = 0.46 * pitch[0], s * inner / 2, s * (inner / 2 - long)
                first = whole(len(pos) / 3)
                for y in [deck + 0.0002, deck - 0.0005]:
                    pos.extend([x - s * w, y, z0, x + s * w, y, z0, x, y, z1])
                index.extend([i + first for i in [0, 1, 2, 5, 4, 3, 0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5, 2, 5, 0, 0, 5,
                    3]])
        geo = T.BufferGeometry()
        geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
        geo.setIndex(index)
        flat = geo.toNonIndexed()
        flat.computeVertexNormals()
        K.mesh(g, flat, inlay[tone]).name = f"{text(name)}.points.{text(tone)}"

    def spot(player, pip=undefined, n=undefined, out=undefined, *_):
        if n is undefined:
            n = 0
        if out is undefined:
            out = [0, 0, 0]
        s = -1 if player else 1
        if pip == BACKGAMMON_BAR:
            put(out, 0, 0)
            put(out, 1, rim + math.floor(n / 3) * thick)
            put(out, 2, s * (0.05 + rem(n, 3) * pitch[1]))
            return out
        if not (pip >= 1 and pip <= 24):
            raise RangeError(f"backgammon: there is no point {text(pip)}")
        far = pip > 12
        put(out, 0, column(pip - 13 if far else 12 - pip))  # both home boards lie at +X
        put(out, 1, deck + math.floor(n / 5) * thick)
        put(out, 2, (-s if far else s) * (inner / 2 - aside - R - rem(n, 5) * pitch[1]))
        return out

    tones = [K.mat(c, 0.42, 0.03) for c in colors]
    def fn(_, i):
        m = markDynamic(K.anchor(g, f"{text(name)}.checker.{text(i)}"))
        # A turned disc with a rounded edge and a shallow dish.
        K.lathe(m, tones[0 if i < 15 else 1], [[0, 0], [R - 0.0008, 0], [R, 0.0010], [R, thick - 0.0014], [R - 0.0012,
            thick], [0.66 * R, thick], [0.60 * R, thick - 0.0008], [0, thick - 0.0008]], 0, 0, 0,
            28).name = f"{text(m.name)}.disc"
        return m
    checkers = [fn(undefined, i) for i in range(30)]
    bone = K.mat("#F1EADB", 0.35, 0.02) if nil(opts.diceMat) else opts.diceMat
    ink = K.mat("#201B18", 0.6, 0) if nil(opts.pipMat) else opts.pipMat
    o = 0.27 * cube
    eyes = Obj({"1": [[0, 0]], "2": [[-o, -o], [o, o]], "3": [[-o, -o], [0, 0], [o, o]], "4": [[-o, -o], [o, o], [-o,
        o], [o, -o]], "5": [[-o, -o], [o, o], [-o, o], [o, -o], [0, 0]], "6": [[-o, -o], [o, o], [-o, o], [o, -o], [-o,
        0], [o, 0]]})
    def fn_2(n):
        d = markDynamic(K.anchor(g, f"{text(name)}.die.{text(n)}"))
        K.roundedBox(d, bone, 0, 0, 0, cube, cube, cube, Obj(radius=0.0016)).name = f"{text(d.name)}.cube"
        for number, list_ in entries(eyes):
            back = at(DIE_FACES, number).clone().invert()
            for a, b, *_ in list_:
                dot = K.egg(d, ink, 0, 0, 0, 0.0013, 0.0004, 0.0013, 8)
                dot.position.set(a, cube / 2, b).applyQuaternion(back)
                dot.quaternion.copy(back)
                dot.name = f"{text(d.name)}.eye"
        return d
    dice = [fn_2(v) for v in [0, 1]]
    for n, d in enumerate(dice):
        d.position.set(bar / 2 + 0.06 + 0.04 * n, deck + cube / 2, 0.006 - 0.012 * n)
    return expose(g, Obj(checker=lambda i, *_: checkers[i], die=lambda n, *_: dice[n], spot=spot), Obj(),
        Obj(kind="backgammon", width=width, depth=depth, inner=inner, half=half, bar=bar, frame=frame, deck=deck,
        rim=rim, middle=middle, pitch=freeze_data(pitch), radius=R, thickness=thick, cube=cube))

BOARD_GAME_CATALOG = freeze_data(Obj(createBackgammonSet=createBackgammonSet))
