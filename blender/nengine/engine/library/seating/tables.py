# SPDX-License-Identifier: MIT
# Translated from src/library/seating/tables.js. Do not edit.
"""Tables and desks made to pair with the seating catalog, from a floor table to a standing desk.
The main user edge is local +Z. `pairSeating` sets any seat at them with its knees clear.
"""
import math
from ...js import (Obj, RangeError, div, entries, freeze_data, from_entries, has_own, irange, iround, join, keys,
    length, merge, number, take, text, undefined, values)
from .forms import curve, mirrored
from .kit import (finishTable, startPiece, tableRest, timber, tubeFill)

PI = math.pi
SIDES = [-1, 1]
ROWS = Obj()

def mix(a, b=undefined, u=undefined, *_):
    return a + (b - a) * u

def bump(u, at, width=undefined):
    return math.exp(-div(u - at, width) ** 2)

def table(id=undefined, row=undefined, *_):
    ROWS[id] = merge(Obj(id=f"table.{text(id)}", family="table"), row)

    return ROWS[id]

KANG = table("kang", Obj(form="low", label="Kang floor table", factory="createKangTable", eraStart=1600, eraEnd=None,
    culture=["chinese"], style="ming", status="original", dims=Obj(w=0.972, d=0.692, h=0.29, basis="rec",
    src="CMA1964228"), materials=["teak"], mass=Obj(value=19, lo=12.5, hi=29, basis="calc", src="DESIGN"),
    src=["CMA1964228"], body=timber("teak"),
    note="The recorded rosewood is not in the registry and is weighed as teak. Pairs with legless seats and platforms."))

