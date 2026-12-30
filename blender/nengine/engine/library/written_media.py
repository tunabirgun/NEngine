# SPDX-License-Identifier: MIT
# Translated from src/library/written_media.js. Do not edit.
"""NEngine Written Media Catalog (1:1 Metres)

  createCodex          sewn and glued books, from a monumental parchment codex to a paperback
  createCoilNotebook   wire-bound notebook that folds back on itself
  createSheaf          legal pad (sheets flip over the top) and loose manuscript sheets
  createScroll         papyrus and parchment rolls whose sheet length is conserved
  createNewspaper      broadsheet with a cross fold and a spine fold
  createInscribedClay, createWaxTablets, createIndexCardBox

The reader sits toward +Z. Book state is physical and pure:

  setOpen(angle)         angle between the covers, 0 shut, pi lying flat; `info.maxOpen` limits it
  setReading(leaf)       12.4 means twelve leaves turned and the thirteenth 40% over
  setPageTurn(u)         progress of the leaf now turning, on the conical page-turn model
  setHeld(u)             0 lying on its back cover, 1 held open about its spine

`page` hangs on the right-hand page, `anchors.pageLeft` on the other, both with +X toward the
right, +Y out of the paper and +Z toward the foot. `getLeafCornerWorld(u)` is the corner a
finger follows. Mass follows from leaves, page size and grammage (`info.paper`).
"""
import math
from ..js import (Float64Array, Obj, RangeError, at as js_at, bump, default, div, fields, fixed, flat as js_flat,
    freeze_data, get, has_own, i32, includes, irange, iround, join, keys, length as js_length, map_with, merge, nil,
    omit, pairs, power, rem, set_item, take, text as js_text, truthy, u32, undefined, whole)
from ..core import three as T
from ..validation.spatial_tags import refreshPropGeometry, tagProp
from ..core.math import clamp, hash01, lerp
from .common import expose, seat, uid
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants, densityOf
from .media_forms import (createCurvedSlab, createLeaf, createQuadLayer, createSection, leafCurl, loft,
    recomputeNormals, setBar, setTone)

PI = math.pi
HALF = PI / 2

def smooth(u, *_):
    t = clamp(u, 0, 1)
    return t * t * (3 - 2 * t)

def stock(K, *_):
    m, P = K.m, K.palette
    def named(name, color=undefined, rough=undefined, metal=0, extra=undefined):
        if extra is undefined:
            extra = Obj()
        return K.mat(color, rough, metal, merge(Obj(name=name), extra))
    return merge(m, calf=named("bookCalf", "#5A3B26", 0.55), calfDark=named("bookCalfDark", "#33221A", 0.5),
        vellum=named("bookVellum", "#B7A582", 0.62), tooling=named("bookTooling", "#22150E", 0.6),
        clothBlue=named("bookCloth", K.blend(P.blueShade, P.coal, 0.45), 0.86), clothRed=named("bookClothRed",
        "#6B3A2E", 0.84), wrapper=named("bookWrapper", K.blend("#B98A54", P.coal, 0.25), 0.6),
        wrapperPale=named("bookWrapperPale", "#A9A08D", 0.6), parchment=named("leafParchment", "#CDBD98", 0.78),
        rag=named("leafRag", "#CDC1A6", 0.86), white=named("leafWhite", "#D3CDBF", 0.86), cream=named("leafCream",
        "#CFC3AA", 0.86), canary=named("leafCanary", "#D2BE7C", 0.86), newsprint=named("leafNews", "#B5AFA2", 0.92),
        papyrus=named("leafPapyrus", "#B79A66", 0.9), tape=named("padTape", K.blend(P.coal, "#5B2A22", 0.7), 0.7),
        waxBlack=named("tabletWax", "#1D1916", 0.42))

def overlay(color, *_):
    return T.MeshStandardMaterial(Obj(color=color, vertexColors=True, roughness=0.9, metalness=0, name="pageInk",
        side=T.DoubleSide))

def pick(table, variant=undefined, fn=undefined, *_):
    id = variant if includes(variant, ".") else f"book.{js_text(variant)}"
    if not has_own(table, id):
        raise RangeError(f"{js_text(fn)}: unknown variant \"{js_text(variant)}\" (expected one of: {join(keys(table), ", ")})")
    return id

# ── Page layouts ─────────────────────────────────────────────────────────────
def layoutPage(print_, page, side, width, height, bar):
    """Calls `bar(x0, x1, z, height, tone)` for each word or rule of a page `width` by `height`, with x from
    the gutter and z from the head. `side` is +1 for a right-hand page. Tones: 0 ink, 1 accent, 2 rule.
    """
    if not print_:
        return
    lines, columns, inner, outer, head, foot, weight, opener, accent = fields(print_, lines=undefined, columns=1,
        inner=0.12, outer=0.17, head=0.11, foot=0.17, weight=0.42, opener=0, accent=False)
    top = head * height
    pitch = div(height * (1 - head - foot), lines)
    left = (inner if side > 0 else outer) * width
    right = width - (outer if side > 0 else inner) * width
    # Bars are placed left to right on the page; the left-hand page is measured back from the gutter.
    def place(a=undefined, b=undefined, z=undefined, h=undefined, tone=undefined, *_):
        return bar(a, b, z, h, tone) if side > 0 else bar(width - b, width - a, z, h, tone)
    if print_.ruled:
        for i in irange(lines):
            place(left * 0.3, width - left * 0.12, top + (i + 1) * pitch, 0.00035, 2)
        if accent:
            place(left, left + 0.0004, height * 0.02 + height * 0.96 / 2, height * 0.96, 1)
        return
    gap = 0.055 * width
    col = div(right - left - gap * (columns - 1), columns)
    for c in irange(columns):
        x0 = left + c * (col + gap)
        start = math.floor(lines * 0.28) if opener and rem(page, opener) == 1 and c == 0 else 0
        for i in irange(start, lines):
            key = page * 97 + c * 41 + i
            last = hash01("para", key) > 0.86 and not print_.solid
            end = 0.3 + 0.5 * hash01("end", key) if last else 1 if print_.solid else 0.975 + 0.025 * hash01("ragged",
                key)
            cap = div(3 * pitch, col) if print_.initial and i - start < 3 and rem(page, 2) == 0 and c == 0 else 0
            at = cap
            k = 0
            while at < end - 0.02:
                len_ = min(end - at, 0.07 + 0.13 * hash01("w", key * 13 + k))
                place(x0 + at * col, x0 + (at + len_) * col, top + (i + 0.5) * pitch, pitch * weight,
                    1 if accent and i == start and k < 2 else 0)
                at += len_ + (0.018 if print_.solid else 0.026)
                k += 1
        if print_.initial and rem(page, 2) == 0 and c == 0:
            place(x0, x0 + 2.6 * pitch, top + (start + 1.45) * pitch, 2.5 * pitch, 1)

BARS = 640

def pageLayout(print_, side, width, height):
    """Bars of one laid-out page, `[x0, x1, z, height, tone]` each; laid out again only for a new page."""
    bars = Float64Array(BARS * 5)
    out = Obj(bars=bars, count=0, page=math.nan)
    def add(x0=undefined, x1=undefined, z=undefined, h=undefined, tone=undefined, *_):
        if out.count >= BARS:
            return
        o = bump(out, "count", 1) * 5
        bars[o] = x0
        bars[o + 1] = x1
        bars[o + 2] = z
        bars[o + 3] = h
        bars[o + 4] = tone
    def show(page=undefined, *_):
        if out.page == page:
            return
        out.page = page
        out.count = 0
        if page >= 0:
            layoutPage(print_, page, side, width, height, add)
    out.show = show
    return out

# ── Codex ────────────────────────────────────────────────────────────────────
PARCHMENT_D = 7.6e-3
RAG_D = 5e-4
BOOK_D = 2.2e-4

# `leaf` width and height, leaf count, grammage (kg/m^2), caliper (m) and bending stiffness across
# the turn (N m); `board` thickness, overhang and material; `maxOpen` where the spine stops giving.
CODICES = Obj({"book.monumental_codex_700": Obj(leaf=[0.325, 0.478], leaves=1030, grammage=0.189, caliper=1.515e-4,
    stiffness=PARCHMENT_D, page="parchment", board=Obj(t=0.012, over=0.006, kg="oak", skin="calf"), bands=5,
    round=0.004, foreCurve=0.0024, maxOpen=2.75, frame=2, clasps=True, print=Obj(lines=22, columns=2, inner=0.1,
    outer=0.16, foot=0.2, weight=0.4, solid=True)), "book.book_of_hours_1410": Obj(leaf=[0.15, 0.21], leaves=180,
    grammage=0.17, caliper=1.5e-4, stiffness=PARCHMENT_D * 0.5, page="parchment", board=Obj(t=0.005, over=0.003,
    kg="oak", skin="clothRed"), bands=4, round=0.003, foreCurve=0.0014, maxOpen=2.9, clasps=True, frame=1,
    spine="giltBand", print=Obj(lines=11, inner=0.17, outer=0.31, head=0.14, foot=0.3, weight=0.46, initial=True,
    accent=True, solid=True)), "book.press_folio_1455": Obj(leaf=[0.286, 0.4], leaves=324, grammage=0.12, caliper=2e-4,
    stiffness=RAG_D * 2, page="rag", board=Obj(t=0.009, over=0.005, kg="oak", skin="calfDark"), bands=5, round=0.006,
    foreCurve=0.0022, maxOpen=PI, frame=2, clasps=True, print=Obj(lines=28, columns=2, inner=0.11, outer=0.2, head=0.09,
    foot=0.2, weight=0.5, solid=True, initial=True, accent=True)), "book.quarto_1600": Obj(leaf=[0.168, 0.222],
    leaves=112, grammage=0.09, caliper=1.35e-4, stiffness=RAG_D, page="rag", board=Obj(t=0.0014, over=0.0034,
    kg="parchment", skin="vellum"), bands=3, bandRise=0.0014, round=0.002, foreCurve=0.0022, maxOpen=PI, frame=1,
    ties=True, spine="inkTitle", print=Obj(lines=26, inner=0.13, outer=0.2, foot=0.18, opener=24)),
    "book.printed_folio_1623": Obj(leaf=[0.212, 0.328], leaves=454, grammage=0.085, caliper=1.04e-4, stiffness=RAG_D,
    page="rag", board=Obj(t=0.0038, over=0.003, kg="cardboard", skin="calf"), bands=6, round=0.005, foreCurve=0.0028,
    maxOpen=PI, frame=1, spine="giltBand", print=Obj(lines=34, columns=2, inner=0.1, outer=0.13, head=0.08, foot=0.12,
    weight=0.45)), "book.octavo_1720": Obj(leaf=[0.115, 0.185], leaves=208, grammage=0.085, caliper=1.2e-4,
    stiffness=RAG_D, page="rag", board=Obj(t=0.0025, over=0.0024, kg="cardboard", skin="calf"), bands=5, round=0.004,
    foreCurve=0.0022, maxOpen=2.95, frame=1, spine="giltBand", print=Obj(lines=24, inner=0.13, outer=0.18, opener=30)),
    "book.royal_hardback": Obj(leaf=[0.156, 0.234], leaves=240, grammage=0.08, caliper=1.0e-4, stiffness=BOOK_D,
    page="cream", board=Obj(t=0.0025, over=0.0036, kg="cardboard", skin="clothBlue"), bands=0, round=0.0034,
    foreCurve=0.003, maxOpen=PI, title="gold", spine="clothGilt", print=Obj(lines=28, inner=0.14, outer=0.14,
    opener=32)), "book.b_format_paperback": Obj(leaf=[0.129, 0.198], leaves=160, grammage=0.07, caliper=9.7e-5,
    stiffness=BOOK_D * 0.7, page="cream", board=Obj(t=0.00055, over=0.0016, kg="cardboard", skin="wrapper"), bands=0,
    round=0.0017, foreCurve=0.0028, maxOpen=2.5, title="paperbackWarm", spine="paperbackWarm", crease=True,
    print=Obj(lines=28, inner=0.15, outer=0.13, opener=24)), "book.a_format_paperback": Obj(leaf=[0.111, 0.178],
    leaves=160, grammage=0.06, caliper=7.8e-5, stiffness=BOOK_D * 0.45, page="newsprint", board=Obj(t=0.0005,
    over=0.0014, kg="cardboard", skin="wrapperPale"), bands=0, round=0.0015, foreCurve=0.0025, maxOpen=2.35,
    title="paperbackSlate", spine="paperbackSlate", crease=True, print=Obj(lines=30, inner=0.14, outer=0.11,
    opener=24)), "book.bound_notebook_1900": Obj(leaf=[0.14, 0.21], leaves=96, grammage=0.08, caliper=1.02e-4,
    stiffness=BOOK_D, page="white", board=Obj(t=0.002, over=0.0025, kg="cardboard", skin="calfDark"), bands=0,
    round=0.0018, foreCurve=0.0018, maxOpen=PI, frame=1, title="notebook", spine="notebook", print=Obj(ruled=True,
    lines=21, inner=0.12, outer=0.12, head=0.11, foot=0.06))})

def blockThickness(spec):
    return spec.leaves * spec.caliper

def codexSize(spec):
    """Size `[w, d, h]` of a shut book lying on its back cover."""
    w, h = take(spec.leaf, 2)
    src = spec.board
    t, over = src.t, src.over
    return [w + over + t + spec.round + (default(spec.bandRise, 0.003) if spec.bands else 0), h + 2 * over,
        blockThickness(spec) + 2 * t]

def codexMass(spec):
    """Mass from leaf count, page size, grammage and the covering, without looking at the model (kg)."""
    w, h = take(spec.leaf, 2)
    src = spec.board
    t, over, kg = src.t, src.over, src.kg
    paper = spec.leaves * w * h * spec.grammage
    cover = (2 * (w + over) + blockThickness(spec)) * (h + 2 * over) * t * densityOf(kg)
    return Obj(paper=paper, cover=cover, total=paper + cover)

ARC = 8

