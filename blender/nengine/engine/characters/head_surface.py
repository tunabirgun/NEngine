# SPDX-License-Identifier: MIT
# Translated from src/characters/head_surface.js. Do not edit.
"""The dressed head as a surface: skull with hair, beard, scarf, hat and glasses, measured once in the head's own frame.

A hand laid on a bare skull sinks into the hair on it. `createHeadSurface()` measures the outermost point in every
direction from the middle of the head and evens it out, so that a palm can lie on it without falling between two
locks. `layHandOnHead()` writes a resting hand into a pose, `keepHandOffHead()` moves a hand that passes too close.

  dressHair(K, figure, { model: 'wavy' });
  const surface = createHeadSurface(figure); // after hair, hat and glasses are on
  layHandOnHead(figure, surface, pose, 0, { phi: -100, y: 0.05, turn: 60 });
  figure.applyPose(pose);
"""
import math
from ..js import (Error, Float32Array, Obj, Regex, at as js_at, div, fields, freeze_data, get, irange, iround, length,
    nil, put, rem, take, text, truthy, undefined)
from ..core import three as T
from ..core.math import DEG, clamp, pi as PI
from .prop_choreography import armAngles, wristStrain

# 1.5 degrees round the head and from pole to pole
COLS = 240
ROWS = 120
SPREAD = 3
PARTS = Regex("\\.(skull|cap|crown|band|peak|brim|temple|lensFrame|bridge)$|\\.hair(\\.(front|scarf|beard|length))?$")
HAND_SKIN = [Regex("\\.R\\.(skin|mitt|thumbMesh)$"), Regex("\\.L\\.(skin|mitt|thumbMesh)$")]
FAR = 0.26  # beyond this radius, in head units, no hand can touch the head

def cellOf(x, y, z):
    r = got if truthy(got := math.hypot(x, y, z)) else 1e-9
    u = rem(math.floor((div(math.atan2(x, z), PI) + 1) / 2 * COLS), COLS)
    v = min(ROWS - 1, math.floor(div(math.acos(clamp(y / r, -1, 1)), PI) * ROWS))
    return v * COLS + u

def raise_(outside, geometry=undefined, matrix=undefined):
    """Raises `outside` to the triangles of one mesh in every direction they cover."""
    p = geometry.attributes.position
    index = get(geometry.index, "array")
    count = (len(index) if truthy(index) else p.count) / 3
    v = [T.Vector3(), T.Vector3(), T.Vector3()]
    q = T.Vector3()
    for t in irange(count):
        for k in range(3):
            v[k].fromBufferAttribute(p, js_at(index, 3 * t + k) if truthy(index) else 3 * t + k).applyMatrix4(matrix)
        size = max(v[0].distanceTo(v[1]), v[1].distanceTo(v[2]), v[2].distanceTo(v[0]))
        n = max(1, math.ceil(size / 0.0018))
        for i in range(n + 1):
            for j in range(n - i + 1):
                q.copy(v[0]).multiplyScalar(div(n - i - j, n)).addScaledVector(v[1], div(i, n)).addScaledVector(v[2],
                    div(j, n))
                c = cellOf(q.x, q.y, q.z)
                outside[c] = max(outside[c], q.length())

def around(source, n=undefined, mean=undefined, *_):
    """The greatest or the mean value within `n` cells of every cell; near the poles a step round the head is shorter."""
    out = Float32Array(length(source))
    for v in range(ROWS):
        wide = min(COLS / 4, iround(n / max(0.08, math.sin(PI * (v + 0.5) / ROWS))))
        step = max(1, math.floor(div(wide, n)))
        for u in range(COLS):
            value = 0
            weights = 0
            dv = -n
            while dv <= n:
                row = clamp(v + dv, 0, ROWS - 1) * COLS
                du = -wide
                while du <= wide:
                    r = source[row + rem(u + du + COLS, COLS)]
                    w = math.exp(-2 * (div(dv, n) ** 2 + div(du, wide) ** 2))
                    value = value + r * w if mean else max(value, r)
                    weights += w
                    du += step
                dv += 1
            out[v * COLS + u] = div(value, weights) if mean else value
    return out

