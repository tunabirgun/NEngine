# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/brush_lettering.js. Do not edit.
"""NEngine Brush Lettering

Letters built the way a sign painter builds them: from strokes of a brush, not from a font.

  strokeCaps('BAKERY', { hand: 'quick', cap: 0.2 })   upright capitals, one flat-brush stroke per limb
  strokeScript('Bakery', { cap: 0.2 })                joined writing, thick on the way down and thin on the way up

Both return a line `{ width, cap, strokes }` in metres with the baseline at v = 0, v downwards and u from 0.
`brushStrokes` paints it with the marks of the bristles, `sweepShade` lays a block shade behind it and
`strokeContours` gives plain outlines. Accents, dots and cedillas are strokes of their own and are set from
the Unicode decomposition of a letter, so every language written with A to Z and marks is covered.
"""
import math
from ...js import (Obj, RangeError, Regex, Set, at as js_at, char_code, concat, default, div, fields, fill as js_fill,
    filter_with, find_with, flat, freeze_data, get, has_own, irange, join, keys, length, map_with, merge, nil,
    normalize, omit, pairs, power, put as js_put, rem, reverse, sign as js_sign, slice_of, take, text as js_text,
    to_string, truthy, undefined)
from .raster import (stream, noise, shade, blend, area, ellipse)

cos = math.cos
sin = math.sin
hypot = math.hypot
max_ = max
min_ = min
abs_ = abs
ceil = math.ceil
sign = js_sign

def bend(p=undefined, r=undefined, n=undefined, *_):
    """Corners of a polyline turned into short curves of radius r."""
    if n is undefined:
        n = 6
    out = [p[0]]
    for i in range(1, len(p) - 1):
        ax, ay = take(js_at(p, i - 1), 2)
        bx, by = take(p[i], 2)
        cx, cy = take(p[i + 1], 2)
        before = hypot(bx - ax, by - ay)
        after = hypot(cx - bx, cy - by)
        q = min_(r, before / 2, after / 2)
        s = [bx + div((ax - bx) * q, before), by + div((ay - by) * q, before)]
        e = [bx + div((cx - bx) * q, after), by + div((cy - by) * q, after)]
        for k in irange(0, n, last=True):
            t = div(k, n)
            a = 1 - t
            out.append([a * a * s[0] + 2 * a * t * bx + t * t * e[0], a * a * s[1] + 2 * a * t * by + t * t * e[1]])
    out.append(p[len(p) - 1])
    return out

def through(p, n=10):
    """Smooth line through points."""
    out = []
    for i in range(len(p) - 1):
        a = js_at(p, max_(0, i - 1))
        b = p[i]
        c = js_at(p, i + 1)
        d = js_at(p, min_(len(p) - 1, i + 2))
        for k in irange(n):
            t = div(k, n)
            def f(j=undefined, *_):
                return 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j]
                    - a[j] - 3 * c[j] + d[j]) * t ** 3)
            out.append([f(0), f(1)])
    return [*out, p[len(p) - 1]]

# The hands of six painters. All lengths are shares of the height of a capital.
#
#   W      width between the outer centre lines of a letter such as H
#   s      width of the brush
#   r      radius of the shoulders
#   slant  lean of the uprights
#   dance  unevenness: 0 ruled, 1 a practised hand at speed, 2 somebody who seldom paints letters
#   gap    space between two letters
#   flatA  A with a flat top instead of a point
hands = Obj(quick=Obj(W=0.42, s=0.2, r=0.15, slant=0.05, dance=0.9, gap=0.17), square=Obj(W=0.46, s=0.19, r=0.12,
    slant=0, dance=0.25, gap=0.16), narrow=Obj(W=0.29, s=0.15, r=0.13, slant=0, dance=0.15, gap=0.135), wide=Obj(W=0.72,
    s=0.2, r=0.3, slant=0, dance=0.1, gap=0.17, flatA=True), leaning=Obj(W=0.38, s=0.17, r=0.14, slant=0.2, dance=0.4,
    gap=0.16), homemade=Obj(W=0.44, s=0.13, r=0.22, slant=0.03, dance=2.2, gap=0.2))
# Keys of the painters' hands; `script` is the joined writing.
HAND_KEYS = freeze_data([*keys(hands), "script"])

def registerHand(key, numbers):
    """Adds a hand for `strokeCaps`; numbers as in the built-in ones."""
    if has_own(hands, key) or key == "script":
        raise RangeError(f"registerHand: \"{js_text(key)}\" exists already")
    h = merge(hands.square, numbers)
    for k, lo, hi in [["W", 0.15, 1.5], ["s", 0.04, 0.4], ["r", 0, 1], ["slant", -0.6, 0.6], ["dance", 0, 4], ["gap",
            0.02, 1]]:
        if not (h[k] >= lo and h[k] <= hi):
            raise RangeError(f"registerHand: {js_text(k)} must lie within {js_text(lo)} and {js_text(hi)} (got {js_text(h[k])})")
    hands[key] = h
    return key

def handOf(key):
    if not has_own(hands, key):
        raise RangeError(f"lettering: unknown hand \"{js_text(key)}\" (expected {join(keys(hands), ", ")} or script)")
    return hands[key]

# Capitals, figures and signs as centre lines: [advance, parts], y upwards, capital height 1, o the numbers of a hand.
# A part is a list of points, `{ dot: [x, y] }`, or `{ l: points, k: share of the brush }`.
def A(o=undefined, m=undefined, *_):
    A = o.W * 1.16
    return [A, [bend([[0, 0], [A * 0.24, m.t], [A * 0.76, m.t], [A, 0]], 0.1), [[A * 0.12, 0.3], [A * 0.88,
        0.3]]] if o.flatA else [[[0, 0], [A * 0.47, 1]], [[A * 0.53, 1], [A, 0]], [[A * 0.17, 0.29], [A * 0.83, 0.29]]]]

def M(o, m, *_):
    M = o.W * 1.42
    return [M, [m.V(0), m.V(M), [[o.s * 0.1, 0.98], [M / 2, 0.26]], [[M / 2, 0.26], [M - o.s * 0.1, 0.98]]]]

def N(o=undefined, m=undefined, *_):
    N = o.W * 1.06
    return [N, [m.V(0), m.V(N), [[o.s * 0.12, 0.98], [N - o.s * 0.12, 0.02]]]]

def V(o=undefined, *_):
    A = o.W * 1.16
    return [A, [[[0, 1], [A / 2, 0.02]], [[A / 2, 0.02], [A, 1]]]]

def W(o, *_):
    A = o.W * 1.72
    return [A, [[[0, 1], [A * 0.27, 0.02]], [[A * 0.27, 0.02], [A * 0.5, 0.86]], [[A * 0.5, 0.86], [A * 0.73, 0.02]],
        [[A * 0.73, 0.02], [A, 1]]]]

def X(o, *_):
    A = o.W * 1.1
    return [A, [[[0, 1], [A, 0]], [[A, 1], [0, 0]]]]

