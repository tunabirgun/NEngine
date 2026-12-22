"""Turn fonts under an open licence into outline modules for `nengine/streetscape`.

Usage: python3 scripts/extract_faces.py <font folder> src/library/streetscape/faces

Contours are stored once and placed by offset, so an accented letter costs only its accent. Letters
that a font lacks are composed from its own base letter and accent. Needs fontTools.
"""
import json
import sys
import unicodedata
from pathlib import Path

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

SRC, OUT = Path(sys.argv[1]), Path(sys.argv[2])
SKIP = {0xD7, 0xF7, 0x132, 0x133, 0x138, 0x13F, 0x140, 0x149, 0x17F}
LATIN = [chr(c) for c in range(0xC0, 0x180) if c not in SKIP] + list("ȘșȚț")
ASCII = [chr(c) for c in range(0x20, 0x7F) if chr(c) not in "`^~_|{}<>\\"]
EXTRA = list("·–—‘’“”„«»¡¿°£€§ẞ")
SPACING = {"\u0300": "`", "\u0301": "´", "\u0302": "ˆ", "\u0303": "˜", "\u0304": "¯", "\u0306": "˘", "\u0307": "˙", "\u0308": "¨", "\u030a": "˚", "\u030b": "˝", "\u030c": "ˇ", "\u0326": ",", "\u0327": "¸", "\u0328": "˛"}
FACES = {
    "blackletter": ("grenzegotisch/GrenzeGotisch[wght].ttf", {"wght": 600}, "Grenze Gotisch SemiBold"),
    "casual": ("caveatbrush/CaveatBrush-Regular.ttf", None, "Caveat Brush"),
    "condensed": ("leaguegothic/LeagueGothic[wdth].ttf", {"wdth": 100}, "League Gothic"),
    "fatserif": ("corben/Corben-Bold.ttf", None, "Corben Bold"),
    "geometric": ("jost/Jost[wght].ttf", {"wght": 600}, "Jost SemiBold"),
    "grotesque": ("archivoblack/ArchivoBlack-Regular.ttf", None, "Archivo Black"),
    "hand": ("mansalva/Mansalva-Regular.ttf", None, "Mansalva"),
    "italic": ("kanit/Kanit-BlackItalic.ttf", None, "Kanit Black Italic"),
    "plate": ("barlowsemicondensed/BarlowSemiCondensed-SemiBold.ttf", None, "Barlow Semi Condensed SemiBold"),
    "roman": ("marcellus/Marcellus-Regular.ttf", None, "Marcellus"),
    "script": ("merienda/Merienda[wght].ttf", {"wght": 800}, "Merienda ExtraBold"),
    "slab": ("bevan/Bevan-Regular.ttf", None, "Bevan"),
    "slabnarrow": ("rokkitt/Rokkitt[wght].ttf", {"wght": 800}, "Rokkitt ExtraBold"),
    "stencil": ("sairastencilone/SairaStencilOne-Regular.ttf", None, "Saira Stencil One"),
}


def outline(glyphs, name, scale):
    """Contours of a glyph as lists of (command, points) in thousandths of the em."""
    pen = DecomposingRecordingPen(glyphs)
    glyphs[name].draw(pen)
    out, cur = [], None
    r = lambda p: (round(p[0] * scale), round(p[1] * scale))
    for op, pts in pen.value:
        if op == "moveTo":
            cur = [("M", [r(pts[0])])]
            out.append(cur)
        elif op == "lineTo":
            cur.append(("L", [r(pts[0])]))
        elif op == "curveTo":
            cur.append(("C", [r(p) for p in pts]))
        elif op == "qCurveTo":
            off, on = list(pts[:-1]), pts[-1]
            if on is None:
                on = ((off[-1][0] + off[0][0]) / 2, (off[-1][1] + off[0][1]) / 2)
                cur = [("M", [r(on)])]
                out.append(cur)
            for i, p in enumerate(off):
                q = on if i == len(off) - 1 else ((p[0] + off[i + 1][0]) / 2, (p[1] + off[i + 1][1]) / 2)
                cur.append(("Q", [r(p), r(q)]))
    return out


