# SPDX-License-Identifier: MIT
# Translated from src/validation/paving_audit.js. Do not edit.
"""NEngine Paving Audit (Pure CPU)

  auditPaving(root)     stones as long as ordered when measured on the drawn ground, repairs that differ from the paving
                        round them and have a cause, steps within the limit, stones of the right years and place, and rain
                        that finds a way out
  auditKerbs(root)      kerbstones that follow each other without gap or overlap and stand on the road at their height
  auditGullies(root)    grates that no wheel or heel falls into, level with the paving and over its opening

Reports are `{ ok, checked, violations: [{ code, id, message, measured, required }] }`. `checked` counts what was measured;
an audit that finds nothing to measure fails.
"""
import math
from ..js import (Float64Array, JsTypeError, Map, Obj, Regex, Set, Uint8Array, at as js_at, default, div, fill,
    find_with, fixed, freeze_data, from_end, get, i32, includes, index_of, irange, iround, is_integer, join, length,
    max_ as js_max_, merge, min_ as js_min_, nil, number, pairs, pop as js_pop, push as js_push, put, rem, same,
    slice_of, sort, take, text, truthy, undefined)
from ..core import three as T
from ..library.streetscape.kerbs import GRATE_OPENING_MAX
from ..library.streetscape.laying import LAYINGS
from ..library.streetscape.stones import stoneBelongs, stoneSpec

PAVING_VIOLATION_CODES = freeze_data(["NOTHING_TESTED", "STRETCHED", "SAME_AS_AROUND", "NO_CAUSE", "STEP", "STONE_ERA",
    "STONE_PLACE", "PUDDLE", "KERB_GAP", "KERB_LENGTH", "KERB_HEIGHT", "GRATE_OPENING", "GRATE_LEVEL", "GRATE_MISSED"])
# share by which the stones of a layer may cover more or less ground than they were made for
PAVING_LIMITS = freeze_data(Obj(stretch=0.025,
puddle=0.004,  # depth of water that may stay, m
puddleArea=0.03,  # of at least this area, m2
kerbGap=0.015, kerbHeight=0.004, grateLevel=0.006))

abs_ = abs
max_ = max
min_ = min
sqrt = math.sqrt

def report(*_):
    return Obj(ok=True, checked=Obj(), violations=[])

def add(r=undefined, code=undefined, id=undefined, message=undefined, measured=undefined, required=undefined, *_):
    if measured is undefined:
        measured = None
    if required is undefined:
        required = None
    r.ok = False
    r.violations.append(Obj(code=code, id=id, message=message, measured=measured, required=required))

def count(r, key, n=undefined):
    if n is undefined:
        n = 1
    r.checked[key] = default(js_at(r.checked, key), 0) + n

def finish(r=undefined, *keys):
    keys = list(keys)
    for key in keys:
        if nil(r.checked[key]):
            r.checked[key] = 0
        if js_at(r.checked, key) == 0:
            add(r, "NOTHING_TESTED", key, f"nothing to measure: {text(key)}", 0, 1)
    return r

def each(root, key=undefined, visit=undefined):
    def fn(o, *_):
        if js_at(o.userData, key):
            visit(o, o.userData[key])
    return root.traverse(fn)

def median(list_):
    return js_at(sort(list_, lambda a, b: a - b), math.floor((len(list_) - 1) / 2))

