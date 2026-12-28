# SPDX-License-Identifier: MIT
# Translated from src/library/arch/parts.js. Do not edit.
"""Shared plumbing of the architectural parts: stock materials, the part builder that names and
tags meshes, setting stamps, and option checks.
"""
from ...js import (Obj, RangeError, at, entries, for_each, freeze_data, get, has_own, is_finite, is_number, is_object,
    join, keys, length, merge, replace, text, truthy, undefined)
from ..common import uid, seat, expose
from .geometry import emit
from .variants import ARCH_KIT_VARIANTS

# ── Materials and part plumbing ──────────────────────────────────────────────
# Plain tones that lean on the theme: form and light carry the material, not a texture.
def tone(name=undefined, color=undefined, lean=undefined, roughness=undefined, metalness=0):
    return lambda K=undefined, *_: K.mat(K.blend(color, K.palette.ash, lean), roughness, metalness, Obj(name=name))
STOCK = Obj(statuary=tone("statuary", "#DAD4C8", 0.16, 0.5), limestone=tone("limestone", "#C2B8A4", 0.2, 0.84),
    travertine=tone("travertine", "#C9AE88", 0.2, 0.74), sandstone=tone("sandstone", "#B38C62", 0.18, 0.9),
    concrete=tone("concrete", "#96938D", 0.12, 0.88), terrazzoPale=tone("terrazzoPale", "#A8A298", 0.15, 0.4),
    brickPlain=tone("brickPlain", "#8A5340", 0.12, 0.88), mudBrick=tone("mudBrick", "#A08563", 0.2, 0.95),
    limewash=tone("limewash", "#D9D0BF", 0.12, 0.93), earthPlaster=tone("earthPlaster", "#A99B80", 0.15, 0.95),
    earthenware=tone("earthenware", "#A2654A", 0.12, 0.86), greyTile=tone("greyTile", "#666A6C", 0.1, 0.78),
    iron=tone("iron", "#5B6461", 0.08, 0.5, 0.35), tatami=tone("tatami", "#ADA688", 0.14, 0.9),
    tatamiTurned=tone("tatamiTurned", "#A0997A", 0.14, 0.9), earth=tone("earth", "#86705A", 0.2, 0.97),
    cypress=lambda K=undefined, *_: K.m.pine and K.mapped(K.tex.pine, 0.62, 0.02, Obj(name="cypress", color="#D9D3C8")),
    darkTimber=lambda K=undefined, *_: K.m.walnut)

def archMaterial(K, name):
    """Atelier material for a stock name, an `K.m` name, or a material passed straight through."""
    if name and is_object(name):
        return name
    if has_own(STOCK, name):
        return STOCK[name](K)
    if at(K.m, name):
        return K.m[name]
    raise RangeError(f"archMaterial: unknown material \"{text(name)}\"")

def begin(K=undefined, parent=undefined, prefix=undefined, opts=undefined, *_):
    name = uid(prefix, opts.name)
    g = seat(K.anchor(parent, name), opts)
    records = []
    def add(material=undefined, soup=undefined, label=undefined, o=undefined, *_):
        if o is undefined:
            o = Obj()
        return emit(K, g, archMaterial(K, material), soup, merge(Obj(name=f"{text(name)}.{text(label)}"), o))
    def each(material, soups=undefined, label=undefined, o=undefined, *_):
        if o is undefined:
            o = Obj()
        return for_each(soups, lambda s: emit(K, g, archMaterial(K, material), s,
            merge(Obj(name=f"{text(name)}.{text(label)}"), o)))
    def record(r, *_):
        records.append(r)
    return Obj(g=g, name=name, records=records, add=add, each=each, record=record)

def settingOf(variant):
    """Years, culture and style of a variant row, as stamped on every part."""
    row = at(ARCH_KIT_VARIANTS, variant)
    if not row:
        raise RangeError(f"settingOf: unknown variant \"{text(variant)}\"")
    return freeze_data(Obj(eraStart=row.eraStart, eraEnd=row.eraEnd, culture=row.culture, style=row.style))

def finish(p=undefined, variant=undefined, info=undefined, anchors=undefined, api=undefined):
    if info is undefined:
        info = Obj()
    if anchors is undefined:
        anchors = Obj()
    if api is undefined:
        api = Obj()
    if length(p.records):
        p.g.userData.arch = p.records
    return expose(p.g, api, anchors, merge(info, variant=variant, setting=settingOf(variant)))

def oneOf(table, key, fn=undefined, what=undefined, *_):
    if not has_own(table, key):
        raise RangeError(f"{text(fn)}: unknown {text(what)} \"{text(key)}\" (expected one of: {join(keys(table), ", ")})")
    return table[key]

def positive(fn, dims, *_):
    for k, v in entries(dims):
        if not (is_number(v) and is_finite(v) and v > 0):
            raise RangeError(f"{text(fn)}: {text(k)} must be positive metres (got {text(v)})")

def seen(section, fn):
    if section != "full" and section != "stage":
        raise RangeError(f"{text(fn)}: section must be 'full' or 'stage'")
    return section == "stage"

# Repeats a built part without rebuilding its geometry.
def repeat(K, source=undefined, parent=undefined, name=undefined, x=undefined, z=undefined, yaw=0):
    g = K.anchor(parent, name, x, 0, z)
    g.rotation.y = yaw
    for o in source.children:
        if not get(o, "isMesh"):
            continue
        m = K.solid(K.mesh(g, o.geometry, o.material, o.position.x, o.position.y, o.position.z))
        m.name = replace(o.name, source.name, name)
    if truthy(source.userData.arch):
        g.userData.arch = source.userData.arch
    return g