def kerning(font, cmap, chars):
    """Horizontal pair adjustments from GPOS, letters only."""
    if "GPOS" not in font:
        return {}
    names, out = {}, {}
    for c in chars:
        if ord(c) in cmap:
            names.setdefault(cmap[ord(c)], c)
    table = font["GPOS"].table
    for li in sorted({i for f in table.FeatureList.FeatureRecord if f.FeatureTag == "kern" for i in f.Feature.LookupListIndex}):
        for st in table.LookupList.Lookup[li].SubTable:
            st = getattr(st, "ExtSubTable", st)
            if st.LookupType != 2:
                continue
            for gi, g1 in enumerate(st.Coverage.glyphs):
                if g1 not in names:
                    continue
                if st.Format == 1:
                    pairs = ((r.SecondGlyph, r.Value1) for r in st.PairSet[gi].PairValueRecord)
                else:
                    rec = st.Class1Record[st.ClassDef1.classDefs.get(g1, 0)].Class2Record
                    pairs = ((g2, rec[st.ClassDef2.classDefs.get(g2, 0)].Value1) for g2 in names)
                for g2, v in pairs:
                    adv = getattr(v, "XAdvance", 0) if v else 0
                    if g2 in names and adv:
                        out.setdefault(names[g1] + names[g2], adv)
    return out


for face, (file, axes, label) in FACES.items():
    font = TTFont(SRC / file)
    if axes:
        font = instancer.instantiateVariableFont(font, axes)
    cmap, glyphs, hmtx = font.getBestCmap(), font.getGlyphSet(), font["hmtx"]
    s = 1000 / font["head"].unitsPerEm
    parts, index, table, composed = [], {}, {}, []

    def store(contours):
        refs = []
        for c in contours:
            x0, y0 = c[0][1][0]
            text = "".join(op + " ".join(f"{x - x0} {y - y0}" for x, y in pts) for op, pts in c)
            if text not in index:
                index[text] = len(parts)
                parts.append(text)
            refs.append([index[text], x0, y0])
        return refs

    def box(name):
        pen = BoundsPen(glyphs)
        glyphs[name].draw(pen)
        return [v * s for v in pen.bounds]

    cap, xh = round(box(cmap[ord("H")])[3]), round(box(cmap[ord("x")])[3])
    for ch in ASCII + LATIN + EXTRA:
        if ord(ch) in cmap:
            name = cmap[ord(ch)]
            table[ch] = [round(hmtx[name][0] * s), store(outline(glyphs, name, s))]
            continue
        d = unicodedata.normalize("NFD", ch)
        if len(d) != 2 or ord(d[0]) not in cmap:
            continue
        base = "ı" if d[0] == "i" and d[1] not in "\u0326\u0327\u0328" else d[0]
        code = ord(d[1]) if ord(d[1]) in cmap else ord(SPACING.get(d[1], "\0"))
        if code not in cmap or ord(base) not in cmap:
            continue
        b, m = box(cmap[ord(base)]), box(cmap[code])
        below = d[1] in "\u0326\u0327\u0328"
        dx = round((b[0] + b[2]) / 2 - (m[0] + m[2]) / 2)
        dy = round(-60 - m[3]) if below else round(max(b[3], xh) + 45 - m[1])
        mark = [[(op, [(x + dx, y + dy) for x, y in pts]) for op, pts in c] for c in outline(glyphs, cmap[code], s)]
        table[ch] = [round(hmtx[cmap[ord(base)]][0] * s), store(outline(glyphs, cmap[ord(base)], s)) + store(mark)]
        composed.append(ch)
    missing = [c for c in LATIN if c not in table]
    assert not missing, (face, "".join(missing))
    kern = {k: round(v * s) for k, v in kerning(font, cmap, ASCII + LATIN).items() if abs(v * s) >= 25 and all(ord(c) < 0x180 for c in k)}
    data = {"cap": cap, "x": xh, "parts": parts, "glyphs": table, "kern": kern}
    head = f"// Outlines of {label}. SIL Open Font License 1.1, see licences/OFL-{file.split('/')[0]}.txt.\n"
    (OUT / f"{face}.js").write_text(head + f"export default {json.dumps(data, ensure_ascii=False, separators=(',', ':'))};\n", encoding="utf-8")
    print(face, len(table), "glyphs, composed", "".join(composed) or "none", (OUT / f"{face}.js").stat().st_size // 1024, "KB")