def Y(o, m=undefined, *_):
    A = o.W * 1.16
    return [A, [[[0, 1], [A / 2, 0.42]], [[A, 1], [A / 2, 0.42]], m.V(A / 2, 0, 0.46)]]

def fn(o=undefined, m=undefined, *_):
    W = o.W
    H = W / 2
    return [W, [m.R([[H, m.t], [W * 0.95, m.t], [W * 0.95, m.mid], [W * 0.05, m.mid], [W * 0.05, m.t], [H, m.t]]),
        m.R([[H, m.mid], [W, m.mid], [W, m.b], [0, m.b], [0, m.mid], [H, m.mid]])]]

def fn_2(o=undefined, *_):
    W = o.W * 1.5
    q = o.W * 0.2
    def c(x, y):
        return Obj(l=concat(ellipse(x, y, q, q * 1.15, 14)[0], [[x + q, y]]), k=0.62)
    return [W, [Obj(l=[[W * 0.2, 0], [W * 0.8, 1]], k=0.7), c(q, 0.74), c(W - q, 0.26)]]

def fn_3(o=undefined, m=undefined, *_):
    W = o.W * 1.12
    return [W, [m.R([[W, 0], [W * 0.14, 0.7], [W * 0.14, m.t], [W * 0.74, m.t], [W * 0.74, 0.64], [0, 0.42], [0, m.b],
        [W * 0.7, m.b], [W * 0.98, 0.42]])]]

def fn_4(o=undefined, m=undefined, *_):
    W = o.W * 1.02
    return [W, [m.R([[W * 0.26, 1], [W * 0.26, m.b], [W * 0.62, m.b], [W, 0.4]]), Obj(l=[[-W * 0.08, 0.36], [W * 0.74,
        0.56]], k=0.5), Obj(l=[[-W * 0.08, 0.58], [W * 0.74, 0.78]], k=0.5)]]
CAPS = Obj({"A": A, "B": lambda o=undefined, m=undefined, *_: [o.W, [m.V(0), m.bow(m.t, m.mid, o.W * 0.93), m.bow(m.mid,
    m.b)]], "C": lambda o=undefined, m=undefined, *_: [o.W, [m.R([[o.W, 0.7], [o.W, m.t], [0, m.t], [0, m.b], [o.W,
    m.b], [o.W, 0.3]])]], "D": lambda o=undefined, m=undefined, *_: [o.W, [m.V(0), m.bow(m.t, m.b)]],
    "E": lambda o=undefined, m=undefined, *_: [o.W * 0.86, [m.V(0), [[0, m.t], [o.W * 0.86, m.t]], [[0, m.mid],
    [o.W * 0.74, m.mid]], [[0, m.b], [o.W * 0.9, m.b]]]], "F": lambda o=undefined, m=undefined, *_: [o.W * 0.82,
    [m.V(0), [[0, m.t], [o.W * 0.86, m.t]], [[0, m.mid - 0.03], [o.W * 0.72, m.mid - 0.03]]]], "G": lambda o=undefined,
    m=undefined, *_: [o.W, [m.R([[o.W, 0.72], [o.W, m.t], [0, m.t], [0, m.b], [o.W, m.b], [o.W, 0.44], [o.W * 0.52,
    0.44]])]], "H": lambda o=undefined, m=undefined, *_: [o.W, [m.V(0), m.V(o.W), [[0, m.mid], [o.W, m.mid]]]],
    "I": lambda o=undefined, m=undefined, *_: [0, [m.V(0)]], "J": lambda o=undefined, m=undefined, *_: [o.W * 0.8,
    [m.R([[o.W * 0.8, 1], [o.W * 0.8, m.b], [0, m.b], [0, 0.28]])]], "K": lambda o=undefined, m=undefined, *_: [o.W,
    [m.V(0), [[o.W * 1.02, 1], [o.s * 0.2, 0.4]], [[o.W * 0.3, 0.58], [o.W * 1.06, 0]]]], "L": lambda o=undefined,
    m=undefined, *_: [o.W * 0.8, [m.V(0), [[0, m.b], [o.W * 0.84, m.b]]]], "M": M, "N": N, "O": lambda o=undefined,
    m=undefined, *_: [o.W, [m.ring]], "P": lambda o, m=undefined, *_: [o.W, [m.V(0), m.bow(m.t, 0.42)]],
    "Q": lambda o=undefined, m=undefined, *_: [o.W, [m.ring, [[o.W * 0.56, 0.3], [o.W * 1.12, -0.04]]]], "R": lambda o,
    m=undefined, *_: [o.W, [m.V(0), m.bow(m.t, 0.46), [[o.W * 0.42, 0.46], [o.W * 1.04, 0]]]], "S": lambda o=undefined,
    m=undefined, *_: [o.W, [m.R([[o.W, 0.74], [o.W, m.t], [0, m.t], [0, m.mid + 0.02], [o.W, m.mid - 0.02], [o.W, m.b],
    [0, m.b], [0, 0.26]])]], "T": lambda o=undefined, m=undefined, *_: [o.W * 1.02, [m.V(o.W * 0.51), [[-o.s * 0.2,
    m.t], [o.W * 1.02 + o.s * 0.2, m.t]]]], "U": lambda o=undefined, m=undefined, *_: [o.W, [m.R([[0, 1], [0, m.b],
    [o.W, m.b], [o.W, 1]])]], "V": V, "W": W, "X": X, "Y": Y, "Z": lambda o, m=undefined, *_: [o.W, [[[0, m.t], [o.W,
    m.t]], [[o.W * 0.8, m.t], [o.W * 0.2, m.b]], [[0, m.b], [o.W, m.b]]]], "0": lambda o=undefined, m=undefined,
    *_: [o.W * 0.92, [m.R([[o.W * 0.46, m.t], [o.W * 0.92, m.t], [o.W * 0.92, m.b], [0, m.b], [0, m.t], [o.W * 0.46,
    m.t]])]], "1": lambda o=undefined, m=undefined, *_: [o.W * 0.3, [m.V(o.W * 0.3), [[-o.W * 0.14, 0.7], [o.W * 0.26,
    0.88]]]], "2": lambda o=undefined, m=undefined, *_: [o.W, [m.R([[0, 0.7], [0, m.t], [o.W, m.t], [o.W, 0.56], [0,
    m.b + 0.02]]), [[-o.s * 0.1, m.b], [o.W, m.b]]]], "3": lambda o=undefined, m=undefined, *_: [o.W, [m.R([[0, 0.74],
    [0, m.t], [o.W * 0.95, m.t], [o.W * 0.95, m.mid], [o.W * 0.4, m.mid]]), m.R([[o.W * 0.4, m.mid], [o.W, m.mid], [o.W,
    m.b], [0, m.b], [0, 0.26]])]], "4": lambda o=undefined, m=undefined, *_: [o.W, [[[o.W * 0.62, 1], [0, 0.3]], [[0,
    0.3], [o.W * 1.12, 0.3]], m.V(o.W * 0.72, 0, 0.62)]], "5": lambda o=undefined, m=undefined, *_: [o.W, [[[0.02, m.t],
    [o.W, m.t]], [[0.02, m.t], [0.02, 0.52]], m.R([[0.02, 0.58], [o.W, 0.58], [o.W, m.b], [0, m.b], [0, 0.24]])]],
    "6": lambda o=undefined, m=undefined, *_: [o.W, [m.R([[o.W * 0.95, 0.78], [o.W * 0.95, m.t], [0, m.t], [0, m.b],
    [o.W, m.b], [o.W, 0.55], [0, 0.55]])]], "7": lambda o=undefined, m=undefined, *_: [o.W, [[[0, m.t], [o.W, m.t]],
    [[o.W, m.t], [o.W * 0.3, 0]]]], "8": fn, "9": lambda o=undefined, m=undefined, *_: [o.W, [m.R([[o.W * 0.05, 0.22],
    [o.W * 0.05, m.b], [o.W, m.b], [o.W, m.t], [0, m.t], [0, 0.45], [o.W, 0.45]])]], ".": lambda o=undefined, *_: [0,
    [Obj(dot=[0, o.s * 0.45])]], ":": lambda o=undefined, *_: [0, [Obj(dot=[0, o.s * 0.5]), Obj(dot=[0, 0.55])]],
    "·": lambda *_: [0, [Obj(dot=[0, 0.5])]], ",": lambda o=undefined, *_: [0, [Obj(l=[[o.s * 0.1, o.s * 0.4],
    [-o.s * 0.3, -o.s * 0.8]], k=0.7)]], "'": lambda o=undefined, *_: [0, [Obj(l=[[o.s * 0.1, 1], [-o.s * 0.15, 0.74]],
    k=0.75)]], "!": lambda o=undefined, m=undefined, *_: [0, [m.V(0, 0.32, 1), Obj(dot=[0, o.s * 0.45])]],
    "?": lambda o=undefined, m=undefined, *_: [o.W * 0.9, [m.R([[0, 0.74], [0, m.t], [o.W * 0.9, m.t], [o.W * 0.9,
    0.54], [o.W * 0.45, 0.5], [o.W * 0.45, 0.32]]), Obj(dot=[o.W * 0.45, o.s * 0.45])]], "-": lambda o=undefined,
    m=undefined, *_: [o.W * 0.55, [[[0, m.mid], [o.W * 0.55, m.mid]]]], "+": lambda o=undefined, m=undefined,
    *_: [o.W * 0.9, [[[0, 0.48], [o.W * 0.9, 0.48]], m.V(o.W * 0.45, 0.48 - o.W * 0.45, 0.48 + o.W * 0.45)]],
    "/": lambda o=undefined, *_: [o.W * 0.7, [[[0, 0], [o.W * 0.7, 1]]]], "%": fn_2, "&": fn_3, "(": lambda o=undefined,
    *_: [o.W * 0.34, [through([[o.W * 0.34, 1.02], [0, 0.72], [0, 0.26], [o.W * 0.34, -0.04]], 6)]],
    ")": lambda o=undefined, *_: [o.W * 0.34, [through([[0, 1.02], [o.W * 0.34, 0.72], [o.W * 0.34, 0.26], [0, -0.04]],
    6)]], "₺": fn_4, "€": lambda o=undefined, m=undefined, *_: [o.W, [m.R([[o.W, 0.74], [o.W, m.t], [0, m.t], [0, m.b],
    [o.W, m.b], [o.W, 0.26]]), Obj(l=[[-o.W * 0.28, 0.41], [o.W * 0.6, 0.41]], k=0.6), Obj(l=[[-o.W * 0.28, 0.6],
    [o.W * 0.6, 0.6]], k=0.6)]], " ": lambda o=undefined, *_: [o.W * 0.42, []]})
