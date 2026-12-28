# SPDX-License-Identifier: MIT
# Translated from src/library/artisan_books.js. Do not edit.
"""NEngine Historical Bookbinding Archive & Soulful Book Library (1:1 Metres)

Permanent 14-archetype archive (`ARTISAN_BOOK_ARCHIVE`) spanning Medieval
incunabula through contemporary editions, built from conservation anatomy
(Ligatus Language of Bindings):
  - True convex rounded & backed spine cross-section with pinched French hinge grooves
  - Semicircular 3D raised sewing cords (single & medieval double cords) tapering into joints
  - Sculpted turned leather headcaps tucking over two-tone striped woven endbands
  - Exposed alum-tawed sewing slips & yapp fore-edge lips on Renaissance limp vellum
  - 15 distinct era-dated historical spine grammars (zero repeated cookie-cutter motifs)
  - Strict zero-anachronism `year` / `era` engine + `auditBooksEra(root, year)` gate

All meshes are closed 2-manifolds (`auditManifolds`: 0 open edges, 0 inverted normals)
with verified physical plausibility and interaction anchors.
"""
import math
from ..js import (Obj, RangeError, at, default, div, fields, filter_with, fold, freeze_data, get, includes, irange,
    iround, is_finite, is_number, keys, length, merge, nil, power, rem, take, text, truthy, u32, undefined, whole)
from ..core import three as T
from ..core.math import (clamp, lerp, ease, hashSeed, lcg, sin, cos, pi)
from ..validation.spatial_tags import tagProp, tagSurface
from .common import uid, seat, expose, gripAnchor
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants
from .surface_craft import (SPINE_GRAMMARS, MARBLING_STYLES, computeBandPositions, createBookSpineTexture,
    createBookCoverTexture, createEndbandTexture, createPageEdgesTexture, makeMetalPatinaMaterial,
    createTextileCraftTexture)

# ── 14-Archetype Permanent Historical Bookbinding Archive ───────────────────
ARTISAN_BOOK_SOURCES = freeze_data(Obj(BOOKBINDING_PROPORTIONS="Historical European codex, incunabula, octavo, quarto, and folio bookbinding proportions (Ligatus Language of Bindings)"))

ARTISAN_BOOK_ARCHIVE = freeze_data(Obj(folio_tome=freeze_data(Obj(id="folio_tome",
    label="Medieval oak-board blind-tooled folio with double cords, bosses & clasps", eraStart=1420, eraEnd=1600,
    heirloomYears=120, binding="tooled_leather", coverBinding="tooled_leather", coverStyle="medieval_blind",
    leatherFinish="blind_calf", grammars=["medieval_blind_plain"], bands=[5, 6], doubleCords=True, frenchGroove=True,
    hasBosses=True, hasClasps=True, pageEdge="natural", dims=Obj(h=[0.275, 0.325], d=[0.188, 0.235], t=[0.048,
    0.068]))), medieval_pigskin=freeze_data(Obj(id="medieval_pigskin",
    label="Monastic alum-tawed blind-tooled pigskin volume with clasps", eraStart=1440, eraEnd=1640, heirloomYears=120,
    binding="tooled_leather", coverBinding="tooled_leather", coverStyle="medieval_blind", leatherFinish="pigskin",
    grammars=["medieval_blind_plain"], bands=[4, 5], doubleCords=False, frenchGroove=True, hasBosses=False,
    hasClasps=True, pageEdge="natural", dims=Obj(h=[0.235, 0.305], d=[0.165, 0.215], t=[0.036, 0.058]))),
    vellum_gothic=freeze_data(Obj(id="vellum_gothic",
    label="Limp Renaissance vellum binding with yapp edges & laced sewing slips", eraStart=1450, eraEnd=1835,
    heirloomYears=90, binding="aged_vellum", coverBinding="aged_vellum", coverStyle="plain", leatherFinish="blind_calf",
    grammars=["limp_vellum_ink"], bands=[0, 0], doubleCords=False, frenchGroove=True, hasYapp=True, hasSewingSlips=True,
    pageEdge="natural", dims=Obj(h=[0.195, 0.278], d=[0.140, 0.196], t=[0.024, 0.048]))),
    scholar_calf=freeze_data(Obj(id="scholar_calf", label="Blind-tooled & sprinkled scholar calf (Cambridge panel)",
    eraStart=1580, eraEnd=1865, heirloomYears=95, binding="tooled_leather", coverBinding="tooled_leather",
    coverStyle="cambridge_panel", leatherFinish="sprinkled_calf", grammars=["scholar_blind_unlabelled",
    "scholar_single_skiver"], bands=[5, 5], doubleCords=False, frenchGroove=True, pageEdge="sprinkled",
    dims=Obj(h=[0.195, 0.275], d=[0.138, 0.195], t=[0.026, 0.052]))),
    seme_french_calf=freeze_data(Obj(id="seme_french_calf",
    label="French seme gilt calf with diapered fleurs-de-lis & cord hatching", eraStart=1620, eraEnd=1850,
    heirloomYears=95, binding="tooled_leather", coverBinding="tooled_leather", coverStyle="gilt_frame",
    leatherFinish="blind_calf", grammars=["gilt_extra_seme"], bands=[4, 5], doubleCords=False, frenchGroove=True,
    pageEdge="gilt", dims=Obj(h=[0.205, 0.285], d=[0.142, 0.198], t=[0.028, 0.050]))),
    leather_raised_bands=freeze_data(Obj(id="leather_raised_bands",
    label="Crushed morocco leather with semicircular raised bands & gilt compartments", eraStart=1680, eraEnd=1925,
    heirloomYears=90, binding="tooled_leather", coverBinding="tooled_leather", coverStyle="gilt_frame",
    leatherFinish="morocco", grammars=["gilt_extra_rosette", "gilt_extra_fleur", "gilt_extra_starburst",
    "gilt_extra_urn", "gilt_extra_sprigs"], bands=[4, 5], doubleCords=False, frenchGroove=True, pageEdge="gilt",
    dims=Obj(h=[0.210, 0.295], d=[0.148, 0.205], t=[0.030, 0.056]))),
    half_leather_marbled=freeze_data(Obj(id="half_leather_marbled",
    label="Half-leather binding with corner tips & historical marbled boards", eraStart=1700, eraEnd=1935,
    heirloomYears=95, binding="tooled_leather", coverBinding="marbled_paper", coverStyle="plain",
    leatherFinish="morocco", grammars=["gilt_extra_rosette", "gilt_extra_sprigs", "scholar_single_skiver",
    "hollow_gilt_rules"], bands=[4, 5], doubleCords=False, frenchGroove=True, hasCorners=True, pageEdge="marbled",
    dims=Obj(h=[0.195, 0.268], d=[0.138, 0.188], t=[0.024, 0.046]))),
    quarter_leather_marbled=freeze_data(Obj(id="quarter_leather_marbled",
    label="Quarter-leather spine with combed or stone marbled boards", eraStart=1740, eraEnd=1940, heirloomYears=90,
    binding="tooled_leather", coverBinding="marbled_paper", coverStyle="plain", leatherFinish="blind_calf",
    grammars=["hollow_gilt_rules", "scholar_single_skiver"], bands=[0, 4], doubleCords=False, frenchGroove=True,
    hasCorners=False, pageEdge="natural", dims=Obj(h=[0.185, 0.255], d=[0.130, 0.180], t=[0.020, 0.038]))),
    worn_octavo=freeze_data(Obj(id="worn_octavo",
    label="Slender well-read pocket octavo with rubbed joints & silk ribbon", eraStart=1720, eraEnd=1960,
    heirloomYears=80, binding="tooled_leather", coverBinding="tooled_leather", coverStyle="plain",
    leatherFinish="blind_calf", grammars=["hollow_gilt_rules", "scholar_single_skiver", "scholar_blind_unlabelled"],
    bands=[0, 4], doubleCords=False, frenchGroove=True, pageEdge="natural", dims=Obj(h=[0.155, 0.198], d=[0.115, 0.145],
    t=[0.016, 0.029]))), paper_boards=freeze_data(Obj(id="paper_boards",
    label="Romantic/Regency paper-covered pasteboards with printed paper spine ticket", eraStart=1790, eraEnd=1858,
    heirloomYears=65, binding="paper_boards", coverBinding="paper_boards", coverStyle="plain",
    leatherFinish="blind_calf", grammars=["paper_ticket"], bands=[0, 0], doubleCords=False, frenchGroove=False,
    pageEdge="natural", dims=Obj(h=[0.185, 0.242], d=[0.128, 0.168], t=[0.020, 0.036]))),
    victorian_cloth=freeze_data(Obj(id="victorian_cloth",
    label="Victorian embossed publisher cloth with blind borders & gold spine stamping", eraStart=1825, eraEnd=1908,
    heirloomYears=70, binding="bookcloth", coverBinding="bookcloth", coverStyle="victorian_cloth",
    clothGrains=["ribbed", "diaper", "morocco_cloth"], grammars=["victorian_stamped_cloth"], bands=[0, 0],
    doubleCords=False, frenchGroove=True, pageEdge="natural", dims=Obj(h=[0.185, 0.258], d=[0.128, 0.178], t=[0.022,
    0.044]))), buckram_cloth=freeze_data(Obj(id="buckram_cloth",
    label="Early 20th c. archival woven buckram library hardcover", eraStart=1900, eraEnd=None, heirloomYears=0,
    binding="bookcloth", coverBinding="bookcloth", coverStyle="plain", clothGrains=["buckram"],
    grammars=["library_buckram"], bands=[0, 0], doubleCords=False, frenchGroove=True, pageEdge="natural",
    dims=Obj(h=[0.195, 0.265], d=[0.135, 0.184], t=[0.022, 0.045]))), modern_cloth=freeze_data(Obj(id="modern_cloth",
    label="Post-1925 modern cloth hardcover trade edition", eraStart=1925, eraEnd=None, heirloomYears=0,
    binding="modern_cloth", coverBinding="modern_cloth", coverStyle="modern_graphic", clothGrains=["buckram"],
    grammars=["modern_graphic"], bands=[0, 0], doubleCords=False, frenchGroove=True, pageEdge="natural",
    dims=Obj(h=[0.190, 0.248], d=[0.132, 0.172], t=[0.018, 0.038]))), dust_jacket=freeze_data(Obj(id="dust_jacket",
    label="Contemporary graphic printed dust-jacket hardcover", eraStart=1935, eraEnd=None, heirloomYears=0,
    binding="modern_cloth", coverBinding="modern_cloth", coverStyle="dust_jacket", clothGrains=["buckram"],
    grammars=["modern_graphic"], bands=[0, 0], doubleCords=False, frenchGroove=False, pageEdge="natural",
    dims=Obj(h=[0.195, 0.252], d=[0.135, 0.176], t=[0.020, 0.042])))))

ARTISAN_BOOK_STYLES = freeze_data(keys(ARTISAN_BOOK_ARCHIVE))

# ── Strictly Era-Dated Curated OSS-Safe Titles & Authors ────────────────────
ROMAN_NUMERALS = freeze_data(["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"])