def createCodex(K, parent, opts=undefined, *_):
    """Sewn or glued book. In section, the leaves stand on the flexing spine strip and bend over it in
    concentric arcs about each cover's hinge, so every leaf keeps its length, the fore-edge slants
    as the book opens and the gutter is as deep as the pages beside it are thick.
    """
    if opts is undefined:
        opts = Obj()
    id = pick(CODICES, opts.variant if truthy(opts.variant) else "royal_hardback", "createCodex")
    spec = CODICES[id]
    W, H = take(spec.leaf, 2)
    src = spec.board
    board, over = src.t, src.over
    thick = blockThickness(spec)
    name = uid("Codex", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    page = m[spec.page]
    spread = K.dynamic(g, f"{js_text(name)}.spread")

    FORE_SEGS = 6
    casing = createSection(K, spread, f"{js_text(name)}.casing", m[spec.board.skin], 17)
    right = createSection(K, spread, f"{js_text(name)}.block", page, ARC + 3, Obj(endCurve=FORE_SEGS))
    left = createSection(K, spread, f"{js_text(name)}.block", page, ARC + 3, Obj(mirror=True, endCurve=FORE_SEGS))
    bands = createSection(K, spread, f"{js_text(name)}.bands", m[spec.board.skin], 13,
        Obj(spans=spec.bands)) if spec.bands else None
    turning = page.clone()
    turning.side = T.DoubleSide
    turning.name = page.name
    curl = leafCurl(spec.stiffness, spec.grammage, W)
    leaf = createLeaf(K, spread, f"{js_text(name)}.turningLeaf", turning, Obj(width=W, height=H, curl=curl))

    coverRight = K.anchor(spread, f"{js_text(name)}.coverRight")
    coverLeft = K.anchor(spread, f"{js_text(name)}.coverLeft")
    pageRight = K.anchor(spread, f"{js_text(name)}.pageRight")
    pageLeft = K.anchor(spread, f"{js_text(name)}.pageLeft")
    pageCorner = K.anchor(spread, f"{js_text(name)}.pageCorner")
    coverEdge = K.anchor(coverLeft, f"{js_text(name)}.coverEdge", W * 0.96, board, H * 0.12)

    # Restrained architectural cover bands, rules, and hinge creases on front boards (zero extra mass).
    coverPaint = overlay("#FFFFFF")
    coverMarks = createQuadLayer(K, coverLeft, f"{js_text(name)}.coverMarks", coverPaint,
        36) if spec.title or spec.crease else None
    if truthy(coverMarks):
        cw = W + over
        ch = H + 2 * over
        creamCol = T.Color("#E3DAC6")
        slateCol = T.Color(m.clothBlue.color)
        inkCol = T.Color("#2A221B")
        goldCol = T.Color(m.gold.color)
        creaseCol = T.Color(m[spec.board.skin].color).lerp(T.Color("#19120D"), 0.45)
        def putRect(x0, x1, z0, z1, col, layerIdx=0):
            setTone(coverMarks, col)
            setBar(coverMarks, x0, x1, board + 0.00016 + layerIdx * 0.00012, (z0 + z1) / 2, abs(z1 - z0))
            coverMarks.push()
        coverMarks.begin()
        if spec.title == "paperbackWarm":
            # Tripartite literary paperback cover: crisp cream centre panel, dark divider rules, title bars.
            zA = -ch * 0.24
            zB = ch * 0.24
            putRect(0.001, cw - 0.0005, zA, zB, creamCol, 0)
            putRect(0.001, cw - 0.0005, zA - 0.0022, zA - 0.0004, inkCol, 1)
            putRect(0.001, cw - 0.0005, zB + 0.0004, zB + 0.0022, inkCol, 1)
            putRect(cw * 0.14, cw * 0.86, zA + 0.006, zA + 0.0072, inkCol, 1)
            putRect(cw * 0.14, cw * 0.86, zB - 0.0072, zB - 0.006, inkCol, 1)
            # Title & subtitle rules in centre band, quiet publisher rule in lower band.
            putRect(cw * 0.18, cw * 0.82, -ch * 0.11, -ch * 0.075, inkCol, 1)
            putRect(cw * 0.26, cw * 0.74, -ch * 0.045, -ch * 0.028, inkCol, 1)
            putRect(cw * 0.34, cw * 0.66, ch * 0.13, ch * 0.142, inkCol, 1)
            putRect(cw * 0.40, cw * 0.60, ch * 0.36, ch * 0.382, creamCol, 0)
        elif spec.title == "paperbackSlate":
            # Classic pocket edition: slate-blue upper & lower bands framing pale stone central title block.
            zA = -ch * 0.26
            zB = ch * 0.27
            putRect(0.001, cw - 0.0005, -ch / 2 + 0.0004, zA, slateCol, 0)
            putRect(0.001, cw - 0.0005, zB, ch / 2 - 0.0004, slateCol, 0)
            putRect(0.001, cw - 0.0005, zA + 0.0012, zA + 0.0024, inkCol, 1)
            putRect(0.001, cw - 0.0005, zB - 0.0024, zB - 0.0012, inkCol, 1)
            putRect(cw * 0.16, cw * 0.84, -ch * 0.12, -ch * 0.085, inkCol, 1)
            putRect(cw * 0.26, cw * 0.74, -ch * 0.055, -ch * 0.036, inkCol, 1)
            putRect(cw * 0.30, cw * 0.70, ch * 0.14, ch * 0.152, slateCol, 1)
            putRect(cw * 0.38, cw * 0.62, ch * 0.37, ch * 0.39, creamCol, 1)
        elif spec.title == "gold":
            # Restrained gilt title rule and perimeter fillet on cloth hardback.
            ins = min(W, H) * 0.07
            line = 0.0014
            putRect(ins, cw - ins, -ch / 2 + ins, -ch / 2 + ins + line, goldCol, 0)
            putRect(ins, cw - ins, ch / 2 - ins - line, ch / 2 - ins, goldCol, 0)
            putRect(ins, ins + line, -ch / 2 + ins, ch / 2 - ins, goldCol, 0)
            putRect(cw - ins - line, cw - ins, -ch / 2 + ins, ch / 2 - ins, goldCol, 0)
            putRect(cw * 0.22, cw * 0.78, -ch * 0.25, -ch * 0.225, goldCol, 1)
            putRect(cw * 0.33, cw * 0.67, -ch * 0.19, -ch * 0.175, goldCol, 1)
        elif spec.title == "notebook":
            # Minimal dark-bound notebook: elastic/ribbon keeper band near fore-edge & subtle top title rule.
            bandX = cw * 0.86
            putRect(bandX - 0.0036, bandX + 0.0036, -ch / 2 + 0.0003, ch / 2 - 0.0003, inkCol, 0)
            putRect(cw * 0.28, cw * 0.66, -ch * 0.24, -ch * 0.226, goldCol, 0)
        if spec.crease:
            # Pressed longitudinal hinge score 5.5 mm from the paperback spine.
            gx = 0.0055
            putRect(gx - 0.0008, gx + 0.0008, -ch / 2 + 0.0004, ch / 2 - 0.0004, creaseCol, 2)
            putRect(gx + 0.001, gx + 0.0016, -ch / 2 + 0.0004, ch / 2 - 0.0004, creamCol, 1)
        coverMarks.end()
        recomputeNormals(coverMarks.mesh.geometry)

    if spec.frame:
        # Blind-tooled frames pressed into the front board.
        for k in irange(spec.frame):
            inset = min(W, H) * (0.07 + 0.13 * k)
            hw = (W + over) / 2 - inset
            hd = H / 2 + over - inset
            line = 0.0009 + W * 0.0022
            for q in [-1, 1]:
                K.box(coverLeft, m.tooling, (W + over) / 2, board + 0.0001, q * hd, 2 * hw, 0.0004,
                    line).name = f"{js_text(name)}.label"
                K.box(coverLeft, m.tooling, (W + over) / 2 + q * hw, board + 0.0001, 0, line, 0.0004,
                    2 * hd - line).name = f"{js_text(name)}.label"
    if spec.ties:
        # Delicate vellum/ribbon tie stubs at the fore-edge of a limp vellum quarto.
        for q in [-1, 1]:
            K.box(coverLeft, m.vellum, W + over - 0.004, board + 0.0004, q * H * 0.23, 0.011, 0.0007,
                0.0045).name = f"{js_text(name)}.label"
    if spec.clasps:
        for q in [-1, 1]:
            size = min(0.03, W * 0.09)
            K.box(coverLeft, m.brass, W + over - size * 0.55, board + 0.0003, q * H * 0.27, size * 1.3, 0.0016,
                size * 0.6).name = f"{js_text(name)}.clasp"
            K.box(coverLeft, m.brass, W + over + 0.0004, board * 0.5, q * H * 0.27, 0.0016, board,
                size * 0.6).name = f"{js_text(name)}.clasp"

    # Spine title rules & bands riding directly on the flexing outer spine curve (zero per-frame alloc).
    spineMarks = createQuadLayer(K, spread, f"{js_text(name)}.spineMarks", coverPaint, 160) if spec.spine else None
    spineCream = T.Color("#E3DAC6")
    spineSlate = T.Color(m.clothBlue.color)
    spineInk = T.Color("#2A221B")
    spineGold = T.Color(m.gold.color)
    spineCrimson = T.Color("#5A2820")
    spineCreaseCol = T.Color(m[spec.board.skin].color).lerp(T.Color("#19120D"), 0.42)

    # Ink on the two standing pages and on both sides of the turning leaf.
    ink = T.Color(page.color).lerp(T.Color(K.m.ink2.color), 0.3 if get(spec.print, "ruled") else 0.62)
    rubric = T.Color("#7E3B28").lerp(T.Color(page.color), 0.1)
    rule = T.Color(page.color).lerp(T.Color(K.m.ironGall.color), 0.55)
    tones = [ink, rubric, rule]
    paint = overlay("#FFFFFF")
    printed = [createQuadLayer(K, spread, f"{js_text(name)}.print.{js_text(i)}", paint, 220 if get(spec.print,
        "ruled") else 900) for i in [0, 1, 2, 3]]

    # Gatherings show as fine lines round the edges of the block and follow its bend.
    gather = T.Color(page.color).lerp(T.Color("#2A2018"), 0.34)
    edges = createQuadLayer(K, spread, f"{js_text(name)}.edges", paint, 560)

    s = Obj(open=0, turned=math.floor(spec.leaves / 2), turn=0, held=0, theta=None, rho=0, apexY=0)
    shape = Obj(x=0, y=0, rise=HALF, right=0, left=PI, arcRight=0, arcLeft=0)
    beta = 0
    tR = thick
    tL = 0
    live = Obj(openAngle=0, leaf=0, thicknessLeft=0, thicknessRight=0, page=0)
    p3 = [0, 0, 0]

    # Smooth concave fore-edge curve across the closed page-block thickness; straightens when opened.
    def foreRecess(side, r):
        bow = default(spec.foreCurve, 0.0014)
        if not bow > 0:
            return 0
        flat = math.cos(beta)
        if flat <= 1e-4:
            return 0
        u = clamp(div(r, thick) if side > 0 else 1 - div(r, thick), 0, 1)
        return bow * flat * flat * 4 * u * (1 - u)

    # Leaf at height `r` above its cover: arc about the hinge, then straight. Side +1 is right.
    def sheetPoint(side, r, l, out):
        t = tR if side > 0 else tL
        bend = beta * r
        a = min(div(l, r), beta) if bend > 1e-12 else beta
        rest = max(0, l - bend)
        out[0] = side * (t - r * math.cos(a) + rest * math.sin(beta))
        out[1] = r * math.sin(a) + rest * math.cos(beta)
        return out

    def fillPath(path, side, r, innerL):
        t = tR if side > 0 else tL
        for i in range(ARC + 1):
            a = beta * i / ARC
            path[i * 2] = side * (t - r * math.cos(a))
            path[i * 2 + 1] = r * math.sin(a)
        sheetPoint(side, r, innerL, p3)
        path[(ARC + 1) * 2] = p3[0]
        path[(ARC + 1) * 2 + 1] = p3[1]
        sheetPoint(side, r, W - foreRecess(side, r), p3)
        path[(ARC + 2) * 2] = p3[0]
        path[(ARC + 2) * 2 + 1] = p3[1]

    def fillBlock(section, side):
        t = tR if side > 0 else tL
        innerL = min(W - 0.004, max(beta * t + 0.002, W - 0.012))
        fillPath(section.lower, side, 0, innerL)
        fillPath(section.upper, side, t, innerL)
        for k in range(FORE_SEGS + 1):
            r = t * k / FORE_SEGS
            sheetPoint(side, r, W - foreRecess(side, r), p3)
            section.cap[k * 2] = p3[0]
            section.cap[k * 2 + 1] = p3[1]
        section.write(-H / 2, H / 2)

    # Cover as one bent strip: left board, rounded corner, spine, rounded corner, right board.
    at = 0
    def put(ix=undefined, iy=undefined, ox=undefined, oy=undefined):
        nonlocal at
        casing.upper[at] = ix
        casing.upper[at + 1] = iy
        casing.lower[at] = ox
        casing.lower[at + 1] = oy
        at += 2

    def fillSpineMarks():
        if not truthy(spineMarks):
            return
        lower, upper = casing.lower, casing.upper
        ch = H + 2 * over
        v = spineMarks.corners
        # Paints one strip wrapping across spine stations c0..c1 (indices 4..12 span the spine curve).
        def wrap(z0, z1, col=undefined, lift=0.00022, c0=4, c1=12):
            setTone(spineMarks, col)
            for c in irange(c0, c1):
                ax = lower[c * 2]
                ay = lower[c * 2 + 1]
                bx = lower[(c + 1) * 2]
                by = lower[(c + 1) * 2 + 1]
                nax = ax - upper[c * 2]
                nay = ay - upper[c * 2 + 1]
                na = got if truthy(got := math.hypot(nax, nay)) else 1
                nbx = bx - upper[(c + 1) * 2]
                nby = by - upper[(c + 1) * 2 + 1]
                nb = got_2 if truthy(got_2 := math.hypot(nbx, nby)) else 1
                x0 = ax + nax / na * lift
                y0 = ay + nay / na * lift
                x1 = bx + nbx / nb * lift
                y1 = by + nby / nb * lift
                v[0] = x0
                v[1] = y0
                v[2] = z0
                v[3] = x1
                v[4] = y1
                v[5] = z0
                v[6] = x1
                v[7] = y1
                v[8] = z1
                v[9] = x0
                v[10] = y0
                v[11] = z1
                spineMarks.push()
        spineMarks.begin()
        if spec.spine == "paperbackWarm":
            zA = -ch * 0.24
            zB = ch * 0.24
            wrap(zA, zB, spineCream, 0.00022)
            wrap(zA - 0.0022, zA - 0.0004, spineInk, 0.00032)
            wrap(zB + 0.0004, zB + 0.0022, spineInk, 0.00032)
            # Spine title bar running along the centre of the spine & small tail rule.
            wrap(-ch * 0.16, ch * 0.12, spineInk, 0.00034, 7, 9)
            wrap(ch * 0.36, ch * 0.382, spineCream, 0.00024)
            # Subtle vertical reading crease down the paperback spine.
            wrap(-ch * 0.48, ch * 0.48, spineCreaseCol, 0.00026, 6, 7)
        elif spec.spine == "paperbackSlate":
            zA = -ch * 0.26
            zB = ch * 0.27
            wrap(-ch / 2 + 0.001, zA, spineSlate, 0.00022)
            wrap(zB, ch / 2 - 0.001, spineSlate, 0.00022)
            wrap(zA + 0.0012, zA + 0.0024, spineInk, 0.00032)
            wrap(zB - 0.0024, zB - 0.0012, spineInk, 0.00032)
            wrap(-ch * 0.17, ch * 0.12, spineInk, 0.00034, 7, 9)
            wrap(ch * 0.37, ch * 0.39, spineCream, 0.00032)
            wrap(-ch * 0.48, ch * 0.48, spineCreaseCol, 0.00026, 6, 7)
        elif spec.spine == "clothGilt":
            # Paired gilt head/tail rules & spine title rules.
            wrap(-ch * 0.44, -ch * 0.43, spineGold, 0.00024)
            wrap(-ch * 0.415, -ch * 0.408, spineGold, 0.00024)
            wrap(-ch * 0.27, -ch * 0.255, spineGold, 0.00026, 5, 11)
            wrap(-ch * 0.22, -ch * 0.21, spineGold, 0.00026, 6, 10)
            wrap(ch * 0.415, ch * 0.425, spineGold, 0.00024)
            wrap(ch * 0.438, ch * 0.448, spineGold, 0.00024)
        elif spec.spine == "giltBand":
            # Dark title label & gilt rules seated between the first and second raised bands.
            wrap(-H * 0.31, -H * 0.16, spineCrimson, 0.00024, 5, 11)
            wrap(-H * 0.26, -H * 0.24, spineGold, 0.00032, 6, 10)
            wrap(-H * 0.22, -H * 0.208, spineGold, 0.00032, 6, 10)
        elif spec.spine == "inkTitle":
            # Hand-inked title lines near head of a limp vellum quarto spine.
            wrap(-H * 0.30, -H * 0.285, spineInk, 0.00024, 6, 10)
            wrap(-H * 0.26, -H * 0.248, spineInk, 0.00024, 6, 10)
        elif spec.spine == "notebook":
            wrap(-ch * 0.43, -ch * 0.42, spineGold, 0.00024)
            wrap(ch * 0.42, ch * 0.43, spineGold, 0.00024)
            wrap(-ch * 0.24, -ch * 0.224, spineGold, 0.00026, 6, 10)
        spineMarks.end()
        recomputeNormals(spineMarks.mesh.geometry)

    def fillCasing():
        nonlocal at
        lower, upper = casing.lower, casing.upper
        reach = W + over
        swell = spec.round * math.cos(beta)
        at = 0
        sb = math.sin(beta)
        cb = math.cos(beta)
        put(-tL - reach * sb, reach * cb, -tL - reach * sb - board * cb, reach * cb - board * sb)
        for k in range(4 + 1):
            a = lerp(beta, HALF, div(k, 4))
            put(-tL, 0, -tL - board * math.cos(a), -board * math.sin(a))
        for k in range(1, 5 + 1):
            u = div(k, 6)
            put(lerp(-tL, tR, u), 0, lerp(-tL, tR, u), -board - swell * 4 * u * (1 - u))
        for k in range(4 + 1):
            a = lerp(HALF, beta, div(k, 4))
            put(tR, 0, tR + board * math.cos(a), -board * math.sin(a))
        put(tR + reach * sb, reach * cb, tR + reach * sb + board * cb, reach * cb - board * sb)
        casing.write(-H / 2 - over, H / 2 + over)
        fillSpineMarks()
        if not bands:
            return
        # Raised cords ride on the spine and die out at the hinges.
        bandH = default(spec.bandRise, 0.0032)
        for k in range(13):
            c = 2 + k
            rise = bandH * math.sin(PI * (k + 0.6) / 13.2)
            nx = lower[c * 2] - upper[c * 2]
            ny = lower[c * 2 + 1] - upper[c * 2 + 1]
            n = got if truthy(got := math.hypot(nx, ny)) else 1
            bands.upper[k * 2] = lower[c * 2] - nx / n * 0.0006
            bands.upper[k * 2 + 1] = lower[c * 2 + 1] - ny / n * 0.0006
            bands.lower[k * 2] = lower[c * 2] + nx / n * rise
            bands.lower[k * 2 + 1] = lower[c * 2 + 1] + ny / n * rise
        for k in irange(spec.bands):
            z = lerp(-H * 0.36, H * 0.36, div(k, spec.bands - 1))
            bands.write(z - 0.0035, z + 0.0035, k)

    INK = 0.00018
    # Gatherings: a few leaves of each half traced round the head, tail and curved fore-edge.
    p0 = [0, 0, 0]
    trimmed = min(0.00042, max(0.00022, thick * 0.012))

    def hairline(z):
        # From p0 to p3 on the head or tail, facing outward.
        dx0 = p3[0] - p0[0]
        dy0 = p3[1] - p0[1]
        n = (got if truthy(got := math.hypot(dx0, dy0)) else 1) / trimmed
        flip = -1 if z < 0 else 1
        dx = -dy0 / n * flip
        dy = dx0 / n * flip
        v = edges.corners
        v[0] = p0[0] - dx
        v[1] = p0[1] - dy
        v[3] = p3[0] - dx
        v[4] = p3[1] - dy
        v[6] = p3[0] + dx
        v[7] = p3[1] + dy
        v[9] = p0[0] + dx
        v[10] = p0[1] + dy
        v[2] = set_item(v, 5, set_item(v, 8, set_item(v, 11, z)))
        edges.push()

    def edgesOf(side):
        t = tR if side > 0 else tL
        count = min(8, max(3, math.floor(t / 0.0012)))
        steps = 5 if beta > 0.02 else 0
        for k in range(1, count + 1):
            r = t * k / (count + 1)
            endL = W - foreRecess(side, r)
            for face in range(-1, 1 + 1, 2):
                for i in range(steps + 1):
                    from_ = p0 if side > 0 else p3
                    to = p3 if side > 0 else p0
                    sheetPoint(side, r, div(beta * r * i, steps) if steps else 0, from_)
                    sheetPoint(side, r, div(beta * r * (i + 1), steps) if i < steps else endL, to)
                    hairline(face * (H / 2 + INK))
            sheetPoint(side, r, endL + INK, p3)
            ux = side * math.cos(beta) * trimmed
            uy = math.sin(beta) * trimmed
            v = edges.corners
            v[0] = set_item(v, 3, p3[0] + ux)
            v[1] = set_item(v, 4, p3[1] - uy)
            v[6] = set_item(v, 9, p3[0] - ux)
            v[7] = set_item(v, 10, p3[1] + uy)
            v[2] = set_item(v, 11, side * H / 2)
            v[5] = set_item(v, 8, -side * H / 2)
            edges.push()

    setTone(edges, gather)

    pages = [pageLayout(spec.print, side, W, H) for side in [1, -1, 1, -1]]
    seenAt = [Obj(beta=math.nan, t=math.nan, page=math.nan) for _ in pages]
    spot = Float64Array(3)

    # Standing page: the bar follows the shoulder of the block, then runs straight.
    def printPage(i, page):
        side = -1 if i else 1
        t = tR if side > 0 else tL
        seen = seenAt[i]
        want = page if page < spec.leaves * 2 else -1
        if seen.page == want and seen.beta == beta and seen.t == t:
            return
        seen.page = want
        seen.beta = beta
        seen.t = t
        layer = printed[i]
        layout = pages[i]
        v = layer.corners
        layout.show(want)
        layer.begin()
        for k in irange(layout.count):
            o = k * 5
            x0 = layout.bars[o]
            x1 = layout.bars[o + 1]
            z = layout.bars[o + 2] - H / 2
            hz = layout.bars[o + 3] / 2
            setTone(layer, tones[int(layout.bars[o + 4])])
            parts = 4 if x0 < beta * t else 1
            for j in range(parts):
                # The ink lies a hair above the outermost leaf, on the arc concentric with it.
                sheetPoint(side, t + INK, x0 + (x1 - x0) * j / parts + beta * INK, p0)
                sheetPoint(side, t + INK, x0 + (x1 - x0) * (j + 1) / parts + beta * INK, p3)
                v[0] = set_item(v, 9, p0[0])
                v[1] = set_item(v, 10, p0[1])
                v[3] = set_item(v, 6, p3[0])
                v[4] = set_item(v, 7, p3[1])
                v[2] = set_item(v, 5, z + hz)
                v[8] = set_item(v, 11, z - hz)
                layer.push()
        layer.end()

    # Turning leaf: corners are read from the drawn sheet, one side up, the other down.
    def printLeaf(i, page):
        layer = printed[i]
        layout = pages[i]
        v = layer.corners
        lift = INK if i == 2 else -INK
        layout.show(page if page < spec.leaves * 2 else -1)
        layer.begin()
        for k in irange(layout.count):
            o = k * 5
            x0 = layout.bars[o]
            x1 = layout.bars[o + 1]
            mid = 1 - div(layout.bars[o + 2], H)
            hv = div(layout.bars[o + 3] / 2, H)
            setTone(layer, tones[int(layout.bars[o + 4])])
            for j in range(2):
                for c in range(4):
                    far = c == 1 or c == 2
                    spot[0] = x0 + (x1 - x0) * (j + 1 if far else j) / 2
                    spot[1] = mid - hv if c < 2 else mid + hv
                    spot[2] = lift
                    leaf.sample(spot)
                    v[c * 3] = spot[0]
                    v[c * 3 + 1] = spot[1]
                    v[c * 3 + 2] = spot[2]
                layer.push()
        layer.end()

    def fillShape():
        gap = 0.0004
        shape.right = HALF - beta
        shape.left = HALF + beta
        shape.arcRight = beta * (tR + gap)
        shape.arcLeft = beta * (tL + gap)

    def node(o, x, y=undefined, angle=undefined):
        o.position.set(x, y, 0)
        o.rotation.z = angle

    def draw(*_):
        nonlocal beta, tL, tR
        beta = clamp(s.open, 0, spec.maxOpen) / 2
        progress = s.turn if s.theta is None else s.rho / PI
        passed = clamp(div(s.turned + progress, spec.leaves), 0, 1)
        # An endpaper always stays with each board.
        least = min(0.0004, thick * 0.1)
        tL = lerp(least, thick - least, passed)
        tR = thick - tL
        fillBlock(right, 1)
        fillBlock(left, -1)
        fillCasing()
        edges.begin()
        edgesOf(1)
        edgesOf(-1)
        edges.end()
        sb = math.sin(beta)
        cb = math.cos(beta)
        node(coverRight, tR, 0, HALF - beta)
        node(coverLeft, -tL, 0, HALF + beta)
        node(pageRight, tR - tR * cb - tR * sb * sb, tR * sb - tR * sb * cb, HALF - beta)
        node(pageLeft, -tL + tL * cb + tL * sb * sb, tL * sb - tL * sb * cb, beta - HALF)

        tilt = (beta - HALF) * (1 - s.held)
        spread.rotation.z = tilt
        # Lying down, the back cover never moves; held, the spine stays under the hand.
        spread.position.set(lerp(-tR * sb, (tL - tR) / 2, s.held), lerp(board + tR * cb, board + spec.round * cb,
            s.held), 0)

        fillShape()
        active = beta > 0.15 and progress > 1e-4 and progress < 1 - 1e-4
        # Drawn even while hidden, so no earlier shape lingers in its buffer.
        if s.theta is None:
            leaf.pose(s.turn, shape)
        else:
            leaf.poseCone(s.theta, s.rho, s.apexY, shape)
        leaf.pointAt(0.92 * W, 0.86, p3)
        pageCorner.position.set(p3[0], p3[1], p3[2])
        leaf.mesh.visible = active
        n = s.turned
        seen = beta > 0.05
        landed = progress >= 1 - 1e-4
        printPage(0, 2 * n + (2 if active or landed else 0) if seen else -1)
        printPage(1, 2 * n - 1 + (2 if landed else 0) if seen else -1)
        printLeaf(2, 2 * n if active else -1)
        printLeaf(3, 2 * n + 1 if active else -1)
        live.openAngle = 2 * beta
        live.leaf = n + progress
        live.thicknessLeft = tL
        live.thicknessRight = tR
        live.page = 2 * n

    cornerOut = T.Vector3()
    def setOpen(angle=undefined, *_):
        if angle is undefined:
            angle = 0
        a = clamp(angle, 0, spec.maxOpen)
        if a != s.open:
            s.open = a
            draw()
    def setCoverOpen(u=undefined, *_):
        if u is undefined:
            u = 0
        api.setOpen(clamp(u, 0, 1) * spec.maxOpen)
    def setReading(position=undefined, *_):
        if position is undefined:
            position = 0
        x = clamp(position, 0, spec.leaves - 1)
        turned = math.floor(x + 1e-9)
        turn = max(0, x - turned)
        if s.turned == turned and s.turn == turn and s.theta is None:
            return
        s.turned = turned
        s.turn = turn
        s.theta = None
        draw()
    def setPageTurn(u=undefined, *_):
        if u is undefined:
            u = 0
        t = clamp(u, 0, 1)
        if s.turn != t or s.theta is not None:
            s.turn = t
            s.theta = None
            draw()
    def setConicalPage(theta, rho, apexY, *_):
        if s.theta == theta and s.rho == rho and s.apexY == apexY:
            return
        s.theta = theta
        s.rho = clamp(rho, 0, PI)
        s.apexY = apexY
        draw()
    def setHeld(u=undefined, *_):
        if u is undefined:
            u = 0
        h = clamp(u, 0, 1)
        if h != s.held:
            s.held = h
            draw()
    def leafPoint(l, v, out=undefined, *_):
        if out is undefined:
            out = T.Vector3()
        leaf.pointAt(clamp(l, 0, W), clamp(v, 0, 1), p3)
        spread.updateWorldMatrix(True, False)
        return out.fromArray(p3).applyMatrix4(spread.matrixWorld)
    def getLeafCornerWorld(u, out=undefined, *_):
        if out is undefined:
            out = cornerOut
        fillShape()
        leaf.pose(clamp(u, 0, 1), shape, False)
        at = leaf.pointAt(0.92 * W, 0.86, p3)
        spread.updateWorldMatrix(True, False)
        out.set(at[0], at[1], at[2]).applyMatrix4(spread.matrixWorld)
        if s.theta is None:
            leaf.pose(s.turn, shape, False)
        else:
            leaf.poseCone(s.theta, s.rho, s.apexY, shape, False)
        return out
    api = Obj(setOpen=setOpen, setCoverOpen=setCoverOpen, setReading=setReading, setPageTurn=setPageTurn,
        setConicalPage=setConicalPage, setHeld=setHeld, leafPoint=leafPoint, getLeafCornerWorld=getLeafCornerWorld)

    draw()
    w, d, h = take(codexSize(spec), 3)
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), held=bool(opts.held), com="measured"), bodySpec(g,
        WRITTEN_VARIANTS[id]), stackTop=Obj(y=h, rect=Obj(minX=0, maxX=W, minZ=-H / 2, maxZ=H / 2), kind="book")))
    tagAnchors(g, Obj(page=Obj(node=pageRight, at=[0, 0, 0], x=[1, 0, 0], y=[0, 1, 0], z=[0, 0, 1], leafWidth=W,
        leafHeight=H, grammage=spec.grammage, stiffness=spec.stiffness, openAngle=spec.maxOpen if nil(opts.open)
        else opts.open), grips=[Obj(node=spread, at=[0, -board, H * 0.08], y=[0, 0, 1], z=[0, -1, 0], radius=max(0.006,
        thick / 2), length=min(0.09, H * 0.5), hands=1, role="support", handPose="book_hold", name="spine"),
        Obj(node=coverLeft, at=[W * 0.86, board, H * 0.12], y=[0, 0, 1], z=[0, 1, 0], radius=0.01, length=min(0.09,
        H * 0.5), hands=2, role="support", handPose="book_hold", name="left"), Obj(node=coverRight, at=[W * 0.86,
        -board, H * 0.12], y=[0, 0, 1], z=[0, -1, 0], radius=0.01, length=min(0.09, H * 0.5), hands=2, role="support",
        handPose="book_hold", name="right"), Obj(node=coverRight, at=[W + over, thick / 2, 0], y=[0, 0, 1], z=[1, 0, 0],
        radius=h / 2, length=min(0.1, H * 0.6), hands=1, role="support", handPose="book_hold", name="foreEdge")]))
    api.setReading(spec.leaves * 0.42 if nil(opts.reading) else opts.reading)
    api.setHeld(1 if opts.held else 0)
    api.setOpen(default(opts.open, 0))
    if opts.open:
        refreshPropGeometry(g)
    lines = []
    if get(spec.print, "ruled"):
        def fn(x0=undefined, x1=undefined, z=undefined, _=undefined, tone=undefined, *_rest):
            if tone == 2:
                lines.append(Obj(x0=x0, z=z - H / 2, length=x1 - x0))
        layoutPage(spec.print, 0, 1, W, H, fn)
    return expose(g, api, Obj(pageRight=pageRight, pageLeft=pageLeft, page=pageRight, pageCorner=pageCorner,
        turningLeaf=spread, coverEdge=coverEdge, coverRight=coverRight, coverLeft=coverLeft, spread=spread),
        Obj(width=w, depth=d, height=h, pageWidth=W, pageDepth=H, maxOpen=spec.maxOpen, staysOpen=spec.maxOpen > 3,
        lines=lines, book=live, paper=Obj(leaves=spec.leaves, pages=spec.leaves * 2, leafWidth=W, leafHeight=H,
        grammage=spec.grammage, caliper=spec.caliper, stiffness=spec.stiffness, cover=codexMass(spec).cover), curl=curl,
        turn=Obj(reach=0.65, separate=1.3, sweep=[0.4, 0.75], smooth=[0.5, 0.75], back=0.8),
        use=Obj(viewingDistance=[0.4, 0.5, 0.7], hands=2,
        posture="on a desk or lectern, trunk 15-25 degrees forward, both hands flat on the page edges") if h > 0.06
        or W > 0.25 else Obj(viewingDistance=[0.32, 0.4, 0.5], hands=2 if W > 0.14 else 1,
        posture="one hand under the spine with the thumb in the gutter, or both covers held; the free hand turns")))

