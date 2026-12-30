# SPDX-License-Identifier: MIT
# Translated from src/library/surface_craft.js. Do not edit.
"""NEngine Procedural Surface Craft Library

Pure-JS, zero-external-asset, seeded deterministic `THREE.DataTexture` and PBR
material builders tailored to NEngine's Night Study editorial aesthetic
(`maxSrgbChannel <= 243`, restrained tactile relief, signature-keyed caching).

Historical bookbinding surfaces follow Ligatus Language of Bindings terminology:
  - Crushed morocco, sprinkled calf (veau moucheté), blind-tooled calf, alum-tawed pigskin
  - Turkish stone (caillouté, 1600+), French shell (1650+), Dutch comb (Nonpareil, 1670+)
  - 13 era-dated historical spine decoration grammars (1400 medieval blind to 2025 graphic)
  - Woven two-tone endbands and natural/gilt/sprinkled/marbled textblock page edges
"""
import math
from ..js import (Map, Obj, Regex, Uint8Array, at, call, default, div, fields, fixed, freeze_data, get, i32, includes,
    irange, iround, is_object, join, length, nil, parse_int, rem, replace, set_item, slice_of, split, take,
    text as js_text, truthy, u32, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, ease, hash2, smoothNoise2, hashSeed, hash01, sin, cos, tau, pi)

MAX_SRGB = 243

TEXTURE_CACHE = Map()

def clearSurfaceCraftCache():
    for entry in TEXTURE_CACHE.values():
        if get(entry, "isTexture"):
            call(entry.dispose)
        elif entry and is_object(entry):
            call(get(entry.map, "dispose"))
            call(get(entry.roughnessMap, "dispose"))
            call(get(entry.bumpMap, "dispose"))
    TEXTURE_CACHE.clear()

def getSurfaceCraftCacheSize():
    return TEXTURE_CACHE.size

def cached(key, build, *_):
    hit = TEXTURE_CACHE.get(key)
    if not hit:
        hit = build()
        TEXTURE_CACHE.set(key, hit)
    return hit

def hexRGB(hex, *_):
    clean = replace(js_text(hex or "#4A3628"), "#", "")
    full = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2] if len(clean) == 3 else clean
    n = parse_int(full, 16)
    return [u32(i32(n) >> 16) & 255, u32(i32(n) >> 8) & 255, u32(n) & 255]

def clampSrgb(v):
    r = iround(v)
    return 0 if r < 0 else MAX_SRGB if r > MAX_SRGB else r

def clampByte(v):
    r = iround(v)
    return 0 if r < 0 else 255 if r > 255 else r

# ── 1. Wood Craft ────────────────────────────────────────────────────────────
WOOD_SPECIES = freeze_data(Obj(mahogany=freeze_data(Obj(registry="mahogany", early=[88, 43, 29], late=[72, 34, 22],
    pore=[38, 17, 12], chatoyance=[108, 56, 36], ringFreq=8, ringWeight=0.24, ribbonFreq=5, fiberContrast=0.42,
    poreDensity=0.58, knotCount=0, roughBase=0.37, roughSpread=0.11, bumpScale=0.0014, tile=[0.65, 1.35])),
    walnut=freeze_data(Obj(registry="walnut", early=[82, 61, 45], late=[60, 43, 31], pore=[31, 22, 16], chatoyance=[100,
    76, 56], ringFreq=7, ringWeight=0.34, ribbonFreq=4, fiberContrast=0.54, poreDensity=0.72, knotCount=1,
    roughBase=0.40, roughSpread=0.13, bumpScale=0.0018, tile=[0.65, 1.35])), dark_oak=freeze_data(Obj(registry="oak",
    early=[76, 60, 45], late=[54, 42, 31], pore=[28, 21, 15], chatoyance=[94, 75, 56], ringFreq=9, ringWeight=0.35,
    ribbonFreq=6, fiberContrast=0.58, poreDensity=0.80, knotCount=1, roughBase=0.46, roughSpread=0.14, bumpScale=0.0022,
    tile=[0.65, 1.35])), ebony=freeze_data(Obj(registry="ebony", early=[40, 34, 30], late=[27, 23, 21], pore=[16, 14,
    13], chatoyance=[54, 43, 35], ringFreq=10, ringWeight=0.20, ribbonFreq=7, fiberContrast=0.35, poreDensity=0.36,
    knotCount=0, roughBase=0.29, roughSpread=0.08, bumpScale=0.0010, tile=[0.60, 1.25])),
    aged_cherry=freeze_data(Obj(registry="cherry", early=[114, 65, 41], late=[96, 53, 33], pore=[58, 31, 19],
    chatoyance=[132, 78, 49], ringFreq=7, ringWeight=0.22, ribbonFreq=5, fiberContrast=0.36, poreDensity=0.42,
    knotCount=0, roughBase=0.39, roughSpread=0.10, bumpScale=0.0013, tile=[0.65, 1.30])),
    pine=freeze_data(Obj(registry="pine", early=[148, 119, 84], late=[128, 98, 66], pore=[90, 67, 44], chatoyance=[162,
    133, 96], ringFreq=9, ringWeight=0.32, ribbonFreq=4, fiberContrast=0.44, poreDensity=0.30, knotCount=2,
    roughBase=0.54, roughSpread=0.11, bumpScale=0.0018, tile=[0.70, 1.40]))))

def makeWoodMaterial(K, species=undefined, opts=undefined):
    if species is undefined:
        species = "walnut"
    if opts is undefined:
        opts = Obj()
    craft = createWoodCraftTexture(species, opts)
    spec = at(WOOD_SPECIES, species) or WOOD_SPECIES.walnut
    return T.MeshStandardMaterial(Obj(name=opts.name if truthy(opts.name) else spec.registry,
        color=opts.tint if truthy(opts.tint) else "#FFFFFF", map=craft.map, roughnessMap=craft.roughnessMap,
        bumpMap=craft.bumpMap, bumpScale=craft.bumpScale if nil(opts.bumpScale) else opts.bumpScale,
        roughness=default(opts.roughness, 1.0), metalness=default(opts.metalness, 0.02)))

# ── 2. Stone & Plaster Craft ─────────────────────────────────────────────────
STONE_STYLES = freeze_data(Obj(gothic_ashlar=freeze_data(Obj(registry="limestone", base=[88, 82, 74], mortar=[44, 40,
    36], mineralA=[98, 90, 78], mineralB=[74, 72, 70], cols=3, rows=6, jointU=0.016, jointV=0.028, roughBase=0.78,
    bumpScale=0.005, tile=[1.35, 1.35])), weathered_slate=freeze_data(Obj(registry="slateStone", base=[58, 63, 68],
    mortar=[32, 35, 38], mineralA=[72, 78, 84], mineralB=[46, 48, 52], cols=2, rows=4, jointU=0.01, jointV=0.014,
    roughBase=0.64, bumpScale=0.0045, tile=[1.1, 1.1])), aged_plaster=freeze_data(Obj(registry="plaster", base=[122,
    114, 102], mortar=[98, 90, 80], mineralA=[134, 125, 110], mineralB=[104, 96, 86], cols=0, rows=0, jointU=0,
    jointV=0, roughBase=0.88, bumpScale=0.0028, tile=[1.6, 1.6])),
    carved_limestone=freeze_data(Obj(registry="limestone", base=[138, 128, 112], mortar=[82, 74, 64], mineralA=[152,
    142, 124], mineralB=[118, 108, 94], cols=2, rows=4, jointU=0.011, jointV=0.016, roughBase=0.74, bumpScale=0.0036,
    tile=[1.2, 1.2]))))

STONE_STYLE_ALIASES = freeze_data(Obj(ashlar="gothic_ashlar", slate="weathered_slate", plaster="aged_plaster",
    limestone="carved_limestone"))

def makeStoneMaterial(K, style="gothic_ashlar", opts=undefined):
    if opts is undefined:
        opts = Obj()
    craft = createStoneCraftTexture(style, opts)
    spec = at(STONE_STYLES, craft.style) or STONE_STYLES.gothic_ashlar
    return T.MeshStandardMaterial(Obj(name=opts.name if truthy(opts.name) else spec.registry,
        color=opts.tint if truthy(opts.tint) else "#FFFFFF", map=craft.map, roughnessMap=craft.roughnessMap,
        bumpMap=craft.bumpMap, bumpScale=craft.bumpScale if nil(opts.bumpScale) else opts.bumpScale,
        roughness=default(opts.roughness, 1.0), metalness=default(opts.metalness, 0.0)))

# ── 3. Historical Leather, Velvet, Wool, Cloth, Vellum, Marbled Paper & Parchment ─
TEXTILE_TYPES = freeze_data(["tooled_leather", "crushed_velvet", "wool_twill", "bookcloth", "aged_vellum",
    "marbled_paper", "laid_parchment", "paper_boards"])

TEXTILE_TYPE_ALIASES = freeze_data(Obj(leather="tooled_leather", velvet="crushed_velvet", wool="wool_twill",
    wool_broadcloth="wool_twill", broadcloth="wool_twill", tweed="wool_twill", cloth="bookcloth", linen="bookcloth",
    vellum="aged_vellum", parchment="laid_parchment"))

MARBLING_STYLES = freeze_data(Obj(turkish_stone=freeze_data(Obj(eraStart=1600, eraEnd=None,
    label="Turkish stone (cailloute)")), french_shell=freeze_data(Obj(eraStart=1650, eraEnd=None,
    label="French shell (escargot)")), dutch_comb=freeze_data(Obj(eraStart=1670, eraEnd=None,
    label="Dutch comb (Nonpareil)"))))

TEXTILE_REGISTRY = freeze_data(Obj(tooled_leather="leather", crushed_velvet="velvet", wool_twill="wool",
    bookcloth="linen", aged_vellum="parchment", marbled_paper="paper", laid_parchment="paper", paper_boards="paper"))

# 1720 Leiden madder rose, slate blue, ochre, cream
MARBLED_PALETTES = freeze_data([["#7A4644", "#566773", "#BC985C", "#CCC1AA"],
["#2E4254", "#7B382D", "#C09A56", "#CEC2A8"],  # Prussian, Venetian red, antique gold, cream
["#264033", "#682D27", "#B49150", "#CBC0A6"],  # Forest, oxblood, ochre, parchment
["#3E2B3D", "#2D4456", "#B88D4D", "#C9BFA9"],  # Plum, indigo, amber, vellum
["#513426", "#314842", "#B5894E", "#CFC3AA"],  # Umber, verdigris, gold, cream
["#30353E", "#743D2E", "#9E7E4C", "#C4B9A3"],  # Slate, terracotta, brass, bone
])

def makeTextileMaterial(K, type_="tooled_leather", opts=undefined):
    if opts is undefined:
        opts = Obj()
    craft = createTextileCraftTexture(type_, opts)
    matteFabric = craft.type == "wool_twill" or craft.type == "crushed_velvet" or craft.type == "bookcloth"
    return T.MeshStandardMaterial(Obj(name=opts.name if truthy(opts.name) else craft.registry,
        color=opts.tint if truthy(opts.tint) else "#FFFFFF", map=craft.map, roughnessMap=craft.roughnessMap,
        bumpMap=craft.bumpMap, bumpScale=craft.bumpScale if nil(opts.bumpScale) else opts.bumpScale,
        roughness=default(opts.roughness, 1.0), metalness=(0.0 if matteFabric else 0.02) if nil(opts.metalness)
        else opts.metalness))

# ── 4. Aged Metals ───────────────────────────────────────────────────────────
METAL_PATINAS = freeze_data(Obj(tarnished_brass=freeze_data(Obj(registry="brass", bright=[194, 158, 92], tarnish=[96,
    76, 44], roughBright=0.24, roughTarnish=0.54, metalness=0.86, bumpScale=0.0014)),
    wrought_iron=freeze_data(Obj(registry="wroughtIron", bright=[76, 74, 72], tarnish=[36, 33, 31], roughBright=0.48,
    roughTarnish=0.78, metalness=0.72, bumpScale=0.0026)), oxidized_bronze=freeze_data(Obj(registry="bronze",
    bright=[132, 98, 64], tarnish=[58, 68, 56], roughBright=0.32, roughTarnish=0.66, metalness=0.8, bumpScale=0.002))))

def makeMetalPatinaMaterial(K, kind="tarnished_brass", opts=undefined):
    if opts is undefined:
        opts = Obj()
    craft = createMetalPatinaTexture(kind, opts)
    return T.MeshStandardMaterial(Obj(name=opts.name if truthy(opts.name) else craft.registry,
        color=opts.tint if truthy(opts.tint) else "#FFFFFF", map=craft.map, roughnessMap=craft.roughnessMap,
        bumpMap=craft.bumpMap, bumpScale=craft.bumpScale if nil(opts.bumpScale) else opts.bumpScale,
        roughness=default(opts.roughness, 1.0), metalness=craft.metalness if nil(opts.metalness) else opts.metalness))

# ── 5. Woven Striped Endbands & Page-Block Edge Treatments ──────────────────
# ── 6. 13 Era-Dated Historical Spine Grammars & Crisp Serif Rasterizer ──────
SPINE_GRAMMARS = freeze_data(Obj(medieval_blind_plain=freeze_data(Obj(eraStart=1400, eraEnd=1620, gold=False,
    label="Medieval blind-tooled unlabelled spine")), limp_vellum_ink=freeze_data(Obj(eraStart=1450, eraEnd=1835,
    gold=False, label="Limp vellum hand-inked spine")), scholar_blind_unlabelled=freeze_data(Obj(eraStart=1580,
    eraEnd=1860, gold=False, label="Blind-tooled scholar calf (unlabelled)")),
    scholar_single_skiver=freeze_data(Obj(eraStart=1660, eraEnd=1875, gold=True,
    label="Blind-tooled calf with single morocco skiver")), gilt_extra_rosette=freeze_data(Obj(eraStart=1680,
    eraEnd=1910, gold=True, label="Compartmented gilt spine with floral rosettes")),
    gilt_extra_seme=freeze_data(Obj(eraStart=1620, eraEnd=1850, gold=True,
    label="French seme gilt spine with diapered fleurs-de-lis")), gilt_extra_fleur=freeze_data(Obj(eraStart=1690,
    eraEnd=1915, gold=True, label="Double-skiver gilt spine with fleur-de-lis tools")),
    gilt_extra_starburst=freeze_data(Obj(eraStart=1720, eraEnd=1915, gold=True,
    label="Compartmented gilt spine with starburst stamps")), gilt_extra_urn=freeze_data(Obj(eraStart=1740, eraEnd=1895,
    gold=True, label="Neoclassical gilt spine with urn compartment stamps")),
    gilt_extra_sprigs=freeze_data(Obj(eraStart=1710, eraEnd=1920, gold=True,
    label="Open-panel gilt spine with corner sprigs")), hollow_gilt_rules=freeze_data(Obj(eraStart=1780, eraEnd=1935,
    gold=True, label="Smooth hollow-back leather with gilt horizontal rules")),
    paper_ticket=freeze_data(Obj(eraStart=1790, eraEnd=1855, gold=False,
    label="Paper-covered boards with pasted printed paper ticket")),
    victorian_stamped_cloth=freeze_data(Obj(eraStart=1825, eraEnd=1905, gold=True,
    label="Victorian embossed publisher cloth with gold stamping")), library_buckram=freeze_data(Obj(eraStart=1900,
    eraEnd=None, gold=True, label="Archival buckram library spine")), modern_graphic=freeze_data(Obj(eraStart=1925,
    eraEnd=None, gold=False, label="Modern graphic trade edition spine"))))

