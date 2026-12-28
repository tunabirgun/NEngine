# SPDX-License-Identifier: MIT
# Translated from src/library/arch_compose.js. Do not edit.
"""NEngine Shell Composer: rooms and precincts from the architectural kit

`composeShell(K, parent, spec, opts)` reads one plain object and returns the kind of shell the
hand-built rooms return: a tagged group with a floor, walls, openings, surfaces and anchors.

## Grid

`grid: { x: [...], z: [...], storeys: [...] }` lists bay widths left to right (X), bay depths
back to front (Z) and storey heights, times `module` (default 1 m, storeys excepted). The plan
is centred on the origin; the shell floor is y = 0. Unequal bays make aisles and walks.
`cell [i, k]` is the i-th bay from the left and the k-th from the back; `node [i, k]` is a
crossing of grid lines, from `[0, 0]` at the back left to `[nx, nz]` at the front right.

## Spec

  setting   `{ era: [from, to], year, culture, style, space }`. `year` is the moment the shell
            stands for and defaults to the middle of the era. Every part must have existed in
            it; name a variant in `allow` to admit a deliberate anachronism.
  floor     options of `createFloorBay`, or a list of them with `cells: [i0, k0, i1, k1]`.
            The first entry owns `info.floorId`. `null` leaves the ground bare.
  wells     cells whose ground lies lower: `[{ cells, y, floor }]`, for gardens and courts
  walls     `{ back, left, right, front }`, each options of `createWallBay` plus `height`,
            `on` and `openings`. An opening names its `bay`, or `u` metres along the wall:
            `{ kind: 'window', bay: 1, sill: 1, w: 0.8, h: 1.6, profile: 'lancet' }`
  parts     `[{ part, id, ...place, ...options }]`, built in order. `part` is a factory name
            without `create` (`column`, `vault`, `screenBay`). One placement of
              `nodes: 'all' | [[i, k], ...]`     one part per crossing, inset by `inset`
              `cell: [i, k]`, `cells: [i0, k0, i1, k1]` or `'each'`   fitted to the bay
              `line: { axis: 'x', at: k, from, to }`   along a grid line, facing +Z; `axis: 'z'`
                                                 runs along line `at: i` and faces +X
              `at: { x, z, yaw }`                metres
            plus `y`, `storey: n`, or `on: id` to stand on an earlier part.
  base      `{ drop }`, depth of the floating plinth; `false` for none
  cutaway   `'stage'` (default) leaves out the right and front walls and asks sectioned parts
            for their stage cut; `'none'` builds everything
  walk      `[[x, z], ...]`, a clear path tagged as a walking corridor at `walkY`
  lights    extra light entries, see below

## Shell

`shell.userData.info` holds
  width, depth, height, wallT, bounds      as in the other shells
  floorId, walls { back, left, ... }       ids of the tagged floor and wall planes
  backOpenings, leftOpenings, rightOpenings, frontOpenings
      `{ id, kind, u, v, w, h, arch?, recessDepth, profile?, springY? }`: `u` along the wall
      from its middle, to the right as seen from inside, `v` the sill above the shell floor.
      A window in a wall 0.3 m or thicker is recessed to mid-depth and tagged as a ledge.
      Walls the cutaway removed still list theirs.
  grid { x, z, storeys }                   line positions and storey levels in metres
  parts [{ id, part, variant, x, y, z, yaw, width?, depth? }]
  surfaces [{ id, y, rect }]               every walkable or usable plane
  lightEntries [{ id, kind, position, direction, width, height }]
      `window`, `oculus`, `screen` or `open_side`; `direction` points into the space
  flags [{ name, x, y, z, width, depth, height }]
      boxes for `createLightFlag`, closing the sides the cutaway opened against the sun
  setting { eraStart, eraEnd, year, culture, style, space, variants }
      pass `year` to `auditLighting` or `auditEraConsistency`
  walkPath, walkY

`shell.userData.anchors` holds `openings` (id to a node on the inner wall face at the sill,
+Z into the room, where a door or window is seated), `lights` (id to a node at each light
entry), `windowLight` and `oculusLight` for the first of each, and `parts` (id to group).
`shell.userData.api` gathers part setters such as `setGlow`.
"""
import math
from ..js import (Obj, RangeError, Set, at as js_at, concat, default, div, entries, every, fields, fill, filter_with,
    flat, fold, freeze_data, from_entries, get, includes, iround, is_finite, is_integer, json_text, keys,
    length as js_length, map_with, merge, nil, omit, pairs, rem, same, set_missing, slice_of, sort, take, text, truthy,
    undefined, values, whole)
from ..validation.spatial_tags import (tagBorder, tagEnclosure, tagFurniture, tagSurface, tagWall, tagWalkCorridor)
from .architecture import BASE_DROP
from .common import uid, seat, expose, solidSpan
from .arch_kit import ARCH_KIT_CATALOG, WALL_TYPES
from .arch.variants import ARCH_KIT_VARIANTS
from .arch.rules import INTERCOLUMNIATION, TATAMI, eraIntersection, erasOverlap
from .arch.enclosure import normalizeOpenings
from .arch.parts import oneOf, seen

PI = math.pi
min_ = min
max_ = max
round = iround
cos = math.cos
sin = math.sin

SIDES = freeze_data(Obj(back=Obj(yaw=0, normal=[0, 0, 1], axis="x"), left=Obj(yaw=PI / 2, normal=[1, 0, 0], axis="z"),
    right=Obj(yaw=-PI / 2, normal=[-1, 0, 0], axis="z"), front=Obj(yaw=PI, normal=[0, 0, -1], axis="x")))
LEDGE_WALL = 0.3
SECTIONED = freeze_data(["vault", "dome", "roof", "joistCeiling", "coveredWalk", "engawa"])

# How each part takes its size from the bay, line or storey it is placed on.
def column(opts, *_):
    storey = opts.storey
    return Obj(height=storey)

def colonnade(opts=undefined, *_):
    bays, pitch, storey = opts.bays, opts.pitch, opts.storey
    return Obj(count=bays + 1, spacing=Obj(axial=pitch), height=storey)

def arcade(opts=undefined, *_):
    bays, pitch = opts.bays, opts.pitch
    return Obj(bays=bays, pitch=pitch)

