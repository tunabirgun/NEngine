# SPDX-License-Identifier: MIT
# Translated from src/library/devices.js. Do not edit.
"""NEngine Hand-Held & Desk Devices Catalog (1:1 Metres)

  createKeyboard            terminal, home-computer, office and low-profile keyboards
  createPortableTypewriter  four-bank manual machine with carriage, return lever and typed sheet
  createLaptop              hinged clamshells with key deck, pointing surface and display
  createHandheld            keypad phone, touchscreen phones and tablets, lying on their backs
  createDeskTelephone       dial and push-button telephones with a handset that lifts off
  createMouse, createTrackpad, createRemoteControl

Keys are addressed by `(row, column)`: row 0 is the far bank, columns count from the left.
`pressKey(row, col, depth)` sinks one key by `depth` metres, held within its real travel;
`releaseKeys()` lifts them all. A controller starts each frame with `releaseKeys()`, so the
keyboard depends on that frame alone. `keyOf(character)` gives `[row, col]` and
`keyPoint(row, col, out)` the world point on the cap, moving with the key.

`info.use` holds the usual viewing distance (m) and posture for controllers.
"""
import math
from ..js import (Float32Array, Obj, RangeError, assign, at as js_at, default, div, fields, fill, fold, freeze_data,
    get, has_own, includes, irange, is_integer, join, keys as js_keys, length, merge, nil, omit, pairs, power, rem,
    set_item, sign, take, text, truthy, undefined, whole)
from ..core import three as T
from ..validation.spatial_tags import refreshPropGeometry, tagProp
from ..core.math import clamp, hash01, lerp
from .common import expose, gripAnchor, seat, uid
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants
from .media_forms import (createQuadLayer, faceplate, loft, markLive, ringLoft, setTone)
from .sweep import sweepTube
from .screens import WHITE_POINTS, createDisplayFace, displayInfo, tagScreenEmitter

PI = math.pi
HALF = PI / 2
# Centre distance of neighbouring keys on a full-size keyboard (m).
KEY_UNIT = 0.01905

def stock(K, *_):
    m, P = K.m, K.palette
    def named(name, color=undefined, rough=undefined, metal=0):
        return K.mat(color, rough, metal, Obj(name=name))
    return merge(m, beige=named("setBeige", "#A79C86", 0.52), grey=named("setGrey", "#67635C", 0.5),
        charcoal=named("setCharcoal", "#2A2927", 0.46), black=named("setBlack", "#141413", 0.34),
        alloy=named("setAlloy", "#A6A49F", 0.34, 0.72), shell=named("phoneShell", K.blend(P.blueShade, "#2B2D30", 0.62),
        0.42), enamel=named("setEnamel", K.blend(P.coal, P.blueShade, 0.4), 0.55, 0.1),
        bakeliteBlack=named("phoneBakelite", "#171514", 0.2, 0.02), ivory=named("phoneIvory", "#C2B79F", 0.4),
        well=named("keyWell", "#1A1917", 0.7), accent=named("keyAccent", K.blend("#8C4F23", P.coal, 0.25), 0.55))

def pick(table, prefix=undefined, variant=undefined, fn=undefined):
    id = variant if includes(variant, ".") else f"{text(prefix)}.{text(variant)}"
    if not has_own(table, id):
        raise RangeError(f"{text(fn)}: unknown variant \"{text(variant)}\" (expected one of: {join(js_keys(table), ", ")})")
    return id

# ── Key fields ───────────────────────────────────────────────────────────────
def ones(n):
    return fill([undefined] * int(n), 1)
BLOCK = [[*ones(13), 2], [1.5, *ones(12), 1.5], [1.75, *ones(11), 2.25], [2.25, *ones(10), 2.75], [1.25, 1.25, 1.25,
    6.25, 1.25, 1.25, 1.25, 1.25]]
LETTERS = [["`1234567890-=\b", 0], ["\tqwertyuiop[]\\", 0], ["\u0000asdfghjkl;'\n", 0], ["\u0000zxcvbnm,./\u0000", 0],
    ["\u0000\u0000\u0000 ", 0]]
PAD = [[-0.5, 1, 1, 1, 1], [-0.5, 1, 1, 1, 1], [-0.5, 1, 1, 1, 1], [-0.5, 1, 1, 1, 1], [-0.5, 2, 1, 1]]

# Key widths in units per row, gaps negative; `stagger` shifts a row; `letters` name the caps.
LAYOUTS = freeze_data(Obj(block=Obj(rows=BLOCK, letters=LETTERS, home=2), extended=Obj(rows=[[*r, *PAD[i]] for i,
    r in enumerate(BLOCK)], letters=LETTERS, home=2), laptop=Obj(rows=[fill([undefined] * 14, div(15, 14)), *BLOCK],
    letters=[["", 0], *LETTERS], home=3, short=0), typewriter=Obj(rows=[ones(11), ones(11), ones(11), ones(11), [7]],
    stagger=[0, 0.5, 0.75, 1.25, 2.6], home=2, letters=[["1234567890-", 0], ["qwertyuiop\u0000", 0], ["asdfghjkl;\n",
    0], ["zxcvbnm,./\u0000", 0], [" ", 0]]), remote=Obj(rows=[ones(3) for _ in range(9)], letters=[[["p", "", "123",
    "456", "789", "", "", "", ""][i], 0] for i in range(9)], home=4), dialpad=Obj(rows=[ones(3), ones(3), ones(3),
    ones(3)], letters=[["123", 0], ["456", 0], ["789", 0], ["*0#", 0]], home=1)))

# Touch-typing hand (0 right, 1 left) and finger (0 thumb, 1 index, ... 4 little) per character.
FINGERS = freeze_data(Obj({"1": [["`1qaz\t\u0000", 4], ["2wsx", 3], ["3edc", 2], ["45rtfgvb", 1]], "0": [["67yuhjnm",
    1], ["8ik,", 2], ["9ol.", 3], ["0-=p[];'/\\\n\b", 4], [" ", 0]]}))

def touchTypingFinger(character):
    c = text(character).lower()
    for hand in [0, 1]:
        for set_, finger, *_ in FINGERS[hand]:
            if includes(set_, c):
                return Obj(hand=hand, finger=finger)
    return Obj(hand=0, finger=1)

# One cap as positions, normals and indices about its own base centre.
def capShape(shape, w, d, h):
    pos = []
    nor = []
    idx = []
    def face(a, b=undefined, c=undefined, e=undefined):
        o = whole(len(pos) / 3)
        u = [b[i] - a[i] for i in [0, 1, 2]]
        v = [c[i] - a[i] for i in [0, 1, 2]]
        n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
        l = got if truthy(got := math.hypot(*n)) else 1
        for p in [a, b, c, e]:
            pos.extend(p)
            nor.extend([n[0] / l, n[1] / l, n[2] / l])
        idx.extend([o, o + 1, o + 2, o, o + 2, o + 3])
    def ring(rx=undefined, rz=undefined, y=undefined, segs=undefined, x0=undefined, *_):
        if x0 is undefined:
            x0 = 0
        return [[x0 + rx * math.cos(div(2 * PI * i, segs)), y, -rz * math.sin(div(2 * PI * i,
            segs))] for i in irange(segs)]
    def drum(lower, upper, *_):
        n = len(lower)
        for i in range(n):
            j = rem(i + 1, n)
            face(lower[i], lower[j], upper[j], upper[i])
        i = 1
        while i + 1 < n:
            last = i + 2 if i + 2 < n else i + 1
            face(upper[0], upper[i], upper[i + 1], upper[last])
            face(lower[0], lower[last], lower[i + 1], lower[i])
            i += 2
    if shape == "round":
        r = min(w, d) / 2
        wide = max(0, w - d) / 2
        if wide > 0:
            drum(oblong(r, wide, h - 0.0045), oblong(r * 0.94, wide, h))
        else:
            drum(ring(r, r, h - 0.0035, 16), ring(r * 0.92, r * 0.92, h, 16))
        drum(ring(0.0022, 0.0022, 0, 6), ring(0.0022, 0.0022, h - 0.0036, 6))
    else:
        inset = 0.0026 if shape == "sculpted" else 0.0004
        lift = -0.0006 if shape == "sculpted" else 0
        def box(hw=undefined, hd=undefined, y=undefined, dz=undefined, *_):
            if dz is undefined:
                dz = 0
            return [[-hw, y, hd + dz], [hw, y, hd + dz], [hw, y, -hd + dz], [-hw, y, -hd + dz]]
        drum(box(w / 2, d / 2, 0), box(w / 2 - inset, d / 2 - inset, h, lift))
    return Obj(pos=pos, nor=nor, idx=idx)

def oblong(r, wide, y):
    out = []
    for i in range(8 + 1):
        a = -HALF + PI * i / 8
        out.append([wide + r * math.cos(a), y, -r * math.sin(a)])
    for i in range(8 + 1):
        a = HALF + PI * i / 8
        out.append([-wide + r * math.cos(a), y, -r * math.sin(a)])
    return out