# ── Coil notebook ────────────────────────────────────────────────────────────
COIL = Obj(leaf=[0.21, 0.297], leaves=80, grammage=0.07, caliper=9e-5, stiffness=BOOK_D, cover=0.0007, back=0.0012,
    wire=0.0006, clear=0.0014, print=Obj(ruled=True, lines=31, inner=0.17, outer=0.04, head=0.09, foot=0.05,
    accent=True))

def createCoilNotebook(K, parent, opts=undefined, *_):
    """Wire-bound notebook. `setOpen(angle)` carries the front cover and the turned leaves round the
    coil: pi lies flat, 2 pi is folded back underneath. While a fold passes below the desk plane the
    whole notebook rises by as much as it needs, as it would in the hand.
    """
    if opts is undefined:
        opts = Obj()
    spec = COIL
    W, H = take(spec.leaf, 2)
    name = uid("CoilNotebook", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    thick = spec.leaves * spec.caliper
    total = thick + spec.cover + spec.back
    radius = total / 2 + spec.clear
    y0 = radius + spec.wire - total / 2
    axis = y0 + total / 2
    inset = 0.006
    body = K.dynamic(g, f"{js_text(name)}.body")
    def slab(p, material, part=undefined, height=undefined, *_):
        o = K.box(p, material, W / 2 + inset - 0.003, 0, 0, W, 1, H)
        o.scale.y = height
        o.name = f"{js_text(name)}.{js_text(part)}"
        return o
    rightBlock = slab(body, m.white, "block", thick)
    back = slab(body, m.charcoal or m.bookSlate, "cover", spec.back)
    back.position.y = y0 + spec.back / 2
    flap = K.dynamic(body, f"{js_text(name)}.flap", 0, axis, 0)
    leftBlock = slab(flap, m.white, "block", thick / 2)
    front = slab(flap, m.clothBlue, "cover", spec.cover)
    rings = 34
    for i in range(rings):
        ring = K.ring(body, m.steel, 0, axis, lerp(-H / 2 + 0.012, H / 2 - 0.012, div(i, rings - 1)), radius, spec.wire,
            14, 6)
        ring.rotation.set(0, 0, 0)
        ring.name = f"{js_text(name)}.coil"
    page = m.white.clone()
    page.side = T.DoubleSide
    page.name = m.white.name
    leaf = createLeaf(K, body, f"{js_text(name)}.turningLeaf", page, Obj(width=W, height=H,
        curl=leafCurl(spec.stiffness, spec.grammage, W)))
    pageRight = K.anchor(body, f"{js_text(name)}.pageRight")
    pageCorner = K.anchor(body, f"{js_text(name)}.pageCorner")
    rule = T.Color(page.color).lerp(T.Color(K.m.ironGall.color), 0.55)
    margin = T.Color(page.color).lerp(T.Color("#7E3B28"), 0.6)
    lines = []
    ruled = createQuadLayer(K, pageRight, f"{js_text(name)}.print.0", overlay("#FFFFFF"), 64)
    ruled.begin()
    def fn(x0=undefined, x1=undefined, z=undefined, h=undefined, tone=undefined, *_):
        c = margin if tone == 1 else rule
        if tone == 2:
            lines.append(Obj(x0=max(x0, spec.print.inner * W + 0.003), z=z - H / 2, length=x1 - max(x0,
                spec.print.inner * W + 0.003)))
        setTone(ruled, c)
        setBar(ruled, x0, x1, 0.0002, z - H / 2, h)
        ruled.push()
    layoutPage(spec.print, 0, 1, W, H, fn)
    ruled.end()

    s = Obj(open=0, turned=0, turn=0)
    shape = Obj(x=0, y=0, rise=0, right=0, left=PI, arcRight=0, arcLeft=0)
    live = Obj(openAngle=0, leaf=0, rise=0)
    p3 = [0, 0, 0]

    def draw(*_):
        passed = clamp(div(s.turned + s.turn, spec.leaves), 0, 1)
        least = spec.caliper
        tL = lerp(least, thick - least, passed)
        tR = thick - tL
        top = y0 + spec.back + tR
        rightBlock.scale.y = tR
        rightBlock.position.y = y0 + spec.back + tR / 2
        leftBlock.scale.y = tL
        # Stacked height of the flap over the coil axis; it slides round the wire past the flat.
        under = smooth((s.open - PI) / PI)
        flapT = tL + spec.cover
        base = lerp(top - axis, -flapT - (axis - y0) - 0.0002, under)
        leftBlock.position.y = base + tL / 2
        front.position.y = base + tL + spec.cover / 2
        flap.rotation.z = s.open
        # Lowest corner of the flap decides how far the notebook has to be lifted.
        low = 0
        reach = W + inset - 0.003
        for i in range(4):
            x = reach if u32(i) & 1 else inset - 0.003
            y = base + (flapT if u32(i) & 2 else 0)
            low = min(low, axis + x * math.sin(s.open) + y * math.cos(s.open))
        rise = -low if s.open > PI + 1e-6 else 0
        body.position.y = rise
        pageRight.position.set(inset - 0.003, top, 0)
        shape.x = 0
        shape.y = lerp(top, y0 + spec.cover + tL, s.turn) + 0.0004
        active = s.open > PI - 0.4 and s.open < PI + 0.4 and s.turn > 1e-4 and s.turn < 1 - 1e-4
        leaf.pose(s.turn, shape)
        leaf.mesh.visible = active
        leaf.pointAt(0.92 * W, 0.86, p3)
        pageCorner.position.fromArray(p3)
        live.openAngle = s.open
        live.leaf = s.turned + s.turn
        live.rise = rise

    corner = T.Vector3()
    def setOpen(angle=undefined, *_):
        if angle is undefined:
            angle = 0
        a = clamp(angle, 0, 2 * PI)
        if a != s.open:
            s.open = a
            draw()
    def setCoverOpen(u=undefined, *_):
        if u is undefined:
            u = 0
        api.setOpen(clamp(u, 0, 1) * PI)
    def setReading(position=undefined, *_):
        if position is undefined:
            position = 0
        x = clamp(position, 0, spec.leaves - 1)
        turned = math.floor(x + 1e-9)
        turn = max(0, x - turned)
        if s.turned != turned or s.turn != turn:
            s.turned = turned
            s.turn = turn
            draw()
    def setPageTurn(u=undefined, *_):
        if u is undefined:
            u = 0
        t = clamp(u, 0, 1)
        if s.turn != t:
            s.turn = t
            draw()
    def getLeafCornerWorld(u, out=undefined, *_):
        if out is undefined:
            out = corner
        leaf.pose(clamp(u, 0, 1), shape, False)
        at = leaf.pointAt(0.92 * W, 0.86, p3)
        body.updateWorldMatrix(True, False)
        out.set(at[0], at[1], at[2]).applyMatrix4(body.matrixWorld)
        leaf.pose(s.turn, shape, False)
        return out
    def leafPoint(l, v, out=undefined, *_):
        if out is undefined:
            out = T.Vector3()
        leaf.pointAt(clamp(l, 0, W), clamp(v, 0, 1), p3)
        body.updateWorldMatrix(True, False)
        return out.fromArray(p3).applyMatrix4(body.matrixWorld)
    api = Obj(setOpen=setOpen, setCoverOpen=setCoverOpen, setReading=setReading, setPageTurn=setPageTurn,
        getLeafCornerWorld=getLeafCornerWorld, leafPoint=leafPoint)
    draw()
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), com="measured"), bodySpec(g,
        WRITTEN_VARIANTS["book.coil_notebook"])))
    tagAnchors(g, Obj(page=Obj(node=pageRight, at=[0, 0, 0], x=[1, 0, 0], y=[0, 1, 0], z=[0, 0, 1], leafWidth=W,
        leafHeight=H, grammage=spec.grammage, stiffness=spec.stiffness, openAngle=PI), grips=[Obj(node=body,
        at=[W + inset - 0.003, axis, H * 0.2], y=[0, 0, 1], z=[1, 0, 0], radius=0.008, length=0.09, hands=1,
        role="support", handPose="book_hold", name="foreEdge"), Obj(node=body, at=[W * 0.5, y0, H / 2 - 0.05], y=[1, 0,
        0], z=[0, -1, 0], radius=0.01, length=0.09, hands=1, role="support", handPose="rest_flat", name="under")]))
    api.setReading(default(opts.reading, 24))
    api.setOpen(default(opts.open, 0))
    if opts.open:
        refreshPropGeometry(g)
    return expose(g, api, Obj(pageRight=pageRight, page=pageRight, pageCorner=pageCorner, turningLeaf=body, flap=flap),
        Obj(pageWidth=W, pageDepth=H, maxOpen=2 * PI, lines=lines, book=live, coilRadius=radius,
        paper=Obj(leaves=spec.leaves, pages=spec.leaves * 2, leafWidth=W, leafHeight=H, grammage=spec.grammage,
        caliper=spec.caliper, stiffness=spec.stiffness, cover=coilCover(spec)), use=Obj(viewingDistance=[0.35, 0.42,
        0.5], hands=2, posture="flat on the desk for writing, or folded back and held on the forearm")))