CURATED_TITLES = freeze_data([
# Medieval & Incunabula Latin (1400–1640)
Obj(text="CHRONICA MUNDI", eraStart=1400, eraEnd=1700, kind="classical"), Obj(text="SPECULUM COELI", eraStart=1400,
    eraEnd=1720, kind="classical"), Obj(text="CODEX HERBARIUS", eraStart=1400, eraEnd=1750,
    kind="classical"), Obj(text="DE ANIMA", eraStart=1400, eraEnd=1850, kind="classical"), Obj(text="OPERA OMNIA",
    eraStart=1400, eraEnd=1900, kind="classical"), Obj(text="COMMENTARII", eraStart=1400, eraEnd=1880,
    kind="classical"), Obj(text="EPISTOLAE MORALES", eraStart=1400, eraEnd=1880,
    kind="classical"), Obj(text="DE ARCHITECTURA", eraStart=1400, eraEnd=1900,
    kind="classical"), Obj(text="HISTORIA NATURALIS", eraStart=1400, eraEnd=1880,
    kind="classical"), Obj(text="DE NATURA RERUM", eraStart=1400, eraEnd=1900,
    kind="classical"), Obj(text="ARS BOTANICA", eraStart=1450, eraEnd=1860, kind="classical"), Obj(text="DE HARMONIA",
    eraStart=1440, eraEnd=1850, kind="classical"), Obj(text="ORBIS TERRARUM", eraStart=1470, eraEnd=1860,
    kind="classical"), Obj(text="DE RE METALLICA", eraStart=1556, eraEnd=1880,
    kind="classical"), Obj(text="COSMOGRAPHIA", eraStart=1544, eraEnd=1880,
    kind="classical"), Obj(text="THEATRUM ORBIS", eraStart=1570, eraEnd=1880, kind="classical"), 
# Scientific Revolution & Enlightenment (1600–1890)
Obj(text="ASTRONOMIA NOVA", eraStart=1609, eraEnd=1890, kind="classical"), Obj(text="GEOMETRIA PRACTICA", eraStart=1620,
    eraEnd=1880, kind="classical"), Obj(text="DIALOGI DE MOTU", eraStart=1638, eraEnd=1880,
    kind="classical"), Obj(text="MEDITATIONS", eraStart=1640, eraEnd=None,
    kind="literary"), Obj(text="LEXICON ANTIQUUM", eraStart=1650, eraEnd=1920,
    kind="classical"), Obj(text="TRACTATUS PHYSICUS", eraStart=1660, eraEnd=1890,
    kind="classical"), Obj(text="ATLAS COELESTIS", eraStart=1660, eraEnd=1900,
    kind="classical"), Obj(text="THE HERBALIST", eraStart=1660, eraEnd=1920,
    kind="literary"), Obj(text="PRINCIPIA OPTICA", eraStart=1680, eraEnd=1900,
    kind="classical"), Obj(text="TABULAE SOLARES", eraStart=1680, eraEnd=1900,
    kind="classical"), Obj(text="LIVES OF PAINTERS", eraStart=1680, eraEnd=1930,
    kind="literary"), Obj(text="TREATISE ON LIGHT", eraStart=1690, eraEnd=1920,
    kind="literary"), Obj(text="FABLES IN VERSE", eraStart=1690, eraEnd=1920,
    kind="literary"), Obj(text="MAPS OF ANTIQUITY", eraStart=1700, eraEnd=1930,
    kind="literary"), Obj(text="LETTERS ON OPTICS", eraStart=1710, eraEnd=1920,
    kind="literary"), Obj(text="VOYAGES AT SEA", eraStart=1710, eraEnd=1930,
    kind="literary"), Obj(text="ESSAYS ON REASON", eraStart=1720, eraEnd=1930,
    kind="literary"), Obj(text="MARITIME CHARTS", eraStart=1720, eraEnd=1930,
    kind="literary"), Obj(text="THE CARTOGRAPHER", eraStart=1720, eraEnd=1940,
    kind="literary"), Obj(text="FLORA EUROPAEA", eraStart=1735, eraEnd=1940,
    kind="classical"), Obj(text="THE OBSERVATORY", eraStart=1740, eraEnd=1940,
    kind="literary"), Obj(text="SOLAR TABLES", eraStart=1740, eraEnd=1920,
    kind="literary"), Obj(text="ANNALS OF SCIENCE", eraStart=1750, eraEnd=1950,
    kind="literary"), Obj(text="MECHANICAL ARTS", eraStart=1750, eraEnd=1930,
    kind="literary"), Obj(text="PRINCIPLES OF SOUND", eraStart=1760, eraEnd=1940, kind="literary"), 
# Romantic & Early Victorian (1790–1920)
Obj(text="ANCIENT RUINS", eraStart=1790, eraEnd=1930, kind="literary"), Obj(text="BIRDS OF THE NORTH", eraStart=1795,
    eraEnd=1940, kind="literary"), Obj(text="NORTHERN BALLADS", eraStart=1800, eraEnd=1940,
    kind="literary"), Obj(text="ELEMENTS OF GEOLOGY", eraStart=1805, eraEnd=1940,
    kind="literary"), Obj(text="NOTES ON MINERALS", eraStart=1805, eraEnd=1935,
    kind="literary"), Obj(text="LETTERS FROM ROME", eraStart=1805, eraEnd=1940,
    kind="literary"), Obj(text="HARMONIC MOTION", eraStart=1810, eraEnd=1950,
    kind="literary"), Obj(text="WINTER SONNETS", eraStart=1810, eraEnd=1950,
    kind="literary"), Obj(text="WOODLAND TREES", eraStart=1810, eraEnd=1950,
    kind="literary"), Obj(text="GARDENS OF EUROPE", eraStart=1810, eraEnd=1950,
    kind="literary"), Obj(text="DRAWINGS IN INK", eraStart=1810, eraEnd=1950,
    kind="literary"), Obj(text="STUDIES IN STONE", eraStart=1815, eraEnd=1950,
    kind="literary"), Obj(text="GOTHIC ARCHWAYS", eraStart=1815, eraEnd=1940,
    kind="literary"), Obj(text="THE CLOCKMAKER", eraStart=1815, eraEnd=1940, kind="literary"), Obj(text="MEMORY & TIME",
    eraStart=1815, eraEnd=None, kind="literary"), Obj(text="SONGS OF AUTUMN", eraStart=1815, eraEnd=1940,
    kind="literary"), Obj(text="ART OF BOOKBINDING", eraStart=1818, eraEnd=None,
    kind="literary"), Obj(text="THE NIGHT WATCH", eraStart=1820, eraEnd=None,
    kind="literary"), Obj(text="HISTORY OF GLASS", eraStart=1820, eraEnd=None,
    kind="literary"), Obj(text="STARS OF WINTER", eraStart=1820, eraEnd=1950,
    kind="literary"), Obj(text="ARCHITECTURAL FORMS", eraStart=1820, eraEnd=None,
    kind="literary"), Obj(text="FIELD BOTANY", eraStart=1820, eraEnd=None, kind="literary"), Obj(text="ON BRIDGES",
    eraStart=1820, eraEnd=1950, kind="literary"), Obj(text="ALPINE SKETCHES", eraStart=1822, eraEnd=1940,
    kind="literary"), Obj(text="TIDES & CURRENTS", eraStart=1825, eraEnd=None,
    kind="literary"), Obj(text="THE PAPER MILL", eraStart=1825, eraEnd=1940,
    kind="literary"), Obj(text="THE LANTERN MAKER", eraStart=1825, eraEnd=1940,
    kind="literary"), Obj(text="COASTAL FLORA", eraStart=1825, eraEnd=None,
    kind="literary"), Obj(text="WINTER JOURNALS", eraStart=1828, eraEnd=None,
    kind="literary"), Obj(text="CHRONICLES OF IRON", eraStart=1830, eraEnd=1940,
    kind="literary"), Obj(text="THE SILENT HARBOR", eraStart=1830, eraEnd=None, kind="literary"), 
# 20th & 21st Century Modern (1925+)
Obj(text="OPTICAL STUDIES", eraStart=1925, eraEnd=None, kind="modern"), Obj(text="MODERN FORM", eraStart=1928,
    eraEnd=None, kind="modern"), Obj(text="COLOR THEORY", eraStart=1930, eraEnd=None,
    kind="modern"), Obj(text="DESIGN & CRAFT", eraStart=1930, eraEnd=None,
    kind="modern"), Obj(text="CIVIC ARCHITECTURE", eraStart=1930, eraEnd=None,
    kind="modern"), Obj(text="STRUCTURE & SPACE", eraStart=1932, eraEnd=None, kind="modern"), Obj(text="ESSAYS ON FORM",
    eraStart=1932, eraEnd=None, kind="modern"), Obj(text="NORTHERN ESSAYS", eraStart=1935, eraEnd=None,
    kind="modern"), Obj(text="TIMBER & STEEL", eraStart=1935, eraEnd=None, kind="modern"), Obj(text="THE QUIET CITY",
    eraStart=1940, eraEnd=None, kind="modern"), Obj(text="URBAN GEOMETRY", eraStart=1945, eraEnd=None,
    kind="modern"), Obj(text="LIGHT IN DESIGN", eraStart=1950, eraEnd=None, kind="modern"), Obj(text="NOTES ON MOTION",
    eraStart=1955, eraEnd=None, kind="modern"), Obj(text="SYSTEMS OF LIGHT", eraStart=1960, eraEnd=None,
    kind="modern"), Obj(text="SPATIAL STUDIES", eraStart=1968, eraEnd=None, kind="modern"), Obj(text="MATERIAL MEMORY",
    eraStart=1975, eraEnd=None, kind="modern")])

AUTHORS_POOL = freeze_data(["H. ALDRICH", "C. VANCE", "E. MARLOWE", "L. STERLING", "W. PENN", "A. CLARKE", "F. HALLEY",
    "M. LINDEN", "R. HUTTON", "S. MERCER", "G. VERNON", "T. BELL", "J. KEPLER", "D. MORROW", "P. ASHTON", "N. BRAMWELL",
    "K. SUTTON", "O. RENWICK", "V. LANGLEY", "B. HENDERSON"])

# ── Curated Historical Color Palettes ────────────────────────────────────────
MOROCCO_PALETTE = freeze_data([Obj(base="#5A221D", label="#1F1B18", label2="#23362C", ink="#D4B062"),
    Obj(base="#4C2B1D", label="#6B2420", label2="#1F2A36", ink="#D2AC5E"), Obj(base="#22362B", label="#66241E",
    label2="#201D1A", ink="#D0AA5C"), Obj(base="#232E3E", label="#6B2620", label2="#2A3A2E", ink="#D4B166"),
    Obj(base="#3A251B", label="#24382D", label2="#62231E", ink="#CCA65A"), Obj(base="#693420", label="#201D1B",
    label2="#26382E", ink="#D6B46A"), Obj(base="#3D232C", label="#1E2A36", label2="#5E241E", ink="#D2AE60"),
    Obj(base="#503923", label="#5C221E", label2="#1F2A36", ink="#CFA85A")])

CALF_PALETTE = freeze_data([Obj(base="#7B5434", label="#5E221D", ink="#D2AE62"), Obj(base="#6A472C", label="#211D1A",
    ink="#CFA95D"), Obj(base="#86603C", label="#64241E", ink="#D4B268"), Obj(base="#5B3D26", label="#25382C",
    ink="#CEAA5E"), Obj(base="#6E4C32", label="#5A201C", ink="#D0AC60")])

PIGSKIN_PALETTE = freeze_data(["#C4B494", "#B9A785", "#CCBC9B", "#B29F7E"])
VELLUM_PALETTE = freeze_data(["#C8B999", "#BFB08F", "#CFC0A0", "#B8A887"])

PAPER_BOARD_PALETTE = freeze_data(["#6E7B84",  # Regency blue-grey
"#9A8F7A",  # Drab buff
"#7D847B",  # Sage stone
"#8C7E6A",  # Warm putty
"#6A727B",  # Slate mist
])

VICTORIAN_CLOTH_PALETTE = freeze_data([Obj(base="#582528", ink="#D6B368"),  # Deep claret
Obj(base="#243D30", ink="#D2B064"),  # Bottle green
Obj(base="#25354A", ink="#D4B268"),  # Royal indigo
Obj(base="#493126", ink="#CFA95E"),  # Chocolate brown
Obj(base="#442838", ink="#D4B266"),  # Victorian plum
Obj(base="#35453E", ink="#D2AF64"),  # Myrtle green
])

BUCKRAM_PALETTE = freeze_data([Obj(base="#642D27", ink="#D4B268", inkStyle="gold"), Obj(base="#2D3E4E", ink="#D0AE66",
    inkStyle="gold"), Obj(base="#364A39", ink="#D2B066", inkStyle="gold"), Obj(base="#8B6B38", ink="#261E16",
    inkStyle="ink"), Obj(base="#543E2E", ink="#D2AE64", inkStyle="gold"), Obj(base="#343230", ink="#CFC7B4",
    inkStyle="cream")])

MODERN_PALETTE = freeze_data([Obj(base="#2B4256", accent="#DFD4BE", band="#8F3E32", inkStyle="cream"),
    Obj(base="#7B342A", accent="#E0D5BE", band="#283848", inkStyle="cream"), Obj(base="#344A3D", accent="#DCC27C",
    band="#6B4E2E", inkStyle="gold"), Obj(base="#8E6F3A", accent="#231E1A", band="#2E3A44", inkStyle="ink"),
    Obj(base="#363433", accent="#D8CBB2", band="#8A3C2E", inkStyle="cream"), Obj(base="#533644", accent="#DFD4BC",
    band="#2D4250", inkStyle="cream")])

MARBLED_BOARD_PALETTES = freeze_data([["#7A4644", "#566773", "#BC985C", "#CCC1AA"],  # 1720 Leiden
["#2E4254", "#7B382D", "#C09A56", "#CEC2A8"], ["#264033", "#682D27", "#B49150", "#CBC0A6"], ["#3E2B3D", "#2D4456",
    "#B88D4D", "#C9BFA9"], ["#513426", "#314842", "#B5894E", "#CFC3AA"]])

ENDBAND_PAIRS = freeze_data([["#7A2622", "#D2B472"], ["#243A4E", "#CFC3AA"], ["#284232", "#D0B26E"], ["#5A3624",
    "#CBBFA6"], ["#4B2432", "#D0B26E"]])

RIBBON_COLORS = freeze_data(["#7A2222", "#264434", "#2A3A54", "#9C7834", "#5A2634"])