FIGURES = Set("0123456789.:·,'!?-+/%&()₺€")

def measuresOf(o):
    """Lines a letter is made of, for the numbers of one hand: t and b the centres of the top and foot stroke, mid the waist."""
    t = 1 - o.s / 2
    b = o.s / 2
    W = o.W
    mid = 0.52
    def R(p, *_):
        return bend(p, o.r)
    def V(x=undefined, y0=undefined, y1=undefined, *_):
        if y0 is undefined:
            y0 = 0
        if y1 is undefined:
            y1 = 1
        return [[x, y0], [x, y1]]
    def bow(y1, y0=undefined, w=undefined, *_):
        if w is undefined:
            w = W
        return R([[0, y1], [w, y1], [w, y0], [0, y0]])
    return Obj(t=t, b=b, mid=mid, R=R, V=V, bow=bow, ring=R([[W / 2, t], [W, t], [W, b], [0, b], [0, t], [W / 2, t]]))

# Marks above and below a letter; x its middle, y the top of its ink, s the brush, low where the letter meets the baseline.
MARKS = Obj({"̀": lambda x=undefined, y=undefined, s=undefined, *_: [Obj(l=[[x - s * 0.55, y + s * 1.35], [x + s * 0.35,
    y + s * 0.5]], k=0.6)], "́": lambda x=undefined, y=undefined, s=undefined, *_: [Obj(l=[[x + s * 0.55, y + s * 1.35],
    [x - s * 0.35, y + s * 0.5]], k=0.6)], "̂": lambda x=undefined, y=undefined, s=undefined, *_: [Obj(l=[[x - s * 0.95,
    y + s * 0.5], [x, y + s * 1.25], [x + s * 0.95, y + s * 0.5]], k=0.5)], "̃": lambda x=undefined, y=undefined,
    s=undefined, *_: [Obj(l=through([[x - s, y + s * 0.62], [x - s * 0.45, y + s * 1.05], [x + s * 0.4, y + s * 0.65],
    [x + s, y + s * 1.1]], 5), k=0.5)], "̄": lambda x=undefined, y=undefined, s=undefined, *_: [Obj(l=[[x - s,
    y + s * 0.8], [x + s, y + s * 0.8]], k=0.5)], "̆": lambda x=undefined, y=undefined, s=undefined,
    *_: [Obj(l=through([[x - s * 0.95, y + s * 1.3], [x - s * 0.5, y + s * 0.78], [x + s * 0.5, y + s * 0.78],
    [x + s * 0.95, y + s * 1.3]], 5), k=0.58)], "̇": lambda x=undefined, y=undefined, s=undefined, *_: [Obj(dot=[x,
    y + s * 0.9])], "̈": lambda x=undefined, y=undefined, s=undefined, *_: [Obj(dot=[x - s * 0.85, y + s * 0.9]),
    Obj(dot=[x + s * 0.85, y + s * 0.9])], "̊": lambda x=undefined, y=undefined, s=undefined,
    *_: [Obj(l=concat(ellipse(x, y + s * 0.95, s * 0.5, s * 0.5, 14)[0], [[x + s * 0.5, y + s * 0.95]]), k=0.36)],
    "̋": lambda x=undefined, y=undefined, s=undefined, *_: [Obj(l=[[x + s * (q + 0.4), y + s * 1.35],
    [x + s * (q - 0.3), y + s * 0.5]], k=0.5) for q in [-0.55, 0.55]], "̌": lambda x=undefined, y=undefined,
    s=undefined, *_: [Obj(l=[[x - s * 0.95, y + s * 1.25], [x, y + s * 0.5], [x + s * 0.95, y + s * 1.25]], k=0.5)],
    "̦": lambda x=undefined, y=undefined, s=undefined, low=undefined, *_: [Obj(l=[[low + s * 0.15, -s * 0.55],
    [low - s * 0.25, -s * 1.35]], k=0.6)], "̧": lambda x=undefined, y=undefined, s=undefined, low=undefined,
    *_: [Obj(l=through([[low, 0.02], [low + s * 0.02, -s * 0.5], [low + s * 0.5, -s * 0.8], [low + s * 0.1, -s * 1.3],
    [low - s * 0.7, -s * 1.2]], 5), k=0.5)], "̨": lambda x=undefined, y=undefined, s=undefined, low=undefined,
    *_: [Obj(l=through([[low + s * 0.6, 0.02], [low + s * 0.2, -s * 0.6], [low + s * 0.5, -s * 1.15], [low + s,
    -s * 1.0]], 5), k=0.5)]})