def coveredWalk(opts=undefined, *_):
    bays, pitch = opts.bays, opts.pitch
    return Obj(bays=bays, pitch=pitch)

def entablature(opts=undefined, *_):
    length, pitch = opts.length, opts.pitch
    return Obj(length=length, pitch=pitch)

def balustrade(opts=undefined, *_):
    length = opts.length
    return Obj(length=length)

def beam(opts, *_):
    length = opts.length
    return Obj(length=length)

def engawa(opts=undefined, *_):
    length, width, depth = opts.length, opts.width, opts.depth
    return merge(Obj(width=default(length, width)), Obj(depth=depth) if depth else Obj())

def truss(opts=undefined, *_):
    length, width = opts.length, opts.width
    return Obj(span=default(length, width))

def wallBay(opts=undefined, *_):
    length, storey = opts.length, opts.storey
    return Obj(width=length, height=storey)

def screenBay(opts=undefined, *_):
    length, storey = opts.length, opts.storey
    return Obj(width=length, height=storey)

def dome(opts, *_):
    width, depth = opts.width, opts.depth
    return Obj(side=min_(width, depth))

def muqarnas(opts=undefined, *_):
    width = opts.width
    return Obj(width=width)
FIT = freeze_data(Obj(column=column, colonnade=colonnade, arcade=arcade, coveredWalk=coveredWalk,
    entablature=entablature, balustrade=balustrade, beam=beam, engawa=engawa, truss=truss, wallBay=wallBay,
    screenBay=screenBay, dome=dome, muqarnas=muqarnas))

def fitCell(opts=undefined, *_):
    width, depth = opts.width, opts.depth
    return Obj(width=width, depth=depth)

def cumulative(list_, centred):
    total = fold(list_, lambda s, v: s + v, 0)
    out = [-total / 2 if centred else 0]
    for v in list_:
        out.append(out[len(out) - 1] + v)
    return out

def factoryOf(part):
    name = f"create{part[0].upper()}{text(slice_of(part, 1))}"
    return oneOf(ARCH_KIT_CATALOG, name, "composeShell", f"part \"{text(part)}\" as")

def quarter(yaw):
    return rem(rem(round(yaw / (PI / 2)), 4) + 4, 4)
# Axis-aligned extent of a box after a quarter turn about its own origin.
def turnRect(opts, x, z, yaw):
    minX, maxX, minZ, maxZ = opts.minX, opts.maxX, opts.minZ, opts.maxZ
    c = cos(yaw)
    s = sin(yaw)
    xs = []
    zs = []
    for a in [minX, maxX]:
        for b in [minZ, maxZ]:
            xs.append(x + c * a + s * b)
            zs.append(z + c * b - s * a)
    return Obj(minX=min(xs, default=math.inf), maxX=max(xs, default=-math.inf), minZ=min(zs, default=math.inf),
        maxZ=max(zs, default=-math.inf))

def planGrid(spec):
    """Plan of a spec before anything is built: grid lines in metres and the overall size."""
    m = default(spec.module, 1)
    src = default(spec.grid, Obj())
    x, z, storeys = fields(src, x=[4], z=[4], storeys=[3])
    for name, list_ in [["x", x], ["z", z], ["storeys", storeys]]:
        if not isinstance(list_, list) or not len(list_) or not all(is_finite(v) and v > 0 for v in list_):
            raise RangeError(f"composeShell: grid.{text(name)} must list positive sizes")
    X = cumulative([v * m for v in x], True)
    Z = cumulative([v * m for v in z], True)
    S = cumulative(storeys, False)
    return Obj(x=X, z=Z, storeys=S, width=X[len(X) - 1] - X[0], depth=Z[len(Z) - 1] - Z[0], height=S[len(S) - 1])

def resolveSetting(setting=undefined, variants=undefined, allow=undefined):
    """Era record of a shell from its declared setting and the variants it uses. Throws when a part
    and the era never share a year, or when a part did not exist in the stated `year`.
    """
    if setting is undefined:
        setting = Obj()
    if variants is undefined:
        variants = []
    if allow is undefined:
        allow = []
    used = sort([*Set(variants)])
    rows = [ARCH_KIT_VARIANTS[id] for id in [id for id in used if not includes(allow, id)]]
    common = eraIntersection([[r.eraStart, r.eraEnd] for r in rows])
    era = default(setting.era, common)
    if not truthy(era):
        raise RangeError(f"resolveSetting: the parts never coexisted ({"; ".join([f"{text(r.id)} {text(r.eraStart)} to {text(default(r.eraEnd, "now"))}" for r in rows])})")
    end = default(js_at(era, 1), 2030)
    mid = eraIntersection([era, common]) if common and erasOverlap(era, common) else era
    year = round((max_(mid[0], -9000) + default(js_at(mid, 1), end)) / 2) if nil(setting.year) else setting.year
    clash = [r for r in rows if not erasOverlap([r.eraStart, r.eraEnd], era) or year < r.eraStart
        or r.eraEnd is not None and year > r.eraEnd]
    if len(clash):
        raise RangeError(f"resolveSetting: {", ".join([f"{text(r.id)} ({text(r.eraStart)} to {text(default(r.eraEnd, "now"))})" for r in clash])} cannot stand in {text(year)}")
    if year < era[0] or year > end:
        raise RangeError(f"resolveSetting: year {text(year)} lies outside the era {text(era[0])} to {text(default(js_at(era, 1), "now"))}")
    return freeze_data(Obj(eraStart=era[0], eraEnd=default(js_at(era, 1), None), year=year,
        culture=freeze_data(concat([], default(setting.culture, "generic"))), style=default(setting.style, "generic"),
        space=default(setting.space, "indoor"), variants=freeze_data(used)))

