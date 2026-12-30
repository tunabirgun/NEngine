# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/lettering.js. Do not edit.
"""NEngine Outline Lettering

Fourteen faces with the letters of Latin-1 and Latin Extended-A in present use, plus the Romanian
comma-below letters, stored as outlines. Digraphs, long s, kra and capital sharp s are left out.
`registerFace` adds a script or a hand. Sizes are metres; `cap` is the height of a capital. Fonts
and licences: see `faces/SOURCES.md`.
"""
import math
from ...js import (Map, Obj, RangeError, Regex, Set, at, char_code, default, div, fields, flat, freeze_data, get,
    has_own, includes, join, keys, match_all, merge, number, omit, push, replace, split, take, text as js_text,
    to_string, truthy, undefined)
from .faces.blackletter import default_export as blackletter
from .faces.casual import default_export as casual
from .faces.condensed import default_export as condensed
from .faces.fatserif import default_export as fatserif
from .faces.geometric import default_export as geometric
from .faces.grotesque import default_export as grotesque
from .faces.hand import default_export as hand
from .faces.italic import default_export as italic
from .faces.plate import default_export as plate
from .faces.roman import default_export as roman
from .faces.script import default_export as script
from .faces.slab import default_export as slab
from .faces.slabnarrow import default_export as slabnarrow
from .faces.stencil import default_export as stencil
from .raster import stream, area

faces = Obj(blackletter=blackletter, casual=casual, condensed=condensed, fatserif=fatserif, geometric=geometric,
    grotesque=grotesque, hand=hand, italic=italic, plate=plate, roman=roman, script=script, slab=slab,
    slabnarrow=slabnarrow, stencil=stencil)
FACE_KEYS = freeze_data(keys(faces))

def registerFace(key, face):
    """Adds a face: `{ label, cap, x, parts, glyphs, kern }` as written by `scripts/extract_faces.py`.
    Built-in faces cannot be replaced.
    """
    if has_own(faces, key):
        raise RangeError(f"registerFace: \"{js_text(key)}\" exists already")
    if not get(face, "cap") > 0 or not isinstance(face.parts, list) or not truthy(face.glyphs):
        raise RangeError(f"registerFace: \"{js_text(key)}\" needs cap, parts and glyphs")
    faces[key] = merge(Obj(x=face.cap * 0.7, kern=Obj(), label=key), face)
    return key

def faceOf(key):
    if not has_own(faces, key):
        raise RangeError(f"lettering: unknown face \"{js_text(key)}\" (expected {join(keys(faces), ", ")})")
    return faces[key]

def missingGlyphs(key, text):
    """Characters of `text` that a face cannot set."""
    return [c for c in [*Set(text)] if not has_own(faceOf(key).glyphs, c)]

DOTTED = Set(["tr", "az", "crh", "tt", "kk"])

def lang(locale):
    return split(js_text(locale or "").lower(), "-")[0]

def upper(s, locale):
    """Case by language, without relying on the host's locale data: i pairs with İ and ı with I in Turkic languages."""
    return (replace(replace(s, Regex("i", "g"), "İ"), Regex("ı", "g"), "I") if DOTTED.has(lang(locale)) else s).upper()

def lower(s, locale=undefined):
    return (replace(replace(s, Regex("İ", "g"), "i"), Regex("I", "g"), "ı") if DOTTED.has(lang(locale)) else s).lower()

cache = Map()

def partOutline(face, i):
    key = f"{js_text(face)}/{js_text(i)}"
    c = cache.get(key)
    if truthy(c):
        return c
    c = []
    x = 0
    y = 0
    for m in match_all(faces[face].parts[i], Regex("([MLQC])([^MLQC]+)", "g")):
        p = [number(v) for v in split(m[2], " ")]
        if at(m, 1) == "M" or at(m, 1) == "L":
            push(c, [p[0], p[1]])
        elif at(m, 1) == "Q":
            for k in range(1, 4 + 1):
                t = div(k, 4)
                s = 1 - t
                push(c, [s * s * x + 2 * s * t * p[0] + t * t * p[2], s * s * y + 2 * s * t * p[1] + t * t * p[3]])
        else:
            for k in range(1, 6 + 1):
                t = div(k, 6)
                s = 1 - t
                push(c, [s ** 3 * x + 3 * s * s * t * p[0] + 3 * s * t * t * p[2] + t ** 3 * p[4],
                    s ** 3 * y + 3 * s * s * t * p[1] + 3 * s * t * t * p[3] + t ** 3 * p[5]])
        x = p[len(p) - 2]
        y = p[len(p) - 1]
    cache.set(key, c)
    return c

def outline(key, ch=undefined):
    g = at(faceOf(key).glyphs, ch)
    if not truthy(g):
        raise RangeError(f"lettering: face \"{js_text(key)}\" has no \"{js_text(ch)}\" (U+{to_string(char_code(ch, 0), 16).upper().rjust(4, "0")})")
    return [g[0], [c for c in [[[p + x, q + y] for p, q, *_ in partOutline(key, i)] for i, x, y,
        *_ in g[1]] if abs(area(c)) > 1]]

def setText(face, text, opts=undefined):
    """Sets one line. Returns { width, cap, glyphs: [{ ch, contours, x }], contours } with the baseline at v = 0 and u from 0.
    wobble: 0..1 unevenness of a hand; skip: indexes of letters left out; arch: rise of an arched baseline in metres.
    """
    cap, tracking, squeeze, slant, wobble, arch, skip, seed = fields(opts, cap=0.1, tracking=0, squeeze=1, slant=0,
        wobble=0, arch=0, skip=[], seed=1)
    F = faceOf(face)
    s = div(cap, F.cap)
    r = stream(seed)
    chars = [*text]
    glyphs = []
    pen = 0
    for i, ch in enumerate(chars):
        adv, contours = take(outline(face, ch), 2)
        dy = wobble * r.range(-0.07, 0.07) * cap
        turn = wobble * r.range(-0.07, 0.07)
        size = 1 + wobble * r.range(-0.08, 0.08)
        cos = math.cos(turn) * s * size
        sin = math.sin(turn) * s * size
        if len(contours) and not includes(skip, i):
            def fn(k):
                def fn_2(item_2):
                    x, y = take(item_2, 2)
                    px = (x + slant * y) * squeeze
                    return [pen + px * cos + y * sin, dy - y * cos + px * sin]
                return [fn_2(v) for v in k]
            glyphs.append(Obj(ch=ch, index=i, x=pen, contours=[fn(v) for v in contours]))
        k = default(at(F.kern, ch + default(at(chars, i + 1), "")), 0)
        pen += (adv + k) * s * squeeze + tracking * cap
    width = pen - tracking * cap
    if arch:
        for g in glyphs:
            for k in g.contours:
                for p in k:
                    p[1] -= arch * (1 - (div(2 * p[0], width) - 1) ** 2)
    return Obj(width=width, cap=cap, glyphs=glyphs, contours=flat([g.contours for g in glyphs]))

def fitText(face, text, width, opts=undefined):
    """Largest cap height up to `cap` at which the line fits `width`; condenses by at most `limit` first, as a sign painter does."""
    opts = default(opts, Obj())
    cap = opts.cap
    if cap is undefined:
        cap = 0.1
    limit = opts.limit
    if limit is undefined:
        limit = 0.82
    o = omit(opts, "cap", "limit")
    w = setText(face, text, merge(o, cap=cap)).width
    if w <= width:
        return setText(face, text, merge(o, cap=cap))
    squeeze = max(limit, div(width, w))
    return setText(face, text, merge(o, cap=cap * min(1, div(width, w * squeeze)), squeeze=squeeze))