def surfaceOf(mesh):
    """Point on the drawn mesh for a place in the texture: a second way to the ground, independent of the one it was laid by."""
    src = mesh.geometry.attributes
    position, uv = src.position, src.uv
    index = mesh.geometry.index.array
    cells = Map()
    N = 96
    for t in range(0, len(index), 3):
        a, b, c = index[t], index[t + 1], index[t + 2]
        us = [uv.getX(a), uv.getX(b), uv.getX(c)]
        vs = [uv.getY(a), uv.getY(b), uv.getY(c)]
        i = math.floor(js_min_(*us) * N)
        while i <= math.floor(js_max_(*us) * N):
            j = math.floor(js_min_(*vs) * N)
            while j <= math.floor(js_max_(*vs) * N):
                key = i * 1000 + j
                if not cells.has(key):
                    cells.set(key, [])
                cells.get(key).append(t)
                j += 1
            i += 1
    def fn(u, v, out, *_):
        for t in default(cells.get(math.floor(u * N) * 1000 + math.floor(v * N)), []):
            a, b, c = index[t], index[t + 1], index[t + 2]
            x0, y0, x1, y1, x2, y2 = uv.getX(a), uv.getY(a), uv.getX(b), uv.getY(b), uv.getX(c), uv.getY(c)
            det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
            p = div((u - x0) * (y2 - y0) - (x2 - x0) * (v - y0), det)
            q = div((x1 - x0) * (v - y0) - (u - x0) * (y1 - y0), det)
            if p < -1e-6 or q < -1e-6 or p + q > 1 + 1e-6:
                continue
            w = 1 - p - q
            out.set(0, 0, 0)
            for k, s in [[a, w], [b, p], [c, q]]:
                out.add(T.Vector3().fromBufferAttribute(position, k).multiplyScalar(s))
            return out.applyMatrix4(mesh.matrixWorld)
        return None
    return fn

def measureStones(paving=undefined):
    """Every whole stone on the drawn ground: its length and width in metres, from the second moments of its picture, and the
    share `stretch` of the ground it covers against its own size.
    """
    p = paving.userData.nxPaving
    if not p:
        raise JsTypeError("measureStones: expected the result of createPaving()")
    mesh = next((o for o in paving.children if get(o, "isMesh")), undefined)
    paving.updateMatrixWorld(True)
    W, H, id, stones = p.W, p.H, p.id, p.stones
    m = [Float64Array(6) for _ in stones]
    rim = Uint8Array(len(stones))
    for j in irange(H):
        for i in irange(W):
            s = id[j * W + i]
            x, y = i + 0.5, j + 0.5
            q = m[s]
            q[0] += 1
            q[1] += x
            q[2] += y
            q[3] += x * x
            q[4] += y * y
            q[5] += x * y
            if not i or not j or i == W - 1 or j == H - 1:
                rim[s] = 1
    at = surfaceOf(mesh)
    a, b, c = T.Vector3(), T.Vector3(), T.Vector3()
    out = []
    for s, q in pairs(stones):
        n, sx, sy, sxx, syy, sxy = take(m[s], 6)
        if n < 24 or js_at(rim, s) or q.packed or not q.whole:
            continue
        cx, cy = div(sx, n), div(sy, n)
        xx, yy, xy = div(sxx, n) - cx * cx, div(syy, n) - cy * cy, div(sxy, n) - cx * cy
        root = sqrt(((xx - yy) / 2) ** 2 + xy * xy)
        turn = 0.5 * math.atan2(2 * xy, xx - yy)
        # A rectangle of length l has the second moment l^2 / 12 along itself
        def fn(item):
            l, angle = take(item, 2)
            dx, dy = math.cos(angle) * l / 2, math.sin(angle) * l / 2
            p0 = at(div(cx - dx, W), 1 - div(cy - dy, H), a)
            p1 = at(div(cx + dx, W), 1 - div(cy + dy, H), b)
            return a.distanceTo(b) if p0 and p1 else None
        sizes = [fn(v) for v in [[sqrt(12 * ((xx + yy) / 2 + root)), turn], [sqrt(12 * max_(1e-9,
            (xx + yy) / 2 - root)), turn + math.pi / 2]]]
        if includes(sizes, None):
            continue
        # How much ground one pixel covers here
        E = 4
        here = at(div(cx - E, W), 1 - div(cy - E, H), a) and at(div(cx + E, W), 1 - div(cy - E, H),
            b) and at(div(cx - E, W), 1 - div(cy + E, H), c)
        if here:
            out.append(Obj(layer=q.layer, kind=q.kind, length=sizes[0], width=sizes[1],
                stretch=div(n * b.sub(a).cross(c.sub(a)).length() / (4 * E * E), q.a)))
    return out

