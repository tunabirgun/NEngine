# SPDX-License-Identifier: MIT
# Translated from src/validation/sign_audit.js. Do not edit.
"""NEngine Sign Audit

  auditBrushLettering  every hand writes every letter; joined writing joins; dots and accents stand free,
                       cedillas hang on; capitals do not run into each other
  auditSignsSeen       how much of the lettering of every sign the camera sees through a loop, and what covers it

Reports are `{ ok, checked, violations: [{ code, id, message, measured, required }] }`; `checked` counts what was looked at,
and a run that looked at nothing fails (`withChecked` in `proof.js`).
"""
import math
from ..js import (Map, Obj, RangeError, Set, at, default, div, entries, fields, fixed, freeze_data, get, includes,
    irange, join, length, max_pair, min_pair, nil, rem, remove_key, sort, take, text as js_text, truthy, undefined)
from ..core import three as T
from ..characters.clothing import assertClothesDraped
from .proof import withChecked
from .audit_input import readAuditInput
from .sight import createSight
from ..library.streetscape.brush_lettering import HAND_KEYS, missingStrokes, strokeLine, strokeContours

# Letters of the Turkish alphabet with its circumflexed vowels, and those of English.
BRUSH_LETTERS = freeze_data(Obj(capitals="AÂBCÇDEFGĞHIİÎJKLMNOÖPQRSŞTUÜÛVWXYZ",
    small="aâbcçdefgğhıiîjklmnoöpqrsştuüûvwxyz", others="0123456789.,:·'!?-+/%&()₺€"))

def report(*_):
    r = Obj(ok=True, violations=[])

    def add(code=undefined, id=undefined, message=undefined, measured=undefined, required=undefined, *_):
        if measured is undefined:
            measured = None
        if required is undefined:
            required = None
        r.ok = False

        r.violations.append(Obj(code=code, id=id, message=message, measured=measured, required=required))
    r.add = add

    return r

def close(r, checked=undefined, name=undefined, *_):
    remove_key(r, "add")
    return withChecked(r, checked, Obj(name=name))

def overlap(p, q, slack=undefined):
    """Do two convex pieces overlap by more than `slack`?"""
    if slack is undefined:
        slack = 0
    for poly in [p, q]:
        for i in range(len(poly)):
            ax, ay = take(poly[i], 2)
            bx, by = take(poly[rem(i + 1, len(poly))], 2)
            l = math.hypot(bx - ax, by - ay)
            if l < 1e-9:
                continue
            nx = div(by - ay, l)
            ny = div(ax - bx, l)
            a0 = math.inf
            a1 = -math.inf
            b0 = math.inf
            b1 = -math.inf
            for x, y, *_ in p:
                d = x * nx + y * ny
                a0 = min_pair(a0, d)
                a1 = max_pair(a1, d)
            for x, y, *_ in q:
                d = x * nx + y * ny
                b0 = min_pair(b0, d)
                b1 = max_pair(b1, d)
            if a1 - slack <= b0 or b1 - slack <= a0:
                return False
    return True

def piecesOf(strokes, *_):
    return strokeContours(Obj(strokes=strokes))

def touch(a, b, slack=undefined):
    return any(any(overlap(p, q, slack) for q in b) for p in a)