def createKangTable(K, parent, opts=undefined, *_):
    """Framed top on a drawn-in waist, cusped apron and short legs that turn in at the hoof."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "KangTable", KANG, opts, Obj(wood="mahogany"))
    wood = p.wood
    p.slab("top", wood, 0, 0.268, 0, 0.972, 0.022, 0.692, 0.012)
    p.rbox("waist", wood, 0, 0.26, 0, 0.876, 0.02, 0.596, Obj(radius=0.003))
    def apron(w, *_):
        return mirrored([[0.012, 0.242], [w * 0.16, 0.24], [w * 0.24, 0.246], [w * 0.31, 0.236], [w * 0.4, 0.23],
            [w * 0.46, 0.2], [w * 0.5, 0.17], [w * 0.5, 0.257]])
    for sz in SIDES:
        p.board("apron", wood, apron(0.82), sz * 0.305, 0.022, [], 0.004)
    for sx in SIDES:
        g = p.fixedGroup("apronFrame", sx * 0.445, 0, 0)
        g.rotation.y = PI / 2
        p.on(g).board("apron", wood, apron(0.54), 0, 0.022, [], 0.004)
        for sz in SIDES:
            p.level("leg", wood, curve([[sx * 0.432, 0.257, sz * 0.292], [sx * 0.446, 0.2, sz * 0.306], [sx * 0.442,
                0.11, sz * 0.302], [sx * 0.43, 0.045, sz * 0.29], [sx * 0.414, 0, sz * 0.274]], 16), Obj(w=[0.056,
                0.054, 0.042, 0.038, 0.052], t=[0.056, 0.054, 0.042, 0.038, 0.052], corner=0.45, segments=18))
    hx, hz = 0.486, 0.346
    return finishTable(p, opts, Obj(top=Obj(y=0.29, under=0.23, rect=Obj(minX=-hx, maxX=hx, minZ=-hz, maxZ=hz)),
        edges=Obj(maxZ="user_edge", minZ="user_edge", minX="free", maxX="free"), rest=[tableRest(0.8, 0.29, hz),
        tableRest(0.8, 0.29, hz, PI)]))

GUIMARD = table("art_nouveau_desk", Obj(form="desk", label="Art Nouveau desk", factory="createArtNouveauDesk",
    eraStart=1895, eraEnd=1910, culture=["french"], style="art_nouveau", status="original", dims=Obj(w=2.565, d=1.213,
    h=0.73, basis="rec", src="MOMA3261"), materials=["ashWood"], mass=Obj(value=118, lo=77, hi=177, basis="calc",
    src="DESIGN"), src=["MOMA3261"], body=timber("ashWood", Obj(bank=Obj(fill=0.22), pull=Obj(material="bronze"))),
    note="The recorded olive wood is not in the registry; both timbers are weighed as ash."))

def createArtNouveauDesk(K=undefined, parent=undefined, opts=undefined, *_):
    """Asymmetric top sweeping round the sitter, on drawer banks and legs that grow like stems."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "ArtNouveauDesk", GUIMARD, opts, Obj(wood="oak"))
    wood = p.wood
    # Plan in (x, z): a wing reaches forward on the right, the left end stays shallow.
    plan = [[x, z] for x, _, z, *_ in curve([[-1.255, 0, -0.05], [-1.2, 0, 0.17], [-0.95, 0, 0.245], [-0.55, 0, 0.17],
        [-0.1, 0, 0.13], [0.35, 0, 0.2], [0.68, 0, 0.42], [0.9, 0, 0.59], [1.13, 0, 0.58], [1.27, 0, 0.36], [1.25, 0,
        -0.05], [1.12, 0, -0.44], [0.7, 0, -0.585], [0.1, 0, -0.56], [-0.5, 0, -0.52], [-1.0, 0, -0.44], [-1.22, 0,
        -0.28]], 120, True)]
    p.plan("top", wood, plan, 0.7, 0.73)
    p.plan("lip", wood, [[x * 0.985, z * 0.97] for x, z, *_ in plan], 0.682, 0.701)
    # Drawer banks with bowed faces.
    def bank(x, z, w, d, yaw, rows, *_):
        g = p.fixedGroup("bankFrame", x, 0, z)
        g.rotation.y = yaw
        at = p.on(g)
        def bend(item=undefined, *_):
            a, b, c = take(item, 3)
            return [a * (1 - 0.1 * ((b - 0.44) / 0.25) ** 2 * (1 if b < 0.44 else 0)), b, c + 0.03 * (1 - div(2 * a,
                w) ** 2 if c > 0 else 0)]
        at.cushion("bank", wood, [0, 0.19, 0], [w, 0.495, d], Obj(radius=0.028, crown=0, bend=bend))
        for i in irange(rows):
            y = 0.235 + div((i + 0.5) * 0.43, rows)
            h = div(0.43, rows) - 0.018
            def fn(u=undefined, v=undefined, *_, y=y, h=h):
                s = 2 * u - 1
                return [s * (w * 0.43), y + (v - 0.5) * h, d / 2 + 0.006 + 0.03 * (1 - (s * 0.86) ** 2)]
            at.shell("drawer", wood, fn, Obj(nu=14, nv=2, thickness=0.012))
            at.sweep("pull", p.m.bronzeDark, curve([[-0.055, y + 0.006, d / 2 + 0.042], [-0.025, y - 0.012,
                d / 2 + 0.058], [0.025, y - 0.006, d / 2 + 0.058], [0.055, y + 0.014, d / 2 + 0.042]], 12),
                Obj(r=lambda u=undefined, *_: 0.0035 + 0.0035 * bump(u, 0.5, 0.3), segments=10))
    bank(-0.88, -0.12, 0.46, 0.56, 0, 3)
    bank(0.88, 0.02, 0.44, 0.7, -0.2, 3)
    # Stems: each foot rises, leans and melts into the underside.
    stems = [[[-1.13, 0, 0.13], [-1.1, 0.2, 0.09], [-1.09, 0.45, 0.1], [-1.13, 0.69, 0.13]], [[-0.64, 0, 0.16], [-0.67,
        0.2, 0.11], [-0.67, 0.45, 0.1], [-0.6, 0.69, 0.13]], [[-1.12, 0, -0.38], [-1.09, 0.25, -0.35], [-1.13, 0.69,
        -0.34]], [[-0.64, 0, -0.42], [-0.66, 0.25, -0.38], [-0.58, 0.69, -0.42]], [[1.17, 0, 0.46], [1.12, 0.2, 0.41],
        [1.11, 0.45, 0.4], [1.14, 0.69, 0.42]], [[0.72, 0, 0.41], [0.7, 0.2, 0.37], [0.69, 0.45, 0.36], [0.63, 0.69,
        0.35]], [[1.12, 0, -0.42], [1.07, 0.25, -0.37], [1.1, 0.69, -0.36]], [[0.64, 0, -0.47], [0.67, 0.25, -0.41],
        [0.56, 0.69, -0.47]]]
    for path in stems:
        p.level("leg", wood, curve(path, 20), Obj(w=lambda u, *_: 0.058 - 0.026 * math.sin(PI * min(1,
            u * 1.15)) + 0.05 * max(0, u - 0.8), t=lambda u, *_: 0.058 - 0.026 * math.sin(PI * min(1,
            u * 1.15)) + 0.05 * max(0, u - 0.8), corner=0.85, segments=16))
    # Whiplash stretcher ties the banks behind the knees.
    p.sweep("stretcher", wood, curve([[-0.67, 0.3, -0.36], [-0.4, 0.2, -0.4], [0, 0.26, -0.42], [0.4, 0.44, -0.41],
        [0.66, 0.36, -0.38]], 30), Obj(w=lambda u, *_: 0.024 + 0.016 * abs(2 * u - 1), t=0.03, corner=0.8, segments=14))
    p.sweep("stretcher", wood, curve([[-0.64, 0.6, -0.4], [-0.2, 0.655, -0.47], [0.3, 0.655, -0.48], [0.6, 0.62,
        -0.42]], 24), Obj(w=0.02, t=0.05, corner=0.5))
    return finishTable(p, opts, Obj(kind="desk", type="desk", top=Obj(y=0.73, under=0.682, rect=Obj(minX=-0.6,
        maxX=0.56, minZ=-0.5, maxZ=0.13)), edges=Obj(maxZ="user_edge", minZ="free", minX="open_side", maxX="open_side"),
        rest=[tableRest(1, 0.73, 0.13)], info=Obj(kneeWidth=1.25)))