def standingWater(paving=undefined, opts=undefined):
    """Depth of the water that stays on a paving once the rain has run off, on a grid: it leaves by the gullies and the open sides."""
    opts = default(opts, Obj())
    step = opts.step
    if step is undefined:
        step = 0.04
    src = paving.userData.nxPaving
    x0, x1, z0, z1 = take(src.rect, 4)
    holes = src.holes
    open = src.open
    heightAt = src.heightAt
    nx, nz = iround(div(x1 - x0, step)), iround(div(z1 - z0, step))
    dx, dz = div(x1 - x0, nx), div(z1 - z0, nz)
    n = nx * nz
    h = Float64Array(n)
    level = fill(Float64Array(n), math.inf)
    heap = []  # cells by the height of the water, lowest first
    def push(k=undefined, *_):
        i = js_push(heap, k) - 1
        while i > 0:
            up = i32(i - 1) >> 1
            if js_at(level, heap[up]) <= js_at(level, heap[i]):
                break
            heap[up], heap[i] = heap[i], heap[up]
            i = up
    def pop():
        top = heap[0]
        last = js_pop(heap)
        if len(heap):
            put(heap, 0, last)
            i = 0
            while True:
                c = 2 * i + 1
                if c >= len(heap):
                    break
                if c + 1 < len(heap) and js_at(level, heap[c + 1]) < js_at(level, heap[c]):
                    c += 1
                if js_at(level, heap[i]) <= js_at(level, heap[c]):
                    break
                heap[i], heap[c] = heap[c], heap[i]
                i = c
        return top
    for j in irange(nz):
        for i in irange(nx):
            k = j * nx + i
            x, z = x0 + (i + 0.5) * dx, z0 + (j + 0.5) * dz
            h[k] = heightAt(x, z)
            drains = any(x > a and x < b and z > c and z < d for a, b, c, d, *_ in holes) or i == 0 and includes(open,
                "minX") or i == nx - 1 and includes(open, "maxX") or j == 0 and includes(open,
                "minZ") or j == nz - 1 and includes(open, "maxZ")
            if drains:
                level[k] = h[k]
                push(k)
    done = Uint8Array(n)
    while len(heap):
        k = pop()
        if js_at(done, k):
            continue
        done[k] = 1
        i, j = rem(k, nx), math.floor(div(k, nx))
        for a, b in [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]:
            if a < 0 or b < 0 or a >= nx or b >= nz:
                continue
            q = b * nx + a
            l = max_(h[q], level[k])
            if l < level[q]:
                level[q] = l
                push(q)
    deepest = 0
    wet = 0
    where = None
    for k in irange(n):
        d = level[k] - h[k]
        if d > PAVING_LIMITS.puddle:
            wet += dx * dz
        if d > deepest:
            deepest, where = d, [x0 + (rem(k, nx) + 0.5) * dx, z0 + (math.floor(div(k, nx)) + 0.5) * dz]
    return Obj(cells=n, deepest=deepest, area=wet, at=where)