GLYPHS_7X9 = freeze_data(Obj({"A": ["..###..", ".#...#.", "#.....#", "#.....#", "#######", "#.....#", "#.....#",
    "#.....#", "##...##"], "B": ["######.", ".#....#", ".#....#", ".#####.", ".#....#", ".#....#", ".#....#", ".#....#",
    "######."], "C": ["..#####", ".#....#", "#......", "#......", "#......", "#......", "#......", ".#....#",
    "..#####"], "D": ["#####..", ".#...#.", ".#....#", ".#....#", ".#....#", ".#....#", ".#....#", ".#...#.",
    "#####.."], "E": ["#######", ".#....#", ".#.....", ".####..", ".#.....", ".#.....", ".#.....", ".#....#",
    "#######"], "F": ["#######", ".#....#", ".#.....", ".####..", ".#.....", ".#.....", ".#.....", ".#.....",
    "###...."], "G": ["..#####", ".#....#", "#......", "#......", "#..####", "#.....#", "#.....#", ".#....#",
    "..#####"], "H": ["##...##", ".#...#.", ".#...#.", ".#...#.", ".#####.", ".#...#.", ".#...#.", ".#...#.",
    "##...##"], "I": [".#####.", "...#...", "...#...", "...#...", "...#...", "...#...", "...#...", "...#...",
    ".#####."], "J": ["..#####", "....#..", "....#..", "....#..", "....#..", "....#..", "#...#..", "#...#..",
    ".###..."], "K": ["##...##", ".#..#..", ".#.#...", ".##....", ".#.#...", ".#..#..", ".#...#.", ".#...#.",
    "##...##"], "L": ["###....", ".#.....", ".#.....", ".#.....", ".#.....", ".#.....", ".#.....", ".#....#",
    "#######"], "M": ["##...##", "###.###", ".#.#.#.", ".#.#.#.", ".#...#.", ".#...#.", ".#...#.", ".#...#.",
    "##...##"], "N": ["##...##", "###..#.", ".###.#.", ".#.###.", ".#..##.", ".#...#.", ".#...#.", ".#...#.",
    "##...##"], "O": ["..###..", ".#...#.", "#.....#", "#.....#", "#.....#", "#.....#", "#.....#", ".#...#.",
    "..###.."], "P": ["######.", ".#....#", ".#....#", ".#....#", ".#####.", ".#.....", ".#.....", ".#.....",
    "###...."], "Q": ["..###..", ".#...#.", "#.....#", "#.....#", "#.....#", "#.....#", "#..#..#", ".#..#..",
    "..##.##"], "R": ["######.", ".#....#", ".#....#", ".#....#", ".#####.", ".#..#..", ".#...#.", ".#...#.",
    "##...##"], "S": [".#####.", "#.....#", "#......", ".####..", ".....#.", "......#", "#.....#", "#.....#",
    ".#####."], "T": ["#######", "#..#..#", "...#...", "...#...", "...#...", "...#...", "...#...", "...#...",
    "..###.."], "U": ["##...##", ".#...#.", ".#...#.", ".#...#.", ".#...#.", ".#...#.", ".#...#.", ".#...#.",
    "..###.."], "V": ["##...##", ".#...#.", ".#...#.", ".#...#.", "..#.#..", "..#.#..", "..#.#..", "...#...",
    "...#..."], "W": ["##...##", ".#...#.", ".#...#.", ".#...#.", ".#.#.#.", ".#.#.#.", ".#.#.#.", "..#.#..",
    "..#.#.."], "X": ["##...##", ".#...#.", "..#.#..", "...#...", "...#...", "..#.#..", ".#...#.", ".#...#.",
    "##...##"], "Y": ["##...##", ".#...#.", "..#.#..", "...#...", "...#...", "...#...", "...#...", "...#...",
    "..###.."], "Z": ["#######", "#....#.", "....#..", "...#...", "...#...", "..#....", ".#.....", ".#....#",
    "#######"], "0": ["..###..", ".#...#.", "#....##", "#...#.#", "#..#..#", "#.#...#", "##....#", ".#...#.",
    "..###.."], "1": ["...#...", "..##...", ".#.#...", "...#...", "...#...", "...#...", "...#...", "...#...",
    ".#####."], "2": [".#####.", "#.....#", "......#", ".....#.", "...##..", "..#....", ".#.....", "#.....#",
    "#######"], "3": [".#####.", "#.....#", "......#", "..####.", "......#", "......#", "......#", "#.....#",
    ".#####."], "4": ["....##.", "...#.#.", "..#..#.", ".#...#.", "#....#.", "#######", ".....#.", ".....#.",
    "....###"], "5": ["#######", "#......", "#......", "######.", "......#", "......#", "......#", "#.....#",
    ".#####."], "6": ["..####.", ".#.....", "#......", "######.", "#.....#", "#.....#", "#.....#", ".#...#.",
    "..###.."], "7": ["#######", "#....#.", "....#..", "...#...", "...#...", "..#....", "..#....", "..#....",
    "..#...."], "8": [".#####.", "#.....#", "#.....#", ".#####.", "#.....#", "#.....#", "#.....#", "#.....#",
    ".#####."], "9": ["..###..", ".#...#.", "#.....#", "#.....#", ".######", "......#", ".....#.", ".#...#.",
    "..###.."], "&": ["..###..", ".#...#.", ".#...#.", "..###..", ".#..#.#", "#....#.", "#...#..", "#..#.#.",
    ".##...#"], ".": [".......", ".......", ".......", ".......", ".......", ".......", ".......", "..##...",
    "..##..."], ",": [".......", ".......", ".......", ".......", ".......", ".......", "...##..", "...#...",
    "..#...."], ":": [".......", ".......", "..##...", "..##...", ".......", ".......", "..##...", "..##...",
    "......."], "-": [".......", ".......", ".......", ".......", ".#####.", ".......", ".......", ".......",
    "......."], "'": ["...##..", "...#...", "..#....", ".......", ".......", ".......", ".......", ".......",
    "......."], "/": ["......#", ".....#.", "....#..", "...#...", "...#...", "..#....", ".#.....", "#......",
    "......."], " ": [".......", ".......", ".......", ".......", ".......", ".......", ".......", ".......",
    "......."]}))

def glyphFor(ch):
    return at(GLYPHS_7X9, ch.upper()) or GLYPHS_7X9[" "]

def wrapTitleLines(title, maxCharsPerLine, maxLines=3):
    words = [v for v in split(js_text(title or "HISTORIA").strip(), Regex("\\s+")) if truthy(v)]
    lines = []
    current = ""
    for w in words:
        if not current:
            current = slice_of(w, 0, max(maxCharsPerLine, 13))
        elif length(current) + 1 + len(w) <= maxCharsPerLine:
            current += f" {js_text(w)}"
        else:
            lines.append(current)
            current = slice_of(w, 0, max(maxCharsPerLine, 13))
            if len(lines) >= maxLines - 1:
                break
    if current and len(lines) < maxLines:
        lines.append(current)
    return lines if len(lines) else ["OPERA"]

def computeBandPositions(bands):
    """Computes exact normalized vertical positions `[0..1]` for raised bands on a spine
    so 3D cords and 2D compartment tooling/labels align with zero collision!
    """
    if not bands or bands <= 0:
        return []
    out = []
    # Traditional bookbinding places the bottom tail compartment slightly taller than upper panels.
    topFrac = 0.14
    botFrac = 0.81
    for i in irange(bands):
        out.append(0.5 if bands == 1 else lerp(topFrac, botFrac, div(i, bands - 1)))
    return out



# SPDX-License-Identifier: MIT
# Written by hand: numpy painters for library/surface_craft, bit-identical to the JavaScript.
import numpy as np
from ..js import with_getters as _with_getters


def _wrap_u32(x):
    return np.fmod(x, 4294967296.0).astype(np.int64).astype(np.uint32)


def _hash2_np(x, y, seed):
    h = _wrap_u32(x * 374761393.0 + y * 668265263.0 + float(seed) * 1442695041.0)
    h = _wrap_u32((h ^ (h >> 13)).astype(np.int32) * 1274126177.0)
    return (h ^ (h >> 16)) / 4294967295.0


def _ease_np(a, b, t):
    u = np.clip((t - a) / (b - a), 0.0, 1.0)
    return u * u * (3.0 - 2.0 * u)


def _pos_mod1(x):
    r = np.fmod(x, 1.0)
    return np.fmod(r + 1.0, 1.0)


def _noise_np(u, v, fx, fy, seed):
    x = u * fx
    y = v * fy
    x0 = np.floor(x).astype(np.int64)
    y0 = np.floor(y).astype(np.int64)
    tx = x - x0
    ty = y - y0
    sx = tx * tx * (3.0 - 2.0 * tx)
    sy = ty * ty * (3.0 - 2.0 * ty)
    ix0 = x0 % fx
    ix1 = (x0 + 1) % fx
    iy0 = y0 % fy
    iy1 = (y0 + 1) % fy
    table = _hash2_np(np.arange(fx, dtype=np.float64)[None, :], np.arange(fy, dtype=np.float64)[:, None], seed)
    if u.shape[0] == 1 and v.shape[1] == 1:
        left = table[:, ix0[0]]
        right = table[:, ix1[0]]
        rows = left + (right - left) * sx
        low = rows[iy0[:, 0]]
        high = rows[iy1[:, 0]]
        return low + (high - low) * sy
    if u.shape[1] == 1 and v.shape[0] == 1:
        top_r = table[iy0[0], :]
        bot_r = table[iy1[0], :]
        cols = top_r + (bot_r - top_r) * sy.T
        left = cols[:, ix0[:, 0]].T
        right = cols[:, ix1[:, 0]].T
        return left + (right - left) * sx
    n00 = table[iy0, ix0]
    n10 = table[iy0, ix1]
    n01 = table[iy1, ix0]
    n11 = table[iy1, ix1]
    top = n00 + (n10 - n00) * sx
    bot = n01 + (n11 - n01) * sx
    return top + (bot - top) * sy


def fbm2(u, v, fx, fy, octaves, seed):
    total = 0.0
    amp = 0.5
    norm = 0.0
    mx, my = fx, fy
    for o in range(octaves):
        total = total + _noise_np(u, v, mx, my, seed + o * 37) * amp
        norm += amp
        mx *= 2
        my *= 2
        amp *= 0.5
    return total / norm


def mixRGB(a, b, t):
    aa = np.asarray(a, dtype=np.float64)
    bb = np.asarray(b, dtype=np.float64)
    tt = np.clip(t, 0.0, 1.0)
    if np.ndim(tt) >= 2:
        tt = tt[..., None]
    return aa + (bb - aa) * tt


def createPbrBuffers(w, h):
    w, h = round(w), round(h)
    return Obj(
        albedo=np.empty((h, w, 4), dtype=np.uint8),
        rough=np.empty((h, w, 4), dtype=np.uint8),
        bump=np.empty((h, w, 4), dtype=np.uint8),
    )


def writePbrTexel(bufs, r, g, b, rough01, bump01):
    bufs.albedo[..., 0] = np.clip(np.floor(r + 0.5), 0.0, MAX_SRGB).astype(np.uint8)
    bufs.albedo[..., 1] = np.clip(np.floor(g + 0.5), 0.0, MAX_SRGB).astype(np.uint8)
    bufs.albedo[..., 2] = np.clip(np.floor(b + 0.5), 0.0, MAX_SRGB).astype(np.uint8)
    bufs.albedo[..., 3] = 255
    rv = np.clip(np.floor(rough01 * 255.0 + 0.5), 0.0, 255.0).astype(np.uint8)
    bufs.rough[..., :3] = rv[..., None]
    bufs.rough[..., 3] = 255
    bv = np.clip(np.floor(bump01 * 255.0 + 0.5), 0.0, 255.0).astype(np.uint8)
    bufs.bump[..., :3] = bv[..., None]
    bufs.bump[..., 3] = 255


def makeDataTex(data, w, h, opts=undefined):
    tile, srgb, clampEdge = fields(opts, tile=[1, 1], srgb=True, clampEdge=False)
    lazy = callable(data)
    if not lazy and isinstance(data, np.ndarray):
        buf = Uint8Array(0)
        buf.frombytes(data.tobytes())
        data = buf
    tex = T.DataTexture(None if lazy else data, w, h, T.RGBAFormat)
    if lazy:
        tex.image.__dict__.pop("data", None)

        def _lazy_data():
            arr = data()
            buf = Uint8Array(0)
            buf.frombytes(arr.tobytes())
            tex.image.__dict__["data"] = buf
            tex.image.__dict__.pop("__getters__", None)
            return buf

        _with_getters(tex.image, data=_lazy_data)
    tex.wrapS = tex.wrapT = T.ClampToEdgeWrapping if clampEdge else T.RepeatWrapping
    tex.repeat.set(div(1, tile[0]), div(1, tile[1]))
    tex.magFilter = T.LinearFilter
    tex.minFilter = T.LinearMipmapLinearFilter
    tex.generateMipmaps = True
    tex.anisotropy = 8
    if srgb:
        tex.colorSpace = T.SRGBColorSpace
    tex.needsUpdate = True
    return tex


def _lazy_pbr(w, h, tile, clampEdge, paint):
    state = {}

    def ensure():
        if "bufs" not in state:
            state["bufs"] = paint()
        return state["bufs"]

    def slot(field, srgb):
        return makeDataTex(lambda: getattr(ensure(), field), w, h, Obj(tile=tile, srgb=srgb, clampEdge=clampEdge))

    return slot("albedo", True), slot("rough", False), slot("bump", False)