def createKeyField(K, node, name, spec):
    """Keys on the XZ plane of `node` with +Y against the press, drawn as one mesh. Spec: `layout`,
    `unit` (or `pitch: [x, z]`), `travel`, `cap` height, `gap`, `shape`, colours for letters,
    modifiers and `accents` (`[[row, col], ...]`).
    """
    layout, travel, cap, gap, shape, colour, dark, accents, roughness = fields(spec, layout=undefined, travel=undefined,
        cap=undefined, gap=0.0011, shape="flat", colour="#B9B09D", dark="#7B7467", accents=[], roughness=0.6)
    plan = LAYOUTS[layout]
    px, pz = take(spec.pitch or [default(spec.unit, KEY_UNIT), default(spec.unit, KEY_UNIT)], 2)
    rows = length(plan.rows)
    span = max([default(get(plan.stagger, i), 0) + fold(r, lambda a, b: a + abs(b), 0) for i,
        r in enumerate(plan.rows)], default=-math.inf)
    keys = []
    position = []
    normal = []
    index = []
    tint = []
    paint = [T.Color(colour), T.Color(dark), T.Color(K.m.ember.color).lerp(T.Color(dark), 0.35)]
    for row in range(rows):
        keys.append([])
        x = -span / 2 + default(get(plan.stagger, row), 0)
        col = 0
        deep = 0.62 if row == plan.short else 1
        # A half-height function row sits against the number row.
        z = (row - plan.home) * pz + ((1 - deep) / 2 * pz if row == plan.short else 0)
        for u in plan.rows[row]:
            if u < 0:
                x -= u
                continue
            w = u * px - gap
            d = deep * pz - gap
            form = capShape(shape, w, d, cap)
            at_2 = whole(len(position) / 3)
            cx = (x + u / 2) * px
            mark = 2 if any(r == row and c == col for r, c, *_ in accents) else 1 if default(get(js_at(plan.letters,
                row), 0, col), "\u0000") == "\u0000" or u > 1.3 else 0
            c = paint[0 if u > 5 else mark]
            for i in range(0, length(form.pos), 3):
                position.extend([form.pos[i] + cx, form.pos[i + 1], form.pos[i + 2] + z])
                tint.extend([c.r, c.g, c.b])
            normal.extend(form.nor)
            for i in form.idx:
                index.append(i + at_2)
            keys[row].append(Obj(row=row, col=col, x=cx, z=z, width=w, start=at_2, count=whole(length(form.pos) / 3),
                depth=0))
            x += u
            col += 1
    geo = T.BufferGeometry()
    attr = T.Float32BufferAttribute(position, 3)
    geo.setAttribute("position", attr)
    geo.setAttribute("normal", T.Float32BufferAttribute(normal, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(Float32Array(whole(len(position) / 3) * 2), 2))
    geo.setAttribute("color", T.Float32BufferAttribute(tint, 3))
    geo.setIndex(index)
    material = T.MeshStandardMaterial(Obj(color="#FFFFFF", vertexColors=True, roughness=roughness, metalness=0,
        name="keyCaps"))
    mesh = markLive(K.solid(K.mesh(node, geo, material)), Obj(collide=True))
    mesh.name = f"{text(name)}.keys"
    rest = Float32Array(attr.array)
    def at(row=undefined, col=undefined, *_):
        key = get(js_at(keys, row), col)
        if not key:
            raise RangeError(f"key ({text(row)}, {text(col)}) does not exist on this keyboard")
        return key

    def sink(key, depth):
        if key.depth == depth:
            return
        key.depth = depth
        i = key.start
        while i < key.start + key.count:
            attr.array[i * 3 + 1] = rest[i * 3 + 1] - depth
            i += 1
        attr.needsUpdate = True

    lookup = Obj()
    for row_2, (set_, *_) in pairs(plan.letters):
        for i in range(len(set_)):
            if js_at(set_, i) != "\u0000":
                lookup[set_[i]] = freeze_data([row_2, i])
    freeze_data(lookup)
    def pressKey(row, col, depth=undefined, *_):
        if depth is undefined:
            depth = travel
        sink(at(row, col), clamp(depth, 0, travel))
    def releaseKeys(*_):
        for r in range(len(keys)):
            c = 0
            while c < length(keys[r]):
                sink(keys[r][c], 0)
                c += 1
    def keyPoint(row, col, out=undefined, *_):
        if out is undefined:
            out = T.Vector3()
        key = at(row, col)
        node.updateWorldMatrix(True, False)
        return out.set(key.x, cap - key.depth, key.z).applyMatrix4(node.matrixWorld)
    def keyOf(character, *_):
        found = js_at(lookup, text(character).lower())
        if not found:
            raise RangeError(f"keyOf: no key for \"{text(character)}\"")
        return found
    return Obj(mesh=mesh, keys=keys, rows=rows, travel=travel, cap=cap, columns=max([length(r) for r in keys],
        default=-math.inf), api=Obj(pressKey=pressKey, releaseKeys=releaseKeys, keyDepth=lambda row=undefined,
        col=undefined, *_: at(row, col).depth, keyPoint=keyPoint, keyOf=keyOf), frame=Obj(node=node, at=[0, cap,
        (math.floor(rows / 2) - plan.home) * pz], x=[1, 0, 0], y=[0, 1, 0], z=[0, 0, 1], rowPitch=pz, keyPitch=px,
        rows=rows, columns=max([length(r) for r in keys], default=-math.inf), travel=travel),
        info=Obj(rows=[length(r) for r in keys], travel=travel, unit=px, rowPitch=pz, home=plan.home,
        actuation=travel * 0.55))

# Height at `z` of the edge from point `a` to `b` of a profile, once the bevel has grown it back.
def edgeHeight(points, a, b, z, bevel):
    def span(k, *_):
        v = [p[k] for p in points]
        return [min(v, default=math.inf), max(v, default=-math.inf)]
    part, part_2 = take([span(0), span(1)], 2)
    z0, z1 = take(part, 2)
    y0, y1 = take(part_2, 2)
    def inset(v, lo, hi=undefined):
        return lo + bevel + div((v - lo) * (hi - lo - 2 * bevel), hi - lo)
    az, ay, bz, by = inset(points[a][0], z0, z1), inset(points[a][1], y0, y1), inset(points[b][0], z0,
        z1), inset(points[b][1], y0, y1)
    slope = div(by - ay, bz - az)
    return ay + slope * (z - az) + bevel * math.hypot(1, slope)

# Solid of constant width whose side profile lists `[z, y]` points, front bottom first. The bevel
# grows the profile, so it is drawn that much smaller and the points stay the outer size.
def profileCase(K, g, material, name, width, points, bevel=0.003):
    def span(k, *_):
        v = [p[k] for p in points]
        return [min(v, default=math.inf), max(v, default=-math.inf)]
    part, part_2 = take([span(0), span(1)], 2)
    z0, z1 = take(part, 2)
    y0, y1 = take(part_2, 2)
    def inset(v, a, b=undefined):
        return a + bevel + div((v - a) * (b - a - 2 * bevel), b - a)
    shape = T.Shape()
    for i, (z, y, *_) in pairs(points):
        shape["lineTo" if i else "moveTo"](inset(z, z0, z1), inset(y, y0, y1))
    shape.closePath()
    turn = K.group(g, width / 2 - bevel, 0, 0)
    turn.rotation.y = -HALF
    o = K.carve(turn, material, shape, width - 2 * bevel, bevel)
    o.name = name
    return o

# Lofted solid standing on XZ: sections `{ y, w, d, r, x, z }` from the bottom up.
def standing(K, g=undefined, material=undefined, name=undefined, sections=undefined, opts=undefined):
    turn = K.group(g)
    turn.rotation.x = -HALF
    o = loft(K, turn, material, [Obj(z=s.y, w=s.w, h=s.d, r=s.r, cx=default(s.x, 0), cy=-default(s.z,
        0)) for s in sections], opts)
    o.name = name
    return o

DESK_TYPING = freeze_data(Obj(viewingDistance=[0.5, 0.65, 0.75], elbow=[1.57, 1.75], hands=2,
    posture="seated, forearms level, wrists hovering or lightly resting"))

# ── Keyboards ────────────────────────────────────────────────────────────────
KEYBOARDS = Obj({"device.terminal_keyboard_1978": Obj(size=Obj(w=0.457, d=0.203, h=0.089), layout="extended",
    travel=0.0038, cap=0.0095, shape="sculpted", skin="beige", colour="#4A463F", dark="#2E2C28", front=0.034,
    rear=0.083, shelf=0.052, keysZ=0.018), "device.home_computer_1982": Obj(size=Obj(w=0.404, d=0.216, h=0.075),
    layout="block", travel=0.0035, cap=0.0092, shape="sculpted", skin="beige", colour="#4E3D30", dark="#6E6557",
    front=0.026, rear=0.071, shelf=0.06, keysZ=0.026, hump=True), "device.office_keyboard_1987": Obj(size=Obj(w=0.455,
    d=0.18, h=0.05), layout="extended", travel=0.0038, cap=0.009, shape="sculpted", skin="beige", colour="#C3BAA6",
    dark="#8D8676", front=0.02, rear=0.0445, shelf=0.036, keysZ=0.014),
    "device.low_profile_keyboard_2015": Obj(size=Obj(w=0.2789, d=0.1149, h=0.0109), layout="laptop", unit=0.0181,
    pitch=[0.0181, 0.0181], travel=0.0012, cap=0.0022, gap=0.0028, shape="flat", skin="alloy", colour="#D6D2C9",
    dark="#D6D2C9", front=0.0043, rear=0.0098, shelf=0.004, keysZ=0.0095)})

def createKeyboard(K, parent, opts=undefined, *_):
    """Stand-alone keyboard, or the 1980s computer built into one."""
    if opts is undefined:
        opts = Obj()
    id = pick(KEYBOARDS, "device", opts.variant if truthy(opts.variant) else "office_keyboard_1987", "createKeyboard")
    spec = KEYBOARDS[id]
    src = spec.size
    w, d = src.w, src.d
    name = uid("Keyboard", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    thin = spec.size.h < 0.02
    foot = 0 if thin else 0.003
    # The deck runs from the front lip to a shelf behind the keys.
    zf = d / 2
    zs = -d / 2 + spec.shelf
    slope = math.atan2(spec.rear - spec.front, zf - zs)
    bevel = 0.0006 if thin else 0.0025
    profile = [[zf, 0.004 + foot], [zf, spec.front * 0.7], [zf - 0.012, spec.front], [zs, spec.rear], [-d / 2 + 0.02,
        spec.rear], [-d / 2, spec.rear * 0.74], [-d / 2, foot + 0.004], [-d / 2 + 0.006, foot]] if spec.hump else [[zf,
        foot + 0.001], [zf, spec.front], [zs, spec.rear], [-d / 2, spec.rear if thin else spec.rear * 0.97], [-d / 2,
        foot + 0.001]]
    profileCase(K, g, m[spec.skin], f"{text(name)}.case", w, profile, bevel)
    top = 2 if spec.hump else 1
    for x in [-1, 1]:
        for z in [-1, 1]:
            K.boxOn(g, m.rubber, x * (w / 2 - 0.05), 0, z * (d / 2 - 0.03), 0.03, 0.0015 if thin else 0.006,
                0.012).name = f"{text(name)}.foot"
    deck = K.anchor(g, f"{text(name)}.deck", 0, edgeHeight(profile, top, top + 1, spec.keysZ, bevel), spec.keysZ)
    deck.rotation.x = slope
    field = createKeyField(K, K.anchor(deck, f"{text(name)}.keyNode", 0, 0.0002 if thin else 0.0004, 0), name, spec)
    wide = fold(field.keys, lambda a, r: max(a, r[length(r) - 1].x + r[length(r) - 1].width / 2), 0)
    if not thin:
        # Dark well under the caps, split where the number pad stands apart.
        first = -wide - 0.004
        gapAt = first + 0.004 + 15 * KEY_UNIT + 0.0045 if spec.layout == "extended" else None
        def plate(x0, x1, *_):
            K.box(deck, m.well, (x0 + x1) / 2, 0.0001, 0, x1 - x0, 0.0007, 5 * KEY_UNIT
                + 0.007).name = f"{text(name)}.well"
        if gapAt:
            plate(first, gapAt - 0.0045 + 0.0035)
            plate(gapAt + 0.0015, wide + 0.004)
        else:
            plate(first, wide + 0.004)
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), instrument=True, com="measured"), bodySpec(g,
        DEVICE_VARIANTS[id])))
    tagAnchors(g, Obj(keyPlane=field.frame))
    homeL = K.anchor(field.frame.node, f"{text(name)}.homeL", got
        if truthy(got := get(js_at(field.keys[LAYOUTS[spec.layout].home], 4), "x") - 0.02) else -0.05, spec.cap, 0)
    homeR = K.anchor(field.frame.node, f"{text(name)}.homeR", get(js_at(field.keys[LAYOUTS[spec.layout].home], 7),
        "x") + 0.02 or 0.05, spec.cap, 0)
    return expose(g, field.api, Obj(deck=deck, keys=field.mesh, homeL=homeL, homeR=homeR),
        merge(Obj(keyboard=field.info, use=DESK_TYPING), spec.size))

# ── Typewriter ───────────────────────────────────────────────────────────────
TYPE = freeze_data(Obj(pitch=0.00254, line=0.00847, columns=60, travel=0.013))
TYPED_LINES = 24

def createPortableTypewriter(K=undefined, parent=undefined, opts=undefined, *_):
    """Portable manual typewriter. `setTyped(n)` fixes line, carriage and ink from one count of
    characters: the carriage steps left one pitch per character and stands at the right margin
    after a return. `setCarriage(columns)` moves it alone, for the return sweep, and
    `setReturnLever(u)` swings the lever at its left end from rest (0) to the line-feed stop (1).
    """
    if opts is undefined:
        opts = Obj()
    name = uid("PortableTypewriter", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    enamel = m.enamel
    for x in [-1, 1]:
        for z in [-0.115, 0.125]:
            K.cylOn(g, m.rubber, x * 0.12, 0, z, 0.012, 0.012, 14).name = f"{text(name)}.foot"
    standing(K, g, enamel, f"{text(name)}.tray", [Obj(y=0.009, w=0.286, d=0.3, r=0.03), Obj(y=0.016, w=0.3, d=0.314,
        r=0.034), Obj(y=0.03, w=0.3, d=0.314, r=0.034), Obj(y=0.034, w=0.292, d=0.306, r=0.03)])
    # Cheeks either side of the keys and a hood over the type basket.
    for x in [-1, 1]:
        profileCase(K, K.group(g, x * 0.141, 0, 0), enamel, f"{text(name)}.cheek", 0.016, [[0.145, 0.033], [0.143,
            0.046], [0.02, 0.088], [-0.07, 0.098], [-0.14, 0.096], [-0.142, 0.033]], 0.002)
    hood = [Obj(y=0.034, w=0.268, d=0.17, r=0.03, z=-0.062), Obj(y=0.08, w=0.268, d=0.16, r=0.03, z=-0.062),
        Obj(y=0.098, w=0.252, d=0.13, r=0.03, z=-0.066), Obj(y=0.101, w=0.236, d=0.115, r=0.026, z=-0.066)]
    standing(K, g, enamel, f"{text(name)}.hood", hood)
    # Type basket: a dark crescent with the bars lying in it.
    basket = K.anchor(g, f"{text(name)}.basket", 0, 0.0995, -0.022)
    standing(K, basket, m.well, f"{text(name)}.bed", [Obj(y=0, w=0.13, d=0.052, r=0.026), Obj(y=0.0035, w=0.126,
        d=0.048, r=0.024)])
    bars = 13
    for i in range(bars):
        a = lerp(-1.15, 1.15, div(i, bars - 1))
        K.rod(basket, m.steel, [math.sin(a) * 0.012, 0.0052, -0.012 + math.cos(a) * 0.01], [math.sin(a) * 0.05, 0.0052,
            -0.012 + math.cos(a) * 0.03], 0.0012, 5).name = f"{text(name)}.typebar"
    striker = K.dynamic(basket, f"{text(name)}.striker", 0, 0.0052, 0.02)
    K.box(striker, m.steel, 0, 0, -0.017, 0.0026, 0.0024, 0.036).name = f"{text(name)}.typebar"
    K.box(striker, m.steel, 0, 0.003, -0.034, 0.0042, 0.0065, 0.004).name = f"{text(name)}.slug"

    spec = Obj(layout="typewriter", travel=TYPE.travel, cap=0.024, gap=0.0045, shape="round", colour="#16150F",
        dark="#16150F", roughness=0.3)
    slope = 0.27
    deck = K.anchor(g, f"{text(name)}.deck", 0, 0.0445, 0.086)
    deck.rotation.x = slope
    field = createKeyField(K, deck, name, spec)

    printY = 0.128
    printZ = -0.075
    radius = 0.0155
    carriage = K.dynamic(g, f"{text(name)}.carriage", 0, printY, printZ)
    roller = K.cyl(carriage, m.rubber, 0, 0, 0, radius, 0.236, 24)
    roller.rotation.z = HALF
    roller.name = f"{text(name)}.platen"
    for x in [-1, 1]:
        end = K.cyl(carriage, m.black, x * 0.137, 0, 0, 0.0145, 0.018, 20)
        end.rotation.z = HALF
        end.name = f"{text(name)}.twirler"
        arm_2 = K.box(carriage, m.steel, x * 0.1225, -0.004, -0.004, 0.005, 0.034, 0.04)
        arm_2.name = f"{text(name)}.plate"
    K.box(carriage, m.steel, 0, -0.0215, -0.006, 0.25, 0.006, 0.03).name = f"{text(name)}.rail"
    K.rod(carriage, m.steel, [-0.115, 0.0195, 0.0035], [0.115, 0.0195, 0.0035], 0.0016, 8).name = f"{text(name)}.bail"

    # The sheet rises from behind the platen; only what has been fed is modelled.
    lean = -0.24
    paper = K.dynamic(carriage, f"{text(name)}.paper", 0, 0.004, -radius - 0.0012)
    paper.rotation.x = lean
    sheet = K.boxOn(paper, m.paper, 0, 0, 0, 0.21, 1, 0.0009)
    sheet.name = f"{text(name)}.sheet"
    ink = createQuadLayer(K, paper, f"{text(name)}.typedInk", T.MeshStandardMaterial(Obj(color="#FFFFFF",
        vertexColors=True, roughness=0.8, name="typedInk")), 320)
    lever = K.dynamic(carriage, f"{text(name)}.returnLever", -0.127, 0.02, 0.004)
    K.rod(lever, m.steel, [0, 0, 0], [-0.03, 0.012, 0.03], 0.0022, 8).name = f"{text(name)}.leverArm"
    K.rod(lever, m.steel, [-0.03, 0.012, 0.03], [-0.036, 0.014, 0.062], 0.003, 10).name = f"{text(name)}.leverTip"

    def fn(_, i):
        out = []
        at = 4 if rem(i, 6) == 0 else 0
        k = 0
        while at < TYPE.columns - 6:
            n = 2 + math.floor(8 * hash01("typed", i * 31 + k))
            out.append([at, min(TYPE.columns, at + n)])
            at += n + 1
            k += 1
        return out
    words = [fn(undefined, i) for i in range(TYPED_LINES)]
    s = Obj(typed=-1, column=0, lever=0)
    setTone(ink, K.m.ink2.color)
    v = ink.corners
    v[2] = set_item(v, 5, set_item(v, 8, set_item(v, 11, 0.0007)))
    def setCarriage(columns=undefined, *_):
        if columns is undefined:
            columns = 0
        s.column = clamp(columns, 0, TYPE.columns)
        carriage.position.x = (TYPE.columns / 2 - s.column) * TYPE.pitch

    def setTyped(count=undefined, *_):
        if count is undefined:
            count = 0
        n = clamp(count, 0, TYPE.columns * TYPED_LINES - 1e-6)
        line = math.floor(div(n, TYPE.columns))
        column = n - line * TYPE.columns
        setCarriage(column)
        if s.typed == n:
            return
        s.typed = n
        height = 0.05 + (line + 2) * TYPE.line
        sheet.scale.y = height
        sheet.position.y = height / 2
        ink.begin()
        for i in range(line + 1):
            y = 0.022 + (line - i) * TYPE.line
            row = words[i]
            for k in range(len(row)):
                a = row[k][0]
                b = row[k][1]
                end = min(b, column) if i == line else b
                if end <= a:
                    break
                x0 = (a - TYPE.columns / 2) * TYPE.pitch
                x1 = (end - TYPE.columns / 2) * TYPE.pitch
                v[0] = set_item(v, 9, x0)
                v[3] = set_item(v, 6, x1)
                v[1] = set_item(v, 4, y)
                v[7] = set_item(v, 10, y + 0.0021)
                ink.push()
        ink.end()

    src = field.api
    pressKey, releaseKeys = src.pressKey, src.releaseKeys
    def pressKey_2(row, col, depth=undefined, *_):
        if depth is undefined:
            depth = TYPE.travel
        pressKey(row, col, depth)
        if row > 3:
            return
        u = div(field.keys[row][col].depth, TYPE.travel)
        # The bar flies over the last part of the stroke and lands on the printing point.
        striker.rotation.x = -1.42 * u * u
        striker.rotation.y = field.keys[row][col].x / 0.11 * 0.7 * (1 - u)
    def releaseKeys_2(*_):
        releaseKeys()
        striker.rotation.set(0, 0, 0)
    def setReturnLever(u=undefined, *_):
        if u is undefined:
            u = 0
        lever.rotation.y = 0.62 * clamp(u, 0, 1)
    api = merge(field.api, pressKey=pressKey_2, releaseKeys=releaseKeys_2, setTyped=setTyped, setCarriage=setCarriage,
        setReturnLever=setReturnLever)
    setTyped(default(opts.typed, 0))
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), instrument=True, com="measured"), bodySpec(g,
        DEVICE_VARIANTS["device.portable_typewriter_1935"])))
    swing = [-0.033, 0.013, 0.046]
    arm = math.hypot(swing[0], swing[2])
    tagAnchors(g, Obj(keyPlane=field.frame, handle=Obj(node=lever, at=swing, y=[div(swing[0], arm), 0, div(swing[2],
        arm)], z=[0, 1, 0], kind="lever", motion="turn", arm=arm, min=0, max=0.62, radius=0.003, length=0.03,
        handPose="type_hover", name="return")))
    homeL = K.anchor(deck, f"{text(name)}.homeL", field.keys[2][2].x, spec.cap, 0)
    homeR = K.anchor(deck, f"{text(name)}.homeR", field.keys[2][7].x, spec.cap, 0)
    typeLine = K.anchor(g, f"{text(name)}.typeLine", 0, printY + 0.022, printZ - radius)
    return expose(g, api, Obj(deck=deck, homeL=homeL, homeR=homeR, carriage=carriage, returnLever=lever,
        typeLine=typeLine, keys=field.mesh), Obj(keyboard=field.info, characterPitch=TYPE.pitch, linePitch=TYPE.line,
        columns=TYPE.columns, use=merge(DESK_TYPING,
        posture="seated, wrists raised clear of the frame, left hand to the return lever at each line end")))