def auditShellEra(shell):
    """Parts under a shell that do not belong to its year, as `{ ok, violations }`."""
    src = shell.userData.info
    setting, allow = fields(src, setting=undefined, allow=[])
    violations = []
    def fn(o, *_):
        own = get(o.userData.info, "variant")
        if not own or includes(allow, own):
            return
        row = js_at(ARCH_KIT_VARIANTS, own)
        if not row:
            return
        if setting.year >= row.eraStart and (row.eraEnd is None or setting.year <= row.eraEnd):
            return
        violations.append(Obj(code="ERA_MISMATCH", id=o.name, variant=own, year=setting.year, years=[row.eraStart,
            row.eraEnd],
            message=f"{text(o.name)}: {text(row.label)} ({text(row.eraStart)} to {text(default(row.eraEnd, "now"))}) cannot stand in {text(setting.year)}",
            suggestedFix=Obj(action="replacePart", id=o.name)))
    shell.traverse(fn)
    return Obj(ok=len(violations) == 0, violations=violations)

def composeShell(K, parent, spec, opts=undefined):
    """Builds the shell described by `spec`. See the module header for both formats."""
    if opts is undefined:
        opts = Obj()
    grid = planGrid(spec)
    W, D = grid.width, grid.depth
    x0 = grid.x[0]
    x1 = grid.x[js_length(grid.x) - 1]
    z0 = grid.z[0]
    z1 = grid.z[js_length(grid.z) - 1]
    name = uid(default(spec.prefix, "Shell"), spec.name if nil(opts.name) else opts.name)
    cutaway = default(spec.cutaway if nil(opts.cutaway) else opts.cutaway, "stage")
    if cutaway != "stage" and cutaway != "none":
        raise RangeError("composeShell: cutaway must be 'stage' or 'none'")
    g = seat(K.anchor(parent, name), opts)
    m = K.m
    variants = []
    surfaces = []
    solids = []
    parts = []
    lightEntries = []
    pockets = []
    openAnchors = Obj()
    lightAnchors = Obj()
    partGroups = Obj()
    setters = Obj()
    tops = Obj()
    def cellRect(item):
        i0, k0, i1, k1 = take(item, 4)
        if i1 is undefined:
            i1 = i0
        if k1 is undefined:
            k1 = k0
        if not every([i0, k0, i1, k1],
                is_integer) or i0 < 0 or k0 < 0 or i1 >= js_length(grid.x) - 1 or k1 >= js_length(grid.z) - 1 or i1 < i0 or k1 < k0:
            raise RangeError(f"composeShell: cells [{text([i0, k0, i1, k1])}] leave the grid")
        return Obj(minX=grid.x[i0], maxX=grid.x[i1 + 1], minZ=grid.z[k0], maxZ=grid.z[k1 + 1])
    def surface(id, y=undefined, rect=undefined, edges=undefined, type_="floor"):
        tagSurface(g, Obj(id=id, type=type_, topY=y, rect=rect, edges=edges))
        surfaces.append(Obj(id=id, y=y, rect=rect, type=type_))
        return id

    # ── Ground: a floating plinth, the floor finishes on it, and any lower wells ──
    drop = 0 if spec.base is False else default(get(spec.base, "drop"), BASE_DROP)
    wells = default(spec.wells, [])
    low = min([0, *[w.y for w in wells]])
    if drop and low < 0 and drop < -low + 0.1:
        raise RangeError("composeShell: base.drop must reach at least 0.1 m under the lowest well")
    def fn(item):
        _, w = take(item, 2)
        return w
    walls = from_entries(filter_with(entries(default(spec.walls, Obj())), fn))
    for side in keys(walls):
        oneOf(SIDES, side, "composeShell", "wall")
    def built(side):
        return bool(walls[side]) and (cutaway == "none" or side == "back" or side == "left")
    def thick(side, *_):
        return (WALL_TYPES[default(walls[side].type, "ashlar")].thickness if nil(walls[side].thickness)
            else walls[side].thickness) if built(side) else 0
    bx0 = x0 - thick("left")
    bx1 = x1 + thick("right")
    bz0 = z0 - thick("back")
    bz1 = z1 + thick("front")
    floors = spec.floor if isinstance(spec.floor, list) else [] if spec.floor is None else [Obj(type="flagstone")
        if nil(spec.floor) else spec.floor]
    if drop:
        cx = (bx0 + bx1) / 2
        cz = (bz0 + bz1) / 2
        w = bx1 - bx0
        d = bz1 - bz0
        top = low - 0.06 if low < 0 else -0.1
        K.boxOn(g, m.plinthSlab, cx, -drop, cz, w - 0.036, 0.018, d - 0.036).name = f"{text(name)}.baseLip"
        K.boxOn(g, m.plinthSlab, cx, -drop + 0.018, cz, w, top + drop - 0.018, d).name = f"{text(name)}.baseBody"
        K.boxOn(g, m.plinthTrim, cx, -drop + 0.024, cz, w + 0.004, 0.006, d + 0.004).name = f"{text(name)}.baseTrim"
    def grow(r, *_):
        return Obj(minX=bx0 if r.minX <= x0 + 1e-6 else r.minX, maxX=bx1 if r.maxX >= x1 - 1e-6 else r.maxX,
            minZ=bz0 if r.minZ <= z0 + 1e-6 else r.minZ, maxZ=bz1 if r.maxZ >= z1 - 1e-6 else r.maxZ)
    def lay(entry=undefined, y=undefined, id=undefined, *_):
        cells = entry.cells
        if cells is undefined:
            cells = [0, 0, js_length(grid.x) - 2, js_length(grid.z) - 2]
        o = omit(entry, "cells")
        r = cellRect(cells)
        f = ARCH_KIT_CATALOG.createFloorBay(K, g, merge(o, width=r.maxX - r.minX, depth=r.maxZ - r.minZ,
            x=(r.minX + r.maxX) / 2, z=(r.minZ + r.maxZ) / 2, y=y, name=f"{text(name)}.{text(id)}"))
        variants.append(f.userData.info.variant)
        t = f.userData.info.thickness
        e = grow(r)
        bottom = low - 0.06 if y == 0 and low < 0 else y - (0.1 if y == 0 else 0.06)
        if y - t - bottom > 0.002:
            K.boxOn(g, m.plinthSlab, (e.minX + e.maxX) / 2, bottom, (e.minZ + e.maxZ) / 2, e.maxX - e.minX,
                y - t - bottom, e.maxZ - e.minZ).name = f"{text(name)}.{text(id)}.bed"
        # Under a wall the finish gives way to a plain margin.
        if e.minX < r.minX or e.maxX > r.maxX or e.minZ < r.minZ or e.maxZ > r.maxZ:
            plan = [[e.minX, e.minZ], [e.maxX, e.minZ], [e.maxX, e.maxZ], [e.minX, e.maxZ]]
            out = [[max_(e.minX, r.minX), e.minZ, max_(0, r.minZ - e.minZ), "z"], [e.minX, e.minZ, max_(0,
                r.minX - e.minX), "x"], [r.maxX, e.minZ, max_(0, e.maxX - r.maxX), "x"], [max_(e.minX, r.minX), r.maxZ,
                max_(0, e.maxZ - r.maxZ), "z"]]
            for px, pz, size, axis in out:
                if size < 1e-6 or len(plan) != 4:
                    continue
                w = r.maxX - r.minX if axis == "z" else size
                d = size if axis == "z" else e.maxZ - e.minZ
                K.boxOn(g, m.plinthSlab, px + w / 2, y - t, pz + d / 2, w, t,
                    d).name = f"{text(name)}.{text(id)}.margin"
        def side(at, wall=undefined, *_):
            return "wall_backed" if at and built(wall) else "free"
        sid = surface(f"{text(name)}.{text(id)}", y, r, Obj(minZ=side(r.minZ <= z0 + 1e-6, "back"),
            minX=side(r.minX <= x0 + 1e-6, "left"), maxZ=side(r.maxZ >= z1 - 1e-6, "front"),
            maxX=side(r.maxX >= x1 - 1e-6, "right")))
        parts.append(Obj(id=id, part="floorBay", variant=f.userData.info.variant, x=(r.minX + r.maxX) / 2, y=y,
            z=(r.minZ + r.maxZ) / 2, yaw=0, width=r.maxX - r.minX, depth=r.maxZ - r.minZ))
        partGroups[id] = f
        return sid
    floorId = surface(f"{text(name)}.floor", 0, cellRect([0, 0, js_length(grid.x) - 2,
        js_length(grid.z) - 2])) if nil(got := js_at([lay(f, 0, f"floor.{text(i)}" if i else "floor") for i,
        f in enumerate(floors)], 0)) else got
    for i, w in pairs(wells):
        lay(merge(Obj(type="earth"), default(w.floor, Obj()), cells=w.cells), w.y, f"well.{text(i)}")

    # ── Parts ──
    def levelOf(e):
        if e.on is not undefined:
            return oneOf(tops, e.on, "composeShell", "support") + default(e.y, 0)
        return (grid.storeys[e.storey] if e.storey else 0) + default(e.y, 0)
    def occupy(id, info, part, x, y, z, yaw):
        def put(r=undefined, y0=undefined, y1=undefined, tag=undefined):
            q = turnRect(r, x, z, yaw)
            solids.append(solidSpan(f"{text(id)}.{text(tag)}", q.minX, q.maxX, y0, y1, q.minZ, q.maxZ))
        top = y + default(info.height if nil(info.springY) else info.springY, 2)
        if part == "column":
            h = info.footprint / 2
            put(Obj(minX=-h, maxX=h, minZ=-h, maxZ=h), y, y + info.height, "shaft")
        if truthy(info.positions):
            h = default(info.footprint, 0.3) / 2
            zs = max_(h, info.depth / 2) if part == "arcade" else h
            lift = info.topY if info.topY and part == "portico" else 0
            zc = info.depth / 2 if part == "coveredWalk" else 0
            for i, (a, b, *_) in pairs(info.positions):
                put(Obj(minX=a - h, maxX=a + h, minZ=b + zc - zs, maxZ=b + zc + zs), y + lift, top,
                    f"support.{text(i)}")
        if info.dwarf:
            put(Obj(minX=-info.width / 2, maxX=info.width / 2, minZ=info.depth / 2 - 0.2, maxZ=info.depth / 2 + 0.2), y,
                y + info.dwarf, "dwarf")
        if part == "balustrade":
            put(Obj(minX=-js_length(info) / 2, maxX=whole(js_length(info) / 2), minZ=-0.08, maxZ=0.08), y,
                y + info.height, "rail")
    def enter(id, kind, position=undefined, direction=undefined, w=undefined, h=undefined, node=undefined):
        lightEntries.append(Obj(id=id, kind=kind, position=[round(v * 1e6) / 1e6 for v in position],
            direction=direction, width=w, height=h))
        lightAnchors[id] = K.anchor(g, f"{text(id)}.light", *position) if nil(node) else node
    def place(entry=undefined, id=undefined, box=undefined, *_):
        part = entry.part
        nodes = entry.nodes
        cell = entry.cell
        cells = entry.cells
        line = entry.line
        at = entry.at
        _y = entry.y
        on = entry.on
        storey = entry.storey
        inset = entry.inset
        tag = entry.tag
        o = omit(entry, "part", "nodes", "cell", "cells", "line", "at", "y", "on", "storey", "inset", "tag")
        make = factoryOf(part)
        y = levelOf(entry)
        fitted = default(js_at(FIT, part), fitCell)(merge(box, storey=(grid.height if nil(got := js_at(grid.storeys,
            default(storey, 0) + 1)) else got) - (grid.storeys[default(storey, 0)] if on is undefined else y)))
        def fn_2(item):
            k, v = take(item, 2)
            return v is not undefined and js_at(o, k) is undefined and not (k == "height"
                and o.diameter is not undefined and part != "screenBay" and part != "wallBay")
        own = from_entries(filter_with(entries(fitted), fn_2))
        section = Obj(section="stage") if includes(SECTIONED,
            part) and o.section is undefined and cutaway == "stage" else Obj()
        if o.section is not undefined:
            seen(o.section, "composeShell")
        yaw = box.yaw + default(o.yaw, 0)
        obj = make(K, g, merge(own, section, o, name=f"{text(name)}.{text(id)}", x=box.x, y=y, z=box.z, yaw=yaw))
        info = obj.userData.info
        def fn_3(c, *_):
            if get(c.userData.info, "variant"):
                variants.append(c.userData.info.variant)
        obj.traverse(fn_3)
        parts.append(merge(Obj(id=id, part=part, variant=info.variant, x=box.x, y=y, z=box.z, yaw=yaw),
            Obj(width=info.width) if info.width else Obj(), Obj(depth=info.depth) if info.depth else Obj()))
        partGroups[id] = obj
        tops[id] = y + default(info.height if nil(info.topY) else info.topY, 0)
        occupy(id, info, part, box.x, y, box.z, yaw)
        for i, t in pairs(default(info.treads, [])):
            surface(f"{text(name)}.{text(id)}.{text(i)}", y + t.y, turnRect(t, box.x, box.z, yaw))
        for k, fn in entries(default(obj.userData.api, Obj())):
            set_missing(setters, k, lambda: []).append(fn)
        if get(obj.userData.anchors, "oculus"):
            enter(f"{text(name)}.{text(id)}.oculus", "oculus", [box.x, y + info.oculusY, box.z], [0, -1, 0],
                2 * info.oculusRadius, 2 * info.oculusRadius)
        if (part == "wallBay" or part == "screenBay") and info.thickness > 0:
            partition(id, info, box, y, yaw)
        return obj
    # A wall or screen inside the plan stops figures and props except at its passages.
    def partition(id, info, box, y, yaw=undefined):
        n = [sin(yaw), cos(yaw)]
        u = [cos(yaw), -sin(yaw)]
        c = [box.x - n[0] * info.thickness / 2, box.z - n[1] * info.thickness / 2]
        h = info.width / 2
        tagBorder(g, Obj(id=f"{text(name)}.{text(id)}", kind="segment", a=[c[0] - u[0] * h, c[1] - u[1] * h],
            b=[c[0] + u[0] * h, c[1] + u[1] * h], thickness=info.thickness, yMin=y, yMax=y + info.height,
            openings=[merge(q, u=q.u + h, v=q.v + y) for q in [q for q in info.openings if q.kind == "doorway"]]))
        for q in info.openings:
            seatOpening(q, [box.x + u[0] * q.u, y + q.v, box.z + u[1] * q.u], [n[0], 0, n[1]], yaw, info.thickness)
    def seatOpening(q, p, n, yaw, t):
        node = K.anchor(g, f"{text(q.id)}.seat", *p)
        node.rotation.y = yaw
        openAnchors[q.id] = node
        if q.kind == "window":
            enter(q.id, "screen" if q.translucent else "window", [p[0] - n[0] * (t + 0.35), p[1] + q.h * 0.55,
                p[2] - n[2] * (t + 0.35)], n, q.w, q.h)
    for n, entry in pairs(default(spec.parts, [])):
        if not entry.part:
            raise RangeError(f"composeShell: parts[{text(n)}] has no part")
        id = f"{text(entry.part)}.{text(n)}" if nil(entry.id) else entry.id
        if truthy(entry.nodes):
            all_ = flat([[[i, k] for k, __ in enumerate(grid.z)] for i, _ in enumerate(grid.x)])
            list_ = all_ if entry.nodes == "all" else entry.nodes
            e = default(entry.inset, 0)
            for q, (i, k, *_) in pairs(list_):
                if js_at(grid.x, i) is undefined or js_at(grid.z, k) is undefined:
                    raise RangeError(f"composeShell: node [{text(i)}, {text(k)}] leaves the grid")
                def pull(v, a, b):
                    return v + e if v <= a + 1e-6 else v - e if v >= b - 1e-6 else v
                place(entry, f"{text(id)}.{text(q)}" if len(list_) > 1 else id, Obj(x=pull(grid.x[i], x0, x1),
                    z=pull(grid.z[k], z0, z1), yaw=0))
                tops[id] = tops[f"{text(id)}.{text(q)}" if len(list_) > 1 else id]
        elif entry.line:
            src = entry.line
            axis = src.axis
            index = src.at
            from_ = src["from"]
            if from_ is undefined:
                from_ = 0
            to = src.to
            if to is undefined:
                to = js_length(grid.x if axis == "x" else grid.z) - 1
            offset = src.offset
            if offset is undefined:
                offset = 0
            run = grid.x if axis == "x" else grid.z
            cross = grid.z if axis == "x" else grid.x
            if js_at(run, from_) is undefined or js_at(run, to) is undefined or js_at(cross,
                    index) is undefined or to <= from_:
                raise RangeError(f"composeShell: line {text(json_text(entry.line))} leaves the grid")
            length = run[to] - run[from_]
            mid = (run[from_] + run[to]) / 2
            pos = Obj(x=mid, z=cross[index] + offset, yaw=0) if axis == "x" else Obj(x=cross[index] + offset, z=mid,
                yaw=PI / 2)
            place(entry, id, merge(pos, length=length, bays=to - from_, pitch=div(length, to - from_)))
        elif entry.cell or truthy(entry.cells):
            list_ = flat([[[i, k] for k, __ in enumerate(slice_of(grid.z, 1))] for i, _ in enumerate(slice_of(grid.x,
                1))]) if entry.cell == "each" or entry.cells == "each" else [entry.cell if nil(entry.cells)
                else entry.cells]
            e_2 = default(entry.inset, 0)
            for q, c in enumerate(list_):
                r = cellRect(c)
                a0, a1, b0, b1 = r.minX + e_2 if r.minX <= x0 + 1e-6 else r.minX, r.maxX - e_2 if r.maxX >= x1 - 1e-6 else r.maxX, r.minZ + e_2 if r.minZ <= z0 + 1e-6 else r.minZ, r.maxZ - e_2 if r.maxZ >= z1 - 1e-6 else r.maxZ
                place(entry, f"{text(id)}.{text(q)}" if len(list_) > 1 else id, Obj(x=(a0 + a1) / 2, z=(b0 + b1) / 2,
                    yaw=0, width=a1 - a0, depth=b1 - b0))
        else:
            place(entry, id, Obj(x=default(get(entry.at, "x"), 0), z=default(get(entry.at, "z"), 0),
                yaw=default(get(entry.at, "yaw"), 0)))

    # ── Walls ──
    openings = Obj(back=[], left=[], right=[], front=[])
    wallIds = Obj()
    wallTop = 0
    for side_2, w in entries(walls):
        src_2 = js_at(SIDES, side_2)
        yaw, normal, axis = src_2.yaw, src_2.normal, src_2.axis
        list_ = w.openings
        if list_ is undefined:
            list_ = []
        on = w.on
        cap = w.cap
        if cap is undefined:
            cap = True
        o = omit(w, "openings", "on", "cap")
        run_2 = grid.x if axis == "x" else grid.z
        length = W if axis == "x" else D
        y = default(w.y, 0) if on is undefined else oneOf(tops, on, "composeShell", "support")
        type_ = default(w.type, "ashlar")
        t = oneOf(WALL_TYPES, type_, "composeShell", "wall type").thickness if nil(w.thickness) else w.thickness
        height_2 = grid.height - y if nil(w.height) else w.height
        # Bays count from the back or the left; `u` always runs to the right as seen from inside.
        sense = 1 if side_2 == "back" or side_2 == "right" else -1
        def fn_2(opts, i):
            bay = opts.bay
            sill = opts.sill
            q = omit(opts, "bay", "sill")
            if bay is undefined and q.u is undefined:
                raise RangeError(f"composeShell: {text(side_2)} opening {text(i)} needs a bay or u")
            if bay is not undefined and js_at(run_2, bay + 1) is undefined:
                raise RangeError(f"composeShell: {text(side_2)} opening {text(i)} names bay {text(bay)}, which does not exist")
            u = q.u if bay is undefined else sense * (run_2[bay] + run_2[bay + 1]) / 2 + default(q.u, 0)
            v = default(default(q.v, sill), 0)
            # In a thick wall the sash sits at mid-depth, which leaves a usable ledge on the room side.
            reveal = Obj(recessDepth=t / 2) if default(q.kind,
                "window") == "window" and v > 0.3 and t >= LEDGE_WALL else Obj()
            return merge(reveal, q, u=u, v=v, id=f"{text(name)}.{text(q.id)}" if truthy(q.id)
                else f"{text(name)}.{text(side_2)}.{text(i)}")
        raw = map_with(list_, fn_2)
        local_2 = normalizeOpenings(raw, f"{text(name)}.{text(side_2)}", t)
        def shift(q=undefined, *_, y=y):
            return merge(q, Obj(v=q.v + y), Obj(springY=q.springY + y) if q.springY is not undefined else Obj())
        openings[side_2] = [shift(v) for v in local_2]
        if not built(side_2):
            continue
        at = js_at(Obj(back=[0, z0], front=[0, z1], left=[x0, 0], right=[x1, 0]), side_2)
        obj = ARCH_KIT_CATALOG.createWallBay(K, g, merge(o, type=type_, width=length, height=height_2, thickness=t,
            openings=local_2, x=at[0], y=y, z=at[1], yaw=yaw, name=f"{text(name)}.{text(side_2)}Wall"))
        variants.append(obj.userData.info.variant)
        partGroups[f"{text(side_2)}Wall"] = obj
        parts.append(Obj(id=f"{text(side_2)}Wall", part="wallBay", variant=obj.userData.info.variant, x=at[0], y=y,
            z=at[1], yaw=yaw, width=length, depth=t))
        wallTop = max_(wallTop, y + height_2)
        corner = thick("left") if side_2 == "back" else 0
        wallIds[side_2] = tagWall(g, Obj(id=f"{text(name)}.{text(side_2)}Wall", point=[at[0], 0, at[1]], normal=normal,
            mode="slab", thickness=t, uMin=-length / 2 - corner, uMax=length / 2, yMin=min_(0, y), yMax=y + height_2,
            openings=js_at(openings, side_2))).id
        nx = normal[0]
        nz = normal[2]
        ux = normal[2]
        uz = -normal[0]
        for q in js_at(openings, side_2):
            p = [at[0] + ux * q.u, q.v, at[1] + uz * q.u]
            seatOpening(q, p, normal, yaw, t)
            deep = q.recessDepth or 0 if q.kind == "window" else max_(t, q.recessDepth or 0)
            r = turnRect(Obj(minX=-q.w / 2, maxX=q.w / 2, minZ=-deep, maxZ=0), p[0], p[2], yaw)
            if deep > 0:
                pockets.append(merge(Obj(id=q.id, rect=r, minY=q.v, maxY=q.v + q.h),
                    Obj(arch=Obj(axis="x" if axis == "x" else "z", center=p[0] if axis == "x" else p[2],
                    radius=q.archRadius, springY=q.springY)) if truthy(q.arch) else Obj()))
            if q.kind == "niche" or q.kind == "window" and deep > 0:
                free = "maxZ" if quarter(yaw) == 0 else "maxX" if quarter(yaw) == 1 else "minZ" if quarter(yaw) == 2 else "minX"
                rear = Obj(maxZ="minZ", maxX="minX", minZ="maxZ", minX="maxX")[free]
                edges = Obj({"minX": "bounded", "maxX": "bounded", "minZ": "bounded", "maxZ": "bounded",
                    text(free): "free", text(rear): "wall_backed" if q.kind == "niche" else "bounded"})
                surface(q.id, q.v, r, edges, "ledge")
        if y > 0:
            # A wall that starts on a platform still needs its footing down to the ground.
            n0 = -nx * t / 2
            n1 = -nz * t / 2
            long = length - 0.002
            K.boxOn(g, next((o2 for o2 in obj.children if get(o2, "isMesh")), undefined).material, at[0] + n0, 0,
                at[1] + n1, long if axis == "x" else t, y, t if axis == "x"
                else long).name = f"{text(name)}.{text(side_2)}Footing"
        if side_2 == "back" and thick("left"):
            # Close the corner where the two walls meet outside the plan.
            c = thick("left")
            K.boxOn(g, next((o2 for o2 in obj.children if get(o2, "isMesh")), undefined).material, x0 - c / 2, 0,
                z0 - t / 2, c, y + height_2, t).name = f"{text(name)}.corner"
        if cap:
            e_2 = 0.004
            capY = y + height_2
            len_ = length + (thick("left") if side_2 == "back" else 0)
            mid = -thick("left") / 2 if side_2 == "back" else 0
            cx = at[0] + ux * mid - nx * t / 2
            cz = at[1] + uz * mid - nz * t / 2
            K.boxOn(g, m.suit, cx, capY, cz, len_ + e_2 if axis == "x" else t + e_2, 0.02,
                t + e_2 if axis == "x" else len_ + e_2).name = f"{text(name)}.{text(side_2)}Cap"
            end = [x1 + 0.008, z0 - t / 2, 0.016, t + e_2] if side_2 == "back" else [x0 - t / 2, z1 + 0.008, t + e_2,
                0.016] if side_2 == "left" else None
            if truthy(end) and cutaway == "stage":
                K.boxOn(g, m.suit, end[0], 0, end[1], end[2], y + height_2,
                    end[3]).name = f"{text(name)}.{text(side_2)}Cut"

    # ── Tags, light entries and the era ──
    outdoor = get(spec.setting, "space") == "outdoor"
    height = max(grid.height, wallTop, *values(tops), 0)
    tagEnclosure(g, Obj(id=f"{text(name)}.enclosure", scope="room", rect=Obj(minX=x0, maxX=x1, minZ=z0, maxZ=z1),
        edges=from_entries([[edge, "solid" if built(side) else "open"] for edge, side in [["minZ", "back"], ["maxX",
        "right"], ["maxZ", "front"], ["minX", "left"]]]), minY=low, maxY=None if outdoor else height, pockets=pockets))
    if len(solids):
        tagFurniture(g, Obj(id=f"{text(name)}.structure", kind="structure", corridorExempt=False, grounded=False,
            solids=solids))
    for side, q in [["left", [x0, 0]], ["right", [x1, 0]], ["front", [0, z1]], ["back", [0, z0]]]:
        if js_at(walls, side):
            continue
        n = SIDES[side].normal
        enter(f"{text(name)}.{text(side)}Side", "open_side", [q[0] - n[0] * 0.5, height * 0.6, q[1] - n[2] * 0.5], n,
            W if js_at(n, 2) else D, height)
    for i, e_2 in pairs(default(spec.lights, [])):
        enter(f"{text(name)}.{text(f"light.{text(i)}" if nil(e_2.id) else e_2.id)}", default(e_2.kind, "window"),
            e_2.position, e_2.direction, e_2.width, e_2.height)
    if spec.walk:
        tagWalkCorridor(g, Obj(id=f"{text(name)}.walk", path=spec.walk, floorY=default(spec.walkY, 0)))

    flags = []
    if cutaway == "stage" and not outdoor:
        y0 = low
        h = height - low
        flags.append(Obj(name=f"{text(name)}.flagTop", x=(bx0 + bx1) / 2, y=height + 0.1, z=(bz0 + bz1) / 2,
            width=bx1 - bx0 + 0.5, depth=bz1 - bz0 + 0.5, height=0.05))
        if truthy(walls.right):
            flags.append(Obj(name=f"{text(name)}.flagRight", x=bx1 + 0.06, y=y0, z=(bz0 + bz1) / 2, width=0.05,
                depth=bz1 - bz0 + 0.2, height=h))
        if truthy(walls.front):
            flags.append(Obj(name=f"{text(name)}.flagFront", x=(bx0 + bx1) / 2, y=y0, z=bz1 + 0.06,
                width=bx1 - bx0 + 0.2, depth=0.05, height=h))
    allow = default(spec.allow, [])
    setting = resolveSetting(spec.setting, variants, allow)
    g.updateMatrixWorld(True)
    box = K.T.Box3()
    inverse = K.T.Matrix4().copy(g.matrixWorld).invert()
    part = K.T.Box3()
    local = K.T.Matrix4()
    def fn_3(o, *_):
        if not get(o, "isMesh"):
            return
        if not o.geometry.boundingBox:
            o.geometry.computeBoundingBox()
        box.union(part.copy(o.geometry.boundingBox).applyMatrix4(local.multiplyMatrices(inverse, o.matrixWorld)))
    g.traverse(fn_3)
    def first(kind):
        return next((e for e in lightEntries if same(e.kind, kind)), undefined)
    def fn_4(item):
        k, list_ = take(item, 2)
        def fn(*args):
            args = list(args)
            for fn in list_:
                fn(*args)
        return [k, fn]
    api = from_entries([fn_4(v) for v in entries(setters)])
    def pickLight(*kinds):
        kinds = list(kinds)
        for k in kinds:
            e = first(k)
            if e:
                return lightAnchors[e.id]
        return None
    return expose(g, api, Obj(openings=openAnchors, lights=lightAnchors, parts=partGroups,
        windowLight=pickLight("window", "screen", "open_side"), oculusLight=pickLight("oculus")), Obj(width=W, depth=D,
        height=height, wallT=max_(thick("back"), thick("left")), floorId=floorId, walls=wallIds,
        backOpenings=openings.back, leftOpenings=openings.left, rightOpenings=openings.right,
        frontOpenings=openings.front, grid=Obj(x=grid.x, z=grid.z, storeys=grid.storeys), parts=parts,
        surfaces=surfaces, lightEntries=lightEntries, flags=flags, setting=setting, allow=allow, cutaway=cutaway,
        walkPath=default(spec.walk, None), walkY=default(spec.walkY, 0), bounds=[box.min.x, box.min.y, box.min.z,
        box.max.x, box.max.y, box.max.z]))