def createHeadSurface(figure):
    """Measures the dressed head of a figure. Call it again when hair, hat or glasses change.

    @returns {{ radius: Function, at: Function, clearance: Function }}
      `radius(x, y, z)`: distance of the outside from the middle of the head in that direction, in head units.
      `at(phi, y, point, normal)`: point and outward normal at `phi` degrees round the head (0 the face, positive to the
      figure's left, +X) and about `y` metres over its middle, both in the head frame.
      `clearance(hand, deepest)`: smallest distance in metres from the skin of hand 0 (right) or 1 (left) to the outside as
      the figure stands now, negative inside; `Infinity` when the hand is far away.
    """
    figure.root.updateMatrixWorld(True)
    toHead = T.Matrix4().copy(figure.head.matrixWorld).invert()
    m = T.Matrix4()
    outside = Float32Array(COLS * ROWS)
    parts = 0
    def fn(o, *_):
        nonlocal parts
        if not get(o, "isMesh") or not o.visible or not PARTS.test(o.name):
            return
        raise_(outside, o.geometry, m.multiplyMatrices(toHead, o.matrixWorld))
        parts += 1
    figure.head.traverse(fn)
    if not parts:
        raise Error(f"createHeadSurface: {text(figure.name)} has no head to measure")
    even = around(around(outside, SPREAD, False), SPREAD + 1, True)
    skins = [[], []]
    def fn_2(o, *_):
        if get(o, "isMesh"):
            for i in [0, 1]:
                if HAND_SKIN[i].test(o.name):
                    skins[i].append(o)
    figure.root.traverse(fn_2)

    def radius(x, y=undefined, z=undefined, *_):
        r = got if truthy(got := math.hypot(x, y, z)) else 1e-9
        fu = (div(math.atan2(x, z), PI) + 1) / 2 * COLS - 0.5
        fv = clamp(div(math.acos(clamp(y / r, -1, 1)), PI) * ROWS - 0.5, 0, ROWS - 1.001)
        u = math.floor(fu)
        v = math.floor(fv)
        a, b = fu - u, fv - v
        i, j = rem(u + COLS, COLS), rem(u + 1 + COLS, COLS)
        row = v * COLS
        return (even[row + i] * (1 - a) + even[row + j] * a) * (1 - b) + (even[row + COLS + i] * (1 - a) + even[row
            + COLS + j] * a) * b

    d, t1, t2, e1, e2, p = take([T.Vector3() for _ in range(6)], 6)
    def spot(out, a=undefined, b=undefined, *_):
        out.copy(d).addScaledVector(t1, a).addScaledVector(t2, b).normalize()
        return out.multiplyScalar(radius(out.x, out.y, out.z))

    def at(phi=undefined, y=undefined, point=undefined, normal=undefined, *_):
        if normal is undefined:
            normal = None
        rise = math.asin(clamp(y / 0.125, -0.98, 0.98))
        d.set(math.sin(phi * DEG) * math.cos(rise), math.sin(rise), math.cos(phi * DEG) * math.cos(rise))
        if normal:
            t1.set(d.z, 0, -d.x).normalize()
            t2.crossVectors(d, t1).normalize()
            e1.copy(spot(p, 0.06, 0)).sub(spot(e2, -0.06, 0))
            e2.copy(spot(p, 0, 0.06)).sub(spot(normal, 0, -0.06))
            normal.crossVectors(e1, e2).normalize()
            if normal.dot(d) < 0:
                normal.negate()
        return point.copy(d).multiplyScalar(radius(d.x, d.y, d.z))

    def clearance(hand, deepest=None, *_):
        toHead.copy(figure.head.matrixWorld).invert()
        gap = math.inf
        for skin in skins[hand]:
            q = skin.geometry.attributes.position
            m.multiplyMatrices(toHead, skin.matrixWorld)
            for k in irange(q.count):
                p.fromBufferAttribute(q, k).applyMatrix4(m)
                r = p.length()
                if r > FAR:
                    continue
                g = r - radius(p.x, p.y, p.z)
                if g < gap:
                    gap = g
                    undefined if nil(deepest) else deepest.copy(p)
        return gap * figure.scale

    return Obj(radius=radius, at=at, clearance=clearance)

_n, _p, _u, _a, _f, _x, _deep, _spot = take([T.Vector3() for _ in range(8)], 8)
_q = T.Quaternion()
_basis = T.Matrix4()
_head = T.Matrix4()
_angles = Obj(flex=0, dev=0, twist=0, elbow=0)
SWIVELS = freeze_data([-1.15, -0.92, -0.72, -0.45, -0.2, 0.05, 0.3])
TURNS = freeze_data([-120, -90, -60, -30, 0, 30, 60, 90, 120])

def headInStage(figure):
    """Head frame in the frame of the pose, which is the parent of the figure."""
    figure.root.updateMatrixWorld(True)
    _head.copy(figure.head.matrixWorld)
    if figure.root.parent:
        _head.premultiply(_basis.copy(figure.root.parent.matrixWorld).invert())
    return _head

def measure(figure, surface=undefined, pose=undefined, hand=undefined):
    """Clearance of a hand once the pose is on the figure."""
    figure.applyPose(pose)
    figure.root.updateMatrixWorld(True)
    return surface.clearance(hand, _deep)