# ── Variant Rows (All 14 Archive Styles + Row + Stack) ──────────────────────
def bookRow(id, label, eraStart, eraEnd, style, size, kg, range_, materials, tipMin=0.04, extra=undefined):
    if extra is undefined:
        extra = Obj()
    return merge(Obj(id=id, family="book", form=default(extra.form, "codex"), label=label,
        factory=default(extra.factory, "createArtisanBook"), eraStart=eraStart, eraEnd=eraEnd, culture=["european"],
        style=style, status="reconstruction", dims=Obj(w=size[0], d=size[1], h=size[2], basis="calc",
        src="BOOKBINDING_PROPORTIONS", range=range_), mass=Obj(value=kg, lo=kg * 0.50, hi=kg * 1.70, basis="calc",
        src="BOOKBINDING_PROPORTIONS"), materials=materials, src=["BOOKBINDING_PROPORTIONS"], tipMin=tipMin),
        Obj(anchors=extra.anchors) if truthy(extra.anchors) else Obj(), body=Obj(fallback="paper",
        mesh=merge(Obj(ribbon=Obj(mode="skip")), extra.bodyMesh or Obj())))

ARTISAN_BOOK_VARIANTS = defineVariants([bookRow("book.artisan_folio_tome",
    "Medieval oak-board folio tome with double cords, brass bosses & clasps", 1420, 1600, "folio_tome", [0.215, 0.058,
    0.305], 3.25, Obj(w=[0.15, 0.28], d=[0.028, 0.36], h=[0.028, 0.36]), ["leather", "oak", "paper", "brass"], 0.06),
    bookRow("book.artisan_medieval_pigskin", "Monastic alum-tawed blind-tooled pigskin binding", 1440, 1640,
    "medieval_pigskin", [0.190, 0.046, 0.270], 2.05, Obj(w=[0.13, 0.27], d=[0.022, 0.34], h=[0.022, 0.34]), ["leather",
    "oak", "paper", "brass"], 0.05), bookRow("book.artisan_vellum_gothic",
    "Limp Renaissance vellum volume with yapp edges & laced slips", 1450, 1835, "vellum_gothic", [0.172, 0.036, 0.242],
    1.54, Obj(w=[0.11, 0.26], d=[0.014, 0.34], h=[0.014, 0.34]), ["parchment", "paper"], 0.04),
    bookRow("book.artisan_scholar_calf", "Blind-tooled & sprinkled scholar calf binding", 1580, 1865, "scholar_calf",
    [0.168, 0.038, 0.238], 1.28, Obj(w=[0.11, 0.26], d=[0.014, 0.34], h=[0.014, 0.34]), ["leather", "cardboard",
    "paper"], 0.04), bookRow("book.artisan_seme_french_calf", "French seme gilt calf volume with raised cords", 1620,
    1850, "seme_french_calf", [0.170, 0.038, 0.245], 1.34, Obj(w=[0.11, 0.26], d=[0.014, 0.34], h=[0.014, 0.34]),
    ["leather", "cardboard", "paper"], 0.04), bookRow("book.artisan_leather_raised_bands",
    "Crushed morocco leather volume with raised spine bands", 1680, 1925, "leather_raised_bands", [0.175, 0.042, 0.255],
    1.50, Obj(w=[0.11, 0.26], d=[0.014, 0.34], h=[0.014, 0.34]), ["leather", "cardboard", "paper"], 0.04),
    bookRow("book.artisan_half_leather_marbled", "Half-leather volume with historical marbled boards", 1700, 1935,
    "half_leather_marbled", [0.165, 0.036, 0.235], 1.14, Obj(w=[0.11, 0.25], d=[0.014, 0.34], h=[0.014, 0.34]),
    ["leather", "paper", "cardboard"], 0.04), bookRow("book.artisan_quarter_leather_marbled",
    "Quarter-leather spine volume with marbled boards", 1740, 1940, "quarter_leather_marbled", [0.156, 0.030, 0.222],
    0.88, Obj(w=[0.105, 0.25], d=[0.014, 0.32], h=[0.014, 0.32]), ["leather", "paper", "cardboard"], 0.04),
    bookRow("book.artisan_worn_octavo", "Slender well-read pocket octavo with ribbon bookmark", 1720, 1960,
    "worn_octavo", [0.132, 0.022, 0.184], 0.43, Obj(w=[0.10, 0.20], d=[0.014, 0.24], h=[0.014, 0.24]), ["leather",
    "cardboard", "paper", "silk"], 0.035), bookRow("book.artisan_paper_boards",
    "Romantic/Regency paper-covered pasteboard volume with paper ticket", 1790, 1858, "paper_boards", [0.148, 0.028,
    0.214], 0.72, Obj(w=[0.105, 0.24], d=[0.014, 0.30], h=[0.014, 0.30]), ["cardboard", "paper"], 0.04),
    bookRow("book.artisan_victorian_cloth", "Victorian embossed publisher cloth hardcover", 1825, 1908,
    "victorian_cloth", [0.155, 0.034, 0.224], 0.96, Obj(w=[0.105, 0.25], d=[0.014, 0.32], h=[0.014, 0.32]), ["linen",
    "cardboard", "paper"], 0.04), bookRow("book.artisan_buckram_cloth", "Archival woven buckram library hardcover",
    1900, None, "buckram_cloth", [0.160, 0.034, 0.228], 0.98, Obj(w=[0.105, 0.25], d=[0.014, 0.34], h=[0.014, 0.34]),
    ["linen", "cardboard", "paper"], 0.04), bookRow("book.artisan_modern_cloth", "Modern cloth hardcover trade edition",
    1925, None, "modern_cloth", [0.155, 0.030, 0.225], 0.84, Obj(w=[0.105, 0.24], d=[0.014, 0.32], h=[0.014, 0.32]),
    ["linen", "cardboard", "paper"], 0.04), bookRow("book.artisan_dust_jacket",
    "Contemporary graphic dust-jacketed hardcover", 1935, None, "dust_jacket", [0.158, 0.032, 0.228], 0.90,
    Obj(w=[0.105, 0.24], d=[0.014, 0.32], h=[0.014, 0.32]), ["paper", "cardboard"], 0.04), bookRow("book.artisan_row",
    "Varied shelf row of bound volumes", 1420, None, "mixed_binding", [0.82, 0.22, 0.28], 16.3, Obj(w=[0.12, 2.8],
    d=[0.11, 0.36], h=[0.14, 0.42]), ["leather", "linen", "parchment", "cardboard", "paper", "brass"], 0.03,
    Obj(form="row", factory="createVariedBookRow", anchors=[])), bookRow("book.artisan_stack",
    "Organically stacked desk pile of bound volumes", 1420, None, "stacked_volumes", [0.26, 0.24, 0.14], 4.2,
    Obj(w=[0.12, 0.42], d=[0.12, 0.42], h=[0.02, 0.38]), ["leather", "linen", "parchment", "cardboard", "paper",
    "brass"], 0.12, Obj(form="codex", factory="createVariedBookStack", anchors=["grips", "rest"]))],
    Obj(sources=ARTISAN_BOOK_SOURCES))

# ── Conservation-Grade Watertight 3D Spine Anatomy ──────────────────────────
def spineCurveX(u, spineShoulderX, bulge, grooveDepth):
    """Shared convex rounded & backed spine profile with pinched French hinge grooves.
    Returns X offset relative to `spineShoulderX` for normalized spine parameter `u in [0, 1]`.
    """
    gL = math.exp(-((u - 0.065) / 0.032) ** 2)
    gR = math.exp(-((u - 0.935) / 0.032) ** 2)
    archU = clamp((u - 0.075) / 0.85, 0, 1)
    arch = bulge * power(sin(pi * archU), 0.78)
    return spineShoulderX + arch - grooveDepth * (gL + gR)

def buildCurvedSpineGeometry(spineShoulderX, height, thickness, bulge, shellThick, grooveDepth, segs=18):
    """Watertight 2-manifold convex rounded spine with pinched French hinge grooves
    and sculpted turned leather headcaps at head (y = H) and tail (y = 0).
    """
    halfT = thickness * 0.5
    innerHalfT = max(0.001, halfT - shellThick)
    loopN = (segs + 1) * 2
    # Vertical stations for smooth turned headcap roll at bottom and top of spine.
    yFracs = [0.0, 0.008, 0.025, 0.5, 0.975, 0.992, 1.0]
    pos = []
    uvs = []
    idx = []

    for r in range(len(yFracs)):
        vf = yFracs[r]
        baseY = vf * height
        isEndCap = r == 0 or r == len(yFracs) - 1
        isNearCap = r == 1 or r == len(yFracs) - 2
        capTuck = 0.0014 if isEndCap else 0.0004 if isNearCap else 0

        # Outer rounded spine arc u in [0, 1] (z = +halfT -> -halfT).
        for i in irange(0, segs, last=True):
            u = div(i, segs)
            z = (0.5 - u) * thickness
            archFactor = sin(pi * clamp((u - 0.08) / 0.84, 0, 1))
            x = spineCurveX(u, spineShoulderX, bulge, grooveDepth) - capTuck * archFactor
            # Headcap gently arches upward at top / stays strictly >= 0 at bottom!
            capLift = (0.0012 if r == len(yFracs) - 1 else 0.0005 if r == len(yFracs) - 2 else 0) * archFactor
            pos.extend([x, baseY + capLift, z])
            uvs.extend([u, vf])
        # Inner spine return (u = 1 -> 0) forming clean closed leather wall thickness.
        i = segs
        while i >= 0:
            u = div(i, segs)
            z = (0.5 - u) * (innerHalfT * 2)
            x = spineShoulderX - shellThick + bulge * 0.42 * sin(pi * u)
            pos.extend([x, baseY, z])
            uvs.extend([0.02, vf])
            i -= 1

    for r in range(len(yFracs) - 1):
        a0 = r * loopN
        b0 = (r + 1) * loopN
        for i in irange(loopN):
            j = rem(i + 1, loopN)
            idx.extend([a0 + i, a0 + j, b0 + j, a0 + i, b0 + j, b0 + i])

    # Watertight bottom and top fan caps.
    cx = spineShoulderX + bulge * 0.28 - shellThick * 0.35
    botC = whole(len(pos) / 3)
    pos.extend([cx, 0, 0])
    uvs.extend([0.5, 0])
    topC = whole(len(pos) / 3)
    pos.extend([cx, height, 0])
    uvs.extend([0.5, 1])

    lastRow = (len(yFracs) - 1) * loopN
    for i in irange(loopN):
        j = rem(i + 1, loopN)
        idx.extend([botC, j, i])
        idx.extend([topC, lastRow + i, lastRow + j])

    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(idx)
    return geo

def buildRaisedBandGeometry(spineShoulderX, yCenter, thickness, bulge, grooveDepth, bandHeight, bandRise, segs=16):
    """Watertight 2-manifold semicircular 3D raised sewing cord wrapping continuously
    across the convex spine arch and tapering naturally into the French hinge grooves!
    """
    halfT = thickness * 0.5 - 0.0004
    innerHalfT = max(0.001, halfT - 0.0024)
    halfH = bandHeight * 0.5
    # 7 vertical profile stations for a true smooth semicircular cord cross-section.
    profN = 7
    loopN = (segs + 1) * 2
    pos = []
    uvs = []
    idx = []

    for p in range(profN):
        t = div(p, profN - 1)
        dy = (t - 0.5) * bandHeight
        y = yCenter + dy
        cordArch = sin(pi * t)  # smooth semicircular ridge!
        rise = bandRise * power(cordArch, 0.85)

        for i in irange(0, segs, last=True):
            u = div(i, segs)
            z = (0.5 - u) * (halfT * 2)
            # Taper cord height down gracefully into the pinched French hinge grooves.
            grooveTaper = ease(0.04, 0.16, u) * ease(0.96, 0.84, u)
            baseSpineX = spineCurveX(u, spineShoulderX, bulge, grooveDepth)
            x = baseSpineX + rise * grooveTaper - 0.0003
            pos.extend([x, y, z])
            uvs.extend([u, t])
        i = segs
        while i >= 0:
            u = div(i, segs)
            z = (0.5 - u) * (innerHalfT * 2)
            x = spineShoulderX - 0.0022 + bulge * 0.45 * sin(pi * u)
            pos.extend([x, y, z])
            uvs.extend([u, t])
            i -= 1

    for p in range(profN - 1):
        rowA = p * loopN
        rowB = (p + 1) * loopN
        for i in irange(loopN):
            j = rem(i + 1, loopN)
            idx.extend([rowA + i, rowA + j, rowB + j, rowA + i, rowB + j, rowB + i])

    cx = spineShoulderX + bulge * 0.30
    botC = whole(len(pos) / 3)
    pos.extend([cx, yCenter - halfH, 0])
    uvs.extend([0.5, 0])
    topC = whole(len(pos) / 3)
    pos.extend([cx, yCenter + halfH, 0])
    uvs.extend([0.5, 1])

    lastRow = (profN - 1) * loopN
    for i in irange(loopN):
        j = rem(i + 1, loopN)
        idx.extend([botC, j, i])
        idx.extend([topC, lastRow + i, lastRow + j])

    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(idx)
    return geo

