# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/stones.js. Do not edit.
"""NEngine Paving Stones

A register of what streets are paved with. Each stone has its tones, how much single stones differ, its grain, and the
years and places it belongs to, so that a scene does not mend a street of 1890 with concrete blocks.
"""
import math
from ...js import (Obj, RangeError, Regex, at, default, fields, filter_with, freeze_data, has_own, includes, is_finite,
    join, keys, length, merge, nil, number, text, undefined)
from .raster import (rgb, mix, noise, fbm, clamp01)

# Sources for periods. `assumed` marks a working assumption.
STONE_SOURCES = freeze_data(Obj(VLIST="van der Vlist, A. A., The development of concrete paving blocks in The Netherlands, https://www.sept.org/techpapers/72.pdf (rectangular block 1951, interlocking block 1952)",
    IRELAND2015="Department of Arts, Heritage and the Gaeltacht (2015), Paving: The Conservation of Historic Ground Surfaces (sizes of setts, kerbs and gutters)",
    ASSUMED="working assumption"))

GROUPS = freeze_data(["natural", "fired", "cast"])
def row(label=undefined, group=undefined, tones=undefined, vary=undefined, speck=undefined, grain=undefined,
        era=undefined, basis=undefined, more=undefined):
    if more is undefined:
        more = Obj()
    return merge(Obj(label=label, group=group, tones=tones, vary=vary, speck=speck, grain=grain, era=era, places=None,
        basis=basis, figure=None), more)
ALWAYS = [-3000, None]

# tones to pick from; vary: how much single stones differ; speck: contrast of the grain; grain: its height in metres
stones = Obj(granite=row("grey granite", "natural", ["#A6A396", "#9B998E", "#B0AA99", "#8F8F88", "#A89F8C"], 15, 17,
    0.0007, ALWAYS, "ASSUMED"), warmGranite=row("yellow-grey granite", "natural", ["#B3AC9A", "#A9A496", "#BDB4A0",
    "#A29C8D", "#B5A890"], 13, 15, 0.0007, ALWAYS, "ASSUMED"), pinkGranite=row("pink granite", "natural", ["#B78F82",
    "#A98074", "#C09A8A"], 9, 14, 0.0006, ALWAYS, "ASSUMED"), basalt=row("basalt", "natural", ["#6D6F70", "#646667",
    "#77787A", "#5C5F62", "#706C68"], 13, 9, 0.0006, ALWAYS, "ASSUMED"), darkBasalt=row("dark basalt", "natural",
    ["#52555A", "#4A4D51", "#5C5D5F"], 9, 8, 0.0006, ALWAYS, "ASSUMED"), diorite=row("green-grey diorite", "natural",
    ["#6E766E", "#646C65", "#7A8078", "#5E6560"], 10, 12, 0.0006, ALWAYS, "IRELAND2015"),
    limestone=row("white limestone", "natural", ["#E1DDD0", "#D7D2C4", "#E8E4D8"], 7, 5, 0.0004, ALWAYS, "ASSUMED"),
    sandstone=row("sandstone", "natural", ["#B59B76", "#AA8F6B", "#BFA784", "#A08A6C"], 11, 7, 0.0005, ALWAYS,
    "ASSUMED"), slate=row("slate", "natural", ["#4F565C", "#474D53", "#5A6066"], 8, 5, 0.0004, ALWAYS, "ASSUMED"),
    marble=row("marble offcuts", "natural", ["#D9D4C8", "#CFCBC1", "#DDD6C6", "#C3C2BD"], 7, 3, 0.0002, ALWAYS,
    "ASSUMED", Obj(figure="vein")), brick=row("paving brick", "fired", ["#84594C", "#7A5047", "#8E6353", "#735049",
    "#96705D"], 12, 8, 0.0006, ALWAYS, "ASSUMED"), cementTile=row("leftover cement tiles", "cast", ["#CFC5AF",
    "#96594A", "#C2BEB2", "#647680"], 5, 3, 0.0002, [1860, None], "ASSUMED", Obj(figure="tile")),
    concrete=row("concrete", "cast", ["#A29D90"], 5, 9, 0.0005, [1880, None], "ASSUMED"),
    greyBlock=row("grey concrete block", "cast", ["#8B8982", "#83817B", "#949188"], 9, 9, 0.0005, [1951, None],
    "VLIST"), ochreBlock=row("ochre concrete block", "cast", ["#A99A72", "#A0916A", "#B2A37C"], 9, 9, 0.0005, [1951,
    None], "VLIST"), darkBlock=row("dark concrete block", "cast", ["#5B5A59", "#646260", "#535354"], 7, 8, 0.0005,
    [1951, None], "VLIST"), redBlock=row("red concrete block", "cast", ["#8A5042", "#80493D", "#935948"], 10, 8, 0.0005,
    [1951, None], "VLIST"), redSlab=row("red concrete slab", "cast", ["#98604F", "#8F584A", "#A06A58"], 9, 7, 0.0004,
    [1950, None], "IRELAND2015"))