def createWoodCraftTexture(species=undefined, opts=undefined):
    if species is undefined:
        species = "walnut"
    if opts is undefined:
        opts = Obj()
    spec = at(WOOD_SPECIES, species) or WOOD_SPECIES.walnut
    seed = u32(hashSeed(default(opts.seed, 101), 17)) & 0x7fff
    width = default(opts.width, 256)
    height = default(opts.height, 256)
    grainAxis = "v" if opts.grainAxis == "v" else "u"
    patina = clamp(default(opts.patina, 0.25), 0, 1)
    plankCount = default(opts.planks, 0)
    toneShift = clamp(default(opts.toneShift, 0), -0.35, 0.35)
    edgeDarken = clamp(default(opts.edgeDarken, 0), 0, 1)
    clampEdge = bool(opts.clampEdge)
    tile = opts.tile or ([spec.tile[1], spec.tile[0]] if grainAxis == "v" else spec.tile)

    key = f"wood2:{species}:{seed}:{js_text(width)}x{js_text(height)}:{grainAxis}:{fixed(patina, 2)}:{js_text(plankCount)}:{fixed(toneShift, 2)}:{fixed(edgeDarken, 2)}:{js_text(clampEdge)}:{js_text(tile[0])},{js_text(tile[1])}"

    def fn():
        def paint():
            bufs = createPbrBuffers(width, height)
            x = np.arange(width, dtype=np.float64)[None, :]
            y = np.arange(height, dtype=np.float64)[:, None]
            rawU = x / width
            rawV = y / height
            u, v = (rawU, rawV) if grainAxis == "u" else (rawV, rawU)

            catCenterU = 0.25 + 0.5 * hash01(seed, 19)
            catCenterV = 0.2 + 0.6 * hash01(seed, 23)

            knotDeflect = np.zeros((height, width), dtype=np.float64)
            knotDark = np.zeros((height, width), dtype=np.float64)
            for k in irange(spec.knotCount):
                ku = 0.20 + 0.60 * hash01(seed, 51 + k * 7)
                kv = 0.20 + 0.60 * hash01(seed, 53 + k * 7)
                kru = 0.055 + 0.035 * hash01(seed, 55 + k * 7)
                krv = 0.022 + 0.014 * hash01(seed, 57 + k * 7)
                du = u - ku
                dv = v - kv
                du = np.where(du > 0.5, du - 1.0, np.where(du < -0.5, du + 1.0, du))
                dv = np.where(dv > 0.5, dv - 1.0, np.where(dv < -0.5, dv + 1.0, dv))
                dist = np.hypot(du / kru, dv / krv)
                near = dist < 2.0
                d2 = dist * dist
                knotDeflect = knotDeflect + np.where(near, np.exp(-d2 * 1.6) * 0.11 * np.where(dv >= 0.0, 1.0, -1.0),
                    0.0)
                knotDark = np.maximum(knotDark, np.where(near, np.exp(-d2 * 4.5) * 0.34, 0.0))

            macroTone = (fbm2(u, v, 2, 3, 3, seed + 5) - 0.5) * 0.16
            wander = (fbm2(u, v, 2, 4, 3, seed + 11) - 0.5) * 0.14
            archPhase = np.sin(tau * (u - catCenterU)) * 0.032 + (fbm2(u, v, 1, 2, 2, seed + 17) - 0.5) * 0.08
            ringCoord = (v - catCenterV + archPhase + wander + knotDeflect) * spec.ringFreq
            ringMask = 0.35 + 0.65 * fbm2(u, v, 2, 5, 2, seed + 23)
            ringWave = 0.5 + 0.5 * np.sin(tau * ringCoord)
            lateBand = (_ease_np(0.38, 0.90, ringWave) * 0.65 + ringWave * 0.35) * spec.ringWeight * ringMask
            ribbon = (0.5 + 0.5 * np.sin(tau * (v * spec.ribbonFreq + wander * 1.2))) * 0.14

            fiberMed = (fbm2(u, v, 3, 44, 3, seed + 29) - 0.5) * (0.24 * spec.fiberContrast)
            fiberFine = (_noise_np(u, v, 4, 118, seed + 37) - 0.5) * (0.20 * spec.fiberContrast)
            fiberMicro = (_noise_np(u, v, 8, 196, seed + 41) - 0.5) * (0.12 * spec.fiberContrast)
            fiber = fiberMed + fiberFine + fiberMicro

            ray = _ease_np(0.76, 0.96, _noise_np(u, v, 20, 6, seed + 43)) * 0.11 if species == "dark_oak" else 0.0
            sheen = _noise_np(u, v, 2, 10, seed + 61)

            poreA = _noise_np(u, v, 12, 124, seed + 79)
            poreB = _noise_np(u, v, 24, 172, seed + 83)
            pd = spec.poreDensity
            poreMask = (_ease_np(0.84 - pd * 0.08, 0.96, poreA) * 0.65 + _ease_np(0.86 - pd * 0.06, 0.97,
                poreB) * 0.35) * pd

            plankTone = 0.0
            plankSeam = 0.0
            if plankCount > 0:
                vp = v * plankCount
                lane = np.floor(vp)
                lv = np.fmod(vp, 1.0)
                plankTone = (_hash2_np(lane, 1.0, seed + 97) - 0.5) * 0.12
                plankSeam = np.where((lv < 0.011) | (lv > 0.989), 1.0 - np.minimum(lv, 1.0 - lv) / 0.011, 0.0)

            patinaField = fbm2(u, v, 3, 3, 2, seed + 113)
            patinaShade = (patinaField - 0.5) * (0.10 * patina)
            if edgeDarken > 0:
                uEnd = np.minimum(u, 1.0 - u)
                vSide = np.minimum(v, 1.0 - v)
                endGrainShade = (_ease_np(0.11, 0.0, uEnd) * 0.24 + _ease_np(0.06, 0.0, vSide) * 0.11) * edgeDarken
            else:
                endGrainShade = 0.0

            rgb = mixRGB(spec.early, spec.late, np.clip(0.32 + lateBand + fiber * 0.72, 0.0, 1.0))
            rgb = mixRGB(rgb, spec.chatoyance, np.clip(sheen * 0.12 + ribbon * 0.65 + ray, 0.0, 0.34))
            rgb = mixRGB(rgb, spec.pore, np.clip(poreMask * 0.44 + knotDark * 0.38 + plankSeam * 0.58, 0.0, 0.72))

            mul = 1.0 + toneShift + macroTone + plankTone + patinaShade - endGrainShade + (_hash2_np(x, y,
                seed + 131) - 0.5) * 0.018
            rough01 = np.clip(
                spec.roughBase + (0.5 - lateBand) * spec.roughSpread * 0.35 + poreMask * 0.18
                + plankSeam * 0.22 + endGrainShade * 0.18 - patina * 0.06 * patinaField - ribbon * 0.04,
                0.20, 0.84,
            )
            bump01 = np.clip(
                0.52 + (lateBand - 0.15) * 0.10 + fiber * 0.22 - poreMask * 0.28 - knotDark * 0.06 - plankSeam * 0.32,
                0.12, 0.88,
            )
            writePbrTexel(bufs, rgb[..., 0] * mul, rgb[..., 1] * mul, rgb[..., 2] * mul, rough01, bump01)
            return bufs

        albedo, rough, bump = _lazy_pbr(width, height, tile, clampEdge, paint)
        return Obj(
            map=albedo, roughnessMap=rough, bumpMap=bump,
            bumpScale=spec.bumpScale, species=species, registry=spec.registry,
        )

    return cached(key, fn)


def createStoneCraftTexture(style=undefined, opts=undefined):
    if style is undefined:
        style = "gothic_ashlar"
    if opts is undefined:
        opts = Obj()
    canonical = at(STONE_STYLE_ALIASES, style) or style
    spec = at(STONE_STYLES, canonical) or STONE_STYLES.gothic_ashlar
    effectiveStyle = canonical if at(STONE_STYLES, canonical) else "gothic_ashlar"
    seed = u32(hashSeed(default(opts.seed, 211), 29)) & 0x7fff
    width = default(opts.width, 256)
    height = default(opts.height, 256)
    tile = opts.tile or spec.tile

    key = f"stone:{js_text(effectiveStyle)}:{seed}:{js_text(width)}x{js_text(height)}:{js_text(tile[0])},{js_text(tile[1])}"

    def fn():
        def paint():
            bufs = createPbrBuffers(width, height)
            x = np.arange(width, dtype=np.float64)[None, :]
            y = np.arange(height, dtype=np.float64)[:, None]
            u, v = x / width, y / height
            fine = (_hash2_np(x, y, seed + 5) - 0.5) * 0.05
            mottle = fbm2(u, v, 5, 5, 3, seed + 13)
            detail = fbm2(u, v, 18, 18, 2, seed + 23)

            rgb = mixRGB(spec.mineralB, spec.mineralA, mottle)
            rough01 = spec.roughBase + (detail - 0.5) * 0.14
            bump01 = 0.55 + (detail - 0.5) * 0.24

            if effectiveStyle == "aged_plaster":
                sweep = _noise_np(u + 0.08 * np.sin(tau * v), np.broadcast_to(v, (height, width)), 4, 8, seed + 37)
                rgb = mixRGB(rgb, spec.base, 0.35)
                mul = 0.93 + sweep * 0.14 + fine
                rgb = rgb * mul[..., None]
                bump01 = 0.5 + (sweep - 0.5) * 0.28 + (detail - 0.5) * 0.14
            else:
                vr = v * spec.rows
                row = np.floor(vr)
                lv = np.fmod(vr, 1.0)
                su = np.fmod(u * spec.cols + np.fmod(row, 2.0) * 0.5, float(spec.cols))
                col = np.floor(su)
                lu = np.fmod(su, 1.0)
                blockHash = _hash2_np(col, row, seed + 41)
                blockWarm = _hash2_np(col + 7.0, row + 13.0, seed + 47)
                minA = np.asarray(spec.mineralA, dtype=np.float64)
                minB = np.asarray(spec.mineralB, dtype=np.float64)
                base_a = np.asarray(spec.base, dtype=np.float64)
                chosen = np.where((blockWarm > 0.5)[..., None], minA, minB)
                rgb = base_a + (chosen - base_a) * 0.45
                blockShift = 0.88 + blockHash * 0.24
                rgb = rgb * blockShift[..., None]

                if effectiveStyle == "weathered_slate":
                    strata = _noise_np(u, v, 4, 34, seed + 59)
                    vein = _ease_np(0.91, 0.98, _noise_np(u + v * 0.4, np.broadcast_to(v, (height, width)), 12, 12,
                        seed + 67))
                    rgb = mixRGB(rgb, [118.0, 122.0, 126.0], vein * 0.35)
                    bump01 = bump01 + (strata - 0.5) * 0.28
                elif effectiveStyle == "carved_limestone":
                    strata = _noise_np(u, v, 3, 24, seed + 71)
                    rgb = rgb * (0.94 + strata * 0.12)[..., None]

                duEdge = np.minimum(lu, 1.0 - lu)
                dvEdge = np.minimum(lv, 1.0 - lv)
                inMortar = (duEdge < spec.jointU) | (dvEdge < spec.jointV)
                nearBevel = (~inMortar) & ((duEdge < spec.jointU * 2.4) | (dvEdge < spec.jointV * 2.4))

                mortar_rgb = mixRGB(spec.mortar, spec.base, 0.12)
                rgb = np.where(inMortar[..., None], mortar_rgb, np.where(nearBevel[..., None], rgb * 0.92, rgb))
                rough01 = np.where(inMortar, 0.93, rough01)
                bump01 = np.where(inMortar, 0.14 + (detail - 0.5) * 0.08, np.where(nearBevel, bump01 - 0.16, bump01))
                rgb = rgb * (1.0 + fine)[..., None]

            writePbrTexel(bufs, rgb[..., 0], rgb[..., 1], rgb[..., 2], np.clip(rough01, 0.35, 0.96), np.clip(bump01,
                0.05, 0.95))
            return bufs

        albedo, rough, bump = _lazy_pbr(width, height, tile, False, paint)
        return Obj(
            map=albedo, roughnessMap=rough, bumpMap=bump,
            bumpScale=spec.bumpScale, style=effectiveStyle, registry=spec.registry,
        )

    return cached(key, fn)