ROOF = Set(["̂", "̃", "̄", "̆", "̈", "̋", "̌"])

def partsOf(ch):
    base, *marks = normalize(ch, "NFD")
    return Obj(base=base, marks=None if len([m for m in marks if not has_own(MARKS, m)]) else marks)

# Pairs whose open sides are pushed together, as share of the capital height.
PAIRS = [[Regex("^(L[TVYO]|A[VYTCUW]|[VYTW][AO]|F[AI]|R[YTV]|K[OA]|[DO][YA]|Y[OAE])$"), 0.07], [Regex("^[LTVYPW]I$"),
    0.075], [Regex("^E[SCOG]$"), 0.075], [Regex("^[EFLCK][A-Z]$"), 0.035]]

def missingStrokes(hand, text):
    """Characters of `text` that a hand cannot write."""
    if hand != "script":
        handOf(hand)
    table = SCRIPT if hand == "script" else CAPS
    def fn(ch):
        src = partsOf(ch)
        base, marks = src.base, src.marks
        return not truthy(marks) or not (has_own(table, base) or hand == "script" and FIGURES.has(base))
    return filter_with([*Set(normalize(text, "NFC"))], fn)

def refuse(hand, text):
    lost = missingStrokes(hand, text)
    if len(lost):
        raise RangeError(f"lettering: hand \"{js_text(hand)}\" cannot write {", ".join([f"\"{js_text(c)}\" (U+{to_string(char_code(c, 0), 16).upper().rjust(4, "0")})" for c in lost])}")

def finish(strokes=undefined, w=undefined, cap=undefined, opts=undefined, *_):
    """Fits a line into `width`, bends and lifts its baseline and turns shares into metres."""
    width, fill, rise, arch = fields(opts, width=0, fill=False, rise=0, arch=0)
    q = min_(1.4 if fill else 1, div(width, w * cap)) if width else 1
    W = w * cap * q
    for s in strokes:
        s.width = s.w * cap * (0.5 + 0.5 * q)
        def fn(item):
            x, y = take(item, 2)
            u = x * cap * q
            return [u, y * cap - div(rise * u, W) - arch * (1 - (div(2 * u, W) - 1) ** 2)]
        s.pts = [fn(v) for v in s.pts]
    return Obj(width=W, cap=cap, strokes=strokes)

def strokeCaps(text, opts=undefined):
    """One line of capitals.

      hand    key of a painter's hand; any of its numbers can be given beside it
      cap     height of a capital, m
      width   greatest width, m: the line is squeezed into it; with `fill` it is also widened towards it, as painters do
      size    (i, n) => scale of a single letter, for a big first letter or letters that grow
      rise    lift of the baseline from start to end, m; arch: its rise in the middle, m
      dotInside  the dot of İ stays within the height of the capitals, over a shorter stem (default true)
    """
    opts = default(opts, Obj())
    hand = opts.hand
    if hand is undefined:
        hand = "square"
    cap = opts.cap
    if cap is undefined:
        cap = 0.1
    width = opts.width
    if width is undefined:
        width = 0
    fill = opts.fill
    if fill is undefined:
        fill = False
    seed = opts.seed
    if seed is undefined:
        seed = 1
    size = opts.size
    if size is undefined:
        size = None
    rise = opts.rise
    if rise is undefined:
        rise = 0
    arch = opts.arch
    if arch is undefined:
        arch = 0
    dotInside = opts.dotInside
    if dotInside is undefined:
        dotInside = True
    own = omit(opts, "hand", "cap", "width", "fill", "seed", "size", "rise", "arch", "dotInside")
    refuse(hand, text)
    o = merge(handOf(hand), own)
    m = measuresOf(o)
    r = stream(seed + 31)
    strokes = []
    chars = [*normalize(text, "NFC")]
    pen = 0
    for i, ch in enumerate(chars):
        src = partsOf(ch)
        base, marks = src.base, src.marks
        w, body = take(CAPS[base](o, m), 2)
        low = ch == "İ" and dotInside
        parts = [m.V(0, 0, 1 - o.s * 1.35), Obj(dot=[0, 1 - o.s * 0.46], mark=True)] if low else [*body,
            *flat([[merge(p, mark=True, joined=q == "̧" or q == "̨") for p in MARKS[q](w / 2, 1, o.s,
            w / 2)] for q in marks])]
        k = (size(i, len(chars)) if size else 1) * (1 + o.dance * r.range(-0.022, 0.022))
        sw = o.s * (1 + o.dance * r.range(-0.05, 0.05))
        # a wide mark on a narrow letter needs room
        roof = 0 if low or not any(ROOF.has(q) for q in marks) else max_(0, 2.7 * o.s - w - o.s - o.gap)
        pen += roof / 2
        turn = o.dance * r.range(-0.018, 0.018)
        lift = o.dance * r.range(-0.012, 0.012)
        x0 = pen + sw * k / 2
        def at(item=undefined, *_, k=k, x0=x0, turn=turn, lift=lift):
            x, y = take(item, 2)
            X = x * k
            Y = y * k
            return [x0 + X * cos(turn) - Y * sin(turn) + o.slant * Y, -(X * sin(turn) + Y * cos(turn) + lift)]
        for p in parts:
            tag = merge(Obj(i=i), Obj(mark=True, joined=bool(get(p, "joined"))) if get(p, "mark") else Obj())
            if get(p, "dot"):
                x, y = take(get(p, "dot"), 2)
                strokes.append(merge(Obj(pts=[at([x - 0.04 * sw, y - sw * 0.44]), at([x + 0.04 * sw, y + sw * 0.44])],
                    w=sw * k * 1.02), tag))
                continue
            q = default(get(p, "l"), p)
            e = q[len(q) - 1]
            def cut(y, *_):
                return not truthy(get(p, "l")) and (y < 0.05 or y > 0.95)
            strokes.append(merge(Obj(pts=[at(v) for v in q], w=sw * k * default(get(p, "k"), 1), level=[cut(q[0][1]),
                cut(e[1])]), tag))
        next_ = partsOf(chars[i + 1]).base if js_at(chars, i + 1) else ""
        pen += (w + sw) * k + o.gap * (0.7 if ch == " " or next_ == " " else 1) * (1 + o.dance * r.range(-0.16,
            0.16)) + (0.06 if ch == " " else 0) + roof / 2
        def fn(item):
            test = js_at(item, 0)
            return test.test(base + next_)
        pen -= default(get(find_with(PAIRS, fn), 1), 0)
    return finish(strokes, pen - o.gap, cap, Obj(width=width, fill=fill, rise=rise, arch=arch))