def auditPaving(root=undefined, opts=undefined):
    opts = default(opts, Obj())
    limits = opts.limits
    if limits is undefined:
        limits = Obj()
    L = merge(PAVING_LIMITS, limits)
    r = report()
    def fn(o=undefined, p=undefined, *_):
        id = o.name
        # 1. Stones measured on the ground
        stones = measureStones(o)
        count(r, "stones", len(stones))
        for n, layer in pairs(p.layers):
            mine = [s for s in stones if s.layer == n]
            if len(mine) < 12 or layer.lay == "offcuts" or layer.lay == "rings":
                continue
            share = median([s.stretch for s in mine])
            if abs_(share - 1) > L.stretch:
                add(r, "STRETCHED", id,
                    f"{text(id)}: stones of {text(default(layer.cause, "the main paving"))} cover {fixed(share * 100, 1)}% of the ground they were made for",
                    share, 1)
        # 2. Repairs
        for layer in slice_of(p.layers, 1):
            count(r, "repairs")
            if not layer.cause or not layer.why:
                add(r, "NO_CAUSE", id, f"{text(id)}: a repair has no cause")
            main = p.layers[0]
            alike = length(layer.stones) == length(main.stones) and all(includes(main.stones, s) for s in layer.stones)
            turn = abs_(rem(rem(layer.angle - main.angle, math.pi / 2) + math.pi * 0.75, math.pi / 2) - math.pi / 4)
            sized = all(abs_(div(v, main.stone[k]) - 1) < 0.12 for k, v in enumerate(layer.stone))
            if alike and same(layer.lay, main.lay) and sized and turn < 0.12:
                add(r, "SAME_AS_AROUND", id,
                    f"{text(id)}: {text(layer.cause)} was closed with the same stones in the same bond and direction as the paving round it")
            if abs_(layer.level) > p.stepMax + 1e-9:
                add(r, "STEP", id,
                    f"{text(id)}: {text(layer.cause)} changes the level by {fixed(layer.level * 1000, 1)} mm",
                    abs_(layer.level), p.stepMax)
        # 3. Period and place
        for layer in p.layers:
            for key in layer.stones:
                count(r, "period")
                src = stoneBelongs(key, Obj(year=p.year, place=p.place))
                inTime, inPlace = src.inTime, src.inPlace
                if not inTime:
                    add(r, "STONE_ERA", id,
                        f"{text(id)}: {text(stoneSpec(key).label)} belongs to {text(stoneSpec(key).era[0])} to {text(default(js_at(stoneSpec(key).era, 1), "today"))}",
                        p.year, stoneSpec(key).era)
                if not inPlace:
                    add(r, "STONE_PLACE", id,
                        f"{text(id)}: {text(stoneSpec(key).label)} was used in {join(stoneSpec(key).places, ", ")}",
                        p.place, stoneSpec(key).places)
            if p.year is not None and p.year < LAYINGS[layer.lay]["from"]:
                add(r, "STONE_ERA", id,
                    f"{text(id)}: {text(layer.lay)} is known from {text(LAYINGS[layer.lay]["from"])}", p.year,
                    LAYINGS[layer.lay]["from"])
        # 4. Rain
        water = standingWater(o)
        count(r, "water", water.cells)
        if water.deepest > L.puddle and water.area > L.puddleArea:
            add(r, "PUDDLE", id,
                f"{text(id)}: {fixed(water.deepest * 1000, 0)} mm of water stay on {fixed(water.area, 2)} m2 near {", ".join([fixed(v, 2) for v in water.at])}",
                water.deepest, L.puddle)
    each(root, "nxPaving", fn)
    return finish(r, "stones", "repairs", "period", "water")

