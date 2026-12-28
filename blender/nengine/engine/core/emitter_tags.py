# SPDX-License-Identifier: MIT
# Translated from src/core/emitter_tags.js. Do not edit.
"""NEngine Emitter Contract

Any object declares the light it gives off with one plain descriptor per source in
`object.userData.emitters`. Objects never own `THREE.Light` instances; `createEmitterPool`
turns the descriptors found in a scene into the rig's fixed light slots.

Descriptor fields (built by `tagEmitter`, readable without importing this module):

  id        string    unique in the scene; defaults to the object's name; breaks slot ties
  source    string    key of `LIGHT_SOURCES`
  anchor    Object3D  emitter frame; its origin is the photometric centre
  axis      [x, y, z] emission direction in the anchor frame, default +Z; used by flat,
                      tube, and beam emitters
  lumens    number    total flux at level 1, all `count` elements together
  count     integer   identical luminous elements pooled here; flicker falls as 1/sqrt(n)
  shape     string    one of `EMITTER_SHAPES`
  size      [w, h]    luminous size of one element in metres
  kelvin    number|null   colour temperature override; null uses the source's value
  duv       number|null   green (+) or magenta (-) offset override
  color     string|[r, g, b]|null   explicit light colour; overrides kelvin and duv
  gel       string|string[]|null   filter ids from `GELS`
  beam      { angle, penumbra }|null   half angle in radians; null radiates freely
  flicker   { class, diameter, draught, seed, ... }   see `evalFlicker`
  state     { on: boolean, level: number }   mutable; level 0..2 scales flux
  priority  number    higher claims a slot first
  group     string|null   emitters sharing a group always merge into one light
  shadow    boolean|null  true asks for a shadow-casting slot, false refuses one
  look      { color, intensity, distance, decay }|null   authored house-look light
  years     [from, to]|null   era override when a scene means the anachronism
  drive     function|null   (flickerState, level, glow) => void; moves the flame and
                      lights the luminous mesh. `glow` is null in look mode, else
                      `{ color, radiance }` in engine units

Frame order: set `state` and call `pool.update(t)` inside a world's `update`, then
`pool.evaluate(t)` inside `lighting`. Both are pure functions of `t` and current state.
"""
import math
from ..js import (Obj, RangeError, Set, at, default, define_property, div, every, freeze_data, get, includes, is_finite,
    is_integer, is_object, join, keys, length, merge, message as js_message, nil, own_property, rem, same, sort, text,
    truthy, undefined, with_accessors)
from .math import hashSeed
from .light_sources import resolveLightSource
from .photometry import EMITTER_SHAPES, emitterArea, emitterSolidAngle, lumensToNits

EMITTER_FIELDS = freeze_data(["id", "source", "anchor", "axis", "lumens", "count", "shape", "size", "kelvin", "duv",
    "color", "gel", "beam", "flicker", "state", "priority", "group", "shadow", "look", "years", "drive"])

def check(ok, fn=undefined, message=undefined):
    if not ok:
        raise RangeError(f"{text(fn)}: {text(message)}")