# Joined writing: [advance, ...strokes], y upwards, capital 1, small letters 0.5. A letter leaves at a height of 0.13
# (b, o, v and w at 0.38) just inside the next one, so that any two of them join. `top` is the middle of a mark above.
SCRIPT = Obj({"a": [0.52, [[0.4, 0.4], [0.3, 0.5], [0.12, 0.44], [0.04, 0.22], [0.12, 0.03], [0.26, 0.08], [0.4, 0.34]],
    [[0.42, 0.51], [0.37, 0.2], [0.42, 0.02], [0.56, 0.13]]], "b": [0.46, [[0, 0.1], [0.2, 0.55], [0.26, 0.92], [0.17,
    0.98], [0.1, 0.7], [0.07, 0.2], [0.17, 0.01], [0.32, 0.12], [0.34, 0.4], [0.3, 0.44], [0.36, 0.36], [0.5, 0.38]]],
    "c": [0.4, [[0.36, 0.39], [0.3, 0.49], [0.15, 0.45], [0.05, 0.22], [0.14, 0.02], [0.28, 0.02], [0.44, 0.13]]],
    "d": [0.54, [[0.4, 0.4], [0.28, 0.5], [0.1, 0.42], [0.04, 0.2], [0.13, 0.02], [0.28, 0.1], [0.42, 0.4]], [[0.5, 1],
    [0.4, 0.3], [0.43, 0.03], [0.58, 0.13]]], "e": [0.4, [[0, 0.13], [0.18, 0.2], [0.32, 0.36], [0.25, 0.51], [0.1,
    0.4], [0.06, 0.16], [0.18, 0.01], [0.3, 0.03], [0.44, 0.13]]], "f": [0.36, [[0, 0.12], [0.2, 0.52], [0.31, 0.88],
    [0.23, 1], [0.15, 0.74], [0.08, 0.1], [0.03, -0.26], [0.1, -0.36], [0.17, -0.2], [0.12, 0.01], [0.24, 0.03], [0.4,
    0.13]]], "g": [0.52, [[0.4, 0.4], [0.3, 0.5], [0.12, 0.44], [0.04, 0.22], [0.12, 0.03], [0.26, 0.08], [0.4, 0.36]],
    [[0.42, 0.51], [0.36, 0.06], [0.26, -0.3], [0.1, -0.4], [0.03, -0.27], [0.2, -0.1], [0.56, 0.13]]], "h": [0.52, [[0,
    0.1], [0.2, 0.55], [0.26, 0.92], [0.17, 0.98], [0.1, 0.6], [0.04, 0]], [[0.06, 0.2], [0.2, 0.45], [0.33, 0.46],
    [0.32, 0.16], [0.4, 0.01], [0.56, 0.13]]], "ı": [0.28, [[0, 0.12], [0.12, 0.5]], [[0.13, 0.51], [0.07, 0.16], [0.14,
    0.01], [0.32, 0.13]]], "ȷ": [0.3, [[0, 0.12], [0.14, 0.5]], [[0.15, 0.51], [0.1, 0.08], [0, -0.3], [-0.14, -0.4],
    [-0.21, -0.28], [-0.04, -0.1], [0.34, 0.13]]], "k": [0.48, [[0, 0.1], [0.2, 0.55], [0.26, 0.92], [0.17, 0.98], [0.1,
    0.6], [0.04, 0]], [[0.08, 0.22], [0.28, 0.48], [0.34, 0.38], [0.14, 0.24], [0.28, 0.14], [0.36, 0.01], [0.52,
    0.13]]], "l": [0.3, [[0, 0.12], [0.2, 0.52], [0.29, 0.9], [0.2, 1], [0.11, 0.72], [0.07, 0.22], [0.15, 0.01], [0.34,
    0.13]]], "m": [0.78, [[0, 0.4], [0.07, 0.5], [0.08, 0.36], [0.03, 0]], [[0.05, 0.2], [0.18, 0.46], [0.3, 0.44],
    [0.27, 0]], [[0.29, 0.2], [0.43, 0.46], [0.56, 0.45], [0.55, 0.15], [0.64, 0.01], [0.82, 0.13]]], "n": [0.52, [[0,
    0.4], [0.07, 0.5], [0.08, 0.36], [0.03, 0]], [[0.05, 0.2], [0.19, 0.46], [0.32, 0.46], [0.31, 0.16], [0.39, 0.01],
    [0.56, 0.13]]], "o": [0.44, [[0.28, 0.48], [0.12, 0.46], [0.04, 0.2], [0.14, 0.01], [0.32, 0.12], [0.35, 0.36],
    [0.27, 0.5], [0.24, 0.4], [0.34, 0.34], [0.48, 0.38]]], "p": [0.5, [[0, 0.12], [0.13, 0.5]], [[0.14, 0.52], [0.07,
    0.1], [0, -0.4]], [[0.06, 0.16], [0.19, 0.44], [0.33, 0.47], [0.39, 0.26], [0.3, 0.05], [0.16, 0.03]], [[0.2, 0.03],
    [0.36, 0.02], [0.54, 0.13]]], "q": [0.52, [[0.4, 0.4], [0.3, 0.5], [0.12, 0.44], [0.04, 0.22], [0.12, 0.03], [0.26,
    0.08], [0.4, 0.36]], [[0.42, 0.51], [0.36, 0.1], [0.29, -0.4]], [[0.33, -0.1], [0.42, 0.02], [0.56, 0.13]]],
    "r": [0.47, [[0, 0.12], [0.1, 0.44], [0.16, 0.56]], [[0.13, 0.52], [0.2, 0.47], [0.32, 0.48], [0.27, 0.2], [0.32,
    0.01], [0.51, 0.14]]], "s": [0.4, [[0, 0.12], [0.2, 0.4], [0.3, 0.51]], [[0.33, 0.4], [0.27, 0.5], [0.16, 0.46],
    [0.16, 0.34], [0.27, 0.22], [0.27, 0.07], [0.15, 0], [0.03, 0.07]], [[0.18, 0.01], [0.32, 0.02], [0.44, 0.13]]],
    "t": [0.32, [[0, 0.12], [0.18, 0.6], [0.2, 0.84], [0.11, 0.4], [0.08, 0.12], [0.17, 0.01], [0.36, 0.13]],
    Obj(l=[[0.02, 0.56], [0.36, 0.6]], k=0.6)], "u": [0.54, [[0, 0.42], [0.08, 0.5], [0.05, 0.18], [0.14, 0.01], [0.28,
    0.12], [0.4, 0.42]], [[0.42, 0.51], [0.37, 0.18], [0.44, 0.01], [0.58, 0.13]]], "v": [0.44, [[0, 0.42], [0.08, 0.5],
    [0.09, 0.28], [0.15, 0.02], [0.28, 0.16], [0.37, 0.42], [0.33, 0.52], [0.34, 0.4], [0.48, 0.38]]], "w": [0.66, [[0,
    0.42], [0.08, 0.5], [0.07, 0.22], [0.14, 0.02], [0.26, 0.14], [0.34, 0.42]], [[0.35, 0.49], [0.34, 0.2], [0.4,
    0.02], [0.52, 0.16], [0.59, 0.42], [0.55, 0.52], [0.56, 0.4], [0.7, 0.38]]], "x": [0.46, [[0, 0.4], [0.09, 0.5],
    [0.17, 0.4], [0.24, 0.12], [0.33, 0.01], [0.5, 0.13]], [[0.4, 0.5], [0.22, 0.26], [0.03, 0.01]]], "y": [0.5, [[0,
    0.42], [0.08, 0.5], [0.05, 0.2], [0.14, 0.03], [0.28, 0.14], [0.39, 0.42]], [[0.41, 0.51], [0.35, 0.06], [0.24,
    -0.3], [0.08, -0.4], [0.02, -0.27], [0.2, -0.1], [0.54, 0.13]]], "z": [0.44, [[0, 0.4], [0.1, 0.49], [0.32, 0.46],
    [0.1, 0.06], [0.2, 0.05], [0.3, 0], [0.48, 0.13]]], " ": [0.26], "A": [0.78, [[-0.1, 0.16], [0, 0], [0.14, 0.18],
    [0.34, 0.74], [0.46, 1]], [[0.47, 1], [0.45, 0.5], [0.49, 0.08], [0.6, 0], [0.82, 0.13]], Obj(l=[[0.15, 0.34], [0.5,
    0.38]], k=0.55)], "B": [0.66, [[0.22, 0.92], [0.15, 0.5], [0.04, 0.02]], [[-0.02, 0.76], [0.1, 0.95], [0.38, 1],
    [0.54, 0.8], [0.42, 0.58], [0.24, 0.52], [0.46, 0.48], [0.6, 0.26], [0.46, 0.03], [0.22, 0], [0.02, 0.12]]],
    "C": [0.62, [[0.54, 0.78], [0.5, 0.95], [0.32, 0.95], [0.09, 0.62], [0.06, 0.24], [0.22, 0], [0.44, 0.03], [0.66,
    0.16]]], "D": [0.74, [[0.26, 0.9], [0.18, 0.5], [0.08, 0.1], [0, 0.06], [0.1, 0.1], [0.34, 0], [0.6, 0.16], [0.68,
    0.54], [0.5, 0.9], [0.2, 0.98], [-0.02, 0.84], [0.04, 0.72]]], "E": [0.58, [[0.52, 0.82], [0.44, 0.97], [0.24,
    0.93], [0.19, 0.72], [0.36, 0.55], [0.14, 0.46], [0.04, 0.22], [0.18, 0.01], [0.4, 0.02], [0.62, 0.14]]], "F": [0.6,
    [[-0.02, 0.78], [0.1, 0.94], [0.36, 0.92], [0.68, 1]], [[0.38, 0.93], [0.3, 0.5], [0.2, 0.1], [0.05, 0], [-0.08,
    0.12]], Obj(l=[[0.14, 0.5], [0.5, 0.54]], k=0.6)], "G": [0.7, [[0.54, 0.8], [0.5, 0.96], [0.3, 0.94], [0.08, 0.62],
    [0.06, 0.26], [0.2, 0.02], [0.42, 0.1], [0.55, 0.44]], [[0.56, 0.48], [0.51, 0.1], [0.4, -0.24], [0.22, -0.34],
    [0.14, -0.2], [0.4, 0], [0.74, 0.13]]], "H": [0.82, [[-0.06, 0.78], [0.08, 0.97], [0.2, 0.94], [0.14, 0.5], [0.05,
    0.06], [-0.1, 0.02]], [[0.68, 1], [0.57, 0.5], [0.54, 0.1], [0.64, 0], [0.86, 0.13]], Obj(l=[[0.1, 0.44], [0.34,
    0.5], [0.6, 0.5]], k=0.6)], "I": [0.42, [[-0.02, 0.82], [0.1, 0.95], [0.26, 0.94], [0.46, 1]], [[0.28, 0.95], [0.21,
    0.5], [0.13, 0.1], [0.02, 0.01], [-0.1, 0.1]], [[0.07, 0.03], [0.24, 0], [0.46, 0.13]]], "J": [0.5, [[0.06, 0.82],
    [0.2, 0.97], [0.42, 0.98]], [[0.44, 1], [0.36, 0.4], [0.26, -0.14], [0.08, -0.32], [-0.06, -0.19], [0.14, -0.03],
    [0.54, 0.13]]], "K": [0.66, [[0.02, 0.86], [0.12, 0.98], [0.24, 0.94], [0.16, 0.5], [0.06, 0.08], [-0.08, 0.02]],
    [[0.68, 1.02], [0.48, 0.86], [0.18, 0.5]], [[0.2, 0.5], [0.36, 0.44], [0.44, 0.12], [0.56, 0], [0.72, 0.13]]],
    "L": [0.6, [[0.06, 0.74], [0.2, 0.98], [0.33, 0.9], [0.25, 0.5], [0.14, 0.1], [0, 0.04], [0.1, 0.12], [0.36, 0],
    [0.64, 0.13]]], "M": [0.92, [[-0.12, 0.14], [0.02, 0], [0.14, 0.24], [0.26, 0.92], [0.3, 0.98]], [[0.3, 1], [0.34,
    0.5], [0.4, 0.12]], [[0.4, 0.12], [0.58, 0.66], [0.72, 0.98]], [[0.73, 1], [0.7, 0.4], [0.72, 0.06], [0.8, 0],
    [0.96, 0.13]]], "N": [0.8, [[-0.08, 0.1], [0.02, 0], [0.14, 0.24], [0.26, 0.98]], [[0.27, 0.98], [0.44, 0.4], [0.54,
    0.02]], [[0.54, 0.02], [0.66, 0.6], [0.78, 0.96], [0.9, 0.98]]], "O": [0.74, [[0.42, 0.98], [0.16, 0.86], [0.04,
    0.44], [0.2, 0.02], [0.48, 0.08], [0.66, 0.5], [0.56, 0.9], [0.38, 0.98], [0.32, 0.84], [0.52, 0.76], [0.76,
    0.84]]], "P": [0.6, [[0.24, 0.9], [0.15, 0.46], [0.04, 0]], [[-0.02, 0.74], [0.1, 0.94], [0.4, 0.99], [0.58, 0.78],
    [0.46, 0.5], [0.2, 0.44]]], "Q": [0.78, [[0.42, 0.98], [0.16, 0.86], [0.04, 0.44], [0.2, 0.02], [0.48, 0.08], [0.66,
    0.5], [0.58, 0.88], [0.4, 0.98]], [[0.26, 0.2], [0.42, 0.16], [0.58, -0.08], [0.84, 0.04]]], "R": [0.68, [[0.24,
    0.9], [0.15, 0.46], [0.04, 0]], [[-0.02, 0.74], [0.1, 0.94], [0.4, 0.99], [0.56, 0.78], [0.44, 0.52], [0.2, 0.46]],
    [[0.24, 0.47], [0.38, 0.4], [0.46, 0.1], [0.56, 0], [0.72, 0.13]]], "S": [0.56, [[0.56, 0.84], [0.44, 0.98], [0.24,
    0.92], [0.2, 0.7], [0.4, 0.46], [0.44, 0.2], [0.26, 0.01], [0.02, 0.1], [0.06, 0.24]]], "T": [0.56, [[-0.02, 0.78],
    [0.1, 0.94], [0.36, 0.92], [0.72, 1]], [[0.38, 0.93], [0.29, 0.5], [0.22, 0.12], [0.32, 0], [0.58, 0.13]]],
    "U": [0.78, [[-0.04, 0.8], [0.07, 0.98], [0.15, 0.88], [0.1, 0.36], [0.2, 0.02], [0.42, 0.14], [0.6, 0.7]], [[0.65,
    1], [0.56, 0.4], [0.62, 0.01], [0.82, 0.13]]], "V": [0.66, [[-0.04, 0.8], [0.08, 0.98], [0.18, 0.84], [0.2, 0.4],
    [0.25, 0]], [[0.25, 0], [0.46, 0.5], [0.6, 0.92], [0.76, 1]]], "W": [0.98, [[-0.04, 0.8], [0.08, 0.98], [0.17,
    0.84], [0.17, 0.4], [0.21, 0]], [[0.21, 0], [0.38, 0.5], [0.52, 0.92]], [[0.53, 0.92], [0.5, 0.4], [0.53, 0]],
    [[0.53, 0], [0.76, 0.5], [0.9, 0.92], [1.06, 1]]], "X": [0.72, [[-0.02, 0.82], [0.12, 0.98], [0.24, 0.84], [0.4,
    0.3], [0.52, 0.01], [0.76, 0.13]], [[0.68, 1], [0.5, 0.82], [0.18, 0.18], [0.04, 0], [-0.08, 0.08]]], "Y": [0.7,
    [[-0.04, 0.8], [0.07, 0.98], [0.15, 0.88], [0.14, 0.58], [0.26, 0.44], [0.42, 0.56], [0.57, 0.9]], [[0.6, 1], [0.5,
    0.5], [0.38, -0.1], [0.2, -0.33], [0.06, -0.2], [0.28, -0.02], [0.74, 0.13]]], "Z": [0.66, [[0.02, 0.78], [0.12,
    0.95], [0.36, 0.91], [0.6, 0.98], [0.34, 0.5], [0.04, 0.03]], [[0.04, 0.03], [0.22, 0.09], [0.44, 0], [0.7, 0.13]],
    Obj(l=[[0.18, 0.5], [0.52, 0.54]], k=0.55)]})