def auditKerbs(root=undefined, opts=undefined):
    opts = default(opts, Obj())
    limits = opts.limits
    if limits is undefined:
        limits = Obj()
    L = merge(PAVING_LIMITS, limits)
    r = report()
    v = T.Vector3()
    delta = T.Matrix4()
    root.updateMatrixWorld(True)
    kerbs = []
    kerbsByName = Map()
    def fn(o=undefined, k=undefined, *_):
        ancestors = []
        p = o
        while p and p != root.parent:
            if truthy(p.name):
                ancestors.append(p.name)
            p = p.parent
        entry = Obj(o=o, k=k, back=o.matrixWorld.clone().invert(), ancestors=ancestors)
        kerbs.append(entry)
        if not kerbsByName.has(o.name):
            kerbsByName.set(o.name, [])
        kerbsByName.get(o.name).append(entry)
    each(root, "nxKerb", fn)
    def matchesAncestors(ancNames, want):
        if not len(want):
            return True
        idx = index_of(ancNames, want[0])
        if idx < 0:
            return False
        for j in range(1, len(want)):
            idx = index_of(ancNames, want[j], idx + 1)
            if idx < 0:
                return False
        return True
    def ownerOfShell(peers, m, shell):
        if len(peers) <= 1:
            return peers[0]
        candidates = [e for e in peers if matchesAncestors(shell.ancestorNames, e.ancestors)]
        if not len(candidates):
            candidates = peers
        if len(candidates) == 1 or not shell.matrix:
            return candidates[0]
        best = candidates[0]
        bestScore = math.inf
        for e in candidates:
            delta.multiplyMatrices(e.back, m.matrixWorld).multiply(shell.matrix)
            el = delta.elements
            rotErr = max_(abs_(el[0] - 1), abs_(el[2]), abs_(el[8]), abs_(el[10] - 1))
            xzErr = math.hypot(el[12], el[14])
            yErr = abs_(el[13])
            score = rotErr * 100 + xzErr + yErr * 1e-3
            if score < bestScore:
                bestScore = score
                best = e
        return best
    for entry in kerbs:
        o, k, back = entry.o, entry.k, entry.back
        peers = kerbsByName.get(o.name)
        for i, s in pairs(k.stones):
            count(r, "kerbstones")
            next_ = js_at(k.stones, i + 1)
            if next_ and (next_["from"] - s.to > L.kerbGap or next_["from"] - s.to < -1e-6):
                add(r, "KERB_GAP", o.name,
                    f"{text(o.name)}: {fixed((next_["from"] - s.to) * 1000, 0)} mm between stone {text(i)} and the next",
                    next_["from"] - s.to, L.kerbGap)
            if length(s) > k.lengths[1] * 1.35 or length(s) < min_(0.2, k.lengths[0] * 0.5):
                add(r, "KERB_LENGTH", o.name, f"{text(o.name)}: stone {text(i)} is {fixed(length(s), 2)} m long",
                    length(s), k.lengths)
            for n, at in enumerate([s["from"], s.to]):
                over = s.top[n] - k.road(at)
                if abs_(over - s.over[n]) > L.kerbHeight:
                    add(r, "KERB_HEIGHT", o.name,
                        f"{text(o.name)}: stone {text(i)} stands {fixed(over * 1000, 0)} mm over the road instead of {fixed(s.over[n] * 1000, 0)}",
                        over, s.over[n])
        if length(k.stones) and (k.stones[0]["from"] > 1e-6 or k.plan - from_end(k.stones, -1).to > 1e-6):
            add(r, "KERB_GAP", o.name, f"{text(o.name)}: the kerb does not reach its end", k.plan - from_end(k.stones,
                -1).to, 0)
        # The drawn stones against the road, from the kerbstone meshes (or their merged shells) only
        drawn = Map()
        unexpected = Set()
        prefix = f"{text(o.name)}."
        def stoneNumber(meshName):
            if not isinstance(meshName, str) or not meshName.startswith(prefix):
                return -1
            rest = slice_of(meshName, len(prefix))
            return number(rest) if Regex("^\\d+$").test(rest) else -1
        def isBelow(node):
            p = node.parent
            while p:
                if p == o:
                    return True
                p = p.parent
            return False
        def fn_2(m, *_):
            if not get(m, "isMesh"):
                return
            p = get(get(m.geometry, "attributes"), "position")
            if not p:
                return
            shells = get(m.geometry.userData, "nxShells")
            to = None
            def scan(n, start, end):
                nonlocal to
                if n < 0:
                    return
                if n >= length(k.stones):
                    unexpected.add(n)
                    return
                if nil(to):
                    to = back.clone().multiply(m.matrixWorld)
                d = drawn.get(n)
                if not d:
                    d = Obj(top=-math.inf, minX=math.inf, maxX=-math.inf)
                    drawn.set(n, d)
                i = start
                while i < end:
                    v.fromBufferAttribute(p, i).applyMatrix4(to)
                    count(r, "kerb points")
                    over = v.y - k.road(v.x)
                    if over > d.top:
                        d.top = over
                    if v.x < d.minX:
                        d.minX = v.x
                    if v.x > d.maxX:
                        d.maxX = v.x
                    i += 1
            if isinstance(shells, list):
                for shell in shells:
                    if not isinstance(get(shell, "ancestorNames"), list) or not includes(shell.ancestorNames, o.name):
                        continue
                    n = stoneNumber(shell.name)
                    if n < 0 or not is_integer(shell.vertexStart) or not is_integer(shell.vertexCount) or shell.vertexCount <= 0:
                        continue
                    if length(peers) > 1 and ownerOfShell(peers, m, shell) != entry:
                        continue
                    scan(n, shell.vertexStart, min_(p.count, shell.vertexStart + shell.vertexCount))
            elif isBelow(m):
                n = stoneNumber(m.name)
                if n >= 0:
                    scan(n, 0, p.count)
        root.traverse(fn_2)
        for n in range(length(k.stones)):
            if not drawn.has(n):
                add(r, "KERB_GAP", o.name, f"{text(o.name)}: stone {n} is missing from the drawn kerb",
                    length(k.stones[n]), 0)
        for n in unexpected:
            add(r, "KERB_GAP", o.name,
                f"{text(o.name)}: unexpected drawn stone {text(n)} beyond {length(k.stones)} planned stones", n,
                length(k.stones) - 1)
        foundNums = sort([*drawn.keys()], lambda a, b: a - b)
        gapTol = L.kerbGap + 1e-4
        if len(foundNums) > 0:
            first = drawn.get(foundNums[0])
            if first.minX > gapTol:
                add(r, "KERB_GAP", o.name,
                    f"{text(o.name)}: drawn kerb starts {fixed(first.minX * 1000, 0)} mm past its start", first.minX,
                    L.kerbGap)
            i = 0
            while i + 1 < len(foundNums):
                a = foundNums[i]
                b = js_at(foundNums, i + 1)
                gap = drawn.get(b).minX - drawn.get(a).maxX
                if gap > gapTol:
                    add(r, "KERB_GAP", o.name,
                        f"{text(o.name)}: {fixed(gap * 1000, 0)} mm drawn gap between stone {text(a)} and stone {text(b)}",
                        gap, L.kerbGap)
                elif gap < -0.002:
                    add(r, "KERB_GAP", o.name,
                        f"{text(o.name)}: stone {text(a)} and stone {text(b)} overlap by {fixed(-gap * 1000, 0)} mm",
                        gap, 0)
                i += 1
            last = drawn.get(from_end(foundNums, -1))
            tail = k.plan - last.maxX
            if tail > gapTol:
                add(r, "KERB_GAP", o.name,
                    f"{text(o.name)}: drawn kerb ends {fixed(tail * 1000, 0)} mm short of its end", tail, L.kerbGap)
        for item in drawn:
            n, part = take(item, 2)
            top = part.top
            want = js_max_(*k.stones[n].over)
            if abs_(top - want) > L.kerbHeight + 0.002:
                add(r, "KERB_HEIGHT", o.name,
                    f"{text(o.name)}: stone {text(n)} is drawn {fixed(top * 1000, 0)} mm over the road instead of {fixed(want * 1000, 0)}",
                    top, want)
    return finish(r, "kerbstones", "kerb points")

