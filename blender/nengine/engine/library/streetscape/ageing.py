# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/ageing.js. Do not edit.
import math
from ...js import Obj, RangeError, div, fields, freeze_data, has_own, join, keys, text, undefined

def row(bleach=undefined, flake=undefined, dirt=undefined, rust=undefined, note=undefined, *_):
    """NEngine Sign and Paint Ageing

    How a finish wears as a function of years, sun, rain and salt. Rates are working assumptions: each
    finish lists the years after which an exposed face looks clearly bleached, flaked, dirty or rusty.
    `evalAgeing` returns fractions that rise from 0 towards 1.
    """
    return freeze_data(Obj(bleach=bleach, flake=flake, dirt=dirt, rust=rust, basis="assumed", note=note))

# Years to a clearly visible effect in full sun and rain; `Infinity` where a finish does not wear that way.
FINISHES = freeze_data(Obj(oil_paint_tin=row(14, 11, 12, 13,
    "signwriter's oil paint on sheet iron: lifts from the edges, rusts under the nails"), oil_paint_timber=row(16, 12,
    14, math.inf, "oil paint on boards: checks and flakes along the grain"), bare_timber=row(9, math.inf, 12, math.inf,
    "silvers in a few summers"), enamel=row(140, 60, 18, 45, "vitreous enamel: colour holds, chips rust"),
    cast_metal=row(math.inf, math.inf, 16, 30, "letters keep their shape, dirt runs below them"), acrylic=row(9,
    math.inf, 8, 30, "back-lit acrylic yellows and dulls"), vinyl_print=row(4, 14, 6, 18,
    "solvent print on vinyl: reds go first"), cut_vinyl=row(8, 9, 6, math.inf,
    "cut film shrinks and lifts at its ends"), gilding=row(80, 40, 20, math.inf, "gold leaf on glass or timber"),
    limewash=row(10, 5, 8, math.inf, "distemper or limewash on masonry: rubs away"), masonry_paint=row(22, 16, 14,
    math.inf, "oil paint on brick or render"), glazed_tile=row(math.inf, 90, 15, math.inf, "glaze holds, edges chip"),
    carved_stone=row(math.inf, 160, 22, math.inf, "arrises soften, dirt fills the cuts"), paper=row(0.5, 0.8, 0.7,
    math.inf, "weeks, not years")))

def reach(years, half=undefined, *_):
    return 0 if half == math.inf else 1 - math.exp(div(-math.log(2) * years, half))

def evalAgeing(finish, opts=undefined):
    """finish: key of `FINISHES`. years since it was made or last repainted. sun, rain, salt: exposure, 0
    sheltered, 1 open street, up to 2 on a sea front. Returns `{ age, bleach, flake, dirt, rust, rain }`.
    """
    years, sun, rain, salt = fields(opts, years=10, sun=1, rain=1, salt=0)
    f = FINISHES[finish] if has_own(FINISHES, finish) else None
    if not f:
        raise RangeError(f"evalAgeing: unknown finish \"{text(finish)}\" (expected {join(keys(FINISHES), ", ")})")
    for k, v, hi in [["years", years, 5000], ["sun", sun, 2], ["rain", rain, 2], ["salt", salt, 2]]:
        if not (v >= 0 and v <= hi):
            raise RangeError(f"evalAgeing: {text(k)} must lie within 0 and {text(hi)} (got {text(v)})")
    bleach = reach(years * sun, f.bleach)
    flake = reach(years * (0.25 + 0.45 * rain + 0.3 * sun), f.flake)
    dirt = reach(years * (0.3 + 0.7 * rain), f.dirt)
    rust = reach(years * (0.15 + 0.85 * rain) * (1 + salt), f.rust)
    return Obj(age=max(0.6 * bleach, flake, 0.7 * dirt, 0.8 * rust), bleach=bleach, flake=flake, dirt=dirt, rust=rust,
        rain=0.6 * dirt * min(1, rain))