# i and j are their dotless forms with a dot, so that í, ï and î lose it
SCRIPT.i = SCRIPT["ı"]
SCRIPT.j = SCRIPT["ȷ"]
TOP = Obj(a=0.28, c=0.24, e=0.2, g=0.28, i=0.13, j=0.15, n=0.22, o=0.2, r=0.2, s=0.22, u=0.24, y=0.24, z=0.22, w=0.32,
    A=0.46, I=0.28, J=0.4, G=0.32, O=0.42, U=0.36, C=0.34, S=0.36, E=0.32, N=0.5, Z=0.34, Y=0.36)
FOOT = Obj(c=0.18, s=0.16, C=0.28, S=0.26, a=0.42, e=0.24, t=0.17, T=0.3)
TALL = Set("bdfhklt")
HIGH = Set("bovw")

def strokeScript(text, opts=undefined):
    """Joined brush writing. heavy and fine: width of the brush on the way down and up, shares of the capital height; tight: spacing;
    slant: lean; the other options as in `strokeCaps`. Figures and signs are written with the same lean.
    """
    cap, slant, heavy, fine, tight, dance, width, fill, rise, arch, seed = fields(opts, cap=0.2, slant=0.26, heavy=0.17,
        fine=0.055, tight=1, dance=0.5, width=0, fill=False, rise=0, arch=0, seed=1)
    refuse("script", text)
    strokes = []
    r = stream(seed + 57)
    figure = Obj(W=0.36, s=heavy * 0.72, r=0.2, slant=0, dance=0, gap=0.09)
    m = measuresOf(figure)
    pen = 0
    high = False
    for i, ch in enumerate([*normalize(text, "NFC")]):
        src = partsOf(ch)
        base, marks = src.base, src.marks
        own = has_own(SCRIPT, base)
        k = 1 + dance * r.range(-0.02, 0.02)
        advance, *lines = SCRIPT[base] if own else [CAPS[base](figure, m)[0], *CAPS[base](figure, m)[1]]
        x0 = pen + (0 if own else 0.1)
        tall = 1 if own else 0.86
        def at(item=undefined, *_, x0=x0, tall=tall, k=k):
            x, y = take(item, 2)
            return [x0 + x * tight * tall + slant * y * k * tall, -y * k * tall]
        small = own and base == base.lower()
        top = (1 if TALL.has(base) else 0.52) if small else 1.05
        x = default(js_at(TOP, base), advance / 2)
        low = default(js_at(FOOT, base), advance / 2)
        dotted = ["̇"] if (base == "i" or base == "j") and not length(marks) else marks
        if high and small and len(lines) and js_at(lines[0][0], 0) == 0 and lines[0][0][1] < 0.2:
            lines[0] = [[0.02, 0.38], *slice_of(lines[0], 1)]  # taken up where b, o, v and w leave
        high = HIGH.has(base)
        parts = [*[Obj(l=p) if isinstance(p, list) else p for p in lines], *flat([[merge(p, mark=True,
            joined=q == "̧" or q == "̨") for p in MARKS[q](x, top, heavy * 0.86, low)] for q in dotted])]
        for p in parts:
            tag = merge(Obj(i=i, round=True), Obj(mark=True, joined=bool(p.joined)) if p.mark else Obj())
            if p.dot:
                strokes.append(merge(Obj(pts=[at([p.dot[0] - 0.015, p.dot[1] + 0.035]), at([p.dot[0] + 0.015,
                    p.dot[1] - 0.035])], w=heavy * 0.9), tag))
            elif own and not p.mark:
                strokes.append(merge(Obj(pts=through([at(v) for v in p.l], 9), w=heavy * default(p.k, 1), press=True),
                    tag))
            else:
                strokes.append(merge(Obj(pts=[at(v) for v in p.l], w=(heavy if own else figure.s) * default(p.k, 1)),
                    tag))
        pen += advance * tight if own else (advance + figure.s) * tall + 0.12 * (0.5 if i else 1) + figure.gap
    t = finish(strokes, pen + slant * 0.4, cap, Obj(width=width, fill=fill, rise=rise, arch=arch))
    for s in t.strokes:
        if s.press:
            s.fine = fine * cap
    return t