def buildCurvedEndbandGeometry(spineShoulderX, yCenter, pageThick, bulge, endRadius, segs=12):
    """Watertight curved woven silk/linen endband (headband/tailband) hugging the
    inner spine curve right atop the textblock inside the turned leather headcap.
    """
    halfT = pageThick * 0.48
    loopN = (segs + 1) * 2
    profN = 5
    pos = []
    uvs = []
    idx = []

    for p in range(profN):
        t = div(p, profN - 1)
        dy = (t - 0.5) * (endRadius * 2)
        bulgeE = sin(pi * t) * endRadius * 0.75
        for i in irange(0, segs, last=True):
            u = div(i, segs)
            z = (0.5 - u) * (halfT * 2)
            x = spineShoulderX - 0.0012 + bulge * 0.52 * sin(pi * u) + bulgeE
            pos.extend([x, yCenter + dy, z])
            uvs.extend([u * 2.5, t])
        i = segs
        while i >= 0:
            u = div(i, segs)
            z = (0.5 - u) * (halfT * 1.9)
            x = spineShoulderX - 0.0042 + bulge * 0.35 * sin(pi * u)
            pos.extend([x, yCenter + dy, z])
            uvs.extend([u * 2.5, t])
            i -= 1

    for p in range(profN - 1):
        a0 = p * loopN
        b0 = (p + 1) * loopN
        for i in irange(loopN):
            j = rem(i + 1, loopN)
            idx.extend([a0 + i, a0 + j, b0 + j, a0 + i, b0 + j, b0 + i])

    cx = spineShoulderX - 0.0025 + bulge * 0.3
    botC = whole(len(pos) / 3)
    pos.extend([cx, yCenter - endRadius, 0])
    uvs.extend([0.5, 0])
    topC = whole(len(pos) / 3)
    pos.extend([cx, yCenter + endRadius, 0])
    uvs.extend([0.5, 1])
    lastRow = (profN - 1) * loopN
    for i in irange(loopN):
        j = rem(i + 1, loopN)
        idx.extend([botC, j, i])
        idx.extend([topC, lastRow + i, lastRow + j])

    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(idx)
    return geo

def buildCoverBoardGeometry(wX, hY, tZ):
    return T.BoxGeometry(wX, hY, tZ)

def buildCornerTipGeometry(sizeX, sizeY, thickness, cornerSignY):
    shape = T.Shape()
    if cornerSignY > 0:
        shape.moveTo(0, 0)
        shape.lineTo(sizeX, 0)
        shape.lineTo(0, -sizeY)
    else:
        shape.moveTo(0, 0)
        shape.lineTo(0, sizeY)
        shape.lineTo(sizeX, 0)
    shape.closePath()
    geo = T.ExtrudeGeometry(shape, Obj(depth=thickness, bevelEnabled=False))
    geo.translate(0, 0, -thickness * 0.5)
    return geo

def buildRibbonGeometry(points, halfWidth=0.0042, halfThick=0.00055):
    n = len(points)
    pos = []
    uvs = []
    idx = []

    for i in range(n):
        x, y, z = take(points[i], 3)
        prev = at(points, max(0, i - 1))
        next_ = at(points, min(n - 1, i + 1))
        tx = next_[0] - prev[0]
        ty = next_[1] - prev[1]
        tz = next_[2] - prev[2]
        tLen = got if truthy(got := math.hypot(tx, ty, tz)) else 1
        tx /= tLen
        ty /= tLen
        tz /= tLen

        nx = -ty
        ny = tx
        nLen = math.hypot(nx, ny)
        if nLen > 1e-5:
            nx /= nLen
            ny /= nLen
        else:
            nx = 1
            ny = 0

        u = div(i, max(1, n - 1))
        w = halfWidth * (0.85 if i == n - 1 else 1.0)
        pos.extend([x + nx * halfThick, y + ny * halfThick, z - w, x + nx * halfThick, y + ny * halfThick, z + w,
            x - nx * halfThick, y - ny * halfThick, z + w, x - nx * halfThick, y - ny * halfThick, z - w])
        uvs.extend([0, u, 1, u, 1, u, 0, u])

    for i in range(n - 1):
        a = i * 4
        b = (i + 1) * 4
        for k in range(4):
            k2 = (k + 1) % 4
            idx.extend([a + k, a + k2, b + k2, a + k, b + k2, b + k])
    idx.extend([0, 2, 1, 0, 3, 2])
    last = (n - 1) * 4
    idx.extend([last, last + 1, last + 2, last, last + 2, last + 3])

    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(idx)
    return geo

# ── Strict Zero-Anachronism Era Engine ──────────────────────────────────────
def resolveBookEra(opts=undefined):
    """Resolves `year` / `era` options into `{ minYear, maxYear, targetYear }`.
    When `year` is supplied, `maxYear === year` (hard zero-anachronism ceiling).
    """
    if opts is undefined:
        opts = Obj()
    if is_number(get(opts, "year")) and is_finite(get(opts, "year")):
        y = iround(get(opts, "year"))
        return Obj(minYear=y, maxYear=y, targetYear=y)
    if isinstance(get(opts, "era"), list) and length(get(opts, "era")) == 2:
        return Obj(minYear=iround(get(opts, "era")[0]), maxYear=iround(get(opts, "era")[1]), targetYear=iround(get(opts,
            "era")[1]))
    if is_number(get(opts, "era")) and is_finite(get(opts, "era")):
        y = iround(get(opts, "era"))
        return Obj(minYear=y, maxYear=y, targetYear=y)
    return Obj(minYear=None, maxYear=None, targetYear=None)

def stylesForYear(opts=undefined):
    """Returns period-authentic styles eligible for `opts` (`year` / `era`), with zero future
    anachronisms (`eraStart <= maxYear`) and natural historical obsolescence filtering.
    """
    if opts is undefined:
        opts = Obj()
    src = resolveBookEra(opts)
    minYear, maxYear = src.minYear, src.maxYear
    if maxYear is None:
        return ARTISAN_BOOK_STYLES[:]
    allowHeirlooms = bool(opts.allowHeirlooms)
    def fn(id):
        arch = ARTISAN_BOOK_ARCHIVE[id]
        if arch.eraStart > maxYear:
            return False
        if arch.eraEnd is not None:
            cutoff = arch.eraEnd + (arch.heirloomYears if allowHeirlooms else 25)
            if minYear > cutoff:
                return False
        return True
    list_ = filter_with(ARTISAN_BOOK_STYLES, fn)
    return list_ if len(list_) else [id for id in ARTISAN_BOOK_STYLES if ARTISAN_BOOK_ARCHIVE[id].eraStart <= maxYear]

def pickWeightedStyle(eligible, maxYear, rng):
    if len(eligible) == 1:
        return eligible[0]
    if maxYear is None:
        return eligible[math.floor(rng() * len(eligible))]
    # Weight styles that are actively contemporary at `maxYear` higher than fading heirlooms.
    def fn(id):
        a = ARTISAN_BOOK_ARCHIVE[id]
        if a.eraEnd is None and maxYear >= 1950 and a.eraStart >= 1925:
            return 3.2
        if a.eraEnd is not None and maxYear > a.eraEnd:
            return 0.45  # surviving heirloom
        if maxYear - a.eraStart <= 120:
            return 2.0  # contemporary period style
        return 1.1
    weights = [fn(v) for v in eligible]
    total = fold(weights, lambda s, w: s + w, 0)
    r = rng() * total
    for i in range(len(eligible)):
        r -= weights[i]
        if r <= 0:
            return eligible[i]
    return eligible[len(eligible) - 1]

def pickEraTitle(style, maxYear, rng):
    isModern = style == "modern_cloth" or style == "dust_jacket"
    isEarly = style == "folio_tome" or style == "medieval_pigskin" or style == "vellum_gothic"
    def fn(t):
        if maxYear is not None and t.eraStart > maxYear:
            return False
        if maxYear is not None and t.eraEnd is not None and maxYear > t.eraEnd + 90:
            return False
        return True
    valid = filter_with(CURATED_TITLES, fn)
    def fn_2(t):
        if isModern:
            return t.kind == "modern" or t.eraStart >= 1815
        if isEarly:
            return t.kind == "classical"
        return t.kind != "modern"
    pool = filter_with(valid, fn_2)
    chosen = pool if len(pool) else valid if len(valid) else [CURATED_TITLES[0]]
    return chosen[math.floor(rng() * len(chosen))]

def pickEraGrammar(arch, maxYear, rng, requestedGrammar=undefined):
    if requestedGrammar is undefined:
        requestedGrammar = None
    if requestedGrammar and at(SPINE_GRAMMARS, requestedGrammar):
        g = SPINE_GRAMMARS[requestedGrammar]
        if maxYear is None or g.eraStart <= maxYear:
            return requestedGrammar
    allowed = [g for g in arch.grammars if maxYear is None or SPINE_GRAMMARS[g].eraStart <= maxYear]
    if len(allowed):
        return allowed[math.floor(rng() * len(allowed))]
    # Fallback strictly respecting eraStart <= maxYear.
    if maxYear is not None and maxYear < 1660:
        return "limp_vellum_ink" if arch.binding == "aged_vellum" else "medieval_blind_plain"
    return arch.grammars[0]

def pickEraMarbling(maxYear, rng, requested=undefined):
    if requested is undefined:
        requested = None
    if requested and at(MARBLING_STYLES, requested):
        if maxYear is None or MARBLING_STYLES[requested].eraStart <= maxYear:
            return requested
    eligible = [k for k in keys(MARBLING_STYLES) if maxYear is None or MARBLING_STYLES[k].eraStart <= maxYear]
    if not len(eligible):
        return "turkish_stone"
    return eligible[math.floor(rng() * len(eligible))]