# ── Laptops ──────────────────────────────────────────────────────────────────
LAPTOPS = Obj({"screen.laptop_1991": Obj(size=Obj(w=0.279, d=0.216, h=0.046), base=0.03, lid=0.0145, r=0.008,
    skin="charcoal", deckSkin="charcoal", layout="block", unit=0.0178, travel=0.0028, cap=0.0038, gap=0.0016,
    colour="#403D38", dark="#34312D", keysZ=-0.046, pointer="ball", pointerZ=0.066, maxOpen=2.35, lit=Obj(w=0.185,
    h=0.115, corner=0, luminance=60, power="lamp_panel", polarity="positive", content="text", grid=[64, 12],
    reference=110, adapt=0.3)), "screen.laptop_2025": Obj(size=Obj(w=0.304, d=0.215, h=0.0113), base=0.0072, lid=0.0038,
    r=0.011, skin="alloy", deckSkin="alloy", layout="laptop", unit=0.0181, travel=0.001, cap=0.0011, gap=0.0026,
    colour="#1B1B1A", dark="#1B1B1A", keysZ=-0.036, pointer="pad", pointerZ=0.066, pad=[0.13, 0.079], maxOpen=2.27,
    lit=Obj(w=0.2905, h=0.1885, corner=0.006, luminance=500, power="led_panel", polarity="positive", content="text",
    grid=[96, 18]))})

def createLaptop(K=undefined, parent=undefined, opts=undefined, *_):
    """Clamshell computer. `setLid(angle)` opens the lid by `angle` radians from shut; the hinge lies
    at the rear edge and the free edge comes up and back, as its `hinge` frame states. It is
    measured shut and handed over at `open` (default 1.95).
    """
    if opts is undefined:
        opts = Obj()
    id = pick(LAPTOPS, "screen", opts.variant if truthy(opts.variant) else "laptop_2025", "createLaptop")
    spec = LAPTOPS[id]
    src = spec.size
    w, d, h = src.w, src.d, src.h
    name = uid("Laptop", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    e = min(0.0016, spec.base * 0.25)
    standing(K, g, m[spec.skin], f"{text(name)}.base", [Obj(y=0.0004, w=w - 4 * e, d=d - 4 * e, r=spec.r), Obj(y=2 * e,
        w=w, d=d, r=spec.r), Obj(y=spec.base - e * 0.5, w=w, d=d, r=spec.r), Obj(y=spec.base, w=w - e, d=d - e,
        r=spec.r)])
    for x in [-1, 1]:
        for z in [-1, 1]:
            K.cylOn(g, m.rubber, x * (w / 2 - 0.03), 0, z * (d / 2 - 0.03), 0.006, 0.001,
                10).name = f"{text(name)}.foot"
    deck = K.anchor(g, f"{text(name)}.deck", 0, spec.base, spec.keysZ)
    rows = length(LAYOUTS[spec.layout].rows)
    K.box(deck, m.well, 0, 0.00005, (-0.5 if rows == 6 else 0) * spec.unit, 15 * spec.unit + 0.003, 0.0003,
        rows * spec.unit + 0.003).name = f"{text(name)}.well"
    field = createKeyField(K, K.anchor(deck, f"{text(name)}.keyNode", 0, 0.0003, 0), name, merge(spec, pitch=[spec.unit,
        spec.unit]))
    pointer = K.dynamic(g, f"{text(name)}.pointer", 0, spec.base, spec.pointerZ)
    pressTravel = 0.0003
    padSize = None
    if spec.pointer == "pad":
        padSize = spec.pad
        K.box(g, m.well, 0, spec.base + 0.00005, spec.pointerZ, padSize[0] + 0.0012, 0.0002,
            padSize[1] + 0.0012).name = f"{text(name)}.well"
        turn = K.group(pointer)
        turn.rotation.x = -HALF
        loft(K, turn, K.mat("#918F8A", 0.42, 0.45, Obj(name="padGlass")), [Obj(z=0.0001, w=padSize[0], h=padSize[1],
            r=0.006), Obj(z=0.0005, w=padSize[0], h=padSize[1], r=0.006)]).name = f"{text(name)}.pad"
    else:
        K.egg(pointer, m.black, 0, -0.004, 0, 0.0125, 0.0125, 0.0125, 20).name = f"{text(name)}.ball"
        for z in [-1, 1]:
            K.roundedBox(g, m.grey, 0, spec.base + 0.0008, spec.pointerZ + z * 0.021, 0.046, 0.0022, 0.011,
                Obj(radius=0.0008)).name = f"{text(name)}.pointerKey"

    # Lid space: hinge line along X at the rear edge, the shut lid lying toward +Z.
    lid = K.dynamic(g, f"{text(name)}.lid", 0, spec.base + 0.0006, -d / 2 + spec.lid * 0.5)
    shell = K.group(lid, 0, 0, (d - spec.lid * 0.5) / 2)
    lidD = d - spec.lid * 0.5
    standing(K, shell, m[spec.skin], f"{text(name)}.lidShell", [Obj(y=0, w=w, d=lidD, r=spec.r),
        Obj(y=spec.lid - e * 0.5, w=w, d=lidD, r=spec.r), Obj(y=spec.lid, w=w - 2 * e, d=lidD - 2 * e, r=spec.r)])
    if spec.pointer == "ball":
        K.rod(g, m.charcoal, [-w / 2 + 0.03, spec.base - 0.001, -d / 2 + 0.008], [w / 2 - 0.03, spec.base - 0.001,
            -d / 2 + 0.008], 0.0052, 14).name = f"{text(name)}.barrel"
    else:
        K.rod(g, m.charcoal, [-w / 2 + 0.03, spec.base - 0.0012, -d / 2 + 0.0024], [w / 2 - 0.03, spec.base - 0.0012,
            -d / 2 + 0.0024], 0.0022, 12).name = f"{text(name)}.barrel"
    face0 = K.anchor(lid, f"{text(name)}.screen", 0, -0.0004, lidD / 2 + (0.006 if spec.pointer == "ball" else 0.0045))
    face0.rotation.x = HALF
    side = (w - spec.lit.w) / 2 - 0.003
    face = createDisplayFace(K, face0, name, merge(spec.lit, glass=Obj(margin=min(side,
        (lidD - spec.lit.h) / 2 - 0.007), back=0.0003, r=spec.r * 0.7, tint="#23221F" if spec.pointer == "ball"
        else "#0E0F10")))

    lidOpen = 0
    emit = None
    def setLid(angle=undefined, *_):
        nonlocal lidOpen
        if angle is undefined:
            angle = 0
        lidOpen = clamp(angle, 0, spec.maxOpen)
        lid.rotation.x = -lidOpen
        if emit:
            emit.sync()
    setLid(0)
    row = DEVICE_VARIANTS[id]
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), instrument=True, com="measured"), bodySpec(g, row)))
    lidMass = g.userData.nx.physics.mass * 0.32
    tagAnchors(g, Obj(screen=face.anchor, keyPlane=field.frame, hinge=Obj(at=[0, spec.base + 0.0006,
        -d / 2 + spec.lid * 0.5], x=[0, 0, 1], y=[1, 0, 0], min=0, max=spec.maxOpen, width=lidD, mass=lidMass,
        inertia=lidMass * lidD * lidD / 3, friction=0.35, name="lid"), grips=Obj(node=lid, at=[0, spec.lid / 2, lidD],
        y=[1, 0, 0], z=[0, 0, 1], radius=max(0.004, spec.lid / 2), length=0.08, hands=1, role="operate",
        handPose="book_hold", name="lidEdge")))
    emit = tagScreenEmitter(g, face, Obj(source="flat_panel", years=[row.eraStart, row.eraEnd],
        gate=lambda *_: clamp((lidOpen - 0.02) / 0.12, 0, 1)))
    setLid(default(opts.open, 1.95))
    refreshPropGeometry(g)
    if opts.content:
        face.api.setContent(opts.content)
    homeL = K.anchor(field.frame.node, f"{text(name)}.homeL", field.keys[LAYOUTS[spec.layout].home][3].x, spec.cap, 0)
    homeR = K.anchor(field.frame.node, f"{text(name)}.homeR", field.keys[LAYOUTS[spec.layout].home][8].x, spec.cap, 0)
    def pressPad(depth=undefined, *_):
        if depth is undefined:
            depth = pressTravel
        pointer.position.y = spec.base - clamp(depth, 0, pressTravel)
    def padPoint(u, v, out=undefined, *_):
        if out is undefined:
            out = T.Vector3()
        pw, pd = take(padSize if truthy(padSize) else [0.02, 0.02], 2)
        pointer.updateWorldMatrix(True, False)
        return out.set((u - 0.5) * pw, 0.0005 if truthy(padSize) else 0.0085, (0.5 - v)
            * pd).applyMatrix4(pointer.matrixWorld)
    api = merge(face.api, field.api, setLid=setLid, pressPad=pressPad, padPoint=padPoint)
    return expose(g, api, Obj(lid=lid, deck=deck, pointer=pointer, homeL=homeL, homeR=homeR, screen=face.node,
        screenFace=face.face, screenLight=emit.anchor, keys=field.mesh), displayInfo(face, merge(spec.size,
        keyboard=field.info, pad=Obj(width=default(get(padSize, 0), None), depth=default(get(padSize, 1), None),
        travel=pressTravel), use=merge(DESK_TYPING, viewingDistance=[0.4, 0.55, 0.7],
        posture="seated, hands close together, wrists on the deck, neck flexed further than at a monitor"))))

# ── Phones and tablets ───────────────────────────────────────────────────────
HANDHELDS = Obj({"device.keypad_phone_2000": Obj(size=Obj(w=0.048, d=0.113, h=0.022), form="pebble", skin="shell",
    lit=Obj(w=0.0304, h=0.0212, corner=0.0015, luminance=25, white=[0.36, 0.44], power="led_panel", polarity="positive",
    content="text", grid=[14, 5], reference=60, adapt=0.25, inset=0.09, rowPitch=0.0042, base="#59604A"),
    screenY=0.0225), "device.touch_phone_2007": Obj(size=Obj(w=0.061, d=0.115, h=0.0116), form="slab", skin="alloy",
    r=0.0125, bezel=0.003, lit=Obj(w=0.0493, h=0.074, corner=0, luminance=400, polarity="positive", content="list",
    rowPitch=0.0092), home=True), "device.slab_phone_2024": Obj(size=Obj(w=0.0715, d=0.1496, h=0.0095), form="slab",
    skin="charcoal", r=0.0125, bezel=0.0009, island=True, body=0.00825, lit=Obj(w=0.0687, h=0.1468, corner=0.0112,
    luminance=1000, refreshHz=120, power="emissive_panel", polarity="negative", black=0.012, content="list",
    rowPitch=0.0112)), "device.tablet_2010": Obj(size=Obj(w=0.19, d=0.243, h=0.013), form="slab", skin="alloy", r=0.013,
    bezel=0.0022, lit=Obj(w=0.1478, h=0.1971, corner=0, luminance=350, polarity="positive", content="text", grid=[64,
    26]), home=True, tablet=True), "device.tablet_2025": Obj(size=Obj(w=0.1795, d=0.2486, h=0.007), form="slab",
    skin="alloy", r=0.0165, bezel=0.0016, lit=Obj(w=0.1578, h=0.2269, corner=0.008, luminance=500, polarity="positive",
    content="text", grid=[70, 28]), tablet=True)})