ROUND = table("danish_round", Obj(form="dining", label="Round dining table on steel legs", factory="createRoundTable",
    eraStart=1952, eraEnd=None, culture=["danish"], style="mid_century", status="original", dims=Obj(w=1.206, d=1.206,
    h=0.705, basis="rec", src="MOMA2520"), materials=["beech", "steel"], mass=Obj(value=24, lo=15.5, hi=36,
    basis="calc", src="DESIGN"), src=["MOMA2520"], body=timber("beech", Obj(leg=Obj(material="steel",
    fill=tubeFill(0.026, 0.0015)), brace=Obj(material="steel", fill=0.4), foot=Obj(material="rubber")))))

def createRoundTable(K, parent, opts=undefined, *_):
    """Thin disc on four slender tubes that lean out from a cross beneath it."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "RoundTable", ROUND, opts, Obj(wood="oak", metal="chrome"))
    def disc(r, *_):
        return [[r * math.cos(i / 72 * 2 * PI), r * math.sin(i / 72 * 2 * PI)] for i in range(72)]
    p.plan("top", p.wood, disc(0.603), 0.689, 0.705)
    p.lathe("top", p.wood, [[0, 0.681], [0.578, 0.681], [0.601, 0.69], [0, 0.69]], 0, 0, 0, 72)
    for i in range(4):
        a = PI / 4 + i * PI / 2
        c, s = math.cos(a), math.sin(a)
        p.sweep("leg", p.metal, [[0.49 * c, 0.008, 0.49 * s], [0.4 * c, 0.675, 0.4 * s]], Obj(r=lambda u=undefined,
            *_: mix(0.0095, 0.013, u), segments=16))
        p.cylOn("foot", p.m.rubber, 0.491 * c, 0, 0.491 * s, 0.0135, 0.014, 14)
        p.sweep("brace", p.metal, [[0.05 * c, 0.674, 0.05 * s], [0.405 * c, 0.674, 0.405 * s]], Obj(w=0.03, t=0.013,
            corner=0.4))
    p.cylOn("brace", p.metal, 0, 0.667, 0, 0.065, 0.014, 24)
    return finishTable(p, opts, Obj(top=Obj(y=0.705, under=0.681, circle=Obj(radius=0.603)), info=Obj(round=True),
        rest=[tableRest(0.5, 0.705, 0.6, i * PI / 2) for i in [0, 1, 2, 3]]))

ACCESS = table("accessible", Obj(form="dining", label="Accessible dining or work table",
    factory="createAccessibleTable", eraStart=1991, eraEnd=None, culture=["american"], style="universal",
    status="reconstruction", dims=Obj(w=1.4, d=0.8, h=0.76, basis="calc", src="DESIGN", range=Obj(w=[0.9, 1.9], d=[0.7,
    1], h=[0.71, 0.8])), materials=["birch", "steel", "rubber"], mass=Obj(value=44, lo=29, hi=66, basis="calc",
    src="DESIGN"), src=["ADA2010", "DESIGN"], body=timber("birch", Obj(column=Obj(material="steel", fill=0.14),
    foot=Obj(material="steel", fill=0.2), beam=Obj(material="steel", fill=0.18), glide=Obj(material="rubber"))),
    note="The standard asks for a surface between 0.710 and 0.865 m with knee room beneath; the family band stops at 0.80 m."))

def createAccessibleTable(K=undefined, parent=undefined, opts=undefined, *_):
    """Plain slab on two set-back T legs, clear underneath from end to end."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "AccessibleTable", ACCESS, opts, Obj(wood="oak", metal="castIron"))
    p.slab("top", p.wood, 0, 0.732, 0, 1.4, 0.028, 0.8, 0.05)
    for sx in SIDES:
        p.sweep("foot", p.metal, [[sx * 0.56, 0.028, -0.36], [sx * 0.56, 0.028, 0.36]], Obj(w=0.07, t=0.036, corner=0.6,
            cap=0.016))
        for z in [-0.33, 0.33]:
            p.cylOn("glide", p.m.rubber, sx * 0.56, 0, z, 0.018, 0.012, 14)
        p.rbox("column", p.metal, sx * 0.56, 0.38, -0.1, 0.07, 0.68, 0.11, Obj(radius=0.018))
        p.sweep("beam", p.metal, [[sx * 0.56, 0.718, -0.34], [sx * 0.56, 0.718, 0.3]], Obj(w=0.06, t=0.028, corner=0.4,
            cap=0.008))
    p.rbox("beam", p.metal, 0, 0.66, -0.14, 1.06, 0.06, 0.03, Obj(radius=0.008))
    return finishTable(p, opts, Obj(top=Obj(y=0.76, under=0.704, rect=Obj(minX=-0.7, maxX=0.7, minZ=-0.4, maxZ=0.4)),
        edges=Obj(maxZ="user_edge", minZ="free", minX="free", maxX="free"), rest=[tableRest(1.05, 0.76, 0.4)],
        info=Obj(kneeWidth=1.05)))