def coilCover(spec):
    return spec.leaf[0] * spec.leaf[1] * (spec.cover + spec.back) * densityOf("cardboard") + 0.02

# ── Pads and loose sheets ────────────────────────────────────────────────────
SHEAVES = Obj({"book.legal_pad": Obj(leaf=[0.216, 0.356], leaves=50, grammage=0.06, caliper=8.2e-5,
    stiffness=BOOK_D * 0.8, page="canary", top=True, back=0.0009, reading=6, print=Obj(ruled=True, lines=34, inner=0.15,
    outer=0.02, head=0.1, foot=0.03, accent=True)), "book.manuscript_sheets": Obj(leaf=[0.21, 0.297], leaves=32,
    grammage=0.09, caliper=1.15e-4, stiffness=3.8e-4, page="rag", top=False, back=0, reading=0, loose=True,
    print=Obj(ruled=True, lines=24, inner=0.13, outer=0.1, head=0.11, foot=0.07, blank=True))})

def createSheaf(K, parent, opts=undefined, *_):
    """Pile of sheets turned one at a time: over the top edge of a pad, to lie sloping behind it, or
    from a loose pile onto a second one to its left. `setReading` and `setPageTurn` as for a book.
    """
    if opts is undefined:
        opts = Obj()
    id = pick(SHEAVES, opts.variant if truthy(opts.variant) else "legal_pad", "createSheaf")
    spec = SHEAVES[id]
    pageW, pageH = take(spec.leaf, 2)
    # In the turning frame the sheet runs from its bound edge along +X; a pad is turned a quarter.
    W, H = take([pageH, pageW] if spec.top else [pageW, pageH], 2)
    name = uid("Sheaf", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    sheet = m[spec.page]
    thick = spec.leaves * spec.caliper
    turnFrame = K.anchor(g, f"{js_text(name)}.turnFrame", 0, 0, -pageH / 2 if spec.top else 0)
    turnFrame.rotation.y = -HALF if spec.top else 0
    origin = 0 if spec.top else -W / 2
    pile = K.anchor(turnFrame, f"{js_text(name)}.pile", origin, 0, 0)

    block = K.box(pile, sheet, W / 2, 0, 0, W, 1, H)
    block.name = f"{js_text(name)}.block"
    if truthy(spec.back):
        K.boxOn(pile, m.cardboard or m.bookOlive, W / 2, 0, 0, W, spec.back, H).name = f"{js_text(name)}.backing"
        K.boxOn(pile, m.tape, 0.0085, 0.0001, 0, 0.0185, spec.back + thick + 0.0004,
            H + 0.0008).name = f"{js_text(name)}.tape"
    # Loose sheets never lie square: a few strays break the edge of the pile.
    strays = []
    if spec.loose:
        for i in range(4):
            o = K.box(pile, sheet, W / 2 + (hash01("strayx", i) - 0.5) * 0.007, 0, (hash01("strayz", i) - 0.5) * 0.008,
                W, spec.caliper, H)
            o.rotation.y = (hash01("strayr", i) - 0.5) * 0.05
            o.name = f"{js_text(name)}.stray"
            strays.append(o)
    over = K.dynamic(pile, f"{js_text(name)}.over")
    turned = K.box(over, sheet, 0, 0, 0, W, 1, H)
    turned.name = f"{js_text(name)}.turned"
    # Counted as an obstacle only once there are turned sheets lying there.
    turned.userData.nxNoCollide = True
    page = sheet.clone()
    page.side = T.DoubleSide
    page.name = sheet.name
    leaf = createLeaf(K, pile, f"{js_text(name)}.turningLeaf", page, Obj(width=W, height=H,
        curl=leafCurl(spec.stiffness, spec.grammage, W)))
    pageNode = K.anchor(g, f"{js_text(name)}.pageRight")
    pageCorner = K.anchor(pile, f"{js_text(name)}.pageCorner")

    lines = []
    rule = T.Color(sheet.color).lerp(T.Color(K.m.ironGall.color), 0.5)
    margin = T.Color(sheet.color).lerp(T.Color("#7E3B28"), 0.6)
    ruled = createQuadLayer(K, pageNode, f"{js_text(name)}.print.0", overlay("#FFFFFF"), 64)
    ruled.begin()
    def fn(x0=undefined, x1=undefined, z=undefined, h=undefined, tone=undefined, *_):
        c = margin if tone == 1 else rule
        from_ = max(x0, spec.print.inner * pageW + 0.003)
        shift = -pageW / 2 if spec.top else 0
        if tone == 2:
            lines.append(Obj(x0=from_ + shift, z=z - (0 if spec.top else pageH / 2), length=x1 - from_ - 0.006))
        if spec.print.blank:
            return
        setTone(ruled, c)
        setBar(ruled, x0 + shift, x1 + shift, 0.0002, z - (0 if spec.top else pageH / 2), h)
        ruled.push()
    layoutPage(spec.print, 0, 1, pageW, pageH, fn)
    ruled.end()

    s = Obj(turned=0, turn=0)
    shape = Obj(x=0, y=0, rise=0, right=0, left=PI, arcRight=0, arcLeft=0)
    live = Obj(leaf=0, thicknessLeft=0, thicknessRight=0, pageTop=0)
    p3 = [0, 0, 0]

    def draw(*_):
        passed = clamp(div(s.turned + s.turn, spec.leaves), 0, 1)
        tL = max(1e-5, thick * passed)
        tR = max(spec.caliper, thick - tL)
        top = spec.back + tR
        block.scale.y = tR
        block.position.y = spec.back + tR / 2
        for i, o in enumerate(strays):
            o.position.y = tR * (0.18 + i * 0.21)
        turned.visible = s.turned + s.turn > 0.5
        turned.scale.y = tL
        # Over the head of a pad the turned sheets slope from the crease down to the desk.
        slope = math.asin(clamp(div(top, W), 0, 0.5)) if spec.top else 0
        gap = 0 if spec.top else 0.012
        over.position.set(-gap, top if spec.top else 0, 0)
        over.rotation.z = slope
        turned.position.set(-W / 2, (0.0002 if spec.top else 0) + tL / 2, 0)
        shape.x = -gap * smooth(s.turn)
        shape.y = lerp(top, top + tL if spec.top else tL, s.turn) + 0.0003
        shape.left = PI + slope
        shape.arcRight = 0
        shape.arcLeft = 0
        active = s.turn > 1e-4 and s.turn < 1 - 1e-4
        leaf.pose(s.turn, shape)
        leaf.mesh.visible = active
        leaf.pointAt(0.92 * W, 0.86, p3)
        pageCorner.position.fromArray(p3)
        pageNode.position.set(0 if spec.top else origin, top, -pageH / 2 if spec.top else 0)
        live.leaf = s.turned + s.turn
        live.thicknessLeft = tL
        live.thicknessRight = tR
        live.pageTop = top

    corner = T.Vector3()
    def setReading(position=undefined, *_):
        if position is undefined:
            position = 0
        x = clamp(position, 0, spec.leaves - 1)
        n = math.floor(x + 1e-9)
        u = max(0, x - n)
        if s.turned != n or s.turn != u:
            s.turned = n
            s.turn = u
            draw()
    def setPageTurn(u=undefined, *_):
        if u is undefined:
            u = 0
        t = clamp(u, 0, 1)
        if s.turn != t:
            s.turn = t
            draw()
    def getLeafCornerWorld(u, out=undefined, *_):
        if out is undefined:
            out = corner
        leaf.pose(clamp(u, 0, 1), shape, False)
        at = leaf.pointAt(0.92 * W, 0.86, p3)
        pile.updateWorldMatrix(True, False)
        out.set(at[0], at[1], at[2]).applyMatrix4(pile.matrixWorld)
        leaf.pose(s.turn, shape, False)
        return out
    def leafPoint(l, v, out=undefined, *_):
        if out is undefined:
            out = T.Vector3()
        leaf.pointAt(clamp(l, 0, W), clamp(v, 0, 1), p3)
        pile.updateWorldMatrix(True, False)
        return out.fromArray(p3).applyMatrix4(pile.matrixWorld)
    api = Obj(setReading=setReading, setPageTurn=setPageTurn, getLeafCornerWorld=getLeafCornerWorld,
        leafPoint=leafPoint)
    draw()
    turned.visible = False
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), held=bool(opts.held), com="measured"), bodySpec(g,
        WRITTEN_VARIANTS[id])))
    tagAnchors(g, Obj(page=Obj(node=pageNode, at=[0, 0, 0], x=[1, 0, 0], y=[0, 1, 0], z=[0, 0, 1], leafWidth=pageW,
        leafHeight=pageH, grammage=spec.grammage, stiffness=spec.stiffness, openAngle=PI), grips=[Obj(at=[-pageW / 2,
        (thick + spec.back) / 2, pageH * 0.12], y=[0, 0, 1], z=[-1, 0, 0], radius=0.008, length=0.08, hands=2,
        role="support", handPose="book_hold", name="left"), Obj(at=[pageW / 2, (thick + spec.back) / 2, pageH * 0.12],
        y=[0, 0, 1], z=[1, 0, 0], radius=0.008, length=0.08, hands=2, role="support", handPose="book_hold",
        name="right")]))
    api.setReading(spec.reading if nil(opts.reading) else opts.reading)
    if s.turned > 0:
        turned.userData.nxNoCollide = False
        refreshPropGeometry(g)
    return expose(g, api, Obj(pageRight=pageNode, page=pageNode, pageCorner=pageCorner, turningLeaf=pile),
        Obj(pageWidth=pageW, pageDepth=pageH, pageTop=thick + spec.back, lines=lines, book=live,
        boundEdge="head" if spec.top else "none", paper=Obj(leaves=spec.leaves, pages=spec.leaves * 2, leafWidth=pageW,
        leafHeight=pageH, grammage=spec.grammage, caliper=spec.caliper, stiffness=spec.stiffness,
        cover=sheafCover(spec)), use=Obj(viewingDistance=[0.35, 0.42, 0.5], hands=2,
        posture="flat on the desk, forearm across the sheet; the free hand lifts the lower corner and carries it over the top"
        if spec.top
        else "forearms on the desk, free hand steadies the sheet; finished sheets go to the left-hand pile")))

