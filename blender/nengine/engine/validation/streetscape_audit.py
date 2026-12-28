# SPDX-License-Identifier: MIT
# Translated from src/validation/streetscape_audit.js. Do not edit.
"""NEngine Streetscape Audit

  auditSignLegibility   lettering against its worn ground, WCAG contrast on the painted pixels, and its clearance
  auditMounting         every screw, bracket and span ends in something solid
  auditLineEnds         both ends of every rope, wire and cable sit on a fixing
  auditWalkableRepairs  changes in level on walking surfaces
  auditStreetEra        signs, lamps and their light sources in the scene's year
  auditClearance        solids that pass through each other, before the atlas is finished
  auditStreetscape      all of them but the last

Reports are `{ ok, checked, violations: [{ code, id, message, measured, required }] }`.
"""
import math
from ..js import (Obj, RangeError, Set, default, div, entries, fields, fixed, flat, fold, from_entries, get, includes,
    irange, is_finite, length, merge, min_pair, nil, remove_key, same, slice_of, some, take, text, truthy, undefined,
    values)
from ..core import three as T
from ..characters.clothing import assertClothesDraped
from ..library.streetscape.patches import LEVEL_CHANGE_MAX
from .lighting_audit import auditEraConsistency
from ..core.emitter_tags import collectEmitters

# Least distance from lettering to the edge of its field or to the next line, m.
SIGN_MARGIN_MIN = 0.004

# Contrast below which large lettering is hard to read: WCAG 2.1, 1.4.3, large text.
SIGN_CONTRAST_MIN = 3

def report(*_):
    r = Obj(ok=True, checked=0, violations=[])
    def add(code=undefined, id=undefined, message=undefined, measured=undefined, required=undefined, *_):
        if measured is undefined:
            measured = None
        if required is undefined:
            required = None
        r.ok = False
        r.violations.append(Obj(code=code, id=id, message=message, measured=measured, required=required))
    r.add = add
    return r

def close(r, *_):
    remove_key(r, "add")
    return r

def eachTagged(root, key, visit):
    def fn(o, *_):
        t = get(o.userData.nx, key)
        if t:
            visit(o, t)
    return root.traverse(fn)

def auditSignLegibility(root=undefined, opts=undefined):
    min_, margin = fields(opts, min=SIGN_CONTRAST_MIN, margin=SIGN_MARGIN_MIN)
    r = report()
    def fn(o=undefined, s=undefined, *_):
        if not s.text:
            return
        r.checked += 1
        if s.contrast is None:
            r.add("NOT_PAINTED", o.name, f"{text(o.name)} has no measured lettering; finish its atlas first")
        elif s.contrast < min_:
            r.add("LOW_CONTRAST", o.name, f"{text(o.name)}: lettering stands at {fixed(s.contrast, 2)}:1 on its ground",
                s.contrast, min_)
        if s.margin is not None and s.margin < margin:
            r.add("CUT_OFF", o.name,
                f"{text(o.name)}: lettering {"runs" if s.margin < 0 else "comes to"} {fixed(abs(s.margin) * 1000, 1)} mm {"over" if s.margin < 0 else "from"} the edge or the next line",
                s.margin, margin)
    eachTagged(root, "sign", fn)
    return close(r)

_e1 = T.Vector3()
_e2 = T.Vector3()
_p = T.Vector3()
_q = T.Vector3()
_s = T.Vector3()
_d = T.Vector3()

def meet(a, b=undefined, t=undefined):
    """Position 0..1 along a-b where it meets a triangle, or -1."""
    _d.subVectors(b, a)
    _e1.subVectors(t[1], t[0])
    _e2.subVectors(t[2], t[0])
    _p.crossVectors(_d, _e2)
    det = _e1.dot(_p)
    if abs(det) < 1e-12:
        return -1
    _s.subVectors(a, t[0])
    u = div(_s.dot(_p), det)
    if u < 0 or u > 1:
        return -1
    _q.crossVectors(_s, _e1)
    v = div(_d.dot(_q), det)
    if v < 0 or u + v > 1:
        return -1
    w = div(_e2.dot(_q), det)
    return w if w >= 0 and w <= 1 else -1

def trianglesOf(mesh, slack=undefined, *_):
    if slack is undefined:
        slack = 0
    g = mesh.geometry
    p = g.attributes.position
    ix = g.index
    n = ix.count if ix else p.count
    out = []
    c = T.Vector3()
    k = T.Vector3(1, 1, 1)
    if slack:
        g.computeBoundingBox()
        g.boundingBox.getCenter(c)
        z = g.boundingBox.getSize(T.Vector3())
        for a in ["x", "y", "z"]:
            k[a] = 1 - div(2 * slack, z[a]) if z[a] > 2.5 * slack else 0.4
    for i in irange(0, n, 3):
        def fn(j):
            v = T.Vector3().fromBufferAttribute(p, ix.getX(i + j) if ix else i + j)
            if slack:
                v.sub(c).multiply(k).add(c)
            return v.applyMatrix4(mesh.matrixWorld)
        t = [fn(v) for v in [0, 1, 2]]
        out.append(Obj(t=t, b=T.Box3().setFromPoints(t)))
    return out