# Seated counters of the planning guideline: height, knee depth and mass by tier. A foot rail
# belongs to the two tiers whose stools leave the feet off the floor.
TIERS = freeze_data(Obj({"30": Obj(top=0.762, knee=0.457, kg=96, rail=False), "36": Obj(top=0.914, knee=0.381, kg=105,
    rail=True), "42": Obj(top=1.067, knee=0.305, kg=109, rail=True)}))
DINER = 0.61
DINERS = 3
GABLE = 0.05
CARCASS = 0.36

def fn(item):
    tier, part = take(item, 2)
    top, knee, kg = part.top, part.knee, part.kg
    return [tier, table(f"counter_{text(tier)}", Obj(form="bench", label=f"Seated counter, {text(tier)} in",
        factory="createSeatedCounter", options=Obj(tier=number(tier)), eraStart=1950, eraEnd=None, culture=["american"],
        style="fitted", status="reconstruction", dims=Obj(w=1.97, d=iround((CARCASS + knee) * 1000) / 1000, h=top,
        basis="calc", src="NKBA"), materials=["beech", "birch", "steel"], mass=Obj(value=kg, lo=iround(kg * 0.65),
        hi=iround(kg * 1.5), basis="calc", src="DESIGN"), src=["NKBA", "DESIGN"], body=timber("beech",
        Obj(top=Obj(fill=0.62), gable=Obj(fill=0.5), body=Obj(material="birch", fill=0.09), panel=Obj(material="birch"),
        plinth=Obj(material="birch", fill=0.12), rail=Obj(material="steel", fill=0.24), post=Obj(material="steel",
        fill=0.5))),
        note=f"Height, {text(knee)} m of knee depth and {text(DINER)} m of clear width for each of three diners follow the guideline; the cabinet is designed around them."))]