def auditGullies(root=undefined, opts=undefined):
    opts = default(opts, Obj())
    limits = opts.limits
    if limits is undefined:
        limits = Obj()
    L = merge(PAVING_LIMITS, limits)
    r = report()
    root.updateMatrixWorld(True)
    pavings = []
    each(root, "nxPaving", lambda o=undefined, p=undefined, *_: js_push(pavings, Obj(obj=o, p=p,
        inv=o.matrixWorld.clone().invert())))
    idMat = T.Matrix4()
    toPaving = T.Matrix4()
    v = T.Vector3()
    vA = T.Vector3()
    def fn(o=undefined, g=undefined, *_):
        count(r, "grates")
        if g.slot > GRATE_OPENING_MAX + 1e-9:
            add(r, "GRATE_OPENING", o.name, f"{text(o.name)}: slots of {fixed(g.slot * 1000, 1)} mm", g.slot,
                GRATE_OPENING_MAX)
        if g.slotsAcross == g.travel:
            add(r, "GRATE_OPENING", o.name, f"{text(o.name)}: the slots lie along the way people pass")
        gx, gz = take(g.at, 2)
        gMat = o.parent.matrixWorld if o.parent else idMat
        wCenter = v.set(gx, g.top, gz).applyMatrix4(gMat)
        under = None
        bestDy = math.inf
        lx = gx
        lz = gz
        for entry in pavings:
            p = entry.p
            vA.copy(wCenter).applyMatrix4(entry.inv)
            if vA.x > p.rect[0] and vA.x < p.rect[1] and vA.z > p.rect[2] and vA.z < p.rect[3]:
                dy = abs_(vA.y - p.heightAt(vA.x, vA.z))
                if dy < bestDy:
                    bestDy = dy
                    under = entry
                    lx = vA.x
                    lz = vA.z
        if not under:
            add(r, "GRATE_MISSED", o.name, f"{text(o.name)} lies in no paving")
            return
        toPaving.multiplyMatrices(under.inv, gMat)
        hw = g.size[0] / 2
        hd = g.size[1] / 2
        gMinX = math.inf
        gMaxX = -math.inf
        gMinZ = math.inf
        gMaxZ = -math.inf
        for ox, oz in [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]:
            vA.set(gx + ox, g.top, gz + oz).applyMatrix4(toPaving)
            if vA.x < gMinX:
                gMinX = vA.x
            if vA.x > gMaxX:
                gMaxX = vA.x
            if vA.z < gMinZ:
                gMinZ = vA.z
            if vA.z > gMaxZ:
                gMaxZ = vA.z
        wLocal = gMaxX - gMinX
        dLocal = gMaxZ - gMinZ
        def fn(item):
            a, b, c, d = take(item, 4)
            return lx > a and lx < b and lz > c and lz < d
        hole = find_with(under.p.holes, fn)
        if not truthy(hole) or abs_(hole[1] - hole[0] - wLocal) > 0.012 or abs_(hole[3] - hole[2] - dLocal) > 0.012:
            add(r, "GRATE_MISSED", o.name, f"{text(o.name)}: the paving has no opening of its size")
            return
        # Level with the paving along its four sides, on the slope of the ground
        for ox, oz in [[-hw, 0], [hw, 0], [0, -hd], [0, hd]]:
            plane = g.top + g.slope[0] * ox + g.slope[1] * oz
            vA.set(gx + ox, plane, gz + oz).applyMatrix4(toPaving)
            off = vA.y - under.p.heightAt(vA.x, vA.z)
            if off > 0.002 or off < -L.grateLevel:
                add(r, "GRATE_LEVEL", o.name,
                    f"{text(o.name)} stands {fixed(off * 1000, 1)} mm {"over" if off > 0 else "under"} the paving at {fixed(vA.x, 2)}, {fixed(vA.z, 2)}",
                    off, L.grateLevel)
    each(root, "nxGully", fn)
    return finish(r, "grates")


__all__ = ["PAVING_VIOLATION_CODES", "PAVING_LIMITS", "measureStones", "standingWater", "auditPaving", "auditKerbs",
    "auditGullies"]