def inside(o, root=undefined):
    q = o
    while q:
        if q == root:
            return True
        q = q.parent
    return False

def shown(o, *_):
    q = o
    while q:
        if not q.visible:
            return False
        q = q.parent
    return True

def auditMounting(root=undefined, opts=undefined):
    """`reach`: how far behind the mounting plane a wall may start, m."""
    opts = default(opts, Obj())
    reach = opts.reach
    if reach is undefined:
        reach = 0.012
    assertClothesDraped(root, "auditMounting")
    r = report()
    root.updateMatrixWorld(True)
    meshes = []
    def fn(o, *_):
        if get(o, "isMesh") and shown(o) and not o.userData.nxOpen and not get(o.material, "transparent"):
            meshes.append(Obj(o=o, b=T.Box3().setFromObject(o), soup=None))
    root.traverse(fn)
    def check(o, tag=undefined, *_):
        if not tag.mount in ("screwed", "bracket", "hung", "strung",):
            return
        r.checked += 1
        if not length(tag.mounts):
            r.add("NO_FIXING", o.name, f"{text(o.name)} is {text(tag.mount)} but no fixing reaches its mounting plane",
                0, 1)
            return
        for m in tag.mounts:
            n = T.Vector3(*m.normal).transformDirection(o.matrixWorld)
            at = T.Vector3(*m.at).applyMatrix4(o.matrixWorld)
            a = at.clone().addScaledVector(n, 0.004)
            b = at.clone().addScaledVector(n, -reach)
            ray = T.Box3().setFromPoints([a, b])
            def fn(e):
                if inside(e.o, o) or not e.b.intersectsBox(ray):
                    return False
                if nil(e.soup):
                    e.soup = trianglesOf(e.o)
                return any(q.b.intersectsBox(ray) and meet(a, b, q.t) >= 0 for q in e.soup)
            held = some(meshes, fn)
            if not held:
                r.add("FLOATING", o.name,
                    f"{text(o.name)}: no wall within {fixed(reach * 1000, 0)} mm behind the fixing at {", ".join([fixed(v, 2) for v in at.toArray()])}",
                    None, reach)
                return
    eachTagged(root, "sign", check)
    eachTagged(root, "streetlamp", check)
    return close(r)

def auditLineEnds(root=undefined, opts=undefined):
    """Ends of `line()` against the attachment points of fixings. `tolerance` in metres."""
    opts = default(opts, Obj())
    tolerance = opts.tolerance
    if tolerance is undefined:
        tolerance = 0.004
    r = report()
    held = []
    lines = []
    root.updateMatrixWorld(True)
    def fn(o, *_):
        if not shown(o):
            return
        for p in default(o.userData.nxAttach, []):
            held.append(T.Vector3(*p).applyMatrix4(o.matrixWorld))
        if o.userData.nxLine:
            lines.append(o)
    root.traverse(fn)
    for o in lines:
        for end in ["a", "b"]:
            r.checked += 1
            p = T.Vector3(*o.userData.nxLine[end]).applyMatrix4(o.matrixWorld)
            d = fold(held, lambda m, q: min_pair(m, q.distanceTo(p)), math.inf)
            if d > tolerance:
                r.add("LOOSE_END", o.name,
                    f"{text(o.name)}: end {text(end)} is {f"{fixed(d * 1000, 0)} mm from" if is_finite(d) else "without"} a fixing",
                    d, tolerance)
    return close(r)

def auditWalkableRepairs(root=undefined, opts=undefined):
    """`paths`: world rectangles `{ minX, maxX, minZ, maxZ }` where people walk; without them every repair counts."""
    max_, paths = fields(opts, max=LEVEL_CHANGE_MAX, paths=None)
    r = report()
    p = T.Vector3()
    root.updateMatrixWorld(True)
    def fn(o, *_):
        for q in default(o.userData.nxPatches, []):
            o.getWorldPosition(p)
            if truthy(paths) and not any(p.x >= a.minX and p.x <= a.maxX and p.z >= a.minZ and p.z <= a.maxZ
                    for a in paths):
                continue
            r.checked += 1
            if abs(q.heightStep) > max_:
                r.add("TRIP", o.name if truthy(o.name) else q.cause,
                    f"{text(q.cause)} in {text(q.material)} changes the level by {fixed(q.heightStep * 1000, 1)} mm",
                    abs(q.heightStep), max_)
    root.traverse(fn)
    return close(r)