def createTextileCraftTexture(type_=undefined, opts=undefined):
    if type_ is undefined:
        type_ = "tooled_leather"
    if opts is undefined:
        opts = Obj()
    canonicalType = at(TEXTILE_TYPE_ALIASES, type_) or type_
    safeType = canonicalType if includes(TEXTILE_TYPES, canonicalType) else "tooled_leather"
    seed = u32(hashSeed(default(opts.seed, 307), 41)) & 0x7fff
    width = default(opts.width, 256)
    height = default(opts.height, 256)
    leatherFinish = opts.leatherFinish or "morocco"
    clothGrain = opts.clothGrain or "buckram"
    marblingStyle = opts.marblingStyle if at(MARBLING_STYLES, opts.marblingStyle) else "dutch_comb"
    baseHex = opts.color or ("#5B2822" if safeType == "tooled_leather" else "#3B2026" if safeType == "crushed_velvet"
        else "#322F33" if safeType == "wool_twill" else "#364A56" if safeType == "bookcloth" else "#C7B898"
        if safeType == "aged_vellum" else "#6B7780" if safeType == "paper_boards" else "#CFC2A6"
        if safeType == "laid_parchment" else "#2A3E52")
    accentHex = opts.accent or "#C4A15A"
    tile = opts.tile or ([0.24, 0.32] if safeType == "marbled_paper" else [0.22, 0.22])
    clampEdge = bool(opts.clampEdge)
    wear = clamp(default(opts.wear, 0.25), 0, 1)
    palKey = join(opts.palette, ",") if isinstance(opts.palette, list) else "auto"

    key = f"textile:{js_text(safeType)}:{js_text(leatherFinish)}:{js_text(clothGrain)}:{js_text(marblingStyle)}:{seed}:{js_text(width)}x{js_text(height)}:{js_text(baseHex)}:{js_text(accentHex)}:{palKey}:{js_text(tile[0])},{js_text(tile[1])}:{js_text(clampEdge)}:{fixed(wear, 2)}"

    def fn():
        def paint():
            bufs = createPbrBuffers(width, height)
            base = np.asarray(hexRGB(baseHex), dtype=np.float64)
            accent = np.asarray(hexRGB(accentHex), dtype=np.float64)
            pal_raw = [hexRGB(v) for v in opts.palette] if isinstance(opts.palette,
                list) and length(opts.palette) >= 4 else [
                hexRGB(v) for v in MARBLED_PALETTES[rem(seed, len(MARBLED_PALETTES))]
            ]
            pal = np.asarray(pal_raw, dtype=np.float64)

            xi = np.arange(width, dtype=np.int64)[None, :]
            yi = np.arange(height, dtype=np.int64)[:, None]
            x, y = xi.astype(np.float64), yi.astype(np.float64)
            u, v = x / width, y / height

            if safeType == "tooled_leather":
                hide = fbm2(u, v, 4, 4, 3, seed + 31)
                if leatherFinish == "sprinkled_calf":
                    fineGrain = _noise_np(u, v, 48, 48, seed + 9)
                    sp1 = _hash2_np((xi >> 1).astype(np.float64), (yi >> 1).astype(np.float64), seed + 53)
                    sp2 = _hash2_np(x, y, seed + 67)
                    cluster = _noise_np(u, v, 14, 14, seed + 71)
                    speckle = np.where((sp1 > 0.87) & (cluster > 0.42), 0.55, np.where(sp2 > 0.955, 0.42, 0.0))
                    mul = 0.90 + (hide - 0.5) * 0.18 + (fineGrain - 0.5) * 0.06
                    rgb = mixRGB(base * mul[..., None], [26.0, 18.0, 13.0], speckle)
                    rough01 = np.clip(0.42 + (0.5 - hide) * 0.12 + speckle * 0.12, 0.30, 0.72)
                    bump01 = np.clip(0.48 + (fineGrain - 0.5) * 0.18, 0.25, 0.72)
                elif leatherFinish == "pigskin":
                    p1 = _noise_np(u, v, 28, 28, seed + 13)
                    pore = _ease_np(0.86, 0.98, _noise_np(u, v, 64, 64, seed + 29))
                    mul = 0.91 + (hide - 0.5) * 0.14 + (p1 - 0.5) * 0.08 - pore * 0.18
                    rgb = base * mul[..., None]
                    rough01 = np.clip(0.64 + (0.5 - hide) * 0.14 + pore * 0.15, 0.48, 0.88)
                    bump01 = np.clip(0.52 + (p1 - 0.5) * 0.22 - pore * 0.28, 0.18, 0.82)
                elif leatherFinish == "blind_calf":
                    fine = _noise_np(u, v, 42, 42, seed + 7)
                    mul = 0.89 + (hide - 0.5) * 0.20 + (fine - 0.5) * 0.07
                    rgb = base * mul[..., None]
                    rough01 = np.clip(0.44 + (0.5 - hide) * 0.14 - wear * 0.05, 0.30, 0.74)
                    bump01 = np.clip(0.48 + (fine - 0.5) * 0.18, 0.25, 0.72)
                else:
                    p1 = _noise_np(u, v, 36, 36, seed + 3)
                    p2 = _noise_np(u + 0.015 * np.sin(tau * v * 6.0), np.broadcast_to(v, (height, width)), 72, 72,
                        seed + 17)
                    pebble = _ease_np(0.28, 0.78, p1 * 0.62 + p2 * 0.38)
                    crease = _ease_np(0.76, 0.95, _noise_np(u, v, 10, 14, seed + 47)) * (wear * 0.32)
                    mul = 0.87 + pebble * 0.15 + (hide - 0.5) * 0.16 - crease * 0.20
                    rgb = base * mul[..., None]
                    rough01 = np.clip(0.46 + (1.0 - pebble) * 0.17 + (0.5 - hide) * 0.10 - wear * 0.06, 0.32, 0.78)
                    bump01 = np.clip(0.36 + pebble * 0.42 - crease * 0.22, 0.12, 0.90)
            elif safeType == "crushed_velvet":
                nap = fbm2(u, v, 5, 7, 3, seed + 9)
                shimmer = _noise_np(u + nap * 0.2, np.broadcast_to(v, (height, width)), 14, 14, seed + 21)
                micro = (_hash2_np(x, y, seed + 33) - 0.5) * 0.06
                mul = 0.78 + nap * 0.30 + shimmer * 0.12 + micro
                rgb = base * mul[..., None]
                rough01 = np.clip(0.88 + (0.5 - shimmer) * 0.10, 0.82, 0.98)
                bump01 = np.clip(0.46 + nap * 0.2 + micro * 1.5, 0.2, 0.8)
            elif safeType == "wool_twill":
                twill = 0.5 + 0.5 * np.sin(tau * ((u + v) * 44.0))
                warp = 0.5 + 0.5 * np.sin(tau * u * 64.0)
                weft = 0.5 + 0.5 * np.sin(tau * v * 64.0)
                weave = (twill * 0.55 + warp * 0.22 + weft * 0.23 - 0.5) * 0.10
                heather = (fbm2(u, v, 5, 5, 3, seed + 17) - 0.5) * 0.14
                fuzz = (_hash2_np(x, y, seed + 29) - 0.5) * 0.05
                mul = 0.94 + weave + heather + fuzz
                rgb = base * mul[..., None]
                rough01 = np.clip(0.92 + (0.5 - twill) * 0.06 + fuzz * 0.3, 0.88, 0.99)
                bump01 = np.clip(0.50 + weave * 2.4 + fuzz * 1.4, 0.22, 0.78)
            elif safeType == "bookcloth":
                mottle = (fbm2(u, v, 4, 4, 2, seed + 41) - 0.5) * 0.12
                if clothGrain == "ribbed":
                    pattern = (0.5 + 0.5 * np.sin(tau * u * 72.0)) * 0.16 - 0.08
                elif clothGrain == "diaper":
                    d1 = 0.5 + 0.5 * np.sin(tau * (u + v) * 32.0)
                    d2 = 0.5 + 0.5 * np.sin(tau * (u - v) * 32.0)
                    pattern = (d1 * d2 - 0.35) * 0.22
                elif clothGrain == "morocco_cloth":
                    emb = _noise_np(u, v, 44, 44, seed + 17)
                    pattern = (emb - 0.5) * 0.18
                else:
                    warp = 0.5 + 0.5 * np.sin(tau * u * 56.0)
                    weft = 0.5 + 0.5 * np.sin(tau * v * 56.0)
                    odd = ((np.floor(u * 56.0).astype(np.int64) + np.floor(v * 56.0).astype(np.int64)) & 1) != 0
                    checker = np.where(odd, warp, weft)
                    slub = (_noise_np(u, v, 3, 44, seed + 19) - 0.5) * 0.10
                    pattern = (checker - 0.5) * 0.16 + slub
                mul = 0.93 + pattern + mottle
                rgb = base * mul[..., None]
                rough01 = np.clip(0.80 - pattern * 0.45, 0.68, 0.94)
                bump01 = np.clip(0.50 + pattern * 2.2, 0.16, 0.86)
            elif safeType == "aged_vellum":
                cloud = fbm2(u, v, 4, 5, 3, seed + 13)
                follicle = _noise_np(u, v, 48, 48, seed + 27)
                foxing = _ease_np(0.75, 0.96, fbm2(u, v, 7, 7, 2, seed + 43)) * (0.22 + wear * 0.42)
                edgeDist = np.minimum(np.minimum(u, 1.0 - u), np.minimum(v, 1.0 - v))
                edgeAge = _ease_np(0.24, 0.0, edgeDist) * (0.24 + wear * 0.34) if clampEdge else 0.0
                rgb0 = mixRGB(base, [152.0, 128.0, 94.0], np.clip(foxing * 0.52 + edgeAge * 0.62, 0.0, 0.72))
                mul = 0.92 + cloud * 0.14 + (follicle - 0.5) * 0.04
                rgb = rgb0 * mul[..., None]
                rough01 = np.clip(0.58 + (0.5 - cloud) * 0.12 + edgeAge * 0.14, 0.44, 0.84)
                bump01 = np.clip(0.48 + (cloud - 0.5) * 0.14 + (follicle - 0.5) * 0.10, 0.25, 0.75)
            elif safeType == "paper_boards":
                laid = (0.5 + 0.5 * np.sin(tau * v * 58.0)) * 0.035
                fiber = (fbm2(u, v, 6, 6, 3, seed + 17) - 0.5) * 0.14
                fleck = np.where(_hash2_np((xi >> 1).astype(np.float64), (yi >> 1).astype(np.float64),
                    seed + 39) > 0.97, -0.10, 0.0)
                mul = 0.95 + fiber - laid + fleck
                rgb = base * mul[..., None]
                rough01 = np.clip(0.86 + (0.5 - fiber) * 0.06, 0.76, 0.96)
                bump01 = np.clip(0.5 + (laid - 0.017) * 3.0 + fiber * 0.3, 0.25, 0.75)
            elif safeType == "marbled_paper":
                nCells = 18 if marblingStyle == "turkish_stone" else 12 if marblingStyle == "french_shell" else 6
                cells = [
                    (
                        hash01(seed, 10 + i * 5),
                        hash01(seed, 11 + i * 5),
                        (0.06 + 0.09 * hash01(seed, 12 + i * 5)) if marblingStyle == "turkish_stone" else (0.12 + 0.14
                            * hash01(seed, 12 + i * 5)),
                        (1.0 if hash01(seed, 13 + i * 5) > 0.5 else -1.0) * (1.2 + 2.0 * hash01(seed, 14 + i * 5)),
                        i % 4,
                    )
                    for i in range(nCells)
                ]
                if marblingStyle == "turkish_stone":
                    warpU = np.fmod(u + (fbm2(u, v, 4, 4, 3, seed + 7) - 0.5) * 0.18 + 1.0, 1.0)
                    warpV = np.fmod(v + (fbm2(u, v, 4, 4, 3, seed + 23) - 0.5) * 0.18 + 1.0, 1.0)
                    best1 = np.full((height, width), 9.0, dtype=np.float64)
                    best2 = np.full((height, width), 9.0, dtype=np.float64)
                    bestCol = np.zeros((height, width), dtype=np.int64)
                    for cu, cv, cr, _cs, cci in cells:
                        du = warpU - cu
                        dv = warpV - cv
                        du = du - np.floor(du + 0.5)
                        dv = dv - np.floor(dv + 0.5)
                        d = np.hypot(du, dv) / cr
                        lt1 = d < best1
                        lt2 = (~lt1) & (d < best2)
                        best2 = np.where(lt1, best1, np.where(lt2, d, best2))
                        best1 = np.where(lt1, d, best1)
                        bestCol = np.where(lt1, cci, bestCol)
                    border = _ease_np(0.24, 0.0, best2 - best1)
                    innerTone = 0.92 + 0.14 * fbm2(warpU, warpV, 6, 6, 2, seed + 51)
                    cellRgb = pal[bestCol]
                    rgb = mixRGB(cellRgb * innerTone[..., None], pal[3], border * 0.65)
                    vein = border * 0.45
                    rgb = mixRGB(rgb, accent, vein * 0.35)
                elif marblingStyle == "french_shell":
                    su = np.broadcast_to(u, (height, width)).copy()
                    sv = np.broadcast_to(v, (height, width)).copy()
                    ringMix = np.zeros((height, width), dtype=np.float64)
                    shellColor = np.broadcast_to(pal[0], (height, width, 3)).copy()
                    for cu, cv, cr, cstr, cci in cells:
                        du = su - cu
                        dv = sv - cv
                        du = du - np.floor(du + 0.5)
                        dv = dv - np.floor(dv + 0.5)
                        d = np.hypot(du, dv)
                        hit = d < cr * 1.45
                        if np.any(hit):
                            ang = cstr * np.exp(-(d * d) / (cr * cr * 0.8))
                            ca, sa = np.cos(ang), np.sin(ang)
                            su = np.where(hit, cu + du * ca - dv * sa, su)
                            sv = np.where(hit, cv + du * sa + dv * ca, sv)
                            concentric = 0.5 + 0.5 * np.sin(tau * (d / cr) * 3.4)
                            wShell = _ease_np(cr * 1.35, cr * 0.15, d)
                            upd = hit & (wShell > ringMix)
                            ringMix = np.where(upd, wShell, ringMix)
                            col = mixRGB(pal[cci], pal[(cci + 2) % 4], concentric)
                            shellColor = np.where(upd[..., None], col, shellColor)
                    baseFlow = fbm2(_pos_mod1(su), _pos_mod1(sv), 3, 3, 3, seed + 47)
                    bgRgb = mixRGB(pal[0], pal[1], baseFlow)
                    rgb = mixRGB(bgRgb, shellColor, np.clip(ringMix * 0.9, 0.0, 1.0))
                    vein = _ease_np(0.88, 0.99, np.abs(np.sin(tau * baseFlow * 3.0))) * 0.25
                    rgb = mixRGB(rgb, accent, vein)
                else:
                    combFreq = 8 + seed % 5
                    combAmp = 0.065 + 0.025 * hash01(seed, 71)
                    secondaryFreq = 14 + rem(seed >> 2, 6)
                    su = u + combAmp * np.sin(tau * combFreq * v + 0.7)
                    sv = v + combAmp * 0.62 * np.sin(tau * secondaryFreq * su + 1.9)
                    for cu, cv, cr, cstr, _cci in cells:
                        du = su - cu
                        dv = sv - cv
                        du = du - np.floor(du + 0.5)
                        dv = dv - np.floor(dv + 0.5)
                        d = np.hypot(du, dv)
                        hit = d < cr * 2.1
                        if np.any(hit):
                            ang = cstr * np.exp(-(d * d) / (cr * cr))
                            ca, sa = np.cos(ang), np.sin(ang)
                            su = np.where(hit, cu + du * ca - dv * sa, su)
                            sv = np.where(hit, cv + du * sa + dv * ca, sv)
                    flow = fbm2(_pos_mod1(su), _pos_mod1(sv), 3, 3, 3, seed + 61)
                    bandVal = np.fmod(sv * 4.2 + su * 1.4 + flow * 2.1, 1.0)
                    bPos = np.where(bandVal < 0.0, bandVal + 1.0, bandVal)
                    c0 = mixRGB(pal[0], pal[1], _ease_np(0.24, 0.34, bPos))
                    c1 = mixRGB(pal[1], pal[3], _ease_np(0.52, 0.62, bPos))
                    c2 = mixRGB(pal[3], pal[2], _ease_np(0.66, 0.76, bPos))
                    c3 = mixRGB(pal[2], pal[0], _ease_np(0.84, 1.0, bPos))
                    rgb = np.where((bPos < 0.34)[..., None], c0, np.where((bPos < 0.62)[..., None], c1,
                        np.where((bPos < 0.76)[..., None], c2, c3)))
                    vein = _ease_np(0.92, 0.99, np.abs(np.sin(tau * (bPos * 2.5)))) * 0.24
                    rgb = mixRGB(rgb, accent, vein)
                tooth = (_hash2_np(x, y, seed + 83) - 0.5) * 0.045
                rgb = rgb * (1.0 + tooth)[..., None]
                rough01 = np.clip(0.66 - vein * 0.18 + tooth * 0.4, 0.44, 0.82)
                bump01 = np.clip(0.5 + tooth * 1.2, 0.36, 0.64)
            else:
                laid = 0.5 + 0.5 * np.sin(tau * v * 64.0)
                chain = _ease_np(0.95, 1.0, 0.5 + 0.5 * np.cos(tau * u * 8.0))
                warm = fbm2(u, v, 5, 5, 3, seed + 19)
                mul = 0.93 + warm * 0.1 - laid * 0.028 - chain * 0.045
                rgb = base * mul[..., None]
                rough01 = np.clip(0.84 + (0.5 - warm) * 0.08, 0.74, 0.95)
                bump01 = np.clip(0.5 + (laid - 0.5) * 0.16 - chain * 0.12, 0.25, 0.75)

            writePbrTexel(bufs, rgb[..., 0], rgb[..., 1], rgb[..., 2], rough01, bump01)
            return bufs

        albedo, rough, bump = _lazy_pbr(width, height, tile, clampEdge, paint)
        return Obj(
            map=albedo, roughnessMap=rough, bumpMap=bump,
            bumpScale=0.0022 if safeType == "tooled_leather" else 0.0020 if safeType == "bookcloth" else 0.0014,
            type=safeType, registry=TEXTILE_REGISTRY[safeType],
        )

    return cached(key, fn)