def resolveBookSpec(opts=undefined):
    if opts is undefined:
        opts = Obj()
    seedNum = hashSeed(default(opts.seed, 1001), 13)
    rng = lcg(seedNum)
    eraInfo = resolveBookEra(opts)
    eligibleStyles = stylesForYear(opts)

    style = undefined
    if opts.style and at(ARTISAN_BOOK_ARCHIVE, opts.style):
        style = opts.style
    else:
        style = pickWeightedStyle(eligibleStyles, eraInfo.maxYear, rng)
    arch = ARTISAN_BOOK_ARCHIVE[style]

    height = clamp(lerp(arch.dims.h[0], arch.dims.h[1], rng()) if nil(opts.height) else opts.height, 0.148, 0.34)
    depth = clamp(lerp(arch.dims.d[0], arch.dims.d[1], rng()) if nil(opts.depth) else opts.depth, 0.11, 0.25)
    thickness = clamp(lerp(arch.dims.t[0], arch.dims.t[1], rng()) if nil(opts.thickness) else opts.thickness, 0.015,
        0.072)

    titleEntry = Obj(text=text(opts.title), eraStart=min(arch.eraStart, arch.eraStart if nil(eraInfo.maxYear)
        else eraInfo.maxYear), eraEnd=None) if opts.title else pickEraTitle(style, eraInfo.maxYear, rng)
    title = titleEntry.text
    author = opts.author if opts.author is not undefined else AUTHORS_POOL[math.floor(rng() * len(AUTHORS_POOL))]
    volume = opts.volume if opts.volume is not undefined else ROMAN_NUMERALS[math.floor(rng()
        * 6)] if rng() < 0.28 else ""

    grammar = pickEraGrammar(arch, eraInfo.maxYear, rng, opts.grammar)
    grammarMeta = SPINE_GRAMMARS[grammar]
    marblingStyle = pickEraMarbling(eraInfo.maxYear, rng,
        opts.marblingStyle) if arch.coverBinding == "marbled_paper" else None
    marblingMeta = MARBLING_STYLES[marblingStyle] if marblingStyle else None

    wear = clamp((lerp(0.50, 0.78, rng()) if style == "worn_octavo" else lerp(0.40, 0.65,
        rng()) if style == "folio_tome" or style == "medieval_pigskin" else lerp(0.04, 0.16,
        rng()) if style == "modern_cloth" or style == "dust_jacket" else lerp(0.18, 0.48,
        rng())) if nil(opts.wear) else opts.wear, 0, 1)
    aging = clamp((lerp(0.50, 0.85, rng()) if arch.eraStart <= 1650 else lerp(0.05, 0.25,
        rng()) if arch.eraStart >= 1925 else lerp(0.20, 0.58, rng())) if nil(opts.aging) else opts.aging, 0, 1)

    # Pick authentic period color, skiver label(s), ink, cloth grain, and band count.
    baseColor = opts.color if truthy(opts.color) else None
    labelColor = opts.labelColor if opts.labelColor is not undefined else None
    secondLabelColor = opts.secondLabelColor if opts.secondLabelColor is not undefined else None
    inkColor = opts.inkColor or "#D4AF62"
    inkStyle = "gold"
    marbledPalette = opts.marbledPalette or None
    clothGrain = opts.clothGrain or (at(arch.clothGrains, math.floor(rng() * length(arch.clothGrains)))
        if arch.clothGrains else "buckram")
    leatherFinish = opts.leatherFinish or arch.leatherFinish or "morocco"

    if style == "folio_tome":
        fCols = ["#4A2A1D", "#3D2318", "#563222", "#352017"]
        baseColor = baseColor or at(fCols, math.floor(rng() * len(fCols)))
        labelColor = None
        inkStyle = "blind"
    elif style == "medieval_pigskin":
        baseColor = baseColor or at(PIGSKIN_PALETTE, math.floor(rng() * len(PIGSKIN_PALETTE)))
        labelColor = None
        inkStyle = "blind"
    elif style == "vellum_gothic":
        baseColor = baseColor or at(VELLUM_PALETTE, math.floor(rng() * len(VELLUM_PALETTE)))
        labelColor = None
        inkColor = "#30241B"
        inkStyle = "ink"
    elif style == "scholar_calf":
        p = CALF_PALETTE[math.floor(rng() * len(CALF_PALETTE))]
        baseColor = baseColor or p.base
        if opts.labelColor is undefined:
            labelColor = p.label if grammar == "scholar_single_skiver" else None
        inkColor = opts.inkColor or p.ink
        leatherFinish = opts.leatherFinish or ("sprinkled_calf" if rng() < 0.62 else "blind_calf")
    elif style == "seme_french_calf":
        p = CALF_PALETTE[math.floor(rng() * len(CALF_PALETTE))]
        baseColor = baseColor or p.base
        labelColor = None  # direct gold stamping onto calf (British Library G8907)
        inkColor = opts.inkColor or p.ink
    elif style == "leather_raised_bands":
        p = MOROCCO_PALETTE[math.floor(rng() * len(MOROCCO_PALETTE))]
        baseColor = baseColor or p.base
        if opts.labelColor is undefined:
            labelColor = p.label if rng() < 0.78 else None
        if opts.secondLabelColor is undefined and grammar == "gilt_extra_fleur":
            secondLabelColor = p.label2
        inkColor = opts.inkColor or p.ink
    elif style == "half_leather_marbled" or style == "quarter_leather_marbled":
        p = MOROCCO_PALETTE[math.floor(rng() * len(MOROCCO_PALETTE))]
        baseColor = baseColor or p.base
        if opts.labelColor is undefined:
            labelColor = p.label if rng() < 0.58 else None
        inkColor = opts.inkColor or p.ink
        marbledPalette = marbledPalette or at(MARBLED_BOARD_PALETTES, math.floor(rng() * len(MARBLED_BOARD_PALETTES)))
    elif style == "worn_octavo":
        oct = [Obj(base="#465048", ink="#CEAE68", label=None),  # weathered slate-green
Obj(base="#5E3828", ink="#CEAA60", label="#221E1B"), Obj(base="#4A362C", ink="#C9A45A", label=None), Obj(base="#383F4B",
    ink="#CFC3A8", label="#5E241E"), Obj(base="#69342C", ink="#D0AC62", label=None)]
        p = oct[math.floor(rng() * len(oct))]
        baseColor = baseColor or p.base
        if opts.labelColor is undefined:
            labelColor = p.label
        inkColor = opts.inkColor or p.ink
    elif style == "paper_boards":
        baseColor = baseColor or at(PAPER_BOARD_PALETTE, math.floor(rng() * len(PAPER_BOARD_PALETTE)))
        labelColor = None
        inkColor = "#28221D"
        inkStyle = "ink"
    elif style == "victorian_cloth":
        p = VICTORIAN_CLOTH_PALETTE[math.floor(rng() * len(VICTORIAN_CLOTH_PALETTE))]
        baseColor = baseColor or p.base
        labelColor = None
        inkColor = opts.inkColor or p.ink
    elif style == "buckram_cloth":
        p = BUCKRAM_PALETTE[math.floor(rng() * len(BUCKRAM_PALETTE))]
        baseColor = baseColor or p.base
        labelColor = None
        inkColor = opts.inkColor or p.ink
        inkStyle = p.inkStyle
    else:
        # modern_cloth or dust_jacket
        p = MODERN_PALETTE[math.floor(rng() * len(MODERN_PALETTE))]
        baseColor = baseColor or p.base
        labelColor = p.band if nil(opts.labelColor) else opts.labelColor
        inkColor = opts.inkColor or p.accent
        inkStyle = p.inkStyle

    # Band count: hollow-back grammars never place raised bands.
    bands = 0
    if opts.bands is not undefined:
        bands = opts.bands
    elif grammar == "hollow_gilt_rules" or at(arch.bands, 1) == 0:
        bands = 0
    else:
        bands = arch.bands[0] + math.floor(rng() * (arch.bands[1] - arch.bands[0] + 1))

    hasRibbon = bool(opts.ribbon) if opts.ribbon is not undefined else rng() < 0.72 if style == "worn_octavo" else rng() < 0.12
    ribbonColor = opts.ribbonColor or at(RIBBON_COLORS, math.floor(rng() * len(RIBBON_COLORS)))
    endbandPair = ENDBAND_PAIRS[math.floor(rng() * len(ENDBAND_PAIRS))]

    # Authentic deeper convex spine rounding for leather/vellum vs gentle rounding for cloth/modern!
    defaultBulge = clamp(thickness * lerp(0.16, 0.22, rng()), 0.0042,
        0.0125) if arch.binding == "tooled_leather" or arch.binding == "aged_vellum" else clamp(thickness * lerp(0.08,
        0.13, rng()), 0.0022, 0.0060)
    spineBulge = clamp(default(opts.spineBulge, defaultBulge), 0.0020, 0.0135)
    grooveDepth = clamp(thickness * 0.042, 0.0010, 0.0024) if arch.frenchGroove else 0.0005

    return Obj(seedNum=seedNum, style=style, arch=arch, height=height, depth=depth, thickness=thickness, title=title,
        titleEraStart=titleEntry.eraStart, author=author, volume=volume, grammar=grammar,
        grammarEraStart=grammarMeta.eraStart, marblingStyle=marblingStyle, marblingEraStart=marblingMeta.eraStart
        if marblingMeta else None, styleEraStart=arch.eraStart, styleEraEnd=arch.eraEnd, wear=wear, aging=aging,
        baseColor=baseColor, labelColor=labelColor, secondLabelColor=secondLabelColor, inkColor=inkColor,
        inkStyle=inkStyle, marbledPalette=marbledPalette, binding=arch.binding, coverBinding=arch.coverBinding,
        coverStyle=arch.coverStyle, leatherFinish=leatherFinish, clothGrain=clothGrain, bands=bands,
        doubleCords=bool(arch.doubleCords), hasRibbon=hasRibbon, ribbonColor=ribbonColor, endbandPair=endbandPair,
        pageEdge=opts.pageEdge or arch.pageEdge or "natural", spineBulge=spineBulge, grooveDepth=grooveDepth)