def sheafCover(spec):
    return spec.leaf[0] * spec.leaf[1] * spec.back * densityOf("cardboard") + 0.012 if truthy(spec.back) else 4 * spec.leaf[0] * spec.leaf[1] * spec.grammage

# ── Scrolls ──────────────────────────────────────────────────────────────────
SCROLLS = Obj({"book.papyrus_roll": Obj(length=6.4, height=0.24, grammage=0.16, caliper=2.6e-4, winding=3.4e-4,
    stiffness=4e-3, core=0.007, page="papyrus", column=0.19, gap=0.028, lines=14, seam=0.32),
    "book.parchment_scroll": Obj(length=7.34, height=0.262, grammage=0.26, caliper=2.4e-4, winding=3e-4,
    stiffness=PARCHMENT_D, core=0.008, page="parchment", column=0.115, gap=0.022, lines=22, seam=0.43)})

def rollRadius(length, winding, core):
    """Radius of a roll holding `length` metres around a `core`, one turn every `winding` metres. Hand
    winding leaves air between the turns, so `winding` exceeds the thickness of the sheet.
    """
    return math.sqrt(core * core + winding * max(0, length) / PI)

def createScroll(K, parent, opts=undefined, *_):
    """Horizontal scroll read between two rolls. `setScroll(start, span)` lays `span` metres open from
    `start` metres into the text: the left roll holds `start`, the right roll the rest, so the sheet
    never gains or loses length. `anchors.rollLeft` and `rollRight` follow the rolls.
    """
    if opts is undefined:
        opts = Obj()
    id = pick(SCROLLS, opts.variant if truthy(opts.variant) else "papyrus_roll", "createScroll")
    spec = SCROLLS[id]
    L, H, caliper, winding, core = spec.length, spec.height, spec.caliper, spec.winding, spec.core
    name = uid("Scroll", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    sheet = m[spec.page]
    dark = K.mat(T.Color(sheet.color).lerp(T.Color("#1C140D"), 0.55), 0.95, 0, Obj(name="rollHollow"))
    def roll(side):
        o = K.dynamic(g, f"{js_text(name)}.roll.{js_text(side)}")
        body = K.cyl(o, sheet, 0, 0, 0, 1, H, 40)
        body.rotation.x = HALF
        body.name = f"{js_text(name)}.roll"
        # Turns of the sheet read as two fine steps on each end, round a dark hollow.
        ends = K.dynamic(o, f"{js_text(name)}.ends.{js_text(side)}")
        for z in [-1, 1]:
            hollow = K.cyl(ends, dark, 0, 0, z * (H / 2 + 0.0004), core * 0.8, 0.0012, 20)
            hollow.rotation.x = HALF
            hollow.name = f"{js_text(name)}.hollow"
        return Obj(o=o, body=body, ends=ends)
    rolls = [roll("left"), roll("right")]
    flat = K.box(g, sheet, 0, caliper / 2, 0, 1, caliper, H)
    flat.name = f"{js_text(name)}.open"
    flat.userData.nxDynamic = True
    # Loose edge that shows on each roll where the sheet comes round.
    def fn(i):
        o = K.box(g, sheet, 0, 0, 0, 0.0016, 0.0011, H + 0.0006)
        o.name = f"{js_text(name)}.lip"
        o.userData.nxDynamic = True
        o.userData.nxNoCollide = True
        o.visible = i > 0
        return o
    lip = [fn(v) for v in [0, 1]]

    ink = T.Color(sheet.color).lerp(T.Color(K.m.ink2.color), 0.68)
    rubric = T.Color("#7E3B28")
    seam = T.Color(sheet.color).lerp(T.Color("#3B2A18"), 0.3)
    text = createQuadLayer(K, g, f"{js_text(name)}.print.0", overlay("#FFFFFF"), 900)
    # Eleven columns of `[line, from, to]` triples repeat along the sheet.
    def fn_2(_, c):
        out = []
        for i in irange(spec.lines):
            end = 0.9 + 0.1 * hash01("column", c * 53 + i)
            k = 0
            u = 0
            while u < end - 0.03:
                len_ = min(end - u, 0.1 + 0.2 * hash01("sign", c * 911 + i * 17 + k))
                out.extend([i, u, u + len_])
                u += len_ + 0.03
                k += 1
        return Float64Array(out)
    columns = [fn_2(undefined, i) for i in range(11)]

    # Bar between two places along the sheet, cut off at the edges of the open part.
    def bar(from_, to, z, h, *_):
        a = max(from_, s.start)
        b = min(to, s.start + s.span)
        if b - a < 1e-4:
            return
        shift = -s.start - s.span / 2
        setBar(text, a + shift, b + shift, caliper + 0.0002, z, h)
        text.push()

    pageNode = K.anchor(g, f"{js_text(name)}.page")
    s = Obj(start=-1, span=-1)
    live = Obj(start=0, span=0, left=0, right=L, radiusLeft=core, radiusRight=0, length=L)

    def draw(*_):
        start, span = s.start, s.span
        rest = L - start - span
        rl = rollRadius(start, winding, core)
        rr = rollRadius(rest, winding, core)
        half = span / 2
        def place(r=undefined, x=undefined, radius=undefined, held=undefined, *_):
            r.o.position.set(x, radius + (caliper if span > 0 else 0), 0)
            drawn = radius if held else 1e-4
            r.body.scale.set(drawn, 1, drawn)
            r.o.visible = held
        # A roll thinner than one turn round the core has not begun: its end simply lies flat.
        place(rolls[0], -half, rl, start > 2 * PI * core * 0.5)
        place(rolls[1], half, rr, rest > 2 * PI * core * 0.5)
        flat.visible = span > 1e-4
        flat.scale.x = max(1e-4, span)
        turnsL = div(start, PI * (rl + core))
        turnsR = div(rest, PI * (rr + core))
        rolls[0].ends.rotation.z = -2 * PI * rem(turnsL, 1)
        rolls[1].ends.rotation.z = 2 * PI * rem(turnsR, 1)
        lip[0].visible = False
        lip[1].visible = span < 1e-4
        lip[1].position.set(rr * 0.72, 2 * rr * 0.848, 0)
        lip[1].rotation.z = -0.77

        text.begin()
        if span > 0.01:
            pitch = spec.column + spec.gap
            setTone(text, seam)
            i = max(1, math.floor(div(start, spec.seam)))
            while i * spec.seam < start + span:
                bar(i * spec.seam - 0.0009, i * spec.seam + 0.0009, 0, H * 0.995)
                i += 1
            band = H * 0.76
            line = div(band, spec.lines)
            c = max(0, math.floor(div(start - 0.06, pitch)))
            while 0.06 + c * pitch < start + span:
                x0 = 0.06 + c * pitch
                words = columns[rem(c, len(columns))]
                for k in range(0, len(words), 3):
                    i = words[k]
                    if k == 0 or i != js_at(words, k - 3):
                        setTone(text, rubric if i == 0 and rem(c, 3) == 0 else ink)
                    bar(x0 + words[k + 1] * spec.column, x0 + words[k + 2] * spec.column, -band / 2 + (i + 0.5) * line,
                        line * 0.4)
                c += 1
        text.end()
        pageNode.position.set(-half, caliper, 0)
        live.start = start
        live.span = span
        live.left = start
        live.right = rest
        live.radiusLeft = rl
        live.radiusRight = rr

    def setScroll(start=undefined, span=undefined, *_):
        if start is undefined:
            start = 0
        if span is undefined:
            span = 0
        w = clamp(span, 0, L)
        a = clamp(start, 0, L - w)
        if a == s.start and w == s.span:
            return
        s.start = a
        s.span = w
        draw()
    api = Obj(setScroll=setScroll)
    api.setScroll(0, 0)
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), held=bool(opts.held), com="measured"), bodySpec(g,
        WRITTEN_VARIANTS[id])))
    tagAnchors(g, Obj(page=Obj(node=pageNode, at=[0, 0, 0], x=[1, 0, 0], y=[0, 1, 0], z=[0, 0, 1], leafWidth=L,
        leafHeight=H, grammage=spec.grammage, stiffness=spec.stiffness, openAngle=PI), grips=[Obj(node=rolls[1].o,
        at=[0, 0, H * 0.18], y=[0, 0, 1], z=[1, 0, 0], radius=rollRadius(L, winding, core), length=0.09, hands=2,
        role="support", handPose="cup_cradle", name="rightRoll"), Obj(node=rolls[0].o, at=[0, 0, H * 0.18], y=[0, 0, 1],
        z=[-1, 0, 0], radius=rollRadius(L / 2, winding, core), length=0.09, hands=2, role="support",
        handPose="cup_cradle", name="leftRoll")]))
    if opts.span:
        api.setScroll(default(opts.start, 0), opts.span)
        refreshPropGeometry(g)
    return expose(g, api, Obj(rollLeft=rolls[0].o, rollRight=rolls[1].o, page=pageNode, pageRight=pageNode),
        Obj(length=L, sheetHeight=H, winding=winding, core=core, scroll=live, column=spec.column + spec.gap,
        firstColumn=0.06, paper=Obj(leaves=1, pages=1, leafWidth=L, leafHeight=H, grammage=spec.grammage,
        caliper=caliper, stiffness=spec.stiffness, cover=0), use=Obj(viewingDistance=[0.35, 0.42, 0.55], hands=2,
        posture="both hands on the rolls, palms outward; the sheet keeps its curl and needs holding or weights")))

# ── Newspaper ────────────────────────────────────────────────────────────────
# Loosely folded newsprint: each leaf takes up nearly twice its own thickness.
PAPER = Obj(leaf=[0.3745, 0.597], leaves=24, grammage=0.045, caliper=7e-5, spacing=1.3e-4, stiffness=6e-5)