def auditBrushLettering(opts=undefined):
    """hands: keys to check; letters: `{ capitals, small, others }`; draw: the function that writes a line, `strokeLine` unless a
    test plants a fault. slack: overlap that counts as contact, as a share of the capital height.
    """
    hands, letters, draw, slack = fields(opts, hands=HAND_KEYS, letters=BRUSH_LETTERS, draw=strokeLine, slack=0.004)
    r = report()
    checked = Obj(letters=0, pairs=0)
    cap = 1
    capitals, small, others = fields(letters, capitals="", small="", others="")
    def inkOf(text, hand):
        strokes = draw(text, Obj(hand=hand, cap=cap, seed=3)).strokes
        return lambda i, mark, joined=undefined, *_: piecesOf([s for s in strokes if s.i == i and (mark is undefined
            or bool(s.mark) == mark) and (joined is undefined or bool(s.joined) == joined)])
    def name(hand, text=undefined):
        return f"{js_text(hand)} \"{js_text(text)}\""
    for hand in hands:
        joined = hand == "script"
        all_ = [*(f"{js_text(capitals)}{js_text(small)}" if joined else capitals), *others]
        for ch in all_:
            checked.letters += 1
            if len(missingStrokes(hand, ch)):
                r.add("MISSING_LETTER", name(hand, ch), f"{js_text(hand)} has no \"{js_text(ch)}\"")
                continue
            ink = inkOf(ch, hand)
            body = ink(0, False)
            free = ink(0, True, False)
            tail = ink(0, True, True)
            if not length(body):
                r.add("MISSING_LETTER", name(hand, ch), f"{js_text(hand)} draws nothing for \"{js_text(ch)}\"")
                continue
            if length(free) and touch(body, free, slack):
                r.add("MARK_TOUCHES", name(hand, ch),
                    f"{js_text(hand)}: the mark of \"{js_text(ch)}\" runs into the letter")
            if length(tail) and not touch(body, tail, slack):
                r.add("LOOSE_TAIL", name(hand, ch), f"{js_text(hand)}: the tail of \"{js_text(ch)}\" hangs in the air")
        set_ = [c for c in [*(small if joined else capitals)] if not len(missingStrokes(hand, c))]
        for a in set_:
            for b in set_:
                ink = inkOf(a + b, hand)
                left = ink(0, False)
                right = ink(1, False)
                checked.pairs += 1
                if joined and not touch(left, right, slack):
                    r.add("BROKEN_JOIN", name(hand, a + b),
                        f"{js_text(hand)}: \"{js_text(a)}\" does not reach \"{js_text(b)}\"")
                if not joined and touch([*left, *ink(0, True)], [*right, *ink(1, True)], slack):
                    r.add("LETTERS_COLLIDE", name(hand, a + b),
                        f"{js_text(hand)}: \"{js_text(a)}\" runs into \"{js_text(b)}\"")
    return close(r, checked, "auditBrushLettering")

_n = T.Vector3()
_to = Obj(direction=T.Vector3(), distance=0)
# Depth of raised letters, tubes and frames of a sign, m.
OWN = 0.12

def within(o, root, *_):
    q = o
    while q:
        if q == root:
            return True
        q = q.parent
    return False

def nameOf(o):
    p = []
    q = o
    while q:
        if truthy(q.name):
            p.insert(0, q.name)
        q = q.parent
    return join(p[-2:], "/") or o.type

def makeLegacyView(view):
    if callable(get(view, "toCamera")):
        return view
    dir = T.Vector3(*view.direction).normalize() if get(view, "direction") else None
    eye = T.Vector3(*view.position) if get(view, "position") else None
    def toCamera(point, out=undefined, *_):
        if out is undefined:
            out = Obj(direction=T.Vector3(), distance=0)
        if not truthy(out.direction):
            out.direction = T.Vector3()
        if dir:
            out.direction.copy(dir)
            out.distance = 1e3
        else:
            x = point.x if get(point, "isVector3") else point[0]
            y = point.y if get(point, "isVector3") else point[1]
            z = point.z if get(point, "isVector3") else point[2]
            out.direction.set(eye.x - x, eye.y - y, eye.z - z)
            len_ = out.direction.length()
            if len_ > 1e-12:
                out.direction.divideScalar(len_)
            out.distance = len_
        return out
    return Obj(toCamera=toCamera)