def createHandheld(K, parent, opts=undefined, *_):
    """Phone or tablet lying on its back with the top of the screen toward -Z. Grips: `cradle` for one
    hand under the back, `left` and `right` for both hands on the long edges. Phones add `ear` and
    `mic` frames whose +Z leaves the glass toward the head.
    """
    if opts is undefined:
        opts = Obj()
    id = pick(HANDHELDS, "device", opts.variant if truthy(opts.variant) else "slab_phone_2024", "createHandheld")
    spec = HANDHELDS[id]
    src = spec.size
    w, d, h = src.w, src.d, src.h
    t = default(spec.body, h)
    name = uid("Handheld", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    # Device space: X right, Y toward the top of the screen, Z out of the glass, origin mid-body.
    slab = K.anchor(g, f"{text(name)}.slab", 0, h - t / 2, 0)
    slab.rotation.x = -HALF
    field = None
    keyNode = None
    if spec.form == "pebble":
        # A waisted bar, thicker and broader at the ear end.
        def line(k, z=undefined, *_):
            return Obj(z=z, outline=pebble(w * k, d * (0.985 + (k - 0.93) * 0.2)))
        loft(K, slab, m[spec.skin], [line(0.8, -t / 2), line(0.93, -t / 2 + 0.003), line(1, -0.0015), line(1, 0.002),
            line(0.93, t / 2 - 0.0035), line(0.84, t / 2 - 0.0008)], Obj(crease=0.9)).name = f"{text(name)}.body"
        window = K.group(slab, 0, spec.screenY, t / 2 - 0.0008)
        ringLoft(K, window, m.black, [Obj(z=-0.001, w=0.0372, h=0.0302, r=0.006), Obj(z=0.0009, w=0.0372, h=0.0302,
            r=0.006), Obj(z=0.0009, w=0.0308, h=0.0216, r=0.0018), Obj(z=-0.001, w=0.0308, h=0.0216,
            r=0.0018)]).name = f"{text(name)}.window"
        keyNode = K.anchor(slab, f"{text(name)}.keyNode", 0, -0.0208, t / 2 - 0.0012)
        keyNode.rotation.x = HALF
        field = createKeyField(K, keyNode, name, Obj(layout="dialpad", pitch=[0.0128, 0.0086], travel=0.0006,
            cap=0.0024, gap=0.0022, shape="round", colour="#A9A69D", dark="#A9A69D"))
        K.roundedBox(slab, m.alloy, 0, 0.0008, t / 2 - 0.0002, 0.0165, 0.0052, 0.0024,
            Obj(radius=0.001)).name = f"{text(name)}.softKey"
        K.box(slab, m.black, 0, d / 2 - 0.0095, t / 2 - 0.0008, 0.0085, 0.0014, 0.0014).name = f"{text(name)}.slot"
    else:
        e = min(t * 0.36, 0.0032)
        loft(K, slab, m[spec.skin], [Obj(z=-t / 2, w=w - 2 * e, h=d - 2 * e, r=max(0.002, spec.r - e)),
            Obj(z=-t / 2 + e * 0.3, w=w - 0.7 * e, h=d - 0.7 * e, r=spec.r - 0.3 * e), Obj(z=-t / 2 + e, w=w, h=d,
            r=spec.r), Obj(z=t / 2 - 0.0007, w=w, h=d, r=spec.r), Obj(z=t / 2, w=w - 0.0008, h=d - 0.0008,
            r=spec.r - 0.0004)], Obj(steps=8)).name = f"{text(name)}.body"
        front = K.group(slab, 0, 0, t / 2)
        loft(K, front, K.mat("#0D0E0F", 0.1, 0, Obj(name="screenGlass")), [Obj(z=-0.0002, w=w - 2 * spec.bezel * 0.8,
            h=d - 2 * spec.bezel * 0.8, r=spec.r - spec.bezel * 0.8), Obj(z=0.0002, w=w - 2 * spec.bezel * 0.8,
            h=d - 2 * spec.bezel * 0.8, r=spec.r - spec.bezel * 0.8)], Obj(steps=8)).name = f"{text(name)}.faceplate"
        if spec.home:
            ring = K.group(slab, 0, -d / 2 + (d - spec.lit.h) / 4, t / 2 + 0.0002)
            r = 0.0056 if spec.tablet else 0.0051
            ringLoft(K, ring, m.grey, [Obj(z=-0.0001, w=2 * r, h=2 * r, r=r), Obj(z=0.0002, w=2 * r, h=2 * r, r=r),
                Obj(z=0.0002, w=1.76 * r, h=1.76 * r, r=0.88 * r), Obj(z=-0.0001, w=1.76 * r, h=1.76 * r,
                r=0.88 * r)]).name = f"{text(name)}.homeKey"
        if spec.island:
            back = K.group(slab, -w * 0.18, d * 0.36, -t / 2)
            loft(K, back, m.black, [Obj(z=-(h - t), w=0.034, h=0.0145, r=0.0072), Obj(z=0.0002, w=0.035, h=0.0155,
                r=0.0077)]).name = f"{text(name)}.island"
    node = K.anchor(slab, f"{text(name)}.screen", 0, default(spec.screenY, 0), t / 2 + (-0.0002 if spec.form == "pebble"
        else 0.00025))
    face = createDisplayFace(K, node, name, merge(spec.lit, glass=None))
    row = DEVICE_VARIANTS[id]
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), held=bool(opts.held), com="measured"), bodySpec(g, row)))
    def edge(side, label=undefined, *_):
        return Obj(node=slab, at=[side * (w / 2 - 0.001), -d * 0.2, 0], y=[0, 1, 0], z=[side, 0, 0], radius=max(0.004,
            t / 2), length=min(0.09, d * 0.5), hands=2, role="support", handPose="book_hold", name=label)
    tagAnchors(g, merge(Obj(screen=face.anchor), Obj(keyPlane=field.frame) if field else Obj(), grips=[Obj(node=slab,
        at=[0, -d * 0.12, -t / 2], y=[0, 1, 0], z=[0, 0, -1], radius=w / 2, length=min(0.09, d * 0.6), hands=1,
        role="support", handPose="cup_cradle", name="cradle"), edge(-1, "left"), edge(1, "right")]))
    emit = tagScreenEmitter(g, face, Obj(source="handheld_screen", years=[row.eraStart, row.eraEnd]))
    anchors = Obj(slab=slab, screen=face.node, screenFace=face.face, screenLight=emit.anchor)
    if not spec.tablet:
        anchors.ear = K.anchor(slab, f"{text(name)}.ear", 0, d / 2 - 0.0085, t / 2)
        anchors.mic = K.anchor(slab, f"{text(name)}.mic", 0, -d / 2 + 0.005, t / 2)
    if opts.content:
        face.api.setContent(opts.content)
    return expose(g, merge(face.api, field.api if field else Obj()), anchors, displayInfo(face, merge(spec.size,
        Obj(thickness=t), Obj(keyboard=field.info) if field else Obj(), tap=Obj(contact=[0.05, 0.085, 0.2],
        stroke=[0.045, 0.05], strokeTime=[0.36, 0.5]), use=Obj(viewingDistance=[0.3, 0.4, 0.5], hands=2,
        posture="on lap, table or forearm, index finger on the glass") if spec.tablet else Obj(viewingDistance=[0.25,
        0.36, 0.45], neckFlexion=[0.55, 0.66], hands=1,
        posture="elbow at 80-110 degrees, neck flexed 32-38 degrees, thumb or both thumbs on the screen"))))

def pebble(w, d):
    out = []
    for i in range(40):
        a = 2 * PI * i / 40
        c = math.cos(a)
        s = math.sin(a)
        p = 2 / 3.4
        y = sign(s) * power(abs(s), p) * (d / 2)
        waist = 1 - 0.07 * math.exp(-(div(y, d) + 0.12) ** 2 / 0.03) - 0.05 * clamp(div(-y, d) - 0.2, 0, 1)
        out.append([sign(c) * power(abs(c), p) * (w / 2) * waist, y])
    return out

# ── Desk telephones ──────────────────────────────────────────────────────────
PHONES = Obj({"device.dial_telephone_1937": Obj(size=Obj(w=0.235, d=0.191, h=0.14), skin="bakeliteBlack", dial=True),
    "device.push_button_telephone_1975": Obj(size=Obj(w=0.222, d=0.215, h=0.115), skin="ivory", dial=False)})
CORD_POINTS = 26
COIL_POINTS = 156
CORD_SIDES = 6

def smoothstep(u, *_):
    t = clamp(u, 0, 1)
    return t * t * (3 - 2 * t)