def createNewspaper(K=undefined, parent=undefined, opts=undefined, *_):
    """Broadsheet. `setUnfold(u)`: 0 folded across the middle, 1 the front page open in full, 2 the centre
    spread laid flat. `setHeld(h)`: 0 lying with natural crease loft and table waves, 1 held by its outer
    edges with sag between the hands and soft newsprint droop. The second fold only opens once the first
    is out, and while the lower half swings from underneath the paper rises clear of the desk.
    """
    if opts is undefined:
        opts = Obj()
    W, H = take(PAPER.leaf, 2)
    leaves = PAPER.leaves
    caliper = PAPER.caliper
    hh = H / 2
    name = uid("Newspaper", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    half = leaves * PAPER.spacing / 2
    body = K.dynamic(g, f"{js_text(name)}.body")
    front = K.dynamic(body, f"{js_text(name)}.front", -W / 2, half, 0)
    NX = 12
    NZ = 8
    swings = []
    # Back (i=0) and front (i=1) halves of the gathering, each hinged at the horizontal cross fold.
    def fn(item, i):
        p, x, y = take(item, 3)
        upper = K.anchor(p, f"{js_text(name)}.upper.{js_text(i)}", x, y, 0)
        upperSlab = createCurvedSlab(K, upper, f"{js_text(name)}.sheet", m.newsprint, NX, NZ)
        # Both lower halves turn about the under side of the cross fold, so the front page ends outermost.
        lower = K.dynamic(p, f"{js_text(name)}.lower.{js_text(i)}", x, -i * half, 0)
        lowerSlab = createCurvedSlab(K, lower, f"{js_text(name)}.sheet", m.newsprint, NX, NZ)
        swings.append(lower)
        return Obj(upper=upper, lower=lower, upperSlab=upperSlab, lowerSlab=lowerSlab, lift=i * half, index=i)
    layers = map_with([[body, -W / 2, 0], [front, 0, 0]], fn)

    ink = T.Color(m.newsprint.color).lerp(T.Color(K.m.ink2.color), 0.62)
    faint = T.Color(m.newsprint.color).lerp(T.Color(K.m.ink2.color), 0.34)
    creaseTone = T.Color(m.newsprint.color).lerp(T.Color("#3B2F22"), 0.14)
    edgeTone = T.Color(m.newsprint.color).lerp(T.Color("#2A2118"), 0.44)
    tones = [ink, faint, creaseTone]
    paint = overlay("#FFFFFF")

    # Pre-build subdivided bar tables per page half so print conforms to the curved sheet with zero alloc.
    def buildPageRecords(pair, pageIndex, up, onTop):
        specs = [[], []]  # [upperBars, lowerBars]
        def pushSeg(halfIdx, x0, x1, z0, z1, toneIdx):
            lx0 = x0 if up else W - x1
            lx1 = x1 if up else W - x0
            nx = max(1, math.ceil((lx1 - lx0) / 0.024))
            nz = max(1, math.ceil((z1 - z0) / 0.024))
            for j in range(nz):
                za = lerp(z0, z1, div(j, nz)) - hh
                zb = lerp(z0, z1, div(j + 1, nz)) - hh
                for i in range(nx):
                    specs[halfIdx].extend([lerp(lx0, lx1, div(i, nx)), lerp(lx0, lx1, div(i + 1, nx)), za, zb, toneIdx])
        def bar(x0, x1, z0, z1, toneIdx=undefined, *_):
            for i in range(2):
                a = max(z0, hh if i else 0)
                b = min(z1, H if i else hh)
                if b - a >= 1e-5:
                    pushSeg(i, x0, x1, a, b, toneIdx)
        u = W / 100
        cols = 5
        colW = (W - 8 * u) / cols
        # Soft crease-shadow depth strips along spine fold (x near 0) and horizontal cross fold (z near hh).
        pushSeg(0, 0.0005, 0.009, 0.004, hh - 0.002, 2)
        pushSeg(1, 0.0005, 0.009, hh + 0.002, H - 0.004, 2)
        pushSeg(0, 0.004, W - 0.004, hh - 0.0055, hh - 0.0005, 2)
        pushSeg(1, 0.004, W - 0.004, hh + 0.0005, hh + 0.0055, 2)
        if pageIndex == 0:
            bar(18 * u, 82 * u, 3.4 * u, 10.4 * u, 0)
            bar(4 * u, 96 * u, 13 * u, 13.4 * u, 0)
        start = 17 * u if pageIndex == 0 else 6 * u
        bar(4 * u, (76 if pageIndex == 0 else 58) * u, start, start + 4.2 * u, 0)
        if pageIndex == 0:
            bar(4 * u, 58 * u, start + 6 * u, start + 9 * u, 0)
        text = start + (12 if pageIndex == 0 else 8) * u
        box = [2, 4.94, text, text + 34 * u] if pageIndex == 0 else [0, 1.94, H * 0.55, H * 0.55 + 30 * u]
        bar(4 * u + box[0] * colW, 4 * u + box[1] * colW, box[2], box[3], 1)
        for c in range(cols):
            z = text
            while z < H - 6 * u:
                if c >= box[0] and c < box[1] and z > box[2] - 2 * u and z < box[3] + 1.4 * u:
                    z += 2.7 * u
                    continue
                if hash01("gap", pageIndex * 7 + c * 131 + iround(z * 900)) > 0.955:
                    z += 2.7 * u
                    continue
                bar(4 * u + c * colW, 4 * u + (c + 0.9 - 0.25 * (1 if hash01("news",
                    c * 71 + iround(z * 1000)) > 0.85 else 0)) * colW, z, z + 0.95 * u, 1)
                z += 2.7 * u
        def fn(halfIdx):
            host = pair.lower if halfIdx else pair.upper
            data = Float64Array(specs[halfIdx])
            quadCount = whole(js_length(data) / 5)
            quadLayer = createQuadLayer(K, host, f"{js_text(name)}.print.{js_text(pageIndex)}.{js_text(halfIdx)}",
                paint, max(16, quadCount))
            return Obj(pair=pair, halfIdx=halfIdx, onTop=onTop, data=data, count=quadCount, layer=quadLayer)
        return [fn(v) for v in [0, 1]]
    pageMeshes = [*buildPageRecords(layers[1], 0, True, True), *buildPageRecords(layers[1], 1, False, False),
        *buildPageRecords(layers[0], 2, True, True)]

    # Layered multi-sheet edge lines along the outer fore-edge and head/foot edges of each half-pack.
    edgeLayers = js_flat([[createQuadLayer(K, pair.lower if halfIdx else pair.upper,
        f"{js_text(name)}.edges.{js_text(pair.index)}.{js_text(halfIdx)}", paint, (NX + NZ) * 4) for halfIdx in [0,
        1]] for pair in layers])

    pageNode = K.anchor(body, f"{js_text(name)}.page", -W / 2, 2 * half, 0)
    live = Obj(unfold=0, held=0, rise=0, width=W, height=hh, crestHeight=2 * half)
    s = Obj(unfold=-1, held=-1)

    # World-up wave, soft fold crest, and held sag/droop evaluated cleanly at (u, v) in [0, 1]^2.
    # Boundary-continuous along both u=0 (spine fold) and v=0 (cross fold) so halves never split.
    def drapeOffset(layerIdx, isLower, u, v, openCross, spreadW, held):
        onTable = 1 - held
        # Residual horizontal cross-fold tent ridge (peaks softly along z = 0 when opened).
        crossRidge = openCross * onTable * 0.0034 * math.exp(-v * 4.8) * (1 - 0.12 * u)
        # Soft vertical spine crease: rounded multi-sheet loft when folded, arch crest when spread open.
        spineFoldLoft = (1 - spreadW) * onTable * (0.0020 if layerIdx else 0.0006) * math.exp(-u * 5.2)
        spineSpreadArch = spreadW * onTable * 0.0068 * math.exp(-u * 4.2) * (1 - 0.12 * v)
        # Gentle broadsheet table waves: soft organic drape & corner lift on the oak surface.
        foldCornerLift = (1 - openCross) * onTable * (0.0018 if layerIdx else 0.0005) * (u * u * 0.65 + 0.35) * (v * v)
        tableWave = openCross * onTable * (0.0028 * math.sin(PI * u) * math.sin(PI * v * 0.88) + 0.0032 * u * u * (0.25
            + 0.75 * v * v) * (0.85 if isLower else 1.08) + (0.0007 * (1 - spreadW) * math.sin(PI * u) if layerIdx
            else 0))
        # Held in two hands at the outer edges: anchored cleanly along the folded spine (u = 0) so both
        # halves stay joined at any dihedral angle, curving toward the reader at the held edges (u = 1)
        # while the free upper corners droop naturally under gravity.
        heldSag = held * (0.024 * spreadW + 0.008 * (1 - spreadW)) * power(u, 1.45) * (0.72 + 0.28 * (1 - v))
        heldDroop = -held * openCross * (0.018 if isLower else 0.064) * power(v, 2.05) * (0.04 + 0.96 * power(u, 0.8))
        heldFoldSoft = held * 0.0025 * math.exp(-u * 5.5) * (1 - spreadW)
        return crossRidge + spineFoldLoft + spineSpreadArch + foldCornerLift + tableWave + heldSag + heldDroop + heldFoldSoft

    def fillSlab(layer, isLower, openCross, spreadW, held, upSign):
        slab = layer.lowerSlab if isLower else layer.upperSlab
        baseY = layer.lift if isLower else 0
        zSign = 1 if isLower else -1
        top, bot, cols = slab.top, slab.bot, slab.cols
        for j in range(NZ + 1):
            z = j / NZ * hh if isLower else -hh + j / NZ * hh
            v = clamp(div(abs(z), hh), 0, 1)
            for i in range(NX + 1):
                u = div(i, NX)
                x = u * W
                hWorld = drapeOffset(layer.index, isLower, u, v, openCross, spreadW, held)
                yOff = baseY + upSign * hWorld
                # Longitudinal foreshortening when upper newsprint edge droops under gravity in the hands.
                droopDrop = held * openCross * (0.006 if isLower else 0.020) * power(v, 2.5)
                zOut = z - zSign * droopDrop
                k = (j * cols + i) * 3
                bot[k] = x
                bot[k + 1] = yOff
                bot[k + 2] = zOut
                top[k] = x
                top[k + 1] = yOff + half
                top[k + 2] = zOut
        slab.write()

    _pt = [0, 0, 0]

    def sampleSlab(slab, x, z, isLower, onTop, liftY, out):
        u = clamp(div(x, W), 0, 1)
        vGrid = clamp(div(z, hh), 0, 1) if isLower else clamp(div(z + hh, hh), 0, 1)
        fi = u * NX
        fj = vGrid * NZ
        i0 = min(NX - 1, math.floor(fi))
        j0 = min(NZ - 1, math.floor(fj))
        ax = fi - i0
        az = fj - j0
        src = slab.top if onTop else slab.bot
        c = slab.cols
        k00 = (j0 * c + i0) * 3
        k10 = k00 + 3
        k01 = k00 + c * 3
        k11 = k01 + 3
        w00 = (1 - ax) * (1 - az)
        w10 = ax * (1 - az)
        w01 = (1 - ax) * az
        w11 = ax * az
        out[0] = src[k00] * w00 + src[k10] * w10 + src[k01] * w01 + src[k11] * w11
        out[1] = src[k00 + 1] * w00 + src[k10 + 1] * w10 + src[k01 + 1] * w01 + src[k11 + 1] * w11 + liftY
        out[2] = src[k00 + 2] * w00 + src[k10 + 2] * w10 + src[k01 + 2] * w01 + src[k11 + 2] * w11

    def redrawPrint():
        for r in range(len(pageMeshes)):
            rec = pageMeshes[r]
            slab = rec.pair.lowerSlab if rec.halfIdx else rec.pair.upperSlab
            liftY = 0.00045 if rec.onTop else -0.00045
            layer, data, count = rec.layer, rec.data, rec.count
            v = layer.corners
            layer.begin()
            for k in irange(count):
                o = k * 5
                x0 = data[o]
                x1 = data[o + 1]
                z0 = data[o + 2]
                z1 = data[o + 3]
                setTone(layer, tones[int(data[o + 4])])
                if rec.onTop:
                    # CCW facing +Y in local slab frame.
                    sampleSlab(slab, x0, z1, rec.halfIdx, True, liftY, _pt)
                    v[0] = _pt[0]
                    v[1] = _pt[1]
                    v[2] = _pt[2]
                    sampleSlab(slab, x1, z1, rec.halfIdx, True, liftY, _pt)
                    v[3] = _pt[0]
                    v[4] = _pt[1]
                    v[5] = _pt[2]
                    sampleSlab(slab, x1, z0, rec.halfIdx, True, liftY, _pt)
                    v[6] = _pt[0]
                    v[7] = _pt[1]
                    v[8] = _pt[2]
                    sampleSlab(slab, x0, z0, rec.halfIdx, True, liftY, _pt)
                    v[9] = _pt[0]
                    v[10] = _pt[1]
                    v[11] = _pt[2]
                else:
                    # CCW facing -Y in local slab frame -> flips to WORLD +Y when front swings open by PI.
                    sampleSlab(slab, x0, z1, rec.halfIdx, False, liftY, _pt)
                    v[0] = _pt[0]
                    v[1] = _pt[1]
                    v[2] = _pt[2]
                    sampleSlab(slab, x0, z0, rec.halfIdx, False, liftY, _pt)
                    v[3] = _pt[0]
                    v[4] = _pt[1]
                    v[5] = _pt[2]
                    sampleSlab(slab, x1, z0, rec.halfIdx, False, liftY, _pt)
                    v[6] = _pt[0]
                    v[7] = _pt[1]
                    v[8] = _pt[2]
                    sampleSlab(slab, x1, z1, rec.halfIdx, False, liftY, _pt)
                    v[9] = _pt[0]
                    v[10] = _pt[1]
                    v[11] = _pt[2]
                layer.push()
            layer.end()
            recomputeNormals(layer.mesh.geometry)
        # Fine multi-sheet edge lines along the fore-edge (i = NX) and outer head/foot edge.
        eIdx = 0
        stripe = half * 0.14
        for li in range(len(layers)):
            for hi in range(2):
                slab = layers[li].lowerSlab if hi else layers[li].upperSlab
                el = edgeLayers[(eIdx := eIdx + 1) - 1]
                v = el.corners
                el.begin()
                setTone(el, edgeTone)
                for line in range(1, 2 + 1):
                    f = div(line, 3)
                    for j in range(NZ):
                        ka = (j * slab.cols + NX) * 3
                        kb = ((j + 1) * slab.cols + NX) * 3
                        ya = lerp(slab.bot[ka + 1], slab.top[ka + 1], f)
                        yb = lerp(slab.bot[kb + 1], slab.top[kb + 1], f)
                        v[0] = slab.bot[ka] + 0.00018
                        v[1] = ya - stripe
                        v[2] = slab.bot[ka + 2]
                        v[3] = slab.bot[kb] + 0.00018
                        v[4] = yb - stripe
                        v[5] = slab.bot[kb + 2]
                        v[6] = slab.bot[kb] + 0.00018
                        v[7] = yb + stripe
                        v[8] = slab.bot[kb + 2]
                        v[9] = slab.bot[ka] + 0.00018
                        v[10] = ya + stripe
                        v[11] = slab.bot[ka + 2]
                        el.push()
                    rowJ = NZ if hi else 0
                    dz = 0.00018 if hi else -0.00018
                    for i in range(NX):
                        ka = (rowJ * slab.cols + i) * 3
                        kb = ka + 3
                        ya = lerp(slab.bot[ka + 1], slab.top[ka + 1], f)
                        yb = lerp(slab.bot[kb + 1], slab.top[kb + 1], f)
                        v[0] = slab.bot[ka]
                        v[1] = ya - stripe
                        v[2] = slab.bot[ka + 2] + dz
                        v[3] = slab.bot[kb]
                        v[4] = yb - stripe
                        v[5] = slab.bot[kb + 2] + dz
                        v[6] = slab.bot[kb]
                        v[7] = yb + stripe
                        v[8] = slab.bot[kb + 2] + dz
                        v[9] = slab.bot[ka]
                        v[10] = ya + stripe
                        v[11] = slab.bot[ka + 2] + dz
                        el.push()
                el.end()
                recomputeNormals(el.mesh.geometry)

    def draw(*_):
        x = s.unfold
        held = s.held
        openCross = smooth(x)
        spreadW = smooth(x - 1)
        down = PI * (1 - openCross)
        # Held open in two hands, the two halves sit in a natural soft V-dihedral (~18 deg) rather than flat.
        over = (PI - 0.32 * held * spreadW) * spreadW
        for l in swings:
            l.rotation.x = down
        front.rotation.z = over

        cDown = math.cos(down)
        cOver = math.cos(over)
        # Keep curved slabs aligned with world-up across both folds; during mid-swing keep slabs nearly flat.
        settledCross = (1 if cDown >= 0 else -1) if abs(cDown) > 0.85 else 0
        settledSpread = (1 if cOver >= 0 else -1) if abs(cOver) > 0.85 else 0
        fillSlab(layers[0], False, openCross, spreadW, held, 1)
        fillSlab(layers[0], True, openCross, spreadW, held, settledCross)
        fillSlab(layers[1], False, openCross, spreadW, held, settledSpread)
        fillSlab(layers[1], True, openCross, spreadW, held, settledSpread * settledCross)
        redrawPrint()

        # Compute exact ground clearance so no part dips below y = 0 at any fold angle on the table.
        baseRise = max(hh * math.sin(down) + 2 * half * max(0, -cDown), 0) if down > 1e-9 else 0
        body.position.y = baseRise
        if held < 0.01:
            # Check lowest Y in body frame analytically across the 4 slabs' extreme fold corners.
            minY = math.inf
            maxY = -math.inf
            def checkSlab(slab, yShift, flipX, flipZ):
                nonlocal minY, maxY
                arrA = slab.bot
                arrB = slab.top
                for k in irange(0, js_length(arrA), 3):
                    for arr in [arrA, arrB]:
                        lx = arr[k]
                        ly = js_at(arr, k + 1)
                        lz = js_at(arr, k + 2)
                        # Local lower swing rotation about X by `down`: y' = ly*cos(down) - lz*sin(down)
                        y1 = ly * cDown - lz * math.sin(down) if flipX else ly
                        y2 = half - (y1 * cOver + lx * math.sin(over)) if flipZ else y1 + yShift
                        if y2 < minY:
                            minY = y2
                        if y2 > maxY:
                            maxY = y2
            checkSlab(layers[0].upperSlab, 0, False, False)
            checkSlab(layers[0].lowerSlab, 0, True, False)
            # front is at y = half, rotated by over about Z: world y = half + lx*sin(over) + y1*cos(over)
            def checkFront(slab, isLower):
                nonlocal minY, maxY
                arrA = slab.bot
                arrB = slab.top
                sDown = math.sin(down)
                sOver = math.sin(over)
                for k in irange(0, js_length(arrA), 3):
                    for arr in [arrA, arrB]:
                        lx = arr[k]
                        ly = js_at(arr, k + 1)
                        lz = js_at(arr, k + 2)
                        y1 = -half + ly * cDown - lz * sDown if isLower else ly
                        y2 = half + lx * sOver + y1 * cOver
                        if y2 < minY:
                            minY = y2
                        if y2 > maxY:
                            maxY = y2
            checkFront(layers[1].upperSlab, False)
            checkFront(layers[1].lowerSlab, True)
            lift = -minY if minY < 0 else 0
            body.position.y = max(baseRise, lift)
            live.crestHeight = maxY - minY
        pageNode.position.y = lerp(2 * half, half, spreadW) + drapeOffset(1, False, 0.5, 0.5, openCross, spreadW, held)
        live.unfold = x
        live.held = held
        live.rise = body.position.y
        live.width = W * (2 if x > 1 else 1)
        live.height = H if x > 0 else hh

    def setUnfold(u=undefined, *_):
        if u is undefined:
            u = 0
        x = clamp(u, 0, 2)
        if x == s.unfold:
            return
        s.unfold = x
        draw()

    def setHeld(u=undefined, *_):
        if u is undefined:
            u = 0
        h = clamp(u, 0, 1)
        if h == s.held:
            return
        s.held = h
        draw()

    s.held = 0
    setUnfold(0)
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), held=bool(opts.held), com="measured"), bodySpec(g,
        WRITTEN_VARIANTS["book.broadsheet_newspaper"])))
    tagAnchors(g, Obj(page=Obj(node=pageNode, at=[0, 0, 0], x=[1, 0, 0], y=[0, 1, 0], z=[0, 0, 1], leafWidth=W,
        leafHeight=H, grammage=PAPER.grammage, stiffness=PAPER.stiffness, openAngle=PI), grips=[Obj(node=front, at=[W,
        half / 2, -H * 0.1], y=[0, 0, 1], z=[1, 0, 0], radius=0.006, length=0.08, hands=2, role="support",
        handPose="book_hold", name="left"), Obj(node=body, at=[W / 2, half / 2, -H * 0.1], y=[0, 0, 1], z=[1, 0, 0],
        radius=0.006, length=0.08, hands=2, role="support", handPose="book_hold", name="right")]))
    setHeld(1 if opts.held else 0)
    setUnfold(default(opts.unfold, 0))
    if opts.unfold or opts.held:
        refreshPropGeometry(g)
    return expose(g, Obj(setUnfold=setUnfold, setHeld=setHeld), Obj(page=pageNode, front=front, lower=swings[1]),
        Obj(pageWidth=W, pageDepth=H, paperState=live, turn=Obj(spread=[1, 1.25], refold=6), paper=Obj(leaves=leaves,
        pages=leaves * 2, leafWidth=W, leafHeight=H, grammage=PAPER.grammage, caliper=caliper,
        stiffness=PAPER.stiffness, cover=0), use=Obj(viewingDistance=[0.4, 0.5, 0.65], hands=2,
        posture="arms abducted, both outer edges held, the whole head scans the wide sheet")))