# ── Worked examples ──────────────────────────────────────────────────────────
def doricStoaSpec(opts=undefined):
    """Doric stoa bay: a crepidoma, a diastyle row and entablature on one diameter, a rear ashlar
    wall with a doorway, and lean-to rafters. The colonnade faces the camera, so the shade behind
    it is seen between the columns. Rules: Vitruvius III.3 and IV.3.
    """
    bays, D, spacing = fields(opts, bays=3, diameter=0.54, spacing="diastyle")
    pitch = D * (1 + INTERCOLUMNIATION[spacing].gap.value)
    column = 7 * D
    top = 3 * 0.2325
    eave = top + column + 1.59 * D
    end = 0.66 * D
    half = bays * pitch / 2 + end
    return Obj(prefix="DoricStoa", setting=Obj(era=[-330, -30], year=-150, culture=["greek"], style="doric",
        space="outdoor"), 
# Narrow end bays carry the outer columns clear of the cut.
grid=Obj(x=[end, *fill([undefined] * int(bays), pitch), end], z=[3.5, 1.7], storeys=[eave]), floor=Obj(type="flagstone",
    size=0.8, seed=5), parts=[Obj(part="stylobate", id="steps", cells=[0, 0, bays + 1, 0], steps=3, faces="front",
    going=0.46), Obj(part="colonnade", id="columns", order="doric", diameter=D, height=column, line=Obj({"axis": "x",
    "at": 1, "from": 1, "to": bays + 1, "offset": -0.62 * D}), on="steps", carries="stone"), Obj(part="entablature",
    id="entablature", style="doric", diameter=D, pitch=pitch, line=Obj(axis="x", at=1, offset=-0.62 * D), on="columns",
    ends="flush"), Obj(part="roof", id="roof", type="lean_to", cells=[0, 0, bays + 1, 0], pitch=0.24, eave=0.1,
    on="entablature")], walls=Obj(back=Obj(type="ashlar", on="steps", height=column + 1.59 * D + 3.5 * math.tan(0.24),
    course=0.52, block=1.3, openings=[Obj(id="door", kind="doorway", bay=2, w=1.05, h=2.5, beyond=True)]),
    left=Obj(type="ashlar", height=eave, course=0.52, block=1.3)), base=Obj(drop=0.34), walkY=top, walk=[[half - 0.9,
    -1.45], [-half + 0.95, -1.45]])