COUNTERS = from_entries([fn(v) for v in entries(TIERS)])

def createSeatedCounter(K=undefined, parent=undefined, opts=undefined, *_):
    """Counter for three stools; `tier` is 30, 36 or 42. A thick top oversails a panelled cabinet on a
    recessed toe kick and comes down to the floor at both ends, which also carries the overhang.
    """
    if opts is undefined:
        opts = Obj()
    tier = opts.tier
    if tier is undefined:
        tier = 36
    if not has_own(TIERS, tier):
        raise RangeError(f"SeatedCounter: tier must be one of {join(keys(TIERS), ", ")} (got {text(tier)})")
    src = TIERS[tier]
    top, knee, rail = src.top, src.knee, src.rail
    p = startPiece(K, parent, "SeatedCounter", COUNTERS[tier], opts, Obj(wood="walnut", cover="bookSlate",
        metal="brass"))
    d = CARCASS + knee
    back, edge = -d / 2, d / 2
    slab = 0.064
    clear = DINERS * DINER
    gx = clear / 2 + GABLE / 2
    under = top - slab
    p.rbox("top", p.wood, 0, top - slab / 2, 0, 1.97, slab, d, Obj(radius=0.007))
    for sx in SIDES:
        # Gable notched at the floor for the kick, front and back.
        p.board("gable", p.wood, [[back + 0.055, 0], [edge - 0.075, 0], [edge - 0.075, 0.09], [edge - 0.02, 0.09],
            [edge - 0.02, under], [back + 0.02, under], [back + 0.02, 0.09], [back + 0.055, 0.09]], 0, GABLE, [],
            0.004).rotation.y = -PI / 2
        p.group.children[length(p.group.children) - 1].position.x = sx * gx
    front = back + CARCASS
    p.rbox("body", p.cover, 0, (0.1 + under) / 2, back + 0.02 + (CARCASS - 0.02) / 2, clear, under - 0.1,
        CARCASS - 0.02, Obj(radius=0.003))
    p.rbox("plinth", p.m.coal, 0, 0.051, back + 0.075 + (CARCASS - 0.15) / 2, clear, 0.102, CARCASS - 0.15,
        Obj(radius=0.003))
    # One framed panel per diner: raised stiles and rails round a sunk field.
    y0, y1 = 0.1, under
    for y, h in [[y0 + 0.035, 0.07], [y1 - 0.035, 0.07]]:
        p.rbox("panel", p.cover, 0, y, front + 0.006, clear, h, 0.018, Obj(radius=0.003))
    for i in range(DINERS + 1):
        p.rbox("panel", p.cover, max(-clear / 2 + 0.032, min(clear / 2 - 0.032, (i - DINERS / 2) * DINER)),
            (y0 + y1) / 2, front + 0.006, 0.075 if i % DINERS else 0.064, y1 - y0, 0.018, Obj(radius=0.003))
    if rail:
        # Rail on turned brackets, a comfortable shin's length below the stool.
        ry, rz = 0.2, front + 0.135
        p.sweep("rail", p.metal, [[-clear / 2, ry, rz], [clear / 2, ry, rz]], Obj(r=0.019, segments=18))
        for x in [-0.72, 0, 0.72]:
            p.sweep("post", p.metal, curve([[x, ry + 0.035, front], [x, ry + 0.03, front + 0.07], [x, ry, rz]], 10),
                Obj(r=lambda u=undefined, *_: 0.0135 - 0.0035 * math.sin(PI * u), segments=12))
            rose = p.lathe("post", p.metal, [[0, 0], [0.034, 0], [0.032, 0.006], [0.016, 0.012], [0, 0.012]], x,
                ry + 0.035, front + 0.012, 22)
            rose.rotation.x = PI / 2
            p.ring("post", p.metal, x, ry, rz, 0.021, 0.0055, 22).rotation.set(0, PI / 2, 0)
        for sx in SIDES:
            p.cyl("post", p.metal, sx * (clear / 2 - 0.006), ry, rz, 0.032, 0.012, 22).rotation.z = PI / 2
    return finishTable(p, opts, Obj(kind="counter", type="counter", top=Obj(y=top, under=under, rect=Obj(minX=-0.985,
        maxX=0.985, minZ=back, maxZ=edge)), edges=Obj(maxZ="user_edge", minZ=opts.backEdge or "free", minX="free",
        maxX="free"), rest=[tableRest(1.7, top, edge)], info=Obj(tier=tier, kneeDepth=knee, diners=DINERS,
        footRailY=0.219 if rail else None, footRailZ=front + 0.135 if rail else None)))