def makeLeatherBlotterMaterial(K, opts=undefined):
    if opts is undefined:
        opts = Obj()
    colorName = opts.palette or "oxblood"
    colorMap = Obj(oxblood="#58201E", forest="#1F3A2B", cognac="#6A3B22", midnight="#1E2C3C", ebony="#262220")
    baseHex = opts.color or at(colorMap, colorName) or colorMap.oxblood
    goldHex = opts.goldColor or "#C8A55C"
    seed = u32(hashSeed(default(opts.seed, 503), 53)) & 0x7fff
    width = default(opts.width, 512)
    height = default(opts.height, 256)

    key = f"blotter2:{js_text(baseHex)}:{js_text(goldHex)}:{seed}:{js_text(width)}x{js_text(height)}"

    def fn():
        def paint():
            bufs = createPbrBuffers(width, height)
            base = np.asarray(hexRGB(baseHex), dtype=np.float64)
            gold = np.asarray(hexRGB(goldHex), dtype=np.float64)
            aspect = width / height
            marks = (
                (0.61 + (hash01(seed, 71) - 0.5) * 0.08, 0.56 + (hash01(seed, 72) - 0.5) * 0.08, 0.011, "ink"),
                (0.64 + (hash01(seed, 73) - 0.5) * 0.06, 0.60 + (hash01(seed, 74) - 0.5) * 0.06, 0.0055, "ink"),
                (0.34 + (hash01(seed, 75) - 0.5) * 0.08, 0.44 + (hash01(seed, 76) - 0.5) * 0.08, 0.009, "wax"),
                (0.54 + (hash01(seed, 77) - 0.5) * 0.06, 0.36 + (hash01(seed, 78) - 0.5) * 0.06, 0.0045, "ink"),
            )
            u = np.arange(width, dtype=np.float64)[None, :] / width
            v = np.arange(height, dtype=np.float64)[:, None] / height
            dx = np.minimum(u, 1.0 - u) * aspect
            dy = np.minimum(v, 1.0 - v)
            edgeD = np.minimum(dx, dy)

            ua = u * aspect
            p1 = _noise_np(ua, v, 44, 44, seed + 5)
            p2 = _noise_np(ua, v, 88, 88, seed + 11)
            pebble = _ease_np(0.26, 0.78, p1 * 0.6 + p2 * 0.4)
            hide = fbm2(u, v, 5, 3, 3, seed + 19)
            centerDist = np.hypot((u - 0.5) * 1.35, (v - 0.46) * 1.75)
            centerWear = _ease_np(0.72, 0.0, centerDist) * 0.28
            wristDist = np.hypot((u - 0.48) * 1.1, (v - 0.28) * 3.0)
            wristRub = _ease_np(0.55, 0.0, wristDist) * 0.18

            outerBlind = np.abs(edgeD - 0.032) < 0.0045
            goldOuter = np.abs(edgeD - 0.056) < 0.0052
            goldInner = np.abs(edgeD - 0.078) < 0.0032
            inBand = (edgeD > 0.056) & (edgeD < 0.078)
            alongPerimeter = np.where(dx < dy, v * 28.0, ua * 28.0)
            bead = inBand & (np.abs(edgeD - 0.067) < 0.003) & (np.fmod(alongPerimeter, 1.0) < 0.36)

            cU = dx - 0.112
            cV = dy - 0.112
            manhattan = np.abs(cU) + np.abs(cV)
            radial = np.hypot(cU, cV)
            cornerOrnament = (
                ((manhattan > 0.015) & (manhattan < 0.024))
                | (radial < 0.0085)
                | ((np.abs(cU) < 0.003) & (np.abs(cV) < 0.028))
                | ((np.abs(cV) < 0.003) & (np.abs(cU) < 0.028))
            )
            isGold = goldOuter | goldInner | bead | cornerOrnament
            goldRub = 0.84 + 0.16 * _noise_np(u, v, 24, 14, seed + 37)

            edgeDark = _ease_np(0.05, 0.0, edgeD) * 0.18
            blindDark = np.where(outerBlind, 0.22, 0.0)
            mul = 0.87 + pebble * 0.14 + (hide - 0.5) * 0.15 + (centerWear + wristRub) * 0.09 - edgeDark - blindDark
            rgb = base * mul[..., None]
            rough01 = np.clip(0.50 + (1.0 - pebble) * 0.15 - centerWear * 0.14 - wristRub * 0.10 + edgeDark * 0.18,
                0.32, 0.78)
            bump01 = np.clip(0.42 + pebble * 0.40 - np.where(outerBlind, 0.24, 0.0), 0.12, 0.90)

            u12, v12 = u * 12.0, v * 12.0
            for mi, (mu, mv, mr, mkind) in enumerate(marks):
                md = np.hypot((u - mu) * aspect, v - mv) / mr
                hit = (~isGold) & (md < 1.6)
                if np.any(hit):
                    wobble = 0.85 + 0.30 * _noise_np(u12, v12, 6, 6, seed + 91 + mi * 7)
                    w = np.where(hit, _ease_np(1.25 * wobble, 0.25, md), 0.0)
                    if mkind == "ink":
                        rgb = mixRGB(rgb, [24.0, 18.0, 17.0], w * 0.46)
                        rough01 = rough01 + (0.72 - rough01) * (w * 0.4)
                    else:
                        rgb = mixRGB(rgb, [142.0, 122.0, 92.0], w * 0.24)
                        rough01 = rough01 + (0.28 - rough01) * (w * 0.55)
                        bump01 = np.clip(bump01 + w * 0.18, 0.12, 0.94)

            goldRgb = mixRGB(base, gold, 0.86 * goldRub)
            rgb = np.where(isGold[..., None], goldRgb, rgb)
            rough01 = np.where(isGold, 0.28 + (1.0 - goldRub) * 0.14, rough01)
            bump01 = np.where(isGold, 0.34, bump01)

            writePbrTexel(bufs, rgb[..., 0], rgb[..., 1], rgb[..., 2], rough01, bump01)
            return bufs

        albedo, rough, bump = _lazy_pbr(width, height, [1, 1], True, paint)
        return Obj(map=albedo, roughnessMap=rough, bumpMap=bump)

    craft = cached(key, fn)
    return T.MeshStandardMaterial(Obj(
        name=opts.name if truthy(opts.name) else "leather", color="#FFFFFF",
        map=craft.map, roughnessMap=craft.roughnessMap, bumpMap=craft.bumpMap,
        bumpScale=default(opts.bumpScale, 0.0022), roughness=1.0, metalness=0.05,
    ))


def createMetalPatinaTexture(kind=undefined, opts=undefined):
    if kind is undefined:
        kind = "tarnished_brass"
    if opts is undefined:
        opts = Obj()
    spec = at(METAL_PATINAS, kind) or METAL_PATINAS.tarnished_brass
    seed = u32(hashSeed(default(opts.seed, 601), 61)) & 0x7fff
    width = default(opts.width, 128)
    height = default(opts.height, 128)
    patinaAmount = clamp(default(opts.patina, 0.45), 0, 1)
    tile = opts.tile or [0.25, 0.25]

    key = f"metal:{kind}:{seed}:{js_text(width)}x{js_text(height)}:{fixed(patinaAmount, 2)}:{js_text(tile[0])},{js_text(tile[1])}"

    def fn():
        def paint():
            bufs = createPbrBuffers(width, height)
            x = np.arange(width, dtype=np.float64)[None, :]
            y = np.arange(height, dtype=np.float64)[:, None]
            u, v = x / width, y / height
            brush = (_noise_np(u, v, 6, 48, seed + 7) - 0.5) * 0.14
            blotch = fbm2(u, v, 5, 5, 3, seed + 19)
            t = np.clip(_ease_np(0.32, 0.78, blotch) * patinaAmount + (0.2 if kind == "wrought_iron" else 0.0), 0.0,
                1.0)
            rgb = mixRGB(spec.bright, spec.tarnish, t)
            fine = (_hash2_np(x, y, seed + 31) - 0.5) * 0.04 + brush
            rough01 = np.clip(spec.roughBright + (spec.roughTarnish - spec.roughBright) * t + brush * 0.25, 0.16, 0.88)
            bump01 = np.clip(0.54 - t * 0.2 + brush * 0.4, 0.15, 0.85)
            rgb = rgb * (1.0 + fine)[..., None]
            writePbrTexel(bufs, rgb[..., 0], rgb[..., 1], rgb[..., 2], rough01, bump01)
            return bufs

        albedo, rough, bump = _lazy_pbr(width, height, tile, False, paint)
        return Obj(
            map=albedo, roughnessMap=rough, bumpMap=bump,
            bumpScale=spec.bumpScale, metalness=spec.metalness, kind=kind, registry=spec.registry,
        )

    return cached(key, fn)


def createEndbandTexture(opts=undefined):
    if opts is undefined:
        opts = Obj()
    colorA = opts.colorA or "#7D2822"
    colorB = opts.colorB or "#D2B574"
    width = 64
    height = 64
    key = f"endband:{js_text(colorA)}:{js_text(colorB)}"

    def fn():
        def paint():
            bufs = createPbrBuffers(width, height)
            rgbA = np.asarray(hexRGB(colorA), dtype=np.float64)
            rgbB = np.asarray(hexRGB(colorB), dtype=np.float64)
            xi = np.arange(width, dtype=np.int64)[None, :]
            yi = np.arange(height, dtype=np.int64)[:, None]
            diag = (((xi + yi * 2) >> 2) & 1) != 0
            thread = 0.88 + 0.18 * (0.5 + 0.5 * np.sin(tau * ((xi + yi) / 4.0)))
            rgb = np.where(diag[..., None], rgbA, rgbB) * thread[..., None]
            rough01 = np.full((height, width), 0.58, dtype=np.float64)
            bump01 = 0.45 + (thread - 0.88) * 1.4
            writePbrTexel(bufs, rgb[..., 0], rgb[..., 1], rgb[..., 2], rough01, bump01)
            return bufs

        albedo, rough, bump = _lazy_pbr(width, height, [0.02, 0.02], False, paint)
        return Obj(map=albedo, roughnessMap=rough, bumpMap=bump)

    return cached(key, fn)


def createPageEdgesTexture(opts=undefined):
    if opts is undefined:
        opts = Obj()
    treatment = opts.treatment or "natural"
    aging = clamp(default(opts.aging, 0.35), 0, 1)
    seed = u32(hashSeed(default(opts.seed, 901), 67)) & 0x3f
    width = 128
    height = 128
    key = f"pageEdges:{js_text(treatment)}:{fixed(aging, 1)}:{seed}"

    def fn():
        def paint():
            bufs = createPbrBuffers(width, height)
            tone = lerp(0.86, 0.68, aging)
            base = np.asarray([226.0 * tone, 214.0 * tone, 186.0 * tone], dtype=np.float64)
            giltRGB = np.asarray([194.0, 158.0, 86.0], dtype=np.float64)
            redRGB = np.asarray([126.0, 46.0, 36.0], dtype=np.float64)
            xi = np.arange(width, dtype=np.int64)[None, :]
            yi = np.arange(height, dtype=np.int64)[:, None]
            u, v = xi.astype(np.float64) / width, yi.astype(np.float64) / height
            leaf = (0.5 + 0.5 * np.sin(tau * u * 54.0 + (_hash2_np((xi >> 2).astype(np.float64),
                (yi >> 3).astype(np.float64), seed) - 0.5) * 1.2)) * 0.09
            dust = (fbm2(u, v, 4, 4, 2, seed + 11) - 0.5) * 0.08
            rgb = base * (1.0 - leaf + dust)[..., None]
            rough01 = np.full((height, width), 0.86, dtype=np.float64)
            bump01 = 0.5 + (0.045 - leaf) * 3.0

            if treatment == "gilt":
                wearG = 0.82 + 0.16 * _noise_np(u, v, 8, 8, seed + 17)
                rgb = mixRGB(rgb, giltRGB, wearG * 0.88)
                rough01 = 0.28 + (1.0 - wearG) * 0.25
            elif treatment == "sprinkled":
                sp = _hash2_np((xi >> 1).astype(np.float64), (yi >> 1).astype(np.float64), seed + 29)
                rgb = np.where((sp > 0.78)[..., None], mixRGB(rgb, redRGB, (sp - 0.78) * 3.2), rgb)
                rough01 = np.full((height, width), 0.84, dtype=np.float64)
            elif treatment == "marbled":
                sw = 0.5 + 0.5 * np.sin(tau * (v * 5.0 + 0.25 * np.sin(tau * u * 3.0)))
                rgb = mixRGB(mixRGB([52.0, 72.0, 92.0], redRGB, sw), [192.0, 162.0, 102.0], _ease_np(0.82, 0.98,
                    sw) * 0.5)
                rough01 = np.full((height, width), 0.74, dtype=np.float64)

            writePbrTexel(bufs, rgb[..., 0], rgb[..., 1], rgb[..., 2], rough01, np.clip(bump01, 0.2, 0.8))
            return bufs

        albedo, rough, bump = _lazy_pbr(width, height, [0.06, 0.18], False, paint)
        return Obj(
            map=albedo, roughnessMap=rough, bumpMap=bump,
            metalness=0.52 if treatment == "gilt" else 0.0,
        )

    return cached(key, fn)