def auditSignsSeen(root=undefined, opts=undefined):
    """Rays from a grid of points on the lettering to the camera, in every frame asked for. Finish the atlas first.

      view      { direction: [x, y, z] } towards the camera of a parallel view, or { position: [x, y, z] }
      camera    a three.js camera or a shot `{ target, azimuth, elevation, halfHeight }`, with `width` and `height`
      frames    frames to look at (or `start`/`end`); `evalFrame(frame)` (or `evaluate(frame)`) moves the scene there
      names     signs that must be read; without them every sign that faces the camera is judged
      min       least share of the lettering that has to be free (default 0.7)
      spare     share of the frames in which a sign may be covered (default 0)
      grid      points along and up each field; clear: how far in front of the lettering the rays start, m
      ignore    names or `(object) => true` for what may stand in front

    `signs` of the report lists per sign the mean and the lowest share, the frame of the lowest and what covers it.
    """
    view, camera, width, height, frames, start, end, evaluate, evalFrame, names, min_, spare, grid, clear, ignore = fields(opts,
        view=None, camera=None, width=None, height=None, frames=None, start=0, end=None, evaluate=None, evalFrame=None,
        names=None, min=0.7, spare=0, grid=[12, 4], clear=0.02, ignore=None)
    if not camera and not get(view, "direction") and not get(view, "position") and not callable(get(view, "toCamera")):
        raise RangeError("auditSignsSeen: camera or view (direction or position) is required")
    fn = default(evalFrame, evaluate)
    parsed = readAuditInput(Obj(root=root, camera=camera, width=width, height=height, evalFrame=fn, start=start,
        end=end, frames=([0] if nil(end) else None) if nil(frames) else frames), Obj(name="auditSignsSeen",
        needs=["root", "camera", "frames"] if camera else ["root", "frames"]))
    if length(parsed.frames) > 1 and not fn:
        raise RangeError("auditSignsSeen: evaluate is required for more than one frame")
    assertClothesDraped(root, "auditSignsSeen")
    sightView = makeLegacyView(view) if nil(parsed.view) else parsed.view
    sight = createSight(root, sightView, Obj(ignore=ignore, name="auditSignsSeen"))

    r = report()
    checked = Obj(signs=0, rays=0)
    rows = Map()
    known = Set()
    for f in parsed.frames:
        parsed.pose(f)
        sight.refresh()
        signs = []
        def fn_2(o, *_):
            s = get(o.userData.nx, "sign")
            if not nil(got := get(s, "fields")) and length(got):
                known.add(o.name)
                if not truthy(names) or includes(names, o.name):
                    signs.append([o, s])
        root.traverseVisible(fn_2)
        for o, s, *_ in signs:
            best = -1
            by = None
            def ownCheck(mesh=undefined, dist=undefined, *_, o=o):
                return dist <= OWN and within(mesh, o)
            for field in s.fields:
                a, b, c = take([T.Vector3(*q).applyMatrix4(o.matrixWorld) for q in field], 3)
                x = b.clone().sub(a)
                y = c.clone().sub(a)
                mid = a.clone().addScaledVector(x, 0.5).addScaledVector(y, 0.5)
                sightView.toCamera(mid, _to)
                _n.crossVectors(y, x).normalize()
                if o.matrixWorld.determinant() < 0:
                    _n.negate()
                if _n.dot(_to.direction) < 0.05:
                    continue  # edge on or turned away
                nx, ny = take(grid, 2)
                who = Obj()
                seen = 0
                points = []
                for j in irange(ny):
                    for i in irange(nx):
                        points.append(a.clone().addScaledVector(x, div(i + 0.5, nx)).addScaledVector(y, div(j + 0.5,
                            ny)).addScaledVector(_n, clear))
                checked.rays += len(points)
                for p in points:
                    hit = sight.hidden(p, Obj(but=ownCheck, near=1e-4))
                    if not hit:
                        seen += 1
                    else:
                        k = nameOf(hit)
                        who[k] = default(at(who, k), 0) + 1
                share = div(seen, len(points))
                if share > best:
                    best = share
                    by = who
            row = Obj(id=o.name, frames=0, sum=0, lowest=math.inf, at=None, covered=0,
                by=Obj()) if nil(got := rows.get(o.name)) else got
            if best >= 0:
                row.frames += 1
                row.sum += best
                if best < min_:
                    row.covered += 1
                if best < row.lowest:
                    row.lowest = best
                    row.at = f
                for k, n in entries(by):
                    row.by[k] = default(at(row.by, k), 0) + n
            rows.set(o.name, row)
    for id in default(names, []):
        if not known.has(id):
            r.add("UNKNOWN_SIGN", id, f"no sign with lettering is called \"{js_text(id)}\"")
    r.signs = []
    for q in rows.values():
        if not truthy(q.frames):
            if truthy(names):
                checked.signs += 1
                r.add("FACES_AWAY", q.id, f"{js_text(q.id)} never faces the camera", 0, min_)
            continue
        checked.signs += 1
        by = [k for k, *_ in sort(entries(q.by), lambda a, b: b[1] - a[1])[0:3]]
        r.signs.append(Obj(id=q.id, mean=div(q.sum, q.frames), lowest=q.lowest, at=q.at, covered=div(q.covered,
            q.frames), by=by))
        if div(q.covered, q.frames) > spare:
            r.add("COVERED", q.id,
                f"{js_text(q.id)}: only {fixed(100 * q.lowest, 0)} % of the lettering is seen in frame {js_text(q.at)}, behind {join(by, ", ") or "nothing named"}",
                q.lowest, min_)
    return close(r, checked, "auditSignsSeen")


__all__ = ["BRUSH_LETTERS", "auditBrushLettering", "auditSignsSeen"]