def settleOn(figure, surface, pose, hand, gap):
    """Moves a hand along `_n` until its skin is `gap` from the head."""
    h = pose.hands[hand]
    x, y, z = take(h.pos, 3)
    def left(out, *_):
        put(h.pos, 0, x + out * _n.x)
        put(h.pos, 1, y + out * _n.y)
        put(h.pos, 2, z + out * _n.z)
        return min(measure(figure, surface, pose, hand), 0.1) - gap
    # A place inside and one outside, then halve the way between them: the clearance of a whole hand has corners
    inside = 0
    outside = 0
    now = left(0)
    if now > 0:
        k = 0
        while k < 10 and now > 0:
            outside, inside, now = inside, inside - now - 0.001, left(inside - now - 0.001)
            k += 1
    else:
        k = 0
        while k < 10 and now <= 0:
            inside, outside, now = outside, outside - now + 0.001, left(outside - now + 0.001)
            k += 1
    for k in range(7):
        middle = (inside + outside) / 2
        if left(middle) > 0:
            outside = middle
        else:
            inside = middle
    return left(outside) + gap

def layHandOnHead(figure, surface, pose, hand, opts):
    """Lays a hand on the dressed head: palm to the surface, fingers along it, skin `gap` metres off. Writes position, turn,
    shape and elbow of that hand into `pose` and leaves the figure in it. Move there with a blend of two poses and
    `keepHandOffHead()` on the way.

    @param {object} figure
    @param {object} surface - Result of `createHeadSurface(figure)`
    @param {object} pose - Changed in place; its `hands[hand].pos` must be an array of its own
    @param {number} hand - 0 right, 1 left
    @param {object} spot
    @param {number} spot.phi - Degrees round the head from the face, positive to the figure's left
    @param {number} spot.y - Metres over the middle of the head
    @param {number} [spot.turn] - Where the fingers point on the surface: 0 up, 90 to the back, negative across the face
    @param {number} [spot.swivel] - Turn of the elbow. Without `turn` or `swivel` the one easiest for the wrist is sought:
      do that once while planning and pass the results on for every frame
    @param {number} [spot.reach] - How far out along the fingers the contact lies from the grip point
    @returns {{ gap: number, strain: number, turn: number, swivel: number }} `strain` is that of `wristStrain()`: above 1
      the wrist is bent further than people can, and a cuff would gape. A `gap` well above the wish means the arm does not
      reach.
    """
    phi, y, turn, swivel, reach, gap, shape = fields(opts, phi=undefined, y=undefined, turn=None, swivel=None,
        reach=0.055, gap=0.0005, shape=None)
    h = pose.hands[hand]
    side = 1 if hand else -1
    s = figure.scale
    figure.applyPose(pose)
    head = headInStage(figure)
    surface.at(phi, y, _spot, _n)
    _spot.applyMatrix4(head)
    _n.transformDirection(head)
    _u.set(0, 1, 0).transformDirection(head)
    _u.addScaledVector(_n, -_u.dot(_n)).normalize()
    _a.crossVectors(_u, _n).multiplyScalar(side)
    h.quat = [0, 0, 0, 1]
    h.hold = 1
    if shape:
        h.shape = shape
    def place(angle=undefined, elbow=undefined, *_):
        _f.copy(_u).multiplyScalar(math.cos(angle * DEG)).addScaledVector(_a, math.sin(angle * DEG)).normalize()
        _x.crossVectors(_n, _f)  # back of the hand outwards, fingers along _f
        _q.setFromRotationMatrix(_basis.makeBasis(_x, _n, _f)).toArray(h.quat)
        _p.copy(_spot).addScaledVector(_f, -reach * s).addScaledVector(_n, 0.012 * s).toArray(h.pos)
        h.swivel = elbow
    if turn is None or swivel is None:
        best = math.inf
        choice = None
        for angle in TURNS if turn is None else [turn]:
            for elbow in SWIVELS if swivel is None else [swivel]:
                place(angle, elbow)
                figure.applyPose(pose)
                st = figure.state.hands[hand]
                # An elbow far above the shoulder reads as effort, and an arm that does not reach is no rest at all
                cost = wristStrain(armAngles(figure, hand, _angles)) + 4 * max(0, div(st.elbow.y - st.shoulder.y,
                    s) - 0.10) + (st.residual / 0.004) ** 2
                if cost < best:
                    best, choice = cost, [angle, elbow]
        turn, swivel = take(choice, 2)
    place(turn, swivel)
    left = settleOn(figure, surface, pose, hand, gap)
    return Obj(gap=left, strain=wristStrain(armAngles(figure, hand, _angles)), turn=turn, swivel=swivel)

def keepHandOffHead(figure, surface, pose, hand, gap=0.002):
    """Moves a hand outward until its skin is at least `gap` metres off the dressed head; a hand further away stays where it
    is. For hands on their way to the head or past it. Returns the clearance reached.
    """
    h = pose.hands[hand]
    left = measure(figure, surface, pose, hand)
    k = 0
    while k < 12 and left < gap:
        _n.copy(_deep).normalize().transformDirection(headInStage(figure))
        for c in range(3):
            h.pos[c] += (1.05 * (gap - left) + 1e-4) * _n.getComponent(c)
        left = measure(figure, surface, pose, hand)
        k += 1
    return left