def createCanvasPainter(w, h, bufs):
    albedo = bufs.albedo
    rough = bufs.rough
    bump = bufs.bump

    def blendPixel(sx, sy, rgb, alpha, rough01=None, bump01=None):
        ix = iround(sx)
        iy = iround(sy)
        if ix < 0 or ix >= w or iy < 0 or iy >= h:
            return
        ty = h - 1 - iy
        a = clamp(alpha, 0, 1)
        px = albedo[ty, ix]
        px[0] = clampSrgb(lerp(int(px[0]), rgb[0], a))
        px[1] = clampSrgb(lerp(int(px[1]), rgb[1], a))
        px[2] = clampSrgb(lerp(int(px[2]), rgb[2], a))
        if rough01 is not None:
            rv = clampByte(lerp(int(rough[ty, ix, 0]), rough01 * 255, a))
            rough[ty, ix, 0] = rough[ty, ix, 1] = rough[ty, ix, 2] = rv
        if bump01 is not None:
            bv = clampByte(lerp(int(bump[ty, ix, 0]), bump01 * 255, a))
            bump[ty, ix, 0] = bump[ty, ix, 1] = bump[ty, ix, 2] = bv

    def fillRect(x0, y0, rw, rh, rgb, alpha=1, rough01=None, bump01=None):
        ix0 = max(0, math.floor(x0))
        iy0 = max(0, math.floor(y0))
        ix1 = min(w - 1, math.ceil(x0 + rw - 1))
        iy1 = min(h - 1, math.ceil(y0 + rh - 1))
        if ix0 > ix1 or iy0 > iy1:
            return
        ty0 = h - 1 - iy1
        ty1 = h - iy0
        tx0 = ix0
        tx1 = ix1 + 1
        a = clamp(alpha, 0, 1)
        dst = albedo[ty0:ty1, tx0:tx1, :3].astype(np.float64)
        c = np.asarray(rgb, dtype=np.float64)
        albedo[ty0:ty1, tx0:tx1, :3] = np.clip(np.floor(dst + (c - dst) * a + 0.5), 0.0, MAX_SRGB).astype(np.uint8)
        if rough01 is not None:
            rd = rough[ty0:ty1, tx0:tx1, 0].astype(np.float64)
            rv = np.clip(np.floor(rd + (rough01 * 255.0 - rd) * a + 0.5), 0.0, 255.0).astype(np.uint8)
            rough[ty0:ty1, tx0:tx1, :3] = rv[..., None]
        if bump01 is not None:
            bd = bump[ty0:ty1, tx0:tx1, 0].astype(np.float64)
            bv = np.clip(np.floor(bd + (bump01 * 255.0 - bd) * a + 0.5), 0.0, 255.0).astype(np.uint8)
            bump[ty0:ty1, tx0:tx1, :3] = bv[..., None]

    def drawStrokeRect(x0, y0, rw, rh, thick, rgb, alpha=1, rough01=None, bump01=None):
        fillRect(x0, y0, rw, thick, rgb, alpha, rough01, bump01)
        fillRect(x0, y0 + rh - thick, rw, thick, rgb, alpha, rough01, bump01)
        fillRect(x0, y0, thick, rh, rgb, alpha, rough01, bump01)
        fillRect(x0 + rw - thick, y0, thick, rh, rgb, alpha, rough01, bump01)

    def drawDisc(cx, cy, radius, rgb, alpha=0.9, rough01=0.28, bump01=0.36):
        r = max(1, math.ceil(radius))
        r2 = radius * radius
        for dy in irange(-r, r, last=True):
            for dx in irange(-r, r, last=True):
                if dx * dx + dy * dy <= r2:
                    blendPixel(cx + dx, cy + dy, rgb, alpha, rough01, bump01)

    def drawRosette(cx, cy, radius, rgb, alpha=0.88, rough01=0.28, bump01=0.34):
        r = max(5, iround(radius))
        drawDisc(cx, cy, r * 0.24, rgb, alpha, rough01, bump01)
        for k in range(8):
            a = (k * tau) / 8
            drawDisc(cx + cos(a) * r * 0.62, cy + sin(a) * r * 0.62, r * 0.22, rgb, alpha * 0.92, rough01, bump01)

    def drawStarburst(cx, cy, radius, rgb, alpha=0.88, rough01=0.28, bump01=0.34):
        r = max(5, iround(radius))
        drawDisc(cx, cy, r * 0.22, rgb, alpha, rough01, bump01)
        for k in range(8):
            a = (k * tau) / 8
            ln = r if k % 2 == 0 else r * 0.68
            for t in irange(2, ln, last=True):
                blendPixel(cx + cos(a) * t, cy + sin(a) * t, rgb, alpha * (1 - div(t, ln * 1.4)), rough01, bump01)
                blendPixel(cx + cos(a) * t + 0.5, cy + sin(a) * t, rgb, alpha * 0.7, rough01, bump01)

    def drawUrn(cx, cy, radius, rgb, alpha=0.88, rough01=0.28, bump01=0.34):
        r = max(5, iround(radius))
        fillRect(cx - r * 0.45, cy + r * 0.68, r * 0.9, 2.5, rgb, alpha, rough01, bump01)
        fillRect(cx - r * 0.16, cy + r * 0.42, r * 0.32, r * 0.28, rgb, alpha, rough01, bump01)
        for dy in irange(-iround(r * 0.35), iround(r * 0.42), last=True):
            u = div(dy + r * 0.35, r * 0.77)
            halfW = r * (0.22 + 0.44 * sin(pi * clamp(u, 0, 1)))
            fillRect(cx - halfW, cy + dy, halfW * 2, 1.4, rgb, alpha, rough01, bump01)
        fillRect(cx - r * 0.38, cy - r * 0.52, r * 0.76, 2.5, rgb, alpha, rough01, bump01)
        drawDisc(cx, cy - r * 0.75, r * 0.18, rgb, alpha, rough01, bump01)

    def drawFleurDeLis(cx, cy, radius, rgb, alpha=0.88, rough01=0.28, bump01=0.34):
        r = max(5, iround(radius))
        for dy in irange(-r, r * 0.75, last=True):
            u = div(dy + r, r * 1.75)
            wCenter = r * 0.24 * sin(pi * clamp(u, 0, 1))
            fillRect(cx - wCenter, cy + dy, max(2, wCenter * 2), 1.4, rgb, alpha, rough01, bump01)
        for s in (-1, 1):
            for t in range(13):
                u = t / 12
                drawDisc(cx + s * (r * 0.25 + sin(pi * u) * r * 0.52), cy - r * 0.45 + u * r * 0.85,
                         max(1.2, r * 0.12), rgb, alpha * 0.92, rough01, bump01)
        fillRect(cx - r * 0.45, cy + r * 0.22, r * 0.9, 2.5, rgb, alpha, rough01, bump01)

    def drawCornerSprigs(x0, y0, rw, rh, rgb, alpha=0.85, rough01=0.28, bump01=0.35):
        s = min(rw, rh) * 0.22
        drawStrokeRect(x0, y0, rw, rh, 1.5, rgb, alpha * 0.75, rough01, bump01)
        for cx, cy, sx, sy in (
            (x0 + 5, y0 + 5, 1, 1), (x0 + rw - 5, y0 + 5, -1, 1),
            (x0 + 5, y0 + rh - 5, 1, -1), (x0 + rw - 5, y0 + rh - 5, -1, -1),
        ):
            fillRect(cx if sx > 0 else cx - s, cy, s, 2, rgb, alpha, rough01, bump01)
            fillRect(cx, cy if sy > 0 else cy - s, 2, s, rgb, alpha, rough01, bump01)
            drawDisc(cx + sx * s * 0.45, cy + sy * s * 0.45, 2.2, rgb, alpha, rough01, bump01)

    def drawText(text, cx, cy, opts=undefined):
        scaleX, scaleY, color, alpha, rough01, bump01, letterSpacing, rotated, seed, wear = fields(
            opts, scaleX=2, scaleY=2, color=[212, 178, 102], alpha=0.94, rough01=0.26, bump01=0.36,
            letterSpacing=2, rotated=False, seed=7, wear=0.15,
        )
        str_ = js_text(text or "").strip()
        if not str_:
            return
        gw, gh = 7, 9
        charW = gw * scaleX
        charH = gh * scaleY
        step = charW + letterSpacing * scaleX
        totalLen = len(str_) * step - letterSpacing * scaleX
        for ci, ch in enumerate(str_):
            if ch == " ":
                continue
            isLower = "a" <= ch <= "z"
            glyph = glyphFor(ch)
            smallScaleY = max(1, scaleY * 0.82) if isLower else scaleY
            yDrop = gh * scaleY - gh * smallScaleY
            sxEnd = max(1, math.ceil(scaleX))
            syEnd = max(1, math.ceil(smallScaleY))
            for gy in range(gh):
                rowStr = glyph[gy]
                for gx in range(gw):
                    if rowStr[gx] != "#":
                        continue
                    localX = -totalLen * 0.5 + ci * step + gx * scaleX
                    localY = -charH * 0.5 + yDrop + gy * smallScaleY
                    for py in range(syEnd):
                        oy = localY + py
                        for px in range(sxEnd):
                            ox = localX + px
                            tx = cx - oy if rotated else cx + ox
                            ty = cy + ox if rotated else cy + oy
                            rub = 1 - wear * 0.32 * hash2(iround(tx), iround(ty), seed + ci * 13)
                            blendPixel(tx, ty, color, alpha * rub, rough01, bump01)

    return Obj(
        blendPixel=blendPixel, fillRect=fillRect, drawStrokeRect=drawStrokeRect, drawDisc=drawDisc,
        drawRosette=drawRosette, drawStarburst=drawStarburst, drawUrn=drawUrn,
        drawFleurDeLis=drawFleurDeLis, drawCornerSprigs=drawCornerSprigs, drawText=drawText,
    )