def createDeskTelephone(K, parent, opts=undefined, *_):
    """Desk telephone whose handset (`anchors.handset`) is a prop of its own resting in the cradle:
    reparent or move it, then call `followHandset()` to redraw the cord. Its anchors `ear` and `mic`
    carry +Z out of each cap toward the head. `setDial(angle)` turns the finger wheel clockwise and
    `dialTravel(digit)` tells how far a digit has to go before the finger meets the stop.
    """
    if opts is undefined:
        opts = Obj()
    id = pick(PHONES, "device", opts.variant if truthy(opts.variant) else "dial_telephone_1937", "createDeskTelephone")
    spec = PHONES[id]
    src = spec.size
    w, d, h = src.w, src.d, src.h
    name = uid("DeskTelephone", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    skin = m[spec.skin]
    cordMat = m.rubber if spec.dial else K.mat("#B4A990", 0.48, 0, Obj(name="phoneCord"))
    bezelMat = K.mat("#2A2927", 0.36, 0.28, Obj(name="phoneFascia"))
    for x in [-1, 1]:
        for z in [-1, 1]:
            K.cylOn(g, m.rubber, x * w * 0.36, 0, z * d * 0.34, 0.008, 0.006, 12).name = f"{text(name)}.foot"
    wide = w * 0.86 if spec.dial else w
    seatY = 0.099 if spec.dial else 0.077
    back = -0.028 if spec.dial else -0.056
    if spec.dial:
        standing(K, g, skin, f"{text(name)}.body", [Obj(y=0.004, w=wide * 0.97, d=d * 0.97, r=0.03), Obj(y=0.012,
            w=wide, d=d, r=0.034), Obj(y=0.03, w=wide * 0.95, d=d * 0.93, r=0.034, z=-0.004), Obj(y=0.062,
            w=wide * 0.77, d=d * 0.66, r=0.034, z=-0.018), Obj(y=0.09, w=wide * 0.7, d=d * 0.4, r=0.028, z=back),
            Obj(y=0.094, w=wide * 0.66, d=d * 0.35, r=0.026, z=back)], Obj(crease=1))
    else:
        # 1975 push-button housing: recessed dark steel chassis rim, tapered moulded shell, crisp sloped fascia.
        standing(K, g, m.charcoal, f"{text(name)}.skirt", [Obj(y=0.0035, w=0.200, d=0.202, r=0.014), Obj(y=0.0095,
            w=0.204, d=0.206, r=0.014)], Obj(crease=0.6))
        standing(K, g, skin, f"{text(name)}.body", [Obj(y=0.0075, w=0.212, d=0.214, r=0.016, z=0.0), Obj(y=0.022,
            w=0.212, d=0.213, r=0.016, z=-0.0005), Obj(y=0.0255, w=0.209, d=0.209, r=0.016, z=-0.0025), Obj(y=0.064,
            w=0.194, d=0.120, r=0.015, z=-0.044), Obj(y=0.071, w=0.188, d=0.102, r=0.014, z=-0.050), Obj(y=0.0735,
            w=0.184, d=0.090, r=0.013, z=-0.052)], Obj(crease=0.65))
        # Sculpted recessed cradle trough & side strain-relief grommet for the coiled cord.
        K.roundedBox(g, m.well, 0, 0.0736, back, 0.108, 0.0024, 0.028,
            Obj(radius=0.0008)).name = f"{text(name)}.cradleWell"
        grom = K.cyl(g, m.charcoal, 0.099, 0.020, -0.062, 0.0052, 0.010, 12, 0.0038)
        grom.rotation.z = HALF
        grom.name = f"{text(name)}.grommet"
    # Cradle horns / prongs with twin hookswitch plungers between them.
    if spec.dial:
        for x in [-1, 1]:
            for z in [-1, 1]:
                K.roundedBox(g, skin, x * 0.066, seatY + 0.002, back + z * 0.026, 0.03, 0.034, 0.011,
                    Obj(radius=0.004)).name = f"{text(name)}.prong"
    else:
        # Contoured flared cradle horns cradling the handset neck, paired with recessed plunger wells.
        for x in [-1, 1]:
            K.roundedBox(g, skin, x * 0.066, 0.0738, back, 0.034, 0.005, 0.056,
                Obj(radius=0.002)).name = f"{text(name)}.prong"
            for z in [-1, 1]:
                standing(K, K.group(g, x * 0.066, 0, back + z * 0.024), skin, f"{text(name)}.prong", [Obj(y=0.071,
                    w=0.031, d=0.013, r=0.0045, z=0), Obj(y=0.080, w=0.027, d=0.011, r=0.0042, z=z * 0.0018),
                    Obj(y=0.089, w=0.022, d=0.0085, r=0.0038, z=z * 0.0042), Obj(y=0.092, w=0.018, d=0.0065, r=0.003,
                    z=z * 0.0048)], Obj(crease=0.75))
            K.box(g, m.well, x * 0.066, 0.0764, back, 0.012, 0.0014, 0.012).name = f"{text(name)}.plungerSlot"
    hook = K.dynamic(g, f"{text(name)}.hook", 0, 0, 0)
    if spec.dial:
        for x in [-1, 1]:
            K.cylOn(hook, m.black, x * 0.066, seatY - 0.012, back, 0.0045, 0.012, 12).name = f"{text(name)}.hookButton"
    else:
        for x in [-1, 1]:
            K.roundedBox(hook, m.grey, x * 0.066, seatY + 0.004, back, 0.0088, 0.012, 0.0088,
                Obj(radius=0.0016)).name = f"{text(name)}.hookButton"

    api = Obj()
    anchors = Obj(hook=hook)
    field = None
    dialFrame = None
    if spec.dial:
        mount = K.anchor(g, f"{text(name)}.dialMount", 0, 0.0535, 0.0665)
        mount.rotation.x = 0.68
        plate = K.cylOn(mount, skin, 0, -0.016, 0, 0.044, 0.018, 36, 0.041)
        plate.name = f"{text(name)}.dialPlate"
        K.cylOn(mount, m.porcelain, 0, 0.002, 0, 0.0385, 0.0008, 36).name = f"{text(name)}.numberPlate"
        wheel = K.dynamic(mount, f"{text(name)}.dial", 0, 0.0028, 0)
        turn = K.group(wheel)
        turn.rotation.x = -HALF
        # Ten finger holes: a slotted wheel built from spokes between the holes.
        ringLoft(K, turn, m.black, [Obj(z=0, w=0.074, h=0.074, r=0.037), Obj(z=0.0016, w=0.074, h=0.074, r=0.037),
            Obj(z=0.0016, w=0.069, h=0.069, r=0.0345), Obj(z=0, w=0.069, h=0.069, r=0.0345)],
            Obj(steps=9)).name = f"{text(name)}.wheel"
        K.cylOn(wheel, m.black, 0, 0, 0, 0.0195, 0.0016, 28).name = f"{text(name)}.wheel"
        K.cylOn(wheel, m.ivory, 0, 0.0016, 0, 0.0135, 0.0006, 24).name = f"{text(name)}.card"
        def holeAngle(i):
            return 1.1 + i * PI / 6
        for i in range(10 + 1):
            a = holeAngle(i - 0.5)
            wide2 = i == 0 or i == 10
            spoke = K.box(wheel, m.black, math.cos(a) * 0.0272, 0.0008, -math.sin(a) * 0.0272, 0.0165, 0.0016,
                0.0062 if wide2 else 0.0036)
            spoke.rotation.y = a
            spoke.name = f"{text(name)}.wheel"
        stopAngle = -0.72
        K.box(mount, m.steel, math.cos(stopAngle) * 0.034, 0.0072, -math.sin(stopAngle) * 0.034, 0.017, 0.0014,
            0.003).rotation.y = stopAngle
        def travel(digit):
            return holeAngle(9 if digit == 0 else digit - 1) - stopAngle - 0.26
        max_ = travel(0)
        def setDial(angle=undefined, *_):
            if angle is undefined:
                angle = 0
            wheel.rotation.y = -clamp(angle, 0, max_)
        api.setDial = setDial
        def dialTravel(digit=undefined, *_):
            if not is_integer(digit) or digit < 0 or digit > 9:
                raise RangeError("dialTravel: digit must be 0 to 9")
            return travel(digit)
        api.dialTravel = dialTravel
        def dialPoint(digit=undefined, out=undefined, *_):
            if out is undefined:
                out = T.Vector3()
            a = holeAngle(9 if digit == 0 else digit - 1)
            wheel.updateWorldMatrix(True, False)
            return out.set(math.cos(a) * 0.0272, 0.0008, -math.sin(a) * 0.0272).applyMatrix4(wheel.matrixWorld)
        api.dialPoint = dialPoint
        a1 = holeAngle(0)
        dialFrame = Obj(node=wheel, at=[math.cos(a1) * 0.0272, 0.0008, -math.sin(a1) * 0.0272], y=[math.cos(a1), 0,
            -math.sin(a1)], z=[0, -1, 0], kind="crank", motion="turn", arm=0.0272, min=0, max=max_, radius=0.0065,
            length=0.013, handPose="type_hover", name="dial")
        anchors.dial = wheel
    else:
        # Distinct sloped brushed-metal & charcoal keypad fascia recessed into the front slope.
        slope = math.atan2(0.064 - 0.0255, 0.102 - 0.016)
        fascia = K.anchor(g, f"{text(name)}.fascia", 0, 0.0445, 0.0595)
        fascia.rotation.x = slope
        plate = K.group(fascia, 0, 0.0014, 0.005)
        plate.rotation.x = -HALF
        # Outer chamfered alloy bezel framing the recessed dark keypad plate and number-card window.
        ringLoft(K, plate, m.alloy, [Obj(z=-0.0022, w=0.088, h=0.098, r=0.006), Obj(z=0.0024, w=0.086, h=0.096,
            r=0.0055), Obj(z=0.0032, w=0.081, h=0.091, r=0.004), Obj(z=0.0006, w=0.078, h=0.088, r=0.003),
            Obj(z=-0.0022, w=0.078, h=0.088, r=0.003)], Obj(steps=6)).name = f"{text(name)}.fasciaBezel"
        K.box(fascia, bezelMat, 0, 0.001, 0.005, 0.079, 0.0026, 0.089).name = f"{text(name)}.keyBed"
        # Subtle recessed number-card strip tucked cleanly below the push-button array.
        K.box(fascia, m.alloy, 0, 0.0025, 0.0415, 0.056, 0.001, 0.0105).name = f"{text(name)}.cardTrim"
        K.box(fascia, m.ivory, 0, 0.003, 0.0415, 0.051, 0.0008, 0.0074).name = f"{text(name)}.card"
        node = K.anchor(fascia, f"{text(name)}.keyNode", 0, 0.0022, -0.0085)
        field = createKeyField(K, node, name, Obj(layout="dialpad", pitch=[0.0188, 0.0165], travel=0.0032, cap=0.0072,
            gap=0.0046, shape="sculpted", colour="#D8D0BE", dark="#B9B09C", roughness=0.36))
        assign(api, field.api)

    # Handset along X, both caps facing down into the cradle.
    handset = K.dynamic(g, f"{text(name)}.handset", 0, seatY, back)
    long = 0.205 if spec.dial else 0.212
    barY = 0.033
    if spec.dial:
        K.pipe(handset, skin, [[-long / 2 + 0.012, 0.018, 0], [-0.062, 0.031, 0], [0, 0.0345, 0], [0.062, 0.031, 0],
            [long / 2 - 0.012, 0.018, 0]], 0.0108, 12, False, 30).name = f"{text(name)}.handle"
    else:
        # Sculpted 1970s arched ergonomic grip spine flowing cleanly into the ear & mouth housings.
        sweepTube(K, handset, skin, Obj(points=[[-0.083, 0.016, 0], [-0.052, 0.0295, 0], [0, 0.0345, 0], [0.052, 0.0295,
            0], [0.083, 0.016, 0]], radii=[[0, [0.0135, 0.0145]], [0.22, [0.0102, 0.014]], [0.5, [0.0088, 0.0132]],
            [0.78, [0.0102, 0.014]], [1, [0.0135, 0.0145]]], across=[0, 0, 1], caps=[0.4, 0.4], sides=16,
            segments=28)).name = f"{text(name)}.handle"
    for x in [-1, 1]:
        r = 0.0255 if spec.dial else 0.0262
        cx = x * (long / 2 - r + 0.004)
        if spec.dial:
            K.lathe(handset, skin, [[0, -0.013], [r * 0.93, -0.013], [r, -0.0095], [r, 0.003], [r * 0.62, 0.018],
                [r * 0.3, 0.026], [0, 0.026]], cx, 0, 0, 28).name = f"{text(name)}.cap"
        else:
            # Classic beveled G-type receiver & transmitter bells with dark recessed acoustic face.
            K.lathe(handset, skin, [[0, -0.013], [r * 0.90, -0.013], [r * 0.98, -0.0105], [r, -0.005], [r * 0.98,
                0.0035], [r * 0.86, 0.0105], [r * 0.60, 0.0205], [r * 0.34, 0.025], [0, 0.025]], cx, 0, 0,
                28).name = f"{text(name)}.cap"
            K.cylOn(handset, m.well, cx, -0.0133, 0, r * 0.64, 0.0007, 20).name = f"{text(name)}.grille"
    hx = long / 2 - 0.0255 + 0.004
    ear = K.anchor(handset, f"{text(name)}.ear", -hx, -0.013, 0)
    mic = K.anchor(handset, f"{text(name)}.mic", hx, -0.013, 0)
    for a in [ear, mic]:
        a.rotation.x = HALF
    grip = gripAnchor(K, handset, f"{text(name)}.grip", 0, barY if spec.dial else 0.032, 0, "handle_grip")
    cordEnd = K.anchor(handset, f"{text(name)}.cordEnd", long / 2 - 0.012, 0.002, 0.012)

    # Cord of fixed length: braided arc on 1937 dial phone, true helical coiled spring cord on 1975 set.
    coiled = not spec.dial
    segCount = COIL_POINTS if coiled else CORD_POINTS
    geo = T.BufferGeometry()
    count = segCount * CORD_SIDES
    geo.setAttribute("position", T.BufferAttribute(Float32Array(count * 3), 3))
    geo.setAttribute("normal", T.BufferAttribute(Float32Array(count * 3), 3))
    index = []
    i = 0
    while i + 1 < segCount:
        for j in range(CORD_SIDES):
            a = i * CORD_SIDES + j
            b = i * CORD_SIDES + (j + 1) % CORD_SIDES
            index.extend([a, b, b + CORD_SIDES, a, b + CORD_SIDES, a + CORD_SIDES])
        i += 1
    geo.setIndex(index)
    cord = markLive(K.mesh(g, geo, cordMat), Obj(open="cord"))
    cord.name = f"{text(name)}.cord"
    from_ = T.Vector3(0.104 if coiled else w * 0.36, 0.02, -0.062 if coiled else -d * 0.3)
    to = T.Vector3()
    prev = T.Vector3()
    here = T.Vector3()
    next_ = T.Vector3()
    cPrev = T.Vector3()
    cHere = T.Vector3()
    cNext = T.Vector3()
    tangent = T.Vector3()
    nx = T.Vector3()
    ny = T.Vector3()
    bTan = T.Vector3()
    bNx = T.Vector3()
    bNy = T.Vector3()
    inverse = T.Matrix4()
    CORD = 0.62
    c1 = T.Vector3()
    c2 = T.Vector3()
    rest1 = T.Vector3()
    rest2 = T.Vector3()
    floor = 0.0085 if coiled else 0.0034
    wireR = 0.0018 if coiled else 0.0028
    coilTurns = 16
    coilRadius = 0.0052
    # The cable leaves both ends smoothly and lies out on the desk while there is slack to spare.
    def along(u, out=undefined, *_):
        v = 1 - u
        out.set(0, 0, 0).addScaledVector(from_, v * v * v).addScaledVector(c1, 3 * v * v * u).addScaledVector(c2,
            3 * v * u * u).addScaledVector(to, u * u * u)
        # A coiled cord is heavy for its stiffness: it sinks until the desk carries it.
        if coiled:
            over = out.y - floor
            out.y = floor + 0.5 * (over + math.sqrt(over * over + 1.6e-5 * u * v))
        return out
    def coiledAt(u, out):
        along(u, out)
        if not coiled:
            return out
        env = smoothstep(u / 0.07) * smoothstep((1 - u) / 0.07)
        if env <= 1e-6:
            return out
        along(max(0, u - 0.015), cPrev)
        along(min(1, u + 0.015), cNext)
        bTan.subVectors(cNext, cPrev).normalize()
        bNx.set(0, 1, 0).addScaledVector(bTan, -bTan.y)
        if bNx.lengthSq() < 1e-6:
            bNx.set(1, 0, 0).addScaledVector(bTan, -bTan.x)
        bNx.normalize()
        bNy.crossVectors(bTan, bNx)
        phi = 2 * PI * coilTurns * u
        r = coilRadius * env
        return out.addScaledVector(bNx, r * math.cos(phi)).addScaledVector(bNy, r * math.sin(phi))

    def aim(*_):
        nonlocal coilRadius
        slack = clamp((CORD - from_.distanceTo(to)) / 0.3, 0, 1)
        coilRadius = lerp(0.0022, 0.0056, slack)
        sunk = floor - 0.06 if coiled else floor
        rest1.set(from_.x + (0.075 if coiled else 0.1), sunk, from_.z + (0.035 if coiled else -0.03))
        rest2.set(to.x + (0.068 if coiled else 0.075), sunk, to.z + (0.075 if coiled else 0.075))
        c1.lerpVectors(from_, to, div(1, 3)).lerp(rest1, slack)
        c2.lerpVectors(from_, to, div(2, 3)).lerp(rest2, slack)

    def followHandset(*_):
        g.updateWorldMatrix(True, False)
        cordEnd.updateWorldMatrix(True, False)
        to.setFromMatrixPosition(cordEnd.matrixWorld).applyMatrix4(inverse.copy(g.matrixWorld).invert())
        aim()
        p = geo.attributes.position.array
        n = geo.attributes.normal.array
        step = 0.003 if coiled else 0.02
        for i in range(segCount):
            u = div(i, segCount - 1)
            coiledAt(max(0, u - step), prev)
            coiledAt(u, here)
            coiledAt(min(1, u + step), next_)
            tangent.subVectors(next_, prev).normalize()
            nx.set(0, 1, 0).addScaledVector(tangent, -tangent.y)
            if nx.lengthSq() < 1e-6:
                nx.set(1, 0, 0).addScaledVector(tangent, -tangent.x)
            nx.normalize()
            ny.crossVectors(tangent, nx)
            for j in range(CORD_SIDES):
                a = 2 * PI * j / CORD_SIDES
                c = math.cos(a)
                q = math.sin(a)
                k = (i * CORD_SIDES + j) * 3
                n[k] = nx.x * c + ny.x * q
                n[k + 1] = nx.y * c + ny.y * q
                n[k + 2] = nx.z * c + ny.z * q
                p[k] = here.x + n[k] * wireR
                p[k + 1] = max(0, here.y + n[k + 1] * wireR)
                p[k + 2] = here.z + n[k + 2] * wireR
        geo.attributes.position.needsUpdate = True
        geo.attributes.normal.needsUpdate = True

    api.followHandset = followHandset
    def setHook(depth=undefined, *_):
        if depth is undefined:
            depth = 0
        hook.position.y = -clamp(depth, 0, 0.006)
    api.setHook = setHook

    tagProp(handset, merge(Obj(id=f"{text(name)}.handset", stackParentId=name, stackKind="nested", com="measured",
        bottomY=-0.013), bodySpec(handset, DEVICE_VARIANTS["device.telephone_handset"])))
    tagAnchors(handset, Obj(grips=Obj(node=grip, y=[1, 0, 0], z=[0, 1, 0], radius=0.0108 if spec.dial else 0.014,
        length=0.1, hands=1, role="support", handPose="handle_grip")))
    expose(handset, Obj(), Obj(ear=ear, mic=mic, grip=grip, cordEnd=cordEnd), Obj(length=long))
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), com="measured"), bodySpec(g, DEVICE_VARIANTS[id]),
        stackTop=Obj(y=seatY - 0.013, rect=Obj(minX=-0.12, maxX=0.12, minZ=back - 0.036, maxZ=back + 0.036),
        kind="nested")))
    tagAnchors(g, merge(Obj(handle=dialFrame) if dialFrame else Obj(), Obj(keyPlane=field.frame) if field else Obj()))
    followHandset()
    return expose(g, api, merge(anchors, handset=handset, ear=ear, mic=mic, grip=grip), merge(spec.size,
        Obj(keyboard=field.info) if field else Obj(dial=Obj(returnRate=PI / 6 * 10, holeRadius=0.0065)),
        lift=Obj({"reach": 0.3, "grip": 0.4, "raise": 1}), use=Obj(viewingDistance=[0.4, 0.5, 0.65], hands=1,
        posture="handset to the ear with the head tilted 5-10 degrees to meet it, trunk upright")))