def validateEmitter(e):
    """Validates one descriptor and returns the list of problems (empty when valid)."""
    issues = []
    def need(ok, field, message=undefined):
        if not ok:
            issues.append(Obj(field=field, message=message))
    if not e or not is_object(e):
        return [Obj(field="emitter", message="must be an object")]
    need(isinstance(get(e, "id"), str) and length(get(e, "id")) > 0, "id", "must be a non-empty string")
    src = None
    try:
        src = resolveLightSource(get(e, "source"))
    except Exception as err:
        issues.append(Obj(field="source", message=js_message(err)))
    need(not src or src.lumens is not None, "source",
        f"\"{text(get(e, "source"))}\" is a sky source; light it with evalDaylight")
    need(get(get(e, "anchor"), "isObject3D") is True, "anchor", "must be an Object3D")
    need(isinstance(get(e, "axis"), list) and length(get(e, "axis")) == 3 and every(get(e, "axis"),
        is_finite) and math.hypot(*get(e, "axis")) > 1e-6, "axis", "must be a non-zero vector")
    need(is_finite(get(e, "lumens")) and get(e, "lumens") >= 0, "lumens", "must be a finite number >= 0")
    need(is_integer(get(e, "count")) and get(e, "count") >= 1, "count", "must be an integer >= 1")
    need(includes(EMITTER_SHAPES, get(e, "shape")), "shape", f"must be one of {join(EMITTER_SHAPES, ", ")}")
    need(isinstance(get(e, "size"), list) and length(get(e, "size")) == 2 and all(is_finite(v) and v > 0 for v in get(e,
        "size")), "size", "must be two positive metres")
    need(nil(get(e, "kelvin")) or is_finite(get(e, "kelvin")) and get(e, "kelvin") >= 1000 and get(e,
        "kelvin") <= 25000, "kelvin", "must be null or within [1000, 25000]")
    need(nil(get(e, "duv")) or is_finite(get(e, "duv")) and abs(get(e, "duv")) <= 0.05, "duv",
        "must be null or within [-0.05, 0.05]")
    need(nil(get(e, "beam")) or get(e, "beam").angle > 0.02 and get(e, "beam").angle <= 1.45, "beam",
        "angle must be within (0.02, 1.45] radians")
    need(get(e, "state") and isinstance(get(e, "state").on, bool) and is_finite(get(e, "state").level) and get(e,
        "state").level >= 0 and get(e, "state").level <= 2, "state", "needs boolean on and level in [0, 2]")
    need(is_finite(get(e, "priority")), "priority", "must be finite")
    need(nil(get(e, "look")) or is_finite(get(e, "look").intensity) and get(e, "look").intensity >= 0, "look",
        "intensity must be >= 0")
    need(nil(get(e, "years")) or isinstance(get(e, "years"), list) and length(get(e, "years")) == 2, "years",
        "must be null or [from, to]")
    need(nil(get(e, "drive")) or callable(get(e, "drive")), "drive", "must be null or a function")
    return issues

def tagEmitter(object_, spec):
    """Declares a light source on `object` and returns the live descriptor. Only `source` and
    `anchor` are required; everything else defaults from the source library.
    """
    fn = "tagEmitter"
    check(get(object_, "isObject3D"), fn, "object must be an Object3D")
    check(spec and is_object(spec), fn, "spec must be an object")
    for key in keys(spec):
        check(includes(EMITTER_FIELDS, key), fn,
            f"unknown field \"{text(key)}\" (expected {join(EMITTER_FIELDS, ", ")})")
    src = resolveLightSource(spec.source)
    list_ = object_.userData.emitters if truthy(object_.userData.emitters) else []
    base = object_.name if truthy(object_.name) else f"emitter.{text(spec.source)}"
    id = (f"{text(base)}.{len(list_)}" if len(list_) else base) if nil(spec.id) else spec.id
    emitter = Obj(id=id, source=spec.source, anchor=default(spec.anchor, object_), axis=[spec.axis[0], spec.axis[1],
        spec.axis[2]] if truthy(spec.axis) else [0, 0, 1], lumens=(src.lumens.value * default(spec.count,
        1) if src.lumens else 0) if nil(spec.lumens) else spec.lumens, count=default(spec.count, 1),
        shape=src.shape if nil(spec.shape) else spec.shape, size=[spec.size[0], spec.size[1]] if truthy(spec.size)
        else [src.size[0], src.size[1]], kelvin=None, duv=default(spec.duv, None), color=None, gel=default(spec.gel,
        None), beam=Obj(angle=spec.beam.angle, penumbra=default(spec.beam.penumbra, 0.6)) if spec.beam else None,
        flicker=merge(src.flicker, spec.flicker if truthy(spec.flicker) else Obj(), flames=default(spec.count, 1),
        seed=rem(hashSeed(id), 65521) if nil(got := get(spec.flicker, "seed")) else got), state=Obj(on=True,
        level=1) if nil(spec.state) else spec.state, priority=default(spec.priority, 0), group=default(spec.group,
        None), shadow=default(spec.shadow, None), look=(merge(Obj(decay=2, distance=0),
        spec.look) if spec.look.decay is undefined else spec.look) if truthy(spec.look) else None,
        years=default(spec.years, None), drive=default(spec.drive, None))
    # Accessor-valued fields let a dimmable or tunable fixture keep its descriptor live.
    for key in ["kelvin", "color"]:
        desc = own_property(spec, key)
        if get(desc, "get"):
            define_property(emitter, key, Obj(get=desc.get, enumerable=True, configurable=True))
        else:
            emitter[key] = default(at(spec, key), None)
    issues = validateEmitter(emitter)
    check(len(issues) == 0, fn, f"{text(id)}: {"; ".join([f"{text(i.field)} {text(i.message)}" for i in issues])}")
    check(not any(same(e.id, id) for e in list_), fn, f"duplicate emitter id \"{text(id)}\" on one object")
    list_.append(emitter)
    object_.userData.emitters = list_
    return emitter