def createBookSpineTexture(opts=undefined):
    if opts is undefined:
        opts = Obj()
    (title, author, volume, grammar, binding, leatherFinish, clothGrain, marblingStyle, baseColor, labelColor,
     secondLabelColor, inkColor, inkStyle, orientation, spineWidth, spineHeight, bands, wear, seed, width, height) = fields(
        opts, title="DE NATURA RERUM", author="A. CLARKE", volume="", grammar="gilt_extra_rosette",
        binding="tooled_leather", leatherFinish="morocco", clothGrain="buckram", marblingStyle="dutch_comb",
        baseColor="#5B2520", labelColor=None, secondLabelColor=None, inkColor="#D4AF62", inkStyle="gold",
        orientation="auto", spineWidth=0.036, spineHeight=0.24, bands=5, wear=0.28, seed=701, width=256, height=512,
    )
    safeGrammar = grammar if at(SPINE_GRAMMARS, grammar) else "gilt_extra_rosette"
    isHorizontal = orientation == "horizontal" or (orientation == "auto" and spineWidth >= 0.028)
    hSeed = u32(hashSeed(seed, 73)) & 0x7fff
    key = f"spine2:{js_text(safeGrammar)}|{js_text(title)}|{js_text(author)}|{js_text(volume)}|{js_text(binding)}|{js_text(leatherFinish)}|{js_text(clothGrain)}|{js_text(marblingStyle)}|{js_text(baseColor)}|{js_text(labelColor or 'n')}|{js_text(secondLabelColor or 'n')}|{js_text(inkColor)}|{js_text(inkStyle)}|{'H' if isHorizontal else 'V'}|{js_text(bands)}|{fixed(wear, 2)}|{hSeed}|{js_text(width)}x{js_text(height)}"

    def fn():
        def paint():
            bufs = createPbrBuffers(width, height)
            baseRGB = hexRGB(baseColor)
            baseArr = np.asarray(baseRGB, dtype=np.float64)
            blindRGB = [baseRGB[0] * 0.46, baseRGB[1] * 0.46, baseRGB[2] * 0.46]
            inkRGB = blindRGB if inkStyle == "blind" else hexRGB(inkColor)
            inkRough = 0.24 if inkStyle == "gold" else 0.72 if inkStyle == "blind" else 0.80
            inkBump = 0.34 if inkStyle == "gold" else 0.20 if inkStyle == "blind" else 0.46
            bandFracs = computeBandPositions(bands)

            xi = np.arange(width, dtype=np.int64)[None, :]
            tyi = np.arange(height, dtype=np.int64)[:, None]
            uu = xi.astype(np.float64) / width
            v = (height - 1 - tyi).astype(np.float64) / height

            endWear = (_ease_np(0.065, 0.0, v) + _ease_np(0.935, 1.0, v)) * wear
            grooveL = np.exp(-np.power((uu - 0.075) / 0.032, 2.0))
            grooveR = np.exp(-np.power((uu - 0.925) / 0.032, 2.0))
            jointCrease = (grooveL + grooveR) * 0.28
            jointRub = (np.exp(-np.power((uu - 0.12) / 0.04, 2.0)) + np.exp(-np.power((uu - 0.88) / 0.04,
                2.0))) * (wear * 0.18)
            curveLight = 0.94 + 0.09 * np.sin(pi * uu)

            rgb = np.broadcast_to(baseArr, (height, width, 3))
            if binding in ("tooled_leather", "leather"):
                m = fbm2(uu, v, 3, 6, 3, hSeed + 17)
                if leatherFinish == "sprinkled_calf":
                    sp = _hash2_np((xi >> 1).astype(np.float64), (tyi >> 1).astype(np.float64), hSeed + 41)
                    cl = _noise_np(uu, v, 10, 20, hSeed + 47)
                    speck = np.where((sp > 0.87) & (cl > 0.42), 0.52, 0.0)
                    rgb = mixRGB(baseArr, [24.0, 17.0, 12.0], speck)
                    grain = (m - 0.5) * 0.14
                    rough01 = 0.42 + (0.5 - m) * 0.12
                    bump01 = 0.48 + (m - 0.5) * 0.14
                elif leatherFinish == "pigskin":
                    p = _noise_np(uu, v, 20, 40, hSeed + 11)
                    pore = _ease_np(0.86, 0.98, _noise_np(uu, v, 44, 88, hSeed + 29))
                    grain = (m - 0.5) * 0.12 + (p - 0.5) * 0.07 - pore * 0.14
                    rough01 = 0.64 + (0.5 - m) * 0.12
                    bump01 = 0.50 - pore * 0.22
                elif leatherFinish == "blind_calf":
                    grain = (m - 0.5) * 0.16 + (_noise_np(uu, v, 28, 56, hSeed + 9) - 0.5) * 0.06
                    rough01 = 0.44 + (0.5 - m) * 0.14
                    bump01 = 0.48 + grain * 0.4
                else:
                    p = _noise_np(uu, v, 24, 48, hSeed + 5)
                    grain = (p - 0.5) * 0.14 + (m - 0.5) * 0.13
                    rough01 = 0.46 + (0.5 - p) * 0.15
                    bump01 = 0.44 + p * 0.30
            elif binding in ("aged_vellum", "vellum"):
                m = fbm2(uu, v, 3, 6, 3, hSeed + 23)
                fox = _ease_np(0.75, 0.96, fbm2(uu, v, 6, 12, 2, hSeed + 31)) * (0.18 + wear * 0.38)
                rgb = mixRGB(baseArr, [148.0, 122.0, 86.0], np.clip(fox * 0.52 + endWear * 0.45, 0.0, 0.7))
                grain = (m - 0.5) * 0.11
                rough01 = 0.60 + (0.5 - m) * 0.12
                bump01 = 0.50 + (m - 0.5) * 0.14
            elif binding == "paper_boards":
                laid = (0.5 + 0.5 * np.sin(tau * v * 72.0)) * 0.03
                fib = (fbm2(uu, v, 4, 8, 2, hSeed + 29) - 0.5) * 0.10
                grain = fib - laid
                rough01 = np.full((height, width), 0.86, dtype=np.float64)
                bump01 = 0.50 + fib * 0.4
            elif binding in ("bookcloth", "buckram"):
                if clothGrain == "ribbed":
                    rib = (0.5 + 0.5 * np.sin(tau * uu * 48.0)) * 0.10 - 0.05
                elif clothGrain == "diaper":
                    rib = np.where(((np.floor(uu * 28.0).astype(np.int64) + np.floor(v
                        * 56.0).astype(np.int64)) & 1) != 0, 0.05, -0.05)
                else:
                    rib = np.where((((xi >> 1) + (tyi >> 1)) & 1) != 0, 0.045, -0.045)
                grain = rib + (_noise_np(uu, v, 18, 4, hSeed + 37) - 0.5) * 0.06
                rough01 = 0.80 - rib * 0.5
                bump01 = 0.50 + rib * 2.0
            else:
                fine = (_noise_np(uu, v, 30, 60, hSeed + 41) - 0.5) * 0.07
                grain = fine
                rough01 = np.full((height, width), 0.70, dtype=np.float64)
                bump01 = 0.50 + fine

            bandAo = np.zeros((height, 1), dtype=np.float64)
            bandCrestRub = np.zeros((height, 1), dtype=np.float64)
            for bf in bandFracs:
                d = np.abs(v - bf)
                bandCrestRub = np.maximum(bandCrestRub, np.where(d < 0.009, (1.0 - d / 0.009) * (wear * 0.45), 0.0))
                bandAo = bandAo + np.where((d > 0.009) & (d < 0.026), np.exp(-np.power((d - 0.015) / 0.006,
                    2.0)) * 0.14, 0.0)

            rubTint = mixRGB(rgb, [154.0, 128.0, 94.0], np.clip((endWear + jointRub + bandCrestRub) * 0.45, 0.0, 0.44))
            mul = np.clip(curveLight + grain - jointCrease - bandAo, 0.46, 1.18)
            writePbrTexel(
                bufs,
                rubTint[..., 0] * mul, rubTint[..., 1] * mul, rubTint[..., 2] * mul,
                np.clip(rough01 + endWear * 0.16, 0.22, 0.94),
                np.clip(bump01 - jointCrease * 0.6, 0.08, 0.92),
            )

            paint_ctx = createCanvasPainter(width, height, bufs)
            padX = iround(width * 0.14)
            innerW = width - padX * 2
            comps = []
            if len(bandFracs) >= 2:
                prev = 0.035
                for bf in bandFracs:
                    comps.append([iround(prev * height), iround((bf - 0.018) * height)])
                    prev = bf + 0.018
                comps.append([iround(prev * height), iround(0.955 * height)])

            def drawTitleInBox(bx, by, bw, bh, colorRGB, rough, bump, maxLines=3):
                lines = wrapTitleLines(title, 10, maxLines)
                maxLen = max(len(ln) for ln in lines)
                sx = clamp(div(bw - 14, max(1, maxLen * 8.4)), 0.95, 2.35)
                sy = clamp(div(bh - 14, max(1, len(lines) * 10.8)), 1.15, 2.55)
                pitch = iround(10.5 * sy)
                startY = by + bh * 0.5 - ((len(lines) - 1) * pitch) * 0.5
                for li, ln in enumerate(lines):
                    paint_ctx.drawText(ln, bx + bw * 0.5, startY + li * pitch, Obj(
                        scaleX=sx, scaleY=sy, color=colorRGB, alpha=0.95, rough01=rough, bump01=bump,
                        letterSpacing=1.35, rotated=False, seed=hSeed + li * 19, wear=wear,
                    ))

            if safeGrammar == "medieval_blind_plain":
                for bf in bandFracs:
                    by = iround(bf * height)
                    paint_ctx.fillRect(padX, by - 9, innerW, 2.5, blindRGB, 0.80, 0.72, 0.24)
                    paint_ctx.fillRect(padX, by + 7, innerW, 2.5, blindRGB, 0.80, 0.72, 0.24)
                for ci in range(1, len(comps) - 1):
                    y0, y1 = comps[ci]
                    paint_ctx.drawStrokeRect(padX + 8, y0 + 8, innerW - 16, max(10, y1 - y0 - 16), 2, blindRGB, 0.62,
                        0.74, 0.25)
                    paint_ctx.drawDisc(width * 0.5, (y0 + y1) * 0.5, 4, blindRGB, 0.58, 0.74, 0.26)
                if truthy(volume) and hSeed % 5 < 2:
                    paint_ctx.drawText(js_text(volume).upper(), width * 0.5, iround(height * 0.88), Obj(
                        scaleX=1.7, scaleY=1.9, color=[52, 40,
                            30], alpha=0.58, rough01=0.82, bump01=0.48, seed=hSeed + 33, wear=wear + 0.2,
                    ))
            elif safeGrammar == "limp_vellum_ink":
                sepia = [48, 36, 26]
                if isHorizontal:
                    drawTitleInBox(padX + 4, iround(height * 0.16), innerW - 8, iround(height * 0.20), sepia, 0.84,
                        0.48, 3)
                    if truthy(author) and hSeed % 3 != 0:
                        paint_ctx.drawText(js_text(author)[:11], width * 0.5, iround(height * 0.41), Obj(
                            scaleX=1.25, scaleY=1.45, color=sepia, alpha=0.72, rough01=0.84, bump01=0.48, seed=hSeed + 61, wear=wear,
                        ))
                    if truthy(volume):
                        paint_ctx.drawText(js_text(volume).upper(), width * 0.5, iround(height * 0.82), Obj(
                            scaleX=1.8, scaleY=2.0, color=sepia, alpha=0.75, rough01=0.84, bump01=0.48, seed=hSeed + 89, wear=wear,
                        ))
                else:
                    cleanTitle = js_text(title).strip()[:22]
                    paint_ctx.drawText(cleanTitle, width * 0.5, iround(height * 0.46), Obj(
                        scaleX=clamp(div(height * 0.58, max(1, len(cleanTitle) * 8.6)), 1.3, 2.3),
                        scaleY=clamp(div(innerW * 0.46, 9), 2.0, 4.8),
                        color=sepia, alpha=0.80, rough01=0.84, bump01=0.48, rotated=True, seed=hSeed + 51, wear=wear,
                    ))
            elif safeGrammar == "scholar_blind_unlabelled":
                for bf in bandFracs:
                    by = iround(bf * height)
                    paint_ctx.fillRect(padX, by - 8, innerW, 2, blindRGB, 0.78, 0.68, 0.25)
                    paint_ctx.fillRect(padX, by + 6, innerW, 2, blindRGB, 0.78, 0.68, 0.25)
                paint_ctx.fillRect(padX, iround(height * 0.05), innerW, 2.5, blindRGB, 0.72, 0.68, 0.26)
                paint_ctx.fillRect(padX, iround(height * 0.94), innerW, 2.5, blindRGB, 0.72, 0.68, 0.26)
            elif safeGrammar == "scholar_single_skiver":
                for bf in bandFracs:
                    by = iround(bf * height)
                    paint_ctx.fillRect(padX, by - 8, innerW, 2, blindRGB, 0.76, 0.68, 0.25)
                    paint_ctx.fillRect(padX, by + 6, innerW, 2, blindRGB, 0.76, 0.68, 0.25)
                cY0, cY1 = comps[1] if len(comps) > 1 else [iround(height * 0.16), iround(height * 0.31)]
                skiverRGB = hexRGB(labelColor or "#5B1F1B")
                pY = cY0 + 3
                pH = max(26, cY1 - cY0 - 6)
                paint_ctx.fillRect(padX + 2, pY, innerW - 4, pH, skiverRGB, 0.94, 0.48, 0.56)
                paint_ctx.drawStrokeRect(padX + 5, pY + 3, innerW - 10, pH - 6, 1.8, inkRGB, 0.85, 0.28, 0.36)
                drawTitleInBox(padX + 8, pY + 4, innerW - 16, pH - 8, inkRGB, 0.26, 0.36, 2)
                if truthy(volume) and len(comps) > 2:
                    v0, v1 = comps[2]
                    paint_ctx.drawText(js_text(volume).upper(), width * 0.5, (v0 + v1) * 0.5, Obj(
                        scaleX=1.9, scaleY=2.1, color=inkRGB, alpha=0.85, rough01=0.28, bump01=0.36, seed=hSeed + 99, wear=wear,
                    ))
            elif safeGrammar in ("gilt_extra_rosette", "gilt_extra_seme", "gilt_extra_fleur", "gilt_extra_starburst",
                    "gilt_extra_urn", "gilt_extra_sprigs"):
                paint_ctx.fillRect(padX, iround(height * 0.048), innerW, 3, inkRGB, 0.86, inkRough, inkBump)
                paint_ctx.fillRect(padX, iround(height * 0.946), innerW, 3, inkRGB, 0.86, inkRough, inkBump)
                for bf in bandFracs:
                    by = iround(bf * height)
                    paint_ctx.fillRect(padX + 2, by - 7, innerW - 4, 2, inkRGB, 0.78, inkRough, inkBump)
                    paint_ctx.fillRect(padX + 2, by + 6, innerW - 4, 2, inkRGB, 0.78, inkRough, inkBump)
                    if safeGrammar in ("gilt_extra_seme", "gilt_extra_rosette"):
                        for hx in irange(padX + 8, width - padX - 8, 10):
                            paint_ctx.drawDisc(hx, by, 1.8, inkRGB, 0.72, inkRough, inkBump)
                t0, t1 = comps[1] if len(comps) > 1 else [iround(height * 0.16), iround(height * 0.31)]
                pY = t0 + 2
                pH = max(28, t1 - t0 - 4)
                if truthy(labelColor) and safeGrammar != "gilt_extra_seme":
                    paint_ctx.fillRect(padX - 4, pY, innerW + 8, pH, hexRGB(labelColor), 0.94, 0.45, 0.56)
                    paint_ctx.drawStrokeRect(padX + 1, pY + 3, innerW - 2, pH - 6, 1.8, inkRGB, 0.88, inkRough, inkBump)
                else:
                    paint_ctx.drawStrokeRect(padX + 2, pY + 2, innerW - 4, pH - 4, 1.6, inkRGB, 0.76, inkRough, inkBump)
                drawTitleInBox(padX + 6, pY + 4, innerW - 12, pH - 8, inkRGB, inkRough, inkBump, 2)

                hasSecondSkiver = bool(secondLabelColor) or (safeGrammar == "gilt_extra_fleur" and bool(volume
                    or author))
                volCompIdx = 3 if len(comps) >= 5 else 2
                for ci, (y0, y1) in enumerate(comps):
                    if ci == 1:
                        continue
                    ch = y1 - y0
                    if ch < 22:
                        continue
                    cy = (y0 + y1) * 0.5
                    stampR = min(innerW * 0.24, ch * 0.31)
                    if ci == volCompIdx and (truthy(volume) or (hasSecondSkiver
                            and truthy(author))) and safeGrammar != "gilt_extra_seme":
                        if hasSecondSkiver:
                            sk2 = hexRGB(secondLabelColor or ("#212F29" if labelColor else "#64241E"))
                            paint_ctx.fillRect(padX - 2, y0 + 3, innerW + 4, ch - 6, sk2, 0.94, 0.45, 0.57)
                            paint_ctx.drawStrokeRect(padX + 3, y0 + 6, innerW - 6, ch - 12, 1.6, inkRGB, 0.86, inkRough,
                                inkBump)
                        txt = f"VOL. {js_text(volume).upper()}" if volume else js_text(author)[:10]
                        paint_ctx.drawText(txt, width * 0.5, cy, Obj(
                            scaleX=clamp(div(innerW - 22, max(1, len(txt) * 8.4)), 1.1, 2.0),
                            scaleY=1.9, color=inkRGB, alpha=0.94, rough01=inkRough, bump01=inkBump, seed=hSeed + 123, wear=wear,
                        ))
                    elif ci == 0 or ci == len(comps) - 1 or ci >= 2:
                        if safeGrammar == "gilt_extra_seme":
                            paint_ctx.drawStrokeRect(padX + 3, y0 + 4, innerW - 6, ch - 8, 1.6, inkRGB, 0.78, inkRough,
                                inkBump)
                            rows = max(2, iround(ch / 22))
                            for r in range(rows):
                                fy = y0 + 14 + div(r, max(1, rows - 1)) * max(4, ch - 28)
                                cols = 3 if r % 2 == 0 else 2
                                for c in range(cols):
                                    fx = padX + 24 + (c + (0.5 if cols == 2 else 0)) / 2 * (innerW - 48)
                                    paint_ctx.drawFleurDeLis(fx, fy, 6, inkRGB, 0.84, inkRough, inkBump)
                        elif safeGrammar == "gilt_extra_rosette":
                            paint_ctx.drawCornerSprigs(padX + 4, y0 + 4, innerW - 8, ch - 8, inkRGB, 0.65, inkRough,
                                inkBump)
                            paint_ctx.drawRosette(width * 0.5, cy, stampR, inkRGB, 0.88, inkRough, inkBump)
                        elif safeGrammar == "gilt_extra_urn":
                            paint_ctx.drawUrn(width * 0.5, cy, stampR, inkRGB, 0.88, inkRough, inkBump)
                        elif safeGrammar == "gilt_extra_starburst":
                            paint_ctx.drawStarburst(width * 0.5, cy, stampR, inkRGB, 0.88, inkRough, inkBump)
                        elif safeGrammar == "gilt_extra_fleur":
                            paint_ctx.drawFleurDeLis(width * 0.5, cy, stampR, inkRGB, 0.88, inkRough, inkBump)
                        else:
                            paint_ctx.drawCornerSprigs(padX + 5, y0 + 5, innerW - 10, ch - 10, inkRGB, 0.84, inkRough,
                                inkBump)
            elif safeGrammar == "hollow_gilt_rules":
                for rf in (0.07, 0.14, 0.34, 0.54, 0.74, 0.90, 0.93):
                    ry = iround(rf * height)
                    paint_ctx.fillRect(padX, ry, innerW, 2.5, inkRGB, 0.86, inkRough, inkBump)
                    paint_ctx.fillRect(padX, ry + 5, innerW, 1.5, inkRGB, 0.72, inkRough, inkBump)
                if isHorizontal:
                    if truthy(labelColor):
                        paint_ctx.fillRect(padX + 2, iround(height * 0.16), innerW - 4, iround(height * 0.165),
                            hexRGB(labelColor), 0.94, 0.45, 0.56)
                    drawTitleInBox(padX + 6, iround(height * 0.165), innerW - 12, iround(height * 0.155), inkRGB,
                        inkRough, inkBump, 2)
                    if truthy(author):
                        paint_ctx.drawText(js_text(author)[:11], width * 0.5, iround(height * 0.44), Obj(
                            scaleX=1.25, scaleY=1.5, color=inkRGB, alpha=0.86, rough01=inkRough, bump01=inkBump, seed=hSeed + 71, wear=wear,
                        ))
                    if truthy(volume):
                        paint_ctx.drawText(js_text(volume).upper(), width * 0.5, iround(height * 0.82), Obj(
                            scaleX=2.0, scaleY=2.2, color=inkRGB, alpha=0.92, rough01=inkRough, bump01=inkBump, seed=hSeed + 83, wear=wear,
                        ))
                else:
                    cleanTitle = js_text(title).strip()[:22]
                    paint_ctx.drawText(cleanTitle, width * 0.5, iround(height * 0.48), Obj(
                        scaleX=clamp(div(height * 0.56, max(1, len(cleanTitle) * 8.6)), 1.3, 2.3),
                        scaleY=clamp(div(innerW * 0.48, 9), 2.0, 5.2),
                        color=inkRGB, alpha=0.94, rough01=inkRough, bump01=inkBump, rotated=True, seed=hSeed + 59, wear=wear,
                    ))
            elif safeGrammar == "paper_ticket":
                ticketRGB = [218, 206, 178]
                inkDark = [36, 31, 27]
                tY = iround(height * 0.13)
                tH = iround(height * 0.21)
                paint_ctx.fillRect(padX + 4, tY, innerW - 8, tH, ticketRGB, 0.96, 0.86, 0.62)
                paint_ctx.drawStrokeRect(padX + 9, tY + 5, innerW - 18, tH - 10, 2, inkDark, 0.82, 0.85, 0.52)
                paint_ctx.drawStrokeRect(padX + 13, tY + 9, innerW - 26, tH - 18, 1, inkDark, 0.65, 0.85, 0.52)
                drawTitleInBox(padX + 15, tY + 12, innerW - 30, tH - 24, inkDark, 0.85, 0.50, 3)
                if truthy(volume):
                    paint_ctx.drawText(js_text(volume).upper(), width * 0.5, tY + tH - 16, Obj(
                        scaleX=1.4, scaleY=1.5, color=inkDark, alpha=0.86, rough01=0.85, bump01=0.50, seed=hSeed + 91, wear=wear,
                    ))
            elif safeGrammar == "victorian_stamped_cloth":
                paint_ctx.fillRect(padX, iround(height * 0.055), innerW, 10, blindRGB, 0.62, 0.72, 0.30)
                paint_ctx.fillRect(padX, iround(height * 0.085), innerW, 2.5, inkRGB, 0.88, inkRough, inkBump)
                paint_ctx.fillRect(padX, iround(height * 0.90), innerW, 2.5, inkRGB, 0.88, inkRough, inkBump)
                paint_ctx.fillRect(padX, iround(height * 0.92), innerW, 12, blindRGB, 0.62, 0.72, 0.30)
                if isHorizontal:
                    drawTitleInBox(padX + 4, iround(height * 0.14), innerW - 8, iround(height * 0.22), inkRGB, inkRough,
                        inkBump, 3)
                    paint_ctx.fillRect(padX + 24, iround(height * 0.39), innerW - 48, 2.5, inkRGB, 0.82, inkRough,
                        inkBump)
                    if truthy(author):
                        paint_ctx.drawText(js_text(author)[:11], width * 0.5, iround(height * 0.45), Obj(
                            scaleX=1.35, scaleY=1.6, color=inkRGB, alpha=0.88, rough01=inkRough, bump01=inkBump, seed=hSeed + 109, wear=wear,
                        ))
                    if hSeed % 2 == 0:
                        paint_ctx.drawRosette(width * 0.5, iround(height * 0.66), innerW * 0.16, blindRGB, 0.65, 0.72,
                            0.30)
                    else:
                        paint_ctx.drawCornerSprigs(padX + 10, iround(height * 0.56), innerW - 20, iround(height * 0.24),
                            blindRGB, 0.62, 0.72, 0.30)
                    if truthy(volume):
                        paint_ctx.drawText(js_text(volume).upper(), width * 0.5, iround(height * 0.84), Obj(
                            scaleX=1.9, scaleY=2.1, color=inkRGB, alpha=0.92, rough01=inkRough, bump01=inkBump, seed=hSeed + 113, wear=wear,
                        ))
                else:
                    cleanTitle = js_text(title).strip()[:24]
                    paint_ctx.drawText(cleanTitle, width * 0.5, iround(height * 0.48), Obj(
                        scaleX=clamp(div(height * 0.66, max(1, len(cleanTitle) * 8.6)), 1.35, 2.4),
                        scaleY=clamp(div(innerW * 0.50, 9), 2.2, 5.2),
                        color=inkRGB, alpha=0.94, rough01=inkRough, bump01=inkBump, rotated=True, seed=hSeed + 63, wear=wear,
                    ))
            elif safeGrammar == "library_buckram":
                paint_ctx.fillRect(padX, iround(height * 0.06), innerW, 2.5, inkRGB, 0.76, inkRough, inkBump)
                paint_ctx.fillRect(padX, iround(height * 0.93), innerW, 2.5, inkRGB, 0.76, inkRough, inkBump)
                if isHorizontal:
                    drawTitleInBox(padX + 4, iround(height * 0.13), innerW - 8, iround(height * 0.22), inkRGB, inkRough,
                        inkBump, 3)
                    if truthy(author):
                        paint_ctx.drawText(js_text(author)[:11], width * 0.5, iround(height * 0.42), Obj(
                            scaleX=1.3, scaleY=1.5, color=inkRGB, alpha=0.86, rough01=inkRough, bump01=inkBump, seed=hSeed + 127, wear=wear,
                        ))
                    callNum = f"VOL {js_text(volume).upper()}" if volume else js_text(1900 + hSeed % 45)
                    paint_ctx.fillRect(padX + 10, iround(height * 0.80), innerW - 20, 2, inkRGB, 0.72, inkRough,
                        inkBump)
                    paint_ctx.drawText(callNum, width * 0.5, iround(height * 0.86), Obj(
                        scaleX=1.45, scaleY=1.7, color=inkRGB, alpha=0.88, rough01=inkRough, bump01=inkBump, seed=hSeed + 137, wear=wear,
                    ))
                else:
                    cleanTitle = js_text(title).strip()[:24]
                    paint_ctx.drawText(cleanTitle, width * 0.5, iround(height * 0.45), Obj(
                        scaleX=clamp(div(height * 0.64, max(1, len(cleanTitle) * 8.6)), 1.35, 2.4),
                        scaleY=clamp(div(innerW * 0.50, 9), 2.2, 5.2),
                        color=inkRGB, alpha=0.94, rough01=inkRough, bump01=inkBump, rotated=True, seed=hSeed + 67, wear=wear,
                    ))
            else:
                bandRGB = hexRGB(labelColor) if labelColor else mixRGB(baseRGB, [224, 214, 194], 0.16).tolist()
                paint_ctx.fillRect(0, iround(height * 0.08), width, iround(height * 0.05), bandRGB, 0.92, 0.64, 0.52)
                paint_ctx.fillRect(0, iround(height * 0.86), width, iround(height * 0.045), bandRGB, 0.92, 0.64, 0.52)
                cleanTitle = js_text(title).strip()[:24]
                if isHorizontal and len(cleanTitle) <= 12:
                    drawTitleInBox(padX, iround(height * 0.18), innerW, iround(height * 0.24), inkRGB, 0.68, 0.50, 2)
                else:
                    paint_ctx.drawText(cleanTitle, width * 0.5, iround(height * 0.48), Obj(
                        scaleX=clamp(div(height * 0.62, max(1, len(cleanTitle) * 8.6)), 1.35, 2.45),
                        scaleY=clamp(div(innerW * 0.52, 9), 2.2, 5.4),
                        color=inkRGB, alpha=0.96, rough01=0.68, bump01=0.50, rotated=True, seed=hSeed + 79, wear=wear * 0.4,
                    ))
                if truthy(author):
                    paint_ctx.drawText(js_text(author)[:10], width * 0.5, iround(height * 0.82), Obj(
                        scaleX=1.25, scaleY=1.45, color=inkRGB, alpha=0.86, rough01=0.68, bump01=0.50, seed=hSeed + 97, wear=wear * 0.4,
                    ))
            return bufs

        albedo, rough, bump = _lazy_pbr(width, height, [1, 1], True, paint)
        return Obj(map=albedo, roughnessMap=rough, bumpMap=bump, bumpScale=0.0020)

    return cached(key, fn)