# ── Pointing devices and remote ──────────────────────────────────────────────
# Three.js `toCreasedNormals` hashes vertices on a 10 mm grid (`1e2`), which merges fine vertices on
# small props (mice, scroll wheels, buttons). Scaling to mm before hashing gives 10 µm precision.
def creasedNormals(geo, crease):
    geo.scale(1000, 1000, 1000)
    out = T.toCreasedNormals(geo, crease)
    out.scale(0.001, 0.001, 0.001)
    return out

# Closed patch of a height surface, thick enough to press; optional `xRange(y)` conforms button outer
# edges cleanly to a curved ergonomic mouse nose without protruding corners.
def capPatch(K, parent, material, name, depth, opts):
    x0, x1, xRange, y0, y1, lift, thick, nx, ny, crease = fields(opts, x0=undefined, x1=undefined, xRange=None,
        y0=undefined, y1=undefined, lift=undefined, thick=undefined, nx=10, ny=12, crease=0.85)
    pos = []
    idx = []
    def at(i=undefined, j=undefined, s=undefined, *_):
        return s * (nx + 1) * (ny + 1) + j * (nx + 1) + i
    for s in [0, 1]:
        for j in irange(0, ny, last=True):
            y = lerp(y0, y1, div(j, ny))
            xa, xb = take(xRange(y) if xRange else [x0, x1], 2)
            for i in irange(0, nx, last=True):
                x = lerp(xa, xb, div(i, nx))
                pos.extend([x, y, depth(x, y) + lift - s * thick])
    for j in irange(ny):
        for i in irange(nx):
            idx.extend([at(i, j, 0), at(i + 1, j, 0), at(i + 1, j + 1, 0), at(i, j, 0), at(i + 1, j + 1, 0), at(i,
                j + 1, 0)])
            idx.extend([at(i, j, 1), at(i + 1, j + 1, 1), at(i + 1, j, 1), at(i, j, 1), at(i, j + 1, 1), at(i + 1,
                j + 1, 1)])
    rim = []
    for i in irange(nx):
        rim.append([i, 0])
    for j in irange(ny):
        rim.append([nx, j])
    i = nx
    while i > 0:
        rim.append([i, ny])
        i -= 1
    j = ny
    while j > 0:
        rim.append([0, j])
        j -= 1
    for k, (i, j, *_) in enumerate(rim):
        a, b = take(rim[rem(k + 1, len(rim))], 2)
        idx.extend([at(i, j, 1), at(a, b, 1), at(a, b, 0), at(i, j, 1), at(a, b, 0), at(i, j, 0)])
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setIndex(idx)
    geo = creasedNormals(geo, crease)
    geo.setAttribute("uv", T.Float32BufferAttribute(Float32Array(geo.attributes.position.count * 2), 2))
    mesh = K.solid(K.mesh(parent, geo, material))
    mesh.name = name
    return mesh

# Smooth watertight ergonomic shell over a custom closed planform `outline(a)` with smoothly
# rounded waist bevel and undercut belly. Runs in solid space (+X right, +Y nose -Z, +Z up).
def sculptedMouseShell(K, parent, material, name, opts):
    outline, dome, topY, baseY, rings, segs, crease, bevel, underScale = fields(opts, outline=undefined, dome=undefined,
        topY=undefined, baseY=undefined, rings=20, segs=64, crease=1.55, bevel=0.004, underScale=0.88)
    rim = [outline(div(2 * PI * i, segs)) for i in irange(segs)]
    pos = [0, 0, dome(0, 0)]
    idx = []
    def at(k=undefined, i=undefined, *_):
        return 0 if k == 0 else 1 + (k - 1) * segs + rem(i, segs)
    zFloor = baseY - topY
    # Smooth dome rings from crown (0) out to waist rim (rings).
    for k in irange(1, rings, last=True):
        f = div(k, rings)
        for rx, ry, *_ in rim:
            x = rx * f
            y = ry * f
            pos.extend([x, y, dome(x, y)])
    # Smooth 5-station curved wrap from dome rim over rounded waist down to undercut base plate.
    belly = [[1.005, 0.14], [1.002, 0.34], [lerp(1, underScale, 0.28), 0.58], [lerp(1, underScale, 0.70), 0.82],
        [underScale, 1.0]]
    for scale, t in belly:
        for rx, ry, *_ in rim:
            x = rx * scale
            y = ry * scale
            zRim = dome(rx, ry)
            z = lerp(zRim, zFloor, t * t * (3 - 2 * t)) - bevel * math.sin(PI * t) * 0.18
            pos.extend([x, y, max(zFloor, z)])
    totalRings = rings + len(belly)
    for k in irange(totalRings):
        for i in irange(segs):
            if k == 0:
                idx.extend([0, at(1, i), at(1, i + 1)])
            else:
                idx.extend([at(k, i), at(k + 1, i), at(k + 1, i + 1), at(k, i), at(k + 1, i + 1), at(k, i + 1)])
    bottomCenter = whole(len(pos) / 3)
    pos.extend([0, 0, zFloor])
    for i in irange(segs):
        idx.extend([bottomCenter, at(totalRings, i + 1), at(totalRings, i)])
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setIndex(idx)
    geo = creasedNormals(geo, crease)
    geo.setAttribute("uv", T.Float32BufferAttribute(Float32Array(geo.attributes.position.count * 2), 2))
    K.applyBoxProjectedUVs(geo, 1)
    K.ensureOutward(geo)
    mesh = K.solid(K.mesh(parent, geo, material))
    mesh.name = name
    return mesh

# Closed watertight grooved scroll wheel tyre around the X axis, catching light on every notch.
def groovedWheel(K, parent, material, name, r, width, teeth=18):
    segs = teeth * 2
    hw = width / 2
    def ring(x=undefined, scale=undefined, depth=undefined, *_):
        if depth is undefined:
            depth = 0.00055
        def fn(_, i):
            a = div(2 * PI * i, segs)
            rad = (r - (depth if truthy(rem(i, 2)) else 0)) * scale
            return [x, math.cos(a) * rad, math.sin(a) * rad]
        return [fn(undefined, i) for i in irange(segs)]
    rings = [ring(-hw, 0.86, 0), ring(-hw * 0.82, 1, 0.00055), ring(hw * 0.82, 1, 0.00055), ring(hw, 0.86, 0)]
    pos = []
    idx = []
    for rg in rings:
        for p in rg:
            pos.extend(p)
    k = 0
    while k + 1 < len(rings):
        for i in irange(segs):
            j = rem(i + 1, segs)
            a = k * segs + i
            b = k * segs + j
            c = a + segs
            d = b + segs
            idx.extend([a, c, d, a, d, b])
        k += 1
    c0 = whole(len(pos) / 3)
    pos.extend([-hw, 0, 0])
    c1 = whole(len(pos) / 3)
    pos.extend([hw, 0, 0])
    last = (len(rings) - 1) * segs
    for i in irange(segs):
        j = rem(i + 1, segs)
        idx.extend([c0, i, j, c1, last + j, last + i])
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setIndex(idx)
    geo = creasedNormals(geo, 0.65)
    geo.setAttribute("uv", T.Float32BufferAttribute(Float32Array(geo.attributes.position.count * 2), 2))
    K.ensureOutward(geo)
    mesh = K.solid(K.mesh(parent, geo, material))
    mesh.name = name
    return mesh

MICE = Obj({"device.block_mouse_1985": Obj(size=Obj(w=0.062, d=0.1, h=0.034), r=0.007, skin="beige", cap="grey",
    travel=0.0012, top=0.0312, wheel=False, 
# 1985 wedge: clean flat rear palm slope dipping gently toward dual chamfered front switches.
dome=lambda x, y, *_: -0.0028 * power(abs(x / 0.031), 4.8) - 0.0072 * power(clamp((y + 0.014) / 0.064, 0, 1),
    1.55) - 0.0028 * clamp((-y - 0.025) / 0.025, 0, 1) ** 2.0), "device.contour_mouse_2012": Obj(size=Obj(w=0.0633,
    d=0.115, h=0.0362), r=0.028, skin="charcoal", cap="charcoal", travel=0.0007, top=0.0354, wheel=True, 
# Modern sculpted ergonomic dome peaking smoothly under the palm and sloping gracefully to the nose.
dome=lambda x, y, *_: -0.0115 * power(abs(x / 0.03165), 2.3) - 0.0165 * power(clamp((y + 0.014) / 0.0715, 0, 1),
    1.8) - 0.0175 * clamp((-y - 0.014) / 0.0435, 0, 1) ** 2.0)})