def createEmitterState(apply=undefined, level=1):
    """State whose changes also reach the object: `apply(level)` runs on every change with the
    effective level (zero when off). `set(level)` updates silently, for setters that have
    already changed the mesh themselves.
    """
    if apply is undefined:
        apply = None
    on = True
    amount = level
    def push(*_):
        return undefined if nil(apply) else apply(amount if on else 0)
    def on_2(*_):
        return on
    def set_on(v=undefined, *_):
        nonlocal on
        on = bool(v)
        push()
    def level_2(*_):
        return amount
    def set_level(v=undefined, *_):
        nonlocal amount
        amount = v
        push()
    def set_(v=undefined, *_):
        nonlocal amount
        amount = min(2, max(0, v))
    return with_accessors(Obj(on=undefined, level=undefined, set=set_), on=on_2, set_on=set_on, level=level_2,
        set_level=set_level)

def createEmissiveControl(*meshes):
    """Dims and re-lights meshes that share a catalog material. Materials are copied on the first
    real change, so untouched props keep the shared material and its exact look.

      dim(level)                        scales the authored emissive strength
      drive(flickerState, level, glow)  emitter `drive` hook; does nothing in look mode
    """
    meshes = list(meshes)
    base = None
    def own(*_):
        nonlocal base
        if truthy(base):
            return
        def fn(m):
            m.material = m.material.clone()
            return m.material.emissiveIntensity
        base = [fn(v) for v in meshes]
    def dim(level=undefined, *_):
        own()
        for i in range(len(meshes)):
            meshes[i].material.emissiveIntensity = base[i] * level
    def drive(flick, level=undefined, glow=undefined, *_):
        if not glow:
            return
        own()
        for i in range(len(meshes)):
            paintGlow(meshes[i].material, glow, flick.gain * level, 0.25)
    return Obj(dim=dim, drive=drive)

def paintGlow(material, glow, amount, whiten=0):
    """Sets a material to emit `glow` at `amount`; `whiten` 0..1 burns the core toward white."""
    c = glow.color
    w = whiten * 0.8
    material.emissive.setRGB(c[0] + (1 - c[0]) * w, c[1] + (1 - c[1]) * w, c[2] + (1 - c[2]) * w)
    material.emissiveIntensity = glow.radiance * amount

def setEmitterState(target, opts=undefined):
    """Sets on/off and dim level on a descriptor, or on every emitter an object declares."""
    on, level = opts.on, opts.level
    list_ = target.userData.emitters if isinstance(get(get(target, "userData"), "emitters"), list) else [target]
    for e in list_:
        check(get(e, "state"), "setEmitterState", "target has no emitter state")
        if on is not undefined:
            e.state.on = bool(on)
        if level is not undefined:
            check(is_finite(level) and level >= 0 and level <= 2, "setEmitterState",
                f"level must be in [0, 2] (got {text(level)})")
            e.state.level = level
    return target

def emitterLevel(e):
    """Effective dim level: zero when switched off."""
    return e.state.level if truthy(e.state.on) else 0

def compareEmitters(a=undefined, b=undefined, *_):
    """Static slot order: priority descending, then id ascending."""
    return got if truthy(got := b.priority - a.priority) else -1 if a.id < b.id else 1 if a.id > b.id else 0

def collectEmitters(root):
    """Collects every descriptor under `root` in static slot order: priority descending, then
    id. Order never depends on camera, brightness, or on/off state, so slots stay put.
    """
    out = []
    seen = Set()
    def fn(o, *_):
        list_ = get(o.userData, "emitters")
        if not isinstance(list_, list):
            return
        for e in list_:
            issues = validateEmitter(e)
            check(len(issues) == 0, "collectEmitters",
                f"{(text(o.name if nil(got := get(e, "id")) else got))}: {"; ".join([f"{text(i.field)} {text(i.message)}" for i in issues])}")
            check(not seen.has(e.id), "collectEmitters", f"duplicate emitter id \"{text(e.id)}\"")
            seen.add(e.id)
            out.append(e)
    root.traverse(fn)
    return sort(out, compareEmitters)

def emitterNits(e):
    """Mean luminance in nits of one element's face, for plausibility checks and emissive meshes."""
    area = emitterArea(e.shape, e.size[0], e.size[1])
    each = div(e.lumens, e.count) * emitterLevel(e)
    return lumensToNits(each, area) if e.shape == "rect" or e.shape == "disc" else div(div(each,
        emitterSolidAngle(e.shape)), area)