def createBookCoverTexture(opts=undefined):
    if opts is undefined:
        opts = Obj()
    (title, author, binding, coverStyle, leatherFinish, clothGrain, marblingStyle, baseColor, accentColor,
     palette, showTitle, showBorder, wear, seed, width, height) = fields(
        opts, title="", author="", binding="tooled_leather", coverStyle="auto", leatherFinish="morocco",
        clothGrain="buckram", marblingStyle="dutch_comb", baseColor="#5B2520", accentColor="#C8A55C",
        palette=None, showTitle=False, showBorder=True, wear=0.25, seed=809, width=256, height=384,
    )
    hSeed = u32(hashSeed(seed, 89)) & 0x7fff
    palKey = join(palette, ",") if isinstance(palette, list) else "auto"
    key = f"cover2:{js_text(title)}|{js_text(author)}|{js_text(binding)}|{js_text(coverStyle)}|{js_text(leatherFinish)}|{js_text(clothGrain)}|{js_text(marblingStyle)}|{js_text(baseColor)}|{js_text(accentColor)}|{palKey}|{1 if showTitle else 0}|{1 if showBorder else 0}|{fixed(wear, 2)}|{hSeed}|{js_text(width)}x{js_text(height)}"

    def fn():
        texType = ("marbled_paper" if binding == "marbled_paper" else "aged_vellum" if binding in ("aged_vellum",
            "vellum")
                   else "paper_boards" if binding == "paper_boards"
                   else "bookcloth" if binding in ("bookcloth", "buckram", "modern_cloth") else "tooled_leather")
        baseCraft = createTextileCraftTexture(texType, Obj(
            seed=hSeed, width=width, height=height, leatherFinish=leatherFinish, clothGrain=clothGrain,
            marblingStyle=marblingStyle, color=baseColor, accent=accentColor, palette=palette,
            tile=[1, 1], clampEdge=True, wear=wear,
        ))

        def paint():
            bufs = Obj(
                albedo=np.frombuffer(baseCraft.map.image.data, dtype=np.uint8).reshape(height, width, 4).copy(),
                rough=np.frombuffer(baseCraft.roughnessMap.image.data, dtype=np.uint8).reshape(height, width, 4).copy(),
                bump=np.frombuffer(baseCraft.bumpMap.image.data, dtype=np.uint8).reshape(height, width, 4).copy(),
            )
            u = np.arange(width, dtype=np.float64)[None, :] / width
            v = np.arange(height, dtype=np.float64)[:, None] / height
            if coverStyle == "cambridge_panel":
                inOuter = (u < 0.18) | (u > 0.82) | (v < 0.14) | (v > 0.86)
                inCenter = (u > 0.27) & (u < 0.73) & (v > 0.22) & (v < 0.78)
                band = (~inOuter) & (~inCenter)
                a = bufs.albedo[..., :3].astype(np.float64)
                scaled = np.clip(np.floor(a * np.asarray([0.72, 0.70, 0.68]) + 0.5), 0.0, MAX_SRGB).astype(np.uint8)
                bufs.albedo[..., :3] = np.where(band[..., None], scaled, bufs.albedo[..., :3])
            edge = np.minimum(np.minimum(u, 1.0 - u), np.minimum(v, 1.0 - v))
            edgeRub = _ease_np(0.075, 0.0, edge) * wear
            rubMask = edgeRub > 0.001
            if np.any(rubMask):
                a = bufs.albedo[..., :3].astype(np.float64)
                er = edgeRub[..., None]
                rubbed = np.clip(
                    np.floor(a * (1.0 - er * np.asarray([0.20, 0.22, 0.24])) + np.asarray([12.0, 10.0,
                        8.0]) * er + 0.5),
                    0.0, MAX_SRGB,
                ).astype(np.uint8)
                bufs.albedo[..., :3] = np.where(rubMask[..., None], rubbed, bufs.albedo[..., :3])

            paint_ctx = createCanvasPainter(width, height, bufs)
            accentRGB = hexRGB(accentColor)
            baseRGB = hexRGB(baseColor)
            blindRGB = [baseRGB[0] * 0.50, baseRGB[1] * 0.50, baseRGB[2] * 0.50]

            if coverStyle == "medieval_blind":
                paint_ctx.drawStrokeRect(18, 22, width - 36, height - 44, 4, blindRGB, 0.82, 0.74, 0.24)
                paint_ctx.drawStrokeRect(34, 38, width - 68, height - 76, 3, blindRGB, 0.78, 0.74, 0.24)
                paint_ctx.drawRosette(width * 0.5, height * 0.5, 18, blindRGB, 0.72, 0.74, 0.26)
            elif coverStyle == "cambridge_panel":
                paint_ctx.drawStrokeRect(iround(width * 0.18), iround(height * 0.14), iround(width * 0.64),
                    iround(height * 0.72), 2.5, blindRGB, 0.82, 0.68, 0.26)
                paint_ctx.drawStrokeRect(iround(width * 0.27), iround(height * 0.22), iround(width * 0.46),
                    iround(height * 0.56), 2.5, blindRGB, 0.82, 0.68, 0.26)
            elif coverStyle == "victorian_cloth":
                paint_ctx.drawCornerSprigs(16, 18, width - 32, height - 36, blindRGB, 0.82, 0.72, 0.28)
                paint_ctx.drawStrokeRect(26, 28, width - 52, height - 56, 2, blindRGB, 0.72, 0.72, 0.30)
            elif coverStyle == "dust_jacket":
                bandRGB = hexRGB(accentColor)
                paint_ctx.fillRect(0, iround(height * 0.14), width, iround(height * 0.36), bandRGB, 0.88, 0.62, 0.52)
                paint_ctx.fillRect(24, iround(height * 0.56), width - 48, 3, bandRGB, 0.90, 0.64, 0.52)
            elif truthy(showBorder) and texType not in ("marbled_paper", "paper_boards") and coverStyle != "plain":
                isGilt = coverStyle == "gilt_frame" or (coverStyle == "auto" and binding == "tooled_leather")
                ruleRGB = [68, 54, 40] if binding == "aged_vellum" else accentRGB if isGilt else blindRGB
                ruleRough = 0.28 if isGilt else 0.72
                paint_ctx.drawStrokeRect(16, 18, width - 32, height - 36, 2.5, ruleRGB, 0.78, ruleRough, 0.34)
                paint_ctx.drawStrokeRect(24, 26, width - 48, height - 52, 1.5, ruleRGB, 0.60, ruleRough, 0.38)
                if isGilt:
                    paint_ctx.drawCornerSprigs(24, 26, width - 48, height - 52, accentRGB, 0.76, 0.28, 0.34)

            if truthy(showTitle) and truthy(title):
                lines = wrapTitleLines(title, 12, 3)
                isModern = binding == "modern_cloth" or coverStyle in ("modern_graphic", "dust_jacket")
                inkRGB = [28, 24, 21] if coverStyle == "dust_jacket" else [48, 36,
                    26] if binding == "aged_vellum" else accentRGB
                inkRough = 0.68 if isModern else 0.28
                if isModern and coverStyle != "dust_jacket":
                    paint_ctx.fillRect(28, iround(height * 0.21), width - 56, 3, inkRGB, 0.9, inkRough, 0.45)
                    paint_ctx.fillRect(28, iround(height * 0.46), width - 56, 3, inkRGB, 0.9, inkRough, 0.45)
                lineH = 26
                startY = iround(height * 0.32) - ((len(lines) - 1) * lineH) * 0.5
                for i, ln in enumerate(lines):
                    paint_ctx.drawText(ln, width * 0.5, startY + i * lineH, Obj(
                        scaleX=2.0, scaleY=2.2, color=inkRGB, alpha=0.94, rough01=inkRough, bump01=0.36,
                        letterSpacing=1.5, seed=hSeed + i * 29, wear=wear * 0.5,
                    ))
                if truthy(author):
                    paint_ctx.drawText(js_text(author)[:16], width * 0.5, iround(height * 0.76), Obj(
                        scaleX=1.35, scaleY=1.5, color=accentRGB if coverStyle == "dust_jacket" else inkRGB,
                        alpha=0.84, rough01=inkRough, bump01=0.40, letterSpacing=1.5, seed=hSeed + 173, wear=wear * 0.5,
                    ))
            return bufs

        albedo, rough, bump = _lazy_pbr(width, height, [1, 1], True, paint)
        return Obj(
            map=albedo, roughnessMap=rough, bumpMap=bump,
            bumpScale=baseCraft.bumpScale, registry=baseCraft.registry,
        )

    return cached(key, fn)