def strokeLine(text, opts=undefined):
    """One line in any hand: `strokeScript` for `script`, `strokeCaps` for the others."""
    opts = default(opts, Obj())
    hand = opts.hand
    if hand is undefined:
        hand = "square"
    o = omit(opts, "hand")
    return strokeScript(text, o) if hand == "script" else strokeCaps(text, merge(Obj(hand=hand), o))

def strokeWidths(s):
    """Width of a stroke at each of its points: joined writing presses on the way down."""
    n = length(s.pts)
    if not s.press:
        return [s.width for _ in s.pts]
    def fn(_, i):
        a = js_at(s.pts, max_(0, i - 1))
        b = js_at(s.pts, min_(n - 1, i + 1))
        l = hypot(b[0] - a[0], b[1] - a[1]) or 1e-9
        down = (b[1] - a[1]) / l
        return s.fine + (s.width - s.fine) * power(max_(0, 0.18 + 0.82 * down), 0.9)
    w = map_with(s.pts, fn)
    for k in range(5):
        w = [(js_at(w, max_(0, i - 1)) + 2 * v + js_at(w, min_(n - 1, i + 1))) / 4 for i, v in enumerate(w)]
    return [v * min_(1, 0.45 + 0.2 * min_(i, n - 1 - i)) for i, v in enumerate(w)]