def auditStreetEra(root=undefined, opts=undefined):
    """`allow`: names of objects that stand outside their period on purpose."""
    year, allow = fields(opts, year=undefined, allow=[])
    if not is_finite(year):
        raise RangeError("auditStreetEra: year is required")
    r = report()
    def check(o, t=undefined, *_):
        r.checked += 1
        from_, to = take(t.era, 2)
        if not includes(allow, o.name) and (year < from_ or to is not None and year > to + 60):
            r.add("ANACHRONISM", o.name,
                f"{text(o.name)} ({text(t.variant)}) belongs to {text(from_)} to {text(default(to, "today"))}", year,
                t.era)
    eachTagged(root, "sign", check)
    eachTagged(root, "streetlamp", check)
    for v in auditEraConsistency(collectEmitters(root), Obj(year=year, allow=allow)).violations:
        r.add("LIGHT_SOURCE_ERA", default(v.id, None), default(v.message, "a light source stands outside its years"),
            year)
    return close(r)

def auditClearance(atlas=undefined, scene=undefined, opts=undefined):
    """Pieces of an atlas that pass through the scene or through another object of the atlas. Call before
    `atlas.finish()`. Pieces shrink by `slack` first, so touching is allowed; decals lie on surfaces and
    fixings enter them, so both are left out. `ignore(mesh)` excuses scene meshes.
    """
    slack, ignore = fields(opts, slack=0.004, ignore=undefined)
    if ignore is undefined:
        ignore = lambda *_: False
    assertClothesDraped(scene, "auditClearance")
    r = report()
    def inFixing(o):
        q = o
        while q:
            if q.userData.nxFixing or not nil(q.name) and q.name.startswith("fixing."):
                return True
            q = q.parent
        return False
    def owner(o):
        q = o
        while q:
            if get(q.userData.nx, "sign") or get(q.userData.nx, "streetlamp"):
                return q
            q = q.parent
        return o.parent
    scene.updateMatrixWorld(True)
    mine = Set([b.mesh for b in atlas.bound])
    pieces = [Obj(o=m, own=owner(m), b=T.Box3().setFromObject(m), soup=None) for m in [m for m in [*mine]
        if not same(m.material, atlas.mats.decal) and m.userData.nxOpen != "sheet" and not inFixing(m)]]
    others = []
    def fn(o, *_):
        if get(o, "isMesh") and shown(o) and not mine.has(o) and not inFixing(o) and not ignore(o):
            others.append(Obj(o=o, own=owner(o), b=T.Box3().setFromObject(o), soup=None))
    scene.traverse(fn)
    def crosses(A, B):
        def fn(x):
            def fn(y):
                if not x.b.intersectsBox(y.b):
                    return False
                for i in range(3):
                    if meet(x.t[i], x.t[(i + 1) % 3], y.t) > 0 or meet(y.t[i], y.t[(i + 1) % 3], x.t) > 0:
                        return True
                return False
            return some(B, fn)
        return some(A, fn)
    seen = Set()
    for i, a in enumerate(pieces):
        r.checked += 1
        for b in [*others, *slice_of(pieces, i + 1)]:
            if a.own == b.own or not a.b.intersectsBox(b.b):
                continue
            if nil(a.soup):
                a.soup = trianglesOf(a.o, slack)
            if nil(b.soup):
                b.soup = trianglesOf(b.o, slack if mine.has(b.o) else 0)
            key = f"{text(a.own.name)}|{text(b.o.name if truthy(b.o.name) else get(b.own, "name"))}"
            if not seen.has(key) and crosses(a.soup, [q for q in b.soup if q.b.intersectsBox(a.b)]):
                seen.add(key)
                r.add("PASSES_THROUGH", a.own.name,
                    f"{text(a.own.name)} cuts into {text((b.o.name if truthy(b.o.name) else get(b.own, "name")) or "the scene")}")
    return close(r)

def auditStreetscape(root=undefined, opts=undefined):
    year, allow, paths, min_, reach = fields(opts, year=None, allow=[], paths=None, min=undefined, reach=undefined)
    assertClothesDraped(root, "auditStreetscape")
    parts = merge(Obj(legibility=auditSignLegibility(root, Obj(min=min_)), mounting=auditMounting(root,
        Obj(reach=reach)), lines=auditLineEnds(root), walking=auditWalkableRepairs(root, Obj(paths=paths))),
        Obj() if year is None else Obj(era=auditStreetEra(root, Obj(year=year, allow=allow))))
    violations = flat([p.violations for p in values(parts)])
    return Obj(ok=len(violations) == 0, violations=violations, checked=from_entries([[k, p.checked] for k,
        p in entries(parts)]))


__all__ = ["SIGN_MARGIN_MIN", "SIGN_CONTRAST_MIN", "auditSignLegibility", "auditMounting", "auditLineEnds",
    "auditWalkableRepairs", "auditStreetEra", "auditClearance", "auditStreetscape"]