def createMouse(K, parent, opts=undefined, *_):
    """Two-button mouse, cable or nose toward -Z. `pressButton(i, depth)` tips the left (0) or right (1)
    button about its rear edge, `setWheel(angle)` turns the wheel. The palm grip sits on the hump;
    the controller moves the whole prop over the desk.
    """
    if opts is undefined:
        opts = Obj()
    id = pick(MICE, "device", opts.variant if truthy(opts.variant) else "contour_mouse_2012", "createMouse")
    spec = MICE[id]
    src = spec.size
    w, d = src.w, src.d
    name = uid("Mouse", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    solid = K.anchor(g, f"{text(name)}.shell", 0, spec.top, 0)
    solid.rotation.x = -HALF

    # Planform half-width of the contoured mouse at any longitudinal coordinate y in [-d/2, d/2].
    def contourHalfW(y, side=undefined):
        if side is undefined:
            side = 1
        s = clamp(div(y, d / 2), -1, 1)
        p = 2 / 2.35
        ny = sign(s) * power(abs(s), 1 / p)
        ca = math.sqrt(max(0, 1 - ny * ny))
        palmFlare = 1 + 0.03 * math.exp(-(ny + 0.42) ** 2 / 0.14)
        waistPinch = 1 - 0.095 * math.exp(-(ny - 0.06) ** 2 / 0.09)
        noseTaper = 1 - 0.10 * power(clamp((ny - 0.35) / 0.65, 0, 1), 1.6)
        thumbHollow = 1 - 0.035 * math.exp(-(ny + 0.02) ** 2 / 0.12) if side < 0 else 1
        return power(abs(ca), p) * (w / 2) * palmFlare * waistPinch * noseTaper * thumbHollow

    if spec.wheel:
        def contourOutline(a=undefined, *_):
            ca = math.cos(a)
            sa = math.sin(a)
            p = 2 / 2.35
            y = sign(sa) * power(abs(sa), p) * (d / 2)
            palmFlare = 1 + 0.03 * math.exp(-(sa + 0.42) ** 2 / 0.14)
            waistPinch = 1 - 0.095 * math.exp(-(sa - 0.06) ** 2 / 0.09)
            noseTaper = 1 - 0.10 * power(clamp((sa - 0.35) / 0.65, 0, 1), 1.6)
            thumbHollow = 1 - 0.035 * math.exp(-(sa + 0.02) ** 2 / 0.12) if ca < 0 else 1
            x = sign(ca) * power(abs(ca), p) * (w / 2) * palmFlare * waistPinch * noseTaper * thumbHollow
            return [x, y]
        shellMat = K.mat("#2F2E2C", 0.44, 0.04, Obj(name="mouseShell"))
        trimMat = K.mat("#181716", 0.56, 0, Obj(name="mouseSkirt"))
        sculptedMouseShell(K, solid, shellMat, f"{text(name)}.body", Obj(outline=contourOutline, dome=spec.dome,
            topY=spec.top, baseY=0.0012, rings=22, segs=64, crease=1.35, bevel=0.004, underScale=0.87))
        # Recessed wheel well and crisp parting seam strictly inside the tapered nose envelope.
        wellY = 0.025
        wellZ = spec.dome(0, wellY)
        K.roundedBox(solid, trimMat, 0, wellY, wellZ - 0.0016, 0.0108, 0.023, 0.0032,
            Obj(radius=0.0024)).name = f"{text(name)}.wheelWell"
        K.roundedBox(solid, trimMat, 0, 0.024, spec.dome(0, 0.024) - 0.0012, 0.0022, 0.036, 0.0024,
            Obj(radius=0.0005)).name = f"{text(name)}.buttonSeam"
        # Brushed alloy surround collar framing the scroll wheel well.
        collar = K.group(solid, 0, wellY, wellZ - 0.0002)
        ringLoft(K, collar, m.alloy, [Obj(z=-0.001, w=0.0112, h=0.0245, r=0.0044), Obj(z=0.0012, w=0.0108, h=0.0240,
            r=0.0042), Obj(z=0.0012, w=0.0086, h=0.0216, r=0.0034), Obj(z=-0.001, w=0.0086, h=0.0216, r=0.0034)],
            Obj(steps=6)).name = f"{text(name)}.wheelTrim"
    else:
        # 1985 mechanical wedge mouse: proud chamfered beige upper shell over recessed darker lower chassis.
        def wedgeOutline(a=undefined, *_):
            ca = math.cos(a)
            sa = math.sin(a)
            p = 2 / 7.5
            y = sign(sa) * power(abs(sa), p) * (d / 2)
            taper = 1 - 0.03 * clamp((sa + 0.1) / 1.1, 0, 1)
            x = sign(ca) * power(abs(ca), p) * (w / 2) * taper
            return [x, y]
        sculptedMouseShell(K, solid, m[spec.skin], f"{text(name)}.body", Obj(outline=wedgeOutline, dome=spec.dome,
            topY=spec.top, baseY=0.0078, rings=14, segs=48, crease=0.6, bevel=0.0025, underScale=0.96))
        # Slightly narrower darker taupe lower chassis pan tucked cleanly beneath the upper shell overhang.
        standing(K, g, m.grey, f"{text(name)}.base", [Obj(y=0.0010, w=w * 0.87, d=d * 0.89, r=0.0055), Obj(y=0.0080,
            w=w * 0.92, d=d * 0.94, r=0.006)], Obj(crease=0.6))
        # Recessed button-parting shadow slot strictly beneath the buttons (never protruding through the nose).
        K.box(solid, m.well, 0, 0.028, spec.dome(0, 0.028) - 0.0024, w - 0.012, 0.028,
            0.0026).name = f"{text(name)}.buttonWell"
        boot = K.cyl(g, m.rubber, 0, 0.0105, -d / 2 - 0.0005, 0.0034, 0.007, 12, 0.0024)
        boot.rotation.x = HALF
        boot.name = f"{text(name)}.strainBoot"

    # Glides stay under the sole; a contoured body draws in toward both ends.
    for z in [-1, 1]:
        K.boxOn(g, m.rubber, 0, 0, z * d * (0.3 if spec.wheel else 0.36), w * (0.4 if spec.wheel else 0.5), 0.0012,
            0.008).name = f"{text(name)}.glide"
    y0 = 0.004 if spec.wheel else 0.0145
    y1 = d / 2 - (0.0075 if spec.wheel else 0.005)
    buttonMat = K.mat("#3A3936", 0.32, 0.06, Obj(name="mouseButton")) if spec.wheel else K.mat("#8E8677", 0.44, 0,
        Obj(name="mouseButton85"))
    def fn(side):
        x0 = 0.0058 if spec.wheel else 0.0018
        x1 = w / 2 - (0.004 if spec.wheel else 0.0062)
        pivot = K.dynamic(solid, f"{text(name)}.button.{0 if side < 0 else 1}", 0, y0, spec.dome(0, y0))
        midX = side * ((x0 + x1) / 2)
        halfSpan = (x1 - x0) / 2
        def local(x, y=undefined, *_):
            # Subtle ergonomic concave finger dish along each button paddle.
            dx = (x - midX) / max(1e-4, halfSpan)
            fy = clamp(div(y, y1 - y0), 0, 1)
            scoop = -(0.00085 if spec.wheel else 0.0005) * max(0, 1 - dx * dx) * math.sin(PI * fy)
            return spec.dome(x, y + y0) - spec.dome(0, y0) + scoop
        def fn(ly=undefined, *_):
            gy = ly + y0
            # Inner edge clears the scroll wheel well smoothly; outer edge tracks the exact curved nose planform.
            inClear = 0.0062 if gy > 0.011 and gy < 0.039 else 0.0018
            outer = max(inClear + 0.004, contourHalfW(gy, side) - 0.0022)
            return [-outer, -inClear] if side < 0 else [inClear, outer]
        xRange = fn if spec.wheel else None
        capPatch(K, pivot, buttonMat, f"{text(name)}.buttonCap", local, Obj(x0=-x1 if side < 0 else x0,
            x1=-x0 if side < 0 else x1, xRange=xRange, y0=0, y1=y1 - y0, lift=0.0011 if spec.wheel else 0.0017,
            thick=0.0025, nx=10, ny=14, crease=1.2 if spec.wheel else 0.65))
        return pivot
    buttons = [fn(v) for v in [-1, 1]]
    reach = y1 - y0
    wheel = None
    if spec.wheel:
        wy = 0.025
        wheel = K.dynamic(solid, f"{text(name)}.wheel", 0, wy, spec.dome(0, wy) - 0.0042)
        groovedWheel(K, wheel, m.rubber, f"{text(name)}.tyre", 0.0086, 0.0058, 18)
        # Metallic brushed-alloy wheel side hubs so the scroll wheel reads crisply in any lighting.
        for sx in [-1, 1]:
            hub = K.cyl(wheel, m.alloy, sx * 0.0031, 0, 0, 0.0074, 0.0008, 20)
            hub.rotation.z = HALF
            hub.name = f"{text(name)}.wheelHub"
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), com="measured"), bodySpec(g, DEVICE_VARIANTS[id])))
    top = spec.top + spec.dome(0, -d * 0.12)
    tagAnchors(g, Obj(grips=Obj(at=[0, top, d * 0.12], y=[0, 0, -1], z=[0, 1, 0], radius=w / 2, length=d * 0.8, hands=1,
        role="operate", handPose="rest_flat", name="palm")))
    press = [K.anchor(buttons[i], f"{text(name)}.press.{text(i)}", (1 if i else -1) * w * 0.2, reach * 0.72,
        spec.dome(w * 0.2, y0 + reach * 0.72) - spec.dome(0, y0) + 0.0009) for i in [0, 1]]
    def pressButton(i=undefined, depth=undefined, *_):
        if i is undefined:
            i = 0
        if depth is undefined:
            depth = spec.travel
        buttons[1 if i else 0].rotation.x = div(-clamp(depth, 0, spec.travel), reach)
    def setWheel(angle=undefined, *_):
        if angle is undefined:
            angle = 0
        if wheel:
            wheel.rotation.x = angle
    api = Obj(pressButton=pressButton, setWheel=setWheel)
    return expose(g, api, Obj(palm=K.anchor(g, f"{text(name)}.palm", 0, top, d * 0.12), pressLeft=press[0],
        pressRight=press[1]), merge(spec.size, button=Obj(travel=spec.travel, force=0.43, hold=[0.08, 0.116, 0.13]),
        use=Obj(viewingDistance=[0.5, 0.65, 0.75], hands=1,
        posture="palm on the hump, index and middle finger on the buttons, gaze on the screen")))