def ribbon(pts, widths, opts=undefined):
    """Band round a centre line: one piece per step, all turning the same way, so that overlaps stay filled."""
    shift, share, round, grow, level = fields(opts, shift=0, share=1, round=False, grow=0, level=None)
    def fn(_, i):
        a = js_at(pts, max_(0, i - 1))
        b = js_at(pts, min_(n - 1, i + 1))
        l = hypot(b[0] - a[0], b[1] - a[1]) or 1e-9
        return [-(b[1] - a[1]) / l, (b[0] - a[0]) / l]
    n = len(pts)
    N = map_with(pts, fn)
    P = [[x + N[i][0] * shift * widths[i], y + N[i][1] * shift * widths[i]] for i, (x, y, *_) in enumerate(pts)]
    out = []
    if grow and not round:
        for e, f in [[0, 1], [n - 1, n - 2]]:
            l = hypot(P[e][0] - P[f][0], P[e][1] - P[f][1]) or 1e-9
            P[e] = [P[e][0] + (P[e][0] - P[f][0]) / l * grow, P[e][1] + (P[e][1] - P[f][1]) / l * grow]
    def onLine(c, e, f):
        # slides an end corner along the stroke onto the line where the stroke ends
        dx = pts[e][0] - pts[f][0]
        dy = pts[e][1] - pts[f][1]
        l = hypot(dx, dy) or 1e-9
        y = pts[e][1] + sign(dy) * grow
        return c if abs_(dy / l) < 0.35 else [c[0] + div((y - c[1]) * dx, dy), y]
    for i in range(n - 1):
        def side(j, d=undefined, *_):
            h = widths[j] * share / 2 + grow
            return [P[j][0] + N[j][0] * h * d, P[j][1] + N[j][1] * h * d]
        q = [side(i, 1), side(i, -1), side(i + 1, -1), side(i + 1, 1)]
        if get(level, 0) and i == 0:
            js_put(q, 0, onLine(q[0], 0, 1))
            js_put(q, 1, onLine(q[1], 0, 1))
        if get(level, 1) and i == n - 2:
            js_put(q, 2, onLine(q[2], n - 1, n - 2))
            js_put(q, 3, onLine(q[3], n - 1, n - 2))
        out.append(reverse(q) if area(q) < 0 else q)
    if round:
        for i in [0, n - 1]:
            h = widths[i] * share / 2 + grow
            if h > 1e-5:
                out.append(ellipse(P[i][0], P[i][1], h, h, 10)[0])
    return out

def put(contours=undefined, u=undefined, v=undefined, *_):
    return [[[x + u, y + v] for x, y, *_ in c] for c in contours]

def strokeContours(line, u=undefined, v=undefined, grow=0):
    """Plain outlines of a line at (u, v); `grow` makes it bolder by that many metres, for a contour behind the letters."""
    if u is undefined:
        u = 0
    if v is undefined:
        v = 0
    return put(flat([ribbon(s.pts, strokeWidths(s), Obj(round=s.round, grow=grow,
        level=s.level)) for s in line.strokes]), u, v)

def sweepShade(sheet, line, u, v, colour, opts=undefined):
    """Block shade swept from the letters towards (dx, dy) in metres. `from` above 0 leaves ground between letter and shade."""
    opts = default(opts, Obj())
    dx = opts.dx
    if dx is undefined:
        dx = -0.012
    dy = opts.dy
    if dy is undefined:
        dy = 0.012
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 0
    alpha = opts.alpha
    if alpha is undefined:
        alpha = 1
    keep = opts.keep
    if keep is undefined:
        keep = None
    grow = opts.grow
    if grow is undefined:
        grow = 0
    n = max_(2, ceil(hypot(dx, dy) * sheet.ppm * 0.9))
    c = []
    for k in irange(0, n, last=True):
        q = from_ + div((1 - from_) * k, n)
        c.extend(strokeContours(line, u + dx * q, v + dy * q, grow))
    return js_fill(sheet, c, colour, Obj(alpha=alpha, keep=keep))

def brushStrokes(sheet, line, u, v, colour, opts=undefined):
    """Paints a line with a loaded flat brush: lanes of thick and thin paint along every stroke. grain 0 gives an even coat."""
    grain, dry, lanes, thin, keep, seed = fields(opts, grain=1, dry=0.35, lanes=6, thin=None, keep=None, seed=1)
    sheet.text(strokeContours(line, u, v), colour, Obj(alpha=0.985, keep=keep))
    if not grain:
        return line
    r = stream(seed + 5)
    light = blend(colour, "#EFE8D6", 0.45) if nil(thin) else thin
    for set_ in range(3):
        for k in irange(lanes):
            c = []
            lift = r.range(-1, 1)
            for i, s in pairs(line.strokes):
                if rem(i, 3) == set_:
                    c.extend(ribbon(s.pts, strokeWidths(s), Obj(shift=div(k + 0.5, lanes) - 0.5 + r.range(-0.05, 0.05),
                        share=div(1.15, lanes), level=s.level)))
            js_fill(sheet, put(c, u, v), light if lift > 0.35 else shade(colour, lift * 16 * grain),
                Obj(alpha=dry * grain * lift if lift > 0.35 else 0.5, keep=lambda x, y, *_, k=k, set_=set_: (keep(x,
                y) if keep else 1) * (0.35 + 0.65 * noise(x * 26 + k * 7, y * 26, seed + set_))))
    return line

def strokeReach(line, grow=0):
    """Ink of a line above and below its baseline, marks included: [top, foot], v downwards."""
    lo = 0
    hi = 0
    for c in strokeContours(line, 0, 0, grow):
        for _, y, *_ in c:
            lo = min_(lo, y)
            hi = max_(hi, y)
    return [lo, hi]