STAND = table("standing_desk", Obj(form="bench", label="Height-adjustable standing desk", factory="createStandingDesk",
    eraStart=1970, eraEnd=None, culture=["european", "american"], style="office", status="reconstruction",
    dims=Obj(w=1.5, d=0.75, h=1.05, basis="calc", src="DESIGN", range=Obj(w=[1.1, 1.9], d=[0.6, 0.9], h=[0.75, 1.13])),
    materials=["birch", "steel", "rubber"], mass=Obj(value=42, lo=27, hi=63, basis="calc", src="DESIGN"),
    src=["BIFMA2006", "DESIGN"], body=timber("birch", Obj(column=Obj(material="steel", fill=0.16),
    foot=Obj(material="steel", fill=0.22), beam=Obj(material="steel", fill=0.18), glide=Obj(material="rubber"),
    box=Obj(density=700))),
    note="Cited range for standing work is 0.71 to 1.09 m: precision work high, heavy work low. The family band starts at 0.75 m."))

def createStandingDesk(K=undefined, parent=undefined, opts=undefined, *_):
    """Two telescoping columns on long feet; `topY` sets the working height."""
    if opts is undefined:
        opts = Obj()
    topY = opts.topY
    if topY is undefined:
        topY = 1.05
    if not (topY >= 0.75 and topY <= 1.09):
        raise RangeError(f"StandingDesk: topY must lie within 0.75 to 1.09 m (got {text(topY)})")
    p = startPiece(K, parent, "StandingDesk", STAND, opts, Obj(wood="oak", metal="castIron"))
    p.slab("top", p.wood, 0, topY - 0.026, 0, 1.5, 0.026, 0.75, 0.04)
    under = topY - 0.026
    for sx in SIDES:
        p.sweep("foot", p.metal, [[sx * 0.54, 0.026, -0.34], [sx * 0.54, 0.026, 0.34]], Obj(w=0.075, t=0.032,
            corner=0.6, cap=0.014))
        for z in [-0.31, 0.31]:
            p.cylOn("glide", p.m.rubber, sx * 0.54, 0, z, 0.02, 0.012, 14)
        p.rbox("column", p.metal, sx * 0.54, 0.335, -0.02, 0.078, 0.6, 0.058, Obj(radius=0.012))
        p.rbox("column", p.m.steel, sx * 0.54, (0.6 + under - 0.02) / 2, -0.02, 0.062, under - 0.02 - 0.6 + 0.04, 0.044,
            Obj(radius=0.009))
        p.sweep("beam", p.metal, [[sx * 0.54, under - 0.016, -0.3], [sx * 0.54, under - 0.016, 0.3]], Obj(w=0.05,
            t=0.032, corner=0.3))
    p.rbox("beam", p.metal, 0, under - 0.028, -0.02, 1.02, 0.042, 0.07, Obj(radius=0.006))
    p.rbox("box", p.m.plasticGloss, 0.62, under - 0.008, 0.335, 0.1, 0.018, 0.05, Obj(radius=0.004))
    return finishTable(p, opts, Obj(kind="desk", type="desk", top=Obj(y=topY, under=under - 0.049, rect=Obj(minX=-0.75,
        maxX=0.75, minZ=-0.375, maxZ=0.375)), edges=Obj(maxZ="user_edge", minZ="free", minX="free", maxX="free"),
        rest=[tableRest(1.3, topY, 0.375)], info=Obj(kneeWidth=0.98)))

TABLE_FACTORIES = freeze_data(Obj(createKangTable=createKangTable, createArtNouveauDesk=createArtNouveauDesk,
    createRoundTable=createRoundTable, createAccessibleTable=createAccessibleTable,
    createSeatedCounter=createSeatedCounter, createStandingDesk=createStandingDesk))

TABLE_ROWS = freeze_data(values(ROWS))