# ── Tablets ──────────────────────────────────────────────────────────────────
CLAY = Obj({"book.clay_letter": Obj(size=[0.03, 0.049, 0.017], lines=7, wedge=0.0024),
    "book.clay_tablet_large": Obj(size=[0.102, 0.089, 0.036], lines=12, wedge=0.0034)})

def createInscribedClay(K=undefined, parent=undefined, opts=undefined, *_):
    """Pillow-shaped clay tablet, `size` as width, depth and thickness, with impressed wedges in lines."""
    if opts is undefined:
        opts = Obj()
    id = pick(CLAY, opts.variant if truthy(opts.variant) else "clay_letter", "createInscribedClay")
    spec = CLAY[id]
    w, d, h = take(spec.size, 3)
    name = uid("InscribedClay", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    turn = K.group(g)
    turn.rotation.x = -HALF
    r = min(w, d) * 0.2
    step = [[0, 0.8, 0.8], [0.09, 0.9, 1], [0.28, 0.985, 1], [0.5, 1, 1], [0.72, 0.985, 1], [0.91, 0.9, 1], [1, 0.8,
        0.9]]
    loft(K, turn, m.clay, [Obj(z=z * h, w=w * k, h=d * k, r=r * q) for z, k, q in step],
        Obj(crease=1.1)).name = f"{js_text(name)}.body"
    # Each wedge is a sunken triangle with a tail, darker than the face around it.
    paint = T.Color(m.clay.color).lerp(T.Color("#1E140D"), 0.62)
    marks = createQuadLayer(K, g, f"{js_text(name)}.print.0", overlay("#FFFFFF"), 640)
    marks.begin()
    setTone(marks, paint)
    fw = w * 0.74
    fd = d * 0.74
    pitch = div(fd, spec.lines)
    y = h + 0.00012
    for i in irange(spec.lines):
        z = -fd / 2 + (i + 0.5) * pitch
        k = 0
        x = -fw / 2
        while x < fw / 2 - spec.wedge:
            key = i * 61 + k
            long = spec.wedge * (0.9 + 0.9 * hash01("long", key))
            across = hash01("turn", key) > 0.42
            head = min(spec.wedge * 0.72, pitch * 0.42)
            def add(pts=undefined, *_):
                for c, (px, pz, *_) in pairs(pts):
                    marks.corners[c * 3] = px
                    marks.corners[c * 3 + 1] = y
                    marks.corners[c * 3 + 2] = pz
                marks.push()
            if across:
                add([[x, z + head / 2], [x + long * 1.2, z + head * 0.06], [x + long * 1.2, z - head * 0.06], [x,
                    z - head / 2]])
            else:
                add([[x + head * 0.44, z + pitch * 0.42], [x + head * 0.56, z + pitch * 0.42], [x + head,
                    z - pitch * 0.34], [x, z - pitch * 0.34]])
            x += (long * 1.2 if across else head) + spec.wedge * (0.25 + 0.5 * hash01("space", key))
            k += 1
    marks.end()
    pageNode = K.anchor(g, f"{js_text(name)}.page", -w / 2, h, 0)
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), held=bool(opts.held), com="measured"), bodySpec(g,
        WRITTEN_VARIANTS[id])))
    tagAnchors(g, Obj(grips=Obj(at=[0, h * 0.45, d * 0.1], y=[0, 0, 1], z=[0, -1, 0], radius=w / 2, length=min(0.08,
        d * 0.8), hands=1, role="support", handPose="cup_cradle", name="palm")))
    return expose(g, Obj(), Obj(page=pageNode), Obj(width=w, depth=d, thickness=h, face=[fw, fd],
        use=Obj(viewingDistance=[0.25, 0.32, 0.4], hands=1,
        posture="in one palm, turned to the light so the wedges throw shadows")))

WAX = Obj(leaf=[0.149, 0.237, 0.0112], leaves=5, rim=0.013, recess=0.0028)

def createWaxTablets(K, parent, opts=undefined, *_):
    """Polyptych of wood leaves with sunken black wax, laced at the left edge. `setOpen(angle)` swings the
    first leaf over; the facing pair is written on with the pointed end of a stylus, erased with the flat.
    """
    if opts is undefined:
        opts = Obj()
    W, D, t = take(WAX.leaf, 3)
    leaves = WAX.leaves
    rim = WAX.rim
    recess = WAX.recess
    name = uid("WaxTablets", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    wood = m.oak
    pitch = t + 0.0002
    def panel(p, y, waxUp, waxDown, *_):
        core = t - (recess if waxUp else 0) - (recess if waxDown else 0)
        y0 = y + (recess if waxDown else 0)
        K.boxOn(p, wood, W / 2, y0, 0, W, core, D).name = f"{js_text(name)}.panel"
        for on, yb in [[waxUp, y0 + core], [waxDown, y]]:
            if not on:
                continue
            for s in [-1, 1]:
                K.boxOn(p, wood, W / 2, yb, s * (D / 2 - rim / 2), W, recess, rim).name = f"{js_text(name)}.rim"
                K.boxOn(p, wood, W / 2 + s * (W / 2 - rim / 2), yb, 0, rim, recess,
                    D - 2 * rim).name = f"{js_text(name)}.rim"
            K.boxOn(p, m.waxBlack, W / 2, yb + recess * 0.35 if yb == y else yb, 0, W - 2 * rim, recess * 0.65,
                D - 2 * rim).name = f"{js_text(name)}.wax"
    for i in irange(leaves - 1):
        panel(g, i * pitch, i == leaves - 2, False)
    hingeY = (leaves - 1) * pitch
    cover = K.dynamic(g, f"{js_text(name)}.cover", -0.0012, hingeY, 0)
    shift = K.group(cover, 0.0012, 0, 0)
    panel(shift, 0, False, True)
    for z in [-D * 0.28, D * 0.28]:
        loop = K.ring(g, m.leather, -0.0012, leaves * pitch / 2, z, leaves * pitch / 2 - 0.0014, 0.0013, 20, 6)
        loop.rotation.set(0, 0, 0)
        loop.scale.set(0.34, 1, 1)
        loop.name = f"{js_text(name)}.thong"
    max_ = PI
    pageNode = K.anchor(g, f"{js_text(name)}.page", 0, hingeY - 0.0002 - recess * 0.35, 0)
    angle = -1

    def setOpen(a=undefined, *_):
        nonlocal angle
        if a is undefined:
            a = 0
        q = clamp(a, 0, max_)
        if q == angle:
            return
        angle = q
        cover.rotation.z = q

    setOpen(0)
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), com="measured"), bodySpec(g,
        WRITTEN_VARIANTS["book.wax_tablets"])))
    leafMass = div(g.userData.nx.physics.mass, leaves)
    tagAnchors(g, Obj(page=Obj(node=pageNode, at=[0, 0, 0], x=[1, 0, 0], y=[0, 1, 0], z=[0, 0, 1], leafWidth=W,
        leafHeight=D, grammage=div(leafMass, W * D), stiffness=40, openAngle=PI), 
# Looking along the hinge line toward the reader, the free edge comes up and over.
hinge=Obj(at=[-0.0012, hingeY, 0], x=[1, 0, 0], y=[0, 0, -1], z=[0, 1, 0], min=0, max=max_, width=W, mass=leafMass,
    inertia=leafMass * W * W / 3, friction=0.02, name="cover"), grips=[Obj(at=[W, hingeY / 2, 0], y=[0, 0, 1], z=[1, 0,
    0], radius=hingeY / 2, length=0.09, hands=1, role="support", handPose="book_hold", name="foreEdge"), Obj(node=cover,
    at=[W, t / 2, 0], y=[0, 0, 1], z=[1, 0, 0], radius=t / 2, length=0.07, hands=1, role="operate",
    handPose="book_hold", name="cover")]))
    setOpen(default(opts.open, 0))
    if opts.open:
        refreshPropGeometry(g)
    lines = [Obj(x0=rim + 0.006, z=-D / 2 + rim + 0.022 + i * 0.0205, length=W - 2 * rim - 0.012) for i in range(9)]
    return expose(g, Obj(setOpen=setOpen), Obj(page=pageNode, pageRight=pageNode, cover=cover, coverEdge=K.anchor(cover,
        f"{js_text(name)}.coverEdge", W * 0.96, t / 2, 0)), Obj(pageWidth=W, pageDepth=D, waxDepth=recess * 0.65,
        field=[W - 2 * rim, D - 2 * rim], lines=lines, maxOpen=max_, use=Obj(viewingDistance=[0.3, 0.38, 0.5], hands=1,
        posture="on the knee or in the crook of the arm, stylus pressed into the wax")))

# ── Index cards ──────────────────────────────────────────────────────────────
CARDS = Obj(size=[0.127, 0.076, 0.00022], count=360, shown=40, grammage=0.17)

def createIndexCardBox(K, parent, opts=undefined, *_):
    """Oak card box. `setLid(angle)` opens it backward, `setBrowse(i)` tips the cards in front of number
    `i` toward the reader and `setCard(height)` draws that card up by `height` metres.
    """
    if opts is undefined:
        opts = Obj()
    cw, ch = take(CARDS.size, 2)
    name = uid("IndexCardBox", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    wall = 0.008
    w = cw + 0.008 + 2 * wall
    d = 0.205
    h = 0.066
    lidH = 0.03
    K.boxOn(g, m.oak, 0, 0, 0, w, 0.007, d).name = f"{js_text(name)}.floor"
    for s_2 in [-1, 1]:
        K.boxOn(g, m.oak, s_2 * (w / 2 - wall / 2), 0.007, 0, wall, h - 0.007, d).name = f"{js_text(name)}.wall"
        K.boxOn(g, m.oak, 0, 0.007, s_2 * (d / 2 - wall / 2), w - 2 * wall, h - 0.007,
            wall).name = f"{js_text(name)}.wall"
    K.box(g, m.brass, 0, 0.035, d / 2 + 0.0008, 0.052, 0.022, 0.0018).name = f"{js_text(name)}.label"
    K.box(g, m.paper, 0, 0.035, d / 2 + 0.0018, 0.044, 0.014, 0.0008).name = f"{js_text(name)}.label"
    lid = K.dynamic(g, f"{js_text(name)}.lid", 0, h, -d / 2)
    K.boxOn(lid, m.oak, 0, lidH - 0.007, d / 2, w, 0.007, d).name = f"{js_text(name)}.lidTop"
    for s_2 in [-1, 1]:
        K.boxOn(lid, m.oak, s_2 * (w / 2 - wall / 2), 0.0004, d / 2, wall, lidH - 0.0074,
            d).name = f"{js_text(name)}.lidWall"
        K.boxOn(lid, m.oak, 0, 0.0004, d / 2 + s_2 * (d / 2 - wall / 2), w - 2 * wall, lidH - 0.0074,
            wall).name = f"{js_text(name)}.lidWall"
    for s_2 in [-1, 1]:
        K.rod(g, m.brass, [s_2 * 0.045 - 0.014, h, -d / 2 - 0.0016], [s_2 * 0.045 + 0.014, h, -d / 2 - 0.0016], 0.0022,
            10).name = f"{js_text(name)}.hinge"

    # Forty slabs stand for the cards; each leans on the one behind it.
    slabs = []
    per = div(CARDS.count, CARDS.shown)
    run = d - 2 * wall - 0.052
    zBack = -d / 2 + wall + 0.012
    stepZ = div(run, CARDS.shown)
    for i in irange(CARDS.shown):
        o = K.dynamic(g, f"{js_text(name)}.cards.{i}", 0, 0.0072, zBack + i * stepZ)
        guide = i % 8 == 4
        K.boxOn(o, m.clothBlue if guide else m.white, 0, 0, 0, cw, ch, per
            * CARDS.size[2]).name = f"{js_text(name)}.{"guide" if guide else "card"}"
        if guide:
            K.boxOn(o, m.clothBlue, (i32(i / 8) - 2) * 0.023, ch - 0.0005, 0, 0.022, 0.0095,
                0.0009).name = f"{js_text(name)}.tab"
        slabs.append(o)
    s = Obj(browse=-1, card=0)

    def draw(*_):
        pickAt = clamp(div(s.browse, per), 0, CARDS.shown - 1e-6)
        at = math.floor(pickAt)
        for i in range(len(slabs)):
            # Cards ahead of the gap lean forward, the rest lean back against the pile.
            ahead = 0 if s.browse < 0 else clamp(i - pickAt + 0.5, 0, 1)
            slabs[i].rotation.x = lerp(-0.13, 0.36, ahead)
            slabs[i].position.z = zBack + i * stepZ + ahead * 0.018
            slabs[i].position.y = 0.0072 + (s.card if s.browse >= 0 and i == at else 0)

    def setLid(angle=undefined, *_):
        if angle is undefined:
            angle = 0
        lid.rotation.x = -clamp(angle, 0, 1.9)
    def setBrowse(i=undefined, *_):
        if i is undefined:
            i = -1
        if s.browse != i:
            s.browse = i
            draw()
    def setCard(height=undefined, *_):
        if height is undefined:
            height = 0
        c = clamp(height, 0, ch)
        if s.card != c:
            s.card = c
            draw()
    def cardPoint(i=undefined, out=undefined, *_):
        if out is undefined:
            out = T.Vector3()
        o = js_at(slabs, math.floor(clamp(div(i, per), 0, CARDS.shown - 1e-6)))
        o.updateWorldMatrix(True, False)
        return out.set(cw * 0.3, ch, 0).applyMatrix4(o.matrixWorld)
    api = Obj(setLid=setLid, setBrowse=setBrowse, setCard=setCard, cardPoint=cardPoint)
    draw()
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), com="measured"), bodySpec(g,
        WRITTEN_VARIANTS["book.index_card_box"])))
    lidMass = 0.24
    tagAnchors(g, Obj(hinge=Obj(at=[0, h, -d / 2], x=[0, 0, 1], y=[1, 0, 0], min=0, max=1.9, width=d, mass=lidMass,
        inertia=lidMass * d * d / 3, friction=0.05, name="lid"), grips=[Obj(at=[0, 0.03, 0], y=[0, 0, 1], z=[0, -1, 0],
        radius=w / 2, length=0.09, hands=2, role="support", handPose="cup_cradle", name="base"), Obj(node=lid, at=[0,
        lidH / 2, d], y=[1, 0, 0], z=[0, 0, 1], radius=0.012, length=0.06, hands=1, role="operate",
        handPose="book_hold", name="lid")]))
    api.setLid(default(opts.lid, 0))
    api.setBrowse(default(opts.browse, -1))
    if opts.lid or opts.browse is not undefined:
        refreshPropGeometry(g)
    return expose(g, api, Obj(lid=lid), Obj(width=w, depth=d, height=h + lidH, cards=CARDS.count, cardSize=[cw, ch],
        use=Obj(viewingDistance=[0.35, 0.45, 0.6], hands=2,
        posture="one hand holds the place, the fingertips of the other walk the top edges")))