def gothicBaySpec(opts=undefined):
    """Rib-vaulted Gothic bay: four clustered piers, a quadripartite vault cut open toward the
    camera, lancets grouped in the back wall, and a pointed doorway beside a lancet on the left.
    """
    width, depth, pier = fields(opts, width=4.8, depth=4.2, pier=3.1)
    w = width - 0.36
    d = depth - 0.36
    crown = math.hypot(w, d) / 2
    wall = pier + crown + 0.18
    return Obj(prefix="GothicBay", setting=Obj(era=[1190, 1300], year=1240, culture=["western_european"],
        style="gothic", space="indoor"), grid=Obj(x=[width], z=[depth], storeys=[pier]), floor=Obj(type="flagstone",
        size=0.7, seed=11), parts=[Obj(part="column", id="pier", order="gothic", nodes="all", inset=0.3, diameter=0.56,
        height=pier), Obj(part="vault", id="vault", type="rib", cell=[0, 0], inset=0.18, y=pier, rib=0.17)],
        walls=Obj(back=Obj(type="ashlar", height=wall, thickness=0.46, course=0.46, block=1.1,
        openings=[Obj(id=f"lancet.{text(i + 1)}", kind="window", bay=0, u=i * 0.98, sill=1.75, w=0.56,
        h=2.7 if i else 3.3, profile="lancet") for i in [-1, 0, 1]]), left=Obj(type="ashlar", height=wall,
        thickness=0.46, course=0.46, block=1.1, openings=[Obj(id="door", kind="doorway", u=-0.75, w=1.05, h=2.55,
        profile="equilateral"), Obj(id="lancet.left", kind="window", u=0.95, sill=1.75, w=0.56, h=2.7,
        profile="lancet")]), right=Obj(type="ashlar", height=wall, thickness=0.46), front=Obj(type="ashlar",
        height=wall, thickness=0.46)), walk=[[width / 2 - 1.05, depth / 2 - 1.15], [-width / 2 + 1.25,
        depth / 2 - 1.35]])