def createTrackpad(K=undefined, parent=undefined, opts=undefined, *_):
    """Flat glass trackpad. `padPoint(u, v)` maps pad coordinates to the world, `pressPad` clicks it."""
    if opts is undefined:
        opts = Obj()
    name = uid("Trackpad", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    size = Obj(w=0.16, d=0.1149, h=0.0109)
    profileCase(K, g, m.alloy, f"{text(name)}.case", size.w, [[size.d / 2, 0.0008], [size.d / 2, 0.0036], [-size.d / 2,
        0.0095], [-size.d / 2, 0.0008]], 0.0006)
    slope = math.atan2(0.0095 - 0.0036, size.d)
    plate = K.dynamic(g, f"{text(name)}.plate", 0, (0.0036 + 0.0095) / 2, 0)
    plate.rotation.x = slope
    glass = K.group(plate)
    glass.rotation.x = -HALF
    loft(K, glass, K.mat("#B9B6AF", 0.32, 0, Obj(name="padGlass")), [Obj(z=-0.0004, w=size.w - 0.004, h=size.d - 0.004,
        r=0.007), Obj(z=0.0006, w=size.w - 0.004, h=size.d - 0.004, r=0.007)]).name = f"{text(name)}.pad"
    for x in [-1, 1]:
        for z in [-1, 1]:
            K.cylOn(g, m.rubber, x * 0.066, 0, z * 0.045, 0.005, 0.0015, 10).name = f"{text(name)}.foot"
    travel = 0.0003
    y = plate.position.y
    tagProp(g, merge(Obj(id=name, com="measured"), bodySpec(g, DEVICE_VARIANTS["device.trackpad_2015"])))
    tagAnchors(g, Obj(keyPlane=Obj(node=plate, at=[0, 0.0006, 0], y=[0, 1, 0], z=[0, 0, 1], rowPitch=size.d - 0.004,
        keyPitch=size.w - 0.004, rows=1, columns=1, travel=travel)))
    def pressPad(depth=undefined, *_):
        if depth is undefined:
            depth = travel
        plate.position.y = y - clamp(depth, 0, travel)
    def padPoint(u, v, out=undefined, *_):
        if out is undefined:
            out = T.Vector3()
        plate.updateWorldMatrix(True, False)
        return out.set((u - 0.5) * (size.w - 0.004), 0.0006, (0.5 - v) * (size.d
            - 0.004)).applyMatrix4(plate.matrixWorld)
    return expose(g, Obj(pressPad=pressPad, padPoint=padPoint), Obj(plate=plate), merge(size,
        pad=Obj(width=size.w - 0.004, depth=size.d - 0.004, travel=travel), use=Obj(viewingDistance=[0.5, 0.65, 0.75],
        hands=1, posture="index finger glides 20-60 mm, then taps or presses")))

def createRemoteControl(K=undefined, parent=undefined, opts=undefined, *_):
    """Infrared remote lying on its back, sender toward -Z, thumb reaching the middle keys."""
    if opts is undefined:
        opts = Obj()
    name = uid("RemoteControl", opts.name)
    g = seat(K.anchor(parent, name), opts)
    m = stock(K)
    size = Obj(w=0.048, d=0.19, h=0.0236)
    standing(K, g, m.charcoal, f"{text(name)}.body", [Obj(y=0, w=0.036, d=0.176, r=0.012), Obj(y=0.004, w=0.045,
        d=0.187, r=0.014), Obj(y=0.012, w=size.w, d=size.d, r=0.015), Obj(y=0.0185, w=0.0465, d=0.1885, r=0.014),
        Obj(y=0.0205, w=0.043, d=0.185, r=0.012)], Obj(crease=0.8))
    K.box(g, m.black, 0, 0.0125, -size.d / 2 + 0.0004, 0.026, 0.0075, 0.0022).name = f"{text(name)}.sender"
    node = K.anchor(g, f"{text(name)}.keyNode", 0, 0.0204, -0.0125)
    field = createKeyField(K, node, name, Obj(layout="remote", pitch=[0.0125, 0.0128], travel=0.0012, cap=0.0031,
        gap=0.0046, shape="round", colour="#8E897E", dark="#5F5B53", accents=[[0, 0]], roughness=0.75))
    tagProp(g, merge(Obj(id=name, held=bool(opts.held), com="measured"), bodySpec(g,
        DEVICE_VARIANTS["device.remote_control_1995"])))
    tagAnchors(g, Obj(keyPlane=field.frame, grips=Obj(at=[0, 0, 0.03], y=[0, 0, -1], z=[0, -1, 0], radius=size.w / 2,
        length=0.09, hands=1, role="operate", handPose="cup_cradle", name="cradle")))
    beam = K.anchor(g, f"{text(name)}.beam", 0, 0.0125, -size.d / 2)
    beam.rotation.y = PI
    return expose(g, field.api, Obj(beam=beam, keys=field.mesh), merge(size, keyboard=field.info,
        use=Obj(viewingDistance=[2, 2.8, 4], hands=1,
        posture="arm raised 20-40 degrees, thumb on the keys, gaze on the screen rather than the remote")))

DEVICES_CATALOG = freeze_data(Obj(createKeyboard=createKeyboard, createPortableTypewriter=createPortableTypewriter,
    createLaptop=createLaptop, createHandheld=createHandheld, createDeskTelephone=createDeskTelephone,
    createMouse=createMouse, createTrackpad=createTrackpad, createRemoteControl=createRemoteControl))

# Citations used by the device rows on top of the shared registry.
DEVICE_SOURCES = freeze_data(Obj(TERMINAL1978="Maker's technical manual for a 24 by 80 character video terminal (1978), chapter 1",
    DIN2111="DIN 2111 (1927), Office machines: keyboard units of 19 mm plus or minus 1 mm, horizontal and vertical",
    LEE2009="Lee, D. L. et al. (2009), Finger force during typing on keyswitches of 2.5 to 3.5 mm travel",
    MUSEUM1982="University computing-museum data sheet for a 1982 home computer (404 x 216 x 75 mm, 1.82 kg)",
    SPRINGBOARD="Maker's product page for a buckling-spring keyboard (455 x 180 x 50 mm, 1.6 kg)",
    LOWPROFILE="Retailer specification for a compact aluminium keyboard (278.9 x 114.9 mm, 0.239 kg)",
    NOTEBOOK1991="Maker's specification for a 1991 notebook computer (279 x 216 x 46 mm, 2.3 kg)",
    NOTEBOOK2025="Maker's specification for a 13.6-inch notebook computer (2025: 304 x 215 x 11.3 mm, 1.24 kg, 500 cd/m^2)",
    VAM1227137="Victoria and Albert Museum, item O1227137: tablet computer, 2010 (dimensions, 0.68 kg)",
    TABLET2025="Maker's specification for an 11-inch tablet (2025: 179.5 x 248.6 x 7 mm, 0.477 kg, 500 cd/m^2)",
    PHONE2000="Phone specification databases, keypad bar phone announced in 2000 (113 x 48 x 22 mm, 133 g, 84 x 48 pixels)",
    PHONE2007="Encyclopaedia entry for a 3.5-inch touchscreen phone of 2007 (115 x 61 x 11.6 mm, 135 g)",
    PHONE2024="Maker's specification for a 6.3-inch slab phone (2024: 149.6 x 71.5 x 8.25 mm, 199 g, 1000 cd/m^2 typical)",
    MOMA1937="The Museum of Modern Art, New York, object 292711: desk telephone, 1937 (14 x 23.5 x 19.1 cm)",
    MOUSE2012="Maker's product page for a slim wireless mouse (115 x 63.3 x 36.2 mm, 0.06 kg)"))

def deviceRow(opts):
    id = opts.id
    size = opts.size
    kg = opts.kg
    lo = opts.lo
    if lo is undefined:
        lo = kg * 0.8
    hi = opts.hi
    if hi is undefined:
        hi = kg * 1.25
    dimBasis = opts.dimBasis
    massBasis = opts.massBasis
    dimSrc = opts.dimSrc
    massSrc = opts.massSrc
    src = opts.src
    family = opts.family
    if family is undefined:
        family = "device"
    body = opts.body
    range_ = opts.range
    row = omit(opts, "id", "size", "kg", "lo", "hi", "dimBasis", "massBasis", "dimSrc", "massSrc", "src", "family",
        "body", "range")
    return merge(Obj(status="reconstruction", culture=["international"]), row, id=id, family=family,
        dims=merge(Obj(w=size.w, d=size.d, h=size.h, basis=dimBasis, src=js_at(src, 0) if nil(dimSrc) else dimSrc),
        Obj(range=range_) if range_ else Obj()), mass=Obj(value=kg, lo=lo, hi=hi, basis=massBasis, src=js_at(src,
        0) if nil(massSrc) else massSrc), src=src, body=merge(Obj(fallback="abs"), body))

# Variant rows. Phones and tablets lie on their backs, as the desk convention asks, so they sit in
# the `device` family instead of `screen.handheld`, whose band describes them standing up.
DEVICE_VARIANTS = defineVariants([deviceRow(Obj(id="device.terminal_keyboard_1978", label="Detached terminal keyboard",
    factory="createKeyboard", options=Obj(variant="terminal_keyboard_1978"), anchors=["keyPlane"], eraStart=1975,
    eraEnd=1986, culture=["american"], style="wedge_terminal", size=KEYBOARDS["device.terminal_keyboard_1978"].size,
    range=Obj(h=[0.072, 0.092]), kg=2, dimBasis="spec", massBasis="spec", src=["TERMINAL1978", "DIN2111"],
    materials=["abs", "steel"], body=Obj(mesh=Obj(case=Obj(density=302), foot=Obj(material="rubber"))))),
    deviceRow(Obj(id="device.home_computer_1982", label="Home computer built into its keyboard",
    factory="createKeyboard", options=Obj(variant="home_computer_1982"), anchors=["keyPlane"], eraStart=1980,
    eraEnd=1994, culture=["american", "european"], style="wedge_case", size=KEYBOARDS["device.home_computer_1982"].size,
    kg=1.82, dimBasis="rec", massBasis="rec", src=["MUSEUM1982", "DIN2111"], materials=["abs", "steel"],
    body=Obj(mesh=Obj(case=Obj(density=378), foot=Obj(material="rubber"))))),
    deviceRow(Obj(id="device.office_keyboard_1987", label="Full-size mechanical office keyboard",
    factory="createKeyboard", options=Obj(variant="office_keyboard_1987"), anchors=["keyPlane"], eraStart=1985,
    eraEnd=None, culture=["american"], style="two_tone", size=KEYBOARDS["device.office_keyboard_1987"].size, kg=1.6,
    dimBasis="spec", massBasis="spec", src=["SPRINGBOARD", "DIN2111"], materials=["abs", "steel"],
    body=Obj(mesh=Obj(case=Obj(density=515), foot=Obj(material="rubber"))))),
    deviceRow(Obj(id="device.low_profile_keyboard_2015", label="Compact low-profile keyboard", factory="createKeyboard",
    options=Obj(variant="low_profile_keyboard_2015"), anchors=["keyPlane"], eraStart=2007, eraEnd=None,
    style="thin_deck", size=KEYBOARDS["device.low_profile_keyboard_2015"].size, kg=0.239, dimBasis="spec",
    massBasis="spec", src=["LOWPROFILE"], materials=["aluminium", "abs"], body=Obj(mesh=Obj(case=Obj(density=932),
    foot=Obj(material="rubber"))))), deviceRow(Obj(id="device.portable_typewriter_1935", form="desktop",
    label="Portable four-bank typewriter", factory="createPortableTypewriter", anchors=["keyPlane", "handle"],
    eraStart=1925, eraEnd=1975, culture=["american", "european"], style="enamel_portable", size=Obj(w=0.36, d=0.314,
    h=0.21), range=Obj(w=[0.3, 0.42], d=[0.28, 0.36], h=[0.13, 0.42]), kg=5.2, lo=4, hi=7, dimBasis="est",
    massBasis="est", src=["ASSUMED", "DIN2111"], materials=["steel", "aluminium", "rubber", "paper", "bakelite"],
    body=Obj(mesh=Obj(tray=Obj(density=900), hood=Obj(density=700), cheek=Obj(density=900),
    keys=Obj(material="bakelite"), foot=Obj(material="rubber"), platen=Obj(material="rubber"),
    twirler=Obj(material="bakelite"), sheet=Obj(material="paper", fill=0.12))))), deviceRow(Obj(id="screen.laptop_1991",
    family="screen", form="laptop", label="Early notebook with a trackball", factory="createLaptop",
    options=Obj(variant="laptop_1991"), eraStart=1990, eraEnd=1996, culture=["american", "japanese"],
    style="grey_clamshell", size=LAPTOPS["screen.laptop_1991"].size, kg=2.3, dimBasis="spec", massBasis="spec",
    src=["NOTEBOOK1991", "LEE2009"], materials=["abs", "sodaGlass", "steel"], body=Obj(mesh=Obj(base=Obj(density=910),
    lidShell=Obj(density=600), foot=Obj(material="rubber"), ball=Obj(material="polystyrene"),
    faceplate=Obj(material="sodaGlass"), barrel=Obj(material="steel", fill=0.3))))),
    deviceRow(Obj(id="screen.laptop_2025", family="screen", form="laptop", label="Thin aluminium notebook",
    factory="createLaptop", options=Obj(variant="laptop_2025"), eraStart=2012, eraEnd=None, style="thin_clamshell",
    size=LAPTOPS["screen.laptop_2025"].size, kg=1.24, dimBasis="spec", massBasis="spec", src=["NOTEBOOK2025"],
    materials=["aluminium", "sodaGlass"], body=Obj(mesh=Obj(base=Obj(density=1877), lidShell=Obj(density=1300),
    foot=Obj(material="rubber"), faceplate=Obj(material="sodaGlass"), pad=Obj(material="sodaGlass"),
    barrel=Obj(material="steel", fill=0.3))))), deviceRow(Obj(id="device.keypad_phone_2000", form="pocket",
    label="Bar phone with a rubber keypad", factory="createHandheld", options=Obj(variant="keypad_phone_2000"),
    anchors=["screen", "keyPlane", "grips"], eraStart=1998, eraEnd=2008, culture=["european", "international"],
    style="pebble_bar", size=HANDHELDS["device.keypad_phone_2000"].size, kg=0.133, dimBasis="spec", massBasis="spec",
    src=["PHONE2000"], materials=["abs", "polycarbonate"], body=Obj(mesh=Obj(body=Obj(density=1363))))),
    deviceRow(Obj(id="device.touch_phone_2007", form="pocket", label="Early touchscreen phone",
    factory="createHandheld", options=Obj(variant="touch_phone_2007"), anchors=["screen", "grips"], eraStart=2007,
    eraEnd=2011, style="round_slab", size=HANDHELDS["device.touch_phone_2007"].size, kg=0.135, dimBasis="spec",
    massBasis="spec", src=["PHONE2007"], materials=["aluminium", "sodaGlass"], body=Obj(mesh=Obj(body=Obj(density=1639),
    faceplate=Obj(material="sodaGlass"))))), deviceRow(Obj(id="device.slab_phone_2024", form="pocket",
    label="Edge-to-edge slab phone", factory="createHandheld", options=Obj(variant="slab_phone_2024"),
    anchors=["screen", "grips"], eraStart=2017, eraEnd=None, style="thin_bezel",
    size=HANDHELDS["device.slab_phone_2024"].size, kg=0.199, dimBasis="spec", massBasis="spec", src=["PHONE2024"],
    materials=["aluminium", "sodaGlass"], body=Obj(mesh=Obj(body=Obj(density=2178), faceplate=Obj(material="sodaGlass"),
    island=Obj(material="sodaGlass"))), note="Height includes 1.25 mm of lens housing")),
    deviceRow(Obj(id="device.tablet_2010", label="First-generation tablet", factory="createHandheld",
    options=Obj(variant="tablet_2010"), anchors=["screen", "grips"], eraStart=2010, eraEnd=2014, style="wide_bezel",
    size=HANDHELDS["device.tablet_2010"].size, kg=0.68, dimBasis="rec", massBasis="rec", src=["VAM1227137"],
    materials=["aluminium", "sodaGlass"], body=Obj(mesh=Obj(body=Obj(density=1067),
    faceplate=Obj(material="sodaGlass"))))), deviceRow(Obj(id="device.tablet_2025", label="Eleven-inch tablet",
    factory="createHandheld", options=Obj(variant="tablet_2025"), anchors=["screen", "grips"], eraStart=2018,
    eraEnd=None, style="narrow_bezel", size=HANDHELDS["device.tablet_2025"].size, kg=0.477, dimBasis="spec",
    massBasis="spec", src=["TABLET2025"], materials=["aluminium", "sodaGlass"],
    body=Obj(mesh=Obj(body=Obj(density=1404), faceplate=Obj(material="sodaGlass"))))),
    deviceRow(Obj(id="device.dial_telephone_1937", form="desktop", label="Desk telephone with a finger dial",
    factory="createDeskTelephone", options=Obj(variant="dial_telephone_1937"), anchors=["handle"], eraStart=1930,
    eraEnd=1970, culture=["american", "european"], style="moulded_pyramid", size=Obj(w=0.203, d=0.191, h=0.118), kg=2.3,
    lo=1.6, hi=3.2, dimBasis="rec", massBasis="est", massSrc="ASSUMED", src=["MOMA1937", "ASSUMED"],
    materials=["bakelite", "steel", "porcelain"], body=Obj(mesh=Obj(body=Obj(density=944),
    prong=Obj(material="bakelite"), dialPlate=Obj(material="bakelite"), foot=Obj(material="rubber")),
    fallback="bakelite"),
    note="The recorded 23.5 cm width and 14 cm height include the handset, which is a prop of its own")),
    deviceRow(Obj(id="device.push_button_telephone_1975", form="desktop", label="Desk telephone with push buttons",
    factory="createDeskTelephone", options=Obj(variant="push_button_telephone_1975"), anchors=["keyPlane"],
    eraStart=1963, eraEnd=1995, culture=["american", "european"], style="ivory_wedge", size=Obj(w=0.213, d=0.215,
    h=0.092), kg=1.3, lo=0.9, hi=1.9, dimBasis="assumed", massBasis="assumed", src=["ASSUMED"], materials=["abs",
    "steel"], body=Obj(mesh=Obj(body=Obj(density=418), skirt=Obj(material="steel", fill=0.14),
    fasciaBezel=Obj(material="aluminium"), foot=Obj(material="rubber"))))), deviceRow(Obj(id="device.telephone_handset",
    label="Telephone handset", factory="createDeskTelephone", options=Obj(variant="dial_telephone_1937"),
    anchors=["grips"], eraStart=1930, eraEnd=1995, culture=["american", "european"], style="cradle_handset",
    size=Obj(w=0.213, d=0.051, h=0.0585), range=Obj(w=[0.19, 0.24], d=[0.044, 0.06], h=[0.045, 0.07]), kg=0.24, lo=0.16,
    hi=0.5, dimBasis="assumed", massBasis="assumed", src=["ASSUMED"], materials=["bakelite"],
    body=Obj(fallback="bakelite"))), deviceRow(Obj(id="device.block_mouse_1985", form="pocket",
    label="Two-button block mouse", factory="createMouse", options=Obj(variant="block_mouse_1985"), anchors=["grips"],
    eraStart=1983, eraEnd=1995, culture=["american"], style="beige_block", size=MICE["device.block_mouse_1985"].size,
    kg=0.11, lo=0.07, hi=0.16, dimBasis="assumed", massBasis="assumed", src=["ASSUMED"], materials=["abs", "steel",
    "rubber"], body=Obj(mesh=Obj(body=Obj(density=645), base=Obj(density=645), glide=Obj(material="rubber"),
    strainBoot=Obj(material="rubber"))))), deviceRow(Obj(id="device.contour_mouse_2012", label="Contoured wheel mouse",
    factory="createMouse", options=Obj(variant="contour_mouse_2012"), anchors=["grips"], eraStart=2002, eraEnd=None,
    style="contoured", size=MICE["device.contour_mouse_2012"].size, kg=0.06, dimBasis="spec", massBasis="spec",
    src=["MOUSE2012"], materials=["abs", "rubber"], body=Obj(mesh=Obj(body=Obj(density=358),
    wheelHub=Obj(material="aluminium"), wheelTrim=Obj(material="aluminium"), glide=Obj(material="rubber"),
    tyre=Obj(material="rubber"))))), deviceRow(Obj(id="device.trackpad_2015", label="Glass desktop trackpad",
    factory="createTrackpad", anchors=["keyPlane"], eraStart=2010, eraEnd=None, style="glass_wedge", size=Obj(w=0.16,
    d=0.1149, h=0.0109), kg=0.23, lo=0.16, hi=0.3, dimBasis="est", massBasis="est", src=["LOWPROFILE", "ASSUMED"],
    massSrc="ASSUMED", materials=["aluminium", "sodaGlass"], body=Obj(mesh=Obj(case=Obj(density=1649),
    pad=Obj(material="sodaGlass"), foot=Obj(material="rubber"))))), deviceRow(Obj(id="device.remote_control_1995",
    form="pocket", label="Infrared remote control", factory="createRemoteControl", anchors=["keyPlane", "grips"],
    eraStart=1985, eraEnd=None, style="button_grid", size=Obj(w=0.048, d=0.19, h=0.0236), kg=0.13, lo=0.08, hi=0.18,
    dimBasis="assumed", massBasis="assumed", src=["ASSUMED"], materials=["abs", "rubber"],
    body=Obj(mesh=Obj(body=Obj(density=733), keys=Obj(material="rubber")))))], Obj(sources=DEVICE_SOURCES))