WRITTEN_CATALOG = freeze_data(Obj(createCodex=createCodex, createCoilNotebook=createCoilNotebook,
    createSheaf=createSheaf, createScroll=createScroll, createNewspaper=createNewspaper,
    createInscribedClay=createInscribedClay, createWaxTablets=createWaxTablets, createIndexCardBox=createIndexCardBox))

# Citations used by the written-media rows on top of the shared registry.
WRITTEN_SOURCES = freeze_data(Obj(MET322126="The Metropolitan Museum of Art, object 322126: cuneiform letter, 7th-4th century BCE (3.0 x 4.9 x 1.7 cm)",
    MET321994="The Metropolitan Museum of Art, object 321994: cuneiform tablet, about 157 BCE (10.2 x 8.9 x 3.6 cm)",
    MET473393="The Metropolitan Museum of Art, object 473393: set of wax tablets, Egypt, 500-700 (leaf 14.9 x 23.7 x 1.1 cm)",
    VAM1391971="Victoria and Albert Museum, item O1391971: book of hours, Paris, about 1405-15 (page 15 x 21 cm)",
    VAM1397689="Victoria and Albert Museum, item O1397689: printed folio, London, 1623 (height 33.4 cm, spine 5.5 cm)",
    VAM1827775="Victoria and Albert Museum, item O1827775: bound notebook, 1870-1912 (14 x 21 cm)",
    AMIATINUS="Encyclopaedia entry, Codex Amiatinus (49 x 34 x 18 cm, 34 kg, 1030 leaves; secondary source)",
    PRESS1455="Encyclopaedia entry, two-column Latin Bible printed in Mainz about 1455 (Bodleian copy, leaf 40 x 28.6 cm)",
    ISAIAH="Encyclopaedia entry, Isaiah Scroll (7.34 m of parchment in 17 sheets, 25.3-27 cm high)",
    PAPYRUS="Brooklyn Museum conservation notes, The Egyptian papyrus book (20 sheets to a roll, heights 20-41 cm)",
    UKBOOK="UK trade guide to standard book sizes (A and B format, demy, royal)",
    NEWSFORMAT="Encyclopaedia entry, Newspaper format (broadsheet spread 597 x 749 mm)",
    BULK="Print-production guide, spine width from grammage and bulk (uncoated 1.20-1.22 cm^3/g)"))

def paperRow(opts):
    id = opts.id
    size = opts.size
    kg = opts.kg
    lo = opts.lo
    if lo is undefined:
        lo = kg * 0.75
    hi = opts.hi
    if hi is undefined:
        hi = kg * 1.3
    factory = opts.factory
    src = opts.src
    dimBasis = opts.dimBasis
    if dimBasis is undefined:
        dimBasis = "rec"
    massBasis = opts.massBasis
    if massBasis is undefined:
        massBasis = "calc"
    massSrc = opts.massSrc
    body = opts.body
    row = omit(opts, "id", "size", "kg", "lo", "hi", "factory", "src", "dimBasis", "massBasis", "massSrc", "body")
    return merge(Obj(status="reconstruction", family="book", culture=["european"]), row, id=id, factory=factory,
        options=undefined if factory == "createCoilNotebook" or factory == "createNewspaper"
        or factory == "createWaxTablets" or factory == "createIndexCardBox" else Obj(variant=id), dims=Obj(w=size[0],
        d=size[1], h=size[2], basis=dimBasis, src=src[0]), mass=Obj(value=kg, lo=lo, hi=hi, basis=massBasis,
        src=js_at(src, 0) if nil(massSrc) else massSrc), src=src, body=body)

def codexRow(opts):
    id = opts.id
    row = omit(opts, "id")
    spec = CODICES[id]
    rho = div(spec.grammage, spec.caliper)
    return paperRow(merge(Obj(id=id, form="codex", factory="createCodex", size=codexSize(spec),
        kg=codexMass(spec).total, anchors=["page", "grips"]), row, body=Obj(mesh=Obj(block=Obj(density=rho),
        casing=Obj(material=spec.board.kg), bands=Obj(material="leather"), label=Obj(material="paper"),
        clasp=Obj(material="brass", fill=0.4)))))

def rollSize(spec):
    r = rollRadius(js_length(spec), spec.winding, spec.core)
    return [2 * r, spec.height, 2 * r]

def scrollRow(opts):
    id = opts.id
    row = omit(opts, "id")
    spec = SCROLLS[id]
    r = rollRadius(js_length(spec), spec.winding, spec.core)
    # The hollow is not cut from the model, so the roll carries the sheet's mass over its full disc.
    kg = js_length(spec) * spec.height * spec.grammage
    return paperRow(merge(Obj(id=id, form="scroll", factory="createScroll", size=rollSize(spec), kg=kg, anchors=["page",
        "grips"]), row, body=Obj(mesh=Obj(roll=Obj(density=div(kg, PI * r * r * spec.height)), hollow=Obj(mode="skip"),
        lip=Obj(mode="skip"), open=Obj(mode="skip")))))

def sheafRow(opts):
    id = opts.id
    row = omit(opts, "id")
    spec = SHEAVES[id]
    w, h = take(spec.leaf, 2)
    thick = spec.leaves * spec.caliper
    return paperRow(merge(Obj(id=id, form="loose", factory="createSheaf", size=[w, h, thick + spec.back],
        kg=spec.leaves * w * h * spec.grammage + sheafCover(spec), anchors=["page", "grips"]), row,
        body=Obj(mesh=Obj(block=Obj(density=div(spec.grammage, spec.caliper)), stray=Obj(density=div(spec.grammage,
        spec.caliper)), turned=Obj(mode="skip"), backing=Obj(material="cardboard"), tape=Obj(density=330)))))
cardMass = CARDS.count * CARDS.size[0] * CARDS.size[1] * CARDS.grammage

# Variant rows. Book masses are computed from leaves, grammage and boards, then checked against the model.
WRITTEN_VARIANTS = defineVariants([paperRow(Obj(id="book.clay_letter", form="tablet",
    label="Palm-sized cuneiform letter", factory="createInscribedClay", eraStart=-700, eraEnd=-330,
    culture=["babylonian", "achaemenid"], style="pillow_cuneiform", size=CLAY["book.clay_letter"].size, kg=0.039,
    src=["MET322126"], materials=["clay"], anchors=["grips"], body=Obj(mesh=Obj(body=Obj(material="clay"))))),
    paperRow(Obj(id="book.clay_tablet_large", form="tablet", label="Large cuneiform tablet",
    factory="createInscribedClay", eraStart=-300, eraEnd=-60, culture=["seleucid", "babylonian"],
    style="pillow_cuneiform", size=CLAY["book.clay_tablet_large"].size, kg=0.55, src=["MET321994"], materials=["clay"],
    anchors=["grips"], body=Obj(mesh=Obj(body=Obj(material="clay"))))), paperRow(Obj(id="book.wax_tablets",
    form="tablet", label="Laced set of five wax tablets", factory="createWaxTablets", eraStart=-100, eraEnd=800,
    culture=["roman", "coptic"], style="laced_polyptych", size=[0.16, WAX.leaf[1], 0.057], kg=1.38, src=["MET473393"],
    materials=["oak", "beeswax", "leather"], anchors=["page", "grips", "hinge"],
    body=Obj(mesh=Obj(panel=Obj(material="oak"), rim=Obj(material="oak"), wax=Obj(material="beeswax"),
    thong=Obj(material="leather"))))), scrollRow(Obj(id="book.papyrus_roll", label="Papyrus roll of twenty sheets",
    eraStart=-2500, eraEnd=700, culture=["egyptian", "greek", "roman"], style="unrollered_roll", src=["PAPYRUS"],
    dimBasis="est", materials=["papyrus"])), scrollRow(Obj(id="book.parchment_scroll",
    label="Stitched parchment scroll", eraStart=-200, eraEnd=1500, culture=["judean"], style="stitched_scroll",
    src=["ISAIAH"], materials=["parchment"])), codexRow(Obj(id="book.monumental_codex_700",
    label="Bench-sized parchment codex", eraStart=680, eraEnd=1100, culture=["northumbrian", "european"],
    style="monastic_folio", src=["AMIATINUS"], materials=["parchment", "oak", "leather"])),
    codexRow(Obj(id="book.book_of_hours_1410", label="Book of hours", eraStart=1300, eraEnd=1540, culture=["french",
    "flemish"], style="illuminated_small", src=["VAM1391971", "ASSUMED"], dimBasis="est", materials=["parchment", "oak",
    "leather"])), codexRow(Obj(id="book.press_folio_1455", label="Two-column press folio", eraStart=1454, eraEnd=1520,
    culture=["german"], style="incunable_folio", src=["PRESS1455", "ASSUMED"], dimBasis="est", materials=["paper",
    "oak", "leather"])), codexRow(Obj(id="book.quarto_1600", label="Quarto in limp vellum", eraStart=1550, eraEnd=1700,
    culture=["english", "european"], style="limp_vellum", src=["ASSUMED"], dimBasis="assumed", materials=["paper",
    "parchment"])), codexRow(Obj(id="book.printed_folio_1623", label="Calf-bound printed folio", eraStart=1590,
    eraEnd=1750, culture=["english"], style="calf_folio", src=["VAM1397689", "ASSUMED"], dimBasis="est",
    materials=["paper", "cardboard", "leather"])), codexRow(Obj(id="book.octavo_1720",
    label="Hand-press octavo in calf", eraStart=1660, eraEnd=1830, culture=["european"], style="raised_band_octavo",
    src=["ASSUMED"], dimBasis="assumed", materials=["paper", "cardboard", "leather"])),
    codexRow(Obj(id="book.royal_hardback", label="Cloth-cased royal octavo", eraStart=1900, eraEnd=None,
    culture=["international"], style="cloth_case", src=["UKBOOK", "BULK"], dimBasis="spec", materials=["paper",
    "cardboard"])), codexRow(Obj(id="book.b_format_paperback", label="B-format paperback", eraStart=1970, eraEnd=None,
    culture=["british", "international"], style="perfect_bound", src=["UKBOOK", "BULK"], dimBasis="spec",
    materials=["paper", "cardboard"])), codexRow(Obj(id="book.a_format_paperback", label="A-format pocket paperback",
    eraStart=1935, eraEnd=None, culture=["british", "international"], style="pocket_paperback", src=["UKBOOK", "BULK"],
    dimBasis="spec", materials=["paper", "cardboard"])), codexRow(Obj(id="book.bound_notebook_1900",
    label="Bound ruled notebook", eraStart=1870, eraEnd=None, culture=["british", "european"], style="ruled_casebound",
    src=["VAM1827775", "BULK"], materials=["paper", "cardboard", "leather"])), paperRow(Obj(id="book.coil_notebook",
    form="codex", label="Wire-bound notebook", factory="createCoilNotebook", eraStart=1934, eraEnd=None,
    culture=["international"], style="wire_bound", size=[0.219, 0.297, 0.0131], kg=COIL.leaves * COIL.leaf[0]
    * COIL.leaf[1] * COIL.grammage + coilCover(COIL), src=["ASSUMED", "BULK"], dimBasis="assumed", materials=["paper",
    "cardboard", "steel"], anchors=["page", "grips"], body=Obj(mesh=Obj(block=Obj(density=div(COIL.grammage,
    COIL.caliper)), cover=Obj(material="cardboard"), coil=Obj(material="steel", fill=0.35))))),
    sheafRow(Obj(id="book.legal_pad", label="Yellow legal pad", eraStart=1888, eraEnd=None, culture=["american"],
    style="canary_ruled", src=["ASSUMED", "BULK"], dimBasis="assumed", materials=["paper", "cardboard"])),
    sheafRow(Obj(id="book.manuscript_sheets", label="Loose manuscript sheets", eraStart=1750, eraEnd=None,
    culture=["european", "international"], style="unbound", src=["CARSON1952", "ASSUMED"], dimBasis="assumed",
    materials=["paper"])), paperRow(Obj(id="book.broadsheet_newspaper", form="loose",
    label="Folded broadsheet of 48 pages", factory="createNewspaper", eraStart=1800, eraEnd=None,
    culture=["international"], style="broadsheet", size=[PAPER.leaf[0], PAPER.leaf[1] / 2,
    2 * PAPER.leaves * PAPER.spacing + 0.0016], kg=PAPER.leaves * PAPER.leaf[0] * PAPER.leaf[1] * PAPER.grammage,
    src=["NEWSFORMAT"], materials=["paper"], anchors=["page", "grips"],
    body=Obj(mesh=Obj(sheet=Obj(density=div(PAPER.grammage, PAPER.spacing)))))), paperRow(Obj(id="book.index_card_box",
    label="Oak card-index box", factory="createIndexCardBox", eraStart=1870, eraEnd=1995, culture=["international"],
    style="card_index", size=[0.151, 0.2095, 0.096], kg=1.23, src=["ASSUMED"], dimBasis="assumed", massSrc="ASSUMED",
    materials=["oak", "paper", "brass"], anchors=["grips", "hinge"],
    body=Obj(mesh=Obj(card=Obj(density=div(CARDS.grammage, CARDS.size[2])), guide=Obj(density=div(CARDS.grammage,
    CARDS.size[2])), tab=Obj(material="cardboard"), label=Obj(fill=0.5))),
    note=f"The cards alone weigh {fixed(cardMass, 2)} kg"))], Obj(sources=WRITTEN_SOURCES))