# ── Book Geometry Assembly ───────────────────────────────────────────────────
def assembleBookMeshes(K, target, name, spec, opts=undefined):
    showCoverTitle, ribbonStyle = fields(opts, showCoverTitle=False, ribbonStyle="shelf")
    style, arch, H, D, T_tot, title, author, volume, grammar, wear, aging, baseColor, labelColor, secondLabelColor, inkColor, inkStyle, marbledPalette, binding, coverBinding, coverStyle, leatherFinish, clothGrain, marblingStyle, bands, doubleCords, hasRibbon, ribbonColor, endbandPair, pageEdge, spineBulge, grooveDepth, seedNum = spec.style, spec.arch, spec.height, spec.depth, spec.thickness, spec.title, spec.author, spec.volume, spec.grammar, spec.wear, spec.aging, spec.baseColor, spec.labelColor, spec.secondLabelColor, spec.inkColor, spec.inkStyle, spec.marbledPalette, spec.binding, spec.coverBinding, spec.coverStyle, spec.leatherFinish, spec.clothGrain, spec.marblingStyle, spec.bands, spec.doubleCords, spec.hasRibbon, spec.ribbonColor, spec.endbandPair, spec.pageEdge, spec.spineBulge, spec.grooveDepth, spec.seedNum

    boardT = 0.0054 if style == "folio_tome" or style == "medieval_pigskin" else 0.0024 if style == "vellum_gothic" else 0.0022 if style == "worn_octavo" else 0.0024 if style == "paper_boards" else 0.0032
    # Authentic board squares (overhang beyond textblock at head, tail, and fore-edge).
    overhang = 0.0052 if style == "vellum_gothic" else 0.0050 if style == "folio_tome" or style == "medieval_pigskin" else 0.0038
    boardDepth = D - spineBulge
    spineShoulderX = D * 0.5 - spineBulge
    pageH = max(0.08, H - overhang * 2)
    pageD = max(0.06, boardDepth - overhang - boardT * 0.6)
    pageT = max(0.008, T_tot - boardT * 2)

    registryBinding = "parchment" if binding == "aged_vellum" else "paper" if binding == "paper_boards" else "linen" if binding == "bookcloth" or binding == "modern_cloth" else "leather"

    # Spine PBR material driven by historical grammar & authentic leather/cloth/vellum grain.
    spineTex = createBookSpineTexture(Obj(title=title, author=author, volume=volume, grammar=grammar, binding=binding,
        leatherFinish=leatherFinish, clothGrain=clothGrain, marblingStyle=marblingStyle or "dutch_comb",
        baseColor=baseColor, labelColor=labelColor, secondLabelColor=secondLabelColor, inkColor=inkColor,
        inkStyle=inkStyle, spineWidth=T_tot, spineHeight=H, bands=bands, wear=wear, seed=seedNum))
    spineMat = T.MeshStandardMaterial(Obj(name=registryBinding, color="#FFFFFF", map=spineTex.map,
        roughnessMap=spineTex.roughnessMap, bumpMap=spineTex.bumpMap, bumpScale=spineTex.bumpScale, roughness=1.0,
        metalness=0.08 if inkStyle == "gold" and get(at(SPINE_GRAMMARS, grammar), "gold") else 0.02))

    # Cover board PBR material.
    coverTex = createBookCoverTexture(Obj(title=title, author=author, binding=coverBinding, coverStyle=coverStyle,
        leatherFinish=leatherFinish, clothGrain=clothGrain, marblingStyle=marblingStyle or "dutch_comb",
        baseColor=baseColor, accentColor=inkColor, palette=marbledPalette, showTitle=showCoverTitle
        or style == "modern_cloth" or style == "dust_jacket", showBorder=coverBinding != "marbled_paper"
        and coverBinding != "paper_boards", wear=wear, seed=seedNum + 31))
    coverMat = T.MeshStandardMaterial(Obj(name="cardboard" if coverBinding == "marbled_paper"
        or coverBinding == "paper_boards" else registryBinding, color="#FFFFFF", map=coverTex.map,
        roughnessMap=coverTex.roughnessMap, bumpMap=coverTex.bumpMap, bumpScale=coverTex.bumpScale, roughness=1.0,
        metalness=0.03))

    # Matching leather/vellum/cloth trim material for raised cords, corners, hinges & yapp lips.
    trimType = "aged_vellum" if binding == "aged_vellum" else "paper_boards" if binding == "paper_boards" else "bookcloth" if binding == "bookcloth" or binding == "modern_cloth" else "tooled_leather"
    trimCraft = createTextileCraftTexture(trimType, Obj(seed=(u32(seedNum) & 0x3f) + 400, width=128, height=128,
        leatherFinish=leatherFinish, clothGrain=clothGrain, color=baseColor, wear=wear))
    trimMat = T.MeshStandardMaterial(Obj(name=registryBinding, color="#FFFFFF", map=trimCraft.map,
        roughnessMap=trimCraft.roughnessMap, bumpMap=trimCraft.bumpMap, bumpScale=trimCraft.bumpScale, roughness=1.0,
        metalness=0.02))

    # Page block with fine leaf striations & historical edge treatment (natural / gilt / sprinkled / marbled).
    pageCraft = createPageEdgesTexture(Obj(treatment=pageEdge, aging=aging, seed=seedNum))
    pageMat = T.MeshStandardMaterial(Obj(name="paper", color="#FFFFFF", map=pageCraft.map,
        roughnessMap=pageCraft.roughnessMap, bumpMap=pageCraft.bumpMap, bumpScale=0.0016, roughness=1.0,
        metalness=pageCraft.metalness))

    # 1. Convex rounded & backed spine with pinched French grooves & sculpted turned headcaps!
    spineGeo = buildCurvedSpineGeometry(spineShoulderX, H, T_tot, spineBulge, max(0.0024, boardT * 0.88), grooveDepth,
        18)
    K.ensureOutward(spineGeo)
    K.solid(K.mesh(target, spineGeo, spineMat)).name = f"{text(name)}.spine"

    # 2. Front (-Z) and back (+Z) cover boards (recessed cleanly when bosses/corners sit flush at ±T/2).
    boardCenterX = -spineBulge * 0.5
    surfaceInset = 0.0018 if arch.hasBosses else 0.0005 if arch.hasCorners else 0
    effBoardT = max(0.0018, boardT - surfaceInset)
    frontZ = -T_tot * 0.5 + surfaceInset + effBoardT * 0.5
    backZ = T_tot * 0.5 - surfaceInset - effBoardT * 0.5

    if style == "folio_tome" or style == "medieval_pigskin":
        def makeBevelBoard(isFront):
            geo = T.RoundedBoxGeometry(boardDepth, H, effBoardT, 2,
                0.0014) if T.RoundedBoxGeometry else buildCoverBoardGeometry(boardDepth, H, effBoardT)
            pos = geo.attributes.position
            uv = geo.attributes.uv
            for i in irange(pos.count):
                px = pos.getX(i)
                py = pos.getY(i)
                uv.setXY(i, clamp(0.5 - div(px, boardDepth), 0, 1) if isFront else clamp(0.5 + div(px, boardDepth), 0,
                    1), clamp(0.5 + div(py, H), 0, 1))
            uv.needsUpdate = True
            K.ensureOutward(geo)
            return geo
        K.solid(K.mesh(target, makeBevelBoard(True), coverMat, boardCenterX, H * 0.5,
            frontZ)).name = f"{text(name)}.boardFront"
        K.solid(K.mesh(target, makeBevelBoard(False), coverMat, boardCenterX, H * 0.5,
            backZ)).name = f"{text(name)}.boardBack"
    else:
        fGeo = buildCoverBoardGeometry(boardDepth, H, effBoardT)
        K.ensureOutward(fGeo)
        K.solid(K.mesh(target, fGeo, coverMat, boardCenterX, H * 0.5, frontZ)).name = f"{text(name)}.boardFront"
        bGeo = buildCoverBoardGeometry(boardDepth, H, effBoardT)
        K.ensureOutward(bGeo)
        K.solid(K.mesh(target, bGeo, coverMat, boardCenterX, H * 0.5, backZ)).name = f"{text(name)}.boardBack"

    # 3. Recessed aged/gilt/sprinkled/marbled page block nestled cleanly inside the board squares.
    pageX = spineShoulderX - boardT * 0.5 - pageD * 0.5 + 0.001
    K.boxOn(target, pageMat, pageX, overhang, 0, pageD, pageH, pageT).name = f"{text(name)}.pages"

    # 4. Curved two-tone striped woven silk/linen endbands tucked inside the headcap at head & tail!
    if style != "paper_boards":
        ebTex = createEndbandTexture(Obj(colorA=endbandPair[0], colorB=endbandPair[1]))
        ebMat = T.MeshStandardMaterial(Obj(name="linen", color="#FFFFFF", map=ebTex.map,
            roughnessMap=ebTex.roughnessMap, bumpMap=ebTex.bumpMap, bumpScale=0.0016, roughness=1.0, metalness=0.02))
        endR = clamp(overhang * 0.64, 0.0020, 0.0030)
        for ey, lift in [[overhang - endR * 0.35, 0], [H - overhang + endR * 0.68, 0]]:
            ebGeo = buildCurvedEndbandGeometry(spineShoulderX + 0.0004, ey + lift, pageT, spineBulge, endR, 14)
            K.ensureOutward(ebGeo)
            K.solid(K.mesh(target, ebGeo, ebMat)).name = f"{text(name)}.endband"

    # 5. True semicircular 3D raised sewing bands (single or medieval double cords) wrapping into French grooves!
    if bands > 0:
        bandFracs = computeBandPositions(bands)
        bandH = 0.0052 if doubleCords else 0.0068 if style == "medieval_pigskin" else 0.0058
        bandRise = 0.0038 if doubleCords else 0.0038 if style == "medieval_pigskin" else 0.0030
        for bf in bandFracs:
            cy = (1 - bf) * H  # bf = 0 at top of spine texture -> y = H!
            if doubleCords:
                # Authentic medieval double raised cords (Bodleian Opera incunabulum)!
                for offset in [-0.0034, 0.0034]:
                    bGeo = buildRaisedBandGeometry(spineShoulderX, cy + offset, T_tot, spineBulge, grooveDepth, bandH,
                        bandRise, 16)
                    K.ensureOutward(bGeo)
                    K.solid(K.mesh(target, bGeo, trimMat)).name = f"{text(name)}.band"
            else:
                bGeo = buildRaisedBandGeometry(spineShoulderX, cy, T_tot, spineBulge, grooveDepth, bandH, bandRise, 16)
                K.ensureOutward(bGeo)
                K.solid(K.mesh(target, bGeo, trimMat)).name = f"{text(name)}.band"

    # 6. Half-leather / quarter-leather spine hinge wrap & triangular leather corner tips.
    if style == "half_leather_marbled" or style == "quarter_leather_marbled":
        hingeW = boardDepth * 0.21 if style == "half_leather_marbled" else boardDepth * 0.14
        tipThick = boardT
        for sz in [-1, 1]:
            z = sz * (T_tot * 0.5 - tipThick * 0.5)
            K.boxOn(target, trimMat, spineShoulderX - hingeW * 0.5, 0, z, hingeW, H,
                tipThick).name = f"{text(name)}.leatherHinge"
            if arch.hasCorners:
                cornerSize = min(boardDepth, H) * 0.19
                foreX = -D * 0.5
                topTip = buildCornerTipGeometry(cornerSize, cornerSize, tipThick, 1)
                K.ensureOutward(topTip)
                K.solid(K.mesh(target, topTip, trimMat, foreX, H, z)).name = f"{text(name)}.cornerTip"
                botTip = buildCornerTipGeometry(cornerSize, cornerSize, tipThick, -1)
                K.ensureOutward(botTip)
                K.solid(K.mesh(target, botTip, trimMat, foreX, 0, z)).name = f"{text(name)}.cornerTip"

    # 7. Limp Renaissance vellum: overhanging fore-edge yapp lip + exposed laced alum-tawed sewing slips!
    if arch.hasYapp:
        yappW = 0.0034
        yappFold = min(0.0058, pageT * 0.26)
        foreX = -D * 0.5 + yappW * 0.5
        for sz in [-1, 1]:
            zInner = sz * (T_tot * 0.5 - boardT - yappFold * 0.5 + 0.0005)
            K.boxOn(target, trimMat, foreX, 0.001, zInner, yappW, H - 0.002, yappFold).name = f"{text(name)}.yappLip"
    if arch.hasSewingSlips:
        slipMat = K.mat("#D8CCB0", 0.72, 0.0, Obj(name="parchment"))
        slipFracs = [0.18, 0.40, 0.62, 0.84]
        for sf in slipFracs:
            sy = sf * H
            for sz in [-1, 1]:
                # Two tiny laced alum-tawed sewing slip stubs straddling the joint hinge on each board!
                zSlip = sz * (T_tot * 0.5 - 0.0006)
                K.roundedBox(target, slipMat, spineShoulderX - 0.008, sy, zSlip, 0.011, 0.0036, 0.0012,
                    Obj(radius=0.0004, segments=2)).name = f"{text(name)}.sewingSlip"

    # 8. Medieval brass bosses (4 corners + 1 center boss, Bodleian Opera) & fore-edge brass clasps!
    if arch.hasBosses or arch.hasClasps:
        brassMat = makeMetalPatinaMaterial(K, "tarnished_brass", Obj(seed=(u32(seedNum) & 0x1f) + 610))
        if arch.hasBosses:
            bossR = 0.0125
            bossH = 0.0022
            for sz in [-1, 1]:
                zFace = sz * (T_tot * 0.5 - bossH * 0.5)
                # center boss!
                pts = [[-D * 0.5 + 0.024, 0.026], [-D * 0.5 + 0.024, H - 0.026], [spineShoulderX - 0.026, 0.026],
                    [spineShoulderX - 0.026, H - 0.026], [(spineShoulderX - D * 0.5) * 0.5, H * 0.5],
]
                for cx, cy in pts:
                    boss = K.cyl(target, brassMat, cx, cy, zFace, bossR, bossH, 12, bossR * 0.58)
                    boss.rotation.x = pi * 0.5 if sz > 0 else -pi * 0.5
                    boss.name = f"{text(name)}.brassBoss"
        if arch.hasClasps:
            claspX = -D * 0.5 - 0.0014
            for frac in [0.27, 0.73]:
                cy = H * frac
                K.box(target, brassMat, claspX, cy, 0, 0.0038, 0.015, T_tot - 0.0004).name = f"{text(name)}.clasp"
                for sz in [-1, 1]:
                    K.box(target, brassMat, claspX + 0.010, cy, sz * (T_tot * 0.5 - 0.0010), 0.018, 0.013,
                        0.0020).name = f"{text(name)}.claspHinge"

    # 9. Optional draping silk ribbon bookmark (closed 2-manifold ribbon, never dipping below y = 0).
    if hasRibbon:
        ribMat = K.mat(ribbonColor, 0.52, 0.04, Obj(name="silk"))
        zOffset = (rem(seedNum, 7) - 3) * 0.0012
        pts = [[pageX - pageD * 0.5 + 0.018, H * 0.42, zOffset], [pageX - pageD * 0.5 - 0.004, H * 0.44, zOffset],
            [pageX - pageD * 0.5 - 0.016, H * 0.50, zOffset + 0.003], [pageX - pageD * 0.5 - 0.024, H * 0.58,
            zOffset + 0.006]] if ribbonStyle == "flat" else [[spineShoulderX - 0.018, overhang + 0.022, zOffset],
            [spineShoulderX - 0.002, overhang + 0.004, zOffset], [spineShoulderX + spineBulge + 0.006, 0.008,
            zOffset + 0.002], [spineShoulderX + spineBulge + 0.016, 0.0025, zOffset + 0.004]]
        rGeo = buildRibbonGeometry(pts, 0.0042, 0.00055)
        K.ensureOutward(rGeo)
        rib = K.solid(K.mesh(target, rGeo, ribMat))
        rib.name = f"{text(name)}.ribbon"
        rib.userData.nxNoCollide = True

    return Obj(boardT=boardT, overhang=overhang, pageH=pageH, pageD=pageD, pageT=pageT, spineShoulderX=spineShoulderX)

def buildBookEraRecord(id, spec):
    return freeze_data(Obj(id=id, style=spec.style, title=spec.title, grammar=spec.grammar,
        marblingStyle=spec.marblingStyle, styleEraStart=spec.styleEraStart, styleEraEnd=spec.styleEraEnd,
        grammarEraStart=spec.grammarEraStart, titleEraStart=spec.titleEraStart, marblingEraStart=spec.marblingEraStart))