def isYear(v):
    return is_finite(v)
HEX = Regex("^#[0-9a-f]{6}$", "i")

def checked(key, spec=undefined):
    def bad(what):
        raise RangeError(f"registerStone: \"{text(key)}\" {text(what)}")
    if not spec or not includes(GROUPS, spec.group):
        bad(f"needs a group ({join(GROUPS, ", ")})")
    if not isinstance(spec.tones, list) or not length(spec.tones) or not all(HEX.test(t) for t in spec.tones):
        bad("needs tones as #rrggbb")
    if not isinstance(spec.era, list) or length(spec.era) != 2 or not isYear(spec.era[0]) or not (at(spec.era,
            1) is None or isYear(spec.era[1]) and spec.era[1] > spec.era[0]):
        bad("needs era: [first year, last year or null]")
    if not (spec.places is None or isinstance(spec.places, list) and length(spec.places) and all(isinstance(p,
            str) for p in spec.places)):
        bad("needs places: a list of names, or null for everywhere")
    if not default(spec.figure, None) in (None, "vein", "tile",):
        bad("has an unknown figure")
    return merge(Obj(label=key, vary=10, speck=9, grain=0.0005, figure=None, basis="ASSUMED"), spec)

def registerStone(key, spec):
    """Adds a stone: `{ label, group: 'natural' | 'fired' | 'cast', tones, vary, speck, grain, figure, era: [from, to], places, basis }`.
    `places` names the regions or towns it was used in; scenes pass the same names as `place`.
    """
    if has_own(stones, key):
        raise RangeError(f"registerStone: \"{text(key)}\" exists already")
    stones[key] = checked(key, spec)
    return key

def stoneSpec(key):
    if not has_own(stones, key):
        raise RangeError(f"stoneSpec: unknown stone \"{text(key)}\" (expected {join(keys(stones), ", ")})")
    return stones[key]

def stoneBelongs(key, opts=undefined):
    """Whether a stone was in use in a year and at a place; without either, that side is not asked."""
    year, place = fields(opts, year=None, place=None)
    s = stoneSpec(key)
    inTime = year is None or number(year) >= s.era[0] and (at(s.era, 1) is None or number(year) <= s.era[1])
    return Obj(inTime=inTime, inPlace=place is None or s.places is None or includes(s.places, place))

def stoneKeys(opts=undefined):
    """Keys of the stones that fit a year, a place and a group."""
    year, place, group = fields(opts, year=None, place=None, group=None)
    def fn(k):
        src = stoneBelongs(k, Obj(year=year, place=place))
        inTime, inPlace = src.inTime, src.inPlace
        return inTime and inPlace and (group is None or stones[k].group == group)
    return filter_with(keys(stones), fn)

def stoneTint(q, x, z, vary=undefined):
    """Colour of a stone at a point. `q` is one stone: its `kind`, its middle `x`, `z` and two numbers from 0 to 1 of its own,
    `h1` and `h2`. `vary` scales how much it differs from its neighbours.
    """
    if vary is undefined:
        vary = 1
    s = stoneSpec(q.kind)
    if nil(s.rgb):
        s.rgb = [rgb(v) for v in s.tones]
    t = at(s.rgb, min(length(s.rgb) - 1, math.floor(q.h1 * length(s.rgb))))
    g = (noise(x * 150, z * 150, 3) - 0.5) * s.speck + (noise(x * 55, z * 55, 5) - 0.5) * s.speck * 0.6 + (q.h2
        - 0.5) * 2 * s.vary * vary
    r, h, b = t[0] + g, t[1] + g, t[2] + g * 0.95
    if s.figure == "vein":
        a = 1.2 + q.h2 * 4
        w = abs(math.sin((x * math.cos(a) + z * math.sin(a)) * 17 + 3 * fbm(x * 9, z * 9, 7) + q.h1 * 9))
        d = 30 * clamp01(1 - w / 0.17)
        r, h, b = r - d, h - d, b - d * 0.85
    if s.figure == "tile":
        # plain, speckled or with a drawn pattern
        u, v = abs(x - q.x) / 0.1, abs(z - q.z) / 0.1
        k = math.floor(q.h2 * 3)
        if k == 1 and noise(x * 95, z * 95, 9) > 0.7:
            r, h, b = r - 46, h - 50, b - 50
        if k == 2 and (abs(math.hypot(u, v) - 0.62) < 0.13 or abs(math.hypot(1 - u,
                1 - v) - 0.34) < 0.1 or u + v < 0.24):
            r, h, b = mix(r, 92, 0.75), mix(h, 70, 0.75), mix(b, 62, 0.75)
    return [r, h, b]