def tatamiRoomSpec(opts=undefined):
    """Eight-mat room with its veranda, all on the mat module: shoji slid open to the engawa on the
    left, an alcove in the back wall, and raked gravel below the open corner.
    """
    module, open = fields(opts, module="general", open=0.86)
    half = TATAMI[module].short
    ground = -0.42
    return Obj(prefix="TatamiRoom", setting=Obj(era=[1580, 1868], year=1700, culture=["japanese"], style="shoin",
        space="indoor"), module=half, grid=Obj(x=[1.15, 4], z=[4, 1.15], storeys=[2.42]), floor=Obj(type="tatami",
        module=module, mats=8, cells=[1, 0, 1, 0]), wells=[Obj(cells=[0, 0, 0, 1], y=ground,
        floor=Obj(type="raked_gravel")), Obj(cells=[1, 1, 1, 1], y=ground, floor=Obj(type="raked_gravel"))],
        base=Obj(drop=0.6), parts=[Obj(part="screenBay", id="shoji", type="shoji", line=Obj({"axis": "z", "at": 1,
        "from": 0, "to": 1}), open=open, transom="lattice"), Obj(part="engawa", id="sideWalk", line=Obj({"axis": "z",
        "at": 1, "from": 0, "to": 1, "offset": -0.12 - half / 2}), yaw=PI, depth=half, deckY=-ground - 0.02, height=2.1,
        y=ground, eaves=False), Obj(part="engawa", id="frontWalk", line=Obj({"axis": "x", "at": 1, "from": 1, "to": 2,
        "offset": half / 2 + 0.004}), depth=half, deckY=-ground - 0.02, y=ground, posts=False), Obj(part="dais",
        id="stone", material="limestone", width=0.72, depth=0.32, height=0.2, at=Obj(x=1.3, z=half * 2.575 - 0.17),
        y=ground), Obj(part="joistCeiling", id="ceiling", cells=[1, 0, 1, 0], y=2.42, joist=0.045, spacing=0.455,
        beams=0, material="cypress")], walls=Obj(back=Obj(type="post_plaster", height=2.42, openings=[Obj(id="alcove",
        kind="niche", bay=1, u=0.6, v=0.12, w=1.7, h=1.94, recessDepth=0.46)])), walk=[[1.75, 0.6], [0.05, 0.35]])

def createDoricStoaShell(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    return composeShell(K, parent, doricStoaSpec(opts), opts)

def createGothicBayShell(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    return composeShell(K, parent, gothicBaySpec(opts), opts)

def createTatamiRoomShell(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    return composeShell(K, parent, tatamiRoomSpec(opts), opts)

# The worked examples as factories; full period catalogs build on `composeShell`.
ARCH_SHELL_CATALOG = freeze_data(Obj(createDoricStoaShell=createDoricStoaShell,
    createGothicBayShell=createGothicBayShell, createTatamiRoomShell=createTatamiRoomShell))

__all__ = ["planGrid", "resolveSetting", "auditShellEra", "composeShell", "doricStoaSpec", "gothicBaySpec",
    "tatamiRoomSpec", "createDoricStoaShell", "createGothicBayShell", "createTatamiRoomShell", "ARCH_SHELL_CATALOG"]