# ── 1. Single Artisan Book ───────────────────────────────────────────────────
def createArtisanBook(K, parent, opts=undefined, *_):
    """Builds a single deterministic, watertight 2-manifold book from the 14-archetype
    historical archive, strictly enforcing `year` / `era` against anachronisms.
    """
    if opts is undefined:
        opts = Obj()
    spec = resolveBookSpec(opts)
    orientation = "flat" if opts.orientation == "flat" else "upright"
    name = uid("ArtisanBook", opts.name)
    g = K.anchor(parent, name)

    if orientation == "upright":
        seat(g, Obj(x=default(opts.x, 0), y=default(opts.y, 0), z=default(opts.z, 0), yaw=default(opts.yaw,
            0) - pi * 0.5))
        assembleBookMeshes(K, g, name, spec, Obj(showCoverTitle=bool(opts.showCoverTitle), ribbonStyle="shelf"))
    else:
        seat(g, Obj(x=default(opts.x, 0), y=default(opts.y, 0), z=default(opts.z, 0), yaw=default(opts.yaw, 0)))
        body = K.anchor(g, f"{text(name)}.flatBody", 0, spec.thickness * 0.5, 0)
        body.rotation.order = "YXZ"
        body.rotation.set(pi * 0.5, pi, 0)
        inner = K.anchor(body, f"{text(name)}.centered", 0, -spec.height * 0.5, 0)
        assembleBookMeshes(K, inner, name, spec, Obj(showCoverTitle=True, ribbonStyle="flat"))

    D = spec.depth
    H = spec.height
    T_tot = spec.thickness

    grip = gripAnchor(K, g, f"{text(name)}.grip", D * 0.5, H * 0.5, 0,
        "book_hold") if orientation == "upright" else gripAnchor(K, g, f"{text(name)}.grip", D * 0.5, T_tot * 0.5, 0,
        "book_hold")
    spineAnchor = K.anchor(g, f"{text(name)}.spineAnchor", D * 0.5, H * 0.5,
        0) if orientation == "upright" else K.anchor(g, f"{text(name)}.spineAnchor", -D * 0.5, T_tot * 0.5, 0)
    restAnchor = K.anchor(g, f"{text(name)}.restAnchor", 0, H, 0) if orientation == "upright" else K.anchor(g,
        f"{text(name)}.restAnchor", 0, T_tot, 0)
    topAnchor = K.anchor(g, f"{text(name)}.topAnchor", 0, H, 0) if orientation == "upright" else K.anchor(g,
        f"{text(name)}.topAnchor", 0, T_tot, 0)

    eraRecord = buildBookEraRecord(name, spec)
    g.userData.nx = merge(g.userData.nx or Obj(), bookEra=eraRecord)

    if not opts._untagged:
        variantId = f"book.artisan_{text(spec.style)}"
        variant = ARTISAN_BOOK_VARIANTS[variantId]
        tagProp(g, merge(Obj(id=name, key=bool(opts.key)), Obj(stackTop=Obj(y=T_tot, rect=Obj(minX=-D * 0.5,
            maxX=D * 0.5, minZ=-H * 0.5, maxZ=H * 0.5), kind="book")) if orientation == "flat" else Obj(), bodySpec(g,
            variant)))

        if orientation == "upright":
            tagAnchors(g, Obj(grips=Obj(at=[D * 0.5, H * 0.5, 0], y=[0, 1, 0], z=[1, 0, 0], radius=T_tot * 0.5,
                length=H, hands=1, role="support", handPose="book_hold", name="spine"), rest=Obj(at=[0, H, 0], y=[0, 1,
                0], z=[1, 0, 0], kind="hand", width=T_tot, depth=D, name="top")))
        else:
            tagAnchors(g, Obj(grips=Obj(at=[D * 0.5, T_tot * 0.5, 0], y=[0, 0, 1], z=[1, 0, 0], radius=T_tot * 0.5,
                length=H, hands=1, role="support", handPose="book_hold", name="foreEdge"), rest=Obj(at=[0, T_tot, 0],
                y=[0, 1, 0], z=[0, 0, 1], kind="hand", width=D, depth=H, name="top")))

    return expose(g, Obj(), Obj(grip=grip, spine=spineAnchor, rest=restAnchor, top=topAnchor), Obj(style=spec.style,
        title=spec.title, author=spec.author, volume=spec.volume, grammar=spec.grammar,
        marblingStyle=spec.marblingStyle, eraStart=spec.styleEraStart, eraEnd=spec.styleEraEnd,
        titleEraStart=spec.titleEraStart, grammarEraStart=spec.grammarEraStart, marblingEraStart=spec.marblingEraStart,
        height=H, depth=D, thickness=T_tot, orientation=orientation, color=spec.baseColor, labelColor=spec.labelColor,
        bands=spec.bands, hasRibbon=spec.hasRibbon))

# ── 2. Varied Shelf Book Row (Zero-Overlap, Zero-Anachronism Packing) ────────
def createVariedBookRow(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    width, maxHeight, maxDepth, seed, year, era, allowHeirlooms, disorder, fillRatio, includeStacks, includeBookmarks, optName = fields(opts,
        width=0.90, maxHeight=0.34, maxDepth=0.25, seed=1001, year=None, era=None, allowHeirlooms=False, disorder=0.38,
        fillRatio=0.90, includeStacks=True, includeBookmarks=True, name=undefined)

    name = uid("VariedBookRow", optName)
    g = seat(K.anchor(parent, name), opts)
    rng = lcg(hashSeed(seed, 211))
    clampedDisorder = clamp(disorder, 0, 1)
    targetFill = clamp(fillRatio, 0.35, 0.99)
    eraOpts = Obj(year=year, era=era, allowHeirlooms=allowHeirlooms)
    eraInfo = resolveBookEra(eraOpts)
    allowedStyles = stylesForYear(eraOpts)

    safeMaxH = max(0.165, maxHeight - 0.006)
    safeMaxD = max(0.125, maxDepth - 0.008)
    shelfMinX = -width * 0.5
    shelfMaxX = width * 0.5
    fillLimitX = shelfMinX + width * targetFill
    GAP = 0.0014
    zJitterMax = 0.014 * (0.35 + 0.65 * clampedDisorder)

    placements = []
    booksMeta = []
    cursorX = shelfMinX + 0.003
    lastVertical = None
    hasHorizontalStack = False
    seriesCount = 0
    bookIdx = 0

    def sampleDims(style):
        a = ARTISAN_BOOK_ARCHIVE[style]
        return Obj(height=clamp(lerp(a.dims.h[0], a.dims.h[1], rng()), 0.155, safeMaxH), depth=clamp(lerp(a.dims.d[0],
            a.dims.d[1], rng()), 0.115, safeMaxD), thickness=clamp(lerp(a.dims.t[0], a.dims.t[1], rng()), 0.016, 0.068))

    def zForDepth(d):
        nominalFront = safeMaxD * 0.5 - 0.014
        jitter = (rng() * 2 - 1) * zJitterMax
        spineZ = clamp(nominalFront + jitter, -safeMaxD * 0.5 + d, safeMaxD * 0.5)
        return spineZ - d * 0.5

    while cursorX < fillLimitX - 0.028:
        remaining = fillLimitX - cursorX
        totalRemaining = shelfMaxX - cursorX - 0.004

        # 1. Tucked horizontal mini-stack (2–3 flat books).
        if includeStacks and not hasHorizontalStack and len(placements) >= 3 and remaining >= 0.21 and rng() < 0.24 + 0.22 * clampedDisorder:
            stackSpan = min(0.215, remaining - 0.03, safeMaxH)
            stackCount = 3 if rng() < 0.55 else 2
            sy = 0
            maxFlatW = 0
            stackEntries = []
            prevW = stackSpan
            prevD = min(0.168, safeMaxD - 0.008)

            for si in range(stackCount):
                sStyle = pickWeightedStyle(allowedStyles, eraInfo.maxYear, rng)
                flatW = clamp(prevW - si * lerp(0.006, 0.014, rng()), 0.155, prevW)
                flatD = clamp(prevD - si * lerp(0.004, 0.010, rng()), 0.115, prevD)
                flatT = clamp(lerp(0.022, 0.038, rng()), 0.018, 0.044)
                if sy + flatT > safeMaxH - 0.02:
                    break
                stackEntries.append(Obj(style=sStyle, height=flatW, depth=flatD, thickness=flatT, y=sy))
                sy += flatT
                maxFlatW = max(maxFlatW, flatW)
                prevW = flatW
                prevD = flatD

            if len(stackEntries) >= 2 and cursorX + maxFlatW + GAP <= shelfMaxX - 0.004:
                cx_2 = cursorX + maxFlatW * 0.5
                cz_2 = zForDepth(stackEntries[0].depth)
                for si in range(len(stackEntries)):
                    e = stackEntries[si]
                    subYaw = pi * 0.5 + (rng() - 0.5) * 0.06 * clampedDisorder
                    b_2 = createArtisanBook(K, g, merge(Obj(_untagged=True,
                        name=f"{text(name)}.flat.{((bookIdx := bookIdx + 1) - 1)}", orientation="flat", style=e.style,
                        height=e.height, depth=e.depth, thickness=e.thickness), eraOpts, ribbon=False,
                        seed=hashSeed(seed, 500 + bookIdx * 17), x=cx_2, y=e.y, z=cz_2, yaw=subYaw))
                    booksMeta.append(b_2.userData.info)
                placements.append(Obj(kind="horizontal_stack", minX=cursorX, maxX=cursorX + maxFlatW, minY=0, maxY=sy,
                    count=len(stackEntries)))
                cursorX += maxFlatW + GAP + 0.003
                lastVertical = None
                hasHorizontalStack = True
                continue

        # 2. Multi-volume matching series (2–3 consecutive Roman numerals I, II, III).
        if seriesCount < 2 and remaining >= 0.12 and rng() < 0.22:
            volCount = 3 if remaining >= 0.17 and rng() < 0.55 else 2
            seriesPool = [s for s in allowedStyles if s != "paper_boards" and s != "dust_jacket"]
            seriesStyle = pickWeightedStyle(seriesPool if len(seriesPool) else allowedStyles, eraInfo.maxYear, rng)
            dims_2 = sampleDims(seriesStyle)
            volT = clamp(dims_2.thickness, 0.026, 0.044)
            totalSeriesW = volCount * (volT + GAP)
            if cursorX + totalSeriesW <= fillLimitX:
                seriesSeed = hashSeed(seed, 800 + bookIdx * 23)
                seriesRng = lcg(seriesSeed)
                sharedTitleObj = pickEraTitle(seriesStyle, eraInfo.maxYear, seriesRng)
                sharedAuthor = AUTHORS_POOL[math.floor(seriesRng() * len(AUTHORS_POOL))]
                arch = ARTISAN_BOOK_ARCHIVE[seriesStyle]
                sharedGrammar = pickEraGrammar(arch, eraInfo.maxYear, seriesRng)
                sharedSpec = resolveBookSpec(merge(Obj(style=seriesStyle, grammar=sharedGrammar, seed=seriesSeed),
                    eraOpts))
                sharedZ = zForDepth(dims_2.depth)

                for vi in range(volCount):
                    cx_2 = cursorX + volT * 0.5
                    b_2 = createArtisanBook(K, g, merge(Obj(_untagged=True,
                        name=f"{text(name)}.series.{((bookIdx := bookIdx + 1) - 1)}", style=seriesStyle,
                        grammar=sharedGrammar, title=sharedTitleObj.text, author=sharedAuthor,
                        volume=ROMAN_NUMERALS[vi], color=sharedSpec.baseColor, labelColor=sharedSpec.labelColor,
                        secondLabelColor=sharedSpec.secondLabelColor, inkColor=sharedSpec.inkColor,
                        marblingStyle=sharedSpec.marblingStyle, marbledPalette=sharedSpec.marbledPalette,
                        height=clamp(dims_2.height + (rng() - 0.5) * 0.0014, 0.155, safeMaxH), depth=dims_2.depth,
                        thickness=volT), eraOpts, ribbon=False, seed=seriesSeed + vi * 7, x=cx_2, y=0,
                        z=sharedZ + (rng() - 0.5) * 0.0025))
                    # Preserve exact titleEraStart on series items.
                    b_2.userData.nx.bookEra = freeze_data(merge(b_2.userData.nx.bookEra,
                        titleEraStart=sharedTitleObj.eraStart))
                    b_2.userData.info.titleEraStart = sharedTitleObj.eraStart
                    booksMeta.append(b_2.userData.info)
                    placements.append(Obj(kind="series", minX=cursorX, maxX=cursorX + volT, minY=0, maxY=dims_2.height))
                    lastVertical = Obj(rightX=cursorX + volT, height=dims_2.height)
                    cursorX += volT + GAP
                seriesCount += 1
                continue

        # 3. Trig-exact leaning end-book touching neighbor & shelf with ZERO overlap or float!
        roomLeft = shelfMaxX - cursorX - 0.005
        if lastVertical and clampedDisorder >= 0.15 and cursorX >= fillLimitX - 0.11 and roomLeft >= 0.065:
            leanStyle = pickWeightedStyle(allowedStyles, eraInfo.maxYear, rng)
            rawDims = sampleDims(leanStyle)
            leanH = clamp(min(rawDims.height, lastVertical.height - 0.006), 0.155, safeMaxH - 0.008)
            leanT = clamp(rawDims.thickness, 0.018, 0.036)
            maxAngle = min(0.28, 0.10 + 0.18 * clampedDisorder)
            theta = lerp(0.11, maxAngle, rng())
            while theta > 0.07 and (leanH * sin(theta) + leanT * cos(theta) + GAP > roomLeft or leanT * sin(theta)
                    + leanH * cos(theta) > safeMaxH):
                theta -= 0.02
            spanX = leanH * sin(theta) + leanT * cos(theta)
            spanY = leanT * sin(theta) + leanH * cos(theta)
            if theta >= 0.07 and spanX + GAP <= roomLeft and spanY <= safeMaxH:
                xPivot = lastVertical.rightX + GAP + leanH * sin(theta)
                zCenter = zForDepth(rawDims.depth)
                pivot = K.anchor(g, f"{text(name)}.leanPivot.{bookIdx}", xPivot, 0, zCenter)
                pivot.rotation.z = theta
                b_2 = createArtisanBook(K, pivot, merge(Obj(_untagged=True,
                    name=f"{text(name)}.lean.{((bookIdx := bookIdx + 1) - 1)}", style=leanStyle, height=leanH,
                    depth=rawDims.depth, thickness=leanT), eraOpts, ribbon=False, seed=hashSeed(seed,
                    1200 + bookIdx * 31), x=leanT * 0.5, y=0, z=0))
                booksMeta.append(b_2.userData.info)
                placements.append(Obj(kind="leaning", minX=lastVertical.rightX + GAP, maxX=xPivot + leanT * cos(theta),
                    minY=0, maxY=spanY, angleRad=theta))
                cursorX = xPivot + leanT * cos(theta) + GAP
                break

        # 4. Standard upright varied volume.
        style = pickWeightedStyle(allowedStyles, eraInfo.maxYear, rng)
        dims = sampleDims(style)
        if cursorX + dims.thickness > min(fillLimitX, shelfMaxX - 0.004):
            if totalRemaining >= 0.018 and cursorX + 0.018 <= fillLimitX:
                dims.thickness = min(dims.thickness, fillLimitX - cursorX - GAP)
            else:
                break
        if dims.thickness < 0.016:
            break

        cx = cursorX + dims.thickness * 0.5
        cz = zForDepth(dims.depth)
        giveRibbon = includeBookmarks and (rng() < 0.45 if style == "worn_octavo" else rng() < 0.07)
        b = createArtisanBook(K, g, merge(Obj(_untagged=True, name=f"{text(name)}.vol.{((bookIdx := bookIdx + 1) - 1)}",
            style=style, height=dims.height, depth=dims.depth, thickness=dims.thickness), eraOpts, ribbon=giveRibbon,
            seed=hashSeed(seed, 2000 + bookIdx * 43), x=cx, y=0, z=cz))
        booksMeta.append(b.userData.info)
        placements.append(Obj(kind="upright", minX=cursorX, maxX=cursorX + dims.thickness, minY=0, maxY=dims.height))
        lastVertical = Obj(rightX=cursorX + dims.thickness, height=dims.height)
        cursorX += dims.thickness + GAP

    if len(booksMeta) == 0:
        b = createArtisanBook(K, g, merge(Obj(_untagged=True, name=f"{text(name)}.vol.0", style=allowedStyles[0],
            height=clamp(0.22, 0.155, safeMaxH), depth=clamp(0.15, 0.115, safeMaxD), thickness=min(0.032,
            width - 0.006)), eraOpts, seed=hashSeed(seed, 3001), x=0, y=0, z=0))
        booksMeta.append(b.userData.info)
        placements.append(Obj(kind="upright", minX=-0.016, maxX=0.016, minY=0, maxY=0.22))

    tagProp(g, merge(Obj(id=name, shelfRow=opts.shelfRow or None), bodySpec(g,
        ARTISAN_BOOK_VARIANTS["book.artisan_row"])))

    return expose(g, Obj(), Obj(left=K.anchor(g, f"{text(name)}.left", shelfMinX, 0, 0), right=K.anchor(g,
        f"{text(name)}.right", shelfMaxX, 0, 0)), Obj(width=width, usedWidth=cursorX - shelfMinX, maxHeight=maxHeight,
        maxDepth=maxDepth, year=eraInfo.targetYear, bookCount=len(booksMeta), placements=placements, books=booksMeta))

# ── 3. Varied Desk Book Stack ────────────────────────────────────────────────
def buildTopOpenSpread(K, parent, name, D, H, seed):
    matCover = T.MeshStandardMaterial(Obj(name="leather", color="#4E241E", roughness=0.52, metalness=0.02))
    pageCraft = createPageEdgesTexture(Obj(treatment="natural", aging=0.35, seed=seed))
    matPage = T.MeshStandardMaterial(Obj(name="paper", color="#FFFFFF", map=pageCraft.map,
        roughnessMap=pageCraft.roughnessMap, bumpMap=pageCraft.bumpMap, bumpScale=0.0014, roughness=1.0, metalness=0.0))
    spreadW = D * 1.85
    boardT = 0.003
    pageT = 0.009
    K.boxOn(parent, matCover, 0, 0, 0, spreadW, boardT, H).name = f"{text(name)}.openCover"
    K.boxOn(parent, matPage, -spreadW * 0.24, boardT, 0, spreadW * 0.45, pageT, H
        - 0.008).name = f"{text(name)}.openPageL"
    K.boxOn(parent, matPage, spreadW * 0.24, boardT, 0, spreadW * 0.45, pageT, H
        - 0.008).name = f"{text(name)}.openPageR"
    K.boxOn(parent, matPage, 0, boardT, 0, spreadW * 0.06, pageT * 0.55, H - 0.008).name = f"{text(name)}.openGutter"
    return Obj(totalH=boardT + pageT, topW=spreadW, topD=H)

def createVariedBookStack(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    count, seed, year, era, allowHeirlooms, topOpen, ribbon, optName = fields(opts, count=4, seed=2001, year=None,
        era=None, allowHeirlooms=False, topOpen=False, ribbon=True, name=undefined)

    n = clamp(iround(count), 1, 7)
    name = uid("VariedBookStack", optName)
    g = seat(K.anchor(parent, name), opts)
    rng = lcg(hashSeed(seed, 313))
    eraOpts = Obj(year=year, era=era, allowHeirlooms=allowHeirlooms)
    eraInfo = resolveBookEra(eraOpts)
    allowed = stylesForYear(eraOpts)

    prevH = lerp(0.255, 0.305, rng())
    prevD = lerp(0.180, 0.220, rng())
    y = 0
    topInfo = None
    booksMeta = []

    for i in irange(n):
        frac = div(i, n - 1) if n > 1 else 0
        style = undefined
        if i == 0 and includes(allowed, "leather_raised_bands") and rng() < 0.55:
            style = "leather_raised_bands"
        elif i == n - 1 and includes(allowed, "worn_octavo") and rng() < 0.45:
            style = "worn_octavo"
        else:
            style = pickWeightedStyle(allowed, eraInfo.maxYear, rng)

        bH = prevH if i == 0 else clamp(prevH * lerp(0.84, 0.96, rng()), 0.158, prevH)
        bD = prevD if i == 0 else clamp(prevD * lerp(0.85, 0.96, rng()), 0.118, prevD)
        bT = clamp(lerp(0.044, 0.022, frac) + (rng() - 0.5) * 0.008, 0.018, 0.056)

        ox = 0 if i == 0 else (rng() - 0.5) * min(0.014, (prevH - bH) * 0.5 + 0.004)
        oz = 0 if i == 0 else (rng() - 0.5) * min(0.012, (prevD - bD) * 0.5 + 0.004)
        yaw = pi * 0.5 + (rng() - 0.5) * (0.12 if i == 0 else 0.26)

        b = createArtisanBook(K, g, merge(Obj(_untagged=True, name=f"{text(name)}.book.{i}", orientation="flat",
            style=style, height=bH, depth=bD, thickness=bT), eraOpts, ribbon=ribbon and i == n - 1 and not topOpen,
            showCoverTitle=True, seed=hashSeed(seed, 4100 + i * 29), x=ox, y=y, z=oz, yaw=yaw))

        booksMeta.append(merge(b.userData.info, baseY=y, topY=y + bT, x=ox, z=oz, yaw=yaw))
        topInfo = Obj(x=ox, z=oz, w=bH, d=bD, y=y + bT, yaw=yaw)
        y += bT
        prevH = bH
        prevD = bD

    if topOpen:
        openAnchor = K.anchor(g, f"{text(name)}.topOpen", topInfo.x, y, topInfo.z)
        openAnchor.rotation.y = (rng() - 0.5) * 0.14
        openSpec = buildTopOpenSpread(K, openAnchor, name, min(0.135, topInfo.d * 0.72), min(0.195, topInfo.w * 0.85),
            hashSeed(seed, 4999))
        y += openSpec.totalH
        topInfo = Obj(x=topInfo.x, z=topInfo.z, w=openSpec.topW, d=openSpec.topD, y=y, yaw=openAnchor.rotation.y)

    surfHalfW = topInfo.w * 0.44
    surfHalfD = topInfo.d * 0.44
    surface = tagSurface(g, Obj(id=f"{text(name)}.top", type="pedestal", topY=y, rect=Obj(minX=topInfo.x - surfHalfW,
        maxX=topInfo.x + surfHalfW, minZ=topInfo.z - surfHalfD, maxZ=topInfo.z + surfHalfD), edges=Obj(minX="free",
        maxX="free", minZ="free", maxZ="free")))

    baseBook = booksMeta[0]
    topAnchor = K.anchor(g, f"{text(name)}.top", topInfo.x, y, topInfo.z)
    restAnchor = K.anchor(g, f"{text(name)}.rest", topInfo.x, y, topInfo.z)
    spineAnchor = K.anchor(g, f"{text(name)}.spine", 0, y * 0.5, baseBook.depth * 0.5)
    grip = gripAnchor(K, g, f"{text(name)}.grip", 0, y * 0.5, baseBook.depth * 0.5, "book_hold")

    tagProp(g, merge(Obj(id=name, key=bool(opts.key), stackTop=Obj(y=y, rect=Obj(minX=topInfo.x - surfHalfW,
        maxX=topInfo.x + surfHalfW, minZ=topInfo.z - surfHalfD, maxZ=topInfo.z + surfHalfD), kind="book")), bodySpec(g,
        ARTISAN_BOOK_VARIANTS["book.artisan_stack"])))

    tagAnchors(g, Obj(grips=Obj(at=[0, baseBook.thickness * 0.5, baseBook.depth * 0.5], y=[1, 0, 0], z=[0, 0, 1],
        radius=max(0.012, baseBook.thickness * 0.5), length=baseBook.height, hands=1, role="support",
        handPose="book_hold", name="base"), rest=Obj(at=[topInfo.x, y, topInfo.z], y=[0, 1, 0], z=[0, 0, 1],
        kind="hand", width=topInfo.w * 0.85, depth=topInfo.d * 0.85, name="top")))

    return expose(g, Obj(), Obj(grip=grip, spine=spineAnchor, rest=restAnchor, top=topAnchor), Obj(height=y,
        count=len(booksMeta), topOpen=bool(topOpen), year=eraInfo.targetYear, surfaceId=surface.id, books=booksMeta))

# ── 4. Zero-Anachronism Era Audit Gate (`auditBooksEra`) ────────────────────
def auditBooksEra(root, year, opts=undefined):
    """Audits every artisan book under `root` (standalone, in rows, or in stacks)
    against a target historical `year`, flagging any future binding style,
    spine decoration grammar, marbling style, or title as a hard `BOOK_ANACHRONISM`.
    """
    if opts is undefined:
        opts = Obj()
    if not is_number(year) or not is_finite(year):
        raise RangeError(f"auditBooksEra: year must be a finite number (got {text(year)})")
    violations = []
    checked = 0

    def fn(obj, *_):
        nonlocal checked
        rec = get(get(obj.userData, "nx"), "bookEra")
        if not rec:
            return
        checked += 1
        if rec.styleEraStart > year:
            violations.append(Obj(code="BOOK_ANACHRONISM", subcode="STYLE_FUTURE", severity="hard", ids=[rec.id],
                measured=rec.styleEraStart, required=f"<= {text(year)}",
                message=f"{text(rec.id)} uses binding style \"{text(rec.style)}\" (from {text(rec.styleEraStart)}) in a {text(year)} scene"))
        if rec.grammarEraStart > year:
            violations.append(Obj(code="BOOK_ANACHRONISM", subcode="GRAMMAR_FUTURE", severity="hard", ids=[rec.id],
                measured=rec.grammarEraStart, required=f"<= {text(year)}",
                message=f"{text(rec.id)} uses spine grammar \"{text(rec.grammar)}\" (from {text(rec.grammarEraStart)}) in a {text(year)} scene"))
        if rec.titleEraStart > year:
            violations.append(Obj(code="BOOK_ANACHRONISM", subcode="TITLE_FUTURE", severity="hard", ids=[rec.id],
                measured=rec.titleEraStart, required=f"<= {text(year)}",
                message=f"{text(rec.id)} uses title \"{text(rec.title)}\" (from {text(rec.titleEraStart)}) in a {text(year)} scene"))
        if rec.marblingStyle and rec.marblingEraStart > year:
            violations.append(Obj(code="BOOK_ANACHRONISM", subcode="MARBLING_FUTURE", severity="hard", ids=[rec.id],
                measured=rec.marblingEraStart, required=f"<= {text(year)}",
                message=f"{text(rec.id)} uses marbling \"{text(rec.marblingStyle)}\" (from {text(rec.marblingEraStart)}) in a {text(year)} scene"))
        if opts.strictActive and rec.styleEraEnd is not None:
            arch = at(ARTISAN_BOOK_ARCHIVE, rec.style)
            slack = default(get(arch, "heirloomYears") if nil(opts.heirloomSlack) else opts.heirloomSlack, 60)
            if year > rec.styleEraEnd + slack:
                violations.append(Obj(code="BOOK_ANACHRONISM", subcode="STYLE_OBSOLETE", severity="hard", ids=[rec.id],
                    measured=rec.styleEraEnd, required=f">= {text(year - slack)}",
                    message=f"{text(rec.id)} uses obsolete binding style \"{text(rec.style)}\" (ended {text(rec.styleEraEnd)}) in a {text(year)} scene"))
    root.traverseVisible(fn)

    counts = Obj()
    for v in violations:
        counts[v.code] = (at(counts, v.code) or 0) + 1
    return Obj(ok=len(violations) == 0, year=year, checked=checked, violations=violations, counts=counts,
        stats=Obj(checked=checked, year=year))

ARTISAN_BOOK_CATALOG = freeze_data(Obj(createArtisanBook=createArtisanBook, createVariedBookRow=createVariedBookRow,
    createVariedBookStack=createVariedBookStack))
